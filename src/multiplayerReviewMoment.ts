// The multiplayer good moment for the store review request (src/reviewPrompt.ts): a finished room
// that puts the seat in the top 3, unless the seat's last match was a defeat.

import { multiplayerCampaignRecord, type MultiplayerLiveState, type MultiplayerPlayer, type MultiplayerRoom } from './multiplayer'
import { multiplayerFinalRank } from './multiplayerAnalytics'

export const ROOM_REVIEW_TOP_PLACES = 3

/**
 * The seat's final place is 1st to 3rd. The place is the server's own (multiplayerFinalRank runs
 * finalRankByPlayer on the room), so CPU seats count; false while the tournament is not complete.
 */
export function multiplayerRoomTopThree(
  room: MultiplayerRoom | null | undefined,
  players: readonly MultiplayerPlayer[],
  playerId: string | null | undefined,
): boolean {
  const rank = multiplayerFinalRank(room, players, playerId)
  return rank !== undefined && rank >= 1 && rank <= ROOM_REVIEW_TOP_PLACES
}

/**
 * The seat's last match in this live state was a defeat, by the record rule of the results table
 * (multiplayerCampaignRecord): a single-leg knockout counts its winner (a lost shootout is a
 * defeat), a league match or a leg counts its own score. A seat with no match in the state (out in
 * an earlier round) counts as a defeat too.
 */
export function multiplayerLastMatchLost(
  liveState: MultiplayerLiveState | null | undefined,
  playerId: string | null | undefined,
): boolean {
  if (!liveState || !playerId) return true
  const fixture = (liveState.fixtures ?? [])
    .filter((entry) => entry.homePlayerId === playerId || entry.awayPlayerId === playerId)
    .at(-1)
  if (!fixture) return true
  const record = multiplayerCampaignRecord({ bracket: [{ fixtures: [fixture] }] }, playerId)
  return !record || record.l > 0
}
