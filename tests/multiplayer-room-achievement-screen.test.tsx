// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import type { MultiplayerPlayer, MultiplayerSnapshot } from '../src/multiplayer'
import type { RoomConnectionHandlers, RoomConnectionOptions } from '../src/multiplayerClient'
import { Multiplayer } from '../src/screens/Multiplayer'
import { resetEngineSkew } from '../src/engineSkew'
import { resetServerClock } from '../src/serverClock'

// The real Multiplayer screen around the room achievement notice: who the screen reads the room's
// awards for (the account that holds a seat of the room, never a viewer of the broadcast), and
// what it does with a result stored after the finished snapshot, a failed read and a leave.
const multiplayerMocks = vi.hoisted(() => ({
  connect: vi.fn(),
  request: vi.fn(),
  watch: vi.fn(),
  // The seats this browser kept, by room code.
  sessions: new Map<string, { roomCode: string; playerId: string; playerToken: string }>(),
}))

vi.mock('../src/clientBuildReload', () => ({ reloadForCurrentClientBuild: vi.fn() }))

vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  clearMultiplayerSessions: vi.fn(),
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: false, rooms: [] })),
  loadMultiplayerSessions: vi.fn(() => Array.from(multiplayerMocks.sessions.values())),
  loadMultiplayerSession: vi.fn((code: string) => multiplayerMocks.sessions.get(code.toUpperCase()) ?? null),
  multiplayerRequest: multiplayerMocks.request,
  removeMultiplayerSession: vi.fn((code: string) => multiplayerMocks.sessions.delete(code)),
  saveMultiplayerSession: vi.fn(),
  connectMultiplayerRoom: multiplayerMocks.connect,
  watchMultiplayerRoom: multiplayerMocks.watch,
}))

vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({
    ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [],
  })),
  watchDmInvalidations: vi.fn(() => () => {}),
}))

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  toggleSound: () => false,
}))

const ROOM_ID = 'b8a2fc8f-1da5-46b3-9084-373b09ce23ae'
const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
const award = { id: 'room-award', medal_key: 'milestone_rooms_gold', season_key: 'career-milestones', equipped: false }
const pending = { data: { awards: [], result_recorded: false }, error: null }
const awarded = { data: { awards: [award], result_recorded: true }, error: null }

// What multiplayer_achievements answers, read by read. Any other RPC of the screen gets no data.
const achievementReads = vi.fn()
const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => (
  name === 'multiplayer_achievements' ? achievementReads(args) : { data: null, error: null }
))

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: 'Host',
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
    ...overrides,
  }
}

function seat(id: string, slot: number, name: string, extra: Partial<MultiplayerPlayer> = {}): MultiplayerPlayer {
  return {
    id,
    room_id: ROOM_ID,
    user_key: null,
    slot_number: slot,
    display_name: name,
    draft_status: 'confirmed',
    picks_count: 11,
    average: 82,
    xi: null,
    confirmed_at: '2026-07-02T09:55:00.000Z',
    joined_at: '2026-07-02T09:50:00.000Z',
    last_seen_at: new Date().toISOString(),
    ...extra,
  }
}

/** A World Cup room in its final, broadcast an hour ago: live, or finished with the champion. */
function roomSnapshot(status: 'live' | 'finished'): MultiplayerSnapshot {
  return {
    room: {
      id: ROOM_ID,
      code: 'ABC123',
      visibility: 'private',
      competition: 'worldcup',
      league: 'selecoes',
      mode: 'worldcup',
      capacity: 4,
      status,
      seed: 123,
      host_player_id: 'p1',
      current_round: 7,
      live_state: {
        roundNumber: 7,
        label: 'Final',
        createdAt: new Date(Date.now() - 3_600_000).toISOString(),
        status: 'complete',
        phase: status === 'finished' ? 'finished' : 'knockout',
        speed: 'normal',
        ...(status === 'finished' ? { tournamentComplete: true, championPlayerId: 'p1', championName: 'Host' } : {}),
        fixtures: [{
          id: 'r7-m1',
          homePlayerId: 'p1',
          awayPlayerId: 'p2',
          homeName: 'Host',
          awayName: 'Rival',
          homeGoals: 2,
          awayGoals: 0,
          events: [],
          winnerPlayerId: 'p1',
          note: null,
          broadcastDuration: 1,
        }],
        readyPlayerIds: [],
        eliminatedPlayerIds: ['p2'],
      },
      settings: null,
      created_at: '2026-07-02T09:50:00.000Z',
      updated_at: '2026-07-02T10:00:00.000Z',
      started_at: '2026-07-02T09:55:00.000Z',
    },
    players: [
      seat('p1', 1, 'Host', { user_key: 'a'.repeat(64) }),
      seat('p2', 2, 'Rival', { user_key: 'b'.repeat(64) }),
    ],
  }
}

function renderScreen(initialCode: string | null = null, onPassport?: () => void, shell = false) {
  const ui = (userId?: string) => (
    <AppShellProvider value={shell}>
      <AuthCtx.Provider value={authValue(userId ? { userId } : {})}>
        <Multiplayer initialCode={initialCode} onBack={() => {}} onSignIn={() => {}} onPassport={onPassport} />
      </AuthCtx.Provider>
    </AppShellProvider>
  )
  const view = render(ui())
  return { ...view, switchAccount: (userId: string) => view.rerender(ui(userId)) }
}

function answerRoomRequests(as: 'player' | 'spectator', first: MultiplayerSnapshot) {
  multiplayerMocks.request.mockImplementation(async (action: string) => {
    if (action === 'join_room') return as === 'player' ? { ok: true, snapshot: first, session } : { ok: false, error: 'room-already-started' }
    if (action === 'get_room') return { ok: true, snapshot: first }
    if (action === 'list_chat') return { ok: true, messages: [] }
    if (action === 'heartbeat' || action === 'leave_room') return { ok: true }
    return { ok: true, rooms: [], activeRooms: [] }
  })
}

/** The room connection of the screen: `push` delivers a snapshot through it. */
function watchRoom() {
  let pushSnapshot: ((next: MultiplayerSnapshot) => void) | null = null
  multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (next: MultiplayerSnapshot) => void) => {
    pushSnapshot = onChange
    return () => {}
  })
  return { ready: () => !!pushSnapshot, push: (next: MultiplayerSnapshot) => act(() => pushSnapshot?.(next)) }
}

/** Opens the room by its code: as the holder of seat p1, or (the room already started) to watch it. */
async function openRoom(as: 'player' | 'spectator', first: MultiplayerSnapshot) {
  answerRoomRequests(as, first)
  const pushed = watchRoom()
  const view = renderScreen()
  fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
  fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
  if (as === 'spectator') fireEvent.click(await screen.findByRole('button', { name: /Watch/i }))
  expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
  await waitFor(() => expect(pushed.ready()).toBe(true))
  return { view, push: pushed.push }
}

/** A read of the awards answered by hand. */
function heldRead() {
  let answer: (value: unknown) => void = () => {}
  const promise = new Promise((resolve) => { answer = resolve })
  return { promise, answer }
}

const realWait = (ms: number) => act(() => new Promise<void>((resolve) => { setTimeout(resolve, ms) }))

beforeEach(() => {
  resetServerClock()
  resetEngineSkew()
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  achievementReads.mockReset().mockResolvedValue(awarded)
  rpc.mockClear()
  vi.mocked(getSupabase).mockResolvedValue({ rpc } as never)
  multiplayerMocks.request.mockReset()
  multiplayerMocks.sessions.clear()
  multiplayerMocks.watch.mockReset().mockResolvedValue(() => {})
  multiplayerMocks.connect.mockReset().mockImplementation(async (
    options: RoomConnectionOptions,
    handlers: RoomConnectionHandlers,
  ) => {
    const chat = await multiplayerMocks.request('list_chat', { code: options.code })
    if (chat?.ok) handlers.onChat?.(chat.messages ?? [], false)
    const stop = await multiplayerMocks.watch(options.roomId, options.code, handlers.onSnapshot)
    return { refresh: () => {}, flushChat: () => {}, recover: () => {}, dispose: () => stop?.() }
  })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const autoAbandonMs = 5 * 60 * 1_000
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const leaveRequests = () => multiplayerMocks.request.mock.calls.filter(([action]) => action === 'leave_room')

async function restoreRoom(first: MultiplayerSnapshot, { onPassport, shell }: { onPassport?: () => void; shell?: boolean } = {}) {
  multiplayerMocks.sessions.set(session.roomCode, session)
  answerRoomRequests('player', first)
  await act(async () => { renderScreen(session.roomCode, onPassport, shell) })
  expect(multiplayerMocks.connect.mock.lastCall?.[0]).toMatchObject({ roomId: ROOM_ID, session })
}

async function enterAsSpectator() {
  fireEvent.change(screen.getByLabelText('Room code'), { target: { value: session.roomCode } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Join room' })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Watch/i })) })
}

describe('the room achievement notice on the Multiplayer screen', () => {
  it('keeps the frame and Passport action in the finished room after auto-abandon clears the seat', async () => {
    setLang('pt')
    vi.useFakeTimers()
    const onPassport = vi.fn()
    await restoreRoom(roomSnapshot('finished'), { onPassport })
    expect(screen.getByText('Moldura desbloqueada')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ver no Passaporte' })).toBeTruthy()
    expect(achievementReads).toHaveBeenCalledExactlyOnceWith({ p_room_id: ROOM_ID })

    await advance(autoAbandonMs - 1)
    expect(leaveRequests()).toHaveLength(0)
    await advance(1_001)
    expect(leaveRequests()).toEqual([['leave_room', {
      code: session.roomCode, playerId: session.playerId, playerToken: session.playerToken, abandon: true,
    }]])
    expect(multiplayerMocks.connect.mock.lastCall?.[0]).toMatchObject({ roomId: ROOM_ID, session: undefined })
    expect(screen.getAllByText('Campeão definido: Host.').length).toBeGreaterThan(0)
    expect(screen.getByText('Moldura desbloqueada')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ver no Passaporte' }))
    expect(onPassport).toHaveBeenCalledOnce()
    expect(achievementReads).toHaveBeenCalledTimes(1)

    await advance(autoAbandonMs + 1_000)
    expect(leaveRequests()).toHaveLength(1)
    expect(achievementReads).toHaveBeenCalledTimes(1)
  })

  it('keeps the notice unread on another segment until returning to the match after auto-abandon', async () => {
    vi.useFakeTimers()
    const read = heldRead()
    achievementReads.mockReturnValueOnce(read.promise)
    await restoreRoom(roomSnapshot('finished'), { shell: true })
    fireEvent.click(screen.getByRole('tab', { name: 'Squads' }))
    expect(screen.getByRole('tab', { name: 'Squads', selected: true })).toBeTruthy()
    await act(async () => { read.answer(awarded) })
    const receipt = `38-0:achievement-seen:v1:room:user-1:${award.id}`
    expect(achievementReads).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Frame unlocked')).toBeNull()
    expect(localStorage.getItem(receipt)).toBeNull()

    await advance(autoAbandonMs + 1_000)
    expect(multiplayerMocks.connect.mock.lastCall?.[0]).toMatchObject({ roomId: ROOM_ID, session: undefined })
    expect(screen.queryByText('Frame unlocked')).toBeNull()
    expect(localStorage.getItem(receipt)).toBeNull()

    expect(screen.getByRole('tab', { name: 'Squads', selected: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Match' }))
    expect(screen.getByText('Frame unlocked')).toBeTruthy()
    expect(localStorage.getItem(receipt)).toBe('seen')
    expect(achievementReads).toHaveBeenCalledTimes(1)
  })

  it('does not read for the next account while the old seat is being cleared', async () => {
    const { view } = await openRoom('player', roomSnapshot('finished'))
    expect(await screen.findByText('Frame unlocked')).toBeTruthy()
    await act(async () => { view.switchAccount('user-2') })
    expect(screen.queryByText('Frame unlocked')).toBeNull()
    expect(achievementReads).toHaveBeenCalledTimes(1)
  })

  it('forgets the old seat when the player leaves and visits the same final again as a spectator', async () => {
    vi.useFakeTimers()
    const finished = roomSnapshot('finished')
    await restoreRoom(finished)
    await advance(autoAbandonMs + 1_000)
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    expect(screen.queryByText('Frame unlocked')).toBeNull()
    answerRoomRequests('spectator', finished)
    await enterAsSpectator()
    expect(screen.getAllByText(/^finished · watching without taking a seat/).length).toBeGreaterThan(0)
    expect(screen.queryByText('Frame unlocked')).toBeNull()
    expect(achievementReads).toHaveBeenCalledTimes(1)
  })

  it('never reads the awards of a room for an account that only watches it', async () => {
    // The answer a spectator would get: no award and no stored result, whatever the wait.
    achievementReads.mockResolvedValue(pending)
    const { push } = await openRoom('spectator', roomSnapshot('live'))
    expect(screen.getAllByText('watching').length).toBeGreaterThan(0)
    vi.useFakeTimers()
    await push(roomSnapshot('finished'))
    expect(screen.getAllByText(/^finished · watching without taking a seat/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Champion decided: Host.').length).toBeGreaterThan(0)
    expect(achievementReads).not.toHaveBeenCalled()
    await advance(autoAbandonMs + 1_000)
    expect(achievementReads).not.toHaveBeenCalled()
    expect(leaveRequests()).toHaveLength(0)
    expect(screen.queryByText('Frame unlocked')).toBeNull()
  })

  it('watching a room that is already over reads nothing either', async () => {
    achievementReads.mockResolvedValue(pending)
    await openRoom('spectator', roomSnapshot('finished'))
    expect((await screen.findAllByText(/^finished · watching without taking a seat/)).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Champion decided: Host.').length).toBeGreaterThan(0)
    await realWait(2_000)
    expect(achievementReads).not.toHaveBeenCalled()
    expect(screen.queryByText('Frame unlocked')).toBeNull()
  })

  it('shows the seat holder the award of a result stored after the finished snapshot', async () => {
    // The first read finds no stored result; the second one is answered by hand, after the commit.
    const second = heldRead()
    achievementReads.mockResolvedValueOnce(pending).mockReturnValueOnce(second.promise)
    const { push } = await openRoom('player', roomSnapshot('live'))
    expect(achievementReads).not.toHaveBeenCalled()
    await push(roomSnapshot('finished'))
    await waitFor(() => expect(achievementReads).toHaveBeenCalledTimes(2), { timeout: 6_000 })
    expect(achievementReads).toHaveBeenNthCalledWith(1, { p_room_id: ROOM_ID })
    expect(screen.queryByText('Frame unlocked')).toBeNull()
    await act(async () => { second.answer(awarded) })
    expect(await screen.findByText('Frame unlocked')).toBeTruthy()
    expect(screen.getByText('Rooms · Gold · Historical')).toBeTruthy()
    expect(achievementReads).toHaveBeenCalledTimes(2)
  })

  it('reads again for the seat holder after a read that failed', async () => {
    const second = heldRead()
    achievementReads.mockResolvedValueOnce({ data: null, error: { message: 'fetch failed' } }).mockReturnValueOnce(second.promise)
    await openRoom('player', roomSnapshot('finished'))
    await waitFor(() => expect(achievementReads).toHaveBeenCalledTimes(2), { timeout: 6_000 })
    expect(screen.queryByText('Frame unlocked')).toBeNull()
    await act(async () => { second.answer(awarded) })
    expect(await screen.findByText('Frame unlocked')).toBeTruthy()
    expect(achievementReads).toHaveBeenCalledTimes(2)
  })

  it('reads for the seat holder who reopens the finished room, and keeps the notice when the room is delivered again', async () => {
    // A reload of the final: the seat comes from the browser, the room from the first answer.
    multiplayerMocks.sessions.set('ABC123', session)
    answerRoomRequests('player', roomSnapshot('finished'))
    const pushed = watchRoom()
    renderScreen('ABC123')
    expect(await screen.findByText('Frame unlocked', undefined, { timeout: 4_000 })).toBeTruthy()
    expect(achievementReads).toHaveBeenCalledTimes(1)
    // A reconnection hands the same finished room over again.
    await waitFor(() => expect(pushed.ready()).toBe(true))
    await pushed.push(roomSnapshot('finished'))
    await pushed.push(roomSnapshot('finished'))
    await realWait(200)
    expect(screen.getByText('Frame unlocked')).toBeTruthy()
    expect(achievementReads).toHaveBeenCalledTimes(1)
  })

  it('stops reading when the seat holder leaves the room', async () => {
    achievementReads.mockResolvedValue(pending)
    await openRoom('player', roomSnapshot('finished'))
    await waitFor(() => expect(achievementReads).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    const readsAtLeave = achievementReads.mock.calls.length
    await waitFor(() => expect(screen.queryByRole('heading', { name: /World Cup · Classic/ })).toBeNull())
    // A reread was pending at the leave (the first one comes 1.5 s after the first read).
    await realWait(2_000)
    expect(achievementReads).toHaveBeenCalledTimes(readsAtLeave)
    expect(screen.queryByText('Frame unlocked')).toBeNull()
  })
})
