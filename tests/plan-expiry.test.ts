// When a paid period ends and whose end the account drawer announces (src/planExpiry.ts). The table
// below is the rule of the "your Patrono ends in N days" notice over the profile states that each
// billing path leaves: who must read it, and who must never read it because a rail renews the
// Patrono. The drawer counts the days and keeps the notice to the last 7 (tests/account-drawer.test.tsx).
import { describe, expect, it, vi } from 'vitest'
import { LIFETIME_UNTIL } from '../src/membershipTiers'
import { RENEWAL_NOTICE_DAYS, patronEndsInStore, patronNoticeEnd, patronPeriodEnd, planRenewsByItself, type PlanClocks } from '../src/planExpiry'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.parse('2031-10-20T15:00:00Z')
/** A date this many days from the pinned clock. */
const at = (days: number) => new Date(NOW + days * DAY_MS).toISOString()

/** A Patrono without a rail whose period ends in 3 days. Each row changes what its case needs. */
const account = (overrides: Partial<PlanClocks> = {}): PlanClocks => ({
  paid: true, patron: true, lifetimeMember: false, lifetimePatron: false, patronUntil: at(3), renewsAt: null,
  paidUntil: null, provider: null, subscriptionActive: false, subscriptionCanceled: false, ...overrides,
})

describe('planRenewsByItself', () => {
  it('reads the renewal from the subscription flag, and for Stripe from the canceled flag', () => {
    expect(planRenewsByItself(account({ provider: 'asaas', subscriptionActive: true }))).toBe(true)
    expect(planRenewsByItself(account({ provider: 'asaas' }))).toBe(false)
    expect(planRenewsByItself(account({ provider: 'woovi', subscriptionCanceled: true }))).toBe(false)
    expect(planRenewsByItself(account({ provider: 'stripe' }))).toBe(true)
    expect(planRenewsByItself(account({ provider: 'stripe', subscriptionCanceled: true }))).toBe(false)
    expect(planRenewsByItself(account())).toBe(false)
  })
})

describe('patronPeriodEnd', () => {
  it('is the Patrono clock, and for a canceled Stripe renewal the earlier of the clock and the period charged', () => {
    expect(patronPeriodEnd(account({ provider: 'woovi' }))).toBe(at(3))
    expect(patronPeriodEnd(account({ provider: 'stripe', renewsAt: at(1) }))).toBe(at(3))
    // The card clock runs 3 grace days past the period: the account turns free at renews_at.
    expect(patronPeriodEnd(account({ provider: 'stripe', subscriptionCanceled: true, renewsAt: at(3), patronUntil: at(6) }))).toBe(at(3))
    // A prize that ends inside the period already charged ends on its own clock.
    expect(patronPeriodEnd(account({ provider: 'stripe', subscriptionCanceled: true, renewsAt: at(20), patronUntil: at(2) }))).toBe(at(2))
    expect(patronPeriodEnd(account({ provider: 'stripe', subscriptionCanceled: true, renewsAt: null }))).toBeNull()
    expect(patronPeriodEnd(account({ patronUntil: null }))).toBeNull()
  })
})

describe('patronNoticeEnd', () => {
  // The last column is the date of the notice, in days from the pinned clock, or null for no notice.
  const states: Array<[string, Partial<PlanClocks>, number | null]> = [
    // No rail renews: the period just ends.
    ['a prize on an account without a provider', {}, 3],
    ['a one-off PIX Patrono', { provider: 'woovi', paidUntil: at(3), renewsAt: at(0) }, 3],
    ['a prize on top of a one-off member', { provider: 'woovi', paidUntil: at(40), renewsAt: at(37) }, 3],
    ['a prize on top of a lifetime member', { provider: 'woovi', lifetimeMember: true, paidUntil: LIFETIME_UNTIL }, 3],
    ['a canceled PIX Automático Patrono', { provider: 'woovi', subscriptionCanceled: true, paidUntil: at(3), renewsAt: at(0) }, 3],
    ['a canceled Asaas card Patrono', { provider: 'asaas', paidUntil: at(3), renewsAt: at(0) }, 3],
    ['a store Patrono whose store no longer renews', { provider: 'apple', paidUntil: at(3), renewsAt: at(3) }, 3],
    ['a canceled Stripe Patrono, dated by the period charged', { provider: 'stripe', subscriptionCanceled: true, renewsAt: at(3), patronUntil: at(6) }, 3],
    ['a prize that ends inside a canceled Stripe period', { provider: 'stripe', subscriptionCanceled: true, renewsAt: at(20), patronUntil: at(2) }, 2],
    ['a canceled Stripe period that ends further away', { provider: 'stripe', subscriptionCanceled: true, renewsAt: at(9), patronUntil: at(12) }, 9],
    ['a canceled Stripe renewal without a period end', { provider: 'stripe', subscriptionCanceled: true, renewsAt: null }, null],

    // A rail bills Patrono: the next charge moves the clock.
    ['a Stripe card Patrono, 3 grace days past the next charge', { provider: 'stripe', renewsAt: at(2), patronUntil: at(5) }, null],
    ['an Asaas card Patrono', { provider: 'asaas', subscriptionActive: true, renewsAt: at(2), patronUntil: at(5), paidUntil: at(5) }, null],
    ['an Asaas card Patrono whose charge is two days late', { provider: 'asaas', subscriptionActive: true, renewsAt: at(-2), patronUntil: at(1), paidUntil: at(1) }, null],
    ['a PIX Automático Patrono', { provider: 'woovi', subscriptionActive: true, renewsAt: at(1), patronUntil: at(4), paidUntil: at(4) }, null],
    ['an App Store Patrono, clock on the charge date', { provider: 'apple', subscriptionActive: true, renewsAt: at(3), paidUntil: at(3) }, null],
    ['a card Patrono that kept older member days', { provider: 'asaas', subscriptionActive: true, renewsAt: at(2), patronUntil: at(5), paidUntil: at(15) }, null],
    ['a member who upgraded mid-cycle, rail now at the Patrono price', { provider: 'asaas', subscriptionActive: true, renewsAt: at(25), patronUntil: at(5), paidUntil: at(5) }, null],
    ['a lifetime member whose rail bills Patrono', { provider: 'woovi', subscriptionActive: true, lifetimeMember: true, paidUntil: LIFETIME_UNTIL, renewsAt: at(1), patronUntil: at(4) }, null],

    // A rail bills Member and the Patrono came on top of it.
    ['a prize on an Asaas card member, after its charge', { provider: 'asaas', subscriptionActive: true, renewsAt: at(20), paidUntil: at(36) }, 3],
    ['a prize on a PIX Automático member, after its charge', { provider: 'woovi', subscriptionActive: true, renewsAt: at(15), paidUntil: at(18) }, 3],
    ['a prize on a Stripe member, whose member clock is open', { provider: 'stripe', renewsAt: at(20), paidUntil: null }, 3],
    ['a prize on a yearly Stripe member', { provider: 'stripe', renewsAt: at(200), paidUntil: null }, 3],
    ['a prize on an App Store member, after its charge', { provider: 'apple', subscriptionActive: true, renewsAt: at(20), paidUntil: at(20) }, 3],
    ['a prize on a lifetime member whose Member rail still charges', { provider: 'asaas', subscriptionActive: true, lifetimeMember: true, paidUntil: LIFETIME_UNTIL, renewsAt: at(20) }, 3],
    // Unclear states answer null: the notice waits for the next Member charge.
    ['a prize on a card member before its next charge, both clocks equal', { provider: 'asaas', subscriptionActive: true, renewsAt: at(1), paidUntil: at(3) }, null],
    ['a clock that ends half a day before the next charge', { provider: 'asaas', subscriptionActive: true, renewsAt: at(3.5), paidUntil: at(36) }, null],
    ['a member clock half a day past the Patrono clock', { provider: 'asaas', subscriptionActive: true, renewsAt: at(20), paidUntil: at(3.5) }, null],
    ['a renewing rail without a next charge date', { provider: 'asaas', subscriptionActive: true, renewsAt: null, paidUntil: at(36) }, null],
    ['a renewing rail with an unreadable charge date', { provider: 'asaas', subscriptionActive: true, renewsAt: 'soon', paidUntil: at(36) }, null],

    // A rail that stopped charging without its flag.
    ['a Stripe subscription that ended a month ago', { provider: 'stripe', renewsAt: at(-30), paidUntil: at(3) }, 3],
    ['a charge date eight days in the past', { provider: 'asaas', subscriptionActive: true, renewsAt: at(-8), paidUntil: at(3) }, 3],
    ['a charge date six days in the past', { provider: 'asaas', subscriptionActive: true, renewsAt: at(-6), paidUntil: at(3) }, null],

    // Never.
    ['a lifetime Patrono by its flag', { lifetimePatron: true }, null],
    ['a lifetime Patrono by its clock', { patronUntil: LIFETIME_UNTIL }, null],
    ['an account that is not a Patrono', { patron: false }, null],
    ['a Patrono without a clock', { patronUntil: null }, null],
    ['a Patrono clock that is not a date', { patronUntil: 'soon' }, null],

    // The date alone, near or far: the drawer keeps the notice to the last days before it.
    ['a period that ends in eight days', { patronUntil: at(8) }, 8],
    ['a period that ends in two months', { patronUntil: at(60) }, 60],
    ['a period that ended', { patronUntil: at(-0.1) }, -0.1],
  ]

  it.each(states)('%s', (_state, overrides, days) => {
    expect(patronNoticeEnd(account(overrides), NOW)).toBe(days === null ? null : at(days))
  })

  it('takes a rail for stopped from the same number of days as the notice window', () => {
    expect(RENEWAL_NOTICE_DAYS).toBe(7)
    const rail = (chargedDaysAgo: number) => account({ provider: 'asaas', subscriptionActive: true, renewsAt: at(-chargedDaysAgo), paidUntil: at(3) })
    expect(patronNoticeEnd(rail(7), NOW)).toBeNull()
    expect(patronNoticeEnd(account({ ...rail(7), renewsAt: new Date(NOW - 7 * DAY_MS - 1).toISOString() }), NOW)).toBe(at(3))
  })

  it('reads the clock of the device when no time is given', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // The charge date is eight days old on the pinned clock and six days old two days earlier.
      const stopped = account({ provider: 'asaas', subscriptionActive: true, renewsAt: at(-8), paidUntil: at(3) })
      vi.setSystemTime(NOW)
      expect(patronNoticeEnd(stopped)).toBe(at(3))
      vi.setSystemTime(NOW - 2 * DAY_MS)
      expect(patronNoticeEnd(stopped)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

// Whose renewal the notice talks about: the store sentence is for the Patrono period that the App
// Store sold, and for no other clock of an account that also has a store subscription.
describe('patronEndsInStore', () => {
  it.each([
    ['the clock that the App Store wrote', at(3), at(3), true],
    ['the same date written in another form', at(3), at(3).replace('.000Z', '+00:00'), true],
    ['two dates of the same charge, hours apart', at(3), at(3.4), true],
    ['a clock a day past the store period', at(4), at(3), false],
    ['a prize month after a store period that ended', at(3), at(-27), false],
    ['a clock that ends before the store period', at(3), at(20), false],
    ['an account whose store sold no Patrono', at(3), null, false],
    ['an account without the value', at(3), undefined, false],
    ['no period that ends', null, at(3), false],
    ['an unreadable end', 'soon', at(3), false],
    ['an unreadable store period', at(3), 'soon', false],
  ] as const)('%s', (_case, end, storePatronUntil, answer) => {
    expect(patronEndsInStore(end, storePatronUntil)).toBe(answer)
  })
})
