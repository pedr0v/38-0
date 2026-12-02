// When a paid period ends, and whose end the account drawer announces. Pure: the profile values and
// a clock come in, a date comes out. The drawer counts the days to it (`nearExpiryDays`).
import type { AuthValue } from './authContext'
import { isLifetimeUntil } from './membershipTiers'

/** A day in milliseconds: the unit of every count of days to the end of a period. */
export const DAY_MS = 24 * 60 * 60 * 1000

/** The account drawer says that a paid period is ending from this many days before its end. */
export const RENEWAL_NOTICE_DAYS = 7

/**
 * Two dates less than this apart were written by the same charge. A rail that bills Patrono moves
 * the Patrono clock and its next charge date together, so the clock never ends a day before it.
 */
const SAME_CHARGE_MS = DAY_MS

/** The plan values of the profile, as the auth context gives them. */
export type PlanClocks = Pick<AuthValue,
  'paid' | 'patron' | 'lifetimeMember' | 'lifetimePatron' | 'patronUntil' | 'renewsAt' | 'paidUntil' |
  'provider' | 'subscriptionActive' | 'subscriptionCanceled'>

/**
 * True while the profile says that a rail charges again by itself. Stripe keeps no subscription id
 * on the profile, so a Stripe plan renews until stripe_canceled (0186) says it ends.
 */
export function planRenewsByItself(auth: PlanClocks): boolean {
  return auth.provider === 'stripe' ? !auth.subscriptionCanceled : auth.subscriptionActive
}

/**
 * When a Patrono period that is not lifetime ends: the Patrono clock (patron_until). A canceled
 * Stripe renewal ends the whole account with the period Stripe already charged (renews_at):
 * customer.subscription.deleted then writes paid = false, before the 3 grace days that a card
 * Patrono clock adds to that period. The earlier of the two is the end; without a renews_at that
 * end is unknown. The plan chip and the "your Patrono ends" notice both read this date.
 */
export function patronPeriodEnd(auth: PlanClocks): string | null {
  const clock = auth.patronUntil ?? null
  if (!(auth.provider === 'stripe' && auth.subscriptionCanceled)) return clock
  const charged = auth.renewsAt ?? null
  if (!charged) return null
  return clock && Date.parse(clock) < Date.parse(charged) ? clock : charged
}

/**
 * The date in "your Patrono ends": `patronPeriodEnd` when nothing renews the Patrono, or null when
 * the drawer must not say it. The drawer shows the notice in the last RENEWAL_NOTICE_DAYS before
 * that date, counted as the member notice counts its own.
 *
 * Never for a lifetime Patrono. Without a rail that renews (a one-off PIX, a prize, a canceled
 * renewal) the period just ends, so the notice is true.
 *
 * With a rail that renews, the profile does not say which tier it bills. What the server writes
 * tells them apart:
 * - a rail that bills Patrono moves patron_until with every charge, to its next charge date or past
 *   it: Stripe period end + 3 days (stripe-webhook PATRON_GRACE_MS), Asaas and PIX Automático the
 *   paid days + 3 (grant_billing_entitlement), the App Store the period end itself
 *   (applyNativeEvent). The next charge extends it: no notice.
 * - a prize or apology Patrono on top of a Member subscription is a clock that nothing moves. The
 *   notice shows once both are on the profile: the clock ends a day or more before the next charge
 *   date, and the member clock runs past it (no paid_until, or a later one). The second
 *   test keeps the notice from a member who upgraded mid-cycle: that purchase sets patron_until to
 *   paid_until and leaves a renews_at a month ahead, while the rail, now at the Patrono price,
 *   charges at the end of the cycle. A prize sets the two clocks equal too, so its notice waits for
 *   the next Member charge.
 * - a next charge date more than the notice window in the past is a rail that stopped charging
 *   (a subscription that ended without its flag): the period just ends.
 *
 * A wrong "your Patrono ends" to a subscriber who pays for it is worse than a missed notice, so
 * every unclear state answers null.
 */
export function patronNoticeEnd(auth: PlanClocks, now: number = Date.now()): string | null {
  if (!auth.patron || auth.lifetimePatron || isLifetimeUntil(auth.patronUntil)) return null
  const end = patronPeriodEnd(auth)
  const endMs = end ? Date.parse(end) : NaN
  if (!end || !Number.isFinite(endMs)) return null
  if (!planRenewsByItself(auth)) return end
  const nextCharge = auth.renewsAt ? Date.parse(auth.renewsAt) : NaN
  if (!Number.isFinite(nextCharge)) return null
  if (nextCharge < now - RENEWAL_NOTICE_DAYS * DAY_MS) return end
  // A member clock without an end (a Stripe member has no paid_until) runs past any date.
  const memberEnd = auth.paidUntil ? Date.parse(auth.paidUntil) : Infinity
  const endsBeforeNextCharge = endMs <= nextCharge - SAME_CHARGE_MS
  const memberRunsPast = memberEnd >= endMs + SAME_CHARGE_MS
  return endsBeforeNextCharge && memberRunsPast ? end : null
}

/**
 * Whether the Patrono period that ends at `end` is the one the App Store sold (`storePatronUntil` of
 * the auth context). The store functions write the Patrono clock to the end of the store period, so
 * the two dates come from the same charge. A Patrono clock that ends on another date was paid by PIX
 * or by card, or is a prize, also on an account whose Member plan is a store subscription: the store
 * does not renew it.
 */
export function patronEndsInStore(end: string | null, storePatronUntil: string | null | undefined): boolean {
  const endMs = end ? Date.parse(end) : NaN
  const storeMs = storePatronUntil ? Date.parse(storePatronUntil) : NaN
  return Number.isFinite(endMs) && Number.isFinite(storeMs) && Math.abs(endMs - storeMs) < SAME_CHARGE_MS
}
