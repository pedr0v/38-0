import { combineWeekendPools, weekendPoolRequirementsFor } from './engine/weekendPool'
import { eligibleSlotsFor, isDraftDone, pickPlayer, reroll, splitPots, type DraftState } from './engine/draft'
import { swapDraftSlots } from './engine/draftSwap'
import { FORMATIONS, type Formation } from './engine/formations'
import { mulberry32, shuffle } from './engine/rng'
import { ratingsFromXI, xiEntries } from './engine/team'
import { loadPool } from './data/squads'
import { ENGINE_VERSION } from './engine/engineVersion'
import type { Squad } from './data/types'
import { teamLabelLocalized } from './i18n'
import {
  multiplayerPlayerFormationId,
  type MultiplayerAutoDraft,
  type MultiplayerDraftTraceOp,
  type MultiplayerPlayer,
  type MultiplayerRoom,
} from './multiplayer'
import { weekendRoomPoolKind } from './weekendRotation'

const WORLD_CUP_GROUP_COUNT = 12
const WORLD_CUP_GROUP_SIZE = 4

export type { MultiplayerDraftTraceOp }

// Hard cap shared by every trace consumer (client sync, server storage, replay verification).
// The screen stops offering the move of a signed player (`['s', from, to]`) long before it
// (DRAFT_TRACE_SWAPS_MAX in src/draftTraceSwaps.ts), so the signings and the re-rolls of a draft
// always fit in what is left.
export const DRAFT_TRACE_OPS_MAX = 80

// Structural validation of an untrusted ops payload. Returns a normalized copy or null.
export function sanitizeDraftTraceOps(value: unknown): MultiplayerDraftTraceOp[] | null {
  if (!Array.isArray(value) || value.length > DRAFT_TRACE_OPS_MAX) return null
  const out: MultiplayerDraftTraceOp[] = []
  for (const op of value) {
    if (!Array.isArray(op)) return null
    if (op[0] === 'r' && op.length === 1) {
      out.push(['r'])
      continue
    }
    if (
      op[0] === 's' &&
      op.length === 3 &&
      Number.isInteger(op[1]) &&
      Number.isInteger(op[2]) &&
      op[1] >= 0 &&
      op[2] >= 0
    ) {
      out.push(['s', op[1], op[2]])
      continue
    }
    if (
      op[0] === 'p' &&
      Number.isInteger(op[1]) &&
      Number.isInteger(op[2]) &&
      op[1] >= 0 &&
      op[2] >= 0
    ) {
      out.push(['p', op[1], op[2]])
      continue
    }
    return null
  }
  return out
}

export function isDraftTraceOpsPrefix(
  prefix: readonly MultiplayerDraftTraceOp[],
  ops: readonly MultiplayerDraftTraceOp[],
): boolean {
  if (prefix.length > ops.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i][0] !== ops[i][0] || prefix[i][1] !== ops[i][1] || prefix[i][2] !== ops[i][2]) return false
  }
  return true
}

// Replays recorded ops over a freshly seeded draft. Used both to resume an interrupted draft on
// the client (partial ops are fine) and, via applyDraftTraceOps, to verify submitted traces.
export function replayDraftTraceOps(
  draft: DraftState,
  ops: readonly MultiplayerDraftTraceOp[],
  label: string,
): { ok: true; draft: DraftState } | { ok: false; reason: string } {
  let state = draft
  if (ops.length > DRAFT_TRACE_OPS_MAX) return { ok: false, reason: `${label}:too-many-ops` }
  for (const op of ops) {
    if (op[0] === 'r') {
      if (isDraftDone(state)) return { ok: false, reason: `${label}:reroll-after-complete` }
      if (state.rerolls <= 0) return { ok: false, reason: `${label}:reroll-budget` }
      state = reroll(state)
      continue
    }
    if (op[0] === 's') {
      // The rule of the screen (draftSwapTargets): an empty slot, a slot out of the formation or a
      // slot the player cannot hold is a move the screen never offered. A complete XI still moves:
      // the line-up stays on screen until the player starts the campaign.
      const moved = swapDraftSlots(state, op[1], op[2])
      if (moved === state) return { ok: false, reason: `${label}:illegal-swap` }
      state = moved
      continue
    }
    if (isDraftDone(state)) return { ok: false, reason: `${label}:pick-after-complete` }
    const player = state.current.players[op[1]]
    if (!player) return { ok: false, reason: `${label}:player-index` }
    const slotIndex = op[2]
    if (!eligibleSlotsFor(player, state).includes(slotIndex)) return { ok: false, reason: `${label}:illegal-pick` }
    state = pickPlayer(state, player, slotIndex)
  }
  return { ok: true, draft: state }
}

// Verification variant: the trace must produce a complete draft.
export function applyDraftTraceOps(
  draft: DraftState,
  ops: readonly MultiplayerDraftTraceOp[],
  label: string,
): { ok: true; draft: DraftState } | { ok: false; reason: string } {
  const replayed = replayDraftTraceOps(draft, ops, label)
  if (!replayed.ok) return replayed
  if (!isDraftDone(replayed.draft)) return { ok: false, reason: `${label}:incomplete` }
  return replayed
}

export function autoCompleteMultiplayerDraft(
  draft: DraftState,
  onOperation?: (operation: MultiplayerDraftTraceOp) => void,
): DraftState {
  let next = draft
  let guard = 0
  while (!isDraftDone(next) && guard < 16) {
    guard++
    const options = next.current.players
      .map((player) => ({ player, slots: eligibleSlotsFor(player, next) }))
      .filter((option) => option.slots.length > 0)
      .sort((a, b) => b.player.overall - a.player.overall || a.player.name.localeCompare(b.player.name))
    const best = options[0]
    if (!best) break
    const playerIndex = next.current.players.indexOf(best.player)
    onOperation?.(['p', playerIndex, best.slots[0]])
    next = pickPlayer(next, best.player, best.slots[0])
  }
  return next
}

function activePlayerBySlot(players: MultiplayerPlayer[]): Map<number, MultiplayerPlayer> {
  return new Map(
    players
      .filter((player) => player.draft_status !== 'left')
      .map((player) => [player.slot_number, player]),
  )
}

function popSquad(decks: Squad[][], used: Set<string>): Squad | null {
  for (const deck of decks) {
    while (deck.length) {
      const squad = deck.shift()!
      if (used.has(squad.id)) continue
      used.add(squad.id)
      return squad
    }
  }
  return null
}

function worldCupHistoricalSquads(room: MultiplayerRoom, players: MultiplayerPlayer[], pool: Squad[]): Squad[] {
  const rng = mulberry32(((room.seed >>> 0) ^ 0x3b9aca07) >>> 0)
  const pots = splitPots(pool).map((pot) => shuffle(pot, rng))
  // Star rooms must not seed CPU groups from the lower pots: the human star deck only ever rolls
  // the top two (see buildStarsDeck), so a pot-3 CPU would be a squad the draft never shows.
  // Normal rooms keep the realistic one-team-per-pot group seeding.
  const stars = room.settings?.stars === true
  const decksByRow = stars ? [pots[3], pots[2], pots[3], pots[2]] : [pots[3], pots[2], pots[1], pots[0]]
  const fallbackDecks = stars
    ? [[...pots[3], ...pots[2], ...pots[1], ...pots[0]]]
    : [[...pots[3], ...pots[2], ...pots[1], ...pots[0]]]
  const groupFill = Array.from({ length: WORLD_CUP_GROUP_COUNT }, () => 0)
  const humans = players
    .filter((player) => player.draft_status !== 'left' && !player.is_cpu)
    .sort((a, b) => a.slot_number - b.slot_number || a.id.localeCompare(b.id))
  humans.forEach((_, index) => {
    groupFill[index % WORLD_CUP_GROUP_COUNT] += 1
  })
  const used = new Set<string>()
  const squads: Squad[] = []
  for (let row = 0; row < WORLD_CUP_GROUP_SIZE; row++) {
    const openGroups = groupFill.filter((filled) => filled <= row).length
    for (let i = 0; i < openGroups; i++) {
      const squad = popSquad([decksByRow[row], ...fallbackDecks], used)
      if (squad) squads.push(squad)
    }
  }
  return squads
}

function historicalSquads(room: MultiplayerRoom, players: MultiplayerPlayer[], pool: Squad[], count: number): Squad[] {
  if (room.competition === 'worldcup') return worldCupHistoricalSquads(room, players, pool).slice(0, count)
  const rng = mulberry32(((room.seed >>> 0) ^ 0x1f123bb5) >>> 0)
  const pots = splitPots(pool).map((pot) => shuffle(pot, rng))
  const used = new Set<string>()
  const squads: Squad[] = []
  // Star rooms keep CPU seats at heavyweight level too: a mid-table CPU inside a room of
  // star-only human XIs would be a free win, not an opponent.
  const decks = room.settings?.stars === true
    ? [pots[3], pots[2]]
    : [pots[3], pots[2], pots[1], pots[0]]
  while (squads.length < count) {
    const squad = popSquad(decks, used)
    if (!squad) break
    squads.push(squad)
  }
  return squads
}

function draftFromHistoricalSquad(slotNumber: number, squad: Squad, formation: Formation, catalogRevision?: string): MultiplayerAutoDraft {
  const xi = xiEntries(squad, formation, catalogRevision)
  // The stored display_name stays a single canonical string (English), because the server that
  // runs this has no client language. displayNames carries all three languages so each client
  // can localize the CPU team at render time (localizeMultiplayerSnapshot).
  const displayNames = teamLabelLocalized(squad.club, squad.year)
  return {
    slotNumber,
    displayName: displayNames.en,
    displayNames,
    average: Math.round(ratingsFromXI(xi).overall),
    xi,
  }
}

export function buildCpuAutoDraftsFromPool(room: MultiplayerRoom, players: MultiplayerPlayer[], pool: Squad[]): MultiplayerAutoDraft[] {
  const playersBySlot = activePlayerBySlot(players)
  const openSlots = Array.from({ length: room.capacity }, (_, i) => i + 1).filter((slot) => !playersBySlot.get(slot) || playersBySlot.get(slot)?.is_cpu)
  const historicalBySlot = new Map<number, Squad>()
  historicalSquads(room, players, pool, openSlots.length).forEach((squad, index) => {
    historicalBySlot.set(openSlots[index], squad)
  })
  const fallbackBySlot = new Map<number, Squad>()
  historicalSquads(room, [], pool, room.capacity).forEach((squad, index) => {
    fallbackBySlot.set(index + 1, squad)
  })
  const drafts: MultiplayerAutoDraft[] = []
  for (let slot = 1; slot <= room.capacity; slot++) {
    const existing = playersBySlot.get(slot)
    const historical = existing && !existing.is_cpu ? fallbackBySlot.get(slot) : historicalBySlot.get(slot)
    if (!historical) throw new Error(`cpu-draft-failed:${slot}`)
    const formationId = existing && !existing.is_cpu ? multiplayerPlayerFormationId(existing, room) : multiplayerPlayerFormationId(null, room)
    const formation = FORMATIONS.find((f) => f.id === formationId) ?? FORMATIONS[0]
    const drafted = draftFromHistoricalSquad(slot, historical, formation, room.settings?.catalogRevision)
    const isHumanSeat = !!existing && !existing.is_cpu
    drafts.push({
      slotNumber: slot,
      displayName: isHumanSeat ? existing.display_name : drafted.displayName,
      displayNames: isHumanSeat ? null : drafted.displayNames,
      average: drafted.average,
      xi: drafted.xi,
    })
  }
  return drafts
}

export async function buildCpuAutoDrafts(room: MultiplayerRoom, players: MultiplayerPlayer[]): Promise<MultiplayerAutoDraft[]> {
  // The pool of the version the room plays (multiplayer_rooms.engine_version).
  const engineVersion = room.engine_version ?? ENGINE_VERSION
  const pool = room.competition === 'weekend'
    ? combineWeekendPools(await Promise.all(weekendPoolRequirementsFor(weekendRoomPoolKind(room)).map(({ league, isCup }) => loadPool(league, isCup, engineVersion))))
    : await loadPool(room.league, room.mode === 'copadobrasil' || room.mode === 'facup', engineVersion)
  return buildCpuAutoDraftsFromPool(room, players, pool)
}
