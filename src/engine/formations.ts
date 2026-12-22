import type { Pos } from '../data/types'

export interface FormationSlot {
  pos: Pos
  label: string
}

export interface Formation {
  id: string
  name: string
  slots: FormationSlot[]
}

const s = (pos: Pos, label?: string): FormationSlot => ({ pos, label: label ?? pos })

export const FORMATIONS: Formation[] = [
  {
    id: '4-3-3',
    name: '4-3-3',
    slots: [
      s('GOL'), s('LD'), s('ZAG', 'ZAG 1'), s('ZAG', 'ZAG 2'), s('LE'),
      s('VOL'), s('MEI', 'MEI 1'), s('MEI', 'MEI 2'),
      s('PD'), s('CA'), s('PE'),
    ],
  },
  {
    id: '4-4-2',
    name: '4-4-2',
    slots: [
      s('GOL'), s('LD'), s('ZAG', 'ZAG 1'), s('ZAG', 'ZAG 2'), s('LE'),
      s('VOL', 'VOL 1'), s('VOL', 'VOL 2'), s('MEI', 'MEI 1'), s('MEI', 'MEI 2'),
      s('CA', 'CA 1'), s('CA', 'CA 2'),
    ],
  },
  {
    id: '4-2-3-1',
    name: '4-2-3-1',
    slots: [
      s('GOL'), s('LD'), s('ZAG', 'ZAG 1'), s('ZAG', 'ZAG 2'), s('LE'),
      s('VOL', 'VOL 1'), s('VOL', 'VOL 2'),
      s('PD'), s('MEI'), s('PE'),
      s('CA'),
    ],
  },
  {
    id: '3-5-2',
    name: '3-5-2',
    slots: [
      s('GOL'), s('ZAG', 'ZAG 1'), s('ZAG', 'ZAG 2'), s('ZAG', 'ZAG 3'),
      s('LD', 'ALA D'), s('VOL', 'VOL 1'), s('VOL', 'VOL 2'), s('MEI'), s('LE', 'ALA E'),
      s('CA', 'CA 1'), s('CA', 'CA 2'),
    ],
  },
  {
    id: '4-2-4',
    name: '4-2-4 (raiz)',
    slots: [
      s('GOL'), s('LD'), s('ZAG', 'ZAG 1'), s('ZAG', 'ZAG 2'), s('LE'),
      s('VOL'), s('MEI'),
      s('PD'), s('CA', 'CA 1'), s('CA', 'CA 2'), s('PE'),
    ],
  },
  {
    id: '4-3-2-1',
    name: '4-3-2-1',
    slots: [
      s('GOL'), s('LD'), s('ZAG', 'ZAG 1'), s('ZAG', 'ZAG 2'), s('LE'),
      s('VOL', 'VOL 1'), s('VOL', 'VOL 2'), s('MEI', 'MEI 1'),
      s('MEI', 'MEI 2'), s('MEI', 'MEI 3'),
      s('CA'),
    ],
  },
  {
    id: '5-3-2',
    name: '5-3-2',
    slots: [
      s('GOL'), s('LD', 'ALA D'), s('ZAG', 'ZAG 1'), s('ZAG', 'ZAG 2'), s('ZAG', 'ZAG 3'), s('LE', 'ALA E'),
      s('VOL'), s('MEI', 'MEI 1'), s('MEI', 'MEI 2'),
      s('CA', 'CA 1'), s('CA', 'CA 2'),
    ],
  },
  {
    id: '5-4-1',
    name: '5-4-1',
    slots: [
      s('GOL'), s('LD', 'ALA D'), s('ZAG', 'ZAG 1'), s('ZAG', 'ZAG 2'), s('ZAG', 'ZAG 3'), s('LE', 'ALA E'),
      s('VOL', 'VOL 1'), s('VOL', 'VOL 2'), s('MEI', 'MEI 1'), s('MEI', 'MEI 2'),
      s('CA'),
    ],
  },
  {
    id: '3-4-3',
    name: '3-4-3',
    slots: [
      s('GOL'), s('ZAG', 'ZAG 1'), s('ZAG', 'ZAG 2'), s('ZAG', 'ZAG 3'),
      s('LD', 'ALA D'), s('VOL'), s('MEI'), s('LE', 'ALA E'),
      s('PD'), s('CA'), s('PE'),
    ],
  },
]

/**
 * The same line-up with the players of each position in the order of `rankOf` (lowest first), ties in
 * slot order. The positions of the slots do not change.
 */
export function orderWithinPositions<T extends { pos: Pos }>(xi: readonly T[], rankOf: (entry: T, slot: number) => number): T[] {
  const queue = xi.map((entry, slot) => ({ entry, rank: rankOf(entry, slot) })).sort((a, b) => a.rank - b.rank)
  return xi.map(({ pos }) => queue.splice(queue.findIndex(({ entry }) => entry.pos === pos), 1)[0].entry)
}

export const SECTOR: Record<Pos, 'def' | 'mid' | 'atk'> = {
  GOL: 'def', LD: 'def', ZAG: 'def', LE: 'def',
  VOL: 'mid', MEI: 'mid',
  PD: 'atk', PE: 'atk', CA: 'atk',
}
