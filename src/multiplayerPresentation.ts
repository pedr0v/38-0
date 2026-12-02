import { isRoundRobinMultiplayerCompetition, type MultiplayerLiveState, type MultiplayerPlayer, type MultiplayerRoom } from './multiplayer'
import { nextMultiplayerOpponent, nextMultiplayerRoundLabel } from './multiplayerLive'
import { weekendRoomFormat } from './weekendRotation'
import { finalRankByPlayer } from '../supabase/functions/_shared/multiplayerResultRows'
import type { Row } from '../supabase/functions/_shared/rowValues'

/** Use the tournament schedule to find a participant's pending entry stage. */
export function multiplayerPendingCupEntry(
  room: MultiplayerRoom | null,
  players: MultiplayerPlayer[],
  playerId: string | undefined,
  liveState: MultiplayerLiveState | null = room?.live_state ?? null,
): string | null {
  if (room?.competition !== 'copadobrasil' || !playerId || liveState?.tournamentComplete) return null
  for (let round = 0; round <= 4; round += 1) {
    // An empty previous round includes only the new entrants in each stage.
    const entryRoom = { ...room, status: 'ready' as const, current_round: round, live_state: null }
    if (nextMultiplayerOpponent(entryRoom, players, playerId, { revealKnockout: true })) {
      return (liveState?.roundNumber ?? 0) <= round
        ? nextMultiplayerRoundLabel(entryRoom).split(' — ')[0]
        : null
    }
  }
  return null
}

type MultiplayerLeagueRoom = Pick<MultiplayerRoom, 'competition' | 'capacity' | 'settings'>

/**
 * Pontos corridos: brasileirao, brasileirao2026, english, bundesliga, seriea and ligue1 play a double
 * round robin, and a Weekend rotation room can draw league16. A league knocks nobody out. When it
 * ends, every seat but the champion's finishes in a place of the table.
 */
export function isMultiplayerLeagueRoom(room: MultiplayerLeagueRoom | null | undefined): boolean {
  return !!room && (isRoundRobinMultiplayerCompetition(room.competition) || weekendRoomFormat(room) === 'league16')
}

/**
 * A seat's place once a league room ends: its multiplayer_results.final_rank, from the server's own
 * finalRankByPlayer. A round-robin room ranks by rankedLeagueTableRows (points, goal difference, goals
 * for, then playerId), never by the stored table order; a league16 room by weekendRotationFinalOrder.
 * Null before the end, outside a league room, or for a seat without a place.
 */
export function multiplayerLeagueFinalPlace(
  room: MultiplayerLeagueRoom,
  liveState: MultiplayerLiveState,
  players: MultiplayerPlayer[],
  playerId: string,
): number | null {
  if (!isMultiplayerLeagueRoom(room) || !liveState.tournamentComplete) return null
  // The snapshot carries the same room, seat and live_state JSON the server ranks.
  const ranks = finalRankByPlayer(room as unknown as Row, players as unknown as Row[], liveState as unknown as Row)
  return ranks.get(playerId) ?? null
}
