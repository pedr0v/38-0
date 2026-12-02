import { FORMATIONS, type Formation } from './engine/formations'
import type { XIEntry } from './engine/sim'

// The formation an XI is laid out in: the one whose slots hold its positions, in its order.
export const formationOfXI = (xi: readonly XIEntry[]): Formation | null =>
  FORMATIONS.find((f) => f.slots.length === xi.length && f.slots.every((slot, i) => slot.pos === xi[i].pos)) ?? null
