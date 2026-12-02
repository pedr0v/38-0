import type { DraftState } from '../../engine/draft'

// The three tips of the guided Daily of the first open, in order.
export type DraftCoachTip = 'duel' | 'sign' | 'tray'

/**
 * The tip a draft shows now, or null: the duel while it is the offer, the first signing on the
 * first squad after it, the team being built right after that signing. A tip the player hid
 * (`hidden`) does not come back; the next one comes with the next step of the draft.
 */
export function draftCoachTip(draft: DraftState, hidden: ReadonlySet<DraftCoachTip>): DraftCoachTip | null {
  const picks = draft.picks.filter((pick) => pick !== null).length
  if (picks >= draft.formation.slots.length) return null
  const duel = draft.dailyDuel
  if (duel && !duel.selected && draft.current.id.startsWith('daily-duel-')) {
    return hidden.has('duel') ? null : 'duel'
  }
  // Picks made from a squad of the draw (the duelist is not one of them).
  const squadPicks = picks - (duel?.selected ? 1 : 0)
  if (squadPicks <= 0) return hidden.has('sign') ? null : 'sign'
  if (squadPicks === 1) return hidden.has('tray') ? null : 'tray'
  return null
}
