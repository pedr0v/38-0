// The counts of the volume alert (migration 0281) against the db:verify database:
// public.mp_room_writer_volume as mp_api_reader, through the check of mp-api's cron
// (workers/mp-api/src/roomWriterVolume.ts), and as the roles that may not call it. The counts of the
// changed rows (0282), which the same query reads: tests/deno/mpRoomWriterChangesDb.ts.
//
// Run by scripts/verify-migrations.mjs with the read API suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomWriterVolumeDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step runs in one transaction that is rolled back. Inside it now() is the transaction start,
// so a fixture stamped now() - x is exactly x old. Counts are compared with the ones of an untouched
// step, so rows another suite left behind do not matter.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { VOLUME_EXCEEDED, VOLUME_SQL, checkRoomWriterVolume, volumeParams, type VolumeCounts, type VolumeState } from '../../workers/mp-api/src/roomWriterVolume.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')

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

async function asRole(tx: SqlTx, role: string): Promise<void> {
  await tx.unsafe(`grant ${role} to current_user`)
  await tx.unsafe(`set local role ${role}`)
  await tx.unsafe(`set local search_path = ''`)
}

async function asOwner(tx: SqlTx): Promise<void> {
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
}

/** The counts as mp_api_reader gets them. */
async function volume(tx: SqlTx, seconds: string | null = '3600'): Promise<Record<string, number>> {
  await asRole(tx, 'mp_api_reader')
  const rows = await tx.unsafe(VOLUME_SQL, volumeParams(seconds))
  await asOwner(tx)
  assertEquals(rows.length, 1)
  return Object.fromEntries(Object.entries(rows[0]).map(([key, value]) => [key, Number(value)]))
}

/** What the fixtures of a step added to the counts (the insert counter apart: it moves at commit). */
async function added(tx: SqlTx, fixtures: () => Promise<void>, seconds?: string | null): Promise<Record<string, number>> {
  const before = await volume(tx, seconds)
  await fixtures()
  const after = await volume(tx, seconds)
  return Object.fromEntries(Object.keys(after).filter((key) => key !== 'rooms_inserted_total').map((key) => [key, after[key] - before[key]]))
}

const NOTHING = { rooms: 0, rooms_unreported: 0, reported_seats: 0, results: 0, moderations: 0, changes: 0, changes_irregular: 0, name_resets: 0, additions: 0, changes_unrecorded: 0 }

type Room = { age?: string; status?: string; seq?: number; capacity?: number | null; finished?: string | null }

async function room(tx: SqlTx, { age = '1 minute', status = 'lobby', seq = 0, capacity = null, finished = null }: Room = {}): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`
    insert into public.multiplayer_room_directory (room_id, code, status, human_count, status_seq, capacity, created_at, finished_at)
    values ($1::uuid, $2, $3, 1, $4, $5::int, now() - $6::interval, now() - $7::interval)`,
  [id, `V${id.replace(/-/g, '').slice(0, 6).toUpperCase()}`, status, seq, capacity, age, finished])
  return id
}

async function createUser(tx: SqlTx): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, `room-volume-${id.slice(0, 8)}@example.test`])
  return id
}

async function seat(tx: SqlTx, roomId: string): Promise<void> {
  await tx.unsafe(`
    insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq, joined_at)
    values ($1::uuid, $2::uuid, $3, true, 1, now())`, [roomId, await createUser(tx), crypto.randomUUID()])
}

async function result(tx: SqlTx, roomId: string, age: string): Promise<void> {
  await tx.unsafe(`
    insert into public.multiplayer_results
      (room_id, room_code, user_id, display_name, final_rank, competition, human_count, server_verified, created_at)
    values ($1::uuid, 'VOL2345', $2::uuid, 'Volume', 1, 'brasileirao', 2, true, now() - $3::interval)`,
  [roomId, await createUser(tx), age])
}

async function moderation(tx: SqlTx, roomId: string, seq: number, outcome: string, age: string): Promise<void> {
  await tx.unsafe(`
    insert into public.mp_room_chat_moderations (effect_id, room_id, seq, target_user_id, outcome, created_at)
    values ($1::text || ':' || $2::text, $1::uuid, $2::bigint, $3::uuid, $4, now() - $5::interval)`,
  [roomId, String(seq), crypto.randomUUID(), outcome, age])
}

Deno.test({
  name: 'mp room writer volume (0281)',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 1)
    try {
      await t.step('counts the rooms of the window, one dated ahead of the clock too', () => inRollback(sql, async (tx) => {
        assertEquals(await added(tx, async () => {
          await room(tx)
          await room(tx, { age: '59 minutes', seq: 1 })
          await room(tx, { age: '-1 day' })
          await room(tx, { age: '61 minutes' })
        }), { ...NOTHING, rooms: 3 })
      }))

      await t.step('the window is the one asked, from a second to an hour', () => inRollback(sql, async (tx) => {
        const rooms = async () => {
          for (const age of ['0 seconds', '4 minutes', '59 minutes', '2 hours']) await room(tx, { age, seq: 1 })
        }
        assertEquals((await added(tx, rooms, '300')).rooms, 2)
        assertEquals((await added(tx, rooms, '0')).rooms, 1)
        assertEquals((await added(tx, rooms, '-5')).rooms, 1)
        assertEquals((await added(tx, rooms, '999999')).rooms, 3)
        assertEquals((await added(tx, rooms, null)).rooms, 3)
      }))

      await t.step('unreported: older than 10 minutes, no status and no seat', () => inRollback(sql, async (tx) => {
        assertEquals((await added(tx, async () => {
          await room(tx, { age: '11 minutes' })
          await room(tx, { age: '9 minutes' })
          await room(tx, { age: '11 minutes', seq: 3, status: 'live' })
          await seat(tx, await room(tx, { age: '11 minutes' }))
          await room(tx, { age: '61 minutes' })
        })).rooms_unreported, 1)
      }))

      await t.step('reported seats: the rooms reported finished in the window, 64 without a capacity', () => inRollback(sql, async (tx) => {
        assertEquals((await added(tx, async () => {
          await room(tx, { age: '3 hours', status: 'finished', seq: 5, capacity: 8, finished: '5 minutes' })
          await room(tx, { age: '3 hours', status: 'finished', seq: 5, finished: '5 minutes' })
          await room(tx, { age: '3 hours', status: 'finished', seq: 5, capacity: 16, finished: '61 minutes' })
          await room(tx, { age: '3 hours', status: 'live', seq: 4, capacity: 32 })
        })).reported_seats, 72)
      }))

      await t.step('results: only of directory rooms, only of the window', () => inRollback(sql, async (tx) => {
        assertEquals((await added(tx, async () => {
          const old = await room(tx, { age: '3 hours', seq: 5 })
          await result(tx, old, '1 minute')
          await result(tx, old, '59 minutes')
          await result(tx, old, '61 minutes')
          await result(tx, crypto.randomUUID(), '1 minute')
        })).results, 2)
      }))

      await t.step('moderations of the window, whatever their outcome', () => inRollback(sql, async (tx) => {
        assertEquals((await added(tx, async () => {
          const old = await room(tx, { age: '3 hours', seq: 5 })
          await moderation(tx, old, 6, 'banned', '1 minute')
          await moderation(tx, old, 7, 'forbidden', '1 minute')
          await moderation(tx, old, 8, 'banned', '61 minutes')
        })).moderations, 2)
      }))

      await t.step('the insert counter sees a backdated room, also one rolled back', async () => {
        const read = async () => Number((await sql.unsafe('select rooms_inserted_total::text as n from public.mp_room_writer_volume(3600)'))[0].n)
        // The statistics reach the shared counter when the session flushes them: the rows of the steps
        // before this one first, so they are not taken for its own.
        const flush = () => sql.unsafe('select pg_stat_force_next_flush()')
        await flush()
        const before = await read()
        await inRollback(sql, async (tx) => {
          await room(tx, { age: '30 days' })
        })
        await flush()
        let after = await read()
        for (let i = 0; i < 50 && after === before; i += 1) {
          await new Promise((done) => setTimeout(done, 100))
          after = await read()
        }
        assertEquals(after - before, 1)
      })

      await t.step('the cron check reads it as mp_api_reader and alerts on one room under edge', () => inRollback(sql, async (tx) => {
        const events: Array<{ name: string; counts: VolumeCounts | null }> = []
        const lines: Record<string, unknown>[] = []
        const local: { state: VolumeState | null } = { state: null }
        const run = async () => {
          await asRole(tx, 'mp_api_reader')
          const outcome = await checkRoomWriterVolume({
            openDb: () => ({ sql: { unsafe: (query, params) => tx.unsafe(query, params) }, close: async () => {} }),
            runtime: async () => ({ mode: 'edge' }),
            runtimeFixed: true,
            memory: null,
            local,
            report: (name, counts) => events.push({ name, counts }),
            log: (line) => lines.push(line),
          })
          await asOwner(tx)
          return outcome
        }
        // Start from an hour without rows, whatever the other suites left.
        await tx.unsafe(`delete from public.multiplayer_room_directory`)
        await tx.unsafe(`delete from public.mp_room_writer_change_log`)
        await tx.unsafe(`delete from public.mp_room_writer_change_failures`)
        assertEquals(await run(), 'within')
        const id = await room(tx)
        assertEquals(await run(), 'alerted')
        assertEquals(await run(), 'muted')
        assertEquals(events.map((event) => event.name), [VOLUME_EXCEEDED])
        assertEquals(events[0].counts?.rooms, 1)
        assertEquals(events[0].counts?.limit_rooms, 0)
        assert(!JSON.stringify([events, lines, local]).includes(id))
      }))

      await t.step('only the reader and service_role may call it, and the reader still reads no table', () => inRollback(sql, async (tx) => {
        const [grants] = await tx.unsafe(`
          select array_agg(r.rolname::text order by r.rolname::text) as roles
          from pg_roles r
          where r.rolname in ('anon', 'authenticated', 'service_role', 'mp_api_reader', 'mp_api_writer')
            and has_function_privilege(r.rolname, 'public.mp_room_writer_volume(integer)', 'execute')`)
        assertEquals(grants.roles, ['mp_api_reader', 'service_role'])
        const [tables] = await tx.unsafe(`
          select has_table_privilege('mp_api_reader', 'public.multiplayer_room_directory', 'select')
            or has_table_privilege('mp_api_reader', 'public.mp_room_chat_moderations', 'select')
            or has_table_privilege('mp_api_writer', 'public.mp_room_chat_moderations', 'select') as any`)
        assertEquals(tables.any, false)
      }))

      await t.step('the writer is refused', () => inRollback(sql, async (tx) => {
        await asRole(tx, 'mp_api_writer')
        await assertRejects(() => Promise.resolve(tx.unsafe(VOLUME_SQL, volumeParams('3600'))), Error, 'permission denied')
        throw new Rollback()
      }))
    } finally {
      await (sql as unknown as { end(options: { timeout: number }): Promise<void> }).end({ timeout: 1 })
    }
  },
})
