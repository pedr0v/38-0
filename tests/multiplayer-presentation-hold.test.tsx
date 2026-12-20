// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { XIEntry } from '../src/engine/sim'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { grantChatConsent, setAutoReady } from '../src/chatModeration'
import { setLang } from '../src/i18n'
import type { MultiplayerLiveState, MultiplayerSession, MultiplayerSnapshot } from '../src/multiplayer'
import type { RoomConnectionHandlers } from '../src/multiplayerClient'
import { noteServerTime, resetServerClock } from '../src/serverClock'
import { resetEngineSkew } from '../src/engineSkew'
import { Multiplayer } from '../src/screens/Multiplayer'
import { openSeason7, SEASON_7_EVE, setCreateLockClock } from './season7'

// The room screen with the broadcast replaced by a double whose presentation state the test sets:
// 'playing', 'held' (the 3D scene still shows the last moments after the room clock) or 'ended'
// (the last play and the whistle are on screen). tests/multiplayer-match3d.test.tsx covers how the
// real broadcast reaches each state.
const presentation = vi.hoisted(() => ({
  state: 'held' as 'playing' | 'held' | 'ended',
  // A state for one fixture, over the default above.
  byFixture: {} as Record<string, 'playing' | 'held' | 'ended'>,
  listeners: new Set<() => void>(),
}))
vi.mock('../src/components/MultiplayerBroadcast', async () => {
  const { useEffect, useRef, useSyncExternalStore } = await import('react')
  const subscribe = (listener: () => void) => {
    presentation.listeners.add(listener)
    return () => { presentation.listeners.delete(listener) }
  }
  return {
    MultiplayerBroadcast: (props: {
      fixture: { id: string }
      onPresentation?: (fixtureId: string, state: 'playing' | 'held' | 'ended' | null) => void
    }) => {
      const { fixture, onPresentation } = props
      const state = useSyncExternalStore(subscribe, () => presentation.byFixture[fixture.id] ?? presentation.state)
      useEffect(() => { onPresentation?.(fixture.id, state) }, [fixture.id, state, onPresentation])
      const leave = useRef<() => void>(() => {})
      useEffect(() => { leave.current = () => onPresentation?.(fixture.id, null) }, [fixture.id, onPresentation])
      useEffect(() => () => leave.current(), [])
      return <div data-testid="broadcast">{fixture.id}</div>
    },
  }
})

const multiplayerMocks = vi.hoisted(() => ({
  request: vi.fn(),
  sessions: new Map<string, MultiplayerSession>(),
  onSnapshot: null as ((snapshot: MultiplayerSnapshot) => void) | null,
}))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  clearMultiplayerSessions: vi.fn(() => multiplayerMocks.sessions.clear()),
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: [] })),
  loadMultiplayerSessions: vi.fn(() => Array.from(multiplayerMocks.sessions.values())),
  loadMultiplayerSession: vi.fn((code: string) => multiplayerMocks.sessions.get(code.toUpperCase()) ?? null),
  multiplayerRequest: multiplayerMocks.request,
  removeMultiplayerSession: vi.fn((code: string) => multiplayerMocks.sessions.delete(code.toUpperCase())),
  saveMultiplayerSession: vi.fn((session: MultiplayerSession) => multiplayerMocks.sessions.set(session.roomCode.toUpperCase(), session)),
  connectMultiplayerRoom: vi.fn(async (_options: unknown, handlers: RoomConnectionHandlers) => {
    multiplayerMocks.onSnapshot = handlers.onSnapshot
    return { refresh: () => {}, flushChat: () => {}, recover: () => {}, dispose: () => { multiplayerMocks.onSnapshot = null } }
  }),
  watchMultiplayerRoom: vi.fn(async () => () => {}),
}))
vi.mock('../src/mpRoomTransport', () => ({ mpRoomRequest: vi.fn(), connectMpRoom: vi.fn() }))
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/clientBuildReload', () => ({ reloadForCurrentClientBuild: vi.fn(async () => {}) }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({ ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })),
  fetchPublicProfile: vi.fn(async () => ({ ok: false })),
  sendFriendRequest: vi.fn(async () => ({ ok: true })),
  watchDmInvalidations: vi.fn(() => () => {}),
}))
vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  toggleSound: () => false,
}))

const xi = (): XIEntry[] => ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE']
  .map((pos, index) => ({ pos, name: `Player ${index + 1}`, overall: 82 }) as XIEntry)

function authValue(): AuthValue {
  return {
    ready: true, session: null, userId: 'user-1', email: 'player@test.local', isRegistered: true,
    paid: true, renewsAt: null, provider: null, subscriptionActive: false, discordId: null,
    displayName: 'Host', displayNameChangedAt: null, cloudEnabled: true, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
  } as unknown as AuthValue
}

// A short fast round whose room clock is already over: without the broadcast, its actions are open.
function round(roundNumber: number, createdAt: string, extra: Partial<MultiplayerLiveState> = {}): MultiplayerLiveState {
  return {
    roundNumber, label: `Round ${roundNumber}`, createdAt, status: 'complete', phase: 'knockout',
    speed: 'fast', duration: 5,
    fixtures: [{
      id: `r${roundNumber}-m1`, homePlayerId: 'p1', awayPlayerId: 'p2', homeName: 'Host', awayName: 'Rival',
      homeGoals: 1, awayGoals: 0, duration: 5, broadcastDuration: 5, winnerPlayerId: 'p1', note: null,
      events: [{ minute: 1, team: 'home', scorer: 'Host' }],
    }],
    readyPlayerIds: [], eliminatedPlayerIds: [],
    ...extra,
  }
}

function snapshot(
  liveState: MultiplayerLiveState,
  status: MultiplayerSnapshot['room']['status'] = 'live',
  more: Array<[id: string, name: string]> = [],
): MultiplayerSnapshot {
  const player = (id: string, slot: number, name: string) => ({
    id, room_id: 'room-1', user_key: null, slot_number: slot, display_name: name, draft_status: 'confirmed' as const,
    picks_count: 11, average: 82, xi: xi(), confirmed_at: '2026-07-02T09:55:00.000Z',
    joined_at: '2026-07-02T09:50:00.000Z', last_seen_at: new Date().toISOString(),
  })
  return {
    room: {
      id: 'room-1', code: 'ABC123', visibility: 'private', competition: 'worldcup', league: 'selecoes',
      mode: 'worldcup', capacity: 2 + more.length, status, seed: 123, host_player_id: 'p1',
      current_round: liveState.roundNumber, live_state: liveState, settings: null,
      created_at: '2026-07-02T09:50:00.000Z', updated_at: new Date().toISOString(), started_at: '2026-07-02T09:55:00.000Z',
    },
    players: [player('p1', 1, 'Host'), player('p2', 2, 'Rival'), ...more.map(([id, name], index) => player(id, 3 + index, name))],
  }
}

const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'seat-1' }
const agoIso = (ms: number) => new Date(Date.now() - ms).toISOString()
const readyCalls = () => multiplayerMocks.request.mock.calls.filter(([action]) => action === 'mark_live_ready')

function setPresentation(state: typeof presentation.state) {
  act(() => {
    presentation.state = state
    for (const listener of presentation.listeners) listener()
  })
}

async function joinRoom(first: MultiplayerSnapshot, answers: Record<string, () => unknown> = {}) {
  multiplayerMocks.sessions.set(session.roomCode, session)
  multiplayerMocks.request.mockImplementation(async (action: string) => {
    if (answers[action]) return answers[action]()
    if (action === 'join_room') return { ok: true, snapshot: first, session }
    if (action === 'list_chat') return { ok: true, messages: [] }
    if (action === 'heartbeat') return { ok: true }
    return { ok: true, rooms: [], activeRooms: [] }
  })
  render(
    <AuthCtx.Provider value={authValue()}>
      <Multiplayer initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
    </AuthCtx.Provider>,
  )
  return screen.findByTestId('broadcast')
}

const settle = (ms = 300) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))

beforeEach(() => {
  resetServerClock()
  resetEngineSkew()
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  grantChatConsent('user-1')
  history.replaceState(null, '', '/')
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  multiplayerMocks.sessions.clear()
  multiplayerMocks.request.mockReset()
  multiplayerMocks.onSnapshot = null
  presentation.state = 'held'
  presentation.byFixture = {}
  presentation.listeners.clear()
})
beforeEach(openSeason7)
beforeEach(() => setCreateLockClock(SEASON_7_EVE))
afterEach(cleanup)

describe('room actions wait for the broadcast on screen to show the last play and the whistle', () => {
  it('keeps the manual Ready closed while the ending is held', async () => {
    const live = round(5, agoIso(10_000))
    const ready = snapshot({ ...live, readyPlayerIds: ['p1'] })
    await joinRoom(snapshot(live), { mark_live_ready: () => ({ ok: true, snapshot: ready }) })
    const wait = await screen.findByRole('button', { name: /Wait for all players/ }) as HTMLButtonElement
    expect(wait.disabled).toBe(true)
    await settle()
    expect(screen.queryByRole('button', { name: /Ready for next round/ })).toBeNull()

    setPresentation('ended')
    const button = await screen.findByRole('button', { name: /Ready for next round/ }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(readyCalls()).toHaveLength(1))
    expect(readyCalls()[0][1]).toMatchObject({ code: 'ABC123', playerId: 'p1' })
  })

  it('holds the auto-ready until the ending is shown, then confirms once', async () => {
    const live = round(5, agoIso(10_000))
    const ready = snapshot({ ...live, readyPlayerIds: ['p1'] })
    await joinRoom(snapshot(live), { mark_live_ready: () => ({ ok: true, snapshot: ready }) })
    fireEvent.click(await screen.findByRole('button', { name: 'Auto-ready: off' }))
    expect(await screen.findByRole('button', { name: 'Auto-ready: on' })).toBeTruthy()
    await settle()
    expect(readyCalls()).toHaveLength(0)

    setPresentation('ended')
    await waitFor(() => expect(readyCalls()).toHaveLength(1))
    await settle()
    expect(readyCalls()).toHaveLength(1)
  })

  it('keeps the auto-ready of a fresh broadcast from firing in the commit before its first report', async () => {
    const live = round(5, agoIso(10_000))
    setAutoReady('user-1', true)
    await joinRoom(snapshot(live), { mark_live_ready: () => ({ ok: true, snapshot: snapshot({ ...live, readyPlayerIds: ['p1'] }) }) })
    await settle()
    expect(readyCalls()).toHaveLength(0)
    setPresentation('ended')
    await waitFor(() => expect(readyCalls().length).toBeGreaterThan(0))
  })

  it('keeps the final recap closed while the ending of the final is held', async () => {
    const final = round(5, agoIso(10_000), { tournamentComplete: true, phase: 'finished', championPlayerId: 'p1', championName: 'Host' })
    await joinRoom(snapshot(final))
    const wait = await screen.findByRole('button', { name: /Wait for full time/ }) as HTMLButtonElement
    expect(wait.disabled).toBe(true)
    await settle()
    expect(readyCalls()).toHaveLength(0)

    setPresentation('ended')
    const recap = await screen.findByRole('button', { name: /See final recap/ }) as HTMLButtonElement
    expect(recap.disabled).toBe(false)
  })

  it('sends the ready of a seat whose campaign is over once, when the server has ended the round too', async () => {
    // The final, lost by the viewer. The server ends a round at the room clock plus the stoppage of
    // every match (holdMs), after the end on screen, and answers a ready sent before that with the
    // room unchanged.
    const createdAt = agoIso(10_000)
    const lost = { ...round(5, createdAt).fixtures[0], homeGoals: 0, awayGoals: 1, winnerPlayerId: 'p2', events: [{ minute: 1, team: 'away' as const, scorer: 'Rival' }] }
    const final = round(5, createdAt, {
      tournamentComplete: true, phase: 'finished', championPlayerId: 'p2', championName: 'Rival', holdMs: 6_000, fixtures: [lost],
    })
    const serverEndsAt = Date.parse(createdAt) + 90 * 60 + 6_000
    const sentAt: number[] = []
    await joinRoom(snapshot(final), {
      // A real round trip: the screen draws the request in flight before the answer comes.
      mark_live_ready: () => {
        sentAt.push(Date.now())
        const answer = Date.now() < serverEndsAt ? snapshot(final) : snapshot({ ...final, readyPlayerIds: ['p1'] }, 'finished')
        return new Promise((resolve) => setTimeout(() => resolve({ ok: true, snapshot: answer }), 40))
      },
    })
    setPresentation('ended')
    // Outside act: each answer renders before the next request, as in a browser.
    await waitFor(() => expect(screen.getByRole('button', { name: /See final recap/ })).toBeTruthy(), { timeout: 4_000 })
    await waitFor(() => expect(Date.now()).toBeGreaterThan(serverEndsAt + 1_000), { timeout: 4_000 })
    expect(sentAt).toHaveLength(1)
    expect(sentAt[0]).toBeGreaterThanOrEqual(serverEndsAt)
    expect(readyCalls()[0][1]).toMatchObject({ code: 'ABC123', playerId: 'p1' })
  })

  it('spaces the ready of a seat whose campaign is over when the server-time estimate runs ahead', async () => {
    // The estimate is 3 s ahead of the server: the ready leaves at once, 2 s before the server ends
    // the round, and is answered with the room unchanged. Each answer runs the ready again, so the
    // next one waits a second after the previous one instead of leaving on every answer.
    const createdAt = agoIso(9_400)
    const lost = { ...round(5, createdAt).fixtures[0], homeGoals: 0, awayGoals: 1, winnerPlayerId: 'p2', events: [{ minute: 1, team: 'away' as const, scorer: 'Rival' }] }
    const final = round(5, createdAt, {
      tournamentComplete: true, phase: 'finished', championPlayerId: 'p2', championName: 'Rival', holdMs: 6_000, fixtures: [lost],
    })
    const serverEndsAt = Date.parse(createdAt) + 90 * 60 + 6_000
    noteServerTime(new Date(Date.now() + 3_000).toISOString(), Date.now(), Date.now())
    const sentAt: number[] = []
    await joinRoom(snapshot(final), {
      mark_live_ready: () => {
        sentAt.push(Date.now())
        const answer = Date.now() < serverEndsAt ? snapshot(final) : snapshot({ ...final, readyPlayerIds: ['p1'] }, 'finished')
        return new Promise((resolve) => setTimeout(() => resolve({ ok: true, snapshot: answer }), 40))
      },
    })
    const endedAt = Date.now()
    setPresentation('ended')
    await waitFor(() => expect(sentAt.at(-1)).toBeGreaterThanOrEqual(serverEndsAt), { timeout: 6_000 })
    await new Promise((resolve) => setTimeout(resolve, 1_200))
    // The first ready is not held back by the spacing.
    expect(sentAt[0] - endedAt).toBeLessThan(500)
    expect(sentAt[0]).toBeLessThan(serverEndsAt)
    expect(sentAt.length).toBeGreaterThanOrEqual(2)
    expect(sentAt.length).toBeLessThanOrEqual(4)
    for (let i = 1; i < sentAt.length; i += 1) expect(sentAt[i] - sentAt[i - 1]).toBeGreaterThanOrEqual(990)
  }, 15_000)

  const nextRoundStarts = () => snapshot(round(6, new Date().toISOString()))
  const roundClosesIntoReady = (held: MultiplayerLiveState) => snapshot({ ...held, readyPlayerIds: ['p1', 'p2'] }, 'ready')
  it.each([
    { scenario: 'another client starts the next round', from: 'held' as const, next: nextRoundStarts },
    { scenario: 'the room closes the round into ready', from: 'held' as const, next: roundClosesIntoReady },
    // The local broadcast timer and the room snapshot tick apart: the next round can arrive before
    // the old broadcast's own clock reaches full time, with a 3D moment still to come.
    { scenario: 'another client starts the next round', from: 'playing' as const, next: nextRoundStarts },
    { scenario: 'the room closes the round into ready', from: 'playing' as const, next: roundClosesIntoReady },
  ])('keeps the unfinished ending on screen when $scenario while the broadcast is $from', async ({ from, next }) => {
    presentation.state = from
    const held = round(5, agoIso(10_000))
    await joinRoom(snapshot(held))
    expect(screen.getByTestId('broadcast').textContent).toBe('r5-m1')
    await waitFor(() => expect(multiplayerMocks.onSnapshot).not.toBeNull())

    act(() => multiplayerMocks.onSnapshot?.(next(held)))
    await settle()
    expect(screen.getByTestId('broadcast').textContent).toBe('r5-m1')
    expect(screen.getByText('Finishing this round broadcast before unlocking the room.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Ready for next round/ })).toBeNull()
    expect(readyCalls()).toHaveLength(0)

    // The old broadcast goes on to its last moments and whistle on the round it presents.
    if (from === 'playing') {
      setPresentation('held')
      await settle(100)
      expect(screen.getByTestId('broadcast').textContent).toBe('r5-m1')
      expect(screen.getByText('Finishing this round broadcast before unlocking the room.')).toBeTruthy()
    }
    setPresentation('ended')
    await waitFor(() => expect(screen.queryByText('Finishing this round broadcast before unlocking the room.')).toBeNull())
    expect(screen.queryByText('r5-m1')).toBeNull()
    expect(readyCalls()).toHaveLength(0)
  })

  it('keeps the held ending on screen when the ready deadline moves the room on', async () => {
    // The ready deadline of this round is long past: the seat is marked ready on the room's clock,
    // and the next round the server answers with waits behind the ending on screen.
    const held = round(5, agoIso(60_000))
    const nextRound = snapshot(round(6, new Date().toISOString()))
    await joinRoom(snapshot(held), { mark_live_ready: () => ({ ok: true, snapshot: nextRound }) })
    await waitFor(() => expect(readyCalls()).toHaveLength(1))
    expect(readyCalls()[0][1]).toMatchObject({ playerId: 'p1' })
    await settle()
    expect(screen.getByTestId('broadcast').textContent).toBe('r5-m1')
    expect(screen.getByText('Finishing this round broadcast before unlocking the room.')).toBeTruthy()
    expect(readyCalls()).toHaveLength(1)

    setPresentation('ended')
    await waitFor(() => expect(screen.getByTestId('broadcast').textContent).toBe('r6-m1'))
  })

  describe('another fixture watched after the player\'s own broadcast ended', () => {
    // Two fixtures this round. The viewer's own match ended on screen; the other one still holds a
    // delayed 3D moment (an extra-time goal) after the room clock.
    function twoFixtureRound(): MultiplayerSnapshot {
      const live = round(5, agoIso(10_000))
      return snapshot({
        ...live,
        fixtures: [...live.fixtures, {
          id: 'r5-m2', homePlayerId: 'p3', awayPlayerId: 'p4', homeName: 'Third', awayName: 'Fourth',
          homeGoals: 2, awayGoals: 1, duration: 5, broadcastDuration: 5, winnerPlayerId: 'p3', note: null,
          events: [{ minute: 2, team: 'home', scorer: 'Third' }, { minute: 4, team: 'away', scorer: 'Fourth' }, { minute: 5, team: 'home', scorer: 'Third' }],
        }],
      }, 'live', [['p3', 'Third'], ['p4', 'Fourth']])
    }

    async function watchTheOtherFixture(first: MultiplayerSnapshot) {
      presentation.byFixture = { 'r5-m1': 'ended', 'r5-m2': 'held' }
      const ready = { ...first, room: { ...first.room, live_state: { ...first.room.live_state!, readyPlayerIds: ['p1'] } } }
      await joinRoom(first, { mark_live_ready: () => ({ ok: true, snapshot: ready }) })
      expect(screen.getByTestId('broadcast').textContent).toBe('r5-m1')
      fireEvent.click(within(await screen.findByLabelText('Other live matches')).getByRole('button', { name: /Third/ }))
      await waitFor(() => expect(screen.getByTestId('broadcast').textContent).toBe('r5-m2'))
      await settle()
    }

    it('keeps the manual Ready open while the watched fixture is held', async () => {
      await watchTheOtherFixture(twoFixtureRound())
      expect(screen.queryByRole('button', { name: /Wait for all players/ })).toBeNull()
      const button = await screen.findByRole('button', { name: /Ready for next round/ }) as HTMLButtonElement
      expect(button.disabled).toBe(false)
      fireEvent.click(button)
      await waitFor(() => expect(readyCalls()).toHaveLength(1))
      expect(readyCalls()[0][1]).toMatchObject({ code: 'ABC123', playerId: 'p1' })
      expect(screen.getByTestId('broadcast').textContent).toBe('r5-m2')
    })

    it('does not defer the auto-ready behind the watched fixture', async () => {
      await watchTheOtherFixture(twoFixtureRound())
      fireEvent.click(await screen.findByRole('button', { name: 'Auto-ready: off' }))
      await waitFor(() => expect(readyCalls()).toHaveLength(1))
      await settle()
      expect(readyCalls()).toHaveLength(1)
    })

    it('still waits for the player\'s own fixture before the other one can be watched', async () => {
      presentation.byFixture = { 'r5-m1': 'held', 'r5-m2': 'ended' }
      await joinRoom(twoFixtureRound())
      await settle()
      const ticker = screen.queryByLabelText('Other live matches')
      if (ticker) expect(within(ticker).queryByRole('button', { name: /Third/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /Ready for next round/ })).toBeNull()
      expect(readyCalls()).toHaveLength(0)
    })
  })
})
