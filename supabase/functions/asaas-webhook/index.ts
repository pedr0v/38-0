// Asaas confirms payments through this authenticated webhook.
// Each payment ID grants access once. Renewals can retain the original checkout ID.
// Checkout events use the initial payment when the provider lookup succeeds.
// The checkout grant remains a fallback when the provider lookup fails.
// Deploy asaas-webhook with --no-verify-jwt. The provider sends asaas-access-token.
//
// Asaas sends the events one at a time and interrupts the whole queue after 15 failed answers in a
// row (any answer but success, or none within 10 s). So an event that cannot be processed is never
// failed forever: a body that is not an event, or a checkout with no id, is recorded and answered;
// a failure of the grant is retried while the event is young and then recorded as an error and
// answered (`_shared/asaasWebhookQueue.ts`); and the calls to Asaas made here stop in time.
import { applyAsaasPayment, asaasPaid, firstAsaasPayment, listAsaasPayments } from '../_shared/asaasPayments.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { asaasAttemptStatus, asaasPaymentStatus } from '../_shared/billingAudit.ts'
import { brAccessPeriodMs, brVisiblePeriodMs, type BrCheckoutPlan } from '../_shared/brPlans.ts'
import { applyBillingEvent, recordBillingAttempt, resolveBillingPlan, resolveBillingUser, type AttemptRow } from '../_shared/membership.ts'
import { memberTrialDepsFromEnv, startCardTrial, trialOf } from '../_shared/memberTrial.ts'
import { timingSafeEqual } from '../_shared/webhookSecret.ts'
import { reverseReferralPayment } from '../_shared/referralBilling.ts'
import { asaasEventPastRetryWindow, boundedFetch } from '../_shared/asaasWebhookQueue.ts'

const WEBHOOK_TOKEN = Deno.env.get('ASAAS_WEBHOOK_TOKEN')
const ASAAS_KEY = Deno.env.get('ASAAS_API_KEY')
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
const db = asBillingDbClient(admin)

const PAYMENT_GRANTS = new Set(['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'])
const CHECKOUT_GRANTS = new Set(['CHECKOUT_PAID'])
// Asaas waits 10 s for the answer. What this function asks of Asaas (the payment lists, the reads of
// a trial start) ends by this many ms after the request arrived, and each list page waits 4 s at most:
// a lookup that does not answer in time falls back as a failed one does.
const ASAAS_CALLS_BUDGET_MS = 7_000
const ASAAS_LIST_PAGE_MS = 4_000

type AsaasObject = Record<string, unknown>

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined
}

function amount(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

Deno.serve(async (req) => {
  const deadline = Date.now() + ASAAS_CALLS_BUDGET_MS
  // Auth: the token we configured on the Asaas webhook arrives in this header. Both refusals stay
  // refusals (a request without the token is not from Asaas), and both are logged: if the token
  // configured at Asaas and this one ever differ, every event fails and Asaas interrupts the queue.
  if (!WEBHOOK_TOKEN) {
    console.error('[asaas-webhook] refused: ASAAS_WEBHOOK_TOKEN is not set')
    return new Response('missing webhook token', { status: 500 })
  }
  const presented = req.headers.get('asaas-access-token')
  if (!timingSafeEqual(presented ?? '', WEBHOOK_TOKEN)) {
    console.error('[asaas-webhook] refused: bad token', JSON.stringify({ tokenHeader: presented === null ? 'absent' : 'present' }))
    return new Response('bad token', { status: 401 })
  }

  const body: { id?: string; event?: string; dateCreated?: string; payment?: AsaasObject; checkout?: AsaasObject } | null =
    await req.json().then((value) => value && typeof value === 'object' && !Array.isArray(value) ? value : null).catch(() => null)
  // Sent again, the same body fails the same way: answered, so it does not hold the queue.
  if (!body) {
    console.error('[asaas-webhook] body is not an event; answered so the queue goes on')
    return new Response('ignored: bad body', { status: 200 })
  }

  const event = body.event ?? ''
  const p = body.payment
  const c = body.checkout
  // Log every payload so we can see how the payment maps back to a user when debugging.
  console.log('[asaas-webhook]', event, JSON.stringify({
    payment: p ? { id: p.id, ref: p.externalReference, chk: p.checkoutSession, sub: p.subscription, cus: p.customer, status: p.status } : null,
    checkout: c ? { id: c.id, cus: c.customer, status: c.status } : null,
  }))

  const auditCheckoutSession = text(p?.checkoutSession) ?? text(c?.id)
  const auditPaymentId = text(p?.id)
  const auditSubscription = text(p?.subscription) ?? text(c?.subscription)
  const auditCustomer = text(p?.customer) ?? text(c?.customer)
  let auditUserId: string | undefined
  let auditPlan: BrCheckoutPlan | undefined
  const source = p ?? c ?? {}
  const attemptKey = auditPaymentId
    ? `payment:${auditPaymentId}`
    : auditCheckoutSession
      ? `checkout:${auditCheckoutSession}`
      : `event:${body.id ?? crypto.randomUUID()}`
  const auditAmount = amount(source.value)
  try {
    auditUserId = await resolveBillingUser(db, 'asaas', {
      externalReference: text(p?.externalReference),
      checkoutId: auditCheckoutSession,
      subscriptionId: auditSubscription,
      customerId: auditCustomer,
    })
    auditPlan = await resolveBillingPlan(db, 'asaas', {
      checkoutId: auditCheckoutSession,
      paymentId: auditPaymentId,
      subscriptionId: auditSubscription,
      amount: auditAmount,
    })
  } catch (e) {
    console.warn('[asaas-webhook] billing event lookup failed', String(e))
  }
  const audit = {
    attempt_key: attemptKey,
    user_id: auditUserId,
    checkout_id: auditCheckoutSession,
    payment_id: auditPaymentId,
    customer_id: auditCustomer,
    subscription_id: auditSubscription,
    plan: auditPlan?.key,
    status: asaasAttemptStatus(event, asaasPaymentStatus(source)),
    provider_status: asaasPaymentStatus(source),
    event_id: body.id,
    event_type: event,
    amount: auditAmount,
    currency: 'BRL',
  } as AttemptRow

  if ((!PAYMENT_GRANTS.has(event) || !p) && (!CHECKOUT_GRANTS.has(event) || !c)) {
    await recordBillingAttempt(db, 'asaas', audit)
    if (['PAYMENT_REFUNDED', 'PAYMENT_DELETED', 'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE'].includes(event))
      await reverseReferralPayment(db, 'asaas', auditPaymentId, event)
    // The first charge of a trial checkout's subscription (pending, due on day 7) starts the trial.
    // `startCardTrial` takes the account from the checkout attempt, does nothing for a checkout
    // without a trial and never throws: the answer to Asaas stays the same whatever it does.
    const trialCheckout = text(p?.checkoutSession)
    if (event === 'PAYMENT_CREATED' && p && text(p.subscription) && trialCheckout) {
      try {
        await startCardTrial(db, { payment: p, checkoutId: trialCheckout }, { ...memberTrialDepsFromEnv(), deadline })
      } catch (error) {
        console.error('[asaas-webhook] trial start threw', error instanceof Error ? error.name : 'unknown-error')
      }
    }
    return new Response('ignored', { status: 200 }) // ack non-grant events
  }

  try {
    if (p && PAYMENT_GRANTS.has(event)) {
      // Resolve both initial payments and renewals through the stored billing identifiers.
      const checkoutSession = text(p.checkoutSession)
      const paymentId = text(p.id)
      const subscription = text(p.subscription)
      const userId = auditUserId ?? await resolveBillingUser(db, 'asaas', {
        externalReference: text(p.externalReference),
        checkoutId: checkoutSession,
        subscriptionId: subscription,
        customerId: text(p.customer),
      })
      if (!userId) {
        await recordBillingAttempt(db, 'asaas', audit)
        console.warn('[asaas-webhook] no user for payment', JSON.stringify(p))
        return new Response('no user', { status: 200 })
      }
      let initialPaymentId = paymentId
      if (subscription) {
        initialPaymentId = undefined
        try {
          const payments = await listAsaasPayments(ASAAS_KEY ?? '', { subscription }, boundedFetch(deadline, ASAAS_LIST_PAGE_MS))
          initialPaymentId = text(firstAsaasPayment(payments)?.id)
        } catch (error) {
          console.warn('[asaas-webhook] initial payment lookup failed; granting confirmed payment', String(error))
        }
      }
      // Each renewal has its own payment ID, even when it retains checkoutSession.
      const granted = await applyAsaasPayment(db, {
        ...p, status: asaasPaid(p) ? p.status : event === 'PAYMENT_RECEIVED' ? 'RECEIVED' : 'CONFIRMED',
      }, { userId, initialPaymentId, eventId: body.id, eventType: event })
      if (!granted) console.log('[asaas-webhook] duplicate payment ignored', paymentId)
      return new Response('ok', { status: 200 })
    }

    const checkout = c
    const checkoutSession = text(checkout?.id)
    if (!checkoutSession) {
      // Sent again, it has no id again: recorded and answered, so it does not hold the queue.
      await recordBillingAttempt(db, 'asaas', { ...audit, status: 'error', error: 'checkout-without-id' })
      console.error('[asaas-webhook] checkout event without a checkout id; recorded and answered', JSON.stringify({ event, eventId: body.id ?? null }))
      return new Response('ignored: bad checkout', { status: 200 })
    }
    let checkoutPayments: AsaasObject[] = []
    try {
      checkoutPayments = await listAsaasPayments(ASAAS_KEY ?? '', { checkoutSession }, boundedFetch(deadline, ASAAS_LIST_PAGE_MS))
    } catch (error) {
      console.warn('[asaas-webhook] checkout payment list failed', String(error))
    }
    const initialPayment = firstAsaasPayment(checkoutPayments)
    const payment = initialPayment
    // A trial checkout is completed with nothing paid: its first charge is pending, due on day 7.
    // The fallback grant below (the checkout counts as paid) would hand out a month, a purchase
    // and a referral for it. A charge already paid is a payment, granted by the path below.
    // Nothing is recorded for the checkout: an approved row of it would read as a payment.
    if (!(payment && asaasPaid(payment))) {
      const { data: checkoutAttempt, error: checkoutAttemptError } = await db.from('billing_attempts')
        .select('context')
        .eq('provider', 'asaas')
        .eq('attempt_key', `checkout:${checkoutSession}`)
        .maybeSingle()
      if (checkoutAttemptError) throw new Error(`checkout-attempt-read-failed:${checkoutAttemptError.code ?? 'unknown'}`)
      if (trialOf(checkoutAttempt?.context)) {
        console.log('[asaas-webhook] trial checkout: no grant', JSON.stringify({ checkoutSession, event }))
        // Starts the trial like PAYMENT_CREATED does (never throws); without the charge listed,
        // the scheduled sweep starts it.
        if (payment) await startCardTrial(db, { payment, checkoutId: checkoutSession }, { ...memberTrialDepsFromEnv(), deadline })
        return new Response('ignored', { status: 200 })
      }
    }
    const paymentId = text(payment?.id)
    const subscription = text(payment?.subscription) ?? text(checkout?.subscription)
    const customer = text(payment?.customer) ?? text(checkout?.customer)
    const dueDate = text(payment?.dueDate) ?? (typeof checkout?.subscription === 'object' && checkout.subscription ? text((checkout.subscription as AsaasObject).nextDueDate) : undefined)
    const userId = auditUserId ?? await resolveBillingUser(db, 'asaas', {
      checkoutId: checkoutSession,
      subscriptionId: subscription,
      customerId: customer,
    })
    if (!userId) {
      await recordBillingAttempt(db, 'asaas', audit)
      console.warn('[asaas-webhook] no user for checkout', JSON.stringify(checkout))
      return new Response('no user', { status: 200 })
    }
    if (paymentId && payment && asaasPaid(payment)) {
      await applyAsaasPayment(db, payment, {
        userId, checkoutId: checkoutSession, initialPaymentId: text(initialPayment?.id),
        eventId: body.id, eventType: event,
      })
      return new Response('ok', { status: 200 })
    }
    const plan = await resolveBillingPlan(db, 'asaas', {
      checkoutId: checkoutSession,
      subscriptionId: subscription,
      amount: amount(payment?.value) ?? amount(checkout?.value),
    })
    const dueMs = dueDate ? new Date(dueDate).getTime() : Date.now()
    const renewsAt = new Date((Number.isFinite(dueMs) ? dueMs : Date.now()) + brVisiblePeriodMs(plan)).toISOString()
    const grantKey = `checkout:${checkoutSession}`
    const result = await applyBillingEvent(db, {
      provider: 'asaas',
      userId,
      grantKey,
      eventId: body.id,
      eventType: event,
      paid: true,
      plan: { accessMs: brAccessPeriodMs(plan), renewsAt },
      providerPatch: {
        asaas_subscription_id: subscription,
        asaas_customer_id: customer,
        asaas_canceled: 'false',
      },
      audit,
      ga4: {
        userId,
        provider: 'asaas',
        method: plan.method,
        cycle: plan.cycle,
        value: amount(payment?.value) ?? amount(checkout?.value) ?? plan.amount,
        currency: 'BRL',
        transactionId: paymentId ?? checkoutSession ?? subscription ?? grantKey,
      },
    })
    if (result === 'duplicate') console.log('[asaas-webhook] duplicate grant ignored', JSON.stringify({ grantKey, event }))
  } catch (e) {
    // Failed while the event is young, so Asaas sends it again (the database may be back by then).
    // Past that window, failing it again would only run up the failures that interrupt the queue and
    // hold every event behind it: the failure is recorded on a row of its own (the event's row may
    // already say more), logged, and answered. asaas-admin-reconcile grants a paid payment whose
    // event was lost from the subscription's payments at Asaas.
    if (!asaasEventPastRetryWindow(body.dateCreated)) {
      console.error('[asaas-webhook] grant failed; Asaas will retry', String(e))
      return new Response('db error', { status: 500 })
    }
    const reason = String(e).slice(0, 300)
    await recordBillingAttempt(db, 'asaas', {
      ...audit, attempt_key: `webhook-failed:${body.id ?? attemptKey}`, status: 'error', error: reason,
    })
    console.error('[asaas-webhook] grant failed past the retry window; recorded and answered, needs reconcile', JSON.stringify({
      event, eventId: body.id ?? null, paymentId: auditPaymentId ?? null, checkoutId: auditCheckoutSession ?? null, reason,
    }))
    return new Response('recorded: grant failed', { status: 200 })
  }
  return new Response('ok', { status: 200 })
})
