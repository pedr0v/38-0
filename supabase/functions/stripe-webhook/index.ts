// Stripe webhook: one of the server-side profiles.paid writers. Asaas and AbacatePay webhooks,
// billing reconciliation, and native-store validation/webhooks also update membership; each writer
// must preserve access owned by another provider. This function verifies Stripe's signature, then
// drives Stripe's entitlement from the SUBSCRIPTION lifecycle using the service-role key (which
// bypasses RLS — that's why the client can never grant itself `paid`):
//   - checkout.session.completed     → subscription started → paid = true
//   - customer.subscription.updated  → paid = (status is active/trialing)  (covers past_due, etc.)
//   - customer.subscription.deleted  → subscription ended/canceled → paid = false
// The user_id rides on client_reference_id (session) and subscription.metadata.user_id (sub events),
// so every event maps back to the user with no extra customer→user table. The same three events also
// record whether the subscription still renews (profiles.stripe_canceled, 0186): set to end with the
// period (cancel_at_period_end, from the portal or stripe-cancel in the apps) or over.
// Deploy: `supabase functions deploy stripe-webhook --no-verify-jwt` (Stripe calls it unauthenticated;
// the signature check is the auth). In the Stripe dashboard, subscribe the endpoint to the three
// membership events above plus checkout.session.expired, checkout.session.async_payment_failed,
// invoice.payment_failed, payment_intent.payment_failed, charge.failed, charge.refunded, refund.*
// and charge.dispute.* so the admin dashboard can show failed/reversed attempts too.
// Secrets needed: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
// are auto-injected by the Edge runtime — do NOT set them yourself).
import Stripe from 'https://esm.sh/stripe@14.25.0?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { stripeAttemptStatus } from '../_shared/billingAudit.ts'
import { applyBillingEvent, recordBillingAttempt, type AttemptRow, type BillingEvent } from '../_shared/membership.ts'
import { recordReferralRefund, reverseReferralPayment, stripeCheckoutInvoiceId } from '../_shared/referralBilling.ts'
import { stripeRenewalCanceled } from '../_shared/stripeRenewal.ts'
import {
  clearProvisionalPatronUntil,
  fillStripeCheckoutDates,
  provisionalPatronUntil,
  stillPaidAtCheckout,
  STRIPE_CHECKOUT_READ,
  stripePatronUntil,
  stripeSessionTier,
  writeProvisionalPatronUntil,
} from '../_shared/stripeCheckoutTerms.ts'
import {
  PROMO_REPEAT,
  replaceStripeSubscriptions,
  STRIPE_CANCEL_OLD_LOG,
  stripeNotFound,
  stripeOfferPlanFromRequest,
  stripePromoRepeat,
  stripeSubscriptionReplaced,
} from '../_shared/stripeOffers.ts'
import { errorName } from '../_shared/errorLabel.ts'
import { withSentry } from '../_shared/sentry.ts'

const stripeSecretKey = Deno.env.get('STRIPE_SECRET_KEY')
const stripe = stripeSecretKey ? new Stripe(stripeSecretKey, { apiVersion: '2024-06-20' }) : null
const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET')
const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
)
const db = asBillingDbClient(admin)

function cents(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v / 100 : undefined
}

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined
}

function eventAt(event: Stripe.Event): string {
  return new Date(event.created * 1000).toISOString()
}

/**
 * The plan a Checkout session was sold as. create-checkout stamps a Black Friday USD offer (0188) on
 * the session; every other session is the monthly card plan, as before. The offer's row must keep its
 * plan on every event of the session: one purchase per account, the open charge and the Black 26
 * frame all read it.
 */
function sessionPlan(session: Stripe.Checkout.Session): string {
  return stripeOfferPlanFromRequest(session.metadata?.plan) ?? 'card'
}

function stripeSubscriptionPrice(sub: Stripe.Subscription | null): Stripe.Price | undefined {
  return sub?.items?.data?.[0]?.price
}

function stripePurchaseCycle(session: Stripe.Checkout.Session, sub: Stripe.Subscription | null): 'monthly' | 'annual' {
  const interval = stripeSubscriptionPrice(sub)?.recurring?.interval
  if (interval === 'year') return 'annual'
  if (interval === 'month') return 'monthly'
  const offer = stripeOfferPlanFromRequest(session.metadata?.plan)
  if (offer) return offer.includes('annual') ? 'annual' : 'monthly'
  const value = cents(session.amount_total) ?? cents(session.amount_subtotal) ?? cents(stripeSubscriptionPrice(sub)?.unit_amount)
  return value && value >= 40 ? 'annual' : 'monthly'
}

function stripePurchaseValue(session: Stripe.Checkout.Session, sub: Stripe.Subscription | null, cycle: 'monthly' | 'annual'): number {
  return cents(session.amount_total)
    ?? cents(session.amount_subtotal)
    ?? cents(stripeSubscriptionPrice(sub)?.unit_amount)
    ?? (cycle === 'annual' ? 45 : 5)
}

function stripePurchaseCurrency(session: Stripe.Checkout.Session, sub: Stripe.Subscription | null): string {
  return text(session.currency)?.toUpperCase()
    ?? text(sub?.currency)?.toUpperCase()
    ?? text(stripeSubscriptionPrice(sub)?.currency)?.toUpperCase()
    ?? 'USD'
}

async function chargeFor(id: unknown): Promise<Stripe.Charge | null> {
  const chargeId = text(id)
  if (!chargeId) return null
  if (!stripe) throw new Error('missing STRIPE_SECRET_KEY')
  try {
    return await stripe.charges.retrieve(chargeId)
  } catch (e) {
    console.warn('[stripe-webhook] charge lookup failed', chargeId, String(e))
    return null
  }
}

/**
 * Saves whether the account's Stripe renewal is off, for Minha assinatura and the account drawer. It
 * writes only while this event is still the newest Stripe event applied to the profile
 * (grant_billing_entitlement keeps stripe_event_created_at), so a late event never undoes a newer
 * state. It is display state: a failed write is logged and never fails the webhook.
 */
async function recordStripeRenewal(userId: string, canceled: boolean, eventCreated: number) {
  try {
    const { error } = await admin.from('profiles')
      .update({ stripe_canceled: canceled })
      .eq('id', userId)
      .eq('stripe_event_created_at', eventCreated)
    if (error) console.error('[stripe-webhook] renewal state not saved', error.code ?? 'unknown')
  } catch (e) {
    console.error('[stripe-webhook] renewal state not saved', String(e))
  }
}

async function recordStripeEvent(event: Stripe.Event) {
  const obj = event.data.object
  if (event.type.startsWith('checkout.session.')) {
    const s = obj as Stripe.Checkout.Session
    await recordBillingAttempt(db, 'stripe', {
      attempt_key: `checkout:${s.id}`,
      user_id: s.client_reference_id ?? (s.metadata?.user_id as string | undefined),
      email: s.customer_details?.email ?? s.customer_email ?? undefined,
      checkout_id: s.id,
      customer_id: typeof s.customer === 'string' ? s.customer : undefined,
      subscription_id: typeof s.subscription === 'string' ? s.subscription : undefined,
      status: stripeAttemptStatus(event.type, s.payment_status ?? s.status ?? undefined),
      provider_status: s.payment_status ?? s.status ?? undefined,
      event_id: event.id,
      event_type: event.type,
      amount: typeof s.amount_total === 'number' ? s.amount_total / 100 : undefined,
      currency: s.currency?.toUpperCase(),
      updated_at: eventAt(event),
      created_at: eventAt(event),
      plan: sessionPlan(s),
    })
    return
  }
  if (event.type.startsWith('customer.subscription.')) {
    const sub = obj as Stripe.Subscription
    await recordBillingAttempt(db, 'stripe', {
      attempt_key: `subscription:${sub.id}`,
      user_id: sub.metadata?.user_id,
      customer_id: typeof sub.customer === 'string' ? sub.customer : undefined,
      subscription_id: sub.id,
      status: stripeAttemptStatus(event.type, sub.status),
      provider_status: sub.status,
      event_id: event.id,
      event_type: event.type,
      currency: sub.currency?.toUpperCase(),
      updated_at: eventAt(event),
      created_at: eventAt(event),
      plan: 'card',
    })
    return
  }
  if (event.type.startsWith('payment_intent.')) {
    const pi = obj as Stripe.PaymentIntent
    await recordBillingAttempt(db, 'stripe', {
      attempt_key: `payment_intent:${pi.id}`,
      user_id: text(pi.metadata?.user_id),
      email: text(pi.receipt_email) ?? text(pi.last_payment_error?.payment_method?.billing_details?.email),
      payment_id: pi.id,
      customer_id: typeof pi.customer === 'string' ? pi.customer : undefined,
      status: stripeAttemptStatus(event.type, pi.status),
      provider_status: pi.status,
      event_id: event.id,
      event_type: event.type,
      amount: cents(pi.amount),
      currency: pi.currency?.toUpperCase(),
      error: pi.last_payment_error?.message,
      updated_at: eventAt(event),
      created_at: eventAt(event),
      plan: 'card',
    })
    return
  }
  if (event.type.startsWith('charge.')) {
    const charge = obj as Stripe.Charge
    const providerStatus = charge.refunded ? 'refunded' : charge.disputed ? 'disputed' : charge.status
    await recordBillingAttempt(db, 'stripe', {
      attempt_key: `charge:${charge.id}`,
      user_id: text(charge.metadata?.user_id),
      email: text(charge.billing_details?.email),
      payment_id: charge.id,
      customer_id: typeof charge.customer === 'string' ? charge.customer : undefined,
      status: stripeAttemptStatus(event.type, providerStatus),
      provider_status: providerStatus,
      event_id: event.id,
      event_type: event.type,
      amount: cents(charge.amount),
      currency: charge.currency?.toUpperCase(),
      error: charge.failure_message ?? charge.failure_code ?? undefined,
      updated_at: eventAt(event),
      created_at: eventAt(event),
      plan: 'card',
    })
    if (charge.refunded) await reverseReferralPayment(db, 'stripe',
      typeof charge.invoice === 'string' ? charge.invoice : typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.id, event.type)
    return
  }
  if (event.type.startsWith('refund.')) {
    const refund = obj as Stripe.Refund
    const charge = await chargeFor(refund.charge)
    await recordBillingAttempt(db, 'stripe', {
      attempt_key: `refund:${refund.id}`,
      user_id: text(refund.metadata?.user_id) ?? text(charge?.metadata?.user_id),
      email: text(charge?.billing_details?.email),
      payment_id: refund.id,
      customer_id: typeof charge?.customer === 'string' ? charge.customer : undefined,
      status: stripeAttemptStatus(event.type, refund.status),
      provider_status: refund.status,
      event_id: event.id,
      event_type: event.type,
      amount: cents(refund.amount),
      currency: refund.currency?.toUpperCase(),
      error: refund.failure_reason ?? refund.reason ?? undefined,
      updated_at: eventAt(event),
      created_at: eventAt(event),
      plan: 'card',
    })
    if (refund.status === 'succeeded' && typeof refund.amount === 'number') await recordReferralRefund(db, 'stripe',
      typeof charge?.invoice === 'string' ? charge.invoice : typeof charge?.payment_intent === 'string' ? charge.payment_intent : charge?.id,
      refund.id, refund.amount / 100, event.type)
    return
  }
  if (event.type.startsWith('charge.dispute.')) {
    const dispute = obj as Stripe.Dispute
    const charge = await chargeFor(dispute.charge)
    await recordBillingAttempt(db, 'stripe', {
      attempt_key: `dispute:${dispute.id}`,
      user_id: text(charge?.metadata?.user_id),
      email: text(charge?.billing_details?.email),
      payment_id: dispute.id,
      customer_id: typeof charge?.customer === 'string' ? charge.customer : undefined,
      status: stripeAttemptStatus(event.type, dispute.status),
      provider_status: dispute.status,
      event_id: event.id,
      event_type: event.type,
      amount: cents(dispute.amount),
      currency: dispute.currency?.toUpperCase(),
      error: dispute.reason,
      updated_at: eventAt(event),
      created_at: eventAt(event),
      plan: 'card',
    })
    if (dispute.status === 'lost' || event.type === 'charge.dispute.funds_withdrawn')
      await reverseReferralPayment(db, 'stripe', typeof charge?.invoice === 'string' ? charge.invoice : typeof charge?.payment_intent === 'string' ? charge.payment_intent : charge?.id, event.type)
    return
  }
  if (event.type.startsWith('invoice.')) {
    const invoice = obj as Stripe.Invoice
    await recordBillingAttempt(db, 'stripe', {
      attempt_key: `invoice:${invoice.id}`,
      customer_id: typeof invoice.customer === 'string' ? invoice.customer : undefined,
      subscription_id: typeof invoice.subscription === 'string' ? invoice.subscription : undefined,
      status: stripeAttemptStatus(event.type, invoice.status ?? undefined),
      provider_status: invoice.status ?? undefined,
      event_id: event.id,
      event_type: event.type,
      amount: typeof invoice.amount_due === 'number' ? invoice.amount_due / 100 : undefined,
      currency: invoice.currency?.toUpperCase(),
      updated_at: eventAt(event),
      created_at: eventAt(event),
      plan: 'card',
    })
  }
}

Deno.serve(withSentry('stripe-webhook', async (req) => {
  if (!stripe) return new Response('missing Stripe secret key', { status: 500 })
  if (!webhookSecret) return new Response('missing Stripe webhook secret', { status: 500 })
  const sig = req.headers.get('stripe-signature')
  if (!sig) return new Response('missing signature', { status: 400 })
  const body = await req.text()

  let event: Stripe.Event
  try {
    // constructEventAsync — Deno's crypto is async-only.
    event = await stripe.webhooks.constructEventAsync(body, sig, webhookSecret)
  } catch (e) {
    return new Response(`bad signature: ${e}`, { status: 400 })
  }

  // A subscription counts as "paid" only while it's active or in a trial.
  const ACTIVE = new Set(['active', 'trialing'])

  const periodEndISO = (sub: Stripe.Subscription) =>
    sub.current_period_end ? new Date(sub.current_period_end * 1000).toISOString() : null

  // Patrono by card carries its own clock. The tier rides on the subscription metadata that
  // create-checkout stamps, so every later lifecycle event still knows which tier was bought.
  const tierOf = (sub: Stripe.Subscription | null): 'member' | 'patron' =>
    sub?.metadata?.tier === 'patron' ? 'patron' : 'member'
  const patronUntilOf = (sub: Stripe.Subscription | null): string | undefined => {
    if (!sub || tierOf(sub) !== 'patron') return undefined
    const end = periodEndISO(sub)
    return end ? stripePatronUntil(Date.parse(end)) : undefined
  }

  // Set when a paid offer could not end the subscription the account paid before (0188).
  let previousSubscriptionAlive = false
  // Set when a paid checkout was granted without its subscription, whose dates are still to come.
  let subscriptionUnread = false
  try {
    let appliedBillingEvent = false
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const s = event.data.object as Stripe.Checkout.Session
        const userId = s.client_reference_id ?? (s.metadata?.user_id as string | undefined)
        if (userId) {
          // The session has the subscription id, not its period end — fetch it for the renewal date.
          const subscriptionId = typeof s.subscription === 'string' ? s.subscription : undefined
          let sub: Stripe.Subscription | null = null
          if (subscriptionId) {
            try {
              sub = await stripe.subscriptions.retrieve(subscriptionId, STRIPE_CHECKOUT_READ)
            } catch (e) {
              console.warn('[stripe-webhook] subscription lookup failed after completed checkout; granting on payment proof', subscriptionId, String(e))
              // Stripe answers that it does not exist: resending the event would never find it.
              if (stripeNotFound(e)) console.error('[stripe-webhook] subscription of a paid checkout does not exist; renewal date left empty, check by hand', event.id, subscriptionId)
              else subscriptionUnread = true
            }
          } else {
            console.error('[stripe-webhook] paid checkout without a subscription id; renewal date left empty, check by hand', event.id, s.id)
          }
          let paymentIntentId = typeof s.payment_intent === 'string' ? s.payment_intent : undefined
          // latest_invoice is mutable: a replay after renewal must still point at this checkout.
          const invoiceId = stripeCheckoutInvoiceId(s)
          if (!paymentIntentId && invoiceId) {
            try {
              const invoice = await stripe.invoices.retrieve(invoiceId, undefined, STRIPE_CHECKOUT_READ)
              paymentIntentId = typeof invoice.payment_intent === 'string' ? invoice.payment_intent : undefined
            } catch (error) { console.warn('[stripe-webhook] invoice lookup failed for referral payment mapping', invoiceId, String(error)) }
          }
          // A completed checkout session IS Stripe's proof of payment. Deny membership here only on
          // explicit negative proof from the subscription itself; anything indeterminate (missing
          // subscription id, failed retrieve, transient `incomplete`/`past_due` right after the
          // checkout) still grants, because storing paid=false also stamps stripe_event_created_at
          // and there is no stripe-reconcile job to repair a wrongly denied checkout. A genuinely
          // dead subscription is still revoked by customer.subscription.updated/deleted afterwards.
          const NEGATIVE = new Set(['canceled', 'incomplete_expired', 'unpaid'])
          const paid = !(sub && NEGATIVE.has(sub.status))
          const cycle = stripePurchaseCycle(s, sub)
          // A Black Friday USD offer (0188). A second paid charge of one offer still becomes access;
          // its audit row says so, to be refunded by hand.
          const usdOfferPlan = stripeOfferPlanFromRequest(s.metadata?.plan)
          const promoRepeat = !!usdOfferPlan && paid
            && await stripePromoRepeat(db, { userId, plan: usdOfferPlan, checkoutId: s.id })
          const tier = sub ? tierOf(sub) : await stripeSessionTier(db, s)
          const renewsAt = sub ? periodEndISO(sub) : null
          const provisional = provisionalPatronUntil(s, event.created)
          const patronUntil = patronUntilOf(sub)
          const grant: BillingEvent = {
            provider: 'stripe',
            grantKey: event.id,
            eventId: event.id,
            eventType: event.type,
            userId,
            paid,
            tier,
            expiresAt: renewsAt,
            providerPatch: {
              stripe_event_created_at: event.created,
              stripe_customer_id: typeof s.customer === 'string' ? s.customer : undefined,
              _membership_patron_until: patronUntil,
            },
            audit: {
              attempt_key: `checkout:${s.id}`,
              user_id: userId,
              email: s.customer_details?.email ?? s.customer_email ?? undefined,
              checkout_id: s.id,
              payment_id: paymentIntentId,
              invoice_id: invoiceId,
              customer_id: typeof s.customer === 'string' ? s.customer : undefined,
              subscription_id: subscriptionId,
              status: stripeAttemptStatus(event.type, s.payment_status ?? s.status ?? undefined),
              provider_status: s.payment_status ?? s.status ?? undefined,
              event_id: event.id,
              event_type: event.type,
              amount: typeof s.amount_total === 'number' ? s.amount_total / 100 : undefined,
              currency: s.currency?.toUpperCase(),
              updated_at: eventAt(event),
              created_at: eventAt(event),
              plan: sessionPlan(s),
              error: promoRepeat ? PROMO_REPEAT : undefined,
            } as AttemptRow,
            ga4: {
              userId,
              provider: 'stripe',
              method: 'card',
              cycle,
              value: stripePurchaseValue(s, sub, cycle),
              currency: stripePurchaseCurrency(s, sub),
              transactionId: subscriptionId ?? s.id,
            },
          }
          const result = await applyBillingEvent(db, grant)
          if (!sub) {
            // On a resend too, in case this write failed the first time.
            if (tier === 'patron') await writeProvisionalPatronUntil(db, { userId, eventCreated: event.created, provisional })
          } else if (result === 'duplicate' && !stripeSubscriptionReplaced(sub)) {
            // A resent event: SQL applied it the first time, maybe before the subscription could be read.
            if (paid) {
              await fillStripeCheckoutDates(db, { userId, eventCreated: event.created, renewsAt, patronUntil })
            } else {
              if (await stillPaidAtCheckout(db, userId, event.created)) {
                // The subscription was already over: its own key takes back what the first delivery gave.
                // The days of a Pix paid meanwhile stay (0273), and a renewal date from anywhere else
                // leaves the access as it is (0272).
                const ended = await applyBillingEvent(db, {
                  ...grant,
                  grantKey: `${event.id}:ended`,
                  expiresAt: null,
                  providerPatch: { ...grant.providerPatch, _stripe_unless_renewing: true },
                  ga4: undefined,
                })
                if (ended === 'duplicate') console.warn('[stripe-webhook] checkout already over; the access it finds was kept', s.id)
              }
              // After the grant, which reports the tier the account had. Outside the condition, so a
              // resend still clears the date when this write failed.
              await clearProvisionalPatronUntil(db, { userId, eventCreated: event.created, provisional })
            }
          }
          // A new checkout's subscription renews unless Stripe already says otherwise.
          await recordStripeRenewal(userId, sub ? stripeRenewalCanceled(sub) : false, event.created)
          // The offer replaces the Stripe subscription the account paid before: it ends now, so the
          // account never pays twice. After the grant, which stays whatever happens here.
          if (usdOfferPlan && paid) {
            const replaced = await replaceStripeSubscriptions(stripe, db, {
              userId, plan: usdOfferPlan, checkoutId: s.id, keepSubscription: subscriptionId,
            })
            previousSubscriptionAlive = replaced === 'failed'
          }
          appliedBillingEvent = true
        }
        break
      }
      case 'customer.subscription.updated': {
        const sub = event.data.object as Stripe.Subscription
        const userId = sub.metadata?.user_id
        if (userId) {
          // Re-query current provider state so a delayed active payload cannot resurrect a canceled
          // subscription even before the database event-order guard runs.
          let current = sub
          try {
            current = await stripe.subscriptions.retrieve(sub.id)
          } catch (error) {
            console.warn('[stripe-webhook] subscription not re-read; the signed event payload applies', sub.id, errorName(error))
          }
          // A subscription a paid Black Friday offer replaced (0188): its last events say nothing about
          // the membership, which the offer's own subscription now carries. Audit row only.
          if (stripeSubscriptionReplaced(sub) || stripeSubscriptionReplaced(current)) {
            console.log('[stripe-webhook] event of a replaced subscription recorded, not applied', sub.id, event.type)
            break
          }
          // PostHog only: a moved billing period on an active subscription is a renewal payment.
          const previous = (event.data as { previous_attributes?: Record<string, unknown> }).previous_attributes
          const periodRolled = ACTIVE.has(current.status) && typeof previous?.current_period_end === 'number'
          await applyBillingEvent(db, {
            provider: 'stripe',
            grantKey: event.id,
            eventId: event.id,
            eventType: event.type,
            userId,
            paid: ACTIVE.has(current.status),
            tier: tierOf(current),
            expiresAt: periodEndISO(current),
            providerPatch: {
              stripe_event_created_at: event.created,
              stripe_customer_id: typeof current.customer === 'string' ? current.customer : undefined,
              _membership_patron_until: ACTIVE.has(current.status) ? patronUntilOf(current) : undefined,
            },
            audit: {
              attempt_key: `subscription:${sub.id}`,
              user_id: userId,
              customer_id: typeof sub.customer === 'string' ? sub.customer : undefined,
              subscription_id: sub.id,
              status: stripeAttemptStatus(event.type, sub.status),
              provider_status: sub.status,
              event_id: event.id,
              event_type: event.type,
              currency: sub.currency?.toUpperCase(),
              updated_at: eventAt(event),
              created_at: eventAt(event),
              plan: 'card',
            },
            analytics: periodRolled
              ? {
                  renewal: true,
                  paymentKey: `${sub.id}:${current.current_period_end}`,
                  // The new period's start is fixed for this payment, whichever event reports it.
                  occurredAt: current.current_period_start,
                  cycle: stripeSubscriptionPrice(current)?.recurring?.interval === 'year' ? 'annual'
                    : stripeSubscriptionPrice(current)?.recurring?.interval === 'month' ? 'monthly' : undefined,
                  amount: cents(stripeSubscriptionPrice(current)?.unit_amount),
                  currency: text(current.currency)?.toUpperCase() ?? text(stripeSubscriptionPrice(current)?.currency)?.toUpperCase(),
                }
              : undefined,
          })
          // Canceled in the portal or by stripe-cancel, or resumed in the portal: the re-queried state.
          await recordStripeRenewal(userId, stripeRenewalCanceled(current), event.created)
          appliedBillingEvent = true
        }
        break
      }
      case 'customer.subscription.deleted': {
        const sub = event.data.object as Stripe.Subscription
        const userId = sub.metadata?.user_id
        // The end of a subscription a paid Black Friday offer replaced (0188) is not the end of the
        // membership: the offer's own subscription carries it. Audit row only.
        if (userId && stripeSubscriptionReplaced(sub)) {
          console.log('[stripe-webhook] event of a replaced subscription recorded, not applied', sub.id, event.type)
          break
        }
        if (userId) {
          await applyBillingEvent(db, {
            provider: 'stripe',
            grantKey: event.id,
            eventId: event.id,
            eventType: event.type,
            userId,
            paid: false,
            expiresAt: null,
            providerPatch: {
              stripe_event_created_at: event.created,
              stripe_customer_id: typeof sub.customer === 'string' ? sub.customer : undefined,
            },
            audit: {
              attempt_key: `subscription:${sub.id}`,
              user_id: userId,
              customer_id: typeof sub.customer === 'string' ? sub.customer : undefined,
              subscription_id: sub.id,
              status: stripeAttemptStatus(event.type, sub.status),
              provider_status: sub.status,
              event_id: event.id,
              event_type: event.type,
              currency: sub.currency?.toUpperCase(),
              updated_at: eventAt(event),
              created_at: eventAt(event),
              plan: 'card',
            },
          })
          // An ended subscription never renews.
          await recordStripeRenewal(userId, stripeRenewalCanceled(sub), event.created)
          appliedBillingEvent = true
        }
        break
      }
    }
    if (!appliedBillingEvent) await recordStripeEvent(event)
  } catch (e) {
    return new Response(`db error: ${e}`, { status: 500 })
  }
  if (previousSubscriptionAlive) {
    // Nothing else runs that step again (Stripe has no reconcile job here), so Stripe is asked to
    // resend this event: it retries a non-2xx answer for up to three days. The resent event grants
    // nothing twice (the grant key is the event id) and ends only what is still alive.
    console.error(`${STRIPE_CANCEL_OLD_LOG} answering 503 so Stripe resends the event`, event.id)
    if (subscriptionUnread) console.error('[stripe-webhook] the resent event also reads the subscription of the new checkout', event.id)
    return new Response('previous subscription not ended yet; resend', { status: 503 })
  }
  if (subscriptionUnread) {
    console.error('[stripe-webhook] access granted without the subscription; answering 503 so Stripe resends the event', event.id)
    return new Response('subscription not read yet; resend', { status: 503 })
  }
  return new Response('ok', { status: 200 })
}))
