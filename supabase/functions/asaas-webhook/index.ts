// Asaas confirms payments through this authenticated webhook.
// Each payment ID grants access once. Renewals can retain the original checkout ID.
// Checkout events use the initial payment when the provider lookup succeeds.
// The checkout grant remains a fallback when the provider lookup fails.
// Deploy asaas-webhook with --no-verify-jwt. The provider sends asaas-access-token.
import { applyAsaasPayment, asaasPaid, firstAsaasPayment, listAsaasPayments } from '../_shared/asaasPayments.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { asaasAttemptStatus, asaasPaymentStatus } from '../_shared/billingAudit.ts'
import { brAccessPeriodMs, brVisiblePeriodMs, type BrCheckoutPlan } from '../_shared/brPlans.ts'
import { applyBillingEvent, recordBillingAttempt, resolveBillingPlan, resolveBillingUser, type AttemptRow } from '../_shared/membership.ts'
import { memberTrialDepsFromEnv, startCardTrial, trialOf } from '../_shared/memberTrial.ts'
import { timingSafeEqual } from '../_shared/webhookSecret.ts'
import { reverseReferralPayment } from '../_shared/referralBilling.ts'

const WEBHOOK_TOKEN = Deno.env.get('ASAAS_WEBHOOK_TOKEN')
const ASAAS_KEY = Deno.env.get('ASAAS_API_KEY')
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
const db = asBillingDbClient(admin)

const PAYMENT_GRANTS = new Set(['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'])
const CHECKOUT_GRANTS = new Set(['CHECKOUT_PAID'])

type AsaasObject = Record<string, unknown>

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined
}

function amount(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

Deno.serve(async (req) => {
  // Auth: the token we configured on the Asaas webhook arrives in this header.
  if (!WEBHOOK_TOKEN) return new Response('missing webhook token', { status: 500 })
  if (!timingSafeEqual(req.headers.get('asaas-access-token') ?? '', WEBHOOK_TOKEN)) {
    return new Response('bad token', { status: 401 })
  }

  const body: { id?: string; event?: string; payment?: AsaasObject; checkout?: AsaasObject } =
    await req.json().catch(() => null)
  if (!body) return new Response('bad body', { status: 400 })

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
        await startCardTrial(db, { payment: p, checkoutId: trialCheckout }, memberTrialDepsFromEnv())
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
          const payments = await listAsaasPayments(ASAAS_KEY ?? '', { subscription })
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
    if (!checkoutSession) return new Response('bad checkout', { status: 400 })
    let checkoutPayments: AsaasObject[] = []
    try {
      checkoutPayments = await listAsaasPayments(ASAAS_KEY ?? '', { checkoutSession })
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
        if (payment) await startCardTrial(db, { payment, checkoutId: checkoutSession }, memberTrialDepsFromEnv())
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
    console.error('[asaas-webhook] grant failed', String(e))
    return new Response(`db error: ${e}`, { status: 500 })
  }
  return new Response('ok', { status: 200 })
})
