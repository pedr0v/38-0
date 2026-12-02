import type { Squad } from './types'

export const COPA_AMERICA_NATIONS: readonly string[] = [
  'Argentina', 'Bolivia', 'Brazil', 'Chile', 'Colombia', 'Ecuador', 'Paraguay',
  'Peru', 'Uruguay', 'Venezuela', 'Mexico', 'United States', 'USA', 'Canada',
  'Costa Rica', 'Panama', 'Jamaica', 'Honduras', 'Japan', 'Qatar',
]
export const COPA_AMERICA_GENERATED_SQUAD_COUNT = 110
export const COPA_AMERICA_SQUAD_COUNT = 152
export const COPA_AMERICA_PLAYER_COUNT = 3281
export const COPA_AMERICA_TOURNAMENT_SIZE = 16

function nationYear(squad: Squad): string {
  const nation = squad.club === 'USA' ? 'United States' : squad.club
  return `${nation}/${squad.year}`
}

export function buildCopaAmericaPool(squads: readonly Squad[]): Squad[] {
  const generated = squads.filter((squad) => squad.league === 'copaamerica')
  const covered = new Set(generated.map(nationYear))
  // One squad per nation and year. The Classic World Cup pool also has the 2026 podium
  // (`2026-argentina-wc`): a nation-year of the 2026 pool keeps the 2026 squad, as before.
  const in2026Pool = new Set(squads.filter((squad) => squad.league === 'wc2026').map(nationYear))
  const extras = squads.filter((squad) =>
    (squad.league === 'wc2026' || (squad.league === 'selecoes' && !in2026Pool.has(nationYear(squad))))
    && COPA_AMERICA_NATIONS.includes(squad.club)
    && !covered.has(nationYear(squad)),
  )
  const pool = [...generated, ...extras]
  if (generated.length !== COPA_AMERICA_GENERATED_SQUAD_COUNT
    || pool.length !== COPA_AMERICA_SQUAD_COUNT
    || new Set(pool.map((squad) => squad.id)).size !== COPA_AMERICA_SQUAD_COUNT
    || pool.reduce((total, squad) => total + squad.players.length, 0) !== COPA_AMERICA_PLAYER_COUNT
    || pool.some((squad) => !COPA_AMERICA_NATIONS.includes(squad.club))) {
    throw new Error(`Copa América pool requires ${COPA_AMERICA_GENERATED_SQUAD_COUNT} generated squads, ${COPA_AMERICA_SQUAD_COUNT} unique squads, and ${COPA_AMERICA_PLAYER_COUNT} players; found ${generated.length} generated and ${pool.length} total`)
  }
  return pool
}
