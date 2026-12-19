// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const squadMocks = vi.hoisted(() => ({
  loadPool: vi.fn(),
}))

const supabaseMocks = vi.hoisted(() => ({
  getSupabase: vi.fn(),
}))

vi.mock('../src/data/squads', () => ({
  loadPool: squadMocks.loadPool,
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: supabaseMocks.getSupabase,
}))

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { loadPool } from '../src/data/squads'
import { activeEngineVersion } from '../src/engineSchedule'
import type { Player, Pos, Squad } from '../src/data/types'
import { getSupabase } from '../src/lib/supabase'
import { setLang } from '../src/i18n'
import { SquadBank } from '../src/screens/SquadBank'

const mockedLoadPool = vi.mocked(loadPool)
const mockedGetSupabase = vi.mocked(getSupabase)

function player(name: string, pos: Pos, overall: number): Player {
  return { name, pos: [pos], overall, facts: { role: 'titular' } }
}

const SQUADS: Squad[] = [
  {
    id: 'alpha-2001',
    year: 2001,
    club: 'Alpha',
    shortName: 'ALP',
    title: 'Campeao teste',
    titleType: 'brasileirao',
    league: 'brasileirao',
    colors: { primary: '#19713a', secondary: '#f0b313' },
    curiosity: 'Teste',
    players: [
      player('Goleiro Alpha', 'GOL', 80),
      player('Lateral D Alpha', 'LD', 81),
      player('Zagueiro Alpha 1', 'ZAG', 82),
      player('Zagueiro Alpha 2', 'ZAG', 83),
      player('Lateral E Alpha', 'LE', 80),
      player('Volante Alpha 1', 'VOL', 84),
      player('Volante Alpha 2', 'VOL', 83),
      player('Meia Alpha 1', 'MEI', 85),
      player('Meia Alpha 2', 'MEI', 84),
      player('Craque Alpha', 'CA', 91),
      player('Centroavante Alpha', 'CA', 86),
      player('Ponta Alpha', 'PE', 87),
    ],
  },
  {
    id: 'beta-1999',
    year: 1999,
    club: 'Beta',
    shortName: 'BET',
    title: 'Vice teste',
    titleType: 'vice',
    league: 'brasileirao',
    colors: { primary: '#bd3327', secondary: '#221c13' },
    curiosity: 'Teste',
    players: [
      player('Goleiro Beta', 'GOL', 70),
      player('Lateral D Beta', 'LD', 71),
      player('Zagueiro Beta 1', 'ZAG', 72),
      player('Zagueiro Beta 2', 'ZAG', 73),
      player('Lateral E Beta', 'LE', 70),
      player('Volante Beta 1', 'VOL', 74),
      player('Volante Beta 2', 'VOL', 73),
      player('Meia Beta 1', 'MEI', 75),
      player('Meia Beta 2', 'MEI', 74),
      player('Atacante Beta 1', 'CA', 76),
      player('Atacante Beta 2', 'CA', 75),
    ],
  },
]

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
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
    ...overrides,
  } as AuthValue
}

function installSupabase(rows = []) {
  const insert = vi.fn(async () => ({ error: null }))
  const order = vi.fn(async () => ({ data: rows, error: null }))
  const eq = vi.fn(() => ({ order }))
  const select = vi.fn(() => ({ eq }))
  const from = vi.fn(() => ({ select, insert }))
  mockedGetSupabase.mockResolvedValue({ from } as never)
  return { from, insert, order }
}

function renderSquadBank(auth: AuthValue, props: Partial<Parameters<typeof SquadBank>[0]> = {}) {
  return render(
    <AuthCtx.Provider value={auth}>
      <SquadBank onBack={() => {}} onUpsell={() => {}} {...props} />
    </AuthCtx.Provider>,
  )
}

async function waitForAlphaTeam() {
  const matches = await screen.findAllByText('Alpha 2001')
  expect(matches.length).toBeGreaterThan(0)
}

beforeEach(() => {
  setLang('pt')
  mockedLoadPool.mockReset()
  mockedLoadPool.mockResolvedValue(SQUADS)
  mockedGetSupabase.mockReset()
  mockedGetSupabase.mockResolvedValue(null)
  delete (window as unknown as { gtag?: unknown }).gtag
})

afterEach(() => {
  cleanup()
})

describe('SquadBank', () => {
  it('gates the screen for non-members and tracks the benefits CTA', () => {
    const onUpsell = vi.fn()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag

    renderSquadBank(authValue(), { onUpsell })

    expect(screen.getByText('Banco de Elencos')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Ver benef/i }))

    expect(onUpsell).toHaveBeenCalledOnce()
    expect(onUpsell).toHaveBeenCalledWith('squad_bank')
    expect(mockedLoadPool).not.toHaveBeenCalled()
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({
      surface: 'squad_bank',
    }))
  })

  it('loads only the selected pool for members and switches categories lazily', async () => {
    installSupabase()

    renderSquadBank(authValue({ paid: true, isRegistered: true, userId: 'member-1', email: 'member@test.local' }))

    await waitForAlphaTeam()
    expect(mockedLoadPool).toHaveBeenCalledTimes(1)
    // The squads of the version live now: before engine v8 starts, the v7 squads.
    expect(mockedLoadPool).toHaveBeenCalledWith('brasileirao', false, activeEngineVersion())

    fireEvent.click(screen.getByRole('tab', { name: /FA Cup/i }))

    await waitFor(() => expect(mockedLoadPool).toHaveBeenCalledWith('english', true, activeEngineVersion()))
    expect(mockedLoadPool).toHaveBeenCalledTimes(2)
  })

  it('submits a rating suggestion through Supabase and shows sent feedback', async () => {
    const db = installSupabase()

    renderSquadBank(authValue({ paid: true, isRegistered: true, userId: 'member-1', email: 'member@test.local' }))

    await waitForAlphaTeam()
    fireEvent.change(screen.getByLabelText(/Nota sugerida/i), { target: { value: '92' } })
    fireEvent.change(screen.getByLabelText(/Justificativa curta/i), { target: { value: 'Foi decisivo na campanha.' } })
    fireEvent.click(screen.getByRole('button', { name: /Enviar sugest/i }))

    await waitFor(() => expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 'member-1',
      pool: 'brasileirao',
      team: 'Alpha 2001',
      player: 'Craque Alpha',
      suggested_overall: 92,
      reason: 'Foi decisivo na campanha.',
    })))
    expect(await screen.findByText('enviada ✓')).toBeTruthy()
  })
})
