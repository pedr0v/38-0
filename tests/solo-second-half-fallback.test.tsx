// @vitest-environment jsdom
//
// A solo second half in 3D: at half-time the Manager match waits for the scene to kick it off. If
// the scene never confirms the kick-off within 10 s, the match falls back to the radio and goes on
// (Season.tsx, the `second-half-kickoff-timeout` effect). A kick-off in time, or a pitch out of view
// in the app shell, keeps the scene.
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createElement, useEffect } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  track: vi.fn(),
  viewer: vi.fn(),
}))

vi.mock('../src/match3d/flag', () => ({ match3dEnabled: () => true }))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackPosthogEvent: harness.track,
}))
// A quiet match: no goal and no incident, so nothing but the half-time stops the clock.
vi.mock('../src/engine/liveMatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/engine/liveMatch')>()),
  simulateSegment: () => ({ goals: [], incidents: [] }),
}))
vi.mock('../src/engine/roster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/engine/roster')>()),
  generateMatchIncidents: () => [],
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
// The scene reports itself ready for the match and otherwise does nothing: it never kicks off.
vi.mock('../src/components/MatchPitchViewer', () => ({
  MatchPitchViewer: (props: Parameters<typeof import('../src/components/MatchPitchViewer')['MatchPitchViewer']>[0]) => {
    const { matchKey, onStatusChange } = props
    harness.viewer(props)
    useEffect(() => {
      onStatusChange?.({ matchKey, replaying: false })
      return () => onStatusChange?.(null)
    }, [matchKey, onStatusChange])
    return <div data-testid="viewer">Viewer mounted</div>
  },
}))

import { AppShellProvider } from '../src/appShell'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { autoPickLineup, lineupToXI, type RosterPlayer } from '../src/engine/roster'
import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { POOLS } from './harness'

const KICKOFF_WAIT_MS = 10_000

beforeEach(() => {
  localStorage.clear()
  harness.track.mockClear()
  harness.viewer.mockClear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})
afterEach(async () => {
  vi.useRealTimers()
  await vi.dynamicImportSettled()
})

function start({ shell = false } = {}) {
  setLang('en')
  const pool = POOLS.english()
  const roster: RosterPlayer[] = pool.slice(0, 2).flatMap((squad) => squad.players.slice(0, 13).map((player) => ({
    name: `${player.name} ${squad.year}`, pos: [...player.pos], overall: player.overall,
    club: squad.club, year: squad.year, squadId: squad.id,
    yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
  })))
  const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
  const lineup = autoPickLineup(roster, formation)
  const xi = lineupToXI(roster, lineup, formation)
  const config: GameConfig = { league: 'english', mode: 'roundRobin', formationId: formation.id, style: 'balanced', teamName: 'Test FC', encyclopedia: false, manager: true, stars: false, seed: 77 }
  const rng = mulberry32(77)
  const { season } = buildSeasonFromConfig(config, buildUserTeam(config, xi), xi, rng, undefined, { pool: () => pool })
  const screenTree = createElement(Season, {
    season, config, picks: [], teamName: 'Test FC', encyclopedia: false,
    manager: { roster, style: 'balanced', initialFormationId: formation.id }, initialLineup: lineup,
    rng, onChange: () => {}, onHome: () => {}, onRematch: () => {},
  })
  render(createElement(AppShellProvider, { value: shell }, screenTree))
  fireEvent.click(screen.getByRole('button', { name: 'Play round 1' }))
}

const fallbacks = () => harness.track.mock.calls.filter(([event]) => event === 'match_3d_fallback')
const playOn = () => screen.queryByRole('button', { name: /Play on/ })

// On the radio, one tick of the clock at a time, until the match stops at half-time.
function playToHalfTime() {
  for (let i = 0; i < 400 && !playOn(); i++) act(() => { vi.advanceTimersByTime(240) })
  expect(document.querySelector('.pause-panel h4')?.textContent).toContain('HALF-TIME')
}

// Half-time on the radio, then the 3D chosen on the plays and the second half started. In the app
// shell half-time shows the line-up and "Play on" brings the plays back.
async function secondHalfIn3D({ shell = false } = {}) {
  playToHalfTime()
  if (shell) fireEvent.click(screen.getByRole('tab', { name: 'Plays' }))
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await act(async () => { await vi.dynamicImportSettled() })
  expect(screen.getByTestId('viewer')).toBeTruthy()
  fireEvent.click(playOn()!)
  expect(harness.viewer).toHaveBeenLastCalledWith(expect.objectContaining({ secondHalf: true }))
}

// The minute on the scoreboard.
function minute() {
  const label = [...document.querySelectorAll('span')].map((node) => node.textContent ?? '').find((text) => /^\d+′$/.test(text))
  return label === undefined ? null : Number.parseInt(label, 10)
}

function tick(ms: number) {
  act(() => { vi.advanceTimersByTime(ms) })
}

it('falls back to the radio once and plays on when the scene never kicks off the second half', async () => {
  start()
  await secondHalfIn3D()
  tick(KICKOFF_WAIT_MS - 1)
  // The match waits for the scene's kick-off.
  expect(minute()).toBe(45)
  expect(fallbacks()).toEqual([])
  expect(screen.getByTestId('viewer')).toBeTruthy()

  tick(1)
  expect(fallbacks()).toEqual([['match_3d_fallback', { mode: 'manager', reason: 'second-half-kickoff-timeout' }]])
  expect(screen.queryByTestId('viewer')).toBeNull()
  expect(screen.queryByRole('button', { name: '3D' })).toBeNull()

  // On the radio the second half plays on, to the final whistle, without another fallback.
  tick(10 * 240)
  expect(minute()).toBeGreaterThan(45)
  for (let i = 0; i < 400 && !screen.queryByRole('button', { name: 'Play round 2' }); i++) tick(240)
  expect(screen.getByRole('button', { name: 'Play round 2' })).toBeTruthy()
  expect(fallbacks()).toHaveLength(1)
})

it('keeps the scene when it kicks off the second half within 10 s', async () => {
  start()
  await secondHalfIn3D()
  tick(KICKOFF_WAIT_MS - 1000)
  expect(minute()).toBe(45)
  act(() => { harness.viewer.mock.lastCall![0].onSecondHalfKickoff!() })

  tick(KICKOFF_WAIT_MS)
  expect(fallbacks()).toEqual([])
  expect(screen.getByTestId('viewer')).toBeTruthy()
  expect(minute()).toBeGreaterThan(45)
})

it('never falls back while the pitch is out of view in the app shell', async () => {
  start({ shell: true })
  await secondHalfIn3D({ shell: true })
  fireEvent.click(screen.getByRole('tab', { name: 'Table' }))
  expect(screen.getByRole('tab', { name: 'Table' }).getAttribute('aria-selected')).toBe('true')

  // Out of view the match does not wait for the scene: the clock runs and the match goes on.
  tick(KICKOFF_WAIT_MS + 240)
  expect(fallbacks()).toEqual([])
  expect(minute()).toBeGreaterThan(45)
  expect(minute()).toBeLessThan(90)
  expect(screen.getByTestId('viewer')).toBeTruthy()
})
