// @vitest-environment jsdom
//
// "Drag to swap" in the World Cup call-up of a long season (the draft in a dialog of
// src/screens/Season.tsx). In a Daily run the call-up has its own trace (`w`), which the server
// replays: each move of a signed player is written there as ['s', fromSlot, toSlot], up to the
// count the trace has room for; the one too many is refused with a notice. In a solo season
// nothing is written and nothing is capped.
import './dom-setup'
import { fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  toggleSound: () => false,
  playCardWhistle: vi.fn(),
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playInjuryMurmur: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  playSiren: vi.fn(),
}))

import type { Player, Pos, Squad } from '../src/data/types'
import { appendDailyTracePick, appendDailyTraceSwap, createDailyChallengeTrace, type DailyChallengeTrace } from '../src/dailyLeaderboard'
import { DRAFT_TRACE_SWAPS_MAX } from '../src/draftTraceSwaps'
import { splitPots, type DraftState, type PickedPlayer } from '../src/engine/draft'
import { mulberry32, shuffle } from '../src/engine/rng'
import { createSeason } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { buildUser, F433, fieldFor, POOLS } from './harness'

const noop = () => {}
const player = (name: string, pos: Pos[]): Player => ({ name, pos, overall: 80, facts: { role: 'titular' } })
const squad = (id: string, players: Player[]): Squad => ({
  id, club: id, year: 2000, shortName: id, titleType: 'guest',
  title: { pt: id, en: id, es: id }, curiosity: { pt: id, en: id, es: id },
  colors: { primary: '#000000', secondary: '#ffffff' }, players,
})
const past = squad('past', [
  player('Keeper', ['GOL']), player('Stopper One', ['ZAG']), player('Stopper Two', ['ZAG']), player('Holder', ['VOL', 'MEI']),
])
const table = squad('table', [player('Spare Winger', ['PD', 'PE']), player('Spare Striker', ['CA']), player('Spare Mid', ['MEI'])])
const signed = (name: string): PickedPlayer => ({
  name, overall: 80, squadId: past.id, club: past.club, year: past.year, title: past.title, colors: past.colors,
})

// The call-up with four signings. 4-3-3: 0 GOL · 2 ZAG 1 · 3 ZAG 2 · 5 VOL · 6 MEI 1 · 7 MEI 2
function callUp(): DraftState {
  const picks: (PickedPlayer | null)[] = F433.slots.map(() => null)
  picks[0] = signed('Keeper')
  picks[2] = signed('Stopper One')
  picks[3] = signed('Stopper Two')
  picks[5] = signed('Holder')
  return {
    formation: F433, pots: [[past, table]], potPos: [1], potSchedule: F433.slots.map(() => 0), pot: 0, stars: false,
    current: table, rerolls: 2, rerollsTotal: 3, adGated: 0, picks, skipped: [],
  }
}

// The trace of the Daily run at the call-up: the first draft done, the call-up's four signings.
function traceAtCallUp(): DailyChallengeTrace {
  let trace = createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1 })
  for (let slot = 0; slot < 11; slot++) trace = appendDailyTracePick(trace, 0, slot)
  for (const slot of [0, 2, 3, 5]) trace = appendDailyTracePick(trace, 0, slot, 'worldCup')
  return trace
}

function mount(over: { daily?: number; trace?: DailyChallengeTrace | null }) {
  const pool = POOLS.english()
  const rng = mulberry32(21)
  const xi = xiEntries(pool[0], F433)
  const need = MODE_CONFIG.roundRobin.teams - 1
  const opponents = fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((source) => ({ team: squadToTeam(source), xi: xiEntries(source) }))
  const config: GameConfig = {
    league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
    encyclopedia: false, manager: false, stars: false, seed: 77,
    ...(over.daily ? { daily: over.daily, dailyAttempt: 1 } : {}),
  }
  const onDailyTraceChange = vi.fn()
  render(
    <Season
      season={createSeason('roundRobin', 'english', buildUser(xi), xi, opponents, rng)}
      config={config}
      picks={[]}
      teamName="TEST XI"
      encyclopedia={false}
      initialWorldCupDraft={callUp()}
      rng={rng}
      dailyTrace={over.trace ?? null}
      onDailyTraceChange={onDailyTraceChange}
      onChange={noop}
      onHome={noop}
      onRematch={noop}
    />,
  )
  return { onDailyTraceChange }
}

const row = (slot: number) => document.querySelectorAll<HTMLElement>('.callup-box .lineup-panel .slot-row')[slot]

beforeEach(() => {
  localStorage.clear()
  setLang('en')
})

describe('World Cup call-up: moves of a signed player', () => {
  it('writes each move of a Daily run to the trace of the call-up, in the order it was made', () => {
    const trace = traceAtCallUp()
    const { onDailyTraceChange } = mount({ daily: 5, trace })

    expect(row(2).getAttribute('role')).toBe('button')
    // The keeper has nowhere to go.
    expect(row(0).getAttribute('role')).toBeNull()
    fireEvent.click(row(2))
    expect(row(3).className).toContain('is-swap-target')
    fireEvent.click(row(3))

    expect(row(2).textContent).toContain('Stopper Two')
    expect(row(3).textContent).toContain('Stopper One')
    expect(onDailyTraceChange).toHaveBeenCalledOnce()
    const next: DailyChallengeTrace = onDailyTraceChange.mock.calls[0][0]
    expect(next.w).toEqual([...(trace.w as unknown[]), ['s', 2, 3]])
    // The first draft of the run is closed: its ops do not change.
    expect(next.d).toEqual(trace.d)
    // The count of the call-up is the same four signings.
    expect(document.querySelector('.callup-box .mini-header')?.textContent).toContain('4/11')
  })

  it('moves players in a solo season too, where no trace is written', () => {
    const { onDailyTraceChange } = mount({})
    fireEvent.click(row(5))
    fireEvent.click(row(7))
    expect(row(7).textContent).toContain('Holder')
    expect(row(5).textContent).not.toContain('Holder')
    expect(onDailyTraceChange).not.toHaveBeenCalled()
  })

  it('refuses the move the trace of the call-up has no room for, and says why under the line-up', () => {
    let full = traceAtCallUp()
    for (let i = 0; i < DRAFT_TRACE_SWAPS_MAX; i++) full = appendDailyTraceSwap(full, i % 2 ? 3 : 2, i % 2 ? 2 : 3, 'worldCup')
    const { onDailyTraceChange } = mount({ daily: 5, trace: full })
    const hint = () => document.querySelector('.callup-box .lineup-swap-hint')

    // The rows answer as they always did: no slot goes dead without a word.
    expect(document.querySelectorAll('.callup-box .lineup-panel .slot-row')).toHaveLength(11)
    expect(row(2).getAttribute('role')).toBe('button')
    expect(hint()?.textContent).toBe('Hold and drag a player to change his position.')
    fireEvent.click(row(2))
    expect(row(3).className).toContain('is-swap-target')
    fireEvent.click(row(3))

    expect(row(2).textContent).toContain('Stopper One')
    expect(row(3).textContent).toContain('Stopper Two')
    // Nothing goes to the trace: the server replays only moves the screen made.
    expect(onDailyTraceChange).not.toHaveBeenCalled()
    expect(hint()?.textContent).toBe('Position swap limit reached.')
    expect(hint()?.className).toBe('lineup-swap-hint is-notice')
    expect(document.querySelector('.callup-box .mini-header')?.textContent).toContain('4/11')
  })

  it('counts the moves of the call-up only: a first draft full of moves leaves it on', () => {
    let trace = traceAtCallUp()
    for (let i = 0; i < DRAFT_TRACE_SWAPS_MAX; i++) trace = appendDailyTraceSwap(trace, 2, 3)
    mount({ daily: 5, trace })
    expect(row(2).getAttribute('role')).toBe('button')
  })
})
