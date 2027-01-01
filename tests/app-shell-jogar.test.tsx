// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Jogar tab of the app shell of a phone (mobile rework, phase 4): the Home drawn in the new
// design from the same state, and the old page with the shell off.

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(() => null) }))

const rooms = vi.hoisted(() => ({
  answer: { ok: false, rooms: [] as { code: string; competition: string; capacity: number; status: string; role: 'host' | 'guest'; playerId: string; updatedAt: string }[] },
  calls: 0,
  sessions: [] as { roomCode: string; playerId: string; playerToken: string }[],
}))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  // The seats this device saved (the storage of the test has no key list to read them from).
  loadMultiplayerSessions: () => rooms.sessions,
  fetchMyMultiplayerRooms: async () => { rooms.calls += 1; return rooms.answer },
}))

const saved = vi.hoisted(() => ({ value: null as null | { teamName: string; detail: string; league: 'selecoes'; mode: 'worldcup' } }))
vi.mock('../src/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/persistence')>()),
  saveSummary: () => saved.value,
}))

// The Daily data of the Home: held, answered or failed by each test.
const board = vi.hoisted(() => ({ snapshot: null as null | (() => Promise<unknown>), rows: [] as unknown[], players: [0, 0] }))
vi.mock('../src/dailyHome', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/dailyHome')>()
  return { ...actual, loadDailyHomeSnapshot: (...args: Parameters<typeof actual.loadDailyHomeSnapshot>) => (board.snapshot ? board.snapshot() : actual.loadDailyHomeSnapshot(...args)) }
})
vi.mock('../src/dailyLeaderboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyLeaderboard')>()),
  fetchDailyChallengeLeaderboard: async () => ({ ok: true, rows: board.rows, ownRow: null }),
  fetchDailyAttemptsUsed: async () => null,
  fetchDailyDuelResult: async () => ({
    ok: true,
    rows: [
      { side: 'A', players: board.players[0], total_wins: 0, avg_points: 0, win_share: 0.5, top_display_name: null, top_points: null, top_side: null },
      { side: 'B', players: board.players[1], total_wins: 0, avg_points: 0, win_share: 0.5, top_display_name: null, top_points: null, top_side: null },
    ],
  }),
}))

// Where the Patrono tier sells is read from the billing of the device, which this file does not set
// up: the call of the practice-run lock shows to every account that is not a Patrono.
vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/patronOffer')>()),
  patronCallAvailable: (account: { patron?: boolean }) => !account.patron,
}))

// The store app, for the test that says so. The native runtime is set whole: a store app names its
// store, and `store: null` is a native bundle without a recognized store, which sells nothing.
const native = vi.hoisted(() => ({ on: false, store: 'apple' as 'apple' | 'google' | null }))
vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeExperience: () => native.on,
  isNativeApp: () => native.on,
  nativeStoreProvider: () => (native.on ? native.store : null),
}))

// Every ad unit that mounts, by its class: on the site each one is a request to AdSense.
const units = vi.hoisted(() => ({ mounted: [] as string[] }))
vi.mock('../src/components/PaperInsert', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/PaperInsert')>()
  const React = await import('react')
  type Props = Parameters<typeof actual.PaperInsert>[0]
  return {
    ...actual,
    PaperInsert: (props: Props) => {
      React.useEffect(() => { units.mounted.push(props.className ?? '') }, [props.className])
      return React.createElement(actual.PaperInsert, props)
    },
  }
})

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement, type ReactElement } from 'react'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { jogarEditionDate } from '../src/components/home/jogarEdition'
import { JogarMasthead } from '../src/components/home/JogarMasthead'
import { challengeDayIndex, challengeNumber, dailyChallengeFor, groupForDaily, todaysChallenge } from '../src/engine/daily'
import { setLang } from '../src/i18n'
import { recordDailyPlay } from '../src/persistence'
import { REPLAY_KEPT_ATTRIBUTES } from '../src/posthog'
import { Home } from '../src/screens/Home'
import { jogarStreak } from '../src/screens/jogarData'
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

type Shell = 'phone' | 'rail' | 'off'

function tree(shell: Shell, auth: AuthValue, props: ReturnType<typeof handlers>, extra: Record<string, unknown> = {}): ReactElement {
  return createElement(
    AppShellProvider,
    { value: shell !== 'off', rail: shell === 'rail' },
    createElement(AuthCtx.Provider, { value: auth }, createElement(Home, { ...props, ...extra })),
  )
}

function renderHome(shell: Shell, auth = authValue(), extra: Record<string, unknown> = {}) {
  const props = handlers()
  const view = render(tree(shell, auth, props, extra))
  return { props, ...view }
}

const sectionTitles = () => [...document.querySelectorAll('.jogar-page .app-section-head h2, .jogar-page .app-section-head h3')].map((heading) => heading.textContent)
const hero = () => document.getElementById('home-daily') as HTMLElement
const today = () => todaysChallenge(groupForDaily('selecoes', 'worldcup'), Date.now())

// The width of the window, for the `max-width` queries the Home and its ad units read at mount.
let media: { mockRestore: () => void } | null = null
function width(px: number) {
  media?.mockRestore()
  media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const max = /\(max-width: (\d+)px\)/.exec(query)
    return {
      matches: !!max && px <= Number(max[1]),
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

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  rooms.answer = { ok: false, rooms: [] }
  rooms.calls = 0
  rooms.sessions = []
  saved.value = null
  board.snapshot = null
  board.rows = []
  board.players = [0, 0]
  native.on = false
  native.store = 'apple'
  units.mounted = []
  history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  media?.mockRestore()
  media = null
})

describe('the Jogar tab in the phone shell', () => {
  it('draws the sections of the new design in order, with the anchors the menu scrolls to', () => {
    renderHome('phone')
    expect(document.querySelector('.jogar-page.app-page')).not.toBeNull()
    expect(document.querySelector('.h1a-page')).toBeNull()
    expect(sectionTitles()).toEqual(['Hoje', 'Com os amigos', 'Nova campanha'])
    expect(hero().classList.contains('jogar-hero')).toBe(true)
    expect(document.getElementById('campeonatos')?.querySelector('.app-chips')).not.toBeNull()
    // What the tab left to the other tabs: the solo grid, the multiplayer card, the member band, the trophies link.
    for (const gone of ['.h1a-solo-grid', '.h1a-multi', '.h1a-member', '.h1a-ficha', '.h1a-play']) expect(document.querySelector(gone)).toBeNull()
  })

  it('shows one ad slot at the end to a free player, and none to a member', () => {
    renderHome('phone')
    const ads = document.querySelectorAll('.h1a-insert')
    expect(ads).toHaveLength(1)
    // After every section of the tab.
    const lastSection = [...document.querySelectorAll('.jogar-page .app-section')].at(-1) as HTMLElement
    expect(lastSection.compareDocumentPosition(ads[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    cleanup()
    renderHome('phone', authValue({ paid: true, isRegistered: true, userId: USER }))
    expect(document.querySelectorAll('.h1a-insert')).toHaveLength(0)
    expect(document.querySelector('.h1a-member')).toBeNull()
    expect(document.querySelector('.h1a-member-lifetime')).not.toBeNull()
  })

  it('starts the Daily Challenge from the one button of the hero card', () => {
    const { props } = renderHome('phone')
    const challenge = today()
    expect(within(hero()).getByText(`Desafio do dia #${challenge.number}`)).toBeTruthy()
    expect(hero().querySelector('.jogar-hero-timer')?.textContent).toMatch(/^novo em \d\d:\d\d:\d\d$/)
    expect(hero().querySelectorAll('button')).toHaveLength(1)
    fireEvent.click(within(hero()).getByRole('button', { name: /Jogar o Desafio/ }))
    expect(props.onStart).toHaveBeenCalledTimes(1)
    expect(props.onStart.mock.calls[0][0]).toMatchObject({ daily: challenge.number, seed: challenge.seed, dailyAttempt: 1 })
    expect(within(hero()).getByText('1 tentativa hoje')).toBeTruthy()
  })

  it('keeps the meta line of the hero while the ranking loads, then fills it in', async () => {
    let answer: (value: unknown) => void = () => {}
    board.snapshot = () => new Promise((done) => { answer = done })
    board.rows = [{ user_id: 'u1', display_name: 'Bia 38', points: 74, wins: 24, draws: 2, losses: 0, goal_difference: 40, final_position: null, won_title: true, is_perfect: false, is_member: false }]
    board.players = [2000, 1912]
    renderHome('phone', authValue({ cloudEnabled: true }))
    const meta = hero().querySelector('.jogar-hero-meta') as HTMLElement
    // The card is there at once with what is known: title, countdown, button. The line waits, empty.
    expect(meta.getAttribute('aria-busy')).toBe('true')
    expect(meta.textContent).toBe('Carregando ranking...')
    expect(within(hero()).getByRole('button', { name: /Jogar o Desafio/ })).toBeTruthy()
    expect(document.querySelector('.app-sk')).toBeNull()
    await act(async () => { answer({ monthChampion: null, clubTop: [] }) })
    await waitFor(() => expect(meta.getAttribute('aria-busy')).toBeNull())
    expect(hero().querySelector('.jogar-hero-meta')).toBe(meta)
    expect(meta.textContent).toContain('Líder: Bia 38 · 74 pts')
    if (today().duel) expect(meta.textContent).toContain('3.912 jogaram')
  })

  it('says the ranking is unavailable in the same line when the Daily data fails', async () => {
    board.snapshot = () => Promise.reject(new Error('offline'))
    renderHome('phone', authValue({ cloudEnabled: true }))
    await waitFor(() => expect(hero().querySelector('.jogar-hero-meta')?.textContent).toBe('Ranking indisponível agora.'))
    // The challenge is still playable.
    expect(within(hero()).getByRole('button', { name: /Jogar o Desafio/ })).toBeTruthy()
  })

  it('turns the button into the way to the ranking once the challenge is done, and offers the second attempt', () => {
    const challenge = today()
    recordDailyPlay(challenge.group, challenge.dayIndex, null)
    const { props } = renderHome('phone')
    expect(within(hero()).queryByRole('button', { name: /Jogar o Desafio/ })).toBeNull()
    fireEvent.click(within(hero()).getByRole('button', { name: /Feito hoje · ver ranking/ }))
    // The ranking of the Daily, whatever ranking the player saw last.
    expect(props.onDailyRanking).toHaveBeenCalledTimes(1)
    expect(props.onRanking).not.toHaveBeenCalled()
    expect(props.onStart).not.toHaveBeenCalled()
    fireEvent.click(within(hero()).getByRole('button', { name: /2ª tentativa/ }))
    expect(props.onUpsell).toHaveBeenCalledWith('daily_retry_home')
    // Played today: the streak is one day and today's box is filled.
    const days = [...hero().querySelectorAll('.jogar-streak-days > span')]
    expect(days).toHaveLength(7)
    expect(days.map((day) => day.getAttribute('data-state'))).toEqual(['off', 'off', 'off', 'off', 'off', 'off', 'on'])
    expect(hero().querySelector('.jogar-streak b')?.textContent).toBe('1 dia')
  })

  it('lets a member play again', () => {
    const challenge = today()
    recordDailyPlay(challenge.group, challenge.dayIndex, USER)
    const { props } = renderHome('phone', authValue({ paid: true, isRegistered: true, userId: USER }))
    fireEvent.click(within(hero()).getByRole('button', { name: /Jogar de novo/ }))
    expect(props.onStart.mock.calls[0][0]).toMatchObject({ daily: challenge.number, dailyAttempt: 2 })
    expect(within(hero()).queryByRole('button', { name: /2ª tentativa/ })).toBeNull()
  })

  it.each(['apple', 'google'] as const)('a store app (%s) keeps the second attempt', (store) => {
    native.on = true
    native.store = store
    const challenge = today()
    recordDailyPlay(challenge.group, challenge.dayIndex, null)
    const { props } = renderHome('phone')
    fireEvent.click(within(hero()).getByRole('button', { name: /2ª tentativa/ }))
    expect(props.onUpsell).toHaveBeenCalledWith('daily_retry_home')
  })

  it('a native bundle without a recognized store offers no second attempt: the challenge is done, and that is all', () => {
    native.on = true
    native.store = null
    const challenge = today()
    recordDailyPlay(challenge.group, challenge.dayIndex, null)
    const { props } = renderHome('phone')
    expect(within(hero()).getByRole('button', { name: /Feito hoje · ver ranking/ })).toBeTruthy()
    expect(within(hero()).queryByRole('button', { name: /2ª tentativa/ })).toBeNull()
    expect(hero().querySelector('.jogar-hero-retry')).toBeNull()
    expect(hero().textContent).not.toMatch(/2ª tentativa|[Mm]embro|R\$|US\$|preço da loja/)
    expect(document.querySelector('.h1a-member, .ad-support')).toBeNull()
    expect(props.onUpsell).not.toHaveBeenCalled()
  })

  // A members-only Daily (a full season): locked in every runtime, with the button that opens the
  // offer only where a membership sells.
  describe('a members-only Daily', () => {
    const DAY_MS = 24 * 3_600_000
    const seasonDaily = () => {
      const start = challengeDayIndex(Date.UTC(2026, 5, 25, 12, 0, 0))
      for (let day = start; day < start + 60; day++) {
        if (dailyChallengeFor('season', day).league === 'brasileirao') return day * DAY_MS + 3 * 3_600_000 + 60_000
      }
      throw new Error('no season daily found')
    }
    const lockedHome = () => {
      localStorage.setItem('38-0:last-config', JSON.stringify({
        league: 'brasileirao', modeByLeague: { brasileirao: 'season' }, formationId: '4-3-3', style: 'balanced',
        teamName: 'TEST XI', encyclopedia: false, manager: false, stars: false,
      }))
      return renderHome('phone')
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(seasonDaily())
    })
    afterEach(() => { vi.useRealTimers() })

    it.each([
      ['the website', false, null],
      ['a store app (apple)', true, 'apple'],
      ['a store app (google)', true, 'google'],
    ] as const)('%s: the button opens the member offer', (_name, on, store) => {
      native.on = on
      native.store = store
      const { props } = lockedHome()
      fireEvent.click(within(hero()).getByRole('button', { name: /Liberar desafio/ }))
      expect(props.onUpsell).toHaveBeenCalledWith('daily')
      expect(props.onStart).not.toHaveBeenCalled()
    })

    it('a native bundle without a recognized store: no button, and the card says whose challenge it is', () => {
      native.on = true
      native.store = null
      const { props } = lockedHome()
      expect(within(hero()).queryByRole('button', { name: /Liberar desafio|Jogar o Desafio/ })).toBeNull()
      expect(hero().querySelector('.jogar-hero-action .jogar-hero-status')?.textContent).toBe('★ Só pra membros')
      expect(hero().querySelector('.jogar-hero-action .jogar-hero-note')?.textContent).toBe('Temporadas completas são exclusivas pra membros.')
      expect(hero().textContent).not.toMatch(/R\$|US\$|preço da loja|Assinar|Seja membro|Vire membro/)
      expect(props.onUpsell).not.toHaveBeenCalled()
      expect(props.onStart).not.toHaveBeenCalled()
    })
  })

  it('keeps the top 3, the full ranking and the details behind a row under the hero', () => {
    renderHome('phone')
    const toggle = screen.getByRole('button', { name: /Top 3, ranking e como funciona/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('.daily-leaderboard')).toBeNull()
    // The setup of the challenge is the second line of the row.
    expect(toggle.querySelector('.app-row-sub')?.textContent).toContain('Cartola')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const panel = document.getElementById('jogar-daily-more') as HTMLElement
    expect(panel.querySelector('.daily-leaderboard')).not.toBeNull()
    expect(within(panel).getByText('Detalhes e placares do desafio')).toBeTruthy()
    fireEvent.click(within(panel).getByRole('button', { name: /ver ranking completo/ }))
    expect(within(panel).getByText('RANKING COMPLETO')).toBeTruthy()
  })

  it('switches the hero to the other challenge of the day from its row', () => {
    renderHome('phone')
    const other = document.querySelector('.jogar-daily-rows > .app-row:not(.jogar-more-toggle)') as HTMLElement | null
    if (!other) return // a day without an extra challenge
    expect(other.textContent).toContain('Desafio extra #')
    fireEvent.click(other)
    expect(hero().querySelector('.jogar-hero-kicker')?.textContent).toContain('Desafio extra #')
    expect((document.querySelector('.jogar-daily-rows > .app-row:not(.jogar-more-toggle)') as HTMLElement).textContent).toContain('Desafio do dia #')
  })

  it('ends "Hoje" with the way into the archive of past Challenges, for every account, with the PATRONO badge', () => {
    for (const account of [authValue(), authValue({ userId: USER, isRegistered: true, paid: true }), authValue({ userId: USER, isRegistered: true, paid: true, patron: true })]) {
      const onDailyArchive = vi.fn()
      renderHome('phone', account, { onDailyArchive })
      const section = document.getElementById('jogar-today-title')!.closest('.app-section') as HTMLElement
      const group = section.querySelector('.app-group.jogar-daily-archive') as HTMLElement
      const row = within(group).getByRole('button', { name: /Arquivo de Desafios/ })
      // The last block of the section: under the hero and the rows of the Daily (the other challenge, the ranking).
      expect(section.lastElementChild).toBe(group)
      expect(group.previousElementSibling?.classList.contains('jogar-daily-rows')).toBe(true)
      expect(row.querySelector('.app-row-title')?.textContent).toBe('Arquivo de Desafios')
      expect(row.querySelector('.app-row-sub')?.textContent).toBe('jogue os Desafios antigos, sem ranking')
      // The PATRONO badge, between the text and the chevron: the screen holds the lock, so the row is the same for everybody.
      const badge = row.querySelector('.member-badge.patron-badge') as HTMLElement
      expect(badge.textContent).toBe('PATRONO')
      expect(badge.previousElementSibling?.classList.contains('app-row-main')).toBe(true)
      expect(badge.nextElementSibling?.classList.contains('app-row-chevron')).toBe(true)
      // Nothing of the link of the site.
      expect(document.querySelector('.h1a-daily-archive')).toBeNull()
      fireEvent.click(row)
      expect(onDailyArchive).toHaveBeenCalledTimes(1)
      cleanup()
    }
  })

  it.each([
    ['en', 'Challenge archive', 'play the past Challenges, no ranking'],
    ['es', 'Archivo de Desafíos', 'juega los Desafíos anteriores, sin ranking'],
  ] as const)('names the archive row in %s', (lang, title, sub) => {
    setLang(lang)
    renderHome('phone', authValue(), { onDailyArchive: vi.fn() })
    const row = document.querySelector('.jogar-daily-archive .app-row') as HTMLElement
    expect(row.querySelector('.app-row-title')?.textContent).toBe(title)
    expect(row.querySelector('.app-row-sub')?.textContent).toBe(sub)
  })

  it('draws no archive row when nothing opens the archive', () => {
    renderHome('phone')
    expect(document.querySelector('.jogar-daily-archive')).toBeNull()
    expect(screen.queryByRole('button', { name: /Arquivo de Desafios/ })).toBeNull()
  })

  it('is the two buttons alone without a room, and both reach the lobby', () => {
    const { props } = renderHome('phone')
    const friends = document.querySelector('[aria-labelledby="jogar-friends-title"]') as HTMLElement
    expect(friends.querySelector('.app-group')).toBeNull()
    expect(rooms.calls).toBe(0)
    fireEvent.click(within(friends).getByRole('button', { name: 'Criar sala' }))
    expect(props.onMultiplayer).toHaveBeenLastCalledWith(undefined)
    fireEvent.click(within(friends).getByRole('button', { name: 'Ver salas' }))
    expect(props.onMultiplayer).toHaveBeenCalledTimes(2)
    // "Tenho um código": the code goes to the lobby, which joins the room.
    fireEvent.click(within(friends).getByRole('button', { name: 'Tenho um código' }))
    const dialog = screen.getByRole('dialog', { name: 'Entrar com um código' })
    fireEvent.change(within(dialog).getByLabelText('Código da sala'), { target: { value: 'ab-c12 3' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Entrar na sala/ }))
    expect(props.onMultiplayer).toHaveBeenLastCalledWith('ABC123')
    expect(screen.queryByRole('dialog', { name: 'Entrar com um código' })).toBeNull()
  })

  it('opens the code sheet empty every time, after a code was sent and after one was left behind', () => {
    const { props } = renderHome('phone')
    const friends = document.querySelector('[aria-labelledby="jogar-friends-title"]') as HTMLElement
    const open = () => {
      fireEvent.click(within(friends).getByRole('button', { name: 'Tenho um código' }))
      return screen.getByRole('dialog', { name: 'Entrar com um código' })
    }
    const field = (dialog: HTMLElement) => within(dialog).getByLabelText('Código da sala') as HTMLInputElement
    let dialog = open()
    fireEvent.change(field(dialog), { target: { value: 'abc123' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Entrar na sala/ }))
    expect(props.onMultiplayer).toHaveBeenLastCalledWith('ABC123')
    dialog = open()
    expect(field(dialog).value).toBe('')
    // Typed and given up.
    fireEvent.change(field(dialog), { target: { value: 'zzz999' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agora não' }))
    expect(screen.queryByRole('dialog', { name: 'Entrar com um código' })).toBeNull()
    dialog = open()
    expect(field(dialog).value).toBe('')
    // Sent empty, the sheet opens the lobby, not the room of the code before.
    fireEvent.click(within(dialog).getByRole('button', { name: /Entrar na sala/ }))
    expect(props.onMultiplayer).toHaveBeenLastCalledWith(undefined)
  })

  it('lists the room of the player from the saved seat, then with the answer of the account', async () => {
    rooms.sessions = [{ roomCode: 'QALIVE', playerId: 'p1', playerToken: 't1' }]
    rooms.answer = { ok: true, rooms: [{ code: 'QALIVE', competition: 'champions', capacity: 8, status: 'live', role: 'guest', playerId: 'p1', updatedAt: '2026-11-20T12:00:00Z' }] }
    const { props } = renderHome('phone', authValue({ isRegistered: true, userId: USER, displayName: 'Bia 38' }))
    const friends = document.querySelector('[aria-labelledby="jogar-friends-title"]') as HTMLElement
    const row = () => friends.querySelector('.app-group > .app-row.is-link') as HTMLElement
    expect(row().textContent).toContain('Sala QALIVE')
    await waitFor(() => expect(row().textContent).toContain('Champions League · 8 vagas'))
    expect(row().querySelector('.app-pill.is-live')?.textContent).toBe('Ao vivo')
    expect(rooms.calls).toBe(1)
    fireEvent.click(row())
    expect(props.onMultiplayer).toHaveBeenLastCalledWith('QALIVE')
    // The pair of buttons closes the group.
    expect(within(friends.querySelector('.jogar-friends-actions') as HTMLElement).getAllByRole('button')).toHaveLength(2)
  })

  it('continues the saved campaign from its row', () => {
    saved.value = { teamName: 'QA XI', detail: 'Cartola · 3 jogos · 20/11, 21:00', league: 'selecoes', mode: 'worldcup' }
    const { props } = renderHome('phone')
    expect(sectionTitles()).toEqual(['Hoje', 'Com os amigos', 'Sua campanha', 'Nova campanha'])
    const row = screen.getByRole('button', { name: /^Continuar: / })
    expect(row.textContent).toContain('QA XI · Cartola · 3 jogos')
    expect(row.querySelector('.app-mark')).not.toBeNull()
    fireEvent.click(row)
    expect(props.onContinue).toHaveBeenCalledTimes(1)
    // Under a saved campaign, "Nova campanha" is the second-level heading.
    expect(document.querySelector('#campeonatos .app-section.is-minor h3')?.textContent).toBe('Nova campanha')
  })

  it('offers every solo competition as a chip, and rolls the draft of the chosen one', () => {
    const { props } = renderHome('phone')
    const chips = [...document.querySelectorAll('#campeonatos .app-chip')] as HTMLElement[]
    const offered = soloCompetitions()
    expect(chips).toHaveLength(offered.length)
    expect(chips.filter((chip) => chip.getAttribute('aria-pressed') === 'true')).toHaveLength(1)
    // A free competition: the chip chooses it and no sheet opens.
    const premier = chips[offered.findIndex((entry) => entry.id === 'premier-league')]
    fireEvent.click(premier)
    expect(premier.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.home-config-sheet')).toBeNull()
    expect(props.onUpsell).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Rolar o sorteio/ }))
    expect(props.onStart.mock.calls[0][0]).toMatchObject({ league: 'english', mode: 'roundRobin' })
    expect(props.onStart.mock.calls[0][0].daily).toBeUndefined()
  })

  it('marks a member competition with the star and opens the member offer for a free player', () => {
    const { props } = renderHome('phone')
    const starred = [...document.querySelectorAll('#campeonatos .app-chip')].filter((chip) => chip.querySelector('.jogar-chip-star')) as HTMLElement[]
    expect(starred.length).toBeGreaterThan(0)
    const before = document.querySelector('#campeonatos .app-chip[aria-pressed="true"]')
    fireEvent.click(starred[0])
    expect(props.onUpsell).toHaveBeenCalledTimes(1)
    expect(document.querySelector('#campeonatos .app-chip[aria-pressed="true"]')).toBe(before)
  })

  it('opens the setup sheet of the campaign from the options row', () => {
    const { props } = renderHome('phone')
    const options = document.querySelector('.jogar-campaign-options .app-row') as HTMLElement
    expect(options.querySelector('.app-row-sub')?.textContent).toMatch(/·.*·/)
    fireEvent.click(options)
    const sheet = screen.getByRole('dialog', { name: 'Ficha da campanha' })
    expect(sheet.classList.contains('home-config-sheet')).toBe(true)
    expect(document.querySelector('.jogar-page.mobile-config-open')).not.toBeNull()
    // The row names the formation, the role and the edition: the sheet opens with them in view,
    // from its top, where the format of the row's first line is.
    expect(within(sheet).getByRole('button', { name: /^Menos opções/ }).getAttribute('aria-expanded')).toBe('true')
    expect((document.getElementById('home-config-more') as HTMLElement).hidden).toBe(false)
    for (const id of ['home-config-edition', 'home-config-formation', 'home-config-role']) expect(sheet.querySelector(`#${id}`)).not.toBeNull()
    expect(sheet.classList.contains('is-focus-format')).toBe(true)
    fireEvent.click(within(sheet).getByRole('button', { name: /ROLAR O SORTEIO/ }))
    expect(props.onStart).toHaveBeenCalledTimes(1)
  })

  it('ends "Nova campanha" with the practice run of the Patrono, under the button, for every account', () => {
    for (const account of [authValue(), authValue({ userId: USER, isRegistered: true, paid: true }), authValue({ userId: USER, isRegistered: true, paid: true, patron: true })]) {
      for (const withSave of [false, true]) {
        saved.value = withSave ? { teamName: 'QA XI', detail: 'Cartola · 3 jogos · 20/11, 21:00', league: 'selecoes', mode: 'worldcup' } : null
        renderHome('phone', account)
        const section = document.querySelector('#campeonatos .app-section') as HTMLElement
        const group = section.querySelector('.app-group.jogar-free-draft') as HTMLElement
        const row = within(group).getByRole('button', { name: /Draft livre \(treino\)/ })
        // The last block of the section, right after the button that rolls the draft.
        expect(section.lastElementChild).toBe(group)
        expect(group.previousElementSibling).toBe(screen.getByRole('button', { name: /Rolar o sorteio/ }))
        expect(row.querySelector('.app-row-title')?.textContent).toBe('Draft livre (treino)')
        expect(row.querySelector('.app-row-sub')?.textContent).toBe('monte qualquer time, sem sorteio')
        // The PATRONO badge of the site row, between the text and the chevron.
        const badge = row.querySelector('.member-badge.patron-badge') as HTMLElement
        expect(badge.textContent).toBe('PATRONO')
        expect(badge.previousElementSibling?.classList.contains('app-row-main')).toBe(true)
        expect(badge.nextElementSibling?.classList.contains('app-row-chevron')).toBe(true)
        // Nothing of the row of the site, and no sheet before a tap.
        expect(document.querySelector('.h1a-free-draft, .free-draft-entry')).toBeNull()
        cleanup()
      }
    }
  })

  it.each([
    ['a visitor', () => authValue()],
    ['a member', () => authValue({ userId: USER, isRegistered: true, paid: true })],
  ])('shows %s the lock of the practice run from its row, and the call opens the plans page', async (_who, account) => {
    const { props } = renderHome('phone', account())
    fireEvent.click(screen.getByRole('button', { name: /Draft livre \(treino\)/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Draft livre (treino)' })
    expect(document.querySelector('.free-draft-entry')).not.toBeNull()
    expect(within(sheet).getByText('Monte qualquer time, sem sorteio, e simule. Não conta para troféus nem ranking.')).toBeTruthy()
    expect(sheet.querySelector('select')).toBeNull()
    expect(within(sheet).queryByRole('button', { name: /Montar o time/ })).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Ver como ter' }))
    expect(props.onUpsell).toHaveBeenCalledTimes(1)
    expect(props.onUpsell).toHaveBeenCalledWith('patron_free_draft_lock')
    expect(props.onStart).not.toHaveBeenCalled()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog', { name: 'Draft livre (treino)' })).toBeNull()
  })

  it('lets a Patrono start the practice run from its row, on the competition of the chips', async () => {
    const { props } = renderHome('phone', authValue({ userId: USER, isRegistered: true, paid: true, patron: true }))
    const offered = soloCompetitions()
    fireEvent.click(([...document.querySelectorAll('#campeonatos .app-chip')] as HTMLElement[])[offered.findIndex((entry) => entry.id === 'premier-league')])
    fireEvent.click(screen.getByRole('button', { name: /Draft livre \(treino\)/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Draft livre (treino)' })
    expect(within(sheet).queryByText(/Monte qualquer time/)).toBeNull()
    expect(within(sheet).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    expect((within(sheet).getByLabelText('Campeonato') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Premier League')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Montar o time →' }))
    expect(props.onStart).toHaveBeenCalledTimes(1)
    expect(props.onStart.mock.calls[0][0]).toMatchObject({ league: 'english', mode: 'roundRobin', practice: true })
    expect(props.onUpsell).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Draft livre (treino)' })).toBeNull()
  })

  it('scrolls to the Daily and to the competitions when the menu asks', async () => {
    const onFocusSectionHandled = vi.fn()
    const view = renderHome('phone', authValue(), { focusSection: { section: 'solo', nonce: 1 }, onFocusSectionHandled })
    await waitFor(() => expect(onFocusSectionHandled).toHaveBeenCalledTimes(1))
    expect(document.activeElement).toBe(document.getElementById('campeonatos'))
    view.rerender(tree('phone', authValue(), view.props, { focusSection: { section: 'daily', nonce: 2 }, onFocusSectionHandled }))
    await waitFor(() => expect(onFocusSectionHandled).toHaveBeenCalledTimes(2))
    expect(document.activeElement).toBe(hero())
  })

  it('scrolls once per menu request, not again when the parent re-renders with a new request object or callback', async () => {
    const first = vi.fn()
    const second = vi.fn()
    const view = renderHome('phone', authValue(), { focusSection: { section: 'solo', nonce: 1 }, onFocusSectionHandled: first })
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1))
    view.rerender(tree('phone', authValue(), view.props, { focusSection: { section: 'solo', nonce: 1 }, onFocusSectionHandled: second }))
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))) })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
  })

  it('starts the requested Daily once per request, not again when the parent passes a new callback', async () => {
    const first = vi.fn()
    const second = vi.fn()
    const view = renderHome('phone', authValue(), { dailyRequest: 1, onDailyRequestHandled: first })
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1))
    view.rerender(tree('phone', authValue(), view.props, { dailyRequest: 1, onDailyRequestHandled: second }))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    view.rerender(tree('phone', authValue(), view.props, { dailyRequest: 2, onDailyRequestHandled: second }))
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1))
    expect(first).toHaveBeenCalledTimes(1)
  })
})

// On the site the phone shell follows the width of the window (640px): a phone turned on its side
// leaves it, and the Home swaps the Jogar tab for the page of the site, and back.
describe('the ad units when the site swaps the page of the Home under a turned phone', () => {
  const ads = () => [...document.querySelectorAll('.h1a-insert')].map((ad) => ad.className.replace(/^h1a-insert /, ''))
  const turn = (view: ReturnType<typeof renderHome>, shell: Shell, px: number) => {
    width(px)
    view.rerender(tree(shell, authValue(), view.props))
  }

  it('requests nothing for the page that was not there at mount, and nothing again on the way back', () => {
    width(390)
    const view = renderHome('phone')
    expect(ads()).toEqual(['is-rectangleLower'])
    expect(units.mounted).toEqual(['insert-home-rectangle'])
    turn(view, 'off', 844)
    expect(document.querySelector('main.h1a-page')).not.toBeNull()
    expect(ads()).toEqual([])
    turn(view, 'phone', 390)
    expect(document.querySelector('.jogar-page')).not.toBeNull()
    expect(ads()).toEqual([])
    // One unit was requested, the one of the mount.
    expect(units.mounted).toEqual(['insert-home-rectangle'])
  })

  it('never puts the 728px unit of a wider screen in the tab', () => {
    width(844)
    const view = renderHome('off')
    expect(ads()).toEqual(['is-band', 'is-billboard', 'is-leaderboard'])
    const atMount = [...units.mounted]
    expect(atMount).toEqual(['insert-home-band', 'insert-home-billboard', 'insert-home-leaderboard'])
    turn(view, 'phone', 390)
    expect(document.querySelector('.jogar-page')).not.toBeNull()
    expect(ads()).toEqual([])
    turn(view, 'off', 844)
    expect(ads()).toEqual([])
    expect(units.mounted).toEqual(atMount)
  })

  it('keeps the units of the mount while the page stays the one that mounted', () => {
    width(390)
    const view = renderHome('phone')
    const unit = document.querySelector('.h1a-insert')
    // A wider window that is still a phone: nothing is swapped.
    turn(view, 'phone', 600)
    expect(document.querySelector('.h1a-insert')).toBe(unit)
    expect(units.mounted).toEqual(['insert-home-rectangle'])
  })

  it('keeps the one slot of the tab in the store app, which decides its shell after the Home is up', () => {
    // The app mounts the Home under its boot loader, before the answer about its flags, and no
    // unit of the app is a request. A tablet: the width of the leaderboard at mount.
    native.on = true
    width(820)
    const view = renderHome('off')
    turn(view, 'phone', 820)
    expect(document.querySelector('.jogar-page')).not.toBeNull()
    expect(ads()).toEqual(['is-rectangleLower'])
  })
})

// Beside the side rail of a desktop the Home is the Jogar tab in two columns (desktop rework, D3):
// tests/desktop-shell-jogar.test.tsx.
describe('outside the app shell the Home is the page of the site', () => {
  for (const shell of ['off'] as const) {
    it(`shell ${shell}: the old markup, and nothing of the new one`, () => {
      saved.value = { teamName: 'QA XI', detail: 'Cartola · 3 jogos · 20/11, 21:00', league: 'selecoes', mode: 'worldcup' }
      const { props } = renderHome(shell)
      expect(document.querySelector('main.h1a-page')).not.toBeNull()
      expect(document.querySelector('[class*="jogar-"]')).toBeNull()
      expect(document.querySelector('.app-page, .app-section, .app-chips, .app-row')).toBeNull()
      expect(document.getElementById('home-daily')?.className).toContain('home-daily-card h1a-daily')
      expect(document.querySelector('#campeonatos .h1a-solo-grid')).not.toBeNull()
      expect(document.querySelector('.h1a-multi')).not.toBeNull()
      expect(document.querySelector('.h1a-ficha')).not.toBeNull()
      expect(document.querySelector('.h1a-member')).not.toBeNull()
      expect(document.querySelector('.h1a-daily-more .h1a-daily-more-content .daily-leaderboard')).not.toBeNull()
      expect(document.querySelector('.daily-meta')?.textContent).toContain('Cartola')
      expect(document.querySelector('.h1a-daily-kicker .daily-badge')?.textContent).toBe(`DESAFIO DO DIA #${today().number}`)
      // The saved campaign is the link in the head of the block, and a competition card opens the sheet.
      fireEvent.click(screen.getByRole('button', { name: /Continuar:/ }))
      expect(props.onContinue).toHaveBeenCalledTimes(1)
      fireEvent.click(document.querySelector('.h1a-solo-card[data-competition="premier-league"]') as HTMLElement)
      expect(document.querySelector('.home-config-sheet')).not.toBeNull()
      expect(rooms.calls).toBe(0)
    })
  }
})

describe('the masthead of the Jogar tab', () => {
  it('prints the wordmark, the tab, the date and the edition of the day', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-20T15:00:00Z'))
    render(createElement(JogarMasthead))
    const masthead = document.querySelector('.jogar-masthead') as HTMLElement
    expect(within(masthead).getByRole('heading', { level: 1 }).querySelector('.app-shell-logo')).not.toBeNull()
    expect(masthead.querySelector('.jogar-masthead-kicker')?.textContent).toBe('Jogar')
    const [date, edition] = [...masthead.querySelectorAll('.jogar-edition > span')].map((span) => span.textContent)
    expect(date).toBe('sexta · 20 nov 2026')
    expect(edition).toBe(`edição nº ${challengeNumber(challengeDayIndex(Date.now()))}`)
    cleanup()
    setLang('en')
    render(createElement(JogarMasthead))
    expect(document.querySelector('.jogar-edition > span')?.textContent).toBe('Friday · Nov 20, 2026')
  })

  // Courier Prime is monospaced, 0.6em a letter, so the width of the line follows from its letters.
  it.each(['pt', 'en', 'es'] as const)('fits the date and the number of any day on a 320px screen (%s)', (lang) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-20T15:00:00Z'))
    setLang(lang)
    render(createElement(JogarMasthead))
    const line = document.querySelector('.jogar-edition') as HTMLElement
    const edition = line.lastElementChild!.textContent!.replace(/\d+/, '1234')
    const days = Array.from({ length: 366 }, (_, day) => jogarEditionDate(Date.UTC(2028, 0, 1 + day, 15)))
    const letters = Math.max(...days.map((day) => day.length)) + edition.length
    const css = readFileSync(resolve(__dirname, '../src/components/home/JogarMasthead.css'), 'utf8')
    const spare = (width: number) => {
      const winners = createCssResolver([css], { width }).winners(line)
      const size = (property: string) => parseFloat(winners.get(property)!.value)
      expect(winners.get('letter-spacing')!.value).toMatch(/em$/)
      return width - 2 * 16 - size('gap') - letters * size('font-size') * (0.6 + size('letter-spacing'))
    }
    for (let width = 320; width <= 390; width++) expect(spare(width), `${width}px`).toBeGreaterThanOrEqual(0)
    expect(createCssResolver([css], { width: 390 }).winners(line).get('letter-spacing')?.value).toBe('0.1em')
  })
})

describe('the seven boxes of the Daily streak', () => {
  const now = Date.parse('2026-11-20T15:00:00Z')
  const states = (current: number, last: number, todayIndex: number) => jogarStreak({ current, best: current, last }, todayIndex, now).days.map((day) => day.state)

  it('fills the days the streak covers, ending today or yesterday', () => {
    // Played today, three in a row.
    expect(states(3, 100, 100)).toEqual(['off', 'off', 'off', 'off', 'on', 'on', 'on'])
    // Not yet today: the two days before, and today waits.
    expect(states(2, 99, 100)).toEqual(['off', 'off', 'off', 'off', 'on', 'on', 'today'])
    // A lapsed streak draws nothing.
    expect(states(5, 97, 100)).toEqual(['off', 'off', 'off', 'off', 'off', 'off', 'today'])
    expect(jogarStreak({ current: 5, best: 5, last: 97 }, 100, now).length).toBe(0)
    // Longer than a week: every box.
    expect(states(30, 100, 100)).toEqual(Array(7).fill('on'))
    expect(states(30, 99, 100)).toEqual([...Array(6).fill('on'), 'today'])
  })

  it('labels each box with its weekday, today last', () => {
    expect(jogarStreak({ current: 0, best: 0, last: -1 }, 100, now).days.map((day) => day.label)).toEqual(['S', 'D', 'S', 'T', 'Q', 'Q', 'S'])
  })
})

describe('the stylesheets of the Jogar tab', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
  const files = ['src/screens/HomeJogar.css', 'src/components/home/JogarMasthead.css']

  it('style only what the phone shell renders', () => {
    for (const file of files) {
      for (const rule of parseRules(read(file))) {
        if (rule.keyframes) continue
        for (const selector of selectorsOf(rule.selector)) {
          const scoped = /\.jogar-[a-z]/.test(selector) || selector.startsWith('.app.app-shell-on:not(.app-shell-rail) ')
          expect(scoped, `${file}: ${selector}`).toBe(true)
        }
      }
    }
  })

  it('shows the archive of past Challenges before the practice run, the two Patrono rows of the tab', () => {
    for (const account of [authValue(), authValue({ userId: USER, isRegistered: true, paid: true }), authValue({ userId: USER, isRegistered: true, paid: true, patron: true })]) {
      renderHome('phone', account, { onDailyArchive: vi.fn() })
      const archive = screen.getByRole('button', { name: /Arquivo de Desafios/ })
      const practice = screen.getByRole('button', { name: /Draft livre \(treino\)/ })
      expect(archive.compareDocumentPosition(practice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // Each one in its own section: the archive closes "Hoje", the practice run closes "Nova campanha".
      expect(archive.closest('.app-section')).toBe(document.getElementById('jogar-today-title')!.closest('.app-section'))
      expect(practice.closest('#campeonatos')).not.toBeNull()
      cleanup()
    }
  })

  it('contains the visually hidden member label inside the scrolling competition strip', () => {
    renderHome('phone')
    const label = document.querySelector<HTMLElement>('.app-chip .app-sr')!
    const row = label.closest('.app-chips')
    const css = createCssResolver([
      read('src/components/appShell/AppKit.css'), read(files[0]),
    ].map(unwrapSupports), { width: 1032 })
    const position = (element: Element) => css.winners(element).get('position')?.value ?? 'static'
    expect(label.textContent).toContain('vantagem de membro')
    expect(position(label)).toBe('absolute')
    expect(row && css.winners(row).get('overflow-x')?.value).toBe('auto')
    // An absolute label whose containing block is outside the scrollport escapes its clipping.
    let container = label.parentElement
    while (container && container !== row && position(container) === 'static') container = container.parentElement
    expect(container && position(container)).toMatch(/^(relative|absolute|fixed|sticky)$/)
  })

  it('use no blur, and only attribute selectors the session replay keeps', () => {
    for (const file of files) {
      const css = read(file)
      expect(css).not.toMatch(/backdrop-filter|filter:\s*blur/)
      for (const [, attribute] of css.matchAll(/\[([a-z-]+)[~|^$*]?=/g)) expect(REPLAY_KEPT_ATTRIBUTES.has(attribute), attribute).toBe(true)
      for (const [, transition] of css.matchAll(/transition:\s*([^;]+);/g)) expect(transition).toMatch(/^(none|(transform|opacity) )/)
    }
  })
})
