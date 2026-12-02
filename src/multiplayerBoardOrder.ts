import { MULTIPLAYER_TIMING, multiplayerRoomMinimumHumans, type MultiplayerRoomSummary } from './multiplayer'
import { liveDraftLobbyTimeoutMs } from './multiplayerLiveDraft'

// The order of the public board of the Multi lobby: the rooms a player can still join, and the ones
// already playing. The site board and the lists of the app shell both read the listing in this order.

/**
 * The instant a waiting room starts: its countdown is armed (enough players, synced). `null` for a
 * room still waiting for players, a room whose timer has not synced, and a room already playing.
 */
export function publicLobbyStartAt(summary: MultiplayerRoomSummary): number | null {
  if (summary.room.status !== 'lobby') return null
  if (summary.onlineHumans < multiplayerRoomMinimumHumans(summary.room)) return null
  const readyAt = Date.parse(summary.room.settings?.lobbyReadyAt ?? '')
  return Number.isFinite(readyAt) ? readyAt + liveDraftLobbyTimeoutMs(summary.room, MULTIPLAYER_TIMING.lobbyTimeoutMs) : null
}

/**
 * The room that starts first comes first; a room with no countdown comes after every room with one.
 * Then the room with more players in it, then the one that moved last. A room already playing has
 * no start, so the live list is ordered by its players alone.
 */
export function compareBoardRooms(a: MultiplayerRoomSummary, b: MultiplayerRoomSummary): number {
  const startA = publicLobbyStartAt(a)
  const startB = publicLobbyStartAt(b)
  if (startA !== startB) {
    if (startA == null) return 1
    if (startB == null) return -1
    return startA - startB
  }
  return b.onlineHumans - a.onlineHumans ||
    b.humanCount - a.humanCount ||
    Date.parse(b.room.updated_at) - Date.parse(a.room.updated_at)
}
