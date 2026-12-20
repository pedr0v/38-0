// @vitest-environment jsdom
//
// A room on the real App when the account or the language changes. A room's seat belongs to the
// account that took it, so the screen drops the room when another account (or none) takes over.
// The address goes with it: it leaves /multi/<code> for the lobby's /multi. Signing in from no
// account, or from an anonymous one, leaves the address as it is; the screen opens that room again
// only for an account that already holds a seat in it.
// The language only changes the copy: the room keeps its one connection.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import type { XIEntry } from '../src/engine/sim'
import { setLang } from '../src/i18n'
import type { MultiplayerSession, MultiplayerSnapshot } from '../src/multiplayer'
import type { RoomConnectionHandlers } from '../src/multiplayerClient'

const room = vi.hoisted(() => ({
  request: vi.fn(),
  // Saved seats by account, as the real store keeps them.
  sessions: new Map<string, MultiplayerSession>(),
  handlers: null as RoomConnectionHandlers | null,
  connects: 0,
  disposes: 0,
}))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: vi.fn(async () => null) }))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: room.request,
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: [] })),
  loadMultiplayerSessions: vi.fn((userId: string | null) => Array.from(room.sessions.entries())
    .filter(([key]) => key.startsWith(`${userId}:`)).map(([, session]) => session)),
  loadMultiplayerSession: vi.fn((code: string, userId: string | null) => room.sessions.get(`${userId}:${code.toUpperCase()}`) ?? null),
  removeMultiplayerSession: vi.fn((code: string, userId: string | null) => room.sessions.delete(`${userId}:${code.toUpperCase()}`)),
  saveMultiplayerSession: vi.fn((session: MultiplayerSession, userId: string | null) => room.sessions.set(`${userId}:${session.roomCode.toUpperCase()}`, session)),
  connectMultiplayerRoom: vi.fn(async (_options: unknown, handlers: RoomConnectionHandlers) => {
    room.handlers = handlers
    room.connects += 1
    return { refresh: () => {}, flushChat: () => {}, recover: () => {}, dispose: () => { room.disposes += 1 } }
  }),
}))

const CODE = 'ABC123'
const SESSION: MultiplayerSession = { roomCode: CODE, playerId: 'p1', playerToken: 'token-1' }

function waitingRoom(): MultiplayerSnapshot {
  const now = new Date().toISOString()
  const player = (id: string, slot: number, name: string) => ({
    id, room_id: 'room-1', user_key: null, slot_number: slot, display_name: name,
    draft_status: 'drafting' as const, picks_count: 0, average: null, xi: null as XIEntry[] | null,
    confirmed_at: null, joined_at: now, last_seen_at: now,
  })
  return {
    room: {
      id: 'room-1', code: CODE, visibility: 'private', competition: 'worldcup', league: 'selecoes', mode: 'worldcup',
      capacity: 4, status: 'lobby', seed: 123, host_player_id: 'p1', current_round: 0, live_state: null, settings: null,
      created_at: now, updated_at: now, started_at: null,
    },
    players: [player('p1', 1, 'Host'), player('p2', 2, 'Rival')],
  } as MultiplayerSnapshot
}

function authOf(userId: string | null, isRegistered = userId !== null): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId, email: userId && `${userId}@test.invalid`,
    isRegistered, paid: false, patron: false, lifetimeMember: false, lifetimePatron: false, renewsAt: null, provider: null,
    subscriptionActive: false, discordId: null, displayName: userId ? 'Host' : null, displayNameChangedAt: null,
    favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: true }),
  } as AuthValue
}

let switchAccount: (userId: string | null, isRegistered?: boolean) => void = () => {}

/** The App on `path` for `first`, with a handle that hands the session to another account. */
async function renderApp(path: string, first: string | null, firstRegistered = first !== null) {
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }, { setActiveStorageUser }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/remoteFlags'),
    import('../src/storageScope'),
  ])
  await refreshRemoteFlags()
  setActiveStorageUser(first)
  function Session() {
    const [account, setAccount] = useState({ userId: first, isRegistered: firstRegistered })
    switchAccount = (next, isRegistered = next !== null) => {
      setActiveStorageUser(next)
      setAccount({ userId: next, isRegistered })
    }
    return (
      <AuthCtx.Provider value={authOf(account.userId, account.isRegistered)}>
        <App />
      </AuthCtx.Provider>
    )
  }
  render(<Session />)
}

const roomOnScreen = () => document.querySelector('.multiplayer-screen.room-edition') !== null

async function waitForRoom() {
  await waitFor(() => expect(roomOnScreen()).toBe(true))
  await waitFor(() => expect(room.handlers).not.toBeNull())
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  setLang('en')
  room.request.mockReset()
  room.request.mockImplementation(async (action: string) => {
    if (action === 'join_room') return { ok: true, snapshot: waitingRoom(), session: SESSION }
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
    return { ok: true }
  })
  room.sessions.clear()
  room.handlers = null
  room.connects = 0
  room.disposes = 0
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})

afterEach(async () => {
  cleanup()
  await vi.dynamicImportSettled()
  history.replaceState(null, '', '/')
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('the room address when the account changes', () => {
  it('goes back to the lobby address when another account takes over a room joined by its code', async () => {
    await renderApp('/multi', 'user-a')
    fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: CODE } })
    fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
    await waitForRoom()
    expect(location.pathname).toBe(`/multi/${CODE}`)

    await act(async () => { switchAccount('user-b') })

    await waitFor(() => expect(roomOnScreen()).toBe(false))
    expect(await screen.findByLabelText('Room code')).toBeTruthy()
    expect(location.pathname).toBe('/multi')
    // The next account's lobby does not hold the previous account's room in its code box.
    expect((screen.getByLabelText('Room code') as HTMLInputElement).value).toBe('')
  })

  it('goes back to the lobby address when the account that restored a room from its link leaves', async () => {
    room.sessions.set(`user-a:${CODE}`, SESSION)
    await renderApp(`/multi/${CODE}?via=invite`, 'user-a')
    await waitForRoom()
    expect(location.pathname).toBe(`/multi/${CODE}`)

    await act(async () => { switchAccount(null) })

    await waitFor(() => expect(roomOnScreen()).toBe(false))
    expect(location.pathname).toBe('/multi')
    expect(location.search).toBe('')
  })

  it('keeps the room link when a visitor signs in, and restores the seat the account holds in it', async () => {
    room.sessions.set(`user-a:${CODE}`, SESSION)
    await renderApp(`/multi/${CODE}`, null)
    await waitFor(() => expect(document.querySelector('.multiplayer-screen')).not.toBeNull())

    await act(async () => { switchAccount('user-a') })

    await waitForRoom()
    expect(location.pathname).toBe(`/multi/${CODE}`)
  })

  it('keeps the room link when an anonymous session signs in to an account', async () => {
    // Only a registered account's room leaves the address: an anonymous owner is a visitor here.
    room.sessions.set(`user-a:${CODE}`, SESSION)
    await renderApp(`/multi/${CODE}`, 'anon-1', false)
    await waitFor(() => expect(document.querySelector('.multiplayer-screen')).not.toBeNull())

    await act(async () => { switchAccount('user-a') })

    await waitForRoom()
    expect(location.pathname).toBe(`/multi/${CODE}`)
  })

  it('drops the invite mark with the code when the account that opened the invite leaves before joining', async () => {
    await renderApp(`/multi/${CODE}?via=invite`, 'user-a')
    await waitFor(() => expect(document.querySelector('.multiplayer-screen')).not.toBeNull())
    expect(location.search).toBe('?via=invite')

    await act(async () => { switchAccount('user-b') })

    await waitFor(() => expect(location.pathname).toBe('/multi'))
    expect(location.search).toBe('')
  })
})

describe('the room when the language changes in the site menu', () => {
  it.each([
    { lang: 'pt' as const, roomCode: 'Código da sala' },
    { lang: 'es' as const, roomCode: 'Código de sala' },
  ])('shows the room in $lang on the same connection', async ({ lang, roomCode }) => {
    await renderApp('/multi', 'user-a')
    fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: CODE } })
    fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
    await waitForRoom()
    expect(room.connects).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const option = Array.from(document.querySelectorAll<HTMLButtonElement>('.site-menu-langs button'))
      .find((button) => button.lang.startsWith(lang))
    expect(option).toBeTruthy()
    await act(async () => { fireEvent.click(option!) })

    await waitFor(() => expect(screen.getAllByText(roomCode).length).toBeGreaterThan(0))
    expect(document.documentElement.lang.startsWith(lang)).toBe(true)
    expect(roomOnScreen()).toBe(true)
    expect(location.pathname).toBe(`/multi/${CODE}`)
    expect(room.connects).toBe(1)
    expect(room.disposes).toBe(0)
  })
})
