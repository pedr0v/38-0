// AbacatePay webhook: the only unprompted place membership is granted. The endpoint validates the
// URL secret plus the raw-body HMAC, records every relevant attempt, then grants only on confirmed
// checkout/subscription events.
//
// Deploy: `supabase functions deploy abacatepay-webhook --no-verify-jwt`.
// Secrets needed: ABACATEPAY_WEBHOOK_SECRET and ABACATEPAY_HMAC_KEY.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { abacatepayFallbackGrantKey, abacatepayGrantKey, asBillingDbClient } from '../_shared/billing.ts'
import { abacatepayAttemptStatus } from '../_shared/billingAudit.ts'
import { brAccessPeriodMs, brVisiblePeriodMs } from '../_shared/brPlans.ts'
import { applyBillingEvent, recordBillingAttempt, resolveBillingPlan, resolveBillingUser, type AttemptRow } from '../_shared/membership.ts'
import { reverseReferralPayment } from '../_shared/referralBilling.ts'
import { withSentry } from '../_shared/sentry.ts'

const WEBHOOK_SECRET = Deno.env.get('ABACATEPAY_WEBHOOK_SECRET')
const HMAC_KEY = Deno.env.get('ABACATEPAY_HMAC_KEY')
const GRANT_EVENTS = new Set(['checkout.completed', 'subscription.completed', 'subscription.renewed'])
const CANCEL_EVENTS = new Set(['subscription.cancelled'])

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
const db = asBillingDbClient(admin)

type Row = Record<string, unknown>

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined
}

function record(v: unknown): Row {
  return v && typeof v === 'object' ? v as Row : {}
}

function amountFromCents(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v / 100 : undefined
}

function providerTime(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string') continue
    const date = Date.parse(value)
    if (Number.isFinite(date)) return new Date(date).toISOString()
  }
  return undefined
}

async function hmacBase64(rawBody: string, keyText: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(keyText),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody))
  let bin = ''
  for (const byte of new Uint8Array(sig)) bin += String.fromCharCode(byte)
  return btoa(bin)
}

function timingSafeEqual(a: string, b: string): boolean {
  const aa = new TextEncoder().encode(a)
  const bb = new TextEncoder().encode(b)
  if (aa.length !== bb.length) return false
  let diff = 0
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i]
  return diff === 0
}

async function verifySignature(rawBody: string, signature: string | null, hmacKey: string): Promise<boolean> {
  if (!signature) return false
  const expected = await hmacBase64(rawBody, hmacKey)
  return timingSafeEqual(expected, signature)
}

Deno.serve(withSentry('abacatepay-webhook', async (req) => {
  if (!WEBHOOK_SECRET) return new Response('missing webhook secret', { status: 500 })
  if (!HMAC_KEY) return new Response('missing webhook HMAC key', { status: 500 })
  if (!timingSafeEqual(new URL(req.url).searchParams.get('webhookSecret') ?? '', WEBHOOK_SECRET)) {
    return new Response('bad secret', { status: 401 })
  }

  const rawBody = await req.text()
  if (!await verifySignature(rawBody, req.headers.get('x-webhook-signature'), HMAC_KEY)) {
    return new Response('bad signature', { status: 401 })
  }

  const body = record(JSON.parse(rawBody))
  const event = text(body.event) ?? ''
  const data = record(body.data)
  const checkout = record(data.checkout)
  const payment = record(data.payment)
  const subscription = record(data.subscription)
  const customer = record(data.customer)
  const metadata = { ...record(subscription.metadata), ...record(payment.metadata), ...record(checkout.metadata) }
  const checkoutId = text(checkout.id) ?? (text(data.id)?.startsWith('bill_') ? text(data.id) : undefined)
  const paymentId = text(payment.id)
  const subscriptionId = text(subscription.id)
  const customerId = text(customer.id) ?? text(checkout.customerId) ?? text(subscription.customerId)
  const externalId = text(checkout.externalId) ?? text(payment.externalId) ?? text(subscription.externalId)
  const providerStatus = text(payment.status) ?? text(checkout.status) ?? text(subscription.status)
  // Only a charge/paid checkout amount is usable for referral revenue. Subscription.amount can be
  // a catalog amount before discounts and must never become a commission basis.
  const amount = amountFromCents(payment.amount) ?? (event === 'checkout.completed' ? amountFromCents(checkout.amount) : undefined)
  const paidAt = providerTime(payment.paidAt, payment.completedAt, checkout.paidAt, checkout.completedAt, data.paidAt, body.createdAt)
  const attemptKey = checkoutId
    ? `checkout:${checkoutId}`
    : paymentId
      ? `payment:${paymentId}`
      : subscriptionId
        ? `subscription:${subscriptionId}`
        : `event:${text(body.id) ?? crypto.randomUUID()}`

  console.log('[abacatepay-webhook]', event, JSON.stringify({
    checkout: checkoutId,
    payment: paymentId,
    subscription: subscriptionId,
    customer: customerId,
    status: providerStatus,
  }))

  let userId: string | undefined
  const plan = await resolveBillingPlan(db, 'abacatepay', { metadata, checkoutId, paymentId, subscriptionId, customerId, amount })
  try {
    userId = await resolveBillingUser(db, 'abacatepay', {
      metadata,
      externalId,
      checkoutId,
      paymentId,
      subscriptionId,
      customerId,
    })
  } catch (e) {
    console.warn('[abacatepay-webhook] billing user lookup failed', String(e))
  }
  const audit = {
    attempt_key: attemptKey,
    user_id: userId,
    checkout_id: checkoutId,
    payment_id: paymentId,
    customer_id: customerId,
    subscription_id: subscriptionId,
    plan: plan.key,
    status: abacatepayAttemptStatus(event, providerStatus),
    provider_status: providerStatus,
    event_id: text(body.id),
    event_type: event,
    amount,
    currency: 'BRL',
    created_at: paidAt,
  } as AttemptRow

  try {
    if (CANCEL_EVENTS.has(event)) {
      if (userId) {
        await applyBillingEvent(db, {
          provider: 'abacatepay',
          grantKey: attemptKey,
          eventId: text(body.id),
          eventType: event,
          userId,
          paid: false,
          providerPatch: {
            abacatepay_canceled: true,
            abacatepay_subscription_id: subscriptionId,
          },
          audit,
        })
      } else await recordBillingAttempt(db, 'abacatepay', audit)
      return new Response('ok', { status: 200 })
    }

    if (!GRANT_EVENTS.has(event)) {
      await recordBillingAttempt(db, 'abacatepay', audit)
      if (['checkout.refunded', 'checkout.disputed', 'checkout.lost', 'transparent.disputed', 'transparent.lost'].includes(event))
        await reverseReferralPayment(db, 'abacatepay', paymentId ?? checkoutId, event)
      return new Response('ignored', { status: 200 })
    }
    if (!userId) {
      await recordBillingAttempt(db, 'abacatepay', audit)
      console.warn('[abacatepay-webhook] no user for grant', JSON.stringify({ event, checkoutId, paymentId, subscriptionId, customerId, externalId }))
      return new Response('no user', { status: 200 })
    }
    let grantKey = abacatepayGrantKey({
      event,
      checkoutId,
      paymentId,
      subscriptionId,
      eventId: text(body.id),
      updatedAt: text(subscription.updatedAt) ?? text(payment.updatedAt),
    })
    if (!grantKey) {
      // A paid event with no stable id must still be credited (fail-open for the payer). The
      // deterministic digest keeps redeliveries of the same payload idempotent — never random.
      grantKey = await abacatepayFallbackGrantKey({
        event,
        checkoutId,
        paymentId,
        subscriptionId,
        customerId,
        externalId,
        amount,
        paidAt: text(payment.updatedAt) ?? text(checkout.updatedAt) ?? text(subscription.updatedAt),
        nextBilling: text(subscription.nextBilling),
      })
      console.warn('[abacatepay-webhook] event has no stable grant id; using deterministic digest key', JSON.stringify({ event, subscriptionId, customerId, grantKey }))
    }
    const paidAt = text(payment.updatedAt) ?? text(checkout.updatedAt) ?? text(subscription.updatedAt)
    const paidAtMs = paidAt ? new Date(paidAt).getTime() : Date.now()
    const renewsAt = new Date((Number.isFinite(paidAtMs) ? paidAtMs : Date.now()) + brVisiblePeriodMs(plan)).toISOString()
    const result = await applyBillingEvent(db, {
      provider: 'abacatepay',
      userId,
      grantKey,
      eventId: text(body.id),
      eventType: event,
      paid: true,
      referralEligible: !!paidAt && event !== 'subscription.renewed',
      plan: { accessMs: brAccessPeriodMs(plan), renewsAt },
      providerPatch: {
        abacatepay_checkout_id: checkoutId,
        abacatepay_subscription_id: subscriptionId,
        abacatepay_customer_id: customerId,
        abacatepay_canceled: 'false',
      },
      audit,
      ga4: event === 'subscription.renewed' ? undefined : {
        userId,
        provider: 'abacatepay',
        method: plan.method,
        cycle: plan.cycle,
        value: amount ?? plan.amount,
        currency: 'BRL',
        transactionId: paymentId ?? checkoutId ?? subscriptionId ?? grantKey,
      },
    })
    if (result === 'duplicate') console.log('[abacatepay-webhook] duplicate grant ignored', JSON.stringify({ grantKey, event }))
  } catch (e) {
    return new Response(`db error: ${e}`, { status: 500 })
  }
  return new Response('ok', { status: 200 })
}))
