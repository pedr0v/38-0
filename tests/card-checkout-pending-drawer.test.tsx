// @vitest-environment jsdom
import './dom-setup'
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'

// asaas-checkout answers 409 `billing-card-checkout-pending` when the account has an open card checkout
// it could not close. Here the account drawer runs the site's own `startCheckout`: only the function
// call is replaced, so the text on screen is the one a player reads on both ways into a card checkout.
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  invoke: vi.fn(),
  rpc: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: vi.fn(async () => ({
    auth: { getSession: mocks.getSession },
    functions: { invoke: mocks.invoke },
    rpc: mocks.rpc,
  })),
}))
vi.mock('../src/components/WooviPixCheckout', () => ({ WooviPixCheckout: () => null }))
vi.mock('../src/analytics', () => ({
  trackEvent: vi.fn(),
  trackPosthogEvent: vi.fn(),
  trackMembershipPurchasedOnce: vi.fn(),
}))
vi.mock('../src/nativeBilling', () => ({
  NATIVE_PURCHASE_SYNCED: 'native-purchase-synced',
  manageNativeSubscription: vi.fn(async () => ({ ok: true })),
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

const CODE = 'billing-card-checkout-pending'
const copy = {
  pt: 'Você já tem um pagamento no cartão em andamento. Aguarde alguns minutos antes de tentar de novo.',
  en: 'You already have a card payment in progress. Please wait a few minutes before trying again.',
  es: 'Ya tienes un pago con tarjeta en curso. Espera unos minutos antes de intentarlo de nuevo.',
} as const
const lead = {
  pt: 'Não consegui abrir o pagamento agora.',
  en: 'Couldn\'t open checkout right now.',
  es: 'No pude abrir el pago ahora.',
} as const

function authValue(): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    membershipReady: true,
    session: null,
    userId: 'card-buyer',
    email: 'a@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    storeSubscriptionRenews: false,
    discordId: null,
    displayName: 'Jogador A',
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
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
    setFavoriteClub: async () => ({ ok: false }),
  }
}

const refusedWith = (code: string, status: number) => ({
  data: null,
  error: {
    message: 'Edge Function returned a non-2xx status code',
    context: new Response(JSON.stringify({ error: code }), { status }),
  },
})
const asaasPlans = () => mocks.invoke.mock.calls.filter(([name]) => name === 'asaas-checkout').map(([, options]) => options.body.plan)

function openDrawer(lang: 'pt' | 'en' | 'es', props: Record<string, unknown>) {
  setLang(lang)
  render(
    <AuthCtx.Provider value={authValue()}>
      <AccountModal open onClose={() => {}} {...props} />
    </AuthCtx.Provider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.stubEnv('VITE_ASAAS_ENABLED', '1')
  vi.stubEnv('VITE_ABACATEPAY_ENABLED', '')
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'card-buyer' } } } })
  mocks.rpc.mockResolvedValue({ data: [], error: null })
  mocks.invoke.mockImplementation(async (name: string) => name === 'asaas-checkout'
    ? refusedWith(CODE, 409)
    : { data: null, error: null })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('account drawer · asaas-checkout answers billing-card-checkout-pending', () => {
  it.each(['pt', 'en', 'es'] as const)('says only to wait on the member card checkout, startPayment (%s)', async (lang) => {
    openDrawer(lang, { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } })

    expect(await screen.findByText(copy[lang])).toBeTruthy()
    expect(asaasPlans()).toEqual(['card'])
    expect(document.body.textContent).not.toContain(CODE)
    expect(document.body.textContent).not.toContain(lead[lang])
  })

  it.each(['pt', 'en', 'es'] as const)('says only to wait on a plan checkout, buyPlan (%s)', async (lang) => {
    openDrawer(lang, { initialCheckoutPlan: { plan: 'patron-card' } })

    expect(await screen.findByText(copy[lang])).toBeTruthy()
    expect(asaasPlans()).toEqual(['patron-card'])
    expect(document.body.textContent).not.toContain(CODE)
    expect(document.body.textContent).not.toContain(lead[lang])
  })

  it('keeps the lead and the code of any other refusal on the member card checkout', async () => {
    mocks.invoke.mockImplementation(async (name: string) => name === 'asaas-checkout'
      ? refusedWith('asaas-customer-failed', 502)
      : { data: null, error: null })
    openDrawer('pt', { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } })

    expect(await screen.findByText(`${lead.pt} (asaas-customer-failed)`)).toBeTruthy()
    await waitFor(() => expect(asaasPlans()).toEqual(['card']))
  })
})
