// @vitest-environment jsdom
//
// The multiplayer room beside the side rail of a desktop (desktop rework, D2): two columns, with the
// code, the one action and the chat docked in a side column, and nothing fixed to the bottom of the
// window (that strip is the anchor ad's). A room in its XI draft gives its side column to the draft
// (the pitch card and its ad); there the chat is the drawer of the phone shell, opened from the head
// of the room. jsdom has no layout: the tests read the markup and the declared values of the stylesheets.
// The phone shell and the page without the shell are covered by tests/app-shell-room.test.tsx.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { grantChatConsent } from '../src/chatModeration'
import type { XIEntry } from '../src/engine/sim'
import { setLang } from '../src/i18n'
import type { MultiplayerChatMessage, MultiplayerSession, MultiplayerSnapshot } from '../src/multiplayer'
import type { RoomConnectionHandlers } from '../src/multiplayerClient'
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

// A private World Cup room of four seats, as in tests/app-shell-room.test.tsx: Host (the viewer, p1)
// hosts it, Rival wears a Patrono frame and Lia the member frame. `hostDrafting` keeps the viewer in
// the middle of the XI draft while the others have confirmed theirs.
function roomSnapshot(status: 'lobby' | 'drafting' | 'live', { hostDrafting = false } = {}): MultiplayerSnapshot {
  const now = new Date().toISOString()
  const player = (id: string, slot: number, name: string, frame: Record<string, unknown> = {}) => {
    const drafted = status !== 'lobby' && !(hostDrafting && id === 'p1')
    return {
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
    }
  }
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
      // The waiting room with its players online: the countdown to the start runs.
      settings: status === 'lobby' ? { lobbyReadyAt: now } : null,
      created_at: now,
      updated_at: now,
      started_at: status !== 'lobby' ? now : null,
    },
    players: [
      player('p1', 1, 'Host'),
      player('p2', 2, 'Rival', { is_member: true, is_patron: true, equipped_frame_key: 'patron_aurora' }),
      player('p3', 3, 'Lia', { is_member: true, equipped_frame_key: 'member' }),
    ],
  } as MultiplayerSnapshot
}

function serveRoom(snapshot: MultiplayerSnapshot) {
  room.request.mockImplementation(async (action: string) => {
    if (action === 'join_room') return { ok: true, snapshot, session: SESSION }
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
    return { ok: true }
  })
}

type Mode = 'rail' | 'bar'

function renderScreen(mode: Mode) {
  const rail = mode === 'rail'
  return render(
    <AppShellProvider value rail={rail}>
      <div className={`app app-shell-on${rail ? ' app-shell-rail' : ''}`}>
        <AuthCtx.Provider value={authValue()}>
          <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
        </AuthCtx.Provider>
      </div>
    </AppShellProvider>,
  )
}

/** Joins the room by its code, through the code sheet of the shell. */
async function enterRoom(snapshot: MultiplayerSnapshot, mode: Mode = 'rail') {
  serveRoom(snapshot)
  const view = renderScreen(mode)
  fireEvent.click(await screen.findByRole('button', { name: 'I have a code' }))
  fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'ABC123' } })
  fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
  await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
  await waitFor(() => expect(room.handlers).not.toBeNull())
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  return view
}

const chatMessage = (id: string, body: string): MultiplayerChatMessage => ({
  id, room_id: 'room-1', player_id: 'p2', display_name: 'Rival', body, created_at: new Date().toISOString(),
})

const aside = () => document.querySelector<HTMLElement>('.room-aside')
const chatLines = (node: ParentNode) => Array.from(node.querySelectorAll('.chat-line:not(.is-system) > span'), (line) => line.textContent)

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

describe('the waiting room beside the side rail', () => {
  it('puts the code, the invitation, the one action and the chat in the side column', async () => {
    const view = await enterRoom(roomSnapshot('lobby'))
    const cols = view.container.querySelector<HTMLElement>('.room-cols')!
    expect(cols.className).toBe('room-cols')
    // The room on the left, then the side column, then the ad of the waiting room.
    expect(Array.from(cols.children, (child) => child.className)).toEqual(['room-cols-main', 'room-aside', 'room-cols-insert'])
    const side = aside()!
    expect(side.tagName).toBe('ASIDE')

    // The code in big letters, the link and the share button.
    expect(side.querySelector('.room-aside-code strong')?.textContent).toBe('ABC123')
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const copy = within(side).getByRole('button', { name: 'Copy link' })
    fireEvent.click(copy)
    await waitFor(() => expect(copy.textContent).toBe('Copied!'))
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/\/ABC123$/))
    const nativeShare = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: nativeShare })
    fireEvent.click(within(side).getByRole('button', { name: 'Invite to the room' }))
    await waitFor(() => expect(nativeShare).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringMatching(/\/ABC123$/) })))

    // The one action: the bar of the phone, docked in the side column, with the countdown over it.
    const bars = document.querySelectorAll<HTMLElement>('.app-bottombar')
    expect(bars).toHaveLength(1)
    expect(bars[0].className).toBe('app-bottombar is-docked room-bottombar')
    expect(bars[0].closest('.room-aside-card')).not.toBeNull()
    expect(bars[0].querySelector('.room-bottombar-note')?.textContent).toMatch(/^⏱ \d+:\d\d$/)
    const start = within(bars[0]).getByRole('button', { name: 'Fill CPU and start' }) as HTMLButtonElement
    expect(start.disabled).toBe(false)
    // The page has no second start button and no start panel: the side column says it under the action.
    expect(view.container.querySelector('.room-start-panel')).toBeNull()
    expect(side.querySelector('.room-aside-note')?.textContent).toContain('Open seats become CPU')
    fireEvent.click(start)
    await waitFor(() => expect(room.request).toHaveBeenCalledWith('start_draft', expect.objectContaining({ code: 'ABC123', playerId: 'p1' })))

    // The chat, docked and always open: its messages and its form, no sheet, no button to open it.
    const chat = side.querySelector<HTMLElement>('.room-aside-chat')!
    expect(chat.querySelector('.chat-panel .chat-messages')).not.toBeNull()
    expect(within(chat).getByPlaceholderText('Send a message...').closest('form')?.className).toBe('chat-form')
    expect(within(chat).queryByRole('button', { name: 'collapse chat' })).toBeNull()
    expect(document.querySelector('.overlay-sheet, .chat-fab, .multiplayer-chat, .room-header-chat, .room-chatbar')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the head of the room, its settings and its segments on the left', async () => {
    const view = await enterRoom(roomSnapshot('lobby'))
    const main = view.container.querySelector<HTMLElement>('.room-cols-main')!
    const head = main.querySelector<HTMLElement>('.room-rail-head')!
    expect(within(head).getByRole('heading', { level: 1 }).textContent).toContain('World Cup')
    expect(head.querySelector('.room-rail-status')?.textContent).toBe('waiting · 3/4')
    expect(within(head).getByRole('button', { name: 'Leave room' })).toBeTruthy()
    // The code and the chat are in the side column, so the head repeats neither.
    expect(head.querySelector('.room-header-code, .room-header-chat')).toBeNull()
    // The phone head and its settings row are not drawn.
    expect(view.container.querySelector('.room-shell-head, .room-shell-settings')).toBeNull()

    fireEvent.click(within(head).getByRole('button', { name: 'Room settings' }))
    const sheet = screen.getByRole('dialog', { name: 'Room settings' })
    expect(sheet.closest('.overlay-sheet')?.className).toContain('overlay-sheet--modal')
    expect(room.sheetOpen).toHaveBeenLastCalledWith('room_settings', 'multiplayer')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const tabs = within(screen.getByRole('tablist', { name: 'Room' })).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Room', 'Squads'])
    expect(tabs[0].closest('.room-cols-main')).toBe(main)
    // The seats, with their frames, in the first segment.
    const seats = document.getElementById('room-panel-room')!.querySelectorAll('.player-seat')
    expect(seats).toHaveLength(3)
    expect(seats[1].className).toContain('is-patron-frame')
    expect(seats[2].className).toContain('has-equipped-frame')
    // Another segment keeps the side column.
    fireEvent.click(tabs[1])
    expect(document.getElementById('room-panel-room')!.hidden).toBe(true)
    expect(aside()!.querySelector('.app-bottombar')).not.toBeNull()
    expect(aside()!.querySelector('.room-aside-chat .chat-form')).not.toBeNull()
  })

  it('shows a chat message from the socket in the docked chat, and counts it as read', async () => {
    await enterRoom(roomSnapshot('lobby'))
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'first message'), chatMessage('m2', 'second message')], true) })
    await waitFor(() => expect(chatLines(aside()!)).toEqual(['first message', 'second message']))
    // The chat is on screen: nothing waits unread, on the room tab of the chat either.
    expect(document.querySelector('.app-shell-badge, .friends-chat-tab-badge')).toBeNull()
  })

  it('gives a guest the invitation as its action', async () => {
    const snapshot = roomSnapshot('lobby')
    snapshot.room.host_player_id = 'p2'
    await enterRoom(snapshot)
    const bar = aside()!.querySelector<HTMLElement>('.app-bottombar')!
    expect(within(bar).queryByRole('button', { name: 'Fill CPU and start' })).toBeNull()
    const nativeShare = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: nativeShare })
    fireEvent.click(within(bar).getByRole('button', { name: 'Invite friends' }))
    await waitFor(() => expect(nativeShare).toHaveBeenCalledTimes(1))
  })
})

describe('a running room beside the side rail', () => {
  it('keeps the segments on the left and the ready action in the side column, in every segment', async () => {
    const view = await enterRoom(roomSnapshot('live'))
    const main = view.container.querySelector<HTMLElement>('.room-cols-main')!
    const tabs = within(screen.getByRole('tablist', { name: 'Room' })).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Match', 'Table', 'Squads', 'Goals'])
    expect(main.querySelector('.room-now-panel')).not.toBeNull()
    expect(main.querySelector('.insert-multiplayer-rail, .multiplayer-room-grid')).not.toBeNull()
    const ready = () => within(aside()!).getByRole('button', { name: /Ready for next round|Wait for all players|You are ready/ })
    expect(ready().closest('.app-bottombar.is-docked')).not.toBeNull()
    expect(document.querySelectorAll('.app-bottombar')).toHaveLength(1)
    // The ready bar of the page is not drawn.
    expect(view.container.querySelector('.room-ready-submit, .multiplayer-ready-actions')).toBeNull()
    for (const name of ['Squads', 'Table', 'Goals']) {
      fireEvent.click(screen.getByRole('tab', { name }))
      expect(ready().closest('[hidden]')).toBeNull()
      expect(aside()!.querySelector('.room-aside-chat .chat-messages')).not.toBeNull()
    }
    expect(document.querySelector('.overlay-sheet')).toBeNull()
  })

  it('ends the segment of the match with the table and the fixtures, above the unit of the room, in the left column', async () => {
    const view = await enterRoom(roomSnapshot('live'))
    const grid = view.container.querySelector<HTMLElement>('.room-cols-main .multiplayer-room-grid')!
    const section = grid.querySelector<HTMLElement>('.room-championship > .room-table-section')!
    expect(section.closest('[hidden]')).toBeNull()
    expect(within(section).getByRole('heading', { level: 2, name: 'Standings and fixtures' })).toBeTruthy()
    expect(within(section).getByRole('heading', { name: 'Next round' })).toBeTruthy()
    // The match, the table, then the unit: the children of the grid keep the order of the site.
    const order = Array.from(grid.children, (child) => ['multiplayer-room-main', 'room-championship', 'insert-multiplayer-rail'].find((name) => child.classList.contains(name)) ?? child.className)
    expect(order).toEqual(['multiplayer-room-main', 'room-championship', 'insert-multiplayer-rail'])
    expect(aside()!.querySelector('.room-table-section, .multiplayer-room-side')).toBeNull()
    // The segment "Table" is the same panel, alone; the match takes it back.
    fireEvent.click(screen.getByRole('tab', { name: 'Table' }))
    expect(grid.querySelector('.room-table-section')).toBeNull()
    expect(document.getElementById('room-panel-table')!.hidden).toBe(false)
    expect(document.querySelectorAll('.multiplayer-room-side')).toHaveLength(1)
    fireEvent.click(screen.getByRole('tab', { name: 'Match' }))
    expect(grid.querySelector('.room-table-section .multiplayer-room-side')).not.toBeNull()
    expect(document.getElementById('room-panel-table')!.hidden).toBe(true)
  })

  it('keeps the side column once the player has confirmed the XI and waits for the room', async () => {
    const view = await enterRoom(roomSnapshot('drafting'))
    expect(view.container.querySelector('.room-cols')?.className).toBe('room-cols')
    expect(aside()!.querySelector('.room-aside-chat .chat-form')).not.toBeNull()
    expect(view.container.querySelector('.draft-screen')).toBeNull()
  })
})

describe('a room in its draft beside the side rail', () => {
  it('gives its side column to the draft, with the code, the share button and the chat button in its head', async () => {
    const view = await enterRoom(roomSnapshot('drafting', { hostDrafting: true }))
    const cols = view.container.querySelector<HTMLElement>('.room-cols')!
    // Two columns from the first render, before the squads of the draft load: the room itself, and
    // the column the draft fills. The side column of the other moments (code, action, chat) is not there.
    expect(cols.className).toBe('room-cols has-draft-side')
    expect(aside()).toBeNull()
    expect(Array.from(cols.children, (child) => child.className)).toEqual(['room-cols-main', 'room-draft-side'])
    // The room draws no bar: the draft brings its own.
    expect(document.querySelector('.room-bottombar')).toBeNull()

    // The draft draws its pitch card and its ad in that column, not under the head of the room:
    // there the pitch started in the strip of the anchor ad. The album stays in the room.
    const draftSide = cols.querySelector<HTMLElement>(':scope > .room-draft-side')!
    await waitFor(() => expect(draftSide.querySelector('.draft-side')).not.toBeNull(), { timeout: 10_000 })
    const draftScreen = view.container.querySelector<HTMLElement>('.room-cols-main .draft-screen')!
    expect(draftScreen.classList.contains('has-side-host')).toBe(true)
    expect(draftScreen.querySelector('.album-page')).not.toBeNull()
    expect(draftScreen.querySelector('.draft-tray, .insert-draft')).toBeNull()
    expect(Array.from(draftSide.querySelector('.draft-side')!.children, (child) => child.classList[0])).toEqual(['draft-side-track', 'ad-slot'])
    expect(draftSide.querySelectorAll('.app-bottombar.is-docked.draft-tray')).toHaveLength(1)
    expect(draftSide.querySelectorAll('.pitch-slot')).toHaveLength(11)
    expect(document.querySelectorAll('.app-bottombar')).toHaveLength(1)
    expect(document.querySelectorAll('.insert-draft')).toHaveLength(1)

    const head = view.container.querySelector<HTMLElement>('.room-rail-head')!
    const code = within(head).getByRole('button', { name: 'Copy the link of room ABC123' })
    expect(code.textContent).toBe('ABC123')
    expect(within(head).getByRole('button', { name: 'Invite to the room' })).toBeTruthy()
    const chatButton = () => within(head).getByRole('button', { name: /^Room chat/ })
    // The chat bar at the bottom of the room is the phone's: beside the rail the head has the button.
    expect(document.querySelector('.room-chatbar')).toBeNull()

    // A message with the chat closed: the button counts it.
    act(() => { room.handlers?.onChat?.([chatMessage('m1', 'during the draft')], true) })
    await waitFor(() => expect(chatButton().querySelector('.app-shell-badge')?.textContent).toBe('1'))
    expect(chatButton().getAttribute('aria-label')).toBe('Room chat, 1 new messages')

    // The chat opens as the drawer, and Escape closes it.
    fireEvent.click(chatButton())
    const sheet = screen.getByRole('dialog', { name: 'Room chat' })
    expect(sheet.closest('.overlay-sheet')?.className).toContain('overlay-sheet--drawer')
    expect(room.sheetOpen).toHaveBeenLastCalledWith('room_chat', 'multiplayer')
    expect(chatLines(sheet)).toEqual(['during the draft'])
    expect(chatButton().querySelector('.app-shell-badge')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

describe('the phone shell keeps its own room', () => {
  it('draws no columns, and keeps the fixed bar and the chat sheet', async () => {
    const view = await enterRoom(roomSnapshot('lobby'), 'bar')
    expect(view.container.querySelector('.room-cols, .room-aside, .room-rail-head, .room-cols-insert')).toBeNull()
    expect(document.querySelector('.app-bottombar')?.className).toBe('app-bottombar room-bottombar')
    expect(view.container.querySelector('.room-shell-head .room-shell-settings')).not.toBeNull()
  })
})

describe('MultiplayerRail.css', () => {
  const stylesheets = [
    'src/index.css',
    'src/components/appShell/AppShell.css',
    'src/screens/GameEditorial.css',
    'src/screens/MultiplayerShell.css',
    'src/screens/MultiplayerRail.css',
    'src/components/ClubIdentity.css',
  ].map((file) => readFileSync(resolve(__dirname, '..', file), 'utf8'))

  /** The markup of the room the stylesheets see: the page, its two columns and the seats. */
  function mountRoom(mode: Mode, single = false) {
    document.body.innerHTML = `
      <div class="app app-shell-on${mode === 'rail' ? ' app-shell-rail' : ''}">
        <div class="multiplayer-screen room-edition is-waiting">
          <div class="room-cols${single ? ' is-single' : ''}">
            <div class="room-cols-main"><section class="paper-panel player-list-panel"><div class="player-grid"></div></section></div>
            <aside class="room-aside"><section class="room-aside-card"></section><div class="room-aside-chat"><section class="chat-panel"><div class="chat-messages"></div></section></div></aside>
            <div class="room-cols-insert"><div class="insert-multiplayer-lobby"></div></div>
          </div>
          <div class="multiplayer-msg"></div>
          <div class="club-entry"></div>
        </div>
      </div>`
    const pick = (selector: string) => document.querySelector(selector)!
    return { cols: pick('.room-cols'), aside: pick('.room-aside'), grid: pick('.player-grid'), chat: pick('.room-aside-chat'), messages: pick('.chat-messages'), notice: pick('.multiplayer-msg'), entry: pick('.club-entry') }
  }

  it('hangs every rule on the shell of a desktop', () => {
    const css = stylesheets[4].replace(/\/\*[\s\S]*?\*\//g, '')
    const selectors = [...css.matchAll(/(?:^|[{}])\s*([^{}@]+)\{/g)].flatMap((match) => match[1].split(',')).map((selector) => selector.trim()).filter(Boolean)
    expect(selectors.length).toBeGreaterThan(30)
    for (const selector of selectors) expect(selector, selector).toMatch(/^(:root\[data-theme='dark'\] )?\.app\.app-shell(-on\.app-shell)?-rail[\s.:]/)
  })

  it.each([1024, 1239, 1240, 1255, 1256, 1280, 1440])('lays the room out in two columns at %ipx, with the side column sticky above the anchor strip', (width) => {
    const { cols, aside, grid, chat, messages, notice, entry } = mountRoom('rail')
    const css = createCssResolver(stylesheets, { width })
    const value = (node: Element, property: string) => css.winners(node).get(property)?.value
    expect(value(cols, 'display')).toBe('grid')
    expect(value(cols, 'grid-template-columns')).toBe('minmax(0, 1fr) var(--shell-aside-w)')
    expect(value(cols, 'column-gap')).toBe('var(--shell-cols-gap)')
    expect(value(cols, 'align-items')).toBe('start')
    // The ad of the waiting room: under the seats where the left column holds 728px, else under both.
    expect(value(cols, 'grid-template-areas')?.replace(/\s+/g, ' ')).toBe(width >= 1256 ? "'main aside' 'insert aside'" : "'main aside' 'insert insert'")
    expect(value(aside, 'position')).toBe('sticky')
    expect(value(aside, 'top')).toBe('var(--shell-aside-top)')
    expect(value(aside, 'max-height')).toBe('calc(100vh - max(var(--room-cols-top, 22px), var(--shell-aside-top)) - var(--shell-anchor-zone))')
    // The chat takes what the column leaves, from 260px up to 600px; its messages scroll inside it.
    expect(value(chat, 'flex')).toBe('0 1 600px')
    expect(value(chat, 'min-height')).toBe('260px')
    expect(value(messages, 'max-height')).toBe('none')
    // Four seats in a row beside the side column, three in a narrower window.
    expect(value(grid, 'grid-template-columns')).toBe(width >= 1240 ? 'repeat(4, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))')
    // The notice of the room and the banner of a club that enters stay above the strip of the anchor ad.
    expect(value(notice, 'bottom')).toBe('calc(var(--shell-anchor-zone) + 12px)')
    expect(value(entry, 'bottom')).toBe('calc(var(--shell-anchor-zone) + 12px)')
  })

  it('makes a room in a live draft one column, and leaves the seats of the draft room alone', () => {
    const { cols, grid } = mountRoom('rail', true)
    const css = createCssResolver(stylesheets, { width: 1440 })
    expect(css.winners(cols).get('grid-template-columns')?.value).toBe('minmax(0, 1fr)')
    expect(css.winners(grid).get('grid-template-columns')?.value).toBe('repeat(auto-fill, minmax(210px, 1fr))')
  })

  it.each([1024, 1280, 1440])('keeps the two columns for a room in its XI draft at %ipx, the side one as tall as the room', (width) => {
    document.body.innerHTML = `
      <div class="app app-shell-on app-shell-rail">
        <div class="multiplayer-screen room-edition">
          <div class="room-cols has-draft-side">
            <div class="room-cols-main"><section class="room-rail-head"><div class="room-rail-head-row"><div class="room-rail-head-name"></div><div class="room-rail-head-side"></div></div></section><section class="paper-panel player-list-panel"><div class="player-grid"></div></section></div>
            <div class="room-draft-side"><div class="draft-side"><div class="draft-side-track"></div></div></div>
          </div>
        </div>
      </div>`
    const pick = (selector: string) => document.querySelector(selector)!
    const css = createCssResolver(stylesheets, { width })
    const value = (selector: string, property: string) => css.winners(pick(selector)).get(property)?.value
    expect(value('.room-cols', 'grid-template-columns')).toBe('minmax(0, 1fr) var(--shell-aside-w)')
    // The column of the draft takes the place of the side column, from the top of the room, and is as
    // tall as the room: the pitch card of the draft follows the scroll inside it.
    expect(value('.room-draft-side', 'grid-area')).toBe('aside')
    expect(value('.room-draft-side', 'align-self')).toBe('stretch')
    expect(value('.room-draft-side', 'display')).toBe('flex')
    expect(value('.room-draft-side', 'flex-direction')).toBe('column')
    expect(value('.draft-side', 'flex')).toBe('1 1 auto')
    // The head of the room is as narrow as the album: its tools go under the name when they do not fit.
    expect(value('.room-rail-head-row', 'flex-wrap')).toBe('wrap')
    expect(value('.room-rail-head-side', 'max-width')).toBe('100%')
    // The seats of the draft room ("Elencos") stay as wide as the page draws them.
    expect(value('.player-grid', 'grid-template-columns')).toBe('repeat(auto-fill, minmax(210px, 1fr))')
  })

  it('styles nothing of the phone shell', () => {
    const { cols, aside, grid, notice } = mountRoom('bar')
    const css = createCssResolver(stylesheets, { width: 1440 })
    expect(css.winners(cols).get('display')).toBeUndefined()
    expect(css.winners(aside).get('position')).toBeUndefined()
    expect(css.winners(grid).get('grid-template-columns')?.value).toBe('repeat(auto-fill, minmax(210px, 1fr))')
    expect(css.winners(notice).get('bottom')?.value).toBe('calc(18px + var(--safe-bottom))')
  })
})
