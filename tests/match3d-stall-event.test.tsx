// @vitest-environment jsdom
//
// When the 3D scene never acts out a moment, the broadcast leaves it after 30 s and
// `match_3d_fallback` says which kind of moment was pending and whether the scene had just entered.
// The viewer is the real one. Its scene is a stand-in that reports itself ready, always has a replay
// to offer and acts out only what a test tells it to.
import './dom-setup'
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MatchIncident } from '../src/engine/roster'
import type { GoalEvent } from '../src/engine/season'

type SceneProps = Parameters<typeof import('../src/components/MatchPitch3D')['MatchPitch3D']>[0]

const harness = vi.hoisted(() => ({
  track: vi.fn(),
  scene: vi.fn(),
  events: [] as unknown[],
  incidents: [] as unknown[],
}))
vi.mock('../src/match3d/flag', () => ({ match3dEnabled: () => true }))
vi.mock('../src/analytics', async (original) => ({
  ...(await original<typeof import('../src/analytics')>()),
  trackPosthogEvent: harness.track,
}))
vi.mock('../src/engine/season', async (original) => {
  const season = await original<typeof import('../src/engine/season')>()
  return {
    ...season,
    playSeasonRound: (...args: Parameters<typeof season.playSeasonRound>) => {
      const match = season.playSeasonRound(...args)
      return match && Object.assign(match, { events: harness.events, incidents: harness.incidents })
    },
  }
})
vi.mock('../src/match3d/support', async (original) => ({
  ...(await original<typeof import('../src/match3d/support')>()),
  isWebGLAvailable: () => true,
}))
vi.mock('../src/components/MatchPitch3D', () => ({
  MatchPitch3D: (props: SceneProps) => {
    const { onReady, onReplayAvailable } = props
    harness.scene(props)
    useEffect(() => {
      onReady()
      onReplayAvailable(1)
    }, [onReady, onReplayAvailable])
    return <div data-testid="scene" />
  },
}))

import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { autoPickLineup, lineupToXI, type RosterPlayer } from '../src/engine/roster'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { broadcastProps, fixture } from './fixtures/multiplayer-3d/fixture'
import { POOLS } from './harness'

const TICK_MS = 240
const LIMIT_MS = 30_000

const goal: GoalEvent = { minute: 10, team: 'user', scorer: 'Alex' }
const call: MatchIncident = { minute: 10, icon: '⚪', text: 'Penalty', team: 'user', penalty: 'call', taker: 'Alex' }
const missed: MatchIncident = { ...call, minute: 11, icon: '🧤', text: 'Saved', penalty: 'missed' }
const booking: MatchIncident = { minute: 10, icon: '🟨', text: 'Alex booked', team: 'user' }

beforeEach(() => {
  localStorage.clear()
  setLang('en')
  harness.track.mockClear()
  harness.scene.mockClear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  await vi.dynamicImportSettled()
})

const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const scene = () => harness.scene.mock.lastCall![0] as SceneProps
const fallbacks = () => harness.track.mock.calls.filter(([event]) => event === 'match_3d_fallback').map(([, properties]) => properties)
async function enterScene() {
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await act(async () => { await vi.dynamicImportSettled() })
  expect(screen.getByTestId('scene')).toBeTruthy()
}

describe('in a room', () => {
  const match = {
    ...fixture, duration: 90,
    events: [{ minute: 50, team: 'home' as const, scorer: 'Alex' }],
    incidents: [
      { minute: 20, icon: '⚪', text: 'Penalty', team: 'home' as const, penalty: 'call' as const, taker: 'Alex' },
      { minute: 21, icon: '🧤', text: 'Saved', team: 'home' as const, penalty: 'missed' as const, taker: 'Alex' },
    ],
  }
  const at = (clock: number) => (
    <MultiplayerBroadcast {...broadcastProps} fixture={match} duration={90} clock={clock} clockLabel={`${clock}′`} score={{ home: clock >= 50 ? 1 : 0, away: 0 }} />
  )

  it.each([
    { pending: 'penalty-missed', entered: 20, stalled: 21, justEntered: true },
    { pending: 'penalty-call', entered: 17, stalled: 20, justEntered: true },
    { pending: 'penalty-call', entered: 16, stalled: 20, justEntered: false },
    { pending: 'goal', entered: 30, stalled: 50, justEntered: false },
  ])('names a pending $pending of a scene that entered at $entered′', async ({ pending, entered, stalled, justEntered }) => {
    const view = render(at(entered))
    await enterScene()
    view.rerender(at(stalled))
    tick(LIMIT_MS - 1)
    expect(fallbacks()).toEqual([])
    tick(1)
    expect(fallbacks()).toEqual([
      { mode: 'multiplayer', reason: 'presentation-stall', pending_moment: pending, scene_just_entered: justEntered },
    ])
    expect(screen.queryByTestId('scene')).toBeNull()
  })
})

describe('in a solo match', () => {
  function kickOff(events: GoalEvent[], incidents: MatchIncident[]) {
    harness.events = events
    harness.incidents = incidents
    const pool = POOLS.english()
    const roster: RosterPlayer[] = pool.slice(0, 2).flatMap((squad) => squad.players.slice(0, 13).map((player) => ({
      name: `${player.name} ${squad.year}`, pos: [...player.pos], overall: player.overall,
      club: squad.club, year: squad.year, squadId: squad.id,
      yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
    })))
    const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
    const lineup = autoPickLineup(roster, formation)
    const xi = lineupToXI(roster, lineup, formation)
    const config: GameConfig = { league: 'english', mode: 'season', formationId: formation.id, style: 'balanced', teamName: 'Test FC', encyclopedia: false, manager: false, stars: false, seed: 77 }
    const rng = mulberry32(77)
    const { season } = buildSeasonFromConfig(config, buildUserTeam(config, xi), xi, rng, undefined, { pool: () => pool })
    render(<Season season={season} config={config} picks={[]} teamName="Test FC" encyclopedia={false}
      initialLineup={lineup} rng={rng} onChange={() => {}} onHome={() => {}} onRematch={() => {}} />)
    play()
  }
  const play = () => fireEvent.click(document.querySelector('.season-actions .play-primary')!)
  const playTo = (minute: number) => { for (let played = 0; played < minute; played += 1) tick(TICK_MS) }

  it.each([
    { pending: 'goal', events: [goal], incidents: [] },
    { pending: 'penalty-call', events: [], incidents: [call, missed] },
    { pending: 'foul', events: [], incidents: [booking] },
  ])('names a pending $pending', async ({ pending, events, incidents }) => {
    kickOff(events, incidents)
    await enterScene()
    playTo(9)
    tick(LIMIT_MS + 2 * TICK_MS)
    expect(fallbacks()).toEqual([
      { mode: 'campaign', reason: 'presentation-stall', pending_moment: pending, scene_just_entered: false },
    ])
    expect(screen.queryByTestId('scene')).toBeNull()
  })

  it('names the miss, not the call the scene acted out before it', async () => {
    kickOff([], [call, missed])
    await enterScene()
    playTo(10)
    act(() => scene().onPenalty!(scene().nextPenalty!))
    for (let waited = 0; waited < 20 && scene().nextPenalty?.kind !== 'missed'; waited += 1) tick(TICK_MS)
    tick(LIMIT_MS + 10 * TICK_MS)
    expect(fallbacks()).toEqual([
      { mode: 'campaign', reason: 'presentation-stall', pending_moment: 'penalty-missed', scene_just_entered: false },
    ])
  })

  it('says the scene had just entered when the player picks 3D after the call', async () => {
    kickOff([], [call, missed])
    playTo(10)
    await enterScene()
    tick(LIMIT_MS + 20 * TICK_MS)
    expect(fallbacks()).toEqual([
      { mode: 'campaign', reason: 'presentation-stall', pending_moment: 'penalty-missed', scene_just_entered: true },
    ])
  })

  it('names the booking after a goal of the same minute', async () => {
    kickOff([goal], [booking])
    await enterScene()
    playTo(10)
    act(() => scene().onGoal!(scene().nextGoal!))
    for (let waited = 0; waited < 20 && !scene().nextFoul?.ready; waited += 1) tick(TICK_MS)
    tick(LIMIT_MS + 10 * TICK_MS)
    expect(fallbacks()).toEqual([
      { mode: 'campaign', reason: 'presentation-stall', pending_moment: 'foul', scene_just_entered: false },
    ])
  })

  const replay = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Replay 1′' }))
    expect(scene().isReplay).toBe(true)
    act(() => scene().onReplayEnd())
    expect(scene().isReplay).toBe(false)
  }
  const backFromRadio = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Radio' }))
    expect(screen.queryByTestId('scene')).toBeNull()
    await enterScene()
  }
  const backFromHiddenTab = () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    expect(screen.queryByTestId('scene')).toBeNull()
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    expect(screen.getByTestId('scene')).toBeTruthy()
  }

  it.each([
    { before: 'a replay', act: replay, justEntered: false },
    { before: 'a visit to the radio', act: backFromRadio, justEntered: true },
    { before: 'a hidden tab', act: backFromHiddenTab, justEntered: true },
  ])('reports scene_just_entered $justEntered when $before at 28′ comes before the stall', async ({ act: happen, justEntered }) => {
    kickOff([], [{ ...booking, minute: 30 }])
    await enterScene()
    playTo(28)
    await happen()
    tick(LIMIT_MS + 5 * TICK_MS)
    expect(fallbacks()).toEqual([
      { mode: 'campaign', reason: 'presentation-stall', pending_moment: 'foul', scene_just_entered: justEntered },
    ])
  })

  it('counts from the kick-off when the scene of the last match entered late', async () => {
    kickOff([], [])
    playTo(28)
    await enterScene()
    fireEvent.click(screen.getByRole('button', { name: /Skip to the end/ }))
    expect(screen.queryByTestId('scene')).toBeNull()
    harness.incidents = [booking]
    play()
    await enterScene()
    playTo(9)
    tick(LIMIT_MS + 2 * TICK_MS)
    expect(fallbacks()).toEqual([
      { mode: 'campaign', reason: 'presentation-stall', pending_moment: 'foul', scene_just_entered: false },
    ])
  })
})
