// @vitest-environment jsdom
//
// The Multi tab in the app shell of a phone (mobile rework, phase 4): Salas · Arena · Liga FdS as
// segments, create and join at the top, "Suas salas" before the open rooms from the first room on
// (a player with none sees the Arena as a row and the open rooms right under the pair), the leagues,
// the ranking and the medals as rows at the end, the chat in the app header, and the loading, empty
// and error states of the lists. With the flags off the lobby is the page it was; beside the desktop
// rail it is the lobby of the phone in two columns (tests/desktop-shell-multi.test.tsx).
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FORMATIONS } from '../src/engine/formations'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { noteServerEngine, resetEngineSkew } from '../src/engineSkew'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { AppHeader } from '../src/components/appShell/AppHeader'
import type { MultiplayerLobbySection } from '../src/components/MultiplayerLobbyFrame'
import { setLang, type Lang } from '../src/i18n'
import type { MultiplayerRoomSummary } from '../src/multiplayer'
import { fetchMyMultiplayerRooms, type MultiplayerOwnRoom } from '../src/multiplayerClient'
import { Multiplayer } from '../src/screens/Multiplayer'
import { contrastRatio, createCssResolver } from './css-computed'
import { SEASON_7_EVE, openSeason7, setCreateLockClock } from './season7'

const lobby = vi.hoisted(() => ({
  request: vi.fn(),
  myRooms: [] as unknown[],
  sessions: [] as { roomCode: string; playerId: string; playerToken: string }[],
  sheetOpen: vi.fn(),
  clearSessions: vi.fn(),
  reloadBuild: vi.fn(),
}))

vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/clientBuildReload', () => ({ reloadForCurrentClientBuild: lobby.reloadBuild }))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: lobby.sheetOpen,
}))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: lobby.request,
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: lobby.myRooms })),
  loadMultiplayerSessions: vi.fn(() => [...lobby.sessions]),
  loadMultiplayerSession: vi.fn((code: string) => lobby.sessions.find((saved) => saved.roomCode === code.toUpperCase()) ?? null),
  removeMultiplayerSession: vi.fn(),
  clearMultiplayerSessions: lobby.clearSessions,
}))
vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({ ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })),
  watchDmInvalidations: vi.fn(() => () => {}),
}))

function authValue(email = 'player@test.local'): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: 'user-1', email, isRegistered: true,
    paid: false, renewsAt: null, patron: false, lifetimeMember: false, lifetimePatron: false, provider: null,
    subscriptionActive: false, discordId: null, displayName: 'Host', displayNameChangedAt: null, favoriteClub: null,
    favoriteClubPrompted: true, cloudEnabled: true, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }), setFavoriteClub: async () => ({ ok: false }),
  } as AuthValue
}

const seat = (code: string, overrides: Partial<MultiplayerOwnRoom> = {}): MultiplayerOwnRoom => ({
  code, competition: 'brasileirao', capacity: 20, status: 'lobby', role: 'guest', playerId: `p-${code}`, updatedAt: '2026-11-17T12:00:00.000Z', ...overrides,
})

/** A public room. `readyAgoMs`: its countdown was armed that long ago; without it the room has no countdown. */
const summary = (code: string, status: 'lobby' | 'live', humans: number, { readyAgoMs, visibility }: { readyAgoMs?: number; visibility?: 'private' } = {}): MultiplayerRoomSummary => ({
  room: {
    id: `room-${code}`, code, competition: 'worldcup', capacity: 8, status, updated_at: new Date().toISOString(),
    settings: { lobbyReadyAt: readyAgoMs == null ? null : new Date(Date.now() - readyAgoMs).toISOString() },
    ...(visibility ? { visibility } : {}),
  },
  humanCount: humans, onlineHumans: humans, confirmedHumans: 0, cpuCount: 0, memberRoom: false, hostName: 'Rival', hostIsMember: false, hostIsAdmin: false,
})

interface Listing { rooms: MultiplayerRoomSummary[]; activeRooms: MultiplayerRoomSummary[] }

type ListAnswer = 'rooms' | 'none' | 'error' | 'hold'

const RANKING = ['Bia 38', 'Mohamed Salada', 'Nação 1970'].map((display_name, index) => ({
  rank: index + 1, user_id: `weekend-${index}`, display_name, is_member: false, is_patron: false, total_points: 840 - index * 120, titles: 1, rooms_played: 5,
}))

// The Weekend League: an edition whose queue takes players, or the last one, already over.
function weekendEvent(open: boolean) {
  const day = 86_400_000
  const startsAt = new Date(Date.now() - (open ? day : 4 * day)).toISOString()
  return {
    id: 'weekend-test', starts_at: startsAt, ends_at: new Date(Date.now() + (open ? day : -day)).toISOString(),
    patron_cutoff_at: startsAt, points_multiplier: 1.5, multiplier_starts_at: startsAt, settled_at: null,
  }
}

interface Served {
  list?: ListAnswer
  /** The public board the server answers with, in place of one room to join and one live. */
  listed?: Listing
  rooms?: MultiplayerOwnRoom[]
  /** The Weekend League of the server: none unless the test says so. */
  weekend?: 'open' | 'idle'
  /** What the server answers to the other actions (join_room, enter_daily): a refusal, by its code. */
  refuse?: Record<string, string>
}

function serve({ list = 'rooms', listed, rooms = [], weekend, refuse = {} }: Served = {}) {
  lobby.myRooms = rooms
  lobby.sessions = rooms.map((room) => ({ roomCode: room.code, playerId: room.playerId, playerToken: `token-${room.code}` }))
  lobby.request.mockReset().mockImplementation(async (action: string) => {
    if (refuse[action]) return { ok: false, error: refuse[action] }
    if (action === 'weekend_status' && weekend) return { ok: true, event: weekendEvent(weekend === 'open'), ranking: RANKING }
    if (action === 'list_public') {
      if (list === 'hold') return new Promise(() => {})
      if (list === 'error') return { ok: false, error: 'offline' }
      if (list === 'none') return { ok: true, rooms: [], activeRooms: [] }
      return { ok: true, ...(listed ?? { rooms: [summary('OPEN01', 'lobby', 3)], activeRooms: [summary('LIVE01', 'live', 6)] }) }
    }
    if (action === 'weekend_status') return { ok: true, event: null, ranking: [] }
    return { ok: false, error: 'test-stop' }
  })
}

const handlers = () => ({ onRanking: vi.fn(), onLeagues: vi.fn(), onMedals: vi.fn(), onLobbyTabChange: vi.fn() })

/** The lobby as App draws it: in the phone shell (with its header), beside the desktop rail, or on the site. */
function renderLobby(mode: 'phone' | 'rail' | 'site', props: ReturnType<typeof handlers> & { lobbyTab?: MultiplayerLobbySection } = handlers(), auth = authValue()) {
  const shell = mode !== 'site'
  return render(
    <AppShellProvider value={shell} rail={mode === 'rail'}>
      {mode === 'phone' && <AppHeader title="Multi" titleAlways back={null} />}
      <div className={shell ? 'app app-shell-on' : 'app'}>
        <AuthCtx.Provider value={auth}>
          <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} {...props} />
        </AuthCtx.Provider>
      </div>
    </AppShellProvider>,
  )
}

const one = (root: ParentNode, selector: string) => {
  const node = root.querySelector<HTMLElement>(selector)
  if (!node) throw new Error(`missing ${selector}`)
  return node
}

const css = (path: string) => readFileSync(resolve(__dirname, '../src', path), 'utf8')
// The sheets the phone lobby draws with. The sheet of the phone lobby comes first on purpose: a rule of
// it that must beat another sheet wins by its selector, whatever the order of the bundle.
const STYLESHEETS = [
  'index.css',
  'screens/MultiplayerLobbyPhone.css',
  'components/MultiplayerLobbyFrame.css',
  'components/WeekendLeague.css',
  'screens/MultiplayerLobby.css',
  'screens/MultiplayerShell.css',
].map(css)
const PHONE_WIDTHS = [320, 360, 390, 430, 640]

/** Whether the element is drawn at a width: no `hidden` and no `display: none` on it or above it. */
function shown(width: number, element: Element): boolean {
  const resolver = createCssResolver(STYLESHEETS, { width })
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.hasAttribute('hidden')) return false
    if (resolver.winners(node).get('display')?.value === 'none') return false
  }
  return true
}

/** Whether `b` comes after `a` on the page. */
const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0

// What the code box of the lobby prints, per language.
const JOIN_COPY = {
  pt: { open: 'Tenho um código', sheet: 'Entrar com código', field: 'Código da sala', submit: 'Entrar na sala', close: 'Fechar', dismiss: 'Fechar aviso' },
  en: { open: 'I have a code', sheet: 'Join with a code', field: 'Room code', submit: 'Join room', close: 'Close', dismiss: 'Dismiss notice' },
  es: { open: 'Tengo un código', sheet: 'Entrar con código', field: 'Código de sala', submit: 'Entrar en sala', close: 'Cerrar', dismiss: 'Cerrar aviso' },
} as const
// The refusal of a room whose competition this version of the app does not have ('app-update-required').
const UPDATE_REQUIRED = {
  pt: 'Esta sala é de uma competição que esta versão do app ainda não tem. Atualize o app na loja para entrar.',
  en: 'This room plays a competition this version of the app does not have yet. Update the app in the store to join.',
  es: 'Esta sala es de una competición que esta versión de la app todavía no tiene. Actualiza la app en la tienda para entrar.',
} as const

const joinRequests = () => lobby.request.mock.calls.filter(([action]) => action === 'join_room')

/** Opens the code sheet of the shell lobby and asks for a room by its code. `asked`: the request reaches the server. */
async function joinFromSheet(lang: Lang = 'pt', { code = 'APPNEW', asked = true } = {}) {
  const copy = JOIN_COPY[lang]
  fireEvent.click(await screen.findByRole('button', { name: copy.open }))
  const sheet = screen.getByRole('dialog', { name: copy.sheet })
  fireEvent.change(within(sheet).getByLabelText(copy.field), { target: { value: code } })
  fireEvent.click(within(sheet).getByRole('button', { name: copy.submit }))
  if (asked) await waitFor(() => expect(joinRequests()).toHaveLength(1))
  return sheet
}

const sectionTitles = (root: ParentNode) => Array.from(root.querySelectorAll('.multi-panel:not([hidden]) .app-section-head h2'), (h) => h.textContent)

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  lobby.sheetOpen.mockReset()
  lobby.clearSessions.mockReset()
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
beforeEach(openSeason7)
beforeEach(() => setCreateLockClock(SEASON_7_EVE))
afterEach(() => {
  cleanup()
  setCreateLockClock(null)
  vi.restoreAllMocks()
})

describe('the Multi tab in the phone shell', () => {
  it('draws Salas · Arena · Liga FdS as sticky segments, with the pair, Suas salas, Para entrar, Ao vivo and Temporada in that order', async () => {
    serve({ rooms: [seat('QABR20')] })
    const view = renderLobby('phone')
    await screen.findByRole('button', { name: 'Voltar para a sala QABR20' })
    const page = one(view.container, '.multi-page')
    expect(page.classList.contains('app-page')).toBe(true)
    const segments = within(one(page, '.app-seg-sticky')).getAllByRole('tab')
    expect(segments.map((tab) => tab.textContent)).toEqual(['Salas', 'Arena', 'Liga FdS'])
    expect(segments[0].getAttribute('aria-selected')).toBe('true')
    // The old frame, its tabs and the lobby heading are gone: the large title of App is the h1.
    expect(view.container.querySelector('.mpl-tabs, .mpl-head, .mpl-bar, h1')).toBeNull()
    // The frame of the site is gone too: its class stays only where a block of the site needs its colours.
    expect(Array.from(view.container.querySelectorAll('.mpl-frame'), (node) => node.className)).toEqual(['mpl-shell-actions app-btn-pair multi-actions mpl-frame'])
    const pair = one(page, '.app-btn-pair')
    expect(within(pair).getAllByRole('button').map((button) => button.textContent)).toEqual(['Criar sala', 'Tenho um código'])
    await waitFor(() => expect(sectionTitles(page)).toEqual(['Suas salas', 'Para entrar', 'Ao vivo', 'Temporada']))
    // The pair comes before the lists.
    expect(follows(pair, one(page, '#multi-mine-title'))).toBe(true)
    // The Arena is a segment for a player with a room: its row is for the one with none.
    expect(page.querySelector('.multi-arena-way')).toBeNull()
  })

  it('shows the formation on the face of Salas, and a room joined by code takes the one picked there', async () => {
    serve()
    renderLobby('phone')
    const group = await screen.findByRole('group', { name: 'Seu esquema nas salas' })
    const chips = within(group).getAllByRole('button')
    expect(chips.length).toBeGreaterThan(1)
    const pick = chips.find((chip) => chip.getAttribute('aria-pressed') !== 'true')!
    fireEvent.click(pick)
    expect(pick.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Tenho um código' }))
    const join = screen.getByRole('dialog', { name: 'Entrar com código' })
    fireEvent.change(within(join).getByLabelText('Código da sala'), { target: { value: 'abc123' } })
    fireEvent.click(within(join).getByRole('button', { name: 'Entrar na sala' }))
    await waitFor(() => expect(lobby.request.mock.calls.some(([action]) => action === 'join_room')).toBe(true))
    const body = lobby.request.mock.calls.find(([action]) => action === 'join_room')![1] as { formationId?: string }
    expect(body.formationId).toBe(FORMATIONS.find((formation) => formation.name === pick.textContent)!.id)
  })

  it('opens the create and the code sheets from the pair', async () => {
    serve()
    renderLobby('phone')
    fireEvent.click(await screen.findByRole('button', { name: 'Criar sala' }))
    const create = screen.getByRole('dialog', { name: 'Criar sala' })
    expect(create.querySelector('.mpl-comps .mpl-comp')).not.toBeNull()
    expect(lobby.sheetOpen).toHaveBeenLastCalledWith('create_room', 'multiplayer')
    fireEvent.click(within(create).getByRole('button', { name: 'Fechar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Tenho um código' }))
    const join = screen.getByRole('dialog', { name: 'Entrar com código' })
    fireEvent.change(within(join).getByLabelText('Código da sala'), { target: { value: 'abc123' } })
    fireEvent.click(within(join).getByRole('button', { name: 'Entrar na sala' }))
    await waitFor(() => expect(lobby.request.mock.calls.some(([action]) => action === 'join_room')).toBe(true))
    expect(lobby.request.mock.calls.find(([action]) => action === 'join_room')![1]).toMatchObject({ code: 'ABC123' })
  })

  it('lists the rooms of the player as rows: the row goes back to the room, × asks before giving the seat up', async () => {
    serve({ rooms: [seat('QABR20'), seat('QAWC48', { competition: 'worldcup', capacity: 48, status: 'live' })] })
    const view = renderLobby('phone')
    const back = await screen.findByRole('button', { name: 'Voltar para a sala QAWC48' })
    expect(within(back).getByText('Ao vivo').classList.contains('is-live')).toBe(true)
    expect(within(screen.getByRole('button', { name: 'Voltar para a sala QABR20' })).getByText('Espera').classList.contains('is-wait')).toBe(true)
    // The competition is the name of the row, the code and the seats are under it.
    expect(within(back).getByText('Copa do Mundo · Clássica')).toBeTruthy()
    expect(within(back).getByText('QAWC48 · 48 vagas')).toBeTruthy()
    expect(one(view.container, '.multi-mine .multi-note').textContent).toContain('2 vagas ativas')
    fireEvent.click(back)
    await waitFor(() => expect(lobby.request.mock.calls.find(([action]) => action === 'join_room')?.[1]).toMatchObject({ code: 'QAWC48' }))

    // No confirmation sheet is mounted here: the question falls back to the browser's confirm().
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await waitFor(() => expect((screen.getByRole('button', { name: 'Abandonar a vaga na sala QABR20' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Abandonar a vaga na sala QABR20' }))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(lobby.request.mock.calls.some(([action]) => action === 'leave_room')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Abandonar a vaga na sala QABR20' }))
    await waitFor(() => expect(lobby.request.mock.calls.find(([action]) => action === 'leave_room')?.[1]).toMatchObject({ code: 'QABR20', abandon: true }))
  })

  it('asks before "Limpar salvas" forgets the seats saved on the device', async () => {
    serve({ rooms: [seat('QABR20'), seat('QAWC48', { competition: 'worldcup', capacity: 48, status: 'live' })] })
    const view = renderLobby('phone')
    await screen.findByRole('button', { name: 'Voltar para a sala QAWC48' })
    const clear = within(one(view.container, '.multi-mine')).getByRole('button', { name: 'Limpar salvas' })
    // No confirmation sheet is mounted here: the question falls back to the browser's confirm().
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    fireEvent.click(clear)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][0]).toContain('Limpar as salas salvas neste aparelho?')
    expect(lobby.clearSessions).not.toHaveBeenCalled()
    fireEvent.click(clear)
    expect(lobby.clearSessions).toHaveBeenCalledTimes(1)
    // The seats belong to the account: the rows stay, and the link leaves with the saved sessions.
    await waitFor(() => expect(within(one(view.container, '.multi-mine')).queryByRole('button', { name: 'Limpar salvas' })).toBeNull())
    expect(screen.getByRole('button', { name: 'Voltar para a sala QAWC48' })).toBeTruthy()
  })

  describe('the public board', () => {
    const boards = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLElement>('.multi-board'))
    const codes = (board: HTMLElement) => Array.from(board.querySelectorAll('.multi-board-row'), (row) => /[A-Z]+\d\d/.exec(row.textContent ?? '')?.[0])
    const listCalls = () => lobby.request.mock.calls.filter(([action]) => action === 'list_public').length

    it('is two lists, each with its heading and its card: the rooms to join with "Entrar" first, the live ones with "Assistir" under them', async () => {
      serve()
      const view = renderLobby('phone')
      await waitFor(() => expect(boards(view.container)).toHaveLength(2))
      const [join, live] = boards(view.container)
      // Each list is a card of its own section, named by the heading of that section.
      const sections = [join, live].map((board) => board.closest('.app-section')!)
      expect(sections[0]).not.toBe(sections[1])
      expect(follows(sections[0], sections[1])).toBe(true)
      expect(screen.getByRole('list', { name: 'Para entrar' })).toBe(join)
      expect(screen.getByRole('list', { name: 'Ao vivo' })).toBe(live)
      expect(join.classList.contains('app-group')).toBe(true)
      expect(live.classList.contains('app-group')).toBe(true)
      // A room is in one list only.
      expect(codes(join)).toEqual(['OPEN01'])
      expect(codes(live)).toEqual(['LIVE01'])
      expect(within(join).getAllByRole('button').map((button) => button.textContent)).toEqual(['Entrar'])
      expect(within(live).getAllByRole('button').map((button) => button.textContent)).toEqual(['Assistir'])
      expect(join.textContent).toContain('3/8')
      // The live rows are the short ones, and their section says they are live: no pill per row.
      expect(one(live, '.multi-board-row').classList.contains('is-compact')).toBe(true)
      expect(one(join, '.multi-board-row').classList.contains('is-compact')).toBe(false)
      expect(live.querySelector('.app-pill')).toBeNull()
      expect(one(sections[1], '.app-section-note').textContent).toBe('1 sala em jogo')
      fireEvent.click(within(join).getByRole('button', { name: 'Entrar' }))
      await waitFor(() => expect(lobby.request.mock.calls.find(([action]) => action === 'join_room')?.[1]).toMatchObject({ code: 'OPEN01' }))
    })

    it('watches a live room from its list', async () => {
      serve()
      const view = renderLobby('phone')
      await waitFor(() => expect(boards(view.container)).toHaveLength(2))
      fireEvent.click(within(boards(view.container)[1]).getByRole('button', { name: 'Assistir' }))
      await waitFor(() => expect(lobby.request.mock.calls.find(([action]) => action === 'get_room')?.[1]).toMatchObject({ code: 'LIVE01' }))
      expect(lobby.request.mock.calls.some(([action]) => action === 'join_room')).toBe(false)
    })

    it('orders the rooms to join by the one that starts first, then by the one with more players', async () => {
      serve({ listed: {
        rooms: [
          summary('WAIT01', 'lobby', 1),
          summary('LATE02', 'lobby', 7, { readyAgoMs: 10_000 }),
          summary('SOON03', 'lobby', 2, { readyAgoMs: 200_000 }),
          summary('SYNC04', 'lobby', 5),
        ],
        activeRooms: [summary('LIVE05', 'live', 2), summary('LIVE06', 'live', 6)],
      } })
      const view = renderLobby('phone')
      await waitFor(() => expect(boards(view.container)).toHaveLength(2))
      const [join, live] = boards(view.container)
      expect(codes(join)).toEqual(['SOON03', 'LATE02', 'SYNC04', 'WAIT01'])
      expect(join.querySelector('.multi-board-row')!.textContent).toMatch(/Começa em 1:\d\d/)
      expect(codes(live)).toEqual(['LIVE06', 'LIVE05'])
      expect(one(live.closest('.app-section')!, '.app-section-note').textContent).toBe('2 salas em jogo')
    })

    it('shows the first rooms of each list, and each list opens in full by its own "ver as N salas"', async () => {
      serve({ listed: {
        rooms: [1, 2, 3, 4, 5, 6, 7].map((n) => summary(`OPEN0${n}`, 'lobby', 8 - n)),
        activeRooms: [1, 2, 3, 4].map((n) => summary(`LIVE0${n}`, 'live', 8 - n)),
      } })
      const view = renderLobby('phone')
      await waitFor(() => expect(boards(view.container)).toHaveLength(2))
      const rows = () => boards(view.container).map((board) => codes(board).length)
      expect(rows()).toEqual([5, 3])
      // The live list opens: the list of the rooms to join stays as it was.
      fireEvent.click(screen.getByRole('button', { name: 'ver as 4 salas ao vivo →' }))
      expect(rows()).toEqual([5, 4])
      expect(screen.queryByRole('button', { name: /salas ao vivo →/ })).toBeNull()
      const more = screen.getByRole('button', { name: 'ver as 7 salas para entrar →' })
      expect(more.previousElementSibling).toBe(boards(view.container)[0])
      fireEvent.click(more)
      expect(rows()).toEqual([7, 4])
      expect(view.container.querySelector('.multi-board-more')).toBeNull()
    })

    it('does not draw the live section when no room is playing', async () => {
      serve({ listed: { rooms: [summary('OPEN01', 'lobby', 3)], activeRooms: [] } })
      const view = renderLobby('phone')
      await waitFor(() => expect(boards(view.container)).toHaveLength(1))
      const page = one(view.container, '.multi-page')
      expect(sectionTitles(page)).toEqual(['Para entrar', 'Temporada'])
      expect(page.querySelector('.multi-live, #multi-live-title')).toBeNull()
      expect(page.textContent).not.toMatch(/em jogo|Nenhuma sala em andamento/)
    })

    it('"Atualizar" asks once and both lists take the answer', async () => {
      const listings: Listing[] = [
        { rooms: [summary('OPEN01', 'lobby', 3)], activeRooms: [summary('LIVE01', 'live', 6)] },
        { rooms: [summary('OPEN02', 'lobby', 2)], activeRooms: [summary('LIVE02', 'live', 4), summary('LIVE03', 'live', 3)] },
      ]
      serve()
      let asked = 0
      lobby.request.mockImplementation(async (action: string) => {
        if (action === 'list_public') return { ok: true, ...listings[Math.min(asked++, 1)] }
        return action === 'weekend_status' ? { ok: true, event: null, ranking: [] } : { ok: false, error: 'test-stop' }
      })
      const view = renderLobby('phone')
      await waitFor(() => expect(boards(view.container).map(codes)).toEqual([['OPEN01'], ['LIVE01']]))
      // One "Atualizar" on the page, in the heading of the first list.
      const refresh = screen.getByRole('button', { name: 'Atualizar' })
      expect(refresh.closest('.app-section-head')!.querySelector('h2')!.textContent).toBe('Para entrar')
      const before = listCalls()
      fireEvent.click(refresh)
      await waitFor(() => expect(boards(view.container).map(codes)).toEqual([['OPEN02'], ['LIVE02', 'LIVE03']]))
      expect(listCalls()).toBe(before + 1)
    })

    it('marks a private room as a row only this account sees: it is on the board of the one account that lists them', async () => {
      const listed = { rooms: [summary('PRIV01', 'lobby', 1, { visibility: 'private' }), summary('OPEN02', 'lobby', 3)], activeRooms: [] }
      serve({ listed })
      const view = renderLobby('phone', handlers(), authValue('admin@example.invalid'))
      await waitFor(() => expect(boards(view.container)).toHaveLength(1))
      expect(lobby.request).toHaveBeenCalledWith('list_public', { includePrivate: true })
      const rows = Array.from(boards(view.container)[0].querySelectorAll<HTMLElement>('.multi-board-row'))
      expect(rows.map((row) => row.textContent!.includes('Privada (só você vê)'))).toEqual([false, true])
      cleanup()

      // Any other account does not ask for the private rooms, and drops one the answer carries.
      serve({ listed })
      const other = renderLobby('phone')
      await waitFor(() => expect(boards(other.container)).toHaveLength(1))
      expect(lobby.request).toHaveBeenCalledWith('list_public', { includePrivate: false })
      expect(codes(boards(other.container)[0])).toEqual(['OPEN02'])
      expect(other.container.textContent).not.toContain('Privada')
    })
  })

  it('shows grey rows while the lists load', async () => {
    serve({ list: 'hold' })
    const view = renderLobby('phone')
    await waitFor(() => expect(screen.getByRole('status', { name: 'Buscando salas ao vivo…' })).toBeTruthy())
    expect(one(view.container, '.multi-page').querySelectorAll('.app-sk-rows').length).toBeGreaterThanOrEqual(1)
    expect(view.container.querySelector('.multi-board')).toBeNull()
  })

  describe('for a player with no room', () => {
    it('shows the ways into a room of someone else first: the pair, the Arena as a row and the open rooms, with no "Suas salas"', async () => {
      serve()
      const props = handlers()
      const view = renderLobby('phone', props)
      const board = await waitFor(() => one(view.container, '.multi-board'))
      const page = one(view.container, '.multi-page')
      expect(sectionTitles(page)).toEqual(['Para entrar', 'Ao vivo', 'Temporada'])
      // Nothing stands in for the rooms the player does not have: no heading, no count, no score, no empty block.
      expect(page.querySelector('.multi-mine, #multi-mine-title, .app-empty, .app-empty-glyph, .app-sk-rows')).toBeNull()
      expect(page.textContent).not.toMatch(/Nenhuma sala ainda|Criar a primeira sala|0 × 0|\b0 salas?\b/)
      // The pair, then the Arena, then the open rooms with "Entrar".
      const pair = one(page, '.app-btn-pair')
      expect(within(pair).getAllByRole('button').map((button) => button.textContent)).toEqual(['Criar sala', 'Tenho um código'])
      const arena = within(one(page, '.multi-arena-way')).getByRole('button', { name: /^Arena/ })
      expect(follows(pair, arena)).toBe(true)
      expect(follows(arena, one(page, '#multi-board-title'))).toBe(true)
      expect(arena.textContent).toMatch(/(Aberta agora|Abre às \d+h) · a partida rápida do dia/)
      expect(within(board).getAllByRole('button', { name: 'Entrar' })).toHaveLength(1)
      // The row opens the segment of the Arena.
      fireEvent.click(arena)
      expect(props.onLobbyTabChange).toHaveBeenLastCalledWith('arena')
      await waitFor(() => expect(one(view.container, '#multi-lobby-panel-arena').hidden).toBe(false))
      expect(screen.getByRole('tab', { name: 'Arena' }).getAttribute('aria-selected')).toBe('true')
    })

    it('says an empty listing in one line, whose link opens the create sheet', async () => {
      serve({ list: 'none' })
      const view = renderLobby('phone')
      const line = await waitFor(() => one(view.container, '.multi-page .multi-board-none'))
      expect(line.tagName).toBe('P')
      expect(line.textContent).toBe('Nenhuma sala esperando agora. Criar uma sala')
      const page = one(view.container, '.multi-page')
      expect(page.querySelector('.app-empty, .app-empty-glyph, .multi-board, .multi-mine, .multi-live')).toBeNull()
      expect(sectionTitles(page)).toEqual(['Para entrar', 'Temporada'])
      expect(page.querySelector('.multi-arena-way')).not.toBeNull()
      // The link is not the button of the pair: each has its own name.
      fireEvent.click(within(line).getByRole('button', { name: 'Criar uma sala' }))
      expect(screen.getByRole('dialog', { name: 'Criar sala' })).toBeTruthy()
      expect(lobby.sheetOpen).toHaveBeenLastCalledWith('create_room', 'multiplayer')
    })

    it('keeps the live rooms in their own section, under the line, when no room takes players', async () => {
      serve({ listed: { rooms: [], activeRooms: [summary('LIVE01', 'live', 6)] } })
      const view = renderLobby('phone')
      const board = await waitFor(() => one(view.container, '.multi-board'))
      const page = one(view.container, '.multi-page')
      expect(sectionTitles(page)).toEqual(['Para entrar', 'Ao vivo', 'Temporada'])
      // The section of the rooms to join is its heading and the line: the only list is the live one.
      const line = one(page, '.multi-board-none')
      expect(line.textContent).toBe('Nenhuma sala esperando agora. Criar uma sala')
      expect(line.closest('.app-section')!.querySelector('.multi-board')).toBeNull()
      expect(page.querySelectorAll('.multi-board')).toHaveLength(1)
      expect(board.closest('.app-section')!.classList.contains('multi-live')).toBe(true)
      expect(follows(line, board)).toBe(true)
      expect(within(board).getByRole('button').textContent).toBe('Assistir')
    })

    it('draws no "Suas salas" while the rooms of the account are still asked', async () => {
      serve()
      vi.mocked(fetchMyMultiplayerRooms).mockImplementationOnce(() => new Promise(() => {}))
      const view = renderLobby('phone')
      await waitFor(() => one(view.container, '.multi-board'))
      const page = one(view.container, '.multi-page')
      expect(sectionTitles(page)).toEqual(['Para entrar', 'Ao vivo', 'Temporada'])
      expect(page.querySelector('.multi-mine, .app-sk-rows')).toBeNull()
      expect(page.querySelector('.multi-arena-way')).not.toBeNull()
    })

    it('gives the line and its link their room: the link is a 44px target that adds no height to the line', () => {
      const kit = css('components/appShell/AppKit.css')
      const link = /\.app-section-link \{([^}]*)\}/.exec(kit)![1]
      expect(link).toMatch(/min-height: 44px;/)
      expect(link).toMatch(/margin: -12px 0;/)
      const sheet = css('screens/MultiplayerLobbyPhone.css')
      expect(/\.multi-board-none \{([^}]*)\}/.exec(sheet)![1]).toMatch(/font: 400 15px\/1\.35 /)
      // The line and the rows keep their distance from the error card.
      expect(sheet).toContain('.multi-page .app-error + .app-group,\n.multi-page .app-error + .multi-board-none { margin-top: 12px; }')
    })
  })

  it('gives the empty list of open rooms its way out for a player with a room too: the link of the line opens the create sheet', async () => {
    serve({ list: 'none', rooms: [seat('MINE01')] })
    const view = renderLobby('phone')
    const line = await waitFor(() => one(view.container, '.multi-page .multi-board-none'))
    expect(line.textContent).toBe('Nenhuma sala esperando agora. Criar uma sala')
    // The rooms of the player come first, and the empty listing is still a line, not a block.
    const page = one(view.container, '.multi-page')
    await waitFor(() => expect(sectionTitles(page)).toEqual(['Suas salas', 'Para entrar', 'Temporada']))
    expect(page.querySelector('.app-empty, .app-empty-glyph, .multi-arena-way')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(line).getByRole('button', { name: 'Criar uma sala' }))
    expect(screen.getByRole('dialog', { name: 'Criar sala' })).toBeTruthy()
    expect(lobby.sheetOpen).toHaveBeenLastCalledWith('create_room', 'multiplayer')
  })

  it('shows the error card when the rooms do not load, and "Tentar de novo" asks again', async () => {
    serve({ list: 'error' })
    renderLobby('phone')
    const alert = (await screen.findAllByRole('alert')).find((node) => node.classList.contains('app-error'))!
    expect(alert.textContent).toContain('Não deu para carregar as salas')
    expect(alert.closest('.multi-page')).not.toBeNull()
    const calls = () => lobby.request.mock.calls.filter(([action]) => action === 'list_public').length
    const before = calls()
    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(calls()).toBe(before + 1))
  })

  it('keeps the leagues, the ranking and the medals one row away at the end of Salas', async () => {
    serve()
    const props = handlers()
    renderLobby('phone', props)
    fireEvent.click(await screen.findByRole('button', { name: /Ranking da temporada/ }))
    fireEvent.click(screen.getByRole('button', { name: /Ligas de amigos/ }))
    fireEvent.click(screen.getByRole('button', { name: /Minhas medalhas/ }))
    expect(props.onRanking).toHaveBeenCalledTimes(1)
    expect(props.onLeagues).toHaveBeenCalledTimes(1)
    expect(props.onMedals).toHaveBeenCalledTimes(1)
  })

  it('names the leagues row "Friends\' leagues" in English', async () => {
    setLang('en')
    serve()
    renderLobby('phone')
    expect(await screen.findByRole('button', { name: /^Friends' leagues/ })).toBeTruthy()
  })

  it('switches to the Arena and to the Liga FdS, and tells App the segment', async () => {
    serve()
    const props = handlers()
    const view = renderLobby('phone', props)
    fireEvent.click(await screen.findByRole('tab', { name: 'Arena' }))
    expect(props.onLobbyTabChange).toHaveBeenLastCalledWith('arena')
    const arena = await waitFor(() => one(view.container, '#multi-lobby-panel-arena'))
    expect(arena.hidden).toBe(false)
    expect(one(arena, '.multi-arena .app-section-note').textContent).toMatch(/^⚡ Arena #\d+$/)
    expect(one(arena, '.multi-arena-cta').textContent).toMatch(/→$/)
    expect(within(arena).getByRole('button', { name: 'Ver temporada' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Liga FdS' }))
    expect(props.onLobbyTabChange).toHaveBeenLastCalledWith('weekend')
    const weekend = await waitFor(() => one(view.container, '#multi-lobby-panel-weekend'))
    expect(weekend.querySelector('.weekend-league')).not.toBeNull()
    expect(arena.hidden).toBe(true)
  })

  it('opens on the Liga FdS when App asks for it (the weekend notice and its push)', async () => {
    serve()
    renderLobby('phone', { ...handlers(), lobbyTab: 'weekend' })
    expect((await screen.findByRole('tab', { name: 'Liga FdS' })).getAttribute('aria-selected')).toBe('true')
  })

  it('puts the chat of the lobby in the app header and opens it as a sheet', async () => {
    serve()
    const view = renderLobby('phone')
    const chat = await waitFor(() => one(document.querySelector('.app-header')!, '.multi-header-chat'))
    expect(view.container.querySelector('.chat-fab, .multiplayer-chat')).toBeNull()
    fireEvent.click(chat)
    expect(screen.getByRole('dialog', { name: 'Chat com amigos' }).querySelector('.friends-chat-panel')).not.toBeNull()
  })
  describe('a seat limit met outside Salas', () => {
    // 12h30 in Brasília: the Arena is open.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-23T12:30:00.000-03:00'))
    })
    afterEach(() => vi.useRealTimers())

    it.each([
      ['Salas was open before', false],
      ['the lobby opened on the Arena', true],
    ] as const)('takes the player to Salas and to "Suas salas" when the Arena refuses the entry (%s)', async (_, straightToArena) => {
      serve({ rooms: [seat('QABR20'), seat('QAWC48', { competition: 'worldcup', capacity: 48, status: 'live' })], refuse: { enter_daily: 'join-limit-active' } })
      const props = handlers()
      const view = renderLobby('phone', straightToArena ? { ...props, lobbyTab: 'arena' } : props)
      if (!straightToArena) {
        await screen.findByRole('button', { name: 'Voltar para a sala QABR20' })
        fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
      }
      const scrollIntoView = vi.mocked(window.HTMLElement.prototype.scrollIntoView)
      const enter = await screen.findByRole('button', { name: /Abrir a Arena/ })
      await waitFor(() => expect((enter as HTMLButtonElement).disabled).toBe(false))
      expect(view.container.querySelector('#multi-lobby-panel-rooms:not([hidden])')).toBeNull()
      fireEvent.click(enter)

      expect(await screen.findByText(/Você já tem times ativos em outras salas/)).toBeTruthy()
      await waitFor(() => expect(screen.getByRole('tab', { name: 'Salas' }).getAttribute('aria-selected')).toBe('true'))
      expect(props.onLobbyTabChange).toHaveBeenLastCalledWith('rooms')
      // The seats the message points at are on screen, and the page goes to them.
      const rooms = one(view.container, '#multi-lobby-panel-rooms')
      expect(rooms.hidden).toBe(false)
      expect(within(rooms).getByRole('button', { name: 'Abandonar a vaga na sala QABR20' })).toBeTruthy()
      await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(one(rooms, '.multi-mine')))
      expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'center' })
    })

    it('brings "Suas salas" on screen when the seats were not listed before the refusal', async () => {
      serve({ rooms: [seat('QABR20'), seat('QAWC48', { competition: 'worldcup', capacity: 48, status: 'live' })], refuse: { enter_daily: 'join-limit-active' } })
      // The seats were taken on another device and the first answer about the account fails: Salas
      // opens with no "Suas salas", and the Arena as a row.
      lobby.sessions = []
      vi.mocked(fetchMyMultiplayerRooms).mockImplementationOnce(async () => ({ ok: false, rooms: [] }))
      const view = renderLobby('phone')
      const way = await waitFor(() => one(view.container, '.multi-arena-way'))
      expect(view.container.querySelector('.multi-mine')).toBeNull()
      fireEvent.click(within(way).getByRole('button', { name: /^Arena/ }))
      const enter = await screen.findByRole('button', { name: /Abrir a Arena/ })
      await waitFor(() => expect((enter as HTMLButtonElement).disabled).toBe(false))
      fireEvent.click(enter)

      expect(await screen.findByText(/Você já tem times ativos em outras salas/)).toBeTruthy()
      // The list mounts with the seats the refusal brought, and the page goes to it.
      const rooms = one(view.container, '#multi-lobby-panel-rooms')
      const mine = await waitFor(() => one(rooms, '.multi-mine'))
      await waitFor(() => expect(rooms.hidden).toBe(false))
      expect(within(mine).getByRole('button', { name: 'Abandonar a vaga na sala QABR20' })).toBeTruthy()
      const scrollIntoView = vi.mocked(window.HTMLElement.prototype.scrollIntoView)
      await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(mine))
      // The row of the Arena gives its place to the rooms of the player.
      expect(rooms.querySelector('.multi-arena-way')).toBeNull()
    })
  })

  describe('the Liga FdS as a segment of its own', () => {
    it.each(['open', 'idle'] as const)('shows the whole card of an %s league at every phone width: the kicker, what it is and the top 3', async (weekend) => {
      serve({ weekend })
      const view = renderLobby('phone', { ...handlers(), lobbyTab: 'weekend' })
      const league = await waitFor(() => one(view.container, '#multi-lobby-panel-weekend > .weekend-league'))
      await within(league).findByRole('button', { name: weekend === 'open' ? 'Jogar desafio do fim de semana →' : 'Fila fechada' })
      await waitFor(() => expect(league.querySelector('.weekend-league-top')).not.toBeNull())
      expect(league.classList.contains('is-idle')).toBe(weekend === 'idle')
      expect(league.classList.contains('is-expanded')).toBe(false)
      for (const width of PHONE_WIDTHS) {
        for (const selector of ['#weekend-title', '.weekend-league-card .mpl-kicker', '.weekend-league-about', '.weekend-league-footer', '.weekend-league-top', '.weekend-league-links']) {
          expect(shown(width, one(league, selector)), `${selector} at ${width}`).toBe(true)
        }
        // The line that only repeats the button of a closed queue stays out, as on the site.
        expect(shown(width, one(league, '.weekend-league-queue')), `queue line at ${width}`).toBe(weekend === 'open')
      }
    })
  })

  describe('the offer to watch a room that takes no more players', () => {
    afterEach(() => { delete document.documentElement.dataset.theme })

    it.each(['light', 'dark'] as const)('keeps "Assistir" readable under the pair in the %s theme', async (theme) => {
      serve({ refuse: { join_room: 'room-full' } })
      document.documentElement.dataset.theme = theme
      const view = renderLobby('phone')
      fireEvent.click(await screen.findByRole('button', { name: 'Tenho um código' }))
      const join = screen.getByRole('dialog', { name: 'Entrar com código' })
      fireEvent.change(within(join).getByLabelText('Código da sala'), { target: { value: 'FULL01' } })
      fireEvent.click(within(join).getByRole('button', { name: 'Entrar na sala' }))
      await within(join).findByRole('button', { name: 'Assistir 👁' })
      fireEvent.click(within(join).getByRole('button', { name: 'Fechar' }))

      // With the sheet closed the offer stays on the page, under the pair.
      const offer = await waitFor(() => one(view.container, '.multi-actions .mpl-join-offer'))
      const watch = within(offer).getByRole('button', { name: 'Assistir 👁' })
      const resolver = createCssResolver(STYLESHEETS, { width: 390 })
      // The yellow button says its text colour through a token of the lobby frame.
      expect(resolver.winners(watch).get('color')?.value).toBe('var(--mpl-on-yellow)')
      expect(contrastRatio(resolver.textColor(watch), resolver.background(watch).color)).toBeGreaterThanOrEqual(4.5)
    })
  })

  // The toast of the page sits behind a sheet: a refusal of the join is read in the code sheet itself.
  describe('a join by code that is refused, with the code sheet open', () => {
    afterEach(() => {
      resetEngineSkew()
      document.documentElement.classList.remove('app-shell')
      delete document.documentElement.dataset.theme
    })

    it.each(['pt', 'en', 'es'] as const)('says why inside the sheet, under the code, once and with no toast behind it (%s)', async (lang) => {
      setLang(lang)
      serve({ refuse: { join_room: 'app-update-required' } })
      renderLobby('phone')
      const sheet = await joinFromSheet(lang)
      const text = UPDATE_REQUIRED[lang]
      await screen.findByText(text)

      expect(sheet.textContent).toContain(text)
      const alert = within(sheet).getByRole('alert')
      expect(within(alert).getByText(text)).toBeTruthy()
      // Right under the code, where a phone keyboard leaves it on view: before the note and the way out.
      expect(follows(one(sheet, '.mpl-join-code'), alert)).toBe(true)
      expect(follows(alert, one(sheet, '.mpl-join-note'))).toBe(true)
      expect(follows(alert, within(sheet).getByRole('button', { name: JOIN_COPY[lang].close }))).toBe(true)
      // The sheet stays open, and the sentence is in the document once: no toast under the sheet.
      expect(screen.getByRole('dialog', { name: JOIN_COPY[lang].sheet })).toBe(sheet)
      expect(screen.getAllByText(text)).toHaveLength(1)
      expect(document.querySelector('.multiplayer-msg')).toBeNull()
      expect(screen.getAllByRole('alert')).toHaveLength(1)
    })

    it('takes the message away with its own button, and the sheet stays open', async () => {
      serve({ refuse: { join_room: 'app-update-required' } })
      renderLobby('phone')
      const sheet = await joinFromSheet()
      await screen.findByText(UPDATE_REQUIRED.pt)
      fireEvent.click(within(sheet).getByRole('button', { name: 'Fechar aviso' }))
      expect(screen.queryByText(UPDATE_REQUIRED.pt)).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByRole('dialog', { name: 'Entrar com código' })).toBe(sheet)
      expect((within(sheet).getByLabelText('Código da sala') as HTMLInputElement).value).toBe('APPNEW')
    })

    it('gives the message to the toast of the page when the sheet closes, and takes it back when the sheet opens again', async () => {
      serve({ refuse: { join_room: 'app-update-required' } })
      renderLobby('phone')
      const sheet = await joinFromSheet()
      await screen.findByText(UPDATE_REQUIRED.pt)
      fireEvent.click(within(sheet).getByRole('button', { name: 'Fechar' }))

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Entrar com código' })).toBeNull())
      const toast = await waitFor(() => one(document, '.multiplayer-msg'))
      expect(toast.getAttribute('role')).toBe('alert')
      expect(within(toast).getByText(UPDATE_REQUIRED.pt)).toBeTruthy()
      expect(within(toast).getByRole('button', { name: 'Fechar aviso' })).toBeTruthy()
      expect(screen.getAllByText(UPDATE_REQUIRED.pt)).toHaveLength(1)

      fireEvent.click(screen.getByRole('button', { name: 'Tenho um código' }))
      const again = screen.getByRole('dialog', { name: 'Entrar com código' })
      await waitFor(() => expect(document.querySelector('.multiplayer-msg')).toBeNull())
      expect(within(within(again).getByRole('alert')).getByText(UPDATE_REQUIRED.pt)).toBeTruthy()
      expect(screen.getAllByText(UPDATE_REQUIRED.pt)).toHaveLength(1)
    })

    it('leaves the toast to the create sheet: a message of the page is not moved into it', async () => {
      serve({ refuse: { join_room: 'app-update-required' } })
      renderLobby('phone')
      const sheet = await joinFromSheet()
      await screen.findByText(UPDATE_REQUIRED.pt)
      fireEvent.click(within(sheet).getByRole('button', { name: 'Fechar' }))
      fireEvent.click(screen.getByRole('button', { name: 'Criar sala' }))
      const create = screen.getByRole('dialog', { name: 'Criar sala' })
      expect(within(one(document, '.multiplayer-msg')).getByText(UPDATE_REQUIRED.pt)).toBeTruthy()
      expect(within(create).queryByRole('alert')).toBeNull()
    })

    it('shows there any other refusal of the same request: the seat limit', async () => {
      serve({ rooms: [seat('QABR20')], refuse: { join_room: 'join-limit-active' } })
      renderLobby('phone')
      await screen.findByRole('button', { name: 'Voltar para a sala QABR20' })
      const sheet = await joinFromSheet()
      const alert = await within(sheet).findByRole('alert')
      expect(alert.textContent).toMatch(/^Você já tem times ativos em outras salas\./)
      expect(document.querySelector('.multiplayer-msg')).toBeNull()
      expect(screen.getAllByText(/Você já tem times ativos em outras salas/)).toHaveLength(1)
    })

    it('says a room that takes no more players once: the offer to watch is the message of the sheet', async () => {
      serve({ refuse: { join_room: 'room-full' } })
      renderLobby('phone')
      const sheet = await joinFromSheet('pt', { code: 'FULL01' })
      await within(sheet).findByRole('button', { name: 'Assistir 👁' })
      const full = 'A sala está cheia. Você pode assistir sem ocupar vaga.'
      expect(sheet.querySelectorAll('.mpl-join-offer')).toHaveLength(1)
      expect(within(one(sheet, '.mpl-join-offer')).getByText(full)).toBeTruthy()
      expect(screen.getAllByText(full)).toHaveLength(1)
      expect(document.querySelector('.multiplayer-msg')).toBeNull()
      // It is still announced: the sentence of the offer is the alert.
      expect(within(sheet).getByRole('alert').textContent).toBe(full)
    })

    it('shows there the refusal the screen makes before any request, with the button that updates an outdated game', async () => {
      serve()
      renderLobby('phone')
      await screen.findByText('Para entrar')
      // The server answered from a build this one is too old for: the join stops before the request.
      noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, '2026-08-08.2')
      const sheet = await joinFromSheet('pt', { asked: false })
      const alert = await within(sheet).findByRole('alert')
      expect(joinRequests()).toHaveLength(0)
      expect(document.querySelector('.multiplayer-msg')).toBeNull()
      const update = within(alert).getByRole('button', { name: 'Atualizar versão atual' })
      expect(update.textContent).toBe('ATUALIZAR AGORA')
      expect(lobby.reloadBuild).not.toHaveBeenCalled()
      fireEvent.click(update)
      expect(lobby.reloadBuild).toHaveBeenCalledTimes(1)
      expect(lobby.reloadBuild).toHaveBeenCalledWith('2026-08-08.2')
      // The button updates, it does not dismiss: the message stays in the sheet.
      expect(within(sheet).getByRole('alert')).toBe(alert)
    })

    it.each(['light', 'dark'] as const)('draws the message as a framed box of the sheet that wraps its text and reads well in the %s theme', async (theme) => {
      setLang('es')
      serve({ refuse: { join_room: 'app-update-required' } })
      // App sets the class of the shell on the root, and the sheet is a child of the body.
      document.documentElement.classList.add('app-shell')
      document.documentElement.dataset.theme = theme
      renderLobby('phone')
      const sheet = await joinFromSheet('es')
      const alert = await within(sheet).findByRole('alert')
      const text = within(alert).getByText(UPDATE_REQUIRED.es)
      const dismiss = within(alert).getByRole('button', { name: 'Cerrar aviso' })
      for (const width of [360, 390]) {
        const resolver = createCssResolver(STYLESHEETS, { width })
        const box = resolver.winners(alert)
        // In the flow of the sheet, never a fixed box: the keyboard of a phone cannot cover it.
        expect(box.get('position')).toBeUndefined()
        expect(box.get('border')?.value).toBe('3px solid var(--red)')
        expect(box.get('background')?.value).toBe('var(--paper-card)')
        expect(box.get('color')?.value).toBe('var(--ink)')
        expect(contrastRatio(resolver.textColor(text), resolver.background(alert).color)).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(resolver.textColor(dismiss), resolver.background(alert).color)).toBeGreaterThanOrEqual(7)
        // The longest sentence (es) wraps inside the box, and the box never asks for more than the sheet.
        expect(box.get('min-width')?.value).toBe('0')
        expect(resolver.winners(text).get('min-width')?.value).toBe('0')
        expect(resolver.winners(text).get('overflow-wrap')?.value).toBe('anywhere')
        // The button is a 44px touch target.
        expect(resolver.winners(dismiss).get('min-width')?.value).toBe('44px')
        expect(resolver.winners(dismiss).get('min-height')?.value).toBe('44px')
      }
    })
  })
})

describe('on the site the lobby is the page it was', () => {
  const NEW_DESIGN = '.multi-page, .app-seg, .app-group, .app-btn-pair, .multi-header-chat, .app-section, .app-desk-head, .multi-desk, .multi-arena-way, .multi-board-none'

  it.each(['site'] as const)('on the %s: the frame, its tabs, the heading and the cards, without a node of the new design', async (mode) => {
    serve({ rooms: [seat('QABR20')] })
    const view = renderLobby(mode)
    await waitFor(() => expect(view.container.querySelector('.mpl-saved-row')).not.toBeNull())
    expect(view.container.querySelector(NEW_DESIGN)).toBeNull()
    expect(Array.from(view.container.querySelectorAll('.mpl-tab .mpl-tab-full'), (tab) => tab.textContent)).toEqual(['Salas', 'Minhas ligas', 'Arena', 'Ranking', 'Meu perfil'])
    expect(one(view.container, 'h1.mpl-title').textContent).toBe('Multiplayer')
    expect(view.container.querySelector('.mpl-board, .mpl-promo, .mpl-footnote, .weekend-league')).not.toBeNull()
    expect(view.container.querySelector('.multiplayer-chat')).not.toBeNull()
  })

  it('shows the Weekend League in the rooms tab when App asks for the Liga FdS', async () => {
    serve()
    const view = renderLobby('site', { ...handlers(), lobbyTab: 'weekend' })
    await waitFor(() => expect(view.container.querySelector('.mpl-rooms .weekend-league')).not.toBeNull())
    expect(one(view.container, '#mpl-tab-rooms').getAttribute('aria-selected')).toBe('true')
    expect((one(view.container, '.mpl-rooms').closest('.mpl-section') as HTMLElement).hidden).toBe(false)
  })

  it.each(['pt', 'en', 'es'] as const)('says a refused join by code in the toast of the page, and the code card gets no message of its own (%s)', async (lang) => {
    setLang(lang)
    serve({ refuse: { join_room: 'app-update-required' } })
    const view = renderLobby('site')
    const copy = JOIN_COPY[lang]
    const card = await waitFor(() => one(view.container, '.mpl-card.mpl-join'))
    fireEvent.change(within(card).getByLabelText(copy.field), { target: { value: 'APPNEW' } })
    fireEvent.click(within(card).getByRole('button', { name: copy.submit }))
    const text = await screen.findByText(UPDATE_REQUIRED[lang])
    const toast = one(view.container, '.multiplayer-msg')
    expect(toast.contains(text)).toBe(true)
    expect(toast.getAttribute('role')).toBe('alert')
    expect(toast.getAttribute('aria-live')).toBe('assertive')
    expect(within(toast).getByRole('button', { name: copy.dismiss }).textContent).toBe('×')
    expect(screen.getAllByText(UPDATE_REQUIRED[lang])).toHaveLength(1)
    // The card is the one it was: the title, the form and the note, and no alert inside it.
    expect(card.querySelector('[role="alert"], .mpl-join-msg')).toBeNull()
    expect(Array.from(card.children, (child) => child.className)).toEqual(['mpl-join-title', 'mpl-code mpl-join-code', 'mpl-join-note'])
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(toast).getByRole('button', { name: copy.dismiss }))
    expect(screen.queryByText(UPDATE_REQUIRED[lang])).toBeNull()
  })

  it('keeps the tab where it is on the site when the Arena refuses the entry for the seat limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-23T12:30:00.000-03:00'))
    try {
      serve({ rooms: [seat('QABR20'), seat('QAWC48', { competition: 'worldcup', capacity: 48, status: 'live' })], refuse: { enter_daily: 'join-limit-active' } })
      const props = handlers()
      const view = renderLobby('site', props)
      await waitFor(() => expect(view.container.querySelector('.mpl-saved-row')).not.toBeNull())
      fireEvent.click(one(view.container, '#mpl-tab-arena'))
      const enter = await screen.findByRole('button', { name: /Abrir a Arena/ })
      await waitFor(() => expect((enter as HTMLButtonElement).disabled).toBe(false))
      props.onLobbyTabChange.mockClear()
      fireEvent.click(enter)
      expect(await screen.findByText(/Você já tem times ativos em outras salas/)).toBeTruthy()
      const scrollIntoView = vi.mocked(window.HTMLElement.prototype.scrollIntoView)
      // The seats sit above both tabs of the site: the page goes to them and the Arena stays open.
      await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(one(view.container, '.mpl-saved')))
      expect(one(view.container, '#mpl-tab-arena').getAttribute('aria-selected')).toBe('true')
      expect(props.onLobbyTabChange).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
