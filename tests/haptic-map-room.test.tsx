// @vitest-environment jsdom
//
// Mobile rework, phase 5: the haptic map in a multiplayer room of the app shell (src/haptics.ts).
// Someone joining the room while I wait in it is medium (my own join is not), a room won is a title
// (heavy, once), and the error of a request is the error pattern, once per message on screen. With
// the shell off none of them fires. The room is the real screen over a mocked client, as in
// tests/app-shell-room.test.tsx.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import type { XIEntry } from '../src/engine/sim'
import { setLang } from '../src/i18n'
import type { MultiplayerSession, MultiplayerSnapshot } from '../src/multiplayer'
import type { RoomConnectionHandlers } from '../src/multiplayerClient'
import { Multiplayer } from '../src/screens/Multiplayer'
import { resetServerClock } from '../src/serverClock'
import { SEASON_7_EVE, openSeason7, setCreateLockClock } from './season7'

const room = vi.hoisted(() => ({
  request: vi.fn(),
  handlers: null as RoomConnectionHandlers | null,
  sessions: new Map<string, { roomCode: string; playerId: string; playerToken: string }>(),
  impact: vi.fn(async () => {}),
  notify: vi.fn(async () => {}),
}))

vi.mock('../src/nativeFeedback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeFeedback')>()),
  nativeImpact: room.impact,
  nativeNotify: room.notify,
}))
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: vi.fn(),
}))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: room.request,
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: [] })),
  clearMultiplayerSessions: vi.fn(() => room.sessions.clear()),
  loadMultiplayerSessions: vi.fn(() => Array.from(room.sessions.values())),
  loadMultiplayerSession: vi.fn((code: string) => room.sessions.get(code.toUpperCase()) ?? null),
  removeMultiplayerSession: vi.fn((code: string) => room.sessions.delete(code.toUpperCase())),
  saveMultiplayerSession: vi.fn((session: MultiplayerSession) => room.sessions.set(session.roomCode.toUpperCase(), session)),
  connectMultiplayerRoom: vi.fn(async (_options: unknown, handlers: RoomConnectionHandlers) => {
    room.handlers = handlers
    return { refresh: () => {}, flushChat: () => {}, recover: () => {}, dispose: () => {} }
  }),
}))
vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({ ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })),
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

const SESSION = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }

const xi = (): XIEntry[] => ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE']
  .map((pos, index) => ({ pos, name: `Player ${index + 1}`, overall: 82 })) as XIEntry[]

function authValue(): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    patron: false,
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
  } as AuthValue
}

/** A private World Cup room of four seats hosted by the viewer (p1); `names` are its human players. */
function roomSnapshot(status: 'lobby' | 'finished', names: readonly string[] = ['Host', 'Rival', 'Lia']): MultiplayerSnapshot {
  const now = new Date().toISOString()
  const drafted = status !== 'lobby'
  const player = (name: string, index: number) => ({
    id: `p${index + 1}`,
    room_id: 'room-1',
    user_key: null,
    slot_number: index + 1,
    display_name: name,
    draft_status: drafted ? 'confirmed' as const : 'drafting' as const,
    picks_count: drafted ? 11 : 0,
    average: drafted ? 82 : null,
    xi: drafted ? xi() : null,
    confirmed_at: drafted ? now : null,
    joined_at: now,
    last_seen_at: now,
  })
  return {
    room: {
      id: 'room-1',
      code: 'ABC123',
      visibility: 'private',
      competition: 'worldcup',
      league: 'selecoes',
      mode: 'worldcup',
      capacity: 4,
      status,
      seed: 123,
      host_player_id: 'p1',
      current_round: drafted ? 7 : 0,
      // The final, long over: Host beat Rival and lifted the cup.
      live_state: drafted ? {
        roundNumber: 7,
        label: 'Final',
        createdAt: '2026-07-02T10:00:00.000Z',
        status: 'complete',
        phase: 'knockout',
        speed: 'normal',
        fixtures: [{ id: 'r7-m1', homePlayerId: 'p1', awayPlayerId: 'p2', homeName: 'Host', awayName: 'Rival', homeGoals: 2, awayGoals: 1, events: [], winnerPlayerId: 'p1', note: null }],
        readyPlayerIds: [],
        eliminatedPlayerIds: ['p2', 'p3'],
        tournamentComplete: true,
        championPlayerId: 'p1',
        championName: 'Host',
      } : null,
      settings: null,
      created_at: now,
      updated_at: now,
      started_at: drafted ? now : null,
    },
    players: names.map(player),
  } as MultiplayerSnapshot
}

function serve(join: () => unknown) {
  room.request.mockImplementation(async (action: string) => {
    if (action === 'join_room') return join()
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
    return { ok: true }
  })
}

function renderScreen(shell: boolean) {
  return render(
    <AppShellProvider value={shell}>
      <div className={shell ? 'app app-shell-on' : 'app'}>
        <AuthCtx.Provider value={authValue()}>
          <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
        </AuthCtx.Provider>
      </div>
    </AppShellProvider>,
  )
}

/** Types the code and joins, as a player does: through the sheet in the shell, the code box outside it. */
async function joinByCode(shell: boolean) {
  if (shell && !screen.queryByLabelText('Room code')) fireEvent.click(await screen.findByRole('button', { name: 'I have a code' }))
  fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'ABC123' } })
  fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
}

async function enterRoom(snapshot: MultiplayerSnapshot, shell: boolean) {
  serve(() => ({ ok: true, snapshot, session: SESSION }))
  renderScreen(shell)
  await joinByCode(shell)
  await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
  await waitFor(() => expect(room.handlers).not.toBeNull())
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

const push = async (snapshot: MultiplayerSnapshot) => {
  await act(async () => { room.handlers!.onSnapshot(snapshot) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

beforeEach(() => {
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  resetServerClock()
  history.replaceState(null, '', '/multi')
  room.request.mockReset()
  room.handlers = null
  room.sessions.clear()
  room.impact.mockClear()
  room.notify.mockClear()
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
beforeEach(openSeason7)
beforeEach(() => setCreateLockClock(SEASON_7_EVE))

describe('the haptic map in a room of the app shell', () => {
  it('someone joining while I wait is medium; my own join is not, nor the same count again', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    expect(room.impact).not.toHaveBeenCalled()

    await push(roomSnapshot('lobby', ['Host', 'Rival', 'Lia', 'Bia']))
    expect(room.impact.mock.calls).toEqual([['MEDIUM']])
    // The same room again, and one who leaves: nothing.
    await push(roomSnapshot('lobby', ['Host', 'Rival', 'Lia', 'Bia']))
    await push(roomSnapshot('lobby', ['Host', 'Rival', 'Lia']))
    expect(room.impact).toHaveBeenCalledOnce()
    expect(room.notify).not.toHaveBeenCalled()
  })

  it('a room won is a title: heavy, once, when its headline shows after the last round', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    await push(roomSnapshot('finished'))
    await waitFor(() => expect(room.impact).toHaveBeenCalled())
    expect(room.impact.mock.calls).toEqual([['HEAVY']])
    // The room stays on view and keeps its snapshot coming: no second title.
    await push(roomSnapshot('finished'))
    expect(room.impact).toHaveBeenCalledOnce()
  })

  it('a finished room opened again taps nothing', async () => {
    await enterRoom(roomSnapshot('finished'), true)
    await push(roomSnapshot('finished'))
    expect(room.impact).not.toHaveBeenCalled()
  })

  it('the error of a request is the error pattern, once per message on screen', async () => {
    serve(() => ({ ok: false, error: 'rate-limit' }))
    renderScreen(true)
    await joinByCode(true)
    expect((await screen.findByRole('alert')).textContent).toContain('Too many requests')
    await waitFor(() => expect(room.notify).toHaveBeenCalled())
    expect(room.notify.mock.calls).toEqual([['ERROR']])
    expect(room.impact).not.toHaveBeenCalled()
  })
})

describe('the haptic map with the shell off', () => {
  it('a join, a room won and an error tap nothing', async () => {
    await enterRoom(roomSnapshot('lobby'), false)
    await push(roomSnapshot('lobby', ['Host', 'Rival', 'Lia', 'Bia']))
    await push(roomSnapshot('finished'))
    expect(room.impact).not.toHaveBeenCalled()
    expect(room.notify).not.toHaveBeenCalled()
  })

  it('an error taps nothing', async () => {
    serve(() => ({ ok: false, error: 'rate-limit' }))
    renderScreen(false)
    await joinByCode(false)
    expect((await screen.findByRole('alert')).textContent).toContain('Too many requests')
    expect(room.notify).not.toHaveBeenCalled()
  })
})
