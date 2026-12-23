// @vitest-environment jsdom
import './dom-setup'
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MULTIPLAYER_ENDING_HOLD_MS, MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { forgetMissingWebGL } from '../src/match3d/missingWebGL'
import { setLang } from '../src/i18n'
import type { MultiplayerSnapshot } from '../src/multiplayer'
import type { MultiplayerLiveState, MultiplayerRoom } from '../src/multiplayer'
import { broadcastProps as base, fixture, green, white } from './fixtures/multiplayer-3d/fixture'

const renderer = vi.hoisted(() => ({ enabled: false, available: true, loaded: vi.fn(), props: vi.fn() }))
const analytics = vi.hoisted(() => ({ track: vi.fn() }))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackPosthogEvent: analytics.track,
}))
const sounds = vi.hoisted(() => ({ heard: [] as string[], trackEnvelopes: false }))
vi.mock('../src/engine/sound', async (importOriginal) => {
  const engine = await importOriginal<typeof import('../src/engine/sound')>()
  const record = (sound: keyof typeof engine.BROADCAST_SOUND_DURATION_MS) => () => {
    sounds.heard.push(sound)
    if (!sounds.trackEnvelopes) return
    const end = performance.now() + engine.BROADCAST_SOUND_DURATION_MS[sound]
    return { remainingMs: () => Math.max(0, end - performance.now()), cancel() {} }
  }
  return {
    ...engine,
    playGoalRoar: record('roar'),
    playConcededGroan: record('groan'),
    playPenaltyWhistle: record('penalty whistle'),
    playFullTimeWhistle: record('full time'),
  }
})
vi.mock('../src/match3d/flag', () => ({ match3dEnabled: () => renderer.enabled }))
vi.mock('../src/match3d/support', () => ({ isWebGLAvailable: () => renderer.available }))
vi.mock('../src/components/MatchPitch3D', () => {
  renderer.loaded()
  return {
    MatchPitch3D: (props: Parameters<typeof import('../src/components/MatchPitch3D').MatchPitch3D>[0]) => {
      renderer.props(props)
      const { onReady } = props
      useEffect(() => { onReady() }, [onReady])
      return <canvas aria-label="Fixture pitch" />
    },
  }
})

beforeEach(() => {
  // Each test is a fresh page load: a page that found no WebGL keeps 3D off until a reload.
  forgetMissingWebGL()
  localStorage.clear()
  setLang('en')
  renderer.enabled = false
  renderer.available = true
  renderer.props.mockClear()
  analytics.track.mockClear()
  sounds.heard = []
  sounds.trackEnvelopes = false
})
afterEach(cleanup)

it('keeps the radio on without importing the 3D scene when the gate is off', async () => {
  render(<MultiplayerBroadcast {...base} />)
  await vi.dynamicImportSettled()
  expect(screen.getByText('1 × 1')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '3D' })).toBeNull()
  expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
  expect(renderer.loaded).not.toHaveBeenCalled()
})

it('renders the extra-time score and shootout clock from the radio fixture', async () => {
  renderer.enabled = true
  const view = render(<MultiplayerBroadcast {...base} />)
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await screen.findByLabelText('Fixture pitch')
  expect(view.container.querySelector('.round-label .mono')?.textContent).toBe('101′')
  expect(renderer.props).toHaveBeenLastCalledWith(expect.objectContaining({
    clock: 101, clockLabel: '101′', leftGoals: 1, rightGoals: 1, matchEnd: 120,
    nextGoal: null,
  }))
  view.rerender(<MultiplayerBroadcast {...base} clock={124} clockLabel="PENALTIES" shownKicks={1} penaltyScore={{ home: 1, away: 0 }} />)
  expect(view.container.querySelector('.round-label .mono')?.textContent).toBe('PENALTIES')
  expect(renderer.props).toHaveBeenLastCalledWith(expect.objectContaining({
    clock: 120, clockLabel: 'PENALTIES', leftGoals: 1, rightGoals: 1, matchEnd: 120,
    leftName: fixture.homeName, rightName: fixture.awayName,
  }))
})

it.each([
  { scenario: 'two goals in the same minute', secondMinute: 42 },
  { scenario: 'one clock jump across multiple goals', secondMinute: 50 },
])('queues $scenario in fixture order until each is acknowledged', async ({ secondMinute }) => {
  renderer.enabled = true
  const match = {
    ...fixture,
    homeGoals: 3,
    events: [
      { minute: 10, team: 'home' as const, scorer: 'Before entry' },
      fixture.events[0],
      { ...fixture.events[1], minute: secondMinute },
      { minute: 74, team: 'home' as const, scorer: 'Later' },
    ],
  }
  const original = structuredClone(match)
  const props = { ...base, fixture: match, clock: 20, clockLabel: '20′', score: { home: 1, away: 0 } }
  const view = render(<MultiplayerBroadcast {...props} />)
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await screen.findByLabelText('Fixture pitch')
  const scene = () => renderer.props.mock.lastCall?.[0] as
    Parameters<typeof import('../src/components/MatchPitch3D').MatchPitch3D>[0]
  expect(scene().nextGoal).toBeNull()

  view.rerender(<MultiplayerBroadcast {...props} clock={60} score={{ home: 2, away: 1 }} />)
  const first = scene().nextGoal!
  expect(first).toMatchObject({ index: 1, ready: true, event: { scorer: 'Alex' } })
  expect(screen.getByText('1 × 0')).toBeTruthy()
  expect(screen.queryByText(/Alex/)).toBeNull()
  expect(scene()).toMatchObject({ leftGoals: 1, rightGoals: 0 })

  // The room can be refreshed, and another goal can be revealed while the first is animating.
  view.rerender(<MultiplayerBroadcast {...props} fixture={structuredClone(match)} clock={75} score={{ home: 3, away: 1 }} />)
  expect(scene().nextGoal).toBe(first)
  expect(screen.getByText('1 × 0')).toBeTruthy()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  try {
    act(() => scene().onGoal?.({ ...first }))
    expect(screen.getByText('2 × 0')).toBeTruthy()
    expect(screen.getByText(/Alex/)).toBeTruthy()
    expect(screen.queryByText(/Sam/)).toBeNull()
    // The broadcast resumes from the minute the scene showed and catches up with the room one
    // minute per tick; the scene plays each goal when the broadcast reaches its minute.
    act(() => vi.advanceTimersByTime(240 * (secondMinute - 42)))
    const second = scene().nextGoal!
    expect(second).toMatchObject({ index: 2, ready: true, event: { scorer: 'Sam' } })
    act(() => scene().onGoal?.({ ...first }))
    expect(scene().nextGoal).toBe(second)
    act(() => scene().onGoal?.(second))
    expect(screen.getByText('2 × 1')).toBeTruthy()
    expect(scene().nextGoal).toBeNull()
    act(() => vi.advanceTimersByTime(240 * (73 - secondMinute)))
    expect(scene().nextGoal).toBeNull()
    act(() => vi.advanceTimersByTime(240))
    const third = scene().nextGoal!
    expect(third).toMatchObject({ index: 3, ready: true, event: { scorer: 'Later' } })
    expect(screen.getByText('2 × 1')).toBeTruthy()
    act(() => scene().onGoal?.(third))
    expect(scene().nextGoal).toBeNull()
    expect(screen.getByText('3 × 1')).toBeTruthy()
    expect(match).toEqual(original)
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  { homePatron: false, awayPatron: false, home: '#00ff00', away: '#ffffff', homePattern: 'plain', awayPattern: 'plain' },
  { homePatron: true, awayPatron: false, home: '#ffffff', away: '#182131', homePattern: 'stripes', awayPattern: 'plain' },
  { homePatron: false, awayPatron: true, home: '#ffffff', away: '#00ff00', homePattern: 'plain', awayPattern: 'sash' },
  { homePatron: true, awayPatron: true, home: '#ffffff', away: '#00ff00', homePattern: 'stripes', awayPattern: 'sash' },
])('draws the home and away strips with Patrono flags $homePatron/$awayPatron', async ({ homePatron, awayPatron, home, away, homePattern, awayPattern }) => {
  renderer.enabled = true
  render(<MultiplayerBroadcast {...base} homeIdentity={white} awayIdentity={green} homePatron={homePatron} awayPatron={awayPatron} />)
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await screen.findByLabelText('Fixture pitch')
  expect(renderer.props).toHaveBeenLastCalledWith(expect.objectContaining({
    kits: [
      expect.objectContaining({ kit: homePattern, kitPrimary: home, shorts: home, socks: home }),
      expect.objectContaining({ kit: awayPattern, kitPrimary: away, shorts: away, socks: away }),
    ],
  }))
})

it('preserves the room snapshot and radio from kick-off to the final shootout with either renderer', async () => {
  const createdAt = '2026-01-01T00:00:00.000Z'
  const liveState: MultiplayerLiveState = {
    roundNumber: 1, label: 'Final', createdAt, status: 'complete', speed: 'normal',
    fixtures: [fixture], readyPlayerIds: [], phase: 'finished', tournamentComplete: true,
    championPlayerId: fixture.winnerPlayerId, championName: fixture.homeName,
  }
  const snapshot = {
    id: 'fixture-room', code: 'TEST01', visibility: 'private',
    competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin',
    capacity: 2, status: 'live', seed: 21, host_player_id: fixture.homePlayerId,
    current_round: liveState.roundNumber, live_state: liveState,
    created_at: createdAt, updated_at: createdAt, started_at: createdAt,
  } satisfies MultiplayerRoom
  const checkpoints = [
    { clock: 0, clockLabel: '0′', score: { home: 0, away: 0 } },
    { clock: 42, clockLabel: '42′', score: { home: 1, away: 0 } },
    { clock: 101, clockLabel: '101′', score: { home: 1, away: 1 } },
    { clock: 124, clockLabel: 'PENALTIES', shownKicks: 1, penaltyScore: { home: 1, away: 0 } },
    { clock: 128, clockLabel: 'PENALTIES', shownKicks: 2, penaltyScore: { home: 1, away: 0 }, final: true },
  ]

  async function playBroadcast(enabled: boolean) {
    renderer.enabled = enabled
    const room = structuredClone(snapshot)
    const props = { ...base, fixture: room.live_state.fixtures[0], seed: room.seed }
    const view = render(<MultiplayerBroadcast {...props} {...checkpoints[0]} />)
    if (enabled) {
      expect(screen.getByRole('button', { name: 'Radio', pressed: true })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '3D' }))
      await screen.findByLabelText('Fixture pitch')
    }
    else expect(screen.queryByLabelText('Fixture pitch')).toBeNull()

    const radio = checkpoints.map(checkpoint => {
      view.rerender(<MultiplayerBroadcast {...props} {...checkpoint} />)
      if (enabled) {
        const scene = renderer.props.mock.lastCall?.[0]
        if (scene?.nextGoal) act(() => scene.onGoal?.(scene.nextGoal))
      }
      expect(room).toEqual(snapshot)
      return [...view.container.querySelectorAll('.broadcast-pitch, .broadcast-progress, .commentary, .shootout')]
        .map(element => element.outerHTML)
    })
    expect(screen.getByText('Out on penalties.', { exact: false })).toBeTruthy()
    view.unmount()
    return radio
  }

  expect(await playBroadcast(true)).toEqual(await playBroadcast(false))
})

it('preserves the room snapshot and radio through extra time, penalties and the final result', async () => {
  const now = '2026-01-01T00:00:00.000Z'
  const snapshot = {
    players: [],
    room: {
      id: 'fixture-room', code: 'ABC123', visibility: 'private', competition: 'worldcup',
      // 'worldcup' is a mode, not a League; the broadcast never reads the league of the room.
      league: 'worldcup' as never, mode: 'worldcup', capacity: 2, status: 'live', seed: 21,
      host_player_id: fixture.homePlayerId, current_round: 1,
      created_at: now, updated_at: now, started_at: now,
      live_state: {
        fixtures: [structuredClone(fixture)], roundNumber: 1, label: 'Final',
        createdAt: now, status: 'complete', phase: 'knockout', speed: 'normal',
        readyPlayerIds: [], tournamentComplete: true, championPlayerId: fixture.winnerPlayerId,
      },
    },
  } satisfies MultiplayerSnapshot
  const original = structuredClone(snapshot)
  const props = { ...base, fixture: snapshot.room.live_state.fixtures[0], seed: snapshot.room.seed }
  const frames = [
    props,
    { ...props, clock: 124, clockLabel: 'PENALTIES', shownKicks: 1, penaltyScore: { home: 1, away: 0 } },
    { ...props, clock: 125, clockLabel: 'FT', shownKicks: 2, penaltyScore: { home: 1, away: 0 }, final: true },
  ]

  async function captureRadio(withScene: boolean, webGLAvailable = true) {
    localStorage.clear()
    renderer.enabled = withScene
    renderer.available = webGLAvailable
    const view = render(<MultiplayerBroadcast {...frames[0]} />)
    if (withScene) {
      fireEvent.click(screen.getByRole('button', { name: '3D' }))
      if (webGLAvailable) await screen.findByLabelText('Fixture pitch')
      else await screen.findByRole('status')
    }
    if (!withScene || !webGLAvailable) expect(screen.queryByLabelText('Fixture pitch')).toBeNull()

    const radio = frames.map(frame => {
      view.rerender(<MultiplayerBroadcast {...frame} />)
      const copy = view.container.cloneNode(true) as HTMLElement
      copy.querySelector('.match-pitch-viewer, .match-pitch-fallback, [role=status]')?.remove()
      expect(snapshot).toEqual(original)
      return copy.innerHTML
    })
    view.unmount()
    return radio
  }

  const withoutScene = await captureRadio(false)
  expect(withoutScene[0]).toContain('Sam')
  expect(withoutScene[1]).toContain('Alex')
  expect(withoutScene[2]).toContain('OUT ON PENALTIES.')
  expect(await captureRadio(true)).toEqual(withoutScene)
  expect(await captureRadio(true, false)).toEqual(withoutScene)
})

it('remembers the selected view for the next match and restores radio immediately', async () => {
  renderer.enabled = true
  const props = { ...base, clock: 20, score: { home: 0, away: 0 } }
  const first = render(<MultiplayerBroadcast {...props} />)
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await screen.findByLabelText('Fixture pitch')
  first.unmount()

  const second = render(<MultiplayerBroadcast {...props} fixture={{ ...fixture, id: 'next' }} />)
  expect(screen.getByRole('button', { name: '3D', pressed: true })).toBeTruthy()
  await screen.findByLabelText('Fixture pitch')
  second.rerender(<MultiplayerBroadcast {...props} fixture={{ ...fixture, id: 'next' }} clock={42} score={{ home: 1, away: 0 }} />)
  expect(screen.queryByText(/Alex/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Radio' }))
  expect(screen.getByText(/Alex/)).toBeTruthy()
  expect(screen.getByText('1 × 0')).toBeTruthy()
  second.unmount()

  render(<MultiplayerBroadcast {...props} />)
  expect(screen.getByRole('button', { name: 'Radio', pressed: true })).toBeTruthy()
})

it('lets the player save radio after a 3D fallback so the next match does not retry 3D', async () => {
  renderer.enabled = true
  const props = { ...base, clock: 20, score: { home: 0, away: 0 } }
  const first = render(<MultiplayerBroadcast {...props} />)
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await screen.findByLabelText('Fixture pitch')
  first.unmount()

  // A persistent failure: the saved 3D choice is retried, falls back, and still offers radio.
  renderer.available = false
  const failing = render(<MultiplayerBroadcast {...props} fixture={{ ...fixture, id: 'failing' }} />)
  await screen.findByText('3D unavailable. Continuing on radio.')
  const keepRadio = screen.getByRole('button', { name: 'Keep radio for the next matches', pressed: false })
  fireEvent.click(keepRadio)
  expect(screen.getByRole('button', { name: 'Keep radio for the next matches', pressed: true })).toBeTruthy()
  failing.unmount()

  renderer.props.mockClear()
  render(<MultiplayerBroadcast {...props} fixture={{ ...fixture, id: 'after-fallback' }} />)
  await vi.dynamicImportSettled()
  expect(screen.getByRole('button', { name: 'Radio', pressed: true })).toBeTruthy()
  expect(screen.queryByText('3D unavailable. Continuing on radio.')).toBeNull()
  expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
  expect(renderer.props).not.toHaveBeenCalled()
})

describe('crowd, whistles, scoreboard and commentary in sync with the 3D scene', () => {
  type SceneProps = Parameters<typeof import('../src/components/MatchPitch3D').MatchPitch3D>[0]
  const scene = () => renderer.props.mock.lastCall?.[0] as SceneProps
  const tick = (minutes = 1) => act(() => vi.advanceTimersByTime(240 * minutes))
  const frame = () => act(() => vi.advanceTimersToNextFrame())
  const paint = () => { frame(); frame() }
  const paintOverlay = () => act(() => vi.advanceTimersByTime(96))
  // The viewer plays away: an away goal is a roar, a home goal a groan.
  const match = {
    ...fixture,
    homeGoals: 2,
    events: [
      { minute: 24, team: 'home' as const, scorer: 'Alex' },
      { minute: 25, team: 'away' as const, scorer: 'Sam' },
      { minute: 35, team: 'home' as const, scorer: 'Rui', penalty: true },
      { minute: 58, team: 'away' as const, scorer: 'Ivo' },
    ],
    incidents: [
      { minute: 34, icon: '⚪', text: 'Penalty', team: 'home' as const, penalty: 'call' as const, taker: 'Rui' },
      { minute: 35, icon: '⚽', text: 'Rui scores', team: 'home' as const, penalty: 'scored' as const, taker: 'Rui' },
      { minute: 61, icon: '⚪', text: 'Penalty', team: 'away' as const, penalty: 'call' as const, taker: 'Sam' },
      { minute: 62, icon: '❌', text: 'Sam misses', team: 'away' as const, penalty: 'missed' as const, taker: 'Sam' },
    ],
  }
  const radioText = (incident: { text: string }) => incident.text
  // A 90-minute fixture whose last goal comes at the 90th minute, with the full-time whistle.
  const late = {
    ...match, id: 'fixture-late', duration: 90, homeGoals: 2, awayGoals: 2,
    winnerPlayerId: null, penaltyHomeGoals: null, penaltyAwayGoals: null, shootout: [],
    events: [...match.events.slice(0, 3), { minute: 90, team: 'away' as const, scorer: 'Ivo' }],
    incidents: match.incidents.slice(0, 2),
  }

  async function live(clock: number, props: Partial<typeof base> = {}) {
    renderer.enabled = true
    const at = (next: number, score: { home: number; away: number }, extra: Partial<typeof base> = {}) => (
      <MultiplayerBroadcast {...base} fixture={match} incidentText={radioText} playSounds {...props}
        clock={next} clockLabel={`${next}′`} score={score} {...extra} />
    )
    const view = render(at(clock, { home: 0, away: 0 }))
    fireEvent.click(screen.getByRole('button', { name: '3D' }))
    await act(async () => { await vi.dynamicImportSettled() })
    await screen.findByLabelText('Fixture pitch')
    // jsdom has no layout. Treat live shootout markers as in view unless the test says otherwise.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 10, 10))
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    return { view, at }
  }
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('waits for the scene to show each goal and penalty before the crowd, the whistle and the radio', async () => {
    const { view, at } = await live(20)
    // Two goals in a row, a penalty call and a converted penalty pass on the room clock at once.
    view.rerender(at(40, { home: 2, away: 1 }))
    expect(sounds.heard).toEqual([])
    expect(screen.getByText('0 × 0')).toBeTruthy()
    expect(scene()).toMatchObject({ clock: 24, leftGoals: 0, rightGoals: 0, nextPenalty: null })
    expect(scene().nextGoal).toMatchObject({ index: 0, event: { scorer: 'Alex', team: 'user' } })

    act(() => scene().onGoal?.(scene().nextGoal!))
    paint()
    expect(sounds.heard).toEqual(['groan'])
    expect(screen.getByText('1 × 0')).toBeTruthy()
    expect(screen.getByText(/Alex/)).toBeTruthy()
    expect(screen.queryByText(/Sam/)).toBeNull()

    // The broadcast moves on from the 24th minute, one minute per room tick on top of the room.
    expect(scene().nextGoal).toBeNull()
    tick()
    expect(scene().nextGoal).toMatchObject({ index: 1, event: { scorer: 'Sam', team: 'opp' } })
    act(() => scene().onGoal?.(scene().nextGoal!))
    paint()
    expect(sounds.heard).toEqual(['groan', 'roar'])
    expect(screen.getByText('1 × 1')).toBeTruthy()

    tick(8)
    expect(scene().nextPenalty).toBeNull()
    tick()
    const call = scene().nextPenalty!
    expect(call).toMatchObject({ kind: 'call', index: 0, team: 'user', takerName: 'Rui' })
    expect(screen.queryByText(/Penalty/)).toBeNull()
    expect(sounds.heard).toEqual(['groan', 'roar'])
    act(() => scene().onPenalty?.(call))
    paint()
    expect(sounds.heard).toEqual(['groan', 'roar', 'penalty whistle'])
    expect(screen.getByText(/Penalty/)).toBeTruthy()

    tick()
    const converted = scene().nextGoal!
    expect(converted.event).toMatchObject({ scorer: 'Rui', penalty: true })
    expect(screen.queryByText(/Rui scores/)).toBeNull()
    act(() => scene().onGoal?.(converted))
    paint()
    expect(sounds.heard).toEqual(['groan', 'roar', 'penalty whistle', 'groan'])
    expect(screen.getByText('2 × 1')).toBeTruthy()
    expect(screen.getByText(/Rui scores/)).toBeTruthy()

    // A missed penalty: the whistle on the call, nothing from the crowd on the miss until the scene shows it.
    view.rerender(at(70, { home: 2, away: 2 }))
    tick(30)
    act(() => scene().onGoal?.(scene().nextGoal!))
    paint()
    expect(sounds.heard.at(-1)).toBe('roar')
    tick(3)
    act(() => scene().onPenalty?.(scene().nextPenalty!))
    paint()
    expect(sounds.heard.at(-1)).toBe('penalty whistle')
    tick()
    const missed = scene().nextPenalty!
    expect(missed).toMatchObject({ kind: 'missed', index: 3 })
    expect(screen.queryByText(/Sam misses/)).toBeNull()
    act(() => scene().onPenalty?.(missed))
    expect(screen.getByText(/Sam misses/)).toBeTruthy()
    expect(sounds.heard).toEqual(['groan', 'roar', 'penalty whistle', 'groan', 'roar', 'penalty whistle'])
  })

  it('paces extra time and the shootout behind a goal the scene still holds', async () => {
    const { view, at } = await live(100, { fixture })
    // The room is already deep in the shootout when the scene shows the extra-time goal.
    view.rerender(at(128, { home: 1, away: 1 }, { clockLabel: 'PENALTIES', shownKicks: 2, final: true, penaltyScore: { home: 1, away: 0 } }))
    expect(sounds.heard).toEqual([])
    expect(view.container.querySelector('.round-label .mono')?.textContent).toBe('101′')
    expect(screen.getByText('1 × 0')).toBeTruthy()
    expect(view.container.querySelector('.round-label .mono')?.textContent).not.toBe('PENALTIES')
    expect(screen.queryByText(/Out on penalties/i)).toBeNull()

    act(() => scene().onGoal?.(scene().nextGoal!))
    paint()
    expect(sounds.heard).toEqual(['roar'])
    expect(view.container.querySelector('.round-label .mono')?.textContent).toBe('101′')
    expect(screen.getByText('1 × 1')).toBeTruthy()
    tick(18)
    expect(sounds.heard).toEqual(['roar'])
    tick()
    paint()
    expect(sounds.heard).toEqual(['roar', 'full time'])
    expect(view.container.querySelector('.round-label .mono')?.textContent).toBe('PENALTIES')
    tick(3)
    expect(sounds.heard).toEqual(['roar', 'full time'])
    tick()
    paintOverlay()
    expect(sounds.heard).toEqual(['roar', 'full time', 'roar'])
    tick(4)
    paintOverlay()
    expect(sounds.heard).toEqual(['roar', 'full time', 'roar', 'groan'])
    expect(screen.getByText(/Out on penalties/i)).toBeTruthy()
    tick(10)
    expect(sounds.heard).toHaveLength(4)
  })

  it('drops to the room frame the moment the player goes back to radio, each sound once', async () => {
    const { view, at } = await live(20)
    view.rerender(at(30, { home: 1, away: 1 }))
    expect(sounds.heard).toEqual([])
    expect(screen.getByText('0 × 0')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Radio' }))
    // No lag left behind: the score, the clock and the commentary are the room's 30th minute.
    expect(sounds.heard).toEqual(['groan', 'roar'])
    expect(screen.getByText('1 × 1')).toBeTruthy()
    expect(view.container.querySelector('.round-label .mono')?.textContent).toBe('30′')
    expect(screen.getByText(/Alex/)).toBeTruthy()
    expect(screen.getByText(/Sam/)).toBeTruthy()
    tick(10)
    expect(sounds.heard).toEqual(['groan', 'roar'])
    view.rerender(at(36, { home: 2, away: 1 }))
    expect(sounds.heard).toEqual(['groan', 'roar', 'penalty whistle', 'groan'])
    expect(screen.getByText('2 × 1')).toBeTruthy()
    expect(view.container.querySelector('.round-label .mono')?.textContent).toBe('36′')

    // Back to 3D and to radio again: nothing the player already heard plays twice.
    fireEvent.click(screen.getByRole('button', { name: '3D' }))
    await act(async () => { await vi.dynamicImportSettled() })
    expect(screen.getByLabelText('Fixture pitch')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Radio' }))
    expect(sounds.heard).toEqual(['groan', 'roar', 'penalty whistle', 'groan'])
    expect(screen.getByText('2 × 1')).toBeTruthy()
  })

  it('drops to the room frame when the scene times out on a moment, and keeps radio on request', async () => {
    sounds.trackEnvelopes = true
    const { view, at } = await live(20)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
    view.rerender(at(30, { home: 1, away: 1 }))
    expect(scene().nextGoal).toMatchObject({ index: 0, event: { scorer: 'Alex' } })
    expect(screen.getByText('0 × 0')).toBeTruthy()
    act(() => vi.advanceTimersByTime(29_999))
    expect(sounds.heard).toEqual([])
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByText('3D unavailable. Continuing on radio.')).toBeTruthy()
    expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
    expect(analytics.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', {
      mode: 'multiplayer', reason: 'presentation-stall', pending_moment: 'goal', scene_just_entered: false,
    })
    expect(sounds.heard).toEqual([])
    expect(screen.getByText('1 × 1')).toBeTruthy()
    expect(view.container.querySelector('.round-label .mono')?.textContent).toBe('30′')
    expect(screen.getByText(/Alex/)).toBeTruthy()
    expect(screen.queryByText(/Sam/)).toBeNull()

    const paintRadio = () => {
      act(() => vi.advanceTimersToNextFrame())
      act(() => vi.advanceTimersToNextFrame())
    }
    paintRadio()
    act(() => vi.advanceTimersByTime(1100))
    expect(screen.getByText(/Sam/)).toBeTruthy()
    paintRadio()
    act(() => vi.advanceTimersByTime(1600))
    expect(sounds.heard).toEqual(['groan', 'roar'])
    view.rerender(at(36, { home: 2, away: 1 }))
    paintRadio()
    expect(sounds.heard).toEqual(['groan', 'roar', 'penalty whistle'])
    expect(screen.getByText('2 × 1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep radio for the next matches', pressed: false }))
    expect(screen.getByRole('button', { name: 'Keep radio for the next matches', pressed: true })).toBeTruthy()
    act(() => vi.advanceTimersByTime(1050))
    paintRadio()
    expect(sounds.heard).toEqual(['groan', 'roar', 'penalty whistle', 'groan'])
    expect(screen.getByText('2 × 1')).toBeTruthy()
  })

  const fallbackNotice = '3D unavailable. Continuing on radio.'
  const settled = async () => { await act(async () => { await Promise.resolve() }) }

  it('loses only the moment of a frame the renderer did not confirm, and plays the next one in 3D', async () => {
    const { view, at } = await live(20)
    view.rerender(at(40, { home: 2, away: 1 }))
    act(() => scene().onGoal?.(scene().nextGoal!, Promise.resolve(false)))
    await settled()
    expect(screen.queryByText(fallbackNotice)).toBeNull()
    expect(screen.getByLabelText('Fixture pitch')).toBeTruthy()
    expect(sounds.heard).toEqual(['groan'])
    expect(screen.getByText('1 × 0')).toBeTruthy()

    tick()
    expect(scene().nextGoal).toMatchObject({ index: 1, event: { scorer: 'Sam' } })
    act(() => scene().onGoal?.(scene().nextGoal!, Promise.resolve(true)))
    await settled()
    expect(sounds.heard).toEqual(['groan', 'roar'])
    expect(screen.getByText('1 × 1')).toBeTruthy()

    // A confirmed frame clears the count: one more miss still keeps the scene.
    tick(9)
    const call = scene().nextPenalty!
    expect(call).toMatchObject({ kind: 'call', index: 0 })
    act(() => scene().onPenalty?.(call, Promise.resolve(false)))
    await settled()
    expect(sounds.heard).toEqual(['groan', 'roar', 'penalty whistle'])
    expect(screen.getByText(/Penalty/)).toBeTruthy()
    expect(screen.queryByText(fallbackNotice)).toBeNull()
    expect(screen.getByLabelText('Fixture pitch')).toBeTruthy()
    expect(analytics.track).not.toHaveBeenCalled()
  })

  it('turns the 3D off after unconfirmed frames in a row, and the radio plays what is left', async () => {
    const { view, at } = await live(20)
    view.rerender(at(30, { home: 1, away: 1 }))
    act(() => scene().onGoal?.(scene().nextGoal!, Promise.resolve(false)))
    await settled()
    tick()
    act(() => scene().onGoal?.(scene().nextGoal!, Promise.resolve(false)))
    await settled()
    expect(screen.getByText(fallbackNotice)).toBeTruthy()
    expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
    expect(analytics.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason: 'scene-frame-unconfirmed' })
    expect(screen.getByText('1 × 1')).toBeTruthy()
    paint()
    expect(sounds.heard).toEqual(['groan', 'roar'])
    expect(screen.getByText(/Sam/)).toBeTruthy()
  })

  it('keeps the 3D when the page hides while a goal frame waits for its confirmation', async () => {
    const { view, at } = await live(20)
    view.rerender(at(30, { home: 1, away: 1 }))
    let settle!: (shown: boolean) => void
    act(() => scene().onGoal?.(scene().nextGoal!, new Promise<boolean>(done => { settle = done })))
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    // The hidden page settles the frame unconfirmed before the broadcast hears of the change.
    await act(async () => {
      settle(false)
      await Promise.resolve()
    })
    act(() => { fireEvent(document, new Event('visibilitychange')) })
    expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
    visibility.mockReturnValue(false)
    act(() => { fireEvent(document, new Event('visibilitychange')) })
    expect(screen.queryByText(fallbackNotice)).toBeNull()
    expect(screen.getByLabelText('Fixture pitch')).toBeTruthy()
    expect(sounds.heard).toEqual(['groan', 'roar'])
    expect(screen.getByText('1 × 1')).toBeTruthy()

    // The hidden page did not count against the scene: one more miss still keeps it.
    view.rerender(at(36, { home: 2, away: 1 }))
    const call = scene().nextPenalty!
    expect(call).toMatchObject({ kind: 'call', index: 0 })
    act(() => scene().onPenalty?.(call, Promise.resolve(false)))
    await settled()
    expect(sounds.heard).toEqual(['groan', 'roar', 'penalty whistle'])
    expect(screen.queryByText(fallbackNotice)).toBeNull()
    expect(screen.getByLabelText('Fixture pitch')).toBeTruthy()
    expect(analytics.track).not.toHaveBeenCalled()
  })

  it('plays shootout kicks the player scrolled away from without the frame timeout or counting them against the scene', async () => {
    const { view, at } = await live(120, { fixture })
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(0, window.innerHeight + 1, 10, 10))
    view.rerender(at(128, { home: 1, away: 1 }, { shownKicks: 2, penaltyScore: { home: 1, away: 0 }, final: true }))
    expect(sounds.heard).toEqual([])
    // Each kick out of view waits only the short out-of-view grace, not the 2 s frame timeout.
    act(() => vi.advanceTimersByTime(64))
    expect(sounds.heard).toEqual([])
    act(() => vi.advanceTimersByTime(64))
    expect(sounds.heard).toEqual(['roar'])
    act(() => vi.advanceTimersByTime(128))
    expect(sounds.heard).toEqual(['roar', 'groan'])
    expect(scene().isBroadcastOverlayPending?.()).toBe(false)
    expect(screen.getByText(/Out on penalties/i)).toBeTruthy()
    expect(screen.queryByText(fallbackNotice)).toBeNull()
    expect(screen.getByLabelText('Fixture pitch')).toBeTruthy()
    expect(analytics.track).not.toHaveBeenCalled()
  })

  it('turns the 3D off when shootout kicks in view never get a frame, kick after kick', async () => {
    const { view, at } = await live(120, { fixture })
    const frames = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
    view.rerender(at(128, { home: 1, away: 1 }, { shownKicks: 2, penaltyScore: { home: 1, away: 0 }, final: true }))
    act(() => vi.advanceTimersByTime(2000))
    expect(sounds.heard).toEqual(['roar'])
    expect(screen.queryByText(fallbackNotice)).toBeNull()
    act(() => vi.advanceTimersByTime(2000))
    expect(screen.getByText(fallbackNotice)).toBeTruthy()
    expect(analytics.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason: 'shootout-overlay-unconfirmed' })
    frames.mockRestore()
  })

  it.each([false, true])('plays every unheard timeout cue before releasing the round (hidden: %s)', async hidden => {
    sounds.trackEnvelopes = true
    const reports: Array<[string, string | null]> = []
    const onPresentation = (id: string, state: string | null) => { reports.push([id, state]) }
    const { view, at } = await live(20, { fixture: late, duration: 90, onPresentation } as Partial<typeof base>)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    const finalFrame = { final: true, clockLabel: '90′' }
    view.rerender(at(90, { home: 2, away: 2 }, finalFrame))
    expect(scene().nextGoal?.event.minute).toBe(24)
    expect(sounds.heard).toEqual([])
    expect(reports.at(-1)).toEqual([late.id, 'held'])

    const suspendedFrames = hidden ? vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1) : undefined
    act(() => vi.advanceTimersByTime(30_000))
    expect(screen.getByText('3D unavailable. Continuing on radio.')).toBeTruthy()
    expect(screen.getByText('2 × 2')).toBeTruthy()
    expect(screen.queryByText(/Rui scores/)).toBeNull()
    expect(screen.queryByText(/Ivo/)).toBeNull()
    expect(sounds.heard).toEqual([])

    if (hidden) {
      const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      try {
        act(() => vi.advanceTimersByTime(2500))
        expect(sounds.heard).toEqual([])
        expect(reports.at(-1)).toEqual([late.id, 'held'])
        expect(screen.getByText(/Alex/)).toBeTruthy()
      } finally {
        visibility.mockRestore()
        suspendedFrames?.mockRestore()
      }
      fireEvent(document, new Event('visibilitychange'))
    }

    const ordered = [
      { sound: 'groan', duration: 1100 },
      { sound: 'roar', duration: 1600 },
      { sound: 'penalty whistle', duration: 1050 },
      { sound: 'groan', duration: 1100 },
      { sound: 'roar', duration: 1600 },
      { sound: 'full time', duration: 1250 },
    ]
    for (let i = 0; i < ordered.length; i++) {
      act(() => vi.advanceTimersToNextFrame())
      expect(sounds.heard).toHaveLength(i)
      act(() => vi.advanceTimersToNextFrame())
      const started = ordered.slice(0, i + 1).map(cue => cue.sound)
      expect(sounds.heard).toEqual(started)
      // A fresh room snapshot mid-cue neither restarts it nor postpones the next one.
      act(() => vi.advanceTimersByTime(200))
      view.rerender(at(92 + i, { home: 2, away: 2 }, { ...finalFrame, fixture: structuredClone(late) }))
      act(() => vi.advanceTimersByTime(ordered[i].duration - 201))
      expect(sounds.heard).toEqual(started)
      expect(reports.at(-1)).toEqual([late.id, 'held'])
      act(() => vi.advanceTimersByTime(1))
    }

    expect(reports.at(-1)).toEqual([late.id, 'held'])
    expect(screen.getByText(/Rui scores/)).toBeTruthy()
    expect(screen.getByText(/Ivo/)).toBeTruthy()
    act(() => vi.advanceTimersByTime(MULTIPLAYER_ENDING_HOLD_MS - 1250))
    expect(reports.at(-1)).toEqual([late.id, 'ended'])
    expect(screen.getByText('2 × 2')).toBeTruthy()
    expect(sounds.heard).toEqual(ordered.map(cue => cue.sound))
  })

  it.each([
    { jump: false, timing: false }, { jump: true, timing: false },
    { jump: false, timing: true }, { jump: true, timing: true },
  ])('presents one kick per frame (clock jump: $jump, Element Timing: $timing)', async ({ jump, timing }) => {
    const { view, at } = await live(120, { fixture })
    let acknowledge: (identifier: string) => void = () => {}
    if (timing) {
      vi.stubGlobal('PerformanceObserver', class {
        static supportedEntryTypes = ['element']
        constructor(callback: (list: { getEntries: () => { identifier: string }[] }) => void) {
          acknowledge = identifier => callback({ getEntries: () => [{ identifier }] })
        }
        observe() {}
        disconnect() {}
      })
    }
    const paintKick = (marker: string) => {
      if (!timing) {
        paintOverlay()
        return
      }
      const identifier = view.container.querySelector(marker)?.getAttribute('elementtiming')
      expect(identifier).toBeTruthy()
      const heard = sounds.heard.length
      paint()
      act(() => acknowledge('a different kick'))
      expect(sounds.heard).toHaveLength(heard)
      act(() => acknowledge(identifier!))
    }
    const penaltyScore = { home: 1, away: 0 }
    const final = { shownKicks: 2, penaltyScore, final: true }
    if (!jump) view.rerender(at(124, { home: 1, away: 1 }, { shownKicks: 1, penaltyScore }))
    view.rerender(at(128, { home: 1, away: 1 }, final))
    expect(screen.getByText(/Alex — SCORES!/)).toBeTruthy()
    expect(screen.queryByText(/Out on penalties/i)).toBeNull()
    expect(sounds.heard).toEqual([])
    paintKick('.so-call')
    expect(sounds.heard).toEqual(['roar'])
    expect(screen.getByText(/Out on penalties/i)).toBeTruthy()
    paintKick('.pens-banner')
    expect(sounds.heard).toEqual(['roar', 'groan'])
    view.rerender(at(129, { home: 1, away: 1 }, { ...final, fixture: structuredClone(fixture) }))
    paint()
    expect(sounds.heard).toEqual(['roar', 'groan'])
  })

  it('holds a kick below the fold that the player scrolls into view within the grace until it is painted', async () => {
    const { view, at } = await live(120, { fixture })
    const bounds = vi.mocked(HTMLElement.prototype.getBoundingClientRect)
    bounds.mockReturnValue(new DOMRect(0, window.innerHeight + 1, 10, 10))
    view.rerender(at(128, { home: 1, away: 1 }, {
      shownKicks: 2, penaltyScore: { home: 1, away: 0 }, final: true,
    }))
    paint()
    expect(screen.getByText(/Alex — SCORES!/)).toBeTruthy()
    expect(sounds.heard).toEqual([])
    expect(scene().isBroadcastOverlayPending?.()).toBe(true)

    bounds.mockReturnValue(new DOMRect(0, 0, 10, 10))
    frame()
    expect(sounds.heard).toEqual([])
    paintOverlay()
    expect(sounds.heard).toEqual(['roar'])
    expect(screen.getByText(/Out on penalties/i)).toBeTruthy()
  })

  it('plays a kick in view only once it is painted, and the next one soon after the player scrolls away', async () => {
    const { view, at } = await live(120, { fixture })
    const bounds = vi.mocked(HTMLElement.prototype.getBoundingClientRect)
    view.rerender(at(128, { home: 1, away: 1 }, {
      shownKicks: 2, penaltyScore: { home: 1, away: 0 }, final: true,
    }))
    frame()
    expect(screen.getByText(/Alex — SCORES!/)).toBeTruthy()
    expect(sounds.heard).toEqual([])
    expect(scene().isBroadcastOverlayPending?.()).toBe(true)
    paintOverlay()
    expect(sounds.heard).toEqual(['roar'])

    // The second kick is waiting for its paint when the overlay leaves the view.
    expect(scene().isBroadcastOverlayPending?.()).toBe(true)
    bounds.mockReturnValue(new DOMRect(0, window.innerHeight + 1, 10, 10))
    frame()
    expect(sounds.heard).toEqual(['roar'])
    act(() => vi.advanceTimersByTime(128))
    expect(sounds.heard).toEqual(['roar', 'groan'])
    expect(screen.getByText(/Out on penalties/i)).toBeTruthy()
    expect(screen.queryByText(fallbackNotice)).toBeNull()
    expect(analytics.track).not.toHaveBeenCalled()
  })

  it('waits for the revealed kick to get a rendering opportunity when animation is delayed', async () => {
    const { view, at } = await live(120, { fixture })
    const raf = window.requestAnimationFrame
    const delayed = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
    view.rerender(at(124, { home: 1, away: 1 }, { shownKicks: 1, penaltyScore: { home: 1, away: 0 } }))
    expect(screen.getByText(/Alex — SCORES!/)).toBeTruthy()
    expect(scene().isBroadcastOverlayPending?.()).toBe(true)
    act(() => vi.advanceTimersByTime(250))
    expect(sounds.heard).toEqual([])
    const onFrame = delayed.mock.calls[0][0]
    delayed.mockRestore()
    expect(window.requestAnimationFrame).toBe(raf)
    window.requestAnimationFrame(onFrame)
    frame()
    expect(sounds.heard).toEqual([])
    paintOverlay()
    expect(sounds.heard).toEqual(['roar'])
    expect(scene().isBroadcastOverlayPending?.()).toBe(false)
  })

  it('finishes the extra-time reaction and whistle before revealing the first kick', async () => {
    sounds.trackEnvelopes = true
    const extraTime = { ...fixture, events: [{ ...fixture.events[1], minute: 118 }] }
    const { view, at } = await live(100, { fixture: extraTime })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms))
    view.rerender(at(128, { home: 1, away: 1 }, { shownKicks: 2, final: true, penaltyScore: { home: 1, away: 0 } }))
    expect(scene().nextGoal?.event.minute).toBe(118)
    act(() => scene().onGoal?.(scene().nextGoal!))
    advance(1599)
    expect(sounds.heard).toEqual(['roar'])
    expect(screen.queryByText(/Alex — SCORES!/)).toBeNull()
    advance(1)
    expect(sounds.heard).toEqual(['roar', 'full time'])
    advance(1249)
    expect(screen.queryByText(/Alex — SCORES!/)).toBeNull()
    advance(1)
    expect(screen.getByText(/Alex — SCORES!/)).toBeTruthy()
    expect(sounds.heard).toEqual(['roar', 'full time'])
    paintOverlay()
    expect(sounds.heard).toEqual(['roar', 'full time', 'roar'])
  })

  it('reports the presentation as playing, held past the room clock, then ended once the whistle is over', async () => {
    const reports: Array<[string, string | null]> = []
    const onPresentation = (id: string, state: string | null) => { reports.push([id, state]) }
    const { view, at } = await live(100, { fixture, onPresentation } as Partial<typeof base>)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    const last = () => reports.at(-1)
    expect(last()).toEqual([fixture.id, 'playing'])
    view.rerender(at(128, { home: 1, away: 1 }, { clockLabel: 'PENALTIES', shownKicks: 2, final: true, penaltyScore: { home: 1, away: 0 } }))
    // The room is done; the scene still holds the extra-time goal.
    expect(last()).toEqual([fixture.id, 'held'])
    act(() => scene().onGoal?.(scene().nextGoal!))
    tick(20)
    expect(last()).toEqual([fixture.id, 'held'])
    tick(10)
    expect(screen.getByText(/Alex — SCORES!/)).toBeTruthy()
    expect(sounds.heard).toEqual(['roar', 'full time'])
    paintOverlay()
    expect(sounds.heard).toEqual(['roar', 'full time', 'roar'])
    expect(screen.getByText(/Out on penalties/i)).toBeTruthy()
    paintOverlay()
    expect(sounds.heard).toEqual(['roar', 'full time', 'roar', 'groan'])
    const heard = sounds.heard.length
    expect(last()).toEqual([fixture.id, 'held'])
    act(() => vi.advanceTimersByTime(MULTIPLAYER_ENDING_HOLD_MS - 1))
    expect(last()).toEqual([fixture.id, 'held'])
    expect(screen.getByText('1 × 1')).toBeTruthy()
    act(() => vi.advanceTimersByTime(1))
    expect(last()).toEqual([fixture.id, 'ended'])
    expect(screen.getByText(/Out on penalties/i)).toBeTruthy()
    expect(sounds.heard).toHaveLength(heard)
    view.unmount()
    expect(last()).toEqual([fixture.id, null])
  })

  it('keeps a goal at the 90th minute and the full-time whistle on screen before it reports ended', async () => {
    const reports: Array<[string, string | null]> = []
    const onPresentation = (id: string, state: string | null) => { reports.push([id, state]) }
    const { view, at } = await live(85, { fixture: late, duration: 90, onPresentation } as Partial<typeof base>)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    const last = () => reports.at(-1)
    view.rerender(at(90, { home: 2, away: 2 }, { final: true }))
    expect(last()).toEqual([late.id, 'held'])
    expect(screen.getByText('2 × 1')).toBeTruthy()
    const composed = Promise.withResolvers<void>()
    act(() => scene().onGoal?.(scene().nextGoal!, composed.promise))
    // The DOM can commit before its frame is visible. Hold the round through that delay.
    expect(screen.getByText('2 × 2')).toBeTruthy()
    expect(sounds.heard).toEqual([])
    view.rerender(at(91, { home: 2, away: 2 }, { final: true, fixture: structuredClone(late) }))
    act(() => vi.advanceTimersByTime(500))
    expect(sounds.heard).toEqual([])
    expect(last()).toEqual([late.id, 'held'])
    await act(async () => composed.resolve())
    expect(sounds.heard).toEqual(['roar', 'full time'])
    expect(last()).toEqual([late.id, 'held'])
    act(() => vi.advanceTimersByTime(MULTIPLAYER_ENDING_HOLD_MS - 1))
    expect(last()).toEqual([late.id, 'held'])
    act(() => vi.advanceTimersByTime(1))
    expect(last()).toEqual([late.id, 'ended'])
    expect(screen.getByText('2 × 2')).toBeTruthy()
  })

  it('reports ended at once for a fixture that was already over when the broadcast opened', async () => {
    const reports: Array<[string, string | null]> = []
    render(<MultiplayerBroadcast {...base} fixture={late} duration={90} incidentText={radioText} clock={90} clockLabel="90′"
      score={{ home: 2, away: 2 }} final onPresentation={(id, state) => { reports.push([id, state]) }} />)
    expect(reports.at(-1)).toEqual([late.id, 'ended'])
  })

  it('stays quiet for a match the viewer only watches', async () => {
    const { view, at } = await live(20, { playSounds: false } as Partial<typeof base>)
    view.rerender(at(40, { home: 2, away: 1 }))
    act(() => scene().onGoal?.(scene().nextGoal!))
    expect(screen.getByText('1 × 0')).toBeTruthy()
    expect(sounds.heard).toEqual([])
  })
})

it('keeps radio sounds on the room clock when the player never turns 3D on', async () => {
  renderer.enabled = true
  const match = { ...fixture, events: [{ minute: 24, team: 'home' as const, scorer: 'Alex' }, fixture.events[1]] }
  const at = (clock: number, score: { home: number; away: number }, extra: Partial<typeof base> = {}) => (
    <MultiplayerBroadcast {...base} fixture={match} playSounds clock={clock} clockLabel={`${clock}′`} score={score} {...extra} />
  )
  const view = render(at(20, { home: 0, away: 0 }))
  await vi.dynamicImportSettled()
  expect(screen.getByRole('button', { name: 'Radio', pressed: true })).toBeTruthy()
  view.rerender(at(24, { home: 1, away: 0 }))
  expect(sounds.heard).toEqual(['groan'])
  // One room jump across the 90th minute and a goal: the same order as the room clock gave.
  view.rerender(at(101, { home: 1, away: 1 }))
  expect(sounds.heard).toEqual(['groan', 'roar', 'full time'])
  view.rerender(at(124, { home: 1, away: 1 }, { clockLabel: 'PENALTIES', shownKicks: 1 }))
  expect(sounds.heard).toEqual(['groan', 'roar', 'full time', 'full time', 'roar'])
  view.rerender(at(128, { home: 1, away: 1 }, { clockLabel: 'PENALTIES', shownKicks: 2, final: true }))
  expect(sounds.heard).toEqual(['groan', 'roar', 'full time', 'full time', 'roar', 'groan'])
  expect(renderer.props).not.toHaveBeenCalled()
})
