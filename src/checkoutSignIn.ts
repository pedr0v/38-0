// The purchase that waits for the account. A signed-out visitor who clicks "Assinar" signs in
// first; the account drawer shows that sign-in as a step of the purchase, and the payment of the
// chosen plan opens by itself once the account exists.
//
// The e-mail code keeps the page, so the drawer keeps the purchase in its own state. Apple and
// Google leave the page (the website gets a full redirect), so the purchase waits in sessionStorage
// and App reads it once when the page comes back with the sign-in answer. The apps never store it:
// their sign-in runs in an outside browser while the app stays open, and their purchase is the store's.

import { useEffect, useEffectEvent, useState } from 'react'
import type { AuthValue } from './authContext'
import {
  checkoutIntentLabel, isBrazilBillingHost, patronPriceLabel,
  type CheckoutIntent, type CheckoutPlan, type MembershipCheckoutRequest,
} from './billing'
import {
  blackFridayOfferEligible, blackFridayOfferForPlan, blackFridayPlanRail, blackFridayUsdOfferEligible,
  type BlackFridayAccount,
} from './blackFriday'
import { L } from './i18n'
import { membershipPlan, membershipPlanPriceLabel, membershipPlanShortLabel, type MembershipTier } from './membershipTiers'
import { memberTrialCheckoutLabel } from './memberTrial'

/** A member plan of the offer (card, PIX, cycle), or a plan key: Patrono, a gift, a promo. */
export type WaitingCheckout =
  | { kind: 'intent'; intent: CheckoutIntent }
  | { kind: 'plan'; request: MembershipCheckoutRequest }

/** The purchase of a signed-out drawer, from the props App gave it. The intent wins, as in App. */
export function waitingCheckoutOf(
  intent: CheckoutIntent | null | undefined,
  request: MembershipCheckoutRequest | null | undefined,
): WaitingCheckout | null {
  if (intent) return { kind: 'intent', intent }
  return request ? { kind: 'plan', request } : null
}

export function waitingCheckoutIsGift(waiting: WaitingCheckout): boolean {
  return waiting.kind === 'plan' && membershipPlan(waiting.request.plan)?.gift === true
}

/**
 * The price of a plan key, when this page knows it. The catalog holds the Brazilian prices; the
 * Patrono card has a price in each region. A plan priced elsewhere (the Black Friday offers in US
 * dollars read the promo rows) prints its name only: a guessed price is worse than none.
 */
function planPrice(key: CheckoutPlan): string | null {
  if (key === 'patron-card') return patronPriceLabel()
  const plan = membershipPlan(key)
  if (!plan || !isBrazilBillingHost()) return null
  // A Black Friday price holds for the first period only, so it carries no "/ano".
  return blackFridayOfferForPlan(key) ? `R$${plan.amountBrl}` : membershipPlanPriceLabel(plan)
}

/**
 * The plan, how it is paid and its price, in one line: "Cartão · Anual · R$90/ano",
 * "Black Friday · Membro anual · Pix · R$59". A Black Friday offer sells by card and by Pix at the
 * same price, and its name says neither, so the line adds the one the visitor picked.
 */
export function waitingCheckoutLabel(waiting: WaitingCheckout): string {
  // The 7-day trial: the step says nothing is charged today, then the price.
  if (waiting.kind === 'intent' && waiting.intent.trial) return memberTrialCheckoutLabel()
  if (waiting.kind === 'intent') return checkoutIntentLabel(waiting.intent)
  const rail = blackFridayPlanRail(waiting.request.plan)
  const method = rail === 'pix' ? 'Pix' : rail ? L('Cartão', 'Card', 'Tarjeta') : null
  return [membershipPlanShortLabel(waiting.request.plan), method, planPrice(waiting.request.plan)]
    .filter((part): part is string => !!part)
    .join(' · ')
}

/** The analytics name of the purchase: `card_annual` for an intent, the plan key for a plan. */
export function waitingCheckoutAnalytics(waiting: WaitingCheckout | null): {
  intent?: 'checkout'
  checkout_intent?: string
  checkout_plan?: string
} {
  if (!waiting) return {}
  return waiting.kind === 'intent'
    ? { intent: 'checkout', checkout_intent: `${waiting.intent.method}_${waiting.intent.cycle}` }
    : { intent: 'checkout', checkout_plan: waiting.request.plan }
}

/** The headline of the purchase step, in two parts: the drawer paints the second one green. */
export function checkoutStepTitle(waiting: WaitingCheckout): { lead: string; accent: string } {
  return waitingCheckoutIsGift(waiting)
    ? { lead: L('Falta 1 passo ', '1 step left ', 'Falta 1 paso '), accent: L('para presentear.', 'to send the gift.', 'para regalar.') }
    : { lead: L('Falta 1 passo ', '1 step left ', 'Falta 1 paso '), accent: L('para assinar.', 'to subscribe.', 'para suscribirte.') }
}

// ─── The account that signed in may already hold the plan ───

const DAY_MS = 86_400_000
// The same week in which the plans page and the drawer offer a renewal.
const RENEWAL_WINDOW_MS = 7 * DAY_MS

/** A paid period that ends within a week and has no renewal of its own: the website sells its renewal. */
function endsSoon(until: string | null | undefined, account: BlackFridayAccount, now: number): boolean {
  if (account.subscriptionActive) return false
  const end = until ? Date.parse(until) : NaN
  return Number.isFinite(end) && end > now && end <= now + RENEWAL_WINDOW_MS
}

/**
 * The visitor picked a plan signed out, and the account that signed in turns out to hold that plan
 * or a higher one: the tier it holds, so the drawer says so and opens no second payment. Null when
 * the payment may open.
 *
 * This only spares a member a redundant payment screen. The server decides every sale, and nothing
 * here refuses one: a member moving up to Patrono, a renewal in the last week of a period that does
 * not renew by itself, a gift, a lifetime plan for a member who pays by period, and a Black Friday
 * offer the account may take (the same mirror that shows the offers on the plans page) all open.
 * It never applies to a plan the signed-in account picked on the page.
 */
export function checkoutAlreadyOwned(
  waiting: WaitingCheckout,
  account: BlackFridayAccount,
  now = Date.now(),
): MembershipTier | null {
  if (!account.paid) return null
  const owned: MembershipTier = account.patron ? 'patron' : 'member'
  if (waiting.kind === 'intent') return endsSoon(account.paidUntil, account, now) ? null : owned
  const key = waiting.request.plan
  const plan = membershipPlan(key)
  const offer = blackFridayOfferForPlan(key)
  if (plan?.gift) return null
  const tier: MembershipTier | null = plan?.tier ?? (offer ? (offer === 'member-annual' ? 'member' : 'patron') : null)
  // A plan this page cannot name, or a step up: the server decides.
  if (!tier || (tier === 'patron' && !account.patron)) return null
  if (offer) {
    const eligible = blackFridayPlanRail(key) === 'usd'
      ? blackFridayUsdOfferEligible(offer, account, now)
      : blackFridayOfferEligible(offer, account, now)
    return eligible ? null : owned
  }
  if (plan?.lifetime) {
    return account.lifetimePatron || (tier === 'member' && account.lifetimeMember) ? owned : null
  }
  return endsSoon(tier === 'patron' ? account.patronUntil : account.paidUntil, account, now) ? null : owned
}

/** What the drawer says instead of opening the payment. */
export function checkoutAlreadyOwnedCopy(owned: MembershipTier): string {
  return owned === 'patron'
    ? L('Você já é Patrono. Não abrimos outro pagamento.', 'You are already a Patron. We opened no other payment.', 'Ya eres Patrono. No abrimos otro pago.')
    : L('Você já é membro. Não abrimos outro pagamento.', 'You are already a member. We opened no other payment.', 'Ya eres miembro. No abrimos otro pago.')
}

// ─── Apple / Google: the purchase crosses the redirect ───

const STORAGE_KEY = '38-0:checkout-after-oauth:v1'
// The same patience as the sign-in analytics (analytics.ts): an attempt left at the provider for
// longer is an abandoned one.
const MAX_AGE_MS = 30 * 60 * 1000
const RECIPIENT_MAX = 128
const MESSAGE_MAX = 280

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

function readIntent(value: unknown): CheckoutIntent | null {
  if (!value || typeof value !== 'object') return null
  const { method, cycle, trial } = value as { method?: unknown; cycle?: unknown; trial?: unknown }
  if (method !== 'card' && method !== 'pix' && method !== 'pix-recurring') return null
  if (cycle !== 'monthly' && cycle !== 'annual') return null
  // The 7-day trial crosses the redirect too, on the one plan that has it.
  return trial === true && method === 'card' && cycle === 'monthly' ? { method, cycle, trial: true } : { method, cycle }
}

// A stored plan must be one the website sells: a catalog plan, or a Black Friday offer on any rail.
function readRequest(value: unknown): MembershipCheckoutRequest | null {
  if (!value || typeof value !== 'object') return null
  const { plan, recipient, message } = value as { plan?: unknown; recipient?: unknown; message?: unknown }
  if (typeof plan !== 'string' || !(membershipPlan(plan) || blackFridayOfferForPlan(plan))) return null
  if (recipient !== undefined && (typeof recipient !== 'string' || recipient.length > RECIPIENT_MAX)) return null
  if (message !== undefined && (typeof message !== 'string' || message.length > MESSAGE_MAX)) return null
  return {
    plan: plan as CheckoutPlan,
    ...(recipient ? { recipient } : {}),
    ...(message ? { message } : {}),
  }
}

/** Called right before Apple / Google takes the page. One purchase at a time: a new one replaces the old. */
export function rememberCheckoutForOAuth(waiting: WaitingCheckout, now = Date.now()): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify({ at: now, ...waiting }))
  } catch {
    // Without storage the sign-in still works; the visitor picks the plan again.
  }
}

export function forgetCheckoutForOAuth(): void {
  try {
    storage()?.removeItem(STORAGE_KEY)
  } catch {
    // Nothing to forget.
  }
}

/**
 * The purchase that a returning Apple / Google sign-in carries, or null. It reads only: the caller
 * forgets it when it acts. It answers only on the page load that holds the sign-in answer (`?code=`,
 * the same test that boots auth in src/auth.tsx), and never from a tampered or old entry.
 */
export function checkoutAfterOAuth(
  now = Date.now(),
  search = typeof location === 'undefined' ? '' : location.search,
): WaitingCheckout | null {
  try {
    if (!new URLSearchParams(search).has('code')) return null
    const raw = storage()?.getItem(STORAGE_KEY)
    if (!raw) return null
    const stored = JSON.parse(raw) as { at?: unknown; kind?: unknown; intent?: unknown; request?: unknown } | null
    const at = typeof stored?.at === 'number' ? stored.at : NaN
    if (!Number.isFinite(at) || now < at || now - at > MAX_AGE_MS) return null
    if (stored?.kind === 'intent') {
      const intent = readIntent(stored.intent)
      return intent ? { kind: 'intent', intent } : null
    }
    if (stored?.kind === 'plan') {
      const request = readRequest(stored.request)
      return request ? { kind: 'plan', request } : null
    }
    return null
  } catch {
    return null
  }
}

/**
 * App calls this once. When the page loads from an Apple / Google sign-in that started in the
 * purchase step, `resume` gets that purchase as soon as the account is there, and the drawer opens
 * its payment. A sign-in that came back without an account (cancelled, expired code) resumes nothing.
 * It returns true while that purchase still waits for the account, so App holds what would cover it.
 */
export function useCheckoutAfterOAuth(
  auth: Pick<AuthValue, 'ready' | 'isRegistered'>,
  resume: (waiting: WaitingCheckout) => void,
): boolean {
  // Read in the first render: the auth client takes `?code=` out of the address right after it.
  const [waiting, setWaiting] = useState<WaitingCheckout | null>(() => checkoutAfterOAuth())

  // A page load without a sign-in answer drops what an abandoned attempt left behind. On mount
  // only: the drawer writes a new entry later, right before the next redirect.
  const forgetAbandoned = useEffectEvent(() => {
    if (!waiting) forgetCheckoutForOAuth()
  })
  useEffect(() => { forgetAbandoned() }, [])

  // It runs when the waiting purchase or the account changes; `resume` is read as it is then.
  const resumeWaiting = useEffectEvent(() => {
    if (!waiting || !auth.ready) return
    forgetCheckoutForOAuth()
    setWaiting(null)
    if (auth.isRegistered) resume(waiting)
  })
  useEffect(() => { resumeWaiting() }, [waiting, auth.ready, auth.isRegistered])

  return waiting !== null
}
