// @vitest-environment jsdom
//
// The guest lobby of /multi (onboarding, phase 3, remote flag onboarding_v1 through the guestLobby
// prop). With it off a visitor meets the sign-in panel, as before. With it on a visitor sees the
// lobby and its open rooms, may watch a room, and every action that takes a seat opens the account
// sheet instead of asking the server; the room asked for is joined after the sign-in. The
// createRoomRequest prop creates a public room with the lobby's settings and opens the invite share.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { AppHeader } from '../src/components/appShell/AppHeader'
import { resetFriendsStore } from '../src/friendsStore'
import { setLang } from '../src/i18n'
import type { MultiplayerSession, MultiplayerSnapshot } from '../src/multiplayer'
import type { MultiplayerRoomSummary } from '../src/multiplayerClient'
import {
  SEAT_AFTER_SIGNIN_KEY,
  SEAT_AFTER_SIGNIN_TTL_MS,
  rememberSeatAfterSignIn,
  takeSeatAfterSignIn,
} from '../src/multiplayerSeatResume'
import { Multiplayer } from '../src/screens/Multiplayer'
import { resetServerClock } from '../src/serverClock'
import { scopedStorageKey } from '../src/storageScope'
import { SEASON_7_EVE, openSeason7, setCreateLockClock } from './season7'

const guest = vi.hoisted(() => ({
  request: vi.fn(),
  myRooms: vi.fn(),
  sheetOpen: vi.fn(),
  friendsOverview: vi.fn(),
  sessions: new Map<string, { roomCode: string; playerId: string; playerToken: string }>(),
}))

vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: guest.sheetOpen,
}))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: guest.request,
  fetchMyMultiplayerRooms: guest.myRooms,
  clearMultiplayerSessions: vi.fn(() => guest.sessions.clear()),
  loadMultiplayerSessions: vi.fn(() => Array.from(guest.sessions.values())),
  loadMultiplayerSession: vi.fn((code: string) => guest.sessions.get(code.toUpperCase()) ?? null),
  removeMultiplayerSession: vi.fn((code: string) => guest.sessions.delete(code.toUpperCase())),
  saveMultiplayerSession: vi.fn((session: MultiplayerSession) => guest.sessions.set(session.roomCode.toUpperCase(), session)),
  connectMultiplayerRoom: vi.fn(async () => ({ refresh: () => {}, flushChat: () => {}, recover: () => {}, dispose: () => {} })),
}))
vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({ ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })),
  // The request of the friends store (the chat button of the shell lobby counts unread messages).
  fetchFriendsOverviewRequest: guest.friendsOverview,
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

// The actions that take a seat, or that read what only an account has. None may leave a visitor's screen.
const SEAT_ACTIONS = ['create_room', 'join_room', 'enter_quick', 'enter_weekend', 'enter_daily']
const ACCOUNT_ACTIONS = [...SEAT_ACTIONS, 'list_my_rooms', 'daily_status', 'update_display_name']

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
    ...overrides,
  } as AuthValue
}

const VISITOR: Partial<AuthValue> = { isRegistered: false, userId: null, email: null, displayName: null, session: null }

function roomSnapshot(code: string, status: 'lobby' | 'live' = 'lobby'): MultiplayerSnapshot {
  const now = new Date().toISOString()
  return {
    room: {
      id: `room-${code}`,
      code,
      visibility: 'public',
      competition: 'worldcup',
      league: 'selecoes',
      mode: 'worldcup',
      capacity: 8,
      status,
      seed: 123,
      host_player_id: 'p-host',
      current_round: 0,
      live_state: null,
      settings: null,
      created_at: now,
      updated_at: now,
      started_at: status === 'lobby' ? null : now,
    },
    players: [
      { id: 'p-host', room_id: `room-${code}`, user_key: null, slot_number: 1, display_name: 'Rival', draft_status: 'drafting', picks_count: 0, average: null, xi: null, confirmed_at: null, joined_at: now, last_seen_at: now },
    ],
  } as unknown as MultiplayerSnapshot
}

function summary(code: string, status: 'lobby' | 'live'): MultiplayerRoomSummary {
  return {
    room: { id: `room-${code}`, code, competition: 'worldcup', capacity: 8, status, visibility: 'public', settings: { lobbyReadyAt: null }, updated_at: new Date().toISOString() },
    humanCount: 1,
    onlineHumans: 1,
    confirmedHumans: 0,
    cpuCount: 0,
    hostName: 'Rival',
  }
}

const QUEUE = { competition: 'english', capacity: 20, code: null, humans: 0, lobbyReadyAt: null, playing: 0, nextCompetition: 'brasileirao_knockout', slotEndsAt: '2026-11-30T03:20:00.000Z', patronSeats: 2 }

function weekendEvent() {
  const day = 86_400_000
  const startsAt = new Date(Date.now() - day).toISOString()
  return { id: 'weekend-test', starts_at: startsAt, ends_at: new Date(Date.now() + day).toISOString(), patron_cutoff_at: startsAt, points_multiplier: 1.5, multiplier_starts_at: startsAt, settled_at: null }
}

function serve() {
  guest.request.mockImplementation(async (action: string, payload: Record<string, unknown> = {}) => {
    if (action === 'list_public') return { ok: true, rooms: [summary('OPEN12', 'lobby')], activeRooms: [summary('LIVE34', 'live')], quickPlay: QUEUE }
    if (action === 'weekend_status') return { ok: true, event: weekendEvent(), ranking: [] }
    if (action === 'get_room') return { ok: true, snapshot: roomSnapshot(String(payload.code), 'live') }
    if (action === 'join_room') return { ok: true, snapshot: roomSnapshot(String(payload.code)), session: { roomCode: String(payload.code), playerId: 'p-me', playerToken: 'token-me' } }
    if (action === 'create_room') return { ok: true, snapshot: roomSnapshot('NEW123'), session: { roomCode: 'NEW123', playerId: 'p-me', playerToken: 'token-me' } }
    return { ok: false, error: 'test-stop' }
  })
}

interface ScreenProps {
  auth?: Partial<AuthValue>
  guestLobby?: boolean
  initialCode?: string | null
  lobbyTab?: 'rooms' | 'arena'
  onSignIn?: () => void
  createRoomRequest?: number | null
  onCreateRoomRequestHandled?: (outcome: 'created' | 'failed' | 'signin') => void
}

// App keys the screen by the account, so a sign-in mounts it again.
function screenFor({ auth = {}, guestLobby = true, initialCode = null, lobbyTab, onSignIn = () => {}, createRoomRequest = null, onCreateRoomRequestHandled }: ScreenProps) {
  const value = authValue(auth)
  return (
    <AuthCtx.Provider value={value}>
      <Multiplayer
        key={value.userId ?? 'anonymous'}
        initialCode={initialCode}
        onBack={() => {}}
        onSignIn={onSignIn}
        guestLobby={guestLobby}
        lobbyTab={lobbyTab}
        createRoomRequest={createRoomRequest}
        onCreateRoomRequestHandled={onCreateRoomRequestHandled}
      />
    </AuthCtx.Provider>
  )
}

const actionsSent = () => guest.request.mock.calls.map(([action]) => action as string)
const seatRequests = () => actionsSent().filter((action) => SEAT_ACTIONS.includes(action))
const seatSheet = () => screen.queryByRole('dialog', { name: 'Sign in to take a seat' })

async function guestLobbyOnScreen(props: ScreenProps = {}) {
  const view = render(screenFor({ auth: VISITOR, ...props }))
  await screen.findByText(/OPEN12/)
  return view
}

/** The visible open room of the public board, by its code. */
function boardRoom(code: string): HTMLElement {
  const row = Array.from(document.querySelectorAll<HTMLElement>('.mpl-board .mpl-room')).find((node) => node.textContent?.includes(code))
  if (!row) throw new Error(`no room ${code} on the board`)
  return row
}

beforeEach(() => {
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  resetServerClock()
  history.replaceState(null, '', '/multi')
  guest.request.mockReset()
  guest.myRooms.mockReset().mockImplementation(async () => ({ ok: true, rooms: [] }))
  guest.sheetOpen.mockReset()
  guest.friendsOverview.mockReset().mockImplementation(async () => ({
    ok: true, me: { userKey: 'a'.repeat(64) }, friends: [{ unread: 2 }, { unread: 1 }], incoming: [], outgoing: [], blocked: [],
  }))
  resetFriendsStore()
  guest.sessions.clear()
  Reflect.deleteProperty(navigator, 'share')
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  serve()
})
beforeEach(openSeason7)
beforeEach(() => setCreateLockClock(SEASON_7_EVE))
afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(navigator, 'share')
})

describe('the guest lobby off', () => {
  it('keeps the sign-in panel for a visitor, with no room list and no request', async () => {
    const onSignIn = vi.fn()
    render(screenFor({ auth: VISITOR, guestLobby: false, onSignIn }))
    expect(screen.getByRole('heading', { name: 'Create an account to play online' })).toBeTruthy()
    expect(document.querySelector('.multiplayer-login-panel')).not.toBeNull()
    expect(document.querySelector('.mpl-board')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in or create account →' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(actionsSent().filter((action) => action !== 'weekend_status')).toEqual([])
    expect(seatSheet()).toBeNull()
  })

  it('is off unless App turns it on', () => {
    render(
      <AuthCtx.Provider value={authValue(VISITOR)}>
        <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>,
    )
    expect(screen.getByRole('heading', { name: 'Create an account to play online' })).toBeTruthy()
  })
})

describe('the guest lobby on, for a visitor', () => {
  it('lists the public rooms without the private ones, and asks nothing that needs an account', async () => {
    await guestLobbyOnScreen()
    expect(screen.queryByRole('heading', { name: 'Create an account to play online' })).toBeNull()
    expect(boardRoom('OPEN12')).toBeTruthy()
    expect(boardRoom('LIVE34')).toBeTruthy()
    expect(guest.request).toHaveBeenCalledWith('list_public', expect.objectContaining({ includePrivate: false }))
    expect(actionsSent().filter((action) => ACCOUNT_ACTIONS.includes(action))).toEqual([])
    expect(guest.myRooms).not.toHaveBeenCalled()
    // No error and no sheet on the way in, and no nickname editor with nothing to save it to.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(seatSheet()).toBeNull()
    expect(document.querySelector('#multiplayer-display-name')).toBeNull()
  })

  it('opens the account sheet on joining a room from the list, and sends no seat request', async () => {
    await guestLobbyOnScreen()
    fireEvent.click(within(boardRoom('OPEN12')).getByRole('button', { name: 'Join' }))
    const sheet = seatSheet()!
    expect(sheet).not.toBeNull()
    expect(sheet.classList.contains('overlay-sheet-panel')).toBe(true)
    expect(within(sheet).getByText('Room OPEN12')).toBeTruthy()
    expect(within(sheet).getByText(/the room keeps your seat/)).toBeTruthy()
    expect(guest.sheetOpen).toHaveBeenLastCalledWith('seat_account', 'multi')
    expect(seatRequests()).toEqual([])
    expect(JSON.parse(sessionStorage.getItem(SEAT_AFTER_SIGNIN_KEY)!)).toMatchObject({ code: 'OPEN12', source: 'public_list' })
  })

  it('opens the account sheet on joining by code', async () => {
    await guestLobbyOnScreen()
    fireEvent.change(screen.getByLabelText('Room code'), { target: { value: 'abc123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
    expect(within(seatSheet()!).getByText('Room ABC123')).toBeTruthy()
    expect(seatRequests()).toEqual([])
    expect(JSON.parse(sessionStorage.getItem(SEAT_AFTER_SIGNIN_KEY)!)).toMatchObject({ code: 'ABC123' })
  })

  it('opens the account sheet on creating a room, with no room to resume', async () => {
    await guestLobbyOnScreen()
    rememberSeatAfterSignIn('OLD999')
    fireEvent.click(screen.getByRole('button', { name: 'Create live room →' }))
    expect(seatSheet()).not.toBeNull()
    expect(document.querySelector('.mp-seat-sheet-code')).toBeNull()
    expect(seatRequests()).toEqual([])
    expect(sessionStorage.getItem(SEAT_AFTER_SIGNIN_KEY)).toBeNull()
  })

  it('opens the account sheet on "Play now" and on the Weekend League', async () => {
    await guestLobbyOnScreen()
    fireEvent.click(screen.getByRole('button', { name: 'Play now →' }))
    expect(seatSheet()).not.toBeNull()
    fireEvent.click(within(seatSheet()!).getByRole('button', { name: 'Not now' }))
    expect(seatSheet()).toBeNull()

    const weekendJoin = await screen.findByRole('button', { name: 'Play weekend challenge →' })
    await waitFor(() => expect((weekendJoin as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(weekendJoin)
    expect(seatSheet()).not.toBeNull()
    expect(guest.sheetOpen).toHaveBeenCalledTimes(2)
    expect(seatRequests()).toEqual([])
  })

  it('opens the account sheet on the daily Arena', async () => {
    // 20:30 in Brasília: an Arena window is open.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-25T23:30:00.000Z') })
    resetServerClock()
    // The Arena tab alone: the rooms tab, never visited, is not on the page.
    render(screenFor({ auth: VISITOR, lobbyTab: 'arena' }))
    const arena = await screen.findByRole('button', { name: /Open the Arena|Join the Arena/ })
    expect((arena as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(arena)
    expect(seatSheet()).not.toBeNull()
    expect(seatRequests()).toEqual([])
  })

  it('lets the visitor watch a room in progress without an account', async () => {
    await guestLobbyOnScreen()
    fireEvent.click(within(boardRoom('LIVE34')).getByRole('button', { name: 'Watch 👁' }))
    await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
    expect(guest.request).toHaveBeenCalledWith('get_room', { code: 'LIVE34' })
    expect(seatSheet()).toBeNull()
    expect(seatRequests()).toEqual([])
  })

  it('sends "Sign in or create account" to the sign-in, and "Not now" forgets the room', async () => {
    const onSignIn = vi.fn()
    await guestLobbyOnScreen({ onSignIn })
    fireEvent.click(within(boardRoom('OPEN12')).getByRole('button', { name: 'Join' }))
    fireEvent.click(within(seatSheet()!).getByRole('button', { name: 'Sign in or create account →' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
    expect(seatSheet()).toBeNull()
    expect(sessionStorage.getItem(SEAT_AFTER_SIGNIN_KEY)).not.toBeNull()

    fireEvent.click(within(boardRoom('OPEN12')).getByRole('button', { name: 'Join' }))
    fireEvent.click(within(seatSheet()!).getByRole('button', { name: 'Not now' }))
    expect(seatSheet()).toBeNull()
    expect(sessionStorage.getItem(SEAT_AFTER_SIGNIN_KEY)).toBeNull()
    expect(onSignIn).toHaveBeenCalledTimes(1)
  })

  it('opens a room link on the lobby with the account sheet of that room', async () => {
    await guestLobbyOnScreen({ initialCode: 'LINK77' })
    const sheet = await screen.findByRole('dialog', { name: 'Sign in to take a seat' })
    expect(within(sheet).getByText('Room LINK77')).toBeTruthy()
    expect((screen.getByLabelText('Room code') as HTMLInputElement).value).toBe('LINK77')
    expect(guest.sheetOpen).toHaveBeenCalledWith('seat_account', 'multi')
    expect(seatRequests()).toEqual([])
    expect(actionsSent()).not.toContain('get_room')
  })
})

describe('the room asked for, after the sign-in', () => {
  it('joins the room once the screen mounts with the account', async () => {
    const view = await guestLobbyOnScreen()
    fireEvent.click(within(boardRoom('OPEN12')).getByRole('button', { name: 'Join' }))
    fireEvent.click(within(seatSheet()!).getByRole('button', { name: 'Sign in or create account →' }))
    expect(seatRequests()).toEqual([])

    view.rerender(screenFor({ auth: {} }))
    await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
    expect(guest.request).toHaveBeenCalledWith('join_room', expect.objectContaining({ code: 'OPEN12' }))
    expect(seatRequests()).toEqual(['join_room'])
    expect(sessionStorage.getItem(SEAT_AFTER_SIGNIN_KEY)).toBeNull()
    expect(location.pathname).toBe('/multi/OPEN12')
  })

  it('joins the room of the link the visitor opened', async () => {
    const view = await guestLobbyOnScreen({ initialCode: 'LINK77' })
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Sign in to take a seat' })).getByRole('button', { name: 'Sign in or create account →' }))
    view.rerender(screenFor({ auth: {}, initialCode: 'LINK77' }))
    await waitFor(() => expect(guest.request).toHaveBeenCalledWith('join_room', expect.objectContaining({ code: 'LINK77' })))
  })

  it('does not join a room asked for more than 30 minutes ago, nor one of another link', async () => {
    rememberSeatAfterSignIn('OPEN12', 'public_list', Date.now() - SEAT_AFTER_SIGNIN_TTL_MS - 1000)
    const view = render(screenFor({ auth: {} }))
    await screen.findByText(/OPEN12/)
    expect(seatRequests()).toEqual([])
    view.unmount()

    rememberSeatAfterSignIn('OPEN12', 'public_list')
    render(screenFor({ auth: {}, initialCode: 'OTHER1' }))
    await screen.findByText(/OPEN12/)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(seatRequests()).toEqual([])
    expect(sessionStorage.getItem(SEAT_AFTER_SIGNIN_KEY)).toBeNull()
  })

  it('reads the kept room once', () => {
    rememberSeatAfterSignIn('abc123', 'manual_code', 1_000)
    expect(takeSeatAfterSignIn(1_000 + SEAT_AFTER_SIGNIN_TTL_MS)).toEqual({ code: 'ABC123', source: 'manual_code' })
    expect(takeSeatAfterSignIn(1_000)).toBeNull()
    rememberSeatAfterSignIn('abc123', undefined, 1_000)
    expect(takeSeatAfterSignIn(1_001 + SEAT_AFTER_SIGNIN_TTL_MS)).toBeNull()
  })
})

describe('a create room request', () => {
  it('creates a public room with the lobby settings, lands in it and opens the invite share', async () => {
    const share = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    const handled = vi.fn()
    render(screenFor({ auth: {}, createRoomRequest: 1, onCreateRoomRequestHandled: handled }))
    await waitFor(() => expect(handled).toHaveBeenCalledWith('created'))
    expect(guest.request).toHaveBeenCalledWith('create_room', expect.objectContaining({ visibility: 'public', competition: 'worldcup' }))
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(share).toHaveBeenCalledWith({ title: '38-0', url: expect.stringContaining('NEW123') })
    expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull()
    expect(handled).toHaveBeenCalledTimes(1)
    expect(actionsSent().filter((action) => action === 'create_room')).toHaveLength(1)
  })

  it('falls back to a competition a free account creates', async () => {
    localStorage.setItem(scopedStorageKey('38-0:multiplayer-preferences', 'user-1'), JSON.stringify({ competition: 'champions' }))
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn(async () => {}) })
    const handled = vi.fn()
    render(screenFor({ auth: {}, createRoomRequest: 7, onCreateRoomRequestHandled: handled }))
    await waitFor(() => expect(handled).toHaveBeenCalledWith('created'))
    const [, payload] = guest.request.mock.calls.find(([action]) => action === 'create_room')!
    expect(payload).toMatchObject({ visibility: 'public', competition: 'worldcup' })
  })

  it('reports a failure and shows the error', async () => {
    guest.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'create-limit-active' }
      return { ok: false, error: 'test-stop' }
    })
    const share = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    const handled = vi.fn()
    render(screenFor({ auth: {}, createRoomRequest: 2, onCreateRoomRequestHandled: handled }))
    await waitFor(() => expect(handled).toHaveBeenCalledWith('failed'))
    expect(document.querySelector('.multiplayer-msg')).not.toBeNull()
    expect(share).not.toHaveBeenCalled()
  })

  it('shares the room the player is in, and creates none', async () => {
    const share = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    const handled = vi.fn()
    const view = render(screenFor({ auth: {}, onCreateRoomRequestHandled: handled }))
    fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'OPEN12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
    await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    view.rerender(screenFor({ auth: {}, createRoomRequest: 5, onCreateRoomRequestHandled: handled }))
    await waitFor(() => expect(handled).toHaveBeenCalledWith('created'))
    await waitFor(() => expect(share).toHaveBeenCalledWith({ title: '38-0', url: expect.stringContaining('OPEN12') }))
    expect(actionsSent()).not.toContain('create_room')
  })

  it('asks a visitor for an account and reports the sign-in', async () => {
    const handled = vi.fn()
    render(screenFor({ auth: VISITOR, createRoomRequest: 3, onCreateRoomRequestHandled: handled }))
    await waitFor(() => expect(handled).toHaveBeenCalledWith('signin'))
    expect(seatSheet()).not.toBeNull()
    expect(guest.sheetOpen).toHaveBeenCalledWith('seat_account', 'multi')
    expect(seatRequests()).toEqual([])
    expect(handled).toHaveBeenCalledTimes(1)
  })

  it('reports the sign-in to a visitor of the old sign-in panel, which asks for it', async () => {
    const handled = vi.fn()
    render(screenFor({ auth: VISITOR, guestLobby: false, createRoomRequest: 4, onCreateRoomRequestHandled: handled }))
    await waitFor(() => expect(handled).toHaveBeenCalledWith('signin'))
    expect(screen.getByRole('heading', { name: 'Create an account to play online' })).toBeTruthy()
    expect(seatRequests()).toEqual([])
  })
})

// The app shell of a phone draws the lobby in the design of the Multi tab: a visitor of the guest
// lobby gets that lobby, with nothing left waiting for an account that is not there.
describe('the guest lobby in the app shell of a phone', () => {
  function phoneScreen(props: ScreenProps = {}) {
    return render(
      <AppShellProvider value rail={false}>
        <AppHeader title="Multi" titleAlways back={null} />
        <div className="app app-shell-on">{screenFor({ auth: VISITOR, ...props })}</div>
      </AppShellProvider>,
    )
  }

  it('shows the visitor the rooms to join and the rooms playing, with no "Your rooms" block and nothing left loading', async () => {
    phoneScreen()
    const board = await screen.findByRole('list', { name: 'Open to join' })
    expect(within(board).getByText(/OPEN12/)).toBeTruthy()
    // The rooms already playing have their own list under it.
    expect(within(screen.getByRole('list', { name: 'Live' })).getByText(/LIVE34/)).toBeTruthy()
    expect(document.querySelector('.multi-gate')).toBeNull()
    // "Your rooms" exists from the first room on, and a visitor has no account to have one: no
    // heading, no rows left waiting for an answer nobody asked for.
    expect(document.querySelector('.multi-mine')).toBeNull()
    expect(screen.queryByText('Your rooms')).toBeNull()
    expect(screen.queryByRole('status', { name: /Loading/ })).toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(actionsSent().filter((action) => ACCOUNT_ACTIONS.includes(action))).toEqual([])
    expect(guest.myRooms).not.toHaveBeenCalled()
  })

  it('opens the account sheet on joining a room of the list, and sends no seat request', async () => {
    phoneScreen()
    const board = await screen.findByRole('list', { name: 'Open to join' })
    fireEvent.click(within(board).getByRole('button', { name: 'Join' }))
    expect(seatSheet()).not.toBeNull()
    expect(guest.sheetOpen).toHaveBeenCalledWith('seat_account', 'multi')
    expect(seatRequests()).toEqual([])
  })

  it('keeps the card that asks for an account with the guest lobby off', () => {
    phoneScreen({ guestLobby: false })
    expect(document.querySelector('.multi-gate')).not.toBeNull()
    expect(screen.queryByRole('list', { name: 'Open to join' })).toBeNull()
  })

  // The chat button of the shell lobby counts the unread messages of the friends. A visitor has no
  // friends to ask about: the request would only come back refused (401).
  it('asks nothing about friends for a visitor, in the header of a phone and beside the rail of a desktop', async () => {
    const phone = phoneScreen()
    await screen.findByRole('list', { name: 'Open to join' })
    expect(document.querySelector('.app-header .multi-header-chat')).not.toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(guest.friendsOverview).not.toHaveBeenCalled()
    phone.unmount()

    render(
      <AppShellProvider value rail>
        <div className="app app-shell-on app-shell-rail">{screenFor({ auth: VISITOR })}</div>
      </AppShellProvider>,
    )
    await waitFor(() => expect(document.querySelector('.multi-desk-chat')).not.toBeNull())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(guest.friendsOverview).not.toHaveBeenCalled()
  })

  it('still counts the unread messages for a player with an account', async () => {
    phoneScreen({ auth: {} })
    expect(await screen.findByRole('button', { name: 'Chat with friends, 3 new messages' })).toBeTruthy()
    expect(guest.friendsOverview).toHaveBeenCalledTimes(1)
  })
})
