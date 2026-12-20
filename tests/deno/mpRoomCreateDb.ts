// What the create route of mp-api reads and writes (workers/mp-api/src/roomCreate.ts,
// `POST /v1/rooms`) against the db:verify database, as the role it deploys with (mp_api_writer):
// public.mp_room_create_claims (migration 0249) and the directory insert (0246, 0247). Issue #1,
// Phase 3 (4/7, create route).
//
// Run by scripts/verify-migrations.mjs with the read API suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomCreateDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step runs in one transaction that is rolled back, so nothing it writes stays. Fixtures are
// written as postgres; the claims and the insert run after `set local role mp_api_writer` and an
// empty search_path, the session the role gets at login. Inside a transaction now() is the
// transaction start, so a fixture stamped now() is exactly as old as the function sees "now".
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { ENGINE_VERSION } from '../../src/engine/engineVersion.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'

// The route module reads the Worker's ambient types (KVNamespace, RateLimit, Hyperdrive,
// DurableObjectNamespace in env.ts), which Deno's type check does not know. It runs fine in Deno,
// so it is imported at run time through a specifier the type check does not follow, and typed here.
type CreateClaims = {
  account: { displayName: string | null; member: boolean; admin: boolean; mod: boolean; chatBan: { until: number | null } | null; authVersion: number }
  patron: boolean
  engineStartsAtMs: number | null
  hostsActiveRoom: boolean
  existing: { roomId: string; code: string; visibility: string; competition: string; capacity: number } | null
}
type RoomRequest = { competition: string; visibility: string; capacity: number }
type RouteModule = {
  ROOM_CREATE_CLAIMS_QUERY: string
  ROOM_DIRECTORY_INSERT: string
  ROOM_RESERVATION_QUERY: string
  createClaimsOf: (row: Record<string, unknown> | undefined) => CreateClaims
  roomRequestMatches: (request: RoomRequest, room: RoomRequest) => boolean
}
const ROUTE_MODULE = '../../workers/mp-api/src/roomCreate.ts'
const route = await import(ROUTE_MODULE) as RouteModule
const { ROOM_CREATE_CLAIMS_QUERY, ROOM_DIRECTORY_INSERT, ROOM_RESERVATION_QUERY, createClaimsOf, roomRequestMatches } = route

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const CREATE = 'public.mp_room_create_claims(uuid, text, integer)'
// The claims the route shares with a room ticket (mp_room_ticket_claims, 0245), as text.
const TICKET_COLUMNS = `display_name, is_member, is_admin, is_moderator, chat_banned, chat_ban_until_ms, auth_version::text as auth_version`

class Rollback extends Error {}

/** Runs `fn` in a transaction that is rolled back; postgres may switch to mp_api_writer inside it. */
async function inRollback(sql: SqlClient, fn: (tx: SqlTx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe('grant mp_api_writer to current_user')
      await fn(tx)
      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
}

/**
 * Runs `fn` as the deployed writer (its role and its search_path), then back to postgres. A failing
 * `fn` leaves the transaction aborted, so its error goes out as it is.
 */
async function asWriter<T>(tx: SqlTx, fn: () => Promise<T>): Promise<T> {
  await tx.unsafe('set local role mp_api_writer')
  await tx.unsafe(`set local search_path = ''`)
  const answer = await fn()
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
  return answer
}

/** The claims row the route reads, as the writer, through its own query. */
async function claimsRow(tx: SqlTx, userId: string, requestId: string, version = ENGINE_VERSION): Promise<Record<string, unknown>> {
  const rows = await asWriter(tx, async () => [...await tx.unsafe(ROOM_CREATE_CLAIMS_QUERY, [userId, requestId, version])])
  assertEquals(rows.length, 1, 'one claims row')
  return rows[0] as Record<string, unknown>
}

async function hostsActive(tx: SqlTx, userId: string, requestId: string): Promise<boolean> {
  const row = await claimsRow(tx, userId, requestId)
  assertEquals(typeof row.hosts_active_room, 'boolean')
  return row.hosts_active_room as boolean
}

async function createUser(tx: SqlTx, email?: string | null): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, email === undefined ? `room-create-${id.slice(0, 8)}@example.test` : email])
  return id
}

/** A room code the directory accepts: 7 characters of A-Z0-9. */
function code(): string {
  return `C${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`
}

function requestId(): string {
  return `req-${crypto.randomUUID()}`
}

type LegacyRoom = {
  creator: string
  seatUser: string
  status?: string
  updatedAgo?: string
  draftStatus?: string
  cpu?: boolean
}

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
  const [stored] = await tx.unsafe(`select status from public.multiplayer_rooms where id = $1::uuid`, [id])
  assertEquals(stored.status, room.status ?? 'lobby', 'legacy fixture status')
  return id
}

type DirectoryRoom = {
  host: string | null
  requestId?: string | null
  status?: string
  createdAgo?: string
  /** The member row of an account in the room: active or not. */
  member?: { user: string; active: boolean }
  visibility?: string
  competition?: string
  capacity?: number
}

/** A directory row (0246) written by the owner, with an optional member row. */
async function directoryRoom(tx: SqlTx, room: DirectoryRoom): Promise<{ id: string; code: string }> {
  const id = crypto.randomUUID()
  const roomCode = code()
  await tx.unsafe(`
    insert into public.multiplayer_room_directory (room_id, code, host_user_id, client_request_id, visibility, competition, capacity, status, created_at)
    values ($1::uuid, $2, $3::uuid, $4::text, $5, $6, $7::integer, $8, now() - $9::text::interval)`,
  [id, roomCode, room.host, room.requestId === undefined ? requestId() : room.requestId, room.visibility ?? 'public', room.competition ?? 'brasileirao',
    room.capacity ?? 20, room.status ?? 'lobby', room.createdAgo ?? '0'])
  if (room.member) {
    await tx.unsafe(`
      insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq, joined_at, left_at)
      values ($1::uuid, $2::uuid, $3, $4, 2, now(), case when $4 then null else now() end)`,
    [id, room.member.user, crypto.randomUUID(), room.member.active])
  }
  return { id, code: roomCode }
}

/** The claims row on a connection already set to the writer (the race step). */
async function claimsOn(client: SqlClient, userId: string, requestId: string): Promise<Record<string, unknown>> {
  const rows = [...await client.unsafe(ROOM_CREATE_CLAIMS_QUERY, [userId, requestId, ENGINE_VERSION])]
  assertEquals(rows.length, 1, 'one claims row')
  return rows[0] as Record<string, unknown>
}

/** Waits until the backend `pid` waits for a lock (its insert behind the other try's row). */
async function waitForLock(sql: SqlClient, pid: number): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    const [row] = await sql.unsafe(`select wait_event_type = 'Lock' as waiting from pg_stat_activity where pid = $1::int`, [pid])
    if (row?.waiting === true) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('the second try never waited for the first')
}

const NO_EXISTING = {
  existing_room_id: null,
  existing_code: null,
  existing_visibility: null,
  existing_competition: null,
  existing_capacity: null,
  existing_status: null,
}

function existingOf(row: Record<string, unknown>) {
  return {
    existing_room_id: row.existing_room_id,
    existing_code: row.existing_code,
    existing_visibility: row.existing_visibility,
    existing_competition: row.existing_competition,
    existing_capacity: row.existing_capacity,
    existing_status: row.existing_status,
  }
}

Deno.test({
  name: 'mp-api room create: mp_room_create_claims and the directory insert as mp_api_writer',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('a stable definer with an empty search_path, executable by mp_api_writer and service_role only', async () => {
        const [row] = await sql.unsafe(`
          select p.prosecdef, p.proconfig, p.provolatile::text as volatility,
            has_function_privilege('mp_api_writer', p.oid, 'execute') as writer,
            has_function_privilege('service_role', p.oid, 'execute') as service_role,
            has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
            has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
            exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0) as public
          from pg_proc p where p.oid = '${CREATE}'::regprocedure`)
        assertEquals(row, {
          prosecdef: true,
          proconfig: ['search_path=""'],
          volatility: 's',
          writer: true,
          service_role: true,
          reader: false,
          anon: false,
          authenticated: false,
          public: false,
        })
        // The roles that may not call it are refused by the database, not only by the catalog.
        for (const role of ['anon', 'authenticated', 'mp_api_reader']) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await tx.unsafe(`set local role ${role}`)
              await tx.unsafe(`select * from public.mp_room_create_claims($1::uuid, 'req-12345678', 8)`, [crypto.randomUUID()])
            }),
            Error,
            'permission denied',
            role,
          )
        }
        // The writer still reads none of the tables the function reads.
        for (const statement of ['select count(*) from public.profiles', 'select count(*) from public.multiplayer_rooms', 'select count(*) from public.multiplayer_players']) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await asWriter(tx, () => Promise.resolve(tx.unsafe(statement)))
            }),
            Error,
            'permission denied',
            statement,
          )
        }
      })

      await t.step('name, membership, roles, ban and version are those of mp_room_ticket_claims', async () => {
        await inRollback(sql, async (tx) => {
          const tag = crypto.randomUUID().slice(0, 8)
          const users = {
            plain: await createUser(tx),
            member: await createUser(tx),
            admin: await createUser(tx, ' admin@example.invalid '),
            moderator: await createUser(tx),
            noProfile: await createUser(tx),
          }
          await tx.unsafe(`update public.profiles set display_name = $2 where id = $1::uuid`, [users.plain, `Plain ${tag}`])
          await tx.unsafe(`update public.profiles set paid = true, paid_until = now() + interval '30 days' where id = $1::uuid`, [users.member])
          await tx.unsafe(`insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values ($1::uuid, 'db-verify')`, [users.moderator])
          await tx.unsafe(`insert into public.multiplayer_chat_bans (auth_user_id, banned_until, created_by) values ($1::uuid, '2031-01-02T03:04:05.678901Z', 'db-verify')`, [users.moderator])
          await tx.unsafe(`delete from public.profiles where id = $1::uuid`, [users.noProfile])

          const ticket = async (id: string) => {
            const rows = await tx.unsafe(`select ${TICKET_COLUMNS} from public.mp_room_ticket_claims($1::uuid)`, [id])
            assertEquals(rows.length, 1, `ticket claims of ${id}`)
            return rows[0]
          }
          const create = async (id: string) => {
            const row = await claimsRow(tx, id, requestId())
            return {
              display_name: row.display_name,
              is_member: row.is_member,
              is_admin: row.is_admin,
              is_moderator: row.is_moderator,
              chat_banned: row.chat_banned,
              chat_ban_until_ms: row.chat_ban_until_ms,
              auth_version: String(row.auth_version),
            }
          }
          for (const [key, id] of Object.entries(users)) {
            assertEquals<Record<string, unknown>>(await create(id), { ...(await ticket(id)) }, key)
          }
          // And the values themselves, so the comparison above is not between two empty answers.
          const plain = { display_name: null, is_member: false, is_admin: false, is_moderator: false, chat_banned: false, chat_ban_until_ms: null, auth_version: '0' }
          assertEquals(await create(users.plain), { ...plain, display_name: `Plain ${tag}` })
          assertEquals({ ...(await create(users.member)), display_name: null }, { ...plain, is_member: true })
          assertEquals({ ...(await create(users.admin)), display_name: null }, { ...plain, is_admin: true })
          assertEquals({ ...(await create(users.moderator)), display_name: null }, {
            ...plain,
            is_moderator: true,
            chat_banned: true,
            chat_ban_until_ms: String(Date.parse('2031-01-02T03:04:05.679Z')),
            auth_version: '2',
          })
          // An account with no profile row reads as a plain account.
          assertEquals(await create(users.noProfile), plain)
          assertEquals((await claimsRow(tx, users.noProfile, requestId())).is_patron, false)
        })
      })

      await t.step('is_patron: an active membership and a patron_until ahead of now', async () => {
        await inRollback(sql, async (tx) => {
          const cases: { paid: boolean; paidUntil: string | null; patronUntil: string | null; patron: boolean; member: boolean }[] = [
            // A Patrono clock without a membership is not a Patrono.
            { paid: false, paidUntil: null, patronUntil: '30 days', patron: false, member: false },
            { paid: false, paidUntil: '30 days', patronUntil: '30 days', patron: false, member: false },
            // A lapsed membership with a Patrono clock still ahead.
            { paid: true, paidUntil: '-1 second', patronUntil: '30 days', patron: false, member: false },
            { paid: true, paidUntil: null, patronUntil: '30 days', patron: true, member: true },
            { paid: true, paidUntil: '30 days', patronUntil: '30 days', patron: true, member: true },
            { paid: true, paidUntil: '30 days', patronUntil: '1 second', patron: true, member: true },
            { paid: true, paidUntil: '30 days', patronUntil: '0', patron: false, member: true },
            { paid: true, paidUntil: '30 days', patronUntil: '-1 second', patron: false, member: true },
            { paid: true, paidUntil: '30 days', patronUntil: null, patron: false, member: true },
            { paid: true, paidUntil: null, patronUntil: null, patron: false, member: true },
          ]
          for (const entry of cases) {
            const user = await createUser(tx)
            await tx.unsafe(`
              update public.profiles set paid = $2,
                paid_until = now() + $3::text::interval,
                patron_until = now() + $4::text::interval
              where id = $1::uuid`, [user, entry.paid, entry.paidUntil, entry.patronUntil])
            const row = await claimsRow(tx, user, requestId())
            assertEquals({ member: row.is_member, patron: row.is_patron }, { member: entry.member, patron: entry.patron }, JSON.stringify(entry))
            assertEquals(createClaimsOf(row).patron, entry.patron, `parsed ${JSON.stringify(entry)}`)
          }
        })
      })

      await t.step('engine_starts_at_ms: engine_version_starts_at in epoch milliseconds, null without a start', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const [direct] = await tx.unsafe(`
            select to_char(public.engine_version_starts_at(8) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as at,
              public.engine_version_starts_at(99) is null as none_99,
              public.engine_version_starts_at(7) is null as none_7`)
          assert(typeof direct.at === 'string', 'engine version 8 has a start')
          // Microseconds floored to the millisecond, from the text of the timestamp.
          const [whole, micros] = (direct.at as string).split('.')
          const expected = Date.parse(`${whole}Z`) + Math.floor(Number(micros) / 1000)
          assert(Number.isSafeInteger(expected))
          const eight = await claimsRow(tx, user, requestId(), 8)
          assertEquals(eight.engine_starts_at_ms, String(expected))
          assertEquals(createClaimsOf(eight).engineStartsAtMs, expected)
          assertEquals([direct.none_99, direct.none_7], [true, true])
          for (const version of [99, 7]) {
            const row = await claimsRow(tx, user, requestId(), version)
            assertEquals(row.engine_starts_at_ms, null, `version ${version}`)
            assertEquals(createClaimsOf(row).engineStartsAtMs, null, `parsed version ${version}`)
          }
        })
      })

      await t.step('hosts_active_room, legacy runtime: a room it created, not finished, updated in 6 h, where it still sits', async () => {
        const cases: { label: string; room: (user: string, other: string) => LegacyRoom; active: boolean }[] = [
          { label: 'lobby, now', room: (user) => ({ creator: user, seatUser: user }), active: true },
          { label: 'drafting', room: (user) => ({ creator: user, seatUser: user, status: 'drafting' }), active: true },
          { label: 'ready', room: (user) => ({ creator: user, seatUser: user, status: 'ready' }), active: true },
          { label: 'live', room: (user) => ({ creator: user, seatUser: user, status: 'live' }), active: true },
          { label: 'seat confirmed', room: (user) => ({ creator: user, seatUser: user, draftStatus: 'confirmed' }), active: true },
          { label: 'updated 5h59m ago', room: (user) => ({ creator: user, seatUser: user, updatedAgo: '5 hours 59 minutes' }), active: true },
          { label: 'updated exactly 6 h ago', room: (user) => ({ creator: user, seatUser: user, updatedAgo: '6 hours' }), active: true },
          { label: 'finished', room: (user) => ({ creator: user, seatUser: user, status: 'finished' }), active: false },
          { label: 'updated 6h01m ago', room: (user) => ({ creator: user, seatUser: user, updatedAgo: '6 hours 1 minute' }), active: false },
          { label: 'updated 7 h ago', room: (user) => ({ creator: user, seatUser: user, updatedAgo: '7 hours' }), active: false },
          { label: 'seat left', room: (user) => ({ creator: user, seatUser: user, draftStatus: 'left' }), active: false },
          { label: 'created by another account', room: (user, other) => ({ creator: other, seatUser: user }), active: false },
          { label: 'its seat is a CPU seat', room: (user) => ({ creator: user, seatUser: user, cpu: true }), active: false },
          { label: 'it created the room, another account sits', room: (user, other) => ({ creator: user, seatUser: other }), active: false },
        ]
        for (const entry of cases) {
          await inRollback(sql, async (tx) => {
            const user = await createUser(tx)
            const other = await createUser(tx)
            assertEquals(await hostsActive(tx, user, requestId()), false, `${entry.label}: before the room`)
            await legacyRoom(tx, entry.room(user, other))
            assertEquals(await hostsActive(tx, user, requestId()), entry.active, entry.label)
          })
        }
      })

      await t.step('hosts_active_room, directory: a room it hosts, not finished, younger than 6 h, where it sits or created in 2 min', async () => {
        const cases: { label: string; room: (user: string, other: string) => DirectoryRoom; active: boolean }[] = [
          { label: 'pending create, now, no member row', room: (user) => ({ host: user }), active: true },
          { label: 'pending create, 1m59s ago', room: (user) => ({ host: user, createdAgo: '119 seconds' }), active: true },
          { label: 'pending create, exactly 2 min ago', room: (user) => ({ host: user, createdAgo: '2 minutes' }), active: true },
          { label: 'no seat after 2m01s', room: (user) => ({ host: user, createdAgo: '121 seconds' }), active: false },
          { label: 'no seat after 3 min', room: (user) => ({ host: user, createdAgo: '3 minutes' }), active: false },
          { label: '3 min, its seat active', room: (user) => ({ host: user, createdAgo: '3 minutes', member: { user, active: true } }), active: true },
          { label: '3 min, its seat released', room: (user) => ({ host: user, createdAgo: '3 minutes', member: { user, active: false } }), active: false },
          { label: '3 min, another account sits', room: (user, other) => ({ host: user, createdAgo: '3 minutes', member: { user: other, active: true } }), active: false },
          { label: 'drafting, 3 min, seat active', room: (user) => ({ host: user, status: 'drafting', createdAgo: '3 minutes', member: { user, active: true } }), active: true },
          { label: 'live, 5h59m, seat active', room: (user) => ({ host: user, status: 'live', createdAgo: '5 hours 59 minutes', member: { user, active: true } }), active: true },
          { label: 'finished, now', room: (user) => ({ host: user, status: 'finished' }), active: false },
          { label: 'finished, 3 min, seat active', room: (user) => ({ host: user, status: 'finished', createdAgo: '3 minutes', member: { user, active: true } }), active: false },
          { label: '6h01m, seat active', room: (user) => ({ host: user, createdAgo: '6 hours 1 minute', member: { user, active: true } }), active: false },
          { label: '7 h, seat active', room: (user) => ({ host: user, createdAgo: '7 hours', member: { user, active: true } }), active: false },
          { label: 'hosted by another account, now', room: (_user, other) => ({ host: other }), active: false },
          { label: 'hosted by another account, it sits there', room: (user, other) => ({ host: other, createdAgo: '3 minutes', member: { user, active: true } }), active: false },
          { label: 'no host (an account deleted)', room: () => ({ host: null }), active: false },
          { label: 'its room with no request id, now', room: (user) => ({ host: user, requestId: null }), active: true },
        ]
        for (const entry of cases) {
          await inRollback(sql, async (tx) => {
            const user = await createUser(tx)
            const other = await createUser(tx)
            assertEquals(await hostsActive(tx, user, requestId()), false, `${entry.label}: before the room`)
            await directoryRoom(tx, entry.room(user, other))
            assertEquals(await hostsActive(tx, user, requestId()), entry.active, entry.label)
          })
        }

        // The room of this same request is not another live room: a retry gets it back instead.
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const mine = requestId()
          const room = await directoryRoom(tx, { host: user, requestId: mine })
          const retry = await claimsRow(tx, user, mine)
          assertEquals(retry.hosts_active_room, false, 'the room of this request')
          assertEquals(retry.existing_room_id, room.id)
          // The same room seen from another request of the account is a pending create.
          assertEquals(await hostsActive(tx, user, requestId()), true, 'the same room from another request')
          // With its seat, after the pending window: still not counted for its own request.
          await tx.unsafe(`update public.multiplayer_room_directory set created_at = now() - interval '3 minutes' where room_id = $1::uuid`, [room.id])
          await tx.unsafe(`
            insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq, joined_at)
            values ($1::uuid, $2::uuid, 'seat-1', true, 2, now())`, [room.id, user])
          assertEquals(await hostsActive(tx, user, mine), false, 'own request, seat active')
          assertEquals(await hostsActive(tx, user, requestId()), true, 'another request, seat active')
          // Another live room of the account does count, next to the room of this request.
          await legacyRoom(tx, { creator: user, seatUser: user })
          assertEquals(await hostsActive(tx, user, mine), true, 'own request plus a legacy room')
        })
      })

      await t.step('existing_*: the directory room of this account and this request id, or nulls', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const other = await createUser(tx)
          const mine = requestId()
          const room = await directoryRoom(tx, { host: user, requestId: mine, visibility: 'private', competition: 'brasileirao', capacity: 10, status: 'drafting' })
          // Another account's room with the same request id, and another room of this account.
          const theirs = await directoryRoom(tx, { host: other, requestId: mine, visibility: 'public', capacity: 4 })
          await directoryRoom(tx, { host: user, requestId: requestId(), createdAgo: '7 hours' })

          const row = await claimsRow(tx, user, mine)
          assertEquals(existingOf(row), {
            existing_room_id: room.id,
            existing_code: room.code,
            existing_visibility: 'private',
            existing_competition: 'brasileirao',
            existing_capacity: 10,
            existing_status: 'drafting',
          })
          assertEquals(existingOf(await claimsRow(tx, user, requestId())), NO_EXISTING, 'another request id')
          // The other account gets its own room for the same request id, never this one.
          assertEquals((await claimsRow(tx, other, mine)).existing_room_id, theirs.id, 'the other host')
          const stranger = await createUser(tx)
          assertEquals(existingOf(await claimsRow(tx, stranger, mine)), NO_EXISTING, 'a third account, same request id')
          // Request ids are compared exactly: another case is another request.
          assertEquals(existingOf(await claimsRow(tx, user, mine.toUpperCase())), NO_EXISTING, 'request ids are case-sensitive')
          // Still one row with many rooms around.
          assertEquals((await claimsRow(tx, user, mine)).existing_room_id, room.id)
        })
      })

      await t.step('the reservation read of an account the flag does not pick: its own (host, request id) only, as mp_api_writer', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const other = await createUser(tx)
          const mine = requestId()
          await directoryRoom(tx, { host: user, requestId: mine, status: 'finished' })
          await directoryRoom(tx, { host: other, requestId: requestId() })
          const reserved = async (host: string, request: string) =>
            (await asWriter(tx, async () => [...await tx.unsafe(ROOM_RESERVATION_QUERY, [host, request])])).length > 0
          assertEquals(await reserved(user, mine), true, 'its own reservation, whatever the room became')
          // Another account's row with the same request id is never this account's.
          assertEquals(await reserved(other, mine), false, 'another account, same request id')
          assertEquals(await reserved(user, requestId()), false, 'another request id')
          assertEquals(await reserved(user, mine.toUpperCase()), false, 'request ids are case-sensitive')
        })
      })

      await t.step('the directory insert of the route as mp_api_writer: one row per code and per (host, request id), never a legacy id', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const mine = requestId()
          const insert = (roomId: string, roomCode: string, request = mine, host = user) =>
            asWriter(tx, async () => [...await tx.unsafe(ROOM_DIRECTORY_INSERT, [roomId, roomCode, host, request, 'public', 'brasileirao', 20])])
          const first = crypto.randomUUID()
          const firstCode = code()
          assertEquals(await insert(first, firstCode), [{ room_id: first }])
          const stored = await asWriter(tx, async () => [...await tx.unsafe(`
            select room_id::text as room_id, code, host_user_id::text as host, client_request_id, visibility, competition, capacity, status,
              human_count, status_seq::int as seq, started_at, finished_at, finish_reason, created_at = now() as created_now
            from public.multiplayer_room_directory where room_id = $1::uuid`, [first])])
          assertEquals(stored, [{
            room_id: first, code: firstCode, host: user, client_request_id: mine, visibility: 'public', competition: 'brasileirao', capacity: 20,
            status: 'lobby', human_count: 0, seq: 0, started_at: null, finished_at: null, finish_reason: null, created_now: true,
          }])
          // A code another room holds: no row, nothing written.
          const otherUser = await createUser(tx)
          assertEquals(await insert(crypto.randomUUID(), firstCode, requestId(), otherUser), [], 'code taken')
          // The same (host, request id) with a new code: no row (the claims then find the first).
          assertEquals(await insert(crypto.randomUUID(), code()), [], 'same host and request id')
          // The same room id again: no row.
          assertEquals(await insert(first, code(), requestId()), [], 'same room id')
          const [count] = await tx.unsafe(`select count(*)::int as n from public.multiplayer_room_directory where room_id = $1::uuid or host_user_id = any($2::uuid[])`, [first, [user, otherUser]])
          assertEquals(count.n, 1)

          // What the route reads next: the room of this request back, and the limit for any other.
          const retry = await claimsRow(tx, user, mine)
          assertEquals(existingOf(retry), {
            existing_room_id: first, existing_code: firstCode, existing_visibility: 'public', existing_competition: 'brasileirao',
            existing_capacity: 20, existing_status: 'lobby',
          })
          assertEquals(retry.hosts_active_room, false)
          assertEquals(await hostsActive(tx, user, requestId()), true)
          // The same request id from another account is another room.
          assertEquals((await insert(crypto.randomUUID(), code(), mine, otherUser)).length, 1, 'same request id, another host')
        })
        // A room id the legacy runtime knows: the insert policy refuses it.
        await assertRejects(
          () => inRollback(sql, async (tx) => {
            const user = await createUser(tx)
            const legacy = await legacyRoom(tx, { creator: user, seatUser: user, status: 'finished' })
            await asWriter(tx, () => Promise.resolve(tx.unsafe(ROOM_DIRECTORY_INSERT, [legacy, code(), user, requestId(), 'public', 'brasileirao', 20])))
          }),
          Error,
          'row-level security',
        )
        // A code outside the alphabet and a request id over 128 characters: the table's checks.
        for (const [roomCode, request, message] of [['abc1234', requestId(), 'violates check constraint'], [code(), 'r'.repeat(129), 'violates check constraint']]) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              const user = await createUser(tx)
              await asWriter(tx, () => Promise.resolve(tx.unsafe(ROOM_DIRECTORY_INSERT, [crypto.randomUUID(), roomCode, user, request, 'public', 'brasileirao', 20])))
            }),
            Error,
            message,
            `${roomCode} ${request.length}`,
          )
        }
      })

      await t.step('the route parser reads the real rows', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          await tx.unsafe(`update public.profiles set display_name = 'Ana  Maria', paid = true, paid_until = null, patron_until = now() + interval '30 days' where id = $1::uuid`, [user])
          await tx.unsafe(`insert into public.multiplayer_chat_bans (auth_user_id, banned_until, created_by) values ($1::uuid, null, 'db-verify')`, [user])
          const mine = requestId()
          const fresh = createClaimsOf(await claimsRow(tx, user, mine))
          assertEquals(fresh.account, { displayName: 'Ana Maria', member: true, admin: false, mod: false, chatBan: { until: null }, authVersion: 1 })
          assertEquals([fresh.patron, fresh.hostsActiveRoom, fresh.existing], [true, false, null])
          assert(fresh.engineStartsAtMs === null || Number.isSafeInteger(fresh.engineStartsAtMs))

          const room = await directoryRoom(tx, { host: user, requestId: mine, visibility: 'private', competition: 'brasileirao', capacity: 4 })
          await legacyRoom(tx, { creator: user, seatUser: user })
          const retry = createClaimsOf(await claimsRow(tx, user, mine))
          assertEquals(retry.existing, { roomId: room.id, code: room.code, visibility: 'private', competition: 'brasileirao', capacity: 4 })
          assertEquals(retry.hostsActiveRoom, true)

          // A plain account with nothing: no Patrono, no room, nothing to retry.
          const plain = await createUser(tx)
          const nothing = createClaimsOf(await claimsRow(tx, plain, requestId()))
          assertEquals({ ...nothing, account: { ...nothing.account, displayName: null } }, {
            account: { displayName: null, member: false, admin: false, mod: false, chatBan: null, authVersion: 0 },
            patron: false,
            engineStartsAtMs: nothing.engineStartsAtMs,
            hostsActiveRoom: false,
            existing: null,
          })
          // A directory row the sink filed for this request without the route's columns (a room_status
          // first): the parser refuses it rather than answer a room it cannot describe.
          const odd = requestId()
          await tx.unsafe(`
            insert into public.multiplayer_room_directory (room_id, code, host_user_id, client_request_id, status)
            values ($1::uuid, $2, $3::uuid, $4, 'lobby')`, [crypto.randomUUID(), code(), plain, odd])
          const oddRow = await claimsRow(tx, plain, odd)
          let refused = ''
          try {
            createClaimsOf(oddRow)
          } catch (error) {
            refused = error instanceof Error ? error.message : String(error)
          }
          assertEquals(refused, 'mp-room-create-claims: unreadable room of the request')
        })
      })

      await t.step('a retry reads its reservation: the same room matches, another competition, visibility or capacity does not, the row stays', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const mine = requestId()
          const roomId = crypto.randomUUID()
          const roomCode = code()
          // The first try: the route's own insert, as the writer.
          await asWriter(tx, () => Promise.resolve(tx.unsafe(ROOM_DIRECTORY_INSERT, [roomId, roomCode, user, mine, 'private', 'bundesliga', 18])))
          const reservation = createClaimsOf(await claimsRow(tx, user, mine)).existing
          assertEquals(reservation, { roomId, code: roomCode, visibility: 'private', competition: 'bundesliga', capacity: 18 })
          assert(reservation)
          assertEquals(roomRequestMatches({ competition: 'bundesliga', visibility: 'private', capacity: 18 }, reservation), true, 'the same body')
          // The probe of the review: a World Cup body on a bundesliga reservation.
          for (const body of [
            { competition: 'worldcup', visibility: 'private', capacity: 48 },
            // Another league of the same size: only the competition differs.
            { competition: 'ligue1', visibility: 'private', capacity: 18 },
            { competition: 'bundesliga', visibility: 'public', capacity: 18 },
            { competition: 'bundesliga', visibility: 'private', capacity: 20 },
          ]) assertEquals(roomRequestMatches(body, reservation), false, JSON.stringify(body))
          const [row] = await tx.unsafe(`select competition, visibility, capacity, code from public.multiplayer_room_directory where room_id = $1::uuid`, [roomId])
          assertEquals({ ...row }, { competition: 'bundesliga', visibility: 'private', capacity: 18, code: roomCode })
        })
      })

      await t.step('two tries of one request on two connections at the same moment: one row; the other try finds it, and refuses it when its body is another room', async () => {
        const first = connectSettlementSql(url as string, 1)
        const second = connectSettlementSql(url as string, 1)
        const users: string[] = []
        // The first try's transaction is held open by this gate: released in `finally` too, so a
        // failed case never leaves it open (the clean-up would wait for it forever).
        let release: () => void = () => {}
        try {
          await sql.unsafe('grant mp_api_writer to current_user')
          for (const client of [first, second]) {
            await client.unsafe('set role mp_api_writer')
            await client.unsafe(`set search_path = ''`)
          }
          const pid = Number((await second.unsafe('select pg_backend_pid() as pid'))[0].pid)
          const user = await createUser(sql as unknown as SqlTx)
          users.push(user)

          for (const [label, secondBody] of [
            ['the same body', { competition: 'bundesliga', visibility: 'public', capacity: 18 }],
            // Another league of the same size: only the competition differs.
            ['another body', { competition: 'ligue1', visibility: 'public', capacity: 18 }],
          ] as const) {
            const mine = requestId()
            const firstId = crypto.randomUUID()
            const held = new Promise<void>((resolve) => { release = resolve })
            let wrote: () => void = () => {}
            const written = new Promise<void>((resolve) => { wrote = resolve })
            // The first try's insert, in a transaction held open until the second try waits for it.
            const firstTry = Promise.resolve(first.begin(async (tx) => {
              const inserted = [...await tx.unsafe(ROOM_DIRECTORY_INSERT, [firstId, code(), user, mine, 'public', 'bundesliga', 18])]
              assertEquals(inserted, [{ room_id: firstId }], `${label}: the first try writes the row`)
              wrote()
              await held
            }))
            // Awaited below, twice: a rejection in between must reach those awaits, not end the run
            // before the clean-up.
            firstTry.catch(() => {})
            // The second try starts only once the first try's insert has answered. The two tries are
            // on two connections, so nothing else orders them: started together, the second one's
            // insert (two round trips away, as the first one's) sometimes got there first and
            // committed, and the first try then wrote nothing.
            await Promise.race([written, firstTry])
            // The second try, as the route runs it: no reservation yet, its insert, then the claims again.
            const before = createClaimsOf(await claimsOn(second, user, mine))
            assertEquals(before.existing, null, `${label}: nothing committed yet`)
            // A postgres.js query runs when it is awaited: start it now, await its rows later.
            const secondInsert = (async () => [...await second.unsafe(ROOM_DIRECTORY_INSERT,
              [crypto.randomUUID(), code(), user, mine, secondBody.visibility, secondBody.competition, secondBody.capacity])])()
            await waitForLock(sql, pid)
            release()
            await firstTry
            assertEquals(await secondInsert, [], `${label}: the second insert writes nothing`)
            const after = createClaimsOf(await claimsOn(second, user, mine)).existing
            assert(after)
            assertEquals(after.roomId, firstId, `${label}: the room of the first try`)
            assertEquals(roomRequestMatches(secondBody, after), label === 'the same body', label)
            const [count] = await sql.unsafe(`select count(*)::int as n, min(competition) as competition from public.multiplayer_room_directory where host_user_id = $1::uuid and client_request_id = $2`, [user, mine])
            assertEquals({ ...count }, { n: 1, competition: 'bundesliga' }, `${label}: one row, the first try's`)
          }
        } finally {
          release()
          for (const client of [first, second]) await (client as unknown as { end(): Promise<void> }).end()
          await sql.unsafe('revoke mp_api_writer from current_user')
          if (users.length > 0) {
            await sql.unsafe(`delete from public.multiplayer_room_directory where host_user_id = any($1::text[]::uuid[])`, [`{${users.join(',')}}`])
            await sql.unsafe(`delete from auth.users where id = any($1::text[]::uuid[])`, [`{${users.join(',')}}`])
          }
        }
      })

      await t.step('the function writes nothing', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const mine = requestId()
          await directoryRoom(tx, { host: user, requestId: mine, member: { user, active: true } })
          await directoryRoom(tx, { host: user, createdAgo: '3 minutes', member: { user, active: false } })
          await legacyRoom(tx, { creator: user, seatUser: user })
          const counts = async () => (await tx.unsafe(`
            select (select count(*)::int from public.multiplayer_room_directory) as directory,
              (select count(*)::int from public.multiplayer_room_members) as members,
              (select count(*)::int from public.multiplayer_rooms) as rooms,
              (select count(*)::int from public.multiplayer_players) as players,
              (select count(*)::int from public.mp_room_auth_versions) as versions`))[0]
          const before = await counts()
          for (const request of [mine, requestId()]) {
            for (const version of [ENGINE_VERSION, 99]) await claimsRow(tx, user, request, version)
          }
          await claimsRow(tx, crypto.randomUUID(), mine)
          assertEquals(await counts(), before)
        })
        // A transaction that only calls it is given no transaction id: it wrote no row anywhere.
        await sql.begin(async (tx) => {
          await tx.unsafe(`select * from public.mp_room_create_claims($1::uuid, 'req-12345678', 8)`, [crypto.randomUUID()])
          const [xact] = await tx.unsafe(`select pg_current_xact_id_if_assigned() is null as none`)
          assertEquals(xact.none, true)
        })
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
