import type { ClubIdentity } from './clubIdentity.ts'
import { isQuickPlayRoom } from './multiplayerQuickPlay.ts'
import { multiplayerDraftSweepAfterMs } from './multiplayerDraftDeadline.ts'
import { isLiveDraftRoom, liveDraftAwareDraftTimeoutMs } from '../../../src/multiplayerLiveDraft.ts'
export type RoomSessionRow = Record<string, unknown>

// The loadout read resolves the frame and reports the live Patrono tier. The player row only
// snapshots is_member at join time, so the patron flag must travel with the frame.
// medalKey is the displayed medal beside a patron frame. It stays null for every other frame,
// because a medal frame already shows its own medal.
export type RoomSessionFrame = {
  frameKey: string | null
  isPatron: boolean
  medalKey?: string | null
  clubIdentity?: ClubIdentity
}

export type RoomSession = {
  room: RoomSessionRow
  players: RoomSessionRow[]
  player?: RoomSessionRow
}

export type RoomSessionDb = {
  readRoom: (
    code: string,
    options: { lean: boolean },
  ) => Promise<{ room: RoomSessionRow; players: RoomSessionRow[] } | null>
  readPlayers: (roomId: string) => Promise<RoomSessionRow[]>
  readFrames: (userIds: string[]) => Promise<Map<string, RoomSessionFrame>>
  reconcile: (
    room: RoomSessionRow,
    options: { leavePlayerId: string | null; now: string },
  ) => Promise<RoomSessionRow>
  closeIncompatibleRoom: (room: RoomSessionRow) => Promise<void>
}

export type LoadRoomSessionOptions = {
  playerId?: string
  playerToken?: string
  authUserId?: string
  requirePlayer?: boolean
  allowUnowned?: boolean
  lean?: boolean
  includeFrames?: boolean
  engineVersion?: number
  compatibleEngineVersions?: readonly number[]
}

export type RoomCleanupOptions = {
  now?: number
  presenceTimeoutMs?: number
  lobbyReadyPresenceMs?: number
  draftTimeoutMs?: number
  roundStartTimeoutMs?: number
  roundReadyTimeoutMs?: number
  liveTickMs?: (speed: unknown) => number
  minimumHumans?: number | ((room: RoomSessionRow) => number)
}

export type RoomSessionTransition = {
  room: RoomSessionRow
  players?: RoomSessionRow[]
}

export type SettleRoomSessionOptions = {
  force?: boolean
  leavePlayerId?: string | null
  now?: string
  refreshPlayers?: boolean
  cleanup?: RoomCleanupOptions
  finalizeExpiredDraft?: (
    room: RoomSessionRow,
    players: RoomSessionRow[],
  ) => Promise<RoomSessionTransition | void>
  autoAdvanceExpiredRound?: (
    room: RoomSessionRow,
    players: RoomSessionRow[],
  ) => Promise<RoomSessionTransition | void>
  mergeLiveReady?: (
    room: RoomSessionRow,
    players: RoomSessionRow[],
  ) => Promise<RoomSessionTransition | void>
}

const DEFAULT_PRESENCE_TIMEOUT_MS = 3 * 60 * 1000
const DEFAULT_LOBBY_READY_PRESENCE_MS = 90 * 1000
const DEFAULT_DRAFT_TIMEOUT_MS = 3 * 60 * 1000
const DEFAULT_ROUND_START_TIMEOUT_MS = 20 * 1000
const DEFAULT_ROUND_READY_TIMEOUT_MS = 20 * 1000
const DEFAULT_MINIMUM_HUMANS = 2
const DEFAULT_LIVE_TICK_MS = { normal: 240, fast: 60 } as const
const PENALTY_KICK_BROADCAST_MINUTES = 4

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function record(value: unknown): RoomSessionRow {
  return value && typeof value === 'object' ? value as RoomSessionRow : {}
}

function roomSettings(room: RoomSessionRow): RoomSessionRow {
  return record(room.settings)
}

// Queue rooms have no host: the Weekend League, the daily Arena and "Jogar agora". Players enter
// through a queue, and the lobby, the kickoff and the round speed do not wait for one player.
export function isQueueRoom(room: RoomSessionRow): boolean {
  return room.competition === 'weekend' || !!text(record(roomSettings(room).dailyChallenge).key) || isQuickPlayRoom(room)
}

function seenAfterCutoff(player: RoomSessionRow, cutoff: string): boolean {
  const lastSeenAt = text(player.last_seen_at)
  return !!lastSeenAt && lastSeenAt >= cutoff
}

function humanPlayers(players: RoomSessionRow[]): RoomSessionRow[] {
  return players.filter((player) => player.draft_status !== 'left' && player.is_cpu !== true)
}

function draftInitializing(room: RoomSessionRow): boolean {
  return !!text(record(roomSettings(room).draftInitialization).token)
}

function minimumHumans(room: RoomSessionRow, options: RoomCleanupOptions): number {
  if (typeof options.minimumHumans === 'function') return options.minimumHumans(room)
  return options.minimumHumans ?? DEFAULT_MINIMUM_HUMANS
}

function cleanupNow(options: RoomCleanupOptions): number {
  return options.now ?? Date.now()
}

function cutoff(now: number, timeoutMs: number): string {
  return new Date(now - timeoutMs).toISOString()
}

function draftExpired(room: RoomSessionRow, now: number, timeoutMs: number): boolean {
  const startedAt = text(room.started_at)
  const started = startedAt ? Date.parse(startedAt) : Number.NaN
  return Number.isFinite(started) && now - started >= timeoutMs
}

function roundStartExpired(room: RoomSessionRow, now: number, timeoutMs: number): boolean {
  if (isQueueRoom(room)) return true
  const updatedAt = text(room.updated_at)
  const updated = updatedAt ? Date.parse(updatedAt) : Number.NaN
  return Number.isFinite(updated) && now - updated >= timeoutMs
}

function boundedInteger(value: unknown, maximum: number): number {
  const parsed = integer(value)
  return parsed == null ? 0 : Math.max(0, Math.min(maximum, parsed))
}

function liveBroadcastMinutes(liveState: RoomSessionRow): number {
  const duration = integer(liveState.duration)
  const stateMinutes = duration == null ? 90 : Math.max(90, Math.min(240, duration))
  const fixtures = Array.isArray(liveState.fixtures) ? liveState.fixtures.map(record) : []
  const fixtureMinutes = fixtures.reduce((maximum, fixture) => {
    const broadcastDuration = integer(fixture.broadcastDuration)
    const fixtureDuration = integer(fixture.duration)
    const matchDuration = fixtureDuration ?? 90
    const shootoutDuration = Array.isArray(fixture.shootout)
      ? fixture.shootout.length * PENALTY_KICK_BROADCAST_MINUTES
      : 0
    return Math.max(maximum, broadcastDuration ?? matchDuration, matchDuration + shootoutDuration)
  }, 90)
  return Math.max(stateMinutes, Math.min(240, fixtureMinutes))
}

function liveBroadcastTiming(
  room: RoomSessionRow,
  options: Pick<RoomCleanupOptions, 'now' | 'liveTickMs'>,
): { elapsedMs: number; durationMs: number } | null {
  const hasFullLiveState = Object.prototype.hasOwnProperty.call(room, 'live_state')
  const liveState = record(room.live_state)
  const createdAt = hasFullLiveState
    ? text(liveState.createdAt) ?? text(room.updated_at)
    : text(room.live_created_at)
  const projectedSpeed = text(room.live_speed)
  if (!hasFullLiveState && (!createdAt || (projectedSpeed !== 'normal' && projectedSpeed !== 'fast'))) {
    return null
  }
  const created = createdAt ? Date.parse(createdAt) : Number.NaN
  if (!Number.isFinite(created)) return null

  // The lean read projects the round's own length and stoppage time (live_duration, live_hold) but
  // not the fixtures, whose extra time and shootout can only make the broadcast longer. So the lean
  // timer ends with the full one in most rounds and never after it.
  const timingState = hasFullLiveState
    ? liveState
    : { speed: projectedSpeed, duration: room.live_duration, holdMs: room.live_hold }
  const speed = timingState.speed === 'fast' ? 'fast' : 'normal'
  const tickMs = options.liveTickMs?.(speed) ?? DEFAULT_LIVE_TICK_MS[speed]
  const durationMs = liveBroadcastMinutes(timingState) * tickMs
    + boundedInteger(timingState.holdMs, 120_000)
  return { elapsedMs: (options.now ?? Date.now()) - created, durationMs }
}

export function liveBroadcastExpired(
  room: RoomSessionRow,
  options: Pick<RoomCleanupOptions, 'now' | 'liveTickMs'> = {},
): boolean | null {
  const timing = liveBroadcastTiming(room, options)
  return timing ? timing.elapsedMs >= timing.durationMs : null
}

export function liveReadyExpired(
  room: RoomSessionRow,
  options: Pick<RoomCleanupOptions, 'now' | 'liveTickMs' | 'roundReadyTimeoutMs'> = {},
): boolean | null {
  const timing = liveBroadcastTiming(room, options)
  return timing
    ? timing.elapsedMs >= timing.durationMs + (options.roundReadyTimeoutMs ?? DEFAULT_ROUND_READY_TIMEOUT_MS)
    : null
}

export async function multiplayerRoomTokenHash(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function playersWithEmbeddedPresence(players: RoomSessionRow[]): RoomSessionRow[] {
  return players.map((sourcePlayer) => {
    const player = { ...sourcePlayer }
    const rawPresence = player.presence ?? player.multiplayer_presence
    delete player.presence
    delete player.multiplayer_presence
    const presence = record(Array.isArray(rawPresence) ? rawPresence[0] : rawPresence)
    const presenceSeen = text(presence.last_seen_at)
    if (!presenceSeen) return player
    const playerSeen = text(player.last_seen_at)
    const presenceUpdated = text(presence.updated_at)
    const lastSeenAt = !playerSeen || (presenceUpdated && presenceUpdated >= playerSeen)
      ? presenceSeen
      : playerSeen
    return { ...player, last_seen_at: lastSeenAt, presence_idle: presence.idle === true }
  })
}

export async function playersWithRoomSessionFrames(
  db: Pick<RoomSessionDb, 'readFrames'>,
  players: RoomSessionRow[],
): Promise<RoomSessionRow[]> {
  const userIds = Array.from(new Set(players
    .filter((player) => player.is_cpu !== true)
    .map((player) => text(player.auth_user_id))
    .filter((userId): userId is string => !!userId)))
  if (userIds.length === 0) return players

  let frameByUserId = new Map<string, RoomSessionFrame>()
  try {
    frameByUserId = await db.readFrames(userIds)
  } catch (error) {
    // Cosmetics must not make a room unavailable during a staggered rollout.
    console.error('multiplayer-player-frames-read-failed', error)
  }

  return players.map((player) => {
    const userId = text(player.auth_user_id)
    const loadout = userId ? frameByUserId.get(userId) : undefined
    const selectedFrame = loadout?.frameKey ?? undefined
    const equippedFrame = selectedFrame === 'member'
      ? player.is_member === true ? 'member' : null
      : selectedFrame ?? (player.is_member === true ? 'member' : null)
    const equippedMedal = equippedFrame !== null && equippedFrame === selectedFrame
      ? loadout?.medalKey ?? null
      : null
    return {
      ...player,
      equipped_frame_key: equippedFrame,
      ...(loadout?.clubIdentity ? { club_identity: loadout.clubIdentity } : {}),
      equipped_medal_key: equippedMedal,
      is_patron: loadout?.isPatron === true,
    }
  })
}

export function draftAbandonedPlayer(player: RoomSessionRow, room: RoomSessionRow): boolean {
  const slot = integer(player.slot_number)
  return player.draft_status === 'left' && slot != null && slot > Number(room.capacity)
}

export function assertRoomSessionPlayerActive(
  player: RoomSessionRow,
  room: RoomSessionRow,
  errorMode: 'player-left' | 'draft-abandoned' = 'draft-abandoned',
): void {
  if (player.draft_status !== 'left') return
  if (errorMode === 'draft-abandoned' && draftAbandonedPlayer(player, room)) {
    throw new Error('draft-abandoned')
  }
  throw new Error('player-left')
}

export function activeRoomSessionPlayer(
  players: RoomSessionRow[],
  authUserId: string,
): RoomSessionRow | null {
  return players
    .filter((player) => player.is_cpu !== true
      && player.draft_status !== 'left'
      && text(player.auth_user_id) === authUserId)
    .sort((left, right) => String(left.joined_at ?? '').localeCompare(String(right.joined_at ?? '')))[0]
    ?? null
}

export async function resolveRoomSessionPlayer(
  session: Pick<RoomSession, 'room' | 'players'>,
  options: Pick<LoadRoomSessionOptions, 'playerId' | 'playerToken' | 'authUserId' | 'requirePlayer' | 'allowUnowned'>,
): Promise<RoomSessionRow | undefined> {
  const hasPlayerInput = !!options.playerId || !!options.playerToken
  if (!hasPlayerInput && !options.requirePlayer) return undefined
  if (!options.playerId || !options.playerToken) throw new Error('invalid-session')

  const guestTokenHash = await multiplayerRoomTokenHash(options.playerToken)
  const player = session.players.find((candidate) =>
    String(candidate.id ?? '') === options.playerId
    && String(candidate.room_id ?? '') === String(session.room.id ?? '')
    && String(candidate.guest_token_hash ?? '') === guestTokenHash)
  if (!player) throw new Error('player-not-found')

  if (options.authUserId) {
    const owner = text(player.auth_user_id)
    if (owner !== options.authUserId && !(options.allowUnowned && !owner)) {
      throw new Error('session-owner-mismatch')
    }
  }
  return player
}

// A room the deployed engine cannot play: loadRoomSession closes it and answers
// room-engine-version-mismatch.
export function roomEngineCompatible(
  room: RoomSessionRow,
  options: Pick<LoadRoomSessionOptions, 'engineVersion' | 'compatibleEngineVersions'>,
): boolean {
  if (options.engineVersion === undefined) return true
  const version = integer(room.engine_version)
  return version === options.engineVersion || !!options.compatibleEngineVersions?.includes(version ?? -1)
}

export async function loadRoomSession(
  db: RoomSessionDb,
  code: string,
  options: LoadRoomSessionOptions = {},
): Promise<RoomSession> {
  const loaded = await db.readRoom(code, { lean: options.lean === true })
  if (!loaded) throw new Error('room-not-found')

  if (!roomEngineCompatible(loaded.room, options)) {
    await db.closeIncompatibleRoom(loaded.room)
    throw new Error('room-engine-version-mismatch')
  }

  const players = options.includeFrames
    ? await playersWithRoomSessionFrames(db, loaded.players)
    : loaded.players
  const session: RoomSession = { room: loaded.room, players }
  const player = await resolveRoomSessionPlayer(session, options)
  return player ? { ...session, player } : session
}

function textArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
}

function confirmedHumanPlayers(players: RoomSessionRow[]): RoomSessionRow[] {
  return humanPlayers(players).filter((player) => player.draft_status === 'confirmed')
}

// The humans still playing the tournament after this round. Only they hold the next round open.
export function activeLiveHumans(players: RoomSessionRow[], liveState: RoomSessionRow): RoomSessionRow[] {
  const confirmed = confirmedHumanPlayers(players)
  const advancing = new Set(textArray(liveState.advancingPlayerIds))
  const championPlayerId = text(liveState.championPlayerId)
  if (liveState.tournamentComplete === true) {
    return championPlayerId ? confirmed.filter((player) => String(player.id) === championPlayerId) : []
  }
  if (advancing.size > 0) return confirmed.filter((player) => advancing.has(String(player.id)))
  const eliminated = new Set(textArray(liveState.eliminatedPlayerIds))
  return confirmed.filter((player) => !eliminated.has(String(player.id)))
}

// The ready set of the round, with every confirmed human who is out of the tournament counted as
// ready (`changed` says that added someone).
export function liveReadyInfo(
  liveState: RoomSessionRow,
  players: RoomSessionRow[],
): { confirmed: RoomSessionRow[]; active: RoomSessionRow[]; readyPlayerIds: Set<string>; changed: boolean } {
  const confirmed = confirmedHumanPlayers(players)
  const active = activeLiveHumans(players, liveState)
  const activeIds = new Set(active.map((player) => String(player.id)))
  const readyPlayerIds = new Set(textArray(liveState.readyPlayerIds))
  let changed = false
  for (const player of confirmed) {
    const id = String(player.id)
    if (!activeIds.has(id) && !readyPlayerIds.has(id)) {
      readyPlayerIds.add(id)
      changed = true
    }
  }
  return { confirmed, active, readyPlayerIds, changed }
}

// The live_state fields the ready merge reads. A full room row carries live_state; the lean read of
// the snapshot version projects these fields (live_ready, live_advancing, live_eliminated,
// live_complete, live_champion). Null when the row has neither.
function liveReadyState(room: RoomSessionRow): RoomSessionRow | null {
  if (Object.prototype.hasOwnProperty.call(room, 'live_state')) return record(room.live_state)
  if (!Object.prototype.hasOwnProperty.call(room, 'live_ready')) return null
  return {
    readyPlayerIds: room.live_ready,
    advancingPlayerIds: room.live_advancing,
    eliminatedPlayerIds: room.live_eliminated,
    tournamentComplete: room.live_complete,
    championPlayerId: room.live_champion,
  }
}

// After the broadcast of a round, the settle path only merges ready seats (mergeLiveReady in
// multiplayer-room): a confirmed human out of the tournament, an active one who went stale or idle,
// and every confirmed human once the ready timeout passed. It has work only when that merge adds
// someone to the ready set. Before this check every request of the ready window (up to 48 players
// polling and clicking "ready" for 20 s) ran the presence reconcile, which locks every seat of the
// room, then read the players again, for nothing.
export function liveReadyMergeHasWork(
  room: RoomSessionRow,
  players: RoomSessionRow[],
  options: RoomCleanupOptions = {},
): boolean {
  const liveState = liveReadyState(room)
  const readyExpired = liveReadyExpired(room, options)
  // Unknown state or timer: take the full path, as before.
  if (!liveState || readyExpired == null) return true
  const ready = liveReadyInfo(liveState, players)
  if (ready.changed) return true
  const staleCutoff = cutoff(cleanupNow(options), options.presenceTimeoutMs ?? DEFAULT_PRESENCE_TIMEOUT_MS)
  return ready.active.some((player) => !ready.readyPlayerIds.has(String(player.id))
    && (readyExpired || !seenAfterCutoff(player, staleCutoff) || player.presence_idle === true))
}

export function snapshotNeedsCleanup(
  snapshot: { room: RoomSessionRow; players: RoomSessionRow[] },
  options: RoomCleanupOptions = {},
): boolean {
  const status = text(snapshot.room.status)
  if (!status || status === 'finished') return false
  const players = snapshot.players
  const humans = humanPlayers(players)
  if (humans.length === 0) return status !== 'finished'

  const now = cleanupNow(options)
  const staleCutoff = cutoff(now, options.presenceTimeoutMs ?? DEFAULT_PRESENCE_TIMEOUT_MS)
  if (status === 'lobby') {
    const lobbyCutoff = cutoff(now, options.lobbyReadyPresenceMs ?? DEFAULT_LOBBY_READY_PRESENCE_MS)
    const onlineHumans = humans.filter((player) => seenAfterCutoff(player, lobbyCutoff))
    const hasLobbyReadyAt = !!text(roomSettings(snapshot.room).lobbyReadyAt)
    const hasStaleHuman = humans.some((player) => !seenAfterCutoff(player, staleCutoff))
    return hasStaleHuman || hasLobbyReadyAt !== (onlineHumans.length >= minimumHumans(snapshot.room, options))
  }

  const onlineHumans = humans.filter((player) => seenAfterCutoff(player, staleCutoff))
  if (onlineHumans.length === 0) return true
  const hostId = text(snapshot.room.host_player_id)
  if (hostId && !onlineHumans.some((player) => String(player.id) === hostId)) return true
  if (status === 'drafting') {
    // A live draft room has a longer draft timer than the private draft. The private draft is
    // swept a grace after its deadline, for the confirmation the app sends by itself at zero.
    const draftTimeoutMs = liveDraftAwareDraftTimeoutMs(snapshot.room, options.draftTimeoutMs ?? DEFAULT_DRAFT_TIMEOUT_MS)
    return draftExpired(snapshot.room, now, multiplayerDraftSweepAfterMs(draftTimeoutMs, isLiveDraftRoom(snapshot.room)))
  }
  if (status === 'ready') {
    return roundStartExpired(snapshot.room, now, options.roundStartTimeoutMs ?? DEFAULT_ROUND_START_TIMEOUT_MS)
  }
  // A malformed lean timer must use the full snapshot path.
  if (status === 'live') {
    const broadcastExpired = liveBroadcastExpired(snapshot.room, options)
    if (broadcastExpired == null) return true
    return broadcastExpired && liveReadyMergeHasWork(snapshot.room, players, { ...options, now })
  }
  return false
}

function withTransition(session: RoomSession, transition: RoomSessionTransition | void): RoomSession {
  if (!transition) return session
  const players = transition.players ?? session.players
  const playerId = session.player ? String(session.player.id ?? '') : null
  const player = playerId ? players.find((candidate) => String(candidate.id ?? '') === playerId) : undefined
  return { room: transition.room, players, ...(player ? { player } : {}) }
}

export async function settleRoomSession(
  db: RoomSessionDb,
  session: RoomSession,
  options: SettleRoomSessionOptions = {},
): Promise<RoomSession> {
  const now = options.now ?? new Date().toISOString()
  const cleanup = { ...options.cleanup, now: options.cleanup?.now ?? Date.parse(now) }
  const mustSettle = options.force === true
    || options.leavePlayerId != null
    || snapshotNeedsCleanup(session, cleanup)
  if (!mustSettle) return session

  const room = await db.reconcile(session.room, {
    leavePlayerId: options.leavePlayerId ?? null,
    now,
  })
  let settled = { ...session, room }
  const status = text(room.status)
  if (status === 'finished' || draftInitializing(room)) return settled
  if (options.refreshPlayers === false) return settled

  const players = await db.readPlayers(String(room.id ?? ''))
  settled = withTransition(settled, { room, players })
  if (status === 'drafting' && options.finalizeExpiredDraft) {
    return withTransition(settled, await options.finalizeExpiredDraft(room, players))
  }
  if (status === 'ready' && options.autoAdvanceExpiredRound) {
    return withTransition(settled, await options.autoAdvanceExpiredRound(room, players))
  }
  if (status === 'live' && options.mergeLiveReady) {
    return withTransition(settled, await options.mergeLiveReady(room, players))
  }
  return settled
}
