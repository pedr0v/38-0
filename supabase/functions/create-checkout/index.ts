// Stripe Checkout session creator. Called by the client (src/billing.ts) with the user's JWT.
// Identifies the user, creates a SUBSCRIPTION Checkout session for the given price, and returns
// its URL. The user_id is stamped on both the session (client_reference_id) and the subscription
// (subscription_data.metadata) so the webhook can map every lifecycle event back to the user.
// Deploy: `supabase functions deploy create-checkout`.
// Secrets needed (supabase secrets set ...): STRIPE_SECRET_KEY; STRIPE_PATRON_PRICE_BRL / _USD for Patrono.
// The Black Friday USD offers (0188) need no id of their own: `_shared/stripeOffers.ts` finds or creates
// the yearly prices and the once-only coupons from the amounts SQL answers.
import Stripe from 'https://esm.sh/stripe@14.25.0?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  asBillingDbClient,
  brazilCheckoutMarket,
  expectedStripePatronPrice,
  expectedStripePriceForOrigin,
  isExpectedStripePrice,
  safeCheckoutOrigin,
} from '../_shared/billing.ts'
import { recordBillingAttempt } from '../_shared/membership.ts'
import { brPlanOffer } from '../_shared/brPlans.ts'
import { checkoutIneligibility } from '../_shared/checkoutEligibility.ts'
import {
  expireStripeOfferSession,
  resolveStripeOfferCoupon,
  resolveStripeOfferPrice,
  settleStripeOfferCharge,
  STRIPE_OFFER_SESSION_MS,
  StripeOfferMismatch,
  stripeOfferPlanFromRequest,
  stripeOfferQuoteOf,
  type StripeOfferPlanKey,
} from '../_shared/stripeOffers.ts'
import { withSentry } from '../_shared/sentry.ts'

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-06-20' })

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// `membership_usd_offer` and `record_usd_offer_checkout` raise these as their message. Each one is a
// caller or window state, not a server fault, so the client gets the reason and no checkout stays open.
const OFFER_CONFLICT_CODES = new Set([
  'billing-plan-unknown',
  'billing-plan-not-eligible',
  'billing-promo-closed',
  'billing-promo-sold-out',
  'billing-promo-already-used',
  'billing-promo-pending',
  'billing-store-subscription-active',
])

Deno.serve(withSentry('create-checkout', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    // The anon client scoped to the caller's JWT resolves who they are.
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)

    const { price, origin, plan, billingCountry } = await req.json()
    // Black Friday in US dollars (0188): priced, dated and gated by the server, outside Brazil only.
    const usdOfferPlan = stripeOfferPlanFromRequest(plan)
    if (usdOfferPlan) {
      const offerOrigin = safeCheckoutOrigin(origin)
      if (!offerOrigin) return json({ error: 'invalid-origin' }, 400)
      return await openUsdOfferCheckout({
        plan: usdOfferPlan, user: { id: user.id, email: user.email }, origin: offerOrigin, billingCountry, clientPrice: price,
      })
    }
    // The BRL Black Friday plans and the annual Patrono plan sell only on the Brazilian rails
    // (asaas-checkout, woovi-checkout), which price them on the server. Stripe never carries them.
    if (typeof plan === 'string' && brPlanOffer(plan)) {
      console.warn('[create-checkout] web-only offer plan refused')
      return json({ error: 'billing-plan-not-eligible' }, 409)
    }
    if (billingCountry !== undefined && plan !== 'card' && plan !== 'patron-card') {
      console.warn('[create-checkout] unsupported plan')
      return json({ error: 'invalid-plan' }, 400)
    }
    const safeOrigin = safeCheckoutOrigin(origin)
    if (!safeOrigin) return json({ error: 'invalid-origin' }, 400)
    if (typeof price !== 'string' || !price) return json({ error: 'missing price' }, 400)

    // Patrono by card is one extra Stripe price. Every other plan keeps the member price.
    const patron = plan === 'patron-card'
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    // A member who pays in the App Store or Google Play buys no plan here while that store
    // subscription renews: the store would keep charging next to it (0184).
    const refusal = await checkoutIneligibility(asBillingDbClient(admin), user.id, patron ? 'patron-card' : 'card', 'create-checkout')
    if (refusal) {
      console.warn('[create-checkout] plan refused', refusal)
      return json({ error: refusal }, 409)
    }
    const expected = patron
      ? expectedStripePatronPrice(safeOrigin, {
          brl: Deno.env.get('STRIPE_PATRON_PRICE_BRL'),
          usd: Deno.env.get('STRIPE_PATRON_PRICE_USD'),
        }, billingCountry)
      : expectedStripePriceForOrigin(safeOrigin, billingCountry)
    if (!expected) return json({ error: 'billing-patron-not-configured' }, 503)

    const stripePrice = await stripe.prices.retrieve(price)
    if (!isExpectedStripePrice(stripePrice, expected)) {
      return json({ error: 'invalid-price' }, 400)
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      // Force card so Checkout always has a valid method (Apple Pay / Google Pay / Link ride on top
      // of card automatically). Without this, automatic methods can resolve to none for the currency.
      payment_method_types: ['card'],
      // Show the "Add promotion code" field in Checkout so customers can enter a coupon code.
      allow_promotion_codes: true,
      line_items: [{ price: stripePrice.id, quantity: 1 }],
      success_url: `${safeOrigin}/?paid=1`,
      cancel_url: `${safeOrigin}/?paid=0`,
      client_reference_id: user.id,
      // The session names the tier too: stripe-webhook grants from it when the subscription cannot be read.
      metadata: { user_id: user.id, tier: patron ? 'patron' : 'member' },
      // Stamp the user on the subscription itself so customer.subscription.* events can map back.
      subscription_data: { metadata: { user_id: user.id, tier: patron ? 'patron' : 'member' } },
    })
    await recordBillingAttempt(asBillingDbClient(admin), 'stripe', {
      attempt_key: `checkout:${session.id}`,
      status: 'started',
      user_id: user.id,
      email: user.email,
      checkout_id: session.id,
      provider_status: session.status ?? 'created',
      amount: stripePrice.unit_amount ? stripePrice.unit_amount / 100 : undefined,
      currency: stripePrice.currency?.toUpperCase(),
      plan: patron ? 'patron-card' : 'card',
      tier: patron ? 'patron' : 'member',
    })
    return json({ url: session.url })
  } catch (e) {
    console.error('[create-checkout] failed', String(e))
    return json({ error: String(e) }, 400)
  }
}))

/**
 * Black Friday in US dollars (0188): Membro anual, Patrono anual and the Membro -> Patrono upgrade,
 * outside Brazil only. The client named the plan and nothing else. SQL answers who may buy it and
 * the two amounts (first period, renewal); the Stripe price and the once-only coupon are found (or
 * created the first time) from those amounts and checked against them, and the session Stripe
 * returns must total the first-period amount, or it is expired again.
 */
async function openUsdOfferCheckout(input: {
  plan: StripeOfferPlanKey
  user: { id: string; email?: string }
  origin: string
  billingCountry: unknown
  clientPrice: unknown
}): Promise<Response> {
  const { plan, user, origin } = input
  // Brazil buys the same offers in reais on its own rails (asaas-checkout, woovi-checkout). The
  // country is required here: a client that does not know it gets no USD offer.
  if (input.billingCountry === undefined || brazilCheckoutMarket(origin, input.billingCountry)) {
    console.warn('[create-checkout] usd offer refused outside its market')
    return json({ error: 'billing-plan-not-eligible' }, 409)
  }
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const db = asBillingDbClient(admin)
  const { data: offer, error: offerError } = await admin.rpc('membership_usd_offer', { p_user_id: user.id, p_plan: plan })
  if (offerError) {
    const reason = (offerError.message ?? '').trim()
    if (OFFER_CONFLICT_CODES.has(reason)) {
      console.warn('[create-checkout] usd offer refused', reason)
      return json({ error: reason }, 409)
    }
    // No price without the database: unlike the store check of the monthly plans, this one fails closed.
    console.error('[create-checkout] usd offer check failed', offerError.code ?? 'unknown', reason.slice(0, 80))
    return json({ error: 'billing-offer-check-failed' }, 503)
  }
  const quote = stripeOfferQuoteOf(offer, plan)
  if (!quote) {
    console.error('[create-checkout] usd offer answer is not a price', plan)
    return json({ error: 'billing-promo-misconfigured' }, 503)
  }

  // One open charge per account and offer (0178): reuse this plan's session while it has time,
  // expire an older one, and wait for a charge opened on the Brazilian rails.
  const settled = await settleStripeOfferCharge(stripe, db, { userId: user.id, plan, open: quote.open })
  if (settled.kind === 'reuse') {
    console.log('[create-checkout] usd offer session reused', plan)
    return json({ url: settled.url })
  }
  if (settled.kind === 'refuse') {
    console.warn('[create-checkout] usd offer has an open charge', plan)
    return json({ error: 'billing-promo-pending' }, 409)
  }

  let price: Awaited<ReturnType<typeof resolveStripeOfferPrice>>
  let coupon: Awaited<ReturnType<typeof resolveStripeOfferCoupon>>
  try {
    price = await resolveStripeOfferPrice(stripe, quote, { patronMonthlyPriceUsd: Deno.env.get('STRIPE_PATRON_PRICE_USD') })
    coupon = await resolveStripeOfferCoupon(stripe, quote)
  } catch (error) {
    // Stripe holds another price or coupon than the offer's, or could not be asked: no sale either way.
    const reason = error instanceof StripeOfferMismatch
      ? error.reason
      : `stripe-${String((error as { code?: unknown } | null)?.code ?? 'error').slice(0, 60)}`
    console.error('[create-checkout] usd offer price not confirmed', plan, reason)
    return json({ error: 'billing-promo-misconfigured' }, 503)
  }
  // The client sends no price for an offer. One that names another price is not this offer.
  if (input.clientPrice !== undefined && input.clientPrice !== price.id) {
    console.warn('[create-checkout] usd offer with a foreign price refused')
    return json({ error: 'invalid-price' }, 400)
  }

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{ price: price.id, quantity: 1 }],
    // The first invoice only (the coupon is `duration: once`): every renewal bills the full price.
    // A session with a discount takes no promotion code, so nothing stacks on the offer.
    discounts: [{ coupon: coupon.id }],
    expires_at: Math.floor((Date.now() + STRIPE_OFFER_SESSION_MS) / 1000),
    success_url: `${origin}/?paid=1`,
    cancel_url: `${origin}/?paid=0`,
    client_reference_id: user.id,
    // The plan rides on the session (the webhook records the purchase under it) and on the subscription.
    metadata: { user_id: user.id, plan },
    subscription_data: { metadata: { user_id: user.id, tier: quote.tier, plan } },
  })
  // What Stripe will charge now must be the first-period amount SQL answered.
  if (typeof session.amount_total === 'number' && session.amount_total !== quote.amountCents) {
    console.error('[create-checkout] usd offer session total differs from the offer', plan, session.amount_total, quote.amountCents)
    await expireStripeOfferSession(stripe, session.id)
    return json({ error: 'billing-promo-misconfigured' }, 503)
  }
  // Recorded under the per-account lock of the offer. When another charge of it opened meanwhile (two
  // checkouts at once) or the offer was paid, the session is expired again.
  const { error: recordError } = await admin.rpc('record_usd_offer_checkout', {
    p_user_id: user.id,
    p_plan: plan,
    p_checkout_id: session.id,
    p_email: user.email ?? null,
    p_checkout_url: session.url ?? null,
    p_replaces: quote.replacesCustomer ? { stripe: quote.replacesCustomer } : null,
  })
  if (recordError) {
    const reason = (recordError.message ?? '').trim()
    const expired = await expireStripeOfferSession(stripe, session.id)
    console.warn('[create-checkout] usd offer session not recorded', reason.slice(0, 80), expired ? 'expired' : 'still-open')
    if (OFFER_CONFLICT_CODES.has(reason)) return json({ error: reason }, 409)
    return json({ error: 'checkout-link-not-saved' }, 500)
  }
  if (!session.url) return json({ error: 'no-checkout-url' }, 400)
  return json({ url: session.url })
}
