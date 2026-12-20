import { leagueIsLive } from './competitionLaunch'
import { clubById } from './data/clubs'
import { fmtNum, L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { INVALID_RPC_RESPONSE } from './rpcAnswer'
import type { MultiplayerCompetition } from './multiplayer'
import { isRecord } from './shareMeta'

export const OVERALL_RANKING_LIMIT = 20
export const OVERALL_RANKING_MAX_OFFSET = 980
export const MULTIPLAYER_HEAD_TO_HEAD_LIMIT = 100

/** True when a board may have another page after one of `count` rows that starts at `offset`. */
export function rankingHasNextPage(count: number, offset: number): boolean {
  return count >= OVERALL_RANKING_LIMIT && offset < OVERALL_RANKING_MAX_OFFSET
}
export const OVERALL_RANKING_PERIODS = ['all', 'month', 'week', 'day'] as const
export const OVERALL_RANKING_MODES = ['daily', 'multiplayer'] as const
export const MULTIPLAYER_RANKING_BOARDS = ['season', 'series', 'daily', 'points', 'goals', 'assists', 'competition', 'head-to-head'] as const

export type OverallRankingPeriod = typeof OVERALL_RANKING_PERIODS[number]
export type OverallRankingMode = typeof OVERALL_RANKING_MODES[number]
export type MultiplayerRankingBoard = typeof MULTIPLAYER_RANKING_BOARDS[number]

interface OverallRankingBaseRow {
  rank: number
  user_id: string
}

/**
 * The display loadout of a ranked player. Migration 0130 adds these columns to every player
 * board. An older server does not send them, so each field is optional.
 */
export interface RankingLoadoutFields {
  is_patron?: boolean
  equipped_frame_key?: string | null
  equipped_medal_key?: string | null
}

export interface DailyChallengeOverallRankingRow extends RankingLoadoutFields {
  rank: number
  user_id: string
  userKey: string | null
  display_name: string
  is_member: boolean
  total_points: number
  goal_difference: number
  wins: number
  challenges_played: number
  titles: number
}

export interface MultiplayerOverallRankingRow extends RankingLoadoutFields {
  rank: number
  user_id: string
  userKey: string | null
  display_name: string
  is_member: boolean
  total_points: number
  titles: number
  rooms_played: number
}

export interface MultiplayerSeasonRankingRow extends MultiplayerOverallRankingRow {
  families_played: number
  passport_complete: boolean
  season_key: string
  season_ends_at: string
  /** The série of the player this season. Migration 0130 adds it. Null before the draw. */
  series?: string | null
  /**
   * The Passport level of the player (1 to 30) in a season of the miles. Migration 0225 adds it.
   * 0 in a season of the stamps; absent on an older server.
   */
  passport_level?: number
  /** The seal "Passaporte completo": every required competition played this season (0225). */
  passport_all_competitions?: boolean
}

export interface MultiplayerDailyRankingRow extends RankingLoadoutFields {
  rank: number
  user_id: string
  userKey: string | null
  display_name: string
  is_member: boolean
  total_points: number
  stars: number
  attempts_used: number
}

export interface MultiplayerPassportRow {
  family: string
  best_points: number
  second_points: number
  third_points: number
  contribution_points: number
  rooms_played: number
  titles: number
  normal_completed: boolean
  encyclopedia_completed: boolean
  stars_completed: boolean
  completed: boolean
  mastered: boolean
  season_key: string
  season_ends_at: string
}

export interface MultiplayerTotalRankingRow extends RankingLoadoutFields {
  rank: number
  user_id: string
  userKey: string | null
  display_name: string
  is_member: boolean
  total: number
  rooms_played: number
}

export interface MultiplayerHeadToHeadRow {
  opponent_key: string
  userKey: string | null
  display_name: string
  is_member: boolean
  encounters: number
  wins: number
  draws: number
  losses: number
  goals_for: number
  goals_against: number
  last_played_at: string
}

export interface DailyChallengeClassicChampionRow {
  userKey: string | null
  display_name: string
  total_points: number
}

/** One favorite club on the Daily Challenge club board. */
export interface DailyChallengeClubRankingRow {
  rank: number
  club_id: string
  total_points: number
  players: number
  best_display_name: string
}

/** The #1 player of the previous calendar month. monthStart is the first day, YYYY-MM-01. */
export interface DailyChallengeMonthChampionRow {
  monthStart: string
  userKey: string | null
  display_name: string
  total_points: number
}

export interface DailyChallengeClubRankingResult {
  ok: boolean
  rows: DailyChallengeClubRankingRow[]
  error?: string
}

export interface OverallRankingResult<T extends OverallRankingBaseRow> {
  ok: boolean
  rows: T[]
  ownRow: T | null
  error?: string
}

export type DailyChallengeOverallRankingResult = OverallRankingResult<DailyChallengeOverallRankingRow>
export type MultiplayerOverallRankingResult = OverallRankingResult<MultiplayerOverallRankingRow>
export type MultiplayerSeasonRankingResult = OverallRankingResult<MultiplayerSeasonRankingRow>
export type MultiplayerDailyRankingResult = OverallRankingResult<MultiplayerDailyRankingRow>
export type MultiplayerTotalRankingResult = OverallRankingResult<MultiplayerTotalRankingRow>

export interface MultiplayerHeadToHeadResult {
  ok: boolean
  rows: MultiplayerHeadToHeadRow[]
  error?: string
}

export interface MultiplayerPassportResult {
  ok: boolean
  rows: MultiplayerPassportRow[]
  error?: string
}

export interface MultiplayerSeasonWindowResult {
  ok: boolean
  seasonEndsAt: string | null
  error?: string
}

export interface DailyChallengeClassicChampionResult {
  ok: boolean
  champion: DailyChallengeClassicChampionRow | null
  error?: string
}

const USER_KEY_PATTERN = /^[0-9a-f]{64}$/

type RankingScoreField = 'total_points' | 'total'
const HEAD_TO_HEAD_COUNTS = ['encounters', 'wins', 'draws', 'losses', 'goals_for', 'goals_against'] as const

function withUserKey(rawRow: Record<string, unknown>): Record<string, unknown> {
  const { user_key: rawUserKey, ...row } = rawRow
  return {
    ...row,
    userKey: typeof rawUserKey === 'string' && USER_KEY_PATTERN.test(rawUserKey) ? rawUserKey : null,
  }
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

// A board row needs its player, its place and its score; the other columns print a dash when one
// is missing. The server sends the rest of the row as it is, so only those three are checked.
function isRankedRow<T extends OverallRankingBaseRow>(
  row: Record<string, unknown>,
  score: RankingScoreField,
): row is Record<string, unknown> & T {
  return typeof row.user_id === 'string' && row.user_id !== '' && isCount(row.rank) && isCount(row[score])
}

// The record prints every count, so a row missing one of them would break the screen.
function isHeadToHeadRow(row: Record<string, unknown>): row is Record<string, unknown> & MultiplayerHeadToHeadRow {
  return typeof row.opponent_key === 'string' && row.opponent_key !== ''
    && HEAD_TO_HEAD_COUNTS.every((field) => isCount(row[field]))
}

// A list with some readable rows keeps those. A list where no entry is readable is a broken answer,
// shown as unavailable like the crash the old cast gave; no list at all stays an empty board.
function readRows<T>(data: unknown, read: (row: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(data)) return []
  const rows = data.flatMap((rawRow: unknown) => {
    if (!isRecord(rawRow)) return []
    const row = read(withUserKey(rawRow))
    return row === null ? [] : [row]
  })
  return data.length > 0 && rows.length === 0 ? null : rows
}

function parseRankingRows<T extends OverallRankingBaseRow>(data: unknown, score: Extract<keyof T, RankingScoreField>): T[] | null {
  return readRows(data, (row) => isRankedRow<T>(row, score) ? row : null)
}

function parseHeadToHeadRows(data: unknown): MultiplayerHeadToHeadRow[] | null {
  return readRows(data, (row) => isHeadToHeadRow(row) ? row : null)
}

/** A number as fmtNum prints it, or a dash when the value is missing or not a finite number. */
export function fmtNumOrDash(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? fmtNum(value) : '—'
}

/** A number, or a numeric string, as a finite number. Anything else is null. */
export function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null
}

/** The season points header. The season board and the série table share it. */
export function multiplayerSeasonPointsLabel(): string {
  return L('pontos da temporada', 'season points', 'puntos de temporada')
}

/** The rooms header. Every multiplayer board with a rooms column shares it. */
export function multiplayerRoomsPlayedLabel(): string {
  return L('salas jogadas', 'rooms played', 'salas jugadas')
}

/** The club name for a club id, or null when the id is not in the club list. */
export function dailyClubLabel(clubId: string): string | null {
  return clubById(clubId)?.shortName ?? null
}

/** Keeps only the rows with a known club, so the board never shows a raw id. */
export function parseDailyClubRankingRows(data: unknown): DailyChallengeClubRankingRow[] {
  if (!Array.isArray(data)) return []
  return data.flatMap((value): DailyChallengeClubRankingRow[] => {
    const row = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    const rank = finiteNumber(row.rank)
    const totalPoints = finiteNumber(row.total_points)
    const players = finiteNumber(row.players)
    const clubId = typeof row.club_id === 'string' ? row.club_id : ''
    if (rank === null || totalPoints === null || players === null || !dailyClubLabel(clubId)) return []
    return [{
      rank,
      club_id: clubId,
      total_points: totalPoints,
      players,
      best_display_name: typeof row.best_display_name === 'string' ? row.best_display_name : '',
    }]
  })
}

export function parseDailyMonthChampion(value: unknown): DailyChallengeMonthChampionRow | null {
  const row = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const monthStart = typeof row.month_start === 'string' && /^\d{4}-\d{2}-01$/.test(row.month_start)
    ? row.month_start
    : null
  const displayName = typeof row.display_name === 'string' && row.display_name ? row.display_name : null
  const totalPoints = finiteNumber(row.total_points)
  if (!monthStart || !displayName || totalPoints === null) return null
  return {
    monthStart,
    userKey: typeof row.user_key === 'string' && USER_KEY_PATTERN.test(row.user_key) ? row.user_key : null,
    display_name: displayName,
    total_points: totalPoints,
  }
}

/** The month name of a YYYY-MM-01 date in the current language, for example "agosto". */
export function dailyChampionMonthName(monthStart: string): string {
  const date = new Date(`${monthStart.slice(0, 7)}-01T12:00:00Z`)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleDateString(L('pt-BR', 'en-US', 'es-ES'), { month: 'long', timeZone: 'UTC' })
}

function splitRankingRows<T extends OverallRankingBaseRow>(
  data: T[] | null,
  userId: string | null,
  limit: number,
  offset: number,
): OverallRankingResult<T> {
  if (data === null) return { ok: false, rows: [], ownRow: null, error: INVALID_RPC_RESPONSE }
  const allRows = data
  const lastRank = offset + limit
  return {
    ok: true,
    rows: allRows.filter((row) => row.rank > offset && row.rank <= lastRank),
    ownRow: userId
      ? allRows.find((row) => row.user_id === userId && (row.rank <= offset || row.rank > lastRank)) ?? null
      : null,
  }
}

export async function fetchDailyChallengeOverallRanking(
  period: OverallRankingPeriod,
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<DailyChallengeOverallRankingResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], ownRow: null, error: 'cloud-disabled' }

  const answer: RpcAnswer = await supabase.rpc('daily_challenge_overall_ranking', {
    period,
    limit_n: limit,
    caller: userId,
    offset_n: offset,
  })
  const { data, error } = answer

  if (error) return { ok: false, rows: [], ownRow: null, error: error.message }

  return splitRankingRows(parseRankingRows<DailyChallengeOverallRankingRow>(data, 'total_points'), userId, limit, offset)
}

export async function fetchDailyChallengeClubRanking(
  period: OverallRankingPeriod,
  limit = OVERALL_RANKING_LIMIT,
): Promise<DailyChallengeClubRankingResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('daily_challenge_club_ranking', { period, limit_n: limit })
  const { data, error } = answer
  if (error) return { ok: false, rows: [], error: error.message }
  return { ok: true, rows: parseDailyClubRankingRows(data) }
}

export function fetchDailyChallengeEraOverallRanking(
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<DailyChallengeOverallRankingResult> {
  return fetchDailyChallengeOverallRanking('all', userId, limit, offset)
}

export function fetchDailyChallengeMonthlyRanking(
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<DailyChallengeOverallRankingResult> {
  return fetchDailyChallengeOverallRanking('month', userId, limit, offset)
}

export function fetchDailyChallengeWeeklyRanking(
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<DailyChallengeOverallRankingResult> {
  return fetchDailyChallengeOverallRanking('week', userId, limit, offset)
}

export async function fetchMultiplayerSeasonRanking(
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<MultiplayerSeasonRankingResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], ownRow: null, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_season_ranking', {
    limit_n: limit,
    caller: userId,
    offset_n: offset,
  })
  const { data, error } = answer
  if (error) return { ok: false, rows: [], ownRow: null, error: error.message }
  return splitRankingRows(parseRankingRows<MultiplayerSeasonRankingRow>(data, 'total_points'), userId, limit, offset)
}

export async function fetchMultiplayerSeasonWindow(): Promise<MultiplayerSeasonWindowResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, seasonEndsAt: null, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_current_season_window')
  const { data, error } = answer
  if (error) return { ok: false, seasonEndsAt: null, error: error.message }
  const firstRow: unknown = Array.isArray(data) ? data[0] : undefined
  return {
    ok: true,
    seasonEndsAt: isRecord(firstRow) && typeof firstRow.season_end === 'string' ? firstRow.season_end : null,
  }
}

export async function fetchMultiplayerPreviousSeasonRanking(
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<MultiplayerSeasonRankingResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], ownRow: null, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_previous_season_ranking', {
    limit_n: limit,
    caller: userId,
    offset_n: offset,
  })
  const { data, error } = answer
  if (error) return { ok: false, rows: [], ownRow: null, error: error.message }
  return splitRankingRows(parseRankingRows<MultiplayerSeasonRankingRow>(data, 'total_points'), userId, limit, offset)
}

export async function fetchMultiplayerClassicRanking(
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<MultiplayerOverallRankingResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], ownRow: null, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_classic_ranking', {
    limit_n: limit,
    caller: userId,
    offset_n: offset,
  })
  const { data, error } = answer
  if (error) return { ok: false, rows: [], ownRow: null, error: error.message }
  return splitRankingRows(parseRankingRows<MultiplayerOverallRankingRow>(data, 'total_points'), userId, limit, offset)
}

export async function fetchMultiplayerDailyRanking(
  challengeKey: string,
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<MultiplayerDailyRankingResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], ownRow: null, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_daily_ranking', {
    challenge_key: challengeKey,
    limit_n: limit,
    caller: userId,
    offset_n: offset,
  })
  const { data, error } = answer
  if (error) return { ok: false, rows: [], ownRow: null, error: error.message }
  return splitRankingRows(parseRankingRows<MultiplayerDailyRankingRow>(data, 'total_points'), userId, limit, offset)
}

export async function fetchMultiplayerPassport(): Promise<MultiplayerPassportResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_passport_status')
  const { data, error } = answer
  if (error) return { ok: false, rows: [], error: error.message }
  // The server lists every page of the season from the day its migration lands. A page of a
  // competition before its date, or one this store app does not declare, is not shown.
  if (data == null) return { ok: true, rows: [] }
  // Anything but a list of pages is a broken answer: the Passport shows as unavailable, not blank.
  if (!Array.isArray(data)) return { ok: false, rows: [], error: INVALID_RPC_RESPONSE }
  const pages = data.filter(isPassportRow)
  if (data.length > 0 && pages.length === 0) return { ok: false, rows: [], error: INVALID_RPC_RESPONSE }
  return { ok: true, rows: pages.filter((row) => leagueIsLive(row.family)) }
}

// The server owns the fields of a Passport row; the client only reads its family.
function isPassportRow(row: unknown): row is MultiplayerPassportRow {
  return isRecord(row) && typeof row.family === 'string'
}

/** Each competition has three Passport styles: Normal, Encyclopedia and Stars. */
export const PASSPORT_STYLES_PER_COMPETITION = 3

/**
 * The Passport stamps that a player holds and the stamps that the season offers. The server
 * decides each flag. The client only counts the flags.
 */
export function passportStampProgress(
  rows: readonly Pick<MultiplayerPassportRow, 'normal_completed' | 'encyclopedia_completed' | 'stars_completed'>[],
  competitionCount = rows.length,
): { stamps: number; total: number } {
  const stamps = rows.reduce((total, row) => total
    + Number(row.normal_completed)
    + Number(row.encyclopedia_completed)
    + Number(row.stars_completed), 0)
  return { stamps, total: competitionCount * PASSPORT_STYLES_PER_COMPETITION }
}

async function fetchMultiplayerTotalRanking(
  functionName: 'multiplayer_goals_ranking' | 'multiplayer_assists_ranking' | 'multiplayer_competition_ranking',
  args: Record<string, unknown>,
  userId: string | null,
  limit: number,
  offset: number,
): Promise<MultiplayerTotalRankingResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], ownRow: null, error: 'cloud-disabled' }

  const answer: RpcAnswer = await supabase.rpc(functionName, args)
  const { data, error } = answer
  if (error) return { ok: false, rows: [], ownRow: null, error: error.message }

  return splitRankingRows(parseRankingRows<MultiplayerTotalRankingRow>(data, 'total'), userId, limit, offset)
}

export function fetchMultiplayerGoalsRanking(
  period: OverallRankingPeriod,
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<MultiplayerTotalRankingResult> {
  return fetchMultiplayerTotalRanking('multiplayer_goals_ranking', {
    period,
    limit_n: limit,
    caller: userId,
    offset_n: offset,
  }, userId, limit, offset)
}

export function fetchMultiplayerAssistsRanking(
  period: OverallRankingPeriod,
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<MultiplayerTotalRankingResult> {
  return fetchMultiplayerTotalRanking('multiplayer_assists_ranking', {
    period,
    limit_n: limit,
    caller: userId,
    offset_n: offset,
  }, userId, limit, offset)
}

export function fetchMultiplayerCompetitionRanking(
  competition: MultiplayerCompetition,
  period: OverallRankingPeriod,
  userId: string | null,
  limit = OVERALL_RANKING_LIMIT,
  offset = 0,
): Promise<MultiplayerTotalRankingResult> {
  return fetchMultiplayerTotalRanking('multiplayer_competition_ranking', {
    competition,
    period,
    limit_n: limit,
    caller: userId,
    offset_n: offset,
  }, userId, limit, offset)
}

export async function fetchMultiplayerHeadToHead(
  period: OverallRankingPeriod = 'all',
  opponentKey: string | null = null,
  limit = MULTIPLAYER_HEAD_TO_HEAD_LIMIT,
): Promise<MultiplayerHeadToHeadResult> {
  if (opponentKey != null && !/^[0-9a-f]{64}$/.test(opponentKey)) {
    return { ok: false, rows: [], error: 'invalid-opponent-key' }
  }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], error: 'cloud-disabled' }

  const answer: RpcAnswer = await supabase.rpc('multiplayer_head_to_head', {
    period,
    opponent_key: opponentKey,
    limit_n: limit,
  })
  const { data, error } = answer
  if (error) return { ok: false, rows: [], error: error.message }
  const rows = parseHeadToHeadRows(data)
  return rows ? { ok: true, rows } : { ok: false, rows: [], error: INVALID_RPC_RESPONSE }
}
