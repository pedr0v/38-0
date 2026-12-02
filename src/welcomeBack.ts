import type { BillingCycle, CheckoutMethod } from './billing'
import { fmtNum, L } from './i18n'
import type { MemberPlan } from './memberPlans'
import type { OfferVariant } from './membershipCopy'
import type { SubscriptionPayment } from './membershipTiers'
import nativeStoreProducts from './nativeStoreProducts.json'

// The member offer of an account that was a member and is not any more: the headline says what
// waits for it (the member frame and the seasons it played) and the plan picker opens on the plan
// of its last payment. Pure rules only; `useWelcomeBack` reads the account. No text here names a
// price or a payment method, because the store apps show the headline too.

/** `offer_variant` of the offer and checkout events of a lapsed member. Any other account: `default`. */
export const WELCOME_BACK_VARIANT = 'welcome_back'

/** What the rule reads of the signed-in account (`AuthValue` has every field). */
export interface WelcomeBackAccount {
  isRegistered?: boolean
  userId?: string | null
  paidResolved?: boolean
  paid?: boolean
  paidUntil?: string | null
}

/**
 * True for a signed-in account whose paid time ended: the profile has answered, the account is not
 * paid and its member clock (`paid_until`) is at or before `now`. The account context counts a
 * member as paid while the clock is after now, so the instant the clock ends is already lapsed.
 * A visitor, an account that never paid (no clock), a member, a lifetime member (clock in 2999) and
 * an account whose profile has not loaded are not lapsed. Neither is an account without a member
 * clock that paid by a rail that keeps none (Stripe): the page cannot tell it from a new account.
 */
export function isLapsedMember(account: WelcomeBackAccount, now: number): boolean {
  if (!account.isRegistered || !account.userId || !account.paidResolved || account.paid) return false
  const until = typeof account.paidUntil === 'string' ? Date.parse(account.paidUntil) : NaN
  return Number.isFinite(until) && until <= now
}

/**
 * The plan of the account's last payment, from the payments of `membership_subscription_status()`
 * (newest first). A gift the account bought for a friend is not a plan of its own.
 */
export function lastPaidPlan(payments: readonly Pick<SubscriptionPayment, 'plan'>[]): string | null {
  return payments.find((payment) => !payment.plan.startsWith('gift-'))?.plan ?? null
}

type PlanTarget = { method: CheckoutMethod; cycle: BillingCycle }

const card = (cycle: BillingCycle): PlanTarget => ({ method: 'card', cycle })
const pix = (cycle: BillingCycle): PlanTarget => ({ method: 'pix', cycle })
const pixRecurring: PlanTarget = { method: 'pix-recurring', cycle: 'monthly' }

/**
 * Each plan key a website payment can carry, as the method and the cycle of the member picker. The
 * picker sells Membro, so a Patrono key maps to the member plan of the same method and cycle. A key
 * that is not here (a gift, a lifetime plan, a plan added later) preselects nothing.
 * tests/welcome-back.test.tsx checks that every key of the plan catalog has a decision.
 */
export const WEB_PLAN_TARGETS: Readonly<Record<string, PlanTarget>> = {
  card: card('monthly'),
  pix: pix('monthly'),
  'pix-recurring': pixRecurring,
  'card-annual': card('annual'),
  'pix-annual': pix('annual'),
  'patron-card': card('monthly'),
  'patron-card-lifetime-member': card('monthly'),
  'patron-card-annual': card('annual'),
  'patron-pix': pix('monthly'),
  'patron-pix-recurring': pixRecurring,
  'patron-pix-lifetime-member': pix('monthly'),
  'patron-pix-recurring-lifetime-member': pixRecurring,
  'patron-pix-annual': pix('annual'),
  'patron-upgrade-pix': pix('monthly'),
  'black-2026-member-annual-card': card('annual'),
  'black-2026-member-annual-pix': pix('annual'),
  'black-2026-member-annual-usd': card('annual'),
  'black-2026-patron-annual-card': card('annual'),
  'black-2026-patron-annual-pix': pix('annual'),
  'black-2026-patron-annual-usd': card('annual'),
  'black-2026-patron-upgrade-card': card('monthly'),
  'black-2026-patron-upgrade-pix': pix('monthly'),
  'black-2026-patron-upgrade-usd': card('monthly'),
}

/** The cycle of an App Store or Google Play product id, by its field in nativeStoreProducts.json. */
function storeProductCycle(planKey: string): BillingCycle | null {
  for (const products of [nativeStoreProducts.apple, nativeStoreProducts.google]) {
    const field = Object.entries(products).find(([, id]) => id === planKey)?.[0]
    if (field) return /annual/i.test(field) ? 'annual' : 'monthly'
  }
  return null
}

/**
 * The plan of `plans` (the list the picker shows) that stands for the plan of the last payment, or
 * null to keep the plan the surface opens on anyway. It never changes or reorders the list.
 *
 * On the website: the plan of the same method and cycle. A yearly plan whose method is not listed
 * falls back to the other yearly plan; a monthly plan has no fallback. A store product id maps to
 * nothing there. In the store apps (`store`) only a store product id maps, by its cycle: the apps
 * list the store's own plans, and a website method is not sold there.
 */
export function lastPlanChoice(
  lastPlanKey: string | null | undefined,
  plans: readonly MemberPlan[],
  store = false,
): MemberPlan | null {
  if (!lastPlanKey) return null
  if (store) {
    const cycle = storeProductCycle(lastPlanKey)
    return cycle ? plans.find((plan) => plan.intent.cycle === cycle) ?? null : null
  }
  const target = Object.hasOwn(WEB_PLAN_TARGETS, lastPlanKey) ? WEB_PLAN_TARGETS[lastPlanKey] : null
  if (!target) return null
  const same = plans.find((plan) => plan.intent.method === target.method && plan.intent.cycle === target.cycle)
  if (same || target.cycle !== 'annual') return same ?? null
  return plans.find((plan) => plan.intent.cycle === 'annual') ?? null
}

/** The line above the headline. */
export function welcomeBackKicker(): string {
  return L('Bem-vindo de volta', 'Welcome back', 'Bienvenido de vuelta')
}

/**
 * The headline in the two parts every offer headline has: the first line, and the last words the
 * page paints green. `seasons` is how many seasons the account played; without a whole number from
 * 1 up the headline names the frame only.
 */
export function welcomeBackTitle(seasons: number): Pick<OfferVariant, 'headline' | 'accent'> {
  const count = Number.isFinite(seasons) ? Math.floor(seasons) : 0
  if (count < 1) {
    return {
      headline: L('Sua borda', 'Your frame', 'Tu marco'),
      accent: L('te espera', 'is waiting for you', 'te espera'),
    }
  }
  const n = fmtNum(count)
  return {
    headline: count === 1
      ? L(`Sua borda e sua ${n} temporada`, `Your frame and your ${n} season`, `Tu marco y tu ${n} temporada`)
      : L(`Sua borda e suas ${n} temporadas`, `Your frame and your ${n} seasons`, `Tu marco y tus ${n} temporadas`),
    accent: L('te esperam', 'are waiting for you', 'te esperan'),
  }
}

/** The whole headline in one string: "Sua borda e suas 12 temporadas te esperam". */
export function welcomeBackHeadline(seasons: number): string {
  const title = welcomeBackTitle(seasons)
  return `${title.headline} ${title.accent}`
}

/**
 * The offer of a surface with the welcome-back headline in place of its own. The key, the paragraph
 * and everything the surface derives from them (the reasons listed, the layout) stay.
 */
export function withWelcomeBackHeadline(offer: OfferVariant, seasons: number): OfferVariant {
  return { ...offer, ...welcomeBackTitle(seasons) }
}
