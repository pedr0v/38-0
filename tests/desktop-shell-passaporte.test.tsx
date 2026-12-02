// @vitest-environment jsdom
//
// The Passaporte tab beside the side rail of a desktop (desktop rework, D3): the head of the page,
// the season card with the miles and the stamps in a grid at the left, the ranking (the top and the
// place of the player) and the season reward at the right, and the detail of a page in a drawer. The
// segments of the phone are gone: both columns are on view. jsdom has no layout: the grid, the widths
// and the drawer are measured in a browser in the PR; here the tests read the markup, the reads, and
// the declared values of the stylesheets.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: () => {},
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackEvent: vi.fn(),
}))

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { setMultiplayerCreateLockNowForTests } from '../src/multiplayerCreateLock'
import { setPassNowForTests } from '../src/multiplayerPassLive'
import { MULTIPLAYER_PASSPORT_COMPETITIONS, passportCompetitionLabel, passportTotals } from '../src/multiplayerPassport'
import type { MultiplayerPassportRow, MultiplayerSeasonRankingRow } from '../src/overallRanking'
import { PASSPORT_RANKING_DESK_TOP, passportRankingDeskRows } from '../src/passportRankingFeed'
import { REPLAY_KEPT_ATTRIBUTES } from '../src/posthog'
import { Passport } from '../src/screens/Passport'
import { createCssResolver } from './css-computed'
import { parseRules, selectorsOf } from './css-rules'
import { ACTIVE_PASS_ANSWER, INACTIVE_PASS_ANSWER } from './pass-fixtures'
import { openSeason7, SEASON_7_DAY, SEASON_8_DAY } from './season7'

const mockedGetSupabase = vi.mocked(getSupabase)
const noop = () => {}
// Eight days before the last day of the season of the stamps below, and before the first season of the miles.
const STAMPS_DAY = '2026-10-09T15:00:00.000Z'

function account(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: 'me', email: 'me@test.local', isRegistered: true,
    paid: false, patron: false, lifetimeMember: false, lifetimePatron: false, renewsAt: null, paidUntil: null,
    provider: null, subscriptionActive: false, discordId: null, displayName: 'Pedro', displayNameChangedAt: null,
    cloudEnabled: true, wakeAuth: noop,
    signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}
const visitor = () => account({ userId: null, email: null, isRegistered: false, displayName: null })

/** [normal, encyclopedia, stars] per competition. */
const STAMPS: Record<string, [boolean, boolean, boolean]> = {
  worldcup: [true, true, true],
  worldcup2026: [true, false, false],
  champions: [true, true, false],
}

function passportRows(endsAt = '2026-10-18T03:00:00Z'): MultiplayerPassportRow[] {
  return MULTIPLAYER_PASSPORT_COMPETITIONS.map((family) => {
    const [normal, encyclopedia, stars] = STAMPS[family] ?? [false, false, false]
    const mastered = normal && encyclopedia && stars
    return {
      family, best_points: 0, second_points: 0, third_points: 0, contribution_points: mastered ? 410 : 0,
      rooms_played: family === 'worldcup' ? 7 : 0, titles: 0,
      normal_completed: normal, encyclopedia_completed: encyclopedia, stars_completed: stars,
      completed: normal || encyclopedia || stars, mastered, season_key: '2026-09-27', season_ends_at: endsAt,
    }
  })
}

function seriesPayload(over: Record<string, unknown> = {}) {
  return {
    ready: true, season_key: '2026-09-27', season_number: 4, season_ends_at: '2026-10-18T03:00:00+00:00',
    series: 'B', size: 30, promotion_spots: 4, relegation_spots: 4,
    caller: { series: 'B', position: 3, total_points: 1612, zone: 'promotion', movement: 'seeded', previous_series: null },
    rows: [{
      position: 3, user_id: 'me', user_key: null, display_name: 'Pedro', is_member: false,
      total_points: 1612, rooms_played: 12, titles: 1, zone: 'promotion', movement: 'seeded', is_caller: true,
    }],
    ...over,
  }
}
const SEASON_7_SERIES = seriesPayload({ season_key: '2026-11-30', season_number: 7, season_ends_at: '2026-12-21T03:00:00+00:00' })

/** A row of the season ranking as multiplayer_season_ranking sends it. */
function rankingRow(rank: number, own: number): MultiplayerSeasonRankingRow {
  return {
    rank,
    user_id: rank === own ? 'me' : `player-${rank}`,
    user_key: rank.toString(16).padStart(64, '0'),
    display_name: rank === own ? 'Pedro' : `Jogador ${rank}`,
    is_member: false, is_patron: false, equipped_frame_key: null, equipped_medal_key: null,
    total_points: 3000 - rank * 10, titles: 0, rooms_played: 9, families_played: 5, passport_complete: false,
    season_key: '2026-09-27', season_ends_at: '2026-10-18T03:00:00Z', series: rank <= 20 ? 'A' : 'B',
  } as unknown as MultiplayerSeasonRankingRow
}

type Answer = { data: unknown; error: { message: string } | null }
interface Server {
  passport?: () => Answer | Promise<Answer>
  series?: unknown
  pass?: unknown
  /** The ranking has `players` rows, the caller at `own`. */
  players?: number
  own?: number
  hold?: Promise<void>
}

/** The server of the screen: one answer per RPC. Returns the calls, by name. */
function server({ passport, series = seriesPayload(), pass = INACTIVE_PASS_ANSWER, players = 73, own = 46, hold }: Server = {}) {
  const calls: { name: string; args: Record<string, unknown> | undefined }[] = []
  const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
    calls.push({ name, args })
    if (hold) await hold
    if (name === 'multiplayer_passport_status') return passport ? passport() : { data: passportRows(), error: null }
    if (name === 'multiplayer_series_table') return { data: series, error: null }
    if (name === 'multiplayer_pass_status') return { data: pass, error: null }
    if (name === 'multiplayer_season_ranking') {
      const page = args as { limit_n: number; offset_n: number }
      const all = Array.from({ length: players }, (_, index) => rankingRow(index + 1, own))
      const rows = all.filter((row) => row.rank > page.offset_n && row.rank <= page.offset_n + page.limit_n)
      const mine = all.find((row) => row.user_id === 'me')
      return { data: mine && !rows.includes(mine) ? [...rows, mine] : rows, error: null }
    }
    return { data: [], error: null }
  })
  mockedGetSupabase.mockResolvedValue({ rpc } as never)
  return { calls, count: (name: string) => calls.filter((call) => call.name === name).length }
}

type Shell = 'rail' | 'phone' | 'off'

function mount(props: Record<string, unknown> = {}, shell: Shell = 'rail', auth = account()) {
  return render(
    <AuthCtx.Provider value={auth}>
      <AppShellProvider value={shell !== 'off'} rail={shell === 'rail'}>
        {/* The class App gives the page beside the rail: the stylesheets hang on it. */}
        <div className={shell === 'rail' ? 'app app-shell-on app-shell-rail' : shell === 'phone' ? 'app app-shell-on' : 'app'}>
          <Passport onBack={noop} {...props} />
        </div>
      </AppShellProvider>
    </AuthCtx.Provider>,
  )
}

// jsdom has no IntersectionObserver: the test sees whether the list asks for the end of the page.
class Observer {
  static live: Observer[] = []
  constructor() { Observer.live.push(this) }
  observe() {}
  unobserve() {}
  disconnect() { Observer.live = Observer.live.filter((entry) => entry !== this) }
  takeRecords() { return [] }
}
const realObserver = globalThis.IntersectionObserver

const page = () => document.querySelector<HTMLElement>('main.pass-screen.pass-desk')!
const cols = () => page().querySelector<HTMLElement>(':scope > .app-desk-cols')!
const rankRows = () => [...document.querySelectorAll<HTMLElement>('.pass-desk-ranking .pass-rank-row')]
const ranks = () => rankRows().map((row) => row.querySelector('.pass-rank-place')?.textContent)
const rankingLanded = () => waitFor(() => expect(rankRows().length).toBeGreaterThan(0))
const stampsLanded = () => waitFor(() => expect(document.querySelector('.pass-stamp-page.is-mastered')).not.toBeNull())

beforeEach(async () => {
  setLang('pt')
  localStorage.clear()
  vi.clearAllMocks()
  Observer.live = []
  ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = Observer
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

describe('the Passaporte tab beside the side rail', () => {
  it('draws the head of the page and two columns: the card and the stamps, the ranking and the reward', async () => {
    server()
    mount({ onRanking: noop, onOpenProfile: noop })
    await stampsLanded()
    await rankingLanded()
    const totals = passportTotals(passportRows())
    expect(page().classList.contains('app-page')).toBe(true)
    expect(page().querySelector('.app-desk-head h1')?.textContent).toBe('Passaporte')
    // The edition line: the season and its end, and the count of the stamps.
    expect([...page().querySelectorAll('.app-desk-edition > span')].map((span) => span.textContent))
      .toEqual(['Temporada 4 · fecha em 8 dias', `${totals.stamps} de ${totals.total} carimbos`])
    expect(cols().classList.contains('is-wide')).toBe(true)
    const [main, aside] = [...cols().children] as HTMLElement[]
    expect(main.classList.contains('pass-desk-main')).toBe(true)
    expect(aside.matches('aside.app-desk-aside.pass-desk-aside')).toBe(true)
    expect(aside.classList.contains('is-sticky')).toBe(false)
    // At the left: the season card, then the stamps as a grid of cards.
    const card = main.querySelector(':scope > .pass-card.is-desk') as HTMLElement
    expect([...card.children].map((child) => child.className)).toEqual(['pass-card-lead', 'pass-card-body'])
    expect(card.querySelector('.pass-card-lead .pass-card-headline')?.textContent).toBe('Série B · 3º')
    expect(card.querySelector('.pass-card-lead .pass-card-step')).not.toBeNull()
    expect(card.querySelector('.pass-card-body .pass-card-bar')).not.toBeNull()
    // The card names the season; its end is in the edition line.
    expect(card.querySelector('.pass-card-kicker')?.textContent).toBe('Temporada 4')
    const stamps = main.querySelector(':scope > .pass-desk-stamps') as HTMLElement
    expect(stamps.querySelector('h2')?.textContent).toBe('Carimbos')
    expect(stamps.querySelectorAll('ul.pass-stamps > li.pass-stamp-page')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    expect(stamps.querySelector('.pass-how')).not.toBeNull()
    // At the right: the ranking, then the season reward with the member call.
    expect(aside.querySelector('.pass-desk-ranking h2')?.textContent).toBe('Ranking')
    expect(aside.querySelector('.pass-desk-ranking + .passport-prize .passport-unlock')).not.toBeNull()
    // Nothing of the phone: no large title, no segments, no panels; nothing of the site.
    expect(document.querySelector('.app-large-title, .app-seg, .app-seg-sticky, .pass-panel, .pass-stamps-note')).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByRole('tabpanel')).toBeNull()
    expect(document.querySelector('.passport-screen, .passport-hero, .passport-pages, .passport-mobile-bar')).toBeNull()
  })

  it('lists the top 10 and the place of the player from the first page, with no other read and no next page', async () => {
    const api = server()
    const onRanking = vi.fn()
    const onOpenProfile = vi.fn()
    mount({ onRanking, onOpenProfile })
    await rankingLanded()
    expect(ranks()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '46'])
    expect(document.querySelectorAll('.pass-desk-ranking .pass-rank-note.is-gap')).toHaveLength(1)
    const own = rankRows()[10]
    expect(own.classList.contains('is-highlight')).toBe(true)
    expect(own.querySelector('.pass-rank-you')).not.toBeNull()
    // One page, and nothing watches the end of the list.
    expect(api.count('multiplayer_season_ranking')).toBe(1)
    expect(Observer.live).toHaveLength(0)
    expect(document.querySelector('.pass-rank-sentinel, .pass-rank-own, .pass-rank-more, .pass-rank-full')).toBeNull()
    // The full ranking is the link of the heading; a row opens the profile.
    fireEvent.click(within(document.querySelector('.pass-desk-ranking .app-section-head') as HTMLElement).getByRole('button', { name: 'Completo' }))
    expect(onRanking).toHaveBeenCalledTimes(1)
    fireEvent.click(rankRows()[0])
    expect(onOpenProfile).toHaveBeenCalledTimes(1)
  })

  it.each([
    [15, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '14', '15', '16'], true],
    [11, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'], false],
    [3, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'], false],
  ])('shows the rows around the player at %i when the first page holds them', async (own, expected, gap) => {
    server({ own })
    mount({ onRanking: noop })
    await rankingLanded()
    expect(ranks()).toEqual(expected)
    expect(!!document.querySelector('.pass-desk-ranking .pass-rank-note.is-gap')).toBe(gap)
    expect(rankRows().filter((row) => row.querySelector('.pass-rank-you'))).toHaveLength(1)
  })

  it('picks the rows of the column from the page it has', () => {
    const rows = Array.from({ length: 20 }, (_, index) => rankingRow(index + 1, 20))
    expect(PASSPORT_RANKING_DESK_TOP).toBe(10)
    // The player is the last row of the page: the row before and the player.
    expect(passportRankingDeskRows(rows, null, 'me').near.map((row) => row.rank)).toEqual([19, 20])
    // Outside the page: the row the server adds for the caller.
    const mine = rankingRow(300, 300)
    expect(passportRankingDeskRows(rows.slice(0, 19), mine, 'me').near).toEqual([mine])
    // A visitor: the top alone.
    expect(passportRankingDeskRows(rows, null, null)).toEqual({ top: rows.slice(0, 10), near: [] })
  })

  it('opens the detail of a page in a drawer at the right', async () => {
    server()
    mount({ onMultiplayer: noop })
    await stampsLanded()
    const label = passportCompetitionLabel('worldcup2026')
    fireEvent.click(screen.getByRole('button', { name: `Ver os carimbos de ${label}` }))
    const dialog = await screen.findByRole('dialog', { name: label })
    expect(dialog.classList.contains('passport-stamp-sheet')).toBe(true)
    expect(dialog.closest('.overlay-sheet')?.className).toBe('overlay-sheet overlay-sheet--drawer')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('carries the miles in the card of a season of the miles, and counts the stamps in the edition line', async () => {
    setPassNowForTests(Date.parse(SEASON_7_DAY))
    server({ series: SEASON_7_SERIES, pass: ACTIVE_PASS_ANSWER, passport: () => ({ data: passportRows('2026-12-21T03:00:00Z'), error: null }) })
    mount()
    await waitFor(() => expect(document.querySelector('.pass-card-body .pass-card-miles')).not.toBeNull())
    const card = document.querySelector('.pass-card.is-desk') as HTMLElement
    expect(card.querySelector('.pass-card-body .pass-card-trail')).not.toBeNull()
    expect(card.querySelector('.pass-card-lead .pass-card-step')?.textContent).toMatch(/\+\d+ →$/)
    const totals = passportTotals(passportRows())
    expect(page().querySelector('.app-desk-edition')?.textContent).toContain(`${totals.stamps} de ${totals.total} carimbos`)
    expect(page().querySelector('.app-desk-edition')?.textContent).toContain('Temporada 7')
    // The note of the phone over the grid is the edition line here.
    expect(document.querySelector('.pass-stamps-note')).toBeNull()
  })

  it('holds the place of the card and of the pages while they load, with no count in the edition line', async () => {
    let release = () => {}
    const hold = new Promise<void>((done) => { release = done })
    server({ hold })
    mount()
    const skeleton = document.querySelector('.pass-card-sk') as HTMLElement
    // Its height comes from the stylesheet of the desktop, which follows the width.
    expect(skeleton.className).toBe('app-sk pass-card-sk is-desk')
    expect(skeleton.getAttribute('style')).toBeNull()
    expect(document.querySelectorAll('.pass-stamps[role="status"] .app-sk')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    expect(page().querySelectorAll('.app-desk-edition > span')[1]?.textContent).toBe('')
    release()
    await stampsLanded()
  })

  it('gives a visitor the card that signs in, the pages and the ranking', async () => {
    const api = server()
    const onSignIn = vi.fn()
    mount({ onSignIn, onRanking: noop }, 'rail', visitor())
    expect(page().querySelector('.app-desk-edition')?.textContent).toBe('Passaporte da temporada')
    fireEvent.click(within(document.querySelector('.pass-card.is-guest') as HTMLElement).getByRole('button', { name: 'Entrar e carimbar →' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('.pass-stamp-page')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    await rankingLanded()
    expect(ranks()).toHaveLength(PASSPORT_RANKING_DESK_TOP)
    expect(api.count('multiplayer_passport_status')).toBe(0)
  })
})

describe('the Passaporte tab off the rail', () => {
  it('keeps the segments, the infinite ranking and the sheet of the phone in the shell of a phone', async () => {
    server()
    mount({ onRanking: noop }, 'phone')
    await stampsLanded()
    expect(document.querySelector('[class*="app-desk"], .pass-desk, .pass-card.is-desk, .pass-card-lead')).toBeNull()
    expect(document.querySelector('main.pass-screen .app-large-title h1')?.textContent).toBe('Passaporte')
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Carimbos', 'Ranking'])
    fireEvent.click(screen.getByRole('button', { name: `Ver os carimbos de ${passportCompetitionLabel('worldcup2026')}` }))
    const dialog = await screen.findByRole('dialog', { name: passportCompetitionLabel('worldcup2026') })
    expect(dialog.closest('.overlay-sheet')?.className).toBe('overlay-sheet overlay-sheet--modal')
  })

  it('keeps the page of the site with the shell off', async () => {
    const api = server()
    mount({}, 'off')
    await screen.findByText('Série B')
    expect(document.querySelector('main.passport-screen .passport-pages')).not.toBeNull()
    expect(document.querySelector('[class*="app-desk"], .pass-screen, [class*="pass-"]:not([class*="passport-"])')).toBeNull()
    expect(api.count('multiplayer_season_ranking')).toBe(0)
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

describe('the stylesheet of the Passaporte tab beside the rail', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
  const file = 'src/screens/PassportDesk.css'

  it('styles only the page beside the rail, and the drawer of a page there', () => {
    for (const rule of parseRules(read(file))) {
      if (rule.keyframes) continue
      for (const selector of selectorsOf(rule.selector)) {
        const scoped = selector.startsWith('.app.app-shell-rail ')
          || selector.startsWith(":root[data-theme='dark'] .app.app-shell-rail ")
          || selector.startsWith('html.app-shell-rail .overlay-sheet--drawer .overlay-sheet-panel.passport-stamp-sheet')
          || selector.startsWith('html.app-shell-rail:has(.app-rail.has-anchor-zone) .overlay-sheet--drawer .overlay-sheet-panel.passport-stamp-sheet')
        expect(scoped, `${file}: ${selector}`).toBe(true)
      }
    }
  })

  it('uses no blur, no fixed or sticky box, and only attribute selectors the session replay keeps', () => {
    const css = read(file)
    expect(css).not.toMatch(/backdrop-filter|filter:\s*blur|position:\s*(fixed|sticky)/)
    for (const [, attribute] of css.matchAll(/\[([a-z-]+)[~|^$*]?=/g)) expect(REPLAY_KEPT_ATTRIBUTES.has(attribute), attribute).toBe(true)
  })

  it('lays the pages out in four columns, three below a 1100px window, and the phone keeps its grid', async () => {
    server()
    const sheets = ['src/index.css', 'src/components/appShell/AppKit.css', 'src/components/appShell/AppDesk.css', 'src/screens/PassportApp.css', file].map(read).map(unwrapSupports)
    mount()
    await stampsLanded()
    for (const px of [1024, 1099, 1100, 1280, 1440]) {
      const css = createCssResolver(sheets, { width: px })
      const grid = document.querySelector('.pass-desk .pass-stamps') as HTMLElement
      expect(css.winners(grid).get('grid-template-columns')?.value, `grid at ${px}`).toBe(px < 1100 ? 'repeat(3, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))')
      expect(css.winners(document.querySelector('.pass-card.is-desk') as HTMLElement).get('display')?.value, `card at ${px}`).toBe('grid')
      expect(css.winners(document.querySelector('.pass-desk-aside') as HTMLElement).get('position')?.value ?? 'static', `aside at ${px}`).toBe('static')
    }
    cleanup()
    mount({}, 'phone')
    await stampsLanded()
    const css = createCssResolver(sheets, { width: 1280 })
    expect(css.winners(document.querySelector('.pass-stamps') as HTMLElement).get('grid-template-columns')?.value).toBe('repeat(auto-fill, minmax(150px, 1fr))')
    expect(css.winners(document.querySelector('.pass-card') as HTMLElement).get('display')?.value ?? 'block').toBe('block')
  })

  it('keeps the place of the loading card as tall as the card that lands, by width', () => {
    const sheets = ['src/components/appShell/AppKit.css', file].map(read).map(unwrapSupports)
    render(createElement('div', { className: 'app app-shell-on app-shell-rail' },
      createElement('main', { className: 'pass-screen app-page pass-desk' }, createElement('div', { className: 'app-sk pass-card-sk is-desk' }))))
    const skeleton = document.querySelector('.pass-card-sk') as HTMLElement
    // Measured in a browser: the card is 222px tall at 1024 and 228px from 1100 (the step on two lines).
    expect(createCssResolver(sheets, { width: 1024 }).winners(skeleton).get('height')?.value).toBe('222px')
    expect(createCssResolver(sheets, { width: 1280 }).winners(skeleton).get('height')?.value).toBe('228px')
  })
})
