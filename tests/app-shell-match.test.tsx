// @vitest-environment jsdom
//
// A match of the season in the app shell (mobile rework, phase 2): the scoreboard fixed under the
// app header, the segments Lances · Tabela · Escalação, the controls in the bottom bar, a haptic
// on each goal, the page at its top when the season opens and when a broadcast starts or ends, and
// the dialogs of the screen as sheets. With the shell off the screen is the page it was: the
// "outside the app shell" block reads it.
import './dom-setup'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement, StrictMode, type ComponentProps, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  impact: vi.fn<(style?: unknown) => Promise<void>>(async () => {}),
  sheetOpen: vi.fn(),
  // null: the real incidents of the engine. A list: the incidents of the next manager match.
  incidents: null as unknown[] | null,
}))

vi.mock('../src/nativeFeedback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeFeedback')>()),
  nativeImpact: harness.impact,
}))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: harness.sheetOpen,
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

import { AppShellProvider } from '../src/appShell'
import { SeasonDialog } from '../src/components/LockerRoom'
import type { Squad } from '../src/data/types'
import { splitPots, type PickedPlayer } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32, shuffle } from '../src/engine/rng'
import { autoPickLineup, lineupToXI, type RosterPlayer } from '../src/engine/roster'
import { createSeason, type SeasonState } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { setLang } from '../src/i18n'
import { NATIVE_BACK_REQUEST } from '../src/native'
import { ImpactStyle } from '../src/nativeFeedback'
import { useScreenScroll, type ScreenScroll } from '../src/screenScroll'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const F433 = FORMATIONS.find((formation) => formation.id === '4-3-3')!
const noop = () => {}

/**
 * A page whose scroll the test reads and moves, as the player's finger would. A frame sends the
 * scroll event as a browser does: once, and only when the page is not where the frame before left
 * it. A position that was changed and put back inside one frame sends nothing.
 */
const page = {
  y: 0,
  sent: 0,
  scrollTo: vi.fn((...args: unknown[]) => { page.y = Number(args[1] ?? 0) }),
  frame() {
    act(() => {
      if (page.y === page.sent) return
      page.sent = page.y
      window.dispatchEvent(new Event('scroll'))
    })
  },
}

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  harness.impact.mockClear()
  harness.sheetOpen.mockClear()
  harness.incidents = null
  page.y = 0
  page.sent = 0
  page.scrollTo.mockClear()
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => page.y })
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: page.scrollTo })
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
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

interface Mounted {
  season: () => SeasonState
  unmount: () => void
}

function mount(
  built: { season: SeasonState; rng: () => number; roster?: RosterPlayer[]; lineup?: (number | null)[] },
  options: { shell: boolean; wrap?: (tree: ReactElement) => ReactElement } = { shell: true },
): Mounted {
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
    const shelled = createElement(AppShellProvider, { value: options.shell }, season)
    return options.wrap ? options.wrap(shelled) : shelled
  }
  const view = render(tree())
  return { season: () => current, unmount: view.unmount }
}

const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
// One render per tick of the clock, as in a browser: a manager match reads each minute on its own.
const run = (ticks: number, ms = 240) => { for (let i = 0; i < ticks; i++) tick(ms) }
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const tab = (name: string) => screen.getByRole('tab', { name })
const bar = () => document.querySelector<HTMLElement>('.app-bottombar')
const sheet = () => document.querySelector<HTMLElement>('.overlay-sheet [role="dialog"]')
const clockText = () => document.querySelector('.match-board .round-label .mono, .broadcast-pitch .round-label .mono')?.textContent ?? null
// Lets the broadcast run until its clock reads `text` (the final whistle holds it for a moment).
function runUntilClock(text: string) {
  for (let step = 0; step < 4_000 && clockText() !== text; step++) tick(60)
  expect(clockText()).toBe(text)
}
const nativeBack = () => act(() => { window.dispatchEvent(new Event(NATIVE_BACK_REQUEST, { cancelable: true })) })

// The first seed whose opening match has a goal for each side: both haptics have something to tell.
function seedWithGoalsForBothSides(): number {
  for (let seed = 1; seed < 80; seed++) {
    const probe = chairmanSeason(seed)
    const view = mount(probe, { shell: false })
    click('Jogar rodada 1')
    const events = view.season().history[0].events
    view.unmount()
    if (events.some((event) => event.team === 'user') && events.some((event) => event.team === 'opp')) return seed
  }
  throw new Error('no seed with a goal for each side')
}

/**
 * What App does: one page scroll per view (screenScroll.ts), and the season under it once `season`
 * is true. The view can change before the season mounts, as when its code is still loading.
 * `strict`: under StrictMode, as the app runs in development, where React runs the effects of a
 * screen that mounts a second time, after the ones of App.
 */
function hosted(built: { season: SeasonState; rng: () => number }, firstView = 'home', strict = false) {
  let scroll: ScreenScroll | null = null
  const shown = { view: firstView, season: false }
  function Host({ children }: { children: ReactElement }) {
    scroll = useScreenScroll(shown.view)
    return shown.season ? children : null
  }
  const tree = () => {
    const host = createElement(Host, null, createElement(AppShellProvider, { value: true }, createElement(Season, {
      season: built.season, config: config(), picks: [] as PickedPlayer[], teamName: 'TEST XI', encyclopedia: false,
      rng: built.rng, onChange: noop, onHome: noop, onRematch: noop,
    })))
    return strict ? createElement(StrictMode, null, host) : host
  }
  const view = render(tree())
  return {
    scroll: () => scroll!,
    show(next: Partial<typeof shown>) {
      Object.assign(shown, next)
      view.rerender(tree())
    },
    unmount: view.unmount,
  }
}

describe('a match in the app shell: chairman mode', () => {
  it('opens the season at the top of the page, with no match chrome before the kick-off', () => {
    const app = hosted(chairmanSeason(11), 'draft')
    page.y = 836 // the end of the draft
    act(() => { app.show({ view: 'season:1', season: true }) })
    expect(page.y).toBe(0)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(bar()).toBeNull()
    expect(document.querySelector('.match-shell')).toBeNull()
    // Between rounds the tables are the side column, as on the site.
    expect(document.querySelector('.season-side table.standings')).toBeTruthy()
  })

  it('shows the scoreboard, the three segments and the controls in the bottom bar', () => {
    mount(chairmanSeason(11))
    page.y = 300
    click('Jogar rodada 1')
    // A broadcast starts at the top of the page.
    expect(page.y).toBe(0)

    const board = document.querySelector<HTMLElement>('.match-shell > .match-top > .match-board')!
    expect(board.nextElementSibling).toBe(screen.getByRole('tablist'))
    expect(board).toBeTruthy()
    expect(board.querySelector('.score')?.textContent).toBe('0 × 0')
    expect(board.querySelector('.round-label .mono')?.textContent).toBe('0′')
    expect(board.querySelector('.scoreline')?.textContent).toContain('TEST XI')
    expect(board.querySelector('.round-label')?.textContent).toContain('AO VIVO')
    expect(board.querySelector('[role="progressbar"]')).toBeTruthy()
    // The frame of the site is not drawn, and neither is the side column.
    expect(document.querySelector('.match-card.broadcast-edition')).toBeNull()
    expect(document.querySelector('.season-side')).toBeNull()

    const tabs = within(screen.getByRole('tablist', { name: 'Partida' })).getAllByRole('tab')
    expect(tabs.map((node) => node.textContent)).toEqual(['Lances', 'Tabela', 'Escalação'])
    expect(tabs.map((node) => node.id)).toEqual(['match-tab-plays', 'match-tab-table', 'match-tab-lineup'])
    expect(tab('Lances').getAttribute('aria-selected')).toBe('true')
    const panels = ['plays', 'table', 'lineup'].map((key) => document.getElementById(`match-panel-${key}`)!)
    expect(panels.map((panel) => panel.getAttribute('role'))).toEqual(['tabpanel', 'tabpanel', 'tabpanel'])
    expect(panels.map((panel) => panel.hidden)).toEqual([false, true, true])
    expect(panels[0].querySelector('.commentary')).toBeTruthy()

    // One bar, with every control of the footer; the page keeps none of them.
    expect(document.querySelectorAll('.app-bottombar')).toHaveLength(1)
    const controls = within(bar()!)
    expect(controls.getByRole('button', { name: /Pausar/ })).toBeTruthy()
    expect(controls.getByRole('button', { name: /normal/ })).toBeTruthy()
    expect(controls.getByRole('button', { name: /rápido/ })).toBeTruthy()
    expect(controls.getByRole('button', { name: /Pular pro fim/ })).toBeTruthy()
    expect(controls.getByTitle('Ligar o som')).toBeTruthy()
    expect(document.querySelector('.match-shell .season-actions')).toBeNull()
    expect(bar()!.closest('.match-seg-panel')).toBeNull()

    // The clock runs on the scoreboard; pause and resume are in the bar.
    tick(240 * 4)
    expect(board.querySelector('.round-label .mono')?.textContent).toBe('4′')
    fireEvent.click(controls.getByRole('button', { name: /Pausar/ }))
    expect(within(bar()!).getByRole('button', { name: /Retomar/ })).toBeTruthy()
    tick(240 * 10)
    expect(board.querySelector('.round-label .mono')?.textContent).toBe('4′')
    fireEvent.click(within(bar()!).getByRole('button', { name: /Retomar/ }))
    tick(240 * 2)
    expect(board.querySelector('.round-label .mono')?.textContent).toBe('6′')
  })

  it('taps once per goal at the minute it is shown: strong for ours, medium for theirs', () => {
    const seed = seedWithGoalsForBothSides()
    harness.impact.mockClear()
    const view = mount(chairmanSeason(seed))
    click('Jogar rodada 1')
    const match = view.season().history[0]
    const goals = [...match.events].sort((a, b) => a.minute - b.minute)
    expect(harness.impact).not.toHaveBeenCalled()

    // Up to the minute before the first goal nothing taps; its minute taps.
    click(/rápido/)
    let shown = 0
    for (let minute = 1; minute <= 90 && shown === 0; minute++) {
      tick(60)
      shown = Number(document.querySelector('.match-board .round-label .mono')!.textContent!.replace('′', ''))
      const due = goals.filter((goal) => goal.minute <= shown).length
      expect(harness.impact).toHaveBeenCalledTimes(due)
      if (due === 0) shown = 0
    }
    expect(shown).toBe(goals[0].minute)

    // Full time: the score of the match on the scoreboard, and one way on in the bar.
    runUntilClock('90′')
    const ours = goals.filter((goal) => goal.team === 'user').length
    const theirs = goals.length - ours
    expect(document.querySelector('.match-board .score')?.textContent).toBe(match.home ? `${ours} × ${theirs}` : `${theirs} × ${ours}`)
    expect(within(bar()!).getAllByRole('button').map((node) => node.textContent)).toEqual(['Continuar →'])
    expect(harness.impact.mock.calls.map((call) => call[0])).toEqual(
      goals.map((goal) => (goal.team === 'user' ? ImpactStyle.Heavy : ImpactStyle.Medium)),
    )
    expect(harness.impact.mock.calls.some((call) => call[0] === ImpactStyle.Heavy)).toBe(true)
    expect(harness.impact.mock.calls.some((call) => call[0] === ImpactStyle.Medium)).toBe(true)

    // The broadcast ends by itself, at the top of the page, and taps nothing more.
    page.y = 64
    tick(5_000)
    expect(document.querySelector('.match-shell')).toBeNull()
    expect(bar()).toBeNull()
    expect(page.y).toBe(0)
    expect(harness.impact).toHaveBeenCalledTimes(goals.length)
  })

  it('taps nothing for a skipped match, and leaves the page at its top with no bar', () => {
    const seed = seedWithGoalsForBothSides()
    harness.impact.mockClear()
    mount(chairmanSeason(seed))
    click('Jogar rodada 1')
    page.y = 120
    fireEvent.click(within(bar()!).getByRole('button', { name: /Pular pro fim/ }))
    tick(5_000)
    expect(harness.impact).not.toHaveBeenCalled()
    expect(document.querySelector('.match-shell')).toBeNull()
    expect(bar()).toBeNull()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(page.y).toBe(0)
    expect(screen.getByRole('button', { name: 'Jogar rodada 2' })).toBeTruthy()
  })

  it('shows the table in Tabela without telling the result before the final whistle', () => {
    const view = mount(chairmanSeason(11))
    click('Jogar rodada 1')
    fireEvent.click(tab('Tabela'))
    expect(tab('Tabela').getAttribute('aria-selected')).toBe('true')
    expect(document.getElementById('match-panel-plays')!.hidden).toBe(true)
    const table = document.getElementById('match-panel-table')!
    expect(table.hidden).toBe(false)
    expect(table.querySelector('.table-box h3')?.textContent).toBe('Classificação')
    expect(table.querySelectorAll('table.standings tbody tr')).toHaveLength(MODE_CONFIG.roundRobin.teams)
    // The class that lets a long nation name wrap on a narrow phone (standings-long-names.test.tsx).
    expect(table.querySelectorAll('table.standings td.standings-team')).toHaveLength(MODE_CONFIG.roundRobin.teams)
    const myRow = () => [...table.querySelector('.table-box')!.querySelectorAll('table.standings tr.me td')].map((cell) => cell.textContent)
    // The result is already in the season (chairman mode commits it at the kick-off)…
    const played = view.season().table[view.season().userIndex]
    expect(played.w + played.d + played.l).toBe(1)
    // …but the table on screen is the one before the match.
    expect(myRow().slice(2)).toEqual(['0', '0', '0', '0', '0'])
    // The scoreboard and the bar stay with every segment.
    expect(document.querySelector('.match-board')).toBeTruthy()
    expect(bar()).toBeTruthy()
    // The page of the site hides the table during a chairman match: no table under the plays either.
    fireEvent.click(tab('Lances'))
    expect(document.querySelector('.match-table-under, .season-side')).toBeNull()
    fireEvent.click(tab('Tabela'))

    click(/rápido/)
    runUntilClock('89′')
    expect(myRow().slice(2)).toEqual(['0', '0', '0', '0', '0'])
    runUntilClock('90′')
    expect(within(bar()!).getByRole('button', { name: /Continuar/ })).toBeTruthy()
    expect(myRow().slice(2)).toEqual([String(played.pts), String(played.w), String(played.d), String(played.l), String(played.gf - played.ga)])
  })

  it('shows the XI in Escalação as a picture: nothing to change in chairman mode', () => {
    const built = chairmanSeason(11)
    mount(built)
    click('Jogar rodada 1')
    fireEvent.click(tab('Escalação'))
    const lineup = document.getElementById('match-panel-lineup')!
    expect(lineup.hidden).toBe(false)
    const pitch = lineup.querySelector('.pitch-panel .pitch-map')!
    expect(pitch).toBeTruthy()
    const slots = within(lineup).getAllByRole('img')
    expect(slots).toHaveLength(11)
    for (const entry of built.xi) {
      const slot = slots.find((node) => node.getAttribute('aria-label')?.endsWith(`: ${entry.name}`))
      expect(slot, entry.name).toBeTruthy()
      expect(slot!.querySelector('.pitch-slot-mark')?.textContent).toBe(String(built.season.xiByTeam[built.season.userIndex].find((p) => p.name === entry.name)!.overall))
    }
    expect(within(lineup).queryAllByRole('button')).toHaveLength(0)
    expect(lineup.querySelector('[data-swap-slot]')).toBeNull()
    expect(lineup.querySelector('.pitch-map-hint')).toBeNull()
  })

  it('opens every match on Lances', () => {
    mount(chairmanSeason(11))
    click('Jogar rodada 1')
    fireEvent.click(tab('Tabela'))
    fireEvent.click(within(bar()!).getByRole('button', { name: /Pular pro fim/ }))
    tick(1_000)
    click('Jogar rodada 2')
    expect(tab('Lances').getAttribute('aria-selected')).toBe('true')
    expect(document.getElementById('match-panel-plays')!.hidden).toBe(false)
  })

  it('asks the skip question and prints the final paper in sheets', () => {
    mount(chairmanSeason(11))
    click(/Direto ao fim/)
    const nag = sheet()!
    expect(nag).toBeTruthy()
    expect(nag.className).toContain('season-sheet')
    expect(document.getElementById(nag.getAttribute('aria-labelledby')!)?.textContent).toBe('OLHA O AVISO!')
    expect(nag.querySelector('.nag-box')).toBeTruthy()
    expect(document.querySelector('.final-overlay')).toBeNull()
    expect(harness.sheetOpen).toHaveBeenCalledExactlyOnceWith('skip_nag', 'season')

    // Android back closes it, as does its own button.
    nativeBack()
    expect(sheet()).toBeNull()
    click(/Direto ao fim/)
    click('Não, vou jogar')
    expect(sheet()).toBeNull()
    expect(harness.sheetOpen).toHaveBeenCalledTimes(2)

    click(/Direto ao fim/)
    harness.sheetOpen.mockClear()
    click(/Pular mesmo assim/)
    const paper = sheet()!
    expect(paper.querySelector('.final-paper .final-headline')).toBeTruthy()
    expect(paper.getAttribute('aria-labelledby')).toBe(paper.querySelector('.final-headline')!.id)
    expect(document.querySelector('.final-overlay')).toBeNull()
    expect(harness.sheetOpen).toHaveBeenCalledExactlyOnceWith('final_paper', 'season')
    nativeBack()
    expect(sheet()).toBeNull()
    expect(screen.getByRole('button', { name: /Reabrir edição extra/ })).toBeTruthy()
  })

  it('lets a position restored by a Back step win over the top of the page', () => {
    // A Back or Forward step outside the stacks of the shell: the position is set once, not held.
    // `late`: the code of the screen is still loading when the step lands, and the season mounts a
    // commit after it. `strict`: its effects run again after the ones of App.
    const seen: string[] = []
    for (const strict of [false, true]) for (const late of [false, true]) {
      const app = hosted(chairmanSeason(11), 'home', strict)
      // The season entry was left at 420px; the player is on the Home, further down.
      page.y = 420
      act(() => { app.scroll().leave(3) })
      page.y = 900
      act(() => {
        app.scroll().traverse(3)
        app.show({ view: 'season:1', season: !late })
      })
      if (late) act(() => { app.show({ season: true }) })
      expect(screen.getByRole('button', { name: 'Jogar rodada 1' })).toBeTruthy()
      seen.push(`${strict ? 'strict' : 'plain'} ${late ? 'late' : 'at once'}: ${page.y}`)
      app.unmount()
    }
    expect(seen).toEqual(['plain at once: 420', 'plain late: 420', 'strict at once: 420', 'strict late: 420'])
  })

  it('keeps the season where a step of the shell left it: the season does not move the page when it mounts', () => {
    // `from`: where the page was on the screen the step leaves. From 0 (the Home at its top), a
    // position that goes to the landing and back inside one frame sends no scroll event, so the
    // hold of the landing (screenScroll.ts) would not put it back.
    const seen: string[] = []
    for (const strict of [false, true]) for (const late of [false, true]) for (const from of [0, 900]) {
      const app = hosted(chairmanSeason(11), 'home', strict)
      page.y = from
      page.sent = from
      const read: number[] = []
      act(() => {
        app.scroll().land(420)
        app.show({ view: 'season:1', season: !late })
      })
      read.push(page.y)
      page.frame()
      if (late) {
        act(() => { app.show({ season: true }) })
        // No frame at the top of the page on the way.
        read.push(page.y)
        page.frame()
      }
      expect(screen.getByRole('button', { name: 'Jogar rodada 1' })).toBeTruthy()
      read.push(page.y)
      seen.push(`${strict ? 'strict' : 'plain'} ${late ? 'late' : 'at once'} from ${from}: ${read.filter((y, index) => y !== read[index - 1]).join(' > ')}`)
      app.unmount()
    }
    expect(seen).toEqual([
      'plain at once from 0: 420', 'plain at once from 900: 420', 'plain late from 0: 420', 'plain late from 900: 420',
      'strict at once from 0: 420', 'strict at once from 900: 420', 'strict late from 0: 420', 'strict late from 900: 420',
    ])
  })

  it('starts a match at the top after a landing: the tap that starts it takes the page back, with or without a touch', () => {
    // 'click': an activation by a screen reader or a switch, which sends no touch, key or mouse press.
    for (const strict of [false, true]) for (const press of ['touch', 'mouse', 'click'] as const) {
      const app = hosted(chairmanSeason(11), 'home', strict)
      page.y = 900
      page.sent = 900
      act(() => {
        app.scroll().land(420)
        app.show({ view: 'season:1', season: true })
      })
      page.frame()
      expect(page.y).toBe(420)
      const play = screen.getByRole('button', { name: 'Jogar rodada 1' })
      if (press === 'touch') fireEvent.touchStart(play)
      if (press === 'mouse') fireEvent.mouseDown(play)
      fireEvent.click(play)
      page.frame()
      expect(document.querySelector('.match-shell')).toBeTruthy()
      expect([strict, press, page.y]).toEqual([strict, press, 0])
      app.unmount()
    }
  })

  it('opens a season at the top while the screen under it still holds a landing', () => {
    const app = hosted(chairmanSeason(11), 'profile')
    // The Home came back at 600px a moment ago and holds that position.
    act(() => {
      app.scroll().land(600)
      app.show({ view: 'home' })
    })
    page.frame()
    expect(page.y).toBe(600)
    // The season opens before the hold ends, and with no touch on the page.
    act(() => { app.show({ view: 'season:1', season: true }) })
    expect(page.y).toBe(0)
    page.frame()
    expect(page.y).toBe(0)
    // Nothing holds the page any more: it is the player's.
    page.scrollTo(0, 250)
    page.frame()
    expect(page.y).toBe(250)
  })
})

describe('a match in the app shell: manager mode', () => {
  it('keeps the line-up readable while the ball rolls, and moves to Escalação when the match stops', () => {
    harness.incidents = []
    mount(managerSeason(21))
    click('Jogar rodada 1')
    run(3)
    expect(document.querySelector('.match-board .round-label .mono')?.textContent).toBe('3′')
    expect(tab('Lances').getAttribute('aria-selected')).toBe('true')
    expect(within(bar()!).getByRole('button', { name: /Intervalo técnico/ })).toBeTruthy()
    expect(within(bar()!).getByRole('button', { name: /Pular pro fim/ })).toBeTruthy()

    // While the ball rolls the line-up is a picture, with the energy and the rating in the list.
    fireEvent.click(tab('Escalação'))
    const lineup = document.getElementById('match-panel-lineup')!
    expect(within(lineup).getAllByRole('img')).toHaveLength(11)
    expect(within(lineup).queryAllByRole('button')).toHaveLength(0)
    expect(lineup.querySelectorAll('.locker-grid .slot-row')).toHaveLength(11)
    expect(lineup.querySelectorAll('.locker-grid .energy')).toHaveLength(11)
    expect(lineup.querySelectorAll('.locker-grid .slot-rating')).toHaveLength(11)
    // The tables of the side column are the Tabela segment.
    expect(document.querySelector('.season-side')).toBeNull()
    fireEvent.click(tab('Tabela'))
    expect(document.querySelector('#match-panel-table table.standings')).toBeTruthy()

    // A tactical pause: the segment changes by itself and the actions are in the bar.
    fireEvent.click(within(bar()!).getByRole('button', { name: /Intervalo técnico/ }))
    expect(tab('Escalação').getAttribute('aria-selected')).toBe('true')
    expect(lineup.hidden).toBe(false)
    expect(lineup.querySelector('.pause-panel')?.textContent).toContain('Jogo parado')
    expect(lineup.querySelector('.pause-panel')?.textContent).toContain('substituições restantes')
    expect(within(lineup).getByRole('button', { name: '4-4-2' })).toBeTruthy()
    expect(lineup.querySelectorAll('.pitch-panel button.pitch-slot')).toHaveLength(11)
    expect(lineup.querySelectorAll('.pitch-panel .pitch-slot-mark').length).toBe(11)
    expect(within(bar()!).getAllByRole('button').map((node) => node.textContent)).toEqual(['▶ Bola rolando'])
    expect(lineup.querySelector('.season-actions')).toBeNull()

    // A row of the list opens the substitute dialog, as a sheet.
    fireEvent.click(lineup.querySelectorAll<HTMLElement>('.locker-grid .slot-row')[9])
    const substitute = sheet()!
    expect(substitute.className).toContain('season-sheet')
    expect(document.getElementById(substitute.getAttribute('aria-labelledby')!)?.textContent).toBe('Quem joga de CA?')
    expect(substitute.querySelectorAll('.choice-list .slot-row').length).toBeGreaterThan(10)
    expect(document.querySelector('.choice-overlay')).toBeNull()
    expect(harness.sheetOpen).toHaveBeenCalledExactlyOnceWith('substitute', 'season')
    nativeBack()
    expect(sheet()).toBeNull()

    // The ball rolls again: back to the plays.
    fireEvent.click(within(bar()!).getByRole('button', { name: /Bola rolando/ }))
    expect(tab('Lances').getAttribute('aria-selected')).toBe('true')
    run(2)
    expect(document.querySelector('.match-board .round-label .mono')?.textContent).toBe('5′')
  })

  it('stops on Escalação at an injury, at a red card and at half-time, with the forced choice in the bar', () => {
    const built = managerSeason(21)
    harness.incidents = [
      { minute: 4, icon: '🚑', text: 'Lesão', injuredIdx: built.lineup[9]! },
      { minute: 8, icon: '🟥', text: 'Expulso', sentOffIdx: built.lineup[8]! },
    ]
    mount(built)
    click('Jogar rodada 1')
    run(30)
    expect(clockText()).toBe('4′')
    expect(tab('Escalação').getAttribute('aria-selected')).toBe('true')
    const lineup = document.getElementById('match-panel-lineup')!
    expect(lineup.querySelector('.lineup-warning')?.textContent).toContain('Lesão em campo')
    expect(lineup.querySelectorAll('.pitch-slot.is-alert')).toHaveLength(1)
    expect(within(bar()!).getAllByRole('button').map((node) => node.textContent)).toEqual([
      '▶ Bola rolando', '🚑 Escolher substituto', 'Tocar com um a menos',
    ])
    expect((within(bar()!).getByRole('button', { name: /Bola rolando/ }) as HTMLButtonElement).disabled).toBe(true)
    // "Escolher substituto" opens the sheet for the slot of the injured player.
    fireEvent.click(within(bar()!).getByRole('button', { name: /Escolher substituto/ }))
    expect(document.getElementById(sheet()!.getAttribute('aria-labelledby')!)?.textContent).toBe('Quem joga de CA?')
    nativeBack()
    fireEvent.click(within(bar()!).getByRole('button', { name: /Tocar com um a menos/ }))
    expect(within(bar()!).getAllByRole('button').map((node) => node.textContent)).toEqual(['▶ Bola rolando'])
    fireEvent.click(within(bar()!).getByRole('button', { name: /Bola rolando/ }))
    expect(tab('Lances').getAttribute('aria-selected')).toBe('true')

    // The red card: one more hole, and the scoreboard says how many are left.
    run(30)
    expect(clockText()).toBe('8′')
    expect(tab('Escalação').getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('.match-board .round-label .match-board-alert')?.textContent).toContain('jogando com 10')
    expect(document.querySelector<HTMLElement>('.match-board .round-label .match-board-alert')!.style.color).toBe('')
    const holes = lineup.querySelectorAll<HTMLElement>('.pitch-panel button.pitch-slot.is-open')
    expect(holes).toHaveLength(2)
    // A tap on a hole has no player to pick: it opens the substitute sheet of that slot.
    harness.sheetOpen.mockClear()
    fireEvent.click(lineup.querySelector<HTMLElement>('.pitch-panel button[aria-label^="PD:"]')!)
    expect(document.getElementById(sheet()!.getAttribute('aria-labelledby')!)?.textContent).toBe('Quem joga de PD?')
    expect(harness.sheetOpen).toHaveBeenCalledExactlyOnceWith('substitute', 'season')
    nativeBack()
    fireEvent.click(within(bar()!).getByRole('button', { name: /Bola rolando/ }))

    click(/rápido/)
    runUntilClock('INTERVALO')
    expect(tab('Escalação').getAttribute('aria-selected')).toBe('true')
    expect(lineup.querySelector('.pause-panel')?.textContent).toContain('INTERVALO')
  })

  it('puts the table under the plays, where the page of the site had it, and leaves Tabela the same panel', () => {
    harness.incidents = []
    mount(managerSeason(21))
    click('Jogar rodada 1')
    run(3)
    const under = () => document.querySelector<HTMLElement>('.match-table-under')
    const panel = () => document.getElementById('match-panel-table')!
    expect(tab('Lances').getAttribute('aria-selected')).toBe('true')
    const section = under()!
    expect(section.classList.contains('app-section')).toBe(true)
    expect(within(section).getByRole('heading', { level: 2, name: 'Tabela' })).toBeTruthy()
    expect(section.querySelector('.match-table .table-box h3')?.textContent).toBe('Classificação')
    expect(section.querySelectorAll('table.standings tbody tr').length).toBeGreaterThanOrEqual(MODE_CONFIG.roundRobin.teams)
    // After the screen of the match, not in it: the commentary keeps the first screen.
    expect(section.closest('.match-shell')).toBeNull()
    expect(document.querySelector('.match-shell')!.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(panel().childElementCount).toBe(0)
    // No unit with it: a match has none.
    expect(document.querySelector('.insert-season-pause')).toBeNull()

    // Nothing of the match before the whistle: the player's row is the one before the kick-off, and the
    // block is the panel of Tabela, the same table at the same minute.
    const myRow = [...section.querySelectorAll('table.standings tr.me td')].map((cell) => cell.textContent)
    expect(myRow.slice(2)).toEqual(['0', '0', '0', '0', '0'])
    const underHtml = section.querySelector('.match-table')!.innerHTML
    fireEvent.click(tab('Tabela'))
    expect(under()).toBeNull()
    expect(panel().hidden).toBe(false)
    expect(panel().querySelector('table.standings')).toBeTruthy()
    expect(panel().innerHTML).toBe(underHtml)
    fireEvent.click(tab('Escalação'))
    expect(under()).toBeNull()
    fireEvent.click(tab('Lances'))
    expect(under()!.querySelector('table.standings')).toBeTruthy()
    // A stop shows the line-up, with no table under it.
    fireEvent.click(within(bar()!).getByRole('button', { name: /Intervalo técnico/ }))
    expect(tab('Escalação').getAttribute('aria-selected')).toBe('true')
    expect(under()).toBeNull()
    fireEvent.click(within(bar()!).getByRole('button', { name: /Bola rolando/ }))
    expect(under()).not.toBeNull()
  })

  it('taps once per goal of a manager match too: strong for ours, medium for theirs', () => {
    // The first seed whose match has a goal for each side.
    for (let seed = 21; seed < 60; seed++) {
      harness.incidents = []
      harness.impact.mockClear()
      const view = mount(managerSeason(seed))
      click('Jogar rodada 1')
      click(/rápido/)
      // Before the first minute nothing was shown, so nothing tapped.
      expect(harness.impact).not.toHaveBeenCalled()
      for (let step = 0; step < 4_000 && document.querySelector('.match-shell'); step++) {
        const resume = within(bar()!).queryByRole('button', { name: /Bola rolando/ })
        if (resume) fireEvent.click(resume)
        else tick(60)
      }
      expect(document.querySelector('.match-shell')).toBeNull()
      const goals = view.season().history[0].events
      const ours = goals.filter((goal) => goal.team === 'user').length
      const theirs = goals.length - ours
      const styles = harness.impact.mock.calls.map((call) => call[0])
      view.unmount()
      // One tap per goal, whoever scored.
      expect(styles.filter((style) => style === ImpactStyle.Heavy)).toHaveLength(ours)
      expect(styles.filter((style) => style === ImpactStyle.Medium)).toHaveLength(theirs)
      expect(styles).toHaveLength(goals.length)
      if (ours > 0 && theirs > 0) return
    }
    throw new Error('no manager match with a goal for each side')
  })

  it('opens the chooser of the dressing room as a sheet', () => {
    mount(managerSeason(21))
    fireEvent.click(document.querySelectorAll<HTMLElement>('.locker-room .locker-grid .slot-row')[2])
    const chooser = sheet()!
    expect(document.getElementById(chooser.getAttribute('aria-labelledby')!)?.textContent).toBe('Quem joga de ZAG 1?')
    expect(document.querySelector('.choice-overlay')).toBeNull()
    expect(harness.sheetOpen).toHaveBeenCalledExactlyOnceWith('lineup_player', 'season')
    nativeBack()
    expect(sheet()).toBeNull()
  })
})

// The club recap and the World Cup call-up of a long season: the player answers with one of the
// buttons of the dialog, and nothing else closes it.
describe('a dialog of the season that only its own buttons close', () => {
  const required = (shell: boolean) => render(createElement(AppShellProvider, { value: shell }, createElement(SeasonDialog, {
    sheet: 'club_recap', titleId: 'season-recap-title', ariaLabel: 'Balanço do clube', panelClassName: 'nag-box', closeOnBackdrop: false,
  } as ComponentProps<typeof SeasonDialog>, createElement('h2', { id: 'season-recap-title' }, 'BALANÇO DO CLUBE'), createElement('button', { type: 'button' }, 'Seguir'))))
  const hardwareBack = () => {
    const request = new Event(NATIVE_BACK_REQUEST, { cancelable: true })
    act(() => { window.dispatchEvent(request) })
    return request
  }

  it('holds the Back of the phone in the app shell: the sheet stays, and the Back goes no further', () => {
    required(true)
    expect(sheet()?.closest('.overlay-sheet-panel, .season-sheet')?.className).toContain('is-required')
    // App reads a request somebody answered as handled, and does not leave the campaign.
    expect(hardwareBack().defaultPrevented).toBe(true)
    expect(sheet()).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Seguir' }), { key: 'Escape' })
    expect(sheet()).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Seguir' })).toBeTruthy()
  })

  it('leaves the Back to App outside the shell, as it was', () => {
    required(false)
    expect(sheet()).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Balanço do clube' })).toBeTruthy()
    expect(hardwareBack().defaultPrevented).toBe(false)
    expect(screen.getByRole('dialog', { name: 'Balanço do clube' })).toBeTruthy()
  })
})

describe('outside the app shell', () => {
  it('draws the frame with its controls under the commentary: no segments, no bar, no haptic', () => {
    const seed = seedWithGoalsForBothSides()
    harness.impact.mockClear()
    page.scrollTo.mockClear()
    page.y = 836
    mount(chairmanSeason(seed), { shell: false })
    // The page scroll belongs to App (screenScroll.ts) there.
    expect(page.scrollTo).not.toHaveBeenCalled()
    click('Jogar rodada 1')
    expect(page.scrollTo).not.toHaveBeenCalled()

    const frame = document.querySelector<HTMLElement>('.season-main > .match-card.live.broadcast-edition')!
    expect(frame).toBeTruthy()
    expect([...frame.children].map((node) => node.className)).toEqual(['broadcast-pitch', 'broadcast-progress', 'commentary', 'season-actions'])
    const footer = within(frame.querySelector<HTMLElement>('.season-actions')!)
    expect(footer.getByRole('button', { name: /Pausar/ })).toBeTruthy()
    expect(footer.getByRole('button', { name: /Pular pro fim/ })).toBeTruthy()
    expect(footer.getByRole('button', { name: /rápido/ })).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tabpanel')).toBeNull()
    expect(bar()).toBeNull()
    expect(document.querySelector('.match-shell, .match-board, .pitch-map')).toBeNull()
    expect(document.querySelector('.season-layout')?.className).toBe('season-layout is-live')

    click(/rápido/)
    tick(120_000)
    expect(harness.impact).not.toHaveBeenCalled()
    expect(footer.getByRole('button', { name: /Continuar/ })).toBeTruthy()
  })

  it('keeps the skip question and the final paper as dialogs', () => {
    mount(chairmanSeason(11), { shell: false })
    click(/Direto ao fim/)
    const nag = document.querySelector<HTMLElement>('.final-overlay[role="dialog"]')!
    expect(nag.getAttribute('aria-label')).toBe('OLHA O AVISO!')
    expect(nag.querySelector(':scope > .nag-box > .nag-head')?.id).toBe('')
    expect(document.querySelector('.overlay-sheet')).toBeNull()
    click(/Pular mesmo assim/)
    expect(document.querySelector('.final-overlay > .final-paper.campaign-edition .final-headline')?.id).toBe('')
    expect(document.querySelector('.overlay-sheet')).toBeNull()
    expect(harness.sheetOpen).not.toHaveBeenCalled()
  })

  it('keeps the pause panel in the frame, with the substitute dialog', () => {
    harness.incidents = []
    mount(managerSeason(21), { shell: false })
    click('Jogar rodada 1')
    run(3)
    // The side column stays under a manager match, with no table of the shell.
    expect(document.querySelector('.season-side table.standings')).toBeTruthy()
    expect(document.querySelector('.match-table-under, .app-section')).toBeNull()
    click(/Intervalo técnico/)
    const frame = document.querySelector<HTMLElement>('.match-card.live.broadcast-edition')!
    const panel = frame.querySelector<HTMLElement>(':scope > .pause-panel')!
    expect([...panel.children].map((node) => node.className)).toEqual(['display', 'speed-row', 'locker-grid', 'season-actions'])
    expect(within(panel.querySelector<HTMLElement>('.season-actions')!).getByRole('button', { name: /Bola rolando/ })).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(bar()).toBeNull()
    expect(document.querySelector('.pitch-map')).toBeNull()

    fireEvent.click(panel.querySelectorAll<HTMLElement>('.locker-grid .slot-row')[9])
    const dialog = document.querySelector<HTMLElement>('.choice-overlay[role="dialog"]')!
    expect(dialog.getAttribute('aria-label')).toBe('Escolher substituto')
    expect(dialog.querySelector(':scope > .choice-box > h4')?.textContent).toBe('Quem joga de CA?')
    expect(frame.contains(dialog)).toBe(true)
    expect(document.querySelector('.overlay-sheet')).toBeNull()
    expect(harness.sheetOpen).not.toHaveBeenCalled()
  })
})
