// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openSeason7 } from './season7'
import { ACTIVE_PASS_ANSWER, INACTIVE_PASS_ANSWER, levelsPassAnswer } from './pass-fixtures'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { L, setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { multiplayerCompetitionLabel } from '../src/multiplayer'
import { multiplayerSeasonLastDay } from '../src/multiplayerSeries'
import { MultiplayerHeadToHead, MultiplayerHeadToHeadRecord } from '../src/components/MultiplayerHeadToHead'
import { Ranking } from '../src/screens/Ranking'
import { resetDailyHomeForTests } from '../src/dailyHome'
import type {
  DailyChallengeOverallRankingRow,
  MultiplayerDailyRankingRow,
  MultiplayerOverallRankingRow,
  MultiplayerPassportRow,
  MultiplayerSeasonRankingRow,
  MultiplayerTotalRankingRow,
} from '../src/overallRanking'

const mockedGetSupabase = vi.mocked(getSupabase)
const noop = () => {}

function dailyHomePayload(classicChampion: unknown = null) {
  return {
    agenda: [],
    classic_champion: classicChampion,
    duel_results: { yesterday: [], main: [], extra: [] },
    slots: {
      main: { challenge_key: null, attempts_used: null, board: { rows: [], own_row: null } },
      extra: { challenge_key: null, attempts_used: null, board: { rows: [], own_row: null } },
    },
    trophy_room: null,
  }
}

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    provider: null,
    subscriptionActive: false,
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

function rankingRow(over: Partial<DailyChallengeOverallRankingRow> = {}): DailyChallengeOverallRankingRow {
  return {
    rank: 1,
    user_id: 'user-1',
    userKey: null,
    display_name: 'Rainha',
    is_member: false,
    total_points: 120,
    goal_difference: 44,
    wins: 38,
    challenges_played: 4,
    titles: 2,
    ...over,
  }
}

function multiplayerRankingRow(over: Partial<MultiplayerOverallRankingRow> = {}): MultiplayerOverallRankingRow {
  return {
    rank: 1,
    user_id: 'multi-1',
    userKey: null,
    display_name: 'Campea',
    is_member: false,
    total_points: 15,
    titles: 3,
    rooms_played: 5,
    ...over,
  }
}

function multiplayerTotalRankingRow(over: Partial<MultiplayerTotalRankingRow> = {}): MultiplayerTotalRankingRow {
  return {
    rank: 1,
    user_id: 'multi-total-1',
    userKey: null,
    display_name: 'Líder',
    is_member: false,
    total: 12,
    rooms_played: 4,
    ...over,
  }
}

function multiplayerPassportRow(
  family: string,
  over: Partial<MultiplayerPassportRow> = {},
): MultiplayerPassportRow {
  return {
    family,
    best_points: 0,
    second_points: 0,
    third_points: 0,
    contribution_points: 0,
    rooms_played: 0,
    titles: 0,
    normal_completed: false,
    encyclopedia_completed: false,
    stars_completed: false,
    completed: false,
    mastered: false,
    season_key: '2026-09-06',
    season_ends_at: '2026-09-27T03:00:00Z',
    ...over,
  }
}

function multiplayerSeasonRankingRow(over: Partial<MultiplayerSeasonRankingRow> = {}): MultiplayerSeasonRankingRow {
  return {
    ...multiplayerRankingRow(),
    families_played: 3,
    passport_complete: false,
    season_key: '2026-08',
    season_ends_at: '2026-09-01T03:00:00Z',
    ...over,
  }
}

function multiplayerDailyRankingRow(over: Partial<MultiplayerDailyRankingRow> = {}): MultiplayerDailyRankingRow {
  return {
    rank: 1,
    user_id: 'arena-1',
    userKey: null,
    display_name: 'Arena Líder',
    is_member: false,
    total_points: 22,
    stars: 3,
    attempts_used: 1,
    ...over,
  }
}

function renderRanking(
  auth: AuthValue,
  onSignIn = noop,
  onOpenProfile?: (userKey: string) => void,
  extra: Record<string, unknown> = {},
) {
  return render(createElement(AuthCtx.Provider, { value: auth }, createElement(Ranking, {
    onBack: noop,
    onSignIn,
    onOpenProfile,
    ...extra,
  })))
}

/** Level 1 of the navigation. */
function modeTab(mode: 'multiplayer' | 'daily') {
  return screen.getByRole('tab', {
    name: mode === 'multiplayer'
      ? L('Multiplayer', 'Multiplayer', 'Multijugador')
      : L('Desafio do Dia', 'Daily Challenge', 'Desafío del Día'),
  })
}

/** The period switch of the redesign: one segmented control, like the Atual | Encerrada switch. */
function periodSwitch() {
  return screen.getByRole('tablist', { name: L('Período', 'Period', 'Período') })
}

function periodLabel(value: string): string {
  if (value === 'month') return L('Mensal', 'Monthly', 'Mensual')
  if (value === 'week') return L('Semanal', 'Weekly', 'Semanal')
  if (value === 'day') return L('Diário', 'Daily', 'Diario')
  return L('Geral', 'Overall', 'General')
}

function selectPeriod(value: string) {
  fireEvent.click(within(periodSwitch()).getByRole('tab', { name: periodLabel(value) }))
}

/** Opens the "Estatísticas" chip and picks one board inside it. */
function selectStatsBoard(value: string) {
  fireEvent.click(screen.getByRole('tab', { name: L('Estatísticas', 'Stats', 'Estadísticas') }))
  fireEvent.change(screen.getByRole('combobox', { name: L('Estatística', 'Stat', 'Estadística') }), { target: { value } })
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  vi.clearAllMocks()
  resetDailyHomeForTests()
})

afterEach(() => {
  cleanup()
})

// The season 7 competitions are open in this file (tests/season7.ts).
beforeEach(openSeason7)

describe('Ranking screen', () => {
  it('reopens the current season after viewing the closed season', async () => {
    const rpc = vi.fn(async (name: string) => ({
      data: name === 'multiplayer_season_ranking'
        ? [multiplayerSeasonRankingRow({ display_name: 'Atual com Liga', families_played: 13, season_key: '2026-09-27' })]
        : name === 'multiplayer_previous_season_ranking'
          ? [multiplayerSeasonRankingRow({ display_name: 'Encerrada sem Liga', families_played: 12, season_key: '2026-09-06' })]
          : [],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const auth = authValue({ userId: 'season-reader', isRegistered: true })
    const first = renderRanking(auth)
    fireEvent.click(modeTab('multiplayer'))
    expect(await screen.findByText('Atual com Liga')).toBeTruthy()
    expect(screen.getByText('13/13')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Encerrada' }))
    expect(await screen.findByText('Encerrada sem Liga')).toBeTruthy()
    expect(screen.getByText('12/12')).toBeTruthy()
    expect(screen.queryByText('12/13')).toBeNull()
    first.unmount()
    renderRanking(auth)
    expect(await screen.findByText('Atual com Liga')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Atual' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('13/13')).toBeTruthy()
  })

  it('restores the last mode, board and period for the same account only', async () => {
    mockedGetSupabase.mockResolvedValue({ rpc: vi.fn(async () => ({ data: [], error: null })) } as never)
    const auth = authValue({ userId: 'remember-me', isRegistered: true })
    const first = renderRanking(auth)
    fireEvent.click(modeTab('multiplayer'))
    selectStatsBoard('assists')
    selectPeriod('week')
    first.unmount()
    const second = renderRanking(auth)
    expect(modeTab('multiplayer').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Estatísticas' }).getAttribute('aria-selected')).toBe('true')
    expect((screen.getByRole('combobox', { name: 'Estatística' }) as HTMLSelectElement).value).toBe('assists')
    expect(within(periodSwitch()).getByRole('tab', { name: 'Semanal' }).getAttribute('aria-selected')).toBe('true')
    second.unmount()
    renderRanking(authValue({ userId: 'other-account', isRegistered: true }))
    expect(modeTab('daily').getAttribute('aria-selected')).toBe('true')
  })

  it('uses safe defaults for invalid saved ranking preferences', () => {
    localStorage.setItem('38-0:ranking-selection', '{"mode":"bad","multiplayerView":"bad","period":"bad"}')
    mockedGetSupabase.mockResolvedValue({ rpc: vi.fn(async () => ({ data: [], error: null })) } as never)
    renderRanking(authValue())
    expect(modeTab('daily').getAttribute('aria-selected')).toBe('true')
    expect(within(periodSwitch()).getByRole('tab', { name: 'Mensal' }).getAttribute('aria-selected')).toBe('true')
  })

  it('opens valid row profiles while keeping rows without a user key plain', async () => {
    const userKey = 'a'.repeat(64)
    const onOpenProfile = vi.fn()
    const rpc = vi.fn(async (functionName: string) => ({
      data: functionName === 'daily_home_snapshot'
        ? dailyHomePayload()
        : [
            { ...rankingRow({ user_id: 'with-profile', display_name: 'Com perfil' }), user_key: userKey },
            rankingRow({ rank: 2, user_id: 'without-profile', display_name: 'Sem perfil' }),
          ],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ isRegistered: true }), noop, onOpenProfile)

    const profileButton = await screen.findByRole('button', {
      name: L('abrir perfil de Com perfil', "open Com perfil's profile", 'abrir perfil de Com perfil'),
    })
    fireEvent.click(profileButton)
    expect(onOpenProfile).toHaveBeenCalledWith(userKey)

    const plainName = screen.getByText('Sem perfil')
    expect(plainName.tagName).toBe('SPAN')
    expect(plainName.closest('button')).toBeNull()
  })

  it('loads the overall RPC, highlights members and appends the caller outside the top 20', async () => {
    const rpc = vi.fn(async (functionName: string, args?: { period?: string }) => {
      if (functionName === 'daily_home_snapshot') return { data: dailyHomePayload(), error: null }
      if (args?.period === 'week') {
        return { data: [rankingRow({ display_name: 'Semana', total_points: 30, challenges_played: 1 })], error: null }
      }
      return {
        data: [
          rankingRow({ display_name: 'Rainha', is_member: true }),
          rankingRow({ rank: 21, user_id: 'me', display_name: 'Meu Nick', total_points: 70, challenges_played: 2 }),
        ],
        error: null,
      }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ userId: 'me', email: 'me@test.local', isRegistered: true }))

    expect(await screen.findByText('Rainha')).toBeTruthy()
    expect(screen.getByText('Meu Nick')).toBeTruthy()
    expect(container.querySelector('.daily-ranking-member')?.textContent).toContain('membro')
    expect(container.querySelector('.ranking-row.is-current-user')?.textContent).toContain('Meu Nick')
    expect(rpc).toHaveBeenCalledWith('daily_challenge_overall_ranking', {
      period: 'month',
      limit_n: 20,
      caller: 'me',
      offset_n: 0,
    })

    selectPeriod('week')

    expect(await screen.findByText('Semana')).toBeTruthy()
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('daily_challenge_overall_ranking', {
      period: 'week',
      limit_n: 20,
      caller: 'me',
      offset_n: 0,
    }))
  })

  it('keeps the ranking public and opens the account prompt for anonymous users', async () => {
    const wakeAuth = vi.fn()
    const onSignIn = vi.fn()
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ wakeAuth }), onSignIn)

    expect(await screen.findByText('Ninguém entrou no ranking ainda.')).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('daily_challenge_overall_ranking', {
      period: 'month',
      limit_n: 20,
      caller: null,
      offset_n: 0,
    })

    const prompt = screen.getByRole('button', { name: /Entre para aparecer no ranking/i })
    fireEvent.click(prompt)
    expect(wakeAuth).toHaveBeenCalled()
    expect(onSignIn).toHaveBeenCalled()
  })

  it('opens on the multiplayer season when the player arrives from multiplayer', async () => {
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'multiplayer_season_ranking') {
        return { data: [multiplayerSeasonRankingRow({ display_name: 'Campea' })], error: null }
      }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })

    expect(await screen.findByText('Campea')).toBeTruthy()
    expect(modeTab('multiplayer').getAttribute('aria-selected')).toBe('true')
    expect(rpc).not.toHaveBeenCalledWith('daily_challenge_overall_ranking', expect.anything())
  })

  it('opens directly on the Weekend League tab from its lobby link', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const { container } = renderRanking(authValue({ isRegistered: true }), noop, undefined, { initialMode: 'multiplayer', initialMultiplayerView: 'weekend' })
    expect(screen.getByRole('tab', { name: 'Liga do Fim de Semana' }).getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('.weekend-ranking-board')).toBeTruthy()
    expect(screen.queryByRole('tablist', { name: 'Período' })).toBeNull()
  })

  it('keeps the multiplayer navigation at six chips and hides the period select on fixed boards', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })

    await waitFor(() => expect(container.querySelectorAll('.ranking-board-tabs [role="tab"]')).toHaveLength(6))
    expect([...container.querySelectorAll('.ranking-board-tabs [role="tab"]')].map((tab) => tab.textContent))
      .toEqual(['Temporada', 'Divisões', 'Arena do Dia', 'Liga do Fim de Semana', 'Retrospecto', 'Estatísticas'])
    expect(container.querySelectorAll('.ranking-mode-tabs [role="tab"]')).toHaveLength(2)
    expect(screen.queryByRole('tablist', { name: 'Período' })).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: 'Divisões' }))
    expect(screen.queryByRole('tablist', { name: 'Período' })).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: 'Arena do Dia' }))
    expect(screen.queryByRole('tablist', { name: 'Período' })).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: 'Retrospecto' }))
    expect(screen.getByRole('tablist', { name: 'Período' })).toBeTruthy()
  })

  it('opens multiplayer on the season, renders Passport progress, and keeps the caller row', async () => {
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'multiplayer_season_ranking') {
        return {
        data: [
          multiplayerSeasonRankingRow({ display_name: 'Campea', is_member: true }),
          multiplayerSeasonRankingRow({ rank: 22, user_id: 'me', display_name: 'Meu Multi', total_points: 1, titles: 0, rooms_played: 1, families_played: 1 }),
        ],
        error: null,
        }
      }
      if (functionName === 'multiplayer_passport_status') {
        return {
          data: [
            'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026',
            'brasileirao_knockout', 'copadobrasil', 'english',
            'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'champions',
            'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'sudamericana', 'weekend',
          ].map((family, index) => multiplayerPassportRow(family, index === 0 ? {
            best_points: 18,
            contribution_points: 18,
            rooms_played: 1,
            normal_completed: true,
            completed: true,
          } : {})),
          error: null,
        }
      }
      if (functionName === 'multiplayer_current_season_window') {
        return { data: [{ season_start: '2026-08-22T03:00:00Z', season_end: '2026-09-06T03:00:00Z', season_key: '2026-08-22' }], error: null }
      }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ userId: 'me', email: 'me@test.local', isRegistered: true }))

    expect(await screen.findByText('Ninguém entrou no ranking ainda.')).toBeTruthy()
    expect(modeTab('daily')).toBeTruthy()

    fireEvent.click(modeTab('multiplayer'))

    expect(await screen.findByText('Campea')).toBeTruthy()
    // The Passport moved to its own screen. The side card keeps the count and one bar per page.
    const passportCard = container.querySelector('.ranking-passport-card') as HTMLElement
    await waitFor(() => expect(within(passportCard).getByText('1/60 carimbos')).toBeTruthy())
    const bars = passportCard.querySelectorAll('.ranking-passport-card-bars > span')
    expect(bars).toHaveLength(20)
    expect(bars[0].classList.contains('is-partial')).toBe(true)
    expect(bars[1].classList.contains('is-partial')).toBe(false)
    // The six league pages come after the Premier League, each with a bar of its own.
    expect(bars[7].getAttribute('title')).toBe('Bundesliga · 0/3')
    expect(bars[12].getAttribute('title')).toBe('MLS · 0/3')
    expect(bars[17].getAttribute('title')).toBe('Copa do Mundo de Clubes · 0/3')
    expect(screen.getByText('1/20')).toBeTruthy()
    expect(screen.getAllByText('competições').length).toBeGreaterThan(0)
    expect(screen.getAllByText('salas jogadas').length).toBeGreaterThan(0)
    expect(screen.queryByText('saldo')).toBeNull()
    expect(screen.getByText('Meu Multi')).toBeTruthy()
    expect(container.querySelector('.daily-ranking-member')?.textContent).toContain('membro')
    expect(container.querySelector('.ranking-season-history-tabs')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Atual' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Encerrada' })).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('multiplayer_season_ranking', {
      limit_n: 20,
      caller: 'me',
      offset_n: 0,
    })
    expect(rpc).toHaveBeenCalledWith('multiplayer_current_season_window')
  })

  it('marks season rows with the divisão chip in place of the old division', async () => {
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'multiplayer_season_ranking') {
        return { data: [
          multiplayerSeasonRankingRow({ display_name: 'Líder da A', total_points: 2400, rooms_played: 9, series: 'A' }),
          multiplayerSeasonRankingRow({ rank: 2, user_id: 'other', display_name: 'Antes do Sorteio', total_points: 2000, rooms_played: 9, series: null }),
        ], error: null }
      }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })

    expect(await screen.findByText('Líder da A')).toBeTruthy()
    const chips = [...container.querySelectorAll('.mp-series-chip')]
    expect(chips).toHaveLength(1)
    expect(chips[0].getAttribute('data-series')).toBe('A')
    expect(chips[0].getAttribute('aria-label')).toBe('Série A')
    expect(container.textContent).not.toMatch(/Bronze|Diamante/)
  })

  it('opens the preserved previous season and replaces the dated banner with the closing date', async () => {
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'multiplayer_season_ranking') {
        return { data: [multiplayerSeasonRankingRow({ display_name: 'Temporada Atual' })], error: null }
      }
      if (functionName === 'multiplayer_previous_season_ranking') {
        return { data: [multiplayerSeasonRankingRow({ display_name: 'Campeã Preservada', season_key: '2026-08-06', season_ends_at: '2026-08-22T03:00:00Z' })], error: null }
      }
      if (functionName === 'multiplayer_passport_status') return { data: [], error: null }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ userId: 'me', isRegistered: true }))
    expect(await screen.findByText('Ninguém entrou no ranking ainda.')).toBeTruthy()
    fireEvent.click(modeTab('multiplayer'))
    expect(await screen.findByText('Temporada Atual')).toBeTruthy()
    expect(within(container.querySelector('.ranking-passport-card') as HTMLElement).getByText('0/60 carimbos')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Encerrada' }))

    expect(await screen.findByText('Campeã Preservada')).toBeTruthy()
    expect(container.querySelector('.multiplayer-passport-grid')).toBeNull()
    expect(screen.getByText(/Temporada encerrada em/)).toBeTruthy()
    expect(screen.queryByText(/06\/08/)).toBeNull()
    expect(rpc).toHaveBeenCalledWith('multiplayer_previous_season_ranking', {
      limit_n: 20,
      caller: 'me',
      offset_n: 0,
    })
  })

  it('loads every multiplayer board with the selected period and competition', async () => {
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'multiplayer_season_ranking') {
        return { data: [multiplayerSeasonRankingRow({ display_name: 'Temporada Líder' })], error: null }
      }
      if (functionName === 'multiplayer_daily_ranking') {
        return { data: [multiplayerDailyRankingRow()], error: null }
      }
      if (functionName === 'multiplayer_classic_ranking') {
        return { data: [multiplayerRankingRow({ display_name: 'Ponteira' })], error: null }
      }
      if (functionName === 'multiplayer_goals_ranking') {
        return { data: [multiplayerTotalRankingRow({ display_name: 'Artilheira', total: 21 })], error: null }
      }
      if (functionName === 'multiplayer_assists_ranking') {
        return { data: [multiplayerTotalRankingRow({ display_name: 'Garçonete', total: 13 })], error: null }
      }
      if (functionName === 'multiplayer_competition_ranking') {
        return { data: [multiplayerTotalRankingRow({ display_name: 'Especialista', total: 34 })], error: null }
      }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ userId: 'me', isRegistered: true }))

    expect(await screen.findByText(L('Ninguém entrou no ranking ainda.', 'No one is ranked yet.', 'Nadie entró al ranking todavía.'))).toBeTruthy()
    fireEvent.click(modeTab('multiplayer'))
    expect(await screen.findByText('Temporada Líder')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: L('Arena do Dia', 'Arena of the Day', 'Arena del Día') }))
    expect(await screen.findByText('Arena Líder')).toBeTruthy()
    expect(screen.getByText('⭐ 3')).toBeTruthy()
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_daily_ranking', expect.objectContaining({
      challenge_key: expect.stringMatching(/^multi-daily:/), caller: 'me', offset_n: 0,
    })))

    selectStatsBoard('points')
    expect(await screen.findByText('Ponteira')).toBeTruthy()
    expect(screen.queryByRole('tablist', { name: L('Período', 'Period', 'Período') })).toBeNull()
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('multiplayer_classic_ranking', {
      limit_n: 20, caller: 'me', offset_n: 0,
    }))

    selectStatsBoard('goals')
    selectPeriod('week')
    expect(await screen.findByText('Artilheira')).toBeTruthy()
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('multiplayer_goals_ranking', {
      period: 'week', limit_n: 20, caller: 'me', offset_n: 0,
    }))

    selectStatsBoard('assists')
    expect(await screen.findByText('Garçonete')).toBeTruthy()
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('multiplayer_assists_ranking', {
      period: 'week', limit_n: 20, caller: 'me', offset_n: 0,
    }))

    selectStatsBoard('competition')
    expect(await screen.findByText('Especialista')).toBeTruthy()
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('multiplayer_competition_ranking', {
      competition: 'worldcup', period: 'week', limit_n: 20, caller: 'me', offset_n: 0,
    }))

    const selector = screen.getByRole('combobox', { name: L('Competição', 'Competition', 'Competición') })
    expect(screen.getByRole('option', { name: multiplayerCompetitionLabel('euro') })).toBeTruthy()
    fireEvent.change(selector, { target: { value: 'euro' } })
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('multiplayer_competition_ranking', {
      competition: 'euro', period: 'week', limit_n: 20, caller: 'me', offset_n: 0,
    }))
  })

  it.each(['pt', 'en', 'es'] as const)('renders all localized multiplayer chips and stat options in %s', async (lang) => {
    setLang(lang)
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const chips = [
      L('Temporada', 'Season', 'Temporada'),
      L('Divisões', 'Divisions', 'Divisiones'),
      L('Arena do Dia', 'Arena of the Day', 'Arena del Día'),
      L('Liga do Fim de Semana', 'Weekend League', 'Liga del Fin de Semana'),
      L('Retrospecto', 'Head-to-head', 'Historial'),
      L('Estatísticas', 'Stats', 'Estadísticas'),
    ]
    const stats = [
      L('Gols', 'Goals', 'Goles'),
      L('Assistências', 'Assists', 'Asistencias'),
      L('Era Clássica', 'Classic Era', 'Era Clásica'),
      L('Por Competição', 'By Competition', 'Por Competición'),
    ]

    const { container } = renderRanking(authValue({ isRegistered: true }))

    expect(await screen.findByText(L('Ninguém entrou no ranking ainda.', 'No one is ranked yet.', 'Nadie entró al ranking todavía.'))).toBeTruthy()
    fireEvent.click(modeTab('multiplayer'))
    await waitFor(() => expect(container.querySelectorAll('.ranking-board-tabs [role="tab"]')).toHaveLength(6))
    for (const label of chips) expect(screen.getByRole('tab', { name: label })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: L('Estatísticas', 'Stats', 'Estadísticas') }))
    const statSelect = screen.getByRole('combobox', { name: L('Estatística', 'Stat', 'Estadística') })
    for (const label of stats) expect(within(statSelect).getByRole('option', { name: label })).toBeTruthy()
  })

  it('opens the Divisões board right after the season chip and loads its own table', async () => {
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'multiplayer_series_table') {
        return {
          data: {
            ready: true,
            season_key: '2026-09-27',
            season_number: 4,
            season_ends_at: '2026-10-18T03:00:00+00:00',
            series: 'B',
            size: 30,
            promotion_spots: 4,
            relegation_spots: 4,
            caller: { series: 'B', position: 1, total_points: 90, zone: 'promotion', movement: 'seeded', previous_series: null },
            rows: [{
              position: 1, user_id: 'me', user_key: null, display_name: 'Meu Nick', is_member: false,
              total_points: 90, rooms_played: 3, titles: 0, zone: 'promotion', movement: 'seeded', is_caller: true,
            }],
          },
          error: null,
        }
      }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ userId: 'me', isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })

    fireEvent.click(await screen.findByRole('tab', { name: 'Divisões' }))

    const board = await waitFor(() => container.querySelector('.multiplayer-series') as HTMLElement)
    expect(await within(board).findByText('Você está na Série B · 1º de 30')).toBeTruthy()
    // The side card shows the same place. The board and the card share one request.
    const seriesCard = container.querySelector('.ranking-own-card') as HTMLElement
    expect(within(seriesCard).getByText('1º de 30')).toBeTruthy()
    expect(within(seriesCard).getByText('🏆 Título')).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('multiplayer_series_table', { p_series: null, p_limit: 30, caller: 'me' })
    expect(container.querySelector('.ranking-row.is-series-promotion')?.textContent).toContain('Meu Nick')
    // The board replaces the shared ranking panel, so no pager and no passport show.
    expect(container.querySelector('.ranking-board')).toBeNull()
    expect(container.querySelector('.multiplayer-passport')).toBeNull()
    expect(screen.queryByText('página 1')).toBeNull()
    const seriesCalls = rpc.mock.calls.filter(([name]) => name === 'multiplayer_series_table')
    expect(seriesCalls).toHaveLength(1)
  })

  it('orders head-to-head candidates by encounters and lets the user choose a rival', async () => {
    const rivalAKey = 'a'.repeat(64)
    const rivalBKey = 'b'.repeat(64)
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'multiplayer_head_to_head') {
        return {
          data: [
            {
              opponent_key: rivalAKey, display_name: 'Rival A', is_member: true,
              encounters: 7, wins: 4, draws: 2, losses: 1, goals_for: 12, goals_against: 8,
              last_played_at: '2026-08-06T12:00:00Z',
            },
            {
              opponent_key: rivalBKey, display_name: 'Rival B', is_member: false,
              encounters: 3, wins: 1, draws: 0, losses: 2, goals_for: 4, goals_against: 6,
              last_played_at: '2026-08-05T12:00:00Z',
            },
          ],
          error: null,
        }
      }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ userId: 'me', isRegistered: true }))

    expect(await screen.findByText('Ninguém entrou no ranking ainda.')).toBeTruthy()
    fireEvent.click(modeTab('multiplayer'))
    fireEvent.click(screen.getByRole('tab', { name: 'Retrospecto' }))

    const selector = await screen.findByRole('combobox', { name: 'Escolha um jogador' }) as HTMLSelectElement
    await waitFor(() => expect(selector.options).toHaveLength(2))
    expect([...selector.options].map((option) => option.textContent)).toEqual([
      'Rival A · 7 confrontos',
      'Rival B · 3 confrontos',
    ])
    expect(screen.getByText('Retrospecto contra', { exact: false }).textContent).toContain('Rival A')
    expect(screen.getByText('12–8')).toBeTruthy()
    expect(screen.queryByText('página 1')).toBeNull()
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('multiplayer_head_to_head', {
      period: 'month', opponent_key: null, limit_n: 100,
    }))

    fireEvent.change(selector, { target: { value: rivalBKey } })
    expect(screen.getByText('Retrospecto contra', { exact: false }).textContent).toContain('Rival B')
    expect(screen.getByText('4–6')).toBeTruthy()
  })

  const partialHeadToHeadRow = { rank: 1, user_id: null, display_name: 'Row with nulls' }
  const fullHeadToHeadRow = {
    opponent_key: 'd'.repeat(64), display_name: 'Full rival', is_member: false,
    encounters: 5, wins: 3, draws: 1, losses: 1, goals_for: 9, goals_against: 4,
  }
  it.each([
    ['a record with nulls', [partialHeadToHeadRow]],
    ['the record among entries that are not rows', [null, 'junk', 7, partialHeadToHeadRow]],
    ['a rival without goal counts', [{
      opponent_key: 'c'.repeat(64), display_name: 'No goals', encounters: 2, wins: 1, draws: 0, losses: 1,
    }]],
  ])('shows the head-to-head as unavailable, without a crash, when the answer holds only %s', async (_case, body) => {
    const rpc = vi.fn(async (functionName: string) => ({
      data: functionName === 'multiplayer_head_to_head' ? body : [],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ userId: 'me', isRegistered: true }))
    expect(await screen.findByText('Ninguém entrou no ranking ainda.')).toBeTruthy()
    fireEvent.click(modeTab('multiplayer'))
    fireEvent.click(screen.getByRole('tab', { name: 'Retrospecto' }))

    expect(await screen.findByText('Retrospecto indisponível agora.')).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Escolha um jogador' })).toBeNull()
    expect(screen.queryByText('Row with nulls')).toBeNull()
    expect(screen.queryByText('No goals', { exact: false })).toBeNull()
  })

  it('lists only the full rival when the QA body comes with one', async () => {
    const rpc = vi.fn(async (functionName: string) => ({
      data: functionName === 'multiplayer_head_to_head' ? [null, 'junk', 7, partialHeadToHeadRow, fullHeadToHeadRow] : [],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ userId: 'me', isRegistered: true }))
    expect(await screen.findByText('Ninguém entrou no ranking ainda.')).toBeTruthy()
    fireEvent.click(modeTab('multiplayer'))
    fireEvent.click(screen.getByRole('tab', { name: 'Retrospecto' }))

    const selector = await screen.findByRole('combobox', { name: 'Escolha um jogador' }) as HTMLSelectElement
    expect([...selector.options].map((option) => option.textContent)).toEqual(['Full rival · 5 confrontos'])
    expect(screen.getByText('9–4')).toBeTruthy()
    expect(screen.queryByText('Row with nulls')).toBeNull()
  })

  it('shows the board as unavailable when its answer is a list without a single row', async () => {
    const rpc = vi.fn(async () => ({ data: [null, 'junk', 7, partialHeadToHeadRow], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ userId: 'me', isRegistered: true }))

    expect(await screen.findByText('Ranking indisponível agora.')).toBeTruthy()
    expect(screen.queryByText('Row with nulls')).toBeNull()
  })

  it('prints a dash for a head-to-head count the record does not have', () => {
    const row = { ...fullHeadToHeadRow, userKey: null, goals_for: undefined, last_played_at: null }
    render(createElement(MultiplayerHeadToHeadRecord, { row: row as never }))
    expect(screen.getByText('—–4')).toBeTruthy()
    expect(screen.getByText('5')).toBeTruthy()
  })

  it('loads the reusable opponent card with the snapshot public user key', async () => {
    const opponentKey = 'c'.repeat(64)
    const rpc = vi.fn(async () => ({
      data: [{
        opponent_key: opponentKey, display_name: 'Próxima rival', is_member: false,
        encounters: 2, wins: 1, draws: 1, losses: 0, goals_for: 3, goals_against: 2,
        last_played_at: '2026-08-06T12:00:00Z',
      }],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    render(createElement(AuthCtx.Provider, { value: authValue({ userId: 'me', isRegistered: true }) },
      createElement(MultiplayerHeadToHead, {
        opponentKey,
        opponentDisplayName: 'Próxima rival',
      })))

    expect(await screen.findByText('Retrospecto contra', { exact: false })).toBeTruthy()
    expect(screen.getByText('3–2')).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('multiplayer_head_to_head', {
      period: 'all', opponent_key: opponentKey, limit_n: 1,
    })
  })

  it('renders the pager, requests offset 20, and resets to page 1 when the period changes', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => rankingRow({
      rank: index + 1,
      user_id: `user-${index + 1}`,
      display_name: `Jogadora ${index + 1}`,
    }))
    const rpc = vi.fn(async (functionName: string, args?: { offset_n?: number }) => {
      if (functionName === 'daily_home_snapshot') return { data: dailyHomePayload(), error: null }
      return { data: args?.offset_n === 20
        ? [rankingRow({ rank: 21, user_id: 'user-21', display_name: 'Jogadora 21' })]
        : firstPage, error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ isRegistered: true }))

    expect(await screen.findByText('Jogadora 1')).toBeTruthy()
    const next = screen.getByRole('button', { name: 'próxima →' }) as HTMLButtonElement
    expect(next.disabled).toBe(false)
    fireEvent.click(next)

    expect(await screen.findByText('Jogadora 21')).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('daily_challenge_overall_ranking', {
      period: 'month',
      limit_n: 20,
      caller: null,
      offset_n: 20,
    })
    expect(screen.getByText('página 2')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'próxima →' }) as HTMLButtonElement).disabled).toBe(true)

    selectPeriod('week')

    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('daily_challenge_overall_ranking', {
      period: 'week',
      limit_n: 20,
      caller: null,
      offset_n: 0,
    }))
    expect(screen.getByText('página 1')).toBeTruthy()
  })

  it('repeats the column headers above the caller row outside the page', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => rankingRow({
      rank: index + 1,
      user_id: `user-${index + 1}`,
      display_name: `Jogadora ${index + 1}`,
    }))
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'daily_home_snapshot') return { data: dailyHomePayload(), error: null }
      return {
        data: [...firstPage, rankingRow({ rank: 40, user_id: 'me', display_name: 'Meu Nick' })],
        error: null,
      }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ userId: 'me', isRegistered: true }))

    expect(await screen.findByText('Jogadora 1')).toBeTruthy()
    const ownBlock = container.querySelector('.ranking-own') as HTMLElement
    expect(within(ownBlock).getByText('Meu Nick')).toBeTruthy()
    expect(within(ownBlock).getAllByRole('columnheader').map((cell) => cell.textContent))
      .toEqual(['#', 'nome', 'pontos', 'saldo', 'desafios jogados', '🏆 títulos'])
  })

  it('renders the shared scoring explainer on both modes', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ isRegistered: true }))

    expect(await screen.findByText('Ninguém entrou no ranking ainda.')).toBeTruthy()
    const summary = screen.getByText('como funciona?', { selector: 'summary' })
    const details = summary.closest('details') as HTMLDetailsElement
    fireEvent.click(summary)
    expect(details.open).toBe(true)
    expect(screen.getByText('Pontos da campanha (3 por vitória, 1 por empate) mandam. Empatou, decide nesta ordem: saldo de gols, vitórias, título, campanha perfeita, melhor posição final, menos derrotas e menos empates; todo mundo joga o mesmo sorteio.')).toBeTruthy()

    fireEvent.click(modeTab('multiplayer'))

    expect(await screen.findByText('A temporada está esperando a primeira campanha.')).toBeTruthy()
    expect(screen.getByText('como funciona a temporada?', { selector: 'summary' })).toBeTruthy()
    expect(screen.getByText(/Só contam salas concluídas com pelo menos 4 humanos/)).toBeTruthy()
    expect(screen.queryByText('como funciona?', { selector: 'summary' })).toBeNull()
  })

  it('shows Arena scoring help and keeps the Classic Era archive help distinct', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })

    expect(await screen.findByText('A temporada está esperando a primeira campanha.')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Arena do Dia' }))
    expect(await screen.findByText('A Arena de hoje ainda espera o primeiro resultado.')).toBeTruthy()

    const arenaSummary = screen.getByText('como são calculados os pontos?', { selector: 'summary' })
    fireEvent.click(arenaSummary)
    expect(screen.getByText(/Na mesma sala, quem cai nas oitavas pode ganhar mais pontos/)).toBeTruthy()
    expect(screen.getByText(/O “Saldo da temporada”.*pertence ao Passaporte/)).toBeTruthy()
    // No weekend_status here (no functions client): the Weekend sentence names no multiplier.
    expect(screen.getByText(/acréscimo da Arena\. O bônus da Liga do Fim de Semana não se aplica à Arena\.$/)).toBeTruthy()
    expect(screen.queryByText(/1,5×/)).toBeNull()
    expect(screen.queryByText(/A temporada dura 21 dias/)).toBeNull()

    selectStatsBoard('points')
    const classicSummary = await screen.findByText('como funciona a Era Clássica?', { selector: 'summary' })
    fireEvent.click(classicSummary)
    expect(screen.getByText(/A Era Clássica é um ranking histórico encerrado/)).toBeTruthy()
    expect(screen.queryByText(/Na mesma sala, quem cai nas oitavas/)).toBeNull()
  })

  it('names the multiplier of the open Weekend League edition in the Arena help', async () => {
    // The FdS edição Black as weekend_status sends it: opened an hour ago, 2× from the opening.
    const startsAt = new Date(Date.now() - 3_600_000).toISOString()
    const black = { id: 'weekend-20261127', starts_at: startsAt, ends_at: new Date(Date.now() + 2 * 86_400_000).toISOString(), patron_cutoff_at: startsAt, points_multiplier: 2, multiplier_starts_at: startsAt, settled_at: null, champion_pix_brl: 100, edition_theme: 'black' }
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    const invoke = vi.fn(async (_name: string, { body }: { body: { action: string } }) => ({
      data: body.action === 'weekend_status' ? { ok: true, event: black, ranking: [] } : { ok: false, error: 'unexpected-action' },
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc, functions: { invoke } } as never)

    renderRanking(authValue({ isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })

    expect(await screen.findByText('A temporada está esperando a primeira campanha.')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Arena do Dia' }))
    fireEvent.click(await screen.findByText('como são calculados os pontos?', { selector: 'summary' }))
    expect(await screen.findByText(/acréscimo da Arena\. O bônus de 2× da Liga do Fim de Semana \(desde [^)]+\) não se aplica à Arena\.$/)).toBeTruthy()
    expect(screen.queryByText(/1,5×/)).toBeNull()
    expect(invoke).toHaveBeenCalledWith('multiplayer-room', expect.objectContaining({ body: expect.objectContaining({ action: 'weekend_status' }) }))
  })

  it.each([
    { lang: 'pt', labels: ['Geral', 'Mensal', 'Semanal', 'Diário'], empty: 'Ninguém entrou no ranking ainda.', field: 'Período' },
    { lang: 'en', labels: ['Overall', 'Monthly', 'Weekly', 'Daily'], empty: 'No one is ranked yet.', field: 'Period' },
    { lang: 'es', labels: ['General', 'Mensual', 'Semanal', 'Diario'], empty: 'Nadie entró al ranking todavía.', field: 'Período' },
  ] as const)('renders the four localized ranking windows in $lang', async ({ lang, labels, empty, field }) => {
    setLang(lang)
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ isRegistered: true }))

    expect(await screen.findByText(empty)).toBeTruthy()
    const periods = screen.getByRole('tablist', { name: field })
    expect(within(periods).getAllByRole('tab')).toHaveLength(4)
    for (const label of labels) expect(within(periods).getByRole('tab', { name: label })).toBeTruthy()
    expect(within(periods).getByRole('tab', { name: labels[1] }).getAttribute('aria-selected')).toBe('true')
  })

  it('offers the play and medal shortcuts the screen used to lack', async () => {
    const onMultiplayer = vi.fn()
    const onMedals = vi.fn()
    const onPlayDaily = vi.fn()
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ isRegistered: true }), noop, undefined, { onMultiplayer, onMedals, onPlayDaily })

    expect(await screen.findByText('Ninguém entrou no ranking ainda.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Jogar o Desafio do Dia/ }))
    expect(onPlayDaily).toHaveBeenCalled()

    fireEvent.click(modeTab('multiplayer'))
    fireEvent.click(screen.getByRole('button', { name: /Jogar multiplayer/ }))
    expect(onMultiplayer).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Minhas medalhas' }))
    expect(onMedals).toHaveBeenCalled()
  })

  it('reads the Arena attempt limits from the shared helper', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })

    fireEvent.click(await screen.findByRole('tab', { name: 'Arena do Dia' }))
    expect(screen.getByText(/3 tentativas, 5 para membros/)).toBeTruthy()
  })

  it('celebrates the classic-era champion returned by the data-backed RPC', async () => {
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'daily_home_snapshot') {
        return { data: dailyHomePayload({ display_name: 'AndreRodi', total_points: 384 }), error: null }
      }
      return { data: [rankingRow()], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ isRegistered: true }))

    expect(await screen.findByText('AndreRodi')).toBeTruthy()
    const celebration = container.querySelector('.ranking-classic-champion')
    expect(celebration?.textContent).toContain('🏆 Campeão da era clássica')
    expect(celebration?.textContent).toContain('384 pontos')
    expect(rpc).toHaveBeenCalledWith('daily_home_snapshot', expect.any(Object))
  })

  it('opens the Daily Challenge board on the current month', async () => {
    const rpc = vi.fn(async (functionName: string) => ({
      data: functionName === 'daily_home_snapshot' ? dailyHomePayload() : [rankingRow({ display_name: 'Do Mês' })],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ isRegistered: true }))

    expect(await screen.findByText('Do Mês')).toBeTruthy()
    expect(within(periodSwitch()).getByRole('tab', { name: 'Mensal' }).getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('.ranking-board-head strong')?.textContent).toContain('Desafio do Dia · Mensal')
    expect(rpc).toHaveBeenCalledWith('daily_challenge_overall_ranking', {
      period: 'month', limit_n: 20, caller: null, offset_n: 0,
    })
    expect(rpc).not.toHaveBeenCalledWith('daily_challenge_overall_ranking', expect.objectContaining({ period: 'all' }))
  })

  it('shows the club board with the same period select', async () => {
    const rpc = vi.fn(async (functionName: string, args?: { period?: string }) => {
      if (functionName === 'daily_home_snapshot') return { data: dailyHomePayload(), error: null }
      if (functionName === 'daily_challenge_club_ranking') {
        return {
          data: args?.period === 'week'
            ? [{ rank: 1, club_id: 'palmeiras', total_points: 33, players: 2, best_display_name: 'Verde' }]
            : [
                { rank: 1, club_id: 'flamengo', total_points: 210, players: 7, best_display_name: 'Rubro' },
                { rank: 2, club_id: 'bahia', total_points: 99, players: 1, best_display_name: 'Tricolor' },
              ],
          error: null,
        }
      }
      return { data: [rankingRow({ display_name: 'Jogadora do Mês' })], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ isRegistered: true }))

    expect(await screen.findByText('Jogadora do Mês')).toBeTruthy()
    const dailyTabs = container.querySelectorAll('.ranking-board-tabs [role="tab"]')
    expect([...dailyTabs].map((tab) => tab.textContent)).toEqual(['Jogadores', 'Times'])

    fireEvent.click(screen.getByRole('tab', { name: 'Times' }))

    expect(await screen.findByText('Flamengo')).toBeTruthy()
    expect(screen.getByText('Rubro')).toBeTruthy()
    expect(screen.queryByText('Jogadora do Mês')).toBeNull()
    expect(rpc).toHaveBeenCalledWith('daily_challenge_club_ranking', { period: 'month', limit_n: 20 })
    const table = container.querySelector('.ranking-club-table') as HTMLElement
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent))
      .toEqual(['#', 'nome', 'pontos', 'torcedores', 'destaque'])
    expect(container.querySelector('.ranking-board-head strong')?.textContent).toContain('Times · Mensal')
    expect(screen.queryByText('página 1')).toBeNull()

    selectPeriod('week')

    expect(await screen.findByText('Palmeiras')).toBeTruthy()
    expect(rpc).toHaveBeenLastCalledWith('daily_challenge_club_ranking', { period: 'week', limit_n: 20 })
  })

  it('explains an empty club board', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ isRegistered: true }))

    fireEvent.click(await screen.findByRole('tab', { name: 'Times' }))
    expect(await screen.findByText('Nenhum time pontuou neste período ainda.')).toBeTruthy()
  })
})

describe('Ranking redesign: podium, frames and side column', () => {
  /** Five season rows. The loadout comes from migration 0130. */
  function framedSeasonRows() {
    return [
      { ...multiplayerSeasonRankingRow({ user_id: 'p1', display_name: 'Patrona', is_member: true, total_points: 2600, rooms_played: 9 }),
        is_patron: true, equipped_frame_key: 'patron_aurora', equipped_medal_key: 'v3_champion' },
      { ...multiplayerSeasonRankingRow({ rank: 2, user_id: 'p2', display_name: 'Medalhista', total_points: 1500, rooms_played: 8 }),
        equipped_frame_key: 'passport_s3_champion' },
      { ...multiplayerSeasonRankingRow({ rank: 3, user_id: 'p3', display_name: 'Sem Moldura', total_points: 900, rooms_played: 7 }) },
      { ...multiplayerSeasonRankingRow({ rank: 4, user_id: 'p4', display_name: 'Sócia', is_member: true, total_points: 600, rooms_played: 5, series: 'B' }),
        equipped_frame_key: 'member' },
      { ...multiplayerSeasonRankingRow({ rank: 5, user_id: 'p5', display_name: 'Vice Antigo', total_points: 400, rooms_played: 4 }),
        equipped_frame_key: 'v3_runner_up' },
      { ...multiplayerSeasonRankingRow({ rank: 40, user_id: 'me', display_name: 'Meu Nick', total_points: 120, rooms_played: 2 }) },
    ]
  }

  function seasonRpc(extra: (name: string) => unknown = () => undefined) {
    return vi.fn(async (functionName: string) => {
      const custom = extra(functionName)
      if (custom !== undefined) return { data: custom, error: null }
      if (functionName === 'multiplayer_season_ranking') return { data: framedSeasonRows(), error: null }
      return { data: [], error: null }
    })
  }

  it('draws the top 3 as framed podium cards and the rest in the table with the frame on the avatar', async () => {
    mockedGetSupabase.mockResolvedValue({ rpc: seasonRpc() } as never)

    const { container } = renderRanking(authValue({ userId: 'me', isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })

    expect(await screen.findByText('Patrona')).toBeTruthy()
    const podium = container.querySelector('.ranking-podium') as HTMLElement
    const cards = [...podium.querySelectorAll('.ranking-podium-card')]
    expect(cards.map((card) => card.querySelector('.ranking-name-text')?.textContent)).toEqual(['Patrona', 'Medalhista', 'Sem Moldura'])
    // The frame classes come from the row loadout, through the shared frame helpers.
    expect(cards[0].classList.contains('is-patron-frame-aurora')).toBe(true)
    expect(cards[0].classList.contains('is-patron-tuned')).toBe(true)
    expect(cards[0].querySelector('.player-frame-medal-seal')?.getAttribute('aria-label')).toContain('Campeão da Era Clássica')
    expect(cards[1].classList.contains('is-passport-champion-frame')).toBe(true)
    expect(cards[2].classList.contains('has-equipped-frame')).toBe(false)
    expect(podium.querySelector('.is-place-1 .ranking-podium-place')?.textContent).toBe('1º')

    const tableRows = [...container.querySelectorAll('.ranking-list .ranking-table-wrap:first-child tbody tr')]
    expect(tableRows.map((row) => row.querySelector('.ranking-name-text')?.textContent)).toEqual(['Sócia', 'Vice Antigo'])
    const memberAvatar = tableRows[0].querySelector('.ranking-avatar') as HTMLElement
    expect(memberAvatar.classList.contains('is-member-frame')).toBe(true)
    expect(memberAvatar.classList.contains('is-member-tuned')).toBe(true)
    expect(memberAvatar.querySelector('.player-seat-frame-icon')?.getAttribute('aria-label')).toBe('Moldura de membro')
    expect(tableRows[1].querySelector('.ranking-avatar')?.classList.contains('is-runner-up-frame')).toBe(true)
    expect(tableRows[0].querySelector('.mp-series-chip')?.getAttribute('data-series')).toBe('B')
  })

  it('pins the caller row at the bottom of the table box and fills the side card', async () => {
    mockedGetSupabase.mockResolvedValue({ rpc: seasonRpc() } as never)
    const onMultiplayer = vi.fn()

    const { container } = renderRanking(authValue({ userId: 'me', isRegistered: true }), noop, undefined, { initialMode: 'multiplayer', onMultiplayer })

    expect(await screen.findByText('Patrona')).toBeTruthy()
    const list = container.querySelector('.ranking-list') as HTMLElement
    const own = list.lastElementChild as HTMLElement
    expect(own.classList.contains('ranking-own')).toBe(true)
    expect(within(own).getByText('Meu Nick')).toBeTruthy()
    expect(within(own).getByText('#40')).toBeTruthy()
    expect(within(own).getByText('você')).toBeTruthy()
    // Screen readers still get the column names above the pinned row.
    expect(within(own).getAllByRole('columnheader').map((cell) => cell.textContent))
      .toEqual(['#', 'nome', 'pontos da temporada', 'competições', 'salas jogadas'])

    const ownCard = container.querySelector('.ranking-own-card') as HTMLElement
    expect(within(ownCard).getByText('#40')).toBeTruthy()
    expect(within(ownCard).getByText('120 pts')).toBeTruthy()
    expect(container.querySelector('.ranking-mobile-bar strong')?.textContent).toBe('#40 · 120')
    fireEvent.click(screen.getByRole('button', { name: 'Jogar →' }))
    expect(onMultiplayer).toHaveBeenCalled()
  })

  it('keeps the podium off the second page', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => multiplayerSeasonRankingRow({
      rank: index + 1,
      user_id: `user-${index + 1}`,
      display_name: `Jogador ${index + 1}`,
    }))
    const rpc = vi.fn(async (functionName: string, args?: { offset_n?: number }) => {
      if (functionName !== 'multiplayer_season_ranking') return { data: [], error: null }
      return {
        data: args?.offset_n === 20
          ? [multiplayerSeasonRankingRow({ rank: 21, user_id: 'user-21', display_name: 'Jogador 21' })]
          : firstPage,
        error: null,
      }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })

    expect(await screen.findByText('Jogador 1')).toBeTruthy()
    expect(container.querySelectorAll('.ranking-podium-card')).toHaveLength(3)
    expect(container.querySelectorAll('.ranking-list tbody tr')).toHaveLength(17)

    fireEvent.click(screen.getByRole('button', { name: 'próxima →' }))

    expect(await screen.findByText('Jogador 21')).toBeTruthy()
    expect(container.querySelector('.ranking-podium')).toBeNull()
    expect(container.querySelectorAll('.ranking-list tbody tr')).toHaveLength(1)
  })

  it('reads the frame on every board that has players', async () => {
    const frame = { is_patron: false, equipped_frame_key: 'v3_top_10', equipped_medal_key: null }
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'daily_home_snapshot') return { data: dailyHomePayload(), error: null }
      if (functionName === 'daily_challenge_overall_ranking') return { data: [{ ...rankingRow({ display_name: 'Diária' }), ...frame }], error: null }
      if (functionName === 'multiplayer_daily_ranking') return { data: [{ ...multiplayerDailyRankingRow({ display_name: 'Arena' }), ...frame }], error: null }
      if (functionName === 'multiplayer_goals_ranking') return { data: [{ ...multiplayerTotalRankingRow({ display_name: 'Gol' }), ...frame }], error: null }
      if (functionName === 'multiplayer_classic_ranking') return { data: [{ ...multiplayerRankingRow({ display_name: 'Clássico' }), ...frame }], error: null }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ isRegistered: true }))
    const framedCard = () => container.querySelector('.ranking-podium-card.is-top-10-frame')?.querySelector('.ranking-name-text')?.textContent

    expect(await screen.findByText('Diária')).toBeTruthy()
    expect(framedCard()).toBe('Diária')

    fireEvent.click(modeTab('multiplayer'))
    fireEvent.click(screen.getByRole('tab', { name: 'Arena do Dia' }))
    expect(await screen.findByText('Arena')).toBeTruthy()
    expect(framedCard()).toBe('Arena')

    selectStatsBoard('goals')
    expect(await screen.findByText('Gol')).toBeTruthy()
    expect(framedCard()).toBe('Gol')

    selectStatsBoard('points')
    expect(await screen.findByText('Clássico')).toBeTruthy()
    expect(framedCard()).toBe('Clássico')
  })

  it('keeps the frame of the caller row when the board has no page rows', async () => {
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'daily_home_snapshot') return { data: dailyHomePayload(), error: null }
      if (functionName === 'daily_challenge_overall_ranking') {
        return { data: [{ ...rankingRow({ rank: 25, user_id: 'me', display_name: 'Só Eu' }), equipped_frame_key: 'member', is_member: true }], error: null }
      }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ userId: 'me', isRegistered: true }))

    expect(await screen.findByText('Só Eu')).toBeTruthy()
    expect(container.querySelector('.ranking-own .ranking-avatar')?.classList.contains('is-member-frame')).toBe(true)
  })

  it('opens the Passport screen and the leagues from the side column', async () => {
    const onPassport = vi.fn()
    const onLeagues = vi.fn()
    const rpc = seasonRpc((name) => {
      if (name === 'multiplayer_my_leagues') {
        return [
          { key: 'CRAQUE38', name: 'Liga dos Craques', role: 'owner', member_count: 4, is_open: true, my_rank: 3 },
          { key: 'PELE2958', name: 'Resenha da Vila', role: 'member', member_count: 12, is_open: true, my_rank: 1 },
        ]
      }
      return undefined
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderRanking(authValue({ userId: 'me', isRegistered: true }), noop, undefined, { initialMode: 'multiplayer', onPassport, onLeagues })

    fireEvent.click(await screen.findByRole('button', { name: /Abrir passaporte/ }))
    expect(onPassport).toHaveBeenCalled()

    const leagues = await screen.findByRole('button', { name: /Minhas ligas/ })
    await waitFor(() => expect(leagues.textContent).toContain('#1 na Resenha da Vila'))
    fireEvent.click(leagues)
    expect(onLeagues).toHaveBeenCalled()
  })

  it('shows the divisão place on the side card of the Divisões board and no rank on Retrospecto', async () => {
    const rpc = seasonRpc((name) => {
      if (name === 'multiplayer_series_table') {
        return {
          ready: true, season_key: '2026-09-27', season_number: 4, season_ends_at: '2026-10-18T03:00:00+00:00',
          series: 'B', size: 30, promotion_spots: 4, relegation_spots: 4,
          caller: { series: 'B', position: 3, total_points: 1307, zone: 'promotion', movement: 'seeded', previous_series: null },
          rows: [{
            position: 3, user_id: 'me', user_key: null, display_name: 'Meu Nick', is_member: false,
            total_points: 1307, rooms_played: 12, titles: 1, zone: 'promotion', movement: 'seeded', is_caller: true,
          }],
        }
      }
      if (name === 'multiplayer_head_to_head') return []
      return undefined
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ userId: 'me', isRegistered: true }), noop, undefined, { initialMode: 'multiplayer' })
    const ownCard = () => container.querySelector('.ranking-own-card') as HTMLElement

    expect(await screen.findByText('Patrona')).toBeTruthy()
    await waitFor(() => expect(within(ownCard()).getByText('3º de 30')).toBeTruthy())

    fireEvent.click(screen.getByRole('tab', { name: 'Divisões' }))
    await waitFor(() => expect(within(ownCard()).getByText('#3')).toBeTruthy())
    expect(within(ownCard()).getByText('1.307 pts')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Retrospecto' }))
    await waitFor(() => expect(ownCard().querySelector('.ranking-own-card-rank')).toBeNull())
    // The ladder and the divisão stay: they belong to the season, not to the board.
    expect(within(ownCard()).getByText('3º de 30')).toBeTruthy()
    expect(ownCard().querySelector('.mp-series-status')?.getAttribute('data-series')).toBe('B')
  })

  it('asks a visitor to sign in from the side card and skips the private requests', async () => {
    const wakeAuth = vi.fn()
    const onSignIn = vi.fn()
    const rpc = seasonRpc()
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderRanking(authValue({ wakeAuth }), onSignIn, undefined, { initialMode: 'multiplayer', onLeagues: noop })

    expect(await screen.findByText('Patrona')).toBeTruthy()
    fireEvent.click(within(container.querySelector('.ranking-own-card') as HTMLElement).getByRole('button', { name: 'Entre para ver sua posição.' }))
    expect(wakeAuth).toHaveBeenCalled()
    expect(onSignIn).toHaveBeenCalled()
    expect(within(container.querySelector('.ranking-passport-card') as HTMLElement).getByText('—/60 carimbos')).toBeTruthy()
    const calls = rpc.mock.calls.map(([name]) => name)
    expect(calls).not.toContain('multiplayer_passport_status')
    expect(calls).not.toContain('multiplayer_my_leagues')
    expect(calls).not.toContain('multiplayer_series_table')
  })
})

describe('Ranking: the Passport miles', () => {
  const me = () => authValue({ userId: 'me', email: 'me@test.local', isRegistered: true })

  /** The server of a season: the board rows and the answer of multiplayer_pass_status(). */
  function milesRpc(pass: unknown, rows: MultiplayerSeasonRankingRow[] = [multiplayerSeasonRankingRow({ display_name: 'Campea' })]) {
    return vi.fn(async (functionName: string) => {
      if (functionName === 'multiplayer_pass_status') {
        if (pass instanceof Error) throw pass
        return pass === null
          ? { data: null, error: { message: 'Could not find the function public.multiplayer_pass_status without parameters' } }
          : { data: pass, error: null }
      }
      if (functionName === 'multiplayer_season_ranking') return { data: rows, error: null }
      if (functionName === 'multiplayer_passport_status') {
        const season = { season_key: '2026-11-30', season_ends_at: '2026-12-21T03:00:00Z' }
        return { data: [multiplayerPassportRow('worldcup', { ...season, normal_completed: true, completed: true }), multiplayerPassportRow('english', season)], error: null }
      }
      return { data: [], error: null }
    })
  }

  async function passportCard(pass: unknown, auth: AuthValue = me()) {
    const rpc = milesRpc(pass)
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const { container } = renderRanking(auth, noop, undefined, { initialMode: 'multiplayer' })
    expect(await screen.findByText('Campea')).toBeTruthy()
    const card = container.querySelector('.ranking-passport-card') as HTMLElement
    await waitFor(() => expect(card.textContent).not.toMatch(/Carregando|Loading|Cargando/))
    return { rpc, card: container.querySelector('.ranking-passport-card') as HTMLElement }
  }

  const lines = (card: HTMLElement) => [...card.querySelectorAll('.ranking-passport-card-note')].map((line) => line.textContent)

  it('shows the level, the miles, the way to the next level and the next step of the bonus', async () => {
    const { card, rpc } = await passportCard(ACTIVE_PASS_ANSWER)

    expect(rpc).toHaveBeenCalledWith('multiplayer_pass_status')
    expect(within(card).getByText('Passaporte')).toBeTruthy()
    expect(card.querySelector('.ranking-passport-card-count')?.textContent).toBe('Nível 16')
    // The stamps leave the card: no count, no bar per page.
    expect(card.textContent).not.toMatch(/carimbo/)
    expect(card.querySelector('.ranking-passport-card-bars')).toBeNull()
    // 440 miles: level 16 starts at 440 and level 17 at 480.
    const bar = within(card).getByRole('progressbar')
    expect(bar.getAttribute('aria-label')).toBe('Progresso para o nível 17')
    expect(bar.getAttribute('aria-valuenow')).toBe('0')
    expect(bar.getAttribute('aria-valuemin')).toBe('0')
    expect(bar.getAttribute('aria-valuemax')).toBe('100')
    expect(bar.getAttribute('aria-valuetext')).toBe('0 de 40 milhas')
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('0%')
    // Level 16 holds the first mark (Viajante); the next one is level 20, at 600 miles.
    expect(lines(card)).toEqual(['440 milhas · Viajante ×1,02 · até 20 de dez.', 'Faltam 160 milhas para o nível 20 (×1,05)'])
    expect(card.querySelector('.ranking-passport-card-seal')).toBeNull()
    expect(within(card).getByText('Abrir passaporte →')).toBeTruthy()
  })

  it('fills the bar inside the level and shows the seal of the 12 competitions', async () => {
    const { card } = await passportCard({ ...ACTIVE_PASS_ANSWER, miles: 1_240, level: 25, level_miles: 1_200, next_level_miles: 1_300, bonus: 1.05, all_competitions: true })

    expect(card.querySelector('.ranking-passport-card-count')?.textContent).toBe('Nível 25')
    const bar = within(card).getByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('40')
    expect(bar.getAttribute('aria-valuetext')).toBe('40 de 100 milhas')
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('40%')
    expect(lines(card)[0]).toBe('1.240 milhas · Explorador ×1,05 · até 20 de dez.')
    expect(card.querySelector('.ranking-passport-card-seal')?.textContent).toBe('★ Passaporte completo')
  })

  it('names no tier under level 10 and no next step at level 30', async () => {
    const starter = await passportCard({ ...ACTIVE_PASS_ANSWER, miles: 61, level: 4, level_miles: 60, next_level_miles: 80, bonus: 1 })
    expect(lines(starter.card)).toEqual(['61 milhas · até 20 de dez.', 'Faltam 139 milhas para o nível 10 (×1,02)'])
    cleanup()

    const top = await passportCard({ ...ACTIVE_PASS_ANSWER, miles: 1_900, level: 30, level_miles: 1_800, next_level_miles: null, bonus: 1.1 })
    expect(top.card.querySelector('.ranking-passport-card-count')?.textContent).toBe('Nível 30')
    expect(lines(top.card)).toEqual(['1.900 milhas · Embaixador ×1,10 · até 20 de dez.'])
    const bar = within(top.card).getByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('100')
    expect(bar.getAttribute('aria-label')).toBe('Último nível do Passaporte')
  })

  it('goes on past level 30 with a server of the levels after it (0265), with the bonus of 30', async () => {
    const past = await passportCard(levelsPassAnswer(2_235))
    expect(past.card.querySelector('.ranking-passport-card-count')?.textContent).toBe('Nível 38')
    expect(lines(past.card)).toEqual(['2.235 milhas · Embaixador ×1,10 · até 20 de dez.', 'Faltam 165 milhas para o nível 40'])
    const bar = within(past.card).getByRole('progressbar')
    expect(bar.getAttribute('aria-label')).toBe('Progresso para o nível 39')
    expect(bar.getAttribute('aria-valuetext')).toBe('75 de 120 milhas')
    cleanup()

    const top = await passportCard(levelsPassAnswer(9_000))
    expect(top.card.querySelector('.ranking-passport-card-count')?.textContent).toBe('Nível 60')
    expect(lines(top.card)).toEqual(['9.000 milhas · Embaixador ×1,10 · até 20 de dez.'])
    expect(within(top.card).getByRole('progressbar').getAttribute('aria-label')).toBe('Último nível do Passaporte')
  })

  it.each([
    ['en', 'Passport', 'Level 16', 'Progress to level 17', '0 of 40 miles', ['440 miles · Traveler ×1.02 · until {end}', '160 miles to level 20 (×1.05)'], '★ Passport complete', 'Open passport →'],
    ['es', 'Pasaporte', 'Nivel 16', 'Progreso hacia el nivel 17', '0 de 40 millas', ['440 millas · Viajero ×1,02 · hasta {end}', 'Faltan 160 millas para el nivel 20 (×1,05)'], '★ Pasaporte completo', 'Abrir pasaporte →'],
  ] as const)('writes the card of the miles in %s', async (lang, title, level, barLabel, barText, notes, seal, cta) => {
    setLang(lang)
    const { card } = await passportCard({ ...ACTIVE_PASS_ANSWER, all_competitions: true })

    expect(within(card).getByText(title)).toBeTruthy()
    expect(card.querySelector('.ranking-passport-card-count')?.textContent).toBe(level)
    const bar = within(card).getByRole('progressbar')
    expect(bar.getAttribute('aria-label')).toBe(barLabel)
    expect(bar.getAttribute('aria-valuetext')).toBe(barText)
    // The month of the season end is written by the browser in the language of the page.
    const end = multiplayerSeasonLastDay(ACTIVE_PASS_ANSWER.season_ends_at, 'short')
    expect(end).toMatch(/20/)
    expect(lines(card)).toEqual(notes.map((note) => note.replace('{end}', end!)))
    expect(card.querySelector('.ranking-passport-card-seal')?.textContent).toBe(seal)
    expect(within(card).getByText(cta)).toBeTruthy()
  })

  it.each([
    ['a season before the miles', INACTIVE_PASS_ANSWER],
    ['a server without the miles', null],
    ['a read that throws', new Error('network')],
    ['an answer that is not a status', 'unexpected'],
  ])('keeps the card of the stamps with %s', async (_case, pass) => {
    const { card, rpc } = await passportCard(pass)

    expect(rpc).toHaveBeenCalledWith('multiplayer_pass_status')
    expect(within(card).getByText('1/6 carimbos')).toBeTruthy()
    expect(card.querySelectorAll('.ranking-passport-card-bars > span')).toHaveLength(2)
    expect(within(card).getByText('0 competições carimbadas · até 20 de dez.')).toBeTruthy()
    expect(within(card).queryByRole('progressbar')).toBeNull()
    expect(card.classList.contains('is-miles')).toBe(false)
    expect(card.textContent).not.toMatch(/Nível|milhas/)
    expect(within(card).getByText('Abrir passaporte →')).toBeTruthy()
  })

  it('shows the miles even when the stamps do not load', async () => {
    const rpc = vi.fn(async (functionName: string) => {
      if (functionName === 'multiplayer_pass_status') return { data: ACTIVE_PASS_ANSWER, error: null }
      if (functionName === 'multiplayer_passport_status') return { data: null, error: { message: 'boom' } }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const { container } = renderRanking(me(), noop, undefined, { initialMode: 'multiplayer' })

    await waitFor(() => expect(container.querySelector('.ranking-passport-card-count')?.textContent).toBe('Nível 16'))
    expect(container.querySelector('.ranking-passport-card')?.textContent).not.toContain('indisponível')
  })

  it('asks a visitor to sign in and does not read the miles', async () => {
    const rpc = milesRpc(ACTIVE_PASS_ANSWER)
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const { container } = renderRanking(authValue(), noop, undefined, { initialMode: 'multiplayer' })

    expect(await screen.findByText('Campea')).toBeTruthy()
    const card = container.querySelector('.ranking-passport-card') as HTMLElement
    expect(within(card).getByText('Entre para abrir seu passaporte.')).toBeTruthy()
    expect(within(card).getByText('—/60 carimbos')).toBeTruthy()
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain('multiplayer_pass_status')
  })

  describe('the level on the rows of the season board', () => {
    const boardRows = () => [
      multiplayerSeasonRankingRow({ user_id: 'p1', display_name: 'Embaixadora', total_points: 2_600, passport_level: 30, passport_all_competitions: true }),
      multiplayerSeasonRankingRow({ rank: 2, user_id: 'p2', display_name: 'Iniciante', total_points: 1_500, passport_level: 9, passport_all_competitions: false }),
      multiplayerSeasonRankingRow({ rank: 3, user_id: 'p3', display_name: 'Sem Milhas', total_points: 900, passport_level: 0, passport_all_competitions: false }),
      multiplayerSeasonRankingRow({ rank: 4, user_id: 'p4', display_name: 'Exploradora', total_points: 600, passport_level: 23, passport_all_competitions: true, series: 'B' }),
      multiplayerSeasonRankingRow({ rank: 5, user_id: 'p5', display_name: 'Viajante Sem Selo', total_points: 400, passport_level: 12, passport_all_competitions: false }),
      // An older server sends neither column.
      multiplayerSeasonRankingRow({ rank: 6, user_id: 'p6', display_name: 'Servidor Antigo', total_points: 300 }),
      // A seal without a level is not a season of the miles.
      multiplayerSeasonRankingRow({ rank: 7, user_id: 'p7', display_name: 'Selo Solto', total_points: 200, passport_level: 0, passport_all_competitions: true }),
      multiplayerSeasonRankingRow({ rank: 8, user_id: 'me', display_name: 'Meu Nick', total_points: 100, passport_level: 16, passport_all_competitions: false }),
    ]

    async function board() {
      mockedGetSupabase.mockResolvedValue({ rpc: milesRpc(INACTIVE_PASS_ANSWER, boardRows()) } as never)
      const { container } = renderRanking(me(), noop, undefined, { initialMode: 'multiplayer' })
      expect(await screen.findByText('Exploradora')).toBeTruthy()
      /** The podium card or the table row of a player. */
      const entry = (name: string) => screen.getByText(name).closest('.ranking-row') as HTMLElement
      const chip = (name: string) => entry(name).querySelector('.pass-level-chip')
      return { container, entry, chip }
    }

    it('marks the level and the seal, in short on the row and in full words for a screen reader', async () => {
      const { container, entry, chip } = await board()

      // The table.
      expect(chip('Exploradora')?.textContent).toBe('Nv 23 ★')
      expect(chip('Exploradora')?.getAttribute('aria-label')).toBe('Passaporte: nível 23 · Passaporte completo')
      expect(chip('Exploradora')?.getAttribute('title')).toBe('Passaporte: nível 23 · Passaporte completo')
      expect(chip('Exploradora')?.classList.contains('has-seal')).toBe(true)
      expect(chip('Viajante Sem Selo')?.textContent).toBe('Nv 12')
      expect(chip('Viajante Sem Selo')?.getAttribute('aria-label')).toBe('Passaporte: nível 12')
      expect(chip('Viajante Sem Selo')?.getAttribute('title')).toBe('Passaporte: nível 12')
      expect(chip('Viajante Sem Selo')?.classList.contains('has-seal')).toBe(false)
      expect(chip('Meu Nick')?.textContent).toBe('Nv 16')
      // The podium.
      expect(entry('Embaixadora').classList.contains('ranking-podium-card')).toBe(true)
      expect(chip('Embaixadora')?.textContent).toBe('Nv 30 ★')
      expect(chip('Embaixadora')?.getAttribute('aria-label')).toBe('Passaporte: nível 30 · Passaporte completo')
      expect(chip('Iniciante')?.textContent).toBe('Nv 9')

      // Level 0, no column and a stray seal draw nothing new.
      expect(chip('Sem Milhas')).toBeNull()
      expect(chip('Servidor Antigo')).toBeNull()
      expect(chip('Selo Solto')).toBeNull()
      expect(container.querySelectorAll('.pass-level-chip')).toHaveLength(5)

      // The chip comes with the série chip and the member badge, not in their place.
      expect(entry('Exploradora').querySelector('.mp-series-chip')?.getAttribute('data-series')).toBe('B')
      // A phone hides the chips and reads the line under the name.
      expect(entry('Exploradora').querySelector('.ranking-name-sub')?.getAttribute('data-sub')).toMatch(/^3\/\d+ · Série B · Nv 23 ★$/)
      expect(entry('Viajante Sem Selo').querySelector('.ranking-name-sub')?.getAttribute('data-sub')).toMatch(/^3\/\d+ · Nv 12$/)
      expect(entry('Servidor Antigo').querySelector('.ranking-name-sub')?.getAttribute('data-sub')).toMatch(/^3\/\d+$/)
    })

    it.each([
      ['en', 'Lv 23 ★', 'Passport: level 23 · Passport complete', 'Lv 12', 'Passport: level 12'],
      ['es', 'Nv 23 ★', 'Pasaporte: nivel 23 · Pasaporte completo', 'Nv 12', 'Pasaporte: nivel 12'],
    ] as const)('writes the chip in %s', async (lang, sealText, sealLabel, plainText, plainLabel) => {
      setLang(lang)
      const { chip } = await board()

      expect(chip('Exploradora')?.textContent).toBe(sealText)
      expect(chip('Exploradora')?.getAttribute('aria-label')).toBe(sealLabel)
      expect(chip('Exploradora')?.getAttribute('title')).toBe(sealLabel)
      expect(chip('Viajante Sem Selo')?.textContent).toBe(plainText)
      expect(chip('Viajante Sem Selo')?.getAttribute('aria-label')).toBe(plainLabel)
    })

    it('keeps the level off the boards that are not the season', async () => {
      const rpc = vi.fn(async (functionName: string) => {
        if (functionName === 'multiplayer_classic_ranking' || functionName === 'multiplayer_season_ranking') {
          return { data: [{ ...multiplayerRankingRow({ display_name: 'Clássica' }), passport_level: 23, passport_all_competitions: true }], error: null }
        }
        return { data: [], error: null }
      })
      mockedGetSupabase.mockResolvedValue({ rpc } as never)
      const { container } = renderRanking(me(), noop, undefined, { initialMode: 'multiplayer' })

      expect(await screen.findByText('Clássica')).toBeTruthy()
      // A row without the season columns is not a season row, whatever else it carries.
      expect(container.querySelector('.pass-level-chip')).toBeNull()
    })

    it('shows on the closed season the level and the seal each player ended it with', async () => {
      const closed = { season_key: '2026-11-30', season_ends_at: '2026-12-21T03:00:00Z' }
      const rpc = milesRpc(INACTIVE_PASS_ANSWER, [multiplayerSeasonRankingRow({ display_name: 'Temporada Atual', passport_level: 2, passport_all_competitions: false })])
      const rows = (functionName: string) => {
        if (functionName !== 'multiplayer_previous_season_ranking') return rpc(functionName)
        return Promise.resolve({
          data: [
            multiplayerSeasonRankingRow({ ...closed, user_id: 'c1', display_name: 'Embaixadora Encerrada', total_points: 2_600, passport_level: 30, passport_all_competitions: true }),
            multiplayerSeasonRankingRow({ ...closed, rank: 2, user_id: 'c2', display_name: 'Viajante Encerrada', total_points: 1_500, passport_level: 12, passport_all_competitions: false }),
            // A season closed before the miles answers 0 and false.
            multiplayerSeasonRankingRow({ ...closed, rank: 3, user_id: 'c3', display_name: 'Antes das Milhas', total_points: 900, passport_level: 0, passport_all_competitions: false }),
            // A server before the two columns of this board sends neither.
            multiplayerSeasonRankingRow({ ...closed, rank: 4, user_id: 'c4', display_name: 'Servidor Antigo', total_points: 300 }),
            multiplayerSeasonRankingRow({ ...closed, rank: 5, user_id: 'me', display_name: 'Meu Nick', total_points: 100, passport_level: 23, passport_all_competitions: true }),
          ],
          error: null,
        })
      }
      mockedGetSupabase.mockResolvedValue({ rpc: vi.fn(rows) } as never)
      const { container } = renderRanking(me(), noop, undefined, { initialMode: 'multiplayer' })
      expect(await screen.findByText('Temporada Atual')).toBeTruthy()

      fireEvent.click(screen.getByRole('tab', { name: 'Encerrada' }))

      expect(await screen.findByText('Embaixadora Encerrada')).toBeTruthy()
      const entry = (name: string) => screen.getByText(name).closest('.ranking-row') as HTMLElement
      const chip = (name: string) => entry(name).querySelector('.pass-level-chip')
      expect(chip('Embaixadora Encerrada')?.textContent).toBe('Nv 30 ★')
      expect(chip('Embaixadora Encerrada')?.getAttribute('aria-label')).toBe('Passaporte: nível 30 · Passaporte completo')
      expect(chip('Viajante Encerrada')?.textContent).toBe('Nv 12')
      expect(chip('Viajante Encerrada')?.classList.contains('has-seal')).toBe(false)
      expect(chip('Meu Nick')?.textContent).toBe('Nv 23 ★')
      expect(entry('Meu Nick').querySelector('.ranking-name-sub')?.getAttribute('data-sub')).toMatch(/· Nv 23 ★$/)
      expect(chip('Antes das Milhas')).toBeNull()
      expect(chip('Servidor Antigo')).toBeNull()
      // Only the rows of the closed season are on screen: the level of the current one is gone.
      expect(screen.queryByText('Temporada Atual')).toBeNull()
      expect(container.querySelectorAll('.pass-level-chip')).toHaveLength(3)
    })
  })
})
