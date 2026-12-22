// @vitest-environment jsdom
//
// One-off PIX -> PIX Automático. The rules the three surfaces share (src/pixAutoRenewal.ts) and the
// account drawer that hosts the checkout. The paid screen and the checkout itself are covered in
// tests/woovi-pix-checkout.test.tsx, "Minha assinatura" in tests/subscription-screen.test.tsx.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'

type InlineProps = {
  plan: string
  attemptId: string
  start?: 'after-paid-period'
  firstChargeAt?: string | null
  onPaid: () => void | Promise<void>
  onBack: () => void
  onAutoRenew?: (request: { plan: 'pix-recurring' | 'patron-pix-recurring'; start: 'after-paid-period'; firstChargeAt: string | null }) => void
  onAuthorized?: () => void | Promise<void>
}

const mocks = vi.hoisted(() => ({
  startCheckout: vi.fn(),
  trackEvent: vi.fn(),
  trackPosthogEvent: vi.fn(),
  trackMembershipPurchasedOnce: vi.fn(),
  rememberPendingMembershipPurchase: vi.fn(),
  clearPendingMembershipPurchase: vi.fn(),
  inlineProps: null as InlineProps | null,
  mounts: [] as string[],
  // The last block of this file runs the real checkout screen inside the drawer, over a fake Woovi.
  realCheckout: false,
  createWooviCheckout: vi.fn(),
  getWooviCheckoutStatus: vi.fn(),
}))

vi.mock('../src/wooviBilling', () => ({
  createWooviCheckout: mocks.createWooviCheckout,
  getWooviCheckoutStatus: mocks.getWooviCheckoutStatus,
}))
vi.mock('qrcode', () => ({ toDataURL: vi.fn(async () => 'data:image/png;base64,cXI=') }))

vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: false,
  startCheckout: mocks.startCheckout,
  manageSubscription: vi.fn(async () => ({ ok: true })),
  reactivateSubscription: vi.fn(async () => ({ ok: true })),
  billingConfigured: () => true,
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
  patronPriceLabel: () => 'R$30/mês',
  checkoutIntentLabel: (intent: { method: string; cycle: string }) => `${intent.method}:${intent.cycle}`,
  annualBillingAvailable: () => true,
  checkoutPlanFor: (_cycle: string, method: string) => method,
  syncPendingAsaasCheckout: vi.fn(async () => ({ ok: true, paid: false })),
  hasPendingAsaasCheckoutRecovery: () => false,
  clearPendingAsaasCheckoutRecovery: vi.fn(),
}))

// The checkout screen has its own tests. Here it only shows what the drawer handed it.
vi.mock('../src/components/WooviPixCheckout', async (importOriginal) => {
  const { useEffect } = await import('react')
  const real = await importOriginal<typeof import('../src/components/WooviPixCheckout')>()
  const Stand = (props: InlineProps) => {
    mocks.inlineProps = props
    // A mount per checkout: the drawer gives each attempt a screen of its own.
    useEffect(() => { mocks.mounts.push(props.attemptId) }, []) // eslint-disable-line react-hooks/exhaustive-deps
    return <section aria-label="woovi-inline">{props.plan}:{props.attemptId}</section>
  }
  return {
    WooviPixCheckout: (props: React.ComponentProps<typeof real.WooviPixCheckout>) =>
      mocks.realCheckout ? <real.WooviPixCheckout {...props} /> : <Stand {...props} />,
  }
})

vi.mock('../src/analytics', () => ({
  trackEvent: mocks.trackEvent,
  trackPosthogEvent: mocks.trackPosthogEvent,
  trackMembershipPurchasedOnce: mocks.trackMembershipPurchasedOnce,
  rememberPendingMembershipPurchase: mocks.rememberPendingMembershipPurchase,
  clearPendingMembershipPurchase: mocks.clearPendingMembershipPurchase,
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
import { setLang } from '../src/i18n'
import { MEMBERSHIP_PLAN_CATALOG, membershipPlan } from '../src/membershipTiers'
import {
  PIX_AUTO_GRACE_DAYS,
  PIX_AUTO_MIN_LEAD_DAYS,
  pixAutoAppendTerms,
  pixAutoAuthorizedCopy,
  pixAutoClockEnd,
  pixAutoDateLabel,
  pixAutoDeferredTerms,
  pixAutoFallbackNote,
  pixAutoFirstChargeAt,
  pixAutoOfferDue,
  PIX_AUTO_OFFER_WINDOW_DAYS,
  pixAutoFirstChargeForPlan,
  pixAutoOfferCopy,
  pixAutoPendingTerms,
  pixAutoPlanForTier,
  pixAutoPrices,
  pixAutoRecurringPlan,
  pixAutoTerms,
} from '../src/pixAutoRenewal'

const DAY = 86_400_000
const NOW = Date.parse('2026-11-18T15:00:00.000Z')
const at = (ms: number) => new Date(ms).toISOString()

beforeEach(() => {
  setLang('pt')
})

describe('which PIX Automático plan a one-off PIX leads to', () => {
  it('matches the plain 30-day plans to the recurring plan of the same tier', () => {
    expect(pixAutoRecurringPlan('pix')).toBe('pix-recurring')
    expect(pixAutoRecurringPlan('patron-pix')).toBe('patron-pix-recurring')
    expect(pixAutoPlanForTier('member')).toBe('pix-recurring')
    expect(pixAutoPlanForTier('patron')).toBe('patron-pix-recurring')
  })

  it('has no match for any other plan of the catalog', () => {
    // Gift, lifetime, a year, Black Friday, an upgrade, the lifetime-member prices, the card plans
    // and the recurring plans themselves: none is offered a later start.
    const others = MEMBERSHIP_PLAN_CATALOG.map((plan) => plan.key).filter((key) => key !== 'pix' && key !== 'patron-pix')
    expect(others.length).toBe(MEMBERSHIP_PLAN_CATALOG.length - 2)
    for (const key of others) expect(pixAutoRecurringPlan(key), key).toBeNull()
    for (const key of ['', 'pix ', 'PIX', 'toString', 'constructor', '__proto__', null, undefined]) {
      expect(pixAutoRecurringPlan(key), String(key)).toBeNull()
    }
  })

  it('pairs each offered plan with a one-off plan of the same tier that costs more per month', () => {
    for (const oneOff of ['pix', 'patron-pix']) {
      const recurring = membershipPlan(pixAutoRecurringPlan(oneOff))!
      expect(recurring.tier).toBe(membershipPlan(oneOff)!.tier)
      expect(recurring.cycle).toBe('monthly')
      expect(recurring.amountBrl).toBeLessThan(membershipPlan(oneOff)!.amountBrl)
    }
  })
})

describe('the mirror of the date rule', () => {
  it('keeps the constants of the server', () => {
    expect(PIX_AUTO_GRACE_DAYS).toBe(3)
    expect(PIX_AUTO_MIN_LEAD_DAYS).toBe(4)
  })

  it('puts the first charge at the end of the paid period: the clock minus the 3 grace days', () => {
    // A 30-day PIX paid now: the clock runs 33 days, the period 30.
    expect(pixAutoFirstChargeAt(at(NOW + 33 * DAY), NOW)).toBe(at(NOW + 30 * DAY))
    expect(pixAutoFirstChargeAt('2027-11-21T15:00:00.000Z', NOW)).toBe('2027-11-18T15:00:00.000Z')
  })

  it('defers only when the first charge is 4 days or more ahead', () => {
    const boundary = NOW + (PIX_AUTO_GRACE_DAYS + PIX_AUTO_MIN_LEAD_DAYS) * DAY
    // Exactly 4 days ahead still defers; one millisecond less does not.
    expect(pixAutoFirstChargeAt(at(boundary), NOW)).toBe(at(NOW + 4 * DAY))
    expect(pixAutoFirstChargeAt(at(boundary - 1), NOW)).toBeNull()
    expect(pixAutoFirstChargeAt(at(boundary + 1), NOW)).toBe(at(NOW + 4 * DAY + 1))
    // The D-3 e-mail: the period ends in 3 days (clock in 6).
    expect(pixAutoFirstChargeAt(at(NOW + 6 * DAY), NOW)).toBeNull()
    // Inside the grace days, and after the clock.
    expect(pixAutoFirstChargeAt(at(NOW + 2 * DAY), NOW)).toBeNull()
    expect(pixAutoFirstChargeAt(at(NOW - DAY), NOW)).toBeNull()
  })

  it('never defers without a clock it can read', () => {
    for (const clock of [null, undefined, '', 'amanhã', 'null']) expect(pixAutoFirstChargeAt(clock, NOW), String(clock)).toBeNull()
  })

  it('reads the clock of the tier: patron_until for Patrono, paid_until for Membro', () => {
    const clocks = { paidUntil: at(NOW + 90 * DAY), patronUntil: at(NOW + 33 * DAY) }
    expect(pixAutoClockEnd('member', clocks)).toBe(clocks.paidUntil)
    expect(pixAutoClockEnd('patron', clocks)).toBe(clocks.patronUntil)
    expect(pixAutoClockEnd('patron', { paidUntil: clocks.paidUntil })).toBeNull()
    expect(pixAutoClockEnd(undefined, clocks)).toBe(clocks.paidUntil)
    expect(pixAutoFirstChargeForPlan('pix-recurring', clocks, NOW)).toBe(at(NOW + 87 * DAY))
    expect(pixAutoFirstChargeForPlan('patron-pix-recurring', clocks, NOW)).toBe(at(NOW + 30 * DAY))
    expect(pixAutoFirstChargeForPlan('patron-pix-recurring', { paidUntil: clocks.paidUntil, patronUntil: null }, NOW)).toBeNull()
  })

  it('makes the offer on Minha assinatura only while the paid period is near its end', () => {
    // A one-off PIX paid today (33 days of clock) is inside the 45 days; a year paid by PIX is not,
    // until its last weeks. A clock nobody can read makes no offer.
    expect(PIX_AUTO_OFFER_WINDOW_DAYS).toBe(45)
    expect(pixAutoOfferDue(at(NOW + 33 * DAY), NOW)).toBe(true)
    expect(pixAutoOfferDue(at(NOW + 45 * DAY), NOW)).toBe(true)
    expect(pixAutoOfferDue(at(NOW + 45 * DAY + 1), NOW)).toBe(false)
    expect(pixAutoOfferDue(at(NOW + 368 * DAY), NOW)).toBe(false)
    expect(pixAutoOfferDue(at(NOW + 2 * DAY), NOW)).toBe(true)
    expect(pixAutoOfferDue(null, NOW)).toBe(false)
    expect(pixAutoOfferDue('x', NOW)).toBe(false)
  })

  it('tells a later start from a charge today and from a clock it does not know', () => {
    expect(pixAutoTerms(at(NOW + 33 * DAY), NOW)).toEqual({ kind: 'deferred', firstChargeAt: at(NOW + 30 * DAY) })
    expect(pixAutoTerms(at(NOW + 7 * DAY), NOW)).toEqual({ kind: 'deferred', firstChargeAt: at(NOW + 4 * DAY) })
    expect(pixAutoTerms(at(NOW + 7 * DAY - 1), NOW)).toEqual({ kind: 'now', endsAt: at(NOW + 7 * DAY - 1) })
    // A clock that is over leaves no end to name.
    expect(pixAutoTerms(at(NOW - DAY), NOW)).toEqual({ kind: 'now', endsAt: null })
    expect(pixAutoTerms(null, NOW)).toEqual({ kind: 'unknown' })
    expect(pixAutoTerms('x', NOW)).toEqual({ kind: 'unknown' })
  })
})

describe('the words of the offer and of its checkout', () => {
  it('writes the day and the month in the page language, with the year only far ahead', () => {
    const date = '2026-12-18T15:00:00.000Z'
    expect(pixAutoDateLabel(date, NOW)).toBe('18/12')
    setLang('en')
    expect(pixAutoDateLabel(date, NOW)).toBe('12/18')
    setLang('es')
    expect(pixAutoDateLabel(date, NOW)).toBe('18/12')
    setLang('pt')
    // A member who paid a year: "18/11" alone would read as this month.
    expect(pixAutoDateLabel('2027-11-18T15:00:00.000Z', NOW)).toBe('18/11/2027')
    expect(pixAutoDateLabel(at(NOW + 180 * DAY), NOW)).toMatch(/^\d{2}\/\d{2}\/2027$/)
    expect(pixAutoDateLabel(at(NOW + 179 * DAY), NOW)).toMatch(/^\d{2}\/\d{2}$/)
    expect(pixAutoDateLabel('2027-11-18T15:00:00.000Z')).toBe('18/11')
    for (const broken of [null, undefined, '', 'x']) expect(pixAutoDateLabel(broken, NOW)).toBeNull()
  })

  it('takes every price from the catalog', () => {
    const member = pixAutoPrices('pix-recurring')
    const patron = pixAutoPrices('patron-pix-recurring')
    expect(member).toEqual({ monthly: `R$ ${membershipPlan('pix-recurring')!.amountBrl}`, oneOff: `R$ ${membershipPlan('pix')!.amountBrl}` })
    expect(patron).toEqual({ monthly: `R$ ${membershipPlan('patron-pix-recurring')!.amountBrl}`, oneOff: `R$ ${membershipPlan('patron-pix')!.amountBrl}` })
    const copy = pixAutoOfferCopy({ plan: 'patron-pix-recurring', terms: { kind: 'deferred', firstChargeAt: '2026-12-18T15:00:00.000Z' }, period: 'thirty-days', now: NOW })
    expect(copy.body).toContain(`a 1ª cobrança de ${patron.monthly} é em 18/12`)
    expect(copy.body).toContain(`Depois, ${patron.monthly} por mês (o PIX avulso custa ${patron.oneOff})`)
    expect(copy.body).not.toContain(member.oneOff)
  })

  it('names the time already paid by the surface: 30 days after the PIX, the paid period on the page', () => {
    const terms = { kind: 'deferred', firstChargeAt: '2026-12-18T15:00:00.000Z' } as const
    expect(pixAutoOfferCopy({ plan: 'pix-recurring', terms, period: 'thirty-days', now: NOW }).body)
      .toBe('Autorize o PIX Automático agora. Nada é cobrado hoje: a 1ª cobrança de R$ 10 é em 18/12, quando seus 30 dias terminam. Depois, R$ 10 por mês (o PIX avulso custa R$ 12). Cancele quando quiser.')
    expect(pixAutoOfferCopy({ plan: 'pix-recurring', terms, period: 'paid-period', now: NOW }).body)
      .toBe('Autorize o PIX Automático agora. Nada é cobrado hoje: a 1ª cobrança de R$ 10 é em 18/12, quando o período que você já pagou termina. Depois, R$ 10 por mês (o PIX avulso custa R$ 12). Cancele quando quiser.')
  })

  it('never says "nothing today" for a charge the server makes on approval', () => {
    const soon = pixAutoOfferCopy({ plan: 'pix-recurring', terms: { kind: 'now', endsAt: '2026-11-23T15:00:00.000Z' }, period: 'paid-period', now: NOW })
    expect(soon.body).toBe('Seu acesso termina em 23/11. Ative o PIX Automático: a cobrança de hoje, de R$ 10, soma 1 mês ao fim do período que você já tem.')
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      const body = pixAutoOfferCopy({ plan: 'pix-recurring', terms: { kind: 'now', endsAt: '2026-11-23T15:00:00.000Z' }, period: 'paid-period', now: NOW }).body
      expect(body, lang).not.toMatch(/Nada é cobrado|Nothing is charged|no se cobra nada/i)
    }
  })

  it('promises one month from the payment, and no period to add to, once the paid period is over', () => {
    // `endsAt: null`: no period is running. The server then gives one month counted from the payment,
    // so the offer names no period the member "already has" and no end of the access.
    const over = { kind: 'now', endsAt: null } as const
    const bodies = {
      pt: 'Ative o PIX Automático: a cobrança de hoje, de R$ 10, dá 1 mês a partir do pagamento.',
      en: "Turn on Automatic PIX: today's charge of R$ 10 gives you 1 month from the payment.",
      es: 'Activa PIX Automático: el cobro de hoy, de R$ 10, da 1 mes a partir del pago.',
    }
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      for (const period of ['paid-period', 'thirty-days'] as const) {
        const body = pixAutoOfferCopy({ plan: 'pix-recurring', terms: over, period, now: NOW }).body
        expect(body, `${lang} ${period}`).toBe(bodies[lang])
        expect(body, `${lang} ${period}`).not.toMatch(/período|period|termina|ends on|Nada é cobrado|Nothing is charged|no se cobra nada/i)
      }
    }
    setLang('pt')
    // The Patrono offer reads the same at the Patrono price.
    expect(pixAutoOfferCopy({ plan: 'patron-pix-recurring', terms: over, period: 'paid-period', now: NOW }).body)
      .toBe('Ative o PIX Automático: a cobrança de hoje, de R$ 30, dá 1 mês a partir do pagamento.')
    // A period that still runs, even for a minute, keeps the line about its end.
    expect(pixAutoOfferCopy({ plan: 'pix-recurring', terms: { kind: 'now', endsAt: '2026-11-23T15:00:00.000Z' }, period: 'paid-period', now: NOW }).body)
      .toBe('Seu acesso termina em 23/11. Ative o PIX Automático: a cobrança de hoje, de R$ 10, soma 1 mês ao fim do período que você já tem.')
  })

  it('has the three languages for every line of the checkout', () => {
    const lines = () => [
      pixAutoPendingTerms('R$ 10'),
      pixAutoDeferredTerms('R$ 10', '18/12'),
      pixAutoDeferredTerms('R$ 10', null),
      pixAutoAppendTerms('R$ 10'),
      pixAutoFallbackNote('R$ 10', true),
      pixAutoFallbackNote('R$ 10', false),
      pixAutoAuthorizedCopy('R$ 10', '18/12').title,
      pixAutoAuthorizedCopy('R$ 10', '18/12').body,
      pixAutoAuthorizedCopy('R$ 10', null).body,
    ]
    const pt = lines()
    setLang('en')
    const en = lines()
    setLang('es')
    const es = lines()
    for (const [index, line] of pt.entries()) {
      expect(new Set([line, en[index], es[index]]).size, line).toBe(3)
      for (const text of [line, en[index], es[index]]) expect(text).toMatch(/R\$ 10|ativada|is on|activada/)
    }
    expect(pt[0]).toBe('A 1ª cobrança de R$ 10 fica para o fim do período que você já pagou. Se ele termina em menos de 4 dias, a cobrança é feita agora e soma 1 mês ao fim dele.')
    expect(pt[5]).toBe('Não foi possível agendar a 1ª cobrança para depois. Este código cobra R$ 10 hoje.')
  })
})

// ─── The account drawer hosts the checkout ───

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    membershipReady: true,
    session: null,
    userId: 'user-a',
    email: 'a@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    provider: 'woovi',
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
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

function renderDrawer(auth: Partial<AuthValue>, props: Partial<React.ComponentProps<typeof AccountModal>>) {
  return render(
    <AuthCtx.Provider value={authValue(auth)}>
      <AccountModal open onClose={() => {}} {...props} />
    </AuthCtx.Provider>,
  )
}

describe('the account drawer hosts the PIX Automático that starts later', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  /** Before the next drawer of a test: what the last one handed the checkout no longer counts. */
  const forgetInline = () => { mocks.inlineProps = null }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.inlineProps = null
    mocks.mounts = []
    mocks.startCheckout.mockImplementation(async (plan: string) => ({
      ok: true,
      inline: { provider: 'woovi', plan, attemptId: `attempt-${plan}` },
    }))
  })

  it('opens the checkout "Minha assinatura" asked for, with the later start and the date of the account', async () => {
    const paidUntil = at(Date.now() + 33 * DAY)
    renderDrawer({ paidUntil }, { initialCheckoutPlan: { plan: 'pix-recurring', start: 'after-paid-period' } })

    await waitFor(() => expect(mocks.inlineProps?.attemptId).toBe('attempt-pix-recurring'))
    expect(mocks.startCheckout).toHaveBeenCalledWith('pix-recurring', { start: 'after-paid-period', payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(mocks.inlineProps).toMatchObject({ plan: 'pix-recurring', start: 'after-paid-period' })
    // The host's mirror of the rule: the clock minus the grace days.
    expect(mocks.inlineProps?.firstChargeAt).toBe(at(Date.parse(paidUntil) - 3 * DAY))
    // Nothing is paid on this screen today: the drawer does not call it a payment.
    expect(screen.getByRole('dialog', { name: 'PIX Automático' })).toBeTruthy()
  })

  it('reads the Patrono clock for the Patrono plan, and promises no date when the period is about to end', async () => {
    const view = renderDrawer(
      { patron: true, paidUntil: at(Date.now() + 200 * DAY), patronUntil: at(Date.now() + 33 * DAY) },
      { initialCheckoutPlan: { plan: 'patron-pix-recurring', start: 'after-paid-period' } },
    )
    await waitFor(() => expect(mocks.inlineProps?.plan).toBe('patron-pix-recurring'))
    const expected = Date.now() + 30 * DAY
    expect(Math.abs(Date.parse(mocks.inlineProps!.firstChargeAt!) - expected)).toBeLessThan(60_000)
    view.unmount()

    forgetInline()
    renderDrawer({ paidUntil: at(Date.now() + 5 * DAY) }, { initialCheckoutPlan: { plan: 'pix-recurring', start: 'after-paid-period' } })
    await waitFor(() => expect(mocks.inlineProps?.plan).toBe('pix-recurring'))
    expect(mocks.inlineProps?.start).toBe('after-paid-period')
    expect(mocks.inlineProps?.firstChargeAt).toBeNull()
  })

  it('keeps every other checkout without a start, under the old title', async () => {
    renderDrawer({ paid: false, provider: null }, { initialCheckoutIntent: { method: 'pix-recurring', cycle: 'monthly' } })

    await waitFor(() => expect(mocks.inlineProps?.attemptId).toBe('attempt-pix-recurring'))
    expect(mocks.inlineProps?.start).toBeUndefined()
    expect(mocks.inlineProps?.firstChargeAt).toBeUndefined()
    expect(screen.getByRole('dialog', { name: 'Pagamento PIX' })).toBeTruthy()

    forgetInline()
    renderDrawer({ paid: false, provider: null }, { initialCheckoutPlan: { plan: 'patron-pix-recurring' } })
    await waitFor(() => expect(mocks.inlineProps?.plan).toBe('patron-pix-recurring'))
    expect(mocks.startCheckout).toHaveBeenLastCalledWith('patron-pix-recurring', { payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(mocks.inlineProps?.start).toBeUndefined()
  })

  it('swaps the paid PIX for the PIX Automático checkout under a new attempt when the offer is accepted', async () => {
    renderDrawer({ paid: false, provider: null }, { initialCheckoutIntent: { method: 'pix', cycle: 'monthly' } })
    await waitFor(() => expect(mocks.inlineProps?.attemptId).toBe('attempt-pix'))
    expect(typeof mocks.inlineProps?.onAutoRenew).toBe('function')

    const firstChargeAt = '2026-12-18T15:00:00.000Z'
    act(() => mocks.inlineProps!.onAutoRenew!({ plan: 'pix-recurring', start: 'after-paid-period', firstChargeAt }))

    expect(mocks.inlineProps).toMatchObject({ plan: 'pix-recurring', start: 'after-paid-period', firstChargeAt })
    const fresh = mocks.inlineProps!.attemptId
    expect(fresh).toMatch(UUID)
    expect(fresh).not.toBe('attempt-pix')
    // A screen of its own, so nothing of the paid PIX (price, terms, offer) carries over.
    expect(mocks.mounts).toEqual(['attempt-pix', fresh])
    expect(screen.getByLabelText('woovi-inline').textContent).toBe(`pix-recurring:${fresh}`)
    expect(screen.getByRole('dialog', { name: 'PIX Automático' })).toBeTruthy()
    // The drawer opens it by itself: no second trip through the plan picker's checkout start.
    expect(mocks.startCheckout).toHaveBeenCalledTimes(1)
    // The PIX that was just paid may still be on its way to the analytics: nothing overwrites it.
    expect(mocks.rememberPendingMembershipPurchase).not.toHaveBeenCalled()
  })

  it('counts the payment of each checkout as its own purchase', async () => {
    const order: string[] = []
    mocks.rememberPendingMembershipPurchase.mockImplementation((purchase: { method: string }) => { order.push(`remember:${purchase.method}`) })
    mocks.trackMembershipPurchasedOnce.mockImplementation(() => { order.push('purchased') })
    // The account read after the one-off PIX is slow: the member accepts the offer before it answers.
    let answerProfile!: (paid: boolean) => void
    const refreshProfile = vi.fn(() => new Promise<boolean>((resolve) => { answerProfile = resolve }))
    renderDrawer({ paid: false, provider: null, refreshProfile }, { initialCheckoutIntent: { method: 'pix', cycle: 'monthly' } })
    await waitFor(() => expect(mocks.inlineProps?.attemptId).toBe('attempt-pix'))

    const pixPaid = mocks.inlineProps!.onPaid()
    act(() => mocks.inlineProps!.onAutoRenew!({ plan: 'pix-recurring', start: 'after-paid-period', firstChargeAt: null }))
    await act(async () => { answerProfile(true); await pixPaid })
    // The one-off PIX is the purchase `startCheckout` remembered: nothing was written over it.
    expect(order).toEqual(['purchased'])

    // The server charged the offered PIX Automático on approval (no later start): a payment like any
    // other, remembered when it is confirmed because `startCheckout` never saw it.
    const refreshAgain = mocks.inlineProps!.onPaid()
    await act(async () => { answerProfile(true); await refreshAgain })
    expect(order).toEqual(['purchased', 'remember:pix-recurring', 'purchased'])
    expect(mocks.rememberPendingMembershipPurchase).toHaveBeenCalledWith({ provider: 'woovi', cycle: 'monthly', method: 'pix-recurring', product: 'membership' })
  })

  it('leaves the purchase of a checkout opened by the plan picker as `startCheckout` remembered it', async () => {
    renderDrawer({ paidUntil: at(Date.now() + 5 * DAY) }, { initialCheckoutPlan: { plan: 'pix-recurring', start: 'after-paid-period' } })
    await waitFor(() => expect(mocks.inlineProps?.attemptId).toBe('attempt-pix-recurring'))

    await act(async () => { await mocks.inlineProps!.onPaid() })

    expect(mocks.trackMembershipPurchasedOnce).toHaveBeenCalledTimes(1)
    expect(mocks.rememberPendingMembershipPurchase).not.toHaveBeenCalled()
  })

  it('reads the account again after the approval and counts no purchase', async () => {
    const refreshProfile = vi.fn(async () => true)
    const view = renderDrawer({ paidUntil: at(Date.now() + 33 * DAY), refreshProfile }, { initialCheckoutPlan: { plan: 'pix-recurring', start: 'after-paid-period' } })
    await waitFor(() => expect(mocks.inlineProps?.attemptId).toBe('attempt-pix-recurring'))
    const authorized = mocks.inlineProps!.onAuthorized!

    await act(async () => { await authorized() })

    expect(refreshProfile).toHaveBeenCalledTimes(1)
    expect(mocks.trackMembershipPurchasedOnce).not.toHaveBeenCalled()
    // The purchase that the checkout start remembered is dropped: it must not be counted later.
    expect(mocks.clearPendingMembershipPurchase).toHaveBeenCalledTimes(1)

    // Another account in the drawer, or a closed drawer: the old screen's approval reads nothing.
    const refreshOther = vi.fn(async () => true)
    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-b', refreshProfile: refreshOther })}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )
    await act(async () => { await authorized() })
    expect(refreshOther).not.toHaveBeenCalled()
    expect(refreshProfile).toHaveBeenCalledTimes(1)
    expect(mocks.clearPendingMembershipPurchase).toHaveBeenCalledTimes(1)
  })
})

// The whole way on the website: the one-off PIX is paid, the offer is accepted, the mandate is
// approved in the bank. The real checkout screen runs inside the real drawer; only Woovi is faked.
describe('from the paid one-off PIX to the approved PIX Automático, in the drawer', () => {
  const TODAY = '2026-11-18T15:00:00.000Z'
  const FIRST_CHARGE = '2026-12-18T15:00:00.000Z'

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.realCheckout = true
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(TODAY))
    mocks.startCheckout.mockImplementation(async (plan: string) => ({ ok: true, inline: { provider: 'woovi', plan, attemptId: `attempt-${plan}` } }))
    mocks.createWooviCheckout.mockImplementation(async (request: { plan: string; attemptId: string; start?: string }) => ({
      ok: true,
      provider: 'woovi',
      plan: request.plan,
      attemptId: request.attemptId,
      status: 'pending',
      brCode: '00020101021226850014br.gov.bcb.pix',
      qrCodeImage: 'data:image/png;base64,cXI=',
      ...(request.start ? { start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } } : {}),
    }))
  })

  afterEach(() => {
    mocks.realCheckout = false
    vi.useRealTimers()
  })

  it('pays nothing twice: the offer opens a mandate that starts on the day the 30 days end', async () => {
    // The one-off PIX is confirmed at the first look; the mandate at the first look after it opens.
    mocks.getWooviCheckoutStatus.mockImplementation(async (attempt: string) => attempt === 'attempt-pix'
      ? { ok: true, status: 'paid', paid: true, paidUntil: '2026-12-21T15:00:00.000Z' }
      : { ok: true, status: 'authorized', paid: false, firstChargeAt: FIRST_CHARGE })
    const refreshProfile = vi.fn(async () => true)
    renderDrawer({ paid: false, provider: null, refreshProfile }, { initialCheckoutIntent: { method: 'pix', cycle: 'monthly' } })

    // 1. The payment is confirmed first, and counted as the purchase it is.
    expect(await screen.findByText('Pagamento confirmado')).toBeTruthy()
    await waitFor(() => expect(mocks.trackMembershipPurchasedOnce).toHaveBeenCalledTimes(1))
    expect(refreshProfile).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: 'Pagamento PIX' })).toBeTruthy()

    // 2. The offer, under it, opens the PIX Automático form: nothing today, first charge on 18/12.
    fireEvent.click(screen.getByRole('button', { name: 'Ativar renovação automática' }))
    expect(screen.getByRole('dialog', { name: 'PIX Automático' })).toBeTruthy()
    expect(screen.queryByText('Pagamento confirmado')).toBeNull()
    expect(screen.getByText('R$ 10 / mês')).toBeTruthy()
    expect(screen.getByText('Nada é cobrado hoje. Você autoriza o PIX Automático no app do seu banco e a 1ª cobrança de R$ 10 é em 18/12.')).toBeTruthy()
    // The name comes from the account, as in every PIX Automático checkout of the drawer.
    expect((screen.getByLabelText('Nome completo') as HTMLInputElement).value).toBe('Jogador A')
    expect(mocks.createWooviCheckout).toHaveBeenCalledTimes(1)

    // 3. The request asks for the later start, under an attempt that is not the paid one.
    fireEvent.change(screen.getByLabelText('CPF ou CNPJ'), { target: { value: '123.456.789-09' } })
    fireEvent.click(screen.getByRole('button', { name: 'Autorizar · 1ª cobrança em 18/12' }))
    await waitFor(() => expect(mocks.createWooviCheckout).toHaveBeenCalledTimes(2))
    const request = mocks.createWooviCheckout.mock.calls[1][0]
    expect(request).toMatchObject({ plan: 'pix-recurring', start: 'after-paid-period', customer: { name: 'Jogador A', taxId: '12345678909' } })
    expect(request.attemptId).toMatch(/^[0-9a-f-]{36}$/)
    expect(request.attemptId).not.toBe('attempt-pix')
    expect(mocks.startCheckout).toHaveBeenCalledTimes(1)

    // 4. The bank approves: the drawer reads the account again and counts no second purchase.
    expect(await screen.findByText('Renovação automática ativada')).toBeTruthy()
    expect(screen.getByText('A 1ª cobrança de R$ 10 será em 18/12. Você pode cancelar quando quiser em Minha assinatura.')).toBeTruthy()
    await waitFor(() => expect(refreshProfile).toHaveBeenCalledTimes(2))
    expect(mocks.trackMembershipPurchasedOnce).toHaveBeenCalledTimes(1)
    expect(mocks.rememberPendingMembershipPurchase).not.toHaveBeenCalled()
    expect(mocks.getWooviCheckoutStatus).toHaveBeenLastCalledWith(request.attemptId, expect.objectContaining({ userId: 'user-a' }))

    // 5. The way back shows the account.
    fireEvent.click(screen.getByRole('button', { name: 'Voltar para minha conta' }))
    expect(screen.getByRole('dialog', { name: 'Sua conta' })).toBeTruthy()
  })
})
