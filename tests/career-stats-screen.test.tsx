// @vitest-environment jsdom
// The career statistics screen (/estatisticas): a Patrono sees the four sections built from the
// trophy room, the medals and the head-to-head; anyone else sees what the screen holds and, where
// the Patrono tier sells, the "Ver como ter" call to the Patrono section of the plans page.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

// Where the Patrono tier sells: the real gate of patronOffer.ts reads these answers.
const sale = vi.hoisted(() => ({ configured: true, wooviPix: true, patronCard: false }))
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  billingConfigured: () => sale.configured,
  wooviPixAvailable: () => sale.wooviPix,
  patronCardAvailable: () => sale.patronCard,
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackEvent: vi.fn(),
}))

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { trackEvent } from '../src/analytics'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang, type Lang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { multiplayerMedalLabel } from '../src/multiplayerMedals'
import { PATRON_CAREER_STATS_SURFACE } from '../src/patronOffer'
import type { CareerStats, RecordEntry } from '../src/records'
import { CareerStats as CareerStatsScreen } from '../src/screens/CareerStats'

const mockedGetSupabase = vi.mocked(getSupabase)
const mockedTrackEvent = vi.mocked(trackEvent)
const noop = () => {}
const RIVAL = 'b'.repeat(64)

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'me',
    email: 'me@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    storeSubscriptionRenews: false,
    discordId: null,
    displayName: 'Pedro',
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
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
    setFavoriteClub: async () => ({ ok: false }),
    ...over,
  }
}
const patron = (over: Partial<AuthValue> = {}) => authValue({ paid: true, patron: true, ...over })
const member = (over: Partial<AuthValue> = {}) => authValue({ paid: true, provider: 'stripe', subscriptionActive: true, ...over })

type RpcAnswer = { data: unknown; error: { message: string } | null }
let answers: Record<string, () => RpcAnswer | Promise<RpcAnswer>>
const rpc = vi.fn((name: string) => Promise.resolve(answers[name]?.() ?? { data: null, error: { message: `unexpected ${name}` } }))

const CARDS: RecordEntry[] = [
  { teamName: 'Timaço 38', mode: 'season', league: 'brasileirao', w: 30, d: 5, l: 3, outcome: 'CAMPEÃO', date: '2026-09-14', streak: 9, games: 38 },
  { teamName: 'Copeiro', mode: 'copadobrasil', league: 'brasileirao', w: 7, d: 0, l: 0, outcome: 'PERFEITO', date: '2026-10-02', streak: 7, games: 7 },
  { teamName: 'Quase', mode: 'season', league: 'brasileirao', w: 18, d: 10, l: 10, outcome: 'SEM TÍTULO', date: '2026-08-01', games: 38 },
  { kind: 'multiplayer', teamName: 'Pedro', mode: 'worldcup', league: 'selecoes', competition: 'worldcup', roomCode: 'ABCD', w: 4, d: 1, l: 2, outcome: 'ELIMINADO', date: '2026-11-03', games: 7 },
]
const CAREER: CareerStats = {
  campaigns: 12, games: 200, wins: 120, draws: 40, losses: 40, titles: 3, unbeaten: 2, perfects: 1, bestStreak: 9,
  byComp: {
    'single|brasileirao|season': { played: 8, titles: 2 },
    'single|brasileirao|copadobrasil': { played: 3, titles: 1 },
    'multiplayer|selecoes|worldcup': { played: 1, titles: 0 },
  },
}

function seedTrophyRoom(records: RecordEntry[], career: CareerStats | null): void {
  localStorage.setItem('38-0:campanhas', JSON.stringify(records))
  if (career) localStorage.setItem('38-0:carreira', JSON.stringify(career))
}

function withData(): void {
  seedTrophyRoom(CARDS, CAREER)
  answers = {
    multiplayer_my_medals: () => ({
      data: [
        { id: 'm1', medal_key: 'v3_champion', season_key: 's3', final_rank: 1, awarded_at: '2026-10-20T15:00:00Z', equipped: false },
        { id: 'm2', medal_key: 'v3_runner_up', season_key: 's2', final_rank: 2, awarded_at: '2026-07-20T15:00:00Z', equipped: false },
      ],
      error: null,
    }),
    multiplayer_head_to_head: () => ({
      data: [
        { opponent_key: RIVAL, user_key: null, display_name: 'Rivalzão', is_member: true, encounters: 5, wins: 3, draws: 1, losses: 1, goals_for: 9, goals_against: 5, last_played_at: '2026-11-02T20:00:00Z' },
        { opponent_key: 'c'.repeat(64), user_key: null, display_name: 'Colega', is_member: false, encounters: 2, wins: 0, draws: 0, losses: 2, goals_for: 1, goals_against: 4, last_played_at: '2026-10-02T20:00:00Z' },
      ],
      error: null,
    }),
  }
}

function renderScreen(auth: AuthValue, props: { onUpsell?: (surface: string) => void; onSignIn?: () => void } = {}) {
  return render(createElement(AuthCtx.Provider, { value: auth }, createElement(CareerStatsScreen, { onBack: noop, ...props })))
}

const sectionHeadings = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)
const rowsOf = (name: RegExp | string) => within(screen.getByRole('region', { name })).getAllByRole('row').slice(1)

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  sale.configured = true
  sale.wooviPix = true
  sale.patronCard = false
  answers = {}
  rpc.mockClear()
  mockedTrackEvent.mockClear()
  mockedGetSupabase.mockResolvedValue({ rpc } as never)
})
afterEach(() => {
  cleanup()
  setLang('pt')
})

describe('career statistics · a Patrono with a career', () => {
  it('shows the summary and the four sections from the trophy room, the medals and the head-to-head', async () => {
    withData()
    renderScreen(patron())

    expect(screen.getByRole('heading', { level: 1, name: 'Estatísticas de carreira' })).toBeTruthy()
    expect(sectionHeadings()).toEqual(['Aproveitamento por competição', 'Melhores drafts', 'Histórico de títulos', 'Confrontos contra amigos'])
    // Summary: the career counters; points share = (120 * 3 + 40) / 600 = 67%.
    const summary = screen.getByRole('group', { name: 'Resumo da carreira' })
    expect(summary.textContent).toContain('Campanhas12')
    expect(summary.textContent).toContain('Títulos3')
    expect(summary.textContent).toContain('Aproveitamento67%')

    // Per competition: campaigns and titles of the career, W-D-L of the saved cards.
    const comps = rowsOf('Aproveitamento por competição')
    expect(comps.map((row) => within(row).getByRole('rowheader').querySelector('span')?.textContent)).toEqual([
      'Temporada Brasileira', 'Copa do Brasil', 'Copa do Mundo Clássica · Multiplayer',
    ])
    expect(comps.map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent))).toEqual([
      ['8', '2', '25%', '70%'], // (48 * 3 + 15) / (76 * 3) = 159 / 228
      ['3', '1', '33%', '100%'],
      ['1', '0', '0%', '62%'],
    ])
    expect(within(comps[0]).getByRole('rowheader').textContent).toContain('48V 15E 13D · 2 campanhas salvas')

    // Best drafts: the order of the trophy wall.
    const drafts = within(screen.getByRole('region', { name: 'Melhores drafts' })).getAllByRole('listitem')
    expect(drafts.map((item) => item.querySelector('strong')?.textContent)).toEqual(['Copeiro', 'Timaço 38', 'Quase', 'Pedro'])
    expect(drafts[0].textContent).toContain('02/10/2026')

    // Titles: the champion cards and the first-place medal, newest first, once the medals arrive.
    const titles = screen.getByRole('region', { name: 'Histórico de títulos' })
    await waitFor(() => expect(within(titles).getAllByRole('listitem')).toHaveLength(3))
    expect(within(titles).getAllByRole('listitem').map((item) => item.querySelector('strong')?.textContent)).toEqual([
      multiplayerMedalLabel('v3_champion'), 'Copa do Brasil', 'Temporada Brasileira',
    ])
    expect(within(titles).queryByText(multiplayerMedalLabel('v3_runner_up'))).toBeNull()

    // Head-to-head: one request for the top opponents.
    const opponents = await waitFor(() => rowsOf('Confrontos contra amigos'))
    expect(opponents.map((row) => within(row).getByRole('rowheader').querySelector('span')?.textContent)).toEqual(['Rivalzão · 👑', 'Colega'])
    expect(within(opponents[0]).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['5', '3', '1', '1', '9–5', '67%'])
    expect(rpc).toHaveBeenCalledWith('multiplayer_head_to_head', { period: 'all', opponent_key: null, limit_n: 8 })
    expect(rpc).toHaveBeenCalledWith('multiplayer_my_medals')
    // Display only: the screen sells nothing to a Patrono.
    expect(screen.queryByRole('button', { name: 'Ver como ter' })).toBeNull()
  })

  it.each([
    ['en', 'Career stats', ['Points won per competition', 'Best drafts', 'Title history', 'Head-to-head with friends']],
    ['es', 'Estadísticas de carrera', ['Rendimiento por competición', 'Mejores drafts', 'Historial de títulos', 'Enfrentamientos con amigos']],
  ] as const)('names the screen and its sections in %s', async (lang: Lang, title, sections) => {
    withData()
    setLang(lang)
    renderScreen(patron())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title)
    expect(sectionHeadings()).toEqual(sections)
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2))
  })
})

describe('career statistics · a new Patrono', () => {
  it('shows every section empty, without inventing numbers', async () => {
    answers = {
      multiplayer_my_medals: () => ({ data: [], error: null }),
      multiplayer_head_to_head: () => ({ data: [], error: null }),
    }
    renderScreen(patron())
    expect(screen.getByRole('group', { name: 'Resumo da carreira' }).textContent).toBe('Campanhas0Títulos0Aproveitamento—')
    expect(screen.getByText('Nenhuma campanha ainda. Jogue a primeira e ela aparece aqui.')).toBeTruthy()
    expect(screen.getByText('Seus melhores times aparecem aqui depois da primeira campanha.')).toBeTruthy()
    expect(await screen.findByText('Nenhum título ainda. A primeira taça entra aqui com a data.')).toBeTruthy()
    expect(await screen.findByText('Nenhum confronto ainda. Jogue uma sala com amigos e o retrospecto começa aqui.')).toBeTruthy()
    expect(screen.queryAllByRole('table')).toHaveLength(0)
  })

  it('says it is loading the medals and the head-to-head while they are on the way', async () => {
    let release: (answer: RpcAnswer) => void = () => {}
    const held = new Promise<RpcAnswer>((resolve) => { release = resolve })
    answers = { multiplayer_my_medals: () => held, multiplayer_head_to_head: () => held }
    renderScreen(patron())
    expect(await screen.findByText('Carregando medalhas…')).toBeTruthy()
    expect(screen.getByText('Carregando confrontos…')).toBeTruthy()
    release({ data: [], error: null })
    await waitFor(() => expect(screen.queryByText('Carregando confrontos…')).toBeNull())
  })
})

describe('career statistics · a read fails', () => {
  it('keeps the trophy room sections and says which part did not load', async () => {
    seedTrophyRoom(CARDS, CAREER)
    answers = {
      multiplayer_my_medals: () => ({ data: null, error: { message: 'boom' } }),
      multiplayer_head_to_head: () => ({ data: null, error: { message: 'boom' } }),
    }
    renderScreen(patron())
    const alerts = await screen.findAllByRole('alert')
    expect(alerts.map((alert) => alert.textContent)).toEqual([
      'Não deu para carregar suas medalhas agora. As taças da Sala de Troféus estão acima.',
      'Não deu para carregar seus confrontos agora. Tente de novo mais tarde.',
    ])
    expect(rowsOf('Aproveitamento por competição')).toHaveLength(3)
    expect(within(screen.getByRole('region', { name: 'Histórico de títulos' })).getAllByRole('listitem')).toHaveLength(2)
  })

  it('treats a thrown request as a failure too', async () => {
    mockedGetSupabase.mockRejectedValue(new Error('offline'))
    renderScreen(patron())
    expect(await screen.findAllByRole('alert')).toHaveLength(2)
  })
})

describe('career statistics · locked for everyone else', () => {
  it.each([
    ['a member', member()],
    ['a free account', authValue()],
  ] as const)('shows %s what the screen holds and the call to the Patrono section', (_, auth) => {
    seedTrophyRoom(CARDS, CAREER)
    const onUpsell = vi.fn()
    renderScreen(auth, { onUpsell })
    expect(screen.getByRole('heading', { level: 2, name: 'Exclusivo do Patrono' })).toBeTruthy()
    const teaser = screen.getByRole('list')
    expect(within(teaser).getAllByRole('listitem').map((item) => item.querySelector('strong')?.textContent)).toEqual([
      'Aproveitamento por competição', 'Melhores drafts', 'Histórico de títulos', 'Confrontos contra amigos',
    ])
    // None of the data shows, and nothing is read from the server.
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText('Timaço 38')).toBeNull()
    expect(rpc).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Ver como ter' }))
    expect(onUpsell.mock.calls).toEqual([[PATRON_CAREER_STATS_SURFACE]])
    expect(mockedTrackEvent).toHaveBeenCalledWith('membership_cta_clicked', { surface: 'patron_career_stats', action: 'see_patron' })
  })

  it('has no call where the Patrono tier is not sold', () => {
    sale.configured = false
    renderScreen(member(), { onUpsell: vi.fn() })
    expect(screen.getByRole('heading', { level: 2, name: 'Exclusivo do Patrono' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ver como ter' })).toBeNull()
  })

  it('has no call for an account whose store subscription still renews on the website', () => {
    renderScreen(member({ storeSubscriptionRenews: true }), { onUpsell: vi.fn() })
    expect(screen.queryByRole('button', { name: 'Ver como ter' })).toBeNull()
  })

  it('offers a visitor the call and the sign-in', () => {
    const onSignIn = vi.fn()
    renderScreen(authValue({ isRegistered: false, userId: null, email: null }), { onUpsell: vi.fn(), onSignIn })
    expect(screen.getByRole('button', { name: 'Ver como ter' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Já é Patrono? Entrar' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
  })

  it('waits for the profile before it decides, so a Patrono never sees the lock', () => {
    renderScreen(authValue({ paidResolved: false }), { onUpsell: vi.fn() })
    expect(screen.getByRole('status').textContent).toBe('Carregando…')
    expect(screen.queryByText('Exclusivo do Patrono')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ver como ter' })).toBeNull()
  })

  it.each([
    ['en', 'Patron only', 'See how to get it'],
    ['es', 'Exclusivo del Patrono', 'Ver cómo tenerlo'],
  ] as const)('locks the screen in %s', (lang: Lang, heading, call) => {
    setLang(lang)
    renderScreen(member(), { onUpsell: vi.fn() })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(heading)
    expect(screen.getByRole('button', { name: call })).toBeTruthy()
  })
})
