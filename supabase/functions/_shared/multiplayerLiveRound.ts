// The shell around the engine's round builder, shared by the two room runtimes: the legacy Edge
// Function (multiplayer-room/index.ts, advanceLiveRound) and the Durable Object room (RoomDO,
// workers/mp-rooms, through RoomDeps.buildLiveRound of mpCore/room.ts). One implementation: the
// simulation room (English plays the Brasileirão schedule), the round number check, the cleaning of
// what the builder returns (cleanLiveState) and the end of a round-robin league after its last
// round (maybeCompleteRoundRobinLiveState).
//
// The engine comes in as a parameter (the bundle's buildAuthoritativeMultiplayerLiveRound and its
// limits, engineBundle.mjs): the Edge Function types the bundle with @deno-types and the Worker
// with engineBundle.d.ts, so this module imports neither the bundle nor anything outside Deno-clean
// files, and runs unchanged in Deno, workerd and Node.
import type { RoomLiveRoundInput, RoomLiveRoundResult } from './mpCore/room.ts'
import { cleanName, isRoundRobinCompetition, rankedLeagueTableRows, validCompetition } from './multiplayerResultRows.ts'
import { int, record, stat, text, textArray, type Row } from './rowValues.ts'

export type LiveRoundSpeed = 'normal' | 'fast'

// How many rows of top scorers and assists a round keeps (MULTIPLAYER_SCORER_ROWS_MAX and
// MULTIPLAYER_ASSIST_ROWS_MAX of the engine bundle, src/multiplayer.ts).
export interface LiveRoundRowLimits {
  MULTIPLAYER_SCORER_ROWS_MAX: number
  MULTIPLAYER_ASSIST_ROWS_MAX: number
}

// What the shell takes from the engine bundle (engineBundle.d.ts): the bundle module itself
// satisfies it.
export interface LiveRoundEngine extends LiveRoundRowLimits {
  // The version stamped on a round whose room row has no engine_version.
  ENGINE_VERSION: number
  buildAuthoritativeMultiplayerLiveRound(
    room: Record<string, unknown>,
    players: Record<string, unknown>[],
    speed?: LiveRoundSpeed,
  ): Record<string, unknown> | null
}

const PENALTY_KICK_BROADCAST_MINUTES = 4

function textMap(v: unknown): Row {
  const raw = record(v)
  const out: Row = {}
  for (const [key, value] of Object.entries(raw).slice(0, 80)) {
    const label = text(value)
    if (key && label) out[key.slice(0, 64)] = label.slice(0, 40)
  }
  return out
}

function activeConfirmedPlayers(players: Row[]): Row[] {
  return players.filter((p) => p.draft_status === 'confirmed')
}

function playerName(players: Row[], playerId: string | null): string | null {
  if (!playerId) return null
  const player = players.find((p) => String(p.id ?? '') === playerId)
  return player ? cleanName(player.display_name) : null
}

export function maybeCompleteRoundRobinLiveState(room: Row, players: Row[], liveState: Row): Row {
  if (!isRoundRobinCompetition(validCompetition(room.competition)) || liveState.tournamentComplete === true) return liveState
  const participants = activeConfirmedPlayers(players)
  if (participants.length < 2 || participants.length % 2 !== 0) return liveState
  const finalRound = (participants.length - 1) * 2
  const roundNumber = int(liveState.roundNumber) ?? (Number(room.current_round ?? 0) + 1)
  if (roundNumber < finalRound) return liveState
  const championPlayerId = text(rankedLeagueTableRows(liveState, room)[0]?.playerId)
  return {
    ...liveState,
    phase: 'finished',
    tournamentComplete: true,
    championPlayerId,
    championName: playerName(players, championPlayerId),
  }
}

function cleanLiveFixture(v: unknown, index: number): Row {
  const f = record(v)
  const homePlayerId = text(f.homePlayerId)
  const awayPlayerId = text(f.awayPlayerId)
  const homeName = cleanName(f.homeName)
  const awayName = cleanName(f.awayName)
  const homeGoals = int(f.homeGoals)
  const awayGoals = int(f.awayGoals)
  if (!homePlayerId || !awayPlayerId || homeGoals == null || awayGoals == null) throw new Error('invalid-live-fixture')
  const winnerPlayerId = text(f.winnerPlayerId)
  const duration = Math.max(90, Math.min(180, int(f.duration) ?? 90))
  const shootout = Array.isArray(f.shootout) ? f.shootout.slice(0, 30).map(cleanShootoutKick) : []
  const inferredBroadcastDuration = duration + shootout.length * PENALTY_KICK_BROADCAST_MINUTES
  const broadcastDuration = Math.max(
    duration,
    Math.min(240, Math.max(int(f.broadcastDuration) ?? inferredBroadcastDuration, inferredBroadcastDuration)),
  )
  return {
    id: text(f.id) ?? `m${index + 1}`,
    groupId: text(f.groupId),
    tieId: text(f.tieId),
    tieLeg: cleanTieLeg(f.tieLeg),
    homePlayerId,
    awayPlayerId,
    homeName,
    awayName,
    regularHomeGoals: nullableStat(f.regularHomeGoals, 20),
    regularAwayGoals: nullableStat(f.regularAwayGoals, 20),
    extraHomeGoals: nullableStat(f.extraHomeGoals, 20),
    extraAwayGoals: nullableStat(f.extraAwayGoals, 20),
    penaltyHomeGoals: nullableStat(f.penaltyHomeGoals, 20),
    penaltyAwayGoals: nullableStat(f.penaltyAwayGoals, 20),
    aggregateHomeGoals: nullableStat(f.aggregateHomeGoals, 200),
    aggregateAwayGoals: nullableStat(f.aggregateAwayGoals, 200),
    duration,
    broadcastDuration,
    homeGoals: Math.max(0, Math.min(20, homeGoals)),
    awayGoals: Math.max(0, Math.min(20, awayGoals)),
    events: Array.isArray(f.events) ? f.events.map(cleanLiveEvent).sort((a, b) => Number(a.minute) - Number(b.minute)) : [],
    incidents: Array.isArray(f.incidents) ? f.incidents.slice(0, 20).map(cleanLiveIncident).sort((a, b) => Number(a.minute) - Number(b.minute)) : [],
    shootout,
    winnerPlayerId,
    note: text(f.note),
  }
}

function nullableStat(v: unknown, max = 500): number | null {
  const n = int(v)
  return n == null ? null : Math.max(0, Math.min(max, n))
}

function cleanTieLeg(v: unknown): 1 | 2 | undefined {
  const n = int(v)
  return n === 1 || n === 2 ? n : undefined
}

function cleanLiveEvent(v: unknown): Row {
  const e = record(v)
  const minute = int(e.minute)
  const team = e.team === 'home' || e.team === 'away' ? e.team : null
  const scorer = text(e.scorer)
  if (minute == null || !team || !scorer) throw new Error('invalid-live-event')
  return {
    minute: Math.max(1, Math.min(120, minute)),
    team,
    scorer: scorer.slice(0, 40),
    assist: text(e.assist)?.slice(0, 40) ?? null,
    penalty: e.penalty === true,
    ownGoal: e.ownGoal === true,
  }
}

function cleanLiveIncident(v: unknown): Row {
  const e = record(v)
  const minute = int(e.minute)
  const icon = text(e.icon)
  const body = text(e.text)
  const team = e.team === 'home' || e.team === 'away' ? e.team : undefined
  const penalty = e.penalty === 'call' || e.penalty === 'scored' || e.penalty === 'missed' ? e.penalty : undefined
  if (minute == null || !icon || !body) throw new Error('invalid-live-incident')
  return {
    minute: Math.max(1, Math.min(240, minute)),
    icon: icon.slice(0, 4),
    text: body.slice(0, 140),
    team,
    penalty,
    taker: text(e.taker)?.slice(0, 40) ?? null,
  }
}

function cleanShootoutKick(v: unknown): Row {
  const kick = record(v)
  const team = kick.team === 'home' || kick.team === 'away' ? kick.team : null
  const taker = text(kick.taker)
  if (!team || !taker) throw new Error('invalid-shootout-kick')
  return {
    team,
    taker: taker.slice(0, 40),
    scored: kick.scored === true,
  }
}

function cleanTableRow(v: unknown): Row {
  const row = record(v)
  const playerId = text(row.playerId)
  if (!playerId) throw new Error('invalid-live-table-row')
  return {
    playerId,
    played: stat(row.played, 100),
    w: stat(row.w, 100),
    d: stat(row.d, 100),
    l: stat(row.l, 100),
    gf: stat(row.gf, 500),
    ga: stat(row.ga, 500),
    pts: stat(row.pts, 300),
  }
}

function cleanTableRows(v: unknown, maxRows: number): Row[] {
  return Array.isArray(v) ? v.slice(0, maxRows).map(cleanTableRow) : []
}

// How many seats one entry of a round's `groups` holds, by the competition of the room. A group
// stage plays groups of 4 (the World Cups, the Euro, the Copa América, the Club World Cup, the
// Libertadores, the Sudamericana and the Weekend League). A league room in two zones sends its
// zones there as well (leagueKnockoutZoneGroups, src/multiplayerLive.ts), and a zone is half the
// room: `teams / zones` of the league's regularPhase (src/engine/leagues.ts), 15 for ARGENTINA_FORMAT
// and for MLS_FORMAT. The room page draws the zone table from these rows and reads which games
// belong to the zone from these ids, so a zone cut to 4 showed 4 of its 15 clubs.
//
// The limit is the format's, not a ceiling for every room: a group larger than its competition
// plays is still cut. This module cannot import the league table (extensionless imports), so a new
// format in zones is a new row here; tests/mp-room-engine-rounds.test.ts compares the rows with the
// league table and plays every competition to its end against what the engine sends.
const LIVE_GROUP_SEATS = 4
const LIVE_ZONE_SEATS: ReadonlyMap<string, number> = new Map([
  ['argentina', 15],
  ['mls', 15],
])

export function liveGroupSeatsMax(competition: unknown): number {
  return (typeof competition === 'string' ? LIVE_ZONE_SEATS.get(competition) : undefined) ?? LIVE_GROUP_SEATS
}

function cleanGroupState(v: unknown, index: number, seatsMax: number): Row {
  const group = record(v)
  return {
    id: text(group.id) ?? String.fromCharCode(65 + index),
    playerIds: textArray(group.playerIds).slice(0, seatsMax),
    table: cleanTableRows(group.table, seatsMax),
  }
}

function cleanScorerRow(v: unknown): Row {
  const row = record(v)
  const playerId = text(row.playerId)
  const playerName = text(row.playerName)
  const scorer = text(row.scorer)
  if (!playerId || !playerName || !scorer) throw new Error('invalid-live-scorer')
  return {
    playerId,
    playerName: cleanName(playerName),
    scorer: scorer.slice(0, 40),
    goals: stat(row.goals, 200),
  }
}

function cleanAssistRow(v: unknown): Row {
  const row = record(v)
  const playerId = text(row.playerId)
  const playerName = text(row.playerName)
  const scorer = text(row.scorer)
  if (!playerId || !playerName || !scorer) throw new Error('invalid-live-assist')
  return {
    playerId,
    playerName: cleanName(playerName),
    scorer: scorer.slice(0, 40),
    assists: stat(row.assists, 200),
  }
}

function cleanBracketFixture(v: unknown, index: number): Row {
  const fixture = record(v)
  const homePlayerId = text(fixture.homePlayerId)
  const awayPlayerId = text(fixture.awayPlayerId)
  if (!homePlayerId || !awayPlayerId) throw new Error('invalid-live-bracket-fixture')
  return {
    id: text(fixture.id) ?? `b${index + 1}`,
    tieId: text(fixture.tieId),
    tieLeg: cleanTieLeg(fixture.tieLeg),
    homePlayerId,
    awayPlayerId,
    homeName: cleanName(fixture.homeName),
    awayName: cleanName(fixture.awayName),
    homeGoals: nullableStat(fixture.homeGoals, 20),
    awayGoals: nullableStat(fixture.awayGoals, 20),
    regularHomeGoals: nullableStat(fixture.regularHomeGoals, 20),
    regularAwayGoals: nullableStat(fixture.regularAwayGoals, 20),
    extraHomeGoals: nullableStat(fixture.extraHomeGoals, 20),
    extraAwayGoals: nullableStat(fixture.extraAwayGoals, 20),
    penaltyHomeGoals: nullableStat(fixture.penaltyHomeGoals, 20),
    penaltyAwayGoals: nullableStat(fixture.penaltyAwayGoals, 20),
    aggregateHomeGoals: nullableStat(fixture.aggregateHomeGoals, 200),
    aggregateAwayGoals: nullableStat(fixture.aggregateAwayGoals, 200),
    duration: nullableStat(fixture.duration, 180),
    winnerPlayerId: text(fixture.winnerPlayerId),
    note: text(fixture.note),
  }
}

function cleanBracketRound(v: unknown, index: number): Row {
  const round = record(v)
  const fixtures = Array.isArray(round.fixtures) ? round.fixtures.slice(0, 32).map(cleanBracketFixture) : []
  return {
    label: text(round.label) ?? `Mata-mata ${index + 1}`,
    fixtures,
    simulated: round.simulated === true,
  }
}

// `competition` is the competition of the room the round belongs to (multiplayer_rooms.competition):
// it sets how many seats a group keeps (liveGroupSeatsMax).
export function cleanLiveState(v: unknown, expectedRound: number, engine: LiveRoundRowLimits, competition: unknown): Row {
  const state = record(v)
  const groupSeatsMax = liveGroupSeatsMax(competition)
  const roundNumber = int(state.roundNumber)
  if (roundNumber !== expectedRound) throw new Error('invalid-live-round')
  const fixtures = Array.isArray(state.fixtures) ? state.fixtures.map(cleanLiveFixture) : []
  if (!fixtures.length) throw new Error('invalid-live-fixtures')
  const duration = int(state.duration)
  const fallbackDuration = fixtures.reduce((max, fixture) => Math.max(max, Number(fixture.broadcastDuration ?? fixture.duration ?? 90)), 90)
  const phase = state.phase === 'league' || state.phase === 'groups' || state.phase === 'knockout' || state.phase === 'finished'
    ? state.phase
    : undefined
  return {
    roundNumber,
    label: text(state.label) ?? `Rodada ${roundNumber}`,
    createdAt: text(state.createdAt) ?? new Date().toISOString(),
    status: 'complete',
    phase,
    knockoutStageLabel: text(state.knockoutStageLabel),
    knockoutLeg: cleanTieLeg(state.knockoutLeg),
    speed: state.speed === 'fast' ? 'fast' : 'normal',
    fixtures,
    readyPlayerIds: [],
    holdMs: stat(state.holdMs, 120_000),
    advancingPlayerIds: textArray(state.advancingPlayerIds),
    eliminatedPlayerIds: textArray(state.eliminatedPlayerIds),
    eliminationLabels: textMap(state.eliminationLabels),
    humanEliminationPhase: state.humanEliminationPhase === 'league' || state.humanEliminationPhase === 'groups' || state.humanEliminationPhase === 'knockout' ? state.humanEliminationPhase : undefined,
    humanEliminationLabel: text(state.humanEliminationLabel),
    allHumansEliminated: state.allHumansEliminated === true,
    tournamentComplete: state.tournamentComplete === true,
    championPlayerId: text(state.championPlayerId),
    championName: text(state.championName),
    groups: Array.isArray(state.groups) ? state.groups.slice(0, 12).map((group, index) => cleanGroupState(group, index, groupSeatsMax)) : undefined,
    table: cleanTableRows(state.table, 64),
    // Competition-wide accumulation (top scorers across every round), not just the current round;
    // previousScorers/previousAssists are the pre-round accumulations the engine attaches when the
    // state also carries simulated future goals, so clients can reveal the live table without
    // spoiling the simulation.
    scorers: Array.isArray(state.scorers) ? state.scorers.slice(0, engine.MULTIPLAYER_SCORER_ROWS_MAX).map(cleanScorerRow) : [],
    assists: Array.isArray(state.assists) ? state.assists.slice(0, engine.MULTIPLAYER_ASSIST_ROWS_MAX).map(cleanAssistRow) : [],
    previousScorers: Array.isArray(state.previousScorers)
      ? state.previousScorers.slice(0, engine.MULTIPLAYER_SCORER_ROWS_MAX).map(cleanScorerRow)
      : undefined,
    previousAssists: Array.isArray(state.previousAssists)
      ? state.previousAssists.slice(0, engine.MULTIPLAYER_ASSIST_ROWS_MAX).map(cleanAssistRow)
      : undefined,
    bracket: Array.isArray(state.bracket) ? state.bracket.slice(0, 8).map(cleanBracketRound) : [],
    duration: duration == null ? fallbackDuration : Math.max(90, Math.min(240, duration)),
  }
}

// The next round of a room, from its multiplayer_rooms and multiplayer_players rows: what
// advanceLiveRound stores as live_state. `expectedRound` is current_round + 1. Throws on a round the
// builder could not make or that does not pass cleanLiveState (the caller keeps the room in
// `ready` and tries again).
export function simulateLiveRound(engine: LiveRoundEngine, room: Row, players: Row[], speed: LiveRoundSpeed, expectedRound: number): Row {
  // English intentionally reuses the bundled Brasileirão round-robin schedule. Preserve the
  // English league/pool while adapting only that internal format discriminator.
  const simulationRoom = room.competition === 'english' ? { ...room, competition: 'brasileirao' } : room
  const authoritative = engine.buildAuthoritativeMultiplayerLiveRound(simulationRoom, players, speed)
  if (!authoritative || int(authoritative.roundNumber) !== expectedRound) throw new Error('invalid-live-round')
  const liveState = cleanLiveState(authoritative, expectedRound, engine, room.competition)
  return maybeCompleteRoundRobinLiveState(room, players, {
    ...liveState,
    engineVersion: int(room.engine_version) ?? engine.ENGINE_VERSION,
    readyPlayerIds: [],
  })
}

// The rows the round builder reads, from the Durable Object room's input. The room is in `ready`
// (a kickoff only runs there). The builder reads no code, visibility or host (src/multiplayerLive.ts),
// so the input does not carry them; a weekend room's settings are not here either: mp-api does
// not create weekend rooms on the Durable Object (workers/mp-api/src/roomCreate.ts).
export function roomLiveRoundRows(input: RoomLiveRoundInput): { room: Row; players: Row[] } {
  return {
    room: {
      id: input.room.id,
      competition: input.room.competition,
      league: input.room.league,
      mode: input.room.mode,
      capacity: input.room.capacity,
      status: 'ready',
      seed: input.room.seed,
      engine_version: input.room.engineVersion,
      current_round: input.room.currentRound,
      live_state: input.room.liveState,
      settings: { roundSpeed: input.speed, stars: input.room.stars, playStyle: input.room.playStyle },
    },
    players: input.players.map((player) => ({
      id: player.id,
      room_id: input.room.id,
      slot_number: player.slot,
      display_name: player.displayName,
      draft_status: player.draftStatus,
      is_cpu: player.isCpu,
      average: player.average,
      xi: player.xi,
      formation_id: player.formationId,
    })),
  }
}

// The shell's own refusals (invalid-live-round, invalid-live-fixture...). Anything else the engine
// throws is a bug of its own, answered as one code.
const LIVE_ROUND_ERROR = /^invalid-live-[a-z-]{1,40}$/

// RoomDeps.buildLiveRound of the Durable Object room: the same round as simulateLiveRound, as an
// answer instead of a throw. The reducer stamps createdAt, speed and engineVersion and keeps its
// own ready set; it logs the error code (live-round-failed) and retries the kickoff.
export function buildRoomLiveRound(input: RoomLiveRoundInput, engine: LiveRoundEngine): RoomLiveRoundResult {
  try {
    const rows = roomLiveRoundRows(input)
    return { ok: true, liveState: simulateLiveRound(engine, rows.room, rows.players, input.speed, input.room.currentRound + 1) }
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    return { ok: false, error: LIVE_ROUND_ERROR.test(code) ? code : 'live-round-exception' }
  }
}
