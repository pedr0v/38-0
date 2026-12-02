// @vitest-environment jsdom
//
// Mobile rework, phase 5: a title in the haptic map (src/haptics.ts). A campaign that ends as
// champion is felt once, heavy, when its final paper shows after the last match: not when a
// finished campaign is opened again, not when its paper is opened a second time, not for a campaign
// without the title, and never with the shell off.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({ impact: vi.fn<(style?: unknown) => Promise<void>>(async () => {}) }))

vi.mock('../src/nativeFeedback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeFeedback')>()),
  nativeImpact: harness.impact,
}))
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

import { AppShellProvider } from '../src/appShell'
import type { Squad } from '../src/data/types'
import { splitPots, type PickedPlayer } from '../src/engine/draft'
import { mulberry32, shuffle } from '../src/engine/rng'
import { createSeason, playLeagueRound, type SeasonState } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const noop = () => {}
const config: GameConfig = {
  league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
  encyclopedia: false, manager: false, stars: false, seed: 77,
}

function opponentsFor(pool: Squad[], rng: () => number) {
  const need = MODE_CONFIG.roundRobin.teams - 1
  return fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
}

/** A Premier League campaign one round from its end, and the same campaign after that round. */
function lastRound(seed: number) {
  const pool = POOLS.english()
  const rng = mulberry32(seed)
  const xi = draftXI(pool, rng)
  const before = createSeason('roundRobin', 'english', buildUser(xi), xi, opponentsFor(pool, rng), rng)
  while (before.round < before.fixtures.length - 1) playLeagueRound(before, rng)
  const after = structuredClone(before)
  playLeagueRound(after, rng)
  return { before, after, rng }
}

/** The first seed whose campaign ends with (or without) the title. */
function campaign(champion: boolean) {
  for (let seed = 1; seed < 200; seed++) {
    const built = lastRound(seed)
    if ((built.after.phase === 'champion') === champion) return built
  }
  throw new Error(`no campaign that ends ${champion ? 'as champion' : 'without the title'}`)
}

function mount(season: SeasonState, rng: () => number, shell: boolean) {
  const tree = (current: SeasonState) => createElement(AppShellProvider, { value: shell }, createElement(Season, {
    season: current,
    config,
    picks: [] as PickedPlayer[],
    teamName: 'TEST XI',
    encyclopedia: false,
    rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
  }))
  const view = render(tree(season))
  return { end: (next: SeasonState) => view.rerender(tree(next)) }
}

const heavy = () => harness.impact.mock.calls.filter((call) => call[0] === 'HEAVY').length

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  harness.impact.mockClear()
})
afterEach(() => cleanup())

describe('a title in the haptic map', () => {
  it('is heavy, once, when the final paper of a campaign won shows; its paper opened again taps nothing', () => {
    const { before, after, rng } = campaign(true)
    const view = mount(before, rng, true)
    expect(harness.impact).not.toHaveBeenCalled()
    act(() => view.end(after))
    expect(document.querySelector('.final-paper')).not.toBeNull()
    expect(harness.impact.mock.calls).toEqual([['HEAVY']])

    // The paper closed and opened again, and the screen drawn again: no second title.
    fireEvent.click(document.querySelector<HTMLElement>('.close-paper')!)
    act(() => view.end(after))
    expect(document.querySelector('.final-paper')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Reabrir edição extra/ }))
    expect(document.querySelector('.final-paper')).not.toBeNull()
    expect(heavy()).toBe(1)
  })

  it('taps nothing when a finished campaign is opened again', () => {
    const { after, rng } = campaign(true)
    mount(after, rng, true)
    expect(document.querySelector('.final-paper')).not.toBeNull()
    expect(harness.impact).not.toHaveBeenCalled()
  })

  it('taps nothing for a campaign that ends without the title', () => {
    const { before, after, rng } = campaign(false)
    const view = mount(before, rng, true)
    act(() => view.end(after))
    expect(document.querySelector('.final-paper')).not.toBeNull()
    expect(harness.impact).not.toHaveBeenCalled()
  })

  it('taps nothing with the shell off', () => {
    const { before, after, rng } = campaign(true)
    const view = mount(before, rng, false)
    act(() => view.end(after))
    expect(document.querySelector('.final-paper')).not.toBeNull()
    expect(harness.impact).not.toHaveBeenCalled()
  })
})
