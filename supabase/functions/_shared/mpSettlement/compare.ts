// mp-settlement: full comparison of the standings tables with the legacy SQL reads.
//
// The read switch (a later Phase 1 migration) is gated on a clean full-table compare of every
// backfilled window, and the shadow period runs it nightly (scripts/mp-refactor/standings-compare.ts).
// db:verify runs it on a synthetic history (tests/deno/mpSettlementDb.ts).
//
// Each check returns the differing users with the two values; ids only, never names in logs.
import type { SeasonWindow } from '../mpScoring/index.ts'
import type { SqlTx } from './writer.ts'

export interface StandingsDiff {
  check: string
  userId: string
  field: string
  sql: unknown
  standings: unknown
}

// deno-lint-ignore no-explicit-any
type Rows = Array<Record<string, any>> // eslint-disable-line @typescript-eslint/no-explicit-any -- untyped postgres.js rows

function diffRows(check: string, sqlRows: Rows, tableRows: Rows, fields: string[]): StandingsDiff[] {
  const diffs: StandingsDiff[] = []
  const table = new Map(tableRows.map((row) => [String(row.user_id), row]))
  const seen = new Set<string>()
  for (const row of sqlRows) {
    const userId = String(row.user_id)
    seen.add(userId)
    const other = table.get(userId)
    if (!other) {
      diffs.push({ check, userId, field: '(row)', sql: 'present', standings: 'missing' })
      continue
    }
    for (const field of fields) {
      const left = row[field] == null ? null : String(row[field])
      const right = other[field] == null ? null : String(other[field])
      if (left !== right) diffs.push({ check, userId, field, sql: left, standings: right })
    }
  }
  for (const userId of table.keys()) {
    if (!seen.has(userId)) diffs.push({ check, userId, field: '(row)', sql: 'missing', standings: 'present' })
  }
  return diffs
}

/** multiplayer_season_portfolio_rows_for_users against multiplayer_season_standings. */
export async function compareSeasonWindow(sql: SqlTx, window: SeasonWindow): Promise<StandingsDiff[]> {
  const sqlRows = await sql.unsafe(`
    select user_id::text as user_id, display_name, is_member, total_points::text as total_points,
      titles::text as titles, rooms_played::text as rooms_played, families_played::text as families_played,
      passport_complete, passport_miles::text as passport_miles, passport_level::text as passport_level,
      passport_all_competitions
    from public.multiplayer_season_portfolio_rows_for_users($1::text::timestamptz, $2::text::timestamptz, $3, null)`,
  [window.seasonStart, window.seasonEnd, window.seasonKey])
  const tableRows = await sql.unsafe(`
    select user_id::text as user_id, display_name, is_member, total_points::text as total_points,
      titles::text as titles, rooms_played::text as rooms_played, families_played::text as families_played,
      passport_complete, passport_miles::text as passport_miles, passport_level::text as passport_level,
      passport_all_competitions
    from public.multiplayer_season_standings where season_key = $1::text::date`, [window.seasonKey])
  return diffRows(`season:${window.seasonKey}`, sqlRows, tableRows,
    ['total_points', 'titles', 'rooms_played', 'families_played', 'passport_complete', 'passport_miles',
      'passport_level', 'passport_all_competitions', 'display_name', 'is_member'])
}

/** multiplayer_arena_ranking_rows_for_window against the 'season:' Arena standings. */
export async function compareArenaWindow(sql: SqlTx, window: SeasonWindow): Promise<StandingsDiff[]> {
  const sqlRows = await sql.unsafe(`
    select user_id::text as user_id, display_name, is_member, total_points::text as total_points, stars::text as stars
    from public.multiplayer_arena_ranking_rows_for_window($1::text::timestamptz, $2::text::timestamptz)`,
  [window.seasonStart, window.seasonEnd])
  const tableRows = await sql.unsafe(`
    select user_id::text as user_id, display_name, is_member, total_points::text as total_points, stars::text as stars
    from public.multiplayer_arena_standings where window_key = $1`, [`season:${window.seasonKey}`])
  return diffRows(`arena:${window.seasonKey}`, sqlRows, tableRows, ['total_points', 'stars', 'display_name', 'is_member'])
}

/**
 * The schema of the legacy ranking bodies. Before the read switch (0244) they are the public
 * functions; after it, scripts/mp-refactor/standings-compare.ts loads them into a scratch schema
 * from supabase/rollback/legacy_ranking_reads.sql. Only these three checks read a shim.
 */
export type LegacySchema = 'public' | 'mp_legacy'

/** weekend_league_ranking against weekend_league_standings. */
export async function compareWeekendEvent(sql: SqlTx, eventId: string, legacy: LegacySchema = 'public'): Promise<StandingsDiff[]> {
  const sqlRows = await sql.unsafe(`
    select user_id::text as user_id, display_name, total_points::text as points, titles::text as titles,
      rooms_played::text as rooms
    from ${legacy}.weekend_league_ranking($1)`, [eventId])
  const tableRows = await sql.unsafe(`
    select user_id::text as user_id, display_name, points::text as points, titles::text as titles, rooms::text as rooms
    from public.weekend_league_standings where event_id = $1`, [eventId])
  return diffRows(`weekend:${eventId}`, sqlRows, tableRows, ['points', 'titles', 'rooms', 'display_name'])
}

async function pagedRanking(sql: SqlTx, call: string, params: unknown[]): Promise<Rows> {
  const rows: Rows = []
  for (let offset = 0; offset <= 980; offset += 100) {
    const page = await sql.unsafe(`select * from ${call}`, [...params, String(offset)])
    rows.push(...page)
    if (page.length < 100) break
  }
  return rows
}

/** multiplayer_goals_ranking / multiplayer_assists_ranking ('all', first 1,080 rows) against the daily stats. */
export async function compareStatRanking(sql: SqlTx, kind: 'goals' | 'assists', legacy: LegacySchema = 'public'): Promise<StandingsDiff[]> {
  const prefix = kind === 'goals' ? 'goal' : 'assist'
  const sqlRows = (await pagedRanking(sql, `${legacy}.multiplayer_${kind}_ranking('all', 100, null, $1::integer)`, []))
    .map((row) => ({ user_id: String(row.user_id), total: String(row.total), rooms_played: String(row.rooms_played), display_name: row.display_name, is_member: row.is_member }))
  const tableRows = await sql.unsafe(`
    with totals as (
      select s.user_id, sum(s.${kind})::text as total, sum(s.${prefix}_rooms)::text as rooms_played
      from public.multiplayer_user_daily_stats s
      where s.${prefix}_latest_at is not null
      group by s.user_id
    ), latest as (
      select distinct on (s.user_id) s.user_id, s.${prefix}_display_name as display_name, s.${prefix}_is_member as is_member
      from public.multiplayer_user_daily_stats s
      where s.${prefix}_latest_at is not null
      order by s.user_id, s.${prefix}_latest_at desc, s.${prefix}_latest_result_id desc
    )
    select totals.user_id::text as user_id, totals.total, totals.rooms_played, latest.display_name, latest.is_member
    from totals join latest using (user_id)
    join public.profiles profile on profile.id = totals.user_id
    where totals.user_id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`,
  [JSON.stringify(sqlRows.map((row) => row.user_id))])
  return diffRows(kind, sqlRows, tableRows, ['total', 'rooms_played', 'display_name', 'is_member'])
}

/**
 * multiplayer_competition_ranking ('all', first 1,080 rows) against the competition days. Legacy
 * rows (human_count null) are a read-time sum capped at 50, as in the SQL.
 */
export async function compareCompetitionRanking(sql: SqlTx, competition: string, legacy: LegacySchema = 'public'): Promise<StandingsDiff[]> {
  const sqlRows = (await pagedRanking(sql, `${legacy}.multiplayer_competition_ranking($1, 'all', 100, null, $2::integer)`, [competition]))
    .map((row) => ({ user_id: String(row.user_id), total: String(row.total), rooms_played: String(row.rooms_played), display_name: row.display_name, is_member: row.is_member }))
  const tableRows = await sql.unsafe(`
    with days as (
      select d.user_id, floor(sum(d.weighted_points))::bigint as points, sum(d.rooms_played)::bigint as rooms
      from public.multiplayer_competition_daily_standings d
      where d.competition = $1
      group by d.user_id
    ), legacy as (
      select r.user_id, least(sum(r.points)::bigint, 50::bigint) as points
      from public.multiplayer_results r
      where r.competition = $1 and r.server_verified is true and r.engine_version >= 2 and r.human_count is null
      group by r.user_id
    ), activity as (
      select d.user_id, d.latest_at as created_at, d.latest_result_id as id, d.display_name, d.is_member
      from public.multiplayer_competition_daily_standings d where d.competition = $1
      union all
      select r.user_id, r.created_at, r.id, r.display_name, r.is_member
      from public.multiplayer_results r
      where r.competition = $1 and r.server_verified is true and r.engine_version >= 2 and r.human_count is null
    ), latest as (
      select distinct on (user_id) user_id, display_name, is_member from activity order by user_id, created_at desc, id desc
    )
    select latest.user_id::text as user_id,
      (coalesce(days.points, 0) + coalesce(legacy.points, 0))::text as total,
      coalesce(days.rooms, 0)::text as rooms_played, latest.display_name, latest.is_member
    from latest
    left join days using (user_id)
    left join legacy using (user_id)
    join public.profiles profile on profile.id = latest.user_id
    where latest.user_id = any(array(select jsonb_array_elements_text($2::text::jsonb))::uuid[])`,
  [competition, JSON.stringify(sqlRows.map((row) => row.user_id))])
  return diffRows(`competition:${competition}`, sqlRows, tableRows, ['total', 'rooms_played', 'display_name', 'is_member'])
}
