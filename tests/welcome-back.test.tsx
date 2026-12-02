// @vitest-environment jsdom
//
// The member offer of an account that was a member (src/welcomeBack.ts, src/useWelcomeBack.ts):
// who counts as lapsed, which plan of the picker stands for the last payment, the headline, and
// the one fail-open read of the last plan. The offer and the plans page have their own tests
// (member-offer, benefits-screen, membership-funnel).
import './dom-setup'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { memberPlanOptions, type MemberPlan } from '../src/memberPlans'
import { toSubscriptionStatus } from '../src/membershipManage'
import { offerVariantFor } from '../src/membershipCopy'
import { MEMBERSHIP_PLAN_CATALOG, dollarPricePeriodLabel, pricePeriodLabel } from '../src/membershipTiers'
import nativeStoreProducts from '../src/nativeStoreProducts.json'
import { emptyCareer, writeTrophyRoom, type RecordEntry } from '../src/records'
import { LAST_PLAN_WAIT_MS, resetWelcomeBackForTests, seasonsPlayed, useWelcomeBack } from '../src/useWelcomeBack'
import {
  WEB_PLAN_TARGETS,
  isLapsedMember,
  lastPaidPlan,
  lastPlanChoice,
  welcomeBackHeadline,
  welcomeBackKicker,
  welcomeBackTitle,
  withWelcomeBackHeadline,
} from '../src/welcomeBack'

const billingMocks = vi.hoisted(() => ({ annual: true, pix: true, wooviPix: true, pixRecurring: true, brazil: true }))
const manageMocks = vi.hoisted(() => ({ status: vi.fn() }))

// The real plan lists of each market: only the market gates change.
vi.mock('../src/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/billing')>()),
  annualBillingAvailable: () => billingMocks.annual,
  pixAvailable: () => billingMocks.pix,
  wooviPixAvailable: () => billingMocks.wooviPix,
  pixRecurringAvailable: () => billingMocks.pixRecurring,
  priceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => billingMocks.brazil
    ? `${cycle === 'annual' ? 'R$90' : 'R$10'}${pricePeriodLabel(cycle)}`
    : `${cycle === 'annual' ? 'US$45' : 'US$5'}${dollarPricePeriodLabel(cycle)}`,
}))

vi.mock('../src/membershipManage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/membershipManage')>()),
  fetchSubscriptionStatus: manageMocks.status,
}))

const NOW = Date.parse('2026-11-18T12:00:00Z')
const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()

/** The status the RPC returns for a free account whose payments were `plans`, newest first. */
function statusWith(...plans: string[]) {
  return toSubscriptionStatus({
    tier: 'free',
    rail: 'none',
    paidUntil: iso(Date.now() - 5 * DAY),
    memberSince: iso(Date.now() - 200 * DAY),
    payments: plans.map((plan, index) => ({ plan, amount: 10, status: 'approved', createdAt: iso(Date.now() - (40 + index * 30) * DAY) })),
  })
}

/** The website lists, as `memberPlanOptions` builds them for each market. */
function market(gates: Partial<typeof billingMocks>, scope: 'offer' | 'page' = 'offer'): MemberPlan[] {
  Object.assign(billingMocks, gates)
  return memberPlanOptions({ scope, native: false })
}

const storeList = () => memberPlanOptions({ scope: 'offer', native: true, storePrices: { annual: 'R$ 119,90', monthly: 'R$ 14,90' } })

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  Object.assign(billingMocks, { annual: true, pix: true, wooviPix: true, pixRecurring: true, brazil: true })
  manageMocks.status.mockReset()
  manageMocks.status.mockImplementation(async () => statusWith('pix'))
  resetWelcomeBackForTests()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('isLapsedMember', () => {
  const lapsed = { isRegistered: true, userId: 'u1', paidResolved: true, paid: false, paidUntil: iso(NOW - DAY) }

  it.each([
    ['a member whose paid time ended yesterday', lapsed, true],
    ['a member whose paid time ended years ago', { ...lapsed, paidUntil: '2024-01-01T00:00:00Z' }, true],
    // The account context counts a member as paid while the clock is after now.
    ['the instant the clock ends', { ...lapsed, paidUntil: iso(NOW) }, true],
    ['one millisecond before the clock ends', { ...lapsed, paidUntil: iso(NOW + 1) }, false],
    ['a visitor', { isRegistered: false, userId: null, paidResolved: true, paid: false, paidUntil: null }, false],
    ['an anonymous session with a clock', { ...lapsed, isRegistered: false }, false],
    ['a session without an account id', { ...lapsed, userId: null }, false],
    ['an account that never paid', { ...lapsed, paidUntil: null }, false],
    ['an account without the clock field', { isRegistered: true, userId: 'u1', paidResolved: true, paid: false }, false],
    ['a member', { ...lapsed, paid: true, paidUntil: iso(NOW + 20 * DAY) }, false],
    // The profile of this tab is older than the clock: the app still treats the account as a member.
    ['a member whose tab has not re-read the profile', { ...lapsed, paid: true }, false],
    ['a lifetime member', { ...lapsed, paid: true, paidUntil: '2999-12-31T00:00:00Z' }, false],
    ['an account revoked with time left on the clock', { ...lapsed, paidUntil: iso(NOW + 20 * DAY) }, false],
    ['an account whose profile has not answered', { ...lapsed, paidResolved: false }, false],
    ['a clock that is not a date', { ...lapsed, paidUntil: 'soon' }, false],
    ['an empty object', {}, false],
  ])('%s', (_name, account, expected) => {
    expect(isLapsedMember(account, NOW)).toBe(expected)
  })
})

describe('lastPaidPlan', () => {
  it('reads the newest payment, and skips a gift bought for a friend', () => {
    expect(lastPaidPlan([{ plan: 'card-annual' }, { plan: 'pix' }])).toBe('card-annual')
    expect(lastPaidPlan([{ plan: 'gift-pix' }, { plan: 'gift-patron-pix' }, { plan: 'pix-recurring' }])).toBe('pix-recurring')
    expect(lastPaidPlan([{ plan: 'gift-pix' }])).toBeNull()
    expect(lastPaidPlan([])).toBeNull()
  })
})

describe('lastPlanChoice on the website', () => {
  // The Brazilian offer: PIX Automático, yearly card, monthly card, one-time PIX.
  it.each([
    ['pix', 'pix'],
    ['pix-recurring', 'pix-recurring'],
    ['card', 'monthly'],
    ['card-annual', 'annual'],
    // No yearly PIX in this list: the other yearly plan.
    ['pix-annual', 'annual'],
    ['black-2026-member-annual-card', 'annual'],
    ['black-2026-member-annual-pix', 'annual'],
    ['black-2026-member-annual-usd', 'annual'],
    // The picker sells Membro: a Patrono payment maps to the member plan of its method and cycle.
    ['patron-pix', 'pix'],
    ['patron-pix-recurring', 'pix-recurring'],
    ['patron-card', 'monthly'],
    ['patron-card-annual', 'annual'],
    ['patron-pix-annual', 'annual'],
    ['patron-upgrade-pix', 'pix'],
    ['patron-card-lifetime-member', 'monthly'],
    ['patron-pix-lifetime-member', 'pix'],
    ['patron-pix-recurring-lifetime-member', 'pix-recurring'],
    ['black-2026-patron-annual-card', 'annual'],
    ['black-2026-patron-annual-pix', 'annual'],
    ['black-2026-patron-annual-usd', 'annual'],
    ['black-2026-patron-upgrade-card', 'monthly'],
    ['black-2026-patron-upgrade-pix', 'pix'],
    ['black-2026-patron-upgrade-usd', 'monthly'],
  ])('%s opens on the %s plan', (key, planId) => {
    const plans = market({})
    expect(plans.map((plan) => plan.id)).toEqual(['pix-recurring', 'annual', 'monthly', 'pix'])
    expect(lastPlanChoice(key, plans)?.id).toBe(planId)
  })

  it.each([
    ['a gift', 'gift-pix'],
    ['a Patrono gift', 'gift-patron-pix'],
    ['a lifetime plan', 'lifetime-member'],
    ['a lifetime Patrono', 'lifetime-patron'],
    ['an App Store product', 'ios_member_monthly'],
    ['a Google Play product', 'play_member_annual'],
    ['a plan the page does not know', 'card-weekly'],
    ['a property of every object', 'constructor'],
    ['an empty key', ''],
    ['no key', null],
    ['an undefined key', undefined],
  ])('%s keeps the default plan', (_name, key) => {
    expect(lastPlanChoice(key, market({}))).toBeNull()
  })

  it('has a decision for every plan of the catalog: a plan of the picker, or none for gifts and lifetime plans', () => {
    const undecided = MEMBERSHIP_PLAN_CATALOG
      .filter((plan) => !plan.gift && !plan.lifetime)
      .map((plan) => plan.key)
      .filter((key) => !(key in WEB_PLAN_TARGETS))
    expect(undecided).toEqual([])
    const wrong = MEMBERSHIP_PLAN_CATALOG.filter((plan) => (plan.gift || plan.lifetime) && plan.key in WEB_PLAN_TARGETS)
    expect(wrong).toEqual([])
    // A recurring plan of the catalog keeps its cycle.
    for (const plan of MEMBERSHIP_PLAN_CATALOG) {
      if (plan.cycle === 'monthly' || plan.cycle === 'annual') expect(WEB_PLAN_TARGETS[plan.key].cycle, plan.key).toBe(plan.cycle)
    }
  })

  it('keeps the same method on the yearly plans where the list sells both, and falls back to the other year only', () => {
    // The legacy PIX rail sells one year in one PIX on the plans page.
    const page = market({ wooviPix: false, pixRecurring: false }, 'page')
    expect(page.map((plan) => plan.id)).toEqual(['pix', 'annual', 'monthly', 'pix-annual'])
    expect(lastPlanChoice('pix-annual', page)?.id).toBe('pix-annual')
    expect(lastPlanChoice('black-2026-member-annual-pix', page)?.id).toBe('pix-annual')
    expect(lastPlanChoice('card-annual', page)?.id).toBe('annual')
    // A list whose only year is the PIX one (the offer during the Black Friday).
    const pixYearOnly = page.filter((plan) => plan.id !== 'annual')
    expect(lastPlanChoice('card-annual', pixYearOnly)?.id).toBe('pix-annual')
    // No yearly plan at all: nothing stands for a year.
    const noYear = market({ annual: false, wooviPix: true, pixRecurring: true })
    expect(noYear.map((plan) => plan.id)).toEqual(['pix-recurring', 'monthly', 'pix'])
    expect(lastPlanChoice('card-annual', noYear)).toBeNull()
    expect(lastPlanChoice('pix-annual', noYear)).toBeNull()
  })

  it('gives a monthly plan no stand-in where its method is not sold', () => {
    const withoutAutomatic = market({ pixRecurring: false })
    expect(withoutAutomatic.map((plan) => plan.id)).toEqual(['pix', 'annual', 'monthly'])
    expect(lastPlanChoice('pix-recurring', withoutAutomatic)).toBeNull()
    expect(lastPlanChoice('pix', withoutAutomatic)?.id).toBe('pix')

    const cardOnly = market({ brazil: false, pix: false, wooviPix: false, pixRecurring: false })
    expect(cardOnly.map((plan) => plan.id)).toEqual(['annual', 'monthly'])
    expect(lastPlanChoice('pix', cardOnly)).toBeNull()
    expect(lastPlanChoice('pix-recurring', cardOnly)).toBeNull()
    expect(lastPlanChoice('card', cardOnly)?.id).toBe('monthly')
    expect(lastPlanChoice('pix-annual', cardOnly)?.id).toBe('annual')
  })

  it('returns a plan of the list and leaves the list as it was', () => {
    const plans = market({})
    const before = [...plans]
    const chosen = lastPlanChoice('card-annual', plans)
    expect(plans).toContain(chosen)
    expect(plans).toEqual(before)
    expect(lastPlanChoice('card', [])).toBeNull()
  })
})

describe('lastPlanChoice in the store apps', () => {
  it('maps a store product to the store plan of its cycle', () => {
    const plans = storeList()
    expect(plans.map((plan) => plan.id)).toEqual(['annual', 'monthly'])
    expect(lastPlanChoice(nativeStoreProducts.apple.monthly, plans, true)?.id).toBe('monthly')
    expect(lastPlanChoice(nativeStoreProducts.apple.annual, plans, true)?.id).toBe('annual')
    expect(lastPlanChoice(nativeStoreProducts.apple.patronMonthly, plans, true)?.id).toBe('monthly')
    expect(lastPlanChoice(nativeStoreProducts.apple.patronAnnual, plans, true)?.id).toBe('annual')
    expect(lastPlanChoice(nativeStoreProducts.google.monthly, plans, true)?.id).toBe('monthly')
    expect(lastPlanChoice(nativeStoreProducts.google.annual, plans, true)?.id).toBe('annual')
  })

  it('keeps the default plan for a website payment, an unknown product and a store without the yearly plan', () => {
    const plans = storeList()
    for (const key of ['pix', 'pix-recurring', 'card', 'card-annual', 'pix-annual', 'patron-card', 'ios_member_weekly', 'play_patron_monthly', null]) {
      expect(lastPlanChoice(key, plans, true), String(key)).toBeNull()
    }
    billingMocks.annual = false
    const monthlyOnly = memberPlanOptions({ scope: 'offer', native: true })
    expect(monthlyOnly.map((plan) => plan.id)).toEqual(['monthly'])
    expect(lastPlanChoice(nativeStoreProducts.apple.annual, monthlyOnly, true)).toBeNull()
    expect(lastPlanChoice(nativeStoreProducts.apple.monthly, monthlyOnly, true)?.id).toBe('monthly')
  })
})

describe('welcome-back headline', () => {
  it('names the frame and the seasons in the three languages', () => {
    expect(welcomeBackHeadline(12)).toBe('Sua borda e suas 12 temporadas te esperam')
    expect(welcomeBackKicker()).toBe('Bem-vindo de volta')
    setLang('en')
    expect(welcomeBackHeadline(12)).toBe('Your frame and your 12 seasons are waiting for you')
    expect(welcomeBackKicker()).toBe('Welcome back')
    setLang('es')
    expect(welcomeBackHeadline(12)).toBe('Tu marco y tus 12 temporadas te esperan')
    expect(welcomeBackKicker()).toBe('Bienvenido de vuelta')
  })

  it('uses the singular for one season and the plural from two', () => {
    expect(welcomeBackHeadline(1)).toBe('Sua borda e sua 1 temporada te esperam')
    expect(welcomeBackHeadline(2)).toBe('Sua borda e suas 2 temporadas te esperam')
    setLang('en')
    expect(welcomeBackHeadline(1)).toBe('Your frame and your 1 season are waiting for you')
    expect(welcomeBackHeadline(2)).toBe('Your frame and your 2 seasons are waiting for you')
    setLang('es')
    expect(welcomeBackHeadline(1)).toBe('Tu marco y tu 1 temporada te esperan')
    expect(welcomeBackHeadline(2)).toBe('Tu marco y tus 2 temporadas te esperan')
  })

  it('writes a large count as the language writes numbers, and drops a fraction', () => {
    expect(welcomeBackHeadline(1234)).toBe('Sua borda e suas 1.234 temporadas te esperam')
    expect(welcomeBackHeadline(2.9)).toBe('Sua borda e suas 2 temporadas te esperam')
    setLang('en')
    expect(welcomeBackHeadline(1234)).toBe('Your frame and your 1,234 seasons are waiting for you')
  })

  it.each([0, -3, 0.5, Number.NaN, Number.POSITIVE_INFINITY])('names the frame only without a count of seasons (%s)', (seasons) => {
    expect(welcomeBackHeadline(seasons)).toBe('Sua borda te espera')
    setLang('en')
    expect(welcomeBackHeadline(seasons)).toBe('Your frame is waiting for you')
    setLang('es')
    expect(welcomeBackHeadline(seasons)).toBe('Tu marco te espera')
  })

  it('splits the headline in the two parts of an offer headline, and names no price and no payment method', () => {
    expect(welcomeBackTitle(12)).toEqual({ headline: 'Sua borda e suas 12 temporadas', accent: 'te esperam' })
    expect(welcomeBackTitle(0)).toEqual({ headline: 'Sua borda', accent: 'te espera' })
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      for (const seasons of [0, 1, 12]) {
        expect(`${welcomeBackKicker()} ${welcomeBackHeadline(seasons)}`).not.toMatch(/R\$|US\$|pix|cart[aã]o|card|tarjeta/i)
      }
    }
  })

  it('replaces the headline of a surface and keeps its key and its paragraph', () => {
    const regular = offerVariantFor('multiplayer_private_room')
    const offer = withWelcomeBackHeadline(regular, 3)
    expect(offer).toEqual({ ...regular, headline: 'Sua borda e suas 3 temporadas', accent: 'te esperam' })
    expect(offer.key).toBe('private_room')
  })
})

describe('seasonsPlayed', () => {
  const record = (teamName: string): RecordEntry => ({ teamName, mode: 'season', w: 20, d: 10, l: 8, outcome: 'SEM TÍTULO', date: '2026-10-01' })

  it('reads the campaign count of the account\'s Trophy Room, never the one of another account', () => {
    writeTrophyRoom([], { ...emptyCareer(), campaigns: 12 }, 'u1')
    writeTrophyRoom([], { ...emptyCareer(), campaigns: 40 }, 'u2')
    expect(seasonsPlayed('u1')).toBe(12)
    expect(seasonsPlayed('u2')).toBe(40)
    expect(seasonsPlayed('u3')).toBe(0)
  })

  it('counts as the Trophy Room does: with the server recount applied, and never under the cards it keeps', () => {
    const key = 'multiplayer|champions|cup'
    writeTrophyRoom([], {
      ...emptyCareer(),
      campaigns: 10,
      byComp: { [key]: { played: 6, titles: 0 } },
      recount: { version: 1, at: '2026-11-01', byComp: { [key]: { played: { base: 6, fix: 2 }, titles: { base: 0, fix: 0 } } } },
    }, 'u1')
    expect(seasonsPlayed('u1')).toBe(6)

    writeTrophyRoom([record('A'), record('B'), record('C')], emptyCareer(), 'u2')
    expect(seasonsPlayed('u2')).toBe(3)
  })

  it('answers 0 when the storage cannot be read', () => {
    writeTrophyRoom([], { ...emptyCareer(), campaigns: 12 }, 'u1')
    expect(seasonsPlayed('u1')).toBe(12)
    const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    try {
      expect(seasonsPlayed('u1')).toBe(0)
    } finally {
      getItem.mockRestore()
    }
  })
})

describe('useWelcomeBack', () => {
  const lapsedAccount = (userId = 'u1'): Partial<AuthValue> => ({
    isRegistered: true, userId, paidResolved: true, paid: false, paidUntil: iso(Date.now() - 3 * DAY),
  })

  function hook(auth: Partial<AuthValue>) {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AuthCtx.Provider value={{ ready: true, paidResolved: true, isRegistered: false, userId: null, paid: false, paidUntil: null, ...auth } as AuthValue}>
        {children}
      </AuthCtx.Provider>
    )
    return renderHook(() => useWelcomeBack(), { wrapper })
  }

  it.each([
    ['a visitor', {}],
    ['an account that never paid', { isRegistered: true, userId: 'u1' }],
    ['a member', { isRegistered: true, userId: 'u1', paid: true, paidUntil: iso(Date.now() + 20 * DAY) }],
    ['a lifetime member', { isRegistered: true, userId: 'u1', paid: true, paidUntil: '2999-12-31T00:00:00Z' }],
    ['an account whose profile has not answered', { ...lapsedAccount(), paidResolved: false }],
  ] as [string, Partial<AuthValue>][])('asks the server nothing for %s', async (_name, auth) => {
    writeTrophyRoom([], { ...emptyCareer(), campaigns: 12 }, 'u1')
    const { result } = hook(auth)
    await act(async () => { await Promise.resolve() })

    expect(result.current).toEqual({ lapsed: false, seasons: 0, lastPlanKey: null })
    expect(manageMocks.status).not.toHaveBeenCalled()
  })

  it('knows a lapsed account and its seasons at once, and its last plan when the server answers', async () => {
    writeTrophyRoom([], { ...emptyCareer(), campaigns: 12 }, 'u1')
    manageMocks.status.mockImplementation(async () => statusWith('gift-pix', 'card-annual', 'pix'))
    const { result } = hook(lapsedAccount())

    expect(result.current).toEqual({ lapsed: true, seasons: 12, lastPlanKey: null })
    await waitFor(() => expect(result.current.lastPlanKey).toBe('card-annual'))
    expect(result.current).toEqual({ lapsed: true, seasons: 12, lastPlanKey: 'card-annual' })
  })

  it('reads the status once per account and visit: the next surface starts with the answer', async () => {
    const first = hook(lapsedAccount())
    await waitFor(() => expect(first.result.current.lastPlanKey).toBe('pix'))
    first.unmount()

    const second = hook(lapsedAccount())
    // Already there on the first render: the picker of the second surface never moves.
    expect(second.result.current.lastPlanKey).toBe('pix')
    const third = hook(lapsedAccount())
    await act(async () => { await Promise.resolve() })
    expect(third.result.current.lastPlanKey).toBe('pix')
    expect(manageMocks.status).toHaveBeenCalledTimes(1)

    // Another account on the same browser has its own read.
    manageMocks.status.mockImplementation(async () => statusWith('card'))
    const other = hook(lapsedAccount('u2'))
    await waitFor(() => expect(other.result.current.lastPlanKey).toBe('card'))
    expect(manageMocks.status).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['fails', async () => { throw new Error('network') }],
    ['answers nothing', async () => null],
    ['lists no payment', async () => statusWith()],
    ['lists only gifts', async () => statusWith('gift-pix')],
  ])('keeps the default plan when the read %s, and does not ask again', async (_name, answer) => {
    manageMocks.status.mockImplementation(answer)
    const first = hook(lapsedAccount())
    await waitFor(() => expect(manageMocks.status).toHaveBeenCalledTimes(1))
    await act(async () => { await Promise.resolve() })
    expect(first.result.current).toEqual({ lapsed: true, seasons: 0, lastPlanKey: null })

    const second = hook(lapsedAccount())
    await act(async () => { await Promise.resolve() })
    expect(second.result.current.lastPlanKey).toBeNull()
    expect(manageMocks.status).toHaveBeenCalledTimes(1)
  })

  it('does not move the plan of an open surface when the answer comes late, and keeps it for the next one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let answer: (status: ReturnType<typeof statusWith>) => void = () => {}
    manageMocks.status.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    const slow = hook(lapsedAccount())
    expect(slow.result.current).toEqual({ lapsed: true, seasons: 0, lastPlanKey: null })

    await act(async () => { vi.advanceTimersByTime(LAST_PLAN_WAIT_MS) })
    await act(async () => { answer(statusWith('card-annual')) })
    expect(slow.result.current.lastPlanKey).toBeNull()
    slow.rerender()
    expect(slow.result.current.lastPlanKey).toBeNull()

    const next = hook(lapsedAccount())
    expect(next.result.current.lastPlanKey).toBe('card-annual')
    expect(manageMocks.status).toHaveBeenCalledTimes(1)
  })

  it('takes an answer that comes just inside the wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let answer: (status: ReturnType<typeof statusWith>) => void = () => {}
    manageMocks.status.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    const { result } = hook(lapsedAccount())

    await act(async () => { vi.advanceTimersByTime(LAST_PLAN_WAIT_MS - 1) })
    await act(async () => { answer(statusWith('card-annual')) })
    expect(result.current.lastPlanKey).toBe('card-annual')
  })
})
