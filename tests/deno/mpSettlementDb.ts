// Integration tests of the settlement writer against the db:verify database (issue #1, Phase 1).
//
// Run by scripts/verify-migrations.mjs right after the migrations:
//   MP_SETTLEMENT_DB_URL=postgres://postgres:postgres@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpSettlementDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Covers: concurrent settlements of a brand-new user, a backfill running during live
// settlements, replays (same and different payload), a deleted account, the standings upsert
// guard, the sweeper, prune_multiplayer_rooms and admin_reset_display_name; then a full compare of
// every standings table with the legacy SQL reads. Everything it creates is deleted at the end.
// The read switch (0244) has already pointed the Weekend, goals, assists and competition reads at
// the standings, so the compare reads their old bodies from mp_legacy
// (supabase/rollback/legacy_ranking_reads.sql, loaded by loadLegacyReads).
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1'
import { passActive, saoPauloDate, seasonWindowAt } from '../../supabase/functions/_shared/mpScoring/index.ts'
import {
  compareArenaWindow,
  compareCompetitionRanking,
  compareSeasonWindow,
  compareStatRanking,
  compareWeekendEvent,
  type StandingsDiff,
} from '../../supabase/functions/_shared/mpSettlement/compare.ts'
import { settlementPayload, type SettlementPayload } from '../../supabase/functions/_shared/mpSettlement/compute.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { sweepSettlements } from '../../supabase/functions/_shared/mpSettlement/sweep.ts'
import {
  applyRoomStandings,
  compareSeasonTotals,
  settleRoom,
  writeSettlementResults,
  type SqlClient,
} from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { runBackfill } from '../../scripts/mp-refactor/standings-backfill.ts'
import {
  loadLegacyReads,
  openMismatchUserIds,
  recordMismatch,
  recordRelease,
  reportMismatch,
  runCompare,
  withExplainedUsers,
} from '../../scripts/mp-refactor/standings-compare.ts'
import { COMPARE_SAMPLE_SIZE, parseCompareArgs, releaseExplainedUsers } from '../../scripts/mp-refactor/standings-compare-args.ts'
import { DIAGNOSTIC_ALIAS_KEY_FILE, openCompareDiagnostic, type DiagnosticExport } from '../../scripts/mp-refactor/standings-compare-diagnostic.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const COMPETITIONS = ['worldcup', 'worldcup2026', 'brasileirao', 'copadobrasil', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'sudamericana']

let seed = 0x5e771e
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0
  let t = seed
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1))
const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]
const chance = (p: number) => random() < p
const silent = () => {}

const NOW = Date.now()
const WINDOW = seasonWindowAt(new Date(NOW).toISOString())
const SEASON_START_MS = Date.parse(WINDOW.seasonStart)
const EVENT_ID = `test-mp-settlement-${NOW.toString(36)}`
const EVENT_START = new Date(Math.max(SEASON_START_MS, NOW - 2 * 86_400_000)).toISOString()
const EVENT_END = new Date(NOW + 86_400_000).toISOString()

const createdUsers: string[] = []
const createdRooms: string[] = []
// Users whose legacy totals move after a teammate's account is deleted: the legacy reads re-rank
// the room, the frozen standings do not (Pedro's decision 4). The final compare expects exactly
// these differences.
const reRankedUsers = new Set<string>()

async function createUsers(sql: SqlClient, count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, () => crypto.randomUUID())
  await sql.unsafe(`insert into auth.users (id) select jsonb_array_elements_text($1::text::jsonb)::uuid`, [JSON.stringify(ids)])
  createdUsers.push(...ids)
  return ids
}

/** A time inside the current season and, for the Weekend, inside the test event. */
function roomTimes(weekend: boolean): { startedAt: string; finishedAt: string } {
  const low = weekend ? Date.parse(EVENT_START) : Math.max(SEASON_START_MS, NOW - 10 * 86_400_000)
  const high = NOW - 3 * 3_600_000
  const started = low + Math.floor(random() * Math.max(1, high - low))
  return { startedAt: new Date(started).toISOString(), finishedAt: new Date(started + between(20, 90) * 60_000).toISOString() }
}

async function createWeekendRoomRow(sql: SqlClient, roomId: string, startedAt: string): Promise<void> {
  await sql.unsafe(`
    insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed,
      engine_version, settings, started_at, updated_at)
    values ($1::uuid, $2, 'public', 'weekend', 'brasileirao', 'copadobrasil', 16, 'finished', 1, 7,
      jsonb_build_object('weekendEventId', $3::text), $4::text::timestamptz, now() - interval '1 hour')`,
  [roomId, roomId.slice(0, 6).toUpperCase(), EVENT_ID, startedAt])
  createdRooms.push(roomId)
}

interface RoomSpec {
  payload: SettlementPayload
}

async function makeRoom(sql: SqlClient, users: string[], options: { competition?: string; arena?: boolean; humans?: number } = {}): Promise<RoomSpec> {
  const roomId = crypto.randomUUID()
  const competition = options.competition ?? (chance(0.2) ? 'weekend' : pick(COMPETITIONS))
  const weekend = competition === 'weekend'
  const arena = !weekend && (options.arena ?? chance(0.3))
  const { startedAt, finishedAt } = roomTimes(weekend)
  if (weekend) await createWeekendRoomRow(sql, roomId, startedAt)
  const humanCount = options.humans ?? between(3, Math.min(12, users.length))
  const seated = [...users].sort(() => random() - 0.5).slice(0, humanCount)
  const stars = chance(0.3)
  const encyclopedia = !stars && chance(0.3)
  const challengeDay = saoPauloDate(startedAt)
  const rows = seated.map((userId, index) => {
    const played = between(3, 8)
    const wins = between(0, played)
    const draws = between(0, played - wins)
    return {
      user_id: userId,
      display_name: `Player ${userId.slice(0, 4)}${chance(0.1) ? ' renamed' : ''}`,
      is_member: chance(0.4),
      // Ties on purpose: rank() shares the rank and skips the next.
      final_rank: Math.max(1, index + 1 - (chance(0.15) ? 1 : 0)),
      engine_version: 7,
      server_verified: true,
      human_count: humanCount,
      season_started_at: startedAt,
      stars,
      encyclopedia,
      weekend_event_id: weekend ? EVENT_ID : null,
      daily_challenge_key: arena && chance(0.9) ? `multi-daily:${challengeDay}` : null,
      daily_attempt: null as number | null,
      wins, draws, losses: played - wins - draws,
      gf: between(0, 20), ga: between(0, 20),
      camp_pts: wins * 3 + draws, camp_max_pts: played * 3,
      camp_assists: chance(0.8) ? between(0, 12) : null,
      top_scorer: chance(0.1), top_assister: chance(0.1), best_squad: chance(0.1),
    }
  }).map((row) => ({ ...row, daily_attempt: row.daily_challenge_key ? between(1, 5) : null }))
  const payload = settlementPayload({
    roomId,
    roomCode: roomId.slice(0, 6).toUpperCase(),
    competition,
    weekendPointsMultiplier: weekend ? '2.00' : '1.00',
    finishedAt,
    rows,
  })
  return { payload }
}

/** A room of fixed times and seats, with no Arena and no Weekend: one result per seat, in seat order. */
function fixedRoom(seats: string[], startedAt: string, finishedAt: string): SettlementPayload {
  const roomId = crypto.randomUUID()
  return settlementPayload({
    roomId,
    roomCode: roomId.slice(0, 6).toUpperCase(),
    competition: 'worldcup',
    weekendPointsMultiplier: '1.00',
    finishedAt,
    rows: seats.map((userId, index) => ({
      user_id: userId,
      display_name: `Player ${userId.slice(0, 4)}`,
      is_member: false,
      final_rank: index + 1,
      engine_version: 7,
      server_verified: true,
      human_count: seats.length,
      season_started_at: startedAt,
      stars: false,
      encyclopedia: false,
      weekend_event_id: null,
      daily_challenge_key: null,
      daily_attempt: null,
      wins: 3, draws: 1, losses: 1,
      gf: 7, ga: 4,
      camp_pts: 10, camp_max_pts: 15,
      camp_assists: 2,
      top_scorer: false, top_assister: false, best_squad: false,
    })),
  })
}

/** The legacy path: a plain insert, as PostgREST does, with no frozen columns and no settlement row. */
async function insertLegacy(sql: SqlClient, payload: SettlementPayload): Promise<void> {
  await sql.unsafe(`
    insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, is_member, final_rank,
      engine_version, server_verified, human_count, season_started_at, stars, encyclopedia, weekend_event_id,
      daily_challenge_key, daily_attempt, wins, draws, losses, gf, ga, camp_pts, camp_max_pts, camp_assists,
      top_scorer, top_assister, best_squad, created_at)
    select $2::uuid, $3, $4, v.user_id, v.display_name, v.is_member, v.final_rank, v.engine_version, v.server_verified,
      v.human_count, v.season_started_at, v.stars, v.encyclopedia, v.weekend_event_id, v.daily_challenge_key,
      v.daily_attempt, v.wins, v.draws, v.losses, v.gf, v.ga, v.camp_pts, v.camp_max_pts, v.camp_assists,
      v.top_scorer, v.top_assister, v.best_squad, $5::text::timestamptz
    from jsonb_to_recordset($1::text::jsonb) as v(user_id uuid, display_name text, is_member boolean, final_rank integer,
      engine_version integer, server_verified boolean, human_count integer, season_started_at timestamptz,
      stars boolean, encyclopedia boolean, weekend_event_id text, daily_challenge_key text, daily_attempt smallint,
      wins integer, draws integer, losses integer, gf integer, ga integer, camp_pts integer, camp_max_pts integer,
      camp_assists integer, top_scorer boolean, top_assister boolean, best_squad boolean)`,
  [JSON.stringify(payload.results), payload.roomId, payload.roomCode, payload.competition, payload.finishedAt])
}

/**
 * The compare with --diagnostic-dir, into a temporary directory: checks that the file holds every
 * difference with its two values as Postgres gives them (a value taken for something else than a
 * number, a boolean or a presence would be left out, and only a name may be), under aliases, and
 * that neither the file nor the lines hold an id.
 */
async function compareWithDiagnostic(sql: SqlClient, now: string, mismatch: string) {
  const dir = await Deno.makeTempDir({ prefix: 'standings-compare-diagnostic-' })
  try {
    const diagnostic = await openCompareDiagnostic(dir, { formulaVersion: 1, legacySchema: 'mp_legacy', sources: {} })
    const every: StandingsDiff[] = []
    const lines: string[] = []
    const summary = await runCompare(sql, {
      log: (line) => lines.push(line),
      legacy: 'mp_legacy',
      now,
      diagnostic: {
        window: (name, all, explained) => {
          every.push(...all)
          return diagnostic.window(name, all, explained)
        },
      },
    })
    const last = JSON.parse(await diagnostic.finish({ complete: true, exitCode: 1, mismatch, release: null }))
    assertEquals([last.diagnostic_export, last.deltas], ['written', every.length])
    const text = await Deno.readTextFile(`${dir}/${last.file}`)
    const document = JSON.parse(text) as DiagnosticExport
    assertEquals(document.outcome, { complete: true, exit_code: 1, mismatch, release: null })
    const values = (rows: Array<{ field: string; sql: unknown; standings: unknown }>) => rows
      .filter((row) => row.field !== 'display_name')
      .map((row) => JSON.stringify([row.field, row.sql == null ? null : String(row.sql), row.standings == null ? null : String(row.standings)])).sort()
    assertEquals(values(document.deltas), values(every))
    assertEquals(document.deltas.length, every.length)
    assertEquals(document.deltas.filter((delta) => delta.redacted).length, every.filter((diff) => diff.field === 'display_name').length)
    for (const output of [text, lines.join('\n'), JSON.stringify(last)]) {
      assert(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(output), 'no id in the export or the lines')
    }
    for (const name of [last.file, DIAGNOSTIC_ALIAS_KEY_FILE]) assertEquals((await Deno.lstat(`${dir}/${name}`)).mode! & 0o777, 0o600)
    return { summary, every, document }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

async function fullCompare(sql: SqlClient): Promise<StandingsDiff[]> {
  const diffs: StandingsDiff[] = []
  diffs.push(...await compareSeasonWindow(sql, WINDOW))
  diffs.push(...await compareArenaWindow(sql, WINDOW))
  diffs.push(...await compareWeekendEvent(sql, EVENT_ID, 'mp_legacy'))
  diffs.push(...await compareStatRanking(sql, 'goals', 'mp_legacy'))
  diffs.push(...await compareStatRanking(sql, 'assists', 'mp_legacy'))
  for (const competition of [...COMPETITIONS, 'weekend']) diffs.push(...await compareCompetitionRanking(sql, competition, 'mp_legacy'))
  return diffs
}

async function count(sql: SqlClient, query: string, params: unknown[] = []): Promise<number> {
  const [row] = await sql.unsafe(query, params)
  return Number(Object.values(row)[0])
}

Deno.test({
  name: 'mp-settlement against Postgres',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 8)
    try {
      await sql.unsafe(`
        insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, points_multiplier, multiplier_starts_at)
        values ($1, $2::text::timestamptz, $3::text::timestamptz, $2::text::timestamptz, 2.00, $2::text::timestamptz)`, [EVENT_ID, EVENT_START, EVENT_END])
      const users = await createUsers(sql, 24)
      await loadLegacyReads(sql)

      await t.step('history: legacy rows, then a backfill during live settlements', async () => {
        const legacyRooms = []
        for (let index = 0; index < 40; index++) legacyRooms.push(await makeRoom(sql, users))
        for (const room of legacyRooms) await insertLegacy(sql, room.payload)
        const liveRooms = []
        for (let index = 0; index < 40; index++) liveRooms.push(await makeRoom(sql, users))
        // The backfill and live settlements touch the same users and rooms' users at once.
        const [backfill] = await Promise.all([
          runBackfill(sql, { log: silent, now: new Date(NOW).toISOString() }),
          (async () => {
            for (const room of liveRooms) await settleRoom(sql, room.payload, silent)
          })(),
          (async () => {
            for (const room of liveRooms.slice(0, 10)) await settleRoom(sql, room.payload, silent)
          })(),
        ])
        assert(backfill.frozenRows > 0)
        // No second pass: the guard alone must leave the newest snapshot of every user in place.
        assertEquals(await count(sql, `select count(*) from public.multiplayer_results where formula_version is null`), 0)
        assertEquals(await count(sql, `select count(*) from public.multiplayer_room_settlements where standings_applied_at is null`), 0)
        const diffs = await fullCompare(sql)
        assertEquals(diffs, [])
        // The nightly compare script sees the same clean state over every window it walks.
        const summary = await runCompare(sql, { log: silent, legacy: 'mp_legacy', now: new Date(NOW).toISOString() })
        assert(summary.windows > 5)
        assertEquals(summary.differing, 0)
        assertEquals(summary.windowNames.length, summary.windows)
        // A clean run records the read switch release, with the formula it compared.
        const release = await recordRelease(sql, summary, { legacySchema: 'mp_legacy' })
        const [recorded] = await sql.unsafe(`
          select windows, differing, explained_users, note, formula_version, legacy_schema, cardinality(window_names) as names,
            checked_at > now() - interval '1 minute' as fresh, cardinality(explained_user_ids) as explained_ids
          from public.multiplayer_standings_read_gate where id = $1::bigint`, [release])
        assertEquals({ ...recorded }, {
          windows: summary.windows, differing: 0, explained_users: 0, note: null, formula_version: 1, legacy_schema: 'mp_legacy',
          names: summary.windows, fresh: true, explained_ids: 0,
        })
        assertEquals([summary.differingUserIds, summary.explainedUserIds], [[], []])
        await sql.unsafe(`delete from public.multiplayer_standings_read_gate where id = $1::bigint`, [release])
        // Listing users that had no difference, and are in no open mismatch, is refused before any
        // write, with a clear reason.
        const stranger = crypto.randomUUID()
        const noneExplained = await runCompare(sql, { log: silent, legacy: 'mp_legacy', now: new Date(NOW).toISOString(), explainedUsers: new Set([stranger]) })
        assertEquals([noneExplained.differing, noneExplained.explainedUsers], [0, 0])
        const refusal = releaseExplainedUsers(noneExplained, { explainedUsers: new Set([stranger]) }, await openMismatchUserIds(sql))
        assertMatch('error' in refusal ? refusal.error : '', /None of the --explained-users had a difference/)
        // Never a release for a compare with differences, nor explained users without a reason.
        const refused = (promise: Promise<unknown>) => promise.then(() => 'recorded', (error: Error) => error.message)
        assertEquals(await refused(recordRelease(sql, { ...summary, differing: 1 }, { legacySchema: 'mp_legacy' })), 'mp-read-gate-differing')
        assertEquals(await refused(recordRelease(sql, { ...summary, explainedUsers: 2 }, { legacySchema: 'mp_legacy' })), 'mp-read-gate-note')
        assertEquals(await refused(recordRelease(sql, summary, { legacySchema: 'mp_legacy', note: 'nothing to explain' })), 'mp-read-gate-note')
        // The table itself refuses a dirty row, whoever writes it.
        assertEquals(await refused(Promise.resolve(sql.unsafe(`
          insert into public.multiplayer_standings_read_gate (windows, window_names, differing, formula_version, legacy_schema)
          values (3, '{}', 1, 1, 'public')`))), 'new row for relation "multiplayer_standings_read_gate" violates check constraint "multiplayer_standings_read_gate_differing_check"')
        // A release must name the explained users it counts.
        assertEquals(await refused(recordRelease(sql, { ...summary, explainedUsers: 1 }, { legacySchema: 'mp_legacy', note: 'x' })), 'mp-read-gate-explained-ids')
        assertEquals(await refused(Promise.resolve(sql.unsafe(`
          insert into public.multiplayer_standings_read_gate (windows, window_names, differing, explained_users, note, formula_version, legacy_schema)
          values (3, '{}', 0, 1, 'x', 1, 'public')`))), 'new row for relation "multiplayer_standings_read_gate" violates check constraint "multiplayer_standings_read_gate_explained_ids_check"')
        // A dirty compare leaves a mismatch row with its users, and never for a clean one.
        const dirtyUsers = [users[1], users[0]]
        const mismatch = await recordMismatch(sql, {
          ...summary, differing: 2, differingUserIds: [...dirtyUsers].sort(),
        }, 'mp_legacy')
        const [dirty] = await sql.unsafe(`
          select windows, differing, differing_users, differing_user_ids::text[] as ids, formula_version, legacy_schema
          from public.multiplayer_standings_compare_mismatches where id = $1::bigint`, [mismatch])
        assertEquals({ ...dirty }, {
          windows: summary.windows, differing: 2, differing_users: 2, ids: [...dirtyUsers].sort(), formula_version: 1, legacy_schema: 'mp_legacy',
        })
        await sql.unsafe(`delete from public.multiplayer_standings_compare_mismatches where id = $1::bigint`, [mismatch])
        assertEquals(await refused(recordMismatch(sql, summary, 'mp_legacy')), 'mp-compare-mismatch-clean')
        assertEquals(await refused(Promise.resolve(sql.unsafe(`
          insert into public.multiplayer_standings_compare_mismatches (windows, window_names, differing, differing_users, differing_user_ids, formula_version, legacy_schema)
          values (3, '{}', 0, 1, array[gen_random_uuid()], 1, 'public')`))), 'new row for relation "multiplayer_standings_compare_mismatches" violates check constraint "multiplayer_standings_compare_mismatches_differing_check"')
        // The compare saw real rows in every table.
        for (const table of ['multiplayer_season_standings', 'multiplayer_season_family_standings', 'multiplayer_arena_standings',
          'weekend_league_standings', 'multiplayer_user_daily_stats', 'multiplayer_competition_daily_standings']) {
          assert(await count(sql, `select count(*) from public.${table}`) > 0, table)
        }
        assert(await count(sql, `select count(*) from public.multiplayer_arena_standings where window_key like 'day:%'`) > 0)
      })

      await t.step('a compare that caught a room mid-settlement is explained by the next clean run', async () => {
        const now = new Date(NOW).toISOString()
        // Transaction 1 only: the results are in, the standings wait for the sweeper.
        const room = await makeRoom(sql, users.slice(10, 16), { humans: 4 })
        await writeSettlementResults(sql, room.payload, silent)
        const roomUsers = new Set(room.payload.results.map((row) => row.user_id))
        const caught = await runCompare(sql, { log: silent, legacy: 'mp_legacy', now })
        assert(caught.differing > 0)
        assert(caught.differingUserIds.length > 0 && caught.differingUserIds.every((user) => roomUsers.has(user)), 'only the room differs')
        const caughtUsers = caught.differingUserIds
        const mismatch = await recordMismatch(sql, caught, 'mp_legacy')
        // The sweeper applies the standings. The next run is clean but, on its own, explains nobody.
        await applyRoomStandings(sql, room.payload.roomId)
        const clean = await runCompare(sql, { log: silent, legacy: 'mp_legacy', now, explainedUsers: new Set(caughtUsers) })
        assertEquals([clean.differing, clean.explainedUsers], [0, 0])
        const open = await openMismatchUserIds(sql)
        assertEquals([...open].sort(), caughtUsers)
        assertEquals(releaseExplainedUsers(clean, { explainedUsers: new Set() }, open), { userIds: [] })
        // Listed with a note, the users of the open mismatch are recorded as explained, so the
        // Phase 1 drop gate (0168) counts the mismatch as explained without any delete.
        const explanation = releaseExplainedUsers(clean, { explainedUsers: new Set([...caughtUsers, crypto.randomUUID()]) }, open)
        assertEquals(explanation, { userIds: caughtUsers })
        const release = await recordRelease(sql, withExplainedUsers(clean, caughtUsers), {
          legacySchema: 'mp_legacy', note: 'Room caught between the writer transactions; the sweeper applied it.',
        })
        const [recorded] = await sql.unsafe(`
          select gate.explained_users, gate.explained_user_ids::text[] as ids,
            gate.checked_at > mismatch.checked_at and gate.checked_at <= mismatch.checked_at + interval '24 hours' as in_time,
            mismatch.differing_user_ids <@ gate.explained_user_ids as explains
          from public.multiplayer_standings_read_gate gate, public.multiplayer_standings_compare_mismatches mismatch
          where gate.id = $1::bigint and mismatch.id = $2::bigint`, [release, mismatch])
        assertEquals({ ...recorded }, { explained_users: caughtUsers.length, ids: caughtUsers, in_time: true, explains: true })
        // A mismatch older than 24 hours is no longer open: no release can explain it any more.
        assertEquals((await openMismatchUserIds(sql, new Date(Date.now() + 25 * 3_600_000).toISOString())).size, 0)
        await sql.unsafe(`delete from public.multiplayer_standings_read_gate where id = $1::bigint`, [release])
        await sql.unsafe(`delete from public.multiplayer_standings_compare_mismatches where id = $1::bigint`, [mismatch])
      })

      await t.step('a mismatch of more than 20 users is explained only by the full list the run wrote', async () => {
        const now = new Date(NOW).toISOString()
        // Two rooms caught between the writer's transactions: 26 users differ, more than the
        // terminal shows.
        const caughtRooms = []
        for (const group of [await createUsers(sql, 13), await createUsers(sql, 13)]) {
          const room = await makeRoom(sql, group, { competition: 'euro', arena: false, humans: 13 })
          await writeSettlementResults(sql, room.payload, silent)
          caughtRooms.push(room)
        }
        const printed: string[] = []
        const caught = await runCompare(sql, { log: (line) => printed.push(line), legacy: 'mp_legacy', now })
        const caughtUsers = caught.differingUserIds
        assertEquals(caughtUsers.length, 26)
        // Without --diagnostic-dir the lines carry the differences under aliases: no user id, and
        // the values as Postgres gives them (none is left out for not looking like a number).
        const samples = printed.map((line) => JSON.parse(line) as { differing_users: number; diffs: Array<{ userId: string; field: string; sql: string | null; redacted?: true }> })
        assert(samples.some((line) => line.differing_users > COMPARE_SAMPLE_SIZE && line.diffs.length === COMPARE_SAMPLE_SIZE), 'a window with more differences than its sample')
        assert(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(printed.join('\n')), 'no id in the lines')
        for (const diff of samples.flatMap((line) => line.diffs)) {
          assertMatch(diff.userId, /^u-[0-9a-f]{12}$/)
          assertEquals(diff.redacted ?? false, diff.field === 'display_name', diff.field)
        }
        const mismatch = await recordMismatch(sql, caught, 'mp_legacy')
        // --diagnostic-dir over the same rows: the same summary, and all the differences in the file.
        const kept = await compareWithDiagnostic(sql, now, mismatch)
        assertEquals(kept.summary, caught)
        assert(kept.every.length > COMPARE_SAMPLE_SIZE, 'more differences than a line samples')
        assertEquals(new Set(kept.document.deltas.map((delta) => delta.user)).size, caughtUsers.length)
        // What the run prints and writes: the total on the terminal, all 26 ids in the file.
        const file = await Deno.makeTempFile({ prefix: 'standings-compare-mismatch-', suffix: '.txt' })
        try {
          const report = await reportMismatch(mismatch, caughtUsers, file, (path, text) => Deno.writeTextFile(path, text))
          assertEquals(report, { mismatch, differing_users: 26, differing_user_ids_file: file })
          const [row] = await sql.unsafe(`select differing_users, differing_user_ids::text[] as ids
            from public.multiplayer_standings_compare_mismatches where id = $1::bigint`, [mismatch])
          assertEquals({ ...row }, { differing_users: 26, ids: caughtUsers })
          // A file that cannot be written still reports the mismatch, and says where the list is.
          const warnings: string[] = []
          const unwritable = await reportMismatch(mismatch, caughtUsers, '/nonexistent/dir/ids.txt', (path, text) => Deno.writeTextFile(path, text), (line) => warnings.push(line))
          assertEquals([unwritable.differing_users, unwritable.differing_user_ids_file], [26, null])
          assertMatch(warnings.join('\n'), new RegExp(`differing_user_ids where id = ${mismatch}\\.$`))

          for (const room of caughtRooms) await applyRoomStandings(sql, room.payload.roomId)
          const open = await openMismatchUserIds(sql)
          const releaseFor = async (argv: string[]) => {
            const args = parseCompareArgs(argv, (path) => Deno.readTextFileSync(path))
            if ('error' in args) throw new Error(args.error)
            const clean = await runCompare(sql, { log: silent, legacy: 'mp_legacy', now, explainedUsers: args.explainedUsers })
            assertEquals(clean.differing, 0)
            const explanation = releaseExplainedUsers(clean, args, open)
            if ('error' in explanation) throw new Error(explanation.error)
            return await recordRelease(sql, withExplainedUsers(clean, explanation.userIds), { legacySchema: 'mp_legacy', note: args.note })
          }
          const explains = (release: string) => sql.unsafe(`
            select gate.explained_users, mismatch.differing_user_ids <@ gate.explained_user_ids as explains
            from public.multiplayer_standings_read_gate gate, public.multiplayer_standings_compare_mismatches mismatch
            where gate.id = $1::bigint and mismatch.id = $2::bigint`, [release, mismatch]).then(([row]) => ({ ...row }))
          // A part of the list (the terminal once printed 20 ids): the release explains 20 users, not the mismatch.
          const partial = await releaseFor(['--explained-users', caughtUsers.slice(0, COMPARE_SAMPLE_SIZE).join(','), '--note', 'Caught mid-settlement.'])
          assertEquals(await explains(partial), { explained_users: COMPARE_SAMPLE_SIZE, explains: false })
          await sql.unsafe(`delete from public.multiplayer_standings_read_gate where id = $1::bigint`, [partial])
          // The file the run wrote: all 26 users, the mismatch is explained.
          const full = await releaseFor(['--explained-users-file', file, '--note', 'Caught mid-settlement.'])
          assertEquals(await explains(full), { explained_users: 26, explains: true })
          await sql.unsafe(`delete from public.multiplayer_standings_read_gate where id = $1::bigint`, [full])
        } finally {
          await Deno.remove(file)
          await sql.unsafe(`delete from public.multiplayer_standings_compare_mismatches where id = $1::bigint`, [mismatch])
        }
      })

      await t.step('two concurrent settlements for the same new user', async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
          const [fresh] = await createUsers(sql, 1)
          const others = users.slice(attempt * 3, attempt * 3 + 6)
          const left = await makeRoom(sql, [fresh, ...others.slice(0, 3)], { competition: 'worldcup', humans: 4, arena: false })
          const right = await makeRoom(sql, [fresh, ...others.slice(3, 6)], { competition: 'worldcup', humans: 4, arena: false })
          const [a, b] = await Promise.all([settleRoom(sql, left.payload, silent), settleRoom(sql, right.payload, silent)])
          assertEquals([a.write.status, b.write.status], ['written', 'written'])
          // No extra apply: the transaction 2 that runs after both results exist wins by the guard.
          const rows = await sql.unsafe(`
            select results_counted, total_points::text as total_points from public.multiplayer_season_standings
            where user_id = $1::uuid and season_key = $2::text::date`, [fresh, WINDOW.seasonKey])
          assertEquals(rows.length, 1)
          assertEquals(rows[0].results_counted, 2)
          const mismatches = await compareSeasonTotals(sql, new Map([[fresh, Number(rows[0].total_points)]]), WINDOW.seasonStart)
          assertEquals(mismatches, [])
        }
      })

      await t.step('replays do not duplicate; a different payload is refused', async () => {
        const room = await makeRoom(sql, users, { humans: 6 })
        const first = await settleRoom(sql, room.payload, silent)
        assertEquals(first.write.status, 'written')
        const before = await count(sql, `select count(*) from public.multiplayer_results where room_id = $1::uuid`, [room.payload.roomId])
        const replay = await settleRoom(sql, room.payload, silent)
        assertEquals(replay.write.status, 'replayed')
        // A later finishedAt (a sweeper retry) is not part of the hash.
        const later = await writeSettlementResults(sql, { ...room.payload, finishedAt: new Date().toISOString() }, silent)
        assertEquals(later.status, 'replayed')
        const changed = { ...room.payload, results: room.payload.results.map((r, i) => (i === 0 ? { ...r, final_rank: r.final_rank + 1 } : r)) }
        const conflict = await writeSettlementResults(sql, changed, silent)
        assertEquals(conflict.status, 'hash-mismatch')
        assertEquals(await count(sql, `select count(*) from public.multiplayer_results where room_id = $1::uuid`, [room.payload.roomId]), before)
        assertEquals(await count(sql, `select hash_conflicts from public.multiplayer_room_settlements where room_id = $1::uuid`, [room.payload.roomId]), 1)
      })

      await t.step('a deleted account does not block the settlement', async () => {
        const [gone, ...rest] = await createUsers(sql, 5)
        const room = await makeRoom(sql, [gone, ...rest], { competition: 'euro', humans: 5, arena: false })
        // The winner deletes the account before the room settles.
        const payload = { ...room.payload, results: room.payload.results.map((r) => ({ ...r, final_rank: r.user_id === gone ? 1 : r.final_rank + 1 })) }
        await sql.unsafe(`delete from auth.users where id = $1::uuid`, [gone])
        const settled = await settleRoom(sql, payload, silent)
        assertEquals(settled.write.status, 'written')
        assertEquals(settled.write.resultCount, 4)
        assertEquals(settled.standingsError, null)
        const ranks = await sql.unsafe(`select frozen_human_rank as human_rank from public.multiplayer_results where room_id = $1::uuid order by 1`, [payload.roomId])
        // Ranks count the existing accounts only, as the SQL reads do once the row cascades away.
        assertEquals(ranks.map((r) => r.human_rank)[0], 1)
        // Scores stay frozen when an account goes away after the settlement.
        const frozen = await sql.unsafe(`select id::text as id, frozen_human_rank as human_rank, score_points::text as score_points from public.multiplayer_results where room_id = $1::uuid order by id`, [payload.roomId])
        const winner = await sql.unsafe(`select user_id::text as user_id from public.multiplayer_results where room_id = $1::uuid and frozen_human_rank = 1`, [payload.roomId])
        await sql.unsafe(`delete from auth.users where id = $1::uuid`, [winner[0].user_id])
        for (const r of payload.results) if (r.user_id !== gone && r.user_id !== winner[0].user_id) reRankedUsers.add(r.user_id)
        const after = await sql.unsafe(`select id::text as id, frozen_human_rank as human_rank, score_points::text as score_points from public.multiplayer_results where room_id = $1::uuid order by id`, [payload.roomId])
        assertEquals([...after], [...frozen].filter((row) => after.some((other) => other.id === row.id)))
      })

      await t.step('the upsert guard keeps the newer snapshot', async () => {
        const [user] = users
        await sql.unsafe(`
          update public.multiplayer_season_standings set results_counted = 999, total_points = -1
          where user_id = $1::uuid and season_key = $2::text::date`, [user, WINDOW.seasonKey])
        const room = await makeRoom(sql, [user, ...users.slice(1, 4)], { competition: 'english', humans: 4, arena: false })
        await settleRoom(sql, room.payload, silent)
        assertEquals(await count(sql, `
          select total_points from public.multiplayer_season_standings where user_id = $1::uuid and season_key = $2::text::date`,
        [user, WINDOW.seasonKey]), -1)
        // A rescore (higher formula_version) still wins; restore the row with the regular version.
        await sql.unsafe(`update public.multiplayer_season_standings set results_counted = 0 where user_id = $1::uuid and season_key = $2::text::date`, [user, WINDOW.seasonKey])
        await applyRoomStandings(sql, room.payload.roomId)
        assert(await count(sql, `select total_points from public.multiplayer_season_standings where user_id = $1::uuid and season_key = $2::text::date`, [user, WINDOW.seasonKey]) >= 0)
      })

      await t.step('the sweeper settles a finished room and retries standings', async () => {
        const roomId = crypto.randomUUID()
        createdRooms.push(roomId)
        const seats = users.slice(5, 10)
        await sql.unsafe(`
          insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed,
            engine_version, settings, started_at, updated_at, live_state)
          values ($1::uuid, $2, 'public', 'worldcup', 'selecoes', 'worldcup', 48, 'finished', 1, 7, '{}'::jsonb,
            now() - interval '1 hour', now() - interval '5 minutes',
            jsonb_build_object('tournamentComplete', true, 'engineVersion', 7, 'championPlayerId', $3::text))`,
        [roomId, `SW${roomId.slice(0, 4)}`.toUpperCase(), seats[0]])
        await sql.unsafe(`
          insert into public.multiplayer_players (id, room_id, slot_number, display_name, guest_token_hash, draft_status, auth_user_id)
          select (v->>'user')::uuid, $1::uuid, (v->>'slot')::integer, 'Seat ' || (v->>'slot'), 'hash-' || (v->>'slot'), 'confirmed', (v->>'user')::uuid
          from jsonb_array_elements($2::text::jsonb) v`,
        [roomId, JSON.stringify(seats.map((user, index) => ({ user, slot: index + 1 })))])
        // A settled room whose standings failed earlier.
        const pending = await makeRoom(sql, users, { humans: 4 })
        await writeSettlementResults(sql, pending.payload, silent)
        await sql.unsafe(`update public.multiplayer_room_settlements set results_written_at = now() - interval '5 minutes' where room_id = $1::uuid`, [pending.payload.roomId])
        const counts = await sweepSettlements(sql, 50, silent, 'on')
        assertEquals(counts.roomsSettled, 1)
        // The sweeper records its MP_STANDINGS_WRITE on the row it writes (0168 reads it); a
        // caller that does not say records nothing.
        const modes = await sql.unsafe(`
          select room_id::text as room_id, write_mode from public.multiplayer_room_settlements where room_id in ($1::uuid, $2::uuid)`,
        [roomId, pending.payload.roomId])
        assertEquals(Object.fromEntries(modes.map((row) => [row.room_id, row.write_mode])), { [roomId]: 'on', [pending.payload.roomId]: null })
        assertEquals(counts.roomsFailed, 0)
        assert(counts.standingsRetried >= 1)
        assertEquals(await count(sql, `select count(*) from public.multiplayer_results where room_id = $1::uuid`, [roomId]), 5)
        assertEquals(await count(sql, `select count(*) from public.multiplayer_room_settlements where standings_applied_at is null`), 0)
        // Nothing left to do on the next run.
        const again = await sweepSettlements(sql, 50, silent)
        assertEquals(again.roomsSettled + again.standingsRetried, 0)
        // The request path records its mode the same way.
        const shadowRoom = await makeRoom(sql, users, { humans: 4 })
        await settleRoom(sql, shadowRoom.payload, silent, 'shadow')
        assertEquals((await sql.unsafe(`select write_mode from public.multiplayer_room_settlements where room_id = $1::uuid`, [shadowRoom.payload.roomId]))[0].write_mode, 'shadow')
      })

      await t.step('prune keeps an unsettled finished room for up to 24 hours, 30 minutes with legacy results', async () => {
        // One transaction, rolled back: the legacy result rows must not reach the final compare.
        const rollback = new Error('mp-settlement-test-rollback')
        let left: string[] = []
        let expected: string[] = []
        try {
          await sql.begin(async (tx) => {
            const make = async (age: string, state: 'none' | 'settled' | 'results') => {
              const roomId = crypto.randomUUID()
              const roomCode = `PR${roomId.slice(0, 4)}`.toUpperCase()
              await tx.unsafe(`
                insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed,
                  engine_version, settings, started_at, updated_at, live_state)
                values ($1::uuid, $2, 'public', 'euro', 'euro', 'euro', 24, 'finished', 1, 7, '{}'::jsonb,
                  now() - interval '25 hours', now() - $3::interval, '{"tournamentComplete": true}'::jsonb)`,
              [roomId, roomCode, age])
              if (state === 'settled') {
                await tx.unsafe(`
                  insert into public.multiplayer_room_settlements (room_id, room_code, payload_hash, formula_version)
                  values ($1::uuid, 'PRUNE', repeat('0', 64), 1)`, [roomId])
              }
              if (state === 'results') {
                // The legacy path wrote results (flag off, or transaction 1 failed) and no settlement row exists.
                await insertLegacy(tx as SqlClient, settlementPayload({
                  roomId, roomCode, competition: 'euro', weekendPointsMultiplier: '1.00',
                  finishedAt: new Date(NOW - 3_600_000).toISOString(),
                  rows: [{
                    user_id: users[3], display_name: 'Prune', is_member: false, final_rank: 1, engine_version: 7,
                    server_verified: true, human_count: 2, season_started_at: new Date(NOW - 2 * 3_600_000).toISOString(),
                    stars: false, encyclopedia: false, weekend_event_id: null, daily_challenge_key: null, daily_attempt: null,
                    wins: 1, draws: 0, losses: 0, gf: 2, ga: 0, camp_pts: 3, camp_max_pts: 3, camp_assists: 1,
                    top_scorer: false, top_assister: false, best_squad: false,
                  }],
                }))
              }
              return roomId
            }
            const unsettled = await make('10 minutes', 'none')
            const settled = await make('10 minutes', 'settled')
            const old = await make('25 hours', 'none')
            const legacyFresh = await make('10 minutes', 'results')
            const legacyOld = await make('40 minutes', 'results')
            await tx.unsafe(`select public.prune_multiplayer_rooms(now())`)
            left = (await tx.unsafe(`
              select id::text as id from public.multiplayer_rooms where id = any(array[$1, $2, $3, $4, $5]::uuid[])`,
            [unsettled, settled, old, legacyFresh, legacyOld])).map((row) => String(row.id)).sort()
            expected = [unsettled, legacyFresh].sort()
            throw rollback
          })
        } catch (error) {
          if (error !== rollback) throw error
        }
        assertEquals(left, expected)
      })

      await t.step('anon and authenticated have no privilege on the new tables', async () => {
        const rows = await sql.unsafe(`
          select t.name, r.role, p.privilege
          from unnest(array['multiplayer_room_settlements', 'multiplayer_season_standings',
            'multiplayer_season_family_standings', 'multiplayer_arena_standings', 'multiplayer_user_daily_stats',
            'multiplayer_competition_daily_standings', 'weekend_league_standings', 'multiplayer_standings_read_gate',
            'multiplayer_standings_compare_mismatches']) t(name)
          cross join unnest(array['anon', 'authenticated']) r(role)
          cross join unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p(privilege)
          where has_table_privilege(r.role, 'public.' || t.name, p.privilege)
            or not (select c.relrowsecurity from pg_class c where c.oid = ('public.' || t.name)::regclass)`)
        assertEquals([...rows], [])
        // Nor on the identity sequences, which the table revoke does not reach.
        for (const name of ['multiplayer_standings_read_gate_id_seq', 'multiplayer_standings_compare_mismatches_id_seq']) {
          const sequence = await sql.unsafe(`
            select r.role, p.privilege, has_sequence_privilege(r.role, 'public.' || $1, p.privilege) as granted
            from unnest(array['anon', 'authenticated', 'service_role']) r(role)
            cross join unnest(array['usage', 'select', 'update']) p(privilege)
            order by 1, 2`, [name])
          assertEquals(sequence.filter((row) => row.granted).map((row) => `${row.role}:${row.privilege}`),
            ['service_role:select', 'service_role:update', 'service_role:usage'], name)
        }
      })

      await t.step('admin_reset_display_name renames the standings too', async () => {
        const user = users[2]
        const [{ name }] = await sql.unsafe(`select public.admin_reset_display_name($1::uuid, $1::uuid) as name`, [user])
        const tables = [
          `select count(*) from public.multiplayer_season_standings where user_id = $1::uuid and display_name <> $2`,
          `select count(*) from public.multiplayer_competition_daily_standings where user_id = $1::uuid and display_name <> $2`,
          `select count(*) from public.multiplayer_arena_standings where user_id = $1::uuid and display_name <> $2`,
          `select count(*) from public.weekend_league_standings where user_id = $1::uuid and display_name <> $2`,
          `select count(*) from public.multiplayer_user_daily_stats where user_id = $1::uuid and (goal_display_name <> $2 or assist_display_name <> $2)`,
        ]
        for (const query of tables) assertEquals(await count(sql, query, [user, name]), 0)
        assert(await count(sql, `select count(*) from public.multiplayer_season_standings where user_id = $1::uuid`, [user]) > 0)
      })

      await t.step('after everything, the standings match the SQL reads except the frozen re-rank', async () => {
        const diffs = await fullCompare(sql)
        assertEquals(diffs.filter((diff) => !reRankedUsers.has(diff.userId)), [])
        // The legacy reads did re-rank that room, so the compare is sensitive to it.
        assert(diffs.some((diff) => reRankedUsers.has(diff.userId)))
        // The compare script fails on it, unless the operator explains those users, with a reason.
        const strict = await runCompare(sql, { log: silent, legacy: 'mp_legacy', now: new Date(NOW).toISOString() })
        assert(strict.differing > 0)
        const explained = await runCompare(sql, { log: silent, legacy: 'mp_legacy', now: new Date(NOW).toISOString(), explainedUsers: reRankedUsers })
        assertEquals(explained.differing, 0)
        assert(explained.explainedUsers > 0)
        // The dirty run names only re-ranked users, and the explained run names the same ones.
        assert(strict.differingUserIds.length > 0)
        assert(strict.differingUserIds.every((user) => reRankedUsers.has(user)))
        // The live rank against the frozen one: with --diagnostic-dir the file holds the two numbers
        // of each difference, not only who differs.
        const kept = await compareWithDiagnostic(sql, new Date(NOW).toISOString(), '10')
        assertEquals(kept.summary, strict)
        assert(kept.document.deltas.some((delta) => delta.sql !== null && delta.standings !== null && /^-?\d+(\.\d+)?$/.test(delta.sql) && /^-?\d+(\.\d+)?$/.test(delta.standings)),
          'a difference between two numbers')
        assertEquals(explained.explainedUserIds, strict.differingUserIds)
        const release = await recordRelease(sql, explained, { legacySchema: 'mp_legacy', note: 'Accounts deleted after the settlement (decision 4).' })
        assertEquals(await count(sql, `select explained_users from public.multiplayer_standings_read_gate where id = $1::bigint`, [release]), explained.explainedUsers)
        const [ids] = await sql.unsafe(`select explained_user_ids::text[] as ids from public.multiplayer_standings_read_gate where id = $1::bigint`, [release])
        assertEquals(ids.ids, explained.explainedUserIds)
        await sql.unsafe(`delete from public.multiplayer_standings_read_gate where id = $1::bigint`, [release])
      })

      // Fixed seasons, so the step reads the same on any day: season 6 (the last one of the
      // stamps) and season 7 (the first one of the miles). Its rooms come after the full compare
      // above and are judged alone, by the season compare of their own window.
      await t.step('a room with 2 or 3 humans moves the standings row only in a season of the miles', async () => {
        const stamps = seasonWindowAt('2026-11-12T12:00:00Z')
        const miles = seasonWindowAt('2026-12-02T12:00:00Z')
        assertEquals([passActive(stamps.seasonStart), passActive(miles.seasonStart)], [false, true])
        for (const window of [stamps, miles]) {
          const seats = await createUsers(sql, 4)
          const [player] = seats
          const start = Date.parse(window.seasonStart) + 86_400_000
          const readRow = async () => (await sql.unsafe(`
            select results_counted, passport_miles::text as passport_miles, passport_level
            from public.multiplayer_season_standings where user_id = $1::uuid and season_key = $2::text::date`,
          [player, window.seasonKey]))[0]
          const ownDiffs = async () => (await compareSeasonWindow(sql, window)).filter((diff) => seats.includes(diff.userId))

          const full = fixedRoom(seats, new Date(start).toISOString(), new Date(start + 3_600_000).toISOString())
          assertEquals((await settleRoom(sql, full, silent)).standingsError, null)
          const active = passActive(window.seasonStart)
          // A valid room, the first of its day and of its competition: 10 + 10 + 40 miles, level 3.
          assertEquals({ ...await readRow() }, active
            ? { results_counted: 1, passport_miles: '60', passport_level: 3 }
            : { results_counted: 1, passport_miles: '0', passport_level: 0 })

          const small = fixedRoom(seats.slice(0, 2), new Date(start + 7_200_000).toISOString(), new Date(start + 10_800_000).toISOString())
          assertEquals((await settleRoom(sql, small, silent)).standingsError, null)
          // In a season of the miles the room gives 3 miles, so it has to pass the upsert guard:
          // the count grows with it. Before the miles the season does not read it and the count
          // stays the number of season-eligible results.
          assertEquals({ ...await readRow() }, active
            ? { results_counted: 2, passport_miles: '63', passport_level: 3 }
            : { results_counted: 1, passport_miles: '0', passport_level: 0 })
          assertEquals(await ownDiffs(), [])
        }
      })
    } finally {
      await sql.unsafe(`delete from public.multiplayer_room_settlements where room_id in (
        select room_id from public.multiplayer_results where user_id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[]))`,
      [JSON.stringify(createdUsers)])
      await sql.unsafe(`delete from public.multiplayer_rooms where id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`, [JSON.stringify(createdRooms)])
      await sql.unsafe(`delete from auth.users where id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`, [JSON.stringify(createdUsers)])
      await sql.unsafe(`delete from public.multiplayer_room_settlements where room_code = 'PRUNE' or room_id not in (select room_id from public.multiplayer_results)`)
      await sql.unsafe(`delete from public.weekend_league_standings where event_id = $1`, [EVENT_ID])
      await sql.unsafe(`delete from public.weekend_league_patron_snapshot where event_id = $1`, [EVENT_ID])
      await sql.unsafe(`delete from public.weekend_league_events where id = $1`, [EVENT_ID])
      await sql.unsafe(`drop schema if exists mp_legacy cascade`)
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
