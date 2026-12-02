// @vitest-environment jsdom
//
// The Multi tab beside the side rail of a desktop (desktop rework, D3): the lobby of the phone in
// two columns under the head of the page. Salas · Arena · Liga FdS are the segments of the head,
// with the chat of the friends; the segment is the column at the left; the cards of the Arena and
// of the Liga FdS (each opens its segment) and the 300×250 are the column at the right; the band
// closes the page. A new room picks its competition in a grid of cards. jsdom has no layout: the
// grid, the widths and the positions of the units are measured in a browser in the PR; here the
// tests read the markup, the units that mount, and the declared values.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider, RAIL_SWAP_SETTLE_MS } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { AppHeader } from '../src/components/appShell/AppHeader'
import { setLang } from '../src/i18n'
import type { MultiplayerRoomSummary } from '../src/multiplayer'
import type { MultiplayerOwnRoom } from '../src/multiplayerClient'
import { REPLAY_KEPT_ATTRIBUTES } from '../src/posthog'
import { Multiplayer } from '../src/screens/Multiplayer'
import { createCssResolver } from './css-computed'
import { parseRules, selectorsOf } from './css-rules'
import { SEASON_7_EVE, openSeason7, setCreateLockClock } from './season7'

const lobby = vi.hoisted(() => ({
  request: vi.fn(),
  myRooms: [] as unknown[],
  sessions: [] as { roomCode: string; playerId: string; playerToken: string }[],
}))

vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: lobby.request,
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: lobby.myRooms })),
  loadMultiplayerSessions: vi.fn(() => [...lobby.sessions]),
  loadMultiplayerSession: vi.fn((code: string) => lobby.sessions.find((saved) => saved.roomCode === code.toUpperCase()) ?? null),
  removeMultiplayerSession: vi.fn(),
  clearMultiplayerSessions: vi.fn(),
}))
vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({ ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })),
  watchDmInvalidations: vi.fn(() => () => {}),
}))

// Every ad unit that mounts, with the size it asked for: on the site each one is a request.
const units = vi.hoisted(() => ({ mounted: [] as string[] }))
vi.mock('../src/components/PaperInsert', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/PaperInsert')>()
  const React = await import('react')
  type Props = Parameters<typeof actual.PaperInsert>[0]
  return {
    ...actual,
    PaperInsert: (props: Props) => {
      const asked = props.size
      const size = !asked ? 'auto' : 'width' in asked ? `${asked.width}x${asked.height}` : `${asked.desktop.width}x${asked.desktop.height}`
      React.useEffect(() => { units.mounted.push(`${props.className}:${size}`) }, [props.className, size])
      return React.createElement('div', { className: `ad-slot ${props.className ?? ''}`, 'data-size': size })
    },
  }
})

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: 'user-1', email: 'player@test.local', isRegistered: true,
    paid: false, renewsAt: null, patron: false, lifetimeMember: false, lifetimePatron: false, provider: null,
    subscriptionActive: false, discordId: null, displayName: 'Host', displayNameChangedAt: null, favoriteClub: null,
    favoriteClubPrompted: true, cloudEnabled: true, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }), setFavoriteClub: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}

const seat = (code: string, overrides: Partial<MultiplayerOwnRoom> = {}): MultiplayerOwnRoom => ({
  code, competition: 'brasileirao', capacity: 20, status: 'lobby', role: 'guest', playerId: `p-${code}`, updatedAt: '2026-11-17T12:00:00.000Z', ...overrides,
})

const summary = (code: string, status: 'lobby' | 'live', humans: number): MultiplayerRoomSummary => ({
  room: { id: `room-${code}`, code, competition: 'worldcup', capacity: 8, status, updated_at: new Date().toISOString(), settings: { lobbyReadyAt: null } },
  humanCount: humans, onlineHumans: humans, confirmedHumans: 0, cpuCount: 0, memberRoom: false, hostName: 'Rival', hostIsMember: false, hostIsAdmin: false,
})

// An edition of the Weekend League whose queue takes players; `black` is the FdS edição Black.
function weekendEvent({ black = false }: { black?: boolean } = {}) {
  const day = 86_400_000
  const startsAt = new Date(Date.now() - day).toISOString()
  return {
    id: 'weekend-test', starts_at: startsAt, ends_at: new Date(Date.now() + day).toISOString(),
    patron_cutoff_at: startsAt, points_multiplier: 2, multiplier_starts_at: startsAt, settled_at: null,
    edition_theme: black ? 'black' : null,
  }
}

function serve({ rooms = [] as MultiplayerOwnRoom[], black = false, open = true } = {}) {
  lobby.myRooms = rooms
  lobby.sessions = rooms.map((room) => ({ roomCode: room.code, playerId: room.playerId, playerToken: `token-${room.code}` }))
  lobby.request.mockReset().mockImplementation(async (action: string) => {
    if (action === 'weekend_status') return { ok: true, event: weekendEvent({ black }), ranking: [] }
    if (action === 'list_public') return open ? { ok: true, rooms: [summary('OPEN01', 'lobby', 3)], activeRooms: [summary('LIVE01', 'live', 6)] } : { ok: true, rooms: [], activeRooms: [] }
    return { ok: false, error: 'test-stop' }
  })
}

const handlers = () => ({ onRanking: vi.fn(), onLeagues: vi.fn(), onMedals: vi.fn(), onLobbyTabChange: vi.fn() })

type Mode = 'rail' | 'phone' | 'site'

/** The lobby as App draws it: beside the desktop rail, in the phone shell (with its header), or on the site. */
function tree(mode: Mode, auth: AuthValue, props: ReturnType<typeof handlers>) {
  const shell = mode !== 'site'
  return (
    <AppShellProvider value={shell} rail={mode === 'rail'}>
      {mode === 'phone' && <AppHeader title="Multi" titleAlways back={null} />}
      <div className={mode === 'rail' ? 'app app-shell-on app-shell-rail' : shell ? 'app app-shell-on' : 'app'}>
        <AuthCtx.Provider value={auth}>
          <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} {...props} />
        </AuthCtx.Provider>
      </div>
    </AppShellProvider>
  )
}

function renderLobby(mode: Mode, { auth = authValue(), props = handlers() }: { auth?: AuthValue; props?: ReturnType<typeof handlers> } = {}) {
  const view = render(tree(mode, auth, props))
  // The window crosses 1024px: App gives the same screen the other shell, and the screen stays mounted.
  const cross = (next: Mode) => view.rerender(tree(next, auth, props))
  return { ...view, props, cross }
}

const one = (root: ParentNode, selector: string) => {
  const node = root.querySelector<HTMLElement>(selector)
  if (!node) throw new Error(`missing ${selector}`)
  return node
}

const lobbyIsUp = () => waitFor(() => expect(document.querySelector('.multi-board-row')).not.toBeNull())

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  units.mounted = []
  document.documentElement.className = ''
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
beforeEach(openSeason7)
beforeEach(() => setCreateLockClock(SEASON_7_EVE))
afterEach(() => {
  cleanup()
  document.documentElement.className = ''
  setCreateLockClock(null)
})

describe('the Multi tab beside the side rail', () => {
  it('draws the head of the page with the segments and the chat, and the edition line', async () => {
    serve({ rooms: [seat('QABR20'), seat('QAWC48', { competition: 'worldcup', capacity: 48, status: 'live' })] })
    renderLobby('rail')
    await lobbyIsUp()
    const head = one(document, '.multi-desk > .app-desk-head')
    expect(one(head, 'h1').textContent).toBe('Multi')
    const side = one(head, '.app-desk-head-side')
    const tabs = within(side).getByRole('tablist', { name: 'Multiplayer' })
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Salas', 'Arena', 'Liga FdS'])
    expect(within(tabs).getByRole('tab', { name: 'Salas' }).getAttribute('aria-selected')).toBe('true')
    // The chat is a button of the head, after the segments: there is no floating chat on the page.
    const chat = within(side).getByRole('button', { name: 'Chat com amigos' })
    expect(chat.classList.contains('multi-desk-chat')).toBe(true)
    expect(side.lastElementChild).toBe(chat)
    // The edition line counts the rooms of the player and the open rooms, and says when the Arena opens.
    await waitFor(() => expect(one(document, '.app-desk-edition').firstElementChild?.textContent).toBe('2 salas suas · 1 aberta agora'))
    expect(one(document, '.app-desk-edition').lastElementChild?.textContent).toMatch(/^a Arena (abre às \d+h|está aberta)$/)
    // The page of the site is not there: its frame, its tabs, its title, its floating chat.
    expect(document.querySelector('.mpl-bar, .mpl-tab, .mpl-title, .multiplayer-chat, .chat-fab, .mpl-rooms, .app-seg-sticky')).toBeNull()
  })

  it('puts the segment in the left column and the Arena, the Liga FdS and the 300×250 in the right one', async () => {
    serve({ rooms: [seat('QABR20')] })
    renderLobby('rail')
    await lobbyIsUp()
    const cols = one(document, '.multi-desk > .app-desk-cols.multi-desk-cols')
    expect(cols.previousElementSibling?.matches('.app-desk-edition')).toBe(true)
    const [main, aside] = [...cols.children] as HTMLElement[]
    expect(cols.children).toHaveLength(2)
    expect(main.matches('.multi-desk-main')).toBe(true)
    // Salas as on the phone: create and join first, then the rooms of the player before the open ones.
    const rooms = one(main, '.multi-panel:not([hidden])')
    expect(within(rooms).getAllByRole('button', { name: /^(Criar sala|Tenho um código)$/ }).map((button) => button.textContent)).toEqual(['Criar sala', 'Tenho um código'])
    expect([...rooms.querySelectorAll('.app-section-head h2')].map((heading) => heading.textContent)).toEqual(['Suas salas', 'Para entrar', 'Ao vivo', 'Temporada'])
    expect(aside.matches('aside.app-desk-aside.multi-desk-aside')).toBe(true)
    expect([...aside.children].map((node) => node.className)).toEqual([
      'app-card multi-desk-card is-arena',
      'app-card multi-desk-card is-weekend',
      'ad-slot mpl-insert multi-desk-insert',
    ])
    // The band closes the page, under both columns.
    const end = cols.nextElementSibling as HTMLElement
    expect(end.matches('.multi-insert.multi-desk-end')).toBe(true)
    expect(end.nextElementSibling).toBeNull()
    expect(one(end, '.ad-slot').classList.contains('mpl-insert-end')).toBe(true)
  })

  it('for a player with no room: no "Suas salas" and no count of zero, the open rooms under the pair, the Arena as the card at the right', async () => {
    serve()
    renderLobby('rail')
    await lobbyIsUp()
    const rooms = one(document, '.multi-desk-main .multi-panel:not([hidden])')
    expect([...rooms.querySelectorAll('.app-section-head h2')].map((heading) => heading.textContent)).toEqual(['Para entrar', 'Ao vivo', 'Temporada'])
    // The row of the Arena is the phone's: here the Arena is the card of the right column.
    expect(rooms.querySelector('.multi-mine, .app-empty, .app-sk-rows, .multi-arena-way')).toBeNull()
    expect(one(document, '.multi-desk-aside .multi-desk-card.is-arena')).toBeTruthy()
    expect(one(document, '.app-desk-edition').firstElementChild?.textContent).toBe('1 aberta agora')
  })

  it('says an empty listing in words, in the edition line and in one line of Salas whose link opens the create sheet', async () => {
    serve({ open: false })
    renderLobby('rail')
    const line = await waitFor(() => one(document, '.multi-desk-main .multi-board-none'))
    expect(line.textContent).toBe('Nenhuma sala esperando agora. Criar uma sala')
    expect(one(document, '.app-desk-edition').firstElementChild?.textContent).toBe('nenhuma sala aberta agora')
    expect(document.querySelector('.multi-desk-main .app-empty, .multi-desk-main .multi-mine')).toBeNull()
    fireEvent.click(within(line).getByRole('button', { name: 'Criar uma sala' }))
    expect(screen.getByRole('dialog', { name: 'Criar sala' })).toBeTruthy()
  })

  it('mounts the two units of the lobby once, at the sizes of the site, and no other on a segment change', async () => {
    serve()
    renderLobby('rail')
    await lobbyIsUp()
    expect(units.mounted).toEqual(['mpl-insert multi-desk-insert:300x250', 'mpl-insert mpl-insert-end:728x90'])
    fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Liga FdS' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Salas' }))
    expect(units.mounted).toHaveLength(2)
    expect(document.querySelectorAll('.ad-slot')).toHaveLength(2)
  })

  it('opens the segment of each card at the right, and keeps the cards on view', async () => {
    serve()
    const { props } = renderLobby('rail')
    await lobbyIsUp()
    const aside = one(document, '.multi-desk-aside')
    const arena = one(aside, '.multi-desk-card.is-arena')
    expect(one(arena, 'h2').textContent).toMatch(/^(Abre às \d+h|A Arena está aberta)$/)
    fireEvent.click(within(arena).getByRole('button', { name: 'Ver a Arena' }))
    expect(screen.getByRole('tab', { name: 'Arena' }).getAttribute('aria-selected')).toBe('true')
    expect(props.onLobbyTabChange).toHaveBeenLastCalledWith('arena')
    await waitFor(() => expect(one(document, '#multi-lobby-panel-arena').hidden).toBe(false))
    expect(document.querySelector('#multi-lobby-panel-arena .multi-arena')).not.toBeNull()

    const weekend = one(aside, '.multi-desk-card.is-weekend')
    await waitFor(() => expect(one(weekend, 'h2').textContent).toBe('Fila aberta'))
    expect(one(weekend, '.multi-desk-card-sub').textContent).toBe('Pontos 2× na edição')
    fireEvent.click(within(weekend).getByRole('button', { name: 'Ver a Liga' }))
    expect(props.onLobbyTabChange).toHaveBeenLastCalledWith('weekend')
    await waitFor(() => expect(one(document, '#multi-lobby-panel-weekend').hidden).toBe(false))
    // The block of the site keeps its tokens: it is drawn inside the frame that defines them.
    expect(one(document, '#multi-lobby-panel-weekend').matches('.mpl-frame')).toBe(true)
    expect(document.querySelector('#multi-lobby-panel-weekend > .weekend-league')).not.toBeNull()
    expect(one(document, '#multi-lobby-panel-arena').hidden).toBe(true)
    expect(document.querySelector('.multi-desk-aside .multi-desk-card.is-arena')).not.toBeNull()
  })

  it('draws the card of the FdS edição Black in black, with its label', async () => {
    serve({ black: true })
    renderLobby('rail')
    await waitFor(() => expect(one(document, '.multi-desk-card.is-weekend').classList.contains('is-black')).toBe(true))
    expect(one(document, '.multi-desk-card.is-weekend .multi-desk-kicker').textContent).toBe('★ Liga FdS · FDS EDIÇÃO BLACK')
  })

  it('opens the chat of the friends in the drawer from the head', async () => {
    serve()
    renderLobby('rail')
    await lobbyIsUp()
    fireEvent.click(screen.getByRole('button', { name: 'Chat com amigos' }))
    const dialog = await screen.findByRole('dialog', { name: 'Chat com amigos' })
    expect(dialog.classList.contains('multi-chat-sheet')).toBe(true)
    expect(dialog.closest('.overlay-sheet')?.classList.contains('overlay-sheet--drawer')).toBe(true)
  })

  it('says a refused join by code inside the code modal, once, with no toast behind the dimmed page', async () => {
    serve()
    const others = lobby.request.getMockImplementation()!
    lobby.request.mockImplementation(async (action: string) => action === 'join_room' ? { ok: false, error: 'app-update-required' } : others(action))
    renderLobby('rail')
    await lobbyIsUp()
    fireEvent.click(screen.getByRole('button', { name: 'Tenho um código' }))
    const modal = screen.getByRole('dialog', { name: 'Entrar com código' })
    fireEvent.change(within(modal).getByLabelText('Código da sala'), { target: { value: 'APPNEW' } })
    fireEvent.click(within(modal).getByRole('button', { name: 'Entrar na sala' }))
    const text = 'Esta sala é de uma competição que esta versão do app ainda não tem. Atualize o app na loja para entrar.'
    await screen.findByText(text)

    expect(modal.textContent).toContain(text)
    const alert = within(modal).getByRole('alert')
    expect(within(alert).getByText(text)).toBeTruthy()
    expect(alert.compareDocumentPosition(one(modal, '.mpl-join-note')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Entrar com código' })).toBe(modal)
    expect(screen.getAllByText(text)).toHaveLength(1)
    expect(document.querySelector('.multiplayer-msg')).toBeNull()

    // Closing the modal hands the message back to the toast of the page.
    fireEvent.click(within(modal).getByRole('button', { name: 'Fechar' }))
    const toast = await waitFor(() => one(document, '.multiplayer-msg'))
    expect(within(toast).getByText(text)).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Entrar com código' })).toBeNull()
  })

  it('offers the competitions of a new room as a grid of cards, and the phone keeps its chips', async () => {
    serve()
    renderLobby('rail')
    await lobbyIsUp()
    fireEvent.click(screen.getByRole('button', { name: 'Criar sala' }))
    const dialog = await screen.findByRole('dialog', { name: 'Criar sala' })
    const grid = within(dialog).getByRole('group', { name: /Competição/ })
    expect(grid.className).toBe('mpl-comps is-desk-grid')
    const cards = [...grid.querySelectorAll<HTMLButtonElement>('button.mpl-comp')]
    expect(cards.length).toBeGreaterThan(3)
    for (const card of cards) {
      expect(card.querySelector('.mpl-comp-name')?.textContent).toBeTruthy()
      expect(card.querySelector('.mpl-comp-seats')?.textContent).toBeTruthy()
    }
    expect(cards.filter((card) => card.getAttribute('aria-pressed') === 'true')).toHaveLength(1)
    const other = cards.find((card) => card.getAttribute('aria-pressed') === 'false' && !card.querySelector('.mpl-star, .mpl-comp-patron')) as HTMLButtonElement
    fireEvent.click(other)
    expect(other.getAttribute('aria-pressed')).toBe('true')
    cleanup()

    serve()
    renderLobby('phone')
    await lobbyIsUp()
    fireEvent.click(screen.getByRole('button', { name: 'Criar sala' }))
    const sheet = await screen.findByRole('dialog', { name: 'Criar sala' })
    expect(within(sheet).getByRole('group', { name: /Competição/ }).className).toBe('mpl-comps')
  })

  it('shows the gate under the head of the page to a visitor, with the band', async () => {
    serve()
    renderLobby('rail', { auth: authValue({ isRegistered: false, userId: null, email: null }) })
    const page = one(document, '.multiplayer-screen > .multi-page.multi-desk')
    expect(one(page, '.app-desk-head h1').textContent).toBe('Multi')
    expect(one(page, '.multi-gate h2').textContent).toBe('Crie uma conta para jogar online')
    expect(document.querySelector('.paper-panel')).toBeNull()
    await waitFor(() => expect(units.mounted).toEqual(['mpl-insert mpl-insert-end:728x90']))
  })
})

// The lobby beside the rail is another tree than the lobby of the site: a window that crosses 1024px
// swaps them, and every unit that mounts again is a new request to AdSense. The units are those of
// the lobby that mounted them, by the rule of the Home (`useShellPageUnits`).
describe('the units of the lobby when the window crosses 1024px', () => {
  const DESK = ['mpl-insert multi-desk-insert:300x250', 'mpl-insert mpl-insert-end:728x90']
  const SITE = ['mpl-insert:300x250', 'mpl-insert mpl-insert-end:728x90']
  const onView = () => [...document.querySelectorAll('.ad-slot')].map((node) => node.className.replace('ad-slot ', ''))
  // The lobby loads on real timers; only the wait of the rule runs on the fake clock.
  const clock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  afterEach(() => { vi.useRealTimers() })

  it('requests no unit for a lobby that was not the one of the mount: the window left the rail for good', async () => {
    serve({ rooms: [seat('QABR20')] })
    const view = renderLobby('rail')
    await lobbyIsUp()
    expect(units.mounted).toEqual(DESK)
    clock()
    view.cross('site')
    // The lobby of the site, with its board and its side column, and no unit.
    expect(document.querySelector('.mpl-frame .mpl-rooms')).not.toBeNull()
    expect(document.querySelector('.multi-desk')).toBeNull()
    expect(onView()).toEqual([])
    // A second on the other side of 1024px: the lobby gives the units up until it mounts again.
    act(() => { vi.advanceTimersByTime(RAIL_SWAP_SETTLE_MS) })
    expect(onView()).toEqual([])
    view.cross('rail')
    expect(document.querySelector('.multi-desk .multi-desk-cols')).not.toBeNull()
    expect(onView()).toEqual([])
    // The column at the right keeps its two cards, and the wrapper of the band is empty (hidden by `:empty`).
    expect([...one(document, '.multi-desk-aside').children].map((node) => node.className)).toEqual([
      'app-card multi-desk-card is-arena',
      'app-card multi-desk-card is-weekend',
    ])
    expect(one(document, '.multi-desk-end').childNodes).toHaveLength(0)
    // More crossings, slow or fast, ask for nothing.
    view.cross('site')
    act(() => { vi.advanceTimersByTime(150) })
    view.cross('rail')
    act(() => { vi.advanceTimersByTime(5000) })
    expect(onView()).toEqual([])
    expect(units.mounted).toEqual(DESK)
  })

  it('gets its units back after a window that crossed 1024px for a moment (a full-page capture, the print preview)', async () => {
    serve()
    const view = renderLobby('rail')
    await lobbyIsUp()
    clock()
    view.cross('site')
    // The lobby of the site, for that moment, asks for nothing.
    expect(onView()).toEqual([])
    expect(units.mounted).toEqual(DESK)
    act(() => { vi.advanceTimersByTime(200) })
    view.cross('rail')
    expect(onView()).toEqual(['mpl-insert multi-desk-insert', 'mpl-insert mpl-insert-end'])
    // The same two units, and they stay: the moment on the other side started no countdown that ends later.
    expect(units.mounted).toEqual([...DESK, ...DESK])
    act(() => { vi.advanceTimersByTime(5000) })
    expect(onView()).toHaveLength(2)
    expect(units.mounted).toHaveLength(4)
  })

  it('keeps the units to the lobby of the site when that is the one that mounted', async () => {
    serve()
    const view = renderLobby('site')
    await waitFor(() => expect(document.querySelector('.mpl-board')).not.toBeNull())
    expect(units.mounted).toEqual(SITE)
    clock()
    view.cross('rail')
    expect(document.querySelector('.multi-desk .multi-desk-cols')).not.toBeNull()
    expect(onView()).toEqual([])
    act(() => { vi.advanceTimersByTime(RAIL_SWAP_SETTLE_MS) })
    view.cross('site')
    expect(document.querySelector('.mpl-frame .mpl-rooms')).not.toBeNull()
    expect(onView()).toEqual([])
    expect(units.mounted).toEqual(SITE)
  })

  it('holds the band of the visitor gate to the same rule', async () => {
    serve()
    const view = renderLobby('rail', { auth: authValue({ isRegistered: false, userId: null, email: null }) })
    await waitFor(() => expect(units.mounted).toEqual(['mpl-insert mpl-insert-end:728x90']))
    clock()
    view.cross('site')
    expect(document.querySelector('.multiplayer-login-panel')).not.toBeNull()
    expect(onView()).toEqual([])
    act(() => { vi.advanceTimersByTime(RAIL_SWAP_SETTLE_MS) })
    view.cross('rail')
    expect(document.querySelector('.multi-desk .multi-gate')).not.toBeNull()
    expect(onView()).toEqual([])
    expect(units.mounted).toHaveLength(1)
  })

  it('leaves a resize on the same side of 1024px and a change of segment alone', async () => {
    serve()
    const view = renderLobby('rail')
    await lobbyIsUp()
    const band = one(document, '.ad-slot.mpl-insert-end')
    clock()
    view.cross('rail')
    act(() => { vi.advanceTimersByTime(5000) })
    fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
    expect(one(document, '.ad-slot.mpl-insert-end')).toBe(band)
    expect(units.mounted).toEqual(DESK)
  })
})

// The lobby of a phone is a third tree (the segments of the mobile rework): with `mobile_web_shell`
// on, a window that crosses 640px swaps it with the lobby of the site, and the band at the end of
// the page mounted again at every crossing. The same rule holds, and 640px waits for nothing
// (`useShellPageUnits`; the rule itself is in tests/shell-page-units.test.tsx).
describe('the units of the lobby when the window crosses 640px', () => {
  const PHONE = ['mpl-insert mpl-insert-end:728x90']
  const SITE = ['mpl-insert:300x250', 'mpl-insert mpl-insert-end:728x90']
  const onView = () => [...document.querySelectorAll('.ad-slot')].map((node) => node.className.replace('ad-slot ', ''))
  const clock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const stay = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  afterEach(() => { vi.useRealTimers() })

  it('requests the units of the site lobby once in the run of the QA card', async () => {
    serve({ rooms: [seat('QABR20')] })
    const view = renderLobby('site')
    await waitFor(() => expect(document.querySelector('.mpl-board')).not.toBeNull())
    expect(units.mounted).toEqual(SITE)
    clock()
    view.cross('phone')
    // The lobby of a phone, with its segments, and no unit.
    expect(document.querySelector('.app-seg-sticky > .app-seg')).not.toBeNull()
    expect(document.querySelector('.mpl-board')).toBeNull()
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('site')
    expect(document.querySelector('.mpl-frame .mpl-rooms')).not.toBeNull()
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('phone')
    stay(150)
    view.cross('site')
    stay(1500)
    expect(onView()).toEqual([])
    expect(units.mounted).toEqual(SITE)
  })

  it('keeps the band to the lobby of a phone when that is the one that mounted, with no moment of grace', async () => {
    serve()
    const view = renderLobby('phone')
    await lobbyIsUp()
    expect(units.mounted).toEqual(PHONE)
    clock()
    // A phone turned on its side and back at once: the band is not requested again.
    view.cross('site')
    expect(onView()).toEqual([])
    view.cross('phone')
    expect(document.querySelector('.app-seg-sticky > .app-seg')).not.toBeNull()
    expect(onView()).toEqual([])
    stay(5000)
    expect(units.mounted).toEqual(PHONE)
  })

  it('leaves the lobby of a phone alone while the window stays a phone', async () => {
    serve()
    const view = renderLobby('phone')
    await lobbyIsUp()
    const band = one(document, '.ad-slot.mpl-insert-end')
    clock()
    view.cross('phone')
    stay(5000)
    expect(one(document, '.ad-slot.mpl-insert-end')).toBe(band)
    expect(units.mounted).toEqual(PHONE)
  })
})

describe('the Multi tab off the rail', () => {
  it('the phone keeps its segments in the sticky bar and the chat in the app header; the site keeps its page', async () => {
    serve()
    renderLobby('phone')
    await lobbyIsUp()
    expect(document.querySelector('.app-desk-head, .app-desk-cols, .multi-desk, .multi-desk-card, .multi-desk-chat')).toBeNull()
    expect(document.querySelector('.app-seg-sticky > .app-seg')).not.toBeNull()
    expect(document.querySelector('.app-header .multi-header-chat')).not.toBeNull()
    expect(units.mounted).toEqual(['mpl-insert mpl-insert-end:728x90'])
    cleanup()
    units.mounted = []

    serve()
    renderLobby('site')
    await waitFor(() => expect(document.querySelector('.mpl-board')).not.toBeNull())
    expect(document.querySelector('[class*="multi-desk"], .app-desk-head, .multi-page')).toBeNull()
    expect(document.querySelector('.multiplayer-chat')).not.toBeNull()
  })
})

// The resolver of the tests reads no `@supports`: every browser of the shell supports what those
// blocks ask, so their rules are read as plain rules.
function unwrapSupports(css: string): string {
  let out = css
  for (let at = out.indexOf('@supports'); at !== -1; at = out.indexOf('@supports')) {
    const open = out.indexOf('{', at)
    let depth = 1
    let close = open + 1
    for (; close < out.length && depth > 0; close++) {
      if (out[close] === '{') depth++
      else if (out[close] === '}') depth--
    }
    out = out.slice(0, at) + out.slice(open + 1, close - 1) + out.slice(close)
  }
  return out
}

describe('the stylesheet of the Multi tab beside the rail', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
  const FILE = 'src/screens/MultiplayerLobbyDesk.css'

  it('styles only the page beside the rail, and the sheets it opens there', () => {
    for (const rule of parseRules(read(FILE))) {
      if (rule.keyframes) continue
      for (const selector of selectorsOf(rule.selector)) {
        const scoped = selector.startsWith('.app.app-shell-rail ')
          || selector.startsWith(":root[data-theme='dark'] .app.app-shell-rail ")
          // Portaled out of `.app`: the sheet of a new room and the chat drawer.
          || selector.startsWith('html.app-shell-rail .mpl-comps.is-desk-grid')
          || selector.startsWith('html.app-shell-rail:has(.app-rail.has-anchor-zone) .overlay-sheet--drawer > .multi-chat-sheet')
        expect(scoped, selector).toBe(true)
      }
    }
  })

  it('uses no blur, no fixed or sticky box, and only attribute selectors the session replay keeps', () => {
    const css = read(FILE)
    expect(css).not.toMatch(/backdrop-filter|filter:\s*blur|position:\s*(fixed|sticky)/)
    for (const [, attribute] of css.matchAll(/\[([a-z-]+)[~|^$*]?=/g)) expect(REPLAY_KEPT_ATTRIBUTES.has(attribute), attribute).toBe(true)
  })

  it('lays out the two columns, the cards and the grid of competitions, and ends the chat drawer above the anchor strip', async () => {
    serve()
    renderLobby('rail')
    await lobbyIsUp()
    document.documentElement.className = 'app-shell app-shell-rail'
    // The rail of a free player marks the strip of the anchor ad.
    const railMark = document.body.appendChild(Object.assign(document.createElement('nav'), { className: 'app-rail has-anchor-zone' }))
    fireEvent.click(screen.getByRole('button', { name: 'Criar sala' }))
    const grid = within(await screen.findByRole('dialog', { name: 'Criar sala' })).getByRole('group', { name: /Competição/ })
    // The sheet of the rail comes first on purpose: its rules win by their selectors, whatever the
    // order of the bundle (Multiplayer.tsx imports it before the sheets of the lobby).
    const sheets = [
      FILE, 'src/index.css', 'src/components/OverlaySheet.css', 'src/components/appShell/AppShell.css', 'src/components/appShell/AppKit.css',
      'src/screens/MultiplayerLobbyPhone.css', 'src/screens/MultiplayerLobby.css', 'src/screens/MultiplayerShell.css',
      'src/components/appShell/AppDesk.css',
    ].map(read).map(unwrapSupports)
    for (const px of [1024, 1280, 1440]) {
      const css = createCssResolver(sheets, { width: px })
      expect(css.winners(one(document, '.multi-desk-cols')).get('grid-template-columns')?.value, `columns at ${px}`).toBe('minmax(0, 1fr) 300px')
      expect(css.winners(one(document, '.multi-desk-aside')).get('display')?.value, `aside at ${px}`).toBe('grid')
      expect(css.winners(one(document, '.multi-desk-insert')).get('position')?.value ?? 'static', `300×250 at ${px}`).not.toMatch(/fixed|sticky/)
      expect(css.winners(grid).get('grid-template-columns')?.value, `competitions at ${px}`).toBe('repeat(3, minmax(0, 1fr))')
      expect(css.winners(one(document, '.multi-desk-chat')).get('position')?.value, `chat at ${px}`).toBe('relative')
      // Create and join keep the width of their names, over the pair of the phone.
      expect(css.winners(one(document, '.multi-desk .multi-actions')).get('display')?.value, `pair at ${px}`).toBe('flex')
      expect(css.winners(one(document, '.multi-desk .multi-actions > .app-btn')).get('width')?.value, `pair button at ${px}`).toBe('auto')
      expect(css.winners(one(document, '.multi-desk-seg')).get('margin')?.value, `segments at ${px}`).toBe('0')
    }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Criar sala' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Chat com amigos' }))
    const drawer = await screen.findByRole('dialog', { name: 'Chat com amigos' })
    const css = createCssResolver(sheets, { width: 1440 })
    expect(css.winners(drawer).get('height')?.value).toBe('calc(100% - var(--shell-anchor-zone))')
    // A member has no anchor: the drawer keeps the height of the window.
    railMark.className = 'app-rail'
    expect(createCssResolver(sheets, { width: 1440 }).winners(drawer).get('height')?.value).toBe('100%')
    railMark.remove()
  })

  it('leaves the phone with the chips of two columns', async () => {
    serve()
    renderLobby('phone')
    await lobbyIsUp()
    document.documentElement.className = 'app-shell'
    fireEvent.click(screen.getByRole('button', { name: 'Criar sala' }))
    const grid = within(await screen.findByRole('dialog', { name: 'Criar sala' })).getByRole('group', { name: /Competição/ })
    const sheets = ['src/index.css', 'src/screens/MultiplayerLobby.css', 'src/screens/MultiplayerShell.css', FILE].map(read).map(unwrapSupports)
    expect(createCssResolver(sheets, { width: 390 }).winners(grid).get('grid-template-columns')?.value).toBe('repeat(2, minmax(0, 1fr))')
  })
})
