// The rules of "drag to swap": which slot takes which player in the XI draft (src/engine/draftSwap.ts,
// in the engine bundle because a server replays the moves) and in a manager's line-up (src/pitchSwap.ts). A move never spends a pick, a re-roll or a substitution, and a slot that
// does not take the player refuses him.
import { describe, expect, it } from 'vitest'
import type { Player, Pos, Squad } from '../src/data/types'
import { eligibleSlotsFor, isDraftDone, pickPlayer, startDraft, type DraftState, type PickedPlayer } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { draftPickPositions, draftSwapTable, draftSwapTargets, lineupSwapTargets, swapDraftSlots, swapLineupSlots } from '../src/pitchSwap'
import * as engineDraftSwap from '../src/engine/draftSwap'
import { F433, POOLS } from './harness'

const player = (name: string, pos: Pos[], overall = 80): Player => ({ name, pos, overall, facts: { role: 'titular' } })

const squad = (id: string, players: Player[]): Squad => ({
  id, club: id, year: 2000, title: id, titleType: 'brasileirao', colors: { primary: '#000', secondary: '#fff' }, players,
} as unknown as Squad)

const signed = (from: Squad, name: string): PickedPlayer => ({
  name, overall: 80, squadId: from.id, club: from.club, year: from.year, title: from.title, colors: from.colors,
})

// 4-3-3: 0 GOL · 1 LD · 2 ZAG 1 · 3 ZAG 2 · 4 LE · 5 VOL · 6 MEI 1 · 7 MEI 2 · 8 PD · 9 CA · 10 PE
const past = squad('past', [
  player('Lateral Ambidestro', ['LD', 'LE']),
  player('Outro Ambidestro', ['LE', 'LD']),
  player('Zagueiro Um', ['ZAG']),
  player('Zagueiro Dois', ['ZAG']),
  player('Volante Meia', ['VOL', 'MEI']),
  player('Meia Puro', ['MEI']),
  player('Goleiro', ['GOL']),
])

function draftWith(picks: Record<number, string>, current: Squad = squad('table', [player('Ponta', ['PD', 'PE']), player('Centroavante', ['CA'])])): DraftState {
  const slots: (PickedPlayer | null)[] = F433.slots.map(() => null)
  for (const [slot, name] of Object.entries(picks)) slots[Number(slot)] = signed(past, name)
  return {
    formation: F433, pots: [[past, current]], potPos: [1], potSchedule: F433.slots.map(() => 0), pot: 0, stars: false,
    current, rerolls: 1, rerollsTotal: 1, adGated: 0, picks: slots, skipped: [],
  }
}

describe('draft: where a signed player may move', () => {
  it('is one rule: the screen reads the functions the server replays a trace with', () => {
    // src/pitchSwap.ts re-exports the engine's functions. A copy on either side would let the
    // screen offer a move the replay refuses, and a refused move refuses the whole run.
    expect(draftSwapTargets).toBe(engineDraftSwap.draftSwapTargets)
    expect(draftSwapTable).toBe(engineDraftSwap.draftSwapTable)
    expect(swapDraftSlots).toBe(engineDraftSwap.swapDraftSlots)
    expect(draftPickPositions).toBe(engineDraftSwap.draftPickPositions)
  })

  it('reads the positions of a signed player from the squad he came from', () => {
    const draft = draftWith({ 1: 'Lateral Ambidestro' })
    expect(draftPickPositions(draft, draft.picks[1]!)).toEqual(['LD', 'LE'])
    expect(draftPickPositions(draft, { ...draft.picks[1]!, squadId: 'not-in-the-decks' })).toBeNull()
  })

  it('swaps two players only when each one can hold the slot of the other', () => {
    const draft = draftWith({ 1: 'Lateral Ambidestro', 4: 'Outro Ambidestro', 2: 'Zagueiro Um', 3: 'Zagueiro Dois', 5: 'Volante Meia', 6: 'Meia Puro' })
    expect(draftSwapTargets(draft, 1)).toEqual([4])
    expect(draftSwapTargets(draft, 2)).toEqual([3])
    // The holding midfielder could play MEI 1, but the pure MEI there cannot come back to VOL.
    expect(draftSwapTargets(draft, 5)).toEqual([7])
    expect(draftSwapTargets(draft, 6)).toEqual([7])

    const swapped = swapDraftSlots(draft, 1, 4)
    expect(swapped.picks[1]?.name).toBe('Outro Ambidestro')
    expect(swapped.picks[4]?.name).toBe('Lateral Ambidestro')
    expect(swapped.picks.filter(Boolean)).toHaveLength(6)
    expect(swapped.rerolls).toBe(draft.rerolls)
    expect(swapped.current).toBe(draft.current)
    expect(draft.picks[1]?.name).toBe('Lateral Ambidestro') // the state it came from is untouched
  })

  it('refuses a slot the player cannot hold, and an open slot has nothing to move', () => {
    const draft = draftWith({ 0: 'Goleiro', 2: 'Zagueiro Um', 5: 'Volante Meia' })
    expect(draftSwapTargets(draft, 0)).toEqual([])
    expect(draftSwapTargets(draft, 9)).toEqual([])
    expect(swapDraftSlots(draft, 0, 2)).toBe(draft)
    expect(swapDraftSlots(draft, 2, 9)).toBe(draft)
    expect(swapDraftSlots(draft, 2, 2)).toBe(draft)
  })

  it('moves a player into an open slot he can hold', () => {
    const draft = draftWith({ 1: 'Lateral Ambidestro', 5: 'Volante Meia' })
    expect(draftSwapTargets(draft, 1)).toEqual([4])
    expect(draftSwapTargets(draft, 5)).toEqual([6, 7])
    const moved = swapDraftSlots(draft, 5, 7)
    expect(moved.picks[5]).toBeNull()
    expect(moved.picks[7]?.name).toBe('Volante Meia')
  })

  it('keeps a player where he is when the move would leave the squad on the table with no one to sign', () => {
    // Only PD is open: the squad on the table has a right winger and nothing else that fits.
    const table = squad('table', [player('Ponta Direita', ['PD']), player('Reserva', ['PE'])])
    const filled = { 0: 'Goleiro', 1: 'Lateral Ambidestro', 2: 'Zagueiro Um', 3: 'Zagueiro Dois', 4: 'Outro Ambidestro', 5: 'Volante Meia', 6: 'Meia Puro' }
    const wingers = squad('wingers', [player('Ponta Solto', ['PD', 'PE']), player('Nove', ['CA']), player('Meia Dois', ['MEI'])])
    const draft = draftWith(filled, table)
    draft.pots = [[past, table, wingers]]
    draft.picks[7] = signed(wingers, 'Meia Dois')
    draft.picks[9] = signed(wingers, 'Nove')
    draft.picks[10] = signed(wingers, 'Ponta Solto')
    // PE → PD would open PE: "Reserva" fits it, so the move is legal.
    expect(draftSwapTargets(draft, 10)).toEqual([8])
    // Without that reserve the table would have no one for PE: the move is refused.
    const bare = { ...draft, current: squad('table', [player('Ponta Direita', ['PD'])]) }
    bare.pots = [[past, bare.current, wingers]]
    expect(draftSwapTargets(bare, 10)).toEqual([])
    expect(swapDraftSlots(bare, 10, 8)).toBe(bare)
  })

  it('moves nothing while the Daily Duel waits for its choice', () => {
    const draft = draftWith({ 1: 'Lateral Ambidestro', 4: 'Outro Ambidestro' })
    const duel = { dayIndex: 1, A: draft.picks[1]!, B: draft.picks[4]!, restoreRerolls: 1 }
    expect(draftSwapTargets({ ...draft, dailyDuel: duel }, 1)).toEqual([])
    expect(draftSwapTargets({ ...draft, dailyDuel: { ...duel, selected: 'A' } }, 1)).toEqual([4])
    expect(draftSwapTable({ ...draft, dailyDuel: duel })).toEqual(F433.slots.map(() => []))
  })

  it('gives the screen one table with the targets of every slot', () => {
    const draft = draftWith({ 1: 'Lateral Ambidestro', 4: 'Outro Ambidestro', 2: 'Zagueiro Um', 3: 'Zagueiro Dois', 5: 'Volante Meia', 6: 'Meia Puro' })
    expect(draftSwapTable(draft)).toEqual([[], [4], [3], [2], [1], [7], [7], [], [], [], []])
  })

  it('keeps a real draft playable after every legal move: each target is a slot the pick rule allows', () => {
    const pool = POOLS.brasileirao()
    for (const seed of [3, 17, 41]) {
      let draft = startDraft(pool, F433, mulberry32(seed), 0)
      let guard = 0
      while (!isDraftDone(draft) && guard++ < 60) {
        const fits = draft.current.players.map((candidate) => ({ candidate, slots: eligibleSlotsFor(candidate, draft) })).filter((x) => x.slots.length > 0)
        expect(fits.length).toBeGreaterThan(0)
        draft = pickPlayer(draft, fits[0].candidate, fits[0].slots[0])
        // The table the screen reads is the per-slot answer, slot by slot.
        expect(draftSwapTable(draft)).toEqual(draft.picks.map((_, from) => draftSwapTargets(draft, from)))
        for (let from = 0; from < draft.picks.length; from += 1) {
          const moving = draft.picks[from]
          for (const to of draftSwapTargets(draft, from)) {
            expect(draftPickPositions(draft, moving!)).toContain(F433.slots[to].pos)
            const next = swapDraftSlots(draft, from, to)
            expect(next.picks.filter(Boolean)).toHaveLength(draft.picks.filter(Boolean).length)
            expect(next.picks[to]).toBe(moving)
            if (!isDraftDone(next)) {
              expect(next.current.players.some((candidate) => eligibleSlotsFor(candidate, next).length > 0)).toBe(true)
            }
          }
        }
      }
      expect(isDraftDone(draft)).toBe(true)
    }
  })
})

describe('manager line-up: players already on the pitch change places', () => {
  const formation = FORMATIONS[0]
  const lineup = formation.slots.map((_, index) => index + 20) as (number | null)[]

  it('takes any other slot, out of position included, and exchanges the two', () => {
    expect(lineupSwapTargets(lineup, 0)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const next = swapLineupSlots(lineup, 0, 9)
    expect(next[0]).toBe(29)
    expect(next[9]).toBe(20)
    expect(next.filter((value) => value !== null)).toHaveLength(11)
    expect(lineup[0]).toBe(20)
  })

  it('moves a player into a hole and leaves the hole where he was', () => {
    const short = [...lineup]
    short[4] = null
    expect(lineupSwapTargets(short, 4)).toEqual([])
    const next = swapLineupSlots(short, 2, 4)
    expect(next[4]).toBe(22)
    expect(next[2]).toBeNull()
  })

  it('leaves a locked slot out of every move', () => {
    expect(lineupSwapTargets(lineup, 3, [3])).toEqual([])
    expect(lineupSwapTargets(lineup, 0, [3])).not.toContain(3)
    expect(swapLineupSlots(lineup, 0, 3, [3])).toBe(lineup)
    expect(swapLineupSlots(lineup, 3, 0, [3])).toBe(lineup)
  })
})
