import type { Player, Squad } from '../data/types'
import { eligibleSlotsFor, type DraftState, type PickedPlayer } from './draft'
import { ENGINE_VERSION } from './engineVersion'
import type { Formation } from './formations'

// The free draft of a practice run: the player fills each slot of the formation with any player of
// the competition's draft pool. Nothing is drawn, so no function here takes an Rng.
//
// The result is a plain DraftState, so the rest of the game (xiFromDraft, buildUserTeam, the season
// build, the saved draft) reads it like any finished draft. The draw fields carry no draw: one deck
// holding the squad of the last signing, which is also `current`, and no re-rolls.
//
// The rules of a slot are the normal draft's own (eligibleSlotsFor): the slot's position is one of
// the player's positions, and no person plays twice. One squad may give any number of players.

export interface FreeDraftCandidate {
  squad: Squad
  player: Player
}

export function startFreeDraft(pool: readonly Squad[], formation: Formation, engineVersion: number = ENGINE_VERSION, catalogRevision?: string): DraftState {
  const first = pool[0]
  if (!first) throw new Error('Free draft requires a squad pool')
  return {
    formation,
    pots: [[first]],
    potPos: [0],
    potSchedule: formation.slots.map(() => 0),
    pot: 0,
    stars: false,
    current: first,
    rerolls: 0,
    rerollsTotal: 0,
    adGated: 0,
    picks: formation.slots.map(() => null),
    skipped: [],
    engineVersion,
    ...(catalogRevision !== undefined ? { catalogRevision } : {}),
  }
}

// The draft as the normal rules must see it to judge one slot: the squad on offer is `squad`, and
// the slot is open, so the player who holds it now may be replaced (also by himself).
function slotOffer(state: DraftState, squad: Squad, slotIndex: number): DraftState {
  const picks = [...state.picks]
  picks[slotIndex] = null
  return { ...state, current: squad, picks }
}

/** Whether `player` of `squad` may take the slot: in position, and not a person already in the XI. */
export function fitsFreeDraftSlot(state: DraftState, squad: Squad, player: Player, slotIndex: number): boolean {
  if (slotIndex < 0 || slotIndex >= state.formation.slots.length || !squad.players.includes(player)) return false
  return eligibleSlotsFor(player, slotOffer(state, squad, slotIndex)).includes(slotIndex)
}

/** Every player of the pool who may take the slot, in pool order. */
export function freeDraftCandidates(state: DraftState, pool: readonly Squad[], slotIndex: number): FreeDraftCandidate[] {
  const slot = state.formation.slots[slotIndex]
  if (!slot) return []
  const candidates: FreeDraftCandidate[] = []
  for (const squad of pool) {
    const offer = slotOffer(state, squad, slotIndex)
    for (const player of squad.players) {
      // The position first: it is the cheap test, and it drops most of a large pool before the
      // identity rule compares names.
      if (player.pos.includes(slot.pos) && eligibleSlotsFor(player, offer).includes(slotIndex)) {
        candidates.push({ squad, player })
      }
    }
  }
  return candidates
}

// The signing of a player, field by field what the drawn draft writes (its builder is private to
// src/engine/draft.ts). It is rebuilt here on purpose: draft.ts is part of the engine the server
// replays, and any edit to it, even an export, changes the engine fingerprint clients and server
// must share. tests/engine.test.ts compares the two signings.
function signing(squad: Squad, player: Player): PickedPlayer {
  return {
    name: player.name,
    overall: player.overall,
    squadId: squad.id,
    club: squad.club,
    year: squad.year,
    title: squad.title,
    colors: squad.colors,
    legacy: player.facts.legado,
  }
}

/** Puts the player in the slot (replacing who was there). An illegal placement changes nothing. */
export function placeFreeDraftPlayer(state: DraftState, squad: Squad, player: Player, slotIndex: number): DraftState {
  if (!fitsFreeDraftSlot(state, squad, player, slotIndex)) return state
  const picks = [...state.picks]
  picks[slotIndex] = signing(squad, player)
  return { ...state, picks, current: squad, pots: [[squad]] }
}

/** Empties the slot. */
export function clearFreeDraftSlot(state: DraftState, slotIndex: number): DraftState {
  if (state.picks[slotIndex] == null) return state
  const picks = [...state.picks]
  picks[slotIndex] = null
  return { ...state, picks }
}
