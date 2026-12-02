// A signed player changing slots in the XI draft: the rule of the "drag to swap" of the draft screen
// (src/screens/Draft.tsx; the gesture is src/slotSwap.ts) and of the `['s', from, to]` op of a draft
// trace. A signed player only plays where his own positions say (the rule of the pick,
// `eligibleSlotsFor`), so a move is legal only between slots both players can hold.
//
// This module is part of the engine bundle: the server replays the moves of a Daily Challenge trace
// and of a room's draft with these same functions (src/multiplayerDraft.ts, src/engine/dailyReplay.ts),
// so a move the screen offers is a move the replay accepts, and no other.

import type { Player, Pos } from '../data/types'
import { squadHasFit, type DraftState, type PickedPlayer } from './draft'

/** The positions of a signed player, read from the squad he was signed from. Null when that squad is not in the draft's decks. */
export function draftPickPositions(state: DraftState, pick: PickedPlayer): readonly Pos[] | null {
  const from = state.current.id === pick.squadId
    ? state.current
    : state.pots.flat().find((squad) => squad.id === pick.squadId)
  const player: Player | undefined = from?.players.find((candidate) => candidate.name === pick.name)
  return player ? player.pos : null
}

type PickPositions = readonly (readonly Pos[] | null)[]

// The positions of the player of each slot (null for an open slot and for a player whose squad is
// not in the decks), read once for a whole question about the draft.
function pickPositions(state: DraftState): PickPositions {
  return state.picks.map((pick) => (pick ? draftPickPositions(state, pick) : null))
}

function draftMoveAllowed(state: DraftState, positions: PickPositions, from: number, to: number): boolean {
  if (from === to) return false
  const slots = state.formation.slots
  const moving = state.picks[from]
  if (!moving || !slots[to]) return false
  const movingPos = positions[from]
  if (!movingPos || !movingPos.includes(slots[to].pos)) return false
  if (state.picks[to]) {
    const otherPos = positions[to]
    return !!otherPos && otherPos.includes(slots[from].pos)
  }
  // A move into an open slot changes which positions are still open. The squad on the table was
  // drawn to fit the open ones, so the move is legal only while it still has a player to sign.
  const picks = [...state.picks]
  picks[to] = moving
  picks[from] = null
  return squadHasFit(state.current, state.formation, picks, state.blockedPlayers, state.engineVersion)
}

// The Duel is one pick with two candidates: nothing moves while it waits for its choice.
const duelWaits = (state: DraftState): boolean => !!state.dailyDuel && !state.dailyDuel.selected

function targetsOf(state: DraftState, positions: PickPositions, from: number): number[] {
  if (!state.picks[from]) return []
  return state.formation.slots.map((_, index) => index).filter((to) => draftMoveAllowed(state, positions, from, to))
}

/** The slots that take the player signed for `from`: a slot whose player can come back, or an open one he can hold. */
export function draftSwapTargets(state: DraftState, from: number): number[] {
  if (!state.picks[from] || duelWaits(state)) return []
  return targetsOf(state, pickPositions(state), from)
}

/**
 * `draftSwapTargets` of every slot, by slot index, worked out in one pass. A screen asks each slot
 * several times per render (can it move, is it a target, the hint): it reads this table instead.
 */
export function draftSwapTable(state: DraftState): number[][] {
  if (duelWaits(state)) return state.formation.slots.map(() => [])
  const positions = pickPositions(state)
  return state.formation.slots.map((_, from) => targetsOf(state, positions, from))
}

/** The draft with the players of the two slots exchanged. An illegal move returns the same state. */
export function swapDraftSlots(state: DraftState, from: number, to: number): DraftState {
  if (!draftSwapTargets(state, from).includes(to)) return state
  const picks = [...state.picks]
  picks[from] = state.picks[to]
  picks[to] = state.picks[from]
  return { ...state, picks }
}
