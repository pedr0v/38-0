// mp-settlement, SQL part: transaction 1 (results), transaction 2 (standings), freeze, backfill.
//
// It talks to Postgres directly (postgres.js over the MP_SETTLEMENT_DB_URL transaction pooler, see postgres.ts), not through
// PostgREST. Everything is idempotent:
//   - multiplayer_room_settlements has one row per room (room_id primary key), written in the
//     same transaction as the room's results. A replay with the same payload hash writes nothing;
//     a different hash is counted (hash_conflicts) and logged, never applied.
//   - results insert with ON CONFLICT (room_id, user_id) DO NOTHING and JOIN auth.users, so a
//     deleted account is skipped instead of failing every retry on the foreign key.
//   - standings upsert with the guard (formula_version, results_counted) > stored, so an older
//     snapshot never overwrites a newer one, also for a row that did not exist yet. The other
//     side of that guard: a row never shrinks. An operation that removes results from a window
//     (moving results to another season, as 0155 and 0158 did) needs a rescore with a bumped
//     MP_SCORING_FORMULA_VERSION (scripts/mp-refactor/standings-backfill.ts --rescore N).
// Fail-open: callers log and swallow errors; the sweeper retries (multiplayer-settlement).

import { errorName } from '../errorLabel.ts'
import { seasonWindowAt, type SeasonWindow, type WeekendEventWindow } from '../mpScoring/index.ts'
import {
  MP_SCORING_FORMULA_VERSION,
  arenaStandings,
  competitionWeekStandings,
  dayStandings,
  freezeRoom,
  payloadHash,
  scoreMatchesFormula,
  seasonStandings,
  standingsKeyId,
  standingsKeysForResults,
  unfrozenResults,
  weekendStandings,
  type SettlementPayload,
  type StandingsKey,
  type StoredResult,
} from './compute.ts'

type SqlRow = Record<string, unknown>

/** The part of postgres.js that the writer uses (sql.unsafe with $n parameters, sql.begin). */
export interface SqlTx {
  unsafe(query: string, params?: unknown[]): PromiseLike<SqlRow[]>
}
export interface SqlClient extends SqlTx {
  begin<T>(fn: (tx: SqlTx) => Promise<T>): PromiseLike<T>
}

const SP = `'America/Sao_Paulo'`

/** multiplayer_results columns as StoredResult fields; timestamps and numerics as text. */
const RESULT_SELECT = `
  r.id::text as id, r.room_id::text as room_id, r.user_id::text as user_id,
  r.created_at::text as created_at, r.season_started_at::text as season_started_at,
  moves.original_season_started_at::text as original_season_started_at,
  r.competition, r.display_name, r.is_member, r.final_rank, r.points, r.engine_version,
  r.server_verified, r.human_count, r.wins, r.draws, r.losses, r.gf, r.ga, r.camp_pts,
  r.camp_max_pts, r.camp_assists, r.top_scorer, r.top_assister, r.best_squad, r.stars,
  r.encyclopedia, r.daily_challenge_key, r.daily_attempt::integer as daily_attempt,
  r.weekend_event_id, r.weekend_points_multiplier::text as weekend_points_multiplier,
  r.frozen_human_rank as human_rank, r.frozen_arena_human_rank as arena_human_rank,
  r.score_points::text as score_points,
  r.formula_version::integer as formula_version`

const RESULT_FROM = `public.multiplayer_results r
  left join public.multiplayer_result_season_moves moves on moves.result_id = r.id`

const SEASON_ELIGIBLE = `r.server_verified is true and r.engine_version >= 2 and r.human_count >= 4`
// The season standing also reads the rooms with 2 or 3 humans: they give Passport miles (0225),
// and the level of the miles sets the bonus of the season total.
const SEASON_PASS_ELIGIBLE = `r.server_verified is true and r.engine_version >= 2 and r.human_count >= 2`

// RESULT_SELECT names every StoredResult column with its type, so its rows are read as is.
function storedResult(row: SqlRow): StoredResult {
  return row as unknown as StoredResult
}

/** A weekend_league_events row (id, starts_at::text, ends_at::text; all not null). */
function weekendWindow(row: SqlRow): WeekendEventWindow {
  return { id: String(row.id), startsAt: String(row.starts_at), endsAt: String(row.ends_at) }
}

export interface WriterLog {
  (event: string, detail: Record<string, unknown>): void
}

const defaultLog: WriterLog = (event, detail) => console.error(event, JSON.stringify(detail))

/**
 * MP_STANDINGS_WRITE of the caller, recorded on the settlement row (write_mode). The Phase 1 drop
 * (0168) reads it as the evidence that the writer ran with the flag on. Omit it only outside the
 * Edge Functions (tests, scripts): the row then records null, which is no evidence of anything.
 */
export type SettlementWriteMode = 'shadow' | 'on'

/**
 * What the connection's database role reaches, which decides two statements of transaction 1:
 *   owner      it joins auth.users (a deleted account is skipped) and calls
 *              upsert_email_automation_candidate itself. The Edge Functions and the scripts connect
 *              as postgres. The default.
 *   functions  it asks public.mp_room_existing_accounts and public.mp_room_queue_result_emails
 *              (migration 0247) for the same two things. For mp-api: its role, mp_api_writer, has
 *              no grant on the auth schema and may not queue an e-mail candidate of its choosing.
 */
export type SettlementDbAccess = 'owner' | 'functions'

const ACCOUNTS_JOIN: Record<SettlementDbAccess, string> = {
  owner: 'join auth.users u on u.id = v.user_id',
  functions: `join public.mp_room_existing_accounts(
        array(select (e->>'user_id')::uuid from jsonb_array_elements($1::text::jsonb) as e)
      ) as u (id) on u.id = v.user_id`,
}

// The trigger queue_email_candidate_from_multiplayer_activity does the same until Phase 1
// drops it; upsert_email_automation_candidate is idempotent, so both may run.
const QUEUE_EMAILS: Record<SettlementDbAccess, string> = {
  owner: `
        select public.upsert_email_automation_candidate(
          r.user_id, 'active-nonmember-v1', 'activity', 'pt', r.created_at,
          'activity:multiplayer:' || r.id::text, 'multiplayer_results', public.email_automation_variant(r.user_id))
        from public.multiplayer_results r
        where r.id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])
        order by r.id`,
  functions: `
        select public.mp_room_queue_result_emails(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`,
}

export interface SettleOptions {
  access?: SettlementDbAccess
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}

// ---------------------------------------------------------------------------------------------
// Freeze
// ---------------------------------------------------------------------------------------------

export interface FreezeOptions {
  formulaVersion?: number
  /** Rescore: rewrite rows with an older formula_version too. */
  force?: boolean
}

/**
 * Write the frozen columns of every result of these rooms that lacks them (or, with force, has
 * an older formula_version). Locks the rooms' result rows in a fixed order, so concurrent calls
 * on overlapping rooms cannot deadlock. Returns the number of rows updated.
 */
export async function freezeRooms(tx: SqlTx, roomIds: string[], options: FreezeOptions = {}): Promise<number> {
  const formulaVersion = options.formulaVersion ?? MP_SCORING_FORMULA_VERSION
  const ids = [...new Set(roomIds)].sort()
  if (ids.length === 0) return 0
  const rows = (await tx.unsafe(`
    select ${RESULT_SELECT}
    from ${RESULT_FROM}
    where r.room_id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])
    order by r.room_id, r.id
    for update of r`, [JSON.stringify(ids)])).map(storedResult)
  const byRoom = new Map<string, StoredResult[]>()
  for (const row of rows) {
    const list = byRoom.get(row.room_id) ?? []
    list.push(row)
    byRoom.set(row.room_id, list)
  }
  const updates: Array<{ id: string; human_rank: number | null; arena_human_rank: number | null; score_points: string | null }> = []
  for (const roomRows of byRoom.values()) {
    const frozen = freezeRoom(roomRows)
    for (const row of roomRows) {
      const stale = row.formula_version == null || (options.force === true && row.formula_version < formulaVersion)
      if (!stale) continue
      updates.push({ id: row.id, ...frozen.get(row.id)! })
    }
  }
  if (updates.length === 0) return 0
  const updated = await tx.unsafe(`
    update public.multiplayer_results r
    set frozen_human_rank = v.human_rank,
      frozen_arena_human_rank = v.arena_human_rank,
      score_points = v.score_points::numeric,
      day_sp = (r.created_at at time zone ${SP})::date,
      formula_version = $2::smallint
    from jsonb_to_recordset($1::text::jsonb) as v(id uuid, human_rank integer, arena_human_rank integer, score_points text)
    where r.id = v.id
    returning r.id`, [JSON.stringify(updates), String(formulaVersion)])
  return updated.length
}

// ---------------------------------------------------------------------------------------------
// Transaction 1: settlement row and results
// ---------------------------------------------------------------------------------------------

export type ResultsWriteStatus = 'written' | 'replayed' | 'hash-mismatch'

export interface ResultsWrite {
  status: ResultsWriteStatus
  hash: string
  /** Results of the room after the write (existing accounts only). */
  resultCount: number
  /** Users whose result this call inserted. */
  insertedUserIds: string[]
}

/**
 * Transaction 1. Inserts the settlement row and the room's results, freezes them and queues the
 * e-mail candidates of the new rows (as the trigger of 0037:283 does). A payload with zero results
 * still writes its settlement row.
 */
export async function writeSettlementResults(
  sql: SqlClient,
  payload: SettlementPayload,
  log: WriterLog = defaultLog,
  writeMode: SettlementWriteMode | null = null,
  options: SettleOptions = {},
): Promise<ResultsWrite> {
  const hash = await payloadHash(payload)
  const access = options.access ?? 'owner'
  return await sql.begin(async (tx) => {
    const claimed = await tx.unsafe(`
      insert into public.multiplayer_room_settlements (room_id, room_code, payload_hash, result_count, formula_version, write_mode)
      values ($1::uuid, $2, $3, 0, $4::smallint, $5)
      on conflict (room_id) do nothing
      returning room_id`, [payload.roomId, payload.roomCode, hash, String(MP_SCORING_FORMULA_VERSION), writeMode])
    if (claimed.length === 0) {
      const [existing] = await tx.unsafe(`
        select payload_hash, result_count from public.multiplayer_room_settlements where room_id = $1::uuid`, [payload.roomId])
      if (existing && existing.payload_hash !== hash) {
        await tx.unsafe(`
          update public.multiplayer_room_settlements set hash_conflicts = hash_conflicts + 1 where room_id = $1::uuid`, [payload.roomId])
        log('mp-settlement-hash-mismatch', { room_id: payload.roomId })
        return { status: 'hash-mismatch' as const, hash, resultCount: Number(existing.result_count ?? 0), insertedUserIds: [] }
      }
      return { status: 'replayed' as const, hash, resultCount: Number(existing?.result_count ?? 0), insertedUserIds: [] }
    }

    const inserted = payload.results.length === 0 ? [] : await tx.unsafe(`
      insert into public.multiplayer_results (
        room_id, room_code, competition, user_id, display_name, is_member, final_rank, engine_version,
        server_verified, human_count, season_started_at, stars, encyclopedia, weekend_event_id,
        daily_challenge_key, daily_attempt, wins, draws, losses, gf, ga, camp_pts, camp_max_pts,
        camp_assists, top_scorer, top_assister, best_squad, weekend_points_multiplier, created_at
      )
      select $2::uuid, $3, $4, v.user_id, v.display_name, v.is_member, v.final_rank, v.engine_version,
        v.server_verified, v.human_count, v.season_started_at, v.stars, v.encyclopedia, v.weekend_event_id,
        v.daily_challenge_key, v.daily_attempt, v.wins, v.draws, v.losses, v.gf, v.ga, v.camp_pts,
        v.camp_max_pts, v.camp_assists, v.top_scorer, v.top_assister, v.best_squad, $5::text::numeric(4,2),
        $6::text::timestamptz
      from jsonb_to_recordset($1::text::jsonb) as v(
        user_id uuid, display_name text, is_member boolean, final_rank integer, engine_version integer,
        server_verified boolean, human_count integer, season_started_at timestamptz, stars boolean,
        encyclopedia boolean, weekend_event_id text, daily_challenge_key text, daily_attempt smallint,
        wins integer, draws integer, losses integer, gf integer, ga integer, camp_pts integer,
        camp_max_pts integer, camp_assists integer, top_scorer boolean, top_assister boolean,
        best_squad boolean
      )
      ${ACCOUNTS_JOIN[access]}
      order by v.user_id
      on conflict (room_id, user_id) do nothing
      returning id::text as id, user_id::text as user_id, server_verified`,
    [
      JSON.stringify(payload.results), payload.roomId, payload.roomCode, payload.competition,
      payload.weekendPointsMultiplier, payload.finishedAt,
    ])

    await freezeRooms(tx, [payload.roomId])

    const verifiedIds = inserted.filter((row) => row.server_verified === true).map((row) => row.id)
    if (verifiedIds.length > 0) {
      await tx.unsafe(QUEUE_EMAILS[access], [JSON.stringify(verifiedIds)])
    }

    const [count] = await tx.unsafe(`
      update public.multiplayer_room_settlements
      set result_count = (select count(*) from public.multiplayer_results where room_id = $1::uuid)
      where room_id = $1::uuid
      returning result_count`, [payload.roomId])
    return {
      status: 'written' as const,
      hash,
      resultCount: Number(count?.result_count ?? 0),
      insertedUserIds: inserted.map((row) => String(row.user_id)),
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Transaction 2: standings
// ---------------------------------------------------------------------------------------------

async function weekendEventWindows(tx: SqlTx, eventIds: string[]): Promise<Map<string, WeekendEventWindow>> {
  const events = new Map<string, WeekendEventWindow>()
  if (eventIds.length === 0) return events
  const rows = await tx.unsafe(`
    select id, starts_at::text as starts_at, ends_at::text as ends_at
    from public.weekend_league_events
    where id = any(array(select jsonb_array_elements_text($1::text::jsonb)))`, [JSON.stringify([...new Set(eventIds)])])
  for (const row of rows) {
    const window = weekendWindow(row)
    events.set(window.id, window)
  }
  return events
}

const USERS = `array(select jsonb_array_elements_text($1::text::jsonb))::uuid[]`

async function readSnapshot(tx: SqlTx, key: StandingsKey, userIds: string[]): Promise<StoredResult[]> {
  const users = JSON.stringify(userIds)
  switch (key.kind) {
    case 'season':
      return (await tx.unsafe(`
        select ${RESULT_SELECT} from ${RESULT_FROM}
        where r.user_id = any(${USERS}) and ${SEASON_PASS_ELIGIBLE}
          and coalesce(r.season_started_at, r.created_at) >= $2::text::timestamptz
          and coalesce(r.season_started_at, r.created_at) < $3::text::timestamptz`,
      [users, key.window.seasonStart, key.window.seasonEnd])).map(storedResult)
    case 'arena':
      return (await tx.unsafe(`
        select ${RESULT_SELECT} from ${RESULT_FROM}
        where r.user_id = any(${USERS}) and ${SEASON_ELIGIBLE}
          and r.daily_challenge_key is not null and r.daily_attempt between 1 and 5
          and coalesce(r.season_started_at, r.created_at) >= $2::text::timestamptz
          and coalesce(r.season_started_at, r.created_at) < $3::text::timestamptz`,
      [users, key.window.seasonStart, key.window.seasonEnd])).map(storedResult)
    case 'weekend':
      return (await tx.unsafe(`
        select ${RESULT_SELECT} from ${RESULT_FROM}
        where r.user_id = any(${USERS}) and r.weekend_event_id = $2 and r.competition = 'weekend' and ${SEASON_ELIGIBLE}`,
      [users, key.event.id])).map(storedResult)
    case 'day':
      // The range keeps the user index; the date filter is exact.
      return (await tx.unsafe(`
        select ${RESULT_SELECT} from ${RESULT_FROM}
        where r.user_id = any(${USERS})
          and r.created_at >= ($2::text::date - 1)::timestamptz and r.created_at < ($2::text::date + 2)::timestamptz
          and (r.created_at at time zone ${SP})::date = $2::text::date`,
      [users, key.daySp])).map(storedResult)
    case 'competition':
      return (await tx.unsafe(`
        select ${RESULT_SELECT} from ${RESULT_FROM}
        where r.user_id = any(${USERS}) and r.competition = $3
          and r.created_at >= ($2::text::date - 1)::timestamptz and r.created_at < ($2::text::date + 8)::timestamptz
          and date_trunc('week', r.created_at at time zone ${SP})::date = $2::text::date`,
      [users, key.weekStart, key.competition])).map(storedResult)
  }
}

const GUARD = (table: string) => `where (excluded.formula_version, excluded.results_counted) > (${table}.formula_version, ${table}.results_counted)`

async function upsertStandings(tx: SqlTx, key: StandingsKey, snapshot: StoredResult[], formulaVersion: number): Promise<Map<string, number>> {
  const fv = String(formulaVersion)
  const totals = new Map<string, number>()
  switch (key.kind) {
    case 'season': {
      const standings = seasonStandings(snapshot, key.window).sort((a, b) => (a.userId < b.userId ? -1 : 1))
      if (standings.length === 0) return totals
      for (const s of standings) totals.set(s.userId, s.standing.totalPoints)
      await tx.unsafe(`
        insert into public.multiplayer_season_standings as t (
          season_key, user_id, total_points, titles, rooms_played, families_played, passport_complete,
          passport_miles, passport_level, passport_all_competitions,
          display_name, is_member, formula_version, results_counted, updated_at)
        select $2::text::date, v.user_id, v.total_points, v.titles, v.rooms_played, v.families_played,
          v.passport_complete, v.passport_miles, v.passport_level, v.passport_all_competitions,
          v.display_name, v.is_member, $3::smallint, v.results_counted, now()
        from jsonb_to_recordset($1::text::jsonb) as v(user_id uuid, total_points bigint, titles integer,
          rooms_played integer, families_played integer, passport_complete boolean, passport_miles bigint,
          passport_level integer, passport_all_competitions boolean, display_name text,
          is_member boolean, results_counted integer)
        order by v.user_id
        on conflict (season_key, user_id) do update set
          total_points = excluded.total_points, titles = excluded.titles, rooms_played = excluded.rooms_played,
          families_played = excluded.families_played, passport_complete = excluded.passport_complete,
          passport_miles = excluded.passport_miles, passport_level = excluded.passport_level,
          passport_all_competitions = excluded.passport_all_competitions,
          display_name = excluded.display_name, is_member = excluded.is_member,
          formula_version = excluded.formula_version, results_counted = excluded.results_counted,
          updated_at = excluded.updated_at
        ${GUARD('t')}`,
      [JSON.stringify(standings.map((s) => ({
        user_id: s.userId, total_points: s.standing.totalPoints, titles: s.standing.titles,
        rooms_played: s.standing.roomsPlayed, families_played: s.standing.familiesPlayed,
        passport_complete: s.standing.passportComplete, passport_miles: s.standing.passportMiles,
        passport_level: s.standing.passportLevel, passport_all_competitions: s.standing.passportAllCompetitions,
        display_name: s.standing.displayName,
        is_member: s.standing.isMember, results_counted: s.resultsCounted,
      }))), key.window.seasonKey, fv])
      const families = standings.flatMap((s) => s.standing.families.map((f) => ({
        user_id: s.userId, family: f.family, family_points: f.familyPoints,
        contribution_points: f.contributionPoints.toString(), best_points: f.bestPoints,
        second_points: f.secondPoints, third_points: f.thirdPoints, rooms_played: f.roomsPlayed,
        titles: f.titles, normal_completed: f.normalCompleted, encyclopedia_completed: f.encyclopediaCompleted,
        stars_completed: f.starsCompleted, mastered: f.mastered, results_counted: s.resultsCounted,
      })))
      await tx.unsafe(`
        insert into public.multiplayer_season_family_standings as t (
          season_key, user_id, family, family_points, contribution_points, best_points, second_points,
          third_points, rooms_played, titles, normal_completed, encyclopedia_completed, stars_completed,
          mastered, formula_version, results_counted, updated_at)
        select $2::text::date, v.user_id, v.family, v.family_points, v.contribution_points::numeric, v.best_points,
          v.second_points, v.third_points, v.rooms_played, v.titles, v.normal_completed,
          v.encyclopedia_completed, v.stars_completed, v.mastered, $3::smallint, v.results_counted, now()
        from jsonb_to_recordset($1::text::jsonb) as v(user_id uuid, family text, family_points bigint,
          contribution_points text, best_points bigint, second_points bigint, third_points bigint,
          rooms_played integer, titles integer, normal_completed boolean, encyclopedia_completed boolean,
          stars_completed boolean, mastered boolean, results_counted integer)
        order by v.user_id, v.family
        on conflict (season_key, user_id, family) do update set
          family_points = excluded.family_points, contribution_points = excluded.contribution_points,
          best_points = excluded.best_points, second_points = excluded.second_points,
          third_points = excluded.third_points, rooms_played = excluded.rooms_played, titles = excluded.titles,
          normal_completed = excluded.normal_completed, encyclopedia_completed = excluded.encyclopedia_completed,
          stars_completed = excluded.stars_completed, mastered = excluded.mastered,
          formula_version = excluded.formula_version, results_counted = excluded.results_counted,
          updated_at = excluded.updated_at
        ${GUARD('t')}`, [JSON.stringify(families), key.window.seasonKey, fv])
      return totals
    }
    case 'arena': {
      const standings = arenaStandings(snapshot, key.window).sort((a, b) => (a.userId < b.userId ? -1 : 1))
      if (standings.length === 0) return totals
      const rows = standings.flatMap((s) => [
        {
          window_key: `season:${key.window.seasonKey}`, user_id: s.userId, total_points: s.standing.totalPoints,
          stars: s.standing.stars, display_name: s.standing.displayName, is_member: s.standing.isMember,
          best_result_id: null, results_counted: s.resultsCounted,
        },
        ...s.standing.days.map((day) => ({
          window_key: `day:${day.challengeKey}`, user_id: s.userId, total_points: day.rawPoints.floorToNumber(),
          stars: day.stars, display_name: day.displayName, is_member: day.isMember,
          best_result_id: day.resultId, results_counted: s.resultsCounted,
        })),
      ]).sort((a, b) => (a.window_key < b.window_key ? -1 : a.window_key > b.window_key ? 1 : a.user_id < b.user_id ? -1 : 1))
      await tx.unsafe(`
        insert into public.multiplayer_arena_standings as t (
          window_key, user_id, total_points, stars, display_name, is_member, best_result_id,
          formula_version, results_counted, updated_at)
        select v.window_key, v.user_id, v.total_points, v.stars, v.display_name, v.is_member, v.best_result_id,
          $2::smallint, v.results_counted, now()
        from jsonb_to_recordset($1::text::jsonb) as v(window_key text, user_id uuid, total_points bigint, stars integer,
          display_name text, is_member boolean, best_result_id uuid, results_counted integer)
        order by v.window_key, v.user_id
        on conflict (window_key, user_id) do update set
          total_points = excluded.total_points, stars = excluded.stars, display_name = excluded.display_name,
          is_member = excluded.is_member, best_result_id = excluded.best_result_id,
          formula_version = excluded.formula_version, results_counted = excluded.results_counted,
          updated_at = excluded.updated_at
        ${GUARD('t')}`, [JSON.stringify(rows), fv])
      return totals
    }
    case 'weekend': {
      const standings = weekendStandings(snapshot, key.event).sort((a, b) => (a.userId < b.userId ? -1 : 1))
      if (standings.length === 0) return totals
      await tx.unsafe(`
        insert into public.weekend_league_standings as t (
          event_id, user_id, points, titles, rooms, first_result, display_name, formula_version,
          results_counted, updated_at)
        select $2, v.user_id, v.points, v.titles, v.rooms, v.first_result, v.display_name, $3::smallint,
          v.results_counted, now()
        from jsonb_to_recordset($1::text::jsonb) as v(user_id uuid, points bigint, titles integer, rooms integer,
          first_result timestamptz, display_name text, results_counted integer)
        order by v.user_id
        on conflict (event_id, user_id) do update set
          points = excluded.points, titles = excluded.titles, rooms = excluded.rooms,
          first_result = excluded.first_result, display_name = excluded.display_name,
          formula_version = excluded.formula_version, results_counted = excluded.results_counted,
          updated_at = excluded.updated_at
        ${GUARD('t')}`,
      [JSON.stringify(standings.map((s) => ({
        user_id: s.userId, points: s.standing.totalPoints, titles: s.standing.titles, rooms: s.standing.roomsPlayed,
        first_result: s.standing.firstResult, display_name: s.standing.displayName, results_counted: s.resultsCounted,
      }))), key.event.id, fv])
      return totals
    }
    case 'day': {
      const standings = dayStandings(snapshot, key.daySp).sort((a, b) => (a.userId < b.userId ? -1 : 1))
      if (standings.length === 0) return totals
      await tx.unsafe(`
        insert into public.multiplayer_user_daily_stats as t (
          day_sp, user_id, goals, goal_rooms, goal_latest_at, goal_latest_result_id, goal_display_name,
          goal_is_member, assists, assist_rooms, assist_latest_at, assist_latest_result_id,
          assist_display_name, assist_is_member, formula_version, results_counted, updated_at)
        select $2::text::date, v.user_id, v.goals, v.goal_rooms, v.goal_latest_at, v.goal_latest_result_id,
          v.goal_display_name, v.goal_is_member, v.assists, v.assist_rooms, v.assist_latest_at,
          v.assist_latest_result_id, v.assist_display_name, v.assist_is_member, $3::smallint,
          v.results_counted, now()
        from jsonb_to_recordset($1::text::jsonb) as v(user_id uuid, goals integer, goal_rooms integer,
          goal_latest_at timestamptz, goal_latest_result_id uuid, goal_display_name text, goal_is_member boolean,
          assists integer, assist_rooms integer, assist_latest_at timestamptz, assist_latest_result_id uuid,
          assist_display_name text, assist_is_member boolean, results_counted integer)
        order by v.user_id
        on conflict (day_sp, user_id) do update set
          goals = excluded.goals, goal_rooms = excluded.goal_rooms, goal_latest_at = excluded.goal_latest_at,
          goal_latest_result_id = excluded.goal_latest_result_id, goal_display_name = excluded.goal_display_name,
          goal_is_member = excluded.goal_is_member, assists = excluded.assists, assist_rooms = excluded.assist_rooms,
          assist_latest_at = excluded.assist_latest_at, assist_latest_result_id = excluded.assist_latest_result_id,
          assist_display_name = excluded.assist_display_name, assist_is_member = excluded.assist_is_member,
          formula_version = excluded.formula_version, results_counted = excluded.results_counted,
          updated_at = excluded.updated_at
        ${GUARD('t')}`,
      [JSON.stringify(standings.map((s) => ({
        user_id: s.userId,
        goals: s.standing.goals, goal_rooms: s.standing.goalRooms,
        goal_latest_at: s.standing.goalLatest?.createdAt ?? null, goal_latest_result_id: s.standing.goalLatest?.resultId ?? null,
        goal_display_name: s.standing.goalLatest?.displayName ?? null, goal_is_member: s.standing.goalLatest?.isMember ?? null,
        assists: s.standing.assists, assist_rooms: s.standing.assistRooms,
        assist_latest_at: s.standing.assistLatest?.createdAt ?? null, assist_latest_result_id: s.standing.assistLatest?.resultId ?? null,
        assist_display_name: s.standing.assistLatest?.displayName ?? null, assist_is_member: s.standing.assistLatest?.isMember ?? null,
        results_counted: s.resultsCounted,
      }))), key.daySp, fv])
      return totals
    }
    case 'competition': {
      const standings = competitionWeekStandings(snapshot, key.competition, key.weekStart).sort((a, b) => (a.userId < b.userId ? -1 : 1))
      if (standings.length === 0) return totals
      const rows = standings.flatMap((s) => s.standing.map((day) => ({
        day_sp: day.daySp, user_id: s.userId, weighted_points: day.weightedPoints.toString(), titles: day.titles,
        rooms_played: day.roomsPlayed, latest_at: day.latestCreatedAt, latest_result_id: day.latestResultId,
        display_name: day.displayName, is_member: day.isMember, results_counted: s.resultsCounted,
      }))).sort((a, b) => (a.day_sp < b.day_sp ? -1 : a.day_sp > b.day_sp ? 1 : a.user_id < b.user_id ? -1 : 1))
      await tx.unsafe(`
        insert into public.multiplayer_competition_daily_standings as t (
          competition, day_sp, user_id, week_start, weighted_points, titles, rooms_played, latest_at,
          latest_result_id, display_name, is_member, formula_version, results_counted, updated_at)
        select $2, v.day_sp, v.user_id, $3::text::date, v.weighted_points::numeric, v.titles, v.rooms_played,
          v.latest_at, v.latest_result_id, v.display_name, v.is_member, $4::smallint, v.results_counted, now()
        from jsonb_to_recordset($1::text::jsonb) as v(day_sp date, user_id uuid, weighted_points text, titles integer,
          rooms_played integer, latest_at timestamptz, latest_result_id uuid, display_name text,
          is_member boolean, results_counted integer)
        order by v.day_sp, v.user_id
        on conflict (competition, day_sp, user_id) do update set
          week_start = excluded.week_start, weighted_points = excluded.weighted_points, titles = excluded.titles,
          rooms_played = excluded.rooms_played, latest_at = excluded.latest_at,
          latest_result_id = excluded.latest_result_id, display_name = excluded.display_name,
          is_member = excluded.is_member, formula_version = excluded.formula_version,
          results_counted = excluded.results_counted, updated_at = excluded.updated_at
        ${GUARD('t')}`, [JSON.stringify(rows), key.competition, key.weekStart, fv])
      return totals
    }
  }
}

export interface ApplyOptions {
  formulaVersion?: number
  log?: WriterLog
  /**
   * Season totals of the users without this room's results, for the end screen (points the room
   * added). Computed from the same snapshot, so it never depends on the standings table state.
   */
  roomIdForDelta?: string
}

export interface ApplyResult {
  /** Season total per user after the apply, for the season keys applied. */
  seasonTotals: Map<string, number>
  /** Season total per user without roomIdForDelta's results. */
  seasonTotalsBefore: Map<string, number>
  keys: string[]
}

/**
 * Transaction 2 for one set of users and keys. Each key reads one snapshot of the users' results
 * and upserts under the guard; unfrozen results in the snapshot are frozen first. Statements run
 * on their own, so a key never waits for the locks of another.
 */
export async function applyStandings(sql: SqlClient, userIds: string[], keys: StandingsKey[], options: ApplyOptions = {}): Promise<ApplyResult> {
  const formulaVersion = options.formulaVersion ?? MP_SCORING_FORMULA_VERSION
  const log = options.log ?? defaultLog
  const users = [...new Set(userIds)].sort()
  const result: ApplyResult = { seasonTotals: new Map(), seasonTotalsBefore: new Map(), keys: keys.map(standingsKeyId) }
  if (users.length === 0) return result
  for (const key of keys) {
    let snapshot = await readSnapshot(sql, key, users)
    const unfrozen = unfrozenResults(snapshot)
    if (unfrozen.length > 0) {
      await sql.begin((tx) => freezeRooms(tx, unfrozen.map((r) => r.room_id), { formulaVersion }))
      snapshot = await readSnapshot(sql, key, users)
    }
    const drift = snapshot.filter((r) => !scoreMatchesFormula(r))
    if (drift.length > 0) {
      // A formula change shipped without a formula_version bump. Keep going (fail-open) but say so.
      log('mp-settlement-score-drift', { key: standingsKeyId(key), result_ids: drift.slice(0, 20).map((r) => r.id) })
    }
    const totals = await upsertStandings(sql, key, snapshot, formulaVersion)
    if (key.kind === 'season') {
      for (const [userId, total] of totals) result.seasonTotals.set(userId, total)
      if (options.roomIdForDelta) {
        const without = snapshot.filter((r) => r.room_id !== options.roomIdForDelta)
        for (const s of seasonStandings(without, key.window)) result.seasonTotalsBefore.set(s.userId, s.standing.totalPoints)
      }
    }
  }
  return result
}

/** The keys of one room, from its stored results. */
export async function roomStandingsKeys(sql: SqlTx, roomId: string): Promise<{ userIds: string[]; keys: StandingsKey[] }> {
  const rows = (await sql.unsafe(`
    select ${RESULT_SELECT} from ${RESULT_FROM} where r.room_id = $1::uuid order by r.user_id`, [roomId])).map(storedResult)
  const events = await weekendEventWindows(sql, rows.map((r) => r.weekend_event_id).filter((id): id is string => id != null))
  return {
    userIds: rows.map((r) => r.user_id),
    keys: standingsKeysForResults(rows, (at) => seasonWindowAt(at), events),
  }
}

/** Transaction 2 for one settled room; sets standings_applied_at on success. */
export async function applyRoomStandings(sql: SqlClient, roomId: string, options: ApplyOptions = {}): Promise<ApplyResult> {
  try {
    const { userIds, keys } = await roomStandingsKeys(sql, roomId)
    const applied = await applyStandings(sql, userIds, keys, options)
    await sql.unsafe(`
      update public.multiplayer_room_settlements
      set standings_applied_at = now(), standings_attempts = standings_attempts + 1, last_error = null
      where room_id = $1::uuid`, [roomId])
    return applied
  } catch (error) {
    await sql.unsafe(`
      update public.multiplayer_room_settlements
      set standings_attempts = standings_attempts + 1, last_error = $2
      where room_id = $1::uuid`, [roomId, errorText(error)]).then(() => undefined, (recordError: unknown) => {
      console.warn('[mp-settlement] standings attempt not recorded', errorName(recordError))
    })
    throw error
  }
}

export interface SettleResult {
  write: ResultsWrite
  standings: ApplyResult | null
  /** Points this room added to each user's season total; only when the standings applied. */
  pointsByUser: Map<string, number> | null
  standingsError: string | null
}

/**
 * Settle one finished room: transaction 1, then transaction 2. A transaction 2 failure keeps the
 * results (standings_applied_at stays null and the sweeper retries). Throws only when
 * transaction 1 fails.
 */
export async function settleRoom(
  sql: SqlClient,
  payload: SettlementPayload,
  log: WriterLog = defaultLog,
  writeMode: SettlementWriteMode | null = null,
  options: SettleOptions = {},
): Promise<SettleResult> {
  const write = await writeSettlementResults(sql, payload, log, writeMode, options)
  try {
    const standings = await applyRoomStandings(sql, payload.roomId, { roomIdForDelta: payload.roomId, log })
    const pointsByUser = new Map<string, number>()
    for (const [userId, after] of standings.seasonTotals) {
      pointsByUser.set(userId, after - (standings.seasonTotalsBefore.get(userId) ?? 0))
    }
    return { write, standings, pointsByUser, standingsError: null }
  } catch (error) {
    log('mp-settlement-standings-failed', { room_id: payload.roomId, error: errorText(error) })
    return { write, standings: null, pointsByUser: null, standingsError: errorText(error) }
  }
}

// ---------------------------------------------------------------------------------------------
// Sweeper and backfill
// ---------------------------------------------------------------------------------------------

/** Settled rooms whose standings did not apply, oldest first. */
export async function pendingStandingsRooms(sql: SqlTx, limit: number, olderThanSeconds = 60): Promise<string[]> {
  const rows = await sql.unsafe(`
    select room_id::text as room_id from public.multiplayer_room_settlements
    where standings_applied_at is null and results_written_at < now() - make_interval(secs => $2::integer)
    order by results_written_at
    limit $1::integer`, [String(limit), String(olderThanSeconds)])
  return rows.map((row) => String(row.room_id))
}

/** Freeze the next batch of rooms with unfrozen (or, with force, older) results. */
export async function freezeNextRooms(sql: SqlClient, batchRooms: number, options: FreezeOptions = {}): Promise<{ rooms: number; rows: number }> {
  const formulaVersion = options.formulaVersion ?? MP_SCORING_FORMULA_VERSION
  const rooms = await sql.unsafe(`
    select distinct room_id::text as room_id from public.multiplayer_results
    where formula_version is null ${options.force ? 'or formula_version < $2::smallint' : ''}
    limit $1::integer`, options.force ? [String(batchRooms), String(formulaVersion)] : [String(batchRooms)])
  if (rooms.length === 0) return { rooms: 0, rows: 0 }
  const updated = await sql.begin((tx) => freezeRooms(tx, rooms.map((row) => String(row.room_id)), options))
  return { rooms: rooms.length, rows: updated }
}

/** Every user with a result for the key, in batches; then applyStandings on each batch. */
export async function rebuildKey(sql: SqlClient, key: StandingsKey, options: ApplyOptions & { batchUsers?: number } = {}): Promise<number> {
  const batch = options.batchUsers ?? 200
  let where: string
  let params: unknown[]
  switch (key.kind) {
    case 'season':
    case 'arena':
      where = `${SEASON_ELIGIBLE} and coalesce(r.season_started_at, r.created_at) >= $1::text::timestamptz
        and coalesce(r.season_started_at, r.created_at) < $2::text::timestamptz
        ${key.kind === 'arena' ? 'and r.daily_challenge_key is not null' : ''}`
      params = [key.window.seasonStart, key.window.seasonEnd]
      break
    case 'weekend':
      where = `r.weekend_event_id = $1`
      params = [key.event.id]
      break
    case 'day':
      where = `r.created_at >= ($1::text::date - 1)::timestamptz and r.created_at < ($1::text::date + 2)::timestamptz
        and (r.created_at at time zone ${SP})::date = $1::text::date`
      params = [key.daySp]
      break
    case 'competition':
      where = `r.competition = $2 and r.created_at >= ($1::text::date - 1)::timestamptz and r.created_at < ($1::text::date + 8)::timestamptz
        and date_trunc('week', r.created_at at time zone ${SP})::date = $1::text::date`
      params = [key.weekStart, key.competition]
      break
  }
  const users = (await sql.unsafe(`select distinct r.user_id::text as user_id from public.multiplayer_results r where ${where} order by 1`, params))
    .map((row) => String(row.user_id))
  for (let index = 0; index < users.length; index += batch) {
    await applyStandings(sql, users.slice(index, index + batch), [key], options)
  }
  return users.length
}

/** All keys that the backfill rebuilds (issue #1, Phase 1). */
export async function backfillKeys(sql: SqlTx, now: string, scope: { seasons?: number } = {}): Promise<StandingsKey[]> {
  const keys: StandingsKey[] = []
  // Season and Arena standings: the current and the previous season (0117:157-200, 0130:213).
  const current = seasonWindowAt(now)
  const windows: SeasonWindow[] = [current]
  let cursor = current
  for (let index = 1; index < (scope.seasons ?? 2); index++) {
    const previous = seasonWindowAt(new Date(Date.parse(cursor.seasonStart) - 1).toISOString())
    if (previous.seasonKey === cursor.seasonKey) break
    windows.push(previous)
    cursor = previous
  }
  for (const window of windows) keys.push({ kind: 'season', window }, { kind: 'arena', window })
  // Weekend: every event (the ranking page lists them all).
  const events = await sql.unsafe(`select id, starts_at::text as starts_at, ends_at::text as ends_at from public.weekend_league_events order by starts_at`)
  for (const event of events) keys.push({ kind: 'weekend', event: weekendWindow(event) })
  // Daily stats and competition weeks: all history (the 'all' period is all-time).
  const days = await sql.unsafe(`select distinct (created_at at time zone ${SP})::date::text as day_sp from public.multiplayer_results order by 1`)
  for (const day of days) keys.push({ kind: 'day', daySp: String(day.day_sp) })
  const weeks = await sql.unsafe(`
    select distinct competition, date_trunc('week', created_at at time zone ${SP})::date::text as week_start
    from public.multiplayer_results where engine_version >= 2 and human_count >= 4 and server_verified is true
    order by 2, 1`)
  for (const week of weeks) keys.push({ kind: 'competition', competition: String(week.competition), weekStart: String(week.week_start) })
  return keys
}

// ---------------------------------------------------------------------------------------------
// Shadow comparison
// ---------------------------------------------------------------------------------------------

export interface TotalsMismatch {
  userId: string
  sql: number
  writer: number
}

/** Writer totals against multiplayer_ranking_totals_for_users_at (the shadow check). */
export async function compareSeasonTotals(sql: SqlTx, writerTotals: Map<string, number>, seasonAt: string): Promise<TotalsMismatch[]> {
  const users = [...writerTotals.keys()]
  if (users.length === 0) return []
  const rows = await sql.unsafe(`
    select user_id::text as user_id, total_points::text as total_points
    from public.multiplayer_ranking_totals_for_users_at(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[], $2::text::timestamptz)`,
  [JSON.stringify(users), seasonAt])
  const mismatches: TotalsMismatch[] = []
  for (const row of rows) {
    const sqlTotal = Number(row.total_points)
    const writer = writerTotals.get(String(row.user_id)) ?? 0
    if (sqlTotal !== writer) mismatches.push({ userId: String(row.user_id), sql: sqlTotal, writer })
  }
  return mismatches
}

