// The read switch (supabase/migrations/0244_multiplayer_standings_read_switch.sql) against the
// db:verify database: every read it replaces answers what its old body answers, row by row, on
// rooms settled by the real settlement writer, on both sides of the turn of season 7.
//
// Run by scripts/verify-migrations.mjs right after tests/deno/mpSettlementDb.ts, before the
// rollback file is applied:
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/readSwitchDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// The old bodies come from supabase/rollback/legacy_ranking_reads.sql, loaded into the schema
// mp_legacy (scripts/mp-refactor/legacy-reads.mjs); the new ones are the public functions.
//
// The clock. The reads take the current season from multiplayer_season_window_at(now()) and the
// pages of season 7 from engine_version_starts_at(8). While the suite runs, both functions are
// wrapped so that a transaction that sets mp.test_clock_shift reads `now() + shift` as its clock
// (only a call with now() itself moves; a call with any other instant answers as before). Each
// phase sets the shift to a fixed instant, so the suite reads the same seasons on any day:
//   season 6: current season 6 (2026-11-09 to 11-30), previous season 5;
//   season 7: current season 7 (from 2026-11-30 03:00 UTC, the first of the Passport miles),
//             previous season 6.
// The rooms are spread over seasons 5, 6 and 7, with rooms on both sides of the turn, plus a few
// rooms of the last hours of the real clock, which the day/week/month boards read.
//
// Accepted difference, by design (Pedro's decision 4): a room where an account was deleted after
// the settlement. The old bodies rank that room again without the account; the standings keep the
// scores frozen at the settlement. The last step builds that case on its own and checks that it is
// the only thing that differs.
//
// Also here: the gate of the migration, and settle_weekend_league, which 0244 re-creates so that it
// pays the champion of an edition only when the standings count every result of it (from the
// results, so a room the prune deleted still counts), with the operator's query of the editions
// that wait (supabase/rollout/weekend-settle-pending.sql) and the recovery of a room
// (scripts/mp-refactor/standings-recover-rooms.ts).
//
// Everything the suite creates is deleted at the end, and the wrapped functions are put back.
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1'
import { saoPauloDate } from '../../supabase/functions/_shared/mpScoring/index.ts'
import { settlementPayload, type SettlementPayload } from '../../supabase/functions/_shared/mpSettlement/compute.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { sweepSettlements, weekendGapRooms, weekendGapsLeft } from '../../supabase/functions/_shared/mpSettlement/sweep.ts'
import {
  applyRoomStandings, freezeRooms, pendingStandingsRooms, settleRoom, writeSettlementResults, type SqlClient, type SqlTx,
} from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { loadLegacyReads, recordRelease, runCompare } from '../../scripts/mp-refactor/standings-compare.ts'
import { parseRoomIds, recoverRooms } from '../../scripts/mp-refactor/standings-recover-rooms.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const READ_SWITCH = new URL('../../supabase/migrations/0244_multiplayer_standings_read_switch.sql', import.meta.url)
// The operator's query of the Weekend editions still to be paid (read only, no player in it).
const SETTLE_PENDING = new URL('../../supabase/rollout/weekend-settle-pending.sql', import.meta.url)

// Every room competition: the Copa Sudamericana and the league rooms of season 7 included.
const COMPETITIONS = [
  'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil', 'english',
  'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'sudamericana',
  'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls',
]

const SEASON_5_START = Date.parse('2026-10-19T03:00:00Z')
const SEASON_6_START = Date.parse('2026-11-09T03:00:00Z')
const SEASON_7_START = Date.parse('2026-11-30T03:00:00Z')
const PHASES = [
  { name: 'season 6 current, season 5 previous', clock: '2026-11-27T15:00:00Z', seasonKey: '2026-11-09', previousKey: '2026-10-19' },
  { name: 'season 7 current, season 6 previous', clock: '2026-12-03T15:00:00Z', seasonKey: '2026-11-30', previousKey: '2026-11-09' },
]
const HOUR = 3_600_000
const DAY = 24 * HOUR
const REAL_NOW = Date.now()
const RUN = REAL_NOW.toString(36)
// One Weekend edition in each of seasons 6 and 7.
const EVENTS = [
  { id: `test-read-switch-6-${RUN}`, starts: '2026-11-20T21:00:00Z', ends: '2026-11-23T03:00:00Z' },
  { id: `test-read-switch-7-${RUN}`, starts: '2026-11-30T03:00:00Z', ends: '2026-12-03T03:00:00Z' },
]
// The edition the settlement step settles, on the real clock (settle_weekend_league reads now()).
const SETTLE_EVENT = `test-read-switch-settle-${RUN}`
// The sweeper's Weekend step: an edition to be paid, one already paid and one disabled.
const SWEEP_EVENT = `test-read-switch-sweep-${RUN}`
const SWEEP_PAID_EVENT = `test-read-switch-sweep-paid-${RUN}`
const SWEEP_OFF_EVENT = `test-read-switch-sweep-off-${RUN}`
const FAIR_SWEEPS = [
  { name: 'limit 20 with 20 tied failures', limit: 20, fail: true, tiedWithB: false },
  { name: 'limit 1 with a distinct timestamp', limit: 1, fail: true, tiedWithB: false },
  { name: 'limit 1 breaking a timestamp tie by room id', limit: 1, fail: false, tiedWithB: true },
].map((fixture, i) => ({ ...fixture, events: ['a', 'b', 'off'].map((suffix) => `test-fair-${i}-${suffix}-${RUN}`) }))
const SWEEP_EVENTS = [SWEEP_EVENT, SWEEP_PAID_EVENT, SWEEP_OFF_EVENT, ...FAIR_SWEEPS.flatMap(({ events }) => events)]

let seed = 0x7ead5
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

const createdUsers: string[] = []
const createdRooms: string[] = []
// The players of the tie fixtures, which every season and Arena board must hold.
const tieUsers: string[] = []
const challengeKeys = new Set<string>()
const attemptsByUserDay = new Map<string, number>()

type Tx = { unsafe(query: string, params?: unknown[]): PromiseLike<Array<Record<string, unknown>>> }

// A new account's profile gets the slug 'jogador-' + the first 6 hex digits of a hash of its id
// (0091), and the slug is unique. Two random ids share those 24 bits now and then, which refuses
// the whole insert: the batch is drawn again, so no step fails on the luck of its ids.
const SLUG_DRAWS = 5
const slugTaken = (error: unknown) =>
  typeof error === 'object' && error !== null && 'constraint_name' in error &&
  error.constraint_name === 'profiles_multiplayer_slug_unique_idx'

async function createUsers(sql: SqlClient, count: number): Promise<string[]> {
  for (let draw = 1; ; draw++) {
    const ids = Array.from({ length: count }, () => crypto.randomUUID())
    try {
      await sql.unsafe(`insert into auth.users (id) select jsonb_array_elements_text($1::text::jsonb)::uuid`, [JSON.stringify(ids)])
    } catch (error) {
      if (draw < SLUG_DRAWS && slugTaken(error)) continue
      throw error
    }
    createdUsers.push(...ids)
    return ids
  }
}

/** A room that starts at `startedAt`, settled by the real writer, as production does. */
async function playRoom(
  sql: SqlClient,
  users: string[],
  startedAtMs: number,
  options: { competition?: string; event?: string; humans?: number; arena?: boolean } = {},
): Promise<SettlementPayload> {
  const roomId = crypto.randomUUID()
  const competition = options.event ? 'weekend' : options.competition ?? pick(COMPETITIONS)
  const weekend = competition === 'weekend'
  const arena = !weekend && (options.arena ?? chance(0.3))
  const startedAt = new Date(startedAtMs).toISOString()
  const finishedAt = new Date(startedAtMs + between(20, 90) * 60_000).toISOString()
  if (weekend) {
    await sql.unsafe(`
      insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed,
        engine_version, settings, started_at, updated_at)
      values ($1::uuid, $2, 'public', 'weekend', 'brasileirao', 'copadobrasil', 16, 'finished', 1, 7,
        jsonb_build_object('weekendEventId', $3::text), $4::text::timestamptz, now() - interval '1 hour')`,
    [roomId, roomId.slice(0, 6).toUpperCase(), options.event, startedAt])
    createdRooms.push(roomId)
  }
  const humanCount = options.humans ?? between(3, Math.min(12, users.length))
  const seated = [...users].sort(() => random() - 0.5).slice(0, humanCount)
  const stars = chance(0.3)
  const encyclopedia = !stars && chance(0.3)
  // The challenge of the Sao Paulo day the room started in.
  const challengeKey = `multi-daily:${saoPauloDate(startedAt)}`
  const attempts: Array<Record<string, unknown>> = []
  const rows = seated.map((userId, index) => {
    const played = between(3, 8)
    const wins = between(0, played)
    const draws = between(0, played - wins)
    let dailyKey: string | null = null
    let dailyAttempt: number | null = null
    if (arena && chance(0.9)) {
      const key = `${userId}:${challengeKey}`
      const attempt = (attemptsByUserDay.get(key) ?? 0) + 1
      if (attempt <= 5) {
        attemptsByUserDay.set(key, attempt)
        dailyKey = challengeKey
        dailyAttempt = attempt
        challengeKeys.add(challengeKey)
        attempts.push({ challenge_key: challengeKey, user_id: userId, room_id: roomId, attempt_number: attempt, consumed_at: startedAt })
      }
    }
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
      weekend_event_id: weekend ? options.event : null,
      daily_challenge_key: dailyKey,
      daily_attempt: dailyAttempt,
      wins, draws, losses: played - wins - draws,
      gf: between(0, 20), ga: between(0, 20),
      camp_pts: wins * 3 + draws, camp_max_pts: played * 3,
      camp_assists: chance(0.8) ? between(0, 12) : null,
      top_scorer: chance(0.1), top_assister: chance(0.1), best_squad: chance(0.1),
    }
  })
  // As in production, an Arena result carries the attempt its player reserved for the challenge.
  if (attempts.length > 0) {
    await sql.unsafe(`
      insert into public.multiplayer_daily_attempts (challenge_key, challenge_date, user_id, room_id, attempt_number, consumed_at)
      select v.challenge_key, substr(v.challenge_key, 13)::date, v.user_id, v.room_id, v.attempt_number, v.consumed_at
      from jsonb_to_recordset($1::text::jsonb) as v(challenge_key text, user_id uuid, room_id uuid, attempt_number smallint, consumed_at timestamptz)`,
    [JSON.stringify(attempts)])
  }
  const payload = settlementPayload({
    roomId, roomCode: roomId.slice(0, 6).toUpperCase(), competition,
    weekendPointsMultiplier: weekend ? '2.00' : '1.00', finishedAt, rows,
  })
  const settled = await settleRoom(sql, payload, silent)
  assertEquals([settled.write.status, settled.standingsError], ['written', null], `room ${roomId}`)
  return payload
}

/**
 * Results written by the legacy path (a plain insert, no settlement row and no frozen columns), one
 * per user in seat order. With human_count null they are the rows of before the human count, which
 * the competition board still sums at read time. Returns the room id.
 */
async function insertLegacyResults(
  sql: SqlClient | SqlTx,
  seats: string[],
  competition: string,
  createdAt: string,
  options: { roomId?: string; humanCount?: number | null; weekendEventId?: string } = {},
): Promise<string> {
  const roomId = options.roomId ?? crypto.randomUUID()
  await sql.unsafe(`
    insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, is_member, final_rank,
      engine_version, server_verified, human_count, season_started_at, created_at, weekend_event_id)
    select $1::uuid, $2, $3, seat.id, 'Legacy ' || left(seat.id::text, 4), false, seat.position::integer, 7, true,
      $5::integer, $4::text::timestamptz, $4::text::timestamptz, $7
    from unnest($6::uuid[]) with ordinality as seat(id, position)`,
  [roomId, `LG${roomId.slice(0, 4)}`.toUpperCase(), competition, createdAt, options.humanCount ?? null, seats,
    options.weekendEventId ?? null])
  return roomId
}

/** A start time between two instants, at least 2 hours before the second. */
function startBetween(low: number, high: number): number {
  return low + Math.floor(random() * Math.max(1, high - low - 2 * HOUR))
}

/**
 * The statement of supabase/rollout/weekend-settle-pending.sql without its read-only transaction,
 * so a test can run it inside its own (rolled back) transaction.
 */
async function settlePendingQuery(): Promise<string> {
  const text = await Deno.readTextFile(SETTLE_PENDING)
  const begin = '\nbegin transaction read only;\n'
  const end = '\nrollback;\n'
  assert(text.includes(begin) && text.endsWith(end), 'weekend-settle-pending.sql runs in one read-only transaction')
  const statement = text.slice(text.indexOf(begin) + begin.length, text.length - end.length).trim()
  assert(statement.endsWith(';') && statement.indexOf(';') === statement.length - 1, 'weekend-settle-pending.sql holds one statement')
  return statement.slice(0, -1)
}

/**
 * The row of one edition in weekend-settle-pending.sql (null when it is not listed), without the
 * two ages, and what weekend_league_standings_gaps answers for it.
 */
async function settlePending(tx: Tx | SqlClient, query: string, eventId: string) {
  const [listed] = await tx.unsafe(`
    select to_jsonb(pending) - 'unpaid_for' - 'oldest_missing_result_age' as row from (${query}) pending where pending.event_id = $1`,
  [eventId])
  const [gaps] = await tx.unsafe(`
    select count(*)::integer as players, coalesce(sum(results - counted), 0)::integer as results
    from public.weekend_league_standings_gaps($1)`, [eventId])
  return { listed: (listed?.row ?? null) as Record<string, unknown> | null, gaps: { ...gaps } }
}

/**
 * A room of fixed seats (final rank = seat order) where every seat has the same match stats, so two
 * players who swap seats between two such rooms end with the same points. Arena rooms reserve the
 * given attempt of each seat.
 */
async function fixedRoom(
  sql: SqlClient,
  seats: string[],
  names: Map<string, string>,
  startedAtMs: number,
  arena: { key: string; attempts: number[] } | null = null,
): Promise<void> {
  const roomId = crypto.randomUUID()
  const startedAt = new Date(startedAtMs).toISOString()
  if (arena) {
    await sql.unsafe(`
      insert into public.multiplayer_daily_attempts (challenge_key, challenge_date, user_id, room_id, attempt_number, consumed_at)
      select $1, substr($1, 13)::date, v.user_id, $2::uuid, v.attempt, $3::timestamptz
      from jsonb_to_recordset($4::text::jsonb) as v(user_id uuid, attempt smallint)`,
    [arena.key, roomId, startedAt, JSON.stringify(seats.map((user, index) => ({ user_id: user, attempt: arena.attempts[index] })))])
    challengeKeys.add(arena.key)
  }
  const payload = settlementPayload({
    roomId, roomCode: roomId.slice(0, 6).toUpperCase(), competition: 'worldcup', weekendPointsMultiplier: '1.00',
    finishedAt: new Date(startedAtMs + HOUR).toISOString(),
    rows: seats.map((user, index) => ({
      user_id: user, display_name: names.get(user) ?? `Player ${user.slice(0, 4)}`, is_member: false, final_rank: index + 1,
      engine_version: 7, server_verified: true, human_count: seats.length, season_started_at: startedAt,
      stars: false, encyclopedia: false, weekend_event_id: null,
      daily_challenge_key: arena ? arena.key : null, daily_attempt: arena ? arena.attempts[index] : null,
      wins: 3, draws: 1, losses: 1, gf: 7, ga: 4, camp_pts: 10, camp_max_pts: 15, camp_assists: 2,
      top_scorer: false, top_assister: false, best_squad: false,
    })),
  })
  const settled = await settleRoom(sql, payload, silent)
  assertEquals([settled.write.status, settled.standingsError], ['written', null], `room ${roomId}`)
}

/** weekend_league_ranking of an edition, from the standings (public) or from the results (mp_legacy). */
async function weekendRanking(sql: SqlClient, schema: string, eventId: string) {
  return (await sql.unsafe(`
    select rank::integer as rank, user_id::text as user_id, total_points::integer as points, titles::integer as titles,
      rooms_played::integer as rooms
    from ${schema}.weekend_league_ranking($1) order by rank`, [eventId])).map((row) => ({ ...row }))
}

/** What an edition has paid: its rewards, its champion medals and whether it is settled. */
async function weekendPaid(sql: SqlClient, eventId: string) {
  return {
    rewards: (await sql.unsafe(`
      select user_id::text as user_id, reward from public.weekend_league_rewards where event_id = $1`, [eventId])).map((row) => ({ ...row })),
    medals: (await sql.unsafe(`
      select user_id::text as user_id from public.multiplayer_medal_awards
      where medal_key = 'weekend_champion' and season_key = $1`, [eventId])).map((row) => row.user_id),
    settled: (await sql.unsafe(`select settled_at is not null as settled from public.weekend_league_events where id = $1`, [eventId]))[0].settled,
  }
}

/**
 * A finished room of a Weekend edition with fixed seats (final rank = seat order, the same match
 * stats for every seat), settled by the writer. With `standings` false only transaction 1 runs:
 * the results and the settlement row are written, the standings are not (as when transaction 2
 * fails and waits for the sweeper). Returns the room id.
 */
async function weekendRoom(sql: SqlClient, eventId: string, seats: string[], startedAtMs: number, standings: boolean): Promise<string> {
  const roomId = crypto.randomUUID()
  const startedAt = new Date(startedAtMs).toISOString()
  await sql.unsafe(`
    insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed,
      engine_version, settings, started_at, updated_at)
    values ($1::uuid, $2, 'public', 'weekend', 'brasileirao', 'copadobrasil', 16, 'finished', 1, 7,
      jsonb_build_object('weekendEventId', $3::text), $4::text::timestamptz, now() - interval '1 hour')`,
  [roomId, roomId.slice(0, 6).toUpperCase(), eventId, startedAt])
  createdRooms.push(roomId)
  const payload = settlementPayload({
    roomId, roomCode: roomId.slice(0, 6).toUpperCase(), competition: 'weekend', weekendPointsMultiplier: '1.00',
    finishedAt: new Date(startedAtMs + HOUR).toISOString(),
    rows: seats.map((user, index) => ({
      user_id: user, display_name: `Weekend ${user.slice(0, 4)}`, is_member: false, final_rank: index + 1,
      engine_version: 7, server_verified: true, human_count: seats.length, season_started_at: startedAt,
      stars: false, encyclopedia: false, weekend_event_id: eventId, daily_challenge_key: null, daily_attempt: null,
      wins: 3, draws: 1, losses: 1, gf: 7, ga: 4, camp_pts: 10, camp_max_pts: 15, camp_assists: 2,
      top_scorer: false, top_assister: false, best_squad: false,
    })),
  })
  if (standings) {
    const settled = await settleRoom(sql, payload, silent)
    assertEquals([settled.write.status, settled.standingsError], ['written', null], `room ${roomId}`)
  } else {
    const write = await writeSettlementResults(sql, payload, silent)
    assertEquals(write.status, 'written', `room ${roomId}`)
  }
  return roomId
}

// ---------------------------------------------------------------------------------------------
// Running a read in a phase
// ---------------------------------------------------------------------------------------------

interface CallOptions {
  /** auth.uid() of the call. */
  as?: string
  /** The call answers one value (jsonb or scalar), not a set of rows. */
  scalar?: boolean
  /**
   * The old body reads the profile season cache (0148/0207): refresh it in the same transaction,
   * under the lock of the refresh, so the pg_cron refresh of the real clock cannot replace it
   * before the read.
   */
  cache?: boolean
  /** The call writes (club_update): roll its transaction back after reading the answer. */
  rollback?: boolean
}

const ROLLBACK = new Error('read-switch-test-rollback')

async function readIn(sql: SqlClient, clock: string, schema: string, call: string, params: unknown[], options: CallOptions): Promise<unknown> {
  let answer: unknown = null
  try {
    answer = await sql.begin(async (tx: Tx) => {
      await tx.unsafe(`select set_config('mp.test_clock_shift', ($1::timestamptz - now())::text, true)`, [clock])
      if (options.as) {
        await tx.unsafe(`select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`,
          [JSON.stringify({ sub: options.as, role: 'authenticated' }), options.as])
      }
      if (options.cache) {
        await tx.unsafe(`select pg_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0))`)
        await tx.unsafe(`select public.refresh_multiplayer_profile_season_cache()`)
      }
      const query = options.scalar
        ? `select to_jsonb(${schema}.${call}) as row`
        : `select to_jsonb(t) as row from ${schema}.${call} t`
      const rows = await tx.unsafe(query, params)
      answer = { rows: rows.map((row) => row.row) }
      if (options.rollback) throw ROLLBACK
      return answer
    })
    return answer
  } catch (error) {
    if (error === ROLLBACK) return answer
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** Rows compared per function (the name before the parenthesis), so no read passes on two empty answers. */
const comparedRows = new Map<string, number>()

/** The new body (public) answers what the old one (mp_legacy) answers, or fails with the same error. */
async function same(sql: SqlClient, clock: string, call: string, params: unknown[] = [], options: CallOptions = {}): Promise<unknown[]> {
  const legacy = await readIn(sql, clock, 'mp_legacy', call, params, options)
  const current = await readIn(sql, clock, 'public', call, params, options)
  assertEquals(current, legacy, `${call} ${JSON.stringify(params)}${options.as ? ` as ${options.as}` : ''} at ${clock}`)
  const rows = 'rows' in (current as object) ? (current as { rows: unknown[] }).rows : []
  const name = call.slice(0, call.indexOf('('))
  const answered = options.scalar ? rows.filter((row) => row !== null).length : rows.length
  comparedRows.set(name, (comparedRows.get(name) ?? 0) + answered)
  return rows
}

// ---------------------------------------------------------------------------------------------
// The clock wrapper and the award stub
// ---------------------------------------------------------------------------------------------

const WRAPPED = [
  'public.multiplayer_season_window_at(timestamptz)',
  'public.engine_version_starts_at(integer)',
  'public.award_multiplayer_season_rewards()',
  // The pg_cron jobs that award medals or seed séries on the real clock (award-multiplayer-daily-arena-champions
  // at minute 10, award-multiplayer-arena-season-rewards at 15, roll-multiplayer-season-series at 7 and 37).
  'public.award_multiplayer_daily_arena_champions(date)',
  'public.award_multiplayer_arena_season_rewards()',
  'public.roll_multiplayer_season_series()',
]

async function savedDefinitions(sql: SqlClient): Promise<Map<string, string>> {
  const rows = await sql.unsafe(`
    select signature, pg_get_functiondef(signature::regprocedure) as definition
    from unnest($1::text[]) as s(signature)`, [WRAPPED])
  return new Map(rows.map((row) => [String(row.signature), String(row.definition)]))
}

async function wrapFunctions(sql: SqlClient, saved: Map<string, string>): Promise<void> {
  await sql.unsafe(`drop schema if exists mp_test_clock cascade`)
  await sql.unsafe(`create schema mp_test_clock`)
  await sql.unsafe(`revoke all on schema mp_test_clock from public`)
  // Copies of the real calendar, which the wrappers call.
  await sql.unsafe(saved.get(WRAPPED[0])!.replace('public.multiplayer_season_window_at(', 'mp_test_clock.multiplayer_season_window_at('))
  await sql.unsafe(saved.get(WRAPPED[1])!.replace('public.engine_version_starts_at(', 'mp_test_clock.engine_version_starts_at('))
  await sql.unsafe(`
    create or replace function public.multiplayer_season_window_at(p_at timestamptz)
    returns table (season_start timestamptz, season_end timestamptz, season_key text, season_number integer)
    language sql immutable set search_path to 'public' as $$
      select * from mp_test_clock.multiplayer_season_window_at(
        case when $1 = now()
          then $1 + coalesce(nullif(current_setting('mp.test_clock_shift', true), '')::interval, interval '0')
          else $1 end)
    $$`)
  await sql.unsafe(`
    create or replace function public.engine_version_starts_at(p_engine_version integer)
    returns timestamptz
    language sql stable set search_path to '' as $$
      select mp_test_clock.engine_version_starts_at($1)
        - coalesce(nullif(current_setting('mp.test_clock_shift', true), '')::interval, interval '0')
    $$`)
  // Both previous-season bodies call the season closure first. It writes closures, snapshots and
  // medals by the real clock, the same way in both, so it stays out of the comparison.
  await sql.unsafe(`
    create or replace function public.award_multiplayer_season_rewards()
    returns integer language plpgsql security definer set search_path to '' as $$ begin return 0; end $$`)
  // pg_cron keeps running while the suite reads. A job that commits between the old read and the new
  // one of a comparison makes them differ: the daily Arena job once gave a player an Arena placement
  // medal (from the suite's own Arena rooms of a closed day) after the old _multiplayer_profile_row
  // answered and before the new one did. No read the suite compares calls these functions, so while
  // they answer 0 the jobs write nothing and every comparison reads the same medals and séries.
  await sql.unsafe(`
    create or replace function public.award_multiplayer_daily_arena_champions(p_through_date date default null)
    returns integer language plpgsql security definer set search_path to '' as $$ begin return 0; end $$`)
  await sql.unsafe(`
    create or replace function public.award_multiplayer_arena_season_rewards()
    returns integer language plpgsql security definer set search_path to '' as $$ begin return 0; end $$`)
  await sql.unsafe(`
    create or replace function public.roll_multiplayer_season_series()
    returns integer language plpgsql security definer set search_path to '' as $$ begin return 0; end $$`)
}

async function restoreFunctions(sql: SqlClient, saved: Map<string, string>): Promise<void> {
  for (const definition of saved.values()) await sql.unsafe(definition)
  await sql.unsafe(`drop schema if exists mp_test_clock cascade`)
  const rows = await sql.unsafe(`
    select signature, pg_get_functiondef(signature::regprocedure) = $2::text::jsonb ->> signature as same
    from unnest($1::text[]) as s(signature)`, [WRAPPED, JSON.stringify(Object.fromEntries(saved))])
  assertEquals(rows.filter((row) => row.same !== true).map((row) => row.signature), [])
}

// ---------------------------------------------------------------------------------------------

Deno.test({
  name: 'the read switch answers what the reads it replaces answered',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 6)
    let saved: Map<string, string> | null = null
    try {
      saved = await savedDefinitions(sql)
      assertEquals(saved.size, WRAPPED.length)
      await wrapFunctions(sql, saved)
      await loadLegacyReads(sql)
      // Settled from the start, so the Weekend cron never settles them (rewards and membership time
      // would move is_member/is_patron between two reads); the ranking reads do not look at it.
      for (const event of EVENTS) {
        await sql.unsafe(`
          insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, points_multiplier, multiplier_starts_at, settled_at)
          values ($1, $2::text::timestamptz, $3::text::timestamptz, $2::text::timestamptz, 2.00, $2::text::timestamptz, now())`,
        [event.id, event.starts, event.ends])
      }
      const users = await createUsers(sql, 30)

      await t.step('rooms of seasons 5, 6 and 7, settled by the writer', async () => {
        for (let index = 0; index < 25; index++) await playRoom(sql, users, startBetween(SEASON_5_START, SEASON_6_START))
        for (let index = 0; index < 45; index++) await playRoom(sql, users, startBetween(SEASON_6_START, SEASON_7_START))
        for (let index = 0; index < 45; index++) await playRoom(sql, users, startBetween(SEASON_7_START, Date.parse(PHASES[1].clock)))
        // Both sides of the turn: the last minutes of season 6 and the first ones of season 7.
        for (const offset of [-50, -20, -5, 5, 20, 50]) {
          await playRoom(sql, users, SEASON_7_START + offset * 60_000 - (offset < 0 ? 90 * 60_000 : 0))
        }
        for (const event of EVENTS) {
          const starts = Date.parse(event.starts)
          for (let index = 0; index < 8; index++) await playRoom(sql, users, startBetween(starts, Date.parse(event.ends)), { event: event.id })
        }
        // Every competition has rooms in seasons 6 and 7 (the Passport pages and the boards).
        for (const competition of COMPETITIONS) {
          await playRoom(sql, users, startBetween(SEASON_6_START, SEASON_7_START), { competition, humans: between(4, 8) })
          await playRoom(sql, users, startBetween(SEASON_7_START, Date.parse(PHASES[1].clock)), { competition, humans: between(4, 8) })
        }
        // The last hours of the real clock, for the boards of the day, the week and the month.
        for (let index = 0; index < 8; index++) await playRoom(sql, users, REAL_NOW - between(3, 20) * HOUR)
        // Ties the random rooms rarely make, in season 7:
        // - same points, different Passport level: the level breaks the tie of the season board
        //   (0225). The pair swaps seats in two rooms; one of them also plays four rooms of 2
        //   humans, which give miles and no point.
        const [levelUp, levelSame, levelA, levelB, arenaMore, arenaLess, arenaA, arenaB] = await createUsers(sql, 8)
        const names = new Map([
          [levelUp, 'Zz level tie'], [levelSame, 'Aa level tie'], [arenaMore, 'Aa arena tie'], [arenaLess, 'Zz arena tie'],
        ])
        tieUsers.push(levelUp, levelSame, arenaMore, arenaLess)
        const day = Date.parse('2026-12-01T13:00:00Z')
        await fixedRoom(sql, [levelUp, levelSame, levelA, levelB], names, day)
        await fixedRoom(sql, [levelSame, levelUp, levelA, levelB], names, day + 2 * HOUR)
        for (let index = 0; index < 4; index++) await fixedRoom(sql, [levelUp, levelA], names, day + (4 + 2 * index) * HOUR)
        // - same Arena points and stars, more attempts used: the attempts break the tie of the Arena.
        const arenaDay = Date.parse('2026-12-02T13:00:00Z')
        await fixedRoom(sql, [arenaMore, arenaLess, arenaA, arenaB], names, arenaDay, { key: 'multi-daily:2026-12-02', attempts: [1, 1, 1, 1] })
        await fixedRoom(sql, [arenaLess, arenaMore, arenaA, arenaB], names, arenaDay + 2 * HOUR, { key: 'multi-daily:2026-12-02', attempts: [2, 2, 2, 2] })
        await sql.unsafe(`
          insert into public.multiplayer_daily_attempts (challenge_key, challenge_date, user_id, room_id, attempt_number, consumed_at)
          values ('multi-daily:2026-12-02', '2026-12-02', $1::uuid, gen_random_uuid(), 3, $2::timestamptz)`,
        [arenaMore, new Date(arenaDay + 5 * HOUR).toISOString()])
        const tie = await sql.unsafe(`
          select user_id::text as user_id, total_points::integer as points, passport_level as level
          from public.multiplayer_season_standings where season_key = '2026-11-30' and user_id = any($1::uuid[])`, [[levelUp, levelSame]])
        const byUser = new Map(tie.map((row) => [String(row.user_id), row]))
        assertEquals(byUser.get(levelUp)!.points, byUser.get(levelSame)!.points, 'the level pair ties on points')
        assert(Number(byUser.get(levelUp)!.level) > Number(byUser.get(levelSame)!.level), 'the level pair has different levels')
        const arenaTie = await sql.unsafe(`
          select total_points::integer as points, stars from public.multiplayer_arena_standings
          where window_key = 'season:2026-11-30' and user_id = any($1::uuid[])`, [[arenaMore, arenaLess]])
        assertEquals(arenaTie.length, 2)
        assertEquals({ ...arenaTie[0] }, { ...arenaTie[1] }, 'the Arena pair ties on points and stars')
        // A few rooms of the legacy path (no frozen score, no standings; human_count null): the
        // competition board still sums them at read time.
        for (const competition of ['euro', 'worldcup', 'libertadores']) {
          const legacyRoom = await insertLegacyResults(sql, users.slice(0, 4), competition, new Date(REAL_NOW - 40 * DAY).toISOString())
          // As the backfill did in production (null ranks: they are not ranked).
          assertEquals(await freezeRooms(sql as unknown as SqlTx, [legacyRoom]), 4)
        }
        for (const key of ['multiplayer_season_standings', 'multiplayer_season_family_standings', 'multiplayer_arena_standings',
          'multiplayer_competition_daily_standings', 'multiplayer_user_daily_stats', 'weekend_league_standings']) {
          const [row] = await sql.unsafe(`select count(*)::integer as n from public.${key} where user_id = any($1::uuid[])`, [users])
          assert(Number(row.n) > 0, key)
        }
        for (const phase of PHASES) {
          for (const key of [phase.seasonKey, phase.previousKey]) {
            const [row] = await sql.unsafe(`
              select count(*)::integer as n from public.multiplayer_season_standings where season_key = $1::date and user_id = any($2::uuid[])`,
            [key, users])
            assert(Number(row.n) > 10, `standings of ${key}`)
          }
        }
      })

      for (const phase of PHASES) {
        await t.step(`every read answers as before: ${phase.name}`, async () => {
          const clock = phase.clock
          const [window] = await sql.begin(async (tx: Tx) => {
            await tx.unsafe(`select set_config('mp.test_clock_shift', ($1::timestamptz - now())::text, true)`, [clock])
            return await tx.unsafe(`
              select (select season_key from public.multiplayer_current_season_window()) as current_key,
                (select season_key from public.multiplayer_previous_season_window()) as previous_key,
                coalesce(now() >= public.engine_version_starts_at(8), false) as season7_open`)
          })
          assertEquals({ ...window }, { current_key: phase.seasonKey, previous_key: phase.previousKey, season7_open: phase.seasonKey === '2026-11-30' })
          const callers = [null, users[7], users[29]]
          const pages = [[100, 0], [5, 0], [5, 5], [3, 10]]
          // The old Arena status reads the caller's rank from a 60-second cache: start it fresh.
          await sql.unsafe(`delete from public.multiplayer_arena_status_cache`)

          for (const caller of callers) {
            for (const [limit, offset] of pages) {
              await same(sql, clock, `multiplayer_season_ranking($1::integer, $2::uuid, $3::integer)`, [limit, caller, offset], { cache: true })
            }
          }

          // The previous season: first its live ranking (no closure), then its closure snapshot. The
          // closures of the db:verify database were written at migration time, with the calendar of
          // their day, so one may hold the number of the previous season: set those aside meanwhile.
          const [previous] = await sql.unsafe(`
            select s.season_start, s.season_end, s.season_number
            from mp_test_clock.multiplayer_season_window_at($1::text::timestamptz) s`, [`${phase.previousKey}T12:00:00Z`])
          const [{ closures, snapshots }] = await sql.unsafe(`
            with closures as (
              select c.* from public.multiplayer_season_closures c where c.season_key = $1 or c.season_number = $2::integer
            )
            select coalesce((select jsonb_agg(to_jsonb(c)) from closures c), '[]'::jsonb)::text as closures,
              coalesce((select jsonb_agg(to_jsonb(s)) from public.multiplayer_season_ranking_snapshots s
                where s.season_key in (select season_key from closures)), '[]'::jsonb)::text as snapshots`,
          [phase.previousKey, previous.season_number])
          await sql.unsafe(`delete from public.multiplayer_season_closures where season_key = $1 or season_number = $2::integer`,
            [phase.previousKey, previous.season_number])
          try {
            for (const caller of callers) {
              for (const [limit, offset] of pages) {
                await same(sql, clock, `multiplayer_previous_season_ranking($1::integer, $2::uuid, $3::integer)`, [limit, caller, offset])
              }
            }
            // The snapshot the closure writes (award_multiplayer_season_rewards_with_global_lock).
            await sql.unsafe(`
              insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
              select $1, $2::integer, $3::timestamptz, $4::timestamptz, count(*)::integer
              from public.multiplayer_season_ranking_rows_for_window($3::timestamptz, $4::timestamptz, $1)`,
            [phase.previousKey, previous.season_number, previous.season_start, previous.season_end])
            await sql.unsafe(`
              insert into public.multiplayer_season_ranking_snapshots (season_key, season_number, season_start, season_end, rank, user_id,
                display_name, is_member, total_points, titles, rooms_played, families_played, passport_complete,
                passport_miles, passport_level, passport_all_competitions)
              select $1, $2::integer, $3::timestamptz, $4::timestamptz, ranking.rank, ranking.user_id, ranking.display_name,
                ranking.is_member, ranking.total_points, ranking.titles, ranking.rooms_played, ranking.families_played,
                ranking.passport_complete, ranking.passport_miles, ranking.passport_level, ranking.passport_all_competitions
              from public.multiplayer_season_ranking_rows_for_window($3::timestamptz, $4::timestamptz, $1) ranking`,
            [phase.previousKey, previous.season_number, previous.season_start, previous.season_end])
            for (const caller of callers) {
              for (const [limit, offset] of pages.slice(0, 2)) {
                await same(sql, clock, `multiplayer_previous_season_ranking($1::integer, $2::uuid, $3::integer)`, [limit, caller, offset])
              }
            }
          } finally {
            await sql.unsafe(`delete from public.multiplayer_season_closures where season_key = $1 or season_number = $2::integer`,
              [phase.previousKey, previous.season_number])
            await sql.unsafe(`
              insert into public.multiplayer_season_closures
              select * from jsonb_populate_recordset(null::public.multiplayer_season_closures, $1::text::jsonb)`, [closures])
            await sql.unsafe(`
              insert into public.multiplayer_season_ranking_snapshots
              select * from jsonb_populate_recordset(null::public.multiplayer_season_ranking_snapshots, $1::text::jsonb)`, [snapshots])
          }

          // Arena: the board of the season and the status of a challenge, for every player.
          const keys = [...challengeKeys].filter((key) => {
            const day = Date.parse(`${key.slice(12)}T12:00:00Z`)
            return day >= Date.parse(`${phase.seasonKey}T00:00:00Z`) && day < Date.parse(clock)
          }).sort()
          assert(keys.length > 3, 'challenges of the season')
          const statusKeys = [keys[0], keys[Math.floor(keys.length / 2)], keys.at(-1)!, 'not-a-key']
          for (const caller of callers) {
            for (const [limit, offset] of pages) {
              await same(sql, clock, `multiplayer_daily_ranking($1, $2::integer, $3::uuid, $4::integer)`, [keys.at(-1), limit, caller, offset])
            }
          }
          await same(sql, clock, `multiplayer_daily_ranking($1, 20, null, 0)`, ['not-a-key'])
          for (const user of users) {
            for (const key of statusKeys) await same(sql, clock, `multiplayer_daily_status($1)`, [key], { as: user })
          }
          await same(sql, clock, `multiplayer_daily_status($1)`, [keys[0]])

          // Weekend League editions.
          for (const event of [...EVENTS.map((event) => event.id), 'no-such-event']) {
            await same(sql, clock, `weekend_league_ranking($1)`, [event])
          }

          // Competition, goals and assists, by period.
          for (const period of ['all', 'month', 'week', 'day']) {
            for (const caller of [null, users[7]]) {
              for (const [limit, offset] of [[100, 0], [5, 5]]) {
                await same(sql, clock, `multiplayer_goals_ranking($1, $2::integer, $3::uuid, $4::integer)`, [period, limit, caller, offset])
                await same(sql, clock, `multiplayer_assists_ranking($1, $2::integer, $3::uuid, $4::integer)`, [period, limit, caller, offset])
                for (const competition of [...COMPETITIONS, 'weekend', 'not-a-competition']) {
                  await same(sql, clock, `multiplayer_competition_ranking($1, $2, $3::integer, $4::uuid, $5::integer)`,
                    [competition, period, limit, caller, offset])
                }
              }
            }
          }

          // The Passport pages and the public profile of every player.
          for (const user of users) {
            const pagesOfUser = await same(sql, clock, `multiplayer_passport_status()`, [], { as: user })
            const families = pagesOfUser.map((page) => (page as { family: string }).family)
            // The pages of season 7 show from its start, the Copa Sudamericana and the league rooms included.
            assertEquals(families.includes('sudamericana') && families.includes('mls'), phase.seasonKey === '2026-11-30', user)
            await same(sql, clock, `_multiplayer_profile_row($1::uuid)`, [user], { as: user, cache: true })
          }
          await same(sql, clock, `multiplayer_passport_status()`)

          // Séries: before the draw, then with every série drawn and a player left out.
          const series = async () => {
            for (const [letter, caller] of [[null, null], ['A', users[0]], ['B', users[20]], ['C', null], ['D', users[1]], [null, users[29]], ['X', null]]) {
              await same(sql, clock, `multiplayer_series_table($1, 30, $2::uuid)`, [letter, caller], { scalar: true, cache: true })
              await same(sql, clock, `multiplayer_series_table($1, 2, $2::uuid)`, [letter, caller], { scalar: true, cache: true })
            }
          }
          await series()
          await sql.unsafe(`
            insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement, display_name)
            select $1, (v->>'user')::uuid, v->>'series', (v->>'seed')::integer, 'seeded', 'Seeded ' || (v->>'seed')
            from jsonb_array_elements($2::text::jsonb) v`,
          [phase.seasonKey, JSON.stringify(users.slice(0, 18).map((user, index) => ({ user, series: 'ABCD'[index % 4], seed: index + 1 })))])
          try {
            await series()
            for (const caller of callers) {
              await same(sql, clock, `multiplayer_season_ranking($1::integer, $2::uuid, $3::integer)`, [30, caller, 0], { cache: true })
            }
          } finally {
            await sql.unsafe(`delete from public.multiplayer_series_assignments where season_key = $1 and user_id = any($2::uuid[])`, [phase.seasonKey, users])
          }

          // The passport_master title of the club: the same answer for every player (each call rolls back).
          for (const user of users.slice(0, 4)) {
            await same(sql, clock, `club_update('club-' || substr($1, 1, 8), null, 'classic', '{"title": "passport_master"}'::jsonb, 'none', null)`,
              [user], { as: user, scalar: true, rollback: true })
            // A title every player may take: the club comes back, with its season from the standings.
            await same(sql, clock, `club_update('club-' || substr($1, 1, 8), null, 'classic', '{"title": "coach"}'::jsonb, 'none', null)`,
              [user], { as: user, scalar: true, rollback: true, cache: true })
          }
        })
      }

      await t.step('the new reads read only the standings', async () => {
        // A complete Passport in the standings of the current season gives the title, whatever the results say.
        const user = users[4]
        const clock = PHASES[1].clock
        const [original] = await sql.unsafe(`
          select passport_complete from public.multiplayer_season_standings where season_key = $1::date and user_id = $2::uuid`,
        [PHASES[1].seasonKey, user])
        assert(original)
        await sql.unsafe(`update public.multiplayer_season_standings set passport_complete = true where season_key = $1::date and user_id = $2::uuid`,
          [PHASES[1].seasonKey, user])
        try {
          const earned = await readIn(sql, clock, 'public',
            `club_update('club-' || substr($1, 1, 8), null, 'classic', '{"title": "passport_master"}'::jsonb, 'none', null)`, [user], { as: user, scalar: true, rollback: true })
          assert('rows' in (earned as object), JSON.stringify(earned))
          const refused = await readIn(sql, clock, 'mp_legacy',
            `club_update('club-' || substr($1, 1, 8), null, 'classic', '{"title": "passport_master"}'::jsonb, 'none', null)`, [user], { as: user, scalar: true, rollback: true })
          assertEquals(refused, { error: 'club-title-not-earned' })
        } finally {
          await sql.unsafe(`update public.multiplayer_season_standings set passport_complete = $3::boolean where season_key = $1::date and user_id = $2::uuid`,
            [PHASES[1].seasonKey, user, String(original.passport_complete)])
        }
        // A complete Passport in another season's standings (no closure snapshot yet) gives nothing,
        // as before: the title reads the closed seasons and the current one.
        await sql.unsafe(`update public.multiplayer_season_standings set passport_complete = true where season_key = $1::date and user_id = $2::uuid`,
          [PHASES[1].previousKey, user])
        try {
          const elsewhere = await same(sql, clock,
            `club_update('club-' || substr($1, 1, 8), null, 'classic', '{"title": "passport_master"}'::jsonb, 'none', null)`, [user],
            { as: user, scalar: true, rollback: true })
          assertEquals(elsewhere, [])
        } finally {
          await sql.unsafe(`update public.multiplayer_season_standings set passport_complete = false where season_key = $1::date and user_id = $2::uuid`,
            [PHASES[1].previousKey, user])
        }
        // Every read compared real rows, not two empty answers.
        for (const name of ['multiplayer_season_ranking', 'multiplayer_previous_season_ranking', 'multiplayer_daily_ranking',
          'multiplayer_daily_status', 'weekend_league_ranking', 'multiplayer_competition_ranking', 'multiplayer_goals_ranking',
          'multiplayer_assists_ranking', 'multiplayer_passport_status', 'multiplayer_series_table', '_multiplayer_profile_row', 'club_update']) {
          assert((comparedRows.get(name) ?? 0) > 0, `${name} compared no rows`)
        }
        const total = [...comparedRows.values()].reduce((sum, rows) => sum + rows, 0)
        assert(total > 5_000, `only ${total} rows compared`)
        console.log(`read switch: ${total} rows compared, ${JSON.stringify(Object.fromEntries(comparedRows))}`)
      })

      await t.step('the read switch gate refuses the migration until a clean compare is recorded', async () => {
        type GateTx = { unsafe(query: string, params?: unknown[]): PromiseLike<unknown> & { simple(): Promise<unknown> } }
        const outcome = (error: unknown) => {
          const pg = error as { message?: string; detail?: string }
          return `${pg.message ?? String(error)}${pg.detail ? `: ${pg.detail}` : ''}`
        }
        const check = (tx: GateTx | SqlClient, now?: string) =>
          Promise.resolve((tx as GateTx).unsafe(`select public.multiplayer_standings_read_gate_check(coalesce($1::text::timestamptz, now()))`, [now ?? null]))
            .then(() => 'open', outcome)
        const rollback = new Error('mp-gate-test-rollback')
        /** Runs fn in a transaction that always rolls back, and returns what fn returned. */
        const inRollback = async (fn: (tx: GateTx) => Promise<string>): Promise<string> => {
          let result = 'unset'
          try {
            await sql.begin(async (tx: unknown) => {
              result = await fn(tx as GateTx)
              throw rollback
            })
          } catch (error) {
            if (error !== rollback) return outcome(error)
          }
          return result
        }
        const migration = await Deno.readTextFile(READ_SWITCH)
        const applyMigration = (tx: GateTx) => Promise.resolve(tx.unsafe(migration).simple()).then(() => 'applied', outcome)

        await sql.unsafe(`delete from public.multiplayer_standings_read_gate`)
        // Results and no release: the check, and the whole migration, refuse.
        assertMatch(await check(sql), /^mp-read-switch-gated: No clean standings compare/)
        assertMatch(await inRollback(applyMigration), /^mp-read-switch-gated: No clean standings compare/)

        // A clean compare (against the old bodies) records the release, and the migration applies again.
        const summary = await runCompare(sql, { log: silent, legacy: 'mp_legacy' })
        assertEquals(summary.differing, 0)
        const release = await recordRelease(sql, summary, { legacySchema: 'mp_legacy' })
        try {
          assertEquals(await check(sql), 'open')
          assertEquals(await inRollback(applyMigration), 'applied')

          // A release older than 24 hours, or for another formula, does not count.
          assertMatch(await check(sql, new Date(Date.now() + 25 * HOUR).toISOString()), /^mp-read-switch-gated: No clean standings compare/)
          assertMatch(await inRollback(async (tx) => {
            await tx.unsafe(`update public.multiplayer_standings_read_gate set formula_version = 2 where id = $1::bigint`, [release])
            return await check(tx)
          }), /^mp-read-switch-gated: No clean standings compare/)

          // The writer is off: a legacy result 20 minutes old, not frozen and without a settlement row.
          const legacyResult = async (tx: GateTx, minutes: number, frozen: boolean) => {
            const roomId = await insertLegacyResults(tx as unknown as SqlTx, [users[6]], 'euro', new Date(Date.now() - minutes * 60_000).toISOString(), {
              humanCount: 2,
            })
            if (frozen) await tx.unsafe(`update public.multiplayer_results set formula_version = 1 where room_id = $1::uuid`, [roomId])
          }
          assertMatch(await inRollback(async (tx) => {
            await legacyResult(tx, 20, false)
            return await check(tx)
          }), /^mp-read-switch-gated: 1 results older than 10 minutes have no frozen score/)
          assertMatch(await inRollback(async (tx) => {
            await legacyResult(tx, 20, true)
            return await check(tx)
          }), /^mp-read-switch-gated: 1 results from the last hour have no settlement row/)
          // Younger than 10 minutes, the sweeper still has time: the gate stays open.
          assertEquals(await inRollback(async (tx) => {
            await legacyResult(tx, 3, false)
            return await check(tx)
          }), 'open')

          // A compare with unexplained differences after the release closes the gate, until a later
          // clean compare; one before the release does not count.
          // `at` null: now() of the transaction, after the release (recorded before it began).
          const mismatch = (tx: GateTx, at: string | null) => tx.unsafe(`
            insert into public.multiplayer_standings_compare_mismatches
              (checked_at, windows, window_names, differing, differing_users, differing_user_ids, formula_version, legacy_schema)
            select coalesce($1::text::timestamptz, now()), 1, array['season:test'], 1, 1, array[$2::uuid], gate.formula_version, 'mp_legacy'
            from public.multiplayer_standings_read_gate gate where gate.id = $3::bigint`, [at, users[6], release])
          const [{ released_at: releasedAt }] = await sql.unsafe(`
            select checked_at::text as released_at from public.multiplayer_standings_read_gate where id = $1::bigint`, [release])
          const afterRelease = new Date(Date.parse(String(releasedAt)) + 60_000).toISOString()
          assertMatch(await inRollback(async (tx) => {
            await mismatch(tx, afterRelease)
            return await check(tx, new Date(Date.parse(String(releasedAt)) + 2 * 60_000).toISOString())
          }), /^mp-read-switch-gated: A standings compare recorded unexplained differences after the last clean one/)
          assertMatch(await inRollback(async (tx) => {
            await mismatch(tx, null)
            return await applyMigration(tx)
          }), /^mp-read-switch-gated: A standings compare recorded unexplained differences after the last clean one/)
          assertEquals(await inRollback(async (tx) => {
            await mismatch(tx, new Date(Date.parse(String(releasedAt)) - 60_000).toISOString())
            return await check(tx)
          }), 'open')
          // A mismatch recorded after p_now (a check run for an earlier instant) does not count either.
          assertEquals(await inRollback(async (tx) => {
            await mismatch(tx, new Date(Date.parse(String(releasedAt)) + 10 * 60_000).toISOString())
            return await check(tx, new Date(Date.parse(String(releasedAt)) + 60_000).toISOString())
          }), 'open')
          // A clean compare after the mismatch opens it again.
          assertEquals(await inRollback(async (tx) => {
            await mismatch(tx, afterRelease)
            await tx.unsafe(`
              insert into public.multiplayer_standings_read_gate
                (checked_at, windows, window_names, differing, explained_users, note, formula_version, legacy_schema, explained_user_ids)
              select $1::text::timestamptz, windows, window_names, differing, explained_users, note, formula_version, legacy_schema,
                explained_user_ids
              from public.multiplayer_standings_read_gate where id = $2::bigint`,
            [new Date(Date.parse(String(releasedAt)) + 2 * 60_000).toISOString(), release])
            return await check(tx, new Date(Date.parse(String(releasedAt)) + 3 * 60_000).toISOString())
          }), 'open')

          // A settled room whose standings have waited more than 10 minutes closes the gate; a
          // younger one is the writer between its two transactions.
          const pendingStandings = async (tx: GateTx, minutes: number) => {
            await tx.unsafe(`
              update public.multiplayer_room_settlements
              set standings_applied_at = null, results_written_at = now() - make_interval(mins => $2::integer)
              where room_id = (select room_id from public.multiplayer_room_settlements where room_id = any($1::uuid[]) limit 1)`,
            [createdRooms, minutes])
          }
          assertMatch(await inRollback(async (tx) => {
            await pendingStandings(tx, 20)
            return await check(tx)
          }), /^mp-read-switch-gated: 1 settled rooms have had no standings applied for more than 10 minutes/)
          assertEquals(await inRollback(async (tx) => {
            await pendingStandings(tx, 3)
            return await check(tx)
          }), 'open')

          // A Weekend edition still to be paid whose standings miss results closes the gate, whatever
          // the age of the room: here a room of 4 players written the legacy way (no settlement row)
          // and already deleted by the prune (no room row), frozen by the backfill.
          const query = await settlePendingQuery()
          const gapEdition = async (tx: GateTx, options: {
            endedMinutesAgo: number; resultMinutesAgo: number; settled?: boolean; enabled?: boolean; counted?: number
          }) => {
            const id = `test-read-switch-gate-${crypto.randomUUID().slice(0, 8)}`
            const ends = Date.now() - options.endedMinutesAgo * 60_000
            await tx.unsafe(`
              insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, points_multiplier,
                multiplier_starts_at, enabled, settled_at)
              values ($1, $2::text::timestamptz, $3::text::timestamptz, $2::text::timestamptz, 1.00, $2::text::timestamptz, $4,
                case when $5 then now() end)`,
            [id, new Date(ends - 3 * DAY).toISOString(), new Date(ends).toISOString(), options.enabled ?? true, options.settled ?? false])
            const seats = users.slice(0, 4)
            const roomId = await insertLegacyResults(tx as unknown as SqlTx, seats, 'weekend',
              new Date(Date.now() - options.resultMinutesAgo * 60_000).toISOString(), { humanCount: 4, weekendEventId: id })
            await tx.unsafe(`update public.multiplayer_results set formula_version = 1 where room_id = $1::uuid`, [roomId])
            if (options.counted != null) {
              await tx.unsafe(`
                insert into public.weekend_league_standings (event_id, user_id, points, titles, rooms, first_result, display_name,
                  formula_version, results_counted)
                select $1, seat, 10, 0, 1, now(), 'Gate', 1, $3::integer from unnest($2::uuid[]) seat`, [id, seats, options.counted])
            }
            return { id, roomId }
          }
          const gapRefusal = /^mp-read-switch-gated: 4 players of 1 Weekend editions still to be paid have results that weekend_league_standings does not count/
          // Ended a day ago, results of 25 hours ago: out of the sweeper's reach, and the gate refuses.
          assertMatch(await inRollback(async (tx) => {
            const { id, roomId } = await gapEdition(tx, { endedMinutesAgo: 24 * 60, resultMinutesAgo: 25 * 60 })
            // The operator's query lists the same edition, with the room to recover.
            const pending = await settlePending(tx as unknown as Tx, query, id)
            assertEquals(pending.gaps, { players: 4, results: 4 })
            assertEquals(pending.listed, {
              event_id: id, closed: true, rooms_in_play: 0, players_ranked: 4, players_missing: 4, results_missing: 4,
              rooms_pending_standings: 0, rooms_awaiting_sweeper: 0, rooms_out_of_reach: 1, players_without_room: 0,
              rooms_to_apply: [roomId], status: 'needs recovery', alert: true,
            })
            return await check(tx)
          }), gapRefusal)
          assertMatch(await inRollback(async (tx) => {
            await gapEdition(tx, { endedMinutesAgo: 24 * 60, resultMinutesAgo: 25 * 60 })
            return await applyMigration(tx)
          }), gapRefusal)
          // Standings that count every result: the gate opens. One result short: it stays closed.
          assertEquals(await inRollback(async (tx) => {
            await gapEdition(tx, { endedMinutesAgo: 24 * 60, resultMinutesAgo: 25 * 60, counted: 1 })
            return await check(tx)
          }), 'open')
          assertMatch(await inRollback(async (tx) => {
            await gapEdition(tx, { endedMinutesAgo: 24 * 60, resultMinutesAgo: 25 * 60, counted: 0 })
            return await check(tx)
          }), gapRefusal)
          // An edition already paid, or one the cron never pays (disabled), does not hold the switch.
          assertEquals(await inRollback(async (tx) => {
            const { id } = await gapEdition(tx, { endedMinutesAgo: 24 * 60, resultMinutesAgo: 25 * 60, settled: true })
            assertEquals((await settlePending(tx as unknown as Tx, query, id)).listed, null)
            return await check(tx)
          }), 'open')
          assertEquals(await inRollback(async (tx) => {
            await gapEdition(tx, { endedMinutesAgo: 24 * 60, resultMinutesAgo: 25 * 60, enabled: false })
            return await check(tx)
          }), 'open')
          // The edition in progress at the push: a result of 2 hours ago missing from the standings
          // refuses; one of 3 minutes ago is the writer at work.
          assertMatch(await inRollback(async (tx) => {
            await gapEdition(tx, { endedMinutesAgo: -DAY / 60_000, resultMinutesAgo: 120 })
            return await check(tx)
          }), gapRefusal)
          assertEquals(await inRollback(async (tx) => {
            await gapEdition(tx, { endedMinutesAgo: -DAY / 60_000, resultMinutesAgo: 3 })
            return await check(tx)
          }), 'open')
        } finally {
          await sql.unsafe(`delete from public.multiplayer_standings_read_gate where id = $1::bigint`, [release])
        }
      })

      await t.step('the Weekend champion waits until the standings count every result of the edition, pruned rooms included', async () => {
        // An edition that ended an hour ago. It stays disabled between the calls below, so the
        // Weekend cron (maintain_weekend_league, every minute) cannot settle it on its own:
        // settle_weekend_league returns false for a disabled edition.
        const ends = REAL_NOW - HOUR
        const starts = ends - 2 * DAY
        await sql.unsafe(`
          insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, points_multiplier, multiplier_starts_at, enabled)
          values ($1, $2::text::timestamptz, $3::text::timestamptz, $2::text::timestamptz, 1.00, $2::text::timestamptz, false)`,
        [SETTLE_EVENT, new Date(starts).toISOString(), new Date(ends).toISOString()])
        const [early, champion, third, fourth, late, outside] = await createUsers(sql, 6)
        // R1, settled by the writer: the early leader wins it.
        const first = await weekendRoom(sql, SETTLE_EVENT, [early, champion, third, fourth], starts + HOUR, true)
        // R2: transaction 1 only (a transaction 2 that failed): results and a settlement row, no standings.
        const second = await weekendRoom(sql, SETTLE_EVENT, [champion, early, third, fourth], starts + 3 * HOUR, false)
        // R3: written the legacy way (transaction 1 failed and the room function wrote the results
        // itself), so no settlement row. Its tournament ended 20 minutes ago.
        const legacyRoom = crypto.randomUUID()
        await sql.unsafe(`
          insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed,
            engine_version, settings, live_state, started_at, updated_at)
          values ($1::uuid, $2, 'public', 'weekend', 'brasileirao', 'copadobrasil', 16, 'finished', 1, 7,
            jsonb_build_object('weekendEventId', $3::text), '{"tournamentComplete": true}'::jsonb, $4::text::timestamptz,
            now() - interval '20 minutes')`,
        [legacyRoom, legacyRoom.slice(0, 6).toUpperCase(), SETTLE_EVENT, new Date(ends - 3 * HOUR).toISOString()])
        createdRooms.push(legacyRoom)
        await insertLegacyResults(sql, [champion, late, early, third], 'weekend', new Date(ends - 2 * HOUR).toISOString(),
          { roomId: legacyRoom, humanCount: 4, weekendEventId: SETTLE_EVENT })
        // Results the edition does not rank hold nothing: a room of 2 humans, and one that started
        // before the edition (out of its window; the writer still counts it in results_counted),
        // whose second player has no other result. Both written the legacy way and long gone.
        const smallRoom = await insertLegacyResults(sql, [late, early], 'weekend', new Date(ends - 4 * HOUR).toISOString(),
          { humanCount: 2, weekendEventId: SETTLE_EVENT })
        const outsideRoom = await insertLegacyResults(sql, [fourth, outside], 'weekend', new Date(starts - HOUR).toISOString(),
          { humanCount: 4, weekendEventId: SETTLE_EVENT })

        const ranking = (schema: string) => weekendRanking(sql, schema, SETTLE_EVENT)
        const leader = async (schema = 'public') => (await ranking(schema))[0]?.user_id
        const settle = async (before?: (tx: Tx) => Promise<unknown>) => {
          let settled: unknown = null
          try {
            await sql.begin(async (tx: Tx) => {
              await before?.(tx)
              await tx.unsafe(`update public.weekend_league_events set enabled = true where id = $1`, [SETTLE_EVENT])
              const [row] = await tx.unsafe(`select public.settle_weekend_league($1) as settled`, [SETTLE_EVENT])
              settled = row.settled
              await tx.unsafe(`update public.weekend_league_events set enabled = false where id = $1 and settled_at is null`, [SETTLE_EVENT])
              // A case with its own fixture rolls it back.
              if (before) throw ROLLBACK
            })
          } catch (error) {
            if (error !== ROLLBACK) throw error
          }
          return settled
        }
        const paid = () => weekendPaid(sql, SETTLE_EVENT)
        const nothingPaid = { rewards: [], medals: [], settled: false }
        const roomsLeft = async () => (await sql.unsafe(`
          select id::text as id from public.multiplayer_rooms where id = any($1::uuid[])`, [[first, second, legacyRoom]]))
          .map((row) => row.id).sort()
        const prune = () => sql.unsafe(`select public.prune_multiplayer_rooms(now())`)
        // The operator's query, with the edition enabled (it lists only editions the cron pays).
        const query = await settlePendingQuery()
        const pending = async () => {
          const box: { answer?: Awaited<ReturnType<typeof settlePending>> } = {}
          try {
            await sql.begin(async (tx: Tx) => {
              await tx.unsafe(`update public.weekend_league_events set enabled = true where id = $1`, [SETTLE_EVENT])
              box.answer = await settlePending(tx, query, SETTLE_EVENT)
              throw ROLLBACK
            })
          } catch (error) {
            if (error !== ROLLBACK) throw error
          }
          return box.answer!
        }

        // The results say the champion leads; the standings, which hold only R1, say the early leader.
        assertEquals(await leader('mp_legacy'), champion)
        assertEquals(await leader(), early)
        assertEquals(await settle(), false, 'two rooms out of the standings')
        assertEquals(await paid(), nothingPaid)

        // The real prune: R1 and R2 have a settlement row and go 5 minutes after their end; R3, whose
        // results have no settlement row, stays until 30 minutes.
        await prune()
        assertEquals(await roomsLeft(), [legacyRoom])
        assertEquals(await settle(), false, 'R2 is gone with its standings pending')
        assertEquals(await paid(), nothingPaid)
        await sql.unsafe(`update public.multiplayer_rooms set updated_at = now() - interval '40 minutes' where id = $1::uuid`, [legacyRoom])
        await prune()
        assertEquals(await roomsLeft(), [])
        // No room of the edition is left. A wait on the rooms (6141e3c5) would pay the early leader
        // here; the wait on the results does not.
        assertEquals(await leader(), early)
        assertEquals(await settle(), false, 'every room pruned, two of them out of the standings')
        assertEquals(await paid(), nothingPaid)
        assertEquals(await pending(), {
          listed: {
            event_id: SETTLE_EVENT, closed: true, rooms_in_play: 0, players_ranked: 5, players_missing: 5, results_missing: 9,
            rooms_pending_standings: 1, rooms_awaiting_sweeper: 0, rooms_out_of_reach: 2, players_without_room: 0,
            rooms_to_apply: [outsideRoom, second, legacyRoom], status: 'needs recovery', alert: true,
          },
          gaps: { players: 5, results: 9 },
        })

        // The sweeper retries R2 (its settlement row waits for standings). That counts R3 and the room
        // out of the window too for the four players of R2, who also played them; the fifth player of
        // R3 is still missing.
        assert((await pendingStandingsRooms(sql, 1000, 0)).includes(second), 'the sweeper sees R2')
        await applyRoomStandings(sql, second, { log: silent })
        assertEquals(await leader(), champion)
        assertEquals(await settle(), false, 'one player of R3 out of the standings')
        assertEquals(await paid(), nothingPaid)
        assertEquals(await pending(), {
          listed: {
            event_id: SETTLE_EVENT, closed: true, rooms_in_play: 0, players_ranked: 5, players_missing: 1, results_missing: 1,
            rooms_pending_standings: 0, rooms_awaiting_sweeper: 0, rooms_out_of_reach: 1, players_without_room: 0,
            rooms_to_apply: [legacyRoom], status: 'needs recovery', alert: true,
          },
          gaps: { players: 1, results: 1 },
        })

        // The recovery of R3, from the list of the query: the dry run writes nothing.
        const rooms = parseRoomIds(`${legacyRoom.toUpperCase()}, ${legacyRoom}`)
        assertEquals(rooms, [legacyRoom])
        const lines: string[] = []
        const dryRun = await recoverRooms(sql, rooms, { log: (line) => lines.push(line) })
        assertEquals(dryRun.map(({ keys, ...room }) => ({ ...room, weekend: keys.includes(`weekend:${SETTLE_EVENT}`) })), [
          { roomId: legacyRoom, results: 4, settlement: 'none', applied: false, weekend: true },
        ])
        assert(lines.every((line) => ![early, champion, third, fourth, late].some((user) => line.includes(user))), 'no player in the output')
        assertEquals((await pending()).gaps, { players: 1, results: 1 })
        assertEquals(await settle(), false)
        // --apply: every player of the edition is in the standings, which now rank the edition as
        // its results do.
        assertEquals((await recoverRooms(sql, rooms, { apply: true, log: silent })).map((room) => room.applied), [true])
        assertEquals(await pending(), {
          listed: {
            event_id: SETTLE_EVENT, closed: true, rooms_in_play: 0, players_ranked: 5, players_missing: 0, results_missing: 0,
            rooms_pending_standings: 0, rooms_awaiting_sweeper: 0, rooms_out_of_reach: 0, players_without_room: 0,
            rooms_to_apply: null, status: 'ready to pay', alert: false,
          },
          gaps: { players: 0, results: 0 },
        })
        assertEquals(await ranking('public'), await ranking('mp_legacy'))
        assertEquals((await ranking('public')).length, 5)

        // A room of the edition still being played, or finished with no results yet, holds the prize too.
        for (const status of ['live', 'finished']) {
          assertEquals(await settle(async (tx) => {
            const roomId = crypto.randomUUID()
            await tx.unsafe(`
              insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed,
                engine_version, settings, started_at, updated_at)
              values ($1::uuid, $2, 'public', 'weekend', 'brasileirao', 'copadobrasil', 16, $3, 1, 7,
                jsonb_build_object('weekendEventId', $4::text), $5::text::timestamptz, now())`,
            [roomId, roomId.slice(0, 6).toUpperCase(), status, SETTLE_EVENT, new Date(ends - HOUR).toISOString()])
          }), false, `a ${status} room without results`)
          assertEquals(await paid(), nothingPaid)
        }

        // Every result in the standings: the champion of the whole edition is paid, once.
        assertEquals(await settle(), true)
        const championPaid = { rewards: [{ user_id: champion, reward: 'member_month' }], medals: [champion], settled: true }
        assertEquals(await paid(), championPaid)
        assertEquals(await settle(), false, 'the settlement is idempotent')
        await recoverRooms(sql, rooms, { apply: true, log: silent })
        assertEquals(await settle(), false, 'a second recovery pays nothing either')
        assertEquals(await paid(), championPaid)
        // A paid edition leaves the operator's list.
        assertEquals((await pending()).listed, null)
        // The other boards (day, competition, season) count the two rooms the edition does not rank:
        // the same recovery puts them in, and pays nothing.
        await recoverRooms(sql, [smallRoom, outsideRoom], { apply: true, log: silent })
        assertEquals(await paid(), championPaid)
      })

      await t.step('the sweeper applies on its own the rooms that hold the Weekend prize, pruned rooms included', async () => {
        const ends = REAL_NOW - HOUR
        const starts = ends - 2 * DAY
        const edition = (id: string, enabled: boolean, settledAt: string | null) => sql.unsafe(`
          insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, points_multiplier, multiplier_starts_at,
            enabled, settled_at)
          values ($1, $2::text::timestamptz, $3::text::timestamptz, $2::text::timestamptz, 1.00, $2::text::timestamptz, $4, $5::text::timestamptz)`,
        [id, new Date(starts).toISOString(), new Date(ends).toISOString(), enabled, settledAt])
        // The edition to be paid stays disabled while its rooms are written, so the Weekend cron
        // (maintain_weekend_league, every minute) cannot pay it on half a fixture.
        await edition(SWEEP_EVENT, false, null)
        const [early, champion, third, fourth, late] = await createUsers(sql, 5)
        const others = await createUsers(sql, 4)
        // R1, settled by the writer: the early leader wins it.
        const first = await weekendRoom(sql, SWEEP_EVENT, [early, champion, third, fourth], starts + HOUR, true)
        // Room A: written the legacy way (transaction 1 failed and the room function wrote the
        // results itself), so no settlement row. Its tournament ended 20 minutes ago and the sweeper
        // could not settle it. The champion of the edition wins it.
        const legacyA = crypto.randomUUID()
        await sql.unsafe(`
          insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed,
            engine_version, settings, live_state, started_at, updated_at)
          values ($1::uuid, $2, 'public', 'weekend', 'brasileirao', 'copadobrasil', 16, 'finished', 1, 7,
            jsonb_build_object('weekendEventId', $3::text), '{"tournamentComplete": true}'::jsonb, $4::text::timestamptz,
            now() - interval '20 minutes')`,
        [legacyA, legacyA.slice(0, 6).toUpperCase(), SWEEP_EVENT, new Date(ends - 3 * HOUR).toISOString()])
        createdRooms.push(legacyA)
        await insertLegacyResults(sql, [champion, late, early, third], 'weekend', new Date(ends - 2 * HOUR).toISOString(),
          { roomId: legacyA, humanCount: 4, weekendEventId: SWEEP_EVENT })
        // Room B: another legacy write, of four other players, an hour later; its room is long gone.
        const legacyB = await insertLegacyResults(sql, others, 'weekend', new Date(ends - HOUR).toISOString(),
          { humanCount: 4, weekendEventId: SWEEP_EVENT })
        // An edition already paid and a disabled one, each with the same kind of legacy room out of
        // its standings: the sweeper must leave both alone.
        const paidAt = new Date(REAL_NOW - 30 * 60_000).toISOString()
        await edition(SWEEP_PAID_EVENT, true, paidAt)
        await edition(SWEEP_OFF_EVENT, false, null)
        const paidPlayers = await createUsers(sql, 4)
        const offPlayers = await createUsers(sql, 4)
        const paidRoom = await insertLegacyResults(sql, paidPlayers, 'weekend', new Date(ends - 2 * HOUR).toISOString(),
          { humanCount: 4, weekendEventId: SWEEP_PAID_EVENT })
        const offRoom = await insertLegacyResults(sql, offPlayers, 'weekend', new Date(ends - 2 * HOUR).toISOString(),
          { humanCount: 4, weekendEventId: SWEEP_OFF_EVENT })
        const everyPlayer = [early, champion, third, fourth, late, ...others, ...paidPlayers, ...offPlayers]

        const leader = async (schema = 'public') => (await weekendRanking(sql, schema, SWEEP_EVENT))[0]?.user_id
        const paid = () => weekendPaid(sql, SWEEP_EVENT)
        const nothingPaid = { rewards: [], medals: [], settled: false }
        // What the Weekend cron calls every minute. It runs here too, on its own clock: every false
        // below is also what the cron answered meanwhile, or the edition would show as paid.
        const settle = async () => (await sql.unsafe(`select public.settle_weekend_league($1) as settled`, [SWEEP_EVENT]))[0].settled
        const gapPlayers = async (eventId: string) => Number((await sql.unsafe(`
          select count(*)::integer as players from public.weekend_league_standings_gaps($1)`, [eventId]))[0].players)
        // Everything the sweeper could write for the two editions it must not read.
        const untouched = async () => ({
          standings: Number((await sql.unsafe(`
            select count(*)::integer as rows from public.weekend_league_standings where event_id = any($1::text[])`,
          [[SWEEP_PAID_EVENT, SWEEP_OFF_EVENT]]))[0].rows),
          seasons: Number((await sql.unsafe(`
            select count(*)::integer as rows from public.multiplayer_season_standings where user_id = any($1::uuid[])`,
          [[...paidPlayers, ...offPlayers]]))[0].rows),
          frozen: Number((await sql.unsafe(`
            select count(*)::integer as rows from public.multiplayer_results
            where room_id = any($1::uuid[]) and formula_version is not null`, [[paidRoom, offRoom]]))[0].rows),
          rewards: Number((await sql.unsafe(`
            select count(*)::integer as rows from public.weekend_league_rewards where event_id = any($1::text[])`,
          [[SWEEP_PAID_EVENT, SWEEP_OFF_EVENT]]))[0].rows),
          events: (await sql.unsafe(`
            select id, enabled, settled_at::text as settled_at from public.weekend_league_events
            where id = any($1::text[]) order by id`, [[SWEEP_PAID_EVENT, SWEEP_OFF_EVENT]])).map((row) => ({ ...row })),
          gaps: [await gapPlayers(SWEEP_PAID_EVENT), await gapPlayers(SWEEP_OFF_EVENT)],
        })
        const before = await untouched()
        assertEquals({ ...before, events: before.events.length }, { standings: 0, seasons: 0, frozen: 0, rewards: 0, events: 2, gaps: [4, 4] })

        // From here on the edition is a real one to be paid. The results say the champion leads;
        // the standings, which hold only R1, say the early leader.
        await sql.unsafe(`update public.weekend_league_events set enabled = true where id = $1`, [SWEEP_EVENT])
        assertEquals(await leader('mp_legacy'), champion)
        assertEquals(await leader(), early)
        assertEquals(await settle(), false, 'two legacy rooms out of the standings')
        assertEquals(await paid(), nothingPaid)

        // The real prune: R1 goes 5 minutes after its settlement row, room A 30 minutes after its results.
        await sql.unsafe(`select public.prune_multiplayer_rooms(now())`)
        await sql.unsafe(`update public.multiplayer_rooms set updated_at = now() - interval '40 minutes' where id = $1::uuid`, [legacyA])
        await sql.unsafe(`select public.prune_multiplayer_rooms(now())`)
        assertEquals((await sql.unsafe(`select id from public.multiplayer_rooms where id = any($1::uuid[])`, [[first, legacyA, legacyB]])).length, 0)
        assertEquals(await settle(), false, 'no room of the edition is left, and two are out of the standings')
        assertEquals(await paid(), nothingPaid)

        // A room this young is left to the steps before. An empty batch does not move the cursor.
        assertEquals(await weekendGapRooms(sql, 1, 4 * HOUR / 1000), [])
        const { oldestMinutes, ...waiting } = await weekendGapsLeft(sql)
        assertEquals(waiting, { editions: 1, players: 8, results: 8, eventIds: [SWEEP_EVENT] })
        assert((oldestMinutes ?? 0) >= 180, 'the age of the oldest gap: room A, three hours ago')

        // One sweep with a limit of one room: room A is applied, room B waits for the next run. The
        // standings are still partial, so nothing is paid, and the sweep says what is left.
        const lines: Array<{ event: string; detail: Record<string, unknown> }> = []
        const everyLine: typeof lines = []
        const log = (event: string, detail: Record<string, unknown>) => {
          lines.push({ event, detail })
          everyLine.push({ event, detail })
        }
        const left = () => lines.filter((line) => line.event === 'mp-settlement-weekend-gaps-left').map((line) => line.detail)
        const one = await sweepSettlements(sql, 1, log, 'on')
        assertEquals([one.weekendRoomsApplied, one.weekendRoomsFailed, one.weekendGapPlayers], [1, 0, 4])
        assert((one.weekendGapOldestMinutes ?? 0) >= 120, 'the age of the gap that is left: room B, two hours ago')
        const reports: Array<Record<string, unknown>> = left()
        assertEquals(reports, [{ editions: 1, players: 4, results: 4, oldest_minutes: one.weekendGapOldestMinutes, event_ids: [SWEEP_EVENT] }])
        assertEquals(await leader(), champion)
        assertEquals(await settle(), false, 'the four players of room B are out of the standings')
        assertEquals(await paid(), nothingPaid)

        // The next sweep applies room B: no gap is left and the signal is gone.
        lines.length = 0
        const two = await sweepSettlements(sql, 1, log, 'on')
        assertEquals([two.weekendRoomsApplied, two.weekendRoomsFailed, two.weekendGapPlayers, two.weekendGapOldestMinutes], [1, 0, 0, null])
        assertEquals(left(), [])
        assertEquals(await weekendGapRooms(sql, 1, 0), [])
        assertEquals(await gapPlayers(SWEEP_EVENT), 0)
        assertEquals(await weekendRanking(sql, 'public', SWEEP_EVENT), await weekendRanking(sql, 'mp_legacy', SWEEP_EVENT))
        assertEquals((await weekendRanking(sql, 'public', SWEEP_EVENT)).length, 9)

        // Nobody ran a recovery. The cron pays the champion of the whole edition within a minute;
        // this call is the same one, and whichever comes first pays, once.
        await settle()
        const championPaid = { rewards: [{ user_id: champion, reward: 'member_month' }], medals: [champion], settled: true }
        assertEquals(await paid(), championPaid)

        // Running it all again changes nothing.
        lines.length = 0
        const again = await sweepSettlements(sql, 50, log, 'on')
        assertEquals([again.weekendRoomsApplied, again.weekendRoomsFailed, again.weekendGapPlayers], [0, 0, 0])
        assertEquals(await settle(), false, 'the settlement is idempotent')
        assertEquals(await paid(), championPaid)

        // The paid and the disabled edition are as they were: no standings, no frozen score, no
        // reward, the same settled_at, and their gaps still there.
        assertEquals(await untouched(), before)
        // No player in anything the sweeper logged.
        const logged = JSON.stringify(everyLine)
        assert(everyPlayer.every((user) => !logged.includes(user)), 'no player in the log')
        // The boards compared below read every result: those two rooms are applied by hand, which
        // is what the recovery script is still for. It pays nothing.
        await recoverRooms(sql, [paidRoom, offRoom], { apply: true, log: silent })
        assertEquals((await untouched()).rewards, 0)
        assertEquals(await paid(), championPaid)

        // A sweeper deployed on a database without 0244 (no gaps function): the Weekend step does
        // nothing and logs nothing, and the steps before it run as they did.
        const noGaps: string[] = []
        const box: { answer?: Awaited<ReturnType<typeof sweepSettlements>> } = {}
        try {
          await sql.begin(async (raw: Tx) => {
            // The transaction as a client: its begin is a savepoint.
            const tx = raw as unknown as SqlTx & { savepoint(fn: (inner: SqlTx) => Promise<unknown>): PromiseLike<unknown> }
            await tx.unsafe(`alter function public.weekend_league_standings_gaps(text) rename to weekend_league_standings_gaps_hidden`)
            const client = { unsafe: tx.unsafe.bind(tx), begin: tx.savepoint.bind(tx) }
            box.answer = await sweepSettlements(client as unknown as SqlClient, 50, (event) => noGaps.push(event), 'on')
            throw ROLLBACK
          })
        } catch (error) {
          if (error !== ROLLBACK) throw error
        }
        const noGapsAnswer = box.answer!
        assertEquals([noGapsAnswer.weekendRoomsApplied, noGapsAnswer.weekendRoomsFailed, noGapsAnswer.weekendGapPlayers], [0, 0, null])
        assertEquals(noGaps.filter((event) => event.includes('weekend')), [])
        assertEquals(Number((await sql.unsafe(`
          select count(*)::integer as n from pg_proc where proname = 'weekend_league_standings_gaps'`))[0].n), 1)
      })

      await t.step('a persistent Weekend error or no-op cannot starve another edition at sub-millisecond timestamps', async () => {
        const [acl] = await sql.unsafe(`
          select relrowsecurity as rls,
            has_table_privilege('anon', oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as anon_access,
            has_table_privilege('authenticated', oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as authenticated_access,
            has_table_privilege('service_role', oid, 'SELECT') and has_table_privilege('service_role', oid, 'UPDATE') as service_access,
            has_table_privilege('service_role', oid, 'INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER') as service_extra
          from pg_class where oid = 'public.multiplayer_weekend_recovery_cursor'::regclass`)
        assertEquals({ ...acl }, { rls: true, anon_access: false, authenticated_access: false, service_access: true, service_extra: false })
        for (const [i, { name, events: [eventA, eventB, disabled], limit, fail, tiedWithB }] of FAIR_SWEEPS.entries()) {
          const at = Math.floor(REAL_NOW / 1000) * 1000 - (100 - 10 * i) * 60_000
          const timeA = new Date(at).toISOString().replace('.000Z', '.000464Z')
          const timeB = tiedWithB ? timeA : timeA.replace('.000464Z', '.000465Z')
          const ends = REAL_NOW - (1 + i) * 60_000
          const starts = new Date(at - DAY).toISOString()
          await sql.unsafe(`
            insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, points_multiplier, multiplier_starts_at, enabled)
            select id, $2::timestamptz, $3::timestamptz, $2::timestamptz, 1, $2::timestamptz, false
            from unnest($1::text[]) id`, [[eventA, eventB, disabled], starts, new Date(ends).toISOString()])
          const playersA = await createUsers(sql, 4)
          const playersB = await createUsers(sql, 4)
          const [shared] = playersB
          const offPlayers = await createUsers(sql, 3)
          // The full batch reproduces an edition with a partial board, not just an empty one.
          if (limit === 20) {
            await weekendRoom(sql, eventA, playersA, at - 2 * HOUR, true)
            assertEquals((await weekendRanking(sql, 'public', eventA)).length, 4)
          }
          const blocked: string[] = []
          for (let j = 0; j < limit; j++) {
            const roomId = `8${crypto.randomUUID().slice(1)}`
            blocked.push(await insertLegacyResults(sql, playersA, 'weekend', timeA, { roomId, humanCount: 4, weekendEventId: eventA }))
          }
          blocked.sort()
          // B sorts before A by UUID if its timestamp is later, and after A if the times tie.
          const b = await insertLegacyResults(sql, playersB, 'weekend', timeB, {
            roomId: `${tiedWithB ? 'f' : '0'}${crypto.randomUUID().slice(1)}`, humanCount: 4, weekendEventId: eventB,
          })
          const off = await insertLegacyResults(sql, [shared, ...offPlayers], 'weekend', timeB, { humanCount: 4, weekendEventId: disabled })
          await sql.unsafe(`update public.multiplayer_weekend_recovery_cursor set first_result_at = null, room_id = null where singleton`)
          await sql.unsafe(`update public.weekend_league_events set enabled = true where id = any($1::text[])`, [[eventA, eventB]])
          const attempts: string[] = []
          // Fault only the writer's read of A's rooms. Selection, cursor, gap census and B's entire
          // writer path still execute in PostgreSQL. Empty writer input is a successful no-op.
          const client: SqlClient = {
            begin: sql.begin.bind(sql),
            async unsafe(query, params) {
              if (query.includes('where r.room_id = $1::uuid order by r.user_id')) {
                const room = String(params?.[0])
                attempts.push(room)
                if (blocked.includes(room)) {
                  if (fail) throw new Error('injected persistent Weekend writer failure')
                  return []
                }
              }
              return await sql.unsafe(query, params)
            },
          }
          const failedRooms: unknown[] = []
          const reports: unknown[] = []
          const log = (event: string, detail: Record<string, unknown>) => {
            if (event === 'mp-settlement-sweep-weekend-room-failed') failedRooms.push(detail.room_id)
            if (event === 'mp-settlement-weekend-gaps-left') reports.push([detail.event_ids, detail.players, detail.results])
          }
          const cursor = async () => ({ ...(await sql.unsafe(`
            select first_result_at is not null and first_result_at = $1::text::timestamptz as exact,
              room_id::text as room_id
            from public.multiplayer_weekend_recovery_cursor where singleton`, [timeA]))[0] })
          const nothingPaid = { rewards: [], medals: [], settled: false }
          const frozenOff = async () => (await sql.unsafe(`
            select user_id::text as user_id from public.multiplayer_results
            where room_id = $1::uuid and formula_version is not null order by user_id`, [off])).map((row) => row.user_id)
          assertEquals(await frozenOff(), [])
          const first = await sweepSettlements(client, limit, log, 'on')
          assertEquals(attempts.splice(0), blocked, `${name}: try the oldest rooms in order, within the limit`)
          assertEquals([first.weekendRoomsApplied, first.weekendRoomsFailed, first.weekendGapPlayers], fail ? [0, limit, 8] : [1, 0, 8])
          const firstCursor = await cursor()
          await sql.unsafe(`select public.settle_weekend_league($1)`, [eventA])
          assertEquals(await weekendPaid(sql, eventA), nothingPaid)
          assertEquals(await weekendPaid(sql, eventB), nothingPaid)

          const second = await sweepSettlements(client, limit, log, 'on')
          const wrapped = blocked.slice(0, limit - 1)
          assertEquals(attempts.splice(0), [b, ...wrapped], `${name}: B must be attempted before any A retry`)
          assertEquals(firstCursor, { exact: true, room_id: blocked.at(-1) }, `${name}: the cursor stores the exact last key`)
          assertEquals([second.weekendRoomsApplied, second.weekendRoomsFailed, second.weekendGapPlayers], [1, wrapped.length, 4])
          assertEquals(await weekendRanking(sql, 'public', eventB), await weekendRanking(sql, 'mp_legacy', eventB))
          assertEquals((await weekendRanking(sql, 'public', eventB)).length, 4)
          // The disabled room was not selected; B's global season key nevertheless froze its
          // entire room (not just the shared player's result). Its Weekend board is untouched.
          assertEquals(await frozenOff(), [shared, ...offPlayers].sort())
          assertEquals((await sql.unsafe(`select 1 from public.weekend_league_standings where event_id = $1`, [disabled])).length, 0)
          assertEquals(await weekendPaid(sql, disabled), nothingPaid)

          const third = await sweepSettlements(client, limit, log, 'on')
          const retry = [...blocked.slice(wrapped.length), ...wrapped]
          assertEquals(attempts.splice(0), retry, `${name}: keep rotating through eligible rooms`)
          assertEquals([third.weekendRoomsApplied, third.weekendRoomsFailed, third.weekendGapPlayers], fail ? [0, limit, 4] : [1, 0, 4])
          assertEquals(failedRooms, fail ? [...blocked, ...wrapped, ...retry] : [])
          assertEquals(reports, [[[eventA, eventB], 8, 4 * (limit + 1)], [[eventA], 4, 4 * limit], [[eventA], 4, 4 * limit]])
          assertEquals(await weekendPaid(sql, eventA), nothingPaid)
          assertEquals((await sql.unsafe(`select 1 from public.multiplayer_room_settlements where room_id = any($1::uuid[])`, [[...blocked, b, off]])).length, 0)
          await sql.unsafe(`select public.settle_weekend_league($1)`, [eventB])
          assertEquals(await weekendPaid(sql, eventB), { rewards: [{ user_id: shared, reward: 'member_month' }], medals: [shared], settled: true })
          assertEquals((await sql.unsafe(`select public.settle_weekend_league($1) as paid`, [eventB]))[0].paid, false)
          await sql.unsafe(`update public.weekend_league_events set enabled = false where id = $1`, [eventA])
        }
      })

      await t.step('the one accepted difference: an account deleted after its room settled', async () => {
        // A season of its own (season 9), so the whole board is this room.
        const clock = '2027-01-20T15:00:00Z'
        const seats = await createUsers(sql, 5)
        const room = await playRoom(sql, seats, Date.parse('2027-01-15T15:00:00Z'), { competition: 'clubworldcup', humans: 5, arena: false })
        const reads = async () => ({
          season: await readIn(sql, clock, 'public', `multiplayer_season_ranking(100, null, 0)`, [], { cache: true }),
          legacySeason: await readIn(sql, clock, 'mp_legacy', `multiplayer_season_ranking(100, null, 0)`, [], { cache: true }),
        })
        // Before the deletion: the same board.
        await same(sql, clock, `multiplayer_season_ranking(100, null, 0)`, [], { cache: true })
        for (const seat of seats) await same(sql, clock, `multiplayer_passport_status()`, [], { as: seat })
        // The winner deletes the account. Its result goes with it (cascade).
        const winner = room.results.find((row) => row.final_rank === 1)!.user_id
        await sql.unsafe(`delete from auth.users where id = $1::uuid`, [winner])
        const rest = seats.filter((seat) => seat !== winner)
        const { season, legacySeason } = await reads()
        const points = (answer: unknown) => new Map(((answer as { rows: Array<{ user_id: string; total_points: number }> }).rows)
          .map((row) => [row.user_id, row.total_points]))
        const frozen = points(season)
        const reRanked = points(legacySeason)
        // The standings keep the frozen scores; the old reads rank the room again without the
        // winner, so the other four move up and score more. Nobody else is on this board.
        assertEquals([...frozen.keys()].sort(), [...rest].sort())
        assertEquals([...reRanked.keys()].sort(), [...rest].sort())
        assert(rest.some((seat) => (reRanked.get(seat) ?? 0) > (frozen.get(seat) ?? 0)), 'the old reads re-rank the room')
        assert(rest.every((seat) => (reRanked.get(seat) ?? 0) >= (frozen.get(seat) ?? 0)))
        // Reads that do not depend on the rank in the room still agree.
        for (const period of ['all']) {
          await same(sql, clock, `multiplayer_goals_ranking($1, 100, null, 0)`, [period])
        }
        // And the difference is only in the players of that room: the Passport of anybody else is the same.
        const others = createdUsers.filter((user) => !seats.includes(user)).slice(0, 3)
        for (const user of others) await same(sql, clock, `multiplayer_passport_status()`, [], { as: user })
      })
    } finally {
      try {
        // The Weekend cron settles an edition that has ended (season 6's, on the real clock), and
        // its rewards keep the accounts.
        await sql.unsafe(`delete from public.weekend_league_rewards where event_id = any($1::text[]) or user_id = any($2::uuid[])`,
          [[...EVENTS.map((event) => event.id), SETTLE_EVENT, ...SWEEP_EVENTS], createdUsers])
        await sql.unsafe(`delete from public.multiplayer_rooms where id = any($1::uuid[])`, [createdRooms])
        await sql.unsafe(`delete from public.multiplayer_room_settlements where room_id in (
          select room_id from public.multiplayer_results where user_id = any($1::uuid[]))`, [createdUsers])
        await sql.unsafe(`delete from auth.users where id = any($1::uuid[])`, [createdUsers])
        await sql.unsafe(`delete from public.multiplayer_room_settlements where room_id not in (select room_id from public.multiplayer_results)`)
        for (const id of [...EVENTS.map((event) => event.id), SETTLE_EVENT, ...SWEEP_EVENTS]) {
          await sql.unsafe(`delete from public.weekend_league_standings where event_id = $1`, [id])
          await sql.unsafe(`delete from public.weekend_league_patron_snapshot where event_id = $1`, [id])
          await sql.unsafe(`delete from public.weekend_league_entries where event_id = $1`, [id])
          await sql.unsafe(`delete from public.weekend_league_events where id = $1`, [id])
        }
        await sql.unsafe(`delete from public.multiplayer_arena_status_cache`)
        await sql.unsafe(`drop schema if exists mp_legacy cascade`)
      } finally {
        if (saved) await restoreFunctions(sql, saved)
        await (sql as unknown as { end(): Promise<void> }).end()
      }
    }
  },
})
