// @vitest-environment jsdom
//
// The /multi lobby on a phone (up to 640px). Create a room and join by code come first; the create
// form, the lines under the série, the details of the Weekend League and of the active seats open
// on demand; the chat button sits in the bar, which stays on screen, instead of floating over the
// page. A wider screen keeps everything open. At every width the page lists its blocks in the
// order the screen shows them, so the Tab key follows the screen.
// jsdom has no layout, so the tests read the stylesheets through the cascade at each width, and
// the screen reads the same width from matchMedia.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { resetEngineScheduleForTests } from '../src/engineSchedule'
import { setLang } from '../src/i18n'
import { Multiplayer } from '../src/screens/Multiplayer'
import type { MultiplayerOwnRoom } from '../src/multiplayerClient'
import { createCssResolver, type CssResolver } from './css-computed'
import { SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY, openSeason7, setCreateLockClock } from './season7'

const lobby = vi.hoisted(() => ({ request: vi.fn(), rpc: vi.fn(), myRooms: [] as unknown[], sessions: [] as { roomCode: string; playerId: string; playerToken: string }[] }))

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => ({ rpc: lobby.rpc })) }))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: lobby.request,
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: lobby.myRooms })),
  // The seats saved in this browser (the storage of the tests cannot list its keys).
  loadMultiplayerSessions: vi.fn(() => [...lobby.sessions]),
  loadMultiplayerSession: vi.fn((code: string) => lobby.sessions.find((saved) => saved.roomCode === code.toUpperCase()) ?? null),
}))

const PHONE_WIDTHS = [320, 360, 390, 640]
// One open column up to 900px, two columns above it.
const COLUMN_WIDTHS = [641, 768, 900]
const TWO_COLUMN_WIDTHS = [901, 1440]
const WIDE_WIDTHS = [...COLUMN_WIDTHS, ...TWO_COLUMN_WIDTHS]

// The width of the screen: matchMedia answers the width queries from it, as a browser does.
const viewport = { width: 1440, listeners: new Set<() => void>() }

function widthQueryMatches(query: string): boolean {
  const max = /\(max-width:\s*(\d+)px\)/.exec(query)
  const min = /\(min-width:\s*(\d+)px\)/.exec(query)
  if (!max && !min) return false
  return (!max || viewport.width <= Number(max[1])) && (!min || viewport.width >= Number(min[1]))
}

/** A resize or a rotation: the width changes and every media query tells its listeners. */
function resizeTo(width: number) {
  act(() => {
    viewport.width = width
    for (const listener of [...viewport.listeners]) listener()
  })
}

const css = (path: string) => readFileSync(resolve(__dirname, '../src', path), 'utf8')
// index.css first, then the sheets of the lobby in the order the screen imports them.
const STYLESHEETS = [
  'index.css',
  'components/MultiplayerSeriesStatus.css',
  'components/MultiplayerLobbyFrame.css',
  'components/WeekendLeague.css',
  'screens/MultiplayerLobby.css',
  'screens/GameEditorial.css',
].map(css)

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

const RANKING = ['Bia 38', 'Mohamed Salada', 'Nação 1970'].map((display_name, index) => ({
  rank: index + 1, user_id: `weekend-${index}`, display_name, is_member: false, is_patron: false, total_points: 840 - index * 120, titles: 1, rooms_played: 5,
}))

// The Weekend League: an open edition (the queue takes players) or the last one, already over.
function weekendEvent(open: boolean) {
  const day = 86_400_000
  const startsAt = new Date(Date.now() - (open ? day : 4 * day)).toISOString()
  return {
    id: 'weekend-test',
    starts_at: startsAt,
    ends_at: new Date(Date.now() + (open ? day : -day)).toISOString(),
    patron_cutoff_at: startsAt,
    points_multiplier: 1.5,
    multiplier_starts_at: startsAt,
    settled_at: null,
  }
}

interface LobbyOptions {
  width: number
  weekendOpen?: boolean
  /** The active seats of the account, as the server lists them. */
  rooms?: MultiplayerOwnRoom[]
  /** The room codes with a seat saved in this browser. */
  sessions?: string[]
  /** The account: a free one unless the test says otherwise. */
  auth?: Partial<AuthValue>
  /** The listing carries the "Jogar agora" queue: a server that has it, once it is open. */
  queue?: boolean
}

const seat = (code: string, overrides: Partial<MultiplayerOwnRoom> = {}): MultiplayerOwnRoom => ({
  code, competition: 'brasileirao', capacity: 20, status: 'lobby', role: 'guest', playerId: `p-${code}`, updatedAt: '2026-11-17T12:00:00.000Z', ...overrides,
})
const SEATS = [seat('QABR20'), seat('QAWC48', { competition: 'worldcup', capacity: 48, status: 'live' }), seat('QAUCL3', { competition: 'champions', capacity: 36, status: 'drafting', role: 'host' })]

const QUEUE = { competition: 'english', capacity: 20, code: null, humans: 0, lobbyReadyAt: null, playing: 0, nextCompetition: 'brasileirao_knockout', slotEndsAt: '2026-11-30T03:20:00.000Z', patronSeats: 2 }

function serveLobby({ weekendOpen = false, rooms = [], sessions = [], queue = false }: Omit<LobbyOptions, 'width' | 'auth'>) {
  lobby.myRooms = rooms
  lobby.sessions = sessions.map((code) => ({ roomCode: code, playerId: `p-${code}`, playerToken: `token-${code}` }))
  lobby.request.mockReset().mockImplementation(async (action: string) => {
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [], ...(queue ? { quickPlay: QUEUE } : {}) }
    if (action === 'weekend_status') return { ok: true, event: weekendEvent(weekendOpen), ranking: RANKING }
    return { ok: false, error: 'test-stop' }
  })
  // Série C of the season: third, in the promotion zone, after going up from Série D.
  lobby.rpc.mockReset().mockImplementation(async () => ({
    data: {
      ready: true,
      season_key: '2026-10-19',
      season_number: 5,
      season_ends_at: '2026-11-09T03:00:00+00:00',
      series: 'C',
      size: 40,
      promotion_spots: 6,
      relegation_spots: 8,
      caller: { series: 'C', position: 3, total_points: 970, zone: 'promotion', movement: 'promoted', previous_series: 'D' },
      rows: [],
    },
    error: null,
  }))
}

async function renderLobby({ width, auth, ...options }: LobbyOptions) {
  viewport.width = width
  serveLobby(options)
  const view = render(
    <AuthCtx.Provider value={authValue(auth)}>
      <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} onRanking={() => {}} />
    </AuthCtx.Provider>,
  )
  await waitFor(() => {
    expect(view.container.querySelector('.mpl-series-strip .mp-series-status-line')).toBeTruthy()
    expect(view.container.querySelector('.weekend-league-top')).toBeTruthy()
    expect(view.container.querySelectorAll('.mpl-saved-row')).toHaveLength(options.rooms?.length ?? 0)
    expect(view.container.querySelectorAll('.mpl-quick')).toHaveLength(options.queue ? 1 : 0)
  })
  return view.container
}

const one = (container: ParentNode, selector: string) => {
  const node = container.querySelector<HTMLElement>(selector)
  if (!node) throw new Error(`missing ${selector}`)
  return node
}

/** The class that names a block of the rooms tab ("mpl-card" is the shared card style). */
const blockName = (block: Element) => Array.from(block.classList).find((name) => name !== 'mpl-card')

/** The blocks of the rooms tab in the order of the page: the order of the Tab key and of a screen reader. */
const pageOrder = (rooms: Element) => Array.from(rooms.children).map(blockName)

/** The computed display of the element at a width: 'none' when the element or an ancestor is not shown. */
function shown(width: number, element: Element): boolean {
  const resolver = createCssResolver(STYLESHEETS, { width, hover: width >= 1024 })
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.hasAttribute('hidden')) return false
    if (resolver.winners(node).get('display')?.value === 'none') return false
  }
  return true
}

const declared = (width: number, element: Element, property: string) =>
  createCssResolver(STYLESHEETS, { width, hover: width >= 1024 }).winners(element).get(property)?.value ?? null

/**
 * The blocks of the rooms tab in the order the screen shows them at a width: down the rows of the
 * two-column grid and left to right inside a row, or down the one column (the order property
 * first, then the place in the page).
 */
function screenOrder(width: number, rooms: Element): Element[] {
  const resolver = createCssResolver(STYLESHEETS, { width, hover: width >= 1024 })
  const value = (element: Element, property: string) => resolver.winners(element).get(property)?.value ?? null
  const children = Array.from(rooms.children)
  if (value(rooms, 'display') === 'grid') {
    const rows = Array.from((value(rooms, 'grid-template-areas') ?? '').matchAll(/'([^']+)'/g), ([, row]) => row.trim().split(/\s+/))
    const cell = (child: Element) => {
      const area = value(child, 'grid-area')
      const row = rows.findIndex((names) => names.includes(area ?? ''))
      if (row < 0) throw new Error(`no grid area for ${child.className}`)
      return { row, column: rows[row].indexOf(area!) }
    }
    return children
      .map((child) => ({ child, ...cell(child) }))
      .sort((a, b) => a.row - b.row || a.column - b.column)
      .map(({ child }) => child)
  }
  if (value(rooms, 'display') !== 'flex' || value(rooms, 'flex-direction') !== 'column') throw new Error(`unknown rooms layout at ${width}`)
  return children
    .map((child, index) => ({ child, index, order: Number(value(child, 'order') ?? 0) }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map(({ child }) => child)
}

const LOBBY_BLOCKS = ['.multiplayer-chat', '.mpl-bar', '.mpl-tabs', '.mpl-quick', '.mpl-series-strip', '.mpl-saved', '.mpl-create', '.mpl-join', '.weekend-league', '.mpl-arena-notice', '.mpl-board', '.mpl-promo', '.mpl-footnote', '.mpl-insert-end', '.mpl-insert']

/**
 * The stops of the Tab key on the lobby at a width, as the names of the blocks they are in, in
 * order and without repeats. Without a positive tabindex the key follows the order of the page,
 * and it skips what the stylesheets hide at that width.
 */
function tabStops(width: number, container: Element): string[] {
  const resolver: CssResolver = createCssResolver(STYLESHEETS, { width, hover: width >= 1024 })
  const visible = (element: Element) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (node.hasAttribute('hidden')) return false
      if (resolver.winners(node).get('display')?.value === 'none') return false
    }
    return true
  }
  const lobbyScreen = one(container, '.multiplayer-screen.is-lobby')
  const stops = Array.from(lobbyScreen.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex]'))
    .filter((node) => !(node as HTMLButtonElement).disabled && node.getAttribute('tabindex') !== '-1' && visible(node))
  // A positive tabindex would take the key out of the order of the page.
  expect(stops.filter((node) => Number(node.getAttribute('tabindex')) > 0)).toEqual([])
  const blocks: string[] = []
  for (const stop of stops) {
    const block = LOBBY_BLOCKS.find((selector) => stop.closest(selector))
    if (!block) throw new Error(`a Tab stop outside the known blocks: ${stop.outerHTML.slice(0, 120)}`)
    if (blocks[blocks.length - 1] !== block) blocks.push(block)
  }
  return blocks
}

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  viewport.listeners.clear()
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    get matches() { return widthQueryMatches(query) },
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => { viewport.listeners.add(listener as () => void) },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => { viewport.listeners.delete(listener as () => void) },
    dispatchEvent: () => false,
  }) as MediaQueryList)
})

afterEach(() => {
  cleanup()
  vi.mocked(window.matchMedia).mockRestore()
})

describe('multiplayer lobby on a phone · create a room and join by code come first', () => {
  it.each(PHONE_WIDTHS)('lists the create card and the code box before the Weekend League, the Arena and the public rooms at %d px', async (width) => {
    const container = await renderLobby({ width })
    const rooms = one(container, '.mpl-rooms')
    expect(pageOrder(rooms).slice(0, 5)).toEqual(['mpl-create', 'mpl-join', 'weekend-league', 'mpl-arena-notice', 'mpl-board'])
    expect(pageOrder(rooms)).toEqual(screenOrder(width, rooms).map(blockName))
  })

  it.each(COLUMN_WIDTHS)('keeps the open form after the Arena notice in the one-column layout at %d px', async (width) => {
    const container = await renderLobby({ width })
    const rooms = one(container, '.mpl-rooms')
    expect(pageOrder(rooms).slice(0, 5)).toEqual(['mpl-join', 'weekend-league', 'mpl-arena-notice', 'mpl-create', 'mpl-board'])
    expect(pageOrder(rooms)).toEqual(screenOrder(width, rooms).map(blockName))
  })

  it.each(PHONE_WIDTHS)('opens the create form from its button at %d px, and the form creates the room', async (width) => {
    const container = await renderLobby({ width })
    const card = one(container, '.mpl-create')
    const toggle = within(card).getByRole('button', { name: 'Criar sala' })
    const form = one(card, '#mpl-create-form')
    const cta = within(card).getByRole('button', { name: 'Criar sala ao vivo →' })

    expect(toggle.getAttribute('aria-controls')).toBe('mpl-create-form')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(shown(width, toggle)).toBe(true)
    expect(shown(width, cta)).toBe(false)
    expect(shown(width, one(card, '.mpl-comps'))).toBe(false)
    expect(form.contains(cta)).toBe(true)

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toContain('Fechar')
    expect(shown(width, cta)).toBe(true)
    expect(shown(width, one(card, '.mpl-comps'))).toBe(true)
    expect(shown(width, one(card, '#mpl-create-title'))).toBe(true)

    fireEvent.click(cta)
    await waitFor(() => expect(lobby.request.mock.calls.some(([action]) => action === 'create_room')).toBe(true))
    const [, payload] = lobby.request.mock.calls.find(([action]) => action === 'create_room')!
    expect(payload).toMatchObject({ visibility: 'public', displayName: 'Host' })

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(shown(width, cta)).toBe(false)
  })

  it.each(WIDE_WIDTHS)('always shows the create form at %d px, without the button', async (width) => {
    const container = await renderLobby({ width })
    const card = one(container, '.mpl-create')
    const toggle = one(card, '.mpl-create-toggle')
    const cta = within(card).getByRole('button', { name: 'Criar sala ao vivo →' })
    for (const open of [false, true]) {
      expect(toggle.getAttribute('aria-expanded')).toBe(String(open))
      expect(shown(width, toggle)).toBe(false)
      expect(shown(width, cta)).toBe(true)
      expect(shown(width, one(card, '.mpl-comps'))).toBe(true)
      expect(shown(width, one(card, '#mpl-create-title'))).toBe(true)
      // The wrapper of the form makes no box: the card lays out as before it existed.
      expect(declared(width, one(card, '#mpl-create-form'), 'display')).toBe('contents')
      fireEvent.click(toggle)
    }
  })

  it.each([...PHONE_WIDTHS, 1440])('joins the room of the code typed in the box at %d px', async (width) => {
    const container = await renderLobby({ width })
    const box = one(container, '.mpl-join')
    const input = within(box).getByLabelText('Código da sala')
    const submit = within(box).getByRole('button', { name: 'Entrar na sala' })
    expect(shown(width, input)).toBe(true)
    expect(shown(width, submit)).toBe(true)

    fireEvent.change(input, { target: { value: 'abc123' } })
    fireEvent.click(submit)
    await waitFor(() => expect(lobby.request.mock.calls.some(([action]) => action === 'join_room')).toBe(true))
    const [, payload] = lobby.request.mock.calls.find(([action]) => action === 'join_room')!
    expect(payload).toMatchObject({ code: 'ABC123', displayName: 'Host' })
    expect(lobby.request.mock.calls.some(([action]) => action === 'create_room')).toBe(false)
  })
})

describe('multiplayer lobby on a phone · compact cards keep every line one tap away', () => {
  it.each(PHONE_WIDTHS)('folds the lines under the série at %d px and opens them from "Detalhes"', async (width) => {
    const container = await renderLobby({ width })
    const strip = one(container, '.mpl-series-strip')
    const toggle = within(strip).getByRole('button', { name: 'Detalhes' })
    const line = one(strip, '.mp-series-status-line')
    const movement = one(strip, '.mp-series-status-movement')
    expect(line.textContent).toBe('G6: hoje você sobe pra Série B')
    expect(movement.textContent).toBe('subiu da Série D')

    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(shown(width, toggle)).toBe(true)
    expect(shown(width, one(strip, '.mp-series-status-name'))).toBe(true)
    expect(shown(width, one(strip, '.mp-series-status-place'))).toBe(true)
    expect(shown(width, within(strip).getByRole('button', { name: 'Ver ranking →' }))).toBe(true)
    expect(shown(width, line)).toBe(false)
    expect(shown(width, movement)).toBe(false)

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(shown(width, line)).toBe(true)
    expect(shown(width, movement)).toBe(true)
  })

  it.each(WIDE_WIDTHS)('always shows the lines under the série at %d px, without the button', async (width) => {
    const container = await renderLobby({ width })
    const strip = one(container, '.mpl-series-strip')
    expect(shown(width, one(strip, '.mpl-series-strip-toggle'))).toBe(false)
    expect(shown(width, one(strip, '.mp-series-status-line'))).toBe(true)
    expect(shown(width, one(strip, '.mp-series-status-movement'))).toBe(true)
  })

  it.each(PHONE_WIDTHS)('shows an open Weekend League compact at %d px: queue, button, links and top 3', async (width) => {
    const container = await renderLobby({ width, weekendOpen: true })
    const league = one(container, '.weekend-league')
    const join = await within(league).findByRole('button', { name: 'Jogar desafio do fim de semana →' })
    expect((join as HTMLButtonElement).disabled).toBe(false)
    expect(league.classList.contains('is-idle')).toBe(false)

    expect(shown(width, join)).toBe(true)
    expect(shown(width, one(league, '#weekend-title'))).toBe(true)
    expect(shown(width, one(league, '.weekend-league-queue'))).toBe(true)
    expect(shown(width, one(league, '.weekend-league-top'))).toBe(true)
    expect(shown(width, within(league).getByRole('button', { name: 'Ranking da Liga →' }))).toBe(true)
    expect(shown(width, one(league, '.weekend-league-card .mpl-kicker'))).toBe(false)
    expect(shown(width, one(league, '.weekend-league-about'))).toBe(false)

    fireEvent.click(within(league).getByRole('button', { name: 'Como funciona?' }))
    expect(shown(width, one(league, '.weekend-league-card .mpl-kicker'))).toBe(true)
    expect(shown(width, one(league, '.weekend-league-about'))).toBe(true)
    expect(shown(width, one(league, '#weekend-rules'))).toBe(true)
  })

  it.each(PHONE_WIDTHS)('folds the top 3 of an idle Weekend League at %d px, and drops the line that repeats the button', async (width) => {
    const container = await renderLobby({ width, weekendOpen: false })
    const league = one(container, '.weekend-league')
    const closed = await within(league).findByRole('button', { name: 'Fila fechada' })
    expect((closed as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect(one(league, '.weekend-league-queue').textContent).toBe('Fila fechada'))
    expect(league.classList.contains('is-idle')).toBe(true)

    expect(shown(width, closed)).toBe(true)
    expect(shown(width, one(league, '#weekend-title'))).toBe(true)
    expect(shown(width, one(league, '.weekend-league-queue'))).toBe(false)
    expect(shown(width, one(league, '.weekend-league-top'))).toBe(false)
    expect(shown(width, one(league, '.weekend-league-about'))).toBe(false)

    fireEvent.click(within(league).getByRole('button', { name: 'Como funciona?' }))
    expect(shown(width, one(league, '.weekend-league-top'))).toBe(true)
    expect(one(league, '.weekend-league-top').textContent).toContain('Bia 38')
    expect(shown(width, one(league, '.weekend-league-about'))).toBe(true)
    expect(shown(width, one(league, '#weekend-rules'))).toBe(true)
    // The button already says it: the line stays out.
    expect(shown(width, one(league, '.weekend-league-queue'))).toBe(false)
  })

  it.each(WIDE_WIDTHS)('shows the whole Weekend League card at %d px, open or idle', async (width) => {
    for (const weekendOpen of [true, false]) {
      const container = await renderLobby({ width, weekendOpen })
      const league = one(container, '.weekend-league')
      await within(league).findByRole('button', { name: weekendOpen ? 'Jogar desafio do fim de semana →' : 'Fila fechada' })
      for (const selector of ['.weekend-league-card .mpl-kicker', '.weekend-league-about', '.weekend-league-queue', '.weekend-league-top']) {
        expect(shown(width, one(league, selector)), `${selector} at ${width}`).toBe(true)
      }
      cleanup()
    }
  })
})

describe('multiplayer lobby on a phone · the chat button never floats over the page', () => {
  it.each(PHONE_WIDTHS)('puts the closed chat at the end of the bar at %d px, and the bar stays on screen', async (width) => {
    const container = await renderLobby({ width })
    const bar = one(container, '.multiplayer-screen.is-lobby .mpl-bar')
    const chat = one(bar, ':scope > .multiplayer-chat')
    // The only chat of the lobby, and the last thing in the bar: back, name, room count, chat.
    expect(container.querySelectorAll('.multiplayer-chat')).toHaveLength(1)
    expect(bar.lastElementChild).toBe(chat)
    expect(chat.classList.contains('is-open')).toBe(false)
    // The button is a part of the bar, and the bar sticks to the top while the lobby scrolls.
    expect(declared(width, chat, 'position')).toBe('static')
    expect(declared(width, bar, 'position')).toBe('sticky')
    expect(declared(width, bar, 'top')).toBe('var(--safe-top)')
    // The frame makes no box on a phone, so the bar sticks until the end of the lobby screen (the
    // insert under the tab included), not only until the end of the tab.
    expect(declared(width, one(container, '.multiplayer-screen.is-lobby > .mpl-frame'), 'display')).toBe('contents')
    // What takes the focus scrolls clear of the bar: a tab, a button of the tab, and the insert after it.
    const insert = one(container, '.multiplayer-screen.is-lobby > .mpl-insert-end')
    for (const stop of [one(container, '.mpl-tab'), one(container, '.mpl-create-toggle'), insert.matches('button') ? insert : one(insert, 'button')]) {
      expect(declared(width, stop, 'scroll-margin-top'), stop.className).toBe('calc(72px + var(--safe-top))')
    }
    expect(declared(width, bar, 'grid-template-columns')).toBe('auto minmax(0, 1fr) auto')
    // The bar draws the rule over the tabs, so the rule stays with it.
    expect(declared(width, bar, 'border-bottom')).toBe('3px solid var(--ink)')
    expect(declared(width, one(container, '.mpl-tabs'), 'border-top')).toBe('0')
    expect(declared(width, one(chat, '.chat-fab'), 'min-width')).toBe('76px')
    expect(declared(width, one(chat, '.chat-fab'), 'min-height')).toBe('44px')
    // The name of the screen is smaller on the narrowest phones, so its longest translation stops before the button.
    expect(declared(width, one(container, '.mpl-crumbs'), 'font-size')).toBe(width <= 350 ? '22px' : null)
    // The create button is as wide as its bar: no floating button to leave room for.
    expect(declared(width, one(container, '.mpl-create-cta'), 'margin-right')).toBeNull()

    // The bar writes in spaced capitals; the chat inside it keeps the type of the page, open or closed.
    expect(declared(width, bar, 'text-transform')).toBe('uppercase')
    const pageType = { font: "400 16px/normal 'Archivo Narrow', system-ui, sans-serif", 'letter-spacing': 'normal', 'text-transform': 'none' }
    for (const [property, value] of Object.entries(pageType)) expect(declared(width, chat, property)).toBe(value)

    fireEvent.click(within(chat).getByRole('button', { name: 'Chat' }))
    await waitFor(() => expect(chat.classList.contains('is-open')).toBe(true))
    expect(declared(width, chat, 'position')).toBe('fixed')
    for (const [property, value] of Object.entries(pageType)) expect(declared(width, chat, property)).toBe(value)
  })

  it.each(WIDE_WIDTHS)('keeps the floating chat at %d px, after everything else on the page', async (width) => {
    const container = await renderLobby({ width })
    const lobbyScreen = one(container, '.multiplayer-screen.is-lobby')
    const chat = one(lobbyScreen, ':scope > .multiplayer-chat')
    expect(container.querySelectorAll('.multiplayer-chat')).toHaveLength(1)
    expect(lobbyScreen.lastElementChild).toBe(chat)
    expect(declared(width, chat, 'position')).toBe('fixed')
    expect(declared(width, one(container, '.mpl-bar'), 'position')).toBeNull()
    expect(declared(width, one(container, '.multiplayer-screen.is-lobby > .mpl-frame'), 'display')).toBeNull()
    expect(declared(width, one(container, '.mpl-bar'), 'border-bottom')).toBeNull()
  })
})

describe('multiplayer lobby · the Tab key follows the screen', () => {
  // The top of the rooms tab at each layout, as the screen shows it.
  const PHONE_TOP = ['.mpl-create', '.mpl-join', '.weekend-league', '.mpl-arena-notice']
  const COLUMN_TOP = ['.mpl-join', '.weekend-league', '.mpl-arena-notice', '.mpl-create']
  const TWO_COLUMN_TOP = ['.weekend-league', '.mpl-arena-notice', '.mpl-create', '.mpl-join']
  const TAIL = ['.mpl-board', '.mpl-promo', '.mpl-footnote']
  // The insert that closes the page (its "Remover anúncios" link) comes after the lobby.
  const END = '.mpl-insert-end'

  // "Jogar agora" is the first block under the tabs while the listing carries the queue; a server
  // without it, or before the queue opens, leaves the lobby as it was.
  describe.each([{ queue: false }, { queue: true }])('with the queue on the listing: $queue', ({ queue }) => {
    const QUEUE_STOP = queue ? ['.mpl-quick'] : []

    it.each(TWO_COLUMN_WIDTHS)('walks the two columns at %d px as the screen shows them: Weekend League, Arena, create, code, public rooms', async (width) => {
      const container = await renderLobby({ width, weekendOpen: true, rooms: SEATS.slice(0, 1), queue })
      const rooms = one(container, '.mpl-rooms')
      // The grid places each block by name, so the order of the page is free: it must be the order of the screen.
      expect(declared(width, rooms, 'display')).toBe('grid')
      expect(screenOrder(width, rooms).map(blockName).slice(0, 5)).toEqual(['weekend-league', 'mpl-arena-notice', 'mpl-create', 'mpl-join', 'mpl-board'])
      expect(pageOrder(rooms)).toEqual(screenOrder(width, rooms).map(blockName))
      // The side column ends with its own insert, the last area of the grid.
      expect(tabStops(width, container)).toEqual(['.mpl-bar', '.mpl-tabs', ...QUEUE_STOP, '.mpl-series-strip', '.mpl-saved', ...TWO_COLUMN_TOP, ...TAIL, '.mpl-insert', END, '.multiplayer-chat'])
    })

    it.each(COLUMN_WIDTHS)('walks the one column at %d px from the code box to the open form', async (width) => {
      const container = await renderLobby({ width, weekendOpen: true, rooms: SEATS.slice(0, 1), queue })
      const rooms = one(container, '.mpl-rooms')
      expect(pageOrder(rooms)).toEqual(screenOrder(width, rooms).map(blockName))
      expect(tabStops(width, container)).toEqual(['.mpl-bar', '.mpl-tabs', ...QUEUE_STOP, '.mpl-series-strip', '.mpl-saved', ...COLUMN_TOP, ...TAIL, END, '.multiplayer-chat'])
    })

    it.each(PHONE_WIDTHS)('walks the phone lobby at %d px from the bar, with the chat in it, to the create button and the code box', async (width) => {
      const container = await renderLobby({ width, weekendOpen: true, rooms: SEATS.slice(0, 1), queue })
      const rooms = one(container, '.mpl-rooms')
      expect(pageOrder(rooms)).toEqual(screenOrder(width, rooms).map(blockName))
      // The back button and the chat are the two stops of the bar.
      expect(tabStops(width, container)).toEqual(['.mpl-bar', '.multiplayer-chat', '.mpl-tabs', ...QUEUE_STOP, '.mpl-series-strip', '.mpl-saved', ...PHONE_TOP, ...TAIL, END])
    })
  })

  it('reorders the page when the width changes, without starting any block again', async () => {
    const container = await renderLobby({ width: 1440, weekendOpen: true })
    const rooms = one(container, '.mpl-rooms')
    const league = one(rooms, '.weekend-league')
    const codeBox = within(one(rooms, '.mpl-join')).getByLabelText('Código da sala') as HTMLInputElement
    // What the player left open and typed must survive a rotation.
    fireEvent.click(within(league).getByRole('button', { name: 'Como funciona?' }))
    fireEvent.change(codeBox, { target: { value: 'abc123' } })
    expect(one(league, '#weekend-rules')).toBeTruthy()

    for (const width of [360, 768, 1440, 640, 901]) {
      resizeTo(width)
      expect(pageOrder(rooms), `${width}`).toEqual(screenOrder(width, rooms).map(blockName))
      expect(one(rooms, '.weekend-league')).toBe(league)
      expect(one(league, '#weekend-rules')).toBeTruthy()
      expect(within(one(rooms, '.mpl-join')).getByLabelText('Código da sala')).toBe(codeBox)
      expect(codeBox.value).toBe('ABC123')
      const chats = container.querySelectorAll('.multiplayer-chat')
      expect(chats).toHaveLength(1)
      expect(chats[0].parentElement?.className, `${width}`).toBe(width <= 640 ? 'mpl-bar' : 'multiplayer-screen is-lobby')
    }
  })
})

describe('multiplayer lobby on a phone · active seats stay compact, above the create button', () => {
  const backButtons = (card: HTMLElement) => within(card).getAllByRole('button', { name: 'Voltar para sala →' })

  it.each(PHONE_WIDTHS)('shows two seats on one line each at %d px, and "Detalhes" opens the note', async (width) => {
    const container = await renderLobby({ width, rooms: SEATS.slice(0, 2), sessions: ['QABR20'] })
    const card = one(container, '.mpl-saved')
    const toggle = within(card).getByRole('button', { name: 'Detalhes' })
    const rows = Array.from(card.querySelectorAll<HTMLElement>('.mpl-saved-row'))
    expect(rows.map((row) => one(row, '.mpl-saved-room').textContent)).toEqual([
      'QABR20Brasileirão · Clássico · 20 · aguardando',
      'QAWC48Copa do Mundo · Clássica · 48 · rodada ao vivo',
    ])

    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(shown(width, toggle)).toBe(true)
    expect(shown(width, one(card, '#mpl-saved-title'))).toBe(true)
    expect(shown(width, one(card, '.mpl-saved-note'))).toBe(false)
    for (const row of rows) {
      expect(shown(width, row)).toBe(true)
      // The room and its two buttons share the line (the narrowest phones put the rest of the room under it).
      expect(declared(width, row, width <= 350 ? 'display' : 'flex-wrap')).toBe(width <= 350 ? 'grid' : 'nowrap')
      expect(declared(width, one(row, '.mpl-saved-actions'), 'flex-wrap')).toBe('nowrap')
      const [back, abandon] = within(row).getAllByRole('button')
      // The screen shows "Voltar"; a screen reader still hears the whole label.
      expect(back.textContent).toBe('Voltar para sala →Voltar')
      expect(shown(width, one(back, '.mpl-saved-back-short'))).toBe(true)
      expect(one(back, '.mpl-saved-back-short').getAttribute('aria-hidden')).toBe('true')
      expect(shown(width, one(back, '.mpl-saved-back-full'))).toBe(true)
      expect(declared(width, one(back, '.mpl-saved-back-full'), 'clip')).toBe('rect(0 0 0 0)')
      expect(abandon.textContent).toBe('Abandonar')
      expect(shown(width, abandon)).toBe(true)
    }
    // The 44px of the head: one 16px line of the link with 14px above and below.
    expect(declared(width, toggle, 'line-height')).toBe('16px')
    expect(declared(width, toggle, 'padding-block')).toBe('14px')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(shown(width, one(card, '.mpl-saved-note'))).toBe(true)
    expect(one(card, '.mpl-saved-note').textContent).toBe('Sua conta tem 2 vagas ativas. Volte para uma sala ou abandone a vaga para liberar espaço.')
    fireEvent.click(toggle)
    expect(shown(width, one(card, '.mpl-saved-note'))).toBe(false)
  })

  it.each(PHONE_WIDTHS)('folds the third seat and "Limpar salvas" at %d px, and "Todas (3)" opens them', async (width) => {
    const container = await renderLobby({ width, rooms: SEATS, sessions: ['QABR20', 'QAWC48'] })
    const card = one(container, '.mpl-saved')
    const toggle = within(card).getByRole('button', { name: 'Todas (3)' })
    const rows = Array.from(card.querySelectorAll<HTMLElement>('.mpl-saved-row'))
    const clear = within(card).getByRole('button', { name: 'Limpar salvas' })
    expect(rows.map((row) => shown(width, row))).toEqual([true, true, false])
    expect(shown(width, clear)).toBe(false)

    fireEvent.click(toggle)
    expect(rows.map((row) => shown(width, row))).toEqual([true, true, true])
    expect(shown(width, clear)).toBe(true)
    expect(declared(width, clear, 'min-height')).toBe('44px')
    expect(one(rows[2], '.mpl-saved-room').textContent).toBe('QAUCL3Champions League · 36 · draft em andamento')
  })

  it.each([360, 1440])('returns to the room and abandons the seat from the card at %d px', async (width) => {
    const container = await renderLobby({ width, rooms: SEATS.slice(0, 2), sessions: ['QABR20'] })
    const card = one(container, '.mpl-saved')
    fireEvent.click(backButtons(card)[1])
    await waitFor(() => expect(lobby.request.mock.calls.some(([action]) => action === 'join_room')).toBe(true))
    expect(lobby.request.mock.calls.find(([action]) => action === 'join_room')![1]).toMatchObject({ code: 'QAWC48' })

    await waitFor(() => expect((within(card).getAllByRole('button', { name: 'Abandonar' })[0] as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(within(card).getAllByRole('button', { name: 'Abandonar' })[0])
    await waitFor(() => expect(lobby.request.mock.calls.some(([action]) => action === 'leave_room')).toBe(true))
    expect(lobby.request.mock.calls.find(([action]) => action === 'leave_room')![1]).toMatchObject({ code: 'QABR20', abandon: true })
  })

  it.each(WIDE_WIDTHS)('shows the whole card at %d px: the note, every seat, the full label and "Limpar salvas"', async (width) => {
    const container = await renderLobby({ width, rooms: SEATS, sessions: ['QABR20', 'QAWC48'] })
    const card = one(container, '.mpl-saved')
    expect(shown(width, one(card, '.mpl-saved-toggle'))).toBe(false)
    expect(shown(width, one(card, '.mpl-saved-note'))).toBe(true)
    expect(shown(width, within(card).getByRole('button', { name: 'Limpar salvas' }))).toBe(true)
    const rows = Array.from(card.querySelectorAll<HTMLElement>('.mpl-saved-row'))
    expect(rows.map((row) => shown(width, row))).toEqual([true, true, true])
    for (const back of backButtons(card)) {
      expect(shown(width, one(back, '.mpl-saved-back-full'))).toBe(true)
      expect(declared(width, one(back, '.mpl-saved-back-full'), 'clip')).toBeNull()
      expect(shown(width, one(back, '.mpl-saved-back-short'))).toBe(false)
    }
    for (const row of rows) expect(declared(width, row, 'flex-wrap')).toBe('wrap')
  })
})

describe('multiplayer lobby on a phone · touch targets', () => {
  it.each(PHONE_WIDTHS)('gives the text links and the fold buttons a 44px target at %d px', async (width) => {
    const container = await renderLobby({ width })
    fireEvent.click(screen.getByRole('button', { name: 'Criar sala' }))
    const links = [
      ...container.querySelectorAll<HTMLElement>('.multiplayer-screen.is-lobby .mpl-inline-link'),
      ...container.querySelectorAll<HTMLElement>('.multiplayer-screen.is-lobby .mpl-footnote a'),
    ]
    // "Detalhes", "Ver ranking →", "trocar nick", the Discord link and the mail link.
    expect(links.map((link) => link.textContent?.trim())).toEqual(expect.arrayContaining(['+ Detalhes', 'Ver ranking →', 'trocar nick', 'pedro@38zero.com.br']))
    for (const link of links) {
      // An inline-block of one text line (at least 16px) with 14px above and below.
      expect(declared(width, link, 'display')).toBe('inline-block')
      expect(declared(width, link, 'padding-block')).toBe('14px')
      expect(declared(width, link, 'min-width')).toBe('44px')
    }
    expect(declared(width, one(container, '.mpl-create-toggle'), 'min-height')).toBe('44px')
    expect(declared(width, one(container, '.mpl-explainer .daily-ranking-help summary'), 'padding-block')).toBe('14px')
  })
})

describe('multiplayer lobby · the lock of a Patrono competition', () => {
  // Only a Patrono creates a room of the six leagues and of the Copa Sudamericana. The create bar
  // says so above its button at every width: the whole list on a wide screen, one short line on a
  // phone, where the bar stays on screen and the long sentence would take four lines of it.
  type Lang = 'pt' | 'en' | 'es'
  const LANGS: Lang[] = ['pt', 'en', 'es']
  const NARROW = [320, 360, 390, 640]
  const WIDE = [641, 800, 1440]
  const SHORT: Record<Lang, string> = {
    pt: 'Só Patronos criam esta sala. Qualquer um entra pelo convite.',
    en: 'Only Patrons create this room. Anyone joins by invite.',
    es: 'Solo los Patronos crean esta sala. Cualquiera entra por invitación.',
  }
  const LONG: Record<Lang, string> = {
    pt: 'Só Patronos criam salas de Bundesliga, Serie A, Ligue 1, Liga MX, Campeonato Argentino, MLS e Copa Sul-Americana. Qualquer um pode entrar pelo convite.',
    en: 'Only Patrons create Bundesliga, Serie A, Ligue 1, Liga MX, Argentine League, MLS and Copa Sudamericana rooms. Anyone can join through an invite.',
    es: 'Solo los Patronos crean salas de Bundesliga, Serie A, Ligue 1, Liga MX, Campeonato Argentino, MLS y Copa Sudamericana. Cualquiera puede entrar por invitación.',
  }
  const PATRON_BUTTON: Record<Lang, string> = { pt: 'Vire Patrono e crie sua sala →', en: 'Become a Patron and host →', es: 'Hazte Patrono y crea tu sala →' }
  const MEMBER_BUTTON: Record<Lang, string> = { pt: '★ Vire membro e crie sua sala →', en: '★ Become a member and host →', es: '★ Hazte miembro y crea tu sala →' }
  const INVITE: Record<Lang, string> = {
    pt: 'Só quem cria a sala precisa ser membro. Seus amigos entram grátis pelo convite.',
    en: 'Only the host needs a membership. Your friends join free with the invite.',
    es: 'Solo quien crea la sala necesita ser miembro. Tus amigos entran gratis con la invitación.',
  }
  const OPEN_NOTE: Record<Lang, string> = {
    pt: 'Você recebe um código e um link pra mandar no grupo.',
    en: 'You get a code and a link to send to the group.',
    es: 'Recibes un código y un enlace para mandar al grupo.',
  }
  const ACCOUNTS = { free: {}, member: { paid: true, subscriptionActive: true } } as const

  beforeEach(openSeason7)
  // The lock is read on the eve of season 7, whatever the day the suite runs (tests/season7.ts).
  beforeEach(() => setCreateLockClock(SEASON_7_EVE))
  afterEach(resetEngineScheduleForTests)
  afterEach(() => setCreateLockClock(null))

  /** What the note shows at a width: the text of the nodes the stylesheets leave on screen. */
  function shownText(width: number, note: Element): string {
    if (!shown(width, note)) return ''
    const resolver = createCssResolver(STYLESHEETS, { width, hover: width >= 1024 })
    const read = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
      if (!(node instanceof Element) || resolver.winners(node).get('display')?.value === 'none') return ''
      return Array.from(node.childNodes, read).join('')
    }
    return read(note).replace(/\s+/g, ' ').trim()
  }

  async function openCreateForm(lang: Lang, auth: Partial<AuthValue>) {
    setLang(lang)
    const container = await renderLobby({ width: 360, auth })
    const card = one(container, '.mpl-create')
    fireEvent.click(one(card, '.mpl-create-toggle'))
    return card
  }

  const patronCards = (card: HTMLElement) => Array.from(card.querySelectorAll<HTMLElement>('.mpl-comp')).filter((button) => button.querySelector('.mpl-comp-patron'))
  const cta = (card: HTMLElement) => one(card, '.mpl-create-cta').textContent

  it.each(Object.keys(ACCOUNTS) as (keyof typeof ACCOUNTS)[])('tells a %s account on a phone that only Patronos create the room, in every one of the seven competitions', async (tier) => {
    for (const lang of LANGS) {
      const card = await openCreateForm(lang, ACCOUNTS[tier])
      const cards = patronCards(card)
      expect(cards.map((button) => one(button, '.mpl-comp-name').textContent), lang).toHaveLength(7)
      for (const button of cards) {
        fireEvent.click(button)
        const name = `${lang}/${one(button, '.mpl-comp-name').textContent}`
        expect(button.getAttribute('aria-pressed'), name).toBe('true')
        expect(cta(card), name).toBe(PATRON_BUTTON[lang])
        const note = one(card, '.mpl-cta-note')
        for (const width of NARROW) expect(shownText(width, note), `${name} at ${width}`).toBe(SHORT[lang])
        // A wide screen keeps the sentence that names the seven competitions, and nothing else.
        for (const width of WIDE) expect(shownText(width, note), `${name} at ${width}`).toBe(LONG[lang])
      }
      cleanup()
    }
  })

  // The lock follows the seasons (src/multiplayerCreateLock.ts): in season 7 it holds the same seven
  // competitions, and from season 8 on no room has it. The Libertadores is not one of them: it is a
  // member room in season 7, as before and after it.
  it.each(Object.keys(ACCOUNTS) as (keyof typeof ACCOUNTS)[])('in season 7 keeps the Libertadores a member room for a %s account, and the Patrono lock on the seven, in pt, en and es', async (tier) => {
    await setCreateLockClock(SEASON_7_DAY)
    for (const lang of LANGS) {
      const card = await openCreateForm(lang, ACCOUNTS[tier])
      const cards = patronCards(card)
      expect(cards.map((button) => one(button, '.mpl-comp-name').textContent), lang).toHaveLength(7)
      expect(cards.map((button) => one(button, '.mpl-comp-name').textContent), lang).not.toContain('Libertadores')
      const libertadores = Array.from(card.querySelectorAll<HTMLElement>('.mpl-comp')).find((button) => one(button, '.mpl-comp-name').textContent === 'Libertadores')!
      // The member star, and no Patrono badge.
      expect(libertadores.querySelector('.mpl-star'), lang).not.toBeNull()
      expect(libertadores.querySelector('.mpl-comp-patron'), lang).toBeNull()

      fireEvent.click(libertadores)
      const note = one(card, '.mpl-cta-note')
      if (tier === 'free') {
        // The member lock: the member offer, never the call for the Patrono.
        expect(card.classList.contains('is-locked'), lang).toBe(true)
        expect(cta(card), lang).toBe(MEMBER_BUTTON[lang])
        for (const width of NARROW) expect(shownText(width, note), `${lang} at ${width}`).toBe(INVITE[lang])
      } else {
        // A member creates the room: no lock of either tier.
        expect(card.classList.contains('is-locked'), lang).toBe(false)
        expect(cta(card), lang).not.toBe(MEMBER_BUTTON[lang])
        expect(cta(card), lang).not.toBe(PATRON_BUTTON[lang])
      }
      for (const width of [...NARROW, ...WIDE]) expect(shownText(width, note), `${lang} at ${width}`).not.toMatch(/Patron/)

      // A room of the launch keeps the Patrono lock, with the sentence that names the seven.
      fireEvent.click(cards[0])
      expect(cta(card), lang).toBe(PATRON_BUTTON[lang])
      for (const width of NARROW) expect(shownText(width, one(card, '.mpl-cta-note')), `${lang} at ${width}`).toBe(SHORT[lang])
      for (const width of WIDE) expect(shownText(width, one(card, '.mpl-cta-note')), `${lang} at ${width}`).toBe(LONG[lang])
      cleanup()
    }
  })

  it('from season 8 on shows no Patrono lock: the Libertadores is still a member room and a league room is free', async () => {
    await setCreateLockClock(SEASON_8_DAY)
    for (const lang of LANGS) {
      const card = await openCreateForm(lang, ACCOUNTS.free)
      expect(patronCards(card), lang).toEqual([])
      const named = (name: string) => Array.from(card.querySelectorAll<HTMLElement>('.mpl-comp')).find((button) => one(button, '.mpl-comp-name').textContent === name)!
      fireEvent.click(named('Libertadores'))
      expect(named('Libertadores').querySelector('.mpl-star'), lang).not.toBeNull()
      expect(cta(card), lang).toBe(MEMBER_BUTTON[lang])
      for (const width of NARROW) expect(shownText(width, one(card, '.mpl-cta-note')), `${lang} at ${width}`).toBe(INVITE[lang])
      fireEvent.click(named('Bundesliga'))
      expect(named('Bundesliga').querySelector('.mpl-star'), lang).toBeNull()
      for (const width of [...NARROW, ...WIDE]) expect(shownText(width, one(card, '.mpl-cta-note')), `${lang} at ${width}`).toBe(OPEN_NOTE[lang])
      cleanup()
    }
  })

  it('keeps the member lock of a phone as it was: the invite line, without the reason and its price', async () => {
    for (const lang of LANGS) {
      const card = await openCreateForm(lang, ACCOUNTS.free)
      // A competition only members create, then a private room of a competition everybody creates.
      const champions = Array.from(card.querySelectorAll<HTMLElement>('.mpl-comp')).find((button) => one(button, '.mpl-comp-name').textContent === 'Champions')!
      const privateRoom = Array.from(card.querySelectorAll<HTMLElement>('.mpl-vis-option'))[1]
      for (const lock of [champions, privateRoom]) {
        fireEvent.click(lock)
        expect(cta(card), lang).toBe(MEMBER_BUTTON[lang])
        const note = one(card, '.mpl-cta-note')
        const reason = one(note, '.mpl-cta-reason')
        expect(note.querySelector('.mpl-cta-reason-short'), lang).toBeNull()
        // The reason prints the member price (the promise of the button reads this very node).
        expect(reason.textContent, lang).toMatch(/R\$|US\$|\(/)
        for (const width of NARROW) {
          expect(shown(width, reason), `${lang} at ${width}`).toBe(false)
          expect(shownText(width, note), `${lang} at ${width}`).toBe(INVITE[lang])
        }
        for (const width of WIDE) {
          expect(shown(width, reason), `${lang} at ${width}`).toBe(true)
          expect(shownText(width, note), `${lang} at ${width}`).toBe(`${reason.textContent?.trim()} ${INVITE[lang]}`)
        }
      }
      // A private room of a Patrono competition is the member lock first: the same line.
      fireEvent.click(patronCards(card)[0])
      expect(cta(card), lang).toBe(MEMBER_BUTTON[lang])
      for (const width of NARROW) expect(shownText(width, one(card, '.mpl-cta-note')), `${lang} at ${width}`).toBe(INVITE[lang])
      cleanup()
    }
  })

  /**
   * The words of a name that a line may break inside, under the stylesheets of a width. A browser
   * breaks a line at a space and also after a hyphen ("SUL-" / "AMERICANA"), unless the text is kept
   * on one line (`white-space: nowrap`, which a text inherits from the nearest element that declares it).
   */
  function wordsThatMayBreak(resolver: CssResolver, name: Element): string[] {
    const keptOnOneLine = (node: Node): boolean => {
      for (let element = node.parentElement; element; element = element.parentElement) {
        const value = resolver.winners(element).get('white-space')?.value
        if (value) return value === 'nowrap'
        if (element === name) break
      }
      return false
    }
    const words: string[] = []
    const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (keptOnOneLine(node)) continue
      for (const word of (node.textContent ?? '').split(/\s+/)) {
        // A hyphen with text after it is a place where the line may break.
        if (/[-\u2010]./.test(word)) words.push(word)
      }
    }
    return words
  }

  it('lets no competition name break inside a word, hyphen included: a mark that does not fit beside it goes below', async () => {
    // The name is never narrower than its longest word (min-content, which `overflow-wrap:
    // break-word` does not shrink), and the row wraps, so the Patrono badge or the member star moves
    // to the next line instead of squeezing the name. A hyphen is a place where a line may break, so
    // min-content alone would stop at the longest piece ("AMERICANA" of "SUL-AMERICANA") and the
    // name would break there beside its badge from 390px up: every word is kept on one line.
    // jsdom lays nothing out: these are the declarations the rule needs, at every width. The
    // browser measurements are in the PR.
    const resolvers = [...NARROW, 375, 393, 412, 414, 430, ...WIDE].map((width) => ({ width, resolver: createCssResolver(STYLESHEETS, { width, hover: width >= 1024 }) }))
    const names: Record<string, string[]> = {}
    for (const lang of LANGS) {
      const card = await openCreateForm(lang, ACCOUNTS.free)
      const cards = Array.from(card.querySelectorAll<HTMLElement>('.mpl-comp'))
      expect(cards.length, lang).toBeGreaterThan(10)
      names[lang] = cards.map((button) => one(button, '.mpl-comp-name').textContent ?? '')
      for (const { width, resolver } of resolvers) {
        const value = (element: Element, property: string) => resolver.winners(element).get(property)?.value ?? null
        expect(cards.flatMap((button) => wordsThatMayBreak(resolver, one(button, '.mpl-comp-name'))), `${lang} at ${width}`).toEqual([])
        for (const button of cards) {
          const name = one(button, '.mpl-comp-name')
          const label = `${lang}/${name.textContent} at ${width}`
          expect(value(one(button, '.mpl-comp-top'), 'flex-wrap'), label).toBe('wrap')
          expect(value(name, 'min-width'), label).toBe('min-content')
          expect(value(name, 'overflow-wrap'), label).toBe('break-word')
          // The name still wraps between its words.
          expect(value(name, 'white-space'), label).toBeNull()
          // One piece for each word, and the text of the card does not change.
          const words = Array.from(name.querySelectorAll('.mpl-comp-word'))
          expect(words.map((word) => word.textContent), label).toEqual((name.textContent ?? '').split(' '))
          for (const word of words) expect(value(word, 'white-space'), label).toBe('nowrap')
          const mark = button.querySelector('.mpl-comp-patron, .mpl-star')
          // The mark keeps its own width, so it is the one that moves.
          if (mark) expect(value(mark, 'flex'), label).toBe('none')
        }
      }
      cleanup()
    }
    // The case the rule exists for is on screen: the hyphenated name, in one piece.
    expect(names.pt).toContain('Sul-Americana')
    expect(names.en).toContain('Sudamericana')
    expect(names.es).toContain('Sudamericana')
  })

  it('says nothing about Patronos to a Patrono, at any width', async () => {
    for (const lang of LANGS) {
      const card = await openCreateForm(lang, { paid: true, patron: true, subscriptionActive: true })
      for (const button of patronCards(card)) {
        fireEvent.click(button)
        const note = one(card, '.mpl-cta-note')
        expect(note.querySelector('.mpl-cta-reason, .mpl-cta-reason-short'), lang).toBeNull()
        for (const width of [...NARROW, ...WIDE]) expect(shownText(width, note), `${lang} at ${width}`).toBe(OPEN_NOTE[lang])
      }
      cleanup()
    }
  })
})
