// @vitest-environment jsdom
//
// The "Próximo jogo" card shows win/draw/loss odds as whole percentages. The three numbers on
// screen must add up to exactly 100, and a positive chance is never printed as 0%.
import './dom-setup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'

type Odds = { w: number; d: number; l: number }

// null → the real engine odds; otherwise the card is fed these raw probabilities.
const oddsHarness = vi.hoisted(() => ({ forced: null as Odds | null }))

vi.mock('../src/engine/sim', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/sim')>()
  return {
    ...actual,
    matchOdds: (...args: Parameters<typeof actual.matchOdds>) => oddsHarness.forced ?? actual.matchOdds(...args),
  }
})

import { Season } from '../src/screens/Season'
import { splitPots, type PickedPlayer } from '../src/engine/draft'
import { createSeason } from '../src/engine/season'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { mulberry32, shuffle } from '../src/engine/rng'
import { MODE_CONFIG } from '../src/engine/sim'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const SEED = 731
const noop = () => {}

// A Premier League run that has not kicked off yet, so the next-match card is on screen.
function renderFreshSeason() {
  const pool = POOLS.english()
  const rng = mulberry32(SEED)
  const xi = draftXI(pool, rng)
  const need = MODE_CONFIG.roundRobin.teams - 1
  const opponents = fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
  const season = createSeason('roundRobin', 'english', buildUser(xi), xi, opponents, rng)
  const config: GameConfig = {
    league: 'english',
    mode: 'roundRobin',
    formationId: '4-3-3',
    style: 'balanced',
    teamName: 'TEST XI',
    encyclopedia: false,
    manager: false,
    stars: false,
    seed: SEED,
  }
  return render(createElement(Season, {
    season,
    config,
    picks: [] as PickedPlayer[],
    teamName: config.teamName,
    encyclopedia: false,
    rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
  }))
}

// Reads the three percentages printed in the next-match card.
function shownOdds(container: HTMLElement): Odds {
  const card = [...container.querySelectorAll<HTMLElement>('.match-card')]
    .find((el) => el.querySelector('.round-label')?.textContent?.includes('Próximo jogo'))
  if (!card) throw new Error('no "Próximo jogo" card on screen')
  const pct = (cls: string) => {
    const text = card.querySelector(`.record-strip .${cls}`)?.textContent ?? ''
    const m = text.match(/^\S+ (\d+)%$/)
    if (!m) throw new Error(`unexpected ${cls} odds text: "${text}"`)
    return Number(m[1])
  }
  return { w: pct('win'), d: pct('draw'), l: pct('loss') }
}

const total = (o: Odds) => o.w + o.d + o.l

describe('next-match odds card', () => {
  afterEach(() => {
    oddsHarness.forced = null
    cleanup()
  })

  it('shows real engine odds as three whole percentages adding up to 100', () => {
    setLang('pt')
    const shown = shownOdds(renderFreshSeason().container)
    expect(total(shown)).toBe(100)
  })

  it('fixes the odds that used to add up to more than 100', () => {
    setLang('pt')
    oddsHarness.forced = { w: 0.5254, d: 0.1916, l: 0.283 } // was "53% · 19% · 28.3%"
    const shown = shownOdds(renderFreshSeason().container)
    expect(shown).toEqual({ w: 53, d: 19, l: 28 })
    expect(total(shown)).toBe(100)
  })

  it('never prints a positive chance as 0% and still adds up to 100', () => {
    setLang('pt')
    oddsHarness.forced = { w: 0.005, d: 0.005, l: 0.99 }
    const shown = shownOdds(renderFreshSeason().container)
    expect(shown).toEqual({ w: 1, d: 1, l: 98 })
    expect(total(shown)).toBe(100)
  })
})
