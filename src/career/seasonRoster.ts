import type { RosterPlayer } from '../engine/roster'
import type { CareerPlayer } from './types'

// Shared save data types the roster as ordinary Manager players. Career snapshots also carry IDs.
export function careerRosterId(player: RosterPlayer | undefined): string | undefined {
  return player && 'id' in player && typeof player.id === 'string' ? player.id : undefined
}

export function remapCareerLineup(
  lineup: (number | null)[] | undefined,
  previousRoster: readonly RosterPlayer[],
  nextRoster: readonly CareerPlayer[],
): (number | null)[] | undefined {
  const indices = new Map(nextRoster.map((player, index) => [player.id, index]))
  return lineup?.map((index) => {
    if (index === null) return null
    const id = careerRosterId(previousRoster[index])
    return id === undefined ? null : indices.get(id) ?? null
  })
}
