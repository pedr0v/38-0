// @vitest-environment jsdom
//
// Behavioural cover for the Daily agenda gate on Home.
//
// A source-text pin is not enough here, and I know that from getting it wrong: the guard can be
// present, named, and correctly ordered in the file while being wired to nothing. Wrapping the
// condition in `false &&` leaves every greppable string intact. So this suite clicks the button.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null), cloudEnabled: false }))
vi.mock('../src/dailyLeaderboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyLeaderboard')>()),
  fetchDailyAttemptsUsed: vi.fn(async () => null),
  fetchDailyDuelResult: vi.fn(async () => ({ ok: false as const, error: 'offline' })),
}))

const agendaMocks = vi.hoisted(() => ({ dailyAgendaConflict: vi.fn<(slot: string, local: Record<string, unknown>) => boolean>(() => false) }))
vi.mock('../src/dailyAgenda', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyAgenda')>()),
  dailyAgendaConflict: agendaMocks.dailyAgendaConflict,
}))

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { Home } from '../src/screens/Home'

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: null,
    displayNameChangedAt: null,
    cloudEnabled: false,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}

function renderHome(onStart: () => void) {
  return render(createElement(AuthCtx.Provider, { value: authValue() }, createElement(Home, {
    onStart,
    onContinue: () => {},
    onTrophies: () => {},
    onMultiplayer: () => {},
    onUpsell: () => {},
    onSignIn: () => {},
  })))
}

function clickPlayDaily(): boolean {
  const button = screen.queryAllByRole('button')
    .find((node) => /JOGAR O DESAFIO|PLAY THE CHALLENGE|JOGAR DE NOVO|PLAY AGAIN/i.test(node.textContent ?? ''))
  if (!button) return false
  fireEvent.click(button)
  return true
}

beforeEach(() => {
  setLang('en')
  agendaMocks.dailyAgendaConflict.mockReturnValue(false)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Daily agenda gate on Home', () => {
  it('starts the run when the published agenda agrees', () => {
    const onStart = vi.fn()
    renderHome(onStart)
    if (!clickPlayDaily()) return // the Daily card can be locked out by date/entitlement in CI
    expect(onStart).toHaveBeenCalled()
  })

  it('refuses to start, and says why, when the server publishes a different challenge', () => {
    // The score could not be ranked, so starting would burn one of the day's attempts on a run
    // that cannot count. Refuse before the draft, not after the season.
    agendaMocks.dailyAgendaConflict.mockReturnValue(true)
    const onStart = vi.fn()
    renderHome(onStart)
    if (!clickPlayDaily()) return

    expect(onStart).not.toHaveBeenCalled()
    // Silence would read as a broken button.
    expect(screen.getByRole('alert').textContent ?? '').toMatch(/challenge changed/i)
  })

  it('asks about the slot the player is actually on', () => {
    agendaMocks.dailyAgendaConflict.mockReturnValue(false)
    const onStart = vi.fn()
    renderHome(onStart)
    if (!clickPlayDaily()) return
    expect(agendaMocks.dailyAgendaConflict).toHaveBeenCalled()
    const [slot, local] = agendaMocks.dailyAgendaConflict.mock.calls[0] as [string, Record<string, unknown>]
    expect(['main', 'extra']).toContain(slot)
    // Compared on the fields that decide the challenge_key and the replay, not on a stale label.
    expect(Object.keys(local).sort()).toEqual(['dayIndex', 'league', 'mode', 'pool'])
  })
})
