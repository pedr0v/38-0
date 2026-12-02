import type { ClubIdentity } from './clubIdentity'
import type { League, Mode, PlayStyle, XIEntry } from './engine/sim'
import { FORMATIONS } from './engine/formations'
import type { GameConfig } from './screens/Home'
import { L, tr } from './i18n'
import type { EngineSkew } from './engineSkew'
import type { MultiplayerDailyChallenge } from '../supabase/functions/_shared/multiplayerDaily'
import { multiplayerCompetitionRequiresPatronToCreate as requiresPatronToCreate } from '../supabase/functions/_shared/multiplayerEuropeanLeagues'
import { weekendRoomPoolKind, type WeekendDraftKind, type WeekendFormat, type WeekendPoolKind } from './weekendRotation'

export { multiplayerCampaignRecord } from '../supabase/functions/_shared/multiplayerResultStats'

export type MultiplayerCompetition = 'worldcup' | 'worldcup2026' | 'brasileirao' | 'brasileirao_knockout' | 'copadobrasil' | 'brasileirao2026' | 'english' | 'champions' | 'libertadores' | 'euro' | 'copaamerica' | 'clubworldcup' | 'bundesliga' | 'seriea' | 'ligue1' | 'ligamx' | 'argentina' | 'mls' | 'sudamericana' | 'weekend'
export type MultiplayerVisibility = 'public' | 'private'
export type MultiplayerRoomStatus = 'lobby' | 'drafting' | 'ready' | 'live' | 'finished'
export type MultiplayerPlayerStatus = 'joined' | 'drafting' | 'confirmed' | 'left'
export type MultiplayerLiveSpeed = 'normal' | 'fast'
export type MultiplayerLivePhase = 'league' | 'groups' | 'knockout' | 'finished'

export interface MultiplayerGoalEvent {
  minute: number
  team: 'home' | 'away'
  scorer: string
  assist?: string | null
  penalty?: boolean
  ownGoal?: boolean
}

export interface MultiplayerMatchIncident {
  minute: number
  icon: string
  text: string
  team?: 'home' | 'away'
  penalty?: 'call' | 'scored' | 'missed'
  taker?: string | null
}

export interface MultiplayerPenaltyKick {
  team: 'home' | 'away'
  taker: string
  scored: boolean
}

export interface MultiplayerLiveFixture {
  id: string
  groupId?: string | null
  tieId?: string | null
  tieLeg?: 1 | 2 | null
  homePlayerId: string
  awayPlayerId: string
  homeName: string
  awayName: string
  regularHomeGoals?: number
  regularAwayGoals?: number
  extraHomeGoals?: number
  extraAwayGoals?: number
  penaltyHomeGoals?: number | null
  penaltyAwayGoals?: number | null
  aggregateHomeGoals?: number | null
  aggregateAwayGoals?: number | null
  duration?: number
  homeGoals: number
  awayGoals: number
  events: MultiplayerGoalEvent[]
  incidents?: MultiplayerMatchIncident[]
  shootout?: MultiplayerPenaltyKick[]
  winnerPlayerId?: string | null
  note?: string | null
  broadcastDuration?: number
}

export interface MultiplayerBracketFixture {
  id: string
  tieId?: string | null
  tieLeg?: 1 | 2 | null
  homePlayerId: string
  awayPlayerId: string
  homeName: string
  awayName: string
  homeGoals?: number | null
  awayGoals?: number | null
  regularHomeGoals?: number | null
  regularAwayGoals?: number | null
  extraHomeGoals?: number | null
  extraAwayGoals?: number | null
  penaltyHomeGoals?: number | null
  penaltyAwayGoals?: number | null
  aggregateHomeGoals?: number | null
  aggregateAwayGoals?: number | null
  duration?: number | null
  winnerPlayerId?: string | null
  note?: string | null
}

export interface MultiplayerBracketRound {
  label: string
  fixtures: MultiplayerBracketFixture[]
  simulated?: boolean
}

export interface MultiplayerTableRow {
  playerId: string
  played: number
  w: number
  d: number
  l: number
  gf: number
  ga: number
  pts: number
}

export interface MultiplayerGroupState {
  id: string
  playerIds: string[]
  table: MultiplayerTableRow[]
}

export interface MultiplayerScorerRow {
  playerId: string
  playerName: string
  scorer: string
  goals: number
}

export interface MultiplayerAssistRow {
  playerId: string
  playerName: string
  scorer: string
  assists: number
}

// The stored scorers list accumulates the whole competition, so its cap must exceed the largest
// possible number of distinct (seat, scorer) pairs — 64 seats × 11 starters = 704 — or a scorer
// dropped from the tail would lose their previous goals when they score again.
export const MULTIPLAYER_SCORER_ROWS_MAX = 720

// Assists use the same (seat, player) cardinality as scorers and must retain the full competition
// history for an assister who appears again in a later round.
export const MULTIPLAYER_ASSIST_ROWS_MAX = 720

export interface MultiplayerLiveState {
  roundNumber: number
  label: string
  createdAt: string
  status: 'complete'
  phase?: MultiplayerLivePhase
  knockoutStageLabel?: string
  knockoutLeg?: 1 | 2
  speed: MultiplayerLiveSpeed
  fixtures: MultiplayerLiveFixture[]
  readyPlayerIds: string[]
  holdMs?: number
  advancingPlayerIds?: string[]
  eliminatedPlayerIds?: string[]
  eliminationLabels?: Record<string, string>
  humanEliminationPhase?: MultiplayerLivePhase
  humanEliminationLabel?: string
  allHumansEliminated?: boolean
  tournamentComplete?: boolean
  championPlayerId?: string | null
  championName?: string | null
  rankingPointsByPlayerId?: Record<string, number>
  groups?: MultiplayerGroupState[]
  table?: MultiplayerTableRow[]
  // Competition-wide top scorers accumulated through this round (plus the simulated remainder when
  // every human is already eliminated and the server finishes the tournament in one state).
  scorers?: MultiplayerScorerRow[]
  // Competition-wide top assists, accumulated on the same schedule as scorers.
  assists?: MultiplayerAssistRow[]
  // Accumulation up to the PREVIOUS round. Only written on states that also carry simulated future
  // goals, so the mid-broadcast table can be rebuilt without spoiling the simulated rounds; for
  // regular rounds the client derives the same baseline by subtracting the still-unrevealed goals.
  previousScorers?: MultiplayerScorerRow[]
  previousAssists?: MultiplayerAssistRow[]
  bracket?: MultiplayerBracketRound[]
  duration?: number
}

// Trilingual display name for server-generated CPU seats (squad title per language).
// Human players never carry this — their display_name is user text, not translatable.
export interface MultiplayerDisplayNames {
  pt: string
  en: string
  es: string
}

export interface MultiplayerAutoDraft {
  slotNumber: number
  displayName: string
  displayNames?: MultiplayerDisplayNames | null
  average: number
  xi: XIEntry[]
}

export interface MultiplayerChatMessage {
  id: string
  room_id: string
  player_id: string
  display_name: string
  is_member?: boolean
  is_admin?: boolean
  body: string
  created_at: string
}

export const MULTIPLAYER_TIMING = {
  lobbyTimeoutMs: 5 * 60 * 1000,
  draftTimeoutMs: 3 * 60 * 1000,
  roundStartTimeoutMs: 20 * 1000,
  roundReadyTimeoutMs: 20 * 1000,
  finishedAutoAbandonMs: 5 * 60 * 1000,
  liveTickMs: {
    normal: 240,
    fast: 60,
  },
} as const

export function multiplayerDraftTimeoutMs(_room?: unknown): number {
  return MULTIPLAYER_TIMING.draftTimeoutMs
}

export const MIN_MULTIPLAYER_HUMANS = 2
export const MULTIPLAYER_DEFAULT_FORMATION_ID = '4-3-3'
export const MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS = 90_000
export const MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS = 35_000
const PENALTY_KICK_BROADCAST_MINUTES = 4
const MULTIPLAYER_FORMATION_IDS = new Set(FORMATIONS.map((formation) => formation.id))

export const MULTIPLAYER_ROOM_SIZES: Record<MultiplayerCompetition, number[]> = {
  worldcup: [48],
  worldcup2026: [48],
  brasileirao: [20],
  brasileirao_knockout: [26],
  copadobrasil: [64],
  brasileirao2026: [20],
  english: [20],
  bundesliga: [18],
  seriea: [20],
  ligue1: [18],
  ligamx: [18],
  argentina: [30],
  mls: [30],
  champions: [36],
  libertadores: [32],
  euro: [24],
  copaamerica: [16],
  clubworldcup: [32],
  sudamericana: [32],
  weekend: [32],
}

export interface MultiplayerRoomSettings {
  /** Trusted persisted pin; snapshots expose it separately to clients. */
  catalogRevision?: string
  weekendSeededHumans?: boolean
  weekendEventId?: string
  // Weekend rotation draw (src/weekendRotation.ts). The server draws and stores it; clients read it.
  weekendRotation?: number
  draftKind?: WeekendDraftKind
  pool?: WeekendPoolKind
  format?: WeekendFormat
  formationId?: string
  lobbyReadyAt?: string
  memberRoom?: boolean
  // Host-owned draft visibility. Encyclopedia rooms hide ratings and player clues end to end.
  encyclopedia?: boolean
  // Broadcast speed chosen by the host; the server reads it on every kickoff path (manual start,
  // non-host auto-start and server auto-advance) so the round never inherits a non-host client's
  // local state.
  roundSpeed?: MultiplayerLiveSpeed
  // Host-chosen play style for every XI in the room, mirroring the single-player option.
  playStyle?: PlayStyle
  // ⭐ Star mode: the draft pool is trimmed to the heavyweights, so there are no zebras to
  // stumble into. Available for every competition and chosen by the host at creation.
  stars?: boolean
  // Server-authored Arena of the Day identity/config. Clients display and echo room state only;
  // create/join rules are derived again by multiplayer-room.
  dailyChallenge?: MultiplayerDailyChallenge | null
}

export interface MultiplayerRoom {
  id: string
  code: string
  visibility: MultiplayerVisibility
  competition: MultiplayerCompetition
  league: League
  mode: Mode
  capacity: number
  status: MultiplayerRoomStatus
  seed: number
  // Assigned once when the room is created. Result-affecting gates must use this stored value,
  // never the browser's current engine, so an in-flight tournament cannot change rules mid-room.
  engine_version?: number
  host_player_id: string | null
  current_round: number
  live_state: MultiplayerLiveState | null
  settings?: MultiplayerRoomSettings | null
  created_at: string
  updated_at: string
  started_at: string | null
}

// One recorded draft action: ['r'] = squad re-roll, ['p', playerIndex, slotIndex] = pick,
// ['s', fromSlot, toSlot] = the signed player of `fromSlot` moved to `toSlot` (and the player of
// `toSlot`, if any, to `fromSlot`; the rule is src/engine/draftSwap.ts).
// The server stores each seat's ops (multiplayer_players.draft_ops) as the source of truth for
// what that seat already saw; snapshots only ever carry the viewer's own ops.
export type MultiplayerDraftTraceOp = ['r'] | ['p', number, number] | ['s', number, number]

export interface MultiplayerPlayer {
  id: string
  room_id: string
  user_key: string | null
  slot_number: number
  display_name: string
  display_names?: MultiplayerDisplayNames | null
  formation_id?: string | null
  is_cpu?: boolean
  is_member?: boolean
  is_patron?: boolean
  is_admin?: boolean
  club_identity?: ClubIdentity
  equipped_frame_key?: string | null
  // The displayed medal beside a patron frame. Older functions omit it.
  equipped_medal_key?: string | null
  draft_status: MultiplayerPlayerStatus
  picks_count: number
  average: number | null
  xi: XIEntry[] | null
  confirmed_at: string | null
  joined_at: string
  last_seen_at: string
  presence_idle?: boolean
  draft_ops?: MultiplayerDraftTraceOp[] | null
}

export interface MultiplayerSnapshot {
  room: MultiplayerRoom
  players: MultiplayerPlayer[]
}

function localizedDisplayName(player: MultiplayerPlayer): string {
  const names = player.display_names
  if (!names || typeof names !== 'object') return player.display_name
  const name = tr(names)
  return typeof name === 'string' && name.trim() ? name : player.display_name
}

// Display-only localization of a server snapshot. CPU seats carry their squad title in all three
// languages (display_names, engine v2+); the canonical single-language strings baked into
// display_name and live_state (fixtures, bracket, scorers, assists, championName) stay untouched on the
// wire — the server's opaque snapshot-version token stays tied to the raw snapshot object — and
// are swapped here, at render time, via tr(). Rooms from before display_names existed come back
// unchanged (same reference).
export function localizeMultiplayerSnapshot(snapshot: MultiplayerSnapshot | null): MultiplayerSnapshot | null {
  if (!snapshot) return null
  const nameById = new Map<string, string>()
  const players = snapshot.players.map((player) => {
    const name = localizedDisplayName(player)
    if (name === player.display_name) return player
    nameById.set(player.id, name)
    return { ...player, display_name: name }
  })
  if (nameById.size === 0) return snapshot
  const rename = (playerId: string | null | undefined, fallback: string): string =>
    (playerId ? nameById.get(playerId) : undefined) ?? fallback
  const liveState = snapshot.room.live_state
  const live = liveState
    ? {
      ...liveState,
      fixtures: liveState.fixtures.map((fixture) => ({
        ...fixture,
        homeName: rename(fixture.homePlayerId, fixture.homeName),
        awayName: rename(fixture.awayPlayerId, fixture.awayName),
      })),
      championName: liveState.championPlayerId
        ? nameById.get(liveState.championPlayerId) ?? liveState.championName
        : liveState.championName,
      bracket: liveState.bracket?.map((round) => ({
        ...round,
        fixtures: round.fixtures.map((fixture) => ({
          ...fixture,
          homeName: rename(fixture.homePlayerId, fixture.homeName),
          awayName: rename(fixture.awayPlayerId, fixture.awayName),
        })),
      })),
      scorers: liveState.scorers?.map((row) => ({
        ...row,
        playerName: rename(row.playerId, row.playerName),
      })),
      assists: liveState.assists?.map((row) => ({
        ...row,
        playerName: rename(row.playerId, row.playerName),
      })),
      previousScorers: liveState.previousScorers?.map((row) => ({
        ...row,
        playerName: rename(row.playerId, row.playerName),
      })),
      previousAssists: liveState.previousAssists?.map((row) => ({
        ...row,
        playerName: rename(row.playerId, row.playerName),
      })),
    }
    : liveState
  return { ...snapshot, players, room: { ...snapshot.room, live_state: live } }
}

export interface MultiplayerRoomSummary {
  room: {
    id: string
    code: string
    competition: MultiplayerCompetition
    capacity: number
    status: MultiplayerRoomStatus
    settings: { lobbyReadyAt: string | null; stars?: boolean; encyclopedia?: boolean; dailyChallenge?: MultiplayerDailyChallenge | null }
    updated_at: string
  }
  humanCount: number
  onlineHumans: number
  confirmedHumans: number
  cpuCount: number
  memberRoom?: boolean
  hostName: string | null
  hostIsMember?: boolean
  hostIsAdmin?: boolean
}

export interface MultiplayerSession {
  roomCode: string
  playerId: string
  playerToken: string
}

export function isWorldCupMultiplayerCompetition(competition: MultiplayerCompetition): competition is 'worldcup' | 'worldcup2026' {
  return competition === 'worldcup' || competition === 'worldcup2026'
}

export function isBrasileiraoMultiplayerCompetition(competition: MultiplayerCompetition): competition is 'brasileirao' | 'brasileirao_knockout' | 'copadobrasil' | 'brasileirao2026' {
  return competition === 'brasileirao' || competition === 'brasileirao_knockout' || competition === 'copadobrasil' || competition === 'brasileirao2026'
}

/**
 * A league phase followed by a knockout (the 'knockout2002' mode): the 2002 Brasileirão room, and the
 * Liga MX, Argentina and MLS rooms, which play the format of their league row (src/engine/leagues.ts).
 */
export function isLeagueKnockoutMultiplayerCompetition(competition: MultiplayerCompetition): boolean {
  return competition !== 'weekend' && multiplayerCompetitionConfig(competition).mode === 'knockout2002'
}

export function isRoundRobinMultiplayerCompetition(competition: MultiplayerCompetition): competition is 'brasileirao' | 'brasileirao2026' | 'english' | 'bundesliga' | 'seriea' | 'ligue1' {
  return competition === 'brasileirao' || competition === 'brasileirao2026' || competition === 'english'
    || competition === 'bundesliga' || competition === 'seriea' || competition === 'ligue1'
}

export function multiplayerCompetitionLabel(competition: MultiplayerCompetition): string {
  if (competition === 'weekend') return L('Liga do Fim de Semana', 'Weekend League', 'Liga del Fin de Semana')
  if (competition === 'worldcup') return L('Copa do Mundo · Clássica', 'World Cup · Classic', 'Copa del Mundo · Clásica')
  if (competition === 'worldcup2026') return L('Copa do Mundo · 2026', 'World Cup · 2026', 'Copa del Mundo · 2026')
  if (competition === 'brasileirao_knockout') return L('Brasileirão · Mata-Mata', 'Brasileirão · Mata-Mata', 'Brasileirão · Mata-Mata')
  if (competition === 'copadobrasil') return L('Copa do Brasil', 'Copa do Brasil', 'Copa do Brasil')
  if (competition === 'brasileirao2026') return L('Brasileirão · 2026', 'Brasileirão · 2026', 'Brasileirão · 2026')
  if (competition === 'english') return L('Premier League', 'Premier League', 'Premier League')
  if (competition === 'bundesliga') return L('Bundesliga', 'Bundesliga', 'Bundesliga')
  if (competition === 'seriea') return L('Serie A', 'Serie A', 'Serie A')
  if (competition === 'ligue1') return L('Ligue 1', 'Ligue 1', 'Ligue 1')
  if (competition === 'ligamx') return L('Liga MX', 'Liga MX', 'Liga MX')
  if (competition === 'argentina') return L('Campeonato Argentino', 'Argentine League', 'Campeonato Argentino')
  if (competition === 'mls') return L('MLS', 'MLS', 'MLS')
  if (competition === 'champions') return L('Champions League', 'Champions League', 'Champions League')
  if (competition === 'libertadores') return L('Copa Libertadores', 'Copa Libertadores', 'Copa Libertadores')
  if (competition === 'euro') return L('Eurocopa', 'UEFA Euro', 'Eurocopa')
  if (competition === 'copaamerica') return L('Copa América', 'Copa América', 'Copa América')
  if (competition === 'clubworldcup') return L('Copa do Mundo de Clubes', 'Club World Cup', 'Copa Mundial de Clubes')
  if (competition === 'sudamericana') return L('Copa Sul-Americana', 'Copa Sudamericana', 'Copa Sudamericana')
  return L('Brasileirão · Clássico', 'Brasileirão · Classic', 'Brasileirão · Clásico')
}

export function multiplayerCpuName(competition: MultiplayerCompetition, slot: number): string {
  if (isWorldCupMultiplayerCompetition(competition) || competition === 'euro' || competition === 'copaamerica') return `Seleção CPU ${String(slot).padStart(2, '0')}`
  return `CPU ${String(slot).padStart(2, '0')}`
}

export function multiplayerCompetitionConfig(competition: MultiplayerCompetition): Pick<GameConfig, 'league' | 'mode'> {
  if (competition === 'weekend') return { league: 'brasileirao', mode: 'copadobrasil' }
  if (competition === 'worldcup') return { league: 'selecoes', mode: 'worldcup' }
  if (competition === 'worldcup2026') return { league: 'wc2026', mode: 'worldcup' }
  if (competition === 'brasileirao_knockout') return { league: 'brasileirao', mode: 'knockout2002' }
  if (competition === 'copadobrasil') return { league: 'brasileirao', mode: 'copadobrasil' }
  if (competition === 'brasileirao2026') return { league: 'brasileirao2026', mode: 'roundRobin' }
  if (competition === 'english') return { league: 'english', mode: 'roundRobin' }
  if (competition === 'bundesliga') return { league: 'bundesliga', mode: 'roundRobin' }
  if (competition === 'seriea') return { league: 'seriea', mode: 'roundRobin' }
  if (competition === 'ligue1') return { league: 'ligue1', mode: 'roundRobin' }
  if (competition === 'ligamx') return { league: 'ligamx', mode: 'knockout2002' }
  if (competition === 'argentina') return { league: 'argentina', mode: 'knockout2002' }
  if (competition === 'mls') return { league: 'mls', mode: 'knockout2002' }
  if (competition === 'champions') return { league: 'champions', mode: 'champions' }
  if (competition === 'libertadores') return { league: 'libertadores', mode: 'libertadores' }
  if (competition === 'euro') return { league: 'euro', mode: 'euro' }
  if (competition === 'copaamerica') return { league: 'copaamerica', mode: 'copaamerica' }
  if (competition === 'clubworldcup') return { league: 'clubworldcup', mode: 'clubworldcup' }
  if (competition === 'sudamericana') return { league: 'sudamericana', mode: 'sudamericana' }
  return { league: 'brasileirao', mode: 'roundRobin' }
}

export function multiplayerRoomSizes(competition: MultiplayerCompetition): number[] {
  return MULTIPLAYER_ROOM_SIZES[competition]
}

export function multiplayerRoomMinimumHumans(room: Pick<MultiplayerRoom, 'settings'> | Pick<MultiplayerRoomSummary['room'], 'settings'>): number {
  return room.settings?.dailyChallenge?.minimumHumans ?? MIN_MULTIPLAYER_HUMANS
}

export function multiplayerCompetitionRequiresMemberToCreate(competition: MultiplayerCompetition): boolean {
  return competition === 'champions' || competition === 'brasileirao2026' || competition === 'libertadores' || competition === 'euro' || competition === 'copaamerica' || competition === 'clubworldcup' || competition === 'sudamericana'
}

/**
 * Only an active Patrono creates a room of this competition (the European and the Americas league
 * rooms and the Copa Sudamericana). The server throws 'patron-required' (multiplayer-room
 * createRoom). Anyone joins with the code or the link.
 */
export function multiplayerCompetitionRequiresPatronToCreate(competition: MultiplayerCompetition): boolean {
  return requiresPatronToCreate(competition)
}

export function isValidMultiplayerRoomSize(competition: MultiplayerCompetition, capacity: number): boolean {
  return MULTIPLAYER_ROOM_SIZES[competition].includes(capacity)
}

const MULTIPLAYER_PLAY_STYLES: PlayStyle[] = ['defensive', 'balanced', 'offensive']

export function multiplayerRoomPlayStyle(room: Pick<MultiplayerRoom, 'settings'>): PlayStyle {
  const style = room.settings?.playStyle
  return style && MULTIPLAYER_PLAY_STYLES.includes(style) ? style : 'balanced'
}

export function multiplayerRoomFormationId(room: Pick<MultiplayerRoom, 'settings'>): string {
  const id = room.settings?.formationId
  return id && MULTIPLAYER_FORMATION_IDS.has(id) ? id : MULTIPLAYER_DEFAULT_FORMATION_ID
}

export function multiplayerPlayerFormationId(
  player: Pick<MultiplayerPlayer, 'formation_id'> | null | undefined,
  fallbackRoom?: Pick<MultiplayerRoom, 'settings'> | null,
): string {
  const id = player?.formation_id
  if (id && MULTIPLAYER_FORMATION_IDS.has(id)) return id
  return fallbackRoom ? multiplayerRoomFormationId(fallbackRoom) : MULTIPLAYER_DEFAULT_FORMATION_ID
}

export function defaultMultiplayerGameConfig(
  room: MultiplayerRoom,
  player: MultiplayerPlayer,
  seed: number,
): GameConfig {
  return {
    weekendPool: room.competition === 'weekend',
    ...(room.competition === 'weekend' && weekendRoomPoolKind(room) !== 'full' ? { weekendPoolKind: weekendRoomPoolKind(room) } : {}),
    league: room.league,
    mode: room.mode,
    formationId: multiplayerPlayerFormationId(player, room),
    style: multiplayerRoomPlayStyle(room),
    teamName: player.display_name.trim() || 'MULTIPLAYER FC',
    encyclopedia: room.settings?.encyclopedia === true,
    manager: false,
    stars: room.settings?.stars === true,
    seed,
    paid: false,
    // A room plays the version the server created it on, to the end.
    ...(room.engine_version !== undefined ? { engineVersion: room.engine_version } : {}),
  }
}

export type MultiplayerRoomEventKind = 'eliminated' | 'left' | 'returned'

export interface MultiplayerRoomEvent {
  id: string
  kind: MultiplayerRoomEventKind
  playerId: string
  playerName: string
  createdAt: string
  isMember?: boolean
  isAdmin?: boolean
}

export interface MultiplayerPresencePlayerState {
  online: boolean
  absentSince: number | null
  absentNotified: boolean
}

export type MultiplayerPresenceNoticeState = Record<string, MultiplayerPresencePlayerState>

interface MultiplayerPresenceTransitionOptions {
  offlineAfterMs?: number
  debounceMs?: number
}

function eventPlayer(snapshot: MultiplayerSnapshot | null, playerId: string): MultiplayerPlayer | null {
  return snapshot?.players.find((player) => player.id === playerId) ?? null
}

function eventPlayerName(previous: MultiplayerSnapshot | null, next: MultiplayerSnapshot, playerId: string): string {
  return eventPlayer(next, playerId)?.display_name
    ?? eventPlayer(previous, playerId)?.display_name
    ?? playerId.slice(0, 6)
}

function eventPlayerMember(previous: MultiplayerSnapshot | null, next: MultiplayerSnapshot, playerId: string): boolean {
  return eventPlayer(next, playerId)?.is_member === true || eventPlayer(previous, playerId)?.is_member === true
}

function eventPlayerAdmin(previous: MultiplayerSnapshot | null, next: MultiplayerSnapshot, playerId: string): boolean {
  return eventPlayer(next, playerId)?.is_admin === true || eventPlayer(previous, playerId)?.is_admin === true
}

function eventPlayerCpu(previous: MultiplayerSnapshot | null, next: MultiplayerSnapshot, playerId: string): boolean {
  return eventPlayer(next, playerId)?.is_cpu === true || eventPlayer(previous, playerId)?.is_cpu === true
}

function roomEvent(
  previous: MultiplayerSnapshot | null,
  next: MultiplayerSnapshot,
  kind: MultiplayerRoomEventKind,
  playerId: string,
): MultiplayerRoomEvent {
  const createdAt = kind === 'eliminated'
    ? next.room.live_state?.createdAt ?? next.room.updated_at
    : next.room.updated_at
  const marker = kind === 'eliminated'
    ? `${next.room.live_state?.roundNumber ?? next.room.current_round}:${createdAt}`
    : createdAt
  return {
    id: `${kind}:${playerId}:${marker}`,
    kind,
    playerId,
    playerName: eventPlayerName(previous, next, playerId),
    createdAt,
    isMember: eventPlayerMember(previous, next, playerId),
    isAdmin: eventPlayerAdmin(previous, next, playerId),
  }
}

export function multiplayerSnapshotTransitionEvents(
  previous: MultiplayerSnapshot | null,
  next: MultiplayerSnapshot | null,
): MultiplayerRoomEvent[] {
  if (!previous || !next || previous.room.id !== next.room.id) return []
  const events: MultiplayerRoomEvent[] = []
  const previousEliminated = new Set(previous.room.live_state?.eliminatedPlayerIds ?? [])
  for (const playerId of next.room.live_state?.eliminatedPlayerIds ?? []) {
    if (eventPlayerCpu(previous, next, playerId)) continue
    if (!previousEliminated.has(playerId)) events.push(roomEvent(previous, next, 'eliminated', playerId))
  }

  if (disconnectNoticesActive(next)) {
    const previousStatus = new Map(previous.players.map((player) => [player.id, player.draft_status]))
    for (const player of next.players) {
      if (player.is_cpu || player.draft_status !== 'left') continue
      if (previousStatus.get(player.id) !== 'left') events.push(roomEvent(previous, next, 'left', player.id))
    }
  }
  return events
}

export function multiplayerPlayerOnline(
  player: Pick<MultiplayerPlayer, 'last_seen_at'>,
  nowMs: number,
  offlineAfterMs = MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS,
): boolean {
  const seen = Date.parse(player.last_seen_at)
  return Number.isFinite(seen) && nowMs - seen < offlineAfterMs
}

function presenceNoticeEvent(player: MultiplayerPlayer, kind: 'left' | 'returned', nowMs: number): MultiplayerRoomEvent {
  const createdAt = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString()
  return {
    id: `${kind}:${player.id}:presence:${createdAt}`,
    kind,
    playerId: player.id,
    playerName: player.display_name || player.id.slice(0, 6),
    createdAt,
    isMember: player.is_member === true,
    isAdmin: player.is_admin === true,
  }
}

function disconnectNoticesActive(snapshot: MultiplayerSnapshot): boolean {
  return snapshot.room.status === 'live' && (snapshot.room.live_state?.fixtures.length ?? 0) > 0
}

export function multiplayerPresenceTransitionEvents(
  previousState: MultiplayerPresenceNoticeState | null | undefined,
  snapshot: MultiplayerSnapshot | null,
  nowMs: number,
  options: MultiplayerPresenceTransitionOptions = {},
): { state: MultiplayerPresenceNoticeState; events: MultiplayerRoomEvent[] } {
  if (!snapshot || !disconnectNoticesActive(snapshot)) return { state: {}, events: [] }
  const offlineAfterMs = options.offlineAfterMs ?? MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS
  const debounceMs = options.debounceMs ?? MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS
  const previous = previousState ?? {}
  const state: MultiplayerPresenceNoticeState = {}
  const events: MultiplayerRoomEvent[] = []

  for (const player of snapshot.players) {
    if (player.is_cpu || player.draft_status === 'left' || player.draft_status !== 'confirmed') continue
    const prev = previous[player.id]
    // Idle seats still have an active heartbeat. Their deliberately aged last_seen_at keeps them
    // out of ready counts, but must not manufacture a disconnect/reconnect notice pair.
    const online = player.presence_idle === true || multiplayerPlayerOnline(player, nowMs, offlineAfterMs)
    if (online) {
      if (prev && !prev.online && prev.absentNotified) {
        events.push(presenceNoticeEvent(player, 'returned', nowMs))
      }
      state[player.id] = { online: true, absentSince: null, absentNotified: false }
      continue
    }

    if (!prev) {
      state[player.id] = { online: false, absentSince: null, absentNotified: false }
      continue
    }

    const absentSince = prev.online ? nowMs : prev.absentSince
    const elapsed = absentSince == null ? 0 : nowMs - absentSince
    const absentNotified = prev.absentNotified || (absentSince != null && elapsed >= debounceMs)
    if (!prev.absentNotified && absentNotified) {
      events.push(presenceNoticeEvent(player, 'left', nowMs))
    }
    state[player.id] = { online: false, absentSince, absentNotified }
  }

  return { state, events }
}

export function deriveMultiplayerDraftSeed(roomSeed: number, slotNumber: number): number {
  // Keep every player deterministic but distinct inside the same room.
  return ((roomSeed >>> 0) ^ Math.imul(slotNumber + 1, 0x9e3779b1)) >>> 0
}

export function multiplayerLiveTickMs(speed: MultiplayerLiveSpeed = 'normal'): number {
  return MULTIPLAYER_TIMING.liveTickMs[speed] ?? MULTIPLAYER_TIMING.liveTickMs.normal
}

export function multiplayerLiveDurationMs(speed: MultiplayerLiveSpeed = 'normal', duration = 90): number {
  return Math.max(90, duration) * multiplayerLiveTickMs(speed)
}

// A device clock that runs behind the server would freeze the broadcast at 0' for a whole round.
// Server time (serverNowMs) is the source of truth; the local anchor is the floor that keeps the
// broadcast running even when no server-time sample has landed yet.
export function multiplayerBroadcastNow(
  createdAt: string | null | undefined,
  serverNowMs: number,
  anchor: { localAt: number } | null,
  localNowMs: number,
): number {
  const createdMs = Date.parse(createdAt ?? '')
  if (!Number.isFinite(createdMs) || !anchor) return serverNowMs
  return Math.max(serverNowMs, createdMs + Math.max(0, localNowMs - anchor.localAt))
}

export function multiplayerPlayerIdleForMs(lastActivityAtMs: number, localNowMs: number, afkAfterMs: number): number {
  if (!Number.isFinite(lastActivityAtMs) || lastActivityAtMs <= 0 || !Number.isFinite(localNowMs)) return 0
  const elapsed = Math.max(0, localNowMs - lastActivityAtMs)
  return elapsed >= afkAfterMs ? elapsed : 0
}

export type MultiplayerFixtureClock = number | ((fixture: MultiplayerLiveFixture) => number)

export function multiplayerFixtureBroadcastDuration(fixture: Pick<MultiplayerLiveFixture, 'duration' | 'broadcastDuration' | 'shootout'>): number {
  const duration = fixture.duration ?? 90
  const shootoutDuration = (fixture.shootout?.length ?? 0) * PENALTY_KICK_BROADCAST_MINUTES
  return Math.max(fixture.broadcastDuration ?? duration, duration + shootoutDuration)
}

export function multiplayerFixtureClock(clock: MultiplayerFixtureClock, fixture: MultiplayerLiveFixture): number {
  return typeof clock === 'function' ? clock(fixture) : clock
}

export function multiplayerFixtureBroadcastComplete(fixture: MultiplayerLiveFixture, clock: MultiplayerFixtureClock): boolean {
  return multiplayerFixtureClock(clock, fixture) >= multiplayerFixtureBroadcastDuration(fixture)
}

export function multiplayerLiveBracketNote(
  fixture: Pick<MultiplayerLiveFixture, 'duration' | 'note' | 'shootout'>,
  clock: number,
  final: boolean,
): MultiplayerBracketFixture['note'] {
  const duration = fixture.duration ?? 90
  if ((fixture.shootout?.length ?? 0) > 0 && clock >= duration) return 'penaltis'
  if ((fixture.note === 'prorrogacao' || duration > 90) && final) return 'prorrogacao'
  return null
}

export function multiplayerLiveStateBroadcastDuration(liveState: MultiplayerLiveState | null): number {
  if (!liveState) return 90
  return Math.max(
    liveState.duration ?? 90,
    ...liveState.fixtures.map((fixture) => multiplayerFixtureBroadcastDuration(fixture)),
  )
}

export function multiplayerLiveStateBroadcastComplete(liveState: MultiplayerLiveState | null, clock: MultiplayerFixtureClock): boolean {
  return !!liveState && liveState.fixtures.every((fixture) => multiplayerFixtureBroadcastComplete(fixture, clock))
}

export function multiplayerLiveRoundHasGroupFixtures(liveState: MultiplayerLiveState | null): boolean {
  return !!liveState?.fixtures.some((fixture) => !!fixture.groupId)
}

export function sortMultiplayerScorerRows(rows: MultiplayerScorerRow[]): MultiplayerScorerRow[] {
  return rows.sort((a, b) => b.goals - a.goals || a.scorer.localeCompare(b.scorer) || a.playerName.localeCompare(b.playerName))
}

export function sortMultiplayerAssistRows(rows: MultiplayerAssistRow[]): MultiplayerAssistRow[] {
  return rows.sort((a, b) => b.assists - a.assists || a.scorer.localeCompare(b.scorer) || a.playerName.localeCompare(b.playerName))
}

// Top scorers to display while the round broadcast is running. `liveState.scorers` accumulates the
// whole competition INCLUDING the full current round (and any simulated remainder), so mid-broadcast
// we rebuild "accumulated up to the previous round + goals revealed so far":
// - when the server wrote `previousScorers` (states that carry simulated future goals), seed from it
//   and add the revealed current-round events on top;
// - otherwise derive the same view by removing the still-unrevealed current-round goals from the
//   final list. Legacy states whose accumulation was truncated at 30 rows degrade gracefully: a
//   truncated scorer simply reappears with their new goals, matching the post-broadcast table.
export function revealedMultiplayerScorers(
  liveState: MultiplayerLiveState | null,
  clock?: MultiplayerFixtureClock,
): MultiplayerScorerRow[] | undefined {
  if (!liveState) return undefined
  if (clock == null || multiplayerLiveStateBroadcastComplete(liveState, clock)) return liveState.scorers
  const usePrevious = !!liveState.previousScorers
  const rows = new Map<string, MultiplayerScorerRow>()
  for (const row of (usePrevious ? liveState.previousScorers : liveState.scorers) ?? []) {
    rows.set(`${row.playerId}|${row.scorer}`, { ...row })
  }
  for (const fixture of liveState.fixtures) {
    const fixtureClock = multiplayerFixtureClock(clock, fixture)
    for (const event of fixture.events ?? []) {
      if (event.ownGoal) continue
      const revealed = event.minute <= fixtureClock
      if (revealed !== usePrevious) continue
      const playerId = event.team === 'home' ? fixture.homePlayerId : fixture.awayPlayerId
      const playerName = event.team === 'home' ? fixture.homeName : fixture.awayName
      const key = `${playerId}|${event.scorer}`
      const current = rows.get(key) ?? { playerId, playerName, scorer: event.scorer, goals: 0 }
      current.goals += usePrevious ? 1 : -1
      rows.set(key, current)
    }
  }
  return sortMultiplayerScorerRows(Array.from(rows.values()).filter((row) => row.goals > 0)).slice(0, 30)
}

// Top assists follow the same reveal rules as scorers. Legacy live states have no assists arrays;
// those rooms start with an empty table and begin accumulating when their next round is built.
export function revealedMultiplayerAssists(
  liveState: MultiplayerLiveState | null,
  clock?: MultiplayerFixtureClock,
): MultiplayerAssistRow[] | undefined {
  if (!liveState) return undefined
  if (clock == null || multiplayerLiveStateBroadcastComplete(liveState, clock)) return liveState.assists ?? []
  const usePrevious = !!liveState.previousAssists
  const rows = new Map<string, MultiplayerAssistRow>()
  for (const row of (usePrevious ? liveState.previousAssists : liveState.assists) ?? []) {
    rows.set(`${row.playerId}|${row.scorer}`, { ...row })
  }
  for (const fixture of liveState.fixtures) {
    const fixtureClock = multiplayerFixtureClock(clock, fixture)
    for (const event of fixture.events ?? []) {
      if (!event.assist || event.penalty || event.ownGoal) continue
      const revealed = event.minute <= fixtureClock
      if (revealed !== usePrevious) continue
      const playerId = event.team === 'home' ? fixture.homePlayerId : fixture.awayPlayerId
      const playerName = event.team === 'home' ? fixture.homeName : fixture.awayName
      const key = `${playerId}|${event.assist}`
      const current = rows.get(key) ?? { playerId, playerName, scorer: event.assist, assists: 0 }
      current.assists += usePrevious ? 1 : -1
      rows.set(key, current)
    }
  }
  return sortMultiplayerAssistRows(Array.from(rows.values()).filter((row) => row.assists > 0)).slice(0, 30)
}

export function revealedMultiplayerLiveState(
  liveState: MultiplayerLiveState | null,
  roomStatus: MultiplayerRoomStatus | undefined,
  liveComplete: boolean,
): MultiplayerLiveState | null {
  if (!liveState) return null
  if (roomStatus !== 'live' || liveComplete) return liveState
  const groupRound = multiplayerLiveRoundHasGroupFixtures(liveState)
  const leagueRound = !groupRound
    && !liveState.bracket?.length
    && !!liveState.table?.length
    && (
      liveState.phase === 'league'
      || (liveState.phase === 'finished'
        && liveState.fixtures.length > 0
        && liveState.fixtures.every((fixture) => fixture.winnerPlayerId == null))
    )
  if (!groupRound && !leagueRound) return liveState
  return {
    ...liveState,
    phase: groupRound ? 'groups' : 'league',
    advancingPlayerIds: undefined,
    eliminatedPlayerIds: undefined,
    eliminationLabels: undefined,
    humanEliminationPhase: undefined,
    humanEliminationLabel: undefined,
    allHumansEliminated: undefined,
    tournamentComplete: undefined,
    championPlayerId: null,
    championName: null,
    bracket: undefined,
  }
}

export function multiplayerVisibleBracketRounds(
  liveState: MultiplayerLiveState | null,
  liveComplete: boolean,
): MultiplayerBracketRound[] {
  const rounds = liveState?.bracket ?? []
  if (!liveState || liveComplete || rounds.length === 0) return rounds
  const currentIndex = rounds.findIndex((round) => round.label === liveState.label)
  if (currentIndex >= 0) return rounds.slice(0, currentIndex + 1)
  return rounds.filter((round) => round.fixtures.some((fixture) =>
    fixture.homeGoals != null || fixture.awayGoals != null || !!fixture.winnerPlayerId,
  ))
}

export function shouldRenderMultiplayerBracket(
  liveState: MultiplayerLiveState | null,
  roomStatus: MultiplayerRoomStatus | undefined,
  liveComplete: boolean,
): boolean {
  if (!liveState || (!liveState.bracket?.length && !liveState.tournamentComplete)) return false
  if (roomStatus !== 'live') return liveComplete
  if (multiplayerLiveRoundHasGroupFixtures(liveState)) return liveComplete
  return liveComplete || liveState.phase === 'knockout' || liveState.phase === 'finished'
}

export function shouldRenderMultiplayerTables(
  liveState: MultiplayerLiveState | null,
  roomStatus: MultiplayerRoomStatus | undefined,
  liveComplete: boolean,
): boolean {
  if (!liveState) return false
  if (roomStatus !== 'live') return liveComplete
  return liveComplete || liveState.phase === 'groups' || liveState.phase === 'league' || multiplayerLiveRoundHasGroupFixtures(liveState)
}

export function isDraftAbandonmentError(error?: string | null): boolean {
  return error === 'draft-abandoned'
}

// The saved seat is unrecoverable: the player row is gone, the room is gone, the draft expired
// before confirmation, or the server closed the room on an engine deploy. Callers drop the session.
export function isExpiredMultiplayerSessionError(error?: string | null): boolean {
  return isDraftAbandonmentError(error) || error === 'player-not-found' || error === 'player-left' || error === 'room-not-found'
    || error === 'room-engine-version-mismatch'
}

// Copy for the pre-draft engine-skew block. Deliberately NOT part of multiplayerErrorMessage and
// NOT in isExpiredMultiplayerSessionError: this is a client-side pre-flight refusal, not a server
// error, and membership in the expired-session set would make the heartbeat silently drop the
// saved seat and re-join — the opposite of a deliberate block.
//
// Never says "update in the store". During an OTA rollout the store still serves the old build, so
// that instruction sends the player somewhere that cannot help them, and costs a one-star review.
export function engineSkewBlockMessage(skew: EngineSkew, nativeApp: boolean): string {
  if (skew === 'client-ahead') {
    // The client is NEWER than the server: a half-finished deploy or a rollback in flight. There is
    // no update for the device to fetch, so this must read as temporary and clear itself.
    return L(
      'Estamos publicando uma atualização. Tente de novo em alguns minutos.',
      'We are publishing an update. Try again in a few minutes.',
      'Estamos publicando una actualización. Inténtalo de nuevo en unos minutos.',
    )
  }
  if (nativeApp) {
    return L(
      'Baixando a atualização do jogo. Tente de novo em instantes.',
      'Downloading the game update. Try again in a moment.',
      'Descargando la actualización del juego. Inténtalo de nuevo en un momento.',
    )
  }
  return L(
    'O jogo foi atualizado. Recarregue a página para entrar em salas.',
    'The game was updated. Reload the page to join rooms.',
    'El juego se actualizó. Recarga la página para entrar en salas.',
  )
}

export function multiplayerErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  if (raw === 'weekend-closed') return L('A Liga do Fim de Semana está fechada.', 'The Weekend League is closed.', 'La Liga del Fin de Semana está cerrada.')
  if (raw === 'weekend-waiting') return L('Aguardando 32 jogadores ou o fim do tempo.', 'Waiting for 32 players or the timer.', 'Esperando a 32 jugadores o el fin del tiempo.')
  if (raw === 'weekend-queue-only') return L('Entre pela fila da Liga do Fim de Semana.', 'Join through the Weekend League queue.', 'Entra por la cola de la Liga del Fin de Semana.')
  if (isDraftAbandonmentError(raw)) {
    return L(
      'Você não completou o draft e saiu da sala.',
      "You didn't complete the draft and left the room.",
      'No completaste el draft y saliste de la sala.',
    )
  }
  if (raw === 'room-engine-version-mismatch') {
    return L(
      'O jogo foi atualizado e esta sala foi encerrada. Crie ou entre em uma sala nova.',
      'The game was updated and this room was closed. Create or join a new room.',
      'El juego se actualizó y esta sala fue cerrada. Crea o entra en una sala nueva.',
    )
  }
  if (isExpiredMultiplayerSessionError(raw)) {
    return L(
      'Sua vaga salva expirou. Entre novamente em uma sala aberta.',
      'Your saved seat expired. Join an open room again.',
      'Tu cupo guardado expiró. Entra de nuevo en una sala abierta.',
    )
  }
  if (raw === 'request-timeout') {
    return L(
      'A sala demorou para responder. Tente novamente.',
      'The room took too long to respond. Try again.',
      'La sala tardó demasiado en responder. Inténtalo de nuevo.',
    )
  }
  if (raw === 'create-limit-active') {
    return L(
      'Você já tem uma sala ativa. Termina ou sai dela pra criar outra.',
      'You already have an active room. Finish it or leave it to create another.',
      'Ya tienes una sala activa. Termínala o sal de ella para crear otra.',
    )
  }
  if (raw === 'join-limit-active') {
    return L(
      'Você já tem times ativos em outras salas. Abandone uma delas nos cartões de "salas salvas" aqui embaixo pra liberar a vaga.',
      'You already have active teams in other rooms. Abandon one on the "saved rooms" cards below to free a slot.',
      'Ya tienes equipos activos en otras salas. Abandona una en las tarjetas de "salas guardadas" abajo para liberar la plaza.',
    )
  }
  if (raw === 'room-needs-players') {
    return L(
      `A sala precisa de pelo menos ${MIN_MULTIPLAYER_HUMANS} jogadores humanos online para iniciar.`,
      `The room needs at least ${MIN_MULTIPLAYER_HUMANS} human players online to start.`,
      `La sala necesita al menos ${MIN_MULTIPLAYER_HUMANS} jugadores humanos online para empezar.`,
    )
  }
  if (raw === 'daily-attempts-used') {
    return L(
      'Suas duas tentativas da Arena de hoje já foram usadas. Amanhã tem uma configuração nova.',
      'You have used both attempts in today’s Arena. A new setup arrives tomorrow.',
      'Ya usaste los dos intentos de la Arena de hoy. Mañana llega una configuración nueva.',
    )
  }
  if (raw === 'member-required') {
    return L(
      'Essa competição no multiplayer só pode ser criada por membros. Quem receber o link pode entrar.',
      'This multiplayer competition can only be created by members. Anyone with the link can join.',
      'Esta competición multijugador solo la pueden crear miembros. Quien reciba el link puede entrar.',
    )
  }
  if (raw === 'missing-auto-drafts' || raw.startsWith('missing-cpu-draft') || raw.startsWith('missing-human-fallback-draft')) {
    return L(
      'Atualize a página e tente de novo. O servidor não conseguiu montar os times da sala.',
      'Refresh the page and try again. The server could not build the room teams.',
      'Actualiza la página e inténtalo de nuevo. El servidor no pudo armar los equipos de la sala.',
    )
  }
  if (raw === 'invalid-auto-draft' || raw === 'fake-cpu-xi-entry' || raw === 'invalid-xi-entry') {
    return L(
      'Falha ao montar os times CPU. Tente iniciar de novo.',
      'Failed to build CPU teams. Try starting again.',
      'Falló al armar los equipos CPU. Intenta iniciar de nuevo.',
    )
  }
  if (raw === 'draft-initializing') {
    return L(
      'A sala ainda está preparando o draft. Aguarde alguns segundos e tente de novo.',
      'The room is still preparing the draft. Wait a few seconds and try again.',
      'La sala todavía está preparando el draft. Espera unos segundos e inténtalo de nuevo.',
    )
  }
  // Prefix match: the server appends the verifier reason (invalid-confirm-xi:reroll-budget, …).
  if (raw.startsWith('invalid-confirm-xi')) {
    return L(
      'Não conseguimos validar seu time. Atualize a página e confirme o draft de novo.',
      'We could not validate your team. Refresh the page and confirm the draft again.',
      'No pudimos validar tu equipo. Actualiza la página y confirma el draft de nuevo.',
    )
  }
  if (raw === 'draft-verifier-unavailable') {
    return L(
      'O servidor não conseguiu carregar os jogadores da sala. Tente de novo em instantes.',
      'The server could not load the room player pool. Try again in a moment.',
      'El servidor no pudo cargar los jugadores de la sala. Inténtalo de nuevo en un momento.',
    )
  }
  if (raw === 'leave-race-lost') {
    return L(
      'Não deu para sair agora. Atualize a página e tente de novo.',
      'Could not leave right now. Refresh the page and try again.',
      'No se pudo salir ahora. Actualiza la página e inténtalo de nuevo.',
    )
  }
  if (raw === 'rate-limit') {
    return L(
      'Muitas solicitações agora. Aguarde alguns segundos e tente de novo.',
      'Too many requests right now. Wait a few seconds and try again.',
      'Demasiadas solicitudes ahora. Espera unos segundos e inténtalo de nuevo.',
    )
  }
  return raw
}

export function publicRoomLink(code: string): string {
  return `${window.location.origin}/multi/${encodeURIComponent(code)}?via=invite`
}

export function normalizeRoomCode(code: string): string {
  return code.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase()
}
