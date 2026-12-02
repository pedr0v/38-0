// The rows that a finished multiplayer room writes to multiplayer_results.
//
// multiplayer-room (persistMultiplayerResults) and the multiplayer-settlement sweeper both build
// the result rows of a finished room from the room row, its players and its live state, so the
// code lives here. Moved verbatim from supabase/functions/multiplayer-room/index.ts.

import { BR_WINS_TIEBREAK_FROM_ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../../../src/engine/engineVersion.ts'
import { isProfaneDisplayName } from './profanity.ts'
import {
  MULTIPLAYER_DAILY_ATTEMPT_LIMIT,
  MULTIPLAYER_DAILY_MIN_HUMANS,
  isMultiplayerDailyCompetition,
  multiplayerCompetitionFamily,
  type MultiplayerDailyChallenge,
} from './multiplayerDaily.ts'
import {
  multiplayerResultStatsByPlayer,
  type MultiplayerCampaignLiveState,
} from './multiplayerResultStats.ts'
import { int, record, stat, text, textArray, type Row } from './rowValues.ts'
import { weekendRotationFinalOrder, weekendRotationOf } from '../../../src/weekendRotation.ts'

export type Competition = 'worldcup' | 'worldcup2026' | 'brasileirao' | 'brasileirao_knockout' | 'copadobrasil' | 'brasileirao2026' | 'english' | 'champions' | 'libertadores' | 'euro' | 'copaamerica' | 'clubworldcup' | 'bundesliga' | 'seriea' | 'ligue1' | 'ligamx' | 'argentina' | 'mls' | 'sudamericana' | 'weekend'
export type Visibility = 'public' | 'private'

export function roomSettings(room: Row): Row {
  return record(room.settings)
}

export function roomDailyChallenge(room: Row): MultiplayerDailyChallenge | null {
  const value = record(roomSettings(room).dailyChallenge)
  const competition = isMultiplayerDailyCompetition(value.competition) ? value.competition : null
  const key = text(value.key)
  const date = text(value.date)
  const formationId = text(value.formationId)
  const playStyle = value.playStyle === 'defensive' || value.playStyle === 'offensive' ? value.playStyle : 'balanced'
  const number = int(value.number)
  const capacity = int(value.capacity)
  if (!competition || !key || !date || !formationId || number == null || capacity == null) return null
  if (key !== `multi-daily:${date}` || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  return {
    key,
    date,
    number,
    competition,
    family: value.family === 'worldcup' || value.family === 'brasileirao' || value.family === 'english'
      || value.family === 'champions' || value.family === 'libertadores' || value.family === 'euro' || value.family === 'copaamerica' || value.family === 'clubworldcup'
      ? value.family
      : multiplayerCompetitionFamily(competition),
    capacity,
    formationId,
    playStyle,
    stars: value.stars === true,
    minimumHumans: MULTIPLAYER_DAILY_MIN_HUMANS,
    attemptLimit: MULTIPLAYER_DAILY_ATTEMPT_LIMIT,
  }
}

export function normalizeCode(v: unknown): string | null {
  const s = text(v)?.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase()
  return s || null
}

export function cleanDisplayName(v: unknown): string | null {
  const name = text(v)?.replace(/\s+/g, ' ').slice(0, 24) ?? null
  return name && !isProfaneDisplayName(name) ? name : null
}

export function cleanName(v: unknown): string {
  return cleanDisplayName(v) ?? 'Jogador'
}

export function isRoundRobinCompetition(competition: Competition | null): boolean {
  return competition === 'brasileirao' || competition === 'brasileirao2026' || competition === 'english'
    || competition === 'bundesliga' || competition === 'seriea' || competition === 'ligue1'
}

export function validCompetition(v: unknown): Competition | null {
  return v === 'weekend' || v === 'worldcup' || v === 'worldcup2026' || v === 'brasileirao' || v === 'brasileirao_knockout' || v === 'copadobrasil' || v === 'brasileirao2026' || v === 'english' || v === 'champions' || v === 'libertadores' || v === 'euro' || v === 'copaamerica' || v === 'clubworldcup' || v === 'bundesliga' || v === 'seriea' || v === 'ligue1' || v === 'ligamx' || v === 'argentina' || v === 'mls' || v === 'sudamericana' ? v : null
}

export function validVisibility(v: unknown): Visibility | null {
  return v === 'public' || v === 'private' ? v : null
}

export function resultHumanPlayers(players: Row[]): Row[] {
  return players.filter((p) =>
    p.is_cpu !== true &&
    p.draft_status === 'confirmed' &&
    !!text(p.auth_user_id) &&
    !!text(p.id)
  )
}

function statDiff(row: Row): number {
  return stat(row.gf, 500) - stat(row.ga, 500)
}

// Whether the room's live table ranks wins right after points. multiplayerLive sorts the live table
// with sortTable (src/engine/sim.ts) on the room's league and engine_version, and
// leagueUsesWinsTiebreak turns wins on for the Brasileirão leagues from
// BR_WINS_TIEBREAK_FROM_ENGINE_VERSION on. The stored rows do not record the rule (MultiplayerTableRow
// has no tieBreak field), and this file cannot import sim.ts: Deno needs file extensions, and moving
// the predicate out of sim.ts would change ENGINE_FINGERPRINT. So it repeats the predicate on the
// same inputs, and tests/multiplayer-league-tiebreak.test.ts runs every league through both.
function leagueTableRanksWinsFirst(room: Row): boolean {
  const engineVersion = int(room.engine_version)
  if (engineVersion == null || engineVersion < BR_WINS_TIEBREAK_FROM_ENGINE_VERSION) return false
  // The settlement sweeper does not select league. In a round-robin room the league is the
  // competition (the multiplayer_rooms shape check pins them together).
  const competition = validCompetition(room.competition)
  const league = text(room.league) ?? (isRoundRobinCompetition(competition) ? competition : null)
  return league === 'brasileirao' || league === 'brasileirao2026'
}

/**
 * A round-robin room's table in final order: points, wins (only where the live table uses them,
 * see leagueTableRanksWinsFirst), goal difference, goals scored, then playerId. The first row is
 * the champion (maybeCompleteRoundRobinLiveState) and the order is final_rank (finalRankByPlayer).
 */
export function rankedLeagueTableRows(liveState: Row, room: Row): Row[] {
  const winsFirst = leagueTableRanksWinsFirst(record(room))
  const rows = Array.isArray(liveState.table) ? liveState.table.map(record).filter((row) => !!text(row.playerId)) : []
  return rows.sort((a, b) =>
    stat(b.pts, 300) - stat(a.pts, 300) ||
    (winsFirst ? stat(b.w, 100) - stat(a.w, 100) : 0) ||
    statDiff(b) - statDiff(a) ||
    stat(b.gf, 500) - stat(a.gf, 500) ||
    String(text(a.playerId) ?? '').localeCompare(String(text(b.playerId) ?? '')),
  )
}

function bracketFixtureLoserId(fixture: Row): string | null {
  const winnerPlayerId = text(fixture.winnerPlayerId)
  const homePlayerId = text(fixture.homePlayerId)
  const awayPlayerId = text(fixture.awayPlayerId)
  if (!winnerPlayerId || !homePlayerId || !awayPlayerId) return null
  if (winnerPlayerId === homePlayerId) return awayPlayerId
  if (winnerPlayerId === awayPlayerId) return homePlayerId
  return null
}

function resolvedBracketLoserRounds(liveState: Row): string[][] {
  const bracket = Array.isArray(liveState.bracket) ? liveState.bracket.map(record) : []
  const rounds: string[][] = []
  for (const round of bracket) {
    const fixtures = Array.isArray(round.fixtures) ? round.fixtures.map(record) : []
    const losers: string[] = []
    for (const fixture of fixtures) {
      const loserId = bracketFixtureLoserId(fixture)
      if (loserId && !losers.includes(loserId)) losers.push(loserId)
    }
    if (losers.length > 0) rounds.push(losers)
  }
  return rounds
}

function fallbackResultIds(players: Row[], liveState: Row): string[] {
  const ids = [
    ...textArray(liveState.advancingPlayerIds),
    ...textArray(liveState.eliminatedPlayerIds),
    ...Object.keys(record(liveState.eliminationLabels)),
    ...players
      .slice()
      .sort((a, b) => Number(a.slot_number ?? 0) - Number(b.slot_number ?? 0))
      .map((p) => text(p.id))
      .filter((id): id is string => !!id),
  ]
  return Array.from(new Set(ids))
}

// The browser runs this function too: multiplayerFinalRank (src/multiplayerAnalytics.ts) sends its
// rank as final_rank on PostHog, so keep this module free of Deno-only code.
export function finalRankByPlayer(room: Row, players: Row[], liveState: Row): Map<string, number> {
  const ranks = new Map<string, number>()
  // Weekend rotation rooms rank every seat by the stage it reached (src/weekendRotation.ts).
  const rotation = weekendRotationOf(room)
  if (rotation) {
    const participantIds = players
      .slice()
      .sort((a, b) => Number(a.slot_number ?? 0) - Number(b.slot_number ?? 0))
      .map((p) => text(p.id))
      .filter((id): id is string => !!id)
    weekendRotationFinalOrder(rotation.format, liveState, participantIds).forEach((playerId, index) => ranks.set(playerId, index + 1))
    return ranks
  }
  if (isRoundRobinCompetition(validCompetition(room.competition))) {
    let rank = 1
    for (const row of rankedLeagueTableRows(liveState, room)) {
      const playerId = text(row.playerId)
      if (playerId && !ranks.has(playerId)) ranks.set(playerId, rank++)
    }
    return ranks
  }

  const championPlayerId = text(liveState.championPlayerId)
  if (championPlayerId) ranks.set(championPlayerId, 1)

  const loserRounds = resolvedBracketLoserRounds(liveState)
  let nextRank = 2
  for (let i = loserRounds.length - 1; i >= 0; i--) {
    for (const playerId of loserRounds[i]) {
      if (!ranks.has(playerId)) ranks.set(playerId, nextRank++)
    }
  }
  if (loserRounds.length === 0) nextRank = Math.max(nextRank, 5)
  for (const playerId of fallbackResultIds(players, liveState)) {
    if (!ranks.has(playerId)) ranks.set(playerId, nextRank++)
  }
  return ranks
}

/** Results are written only for rooms on the previous or the current engine, with a matching live state. */
export function multiplayerResultEngineAccepted(room: Row, liveState: Row, currentEngineVersion: number): boolean {
  return [PREVIOUS_ENGINE_VERSION, currentEngineVersion].includes(int(room.engine_version) ?? -1) && int(liveState.engineVersion) === int(room.engine_version)
}

export interface MultiplayerResultRowsInput {
  room: Row
  players: Row[]
  liveState: Row
  /** attempt_number by user id, from multiplayer_daily_attempts of this room and challenge. */
  dailyAttemptByUser: Map<string, number>
  /** Used when the room row has no engine_version. */
  fallbackEngineVersion: number
  /** Used when the room has neither started_at nor created_at. */
  now: string
}

export interface MultiplayerResultRows {
  roomId: string
  roomCode: string
  competition: Competition
  seasonStartedAt: string
  humans: Row[]
  /** One row per human with an account, in multiplayer_results column names. */
  rows: Row[]
}

/**
 * The multiplayer_results rows of a finished room. Null when the room cannot write results
 * (unknown competition or visibility, missing id or code). Does not check tournamentComplete or
 * the engine version; the callers do.
 */
export function buildMultiplayerResultRows(input: MultiplayerResultRowsInput): MultiplayerResultRows | null {
  const { room, players, liveState, dailyAttemptByUser } = input
  const roomId = text(room.id)
  const roomCode = normalizeCode(room.code)
  const competition = validCompetition(room.competition)
  const visibility = validVisibility(room.visibility)
  if (!roomId || !roomCode || !competition || !visibility) return null

  const humans = resultHumanPlayers(players)
  const ranks = finalRankByPlayer(room, players, liveState)
  const dailyChallenge = roomDailyChallenge(room)
  const resultSettings = roomSettings(room)
  const seasonStartedAt = text(room.started_at) ?? text(room.created_at) ?? input.now
  const statsByPlayer = multiplayerResultStatsByPlayer(
    humans.map((player) => ({
      id: String(player.id),
      average: typeof player.average === 'number' ? player.average : null,
    })),
    liveState as MultiplayerCampaignLiveState,
    isRoundRobinCompetition(competition),
  )
  const rows = humans.map((player, index) => {
    const playerId = String(player.id)
    const userId = text(player.auth_user_id)
    const dailyAttempt = userId ? dailyAttemptByUser.get(userId) : undefined
    return {
      room_id: roomId,
      room_code: roomCode,
      competition,
      ...(competition === 'weekend' ? { weekend_event_id: text(resultSettings.weekendEventId) } : {}),
      user_id: userId,
      display_name: cleanName(player.display_name),
      is_member: player.is_member === true,
      final_rank: Math.max(1, ranks.get(playerId) ?? (ranks.size + index + 1)),
      engine_version: int(room.engine_version) ?? input.fallbackEngineVersion,
      server_verified: true,
      human_count: humans.length,
      season_started_at: seasonStartedAt,
      stars: resultSettings.stars === true,
      encyclopedia: resultSettings.encyclopedia === true,
      ...(dailyChallenge && dailyAttempt != null ? {
        daily_challenge_key: dailyChallenge.key,
        daily_attempt: dailyAttempt,
      } : {}),
      ...statsByPlayer.get(playerId),
    } as Row
  }).filter((row) => !!row.user_id)
  return { roomId, roomCode, competition, seasonStartedAt, humans, rows }
}
