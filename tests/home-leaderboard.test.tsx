// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

// A test can hold one squad pool until it releases the gate. An unscheduled Daily duel reads its
// names from that pool, so holding it makes the names land after the leaderboard.
const heldPool = vi.hoisted(() => ({ league: null as string | null, gate: Promise.resolve() }))

vi.mock('../src/data/squads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/data/squads')>()
  return {
    ...actual,
    loadPool: async (...args: Parameters<typeof actual.loadPool>) => {
      if (args[0] === heldPool.league) await heldPool.gate
      return actual.loadPool(...args)
    },
  }
})

// The table of duel names the build writes into the Home chunk. The source module has none (the
// build plugin does not run here); a test sets one to stand for a built bundle.
const duelNamesTable = vi.hoisted(() => ({ value: null as import('../src/dailyDuelNames').DailyDuelNamesTable | null }))

vi.mock('../src/dailyDuelNamesTable', () => ({
  get DAILY_DUEL_NAMES_TABLE() { return duelNamesTable.value },
}))

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { getSupabase } from '../src/lib/supabase'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { L, setLang } from '../src/i18n'
import { Home } from '../src/screens/Home'
import {
  DAILY_GROUPS,
  DAILY_MODIFIER_FIRST_DAY_INDEX,
  dailyChallengeFor,
  dailyExtraChallengeFor,
  extraChallengeDayIndex,
  todaysChallenge,
} from '../src/engine/daily'
import {
  dailyChallengeIdentity,
  type DailyChallengeScoreRow,
  type DailyDuelResultRow,
} from '../src/dailyLeaderboard'
import { resetDailyHomeForTests } from '../src/dailyHome'
import { scheduledDailyDuelNames } from '../src/dailyDuelNames'
import { buildDailyDuelNamesTable } from '../src/dailyDuelNamesTableBuild'
import { dailyDuelDayIndexForDate, resolveDailyDuel, resolveDailyExtraDuel } from '../src/data/dailyDuels'
import { loadPool } from '../src/data/squads'
import { competitionName, isCupMode } from '../src/engine/sim'
import { declarations, parseRules } from './css-rules'
import { scopedStorageKey } from '../src/storageScope'
import { ENGINE_VERSION } from '../src/engine/engineVersion'

const mockedGetSupabase = vi.mocked(getSupabase)
const noop = () => {}
let intersectImmediately = true
let lastIntersectionObserver: IntersectionObserver | null = null

function rememberIntersectionObserver(observer: IntersectionObserver) {
  lastIntersectionObserver = observer
}

function intersectionEntry(target: Element, isIntersecting = true): IntersectionObserverEntry {
  return {
    target,
    isIntersecting,
    intersectionRatio: isIntersecting ? 1 : 0,
  } as IntersectionObserverEntry
}

class MockIntersectionObserver implements IntersectionObserver {
  readonly root: Element | Document | null = null
  readonly rootMargin: string
  readonly scrollMargin: string = '0px'
  readonly thresholds: ReadonlyArray<number> = []

  constructor(private readonly callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.rootMargin = options?.rootMargin ?? '0px'
    rememberIntersectionObserver(this)
  }

  observe(target: Element) {
    if (intersectImmediately) {
      this.callback([intersectionEntry(target)], this)
    }
  }

  unobserve() {}
  disconnect() {}
  takeRecords() { return [] }
}

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    provider: null,
    subscriptionActive: false,
    displayName: null,
    displayNameChangedAt: null,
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
    ...over,
  } as AuthValue
}

const row = (over: Partial<DailyChallengeScoreRow> = {}): DailyChallengeScoreRow => ({
  challenge_date: '2026-07-01',
  challenge_key: '2026-07-01:wc',
  pool: 'wc',
  daily_number: 16,
  league: 'wc2026',
  mode: 'worldcup',
  user_id: 'user-1',
  display_name: 'Craque',
  points: 9,
  wins: 3,
  draws: 0,
  losses: 1,
  goal_difference: 4,
  final_position: null,
  won_title: false,
  is_perfect: false,
  is_member: false,
  created_at: '2026-07-01T12:00:00.000Z',
  ...over,
})

type ListRange = () => Promise<{ data: DailyChallengeScoreRow[] | null; error: { message: string } | null }>

function listBuilder(data: DailyChallengeScoreRow[]) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    or: vi.fn(() => builder),
    order: vi.fn(() => builder),
    range: vi.fn<ListRange>(async () => ({ data, error: null })),
  }
  return builder
}

function renderHome(auth: AuthValue, onSignIn = noop) {
  return render(createElement(AuthCtx.Provider, { value: auth }, createElement(Home, {
    onStart: noop,
    onContinue: noop,
    onTrophies: noop,
    onMultiplayer: noop,
    onUpsell: noop,
    onSignIn,
  })))
}

function rankedRows(count: number, startRank = 1): DailyChallengeScoreRow[] {
  return Array.from({ length: count }, (_, index) => {
    const rank = startRank + index
    return row({
      user_id: `ranked-${rank}`,
      display_name: `Ranking ${rank}`,
      points: 100 - rank,
      wins: 12 - index,
      goal_difference: 40 - rank,
      created_at: `2026-07-01T12:00:${String(rank).padStart(2, '0')}.000Z`,
    })
  })
}

// A head-to-head tally where side A leads: 12 pickers at 11.5 avg pts against 9 at 9.
function duelTallyRows(): DailyDuelResultRow[] {
  return [
    {
      side: 'A', players: 12, total_wins: 48, avg_points: 11.5, win_share: 0.61,
      top_display_name: 'Craque', top_points: 18, top_side: 'A',
    },
    {
      side: 'B', players: 9, total_wins: 32, avg_points: 9, win_share: 0.39,
      top_display_name: 'Craque', top_points: 18, top_side: 'A',
    },
  ]
}

function challengeIdentity(challenge: ReturnType<typeof todaysChallenge>, slot: 'main' | 'extra' = 'main') {
  return dailyChallengeIdentity({
    dayIndex: challenge.dayIndex,
    pool: challenge.group,
    dailyNumber: challenge.number,
    league: challenge.league,
    mode: challenge.mode,
    slot,
  })
}

function agendaRow(challenge: ReturnType<typeof todaysChallenge>, slot: 'main' | 'extra') {
  const identity = challengeIdentity(challenge, slot)
  return {
    challenge_date: identity.challengeDate,
    slot,
    day_index: challenge.dayIndex,
    daily_number: challenge.number,
    pool: challenge.group,
    league: challenge.league,
    mode: challenge.mode,
    formation_id: challenge.formationId,
    style: challenge.style,
    seed: challenge.seed,
    stars: challenge.stars,
    encyclopedia: challenge.encyclopedia ?? null,
    duel: challenge.duel ?? null,
    etag: 'a'.repeat(64),
  }
}

function homeSnapshot(overrides: {
  rows?: DailyChallengeScoreRow[]
  ownRow?: DailyChallengeScoreRow | null
  attemptsUsed?: number
  yesterdayRows?: DailyDuelResultRow[]
  mainRows?: DailyDuelResultRow[]
  extraRows?: DailyDuelResultRow[]
  champion?: { display_name: string; user_key: string | null; total_points: number } | null
  monthChampion?: { month_start: string; display_name: string; user_key: string | null; total_points: number } | null
  clubs?: { rank: number; club_id: string; total_points: number; players: number; best_display_name: string }[]
} = {}) {
  const main = todaysChallenge('br', Date.now())
  const yesterday = dailyChallengeFor('br', main.dayIndex - 1)
  const extra = dailyExtraChallengeFor(extraChallengeDayIndex(Date.now()))
  const mainIdentity = challengeIdentity(main)
  const extraIdentity = extra ? challengeIdentity(extra, 'extra') : null
  return {
    day_key: mainIdentity.challengeDate,
    agenda: [
      agendaRow(main, 'main'),
      agendaRow(yesterday, 'main'),
      ...(extra ? [agendaRow(extra, 'extra')] : []),
    ],
    classic_champion: overrides.champion ?? null,
    month_champion: overrides.monthChampion ?? null,
    club_top: overrides.clubs ?? [],
    duel_results: {
      yesterday: overrides.yesterdayRows ?? [],
      main: overrides.mainRows ?? [],
      extra: overrides.extraRows ?? [],
    },
    slots: {
      main: {
        challenge_key: mainIdentity.challengeKey,
        attempts_used: overrides.attemptsUsed ?? 0,
        board: { rows: overrides.rows ?? [], own_row: overrides.ownRow ?? null },
      },
      extra: {
        challenge_key: extraIdentity?.challengeKey ?? null,
        attempts_used: 0,
        board: { rows: [], own_row: null },
      },
    },
    trophy_room: null,
  }
}

// No campaign open. supabase-js answers a call with a builder: awaited as it is, or after abortSignal().
function noPromoStatus() {
  const answer = Promise.resolve({ data: [], error: null })
  return Object.assign(answer, { abortSignal: () => answer })
}

function snapshotClient(
  overrides: Parameters<typeof homeSnapshot>[0] = {},
  from?: ReturnType<typeof vi.fn>,
) {
  const rpc = vi.fn<(name: string, ...rest: unknown[]) => Promise<{ data: ReturnType<typeof homeSnapshot>; error: null }>>(
    async () => ({ data: homeSnapshot(overrides), error: null }),
  )
  // The member line of the Home reads the campaign status through the same client. That read gets
  // an answer of its own (no campaign open), so `rpc` counts the Daily Challenge reads alone.
  const promoStatus = vi.fn(noPromoStatus)
  const route = (name: string, ...rest: unknown[]) => name === 'membership_promo_status' ? promoStatus() : rpc(name, ...rest)
  return { client: { rpc: route, ...(from ? { from } : {}) }, rpc, promoStatus }
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  vi.clearAllMocks()
  resetDailyHomeForTests()
  heldPool.league = null
  heldPool.gate = Promise.resolve()
  duelNamesTable.value = null
  intersectImmediately = true
  lastIntersectionObserver = null
  Object.defineProperty(window, 'IntersectionObserver', {
    configurable: true,
    writable: true,
    value: MockIntersectionObserver,
  })
  mockedGetSupabase.mockResolvedValue(snapshotClient().client as never)
})

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(window, 'requestIdleCallback')
  Reflect.deleteProperty(window, 'cancelIdleCallback')
  cleanup()
  vi.restoreAllMocks()
})

describe('Home Daily Challenge leaderboard', () => {
  it('loads existing results when the published agenda has no current slots', async () => {
    const snapshot = homeSnapshot()
    const missing = {
      ...snapshot,
      agenda: [],
      slots: {
        main: { ...snapshot.slots.main, challenge_key: null },
        extra: { ...snapshot.slots.extra, challenge_key: null },
      },
    }
    const leaderboard = listBuilder([row({ display_name: 'Resultado preservado' })])
    const from = vi.fn(() => leaderboard)
    const rpc = vi.fn(async (name: string) => ({
      data: name === 'daily_home_snapshot' ? missing : [],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc, from } as never)

    renderHome(authValue())

    await waitFor(() => expect(screen.getAllByText('Resultado preservado').length).toBeGreaterThan(0))
    expect(leaderboard.eq).toHaveBeenCalledWith(
      'challenge_key', challengeIdentity(todaysChallenge('br', Date.now())).challengeKey,
    )
    expect(rpc).toHaveBeenCalledWith('daily_duel_result', expect.any(Object))
  })

  it.each([
    [
      'pt',
      'como funciona?',
      'Pontos da campanha (3 por vitória, 1 por empate) mandam. Empatou, decide nesta ordem: saldo de gols, vitórias, título, campanha perfeita, melhor posição final, menos derrotas e menos empates; todo mundo joga o mesmo sorteio.',
    ],
    [
      'en',
      'how does scoring work?',
      'Campaign points (3 per win, 1 per draw) come first. Ties are broken, in order, by goal difference, wins, title, perfect campaign, better final position, fewer losses, then fewer draws; everyone plays the same draw.',
    ],
    [
      'es',
      '¿cómo funciona?',
      'Primero mandan los puntos de la campaña (3 por victoria, 1 por empate). Los empates se resuelven, en orden, por diferencia de goles, victorias, título, campaña perfecta, mejor posición final, menos derrotas y menos empates; todos juegan el mismo sorteo.',
    ],
  ] as const)('renders the localized ranking explainer in %s', (lang, toggle, copy) => {
    setLang(lang)
    intersectImmediately = false

    renderHome(authValue())

    const summary = screen.getByText(toggle, { selector: 'summary' })
    const details = summary.closest('details') as HTMLDetailsElement
    expect(details.open).toBe(false)
    fireEvent.click(summary)
    expect(details.open).toBe(true)
    expect(screen.getByText(copy)).toBeTruthy()
  })

  it('loads the first leaderboard page in the single Home snapshot', async () => {
    const { client, rpc, promoStatus } = snapshotClient({ rows: [row({ display_name: 'Visível', points: 11 })] })
    mockedGetSupabase.mockResolvedValue(client as never)

    renderHome(authValue())

    expect(await screen.findByText(/TOP 3 DE HOJE/)).toBeTruthy()
    expect(await screen.findByText('Visível')).toBeTruthy()
    expect(rpc).toHaveBeenCalledOnce()
    expect(rpc).toHaveBeenCalledWith('daily_home_snapshot', expect.any(Object))
    // The member line asks for the campaign status once, whatever else the Home loads.
    expect(promoStatus).toHaveBeenCalledOnce()
  })

  it('keeps loaded club results folded in the Daily accordion, in expandable details', async () => {
    const { client, rpc } = snapshotClient({
      rows: [row({ display_name: 'Craque do Dia', points: 12 })],
      clubs: [
        { rank: 1, club_id: 'flamengo', total_points: 45, players: 3, best_display_name: 'Rubro' },
        { rank: 2, club_id: 'palmeiras', total_points: 30, players: 1, best_display_name: 'Verde' },
        { rank: 3, club_id: 'bahia', total_points: 12, players: 2, best_display_name: 'Tricolor' },
      ],
    })
    mockedGetSupabase.mockResolvedValue(client as never)

    const { container } = renderHome(authValue())

    expect(await screen.findByText('Craque do Dia')).toBeTruthy()
    const clubs = await waitFor(() => {
      const block = container.querySelector('.daily-club-top')
      expect(block).not.toBeNull()
      return block as HTMLElement
    })
    expect(clubs.textContent).toContain('TOP 3 TIMES DE HOJE')
    const rows = [...clubs.querySelectorAll('.daily-club-top-row')].map((item) => item.textContent)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toContain('#1')
    expect(rows[0]).toContain('Flamengo')
    expect(rows[0]).toContain('45')
    expect(rows[0]).toContain('3 torcedores')
    expect(rows[1]).toContain('1 torcedor')
    // Late-loading extras must never stretch the Daily card: they stay in a folded details inside
    // its accordion.
    const details = clubs.closest('details') as HTMLDetailsElement
    expect(details).not.toBeNull()
    expect(details.open).toBe(false)
    expect(details.classList.contains('h1a-daily-details')).toBe(true)
    expect(details.parentElement?.closest('details.h1a-daily-more')).not.toBeNull()
    details.open = true
    expect(details.querySelectorAll('.daily-club-top-row')).toHaveLength(3)
    const playerTop = container.querySelector('.daily-ranking-top-list:not(.daily-club-top-list)') as HTMLElement
    expect(playerTop.compareDocumentPosition(clubs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(rpc).toHaveBeenCalledOnce()
  })

  it('hides the club block when no club scored today', async () => {
    const { client } = snapshotClient({ rows: [row({ display_name: 'Solo', points: 3 })] })
    mockedGetSupabase.mockResolvedValue(client as never)

    const { container } = renderHome(authValue())

    expect(await screen.findByText('Solo')).toBeTruthy()
    expect(container.querySelector('.daily-club-top')).toBeNull()
  })

  it.each([
    ['pt', 'Parabéns Bia 38 pela vitória em agosto!'],
    ['en', 'Congratulations Bia 38 on winning August!'],
    ['es', '¡Felicitaciones Bia 38 por la victoria en agosto!'],
  ] as const)('congratulates the previous-month champion with the month from the data in %s', async (lang, copy) => {
    setLang(lang)
    const { client } = snapshotClient({
      monthChampion: { month_start: '2026-08-01', display_name: 'Bia 38', user_key: null, total_points: 1954 },
    })
    mockedGetSupabase.mockResolvedValue(client as never)

    const { container } = renderHome(authValue())

    await waitFor(() => expect(container.querySelector('.daily-champion-note')?.textContent).toContain(copy))
  })

  it('names the month the server sends, so the banner changes with the data', async () => {
    const { client } = snapshotClient({
      monthChampion: { month_start: '2026-09-01', display_name: 'Nova Rainha', user_key: null, total_points: 700 },
    })
    mockedGetSupabase.mockResolvedValue(client as never)

    const { container } = renderHome(authValue())

    await waitFor(() => expect(container.querySelector('.daily-champion-note')?.textContent)
      .toContain('Parabéns Nova Rainha pela vitória em setembro!'))
    expect(container.querySelector('.daily-champion-note')?.textContent).not.toContain('julho')
  })

  it('does not wait for an intersection or fallback timer', async () => {
    intersectImmediately = false
    const { client, rpc } = snapshotClient({ rows: [row({ display_name: 'Immediate', points: 10 })] })
    mockedGetSupabase.mockResolvedValue(client as never)

    renderHome(authValue())

    expect(screen.getByText(/TOP 3 DE HOJE/)).toBeTruthy()
    expect(await screen.findByText('Immediate')).toBeTruthy()
    expect(rpc).toHaveBeenCalledOnce()
    expect(lastIntersectionObserver?.rootMargin).not.toBe('100px')
  })

  it('draws the three empty rows while the leaderboard loads and fills them in place', async () => {
    let answer: () => void = noop
    const held = new Promise<void>((resolve) => { answer = () => resolve() })
    const snapshot = homeSnapshot({
      rows: [
        row({ display_name: 'Rainha', points: 12, is_member: true }),
        row({ user_id: 'user-2', display_name: 'Craque', points: 9 }),
      ],
    })
    const rpc = vi.fn<(name: string, ...rest: unknown[]) => Promise<{ data: typeof snapshot; error: null }>>(async () => {
      await held
      return { data: snapshot, error: null }
    })
    // The member line of the Home reads the campaign status through the same client (#103); that
    // read gets its own answer, so `rpc` counts the Daily Challenge reads alone.
    const route = (name: string, ...rest: unknown[]) =>
      name === 'membership_promo_status' ? noPromoStatus() : rpc(name, ...rest)
    mockedGetSupabase.mockResolvedValue({ rpc: route } as never)

    const { container } = renderHome(authValue())
    const board = container.querySelector<HTMLElement>('.h1a-daily-board')!
    const list = () => board.querySelector('ol.daily-ranking-top-list')
    const rows = () => [...board.querySelectorAll('ol.daily-ranking-top-list > li')]
    const expand = () => board.querySelector<HTMLButtonElement>('.h1a-daily-expand-row > button.daily-ranking-expand')

    // Loading: the list of a leaderboard without results, marked busy.
    await waitFor(() => expect(rpc).toHaveBeenCalledOnce())
    expect(rpc).toHaveBeenCalledWith('daily_home_snapshot', expect.any(Object))
    const loadingList = list()
    expect(loadingList?.getAttribute('aria-busy')).toBe('true')
    expect(rows()).toHaveLength(3)
    for (const [index, item] of rows().entries()) {
      expect(item.className).toBe('daily-ranking-row daily-ranking-top-row is-empty')
      expect(item.textContent).toBe(`#${index + 1}——`)
    }
    // Screen readers still hear that it is loading; the line takes no room on screen.
    const loadingLine = within(board).getByText('Carregando ranking...')
    expect(loadingLine.className).toBe('h1a-sr')
    expect(board.getAttribute('aria-live')).toBe('polite')
    // The button's row is there, the button is neither shown nor reachable.
    expect(expand()?.classList.contains('is-pending')).toBe(true)
    expect(expand()?.disabled).toBe(true)
    expect(expand()?.getAttribute('aria-hidden')).toBe('true')
    expect(screen.queryByRole('button', { name: /ver ranking completo/i })).toBeNull()

    await act(async () => { answer() })

    // Ready: the same list and the same button, now with the results.
    expect(await within(board).findByText('Rainha')).toBeTruthy()
    expect(list()).toBe(loadingList)
    expect(list()?.getAttribute('aria-busy')).toBe('false')
    expect(rows()).toHaveLength(3)
    expect(rows().map((item) => item.classList.contains('is-empty'))).toEqual([false, false, true])
    expect(within(board).queryByText('Carregando ranking...')).toBeNull()
    expect(screen.getByRole('button', { name: /ver ranking completo/i })).toBe(expand())
    expect(expand()?.classList.contains('is-pending')).toBe(false)
    expect(expand()?.disabled).toBe(false)
    expect(expand()?.hasAttribute('aria-hidden')).toBe(false)
  })

  it('keeps the three empty rows and the button for a leaderboard without results', async () => {
    const { container } = renderHome(authValue())
    const board = container.querySelector<HTMLElement>('.h1a-daily-board')!

    expect(await screen.findByRole('button', { name: /ver ranking completo/i })).toBeTruthy()
    expect(board.querySelector('ol.daily-ranking-top-list')?.getAttribute('aria-busy')).toBe('false')
    expect(board.querySelectorAll('ol.daily-ranking-top-list > li.is-empty')).toHaveLength(3)
    // An empty leaderboard is a result, not a placeholder: its rows stay readable.
    expect(board.querySelectorAll('ol.daily-ranking-top-list > li[aria-hidden]')).toHaveLength(0)
    expect(within(board).queryByText('Carregando ranking...')).toBeNull()
  })

  it('hides the empty rows from screen readers only while the leaderboard loads', async () => {
    let answer: () => void = noop
    const held = new Promise<void>((resolve) => { answer = () => resolve() })
    const snapshot = homeSnapshot({ rows: [row({ display_name: 'Rainha', points: 12 })] })
    const rpc = vi.fn<(name: string, ...rest: unknown[]) => Promise<{ data: typeof snapshot; error: null }>>(async () => {
      await held
      return { data: snapshot, error: null }
    })
    // The member line of the Home reads the campaign status through the same client; that read
    // gets its own answer, so `rpc` counts the Daily Challenge reads alone.
    const route = (name: string, ...rest: unknown[]) =>
      name === 'membership_promo_status' ? noPromoStatus() : rpc(name, ...rest)
    mockedGetSupabase.mockResolvedValue({ rpc: route } as never)

    const { container } = renderHome(authValue())
    const board = container.querySelector<HTMLElement>('.h1a-daily-board')!
    const rows = () => [...board.querySelectorAll('ol.daily-ranking-top-list > li')]
    const hidden = () => rows().map((item) => item.getAttribute('aria-hidden'))

    // Loading: the three placeholders are out of the accessibility tree, the loading line is not.
    await waitFor(() => expect(rpc).toHaveBeenCalledOnce())
    expect(rpc).toHaveBeenCalledWith('daily_home_snapshot', expect.any(Object))
    expect(rows().map((item) => item.classList.contains('is-empty'))).toEqual([true, true, true])
    expect(hidden()).toEqual(['true', 'true', 'true'])
    expect(within(board).queryAllByRole('listitem')).toHaveLength(0)
    const loadingLine = within(board).getByText('Carregando ranking...')
    expect(loadingLine.className).toBe('h1a-sr')
    expect(loadingLine.closest('[aria-hidden="true"]')).toBeNull()
    expect(board.getAttribute('aria-live')).toBe('polite')

    await act(async () => { answer() })

    // Ready: one result and two empty rows, all of them read out as before.
    expect(await within(board).findByText('Rainha')).toBeTruthy()
    expect(rows().map((item) => item.classList.contains('is-empty'))).toEqual([false, true, true])
    expect(hidden()).toEqual([null, null, null])
    expect(within(board).getAllByRole('listitem')).toHaveLength(3)
  })

  it('replaces the rows with the unavailable line when the leaderboard fails', async () => {
    const failing = { ...listBuilder([]), range: vi.fn<ListRange>(async () => ({ data: null, error: { message: 'boom' } })) }
    failing.select.mockReturnValue(failing)
    failing.eq.mockReturnValue(failing)
    failing.or.mockReturnValue(failing)
    failing.order.mockReturnValue(failing)
    mockedGetSupabase.mockResolvedValue({
      rpc: vi.fn(async () => ({ data: null, error: { message: 'boom' } })),
      from: vi.fn(() => failing),
    } as never)

    const { container } = renderHome(authValue())
    const board = container.querySelector<HTMLElement>('.h1a-daily-board')!

    const line = await within(board).findByText('Ranking indisponível agora.')
    expect(line.className).toBe('daily-ranking-note')
    expect(board.querySelector('ol.daily-ranking-top-list')).toBeNull()
    expect(board.querySelector('.h1a-daily-expand-row')).toBeNull()
    expect(within(board).queryByText('Carregando ranking...')).toBeNull()
    expect(screen.queryByRole('button', { name: /ver ranking completo/i })).toBeNull()
  })

  it('takes the button row away while the full leaderboard is open', async () => {
    mockedGetSupabase.mockResolvedValue(snapshotClient({ rows: rankedRows(10) }).client as never)

    const { container } = renderHome(authValue())
    const row2 = () => container.querySelector('.h1a-daily-board .h1a-daily-expand-row')

    fireEvent.click(await screen.findByRole('button', { name: /ver ranking completo/i }))
    expect(await screen.findByText('Ranking 10')).toBeTruthy()
    expect(row2()).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /fechar ranking/i }))
    expect(row2()?.querySelector('button')).toBe(screen.getByRole('button', { name: /ver ranking completo/i }))
  })

  it('renders public ranking rows with the existing member badge style', async () => {
    mockedGetSupabase.mockResolvedValue(snapshotClient({
      rows: [
        row({ display_name: 'Rainha', points: 12, wins: 4, goal_difference: 7, won_title: true, is_member: true }),
        row({ user_id: 'user-2', display_name: 'Craque', points: 9 }),
      ],
    }).client as never)

    const { container } = renderHome(authValue())

    expect(await screen.findByText(/TOP 3 DE HOJE/)).toBeTruthy()
    expect(await screen.findByText('Rainha')).toBeTruthy()
    expect(screen.getByText('Craque')).toBeTruthy()
    expect(screen.getByRole('button', { name: /ver ranking completo/i })).toBeTruthy()
    expect(container.querySelector('.daily-ranking-member')?.textContent).toContain('membro')
  })

  it('collapses the daily leaderboard to the top three by default', async () => {
    mockedGetSupabase.mockResolvedValue(snapshotClient({ rows: rankedRows(10) }).client as never)

    renderHome(authValue())

    expect(await screen.findByText('Ranking 1')).toBeTruthy()
    expect(screen.getByText('Ranking 2')).toBeTruthy()
    expect(screen.getByText('Ranking 3')).toBeTruthy()
    expect(screen.queryByText('Ranking 4')).toBeNull()
    expect(screen.getByRole('button', { name: /ver ranking completo/i })).toBeTruthy()
  })

  it('expands the first leaderboard page to ten rows and can collapse again', async () => {
    mockedGetSupabase.mockResolvedValue(snapshotClient({ rows: rankedRows(10) }).client as never)

    renderHome(authValue())

    // The redesigned Home exposes this action before the snapshot has loaded.
    expect(await screen.findByText('Ranking 1')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /ver ranking completo/i }))

    expect(await screen.findByText('Ranking 10')).toBeTruthy()
    expect(screen.getByText('#10')).toBeTruthy()
    expect(screen.getByText(/página 1/i)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /fechar ranking/i }))
    expect(screen.queryByText('Ranking 4')).toBeNull()
  })

  it('keeps the expanded leaderboard open when the duel names load after it', async () => {
    // An unscheduled duel takes its names from the squad pool, a lazy chunk that can land after
    // the snapshot. Hold that pool until the leaderboard is open.
    const now = Date.UTC(2026, 10, 5, 12, 0, 0)
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const challenge = todaysChallenge('br', now)
    expect(challenge.duel).toBeDefined()
    expect(scheduledDailyDuelNames(challenge)).toBeNull()
    let releasePool: () => void = noop
    heldPool.league = challenge.duel!.pool
    heldPool.gate = new Promise<void>((resolve) => { releasePool = () => resolve() })
    const { client, rpc } = snapshotClient({ rows: rankedRows(10), mainRows: duelTallyRows() })
    mockedGetSupabase.mockResolvedValue(client as never)

    const { container } = renderHome(authValue())
    const title = () => container.querySelector('#home-daily-title')

    expect(await screen.findByText('Ranking 1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /ver ranking completo/i }))
    expect(await screen.findByText('Ranking 10')).toBeTruthy()
    expect(title()?.classList.contains('is-pending')).toBe(true)

    releasePool()

    // The tally needs the names, so it shows up once they land.
    expect(await screen.findByLabelText('Placar do duelo')).toBeTruthy()
    expect(title()?.classList.contains('is-duel')).toBe(true)
    expect(title()?.classList.contains('is-pending')).toBe(false)
    expect(screen.getByText('Ranking 10')).toBeTruthy()
    expect(screen.getByRole('button', { name: /fechar ranking/i })).toBeTruthy()
    expect(rpc).toHaveBeenCalledOnce()
  })

  it('fetches and caches leaderboard pages with absolute ranks', async () => {
    const secondPage = listBuilder(rankedRows(5, 11))
    const from = vi.fn().mockReturnValue(secondPage)
    mockedGetSupabase.mockResolvedValue(snapshotClient({ rows: rankedRows(10) }, from).client as never)

    renderHome(authValue())

    expect(await screen.findByText('Ranking 1')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /ver ranking completo/i }))
    fireEvent.click(await screen.findByRole('button', { name: /próxima/i }))

    expect(await screen.findByText('Ranking 11')).toBeTruthy()
    expect(screen.getByText('#11')).toBeTruthy()
    expect(screen.queryByText('Ranking 10')).toBeNull()
    expect(secondPage.range).toHaveBeenCalledWith(10, 19)
    expect((screen.getByRole('button', { name: /próxima/i }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /anterior/i }))
    expect((await screen.findAllByText('Ranking 1')).length).toBe(2)
    expect(from).toHaveBeenCalledOnce()
  })

  it('shows the signed-in user row outside the top list and opens account prompt for anonymous users', async () => {
    const onSignIn = vi.fn()
    const wakeAuth = vi.fn()
    mockedGetSupabase.mockResolvedValue(snapshotClient({
      rows: [row({ display_name: 'Topo', points: 12 })],
      ownRow: row({ user_id: 'me', display_name: 'Meu Nick', points: 6 }),
    }).client as never)

    renderHome(authValue({ userId: 'me', email: 'me@test.local', isRegistered: true, wakeAuth }))

    fireEvent.click(await screen.findByRole('button', { name: /ver ranking completo/i }))
    expect(await screen.findByText('Sua melhor campanha')).toBeTruthy()
    expect(screen.getByText('Meu Nick')).toBeTruthy()

    cleanup()
    resetDailyHomeForTests()
    mockedGetSupabase.mockResolvedValue(snapshotClient().client as never)
    renderHome(authValue({ wakeAuth }), onSignIn)

    fireEvent.click(await screen.findByRole('button', { name: /ver ranking completo/i }))
    const prompt = await screen.findByRole('button', { name: /Entre para aparecer no ranking/i })
    fireEvent.click(prompt)
    expect(wakeAuth).toHaveBeenCalled()
    expect(onSignIn).toHaveBeenCalled()
  })
})

describe('Home Daily Duel hero', () => {
  it('shows and launches the seeded Stars and Encyclopedia modifiers', () => {
    const challenge = Array.from({ length: 200 }, (_, offset) => (
      dailyChallengeFor('wc', DAILY_MODIFIER_FIRST_DAY_INDEX + offset)
    )).find((candidate) => candidate.stars && candidate.encyclopedia === true)
    expect(challenge).toBeDefined()
    if (!challenge) throw new Error('expected a Stars + Encyclopedia Daily in the modifier horizon')
    vi.spyOn(Date, 'now').mockReturnValue(challenge.dayIndex * 24 * 3_600_000 + 12 * 3_600_000)
    intersectImmediately = false
    const onStart = vi.fn()

    const view = render(createElement(AuthCtx.Provider, { value: authValue() }, createElement(Home, {
      onStart,
      onContinue: noop,
      onTrophies: noop,
      onMultiplayer: noop,
      onUpsell: noop,
    })))

    const meta = view.container.querySelector('.home-daily-card p.daily-meta')
    expect(meta?.textContent).toContain(`⭐ ${L('Estrelas', 'Stars', 'Estrellas')}`)
    expect(meta?.textContent).toContain(`📖 ${L('Enciclopédia', 'Encyclopedia', 'Enciclopedia')}`)
    fireEvent.click(screen.getByRole('button', { name: L('JOGAR O DESAFIO →', 'PLAY THE CHALLENGE →', 'JUGAR EL DESAFÍO →') }))
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({
      stars: true,
      encyclopedia: true,
      daily: challenge.number,
    }))
  })

  it('shows the compact extra-slot Season meta in decision order and only warns gated users', () => {
    const challenge = Array.from({ length: 200 }, (_, offset) => (
      dailyExtraChallengeFor(DAILY_MODIFIER_FIRST_DAY_INDEX + offset)
    )).find((candidate) => candidate?.mode === 'season' && candidate.stars && candidate.encyclopedia !== null)
    expect(challenge).toBeDefined()
    if (!challenge) throw new Error('expected a modified extra-slot Season in the modifier horizon')
    vi.spyOn(Date, 'now').mockReturnValue(challenge.dayIndex * 24 * 3_600_000 + 16 * 3_600_000)
    intersectImmediately = false

    const free = renderHome(authValue())
    fireEvent.click(screen.getByRole('tab', { name: /Extra/i }))
    const freeMeta = free.container.querySelector('.home-daily-card p.daily-meta')
    const seasonHint = L('38 rodadas + copas', '38 rounds + cups', '38 jornadas + copas')
    const starsChip = `⭐ ${L('Estrelas', 'Stars', 'Estrellas')}`
    const editionChip = challenge.encyclopedia
      ? `📖 ${L('Enciclopédia', 'Encyclopedia', 'Enciclopedia')}`
      : L('Clássico', 'Classic', 'Clásico')
    const membersChip = `★ ${L('só pra membros', 'members only', 'solo para miembros')}`
    const playsLeft = L(
      '1 jogada restante neste extra',
      '1 play left in this extra',
      '1 jugada restante en este extra',
    )
    const freeMetaText = freeMeta?.textContent ?? ''
    expect(freeMetaText).toContain(seasonHint)
    expect(freeMetaText).toContain(membersChip)
    expect(freeMetaText.indexOf(seasonHint)).toBeLessThan(freeMetaText.indexOf(starsChip))
    expect(freeMetaText.indexOf(starsChip)).toBeLessThan(freeMetaText.indexOf(editionChip))
    expect(freeMetaText.indexOf(editionChip)).toBeLessThan(freeMetaText.indexOf(membersChip))
    // Home 1A: the attempt count sits next to the play button, not in the meta line.
    expect(freeMetaText).not.toContain(playsLeft)
    expect(screen.getByRole('button', {
      name: new RegExp(L('LIBERAR DESAFIO', 'UNLOCK CHALLENGE', 'LIBERAR DESAFÍO'), 'i'),
    })).toBeTruthy()

    cleanup()
    const member = renderHome(authValue({ paid: true, subscriptionActive: true }))
    fireEvent.click(screen.getByRole('tab', { name: /Extra/i }))
    expect(member.container.querySelector('.home-daily-card p.daily-meta')?.textContent)
      .not.toContain(membersChip)
    expect(screen.getByRole('button', {
      name: L('JOGAR O DESAFIO →', 'PLAY THE CHALLENGE →', 'JUGAR EL DESAFÍO →'),
    })).toBeTruthy()
    expect(member.container.querySelector('.h1a-daily-attempts')?.textContent).toBe(L(
      '★ 2 tentativas neste extra',
      '★ 2 attempts in this extra',
      '★ 2 intentos en este extra',
    ))
    expect(screen.queryByRole('button', {
      name: new RegExp(L('LIBERAR DESAFIO', 'UNLOCK CHALLENGE', 'LIBERAR DESAFÍO'), 'i'),
    })).toBeNull()
  })

  it('keeps cache-hit tally fetches bounded while switching between scheduled duel tabs', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(Date.UTC(2026, 6, 18, 10, 0, 0)))
    intersectImmediately = false
    const rows = duelTallyRows()
    const { client, rpc } = snapshotClient({ yesterdayRows: rows, mainRows: rows, extraRows: rows })
    mockedGetSupabase.mockResolvedValue(client as never)

    renderHome(authValue({ cloudEnabled: true }))
    const settle = async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
    }

    await settle()
    fireEvent.click(screen.getByRole('tab', { name: /Extra/i }))
    await settle()
    fireEvent.click(screen.getByRole('tab', { name: /Principal/i }))
    await settle()

    expect(rpc).toHaveBeenCalledOnce()
  })

  it('shows today\'s matchup and explainer plus yesterday\'s localized aggregate strip', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 6, 18, 12, 0, 0))
    const rows = duelTallyRows()
    mockedGetSupabase.mockResolvedValue(snapshotClient({ yesterdayRows: rows, mainRows: rows }).client as never)

    const { container } = renderHome(authValue())

    expect(await screen.findByRole('heading', { name: '🇦🇷 Enzo Fernández × Rodri 🇪🇸' })).toBeTruthy()
    expect(await screen.findByText(L(
      'escolha seu lado no draft — os dois entram com o mesmo overall',
      'pick your side in the draft — both enter with the same overall',
      'elige tu lado en el sorteo — ambos entran con el mismo overall',
    ))).toBeTruthy()
    expect(container.querySelector('.daily-meta.has-duel')?.textContent).toContain('Copa do Mundo 2026 · Cartola')
    expect(await screen.findByText('ontem: 🇦🇷 Emiliano Martínez 61% × 39% Unai Simón 🇪🇸 · melhor: Craque 18 pts')).toBeTruthy()
    const board = await screen.findByLabelText('Placar do duelo')
    expect(board.textContent).toContain('👑 🇦🇷 Enzo Fernández')
    expect(board.textContent).toContain('12 pts méd · 61% vitórias · 12 jogadores')
    expect(board.textContent).toContain('9 pts méd · 39% vitórias · 9 jogadores')
  })

  it('shows the per-side overall explainer synchronously for an unequalized scheduled duel', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 7, 4, 12, 0, 0))

    renderHome(authValue())

    expect(screen.getByRole('heading', { name: 'Capone × Marques' })).toBeTruthy()
    expect(screen.getByText(L(
      'escolha seu lado no draft — cada um entra com o overall dele',
      'pick your side in the draft — each enters with his own overall',
      'elige tu lado en el sorteo — cada uno entra con su propio overall',
    ))).toBeTruthy()
    expect(screen.queryByText(L(
      'escolha seu lado no draft — os dois entram com o mesmo overall',
      'pick your side in the draft — both enter with the same overall',
      'elige tu lado en el sorteo — ambos entran con el mismo overall',
    ))).toBeNull()
  })

  it('hides yesterday\'s strip when the aggregate has no participants', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 6, 18, 12, 0, 0))
    mockedGetSupabase.mockResolvedValue(snapshotClient({
      yesterdayRows: [
        { side: 'A', players: 0, total_wins: 0, avg_points: 0, win_share: 0, top_display_name: null, top_points: null, top_side: null },
        { side: 'B', players: 0, total_wins: 0, avg_points: 0, win_share: 0, top_display_name: null, top_points: null, top_side: null },
      ],
    }).client as never)

    renderHome(authValue())

    await waitFor(() => expect(screen.queryByText(/Carregando ranking/i)).toBeNull())
    expect(screen.queryByText(/^ontem:/i)).toBeNull()
  })

  it('shows the first extra duel locked with a countdown before 15:00 UTC', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 6, 18, 14, 0, 0))
    const { container } = renderHome(authValue())

    fireEvent.click(screen.getByRole('tab', { name: /🔒 Extra · 12h/i }))

    expect(await screen.findByRole('heading', { name: '🇬🇧 Jude Bellingham × Kylian Mbappé 🇫🇷' })).toBeTruthy()
    expect(screen.getByText(/LIBERA ÀS 12H DE BRASÍLIA/)).toBeTruthy()
    expect(container.querySelector('.home-daily-actions .daily-play')).toBeNull()
    expect(container.querySelector('.daily-timer')?.textContent).toContain('libera em')
  })

  it('opens the extra after 15:00 UTC and starts it with its slot marker and tally slice', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 6, 18, 16, 0, 0))
    const onStart = vi.fn()
    const { client, rpc } = snapshotClient()
    mockedGetSupabase.mockResolvedValue(client as never)
    const view = render(createElement(AuthCtx.Provider, { value: authValue() }, createElement(Home, {
      onStart,
      onContinue: noop,
      onTrophies: noop,
      onMultiplayer: noop,
      onUpsell: noop,
    })))

    fireEvent.click(screen.getByRole('tab', { name: /Extra · 12h/i }))
    expect(await screen.findByRole('heading', { name: '🇬🇧 Jude Bellingham × Kylian Mbappé 🇫🇷' })).toBeTruthy()
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('.home-daily-actions .daily-play')!)

    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({
      dailySlot: 'x',
      dailyAttempt: 1,
      daily: expect.any(Number),
    }))
    expect(rpc).toHaveBeenCalledOnce()
  })
})

describe('Home Daily Duel hero: names that land after mount', () => {
  // Every day from 2026-10-18 on is an unscheduled duel: its names come from the squad pool.
  const unscheduledNow = Date.UTC(2026, 10, 5, 12, 0, 0)
  const card = (container: HTMLElement) => ({
    title: container.querySelector('#home-daily-title') as HTMLElement,
    meta: container.querySelector('.home-daily-card .daily-meta') as HTMLElement,
  })

  it('has the duel title and meta line from the first render and only fills in the names', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(unscheduledNow)
    const challenge = todaysChallenge('br', unscheduledNow)
    expect(challenge.duel).toBeDefined()
    expect(scheduledDailyDuelNames(challenge)).toBeNull()
    const competition = competitionName(challenge.league, challenge.mode)
    let releasePool: () => void = noop
    heldPool.league = challenge.duel!.pool
    heldPool.gate = new Promise<void>((resolve) => { releasePool = () => resolve() })
    mockedGetSupabase.mockResolvedValue(snapshotClient({ rows: rankedRows(3), mainRows: duelTallyRows() }).client as never)

    const { container } = renderHome(authValue())
    const { title, meta } = card(container)

    // Synchronously after the first render: the duel shape is there, the names are not.
    expect(title.className.split(/\s+/).filter(Boolean)).toEqual(['daily-comp', 'is-duel', 'is-pending'])
    expect(title.querySelector('.daily-duel-pending')?.getAttribute('aria-hidden')).toBe('true')
    expect(title.querySelectorAll('.daily-duel-pending i')).toHaveLength(2)
    expect(screen.getByRole('heading', { level: 1, name: competition })).toBe(title)
    expect(meta.classList.contains('has-duel')).toBe(true)
    const metaAtMount = meta.textContent
    expect(metaAtMount?.startsWith(`${competition} · Cartola · `)).toBe(true)

    // The players count comes with the tally, not with the names.
    expect(await screen.findByText('Ranking 1')).toBeTruthy()
    const played = container.querySelector('.h1a-daily-played')
    expect(played?.textContent).toBe('21 jogaram')
    expect(title.classList.contains('is-pending')).toBe(true)

    releasePool()
    await waitFor(() => expect(title.classList.contains('is-pending')).toBe(false))
    expect(container.querySelector('.h1a-daily-played')).toBe(played)

    const squads = await loadPool(challenge.duel!.pool, challenge.mode === 'season' ? false : isCupMode(challenge.mode), ENGINE_VERSION)
    const duel = resolveDailyDuel(challenge.dayIndex, squads)
    expect(title.className.split(/\s+/).filter(Boolean)).toEqual(['daily-comp', 'is-duel'])
    expect(title.textContent).toBe(`${duel.A.playerName} × ${duel.B.playerName}`)
    expect(title.childElementCount).toBe(0)
    expect(meta.classList.contains('has-duel')).toBe(true)
    expect(meta.textContent).toBe(metaAtMount)
  })

  it('puts the competition in the box of the title when the squad pool of the duel does not load', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(unscheduledNow)
    const challenge = todaysChallenge('br', unscheduledNow)
    const competition = competitionName(challenge.league, challenge.mode)
    let failPool: () => void = noop
    heldPool.league = challenge.duel!.pool
    heldPool.gate = new Promise<void>((_, reject) => { failPool = () => reject(new Error('offline')) })

    const { container } = renderHome(authValue())
    const { title, meta } = card(container)
    expect(title.className.split(/\s+/).filter(Boolean)).toEqual(['daily-comp', 'is-duel', 'is-pending'])
    const metaAtMount = meta.textContent

    failPool()
    await waitFor(() => expect(title.classList.contains('is-pending')).toBe(false))

    // Still the duel title, and still with the bars in it (unseen: they hold its lines), so the
    // card keeps the height it had while it waited. The meta line does not change either.
    expect(title.className.split(/\s+/).filter(Boolean)).toEqual(['daily-comp', 'is-duel', 'is-unnamed'])
    expect([...title.children].map((child) => [child.className, child.getAttribute('aria-hidden')])).toEqual([
      ['', null],
      ['daily-duel-pending', 'true'],
    ])
    expect(title.firstElementChild?.textContent).toBe(competition)
    expect(title.querySelectorAll('.daily-duel-pending i')).toHaveLength(2)
    expect(screen.getByRole('heading', { level: 1, name: competition })).toBe(title)
    expect(meta.classList.contains('has-duel')).toBe(true)
    expect(meta.textContent).toBe(metaAtMount)
    expect(metaAtMount?.startsWith(`${competition} · Cartola · `)).toBe(true)
  })

  it('renders a scheduled duel with its names on the first render, as before', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 6, 18, 12, 0, 0))

    const { container } = renderHome(authValue())
    const { title, meta } = card(container)

    expect(title.className.split(/\s+/).filter(Boolean)).toEqual(['daily-comp', 'is-duel'])
    expect(title.textContent).toBe('🇦🇷 Enzo Fernández × Rodri 🇪🇸')
    expect(title.childElementCount).toBe(0)
    expect(meta.textContent?.startsWith('Copa do Mundo 2026 · Cartola · ')).toBe(true)
  })

  it('keeps the plain competition title on a day without a duel, as before', async () => {
    const now = Date.UTC(2026, 6, 1, 12, 0, 0)
    vi.spyOn(Date, 'now').mockReturnValue(now)
    // Before the Duel cutover each pool had its own Daily, none of them a duel.
    const challenges = DAILY_GROUPS.map((group) => todaysChallenge(group, now))
    expect(challenges.every((challenge) => challenge.duel === undefined)).toBe(true)

    const { container } = renderHome(authValue())
    const { title, meta } = card(container)
    const plain = () => {
      expect(title.className.trim()).toBe('daily-comp')
      expect(challenges.map((challenge) => competitionName(challenge.league, challenge.mode))).toContain(title.textContent)
      expect(title.childElementCount).toBe(0)
      expect(meta.classList.contains('has-duel')).toBe(false)
      expect(meta.textContent?.startsWith('Cartola · ')).toBe(true)
    }
    plain()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    plain()
  })

  it('sizes the placeholder with the title font, so it holds at every width', () => {
    const rules = parseRules(readFileSync(resolve(__dirname, '../src/screens/Home.css'), 'utf8'))
    const pending = rules.filter((rule) => /daily-comp\S*\.is-pending|daily-duel-pending/.test(rule.selector))
    expect(pending.map((rule) => [rule.media, rule.selector])).toEqual([
      [null, '.home-1a .home-daily-card .daily-duel-pending'],
      [null, '.home-1a .home-daily-card .daily-duel-pending i'],
      [null, '.home-1a .home-daily-card .daily-comp.is-unnamed .daily-duel-pending'],
    ])
    // Nothing restyles the title box while the names are pending: it is the final duel title.
    for (const rule of pending) expect(rule.body).not.toMatch(/font-size|line-height|margin|padding|min-height/)
    const bar = Object.fromEntries(declarations(pending[1].body).map(({ property, value }) => [property, value]))
    expect(bar.display).toBe('inline-block')
    expect(bar.width).toMatch(/^[\d.]+em$/)
    expect(bar.height).toMatch(/^[\d.]+em$/)
    // Two bars and the " × " (0.81em in Anton) add up to the median duel title, 11.69em.
    expect(2 * parseFloat(bar.width) + 0.81).toBeCloseTo(11.69, 2)
    expect(parseFloat(bar.height)).toBeLessThan(1)
  })

  it('keeps the bars in the title, unseen, under the competition of a duel whose pool failed', () => {
    const rules = parseRules(readFileSync(resolve(__dirname, '../src/screens/Home.css'), 'utf8'))
    const unnamed = rules.filter((rule) => rule.selector.includes('is-unnamed'))
    const body = (rule: (typeof unnamed)[number]) => Object.fromEntries(declarations(rule.body).map(({ property, value }) => [property, value]))
    // The competition and the bars share one grid cell: the taller of the two gives the height.
    expect(unnamed.map((rule) => [rule.media, rule.selector, body(rule)])).toEqual([
      [null, '.home-1a .home-daily-card .daily-comp.is-unnamed', { display: 'grid' }],
      [null, '.home-1a .home-daily-card .daily-comp.is-unnamed > *', { 'grid-area': '1 / 1' }],
      [null, '.home-1a .home-daily-card .daily-comp.is-unnamed .daily-duel-pending', { visibility: 'hidden' }],
    ])
  })
})

describe('Home Daily Duel hero: names from the table of the build', () => {
  // Every day from 2026-10-18 on is an unscheduled duel: its names come from the squad pool.
  const unscheduledNow = Date.UTC(2026, 10, 5, 12, 0, 0)
  const card = (container: HTMLElement) => ({
    title: container.querySelector('#home-daily-title') as HTMLElement,
    meta: container.querySelector('.home-daily-card .daily-meta') as HTMLElement,
  })
  const classes = (element: HTMLElement) => element.className.split(/\s+/).filter(Boolean)
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
  function holdPool(league: string) {
    let release: () => void = noop
    let fail: () => void = noop
    heldPool.league = league
    heldPool.gate = new Promise<void>((resolve, reject) => {
      release = () => resolve()
      fail = () => reject(new Error('offline'))
    })
    return { release: () => release(), fail: () => fail() }
  }

  it('has the names on the first render, before the squad pool lands, and keeps them when it does', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(unscheduledNow)
    const challenge = todaysChallenge('br', unscheduledNow)
    expect(challenge.duel).toBeDefined()
    expect(scheduledDailyDuelNames(challenge)).toBeNull()
    const competition = competitionName(challenge.league, challenge.mode)
    // What the pool gives for the day, read before the pool is held.
    const squads = await loadPool(challenge.duel!.pool, challenge.mode === 'season' ? false : isCupMode(challenge.mode), ENGINE_VERSION)
    const duel = resolveDailyDuel(challenge.dayIndex, squads)
    const names = `${duel.A.playerName} × ${duel.B.playerName}`
    duelNamesTable.value = await buildDailyDuelNamesTable(challenge.dayIndex - 1, 3)
    const pool = holdPool(challenge.duel!.pool)
    mockedGetSupabase.mockResolvedValue(snapshotClient({ rows: rankedRows(3), mainRows: duelTallyRows() }).client as never)

    const { container } = renderHome(authValue())
    const { title, meta } = card(container)

    // Synchronously after the first render: the final title, no placeholder.
    expect(classes(title)).toEqual(['daily-comp', 'is-duel'])
    expect(title.textContent).toBe(names)
    expect(title.childElementCount).toBe(0)
    expect(container.querySelector('.daily-duel-pending')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: names })).toBe(title)
    expect(meta.classList.contains('has-duel')).toBe(true)
    const metaAtMount = meta.textContent
    expect(metaAtMount?.startsWith(`${competition} · Cartola · `)).toBe(true)

    // The duel tally comes with the leaderboard and no longer waits for the pool.
    expect(await screen.findByText('Ranking 1')).toBeTruthy()
    const board = await screen.findByLabelText('Placar do duelo')
    expect(board.textContent).toContain(duel.A.playerName)
    expect(board.textContent).toContain(duel.B.playerName)

    pool.release()
    await settle()

    expect(classes(title)).toEqual(['daily-comp', 'is-duel'])
    expect(title.textContent).toBe(names)
    expect(title.childElementCount).toBe(0)
    expect(meta.textContent).toBe(metaAtMount)
    expect(screen.getByLabelText('Placar do duelo')).toBe(board)
  })

  it('lets the squad pool have the last word when it disagrees with the table', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(unscheduledNow)
    const challenge = todaysChallenge('br', unscheduledNow)
    const squads = await loadPool(challenge.duel!.pool, challenge.mode === 'season' ? false : isCupMode(challenge.mode), ENGINE_VERSION)
    const duel = resolveDailyDuel(challenge.dayIndex, squads)
    duelNamesTable.value = { from: challenge.dayIndex, main: [['Nome Antigo', 'Outro Nome']], extra: [null] }
    const pool = holdPool(challenge.duel!.pool)

    const { container } = renderHome(authValue())
    const { title } = card(container)
    expect(title.textContent).toBe('Nome Antigo × Outro Nome')

    pool.release()
    await waitFor(() => expect(title.textContent).toBe(`${duel.A.playerName} × ${duel.B.playerName}`))
    expect(classes(title)).toEqual(['daily-comp', 'is-duel'])
  })

  it('keeps the names of the table when the squad pool does not load', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(unscheduledNow)
    const challenge = todaysChallenge('br', unscheduledNow)
    duelNamesTable.value = await buildDailyDuelNamesTable(challenge.dayIndex, 1)
    const [nameA, nameB] = duelNamesTable.value.main[0]!
    const pool = holdPool(challenge.duel!.pool)

    const { container } = renderHome(authValue())
    const { title, meta } = card(container)
    expect(title.textContent).toBe(`${nameA} × ${nameB}`)
    const metaAtMount = meta.textContent

    pool.fail()
    await settle()

    expect(classes(title)).toEqual(['daily-comp', 'is-duel'])
    expect(title.textContent).toBe(`${nameA} × ${nameB}`)
    expect(title.childElementCount).toBe(0)
    expect(meta.textContent).toBe(metaAtMount)
  })

  it('has the names of the extra duel as soon as its tab opens', async () => {
    // After 15:00 UTC the extra of the day is open.
    const now = Date.UTC(2026, 10, 5, 16, 0, 0)
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const main = todaysChallenge('br', now)
    const extra = dailyExtraChallengeFor(extraChallengeDayIndex(now))!
    expect(extra.duel).toBeDefined()
    expect(scheduledDailyDuelNames(extra, 'extra')).toBeNull()
    const squads = await loadPool(extra.duel!.pool, extra.mode === 'season' ? false : isCupMode(extra.mode), ENGINE_VERSION)
    const duel = resolveDailyExtraDuel(extra.dayIndex, squads)
    duelNamesTable.value = await buildDailyDuelNamesTable(main.dayIndex - 1, 3)
    const [mainA, mainB] = duelNamesTable.value.main[1]!
    const pool = holdPool(extra.duel!.pool)

    const { container } = renderHome(authValue())
    expect(card(container).title.textContent).toBe(`${mainA} × ${mainB}`)

    fireEvent.click(screen.getByRole('tab', { name: /Extra · 12h/i }))

    const { title } = card(container)
    expect(classes(title)).toEqual(['daily-comp', 'is-duel'])
    expect(title.textContent).toBe(`${duel.A.playerName} × ${duel.B.playerName}`)
    expect(title.textContent).not.toBe(`${mainA} × ${mainB}`)
    expect(container.querySelector('.daily-duel-pending')).toBeNull()
    pool.release()
    await settle()
    expect(title.textContent).toBe(`${duel.A.playerName} × ${duel.B.playerName}`)
  })

  it('waits for the squad pool, with the placeholder, on a day the table does not cover', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(unscheduledNow)
    const challenge = todaysChallenge('br', unscheduledNow)
    const competition = competitionName(challenge.league, challenge.mode)
    const squads = await loadPool(challenge.duel!.pool, challenge.mode === 'season' ? false : isCupMode(challenge.mode), ENGINE_VERSION)
    const duel = resolveDailyDuel(challenge.dayIndex, squads)

    // A bundle built more than two months ago, one built for later days, and a day the build left out.
    const tables = [
      { from: challenge.dayIndex - 62, main: Array.from({ length: 62 }, () => ['Nome Antigo', 'Outro Nome'] as const), extra: [] },
      { from: challenge.dayIndex + 1, main: [['Nome Antigo', 'Outro Nome'] as const], extra: [] },
      { from: challenge.dayIndex, main: [null], extra: [['Nome Antigo', 'Outro Nome'] as const] },
    ]
    for (const table of tables) {
      duelNamesTable.value = table
      const pool = holdPool(challenge.duel!.pool)
      const view = renderHome(authValue())
      const { title } = card(view.container)

      expect(classes(title)).toEqual(['daily-comp', 'is-duel', 'is-pending'])
      expect(title.querySelectorAll('.daily-duel-pending i')).toHaveLength(2)
      expect(screen.getByRole('heading', { level: 1, name: competition })).toBe(title)

      pool.release()
      await waitFor(() => expect(title.textContent).toBe(`${duel.A.playerName} × ${duel.B.playerName}`))
      expect(classes(title)).toEqual(['daily-comp', 'is-duel'])
      view.unmount()
    }
  })

  it('does not ask the table on a scheduled day or on a day without a duel', () => {
    for (const now of [Date.UTC(2026, 6, 18, 12, 0, 0), Date.UTC(2026, 6, 1, 12, 0, 0)]) {
      vi.spyOn(Date, 'now').mockReturnValue(now)
      const challenge = todaysChallenge('br', now)
      // A table that wrongly has an entry for the day: the plan of the day wins.
      duelNamesTable.value = { from: challenge.dayIndex, main: [['Nome Antigo', 'Outro Nome']], extra: [['Nome Antigo', 'Outro Nome']] }
      const view = renderHome(authValue())
      const { title } = card(view.container)
      expect(title.textContent).not.toContain('Nome Antigo')
      expect(title.childElementCount).toBe(0)
      view.unmount()
    }
  })
})

describe('Home Daily card: the other slot strip', () => {
  it('keeps the extra in the same card, locked until 15:00 UTC', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 6, 18, 14, 0, 0))
    const { container } = renderHome(authValue())

    const strip = container.querySelector<HTMLElement>('.home-daily-card .h1a-daily-other')
    expect(strip?.textContent).toContain(L('DESAFIO EXTRA', 'EXTRA CHALLENGE', 'DESAFÍO EXTRA'))
    expect(strip?.textContent).toContain('🔒')
    expect(within(strip!).queryByRole('button', { name: /Jogar o extra|Play the extra/ })).toBeNull()
  })

  it('plays the extra straight from the strip after 15:00 UTC, and the strip opens its card', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 6, 18, 16, 0, 0))
    const onStart = vi.fn()
    const view = render(createElement(AuthCtx.Provider, { value: authValue() }, createElement(Home, {
      onStart,
      onContinue: noop,
      onTrophies: noop,
      onMultiplayer: noop,
      onUpsell: noop,
    })))

    const strip = view.container.querySelector<HTMLElement>('.h1a-daily-other')!
    fireEvent.click(within(strip).getByRole('button', { name: L('Jogar o extra', 'Play the extra', 'Jugar el extra') }))
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ dailySlot: 'x', dailyAttempt: 1 }))

    // The strip itself switches the card to the extra; the main challenge moves into the strip.
    fireEvent.click(within(strip).getByRole('button', { name: L('Ver o desafio extra', 'View the extra challenge', 'Ver el desafío extra') }))
    expect(await screen.findByRole('heading', { name: '🇬🇧 Jude Bellingham × Kylian Mbappé 🇫🇷' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: /Extra · 12h/i }).getAttribute('aria-selected')).toBe('true')
    expect(view.container.querySelector('.h1a-daily-other')?.textContent).toContain(L('DESAFIO DO DIA', 'DAILY CHALLENGE', 'DESAFÍO DEL DÍA'))
  })
})

describe('Home Daily Duel attempts', () => {
  const memberId = 'daily-member'
  const duelDate = '2026-07-18'
  const duelDayIndex = dailyDuelDayIndexForDate(duelDate)
  const playButtonName = /jogar o desafio|play the challenge/i
  const doneText = /feito hoje|done today/i

  function memberAuth(): AuthValue {
    return authValue({
      userId: memberId,
      email: 'member@test.local',
      isRegistered: true,
      paid: true,
      subscriptionActive: true,
    })
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 6, 18, 12, 0, 0))
    intersectImmediately = false
    localStorage.setItem(scopedStorageKey('38-0:last-config', memberId), JSON.stringify({
      league: 'brasileirao',
      modeByLeague: { brasileirao: 'roundRobin' },
      formationId: '4-3-3',
      style: 'balanced',
      teamName: 'MEMBER XI',
      encyclopedia: false,
      manager: false,
      stars: false,
    }))
  })

  it('a member who used both local attempts sees the card done, no play button', async () => {
    localStorage.setItem(scopedStorageKey('38-0:daily-played', memberId), JSON.stringify({
      wc: { day: duelDayIndex, count: 2 },
    }))
    mockedGetSupabase.mockResolvedValue(snapshotClient({ attemptsUsed: 2 }).client as never)

    renderHome(memberAuth())

    expect(await screen.findByText(doneText, { selector: '.daily-done' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: playButtonName })).toBeNull()
  })

  it('the server quota reconciles a wiped local counter to done', async () => {
    mockedGetSupabase.mockResolvedValue(snapshotClient({ attemptsUsed: 2 }).client as never)

    renderHome(memberAuth())

    await waitFor(() => {
      expect(screen.getByText(doneText, { selector: '.daily-done' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: playButtonName })).toBeNull()
    })
  })

  it('a lower server count restores an idle local attempt', async () => {
    localStorage.setItem(scopedStorageKey('38-0:daily-played', memberId), JSON.stringify({
      wc: { day: duelDayIndex, count: 2 },
    }))
    mockedGetSupabase.mockResolvedValue(snapshotClient({ attemptsUsed: 1 }).client as never)

    renderHome(memberAuth())
    await waitFor(() => {
      expect(screen.queryByText(doneText, { selector: '.daily-done' })).toBeNull()
      expect(screen.getByRole('button', { name: /jogar de novo|play again/i })).toBeTruthy()
    })
  })

  it('an authoritative zero restores the first attempt', async () => {
    localStorage.setItem(scopedStorageKey('38-0:daily-played', memberId), JSON.stringify({
      wc: { day: duelDayIndex, count: 1 },
    }))
    mockedGetSupabase.mockResolvedValue(snapshotClient({ attemptsUsed: 0 }).client as never)

    renderHome(memberAuth())
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /jogar o desafio|play the challenge/i })).toBeTruthy()
    })
  })
})
