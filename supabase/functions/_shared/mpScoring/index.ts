// mp-scoring: exact TypeScript port of the multiplayer scoring SQL.
//
// Every function names the SQL it ports. All arithmetic goes through PgNumeric, which copies the
// PostgreSQL 17 numeric algorithms, so totals, floors and ties match the SQL digit for digit.
// The golden fixtures in tests/fixtures/mp-scoring/ come from the SQL functions themselves
// (scripts/mp-refactor/generate-scoring-fixtures.mjs) and guard the port.
//
// Timestamps: every public function accepts any timestamptz text (Postgres `2026-10-19
// 03:00:00+00`, PostgREST `2026-10-19T03:00:00+00:00`, JS ISO with 3 fraction digits) and
// normalizes it with canonicalTimestamp to UTC with microseconds, `YYYY-MM-DDTHH:MM:SS.ffffffZ`,
// which sorts as text exactly like timestamptz. Anything else throws. Returned timestamps are
// canonical. Ids are lowercase UUID strings; they sort as text like the uuid type.
//
// human_rank depends on each read's WHERE clause, so each read has its own ranking helper
// (seasonRankedResults, arenaRankedResults, weekendRankedResults, competitionRankedResults).

import { PgNumeric, greatest, least, sum } from './pgNumeric.ts'
import { multiplayerPassportFamily } from '../multiplayerEuropeanLeagues.ts'
import { PASSPORT_BONUS_EXCLUDED_FAMILIES, isPassportBonusExcludedFamily } from '../multiplayerPassportBonus.ts'
import { PASS_RULES, passBonus, passLevel, passPageStamps, passRequiresFamily, PASS_REQUIRED_FAMILIES } from '../multiplayerPassMiles.ts'

export { PgNumeric, greatest, least, sum }
/** Pages that have stamps but do not count toward the x1.10 Passport bonus (0203, 0210). */
export { PASSPORT_BONUS_EXCLUDED_FAMILIES }

/** Bumped by the rescore script when a formula changes. Stored on results and standings rows. */
export const MP_SCORING_FORMULA_VERSION = 1

/** The Passport pages, in the page order of multiplayer_passport_status (0210). */
export const PASSPORT_FAMILIES = [
  'worldcup', 'worldcup2026',
  'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
  'english', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls',
  'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'sudamericana', 'weekend',
] as const

/** The result fields that scoring reads. Names follow the multiplayer_results columns. */
export interface ScoringResult {
  id: string
  room_id: string
  user_id: string
  created_at: string
  season_started_at: string | null
  /** From multiplayer_result_season_moves; only the Weekend ranking reads it. */
  original_season_started_at?: string | null
  competition: string
  display_name: string
  is_member: boolean
  final_rank: number
  /** Generated legacy column multiplayer_result_points(final_rank). */
  points?: number | null
  engine_version: number
  server_verified: boolean
  human_count: number | null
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
  stars: boolean
  encyclopedia: boolean
  daily_challenge_key: string | null
  daily_attempt: number | null
  weekend_event_id: string | null
  /** numeric(4,2) as text, e.g. "1.50". */
  weekend_points_multiplier: string
}

export interface RankedResult extends ScoringResult {
  human_rank: number
}

const N = (value: string | number | bigint) => PgNumeric.of(value)
const ZERO = N(0)
const ONE = N(1)

// ---------------------------------------------------------------------------------------------
// Per-result scores
// ---------------------------------------------------------------------------------------------

/** multiplayer_result_points(final_rank) (0031:73). STRICT: null in, null out. */
export function resultPoints(rank: number | null): number | null {
  if (rank == null) return null
  if (rank === 1) return 5
  if (rank === 2) return 3
  if (rank >= 3 && rank <= 4) return 1
  return 0
}

/**
 * rank() over (partition by room_id order by final_rank) for one room's rows. Rows with the same
 * final_rank share a rank; the next rank skips. The caller passes only the rows that the SQL
 * window sees (same room, same eligibility filter).
 */
export function humanRanks<T extends { id: string; final_rank: number }>(rows: T[]): Map<string, number> {
  const ranks = new Map<string, number>()
  for (const row of rows) {
    let better = 0
    for (const other of rows) if (other.final_rank < row.final_rank) better++
    ranks.set(row.id, better + 1)
  }
  return ranks
}

interface CampaignFactors {
  humanFactor: PgNumeric
  qualityMultiplier: PgNumeric
  aproveitamento: PgNumeric | null
}

// The `factors` lateral of multiplayer_campaign_result_score (0144:44-76).
function campaignFactors(
  humanCount: number,
  r: Pick<ScoringResult, 'wins' | 'draws' | 'losses' | 'gf' | 'ga' | 'camp_pts' | 'camp_max_pts'>,
): CampaignFactors {
  const humanFactor = N(Math.min(humanCount - 1, 19)).div(N(19))
    .add(N('0.5').mul(N(Math.max(humanCount - 20, 0))).div(N(28)))
  let qualityMultiplier: PgNumeric
  if (r.camp_pts == null || r.camp_max_pts == null || r.camp_max_pts <= 0
    || r.wins == null || r.draws == null || r.losses == null || r.gf == null || r.ga == null
    || r.wins + r.draws + r.losses <= 0) {
    qualityMultiplier = ONE
  } else {
    const ratio = least(greatest(N(r.camp_pts).div(N(r.camp_max_pts)), ZERO), ONE)!
    const goalDiff = least(greatest(
      N(r.gf - r.ga).div(N(r.wins + r.draws + r.losses)),
      N('1.5').neg(),
    ), N('1.5'))!
    qualityMultiplier = N('0.85')
      .add(N('0.25').mul(ratio))
      .add(N('0.03').mul(goalDiff).div(N('1.5')))
  }
  const aproveitamento = r.camp_pts == null || r.camp_max_pts == null || r.camp_max_pts <= 0
    ? null
    : least(greatest(N(r.camp_pts).div(N(r.camp_max_pts)), ZERO), ONE)
  return { humanFactor, qualityMultiplier, aproveitamento }
}

function campaignBody(
  basePoints: PgNumeric,
  factors: CampaignFactors,
  finalRank: number,
  finishBonus: 'v4' | 'v3',
  r: Pick<ScoringResult, 'wins' | 'draws' | 'losses' | 'top_scorer' | 'top_assister' | 'best_squad'>,
): PgNumeric {
  let finish: PgNumeric
  const played = (r.wins ?? 0) + (r.draws ?? 0) + (r.losses ?? 0)
  const unbeaten = finishBonus === 'v4' ? (r.losses ?? 0) === 0 : r.losses === 0
  if (factors.aproveitamento != null && factors.aproveitamento.eq(ONE) && finalRank === 1) finish = N('1.20')
  else if (unbeaten && played > 0) finish = N('1.05')
  else finish = ONE
  return basePoints.mul(N(30)).mul(factors.humanFactor).mul(factors.qualityMultiplier).mul(finish)
    .add(r.top_scorer === true ? N(4).mul(factors.humanFactor) : ZERO)
    .add(r.top_assister === true ? N(3).mul(factors.humanFactor) : ZERO)
    .add(r.best_squad === true ? N(2).mul(factors.humanFactor) : ZERO)
}

/** multiplayer_campaign_result_score (0144:5). */
export function campaignResultScore(
  humanRank: number | null,
  humanCount: number | null,
  r: Pick<ScoringResult, 'final_rank' | 'wins' | 'draws' | 'losses' | 'gf' | 'ga' | 'camp_pts' | 'camp_max_pts' | 'top_scorer' | 'top_assister' | 'best_squad'>,
  placementFloor: PgNumeric,
): PgNumeric {
  const base = greatest(N(resultPoints(Math.max(humanRank ?? 1, 1))!), placementFloor)!
  return campaignBody(base, campaignFactors(humanCount ?? 0, r), r.final_rank, 'v4', r)
}

/** multiplayer_v4_result_score (0144:81): Passport, season and Weekend scale (floor 0.25). */
export function v4ResultScore(humanRank: number | null, humanCount: number | null, r: Parameters<typeof campaignResultScore>[2]): PgNumeric {
  return campaignResultScore(humanRank, humanCount, r, N('0.25'))
}

/** multiplayer_arena_result_score (0144:105): classic Arena scale (floor 0). */
export function arenaResultScore(humanRank: number | null, humanCount: number | null, r: Parameters<typeof campaignResultScore>[2]): PgNumeric {
  return campaignResultScore(humanRank, humanCount, r, N(0))
}

/** v4 score times the Weekend multiplier: the `raw_points` of every season and Weekend read. */
export function seasonRawPoints(r: RankedResult): PgNumeric {
  return v4ResultScore(r.human_rank, r.human_count, r).mul(N(r.weekend_points_multiplier))
}

/** Arena stars of one result (arena rows, 0131/0144). */
export function arenaResultStars(humanRank: number, humanCount: number): number {
  return 1 + (humanRank <= Math.ceil(humanCount / 2) ? 1 : 0) + (humanRank === 1 ? 1 : 0)
}

// ---------------------------------------------------------------------------------------------
// Portfolios
// ---------------------------------------------------------------------------------------------

export interface PortfolioResult {
  contributionPoints: PgNumeric
  normalCompleted: boolean
  encyclopediaCompleted: boolean
  starsCompleted: boolean
}

const POWER_CACHE = new Map<string, PgNumeric>()
function power(base: string, exponent: number): PgNumeric {
  const key = `${base}^${exponent}`
  let value = POWER_CACHE.get(key)
  if (!value) {
    value = N(base).powInt(N(exponent))
    if (POWER_CACHE.size < 20_000) POWER_CACHE.set(key, value)
  }
  return value
}

/** multiplayer_decay_portfolio (0084:29). */
export function decayPortfolio(scores: Array<PgNumeric | null>, stars: Array<boolean | null>, encyclopedia: Array<boolean | null>): PortfolioResult {
  if (scores.length !== stars.length || scores.length !== encyclopedia.length) {
    throw new Error('multiplayer-decay-array-mismatch')
  }
  let modeCount = 0
  let normalCount = 0
  let normalTotal = ZERO
  let bestTotals: Array<PgNumeric | null> = [ZERO]
  for (let index = 0; index < scores.length; index++) {
    const score = greatest(scores[index] ?? ZERO, ZERO)!
    const isStars = stars[index] ?? false
    const isEncyclopedia = encyclopedia[index] ?? false
    if (!isStars && !isEncyclopedia) {
      normalTotal = normalTotal.add(score.mul(power('0.75', normalCount)))
      normalCount++
      continue
    }
    const nextTotals: Array<PgNumeric | null> = new Array(modeCount + 2).fill(null)
    for (let encyclopediaCount = 0; encyclopediaCount <= modeCount; encyclopediaCount++) {
      const currentTotal = bestTotals[encyclopediaCount]
      if (currentTotal == null) continue
      const starsCount = modeCount - encyclopediaCount
      if (isEncyclopedia) {
        const candidate = currentTotal.add(score.mul(power('0.75', encyclopediaCount)))
        const slot = nextTotals[encyclopediaCount + 1]
        if (slot == null || candidate.gt(slot)) nextTotals[encyclopediaCount + 1] = candidate
      }
      if (isStars) {
        const candidate = currentTotal.add(score.mul(power('0.75', starsCount)))
        const slot = nextTotals[encyclopediaCount]
        if (slot == null || candidate.gt(slot)) nextTotals[encyclopediaCount] = candidate
      }
    }
    bestTotals = nextTotals
    modeCount++
  }
  let bestModeTotal: PgNumeric | null = null
  let bestEncyclopediaCount = 0
  let bestCoverage = -1
  for (let encyclopediaCount = 0; encyclopediaCount <= modeCount; encyclopediaCount++) {
    const currentTotal = bestTotals[encyclopediaCount]
    if (currentTotal == null) continue
    const starsCount = modeCount - encyclopediaCount
    const coverage = (encyclopediaCount > 0 ? 1 : 0) + (starsCount > 0 ? 1 : 0)
    if (bestModeTotal == null || currentTotal.gt(bestModeTotal)
      || (currentTotal.eq(bestModeTotal) && coverage > bestCoverage)) {
      bestModeTotal = currentTotal
      bestEncyclopediaCount = encyclopediaCount
      bestCoverage = coverage
    }
  }
  return {
    contributionPoints: normalTotal.add(bestModeTotal ?? ZERO),
    normalCompleted: normalCount > 0,
    encyclopediaCompleted: bestEncyclopediaCount > 0,
    starsCompleted: modeCount - bestEncyclopediaCount > 0,
  }
}

/** Season 5 starts here; from then a Weekend result fills any Passport lane (0164). */
export const WEEKEND_WILDCARD_FROM = '2026-10-19T03:00:00.000000Z'

/** multiplayer_family_portfolio (0164:21). */
export function familyPortfolio(
  family: string,
  scores: Array<PgNumeric | null>,
  stars: Array<boolean | null>,
  encyclopedia: Array<boolean | null>,
  seasonStart: string | null,
): PortfolioResult {
  const decay = decayPortfolio(scores, stars, encyclopedia)
  if (family !== 'weekend' || seasonStart == null || canonicalTimestamp(seasonStart) < WEEKEND_WILDCARD_FROM) return decay
  const sorted = scores.map((score) => greatest(score ?? ZERO, ZERO)!).sort((left, right) => right.cmp(left))
  let wildcardTotal = ZERO
  sorted.forEach((score, index) => {
    wildcardTotal = wildcardTotal.add(score.mul(power('0.75', Math.trunc(index / 3))))
  })
  const contributionPoints = greatest(decay.contributionPoints, wildcardTotal)!
  const stampTarget = Math.min(scores.length, 3)
  let { normalCompleted, encyclopediaCompleted, starsCompleted } = decay
  let stampCount = Number(normalCompleted) + Number(encyclopediaCompleted) + Number(starsCompleted)
  if (stampCount < stampTarget && !normalCompleted) {
    normalCompleted = true
    stampCount++
  }
  if (stampCount < stampTarget && !encyclopediaCompleted) {
    encyclopediaCompleted = true
    stampCount++
  }
  if (stampCount < stampTarget && !starsCompleted) starsCompleted = true
  return { contributionPoints, normalCompleted, encyclopediaCompleted, starsCompleted }
}

// ---------------------------------------------------------------------------------------------
// Time helpers
// ---------------------------------------------------------------------------------------------

const MICROS_PER_DAY = 86_400_000_000n

// Every timestamptz text that Postgres, PostgREST or JS produce: `T` or space, 0-6 fraction
// digits, `Z` or an offset written `+HH`, `+HHMM` or `+HH:MM`.
const TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:([Zz])|([+-])(\d{2})(?::?(\d{2}))?)$/
const CANONICAL_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/

/** Parse any timestamptz text (see TIMESTAMP_PATTERN) to epoch µs. Throws on anything else. */
export function toMicros(timestamp: string): bigint {
  const match = TIMESTAMP_PATTERN.exec(timestamp)
  if (!match) throw new Error(`mp-scoring-bad-timestamp: ${timestamp}`)
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number)
  const millis = Date.UTC(year, month - 1, day, hour, minute, second)
  const check = new Date(millis)
  if (!Number.isFinite(millis) || check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute
    || check.getUTCSeconds() !== second) {
    throw new Error(`mp-scoring-bad-timestamp: ${timestamp}`)
  }
  const offsetMinutes = match[8] ? 0 : (match[9] === '-' ? -1 : 1) * (Number(match[10]) * 60 + Number(match[11] ?? '0'))
  const fraction = BigInt((match[7] ?? '').padEnd(6, '0'))
  return (BigInt(millis) - BigInt(offsetMinutes) * 60_000n) * 1000n + fraction
}

export function fromMicros(micros: bigint): string {
  const millis = micros / 1000n - (micros % 1000n < 0n ? 1n : 0n)
  const fraction = micros - millis * 1000n
  const iso = new Date(Number(millis)).toISOString() // YYYY-MM-DDTHH:MM:SS.mmmZ
  return `${iso.slice(0, 23)}${fraction.toString().padStart(3, '0')}Z`
}

/**
 * Normalize any timestamptz text to the canonical sortable form `YYYY-MM-DDTHH:MM:SS.ffffffZ`.
 * Every public function of this module normalizes the timestamps it receives, so callers can
 * pass what Postgres (`2026-10-19 03:00:00+00`) or PostgREST (`2026-10-19T03:00:00+00:00`)
 * return. Timestamps that the module returns are canonical.
 */
export function canonicalTimestamp(timestamp: string): string {
  if (CANONICAL_PATTERN.test(timestamp)) return timestamp
  return fromMicros(toMicros(timestamp))
}

function canonicalOrNull(timestamp: string | null | undefined): string | null {
  return timestamp == null ? null : canonicalTimestamp(timestamp)
}

/** A copy of the result with canonical timestamps; the standings compare them as text. */
function withCanonicalTimestamps<T extends Pick<ScoringResult, 'created_at' | 'season_started_at' | 'original_season_started_at'>>(r: T): T {
  if (CANONICAL_PATTERN.test(r.created_at)
    && (r.season_started_at == null || CANONICAL_PATTERN.test(r.season_started_at))
    && (r.original_season_started_at == null || CANONICAL_PATTERN.test(r.original_season_started_at))) return r
  const copy = { ...r, created_at: canonicalTimestamp(r.created_at), season_started_at: canonicalOrNull(r.season_started_at) }
  if (r.original_season_started_at !== undefined) copy.original_season_started_at = canonicalOrNull(r.original_season_started_at)
  return copy
}

function canonicalWindow<T extends Pick<SeasonWindow, 'seasonStart' | 'seasonEnd'>>(window: T): T {
  return { ...window, seasonStart: canonicalTimestamp(window.seasonStart), seasonEnd: canonicalTimestamp(window.seasonEnd) }
}

const SAO_PAULO_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** (ts at time zone 'America/Sao_Paulo')::date as YYYY-MM-DD. */
export function saoPauloDate(timestamp: string): string {
  const micros = toMicros(timestamp)
  const millis = Number(micros / 1000n - (micros % 1000n < 0n ? 1n : 0n))
  return SAO_PAULO_DATE.format(new Date(millis))
}

/** date_trunc('week', day) for a YYYY-MM-DD date: the Monday on or before it. */
export function isoWeekStart(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  const weekday = (date.getUTCDay() + 6) % 7
  date.setUTCDate(date.getUTCDate() - weekday)
  return date.toISOString().slice(0, 10)
}

export interface SeasonWindow {
  seasonStart: string
  seasonEnd: string
  seasonKey: string
  seasonNumber: number
}

const LEGACY_START = toMicros('2026-08-06T18:29:39Z')
const MIDNIGHT_ANCHOR = toMicros('2026-08-22T03:00:00Z')
const S3_ANCHOR = toMicros('2026-09-06T03:00:00Z')
const S4_ANCHOR = toMicros('2026-09-27T03:00:00Z')
const S5_ANCHOR = toMicros('2026-10-19T03:00:00Z')

function floorDiv(left: bigint, right: bigint): bigint {
  const quotient = left / right
  return left % right !== 0n && (left < 0n) !== (right < 0n) ? quotient - 1n : quotient
}

/** multiplayer_season_window_at (0154:17). */
export function seasonWindowAt(at: string | null): SeasonWindow {
  const requested = at == null ? LEGACY_START : toMicros(at)
  let start: bigint
  let number: number
  if (requested < MIDNIGHT_ANCHOR) {
    start = LEGACY_START
    number = 1
  } else if (requested >= S5_ANCHOR) {
    const periods = floorDiv(requested - S5_ANCHOR, 21n * MICROS_PER_DAY)
    start = S5_ANCHOR + periods * 21n * MICROS_PER_DAY
    number = 5 + Number(periods)
  } else if (requested >= S4_ANCHOR) {
    start = S4_ANCHOR
    number = 4
  } else if (requested >= S3_ANCHOR) {
    start = S3_ANCHOR
    number = 3
  } else {
    const periods = floorDiv(requested - MIDNIGHT_ANCHOR, 15n * MICROS_PER_DAY)
    start = MIDNIGHT_ANCHOR + periods * 15n * MICROS_PER_DAY
    number = 2 + Number(periods)
  }
  let end: bigint
  if (number === 1) end = MIDNIGHT_ANCHOR
  else if (number === 2) end = start + 15n * MICROS_PER_DAY
  else if (number === 4) end = S5_ANCHOR
  else end = start + 21n * MICROS_PER_DAY
  const startText = fromMicros(start)
  return { seasonStart: startText, seasonEnd: fromMicros(end), seasonKey: saoPauloDate(startText), seasonNumber: number }
}

/** coalesce(season_started_at, created_at): the season of a result, canonical. */
export function resultSeasonStart(r: Pick<ScoringResult, 'season_started_at' | 'created_at'>): string {
  return canonicalTimestamp(r.season_started_at ?? r.created_at)
}

// ---------------------------------------------------------------------------------------------
// Eligibility (the WHERE clauses of the ranking SQL)
// ---------------------------------------------------------------------------------------------

/** server_verified, engine_version >= 2, human_count >= 4: the base filter of season reads. */
export function isSeasonEligible(r: Pick<ScoringResult, 'server_verified' | 'engine_version' | 'human_count'>): boolean {
  return r.server_verified === true && r.engine_version >= 2 && r.human_count != null && r.human_count >= 4
}

export function isArenaEligible(r: ScoringResult): boolean {
  return isSeasonEligible(r) && r.daily_challenge_key != null
    && r.daily_attempt != null && r.daily_attempt >= 1 && r.daily_attempt <= 5
}

/** start <= timestamp < end, on timestamptz values in any accepted text form. */
export function inWindow(timestamp: string, start: string, end: string): boolean {
  const at = canonicalTimestamp(timestamp)
  return at >= canonicalTimestamp(start) && at < canonicalTimestamp(end)
}

/** Order used for array_agg in the portfolios: raw desc, created_at asc, id asc. Canonical input. */
function byRawThenAge(left: { raw: PgNumeric; created_at: string; id: string }, right: { raw: PgNumeric; created_at: string; id: string }): number {
  const raw = right.raw.cmp(left.raw)
  if (raw !== 0) return raw
  if (left.created_at !== right.created_at) return left.created_at < right.created_at ? -1 : 1
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

/** Latest row by created_at desc, id desc (the latest_profile CTEs). */
export function latestRow<T extends { created_at: string; id: string }>(rows: T[]): T | null {
  let latest: T | null = null
  let latestAt = ''
  for (const row of rows) {
    const at = canonicalTimestamp(row.created_at)
    if (latest == null || at > latestAt || (at === latestAt && row.id > latest.id)) {
      latest = row
      latestAt = at
    }
  }
  return latest
}

// ---------------------------------------------------------------------------------------------
// human_rank per read: rank() over (partition by room_id order by final_rank) inside each read's
// WHERE clause. Pass every result of the rooms involved (all users): a rank depends on the other
// rows of its room.
// ---------------------------------------------------------------------------------------------

/** The rows that `include` keeps, each with its human_rank among the kept rows of its room. */
export function rankRooms<T extends ScoringResult>(results: T[], include: (r: T) => boolean): Array<T & { human_rank: number }> {
  const byRoom = new Map<string, T[]>()
  for (const r of results) {
    if (!include(r)) continue
    const list = byRoom.get(r.room_id) ?? []
    list.push(r)
    byRoom.set(r.room_id, list)
  }
  const ranked: Array<T & { human_rank: number }> = []
  for (const rows of byRoom.values()) {
    const ranks = humanRanks(rows)
    for (const row of rows) ranked.push({ ...row, human_rank: ranks.get(row.id)! })
  }
  return ranked
}

/** ranked_results of the season reads (season portfolio rows, passport status, totals at). */
export function seasonRankedResults<T extends ScoringResult>(results: T[], window: Pick<SeasonWindow, 'seasonStart' | 'seasonEnd'>): Array<T & { human_rank: number }> {
  const w = canonicalWindow(window)
  return rankRooms(results.map(withCanonicalTimestamps), (r) => isSeasonEligible(r)
    && inWindow(resultSeasonStart(r), w.seasonStart, w.seasonEnd))
}

/** ranked_results of multiplayer_arena_ranking_rows_for_window. */
export function arenaRankedResults<T extends ScoringResult>(results: T[], window: Pick<SeasonWindow, 'seasonStart' | 'seasonEnd'>): Array<T & { human_rank: number }> {
  const w = canonicalWindow(window)
  return rankRooms(results.map(withCanonicalTimestamps), (r) => isArenaEligible(r)
    && inWindow(resultSeasonStart(r), w.seasonStart, w.seasonEnd))
}

export interface WeekendEventWindow {
  id: string
  startsAt: string
  endsAt: string
}

/** The WHERE clause of weekend_league_ranking: the event's Weekend rooms, by original start. */
export function isWeekendEventResult(r: ScoringResult, event: WeekendEventWindow): boolean {
  if (r.weekend_event_id !== event.id || r.competition !== 'weekend' || !isSeasonEligible(r)) return false
  const start = r.original_season_started_at ?? r.season_started_at
  return start != null && inWindow(start, event.startsAt, event.endsAt)
}

/** ranked of weekend_league_ranking. */
export function weekendRankedResults<T extends ScoringResult>(results: T[], event: WeekendEventWindow): Array<T & { human_rank: number }> {
  return rankRooms(results.map(withCanonicalTimestamps), (r) => isWeekendEventResult(r, event))
}

/** Legacy rows of the competition ranking (human_count null): least(sum(points), 50), 'all' only. */
export function isLegacyCompetitionResult(r: Pick<ScoringResult, 'server_verified' | 'engine_version' | 'human_count'>): boolean {
  return r.server_verified === true && r.engine_version >= 2 && r.human_count == null
}

/** A competition row: ranked when the read ranks it, human_rank null for the legacy rows. */
export type CompetitionResult = ScoringResult & { human_rank: number | null }

/**
 * Every row that multiplayer_competition_ranking reads for one competition. The rank partition
 * holds every engine >= 2 row with a human count, verified or not (ranked_results); the legacy
 * rows (human_count null) come back unranked.
 */
export function competitionRankedResults<T extends ScoringResult>(results: T[], competition: string): Array<T & { human_rank: number | null }> {
  const own = results.map(withCanonicalTimestamps).filter((r) => r.competition === competition)
  const ranked: Array<T & { human_rank: number | null }> = rankRooms(own, (r) => r.engine_version >= 2 && r.human_count != null)
  for (const r of own) if (isLegacyCompetitionResult(r)) ranked.push({ ...r, human_rank: null })
  return ranked
}

// ---------------------------------------------------------------------------------------------
// Standings computations (one user, one key)
// ---------------------------------------------------------------------------------------------

export interface FamilyStanding {
  family: string
  /** floor(contribution_points) */
  familyPoints: number
  contributionPoints: PgNumeric
  bestPoints: number
  secondPoints: number
  thirdPoints: number
  roomsPlayed: number
  titles: number
  normalCompleted: boolean
  encyclopediaCompleted: boolean
  starsCompleted: boolean
  mastered: boolean
}

export interface SeasonStanding {
  seasonKey: string
  totalPoints: number
  titles: number
  roomsPlayed: number
  familiesPlayed: number
  /** Until season 6: the 36 stamps of the bonus pages. From season 7 (the miles): level 30. */
  passportComplete: boolean
  /** Miles of the season; 0 before season 7. */
  passportMiles: number
  /** Level of the miles (0 to 30); 0 before season 7. */
  passportLevel: number
  /** "Passaporte completo": every required competition of the season played; false before season 7. */
  passportAllCompetitions: boolean
  displayName: string
  isMember: boolean
  resultsCounted: number
  families: FamilyStanding[]
}

/** Required mastered families outside PASSPORT_BONUS_EXCLUDED_FAMILIES for the Passport bonus (0164:244-247). */
export function requiredPassportFamilies(seasonStart: string): number {
  return canonicalTimestamp(seasonStart) < '2026-09-06T03:00:00.000000Z' ? 10 : 12
}

// ---------------------------------------------------------------------------------------------
// Passport miles (multiplayer_pass_rows_for_users, 0225)
// ---------------------------------------------------------------------------------------------

const MICROS_PER_WEEK = 7n * MICROS_PER_DAY

/** multiplayer_pass_starts_at(): the start of season 7 in the season calendar, canonical. */
export function passStartsAt(): string {
  let window = seasonWindowAt('2026-10-19T03:00:00Z')
  for (let step = 0; step < 10 && window.seasonNumber < 7; step++) window = seasonWindowAt(window.seasonEnd)
  if (window.seasonNumber !== 7) throw new Error('mp-scoring-no-season-7')
  return window.seasonStart
}

/** The season of this window counts miles (its start is at multiplayer_pass_starts_at() or later). */
export function passActive(seasonStart: string): boolean {
  return canonicalTimestamp(seasonStart) >= passStartsAt()
}

/** The results the miles read: verified, engine >= 2, 2+ humans (a valid room has 4+). */
export function isPassEligible(r: Pick<ScoringResult, 'server_verified' | 'engine_version' | 'human_count'>): boolean {
  return r.server_verified === true && r.engine_version >= 2 && r.human_count != null && r.human_count >= 2
}

export interface PassWeek {
  /** 1 for the first week of the season. */
  week: number
  /** Miles of the week before its bonus. */
  miles: number
  bonus: number
}

export interface PassStanding {
  miles: number
  level: number
  rooms: number
  smallRooms: number
  days: number
  competitions: number
  styles: number
  requiredCompetitions: number
  allCompetitions: boolean
  roomMiles: number
  dayMiles: number
  competitionMiles: number
  styleMiles: number
  completeMiles: number
  smallMiles: number
  weekBonusMiles: number
  weeks: PassWeek[]
}

/**
 * One user's row of multiplayer_pass_rows_for_users (0225). `results` are every result of the user
 * (the function applies the window and the eligibility itself: it reads the rooms with 2 or 3
 * humans too, which seasonRankedResults leaves out). Returns null when no result counts (the SQL
 * emits no row).
 */
export function passStanding(results: ScoringResult[], window: Pick<SeasonWindow, 'seasonStart' | 'seasonEnd'>): PassStanding | null {
  const w = canonicalWindow(window)
  const start = toMicros(w.seasonStart)
  // greatest(ceil((season_end - season_start) / 7 days), 1)
  const span = toMicros(w.seasonEnd) - start
  const weekCount = Math.max(1, Number(floorDiv(span + MICROS_PER_WEEK - 1n, MICROS_PER_WEEK)))
  // The season of a room is the one of its start; inside it the rooms are read in the order they
  // ended (order by created_at, id), so a new result always comes last.
  const rows = results
    .map(withCanonicalTimestamps)
    .filter((r) => isPassEligible(r) && inWindow(resultSeasonStart(r), w.seasonStart, w.seasonEnd))
    .sort((left, right) => (left.created_at !== right.created_at ? (left.created_at < right.created_at ? -1 : 1)
      : left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
  if (rows.length === 0) return null
  const weeks = new Map<number, { miles: number }>()
  const total: PassStanding = {
    miles: 0, level: 0, rooms: 0, smallRooms: 0, days: 0, competitions: 0, styles: 0, requiredCompetitions: 0,
    allCompetitions: false, roomMiles: 0, dayMiles: 0, competitionMiles: 0, styleMiles: 0, completeMiles: 0,
    smallMiles: 0, weekBonusMiles: 0, weeks: [],
  }
  const daysSeen = new Set<string>()
  const pages = new Map<string, Array<{ stars: boolean; encyclopedia: boolean }>>()
  let smallSeen = 0
  for (const r of rows) {
    // The week in which the room ended, kept inside the weeks of the season.
    const week = Math.min(Math.max(Number(floorDiv(toMicros(r.created_at) - start, MICROS_PER_WEEK)), 0), weekCount - 1)
    const entry = weeks.get(week) ?? { miles: 0 }
    weeks.set(week, entry)
    if (r.human_count! < 4) {
      smallSeen++
      if (smallSeen <= PASS_RULES.smallRoomCap) {
        total.smallRooms++
        total.smallMiles += PASS_RULES.smallRoomMiles
        entry.miles += PASS_RULES.smallRoomMiles
      }
      continue
    }
    let earned = PASS_RULES.roomMiles
    total.rooms++
    total.roomMiles += PASS_RULES.roomMiles
    const day = saoPauloDate(r.created_at)
    if (!daysSeen.has(day)) {
      daysSeen.add(day)
      total.days++
      total.dayMiles += PASS_RULES.dayMiles
      earned += PASS_RULES.dayMiles
    }
    const family = multiplayerPassportFamily(r.competition)
    const page = pages.get(family) ?? []
    const stampsBefore = passPageStamps(family, page)
    page.push({ stars: r.stars === true, encyclopedia: r.encyclopedia === true })
    pages.set(family, page)
    if (page.length === 1) {
      total.competitions++
      total.competitionMiles += PASS_RULES.competitionMiles
      earned += PASS_RULES.competitionMiles
      if (passRequiresFamily(family)) {
        total.requiredCompetitions++
        if (total.requiredCompetitions === PASS_REQUIRED_FAMILIES.length) {
          total.completeMiles += PASS_RULES.completeMiles
          earned += PASS_RULES.completeMiles
        }
      }
    } else if (passPageStamps(family, page) > stampsBefore) {
      total.styles++
      total.styleMiles += PASS_RULES.styleMiles
      earned += PASS_RULES.styleMiles
    }
    entry.miles += earned
  }
  for (const [week, entry] of [...weeks].sort((left, right) => left[0] - right[0])) {
    const bonus = entry.miles >= PASS_RULES.weekGoal ? PASS_RULES.weekBonus : 0
    total.weeks.push({ week: week + 1, miles: entry.miles, bonus })
    total.weekBonusMiles += bonus
    total.miles += entry.miles + bonus
  }
  total.level = passLevel(total.miles)
  total.allCompetitions = total.requiredCompetitions >= PASS_REQUIRED_FAMILIES.length
  return total
}

/**
 * One user's row of multiplayer_season_portfolio_rows_for_users (0225; families 0164:219, family map
 * 0210) plus the per-family numbers of multiplayer_passport_status (0164:99, family map 0210).
 * `results` are the user's rows of seasonRankedResults; the function applies the eligibility and
 * window filters itself. `passResults` are every result of the user in the season, the rooms with 2
 * or 3 humans included (they give miles, and seasonRankedResults leaves them out); when omitted the
 * miles are read from `results` alone. Before season 7 the miles are not read. Returns null when no
 * result counts (the SQL emits no row).
 */
export function seasonStanding(
  results: RankedResult[],
  window: Pick<SeasonWindow, 'seasonStart' | 'seasonEnd' | 'seasonKey'>,
  passResults: ScoringResult[] = results,
): SeasonStanding | null {
  const w = canonicalWindow(window)
  const scored = results
    .map(withCanonicalTimestamps)
    .filter((r) => isSeasonEligible(r) && inWindow(resultSeasonStart(r), w.seasonStart, w.seasonEnd))
    .map((r) => ({ ...r, raw: seasonRawPoints(r) }))
  if (scored.length === 0) return null
  const byFamily = new Map<string, typeof scored>()
  for (const row of scored) {
    // Every competition is its own Passport page (multiplayer_passport_family, 0210).
    const family = multiplayerPassportFamily(row.competition)
    const list = byFamily.get(family) ?? []
    list.push(row)
    byFamily.set(family, list)
  }
  const families: FamilyStanding[] = []
  for (const [family, rows] of byFamily) {
    rows.sort(byRawThenAge)
    const portfolio = familyPortfolio(
      family,
      rows.map((row) => row.raw),
      rows.map((row) => row.stars),
      rows.map((row) => row.encyclopedia),
      w.seasonStart,
    )
    families.push({
      family,
      familyPoints: portfolio.contributionPoints.floorToNumber(),
      contributionPoints: portfolio.contributionPoints,
      bestPoints: (rows[0]?.raw ?? ZERO).floorToNumber(),
      secondPoints: (rows[1]?.raw ?? ZERO).floorToNumber(),
      thirdPoints: (rows[2]?.raw ?? ZERO).floorToNumber(),
      roomsPlayed: rows.length,
      titles: rows.filter((row) => row.final_rank === 1).length,
      normalCompleted: portfolio.normalCompleted,
      encyclopediaCompleted: portfolio.encyclopediaCompleted,
      starsCompleted: portfolio.starsCompleted,
      mastered: portfolio.normalCompleted && portfolio.encyclopediaCompleted && portfolio.starsCompleted,
    })
  }
  families.sort((left, right) => (left.family < right.family ? -1 : left.family > right.family ? 1 : 0))
  const familySum = families.reduce((total, family) => total + BigInt(family.familyPoints), 0n)
  // From season 7 the bonus is the one of the level and "complete" is level 30 (0225); before it,
  // the x1.10 of the 36 stamps of the bonus pages.
  const active = passActive(w.seasonStart)
  const pass = active ? passStanding(passResults, w) : null
  const required = requiredPassportFamilies(w.seasonStart)
  const stampsComplete = families.filter((family) => family.mastered && !isPassportBonusExcludedFamily(family.family)).length === required
  const passportLevel = pass?.level ?? 0
  const passportComplete = active ? passportLevel >= 30 : stampsComplete
  const bonus = active ? N(passBonus(passportLevel)) : stampsComplete ? N('1.10') : ONE
  const totalPoints = N(familySum).mul(bonus).floorToNumber()
  const latest = latestRow(scored)!
  return {
    seasonKey: window.seasonKey,
    totalPoints,
    titles: families.reduce((total, family) => total + family.titles, 0),
    roomsPlayed: scored.length,
    familiesPlayed: families.length,
    passportComplete,
    passportMiles: pass?.miles ?? 0,
    passportLevel,
    passportAllCompetitions: pass?.allCompetitions ?? false,
    displayName: latest.display_name,
    isMember: latest.is_member,
    resultsCounted: scored.length,
    families,
  }
}

export interface ArenaDayBest {
  challengeKey: string
  rawPoints: PgNumeric
  stars: number
  resultId: string
  /** Canonical. */
  createdAt: string
  displayName: string
  isMember: boolean
}

export interface ArenaSeasonStanding {
  seasonKey: string
  totalPoints: number
  stars: number
  displayName: string
  isMember: boolean
  resultsCounted: number
  days: ArenaDayBest[]
}

/** Best result per challenge key (the daily_best CTE of the Arena rows). */
export function arenaDayBests(results: RankedResult[]): ArenaDayBest[] {
  const best = new Map<string, ArenaDayBest>()
  for (const r of results) {
    if (!isArenaEligible(r)) continue
    const candidate: ArenaDayBest = {
      challengeKey: r.daily_challenge_key!,
      rawPoints: arenaResultScore(r.human_rank, r.human_count, r),
      stars: arenaResultStars(r.human_rank, r.human_count!),
      resultId: r.id,
      createdAt: canonicalTimestamp(r.created_at),
      displayName: r.display_name,
      isMember: r.is_member,
    }
    const current = best.get(candidate.challengeKey)
    if (!current || arenaBestBefore(candidate, current)) best.set(candidate.challengeKey, candidate)
  }
  return [...best.values()].sort((left, right) => (left.challengeKey < right.challengeKey ? -1 : 1))
}

// order by raw_points desc, result_stars desc, created_at asc, id asc
function arenaBestBefore(left: ArenaDayBest, right: ArenaDayBest): boolean {
  const raw = left.rawPoints.cmp(right.rawPoints)
  if (raw !== 0) return raw > 0
  if (left.stars !== right.stars) return left.stars > right.stars
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt
  return left.resultId < right.resultId
}

/**
 * One user's row of multiplayer_arena_ranking_rows_for_window, without the read-time attempts
 * (arenaAttemptsUsed). `results` are the user's rows of arenaRankedResults.
 */
export function arenaSeasonStanding(results: RankedResult[], window: Pick<SeasonWindow, 'seasonStart' | 'seasonEnd' | 'seasonKey'>): ArenaSeasonStanding | null {
  const w = canonicalWindow(window)
  const inSeason = results.filter((r) => inWindow(resultSeasonStart(r), w.seasonStart, w.seasonEnd))
  const days = arenaDayBests(inSeason)
  if (days.length === 0) return null
  const latest = latestRow(days.map((day) => ({ ...day, created_at: day.createdAt, id: day.resultId })))!
  return {
    seasonKey: window.seasonKey,
    totalPoints: sum(days.map((day) => day.rawPoints))!.floorToNumber(),
    stars: days.reduce((total, day) => total + day.stars, 0),
    displayName: latest.displayName,
    isMember: latest.isMember,
    resultsCounted: inSeason.filter(isArenaEligible).length,
    days,
  }
}

/** The attempts CTE of the Arena rows: one user's attempts consumed inside the window. */
export function arenaAttemptsUsed(attempts: Array<{ consumed_at: string }>, window: Pick<SeasonWindow, 'seasonStart' | 'seasonEnd'>): number {
  const w = canonicalWindow(window)
  return attempts.filter((attempt) => inWindow(attempt.consumed_at, w.seasonStart, w.seasonEnd)).length
}

export interface WeekendStanding {
  eventId: string
  totalPoints: number
  titles: number
  roomsPlayed: number
  /** Canonical. */
  firstResult: string
  displayName: string
  resultsCounted: number
}

/**
 * One user's row of weekend_league_ranking (0158:11), without the read-time membership.
 * `results` are the user's rows of weekendRankedResults.
 */
export function weekendStanding(results: RankedResult[], event: WeekendEventWindow): WeekendStanding | null {
  const scored = results
    .map(withCanonicalTimestamps)
    .filter((r) => isWeekendEventResult(r, event))
    .map((r) => ({ ...r, raw: seasonRawPoints(r) }))
  if (scored.length === 0) return null
  const latest = latestRow(scored)!
  return {
    eventId: event.id,
    totalPoints: sum(scored.map((row) => row.raw))!.floorToNumber(),
    titles: scored.filter((row) => row.final_rank === 1).length,
    roomsPlayed: scored.length,
    firstResult: scored.reduce((first, row) => (row.created_at < first ? row.created_at : first), scored[0].created_at),
    displayName: latest.display_name,
    resultsCounted: scored.length,
  }
}

// ---------------------------------------------------------------------------------------------
// Ranking periods (the params CTE of the competition, goals and assists reads)
// ---------------------------------------------------------------------------------------------

export type RankingPeriodName = 'all' | 'month' | 'week' | 'day'

export interface RankingPeriod {
  name: RankingPeriodName
  /** (now() at time zone 'America/Sao_Paulo')::date */
  todaySp: string
  /** date_trunc('week', now() at time zone 'America/Sao_Paulo')::date */
  weekStartSp: string
  /** date_trunc('month', now() at time zone 'America/Sao_Paulo')::date */
  monthStartSp: string
}

/** The period of a read made at `now`. */
export function rankingPeriod(name: RankingPeriodName, now: string): RankingPeriod {
  const todaySp = saoPauloDate(now)
  return { name, todaySp, weekStartSp: isoWeekStart(todaySp), monthStartSp: `${todaySp.slice(0, 8)}01` }
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

// date + interval '1 month', clamped to the month's last day like Postgres.
function addOneMonth(day: string): string {
  const [year, month, dayOfMonth] = day.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month, Math.min(dayOfMonth, lastDay))).toISOString().slice(0, 10)
}

/** The period filter, on a result's Sao Paulo date (YYYY-MM-DD). No period means 'all'. */
export function periodIncludes(daySp: string, period?: RankingPeriod | null): boolean {
  if (!period || period.name === 'all') return true
  if (period.name === 'day') return daySp === period.todaySp
  if (period.name === 'week') return daySp >= period.weekStartSp && daySp < addDays(period.weekStartSp, 7)
  return daySp >= period.monthStartSp && daySp < addOneMonth(period.monthStartSp)
}

// ---------------------------------------------------------------------------------------------
// Competition ranking (multiplayer_competition_ranking, 0143:684 + 0144)
// ---------------------------------------------------------------------------------------------

/** Room sizes of the pre-v3 formula. Keep in sync with the SQL CASE. */
const LEGACY_CAPACITY: Record<string, number> = {
  worldcup: 48, worldcup2026: 48, brasileirao: 20, brasileirao_knockout: 26, copadobrasil: 64,
  brasileirao2026: 20, english: 20, champions: 36, libertadores: 32, euro: 24, copaamerica: 16,
  clubworldcup: 32, sudamericana: 32, weekend: 32,
}

export const COMPETITION_V3_FROM = '2026-07-31T23:00:00.000000Z'

/** raw_points of post_cutoff_eligible: v3 from 2026-07-31 23:00 UTC, else the pre-v3 formula. */
export function competitionRawPoints(r: RankedResult): PgNumeric {
  let base: PgNumeric
  if (canonicalTimestamp(r.created_at) >= COMPETITION_V3_FROM) {
    const humanCount = r.human_count ?? 0
    base = campaignBody(N(resultPoints(r.human_rank)!), campaignFactors(humanCount, r), r.final_rank, 'v3', r)
  } else {
    const capacity = LEGACY_CAPACITY[r.competition] ?? 48
    const ratio = least(
      N(Math.max((r.human_count ?? 0) - 1, 0)).div(N(Math.max(capacity - 1, 1))),
      ONE,
    )!
    base = N(resultPoints(r.final_rank)!).mul(N(30)).mul(ratio.powInt(N(2)))
  }
  return base.mul(N(r.weekend_points_multiplier))
}

/** Results that the post-cutoff competition ranking counts. */
export function isCompetitionEligible(r: Pick<ScoringResult, 'engine_version' | 'human_count' | 'server_verified'>): boolean {
  return r.engine_version >= 2 && r.human_count != null && r.server_verified === true && r.human_count >= 4
}

export interface CompetitionDay {
  competition: string
  daySp: string
  /** sum of raw_points * 0.5^floor((rn - 1) / 10) for the user's results of that day. */
  weightedPoints: PgNumeric
  titles: number
  roomsPlayed: number
  /** Canonical. */
  latestCreatedAt: string
  latestResultId: string
  displayName: string
  isMember: boolean
}

/**
 * Per-day aggregates for one user and one competition, for every week that `results` touches.
 * The weekly tier ranks a result within its Sao Paulo ISO week, so the caller passes every
 * eligible result of the affected weeks (rows of competitionRankedResults).
 */
export function competitionDays(results: CompetitionResult[], competition: string): CompetitionDay[] {
  const eligible = results
    .map(withCanonicalTimestamps)
    .filter((r) => r.competition === competition && isCompetitionEligible(r))
    .map((r) => {
      if (r.human_rank == null) throw new Error(`mp-scoring-missing-human-rank: ${r.id}`)
      const ranked = r as RankedResult
      return { ...ranked, raw: competitionRawPoints(ranked), day: saoPauloDate(r.created_at) }
    })
  const byWeek = new Map<string, typeof eligible>()
  for (const row of eligible) {
    const week = isoWeekStart(row.day)
    const list = byWeek.get(week) ?? []
    list.push(row)
    byWeek.set(week, list)
  }
  const days = new Map<string, CompetitionDay>()
  for (const rows of byWeek.values()) {
    rows.sort(byRawThenAge)
    rows.forEach((row, index) => {
      // power(0.5::numeric, floor((rn - 1)::numeric / 10::numeric)); the quotient has one
      // fraction digit, so the numeric floor equals the integer floor.
      const weight = power('0.5', Math.floor(index / 10))
      const weighted = row.raw.mul(weight)
      const day = days.get(row.day)
      if (!day) {
        days.set(row.day, {
          competition,
          daySp: row.day,
          weightedPoints: weighted,
          titles: row.final_rank === 1 ? 1 : 0,
          roomsPlayed: 1,
          latestCreatedAt: row.created_at,
          latestResultId: row.id,
          displayName: row.display_name,
          isMember: row.is_member,
        })
        return
      }
      day.weightedPoints = day.weightedPoints.add(weighted)
      day.titles += row.final_rank === 1 ? 1 : 0
      day.roomsPlayed += 1
      if (row.created_at > day.latestCreatedAt || (row.created_at === day.latestCreatedAt && row.id > day.latestResultId)) {
        day.latestCreatedAt = row.created_at
        day.latestResultId = row.id
        day.displayName = row.display_name
        day.isMember = row.is_member
      }
    })
  }
  return [...days.values()].sort((left, right) => (left.daySp < right.daySp ? -1 : 1))
}

export interface CompetitionStanding {
  competition: string
  total: number
  titles: number
  roomsPlayed: number
  displayName: string
  isMember: boolean
  /** The days inside the period. */
  days: CompetitionDay[]
}

/**
 * One user's row of multiplayer_competition_ranking: floor(sum of the period's weighted days)
 * + least(sum of the legacy points, 50); legacy rows count only for 'all'. `results` are the
 * user's rows of competitionRankedResults, covering every week that the period touches.
 * Returns null when the SQL emits no row.
 */
export function competitionStanding(results: CompetitionResult[], competition: string, period?: RankingPeriod | null): CompetitionStanding | null {
  const own = results.map(withCanonicalTimestamps).filter((r) => r.competition === competition)
  const days = competitionDays(own, competition).filter((day) => periodIncludes(day.daySp, period))
  const legacy = !period || period.name === 'all' ? own.filter(isLegacyCompetitionResult) : []
  if (days.length === 0 && legacy.length === 0) return null
  const postCutoff = days.length > 0 ? sum(days.map((day) => day.weightedPoints))!.floorToNumber() : 0
  // `points` is the generated column multiplayer_result_points(final_rank), never null.
  const legacyPoints = legacy.length > 0 ? Math.min(legacy.reduce((total, r) => total + resultPoints(r.final_rank)!, 0), 50) : 0
  const latest = latestRow([
    ...days.map((day) => ({ created_at: day.latestCreatedAt, id: day.latestResultId, displayName: day.displayName, isMember: day.isMember })),
    ...legacy.map((r) => ({ created_at: r.created_at, id: r.id, displayName: r.display_name, isMember: r.is_member })),
  ])!
  return {
    competition,
    total: postCutoff + legacyPoints,
    titles: days.reduce((total, day) => total + day.titles, 0),
    roomsPlayed: days.reduce((total, day) => total + day.roomsPlayed, 0),
    displayName: latest.displayName,
    isMember: latest.isMember,
    days,
  }
}

// ---------------------------------------------------------------------------------------------
// Goals and assists per Sao Paulo day (multiplayer_goals_ranking / multiplayer_assists_ranking)
// ---------------------------------------------------------------------------------------------

export interface DailyStatLatest {
  /** Canonical. */
  createdAt: string
  resultId: string
  displayName: string
  isMember: boolean
}

export interface DailyStat {
  daySp: string
  goals: number
  goalRooms: number
  goalLatest: DailyStatLatest | null
  assists: number
  assistRooms: number
  assistLatest: DailyStatLatest | null
}

function laterThan(row: { created_at: string; id: string }, latest: { createdAt: string; resultId: string } | null): boolean {
  return latest == null || row.created_at > latest.createdAt || (row.created_at === latest.createdAt && row.id > latest.resultId)
}

/** Per-day goals and assists of one user. Goals count rows with gf; assists rows with camp_assists. */
export function dailyStats(results: ScoringResult[]): DailyStat[] {
  const days = new Map<string, DailyStat>()
  for (const input of results) {
    const r = withCanonicalTimestamps(input)
    if (r.server_verified !== true || r.human_count == null || r.human_count < 4) continue
    if (r.gf == null && r.camp_assists == null) continue
    const daySp = saoPauloDate(r.created_at)
    const day = days.get(daySp) ?? { daySp, goals: 0, goalRooms: 0, goalLatest: null, assists: 0, assistRooms: 0, assistLatest: null }
    const latest = { createdAt: r.created_at, resultId: r.id, displayName: r.display_name, isMember: r.is_member }
    if (r.gf != null) {
      day.goals += r.gf
      day.goalRooms += 1
      if (laterThan(r, day.goalLatest)) day.goalLatest = latest
    }
    if (r.camp_assists != null) {
      day.assists += r.camp_assists
      day.assistRooms += 1
      if (laterThan(r, day.assistLatest)) day.assistLatest = latest
    }
    days.set(daySp, day)
  }
  return [...days.values()].sort((left, right) => (left.daySp < right.daySp ? -1 : 1))
}

export interface StatStanding {
  total: number
  roomsPlayed: number
  displayName: string
  isMember: boolean
}

/** One user's row of the goals or assists ranking, from that user's dailyStats. */
export function statStanding(days: DailyStat[], kind: 'goals' | 'assists', period?: RankingPeriod | null): StatStanding | null {
  let total = 0
  let roomsPlayed = 0
  let latest: DailyStatLatest | null = null
  for (const day of days) {
    if (!periodIncludes(day.daySp, period)) continue
    const entry = kind === 'goals' ? day.goalLatest : day.assistLatest
    if (entry == null) continue
    total += kind === 'goals' ? day.goals : day.assists
    roomsPlayed += kind === 'goals' ? day.goalRooms : day.assistRooms
    if (laterThan({ created_at: entry.createdAt, id: entry.resultId }, latest)) latest = entry
  }
  if (roomsPlayed === 0 || latest == null) return null
  return { total, roomsPlayed, displayName: latest.displayName, isMember: latest.isMember }
}

// ---------------------------------------------------------------------------------------------
// Ranking order (the row_number() over (order by ...) of each read)
// ---------------------------------------------------------------------------------------------

// display_name asc follows the database collation: ICU en-US in Supabase (and db:verify).
const DISPLAY_NAME_COLLATOR = new Intl.Collator('en-US')

/** text order of display_name under the database collation (ICU en-US). */
export function compareDisplayName(left: string, right: string): number {
  return DISPLAY_NAME_COLLATOR.compare(left, right)
}

// uuid order: lowercase UUID text sorts like the uuid type.
function compareUserId(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

const desc = (left: number, right: number) => right - left
const asc = (left: number, right: number) => left - right

/** multiplayer_season_ranking_rows_for_window (0225): total desc, level desc, passport desc, families desc, titles desc, rooms asc, name, user. */
export function compareSeasonRows(left: SeasonStanding & { userId: string }, right: SeasonStanding & { userId: string }): number {
  return desc(left.totalPoints, right.totalPoints)
    || desc(left.passportLevel, right.passportLevel)
    || desc(Number(left.passportComplete), Number(right.passportComplete))
    || desc(left.familiesPlayed, right.familiesPlayed)
    || desc(left.titles, right.titles)
    || asc(left.roomsPlayed, right.roomsPlayed)
    || compareDisplayName(left.displayName, right.displayName)
    || compareUserId(left.userId, right.userId)
}

/** multiplayer_arena_ranking_rows_for_window: total desc, stars desc, attempts asc, name, user. */
export function compareArenaRows(
  left: Pick<ArenaSeasonStanding, 'totalPoints' | 'stars' | 'displayName'> & { userId: string; attemptsUsed: number },
  right: Pick<ArenaSeasonStanding, 'totalPoints' | 'stars' | 'displayName'> & { userId: string; attemptsUsed: number },
): number {
  return desc(left.totalPoints, right.totalPoints)
    || desc(left.stars, right.stars)
    || asc(left.attemptsUsed, right.attemptsUsed)
    || compareDisplayName(left.displayName, right.displayName)
    || compareUserId(left.userId, right.userId)
}

/** weekend_league_ranking: points desc, titles desc, rooms asc, first result asc, user. */
export function compareWeekendRows(left: WeekendStanding & { userId: string }, right: WeekendStanding & { userId: string }): number {
  return desc(left.totalPoints, right.totalPoints)
    || desc(left.titles, right.titles)
    || asc(left.roomsPlayed, right.roomsPlayed)
    || (left.firstResult < right.firstResult ? -1 : left.firstResult > right.firstResult ? 1 : 0)
    || compareUserId(left.userId, right.userId)
}

/** multiplayer_competition_ranking: total desc, titles desc, rooms asc, name, user. */
export function compareCompetitionRows(left: CompetitionStanding & { userId: string }, right: CompetitionStanding & { userId: string }): number {
  return desc(left.total, right.total)
    || desc(left.titles, right.titles)
    || asc(left.roomsPlayed, right.roomsPlayed)
    || compareDisplayName(left.displayName, right.displayName)
    || compareUserId(left.userId, right.userId)
}

/** multiplayer_goals_ranking / multiplayer_assists_ranking: total desc, rooms asc, name, user. */
export function compareStatRows(left: StatStanding & { userId: string }, right: StatStanding & { userId: string }): number {
  return desc(left.total, right.total)
    || asc(left.roomsPlayed, right.roomsPlayed)
    || compareDisplayName(left.displayName, right.displayName)
    || compareUserId(left.userId, right.userId)
}

/** row_number() over the given order: rank 1..n. */
export function rankRows<T>(rows: T[], compare: (left: T, right: T) => number): Array<T & { rank: number }> {
  return [...rows].sort(compare).map((row, index) => ({ ...row, rank: index + 1 }))
}
