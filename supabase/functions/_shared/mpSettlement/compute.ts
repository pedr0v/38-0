// mp-settlement, pure part: the frozen columns of a result and the standings rows of one user.
//
// Nothing here touches a database, so the same code runs in the Edge Functions, in the
// backfill and rescore scripts (Deno) and in the Vitest suite. writer.ts does the SQL.
//
// Frozen scores (Pedro's decision 4, issue #1): when a room settles, each result stores
// (columns frozen_human_rank and frozen_arena_human_rank; StoredResult reads them as human_rank
// and arena_human_rank)
//   human_rank        rank() over (partition by room_id order by final_rank) among the room's
//                     results with engine_version >= 2 and a human count (the competition read;
//                     the season and Weekend reads see the same rows for a server-written room);
//   arena_human_rank  the same rank among the room's Arena-eligible results only (the Arena read
//                     filters on daily_attempt before it ranks, 0131:223);
//   score_points      v4 score times the Weekend multiplier, the raw points of the season,
//                     Passport and Weekend reads;
//   day_sp            the Sao Paulo date of created_at (computed by SQL on write);
//   formula_version   MP_SCORING_FORMULA_VERSION.
// Standings are computed from these frozen ranks, so deleting an account never moves the
// scores of the other players in its rooms. A formula change bumps the version and runs the
// rescore script (scripts/mp-refactor/standings-backfill.ts --rescore).

import {
  MP_SCORING_FORMULA_VERSION,
  PgNumeric,
  arenaSeasonStanding,
  canonicalTimestamp,
  competitionDays,
  dailyStats,
  humanRanks,
  isArenaEligible,
  isSeasonEligible,
  isoWeekStart,
  passActive,
  saoPauloDate,
  seasonRawPoints,
  seasonStanding,
  weekendStanding,
  type ArenaSeasonStanding,
  type CompetitionDay,
  type DailyStat,
  type RankedResult,
  type ScoringResult,
  type SeasonStanding,
  type SeasonWindow,
  type WeekendEventWindow,
  type WeekendStanding,
} from '../mpScoring/index.ts'

export { MP_SCORING_FORMULA_VERSION }

/** A multiplayer_results row as the writer reads it: scoring fields plus the frozen columns. */
export interface StoredResult extends ScoringResult {
  human_rank: number | null
  arena_human_rank: number | null
  /** numeric as text */
  score_points: string | null
  formula_version: number | null
}

export interface FrozenColumns {
  human_rank: number | null
  arena_human_rank: number | null
  /** numeric as text; null when the result has no human_rank. */
  score_points: string | null
}

/** Rows that the competition read ranks (0143:684 ranked_results). */
export function isRankedForCompetition(r: Pick<ScoringResult, 'engine_version' | 'human_count'>): boolean {
  return r.engine_version >= 2 && r.human_count != null
}

/**
 * The frozen columns of every result of one room. `rows` must be all the results of the room
 * that exist (deleted accounts are already gone), each with an id.
 */
export function freezeRoom(rows: ScoringResult[]): Map<string, FrozenColumns> {
  const ranked = rows.filter(isRankedForCompetition)
  const arena = rows.filter(isArenaEligible)
  const ranks = humanRanks(ranked)
  const arenaRanks = humanRanks(arena)
  const frozen = new Map<string, FrozenColumns>()
  for (const row of rows) {
    const humanRank = ranks.get(row.id) ?? null
    frozen.set(row.id, {
      human_rank: humanRank,
      arena_human_rank: arenaRanks.get(row.id) ?? null,
      score_points: humanRank == null ? null : seasonRawPoints({ ...row, human_rank: humanRank }).toString(),
    })
  }
  return frozen
}

// ---------------------------------------------------------------------------------------------
// Settlement payload
// ---------------------------------------------------------------------------------------------

/** One result of the payload, in multiplayer_results column names (no id, no created_at). */
export interface SettlementResultInput {
  user_id: string
  display_name: string
  is_member: boolean
  final_rank: number
  engine_version: number
  server_verified: boolean
  human_count: number
  season_started_at: string
  stars: boolean
  encyclopedia: boolean
  weekend_event_id: string | null
  daily_challenge_key: string | null
  daily_attempt: number | null
  wins: number | null
  draws: number | null
  losses: number | null
  gf: number | null
  ga: number | null
  camp_pts: number | null
  camp_max_pts: number | null
  camp_assists: number | null
  top_scorer: boolean | null
  top_assister: boolean | null
  best_squad: boolean | null
}

export interface SettlementPayload {
  version: 1
  roomId: string
  roomCode: string
  competition: string
  /** numeric(4,2) as text; 1.00 outside the Weekend. */
  weekendPointsMultiplier: string
  /** created_at of the results written by this payload. Not part of the hash. */
  finishedAt: string
  results: SettlementResultInput[]
}

const RESULT_KEYS: Array<keyof SettlementResultInput> = [
  'user_id', 'display_name', 'is_member', 'final_rank', 'engine_version', 'server_verified', 'human_count',
  'season_started_at', 'stars', 'encyclopedia', 'weekend_event_id', 'daily_challenge_key', 'daily_attempt',
  'wins', 'draws', 'losses', 'gf', 'ga', 'camp_pts', 'camp_max_pts', 'camp_assists',
  'top_scorer', 'top_assister', 'best_squad',
]

function nullableInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function nullableBool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/** numeric(4,2) text of a multiplier, clamped to the column check (1.00-3.00). */
export function multiplierText(value: unknown): string {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return '1.00'
  return Math.min(3, Math.max(1, parsed)).toFixed(2)
}

/**
 * The payload of a finished room from the rows that buildMultiplayerResultRows returns.
 * Sorted by user id so the hash does not depend on seat order.
 */
export function settlementPayload(input: {
  roomId: string
  roomCode: string
  competition: string
  weekendPointsMultiplier: unknown
  finishedAt: string
  rows: Array<Record<string, unknown>>
}): SettlementPayload {
  const multiplier = input.competition === 'weekend' ? multiplierText(input.weekendPointsMultiplier) : '1.00'
  const results = input.rows.map((row): SettlementResultInput => ({
    user_id: String(row.user_id),
    display_name: String(row.display_name),
    is_member: row.is_member === true,
    final_rank: Number(row.final_rank),
    engine_version: Number(row.engine_version),
    server_verified: row.server_verified === true,
    human_count: Number(row.human_count),
    season_started_at: canonicalTimestamp(String(row.season_started_at)),
    stars: row.stars === true,
    encyclopedia: row.encyclopedia === true,
    weekend_event_id: typeof row.weekend_event_id === 'string' ? row.weekend_event_id : null,
    daily_challenge_key: typeof row.daily_challenge_key === 'string' ? row.daily_challenge_key : null,
    daily_attempt: nullableInt(row.daily_attempt),
    wins: nullableInt(row.wins),
    draws: nullableInt(row.draws),
    losses: nullableInt(row.losses),
    gf: nullableInt(row.gf),
    ga: nullableInt(row.ga),
    camp_pts: nullableInt(row.camp_pts),
    camp_max_pts: nullableInt(row.camp_max_pts),
    camp_assists: nullableInt(row.camp_assists),
    top_scorer: nullableBool(row.top_scorer),
    top_assister: nullableBool(row.top_assister),
    best_squad: nullableBool(row.best_squad),
  })).sort((left, right) => (left.user_id < right.user_id ? -1 : left.user_id > right.user_id ? 1 : 0))
  return {
    version: 1,
    roomId: input.roomId,
    roomCode: input.roomCode,
    competition: input.competition,
    weekendPointsMultiplier: multiplier,
    finishedAt: canonicalTimestamp(input.finishedAt),
    results,
  }
}

/** Canonical JSON of the frozen part of the payload: fixed key order, no finishedAt. */
export function payloadHashInput(payload: SettlementPayload): string {
  return JSON.stringify([
    payload.version,
    payload.roomId,
    payload.roomCode,
    payload.competition,
    payload.weekendPointsMultiplier,
    payload.results.map((result) => RESULT_KEYS.map((key) => result[key] ?? null)),
  ])
}

/** sha256 hex of payloadHashInput. */
export async function payloadHash(payload: SettlementPayload): Promise<string> {
  const bytes = new TextEncoder().encode(payloadHashInput(payload))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// ---------------------------------------------------------------------------------------------
// Standings keys and rows
// ---------------------------------------------------------------------------------------------

export type StandingsKey =
  | { kind: 'season'; window: SeasonWindow }
  | { kind: 'arena'; window: SeasonWindow }
  | { kind: 'weekend'; event: WeekendEventWindow }
  | { kind: 'day'; daySp: string }
  | { kind: 'competition'; competition: string; weekStart: string }

export function standingsKeyId(key: StandingsKey): string {
  switch (key.kind) {
    case 'season': return `season:${key.window.seasonKey}`
    case 'arena': return `arena:${key.window.seasonKey}`
    case 'weekend': return `weekend:${key.event.id}`
    case 'day': return `day:${key.daySp}`
    case 'competition': return `competition:${key.competition}:${key.weekStart}`
  }
}

/** The result as a RankedResult with its frozen rank. Throws when the rank was never frozen. */
function ranked(r: StoredResult, rank: number | null): RankedResult {
  if (rank == null) throw new Error(`mp-settlement-unfrozen-result: ${r.id}`)
  return { ...r, human_rank: rank }
}

function byUser<T extends { user_id: string }>(rows: T[]): Map<string, T[]> {
  const users = new Map<string, T[]>()
  for (const row of rows) {
    const list = users.get(row.user_id) ?? []
    list.push(row)
    users.set(row.user_id, list)
  }
  return users
}

export interface UserStanding<T> {
  userId: string
  /** The size of the user's snapshot for this key; the upsert guard compares it. */
  resultsCounted: number
  standing: T
}

/** Results of the snapshot that need frozen columns before a standings computation. */
export function unfrozenResults(snapshot: StoredResult[]): StoredResult[] {
  return snapshot.filter((r) => r.formula_version == null && isRankedForCompetition(r))
}

/**
 * Season standings (with families) of every user in the snapshot. The snapshot holds the results
 * of those users inside the window that the season reads: the season-eligible ones (4+ humans),
 * which score, and the rooms with 2 or 3 humans, which only give Passport miles (0225).
 *
 * `resultsCounted` counts the results that the standing reads. Until season 6 those are the
 * season-eligible ones, as before the miles: a room with 2 or 3 humans does not enter the count.
 * In a season of the miles such a room gives miles, and the miles move the level and the total, so
 * it counts too: the upsert guard writes a row only when the count grows, and a count that left
 * the room out would keep the miles of the row behind until the next room with 4+ humans.
 */
export function seasonStandings(snapshot: StoredResult[], window: SeasonWindow): Array<UserStanding<SeasonStanding>> {
  const out: Array<UserStanding<SeasonStanding>> = []
  const miles = passActive(window.seasonStart)
  for (const [userId, rows] of byUser(snapshot)) {
    const eligible = rows.filter(isSeasonEligible)
    const standing = seasonStanding(eligible.map((r) => ranked(r, r.human_rank)), window, rows)
    if (standing) out.push({ userId, resultsCounted: miles ? rows.length : eligible.length, standing })
  }
  return out
}

/** Arena season standings; the snapshot holds the Arena results of the users in the window. */
export function arenaStandings(snapshot: StoredResult[], window: SeasonWindow): Array<UserStanding<ArenaSeasonStanding>> {
  const out: Array<UserStanding<ArenaSeasonStanding>> = []
  for (const [userId, rows] of byUser(snapshot)) {
    const eligible = rows.filter(isArenaEligible)
    const standing = arenaSeasonStanding(eligible.map((r) => ranked(r, r.arena_human_rank)), window)
    if (standing) out.push({ userId, resultsCounted: rows.length, standing })
  }
  return out
}

/** Weekend standings; the snapshot holds the users' results with this weekend_event_id. */
export function weekendStandings(snapshot: StoredResult[], event: WeekendEventWindow): Array<UserStanding<WeekendStanding>> {
  const out: Array<UserStanding<WeekendStanding>> = []
  for (const [userId, rows] of byUser(snapshot)) {
    const standing = weekendStanding(rows.filter(isSeasonEligible).map((r) => ranked(r, r.human_rank)), event)
    if (standing) out.push({ userId, resultsCounted: rows.length, standing })
  }
  return out
}

/** Goals and assists of one Sao Paulo day; the snapshot holds the users' results of that day. */
export function dayStandings(snapshot: StoredResult[], daySp: string): Array<UserStanding<DailyStat>> {
  const out: Array<UserStanding<DailyStat>> = []
  for (const [userId, rows] of byUser(snapshot)) {
    const inDay = rows.filter((r) => saoPauloDate(r.created_at) === daySp)
    const day = dailyStats(inDay).find((stat) => stat.daySp === daySp)
    if (day) out.push({ userId, resultsCounted: inDay.length, standing: day })
  }
  return out
}

/**
 * Competition days of one Sao Paulo ISO week. A result's weight depends on its rank inside the
 * week, so every day row of the week is rewritten with the week's snapshot size.
 */
export function competitionWeekStandings(snapshot: StoredResult[], competition: string, weekStart: string): Array<UserStanding<CompetitionDay[]>> {
  const out: Array<UserStanding<CompetitionDay[]>> = []
  for (const [userId, rows] of byUser(snapshot)) {
    const inWeek = rows.filter((r) => r.competition === competition && isoWeekStart(saoPauloDate(r.created_at)) === weekStart)
    const days = competitionDays(inWeek.map((r) => ({ ...r, human_rank: r.human_rank })), competition)
    if (days.length > 0) out.push({ userId, resultsCounted: inWeek.length, standing: days })
  }
  return out
}

/** The standings keys that a set of results touches. */
export function standingsKeysForResults(
  results: Array<Pick<ScoringResult, 'created_at' | 'season_started_at' | 'competition' | 'weekend_event_id' | 'daily_challenge_key'>>,
  seasonWindowAt: (at: string) => SeasonWindow,
  weekendEvents: Map<string, WeekendEventWindow>,
): StandingsKey[] {
  const keys = new Map<string, StandingsKey>()
  const add = (key: StandingsKey) => keys.set(standingsKeyId(key), key)
  for (const r of results) {
    const window = seasonWindowAt(r.season_started_at ?? r.created_at)
    add({ kind: 'season', window })
    if (r.daily_challenge_key != null) add({ kind: 'arena', window })
    if (r.weekend_event_id != null) {
      const event = weekendEvents.get(r.weekend_event_id)
      if (event) add({ kind: 'weekend', event })
    }
    const daySp = saoPauloDate(r.created_at)
    add({ kind: 'day', daySp })
    add({ kind: 'competition', competition: r.competition, weekStart: isoWeekStart(daySp) })
  }
  return [...keys.values()]
}

/** True when the stored score_points still matches the current formula (drift check). */
export function scoreMatchesFormula(r: StoredResult): boolean {
  if (r.score_points == null || r.human_rank == null || r.formula_version !== MP_SCORING_FORMULA_VERSION) return true
  return seasonRawPoints({ ...r, human_rank: r.human_rank }).eq(PgNumeric.of(r.score_points))
}
