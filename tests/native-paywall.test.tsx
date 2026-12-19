// @vitest-environment jsdom
//
// Guideline 3.1.1: on the Brazilian storefront an iOS build may not show any button, link or CTA
// steering the player to PIX or Stripe. Today that is enforced by two runtime platform checks
// (`!appStoreBilling` and `pixAvailable()`), and tests/native-app.test.ts pins them as SOURCE TEXT.
//
// A string pin cannot see behaviour. The whole paywall is plain JS travelling inside the OTA zip,
// so a bundle published after review could reintroduce an external CTA without touching the pinned
// line at all. This suite renders the real component under native billing and asserts what a
// reviewer would actually see.
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AuthCtx } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { AuthValue } from '../src/authContext'

const nativeBillingMocks = vi.hoisted(() => ({
  nativeBillingConfigured: vi.fn(() => true),
  nativePatronBillingConfigured: vi.fn(() => false),
  nativePriceLabel: vi.fn<(cycle: string) => Promise<string>>(async (cycle) => cycle === 'annual' ? 'R$ 89,90' : 'R$ 9,90'),
  restoreNativePurchases: vi.fn(async () => ({ ok: true })),
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
  syncNativePurchases: vi.fn(async () => ({ ok: true })),
  nativeStoreBusy: vi.fn(() => false),
}))

vi.mock('../src/nativeBilling', () => nativeBillingMocks)
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  nativeStoreProvider: () => 'apple',
}))

// Coherent with the real implementation: src/billing.ts pixAvailable() returns false whenever
// newSubProvider() resolves to apple/google. Mocking native billing true while leaving PIX
// available would describe a state that cannot exist, and would test nothing real.
// Spread the real module and override only what platform detection would decide, so every other
// helper stays genuine — a hand-written stub would drift from billing.ts and test a fiction.
vi.mock('../src/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/billing')>()),
  billingConfigured: () => true,
  pixAvailable: () => false,
  annualBillingAvailable: () => true,
  priceLabel: (cycle: string) => (cycle === 'annual' ? 'R$90/ano' : 'R$10/mês'),
  pixPriceLabel: () => 'R$12',
}))

vi.mock('../src/nativeFeedback', () => ({
  nativeImpact: vi.fn(),
  nativeNotification: vi.fn(),
  nativeSelection: vi.fn(),
}))

vi.mock('../src/discord', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/discord')>(),
  startDiscordLink: vi.fn(),
}))
// The player card reads two per-user RPCs. The tests stub that read, so no request leaves.
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))

vi.mock('../src/turnstile', () => ({
  loadTurnstile: vi.fn(async () => false),
  turnstileSiteKey: undefined,
}))

import { AccountModal } from '../src/components/AccountModal'
import { Benefits } from '../src/screens/Benefits'

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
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

// The account drawer renders in a portal on document.body, so the checks read the whole body.
function renderPaywall(overrides: Partial<AuthValue> = {}) {
  render(
    <AuthCtx.Provider value={authValue(overrides)}>
      <AccountModal open onClose={() => {}} />
    </AuthCtx.Provider>,
  )
  return { container: document.body }
}

// Matches the PIX CTA copy in all three languages plus the provider names a steering link would use.
const EXTERNAL_PAYMENT_PATTERN = /pix|stripe|asaas|abacate|prefere?s? pix|no subscription|sem assinatura|sin suscripción/i

beforeEach(() => setLang('pt'))

describe('native paywall (App Store guideline 3.1.1)', () => {
  it('shows no PIX or external payment CTA to a signed-in non-member', () => {
    const { container } = renderPaywall({ isRegistered: true, userId: 'u1', email: 'a@b.com', paid: false })
    expect(container.textContent ?? '').not.toMatch(EXTERNAL_PAYMENT_PATTERN)
  })

  it('shows no PIX or external payment CTA to a signed-out visitor', () => {
    // The signed-out upsell renders its own price block (renderSignedOutMembershipAd), and that
    // one is gated on pixAvailable() ALONE — no appStoreBilling check — so it is the likeliest
    // place for an external CTA to survive on iOS.
    const { container } = renderPaywall({ isRegistered: false, paid: false })
    expect(container.textContent ?? '').not.toMatch(EXTERNAL_PAYMENT_PATTERN)
  })

  it('shows no external renewal CTA to a lapsing member', () => {
    // The near-expiry notice offers "Renovar com PIX". It is suppressed for apple/google providers
    // rather than by the native-billing flag, so it needs its own check.
    const expiringSoon = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()
    const { container } = renderPaywall({
      isRegistered: true,
      userId: 'u1',
      email: 'a@b.com',
      paid: true,
      provider: 'apple',
      subscriptionActive: false,
      paidUntil: expiringSoon,
    })
    expect(container.textContent ?? '').not.toMatch(EXTERNAL_PAYMENT_PATTERN)
  })

  it('shows no external renewal CTA to a member who paid on the website', () => {
    const expiringSoon = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()
    const { container } = renderPaywall({
      isRegistered: true,
      userId: 'u1',
      email: 'a@b.com',
      paid: true,
      provider: 'asaas',
      subscriptionActive: false,
      paidUntil: expiringSoon,
    })
    expect(container.textContent ?? '').not.toMatch(EXTERNAL_PAYMENT_PATTERN)
  })

  it('still offers the in-app purchase path, so the block is not just an empty paywall', () => {
    // A screen with no CTA at all would pass every assertion above while being useless. Prove the
    // store route is present.
    renderPaywall({ isRegistered: true, userId: 'u1', email: 'a@b.com', paid: false })
    expect(screen.getByText(/Subscribe in app|Assinar pelo app|Suscríbete en la app/i)).toBeTruthy()
  })

  it('only exposes the required legal links in the native paywall', () => {
    const { container } = renderPaywall({ isRegistered: true, userId: 'u1', email: 'a@b.com', paid: false })
    const external = [...container.querySelectorAll('a[href]')]
      .map((node) => node.getAttribute('href') ?? '')
      .filter((href) => /^https?:|^mailto:/i.test(href))
    expect(external).toEqual([
      'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/',
      'https://38zero.com.br/privacidade',
    ])
  })
  it('shows the localized store price with the renewal period before enabling purchase', async () => {
    renderPaywall({ isRegistered: true })
    const buy = screen.getByRole('button', { name: /Assinar pelo app|Subscribe in app/ })
    expect((buy as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect((buy as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getAllByText(/R\$ 9,90.*(mês|mo)/).length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: /EULA/ }).getAttribute('href')).toBe('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')
  })

  it('keeps checkout disabled when prices fail and allows retrying the store', async () => {
    nativeBillingMocks.nativePriceLabel.mockRejectedValueOnce(new Error('Store unavailable')).mockRejectedValueOnce(new Error('Store unavailable'))
    renderPaywall({ isRegistered: true })
    const retry = await screen.findByRole('button', { name: /Tentar carregar preços novamente|Retry store prices/ })
    const buy = screen.getByRole('button', { name: /Assinar pelo app|Subscribe in app/ })
    expect((buy as HTMLButtonElement).disabled).toBe(true)
    const callsBefore = nativeBillingMocks.startNativeCheckout.mock.calls.length
    fireEvent.click(buy)
    expect(nativeBillingMocks.startNativeCheckout.mock.calls.length).toBe(callsBefore)
    fireEvent.click(retry)
    await waitFor(() => expect((buy as HTMLButtonElement).disabled).toBe(false))
  })

  it('shows both store prices and passes the selected annual plan from Benefits', async () => {
    const subscribe = vi.fn()
    const { container } = render(<AuthCtx.Provider value={authValue()}><Benefits onBack={() => {}} onSubscribe={subscribe} /></AuthCtx.Provider>)
    // The annual plan leads and waits for its StoreKit price before it can start a purchase.
    const buy = screen.getByRole('button', { name: 'Assinar anual →' })
    expect((buy as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect((buy as HTMLButtonElement).disabled).toBe(false))
    expect(buy.textContent).toBe('Assinar anual · R$ 89,90 →')
    expect(screen.getByRole('radio', { name: /Mensal.*R\$ 9,90/ })).toBeTruthy()
    expect(screen.getByRole('radio', { name: /Anual.*R\$ 89,90/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getAllByText(/Membro 38-0/).length).toBeGreaterThan(0)
    expect(screen.getByText(/1 ano/)).toBeTruthy()
    fireEvent.click(buy)
    expect(subscribe).toHaveBeenCalledWith({ method: 'card', cycle: 'annual' })
    expect(container.textContent ?? '').not.toMatch(EXTERNAL_PAYMENT_PATTERN)
    expect(container.textContent ?? '').not.toMatch(/cart[aã]o|patrono/i)
    expect(screen.getByRole('link', { name: /EULA/ }).getAttribute('href')).toBe('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')
  })

  it('does not start a Benefits checkout when the store returns no prices', async () => {
    nativeBillingMocks.nativePriceLabel.mockResolvedValueOnce('').mockResolvedValueOnce('')
    const subscribe = vi.fn()
    render(<AuthCtx.Provider value={authValue()}><Benefits onBack={() => {}} onSubscribe={subscribe} /></AuthCtx.Provider>)
    await screen.findByRole('button', { name: /Tentar carregar preços novamente/ })
    const buy = screen.getByRole('button', { name: 'Assinar anual →' })
    expect((buy as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(buy)
    expect(subscribe).not.toHaveBeenCalled()
  })

})
