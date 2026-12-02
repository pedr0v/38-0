// The room limits of an account across both runtimes (migration 0250) against the db:verify database:
// public.mp_room_live_rooms as service_role (the legacy Edge Function) and mp_api_reader;
// the mp-api ticket route gets the same limits via public.mp_room_prepare_ticket (0255), as
// mp_api_writer through ROOM_TICKET_QUERY of roomTicketClaims.ts.
// Issue #1, Phase 3 (4/7, "Rooms, directory and limits"): required before MP_ROOM_RUNTIME do-percent.
//
// Run by scripts/verify-migrations.mjs with the read API suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomLiveRoomsDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step runs in one transaction that is rolled back. Fixtures are written as postgres; the reads
// run after `set local role <role>` and an empty search_path, the session the role gets at login.
// Inside a transaction now() is the transaction start, so a fixture stamped now() - x is exactly x old.
import { assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { ENGINE_VERSION } from '../../src/engine/engineVersion.ts'
import {
  multiplayerJoinLimitReached,
  multiplayerLiveRoomsOf,
  multiplayerTicketAtJoinLimit,
} from '../../supabase/functions/_shared/multiplayerRoomLimits.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { readRoomTicket, ROOM_TICKET_QUERY } from '../../workers/mp-api/src/roomTicketClaims.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const LIVE = 'public.mp_room_live_rooms(uuid, text)'

class Rollback extends Error {}

async function inRollback(sql: SqlClient, fn: (tx: SqlTx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe('grant mp_api_reader to current_user')
      await tx.unsafe('grant mp_api_writer to current_user')
      await fn(tx)
      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
}

type Role = 'service_role' | 'mp_api_reader'

/** Runs `fn` as `role` with the empty search_path of a deployed session, then back to postgres. */
async function as<T>(tx: SqlTx, role: Role | 'mp_api_writer', fn: () => Promise<T>): Promise<T> {
  await tx.unsafe(`set local role ${role}`)
  await tx.unsafe(`set local search_path = ''`)
  const answer = await fn()
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
  return answer
}

type Live = { hosts_directory_room: boolean; directory_joined: number; legacy_joined: number }

/** The row of the function, read as `role`; both roles must read the same row. */
async function live(tx: SqlTx, userId: string, code: string | null = null): Promise<Live> {
  const answers: Live[] = []
  for (const role of ['service_role', 'mp_api_reader'] as const) {
    const rows = await as(tx, role, async () => [...await tx.unsafe(`select * from public.mp_room_live_rooms($1::uuid, $2::text)`, [userId, code])])
    assertEquals(rows.length, 1, 'one row')
    answers.push(rows[0] as Live)
  }
  assertEquals(answers[0], answers[1], 'service_role and mp_api_reader read the same row')
  return answers[0]
}

async function createUser(tx: SqlTx): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, `room-limits-${id.slice(0, 8)}@example.test`])
  return id
}

function code(): string {
  return `C${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`
}

type LegacyRoom = { creator: string | null; seatUser: string; status?: string; updatedAgo?: string; draftStatus?: string; cpu?: boolean }

/** A legacy room (multiplayer_rooms) with one seat, as the Edge Function writes them. */
async function legacyRoom(tx: SqlTx, room: LegacyRoom): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`
    insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed, engine_version,
      creator_auth_user_id, updated_at)
    values ($1::uuid, $2, 'public', 'brasileirao', 'brasileirao', 'roundRobin', 20, $3, 1, $4::integer, $5::uuid,
      now() - $6::text::interval)`,
  [id, `L${id.replace(/-/g, '').slice(0, 6).toUpperCase()}`, room.status ?? 'lobby', ENGINE_VERSION, room.creator, room.updatedAgo ?? '0'])
  await tx.unsafe(`
    insert into public.multiplayer_players (room_id, slot_number, display_name, guest_token_hash, draft_status, auth_user_id, is_cpu)
    values ($1::uuid, 1, 'Seat 1', $2, $3, $4::uuid, $5)`,
  [id, `hash-${id}`, room.draftStatus ?? 'joined', room.seatUser, room.cpu ?? false])
  const [stored] = await tx.unsafe(`select status, updated_at >= now() - $2::text::interval as kept from public.multiplayer_rooms where id = $1::uuid`, [id, room.updatedAgo ?? '0'])
  assertEquals(stored, { status: room.status ?? 'lobby', kept: true }, 'legacy fixture as written')
  return id
}

type DirectoryRoom = { host: string | null; status?: string; createdAgo?: string; members?: { user: string; active: boolean }[] }

/** A directory row (0246) written by the owner, with its member rows. */
async function directoryRoom(tx: SqlTx, room: DirectoryRoom): Promise<{ id: string; code: string }> {
  const id = crypto.randomUUID()
  const roomCode = code()
  await tx.unsafe(`
    insert into public.multiplayer_room_directory (room_id, code, host_user_id, client_request_id, visibility, competition, capacity, status, created_at)
    values ($1::uuid, $2, $3::uuid, $4, 'public', 'brasileirao', 20, $5, now() - $6::text::interval)`,
  [id, roomCode, room.host, `req-${crypto.randomUUID()}`, room.status ?? 'lobby', room.createdAgo ?? '0'])
  for (const member of room.members ?? []) {
    await tx.unsafe(`
      insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq, joined_at, left_at)
      values ($1::uuid, $2::uuid, $3, $4, 2, now(), case when $4 then null else now() end)`,
    [id, member.user, crypto.randomUUID(), member.active])
  }
  return { id, code: roomCode }
}

const NONE: Live = { hosts_directory_room: false, directory_joined: 0, legacy_joined: 0 }

Deno.test({
  name: 'room limits across both runtimes: mp_room_live_rooms as service_role and mp_api_reader',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('a stable definer with an empty search_path, executable by service_role and mp_api_reader only', async () => {
        const [row] = await sql.unsafe(`
          select p.prosecdef, p.proconfig, p.provolatile::text as volatility,
            has_function_privilege('service_role', p.oid, 'execute') as service_role,
            has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
            has_function_privilege('mp_api_writer', p.oid, 'execute') as writer,
            has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
            exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0) as public
          from pg_proc p where p.oid = '${LIVE}'::regprocedure`)
        assertEquals(row, {
          prosecdef: true,
          proconfig: ['search_path=""'],
          volatility: 's',
          service_role: true,
          reader: true,
          writer: false,
          anon: false,
          authenticated: false,
          public: false,
        })
        // Refused by the database, not only by the catalog.
        for (const role of ['anon', 'authenticated', 'mp_api_writer']) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await tx.unsafe(`set local role ${role}`)
              await tx.unsafe(`select * from public.mp_room_live_rooms($1::uuid, null)`, [crypto.randomUUID()])
            }),
            Error,
            'permission denied',
            role,
          )
        }
        // The reader still reads none of the tables the function reads.
        for (const table of ['multiplayer_rooms', 'multiplayer_players', 'multiplayer_room_directory', 'multiplayer_room_members']) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await as(tx, 'mp_api_reader', () => Promise.resolve(tx.unsafe(`select count(*) from public.${table}`)))
            }),
            Error,
            'permission denied',
            table,
          )
        }
      })

      await t.step('an account with no room, an unknown account and a null or unknown code: nothing', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          assertEquals(await live(tx, user), NONE)
          assertEquals(await live(tx, user, 'ZZZZZZZ'), NONE)
          assertEquals(await live(tx, crypto.randomUUID()), NONE)
          // Another account's rooms are not this account's.
          const other = await createUser(tx)
          await legacyRoom(tx, { creator: user, seatUser: other })
          await directoryRoom(tx, { host: user, createdAgo: '3 minutes', members: [{ user: other, active: true }] })
          const third = await createUser(tx)
          assertEquals(await live(tx, third), NONE)
        })
      })

      await t.step('hosts_directory_room: the directory branch of hosts_active_room (0249), case by case', async () => {
        const cases: { label: string; room: (user: string, other: string) => DirectoryRoom; hosts: boolean }[] = [
          { label: 'pending create, now, no member row', room: (user) => ({ host: user }), hosts: true },
          { label: 'pending create, exactly 2 min ago', room: (user) => ({ host: user, createdAgo: '2 minutes' }), hosts: true },
          { label: 'no seat after 2m01s', room: (user) => ({ host: user, createdAgo: '121 seconds' }), hosts: false },
          { label: '3 min, its seat active', room: (user) => ({ host: user, createdAgo: '3 minutes', members: [{ user, active: true }] }), hosts: true },
          { label: '3 min, its seat released', room: (user) => ({ host: user, createdAgo: '3 minutes', members: [{ user, active: false }] }), hosts: false },
          { label: '3 min, another account sits', room: (user, other) => ({ host: user, createdAgo: '3 minutes', members: [{ user: other, active: true }] }), hosts: false },
          { label: 'live, 5h59m, seat active', room: (user) => ({ host: user, status: 'live', createdAgo: '5 hours 59 minutes', members: [{ user, active: true }] }), hosts: true },
          { label: 'finished, now', room: (user) => ({ host: user, status: 'finished' }), hosts: false },
          { label: '6h01m, seat active', room: (user) => ({ host: user, createdAgo: '6 hours 1 minute', members: [{ user, active: true }] }), hosts: false },
          { label: 'hosted by another account, it sits there', room: (user, other) => ({ host: other, createdAgo: '3 minutes', members: [{ user, active: true }] }), hosts: false },
          { label: 'no host (an account deleted)', room: () => ({ host: null }), hosts: false },
        ]
        for (const entry of cases) {
          await inRollback(sql, async (tx) => {
            const user = await createUser(tx)
            const other = await createUser(tx)
            await directoryRoom(tx, entry.room(user, other))
            const row = await live(tx, user)
            assertEquals(row.hosts_directory_room, entry.hosts, entry.label)
            // The same answer as the create route's own read, for a request of another room.
            const [create] = await as(tx, 'mp_api_writer', async () => [
              ...await tx.unsafe(`select hosts_active_room from public.mp_room_create_claims($1::uuid, 'req-another-one', $2::integer)`, [user, ENGINE_VERSION]),
            ])
            assertEquals(create.hosts_active_room, entry.hosts, `${entry.label}: mp_room_create_claims`)
          })
        }
        // A legacy room the account hosts is the legacy reads' business, not this flag's.
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          await legacyRoom(tx, { creator: user, seatUser: user })
          assertEquals(await live(tx, user), NONE)
        })
      })

      await t.step('directory_joined: live rooms it sits in and does not host, the room of the code aside', async () => {
        const cases: { label: string; room: (user: string, other: string) => DirectoryRoom; joined: number }[] = [
          { label: 'another host, seat active', room: (user, other) => ({ host: other, members: [{ user, active: true }] }), joined: 1 },
          { label: 'another host, drafting', room: (user, other) => ({ host: other, status: 'drafting', members: [{ user, active: true }] }), joined: 1 },
          { label: 'another host, live, 5h59m', room: (user, other) => ({ host: other, status: 'live', createdAgo: '5 hours 59 minutes', members: [{ user, active: true }] }), joined: 1 },
          { label: 'no host (an account deleted), seat active', room: (user) => ({ host: null, members: [{ user, active: true }] }), joined: 1 },
          { label: 'seat released', room: (user, other) => ({ host: other, members: [{ user, active: false }] }), joined: 0 },
          { label: 'finished', room: (user, other) => ({ host: other, status: 'finished', members: [{ user, active: true }] }), joined: 0 },
          { label: '6h01m', room: (user, other) => ({ host: other, createdAgo: '6 hours 1 minute', members: [{ user, active: true }] }), joined: 0 },
          { label: 'its own room', room: (user) => ({ host: user, members: [{ user, active: true }] }), joined: 0 },
          { label: 'another account sits', room: (_user, other) => ({ host: other, members: [{ user: other, active: true }] }), joined: 0 },
        ]
        for (const entry of cases) {
          await inRollback(sql, async (tx) => {
            const user = await createUser(tx)
            const other = await createUser(tx)
            const room = await directoryRoom(tx, entry.room(user, other))
            assertEquals((await live(tx, user)).directory_joined, entry.joined, entry.label)
            assertEquals((await live(tx, user, code())).directory_joined, entry.joined, `${entry.label}: another code`)
            // The room of the ticket is never counted in its own limit.
            assertEquals((await live(tx, user, room.code)).directory_joined, 0, `${entry.label}: its own code`)
          })
        }
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const other = await createUser(tx)
          const rooms = []
          for (let index = 0; index < 3; index += 1) rooms.push(await directoryRoom(tx, { host: other, members: [{ user, active: true }] }))
          assertEquals((await live(tx, user)).directory_joined, 3)
          assertEquals((await live(tx, user, rooms[0].code)).directory_joined, 2)
        })
      })

      await t.step('legacy_joined: assertCanJoinRoom of the legacy runtime with its 6 hours', async () => {
        const cases: { label: string; room: (user: string, other: string) => LegacyRoom; joined: number }[] = [
          { label: 'another creator, lobby', room: (user, other) => ({ creator: other, seatUser: user }), joined: 1 },
          { label: 'another creator, live', room: (user, other) => ({ creator: other, seatUser: user, status: 'live' }), joined: 1 },
          { label: 'seat confirmed', room: (user, other) => ({ creator: other, seatUser: user, draftStatus: 'confirmed' }), joined: 1 },
          { label: 'updated exactly 6 h ago', room: (user, other) => ({ creator: other, seatUser: user, updatedAgo: '6 hours' }), joined: 1 },
          { label: 'no creator', room: (user) => ({ creator: null, seatUser: user }), joined: 1 },
          { label: 'updated 6h01m ago', room: (user, other) => ({ creator: other, seatUser: user, updatedAgo: '6 hours 1 minute' }), joined: 0 },
          { label: 'finished', room: (user, other) => ({ creator: other, seatUser: user, status: 'finished' }), joined: 0 },
          { label: 'seat left', room: (user, other) => ({ creator: other, seatUser: user, draftStatus: 'left' }), joined: 0 },
          { label: 'a CPU seat', room: (user, other) => ({ creator: other, seatUser: user, cpu: true }), joined: 0 },
          { label: 'it created the room', room: (user) => ({ creator: user, seatUser: user }), joined: 0 },
        ]
        for (const entry of cases) {
          await inRollback(sql, async (tx) => {
            const user = await createUser(tx)
            const other = await createUser(tx)
            await legacyRoom(tx, entry.room(user, other))
            const row = await live(tx, user, code())
            assertEquals(row.legacy_joined, entry.joined, entry.label)
            assertEquals(row.directory_joined, 0, entry.label)
          })
        }
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const other = await createUser(tx)
          for (let index = 0; index < 3; index += 1) await legacyRoom(tx, { creator: other, seatUser: user })
          assertEquals((await live(tx, user)).legacy_joined, 3)
        })
      })

      await t.step('no seat of the room of the code: its member rows, active, released or missing, change nothing', async () => {
        // The member rows reach the directory through the room's outbox and can be late both ways (a
        // seat whose row has not landed, a `leave` whose row is still active): whether the account
        // sits in the room of the ticket is the room's answer (RoomDO.seatHeld), not the directory's.
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const other = await createUser(tx)
          await legacyRoom(tx, { creator: other, seatUser: user })
          const rooms = {
            seated: await directoryRoom(tx, { host: other, members: [{ user, active: true }] }),
            released: await directoryRoom(tx, { host: other, members: [{ user, active: false }] }),
            noRow: await directoryRoom(tx, { host: other, members: [{ user: other, active: true }] }),
            hostedNoRow: await directoryRoom(tx, { host: user, createdAgo: '3 minutes' }),
            hostedSeated: await directoryRoom(tx, { host: user, createdAgo: '3 minutes', members: [{ user, active: true }] }),
          }
          // Every other room counts as itself: the seated one is the only directory room joined.
          const expected = (code: string) => ({ hosts_directory_room: true, directory_joined: code === rooms.seated.code ? 0 : 1, legacy_joined: 1 })
          for (const [label, room] of Object.entries(rooms)) {
            const row = await live(tx, user, room.code)
            assertEquals(row, expected(room.code), label)
            assertEquals(Object.keys(row).sort(), ['directory_joined', 'hosts_directory_room', 'legacy_joined'], `${label}: no column about the room of the code`)
          }
        })
      })

      await t.step('ticket preparation matches canonical limits and subscribes before the RoomDO limit decision', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const other = await createUser(tx)
          const name = `Limite ${user.slice(0, 8)}`
          await tx.unsafe(`update public.profiles set display_name = $2 where id = $1::uuid`, [user, name])
          const legacy = await legacyRoom(tx, { creator: other, seatUser: user })
          const joined = await directoryRoom(tx, { host: other, members: [{ user, active: true }] })
          const third = await directoryRoom(tx, { host: other })
          assertEquals(ROOM_TICKET_QUERY, 'select * from public.mp_room_prepare_ticket($1::uuid, $2::text)')
          const read = async (roomCode: string) => {
            const ticket = await as(tx, 'mp_api_writer', () => readRoomTicket(tx, user, roomCode))
            if (ticket.outcome !== 'subscribed') throw new Error(`expected subscribed, got ${ticket.outcome}`)
            assertEquals(ticket.live, multiplayerLiveRoomsOf(await live(tx, user, roomCode)), 'canonical limits')
            return ticket
          }

          const forThird = await read(third.code)
          assertEquals(forThird.account.displayName, name)
          assertEquals(forThird.live, { hostsDirectoryRoom: false, directoryJoined: 1, legacyJoined: 1 })
          assertEquals(multiplayerTicketAtJoinLimit(forThird.live), true, 'a third room: at the limit, the room decides')
          const [enrollment] = await tx.unsafe(`
            select (select count(*)::int from public.mp_room_account_subscriptions where room_id = $1::uuid and user_id = $2::uuid) as links,
              (select count(*)::int from public.multiplayer_room_members where room_id = $1::uuid and user_id = $2::uuid) as seats`,
          [third.id, user])
          assertEquals(enrollment, { links: 1, seats: 0 }, 'pre-enrolled even if RoomDO denies a seat')
          assertEquals(await as(tx, 'service_role', () => readRoomTicket(tx, user, third.code)), forThird)

          // The room it sits in is not counted in its own limit: under it, nothing to ask.
          const forJoined = await read(joined.code)
          assertEquals(forJoined.live, { hostsDirectoryRoom: false, directoryJoined: 0, legacyJoined: 1 })
          assertEquals(multiplayerTicketAtJoinLimit(forJoined.live), false, 'its own seat, one other room')
          // With a second legacy room the account is at the limit for its own room too: the route asks
          // the room, whatever the member row says.
          const second = await legacyRoom(tx, { creator: other, seatUser: user })
          assertEquals(multiplayerTicketAtJoinLimit((await read(joined.code)).live), true, 'its own seat, two other rooms')
          // Once the legacy seats are given up, the third room is the second: under the limit.
          await tx.unsafe(`update public.multiplayer_players set draft_status = 'left' where room_id in ($1::uuid, $2::uuid)`, [legacy, second])
          await directoryRoom(tx, { host: user })
          const afterLeaves = await read(third.code)
          assertEquals(afterLeaves.live, { hostsDirectoryRoom: true, directoryJoined: 1, legacyJoined: 0 })
          assertEquals(multiplayerTicketAtJoinLimit(afterLeaves.live), false, 'after the legacy leaves')
        })
      })

      await t.step('the legacy Edge Function: a hosted Durable Object room blocks a create, two joined rooms block a join', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const other = await createUser(tx)
          const edge = async () => multiplayerLiveRoomsOf(await as(tx, 'service_role', async () => (await tx.unsafe(`select * from public.mp_room_live_rooms($1::uuid, null)`, [user]))[0]))
          assertEquals((await edge()).hostsDirectoryRoom, false)
          await directoryRoom(tx, { host: user })
          assertEquals((await edge()).hostsDirectoryRoom, true)
          // One legacy room joined (counted by the Edge Function itself) + one directory room = the limit.
          await directoryRoom(tx, { host: other, members: [{ user, active: true }] })
          assertEquals(multiplayerJoinLimitReached(1 + (await edge()).directoryJoined), true)
          assertEquals(multiplayerJoinLimitReached(0 + (await edge()).directoryJoined), false)
        })
      })

      await t.step('the function writes nothing', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const other = await createUser(tx)
          const room = await directoryRoom(tx, { host: other, members: [{ user, active: true }] })
          await legacyRoom(tx, { creator: other, seatUser: user })
          const counts = async () => (await tx.unsafe(`
            select (select count(*)::int from public.multiplayer_room_directory) as directory,
              (select count(*)::int from public.multiplayer_room_members) as members,
              (select count(*)::int from public.multiplayer_rooms) as rooms,
              (select count(*)::int from public.multiplayer_players) as players`))[0]
          const before = await counts()
          await live(tx, user, room.code)
          await live(tx, user)
          assertEquals(await counts(), before)
        })
        await sql.begin(async (tx) => {
          await tx.unsafe(`select * from public.mp_room_live_rooms($1::uuid, 'ABC2345')`, [crypto.randomUUID()])
          const [xact] = await tx.unsafe(`select pg_current_xact_id_if_assigned() is null as none`)
          assertEquals(xact.none, true)
        })
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
