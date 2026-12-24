// @vitest-environment jsdom
// Black Friday 2026 on the site: what each account is offered, the de/por prices, the top bar, the
// one-time notice, and that none of it reaches the native apps. In Brazil the offers are in BRL (card
// and Pix); outside Brazil the same server window sells them in US dollars, by card on Stripe. Prices
// and the window come from the server rows; the server re-checks everything at checkout
// (supabase/tests/black-friday.sql, tests/deno/blackFridayBillingDb.ts).
import './dom-setup'
import { createElement, StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLang } from '../src/i18n'
import type { MembershipPromoStatus } from '../src/membershipTiers'

const HOUR = 3_600_000
const DAY = 24 * HOUR

const state = vi.hoisted(() => ({
  native: false,
  storeProvider: null as string | null,
  brazil: true,
  card: true,
  pix: true,
  // The website outside Brazil, where Stripe sells the offers in US dollars.
  usd: false,
  promos: [] as unknown[],
  fetches: 0,
  rpc: vi.fn(),
  auth: {} as Record<string, unknown>,
  // The notice opens only after a first finished campaign (tests/black-friday-first-campaign.test.tsx
  // covers that rule on the real trophy room). The accounts of this file all have one on the wall.
  wall: [{ teamName: 'Test XI', mode: 'roundRobin', w: 20, d: 10, l: 8, outcome: 'CAMPEÃO', date: '2026-11-01' }] as unknown[],
}))

vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: false,
  isBrazilBillingHost: () => state.brazil,
  asaasCardOffersAvailable: () => state.card,
  stripeCardOffersAvailable: () => state.usd,
  wooviPixAvailable: () => state.pix,
  fetchMembershipPromoStatus: async () => { state.fetches += 1; return state.promos },
}))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => state.native,
  nativeStoreProvider: () => state.storeProvider,
}))
vi.mock('../src/authContext', () => ({ useAuth: () => state.auth }))
vi.mock('../src/records', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/records')>(),
  loadRecords: () => state.wall,
}))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => ({ rpc: state.rpc }) }))
vi.mock('../src/components/announceLogic', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/components/announceLogic')>(),
  showAnnouncementForHost: () => true,
}))

const {
  blackFridayAccountKey, blackFridayMoney, blackFridayOfferEligible, blackFridayOfferForPlan, blackFridayOfferVisible, blackFridayPlanRail,
  blackFridaySubscriber, blackFridaySurface, blackFridayUsdOfferEligible, openBlackFridayOffers,
} = await import('../src/blackFriday')
const { BlackFridayBand } = await import('../src/components/BlackFridayBand')
const { BlackFridayNotice } = await import('../src/components/BlackFridayNotice')
const { AnnounceBar } = await import('../src/components/AnnounceBar')
const { isOfferErrorCode, offerErrorMessage } = await import('../src/offerErrors')

function promo(key: string, amountBrl: number, overrides: Partial<MembershipPromoStatus> = {}): MembershipPromoStatus {
  return {
    key,
    tier: key.includes('member') ? 'member' : 'patron',
    amountBrl,
    remaining: 999_000,
    startsAt: new Date(Date.now() - HOUR).toISOString(),
    endsAt: new Date(Date.now() + 2 * DAY + 3 * HOUR).toISOString(),
    active: true,
    ...overrides,
  } as MembershipPromoStatus
}

const OPEN = () => [
  promo('lifetime-member', 90, { active: false, startsAt: null, endsAt: null }),
  promo('black-2026-member-annual', 59),
  promo('black-2026-patron-annual', 179),
  promo('black-2026-patron-upgrade', 15),
]

const FREE = {
  ready: true, paidResolved: true, userId: 'u-free', isRegistered: true, paid: false, paidUntil: null,
  patron: false, lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false,
}
const MONTHLY_CARD = { ...FREE, userId: 'u-monthly', paid: true, paidUntil: new Date(Date.now() + 20 * DAY).toISOString(), provider: 'asaas', subscriptionActive: true }

// What the band tells an account whose subscription an offer ends, in reais and in dollars alike.
const SUBSCRIBER_NOTE = [
  ['pt', 'Já assina? Com o pagamento aprovado, a assinatura anterior é encerrada, sem cobrança dupla.'],
  ['en', 'Already subscribed? Once the payment is approved, your previous subscription ends, so you are never charged twice.'],
  ['es', '¿Ya tienes suscripción? Con el pago aprobado, la suscripción anterior termina, sin cobro doble.'],
] as const
// The R$15 Patrono month by PIX left the screens with the upgrade offer: nothing may speak of it.
const LEFT_UPGRADE = /R\$\s?15(?!\d)|30 dias|30 days|30 días/

beforeEach(() => {
  setLang('pt')
  Object.assign(state, { native: false, storeProvider: null, brazil: true, card: true, pix: true, usd: false, promos: OPEN(), fetches: 0 })
  state.auth = { ...FREE }
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null })
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('which offers the server window opens', () => {
  // The Patrono upgrade offer left the screens with the paid upgrade (owner's decision of 18/11): the
  // server still sends its row and still accepts its plans, and no screen lists it.
  it('lists only the open Black Friday rows, at the server price, against the catalog full price', () => {
    const now = Date.now()
    const offers = openBlackFridayOffers(OPEN(), now)
    expect(OPEN().map((row) => row.key)).toContain('black-2026-patron-upgrade')
    expect(offers.map((offer) => [offer.key, offer.currency, offer.regular, offer.price])).toEqual([
      ['member-annual', 'BRL', 90, 59],
      ['patron-annual', 'BRL', 360, 179],
    ])
    expect(offers.map((offer) => [offer.card, offer.pix])).toEqual([
      ['black-2026-member-annual-card', 'black-2026-member-annual-pix'],
      ['black-2026-patron-annual-card', 'black-2026-patron-annual-pix'],
    ])
  })

  it('lists no Patrono upgrade offer, not even when its row is the only one open or the server calls the account eligible', () => {
    const now = Date.now()
    const onlyUpgrade = [promo('black-2026-patron-upgrade', 15, { eligible: true, amountUsd: 7, renewalUsd: 15, eligibleUsd: true })]
    expect(openBlackFridayOffers(onlyUpgrade, now)).toEqual([])
    expect(openBlackFridayOffers(onlyUpgrade, now, 'USD')).toEqual([])
    // A purchase already under way still knows its offer and its rail.
    expect(blackFridayOfferForPlan('black-2026-patron-upgrade-pix')).toBe('patron-upgrade')
    expect(blackFridayPlanRail('black-2026-patron-upgrade-card')).toBe('card')
    expect(blackFridayPlanRail('black-2026-patron-upgrade-usd')).toBe('usd')
  })

  it('drops a row the server closed, sold out, has not opened yet, or whose end passed', () => {
    const now = Date.now()
    expect(openBlackFridayOffers([promo('black-2026-member-annual', 59, { active: false })], now)).toEqual([])
    expect(openBlackFridayOffers([promo('black-2026-member-annual', 59, { remaining: 0 })], now)).toEqual([])
    expect(openBlackFridayOffers([promo('black-2026-member-annual', 59, { startsAt: new Date(now + HOUR).toISOString() })], now)).toEqual([])
    expect(openBlackFridayOffers([promo('black-2026-member-annual', 59, { endsAt: new Date(now - 1).toISOString() })], now)).toEqual([])
    // Extending the campaign is one update of ends_at: the next status read reopens the offer.
    expect(openBlackFridayOffers([promo('black-2026-member-annual', 59, { endsAt: new Date(now + 4 * DAY).toISOString() })], now)).toHaveLength(1)
  })
})

describe('who sees which offer (the server re-checks at checkout)', () => {
  const now = Date.now()
  const eligible = (account: Record<string, unknown>) => (['member-annual', 'patron-annual', 'patron-upgrade'] as const)
    .filter((offer) => blackFridayOfferEligible(offer, account as never, now))

  it('offers the member year to free accounts and monthly members, the upgrade to recurring members only', () => {
    expect(eligible(FREE)).toEqual(['member-annual', 'patron-annual'])
    expect(eligible(MONTHLY_CARD)).toEqual(['member-annual', 'patron-annual', 'patron-upgrade'])
    expect(eligible({ ...MONTHLY_CARD, provider: 'woovi' })).toEqual(['member-annual', 'patron-annual', 'patron-upgrade'])
    expect(eligible({ ...MONTHLY_CARD, provider: 'woovi', subscriptionActive: false })).toEqual(['member-annual', 'patron-annual'])
  })

  it('never offers what an account already pays more for', () => {
    // An annual card member already pays the year, and may still move up to Patrono.
    expect(eligible({ ...MONTHLY_CARD, paidUntil: new Date(now + 300 * DAY).toISOString() })).toEqual(['patron-annual', 'patron-upgrade'])
    expect(eligible({ ...MONTHLY_CARD, provider: 'woovi', subscriptionActive: false, paidUntil: new Date(now + 300 * DAY).toISOString() }))
      .toEqual(['patron-annual'])
    expect(eligible({ ...MONTHLY_CARD, patron: true })).toEqual(['patron-annual'])
    expect(eligible({ ...FREE, paid: true, lifetimeMember: true, paidUntil: '2999-12-31T00:00:00Z' })).toEqual(['patron-annual'])
    expect(eligible({ ...FREE, paid: true, patron: true, lifetimeMember: true, lifetimePatron: true, paidUntil: '2999-12-31T00:00:00Z' })).toEqual([])
  })

  it('never offers a web price to a store or Stripe subscriber, whose rail the server cannot pause', () => {
    for (const provider of ['apple', 'google', 'stripe']) {
      expect(eligible({ ...MONTHLY_CARD, provider }), provider).toEqual([])
    }
  })

  it('hides every offer from an AbacatePay subscriber, as the server refuses them', () => {
    expect(eligible({ ...MONTHLY_CARD, provider: 'abacatepay' })).toEqual([])
    // Once that subscription is cancelled, the account is a member like any other.
    expect(eligible({ ...MONTHLY_CARD, provider: 'abacatepay', subscriptionActive: false })).toEqual(['member-annual', 'patron-annual'])
  })

  it('offers no second Patrono year to an account that still holds one', () => {
    const patron = { ...MONTHLY_CARD, patron: true }
    expect(eligible({ ...patron, patronUntil: new Date(now + 300 * DAY).toISOString() })).toEqual([])
    expect(eligible({ ...patron, patronUntil: new Date(now + 20 * DAY).toISOString() })).toEqual(['patron-annual'])
  })
})

describe('the server answer for the account: one purchase per account and offer', () => {
  const rows = (eligible: Record<string, boolean | null>) => OPEN().map((row) => ({ ...row, eligible: eligible[row.key] ?? null }))

  it('hides an offer the server refuses for the account, whatever the page knows', () => {
    const now = Date.now()
    const offers = openBlackFridayOffers(rows({ 'black-2026-member-annual': false, 'black-2026-patron-annual': true }), now)
    expect(offers.map((offer) => [offer.key, offer.eligible])).toEqual([
      ['member-annual', false],
      ['patron-annual', true],
    ])
    // The free account would qualify for the member year by the rules the page knows, but it bought it.
    expect(offers.filter((offer) => blackFridayOfferVisible(offer, FREE as never, now)).map((offer) => offer.key))
      .toEqual(['patron-annual'])
    // A visitor (no answer) falls back to the rules the page knows.
    expect(openBlackFridayOffers(OPEN(), now).filter((offer) => blackFridayOfferVisible(offer, FREE as never, now)).map((offer) => offer.key))
      .toEqual(['member-annual', 'patron-annual'])
  })

  it('takes a bought offer off the top bar, and still announces the Black Friday when none is left', async () => {
    state.promos = rows({ 'black-2026-member-annual': false, 'black-2026-patron-annual': true, 'black-2026-patron-upgrade': false })
    const view = render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    const bar = await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
    expect(bar.textContent).toContain('Patrono anual R$179')
    expect(bar.textContent).not.toContain('Membro anual')
    view.unmount()
    state.promos = rows({ 'black-2026-member-annual': false, 'black-2026-patron-annual': false, 'black-2026-patron-upgrade': false })
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    // Pedro (13/11): the bar announces the Black Friday to everyone while the window is open.
    const announce = await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
    expect(announce.textContent).toContain('Membro anual R$59')
    expect(announce.textContent).toContain('Patrono anual R$179')
  })

  it('announces the Black Friday without buy buttons to an account that has nothing left to buy', async () => {
    state.auth = { ...state.auth, userId: 'u-nothing-left' }
    state.promos = rows({ 'black-2026-member-annual': false, 'black-2026-patron-annual': false, 'black-2026-patron-upgrade': false })
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('A Black Friday do 38-0 está no ar até 27/11')
    expect(dialog.querySelector('[data-offer]')).toBeNull()
    localStorage.clear()
  })

  it('reads the answer again when the account changes, once per change', async () => {
    const view = render(createElement(BlackFridayNotice, { eligible: false, onBuy: vi.fn(), onOffers: vi.fn() }))
    await waitFor(() => expect(state.fetches).toBe(1))
    view.rerender(createElement(BlackFridayNotice, { eligible: false, onBuy: vi.fn(), onOffers: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    expect(state.fetches).toBe(1)
    // The Pix of the member year was just paid: the account changes and the offer it bought must go.
    state.auth = { ...FREE, paid: true, paidUntil: new Date(Date.now() + 370 * DAY).toISOString(), provider: 'woovi' }
    view.rerender(createElement(BlackFridayNotice, { eligible: false, onBuy: vi.fn(), onOffers: vi.fn() }))
    await waitFor(() => expect(state.fetches).toBe(2))
    // Another reader of the same account does not read again.
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    expect(state.fetches).toBe(2)
  })

  it('reads the answer again when the account changes with the top bar alone on screen', async () => {
    const view = render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    await waitFor(() => expect(state.fetches).toBe(1))
    view.rerender(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    expect(state.fetches).toBe(1)
    // Another account signs in on this tab: the bar must not keep the previous account's answer.
    state.auth = { ...MONTHLY_CARD }
    view.rerender(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    await waitFor(() => expect(state.fetches).toBe(2))
  })

  it('explains each refusal in the three languages', () => {
    for (const code of ['billing-promo-already-used', 'billing-promo-pending', 'billing-promo-attempt-closed', 'woovi-active-checkout']) {
      expect(isOfferErrorCode(code), code).toBe(true)
    }
    expect(offerErrorMessage('billing-promo-already-used')).toBe('Você já aproveitou essa oferta da Black Friday nesta conta. Ela vale uma vez por conta.')
    expect(offerErrorMessage('billing-promo-pending')).toMatch(/^Você já tem um pagamento dessa oferta em andamento\./)
    setLang('en')
    expect(offerErrorMessage('billing-promo-already-used')).toContain('once per account')
    setLang('es')
    expect(offerErrorMessage('billing-promo-pending')).toMatch(/^Ya tienes un pago de esta oferta en curso\./)
  })
})

describe('the de/por band', () => {
  it('shows the full price struck out, the Black Friday price and both rails', () => {
    const onBuy = vi.fn()
    const now = Date.now()
    render(createElement(BlackFridayBand, { offers: openBlackFridayOffers(OPEN(), now), now, onBuy }))
    const member = document.querySelector('[data-offer="member-annual"]')!
    expect(member.querySelector('s')?.textContent).toBe('R$90')
    expect(member.querySelector('b')?.textContent).toBe('R$59')
    expect(member.textContent).toContain('no 1º ano')
    expect(member.textContent).toContain('renova por R$90/ano a partir do 2º ano')
    const patron = document.querySelector('[data-offer="patron-annual"]')!
    expect([patron.querySelector('s')?.textContent, patron.querySelector('b')?.textContent]).toEqual(['R$360', 'R$179'])
    expect(patron.textContent).toContain('renova por R$360/ano')
    // The Patrono upgrade offer is not on the band: its row is open in OPEN().
    expect(document.querySelector('[data-offer="patron-upgrade"]')).toBeNull()
    expect([...document.querySelectorAll('[data-offer]')].map((offer) => offer.getAttribute('data-offer'))).toEqual(['member-annual', 'patron-annual'])
    expect(document.querySelector('.black-friday-band')?.textContent).not.toMatch(/1º mês|R\$15/)
    expect(screen.getByText('BLACK FRIDAY 38-0')).toBeTruthy()
    expect(document.querySelector('.black-friday-clock')?.textContent).toMatch(/^termina em 2d 0[23]:\d\d:\d\d$/)

    fireEvent.click(member.querySelector('button')!)
    fireEvent.click([...patron.querySelectorAll('button')].find((button) => button.textContent === 'Pix')!)
    expect(onBuy.mock.calls).toEqual([['black-2026-member-annual-card'], ['black-2026-patron-annual-pix']])
  })

  it.each(SUBSCRIBER_NOTE)('tells a subscriber the previous subscription ends, with no double charge, and nothing about an offer that is not on the band (%s)', (lang, text) => {
    setLang(lang)
    const now = Date.now()
    const view = render(createElement(BlackFridayBand, { offers: openBlackFridayOffers(OPEN(), now), now, onBuy: vi.fn() }))
    expect(document.querySelector('.black-friday-subscriber')).toBeNull()
    view.rerender(createElement(BlackFridayBand, { offers: openBlackFridayOffers(OPEN(), now), now, subscriber: true, onBuy: vi.fn() }))
    // The whole note: the band lists the two years only, so it says nothing of the R$15 Patrono month.
    expect(document.querySelector('.black-friday-subscriber')?.textContent).toBe(text)
    expect(document.querySelector('.black-friday-band')?.textContent).not.toMatch(LEFT_UPGRADE)
  })

  it('offers only the rails that sell the plan, and nothing without one', () => {
    const now = Date.now()
    state.card = false
    const view = render(createElement(BlackFridayBand, { offers: openBlackFridayOffers(OPEN(), now), now, onBuy: vi.fn() }))
    expect([...document.querySelectorAll('[data-offer="member-annual"] button')].map((button) => button.textContent)).toEqual(['Pix'])
    state.pix = false
    view.rerender(createElement(BlackFridayBand, { offers: openBlackFridayOffers(OPEN(), now), now, onBuy: vi.fn() }))
    expect(document.querySelector('.black-friday-band')).toBeNull()
  })

  it('speaks English and Spanish too', () => {
    const now = Date.now()
    setLang('en')
    const view = render(createElement(BlackFridayBand, { offers: openBlackFridayOffers(OPEN(), now), now, onBuy: vi.fn() }))
    expect(document.querySelector('[data-offer="member-annual"]')?.textContent).toContain('for the first year')
    expect(screen.getByText('The best price of the year.')).toBeTruthy()
    view.unmount()
    setLang('es')
    render(createElement(BlackFridayBand, { offers: openBlackFridayOffers(OPEN(), now), now, onBuy: vi.fn() }))
    expect(document.querySelector('[data-offer="patron-annual"]')?.textContent).toContain('el 1.er año')
    expect(document.querySelector('[data-offer="patron-upgrade"]')).toBeNull()
    expect(screen.getByText('El mejor precio del año.')).toBeTruthy()
  })
})

describe('the top bar', () => {
  it('announces the open offers with the countdown and opens the plans page', async () => {
    const onBlackFriday = vi.fn()
    render(createElement(AnnounceBar, { onBlackFriday }))
    const bar = await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
    expect(bar.textContent).toMatch(/^BLACK FRIDAY 38-0 · Membro anual R\$59 · Patrono anual R\$179 · termina em 2d 0[23]:\d\d:\d\d · ver ofertas →$/)
    fireEvent.click(bar)
    expect(onBlackFriday).toHaveBeenCalledTimes(1)
  })

  it('leaves the bar the moment the server window ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    state.promos = [promo('black-2026-member-annual', 59, { endsAt: new Date(Date.now() + 1500).toISOString() })]
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
    await act(async () => { vi.advanceTimersByTime(3000) })
    expect(document.querySelector('.announce-bar')).toBeNull()
  })
})

describe('a tab that comes back (QA 11/11: the card was paid in another tab)', () => {
  const setVisibility = (visibility: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => visibility === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const returnToTab = () => {
    setVisibility('hidden')
    setVisibility('visible')
    window.dispatchEvent(new Event('focus'))
  }
  afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState
    delete (document as { hidden?: unknown }).hidden
  })

  it('reads the status again once per return, so the bar stops selling the offer the account bought', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    const bar = await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
    expect(bar.textContent).toContain('Membro anual R$59')
    expect(state.fetches).toBe(1)

    // The member year is paid by card in another tab: the server no longer sells it to this account.
    state.promos = OPEN().map((row) => ({ ...row, eligible: row.key !== 'black-2026-member-annual' }))
    returnToTab()
    await act(async () => { vi.advanceTimersByTime(1_000) })
    await waitFor(() => expect(screen.getByRole('button', { name: /BLACK FRIDAY 38-0/ }).textContent).not.toContain('Membro anual'))
    expect(screen.getByRole('button', { name: /BLACK FRIDAY 38-0/ }).textContent).toContain('Patrono anual R$179')
    // The visibilitychange and the focus of that return made one read.
    expect(state.fetches).toBe(2)

    // A tab the player leaves again at once reads nothing.
    setVisibility('visible')
    setVisibility('hidden')
    await act(async () => { vi.advanceTimersByTime(5_000) })
    expect(state.fetches).toBe(2)
  })

  it('listens only while something on screen reads the status', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const view = render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
    view.unmount()
    returnToTab()
    await act(async () => { vi.advanceTimersByTime(5_000) })
    expect(state.fetches).toBe(1)
  })
})

describe('never on the native apps, and nothing where no rail sells', () => {
  it('reads nothing and renders nothing in the native app', async () => {
    state.native = true
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    expect(state.fetches).toBe(0)
    expect(state.rpc).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('BLACK FRIDAY')
  })

  it('reads nothing on a store build even before the native shell reports itself', async () => {
    state.storeProvider = 'apple'
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    expect(state.fetches).toBe(0)
    expect(state.rpc).not.toHaveBeenCalled()
  })

  it('shows nothing when the visitor is not on Brazilian billing and Stripe does not sell (unknown country)', async () => {
    state.brazil = false
    expect(blackFridaySurface()).toBeNull()
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    expect(state.fetches).toBe(0)
    expect(document.body.textContent).not.toContain('BLACK FRIDAY')
  })
})

describe('the one-time BLACK FRIDAY 38-0 notice', () => {
  it('claims once per account on the server, sells the chosen plan and does not return', async () => {
    const onBuy = vi.fn()
    const first = render(createElement(StrictMode, null, createElement(BlackFridayNotice, { eligible: true, onBuy, onOffers: vi.fn() })))
    const dialog = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    expect(state.rpc).toHaveBeenCalledTimes(1)
    expect(state.rpc).toHaveBeenCalledWith('claim_black_friday_notice', { p_campaign: 'black-friday-2026' })
    expect(dialog.textContent).toContain('R$59')
    expect(dialog.querySelector('[data-offer="patron-upgrade"]')).toBeNull()
    fireEvent.click(dialog.querySelector('[data-offer="patron-annual"] button')!)
    expect(onBuy).toHaveBeenCalledWith('black-2026-patron-annual-card')
    expect(screen.queryByRole('dialog')).toBeNull()
    first.unmount()
    render(createElement(BlackFridayNotice, { eligible: true, onBuy, onOffers: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(state.rpc).toHaveBeenCalledTimes(1)
  })

  it.each(SUBSCRIBER_NOTE)('tells a member who pays every month what happens to that subscription, and nothing about the Patrono month that left the screens (%s)', async (lang, text) => {
    setLang(lang)
    state.auth = { ...MONTHLY_CARD, userId: `u-monthly-notice-${lang}` }
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    const dialog = await screen.findByRole('dialog')
    expect([...dialog.querySelectorAll('[data-offer]')].map((offer) => offer.getAttribute('data-offer'))).toEqual(['member-annual', 'patron-annual'])
    expect(dialog.querySelector('.black-friday-subscriber')?.textContent).toBe(text)
    expect(dialog.textContent).not.toMatch(LEFT_UPGRADE)
  })

  it('does not show when another device already showed it', async () => {
    state.auth = { ...MONTHLY_CARD }
    state.rpc.mockResolvedValue({ data: false, error: null })
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    await waitFor(() => expect(state.rpc).toHaveBeenCalled())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('waits for the other dialogs and announces without buy buttons to accounts with nothing to buy', async () => {
    const view = render(createElement(BlackFridayNotice, { eligible: false, onBuy: vi.fn(), onOffers: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    expect(state.rpc).not.toHaveBeenCalled()
    view.unmount()
    state.auth = { ...FREE, userId: 'u-lifetime-patron', paid: true, patron: true, lifetimeMember: true, lifetimePatron: true, paidUntil: '2999-12-31T00:00:00Z' }
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    const dialog = await screen.findByRole('dialog')
    expect(state.rpc).toHaveBeenCalledTimes(1)
    expect(dialog.querySelector('[data-offer]')).toBeNull()
    localStorage.clear()
  })

  it('does not ask while the window is closed', async () => {
    state.promos = OPEN().map((row) => ({ ...row, active: false }))
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    await waitFor(() => expect(state.fetches).toBeGreaterThan(0))
    await act(async () => { await Promise.resolve() })
    expect(state.rpc).not.toHaveBeenCalled()
  })

  // 0184: a store subscription that renews is not "the best the account can take": the site sells it
  // nothing while the store keeps charging. The notice says where the plan changes instead.
  it.each([
    ['pt', 'Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.', 'melhor que dá'],
    ['en', 'Your subscription is managed by the App Store / Google Play. To change your plan, use the app.', 'best it can take'],
    ['es', 'Tu suscripción la gestiona App Store / Google Play. Para cambiar de plan, usa la app.', 'lo mejor que puede'],
  ] as const)('tells a store subscriber where the plan changes, with no buy button (%s)', async (lang, note, bestLine) => {
    setLang(lang)
    // The notice shows once per account in this module's memory too: one account per language.
    state.auth = { ...MONTHLY_CARD, userId: `u-store-${lang}`, provider: 'apple', storeSubscriptionRenews: true }
    state.promos = OPEN().map((row) => ({ ...row, eligible: false }))
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.querySelector('[data-offer]')).toBeNull()
    expect(dialog.querySelector('.black-friday-info p')?.textContent?.endsWith(` ${note}`)).toBe(true)
    expect(dialog.textContent).not.toContain(bestLine)
  })

  it('keeps the old closing line for an account that already holds the best plan', async () => {
    state.auth = { ...FREE, userId: 'u-lifetime-patron-2', paid: true, patron: true, lifetimeMember: true, lifetimePatron: true, paidUntil: '2999-12-31T00:00:00Z' }
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Sua conta já tem o melhor que dá para levar, então chame os amigos.')
    expect(dialog.textContent).not.toContain('App Store')
  })
})

// Outside Brazil the same server window sells the three offers in US dollars, by card on Stripe:
// `membership_promo_status()` sends `amount_usd`, `renewal_usd` and `eligible_usd` next to the BRL
// columns, and `create-checkout` re-checks everything (tests/billing-region-client.test.ts).
describe('Black Friday in US dollars, on the website outside Brazil', () => {
  const USD_PRICES: Record<string, [number, number]> = {
    'black-2026-member-annual': [29, 45],
    'black-2026-patron-annual': [89, 180],
    'black-2026-patron-upgrade': [7, 15],
  }
  const OPEN_USD = (overrides: Record<string, Partial<MembershipPromoStatus>> = {}) => OPEN().map((row) => {
    const usd = USD_PRICES[row.key]
    return usd ? { ...row, amountUsd: usd[0], renewalUsd: usd[1], ...overrides[row.key] } : row
  })
  // Neither Brazilian rail sells there: the band must not depend on them.
  const outsideBrazil = (promos: unknown[] = OPEN_USD()) => Object.assign(state, { brazil: false, usd: true, card: false, pix: false, promos })
  const VISITOR = { ...FREE, userId: null, isRegistered: false }
  const STRIPE_MONTHLY = { ...FREE, userId: 'u-stripe', paid: true, provider: 'stripe', subscriptionCanceled: false }
  const usdOffers = (rows = OPEN_USD(), now = Date.now()) => openBlackFridayOffers(rows, now, 'USD')
  const offerButtons = (offer: string) => [...document.querySelectorAll(`[data-offer="${offer}"] button`)].map((button) => button.textContent)

  it('picks the currency by where the visitor is billed, and no surface on the native apps', () => {
    expect(blackFridaySurface()).toBe('BRL')
    state.usd = true
    // Brazilian billing wins: a visitor never has both.
    expect(blackFridaySurface()).toBe('BRL')
    outsideBrazil()
    expect(blackFridaySurface()).toBe('USD')
    state.native = true
    expect(blackFridaySurface()).toBeNull()
    Object.assign(state, { native: false, storeProvider: 'google' })
    expect(blackFridaySurface()).toBeNull()
  })

  it('opens the two yearly offers at the server USD price and renewal, each on its Stripe plan', () => {
    const offers = usdOffers()
    expect(offers.map((offer) => [offer.key, offer.currency, offer.regular, offer.price, offer.usd])).toEqual([
      ['member-annual', 'USD', 45, 29, 'black-2026-member-annual-usd'],
      ['patron-annual', 'USD', 180, 89, 'black-2026-patron-annual-usd'],
    ])
    expect(offers.map((offer) => [blackFridayMoney(offer, offer.price), blackFridayOfferForPlan(offer.usd)])).toEqual([
      ['US$29', 'member-annual'], ['US$89', 'patron-annual'],
    ])
    // The USD columns change nothing for a Brazilian visitor: the same rows without them open the same offers.
    const rows = OPEN_USD()
    const now = Date.now()
    const withoutUsd = rows.map((row) => ({ ...row, amountUsd: undefined, renewalUsd: undefined }))
    expect(openBlackFridayOffers(rows, now)).toEqual(openBlackFridayOffers(withoutUsd, now))
    expect(openBlackFridayOffers(rows, now).map((offer) => [offer.currency, offer.price])).toEqual([['BRL', 59], ['BRL', 179]])
    expect(blackFridayMoney(openBlackFridayOffers(rows, now)[0], 59)).toBe('R$59')
  })

  it('sells nothing in USD from a row without both USD amounts, and follows the shared window', () => {
    const now = Date.now()
    // An older server sends no USD column at all.
    expect(usdOffers(OPEN())).toEqual([])
    expect(usdOffers(OPEN_USD({ 'black-2026-member-annual': { amountUsd: null } })).map((offer) => offer.key)).toEqual(['patron-annual'])
    expect(usdOffers(OPEN_USD({ 'black-2026-patron-annual': { renewalUsd: null } })).map((offer) => offer.key)).toEqual(['member-annual'])
    expect(usdOffers(OPEN_USD({ 'black-2026-patron-annual': { amountUsd: 0 } })).map((offer) => offer.key)).toEqual(['member-annual'])
    // One window for both currencies: closed, sold out or ended rows sell in neither.
    expect(usdOffers(OPEN_USD().map((row) => ({ ...row, active: false })))).toEqual([])
    expect(usdOffers(OPEN_USD().map((row) => ({ ...row, remaining: 0 })))).toEqual([])
    expect(usdOffers(OPEN_USD().map((row) => ({ ...row, endsAt: new Date(now - 1).toISOString() })))).toEqual([])
    expect(usdOffers(OPEN_USD().map((row) => ({ ...row, startsAt: new Date(now + HOUR).toISOString() })))).toEqual([])
  })

  it.each([
    ['pt', 'Cartão', 'de US$45', 'no 1º ano',
      'Cartão: depois, US$45/ano a partir do 2º ano. Cancela quando quiser.',
      'Cartão: depois, US$180/ano a partir do 2º ano. Cancela quando quiser.',
      ' (Brasília). Preços em dólares, só no site.'],
    ['en', 'Card', 'was US$45', 'for the first year',
      'Card: then US$45/year from the second year. Cancel anytime.',
      'Card: then US$180/year from the second year. Cancel anytime.',
      ' (Brasília time). Prices in US dollars, website only.'],
    ['es', 'Tarjeta', 'antes US$45', 'el 1.er año',
      'Tarjeta: después, US$45/año desde el 2.º año. Cancela cuando quieras.',
      'Tarjeta: después, US$180/año desde el 2.º año. Cancela cuando quieras.',
      ' (hora de Brasilia). Precios en dólares, solo en el sitio.'],
  ] as const)('shows the de/por in US$, the renewal price and one card button per offer (%s)', (lang, cardLabel, was, year, memberNote, patronNote, deadline) => {
    setLang(lang)
    outsideBrazil()
    const onBuy = vi.fn()
    const now = Date.now()
    render(createElement(BlackFridayBand, { offers: usdOffers(OPEN_USD(), now), now, onBuy }))
    const offer = (key: string) => document.querySelector(`[data-offer="${key}"]`)!
    const price = (key: string) => [offer(key).querySelector('s')?.textContent, offer(key).querySelector('b')?.textContent, offer(key).querySelector('.black-friday-price span')?.textContent]
    const notes = (key: string) => [...offer(key).querySelectorAll('.black-friday-notes li')].map((note) => note.textContent)
    expect(price('member-annual')).toEqual(['US$45', 'US$29', year])
    expect(offer('member-annual').querySelector('s')?.getAttribute('aria-label')).toBe(was)
    expect(price('patron-annual')).toEqual(['US$180', 'US$89', year])
    // No upgrade offer: its row is open, with a USD price, and the band does not list it.
    expect(document.querySelector('[data-offer="patron-upgrade"]')).toBeNull()
    // The renewal is explicit, and it is the only note: there is no Pix to describe.
    expect(notes('member-annual')).toEqual([memberNote])
    expect(notes('patron-annual')).toEqual([patronNote])
    for (const key of ['member-annual', 'patron-annual']) expect(offerButtons(key), key).toEqual([cardLabel])

    const band = document.querySelector('.black-friday-band')!
    expect(band.textContent).not.toContain('R$')
    expect(band.textContent).not.toMatch(/pix/i)
    expect(document.querySelector('.black-friday-deadline')?.textContent?.endsWith(deadline)).toBe(true)

    for (const key of ['member-annual', 'patron-annual']) fireEvent.click(offer(key).querySelector('button')!)
    expect(onBuy.mock.calls).toEqual([['black-2026-member-annual-usd'], ['black-2026-patron-annual-usd']])
  })

  it('renders no USD band when Stripe does not sell there, whatever the Brazilian rails say', () => {
    const now = Date.now()
    Object.assign(state, { brazil: false, usd: false, card: true, pix: true })
    render(createElement(BlackFridayBand, { offers: usdOffers(OPEN_USD(), now), now, onBuy: vi.fn() }))
    expect(document.querySelector('.black-friday-band')).toBeNull()
  })

  it.each(SUBSCRIBER_NOTE)('tells a Stripe subscriber the previous subscription ends, with no Pix sentence (%s)', (lang, text) => {
    setLang(lang)
    outsideBrazil()
    const now = Date.now()
    const offers = usdOffers(OPEN_USD(), now)
    const view = render(createElement(BlackFridayBand, { offers, now, onBuy: vi.fn() }))
    expect(document.querySelector('.black-friday-subscriber')).toBeNull()
    view.rerender(createElement(BlackFridayBand, { offers, now, subscriber: true, onBuy: vi.fn() }))
    expect(document.querySelector('.black-friday-subscriber')?.textContent).toBe(text)
  })

  it('counts a Stripe member as a subscriber on the USD band, and keeps the BRL rule as it was', () => {
    const now = Date.now()
    const usd = usdOffers(OPEN_USD(), now)
    const brl = openBlackFridayOffers(OPEN(), now)
    // Stripe sends the profile no "active" flag: a paying Stripe account renews unless it was canceled.
    expect(blackFridaySubscriber(STRIPE_MONTHLY as never, usd)).toBe(true)
    expect(blackFridaySubscriber({ ...STRIPE_MONTHLY, subscriptionCanceled: true } as never, usd)).toBe(false)
    expect(blackFridaySubscriber(FREE as never, usd)).toBe(false)
    expect(blackFridaySubscriber(MONTHLY_CARD as never, brl)).toBe(true)
    expect(blackFridaySubscriber({ ...MONTHLY_CARD, subscriptionActive: false } as never, brl)).toBe(false)
    expect(blackFridaySubscriber(STRIPE_MONTHLY as never, brl)).toBe(false)
    // A canceled renewal changes what the server answers: the status is read again.
    expect(blackFridayAccountKey(STRIPE_MONTHLY as never)).not.toBe(blackFridayAccountKey({ ...STRIPE_MONTHLY, subscriptionCanceled: true } as never))
  })

  describe('who sees which USD offer while the server has not answered (create-checkout re-checks)', () => {
    const now = Date.now()
    const eligible = (account: Record<string, unknown>) => (['member-annual', 'patron-annual', 'patron-upgrade'] as const)
      .filter((offer) => blackFridayUsdOfferEligible(offer, account as never, now))
    const inDays = (days: number) => new Date(now + days * DAY).toISOString()

    it('offers the two years to a visitor and a free account, never the upgrade', () => {
      expect(eligible(VISITOR)).toEqual(['member-annual', 'patron-annual'])
      expect(eligible(FREE)).toEqual(['member-annual', 'patron-annual'])
    })

    it('offers all three to a member who pays Stripe every month, and no upgrade once the renewal is canceled', () => {
      expect(eligible(STRIPE_MONTHLY)).toEqual(['member-annual', 'patron-annual', 'patron-upgrade'])
      expect(eligible({ ...STRIPE_MONTHLY, subscriptionCanceled: true })).toEqual(['member-annual', 'patron-annual'])
    })

    it('offers nothing to a Stripe member whose next charge is a year away, as the server refuses', () => {
      expect(eligible({ ...STRIPE_MONTHLY, renewsAt: inDays(30) })).toEqual(['member-annual', 'patron-annual', 'patron-upgrade'])
      expect(eligible({ ...STRIPE_MONTHLY, renewsAt: inDays(46) })).toEqual([])
      expect(eligible({ ...FREE, renewsAt: inDays(300) })).toEqual(['member-annual', 'patron-annual'])
      const lifetime = '2999-12-31T00:00:00Z'
      expect(eligible({ ...FREE, paid: true, lifetimeMember: true, paidUntil: lifetime, renewsAt: lifetime })).toEqual(['patron-annual'])
    })

    it('offers a Stripe Patron only the Patron year, and not while a year is still ahead', () => {
      const patron = { ...STRIPE_MONTHLY, patron: true }
      expect(eligible({ ...patron, patronUntil: inDays(20) })).toEqual(['patron-annual'])
      expect(eligible({ ...patron, patronUntil: inDays(45.5) })).toEqual([])
      expect(eligible({ ...patron, patronUntil: inDays(300) })).toEqual([])
    })

    it('offers a lifetime member only the Patron year, and a lifetime Patron nothing', () => {
      const lifetime = { ...FREE, paid: true, lifetimeMember: true, paidUntil: '2999-12-31T00:00:00Z' }
      expect(eligible(lifetime)).toEqual(['patron-annual'])
      expect(eligible({ ...lifetime, patron: true, lifetimePatron: true, patronUntil: '2999-12-31T00:00:00Z' })).toEqual([])
    })

    it('offers nothing next to a store subscription, a recurring Brazilian rail or member days still running', () => {
      for (const provider of ['apple', 'google']) expect(eligible({ ...STRIPE_MONTHLY, provider }), provider).toEqual([])
      for (const provider of ['asaas', 'woovi', 'abacatepay']) {
        expect(eligible({ ...FREE, paid: true, provider, subscriptionActive: true }), provider).toEqual([])
      }
      // A Pix month or year, or a card year: the member clock has an end date still ahead.
      expect(eligible({ ...FREE, paid: true, provider: 'woovi', paidUntil: inDays(12) })).toEqual([])
      expect(eligible({ ...STRIPE_MONTHLY, paidUntil: inDays(200) })).toEqual([])
      // A store or Brazilian account whose membership ended is a free account again.
      expect(eligible({ ...FREE, provider: 'apple' })).toEqual(['member-annual', 'patron-annual'])
      expect(eligible({ ...FREE, provider: 'woovi', paidUntil: inDays(-3) })).toEqual(['member-annual', 'patron-annual'])
    })
  })

  it('lets the server USD answer win for a signed-in account, whatever its BRL answer says', () => {
    const now = Date.now()
    const offers = usdOffers(OPEN_USD({
      // Bought in USD: the BRL answer of the same row is not this visitor's.
      'black-2026-member-annual': { eligible: true, eligibleUsd: false },
      'black-2026-patron-annual': { eligible: false, eligibleUsd: true },
      'black-2026-patron-upgrade': { eligible: false, eligibleUsd: true },
    }), now)
    // The upgrade row is answered "eligible" too, and still no screen lists it.
    expect(offers.map((offer) => [offer.key, offer.eligible])).toEqual([['member-annual', false], ['patron-annual', true]])
    expect(offers.filter((offer) => blackFridayOfferVisible(offer, FREE as never, now)).map((offer) => offer.key)).toEqual(['patron-annual'])
    // No answer (a visitor, or an older server): the USD rules the page knows, never the BRL ones.
    const unanswered = usdOffers(OPEN_USD(), now)
    expect(unanswered.filter((offer) => blackFridayOfferVisible(offer, VISITOR as never, now)).map((offer) => offer.key)).toEqual(['member-annual', 'patron-annual'])
    expect(unanswered.filter((offer) => blackFridayOfferVisible(offer, STRIPE_MONTHLY as never, now)).map((offer) => offer.key))
      .toEqual(['member-annual', 'patron-annual'])
    // The BRL rules refuse every Stripe subscriber; the BRL surface still does.
    expect(openBlackFridayOffers(OPEN_USD(), now).filter((offer) => blackFridayOfferVisible(offer, STRIPE_MONTHLY as never, now))).toEqual([])
  })

  it('announces the USD prices on the top bar and opens the plans page', async () => {
    setLang('en')
    outsideBrazil()
    const onBlackFriday = vi.fn()
    render(createElement(AnnounceBar, { onBlackFriday }))
    const bar = await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
    expect(bar.textContent).toMatch(/^BLACK FRIDAY 38-0 · Yearly Member US\$29 · Yearly Patron US\$89 · ends in 2d 0[23]:\d\d:\d\d · see offers →$/)
    fireEvent.click(bar)
    expect(onBlackFriday).toHaveBeenCalledTimes(1)
  })

  it('sells the USD plans from the one-time notice: two years to a free account, no upgrade, no Pix', async () => {
    outsideBrazil()
    state.auth = { ...FREE, userId: 'u-usd-free' }
    const onBuy = vi.fn()
    render(createElement(BlackFridayNotice, { eligible: true, onBuy, onOffers: vi.fn() }))
    const dialog = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    expect([...dialog.querySelectorAll('[data-offer]')].map((offer) => offer.getAttribute('data-offer'))).toEqual(['member-annual', 'patron-annual'])
    expect(dialog.textContent).toContain('US$29')
    expect(dialog.textContent).not.toContain('R$')
    expect(dialog.textContent).not.toMatch(/pix/i)
    expect(offerButtons('patron-annual')).toEqual(['Cartão'])
    fireEvent.click(dialog.querySelector('[data-offer="patron-annual"] button')!)
    expect(onBuy.mock.calls).toEqual([['black-2026-patron-annual-usd']])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('hides an offer the server refuses in USD for the signed-in account', async () => {
    outsideBrazil(OPEN_USD({
      'black-2026-member-annual': { eligible: true, eligibleUsd: false },
      'black-2026-patron-annual': { eligibleUsd: true },
      'black-2026-patron-upgrade': { eligibleUsd: true },
    }))
    state.auth = { ...STRIPE_MONTHLY, userId: 'u-usd-bought-member-year' }
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    const dialog = await screen.findByRole('dialog')
    expect([...dialog.querySelectorAll('[data-offer]')].map((offer) => offer.getAttribute('data-offer'))).toEqual(['patron-annual'])
    // The account pays Stripe every month: the band says what happens to that subscription.
    expect(dialog.querySelector('.black-friday-subscriber')?.textContent).toBe('Já assina? Com o pagamento aprovado, a assinatura anterior é encerrada, sem cobrança dupla.')
    // The bar stops inviting the account to the offer it bought.
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    const bar = await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
    expect(bar.textContent).toContain('Patrono anual US$89')
    expect(bar.textContent).not.toContain('Membro anual')
  })

  it.each([
    ['pt', 'A Black Friday do 38-0 está no ar até 27/11: Membro anual por US$29 e Patrono anual por US$89 no 1º ano, só no site, no cartão. Sua conta já tem o melhor que dá para levar, então chame os amigos.'],
    ['en', 'The 38-0 Black Friday is on until Nov 27: Yearly Member for US$29 and Yearly Patron for US$89 for the first year, on the website only, by card. Your account already has the best it can take, so bring your friends.'],
    ['es', 'La Black Friday de 38-0 está activa hasta el 27/11: Miembro anual por US$29 y Patrono anual por US$89 el primer año, solo en el sitio, con tarjeta. Tu cuenta ya tiene lo mejor que puede llevar, así que invita a tus amigos.'],
  ] as const)('announces the USD prices, by card, to an account with nothing left to buy (%s)', async (lang, text) => {
    setLang(lang)
    outsideBrazil(OPEN_USD().map((row) => ({ ...row, eligibleUsd: false })))
    state.auth = { ...FREE, userId: `u-usd-nothing-left-${lang}` }
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.querySelector('[data-offer]')).toBeNull()
    expect(dialog.querySelector('.black-friday-info p')?.textContent).toBe(text)
  })

  it('keeps the BRL text of that announcement for a Brazilian account', async () => {
    state.promos = OPEN_USD().map((row) => ({ ...row, eligible: false, eligibleUsd: true }))
    state.auth = { ...FREE, userId: 'u-brl-nothing-left' }
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.querySelector('.black-friday-info p')?.textContent).toBe(
      'A Black Friday do 38-0 está no ar até 27/11: Membro anual por R$59 e Patrono anual por R$179 no 1º ano, só no site, no Pix ou no cartão. Sua conta já tem o melhor que dá para levar, então chame os amigos.',
    )
  })

  it('keeps the BRL band, with both rails and no US$, for a Brazilian visitor whose rows also carry USD prices', async () => {
    state.promos = OPEN_USD()
    state.auth = { ...FREE, userId: 'u-brl-with-usd-rows' }
    const onBuy = vi.fn()
    render(createElement(BlackFridayNotice, { eligible: true, onBuy, onOffers: vi.fn() }))
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    const dialog = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    const member = dialog.querySelector('[data-offer="member-annual"]')!
    expect([member.querySelector('s')?.textContent, member.querySelector('b')?.textContent]).toEqual(['R$90', 'R$59'])
    expect(offerButtons('member-annual')).toEqual(['Cartão', 'Pix'])
    expect(document.querySelector('.black-friday-deadline')?.textContent).toMatch(/ \(Brasília\)\. Preços em reais, só no site\.$/)
    expect(document.body.textContent).not.toContain('US$')
    expect((await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })).textContent).toContain('Membro anual R$59 · Patrono anual R$179')
    fireEvent.click(member.querySelector('button')!)
    expect(onBuy.mock.calls).toEqual([['black-2026-member-annual-card']])
  })

  it('renders nothing outside Brazil while the rows carry no USD amounts (an older server)', async () => {
    outsideBrazil(OPEN())
    state.auth = { ...FREE, userId: 'u-usd-old-server' }
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    await waitFor(() => expect(state.fetches).toBe(1))
    await act(async () => { await Promise.resolve() })
    expect(document.body.textContent).not.toContain('BLACK FRIDAY')
    expect(document.querySelector('.announce-bar')).toBeNull()
    // No offer on screen: the one-time notice is not spent on it.
    expect(state.rpc).not.toHaveBeenCalled()
  })

  it.each([
    ['the native app', { native: true }],
    ['an App Store build', { storeProvider: 'apple' }],
    ['a Google Play build', { storeProvider: 'google' }],
  ] as const)('reads nothing and renders nothing in %s, outside Brazil too', async (_name, platform) => {
    outsideBrazil()
    Object.assign(state, platform)
    state.auth = { ...FREE, userId: 'u-usd-native' }
    render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
    render(createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    expect(state.fetches).toBe(0)
    expect(state.rpc).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('BLACK FRIDAY')
    expect(document.body.textContent).not.toContain('US$')
  })
})

describe('the store subscription refusal of any website plan', () => {
  it.each([
    ['pt', 'Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.'],
    ['en', 'Your subscription is managed by the App Store / Google Play. To change your plan, use the app.'],
    ['es', 'Tu suscripción la gestiona App Store / Google Play. Para cambiar de plan, usa la app.'],
  ] as const)('reads as where the plan changes (%s)', (lang, note) => {
    setLang(lang)
    expect(offerErrorMessage('billing-store-subscription-active')).toBe(note)
  })
})
