// The effect sink of mp-api (workers/mp-api/src/roomEffects.ts, migration 0246) against the
// db:verify database, as the role it deploys with (mp_api_writer). Issue #1, Phase 3 (4/7, sink part 1).
// The effects of the game (room_results, round_played) and what 0247 adds to the role's reach are in
// tests/deno/mpRoomSettlementDb.ts.
//
// Run by scripts/verify-migrations.mjs with the read API suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomEffectsDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step runs in one transaction that is rolled back, so nothing it writes stays. The sink runs
// after `set local role mp_api_writer` and an empty search_path, the session the role gets at login;
// each of its statements runs in a savepoint, as each runs alone in production.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { applyRoomEffect, ROOM_EFFECT_FINISH_REASONS, ROOM_EFFECT_STATUSES } from '../../workers/mp-api/src/roomEffects.ts'
import type { EffectSql, RoomEffectAnswer } from '../../workers/mp-api/src/roomEffects.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const TABLES = ['public.multiplayer_room_directory', 'public.multiplayer_room_members']
const OK: RoomEffectAnswer = { status: 'answered', ok: true }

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

/** The session of the deployed writer: its role and its search_path (0246). */
async function asWriter(tx: SqlTx): Promise<void> {
  await tx.unsafe('grant mp_api_writer to current_user')
  await tx.unsafe('set local role mp_api_writer')
  await tx.unsafe(`set local search_path = ''`)
}

async function asOwner(tx: SqlTx): Promise<void> {
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
}

type Savepoints = { savepoint<T>(fn: (sp: SqlTx) => Promise<T>): Promise<T> }

/** The sink as mp-api runs it, one statement per call, each in a savepoint of `tx`. */
function sink(tx: SqlTx) {
  const savepoints = tx as unknown as Savepoints
  const sql: EffectSql = {
    unsafe: (query, params) => savepoints.savepoint((sp) => Promise.resolve(sp.unsafe(query, params))),
    begin: (fn) => savepoints.savepoint(fn),
  }
  const logs: Record<string, unknown>[] = []
  const apply = (envelope: unknown) => applyRoomEffect(envelope, { openDb: () => ({ sql, close: async () => {} }), log: (line) => logs.push(line) })
  return { apply, logs }
}

async function createUser(tx: SqlTx): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, `room-effects-${id.slice(0, 8)}@example.test`])
  return id
}

function seat(roomId: string, seq: number, kind: 'seat_claimed' | 'seat_released', userId: string, seatId: string, roomCode: string | null = null) {
  const id = `${roomId}:${seq}`
  return { id, seq, kind, attempt: 1, roomCode, effect: { id, kind, roomId, userId, seatId } }
}

function status(roomId: string, seq: number, roomCode: string | null, value: string, humanCount: number, at: number, reason: string | null = null) {
  const id = `${roomId}:${seq}`
  return { id, seq, kind: 'room_status', attempt: 1, roomCode, effect: { id, kind: 'room_status', roomId, status: value, humanCount, at, reason } }
}

function code(): string {
  return `Z${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`
}

Deno.test({
  name: 'mp-api room effect sink as mp_api_writer',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('the role: no login yet, no inheritance, short timeouts, an empty search_path', async () => {
        const [role] = await sql.unsafe(`
          select rolcanlogin, rolinherit, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolconnlimit,
            array(select unnest(rolconfig) order by 1) as config
          from pg_roles where rolname = 'mp_api_writer'`)
        assertEquals(role, {
          rolcanlogin: false, rolinherit: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false,
          rolreplication: false, rolbypassrls: false, rolconnlimit: 20,
          config: ['idle_in_transaction_session_timeout=10s', 'lock_timeout=2s', 'search_path=""', 'statement_timeout=5s'],
        })
      })

      // The tables and functions the role reaches, one by one: tests/deno/mpRoomSettlementDb.ts.
      await t.step('the writer creates nothing, uses no schema but public and is a member of no role', async () => {
        await inRollback(sql, async (tx) => {
          await tx.unsafe('create role mp_api_writer_probe_nobody nologin')
          const [schemas] = await tx.unsafe(`
            select has_schema_privilege('mp_api_writer', 'public', 'usage') as public_usage,
              array(select nspname::text from pg_namespace where has_schema_privilege('mp_api_writer', oid, 'create') order by 1) as creatable,
              array(select nspname::text from pg_namespace
                where has_schema_privilege('mp_api_writer', oid, 'usage') and not has_schema_privilege('mp_api_writer_probe_nobody', oid, 'usage')
                  and nspname <> 'public' order by 1) as extra_usage,
              array(select rolname::text from pg_roles where pg_has_role('mp_api_writer', oid, 'member') and rolname <> 'mp_api_writer') as member_of`)
          assertEquals(schemas, { public_usage: true, creatable: [], extra_usage: [], member_of: [] })
        })
      })

      await t.step('RLS on, policies for the writer only; anon, authenticated and PUBLIC hold nothing', async () => {
        const rows = await sql.unsafe(`
          select c.relname::text as name, c.relrowsecurity as rls,
            array(select format('%s:%s', p.cmd, array_to_string(p.roles, ','))
              from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname order by 1) as policies,
            has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger') as anon,
            has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger') as authenticated,
            exists (select 1 from aclexplode(c.relacl) acl where acl.grantee = 0) as public
          from pg_class c where c.oid = any($1::text[]::regclass[]) order by 1`, [TABLES])
        const expected = (name: string) => ({
          name, rls: true, policies: ['INSERT:mp_api_writer', 'SELECT:mp_api_writer', 'UPDATE:mp_api_writer'], anon: false, authenticated: false, public: false,
        })
        assertEquals([...rows], [expected('multiplayer_room_directory'), expected('multiplayer_room_members')])
        for (const role of ['anon', 'authenticated']) {
          for (const table of TABLES) {
            await assertRejects(
              () => inRollback(sql, async (tx) => {
                await tx.unsafe(`set local role ${role}`)
                await tx.unsafe(`select count(*) from ${table}`)
              }),
              Error,
              'permission denied',
              `${role} ${table}`,
            )
          }
        }
        const [index] = await sql.unsafe(`select indexdef from pg_indexes where schemaname = 'public' and indexname = 'multiplayer_room_members_active_user_idx'`)
        assertEquals(index?.indexdef, 'CREATE INDEX multiplayer_room_members_active_user_idx ON public.multiplayer_room_members USING btree (user_id) WHERE active')
      })

      await t.step('the writer reads, deletes and truncates nothing else', async () => {
        for (const statement of [
          'select count(*) from public.profiles',
          'select count(*) from auth.users',
          'select count(*) from public.multiplayer_rooms',
          'delete from public.multiplayer_room_members',
          'delete from public.multiplayer_room_directory',
          'truncate public.multiplayer_room_members',
        ]) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await asWriter(tx)
              await tx.unsafe(statement)
            }),
            Error,
            'permission denied',
            statement,
          )
        }
      })

      await t.step('room_status: files a new room, moves only forward, keeps the first start', async () => {
        await inRollback(sql, async (tx) => {
          await asWriter(tx)
          const { apply } = sink(tx)
          const room = crypto.randomUUID()
          const roomCode = code()
          const t0 = Date.parse('2031-03-10T15:00:00.123Z')
          const read = async () => {
            const rows = await tx.unsafe(`
              select code, status, human_count, status_seq::int as seq, started_at::text as started, finished_at::text as finished, finish_reason
              from public.multiplayer_room_directory where room_id = $1::uuid`, [room])
            return [...rows]
          }
          // No room code and no row: wait.
          assertEquals(await apply(status(room, 3, null, 'drafting', 3, t0)), { status: 'retry', error: 'room-not-in-directory' })
          assertEquals(await read(), [])

          assertEquals(await apply(status(room, 3, roomCode, 'drafting', 3, t0)), OK)
          const started = { code: roomCode, status: 'drafting', human_count: 3, seq: 3, started: '2031-03-10 15:00:00.123+00', finished: null, finish_reason: null }
          assertEquals(await read(), [started])
          // The same envelope again, then an older one: nothing moves.
          assertEquals(await apply(status(room, 3, roomCode, 'drafting', 3, t0)), OK)
          assertEquals(await apply(status(room, 2, roomCode, 'lobby', 2, t0 - 1000)), OK)
          assertEquals(await read(), [started])
          // A rollback to the lobby and a new start keep the first start time.
          assertEquals(await apply(status(room, 5, roomCode, 'lobby', 2, t0 + 1000)), OK)
          assertEquals(await apply(status(room, 6, null, 'live', 4, t0 + 2000)), OK)
          assertEquals(await read(), [{ ...started, status: 'live', human_count: 4, seq: 6 }])
          assertEquals(await apply(status(room, 9, roomCode, 'finished', 1, t0 + 9000, 'complete')), OK)
          const finished = { ...started, status: 'finished', human_count: 1, seq: 9, finished: '2031-03-10 15:00:09.123+00', finish_reason: 'complete' }
          assertEquals(await read(), [finished])
          // Older ones after the end, with and without the code: nothing moves.
          assertEquals(await apply(status(room, 8, null, 'live', 3, t0 + 8000)), OK)
          assertEquals(await apply(status(room, 7, roomCode, 'ready', 3, t0 + 7000)), OK)
          assertEquals(await read(), [finished])
          // The row is the newest status: a status after `finished` (the reducer has none) would
          // take the finish time and reason with it, by either statement, and keep the start.
          assertEquals(await apply(status(room, 10, roomCode, 'lobby', 1, t0 + 10_000)), OK)
          assertEquals(await read(), [{ ...started, status: 'lobby', human_count: 1, seq: 10 }])
          assertEquals(await apply(status(room, 11, null, 'finished', 0, t0 + 11_000, 'abandoned')), OK)
          assertEquals(await read(), [{ ...started, status: 'finished', human_count: 0, seq: 11, finished: '2031-03-10 15:00:11.123+00', finish_reason: 'abandoned' }])
          assertEquals(await apply(status(room, 12, null, 'live', 2, t0 + 12_000)), OK)
          assertEquals(await read(), [{ ...started, status: 'live', human_count: 2, seq: 12 }])
          // Another room with the same code: a conflict, kept for a look; the first row is untouched.
          const other = crypto.randomUUID()
          assertEquals(await apply(status(other, 1, roomCode, 'lobby', 1, t0)), { status: 'retry', error: 'directory-conflict' })
          assertEquals((await tx.unsafe(`select count(*)::int as n from public.multiplayer_room_directory where code = $1`, [roomCode]))[0].n, 1)
        })
      })

      await t.step('every status and finish reason of the reducer passes the checks of the table', async () => {
        await inRollback(sql, async (tx) => {
          await asWriter(tx)
          const { apply } = sink(tx)
          const room = crypto.randomUUID()
          const roomCode = code()
          let seq = 0
          const stored = async () => (await tx.unsafe(`select status, finish_reason from public.multiplayer_room_directory where room_id = $1::uuid`, [room]))[0]
          assertEquals([...ROOM_EFFECT_STATUSES].sort(), ['drafting', 'finished', 'live', 'lobby', 'ready'])
          assertEquals([...ROOM_EFFECT_FINISH_REASONS].sort(), ['abandoned', 'complete', 'lifetime'])
          for (const value of ROOM_EFFECT_STATUSES.filter((entry) => entry !== 'finished')) {
            seq += 1
            assertEquals(await apply(status(room, seq, roomCode, value, 64, Date.now())), OK, value)
            assertEquals(await stored(), { status: value, finish_reason: null })
          }
          for (const reason of ROOM_EFFECT_FINISH_REASONS) {
            seq += 1
            assertEquals(await apply(status(room, seq, roomCode, 'finished', 0, Date.now(), reason)), OK, reason)
            assertEquals(await stored(), { status: 'finished', finish_reason: reason })
          }
          // A value outside the lists never reaches the table: the envelope is refused first.
          assertEquals(await apply(status(room, seq + 1, roomCode, 'paused', 1, Date.now())), { status: 'retry', error: 'bad-envelope' })
          // And the table refuses what the lists do not hold, whoever writes it.
          await asOwner(tx)
          for (const statement of [
            `update public.multiplayer_room_directory set status = 'paused' where room_id = $1::uuid`,
            `update public.multiplayer_room_directory set finish_reason = 'timeout' where room_id = $1::uuid`,
            `update public.multiplayer_room_directory set human_count = 65 where room_id = $1::uuid`,
          ]) {
            await assertRejects(() => (tx as unknown as Savepoints).savepoint((sp) => Promise.resolve(sp.unsafe(statement, [room]))), Error, 'violates check constraint', statement)
          }
        })
      })

      await t.step('seats: one row per account and room, only newer sequences, retried while the room is not filed', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          await asWriter(tx)
          const { apply, logs } = sink(tx)
          const room = crypto.randomUUID()
          const seatId = crypto.randomUUID()
          const read = async () => [...await tx.unsafe(`
            select seat_id, active, seq::int as seq, joined_at is not null as joined, left_at is not null as left_
            from public.multiplayer_room_members where room_id = $1::uuid and user_id = $2::uuid`, [room, user])]

          assertEquals(await apply(seat(room, 2, 'seat_claimed', user, seatId)), { status: 'retry', error: 'room-not-in-directory' })
          assertEquals(await read(), [])
          assertEquals(await apply(status(room, 1, code(), 'lobby', 1, Date.now())), OK)

          assertEquals(await apply(seat(room, 2, 'seat_claimed', user, seatId)), OK)
          assertEquals(await read(), [{ seat_id: seatId, active: true, seq: 2, joined: true, left_: false }])
          const [first] = await tx.unsafe(`select joined_at::text as at from public.multiplayer_room_members where room_id = $1::uuid`, [room])
          // Twice the same, then an older release: one row, unchanged.
          assertEquals(await apply(seat(room, 2, 'seat_claimed', user, seatId)), OK)
          assertEquals(await apply(seat(room, 1, 'seat_released', user, seatId)), OK)
          assertEquals(await read(), [{ seat_id: seatId, active: true, seq: 2, joined: true, left_: false }])
          // A newer release keeps the join time and stamps the leave.
          assertEquals(await apply(seat(room, 4, 'seat_released', user, seatId)), OK)
          assertEquals(await read(), [{ seat_id: seatId, active: false, seq: 4, joined: true, left_: true }])
          const [after] = await tx.unsafe(`select joined_at::text as at from public.multiplayer_room_members where room_id = $1::uuid`, [room])
          assertEquals(after.at, first.at)
          // A claim of a new seat id later: active again, no leave time.
          const newSeat = crypto.randomUUID()
          assertEquals(await apply(seat(room, 7, 'seat_claimed', user, newSeat)), OK)
          assertEquals(await read(), [{ seat_id: newSeat, active: true, seq: 7, joined: true, left_: false }])
          // The partial index finds the active row.
          const mine = await tx.unsafe(`select room_id::text as room from public.multiplayer_room_members where user_id = $1::uuid and active`, [user])
          assertEquals(mine.map((row) => row.room), [room])
          assertEquals(logs.map((line) => line.outcome), ['retry', 'applied', 'applied', 'unchanged', 'unchanged', 'applied', 'applied'])
          assert(!JSON.stringify(logs).includes(user))
        })
      })

      await t.step('idempotent end to end: the effects of a room in any order, any number of times, leave the same rows', async () => {
        await inRollback(sql, async (tx) => {
          const users = [await createUser(tx), await createUser(tx)]
          await asWriter(tx)
          const t0 = Date.parse('2031-03-10T15:00:00.000Z')
          const seats = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
          // What a room sends in its life, in the order it wrote them.
          const life = (room: string, roomCode: string) => [
            status(room, 1, roomCode, 'lobby', 1, t0),
            seat(room, 2, 'seat_claimed', users[0], seats[0]),
            seat(room, 3, 'seat_claimed', users[1], seats[1]),
            seat(room, 4, 'seat_released', users[1], seats[1]),
            seat(room, 5, 'seat_claimed', users[1], seats[2]),
            status(room, 6, roomCode, 'drafting', 2, t0 + 60_000),
            status(room, 7, roomCode, 'live', 2, t0 + 120_000),
            seat(room, 8, 'seat_released', users[0], seats[0]),
            status(room, 9, roomCode, 'finished', 1, t0 + 600_000, 'complete'),
          ]
          // Not compared: started_at and joined_at are the first start and the first claim mp-api
          // applied, so they depend on what reached it (an outbox that coalesced `drafting` into
          // `live`, or a claim into the release after it, gives a later start and no join time).
          const rowsOf = async (room: string) => ({
            directory: [...await tx.unsafe(`
              select status, human_count, status_seq::int as seq, started_at is not null as started, finished_at::text as finished, finish_reason
              from public.multiplayer_room_directory where room_id = $1::uuid`, [room])],
            members: [...await tx.unsafe(`
              select user_id::text as account, seat_id, active, seq::int as seq, left_at is not null as left_
              from public.multiplayer_room_members where room_id = $1::uuid order by 1`, [room])],
          })
          // Once each, in order: the reference.
          const reference = crypto.randomUUID()
          const { apply } = sink(tx)
          for (const envelope of life(reference, code())) assertEquals(await apply(envelope), OK)
          const expected = await rowsOf(reference)
          assertEquals(expected.directory, [{ status: 'finished', human_count: 1, seq: 9, started: true, finished: '2031-03-10 15:10:00+00', finish_reason: 'complete' }])
          assertEquals(
            expected.members.map((row) => [row.account, row.seat_id, row.active, row.seq, row.left_]).sort(),
            [[users[0], seats[0], false, 8, true], [users[1], seats[2], true, 5, false]].sort(),
          )
          const [times] = await tx.unsafe(`
            select d.started_at::text as started, (select count(*)::int from public.multiplayer_room_members m where m.room_id = d.room_id and m.joined_at is not null) as joined
            from public.multiplayer_room_directory d where d.room_id = $1::uuid`, [reference])
          assertEquals(times, { started: '2031-03-10 15:01:00+00', joined: 2 })

          // The same life delivered badly: every envelope three times, with later attempts; then the
          // whole life again after the end; then in reverse. A retry is the only answer but ok (a
          // seat that arrives before the room is filed), and it is sent again until it is taken.
          let seed = 20261127
          const random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed / 2147483648
          }
          for (let run = 0; run < 12; run += 1) {
            const room = crypto.randomUUID()
            const envelopes = life(room, code())
            const queue = envelopes.flatMap((envelope) => [1, 2, 3].map((attempt) => ({ ...envelope, attempt })))
            // A different order per run: shuffled, with each envelope's own retries after it.
            for (let index = queue.length - 1; index > 0; index -= 1) {
              const other = Math.floor(random() * (index + 1))
              ;[queue[index], queue[other]] = [queue[other], queue[index]]
            }
            const waiting = [...queue, ...envelopes, ...[...envelopes].reverse()]
            for (let turns = 0; waiting.length > 0; turns += 1) {
              assert(turns < 500, 'the retries never ended')
              const envelope = waiting.shift()!
              const answer = await apply(envelope)
              if (answer.status === 'retry') {
                assertEquals(answer, { status: 'retry', error: 'room-not-in-directory' })
                waiting.push(envelope)
              } else {
                assertEquals(answer, OK)
              }
            }
            assertEquals(await rowsOf(room), expected, `run ${run}`)
          }
        })
      })

      await t.step('account deletion: member rows go, the host is cleared, a late seat effect records nothing', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          const host = await createUser(tx)
          const room = crypto.randomUUID()
          // The create route (a later PR) files the room with its host; here the owner does it.
          await tx.unsafe(`insert into public.multiplayer_room_directory (room_id, code, host_user_id, client_request_id, status) values ($1::uuid, $2, $3::uuid, 'req-1', 'lobby')`, [room, code(), host])
          await asWriter(tx)
          const { apply, logs } = sink(tx)
          assertEquals(await apply(seat(room, 2, 'seat_claimed', user, crypto.randomUUID())), OK)
          await asOwner(tx)
          await tx.unsafe(`delete from auth.users where id = any($1::uuid[])`, [[user, host]])
          assertEquals((await tx.unsafe(`select count(*)::int as n from public.multiplayer_room_members where room_id = $1::uuid`, [room]))[0].n, 0)
          assertEquals((await tx.unsafe(`select host_user_id from public.multiplayer_room_directory where room_id = $1::uuid`, [room]))[0].host_user_id, null)
          await asWriter(tx)
          assertEquals(await apply(seat(room, 5, 'seat_claimed', user, crypto.randomUUID())), OK)
          assertEquals(logs.at(-1)?.outcome, 'account-gone')
          assertEquals((await tx.unsafe(`select count(*)::int as n from public.multiplayer_room_members where room_id = $1::uuid`, [room]))[0].n, 0)
        })
      })

      await t.step('a directory row deleted by its owner takes its members along', async () => {
        await inRollback(sql, async (tx) => {
          const user = await createUser(tx)
          await asWriter(tx)
          const { apply } = sink(tx)
          const room = crypto.randomUUID()
          assertEquals(await apply(status(room, 1, code(), 'lobby', 1, Date.now())), OK)
          assertEquals(await apply(seat(room, 2, 'seat_claimed', user, crypto.randomUUID())), OK)
          await asOwner(tx)
          await tx.unsafe(`delete from public.multiplayer_room_directory where room_id = $1::uuid`, [room])
          assertEquals((await tx.unsafe(`select count(*)::int as n from public.multiplayer_room_members where room_id = $1::uuid`, [room]))[0].n, 0)
        })
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
