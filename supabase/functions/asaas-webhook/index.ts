// Asaas confirms payments through this authenticated webhook.
// Each payment ID grants access once. Renewals can retain the original checkout ID.
// Checkout events use the initial payment when the provider lookup succeeds.
// The checkout grant remains a fallback when the provider lookup fails.
// Deploy asaas-webhook with --no-verify-jwt. The provider sends asaas-access-token.
//
// Asaas sends the events one at a time and interrupts the whole queue after 15 failed answers in a
// row (any answer but success, or none within 10 s). So an event that cannot be processed is never
// failed forever: a body that is not an event, or a checkout with no id, is recorded and answered;
// a failure of the grant (or of the user lookup) is counted on a row of its own and failed, so Asaas
// retries it, until the event is past its retry window and has failed a few times; only then is it
// answered (`_shared/asaasWebhookQueue.ts`). A failure that cannot be counted on its row is failed.
// And every delivery is answered in time: its calls to Asaas and to the database stop by a deadline,
// and a delivery still running then is answered 500, so Asaas sends the event again. Only the
// `answered_at` marker of a 200 is written past it, after the answer.
import { applyAsaasPayment, asaasPaid, canceledMarkOfGrant, firstAsaasPayment, listAsaasPayments } from '../_shared/asaasPayments.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { asaasAttemptStatus, asaasPaymentStatus } from '../_shared/billingAudit.ts'
import { brAccessPeriodMs, brVisiblePeriodMs, type BrCheckoutPlan } from '../_shared/brPlans.ts'
import { applyBillingEvent, recordBillingAttempt, recordCreatedAttempt, resolveBillingPlan, resolveBillingUser, writeBillingAttempt, type AttemptRow } from '../_shared/membership.ts'
import { memberTrialDepsFromEnv, startCardTrial, trialOf } from '../_shared/memberTrial.ts'
import { timingSafeEqual } from '../_shared/webhookSecret.ts'
import { reverseReferralPayment } from '../_shared/referralBilling.ts'
import { ASAAS_EVENT_MIN_FAILURES, answerBy, asaasWebhookFailureAnswered, boundedFetch, deadlineFetch, settleBy } from '../_shared/asaasWebhookQueue.ts'
import { errorName } from '../_shared/errorLabel.ts'
import { withSentry } from '../_shared/sentry.ts'

const WEBHOOK_TOKEN = Deno.env.get('ASAAS_WEBHOOK_TOKEN')
const ASAAS_KEY = Deno.env.get('ASAAS_API_KEY')
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const PAYMENT_GRANTS = new Set(['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'])
const CHECKOUT_GRANTS = new Set(['CHECKOUT_PAID'])
// Asaas waits 10 s for the answer. What this function asks of Asaas (the payment lists, the reads of
// a trial start) ends by this many ms after the request arrived, and each list page waits 4 s at most:
// a lookup that does not answer in time falls back as a failed one does.
const ASAAS_CALLS_BUDGET_MS = 7_000
const ASAAS_LIST_PAGE_MS = 4_000
// Leave two seconds for transport. Database retries and Asaas calls share this deadline.
// A retry uses the same payment or checkout key even if the first grant commits late.
const EVENT_BUDGET_MS = 8_000
// The answered_at marker is written after the 200, so it has a limit of its own: a write that hangs
// is dropped and logged, instead of leaving no line at all.
const MARKER_BUDGET_MS = 5_000
// A lookup that fails is a failure of the event, not "no user": the answer "no user" is for good.
const STRICT_USER_LOOKUP = { throwOnLookupError: true }

type AsaasObject = Record<string, unknown>

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined
}

function amount(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/** The Postgres code a failure-row read or write carries in its message (`…-failed:<code>`), and nothing else of it. */
function failureRowCode(error: unknown): string | undefined {
  const match = error instanceof Error
    ? /^(?:billing-attempt-write|webhook-failure-read)-failed:([0-9A-Z]{5}|unknown)$/.exec(error.message)
    : null
  return match?.[1]
}

/** The database client of one delivery: its calls stop at the delivery's deadline (none: no deadline). */
function deliveryDb(deadline?: number) {
  return asBillingDbClient(createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(deadline === undefined ? {} : { global: { fetch: deadlineFetch(deadline) } }),
  }))
}

interface Delivery {
  deadline: number
  eventDeadline: number
  seen: { event?: string; eventId?: string | null }
  markAnswered?: (deadline: number) => Promise<void>
}

/** Write the answered_at marker by `MARKER_BUDGET_MS`, logging a failure or a timeout. Never rejects. */
async function writeMarker(mark: (deadline: number) => Promise<void>, seen: Delivery['seen']): Promise<void> {
  const deadline = Date.now() + MARKER_BUDGET_MS
  let reason: string | undefined
  try {
    if (await settleBy(mark(deadline), deadline) === 'timeout') reason = 'timeout'
  } catch (error) {
    // The client aborts at the same deadline: an abort there is the timeout too.
    reason = Date.now() >= deadline ? 'timeout' : errorName(error)
  }
  if (reason) console.error('[asaas-webhook] answered failure needs reconcile, marker write failed', JSON.stringify({ ...seen, reason }))
}

Deno.serve(withSentry('asaas-webhook', async (req) => {
  const arrived = Date.now()
  const deadline = arrived + ASAAS_CALLS_BUDGET_MS
  const eventDeadline = arrived + EVENT_BUDGET_MS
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

  const seen: { event?: string; eventId?: string | null } = {}
  const delivery: Delivery = { deadline, eventDeadline, seen }
  const work = deliver(req, delivery).catch((error) => {
    console.error('[asaas-webhook] delivery failed; Asaas will retry', JSON.stringify({ ...seen, reason: errorName(error) }))
    return new Response('error', { status: 500 })
  })
  return await answerBy(work, eventDeadline, () => {
    console.error('[asaas-webhook] out of time; answered 500, so Asaas will retry', JSON.stringify(seen))
    return new Response('out of time', { status: 500 })
  }, () => delivery.markAnswered && writeMarker(delivery.markAnswered, seen))
}))

async function deliver(req: Request, delivery: Delivery): Promise<Response> {
  const { deadline, eventDeadline, seen } = delivery
  const db = deliveryDb(eventDeadline)
  const body: { id?: string; event?: string; dateCreated?: string; payment?: AsaasObject; checkout?: AsaasObject } | null =
    await req.json().then((value) => value && typeof value === 'object' && !Array.isArray(value) ? value : null).catch(() => null)
  // Sent again, the same body fails the same way: answered, so it does not hold the queue.
  if (!body) {
    console.error('[asaas-webhook] body is not an event; answered so the queue goes on')
    return new Response('ignored: bad body', { status: 200 })
  }

  const event = body.event ?? ''
  seen.event = event
  seen.eventId = body.id ?? null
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
    }, STRICT_USER_LOOKUP)
  } catch (e) {
    // The grant paths look the user up again and fail the event if it fails again.
    console.warn('[asaas-webhook] billing user lookup failed', errorName(e))
  }
  try {
    auditPlan = await resolveBillingPlan(db, 'asaas', {
      checkoutId: auditCheckoutSession,
      paymentId: auditPaymentId,
      subscriptionId: auditSubscription,
      amount: auditAmount,
    })
  } catch (e) {
    console.warn('[asaas-webhook] billing event lookup failed', errorName(e))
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
    await (event === 'PAYMENT_CREATED' ? recordCreatedAttempt : recordBillingAttempt)(db, 'asaas', audit)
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
        console.error('[asaas-webhook] trial start threw', errorName(error))
      }
    }
    return new Response('ignored', { status: 200 }) // ack non-grant events
  }

  // The failure row of this event: how many deliveries failed, since when, and what the event was.
  // The ids sit in `context`, not in the row's columns: the user and plan lookups read the newest row
  // of a payment, checkout, subscription or customer, and this row must not answer them.
  // An event with no id of its own (nor a payment or checkout id) cannot be counted across
  // deliveries: its row is still written, and it is answered on its age alone.
  // Save the failure first. A 200 response triggers a separate write for the reconciliation marker.
  const countFailure = async (reason: string): Promise<{ failures: number; answered: boolean }> => {
    const stableKey = body.id ?? (attemptKey.startsWith('event:') ? undefined : attemptKey)
    const failedKey = `webhook-failed:${stableKey ?? attemptKey}`
    let previous: Record<string, unknown> = {}
    if (stableKey) {
      const { data, error } = await db.from('billing_attempts')
        .select('context')
        .eq('provider', 'asaas')
        .eq('attempt_key', failedKey)
        .maybeSingle()
      if (error) throw new Error(`webhook-failure-read-failed:${error.code ?? 'unknown'}`)
      const context = data?.context
      if (context && typeof context === 'object' && !Array.isArray(context)) previous = context as Record<string, unknown>
    }
    // Do not start a failure write after the deadline.
    if (Date.now() >= eventDeadline) throw new Error('webhook-out-of-time')
    const before = typeof previous.failures === 'number' && Number.isSafeInteger(previous.failures) && previous.failures > 0 ? previous.failures : 0
    const failures = stableKey ? before + 1 : ASAAS_EVENT_MIN_FAILURES
    const answered = asaasWebhookFailureAnswered(body.dateCreated, failures)
    const now = new Date().toISOString()
    const failure = {
      attempt_key: failedKey,
      status: 'error',
      error: reason,
      event_id: body.id,
      event_type: event,
      provider_status: audit.provider_status,
      amount: auditAmount,
      currency: 'BRL',
      context: {
        failures,
        first_failed_at: text(previous.first_failed_at) ?? now,
        last_failed_at: now,
        ...(text(previous.answered_at) ? { answered_at: previous.answered_at } : {}),
        user_id: auditUserId,
        plan: auditPlan?.key,
        payment_id: auditPaymentId,
        checkout_id: auditCheckoutSession,
        subscription_id: auditSubscription,
        customer_id: auditCustomer,
      },
    } satisfies AttemptRow
    await writeBillingAttempt(db, 'asaas', failure)
    if (Date.now() >= eventDeadline) throw new Error('webhook-out-of-time')
    if (answered && !text(previous.answered_at)) {
      // Written after the 200 went out (under waitUntil), on a client with the marker's own deadline:
      // on the delivery's client, a 200 picked near the deadline would abort it.
      delivery.markAnswered = (markerDeadline) => writeBillingAttempt(deliveryDb(markerDeadline), 'asaas', {
        ...failure, context: { ...failure.context, answered_at: now },
      })
    }
    return { failures, answered }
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
      }, STRICT_USER_LOOKUP)
      if (!userId) {
        await recordBillingAttempt(db, 'asaas', audit)
        // Only fields that name no one: the payment object also carries the customer, description and externalReference.
        console.warn('[asaas-webhook] no user for payment', JSON.stringify({
          event, eventId: body.id ?? null, paymentId: paymentId ?? null, status: text(p.status) ?? null, billingType: text(p.billingType) ?? null,
        }))
        return new Response('no user', { status: 200 })
      }
      let initialPaymentId = paymentId
      if (subscription) {
        initialPaymentId = undefined
        try {
          const payments = await listAsaasPayments(ASAAS_KEY ?? '', { subscription }, boundedFetch(deadline, ASAAS_LIST_PAGE_MS))
          initialPaymentId = text(firstAsaasPayment(payments)?.id)
        } catch (error) {
          console.warn('[asaas-webhook] initial payment lookup failed; granting confirmed payment', errorName(error))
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
      console.warn('[asaas-webhook] checkout payment list failed', errorName(error))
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
    }, STRICT_USER_LOOKUP)
    if (!userId) {
      await recordBillingAttempt(db, 'asaas', audit)
      // The checkout object can carry the buyer's customerData: name it by its id and status only.
      console.warn('[asaas-webhook] no user for checkout', JSON.stringify({ event, eventId: body.id ?? null, checkoutId: checkoutSession, status: text(checkout?.status) ?? null }))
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
        asaas_canceled: await canceledMarkOfGrant(db, { userId, subscriptionId: subscription, isNew: true }),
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
    // Every failure is counted on a row of its own (`webhook-failed:<event id>`) and failed, so Asaas
    // sends the event again (the database may be back by then). Only once the event is past its retry
    // window and has failed `ASAAS_EVENT_MIN_FAILURES` times is it answered: failing it again would
    // only run up the failures that interrupt the queue and hold every event behind it. A failure that
    // cannot be counted is failed too: a database that cannot take the row is what a retry is for.
    // Nothing grants from that row by itself: a paid event answered this way (its row carries
    // `answered_at`) needs a person (the logs, the row, and asaas-admin-reconcile with `apply` for a
    // known subscription). Check the logs if the marker write fails.
    // The row keeps the message; the logs keep the error's name and the event id that finds the row.
    const logged = { event, eventId: body.id ?? null, reason: errorName(e) }
    let failures: number
    let answered: boolean
    try {
      ({ failures, answered } = await countFailure(String(e).slice(0, 300)))
    } catch (writeError) {
      console.error('[asaas-webhook] grant failed and its failure row was not written; Asaas will retry', JSON.stringify({
        ...logged, write: errorName(writeError), code: failureRowCode(writeError),
      }))
      return new Response('db error', { status: 500 })
    }
    if (!answered) {
      console.error('[asaas-webhook] grant failed; Asaas will retry', JSON.stringify({ ...logged, failures }))
      return new Response('db error', { status: 500 })
    }
    console.error('[asaas-webhook] grant failed past the retry window; recorded and answered, needs reconcile', JSON.stringify({ ...logged, failures }))
    return new Response('recorded: grant failed', { status: 200 })
  }
  return new Response('ok', { status: 200 })
}
