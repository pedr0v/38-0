// @vitest-environment jsdom
//
// A match of the season beside the side rail of a desktop (desktop rework, D2): the three segments
// of a phone (Lances, Tabela, Escalação) are three panels on view at once, in two columns; the
// controls are the docked bottom bar right under the scoreboard; the manager's pause shows its
// panel and the pitch map in the side column with no segment to pick; between rounds the next match
// and its play button are one bar, and the between-rounds ad stays the first thing of the side
// column. jsdom has no layout: the grid, the sticky scoreboard and the strip of the anchor ad are
// read from the declared values of the stylesheets here, and measured in a browser in the PR.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCssResolver } from './css-computed'

const harness = vi.hoisted(() => ({
  // null: the real incidents of the engine. A list: the incidents of the next manager match.
  incidents: null as unknown[] | null,
}))

vi.mock('../src/engine/roster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/roster')>()
  return {
    ...actual,
    generateMatchIncidents: (...args: Parameters<typeof actual.generateMatchIncidents>) =>
      (harness.incidents as ReturnType<typeof actual.generateMatchIncidents> | null) ?? actual.generateMatchIncidents(...args),
  }
})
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
// The units of the screen as plain boxes: the test reads where they are, not what AdSense fills.
vi.mock('../src/components/PaperInsert', async () => {
  const React = await import('react')
  return {
    PaperInsert: ({ className }: { className?: string }) => React.createElement('div', { className: `ad-slot ${className ?? ''}` }),
  }
})

import { AppShellProvider } from '../src/appShell'
import type { Squad } from '../src/data/types'
import { splitPots, type PickedPlayer } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32, shuffle } from '../src/engine/rng'
import { autoPickLineup, lineupToXI, type RosterPlayer } from '../src/engine/roster'
import { createSeason, type SeasonState } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const F433 = FORMATIONS.find((formation) => formation.id === '4-3-3')!
const noop = () => {}

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  harness.incidents = null
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => 0 })
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  document.documentElement.style.removeProperty('--shell-bottombar-h')
})

const config = (manager = false): GameConfig => ({
  league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
  encyclopedia: false, manager, stars: false, seed: 77,
})

function opponentsFor(pool: Squad[], rng: () => number) {
  const need = MODE_CONFIG.roundRobin.teams - 1
  return fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
}

// A Premier League campaign of the chairman mode, before its first match.
function chairmanSeason(seed: number) {
  const pool = POOLS.english()
  const rng = mulberry32(seed)
  const xi = draftXI(pool, rng)
  const season = createSeason('roundRobin', 'english', buildUser(xi), xi, opponentsFor(pool, rng), rng)
  return { season, rng, xi }
}

// The same campaign with a manager: a squad of 26 and the line-up the assistant picks.
function managerSeason(seed: number) {
  const pool = POOLS.english()
  const squads = [...pool].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 2)
  const roster: RosterPlayer[] = squads.flatMap((squad) => squad.players.slice(0, 13).map((player) => ({
    name: `${player.name} ${squad.year}`,
    pos: [...player.pos],
    overall: player.overall,
    club: squad.club,
    year: squad.year,
    squadId: squad.id,
    yellowCards: 0,
    suspendedGames: 0,
    injuredGames: 0,
    fatigue: 0,
  })))
  const lineup = autoPickLineup(roster, F433)
  const rng = mulberry32(seed)
  const xi = lineupToXI(roster, lineup, F433)
  const season = createSeason('roundRobin', 'english', buildUser(xi), xi, opponentsFor(pool, rng), rng)
  return { season, rng, roster, lineup }
}

/** The season under the shell of a desktop (`rail`), the one of a phone, or with the shell off. */
function mount(
  built: { season: SeasonState; rng: () => number; roster?: RosterPlayer[]; lineup?: (number | null)[] },
  mode: 'rail' | 'bar' | 'off' = 'rail',
) {
  let current = built.season
  const tree = () => {
    const season = createElement(Season, {
      season: current,
      config: config(!!built.roster),
      picks: [] as PickedPlayer[],
      teamName: 'TEST XI',
      encyclopedia: false,
      manager: built.roster ? { roster: built.roster, style: 'balanced' as const, initialFormationId: '4-3-3' } : undefined,
      initialLineup: built.lineup,
      rng: built.rng,
      onChange: (next: SeasonState) => { current = next; view.rerender(tree()) },
      onHome: noop,
      onRematch: noop,
    })
    const page = createElement('div', { className: mode === 'off' ? 'app' : `app app-shell-on${mode === 'rail' ? ' app-shell-rail' : ''}` }, season)
    return createElement(AppShellProvider, { value: mode !== 'off', rail: mode === 'rail' }, page)
  }
  const view = render(tree())
  return { season: () => current, container: view.container }
}

const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
// One render per tick of the clock, as in a browser: a manager match reads each minute on its own.
const run = (ticks: number, ms = 240) => { for (let i = 0; i < ticks; i++) tick(ms) }
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const bar = () => document.querySelector<HTMLElement>('.app-bottombar')
const sheet = () => document.querySelector<HTMLElement>('.overlay-sheet [role="dialog"]')
const clockText = () => document.querySelector('.match-board .round-label .mono')?.textContent ?? null
function runUntilClock(text: string) {
  for (let step = 0; step < 4_000 && clockText() !== text; step++) tick(60)
  expect(clockText()).toBe(text)
}
const minutes = () => [...document.querySelectorAll('#match-panel-plays .commentary .event-minute')].map((node) => parseInt(node.textContent!, 10))

describe('a match beside the side rail: chairman mode', () => {
  it('shows the three panels at once in two columns, with no segments, and the controls right after the scoreboard', () => {
    mount(chairmanSeason(11))
    click('Jogar rodada 1')

    const shell = document.querySelector<HTMLElement>('.match-shell')!
    expect(shell.className).toBe('match-shell match-cols')
    expect([...shell.children].map((node) => node.className)).toEqual(['match-cols-main', 'match-cols-aside'])
    // No segmented control, and no panel waits for a tab.
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(screen.queryAllByRole('tabpanel')).toHaveLength(0)
    expect(document.querySelector('.app-seg, .match-segments, .match-top, .match-seg-panel')).toBeNull()

    // Left: the scoreboard, the docked bar right after it, then the plays.
    const main = shell.querySelector<HTMLElement>(':scope > .match-cols-main')!
    expect([...main.children].map((node) => node.className)).toEqual([
      'broadcast-edition match-board', 'app-bottombar is-docked match-bottombar', 'match-panel match-plays',
    ])
    const board = main.querySelector<HTMLElement>('.match-board')!
    expect(board.nextElementSibling).toBe(bar())
    expect(board.querySelector('.score')?.textContent).toBe('0 × 0')
    expect(document.querySelectorAll('.app-bottombar')).toHaveLength(1)
    expect(document.documentElement.style.getPropertyValue('--shell-bottombar-h')).toBe('')
    // The actions first, then the speed and the sound.
    const controls = within(bar()!)
    expect(controls.getAllByRole('button').map((node) => node.textContent)).toEqual([
      '⏸ Pausar', '⏭ Pular pro fim', '📻 normal', '⚡ rápido', '🔇',
    ])

    // Right: the table, then the line-up (a picture: nothing to change in chairman mode).
    const aside = shell.querySelector<HTMLElement>(':scope > aside.match-cols-aside')!
    expect([...aside.children].map((node) => node.id)).toEqual(['match-panel-table', 'match-panel-lineup'])
    const panels = ['plays', 'table', 'lineup'].map((key) => document.getElementById(`match-panel-${key}`)!)
    expect(panels.map((panel) => panel.hidden)).toEqual([false, false, false])
    expect(panels.map((panel) => panel.tagName)).toEqual(['SECTION', 'SECTION', 'SECTION'])
    expect(panels.map((panel) => document.getElementById(panel.getAttribute('aria-labelledby')!)?.textContent)).toEqual(['Lances', 'Tabela', 'Escalação'])
    expect(panels[0].querySelector('.match-feed .commentary')).toBeTruthy()
    expect(panels[1].querySelectorAll('table.standings tbody tr')).toHaveLength(MODE_CONFIG.roundRobin.teams)
    expect(within(panels[2]).getAllByRole('img')).toHaveLength(11)
    expect(within(panels[2]).queryAllByRole('button')).toHaveLength(0)
    expect(panels[2].querySelector('.match-panel-head span')?.textContent).toBe('4-3-3')

    // No ad while the ball rolls, and no side column of the season under the match.
    expect(document.querySelector('.ad-slot')).toBeNull()
    expect(document.querySelector('.season-side')).toBeNull()

    // The plays grow with the page, the latest on top.
    click(/rápido/)
    runUntilClock('90′')
    const shown = minutes()
    expect(shown.length).toBeGreaterThan(1)
    expect(shown).toEqual([...shown].sort((a, b) => b - a))
    expect(within(bar()!).getAllByRole('button').map((node) => node.textContent)).toEqual(['Continuar →'])
  })

  it('keeps the side column of the season between rounds, with its ad on top, and the next match in one bar', () => {
    mount(chairmanSeason(11))
    const side = document.querySelector<HTMLElement>('.season-layout > .season-side')!
    expect(side.firstElementChild?.className).toBe('ad-slot insert-season-pause')
    expect(side.querySelectorAll('.ad-slot')).toHaveLength(1)
    // The fixture and its odds, then the play button and the shortcuts, in one bar.
    const next = document.querySelector<HTMLElement>('.season-main > .season-next')!
    expect([...next.children].map((node) => node.className)).toEqual(['match-card', 'season-actions play-stack'])
    expect(next.querySelector('.match-card')?.getAttribute('style')).toBeNull()
    expect(within(next).getByRole('button', { name: 'Jogar rodada 1' })).toBeTruthy()
    expect(within(next).getByRole('button', { name: /Direto ao fim/ })).toBeTruthy()
    // Then the XI of the chairman, as on the line-up panel of a match.
    const lineup = next.nextElementSibling as HTMLElement
    expect(lineup.className).toBe('match-panel season-lineup')
    expect(within(lineup).getAllByRole('img')).toHaveLength(11)
    expect(document.getElementById(lineup.getAttribute('aria-labelledby')!)?.textContent).toBe('Escalação')

    // After a match the same page comes back, with the ad still first in the side column.
    click('Jogar rodada 1')
    click(/Pular pro fim/)
    tick(5_000)
    expect(document.querySelector('.match-shell')).toBeNull()
    expect(document.querySelector('.season-side')!.firstElementChild?.className).toBe('ad-slot insert-season-pause')
    expect(screen.getByRole('button', { name: 'Jogar rodada 2' }).closest('.season-next')).toBeTruthy()
  })
})

describe('a match beside the side rail: manager mode', () => {
  it('shows the line-up first in the side column, and the pause panel with the pitch map at half-time, with no segment to pick', () => {
    harness.incidents = []
    mount(managerSeason(21))
    // The dressing room stays under the bar of the next match.
    const next = document.querySelector<HTMLElement>('.season-main > .season-next')!
    expect(next.nextElementSibling?.classList.contains('locker-room')).toBe(true)
    expect(document.querySelector('.season-lineup')).toBeNull()

    click('Jogar rodada 1')
    run(3)
    expect(clockText()).toBe('3′')
    const aside = document.querySelector<HTMLElement>('.match-cols-aside')!
    expect([...aside.children].map((node) => node.id)).toEqual(['match-panel-lineup', 'match-panel-table'])
    const lineup = document.getElementById('match-panel-lineup')!
    expect(within(lineup).getAllByRole('img')).toHaveLength(11)
    expect(lineup.querySelectorAll('.locker-grid .energy')).toHaveLength(11)
    expect(document.getElementById('match-panel-table')!.querySelector('table.standings')).toBeTruthy()
    // The table is already beside the match: none under the plays, as on a phone.
    expect(document.querySelector('.match-table-under')).toBeNull()
    expect(document.querySelectorAll('.match-table')).toHaveLength(1)
    expect(within(bar()!).getAllByRole('button').map((node) => node.textContent)).toEqual([
      '⏸ Intervalo técnico', '⏭ Pular pro fim', '📻 normal', '⚡ rápido', '🔇',
    ])

    click(/rápido/)
    runUntilClock('INTERVALO')
    expect(screen.queryByRole('tablist')).toBeNull()
    const pause = lineup.querySelector<HTMLElement>(':scope > .pause-panel.match-pause-panel')!
    expect(pause.textContent).toContain('INTERVALO')
    expect(within(pause).getByRole('button', { name: '4-4-2' })).toBeTruthy()
    expect(pause.querySelectorAll('.pitch-panel button.pitch-slot')).toHaveLength(11)
    expect(within(bar()!).getAllByRole('button').map((node) => node.textContent)).toEqual(['▶ Bola rolando'])
    // The other two panels stay on view.
    expect(document.getElementById('match-panel-plays')!.hidden).toBe(false)
    expect(document.getElementById('match-panel-table')!.hidden).toBe(false)

    // A row of the list opens the substitute dialog, a modal of the desktop.
    tick(600)
    fireEvent.click(pause.querySelectorAll<HTMLElement>('.locker-grid .slot-row')[9])
    const substitute = sheet()!
    expect(substitute.className).toContain('season-sheet')
    expect(document.querySelector('.overlay-sheet')?.className).toContain('overlay-sheet--modal')
    expect(document.getElementById(substitute.getAttribute('aria-labelledby')!)?.textContent).toBe('Quem joga de CA?')
    fireEvent.keyDown(substitute, { key: 'Escape' })
    expect(sheet()).toBeNull()

    // The ball rolls again: the line-up is a picture, and still on view.
    fireEvent.click(within(bar()!).getByRole('button', { name: /Bola rolando/ }))
    expect(lineup.querySelector('.pause-panel')).toBeNull()
    expect(within(lineup).getAllByRole('img')).toHaveLength(11)
  })
})

describe('the phone shell and the site are as they were', () => {
  it('keeps the segments and the fixed bar of a phone', () => {
    mount(chairmanSeason(11), 'bar')
    expect(document.querySelector('.season-next, .season-lineup')).toBeNull()
    click('Jogar rodada 1')
    expect(screen.getByRole('tablist', { name: 'Partida' })).toBeTruthy()
    expect(bar()!.className).toBe('app-bottombar match-bottombar')
    expect(within(bar()!).getAllByRole('button').map((node) => node.textContent)).toEqual([
      '⏸ Pausar', '📻 normal', '⚡ rápido', '🔇', '⏭ Pular pro fim',
    ])
  })

  it('keeps the frame of the site with the shell off', () => {
    mount(chairmanSeason(11), 'off')
    expect(document.querySelector('.season-next, .season-lineup')).toBeNull()
    expect(document.querySelector('.season-main > .match-card + .match-card')?.getAttribute('style')).toBe('margin-top: 14px;')
    click('Jogar rodada 1')
    expect(document.querySelector('.match-shell, .app-bottombar')).toBeNull()
    expect(document.querySelector('.match-card.live.broadcast-edition > .season-actions')).toBeTruthy()
  })
})

// The resolver reads @media only: an @supports block is read as supported.
const unwrapSupports = (css: string) => {
  let out = css
  for (let at = out.indexOf('@supports'); at !== -1; at = out.indexOf('@supports')) {
    const open = out.indexOf('{', at)
    let depth = 0
    let close = open
    for (; close < out.length; close++) {
      if (out[close] === '{') depth++
      else if (out[close] === '}' && --depth === 0) break
    }
    out = out.slice(0, at) + out.slice(open + 1, close) + out.slice(close + 1)
  }
  return out
}
const stylesheets = [
  'src/index.css', 'src/screens/GameEditorial.css', 'src/components/PitchMap.css', 'src/components/appShell/AppShell.css', 'src/screens/SeasonShell.css',
].map((file) => unwrapSupports(readFileSync(resolve(__dirname, '..', file), 'utf8')))

describe('the declared layout beside the side rail', () => {
  it('lays a match out in two columns at every desktop width, with the scoreboard sticky and nothing that scrolls inside', () => {
    harness.incidents = []
    mount(chairmanSeason(11))
    click('Jogar rodada 1')
    const app = document.querySelector('.app')!
    const shell = document.querySelector('.match-shell')!
    const node = (selector: string) => document.querySelector(selector)!
    for (const width of [1024, 1280, 1440]) {
      const css = createCssResolver(stylesheets, { width })
      const value = (element: Element, property: string) => css.winners(element).get(property)?.value
      expect(value(app, '--shell-aside-w'), `aside at ${width}px`).toBe('340px')
      expect(value(app, '--shell-cols-gap')).toBe('20px')
      expect(value(shell, 'display'), `grid at ${width}px`).toBe('grid')
      expect(value(shell, 'grid-template-columns')).toBe('minmax(0, 1fr) var(--shell-aside-w)')
      expect(value(shell, 'gap')).toBe('var(--shell-cols-gap)')
      expect(value(shell, 'align-items')).toBe('start')
      expect(value(shell, 'min-height'), `no screen-tall match at ${width}px`).toBe('0')
      expect(value(node('.season-layout'), 'grid-template-columns')).toBe('minmax(0, 1fr)')
      // The scoreboard follows the scroll; the bar is a card in the flow.
      expect(value(node('.match-board'), 'position')).toBe('sticky')
      expect(value(node('.match-board'), 'top')).toBe('calc(var(--shell-top) + 8px)')
      expect(value(node('.app-bottombar'), 'position')).toBe('static')
      // The plays are as tall as they are: no minimum, no scroll of their own.
      expect(value(node('.match-feed'), 'min-height'), `feed at ${width}px`).toBe('0')
      expect(value(node('.match-feed'), 'overflow')).toBe('visible')
      expect(value(node('.match-feed'), 'display')).toBe('block')
      expect(value(node('.match-feed .commentary'), 'height')).toBe('auto')
      expect(value(node('.match-feed .commentary'), 'overflow')).toBe('visible')
      expect(value(node('.match-feed .commentary-heading'), 'display')).toBe('none')
      expect(value(node('.match-table .table-box'), 'max-height')).toBe('none')
      expect(value(node('.match-table .table-box'), 'overflow')).toBe('visible')
    }
  })

  it('keeps the season between rounds in the same two columns', () => {
    mount(chairmanSeason(11))
    for (const width of [1024, 1280, 1440]) {
      const css = createCssResolver(stylesheets, { width })
      const value = (selector: string, property: string) => css.winners(document.querySelector(selector)!).get(property)?.value
      expect(value('.season-layout', 'grid-template-columns'), `at ${width}px`).toBe('minmax(0, 1fr) var(--shell-aside-w)')
      expect(value('.season-layout', 'gap')).toBe('var(--shell-cols-gap)')
      expect(value('.season-next', 'display')).toBe('grid')
      expect(value('.season-next .play-stack', 'display')).toBe('contents')
    }
  })

  it('leaves the phone shell with its own match: segments, a feed that fills the screen', () => {
    mount(chairmanSeason(11), 'bar')
    click('Jogar rodada 1')
    const css = createCssResolver(stylesheets, { width: 390 })
    const value = (selector: string, property: string) => css.winners(document.querySelector(selector)!).get(property)?.value
    expect(value('.match-shell', 'display')).toBe('flex')
    expect(value('.match-feed', 'overflow')).toBe('hidden')
    expect(value('.match-feed', 'min-height')).toBe('220px')
    expect(value('.app-bottombar', 'position')).toBe('fixed')
  })
})
