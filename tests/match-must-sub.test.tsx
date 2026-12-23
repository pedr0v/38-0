// @vitest-environment jsdom
//
// The substitute dialog of a manager match stopped by a forced substitution (an injury on the
// pitch, or the keeper taken away by the police): the player who must leave stays in his slot
// until the bench replaces him or the team plays a man down. The "on the pitch, switches position"
// list of the dialog must not move him: moving him away from his slot dropped the forced
// substitution (the match played on with him), and moving him into another slot left the forced
// substitution pointing at a healthy player, who then went off instead.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  // The incidents of the next manager match (an injury or an arrest forces a substitution).
  incidents: [] as unknown[],
  // The roster index the police take away when the incidents are drawn (as the engine does).
  arrested: null as number | null,
  // Every segment the screen asked the engine for, with the XI it was played with.
  segments: [] as { from: number; to: number; xi: string[] }[],
}))

vi.mock('../src/engine/roster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/roster')>()
  return {
    ...actual,
    generateMatchIncidents: (roster: RosterPlayer[]) => {
      if (harness.arrested !== null) roster[harness.arrested].suspendedGames = 99
      return harness.incidents as ReturnType<typeof actual.generateMatchIncidents>
    },
  }
})
vi.mock('../src/engine/liveMatch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/liveMatch')>()
  return {
    ...actual,
    simulateSegment: (...args: Parameters<typeof actual.simulateSegment>) => {
      harness.segments.push({ from: args[5], to: args[6], xi: args[3].map((entry) => entry.name) })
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

import { splitPots, type PickedPlayer } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32, shuffle } from '../src/engine/rng'
import { autoPickLineup, lineupToXI, type RosterPlayer } from '../src/engine/roster'
import { createSeason, type SeasonState } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { LANGS, setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { noticeDisplayText } from '../src/storedNames'
import { buildUser, fieldFor, POOLS } from './harness'

const F433 = FORMATIONS.find((formation) => formation.id === '4-3-3')!
// 0 GOL · 1 LD · 2 ZAG 1 · 3 ZAG 2 · 4 LE · 5 VOL · 6 MEI 1 · 7 MEI 2 · 8 PD · 9 CA · 10 PE
const GOL = 0
const LD = 1
const PD = 8
const CA = 9
const noop = () => {}

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  harness.incidents = []
  harness.arrested = null
  harness.segments = []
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

// A manager match whose `slot` player must leave at minute 2 (`kind`: an injury or an arrest),
// stopped there. With `pauseFirst` the caller has set the incidents, and the match is stopped by
// the manager at minute 1 instead.
function stoppedByForcedSub(slot: number, kind: 'injury' | 'arrest' = 'injury', { pauseFirst = false } = {}) {
  const { pool, roster, lineup } = squad()
  const out = lineup[slot]!
  if (!pauseFirst) {
    harness.incidents = [kind === 'injury'
      ? { minute: 2, icon: '🚑', text: 'Lesão', injuredIdx: out }
      : { minute: 2, icon: '🚔', text: 'Preso', arrestedIdx: out }]
  }
  // The arrest is told as the keeper's: the screen reads it from his suspension, set at the draw.
  if (kind === 'arrest') harness.arrested = out
  const rng = mulberry32(21)
  const xi = lineupToXI(roster, lineup, F433)
  const need = MODE_CONFIG.roundRobin.teams - 1
  const opponents = fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((source) => ({ team: squadToTeam(source), xi: xiEntries(source) }))
  let current: SeasonState = createSeason('roundRobin', 'english', buildUser(xi), xi, opponents, rng)
  const tree = () => createElement(Season, {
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
  })
  const view = render(tree())
  fireEvent.click(button('Jogar rodada 1'))
  if (pauseFirst) {
    for (let i = 0; i < 3; i++) act(() => { vi.advanceTimersByTime(240) })
    fireEvent.click(button(/Intervalo técnico/))
  } else {
    untilForcedSub(kind === 'injury' ? 'Lesão em campo' : 'PRESO em campo')
  }
  return { roster, lineup, name: (s: number) => roster[lineup[s]!].name, outName: roster[out].name, season: () => current }
}

// One render per tick of the clock, as in a browser, until the match stops for a forced substitution.
function untilForcedSub(warning: string) {
  for (let i = 0; i < 400 && !document.querySelector('.pause-panel .slot-alert'); i++) {
    act(() => { vi.advanceTimersByTime(240) })
  }
  expect(document.querySelector('.pause-panel .lineup-warning')?.textContent).toContain(warning)
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const rows = () => [...document.querySelectorAll<HTMLElement>('.pause-panel .locker-grid .slot-row')]
const rowName = (slot: number) => rows()[slot].querySelector('.slot-name')?.textContent?.trim() ?? ''
const dialog = () => document.querySelector<HTMLElement>('.choice-overlay[role="dialog"]')
const choices = () => [...dialog()!.querySelectorAll<HTMLElement>('.choice-list .slot-row')]
// The "on the pitch" rows (a free position swap) and the bench rows (a substitution).
const onPitchChoices = () => choices().filter((row) => row.querySelector('.already-on'))
const benchChoices = () => choices().filter((row) => !row.querySelector('.already-on'))
const choiceName = (row: HTMLElement) => {
  const name = row.querySelector('.slot-name')!.cloneNode(true) as HTMLElement
  name.querySelector('.already-on')?.remove()
  return (name.textContent ?? '').replace('↔', '').replace('💤', '').trim()
}
const dialogManDown = () => [...dialog()!.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === 'Tocar com um a menos') ?? null
const dialogNote = () => dialog()!.querySelector('.bracket-note')?.textContent ?? null
const subsLeft = () => Number(document.querySelector('.pause-panel > .display')?.textContent?.match(/(\d+) substitui/)?.[1])
const playOn = () => button(/Bola rolando/) as HTMLButtonElement
// The slot whose row carries the forced-substitution alert (none: -1).
const alertSlot = () => rows().findIndex((row) => row.className.includes('slot-alert'))

describe('the substitute dialog of a forced substitution', () => {
  it.each(['injury', 'arrest'] as const)('offers only the bench for the slot of the player who must leave (%s)', (kind) => {
    const slot = kind === 'injury' ? CA : GOL
    const match = stoppedByForcedSub(slot, kind)
    fireEvent.click(button(/Escolher substituto/))
    expect(dialog()?.querySelector('h4')?.textContent).toBe(`Quem joga de ${kind === 'injury' ? 'CA' : 'GOL'}?`)
    // Nobody on the pitch is offered: a swap would keep him on the pitch.
    expect(onPitchChoices().map(choiceName)).toEqual([])
    expect(benchChoices().length).toBeGreaterThan(0)
    expect(benchChoices().map(choiceName)).not.toContain(match.outName)
    // The other way out is in the dialog too.
    expect(dialogManDown()).not.toBeNull()
    expect(dialogNote()).toBeNull()
    // The same dialog opened from his row.
    fireEvent.keyDown(dialog()!, { key: 'Escape' })
    expect(dialog()).toBeNull()
    fireEvent.click(rows()[slot])
    expect(onPitchChoices()).toHaveLength(0)
    expect(benchChoices().length).toBeGreaterThan(0)
    // Still forced: the ball does not roll, and a man down is still on offer.
    expect(playOn().disabled).toBe(true)
    expect(alertSlot()).toBe(slot)
  })

  it('leaves the player who must leave out of the "on the pitch" list of every other slot', () => {
    const match = stoppedByForcedSub(CA)
    fireEvent.click(rows()[PD])
    expect(dialog()?.querySelector('h4')?.textContent).toBe('Quem joga de PD?')
    const offered = onPitchChoices().map(choiceName)
    expect(offered).not.toContain(match.outName)
    // Every other player on the pitch is still there: 11 minus PD himself minus the injured one.
    expect([...offered].sort()).toEqual(
      [0, 1, 2, 3, 4, 5, 6, 7, 10].map((slot) => match.name(slot)).sort(),
    )
    // The bench is there, and a man down belongs to the injured player's slot only.
    expect(benchChoices().length).toBeGreaterThan(0)
    expect(dialogManDown()).toBeNull()
  })

  it('still swaps two healthy players with the forced substitution pending, and keeps it on his slot', () => {
    const match = stoppedByForcedSub(CA)
    const before = subsLeft()
    fireEvent.click(rows()[PD])
    const ld = onPitchChoices().find((row) => choiceName(row) === match.name(LD))!
    fireEvent.click(ld)
    expect(dialog()).toBeNull()
    expect(rowName(PD)).toContain(match.name(LD))
    expect(rowName(LD)).toContain(match.name(PD))
    expect(subsLeft()).toBe(before)
    // The forced substitution did not move: still the injured player, still on CA.
    expect(alertSlot()).toBe(CA)
    expect(rowName(CA)).toContain(match.outName)
    expect(playOn().disabled).toBe(true)

    // A man down takes HIM off, not a healthy player.
    fireEvent.click(button(/Tocar com um a menos/))
    expect(alertSlot()).toBe(-1)
    expect(rowName(CA)).toContain('buraco no time')
    expect(rowName(PD)).toContain(match.name(LD))
    expect(rowName(LD)).toContain(match.name(PD))
    expect(playOn().disabled).toBe(false)
    fireEvent.click(playOn())
    const again = harness.segments.at(-1)!
    expect(again.xi).toHaveLength(10)
    expect(again.xi).not.toContain(match.outName)
    expect(again.xi).toContain(match.name(LD))
    expect(again.xi).toContain(match.name(PD))
  })

  it('settles it with a bench player on his slot, spending one substitution', () => {
    const match = stoppedByForcedSub(CA)
    const before = subsLeft()
    fireEvent.click(button(/Escolher substituto/))
    const bench = benchChoices()[0]
    const comesOn = choiceName(bench)
    fireEvent.click(bench)
    expect(dialog()).toBeNull()
    expect(subsLeft()).toBe(before - 1)
    expect(alertSlot()).toBe(-1)
    expect(rowName(CA)).toContain(comesOn)
    expect(rows().map((row) => row.textContent ?? '').join('|')).not.toContain(match.outName)
    expect(playOn().disabled).toBe(false)
    fireEvent.click(playOn())
    const again = harness.segments.at(-1)!
    expect(again.xi).toHaveLength(11)
    expect(again.xi).toContain(comesOn)
    expect(again.xi).not.toContain(match.outName)
  })

  it('plays a man down from the dialog of his slot', () => {
    const match = stoppedByForcedSub(CA)
    const before = subsLeft()
    fireEvent.click(rows()[CA])
    fireEvent.click(dialogManDown()!)
    expect(dialog()).toBeNull()
    expect(subsLeft()).toBe(before)
    expect(alertSlot()).toBe(-1)
    expect(rowName(CA)).toContain('buraco no time')
    expect(rows().map((row) => row.textContent ?? '').join('|')).not.toContain(match.outName)
    expect(playOn().disabled).toBe(false)
  })

  it('says a man down is all that is left when the substitutions are spent', () => {
    // Five substitutions in the first minutes, then the injury of the centre-forward at minute 20.
    const { lineup } = squad()
    harness.incidents = [{ minute: 20, icon: '🚑', text: 'Lesão', injuredIdx: lineup[CA]! }]
    const match = stoppedByForcedSub(CA, 'injury', { pauseFirst: true })
    for (const slot of [1, 2, 3, 4, 5]) {
      fireEvent.click(rows()[slot])
      fireEvent.click(benchChoices()[0])
    }
    expect(subsLeft()).toBe(0)
    fireEvent.click(playOn())
    untilForcedSub('Lesão em campo')
    expect(alertSlot()).toBe(CA)
    expect(rowName(CA)).toContain(match.outName)

    fireEvent.click(rows()[CA])
    expect(choices()).toHaveLength(0)
    expect(dialogNote()).toBe('Sem substituições restantes — só resta tocar com um a menos.')
    fireEvent.click(dialogManDown()!)
    expect(alertSlot()).toBe(-1)
    expect(rowName(CA)).toContain('buraco no time')
    // Any other slot still reshuffles the ones on the pitch.
    fireEvent.click(rows()[PD])
    expect(dialogNote()).toBe('Sem substituições restantes — só dá pra remanejar quem já está em campo.')
    expect(onPitchChoices().length).toBe(9)
  })
})

describe('the arrest of the keeper', () => {
  it('signs Marcelo Lomba at full time, with a notice that follows the language', () => {
    const stored = LANGS.map((lang) => {
      const { season } = stoppedByForcedSub(GOL, 'arrest')
      fireEvent.click(button(/Tocar com um a menos/))
      fireEvent.click(playOn())
      const skip = button(/Pular pro fim/)
      setLang(lang)
      fireEvent.click(skip)
      for (let i = 0; i < 10 && !season().history.length; i++) act(() => { vi.advanceTimersByTime(240) })
      cleanup()
      setLang('pt')
      return season().history[0].incidents!.find((notice) => notice.icon === '🧤')!.text
    })
    expect(stored[LANGS.indexOf('pt')]).toMatch(/^Marcelo Lomba chega/)
    for (const [index, lang] of LANGS.entries()) {
      setLang(lang)
      expect(stored.map(noticeDisplayText)).toEqual(LANGS.map(() => stored[index]))
    }
  })
})
