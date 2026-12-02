// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

// Where the Patrono tier sells. The real gate of patronOffer.ts reads these three answers, so the
// "Ver o Patrono" call of the league screens is decided by the rule of the plans page itself.
const sale = vi.hoisted(() => ({ configured: true, wooviPix: true, patronCard: false }))
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  billingConfigured: () => sale.configured,
  wooviPixAvailable: () => sale.wooviPix,
  patronCardAvailable: () => sale.patronCard,
}))

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { League } from '../src/screens/League'
import { Leagues } from '../src/screens/Leagues'

const mockedGetSupabase = vi.mocked(getSupabase)
const noop = () => {}
const userKey = 'a'.repeat(64)
const otherKey = 'b'.repeat(64)

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    renewsAt: null,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    storeSubscriptionRenews: false,
    discordId: null,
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

function myLeagueRow(over: Record<string, unknown> = {}) {
  return {
    key: 'ABCDEFGH',
    name: 'Liga dos Craques',
    role: 'owner',
    member_count: 3,
    owner_display_name: 'Bia 38',
    is_open: true,
    created_at: '2026-09-01T12:00:00Z',
    my_rank: 2,
    is_frozen: false,
    member_limit: 100,
    ...over,
  }
}

function publicRow(over: Record<string, unknown> = {}) {
  return {
    key: 'ABCDEFGH',
    name: 'Liga dos Craques',
    owner_display_name: 'Bia 38',
    owner_user_key: otherKey,
    member_count: 3,
    created_at: '2026-09-01T12:00:00Z',
    is_open: true,
    viewer_role: null,
    member_limit: 100,
    owner_is_patron: true,
    is_frozen: false,
    season_number: 6,
    season_ends_at: '2026-11-30T03:00:00Z',
    champions: [],
    ...over,
  }
}

function standingRow(over: Record<string, unknown> = {}) {
  return {
    rank: 1,
    user_key: otherKey,
    display_name: 'Bia 38',
    is_member: true,
    is_patron: true,
    equipped_frame_key: 'patron_aurora',
    total_points: 2800,
    rooms_played: 9,
    titles: 4,
    goals: 61,
    families_played: 10,
    is_owner: true,
    is_me: false,
    wins_in_league: 3,
    games_between: 11,
    ...over,
  }
}

/** A row as a server without migration 0205 sends it: without the columns 0205 added. */
function without(row: Record<string, unknown>, columns: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([column]) => !columns.includes(column)))
}

function leaguesElement(auth: AuthValue, props: Record<string, unknown> = {}) {
  return createElement(AuthCtx.Provider, { value: auth }, createElement(Leagues, {
    onBack: noop,
    onOpenLeague: noop,
    ...props,
  }))
}

function renderLeagues(auth: AuthValue, props: Record<string, unknown> = {}) {
  return render(leaguesElement(auth, props))
}

function renderLeague(auth: AuthValue, props: Record<string, unknown> = {}) {
  return render(createElement(AuthCtx.Provider, { value: auth }, createElement(League, {
    leagueKey: 'ABCDEFGH',
    onBack: noop,
    ...props,
  })))
}

// The three accounts of the rule.
const free = () => authValue({ isRegistered: true, userId: 'me' })
const member = () => authValue({ isRegistered: true, userId: 'me', paid: true })
const patron = () => authValue({ isRegistered: true, userId: 'me', paid: true, patron: true })

// Season 7 starts on 2026-11-30T03:00:00Z: from that instant the Patrono rule holds.
const BEFORE_RULE = '2026-11-20T15:00:00Z'
const LAST_INSTANT_BEFORE_RULE = '2026-11-30T02:59:59.999Z'
const RULE_START = '2026-11-30T03:00:00Z'

function setNow(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(iso))
}

/** A server that answers the league card and its standings. */
function leagueServer(league: Record<string, unknown>, standings: Record<string, unknown>[] = []) {
  const rpc = vi.fn(async (functionName: string) => {
    if (functionName === 'multiplayer_league_public') return { data: [publicRow(league)], error: null }
    if (functionName === 'multiplayer_league_standings') return { data: standings, error: null }
    return { data: [], error: null }
  })
  mockedGetSupabase.mockResolvedValue({ rpc } as never)
  return rpc
}

/** A server that answers the list of my leagues. */
function listServer(leagues: Record<string, unknown>[] = []) {
  const rpc = vi.fn(async (functionName: string) => {
    if (functionName === 'multiplayer_my_leagues') return { data: leagues, error: null }
    if (functionName === 'multiplayer_league_create') return { data: [myLeagueRow()], error: null }
    return { data: [], error: null }
  })
  mockedGetSupabase.mockResolvedValue({ rpc } as never)
  return rpc
}

const SEE_PATRON = 'Ver o Patrono →'
const CREATE_ENDS_NOTE = 'A partir de 30/11, criar liga passa a ser do Patrono.'

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  vi.clearAllMocks()
  Object.assign(sale, { configured: true, wooviPix: true, patronCard: false })
  window.history.replaceState(null, '', '/')
  setNow(BEFORE_RULE)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete (window as unknown as { gtag?: unknown }).gtag
})

function installGtag() {
  const gtag = vi.fn()
  ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
  return gtag
}

function ctaClicks(gtag: ReturnType<typeof installGtag>) {
  return gtag.mock.calls.filter((call) => call[1] === 'membership_cta_clicked').map((call) => call[2])
}

describe('Leagues screen', () => {
  it('says a Patrono creates the league, in the three languages', async () => {
    listServer()
    const ledes = {
      pt: 'Os pontos da temporada de cada um contam na liga, e a classificação vale a temporada inteira. O Patrono cria, qualquer pessoa entra pelo link.',
      en: 'Everyone’s season points count in the league, and the standings run the whole season. A Patron creates it, anyone joins by link.',
      es: 'Los puntos de temporada de cada uno cuentan en la liga, y la clasificación vale toda la temporada. El Patrono la crea, cualquiera entra por el enlace.',
    } as const
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      const view = renderLeagues(free())
      expect(await screen.findByText(ledes[lang])).toBeTruthy()
      view.unmount()
    }
  })

  it('shows a free account the Patrono card: no form, no price, and a call that opens the Patrono section', async () => {
    const rpc = listServer()
    const onUpsell = vi.fn()
    const gtag = installGtag()

    renderLeagues(free(), { onUpsell })

    expect(await screen.findByText('Você ainda não tem liga.')).toBeTruthy()
    const card = document.querySelector('.mpl-league-create.is-locked') as HTMLElement
    expect(within(card).getByText('★ Vantagem do Patrono')).toBeTruthy()
    expect(within(card).getByRole('heading', { name: 'Crie a liga da sua turma.' })).toBeTruthy()
    expect(within(card).getByText('Até 3 ligas abertas, com 100 vagas cada. Entrar numa liga continua grátis pra todo mundo.')).toBeTruthy()
    expect(screen.queryByLabelText('Nome da liga')).toBeNull()
    // The card sells nothing by itself: no create button, no member line, no price.
    expect(within(card).getAllByRole('button')).toHaveLength(1)
    expect(card.textContent).not.toMatch(/R\$|Membro|membro|mês|ano/)

    fireEvent.click(within(card).getByRole('button', { name: SEE_PATRON }))
    expect(onUpsell.mock.calls).toEqual([['patron_league']])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ surface: 'patron_league', action: 'see_patron' })])
    expect(rpc).not.toHaveBeenCalledWith('multiplayer_league_create', expect.anything())
  })

  it('translates the Patrono card', async () => {
    listServer()
    const copy = {
      en: ['★ Patron perk', 'Create your crew’s league.', 'Up to 3 open leagues, with 100 places each. Joining a league stays free for everyone.', 'See Patron →'],
      es: ['★ Ventaja del Patrono', 'Crea la liga de tu banda.', 'Hasta 3 ligas abiertas, con 100 lugares cada una. Entrar a una liga sigue gratis para todos.', 'Ver el Patrono →'],
    } as const
    for (const lang of ['en', 'es'] as const) {
      setLang(lang)
      const view = renderLeagues(free(), { onUpsell: vi.fn() })
      const [kicker, title, body, call] = copy[lang]
      expect(await screen.findByText(kicker)).toBeTruthy()
      expect(screen.getByRole('heading', { name: title })).toBeTruthy()
      expect(screen.getByText(body)).toBeTruthy()
      expect(screen.getByRole('button', { name: call })).toBeTruthy()
      view.unmount()
    }
  })

  it.each([
    ['the tier sells nowhere on this platform', () => { sale.wooviPix = false; sale.patronCard = false }, () => free()],
    ['billing is off', () => { sale.configured = false }, () => free()],
    ['a store subscription still renews', () => {}, () => authValue({ isRegistered: true, userId: 'me', paid: true, storeSubscriptionRenews: true })],
    ['the session is not resolved yet', () => {}, () => authValue({ isRegistered: true, userId: 'me', ready: false })],
  ])('keeps the Patrono card without a call when %s', async (_name, arrange, account) => {
    arrange()
    setNow(RULE_START)
    listServer()

    renderLeagues(account(), { onUpsell: vi.fn() })

    expect(await screen.findByText('★ Vantagem do Patrono')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Crie a liga da sua turma.' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: SEE_PATRON })).toBeNull()
    expect(screen.queryByLabelText('Nome da liga')).toBeNull()
  })

  it('shows no call on the Patrono card when the host cannot open the plans page', async () => {
    listServer()
    renderLeagues(free())
    expect(await screen.findByText('★ Vantagem do Patrono')).toBeTruthy()
    expect(screen.queryByRole('button', { name: SEE_PATRON })).toBeNull()
  })

  it('holds the call back until the profile of the account is in, so a Patrono never sees it for a moment', async () => {
    listServer()
    // The session is resolved and the profile is still loading: every account reads as free.
    const view = renderLeagues(authValue({ isRegistered: true, userId: 'me', paidResolved: false }), { onUpsell: vi.fn() })
    expect(await screen.findByText('★ Vantagem do Patrono')).toBeTruthy()
    expect(screen.queryByRole('button', { name: SEE_PATRON })).toBeNull()

    // The profile arrives and the account is free: the call shows.
    view.rerender(leaguesElement(free(), { onUpsell: vi.fn() }))
    expect(await screen.findByRole('button', { name: SEE_PATRON })).toBeTruthy()
  })

  it.each([BEFORE_RULE, LAST_INSTANT_BEFORE_RULE])('lets a member create a league at %s, with the date the benefit moves', async (instant) => {
    setNow(instant)
    const rpc = listServer()
    const onOpenLeague = vi.fn()

    renderLeagues(member(), { onOpenLeague, onUpsell: vi.fn() })

    const input = await screen.findByLabelText('Nome da liga')
    expect(screen.getByText('0 de 3 abertas')).toBeTruthy()
    expect(screen.getByText('Até 100 pessoas. Você recebe um link pra mandar no grupo.')).toBeTruthy()
    expect(screen.getByText(CREATE_ENDS_NOTE)).toBeTruthy()
    expect(screen.queryByText('★ Vantagem do Patrono')).toBeNull()
    expect(screen.queryByRole('button', { name: SEE_PATRON })).toBeNull()
    fireEvent.change(input, { target: { value: 'Liga dos Craques' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar liga →' }))

    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_league_create', { p_name: 'Liga dos Craques' }))
    await waitFor(() => expect(onOpenLeague).toHaveBeenCalledWith('ABCDEFGH'))
  })

  it('translates the date note of the member form', async () => {
    listServer()
    const notes = {
      en: 'From 30/11, creating a league becomes a Patron benefit.',
      es: 'A partir del 30/11, crear una liga pasa a ser del Patrono.',
    } as const
    for (const lang of ['en', 'es'] as const) {
      setLang(lang)
      const view = renderLeagues(member())
      expect(await screen.findByText(notes[lang])).toBeTruthy()
      view.unmount()
    }
  })

  it('takes the form from a member once the rule starts and shows the Patrono card instead', async () => {
    setNow(RULE_START)
    const rpc = listServer()
    const onUpsell = vi.fn()

    renderLeagues(member(), { onUpsell })

    expect(await screen.findByText('★ Vantagem do Patrono')).toBeTruthy()
    expect(screen.queryByLabelText('Nome da liga')).toBeNull()
    expect(screen.queryByText(CREATE_ENDS_NOTE)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: SEE_PATRON }))
    expect(onUpsell.mock.calls).toEqual([['patron_league']])
    expect(rpc).not.toHaveBeenCalledWith('multiplayer_league_create', expect.anything())
  })

  it.each([BEFORE_RULE, RULE_START])('gives a Patrono the create form at %s, with no date note and no call', async (instant) => {
    setNow(instant)
    const rpc = listServer()
    const onOpenLeague = vi.fn()

    renderLeagues(patron(), { onOpenLeague, onUpsell: vi.fn() })

    fireEvent.change(await screen.findByLabelText('Nome da liga'), { target: { value: 'Liga dos Craques' } })
    expect(screen.queryByText(CREATE_ENDS_NOTE)).toBeNull()
    expect(screen.queryByText('★ Vantagem do Patrono')).toBeNull()
    expect(screen.queryByRole('button', { name: SEE_PATRON })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Criar liga →' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_league_create', { p_name: 'Liga dos Craques' }))
    await waitFor(() => expect(onOpenLeague).toHaveBeenCalledWith('ABCDEFGH'))
  })

  it('lists my leagues with the rank, the invite code and the seats of each league', async () => {
    listServer([
      myLeagueRow({ role: 'member', my_rank: 4, member_count: 37 }),
      myLeagueRow({ key: 'JKLMNPQR', name: 'Liga Antiga', role: 'member', my_rank: 1, member_count: 12, member_limit: 30 }),
    ])

    renderLeagues(free())

    expect(await screen.findByText('Liga dos Craques')).toBeTruthy()
    expect(screen.getByText('ABCDEFGH')).toBeTruthy()
    const rank = screen.getByText('#4')
    expect(rank.classList.contains('mpl-league-rank')).toBe(true)
    expect(rank.textContent).toBe('sua posição #4')
    const seats = Array.from(document.querySelectorAll('.mpl-league-members')).map((cell) => cell.textContent)
    expect(seats).toEqual(['37/100 membros', '12/30 membros'])
    expect(screen.getByText('Você está em 2 das 10 ligas possíveis.')).toBeTruthy()
  })

  it('falls back to the client seat limit and an open, scoring league on a server without the new columns', async () => {
    listServer([without(myLeagueRow({ member_count: 5 }), ['is_frozen', 'member_limit'])])

    renderLeagues(free())

    expect(await screen.findByText('#2')).toBeTruthy()
    expect(document.querySelector('.mpl-league-members')?.textContent).toBe('5/100 membros')
    expect(screen.queryByText('· congelada')).toBeNull()
  })

  it('marks a frozen league and shows no place for it', async () => {
    // The server sends no rank for a frozen league; a stray one must not show either.
    listServer([
      myLeagueRow({ is_frozen: true, my_rank: null }),
      myLeagueRow({ key: 'JKLMNPQR', name: 'Liga Parada', is_frozen: true, my_rank: 3 }),
    ])

    renderLeagues(free())

    expect(await screen.findByText('Liga Parada')).toBeTruthy()
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.mpl-league'))
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.classList.contains('is-frozen')).toBe(true)
      expect(within(row).getByText('· congelada')).toBeTruthy()
      const rank = row.querySelector('.mpl-league-rank') as HTMLElement
      expect(rank.classList.contains('is-none')).toBe(true)
      expect(rank.textContent).toBe('sem posição: liga congelada—')
    }
    expect(screen.queryByText(/#\d/)).toBeNull()
  })

  it.each([['en', '· frozen'], ['es', '· congelada']] as const)('says frozen in %s', async (lang, label) => {
    setLang(lang)
    listServer([myLeagueRow({ is_frozen: true, my_rank: null })])
    renderLeagues(free())
    expect(await screen.findByText(label)).toBeTruthy()
  })

  it('asks an anonymous visitor to sign in', async () => {
    mockedGetSupabase.mockResolvedValue({ rpc: vi.fn() } as never)
    const onSignIn = vi.fn()

    renderLeagues(authValue(), { onSignIn })

    fireEvent.click(await screen.findByRole('button', { name: 'Entrar ou criar conta →' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
  })

  it('shows the lobby tabs with Minhas ligas selected and opens the other tabs on the lobby', async () => {
    listServer()
    const onLobbyTab = vi.fn()

    renderLeagues(free(), { onLobbyTab })

    expect(await screen.findByRole('heading', { level: 1, name: 'Suas ligas' })).toBeTruthy()
    const leaguesTab = screen.getByRole('tab', { name: 'Minhas ligas · novo' })
    expect(leaguesTab.getAttribute('aria-selected')).toBe('true')
    fireEvent.click(leaguesTab)
    expect(onLobbyTab).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('tab', { name: 'Salas' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Meu perfil' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Ranking' }))
    expect(onLobbyTab.mock.calls).toEqual([['rooms'], ['arena'], ['profile'], ['ranking']])
  })
})

const twoStandings = () => [
  standingRow(),
  standingRow({ rank: 2, user_key: userKey, display_name: 'Eu', is_owner: false, is_me: true, is_patron: false, total_points: 1200, goals: 1234 }),
]

const OWNER_NOTE_MEMBER = 'Renomear e reabrir pedem membro ativo. A liga continua sua mesmo se você deixar de ser membro. A partir de 30/11, renomear e reabrir passam a ser do Patrono.'
const OWNER_NOTE_PATRON = 'Renomear e reabrir pedem Patrono ativo. A liga continua sua, e volta a pontuar quando você for Patrono.'
const LAST_SEASON_NOTICE = 'Esta liga encerra a temporada em 29/11. Na próxima, ela só pontua se o dono for Patrono.'

/** The header texts of the standings table, in order. */
function tableHeaders(): string[] {
  return Array.from(document.querySelectorAll('.league-board thead th')).map((cell) => cell.textContent ?? '')
}

describe('League page', () => {
  it('renders the standings and the join button for a signed-in visitor', async () => {
    const rpc = leagueServer({ member_count: 37 }, twoStandings())

    renderLeague(free())

    expect(await screen.findByRole('heading', { name: 'Liga dos Craques' })).toBeTruthy()
    expect(screen.getByText('Dono: Bia 38 · 37/100 membros')).toBeTruthy()
    expect(screen.getByText('Classificação')).toBeTruthy()
    expect(screen.getByText('11 confrontos entre membros')).toBeTruthy()
    expect(await screen.findByText('Bia 38')).toBeTruthy()
    expect(screen.queryByText('Liga congelada')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'ENTRAR NA LIGA →' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_league_join', { p_key: 'ABCDEFGH' }))
  })

  it('prints the seats of the league, and the client limit on a server without the column', async () => {
    leagueServer({ member_count: 12, member_limit: 30 })
    const old = renderLeague(free())
    expect(await screen.findByText('Dono: Bia 38 · 12/30 membros')).toBeTruthy()
    old.unmount()

    const oldRow = without(publicRow({ member_count: 12 }), ['member_limit', 'owner_is_patron', 'is_frozen', 'season_number', 'season_ends_at', 'champions'])
    const rpc = vi.fn(async (functionName: string) => ({
      data: functionName === 'multiplayer_league_public' ? [oldRow] : functionName === 'multiplayer_league_standings' ? [without(standingRow(), ['goals'])] : [],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    renderLeague(free())
    expect(await screen.findByText('Dono: Bia 38 · 12/100 membros')).toBeTruthy()
    // An old server says nothing about the owner, so the page says nothing about next season.
    expect(screen.queryByText(LAST_SEASON_NOTICE)).toBeNull()
    expect(screen.queryByText('Liga congelada')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Campeões' })).toBeNull()
    await waitFor(() => expect(document.querySelector('td[data-col="goals"]')?.textContent).toBe('0'))
  })

  it('adds the goals column right after the titles', async () => {
    leagueServer({}, twoStandings())

    renderLeague(free())

    await screen.findByText('Bia 38')
    expect(tableHeaders()).toEqual(['#', 'nome', 'pontos da temporada', 'competições', 'salas jogadas', '🏆 títulos', 'gols', 'vitórias na liga'])
    const goals = Array.from(document.querySelectorAll('td[data-col="goals"]')).map((cell) => cell.textContent)
    expect(goals).toEqual(['61', '1.234'])
  })

  it.each([['en', 'goals'], ['es', 'goles']] as const)('names the goals column in %s', async (lang, header) => {
    setLang(lang)
    leagueServer({}, twoStandings())
    renderLeague(free())
    await screen.findByText('Bia 38')
    expect(tableHeaders()[6]).toBe(header)
  })

  it('lists the champions of the closed seasons, newest first, with the trophy only where it was won', async () => {
    const onOpenProfile = vi.fn()
    leagueServer({
      champions: [
        { season_number: 6, season_key: '2026-11-09', display_name: 'Bia 38', user_key: otherKey, total_points: 2800, trophy: true },
        { season_number: 5, season_key: '2026-10-19', display_name: 'Craque', user_key: null, total_points: 1950, trophy: false },
      ],
    }, twoStandings())

    renderLeague(free(), { onOpenProfile })

    const section = (await screen.findByRole('heading', { name: 'Campeões' })).closest('section') as HTMLElement
    const lines = within(section).getAllByRole('listitem').map((item) => item.textContent)
    expect(lines).toEqual(['T6 · 🏆 Bia 38 · 2.800 pts', 'T5 · Craque · 1.950 pts'])
    // A champion with a public key opens the profile; one without it is plain text.
    fireEvent.click(within(section).getByRole('button', { name: 'abrir perfil de Bia 38' }))
    expect(onOpenProfile).toHaveBeenCalledWith(otherKey)
    expect(within(section).queryByRole('button', { name: /Craque/ })).toBeNull()
  })

  it.each([['en', 'Champions', 'S6 · 🏆 Bia 38 · 2,800 pts'], ['es', 'Campeones', 'T6 · 🏆 Bia 38 · 2,800 pts']] as const)(
    'translates the champions section in %s',
    async (lang, title, line) => {
      setLang(lang)
      leagueServer({ champions: [{ season_number: 6, display_name: 'Bia 38', user_key: otherKey, total_points: 2800, trophy: true }] })
      renderLeague(free())
      const section = (await screen.findByRole('heading', { name: title })).closest('section') as HTMLElement
      expect(within(section).getByRole('listitem').textContent).toBe(line)
    },
  )

  it('hides the champions section while no season has closed', async () => {
    leagueServer({ champions: [] }, twoStandings())
    renderLeague(free())
    await screen.findByText('Bia 38')
    expect(screen.queryByRole('heading', { name: 'Campeões' })).toBeNull()
    expect(document.querySelector('.league-champions')).toBeNull()
  })

  it('tells the owner of a frozen league how it comes back, with the Patrono call', async () => {
    setNow(RULE_START)
    const onUpsell = vi.fn()
    const gtag = installGtag()
    // The server sends every number of a frozen league as zero.
    const zero = { total_points: 0, rooms_played: 0, titles: 0, goals: 0, families_played: 0, wins_in_league: 0, games_between: 0 }
    leagueServer({ viewer_role: 'owner', is_frozen: true, owner_is_patron: false }, [
      standingRow({ ...zero, is_me: true, is_patron: false }),
      standingRow({ ...zero, rank: 2, user_key: userKey, display_name: 'Craque', is_owner: false, is_patron: false }),
    ])

    renderLeague(member(), { onUpsell })

    const banner = (await screen.findByRole('heading', { name: 'Liga congelada' })).closest('section') as HTMLElement
    expect(within(banner).getByText('Sua liga não pontua nesta temporada. Ela volta, com a tabela completa, quando você virar Patrono.')).toBeTruthy()
    fireEvent.click(within(banner).getByRole('button', { name: SEE_PATRON }))
    expect(onUpsell.mock.calls).toEqual([['patron_league']])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ surface: 'patron_league', action: 'see_patron' })])
    // One call on the page: the owner tools do not repeat the one of the banner.
    expect(screen.getAllByRole('button', { name: SEE_PATRON })).toHaveLength(1)
    expect(within(screen.getByRole('region', { name: 'Ferramentas do dono' })).queryByRole('button', { name: SEE_PATRON })).toBeNull()

    // The members, without a place and without a number: no points to read as a real zero.
    expect(await screen.findByText('Craque')).toBeTruthy()
    const board = document.querySelector('.league-board') as HTMLElement
    expect(within(board).getByText('Participantes')).toBeTruthy()
    expect(within(board).queryByText('Classificação')).toBeNull()
    expect(within(board).queryByText(/confrontos entre membros/)).toBeNull()
    expect(tableHeaders()).toEqual(['', 'nome', 'dono'])
    expect(Array.from(board.querySelectorAll('.ranking-pos')).map((cell) => cell.textContent)).toEqual(['', ''])
    expect(board.querySelector('td[data-col="score"], td[data-col="goals"], td[data-col="titles"]')).toBeNull()
    expect(board.querySelector('.ranking-table-wrap')?.className).toBe('ranking-table-wrap league-members')
    // The owner still removes a member of a frozen league.
    expect(within(board).getAllByRole('button', { name: 'REMOVER' })).toHaveLength(1)
  })

  it('tells everyone else why the league is frozen and whose Patrono brings it back, with no call', async () => {
    setNow(RULE_START)
    leagueServer({ viewer_role: 'member', is_frozen: true, owner_is_patron: false }, [standingRow({ total_points: 0, is_patron: false })])

    renderLeague(free(), { onUpsell: vi.fn() })

    const banner = (await screen.findByRole('heading', { name: 'Liga congelada' })).closest('section') as HTMLElement
    expect(within(banner).getByText('Ela não pontua nesta temporada porque o dono não é Patrono. A liga volta, com a tabela completa, quando Bia 38 virar Patrono.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: SEE_PATRON })).toBeNull()
    expect(await screen.findByText('Participantes')).toBeTruthy()
    expect(tableHeaders()).toEqual(['', 'nome'])
    // Leaving is as it was.
    expect(screen.getByRole('button', { name: 'SAIR DA LIGA' })).toBeTruthy()
  })

  it('names the owner in a neutral way when a frozen league has no owner name', async () => {
    setNow(RULE_START)
    leagueServer({ is_frozen: true, owner_is_patron: false, owner_display_name: null })
    renderLeague(free())
    expect(await screen.findByText('Ela não pontua nesta temporada porque o dono não é Patrono. A liga volta, com a tabela completa, quando o dono virar Patrono.')).toBeTruthy()
  })

  it.each([
    ['en', 'Frozen league', 'Your league does not score this season. It comes back, with the full table, when you become a Patron.', 'It does not score this season because the owner is not a Patron. The league comes back, with the full table, when Bia 38 becomes a Patron.', 'Members'],
    ['es', 'Liga congelada', 'Tu liga no puntúa esta temporada. Vuelve, con la tabla completa, cuando seas Patrono.', 'No puntúa esta temporada porque el dueño no es Patrono. La liga vuelve, con la tabla completa, cuando Bia 38 sea Patrono.', 'Participantes'],
  ] as const)('translates the frozen league in %s', async (lang, title, ownerBody, otherBody, heading) => {
    setLang(lang)
    setNow(RULE_START)
    leagueServer({ viewer_role: 'owner', is_frozen: true, owner_is_patron: false }, [standingRow({ is_me: true })])
    const owner = renderLeague(member())
    expect(await screen.findByRole('heading', { name: title })).toBeTruthy()
    expect(screen.getByText(ownerBody)).toBeTruthy()
    expect(await screen.findByText(heading)).toBeTruthy()
    owner.unmount()

    leagueServer({ viewer_role: null, is_frozen: true, owner_is_patron: false })
    renderLeague(free())
    expect(await screen.findByText(otherBody)).toBeTruthy()
  })

  it('keeps the closed season of a frozen league as a full table', async () => {
    setNow(RULE_START)
    const rpc = leagueServer({ viewer_role: 'member', is_frozen: true, owner_is_patron: false }, twoStandings())

    renderLeague(free())

    expect(await screen.findByText('Participantes')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Encerrada' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_league_standings', { p_key: 'ABCDEFGH', p_season: 'previous' }))
    await waitFor(() => expect(tableHeaders()).toEqual(['#', 'nome', 'pontos da temporada', 'competições', 'salas jogadas', '🏆 títulos', 'gols', 'vitórias na liga']))
    expect(screen.getByText('Classificação')).toBeTruthy()
    expect(screen.queryByText('Participantes')).toBeNull()
    expect(Array.from(document.querySelectorAll('.league-board .ranking-pos')).map((cell) => cell.textContent)).toEqual(['#1', '#2'])
  })

  it('warns before the rule that a league of an owner who is not a Patrono scores only until 29/11', async () => {
    leagueServer({ owner_is_patron: false }, twoStandings())
    const view = renderLeague(free())
    const notice = await screen.findByText(LAST_SEASON_NOTICE)
    expect(notice.getAttribute('role')).toBe('note')
    // The league still scores: the full table is there.
    expect(await screen.findByText('Classificação')).toBeTruthy()
    expect(screen.queryByText('Liga congelada')).toBeNull()
    view.unmount()

    for (const [lang, text] of [
      ['en', 'This league closes the season on 29/11. In the next one, it only scores if the owner is a Patron.'],
      ['es', 'Esta liga cierra la temporada el 29/11. En la próxima, solo puntúa si el dueño es Patrono.'],
    ] as const) {
      setLang(lang)
      const translated = renderLeague(free())
      expect(await screen.findByText(text)).toBeTruthy()
      translated.unmount()
    }
  })

  it.each([
    ['the owner is a Patrono', BEFORE_RULE, { owner_is_patron: true }],
    ['the rule already holds', RULE_START, { owner_is_patron: false }],
    ['the server does not say who the owner is', BEFORE_RULE, { owner_is_patron: null }],
  ] as const)('shows no last-season notice when %s', async (_name, instant, league) => {
    setNow(instant)
    leagueServer(league, twoStandings())
    renderLeague(free())
    await screen.findByText('Bia 38')
    expect(screen.queryByText(LAST_SEASON_NOTICE)).toBeNull()
    expect(document.querySelector('.league-state')).toBeNull()
  })

  it('shows the owner tools only to the owner', async () => {
    const rpc = leagueServer({ viewer_role: 'owner' }, [
      standingRow({ is_me: true }),
      standingRow({ rank: 2, user_key: userKey, display_name: 'Craque', is_owner: false }),
    ])

    renderLeague(member(), { onUpsell: vi.fn() })

    expect(await screen.findByRole('button', { name: 'RENOMEAR' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'FECHAR LIGA' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'ENTRAR NA LIGA →' })).toBeNull()
    expect(screen.getByText(OWNER_NOTE_MEMBER)).toBeTruthy()

    fireEvent.click((await screen.findAllByRole('button', { name: 'REMOVER' }))[0])
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_league_kick', {
      p_key: 'ABCDEFGH',
      p_user_key: userKey,
    }))
  })

  it('keeps close for an owner without a membership and sends them to the Patrono, not to the member offer', async () => {
    leagueServer({ viewer_role: 'owner', owner_is_patron: false }, [standingRow({ is_me: true })])
    const onUpsell = vi.fn()
    const gtag = installGtag()

    renderLeague(free(), { onUpsell })

    expect(await screen.findByRole('button', { name: 'FECHAR LIGA' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'RENOMEAR' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'VIRAR MEMBRO →' })).toBeNull()
    expect(screen.getByText(OWNER_NOTE_MEMBER)).toBeTruthy()
    const tools = screen.getByRole('region', { name: 'Ferramentas do dono' })
    fireEvent.click(within(tools).getByRole('button', { name: SEE_PATRON }))
    expect(onUpsell.mock.calls).toEqual([['patron_league']])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ surface: 'patron_league', action: 'see_patron' })])
  })

  it('asks for an active Patrono to rename once the rule starts', async () => {
    setNow(RULE_START)
    leagueServer({ viewer_role: 'owner', owner_is_patron: false, is_frozen: true }, [standingRow({ is_me: true })])
    const onUpsell = vi.fn()

    const asMember = renderLeague(member(), { onUpsell })
    const tools = await screen.findByRole('region', { name: 'Ferramentas do dono' })
    expect(within(tools).getByRole('button', { name: 'FECHAR LIGA' })).toBeTruthy()
    expect(within(tools).queryByRole('button', { name: 'RENOMEAR' })).toBeNull()
    expect(within(tools).getByText(OWNER_NOTE_PATRON)).toBeTruthy()
    expect(screen.queryByText(OWNER_NOTE_MEMBER)).toBeNull()
    // The league of an owner who is not a Patrono is frozen from the rule on: the call is the one
    // of the frozen banner, and the tools do not repeat it.
    expect(within(tools).queryByRole('button', { name: SEE_PATRON })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: SEE_PATRON }))
    expect(onUpsell.mock.calls).toEqual([['patron_league']])
    asMember.unmount()

    const rpc = leagueServer({ viewer_role: 'owner' }, [standingRow({ is_me: true })])
    renderLeague(patron(), { onUpsell })
    fireEvent.click(await screen.findByRole('button', { name: 'RENOMEAR' }))
    fireEvent.change(screen.getByLabelText('Nome da liga'), { target: { value: 'Liga Nova' } })
    fireEvent.click(screen.getByRole('button', { name: 'SALVAR' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_league_rename', { p_key: 'ABCDEFGH', p_name: 'Liga Nova' }))
    expect(screen.getByText(OWNER_NOTE_PATRON)).toBeTruthy()
    // A Patrono has nothing to be called to.
    expect(screen.queryByRole('button', { name: SEE_PATRON })).toBeNull()
  })

  it.each([
    ['en', BEFORE_RULE, 'Rename and reopen need an active membership. The league stays yours even if your membership ends. From 30/11, rename and reopen become a Patron benefit.'],
    ['es', BEFORE_RULE, 'Renombrar y reabrir piden membresía activa. La liga sigue siendo tuya aunque dejes de ser miembro. A partir del 30/11, renombrar y reabrir pasan a ser del Patrono.'],
    ['en', RULE_START, 'Rename and reopen need an active Patron tier. The league stays yours, and it scores again when you are a Patron.'],
    ['es', RULE_START, 'Renombrar y reabrir piden Patrono activo. La liga sigue siendo tuya, y vuelve a puntuar cuando seas Patrono.'],
  ] as const)('translates the owner note in %s at %s', async (lang, instant, note) => {
    setLang(lang)
    setNow(instant)
    leagueServer({ viewer_role: 'owner' })
    // Before the rule the note with its date is the one of a member; from the rule on, of anyone.
    renderLeague(instant === BEFORE_RULE ? member() : patron())
    expect(await screen.findByText(note)).toBeTruthy()
  })

  it.each([
    ['pt', 'Renomear e reabrir pedem membro ativo. A liga continua sua mesmo se você deixar de ser membro.'],
    ['en', 'Rename and reopen need an active membership. The league stays yours even if your membership ends.'],
    ['es', 'Renombrar y reabrir piden membresía activa. La liga sigue siendo tuya aunque dejes de ser miembro.'],
  ] as const)('does not tell a Patrono owner the date of a rule that keeps their tools (%s)', async (lang, note) => {
    setLang(lang)
    leagueServer({ viewer_role: 'owner' }, [standingRow({ is_me: true })])
    renderLeague(patron(), { onUpsell: vi.fn() })
    const tools = await screen.findByRole('region', { name: { pt: 'Ferramentas do dono', en: 'Owner tools', es: 'Herramientas del dueño' }[lang] })
    // One text node: the note is a single sentence run, with or without the date.
    const shown = tools.querySelector('p.daily-ranking-note') as HTMLElement
    expect(shown.textContent).toBe(note)
    expect(shown.childNodes).toHaveLength(1)
    expect(tools.textContent).not.toContain('30/11')
  })

  it('offers reopen on a closed league to a member before the rule and only to a Patrono from it', async () => {
    const rpc = leagueServer({ viewer_role: 'owner', is_open: false })

    const lapsed = renderLeague(free(), { onUpsell: vi.fn() })
    expect(await screen.findByRole('button', { name: SEE_PATRON })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'REABRIR LIGA' })).toBeNull()
    lapsed.unmount()

    const asMember = renderLeague(member(), { onUpsell: vi.fn() })
    fireEvent.click(await screen.findByRole('button', { name: 'REABRIR LIGA' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_league_reopen', { p_key: 'ABCDEFGH' }))
    asMember.unmount()

    setNow(RULE_START)
    rpc.mockClear()
    const memberAfter = renderLeague(member(), { onUpsell: vi.fn() })
    expect(await screen.findByRole('button', { name: SEE_PATRON })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'REABRIR LIGA' })).toBeNull()
    memberAfter.unmount()

    renderLeague(patron(), { onUpsell: vi.fn() })
    fireEvent.click(await screen.findByRole('button', { name: 'REABRIR LIGA' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_league_reopen', { p_key: 'ABCDEFGH' }))
    expect(screen.queryByRole('button', { name: SEE_PATRON })).toBeNull()
  })

  it('shows the owner no Patrono call where the tier does not sell', async () => {
    sale.wooviPix = false
    setNow(RULE_START)
    leagueServer({ viewer_role: 'owner', is_frozen: true, owner_is_patron: false, is_open: false })

    renderLeague(member(), { onUpsell: vi.fn() })

    expect(await screen.findByRole('heading', { name: 'Liga congelada' })).toBeTruthy()
    expect(screen.getByText(OWNER_NOTE_PATRON)).toBeTruthy()
    expect(screen.queryByRole('button', { name: SEE_PATRON })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REABRIR LIGA' })).toBeNull()
  })

  it('hides the standings from an anonymous visitor and copies the invite link', async () => {
    const rpc = leagueServer({})
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const onSignIn = vi.fn()

    renderLeague(authValue(), { onSignIn })

    fireEvent.click(await screen.findByRole('button', { name: 'COPIAR LINK' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${location.origin}/liga/ABCDEFGH`))
    expect(rpc).not.toHaveBeenCalledWith('multiplayer_league_standings', expect.anything())

    fireEvent.click(screen.getByRole('button', { name: /Entre para ver a classificação/ }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
  })

  it('reports a missing league', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderLeague(free())

    expect(await screen.findByRole('heading', { name: 'Liga não encontrada' })).toBeTruthy()
  })
})
