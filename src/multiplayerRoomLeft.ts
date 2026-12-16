// multiplayer_room_left (PostHog only): where a seat left a room that had started and had not
// ended. multiplayer_room_completed only reaches the seats on screen when the room ends; this says
// where the others went. Analytics only: nothing here changes the game, the screen or the server.
//
// Per room and seat, at most one event of each kind: the first way out that kept the seat
// (`seat_kept: true`) and the one that gave it up (`seat_kept: false`). The second can follow the
// first (a reload in the draft, an abandon in the knockout); nothing follows the second. What each
// seat sent is kept on the device (room and seat ids, never sent), so it holds across reloads and
// reopened tabs, and multiplayer_room_completed can say that the seat came back.
// Spectators have no seat and send nothing. The properties are fixed values and counts: never a
// room id, an invite code, a name or a player id.

import { trackPosthogEvent } from './analytics'
import type { MultiplayerLiveState, MultiplayerPlayer, MultiplayerRoom } from './multiplayer'
import { multiplayerRoomKind } from './multiplayerAnalytics'
import { analyticsOptedOut } from './posthog'

/**
 * The ways out of a room in progress. `seat_kept` on the event says whether the server still holds
 * the seat, so the player can come back to it (true) or not (false):
 * - `abandoned`: "Abandonar de vez" in the leave sheet. The CPU takes the team. Seat not kept.
 * - `left_kept_seat`: "Só sair (guardar vaga)" in the leave sheet, or an abandon whose request
 *   failed. Seat kept, unless the server handled an abandon whose answer was lost.
 * - `navigated_away`: the room went off screen inside the app (another tab or screen, browser Back
 *   off the room, another room's link). Seat kept.
 * - `account_changed`: sign-out or another account on this device. The seat stays the other
 *   account's.
 * - `page_closed`: the page went away (pagehide: tab or window closed, a reload, another site in
 *   the tab). It cannot tell a reload from a tab closed for good, so the seat is kept. A hidden
 *   tab the system kills fires no pagehide and sends nothing.
 * - `draft_abandoned`: the server dropped the seat for a draft not completed in time.
 * - `seat_lost`: the server refused the seat (player-left, player-not-found) and the silent
 *   reclaim failed.
 * - `room_gone`: the room no longer exists on the server.
 * - `room_closed_by_update`: the server closed the room on an engine update.
 */
export const MULTIPLAYER_ROOM_EXITS = [
  'abandoned',
  'left_kept_seat',
  'navigated_away',
  'account_changed',
  'page_closed',
  'draft_abandoned',
  'seat_lost',
  'room_gone',
  'room_closed_by_update',
] as const
export type MultiplayerRoomExit = (typeof MULTIPLAYER_ROOM_EXITS)[number]

const SEAT_KEPT: Record<MultiplayerRoomExit, boolean> = {
  abandoned: false,
  left_kept_seat: true,
  navigated_away: true,
  account_changed: true,
  page_closed: true,
  draft_abandoned: false,
  seat_lost: false,
  room_gone: false,
  room_closed_by_update: false,
}

/** The way out of a refusal of the seat that ended in the lobby (the error code of the server). */
export function multiplayerSeatLossExit(error: string): MultiplayerRoomExit {
  if (error === 'room-not-found') return 'room_gone'
  if (error === 'room-engine-version-mismatch') return 'room_closed_by_update'
  if (error === 'draft-abandoned') return 'draft_abandoned'
  return 'seat_lost'
}

/**
 * - `draft`: the room is drafting.
 * - `pre_kickoff`: every draft is in and no round was played yet.
 * - `league`, `groups`, `knockout`: the phase of the last round played (the live state's phase).
 * - `matches`: a round was played and the live state names no phase.
 */
export type MultiplayerRoomPhase = 'draft' | 'pre_kickoff' | 'league' | 'groups' | 'knockout' | 'matches'

/** The phase of a room in progress, or null when it has not started or has ended. */
export function multiplayerRoomPhase(
  room: Pick<MultiplayerRoom, 'status'> & { live_state?: MultiplayerLiveState | null } | null | undefined,
): MultiplayerRoomPhase | null {
  if (!room) return null
  if (room.status === 'drafting') return 'draft'
  if (room.status !== 'ready' && room.status !== 'live') return null
  const liveState = room.live_state ?? null
  if (!liveState) return 'pre_kickoff'
  if (liveState.tournamentComplete === true || liveState.phase === 'finished') return null
  return liveState.phase ?? 'matches'
}

export type MultiplayerRoomLeftSeat = {
  room: MultiplayerRoom
  me: Pick<MultiplayerPlayer, 'id'>
  spectating: boolean
  participantRole: 'host' | 'guest'
  humanCount: number
  cpuCount: number
  /** The seat has nothing left to play in this room (knocked out). */
  campaignOver: boolean
}

/** The properties of the event, or null when the seat sends none (spectator, room not running). */
export function multiplayerRoomLeftProperties(
  seat: MultiplayerRoomLeftSeat,
  exit: MultiplayerRoomExit,
  now = Date.now(),
): Record<string, unknown> | null {
  if (seat.spectating) return null
  const phase = multiplayerRoomPhase(seat.room)
  if (!phase) return null
  const startedAt = seat.room.started_at ? Date.parse(seat.room.started_at) : NaN
  return {
    phase,
    exit,
    seat_kept: SEAT_KEPT[exit],
    room_kind: multiplayerRoomKind(seat.room),
    visibility: seat.room.visibility,
    competition: seat.room.competition,
    capacity: seat.room.capacity,
    participant_role: seat.participantRole,
    human_count: seat.humanCount,
    cpu_count: seat.cpuCount,
    campaign_over: seat.campaignOver,
    since_start_msec: Number.isFinite(startedAt) ? Math.max(0, now - startedAt) : undefined,
  }
}

const STORE_KEY = '38-0:mp-room-left:v1'
// The most recent seats kept. A seat that left more than this many rooms ago could send again.
const STORE_LIMIT = 40
const memorySent = new Set<string>()

// One entry per seat: its key after a way out that kept the seat, the key with this suffix after
// the one that gave it up.
const GONE_SUFFIX = ':gone'

function seatKey(roomId: string, playerId: string): string {
  return `${roomId}:${playerId}`
}

function wasSent(entry: string): boolean {
  return memorySent.has(entry) || readStore().includes(entry)
}

function readStore(): string[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const parsed: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function writeStore(keys: string[]): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORE_KEY, JSON.stringify(keys.slice(-STORE_LIMIT)))
  } catch {
    // Private browsing can refuse storage: the in-memory set still holds this page's seats.
  }
}

/** The seat already sent its multiplayer_room_left, on this page or an earlier one of this device. */
export function multiplayerRoomLeftSent(roomId: string, playerId: string): boolean {
  const key = seatKey(roomId, playerId)
  return wasSent(key) || wasSent(key + GONE_SUFFIX)
}

/**
 * Sends multiplayer_room_left for the seat: once for a way out that keeps the seat, once for one
 * that gives it up, and nothing after that one. `beacon` for the pagehide, when the page goes away.
 * Returns whether it sent. Never throws.
 */
export function trackMultiplayerRoomLeft(
  seat: MultiplayerRoomLeftSeat,
  exit: MultiplayerRoomExit,
  options?: { beacon?: boolean; now?: number },
): boolean {
  try {
    if (analyticsOptedOut()) return false
    const properties = multiplayerRoomLeftProperties(seat, exit, options?.now)
    if (!properties) return false
    const key = seatKey(seat.room.id, seat.me.id)
    const gone = key + GONE_SUFFIX
    if (wasSent(gone) || (SEAT_KEPT[exit] && wasSent(key))) return false
    const entry = SEAT_KEPT[exit] ? key : gone
    memorySent.add(entry)
    writeStore([...readStore().filter((item) => item !== key && item !== gone), entry])
    trackPosthogEvent('multiplayer_room_left', properties, options?.beacon ? { beacon: true } : undefined)
    return true
  } catch {
    return false
  }
}

// Test helper.
export function resetMultiplayerRoomLeftForTests(): void {
  memorySent.clear()
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORE_KEY)
  } catch {
    // Nothing to clear.
  }
}
