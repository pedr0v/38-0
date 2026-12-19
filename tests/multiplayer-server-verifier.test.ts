import { beforeAll, describe, expect, it } from 'vitest'
import { getPool, loadPool } from '../src/data/squads'
import { eligibleSlotsFor, isDraftDone, pickPlayer, potPicksFor, reroll, rerollBudget, startDraft } from '../src/engine/draft'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { deriveMultiplayerDraftSeed, type MultiplayerPlayer, type MultiplayerRoom } from '../src/multiplayer'
import {
  DRAFT_TRACE_OPS_MAX,
  isDraftTraceOpsPrefix,
  type MultiplayerDraftTraceOp,
  replayDraftTraceOps,
  sanitizeDraftTraceOps,
} from '../src/multiplayerDraft'
import { DRAFT_TRACE_SWAPS_MAX, draftTraceSwapsLeft } from '../src/draftTraceSwaps'
import { draftSwapTargets } from '../src/engine/draftSwap'
import { xiFromDraft } from '../src/engine/dailyReplay'
import { offeredMoves, playDraftWithSwaps, type DraftSwapRun } from './draftSwapRun'
import {
  verifyMultiplayerDraftTrace,
  type ReplayPoolData,
} from '../supabase/functions/_shared/engineBundle.entry'

const room: MultiplayerRoom = {
  id: 'room-1',
  code: 'ABC123',
  visibility: 'private',
  competition: 'brasileirao',
  league: 'brasileirao',
  mode: 'roundRobin',
  capacity: 20,
  status: 'drafting',
  seed: 123456,
  host_player_id: 'player-1',
  current_round: 0,
  live_state: null,
  settings: {},
  created_at: '2026-07-09T00:00:00.000Z',
  updated_at: '2026-07-09T00:00:00.000Z',
  started_at: '2026-07-09T00:00:00.000Z',
}

const player: MultiplayerPlayer = {
  id: 'player-1',
  room_id: room.id,
  user_key: null,
  slot_number: 1,
  display_name: 'Player',
  formation_id: '4-3-3',
  draft_status: 'drafting',
  picks_count: 0,
  average: null,
  xi: null,
  confirmed_at: null,
  joined_at: room.created_at,
  last_seen_at: room.created_at,
}

let replayPools: ReplayPoolData
let ops: MultiplayerDraftTraceOp[]
let xi: { pos: string; name: string; overall: number }[]

beforeAll(async () => {
  await loadPool('brasileirao', false, ENGINE_VERSION)
  const pool = getPool('brasileirao', false, ENGINE_VERSION)
  replayPools = {
    engineVersion: ENGINE_VERSION,
    pool: 'multi',
    pools: { 'brasileirao:base': pool },
  }
  const formation = FORMATIONS.find((item) => item.id === player.formation_id)!
  const budget = rerollBudget(false, false)
  let draft = startDraft(
    pool,
    formation,
    mulberry32(deriveMultiplayerDraftSeed(room.seed, player.slot_number)),
    budget.total,
    false,
    potPicksFor(room.mode),
    budget.adGated,
  )
  ops = []
  while (!isDraftDone(draft)) {
    const option = draft.current.players
      .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) }))
      .find((entry) => entry.slots.length > 0)
    if (!option) throw new Error('test draft has no eligible player')
    ops.push(['p', option.index, option.slots[0]])
    draft = pickPlayer(draft, option.candidate, option.slots[0])
  }
  xi = draft.picks.map((pick, index) => ({
    pos: formation.slots[index].pos,
    name: pick!.name,
    overall: pick!.overall,
  }))
})

describe('multiplayer server draft replay', () => {
  it('accepts the exact deterministic operation trace and XI', () => {
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, replayPools))
      .toEqual({ status: 'match', xi })
  })

  it('accepts competition-scoped multiplayer replay artifacts', () => {
    expect(verifyMultiplayerDraftTrace(
      room,
      player,
      ops,
      xi,
      false,
      { ...replayPools, pool: 'multi-brasileirao' },
    )).toEqual({ status: 'match', xi })
  })

  it('rejects a forged rating even when the rest of the roster is unchanged', () => {
    const forged = xi.map((entry, index) => index === 0 ? { ...entry, overall: 100 } : entry)
    expect(verifyMultiplayerDraftTrace(room, player, ops, forged, false, replayPools))
      .toEqual({ status: 'mismatch', reason: 'xi:0' })
  })

  it('fails indeterminate when the required versioned pool artifact is missing', () => {
    const missing: ReplayPoolData = { engineVersion: ENGINE_VERSION, pool: 'multi', pools: {} }
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, missing))
      .toEqual({ status: 'indeterminate', reason: 'pool-data:brasileirao:base' })
  })

  it('replays Copa do Brasil drafts from the cup pool instead of the Brasileirão base pool', async () => {
    await loadPool('brasileirao', true, ENGINE_VERSION)
    const cupPool = getPool('brasileirao', true, ENGINE_VERSION)
    const copaRoom: MultiplayerRoom = {
      ...room,
      competition: 'copadobrasil',
      mode: 'copadobrasil',
      capacity: 64,
    }
    expect(verifyMultiplayerDraftTrace(copaRoom, player, [], [], false, replayPools))
      .toEqual({ status: 'indeterminate', reason: 'pool-data:brasileirao:cup' })

    const formation = FORMATIONS.find((item) => item.id === player.formation_id)!
    const budget = rerollBudget(false, false)
    let draft = startDraft(
      cupPool,
      formation,
      mulberry32(deriveMultiplayerDraftSeed(copaRoom.seed, player.slot_number)),
      budget.total,
      false,
      potPicksFor(copaRoom.mode),
      budget.adGated,
    )
    const copaOps: MultiplayerDraftTraceOp[] = []
    while (!isDraftDone(draft)) {
      const option = draft.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) }))
        .find((entry) => entry.slots.length > 0)
      if (!option) throw new Error('Copa test draft has no eligible player')
      copaOps.push(['p', option.index, option.slots[0]])
      draft = pickPlayer(draft, option.candidate, option.slots[0])
    }
    const copaXI = draft.picks.map((pick, index) => ({
      pos: formation.slots[index].pos,
      name: pick!.name,
      overall: pick!.overall,
    }))
    const copaPools: ReplayPoolData = {
      engineVersion: ENGINE_VERSION,
      pool: 'multi-copadobrasil',
      pools: { 'brasileirao:cup': cupPool },
    }
    expect(verifyMultiplayerDraftTrace(copaRoom, player, copaOps, copaXI, false, copaPools))
      .toEqual({ status: 'match', xi: copaXI })
  })
})

describe('confirm after the draft deadline', () => {
  it('replays another deck once the deadline sweep has moved the seat to capacity + slot', () => {
    // finalize_expired_multiplayer_draft (0057) keeps a seat that did not confirm in time as `left`
    // and moves it out of the playable range. The draft deck is seeded from the slot, so the trace
    // the player drew on slot 1 no longer replays on slot 21: the load test's `illegal-pick`.
    const moved: MultiplayerPlayer = { ...player, draft_status: 'left', slot_number: room.capacity + player.slot_number }
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, replayPools)).toEqual({ status: 'match', xi })
    expect(verifyMultiplayerDraftTrace(room, moved, ops, xi, false, replayPools)).toEqual({ status: 'mismatch', reason: 'multiplayer:illegal-pick' })
  })
})

describe('multiplayer draft ops lock (F5 exploit)', () => {
  const traceOps = (...items: MultiplayerDraftTraceOp[]): MultiplayerDraftTraceOp[] => items

  const freshDraft = () => {
    const formation = FORMATIONS.find((item) => item.id === player.formation_id)!
    const budget = rerollBudget(false, false)
    return startDraft(
      getPool('brasileirao', false, ENGINE_VERSION),
      formation,
      mulberry32(deriveMultiplayerDraftSeed(room.seed, player.slot_number)),
      budget.total,
      false,
      potPicksFor(room.mode),
      budget.adGated,
    )
  }

  it('accepts a trace that extends the stored ops, and stays fail-open for empty/garbled stored ops', () => {
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, replayPools, ops.slice(0, 3)))
      .toEqual({ status: 'match', xi })
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, replayPools, ops))
      .toEqual({ status: 'match', xi })
    // No stored ops (seat never reported progress: legacy front, offline draft) verifies as today.
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, replayPools, []))
      .toEqual({ status: 'match', xi })
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, replayPools, 'garbled'))
      .toEqual({ status: 'match', xi })
  })

  it('rejects a redraft whose trace does not extend the server-observed ops', () => {
    // Diverging history: the server saw a reroll first; the resubmitted trace pretends it never happened.
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, replayPools, traceOps(['r'], ...ops.slice(0, 2))))
      .toEqual({ status: 'mismatch', reason: 'ops-prefix' })
    // Shrunken history: the submitted trace is shorter than what the server already recorded.
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, replayPools, traceOps(...ops, ['r'])))
      .toEqual({ status: 'mismatch', reason: 'ops-prefix' })
  })

  it('replays a partial ops prefix to the exact resumed draft state (F5 resume)', () => {
    let manual = freshDraft()
    const resumeOps: MultiplayerDraftTraceOp[] = [['r']]
    manual = reroll(manual)
    for (let i = 0; i < 3; i++) {
      const option = manual.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, manual) }))
        .find((entry) => entry.slots.length > 0)!
      resumeOps.push(['p', option.index, option.slots[0]])
      manual = pickPlayer(manual, option.candidate, option.slots[0])
    }
    const replayed = replayDraftTraceOps(freshDraft(), resumeOps, 'resume')
    expect(replayed.ok).toBe(true)
    if (!replayed.ok) return
    expect(replayed.draft.picks.filter(Boolean)).toHaveLength(3)
    expect(replayed.draft.picks.map((pick) => pick?.name ?? null)).toEqual(manual.picks.map((pick) => pick?.name ?? null))
    expect(replayed.draft.current.id).toBe(manual.current.id)
    // The spent reroll stays spent after the resume — F5 can never refill the budget.
    expect(replayed.draft.rerolls).toBe(rerollBudget(false, false).total - 1)
    expect(replayed.draft.rerollsTotal).toBe(manual.rerollsTotal)
  })

  it('validates ops shape and prefix relations for the server ledger', () => {
    expect(sanitizeDraftTraceOps([['r'], ['p', 2, 3]])).toEqual([['r'], ['p', 2, 3]])
    expect(sanitizeDraftTraceOps([['x']])).toBeNull()
    expect(sanitizeDraftTraceOps([['p', -1, 0]])).toBeNull()
    expect(sanitizeDraftTraceOps([['p', 1.5, 0]])).toBeNull()
    expect(sanitizeDraftTraceOps(Array.from({ length: 81 }, () => ['r']))).toBeNull()
    expect(sanitizeDraftTraceOps('nope')).toBeNull()
    expect(isDraftTraceOpsPrefix(traceOps(), traceOps(['r']))).toBe(true)
    expect(isDraftTraceOpsPrefix(traceOps(['r']), traceOps(['r'], ['p', 0, 1]))).toBe(true)
    expect(isDraftTraceOpsPrefix(traceOps(['p', 0, 1]), traceOps(['p', 0, 2], ['r']))).toBe(false)
    expect(isDraftTraceOpsPrefix(traceOps(['r'], ['r']), traceOps(['r']))).toBe(false)
  })
})

// "Drag to swap" in a room's draft: every move of a signed player is the op ['s', fromSlot, toSlot]
// of the seat's trace, and the server replays it with the rule the screen offers it by
// (src/engine/draftSwap.ts).
describe('moves of a signed player in a room draft trace', () => {
  const formation = FORMATIONS.find((item) => item.id === player.formation_id)!
  const freshDraft = () => {
    const budget = rerollBudget(false, false)
    return startDraft(
      getPool('brasileirao', false, ENGINE_VERSION),
      formation,
      mulberry32(deriveMultiplayerDraftSeed(room.seed, player.slot_number)),
      budget.total,
      false,
      potPicksFor(room.mode),
      budget.adGated,
    )
  }
  const xiOf = (run: DraftSwapRun) => xiFromDraft(run.draft).map(({ pos, name, overall }) => ({ pos, name, overall }))
  // A draft with both kinds of move: two signed players changing places, and a signed player
  // stepping into an open slot (which changes the positions the next draws must fit).
  const movedRun = (): DraftSwapRun => {
    for (let seed = 1; seed <= 40; seed++) {
      const run = playDraftWithSwaps(freshDraft(), { seed, rerolls: 1 })
      if (run.exchanges > 0 && run.intoOpenSlot > 0) return run
    }
    throw new Error('no seed in 1..40 gives a draft with both kinds of move')
  }

  it('replays a draft with moves to the XI the player built, in the entry and in the generated bundle', async () => {
    const run = movedRun()
    const movedXI = xiOf(run)
    expect(run.ops.filter((op) => op[0] === 's').length).toBe(run.exchanges + run.intoOpenSlot)
    expect(verifyMultiplayerDraftTrace(room, player, run.ops, movedXI, false, replayPools))
      .toEqual({ status: 'match', xi: movedXI })
    // The stored ledger of the seat is a prefix with moves in it.
    const firstMove = run.ops.findIndex((op) => op[0] === 's')
    expect(verifyMultiplayerDraftTrace(room, player, run.ops, movedXI, false, replayPools, run.ops.slice(0, firstMove + 1)))
      .toEqual({ status: 'match', xi: movedXI })

    // The file the edge functions import, as committed.
    const bundlePath = '../supabase/functions/_shared/engineBundle.mjs'
    const bundle = await import(bundlePath)
    expect(bundle.verifyMultiplayerDraftTrace(room, player, run.ops, movedXI, false, replayPools))
      .toEqual({ status: 'match', xi: movedXI })
    expect(bundle.sanitizeDraftTraceOps(run.ops)).toEqual(run.ops)
  })

  it('needs every move: the same signings without the last exchange give another XI', () => {
    // An exchange changes no later draw, so the trace without it still replays, to an XI with the
    // two players in each other's slots.
    const run = playDraftWithSwaps(freshDraft(), { seed: 3, movesPerSigning: 0 })
    const exchange = offeredMoves(run.draft)[0]
    expect(exchange).toBeDefined()
    const [from, to] = exchange
    const before = xiOf(run)
    const after = before.map((entry, index) => (
      index === from ? { ...before[to], pos: entry.pos } : index === to ? { ...before[from], pos: entry.pos } : entry
    ))
    expect(verifyMultiplayerDraftTrace(room, player, [...run.ops, ['s', from, to]], after, false, replayPools))
      .toEqual({ status: 'match', xi: after })
    expect(verifyMultiplayerDraftTrace(room, player, run.ops, after, false, replayPools))
      .toEqual({ status: 'mismatch', reason: `xi:${Math.min(from, to)}` })
    // A ledger that saw the move refuses a resubmission without it.
    expect(verifyMultiplayerDraftTrace(room, player, run.ops, before, false, replayPools, [...run.ops, ['s', from, to]]))
      .toEqual({ status: 'mismatch', reason: 'ops-prefix' })
  })

  it('still accepts the trace of a build from before the op: signings and re-rolls only', () => {
    const run = playDraftWithSwaps(freshDraft(), { seed: 1, rerolls: 2, movesPerSigning: 0 })
    expect(run.ops.some((op) => op[0] === 's')).toBe(false)
    expect(verifyMultiplayerDraftTrace(room, player, run.ops, xiOf(run), false, replayPools))
      .toEqual({ status: 'match', xi: xiOf(run) })
  })

  it('refuses a move the screen never offers, as it refuses an illegal signing', () => {
    // Three signings in, with open slots left.
    const start = freshDraft()
    const opening = playDraftWithSwaps(start, { seed: 1, movesPerSigning: 0 }).ops.slice(0, 3)
    const replayed = replayDraftTraceOps(start, opening, 'multiplayer')
    if (!replayed.ok) throw new Error(replayed.reason)
    const draft = replayed.draft
    const signedSlot = draft.picks.findIndex((pick) => pick !== null)
    const openSlot = draft.picks.findIndex((pick) => pick === null)
    const refusedSlot = formation.slots.findIndex((_, index) => index !== signedSlot && !draftSwapTargets(draft, signedSlot).includes(index))
    expect(signedSlot).toBeGreaterThanOrEqual(0)
    expect(openSlot).toBeGreaterThanOrEqual(0)
    expect(refusedSlot).toBeGreaterThanOrEqual(0)

    const illegal: MultiplayerDraftTraceOp[] = [
      ['s', openSlot, signedSlot], // nobody signed for the slot
      ['s', signedSlot, refusedSlot], // a slot outside draftSwapTargets
      ['s', signedSlot, signedSlot], // the same slot
      ['s', signedSlot, formation.slots.length], // past the formation
      ['s', formation.slots.length + 5, signedSlot],
    ]
    for (const move of illegal) {
      expect(replayDraftTraceOps(draft, [move], 'multiplayer')).toEqual({ ok: false, reason: 'multiplayer:illegal-swap' })
      expect(verifyMultiplayerDraftTrace(room, player, [...opening, move, ...ops], xi, false, replayPools))
        .toEqual({ status: 'mismatch', reason: 'multiplayer:illegal-swap' })
    }
    // The first op of a trace: nobody is signed yet.
    expect(verifyMultiplayerDraftTrace(room, player, [['s', 0, 1], ...ops], xi, false, replayPools))
      .toEqual({ status: 'mismatch', reason: 'multiplayer:illegal-swap' })
  })

  it('resumes a draft with moves in its stored ops at the exact state (F5 resume)', () => {
    const run = movedRun()
    const lastMove = run.ops.map((op) => op[0]).lastIndexOf('s')
    const stored = run.ops.slice(0, lastMove + 1)
    const resumed = replayDraftTraceOps(freshDraft(), stored, 'resume')
    expect(resumed.ok).toBe(true)
    if (!resumed.ok) return
    // Playing the rest from the resumed state ends in the same XI.
    const rest = replayDraftTraceOps(resumed.draft, run.ops.slice(lastMove + 1), 'resume')
    expect(rest.ok).toBe(true)
    if (!rest.ok) return
    expect(rest.draft.picks.map((pick) => pick?.name ?? null)).toEqual(run.draft.picks.map((pick) => pick?.name ?? null))
    expect(rest.draft.current.id).toBe(run.draft.current.id)
    expect(rest.draft.rerolls).toBe(run.draft.rerolls)
  })

  it('validates the shape of a move, and caps the trace at the same 80 ops', () => {
    expect(sanitizeDraftTraceOps([['p', 0, 1], ['s', 1, 4], ['r'], ['s', 10, 0]])).toEqual([['p', 0, 1], ['s', 1, 4], ['r'], ['s', 10, 0]])
    for (const malformed of [['s'], ['s', 0], ['s', 0, 1, 2], ['s', -1, 0], ['s', 0, -1], ['s', 0, 1.5], ['s', '0', 1], ['s', null, 1], ['S', 0, 1]]) {
      expect(sanitizeDraftTraceOps([malformed])).toBeNull()
      expect(sanitizeDraftTraceOps([['p', 0, 1], malformed])).toBeNull()
    }
    const moves = (count: number) => Array.from({ length: count }, (_, index) => ['s', index % 2, (index + 1) % 2])
    expect(sanitizeDraftTraceOps(moves(DRAFT_TRACE_OPS_MAX))).toHaveLength(DRAFT_TRACE_OPS_MAX)
    expect(sanitizeDraftTraceOps(moves(DRAFT_TRACE_OPS_MAX + 1))).toBeNull()
    expect(sanitizeDraftTraceOps([...moves(DRAFT_TRACE_OPS_MAX), ['p', 0, 0]])).toBeNull()

    const trace = (...items: MultiplayerDraftTraceOp[]): MultiplayerDraftTraceOp[] => items
    expect(isDraftTraceOpsPrefix(trace(['s', 1, 4]), trace(['s', 1, 4], ['p', 0, 1]))).toBe(true)
    expect(isDraftTraceOpsPrefix(trace(['s', 1, 4]), trace(['s', 4, 1], ['p', 0, 1]))).toBe(false)
    expect(isDraftTraceOpsPrefix(trace(['s', 1, 4]), trace(['p', 1, 4]))).toBe(false)
  })

  it('leaves room in the trace for every signing and re-roll: the screen refuses the move first', () => {
    // 11 signings and the 4 re-rolls of a member, the most a draft spends.
    const others = 11 + rerollBudget(false, true).total
    expect(others + DRAFT_TRACE_SWAPS_MAX).toBeLessThanOrEqual(DRAFT_TRACE_OPS_MAX)
    const full: MultiplayerDraftTraceOp[] = [
      ...Array.from({ length: rerollBudget(false, true).total }, (): MultiplayerDraftTraceOp => ['r']),
      ...Array.from({ length: 11 }, (_, index): MultiplayerDraftTraceOp => ['p', 0, index]),
      ...Array.from({ length: DRAFT_TRACE_SWAPS_MAX }, (): MultiplayerDraftTraceOp => ['s', 2, 3]),
    ]
    expect(sanitizeDraftTraceOps(full)).toEqual(full)

    expect(draftTraceSwapsLeft(null)).toBe(DRAFT_TRACE_SWAPS_MAX)
    expect(draftTraceSwapsLeft([])).toBe(DRAFT_TRACE_SWAPS_MAX)
    expect(draftTraceSwapsLeft([['r'], ['p', 0, 0], ['s', 0, 1], ['s', 1, 0]])).toBe(DRAFT_TRACE_SWAPS_MAX - 2)
    expect(draftTraceSwapsLeft(full)).toBe(0)
    expect(draftTraceSwapsLeft([...full, ['s', 2, 3]])).toBe(0)
  })
})
