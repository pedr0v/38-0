// The lobby lists of the Durable Object rooms (migration 0251) against the db:verify database:
// public.mp_room_public_rooms and public.mp_room_my_rooms as mp_api_reader, through the statements and
// row readers of mp-api (workers/mp-api/src/roomLists.ts, GET /v1/rooms/public and /v1/rooms/mine).
// Issue #1, Phase 3 (4/7, "Rooms, directory and limits": "Public list").
//
// Run by scripts/verify-migrations.mjs with the read API suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomListsDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step runs in one transaction that is rolled back, after it empties the directory (rolled
// back too), so the list holds only the step's rooms. Fixtures are written as postgres; the reads run
// after `set local role mp_api_reader` and an empty search_path, the session the role gets at login.
// Inside a transaction now() is the transaction start, so a fixture stamped now() - x is exactly x old.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import {
  myRoomListOf,
  publicRoomListOf,
  readMyRoomList,
  readPublicRoomList,
  ROOM_MY_ROOMS_QUERY,
  ROOM_PUBLIC_LIST_QUERY,
  type ListSql,
} from '../../workers/mp-api/src/roomLists.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const PUBLIC = 'public.mp_room_public_rooms()'
const MINE = 'public.mp_room_my_rooms(uuid)'

class Rollback extends Error {}

async function inRollback(sql: SqlClient, fn: (tx: SqlTx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe('grant mp_api_reader to current_user')
      await tx.unsafe('delete from public.multiplayer_room_directory')
      await fn(tx)
      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
}

/** Runs `fn` as mp_api_reader with the empty search_path of a deployed session, then back to postgres. */
async function asReader<T>(tx: SqlTx, fn: () => Promise<T>): Promise<T> {
  await tx.unsafe('set local role mp_api_reader')
  await tx.unsafe(`set local search_path = ''`)
  const answer = await fn()
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
  return answer
}

const listSql = (tx: SqlTx): ListSql => tx as unknown as ListSql

async function publicRows(tx: SqlTx): Promise<Record<string, unknown>[]> {
  return await asReader(tx, async () => [...await tx.unsafe(ROOM_PUBLIC_LIST_QUERY)] as Record<string, unknown>[])
}

async function mineRows(tx: SqlTx, userId: string): Promise<Record<string, unknown>[]> {
  return await asReader(tx, async () => [...await tx.unsafe(ROOM_MY_ROOMS_QUERY, [userId])] as Record<string, unknown>[])
}

async function createUser(tx: SqlTx, email?: string): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, email ?? `room-lists-${id.slice(0, 8)}@example.test`])
  return id
}

function code(): string {
  return `L${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`
}

type Member = { user: string; active: boolean; seat?: string; updatedAgo?: string }
type DirectoryRoom = {
  host: string | null
  visibility?: 'public' | 'private'
  status?: string
  competition?: string
  capacity?: number
  createdAgo?: string
  updatedAgo?: string
  members?: Member[]
}

/** A directory row (0246) written by the owner, with its member rows. */
async function directoryRoom(tx: SqlTx, room: DirectoryRoom): Promise<{ id: string; code: string; seats: string[] }> {
  const id = crypto.randomUUID()
  const roomCode = code()
  await tx.unsafe(`
    insert into public.multiplayer_room_directory (room_id, code, host_user_id, client_request_id, visibility, competition, capacity, status,
      human_count, created_at, updated_at)
    values ($1::uuid, $2, $3::uuid, $4, $5, $6, $7::integer, $8, 1, now() - $9::text::interval, now() - $10::text::interval)`,
  [id, roomCode, room.host, `req-${crypto.randomUUID()}`, room.visibility ?? 'public', room.competition ?? 'brasileirao', room.capacity ?? 20,
    room.status ?? 'lobby', room.createdAgo ?? '0', room.updatedAgo ?? room.createdAgo ?? '0'])
  const seats: string[] = []
  for (const member of room.members ?? []) {
    const seat = member.seat ?? crypto.randomUUID()
    seats.push(seat)
    await tx.unsafe(`
      insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq, joined_at, left_at, updated_at)
      values ($1::uuid, $2::uuid, $3, $4, 2, now(), case when $4 then null else now() end, now() - $5::text::interval)`,
    [id, member.user, seat, member.active, member.updatedAgo ?? '0'])
  }
  return { id, code: roomCode, seats }
}

const msOf = async (tx: SqlTx, ago: string): Promise<number> =>
  Number((await tx.unsafe(`select floor(extract(epoch from now() - $1::text::interval) * 1000)::bigint::text as ms`, [ago]))[0].ms)

Deno.test({
  name: 'lobby lists of the Durable Object rooms: mp_room_public_rooms and mp_room_my_rooms as mp_api_reader',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('stable definers with an empty search_path, executable by service_role and mp_api_reader only', async () => {
        for (const signature of [PUBLIC, MINE]) {
          const [row] = await sql.unsafe(`
            select p.prosecdef, p.proconfig, p.provolatile::text as volatility,
              has_function_privilege('service_role', p.oid, 'execute') as service_role,
              has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
              has_function_privilege('mp_api_writer', p.oid, 'execute') as writer,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
              exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0) as public
            from pg_proc p where p.oid = '${signature}'::regprocedure`)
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
          }, signature)
        }
        // Refused by the database, not only by the catalog.
        for (const role of ['anon', 'authenticated', 'mp_api_writer']) {
          for (const statement of [`select * from public.mp_room_public_rooms()`, `select * from public.mp_room_my_rooms('${crypto.randomUUID()}'::uuid)`]) {
            await assertRejects(
              () => inRollback(sql, async (tx) => {
                await tx.unsafe('grant mp_api_writer to current_user')
                await tx.unsafe(`set local role ${role}`)
                await tx.unsafe(statement)
              }),
              Error,
              'permission denied',
              `${role}: ${statement}`,
            )
          }
        }
        // The reader still reads none of the tables the functions read.
        for (const table of ['multiplayer_room_directory', 'multiplayer_room_members', 'profiles']) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await asReader(tx, () => Promise.resolve(tx.unsafe(`select count(*) from public.${table}`)))
            }),
            Error,
            'permission denied',
            table,
          )
        }
        // The partial index the public list reads.
        const [index] = await sql.unsafe(`select pg_get_indexdef('public.multiplayer_room_directory_listed_idx'::regclass) as definition`)
        assert(String(index.definition).includes(`WHERE ((visibility = 'public'::text) AND (status <> 'finished'::text))`), String(index.definition))
      })

      await t.step('the public list: public rooms with a seat, not finished, younger than 6 h; the host while seated', async () => {
        await inRollback(sql, async (tx) => {
          const host = await createUser(tx)
          const guest = await createUser(tx)
          await tx.unsafe(`update public.profiles set display_name = '  Ana   Souza ', paid = true, paid_until = null where id = $1::uuid`, [host])
          const gone = await createUser(tx)
          // Two seats held, one given up: two humans.
          const listed = await directoryRoom(tx, { host, competition: 'worldcup', capacity: 48, createdAgo: '1 minute', updatedAgo: '30 seconds', members: [{ user: host, active: true }, { user: guest, active: true }, { user: gone, active: false }] })
          const game = await directoryRoom(tx, { host: guest, status: 'live', createdAgo: '2 hours', updatedAgo: '1 minute', members: [{ user: guest, active: true }] })
          // Not listed: private, finished, no seat, older than 6 h.
          await directoryRoom(tx, { host, visibility: 'private', members: [{ user: host, active: true }] })
          await directoryRoom(tx, { host, status: 'finished', members: [{ user: host, active: true }] })
          await directoryRoom(tx, { host, members: [{ user: host, active: false }] })
          await directoryRoom(tx, { host })
          await directoryRoom(tx, { host, status: 'drafting', createdAgo: '6 hours 1 minute', members: [{ user: host, active: true }] })
          await directoryRoom(tx, { host, createdAgo: '6 hours 1 minute', members: [{ user: host, active: true }] })

          const rows = await publicRows(tx)
          assertEquals(rows.map((row) => row.code).sort(), [listed.code, game.code].sort())
          const list = publicRoomListOf(rows)
          assertEquals(list.rooms, [{
            room: {
              id: listed.id,
              code: listed.code,
              visibility: 'public',
              competition: 'worldcup',
              capacity: 48,
              status: 'lobby',
              settings: { lobbyReadyAt: null },
              updated_at: new Date(await msOf(tx, '30 seconds')).toISOString(),
            },
            humanCount: 2,
            onlineHumans: 2,
            memberRoom: true,
            hostName: 'Ana Souza',
            hostIsMember: true,
            hostIsAdmin: false,
          }])
          assertEquals(list.activeRooms.map((summary) => [summary.room.code, summary.room.status, summary.humanCount, summary.hostName]), [[game.code, 'live', 1, null]])
          // The reader of the route reads the same.
          assertEquals(await asReader(tx, () => readPublicRoomList(listSql(tx))), list)
          // No account id or request id in a row.
          const text = JSON.stringify(rows)
          for (const id of [host, guest]) assert(!text.includes(id), 'no account id')
          assert(!text.includes('req-'), 'no request id')
        })
      })

      await t.step('the host: its name and roles only while it holds an active seat; an admin host says so', async () => {
        await inRollback(sql, async (tx) => {
          const admin = await createUser(tx, ' admin@example.invalid ')
          const left = await createUser(tx)
          const other = await createUser(tx)
          await tx.unsafe(`update public.profiles set display_name = 'Chefe' where id = $1::uuid`, [admin])
          await tx.unsafe(`update public.profiles set display_name = 'Saiu', paid = true where id = $1::uuid`, [left])
          const seated = await directoryRoom(tx, { host: admin, members: [{ user: admin, active: true }] })
          const gone = await directoryRoom(tx, { host: left, members: [{ user: left, active: false }, { user: other, active: true }] })
          const deleted = await directoryRoom(tx, { host: null, members: [{ user: other, active: true }] })
          const byCode = new Map(publicRoomListOf(await publicRows(tx)).rooms.map((summary) => [summary.room.code, summary]))
          assertEquals([byCode.get(seated.code)?.hostName, byCode.get(seated.code)?.hostIsAdmin], ['Chefe', true])
          for (const room of [gone, deleted]) {
            const summary = byCode.get(room.code)
            assertEquals([summary?.hostName, summary?.hostIsMember, summary?.hostIsAdmin, summary?.memberRoom, summary?.humanCount], [null, false, false, false, 1])
          }
        })
      })

      await t.step('at most 20 lobby rooms (the newest) and 20 games (the latest updated)', async () => {
        await inRollback(sql, async (tx) => {
          const host = await createUser(tx)
          const lobby: string[] = []
          const games: string[] = []
          for (let index = 0; index < 22; index += 1) {
            lobby.push((await directoryRoom(tx, { host, createdAgo: `${index} minutes`, members: [{ user: host, active: true }] })).code)
            games.push((await directoryRoom(tx, { host, status: index % 2 ? 'ready' : 'drafting', createdAgo: '3 hours', updatedAgo: `${index} minutes`, members: [{ user: host, active: true }] })).code)
          }
          const rows = await publicRows(tx)
          assertEquals(rows.filter((row) => row.list_kind === 'lobby').map((row) => row.code).sort(), lobby.slice(0, 20).sort())
          assertEquals(rows.filter((row) => row.list_kind === 'active').map((row) => row.code).sort(), games.slice(0, 20).sort())
        })
      })

      await t.step('"Suas salas": the active seats of this account only, with seat id, role and the later update time', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const other = await createUser(tx)
          const hosted = await directoryRoom(tx, { host: user, status: 'drafting', competition: 'champions', capacity: 36, createdAgo: '1 hour', updatedAgo: '10 minutes', members: [{ user, active: true, seat: 'seat-host', updatedAgo: '2 minutes' }] })
          const joined = await directoryRoom(tx, { host: other, visibility: 'private', createdAgo: '1 minute', updatedAgo: '1 minute', members: [{ user: other, active: true }, { user, active: true, seat: 'seat-guest', updatedAgo: '5 minutes' }] })
          // Not this account's: a seat given up, a finished room, a room older than 6 h, a room it only hosts.
          await directoryRoom(tx, { host: other, members: [{ user, active: false }] })
          await directoryRoom(tx, { host: user, status: 'finished', members: [{ user, active: true }] })
          await directoryRoom(tx, { host: user, createdAgo: '6 hours 1 minute', members: [{ user, active: true }] })
          const onlyHosted = await directoryRoom(tx, { host: user, members: [{ user: other, active: true }] })

          const rows = await mineRows(tx, user)
          // The function's own rows (the row reader leaves a finished room out by itself too).
          assertEquals(rows.map((row) => row.code), [joined.code, hosted.code])
          assertEquals(myRoomListOf(rows), [
            { code: joined.code, competition: 'brasileirao', capacity: 20, status: 'lobby', role: 'guest', playerId: 'seat-guest', updatedAt: new Date(await msOf(tx, '1 minute')).toISOString() },
            { code: hosted.code, competition: 'champions', capacity: 36, status: 'drafting', role: 'host', playerId: 'seat-host', updatedAt: new Date(await msOf(tx, '2 minutes')).toISOString() },
          ])
          assertEquals(await asReader(tx, () => readMyRoomList(listSql(tx), user)), myRoomListOf(rows))
          // The other account sees its own rooms, never this account's seats.
          assertEquals(
            myRoomListOf(await mineRows(tx, other)).map((room) => [room.code, room.role]).sort(),
            [[joined.code, 'host'], [onlyHosted.code, 'guest']].sort(),
          )
          assertEquals(await mineRows(tx, crypto.randomUUID()), [])
          // A null account reads nothing.
          assertEquals(await asReader(tx, async () => [...await tx.unsafe(`select * from public.mp_room_my_rooms(null)`)]), [])
        })
      })

      await t.step('at most 20 rooms of "Suas salas", newest first', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const codes: string[] = []
          for (let index = 0; index < 22; index += 1) {
            codes.push((await directoryRoom(tx, { host: user, createdAgo: `${index} minutes`, members: [{ user, active: true, updatedAgo: `${index} minutes` }] })).code)
          }
          assertEquals((await mineRows(tx, user)).map((row) => row.code), codes.slice(0, 20))
        })
      })

      await t.step('the functions write nothing', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          await directoryRoom(tx, { host: user, members: [{ user, active: true }] })
          const counts = async () => (await tx.unsafe(`
            select (select count(*)::int from public.multiplayer_room_directory) as directory,
              (select count(*)::int from public.multiplayer_room_members) as members,
              (select count(*)::int from public.mp_room_auth_versions) as versions`))[0]
          const before = await counts()
          await publicRows(tx)
          await mineRows(tx, user)
          assertEquals(await counts(), before)
        })
        await sql.begin(async (tx) => {
          await tx.unsafe(`select * from public.mp_room_public_rooms()`)
          await tx.unsafe(`select * from public.mp_room_my_rooms($1::uuid)`, [crypto.randomUUID()])
          const [xact] = await tx.unsafe(`select pg_current_xact_id_if_assigned() is null as none`)
          assertEquals(xact.none, true)
        })
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
