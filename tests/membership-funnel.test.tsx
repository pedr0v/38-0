// @vitest-environment jsdom
import './dom-setup'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { AccountModal } from '../src/components/AccountModal'
import { Benefits } from '../src/screens/Benefits'
import { MemberOffer } from '../src/components/MemberOffer'
import { Draft } from '../src/screens/Draft'
import type { CheckoutIntent } from '../src/billing'
import { rememberPendingMembershipPurchase, trackMembershipPurchasedOnce } from '../src/analytics'
import { startDraft, potPicksFor } from '../src/engine/draft'
import { mulberry32 } from '../src/engine/rng'
import { setLang } from '../src/i18n'
import { toSubscriptionStatus } from '../src/membershipManage'
import { emptyCareer, writeTrophyRoom } from '../src/records'
import { resetWelcomeBackForTests } from '../src/useWelcomeBack'
import { F433, POOLS } from './harness'

const billingMocks = vi.hoisted(() => ({
  startCheckout: vi.fn(async () => ({ ok: true })),
  manageSubscription: vi.fn(async () => ({ ok: true })),
  reactivateSubscription: vi.fn(async () => ({ ok: true })),
  syncPendingAsaasCheckout: vi.fn(async () => ({ ok: true, paid: false })),
  clearPendingAsaasCheckoutRecovery: vi.fn(),
  pix: true,
  wooviPix: true,
  pixRecurring: true,
  patronCard: false,
  promos: [] as unknown[],
}))
const nativeBillingMocks = vi.hoisted(() => ({
  configured: false,
  nativePriceLabel: vi.fn(async () => null),
}))
const discordMocks = vi.hoisted(() => ({
  startDiscordLink: vi.fn(async () => ({ ok: true })),
}))
// The read of the last plan of an account that was a member (`membership_subscription_status`).
const manageMocks = vi.hoisted(() => ({ status: vi.fn() }))

vi.mock('../src/membershipManage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/membershipManage')>()),
  fetchSubscriptionStatus: manageMocks.status,
}))

vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: true,
  startCheckout: billingMocks.startCheckout,
  manageSubscription: billingMocks.manageSubscription,
  reactivateSubscription: billingMocks.reactivateSubscription,
  billingConfigured: () => true,
  priceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => cycle === 'annual' ? 'R$90/ano' : 'R$10/mês',
  pixPriceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => cycle === 'annual' ? 'R$90' : 'R$12',
  pixRecurringPriceLabel: () => 'R$10/mês',
  checkoutIntentLabel: (intent: CheckoutIntent) =>
    `${intent.method === 'pix-recurring' ? 'PIX Automático' : intent.method === 'pix' ? 'PIX' : 'Cartão'} · ${intent.cycle === 'annual' ? 'Anual' : 'Mensal'} · ${intent.method === 'pix-recurring' ? 'R$10/mês' : intent.method === 'pix' ? (intent.cycle === 'annual' ? 'R$90' : 'R$12') : (intent.cycle === 'annual' ? 'R$90/ano' : 'R$10/mês')}`,
  pixAvailable: () => billingMocks.pix,
  wooviPixAvailable: () => billingMocks.wooviPix,
  pixRecurringAvailable: () => billingMocks.pixRecurring,
  patronCardAvailable: () => billingMocks.patronCard,
  patronPriceLabel: () => 'R$30/mês',
  fetchMembershipPromoStatus: async () => billingMocks.promos,
  isBrazilBillingHost: () => false,
  asaasCardOffersAvailable: () => false,
  stripeCardOffersAvailable: () => false,
  annualBillingAvailable: () => true,
  checkoutPlanFor: (cycle: 'monthly' | 'annual', method: 'card' | 'pix' | 'pix-recurring') =>
    method === 'pix-recurring' ? 'pix-recurring' : cycle === 'annual' ? (method === 'pix' ? 'pix-annual' : 'card-annual') : method,
  syncPendingAsaasCheckout: billingMocks.syncPendingAsaasCheckout,
  hasPendingAsaasCheckoutRecovery: () => false,
  clearPendingAsaasCheckoutRecovery: billingMocks.clearPendingAsaasCheckoutRecovery,
}))

vi.mock('../src/nativeBilling', () => ({
  nativeBillingConfigured: () => nativeBillingMocks.configured,
  nativePatronBillingConfigured: () => false,
  nativePriceLabel: nativeBillingMocks.nativePriceLabel,
  restoreNativePurchases: vi.fn(async () => ({ ok: true })),
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
  syncNativePurchases: vi.fn(async () => ({ ok: true })),
}))

vi.mock('../src/nativeFeedback', () => ({
  ImpactStyle: { Light: 'Light', Medium: 'Medium' },
  NotificationType: { Success: 'Success', Warning: 'Warning', Error: 'Error' },
  nativeImpact: vi.fn(),
  nativeNotify: vi.fn(),
}))

vi.mock('../src/discord', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/discord')>(),
  startDiscordLink: discordMocks.startDiscordLink,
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

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    // The profile of the account is in: a purchase picked signed out waits for it after the sign-in.
    paidResolved: true,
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

function installGtag() {
  const gtag = vi.fn()
  ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
  return gtag
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  billingMocks.startCheckout.mockClear()
  billingMocks.manageSubscription.mockClear()
  billingMocks.reactivateSubscription.mockClear()
  billingMocks.syncPendingAsaasCheckout.mockClear()
  billingMocks.clearPendingAsaasCheckoutRecovery.mockClear()
  billingMocks.pix = true
  billingMocks.wooviPix = true
  billingMocks.pixRecurring = true
  billingMocks.patronCard = false
  billingMocks.promos = []
  nativeBillingMocks.configured = false
  nativeBillingMocks.nativePriceLabel.mockClear()
  discordMocks.startDiscordLink.mockClear()
  manageMocks.status.mockReset()
  manageMocks.status.mockImplementation(async () => null)
  resetWelcomeBackForTests()
  delete (window as unknown as { gtag?: unknown }).gtag
})

describe('membership funnel', () => {
  it('opens the private player profile from a registered account', () => {
    const onClose = vi.fn()
    const onPlayerProfile = vi.fn()
    render(
      <AuthCtx.Provider value={authValue({
        isRegistered: true,
        userId: 'player-1',
        email: 'player@test.local',
        displayName: 'Player',
      })}>
        <AccountModal open onClose={onClose} onPlayerProfile={onPlayerProfile} />
      </AuthCtx.Provider>,
    )

    fireEvent.click(screen.getByRole('button', { name: /Molduras e medalhas/i }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(onPlayerProfile).toHaveBeenCalledOnce()
  })

  it.each([
    ['pt', 'Entrar com Apple', 'Entrar com Google'],
    ['en', 'Sign in with Apple', 'Sign in with Google'],
    ['es', 'Entrar con Apple', 'Entrar con Google'],
  ] as const)('renders localized social sign-in buttons in %s', (lang, appleLabel, googleLabel) => {
    setLang(lang)
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )

    expect(screen.getByRole('button', { name: appleLabel })).toBeTruthy()
    expect(screen.getByRole('button', { name: googleLabel })).toBeTruthy()
  })

  it('shows the sign-in of a waiting purchase as a step of that purchase', () => {
    const gtag = installGtag()
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal
          open
          onClose={() => {}}
          initialCheckoutIntent={{ method: 'pix', cycle: 'annual' }}
        />
      </AuthCtx.Provider>,
    )

    const dialog = screen.getByRole('dialog', { name: 'Finalizar compra' })
    expect(dialog.querySelector('.account-signin-title')?.textContent).toBe('Falta 1 passo para assinar.')
    expect(dialog.querySelector('.account-checkout-summary strong')?.textContent).toBe('PIX · Anual · R$90')
    expect(within(dialog).getByText('Entre na conta e o pagamento abre em seguida.')).toBeTruthy()
    // Nothing of the plain sign-in that could take the visitor out of the purchase.
    expect(dialog.textContent).not.toContain('Seus troféus em qualquer aparelho.')
    expect(dialog.querySelector('.account-reasons')).toBeNull()
    expect(dialog.querySelector('.account-member-line')).toBeNull()
    expect(screen.queryByText(/Registre-se \(opcional\)/i)).toBeNull()
    expect(gtag).toHaveBeenCalledWith('event', 'account_modal_viewed', expect.objectContaining({
      account_state: 'signed_out',
      checkout_intent: 'pix_annual',
      intent: 'checkout',
    }))
  })

  it('offers PIX renewal only when paid_until is within seven days', async () => {
    const gtag = installGtag()
    const inThreeDays = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()
    const inEightDays = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString()
    const member = {
      isRegistered: true,
      paid: true,
      userId: 'member-1',
      email: 'member@test.local',
      provider: 'asaas' as const,
      subscriptionActive: false,
    }

    const near = render(
      <AuthCtx.Provider value={authValue({ ...member, paidUntil: inThreeDays, renewsAt: inThreeDays })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )
    expect(screen.getByText('Teu acesso de membro vence em 3 dias. Renova agora — os dias somam, você não perde nada 👑')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Renovar com PIX · R$12' }))
    await waitFor(() => expect(billingMocks.startCheckout).toHaveBeenCalledWith('pix', { owner: expect.objectContaining({ userId: expect.any(String) }) }))
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'renewal_notice' }))
    near.unmount()

    const far = render(
      <AuthCtx.Provider value={authValue({ ...member, paidUntil: inEightDays, renewsAt: inEightDays })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )
    expect(screen.queryByText(/Teu acesso de membro vence em/)).toBeNull()
    far.unmount()

    render(
      <AuthCtx.Provider value={authValue({ ...member, paidUntil: null, renewsAt: null })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )
    expect(screen.queryByText(/Teu acesso de membro vence em/)).toBeNull()
  })

  it('does not offer PIX renewal while the recurring subscription is active', () => {
    const inThreeDays = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()

    render(
      <AuthCtx.Provider value={authValue({
        isRegistered: true,
        paid: true,
        userId: 'member-1',
        email: 'member@test.local',
        provider: 'asaas',
        subscriptionActive: true,
        paidUntil: inThreeDays,
        renewsAt: inThreeDays,
      })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )

    expect(screen.queryByText(/Teu acesso de membro vence em/)).toBeNull()
  })

  it('shows the signed-out sign-in without a price table and one member line to the membership page', () => {
    const gtag = installGtag()
    const onSeeBenefits = vi.fn()
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} onSeeBenefits={onSeeBenefits} />
      </AuthCtx.Provider>,
    )

    const dialog = screen.getByRole('dialog', { name: 'Entrar ou criar conta' })
    const text = dialog.textContent ?? ''
    expect(text).toContain('Seus troféus em qualquer aparelho.')
    // The sign-in buttons come right under the headline, so a phone shows them on the first screen:
    // Google, Apple, the e-mail field. The influencer code and what the free account gives follow.
    const order = [
      'Seus troféus em qualquer aparelho.', 'Entrar com Google', 'Entrar com Apple', 'ou por e-mail',
      'A gente manda um código de 6 dígitos. Sem senha.', 'Tem código de influencer?',
      'A conta é grátis. Ela guarda sua sala de troféus e libera o multiplayer, o ranking e as ligas.',
      'Sala de troféus salva no celular e no PC',
    ].map((piece) => text.indexOf(piece))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    // The influencer code waits behind its link, and opens with the cursor in the field.
    expect(screen.queryByRole('textbox', { name: /código de influencer/i })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tem código de influencer?' }))
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: /código de influencer/i }))
    expect(screen.getByPlaceholderText('seu@email.com')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Enviar código' })).toBeTruthy()
    expect(within(dialog).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Sala de troféus salva no celular e no PC',
      'Multiplayer, Arena e ligas com os amigos',
      'Seu nome no ranking do Desafio do Dia',
    ])
    expect(within(dialog).getByRole('link', { name: 'Termos' })).toBeTruthy()
    // The price table left this view: no plans, no payment methods, no PIX lines.
    expect(document.querySelector('.account-member-ad')).toBeNull()
    expect(screen.queryByRole('tab', { name: /Anual/i })).toBeNull()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByRole('button', { name: /Assinar no cartão|Pagar no PIX/i })).toBeNull()
    expect(text).not.toMatch(/PIX|R\$90\/ano|R\$12/)

    fireEvent.click(screen.getByRole('button', { name: /Membro · R\$10\/mês/ }))
    expect(onSeeBenefits).toHaveBeenCalledOnce()
    // Without a surface, App opens the membership page and not the in-place offer.
    expect(onSeeBenefits).toHaveBeenCalledWith(undefined, undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({
      surface: 'account_modal_signed_out_ad',
      action: 'see_benefits',
    }))
  })

  it('shows one checkout action for the annual, monthly, automatic PIX and one-time PIX plans', () => {
    const { container } = render(<AuthCtx.Provider value={authValue()}><Benefits onBack={() => {}} onSubscribe={() => {}} /></AuthCtx.Provider>)
    const checkout = container.querySelector('.benefits-checkout') as HTMLElement
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Zero anúncios.')
    expect(screen.getByRole('row', { name: /Temporadas completas — Brasileira e Inglesa/ })).toBeTruthy()
    expect(screen.getByRole('row', { name: /Draft sorteio padrão \+1 sorteio/ })).toBeTruthy()
    expect(screen.getByRole('row', { name: /Desafio do Dia 1 tentativa 2 tentativas/ })).toBeTruthy()
    expect(screen.getByText(/Só quem cria a sala precisa ser membro\. Seus amigos entram grátis pelo convite\./)).toBeTruthy()
    expect(within(checkout).getByRole('radio', { name: /Anual.*R\$90.*\/ano/ }).getAttribute('aria-checked')).toBe('false')
    expect(within(checkout).getByRole('radio', { name: /Mensal.*R\$10.*\/mês/ })).toBeTruthy()
    expect(within(checkout).getByRole('radio', { name: /PIX Automático.*R\$10.*\/mês/ }).getAttribute('aria-checked')).toBe('true')
    expect(within(checkout).getByRole('radio', { name: /PIX avulso.*30 dias · sem renovação.*R\$12/ })).toBeTruthy()
    expect(within(checkout).getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeTruthy()
    expect(checkout.querySelectorAll('.benefits-cta')).toHaveLength(1)
    expect(within(checkout).queryByRole('status')).toBeNull()
  })

  it('sends automatic PIX as a monthly intent and the annual plan as a yearly card intent', () => {
    const gtag = installGtag()
    const onSubscribe = vi.fn()
    render(<AuthCtx.Provider value={authValue()}><Benefits onBack={() => {}} onSubscribe={onSubscribe} /></AuthCtx.Provider>)

    fireEvent.click(screen.getByRole('radio', { name: /PIX Automático/i }))
    expect(screen.getByText('PIX Automático · renova todo mês · cancela quando quiser')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' }))

    expect(onSubscribe).toHaveBeenLastCalledWith({ method: 'pix-recurring', cycle: 'monthly' })
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({
      surface: 'benefits',
      method: 'pix-recurring',
      cycle: 'monthly',
    }))

    fireEvent.click(screen.getByRole('radio', { name: /Anual/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Assinar anual · R$90 →' }))
    expect(onSubscribe).toHaveBeenLastCalledWith({ method: 'card', cycle: 'annual' })
  })

  it('offers Woovi PIX avulso for exactly 30 days and never as an annual plan', () => {
    const onSubscribe = vi.fn()
    render(<AuthCtx.Provider value={authValue()}><Benefits onBack={() => {}} onSubscribe={onSubscribe} /></AuthCtx.Provider>)

    expect(screen.queryByRole('radio', { name: /PIX anual/i })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /PIX avulso/i }))
    expect(screen.getByText('30 dias · sem renovação')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Pagar R$12 no PIX →' }))

    expect(onSubscribe).toHaveBeenCalledWith({ method: 'pix', cycle: 'monthly' })
  })

  it('hides PIX Automático when recurring Woovi checkout is disabled', () => {
    billingMocks.pixRecurring = false
    render(<AuthCtx.Provider value={authValue()}><Benefits onBack={() => {}} onSubscribe={() => {}} /></AuthCtx.Provider>)

    expect(screen.queryByRole('radio', { name: /PIX Automático/i })).toBeNull()
    expect(screen.getByRole('radio', { name: /PIX avulso/i })).toBeTruthy()
  })

  it('keeps the free offer card-only when PIX flags are disabled', async () => {
    billingMocks.pix = false
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    const free = { isRegistered: true, userId: 'free-1', email: 'free@test.local' }
    const view = render(
      <AuthCtx.Provider value={authValue(free)}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )

    expect(screen.queryByRole('radiogroup', { name: /Forma de pagamento/i })).toBeNull()
    // One price: without PIX the picker opens on the yearly card plan. No second price under it.
    expect(screen.getByRole('button', { name: 'Assinar · R$90/ano' })).toBeTruthy()
    expect(document.querySelector('.account-offer-line')).toBeNull()
    expect(screen.queryByText(/R\$10\/mês/)).toBeNull()
    expect(screen.queryByText(/PIX/)).toBeNull()
    view.unmount()

    // A card intent from the membership offer still opens the card checkout.
    render(
      <AuthCtx.Provider value={authValue(free)}>
        <AccountModal open onClose={() => {}} initialCheckoutIntent={{ method: 'card', cycle: 'monthly' }} />
      </AuthCtx.Provider>,
    )
    await waitFor(() => expect(billingMocks.startCheckout).toHaveBeenCalledWith('card', { owner: expect.objectContaining({ userId: expect.any(String) }) }))
  })

  it('keeps annual PIX only on the legacy provider path', () => {
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    const onSubscribe = vi.fn()
    render(<AuthCtx.Provider value={authValue()}><Benefits onBack={() => {}} onSubscribe={onSubscribe} /></AuthCtx.Provider>)

    fireEvent.click(screen.getByRole('radio', { name: /PIX anual/i }))
    expect(screen.getByText('1 ano · sem renovação')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Pagar R$90 no PIX →' }))

    expect(onSubscribe).toHaveBeenCalledWith({ method: 'pix', cycle: 'annual' })
    expect(screen.getByRole('status').textContent).toContain('PIX instável')
  })

  it('never renders external PIX payment choices in the native store flow', () => {
    nativeBillingMocks.configured = true
    render(<AuthCtx.Provider value={authValue()}><Benefits onBack={() => {}} onSubscribe={() => {}} /></AuthCtx.Provider>)

    expect(screen.queryByRole('radio', { name: /PIX/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /PIX/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Assinar anual/i })).toBeTruthy()
  })

  it('does not sell another plan to an active recurring member', () => {
    render(<AuthCtx.Provider value={authValue({ paid: true, subscriptionActive: true })}><Benefits onBack={() => {}} onSubscribe={() => {}} /></AuthCtx.Provider>)
    expect(screen.getByText('Você já é do clube.')).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('button', { name: /Assinar/ })).toBeNull()
  })

  it('sends a free account to the member offer and starts each checkout intent from the offer', async () => {
    const gtag = installGtag()
    const onSeeBenefits = vi.fn()
    const free = { isRegistered: true, userId: 'free-1', email: 'free@test.local' }
    const view = render(
      <AuthCtx.Provider value={authValue(free)}>
        <AccountModal open onClose={() => {}} onSeeBenefits={onSeeBenefits} />
      </AuthCtx.Provider>,
    )

    // The drawer has no plan picker any more. It shows one price, the plan the offer opens on
    // (PIX Automático), with no second price under it, and opens the offer.
    expect(screen.queryByRole('radiogroup', { name: /Forma de pagamento/i })).toBeNull()
    expect(document.querySelector('.account-upsell')).toBeNull()
    expect(document.querySelector('.account-offer-line')).toBeNull()
    expect(document.querySelector('.account-offer')?.textContent ?? '').not.toMatch(/R\$90|R\$12/)
    fireEvent.click(screen.getByRole('button', { name: 'Assinar · R$10/mês' }))
    expect(onSeeBenefits).toHaveBeenCalledWith('account_modal', undefined)
    expect(billingMocks.startCheckout).not.toHaveBeenCalled()
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({
      surface: 'account_modal',
      action: 'see_benefits',
    }))
    view.unmount()

    // The offer calls openAccountCheckout(intent). Each intent opens its own plan.
    for (const [intent, plan] of [
      [{ method: 'card', cycle: 'annual' }, 'card-annual'],
      [{ method: 'pix-recurring', cycle: 'monthly' }, 'pix-recurring'],
      [{ method: 'pix', cycle: 'monthly' }, 'pix'],
    ] as const) {
      billingMocks.startCheckout.mockClear()
      const run = render(
        <AuthCtx.Provider value={authValue(free)}>
          <AccountModal open onClose={() => {}} initialCheckoutIntent={intent} />
        </AuthCtx.Provider>,
      )
      await waitFor(() => expect(billingMocks.startCheckout).toHaveBeenCalledWith(plan, { owner: expect.objectContaining({ userId: expect.any(String) }) }))
      expect(billingMocks.startCheckout).toHaveBeenCalledTimes(1)
      run.unmount()
    }
  })

  it('uses the Benefits intent to start signed-out checkout after OTP verification', async () => {
    const gtag = installGtag()
    const signInWithEmail = vi.fn(async () => ({ ok: true }))
    const verifyEmailCode = vi.fn<AuthValue['verifyEmailCode']>(async () => ({ ok: true }))

    function Harness() {
      const [registered, setRegistered] = useState(false)
      const [checkoutIntent, setCheckoutIntent] = useState<CheckoutIntent | null>(null)
      const [accountOpen, setAccountOpen] = useState(false)
      return (
        <AuthCtx.Provider value={authValue({
          isRegistered: registered,
          userId: registered ? 'user-1' : null,
          email: registered ? 'player@test.local' : null,
          signInWithEmail,
          verifyEmailCode: async (email, token) => {
            const result = await verifyEmailCode(email, token)
            setRegistered(true)
            return result
          },
        })}>
          <Benefits
            onBack={() => {}}
            onSubscribe={(intent) => {
              setCheckoutIntent(intent)
              setAccountOpen(true)
            }}
          />
          <AccountModal
            open={accountOpen}
            initialCheckoutIntent={checkoutIntent}
            onClose={() => setAccountOpen(false)}
          />
        </AuthCtx.Provider>
      )
    }

    render(<Harness />)
    fireEvent.click(screen.getByRole('radio', { name: /PIX Automático/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' }))

    expect(billingMocks.startCheckout).not.toHaveBeenCalled()
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({
      surface: 'benefits',
      method: 'pix-recurring',
      cycle: 'monthly',
    }))
    const step = await screen.findByRole('dialog', { name: 'Finalizar compra' })
    expect(step.querySelector('.account-checkout-summary strong')?.textContent).toBe('PIX Automático · Mensal · R$10/mês')

    fireEvent.change(screen.getByPlaceholderText('seu@email.com'), { target: { value: 'player@test.local' } })
    fireEvent.click(screen.getByRole('button', { name: /Enviar código/i }))
    await screen.findByText(/Mandamos um código/i)
    fireEvent.change(screen.getByPlaceholderText('código'), { target: { value: '12345678' } })
    fireEvent.click(screen.getByRole('button', { name: /Confirmar/i }))

    await waitFor(() => expect(billingMocks.startCheckout).toHaveBeenCalledWith('pix-recurring', { owner: expect.objectContaining({ userId: expect.any(String) }) }))
    expect(signInWithEmail).toHaveBeenCalledWith('player@test.local', undefined)
    expect(verifyEmailCode).toHaveBeenCalledWith('player@test.local', '12345678')
    expect(gtag).toHaveBeenCalledWith('event', 'auth_code_requested', expect.objectContaining({
      surface: 'account_modal',
      checkout_pending: true,
    }))
    expect(gtag).toHaveBeenCalledWith('event', 'auth_code_sent', expect.objectContaining({ surface: 'account_modal' }))
    expect(gtag).toHaveBeenCalledWith('event', 'auth_completed', expect.objectContaining({
      surface: 'account_modal',
      method: 'email_code',
    }))
    const authPayloads = JSON.stringify(gtag.mock.calls.filter((call) => String(call[1]).startsWith('auth_')))
    expect(authPayloads).not.toContain('player@test.local')
    expect(authPayloads).not.toContain('12345678')
  })

  it('starts the in-place offer checkout after sign-in, through the same account flow as the page', async () => {
    const gtag = installGtag()
    const verifyEmailCode = vi.fn<AuthValue['verifyEmailCode']>(async () => ({ ok: true }))

    function Harness() {
      const [registered, setRegistered] = useState(false)
      const [checkoutIntent, setCheckoutIntent] = useState<CheckoutIntent | null>(null)
      const [accountOpen, setAccountOpen] = useState(false)
      const [offerOpen, setOfferOpen] = useState(true)
      return (
        <AuthCtx.Provider value={authValue({
          isRegistered: registered,
          userId: registered ? 'user-1' : null,
          email: registered ? 'player@test.local' : null,
          verifyEmailCode: async (email, token) => {
            const result = await verifyEmailCode(email, token)
            setRegistered(true)
            return result
          },
        })}>
          {offerOpen && (
            <MemberOffer
              surface="daily_retry"
              onClose={() => setOfferOpen(false)}
              onSeeAllPlans={() => {}}
              onCheckout={(intent) => {
                setOfferOpen(false)
                setCheckoutIntent(intent)
                setAccountOpen(true)
              }}
            />
          )}
          <AccountModal open={accountOpen} initialCheckoutIntent={checkoutIntent} onClose={() => setAccountOpen(false)} />
        </AuthCtx.Provider>
      )
    }

    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: '★ Virar membro e jogar de novo →' }))

    // A signed-out player signs in first. Nothing is charged before the account exists.
    expect(billingMocks.startCheckout).not.toHaveBeenCalled()
    const step = await screen.findByRole('dialog', { name: 'Finalizar compra' })
    // The offer opens on PIX Automático, and the player kept it.
    expect(step.querySelector('.account-checkout-summary strong')?.textContent).toBe('PIX Automático · Mensal · R$10/mês')
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({
      surface: 'member_offer',
      offer_surface: 'daily_retry',
      method: 'pix-recurring',
      cycle: 'monthly',
      preselected: true,
    }))

    fireEvent.change(screen.getByPlaceholderText('seu@email.com'), { target: { value: 'player@test.local' } })
    fireEvent.click(screen.getByRole('button', { name: /Enviar código/i }))
    await screen.findByText(/Mandamos um código/i)
    fireEvent.change(screen.getByPlaceholderText('código'), { target: { value: '12345678' } })
    fireEvent.click(screen.getByRole('button', { name: /Confirmar/i }))

    // After the sign-in the checkout continues with the plan the player picked in the offer.
    await waitFor(() => expect(billingMocks.startCheckout).toHaveBeenCalledWith('pix-recurring', { owner: expect.objectContaining({ userId: expect.any(String) }) }))
  })

  // An account that was a member: the offer opens on the plan of its last payment, and one tap
  // starts that checkout through the same account flow as any other plan.
  it('starts the checkout of a returning member on the plan of its last payment, in one tap', async () => {
    const gtag = installGtag()
    const paidUntil = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString()
    const lapsed = { isRegistered: true, userId: 'ex-member', email: 'ex@test.local', paidUntil, renewsAt: paidUntil }
    writeTrophyRoom([], { ...emptyCareer(), campaigns: 7 }, 'ex-member')
    manageMocks.status.mockImplementation(async () => toSubscriptionStatus({
      tier: 'free',
      rail: 'none',
      paidUntil,
      payments: [{ plan: 'card-annual', amount: 90, status: 'approved', createdAt: '2025-11-12T12:00:00Z' }],
    }))

    function Harness() {
      const [checkoutIntent, setCheckoutIntent] = useState<CheckoutIntent | null>(null)
      return (
        <AuthCtx.Provider value={authValue(lapsed)}>
          {!checkoutIntent && (
            <MemberOffer surface="multiplayer_private_room" onClose={() => {}} onSeeAllPlans={() => {}} onCheckout={setCheckoutIntent} />
          )}
          <AccountModal open={!!checkoutIntent} initialCheckoutIntent={checkoutIntent} onClose={() => {}} />
        </AuthCtx.Provider>
      )
    }

    render(<Harness />)
    const offer = screen.getByRole('dialog', { name: 'Sua borda e suas 7 temporadas te esperam' })
    const yearly = await within(offer).findByRole('button', { name: '★ Assinar anual · R$90 →' })
    expect(within(offer).getAllByRole('radio').map((radio) => radio.getAttribute('data-plan'))).toEqual(['pix-recurring', 'annual', 'monthly', 'pix'])
    expect(billingMocks.startCheckout).not.toHaveBeenCalled()

    fireEvent.click(yearly)
    await waitFor(() => expect(billingMocks.startCheckout).toHaveBeenCalledWith('card-annual', { owner: expect.objectContaining({ userId: expect.any(String) }) }))
    expect(billingMocks.startCheckout).toHaveBeenCalledTimes(1)
    expect(manageMocks.status).toHaveBeenCalledTimes(1)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({
      surface: 'member_offer',
      offer_surface: 'multiplayer_private_room',
      method: 'card',
      cycle: 'annual',
      preselected: true,
      offer_variant: 'welcome_back',
      last_plan_preselected: true,
    }))
  })

  it('tracks Benefits one-time PIX clicks with surface and a monthly intent', () => {
    const gtag = installGtag()
    const onSubscribe = vi.fn()
    render(
      <AuthCtx.Provider value={authValue()}>
        <Benefits onBack={() => {}} onSubscribe={onSubscribe} />
      </AuthCtx.Provider>,
    )

    fireEvent.click(screen.getByRole('radio', { name: /Anual/i }))
    fireEvent.click(screen.getByRole('radio', { name: /PIX avulso/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Pagar R$12 no PIX →' }))

    expect(onSubscribe).toHaveBeenCalledWith({ method: 'pix', cycle: 'monthly' })
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({
      surface: 'benefits',
      method: 'pix',
      cycle: 'monthly',
    }))
  })

  it('tracks draft membership CTAs with the draft surface', () => {
    const gtag = installGtag()
    const onUpsell = vi.fn()
    const draft = startDraft(POOLS.selecoes(), F433, mulberry32(42), 3, false, potPicksFor('worldcup'))
    render(
      <AuthCtx.Provider value={authValue()}>
        <Draft
          draft={draft}
          teamName="TEST XI"
          encyclopedia={false}
          onChange={() => {}}
          onDone={() => {}}
          onUpsell={onUpsell}
        />
      </AuthCtx.Provider>,
    )

    fireEvent.click(screen.getByRole('button', { name: /\+1 sorteio · R\$10\/mês/i }))

    expect(onUpsell).toHaveBeenCalledOnce()
    expect(onUpsell).toHaveBeenCalledWith('draft', undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'draft' }))
  })

  it('sends the account modal Manage action to the first-party subscription page', () => {
    const onManageSubscription = vi.fn()
    render(
      <AuthCtx.Provider value={authValue({
        isRegistered: true, userId: 'member-1', email: 'member@test.local',
        paid: true, provider: 'stripe', subscriptionActive: true,
      })}>
        <AccountModal open onClose={() => {}} onManageSubscription={onManageSubscription} />
      </AuthCtx.Provider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Gerenciar assinatura' }))
    expect(onManageSubscription).toHaveBeenCalledOnce()
    // The provider call now lives on the page, behind the "before you cancel" step.
    expect(billingMocks.manageSubscription).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /Gerenciar \/ cancelar assinatura/ })).toBeNull()
  })

  it('shows a Discord connect button for paid unlinked members and tracks the click', async () => {
    const gtag = installGtag()
    render(
      <AuthCtx.Provider value={authValue({ isRegistered: true, userId: 'member-1', email: 'm@test.local', paid: true })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )

    fireEvent.click(screen.getByRole('button', { name: /Conectar Discord/i }))

    await waitFor(() => expect(discordMocks.startDiscordLink).toHaveBeenCalledOnce())
    expect(gtag).toHaveBeenCalledWith('event', 'discord_link_started', expect.objectContaining({
      surface: 'account_modal',
    }))
  })

  it('shows the connected Discord state when the profile has discord_id', () => {
    render(
      <AuthCtx.Provider value={authValue({
        isRegistered: true,
        userId: 'member-1',
        email: 'm@test.local',
        paid: true,
        discordId: '123456789',
      })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )

    expect(screen.getByText(/Discord conectado/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Conectar Discord/i })).toBeNull()
  })

  it('links a free account to the Discord community instead of the member role', () => {
    render(
      <AuthCtx.Provider value={authValue({ isRegistered: true, userId: 'free-1', email: 'free@test.local' })}>
        <AccountModal open onClose={() => {}} onSeeBenefits={() => {}} />
      </AuthCtx.Provider>,
    )

    const link = screen.getByRole('link', { name: /Discord.*Entrar na comunidade/ })
    expect(link.getAttribute('href')).toBe('https://discord.gg/DSvbKmnUPJ')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(screen.queryByRole('button', { name: /Conectar Discord/i })).toBeNull()
    expect(discordMocks.startDiscordLink).not.toHaveBeenCalled()
  })

  it('fires membership_purchased once for a pending checkout confirmation', () => {
    const gtag = installGtag()

    rememberPendingMembershipPurchase({ provider: 'asaas', cycle: 'monthly', method: 'pix' })
    trackMembershipPurchasedOnce()
    trackMembershipPurchasedOnce()

    const purchaseCalls = gtag.mock.calls.filter((call) => call[1] === 'membership_purchased')
    expect(purchaseCalls).toHaveLength(1)
    expect(purchaseCalls[0][2]).toMatchObject({ provider: 'asaas', cycle: 'monthly', method: 'pix' })
  })
})
