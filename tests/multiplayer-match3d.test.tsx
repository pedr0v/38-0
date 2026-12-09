// @vitest-environment jsdom
import './dom-setup'
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { setLang } from '../src/i18n'
import type { MultiplayerSnapshot } from '../src/multiplayer'
import type { MultiplayerLiveState, MultiplayerRoom } from '../src/multiplayer'
import { broadcastProps as base, fixture, green, white } from './fixtures/multiplayer-3d/fixture'

const renderer = vi.hoisted(() => ({ enabled: false, available: true, loaded: vi.fn(), props: vi.fn() }))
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
  localStorage.clear()
  setLang('en')
  renderer.enabled = false
  renderer.available = true
  renderer.props.mockClear()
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
  expect(screen.getByText('PENALTIES')).toBeTruthy()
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
  act(() => scene().onGoal?.({ ...first }))
  expect(screen.getByText('2 × 0')).toBeTruthy()
  expect(screen.getByText(/Alex/)).toBeTruthy()
  expect(screen.queryByText(/Sam/)).toBeNull()
  const second = scene().nextGoal!
  expect(second).toMatchObject({ index: 2, ready: true, event: { scorer: 'Sam' } })
  act(() => scene().onGoal?.({ ...first }))
  expect(scene().nextGoal).toBe(second)
  act(() => scene().onGoal?.(second))
  const third = scene().nextGoal!
  expect(third).toMatchObject({ index: 3, ready: true, event: { scorer: 'Later' } })
  act(() => scene().onGoal?.(third))
  expect(scene().nextGoal).toBeNull()
  expect(screen.getByText('3 × 1')).toBeTruthy()
  expect(match).toEqual(original)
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
      league: 'worldcup', mode: 'worldcup', capacity: 2, status: 'live', seed: 21,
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
