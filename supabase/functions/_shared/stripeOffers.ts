// Black Friday 2026 outside Brazil: the three offers in US dollars on the Stripe card rail (0188).
//
// The client only names a plan (`black-2026-*-usd`). SQL (`membership_usd_offer`) says who may buy
// it, whether the window is open and what it costs: the first period and the renewal. This module
// turns those two numbers into the Stripe objects a Checkout session needs and proves they match:
//   * a recurring price at the renewal amount (US$45 or US$180 a year, found by lookup key and
//     created the first time; US$15 a month is the Patrono price create-checkout already sells);
//   * a coupon that takes the difference off once, so only the first invoice is discounted and every
//     renewal bills the full price.
// Nothing here trusts a price or a coupon it did not check against the SQL amounts, and no id comes
// from the client. A mismatch never opens a checkout (`billing-promo-misconfigured`).
//
// It also ends the Stripe subscription the account paid before, once the offer is paid, so the
// account never pays twice (the Stripe side of `_shared/membershipRails.ts`). A failure there stays
// pending in billing_attempts and stripe-webhook asks Stripe to resend the event, which runs the
// step again; every log line of the step carries `[stripe-black-usd-cancel-old]`.
import type { BillingDbClient, ExpectedStripePrice, StripePriceLike } from './billing.ts'
import { isExpectedStripePrice } from './billing.ts'
import { PROMO_REPEAT } from './promoOnce.ts'

export type StripeOfferPlanKey =
  | 'black-2026-member-annual-usd'
  | 'black-2026-patron-annual-usd'
  | 'black-2026-patron-upgrade-usd'

/** The USD plans. SQL: `membership_usd_plan_offer()` (0188). */
export const STRIPE_OFFER_PLAN_KEYS: readonly StripeOfferPlanKey[] = [
  'black-2026-member-annual-usd',
  'black-2026-patron-annual-usd',
  'black-2026-patron-upgrade-usd',
]

export function stripeOfferPlanFromRequest(value: unknown): StripeOfferPlanKey | null {
  return typeof value === 'string' && (STRIPE_OFFER_PLAN_KEYS as readonly string[]).includes(value)
    ? value as StripeOfferPlanKey
    : null
}

/** The promo row of a USD plan. Mirrors SQL `membership_plan_promo_key()`. */
export function stripeOfferPromoKey(plan: StripeOfferPlanKey): string {
  return plan.slice(0, -'-usd'.length)
}

/** Every plan that sells one offer, in both currencies. One purchase of any of them uses the offer. */
export function promoOfferPlanKeys(promoKey: string): string[] {
  return [`${promoKey}-card`, `${promoKey}-pix`, `${promoKey}-usd`]
}

/** A hosted Stripe Checkout session lives 60 minutes, like the hosted card checkout of Asaas. */
export const STRIPE_OFFER_SESSION_MS = 60 * 60_000
/** A session with at least 15 minutes left is reused instead of opening another one. */
export const STRIPE_OFFER_REUSE_MS = 45 * 60_000

/** Sanity bound on a SQL price, in dollars. A typo in a promo row never reaches Stripe as a charge. */
const MAX_USD = 1000

export interface StripeOfferOpenCharge {
  provider: string
  attemptKey: string
  plan: string
  checkoutId?: string
  createdAt?: string
  checkoutUrl?: string
}

export interface StripeOfferQuote {
  plan: StripeOfferPlanKey
  tier: 'member' | 'patron'
  /** What the first period costs, in cents. */
  amountCents: number
  /** What every renewal costs, in cents: the Stripe price. */
  renewalCents: number
  interval: 'year' | 'month'
  promoKey: string
  /** The Stripe customer the account pays through today, read by SQL when the checkout opens. */
  replacesCustomer?: string
  open: StripeOfferOpenCharge | null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function dollars(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_USD ? value : null
}

/**
 * What `membership_usd_offer` answered, or null when the answer is not a price this module may
 * charge: another plan, a first period that is not cheaper than the renewal, a wrong cycle.
 */
export function stripeOfferQuoteOf(value: unknown, plan: StripeOfferPlanKey): StripeOfferQuote | null {
  const row = record(value)
  const amount = dollars(row.amountUsd)
  const renewal = dollars(row.renewalUsd)
  const tier = row.tier === 'member' || row.tier === 'patron' ? row.tier : null
  const interval = row.interval === 'year' || row.interval === 'month' ? row.interval : null
  if (row.plan !== plan || !amount || !renewal || amount >= renewal || !tier || !interval) return null
  if (row.promoKey !== stripeOfferPromoKey(plan)) return null
  // The plan names its own tier and cycle; a row that says otherwise is not this offer.
  if (tier !== (plan.includes('patron') ? 'patron' : 'member')) return null
  if (interval !== (plan.includes('annual') ? 'year' : 'month')) return null
  const open = record(row.open)
  const openProvider = text(open.provider)
  const openKey = text(open.attemptKey)
  const openPlan = text(open.plan)
  return {
    plan,
    tier,
    amountCents: amount * 100,
    renewalCents: renewal * 100,
    interval,
    promoKey: stripeOfferPromoKey(plan),
    replacesCustomer: text(record(row.replaces).stripe),
    open: openProvider && openKey && openPlan
      ? {
          provider: openProvider,
          attemptKey: openKey,
          plan: openPlan,
          checkoutId: text(open.checkoutId),
          createdAt: text(open.createdAt),
          checkoutUrl: text(open.checkoutUrl),
        }
      : null,
  }
}

export interface StripeCouponLike {
  id?: string
  valid?: boolean
  amount_off?: number | null
  percent_off?: number | null
  currency?: string | null
  duration?: string | null
}

export interface StripeSessionLike {
  id: string
  url?: string | null
  status?: string | null
  amount_total?: number | null
  customer?: unknown
  subscription?: unknown
}

export interface StripeSubscriptionLike {
  id: string
  status?: string | null
  cancel_at_period_end?: boolean | null
  metadata?: Record<string, string> | null
}

/** What this module sends to `checkout.sessions.create` for an offer. */
export interface StripeOfferSessionParams {
  mode: 'subscription'
  payment_method_types: ['card']
  line_items: { price: string; quantity: number }[]
  discounts: { coupon: string }[]
  expires_at: number
  success_url: string
  cancel_url: string
  client_reference_id: string
  metadata: Record<string, string>
  subscription_data: { metadata: Record<string, string> }
}

/**
 * The part of the Stripe SDK the offers use, with the exact parameters this module sends.
 * create-checkout and stripe-webhook pass the real client, so `deno check` holds every call here
 * against the SDK's own types.
 */
export interface StripeOfferApi {
  prices: {
    retrieve(id: string): Promise<StripePriceLike>
    list(params: { lookup_keys: string[]; active: boolean; limit: number }): Promise<{ data: StripePriceLike[] }>
    create(params: {
      currency: string
      unit_amount: number
      recurring: { interval: 'year' | 'month' }
      lookup_key: string
      transfer_lookup_key: boolean
      product_data: { name: string }
    }): Promise<StripePriceLike>
  }
  coupons: {
    retrieve(id: string): Promise<StripeCouponLike>
    create(params: { id: string; amount_off: number; currency: string; duration: 'once'; name: string }): Promise<StripeCouponLike>
  }
  checkout: {
    sessions: {
      create(params: StripeOfferSessionParams): Promise<StripeSessionLike>
      retrieve(id: string): Promise<StripeSessionLike>
      expire(id: string): Promise<StripeSessionLike>
    }
  }
  subscriptions: {
    list(params: { customer: string; status: 'all'; limit: number }): Promise<{ data: StripeSubscriptionLike[] }>
    update(id: string, params: { metadata: Record<string, string> }): Promise<StripeSubscriptionLike>
    cancel(id: string): Promise<StripeSubscriptionLike>
  }
}

/** Raised when Stripe does not hold the price the SQL row asks for. Never shown to the player. */
export class StripeOfferMismatch extends Error {
  constructor(public readonly reason: string) {
    super(reason)
    this.name = 'StripeOfferMismatch'
  }
}

function stripeErrorCode(error: unknown): string | undefined {
  const row = record(error)
  return text(row.code) ?? text(record(row.raw).code)
}

function stripeNotFound(error: unknown): boolean {
  return stripeErrorCode(error) === 'resource_missing' || record(error).statusCode === 404
}

/** The lookup key of the recurring price of an offer: one key per tier, cycle and amount. */
export function stripeOfferPriceLookupKey(quote: Pick<StripeOfferQuote, 'tier' | 'interval' | 'renewalCents'>): string {
  return `38-0_${quote.tier}_${quote.interval}_usd_${quote.renewalCents}`
}

/** The id of the once-only coupon of an offer: one coupon per plan and discount. */
export function stripeOfferCouponId(quote: Pick<StripeOfferQuote, 'plan' | 'amountCents' | 'renewalCents'>): string {
  return `${quote.plan}-${quote.renewalCents - quote.amountCents}`
}

function expectedOfferPrice(id: string, quote: StripeOfferQuote): ExpectedStripePrice {
  return { id, currency: 'usd', unitAmount: quote.renewalCents, interval: quote.interval }
}

/**
 * The Stripe price an offer renews at, checked against the SQL amount. The monthly Patrono price
 * is the one create-checkout already sells (`STRIPE_PATRON_PRICE_USD`); a yearly price is found by
 * its lookup key and created the first time it is needed, so no id is copied by hand.
 */
export async function resolveStripeOfferPrice(
  stripe: StripeOfferApi,
  quote: StripeOfferQuote,
  env: { patronMonthlyPriceUsd?: string },
): Promise<StripePriceLike & { id: string }> {
  let price: StripePriceLike | undefined
  if (quote.interval === 'month') {
    const id = text(env.patronMonthlyPriceUsd)
    if (!id) throw new StripeOfferMismatch('patron-monthly-price-not-configured')
    price = await stripe.prices.retrieve(id)
  } else {
    const lookupKey = stripeOfferPriceLookupKey(quote)
    const find = async () => (await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 })).data[0]
    price = await find()
    if (!price) {
      try {
        price = await stripe.prices.create({
          currency: 'usd',
          unit_amount: quote.renewalCents,
          recurring: { interval: quote.interval },
          lookup_key: lookupKey,
          // The key may still sit on a price someone archived: it moves to this one.
          transfer_lookup_key: true,
          product_data: { name: quote.tier === 'patron' ? '38-0 Patron · yearly' : '38-0 Member · yearly' },
        })
        console.log('[stripe-offers] price created', JSON.stringify({ lookupKey, price: price.id ?? null }))
      } catch (error) {
        // The create did not go through. Another checkout may have made the price meanwhile: read it.
        console.warn('[stripe-offers] price create refused', stripeErrorCode(error) ?? 'unknown')
        price = await find()
        if (!price) throw error
      }
    }
  }
  const id = text(price?.id)
  if (!price || !id || !isExpectedStripePrice(price, expectedOfferPrice(id, quote))) {
    throw new StripeOfferMismatch('price-differs-from-offer')
  }
  return { ...price, id }
}

function couponMatches(coupon: StripeCouponLike, id: string, amountOff: number): boolean {
  return coupon.id === id
    && coupon.valid === true
    && coupon.amount_off === amountOff
    && coupon.percent_off == null
    && coupon.currency?.toLowerCase() === 'usd'
    && coupon.duration === 'once'
}

/**
 * The coupon that turns the renewal price into the offer price on the first invoice only
 * (`duration: once`). Found by its id, which carries the discount, and created the first time.
 */
export async function resolveStripeOfferCoupon(
  stripe: StripeOfferApi,
  quote: StripeOfferQuote,
): Promise<StripeCouponLike & { id: string }> {
  const id = stripeOfferCouponId(quote)
  const amountOff = quote.renewalCents - quote.amountCents
  let coupon: StripeCouponLike
  try {
    coupon = await stripe.coupons.retrieve(id)
  } catch (error) {
    if (!stripeNotFound(error)) throw error
    try {
      coupon = await stripe.coupons.create({
        id,
        amount_off: amountOff,
        currency: 'usd',
        duration: 'once',
        name: 'Black Friday 38-0',
      })
      console.log('[stripe-offers] coupon created', JSON.stringify({ coupon: id, amountOff }))
    } catch (createError) {
      // Two first checkouts at once: the other one created it. Read it.
      console.warn('[stripe-offers] coupon create refused', stripeErrorCode(createError) ?? 'unknown')
      coupon = await stripe.coupons.retrieve(id)
    }
  }
  if (!couponMatches(coupon, id, amountOff)) throw new StripeOfferMismatch('coupon-differs-from-offer')
  return { ...coupon, id }
}

/** The Checkout URL of an open session of this plan that still has time, or null. Only a Stripe page. */
export function reusableStripeOfferSession(open: StripeOfferOpenCharge | null, plan: string, now = Date.now()): string | null {
  if (!open || open.provider !== 'stripe' || open.plan !== plan || !open.checkoutUrl) return null
  const created = Date.parse(open.createdAt ?? '')
  if (!Number.isFinite(created) || now - created > STRIPE_OFFER_REUSE_MS) return null
  try {
    const url = new URL(open.checkoutUrl)
    return url.protocol === 'https:' && url.hostname === 'checkout.stripe.com' ? url.toString() : null
  } catch {
    return null
  }
}

export type StripeOfferSettle = { kind: 'proceed' } | { kind: 'reuse'; url: string } | { kind: 'refuse' }

/**
 * Before a new session of an offer: the open session of the same plan is reused while it has time;
 * an older Stripe session is expired first, so two payable charges of one offer never exist. An
 * open Pix or Asaas charge of the offer (the account opened it from Brazil) makes this one wait: it
 * is closed by the Brazilian checkouts, never from here.
 */
export async function settleStripeOfferCharge(
  stripe: StripeOfferApi,
  db: BillingDbClient,
  input: { userId: string; plan: StripeOfferPlanKey; open: StripeOfferOpenCharge | null; now?: number },
): Promise<StripeOfferSettle> {
  const { open } = input
  if (!open) return { kind: 'proceed' }
  const url = reusableStripeOfferSession(open, input.plan, input.now)
  if (url) return { kind: 'reuse', url }
  if (open.provider !== 'stripe' || !open.checkoutId) return { kind: 'refuse' }
  let closed = false
  try {
    const expired = await stripe.checkout.sessions.expire(open.checkoutId)
    closed = expired.status === 'expired'
  } catch (error) {
    // Stripe refuses to expire a session that is complete or already expired. Read which one.
    console.warn('[stripe-offers] session expire refused', stripeErrorCode(error) ?? 'unknown')
    try {
      closed = (await stripe.checkout.sessions.retrieve(open.checkoutId)).status === 'expired'
    } catch (readError) {
      console.warn('[stripe-offers] session read failed', stripeErrorCode(readError) ?? 'unknown')
    }
  }
  // Complete (the webhook grants it in a moment) or unknown: no second charge.
  if (!closed) return { kind: 'refuse' }
  const { data, error } = await db.from('billing_attempts').update({
    status: 'canceled',
    error: 'promo-superseded',
    updated_at: new Date().toISOString(),
  }).eq('provider', 'stripe').eq('attempt_key', open.attemptKey).eq('user_id', input.userId).in('status', ['started'])
    .select('attempt_key')
  if (error || !data?.length) {
    console.warn('[stripe-offers] open session not closed in the database', error?.code ?? 'no-row')
    return { kind: 'refuse' }
  }
  console.log('[stripe-offers] older session expired', JSON.stringify({ attempt: open.attemptKey, plan: open.plan }))
  return { kind: 'proceed' }
}

/** Expires a session this checkout created and may not keep. Never throws. */
export async function expireStripeOfferSession(stripe: StripeOfferApi, sessionId: string): Promise<boolean> {
  try {
    await stripe.checkout.sessions.expire(sessionId)
    return true
  } catch (error) {
    console.error('[stripe-offers] session not expired', sessionId, stripeErrorCode(error) ?? 'unknown')
    return false
  }
}

/**
 * True when the account already has another approved payment of this plan's offer, in either
 * currency. The webhook still grants (an approved payment always becomes access) and marks the
 * audit row, so the second payment can be found and refunded by hand. Never throws.
 */
export async function stripePromoRepeat(
  db: BillingDbClient,
  input: { userId: string; plan: StripeOfferPlanKey; checkoutId: string },
): Promise<boolean> {
  try {
    const { data, error } = await db.from('billing_attempts')
      .select('attempt_key,checkout_id')
      .eq('user_id', input.userId)
      .eq('status', 'approved')
      .in('plan', promoOfferPlanKeys(stripeOfferPromoKey(input.plan)))
      .limit(20)
    if (error) {
      console.warn('[stripe-offers] purchase lookup failed', error.code ?? 'unknown')
      return false
    }
    const other = (Array.isArray(data) ? data : []).find((row) => text(row.checkout_id) !== input.checkoutId)
    if (!other) return false
    console.error('[stripe-offers] promo-repeat: second paid charge of one Black Friday offer, access granted (fail-open); refund by hand',
      JSON.stringify({ plan: input.plan, checkout: input.checkoutId, earlier: text(other.attempt_key) ?? null }))
    return true
  } catch (error) {
    console.warn('[stripe-offers] purchase lookup failed', error instanceof Error ? error.message : 'unknown-error')
    return false
  }
}

export { PROMO_REPEAT }

export type StripeReplaceResult = 'done' | 'already' | 'skipped' | 'failed'

/** A subscription in one of these is over: nothing left to end, and no event still to come. */
const STRIPE_ENDED_STATUSES = new Set(['canceled', 'incomplete_expired'])

/** Marks a subscription that a paid offer replaced: stripe-webhook ignores its later events. */
export const STRIPE_REPLACED_BY = 'replaced_by'

/** True for a subscription a paid offer ended on purpose. Its events must not touch the membership. */
export function stripeSubscriptionReplaced(sub: { metadata?: Record<string, string> | null } | null | undefined): boolean {
  return !!text(sub?.metadata?.[STRIPE_REPLACED_BY])
}

/** Every log line of the step that ends the previous subscription starts with this. */
export const STRIPE_CANCEL_OLD_LOG = '[stripe-black-usd-cancel-old]'
/** `billing_attempts.provider_status` of the step while a previous subscription is still to be ended. */
export const STRIPE_REPLACE_PENDING = 'RAIL_STEP_FAILED'
/** The same row once a resent event ended it. */
export const STRIPE_REPLACE_RESOLVED = 'RAIL_STEP_DONE'

/** The one row of the step per account and offer: pending while it failed, resolved once it ran. */
export function stripeReplaceAttemptKey(userId: string, plan: StripeOfferPlanKey): string {
  return `rail:replace-stripe:${userId}:${plan}`
}

/**
 * Why a step failed, for the log and the pending row. A Stripe error gives its code or type and the
 * HTTP status, never its message: the text Stripe writes can quote values of the request.
 */
function replaceFailureReason(error: unknown): string {
  const row = record(error)
  const stripeReason = stripeErrorCode(error) ?? text(row.type)
  if (stripeReason) return `stripe-${stripeReason}${typeof row.statusCode === 'number' ? `-${row.statusCode}` : ''}`.slice(0, 80)
  return (error instanceof Error ? error.message : 'stripe-replace-failed').slice(0, 240)
}

type StripeReplaceInput = { userId: string; plan: StripeOfferPlanKey; checkoutId: string; keepSubscription?: string }

/** Closes the pending row of an earlier failed run, if there is one. Never throws. */
async function resolveStripeReplacePending(db: BillingDbClient, input: StripeReplaceInput): Promise<void> {
  try {
    const { data, error } = await db.from('billing_attempts').update({
      status: 'ignored',
      provider_status: STRIPE_REPLACE_RESOLVED,
      updated_at: new Date().toISOString(),
    }).eq('provider', 'stripe').eq('attempt_key', stripeReplaceAttemptKey(input.userId, input.plan))
      .eq('provider_status', STRIPE_REPLACE_PENDING)
      .select('attempt_key')
    if (error) {
      console.warn(`${STRIPE_CANCEL_OLD_LOG} pending row not closed`, error.code ?? 'unknown')
    } else if (data?.length) {
      console.log(`${STRIPE_CANCEL_OLD_LOG} pending step done on a resent event`, JSON.stringify({
        plan: input.plan, checkout: input.checkoutId, newSubscription: input.keepSubscription ?? null,
      }))
    }
  } catch (error) {
    // The subscriptions are ended: a database that cannot take the note never fails the webhook.
    console.warn(`${STRIPE_CANCEL_OLD_LOG} pending row not closed`, error instanceof Error ? error.message.slice(0, 120) : 'unknown-error')
  }
}

/**
 * Ends the Stripe subscriptions the account paid before a USD offer, once that offer is paid: the
 * subscriptions of the customer SQL read when the checkout opened (`context.replaces.stripe`),
 * except the one the offer itself created. Each one is first marked `replaced_by`, so the
 * `customer.subscription.*` events of the cancel never reach the membership the offer just paid
 * for, then cancelled at once (no further charge; Stripe refunds nothing on its own).
 *
 * Runs after the grant and never throws. It can run any number of times for one checkout: a
 * subscription already over is skipped, one already marked is not marked again, and the offer's own
 * subscription is never touched. When any part fails it answers `failed`, logs which subscription
 * is still alive and leaves one pending row (`RAIL_STEP_FAILED`); stripe-webhook then answers
 * non-2xx, Stripe resends the event and this runs again, and the run that ends everything closes
 * the row (`RAIL_STEP_DONE`). Only a subscription stamped with this account's id is ever touched.
 */
export async function replaceStripeSubscriptions(
  stripe: StripeOfferApi,
  db: BillingDbClient,
  input: StripeReplaceInput,
): Promise<StripeReplaceResult> {
  try {
    const { data: attempt, error } = await db.from('billing_attempts')
      .select('context')
      .eq('provider', 'stripe')
      .eq('attempt_key', `checkout:${input.checkoutId}`)
      .maybeSingle()
    if (error) throw new Error(`checkout-context-read-failed:${error.code ?? 'unknown'}`)
    const customer = text(record(record(attempt?.context).replaces).stripe)
    if (!customer) return 'skipped'
    // Without the subscription this checkout created there is no telling which one to keep.
    if (!input.keepSubscription) throw new Error('new-subscription-unknown')
    const { data: subscriptions } = await stripe.subscriptions.list({ customer, status: 'all', limit: 20 })
    let result: StripeReplaceResult = 'already'
    const alive: string[] = []
    for (const sub of subscriptions) {
      // One that is set to end with its paid period still sends its end later: it is ended now too.
      if (sub.id === input.keepSubscription || STRIPE_ENDED_STATUSES.has(sub.status ?? '')) continue
      if (sub.metadata?.user_id !== input.userId) {
        console.error(`${STRIPE_CANCEL_OLD_LOG} subscription of the previous customer belongs to another account, left alone`, sub.id)
        continue
      }
      // One subscription that Stripe refuses never keeps the others alive: each one is tried.
      let step = 'mark'
      try {
        if (!stripeSubscriptionReplaced(sub)) {
          await stripe.subscriptions.update(sub.id, { metadata: { [STRIPE_REPLACED_BY]: input.keepSubscription } })
        }
        step = 'cancel'
        await stripe.subscriptions.cancel(sub.id)
        console.log(`${STRIPE_CANCEL_OLD_LOG} previous subscription ended`, JSON.stringify({ plan: input.plan, subscription: sub.id, replacedBy: input.keepSubscription }))
        result = 'done'
      } catch (stepError) {
        alive.push(sub.id)
        console.error(`${STRIPE_CANCEL_OLD_LOG} previous subscription NOT ended`, JSON.stringify({
          plan: input.plan, subscription: sub.id, replacedBy: input.keepSubscription, step, reason: replaceFailureReason(stepError),
        }))
      }
    }
    if (alive.length) throw new Error(`subscription-not-ended:${alive.join(',')}`)
    await resolveStripeReplacePending(db, input)
    return result
  } catch (error) {
    const reason = replaceFailureReason(error)
    console.error(`${STRIPE_CANCEL_OLD_LOG} step pending, the account may be charged twice until a resent event ends the previous subscription`, JSON.stringify({
      plan: input.plan, checkout: input.checkoutId, newSubscription: input.keepSubscription ?? null, reason,
    }))
    try {
      const { error: auditError } = await db.from('billing_attempts').upsert({
        provider: 'stripe',
        attempt_key: stripeReplaceAttemptKey(input.userId, input.plan),
        user_id: input.userId,
        checkout_id: input.checkoutId,
        plan: input.plan,
        status: 'error',
        provider_status: STRIPE_REPLACE_PENDING,
        event_type: 'replace-stripe',
        error: reason,
        currency: 'USD',
        updated_at: new Date().toISOString(),
      }, { onConflict: 'provider,attempt_key' })
      if (auditError) console.warn(`${STRIPE_CANCEL_OLD_LOG} pending row not saved`, auditError.code ?? 'unknown')
    } catch (auditError) {
      // The resent event is what runs the step again; the row is only where a person finds it.
      console.warn(`${STRIPE_CANCEL_OLD_LOG} pending row not saved`, auditError instanceof Error ? auditError.message.slice(0, 120) : 'unknown-error')
    }
    return 'failed'
  }
}
