// "Jogar agora" on the client: the queue status the lobby listing carries, and the quick-play mark
// of a room. The rules (rotation, seats held for a Patrono) live in the shared module the server
// runs; this file only reads what the server sent.
import {
  QUICK_PLAY_PATRON_SEATS,
  isQuickPlayCompetition,
  quickPlaySlot,
  roomQuickPlay,
  type QuickPlayCompetition,
} from '../supabase/functions/_shared/multiplayerQuickPlay'

export { QUICK_PLAY_PATRON_SEATS, quickPlaySlot, roomQuickPlay, type QuickPlayCompetition }

export interface QuickPlayStatus {
  /** The competition of the forming lobby, or the one the next lobby opens with. */
  competition: QuickPlayCompetition
  capacity: number
  /** Code of the forming lobby; null while no lobby is open. */
  code: string | null
  /** Humans present in the forming lobby. */
  humans: number
  lobbyReadyAt: string | null
  /** Quick rooms in draft or in play, among the active rooms of the listing. */
  playing: number
  nextCompetition: QuickPlayCompetition
  slotEndsAt: string
  patronSeats: number
}

function finiteInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback
}

/**
 * The queue status of a list_public answer. Null from a server without "Jogar agora" and before the
 * queue opens: the lobby then shows no queue at all.
 */
export function quickPlayStatusOf(value: unknown): QuickPlayStatus | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (!isQuickPlayCompetition(raw.competition)) return null
  const slot = quickPlaySlot()
  return {
    competition: raw.competition,
    capacity: finiteInt(raw.capacity, slot.capacity),
    code: typeof raw.code === 'string' && raw.code ? raw.code : null,
    humans: finiteInt(raw.humans, 0),
    lobbyReadyAt: typeof raw.lobbyReadyAt === 'string' && raw.lobbyReadyAt ? raw.lobbyReadyAt : null,
    playing: finiteInt(raw.playing, 0),
    nextCompetition: isQuickPlayCompetition(raw.nextCompetition) ? raw.nextCompetition : slot.next,
    slotEndsAt: typeof raw.slotEndsAt === 'string' ? raw.slotEndsAt : new Date(slot.endsAt).toISOString(),
    patronSeats: finiteInt(raw.patronSeats, QUICK_PLAY_PATRON_SEATS),
  }
}

export function isQuickPlayRoom(room: { settings?: unknown } | null | undefined): boolean {
  return roomQuickPlay(room) !== null
}
