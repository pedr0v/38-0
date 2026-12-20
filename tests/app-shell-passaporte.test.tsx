// @vitest-environment jsdom
//
// Mobile rework, phase 4: the Passaporte tab in the app shell of a phone. The season card with the
// série and the miles, Carimbos · Ranking in segments, the pages as cards that open their detail
// sheet, the ranking that loads its next page at the end of the list, and the states. With the
// shell off the Passport is the screen of the site. Beside the side rail of a desktop the tab stands
// in two columns: tests/desktop-shell-passaporte.test.tsx.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

const harness = vi.hoisted(() => ({ sheets: [] as [string, string | undefined][] }))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: (sheet: string, surface?: string) => { harness.sheets.push([sheet, surface]) },
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackEvent: vi.fn(),
}))

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { setMultiplayerCreateLockNowForTests } from '../src/multiplayerCreateLock'
import { setPassNowForTests } from '../src/multiplayerPassLive'
import {
  MULTIPLAYER_PASSPORT_COMPETITIONS,
  passportCompetitionLabel,
  passportNextPage,
  passportPagePerk,
  passportTotals,
} from '../src/multiplayerPassport'
import { OVERALL_RANKING_LIMIT, type MultiplayerPassportRow } from '../src/overallRanking'
import { Passport, PASSPORT_UPSELL_SURFACE } from '../src/screens/Passport'
import { passportSeasonClosesLabel } from '../src/screens/passportPageText'
import { createCssResolver } from './css-computed'
import { ACTIVE_PASS_ANSWER, INACTIVE_PASS_ANSWER, levelsPassAnswer } from './pass-fixtures'
import { openSeason7, SEASON_7_DAY, SEASON_8_DAY } from './season7'

const mockedGetSupabase = vi.mocked(getSupabase)
const noop = () => {}
// Eight days before the last day of the season of the stamps below, and before the first season of the miles.
const STAMPS_DAY = '2026-10-09T15:00:00.000Z'
const FREE = { paid: false, patron: false }

function account(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'me',
    email: 'me@test.local',
    isRegistered: true,
    paid: false,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    renewsAt: null,
    paidUntil: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: 'Pedro',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: noop,
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}

const visitor = (over: Partial<AuthValue> = {}) => account({ userId: null, email: null, isRegistered: false, displayName: null, ...over })

/** [normal, encyclopedia, stars] per competition. */
const STAMPS: Record<string, [boolean, boolean, boolean]> = {
  worldcup: [true, true, true],
  worldcup2026: [true, false, false],
  champions: [true, true, false],
}

function passportRows(stamps: Record<string, [boolean, boolean, boolean]> = STAMPS, endsAt = '2026-10-18T03:00:00Z'): MultiplayerPassportRow[] {
  return MULTIPLAYER_PASSPORT_COMPETITIONS.map((family) => {
    const [normal, encyclopedia, stars] = stamps[family] ?? [false, false, false]
    const mastered = normal && encyclopedia && stars
    return {
      family,
      best_points: 0,
      second_points: 0,
      third_points: 0,
      contribution_points: mastered ? 410 : 0,
      rooms_played: family === 'worldcup' ? 7 : 0,
      titles: 0,
      normal_completed: normal,
      encyclopedia_completed: encyclopedia,
      stars_completed: stars,
      completed: normal || encyclopedia || stars,
      mastered,
      season_key: '2026-09-27',
      season_ends_at: endsAt,
    }
  })
}

function seriesPayload(over: Record<string, unknown> = {}) {
  return {
    ready: true,
    season_key: '2026-09-27',
    season_number: 4,
    season_ends_at: '2026-10-18T03:00:00+00:00',
    series: 'B',
    size: 30,
    promotion_spots: 4,
    relegation_spots: 4,
    caller: { series: 'B', position: 3, total_points: 1612, zone: 'promotion', movement: 'seeded', previous_series: null },
    rows: [{
      position: 3, user_id: 'me', user_key: null, display_name: 'Pedro', is_member: false,
      total_points: 1612, rooms_played: 12, titles: 1, zone: 'promotion', movement: 'seeded', is_caller: true,
    }],
    ...over,
  }
}

const SEASON_7_SERIES = seriesPayload({ season_key: '2026-11-30', season_number: 7, season_ends_at: '2026-12-21T03:00:00+00:00' })

/** A row of the season ranking as multiplayer_season_ranking sends it. `rank` 46 is the caller. */
function rankingRow(rank: number, over: Record<string, unknown> = {}) {
  return {
    rank,
    user_id: rank === 46 ? 'me' : `player-${rank}`,
    user_key: rank.toString(16).padStart(64, '0'),
    display_name: rank === 46 ? 'Pedro' : `Jogador ${rank}`,
    is_member: rank === 2,
    is_patron: false,
    equipped_frame_key: rank === 2 ? 'member' : null,
    equipped_medal_key: null,
    total_points: 3000 - rank * 10,
    titles: 0,
    rooms_played: 9,
    families_played: 5,
    passport_complete: false,
    season_key: '2026-09-27',
    season_ends_at: '2026-10-18T03:00:00Z',
    series: rank <= 20 ? 'A' : 'B',
    ...over,
  }
}

type Answer = { data: unknown; error: { message: string } | null }
interface Server {
  passport?: () => Answer | Promise<Answer>
  series?: unknown
  /** The answer of multiplayer_pass_status; 'missing' is a server without the function. */
  pass?: unknown
  /** The season ranking of `players` rows, or a function that answers a page. */
  ranking?: number | ((args: { limit_n: number; offset_n: number; caller: string | null }) => Answer | Promise<Answer>)
}

/** The server of the screen: one answer per RPC. Returns the calls, by name. */
function server({ passport, series = seriesPayload(), pass = INACTIVE_PASS_ANSWER, ranking = 73 }: Server = {}) {
  const calls: { name: string; args: Record<string, unknown> | undefined }[] = []
  const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
    calls.push({ name, args })
    if (name === 'multiplayer_passport_status') return passport ? passport() : { data: passportRows(), error: null }
    if (name === 'multiplayer_series_table') return { data: series, error: null }
    if (name === 'multiplayer_pass_status') {
      return pass === 'missing'
        ? { data: null, error: { message: 'Could not find the function public.multiplayer_pass_status' } }
        : { data: pass, error: null }
    }
    if (name === 'multiplayer_season_ranking') {
      const page = args as { limit_n: number; offset_n: number; caller: string | null }
      if (typeof ranking === 'function') return ranking(page)
      // As the server: the rows of the page, and the caller when the page does not hold them.
      const all = Array.from({ length: ranking }, (_, index) => rankingRow(index + 1))
      const rows = all.filter((row) => row.rank > page.offset_n && row.rank <= page.offset_n + page.limit_n)
      const own = all.find((row) => row.user_id === page.caller)
      return { data: own && !rows.includes(own) ? [...rows, own] : rows, error: null }
    }
    return { data: [], error: null }
  })
  mockedGetSupabase.mockResolvedValue({ rpc } as never)
  return { rpc, calls, count: (name: string) => calls.filter((call) => call.name === name).length }
}

function mount(props: Record<string, unknown> = {}, { shell = true, rail = false, auth = account() }: { shell?: boolean; rail?: boolean; auth?: AuthValue } = {}) {
  return render(
    <AuthCtx.Provider value={auth}>
      <AppShellProvider value={shell} rail={rail}>
        <Passport onBack={noop} {...props} />
      </AppShellProvider>
    </AuthCtx.Provider>,
  )
}

// jsdom has no IntersectionObserver: the test says when the end of the list comes into view.
class Observer {
  static live: Observer[] = []
  nodes: Element[] = []
  private readonly callback: (entries: { isIntersecting: boolean; target: Element }[]) => void
  constructor(callback: (entries: { isIntersecting: boolean; target: Element }[]) => void) {
    this.callback = callback
    Observer.live.push(this)
  }
  observe(node: Element) { this.nodes.push(node) }
  unobserve() {}
  disconnect() { Observer.live = Observer.live.filter((entry) => entry !== this) }
  takeRecords() { return [] }
  fire(isIntersecting = true) { this.callback(this.nodes.map((target) => ({ isIntersecting, target }))) }
}
/**
 * The observer of the end of the list is made in an effect, which can run a task after the rows of
 * its page are in the document: a test that reads `Observer.live` right after the rows finds none
 * now and then (CI under load).
 */
const endWatched = () => waitFor(() => expect(Observer.live, 'an observer watches the end of the list').toHaveLength(1))
/** The sentinel at the end of the ranking comes into view. */
const reachEnd = async () => {
  await endWatched()
  await act(async () => { for (const observer of [...Observer.live]) observer.fire() })
}
const realObserver = globalThis.IntersectionObserver

const card = () => document.querySelector<HTMLElement>('.pass-card')!
const pageOf = (family: string) => document.querySelectorAll<HTMLElement>('.pass-stamp-page')[MULTIPLAYER_PASSPORT_COMPETITIONS.indexOf(family as never)]
const rankRows = () => [...document.querySelectorAll<HTMLElement>('.pass-rank .pass-rank-row')]
const rankNames = () => rankRows().map((row) => row.querySelector('.app-row-title')?.textContent)
const openRanking = async () => {
  fireEvent.click(screen.getByRole('tab', { name: 'Ranking' }))
  await waitFor(() => expect(rankRows().length).toBeGreaterThan(0))
}

beforeEach(async () => {
  setLang('pt')
  localStorage.clear()
  harness.sheets = []
  vi.clearAllMocks()
  Observer.live = []
  ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = Observer
  // The season 7 competitions are open and no launch lock is on, as in tests/passport-screen.test.tsx.
  await openSeason7()
  setMultiplayerCreateLockNowForTests(Date.parse(SEASON_8_DAY))
  setPassNowForTests(Date.parse(STAMPS_DAY))
})

afterEach(() => {
  cleanup()
  setPassNowForTests(null)
  setMultiplayerCreateLockNowForTests(null)
  ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = realObserver
})

describe('the Passaporte tab in a season of the stamps', () => {
  it('draws the title, the season card, the segments and the pages, in that order, with no fixed bar', async () => {
    server()
    mount()
    await screen.findByText('Série B · 3º')
    const main = document.querySelector('main')!
    expect(main.className).toBe('pass-screen app-page')
    // The only h1 of the page, as the Perfil hub draws it.
    expect(screen.getAllByRole('heading', { level: 1 }).map((node) => node.textContent)).toEqual(['Passaporte'])
    expect(main.querySelector('.app-large-title h1')).not.toBeNull()
    expect([...main.children].map((node) => node.className.split(' ')[0])).toEqual(['app-large-title', 'pass-card', 'app-seg-sticky', 'pass-panel', 'pass-panel'])

    // The card: the season and its end, the zone, the série and the place, the points, the stamps.
    const totals = passportTotals(passportRows())
    expect(card().querySelector('.pass-card-kicker')?.textContent).toBe('Temporada 4 · fecha em 8 dias')
    expect(card().querySelector('.pass-card-zone')?.textContent).toBe('▲ Acesso')
    expect(card().querySelector('.pass-card-headline')?.textContent).toBe('Série B · 3º')
    expect(card().querySelector('.pass-card-points')?.textContent).toBe('1.612 pts')
    const bar = within(card()).getByRole('progressbar', { name: 'Carimbos da temporada' })
    expect(bar.getAttribute('aria-valuenow')).toBe(String(Math.round((totals.stamps / totals.total) * 100)))
    expect(within(card()).getByText(`${totals.stamps} de ${totals.total} carimbos`)).toBeTruthy()
    expect(within(card()).getByText(`faltam ${totals.total - totals.stamps}`)).toBeTruthy()

    // The segments, Carimbos first.
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual([['Carimbos', 'true'], ['Ranking', 'false']])
    expect(document.getElementById('pass-panel-stamps')?.hidden).toBe(false)
    expect(document.getElementById('pass-panel-ranking')?.hidden).toBe(true)

    // One card for each page; none of the markup of the site, and no bar that would hold room for itself.
    expect(document.querySelectorAll('.pass-stamps .pass-stamp-page')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    for (const selector of ['.passport-screen', '.passport-hero', '.passport-page', '.passport-mobile-bar', '.passport-signin', '.passport-back', '.passport-status-card']) {
      expect(document.querySelector(selector), selector).toBeNull()
    }
  })

  it('keeps the next step of the old bar as the button of the card', async () => {
    server()
    const onMultiplayer = vi.fn()
    mount({ onMultiplayer })
    await screen.findByText('Série B · 3º')
    const next = passportNextPage(passportRows(), FREE)
    const step = within(card()).getByRole('button', { name: `Próximo carimbo: ${passportCompetitionLabel(next!.family)} →` })
    expect(step.className).toBe('pass-card-step')
    // The only button of the card.
    expect(within(card()).getAllByRole('button')).toEqual([step])
    fireEvent.click(step)
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
  })

  it('draws a page as a card: the three stamps, its state, and the mark of the tier that creates its room', async () => {
    server()
    mount()
    await screen.findByText('Série B · 3º')
    const stampsOf = (family: string) => [...pageOf(family).querySelectorAll('.pass-stamp')].map((stamp) => stamp.classList.contains('is-on'))
    expect(stampsOf('worldcup')).toEqual([true, true, true])
    expect(stampsOf('worldcup2026')).toEqual([true, false, false])
    expect(stampsOf('champions')).toEqual([true, true, false])
    expect([...pageOf('worldcup').querySelectorAll('.pass-stamp')].map((stamp) => stamp.textContent)).toEqual(['N', 'E', '★'])
    expect(pageOf('worldcup').classList.contains('is-mastered')).toBe(true)
    expect(pageOf('worldcup').querySelector('.pass-stamp-status')?.textContent).toBe('carimbada · 410 pts')
    expect(pageOf('worldcup2026').querySelector('.pass-stamp-status')?.textContent).toBe('falta Enciclopédia')
    expect(pageOf('euro').querySelector('.pass-stamp-status')?.textContent).toBe('ainda não jogada')
    expect(pageOf('worldcup').querySelector('.pass-stamp-title')?.textContent).toBe(passportCompetitionLabel('worldcup'))
    // The page number, and what a season of the stamps says of a page outside the bonus.
    expect(pageOf('worldcup').querySelector('.pass-stamp-kicker')?.textContent).toBe('01')
    expect(pageOf('weekend').querySelector('.pass-stamp-kicker')?.textContent).toContain('fora do bônus')

    // A member competition for a free player: dashed, with the pill, and the legend under the grid.
    const locked = MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family, FREE) === 'member')
    expect(locked.length).toBeGreaterThan(0)
    for (const family of MULTIPLAYER_PASSPORT_COMPETITIONS) {
      const perk = passportPagePerk(family, FREE)
      expect(pageOf(family).classList.contains('is-locked'), family).toBe(perk !== null)
      expect(pageOf(family).querySelector('.app-pill.is-member')?.textContent ?? null, family).toBe(perk === 'member' ? '★ membro' : null)
    }
    expect(screen.getByText('Competição de membro: só membro cria a sala. Pelo convite de um amigo, você entra grátis.').className).toBe('pass-legend')

    // The card is one button; its state is its description.
    const open = within(pageOf('worldcup2026')).getByRole('button', { name: `Ver os carimbos de ${passportCompetitionLabel('worldcup2026')}` })
    expect(document.getElementById(open.getAttribute('aria-describedby')!)?.textContent).toBe('falta Enciclopédia')
    expect(pageOf('worldcup2026').querySelectorAll('button')).toHaveLength(1)
  })

  it('opens the detail of a page in the sheet, and plays from there through the gates of the page', async () => {
    server()
    const onMultiplayer = vi.fn()
    const onUpsell = vi.fn()
    mount({ onMultiplayer, onUpsell })
    await screen.findByText('Série B · 3º')
    fireEvent.click(within(pageOf('worldcup2026')).getByRole('button'))
    const dialog = await screen.findByRole('dialog', { name: passportCompetitionLabel('worldcup2026') })
    expect(dialog.classList.contains('passport-stamp-sheet')).toBe(true)
    expect(harness.sheets).toEqual([['stamp_detail', 'passport']])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jogar esta competição →' }))
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()

    // A member competition sends a free player to the member offer, never to the lobby.
    const family = MULTIPLAYER_PASSPORT_COMPETITIONS.find((entry) => passportPagePerk(entry, FREE) === 'member') as string
    fireEvent.click(within(pageOf(family)).getByRole('button'))
    const locked = await screen.findByRole('dialog', { name: passportCompetitionLabel(family) })
    fireEvent.click(within(locked).getByRole('button', { name: '★ Jogar esta competição' }))
    expect(onUpsell).toHaveBeenCalledTimes(1)
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
  })

  it('keeps the season reward with its frame and the one member call after the pages', async () => {
    server()
    const onUpsell = vi.fn()
    mount({ onUpsell })
    await screen.findByText('Série B · 3º')
    const panel = document.getElementById('pass-panel-stamps')!
    const prize = panel.querySelector<HTMLElement>('.passport-prize')!
    expect(prize.compareDocumentPosition(panel.querySelector('.pass-stamps')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    expect(prize.querySelector('.passport-prize-frame.player-actions-profile-frame.has-equipped-frame')).not.toBeNull()
    expect(within(prize).getByRole('heading', { name: 'Prêmio: moldura da Série B' })).toBeTruthy()
    const unlock = panel.querySelectorAll('.passport-unlock')
    expect(unlock).toHaveLength(1)
    fireEvent.click(unlock[0])
    expect(onUpsell).toHaveBeenCalledTimes(1)
    expect(onUpsell.mock.calls[0][0]).toBe(PASSPORT_UPSELL_SURFACE)
    // A member has no call.
    cleanup()
    server()
    mount({}, { auth: account({ paid: true }) })
    await screen.findByText('Série B · 3º')
    expect(document.querySelector('.passport-unlock')).toBeNull()
  })

  it('keeps the long explanation out of the page, one tap away', async () => {
    server()
    mount()
    await screen.findByText('Série B · 3º')
    const lead = /Cada competição tem seu próprio passaporte\. Jogue Normal, Enciclopédia e Estrelas para ganhar os três carimbos\./
    expect(screen.queryByText(lead)).toBeNull()
    // The card keeps to the season: the explanation is the last row of Carimbos.
    expect(within(card()).queryByRole('button', { name: /Como funciona/ })).toBeNull()
    const row = document.querySelector<HTMLElement>('.pass-how .app-row')!
    expect(row.compareDocumentPosition(document.querySelector('.passport-prize')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    fireEvent.click(row)
    const dialog = await screen.findByRole('dialog', { name: 'Como funciona' })
    expect(within(dialog).getByText(lead).textContent).toContain('seus pontos da temporada recebem ×1,10')
    expect(dialog.querySelector('.passport-trail')).toBeNull()
    expect(harness.sheets).toEqual([['passport_info', 'passport']])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('falls back to the passport alone when the player has no standing yet', async () => {
    // No série table and a server without the miles: the stamps alone.
    server({ series: null, pass: 'missing' })
    mount()
    const totals = passportTotals(passportRows())
    await screen.findByText(`${totals.stamps} de ${totals.total} carimbos`)
    expect(card().querySelector('.pass-card-headline')?.textContent).toBe('Seu passaporte')
    expect(card().querySelector('.pass-card-points')).toBeNull()
    expect(card().querySelector('.pass-card-zone')).toBeNull()
    // The end of the season comes from the stamps.
    expect(card().querySelector('.pass-card-kicker')?.textContent).toBe('Passaporte da temporada · fecha em 8 dias')
    // A player in the table without points: the série, and no place.
    cleanup()
    server({ series: seriesPayload({ series: 'D', caller: { series: 'D', position: null, total_points: 0, zone: null, movement: null, previous_series: null }, rows: [] }) })
    mount()
    await screen.findByText('Série D')
    expect(card().querySelector('.pass-card-points')?.textContent).toBe('sem pontos ainda')
    expect(card().querySelector('.pass-card-zone')).toBeNull()
  })
})

describe('the Passaporte tab in a season of the miles', () => {
  beforeEach(() => { setPassNowForTests(Date.parse(SEASON_7_DAY)) })

  const milesServer = (over: Server = {}) => server({ series: SEASON_7_SERIES, pass: ACTIVE_PASS_ANSWER, passport: () => ({ data: passportRows(STAMPS, '2026-12-21T03:00:00Z'), error: null }), ...over })

  it('carries the level, its bar, the trail and the next milestone in the season card', async () => {
    milesServer()
    mount()
    await screen.findByText('Nível 16')
    expect(card().querySelector('.pass-card-kicker')?.textContent).toBe('Temporada 7 · fecha em 15 dias')
    expect(card().querySelector('.pass-card-headline')?.textContent).toBe('Série B · 3º')
    expect(card().querySelector('.pass-card-rank')?.textContent).toContain('Viajante ×1,02')
    // The bar and the two lines of PassportMilesStatus, the component of the site.
    const bar = within(card()).getByRole('progressbar', { name: 'Progresso para o nível 17' })
    expect(bar.classList.contains('passport-miles-bar')).toBe(true)
    expect(within(card()).getByText('440 milhas')).toBeTruthy()
    expect(within(card()).getByText('faltam 40 para o nível 17')).toBeTruthy()
    // The trail: one leg for each mark, the first one reached, the second one under way.
    const legs = [...within(card()).getByRole('list', { name: 'Trilha da temporada' }).querySelectorAll('.pass-card-leg')]
    expect(legs.map((leg) => leg.querySelector('.pass-card-leg-name')?.textContent)).toEqual(['✓ Viajante', 'Explorador', 'Embaixador'])
    expect(legs.map((leg) => leg.querySelector('.pass-card-leg-level')?.textContent)).toEqual(['Nível 10', 'Nível 20', 'Nível 30'])
    expect(legs.map((leg) => leg.classList.contains('is-reached'))).toEqual([true, false, false])
    expect(legs.map((leg) => leg.querySelector<HTMLElement>('.pass-card-leg-bar i')?.style.width)).toEqual(['100%', '60%', '0%'])
    // The next milestone, the week goal and the seal.
    expect(card().querySelector('.pass-card-next')?.textContent).toBe('Próximo marco Faltam 160 milhas para o nível 20 (×1,05)')
    expect(within(card()).getByText(/Meta da semana 100\/100/).textContent).toContain('✓')
    expect(within(card()).getByText('Selo 5/12')).toBeTruthy()
    // The stamps moved to the head of the pages; a page says when it counts for the seal.
    const totals = passportTotals(passportRows())
    expect(screen.getByText(`${totals.stamps} de ${totals.total} carimbos`).classList.contains('pass-stamps-note')).toBe(true)
    expect(pageOf('euro').querySelector('.pass-stamp-kicker')?.textContent).toContain('vale o selo')
    expect(pageOf('weekend').querySelector('.pass-stamp-kicker')?.textContent).not.toContain('bônus')
    // The step of the old bar, with the miles it is worth.
    expect(within(card()).getByRole('button', { name: /^(Competição nova|Estilo novo): .+ · \+\d+ →$/ })).toBeTruthy()
  })

  it('opens the trail of 30 levels, the goals and the rule in a sheet', async () => {
    milesServer()
    mount()
    await screen.findByText('Nível 16')
    for (const selector of ['.passport-trail', '.passport-goals', '.passport-rules', '.passport-lead']) {
      expect(document.querySelector(selector), selector).toBeNull()
    }
    // The button beside the level is named by the text it shows (a voice command says what is on screen).
    const trail = within(card()).getByRole('button', { name: 'Trilha e metas' })
    expect(trail.textContent).toBe('Trilha e metas ›')
    expect(trail.getAttribute('aria-label')).toBeNull()
    fireEvent.click(trail)
    const dialog = await screen.findByRole('dialog', { name: 'Trilha, metas e regras' })
    expect(dialog.querySelectorAll('.passport-trail .passport-leg')).toHaveLength(3)
    expect(dialog.querySelectorAll('.passport-trail .passport-leg-frame.player-actions-profile-frame')).toHaveLength(3)
    expect(dialog.querySelectorAll('.passport-goals .passport-goal')).toHaveLength(2)
    expect(dialog.querySelectorAll('.passport-rules .passport-rule').length).toBeGreaterThan(3)
    expect(within(dialog).getByText(/Toda sala válida rende milhas/).textContent).toContain('Competição nova vale mais')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names the seal as the milestone at the last level, and says when it is done', async () => {
    const top = { ...ACTIVE_PASS_ANSWER, miles: 1530, level: 30, level_miles: 1200, next_level_miles: null, bonus: 1.1 }
    const level = () => document.querySelector('.pass-card-rank strong')?.textContent
    milesServer({ pass: top })
    mount()
    await waitFor(() => expect(level()).toBe('Nível 30'))
    expect(card().querySelector('.pass-card-next')?.textContent).toBe('Próximo marco Passaporte completo · 5/12')
    expect(within(card()).getByText('nível máximo')).toBeTruthy()
    cleanup()
    milesServer({ pass: { ...top, required_played: 12, all_competitions: true } })
    mount()
    await waitFor(() => expect(level()).toBe('Nível 30'))
    expect(card().querySelector('.pass-card-next')?.textContent).toBe('Próximo marco nível máximo e Passaporte completo')
    expect(within(card()).getByText('★ Passaporte completo')).toBeTruthy()
  })

  it('goes on past level 30 with a server of the levels after it (0265)', async () => {
    const level = () => document.querySelector('.pass-card-rank strong')?.textContent
    milesServer({ pass: levelsPassAnswer(2235) })
    mount()
    await waitFor(() => expect(level()).toBe('Nível 38'))
    // The tier and the bonus stay the ones of level 30.
    expect(card().querySelector('.pass-card-rank span')?.textContent).toBe('Embaixador ×1,10')
    expect(within(card()).getByText('faltam 45 para o nível 39')).toBeTruthy()
    expect(within(card()).queryByText('nível máximo')).toBeNull()
    expect(card().querySelector('.pass-card-next')?.textContent).toBe('Próximo marco Faltam 165 milhas para o nível 40')
    // Past 30 the short trail of the card shows the legs after 30.
    expect([...card().querySelectorAll('.pass-card-leg')].map((leg) => [leg.querySelector('.pass-card-leg-name')?.textContent, leg.querySelector('.pass-card-leg-level')?.textContent]))
      .toEqual([['Nível 40', '2.400 milhas'], ['Nível 50', '4.400 milhas'], ['Nível 60', '7.400 milhas']])
    fireEvent.click(within(card()).getByRole('button', { name: 'Trilha e metas' }))
    const dialog = await screen.findByRole('dialog', { name: 'Trilha, metas e regras' })
    expect(dialog.querySelectorAll('.passport-trail .passport-leg')).toHaveLength(6)
    // Three frames, those of 10, 20 and 30: the levels after 30 give none.
    expect(dialog.querySelectorAll('.passport-trail .passport-leg-frame')).toHaveLength(3)
    expect(dialog.querySelector('.passport-trail .passport-section-note')?.textContent).toBe('Nível 38 de 60')
    // The sheet is 560px wide on a desktop too: its legs stack at every width, ten steps a row, while
    // the trail of the page keeps three legs side by side from 861px.
    const stylesheets = ['../src/screens/Passport.css', '../src/screens/PassportApp.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
    const legs = dialog.querySelector('.passport-trail-legs') as HTMLElement
    const page = document.createElement('div')
    page.className = 'passport-trail-legs'
    document.body.append(page)
    for (const width of [390, 640, 641, 860, 861, 1024, 1280, 1440]) {
      const css = createCssResolver(stylesheets, { width })
      expect(css.winners(legs).get('grid-template-columns')?.value, `sheet at ${width}px`).toBe('minmax(0, 1fr)')
      // The gap stays the one of the page at that width.
      expect(css.winners(legs).get('gap')?.value, `sheet gap at ${width}px`).toBe(css.winners(page).get('gap')?.value)
      expect(css.winners(dialog.querySelector('.passport-leg-steps') as HTMLElement).get('grid-template-columns')?.value).toBe('repeat(10, minmax(0, 1fr))')
      expect(css.winners(page).get('grid-template-columns')?.value, `page at ${width}px`).toBe(width > 860 ? 'repeat(3, minmax(0, 1fr))' : 'minmax(0, 1fr)')
    }
    page.remove()
    cleanup()

    // Under 30 the card keeps the three marks of the bonus.
    milesServer({ pass: levelsPassAnswer(440) })
    mount()
    await waitFor(() => expect(level()).toBe('Nível 16'))
    expect([...card().querySelectorAll('.pass-card-leg-name')].map((name) => name.textContent)).toEqual(['✓ Viajante', 'Explorador', 'Embaixador'])
    cleanup()

    // At level 60 with the seal: the top.
    milesServer({ pass: levelsPassAnswer(7400, { required_played: 12, all_competitions: true }) })
    mount()
    await waitFor(() => expect(level()).toBe('Nível 60'))
    expect(within(card()).getByText('nível máximo')).toBeTruthy()
    expect(card().querySelector('.pass-card-next')?.textContent).toBe('Próximo marco nível máximo e Passaporte completo')
  })

  it('shows the série alone when the miles do not come, and never the stamps first', async () => {
    // The stamps and the série answer at once; the miles answer later.
    let answer!: (value: Answer) => void
    const late = new Promise<Answer>((done) => { answer = done })
    const rpc = vi.fn(async (name: string) => {
      if (name === 'multiplayer_passport_status') return { data: passportRows(STAMPS, '2026-12-21T03:00:00Z'), error: null }
      if (name === 'multiplayer_series_table') return { data: SEASON_7_SERIES, error: null }
      if (name === 'multiplayer_pass_status') return late
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    mount()
    await waitFor(() => expect(rpc.mock.calls.map((call) => call[0])).toContain('multiplayer_series_table'))
    await act(async () => { await Promise.resolve() })
    // The card holds its place until the three answers are in.
    expect(document.querySelector('.pass-card')).toBeNull()
    expect(document.querySelector('.pass-card-sk')).not.toBeNull()
    await act(async () => { answer({ data: null, error: { message: 'timeout' } }) })
    await screen.findByText('Série B · 3º')
    expect(card().querySelector('.pass-card-miles')).toBeNull()
    expect(within(card()).queryByRole('progressbar')).toBeNull()
    expect(screen.getByRole('button', { name: /Trilha, metas e regras/ }).closest('.pass-how')).not.toBeNull()
  })
})

describe('the Passaporte tab while only a Patrono creates the rooms of season 7', () => {
  // As the pages of the site mark them (tests/passport-screen.test.tsx).
  // The Libertadores is not one of them: a member creates its room in season 7 too.
  const PATRON_PAGES = ['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'sudamericana']
  const PATRON_LEGEND = 'PATRONO Competição de Patrono: só Patrono cria a sala. Pelo convite de um amigo, você entra grátis.'
  const MEMBER_LEGEND = '★ Competição de membro: só membro cria a sala. Pelo convite de um amigo, você entra grátis.'

  beforeEach(() => {
    setPassNowForTests(Date.parse(SEASON_7_DAY))
    setMultiplayerCreateLockNowForTests(Date.parse(SEASON_7_DAY))
    server({ series: SEASON_7_SERIES, pass: ACTIVE_PASS_ANSWER, passport: () => ({ data: passportRows(STAMPS, '2026-12-21T03:00:00Z'), error: null }) })
  })

  const patronMarked = () => MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => pageOf(family).querySelector('.pass-stamp-patron .member-badge.is-patron'))
  const memberMarked = () => MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => pageOf(family).querySelector('.app-pill.is-member'))
  const lockedPages = () => MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => pageOf(family).classList.contains('is-locked'))
  const legends = () => [...document.querySelectorAll('.pass-legend')].map((node) => node.textContent)
  /** Opens the detail of a page and taps its play button. */
  const play = async (family: string, name: RegExp | string) => {
    fireEvent.click(within(pageOf(family)).getByRole('button'))
    const dialog = await screen.findByRole('dialog', { name: passportCompetitionLabel(family) })
    fireEvent.click(within(dialog).getByRole('button', { name }))
  }

  it('gives a free player the mark of the Patrono on those pages, and sends their play button to the Patrono offer', async () => {
    const onUpsell = vi.fn()
    const onMultiplayer = vi.fn()
    mount({ onUpsell, onMultiplayer })
    await screen.findByText('Nível 16')
    expect(patronMarked()).toEqual(PATRON_PAGES)
    expect(PATRON_PAGES.map((family) => passportPagePerk(family, FREE))).toEqual(PATRON_PAGES.map(() => 'patron'))
    // The other member competitions keep the mark of the member; a page has one mark.
    expect(memberMarked().length).toBeGreaterThan(0)
    expect(memberMarked().filter((family) => PATRON_PAGES.includes(family))).toEqual([])
    expect(lockedPages()).toEqual(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family, FREE) !== null))
    expect(pageOf('sudamericana').querySelector('.pass-stamp-patron')?.textContent).toBe('PATRONO')
    // The Libertadores page is a member page: the mark of the member, and its offer.
    expect(passportPagePerk('libertadores', FREE)).toBe('member')
    expect(memberMarked()).toContain('libertadores')
    expect(pageOf('libertadores').querySelector('.pass-stamp-patron')).toBeNull()
    expect(legends()).toEqual([MEMBER_LEGEND, PATRON_LEGEND])

    await play('sudamericana', 'PATRONO Jogar esta competição')
    expect(onUpsell.mock.calls).toEqual([['patron_multiplayer_sudamericana']])
    expect(onMultiplayer).not.toHaveBeenCalled()
  })

  it('gives a member who is not a Patrono the same mark, and no mark of the member', async () => {
    const onUpsell = vi.fn()
    const onMultiplayer = vi.fn()
    mount({ onUpsell, onMultiplayer }, { auth: account({ paid: true }) })
    await screen.findByText('Nível 16')
    expect(patronMarked()).toEqual(PATRON_PAGES)
    expect(memberMarked()).toEqual([])
    expect(lockedPages()).toEqual(PATRON_PAGES)
    expect(legends()).toEqual([PATRON_LEGEND])
    // A membership does not create that room: the offer is the Patrono, and the lobby is not opened.
    await play('seriea', 'PATRONO Jogar esta competição')
    expect(onUpsell.mock.calls).toEqual([['patron_multiplayer_seriea']])
    expect(onMultiplayer).not.toHaveBeenCalled()
    // A page of a room the member creates goes to the lobby: the Euro, and the Libertadores too.
    await play('euro', 'Jogar esta competição →')
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
    expect(onUpsell).toHaveBeenCalledTimes(1)
    expect(passportPagePerk('libertadores', { paid: true, patron: false })).toBeNull()
    expect(pageOf('libertadores').classList.contains('is-locked')).toBe(false)
  })

  it('has no mark for a Patrono, who plays any page', async () => {
    const onUpsell = vi.fn()
    const onMultiplayer = vi.fn()
    mount({ onUpsell, onMultiplayer }, { auth: account({ paid: true, patron: true }) })
    await screen.findByText('Nível 16')
    expect(patronMarked()).toEqual([])
    expect(memberMarked()).toEqual([])
    expect(lockedPages()).toEqual([])
    expect(legends()).toEqual([])
    await play('libertadores', 'Jogar esta competição →')
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
    expect(onUpsell).not.toHaveBeenCalled()
  })

  it('drops the mark of the Patrono when the lock ends, with the member competitions as they were', async () => {
    setMultiplayerCreateLockNowForTests(Date.parse(SEASON_8_DAY))
    mount()
    await screen.findByText('Nível 16')
    expect(patronMarked()).toEqual([])
    expect(legends()).toEqual([MEMBER_LEGEND])
  })
})

describe('the states of the Passaporte tab', () => {
  it('holds the place of the card and of the pages while they load', async () => {
    server({ passport: () => new Promise<Answer>(() => {}) })
    mount()
    await waitFor(() => expect(document.querySelector('.pass-card-sk')).not.toBeNull())
    expect(document.querySelector('.pass-card')).toBeNull()
    const grid = screen.getByRole('status', { name: 'Carregando passaporte...' })
    expect(grid.classList.contains('pass-stamps')).toBe(true)
    expect(grid.querySelectorAll('.app-sk')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    expect(document.querySelector('.pass-stamp-page')).toBeNull()
    // The title and the segments are there from the first frame.
    expect(screen.getByRole('heading', { level: 1, name: 'Passaporte' })).toBeTruthy()
    expect(screen.getAllByRole('tab')).toHaveLength(2)
    // The skeleton of the card is as tall as the card of the season it will show.
    expect(document.querySelector<HTMLElement>('.pass-card-sk')?.style.height).toBe('215px')
    cleanup()
    setPassNowForTests(Date.parse(SEASON_7_DAY))
    server({ passport: () => new Promise<Answer>(() => {}) })
    mount()
    await waitFor(() => expect(document.querySelector<HTMLElement>('.pass-card-sk')?.style.height).toBe('344px'))
  })

  it('says the Passport did not load, and reads everything again on "Tentar de novo"', async () => {
    let fail = true
    const api = server({ passport: () => (fail ? { data: null, error: { message: 'boom' } } : { data: passportRows(), error: null }) })
    mount()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Passaporte indisponível agora.')
    expect(document.querySelector('.pass-stamp-page')).toBeNull()
    expect(api.count('multiplayer_passport_status')).toBe(1)
    fail = false
    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(document.querySelectorAll('.pass-stamp-page')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length))
    expect(screen.queryByRole('alert')).toBeNull()
    for (const name of ['multiplayer_passport_status', 'multiplayer_series_table', 'multiplayer_pass_status']) expect(api.count(name), name).toBe(2)
  })

  // On main a body like these made the Passport throw, which the screen showed as unavailable.
  it.each([
    ['an object', { family: 'brasileirao' }],
    ['a string', 'oops'],
    ['a list without a single page', [null, 'junk', 7, { rank: 1, user_id: null }]],
  ])('says the Passport did not load, not that it is blank, when its answer is %s', async (_case, body) => {
    server({ passport: () => ({ data: body, error: null }) })
    mount()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Passaporte indisponível agora.')
    expect(screen.queryByRole('heading', { level: 3, name: 'Passaporte em branco' })).toBeNull()
    expect(document.querySelector('.pass-stamp-page')).toBeNull()
  })

  it('says the passport is blank and where the first stamp comes from', async () => {
    server({ passport: () => ({ data: passportRows({}), error: null }) })
    const onMultiplayer = vi.fn()
    mount({ onMultiplayer })
    const title = await screen.findByRole('heading', { level: 3, name: 'Passaporte em branco' })
    const empty = title.closest('.app-empty') as HTMLElement
    expect(within(empty).getByText('Cada sala multiplayer que você termina carimba a competição: Normal, Enciclopédia e Estrelas.')).toBeTruthy()
    fireEvent.click(within(empty).getByRole('button', { name: 'Jogar uma sala' }))
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
    // One call to a room, not two: the card leaves its step to the blank page.
    expect(card().querySelector('.pass-card-step')).toBeNull()
    // The pages are still there, to say which competitions the season has.
    expect(document.querySelectorAll('.pass-stamp-page')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    expect(document.querySelector('.pass-stamp.is-on')).toBeNull()
  })

  it('has one call to sign in for a visitor: the card', async () => {
    const api = server()
    const wakeAuth = vi.fn()
    const onSignIn = vi.fn()
    mount({ onSignIn }, { auth: visitor({ wakeAuth }) })
    const signIn = screen.getByRole('button', { name: 'Entrar e carimbar →' })
    expect(signIn.closest('.pass-card.is-guest')).not.toBeNull()
    expect(screen.getAllByRole('button', { name: /Entrar|Entre/ })).toHaveLength(1)
    fireEvent.click(signIn)
    expect(wakeAuth).toHaveBeenCalledTimes(1)
    expect(onSignIn).toHaveBeenCalledTimes(1)
    // The pages of the season, with no stamp, and no skeleton: nothing of the visitor is read.
    expect(document.querySelectorAll('.pass-stamp-page')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    expect(document.querySelector('.pass-stamp.is-on')).toBeNull()
    expect(document.querySelector('.app-sk')).toBeNull()
    expect(document.querySelector('.app-empty')).toBeNull()
    await act(async () => { await Promise.resolve() })
    expect(api.calls.filter((call) => call.name.startsWith('multiplayer_'))).toEqual([])
    expect(card().querySelector('.pass-card-line')?.textContent).toContain('carimba a competição')
  })

  it('tells a visitor of the miles on a day of their first season, with the trail one tap away', async () => {
    setPassNowForTests(Date.parse(SEASON_7_DAY))
    server()
    mount({}, { auth: visitor() })
    expect(card().querySelector('.pass-card-line')?.textContent).toContain('rende milhas')
    fireEvent.click(within(card()).getByRole('button', { name: /Trilha, metas e regras/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Trilha, metas e regras' })
    expect(dialog.querySelectorAll('.passport-trail .passport-leg')).toHaveLength(3)
    expect(dialog.querySelector('.passport-goals')).toBeNull()
    expect(dialog.querySelector('.passport-rules')).not.toBeNull()
  })
})

describe('the Ranking segment of the Passaporte tab', () => {
  it('reads the season ranking when the segment first opens, a page of the Ranking screen at a time', async () => {
    const api = server()
    mount()
    await screen.findByText('Série B · 3º')
    expect(api.count('multiplayer_season_ranking')).toBe(0)
    fireEvent.click(screen.getByRole('tab', { name: 'Ranking' }))
    // The rows hold their place while the first page loads.
    expect(screen.getByRole('status', { name: 'Carregando ranking…' }).classList.contains('app-sk-rows')).toBe(true)
    await waitFor(() => expect(rankRows()).toHaveLength(OVERALL_RANKING_LIMIT))
    expect(api.calls.filter((call) => call.name === 'multiplayer_season_ranking').map((call) => call.args)).toEqual([
      { limit_n: OVERALL_RANKING_LIMIT, caller: 'me', offset_n: 0 },
    ])
    expect(document.getElementById('pass-panel-ranking')?.hidden).toBe(false)
    expect(document.getElementById('pass-panel-stamps')?.hidden).toBe(true)

    // A row: the place, the framed avatar, the name, the série, the points.
    const second = rankRows()[1]
    expect(second.querySelector('.pass-rank-place')?.textContent).toBe('2')
    expect(second.querySelector('.ranking-avatar.player-actions-profile-frame.has-equipped-frame')).not.toBeNull()
    expect(second.querySelector('.app-row-title')?.textContent).toBe('Jogador 2 👑 membro')
    expect(second.querySelector('.app-row-sub')?.textContent).toBe('Série A')
    expect(second.querySelector('.pass-rank-points')?.textContent).toBe('2.980')
    expect(rankRows()[0].querySelector('.ranking-avatar.has-equipped-frame')).toBeNull()
    // The member mark of the Ranking screen, on the member alone.
    expect(rankRows().map((row) => row.querySelector('.app-row-title .member-badge')?.className ?? null)).toEqual(
      Array.from({ length: OVERALL_RANKING_LIMIT }, (_, index) => (index === 1 ? 'member-badge' : null)),
    )

    // The player is at 46, outside the page: a gap, and their row kept on screen.
    expect(document.querySelector('.pass-rank .pass-rank-note.is-gap')?.textContent).toBe('⋯')
    const own = document.querySelector<HTMLElement>('.pass-rank-own .pass-rank-row')!
    expect(own.classList.contains('is-highlight')).toBe(true)
    expect(own.querySelector('.pass-rank-place')?.textContent).toBe('46')
    expect(own.querySelector('.app-row-title')?.textContent).toBe('Pedro · você')
    expect(own.querySelector('.member-badge')).toBeNull()
    expect(rankRows().some((row) => row.classList.contains('is-highlight'))).toBe(false)

    // Back to Carimbos and to Ranking again: the list is as the player left it, with no new read.
    fireEvent.click(screen.getByRole('tab', { name: 'Carimbos' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Ranking' }))
    expect(rankRows()).toHaveLength(OVERALL_RANKING_LIMIT)
    expect(api.count('multiplayer_season_ranking')).toBe(1)
  })

  it('loads the next page when the end of the list comes into view, up to the last one', async () => {
    const api = server({ ranking: 73 })
    mount()
    await screen.findByText('Série B · 3º')
    await openRanking()
    expect(document.querySelector('.pass-rank-sentinel')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /anterior|próxima|Carregar mais/ })).toBeNull()

    await reachEnd()
    await waitFor(() => expect(rankRows()).toHaveLength(40))
    await reachEnd()
    await waitFor(() => expect(rankRows()).toHaveLength(60))
    // The player's page came: their row is in the list, highlighted, and no longer repeated.
    expect(document.querySelector('.pass-rank-own')).toBeNull()
    expect(document.querySelector('.pass-rank-note.is-gap')).toBeNull()
    expect(rankRows().filter((row) => row.classList.contains('is-highlight')).map((row) => row.querySelector('.pass-rank-place')?.textContent)).toEqual(['46'])
    await reachEnd()
    await waitFor(() => expect(rankRows()).toHaveLength(73))
    expect(rankRows().map((row) => row.querySelector('.pass-rank-place')?.textContent)).toEqual(Array.from({ length: 73 }, (_, index) => String(index + 1)))
    expect(api.calls.filter((call) => call.name === 'multiplayer_season_ranking').map((call) => call.args?.offset_n)).toEqual([0, 20, 40, 60])

    // The last page was short: the end, no sentinel, no observer, no more reads.
    expect(screen.getByText('Fim do ranking')).toBeTruthy()
    expect(document.querySelector('.pass-rank-sentinel')).toBeNull()
    expect(Observer.live).toHaveLength(0)
  })

  it('asks for one page at a time, and says so while it loads', async () => {
    let release!: () => void
    const gate = new Promise<void>((done) => { release = done })
    const page = (offset: number) => Array.from({ length: OVERALL_RANKING_LIMIT }, (_, index) => rankingRow(offset + index + 1))
    const api = server({ ranking: async ({ offset_n }) => {
      if (offset_n > 0) await gate
      return { data: page(offset_n), error: null }
    } })
    mount()
    await screen.findByText('Série B · 3º')
    await openRanking()
    // Two reports of the end in one tick (a fast scroll): one read.
    await endWatched()
    const [first] = Observer.live
    await act(async () => { first.fire(); first.fire() })
    expect(screen.getByRole('status').textContent).toBe('Carregando mais…')
    // The end is still in view: no second read of the same page.
    expect(Observer.live).toHaveLength(0)
    expect(document.querySelector('.pass-rank-sentinel')).toBeNull()
    expect(api.count('multiplayer_season_ranking')).toBe(2)
    await act(async () => { release() })
    await waitFor(() => expect(rankRows()).toHaveLength(40))
    expect(screen.queryByText('Carregando mais…')).toBeNull()
    // A new observer watches the new end: not the one of the first page.
    await endWatched()
    expect(Observer.live[0]).not.toBe(first)
  })

  it('lists a player once when the ranking moves between two pages', async () => {
    // Between the two reads "Jogador 20" fell to 21 and "Jogador 21" rose to 20.
    server({ ranking: ({ offset_n }) => ({
      data: offset_n === 0
        ? Array.from({ length: 20 }, (_, index) => rankingRow(index + 1))
        : [rankingRow(20, { rank: 21 }), ...Array.from({ length: 19 }, (_, index) => rankingRow(index + 22))],
      error: null,
    }) })
    mount()
    await screen.findByText('Série B · 3º')
    await openRanking()
    await reachEnd()
    await waitFor(() => expect(rankRows()).toHaveLength(39))
    const names = rankNames()
    expect(new Set(names).size).toBe(names.length)
    expect(names.filter((name) => name === 'Jogador 20')).toHaveLength(1)
    // Where the list first had them.
    expect(names.indexOf('Jogador 20')).toBe(19)
  })

  it('says a page did not load and loads it on "Tentar de novo", keeping the rows it has', async () => {
    let fail = true
    const api = server({ ranking: ({ offset_n }) => (offset_n === 20 && fail
      ? { data: null, error: { message: 'boom' } }
      : { data: Array.from({ length: offset_n === 20 ? 5 : 20 }, (_, index) => rankingRow(offset_n + index + 1)), error: null }) })
    mount()
    await screen.findByText('Série B · 3º')
    await openRanking()
    await reachEnd()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Não deu para carregar mais.')
    expect(rankRows()).toHaveLength(20)
    // No retry by itself.
    expect(document.querySelector('.pass-rank-sentinel')).toBeNull()
    fail = false
    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(rankRows()).toHaveLength(25))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(api.calls.filter((call) => call.name === 'multiplayer_season_ranking').map((call) => call.args?.offset_n)).toEqual([0, 20, 20])
    expect(screen.getByText('Fim do ranking')).toBeTruthy()
  })

  it('says the ranking did not load, with the way to read it again', async () => {
    let fail = true
    server({ ranking: () => (fail ? { data: null, error: { message: 'boom' } } : { data: [rankingRow(1), rankingRow(2)], error: null }) })
    mount()
    await screen.findByText('Série B · 3º')
    fireEvent.click(screen.getByRole('tab', { name: 'Ranking' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Ranking indisponível agora.')
    fail = false
    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(rankRows()).toHaveLength(2))
    expect(screen.getByText('Fim do ranking')).toBeTruthy()
  })

  it('says nobody is ranked yet in an empty season', async () => {
    server({ ranking: 0 })
    mount()
    await screen.findByText('Série B · 3º')
    fireEvent.click(screen.getByRole('tab', { name: 'Ranking' }))
    expect(await screen.findByText('Ninguém entrou no ranking ainda.')).toBeTruthy()
    expect(document.querySelector('.pass-rank')).toBeNull()
  })

  it('gives the empty ranking its way out: "Jogar uma sala" goes to Multi', async () => {
    server({ ranking: 0 })
    const onMultiplayer = vi.fn()
    mount({ onMultiplayer })
    await screen.findByText('Série B · 3º')
    fireEvent.click(screen.getByRole('tab', { name: 'Ranking' }))
    const empty = (await screen.findByText('Ninguém entrou no ranking ainda.')).closest<HTMLElement>('.app-empty')!
    expect(empty.closest('#pass-panel-ranking')).not.toBeNull()
    fireEvent.click(within(empty).getByRole('button', { name: 'Jogar uma sala' }))
    expect(onMultiplayer).toHaveBeenCalledOnce()
  })

  it('opens the profile of a player from their row, and the Ranking screen for the other boards', async () => {
    server()
    const onOpenProfile = vi.fn()
    const onRanking = vi.fn()
    mount({ onOpenProfile, onRanking })
    await screen.findByText('Série B · 3º')
    await openRanking()
    expect(rankRows()[2].tagName).toBe('BUTTON')
    fireEvent.click(rankRows()[2])
    expect(onOpenProfile.mock.calls).toEqual([[(3).toString(16).padStart(64, '0')]])
    fireEvent.click(screen.getByRole('button', { name: /Ranking completo/ }))
    expect(onRanking).toHaveBeenCalledTimes(1)
    // Without the handlers a row is not a button and the link is not drawn.
    cleanup()
    server()
    mount()
    await screen.findByText('Série B · 3º')
    await openRanking()
    expect(rankRows()[2].tagName).toBe('DIV')
    expect(screen.queryByRole('button', { name: /Ranking completo/ })).toBeNull()
  })

  it('shows the ranking to a visitor, with no row of their own', async () => {
    const api = server()
    mount({}, { auth: visitor() })
    await openRanking()
    expect(rankRows()).toHaveLength(OVERALL_RANKING_LIMIT)
    expect(document.querySelector('.pass-rank-own')).toBeNull()
    expect(api.calls.filter((call) => call.name.startsWith('multiplayer_')).map((call) => [call.name, call.args?.caller])).toEqual([['multiplayer_season_ranking', null]])
  })

  it('shows the Passport level of a row in a season of the miles', async () => {
    setPassNowForTests(Date.parse(SEASON_7_DAY))
    server({
      series: SEASON_7_SERIES,
      pass: ACTIVE_PASS_ANSWER,
      ranking: () => ({ data: [rankingRow(1, { passport_level: 23, passport_all_competitions: true }), rankingRow(2, { passport_level: 0 })], error: null }),
    })
    mount()
    await screen.findByText('Nível 16')
    await openRanking()
    expect(rankRows().map((row) => row.querySelector('.app-row-sub')?.textContent)).toEqual(['Série A · Nv 23 ★', 'Série A'])
  })

  it('marks a member and a Patrono beside their name, as the Ranking screen does, in the list and in the row of the player', async () => {
    const rows = [
      rankingRow(1, { is_member: true, is_patron: true }),
      rankingRow(2, { is_member: true }),
      rankingRow(3, { is_member: false }),
      // A row from before the Patrono column.
      rankingRow(4, { is_member: true, is_patron: undefined }),
    ]
    const marks = () => rankRows().map((row) => {
      const badge = row.querySelector('.app-row-title .member-badge')
      return badge ? [badge.className, badge.textContent] : null
    })
    server({ ranking: () => ({ data: [...rows, rankingRow(46, { is_member: true, is_patron: true })], error: null }) })
    mount({ onOpenProfile: noop })
    await screen.findByText('Série B · 3º')
    await openRanking()
    expect(marks()).toEqual([
      ['member-badge is-patron patron-badge', '💠 PATRONO'],
      ['member-badge', '👑 membro'],
      null,
      ['member-badge', '👑 membro'],
    ])
    // The mark comes after the name and a space, so the row reads "Jogador 1 💠 PATRONO".
    expect(rankNames()).toEqual(['Jogador 1 💠 PATRONO', 'Jogador 2 👑 membro', 'Jogador 3', 'Jogador 4 👑 membro'])
    expect(rankRows()[0].tagName).toBe('BUTTON')
    // The row of the player, kept under the list: the mark after "você".
    const own = document.querySelector<HTMLElement>('.pass-rank-own .pass-rank-row')!
    expect(own.querySelector('.app-row-title')?.textContent).toBe('Pedro · você 💠 PATRONO')
    expect([...own.querySelector('.app-row-title')!.children].map((node) => node.className)).toEqual(['pass-rank-you', 'member-badge is-patron patron-badge'])

    setLang('en')
    cleanup()
    server({ ranking: () => ({ data: rows, error: null }) })
    mount()
    await openRanking()
    expect(marks().map((mark) => mark?.[1] ?? null)).toEqual(['💠 PATRON', '👑 member', null, '👑 member'])
  })

  it('offers a button for the next page where the browser has no observer', async () => {
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = undefined
    server()
    mount()
    await screen.findByText('Série B · 3º')
    await openRanking()
    fireEvent.click(screen.getByRole('button', { name: 'Carregar mais' }))
    await waitFor(() => expect(rankRows()).toHaveLength(40))
  })
})

describe('the Passport outside the shell', () => {
  it('keeps the screen of the site with the shell off', async () => {
    const api = server()
    mount({ onOpenProfile: noop, onRanking: noop }, { shell: false })
    const totals = passportTotals(passportRows())
    await screen.findByRole('heading', { level: 1, name: `${totals.stamps} de ${totals.total} carimbos` })
    for (const selector of ['.passport-screen', '.passport-hero', '.passport-status-card', '.passport-pages', '.passport-prize', '.passport-mobile-bar .passport-next']) {
      expect(document.querySelector(selector), selector).not.toBeNull()
    }
    expect(document.querySelectorAll('.passport-page')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    expect(document.querySelector('.passport-lead')?.textContent).toContain('Cada competição tem seu próprio passaporte.')
    // Nothing of the tab: no class of its stylesheet, no segments, no ranking read.
    expect(document.querySelector('[class*="pass-"]:not([class*="passport-"])')).toBeNull()
    expect(document.querySelector('.app-page, .app-large-title, .app-seg, .app-row, .app-sk')).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(api.count('multiplayer_season_ranking')).toBe(0)
    // No detail: a page is not a button, and its play button goes to the lobby.
    expect(screen.queryByRole('button', { name: /Ver os carimbos de/ })).toBeNull()
  })

  it('keeps the two calls to sign in of the site for a visitor', () => {
    server()
    mount({}, { shell: false, auth: visitor() })
    expect(screen.getByRole('button', { name: 'Entre para abrir seu passaporte' }).className).toContain('passport-signin')
    expect(screen.getByRole('button', { name: 'Entrar e carimbar →' }).className).toContain('passport-next')
  })
})

describe('the end of the season on the card', () => {
  const end = '2026-10-18T03:00:00Z'
  it.each([
    // The days are counted to the last day of play, 17 October in Brasília.
    ['2026-10-09T15:00:00.000Z', 'fecha em 8 dias'],
    ['2026-10-15T02:59:59.000Z', 'fecha em 3 dias'],
    ['2026-10-15T03:00:00.000Z', 'fecha em 2 dias'],
    ['2026-10-16T02:59:59.000Z', 'fecha em 2 dias'],
    // The day before the last one.
    ['2026-10-16T03:00:00.000Z', 'fecha amanhã'],
    ['2026-10-17T02:59:59.000Z', 'fecha amanhã'],
    // The last day of play.
    ['2026-10-17T03:00:00.000Z', 'fecha hoje'],
    ['2026-10-18T02:59:59.000Z', 'fecha hoje'],
  ])('at %s says "%s"', (now, label) => {
    expect(passportSeasonClosesLabel(end, Date.parse(now))).toBe(label)
  })

  it('counts down a day at a time, with no day skipped or said twice', () => {
    // Noon in Brasília of each of the last twelve days of the season.
    const noon = (daysBeforeLast: number) => Date.parse('2026-10-17T15:00:00.000Z') - daysBeforeLast * 24 * 60 * 60 * 1000
    expect(Array.from({ length: 12 }, (_, index) => passportSeasonClosesLabel(end, noon(11 - index)))).toEqual([
      ...[11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((days) => `fecha em ${days} dias`),
      'fecha amanhã',
      'fecha hoje',
    ])
  })

  it('says nothing after the end, or without one', () => {
    expect(passportSeasonClosesLabel(end, Date.parse(end))).toBeNull()
    expect(passportSeasonClosesLabel(null, Date.now())).toBeNull()
    expect(passportSeasonClosesLabel('soon', Date.now())).toBeNull()
  })

  it('is written in the three languages', () => {
    const now = Date.parse('2026-10-09T15:00:00.000Z')
    const eve = Date.parse('2026-10-16T15:00:00.000Z')
    const lastDay = Date.parse('2026-10-17T15:00:00.000Z')
    setLang('en')
    expect([now, eve, lastDay].map((moment) => passportSeasonClosesLabel(end, moment))).toEqual(['closes in 8 days', 'closes tomorrow', 'closes today'])
    setLang('es')
    expect([now, eve, lastDay].map((moment) => passportSeasonClosesLabel(end, moment))).toEqual(['cierra en 8 días', 'cierra mañana', 'cierra hoy'])
  })
})

describe('the stylesheet of the Passaporte tab', () => {
  const css = readFileSync(resolve(__dirname, '../src/screens/PassportApp.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = [...css.matchAll(/(^|[{}])\s*([^{}@]+?)\s*\{/g)].flatMap((match) => match[2].split(',').map((selector) => selector.trim())).filter(Boolean)

  it('styles only what the tab renders: every rule hangs on a class of its own', () => {
    expect(selectors.length).toBeGreaterThan(40)
    for (const selector of selectors) {
      expect(/\.pass-(?!level-chip)[a-z]/.test(selector), selector).toBe(true)
    }
  })

  it('has no attribute selector, no blur and no transition but transform', () => {
    // The theme of the page is the one attribute a rule may read (REPLAY_KEPT_ATTRIBUTES of src/posthog.ts).
    expect(css.replaceAll(":root[data-theme='dark']", ':root')).not.toMatch(/\[[a-z-]+[=\]]/)
    expect(css).not.toMatch(/backdrop-filter|filter:\s*blur/)
    for (const match of css.matchAll(/transition:\s*([^;]+);/g)) expect(match[1]).toMatch(/^(none|(transform|opacity)\b[^,]*(,\s*(transform|opacity)\b[^,]*)*)$/)
    // A hard shadow has no blur radius: "x y 0 colour", or one of the kit.
    for (const match of css.matchAll(/box-shadow:\s*([^;]+);/g)) expect(match[1]).toMatch(/^(none|var\(--app-press(-in)?\)|-?\d+px -?\d+px 0 .+)$/)
  })

  it('lets a long place widen its box, so its digits never run under the avatar', () => {
    const body = css.match(/\.pass-rank-place\s*\{([^}]*)\}/)?.[1] ?? ''
    const declared = Object.fromEntries(body.split(';').map((line) => line.split(':').map((part) => part.trim())).filter((parts) => parts.length === 2))
    // The room of the short places of the list is a floor: "12.345" is wider than it at any font size.
    expect(declared).toMatchObject({ flex: 'none', 'min-width': '30px' })
    for (const property of ['width', 'max-width', 'overflow']) expect(declared, property).not.toHaveProperty(property)
  })

  it('leaves the room of the old fixed bar to the page: the bar is not rendered in the tab', async () => {
    const shell = readFileSync(resolve(__dirname, '../src/components/appShell/AppShell.css'), 'utf8')
    // The rule that holds 124px under the page asks for the bar itself.
    expect(shell).toContain('.app.has-app-tabbar:has(.passport-mobile-bar, .ranking-mobile-bar, .club-savebar)')
    server()
    mount()
    await screen.findByText('Série B · 3º')
    expect(document.querySelector('.passport-mobile-bar, .ranking-mobile-bar, .club-savebar')).toBeNull()
  })
})
