// @vitest-environment jsdom
//
// "Minha assinatura" is the only first-party billing surface. Two rules matter here: the actions
// offered must match the account state, and "Cancelar" is always the last door — it never appears
// as a button in the actions block, and it never reaches the provider before the alternatives step.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { Subscription } from '../src/screens/Subscription'
import { setLang, type Lang } from '../src/i18n'
import type { SubscriptionRail, SubscriptionStatus } from '../src/membershipTiers'

const confirmation = { userId: 'user-1', isCurrent: expect.any(Function) }

const manageMocks = vi.hoisted(() => ({
  status: null as SubscriptionStatus | null,
  fetchSubscriptionStatus: vi.fn(),
  scheduleDowngrade: vi.fn(),
  cancelDowngrade: vi.fn(),
}))

const billingMocks = vi.hoisted(() => ({
  manageSubscription: vi.fn(async () => ({ ok: true, canceled: true })),
  // Whether the website sells PIX Automático (VITE_WOOVI_RECURRING_ENABLED, never in a store build).
  pixRecurring: false,
}))

// The PostHog-only events of the page (the PIX Automático offer). Everything else stays real.
const analyticsMocks = vi.hoisted(() => ({ posthog: vi.fn() }))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackPosthogEvent: analyticsMocks.posthog,
}))

const nativeMocks = vi.hoisted(() => ({
  manageNativeSubscription: vi.fn(async () => ({ ok: true })),
}))

// Where the page runs. `ios` and `android` are the store builds (VITE_NATIVE_APP=1 on a device):
// isNativeExperience() is true and nativeStoreProvider() names the store. Only the App Store sells
// Patrono (src/nativeBilling.ts nativePatronBillingConfigured).
const platformMocks = vi.hoisted(() => ({ platform: 'web' as 'web' | 'ios' | 'android' }))

vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => platformMocks.platform !== 'web',
  nativeStoreProvider: () => platformMocks.platform === 'ios' ? 'apple' : platformMocks.platform === 'android' ? 'google' : null,
}))

// No rail of the website offers the move back to Membro today. The tests of that flow open it here.
const planSwitch = vi.hoisted(() => ({ open: false }))
vi.mock('../src/membershipTiers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/membershipTiers')>()
  return { ...actual, planSwitchOffered: (rail: SubscriptionRail) => planSwitch.open || actual.planSwitchOffered(rail) }
})

vi.mock('../src/membershipManage', () => ({
  fetchSubscriptionStatus: manageMocks.fetchSubscriptionStatus,
  scheduleDowngrade: manageMocks.scheduleDowngrade,
  cancelDowngrade: manageMocks.cancelDowngrade,
}))

vi.mock('../src/billing', () => ({
  manageSubscription: billingMocks.manageSubscription,
  // The flag alone, so the page's own gate (website only) is what keeps the offer out of the apps.
  pixRecurringAvailable: () => billingMocks.pixRecurring,
  // The annual offer to monthly members (tests/annual-switch-offer.test.tsx) stays out of this page.
  asaasCardOffersAvailable: () => false,
}))

vi.mock('../src/nativeBilling', () => ({
  manageNativeSubscription: nativeMocks.manageNativeSubscription,
  nativePatronBillingConfigured: () => platformMocks.platform === 'ios',
}))

function status(overrides: Partial<SubscriptionStatus> = {}): SubscriptionStatus {
  return {
    tier: 'member',
    rail: 'asaas-card',
    lifetimeMember: false,
    lifetimePatron: false,
    renewsAt: '2026-11-04T00:00:00.000Z',
    paidUntil: '2026-11-04T00:00:00.000Z',
    patronUntil: null,
    memberSince: null,
    subscriptionActive: true,
    subscriptionCanceled: false,
    currentPlanKey: 'card',
    savedMemberDays: 0,
    pendingChange: null,
    payments: [],
    gifts: [],
    ...overrides,
  }
}

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: 'asaas',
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
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

function renderPage(auth: Partial<AuthValue> = {}) {
  const onBenefits = vi.fn()
  const onCheckoutPlan = vi.fn()
  const view = render(
    <AuthCtx.Provider value={authValue(auth)}>
      <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={onBenefits} onCheckoutPlan={onCheckoutPlan} />
    </AuthCtx.Provider>,
  )
  return { ...view, onBenefits, onCheckoutPlan }
}

/** The `membership_cta_clicked` payloads sent to analytics so far. */
function ctaClicks(gtag: ReturnType<typeof vi.fn>): Record<string, unknown>[] {
  return gtag.mock.calls.filter(([, name]) => name === 'membership_cta_clicked').map(([, , payload]) => payload)
}

/** Lets every pending read (the status) resolve and render before the checks. */
async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
  delete (window as unknown as { gtag?: unknown }).gtag
  platformMocks.platform = 'web'
  billingMocks.pixRecurring = false
  planSwitch.open = false
  manageMocks.status = status()
  manageMocks.fetchSubscriptionStatus.mockImplementation(async () => manageMocks.status)
  manageMocks.scheduleDowngrade.mockResolvedValue({ ok: true, action: 'scheduled', effectiveAt: null, status: null })
  manageMocks.cancelDowngrade.mockResolvedValue({ ok: true, action: 'scheduled', effectiveAt: null, status: null })
  billingMocks.manageSubscription.mockResolvedValue({ ok: true, canceled: true })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})

describe('subscription page states', () => {
  it('offers the plans to a free account and nothing to cancel', async () => {
    manageMocks.status = status({ tier: 'free', rail: 'none', subscriptionActive: false, renewsAt: null, paidUntil: null })
    const { onBenefits } = renderPage({ paid: false, provider: null, subscriptionActive: false })

    fireEvent.click(await screen.findByRole('button', { name: /Ver planos de membro/ }))
    expect(onBenefits).toHaveBeenCalledOnce()
    // No CTA surface and no click event: the plans page opens on its default offer.
    expect(onBenefits).toHaveBeenCalledWith()
    expect(screen.queryByRole('button', { name: /Cancelar/ })).toBeNull()
    expect(screen.queryByText('Cancelar assinatura')).toBeNull()
  })

  describe('the date of an access that is over', () => {
    // 23:30 of the 26th in Brasília, already the 27th in UTC.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse('2026-12-27T02:30:00Z'))
    })
    afterEach(() => { vi.useRealTimers() })
    const line = async (overrides: Partial<SubscriptionStatus>, auth: Partial<AuthValue> = {}) => {
      manageMocks.status = status({ rail: 'none', subscriptionActive: false, renewsAt: null, ...overrides })
      const { container } = renderPage({ provider: null, subscriptionActive: false, ...auth })
      await waitFor(() => expect(container.querySelector('.subscription-when')).toBeTruthy())
      return container.querySelector('.subscription-when')!.textContent
    }
    const free = { tier: 'free' } as const

    it.each([
      ['pt', 'Terminou em 24 de dezembro de 2026'],
      ['en', 'Ended on December 24, 2026'],
      ['es', 'Terminó el 24 de diciembre de 2026'],
    ] as const)('says in %s that it ended', async (lang, text) => {
      setLang(lang)
      expect(await line({ ...free, paidUntil: '2026-12-24T15:00:00Z' }, { paid: false })).toBe(text)
    })

    it.each([
      ['earlier today', '2026-12-26T15:00:00Z', 'Vence em 26 de dezembro de 2026'],
      ['tomorrow', '2026-12-27T15:00:00Z', 'Vence em 27 de dezembro de 2026'],
      ['next month', '2027-01-20T15:00:00Z', 'Vence em 20 de janeiro de 2027'],
    ])('keeps the wording of a date %s', async (_case, paidUntil, text) => {
      expect(await line({ ...free, paidUntil }, { paid: false })).toBe(text)
    })

    it('says it of a canceled card and of a canceled Stripe renewal', async () => {
      const canceled = { ...free, subscriptionCanceled: true, paidUntil: '2026-12-24T15:00:00Z' }
      expect(await line({ ...canceled, rail: 'asaas-card' }, { paid: false })).toBe('Terminou em 24 de dezembro de 2026')
      cleanup()
      expect(await line({ ...canceled, rail: 'stripe-card', renewsAt: '2026-12-23T15:00:00Z' }, { paid: false })).toBe('Terminou em 23 de dezembro de 2026')
    })

    it('leaves the date of a canceled Patrono that still has access as it was', async () => {
      const canceled = { tier: 'patron', subscriptionCanceled: true, patronUntil: '2027-01-23T15:00:00Z', paidUntil: '2027-01-20T15:00:00Z' } as const
      expect(await line({ ...canceled, rail: 'asaas-card' })).toBe('Vence em 23 de janeiro de 2027')
      cleanup()
      expect(await line({ ...canceled, rail: 'stripe-card' }, { renewsAt: null })).toBe('Vence em 20 de janeiro de 2027')
    })

    it('does not say ended of a canceled Stripe period that is over while the access goes on', async () => {
      expect(await line({ tier: 'patron', rail: 'stripe-card', subscriptionCanceled: true, renewsAt: '2026-12-24T15:00:00Z', patronUntil: '2026-12-27T15:00:00Z' }, { patron: true }))
        .toBe('Vence em 24 de dezembro de 2026')
    })

    it('names no date when the one of a canceled card cannot be read', async () => {
      expect(await line({ tier: 'member', rail: 'asaas-card', subscriptionCanceled: true, paidUntil: 'not a date' })).toBe('Sem data de renovação.')
    })

    it('dates the end of the whole access when both clocks are over', async () => {
      expect(await line({ ...free, patronUntil: '2026-12-10T15:00:00Z', paidUntil: '2026-12-24T15:00:00Z' }, { paid: false }))
        .toBe('Terminou em 24 de dezembro de 2026')
    })

    describe('of the Patrono of a member', () => {
      const member = { tier: 'member', rail: 'pix-once', patronUntil: '2026-12-24T15:00:00Z', paidUntil: '2027-01-20T15:00:00Z' } as const

      it.each([
        ['pt', 'Vence em 20 de janeiro de 2027'],
        ['en', 'Ends on January 20, 2027'],
        ['es', 'Vence el 20 de enero de 2027'],
      ] as const)('gives way to the Membro date in %s', async (lang, text) => {
        setLang(lang)
        expect(await line(member)).toBe(text)
      })

      it('gives way to it on a canceled card too', async () => {
        expect(await line({ ...member, rail: 'asaas-card', subscriptionCanceled: true })).toBe('Vence em 20 de janeiro de 2027')
      })

      it.each([
        ['nothing renews', { rail: 'none' }],
        ['nothing renews and an old renewal date is left', { rail: 'none', renewsAt: '2026-12-21T15:00:00Z' }],
        ['the renewal is canceled', { rail: 'asaas-card', subscriptionCanceled: true }],
        ['the renewal is on and has no date', { rail: 'stripe-card', subscriptionActive: true }],
      ] as [string, Partial<SubscriptionStatus>][])('is not shown when the Membro has no date and %s', async (_case, overrides) => {
        expect(await line({ ...member, paidUntil: null, ...overrides })).toBe('Sem data de renovação.')
      })

      it('leaves a renewal that is on, a canceled Stripe renewal and a lifetime Membro as they were', async () => {
        const renewsAt = '2027-01-05T15:00:00Z'
        expect(await line({ ...member, rail: 'asaas-card', subscriptionActive: true, renewsAt })).toBe('Renova em 05 de janeiro de 2027')
        cleanup()
        expect(await line({ ...member, rail: 'stripe-card', subscriptionCanceled: true, renewsAt })).toBe('Vence em 05 de janeiro de 2027')
        cleanup()
        expect(await line({ ...member, rail: 'lifetime', lifetimeMember: true })).toBe('Vitalício — enquanto o 38-0 existir.')
      })
    })

    it('leaves a running Patrono dated by its own clock', async () => {
      expect(await line({ tier: 'patron', rail: 'pix-once', patronUntil: '2027-01-10T15:00:00Z', paidUntil: '2027-02-20T15:00:00Z' }, { patron: true }))
        .toBe('Vence em 10 de janeiro de 2027')
    })
  })

  // Owner's decision of 18/11: the Member to Patrono upgrade ended. This page sells no Patrono and
  // prints no Patrono price: its block leads to the Patrono card of the plans page, the one place
  // that sells the tier, at the catalog price.
  it('leads a member to the Patrono card of the plans page and names the rail in words', async () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { container, onBenefits, onCheckoutPlan } = renderPage()

    expect(await screen.findByText('Cartão · renovação automática')).toBeTruthy()
    expect(screen.getByText(/Renova em/)).toBeTruthy()
    const block = container.querySelector('.patron-offer')!
    expect(block.querySelector('.plan-card-eyebrow')?.textContent).toBe('Patrono')
    expect(block.querySelector('.patron-offer-line')?.textContent)
      .toBe('Escudo e estádio do seu clube, entrada na sala, molduras animadas e o selo PATRONO.')
    expect(block.querySelectorAll('button')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Ver o Patrono →' }))
    // A `patron_` surface makes the plans page land on its Patrono section.
    expect(onBenefits).toHaveBeenCalledOnce()
    expect(onBenefits).toHaveBeenCalledWith('patron_subscription_page')
    const clicks = ctaClicks(gtag)
    expect(clicks).toHaveLength(1)
    expect(clicks[0]).toEqual(expect.objectContaining({ surface: 'patron_subscription_page', action: 'see_patron' }))
    expect(clicks[0]).not.toHaveProperty('plan')
    // The page's checkout callback opens only the PIX Automático renewal, never a Patrono plan.
    expect(onCheckoutPlan).not.toHaveBeenCalled()
  })

  it.each([
    ['a card', 'asaas-card', 'asaas', true],
    ['PIX Automático', 'woovi-pix-recurring', 'woovi', true],
    ['a one-off PIX', 'pix-once', 'woovi', false],
    ['a Stripe card', 'stripe-card', 'stripe', true],
  ] as const)('prints no Patrono price to a member paying by %s', async (_label, rail, provider, subscriptionActive) => {
    manageMocks.status = status({ rail, subscriptionActive })
    const { container } = renderPage({ provider, subscriptionActive })

    expect(await screen.findByRole('button', { name: 'Ver o Patrono →' })).toBeTruthy()
    await settle()
    expect(container.querySelector('.patron-offer')?.textContent).not.toMatch(/R\$|\d/)
    expect(container.querySelector('.subscription-actions')?.textContent).not.toMatch(/R\$|Crédito|hoje|Depois,|Subir/)
    expect(container.querySelector('.subscription-actions s')).toBeNull()
  })

  it.each([
    ['pt', 'Patrono', 'Escudo e estádio do seu clube, entrada na sala, molduras animadas e o selo PATRONO.', 'Ver o Patrono →'],
    ['en', 'Patron', 'Your club crest and stadium, a room entrance, animated frames and the PATRON badge.', 'See Patron →'],
    ['es', 'Patrono', 'Escudo y estadio de tu club, entrada a la sala, marcos animados y el sello PATRONO.', 'Ver el Patrono →'],
  ] as const)('words the Patrono block in every language (%s)', async (lang, eyebrow, line, button) => {
    setLang(lang)
    const { container } = renderPage()

    expect(await screen.findByRole('button', { name: button })).toBeTruthy()
    expect(container.querySelector('.patron-offer')?.textContent).toBe(`${eyebrow}${line}${button}`)
  })

  it.each([
    ['a lifetime member', { rail: 'lifetime', lifetimeMember: true, renewsAt: null, subscriptionActive: false }, { lifetimeMember: true }],
    ['a Patrono', { tier: 'patron', rail: 'asaas-card', patronUntil: '2026-11-04T00:00:00.000Z' }, { patron: true }],
    ['a free account', { tier: 'free', rail: 'none', subscriptionActive: false, renewsAt: null, paidUntil: null }, { paid: false, provider: null, subscriptionActive: false }],
  ] as const)('shows no Patrono block to %s', async (_label, state, auth) => {
    manageMocks.status = status(state)
    const { container } = renderPage(auth)

    await waitFor(() => expect(container.querySelector('.subscription-card')).not.toBeNull())
    await settle()
    expect(container.querySelector('.patron-offer')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ver o Patrono →' })).toBeNull()
  })

  it('lets a recurring patron schedule the move back to Membro', async () => {
    planSwitch.open = true
    manageMocks.status = status({ tier: 'patron', rail: 'woovi-pix-recurring', patronUntil: '2026-11-04T00:00:00.000Z', savedMemberDays: 12 })
    renderPage({ patron: true, provider: 'woovi' })

    expect(await screen.findByText(/12 dias de membro guardados/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Voltar para Membro no fim do ciclo/ }))
    await waitFor(() => expect(manageMocks.scheduleDowngrade).toHaveBeenCalledOnce())
    expect(await screen.findByText(/Você volta a Membro no fim do ciclo/)).toBeTruthy()
  })

  it('asks a PIX mandate patron to authorize the replacement charge', async () => {
    planSwitch.open = true
    manageMocks.status = status({ tier: 'patron', rail: 'woovi-pix-recurring', patronUntil: '2026-11-04T00:00:00.000Z' })
    manageMocks.scheduleDowngrade.mockResolvedValue({
      ok: true, action: 'authorize-mandate', effectiveAt: null, brCode: '00020126PIXCODE', status: null,
    })
    renderPage({ patron: true, provider: 'woovi' })

    fireEvent.click(await screen.findByRole('button', { name: /Voltar para Membro no fim do ciclo/ }))
    expect(await screen.findByText(/Falta autorizar o novo PIX Automático/)).toBeTruthy()
    expect(screen.getByText('00020126PIXCODE')).toBeTruthy()
  })

  it('says so when the server refuses the move, and leaves the page usable', async () => {
    planSwitch.open = true
    manageMocks.status = status({ tier: 'patron', rail: 'asaas-card', patronUntil: '2026-11-04T00:00:00.000Z' })
    manageMocks.scheduleDowngrade.mockResolvedValue({ ok: false, error: 'rail-not-downgradable' })
    const { container } = renderPage({ patron: true })

    const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Voltar para Membro no fim do ciclo' })
    fireEvent.click(button)
    expect(await screen.findByText('Não consegui agendar agora.')).toBeTruthy()
    expect(container.textContent).not.toContain('rail-not-downgradable')
    expect(button.disabled).toBe(false)
  })

  it.each(['asaas-card', 'woovi-pix-recurring', 'stripe-card'] as const)('shows a downgrade scheduled on %s with an undo', async (rail) => {
    manageMocks.status = status({
      tier: 'patron',
      rail,
      patronUntil: '2026-11-04T00:00:00.000Z',
      pendingChange: { kind: 'downgrade-member', effectiveAt: '2026-11-04T00:00:00.000Z' },
    })
    renderPage({ patron: true })

    expect(await screen.findByText(/Volta a Membro em/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Voltar para Membro no fim do ciclo/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'desfazer' }))
    await waitFor(() => expect(manageMocks.cancelDowngrade).toHaveBeenCalledOnce())
  })

  it('tells a one-off patron that nothing renews, with no cancel door', async () => {
    manageMocks.status = status({ tier: 'patron', rail: 'pix-once', subscriptionActive: false, renewsAt: null, patronUntil: '2026-11-04T00:00:00.000Z' })
    renderPage({ patron: true, provider: 'woovi', subscriptionActive: false })

    expect(await screen.findByText(/termina sozinho na data acima/)).toBeTruthy()
    expect(screen.queryByText('Cancelar assinatura')).toBeNull()
  })

  it('shows status only for a lifetime account', async () => {
    manageMocks.status = status({ tier: 'patron', rail: 'lifetime', lifetimeMember: true, lifetimePatron: true, renewsAt: null })
    renderPage({ patron: true, lifetimeMember: true, lifetimePatron: true })

    expect(await screen.findByText(/Vitalício — enquanto o 38-0 existir/)).toBeTruthy()
    expect(screen.getByText(/Patrono vitalício/)).toBeTruthy()
    expect(screen.queryByText('Cancelar assinatura')).toBeNull()
  })

  it('lists the last five payments in words and the gifts received', async () => {
    const plans = ['card', 'pix', 'pix-recurring', 'gift-patron-pix', 'lifetime-member', 'patron-upgrade-pix']
    manageMocks.status = status({
      payments: plans.map((plan, index) => ({ plan, amountBrl: 10 + index, status: 'paid', createdAt: `2026-10-0${index + 1}T00:00:00.000Z` })),
      gifts: [{ id: 'g1', payerName: 'Bia', tier: 'patron', days: 30, message: null, createdAt: null, seenAt: null }],
    })
    renderPage()

    // A payment row never shows a raw plan key.
    expect(await screen.findByText('Cartão')).toBeTruthy()
    expect(screen.getByText('PIX avulso')).toBeTruthy()
    expect(screen.getByText('PIX automático')).toBeTruthy()
    expect(screen.getByText('Presente · Patrono')).toBeTruthy()
    expect(screen.getByText('Vitalício · Membro')).toBeTruthy()
    // The sixth payment falls outside the five the page lists.
    expect(screen.queryByText('Upgrade Patrono')).toBeNull()
    expect(screen.getByText(/Patrono · Bia/)).toBeTruthy()
  })

  it('names a payment made in the App Store or Google Play by its store and plan, never by the product id', async () => {
    const plans = ['ios_member_monthly', 'ios_patron_annual', 'play_member_annual', 'ios_member_weekly', 'play_patron_monthly']
    manageMocks.status = status({
      rail: 'native',
      payments: plans.map((plan, index) => ({ plan, amountBrl: 14.9, status: 'approved', createdAt: `2026-10-0${index + 1}T00:00:00.000Z` })),
    })
    const { container } = renderPage({ provider: 'apple' })

    await waitFor(() => expect(container.querySelectorAll('.subscription-list li')).toHaveLength(plans.length))
    const rows = [...container.querySelectorAll('.subscription-list li')]
    // The last two are ids the app does not know: they show only their store.
    expect(rows.map((row) => row.querySelector('span')?.textContent)).toEqual([
      'App Store · Membro mensal',
      'App Store · Patrono anual',
      'Google Play · Membro anual',
      'App Store',
      'Google Play',
    ])
    expect(container.querySelector('.subscription-list')?.textContent).not.toMatch(/ios_|play_/)
  })
})

describe('cancel is always the last door', () => {
  it('keeps cancel out of the actions block and behind the alternatives step', async () => {
    const { container, onBenefits } = renderPage()

    const link = await screen.findByRole('button', { name: 'Cancelar assinatura' })
    // A quiet text link in the footer, never a button in the actions block.
    expect(link.classList.contains('link-btn')).toBe(true)
    expect(container.querySelector('.subscription-actions')?.contains(link)).toBe(false)
    expect(container.querySelector('.subscription-foot')?.contains(link)).toBe(true)

    fireEvent.click(link)
    expect(screen.getByRole('heading', { name: 'Antes de cancelar' })).toBeTruthy()
    expect(screen.getByText(/seu acesso vai até a data já paga/)).toBeTruthy()
    // A recurring member gets the softer one-off option first.
    fireEvent.click(screen.getByRole('button', { name: /Trocar para PIX avulso, sem renovação/ }))
    expect(onBenefits).toHaveBeenCalledOnce()
    expect(billingMocks.manageSubscription).not.toHaveBeenCalled()
  })

  it('offers a patron no alternative, then cancels for real', async () => {
    manageMocks.status = status({ tier: 'patron', rail: 'asaas-card', patronUntil: '2026-11-04T00:00:00.000Z' })
    renderPage({ patron: true })

    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
    expect(screen.queryByRole('button', { name: /Voltar para Membro/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Trocar para PIX avulso/ })).toBeNull()
    // No pause today: no rail supports it, so the option stays off the page.
    expect(screen.queryByRole('button', { name: /Pausar por 30 dias/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar mesmo assim' }))
    await waitFor(() => expect(billingMocks.manageSubscription).toHaveBeenCalledWith('asaas', confirmation))
    expect(await screen.findByText(/Seu acesso continua até a data já paga/)).toBeTruthy()
  })

  it('sends a store subscription to the native flow', async () => {
    manageMocks.status = status({ rail: 'native' })
    renderPage({ provider: 'apple' })

    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar mesmo assim' }))
    await waitFor(() => expect(nativeMocks.manageNativeSubscription).toHaveBeenCalledExactlyOnceWith(expect.any(Function)))
    expect(billingMocks.manageSubscription).not.toHaveBeenCalled()
  })

  it('routes an Apple member to the store-priced Patrono offer without a web checkout', async () => {
    platformMocks.platform = 'ios'
    manageMocks.status = status({ rail: 'native' })
    const { container, onBenefits } = renderPage({ provider: 'apple' })
    fireEvent.click(await screen.findByRole('button', { name: 'Ver Patrono na App Store' }))
    expect(onBenefits).toHaveBeenCalledOnce()
    expect(onBenefits).toHaveBeenCalledWith()
    await settle()
    expect(container.querySelector('.subscription-actions')?.textContent).toBe('Ver Patrono na App Store')
  })
})

// QA t_e30b4011 (06-preexistente-assinatura.png): in the iOS app, a member who paid by PIX on the site
// opened "Minha assinatura" and saw the web upgrade, "Virar Patrono · R$36 R$22.8 · Crédito de R$13.2… ·
// Subir para Patrono · R$22.8 hoje". A web price inside the app breaks App Store guideline 3.1.1, and
// the button sent `patron-pix`, which startCheckout turns into the store's Membro product in the app.
describe('the store builds never show the web Patrono upgrade', () => {
  // Every member rail of the website, with the web plan its upgrade would sell.
  const webRails = [
    ['pix-once', 'patron-pix', 'woovi'],
    ['woovi-pix-recurring', 'patron-pix-recurring', 'woovi'],
    ['asaas-card', 'patron-card', 'asaas'],
    ['stripe-card', 'patron-card', 'stripe'],
  ] as const

  it('still leads to the Patrono card on the website, with no price', async () => {
    manageMocks.status = status({ rail: 'pix-once', subscriptionActive: false, renewsAt: null, currentPlanKey: null })
    const { container, onBenefits } = renderPage({ provider: 'woovi', subscriptionActive: false })

    fireEvent.click(await screen.findByRole('button', { name: 'Ver o Patrono →' }))
    expect(onBenefits).toHaveBeenCalledWith('patron_subscription_page')
    await settle()
    expect(container.querySelector('.subscription-actions')?.textContent).not.toMatch(/R\$|Crédito/)
  })

  describe.each(['ios', 'android'] as const)('%s app', (platform) => {
    it.each(webRails)('shows no web price and no web checkout to a member on %s', async (rail, _plan, provider) => {
      platformMocks.platform = platform
      manageMocks.status = status({ rail })
      const { container, onBenefits } = renderPage({ provider })

      expect(await screen.findByText(/Renova em/)).toBeTruthy()
      await settle()
      // The actions block has nothing to offer a web subscription inside the app: no BRL price and no
      // button that could lead to a website plan.
      expect(container.querySelector('.subscription-actions')?.textContent).toBe('')
      expect(container.querySelector('.patron-offer')).toBeNull()
      expect(screen.queryByRole('button', { name: /Patrono/ })).toBeNull()
      expect(onBenefits).not.toHaveBeenCalled()
    })
  })

  it('offers no Patrono to a Google Play member: the store has no Patrono product', async () => {
    platformMocks.platform = 'android'
    manageMocks.status = status({ rail: 'native' })
    const { container, onBenefits } = renderPage({ provider: 'google' })

    expect(await screen.findByText('Assinatura pela loja do app')).toBeTruthy()
    await settle()
    expect(container.querySelector('.subscription-actions')?.textContent).toBe('')
    expect(screen.queryByRole('button', { name: /Patrono/ })).toBeNull()
    expect(onBenefits).not.toHaveBeenCalled()
  })
})

// Triage t_34f9712e (after t_4be619e6): two more spots of the page still pointed at web billing inside
// the apps. Before cancelling, a member who pays on the site got "Trocar para PIX avulso, sem
// renovação", a PIX button that leads to Benefícios, where the app sells store plans only. A lifetime
// member read "e o Patrono sai mais barato pra você", but that lower price (patron-*-lifetime-member)
// is a website plan: the stores charge everyone the same for Patrono.
describe('the store builds never point at PIX or at the website lifetime price', () => {
  // Every recurring rail of the website, with the provider the account reports.
  const recurringWebRails = [
    ['asaas-card', 'asaas'],
    ['woovi-pix-recurring', 'woovi'],
    ['stripe-card', 'stripe'],
  ] as const
  // The lifetime member note on the website, then inside the apps.
  const lifetimeNotes = [
    ['pt', 'Membro vitalício. Não há nada a renovar — e o Patrono sai mais barato pra você.', 'Membro vitalício. Não há nada a renovar.'],
    ['en', 'Lifetime member. There is nothing to renew — and Patron costs you less.', 'Lifetime member. There is nothing to renew.'],
    ['es', 'Miembro vitalicio. No hay nada que renovar — y el Patrono te cuesta menos.', 'Miembro vitalicio. No hay nada que renovar.'],
  ] as const

  /** Renders a lifetime member and returns the text of the actions block once the status loaded. */
  async function lifetimeMemberActions(lang: Lang): Promise<string | null | undefined> {
    setLang(lang)
    manageMocks.status = status({ rail: 'lifetime', lifetimeMember: true, renewsAt: null, subscriptionActive: false, currentPlanKey: 'lifetime-member' })
    const { container } = renderPage({ lifetimeMember: true })
    await waitFor(() => expect(container.querySelector('.subscription-note')).not.toBeNull())
    return container.querySelector('.subscription-actions')?.textContent
  }

  it.each(recurringWebRails)('still offers the one-off PIX before cancelling %s on the website', async (rail, provider) => {
    manageMocks.status = status({ rail })
    const { container, onBenefits } = renderPage({ provider })

    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
    expect(container.querySelector('.subscription-cancel-alts')?.textContent).toBe('Trocar para PIX avulso, sem renovação')
    fireEvent.click(screen.getByRole('button', { name: 'Trocar para PIX avulso, sem renovação' }))
    expect(onBenefits).toHaveBeenCalledOnce()
    expect(billingMocks.manageSubscription).not.toHaveBeenCalled()
  })

  it.each(lifetimeNotes)('still tells a lifetime member that Patrono costs less on the website (%s)', async (lang, webNote) => {
    expect(await lifetimeMemberActions(lang)).toBe(webNote)
  })

  describe.each(['ios', 'android'] as const)('%s app', (platform) => {
    beforeEach(() => {
      platformMocks.platform = platform
    })

    it.each(recurringWebRails)('offers no PIX before cancelling %s, and cancelling still works', async (rail, provider) => {
      manageMocks.status = status({ rail })
      const { container, onBenefits } = renderPage({ provider })

      fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
      expect(screen.getByRole('heading', { name: 'Antes de cancelar' })).toBeTruthy()
      expect(container.querySelector('.subscription-cancel-alts')).toBeNull()
      expect(container.querySelector('.subscription-cancel-step')?.textContent).not.toMatch(/PIX/i)
      expect(onBenefits).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Cancelar mesmo assim' }))
      await waitFor(() => expect(billingMocks.manageSubscription).toHaveBeenCalledWith(provider, confirmation))
      expect(await screen.findByText(/Seu acesso continua até a data já paga/)).toBeTruthy()
    })

    it.each(lifetimeNotes)('tells a lifetime member only that nothing renews (%s)', async (lang, _webNote, appNote) => {
      expect(await lifetimeMemberActions(lang)).toBe(appNote)
    })
  })
})

// Lead's decision A on t_ef74ae7d (triage t_34f9712e, item 3): inside the apps a Patrono who pays on
// the site still got "Voltar para Membro no fim do ciclo". On PIX Automático the server answers that
// move with `authorize-mandate`, and the page then asked for a new R$10 PIX authorization and showed
// the PIX code: a payment outside the App Store (guideline 3.1.1). The apps now leave that website
// plan change out, its undo too, and say only why the plan does not change there: the note names no
// browser, no site and no link (lead's decision on t_1d068815, which replaced the first text).
describe('the store builds leave the move back to Membro to the website', () => {
  // Every recurring rail of the website, with the provider the account reports.
  const recurringWebRails = [
    ['asaas-card', 'asaas'],
    ['woovi-pix-recurring', 'woovi'],
    ['stripe-card', 'stripe'],
  ] as const
  // The note the lead approved, word for word.
  const outsideNotes = [
    ['pt', 'Sua assinatura foi feita fora do app, então o plano não pode ser mudado por aqui.'],
    ['en', "Your subscription was made outside the app, so its plan can't be changed here."],
    ['es', 'Tu suscripción se hizo fuera de la app, así que el plan no se puede cambiar aquí.'],
  ] as const
  // What the website shows when the server answers `authorize-mandate`: the button, the request and
  // the label of the PIX code.
  const mandateTexts = [
    ['pt', 'Voltar para Membro no fim do ciclo', 'Falta autorizar o novo PIX Automático de R$10 no app do banco. Sem isso, a troca não vale.', 'Código PIX para autorizar:'],
    ['en', 'Go back to Member at the end of the cycle', 'You still have to authorize the new R$10 automatic PIX in your bank app. Without it, the change does not apply.', 'PIX code to authorize:'],
    ['es', 'Volver a Miembro al final del ciclo', 'Falta autorizar el nuevo PIX Automático de R$10 en la app del banco. Sin eso, el cambio no se aplica.', 'Código PIX para autorizar:'],
  ] as const
  // The server's answer when the cheaper plan needs a new PIX Automático authorization.
  const mandateAnswer = { ok: true, action: 'authorize-mandate', effectiveAt: null, brCode: '00020126PIXCODE', status: null } as const

  function patron(rail: SubscriptionRail, overrides: Partial<SubscriptionStatus> = {}): SubscriptionStatus {
    return status({ tier: 'patron', rail, patronUntil: '2026-11-04T00:00:00.000Z', ...overrides })
  }

  it.each(recurringWebRails)('offers a %s Patrono no move back to Membro on the website, neither in the actions nor before cancelling', async (rail, provider) => {
    manageMocks.status = patron(rail)
    const { container } = renderPage({ patron: true, provider })

    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
    expect(screen.getByRole('heading', { name: 'Antes de cancelar' })).toBeTruthy()
    expect(container.querySelector('.subscription-actions')?.childNodes).toHaveLength(0)
    expect(container.querySelector('.subscription-cancel-alts')).toBeNull()
    expect(container.textContent).not.toMatch(/Voltar para Membro|fora do app/)
  })

  it.each(mandateTexts)('still asks a PIX Automático Patrono on the website for the new authorization, with the PIX code (%s)', async (lang, button, request, codeLabel) => {
    planSwitch.open = true
    setLang(lang)
    manageMocks.status = patron('woovi-pix-recurring')
    manageMocks.scheduleDowngrade.mockResolvedValue(mandateAnswer)
    const { container } = renderPage({ patron: true, provider: 'woovi' })

    fireEvent.click(await screen.findByRole('button', { name: button }))
    expect(await screen.findByText(request)).toBeTruthy()
    expect(container.querySelector('.subscription-mandate span')?.textContent).toBe(codeLabel)
    expect(container.querySelector('.subscription-mandate code')?.textContent).toBe('00020126PIXCODE')
  })

  // The PIX code has a gate of its own: whatever fills the mandate, a page inside the apps never
  // shows it. Here the website gets the code, then the same page renders inside an app.
  it.each(['ios', 'android'] as const)('never shows a PIX code waiting for authorization inside the %s app', async (platform) => {
    planSwitch.open = true
    manageMocks.status = patron('woovi-pix-recurring')
    manageMocks.scheduleDowngrade.mockResolvedValue(mandateAnswer)
    const page = () => (
      <AuthCtx.Provider value={authValue({ patron: true, provider: 'woovi' })}>
        <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={() => {}} onCheckoutPlan={() => {}} />
      </AuthCtx.Provider>
    )
    const { container, rerender } = render(page())

    fireEvent.click(await screen.findByRole('button', { name: 'Voltar para Membro no fim do ciclo' }))
    await waitFor(() => expect(container.querySelector('.subscription-mandate code')?.textContent).toBe('00020126PIXCODE'))

    platformMocks.platform = platform
    rerender(page())
    expect(screen.getByText('Assinatura feita fora do app · renovação automática')).toBeTruthy()
    expect(container.querySelector('.subscription-mandate')).toBeNull()
    expect(container.textContent).not.toContain('00020126PIXCODE')
  })

  describe.each(['ios', 'android'] as const)('%s app', (platform) => {
    beforeEach(() => {
      platformMocks.platform = platform
      // Were the move back to Membro reachable, the server would ask for a new PIX authorization.
      manageMocks.scheduleDowngrade.mockResolvedValue(mandateAnswer)
    })

    it.each(recurringWebRails)('tells a %s Patrono only that the plan does not change in the app, with no downgrade, no PIX code and no PIX', async (rail, provider) => {
      manageMocks.status = patron(rail)
      const { container } = renderPage({ patron: true, provider })

      expect(await screen.findByText(outsideNotes[0][1])).toBeTruthy()
      expect(container.querySelector('.subscription-actions')?.textContent).toBe(outsideNotes[0][1])
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar assinatura' }))
      expect(screen.getByRole('heading', { name: 'Antes de cancelar' })).toBeTruthy()
      // No door to the website plan change, so no way to the authorization and its PIX code.
      expect(screen.queryByRole('button', { name: /Voltar para Membro/ })).toBeNull()
      expect(container.querySelector('.subscription-cancel-step')?.textContent).not.toMatch(/PIX|R\$/i)
      expect(container.querySelector('.subscription-actions')?.textContent).not.toMatch(/PIX|R\$/i)
      expect(manageMocks.scheduleDowngrade).not.toHaveBeenCalled()
      expect(container.querySelector('.subscription-mandate')).toBeNull()
      expect(container.textContent).not.toContain('00020126PIXCODE')

      // Cancelling the renewal still works, and says nothing about PIX either.
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar mesmo assim' }))
      await waitFor(() => expect(billingMocks.manageSubscription).toHaveBeenCalledWith(provider, confirmation))
      expect((await screen.findByRole('status')).textContent).toBe('Renovação cancelada. Seu acesso continua até a data já paga.')
      expect(container.querySelector('.subscription-mandate')).toBeNull()
    })

    it.each(outsideNotes)('words the note the way the lead approved it (%s)', async (lang, note) => {
      setLang(lang)
      manageMocks.status = patron('woovi-pix-recurring')
      const { container } = renderPage({ patron: true, provider: 'woovi' })

      await waitFor(() => expect(container.querySelector('.subscription-note')).not.toBeNull())
      expect(container.querySelector('.subscription-actions')?.textContent).toBe(note)
    })

    it('shows a move back to Membro scheduled on the website, with no undo', async () => {
      manageMocks.status = patron('woovi-pix-recurring', {
        pendingChange: { kind: 'downgrade-member', effectiveAt: '2026-11-04T00:00:00.000Z' },
      })
      const { container } = renderPage({ patron: true, provider: 'woovi' })

      expect(await screen.findByText(/Volta a Membro em/)).toBeTruthy()
      expect(container.querySelector('.subscription-pending')?.textContent).toMatch(/^Volta a Membro em \d{2} de novembro de 2026$/)
      expect(screen.queryByRole('button', { name: 'desfazer' })).toBeNull()
      expect(container.querySelector('.subscription-actions')?.textContent).toBe(outsideNotes[0][1])
      expect(manageMocks.cancelDowngrade).not.toHaveBeenCalled()
    })
  })
})

// Decision t_a7e1ec29 (triage t_90b7048f, card t_af2ebb7f, joined to t_ef74ae7d): inside the apps the
// page still named a website rail by its method ("PIX Automático · renovação mensal") and listed the
// website payments with method and price ("R$10 · PIX avulso"). It now names a website rail by where
// it was made and lists those payments by date only. A payment made in the store keeps its row.
describe('the store builds describe a website subscription without PIX or its price', () => {
  // Every website rail, with the provider the account reports and its name on the website, then
  // inside the apps in pt, en and es.
  const renewing = [
    'Assinatura feita fora do app · renovação automática',
    'Subscription made outside the app · renews automatically',
    'Suscripción hecha fuera de la app · renovación automática',
  ] as const
  const websiteRails = [
    ['stripe-card', 'stripe', 'Cartão · renovação automática', renewing],
    ['asaas-card', 'asaas', 'Cartão · renovação automática', renewing],
    ['woovi-pix-recurring', 'woovi', 'PIX Automático · renovação mensal', renewing],
    ['pix-once', 'woovi', 'PIX avulso · sem renovação', [
      'Pagamento feito fora do app · sem renovação',
      'Payment made outside the app · no renewal',
      'Pago hecho fuera de la app · sin renovación',
    ]],
  ] as const
  const paymentLabels = ['Pagamento feito fora do app', 'Payment made outside the app', 'Pago hecho fuera de la app'] as const
  // Website payments of every kind: card, one-time PIX, PIX Automático, Patrono and gift.
  const websitePayments = ['card', 'pix', 'pix-recurring', 'patron-pix-recurring', 'gift-pix'].map((plan, index) => ({
    plan,
    amountBrl: 10 + index,
    status: 'approved',
    createdAt: `2026-10-0${index + 1}T12:00:00.000Z`,
  }))

  function account(rail: SubscriptionRail, tier: 'member' | 'patron'): SubscriptionStatus {
    return status({
      tier,
      rail,
      patronUntil: tier === 'patron' ? '2026-11-04T00:00:00.000Z' : null,
      payments: websitePayments,
      ...(rail === 'pix-once' ? { subscriptionActive: false, renewsAt: null, currentPlanKey: null } : {}),
    })
  }

  /** The payment rows once the status loaded. */
  async function paymentRows(container: HTMLElement): Promise<Element[]> {
    await waitFor(() => expect(container.querySelectorAll('.subscription-list li')).toHaveLength(websitePayments.length))
    return [...container.querySelectorAll('.subscription-list li')]
  }

  it.each(websiteRails)('still names the %s rail by its method on the website, with the price of every payment', async (rail, provider, websiteLabel) => {
    manageMocks.status = account(rail, 'member')
    const { container } = renderPage({ provider, subscriptionActive: rail !== 'pix-once' })

    expect(await screen.findByText(websiteLabel)).toBeTruthy()
    const rows = await paymentRows(container)
    expect(rows.map((row) => row.querySelector('strong')?.textContent)).toEqual(['R$10', 'R$11', 'R$12', 'R$13', 'R$14'])
    expect(rows.map((row) => row.querySelector('span')?.textContent)).toEqual(['Cartão', 'PIX avulso', 'PIX automático', 'Patrono · PIX automático', 'Presente · Membro'])
  })

  describe.each(['ios', 'android'] as const)('%s app', (platform) => {
    beforeEach(() => {
      platformMocks.platform = platform
    })

    it.each(websiteRails)('names the %s rail and its payments by where they were made, in every language', async (rail, provider, _websiteLabel, appLabels) => {
      for (const [index, lang] of (['pt', 'en', 'es'] as const).entries()) {
        setLang(lang)
        manageMocks.status = account(rail, 'member')
        const view = renderPage({ provider, subscriptionActive: rail !== 'pix-once' })
        await waitFor(() => expect(view.container.querySelector('.subscription-rail')?.textContent).toBe(appLabels[index]))
        expect((await paymentRows(view.container)).map((row) => row.querySelector('span')?.textContent)).toEqual(Array(5).fill(paymentLabels[index]))
        view.unmount()
      }
    })

    it.each(websiteRails.flatMap(([rail, provider]) => (['member', 'patron'] as const).map((tier) => [rail, tier, provider] as const)))(
      'shows no PIX and no price anywhere to a %s %s',
      async (rail, tier, provider) => {
        manageMocks.status = account(rail, tier)
        const { container } = renderPage({ provider, patron: tier === 'patron', subscriptionActive: rail !== 'pix-once' })

        const rows = await paymentRows(container)
        expect(rows.map((row) => row.querySelector('strong'))).toEqual(Array(5).fill(null))
        expect(rows.map((row) => row.querySelector('small')?.textContent)).toEqual(['01', '02', '03', '04', '05'].map((day) => `${day} de outubro de 2026`))
        expect(container.textContent).not.toMatch(/PIX|R\$/i)
        if (rail !== 'pix-once') {
          // The step before cancelling says nothing about PIX or a price either.
          fireEvent.click(screen.getByRole('button', { name: 'Cancelar assinatura' }))
          expect(screen.getByRole('heading', { name: 'Antes de cancelar' })).toBeTruthy()
          expect(container.textContent).not.toMatch(/PIX|R\$/i)
        }
      },
    )

    it('keeps the row of a payment made in the App Store', async () => {
      manageMocks.status = status({
        rail: 'native',
        payments: [
          { plan: 'ios_member_monthly', amountBrl: 14.9, status: 'approved', createdAt: '2026-10-02T12:00:00.000Z' },
          { plan: 'pix', amountBrl: 12, status: 'approved', createdAt: '2026-09-01T12:00:00.000Z' },
        ],
      })
      const { container } = renderPage({ provider: 'apple' })

      await waitFor(() => expect(container.querySelectorAll('.subscription-list li')).toHaveLength(2))
      const [store, website] = [...container.querySelectorAll('.subscription-list li')]
      expect(store.querySelector('strong')?.textContent).toBe('R$14.9')
      expect(store.querySelector('span')?.textContent).toBe('App Store · Membro mensal')
      expect(store.textContent).not.toContain('fora do app')
      expect(website.querySelector('strong')).toBeNull()
      expect(website.querySelector('span')?.textContent).toBe('Pagamento feito fora do app')
      expect(container.querySelector('.subscription-rail')?.textContent).toBe('Assinatura pela loja do app')
    })
  })
})

// Triage t_90b7048f, card t_0607bcca (joined to t_ef74ae7d): with the one-off PIX (#67) and the move
// back to Membro (above) out of the apps, the step before cancelling still opened with "Talvez uma
// destas resolva" over an empty list, as it already did for a store subscription. With no alternative
// to show, it now says only that access runs until the paid date, and the empty list is gone.
describe('the step before cancelling only points at alternatives it shows', () => {
  // The lead of the step with alternatives, then without, in pt, en and es.
  const leads = [
    ['pt', 'Talvez uma destas resolva. E, cancelando ou não, seu acesso vai até a data já paga.', 'Cancelando ou não, seu acesso vai até a data já paga.'],
    ['en', 'One of these may be enough. Either way, your access runs until the date you already paid for.', 'Whether you cancel or not, your access runs until the date you already paid for.'],
    ['es', 'Quizá alguna de estas sirva. De cualquier modo, tu acceso llega hasta la fecha ya pagada.', 'Canceles o no, tu acceso llega hasta la fecha ya pagada.'],
  ] as const
  // The lead of a Patrono on the website: what cancelling does to Patrono, then the way to Membro.
  const patronLeads = [
    ['pt', 'Cancelando, você segue Patrono até a data já paga. Depois, pode assinar Membro.'],
    ['en', 'If you cancel, you stay Patron until the date you already paid for. After that, you can subscribe to Member.'],
    ['es', 'Si cancelas, sigues siendo Patrono hasta la fecha ya pagada. Después, puedes suscribirte a Miembro.'],
  ] as const
  const webPatronRails = [['asaas-card', 'asaas'], ['woovi-pix-recurring', 'woovi'], ['stripe-card', 'stripe']] as const
  // Every recurring rail of the website, per tier, with the provider the account reports and the
  // alternative the website offers before cancelling, if any.
  const webAccounts = [
    ['member', 'asaas-card', 'asaas', 'Trocar para PIX avulso, sem renovação'],
    ['member', 'woovi-pix-recurring', 'woovi', 'Trocar para PIX avulso, sem renovação'],
    ['member', 'stripe-card', 'stripe', 'Trocar para PIX avulso, sem renovação'],
    ['patron', 'asaas-card', 'asaas', null],
    ['patron', 'woovi-pix-recurring', 'woovi', null],
    ['patron', 'stripe-card', 'stripe', null],
  ] as const

  function account(tier: 'member' | 'patron', rail: SubscriptionRail, overrides: Partial<SubscriptionStatus> = {}): SubscriptionStatus {
    return status({ tier, rail, patronUntil: tier === 'patron' ? '2026-11-04T00:00:00.000Z' : null, ...overrides })
  }

  /** Opens the step before cancelling once the status loaded, then returns its lead and its list. */
  async function openCancelStep(container: HTMLElement) {
    await waitFor(() => expect(container.querySelector('.subscription-cancel-link')).not.toBeNull())
    fireEvent.click(container.querySelector('.subscription-cancel-link')!)
    return {
      lead: container.querySelector('.subscription-cancel-step > p')?.textContent,
      alts: container.querySelector('.subscription-cancel-alts'),
    }
  }

  it.each(webAccounts)('matches the lead before cancelling to the alternative of a %s on %s on the website', async (tier, rail, provider, alternative) => {
    manageMocks.status = account(tier, rail)
    const { container } = renderPage({ provider, patron: tier === 'patron' })

    const step = await openCancelStep(container)
    expect(step.lead).toBe(alternative ? leads[0][1] : patronLeads[0][1])
    expect(step.alts?.textContent ?? null).toBe(alternative)
  })

  it.each(leads)('says only that access runs until the paid date to a store subscription, also on the website (%s)', async (lang, _withAlternatives, lead) => {
    setLang(lang)
    manageMocks.status = status({ rail: 'native' })
    const { container } = renderPage({ provider: 'apple' })

    const step = await openCancelStep(container)
    expect(step.lead).toBe(lead)
    expect(step.alts).toBeNull()
  })

  it.each(webPatronRails.flatMap(([rail, provider]) => patronLeads.map(([lang, lead]) => [rail, lang, provider, lead] as const)))(
    'tells a Patrono on %s on the website that Patrono runs until the paid date and Membro comes after (%s)',
    async (rail, lang, provider, lead) => {
      setLang(lang)
      manageMocks.status = account('patron', rail)
      const { container } = renderPage({ provider, patron: true })

      const step = await openCancelStep(container)
      expect(step.lead).toBe(lead)
      expect(step.alts).toBeNull()
    },
  )

  it.each(webPatronRails.flatMap(([rail, provider]) => leads.map(([lang, , lead]) => [rail, lang, provider, lead] as const)))(
    'says only that access runs until the paid date to a Patrono on %s whose move back to Membro is already scheduled (%s)',
    async (rail, lang, provider, lead) => {
      setLang(lang)
      manageMocks.status = account('patron', rail, { pendingChange: { kind: 'downgrade-member', effectiveAt: '2026-11-04T00:00:00.000Z' } })
      const { container } = renderPage({ provider, patron: true })

      const step = await openCancelStep(container)
      expect(step.lead).toBe(lead)
      expect(step.alts).toBeNull()
    },
  )

  describe.each(['ios', 'android'] as const)('%s app', (platform) => {
    beforeEach(() => {
      platformMocks.platform = platform
    })

    it.each([...webAccounts.map(([tier, rail, provider]) => [tier, rail, provider] as const), ['member', 'native', platform === 'ios' ? 'apple' : 'google'] as const])(
      'says only that access runs until the paid date to a %s on %s, with no empty list, and still cancels',
      async (tier, rail, provider) => {
        manageMocks.status = account(tier, rail)
        const { container } = renderPage({ provider, patron: tier === 'patron' })

        const step = await openCancelStep(container)
        expect(step.lead).toBe(leads[0][2])
        expect(step.alts).toBeNull()
        expect(container.textContent).not.toContain('Talvez uma destas resolva')

        fireEvent.click(screen.getByRole('button', { name: 'Cancelar mesmo assim' }))
        if (rail === 'native') await waitFor(() => expect(nativeMocks.manageNativeSubscription).toHaveBeenCalledExactlyOnceWith(expect.any(Function)))
        else await waitFor(() => expect(billingMocks.manageSubscription).toHaveBeenCalledWith(provider, confirmation))
      },
    )

    it.each(leads)('words it in every language (%s)', async (lang, withAlternatives, lead) => {
      setLang(lang)
      manageMocks.status = account('member', 'woovi-pix-recurring')
      const { container } = renderPage({ provider: 'woovi' })

      const step = await openCancelStep(container)
      expect(step.lead).toBe(lead)
      expect(container.textContent).not.toContain(withAlternatives)
      expect(step.alts).toBeNull()
    })
  })
})

// Review of PR #66 (t_d14a3a4a): the website offered the Patrono upgrade, by PIX or card, to a member
// who pays in the App Store or Google Play. The store keeps charging next to a website plan, so the
// player paid twice. The checkouts now refuse it (0184), and the page offers none and says where the
// plan changes.
describe('the website sells no plan next to a store subscription that renews', () => {
  const storeNotes: [Lang, string][] = [
    ['pt', 'Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.'],
    ['en', 'Your subscription is managed by the App Store / Google Play. To change your plan, use the app.'],
    ['es', 'Tu suscripción la gestiona App Store / Google Play. Para cambiar de plan, usa la app.'],
  ]
  const storeNote = storeNotes[0][1]

  it.each(['apple', 'google'] as const)('shows no web Patrono upgrade to a member paying through %s, only where the plan changes', async (provider) => {
    manageMocks.status = status({ rail: 'native', currentPlanKey: null })
    const { container, onBenefits } = renderPage({ provider, storeSubscriptionRenews: true })

    expect(await screen.findByText(storeNote)).toBeTruthy()
    await settle()
    expect(container.querySelector('.subscription-actions')?.textContent).toBe(storeNote)
    expect(container.querySelector('.patron-offer')).toBeNull()
    expect(screen.queryByRole('button', { name: /Patrono/ })).toBeNull()
    expect(container.textContent).not.toMatch(/R\$36|R\$28|R\$30/)
    expect(onBenefits).not.toHaveBeenCalled()
  })

  it.each(storeNotes)('says it in every language (%s)', async (lang, note) => {
    setLang(lang)
    manageMocks.status = status({ rail: 'native' })
    renderPage({ provider: 'apple', storeSubscriptionRenews: true })

    expect(await screen.findByText(note)).toBeTruthy()
  })

  it('keeps a Patrono paying in the store on the store, with the same note and no web price', async () => {
    manageMocks.status = status({ tier: 'patron', rail: 'native', patronUntil: '2026-11-04T00:00:00.000Z' })
    const { container } = renderPage({ provider: 'apple', patron: true, storeSubscriptionRenews: true })

    expect(await screen.findByText(storeNote)).toBeTruthy()
    expect(container.textContent).not.toMatch(/R\$\d/)
  })

  it('promises no lower Patrono price to a lifetime member whose store subscription still renews', async () => {
    manageMocks.status = status({ rail: 'native', lifetimeMember: true })
    renderPage({ provider: 'apple', lifetimeMember: true, storeSubscriptionRenews: true })

    expect(await screen.findByText('Membro vitalício. Não há nada a renovar.')).toBeTruthy()
    expect(screen.getByText(storeNote)).toBeTruthy()
    expect(screen.queryByText(/Patrono sai mais barato/)).toBeNull()
  })

  it('leads to the website Patrono again once the store subscription no longer renews', async () => {
    manageMocks.status = status({ rail: 'native', subscriptionActive: false })
    const { onBenefits } = renderPage({ provider: 'google', subscriptionActive: false, storeSubscriptionRenews: false })

    fireEvent.click(await screen.findByRole('button', { name: 'Ver o Patrono →' }))
    expect(onBenefits).toHaveBeenCalledWith('patron_subscription_page')
    expect(screen.queryByText(storeNote)).toBeNull()
  })

  it('leaves the store builds as they were: the App Store Patrono, and no website note', async () => {
    platformMocks.platform = 'ios'
    manageMocks.status = status({ rail: 'native' })
    const { onBenefits } = renderPage({ provider: 'apple', storeSubscriptionRenews: true })

    fireEvent.click(await screen.findByRole('button', { name: 'Ver Patrono na App Store' }))
    expect(onBenefits).toHaveBeenCalledOnce()
    expect(screen.queryByText(storeNote)).toBeNull()
  })
})

// One-off PIX -> PIX Automático. A member whose time came from a one-off PIX has nothing that renews:
// the website offers PIX Automático of the same tier, starting when that time ends. The e-mail sent
// before the end links to `/assinatura?renew=auto`, which opens that checkout by itself.
describe('PIX Automático offered to a one-off PIX member', () => {
  const TODAY = '2026-11-18T15:00:00.000Z'
  const TITLE = 'Ative a renovação automática e não perca a borda'
  const CTA = 'Ativar renovação automática'
  const START = 'after-paid-period'

  /** A member 30 days into nothing: paid today by one-off PIX, so the clock ends on 21/12 (grace included). */
  function pixOnce(overrides: Partial<SubscriptionStatus> = {}): SubscriptionStatus {
    return status({
      rail: 'pix-once',
      subscriptionActive: false,
      renewsAt: null,
      currentPlanKey: null,
      paidUntil: '2026-12-21T15:00:00.000Z',
      ...overrides,
    })
  }
  const pixOnceAuth = { provider: 'woovi', subscriptionActive: false } as const

  function offerEvents(name: string) {
    return analyticsMocks.posthog.mock.calls.filter(([event]) => event === name).map(([, properties]) => properties)
  }

  /** The view of the offer is counted in an effect, which can run after the offer is already on the page. A test that reads it waits for it. */
  async function offerViewCounted() {
    await waitFor(() => expect(offerEvents('pix_auto_offer_viewed')).toHaveLength(1))
  }

  beforeEach(() => {
    // Only `Date` is faked: the page's reads and the waits of the tests run on real timers.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(TODAY))
    billingMocks.pixRecurring = true
    history.replaceState(null, '', '/assinatura')
  })

  afterEach(() => {
    vi.useRealTimers()
    history.replaceState(null, '', '/')
  })

  it('offers the member PIX Automático with the first charge when the paid period ends', async () => {
    manageMocks.status = pixOnce()
    const { container, onCheckoutPlan } = renderPage(pixOnceAuth)

    const activate = await screen.findByRole('button', { name: CTA })
    const offer = container.querySelector('.subscription-actions .pix-auto-offer') as HTMLElement
    expect(offer.querySelector('.pix-auto-offer-title')?.textContent).toBe(TITLE)
    expect(offer.querySelector('.pix-auto-offer-body')?.textContent)
      .toBe('Autorize o PIX Automático agora. Nada é cobrado hoje: a 1ª cobrança de R$ 10 é em 18/12, quando o período que você já pagou termina. Depois, R$ 10 por mês (o PIX avulso custa R$ 12). Cancele quando quiser.')
    // The card above still says what the account is today.
    expect(screen.getByText('PIX avulso · sem renovação')).toBeTruthy()
    expect(onCheckoutPlan).not.toHaveBeenCalled()
    await offerViewCounted()
    expect(offerEvents('pix_auto_offer_viewed')).toEqual([
      { plan: 'pix-recurring', from_plan: 'pix', surface: 'subscription', offer_variant: 'pix_auto_renewal', deferrable: true },
    ])

    fireEvent.click(activate)

    expect(onCheckoutPlan).toHaveBeenCalledTimes(1)
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'pix-recurring', start: START })
    expect(offerEvents('pix_auto_offer_clicked')).toEqual([
      { plan: 'pix-recurring', from_plan: 'pix', surface: 'subscription', offer_variant: 'pix_auto_renewal', deferrable: true },
    ])
    // No date, name or address of the account in any event.
    expect(JSON.stringify(analyticsMocks.posthog.mock.calls)).not.toMatch(/2026|18\/12|player@|Jogador/)
  })

  it('leaves a member who paid a year by PIX alone until the year is near its end', async () => {
    // `pix-once` too, with eleven months left: an invitation to a monthly charge that far away is noise.
    manageMocks.status = pixOnce({ paidUntil: '2027-10-20T15:00:00.000Z' })
    const far = renderPage(pixOnceAuth)
    await screen.findByText('PIX avulso · sem renovação')
    expect(far.container.querySelector('.pix-auto-offer')).toBeNull()
    expect(offerEvents('pix_auto_offer_viewed')).toEqual([])
    far.unmount()

    // Forty days from the end it is offered, with the year's last day as the first charge.
    manageMocks.status = pixOnce({ paidUntil: '2026-12-28T15:00:00.000Z' })
    renderPage(pixOnceAuth)
    expect(await screen.findByRole('button', { name: CTA })).toBeTruthy()
    expect(document.querySelector('.pix-auto-offer-body')?.textContent).toContain('a 1ª cobrança de R$ 10 é em 25/12')
  })

  it('says the charge is made today, and what it adds, when the paid period is about to end', async () => {
    // The D-3 e-mail: the period ends in 3 days, the clock in 6. Too close to start the mandate later.
    manageMocks.status = pixOnce({ paidUntil: '2026-11-24T15:00:00.000Z' })
    const { container, onCheckoutPlan } = renderPage(pixOnceAuth)

    await screen.findByRole('button', { name: CTA })
    const body = container.querySelector('.pix-auto-offer-body')?.textContent
    expect(body).toBe('Seu acesso termina em 24/11. Ative o PIX Automático: a cobrança de hoje, de R$ 10, soma 1 mês ao fim do período que você já tem.')
    expect(body).not.toMatch(/Nada é cobrado/)
    await offerViewCounted()
    expect(offerEvents('pix_auto_offer_viewed')).toEqual([expect.objectContaining({ deferrable: false })])

    // The request is the same: the server decides, and its checkout screen prints the terms.
    fireEvent.click(screen.getByRole('button', { name: CTA }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'pix-recurring', start: START })
  })

  it.each([
    ['pt', 'Ativar renovação automática', 'Ative o PIX Automático: a cobrança de hoje, de R$ 10, dá 1 mês a partir do pagamento.'],
    ['en', 'Turn on automatic renewal', "Turn on Automatic PIX: today's charge of R$ 10 gives you 1 month from the payment."],
    ['es', 'Activar renovación automática', 'Activa PIX Automático: el cobro de hoy, de R$ 10, da 1 mes a partir del pago.'],
  ] as const)('promises one month from the payment when no paid period is running (%s)', async (lang, cta, expected) => {
    // The clock on the page is already over (the browser's time is ahead of the server's, or the page
    // crossed the end while open). There is no period to add a month to: the server counts the month
    // from the payment, and the offer says so.
    setLang(lang as Lang)
    manageMocks.status = pixOnce({ paidUntil: '2026-11-18T14:59:00.000Z' })
    const { container, onCheckoutPlan } = renderPage(pixOnceAuth)

    await screen.findByRole('button', { name: cta })
    const body = container.querySelector('.pix-auto-offer-body')?.textContent
    expect(body).toBe(expected)
    expect(body).not.toMatch(/período|period|termina|ends on|Nada é cobrado|Nothing is charged|no se cobra nada/i)
    await offerViewCounted()
    expect(offerEvents('pix_auto_offer_viewed')).toEqual([expect.objectContaining({ deferrable: false })])

    // The request is the same: the server judges the clock by its own time and its checkout prints the terms.
    fireEvent.click(screen.getByRole('button', { name: cta }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'pix-recurring', start: START })
  })

  it('offers a Patrono the Patrono plan, by the Patrono clock and at the Patrono prices', async () => {
    manageMocks.status = pixOnce({ tier: 'patron', paidUntil: '2027-06-01T15:00:00.000Z', patronUntil: '2026-12-21T15:00:00.000Z' })
    const { container, onCheckoutPlan } = renderPage({ ...pixOnceAuth, patron: true })

    fireEvent.click(await screen.findByRole('button', { name: CTA }))
    expect(container.querySelector('.pix-auto-offer-title')?.textContent).toBe('Ative a renovação automática e não perca a moldura de Patrono')
    expect(container.querySelector('.pix-auto-offer-body')?.textContent)
      .toBe('Autorize o PIX Automático agora. Nada é cobrado hoje: a 1ª cobrança de R$ 30 é em 18/12, quando o período que você já pagou termina. Depois, R$ 30 por mês (o PIX avulso custa R$ 36). Cancele quando quiser.')
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'patron-pix-recurring', start: START })
    expect(offerEvents('pix_auto_offer_clicked')).toEqual([
      { plan: 'patron-pix-recurring', from_plan: 'patron-pix', surface: 'subscription', offer_variant: 'pix_auto_renewal', deferrable: true },
    ])
    // The line about the one-off Patrono stays: it is still true until the mandate is approved.
    expect(screen.getByText(/termina sozinho na data acima/)).toBeTruthy()
  })

  it.each([
    ['en', 'Turn on automatic renewal and keep your member frame', 'Turn on automatic renewal', 'Authorize Automatic PIX now. Nothing is charged today: the first charge of R$ 10 is on 12/18, when the period you already paid for ends. After that, R$ 10 a month (the one-time PIX costs R$ 12). Cancel anytime.'],
    ['es', 'Activa la renovación automática y no pierdas el marco de miembro', 'Activar renovación automática', 'Autoriza PIX Automático ahora. Hoy no se cobra nada: el primer cobro de R$ 10 es el 18/12, cuando termina el período que ya pagaste. Después, R$ 10 al mes (el PIX por única vez cuesta R$ 12). Cancela cuando quieras.'],
  ] as const)('says it in %s', async (lang, title, cta, body) => {
    setLang(lang as Lang)
    manageMocks.status = pixOnce()
    const { container } = renderPage(pixOnceAuth)

    await screen.findByRole('button', { name: cta })
    expect(container.querySelector('.pix-auto-offer-title')?.textContent).toBe(title)
    expect(container.querySelector('.pix-auto-offer-body')?.textContent).toBe(body)
  })

  it.each([
    ['the card renews by itself', () => { manageMocks.status = status({ rail: 'asaas-card' }) }, { provider: 'asaas' }],
    ['a Stripe card renews by itself', () => { manageMocks.status = status({ rail: 'stripe-card' }) }, { provider: 'stripe' }],
    ['PIX Automático is already on', () => { manageMocks.status = status({ rail: 'woovi-pix-recurring' }) }, { provider: 'woovi' }],
    ['the store renews it', () => { manageMocks.status = status({ rail: 'native' }) }, { provider: 'apple' }],
    ['the member is a lifetime one', () => { manageMocks.status = pixOnce({ lifetimeMember: true }) }, { ...pixOnceAuth, lifetimeMember: true }],
    ['the Patrono is a lifetime one', () => { manageMocks.status = pixOnce({ tier: 'patron', rail: 'lifetime', lifetimeMember: true, lifetimePatron: true }) }, { ...pixOnceAuth, patron: true, lifetimeMember: true, lifetimePatron: true }],
    ['the account is free', () => { manageMocks.status = pixOnce({ tier: 'free', rail: 'none', paidUntil: null }) }, { paid: false, provider: null, subscriptionActive: false }],
    ['PIX Automático is not sold', () => { manageMocks.status = pixOnce(); billingMocks.pixRecurring = false }, pixOnceAuth],
    ['a store subscription still renews beside the PIX', () => { manageMocks.status = pixOnce() }, { ...pixOnceAuth, storeSubscriptionRenews: true }],
    ['the page runs in the iOS app', () => { manageMocks.status = pixOnce(); platformMocks.platform = 'ios' }, pixOnceAuth],
    ['the page runs in the Android app', () => { manageMocks.status = pixOnce(); platformMocks.platform = 'android' }, pixOnceAuth],
  ] as const)('makes no offer when %s', async (_case, arrange, auth) => {
    arrange()
    history.replaceState(null, '', '/assinatura?renew=auto')
    const { container, onCheckoutPlan } = renderPage(auth as Partial<AuthValue>)

    await screen.findByRole('heading', { name: 'Minha assinatura' })
    // The page handles the e-mail link in an effect, once the status is known: that effect cleans the
    // address and is the one that would open the checkout, and it runs after the one that counts the
    // view. So the address is the sign that the page is done, and the checks below wait for it.
    await waitFor(() => expect(location.search).toBe(''))
    expect(container.querySelector('.subscription-card')).toBeTruthy()
    expect(container.querySelector('.pix-auto-offer')).toBeNull()
    expect(screen.queryByRole('button', { name: CTA })).toBeNull()
    expect(container.textContent).not.toMatch(/PIX Automático agora|renovação automática e não perca/)
    // The e-mail link opens nothing for an account the offer is not for, and leaves the address clean.
    expect(onCheckoutPlan).not.toHaveBeenCalled()
    expect(analyticsMocks.posthog.mock.calls.filter(([event]) => String(event).startsWith('pix_auto'))).toEqual([])
  })

  describe('the e-mail link /assinatura?renew=auto', () => {
    it('opens the checkout by itself once the status is known, then drops the parameter', async () => {
      history.replaceState({ kept: true }, '', '/assinatura?renew=auto&utm_source=email#topo')
      manageMocks.status = pixOnce()
      const view = renderPage(pixOnceAuth)

      // Nothing opens while the status is still loading.
      expect(view.onCheckoutPlan).not.toHaveBeenCalled()
      await waitFor(() => expect(view.onCheckoutPlan).toHaveBeenCalledTimes(1))
      expect(view.onCheckoutPlan).toHaveBeenCalledWith({ plan: 'pix-recurring', start: START })
      // Only its own parameter leaves the address; the campaign tags and the history entry stay.
      expect(`${location.pathname}${location.search}${location.hash}`).toBe('/assinatura?utm_source=email#topo')
      expect(history.state).toEqual({ kept: true })
      expect(offerEvents('pix_auto_offer_clicked')).toEqual([
        { plan: 'pix-recurring', from_plan: 'pix', surface: 'email_link', offer_variant: 'pix_auto_renewal', deferrable: true },
      ])
      expect(offerEvents('pix_auto_offer_viewed')).toHaveLength(1)

      // Once: neither a new render nor a new read of the status opens it again.
      view.rerender(
        <AuthCtx.Provider value={authValue({ ...pixOnceAuth, displayName: 'Outro nome' })}>
          <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={view.onBenefits} onCheckoutPlan={view.onCheckoutPlan} />
        </AuthCtx.Provider>,
      )
      await settle()
      expect(view.onCheckoutPlan).toHaveBeenCalledTimes(1)
      // Nor a new handler, which the page reads as it is when it opens the checkout.
      const laterCheckout = vi.fn()
      view.rerender(
        <AuthCtx.Provider value={authValue({ ...pixOnceAuth, displayName: 'Mais um nome' })}>
          <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={view.onBenefits} onCheckoutPlan={laterCheckout} />
        </AuthCtx.Provider>,
      )
      await settle()
      expect(view.onCheckoutPlan).toHaveBeenCalledTimes(1)
      expect(laterCheckout).not.toHaveBeenCalled()
      expect(offerEvents('pix_auto_offer_clicked')).toHaveLength(1)
      // The block stays for whoever closes the checkout.
      expect(screen.getByRole('button', { name: CTA })).toBeTruthy()
    })

    it('opens nothing without the parameter, or with another value', async () => {
      for (const search of ['', '?renew=manual', '?renew=', '?renewal=auto']) {
        history.replaceState(null, '', `/assinatura${search}`)
        manageMocks.status = pixOnce()
        const view = renderPage(pixOnceAuth)
        await screen.findByRole('button', { name: CTA })
        await settle()
        expect(view.onCheckoutPlan, search).not.toHaveBeenCalled()
        expect(location.search, search).toBe(search)
        view.unmount()
      }
    })

    it('keeps the parameter for a signed-out visitor and opens the checkout when the account arrives', async () => {
      history.replaceState(null, '', '/assinatura?renew=auto')
      manageMocks.status = pixOnce()
      const view = renderPage({ isRegistered: false, userId: null, paid: false, provider: null, subscriptionActive: false })

      expect(await screen.findByText('Entre na sua conta para ver sua assinatura.')).toBeTruthy()
      await settle()
      expect(view.onCheckoutPlan).not.toHaveBeenCalled()
      expect(location.search).toBe('?renew=auto')

      view.rerender(
        <AuthCtx.Provider value={authValue(pixOnceAuth)}>
          <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={view.onBenefits} onCheckoutPlan={view.onCheckoutPlan} />
        </AuthCtx.Provider>,
      )
      await waitFor(() => expect(view.onCheckoutPlan).toHaveBeenCalledTimes(1))
      expect(view.onCheckoutPlan).toHaveBeenCalledWith({ plan: 'pix-recurring', start: START })
      expect(location.search).toBe('')
    })
  })

  it('reads the status again once the account renews, so the offer leaves after the approval', async () => {
    manageMocks.status = pixOnce()
    const view = renderPage(pixOnceAuth)
    await screen.findByRole('button', { name: CTA })
    expect(manageMocks.fetchSubscriptionStatus).toHaveBeenCalledTimes(1)

    // The drawer over the page got `authorized` and refreshed the account: it renews on the first charge date.
    manageMocks.status = status({ rail: 'woovi-pix-recurring', currentPlanKey: 'pix-recurring', paidUntil: '2026-12-21T15:00:00.000Z', renewsAt: '2026-12-18T15:00:00.000Z' })
    view.rerender(
      <AuthCtx.Provider value={authValue({ provider: 'woovi', subscriptionActive: true, renewsAt: '2026-12-18T15:00:00.000Z' })}>
        <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={view.onBenefits} onCheckoutPlan={view.onCheckoutPlan} />
      </AuthCtx.Provider>,
    )

    expect(await screen.findByText('PIX Automático · renovação mensal')).toBeTruthy()
    expect(screen.queryByRole('button', { name: CTA })).toBeNull()
    expect(screen.getByText('Renova em 18 de dezembro de 2026')).toBeTruthy()
    expect(manageMocks.fetchSubscriptionStatus).toHaveBeenCalledTimes(2)
    // One view of the offer: the silent read did not show it again.
    expect(offerEvents('pix_auto_offer_viewed')).toHaveLength(1)
  })

  it('does not read the status again for an account change that is not about renewal', async () => {
    manageMocks.status = pixOnce()
    const view = renderPage(pixOnceAuth)
    await screen.findByRole('button', { name: CTA })

    view.rerender(
      <AuthCtx.Provider value={authValue({ ...pixOnceAuth, displayName: 'Outro nome' })}>
        <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={view.onBenefits} onCheckoutPlan={view.onCheckoutPlan} />
      </AuthCtx.Provider>,
    )
    await settle()
    expect(manageMocks.fetchSubscriptionStatus).toHaveBeenCalledTimes(1)
  })

  it('counts one view of the offer however often the page renders with a new account object or new handlers', async () => {
    manageMocks.status = pixOnce()
    const view = renderPage(pixOnceAuth)
    await screen.findByRole('button', { name: CTA })
    await offerViewCounted()

    for (const displayName of ['Outro nome', 'Mais um nome']) {
      view.rerender(
        <AuthCtx.Provider value={authValue({ ...pixOnceAuth, displayName })}>
          <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={vi.fn()} onCheckoutPlan={vi.fn()} />
        </AuthCtx.Provider>,
      )
      await settle()
    }
    expect(screen.getByRole('button', { name: CTA })).toBeTruthy()
    expect(offerEvents('pix_auto_offer_viewed')).toHaveLength(1)
  })

  it('counts a new view when the page reads the status of another account and shows the offer again', async () => {
    manageMocks.status = pixOnce()
    const view = renderPage(pixOnceAuth)
    await screen.findByRole('button', { name: CTA })
    await offerViewCounted()

    // Same offer, another account: the page reads its status again and shows the offer to it.
    manageMocks.status = pixOnce()
    view.rerender(
      <AuthCtx.Provider value={authValue({ ...pixOnceAuth, userId: 'user-2' })}>
        <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={view.onBenefits} onCheckoutPlan={view.onCheckoutPlan} />
      </AuthCtx.Provider>,
    )
    await waitFor(() => expect(manageMocks.fetchSubscriptionStatus).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(offerEvents('pix_auto_offer_viewed')).toHaveLength(2))
    await settle()
    expect(offerEvents('pix_auto_offer_viewed')).toHaveLength(2)
  })
})
