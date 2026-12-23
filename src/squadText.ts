import type { Squad } from './data/types'
import { nationName, teamLabel, tr } from './i18n'

// The title and the story of a drawn squad, for the draft screens. A draft snapshot or a save keeps
// its squads whole, so a squad that left the pool since then still has its club and year: that is
// its title, and it has no story to tell (the caller hides the empty line).
export function squadTitleText(squad: Pick<Squad, 'title' | 'club' | 'year'>): string {
  return tr(squad.title, teamLabel(squad.club, squad.year))
}

export function squadCuriosityText(squad: Pick<Squad, 'curiosity'>): string {
  return tr(squad.curiosity, '')
}

/**
 * The club of a drawn squad in the current language. The opening squad of a Daily Duel holds the two
 * clubs of its duelists in one name (engine/draft.ts), so each side is translated on its own.
 */
export function squadClubText(squad: Pick<Squad, 'club'>): string {
  return squad.club.split(' × ').map(nationName).join(' × ')
}
