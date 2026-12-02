// The layout of the pitch map (src/components/PitchMap.tsx): where each slot of a formation is drawn.
//
// A drawing only. The order of the slots of a formation (src/engine/formations.ts) is what saves,
// traces, rooms and the swap gesture count by, and nothing here changes it: a drawing names a slot
// by its label, which is unique inside its formation, and the layout gives back its index.

import type { Pos } from './data/types'
import { SECTOR, type Formation } from './engine/formations'

export interface PitchCell {
  /** The index of the slot in `formation.slots`. */
  slot: number
  /** Drawn a step behind the others of its line (the holding midfielder of a triangle). */
  back: boolean
}

const BACK = '>'
/** In a drawing: this slot is a step behind the rest of its line. */
const back = (label: string): string => `${BACK}${label}`

// Each formation as it is played, top to bottom (the attack first, the keeper last) and left to
// right as the team attacks up the screen. The lines between the attack and the keeper are the
// digits of the name: a 4-2-3-1 is drawn in lines of 1, 3, 2 and 4. No line has more than five
// players, the widest a 360px phone takes.
const DRAWINGS: Record<string, readonly (readonly string[])[]> = {
  // A triangle with its point at the back: the holding midfielder behind the two others.
  '4-3-3': [['PE', 'CA', 'PD'], ['MEI 1', back('VOL'), 'MEI 2'], ['LE', 'ZAG 1', 'ZAG 2', 'LD'], ['GOL']],
  // The two holders inside, the two others open.
  '4-4-2': [['CA 1', 'CA 2'], ['MEI 1', 'VOL 1', 'VOL 2', 'MEI 2'], ['LE', 'ZAG 1', 'ZAG 2', 'LD'], ['GOL']],
  '4-2-3-1': [['CA'], ['PE', 'MEI', 'PD'], ['VOL 1', 'VOL 2'], ['LE', 'ZAG 1', 'ZAG 2', 'LD'], ['GOL']],
  // The wing-backs belong to the five, and the playmaker is a step ahead of the other four.
  '3-5-2': [['CA 1', 'CA 2'], [back('ALA E'), back('VOL 1'), 'MEI', back('VOL 2'), back('ALA D')], ['ZAG 1', 'ZAG 2', 'ZAG 3'], ['GOL']],
  '4-2-4': [['PE', 'CA 1', 'CA 2', 'PD'], ['VOL', 'MEI'], ['LE', 'ZAG 1', 'ZAG 2', 'LD'], ['GOL']],
  // The Christmas tree: three, two and one.
  '4-3-2-1': [['CA'], ['MEI 2', 'MEI 3'], ['VOL 1', 'MEI 1', 'VOL 2'], ['LE', 'ZAG 1', 'ZAG 2', 'LD'], ['GOL']],
  '5-3-2': [['CA 1', 'CA 2'], ['MEI 1', back('VOL'), 'MEI 2'], ['ALA E', 'ZAG 1', 'ZAG 2', 'ZAG 3', 'ALA D'], ['GOL']],
  '5-4-1': [['CA'], ['MEI 1', 'VOL 1', 'VOL 2', 'MEI 2'], ['ALA E', 'ZAG 1', 'ZAG 2', 'ZAG 3', 'ALA D'], ['GOL']],
  '3-4-3': [['PE', 'CA', 'PD'], ['ALA E', 'VOL', 'MEI', 'ALA D'], ['ZAG 1', 'ZAG 2', 'ZAG 3'], ['GOL']],
}

function drawn(formation: Formation): PitchCell[][] | null {
  const drawing = DRAWINGS[formation.id]
  if (!drawing) return null
  const lines = drawing.map((line) => line.map((entry): PitchCell => {
    const isBack = entry.startsWith(BACK)
    const label = isBack ? entry.slice(BACK.length) : entry
    return { slot: formation.slots.findIndex((slot) => slot.label === label), back: isBack }
  }))
  // A drawing that does not hold every slot once is not the picture of this formation.
  const slots = lines.flat().map((cell) => cell.slot).sort((a, b) => a - b)
  return slots.length === formation.slots.length && slots.every((slot, index) => slot === index) ? lines : null
}

// A formation with no drawing of its own: one line per sector, the left side on the left.
const SIDE: Partial<Record<Pos, number>> = { LE: 0, PE: 0, LD: 2, PD: 2 }
const side = (pos: Pos): number => SIDE[pos] ?? 1

function bySector(formation: Formation): PitchCell[][] {
  const lines: number[][] = [[], [], [], []]
  formation.slots.forEach((slot, index) => {
    const line = slot.pos === 'GOL' ? 3 : SECTOR[slot.pos] === 'atk' ? 0 : SECTOR[slot.pos] === 'mid' ? 1 : 2
    lines[line].push(index)
  })
  return lines
    .map((line) => [...line].sort((a, b) => side(formation.slots[a].pos) - side(formation.slots[b].pos) || a - b))
    .filter((line) => line.length > 0)
    .map((line) => line.map((slot): PitchCell => ({ slot, back: false })))
}

/** The lines of a formation on the pitch, top to bottom (the attack first, the keeper last), each one left to right. */
export function pitchLines(formation: Formation): PitchCell[][] {
  return drawn(formation) ?? bySector(formation)
}
