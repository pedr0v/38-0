import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react'
import type { Pos } from './data/types'
import { rerollBudget } from './engine/draft'
import { useAuth } from './authContext'
import { L, nationName, posLabel } from './i18n'

// Shared helpers of the draft album (src/components/DraftAlbum.tsx). The XI draft (Draft) and the
// manager-mode roster draft (RosterDraft) use them.

/** The CTA surface of the member "+1 sorteio" offer. offerVariantFor() in membershipCopy.ts reads it. */
export const DRAFT_REROLL_UPSELL_SURFACE = 'draft'

/** The four sectors of the album page and of the roster line-up. */
export const draftSectors = (): { name: string; pos: Pos[] }[] => [
  { name: L('Gol', 'Goal', 'Portería'), pos: ['GOL'] },
  { name: L('Defesa', 'Defence', 'Defensa'), pos: ['LD', 'ZAG', 'LE'] },
  { name: L('Meio-campo', 'Midfield', 'Mediocampo'), pos: ['VOL', 'MEI'] },
  { name: L('Ataque', 'Attack', 'Ataque'), pos: ['PD', 'PE', 'CA'] },
]

/** The label of a formation slot in the language on view, keeping a "1/2" suffix. */
export function draftSlotLabel(slot: { pos: string; label: string }): string {
  // The wing-backs are the only slots whose label does not hold their position code.
  if (slot.label === 'ALA D') return L('ALA D', 'RWB', 'CAD')
  if (slot.label === 'ALA E') return L('ALA E', 'LWB', 'CAI')
  return slot.label.replace(slot.pos, posLabel(slot.pos))
}

/** A text without accents or case, for a name search: "Zé" finds "ze". */
export function draftSearchKey(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
}

/** The average rating of the players signed so far, or null before the first one. */
export function draftAverage(picks: readonly ({ overall: number } | null)[]): number | null {
  const signed = picks.filter((pick): pick is { overall: number } => pick !== null)
  return signed.length > 0 ? Math.round(signed.reduce((sum, pick) => sum + pick.overall, 0) / signed.length) : null
}

/** The club of a signed player, with the two-digit year: "Brasil 70". A 2026 squad shows no year. */
export function draftFromLabel(club: string, year: number): string {
  return `${nationName(club)}${year === 2026 ? '' : ` ${String(year).slice(2)}`}`
}

/** The re-roll count without the member's extra re-roll. */
export function baseRerollCount(encyclopedia: boolean): number {
  return rerollBudget(encyclopedia, false).total
}

/**
 * Gives the member's extra re-roll to a draft that started before the player became a member.
 * A draft that started with the base count gets +1 once. A member draft already has the +1, so
 * the equality check makes this a no-op for it.
 */
export function useMemberRerollGrant<T extends { rerolls: number; rerollsTotal: number }>(
  draft: T,
  onChange: (next: T) => void,
  encyclopedia: boolean,
  enabled = true,
): void {
  const { paid } = useAuth()
  // Reads the draft of the render that flipped `paid` or `enabled`; a later pick never re-grants.
  const grant = useEffectEvent(() => {
    if (enabled && paid && draft.rerollsTotal === baseRerollCount(encyclopedia)) {
      onChange({ ...draft, rerolls: draft.rerolls + 1, rerollsTotal: draft.rerollsTotal + 1 })
    }
  })
  useEffect(() => { grant() }, [paid, enabled])
}

export const noOtherSquadText = () => L(
  'Não há outro elenco para sortear neste pote.',
  'There is no other squad to draw in this pot.',
  'No hay otro plantel para sortear en este bombo.',
)

/**
 * Brings the draft screen back into view when the last pick completes the XI. The album leaves the
 * page at that moment, so a phone that had scrolled down to it was left on the end of the page (the
 * ad and the footer) instead of on the line-up it just finished. A draft that mounts complete (a
 * resumed one) stays where the page already is. `.draft-screen` sets the scroll margin.
 */
export function useShowLineupWhenDone(done: boolean): RefObject<HTMLDivElement | null> {
  const screen = useRef<HTMLDivElement>(null)
  const wasDone = useRef(done)
  useLayoutEffect(() => {
    if (done && !wasDone.current) screen.current?.scrollIntoView?.({ block: 'start' })
    wasDone.current = done
  }, [done])
  return screen
}
