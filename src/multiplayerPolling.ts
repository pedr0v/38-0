import { MULTIPLAYER_TIMING, multiplayerDraftTimeoutMs } from './multiplayer'
import { isLiveDraftRoom, liveDraftAwareDraftTimeoutMs, liveDraftLobbyTimeoutMs } from './multiplayerLiveDraft'
import { multiplayerDraftSweepAfterMs } from '../supabase/functions/_shared/multiplayerDraftDeadline'

export const MULTIPLAYER_POLLING = {
  realtimeConnectedForegroundMs: 240_000,
  realtimeConnectedBackgroundMs: 300_000,
  realtimeFallbackForegroundMs: 30_000,
  realtimeFallbackBackgroundMs: 120_000,
  criticalConnectedForegroundMs: 20_000,
  criticalFallbackForegroundMs: 10_000,
  roomJitterMs: 2_500,
  chatJitterMs: 2_500,
  heartbeatForegroundMs: 60_000,
  heartbeatBackgroundMs: 120_000,
  heartbeatJitterMs: 5_000,
  publicRoomRefreshMs: 180_000,
  publicRoomRefreshJitterMs: 10_000,
  resumeDebounceMs: 50,
  resumeFreshnessMs: 2_000,
  deadlinePollEpsilonMs: 1_000,
  deadlinePollGraceMs: 30_000,
  minimumDelayMs: 1_000,
} as const

export function multiplayerJitteredDelay(ms: number, spread: number): number {
  return Math.max(MULTIPLAYER_POLLING.minimumDelayMs, ms + Math.floor(Math.random() * spread))
}

// Minimal structural view of a snapshot room so this module stays import-light.
export interface MultiplayerPollRoom {
  status?: string | null
  competition?: string | null
  updated_at?: string | null
  started_at?: string | null
  settings?: { lobbyReadyAt?: string | null; encyclopedia?: boolean; liveDraft?: number } | null
}

// Drafting, kickoff wait and live rounds are transition-heavy: a frozen snapshot there is what
// players perceive as "the game never starts". An idle lobby or a finished room can stay sparse.
export function multiplayerRoomPhaseCritical(room: MultiplayerPollRoom | null | undefined): boolean {
  const status = room?.status
  return status === 'drafting' || status === 'ready' || status === 'live'
}

// Room snapshots and chat share one Realtime channel, so their safety polling policy must stay in
// lockstep: sparse consistency checks while subscribed, quicker recovery only during an outage.
// Critical phases poll fast even while subscribed because a missed invalidation there stalls the
// whole room (kickoff/auto-start depend on clients seeing fresh state).
export function multiplayerSafetyPollBaseMs(realtimeConnected: boolean, hidden: boolean, critical = false): number {
  if (hidden) {
    return realtimeConnected
      ? MULTIPLAYER_POLLING.realtimeConnectedBackgroundMs
      : MULTIPLAYER_POLLING.realtimeFallbackBackgroundMs
  }
  if (critical) {
    return realtimeConnected
      ? MULTIPLAYER_POLLING.criticalConnectedForegroundMs
      : MULTIPLAYER_POLLING.criticalFallbackForegroundMs
  }
  return realtimeConnected
    ? MULTIPLAYER_POLLING.realtimeConnectedForegroundMs
    : MULTIPLAYER_POLLING.realtimeFallbackForegroundMs
}

// Server transitions (lobby auto-start, draft auto-confirm, round auto-kickoff) fire on the first
// request that arrives after a deadline. Schedule a poll right past the deadline so that request
// arrives within seconds instead of waiting for the next generic safety tick.
export function multiplayerNextDeadlineDelayMs(room: MultiplayerPollRoom | null | undefined, now = Date.now()): number | null {
  if (!room) return null
  let deadline: number | null = null
  if (room.status === 'lobby') {
    const readyAt = Date.parse(room.settings?.lobbyReadyAt ?? '')
    if (Number.isFinite(readyAt)) deadline = readyAt + liveDraftLobbyTimeoutMs(room, MULTIPLAYER_TIMING.lobbyTimeoutMs)
  } else if (room.status === 'drafting') {
    const startedAt = Date.parse(room.started_at ?? '')
    // The server sweeps the seats that did not confirm a grace after the deadline the screen counts
    // down to (none in a live draft room): no request settles the room before that moment.
    if (Number.isFinite(startedAt)) {
      deadline = startedAt + multiplayerDraftSweepAfterMs(liveDraftAwareDraftTimeoutMs(room, multiplayerDraftTimeoutMs(room)), isLiveDraftRoom(room))
    }
  } else if (room.status === 'ready') {
    const updatedAt = Date.parse(room.updated_at ?? '')
    if (Number.isFinite(updatedAt)) deadline = updatedAt + MULTIPLAYER_TIMING.roundStartTimeoutMs
  }
  if (deadline == null) return null
  // Long past the deadline the targeted poll already happened; let the base cadence take over.
  if (now - deadline > MULTIPLAYER_POLLING.deadlinePollGraceMs) return null
  return Math.max(
    MULTIPLAYER_POLLING.minimumDelayMs,
    deadline + MULTIPLAYER_POLLING.deadlinePollEpsilonMs - now,
  )
}

// Clients start a lobby: the server never does it alone. Each trigger gets its own key, so a "room is
// full" attempt that the server rejects (it counts fewer humans online) does not block the attempt
// when the lobby timer ends. The full check uses online humans, as the server does.
export function multiplayerLobbyAutoStartKey(input: {
  roomId: string
  readyKey: string
  queueRoom: boolean
  onlineHumans: number
  humanCap: number
  lobbyMsLeft: number | null
}): string | null {
  const expired = input.lobbyMsLeft != null && input.lobbyMsLeft <= 0
  const full = input.queueRoom && input.onlineHumans >= input.humanCap
  if (!expired && !full) return null
  return `${input.roomId}:${input.readyKey}:${expired ? 'expired' : 'full'}`
}
