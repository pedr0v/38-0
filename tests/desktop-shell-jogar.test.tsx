// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Jogar tab beside the side rail of a desktop (desktop rework, D3): the sections of the phone
// tab in two columns, under the head of the page, with the ad map of the prototype (a band in the
// first screen, the half page beside "Nova campanha", the band again at the end; no leaderboard).
// jsdom has no layout: the grid, the widths and the positions of the units are measured in a browser
// in the PR; here the tests read the markup, the units that mount, and the declared values.

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(() => null) }))

vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  loadMultiplayerSessions: () => [],
  fetchMyMultiplayerRooms: async () => ({ ok: false, rooms: [] }),
}))

const saved = vi.hoisted(() => ({ value: null as null | { teamName: string; detail: string; league: 'selecoes'; mode: 'worldcup' } }))
vi.mock('../src/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/persistence')>()),
  saveSummary: () => saved.value,
}))

// The Daily data of the Home: held, answered or failed by each test.
const board = vi.hoisted(() => ({ snapshot: null as null | (() => Promise<unknown>), rows: [] as unknown[] }))
vi.mock('../src/dailyHome', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/dailyHome')>()
  return { ...actual, loadDailyHomeSnapshot: (...args: Parameters<typeof actual.loadDailyHomeSnapshot>) => (board.snapshot ? board.snapshot() : actual.loadDailyHomeSnapshot(...args)) }
})
vi.mock('../src/dailyLeaderboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyLeaderboard')>()),
  fetchDailyChallengeLeaderboard: async () => ({ ok: true, rows: board.rows, ownRow: null }),
  fetchDailyAttemptsUsed: async () => null,
  fetchDailyDuelResult: async () => ({ ok: false }),
}))

// Where the Patrono tier sells is read from the billing of the device, which this file does not set
// up: the call of the practice-run lock shows to every account that is not a Patrono.
vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/patronOffer')>()),
  patronCallAvailable: (account: { patron?: boolean }) => !account.patron,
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
      const size = props.size && 'width' in props.size ? `${props.size.width}x${props.size.height}` : 'auto'
      React.useEffect(() => { units.mounted.push(`${props.className}:${size}`) }, [props.className, size])
      return React.createElement('div', { className: `ad-slot ${props.className ?? ''}`, 'data-size': size })
    },
  }
})

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement, type ReactElement } from 'react'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { groupForDaily, todaysChallenge } from '../src/engine/daily'
import { setLang } from '../src/i18n'
import { REPLAY_KEPT_ATTRIBUTES } from '../src/posthog'
import { Home } from '../src/screens/Home'
import { soloCompetitions } from '../src/soloCompetitions'
import { createCssResolver } from './css-computed'
import { parseRules, selectorsOf, unwrapSupports } from './css-rules'

const USER = '38000000-0000-4000-8000-000000000016'

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false,
    renewsAt: null, provider: null, subscriptionActive: false, displayName: null, displayNameChangedAt: null,
    cloudEnabled: false, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}

function handlers() {
  return {
    onStart: vi.fn(), onContinue: vi.fn(), onTrophies: vi.fn(), onMultiplayer: vi.fn(), onQuickPlay: vi.fn(),
    onFriends: vi.fn(), onRanking: vi.fn(), onDailyRanking: vi.fn(), onUpsell: vi.fn(), onSignIn: vi.fn(),
  }
}

type Shell = 'rail' | 'off' | 'phone'

function tree(shell: Shell, auth: AuthValue, props: ReturnType<typeof handlers>): ReactElement {
  return createElement(
    AppShellProvider,
    { value: shell !== 'off', rail: shell === 'rail' },
    // The class App gives the page beside the rail: the stylesheets hang on it.
    createElement('div', { className: shell === 'rail' ? 'app app-shell-on app-shell-rail' : shell === 'phone' ? 'app app-shell-on' : 'app' },
      createElement(AuthCtx.Provider, { value: auth }, createElement(Home, props))),
  )
}

function renderHome(shell: Shell, auth = authValue(), extra: Record<string, unknown> = {}) {
  const props = { ...handlers(), ...extra }
  const view = render(tree(shell, auth, props))
  return { props, ...view }
}

// The width of the window, for the `max-width` / `min-width` queries the Home reads at mount.
let media: { mockRestore: () => void } | null = null
function width(px: number) {
  media?.mockRestore()
  media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const bound = /\((max|min)-width: (\d+)px\)/.exec(query)
    return {
      matches: !!bound && (bound[1] === 'max' ? px <= Number(bound[2]) : px >= Number(bound[2])),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }
  })
}

const hero = () => document.getElementById('home-daily') as HTMLElement
const ads = () => [...document.querySelectorAll('.h1a-insert')].map((ad) => ad.className.replace(/^h1a-insert /, ''))
const today = () => todaysChallenge(groupForDaily('selecoes', 'worldcup'), Date.now())

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  saved.value = null
  board.snapshot = null
  board.rows = []
  units.mounted = []
  history.replaceState(null, '', '/')
  width(1440)
})

afterEach(() => {
  cleanup()
  media?.mockRestore()
  media = null
})

describe('the Jogar tab beside the side rail', () => {
  it('draws the head of the page and the two rows of the prototype', () => {
    renderHome('rail')
    const page = document.querySelector('.home-screen.app-page.jogar-page') as HTMLElement
    expect(page).not.toBeNull()
    // The page of the site and the chips of the phone are not there.
    expect(document.querySelector('.h1a-page, .h1a-solo-grid, .h1a-multi, .h1a-ficha, .h1a-member, .app-chips')).toBeNull()
    expect(page.querySelector('.app-desk-head h1')?.textContent).toBe('Jogar')
    const edition = page.querySelector('.app-desk-edition') as HTMLElement
    expect(edition.textContent).toContain(`edição nº ${today().number}`)
    expect(edition.textContent).toContain('elencos')
    const [top, lower] = [...page.querySelectorAll(':scope > .app-desk-cols')] as HTMLElement[]
    // "Hoje" at the left, "Com os amigos" in the column at the right.
    expect(top.classList.contains('jogar-desk-top')).toBe(true)
    expect(top.children[0].querySelector('h2')?.textContent).toBe('Hoje')
    expect(top.children[0].contains(hero())).toBe(true)
    expect(top.children[1].matches('aside.app-desk-aside')).toBe(true)
    expect(top.children[1].querySelector('h2')?.textContent).toBe('Com os amigos')
    // Then "Nova campanha" and the half page.
    expect(lower.classList.contains('jogar-desk-lower')).toBe(true)
    expect(lower.children[0].querySelector('#campeonatos h2')?.textContent).toBe('Nova campanha')
    expect(lower.children[1].querySelector('.h1a-insert.is-rail')).not.toBeNull()
    // The band sits between the two rows, and the same band closes the page, before the guides.
    expect(top.nextElementSibling?.matches('.h1a-insert.is-railBandWide')).toBe(true)
    expect(lower.nextElementSibling?.matches('.jogar-tail')).toBe(true)
    const tail = lower.nextElementSibling as HTMLElement
    expect(tail.firstElementChild?.matches('.h1a-insert.is-railBandWide.is-end')).toBe(true)
    expect(tail.querySelector('.h1a-footer-site')).not.toBeNull()
  })

  it('shows three units to a free player: the band, the half page and the band again, never the leaderboard', () => {
    renderHome('rail')
    expect(ads()).toEqual(['is-railBandWide', 'is-rail', 'is-railBandWide is-end'])
    expect(units.mounted).toEqual(['insert-home-band:970x90', 'insert-home-rail:300x600', 'insert-home-band:970x90'])
    expect(document.querySelector('.insert-home-leaderboard, .insert-home-billboard')).toBeNull()
  })

  it('asks for the 728px band below a 1240px window, and keeps the sizes of the mount on a resize', () => {
    width(1024)
    const view = renderHome('rail')
    expect(ads()).toEqual(['is-railBand', 'is-rail', 'is-railBand is-end'])
    expect(units.mounted).toEqual(['insert-home-band:728x90', 'insert-home-rail:300x600', 'insert-home-band:728x90'])
    const band = document.querySelector('.h1a-insert')
    width(1440)
    view.rerender(tree('rail', authValue(), view.props))
    expect(document.querySelector('.h1a-insert')).toBe(band)
    expect(units.mounted).toHaveLength(3)
  })

  it('shows no unit to a member, and the competitions take the width of the page', () => {
    renderHome('rail', authValue({ paid: true, isRegistered: true, userId: USER }))
    expect(ads()).toEqual([])
    expect(units.mounted).toEqual([])
    const lower = document.querySelector('.jogar-desk-lower') as HTMLElement
    expect(lower.classList.contains('is-single')).toBe(true)
    expect(lower.querySelector('.app-desk-aside')).toBeNull()
    expect(document.querySelector('.jogar-tail .h1a-member-lifetime')).not.toBeNull()
  })

  it('requests no unit for a page that was not the one of the mount: the window left the rail for good', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const view = renderHome('rail')
      expect(units.mounted).toHaveLength(3)
      width(900)
      view.rerender(tree('off', authValue(), view.props))
      expect(document.querySelector('main.h1a-page')).not.toBeNull()
      expect(ads()).toEqual([])
      // A second on the other side of 1024px: the page gives the units up until the Home mounts again.
      act(() => { vi.advanceTimersByTime(1000) })
      width(1440)
      view.rerender(tree('rail', authValue(), view.props))
      expect(document.querySelector('.jogar-desk-top')).not.toBeNull()
      expect(ads()).toEqual([])
      expect(units.mounted).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gets its units back after a window that crossed 1024px for a moment (a full-page capture, the print preview)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const view = renderHome('rail')
      width(900)
      view.rerender(tree('off', authValue(), view.props))
      // The page of the site, for that moment, asks for nothing.
      expect(ads()).toEqual([])
      expect(units.mounted).toHaveLength(3)
      act(() => { vi.advanceTimersByTime(200) })
      width(1440)
      view.rerender(tree('rail', authValue(), view.props))
      expect(ads()).toEqual(['is-railBandWide', 'is-rail', 'is-railBandWide is-end'])
      // The same three units, of the sizes of the mount, and they stay.
      expect(units.mounted.slice(3)).toEqual(units.mounted.slice(0, 3))
      act(() => { vi.advanceTimersByTime(5000) })
      expect(ads()).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lists the top 3 at the side of the hero card once the ranking lands, with rows of the same height before', async () => {
    let answer: (value: unknown) => void = () => {}
    board.snapshot = () => new Promise((done) => { answer = done })
    board.rows = ['Bia 38', 'Nação 1970', 'Camisa 10', 'Quarto'].map((name, index) => ({
      user_id: `u${index}`, display_name: name, points: 74 - index * 3, wins: 24, draws: 2, losses: 0, goal_difference: 40,
      final_position: null, won_title: true, is_perfect: false, is_member: false,
    }))
    const { props } = renderHome('rail', authValue({ cloudEnabled: true }))
    const side = hero().querySelector('.jogar-hero-side') as HTMLElement
    expect(side.querySelector('.jogar-hero-kicker')?.textContent).toBe('Top 3 de hoje')
    // While it loads: three rows of skeleton, hidden from a screen reader, which hears the loading line.
    const loading = side.querySelector('ol.jogar-top3') as HTMLElement
    expect(loading.getAttribute('aria-hidden')).toBe('true')
    expect(loading.querySelectorAll('li .app-sk')).toHaveLength(3)
    expect(within(side).getByText('Carregando ranking...')).toBeTruthy()
    // The meta line has the shared draw at once; the leader is the first row of the side.
    expect(hero().querySelector('.jogar-hero-meta')?.textContent).toBe('Mesmo sorteio pra todo mundo')
    await act(async () => { answer({ monthChampion: null, clubTop: [] }) })
    await waitFor(() => expect(side.querySelectorAll('ol.jogar-top3 li .jogar-top3-name')).toHaveLength(3))
    expect([...side.querySelectorAll('.jogar-top3 li')].map((row) => row.textContent)).toEqual(['1Bia 3874 pts', '2Nação 197071 pts', '3Camisa 1068 pts'])
    fireEvent.click(within(side).getByRole('button', { name: /Ranking completo/ }))
    expect(props.onDailyRanking).toHaveBeenCalledTimes(1)
  })

  it('says the ranking is unavailable at the side when the Daily data fails, and the challenge stays playable', async () => {
    board.snapshot = () => Promise.reject(new Error('offline'))
    const { props } = renderHome('rail', authValue({ cloudEnabled: true }))
    await waitFor(() => expect(hero().querySelector('.jogar-hero-side-note')?.textContent).toBe('Ranking indisponível agora.'))
    fireEvent.click(within(hero()).getByRole('button', { name: /Jogar o Desafio/ }))
    expect(props.onStart.mock.calls[0][0]).toMatchObject({ daily: today().number, seed: today().seed })
  })

  it('keeps the other challenge and the full ranking in the rows under the hero, and the setup in the card', () => {
    renderHome('rail')
    // The setup of the challenge is a line of the card: the rows keep one line each.
    expect(hero().querySelector('.jogar-hero-setup')?.textContent).toContain('Cartola')
    const rows = document.querySelector('.jogar-daily-rows') as HTMLElement
    expect(rows.classList.contains('is-pair')).toBe(!!rows.querySelector('.app-row:not(.jogar-more-toggle)'))
    expect(rows.querySelector('.jogar-more-toggle .app-row-sub')).toBeNull()
    const toggle = screen.getByRole('button', { name: /Ranking completo e como funciona/ })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('#jogar-daily-more .daily-leaderboard')).not.toBeNull()
  })

  it('ends "Hoje" with the way into the archive of past Challenges, under the rows of the Daily, in the same column', () => {
    for (const account of [authValue(), authValue({ userId: USER, isRegistered: true, paid: true, patron: true })]) {
      const onDailyArchive = vi.fn()
      renderHome('rail', account, { onDailyArchive })
      const section = document.getElementById('jogar-today-title')!.closest('.app-section') as HTMLElement
      const group = section.querySelector('.app-group.jogar-daily-archive') as HTMLElement
      // In the column of the hero card, not in the one of the friends, and the last block of "Hoje".
      expect(section.closest('.jogar-desk-top')).not.toBeNull()
      expect(group.closest('.app-desk-aside')).toBeNull()
      expect(section.lastElementChild).toBe(group)
      expect(group.previousElementSibling?.classList.contains('jogar-daily-rows')).toBe(true)
      // One row of its own group: the pair of rows above keeps its two columns.
      expect(group.querySelectorAll('.app-row')).toHaveLength(1)
      const row = within(group).getByRole('button', { name: /Arquivo de Desafios/ })
      expect(row.querySelector('.app-row-sub')?.textContent).toBe('jogue os Desafios antigos, sem ranking')
      expect(row.querySelector('.member-badge.patron-badge')?.textContent).toBe('PATRONO')
      fireEvent.click(row)
      expect(onDailyArchive).toHaveBeenCalledTimes(1)
      cleanup()
    }
    renderHome('rail')
    expect(document.querySelector('.jogar-daily-archive')).toBeNull()
  })

  it('offers every solo competition as a card of a grid, and rolls the draft of the chosen one', () => {
    const { props } = renderHome('rail')
    const grid = screen.getByRole('group', { name: 'Competição' })
    const cards = [...grid.querySelectorAll('button.jogar-comp-card')] as HTMLElement[]
    const offered = soloCompetitions()
    expect(cards).toHaveLength(offered.length)
    expect(cards.map((card) => card.querySelector('.jogar-comp-desc')?.textContent)).toEqual(offered.map((entry) => entry.description))
    expect(cards.filter((card) => card.getAttribute('aria-pressed') === 'true')).toHaveLength(1)
    // A free competition: the card chooses it and no sheet opens.
    const premier = cards[offered.findIndex((entry) => entry.id === 'premier-league')]
    fireEvent.click(premier)
    expect(premier.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.home-config-sheet')).toBeNull()
    // A member competition opens the member offer for a free player, and the choice stays.
    const starred = cards.find((card) => card.querySelector('.jogar-chip-star')) as HTMLElement
    fireEvent.click(starred)
    expect(props.onUpsell).toHaveBeenCalledTimes(1)
    expect(premier.getAttribute('aria-pressed')).toBe('true')
    // The bar under the grid: the setup opens the sheet, the button rolls the draft.
    const bar = document.querySelector('.jogar-campaign-bar') as HTMLElement
    fireEvent.click(within(bar).getByRole('button', { name: /Rolar o sorteio/ }))
    expect(props.onStart.mock.calls[0][0]).toMatchObject({ league: 'english', mode: 'roundRobin' })
    fireEvent.click(bar.querySelector('.jogar-campaign-options .app-row') as HTMLElement)
    expect(screen.getByRole('dialog', { name: 'Ficha da campanha' })).toBeTruthy()
  })

  it('continues the saved campaign from its row, above the new one', () => {
    saved.value = { teamName: 'QA XI', detail: 'Cartola · 3 jogos', league: 'selecoes', mode: 'worldcup' }
    const { props } = renderHome('rail')
    const main = document.querySelector('.jogar-desk-main') as HTMLElement
    expect([...main.querySelectorAll('.app-section-head > :first-child')].map((heading) => heading.textContent)).toEqual(['Sua campanha', 'Nova campanha'])
    const row = within(main).getByRole('button', { name: /^Continuar: / })
    expect(row.querySelector('.jogar-continue')?.textContent).toBe('Continuar')
    fireEvent.click(row)
    expect(props.onContinue).toHaveBeenCalledTimes(1)
  })

  it('ends "Nova campanha" with the practice run of the Patrono, under the bar and outside it, for every account', () => {
    for (const account of [authValue(), authValue({ userId: USER, isRegistered: true, paid: true }), authValue({ userId: USER, isRegistered: true, paid: true, patron: true })]) {
      for (const withSave of [false, true]) {
        saved.value = withSave ? { teamName: 'QA XI', detail: 'Cartola · 3 jogos', league: 'selecoes', mode: 'worldcup' } : null
        renderHome('rail', account)
        const section = document.querySelector('.jogar-desk-main #campeonatos .app-section') as HTMLElement
        const bar = section.querySelector('.jogar-campaign-bar') as HTMLElement
        const group = section.querySelector('.app-group.jogar-free-draft') as HTMLElement
        expect(section.lastElementChild).toBe(group)
        expect(group.previousElementSibling).toBe(bar)
        expect(bar.querySelector('.jogar-free-draft')).toBeNull()
        const row = within(group).getByRole('button', { name: /Draft livre \(treino\)/ })
        expect(row.querySelector('.app-row-sub')?.textContent).toBe('monte qualquer time, sem sorteio')
        const badge = row.querySelector('.member-badge.patron-badge') as HTMLElement
        expect(badge.textContent).toBe('PATRONO')
        expect(badge.nextElementSibling?.classList.contains('app-row-chevron')).toBe(true)
        // The half page stays in its own column, beside the section.
        if (!account.paid) expect(document.querySelector('.jogar-desk-ad .jogar-free-draft')).toBeNull()
        expect(document.querySelector('.h1a-free-draft, .free-draft-entry')).toBeNull()
        cleanup()
      }
    }
  })

  it('shows the lock of the practice run to who is not a Patrono, and the choices to a Patrono', async () => {
    const free = renderHome('rail')
    fireEvent.click(screen.getByRole('button', { name: /Draft livre \(treino\)/ }))
    const lock = await screen.findByRole('dialog', { name: 'Draft livre (treino)' })
    expect(within(lock).getByText('Monte qualquer time, sem sorteio, e simule. Não conta para troféus nem ranking.')).toBeTruthy()
    expect(lock.querySelector('select')).toBeNull()
    fireEvent.click(within(lock).getByRole('button', { name: 'Ver como ter' }))
    expect(free.props.onUpsell).toHaveBeenCalledWith('patron_free_draft_lock')
    expect(free.props.onStart).not.toHaveBeenCalled()
    cleanup()

    const patron = renderHome('rail', authValue({ userId: USER, isRegistered: true, paid: true, patron: true }))
    fireEvent.click(screen.getByRole('button', { name: /Draft livre \(treino\)/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Draft livre (treino)' })
    expect(within(sheet).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Montar o time →' }))
    expect(patron.props.onStart).toHaveBeenCalledTimes(1)
    expect(patron.props.onStart.mock.calls[0][0]).toMatchObject({ practice: true })
    expect(patron.props.onUpsell).not.toHaveBeenCalled()
  })
})

describe('the Jogar tab off the rail', () => {
  it('the phone shell keeps one column, the chips and its one unit; the site keeps its page', () => {
    width(390)
    renderHome('phone')
    expect(document.querySelector('.app-desk-head, .app-desk-cols, .jogar-comp-grid, .jogar-hero-side, .jogar-campaign-bar')).toBeNull()
    expect(document.querySelector('#campeonatos .app-chips')).not.toBeNull()
    expect(hero().classList.contains('is-desk')).toBe(false)
    expect(ads()).toEqual(['is-rectangleLower'])
    cleanup()
    units.mounted = []
    width(1440)
    renderHome('off')
    expect(document.querySelector('main.h1a-page')).not.toBeNull()
    expect(document.querySelector('[class*="app-desk"], [class*="jogar-"]')).toBeNull()
    expect(ads()).toEqual(['is-band', 'is-billboard', 'is-rail', 'is-leaderboard'])
  })
})

describe('the stylesheets of the Jogar tab beside the rail', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
  const files = ['src/screens/HomeJogarDesk.css', 'src/components/appShell/AppDesk.css']

  it('style only the page beside the rail', () => {
    for (const file of files) {
      for (const rule of parseRules(read(file))) {
        if (rule.keyframes) continue
        for (const selector of selectorsOf(rule.selector)) {
          const scoped = selector.startsWith('.app.app-shell-rail ')
            || selector.startsWith(":root[data-theme='dark'] .app.app-shell-rail ")
            || selector.startsWith('.app.app-shell-on.app-shell-rail:has(')
          expect(scoped, `${file}: ${selector}`).toBe(true)
        }
      }
    }
  })

  it('shows the archive of past Challenges before the practice run, the two Patrono rows of the tab', () => {
    for (const account of [authValue(), authValue({ userId: USER, isRegistered: true, paid: true }), authValue({ userId: USER, isRegistered: true, paid: true, patron: true })]) {
      renderHome('rail', account, { onDailyArchive: vi.fn() })
      const archive = screen.getByRole('button', { name: /Arquivo de Desafios/ })
      const practice = screen.getByRole('button', { name: /Draft livre \(treino\)/ })
      expect(archive.compareDocumentPosition(practice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // The archive in the top columns, with the Daily; the practice run below, with the new campaign.
      expect(archive.closest('.jogar-desk-top')).not.toBeNull()
      expect(practice.closest('.jogar-desk-lower')).not.toBeNull()
      cleanup()
    }
  })

  it('use no blur, no fixed box, and only attribute selectors the session replay keeps', () => {
    for (const file of files) {
      const css = read(file)
      expect(css).not.toMatch(/backdrop-filter|filter:\s*blur|position:\s*fixed/)
      for (const [, attribute] of css.matchAll(/\[([a-z-]+)[~|^$*]?=/g)) expect(REPLAY_KEPT_ATTRIBUTES.has(attribute), attribute).toBe(true)
    }
  })

  it('lay out the hero card and the competitions in columns, and the half page in the flow', () => {
    renderHome('rail')
    const sheets = ['src/index.css', 'src/components/appShell/AppKit.css', 'src/screens/HomeJogar.css', 'src/screens/Home.css', ...files].map(read).map(unwrapSupports)
    for (const px of [1024, 1280, 1440]) {
      const css = createCssResolver(sheets, { width: px })
      expect(css.winners(hero()).get('display')?.value, `hero at ${px}`).toBe('grid')
      const grid = document.querySelector('.jogar-comp-grid') as HTMLElement
      expect(css.winners(grid).get('grid-template-columns')?.value, `grid at ${px}`).toBe(px < 1100 ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))')
      const aside = document.querySelector('.jogar-desk-ad') as HTMLElement
      expect(css.winners(aside).get('position')?.value ?? 'static', `half page at ${px}`).toBe('static')
    }
  })
})
