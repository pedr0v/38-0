// A draft played by a player who keeps moving his signings around ("drag to swap"), for the tests
// that compare what the screen records with what a server replays.
import { expect } from 'vitest'
import { eligibleSlotsFor, isDraftDone, pickPlayer, reroll, type DraftState } from '../src/engine/draft'
import { draftSwapTable, swapDraftSlots } from '../src/engine/draftSwap'
import { mulberry32 } from '../src/engine/rng'

export type DraftRunOp = ['r'] | ['p', number, number] | ['s', number, number]

export interface DraftSwapRun {
  draft: DraftState
  ops: DraftRunOp[]
  /** Moves between two signed players. */
  exchanges: number
  /** Moves of a signed player into an open slot: they change which positions the next draws must fit. */
  intoOpenSlot: number
  /** Moves made with the eleven already signed. */
  afterComplete: number
}

/** Every move the screen offers on this draft, as [from, to]. */
export function offeredMoves(draft: DraftState): [number, number][] {
  return draftSwapTable(draft).flatMap((targets, from) => targets.map((to): [number, number] => [from, to]))
}

/**
 * Plays `draft` to the end as the draft screen does: the re-rolls first, then the best eligible
 * player of each draw, and after every signing up to `movesPerSigning` of the moves the screen
 * offers, drawn by `seed`. Each step goes to `record` in the order it happened.
 */
export function playDraftWithSwaps(
  start: DraftState,
  options: { seed: number; rerolls?: number; movesPerSigning?: number; record?: (op: DraftRunOp) => void },
): DraftSwapRun {
  const rng = mulberry32(options.seed)
  const ops: DraftRunOp[] = []
  const note = (op: DraftRunOp) => {
    ops.push(op)
    options.record?.(op)
  }
  const run: DraftSwapRun = { draft: start, ops, exchanges: 0, intoOpenSlot: 0, afterComplete: 0 }
  let draft = start
  const move = () => {
    for (let i = 0; i < (options.movesPerSigning ?? 2); i++) {
      const offered = offeredMoves(draft)
      if (offered.length === 0) return
      const [from, to] = offered[Math.floor(rng() * offered.length)]
      const next = swapDraftSlots(draft, from, to)
      expect(next).not.toBe(draft)
      if (isDraftDone(draft)) run.afterComplete += 1
      if (draft.picks[to]) run.exchanges += 1
      else run.intoOpenSlot += 1
      note(['s', from, to])
      draft = next
    }
  }
  for (let i = 0; i < (options.rerolls ?? 0); i++) {
    expect(draft.rerolls).toBeGreaterThan(0)
    note(['r'])
    draft = reroll(draft)
  }
  let guard = 0
  while (!isDraftDone(draft) && guard++ < 40) {
    const candidates = draft.current.players
      .map((player, index) => ({ player, index, slots: eligibleSlotsFor(player, draft) }))
      .filter((candidate) => candidate.slots.length > 0)
      .sort((a, b) => b.player.overall - a.player.overall)
    expect(candidates.length).toBeGreaterThan(0)
    // A Daily Duel opens with its two candidates: the first signing is side A.
    const chosen = draft.dailyDuel && !draft.dailyDuel.selected
      ? candidates.find((candidate) => candidate.index === 0)!
      : candidates[0]
    note(['p', chosen.index, chosen.slots[0]])
    draft = pickPlayer(draft, chosen.player, chosen.slots[0])
    move()
  }
  expect(isDraftDone(draft)).toBe(true)
  run.draft = draft
  return run
}
