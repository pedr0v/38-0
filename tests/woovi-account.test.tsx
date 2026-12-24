// @vitest-environment jsdom
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'

type InlineProps = {
  plan: 'pix' | 'pix-recurring'
  attemptId: string
  customer?: { name?: string }
  onPaid: () => void | Promise<void>
  onBack: () => void
}

const mocks = vi.hoisted(() => ({
  startCheckout: vi.fn(),
  manageSubscription: vi.fn(async () => ({ ok: true })),
  trackEvent: vi.fn(),
  trackPosthogEvent: vi.fn(),
  trackMembershipPurchasedOnce: vi.fn(),
  inlineProps: null as InlineProps | null,
}))

vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: false,
  startCheckout: mocks.startCheckout,
  manageSubscription: mocks.manageSubscription,
  reactivateSubscription: vi.fn(async () => ({ ok: true })),
  billingConfigured: () => true,
  // Brazilian billing with no campaign open: the member calls print the plan price.
  isBrazilBillingHost: () => true,
  asaasCardOffersAvailable: () => true,
  stripeCardOffersAvailable: () => false,
  fetchMembershipPromoStatus: vi.fn(async () => []),
  priceLabel: (cycle: string) => cycle === 'annual' ? 'R$90/ano' : 'R$10/mês',
  pixAvailable: () => true,
  pixPriceLabel: () => 'R$12',
  wooviPixAvailable: () => true,
  pixRecurringAvailable: () => true,
  pixRecurringPriceLabel: () => 'R$10/mês',
  checkoutIntentLabel: (intent: { method: string; cycle: string }) => `${intent.method}:${intent.cycle}`,
  annualBillingAvailable: () => true,
  checkoutPlanFor: (_cycle: string, method: string) => method,
  syncPendingAsaasCheckout: vi.fn(async () => ({ ok: true, paid: false })),
  hasPendingAsaasCheckoutRecovery: () => false,
  clearPendingAsaasCheckoutRecovery: vi.fn(),
}))

vi.mock('../src/components/WooviPixCheckout', () => ({
  WooviPixCheckout: (props: InlineProps) => {
    mocks.inlineProps = props
    return (
      <section aria-label="woovi-inline">
        <span>{props.plan}:{props.attemptId}:{props.customer?.name ?? 'sem-nome'}</span>
        <button onClick={() => void props.onPaid()}>server paid</button>
        <button onClick={props.onBack}>back</button>
      </section>
    )
  },
}))

vi.mock('../src/analytics', () => ({
  trackEvent: mocks.trackEvent,
  trackPosthogEvent: mocks.trackPosthogEvent,
  trackMembershipPurchasedOnce: mocks.trackMembershipPurchasedOnce,
}))
vi.mock('../src/nativeBilling', () => ({
  NATIVE_PURCHASE_SYNCED: 'native-purchase-synced',
  nativeBillingConfigured: () => false,
  restoreNativePurchases: vi.fn(async () => ({ ok: true })),
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
  syncNativePurchases: vi.fn(async () => ({ ok: true })),
  setNativeStoreUserId: vi.fn(),
}))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => false,
  isNativeExperience: () => false,
  nativeStoreProvider: () => null,
  NATIVE_APP_BUILD: false,
  NATIVE_AUTH_REDIRECT: 'zero38://auth/callback',
}))
vi.mock('../src/nativeFeedback', () => ({
  ImpactStyle: { Light: 'Light', Medium: 'Medium' },
  NotificationType: { Success: 'Success', Warning: 'Warning', Error: 'Error' },
  nativeImpact: vi.fn(),
  nativeNotify: vi.fn(),
}))
vi.mock('../src/discord', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/discord')>(),
  startDiscordLink: vi.fn(async () => ({ ok: true })),
}))
// The player card reads two per-user RPCs. The tests stub that read, so no request leaves.
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/turnstile', () => ({ loadTurnstile: vi.fn(async () => false), turnstileSiteKey: undefined }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(), pushTrophyRoom: vi.fn() }))
vi.mock('../src/ota', () => ({ setOtaHold: vi.fn() }))
vi.mock('../src/storageScope', () => ({ setActiveStorageUser: vi.fn() }))
vi.mock('../src/persistence', () => ({ claimAnonymousGameProgress: vi.fn() }))
vi.mock('@capacitor/app', () => ({ App: {} }))
vi.mock('@capacitor/browser', () => ({ Browser: {} }))

import { AccountModal } from '../src/components/AccountModal'
import { billingStateFromProfile } from '../src/profileBilling'
import { storeSubscriptionRenews } from '../src/storeSubscription'
import { setLang } from '../src/i18n'

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    membershipReady: true,
    session: null,
    userId: 'user-a',
    email: 'a@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    discordId: null,
    displayName: 'Jogador A',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
  mocks.inlineProps = null
  mocks.startCheckout.mockImplementation(async (plan: string) => ({
    ok: true,
    inline: plan === 'pix' || plan === 'pix-recurring'
      ? { provider: 'woovi', plan, attemptId: `attempt-${plan}` }
      : undefined,
  }))
})

describe('Woovi account checkout', () => {
  it('opens each PIX intent inline and keeps the same inline attempt across rerenders', async () => {
    const recurring = { method: 'pix-recurring', cycle: 'monthly' } as const
    const view = render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={recurring} />
      </AuthCtx.Provider>,
    )

    await waitFor(() => expect(screen.getByLabelText('woovi-inline').textContent).toContain('pix-recurring:attempt-pix-recurring:Jogador A'))
    expect(mocks.startCheckout).toHaveBeenCalledWith('pix-recurring', { owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(screen.getByRole('dialog', { name: 'Pagamento PIX' })).toBeTruthy()

    view.rerender(
      <AuthCtx.Provider value={authValue({ displayName: 'Jogador Atualizado' })}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={recurring} />
      </AuthCtx.Provider>,
    )
    expect(screen.getByLabelText('woovi-inline').textContent).toContain('pix-recurring:attempt-pix-recurring:Jogador Atualizado')
    expect(mocks.startCheckout).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'back' }))
    expect(screen.queryByLabelText('woovi-inline')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Sua conta' })).toBeTruthy()

    // A new intent from the membership offer opens the one-time PIX inline.
    view.rerender(
      <AuthCtx.Provider value={authValue({ displayName: 'Jogador Atualizado' })}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={{ method: 'pix', cycle: 'monthly' }} />
      </AuthCtx.Provider>,
    )
    await waitFor(() => expect(screen.getByLabelText('woovi-inline').textContent).toContain('pix:attempt-pix'))
    expect(mocks.startCheckout).toHaveBeenLastCalledWith('pix', { owner: expect.objectContaining({ userId: expect.any(String) }) })
  })

  it('refreshes and tracks a server-confirmed payment only for the same open account', async () => {
    const refreshA = vi.fn(async () => false)
    const view = render(
      <AuthCtx.Provider value={authValue({ refreshProfile: refreshA })}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={{ method: 'pix-recurring', cycle: 'monthly' }} />
      </AuthCtx.Provider>,
    )
    await waitFor(() => expect(mocks.inlineProps?.attemptId).toBe('attempt-pix-recurring'))
    const stalePaid = mocks.inlineProps!.onPaid

    const refreshB = vi.fn(async () => true)
    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-b', email: 'b@test.local', refreshProfile: refreshB })}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={{ method: 'pix-recurring', cycle: 'monthly' }} />
      </AuthCtx.Provider>,
    )
    await act(async () => { await stalePaid() })
    expect(refreshA).not.toHaveBeenCalled()
    expect(refreshB).not.toHaveBeenCalled()
    expect(mocks.trackMembershipPurchasedOnce).not.toHaveBeenCalled()

    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-b', email: 'b@test.local', refreshProfile: refreshB })}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={{ method: 'pix', cycle: 'monthly' }} />
      </AuthCtx.Provider>,
    )
    await waitFor(() => expect(mocks.inlineProps?.attemptId).toBe('attempt-pix'))
    const currentPaid = mocks.inlineProps!.onPaid
    await act(async () => { await currentPaid() })
    expect(refreshB).toHaveBeenCalledOnce()
    expect(mocks.trackMembershipPurchasedOnce).toHaveBeenCalledOnce()

    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-b', refreshProfile: refreshB })}>
        <AccountModal open={false} onClose={() => {}} />
      </AuthCtx.Provider>,
    )
    await act(async () => { await currentPaid() })
    expect(refreshB).toHaveBeenCalledOnce()
    expect(mocks.trackMembershipPurchasedOnce).toHaveBeenCalledOnce()
  })

  // 0184: the server sells no plan of its own to an account whose App Store or Google Play subscription
  // renews, and its answer already says where the plan changes. "Não consegui abrir o pagamento agora."
  // in front of it read as a passing failure worth another try.
  it('says only where the plan changes when the card checkout is refused next to a store subscription', async () => {
    const note = 'Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.'
    mocks.startCheckout.mockResolvedValue({ ok: false, error: note, code: 'billing-store-subscription-active' })
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={{ method: 'card', cycle: 'monthly' }} />
      </AuthCtx.Provider>,
    )

    expect(await screen.findByText(note)).toBeTruthy()
    expect(mocks.startCheckout).toHaveBeenCalledWith('card', { owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(screen.queryByText(/Não consegui abrir o pagamento agora/)).toBeNull()
  })

  it('keeps the lead of any other card checkout failure', async () => {
    mocks.startCheckout.mockResolvedValue({ ok: false, error: 'asaas-customer-failed' })
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={{ method: 'card', cycle: 'monthly' }} />
      </AuthCtx.Provider>,
    )

    expect(await screen.findByText('Não consegui abrir o pagamento agora. (asaas-customer-failed)')).toBeTruthy()
  })

  // asaas-checkout 409 `billing-card-checkout-pending`: startCheckout returns the sentence and the code.
  // The drawer shows the sentence alone on both of its ways into a card checkout.
  const WAIT = 'Você já tem um pagamento no cartão em andamento. Aguarde alguns minutos antes de tentar de novo.'
  const cardCheckoutPending = () => ({ ok: false, error: WAIT, code: 'billing-card-checkout-pending' })

  it('says only to wait when the member card checkout finds another card checkout open (startPayment)', async () => {
    mocks.startCheckout.mockResolvedValue(cardCheckoutPending())
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={{ method: 'card', cycle: 'monthly' }} />
      </AuthCtx.Provider>,
    )

    expect(await screen.findByText(WAIT)).toBeTruthy()
    expect(mocks.startCheckout).toHaveBeenCalledWith('card', { owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(screen.queryByText(/Não consegui abrir o pagamento agora/)).toBeNull()
    expect(screen.queryByText(/billing-card-checkout-pending/)).toBeNull()
  })

  it('says only to wait when a plan checkout finds another card checkout open (buyPlan)', async () => {
    mocks.startCheckout.mockResolvedValue(cardCheckoutPending())
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} initialCheckoutPlan={{ plan: 'patron-card' }} />
      </AuthCtx.Provider>,
    )

    expect(await screen.findByText(WAIT)).toBeTruthy()
    expect(mocks.startCheckout).toHaveBeenCalledWith('patron-card', { payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(screen.queryByText(/Não consegui abrir o pagamento agora/)).toBeNull()
    expect(screen.queryByText(/billing-card-checkout-pending/)).toBeNull()
    // No payer form either: that step belongs to `billing-payer-required` alone.
    expect(screen.queryByRole('dialog', { name: 'Pagamento no cartão' })).toBeNull()
  })
})

describe('Woovi account tier extras', () => {
  // The Member to Patrono upgrade ended (owner's decision of 18/11): the drawer opened a one-off PIX
  // Patrono at R$36 from here. It now leads to the Patrono card of the plans page and opens no checkout.
  it('sends a member to the plans page for Patrono and starts no checkout from the account drawer', async () => {
    const inTenDays = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString()
    const onSeeBenefits = vi.fn()
    const { container } = render(
      <AuthCtx.Provider value={authValue({ paid: true, provider: 'woovi', paidUntil: inTenDays, renewsAt: inTenDays })}>
        <AccountModal open onClose={() => {}} onSeeBenefits={onSeeBenefits} />
      </AuthCtx.Provider>,
    )

    const block = container.ownerDocument.querySelector('.account-plan-patron') as HTMLElement
    expect(block.textContent ?? '').not.toMatch(/R\$|ficam guardados/)
    const button = screen.getByRole('button', { name: 'Ver o Patrono →' })
    expect(block.contains(button)).toBe(true)
    fireEvent.click(button)
    expect(onSeeBenefits).toHaveBeenCalledWith('patron_account_drawer')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(mocks.startCheckout).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('woovi-inline')).toBeNull()
  })

  it('starts a Patrono checkout that the membership page asked for', async () => {
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} initialCheckoutPlan={{ plan: 'patron-pix' }} />
      </AuthCtx.Provider>,
    )

    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith('patron-pix', { payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) }))
  })

  it('gifts through a real form, never through a browser prompt', async () => {
    const prompt = vi.fn()
    ;(window as unknown as { prompt: unknown }).prompt = prompt
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Presentear um amigo' }))
    fireEvent.click(screen.getByRole('radio', { name: 'PatronoR$36' }))
    fireEvent.change(screen.getByPlaceholderText('38zero.com.br/u/craque-10'), {
      target: { value: 'https://38zero.com.br/u/amigo-9' },
    })
    let opened: (value: { ok: boolean }) => void = () => {}
    mocks.startCheckout.mockImplementationOnce(() => new Promise((resolve) => { opened = resolve }))
    fireEvent.click(screen.getByRole('button', { name: /Presentear Patrono · R\$36/ }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Abrindo…' }).disabled).toBe(true)

    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith('gift-patron-pix', { recipient: 'amigo-9', payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) }))
    expect(prompt).not.toHaveBeenCalled()
    await act(async () => { opened({ ok: true }) })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Presentear Patrono · R\$36/ }).disabled).toBe(false)
  })

  // 0184: a member who pays in the App Store or Google Play gets no website Patrono here while the
  // store subscription renews (the store would keep charging next to it), and reads where the plan
  // changes. A gift for another account still sells.
  it('offers no Patrono upgrade next to a store subscription that renews, and keeps the gift', async () => {
    const inTenDays = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString()
    const { container } = render(
      <AuthCtx.Provider value={authValue({
        paid: true, provider: 'apple', subscriptionActive: true, storeSubscriptionRenews: true, paidUntil: inTenDays, renewsAt: inTenDays,
      })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )

    expect(screen.getByText('Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.')).toBeTruthy()
    expect(container.querySelector('.account-plan-patron')).toBeNull()
    expect(screen.queryByRole('button', { name: /Patrono/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Presentear um amigo' }))
    fireEvent.change(screen.getByPlaceholderText('38zero.com.br/u/craque-10'), { target: { value: 'amigo-9' } })
    fireEvent.click(screen.getByRole('button', { name: /Presentear Membro · R\$12/ }))
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith('gift-pix', { recipient: 'amigo-9', payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) }))
  })

  it('leads to Patrono again once the store subscription no longer renews', () => {
    const inTenDays = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString()
    render(
      <AuthCtx.Provider value={authValue({ paid: true, provider: 'google', storeSubscriptionRenews: false, paidUntil: inTenDays })}>
        <AccountModal open onClose={() => {}} onSeeBenefits={() => {}} />
      </AuthCtx.Provider>,
    )

    expect(screen.getByRole('button', { name: 'Ver o Patrono →' })).toBeTruthy()
    expect(screen.queryByText(/gerenciada pela App Store/)).toBeNull()
  })

  // The provider can still name the website rail the account paid on before the store (the store
  // grant does not rewrite it), and then the drawer used to offer a PIX renewal near the end.
  it('offers no PIX renewal next to a store subscription, even when the provider names a website rail', () => {
    const inThreeDays = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()
    const member = { paid: true, provider: 'woovi' as const, subscriptionActive: false, paidUntil: inThreeDays, renewsAt: inThreeDays }
    const renewal = /Teu acesso de membro vence em 3 dias/

    const web = render(
      <AuthCtx.Provider value={authValue({ ...member, storeSubscriptionRenews: false })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )
    expect(screen.getByText(renewal)).toBeTruthy()
    web.unmount()

    render(
      <AuthCtx.Provider value={authValue({ ...member, storeSubscriptionRenews: true })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )
    expect(screen.queryByText(renewal)).toBeNull()
    expect(screen.queryByRole('button', { name: /Renovar com PIX/ })).toBeNull()
    expect(screen.getByText('Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.')).toBeTruthy()
  })
})

describe('Woovi auth profile mapping', () => {
  it('distinguishes one-off charges, live recurring plans, and canceled recurring plans', () => {
    expect(billingStateFromProfile({ billing_provider: 'woovi', woovi_charge_id: 'charge-1' }, true)).toEqual({
      provider: 'woovi', subscriptionActive: false, subscriptionCanceled: false, subscriptionReactivatable: false,
    })
    expect(billingStateFromProfile({ billing_provider: 'woovi', woovi_subscription_id: 'sub-1', woovi_canceled: false }, true)).toEqual({
      provider: 'woovi', subscriptionActive: true, subscriptionCanceled: false, subscriptionReactivatable: false,
    })
    expect(billingStateFromProfile({ billing_provider: 'woovi', woovi_subscription_id: 'sub-1', woovi_canceled: true }, true)).toEqual({
      provider: 'woovi', subscriptionActive: false, subscriptionCanceled: true, subscriptionReactivatable: false,
    })
  })

  it('keeps legacy identifier inference and lets the declared provider ignore stale subscriptions', () => {
    expect(billingStateFromProfile({ woovi_charge_id: 'charge-legacy' }, true).provider).toBe('woovi')
    expect(billingStateFromProfile({ asaas_customer_id: 'customer-legacy', asaas_subscription_id: 'sub-legacy' }, true)).toMatchObject({
      provider: 'asaas', subscriptionActive: true,
    })
    expect(billingStateFromProfile({
      billing_provider: 'woovi',
      woovi_charge_id: 'charge-current',
      asaas_subscription_id: 'sub-stale',
    }, true)).toMatchObject({ provider: 'woovi', subscriptionActive: false })
  })
})

// Mirrors SQL membership_store_subscription_renews (0184) on the same profile columns: the site hides
// its own plans exactly where the checkouts refuse them.
describe('store subscription that may still charge', () => {
  const now = Date.parse('2026-11-12T12:00:00Z')
  const later = '2026-12-12T12:00:00+00:00'
  const apple = (overrides: Record<string, unknown> = {}) => ({
    native_store_platform: 'apple', native_subscription_status: 'active', native_subscription_renews: null,
    native_subscription_expires_at: later, ...overrides,
  })
  const google = (overrides: Record<string, unknown> = {}) => ({
    native_store_platform: 'google', native_subscription_status: 'SUBSCRIPTION_STATE_ACTIVE', native_subscription_renews: true,
    native_subscription_expires_at: later, ...overrides,
  })

  it.each([
    ['an Apple member whose renewal is unknown (Apple never reports it off)', apple()],
    ['an Apple member who subscribed again after an expiry (the old false stays)', apple({ native_subscription_renews: false })],
    ['the same before the webhook, when only the app validated the purchase', apple({ native_subscription_status: 'expired', native_subscription_renews: false })],
    ['an Apple member the app validated before any webhook (no status yet)', apple({ native_subscription_status: null })],
    ['a Google Play member with renewal on', google()],
  ] as const)('counts %s', (_label, profile) => {
    expect(storeSubscriptionRenews(profile, true, now)).toBe(true)
  })

  it.each([
    ['a Google Play member who canceled', google({ native_subscription_status: 'SUBSCRIPTION_STATE_CANCELED', native_subscription_renews: false }), true],
    ['an Apple purchase that was refunded (revoked)', apple({ native_subscription_status: 'revoked', native_subscription_renews: false }), true],
    ['a store entitlement that already expired', apple({ native_subscription_expires_at: '2026-11-12T11:59:59Z' }), true],
    ['a store entitlement with no expiry', apple({ native_subscription_expires_at: null }), true],
    ['an unreadable expiry', apple({ native_subscription_expires_at: 'soon' }), true],
    ['an account with no store platform', apple({ native_store_platform: null }), true],
    ['an unknown store platform', apple({ native_store_platform: 'amazon' }), true],
    ['an account that is not a member', apple(), false],
  ] as const)('ignores %s', (_label, profile, paid) => {
    expect(storeSubscriptionRenews(profile, paid, now)).toBe(false)
  })
})
