// Moving players between slots without spending anything: the rules of the "drag to swap" of the
// pitch map (src/components/PitchMap.tsx) and of the line-up lists. The gesture is src/slotSwap.ts.
//
// Two rule sets, one per kind of line-up:
//   - the XI draft: a signed player only plays where his own positions say (the rule of the pick,
//     `eligibleSlotsFor`), so a move is legal only between slots both players can hold;
//   - the manager's line-up (dressing room, half-time): any player already on the pitch can take any
//     other slot, out of position included, as in the substitute dialog (`swapOnPitch` in
//     src/screens/Season.tsx). It never spends a substitution.
//
// The draft rules live in src/engine/draftSwap.ts, inside the engine bundle: the server replays the
// moves of a Daily Challenge trace and of a room's draft with them. The manager's line-up never
// reaches a server, so its rules stay here.

export { draftPickPositions, draftSwapTable, draftSwapTargets, swapDraftSlots } from './engine/draftSwap'

/**
 * The slots that take the player of `from` in a manager's line-up: every other slot, a hole
 * included. `locked` slots take part in no move (a player who must leave the pitch, a player who
 * cannot play): they are settled by the substitute dialog.
 */
export function lineupSwapTargets(
  lineup: readonly (number | null)[],
  from: number,
  locked: readonly number[] = [],
): number[] {
  const moving = lineup[from]
  if (moving === null || moving === undefined || locked.includes(from)) return []
  return lineup.map((_, index) => index).filter((to) => to !== from && !locked.includes(to))
}

/** The line-up with the two slots exchanged. An illegal move returns the same array. */
export function swapLineupSlots(
  lineup: readonly (number | null)[],
  from: number,
  to: number,
  locked: readonly number[] = [],
): (number | null)[] {
  if (!lineupSwapTargets(lineup, from, locked).includes(to)) return lineup as (number | null)[]
  const next = [...lineup]
  next[from] = lineup[to]
  next[to] = lineup[from]
  return next
}
