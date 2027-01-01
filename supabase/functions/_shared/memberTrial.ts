// The 7-day free trial of the membership on the Asaas card rail (docs/member-trial.md).
//
// asaas-checkout opens a hosted Checkout whose subscription is first charged on day 7 and writes
// `context.trial` on the checkout attempt. Asaas validates the card, creates the subscription and
// its first charge (pending, due on day 7). The first time the server sees that charge (the
// PAYMENT_CREATED webhook or asaas-reconcile), `startCardTrial` reads the payer at Asaas, hashes
// the CPF/CNPJ and the card token, and asks the database (`start_membership_trial`) for the trial:
// one per account and one per payer. A refused trial removes the subscription at Asaas, so its
// pending charge goes with it and nobody is charged for a trial they did not get.
//
// The document and the card token never leave this file: they are hashed with a key derived from
// the service-role key, never stored and never logged. A payer that cannot be read does not stop
// the trial (fail-open, AGENTS.md): it starts without the payer check and the record says so.
import { asaasPaid, asaasText, firstAsaasPayment, listAsaasPayments, type AsaasPayment } from './asaasPayments.ts'
import type { BillingDbClient } from './billing.ts'
import { asaasGet } from './doubleCharge.ts'
import { recordBillingAttempt } from './membership.ts'
import { asaasErrorDetail, providerTimeLeft, railDepsFromEnv, type RailDeps } from './membershipRails.ts'
import { errorMessage, errorName } from './errorLabel.ts'

const ASAAS_API = 'https://api.asaas.com/v3'

export const TRIAL_DAYS = 7
/** The plans sold with a trial. `pix-recurring` joins once the deferred PIX Automático start ships. */
export const TRIAL_PLAN_KEYS: readonly string[] = ['card']
/** The `membership_promos` window that opens and closes the trial. */
export const TRIAL_PROMO_KEY = 'trial-7d'

/**
 * The Asaas item of a trial checkout (asaas-checkout) says the trial first: the page shows the full
 * price and "Pagar". `firstDue` is YYYY-MM-DD. Asaas takes at most 30 characters of name and 150 of
 * description (tests/asaas-trial-item.test.ts).
 */
export function asaasTrialItem(itemDescription: string, firstDue: string): { name: string; description: string } {
  const [year, month, day] = firstDue.split('-')
  return {
    name: `Membro 38-0 · ${TRIAL_DAYS} dias grátis`,
    description: `${TRIAL_DAYS} dias grátis, 1ª cobrança em ${day}/${month}/${year}. ${itemDescription}`,
  }
}

/**
 * The refusals of the database (`membership_trial_checkout`, `start_membership_trial`), raised as
 * the message of the error. Each one is the account's or the window's state, not a server fault.
 */
export const TRIAL_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'billing-trial-closed',
  'billing-trial-not-offered',
  'billing-trial-used',
  'billing-trial-not-new',
  'billing-store-subscription-active',
  'billing-trial-payer-used',
  'billing-trial-plan',
])

/**
 * The bookkeeping row of a trial's start, one per subscription. Its `status` is `ignored` on
 * purpose, with what happened in `event_type`: no money moved, so it is no attempt to pay. Every
 * reader of `status` takes another value as a payment: `approved` counts as a paid checkout
 * (promo once, card checkouts, the admin's payments), `rejected`/`canceled`/`error` as a refused
 * payment (admin-members) and queue the abandoned-checkout e-mail (the 0112 trigger), which only
 * `ignored` leaves alone. The checkout and charge rows of the same sale say where the money stands.
 */
export const TRIAL_STARTED_EVENT = 'TRIAL_STARTED'
export const TRIAL_REFUSED_EVENT = 'TRIAL_REFUSED'
/** The first charge was not the pending day-7 charge the checkout asked for: no trial, nothing removed. */
export const TRIAL_UNEXPECTED_EVENT = 'TRIAL_UNEXPECTED'
/** Every row a trial checkout leaves under `trial:<subscription>`: once one exists, the sweep is done with it. */
const TRIAL_ROW_EVENTS = [TRIAL_STARTED_EVENT, TRIAL_REFUSED_EVENT, TRIAL_UNEXPECTED_EVENT]
/**
 * The key of a trial checkout's `context` the scheduled sweep reads (`sweepTrialCheckouts`):
 * asaas-checkout writes `pending`, the sweep writes why it is done with the checkout.
 */
export const TRIAL_SWEEP_KEY = 'trialSweep'
export const TRIAL_SWEEP_PENDING = 'pending'
/** Written on the start row when the CPF/CNPJ could not be read: one trial per account still holds. */
export const PAYER_UNCHECKED = 'payer-unchecked'

const HASH_LABEL = 'member-trial-payer-v1'
const DAY_MS = 86_400_000
// A charge of the subscription due this long after the trial's first one is a later month's
// invoice (Asaas generates them up to 40 days ahead): it never starts anything, and it says nothing.
const LATER_INVOICE_DAYS = 20
export const isLaterTrialInvoice = (dueDate: string, firstDue: string) =>
  Date.parse(`${dueDate}T12:00:00-03:00`) >= Date.parse(`${firstDue}T12:00:00-03:00`) + LATER_INVOICE_DAYS * DAY_MS

export interface MemberTrialDeps extends RailDeps {
  /** The project's service-role key: the payer hash key is derived from it. */
  serviceRoleKey?: string
}

export type CardTrialResult =
  | { state: 'started'; firstChargeAt: string; accessUntil: string }
  | { state: 'refused'; reason: string }

export interface TrialContext {
  days: number
  /** The day Asaas first charges the card, `YYYY-MM-DD` in Brasília. */
  firstDue: string
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function memberTrialDepsFromEnv(): MemberTrialDeps {
  let serviceRoleKey: string | undefined
  try {
    serviceRoleKey = (globalThis as { Deno?: { env: { get: (key: string) => string | undefined } } }).Deno?.env.get('SUPABASE_SERVICE_ROLE_KEY')
  } catch {
    serviceRoleKey = undefined
  }
  return { ...railDepsFromEnv(), serviceRoleKey: text(serviceRoleKey) }
}

/** The trial a checkout attempt carries (`billing_attempts.context.trial`), or null. */
export function trialOf(context: unknown): TrialContext | null {
  const trial = record(record(context).trial)
  const days = trial.days
  const firstDue = text(trial.firstDue)
  if (typeof days !== 'number' || !Number.isInteger(days) || days <= 0) return null
  if (!firstDue || !/^\d{4}-\d{2}-\d{2}$/.test(firstDue) || !Number.isFinite(Date.parse(`${firstDue}T12:00:00-03:00`))) return null
  return { days, firstDue }
}

/** Noon in Brasília of the day Asaas charges: `first_charge_at` of the trial. */
export function trialFirstChargeAt(firstDue: string): string {
  return new Date(`${firstDue}T12:00:00-03:00`).toISOString()
}

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function hmac(key: BufferSource, message: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return await crypto.subtle.sign('HMAC', imported, new TextEncoder().encode(message))
}

/**
 * HMAC-SHA256 of `trial-payer:v1:<kind>:<value>`, hex, under a key derived from `secret` (the
 * service-role key) with the label `member-trial-payer-v1`. A dump of the database alone cannot be
 * searched for a CPF. `doc` takes the digits of a CPF (11) or CNPJ (14), punctuation ignored; `card`
 * the Asaas card token. Null when there is nothing to hash or no secret.
 */
export async function trialPayerHash(secret: string | undefined, kind: 'doc' | 'card', value: unknown): Promise<string | null> {
  if (!secret) return null
  let normalized: string | undefined
  if (kind === 'doc') {
    const digits = typeof value === 'string' ? value.replace(/\D/g, '') : ''
    normalized = digits.length === 11 || digits.length === 14 ? digits : undefined
  } else {
    normalized = text(value)
  }
  if (!normalized) return null
  const derived = await hmac(new TextEncoder().encode(secret), HASH_LABEL)
  return hex(await hmac(derived, `trial-payer:v1:${kind}:${normalized}`))
}

/** One Asaas object by path; null when Asaas does not answer it (the reason is the caller's to log). */
async function asaasRead(path: string, deps: MemberTrialDeps): Promise<Record<string, unknown> | null> {
  if (!deps.asaasApiKey) return null
  const response = await (deps.fetchImpl ?? fetch)(`${ASAAS_API}${path}`, {
    headers: { access_token: deps.asaasApiKey },
    signal: AbortSignal.timeout(providerTimeLeft(deps)),
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => console.warn('[member-trial] Asaas response body not cancelled'))
    return null
  }
  return record(await response.json().catch(() => ({})))
}

export type SubscriptionRemoval =
  | { removed: true }
  | { removed: false; reason: string; detail?: string; description?: string }

/**
 * Removes a card subscription at Asaas (`DELETE /v3/subscriptions/{id}`): its pending charges go
 * with it, a paid one stays. A subscription Asaas no longer knows (404) counts as removed. Never
 * throws. `description` is the first error description Asaas sent, for the player's screen.
 */
export async function removeAsaasSubscription(subscriptionId: string, deps: RailDeps): Promise<SubscriptionRemoval> {
  if (!deps.asaasApiKey) return { removed: false, reason: 'asaas-not-configured' }
  try {
    const response = await (deps.fetchImpl ?? fetch)(`${ASAAS_API}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
      method: 'DELETE',
      headers: { access_token: deps.asaasApiKey },
      signal: AbortSignal.timeout(providerTimeLeft(deps)),
    })
    if (response.ok || response.status === 404) {
      await response.body?.cancel().catch(() => console.warn('[member-trial] Asaas response body not cancelled'))
      return { removed: true }
    }
    const detail = await asaasErrorDetail(response.clone())
    const body = record(await response.json().catch(() => ({})))
    const first = record(Array.isArray(body.errors) ? body.errors[0] : undefined)
    return { removed: false, reason: `asaas-subscription-delete-http-${response.status}`, detail, description: text(first.description) }
  } catch (error) {
    return { removed: false, reason: error instanceof Error && error.name === 'TimeoutError' ? 'asaas-subscription-delete-timeout' : 'asaas-subscription-delete-failed' }
  }
}

/**
 * After Asaas removed a subscription, its pending charges are gone (`deleted: true`; a paid one
 * stays). Their `payment:<id>` rows still read `started`/`PENDING` when no PAYMENT_DELETED event
 * came for them: they now read `canceled`/`DELETED`, what the webhook writes for that event
 * (`asaasAttemptStatus`). Only rows still `started`: a paid or already closed charge keeps its row.
 * Never throws; the count of rows closed.
 */
export async function closeRemovedSubscriptionCharges(
  db: BillingDbClient,
  subscriptionId: string,
  options: { anonymous?: boolean } = {},
): Promise<number> {
  try {
    const { data, error } = await db.from('billing_attempts')
      .select('attempt_key')
      .eq('provider', 'asaas')
      .eq('subscription_id', subscriptionId)
      .eq('status', 'started')
      .limit(20)
    if (error) throw new Error(`charges-read-failed:${error.code ?? 'unknown'}`)
    let closed = 0
    for (const row of data ?? []) {
      const attemptKey = text(row.attempt_key)
      if (!attemptKey?.startsWith('payment:')) continue
      const { error: closeError } = await db.from('billing_attempts')
        .update({ status: 'canceled', provider_status: 'DELETED', updated_at: new Date().toISOString() })
        .eq('provider', 'asaas')
        .eq('attempt_key', attemptKey)
        .eq('status', 'started')
      if (closeError) throw new Error(`charge-close-failed:${closeError.code ?? 'unknown'}`)
      closed += 1
    }
    return closed
  } catch (error) {
    // The recovery logs no ids: it writes only aggregate outcomes.
    if (options.anonymous) console.warn('[member-trial] recovery: removed charges not closed')
    else {
      console.warn('[member-trial] removed charges not closed', JSON.stringify({
        subscriptionId,
        reason: errorMessage(error),
      }))
    }
    return 0
  }
}

/**
 * The refusal a trial checkout already got (its `trial:<subscription>` row is TRIAL_REFUSED), for
 * the buyer's browser that comes back after the webhook removed the subscription: the charge is
 * gone, so `startCardTrial` has nothing to run, and the refusal is still the answer. Null without
 * one, or when the read fails (logged). With `removedOnly`, also null for a refusal whose
 * subscription Asaas has not removed yet (`context.removed` is not true): Asaas can still charge it.
 */
export async function refusedTrialOfCheckout(
  db: BillingDbClient,
  checkoutId: string,
  options: { removedOnly?: boolean } = {},
): Promise<CardTrialResult | null> {
  const { data, error } = await db.from('billing_attempts')
    .select('error,context')
    .eq('provider', 'asaas')
    .eq('checkout_id', checkoutId)
    .eq('event_type', TRIAL_REFUSED_EVENT)
    .limit(1)
  if (error) {
    console.warn('[member-trial] refusal read failed', error.code ?? 'unknown')
    return null
  }
  const row = Array.isArray(data) ? data[0] : undefined
  if (!row) return null
  if (options.removedOnly && (row.context as { removed?: unknown } | null)?.removed !== true) return null
  return { state: 'refused', reason: (text(row.error) ?? 'billing-trial-refused').split(' | ')[0] }
}

/**
 * Whether a charge of the subscription was already paid. The event that asks may be old, so its
 * status says nothing: the grant of the charge to this account answers first, then the charges as
 * Asaas holds them now. Throws when it cannot tell.
 */
async function subscriptionPaid(
  db: BillingDbClient,
  ids: { subscriptionId: string; paymentId?: string; userId?: string },
  deps: MemberTrialDeps,
): Promise<boolean> {
  const { subscriptionId, paymentId, userId } = ids
  if (paymentId && userId) {
    const { data, error } = await db.from('billing_webhook_events')
      .select('grant_key')
      .eq('provider', 'asaas')
      .eq('grant_key', `payment:${paymentId}`)
      .eq('user_id', userId)
      .limit(1)
    if (error) throw new Error(`grant-read-failed:${error.code ?? 'unknown'}`)
    if (data?.length) return true
  }
  const charges = await trialPaymentList(deps, { subscription: subscriptionId })
  if (charges.some(asaasPaid)) return true
  if (!paymentId || charges.some((charge) => charge.id === paymentId)) return false
  // The list does not show the charge that asked: only the charge itself can say it is unpaid.
  const charge = await asaasGet({ deps }, `/payments/${encodeURIComponent(paymentId)}`)
  if (charge && asaasText(charge.id) !== paymentId) throw new Error('charge-unread')
  return !!charge && asaasPaid(charge)
}

/**
 * Removes the subscription of a refused trial, unless the account already paid a charge of it
 * (`'paid'`): that one is a purchase and stays. A check that fails removes nothing either; the
 * answer is a removal that did not happen, so the sweep asks again. Never throws.
 */
async function removeRefusedSubscription(
  db: BillingDbClient,
  ids: { subscriptionId: string; paymentId?: string; userId?: string },
  deps: MemberTrialDeps,
): Promise<SubscriptionRemoval | 'paid'> {
  try {
    if (await subscriptionPaid(db, ids, deps)) return 'paid'
  } catch (error) {
    return { removed: false, reason: 'paid-check-failed', detail: (errorMessage(error)).slice(0, 120) }
  }
  return await removeAsaasSubscription(ids.subscriptionId, deps)
}

/** The ids the bookkeeping row keeps (`context` is capped at 512 bytes by a check constraint). */
function trialIds(ids: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(ids)
    .filter((entry): entry is [string, string] => !!entry[1])
    .map(([key, value]) => [key, value.slice(0, 64)]))
}

export interface TrialPayer {
  docHash: string | null
  cardHash: string | null
}

/** Who pays, read at Asaas. A read that fails leaves its hash null: the trial still starts. */
export async function readTrialPayer(
  ids: { customerId: string | undefined; subscriptionId: string },
  deps: MemberTrialDeps,
): Promise<TrialPayer> {
  const payer: TrialPayer = { docHash: null, cardHash: null }
  try {
    const customer = ids.customerId ? await asaasRead(`/customers/${encodeURIComponent(ids.customerId)}`, deps) : null
    payer.docHash = await trialPayerHash(deps.serviceRoleKey, 'doc', customer?.cpfCnpj)
  } catch (error) {
    console.warn('[member-trial] payer not read', errorName(error))
  }
  try {
    const subscription = await asaasRead(`/subscriptions/${encodeURIComponent(ids.subscriptionId)}`, deps)
    payer.cardHash = await trialPayerHash(deps.serviceRoleKey, 'card', record(subscription?.creditCard).creditCardToken)
  } catch (error) {
    console.warn('[member-trial] card not read', errorName(error))
  }
  return payer
}

export interface TrialStart {
  userId: string
  plan: string
  checkoutId: string
  subscriptionId: string
  paymentId?: string
  customerId: string | undefined
  /** The day Asaas first charges the card, `YYYY-MM-DD` in Brasília. */
  firstDue: string
  payer: TrialPayer
}

export type TrialStartAnswer =
  | { status: 'started' | 'already'; firstChargeAt: string; accessUntil: string }
  | { status: 'refused'; reason: string }

/** Asks the database for the trial. Throws when it gives no usable answer; asking again is safe. */
export async function requestTrialStart(db: BillingDbClient, start: TrialStart): Promise<TrialStartAnswer> {
  const firstChargeAt = trialFirstChargeAt(start.firstDue)
  const { data, error } = await db.rpc('start_membership_trial', {
    p_user_id: start.userId,
    p_provider: 'asaas',
    p_plan: start.plan,
    p_subscription_id: start.subscriptionId,
    p_first_charge_at: firstChargeAt,
    p_payer_hash: start.payer.docHash,
    p_card_hash: start.payer.cardHash,
    p_profile_patch: { asaas_customer_id: start.customerId, asaas_subscription_id: start.subscriptionId, asaas_canceled: false },
  })
  // A refusal raised instead of answered is still a refusal: the trial does not exist, so the
  // subscription must not charge on day 7.
  const raised = text(error?.message)
  if (error && !(raised && TRIAL_REFUSAL_CODES.has(raised))) {
    throw new Error(`start-trial-failed:${error.code ?? 'unknown'}:${(raised ?? '').slice(0, 80)}`)
  }
  const answer: Record<string, unknown> = error ? { status: 'refused', reason: raised } : record(data)
  const status = text(answer.status)
  if (status === 'refused') return { status, reason: text(answer.reason) ?? 'billing-trial-refused' }
  if (status !== 'started' && status !== 'already') throw new Error(`start-trial-unknown-answer:${String(status).slice(0, 40)}`)
  return {
    status,
    firstChargeAt: text(answer.firstChargeAt) ?? firstChargeAt,
    accessUntil: text(answer.accessUntil) ?? firstChargeAt,
  }
}

/** The `trial:<subscription>` row of a trial that runs. `checked`: this caller knows whether the payer was. */
export async function recordTrialStarted(db: BillingDbClient, start: TrialStart, checked: boolean): Promise<void> {
  await recordBillingAttempt(db, 'asaas', {
    attempt_key: `trial:${start.subscriptionId}`,
    status: 'ignored',
    user_id: start.userId,
    checkout_id: start.checkoutId,
    provider_status: 'TRIAL',
    event_type: TRIAL_STARTED_EVENT,
    ...(checked ? { error: start.payer.docHash ? null : PAYER_UNCHECKED } : {}),
    context: { ...trialIds({ subscription: start.subscriptionId, payment: start.paymentId, customer: start.customerId }), firstDue: start.firstDue },
  })
}

/**
 * Starts the trial of a trial checkout from the first charge of its subscription. `payment` is the
 * Asaas payment object, `checkoutId` its hosted Checkout. The account is the one the server wrote
 * on the checkout attempt, never one the payload names.
 *
 * Null when there is nothing to start (not a trial checkout, not a card subscription charge) or
 * something failed (logged with `[member-trial]`). Never throws. Safe to run again: the database
 * answers `already` for a trial that started, and a refused trial asks Asaas for the removal again,
 * never for a subscription the account already paid.
 */
export async function startCardTrial(
  db: BillingDbClient,
  input: { payment: Record<string, unknown>; checkoutId: string; recoveryUserId?: string },
  deps: MemberTrialDeps,
): Promise<CardTrialResult | null> {
  const subscriptionId = text(input.payment.subscription)
  try {
    const checkoutId = text(input.checkoutId)
    if (!checkoutId) return null
    const { data: attempt, error: attemptError } = await db.from('billing_attempts')
      .select('user_id,plan,context')
      .eq('provider', 'asaas')
      .eq('attempt_key', `checkout:${checkoutId}`)
      .maybeSingle()
    if (attemptError) throw new Error(`checkout-attempt-read-failed:${attemptError.code ?? 'unknown'}`)
    const trial = trialOf(attempt?.context)
    if (!trial) return null
    const userId = text(attempt?.user_id)
    if (!userId) throw new Error('trial-checkout-without-user')
    if (input.recoveryUserId && userId !== input.recoveryUserId) return null
    const plan = text(attempt?.plan) ?? 'card'
    if (!TRIAL_PLAN_KEYS.includes(plan)) throw new Error('trial-checkout-plan-has-no-trial')
    const payment = input.payment
    const paymentCheckout = text(payment.checkoutSession)
    if (payment.billingType !== 'CREDIT_CARD' || !subscriptionId || payment.deleted === true
      || (paymentCheckout && paymentCheckout !== checkoutId)) {
      console.warn('[member-trial] not the card subscription charge of the trial checkout', JSON.stringify({ checkoutId }))
      return null
    }
    const paymentId = text(payment.id)
    const customerId = text(payment.customer)
    // The trial's first charge is pending and due on the day the checkout set. Checked before any
    // Asaas read: a later month's invoice of a converted trial ends here at the cost of one read of
    // the database.
    const dueDate = text(payment.dueDate)
    const chargeStatus = text(payment.status)
    // No trial and nothing removed: the usual grant path takes a charge that was made.
    const recordUnexpected = async (error: string) => {
      const attemptKey = `trial:${subscriptionId}`
      const { data: earlier, error: earlierError } = await db.from('billing_attempts')
        .select('event_type')
        .eq('provider', 'asaas')
        .eq('attempt_key', attemptKey)
        .maybeSingle()
      if (earlierError) throw new Error(`trial-row-read-failed:${earlierError.code ?? 'unknown'}`)
      // A trial that started (or was refused) keeps its row: a charge that failed on day 7 is no news to it.
      if (earlier) return
      await recordBillingAttempt(db, 'asaas', {
        attempt_key: attemptKey,
        status: 'ignored',
        user_id: userId,
        checkout_id: checkoutId,
        provider_status: 'TRIAL',
        event_type: TRIAL_UNEXPECTED_EVENT,
        error,
        context: trialIds({ subscription: subscriptionId, payment: paymentId, customer: customerId, firstDue: trial.firstDue, dueDate, status: chargeStatus }),
      })
    }
    if (chargeStatus !== 'PENDING' || dueDate !== trial.firstDue) {
      if (dueDate && isLaterTrialInvoice(dueDate, trial.firstDue)) return null
      // Charged already, or due on another day: a charge made is a payment and the usual grant path
      // takes it. The subscription stays as it is.
      console.warn('[member-trial] unexpected first charge', JSON.stringify({ status: chargeStatus ?? null, dueDate: dueDate ?? null, firstDue: trial.firstDue }))
      await recordUnexpected(`unexpected-first-charge:${(chargeStatus ?? 'none').slice(0, 40)}:${(dueDate ?? 'none').slice(0, 10)}`)
      return null
    }

    const payer = await readTrialPayer({ customerId, subscriptionId }, deps)
    const start = { userId, plan, checkoutId, subscriptionId, paymentId, customerId, firstDue: trial.firstDue, payer }
    const answer = await requestTrialStart(db, start)
    if (answer.status !== 'refused') {
      // Only the run that started the trial knows which checks it ran.
      await recordTrialStarted(db, start, answer.status === 'started')
      if (!input.recoveryUserId) console.log('[member-trial] started', JSON.stringify({ subscriptionId, status: answer.status, payer: payer.docHash ? 'checked' : 'unchecked' }))
      return { state: 'started', firstChargeAt: answer.firstChargeAt, accessUntil: answer.accessUntil }
    }
    const { reason } = answer
    // Manual recovery may only delete the reviewed duplicate. A refusal needs a decision.
    if (input.recoveryUserId) return { state: 'refused', reason }
    // Nobody is charged for a trial they did not get: the pending charge goes with the subscription.
    const removal = await removeRefusedSubscription(db, { subscriptionId, paymentId, userId }, deps)
    if (removal === 'paid') {
      // An old PAYMENT_CREATED that came after the payment: the purchase stands as it is.
      console.warn('[member-trial] refused, but already paid: subscription kept', JSON.stringify({ subscriptionId, reason }))
      await recordUnexpected(`already-paid | ${reason}`)
      return null
    }
    if (!removal.removed) {
      console.error('[member-trial] refused trial: subscription NOT removed', JSON.stringify({ subscriptionId, reason, removal: removal.reason, detail: removal.detail }))
    } else {
      console.warn('[member-trial] refused', JSON.stringify({ subscriptionId, reason }))
      await closeRemovedSubscriptionCharges(db, subscriptionId)
    }
    await recordBillingAttempt(db, 'asaas', {
      attempt_key: `trial:${subscriptionId}`,
      status: 'ignored',
      user_id: userId,
      checkout_id: checkoutId,
      provider_status: 'TRIAL',
      event_type: TRIAL_REFUSED_EVENT,
      error: (removal.removed ? reason : `${reason} | ${removal.reason}${removal.detail ? ` | ${removal.detail}` : ''}`).slice(0, 300),
      context: { ...trialIds({ subscription: subscriptionId, payment: paymentId, customer: customerId }), removed: removal.removed },
    })
    return { state: 'refused', reason }
  } catch (error) {
    if (input.recoveryUserId) console.error('[member-trial] recovery start failed')
    else console.error('[member-trial] trial not started', JSON.stringify({
      subscriptionId,
      reason: errorMessage(error),
    }))
    return null
  }
}

// ---------------------------------------------------------------------------------------------
// The scheduled sweep of trial checkouts (woovi-reconcile, every 5 minutes).
//
// The trial starts from an event (PAYMENT_CREATED) or from the buyer's browser (asaas-reconcile).
// When both are lost, or the start failed for a reason that is not a refusal (the database, the
// function), the subscription would charge on day 7 a player who never had the trial. And a
// refused trial whose removal Asaas did not take charges on day 7 a trial nobody got. The webhook
// never answers 5xx for either (failures pause the whole Asaas queue): this sweep runs them again.
//
// (a) A trial checkout carries `context.trialSweep = 'pending'` from asaas-checkout. Once a
//     `trial:<subscription>` row names the checkout, or the checkout can no longer start a trial,
//     the sweep writes why on that key and the checkout leaves the queue.
// (b) A `TRIAL_REFUSED` row whose `context.removed` is false asks Asaas for the removal again,
//     unless a charge of the subscription was paid since: that subscription stays, and its row
//     leaves the queue as `TRIAL_UNEXPECTED`.
//
// Bounded like the other guests of woovi-reconcile: `limit` rows that need Asaas per run, nothing
// starts after `budgetMs` and no Asaas call waits past it. Never throws, never grants.

/** Rows read per queue and run; rows closed without an Asaas call do not count toward `limit`. */
const TRIAL_SWEEP_SCAN = 25
/** A checkout younger than this is left to its webhook and to the buyer's browser. */
export const TRIAL_SWEEP_MIN_AGE_MS = 10 * 60_000
/** Only close an expired checkout after ruling out a linked subscription too. */
export const TRIAL_SWEEP_NO_PAYMENT_MS = 2 * 3_600_000
/** The longest a trial can wait for its start (start_membership_trial takes a first charge up to 9 days ahead). */
const TRIAL_SWEEP_MAX_AGE_MS = 9 * DAY_MS

export interface TrialSweep {
  /** Trial checkouts the sweep finished: a trial row now names them (started, refused or unexpected). */
  started: number
  /** Refused trials whose subscription Asaas removed in this run. */
  removed: number
  /** Trial checkouts closed without a trial: no account, no card charge, or too late to start. */
  closed: number
  /** Rows due that this run did not reach. */
  left: number
}

async function trialRowOfCheckout(db: BillingDbClient, checkoutId: string): Promise<boolean> {
  const { data, error } = await db.from('billing_attempts')
    .select('attempt_key')
    .eq('provider', 'asaas')
    .eq('checkout_id', checkoutId)
    .in('event_type', TRIAL_ROW_EVENTS)
    .limit(1)
  if (error) throw new Error(`trial-row-read-failed:${error.code ?? 'unknown'}`)
  return Array.isArray(data) && data.length > 0
}

/** Writes why the sweep is done with a trial checkout. Only on a row still pending. */
async function closeTrialCheckout(db: BillingDbClient, row: Record<string, unknown>, outcome: string): Promise<void> {
  const { error } = await db.from('billing_attempts')
    .update({ context: { ...record(row.context), [TRIAL_SWEEP_KEY]: outcome } })
    .eq('provider', 'asaas')
    .eq('attempt_key', String(row.attempt_key))
    .eq(`context->>${TRIAL_SWEEP_KEY}`, TRIAL_SWEEP_PENDING)
  if (error) console.warn('[member-trial] sweep: checkout not closed', error.code ?? 'unknown')
}

/** Puts a row that will run again at the back of its queue, so one stuck row never holds the rest. */
async function touchTrialRow(db: BillingDbClient, attemptKey: string): Promise<void> {
  const { error } = await db.from('billing_attempts')
    .update({ updated_at: new Date().toISOString() })
    .eq('provider', 'asaas')
    .eq('attempt_key', attemptKey)
  if (error) console.warn('[member-trial] sweep: row not moved back', error.code ?? 'unknown')
}

/** Resolves to 'timeout' once the deadline passes, whatever `work` is still doing. */
async function beforeDeadline<T>(work: Promise<T>, deadline: number | undefined): Promise<T | 'timeout'> {
  if (deadline === undefined) return await work
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), Math.max(1, deadline - Date.now())) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// https://docs.asaas.com/reference/listar-assinaturas lists no checkoutSession filter.
// Reuse pages across the checkouts in one request. A miss needs every page.
// Pages go by offset. A subscription that is added or removed between two pages shifts the next
// page, and a row can be skipped or read twice. The counts alone do not show it: one removed and
// one added keep `totalCount`. So each page starts on the last row of the page before it, and that
// row must come first again. Every page must also carry the same `totalCount`, no other id may come
// twice, and the last page must bring the count of unique ids to `totalCount`. Any other result
// throws, so a caller can never read a changed list as "no subscription".
export async function* subscriptionPages(deps: RailDeps) {
  const seen = new Set<string>()
  let total: number | undefined
  let last: string | undefined
  for (let offset = 0; ; ) {
    const page = await asaasGet({ deps }, `/subscriptions?limit=100&offset=${offset}`)
    if (!Array.isArray(page?.data) || typeof page.hasMore !== 'boolean' || (page.hasMore && page.data.length < 2)
      || !Number.isSafeInteger(page.totalCount) || (total !== undefined && page.totalCount !== total)) {
      throw new Error('incomplete-subscription-list')
    }
    total = page.totalCount as number
    const rows = page.data as Record<string, unknown>[]
    if (last !== undefined && text(record(rows[0]).id) !== last) throw new Error('incomplete-subscription-list')
    const added = last === undefined ? rows : rows.slice(1)
    for (const row of added) {
      const id = text(record(row).id)
      if (!id || seen.has(id)) throw new Error('incomplete-subscription-list')
      seen.add(id)
      last = id
    }
    if (seen.size > total || (!page.hasMore && seen.size !== total)) throw new Error('incomplete-subscription-list')
    yield added
    if (!page.hasMore) return
    offset += rows.length - 1
  }
}

export function trialPaymentList(deps: RailDeps, filter: { subscription: string } | { checkoutSession: string }) {
  return listAsaasPayments(deps.asaasApiKey ?? '', filter, ((input: RequestInfo | URL, init?: RequestInit) =>
    (deps.fetchImpl ?? fetch)(input, { ...init, signal: AbortSignal.timeout(providerTimeLeft(deps)) })) as typeof fetch)
}

/**
 * Finds the charges of a trial checkout: first by `checkoutSession` on /v3/payments, then through
 * the subscription that carries the checkout. `scanDeps` bounds the subscription list, which a miss
 * reads to the end. The direct reads keep the time of `deps`, so a long list never stops the read
 * of a checkout that Asaas finds by its filter.
 */
export function trialCheckoutLookup(deps: MemberTrialDeps, scanDeps: MemberTrialDeps = deps) {
  const pages = subscriptionPages(scanDeps)
  let failed = false
  const byCheckout = new Map<string, Record<string, unknown>>()
  return async (checkoutId: string, userId: string, trial: TrialContext) => {
    let payments: AsaasPayment[] = []
    let readFailed = false
    try {
      payments = await trialPaymentList(deps, { checkoutSession: checkoutId })
    } catch {
      readFailed = true
    }
    if (payments.some(p => p.externalReference && p.externalReference !== userId)) throw new Error('trial-charge-owner-mismatch')
    if (payments.some(p => asaasPaid(p) || (!p.deleted && p.billingType === 'CREDIT_CARD'
      && text(p.subscription) && p.dueDate === trial.firstDue))) {
      return { payments, linked: true }
    }
    // Asaas generates future charges gradually (https://docs.asaas.com/docs/faq-assinaturas).
    // An empty payment list alone cannot establish abandonment.
    while (!byCheckout.has(checkoutId)) {
      // A generator closes after throwing. Its next done result would be a false miss.
      if (failed) throw new Error('incomplete-subscription-list')
      failed = true
      const page = await pages.next()
      failed = false
      if (page.done) break
      for (const sub of page.value) {
        const session = text(sub.checkoutSession)
        if (session && !sub.deleted) byCheckout.set(session, sub)
      }
    }
    const sub = byCheckout.get(checkoutId)
    if (!sub && readFailed) throw new Error('trial-checkout-payments-unread')
    if (!sub) return { payments, linked: payments.some(p => !p.deleted && !!text(p.subscription)) }
    const id = text(sub.id)
    if (!id || sub.status !== 'ACTIVE' || (sub.externalReference && sub.externalReference !== userId)) {
      return { payments, linked: true }
    }
    const charges = await trialPaymentList(deps, { subscription: id })
    if (charges.some(p => (p.checkoutSession && p.checkoutSession !== checkoutId)
      || (p.externalReference && p.externalReference !== userId) || (p.customer && sub.customer && p.customer !== sub.customer))) {
      throw new Error('trial-charge-owner-mismatch')
    }
    return { payments: charges.map(p => cardCharge(sub, p)), linked: true }
  }
}

/** A missing payment method is safe to fill only from its own card subscription. */
export function cardCharge(subscription: Record<string, unknown>, payment: AsaasPayment): AsaasPayment {
  return subscription.billingType === 'CREDIT_CARD' && (!payment.billingType || payment.billingType === 'UNDEFINED')
    ? { ...payment, billingType: 'CREDIT_CARD' } : payment
}

export async function sweepTrialCheckouts(
  db: BillingDbClient,
  deps: MemberTrialDeps,
  options: { limit?: number; budgetMs?: number } = {},
): Promise<TrialSweep> {
  const sweep: TrialSweep = { started: 0, removed: 0, closed: 0, left: 0 }
  try {
    const limit = options.limit ?? 2
    const deadline = options.budgetMs === undefined ? undefined : Date.now() + options.budgetMs
    const timed: MemberTrialDeps = { ...deps, ...(deadline === undefined ? {} : { deadline }) }
    const outOfTime = () => deadline !== undefined && Date.now() >= deadline
    const lookup = trialCheckoutLookup(timed)
    let ran = 0
    let due = 0

    // (a) Trial checkouts with no trial row yet.
    const { data: checkouts, error: checkoutsError } = await db.from('billing_attempts')
      .select('attempt_key,user_id,checkout_id,context,created_at,updated_at')
      .eq('provider', 'asaas')
      .in('status', ['started', 'canceled'])
      .eq(`context->>${TRIAL_SWEEP_KEY}`, TRIAL_SWEEP_PENDING)
      .order('updated_at', { ascending: true })
      .limit(TRIAL_SWEEP_SCAN)
    if (checkoutsError) throw new Error(`trial-checkouts-read-failed:${checkoutsError.code ?? 'unknown'}`)
    for (const row of checkouts ?? []) {
      const now = Date.now()
      const checkoutId = text(row.checkout_id)
      const trial = trialOf(row.context)
      const created = Date.parse(String(row.created_at ?? ''))
      if (!checkoutId || row.attempt_key !== `checkout:${checkoutId}` || !trial || !Number.isFinite(created)) {
        await closeTrialCheckout(db, row, 'invalid')
        sweep.closed += 1
        continue
      }
      if (now - created < TRIAL_SWEEP_MIN_AGE_MS) continue
      if (await trialRowOfCheckout(db, checkoutId)) {
        await closeTrialCheckout(db, row, 'done')
        continue
      }
      // The account was deleted, or the first charge is no longer ahead: no trial can start now.
      const tooLate = now - created > TRIAL_SWEEP_MAX_AGE_MS || Date.parse(trialFirstChargeAt(trial.firstDue)) <= now
      if (!text(row.user_id) || tooLate) {
        const outcome = text(row.user_id) ? 'too-late' : 'no-account'
        console.error('[member-trial] sweep: trial checkout closed without a trial', JSON.stringify({ checkoutId, outcome }))
        await closeTrialCheckout(db, row, outcome)
        sweep.closed += 1
        continue
      }
      due += 1
      if (ran >= limit || outOfTime()) continue
      ran += 1
      const result = await beforeDeadline((async () => {
        let found
        try {
          found = await lookup(checkoutId, String(row.user_id), trial)
        } catch (error) {
          console.warn('[member-trial] sweep: checkout payments not read', errorMessage(error))
          return 'kept'
        }
        const charge = firstAsaasPayment(found.payments.filter((payment) =>
          !payment.deleted && payment.billingType === 'CREDIT_CARD' && !!text(payment.subscription)))
        if (!charge) {
          if (found.linked || now - created < TRIAL_SWEEP_NO_PAYMENT_MS) return 'kept'
          await closeTrialCheckout(db, row, 'no-payment')
          return 'closed'
        }
        await startCardTrial(db, { payment: charge, checkoutId }, timed)
        if (!await trialRowOfCheckout(db, checkoutId)) return 'kept'
        await closeTrialCheckout(db, row, 'done')
        return 'started'
      })(), deadline)
      if (result === 'started') sweep.started += 1
      else if (result === 'closed') sweep.closed += 1
      else {
        // A row that ran out of time stays pending and goes to the back, so it never holds the
        // queue. Each run reads the subscription list again from the first page: a list that never
        // fits in the budget keeps the row pending until it is too late, and recovery handles it.
        await touchTrialRow(db, String(row.attempt_key))
        if (result === 'timeout') break
      }
    }

    // (b) Refused trials whose subscription Asaas did not remove.
    if (!outOfTime()) {
      const { data: refused, error: refusedError } = await db.from('billing_attempts')
        .select('attempt_key,user_id,error,context,updated_at')
        .eq('provider', 'asaas')
        .eq('event_type', TRIAL_REFUSED_EVENT)
        .eq('context->>removed', 'false')
        .order('updated_at', { ascending: true })
        .limit(TRIAL_SWEEP_SCAN)
      if (refusedError) throw new Error(`refused-trials-read-failed:${refusedError.code ?? 'unknown'}`)
      for (const row of refused ?? []) {
        const attemptKey = text(row.attempt_key)
        const subscriptionId = attemptKey?.startsWith('trial:') ? text(attemptKey.slice('trial:'.length)) : undefined
        if (!attemptKey || !subscriptionId) continue
        due += 1
        if (ran >= limit || outOfTime()) continue
        ran += 1
        const context = record(row.context)
        const removal = await beforeDeadline(removeRefusedSubscription(db, {
          subscriptionId, paymentId: text(context.payment), userId: text(row.user_id),
        }, timed), deadline)
        if (removal === 'timeout') {
          // Like (a): a removal that ran out of time goes to the back, or it comes first again next run.
          await touchTrialRow(db, attemptKey)
          break
        }
        const reason = (text(row.error) ?? 'billing-trial-refused').split(' | ')[0]
        if (removal === 'paid') {
          console.warn('[member-trial] sweep: refused trial already paid, subscription kept', JSON.stringify({ subscriptionId, reason }))
          const { error } = await db.from('billing_attempts')
            .update({ event_type: TRIAL_UNEXPECTED_EVENT, error: `already-paid | ${reason}`, updated_at: new Date().toISOString() })
            .eq('provider', 'asaas')
            .eq('attempt_key', attemptKey)
          if (error) console.error('[member-trial] sweep: kept subscription not recorded', error.code ?? 'unknown')
        } else if (removal.removed) {
          sweep.removed += 1
          console.warn('[member-trial] sweep: refused trial removed', JSON.stringify({ subscriptionId, reason }))
          await closeRemovedSubscriptionCharges(db, subscriptionId)
          const { error } = await db.from('billing_attempts')
            .update({ context: { ...context, removed: true }, error: reason, updated_at: new Date().toISOString() })
            .eq('provider', 'asaas')
            .eq('attempt_key', attemptKey)
          if (error) console.error('[member-trial] sweep: removal not recorded', error.code ?? 'unknown')
        } else {
          console.error('[member-trial] sweep: refused trial still NOT removed', JSON.stringify({ subscriptionId, removal: removal.reason, detail: removal.detail }))
          const { error } = await db.from('billing_attempts')
            .update({
              error: `${reason} | ${removal.reason}${removal.detail ? ` | ${removal.detail}` : ''}`.slice(0, 300),
              updated_at: new Date().toISOString(),
            })
            .eq('provider', 'asaas')
            .eq('attempt_key', attemptKey)
          if (error) console.warn('[member-trial] sweep: row not moved back', error.code ?? 'unknown')
        }
      }
    }
    sweep.left = Math.max(0, due - ran)
    if (due || sweep.closed) console.log('[member-trial] sweep', JSON.stringify({ due, ...sweep }))
  } catch (error) {
    console.error('[member-trial] sweep stopped', errorMessage(error))
  }
  return sweep
}
