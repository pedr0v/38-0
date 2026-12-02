import type { Squad } from './types'

export const EURO_SQUAD_COUNT = 124
export const EURO_TOURNAMENT_SIZE = 24

export function validateEuroPool(squads: readonly Squad[]): Squad[] {
  const ids = new Set(squads.map((squad) => squad.id))
  if (squads.length !== EURO_SQUAD_COUNT || ids.size !== EURO_SQUAD_COUNT) {
    throw new Error(`Euro pool requires ${EURO_SQUAD_COUNT} unique sourced squads; found ${ids.size}`)
  }
  if (squads.length < EURO_TOURNAMENT_SIZE) {
    throw new Error(`Euro tournament requires at least ${EURO_TOURNAMENT_SIZE} squads`)
  }
  return [...squads]
}
