// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { FORMATIONS } from '../src/engine/formations'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season, type ManagerConfig } from '../src/screens/Season'
import { POOLS, startSeason } from './harness'

const calls = vi.hoisted(() => ({
  loadPitch: vi.fn(), whistle: vi.fn(), roar: vi.fn(), card: vi.fn(), impact: vi.fn(async () => {}),
  finalMinute: 90, lateManagerGoal: false,
}))

vi.mock('../src/match3d/flag', () => ({
  match3dEnabled: () => import.meta.env.VITE_MATCH_3D === '1',
}))

vi.mock('../src/match3d/support', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/match3d/support')>()),
  isWebGLAvailable: () => true,
}))

vi.mock('../src/components/MatchPitch3D', async () => {
  calls.loadPitch()
  throw new Error('3D chunk unavailable')
})

vi.mock('../src/engine/liveMatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/engine/liveMatch')>()),
  simulateSegment: (...args: Parameters<typeof import('../src/engine/liveMatch').simulateSegment>) => {
    if (!calls.lateManagerGoal) return { goals: [{ minute: 1, team: 'user', scorer: 'Opening Goal' }], incidents: [] }
    const toMinute = args[6]
    return { goals: toMinute === 90 ? [{ minute: 90, team: 'user', scorer: 'Late Manager Goal' }] : [], incidents: [] }
  },
}))

vi.mock('../src/engine/roster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/engine/roster')>()),
  generateMatchIncidents: () => [],
}))

vi.mock('../src/engine/season', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/season')>()
  return {
    ...actual,
    playLeagueRound: (...args: Parameters<typeof actual.playLeagueRound>) => {
      const match = actual.playLeagueRound(...args)
      if (!match) return match
      return {
        ...match,
        et: calls.finalMinute === 120 ? { us: 1, them: 0 } : undefined,
        events: [{ minute: calls.finalMinute, team: 'user', scorer: 'Late Goal' }],
        incidents: [{ minute: calls.finalMinute, icon: '🟨', text: 'Late Booking' }],
      }
    },
  }
})

vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => true,
  toggleSound: () => true,
  playCardWhistle: calls.card,
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: calls.whistle,
  playGoalRoar: calls.roar,
  playInjuryMurmur: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  playSiren: vi.fn(),
}))
vi.mock('../src/nativeFeedback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeFeedback')>()),
  nativeImpact: calls.impact,
}))

const formation = FORMATIONS.find((entry) => entry.id === '4-3-3')!
const manager: ManagerConfig = {
  initialFormationId: formation.id,
  style: 'balanced',
  roster: formation.slots.map((slot, index) => ({
    name: `Player ${index}`, pos: [slot.pos], overall: 82, club: 'Fixture', year: 2000,
    squadId: 'fixture', yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
  })),
}

function kickOff(options: { withManager?: boolean; shell?: boolean } = {}) {
  const { s, rng } = startSeason('roundRobin', 'english', POOLS.english(), 21, 0)!
  const config: GameConfig = {
    league: 'english', mode: 'roundRobin', formationId: formation.id, style: 'balanced', teamName: 'TEST XI',
    encyclopedia: false, manager: Boolean(options.withManager), stars: false, seed: 21,
  }
  const view = render(
    <AppShellProvider value={Boolean(options.shell)}>
      <Season season={s} config={config} picks={[]} teamName={config.teamName} encyclopedia={false} rng={rng}
        manager={options.withManager ? manager : undefined}
        initialLineup={options.withManager ? formation.slots.map((_, index) => index) : undefined}
        onChange={() => {}} onHome={() => {}} onRematch={() => {}} />
    </AppShellProvider>,
  )
  const play = screen.getByRole<HTMLButtonElement>('button', { name: /^Play round 1/ })
  expect(play.disabled).toBe(false)
  fireEvent.click(play)
  return view
}

beforeEach(() => {
  localStorage.clear()
  setLang('en')
  calls.finalMinute = 90
  calls.lateManagerGoal = false
  vi.clearAllMocks()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it.each([90, 120])('gives the fan radio whistle priority at minute %i and still delivers goal feedback with 3D off', async (minute) => {
  calls.finalMinute = minute
  vi.stubEnv('VITE_MATCH_3D', '0')
  vi.useFakeTimers()
  kickOff({ shell: true })
  calls.impact.mockClear()

  const regulationHold = minute === 120 ? 4 * 240 : 0
  await act(async () => { await vi.advanceTimersByTimeAsync(minute * 240 + regulationHold) })

  expect(calls.whistle).toHaveBeenCalledTimes(minute === 120 ? 2 : 1)
  expect(calls.roar).not.toHaveBeenCalled()
  expect(calls.card).not.toHaveBeenCalled()
  expect(calls.impact).toHaveBeenCalledWith('HEAVY')
  expect(screen.getByText(/Late Goal/)).toBeTruthy()
  expect(calls.loadPitch).not.toHaveBeenCalled()
})

it('gives the Manager ticker final whistle priority over a 90th-minute goal sound and keeps the haptic with 3D off', async () => {
  calls.lateManagerGoal = true
  vi.stubEnv('VITE_MATCH_3D', '0')
  vi.useFakeTimers()
  kickOff({ withManager: true, shell: true })
  await act(async () => { await vi.advanceTimersByTimeAsync(45 * 240) })
  fireEvent.click(screen.getByRole('button', { name: /Play on/ }))
  calls.impact.mockClear()
  await act(async () => { await vi.advanceTimersByTimeAsync(45 * 240) })

  expect(calls.whistle).toHaveBeenCalledOnce()
  expect(calls.roar).not.toHaveBeenCalled()
  expect(calls.impact).toHaveBeenCalledWith('HEAVY')
  expect(calls.loadPitch).not.toHaveBeenCalled()
})

it('keeps the Manager scoreboard, commentary and clock after the 3D import rejects', async () => {
  vi.stubEnv('VITE_MATCH_3D', '1')
  const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { container } = kickOff({ withManager: true })
  expect(screen.getByRole('button', { name: 'Radio', exact: true }).getAttribute('aria-pressed')).toBe('true')
  expect(calls.loadPitch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '3D', exact: true }))

  await waitFor(() => expect(consoleWarn).toHaveBeenCalledWith(
    '[match-3d] Could not load the pitch scene. Continuing on radio.', expect.any(Error),
  ))
  expect(await screen.findByText("Couldn't load the 3D. Reload the page after the match to try again.")).toBeTruthy()
  expect(screen.queryByRole('button', { name: '3D', exact: true })).toBeNull()
  expect(calls.loadPitch).toHaveBeenCalledOnce()
  await waitFor(() => expect(screen.getByText(/Opening Goal/)).toBeTruthy())
  expect(container.querySelector('.score')?.textContent).toMatch(/^(1 × 0|0 × 1)$/)
  await waitFor(() => {
    const clock = container.querySelector('.round-label .mono')?.textContent ?? ''
    expect(Number.parseInt(clock, 10)).toBeGreaterThanOrEqual(2)
  }, { timeout: 4000 })
})
