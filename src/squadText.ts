import type { Squad } from './data/types'
import { teamLabel, tr } from './i18n'

// The title and the story of a drawn squad, for the draft screens. A draft snapshot or a save keeps
// its squads whole, so a squad that left the pool since then still has its club and year: that is
// its title, and it has no story to tell (the caller hides the empty line).
export function squadTitleText(squad: Pick<Squad, 'title' | 'club' | 'year'>): string {
  return tr(squad.title, teamLabel(squad.club, squad.year))
}

export function squadCuriosityText(squad: Pick<Squad, 'curiosity'>): string {
  return tr(squad.curiosity, '')
}
