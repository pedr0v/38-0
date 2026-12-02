import { competitionAccess } from './entitlements'
import { competitionName, type League, type Mode } from './engine/sim'
import { soloCompetitions } from './soloCompetitions'

export interface PracticeCompetition {
  key: string
  league: League
  mode: Mode
  name: string
}

// The 2026 pool of a card that has two eras on the Home. The card itself is the classic era.
const ERA_2026: Partial<Record<string, League>> = { brasileirao: 'brasileirao2026', 'copa-do-mundo': 'wc2026' }

/**
 * The competitions a practice run can be played in: the solo competitions of the Home that this
 * account can enter now, each card with its format, plus the 2026 era of the two cards that have
 * one. `competitionAccess` decides each row, as it does for the cards and at the start of a game.
 */
export function practiceCompetitions(paid: boolean, now: number): PracticeCompetition[] {
  return soloCompetitions()
    .flatMap((entry): PracticeCompetition[] => {
      const row = { key: entry.id, league: entry.league, mode: entry.mode, name: entry.name }
      const era = ERA_2026[entry.id]
      return era ? [row, { key: `${entry.id}-2026`, league: era, mode: entry.mode, name: competitionName(era, entry.mode) }] : [row]
    })
    .filter((entry) => competitionAccess(entry.league, entry.mode, paid, now).canEnter)
}
