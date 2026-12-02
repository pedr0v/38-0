// @vitest-environment jsdom
//
// The annual plan offered to monthly members ("12 meses pelo preço de 9", migration 0216): the card of
// "Minha assinatura" and of the account drawer. The server decides who gets it and prices it; the
// client asks only on the website, for a signed-in member on a timed clock where the Asaas card sells,
// prints the answer, and never breaks a screen when the server fails.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import type { SubscriptionStatus } from '../src/membershipTiers'

const mocks = vi.hoisted(() => ({
  platform: 'web' as 'web' | 'ios' | 'android',
  asaasCard: true,
  optedOut: false,
  answer: null as unknown,
  offerError: null as unknown,
  offerThrows: false,
  eventError: null as unknown,
  rpc: vi.fn(),
  capture: vi.fn(),
  startCheckout: vi.fn(),
  status: null as SubscriptionStatus | null,
}))

vi.mock('../src/lib/supabase', () => {
  const query = (): unknown => new Proxy(() => {}, {
    get: (_target, key) => key === 'then'
      ? (resolve: (value: unknown) => unknown) => resolve({ data: null, error: null })
      : query,
    apply: () => query(),
  })
  return {
    cloudEnabled: true,
    getSupabase: async () => ({
      rpc: mocks.rpc,
      from: query,
      functions: { invoke: async () => ({ data: null, error: null }) },
      auth: { getSession: async () => ({ data: { session: null }, error: null }) },
    }),
  }
})

vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => false,
  isNativeExperience: () => mocks.platform !== 'web',
  nativeStoreProvider: () => mocks.platform === 'ios' ? 'apple' : mocks.platform === 'android' ? 'google' : null,
}))

vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  asaasCardOffersAvailable: () => mocks.platform === 'web' && mocks.asaasCard,
  startCheckout: mocks.startCheckout,
}))

// The real analytics module runs; only the PostHog transport is stubbed.
vi.mock('../src/posthog', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/posthog')>(),
  analyticsOptedOut: () => mocks.optedOut,
  capturePosthog: mocks.capture,
  capturePosthogException: vi.fn(),
  setPosthogIdentity: vi.fn(),
}))

vi.mock('../src/membershipManage', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/membershipManage')>(),
  fetchSubscriptionStatus: vi.fn(async () => mocks.status),
}))

vi.mock('../src/nativeBilling', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/nativeBilling')>(),
  nativeBillingConfigured: () => mocks.platform !== 'web',
  nativePatronBillingConfigured: () => false,
}))

vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, series: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/multiplayerProfile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/multiplayerProfile')>(),
  fetchMyMultiplayerPublicProfile: vi.fn(async () => ({ ok: true, profile: null })),
}))
vi.mock('../src/turnstile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/turnstile')>(),
  turnstileSiteKey: undefined,
  loadTurnstile: vi.fn(async () => false),
}))
vi.mock('../src/nativeFeedback', () => ({
  ImpactStyle: { Light: 'Light', Medium: 'Medium' },
  NotificationType: { Success: 'Success', Warning: 'Warning', Error: 'Error' },
  nativeImpact: vi.fn(),
  nativeNotify: vi.fn(),
}))

import { AnnualSwitchOffer } from '../src/components/AnnualSwitchOffer'
import { annualSwitchCopy, forgetAnnualSwitchOffer, parseAnnualSwitchOffer, type AnnualSwitchSurface } from '../src/annualSwitchOffer'
import { rememberPendingMembershipPurchase, trackMembershipPurchasedOnce } from '../src/analytics'
import { Subscription } from '../src/screens/Subscription'
import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'

const WOOVI = { plan: 'card-annual', rail: 'woovi-pix-recurring', annualBrl: 90, monthlyBrl: 10, paidUntil: '2026-12-20T12:00:00+00:00' }
const CARD = { ...WOOVI, rail: 'asaas-card' }
const CLICK_KEY = '38-0:annual-switch-clicked:user-1'

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'craque@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: null,
    paidUntil: '2026-12-20T12:00:00Z',
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: 'woovi',
    subscriptionActive: true,
    subscriptionCanceled: false,
    storeSubscriptionRenews: false,
    storePatronUntil: null,
    discordId: null,
    displayName: 'Craque',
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
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: true, nextDisplayNameChangeAt: null }),
    setFavoriteClub: async () => ({ ok: true }),
    ...overrides,
  }
}

function status(overrides: Partial<SubscriptionStatus> = {}): SubscriptionStatus {
  return {
    tier: 'member',
    rail: 'woovi-pix-recurring',
    lifetimeMember: false,
    lifetimePatron: false,
    renewsAt: '2026-12-20T00:00:00.000Z',
    paidUntil: '2026-12-20T00:00:00.000Z',
    patronUntil: null,
    memberSince: null,
    subscriptionActive: true,
    subscriptionCanceled: false,
    currentPlanKey: 'pix-recurring',
    savedMemberDays: 0,
    pendingChange: null,
    payments: [],
    gifts: [],
    ...overrides,
  }
}

function Card({ auth, surface = 'subscription', onCheckout = () => {}, busy }: {
  auth: AuthValue
  surface?: AnnualSwitchSurface
  onCheckout?: () => void
  busy?: boolean
}) {
  return (
    <AuthCtx.Provider value={auth}>
      <AnnualSwitchOffer surface={surface} onCheckout={onCheckout} busy={busy} />
    </AuthCtx.Provider>
  )
}

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([fn]) => fn === name)
const offerReads = () => rpcCalls('membership_annual_switch_offer').length
const events = (event: string) => rpcCalls('membership_annual_switch_event')
  .filter(([, args]) => (args as { p_event: string }).p_event === event)
const captured = (event: string) => mocks.capture.mock.calls.filter(([name]) => name === event)
const card = () => document.querySelector('[data-offer="annual-switch"]') as HTMLElement | null

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  setLang('pt')
  forgetAnnualSwitchOffer()
  localStorage.clear()
  mocks.platform = 'web'
  mocks.asaasCard = true
  mocks.optedOut = false
  mocks.answer = WOOVI
  mocks.offerError = null
  mocks.offerThrows = false
  mocks.eventError = null
  mocks.status = status()
  mocks.capture.mockClear()
  mocks.startCheckout.mockReset()
  mocks.startCheckout.mockResolvedValue({ ok: true })
  mocks.rpc.mockReset()
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'membership_annual_switch_offer') {
      if (mocks.offerThrows) throw new Error('network down')
      return mocks.offerError ? { data: null, error: mocks.offerError } : { data: mocks.answer, error: null }
    }
    if (name === 'membership_annual_switch_event') {
      return mocks.eventError ? { data: null, error: mocks.eventError } : { data: true, error: null }
    }
    return { data: null, error: null }
  })
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  warn.mockRestore()
  vi.useRealTimers()
})

describe('annual switch offer: who is asked', () => {
  const cases: Array<[string, () => void, Partial<AuthValue>]> = [
    ['a guest', () => {}, { isRegistered: false, userId: null, paid: false }],
    ['a free player', () => {}, { paid: false }],
    ['a member whose profile has not resolved', () => {}, { paidResolved: false }],
    ['a Patrono', () => {}, { patron: true, patronUntil: '2027-01-01T00:00:00Z' }],
    ['a lifetime member', () => {}, { lifetimeMember: true }],
    ['a member with a store subscription', () => {}, { storeSubscriptionRenews: true }],
    ['the iOS app', () => { mocks.platform = 'ios' }, {}],
    ['the Android app', () => { mocks.platform = 'android' }, {}],
    ['a host where the Asaas card does not sell', () => { mocks.asaasCard = false }, {}],
  ]

  it.each(cases)('%s: no request and no card', async (_name, setup, overrides) => {
    setup()
    render(<Card auth={authValue(overrides)} />)
    await settle()
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(card()).toBeNull()
    expect(mocks.capture).not.toHaveBeenCalled()
  })

  it('a website member on a monthly rail asks once, and both surfaces share the answer', async () => {
    render(<>
      <Card auth={authValue()} surface="subscription" />
      <Card auth={authValue()} surface="account_drawer" />
    </>)
    await settle()
    expect(offerReads()).toBe(1)
    expect(document.querySelectorAll('[data-offer="annual-switch"]')).toHaveLength(2)
  })

  it('another account asks again; a sign-out forgets the answer', async () => {
    const view = render(<Card auth={authValue()} />)
    await settle()
    expect(offerReads()).toBe(1)
    view.rerender(<Card auth={authValue({ userId: 'user-2' })} />)
    await settle()
    expect(offerReads()).toBe(2)
    view.rerender(<Card auth={authValue({ isRegistered: false, userId: null, paid: false })} />)
    await settle()
    expect(card()).toBeNull()
    view.rerender(<Card auth={authValue({ userId: 'user-2' })} />)
    await settle()
    expect(offerReads()).toBe(3)
  })
})

describe('annual switch offer: the card', () => {
  it('prints the prices of the answer: 12 months for the price of 9, PIX Automático (pt)', async () => {
    render(<Card auth={authValue()} />)
    await settle()
    const section = screen.getByRole('region', { name: '12 meses pelo preço de 9' })
    expect(section).toBe(card())
    expect(section.dataset.rail).toBe('woovi-pix-recurring')
    expect(section.textContent).toContain('Troque para o anual: R$90 por ano no cartão, em vez de R$10 por mês.')
    expect(section.textContent).toContain('O anual começa quando acabar o período já pago, e o PIX Automático é cancelado assim que ele for pago.')
    expect(within(section).getByRole('button', { name: 'Trocar para o anual · R$90 →' })).toBeTruthy()
    expect(within(section).getByRole('button', { name: 'Agora não' })).toBeTruthy()
  })

  it('names the monthly card subscription on the card rail (en)', async () => {
    setLang('en')
    mocks.answer = CARD
    render(<Card auth={authValue({ provider: 'asaas' })} />)
    await settle()
    const section = screen.getByRole('region', { name: '12 months for the price of 9' })
    expect(section.textContent).toContain('Switch to yearly: R$90 a year by card, instead of R$10 a month.')
    expect(section.textContent).toContain('The year starts when the period you already paid ends, and your monthly card subscription ends once it is paid.')
    expect(within(section).getByRole('button', { name: 'Switch to yearly · R$90 →' })).toBeTruthy()
    expect(within(section).getByRole('button', { name: 'Not now' })).toBeTruthy()
  })

  it('speaks Spanish on both rails', async () => {
    setLang('es')
    const woovi = annualSwitchCopy(parseAnnualSwitchOffer(WOOVI)!)!
    const cardRail = annualSwitchCopy(parseAnnualSwitchOffer(CARD)!)!
    expect(woovi).toEqual({
      title: '12 meses por el precio de 9',
      body: 'Cámbiate al anual: R$90 al año con tarjeta, en vez de R$10 al mes.',
      note: 'El año empieza cuando termina el período ya pagado, y el PIX Automático se cancela en cuanto se paga.',
      cta: 'Cambiar al anual · R$90 →',
      dismiss: 'Ahora no',
    })
    expect(cardRail.note).toBe('El año empieza cuando termina el período ya pagado, y la suscripción mensual con tarjeta termina en cuanto se paga.')
    setLang('pt')
    expect(annualSwitchCopy(parseAnnualSwitchOffer(CARD)!)!.note)
      .toBe('O anual começa quando acabar o período já pago, e a assinatura mensal no cartão é encerrada assim que ele for pago.')
  })

  it('computes the months from the answer, and makes no offer of 12 months or more', () => {
    expect(annualSwitchCopy(parseAnnualSwitchOffer({ ...WOOVI, annualBrl: 100 })!)!.title).toBe('12 meses pelo preço de 10')
    expect(parseAnnualSwitchOffer({ ...WOOVI, annualBrl: 120 })).toBeNull()
    expect(annualSwitchCopy({ ...parseAnnualSwitchOffer(WOOVI)!, annualBrl: 130 })).toBeNull()
    expect(annualSwitchCopy(parseAnnualSwitchOffer({ ...WOOVI, annualBrl: 89.9 })!)!.cta).toBe('Trocar para o anual · R$89,90 →')
    expect(annualSwitchCopy({ ...parseAnnualSwitchOffer(WOOVI)!, monthlyBrl: Number.NaN })).toBeNull()
    expect(parseAnnualSwitchOffer({ ...WOOVI, monthlyBrl: 0 })).toBeNull()
    expect(parseAnnualSwitchOffer({ ...WOOVI, annualBrl: 'x' })).toBeNull()
    expect(parseAnnualSwitchOffer({ ...WOOVI, plan: 'pix-annual' })).toBeNull()
    expect(parseAnnualSwitchOffer({ ...WOOVI, rail: 'stripe-card' })).toBeNull()
    expect(parseAnnualSwitchOffer(null)).toBeNull()
  })

  it('renders nothing (and records no view) for an answer of 12 months', async () => {
    mocks.answer = { ...WOOVI, annualBrl: 120 }
    render(<Card auth={authValue()} />)
    await settle()
    expect(card()).toBeNull()
    expect(events('seen')).toHaveLength(0)
  })

  it('a null answer renders nothing', async () => {
    mocks.answer = null
    render(<Card auth={authValue()} />)
    await settle()
    expect(offerReads()).toBe(1)
    expect(card()).toBeNull()
    expect(events('seen')).toHaveLength(0)
    expect(captured('annual_switch_offer_viewed')).toHaveLength(0)
  })

  it('a server error renders nothing and throws nothing; the next mount asks again', async () => {
    mocks.offerError = { message: 'boom', code: 'XX000' }
    const first = render(<Card auth={authValue()} />)
    await settle()
    expect(card()).toBeNull()
    expect(warn).toHaveBeenCalled()
    first.unmount()
    mocks.offerError = null
    mocks.offerThrows = true
    const second = render(<Card auth={authValue()} />)
    await settle()
    expect(card()).toBeNull()
    expect(offerReads()).toBe(2)
    second.unmount()
  })

  it("records 'seen' once per mount, not on a rerender", async () => {
    const view = render(<Card auth={authValue()} />)
    await settle()
    expect(events('seen')).toEqual([['membership_annual_switch_event', { p_event: 'seen', p_surface: 'subscription' }]])
    expect(captured('annual_switch_offer_viewed')).toEqual([
      ['annual_switch_offer_viewed', expect.objectContaining({ surface: 'subscription', rail: 'woovi-pix-recurring' })],
    ])
    view.rerender(<Card auth={authValue()} busy />)
    await settle()
    expect(events('seen')).toHaveLength(1)
    view.unmount()
    render(<Card auth={authValue()} surface="account_drawer" />)
    await settle()
    expect(offerReads()).toBe(1)
    expect(events('seen')).toHaveLength(2)
    expect(events('seen')[1][1]).toEqual({ p_event: 'seen', p_surface: 'account_drawer' })
  })

  it('the button opens the checkout and records the click', async () => {
    const onCheckout = vi.fn()
    render(<Card auth={authValue()} surface="account_drawer" onCheckout={onCheckout} />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Trocar para o anual · R$90 →' }))
    await settle()
    expect(onCheckout).toHaveBeenCalledTimes(1)
    expect(events('clicked')).toEqual([['membership_annual_switch_event', { p_event: 'clicked', p_surface: 'account_drawer' }]])
    expect(captured('annual_switch_offer_clicked')).toEqual([
      ['annual_switch_offer_clicked', expect.objectContaining({ surface: 'account_drawer', rail: 'woovi-pix-recurring' })],
    ])
    expect(JSON.parse(localStorage.getItem(CLICK_KEY)!)).toMatchObject({ surface: 'account_drawer', rail: 'woovi-pix-recurring' })
  })

  it('the button waits while the host is busy', async () => {
    render(<Card auth={authValue()} busy />)
    await settle()
    expect((screen.getByRole('button', { name: 'Trocar para o anual · R$90 →' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('a click whose record fails still opens the checkout', async () => {
    mocks.eventError = { message: 'denied', code: '42501' }
    const onCheckout = vi.fn()
    render(<Card auth={authValue()} onCheckout={onCheckout} />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Trocar para o anual · R$90 →' }))
    await settle()
    expect(onCheckout).toHaveBeenCalledTimes(1)
    expect(card()).not.toBeNull()
  })

  it("'Agora não' hides the card at once, records it, and a remount does not ask again", async () => {
    const view = render(<Card auth={authValue()} />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Agora não' }))
    expect(card()).toBeNull()
    await settle()
    expect(events('dismissed')).toEqual([['membership_annual_switch_event', { p_event: 'dismissed', p_surface: 'subscription' }]])
    expect(captured('annual_switch_offer_dismissed')).toEqual([
      ['annual_switch_offer_dismissed', expect.objectContaining({ surface: 'subscription', rail: 'woovi-pix-recurring' })],
    ])
    view.unmount()
    render(<Card auth={authValue()} surface="account_drawer" />)
    await settle()
    expect(card()).toBeNull()
    expect(offerReads()).toBe(1)
  })
})

describe('annual switch offer: accepted', () => {
  async function clickOffer() {
    const view = render(<Card auth={authValue()} />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Trocar para o anual · R$90 →' }))
    await settle()
    view.unmount()
  }

  it('an annual card purchase within 24 h of a click sends the accepted event once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'))
    await clickOffer()
    vi.setSystemTime(new Date('2026-12-02T11:00:00Z'))
    rememberPendingMembershipPurchase({ provider: 'asaas', cycle: 'annual', method: 'card' })
    trackMembershipPurchasedOnce()
    expect(captured('membership_purchased')).toHaveLength(1)
    expect(captured('annual_switch_offer_accepted')).toEqual([
      ['annual_switch_offer_accepted', expect.objectContaining({ surface: 'subscription', rail: 'woovi-pix-recurring' })],
    ])
    expect(localStorage.getItem(CLICK_KEY)).toBeNull()
    rememberPendingMembershipPurchase({ provider: 'asaas', cycle: 'annual', method: 'card' })
    trackMembershipPurchasedOnce()
    expect(captured('annual_switch_offer_accepted')).toHaveLength(1)
  })

  it('a click older than 24 h counts nothing and is cleared', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'))
    await clickOffer()
    vi.setSystemTime(new Date('2026-12-02T12:00:01Z'))
    rememberPendingMembershipPurchase({ provider: 'asaas', cycle: 'annual', method: 'card' })
    trackMembershipPurchasedOnce()
    expect(captured('annual_switch_offer_accepted')).toHaveLength(0)
    expect(localStorage.getItem(CLICK_KEY)).toBeNull()
  })

  it('a monthly or gift purchase leaves the mark for the annual one', async () => {
    await clickOffer()
    rememberPendingMembershipPurchase({ provider: 'woovi', cycle: 'monthly', method: 'pix-recurring' })
    trackMembershipPurchasedOnce()
    rememberPendingMembershipPurchase({ provider: 'asaas', cycle: 'annual', method: 'card', product: 'gift' })
    trackMembershipPurchasedOnce()
    expect(captured('annual_switch_offer_accepted')).toHaveLength(0)
    expect(localStorage.getItem(CLICK_KEY)).not.toBeNull()
  })

  it('stores no mark for a visitor who opted out of usage statistics', async () => {
    mocks.optedOut = true
    await clickOffer()
    expect(localStorage.getItem(CLICK_KEY)).toBeNull()
    expect(events('clicked')).toHaveLength(1)
  })
})

describe('annual switch offer: the screens', () => {
  function renderSubscription(auth: AuthValue = authValue()) {
    const onCheckoutPlan = vi.fn()
    render(
      <AuthCtx.Provider value={auth}>
        <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={() => {}} onCheckoutPlan={onCheckoutPlan} />
      </AuthCtx.Provider>,
    )
    return { onCheckoutPlan }
  }

  it('Minha assinatura shows it in the actions of a member and opens the annual card checkout', async () => {
    const { onCheckoutPlan } = renderSubscription()
    await settle()
    await settle()
    const actions = document.querySelector('.subscription-actions') as HTMLElement
    const offer = within(actions).getByRole('region', { name: '12 meses pelo preço de 9' })
    fireEvent.click(within(offer).getByRole('button', { name: 'Trocar para o anual · R$90 →' }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'card-annual' })
  })

  it('Minha assinatura of the store apps never asks', async () => {
    mocks.platform = 'ios'
    renderSubscription()
    await settle()
    await settle()
    expect(screen.getByRole('heading', { name: 'Minha assinatura' })).toBeTruthy()
    expect(offerReads()).toBe(0)
    expect(card()).toBeNull()
  })

  it('Minha assinatura of a Patrono shows no card', async () => {
    mocks.status = status({ tier: 'patron', patronUntil: '2027-01-01T00:00:00Z' })
    renderSubscription(authValue({ patron: true, patronUntil: '2027-01-01T00:00:00Z' }))
    await settle()
    await settle()
    expect(offerReads()).toBe(0)
    expect(card()).toBeNull()
  })

  it('the account drawer shows it in the paid plan block and buys card-annual', async () => {
    render(
      <AuthCtx.Provider value={authValue()}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>,
    )
    await settle()
    await settle()
    const plan = document.querySelector('.account-plan') as HTMLElement
    expect(plan).not.toBeNull()
    const offer = within(plan).getByRole('region', { name: '12 meses pelo preço de 9' })
    expect(events('seen')[0][1]).toEqual({ p_event: 'seen', p_surface: 'account_drawer' })
    fireEvent.click(within(offer).getByRole('button', { name: 'Trocar para o anual · R$90 →' }))
    await settle()
    expect(mocks.startCheckout).toHaveBeenCalledWith('card-annual', expect.objectContaining({ payerStep: true }))
  })
})
