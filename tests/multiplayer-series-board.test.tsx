// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { MultiplayerSeriesBoard } from '../src/components/MultiplayerSeriesBoard'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'

const mockedGetSupabase = vi.mocked(getSupabase)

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

const signedIn = () => authValue({ userId: 'me', email: 'me@test.local', isRegistered: true })

function seriesRows(series: string, size: number, callerPosition: number | null = null, callerPoints?: number) {
  const hasPromotion = series !== 'A'
  const hasRelegation = series !== 'D'
  return Array.from({ length: size }, (_, index) => {
    const position = index + 1
    const isCaller = position === callerPosition
    return {
      position,
      user_id: isCaller ? 'me' : `${series}-${position}`,
      user_key: null,
      display_name: isCaller ? 'Meu Nick' : `${series} Jogador ${position}`,
      is_member: position === 1,
      total_points: isCaller && callerPoints !== undefined ? callerPoints : 1_000 - position * 10,
      rooms_played: 12,
      titles: 0,
      zone: hasPromotion && position <= 4 ? 'promotion' : hasRelegation && position > size - 4 ? 'relegation' : null,
      movement: 'seeded',
      is_caller: isCaller,
    }
  })
}

function seriesPayload(series: string, over: Record<string, unknown> = {}) {
  const size = series === 'A' ? 20 : series === 'B' ? 30 : series === 'C' ? 40 : 212
  return {
    ready: true,
    season_key: '2026-09-27',
    season_number: 4,
    season_ends_at: '2026-10-19T03:00:00+00:00',
    series,
    size,
    promotion_spots: series === 'A' ? 0 : 4,
    relegation_spots: series === 'D' ? 0 : 4,
    caller: null,
    rows: seriesRows(series, Math.min(size, 30)),
    ...over,
  }
}

const callerInB = (position: number, points: number, zone: string | null) => ({
  series: 'B',
  position,
  total_points: points,
  zone,
  movement: 'seeded',
  previous_series: null,
})

function renderBoard(auth: AuthValue, props: Record<string, unknown> = {}) {
  return render(createElement(AuthCtx.Provider, { value: auth }, createElement(MultiplayerSeriesBoard, props)))
}

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('Divisões board', () => {
  it("opens the caller's divisão with the zone rows and the G4 status line", async () => {
    const rpc = vi.fn(async () => ({
      data: seriesPayload('B', { caller: callerInB(3, 970, 'promotion'), rows: seriesRows('B', 30, 3) }),
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderBoard(signedIn())

    expect(await screen.findByText('Você está na Série B · 3º de 30')).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('multiplayer_series_table', { p_series: null, p_limit: 30, caller: 'me' })
    expect(screen.getByText('G4: hoje você sobe pra Série A')).toBeTruthy()
    expect(screen.getByText('série sorteada pela Temporada 3')).toBeTruthy()
    expect(screen.getByText('até 18/10')).toBeTruthy()
    expect(container.querySelector('.multiplayer-series-status')?.getAttribute('data-zone')).toBe('promotion')

    const promotionRows = container.querySelectorAll('.ranking-row.is-series-promotion')
    const relegationRows = container.querySelectorAll('.ranking-row.is-series-relegation')
    expect(promotionRows).toHaveLength(4)
    expect(relegationRows).toHaveLength(4)
    // A text chip marks every zone row, so the zone never depends on color alone.
    expect(promotionRows[0].querySelector('.multiplayer-series-zone')?.textContent).toBe('▲G4')
    expect(relegationRows[0].querySelector('.multiplayer-series-zone')?.textContent).toBe('▼Z6')
    expect(container.querySelector('.ranking-row.is-current-user')?.classList.contains('is-series-promotion')).toBe(true)

    expect(screen.getByText('G4: sobe pra Série A')).toBeTruthy()
    expect(screen.getByText('Z6: cai pra Série C')).toBeTruthy()
    expect(screen.getByText('Sem pontos no fim: cai pra Série C')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Série B' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Série A' }).getAttribute('aria-pressed')).toBe('false')
    const table = container.querySelector('.multiplayer-series-table') as HTMLElement
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent))
      .toEqual(['#', 'nome', 'pontos da temporada', 'salas jogadas'])
  })

  it('loads another divisão when a tab changes and keeps the status card', async () => {
    const rpc = vi.fn(async (_name: string, args?: { p_series?: string | null }) => ({
      data: args?.p_series === 'A'
        ? seriesPayload('A', { caller: callerInB(3, 970, 'promotion') })
        : seriesPayload('B', { caller: callerInB(3, 970, 'promotion'), rows: seriesRows('B', 30, 3) }),
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderBoard(signedIn())
    expect(await screen.findByText('B Jogador 1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Série A' }))

    expect(screen.getByRole('button', { name: 'Série A' }).getAttribute('aria-pressed')).toBe('true')
    expect(await screen.findByText('A Jogador 1')).toBeTruthy()
    expect(rpc).toHaveBeenLastCalledWith('multiplayer_series_table', { p_series: 'A', p_limit: 30, caller: 'me' })
    expect(screen.queryByText('B Jogador 1')).toBeNull()
    // Série A has no G4. Its table marks the Z4 only.
    expect(container.querySelectorAll('.ranking-row.is-series-promotion')).toHaveLength(0)
    expect(container.querySelectorAll('.ranking-row.is-series-relegation')).toHaveLength(4)
    expect(screen.queryByText('G4: sobe pra Série A')).toBeNull()
    expect(screen.getByText('Z4: cai pra Série B')).toBeTruthy()
    // The status card still reads the caller's own divisão.
    expect(screen.getByText('Você está na Série B · 3º de 30')).toBeTruthy()
  })

  it('tells a caller outside the zones the points to the G4', async () => {
    const rpc = vi.fn(async () => ({
      data: seriesPayload('B', { caller: callerInB(12, 700, null), rows: seriesRows('B', 30, 12, 700) }),
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderBoard(signedIn())

    // The 4th row has 960 points: 960 - 700 + 1.
    expect(await screen.findByText('Faltam 261 pts pro G4')).toBeTruthy()
    expect(screen.getByText('Você está na Série B · 12º de 30')).toBeTruthy()
    expect(container.querySelector('.multiplayer-series-status')?.getAttribute('data-zone')).toBe('none')
  })

  it('tells a caller in the relegation zone where they fall', async () => {
    const rpc = vi.fn(async () => ({
      data: seriesPayload('B', { caller: callerInB(28, 720, 'relegation'), rows: seriesRows('B', 30, 28, 720) }),
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderBoard(signedIn())

    expect(await screen.findByText('Z6: hoje você cai pra Série C')).toBeTruthy()
  })

  it('asks a signed-out visitor to sign in and opens Série A', async () => {
    const wakeAuth = vi.fn()
    const onSignIn = vi.fn()
    const rpc = vi.fn(async () => ({ data: seriesPayload('A'), error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderBoard(authValue({ wakeAuth }), { onSignIn })

    expect(await screen.findByText('A Jogador 1')).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('multiplayer_series_table', { p_series: null, p_limit: 30, caller: null })
    expect(screen.getByRole('button', { name: 'Série A' }).getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('.multiplayer-series-status')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Entre para ver sua divisão.' }))
    expect(wakeAuth).toHaveBeenCalled()
    expect(onSignIn).toHaveBeenCalled()
  })

  it('explains the wait before the draw', async () => {
    const rpc = vi.fn(async () => ({
      data: seriesPayload('D', { ready: false, size: 0, caller: null, rows: [] }),
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderBoard(signedIn())

    expect(await screen.findByText('As divisões da Temporada 4 saem logo depois do fechamento da Temporada 3.')).toBeTruthy()
    expect(container.querySelector('.multiplayer-series-tabs')).toBeNull()
    expect(container.querySelector('.ranking-table')).toBeNull()
    expect(container.querySelector('.multiplayer-series-status')).toBeNull()
  })

  it('tells a Série D caller without points how to enter the table', async () => {
    const rpc = vi.fn(async () => ({
      data: seriesPayload('D', {
        season_number: 5,
        caller: { series: 'D', position: null, total_points: 0, zone: null, movement: 'relegated', previous_series: 'C' },
      }),
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderBoard(signedIn())

    expect(await screen.findByText('Você está na Série D')).toBeTruthy()
    expect(screen.getByText('Termine uma sala válida pra entrar na tabela.')).toBeTruthy()
    expect(screen.getByText('caiu da Série C')).toBeTruthy()
    expect(screen.getByText('Os 30 primeiros de 212 jogadores.')).toBeTruthy()
    expect(container.querySelector('.multiplayer-series-zone-line')).toBeNull()
    expect(container.querySelectorAll('.ranking-row.is-series-promotion')).toHaveLength(4)
    expect(container.querySelectorAll('.ranking-row.is-series-relegation')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Série D' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('moves the Série D caller outside the top rows to its own block', async () => {
    const callerRow = {
      ...seriesRows('D', 1)[0],
      position: 57,
      user_id: 'me',
      display_name: 'Meu Nick',
      is_caller: true,
      zone: null,
    }
    const rpc = vi.fn(async () => ({
      data: seriesPayload('D', {
        caller: { series: 'D', position: 57, total_points: 120, zone: null, movement: null, previous_series: null },
        rows: [...seriesRows('D', 30), callerRow],
      }),
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const { container } = renderBoard(signedIn())

    expect(await screen.findByText('Você está na Série D · 57º de 212')).toBeTruthy()
    const ownBlock = container.querySelector('.ranking-own') as HTMLElement
    expect(within(ownBlock).getByText('Meu Nick')).toBeTruthy()
    expect(within(ownBlock).getByText('#57')).toBeTruthy()
    expect(container.querySelectorAll('.multiplayer-series-table')[0].querySelectorAll('tbody tr')).toHaveLength(30)
  })

  it('loads a failed divisão again when its tab is clicked again', async () => {
    let failA = true
    const rpc = vi.fn(async (_name: string, args?: { p_series?: string | null }) => {
      if (args?.p_series === 'A' && failA) return { data: null, error: { message: 'boom' } }
      return {
        data: args?.p_series === 'A'
          ? seriesPayload('A', { caller: callerInB(3, 970, 'promotion') })
          : seriesPayload('B', { caller: callerInB(3, 970, 'promotion'), rows: seriesRows('B', 30, 3) }),
        error: null,
      }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderBoard(signedIn())
    expect(await screen.findByText('B Jogador 1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Série A' }))
    expect(await screen.findByText('Divisão indisponível agora.')).toBeTruthy()

    failA = false
    fireEvent.click(screen.getByRole('button', { name: 'Série A' }))
    expect(await screen.findByText('A Jogador 1')).toBeTruthy()
    expect(rpc.mock.calls.filter(([, args]) => args?.p_series === 'A')).toHaveLength(2)
  })

  it('shows an error note when the RPC fails', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'boom' } }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderBoard(signedIn())

    expect(await screen.findByText('Divisões indisponíveis agora.')).toBeTruthy()
  })

  it.each([
    ['en', 'Division 2', 'You are in Division 2 · 3rd of 30', 'Promotion zone: today you go up to Division 1'],
    ['es', 'División 2', 'Estás en la División 2 · 3º de 30', 'Zona de ascenso: hoy subes a la División 1'],
  ] as const)('renders the labels in %s', async (lang, tab, place, zoneLine) => {
    setLang(lang)
    const rpc = vi.fn(async () => ({
      data: seriesPayload('B', { caller: callerInB(3, 970, 'promotion'), rows: seriesRows('B', 30, 3) }),
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    renderBoard(signedIn())

    expect(await screen.findByText(place)).toBeTruthy()
    expect(screen.getByText(zoneLine)).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('button', { name: tab }).getAttribute('aria-pressed')).toBe('true'))
  })
})
