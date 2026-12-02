// The notice of a paid gift in a Durable Object room (migration 0254) against the db:verify
// database: mp_room_gift_room (woovi-checkout), mp_room_gift_record (the Woovi grant path) and
// mp_room_gifts (what mp-api reads for the room, as mp_api_writer), with the real Edge code of
// supabase/functions/_shared/roomGift.ts over tests/deno/postgrestOver.ts and the read of mp-api
// (workers/mp-api/src/roomGifts.ts).
//
// Run by scripts/verify-migrations.mjs with the other mp-api suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomGiftDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step runs in one transaction that is rolled back. now() is the start of that transaction on
// the database's clock, so every age below (6 h, the order of the gifts) is written from it.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { announceRoomGift, resolveGiftRoomContext, roomGiftAttemptKey } from '../../supabase/functions/_shared/roomGift.ts'
import { applyGiftSync } from '../../workers/mp-api/src/roomGifts.ts'
import { postgrestOver, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROOM = 'public.mp_room_gift_room(text,uuid)'
const RECORD = 'public.mp_room_gift_record(uuid,text,uuid,uuid,text)'
const LIST = 'public.mp_room_gifts(uuid)'

class Rollback extends Error {}

async function inRollback(sql: SqlClient, fn: (tx: SqlTx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await fn(tx)
      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
}

/** Runs `fn` as `role` with the empty search_path of a deployed mp-api session, then back to postgres. */
async function asRole<T>(tx: SqlTx, role: string, fn: () => Promise<T>): Promise<T> {
  await tx.unsafe(`set local role ${role}`)
  await tx.unsafe(`set local search_path = ''`)
  const answer = await fn()
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
  return answer
}

async function createUser(tx: SqlTx, name?: string): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, `room-gift-${id.slice(0, 8)}@example.test`])
  if (name !== undefined) await tx.unsafe(`update public.profiles set display_name = $2 where id = $1::uuid`, [id, name])
  return id
}

function code(): string {
  return `G${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`
}

type Member = { user: string; active: boolean }

/** A directory room (0246) written by the owner, `age` old (an interval), with its member rows. */
async function directoryRoom(tx: SqlTx, members: Member[], options: { status?: string; age?: string } = {}): Promise<{ id: string; code: string }> {
  const id = crypto.randomUUID()
  const roomCode = code()
  await tx.unsafe(`
    insert into public.multiplayer_room_directory (room_id, code, status, human_count, created_at)
    values ($1::uuid, $2, $3, 1, now() - $4::text::interval)`, [id, roomCode, options.status ?? 'live', options.age ?? '0'])
  for (const member of members) {
    await tx.unsafe(`
      insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq, joined_at, left_at)
      values ($1::uuid, $2::uuid, $3, $4, 2, now(), case when $4 then null else now() end)`,
    [id, member.user, crypto.randomUUID(), member.active])
  }
  return { id, code: roomCode }
}

async function giftRoom(tx: SqlTx, roomCode: string | null, payer: string | null): Promise<Record<string, unknown>> {
  const [row] = await tx.unsafe(`select public.mp_room_gift_room($1, $2::uuid) as answer`, [roomCode, payer])
  return row.answer as Record<string, unknown>
}

async function recordGift(tx: SqlTx, roomId: string | null, grantKey: string | null, payer: string | null, recipient: string | null, tier: string | null): Promise<Record<string, unknown>> {
  const [row] = await tx.unsafe(`select public.mp_room_gift_record($1::uuid, $2, $3::uuid, $4::uuid, $5) as answer`, [roomId, grantKey, payer, recipient, tier])
  return row.answer as Record<string, unknown>
}

async function gifts(tx: SqlTx, roomId: string | null): Promise<Record<string, unknown>[]> {
  const [row] = await tx.unsafe(`select public.mp_room_gifts($1::uuid) as list`, [roomId])
  return row.list as Record<string, unknown>[]
}

async function md5(tx: SqlTx, value: string): Promise<string> {
  return String((await tx.unsafe(`select md5($1) as id`, [value]))[0].id)
}

async function rowsOf(tx: SqlTx, roomId: string): Promise<Record<string, unknown>[]> {
  return [...await tx.unsafe(`
    select event_id, payer_user_id::text as payer, recipient_user_id::text as recipient, tier,
      floor(extract(epoch from created_at) * 1000)::bigint::text as ms
    from public.mp_room_gifts where room_id = $1::uuid order by created_at, event_id`, [roomId])]
}

type Savepoints = { savepoint<T>(fn: (sp: SqlTx) => Promise<T>): Promise<T> }

/** One statement that may fail, in a savepoint: the step's transaction goes on after it. */
function savepoint<T>(tx: SqlTx, fn: (sp: SqlTx) => Promise<T>): Promise<T> {
  return (tx as unknown as Savepoints).savepoint(fn)
}

async function sqlState(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
  } catch (error) {
    return (error as { code?: string }).code
  }
  return 'no error'
}

const randomId = () => crypto.randomUUID()
// Display names are unique (profiles_display_name_unique_idx): every name of a run carries its tag.
const TAG = crypto.randomUUID().slice(0, 4)

Deno.test({
  name: 'gift notices of the Durable Object rooms: mp_room_gift_room, mp_room_gift_record and mp_room_gifts',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('definers with an empty search_path: the room and the record for service_role, the list for service_role and mp_api_writer', async () => {
        const rows = await sql.unsafe(`
          select p.oid::regprocedure::text as name, p.prosecdef as definer, p.proconfig as config, p.provolatile::text as volatility,
            has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
            has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
            has_function_privilege('mp_api_writer', p.oid, 'execute') as writer,
            has_function_privilege('service_role', p.oid, 'execute') as service,
            exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0) as public
          from pg_proc p where p.oid = any($1::text[]::regprocedure[]) order by 1`, [[ROOM, RECORD, LIST]])
        const closed = { definer: true, config: ['search_path=""'], anon: false, authenticated: false, reader: false, public: false, service: true }
        assertEquals([...rows], [
          { name: 'mp_room_gift_record(uuid,text,uuid,uuid,text)', ...closed, volatility: 'v', writer: false },
          { name: 'mp_room_gift_room(text,uuid)', ...closed, volatility: 's', writer: false },
          { name: 'mp_room_gifts(uuid)', ...closed, volatility: 's', writer: true },
        ])
      })

      await t.step('the table: RLS on, no policy, service_role only', async () => {
        const [row] = await sql.unsafe(`
          select c.relrowsecurity as rls,
            (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies,
            has_table_privilege('mp_api_writer', c.oid, 'select, insert, update, delete, truncate, references, trigger') as writer,
            has_table_privilege('mp_api_reader', c.oid, 'select, insert, update, delete, truncate, references, trigger') as reader,
            has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger') as anon,
            has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger') as authenticated,
            has_table_privilege('service_role', c.oid, 'select, insert, update, delete') as service,
            exists (select 1 from aclexplode(c.relacl) acl where acl.grantee = 0) as public
          from pg_class c where c.oid = 'public.mp_room_gifts'::regclass`)
        assertEquals(row, { rls: true, policies: 0, writer: false, reader: false, anon: false, authenticated: false, service: true, public: false })
      })

      await t.step('refused by the database as each role: anon and authenticated reach nothing, the writer only the list', async () => {
        const room = `'${randomId()}'::uuid`
        const callRoom = `select public.mp_room_gift_room('ABCD123', '${randomId()}'::uuid)`
        const callRecord = `select public.mp_room_gift_record(${room}, 'charge:x', null, '${randomId()}'::uuid, 'member')`
        const callList = `select public.mp_room_gifts(${room})`
        const readTable = 'select count(*) from public.mp_room_gifts'
        const writeTable = `insert into public.mp_room_gifts (room_id, event_id, tier) values (${room}, md5('x'), 'member')`
        const refused: [string, string][] = [
          ...['anon', 'authenticated', 'mp_api_reader'].flatMap((role) => [callRoom, callRecord, callList, readTable, writeTable].map((statement) => [role, statement] as [string, string])),
          ...[callRoom, callRecord, readTable, writeTable, 'select count(*) from public.profiles'].map((statement) => ['mp_api_writer', statement] as [string, string]),
        ]
        for (const [role, statement] of refused) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await tx.unsafe('grant mp_api_writer, mp_api_reader to current_user')
              await asRole(tx, role, () => Promise.resolve(tx.unsafe(statement)))
            }),
            Error,
            'permission denied',
            `${role}: ${statement}`,
          )
        }
        await inRollback(sql, async (tx) => {
          await tx.unsafe('grant mp_api_writer to current_user')
          const [answer] = await asRole(tx, 'mp_api_writer', () => Promise.resolve(tx.unsafe(callList)))
          assertEquals(answer.mp_room_gifts, [])
          const payer = await createUser(tx, `Pagante${TAG}`)
          const recipient = await createUser(tx, `Presenteado${TAG}`)
          const directory = await directoryRoom(tx, [{ user: payer, active: true }])
          const [opened] = await asRole(tx, 'service_role', () => Promise.resolve(tx.unsafe(`select public.mp_room_gift_room($1, $2::uuid) as answer`, [directory.code, payer])))
          assertEquals(opened.answer, { ok: true, roomId: directory.id, code: directory.code })
          const [recorded] = await asRole(tx, 'service_role', () => Promise.resolve(tx.unsafe(
            `select public.mp_room_gift_record($1::uuid, 'charge:svc', $2::uuid, $3::uuid, 'patron') as answer`, [directory.id, payer, recipient])))
          assertEquals((recorded.answer as Record<string, unknown>).recorded, true)
          const [count] = await asRole(tx, 'service_role', () => Promise.resolve(tx.unsafe(`select count(*)::int as n from public.mp_room_gifts where room_id = $1::uuid`, [directory.id])))
          assertEquals(count.n, 1)
          const [listed] = await asRole(tx, 'mp_api_writer', () => Promise.resolve(tx.unsafe(`select public.mp_room_gifts($1::uuid) as list`, [directory.id])))
          assertEquals((listed.list as Record<string, unknown>[]).map((gift) => [gift.payerUserId, gift.recipientUserId, gift.tier]), [[payer, recipient, 'patron']])
        })
      })

      await t.step('the room of a checkout: open with an active seat; every refusal', async () => {
        await inRollback(sql, async (tx) => {
          const payer = await createUser(tx)
          const other = await createUser(tx)
          const open = await directoryRoom(tx, [{ user: payer, active: true }, { user: other, active: true }])
          assertEquals(await giftRoom(tx, open.code, payer), { ok: true, roomId: open.id, code: open.code })
          // The code as the player typed it.
          assertEquals(await giftRoom(tx, `  ${open.code.toLowerCase()} `, payer), { ok: true, roomId: open.id, code: open.code })
          // Exactly 6 h old is still open; a microsecond more is finished (ROOM_LIFETIME_MS).
          const sixHours = await directoryRoom(tx, [{ user: payer, active: true }], { age: '6 hours' })
          assertEquals(await giftRoom(tx, sixHours.code, payer), { ok: true, roomId: sixHours.id, code: sixHours.code })
          for (const status of ['lobby', 'drafting', 'ready', 'live']) {
            const room = await directoryRoom(tx, [{ user: payer, active: true }], { status, age: '5 hours 59 minutes' })
            assertEquals((await giftRoom(tx, room.code, payer)).ok, true, status)
          }

          const finished = await directoryRoom(tx, [{ user: payer, active: true }], { status: 'finished' })
          const expired = await directoryRoom(tx, [{ user: payer, active: true }], { age: '6 hours 0.000001 seconds' })
          const expiredLobby = await directoryRoom(tx, [{ user: payer, active: true }], { status: 'lobby', age: '2 days' })
          for (const room of [finished, expired, expiredLobby]) {
            assertEquals(await giftRoom(tx, room.code, payer), { ok: false, reason: 'room-finished' }, room.code)
          }
          const left = await directoryRoom(tx, [{ user: payer, active: false }, { user: other, active: true }])
          const notSeated = await directoryRoom(tx, [{ user: other, active: true }])
          for (const room of [left, notSeated]) {
            assertEquals(await giftRoom(tx, room.code, payer), { ok: false, reason: 'payer-seat-missing' }, room.code)
          }
          const notFound = { ok: false, reason: 'room-not-found' }
          for (const [roomCode, who] of [
            [code(), payer], [null, payer], ['', payer], ['   ', payer], ['AB1', payer], ['ABCDEFGH1', payer], ['ABC-123', payer], [open.code, null],
          ] as [string | null, string | null][]) {
            assertEquals(await giftRoom(tx, roomCode, who), notFound, `${roomCode} ${who}`)
          }
          // Nothing is written.
          const [count] = await tx.unsafe(`select count(*)::int as n from public.mp_room_gifts where room_id = any($1::text[]::uuid[])`,
            [`{${[open, sixHours, finished, expired, expiredLobby, left, notSeated].map((room) => room.id).join(',')}}`])
          assertEquals(count.n, 0)
        })
      })

      await t.step('record: written once per grant key, also after the room finished; refusals; invalid input raises 22000', async () => {
        await inRollback(sql, async (tx) => {
          const payer = await createUser(tx, `Pagante${TAG}`)
          const recipient = await createUser(tx, `Presenteado${TAG}`)
          const room = await directoryRoom(tx, [{ user: payer, active: true }])
          const eventId = await md5(tx, 'charge:abc')
          assertEquals(await recordGift(tx, room.id, ' charge:abc ', payer, recipient, 'member'), { recorded: true, reason: null, eventId })
          assertEquals(await rowsOf(tx, room.id), [{
            event_id: eventId, payer, recipient, tier: 'member',
            ms: (await tx.unsafe(`select floor(extract(epoch from now()) * 1000)::bigint::text as ms`))[0].ms,
          }])
          // The same payment again (webhook, poll, reconcile): one row, the first tier kept.
          assertEquals(await recordGift(tx, room.id, 'charge:abc', payer, recipient, 'patron'), { recorded: false, reason: 'duplicate', eventId })
          // A replay after the room finished, or after its 6 h, is still a duplicate, not room-finished.
          await tx.unsafe(`update public.multiplayer_room_directory set status = 'finished' where room_id = $1::uuid`, [room.id])
          assertEquals(await recordGift(tx, room.id, 'charge:abc', payer, recipient, 'member'), { recorded: false, reason: 'duplicate', eventId })
          await tx.unsafe(`update public.multiplayer_room_directory set status = 'live', created_at = now() - interval '7 hours' where room_id = $1::uuid`, [room.id])
          assertEquals(await recordGift(tx, room.id, 'charge:abc', payer, recipient, 'member'), { recorded: false, reason: 'duplicate', eventId })
          // A new payment in that room is refused.
          const other = await md5(tx, 'charge:def')
          assertEquals(await recordGift(tx, room.id, 'charge:def', payer, recipient, 'member'), { recorded: false, reason: 'room-finished', eventId: other })
          await tx.unsafe(`update public.multiplayer_room_directory set status = 'finished', created_at = now() where room_id = $1::uuid`, [room.id])
          assertEquals(await recordGift(tx, room.id, 'charge:def', payer, recipient, 'member'), { recorded: false, reason: 'room-finished', eventId: other })
          // Exactly 6 h old still takes it.
          await tx.unsafe(`update public.multiplayer_room_directory set status = 'live', created_at = now() - interval '6 hours' where room_id = $1::uuid`, [room.id])
          assertEquals(await recordGift(tx, room.id, 'charge:def', null, recipient, 'patron'), { recorded: true, reason: null, eventId: other })
          // The same grant key in another room is another event.
          const second = await directoryRoom(tx, [])
          assertEquals((await recordGift(tx, second.id, 'charge:abc', payer, recipient, 'member')).recorded, true)
          const missing = randomId()
          assertEquals(await recordGift(tx, missing, 'charge:ghi', payer, recipient, 'member'), { recorded: false, reason: 'room-not-found', eventId: await md5(tx, 'charge:ghi') })
          assertEquals((await rowsOf(tx, room.id)).map((row) => [row.event_id, row.payer, row.tier]), [[eventId, payer, 'member'], [other, null, 'patron']])

          for (const [label, args] of [
            ['no room', [null, 'charge:x', payer, recipient, 'member']],
            ['no grant key', [room.id, null, payer, recipient, 'member']],
            ['an empty grant key', [room.id, '', payer, recipient, 'member']],
            ['a blank grant key', [room.id, '  ', payer, recipient, 'member']],
            ['no recipient', [room.id, 'charge:x', payer, null, 'member']],
            ['no tier', [room.id, 'charge:x', payer, recipient, null]],
            ['a tier that is not sold', [room.id, 'charge:x', payer, recipient, 'gold']],
            ['a tier in upper case', [room.id, 'charge:x', payer, recipient, 'MEMBER']],
          ] as [string, [string | null, string | null, string | null, string | null, string | null]][]) {
            const state = await sqlState(savepoint(tx, (sp) => recordGift(sp, ...args)))
            assertEquals(state, '22000', label)
          }
          await assertRejects(
            () => savepoint(tx, (sp) => recordGift(sp, room.id, 'charge:x', payer, null, 'member')),
            Error,
            'invalid multiplayer room gift',
          )
        })
      })

      await t.step('record: an account that does not exist is stored as null', async () => {
        await inRollback(sql, async (tx) => {
          const payer = await createUser(tx, `Pagante${TAG}`)
          const room = await directoryRoom(tx, [{ user: payer, active: true }])
          const ghost = randomId()
          const ghostPayer = randomId()
          assertEquals((await recordGift(tx, room.id, 'charge:ghost', payer, ghost, 'member')).recorded, true)
          assertEquals((await recordGift(tx, room.id, 'charge:ghost-payer', ghostPayer, payer, 'patron')).recorded, true)
          const rows = await rowsOf(tx, room.id)
          const byEvent = new Map(rows.map((row) => [row.event_id, row]))
          assertEquals([byEvent.get(await md5(tx, 'charge:ghost'))?.payer, byEvent.get(await md5(tx, 'charge:ghost'))?.recipient], [payer, null])
          assertEquals([byEvent.get(await md5(tx, 'charge:ghost-payer'))?.payer, byEvent.get(await md5(tx, 'charge:ghost-payer'))?.recipient], [null, payer])
          const list = await gifts(tx, room.id)
          assertEquals(list.map((gift) => [gift.payerUserId, gift.recipientUserId]).sort(), [
            [null, payer],
            [payer, null],
          ].sort())
        })
      })

      await t.step('the list: [] for an unknown room or no id; every key; newest 20 of 25 oldest first; ties by event id', async () => {
        await inRollback(sql, async (tx) => {
          assertEquals(await gifts(tx, randomId()), [])
          assertEquals(await gifts(tx, null), [])
          const payer = await createUser(tx, `  Ana   Souza ${TAG}  `)
          const recipient = await createUser(tx, `Bia${TAG}`)
          const room = await directoryRoom(tx, [{ user: payer, active: true }])
          const empty = await directoryRoom(tx, [])
          assertEquals(await gifts(tx, empty.id), [])
          // 25 gifts, one a minute; written by the owner so the times are known. Each one is 0.7 ms
          // past a whole millisecond: `at` is floored, never rounded up.
          for (let index = 0; index < 25; index += 1) {
            await tx.unsafe(`
              insert into public.mp_room_gifts (room_id, event_id, payer_user_id, recipient_user_id, tier, created_at)
              values ($1::uuid, md5($2), $3::uuid, $4::uuid, $5, date_trunc('milliseconds', now()) - make_interval(mins => 25 - $6::int) + interval '0.0007 seconds')`,
            [room.id, `charge:${index}`, payer, recipient, index % 2 ? 'patron' : 'member', index])
          }
          const expected = await tx.unsafe(`
            select md5('charge:' || i) as id,
              (floor(extract(epoch from date_trunc('milliseconds', now())) * 1000)::bigint - (25 - i) * 60000)::text as ms
            from generate_series(5, 24) i order by i`)
          const list = await gifts(tx, room.id)
          assertEquals(list.length, 20)
          assertEquals(list.map((gift) => [gift.id, String(gift.at)]), expected.map((row) => [row.id, row.ms]))
          for (const [index, gift] of list.entries()) {
            assertEquals(typeof gift.at, 'number')
            assertEquals(gift, {
              id: expected[index].id,
              at: Number(expected[index].ms),
              payerUserId: payer,
              recipientUserId: recipient,
              tier: (index + 5) % 2 ? 'patron' : 'member',
            })
          }

          // 21 gifts at one instant: the newest 20 by event id (desc) leave out the lowest one.
          const tied = await directoryRoom(tx, [])
          await tx.unsafe(`
            insert into public.mp_room_gifts (room_id, event_id, payer_user_id, recipient_user_id, tier, created_at)
            select $1::uuid, md5('tie:' || i), null, null, 'member', now() from generate_series(1, 21) i`, [tied.id])
          const ids = (await tx.unsafe(`select md5('tie:' || i) as id from generate_series(1, 21) i order by 1`)).map((row) => String(row.id))
          assertEquals((await gifts(tx, tied.id)).map((gift) => gift.id), ids.slice(1))
        })
      })

      await t.step('no name leaves the function; a deleted account goes null and its row stays', async () => {
        await inRollback(sql, async (tx) => {
          const payer = await createUser(tx, `Pagante${TAG}`)
          const gone = await createUser(tx, `VaiSair${TAG}`)
          const room = await directoryRoom(tx, [{ user: payer, active: true }])
          await recordGift(tx, room.id, 'charge:1', payer, gone, 'member')
          await recordGift(tx, room.id, 'charge:2', gone, payer, 'patron')
          const text = JSON.stringify(await gifts(tx, room.id))
          assert(!text.includes('Pagante') && !text.includes('VaiSair'), 'no profile name in the answer')
          for (const gift of await gifts(tx, room.id)) assertEquals(Object.keys(gift).sort(), ['at', 'id', 'payerUserId', 'recipientUserId', 'tier'])
          await tx.unsafe(`delete from auth.users where id = $1::uuid`, [gone])
          const [row] = await tx.unsafe(`select payer_user_id, recipient_user_id::text as recipient from public.mp_room_gifts where room_id = $1::uuid and event_id = md5('charge:2')`, [room.id])
          assertEquals(row, { payer_user_id: null, recipient: payer })
          const list = new Map((await gifts(tx, room.id)).map((gift) => [gift.id, gift]))
          assertEquals(list.get(await md5(tx, 'charge:1')), { id: await md5(tx, 'charge:1'), at: list.get(await md5(tx, 'charge:1'))!.at, payerUserId: payer, recipientUserId: null, tier: 'member' })
          assertEquals(list.get(await md5(tx, 'charge:2')), { id: await md5(tx, 'charge:2'), at: list.get(await md5(tx, 'charge:2'))!.at, payerUserId: null, recipientUserId: payer, tier: 'patron' })
        })
      })

      await t.step('deleting the directory row deletes its gifts', async () => {
        await inRollback(sql, async (tx) => {
          const recipient = await createUser(tx)
          const room = await directoryRoom(tx, [])
          const kept = await directoryRoom(tx, [])
          await recordGift(tx, room.id, 'charge:1', null, recipient, 'member')
          await recordGift(tx, kept.id, 'charge:1', null, recipient, 'member')
          await tx.unsafe(`delete from public.multiplayer_room_directory where room_id = $1::uuid`, [room.id])
          const [count] = await tx.unsafe(`select count(*) filter (where room_id = $1::uuid)::int as gone, count(*) filter (where room_id = $2::uuid)::int as kept from public.mp_room_gifts`, [room.id, kept.id])
          assertEquals(count, { gone: 0, kept: 1 })
          assertEquals(await gifts(tx, room.id), [])
        })
      })

      await t.step('the Edge code as service_role: the checkout finds the room, the grant path records it once, the room lists it', async () => {
        await inRollback(sql, async (tx) => {
          const payer = await createUser(tx, `Pagante${TAG}`)
          const recipient = await createUser(tx, `Presenteado${TAG}`)
          const room = await directoryRoom(tx, [{ user: payer, active: true }, { user: recipient, active: true }])
          const left = await directoryRoom(tx, [{ user: payer, active: false }])
          await tx.unsafe('set local role service_role')
          const db = postgrestOver(tx as unknown as Tx)
          // No legacy room has the code: the directory answers.
          const resolved = await resolveGiftRoomContext(db, payer, { roomCode: room.code.toLowerCase() })
          assertEquals(resolved, { ok: true, context: { room_id: room.id, room_code: room.code, runtime: 'do' } })
          assertEquals(await resolveGiftRoomContext(db, payer, { roomCode: left.code }), { ok: false, reason: 'payer-seat-missing' })
          assertEquals(await resolveGiftRoomContext(db, payer, { roomCode: code() }), { ok: false, reason: 'room-not-found' })

          // The checkout row as woovi-checkout leaves it, with the context it stored.
          const correlationId = `${payer}:${randomId()}`
          await tx.unsafe(`
            insert into public.billing_attempts (provider, attempt_key, user_id, email, checkout_id, plan, status, amount, currency, tier, context)
            values ('woovi', $1, $2::uuid, 'room-gift@example.invalid', $3, 'gift-pix', 'started', 12, 'BRL', 'member', $4::text::jsonb)`,
          [roomGiftAttemptKey(correlationId), payer, correlationId, JSON.stringify(resolved.ok ? resolved.context : null)])
          const gift = { correlationId, grantKey: 'charge:edge-e2e', payerUserId: payer, recipientUserId: recipient, tier: 'member' as const }
          assertEquals(await announceRoomGift(db, gift), 'recorded')
          assertEquals(await announceRoomGift(db, gift), 'duplicate')
          await tx.unsafe('reset role')
          const list = await gifts(tx, room.id)
          assertEquals(list.map((item) => [item.id, item.payerUserId, item.recipientUserId, item.tier]), [[await md5(tx, 'charge:edge-e2e'), payer, recipient, 'member']])
          // What mp-api answers the room, through its own statement, as mp_api_writer.
          await tx.unsafe('grant mp_api_writer to current_user')
          const read = await asRole(tx, 'mp_api_writer', () => applyGiftSync(tx as unknown as SqlClient, { kind: 'gift_sync', roomId: room.id }))
          assertEquals(read, { status: 'answered', ok: true, outcome: 'read', count: 1, result: { gifts: list } })
          // The legacy table never saw it.
          const [legacy] = await tx.unsafe(`select count(*)::int as n from public.multiplayer_rooms where code = $1`, [room.code])
          assertEquals(legacy.n, 0)
        })
      })
      await t.step('the same payment on two connections at the same moment: one row, the second call answers duplicate', async () => {
        const a = connectSettlementSql(url as string, 1)
        const b = connectSettlementSql(url as string, 1)
        const owner = sql as unknown as SqlTx
        const users: string[] = []
        let roomId: string | null = null
        let release = () => {}
        const gate = new Promise<void>((resolve) => { release = resolve })
        try {
          // Committed rows: each one is put on the clean-up list as soon as it exists.
          const payer = await createUser(owner)
          users.push(payer)
          const recipient = await createUser(owner)
          users.push(recipient)
          const room = crypto.randomUUID()
          roomId = room
          await sql.unsafe(`insert into public.multiplayer_room_directory (room_id, code, status) values ($1::uuid, $2, 'live')`, [room, code()])
          for (const client of [a, b]) await client.unsafe('set role service_role')
          const [{ pid }] = await b.unsafe('select pg_backend_pid() as pid')
          // A records and holds its transaction open; B's insert waits on A's key.
          let first: Record<string, unknown> | null = null
          const held = Promise.resolve(a.begin(async (tx) => {
            first = await recordGift(tx, room, 'charge:race', payer, recipient, 'member')
            await gate
          }))
          held.catch(() => {})
          for (let poll = 0; poll < 500 && first === null; poll += 1) await new Promise((resolve) => setTimeout(resolve, 10))
          assert(first !== null, 'the first call answered')
          // Settled into a value at once: a rejection must reach the assertion below, not end the run
          // before the clean-up.
          const second = Promise.resolve(recordGift(b as unknown as SqlTx, room, 'charge:race', payer, recipient, 'member'))
            .then((answer) => ({ answer }), (error) => ({ error: String(error) }))
          let waiting = false
          for (let poll = 0; poll < 500 && !waiting; poll += 1) {
            const [row] = await sql.unsafe(`select exists (select 1 from pg_locks where pid = $1::int and not granted) as waiting`, [pid])
            waiting = row.waiting === true
            if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10))
          }
          assertEquals(waiting, true, 'the second call waits for the first')
          release()
          await held
          const eventId = await md5(owner, 'charge:race')
          assertEquals(first, { recorded: true, reason: null, eventId })
          assertEquals(await second, { answer: { recorded: false, reason: 'duplicate', eventId } })
          assertEquals((await rowsOf(owner, room)).length, 1)
        } finally {
          release()
          for (const client of [a, b]) await (client as unknown as { end(): Promise<void> }).end()
          if (roomId) await sql.unsafe(`delete from public.multiplayer_room_directory where room_id = $1::uuid`, [roomId])
          if (users.length > 0) await sql.unsafe(`delete from auth.users where id = any($1::text[]::uuid[])`, [`{${users.join(',')}}`])
        }
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
