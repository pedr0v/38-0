// @vitest-environment jsdom
// The create form of the Multi lobby with Durable Object rooms (src/screens/Multiplayer.tsx +
// src/mpRoomCreateFlow.ts): with `mp_room_do` off (and no request of the account on record) the
// create is the legacy one exactly as before, and nothing of the record loads; on, the room is asked
// from mp-api through the record, a room that may exist shows with "try again" and "give it up", a
// create that sent nothing says why, and only a proof that mp-api holds no room lets the legacy
// create run.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SEASON_7_EVE, openSeason7, setCreateLockClock } from './season7'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { grantChatConsent } from '../src/chatModeration'
import { setLang } from '../src/i18n'
import type { MultiplayerRoomSummary, MultiplayerSession, MultiplayerSnapshot } from '../src/multiplayer'
import { fetchMyMultiplayerRooms, loadMultiplayerSessions } from '../src/multiplayerClient'
import type { MpRoomCreateOutcome } from '../src/mpRoomCreateFlow'
import type { MpRoomCreatePending } from '../src/mpRoomCreateRequest'
import { MP_ROOM_CREATE_MARK_KEY, MP_ROOM_SESSION_TOKEN } from '../src/mpRoomRoute'
import { scopedStorageKey } from '../src/storageScope'
import { Multiplayer } from '../src/screens/Multiplayer'

const flags = vi.hoisted(() => ({ mpRoomDo: false }))
const requests = vi.hoisted(() => ({ fn: vi.fn() }))
const flow = vi.hoisted(() => ({
  loads: 0,
  start: vi.fn(),
  retry: vi.fn(),
  giveUp: vi.fn(),
  pending: vi.fn(),
}))

vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/remoteFlags', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/remoteFlags')>()
  return { ...real, remoteFlagUnexposed: (key: string) => (key === 'mp_room_do' ? flags.mpRoomDo : real.remoteFlagUnexposed(key as never)) }
})
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: requests.fn,
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: [] })),
  connectMultiplayerRoom: vi.fn(async () => ({ refresh() {}, flushChat() {}, recover() {}, dispose() {} })),
  watchMultiplayerRoom: vi.fn(async () => () => {}),
  loadMultiplayerSessions: vi.fn(() => []),
  loadMultiplayerSession: vi.fn(() => null),
  saveMultiplayerSession: vi.fn(),
  removeMultiplayerSession: vi.fn(),
}))
// The screen reaches the record through this lazy door only (src/mpRoomCreateFlowLoad.ts).
vi.mock('../src/mpRoomCreateFlowLoad', () => ({
  loadMpRoomCreateFlow: async () => {
    flow.loads += 1
    return { startRoomCreate: flow.start, retryRoomCreate: flow.retry, giveUpRoomCreate: flow.giveUp, pendingRoomCreate: flow.pending }
  },
}))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  toggleSound: () => false,
}))

// A signed-in member (the create form of a member; the rest as the app's fallback).
function authValue(): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: null,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: true,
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
  }
}

const PENDING: MpRoomCreatePending = {
  userId: 'user-1',
  clientRequestId: 'room:request-0001',
  settings: { competition: 'worldcup', visibility: 'public', capacity: 4 },
  startedAt: 1,
}

function lobbySnapshot(code: string): MultiplayerSnapshot {
  return {
    room: {
      id: `room-${code}`,
      code,
      visibility: 'public',
      competition: 'worldcup',
      league: 'selecoes',
      mode: 'worldcup',
      capacity: 4,
      status: 'lobby',
      seed: 1,
      host_player_id: 'seat-1',
      current_round: 0,
      live_state: null,
      settings: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: null,
    },
    players: [{
      id: 'seat-1',
      room_id: `room-${code}`,
      user_key: null,
      slot_number: 1,
      display_name: 'Host',
      draft_status: 'joined',
      picks_count: 0,
      average: null,
      xi: null,
      confirmed_at: null,
      joined_at: new Date().toISOString(),
      last_seen_at: new Date().toISOString(),
    }],
  } as MultiplayerSnapshot
}

function renderLobby(props: Partial<Parameters<typeof Multiplayer>[0]> = {}) {
  return render(
    <AuthCtx.Provider value={authValue()}>
      <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} {...props} />
    </AuthCtx.Provider>,
  )
}

// The form, changed after a create: a private Encyclopedia room with Stars.
function changeForm(container: HTMLElement) {
  const card = createCard(container)
  fireEvent.click(within(card).getByRole('button', { name: /Private room/ }))
  fireEvent.click(within(card).getByRole('button', { name: /Encyclopedia/ }))
  fireEvent.click(within(card).getByRole('switch', { name: /Stars/ }))
  expect(within(card).getByRole('button', { name: /Private room/ }).getAttribute('aria-pressed')).toBe('true')
}

function createCard(container: HTMLElement): HTMLElement {
  return container.querySelector('.mpl-create') as HTMLElement
}

function clickCreate(container: HTMLElement) {
  fireEvent.click(within(createCard(container)).getByRole('button', { name: /Create live room/i }))
}

const legacyCreates = () => requests.fn.mock.calls.filter(([action]) => action === 'create_room')

beforeEach(async () => {
  await openSeason7()
  setCreateLockClock(SEASON_7_EVE)
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  grantChatConsent('user-1')
  history.replaceState(null, '', '/multi')
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  flags.mpRoomDo = false
  flow.loads = 0
  flow.start.mockReset()
  flow.retry.mockReset()
  flow.giveUp.mockReset()
  flow.pending.mockReset().mockResolvedValue(null)
  requests.fn.mockReset().mockImplementation(async (action: string) => {
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
    if (action === 'create_room') return { ok: false, error: 'test-stop' }
    return { ok: false, error: 'test-stop' }
  })
})

afterEach(() => {
  vi.clearAllTimers()
})

describe('creating a room with mp_room_do off', () => {
  it('is the legacy create exactly as before: the record is neither loaded nor read', async () => {
    const { container } = renderLobby()
    clickCreate(container)
    await waitFor(() => expect(legacyCreates()).toHaveLength(1))
    expect(legacyCreates()[0][1]).toMatchObject({ competition: expect.any(String), visibility: 'public', clientRequestId: expect.stringMatching(/^room-/) })
    expect(flow.loads).toBe(0)
    expect(flow.start).not.toHaveBeenCalled()
    expect(flow.pending).not.toHaveBeenCalled()
    expect(container.querySelector('.mpl-create-notice')).toBeNull()
  })
})

describe('creating a room with mp_room_do on', () => {
  beforeEach(() => {
    flags.mpRoomDo = true
  })

  it('a proof that mp-api holds no room (legacy) lets the legacy create run, once', async () => {
    flow.start.mockResolvedValue({ kind: 'legacy' } satisfies MpRoomCreateOutcome)
    const { container } = renderLobby()
    clickCreate(container)
    await waitFor(() => expect(legacyCreates()).toHaveLength(1))
    expect(flow.start).toHaveBeenCalledTimes(1)
    expect(flow.start.mock.calls[0][0]).toBe('user-1')
    expect(flow.start.mock.calls[0][1]).toMatchObject({ visibility: 'public', capacity: expect.any(Number), formationId: expect.any(String) })
    // The settings go as mp-api reads them: no 'balanced' style, no encyclopedia off.
    expect(flow.start.mock.calls[0][1]).not.toHaveProperty('playStyle', 'balanced')
  })

  it('a room that may exist shows with try again and give up, and never creates on the legacy runtime', async () => {
    flow.start.mockResolvedValue({ kind: 'pending', pending: PENDING, error: 'network' } satisfies MpRoomCreateOutcome)
    const { container } = renderLobby()
    clickCreate(container)
    const card = await screen.findByRole('alert')
    expect(card.textContent).toContain('Your room may already exist')
    expect(within(card).getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Give up this room' })).toBeTruthy()
    expect(container.querySelector('.mpl-create-notice')).not.toBeNull()
    // The create button again: the record answers pending, still no legacy create.
    clickCreate(container)
    await waitFor(() => expect(flow.start).toHaveBeenCalledTimes(2))
    expect(legacyCreates()).toHaveLength(0)
  })

  it('try again finds the room: the creator takes the seat on the room socket and the room opens', async () => {
    flow.start.mockResolvedValue({ kind: 'pending', pending: PENDING, error: 'network' } satisfies MpRoomCreateOutcome)
    flow.retry.mockResolvedValue({ kind: 'created', code: 'XYZ2345' } satisfies MpRoomCreateOutcome)
    const session: MultiplayerSession = { roomCode: 'XYZ2345', playerId: 'seat-1', playerToken: MP_ROOM_SESSION_TOKEN }
    requests.fn.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'join_room') return { ok: true, snapshot: lobbySnapshot('XYZ2345'), session }
      return { ok: false, error: 'test-stop' }
    })
    const { container } = renderLobby()
    clickCreate(container)
    const card = await screen.findByRole('alert')
    fireEvent.click(within(card).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(flow.retry).toHaveBeenCalledWith('user-1', 'room:request-0001'))
    await waitFor(() => expect(location.pathname).toBe('/multi/XYZ2345'))
    expect(requests.fn.mock.calls.find(([action]) => action === 'join_room')?.[1]).toMatchObject({ code: 'XYZ2345' })
    expect(legacyCreates()).toHaveLength(0)
  })

  it('a create that sent nothing says why, with try again; no legacy create', async () => {
    flow.start.mockResolvedValue({ kind: 'blocked', error: 'storage-failed' } satisfies MpRoomCreateOutcome)
    const { container } = renderLobby()
    clickCreate(container)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('This device could not save the room request, so nothing was sent. Try again.')
    flow.start.mockResolvedValue({ kind: 'legacy' } satisfies MpRoomCreateOutcome)
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(flow.start).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(legacyCreates()).toHaveLength(1))
    expect(container.querySelector('.mpl-create-notice')).toBeNull()
  })

  it('try again after a create that sent nothing sends what that create asked, not the form as it is now', async () => {
    flow.start.mockResolvedValueOnce({ kind: 'blocked', error: 'storage-failed' } satisfies MpRoomCreateOutcome)
    const { container } = renderLobby()
    clickCreate(container)
    const alert = await screen.findByRole('alert')
    const asked = flow.start.mock.calls[0][1]
    expect(asked).toMatchObject({ visibility: 'public' })
    expect(asked).not.toHaveProperty('encyclopedia')
    expect(asked).not.toHaveProperty('stars')
    changeForm(container)
    flow.start.mockResolvedValueOnce({ kind: 'legacy' } satisfies MpRoomCreateOutcome)
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(legacyCreates()).toHaveLength(1))
    expect(flow.start).toHaveBeenCalledTimes(2)
    expect(flow.start.mock.calls[1][1]).toEqual(asked)
    // The legacy create a proof allows is that same room too.
    expect(legacyCreates()[0][1]).toMatchObject({ visibility: 'public', competition: asked.competition, capacity: asked.capacity, formationId: asked.formationId, encyclopedia: false })
    expect(legacyCreates()[0][1]).not.toHaveProperty('stars')
  })

  it('try again after a blocked create asked by another screen keeps that screen\'s visibility, competition and size', async () => {
    flow.start.mockResolvedValueOnce({ kind: 'blocked', error: 'session-timeout' } satisfies MpRoomCreateOutcome)
    const handled = vi.fn()
    const { container } = renderLobby({ createRoomRequest: 1, onCreateRoomRequestHandled: handled })
    const alert = await screen.findByRole('alert')
    await waitFor(() => expect(handled).toHaveBeenCalledWith('failed'))
    const asked = flow.start.mock.calls[0][1]
    expect(asked).toMatchObject({ visibility: 'public' })
    changeForm(container)
    flow.start.mockResolvedValueOnce({ kind: 'blocked', error: 'storage-lock-failed' } satisfies MpRoomCreateOutcome)
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(flow.start).toHaveBeenCalledTimes(2))
    expect(flow.start.mock.calls[1][1]).toEqual(asked)
    // Blocked again: its try again is still the first ask.
    const again = await screen.findByText(/Another tab of the game is creating a room right now/)
    flow.start.mockResolvedValueOnce({ kind: 'legacy' } satisfies MpRoomCreateOutcome)
    fireEvent.click(within(again.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(legacyCreates()).toHaveLength(1))
    expect(flow.start.mock.calls[2][1]).toEqual(asked)
    expect(legacyCreates()[0][1]).toMatchObject({ visibility: 'public', competition: asked.competition, capacity: asked.capacity, encyclopedia: false })
  })

  it('try again on a request on record that sends nothing keeps that request on screen; never the form', async () => {
    flow.pending.mockResolvedValue(PENDING)
    flow.retry.mockResolvedValueOnce({ kind: 'blocked', error: 'storage-lock-failed' } satisfies MpRoomCreateOutcome)
    const { container } = renderLobby()
    const card = await screen.findByRole('alert')
    fireEvent.click(within(card).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(flow.retry).toHaveBeenCalledTimes(1))
    await waitFor(() => expect((within(container.querySelector('.mp-create-pending') as HTMLElement).getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(false))
    flow.retry.mockResolvedValueOnce({ kind: 'pending', pending: PENDING, error: 'network' } satisfies MpRoomCreateOutcome)
    fireEvent.click(within(container.querySelector('.mp-create-pending') as HTMLElement).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(flow.retry).toHaveBeenCalledTimes(2))
    expect(flow.retry).toHaveBeenLastCalledWith('user-1', 'room:request-0001')
    expect(flow.start).not.toHaveBeenCalled()
    expect(legacyCreates()).toHaveLength(0)
  })

  it.each([
    ['storage-lock-failed', 'Another tab of the game is creating a room right now.'],
    ['session-timeout', 'Your account took too long to respond and nothing was sent.'],
    ['account-changed', 'The account changed while the room was being created.'],
  ] as const)('blocked by %s says so', async (error, copy) => {
    flow.start.mockResolvedValue({ kind: 'blocked', error } satisfies MpRoomCreateOutcome)
    const { container } = renderLobby()
    clickCreate(container)
    expect((await screen.findByRole('alert')).textContent).toContain(copy)
    expect(legacyCreates()).toHaveLength(0)
  })

  it('a refusal shows its own message and creates nothing', async () => {
    flow.start.mockResolvedValue({ kind: 'refused', error: 'create-limit-active' } satisfies MpRoomCreateOutcome)
    const { container } = renderLobby()
    clickCreate(container)
    expect(await screen.findByText('You already have an active room. Finish it or leave it to create another.')).toBeTruthy()
    expect(legacyCreates()).toHaveLength(0)
  })

  it('a request on record shows after a reload; giving it up clears it, a give-up that fails says so', async () => {
    flow.pending.mockResolvedValue(PENDING)
    flow.giveUp.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const { container } = renderLobby()
    const card = await screen.findByRole('alert')
    expect(card.classList.contains('mp-create-pending')).toBe(true)
    expect(flow.pending).toHaveBeenCalledWith('user-1')
    fireEvent.click(within(card).getByRole('button', { name: 'Give up this room' }))
    expect(await screen.findByText('Could not give up the request right now. Try again.')).toBeTruthy()
    await waitFor(() => expect((within(container.querySelector('.mp-create-pending') as HTMLElement).getByRole('button', { name: 'Give up this room' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(within(container.querySelector('.mp-create-pending') as HTMLElement).getByRole('button', { name: 'Give up this room' }))
    await waitFor(() => expect(screen.queryByText('Your room may already exist')).toBeNull())
    expect(flow.giveUp).toHaveBeenLastCalledWith('user-1', 'room:request-0001')
  })
})

describe('creating a room with the switch turned off after the account asked mp-api', () => {
  it('still goes through the record: a request on record blocks a second room', async () => {
    localStorage.setItem(scopedStorageKey(MP_ROOM_CREATE_MARK_KEY, 'user-1'), '1')
    flow.start.mockResolvedValue({ kind: 'pending', pending: PENDING, error: null } satisfies MpRoomCreateOutcome)
    const { container } = renderLobby()
    await act(async () => {})
    clickCreate(container)
    expect((await screen.findByRole('alert')).textContent).toContain('Your room may already exist')
    expect(legacyCreates()).toHaveLength(0)
  })
})

// The lists of the lobby hold the rooms of mp-api while the switch is on (src/mpRoomLists.ts adds them
// under list_public and list_my_rooms, tests/mp-room-lists.test.ts): the screen takes a row with a
// 7-character code as any row, and its join goes to the room (src/mpRoomRoute.ts sends it to the socket).
describe('the way back to a room of a Durable Object, from the lists', () => {
  beforeEach(() => {
    flags.mpRoomDo = true
  })

  it('"Suas salas" lists a room of mp-api with no seat saved in this browser; Return joins it by its code', async () => {
    vi.mocked(fetchMyMultiplayerRooms).mockResolvedValue({
      ok: true,
      rooms: [{ code: 'DOROOM2', competition: 'worldcup', capacity: 4, status: 'lobby', role: 'host', playerId: 'seat-1', updatedAt: new Date().toISOString() }],
    })
    const session: MultiplayerSession = { roomCode: 'DOROOM2', playerId: 'seat-1', playerToken: MP_ROOM_SESSION_TOKEN }
    requests.fn.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'join_room') return { ok: true, snapshot: lobbySnapshot('DOROOM2'), session }
      return { ok: false, error: 'test-stop' }
    })
    try {
      const { container } = renderLobby()
      const saved = await waitFor(() => {
        const section = container.querySelector('.mpl-saved') as HTMLElement | null
        expect(section?.textContent).toContain('DOROOM2')
        return section as HTMLElement
      })
      expect(saved.textContent).toContain('active seat')
      fireEvent.click(within(saved).getAllByRole('button', { name: /Return/ })[0])
      await waitFor(() => expect(location.pathname).toBe('/multi/DOROOM2'))
      expect(requests.fn.mock.calls.find(([action]) => action === 'join_room')?.[1]).toMatchObject({ code: 'DOROOM2' })
    } finally {
      vi.mocked(fetchMyMultiplayerRooms).mockResolvedValue({ ok: true, rooms: [] })
    }
  })

  it('mp-api down: "Suas salas" keeps the legacy rooms (another device\'s included), adds the DO seats saved here, and says it may be incomplete', async () => {
    const now = new Date().toISOString()
    // ABC123: a legacy seat of another device (not saved here). Saved here: DOROOM3 (a DO room) and
    // OLD123 (a legacy room the legacy list no longer has: over).
    const saved: MultiplayerSession[] = [
      { roomCode: 'DOROOM3', playerId: 'seat-3', playerToken: MP_ROOM_SESSION_TOKEN },
      { roomCode: 'OLD123', playerId: 'seat-4', playerToken: 'legacy-token' },
    ]
    const otherDevice = { code: 'ABC123', competition: 'worldcup', capacity: 4, status: 'lobby', role: 'guest' as const, playerId: 'seat-1', updatedAt: now }
    vi.mocked(loadMultiplayerSessions).mockReturnValue(saved)
    requests.fn.mockImplementation(async (action: string) => action === 'list_public' ? { ok: true, rooms: [], activeRooms: [] } : { ok: false, error: 'test-stop' })
    try {
      vi.mocked(fetchMyMultiplayerRooms).mockResolvedValue({ ok: true, rooms: [otherDevice], partial: true })
      const partial = renderLobby()
      const section = await waitFor(() => {
        const node = partial.container.querySelector('.mpl-saved') as HTMLElement | null
        expect(node?.textContent).toContain('ABC123')
        expect(node?.textContent).toContain('DOROOM3')
        return node as HTMLElement
      })
      expect(section.textContent).not.toContain('OLD123')
      expect(section.textContent).toContain('active seats')
      expect(section.textContent).toContain('This list may be incomplete right now.')
      partial.unmount()

      // The whole list (mp-api answered): only the rooms it lists, no note.
      vi.mocked(fetchMyMultiplayerRooms).mockResolvedValue({ ok: true, rooms: [otherDevice] })
      const whole = renderLobby()
      const wholeSection = await waitFor(() => {
        const node = whole.container.querySelector('.mpl-saved') as HTMLElement | null
        expect(node?.textContent).toContain('ABC123')
        return node as HTMLElement
      })
      expect(wholeSection.textContent).not.toContain('DOROOM3')
      expect(wholeSection.textContent).not.toContain('incomplete')
    } finally {
      vi.mocked(fetchMyMultiplayerRooms).mockResolvedValue({ ok: true, rooms: [] })
      vi.mocked(loadMultiplayerSessions).mockReturnValue([])
    }
  })

  it('the open rooms list a public room of mp-api; Join enters it by its code', async () => {
    const listed: MultiplayerRoomSummary = {
      room: { id: 'room-DOPUB22', code: 'DOPUB22', competition: 'worldcup', capacity: 4, status: 'lobby', settings: { lobbyReadyAt: null }, updated_at: new Date().toISOString() },
      humanCount: 2,
      onlineHumans: 2,
      confirmedHumans: 0,
      cpuCount: 0,
      memberRoom: false,
      hostName: 'Ana',
      hostIsMember: false,
      hostIsAdmin: false,
    }
    const session: MultiplayerSession = { roomCode: 'DOPUB22', playerId: 'seat-2', playerToken: MP_ROOM_SESSION_TOKEN }
    requests.fn.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [listed], activeRooms: [] }
      if (action === 'join_room') return { ok: true, snapshot: lobbySnapshot('DOPUB22'), session }
      return { ok: false, error: 'test-stop' }
    })
    const { container } = renderLobby()
    const row = await waitFor(() => {
      const item = [...container.querySelectorAll('.mpl-room')].find((node) => node.textContent?.includes('DOPUB22')) as HTMLElement | undefined
      expect(item).toBeTruthy()
      return item as HTMLElement
    })
    expect(row.textContent).toContain('Ana')
    fireEvent.click(within(row).getByRole('button', { name: 'Join' }))
    await waitFor(() => expect(location.pathname).toBe('/multi/DOPUB22'))
    expect(requests.fn.mock.calls.find(([action]) => action === 'join_room')?.[1]).toMatchObject({ code: 'DOPUB22' })
  })
})
