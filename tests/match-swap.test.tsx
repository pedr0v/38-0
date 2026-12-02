// @vitest-environment jsdom
//
// "Drag to swap" between players already on the pitch, in manager mode: on the pitch map of the
// Escalação segment (app shell), on the slot rows of the pause panel (site) and on the rows of the
// dressing room (both). It is the "on the pitch" list of the substitute dialog as a gesture: no
// substitution is spent, and the rest of the match is simulated again with the new line-up. The
// gesture itself is covered in tests/slot-swap.test.tsx, its rules in tests/pitch-swap.test.ts.
import './dom-setup'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  sheetOpen: vi.fn(),
  // The incidents of the next manager match (an injury is what forces a substitution).
  incidents: [] as unknown[],
  // Every segment of a match the screen asked the engine for: [from, to, the XI it was played with].
  segments: [] as { from: number; to: number; xi: { pos: string; name: string }[] }[],
}))

vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: harness.sheetOpen,
}))
vi.mock('../src/engine/roster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/roster')>()
  return {
    ...actual,
    generateMatchIncidents: () => harness.incidents as ReturnType<typeof actual.generateMatchIncidents>,
  }
})
vi.mock('../src/engine/liveMatch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/liveMatch')>()
  return {
    ...actual,
    simulateSegment: (...args: Parameters<typeof actual.simulateSegment>) => {
      harness.segments.push({ from: args[5], to: args[6], xi: args[3].map((entry) => ({ pos: entry.pos, name: entry.name })) })
      return actual.simulateSegment(...args)
    },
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
import { LockerRoom } from '../src/components/LockerRoom'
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
import { buildUser, fieldFor, POOLS } from './harness'

const F433 = FORMATIONS.find((formation) => formation.id === '4-3-3')!
// 0 GOL · 1 LD · 2 ZAG 1 · 3 ZAG 2 · 4 LE · 5 VOL · 6 MEI 1 · 7 MEI 2 · 8 PD · 9 CA · 10 PE
const noop = () => {}
const mouse = { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 }

// jsdom has no layout: the tests say which element is under the pointer.
let under: Element | null = null

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  harness.sheetOpen.mockClear()
  harness.incidents = []
  harness.segments = []
  under = null
  document.elementFromPoint = () => under
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

const config: GameConfig = {
  league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
  encyclopedia: false, manager: true, stars: false, seed: 77,
}

// A squad of 26 (two real squads) and the line-up the assistant picks for it.
function squad() {
  const pool = POOLS.english()
  const squads = [...pool].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 2)
  const roster: RosterPlayer[] = squads.flatMap((source) => source.players.slice(0, 13).map((player) => ({
    name: `${player.name} ${source.year}`,
    pos: [...player.pos],
    overall: player.overall,
    club: source.club,
    year: source.year,
    squadId: source.id,
    yellowCards: 0,
    suspendedGames: 0,
    injuredGames: 0,
    fatigue: 0,
  })))
  return { pool, roster, lineup: autoPickLineup(roster, F433) }
}

function mountMatch(shell: boolean) {
  const { pool, roster, lineup } = squad()
  const rng = mulberry32(21)
  const xi = lineupToXI(roster, lineup, F433)
  const need = MODE_CONFIG.roundRobin.teams - 1
  const opponents = fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((source) => ({ team: squadToTeam(source), xi: xiEntries(source) }))
  let current: SeasonState = createSeason('roundRobin', 'english', buildUser(xi), xi, opponents, rng)
  const tree = () => createElement(AppShellProvider, { value: shell }, createElement(Season, {
    season: current,
    config,
    picks: [] as PickedPlayer[],
    teamName: 'TEST XI',
    encyclopedia: false,
    manager: { roster, style: 'balanced' as const, initialFormationId: '4-3-3' },
    initialLineup: lineup,
    rng,
    onChange: (next: SeasonState) => { current = next; view.rerender(tree()) },
    onHome: noop,
    onRematch: noop,
  }))
  const view = render(tree())
  return { roster, lineup, name: (slot: number) => roster[lineup[slot]!].name }
}

// One render per tick of the clock, as in a browser.
const run = (ticks: number) => { for (let i = 0; i < ticks; i++) act(() => { vi.advanceTimersByTime(240) }) }
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const sheet = () => document.querySelector<HTMLElement>('.overlay-sheet [role="dialog"]')
const subsLeft = () => document.querySelector('.pause-panel > .display')?.textContent?.match(/(\d+) substitui/)?.[1]

function kickOffAndPause() {
  fireEvent.click(button('Jogar rodada 1'))
  run(3)
  fireEvent.click(button(/Intervalo técnico/))
}

// A mouse drag of `from` dropped on `to`.
function drag(from: Element, to: Element | null) {
  fireEvent.pointerDown(from, { ...mouse, clientX: 100, clientY: 100 })
  under = to
  fireEvent.pointerMove(window, { ...mouse, clientX: 40, clientY: 160 })
  const held = from.className
  fireEvent.pointerUp(window, { ...mouse, clientX: 40, clientY: 160 })
  under = null
  return held
}

describe('the pitch map of a stopped match (app shell)', () => {
  const pitchSlot = (label: string) => document.querySelector<HTMLElement>(`#match-panel-lineup .pitch-panel [aria-label^="${label}:"]`)!
  const onPitch = () => [...document.querySelectorAll('#match-panel-lineup .pitch-panel .pitch-slot.is-filled')].map((node) => node.getAttribute('aria-label'))

  it('swaps two players by a drag, spends no substitution and plays the rest with the new line-up', () => {
    const match = mountMatch(true)
    kickOffAndPause()
    expect(harness.segments.map((segment) => [segment.from, segment.to])).toEqual([[0, 45]])
    const before = subsLeft()
    expect(before).toBeTruthy()
    expect(pitchSlot('LD').getAttribute('aria-label')).toBe(`LD: ${match.name(1)}`)
    expect(pitchSlot('LE').getAttribute('aria-label')).toBe(`LE: ${match.name(4)}`)

    const held = drag(pitchSlot('LD'), pitchSlot('LE'))
    expect(held).toContain('is-swap-dragging')
    expect(pitchSlot('LD').getAttribute('aria-label')).toBe(`LD: ${match.name(4)}`)
    expect(pitchSlot('LE').getAttribute('aria-label')).toBe(`LE: ${match.name(1)}`)
    // Both are still on the pitch, nobody came from the bench, and no substitution was spent.
    expect(onPitch()).toHaveLength(11)
    expect(subsLeft()).toBe(before)
    expect(sheet()).toBeNull()
    // The list under the map tells the same line-up.
    const rows = [...document.querySelectorAll('#match-panel-lineup .locker-grid .slot-row .slot-name')].map((node) => node.textContent?.trim())
    expect(rows[1]).toContain(match.name(4))
    expect(rows[4]).toContain(match.name(1))

    // The match is marked to be played again from this minute: the engine gets the new line-up.
    fireEvent.click(button(/Bola rolando/))
    expect(harness.segments).toHaveLength(2)
    const again = harness.segments[1]
    expect([again.from, again.to]).toEqual([3, 45])
    expect(again.xi[1]).toEqual({ pos: 'LD', name: match.name(4) })
    expect(again.xi[4]).toEqual({ pos: 'LE', name: match.name(1) })
  })

  it('plays on with the first simulation when nothing was moved', () => {
    mountMatch(true)
    kickOffAndPause()
    fireEvent.click(button(/Bola rolando/))
    expect(harness.segments.map((segment) => [segment.from, segment.to])).toEqual([[0, 45]])
  })

  it('moves a player by two taps, out of position included', () => {
    const match = mountMatch(true)
    kickOffAndPause()
    const before = subsLeft()
    fireEvent.click(pitchSlot('CA'))
    expect(pitchSlot('CA').getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('#match-panel-lineup .pitch-map-hint')?.textContent).toContain('toque na posição de destino')
    expect(pitchSlot('GOL').className).toContain('is-swap-target')
    fireEvent.click(pitchSlot('GOL'))
    expect(pitchSlot('GOL').getAttribute('aria-label')).toBe(`GOL: ${match.name(9)}`)
    expect(pitchSlot('CA').getAttribute('aria-label')).toBe(`CA: ${match.name(0)}`)
    expect(pitchSlot('CA').getAttribute('aria-pressed')).toBe('false')
    expect(subsLeft()).toBe(before)
    expect(sheet()).toBeNull()
  })

  it('keeps the bench one tap away from the picked player: "Substituir" opens his sheet', () => {
    const match = mountMatch(true)
    kickOffAndPause()
    expect(screen.queryByRole('button', { name: /Substituir/ })).toBeNull()
    fireEvent.click(pitchSlot('MEI 1'))
    const substitute = button(/Substituir/)
    expect(substitute.textContent).toContain(match.name(6))
    fireEvent.click(substitute)
    expect(document.getElementById(sheet()!.getAttribute('aria-labelledby')!)?.textContent).toBe('Quem joga de MEI 1?')
    expect(harness.sheetOpen).toHaveBeenCalledExactlyOnceWith('substitute', 'season')
    // The pick is let go: the sheet took over.
    expect(pitchSlot('MEI 1').getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button', { name: /Substituir/ })).toBeNull()

    // The last row of the sheet is the bench: that one does spend a substitution.
    const before = Number(subsLeft())
    const choices = sheet()!.querySelectorAll<HTMLElement>('.choice-list .slot-row')
    fireEvent.click(choices[choices.length - 1])
    expect(sheet()).toBeNull()
    expect(Number(subsLeft())).toBe(before - 1)
    expect(pitchSlot('MEI 1').getAttribute('aria-label')).not.toBe(`MEI 1: ${match.name(6)}`)
  })

  it('locks the slot of a player who must leave: it cannot be dragged, picked or dropped on', () => {
    const { roster, lineup } = squad()
    harness.incidents = [{ minute: 2, icon: '🚑', text: 'Lesão', injuredIdx: lineup[9]! }]
    const match = mountMatch(true)
    fireEvent.click(button('Jogar rodada 1'))
    run(12)
    expect(document.querySelector('#match-panel-lineup .lineup-warning')?.textContent).toContain('Lesão em campo')
    const injured = pitchSlot('CA')
    expect(injured.className).toContain('is-alert')
    expect(injured.className).not.toContain('is-swap-movable')
    expect(pitchSlot('PD').className).toContain('is-swap-movable')

    // Dragging him goes nowhere.
    expect(drag(injured, pitchSlot('PD'))).not.toContain('is-swap-dragging')
    expect(pitchSlot('CA').getAttribute('aria-label')).toBe(`CA: ${roster[lineup[9]!].name}`)
    // Dropping another player on him is refused.
    fireEvent.pointerDown(pitchSlot('PD'), { ...mouse, clientX: 100, clientY: 100 })
    under = pitchSlot('CA')
    fireEvent.pointerMove(window, { ...mouse, clientX: 40, clientY: 160 })
    expect(pitchSlot('PD').className).toContain('is-swap-dragging')
    expect(pitchSlot('CA').className).toContain('is-swap-refused')
    expect(pitchSlot('CA').className).not.toContain('is-swap-over')
    fireEvent.pointerUp(window, { ...mouse, clientX: 40, clientY: 160 })
    under = null
    expect(pitchSlot('CA').getAttribute('aria-label')).toBe(`CA: ${match.name(9)}`)
    expect(pitchSlot('PD').getAttribute('aria-label')).toBe(`PD: ${match.name(8)}`)
    // The forced substitution is still to be made.
    expect((button(/Bola rolando/) as HTMLButtonElement).disabled).toBe(true)
    expect(button(/Tocar com um a menos/)).toBeTruthy()

    // A tap on him is no pick: it opens the substitute sheet of his slot.
    act(() => { vi.advanceTimersByTime(600) }) // past the click the drag swallowed
    fireEvent.click(pitchSlot('CA'))
    expect(document.getElementById(sheet()!.getAttribute('aria-labelledby')!)?.textContent).toBe('Quem joga de CA?')
  })

  it('moves nothing while the ball is rolling', () => {
    const match = mountMatch(true)
    fireEvent.click(button('Jogar rodada 1'))
    run(3)
    fireEvent.click(screen.getByRole('tab', { name: 'Escalação' }))
    const panel = document.getElementById('match-panel-lineup')!
    expect(within(panel).queryAllByRole('button')).toHaveLength(0)
    expect(panel.querySelector('[data-swap-slot]')).toBeNull()
    expect(panel.querySelector('.is-swap-movable')).toBeNull()
    expect(drag(pitchSlot('LD'), pitchSlot('LE'))).not.toContain('is-swap-dragging')
    fireEvent.click(pitchSlot('LD'))
    expect(pitchSlot('LD').getAttribute('aria-label')).toBe(`LD: ${match.name(1)}`)
    expect(pitchSlot('LE').getAttribute('aria-label')).toBe(`LE: ${match.name(4)}`)
    expect(sheet()).toBeNull()
  })
})

describe('the slot rows of a stopped match (site)', () => {
  const rows = () => [...document.querySelectorAll<HTMLElement>('.pause-panel .locker-grid .slot-row')]
  const names = () => rows().map((row) => row.querySelector('.slot-name')?.textContent?.trim())

  it('swaps two rows by a drag, spends no substitution and plays the rest with the new line-up', () => {
    const match = mountMatch(false)
    kickOffAndPause()
    const before = subsLeft()
    expect(rows()).toHaveLength(11)
    expect(rows().every((row) => row.className.includes('is-swap-movable'))).toBe(true)

    const held = drag(rows()[2], rows()[9])
    expect(held).toContain('is-swap-dragging')
    expect(names()[2]).toContain(match.name(9))
    expect(names()[9]).toContain(match.name(2))
    expect(subsLeft()).toBe(before)
    // The release of a drag is not a click on the row.
    fireEvent.click(rows()[2])
    expect(document.querySelector('.choice-overlay')).toBeNull()

    fireEvent.click(button(/Bola rolando/))
    expect(harness.segments.map((segment) => [segment.from, segment.to])).toEqual([[0, 45], [3, 45]])
    expect(harness.segments[1].xi[2]).toEqual({ pos: 'ZAG', name: match.name(9) })
    expect(harness.segments[1].xi[9]).toEqual({ pos: 'CA', name: match.name(2) })
  })

  it('still opens the substitute dialog on a click of a row', () => {
    mountMatch(false)
    kickOffAndPause()
    fireEvent.click(rows()[5])
    const dialog = document.querySelector<HTMLElement>('.choice-overlay[role="dialog"]')!
    expect(dialog.querySelector('h4')?.textContent).toBe('Quem joga de VOL?')
    expect(document.querySelector('.overlay-sheet')).toBeNull()
    expect(harness.sheetOpen).not.toHaveBeenCalled()
  })

  it('locks the row of a player who must leave', () => {
    const { lineup } = squad()
    harness.incidents = [{ minute: 2, icon: '🚑', text: 'Lesão', injuredIdx: lineup[9]! }]
    const match = mountMatch(false)
    fireEvent.click(button('Jogar rodada 1'))
    run(12)
    expect(rows()[9].className).toContain('slot-alert')
    expect(rows()[9].className).not.toContain('is-swap-movable')
    expect(drag(rows()[9], rows()[8])).not.toContain('is-swap-dragging')
    expect(drag(rows()[8], rows()[9])).toContain('is-swap-dragging')
    expect(names()[9]).toContain(match.name(9))
    expect(names()[8]).toContain(match.name(8))
    expect((button(/Bola rolando/) as HTMLButtonElement).disabled).toBe(true)
  })

  it('has no row to drag while the ball is rolling', () => {
    mountMatch(false)
    fireEvent.click(button('Jogar rodada 1'))
    run(3)
    expect(document.querySelector('.pause-panel')).toBeNull()
    expect(document.querySelector('[data-swap-slot]')).toBeNull()
  })
})

describe('the dressing room', () => {
  function Room({ roster, first, onLineup, shell = false }: { roster: RosterPlayer[]; first: (number | null)[]; onLineup: (next: (number | null)[]) => void; shell?: boolean }) {
    const [lineup, setLineup] = useState(first)
    return createElement(AppShellProvider, { value: shell }, createElement(LockerRoom, {
      roster,
      formation: F433,
      lineup,
      encyclopedia: false,
      onFormation: noop,
      onLineup: (next: (number | null)[]) => { onLineup(next); setLineup(next) },
    }))
  }
  const rows = () => [...document.querySelectorAll<HTMLElement>('.locker-room .locker-grid .slot-row')]
  const hint = () => document.querySelector('.locker-room .locker-swap-hint')

  it('swaps two rows by a drag through onLineup, and says so under the grid', () => {
    const { roster, lineup } = squad()
    const onLineup = vi.fn()
    render(createElement(Room, { roster, first: lineup, onLineup }))
    expect(hint()?.textContent).toBe('Segure e arraste um jogador para trocar de posição.')
    expect(hint()?.previousElementSibling?.className).toBe('locker-grid')

    expect(drag(rows()[1], rows()[10])).toContain('is-swap-dragging')
    const swapped = [...lineup]
    swapped[1] = lineup[10]
    swapped[10] = lineup[1]
    expect(onLineup).toHaveBeenCalledExactlyOnceWith(swapped)
    expect(rows()[1].textContent).toContain(roster[lineup[10]!].name)
    expect(rows()[10].textContent).toContain(roster[lineup[1]!].name)
    // The release of the drag opened nothing; a click still opens the chooser.
    fireEvent.click(rows()[1])
    expect(document.querySelector('.choice-overlay')).toBeNull()
    act(() => { vi.advanceTimersByTime(600) })
    fireEvent.click(rows()[1])
    expect(document.querySelector('.choice-overlay[role="dialog"] h4')?.textContent).toBe('Quem joga de LD?')
  })

  it('moves a player into an open slot', () => {
    const { roster, lineup } = squad()
    const onLineup = vi.fn()
    const first = lineup.map((value, slot) => (slot === 7 ? null : value))
    render(createElement(Room, { roster, first, onLineup }))
    expect(rows()[7].className).not.toContain('is-swap-movable')
    drag(rows()[6], rows()[7])
    const moved = [...first]
    moved[7] = first[6]
    moved[6] = null
    expect(onLineup).toHaveBeenCalledExactlyOnceWith(moved)
  })

  it('locks the row of a player who cannot play', () => {
    const { roster, lineup } = squad()
    roster[lineup[3]!].injuredGames = 2
    const onLineup = vi.fn()
    render(createElement(Room, { roster, first: lineup, onLineup }))
    expect(rows()[3].className).toContain('slot-alert')
    expect(rows()[3].className).not.toContain('is-swap-movable')
    expect(drag(rows()[3], rows()[2])).not.toContain('is-swap-dragging')
    expect(drag(rows()[2], rows()[3])).toContain('is-swap-dragging')
    expect(onLineup).not.toHaveBeenCalled()
    // His own button still takes him out of the line-up.
    act(() => { vi.advanceTimersByTime(600) }) // past the click the drag swallowed
    fireEvent.click(within(rows()[3]).getByTitle('Tirar da escalação'))
    expect(onLineup).toHaveBeenCalledExactlyOnceWith(lineup.map((value, slot) => (slot === 3 ? null : value)))
  })

  it('gives no hint when no row can move', () => {
    const { roster, lineup } = squad()
    render(createElement(Room, { roster, first: lineup.map(() => null), onLineup: noop }))
    expect(hint()).toBeNull()
    expect(document.querySelector('.is-swap-movable')).toBeNull()
  })

  it('takes the same drag in the app shell', () => {
    const { roster, lineup } = squad()
    const onLineup = vi.fn()
    render(createElement(Room, { roster, first: lineup, onLineup, shell: true }))
    expect(hint()).toBeTruthy()
    drag(rows()[8], rows()[10])
    const swapped = [...lineup]
    swapped[8] = lineup[10]
    swapped[10] = lineup[8]
    expect(onLineup).toHaveBeenCalledExactlyOnceWith(swapped)
  })
})
