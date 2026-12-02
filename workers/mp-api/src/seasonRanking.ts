// The season boards of the read API (issue #1, Phase 2: `/v1/rankings/*`), read from the standings.
//
// Same rows as the RPCs the client calls today, multiplayer_season_ranking (0225) and
// multiplayer_previous_season_ranking (0225), with the same column names, so the client can switch
// transport without a new row parser. What differs, on purpose:
//   * The current board ranks multiplayer_season_standings (0166, kept by the settlement writer),
//     never the results: one indexed scan of about 2,000 rows, no portfolio recompute. Section 4 of
//     docs/multiplayer-refactor-plan.md: no season read may scan the results on a hot path.
//   * The previous board reads the closure snapshot, or the standings of that season while it is
//     not closed yet. It never closes the season: the legacy RPC calls
//     award_multiplayer_season_rewards() on every read; closing is the Settler's job.
//   * Pages are fixed: 20 rows (OVERALL_RANKING_LIMIT of src/overallRanking.ts), pages 0 to 49, so
//     ranks 1 to 1,000 as the RPC's offset cap of 980 allows. A fixed page keeps the edge cache to
//     100 keys per window pair instead of one key per (limit, offset) a caller can invent.
//   * The caller's own row is another route (`/me`), so the pages are the same for everyone and can
//     be cached at the edge. The legacy RPC takes the caller's id as an argument from the client.
//
// Deno-clean (the database test runs it in Deno against the db:verify database): relative imports,
// no Worker or Node API, no npm import.
import { fromMicros, seasonWindowAt, toMicros } from '../../../supabase/functions/_shared/mpScoring/index.ts'
import type { SeasonWindow } from '../../../supabase/functions/_shared/mpScoring/index.ts'

/** The part of postgres.js the reads use (sql.unsafe with $n parameters). */
export interface ReadSql {
  unsafe(query: string, params?: unknown[]): PromiseLike<Record<string, unknown>[]>
}

export const SEASON_PAGE_SIZE = 20
/** Pages 0 to 49: ranks 1 to 1,000. */
export const SEASON_PAGE_COUNT = 50

export type SeasonBoard = 'current' | 'previous'

export type SeasonInfo = {
  key: string
  number: number
  startsAt: string
  endsAt: string
}

/** One row of the board, in the column names of multiplayer_season_ranking. */
export type SeasonRankingRow = {
  rank: number
  user_id: string
  display_name: string
  is_member: boolean
  total_points: number
  titles: number
  rooms_played: number
  families_played: number
  passport_complete: boolean
  season_key: string
  season_ends_at: string
  is_patron: boolean | null
  equipped_frame_key: string | null
  equipped_medal_key: string | null
  /** Current board only, as in the RPCs: null before the draw of the season. */
  series?: string | null
  passport_level: number
  passport_all_competitions: boolean
}

/** The season a board shows at `now` (ms), or null for the previous board of the first season. */
export function boardSeason(board: SeasonBoard, now: number): SeasonInfo | null {
  const current = seasonWindowAt(new Date(now).toISOString())
  if (board === 'current') return seasonInfo(current)
  // multiplayer_previous_season_window (0107:73): the window one microsecond before the current one.
  if (current.seasonNumber <= 1) return null
  return seasonInfo(seasonWindowAt(fromMicros(toMicros(current.seasonStart) - 1n)))
}

function seasonInfo(window: SeasonWindow): SeasonInfo {
  return {
    key: window.seasonKey,
    number: window.seasonNumber,
    startsAt: isoTimestamp(window.seasonStart),
    endsAt: isoTimestamp(window.seasonEnd),
  }
}

/** Every timestamp of the API goes out as Date.prototype.toISOString(). */
function isoTimestamp(value: string): string {
  return new Date(Number(toMicros(value) / 1000n)).toISOString()
}

// The standings ranked in the tie-break order of multiplayer_season_ranking_rows_for_window (0225),
// the order of the index multiplayer_season_standings_rank_idx.
const STANDINGS_RANKED = `
  select row_number() over (
      order by standings.total_points desc, standings.passport_level desc, standings.passport_complete desc,
        standings.families_played desc, standings.titles desc, standings.rooms_played asc,
        standings.display_name asc, standings.user_id asc
    ) as rank,
    standings.user_id, standings.display_name, standings.is_member, standings.total_points,
    standings.titles::bigint as titles, standings.rooms_played::bigint as rooms_played,
    standings.families_played::bigint as families_played, standings.passport_complete,
    standings.passport_level, standings.passport_all_competitions,
    null::timestamptz as season_end
  from public.multiplayer_season_standings standings
  where standings.season_key = $1::text::date`

// The closure snapshot of a season, or its standings while no snapshot exists (the live fallback of
// multiplayer_previous_season_ranking). The snapshot's own rank is the board's rank.
const PREVIOUS_RANKED = `
  with archived as (
    select snapshots.rank, snapshots.user_id, snapshots.display_name, snapshots.is_member,
      snapshots.total_points, snapshots.titles, snapshots.rooms_played, snapshots.families_played,
      snapshots.passport_complete, coalesce(snapshots.passport_level, 0) as passport_level,
      coalesce(snapshots.passport_all_competitions, false) as passport_all_competitions,
      snapshots.season_end
    from public.multiplayer_season_ranking_snapshots snapshots
    where snapshots.season_key = $1::text
  ), live as (${STANDINGS_RANKED}
      and not exists (select 1 from archived)
  )
  select * from archived
  union all
  select * from live`

// One statement per answer. `$1` is the season key, then the page bounds or the user id. The
// loadout goes through mp_api_player_loadout (0243): the reader role has no grant on profiles.
function boardQuery(board: SeasonBoard, filter: string): string {
  const ranked = board === 'current' ? STANDINGS_RANKED : PREVIOUS_RANKED
  const series = board === 'current'
    ? `case when exists (
          select 1 from public.multiplayer_series_assignments drawn_rows
          where drawn_rows.season_key = $1::text and drawn_rows.series in ('A', 'B', 'C')
        ) then coalesce(assignments.series, 'D') end as series`
    : 'null::text as series'
  return `
    with ranked as (${ranked}
    ), picked as (
      select ranked.* from ranked where ${filter}
    )
    select picked.rank::text as rank, picked.user_id::text as user_id, picked.display_name,
      picked.is_member, picked.total_points::text as total_points, picked.titles::text as titles,
      picked.rooms_played::text as rooms_played, picked.families_played::text as families_played,
      picked.passport_complete, picked.passport_level::text as passport_level,
      picked.passport_all_competitions, picked.season_end::text as season_end,
      loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key,
      ${series}
    from picked
    left join lateral public.mp_api_player_loadout(picked.user_id) loadout on true
    left join public.multiplayer_series_assignments assignments
      on assignments.season_key = $1::text and assignments.user_id = picked.user_id
    order by picked.rank`
}

/** One page of a board (page 0 = ranks 1 to 20). */
export async function readSeasonPage(sql: ReadSql, board: SeasonBoard, season: SeasonInfo, page: number): Promise<SeasonRankingRow[]> {
  if (!Number.isSafeInteger(page) || page < 0 || page >= SEASON_PAGE_COUNT) throw new RangeError('season-page')
  const rows = await sql.unsafe(
    boardQuery(board, 'ranked.rank > $2::bigint and ranked.rank <= $2::bigint + $3::bigint'),
    [season.key, String(page * SEASON_PAGE_SIZE), String(SEASON_PAGE_SIZE)],
  )
  return rows.map((row) => seasonRow(row, board, season))
}

/** The row of one player on a board, wherever it ranks; null when the player has none. */
export async function readSeasonRowOf(sql: ReadSql, board: SeasonBoard, season: SeasonInfo, userId: string): Promise<SeasonRankingRow | null> {
  const rows = await sql.unsafe(boardQuery(board, 'ranked.user_id = $2::uuid'), [season.key, userId])
  return rows.length > 0 ? seasonRow(rows[0], board, season) : null
}

function seasonRow(row: Record<string, unknown>, board: SeasonBoard, season: SeasonInfo): SeasonRankingRow {
  const out: SeasonRankingRow = {
    rank: int(row.rank),
    user_id: text(row.user_id),
    display_name: text(row.display_name),
    is_member: row.is_member === true,
    total_points: int(row.total_points),
    titles: int(row.titles),
    rooms_played: int(row.rooms_played),
    families_played: int(row.families_played),
    passport_complete: row.passport_complete === true,
    season_key: season.key,
    // A snapshot keeps the end it was closed with; the standings take the window's.
    season_ends_at: row.season_end == null ? season.endsAt : isoTimestamp(text(row.season_end)),
    is_patron: typeof row.is_patron === 'boolean' ? row.is_patron : null,
    equipped_frame_key: nullableText(row.equipped_frame_key),
    equipped_medal_key: nullableText(row.equipped_medal_key),
    passport_level: int(row.passport_level),
    passport_all_competitions: row.passport_all_competitions === true,
  }
  if (board === 'current') out.series = nullableText(row.series)
  return out
}

function int(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(n)) throw new TypeError('season-row-int')
  return n
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new TypeError('season-row-text')
  return value
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
