// @vitest-environment jsdom
//
// The Season screen of a regular phase + knockout format (src/engine/leagues.ts): a zoned league
// phase shows one table per zone with the user's zone first, each marking its qualification places,
// and a single-leg knockout is announced and scored as one game at the seed's ground.
import './dom-setup'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { Season } from '../src/screens/Season'
import { splitPots, type PickedPlayer } from '../src/engine/draft'
import { ARGENTINA_FORMAT, LIGA_MX_FORMAT, MLS_FORMAT, type RegularPhaseFormat } from '../src/engine/leagues'
import {
  commitUserLeagueMatch, commitUserPlayoffMatch, createSeason, playLeagueRoundPartial, playPlayoffLegPartial,
  type GoalEvent, type SeasonState,
} from '../src/engine/season'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { mulberry32, shuffle, type Rng } from '../src/engine/rng'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const SEED = 412
const noop = () => {}
const userGoals = (count: number): GoalEvent[] => Array.from({ length: count }, (_, i) => ({ minute: 10 + i, team: 'user' as const, scorer: 'X' }))

// A Mata-Mata season of the Brasileirão pool: the 2002 format, or the given one.
function startSeason(format?: RegularPhaseFormat): { season: SeasonState; rng: Rng } {
  const pool = POOLS.brasileirao()
  const rng = mulberry32(SEED)
  const xi = draftXI(pool, rng)
  const need = (format?.teams ?? 26) - 1
  const opponents = fieldFor('knockout2002', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
  return { season: createSeason('knockout2002', 'brasileirao', buildUser(xi), xi, opponents, rng, format && { regularPhase: format }), rng }
}

function renderSeason(season: SeasonState, rng: Rng) {
  const config: GameConfig = {
    league: 'brasileirao', mode: 'knockout2002', formationId: '4-3-3', style: 'balanced',
    teamName: 'TEST XI', encyclopedia: false, manager: false, stars: false, seed: SEED,
  }
  return render(createElement(Season, {
    season, config, picks: [] as PickedPlayer[], teamName: config.teamName, encyclopedia: false, rng,
    onChange: noop, onHome: noop, onRematch: noop,
  }))
}

// The league tables on screen: title, rows, rows marked as qualification places, and the user's row.
function leagueTables(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>('aside.table-box')]
    .filter((box) => /^(Zona [AB]|Classificação)$/.test(box.querySelector('h3')?.textContent ?? ''))
    .map((box) => {
      const rows = [...box.querySelectorAll('tbody tr')]
      return {
        title: box.querySelector('h3')!.textContent,
        rows: rows.length,
        marked: rows.map((row, index) => row.classList.contains('g8') ? index : -1).filter((index) => index >= 0),
        mine: rows.some((row) => row.classList.contains('me')),
      }
    })
}

const firstEight = [0, 1, 2, 3, 4, 5, 6, 7]

describe('Season screen of a regular phase + knockout format', () => {
  afterEach(() => cleanup())

  it.each([
    { name: 'MLS', format: MLS_FORMAT },
    { name: 'Argentina', format: ARGENTINA_FORMAT },
  ])('$name: one table per zone, the user\'s zone first, eight places marked in each', ({ format }) => {
    setLang('pt')
    const { season, rng } = startSeason(format)
    commitUserLeagueMatch(season, playLeagueRoundPartial(season, rng), userGoals(2))
    const tables = leagueTables(renderSeason(season, rng).container)
    expect(tables).toEqual([
      { title: 'Zona A', rows: 15, marked: firstEight, mine: true },
      { title: 'Zona B', rows: 15, marked: firstEight, mine: false },
    ])
  })

  it('puts the user\'s zone first whichever zone it is', () => {
    setLang('pt')
    const { season, rng } = startSeason(MLS_FORMAT)
    season.zones = [season.zones![1], season.zones![0]]
    expect(leagueTables(renderSeason(season, rng).container).map(({ title, mine }) => ({ title, mine }))).toEqual([
      { title: 'Zona B', mine: true },
      { title: 'Zona A', mine: false },
    ])
  })

  it('names the zones in the language of the screen', () => {
    setLang('en')
    try {
      const { season, rng } = startSeason(ARGENTINA_FORMAT)
      const titles = [...renderSeason(season, rng).container.querySelectorAll('aside.table-box h3')].map((h3) => h3.textContent)
      expect(titles).toEqual(expect.arrayContaining(['Zone A', 'Zone B']))
    } finally {
      setLang('pt')
    }
  })

  it.each([
    { name: 'Liga MX', format: LIGA_MX_FORMAT, rows: 18 },
    { name: 'the 2002 Brasileirão', format: undefined, rows: 26 },
  ])('$name: one table with its first eight places marked', ({ format, rows }) => {
    setLang('pt')
    const { season, rng } = startSeason(format)
    expect(leagueTables(renderSeason(season, rng).container)).toEqual([{ title: 'Classificação', rows, marked: firstEight, mine: true }])
  })

  it('a single-leg knockout: one game to play, the rule of the seed\'s ground, the seed\'s goals first', () => {
    setLang('pt')
    const { season, rng } = startSeason(MLS_FORMAT)
    let guard = 0
    while (season.phase === 'league' && guard++ < 40) commitUserLeagueMatch(season, playLeagueRoundPartial(season, rng), userGoals(3))
    expect(season.playoffs?.stage).toBe('round16')
    // The user (the seed, at home) wins the round of 16 by 2-0.
    commitUserPlayoffMatch(season, playPlayoffLegPartial(season, rng), userGoals(2), rng)
    expect(season.playoffs?.stage).toBe('quarterfinals')

    const { container } = renderSeason(season, rng)
    const play = [...container.querySelectorAll('button')].map((button) => button.textContent ?? '').find((text) => text.startsWith('Jogar'))
    expect(play).toBe('Jogar Quartas')
    expect(container.querySelector('.bracket-note')?.textContent).toMatch(/jogo único na casa do time de melhor campanha/)
    const mine = [...container.querySelectorAll<HTMLElement>('.my-tie')].map((tie) => tie.textContent ?? '')
    // Seed × other: the archived round of 16 reads 2×0 for the user, with no first and second leg.
    expect(mine.some((text) => text.includes('2×0'))).toBe(true)
    expect(mine.some((text) => /ida|volta|TOTAL/.test(text))).toBe(false)
  })

  // The MLS of the game: the league row gives the format, and the pool is its own.
  it('the MLS card: its own pool in two zones, and the shortcut names the regular season', () => {
    const pool = POOLS.mls()
    const cfg: GameConfig = {
      league: 'mls', mode: 'knockout2002', formationId: '4-3-3', style: 'balanced',
      teamName: 'TEST XI', encyclopedia: false, manager: false, stars: false,
    }
    const start = () => {
      const rng = mulberry32(SEED)
      const xi = draftXI(pool, rng)
      const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, rng, null, { pool: () => pool })
      return { season, rng }
    }
    const show = (season: SeasonState, rng: Rng) => render(createElement(Season, {
      season, config: cfg, picks: [] as PickedPlayer[], teamName: cfg.teamName, encyclopedia: false, rng,
      onChange: noop, onHome: noop, onRematch: noop,
    }))
    const buttons = (container: HTMLElement) => [...container.querySelectorAll('button')].map((button) => button.textContent ?? '')

    setLang('pt')
    const first = start()
    expect(first.season.regularPhase).toEqual(MLS_FORMAT)
    const pt = show(first.season, first.rng).container
    expect(leagueTables(pt)).toEqual([
      { title: 'Zona A', rows: 15, marked: firstEight, mine: true },
      { title: 'Zona B', rows: 15, marked: firstEight, mine: false },
    ])
    expect(buttons(pt)).toContain('Simular fase regular ⏩')
    expect(buttons(pt)).not.toContain('Simular 1ª fase ⏩')
    cleanup()

    setLang('en')
    try {
      const second = start()
      const en = show(second.season, second.rng).container
      expect(buttons(en)).toContain('Simulate regular season ⏩')
      expect(buttons(en).some((text) => /group stage/i.test(text))).toBe(false)
    } finally {
      setLang('pt')
    }
    cleanup()

    // The 2002 Brasileirão keeps the name of its first stage.
    const brazil = startSeason()
    expect(buttons(renderSeason(brazil.season, brazil.rng).container)).toContain('Simular 1ª fase ⏩')
  })

  // Liga MX and the Argentine league of the game: the league row gives the format, and the pool is
  // the league's own squads plus the Libertadores squads of its country.
  function startCard(league: 'ligamx' | 'argentina') {
    const pool = POOLS[league]()
    const cfg: GameConfig = {
      league, mode: 'knockout2002', formationId: '4-3-3', style: 'balanced',
      teamName: 'TEST XI', encyclopedia: false, manager: false, stars: false,
    }
    const rng = mulberry32(SEED)
    const xi = draftXI(pool, rng)
    const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, rng, null, { pool: () => pool })
    const show = () => render(createElement(Season, {
      season, config: cfg, picks: [] as PickedPlayer[], teamName: cfg.teamName, encyclopedia: false, rng,
      onChange: noop, onHome: noop, onRematch: noop,
    })).container
    // The user wins every round of the regular phase by 3-0.
    const playRegularPhase = () => {
      let guard = 0
      while (season.phase === 'league' && guard++ < 40) commitUserLeagueMatch(season, playLeagueRoundPartial(season, rng), userGoals(3))
    }
    return { season, rng, show, playRegularPhase }
  }
  const buttonTexts = (container: HTMLElement) => [...container.querySelectorAll('button')].map((button) => button.textContent ?? '')

  it('the Liga MX card: one table of 18 with eight places marked, then quarter-finals over two legs', () => {
    setLang('pt')
    const { season, rng, show, playRegularPhase } = startCard('ligamx')
    expect(season.regularPhase).toEqual(LIGA_MX_FORMAT)
    expect(season.zones).toBeUndefined()
    expect(season.fixtures).toHaveLength(17)
    const league = show()
    expect(leagueTables(league)).toEqual([{ title: 'Classificação', rows: 18, marked: firstEight, mine: true }])
    expect(league.querySelector('aside.table-box h3')?.textContent).not.toMatch(/Zona/)
    expect(buttonTexts(league)).toContain('Simular fase regular ⏩')
    expect(buttonTexts(league)).not.toContain('Simular 1ª fase ⏩')
    cleanup()

    playRegularPhase()
    expect(season.history).toHaveLength(17)
    expect(season.playoffs?.stage).toBe('quarterfinals')
    expect(season.playoffs?.ties).toHaveLength(4)
    const first = show()
    expect(buttonTexts(first).find((text) => text.startsWith('Jogar'))).toBe('Jogar Quartas — ida')
    expect(first.querySelector('.bracket-note')?.textContent).toMatch(/ida e volta/)
    expect(first.querySelector('.bracket-note')?.textContent).not.toMatch(/jogo único/)
    cleanup()

    // The first leg is played and the tie stays open: the same stage, now the return.
    commitUserPlayoffMatch(season, playPlayoffLegPartial(season, rng), userGoals(2), rng)
    expect(season.playoffs?.stage).toBe('quarterfinals')
    expect(season.playoffs?.leg).toBe(2)
    expect(buttonTexts(show()).find((text) => text.startsWith('Jogar'))).toBe('Jogar Quartas — volta')
  })

  it('the Argentine league card: two zones of 15, then a round of 16 of single games', () => {
    setLang('pt')
    const { season, rng, show, playRegularPhase } = startCard('argentina')
    expect(season.regularPhase).toEqual(ARGENTINA_FORMAT)
    expect(season.fixtures).toHaveLength(16)
    const league = show()
    expect(leagueTables(league)).toEqual([
      { title: 'Zona A', rows: 15, marked: firstEight, mine: true },
      { title: 'Zona B', rows: 15, marked: firstEight, mine: false },
    ])
    expect(buttonTexts(league)).toContain('Simular fase regular ⏩')
    cleanup()

    playRegularPhase()
    expect(season.history).toHaveLength(16)
    expect(season.playoffs?.stage).toBe('round16')
    expect(season.playoffs?.ties).toHaveLength(8)
    const first = show()
    expect(buttonTexts(first).find((text) => text.startsWith('Jogar'))).toBe('Jogar Oitavas')
    expect(first.querySelector('.bracket-note')?.textContent).toMatch(/jogo único na casa do time de melhor campanha/)
    cleanup()

    // One game settles the tie: the user wins it and the next stage is on the button.
    commitUserPlayoffMatch(season, playPlayoffLegPartial(season, rng), userGoals(2), rng)
    expect(season.playoffs?.stage).toBe('quarterfinals')
    const next = show()
    expect(buttonTexts(next).find((text) => text.startsWith('Jogar'))).toBe('Jogar Quartas')
    const mine = [...next.querySelectorAll<HTMLElement>('.my-tie')].map((tie) => tie.textContent ?? '')
    expect(mine.some((text) => text.includes('2×0'))).toBe(true)
    expect(mine.some((text) => /ida|volta|TOTAL/.test(text))).toBe(false)
  })

  it('Liga MX keeps the two legs on the play button', () => {
    setLang('pt')
    const { season, rng } = startSeason(LIGA_MX_FORMAT)
    let guard = 0
    while (season.phase === 'league' && guard++ < 40) commitUserLeagueMatch(season, playLeagueRoundPartial(season, rng), userGoals(3))
    const { container } = renderSeason(season, rng)
    const play = [...container.querySelectorAll('button')].map((button) => button.textContent ?? '').find((text) => text.startsWith('Jogar'))
    expect(play).toBe('Jogar Quartas — ida')
    expect(container.querySelector('.bracket-note')?.textContent).toMatch(/ida e volta/)
  })
})
