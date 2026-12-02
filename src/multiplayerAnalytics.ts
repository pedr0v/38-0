// Multiplayer details for the PostHog events (issue #2): the kind of room and the final rank of a
// seat. Analytics only: nothing here affects the game, and the results table on the server stays
// the source of truth for ranks.

import type { MultiplayerPlayer, MultiplayerRoom } from './multiplayer'
import { isQuickPlayRoom } from './multiplayerQuickPlay'
import { finalRankByPlayer } from '../supabase/functions/_shared/multiplayerResultRows'
import type { Row } from '../supabase/functions/_shared/rowValues'

export type MultiplayerRoomKind = 'daily_arena' | 'weekend_league' | 'quick_play' | 'private' | 'public'

type RoomLike = Pick<MultiplayerRoom, 'competition' | 'visibility'> & { settings?: MultiplayerRoom['settings'] }

export function multiplayerRoomKind(room: RoomLike | null | undefined): MultiplayerRoomKind | undefined {
  if (!room) return undefined
  if (room.settings?.dailyChallenge?.key) return 'daily_arena'
  if (room.competition === 'weekend') return 'weekend_league'
  if (isQuickPlayRoom(room)) return 'quick_play'
  return room.visibility === 'private' ? 'private' : 'public'
}

/**
 * A seat's multiplayer_results.final_rank. The server writes it with finalRankByPlayer
 * (supabase/functions/_shared/multiplayerResultRows.ts) from the room row, its seats and the final
 * live_state, and the snapshot carries the same three, so this runs that function instead of a copy
 * of its order. League tables, cup brackets, seats out before the knockout and any later change to
 * the order (a new tiebreak, a new format) stay the server's. Undefined while the tournament is not
 * complete: the server writes no result then.
 */
export function multiplayerFinalRank(
  room: MultiplayerRoom | null | undefined,
  players: readonly MultiplayerPlayer[],
  playerId: string | null | undefined,
): number | undefined {
  const liveState = room?.live_state
  if (!room || liveState?.tournamentComplete !== true || !playerId) return undefined
  return finalRankByPlayer(room as unknown as Row, players as unknown as Row[], liveState as unknown as Row).get(playerId)
}
