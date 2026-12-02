import type { League, Squad } from '../data/types'
import type { WeekendPoolKind } from '../weekendRotation'

/** Stable ordering is shared by the browser and replay verifier. Keep original squad IDs. */
export const WEEKEND_POOL_REQUIREMENTS: readonly { league: League; isCup: boolean }[] = [
  { league: 'brasileirao', isCup: true },
  { league: 'brasileirao2026', isCup: false },
  { league: 'english', isCup: true },
  { league: 'selecoes', isCup: false },
  { league: 'wc2026', isCup: false },
  { league: 'champions', isCup: false },
  { league: 'libertadores', isCup: false },
  { league: 'euro', isCup: false },
  { league: 'copaamerica', isCup: false },
  { league: 'clubworldcup', isCup: false },
]

// National-team parts of the Weekend pool. Every other part holds clubs.
const WEEKEND_NATION_LEAGUES: ReadonlySet<League> = new Set<League>(['selecoes', 'wc2026', 'euro', 'copaamerica'])

/**
 * The parts of a Weekend draft pool, in WEEKEND_POOL_REQUIREMENTS order: everything, clubs only or
 * national teams only. The rotation (src/weekendRotation.ts) draws the kind per room. Both subsets
 * come from the multi-weekend replay pool, so the replay pool files do not change.
 */
export function weekendPoolRequirementsFor(kind: WeekendPoolKind | undefined): readonly { league: League; isCup: boolean }[] {
  if (kind === 'clubs') return WEEKEND_POOL_REQUIREMENTS.filter(({ league }) => !WEEKEND_NATION_LEAGUES.has(league))
  if (kind === 'nations') return WEEKEND_POOL_REQUIREMENTS.filter(({ league }) => WEEKEND_NATION_LEAGUES.has(league))
  return WEEKEND_POOL_REQUIREMENTS
}

export function combineWeekendPools(parts: readonly (readonly Squad[])[]): Squad[] {
  const seen = new Set<string>()
  return parts.flatMap((part) => part.filter((squad) => {
    if (seen.has(squad.id)) return false
    seen.add(squad.id)
    return true
  }))
}
