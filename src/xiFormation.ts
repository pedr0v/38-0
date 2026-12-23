import { FORMATIONS, orderWithinPositions, type Formation } from './engine/formations'
import type { XIEntry } from './engine/sim'

// The formation an XI is laid out in: the one whose slots hold its positions, in its order.
export const formationOfXI = (xi: readonly XIEntry[]): Formation | null =>
  FORMATIONS.find((f) => f.slots.length === xi.length && f.slots.every((slot, i) => slot.pos === xi[i].pos)) ?? null

/**
 * The XI with every player in the slot the draft left him in. A Daily campaign plays the players of a
 * position in the order they were signed (src/engine/dailyReplay.ts); the screen shows the drafted slots.
 */
export const inDraftedSlots = (xi: readonly XIEntry[], picks: readonly { name: string }[]): XIEntry[] => {
  const slotOf = new Map(picks.map((pick, slot) => [pick.name, slot]))
  return orderWithinPositions(xi, (entry, slot) => slotOf.get(entry.name) ?? slot)
}
