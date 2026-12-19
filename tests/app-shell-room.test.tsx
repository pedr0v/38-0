// @vitest-environment jsdom
//
// The multiplayer room and lobby in the app shell (mobile rework, phase 2): the code and the share
// button in the app header, the settings and the chat as sheets, the squads as a segment of the
// room, one action fixed to the bottom over the bar of the chat, and the two forms of the lobby as
// sheets. With the shell off the screen is the page it was: the "outside the app shell" block reads it.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider, RAIL_SWAP_SETTLE_MS } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { grantChatConsent, isMuted, muteUser } from '../src/chatModeration'
import { AppHeader } from '../src/components/appShell/AppHeader'
import type { XIEntry } from '../src/engine/sim'
import { setLang } from '../src/i18n'
import type { MultiplayerChatMessage, MultiplayerSession, MultiplayerSnapshot } from '../src/multiplayer'
import { fetchMyMultiplayerRooms, type RoomConnectionHandlers } from '../src/multiplayerClient'
import { NATIVE_BACK_REQUEST } from '../src/native'
import { maskProfanity } from '../src/profanity'
import { Multiplayer } from '../src/screens/Multiplayer'
import { resetServerClock } from '../src/serverClock'
import { createCssResolver } from './css-computed'
import { SEASON_7_EVE, openSeason7, setCreateLockClock } from './season7'

const room = vi.hoisted(() => ({
  request: vi.fn(),
  handlers: null as RoomConnectionHandlers | null,
  sessions: new Map<string, { roomCode: string; playerId: string; playerToken: string }>(),
  sheetOpen: vi.fn(),
}))

vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: room.sheetOpen,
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

// A private World Cup room of four seats: Host (the viewer, p1) hosts it, Rival wears a Patrono
// frame and Lia the member frame. Every player was seen now, so the room has its players online.
function roomSnapshot(status: 'lobby' | 'drafting' | 'ready' | 'live'): MultiplayerSnapshot {
  const now = new Date().toISOString()
  const drafted = status !== 'lobby'
  const player = (id: string, slot: number, name: string, frame: Record<string, unknown> = {}) => ({
    id,
    room_id: 'room-1',
    user_key: null,
    slot_number: slot,
    display_name: name,
    draft_status: drafted ? 'confirmed' as const : 'drafting' as const,
    picks_count: drafted ? 11 : 0,
    average: drafted ? 82 : null,
    xi: drafted ? xi() : null,
    confirmed_at: drafted ? now : null,
    joined_at: now,
    last_seen_at: now,
    ...frame,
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
      current_round: status === 'live' ? 4 : 0,
      live_state: status === 'live' ? {
        roundNumber: 5,
        label: 'Oitavas',
        createdAt: '2026-07-02T10:00:00.000Z',
        status: 'complete',
        phase: 'knockout',
        speed: 'normal',
        fixtures: [{ id: 'r5-m1', homePlayerId: 'p1', awayPlayerId: 'p2', homeName: 'Host', awayName: 'Rival', homeGoals: 1, awayGoals: 0, events: [], winnerPlayerId: 'p1', note: null }],
        readyPlayerIds: [],
        eliminatedPlayerIds: [],
      } : null,
      settings: null,
      created_at: now,
      updated_at: now,
      started_at: drafted ? now : null,
    },
    players: [
      player('p1', 1, 'Host'),
      player('p2', 2, 'Rival', { is_member: true, is_patron: true, equipped_frame_key: 'patron_aurora' }),
      player('p3', 3, 'Lia', { is_member: true, equipped_frame_key: 'member' }),
    ],
  } as MultiplayerSnapshot
}

// The waiting room with its players online: the countdown to the start runs.
function waitingRoomWithCountdown(): MultiplayerSnapshot {
  const snapshot = roomSnapshot('lobby')
  snapshot.room.settings = { lobbyReadyAt: new Date().toISOString() }
  return snapshot
}

function serveRoom(snapshot: MultiplayerSnapshot) {
  room.request.mockImplementation(async (action: string) => {
    if (action === 'join_room') return { ok: true, snapshot, session: SESSION }
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
    return { ok: true }
  })
}

function renderScreen(shell: boolean) {
  return render(
    <AppShellProvider value={shell}>
      {/* The header of the shell: the room fills its right side (AppHeaderActions). */}
      {shell && <AppHeader title="Multi" titleAlways back={null} />}
      <div className={shell ? 'app app-shell-on' : 'app'}>
        <AuthCtx.Provider value={authValue()}>
          <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
        </AuthCtx.Provider>
      </div>
    </AppShellProvider>,
  )
}

/** Joins the room by its code, as a player does: through the sheet in the shell, the code box outside it. */
async function enterRoom(snapshot: MultiplayerSnapshot, shell: boolean) {
  serveRoom(snapshot)
  const view = renderScreen(shell)
  if (shell) fireEvent.click(await screen.findByRole('button', { name: 'I have a code' }))
  fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'ABC123' } })
  fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
  await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
  await waitFor(() => expect(room.handlers).not.toBeNull())
  // The room is on screen while the join is still settling (its `busy` flag disables the buttons
  // of the room until the request chain ends): let it end before the test acts.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  return view
}

const chatMessage = (id: string, body: string): MultiplayerChatMessage => ({
  id, room_id: 'room-1', player_id: 'p2', display_name: 'Rival', body, created_at: new Date().toISOString(),
})

// The same room with an account on the seats of Rival and Lia: a player can be muted by it.
const RIVAL_KEY = 'b'.repeat(64)
const LIA_KEY = 'c'.repeat(64)
function roomWithAccounts(status: Parameters<typeof roomSnapshot>[0]): MultiplayerSnapshot {
  const snapshot = roomSnapshot(status)
  snapshot.players[1].user_key = RIVAL_KEY
  snapshot.players[2].user_key = LIA_KEY
  return snapshot
}
const liaMessage = (id: string, body: string): MultiplayerChatMessage => ({ ...chatMessage(id, body), player_id: 'p3', display_name: 'Lia' })
const chatLines = (within_: HTMLElement) => Array.from(within_.querySelectorAll('.chat-line:not(.is-system) > span'), (line) => line.textContent)
/** The back button of Android, as App sends it to what is open. True when something took it. */
function pressNativeBack(): boolean {
  const event = new Event(NATIVE_BACK_REQUEST, { cancelable: true })
  act(() => { window.dispatchEvent(event) })
  return event.defaultPrevented
}

const header = () => document.querySelector<HTMLElement>('.app-header')!
const bar = () => document.querySelector<HTMLElement>('.app-bottombar')
// The chat of the room on a phone: its bar on the bottom edge, and what the bar reads.
const chatBar = () => document.querySelector<HTMLElement>('.room-chatbar')
const chatBarButton = () => within(chatBar()!).getByRole('button', { name: /^Room chat/ })
const chatBarText = () => chatBar()!.querySelector<HTMLElement>('.room-chatbar-text')!
const chatBarCount = () => chatBar()!.querySelector('.room-chatbar-count')
const segment = (name: string) => screen.getByRole('tab', { name })
const seatClasses = () => Array.from(document.querySelectorAll('.player-seat'), (seat) => seat.className.replace(/\s+/g, ' ').trim())

beforeEach(() => {
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  grantChatConsent('user-1')
  resetServerClock()
  history.replaceState(null, '', '/multi')
  room.request.mockReset()
  room.sheetOpen.mockReset()
  room.handlers = null
  room.sessions.clear()
  Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(navigator, 'share')
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
beforeEach(openSeason7)
beforeEach(() => setCreateLockClock(SEASON_7_EVE))

describe('the lobby in the app shell', () => {
  it('opens the create form and the code box as sheets, each from its button', async () => {
    serveRoom(roomSnapshot('lobby'))
    const view = renderScreen(true)
    const create = await screen.findByRole('button', { name: 'Create room' })
    const join = screen.getByRole('button', { name: 'I have a code' })
    expect(create.closest('.mpl-shell-actions')).toBe(join.closest('.mpl-shell-actions'))
    // No card of the page holds a form: both wait in their sheets.
    expect(view.container.querySelector('.mpl-card.mpl-create, .mpl-card.mpl-join, .mpl-create-toggle')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByLabelText('Room code')).toBeNull()

    fireEvent.click(create)
    const createSheet = screen.getByRole('dialog', { name: 'Create room' })
    expect(createSheet.classList.contains('overlay-sheet-panel')).toBe(true)
    expect(room.sheetOpen).toHaveBeenLastCalledWith('create_room', 'multiplayer')
    // The same form: who joins, the competition, and its call to action.
    expect(within(createSheet).getByRole('button', { name: /Public room/ })).toBeTruthy()
    expect(createSheet.querySelector('.mpl-comps .mpl-comp')).not.toBeNull()
    expect(createSheet.querySelector('.mpl-cta .mpl-create-cta')).not.toBeNull()
    fireEvent.click(within(createSheet).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(join)
    const joinSheet = screen.getByRole('dialog', { name: 'Join with a code' })
    expect(room.sheetOpen).toHaveBeenLastCalledWith('join_room', 'multiplayer')
    // The sheet opens with the focus on the code field.
    expect(document.activeElement).toBe(within(joinSheet).getByLabelText('Room code'))
    expect(room.sheetOpen).toHaveBeenCalledTimes(2)
  })

  it('joins a room from the code sheet, and comes back to a lobby with no sheet open', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    expect(room.request).toHaveBeenCalledWith('join_room', expect.objectContaining({ code: 'ABC123' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // A waiting room has one way out: the player leaves, and the lobby shows its two buttons.
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    expect(await screen.findByRole('button', { name: 'I have a code' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('draws no "Your rooms" after a room while the seats are asked again: no heading, no grey rows, no empty block', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    // The list of the account is asked again on the way back: this answer never comes.
    vi.mocked(fetchMyMultiplayerRooms).mockImplementationOnce(() => new Promise(() => {}))
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    await screen.findByRole('button', { name: 'I have a code' })
    expect(await screen.findByRole('heading', { name: 'Open to join' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Your rooms' })).toBeNull()
    expect(screen.queryByRole('status', { name: 'Loading your rooms…' })).toBeNull()
    expect(screen.queryByText('No rooms yet')).toBeNull()
  })
})

describe('a room in the app shell', () => {
  it('puts the code and the share button in the app header, and not on the page; the chat is the bar at the bottom', async () => {
    const view = await enterRoom(roomSnapshot('lobby'), true)
    const code = within(header()).getByRole('button', { name: 'Copy the link of room ABC123' })
    expect(code.textContent).toBe('ABC123')
    expect(code.classList.contains('app-header-chip')).toBe(true)
    const share = within(header()).getByRole('button', { name: 'Invite to the room' })
    // The chat has one way in on a phone, its bar: the header has no chat button.
    expect(header().querySelector('.room-header-chat')).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Room chat/ })).toEqual([chatBarButton()])

    // The page repeats none of them, and has no floating chat button.
    expect(view.container.querySelector('.room-invitation, .room-code, .multiplayer-head, .chat-fab, .multiplayer-chat')).toBeNull()
    expect(view.container.querySelector('.multiplayer-screen')?.textContent).not.toContain('WhatsApp')
    // The page keeps one heading: the room.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('World Cup')

    // The code copies the link of the room, as "Copy link" does on the page.
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    fireEvent.click(code)
    await waitFor(() => expect(code.textContent).toBe('Copied!'))
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/\/ABC123$/))

    // The share button opens the share sheet of the phone, and falls back to the WhatsApp link.
    const nativeShare = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: nativeShare })
    fireEvent.click(share)
    await waitFor(() => expect(nativeShare).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringMatching(/\/ABC123$/) })))
    Reflect.deleteProperty(navigator, 'share')
    const opened: string[] = []
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { opened.push(this.href) })
    try {
      fireEvent.click(share)
      await waitFor(() => expect(opened).toHaveLength(1))
      expect(opened[0]).toMatch(/^https:\/\/wa\.me\/\?text=.*ABC123/)
    } finally {
      anchorClick.mockRestore()
    }
  })

  it('opens the settings of the room as a sheet', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Room settings/ }))
    const sheet = screen.getByRole('dialog', { name: 'Room settings' })
    expect(sheet.classList.contains('overlay-sheet-panel')).toBe(true)
    expect(room.sheetOpen).toHaveBeenLastCalledWith('room_settings', 'multiplayer')
    // What the room is, and the toggles the page shows beside its actions.
    expect(sheet.textContent).toContain('World Cup')
    expect(sheet.textContent).toContain('Room host')
    const autoReady = within(sheet).getByRole('button', { name: 'Auto-ready: off' })
    fireEvent.click(autoReady)
    expect(within(sheet).getByRole('button', { name: 'Auto-ready: on' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(sheet).getByRole('button', { name: /Auto-start/ })).toBeTruthy()

    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens the chat as a sheet from its bar, which counts the unread messages', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    const chatButton = chatBarButton
    expect(chatButton().getAttribute('aria-haspopup')).toBe('dialog')
    expect(chatBarCount()).toBeNull()
    expect(chatBar()!.classList.contains('has-unread')).toBe(false)

    // Two messages arrive with the chat closed: the bar counts them.
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'first message'), chatMessage('m2', 'second message')], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('2'))
    expect(chatButton().getAttribute('aria-label')).toBe('Room chat, 2 new messages')
    expect(chatBar()!.classList.contains('has-unread')).toBe(true)

    fireEvent.click(chatButton())
    const sheet = screen.getByRole('dialog', { name: 'Room chat' })
    expect(sheet.classList.contains('overlay-sheet-panel')).toBe(true)
    expect(room.sheetOpen).toHaveBeenLastCalledWith('room_chat', 'multiplayer')
    expect(Array.from(sheet.querySelectorAll('.chat-line:not(.is-system) > span'), (line) => line.textContent)).toEqual(['first message', 'second message'])
    // The chat is the same one: its filter, its form, its friends tab.
    expect(within(sheet).getByRole('button', { name: /Profanity filter/ })).toBeTruthy()
    expect(within(sheet).getByPlaceholderText('Send a message...')).toBeTruthy()
    expect(within(sheet).getByRole('tab', { name: 'friends' })).toBeTruthy()
    // Read: the count is gone, and a message that arrives with the chat open does not bring it back.
    expect(chatBarCount()).toBeNull()
    act(() => { room.handlers?.onChat?.([chatMessage('m3', 'third message')], true) })
    await waitFor(() => expect(sheet.textContent).toContain('third message'))
    expect(chatBarCount()).toBeNull()

    // Closed again, the next message counts.
    fireEvent.click(within(sheet).getByRole('button', { name: 'collapse chat' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { room.handlers?.onChat?.([chatMessage('m4', 'fourth message')], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))
  })

  // What the connection of a Durable Object room says when the room took lines back (it forgot a
  // deleted account, src/mpRoomTransport.ts): the lines it still has, then the same lines as chat
  // that is not new.
  const roomChatIs = (lines: MultiplayerChatMessage[]) => act(() => {
    room.handlers?.onChatHistory?.(lines)
    room.handlers?.onChat?.(lines, false)
  })

  it('takes a line the room took back off the chat, its bar and its count, and counts nothing as new', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    const rival = chatMessage('m2', 'second message')
    const lia = liaMessage('m3', 'third message')
    act(() => { room.handlers?.onChat?.([rival, lia], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('2'))
    expect(chatBarText().textContent).toBe('Lia third message')

    // The room no longer has the line of Lia, and it has an older line this chat never showed.
    const older = { ...chatMessage('m1', 'first message'), created_at: new Date(Date.now() - 60_000).toISOString() }
    roomChatIs([older, rival])
    await waitFor(() => expect(chatBarText().textContent).toBe('Rival second message'))
    expect(chatBarCount()?.textContent).toBe('1')

    // No line left in the room: none on the page, none counted.
    roomChatIs([])
    await waitFor(() => expect(chatBarText().textContent).toBe('Room chat'))
    expect(chatBarCount()).toBeNull()
    expect(chatBar()!.classList.contains('has-unread')).toBe(false)
    fireEvent.click(chatBarButton())
    const sheet = screen.getByRole('dialog', { name: 'Room chat' })
    expect(chatLines(sheet)).toEqual([])
    expect(within(sheet).getByText('No messages yet.')).toBeTruthy()
  })

  it('lowers the count by the unread lines that left, not by a line the player had read', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    const read = chatMessage('m1', 'first message')
    act(() => { room.handlers?.onChat?.([read], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))
    fireEvent.click(chatBarButton())
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Room chat' })).getByRole('button', { name: 'collapse chat' }))
    expect(chatBarCount()).toBeNull()

    const unread = liaMessage('m2', 'second message')
    const other = liaMessage('m3', 'third message')
    act(() => { room.handlers?.onChat?.([unread, other], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('2'))
    // The line the player had read leaves: the two unread ones still count.
    roomChatIs([unread, other])
    await waitFor(() => expect(chatBarText().textContent).toBe('Lia third message'))
    expect(chatBarCount()?.textContent).toBe('2')
    // One of them leaves.
    roomChatIs([other])
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))
    // The same answer again changes nothing.
    roomChatIs([other])
    expect(chatBarCount()?.textContent).toBe('1')
    fireEvent.click(chatBarButton())
    expect(chatLines(screen.getByRole('dialog', { name: 'Room chat' }))).toEqual(['third message'])
  })

  it('keeps the count of a line that only fell behind a history filling the chat, and lowers it when the history is shorter', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    const at = Date.now()
    const line = (index: number): MultiplayerChatMessage => ({ ...liaMessage(`n${String(index).padStart(2, '0')}`, `line ${index}`), created_at: new Date(at + index * 1000).toISOString() })
    const old = [chatMessage('m1', 'first message'), chatMessage('m2', 'second message')].map((message) => ({ ...message, created_at: new Date(at - 60_000).toISOString() }))
    act(() => { room.handlers?.onChat?.(old, true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('2'))

    // The page was away while 40 lines were written: the room's answer holds them and not the two
    // old ones. Nothing says those were taken back, and the cap of the chat drops them as it would
    // have with the socket open: the count stays, the lines that came while away are not counted.
    const newer = Array.from({ length: 40 }, (_, index) => line(index + 1))
    roomChatIs(newer)
    await waitFor(() => expect(chatBarText().textContent).toBe('Lia line 40'))
    expect(chatBarCount()?.textContent).toBe('2')
  })

  it('lowers the count for a line older than a history that does not fill the chat: the room has no such line', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    const at = Date.now()
    const old = [chatMessage('m1', 'first message'), chatMessage('m2', 'second message')].map((message) => ({ ...message, created_at: new Date(at - 60_000).toISOString() }))
    act(() => { room.handlers?.onChat?.(old, true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('2'))
    const newer = Array.from({ length: 39 }, (_, index): MultiplayerChatMessage => (
      { ...liaMessage(`n${String(index).padStart(2, '0')}`, `line ${index + 1}`), created_at: new Date(at + index * 1000).toISOString() }
    ))
    roomChatIs(newer)
    await waitFor(() => expect(chatBarText().textContent).toBe('Lia line 39'))
    expect(chatBarCount()).toBeNull()
    fireEvent.click(chatBarButton())
    expect(chatLines(screen.getByRole('dialog', { name: 'Room chat' }))).toHaveLength(39)
  })

  it('starts the lines it counts over with the room: a line counted in an earlier visit lowers nothing', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    const earlier = chatMessage('m1', 'first message')
    act(() => { room.handlers?.onChat?.([earlier], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))

    // Out and in again, without ever opening the chat: the room gives its history, then a new line.
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    fireEvent.click(await screen.findByRole('button', { name: 'I have a code' }))
    room.handlers = null
    fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
    await waitFor(() => expect(room.handlers).not.toBeNull())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    roomChatIs([earlier])
    expect(chatBarCount()).toBeNull()
    const fresh = liaMessage('m2', 'second message')
    act(() => { room.handlers?.onChat?.([fresh], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))

    // The line of the earlier visit is taken back: it is not the one this visit counted.
    roomChatIs([fresh])
    await waitFor(() => expect(chatBarText().textContent).toBe('Lia second message'))
    expect(chatBarCount()?.textContent).toBe('1')
    fireEvent.click(chatBarButton())
    expect(chatLines(screen.getByRole('dialog', { name: 'Room chat' }))).toEqual(['second message'])
  })

  it('takes no line off the chat for what the connection of the room the player left says', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    const left = room.handlers!
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    fireEvent.click(await screen.findByRole('button', { name: 'I have a code' }))
    const base = roomSnapshot('lobby')
    const other: MultiplayerSnapshot = {
      room: { ...base.room, id: 'room-2', code: 'XYZ789' },
      players: base.players.map((player) => ({ ...player, room_id: 'room-2' })),
    }
    room.request.mockImplementation(async (action: string) => (
      action === 'join_room' ? { ok: true, snapshot: other, session: { ...SESSION, roomCode: 'XYZ789' } }
        : action === 'list_public' ? { ok: true, rooms: [], activeRooms: [] } : { ok: true }
    ))
    room.handlers = null
    fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'XYZ789' } })
    fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
    await waitFor(() => expect(room.handlers).not.toBeNull())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(room.handlers).not.toBe(left)
    act(() => { room.handlers?.onChat?.([{ ...chatMessage('m1', 'first message'), room_id: 'room-2' }], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))

    // The first room, late: it has no line. That is not this room's chat.
    act(() => { left.onChatHistory?.([]) })
    expect(chatBarText().textContent).toBe('Rival first message')
    expect(chatBarCount()?.textContent).toBe('1')
  })

  // The legacy chat is read after a cursor: an answer holds what is new, never the whole chat, and
  // its connection says nothing more (tests/multiplayer-connection.test.ts).
  it('takes no line back when a chat answer brings fewer lines, as every answer of the legacy chat does', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    const first = chatMessage('m1', 'first message')
    const second = liaMessage('m2', 'second message')
    act(() => { room.handlers?.onChat?.([first, second], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('2'))
    act(() => { room.handlers?.onChat?.([second], false) })
    act(() => { room.handlers?.onChat?.([], false) })
    act(() => { room.handlers?.onChat?.([], true) })
    expect(chatBarCount()?.textContent).toBe('2')
    expect(chatBarText().textContent).toBe('Lia second message')
    fireEvent.click(chatBarButton())
    expect(chatLines(screen.getByRole('dialog', { name: 'Room chat' }))).toEqual(['first message', 'second message'])
  })

  it('opens the actions of a player from a line of the open chat: a mute hides the lines, and the back button closes the actions first', async () => {
    await enterRoom(roomWithAccounts('lobby'), true)
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'first message'), liaMessage('m2', 'second message')], false) })
    fireEvent.click(chatBarButton())
    const sheet = screen.getByRole('dialog', { name: 'Room chat' })
    await waitFor(() => expect(chatLines(sheet)).toEqual(['first message', 'second message']))

    // "⋯" of the line of Rival: the actions open with the chat still open under them. They are
    // drawn in the page, not in the sheet (the stylesheets put the sheet one layer under them).
    fireEvent.click(within(sheet).getByRole('button', { name: 'Actions for Rival' }))
    const actions = screen.getByRole('dialog', { name: 'Actions for Rival' })
    expect(actions.className).toBe('choice-overlay')
    expect(sheet.contains(actions)).toBe(false)
    expect(document.querySelector('.app')!.contains(actions)).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Room chat' })).toBe(sheet)
    // The report of the line the player tapped is offered too.
    expect(within(actions).getByText('“first message”')).toBeTruthy()

    // Mute for an hour: the actions say so and the chat under them loses the lines of Rival.
    fireEvent.click(within(actions).getByRole('button', { name: '1h' }))
    expect(within(actions).getByText(/^Muted until /)).toBeTruthy()
    expect(isMuted('user-1', RIVAL_KEY)).toBe(true)
    expect(chatLines(sheet)).toEqual(['second message'])

    // The back button of Android: the actions close, the chat stays; then the chat closes.
    expect(pressNativeBack()).toBe(true)
    expect(screen.queryByRole('dialog', { name: 'Actions for Rival' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Room chat' })).toBe(sheet)
    expect(pressNativeBack()).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    // Nothing is open: the back button is left to the app.
    expect(pressNativeBack()).toBe(false)
  })

  it('does not count a line of a muted player as unread', async () => {
    await enterRoom(roomWithAccounts('lobby'), true)
    // Not muted yet: a line of Rival counts.
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'first message')], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))

    // Muted from the open chat. Closed again, the chat starts from no unread line.
    fireEvent.click(chatBarButton())
    const sheet = screen.getByRole('dialog', { name: 'Room chat' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Actions for Rival' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Actions for Rival' })).getByRole('button', { name: 'Forever' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Actions for Rival' })).getByRole('button', { name: 'Close' }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'collapse chat' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(chatBarCount()).toBeNull()

    // Two lines of the muted player: the bar counts none and shows none.
    act(() => { room.handlers?.onChat?.([chatMessage('m2', 'second message'), chatMessage('m3', 'third message')], true) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(chatBarCount()).toBeNull()
    expect(chatBarButton().getAttribute('aria-label')).toBe('Room chat')
    expect(chatBarText().textContent).toBe('Room chat')
    // A line of another player still counts, alone: the muted ones did not wait to be counted.
    act(() => { room.handlers?.onChat?.([liaMessage('m4', 'fourth message'), chatMessage('m5', 'fifth message')], true) })
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))
    expect(chatBarText().textContent).toBe('Lia fourth message')
  })

  it('counts no line of a player muted before the room, and counts them again once the mute is over', async () => {
    muteUser('user-1', RIVAL_KEY, 'Rival', 60 * 60 * 1000)
    await enterRoom(roomWithAccounts('lobby'), true)
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'first message')], true) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(chatBarCount()).toBeNull()

    // An hour later the mute is over: the next line counts.
    const later = Date.now() + 61 * 60 * 1000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
    try {
      act(() => { room.handlers?.onChat?.([chatMessage('m2', 'second message')], true) })
    } finally {
      clock.mockRestore()
    }
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))
  })

  // A seat row of the lobby goes to the next player once its owner leaves, and a line keeps the
  // account that wrote it (`author_user_key`). Rival wrote on the row p2 and left it; Novato took
  // the row. A line of Rival read after that still names the row p2, which is Novato's now.
  describe('the lines of a player who left the seat row, which is another player\'s now', () => {
    const HOST_KEY = 'a'.repeat(64)
    const NOVATO_KEY = 'd'.repeat(64)
    const written = (id: string, body: string, playerId: string, name: string, author: string) =>
      ({ ...chatMessage(id, body), player_id: playerId, display_name: name, author_user_key: author })
    const rivalLine = (id: string, body: string) => written(id, body, 'p2', 'Rival', RIVAL_KEY)
    const novatoLine = (id: string, body: string) => written(id, body, 'p2', 'Novato', NOVATO_KEY)
    const closeChat = (sheet: HTMLElement) => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'collapse chat' }))
      expect(screen.queryByRole('dialog')).toBeNull()
    }

    /** The room with one line of Rival in its history, then the row p2 in the hands of Novato. */
    async function enterRoomAfterTheSeatChangedHands() {
      const before = roomWithAccounts('lobby')
      before.players[0].user_key = HOST_KEY
      await enterRoom(before, true)
      act(() => { room.handlers?.onChat?.([rivalLine('m1', 'first message')], false) })
      await waitFor(() => expect(chatBarText().textContent).toBe('Rival first message'))
      act(() => {
        room.handlers?.onSnapshot({
          ...before,
          room: { ...before.room, updated_at: new Date(Date.parse(before.room.updated_at) + 60_000).toISOString() },
          players: before.players.map((player) => player.id === 'p2'
            ? { ...player, display_name: 'Novato', user_key: NOVATO_KEY, is_member: false, is_patron: false, equipped_frame_key: null }
            : player),
        })
      })
      await waitFor(() => expect(document.querySelector('.player-list-panel')?.textContent).toContain('Novato'))
    }

    it('counts no line of the muted player who left the seat, and counts the line of who took it', async () => {
      await enterRoomAfterTheSeatChangedHands()
      fireEvent.click(chatBarButton())
      const sheet = screen.getByRole('dialog', { name: 'Room chat' })
      expect(chatLines(sheet)).toEqual(['first message'])

      // Rival holds no seat now, and the line still opens the actions for Rival. Muted from that
      // line: the account of Rival, not the row of the line.
      fireEvent.click(within(sheet).getByRole('button', { name: 'Actions for Rival' }))
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Actions for Rival' })).getByRole('button', { name: 'Forever' }))
      expect(isMuted('user-1', RIVAL_KEY)).toBe(true)
      expect(isMuted('user-1', NOVATO_KEY)).toBe(false)
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Actions for Rival' })).getByRole('button', { name: 'Close' }))
      expect(chatLines(sheet)).toEqual([])
      closeChat(sheet)

      // A line Rival wrote on the row before leaving it, read now: it does not count.
      act(() => { room.handlers?.onChat?.([rivalLine('m2', 'second message')], true) })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
      expect(chatBarCount()).toBeNull()
      expect(chatBarText().textContent).toBe('Room chat')
      // A line of Novato, on the same row: it counts.
      act(() => { room.handlers?.onChat?.([novatoLine('m3', 'third message'), rivalLine('m4', 'fourth message')], true) })
      await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))
      expect(chatBarText().textContent).toBe('Novato third message')
      // The chat shows the line of Novato alone.
      fireEvent.click(chatBarButton())
      expect(chatLines(screen.getByRole('dialog', { name: 'Room chat' }))).toEqual(['third message'])
    })

    it('closes the actions of a player who holds no seat before the chat under them', async () => {
      await enterRoomAfterTheSeatChangedHands()
      fireEvent.click(chatBarButton())
      const sheet = screen.getByRole('dialog', { name: 'Room chat' })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Actions for Rival' }))
      const actions = screen.getByRole('dialog', { name: 'Actions for Rival' })
      expect(actions.className).toBe('choice-overlay')
      expect(sheet.contains(actions)).toBe(false)

      // The back button of Android: the actions close and the chat stays, then the chat closes.
      expect(pressNativeBack()).toBe(true)
      expect(screen.queryByRole('dialog', { name: 'Actions for Rival' })).toBeNull()
      expect(screen.getByRole('dialog', { name: 'Room chat' })).toBe(sheet)
      expect(pressNativeBack()).toBe(true)
      expect(screen.queryByRole('dialog')).toBeNull()

      // An Escape pressed outside the two closes the actions first too.
      fireEvent.click(chatBarButton())
      const again = screen.getByRole('dialog', { name: 'Room chat' })
      fireEvent.click(within(again).getByRole('button', { name: 'Actions for Rival' }))
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: 'Actions for Rival' })).toBeNull()
      expect(screen.getByRole('dialog', { name: 'Room chat' })).toBe(again)
    })

    it('muting who took the seat neither hides nor discounts the lines of who left it', async () => {
      await enterRoomAfterTheSeatChangedHands()
      act(() => { room.handlers?.onChat?.([novatoLine('m2', 'second message')], false) })
      fireEvent.click(chatBarButton())
      const sheet = screen.getByRole('dialog', { name: 'Room chat' })
      await waitFor(() => expect(chatLines(sheet)).toEqual(['first message', 'second message']))

      // Muted from the line of Novato, who holds the row p2.
      fireEvent.click(within(sheet).getByRole('button', { name: 'Actions for Novato' }))
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Actions for Novato' })).getByRole('button', { name: 'Forever' }))
      expect(isMuted('user-1', NOVATO_KEY)).toBe(true)
      expect(isMuted('user-1', RIVAL_KEY)).toBe(false)
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Actions for Novato' })).getByRole('button', { name: 'Close' }))
      // The line Rival wrote on that row stays.
      expect(chatLines(sheet)).toEqual(['first message'])
      closeChat(sheet)

      // The muted player's line does not count. A line of Rival on the same row does, and shows.
      act(() => { room.handlers?.onChat?.([novatoLine('m3', 'third message')], true) })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
      expect(chatBarCount()).toBeNull()
      act(() => { room.handlers?.onChat?.([rivalLine('m4', 'fourth message'), novatoLine('m5', 'fifth message')], true) })
      await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))
      expect(chatBarText().textContent).toBe('Rival fourth message')
      fireEvent.click(chatBarButton())
      expect(chatLines(screen.getByRole('dialog', { name: 'Room chat' }))).toEqual(['first message', 'fourth message'])
    })

    it('counts no line the viewer wrote on another seat row, and counts a line somebody else wrote on the viewer\'s row', async () => {
      await enterRoomAfterTheSeatChangedHands()
      // The viewer's own line, written from a seat row the viewer held before (another tab reads it late).
      act(() => { room.handlers?.onChat?.([written('m2', 'second message', 'p9', 'Host', HOST_KEY)], true) })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
      expect(chatBarCount()).toBeNull()
      // A line of the player who held the viewer's row p1 before the viewer.
      act(() => { room.handlers?.onChat?.([written('m3', 'third message', 'p1', 'Rival', RIVAL_KEY)], true) })
      await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))
    })
  })

  it('shows on the bar the last line the chat shows, and "Room chat" while there is none', async () => {
    await enterRoom(roomSnapshot('lobby'), true)
    // No line yet: the bar says what it opens.
    expect(chatBarText().textContent).toBe('Room chat')
    expect(chatBarText().className).toBe('room-chatbar-text is-label')

    // The history of the room, then a new line: the bar reads the last one, with who wrote it.
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'first message')], false) })
    await waitFor(() => expect(chatBarText().textContent).toBe('Rival first message'))
    expect(chatBarText().querySelector('b')?.textContent).toBe('Rival')
    // History is read: it counts nothing. A line of the chat stays out of a session replay.
    expect(chatBarCount()).toBeNull()
    expect(chatBarText().className).toBe('room-chatbar-text ph-no-capture')
    act(() => { room.handlers?.onChat?.([chatMessage('m2', 'second message')], true) })
    await waitFor(() => expect(chatBarText().textContent).toBe('Rival second message'))
    expect(chatBarCount()?.textContent).toBe('1')

    // The profanity filter of the chat is on by default: the bar shows the line as the chat does.
    const rude = 'que porra de time'
    expect(maskProfanity(rude)).not.toBe(rude)
    act(() => { room.handlers?.onChat?.([chatMessage('m3', rude)], true) })
    await waitFor(() => expect(chatBarText().textContent).toBe(`Rival ${maskProfanity(rude)}`))
    // Turned off in the chat, the bar follows.
    fireEvent.click(chatBarButton())
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Room chat' })).getByRole('button', { name: /Profanity filter/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Room chat' })).getByRole('button', { name: 'collapse chat' }))
    expect(chatBarText().textContent).toBe(`Rival ${rude}`)
  })

  // A moderator resets the name of a player. The chat never reads its old lines again, so the line
  // the bar already shows follows its author's seat, as the lines of the chat do.
  it('shows on the bar the new name of a player whose name was reset, on a line the player already has', async () => {
    const resetName = 'JogadorC849AB12CD34EF56'
    const rivalKey = 'b'.repeat(64)
    const base = roomSnapshot('lobby')
    const before: MultiplayerSnapshot = {
      ...base,
      players: base.players.map((player) => player.id === 'p2' ? { ...player, user_key: rivalKey } : player),
    }
    await enterRoom(before, true)
    act(() => { room.handlers?.onChat?.([{ ...chatMessage('m1', 'written before the reset'), author_user_key: rivalKey } as MultiplayerChatMessage], false) })
    await waitFor(() => expect(chatBarText().textContent).toBe('Rival written before the reset'))

    act(() => {
      room.handlers?.onSnapshot({
        ...before,
        room: { ...before.room, updated_at: new Date(Date.parse(before.room.updated_at) + 60_000).toISOString() },
        players: before.players.map((player) => player.id === 'p2' ? { ...player, display_name: resetName } : player),
      })
    })
    // The author's seat took the name, and the bar with it.
    await waitFor(() => expect(document.querySelector('.multiplayer-screen')?.textContent).toContain(resetName))
    expect(chatBarText().textContent).toBe(`${resetName} written before the reset`)
    expect(chatBarText().querySelector('b')?.textContent).toBe(resetName)

    // The row goes to another player: the bar keeps the line as its author left it.
    act(() => {
      room.handlers?.onSnapshot({
        ...before,
        room: { ...before.room, updated_at: new Date(Date.parse(before.room.updated_at) + 120_000).toISOString() },
        players: before.players.map((player) => player.id === 'p2'
          ? { ...player, display_name: 'Novato', user_key: 'c'.repeat(64) }
          : player),
      })
    })
    await waitFor(() => expect(document.querySelector('.multiplayer-screen')?.textContent).toContain('Novato'))
    expect(chatBarText().textContent).toBe('Rival written before the reset')

    // The chat opened from the bar shows the same name on that line.
    fireEvent.click(chatBarButton())
    const sheet = screen.getByRole('dialog', { name: 'Room chat' })
    expect(sheet.querySelector('.chat-line:not(.is-system) .team-name-copy')?.textContent).toBe('Rival')
  })

  it('shows no line of the chat on the bar before the player agrees to the rules of the chat', async () => {
    localStorage.clear()
    await enterRoom(roomSnapshot('lobby'), true)
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'first message')], true) })
    // The line counts, and the bar keeps its name: the chat itself shows its rules first.
    await waitFor(() => expect(chatBarCount()?.textContent).toBe('1'))
    expect(chatBarText().textContent).toBe('Room chat')
    fireEvent.click(chatBarButton())
    const sheet = screen.getByRole('dialog', { name: 'Room chat' })
    expect(sheet.querySelector('.chat-consent')).not.toBeNull()
    expect(sheet.querySelector('.chat-line')).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'I agree' }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'collapse chat' }))
    expect(chatBarText().textContent).toBe('Rival first message')
  })

  it('keeps the chat bar in every state of the room, outside the segments: the wait, the draft, a round', async () => {
    const stays = () => {
      expect(document.querySelectorAll('.room-chatbar')).toHaveLength(1)
      // On the page of the room, not in a segment (which leaves when the player looks at another)
      // and not in the bar of the action.
      expect(chatBar()!.parentElement?.classList.contains('multiplayer-screen')).toBe(true)
      expect(chatBar()!.closest('[role="tabpanel"], [hidden], .app-bottombar')).toBeNull()
    }
    const waiting = await enterRoom(roomSnapshot('lobby'), true)
    stays()
    // With the action of the waiting room over it, and in the other segment.
    expect(bar()).not.toBeNull()
    fireEvent.click(segment('Squads'))
    stays()
    waiting.unmount()

    // The draft has no bar of the room; the chat bar is there.
    room.handlers = null
    const drafting = await enterRoom(roomSnapshot('drafting'), true)
    expect(bar()).toBeNull()
    stays()
    drafting.unmount()

    // Between two rounds, and in a round.
    room.handlers = null
    const ready = await enterRoom(roomSnapshot('ready'), true)
    stays()
    ready.unmount()
    room.handlers = null
    await enterRoom(roomSnapshot('live'), true)
    stays()
    fireEvent.click(segment('Table'))
    stays()
    fireEvent.click(chatBarButton())
    expect(screen.getByRole('dialog', { name: 'Room chat' })).toBeTruthy()
  })

  it('gives who watches a room the chat bar too, and a chat that is read-only', async () => {
    const snapshot = roomSnapshot('live')
    room.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: false, error: 'room-already-started' }
      if (action === 'get_room') return { ok: true, snapshot }
      if (action === 'list_chat') return { ok: true, messages: [chatMessage('m1', 'good match')] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    renderScreen(true)
    fireEvent.click(await screen.findByRole('button', { name: 'I have a code' }))
    fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
    fireEvent.click(await screen.findByRole('button', { name: /Watch/ }))
    await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
    await waitFor(() => expect(room.handlers).not.toBeNull())
    expect(document.querySelectorAll('.room-chatbar')).toHaveLength(1)
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'good match')], false) })
    await waitFor(() => expect(chatBarText().textContent).toBe('Rival good match'))
    fireEvent.click(chatBarButton())
    const sheet = screen.getByRole('dialog', { name: 'Room chat' })
    expect(within(sheet).getByText(/Chat is read-only/)).toBeTruthy()
    expect(within(sheet).queryByPlaceholderText('Send a message...')).toBeNull()
  })

  it('fixes the action of the waiting room to the bottom: the host starts, with the handler of the page', async () => {
    const view = await enterRoom(waitingRoomWithCountdown(), true)
    const start = within(bar()!).getByRole('button', { name: 'Fill CPU and start' }) as HTMLButtonElement
    // Over the button, the countdown of the room. The top of the page does not repeat it.
    expect(bar()!.querySelector('.room-bottombar-note')?.textContent).toMatch(/^⏱ \d+:\d\d$/)
    expect(view.container.querySelector('.ready-timer')).toBeNull()
    // One bar, outside the segments, and no second start button on the page.
    expect(document.querySelectorAll('.app-bottombar')).toHaveLength(1)
    expect(bar()!.closest('[role="tabpanel"]')).toBeNull()
    expect(view.container.querySelectorAll('.room-start-panel button')).toHaveLength(0)
    expect(start.disabled).toBe(false)
    fireEvent.click(start)
    await waitFor(() => expect(room.request).toHaveBeenCalledWith('start_draft', expect.objectContaining({ code: 'ABC123', playerId: 'p1' })))
  })

  it('keeps the start button off while the room waits for players, and says why', async () => {
    const snapshot = roomSnapshot('lobby')
    // Nobody else was seen for an hour: the host is the only player online.
    const longAgo = new Date(Date.now() - 3_600_000).toISOString()
    snapshot.players = snapshot.players.map((player) => player.id === 'p1' ? player : { ...player, last_seen_at: longAgo })
    await enterRoom(snapshot, true)
    const start = within(bar()!).getByRole('button', { name: 'Fill CPU and start' }) as HTMLButtonElement
    expect(start.disabled).toBe(true)
    expect(bar()!.querySelector('.room-bottombar-note')?.textContent).toMatch(/Waiting for players \(1\/2\)/)
  })

  it('gives a guest of the waiting room the invitation as its action', async () => {
    const snapshot = roomSnapshot('lobby')
    snapshot.room.host_player_id = 'p2'
    await enterRoom(snapshot, true)
    expect(within(bar()!).queryByRole('button', { name: 'Fill CPU and start' })).toBeNull()
    const nativeShare = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: nativeShare })
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Invite friends' }))
    await waitFor(() => expect(nativeShare).toHaveBeenCalledTimes(1))
  })

  it('makes the squads a segment of the room, with the seats and their frames under them', async () => {
    const view = await enterRoom(roomSnapshot('live'), true)
    const tabs = within(screen.getByRole('tablist', { name: 'Room' })).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Match', 'Table', 'Squads', 'Goals'])
    // The tabs of the page are gone: the segments name its three panels.
    expect(view.container.querySelector('.room-championship-tabs')).toBeNull()
    const panel = (key: string) => document.getElementById(`room-panel-${key}`) as HTMLElement
    expect(segment('Match').getAttribute('aria-selected')).toBe('true')
    expect(panel('room').hidden).toBe(false)
    expect(panel('room').querySelector('.room-now-panel')).not.toBeNull()
    // The first segment ends with the table, under the matches (see the cases of the table below).
    expect(view.container.querySelector('.room-championship > .room-table-section')).not.toBeNull()
    expect(panel('roster').hidden).toBe(true)
    expect(panel('ranking').hidden).toBe(true)

    fireEvent.click(segment('Squads'))
    expect(segment('Squads').getAttribute('aria-selected')).toBe('true')
    expect(panel('room').hidden).toBe(true)
    expect(view.container.querySelector<HTMLElement>('.room-championship')!.hidden).toBe(false)
    expect(view.container.querySelector('.room-table-section')).toBeNull()
    expect(panel('roster').hidden).toBe(false)
    expect(panel('table').hidden).toBe(true)
    // The squad first, then the seats of the room: every one with the frame it wears.
    const blocks = Array.from(panel('roster').children, (child) => child.className)
    expect(blocks[0]).toContain('multiplayer-roster-panel')
    expect(blocks[1]).toContain('player-list-panel')
    const seats = panel('roster').querySelectorAll('.player-seat')
    expect(seats).toHaveLength(4)
    expect(seats[1].className).toContain('is-patron-frame')
    expect(seats[1].querySelector('.player-seat-frame-icon')).not.toBeNull()
    expect(seats[2].className).toContain('has-equipped-frame')
    expect(seats[2].querySelector('.player-seat-frame-icon')).not.toBeNull()
    // No second list of seats at the end of the page.
    expect(view.container.querySelectorAll('.player-list-panel')).toHaveLength(1)

    fireEvent.click(segment('Table'))
    expect(panel('table').hidden).toBe(false)
    expect(panel('roster').hidden).toBe(true)
    fireEvent.click(segment('Goals'))
    expect(panel('ranking').hidden).toBe(false)
  })

  it('keeps the ready bar of the round in every segment, in place of the bar of the page', async () => {
    const view = await enterRoom(roomSnapshot('live'), true)
    const ready = () => within(bar()!).getByRole('button', { name: /Ready for next round|Wait for all players|You are ready/ })
    expect(ready()).toBeTruthy()
    expect(bar()!.querySelector('.room-bottombar-note')?.textContent).toMatch(/^0\/3 ready · /)
    // The bar of the page (.room-ready-submit) and its two toggles are not on the page.
    expect(view.container.querySelector('.room-ready-submit, .room-mobile-ready-summary, .multiplayer-ready-actions')).toBeNull()
    expect(document.querySelectorAll('.app-bottombar')).toHaveLength(1)

    fireEvent.click(segment('Squads'))
    expect(ready()).toBeTruthy()
    expect(bar()!.closest('[hidden]')).toBeNull()
    fireEvent.click(segment('Table'))
    expect(ready()).toBeTruthy()
  })

  describe('the table under the matches, in the first segment', () => {
    // A league between rounds: the table of the league, the next round, no bracket.
    function leagueRoom(): MultiplayerSnapshot {
      const snapshot = roomSnapshot('live')
      snapshot.room.competition = 'brasileirao'
      snapshot.room.league = 'brasileirao'
      snapshot.room.live_state = {
        ...snapshot.room.live_state!,
        label: 'Rodada 4',
        roundNumber: 4,
        phase: 'league',
        fixtures: [{ id: 'r4-m1', homePlayerId: 'p1', awayPlayerId: 'p2', homeName: 'Host', awayName: 'Rival', homeGoals: 2, awayGoals: 1, events: [], winnerPlayerId: 'p1', note: null }],
        table: [
          { playerId: 'p1', played: 4, w: 3, d: 1, l: 0, gf: 8, ga: 2, pts: 10 },
          { playerId: 'p2', played: 4, w: 2, d: 0, l: 2, gf: 5, ga: 5, pts: 6 },
          { playerId: 'p3', played: 4, w: 0, d: 1, l: 3, gf: 1, ga: 7, pts: 1 },
        ],
      } as MultiplayerSnapshot['room']['live_state']
      return snapshot
    }
    const panel = (key: string) => document.getElementById(`room-panel-${key}`) as HTMLElement
    const tableSection = () => document.querySelector<HTMLElement>('.room-table-section')

    it('ends the segment of the match with the table and the next round, under its own heading', async () => {
      await enterRoom(leagueRoom(), true)
      expect(segment('Match').getAttribute('aria-selected')).toBe('true')
      const section = tableSection()!
      expect(section.classList.contains('app-section')).toBe(true)
      const heading = within(section).getByRole('heading', { level: 2, name: 'Standings and fixtures' })
      expect(section.getAttribute('aria-labelledby')).toBe(heading.id)
      // The table of the league and the next round, after the match.
      expect(section.querySelector('.multiplayer-room-side .standings')).not.toBeNull()
      expect(within(section).getByRole('heading', { name: 'Next round' })).toBeTruthy()
      expect(panel('room').compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(section.closest('[hidden]')).toBeNull()
      // One table on the page: the panel of the segment "Table" waits, empty.
      expect(document.querySelectorAll('.multiplayer-room-side')).toHaveLength(1)
      expect(panel('table').hidden).toBe(true)
      expect(panel('table').childElementCount).toBe(0)
      // Neither the tabs of the site nor its square heading.
      expect(document.querySelector('.room-championship-tabs')).toBeNull()
    })

    it('keeps the segment "Table" as the way to the same panel, and gives it back to the match', async () => {
      await enterRoom(leagueRoom(), true)
      fireEvent.click(segment('Table'))
      expect(segment('Table').getAttribute('aria-selected')).toBe('true')
      expect(panel('room').hidden).toBe(true)
      expect(tableSection()).toBeNull()
      expect(panel('table').hidden).toBe(false)
      expect(panel('table').querySelector('.multiplayer-room-side .standings')).not.toBeNull()
      expect(document.querySelectorAll('.multiplayer-room-side')).toHaveLength(1)
      fireEvent.click(segment('Goals'))
      expect(panel('ranking').hidden).toBe(false)
      expect(panel('table').hidden).toBe(true)
      expect(tableSection()).toBeNull()
      fireEvent.click(segment('Match'))
      expect(panel('room').hidden).toBe(false)
      expect(tableSection()!.querySelector('.standings')).not.toBeNull()
      expect(panel('ranking').hidden).toBe(true)
    })

    it('calls the player back to the match when a round starts, with the table under it', async () => {
      const snapshot = leagueRoom()
      await enterRoom(snapshot, true)
      fireEvent.click(segment('Squads'))
      expect(tableSection()).toBeNull()
      const next = leagueRoom()
      next.room.current_round = 5
      next.room.live_state = { ...next.room.live_state!, roundNumber: 5, label: 'Rodada 5', createdAt: new Date().toISOString() }
      act(() => { room.handlers!.onSnapshot(next) })
      await waitFor(() => expect(segment('Match').getAttribute('aria-selected')).toBe('true'))
      expect(tableSection()).not.toBeNull()
      expect(within(tableSection()!).getByRole('heading', { name: 'Next round' })).toBeTruthy()
    })

    it('shows it to a room released for its first round, and to a cup in its knockout rounds', async () => {
      const ready = await enterRoom(roomSnapshot('ready'), true)
      expect(within(tableSection()!).getByRole('heading', { name: 'Next round' })).toBeTruthy()
      expect(document.querySelectorAll('.multiplayer-room-side')).toHaveLength(1)
      ready.unmount()
      room.handlers = null
      // The World Cup in its knockout round.
      await enterRoom(roomSnapshot('live'), true)
      expect(within(tableSection()!).getByRole('heading', { name: 'Next round' })).toBeTruthy()
    })

    it('gives who watches the room the table under the matches too', async () => {
      const snapshot = leagueRoom()
      room.request.mockImplementation(async (action: string) => {
        if (action === 'join_room') return { ok: false, error: 'room-already-started' }
        if (action === 'get_room') return { ok: true, snapshot }
        return { ok: true, rooms: [], activeRooms: [] }
      })
      renderScreen(true)
      fireEvent.click(await screen.findByRole('button', { name: 'I have a code' }))
      fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'ABC123' } })
      fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
      fireEvent.click(await screen.findByRole('button', { name: /Watch/ }))
      await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
      await waitFor(() => expect(tableSection()).not.toBeNull())
      expect(tableSection()!.querySelector('.standings')).not.toBeNull()
      expect(within(tableSection()!).getByRole('heading', { name: 'Next round' })).toBeTruthy()
    })

    it('leaves the waiting room and the draft without it', async () => {
      const waiting = await enterRoom(roomSnapshot('lobby'), true)
      expect(tableSection()).toBeNull()
      expect(document.querySelector('.room-championship')).toBeNull()
      waiting.unmount()
      room.handlers = null
      await enterRoom(roomSnapshot('drafting'), true)
      expect(tableSection()).toBeNull()
      expect(document.querySelector('.room-championship')).toBeNull()
    })

    it('outside the app shell, keeps the table in the first tab of the tournament, with no heading of the shell', async () => {
      const view = await enterRoom(leagueRoom(), false)
      expect(tableSection()).toBeNull()
      expect(view.container.querySelector('.app-section')).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Standings and fixtures' })).toBeNull()
      expect(screen.getByRole('tab', { name: 'Standings and fixtures' }).getAttribute('aria-selected')).toBe('true')
      expect(panel('table').hidden).toBe(false)
      expect(panel('table').firstElementChild?.className).toBe('multiplayer-live-side multiplayer-room-side')
      expect(panel('table').querySelector('.standings')).not.toBeNull()
      expect(document.querySelectorAll('.multiplayer-room-side')).toHaveLength(1)
    })
  })

  it('shows the squads as a segment in a waiting room and during the draft, where the seats move with them', async () => {
    const waiting = await enterRoom(roomSnapshot('lobby'), true)
    expect(within(screen.getByRole('tablist', { name: 'Room' })).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Room', 'Squads'])
    const panel = (key: string) => document.getElementById(`room-panel-${key}`) as HTMLElement
    // The waiting room is its seats.
    expect(panel('room').querySelectorAll('.player-seat')).toHaveLength(3)
    expect(panel('roster').hidden).toBe(true)
    fireEvent.click(segment('Squads'))
    expect(panel('room').hidden).toBe(true)
    expect(panel('roster').textContent).toContain('squad revealed after the draft')
    expect(panel('roster').querySelector('.player-seat')).toBeNull()
    waiting.unmount()

    room.handlers = null
    await enterRoom(roomSnapshot('drafting'), true)
    expect(within(screen.getByRole('tablist', { name: 'Room' })).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Draft', 'Squads'])
    expect(panel('room').querySelector('.player-seat')).toBeNull()
    expect(panel('roster').querySelector('.multiplayer-roster-panel')).not.toBeNull()
    expect(panel('roster').querySelectorAll('.player-seat')).toHaveLength(4)
    // A draft has no bar of the room: the draft brings its own controls.
    expect(bar()).toBeNull()
  })

  it('asks how to leave a running room in a sheet', async () => {
    await enterRoom(roomSnapshot('live'), true)
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    const sheet = screen.getByRole('dialog', { name: 'Leave the room' })
    expect(sheet.classList.contains('overlay-sheet-panel')).toBe(true)
    expect(document.querySelector('.choice-overlay')).toBeNull()
    expect(within(sheet).getByRole('button', { name: 'Abandon for good' })).toBeTruthy()
    // The buttons of the question are off while a request of the room is in flight.
    const cancel = within(sheet).getByRole<HTMLButtonElement>('button', { name: 'Cancel' })
    await waitFor(() => expect(cancel.disabled).toBe(false))
    fireEvent.click(cancel)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('gives every seat the frame classes it has outside the shell', async () => {
    const inShell = await enterRoom(roomSnapshot('lobby'), true)
    const shellSeats = seatClasses()
    inShell.unmount()
    room.handlers = null
    await enterRoom(roomSnapshot('lobby'), false)
    expect(shellSeats).toHaveLength(3)
    expect(shellSeats).toEqual(seatClasses())
    expect(shellSeats[1]).toContain('is-patron-frame')
  })
})

describe('outside the app shell: the room is the page it was', () => {
  // What the shell adds to the page. None of it may be there with the flag off.
  const SHELL_ONLY = '.app-seg, .app-bottombar, .room-bottombar-slot, .room-shell-head, .room-shell-settings, .room-seg-panel, .mpl-shell-actions, .overlay-sheet, .app-header-chip, .room-header-chat, .room-header-share, .room-chatbar, .app-section, .room-table-section'

  it('shows the lobby with its create card and its code box', async () => {
    serveRoom(roomSnapshot('lobby'))
    const view = renderScreen(false)
    expect(await screen.findByLabelText('Room code')).toBeTruthy()
    expect(view.container.querySelector('.mpl-card.mpl-create .mpl-create-toggle')).not.toBeNull()
    expect(view.container.querySelector('.mpl-card.mpl-create #mpl-create-form .mpl-cta')).not.toBeNull()
    expect(view.container.querySelector('.mpl-card.mpl-join .mpl-join-code')).not.toBeNull()
    expect(document.querySelector(SHELL_ONLY)).toBeNull()
    expect(screen.queryByRole('button', { name: 'I have a code' })).toBeNull()
    expect(room.sheetOpen).not.toHaveBeenCalled()
  })

  it('shows the waiting room with the code and the invitation on the page, the chat button and the start button in its panel', async () => {
    const view = await enterRoom(waitingRoomWithCountdown(), false)
    expect(document.querySelector(SHELL_ONLY)).toBeNull()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Waiting room')
    expect(view.container.querySelector('.multiplayer-head .btn')?.textContent).toBe('Leave room')
    expect(view.container.querySelector('.multiplayer-beta-note')).not.toBeNull()
    // The invitation: the code, WhatsApp and the link.
    const invitation = view.container.querySelector<HTMLElement>('.room-panel .room-invitation')!
    expect(invitation.querySelector('.room-code')?.textContent).toBe('ABC123')
    expect(Array.from(invitation.querySelectorAll('button'), (button) => button.textContent)).toEqual(['WhatsApp', 'Copy link'])
    expect(invitation.querySelector('.ready-timer')?.textContent).toMatch(/^⏱ \d+:\d\d$/)
    // The start button of the host is in its panel, with the class of the page.
    expect(view.container.querySelector('.room-start-panel .btn.mini.green')?.textContent).toBe('Fill CPU and start')
    // The chat is the floating button, and it counts the unread messages.
    expect(view.container.querySelector('.multiplayer-chat .chat-fab')).not.toBeNull()
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'first message')], true) })
    await waitFor(() => expect(view.container.querySelector('.chat-fab .chat-unread-dot')?.textContent).toBe('1'))
    fireEvent.click(view.container.querySelector('.chat-fab')!)
    expect(view.container.querySelector('.multiplayer-chat.is-open .chat-panel')).not.toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    // The seats are children of the waiting layout, with no segment around them.
    expect(view.container.querySelector('.room-waiting-main > .player-list-panel')).not.toBeNull()
    expect(view.container.querySelector('[role="tablist"][aria-label="Room"]')).toBeNull()
    expect(room.sheetOpen).not.toHaveBeenCalled()
  })

  it('shows the running room with its tournament tabs, its ready bar and the seats at the end', async () => {
    const view = await enterRoom(roomSnapshot('live'), false)
    expect(document.querySelector(SHELL_ONLY)).toBeNull()
    const grid = view.container.querySelector<HTMLElement>('.multiplayer-room-grid')!
    // The rail, the match, the tournament and its three tabs, in the order of the page.
    expect(Array.from(grid.children, (child) => child.className.split(' ')[0]).slice(0, 3)).toEqual(['room-round-navigation', 'multiplayer-room-main', 'room-championship'])
    const main = grid.querySelector<HTMLElement>('.multiplayer-room-main')!
    expect(main.getAttribute('role')).toBeNull()
    expect(main.id).toBe('')
    expect(main.hasAttribute('hidden')).toBe(false)
    expect(grid.querySelector('.room-championship')!.hasAttribute('hidden')).toBe(false)
    const tabs = within(screen.getByRole('tablist', { name: 'Tournament' })).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Standings and fixtures', 'Squads', 'Goals and assists'])
    fireEvent.click(tabs[1])
    expect(document.getElementById('room-panel-roster')!.hidden).toBe(false)
    expect(document.getElementById('room-panel-roster')!.querySelector('.player-seat')).toBeNull()
    // The ready bar of the page, with its summary and the two toggles beside it.
    const actions = view.container.querySelector<HTMLElement>('.room-ready-panel .multiplayer-ready-actions')!
    expect(actions.querySelector('.room-ready-submit .room-mobile-ready-summary')?.textContent).toMatch(/^0\/3 ready · /)
    expect(actions.querySelector('.room-ready-submit .btn.green')).not.toBeNull()
    expect(Array.from(actions.querySelectorAll('.multiplayer-auto-ready-toggle'), (toggle) => toggle.textContent)).toEqual(['Auto-ready: off', 'Auto-start: off'])
    // The seats close the page, after the grid.
    const screenNode = view.container.querySelector<HTMLElement>('.multiplayer-screen')!
    expect(screenNode.querySelector(':scope > .player-list-panel')).not.toBeNull()
    expect(screenNode.querySelectorAll('.player-seat')).toHaveLength(4)

    // Leaving asks in the dialog of the page.
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    expect(screen.getByRole('dialog', { name: 'Leave the room' }).classList.contains('choice-overlay')).toBe(true)
    expect(room.sheetOpen).not.toHaveBeenCalled()
  })

  it('counts no line of a muted player on the chat button of the page either', async () => {
    muteUser('user-1', RIVAL_KEY, 'Rival', null)
    await enterRoom(roomWithAccounts('live'), false)
    const count = () => document.querySelector('.chat-fab .chat-unread-dot')
    expect(document.querySelector('.chat-fab')).not.toBeNull()
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'first message')], true) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(count()).toBeNull()
    act(() => { room.handlers?.onChat?.([liaMessage('m2', 'second message')], true) })
    await waitFor(() => expect(count()?.textContent).toBe('1'))
  })
})

// The units of the lobby are those of the lobby that mounted them (`useShellPageUnits`): a window
// that crosses 1024px and stays takes them away. A room has none of them on the page, so the rule
// starts over when the player comes back.
describe('the units of the lobby after a room', () => {
  const tree = (rail: boolean) => (
    <AppShellProvider value={rail} rail={rail}>
      <div className={rail ? 'app app-shell-on app-shell-rail' : 'app'}>
        <AuthCtx.Provider value={authValue()}>
          <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
        </AuthCtx.Provider>
      </div>
    </AppShellProvider>
  )

  it('a lobby the player comes back to has its units, though the window crossed 1024px inside the room', async () => {
    serveRoom(roomSnapshot('lobby'))
    const view = render(tree(true))
    // Beside the rail: the band closes the page of the lobby.
    await waitFor(() => expect(document.querySelector('.multi-desk-end .ad-slot.mpl-insert-end')).not.toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: 'I have a code' }))
    fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
    await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.querySelector('.mpl-insert-end')).toBeNull()

    // Inside the room the window goes under 1024px, and stays longer than the rule waits.
    view.rerender(tree(false))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, RAIL_SWAP_SETTLE_MS + 100)) })
    // A waiting room has one way out: the player leaves, and the lobby is the page again.
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))

    // The lobby of the site mounts its own units: no unit was taken from it.
    await waitFor(() => expect(document.querySelector('.mpl-frame')).not.toBeNull())
    expect(document.querySelector('.multiplayer-screen > .ad-slot.mpl-insert-end')).not.toBeNull()
  })
})

// The bars of a room on a phone, through the stylesheets: jsdom has no layout, so the declared
// values are read (css-computed resolves the cascade).
describe('the chat bar and the action bar of a room, by the stylesheets', () => {
  const sheet = (path: string) => readFileSync(resolve(__dirname, '../src', path), 'utf8')
  // The sheet of the room first, so a rule of it that must win does so by its selector.
  const SHEETS = ['screens/MultiplayerShell.css', 'screens/DraftShell.css', 'components/appShell/AppShell.css', 'components/ClubIdentity.css', 'index.css'].map(sheet)
  const declared = (element: Element, property: string) => createCssResolver(SHEETS, { width: 390 }).winners(element).get(property)?.value ?? null
  const BAR_H = 'calc(46px + env(safe-area-inset-bottom, 0px))'

  function page(parts: { chatBar: boolean; actionBar: string | null }) {
    document.documentElement.className = 'app-shell native-app'
    document.body.innerHTML = `<div class="app app-shell-on"><div class="multiplayer-screen room-edition">
      <div class="multiplayer-msg"></div><div class="club-entry"></div>
      ${parts.actionBar ? `<div class="app-bottombar ${parts.actionBar}"><div class="app-bottombar-inner"></div></div>` : ''}
      ${parts.chatBar ? '<div class="room-chatbar"><button class="room-chatbar-button"></button></div>' : ''}
    </div></div>`
    const one = (selector: string) => document.querySelector(selector)!
    return { app: one('.app'), chat: document.querySelector('.room-chatbar'), action: document.querySelector('.app-bottombar'), msg: one('.multiplayer-msg'), entry: one('.club-entry') }
  }
  afterEach(() => {
    document.documentElement.className = ''
    document.body.innerHTML = ''
  })

  it('fixes the chat bar to the bottom edge, 44px of touch over the home indicator', () => {
    const { app, chat } = page({ chatBar: true, actionBar: null })
    expect(declared(app, '--room-chatbar-h')).toBe(BAR_H)
    expect(declared(chat!, 'position')).toBe('fixed')
    expect(declared(chat!, 'bottom')).toBe('0')
    expect(declared(chat!, 'height')).toBe('var(--room-chatbar-h)')
    expect(declared(chat!, 'box-sizing')).toBe('border-box')
    // The safe area of the phone is the padding under the button, on the three sides.
    expect(declared(chat!, 'padding')).toBe('0 max(6px, env(safe-area-inset-right, 0px)) env(safe-area-inset-bottom, 0px) max(6px, env(safe-area-inset-left, 0px))')
    expect(declared(chat!.querySelector('.room-chatbar-button')!, 'height')).toBe('44px')
    // The page ends above it; the notice of the room and the entrance of a club stay over it.
    expect(declared(app, 'padding-bottom')).toBe('calc(var(--room-chatbar-h) + 24px)')
    expect(declared(page({ chatBar: true, actionBar: null }).msg, 'bottom')).toBe('calc(18px + var(--room-chatbar-h))')
    // The entrance of a club is never lower than where it is on the other screens (80px).
    expect(declared(page({ chatBar: true, actionBar: null }).entry, 'bottom')).toBe('max(80px, calc(18px + var(--room-chatbar-h)))')
  })

  it.each(['room-bottombar', 'draft-tray'])('puts the action bar (%s) on the chat bar, and ends the page above the two', (actionBar) => {
    const { app, action, msg, entry } = page({ chatBar: true, actionBar })
    expect(declared(action!, 'position')).toBe('fixed')
    expect(declared(action!, 'bottom')).toBe('var(--room-chatbar-h)')
    // The chat bar keeps the home indicator clear: the action bar has its own 10px only.
    expect(declared(action!, 'padding-bottom')).toBe('10px')
    expect(declared(app, 'padding-bottom')).toBe('calc(var(--shell-bottombar-h, 76px) + var(--room-chatbar-h) + 24px)')
    expect(declared(msg, 'bottom')).toBe('calc(18px + var(--shell-bottombar-h, 76px) + var(--room-chatbar-h))')
    expect(declared(entry, 'bottom')).toBe('calc(18px + var(--shell-bottombar-h, 76px) + var(--room-chatbar-h))')
  })

  it('leaves the bar of a screen with no chat bar (a campaign, the room beside the rail) on the bottom edge, as it was', () => {
    const { app, action, msg } = page({ chatBar: false, actionBar: 'room-bottombar' })
    expect(declared(app, '--room-chatbar-h')).toBeNull()
    expect(declared(action!, 'bottom')).toBe('0')
    expect(declared(action!, 'padding')).toBe('10px max(14px, env(safe-area-inset-right, 0px)) calc(10px + env(safe-area-inset-bottom, 0px)) max(14px, env(safe-area-inset-left, 0px))')
    expect(declared(app, 'padding-bottom')).toBe('calc(var(--shell-bottombar-h, 76px) + 24px)')
    expect(declared(msg, 'bottom')).toBe('calc(18px + var(--shell-bottombar-h, 76px))')
  })
})

describe('the chat sheet of a room and the dialogs its lines open, by the stylesheets', () => {
  const sheet = (path: string) => readFileSync(resolve(__dirname, '../src', path), 'utf8')
  const SHEETS = ['screens/MultiplayerShell.css', 'screens/MultiplayerLobbyPhone.css', 'components/OverlaySheet.css', 'index.css'].map(sheet)
  const layer = (element: Element) => Number(createCssResolver(SHEETS, { width: 390 }).winners(element).get('z-index')?.value)

  // The page with a dialog of the older kind in it (the player actions, the gift checkout), then
  // the sheets as OverlaySheet draws them: children of the body, after the page.
  function page(shell: 'phone' | 'rail' | null, theme: 'light' | 'dark' = 'light') {
    document.documentElement.className = shell === 'phone' ? 'app-shell native-app' : shell === 'rail' ? 'app-shell app-shell-rail app-shell-rail-compact' : ''
    document.documentElement.dataset.theme = theme
    document.body.innerHTML = `<div id="root"><div class="app${shell ? ` app-shell-on${shell === 'rail' ? ' app-shell-rail' : ''}` : ''}"><div class="multiplayer-screen room-edition">
        <div class="choice-overlay" role="dialog"><div class="player-actions-sheet"></div></div>
      </div></div></div>
      <div class="overlay-sheet overlay-sheet--drawer" data-sheet="room-chat"><div class="overlay-sheet-panel room-chat-sheet"></div></div>
      <div class="overlay-sheet overlay-sheet--drawer" data-sheet="friends-chat"><div class="overlay-sheet-panel room-chat-sheet multi-chat-sheet"></div></div>
      <div class="overlay-sheet overlay-sheet--modal" data-sheet="settings"><div class="overlay-sheet-panel room-sheet room-settings-sheet"></div></div>
      <div class="overlay-sheet overlay-sheet--modal" data-sheet="confirm"><div class="overlay-sheet-panel confirm-sheet"></div></div>`
    const one = (selector: string) => document.querySelector(selector)!
    return { actions: one('.choice-overlay'), chat: one('[data-sheet="room-chat"]'), friends: one('[data-sheet="friends-chat"]'), settings: one('[data-sheet="settings"]'), confirm: one('[data-sheet="confirm"]') }
  }
  afterEach(() => {
    document.documentElement.className = ''
    delete document.documentElement.dataset.theme
    document.body.innerHTML = ''
  })

  it.each(['light', 'dark'] as const)('puts the chat sheet of a room one layer under the dialogs of the page (%s theme)', (theme) => {
    const { actions, chat, confirm } = page('phone', theme)
    // At the same layer the later node wins, and a sheet comes after the page: the chat covered
    // the actions its own "⋯" opened.
    expect(layer(actions)).toBe(240)
    expect(layer(chat)).toBe(239)
    expect(layer(chat)).toBeLessThan(layer(actions))
    // A question the actions ask (remove a friend, reset a name) is a sheet: it stays over them,
    // by its place in the document.
    expect(layer(confirm)).toBe(layer(actions))
    expect(actions.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('does the same beside the rail, where a room in its draft has the chat as a drawer', () => {
    const { actions, chat } = page('rail')
    expect(layer(chat)).toBe(239)
    expect(layer(actions)).toBe(240)
  })

  it('leaves every other sheet at its layer: the chat with friends of the lobby, the settings of the room', () => {
    const { friends, settings } = page('phone')
    expect(layer(friends)).toBe(240)
    expect(layer(settings)).toBe(240)
    expect(layer(page('rail').friends)).toBe(240)
  })

  it('reads nothing outside the app shell', () => {
    expect(layer(page(null).chat)).toBe(240)
  })
})

describe('MultiplayerShell.css', () => {
  it('hangs every rule on the app shell, so the page without it reads none', () => {
    const css = readFileSync(resolve(__dirname, '../src/screens/MultiplayerShell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const selectors = [...css.matchAll(/(?:^|})\s*([^{}@]+)\{/g)].flatMap((match) => match[1].split(',')).map((selector) => selector.trim()).filter(Boolean)
    expect(selectors.length).toBeGreaterThan(40)
    for (const selector of selectors) {
      expect(selector, selector).toMatch(/^(html\.app-shell|\.app\.app-shell-on)[\s:.]/)
    }
    expect(css).not.toMatch(/@media/)
  })
})
