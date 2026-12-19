// @vitest-environment jsdom
//
// "Cancelar mesmo assim" on Minha assinatura for a PIX Automático (Woovi) renewal bought on the
// website, through the real billing code (billing.ts, wooviBilling.ts, membershipManage.ts). Only the
// network (Supabase) and the platform are fake. A store build sells nothing outside the store, but
// stopping a website renewal sells nothing: the app reaches woovi-cancel and says what the website
// says, and the page it shows next offers nothing to buy.
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { Subscription } from '../src/screens/Subscription'
import { setLang } from '../src/i18n'

const server = vi.hoisted(() => ({
  /** profiles.woovi_canceled, which woovi-cancel sets. */
  wooviCanceled: false,
  /** What woovi-cancel answers with when it fails, or null when it cancels. */
  cancelError: null as string | null,
  invoke: vi.fn(),
  rpc: vi.fn(),
}))

// `ios` and `android` are the store builds (VITE_NATIVE_APP=1 on a device): isNativeExperience() is
// true and nativeStoreProvider() names the store.
const platformMocks = vi.hoisted(() => ({ platform: 'web' as 'web' | 'ios' | 'android' }))

vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => platformMocks.platform !== 'web',
  nativeStoreProvider: () => platformMocks.platform === 'ios' ? 'apple' : platformMocks.platform === 'android' ? 'google' : null,
}))

vi.mock('../src/nativeBilling', () => ({
  manageNativeSubscription: vi.fn(async () => ({ ok: true })),
  nativeBillingConfigured: () => platformMocks.platform !== 'web',
  nativePatronBillingConfigured: () => platformMocks.platform === 'ios',
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
}))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'member-1' } } } }) },
    functions: { invoke: server.invoke },
    rpc: server.rpc,
  }),
}))

const PAID_UNTIL = '2026-12-04T03:00:00.000Z'

/**
 * membership_subscription_status() for this member (migration 0118). Once woovi_canceled is set, the
 * profile has no recurring rail left, so the paid month reads as a one-off that runs out.
 */
function statusRow() {
  return {
    tier: 'member',
    rail: server.wooviCanceled ? 'pix-once' : 'woovi-pix-recurring',
    lifetimeMember: false,
    lifetimePatron: false,
    renewsAt: PAID_UNTIL,
    paidUntil: PAID_UNTIL,
    patronUntil: null,
    memberSince: null,
    subscriptionActive: !server.wooviCanceled,
    subscriptionCanceled: false,
    currentPlanKey: server.wooviCanceled ? null : 'pix-recurring',
    savedMemberDays: 0,
    pendingChange: null,
    payments: [],
    gifts: [],
  }
}

function failure(code: string) {
  return { data: null, error: { context: { json: async () => ({ error: code }) } } }
}

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'member-1',
    email: 'member@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: PAID_UNTIL,
    paidUntil: PAID_UNTIL,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: 'woovi',
    subscriptionActive: true,
    subscriptionCanceled: false,
    discordId: null,
    displayName: 'Jogador',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

function renderPage(auth: Partial<AuthValue> = {}) {
  return render(
    <AuthCtx.Provider value={authValue(auth)}>
      <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={() => {}} onCheckoutPlan={() => {}} />
    </AuthCtx.Provider>,
  )
}

async function cancelAnyway() {
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar mesmo assim' }))
}

const statusReads = () => server.rpc.mock.calls.filter(([name]) => name === 'membership_subscription_status').length

const PLATFORMS = [['the website', 'web'], ['the iOS app', 'ios'], ['the Android app', 'android']] as const
const APPS = PLATFORMS.filter(([, platform]) => platform !== 'web')

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
  platformMocks.platform = 'web'
  server.wooviCanceled = false
  server.cancelError = null
  server.rpc.mockImplementation(async (name: string) => name === 'membership_subscription_status'
    ? { data: statusRow(), error: null }
    : { data: null, error: { message: `${name} is not part of this test` } })
  server.invoke.mockImplementation(async (name: string) => {
    if (name !== 'woovi-cancel') return failure(`${name}-is-not-part-of-this-test`)
    if (server.cancelError) return failure(server.cancelError)
    server.wooviCanceled = true
    return { data: { ok: true, canceled: true }, error: null }
  })
})

describe('cancelling a website PIX Automático renewal on Minha assinatura', () => {
  it.each(PLATFORMS)('cancels it from %s through woovi-cancel', async (_where, platform) => {
    platformMocks.platform = platform
    const refreshProfile = vi.fn(async () => true)
    renderPage({ refreshProfile })
    expect(await screen.findByText(/^Renova em /)).toBeTruthy()

    await cancelAnyway()
    expect(await screen.findByText('Renovação cancelada. Seu acesso continua até a data já paga.')).toBeTruthy()
    expect(server.invoke.mock.calls).toEqual([['woovi-cancel', { body: {} }]])
    expect(server.wooviCanceled).toBe(true)
    expect(refreshProfile).toHaveBeenCalledOnce()

    // The page reads the account again: the paid month runs out, nothing renews, nothing to cancel.
    await waitFor(() => expect(statusReads()).toBe(2))
    expect(await screen.findByText(/^Vence em /)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancelar assinatura' })).toBeNull()
  })

  it.each(APPS)('offers nothing to buy after the cancel in %s', async (_where, platform) => {
    platformMocks.platform = platform
    renderPage()
    await cancelAnyway()
    await screen.findByText(/^Vence em /)

    // Only the way back is left: no reactivate, no subscribe again, no Pix, no plans.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['← voltar'])
    expect(screen.getByRole('status').textContent).toBe('Renovação cancelada. Seu acesso continua até a data já paga.')
    // Nor a word about a Pix or a website price anywhere on the page.
    expect(document.body.textContent).not.toMatch(/pix|R\$/i)
    expect(server.invoke.mock.calls).toEqual([['woovi-cancel', { body: {} }]])
  })

  it.each(PLATFORMS)('keeps the cancel step open with the usual error when woovi-cancel fails, from %s', async (_where, platform) => {
    platformMocks.platform = platform
    server.cancelError = 'woovi-cancel-failed'
    renderPage()
    await cancelAnyway()

    expect(await screen.findByText('Não consegui abrir o cancelamento agora.')).toBeTruthy()
    expect(server.invoke.mock.calls).toEqual([['woovi-cancel', { body: {} }]])
    expect(screen.getByRole('button', { name: 'Cancelar mesmo assim' })).toBeTruthy()
    expect(statusReads()).toBe(1)
  })
})
