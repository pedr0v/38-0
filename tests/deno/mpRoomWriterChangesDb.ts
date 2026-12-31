// The rows mp_api_writer changes or adds, as the volume alert counts them (migrations 0282 and 0283), against the
// db:verify database: the triggers with the role mp-api deploys with, behind the effect sink
// (workers/mp-api/src/roomEffects.ts), and the counts as mp_api_reader gets them
// (workers/mp-api/src/roomWriterVolume.ts).
//
// Run by scripts/verify-migrations.mjs with the other mp-api suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomWriterChangesDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step runs in one transaction that is rolled back. Counts are compared with the ones before
// the write, so rows another suite left behind do not matter.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { ENGINE_VERSION } from '../../src/engine/engineVersion.ts'
import { MP_SCORING_FORMULA_VERSION, PASSPORT_FAMILIES, isoWeekStart, saoPauloDate, seasonWindowAt } from '../../supabase/functions/_shared/mpScoring/index.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { applyStandings, freezeRooms, settleRoom, type SqlClient, type SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { applyRoomEffect, parseRoomEffectEnvelope, type EffectSql } from '../../workers/mp-api/src/roomEffects.ts'
import { roomRuntime } from '../../workers/mp-api/src/roomRuntimeFlag.ts'
import { roomResultsPayload, type ResultsEffect } from '../../workers/mp-api/src/roomSettlement.ts'
import {
  ADDITIONS_PER_RESULT, CHANGES_PER_RESULT, RESULTS_SLACK, VOLUME_EXCEEDED, VOLUME_SQL, VOLUME_UNMEASURED, checkRoomWriterVolume, roomVolumeLimits,
  volumeParams, type VolumeCounts, type VolumeState,
} from '../../workers/mp-api/src/roomWriterVolume.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')

const STANDINGS = [
  'multiplayer_season_standings', 'multiplayer_season_family_standings', 'multiplayer_user_daily_stats', 'multiplayer_competition_daily_standings',
]
const TABLES = ['multiplayer_results', ...STANDINGS]
const NONE = { changes: 0, irregular: 0, nameResets: 0, additions: 0, unrecorded: 0 }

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

type Savepoints = { savepoint<T>(fn: (sp: SqlTx) => Promise<T>): Promise<T> }

/** A part of a step whose writes do not reach the next one. */
async function undone(tx: SqlTx, fn: () => Promise<void>): Promise<void> {
  try {
    await (tx as unknown as Savepoints).savepoint(async () => {
      await fn()
      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
}

async function asRole(tx: SqlTx, role: 'mp_api_writer' | 'mp_api_reader'): Promise<void> {
  await tx.unsafe(`grant ${role} to current_user`)
  await tx.unsafe(`set local role ${role}`)
  await tx.unsafe(`set local search_path = ''`)
}

async function asOwner(tx: SqlTx): Promise<void> {
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
}

async function as<T>(tx: SqlTx, role: 'mp_api_writer' | 'mp_api_reader', fn: () => PromiseLike<T>): Promise<T> {
  await asRole(tx, role)
  const value = await fn()
  await asOwner(tx)
  return value
}

/** The counts of 0283 as the alert reads them. */
async function counts(tx: SqlTx, seconds: string | null = '3600'): Promise<typeof NONE> {
  const [row] = await as(tx, 'mp_api_reader', () => tx.unsafe(VOLUME_SQL, volumeParams(seconds)))
  return {
    changes: Number(row.changes), irregular: Number(row.changes_irregular), nameResets: Number(row.name_resets),
    additions: Number(row.additions), unrecorded: Number(row.changes_unrecorded),
  }
}

async function added(tx: SqlTx, fn: () => Promise<void>, seconds?: string | null): Promise<typeof NONE> {
  const before = await counts(tx, seconds)
  await fn()
  const after = await counts(tx, seconds)
  return {
    changes: after.changes - before.changes, irregular: after.irregular - before.irregular, nameResets: after.nameResets - before.nameResets,
    additions: after.additions - before.additions, unrecorded: after.unrecorded - before.unrecorded,
  }
}

/** A client over `tx` as postgres.js gives one to mp-api: each statement alone, `begin` a transaction. */
function clientOf(tx: SqlTx): EffectSql {
  const savepoints = tx as unknown as Savepoints
  return {
    unsafe: (query, params) => savepoints.savepoint((sp) => Promise.resolve(sp.unsafe(query, params))),
    begin: (fn) => savepoints.savepoint(fn),
  }
}

/** Delivers an effect to the sink as mp_api_writer, under the timeouts of that role. */
async function deliver(tx: SqlTx, envelope: unknown) {
  await tx.unsafe(`set local statement_timeout = '5s'`)
  const answer = await as(tx, 'mp_api_writer', () => applyRoomEffect(envelope, { openDb: () => ({ sql: clientOf(tx), close: async () => {} }), log: () => {} }))
  await tx.unsafe(`set local statement_timeout = 0`)
  return answer
}

const NOW = Date.now()
const STARTED = NOW - 40 * 60_000
const FINISHED = NOW - 5 * 60_000
const iso = (ms: number) => new Date(ms).toISOString()
const list = (ids: string[]) => `{${ids.join(',')}}`

interface Room {
  roomId: string
  roomCode: string
  users: string[]
  seats: string[]
}

async function createUsers(tx: SqlTx, count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, () => crypto.randomUUID())
  await tx.unsafe(`
    insert into auth.users (id, email) select id, 'room-changes-' || id::text || '@example.test' from unnest($1::text[]::uuid[]) id`, [list(ids)])
  return ids
}

function roomOf(users: string[]): Room {
  const roomId = crypto.randomUUID()
  return { roomId, roomCode: `Y${roomId.replace(/-/g, '').slice(0, 6).toUpperCase()}`, users, seats: users.map(() => crypto.randomUUID()) }
}

/** The directory row that makes it a room of the Durable Objects. */
async function openRoom(tx: SqlTx, room: Room): Promise<void> {
  await tx.unsafe(`insert into public.multiplayer_room_directory (room_id, code, status) values ($1::uuid, $2, 'lobby')`, [room.roomId, room.roomCode])
}

/** A finished round-robin room of `users.length` humans and one CPU, the table in seat order. */
function resultsEnvelope(room: Room, attempt = 1) {
  const id = `${room.roomId}:40`
  const ids = [...room.seats, '99999999-9999-4999-8999-999999999999']
  return {
    id, seq: 40, kind: 'room_results', attempt, roomCode: room.roomCode,
    effect: {
      id, kind: 'room_results', roomId: room.roomId, roomCode: room.roomCode, competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin',
      visibility: 'public', engineVersion: ENGINE_VERSION, createdAt: STARTED - 60_000, startedAt: STARTED, finishedAt: FINISHED,
      settings: { stars: false, encyclopedia: false },
      players: room.users.map((userId, index) => ({ seatId: room.seats[index], userId, displayName: `Jogador ${index + 1}`, isMember: false, average: 80, slot: index + 1 })),
      liveState: {
        roundNumber: 3, createdAt: iso(FINISHED), engineVersion: ENGINE_VERSION, status: 'complete', speed: 'fast', tournamentComplete: true, championPlayerId: ids[0],
        fixtures: ids.slice(1).filter((_, index) => index % 2 === 0).map((away, index) => ({
          id: `r3m${index + 1}`, homePlayerId: ids[index * 2], awayPlayerId: away, homeGoals: 2, awayGoals: 1, duration: 90, events: [],
        })),
        table: ids.map((playerId, index) => ({
          playerId, played: 3, w: Math.max(0, 3 - index), d: 0, l: Math.min(3, index), gf: Math.max(1, 9 - index), ga: 2 + index, pts: 3 * Math.max(0, 3 - index),
        })),
        scorers: [{ playerId: ids[0], goals: 5 }], assists: [{ playerId: ids[1], assists: 4 }],
      },
    },
  }
}

function payloadOf(room: Room) {
  const parsed = parseRoomEffectEnvelope(resultsEnvelope(room))
  if (!parsed.ok || parsed.envelope.effect.kind !== 'room_results') throw new Error('not a room_results envelope')
  return roomResultsPayload(parsed.envelope.effect as ResultsEffect)
}

/** The room settled as the Edge Functions do: the same writer, as postgres. */
async function settleLegacy(tx: SqlTx, room: Room): Promise<void> {
  const settled = await settleRoom(clientOf(tx), payloadOf(room), () => {}, null)
  assertEquals([settled.write.status, settled.standingsError], ['written', null])
}

/**
 * Accounts with every row a settlement of a brasileirao room can rewrite: a result of each family in
 * the season, and one of brasileirao on each day of the week, with their standings.
 */
async function withHistory(tx: SqlTx, users: string[]): Promise<void> {
  const today = saoPauloDate(iso(FINISHED))
  const weekStart = isoWeekStart(today)
  const rooms = [
    ...PASSPORT_FAMILIES.map((competition) => ({ room_id: crypto.randomUUID(), competition, created_at: iso(FINISHED) })),
    ...Array.from({ length: 7 }, (_, day) => ({
      room_id: crypto.randomUUID(), competition: 'brasileirao', created_at: iso(Date.parse(`${weekStart}T15:00:00Z`) + day * 86_400_000),
    })),
  ]
  await tx.unsafe(`
    insert into public.multiplayer_results
      (room_id, room_code, user_id, display_name, final_rank, competition, engine_version, human_count, server_verified, season_started_at, created_at,
        wins, draws, losses, gf, ga, camp_pts, camp_max_pts, camp_assists)
    select r.room_id, 'HIST2345', u.id, 'Antes', u.place, r.competition, $3::text::integer, cardinality($1::text[]), true, $4::text::timestamptz, r.created_at,
      1, 1, 1, 3, 3, 4, 9, 1
    from unnest($1::text[]::uuid[]) with ordinality as u(id, place)
    cross join jsonb_to_recordset($2::text::jsonb) as r(room_id uuid, competition text, created_at timestamptz)`,
  [list(users), JSON.stringify(rooms), String(ENGINE_VERSION), iso(STARTED)])
  await freezeRooms(tx, rooms.map((room) => room.room_id))
  await applyStandings(clientOf(tx), users, [
    { kind: 'season', window: seasonWindowAt(iso(STARTED)) },
    { kind: 'day', daySp: today },
    { kind: 'competition', competition: 'brasileirao', weekStart },
  ], { log: () => {} })
}

/** Rows of the accounts per table, and the sum of what they counted. */
async function standingsOf(tx: SqlTx, users: string[]): Promise<Record<string, { rows: number; counted: number }>> {
  const out: Record<string, { rows: number; counted: number }> = {}
  for (const table of STANDINGS) {
    const [row] = await tx.unsafe(`
      select count(*)::int as rows, coalesce(sum(results_counted), 0)::int as counted from public.${table} where user_id = any($1::text[]::uuid[])`, [list(users)])
    out[table] = { rows: Number(row.rows), counted: Number(row.counted) }
  }
  return out
}

/** Removes the rows of the accounts; the answer adds them again as mp_api_writer, with `values` over their own. */
async function takeOut(tx: SqlTx, table: string, users: string[], values: Record<string, number> = {}): Promise<() => Promise<number>> {
  const [row] = await tx.unsafe(`
    with gone as (delete from public.${table} where user_id = any($1::text[]::uuid[]) returning *)
    select jsonb_agg(to_jsonb(gone) || $2::text::jsonb)::text as rows from gone`, [list(users), JSON.stringify(values)])
  return async () => (await as(tx, 'mp_api_writer', () => tx.unsafe(`
    insert into public.${table} select * from jsonb_populate_recordset(null::public.${table}, $1::text::jsonb) returning 1`, [row.rows]))).length
}

async function resultsOf(tx: SqlTx, room: Room): Promise<{ rows: number; frozen: number }> {
  const [row] = await tx.unsafe(`
    select count(*)::int as rows, count(formula_version)::int as frozen from public.multiplayer_results where room_id = $1::uuid`, [room.roomId])
  return { rows: Number(row.rows), frozen: Number(row.frozen) }
}

function alertOf(tx: SqlTx, runtime: string) {
  const events: Array<{ name: string; counts: VolumeCounts | null }> = []
  const local: { state: VolumeState | null } = { state: null }
  const run = () => as(tx, 'mp_api_reader', () => checkRoomWriterVolume({
    openDb: () => ({ sql: { unsafe: (query, params) => tx.unsafe(query, params) }, close: async () => {} }),
    runtime: async () => roomRuntime(runtime),
    runtimeFixed: true,
    memory: null,
    local,
    report: (name, reported) => events.push({ name, counts: reported }),
    log: () => {},
  }))
  return { run, events }
}

/** An hour without rows, whatever the other suites left. */
async function quietHour(tx: SqlTx): Promise<void> {
  await tx.unsafe(`delete from public.multiplayer_room_directory`)
  await tx.unsafe(`delete from public.mp_room_writer_change_log`)
  await tx.unsafe(`delete from public.mp_room_writer_change_failures`)
}

Deno.test({
  name: 'mp room writer changes (0282, 0283)',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 1)
    try {
      await t.step('a full room whose accounts have every row to rewrite: all of it written and counted, nothing irregular, no alert', () => inRollback(sql, async (tx) => {
        await quietHour(tx)
        const users = await createUsers(tx, 64)
        await withHistory(tx, users)
        const before = await standingsOf(tx, users)
        assertEquals(STANDINGS.map((table) => before[table].rows), [64, 64 * PASSPORT_FAMILIES.length, 64, 64 * 7])
        const alert = alertOf(tx, 'do-staff')
        assertEquals(await alert.run(), 'within')

        const room = roomOf(users)
        await openRoom(tx, room)
        assertEquals(await added(tx, async () => {
          const answer = await deliver(tx, resultsEnvelope(room))
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
        }), { ...NONE, changes: 64 * CHANGES_PER_RESULT })
        assert(64 * CHANGES_PER_RESULT <= roomVolumeLimits(roomRuntime('do-staff')).changes)

        // No row lost: each one of the accounts counts the new result.
        assertEquals(await resultsOf(tx, room), { rows: 64, frozen: 64 })
        assertEquals(await standingsOf(tx, users), Object.fromEntries(STANDINGS.map((table) => [
          table, { rows: before[table].rows, counted: before[table].counted + before[table].rows },
        ])))
        const sources = await tx.unsafe(`select source, count(*)::int as n from public.mp_room_writer_change_log group by 1`)
        assertEquals(Object.fromEntries(sources.map((row) => [row.source, row.n])), {
          multiplayer_results: 64, multiplayer_season_standings: 64, multiplayer_season_family_standings: 64 * PASSPORT_FAMILIES.length,
          multiplayer_user_daily_stats: 64, multiplayer_competition_daily_standings: 64 * 7,
        })
        assertEquals(await alert.run(), 'within')

        // A second delivery finds everything written: the guard of the standings changes no row.
        assertEquals(await added(tx, async () => {
          assertEquals((await deliver(tx, resultsEnvelope(room, 2))).status, 'answered')
        }), NONE)
        assertEquals(alert.events, [])
      }))

      await t.step('a full room of new accounts: each standing added is counted, nothing irregular, no alert', () => inRollback(sql, async (tx) => {
        await quietHour(tx)
        const users = await createUsers(tx, 64)
        const room = roomOf(users)
        await openRoom(tx, room)
        const alert = alertOf(tx, 'do-staff')
        // The freeze of each result is the only change of an existing row.
        assertEquals(await added(tx, async () => {
          const answer = await deliver(tx, resultsEnvelope(room))
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
        }), { ...NONE, changes: 64, additions: 64 * ADDITIONS_PER_RESULT })
        assert(64 <= RESULTS_SLACK)
        assertEquals(await resultsOf(tx, room), { rows: 64, frozen: 64 })
        assertEquals(await standingsOf(tx, users), Object.fromEntries(STANDINGS.map((table) => [table, { rows: 64, counted: 64 }])))
        const sources = await tx.unsafe(`select source, count(*)::int as n from public.mp_room_writer_change_log where added group by 1`)
        assertEquals(Object.fromEntries(sources.map((row) => [row.source, row.n])), Object.fromEntries(STANDINGS.map((table) => [table, 64])))
        assertEquals(await alert.run(), 'within')

        // A second delivery adds and changes nothing.
        assertEquals(await added(tx, async () => {
          assertEquals((await deliver(tx, resultsEnvelope(room, 2))).status, 'answered')
        }), NONE)
        // The function of 0282 keeps its meaning for the mp-api that calls it: rows changed.
        const [old] = await tx.unsafe(`select changes::int, changes_irregular::int, name_resets::int from public.mp_room_writer_changes(3600)`)
        assertEquals([old.changes, old.changes_irregular], [64, 0])
        assertEquals(alert.events, [])
      }))

      await t.step('a standing added: it counts once in each table, and one that counts more than the account has is irregular', () => inRollback(sql, async (tx) => {
        const room = roomOf(await createUsers(tx, 4))
        await openRoom(tx, room)
        await deliver(tx, resultsEnvelope(room))
        const version = MP_SCORING_FORMULA_VERSION
        const cases: [Record<string, number>, number][] = [
          [{}, 0],
          [{ results_counted: 2 }, 4],
          [{ formula_version: version + 1 }, 4],
          [{ formula_version: version + 1, results_counted: 2 }, 4],
        ]
        for (const table of STANDINGS) {
          for (const [values, irregular] of cases) {
            await undone(tx, async () => {
              const again = await takeOut(tx, table, room.users, values)
              assertEquals(await added(tx, async () => assertEquals(await again(), 4, table)), { ...NONE, additions: 4, irregular }, `${table}: ${JSON.stringify(values)}`)
            })
          }
        }
      }))

      await t.step('the alert with the rooms off: one standing added', () => inRollback(sql, async (tx) => {
        await quietHour(tx)
        const room = roomOf(await createUsers(tx, 4))
        await openRoom(tx, room)
        await deliver(tx, resultsEnvelope(room))
        const again = await takeOut(tx, 'multiplayer_season_standings', [room.users[0]])
        // The room itself, two hours ago.
        await tx.unsafe(`update public.multiplayer_room_directory set created_at = created_at - interval '2 hours' where room_id = $1::uuid`, [room.roomId])
        await tx.unsafe(`update public.multiplayer_results set created_at = created_at - interval '2 hours' where room_id = $1::uuid`, [room.roomId])
        await tx.unsafe(`delete from public.mp_room_writer_change_log`)
        const alert = alertOf(tx, 'edge')
        assertEquals(await alert.run(), 'within')
        assertEquals(await again(), 1)
        assertEquals(await alert.run(), 'alerted')
        assertEquals([alert.events[0].counts?.additions, alert.events[0].counts?.limit_additions, alert.events[0].counts?.changes], [1, 0, 0])
      }))

      await t.step('a result: a change that does not raise its version, or raises it above the one of the code, is irregular', () => inRollback(sql, async (tx) => {
        const room = roomOf(await createUsers(tx, 4))
        await openRoom(tx, room)
        await deliver(tx, resultsEnvelope(room))
        const cases: [string, number][] = [
          ['score_points = score_points + 1', 4],
          ['formula_version = null', 4],
          ['formula_version = formula_version - 1', 4],
          ['formula_version = formula_version + 1', 4],
        ]
        for (const [change, irregular] of cases) {
          await undone(tx, async () => {
            assertEquals(await added(tx, async () => {
              const rows = await as(tx, 'mp_api_writer', () => tx.unsafe(`update public.multiplayer_results set ${change} where room_id = $1::uuid returning 1`, [room.roomId]))
              assertEquals(rows.length, 4)
            }), { ...NONE, changes: 4, irregular }, change)
          })
        }
      }))

      await t.step('a standing: raising neither the version nor the results counted, counting more than the account has, or a version above the one of the code is irregular', () => inRollback(sql, async (tx) => {
        const room = roomOf(await createUsers(tx, 4))
        await openRoom(tx, room)
        await deliver(tx, resultsEnvelope(room))
        // A second result of each account that no standing counts yet.
        await tx.unsafe(`
          insert into public.multiplayer_results (room_id, room_code, user_id, display_name, final_rank, competition, human_count, server_verified)
          select $1::uuid, 'MORE2345', id, 'Mais', 1, 'brasileirao', 4, true from unnest($2::text[]::uuid[]) id`, [crypto.randomUUID(), list(room.users)])
        const cases: [string, number][] = [
          ['updated_at = now()', 4],
          ['results_counted = results_counted - 1', 4],
          ['formula_version = formula_version - 1, results_counted = results_counted + 1', 4],
          ['results_counted = results_counted + 1', 0],
          ['results_counted = results_counted + 2', 4],
          ['formula_version = formula_version + 1', 4],
          ['formula_version = formula_version + 1, results_counted = 1000000', 4],
        ]
        for (const table of STANDINGS) {
          for (const [change, irregular] of cases) {
            await undone(tx, async () => {
              assertEquals(await added(tx, async () => {
                const rows = await as(tx, 'mp_api_writer', () => tx.unsafe(`update public.${table} set ${change} where user_id = any($1::text[]::uuid[]) returning 1`, [list(room.users)]))
                assertEquals(rows.length, 4, table)
              }), { ...NONE, changes: 4, irregular }, `${table}: ${change}`)
            })
          }
        }
      }))

      await t.step('a version is above the one the caller names, not a fixed one', () => inRollback(sql, async (tx) => {
        await quietHour(tx)
        const room = roomOf(await createUsers(tx, 4))
        await openRoom(tx, room)
        await deliver(tx, resultsEnvelope(room))
        await as(tx, 'mp_api_writer', () => tx.unsafe(`update public.multiplayer_season_standings set formula_version = formula_version + 1 where user_id = $1::uuid`, [room.users[0]]))
        for (const [version, irregular] of [[MP_SCORING_FORMULA_VERSION, 1], [MP_SCORING_FORMULA_VERSION + 1, 0], [MP_SCORING_FORMULA_VERSION + 2, 0]]) {
          const [row] = await as(tx, 'mp_api_reader', () => tx.unsafe(`select changes_irregular::int as irregular from public.mp_room_writer_changes(3600, $1::text::integer)`, [String(version)]))
          assertEquals(row.irregular, irregular, String(version))
        }
      }))

      await t.step('the alert: one irregular change of an existing row, with counts only', () => inRollback(sql, async (tx) => {
        await quietHour(tx)
        const room = roomOf(await createUsers(tx, 4))
        await openRoom(tx, room)
        const alert = alertOf(tx, 'do-all')
        await deliver(tx, resultsEnvelope(room))
        assertEquals(await alert.run(), 'within')
        await as(tx, 'mp_api_writer', () => tx.unsafe(`update public.multiplayer_season_standings set total_points = total_points + 1 where user_id = $1::uuid`, [room.users[0]]))
        assertEquals(await alert.run(), 'alerted')
        assertEquals(await alert.run(), 'muted')
        assertEquals(alert.events.map((event) => event.name), [VOLUME_EXCEEDED])
        assertEquals([alert.events[0].counts?.changes, alert.events[0].counts?.changes_irregular, alert.events[0].counts?.limit_changes_irregular], [5, 1, 0])
        const text = JSON.stringify(alert.events)
        for (const id of [room.roomId, room.roomCode, ...room.users]) assert(!text.includes(id))
      }))

      await t.step('the other runtime writes the same tables and nothing is recorded', () => inRollback(sql, async (tx) => {
        const users = await createUsers(tx, 8)
        await withHistory(tx, users)
        const before = await standingsOf(tx, users)
        const room = roomOf(users)
        assertEquals(await added(tx, async () => {
          await settleLegacy(tx, room)
          await tx.unsafe(`update public.multiplayer_season_standings set total_points = total_points + 1 where user_id = $1::uuid`, [users[0]])
        }), NONE)
        assertEquals(await resultsOf(tx, room), { rows: 8, frozen: 8 })
        const after = await standingsOf(tx, users)
        for (const table of STANDINGS) assertEquals(after[table], { rows: before[table].rows, counted: before[table].counted + before[table].rows }, table)
      }))

      await t.step('a player name reset counts once and its own writes are no change; a club name and a refusal do not count', () => inRollback(sql, async (tx) => {
        const [moderator, target, stranger, ...rest] = await createUsers(tx, 5)
        const played = roomOf([moderator, target, stranger, ...rest])
        await settleLegacy(tx, played)
        await tx.unsafe(`insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values ($1::uuid, 'db-verify')`, [moderator])
        await tx.unsafe(`
          update public.profiles set display_name_changed_at = now() - interval '2 hours', club_identity = '{"clubName":"Clube","initials":"CL","stadium":"Arena"}'::jsonb
          where id = $1::uuid`, [target])
        const room = roomOf([moderator, target, stranger])
        await openRoom(tx, room)
        for (const [index, user] of room.users.entries()) {
          await tx.unsafe(`insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq) values ($1::uuid, $2::uuid, $3, true, 1)`, [room.roomId, user, room.seats[index]])
        }
        const reset = (seq: number, actor: string, resetKind: 'display_name' | 'club_name') => {
          const id = `${room.roomId}:${seq}`
          return deliver(tx, {
            id, seq, kind: 'name_reset', attempt: 1, roomCode: room.roomCode,
            effect: {
              id, kind: 'name_reset', roomId: room.roomId, roomCode: room.roomCode, actorUserId: actor, actorRole: 'moderator', targetUserId: target,
              targetSeatId: room.seats[1], at: Date.now() - 60_000, resetKind, actorEmail: null, displayName: null,
            },
          })
        }
        const nameOf = async () => (await tx.unsafe(`select display_name as name from public.multiplayer_results where room_id = $1::uuid and user_id = $2::uuid`, [played.roomId, target]))[0].name
        const name = await nameOf()
        assertEquals(await added(tx, async () => {
          const answer = await reset(9, moderator, 'display_name')
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
          // The same effect again: the stored answer.
          assertEquals(await reset(9, moderator, 'display_name'), answer)
        }), { ...NONE, nameResets: 1 })
        // It did rewrite an existing result, inside a function of its own.
        assert(await nameOf() !== name)
        assertEquals(await added(tx, async () => {
          const club = await reset(10, moderator, 'club_name')
          assert(club.status === 'answered' && club.ok, JSON.stringify(club))
          assertEquals(await reset(11, stranger, 'display_name'), { status: 'answered', ok: false, error: 'forbidden' })
        }), NONE)
      }))

      await t.step('a change that cannot be recorded goes through, and the alert says it could not measure', () => inRollback(sql, async (tx) => {
        await quietHour(tx)
        const users = await createUsers(tx, 4)
        await withHistory(tx, users)
        const before = await standingsOf(tx, users)
        await tx.unsafe(`alter table public.mp_room_writer_change_log add constraint refuse_all check (false) not valid`)
        const room = roomOf(users)
        await openRoom(tx, room)
        const alert = alertOf(tx, 'do-all')
        assertEquals(await added(tx, async () => {
          const answer = await deliver(tx, resultsEnvelope(room))
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
        }), { ...NONE, unrecorded: 4 * CHANGES_PER_RESULT })
        assertEquals(await resultsOf(tx, room), { rows: 4, frozen: 4 })
        const after = await standingsOf(tx, users)
        for (const table of STANDINGS) assertEquals(after[table].counted, before[table].counted + before[table].rows, table)
        const failures = await tx.unsafe(`select distinct error_code from public.mp_room_writer_change_failures`)
        assertEquals(failures.map((row) => row.error_code), ['23514'])
        assertEquals(await alert.run(), 'unmeasured')
        assertEquals(await alert.run(), 'unmeasured')
        assertEquals(alert.events, [{ name: VOLUME_UNMEASURED, counts: null }])
      }))

      await t.step('a change goes through also when neither it nor its failure can be recorded', () => inRollback(sql, async (tx) => {
        const users = await createUsers(tx, 4)
        await withHistory(tx, users)
        const before = await standingsOf(tx, users)
        await tx.unsafe(`alter table public.mp_room_writer_change_log rename to mp_room_writer_change_log_gone`)
        await tx.unsafe(`alter table public.mp_room_writer_change_failures rename to mp_room_writer_change_failures_gone`)
        const room = roomOf(users)
        await openRoom(tx, room)
        const answer = await deliver(tx, resultsEnvelope(room))
        assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
        assertEquals(await resultsOf(tx, room), { rows: 4, frozen: 4 })
        const after = await standingsOf(tx, users)
        for (const table of STANDINGS) assertEquals(after[table].counted, before[table].counted + before[table].rows, table)
      }))

      await t.step('the window is the one asked, from a second to an hour, and the cleanup keeps two days', () => inRollback(sql, async (tx) => {
        const rows = async () => {
          await tx.unsafe(`
            insert into public.mp_room_writer_change_log (recorded_at, source, irregular)
            select now() - age::interval, 'multiplayer_results', false from unnest(array['0 seconds', '4 minutes', '59 minutes', '61 minutes', '3 days']) age`)
        }
        for (const [seconds, expected] of [['300', 2], ['0', 1], ['-5', 1], ['999999', 3], [null, 3]] as const) {
          assertEquals((await added(tx, rows, seconds)).changes, expected, String(seconds))
        }
        const [job] = await tx.unsafe(`select command, schedule from cron.job where jobname = 'prune-mp-room-writer-change-log'`)
        assertEquals(job.schedule, '40 * * * *')
        await tx.unsafe(String(job.command))
        const [left] = await tx.unsafe(`
          select count(*) filter (where recorded_at < now() - interval '2 days')::int as old, count(*) filter (where recorded_at < now() - interval '1 hour')::int as kept
          from public.mp_room_writer_change_log`)
        assertEquals(left.old, 0)
        assert(Number(left.kept) >= 5)

        const failures = async () => {
          await tx.unsafe(`
            insert into public.mp_room_writer_change_failures (recorded_at, source, error_code)
            select now() - age::interval, 'multiplayer_results', '23514' from unnest(array['0 seconds', '4 minutes', '61 minutes', '3 days']) age`)
        }
        assertEquals((await added(tx, failures, '300')).unrecorded, 2)
        const [prune] = await tx.unsafe(`select command, schedule from cron.job where jobname = 'prune-mp-room-writer-change-failures'`)
        assertEquals(prune.schedule, '45 * * * *')
        await tx.unsafe(String(prune.command))
        const [rest] = await tx.unsafe(`
          select count(*) filter (where recorded_at < now() - interval '2 days')::int as old, count(*)::int as kept from public.mp_room_writer_change_failures`)
        assertEquals(rest.old, 0)
        assert(Number(rest.kept) >= 3)
      }))

      await t.step('the role of the triggers is in their condition, on the tables they watch, and the two mp-api roles reach nothing new', () => inRollback(sql, async (tx) => {
        for (const [trigger, event, tables] of [['mp_room_writer_change', 'UPDATE', TABLES], ['mp_room_writer_addition', 'INSERT', STANDINGS]] as const) {
          const triggers = await tx.unsafe(`
            select c.relname::text as name, t.tgenabled::text as enabled, pg_get_triggerdef(t.oid) as definition
            from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = $1 order by 1`, [trigger])
          assertEquals(triggers.map((row) => row.name), [...tables].sort())
          for (const row of triggers) {
            assertEquals(row.enabled, 'O')
            assert(new RegExp(`AFTER ${event} ON .* FOR EACH ROW WHEN \\(\\(CURRENT_USER = 'mp_api_writer'::name\\)\\)`).test(String(row.definition)), String(row.definition))
          }
        }
        const roles = ['anon', 'authenticated', 'service_role', 'mp_api_reader', 'mp_api_writer']
        const [grants] = await tx.unsafe(`
          select array(select r from unnest($1::text[]) r where has_function_privilege(r, 'public.mp_room_writer_changes(integer, integer)', 'execute') order by 1) as counts,
            array(select r from unnest($1::text[]) r where has_function_privilege(r, 'public.mp_room_writer_changes(integer)', 'execute') order by 1) as old_counts,
            array(select r from unnest($1::text[]) r where has_function_privilege(r, 'public.mp_log_room_writer_change()', 'execute') order by 1) as log,
            array(select r from unnest($1::text[]) r
              where has_table_privilege(r, 'public.mp_room_writer_change_log', 'select, insert, update, delete, truncate, references, trigger')
                or has_sequence_privilege(r, 'public.mp_room_writer_change_log_id_seq', 'usage, select, update') order by 1) as rows,
            array(select r from unnest($1::text[]) r
              where has_table_privilege(r, 'public.mp_room_writer_change_failures', 'select, insert, update, delete, truncate, references, trigger')
                or has_sequence_privilege(r, 'public.mp_room_writer_change_failures_id_seq', 'usage, select, update') order by 1) as failures,
            (select bool_and(relrowsecurity) from pg_class
              where oid in ('public.mp_room_writer_change_log'::regclass, 'public.mp_room_writer_change_failures'::regclass)) as rls`, [list(roles)])
        assertEquals(grants, {
          counts: ['mp_api_reader', 'service_role'], old_counts: ['mp_api_reader', 'service_role'], log: [], rows: ['service_role'], failures: ['service_role'], rls: true,
        })
        for (const statement of [
          'select * from public.mp_room_writer_changes(3600)', 'select * from public.mp_room_writer_changes(3600, 1)',
          'select 1 from public.mp_room_writer_change_log', 'delete from public.mp_room_writer_change_log',
          'select 1 from public.mp_room_writer_change_failures', 'delete from public.mp_room_writer_change_failures',
        ]) {
          await undone(tx, async () => {
            await asRole(tx, 'mp_api_writer')
            await assertRejects(() => Promise.resolve(clientOf(tx).unsafe(statement)), Error, 'permission denied', statement)
          })
        }
      }))

      // Not an assertion on time, which a shared runner cannot give: the numbers go to the log.
      await t.step('the cost per changed row, printed', () => inRollback(sql, async (tx) => {
        const users = await createUsers(tx, 64)
        await withHistory(tx, users)
        const table = 'public.multiplayer_season_family_standings'
        const update = async () => {
          const start = performance.now()
          const rows = await tx.unsafe(`update ${table} set updated_at = now() where user_id = any($1::text[]::uuid[]) returning 1`, [list(users)])
          return { ms: performance.now() - start, rows: rows.length }
        }
        const room = roomOf(users)
        await openRoom(tx, room)
        // The accounts of the writer are the ones with a result in a room of the directory (0247).
        await deliver(tx, resultsEnvelope(room))
        const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
        for (const role of ['postgres', 'mp_api_writer'] as const) {
          const times: Record<string, number[]> = { on: [], off: [] }
          let rows = 0
          for (let round = 0; round < 15; round += 1) {
            for (const state of ['on', 'off']) {
              await tx.unsafe(`alter table ${table} ${state === 'on' ? 'enable' : 'disable'} trigger mp_room_writer_change`)
              const run = role === 'postgres' ? await update() : await as(tx, role, update)
              times[state].push(run.ms)
              rows = run.rows
            }
          }
          assertEquals(rows, 64 * PASSPORT_FAMILIES.length)
          const [on, off] = [median(times.on), median(times.off)]
          console.log(`changed rows as ${role}: ${rows} per statement, median ${on.toFixed(1)} ms with the trigger, ${off.toFixed(1)} ms without, ${((on - off) * 1000 / rows).toFixed(1)} us per row`)
        }
      }))

      const rollbackFile = (name: string) => Deno.readTextFileSync(new URL(`../../supabase/rollback/${name}.sql`, import.meta.url))
      /** The end of a rollback file: what goes once no deployed mp-api calls the function. */
      const finalDrops = (text: string) => [...text.matchAll(/^-- {3}((?:select cron|drop ).*;)$/gm)].map((match) => match[1])

      await t.step('the rollback file of 0283: the changes are still recorded, the additions no more, and the counts still answer', () => inRollback(sql, async (tx) => {
        const text = rollbackFile('mp_room_writer_additions')
        await tx.unsafe(text)
        const [recorder] = await tx.unsafe(`select prosrc from pg_proc where oid = 'public.mp_log_room_writer_change()'::regprocedure`)
        const migration = Deno.readTextFileSync(new URL('../../supabase/migrations/0282_mp_room_writer_changes.sql', import.meta.url))
        assert(migration.includes(String(recorder.prosrc)))
        const room = roomOf(await createUsers(tx, 4))
        await openRoom(tx, room)
        assertEquals(await added(tx, async () => {
          const answer = await deliver(tx, resultsEnvelope(room))
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
          await as(tx, 'mp_api_writer', () => tx.unsafe(`update public.multiplayer_season_standings set updated_at = now() where user_id = $1::uuid`, [room.users[0]]))
        }), { ...NONE, changes: 5, irregular: 1 })
        const rest = finalDrops(text)
        assertEquals(rest.length, 3)
        for (const statement of rest) await tx.unsafe(statement)
        const [left] = await tx.unsafe(`
          select to_regclass('public.mp_room_writer_change_failures') is null and to_regprocedure('public.mp_room_writer_changes(integer, integer)') is null as gone,
            (select changes::int from public.mp_room_writer_changes(3600)) >= 5 as answers`)
        assertEquals(left, { gone: true, answers: true })
      }))

      await t.step('the rollback file of 0282, after the one of 0283: the writes go on without the triggers, and the counts still answer', () => inRollback(sql, async (tx) => {
        await tx.unsafe(rollbackFile('mp_room_writer_additions'))
        const text = rollbackFile('mp_room_writer_changes')
        await tx.unsafe(text)
        const users = await createUsers(tx, 4)
        await withHistory(tx, users)
        const room = roomOf(users)
        await openRoom(tx, room)
        assertEquals(await added(tx, async () => {
          const answer = await deliver(tx, resultsEnvelope(room))
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
        }), NONE)
        assertEquals(await resultsOf(tx, room), { rows: 4, frozen: 4 })
        const rest = finalDrops(text)
        assertEquals(rest.length, 3)
        for (const statement of rest) await tx.unsafe(statement)
        const [left] = await tx.unsafe(`select to_regclass('public.mp_room_writer_change_log') is null and to_regprocedure('public.mp_room_writer_changes(integer)') is null as gone`)
        assertEquals(left.gone, true)
      }))
    } finally {
      await (sql as unknown as { end(options: { timeout: number }): Promise<void> }).end({ timeout: 1 })
    }
  },
})
