// @vitest-environment jsdom
//
// The renewal state of an App Store subscription, from the store to the account drawer.
//
// One profile goes through the real code on both sides: the App Store functions write it
// (tests/apple-store-world.ts runs native-store-webhook and native-store-validate over a fake App
// Store), the real AuthProvider reads it, and the real account drawer draws the plan chip and the
// "your Patrono ends" notice. Only the networks are faked.
//
// The case of the card: an App Store plan whose subscription expired once left
// `native_subscription_renews = false` on the profile, and nothing wrote true again. The player who
// subscribed again read "Cancelada" on the chip and, as a Patrono, "Teu Patrono vence em 3 dias"
// every month, while the App Store renewed and charged.
import './dom-setup'
import { useEffect } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CheckoutIntent } from '../src/billing'
import type { AuthValue } from '../src/authContext'

const mocks = vi.hoisted(() => ({
  /** Inside the iOS app (true) or on the website (false). */
  ios: false,
  getSupabase: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => false,
  isNativeExperience: () => mocks.ios,
  nativeStoreProvider: () => mocks.ios ? 'apple' : null,
}))
vi.mock('../src/nativeBilling', () => ({
  NATIVE_PURCHASE_SYNCED: 'native-purchase-synced',
  nativeBillingConfigured: () => mocks.ios,
  // The App Store sells Patrono in the iOS app.
  nativePatronBillingConfigured: () => mocks.ios,
  nativePriceLabel: vi.fn(async () => 'R$ 9,90'),
  restoreNativePurchases: vi.fn(async () => ({ ok: true })),
  setNativeStoreUserId: vi.fn(),
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
  syncNativePurchases: vi.fn(async () => ({ ok: true })),
}))
// The website of Brazil with PIX and card on, and no campaign open (as tests/account-drawer.test.tsx).
vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: false,
  startCheckout: vi.fn(),
  manageSubscription: vi.fn(async () => ({ ok: true })),
  reactivateSubscription: vi.fn(async () => ({ ok: true })),
  billingConfigured: () => true,
  priceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => cycle === 'annual' ? 'R$90/ano' : 'R$10/mês',
  pixAvailable: () => !mocks.ios,
  pixPriceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => cycle === 'annual' ? 'R$90' : 'R$12',
  wooviPixAvailable: () => !mocks.ios,
  patronCardAvailable: () => false,
  pixRecurringAvailable: () => !mocks.ios,
  pixRecurringPriceLabel: () => 'R$10/mês',
  checkoutIntentLabel: (intent: CheckoutIntent) => `${intent.method} · ${intent.cycle}`,
  isBrazilBillingHost: () => !mocks.ios,
  asaasCardOffersAvailable: () => !mocks.ios,
  stripeCardOffersAvailable: () => false,
  fetchMembershipPromoStatus: vi.fn(async () => []),
  patronPriceLabel: () => 'R$30/mês',
  annualBillingAvailable: () => true,
  checkoutPlanFor: () => 'card',
  syncPendingAsaasCheckout: vi.fn(async () => ({ ok: true, paid: false })),
  hasPendingAsaasCheckoutRecovery: () => false,
  clearPendingAsaasCheckoutRecovery: vi.fn(),
}))
vi.mock('../src/turnstile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/turnstile')>(),
  turnstileSiteKey: undefined,
  loadTurnstile: vi.fn(async () => false),
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: vi.fn(),
  trackPosthogEvent: vi.fn(),
  trackMembershipPurchasedOnce: vi.fn(),
}))
vi.mock('../src/nativeFeedback', () => ({
  ImpactStyle: { Light: 'Light', Medium: 'Medium' },
  NotificationType: { Success: 'Success', Warning: 'Warning', Error: 'Error' },
  nativeImpact: vi.fn(),
  nativeNotify: vi.fn(),
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, series: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/multiplayerProfile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/multiplayerProfile')>(),
  fetchMyMultiplayerPublicProfile: vi.fn(async () => ({ ok: true, profile: null })),
}))

import { AuthProvider } from '../src/auth'
import { useAuth } from '../src/authContext'
import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'
import { APPLE_USER, DAY_MS, ORIGINAL_TRANSACTION, appleStoreWorld, type AppleStoreWorld, type Row } from './apple-store-world'

// 15:00 UTC is the same calendar day in every time zone the suite runs in.
const NOW = Date.parse('2026-11-20T15:00:00Z')
const ENDS = NOW + 3 * DAY_MS
const iso = (ms: number) => new Date(ms).toISOString()

/** What the AuthProvider tells the screens, as of its last render. */
const seen: { auth: AuthValue | null } = { auth: null }
function AuthProbe() {
  const auth = useAuth()
  useEffect(() => { seen.auth = auth })
  return null
}

/** The account screens over the profile of `world`, read by the real AuthProvider. */
async function openDrawer(world: AppleStoreWorld) {
  mocks.getSupabase.mockResolvedValue({
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { user: { id: APPLE_USER, email: 'craque@test.local' } } } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
    // What `select('*')` of the account's own row returns: a copy of the row as it is now.
    from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...world.profile }, error: null }) }) }) })),
  })
  render(
    <AuthProvider>
      <AuthProbe />
      <AccountModal open onClose={() => {}} onSeeBenefits={() => {}} />
    </AuthProvider>,
  )
  await waitFor(() => expect(seen.auth?.membershipReady).toBe(true))
}

/** The page reads the profile again, as it does when the player comes back to it. */
async function reload() {
  await act(async () => { await seen.auth?.refreshProfile() })
}

const chip = () => document.querySelector('.account-plan-state')?.textContent ?? null
const patronNotice = () => document.querySelector('[data-notice="patron-ending"]')
const DELETE_NOTE = 'Cancele a assinatura da loja antes de apagar a conta se quiser parar próximas cobranças.'

/**
 * The profile of the card: the subscription expired a month ago (the webhook wrote false) and the
 * player subscribed again. The functions of before this rule granted the new period and left the
 * renewal column as it was.
 */
function resubscribedWithOldFalse(productId: string): Row {
  const patron = productId.startsWith('ios_patron_')
  return {
    paid: true, paid_until: iso(ENDS), renews_at: iso(ENDS), patron_until: patron ? iso(ENDS) : null,
    native_store_platform: 'apple', native_subscription_product_id: productId,
    native_subscription_status: 'active', native_subscription_renews: false,
    native_subscription_expires_at: iso(ENDS), native_subscription_purchased_at: iso(ENDS - 30 * DAY_MS),
    apple_original_transaction_id: ORIGINAL_TRANSACTION, apple_transaction_id: '2000000123450002',
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  localStorage.clear()
  localStorage.setItem('sb-test-auth-token', '{}')
  mocks.ios = false
  seen.auth = null
  setLang('pt')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe.each([
  ['on the website', false],
  ['inside the iOS app', true],
])('App Store Patrono (ios_patron_monthly) that expired once and subscribed again, %s', (_where, ios) => {
  beforeEach(() => { mocks.ios = ios })

  /** The transaction of the period that ends in 3 days, as the App Store signs it. */
  const current = (world: AppleStoreWorld) => world.transaction({
    transactionId: '2000000123450002', productId: 'ios_patron_monthly', purchaseDate: ENDS - 30 * DAY_MS, expiresDate: ENDS,
  })

  it.each([
    ['a notification about the subscription', 'notify'],
    ['the app, when it checks its receipts', 'validate'],
  ] as const)('reads "renews" and no notice once %s reaches the server', async (_case, path) => {
    const world = appleStoreWorld(resubscribedWithOldFalse('ios_patron_monthly'))
    await openDrawer(world)
    // What the old false makes of a Patrono that the App Store renews: an end, and its notice.
    expect(seen.auth).toMatchObject({ provider: 'apple', patron: true, subscriptionActive: false, storeSubscriptionRenews: true })
    expect(chip()).toBe('App Store · até 23 nov')
    expect(patronNotice()?.textContent).toContain('Teu Patrono vence em 3 dias.')

    expect((await world[path](current(world))).status).toBe(200)
    expect(world.profile.native_subscription_renews).toBe(true)
    await reload()

    expect(seen.auth).toMatchObject({ patron: true, subscriptionActive: true, storeSubscriptionRenews: true })
    expect(chip()).toBe('App Store · renova em 23 nov')
    expect(patronNotice()).toBeNull()
    if (ios) expect(screen.getByText(DELETE_NOTE)).toBeTruthy()
  })

  it('reads "renews" and no notice after the next renewal, a new period over the old false', async () => {
    const world = appleStoreWorld(resubscribedWithOldFalse('ios_patron_monthly'))
    await openDrawer(world)
    expect(patronNotice()).not.toBeNull()
    // The App Store charged the next month: a new transaction of the same subscription.
    vi.setSystemTime(ENDS - 60_000)
    await world.notify(world.transaction({
      transactionId: '2000000123450003', productId: 'ios_patron_monthly', purchaseDate: ENDS, expiresDate: ENDS + 30 * DAY_MS,
    }))
    expect(world.profile).toMatchObject({ native_subscription_renews: true, patron_until: iso(ENDS + 30 * DAY_MS) })
    await reload()

    expect(seen.auth).toMatchObject({ patron: true, subscriptionActive: true })
    expect(chip()).toBe('App Store · renova em 23 dez')
    expect(patronNotice()).toBeNull()
  })

  it('reads the end of the period and the notice when the player turned the renewal off in the App Store', async () => {
    const world = appleStoreWorld(resubscribedWithOldFalse('ios_patron_monthly'))
    await world.validate(current(world))
    await openDrawer(world)
    expect(chip()).toBe('App Store · renova em 23 nov')
    expect(patronNotice()).toBeNull()

    world.apple.autoRenew = false
    await world.notify(current(world), 'DID_CHANGE_RENEWAL_STATUS')
    expect(world.profile).toMatchObject({ paid: true, native_subscription_renews: false })
    await reload()

    // The period already paid stays, and the store may charge again if the player turns it back on.
    expect(seen.auth).toMatchObject({ paid: true, patron: true, subscriptionActive: false, storeSubscriptionRenews: true })
    expect(chip()).toBe('App Store · até 23 nov')
    expect(patronNotice()?.textContent).toContain('Teu Patrono vence em 3 dias. Gerencie a renovação na App Store.')
    // The way to renew: the iOS app sells Patrono; the website sells nothing while the store period runs.
    expect(!!screen.queryByRole('button', { name: /Ver como renovar/ })).toBe(ios)
    expect(screen.queryByText(DELETE_NOTE)).toBeNull()

    // Turned on again before the end: back to "renews", and the notice leaves.
    world.apple.autoRenew = true
    await world.notify(current(world), 'DID_CHANGE_RENEWAL_STATUS')
    await reload()
    expect(chip()).toBe('App Store · renova em 23 nov')
    expect(patronNotice()).toBeNull()
  })
})

describe.each([
  ['on the website', false],
  ['inside the iOS app', true],
])('App Store Member (ios_member_monthly) that expired once and subscribed again, %s', (_where, ios) => {
  beforeEach(() => { mocks.ios = ios })

  const current = (world: AppleStoreWorld) => world.transaction({
    transactionId: '2000000123450002', productId: 'ios_member_monthly', purchaseDate: ENDS - 30 * DAY_MS, expiresDate: ENDS,
  })

  it.each([
    ['a notification about the subscription', 'notify'],
    ['the app, when it checks its receipts', 'validate'],
  ] as const)('reads "renews" once %s reaches the server', async (_case, path) => {
    const world = appleStoreWorld(resubscribedWithOldFalse('ios_member_monthly'))
    await openDrawer(world)
    // What the old false makes of a Member plan that the App Store renews.
    expect(seen.auth).toMatchObject({ provider: 'apple', paid: true, patron: false, subscriptionActive: false, storeSubscriptionRenews: true })
    expect(chip()).toBe('App Store · Cancelada — membro até 23 nov')

    expect((await world[path](current(world))).status).toBe(200)
    expect(world.profile.native_subscription_renews).toBe(true)
    await reload()

    expect(seen.auth).toMatchObject({ paid: true, subscriptionActive: true, storeSubscriptionRenews: true })
    expect(chip()).toBe('App Store · renova em 23 nov')
    if (ios) expect(screen.getByText(DELETE_NOTE)).toBeTruthy()
  })

  it('reads "Cancelada" when the player turned the renewal off in the App Store, and "renews" when it is on again', async () => {
    const world = appleStoreWorld(resubscribedWithOldFalse('ios_member_monthly'))
    await world.validate(current(world))
    await openDrawer(world)
    expect(chip()).toBe('App Store · renova em 23 nov')

    world.apple.autoRenew = false
    await world.notify(current(world), 'DID_CHANGE_RENEWAL_STATUS')
    await reload()
    expect(seen.auth).toMatchObject({ paid: true, subscriptionActive: false, storeSubscriptionRenews: true })
    expect(chip()).toBe('App Store · Cancelada — membro até 23 nov')
    // A store Member has no "your access ends" notice in the drawer: the store renews or ends it.
    expect(document.querySelector('[data-notice]')).toBeNull()
    expect(screen.queryByText(DELETE_NOTE)).toBeNull()

    world.apple.autoRenew = true
    await world.validate(current(world))
    await reload()
    expect(chip()).toBe('App Store · renova em 23 nov')
  })
})
