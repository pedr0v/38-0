// The gift notice of a room (migrations 0126 and 0238) against a real name reset, on the db:verify
// database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/weekendRotationDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/roomGiftNamesDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// The SQL functions are the real ones: claim_multiplayer_room_seat seats the players and gives the
// 'left' row of a slot to the next player, record_multiplayer_room_gift writes the event, and
// admin_reset_display_name resets the names. The names of the notice are computed by the real
// _shared/roomGift.ts from the rows those functions leave, the way the multiplayer-room function
// does it (shapeSnapshot + readGiftProfileNames; tests/multiplayer-room-behavior.test.ts runs that
// part against a fake API). Everything it creates is deleted at the end.
import { assert, assertEquals, assertNotEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import {
  publicRoomGiftEvents,
  roomGiftAccountIds,
  roomGiftSeatNames,
} from '../../supabase/functions/_shared/roomGift.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const tag = Date.now().toString(36).toUpperCase()

type Row = Record<string, unknown>

Deno.test({
  name: 'Room gift notice follows a name reset of the payer and of the recipient',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 1)
    const [payer, friend, next, moderator] = Array.from({ length: 4 }, () => crypto.randomUUID())
    const roomId = crypto.randomUUID()
    const PAYER_NAME = `Pagador ${tag}`
    const FRIEND_NAME = `Amiga ${tag}`
    const NEXT_NAME = `Ocupante ${tag}`

    const one = async (query: string, params: unknown[] = []): Promise<Row> =>
      ((await sql.unsafe(query, params)) as unknown as Row[])[0]
    const storedEvents = async (): Promise<Row[]> =>
      JSON.parse(String((await one(
        `select coalesce(settings -> 'giftEvents', '[]'::jsonb)::text as events from public.multiplayer_rooms where id = $1::uuid`,
        [roomId])).events))
    /** The notices a client of the room gets: seat names first, then the profile of an account with no seat row. */
    const shownNotices = async () => {
      const events = await storedEvents()
      const seats = ((await sql.unsafe(
        `select to_jsonb(seat) as seat from public.multiplayer_players seat where seat.room_id = $1::uuid`,
        [roomId])) as unknown as Row[]).map((row) => row.seat)
      const seatNames = roomGiftSeatNames(seats)
      const unseated = roomGiftAccountIds(events).filter((account) => !seatNames.has(account))
      const profiles = unseated.length === 0 ? [] : (await sql.unsafe(
        `select id::text as id, display_name from public.profiles
         where id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`,
        [JSON.stringify(unseated)])) as unknown as Row[]
      const profileNames = new Map(profiles.map((row) => [String(row.id), String(row.display_name)]))
      return publicRoomGiftEvents(events, (account) => seatNames.get(account) ?? profileNames.get(account))
    }
    const claimSeat = async (account: string, name: string): Promise<string> =>
      String((await one(
        `select id::text as id from public.claim_multiplayer_room_seat($1::uuid, $2::uuid, $3, '4-3-3', $4)`,
        [roomId, account, name, `gift-names-${tag}-${account}`])).id)
    const resetName = async (account: string): Promise<string> =>
      String((await one(`select public.admin_reset_display_name($1::uuid, $2::uuid) as name`, [account, moderator])).name)
    const recordGift = (grantKey: string, tier: string) =>
      sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        const rows = await tx.unsafe(
          `select public.record_multiplayer_room_gift($1::uuid, $2, $3::uuid, $4::uuid, $5)::text as outcome`,
          [roomId, grantKey, payer, friend, tier]) as unknown as Row[]
        return JSON.parse(String(rows[0].outcome)) as Row
      })

    try {
      await sql.unsafe(
        `insert into auth.users (id, email)
         select account.id::uuid, 'room-gift-names-' || account.n || '-' || $2 || '@test.local'
         from jsonb_array_elements_text($1::text::jsonb) with ordinality as account(id, n)`,
        [JSON.stringify([payer, friend, next, moderator]), tag.toLowerCase()])
      await sql.unsafe(
        `insert into public.profiles (id, display_name)
         select account.id::uuid, account.name
         from jsonb_to_recordset($1::text::jsonb) as account(id text, name text)
         on conflict (id) do update set display_name = excluded.display_name`,
        [JSON.stringify([
          { id: payer, name: PAYER_NAME }, { id: friend, name: FRIEND_NAME },
          { id: next, name: NEXT_NAME }, { id: moderator, name: `Moderador ${tag}` },
        ])])
      await sql.unsafe(
        `insert into public.multiplayer_rooms (
           id, code, visibility, competition, league, mode, capacity, status, seed, settings,
           creator_auth_user_id, engine_version)
         values ($1::uuid, $2, 'private', 'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby', 2385,
           '{}'::jsonb, $3::uuid, 8)`,
        [roomId, `G${tag}`.slice(0, 8), payer])
      const payerSeat = await claimSeat(payer, PAYER_NAME)
      await claimSeat(friend, FRIEND_NAME)

      let payerReset = ''
      let friendReset = ''

      await t.step('the notice of a new gift shows the names of the two seats', async () => {
        assertEquals((await recordGift(`charge:gift-names-${tag}`, 'member')).recorded, true)
        const [stored] = await storedEvents()
        assertEquals([stored.payerUserId, stored.recipientUserId], [payer, friend])
        const notices = await shownNotices()
        assertEquals(notices.length, 1)
        assertEquals([notices[0].payerName, notices[0].recipientName, notices[0].tier], [PAYER_NAME, FRIEND_NAME, 'member'])
        assertEquals(Object.keys(notices[0]).sort(), ['at', 'id', 'payerName', 'recipientName', 'tier'])
      })

      await t.step('a reset of the payer renames the payer of the notice and leaves the recipient', async () => {
        const before = await storedEvents()
        payerReset = await resetName(payer)
        assert(/^Jogador[0-9A-F]{16}$/.test(payerReset))
        const [notice] = await shownNotices()
        assertEquals([notice.payerName, notice.recipientName], [payerReset, FRIEND_NAME])
        // The event is not rewritten: the name comes from the seat row the reset renamed.
        assertEquals(await storedEvents(), before)
        assertEquals(before[0].payerName, PAYER_NAME)
      })

      await t.step('a reset of the recipient renames the recipient of the notice and leaves the payer', async () => {
        friendReset = await resetName(friend)
        assertNotEquals(friendReset, payerReset)
        const [notice] = await shownNotices()
        assertEquals([notice.payerName, notice.recipientName], [payerReset, friendReset])
        assert(!JSON.stringify(await shownNotices()).includes(PAYER_NAME))
        assert(!JSON.stringify(await shownNotices()).includes(FRIEND_NAME))
      })

      await t.step('the next player of the payer\'s seat row never takes the name in the notice', async () => {
        // The payer leaves the lobby and the next player gets the same row (0075).
        await sql.unsafe(`update public.multiplayer_players set draft_status = 'left' where id = $1::uuid`, [payerSeat])
        assertEquals(await claimSeat(next, NEXT_NAME), payerSeat)
        const seat = await one(
          `select auth_user_id::text as account, display_name from public.multiplayer_players where id = $1::uuid`, [payerSeat])
        assertEquals([seat.account, seat.display_name], [next, NEXT_NAME])
        // The payer has no seat row any more: the notice shows the name of the profile.
        const [notice] = await shownNotices()
        assertEquals([notice.payerName, notice.recipientName], [payerReset, friendReset])
      })

      await t.step('a reset of a payer with no seat row left still renames the notice', async () => {
        const again = await resetName(payer)
        assertNotEquals(again, payerReset)
        const [notice] = await shownNotices()
        assertEquals([notice.payerName, notice.recipientName], [again, friendReset])
        payerReset = again
      })

      await t.step('a reset of the next player of the row changes nothing in the notice', async () => {
        const nextReset = await resetName(next)
        const notices = await shownNotices()
        assertEquals([notices[0].payerName, notices[0].recipientName], [payerReset, friendReset])
        assert(!JSON.stringify(notices).includes(nextReset))
        assert(!JSON.stringify(notices).includes(NEXT_NAME))
      })

      await t.step('a second gift of the same accounts shows the same current names', async () => {
        assertEquals((await recordGift(`charge:gift-names-${tag}-2`, 'patron')).recorded, true)
        const notices = await shownNotices()
        assertEquals(notices.map((notice) => [notice.payerName, notice.recipientName, notice.tier]), [
          [payerReset, friendReset, 'member'],
          [payerReset, friendReset, 'patron'],
        ])
      })

      await t.step('an event from before the migration, with no account, keeps showing the names it holds', async () => {
        await sql.begin(async (tx) => {
          // Only the gift RPC may change the list (0126): the write is flagged like the RPC's.
          await tx.unsafe(`select set_config('app.multiplayer_room_gift_write', 'on', true)`)
          await tx.unsafe(
            `update public.multiplayer_rooms
             set settings = jsonb_set(settings, '{giftEvents}', settings -> 'giftEvents' || $2::text::jsonb, true)
             where id = $1::uuid`,
            [roomId, JSON.stringify([{
              id: `old-${tag}`, at: '2026-11-25T07:02:51.897Z', tier: 'member',
              payerName: 'Nome Guardado', recipientName: 'Amiga Guardada',
            }])])
        })
        await resetName(friend).then((name) => { friendReset = name })
        const notices = await shownNotices()
        assertEquals(notices.length, 3)
        assertEquals([notices[2].payerName, notices[2].recipientName], ['Nome Guardado', 'Amiga Guardada'])
        assertEquals([notices[0].payerName, notices[0].recipientName], [payerReset, friendReset])
      })
    } finally {
      // The seats go with the room; the profiles and the reset log go with the accounts.
      await sql.unsafe(`delete from public.multiplayer_rooms where id = $1::uuid`, [roomId])
      await sql.unsafe(
        `delete from auth.users where id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`,
        [JSON.stringify([payer, friend, next, moderator])])
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
