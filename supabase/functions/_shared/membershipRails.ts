// What a paid plan changes on the rails the account already pays on.
//
// 1. A card plan that bills a promo price in its first cycle (Black Friday) renews at full price:
//    once the first payment is granted, the Asaas subscription moves to the renewal plan's price and
//    a plan-switch audit row makes every later renewal of that subscription map to the renewal plan.
// 2. A plan that covers the member clock and renews on its own (or lasts a year) replaces the
//    monthly rail the account paid on before, so the player never pays twice: the Asaas subscription
//    is paused (the same INACTIVE the player's own cancel uses) and the Woovi Pix mandate cancelled.
//    A lifetime plan does the same: nothing it pays for is left to renew. The lifetime Membro
//    plan pays for the member clock only, so a rail that bills Patrono keeps running next to it
//    and the account stays a Patron (`brPlanKeepsRail`); the lifetime Patrono ends every rail.
// 3. One card subscription per account: a new one, once its first payment is granted, takes the place
//    of the one the account held when it opened the checkout, which is removed at Asaas
//    (`replaceCardSubscription`).
// 4. No rail left charging for what a new one covers, across the two providers. A plain card
//    subscription (Asaas) or Pix Automático mandate (Woovi), once its first payment is granted,
//    takes the place of the rail the account paid on at the other provider when it opened the
//    checkout, when the new plan covers what that one bills: the card subscription is removed at
//    Asaas (`replaceCardSubscription`) or the mandate cancelled at Woovi (`replacePixMandate`).
//    A Patrono plan covers both tiers, so it ends a member rail too; a member plan ends a member
//    rail only, and a Patrono rail keeps running next to it (`brRailSwitchEnds`).
//
// They all run after the grant, never before it, and never undo or delay access: every failure is
// logged and leaves an audit row, and every step is idempotent, so the next webhook, status poll or
// reconcile of the same payment runs it again.
//
// The renewal price is also retried without a new event of the payment: its failure row stays
// pending (`RAIL_STEP_FAILED`) until a run finishes the step and closes it (`RAIL_STEP_DONE`), or
// finds the subscription paused, expired or removed and closes it for good (`RAIL_STEP_CLOSED`).
// `retryRenewalPriceSteps` is that run. It only repeats the provider step and never grants.
//
// Asaas refuses a new price on a card subscription that has a paid invoice, which is every
// subscription sold through its hosted Checkout. Such a subscription keeps the promo price for
// good, so the step moves each invoice to the renewal price by itself, as Asaas generates it, and
// its row waits in between (`RAIL_STEP_WAITING`) instead of failing every day.
import type { BillingDbClient } from './billing.ts'
import {
  brPlanEndsStripeRail,
  brPlanFromAmount,
  brPlanFromKey,
  brPlanKeepsRail,
  brPlanSwitchesRail,
  brRailSwitchEnds,
  brRenewalPlan,
  type BrCheckoutPlan,
  type MembershipTier,
} from './brPlans.ts'
import { wooviApiBaseUrl, WooviApiError, wooviApiRequest, wooviText } from './woovi.ts'
import { errorMessage, errorName } from './errorLabel.ts'

const ASAAS_API = 'https://api.asaas.com/v3'
const PROVIDER_TIMEOUT_MS = 15_000

/** A step that failed after the grant and still has to run. */
export const RAIL_STEP_FAILED = 'RAIL_STEP_FAILED'
/** A failed step that a later run finished. Its row turns `ignored`, never `approved`. */
export const RAIL_STEP_DONE = 'RAIL_STEP_DONE'
/**
 * A step that will not run again: the subscription it would change no longer charges. Its row
 * turns `ignored` and keeps the reason in `error`. Only a resumed subscription reopens it.
 */
export const RAIL_STEP_CLOSED = 'RAIL_STEP_CLOSED'
/**
 * A step that waits by design. Asaas refused the renewal price on the subscription, so each of
 * its invoices gets that price by itself when Asaas generates it. The row is `ignored`, not an
 * error, keeps what Asaas answered in `error` and, in `context`, when a run looks at it again.
 */
export const RAIL_STEP_WAITING = 'RAIL_STEP_WAITING'
const RENEWAL_PRICE_STEP = 'renewal-price'
const RETRY_FIRST_MS = 5 * 60_000
const RETRY_MAX_MS = 24 * 3_600_000
const DAY_MS = 24 * 3_600_000
// Asaas generates each charge of a subscription 40 days before it is due (the account setting
// offers 40, 14 or 7). A waiting step sleeps until 60 days before the next due date: no Asaas call
// and no row of a round is spent on it before an invoice can exist.
const INVOICE_LOOK_AHEAD_MS = 60 * DAY_MS
// From then on, and while an invoice waits to be charged, it looks once a day.
const INVOICE_LOOK_EVERY_MS = DAY_MS
// How many pending steps one run looks at, and how many the maintenance report reads at Asaas.
const RETRY_SCAN = 100
const REPORT_STEPS = 20

export interface ReplacedRails {
  /** The Asaas card subscription the account paid on when it opened the checkout. */
  asaas?: string
  /** The Woovi Pix Automático mandate the account paid on when it opened the checkout. */
  woovi?: string
  /** The Stripe customer the account paid on when it opened the checkout (`_shared/stripeMemberRail.ts`). */
  stripe?: string
}

export interface RailDeps {
  asaasApiKey?: string
  wooviApiUrl?: string
  wooviAppId?: string
  /** The Stripe secret key: only the step that ends a Stripe subscription uses it (`_shared/stripeMemberRail.ts`). */
  stripeApiKey?: string
  fetchImpl?: typeof fetch
  /** When the caller's time ends (epoch ms). No provider call of a step, Asaas or Woovi, waits past it. */
  deadline?: number
}

/**
 * `closed`: the step will not run, the subscription it would change no longer charges.
 * `waiting`: the subscription keeps its promo price and every invoice Asaas generated so far
 * holds the renewal price; the step looks again when the next one can exist.
 */
export type RailStepResult = 'done' | 'already' | 'skipped' | 'failed' | 'closed' | 'waiting'

export interface RailReplacementResult {
  asaas?: RailStepResult
  woovi?: RailStepResult
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function cents(value: unknown): number | null {
  const amount = Number(value)
  return Number.isFinite(amount) ? Math.round(amount * 100) : null
}

/** The rails a checkout attempt recorded (billing_attempts.context.replaces). */
export function replacedRailsOf(context: unknown): ReplacedRails {
  const replaces = record(record(context).replaces)
  const asaas = text(replaces.asaas)
  const woovi = text(replaces.woovi)
  const stripe = text(replaces.stripe)
  return { ...(asaas ? { asaas } : {}), ...(woovi ? { woovi } : {}), ...(stripe ? { stripe } : {}) }
}

/**
 * The Stripe customer the account pays on, for the checkout of a plan that ends its Stripe
 * subscription once paid (`brPlanEndsStripeRail`, `_shared/stripeMemberRail.ts`). The server reads
 * it at checkout time, like the other rails of `context.replaces`; whether a subscription of that
 * customer still charges is asked of Stripe at the payment. Undefined for any other plan and for
 * an account with no Stripe customer. A read that fails keeps the sale and names nothing.
 */
export async function heldStripeCustomer(db: BillingDbClient, userId: string, plan: BrCheckoutPlan): Promise<string | undefined> {
  if (!brPlanEndsStripeRail(plan)) return undefined
  try {
    const { data, error } = await db.from('profiles').select('stripe_customer_id').eq('id', userId).maybeSingle()
    if (error) console.warn('[membership-rails] held Stripe customer not read', error.code ?? 'unknown')
    return error ? undefined : text(record(data).stripe_customer_id)
  } catch {
    console.warn('[membership-rails] held Stripe customer not read', 'read-threw')
    return undefined
  }
}

export function railDepsFromEnv(): RailDeps {
  const env = (name: string) => {
    try {
      return (globalThis as { Deno?: { env: { get: (key: string) => string | undefined } } }).Deno?.env.get(name)
    } catch (error) {
      console.warn('[membership-rails] env not read', name, errorName(error))
      return undefined
    }
  }
  return {
    asaasApiKey: text(env('ASAAS_API_KEY')),
    wooviApiUrl: text(env('WOOVI_API_URL')),
    wooviAppId: text(env('WOOVI_APP_ID')),
    stripeApiKey: text(env('STRIPE_SECRET_KEY')),
  }
}

/** A step failure: a stable reason code plus what the provider answered, when it answered. */
class RailStepError extends Error {
  constructor(reason: string, readonly detail?: string) {
    super(reason)
  }
}

/** The step has nothing left to change and must not be retried. The message is the reason. */
class RailStepClosed extends Error {}

/** A provider call gets 15 s, or what is left of the caller's time when that is less (in ms). */
export function providerTimeLeft(deps: RailDeps): number {
  const left = deps.deadline === undefined ? PROVIDER_TIMEOUT_MS : deps.deadline - Date.now()
  return Math.max(1, Math.min(PROVIDER_TIMEOUT_MS, left))
}

function providerTimeout(deps: RailDeps): AbortSignal {
  return AbortSignal.timeout(providerTimeLeft(deps))
}

/** The caller's time has ended: nothing more is asked of a provider. */
export function outOfTime(deps: RailDeps): boolean {
  return deps.deadline !== undefined && Date.now() >= deps.deadline
}

/** What a maintenance view says of a provider it did not read because the call's time had ended. */
export const NOT_READ_OUT_OF_TIME = 'not-read-out-of-time'

/** Provider error text is stored and logged, so anything shaped like personal data leaves first. */
function withoutPersonalData(value: string): string {
  return value
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/\bcus_\w+/g, 'cus_<id>')
    // CPF, CNPJ, phone and card numbers, with or without their punctuation.
    .replace(/\d[\d.\-/ ()]{3,}\d/g, (match) => match.replace(/\D/g, '').length >= 5 ? '<number>' : match)
    .replace(/\s+/g, ' ')
    .trim()
}

interface AsaasError {
  code?: string
  description?: string
}

/**
 * What Asaas answered to a call it refused: its error list (`{ errors: [{ code, description }] }`)
 * as it sent it, and `detail`, the text of the first three without personal data, which is what
 * may be stored and logged. No `detail` when the body is empty.
 */
async function asaasRefusal(response: Response): Promise<{ errors: AsaasError[]; detail?: string }> {
  const raw = await response.text().catch(() => '')
  if (!raw.trim()) return { errors: [] }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return { errors: [], detail: 'non-json-body' }
  }
  const listed = record(body).errors
  const errors: AsaasError[] = (Array.isArray(listed) ? listed : []).map((entry) => {
    const item = record(entry)
    return { code: text(item.code), description: text(item.description) }
  })
  const parts = errors.slice(0, 3).map((item) => [item.code, item.description].filter(Boolean).join(': ')).filter(Boolean)
  return { errors, detail: parts.length ? withoutPersonalData(parts.join(' | ')).slice(0, 200) : 'no-error-list' }
}

/**
 * Why Asaas refused a call: the codes and descriptions of its error list (`{ errors: [{ code,
 * description }] }`), without personal data. Undefined when the body is empty.
 */
export async function asaasErrorDetail(response: Response): Promise<string | undefined> {
  return (await asaasRefusal(response)).detail
}

/**
 * The one refusal that sends a renewal-price step to the invoices: Asaas does not change the
 * price of a card subscription that has a paid invoice. Production got it on 17/11/2026 as
 * `invalid_value`, "Não é possível alterar o valor de assinaturas via cartão de crédito que já
 * possuam faturas pagas". The code and those words must both be there. Any other answer is not
 * known to hold for good, so it stays a failure that someone reads.
 */
function refusedForPaidInvoices(errors: AsaasError[]): boolean {
  return errors.some((item) => item.code === 'invalid_value' && /faturas\s+pagas/i.test(item.description ?? ''))
}

interface RailFailure {
  userId: string
  plan: string
  step: string
}

function railFailureKey(input: RailFailure): string {
  return `rail:${input.step}:${input.userId}:${input.plan}`
}

/**
 * One audit row per failed step, so a lost side effect is visible in billing_attempts. The row is
 * pending (a retry takes it) unless `closed` says the step will not run again.
 */
async function recordRailFailure(
  db: BillingDbClient,
  provider: 'asaas' | 'woovi',
  input: RailFailure & {
    reason: string; detail?: string; subscriptionId?: string; checkoutId?: string; closed?: boolean
    /** The subscription refused the price: the next runs go straight to its invoices. */
    byInvoice?: boolean
  },
): Promise<void> {
  const { error } = await db.from('billing_attempts').upsert({
    provider,
    attempt_key: railFailureKey(input),
    user_id: input.userId,
    plan: input.plan,
    // What a retry needs to find the provider object again.
    ...(input.subscriptionId ? { subscription_id: input.subscriptionId } : {}),
    ...(input.checkoutId ? { checkout_id: input.checkoutId } : {}),
    status: input.closed ? 'ignored' : 'error',
    provider_status: input.closed ? RAIL_STEP_CLOSED : RAIL_STEP_FAILED,
    event_type: input.step,
    error: (input.detail ? `${input.reason} | ${input.detail}` : input.reason).slice(0, 300),
    // Left out otherwise, so the row keeps the mark an earlier run put there.
    ...(input.byInvoice ? { context: { renewalByInvoice: true } } : {}),
    currency: 'BRL',
    updated_at: new Date().toISOString(),
  }, { onConflict: 'provider,attempt_key' })
  if (error) console.warn('[membership-rails] failure evidence not saved', error.code ?? 'unknown')
}

/**
 * The step did all it can for now: the subscription keeps its promo price and no invoice below
 * the renewal price is left. The row waits (`RAIL_STEP_WAITING`) until `lookAt`, or a day when
 * there is no date. `reason` replaces what the row says; without it the text stays as it is.
 */
async function recordRailWaiting(
  db: BillingDbClient,
  input: RailFailure & { subscriptionId: string; checkoutId?: string; reason?: string; detail?: string; lookAt?: string },
): Promise<void> {
  const { error } = await db.from('billing_attempts').upsert({
    provider: 'asaas',
    attempt_key: railFailureKey(input),
    user_id: input.userId,
    plan: input.plan,
    subscription_id: input.subscriptionId,
    ...(input.checkoutId ? { checkout_id: input.checkoutId } : {}),
    status: 'ignored',
    provider_status: RAIL_STEP_WAITING,
    event_type: input.step,
    ...(input.reason ? { error: (input.detail ? `${input.reason} | ${input.detail}` : input.reason).slice(0, 300) } : {}),
    context: { renewalByInvoice: true, ...(input.lookAt ? { lookAt: input.lookAt } : {}) },
    currency: 'BRL',
    updated_at: new Date().toISOString(),
  }, { onConflict: 'provider,attempt_key' })
  if (error) console.warn('[membership-rails] waiting step not saved', error.code ?? 'unknown')
}

/** What the row of a step holds from its earlier runs, when it has one. Never throws. */
async function railStepRow(db: BillingDbClient, input: RailFailure): Promise<{ byInvoice: boolean; waiting: boolean }> {
  const { data, error } = await db.from('billing_attempts')
    .select('provider_status,context')
    .eq('provider', 'asaas')
    .eq('attempt_key', railFailureKey(input))
    .maybeSingle()
  if (error && error.code !== 'PGRST116') console.warn('[membership-rails] step row not read', error.code ?? 'unknown')
  return {
    byInvoice: record(record(data).context).renewalByInvoice === true,
    waiting: record(data).provider_status === RAIL_STEP_WAITING,
  }
}

/**
 * The step ran: its failure row, when one is pending, stops asking for a retry. A row closed
 * because the subscription had stopped is marked done too, so it no longer reads as a price left behind.
 */
async function closeRailFailure(db: BillingDbClient, provider: 'asaas' | 'woovi', input: RailFailure): Promise<void> {
  const { error } = await db.from('billing_attempts').update({
    status: 'ignored',
    provider_status: RAIL_STEP_DONE,
    error: null,
    updated_at: new Date().toISOString(),
  }).eq('provider', provider).eq('attempt_key', railFailureKey(input)).in('provider_status', [RAIL_STEP_FAILED, RAIL_STEP_CLOSED, RAIL_STEP_WAITING])
  if (error) console.warn('[membership-rails] failure row not closed', error.code ?? 'unknown')
}

async function asaasSubscription(
  id: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
): Promise<Record<string, unknown> | null> {
  const response = await fetchImpl(`${ASAAS_API}/subscriptions/${encodeURIComponent(id)}`, {
    headers: { access_token: apiKey },
    signal,
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`asaas-subscription-read-http-${response.status}`)
  return record(await response.json().catch(() => ({})))
}

/**
 * Why a subscription no longer charges, when it does not: Asaas does not know it (`null`), it was
 * removed, it ran out, or it is paused (the player's cancel and a replaced rail both pause).
 */
function asaasSubscriptionStopped(current: Record<string, unknown> | null): string | undefined {
  if (!current) return 'asaas-subscription-not-found'
  if (current.deleted === true) return 'asaas-subscription-deleted'
  const status = text(current.status)?.toUpperCase()
  if (status === 'INACTIVE') return 'asaas-subscription-inactive'
  if (status === 'EXPIRED') return 'asaas-subscription-expired'
  return undefined
}

/** The charges Asaas already generated for a subscription and has not billed yet. */
async function asaasPendingPayments(
  id: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
): Promise<Record<string, unknown>[]> {
  const url = new URL(`${ASAAS_API}/payments`)
  url.searchParams.set('subscription', id)
  url.searchParams.set('status', 'PENDING')
  url.searchParams.set('limit', '20')
  const listed = await fetchImpl(url, { headers: { access_token: apiKey }, signal })
  if (!listed.ok) throw new Error(`asaas-pending-list-http-${listed.status}`)
  const body = record(await listed.json().catch(() => ({})))
  // Ignore anything the provider filter let through: another subscription or a non-pending charge.
  return (Array.isArray(body.data) ? body.data.map(record) : []).filter((payment) =>
    !!text(payment.id) && payment.subscription === id && text(payment.status)?.toUpperCase() === 'PENDING')
}

/**
 * Gives each pending invoice of a promo subscription the renewal price by itself, for a
 * subscription Asaas does not let change price. Only an invoice at the promo price moves, by card
 * and due more than a day from now; its due date and method go back as they are, so nothing is
 * charged sooner. Each one is read back. An invoice with any other value is not this step's to
 * change. Every invoice is tried before the first problem is thrown.
 */
async function moveInvoicesToRenewalPrice(
  input: { subscriptionId: string; plan: BrCheckoutPlan; renewal: BrCheckoutPlan; pending: Record<string, unknown>[] },
  apiKey: string,
  fetchImpl: typeof fetch,
  deps: RailDeps,
): Promise<number> {
  const promoCents = Math.round(input.plan.amount * 100)
  const renewalCents = Math.round(input.renewal.amount * 100)
  let moved = 0
  let problem: unknown
  for (const invoice of input.pending) {
    try {
      const value = cents(invoice.value)
      if (value === renewalCents) continue
      const id = String(invoice.id)
      const dueDate = text(invoice.dueDate)?.slice(0, 10)
      const dueAt = Date.parse(`${dueDate}T00:00:00Z`)
      if (value !== promoCents || invoice.billingType !== 'CREDIT_CARD' || !Number.isFinite(dueAt)) {
        throw new RailStepError('asaas-renewal-invoice-unexpected',
          `value ${value === null ? 'unknown' : value / 100}, ${text(invoice.billingType) ?? 'no method'}, due ${dueDate ?? 'unknown'}`)
      }
      // Asaas charges the card on the due date. An invoice that close is not changed under it.
      if (dueAt - Date.now() <= DAY_MS) throw new RailStepError('asaas-renewal-invoice-due', `due ${dueDate}`)
      const url = `${ASAAS_API}/payments/${encodeURIComponent(id)}`
      // The three fields Asaas requires on every update of a charge (`asaasPromoInvoice.ts`).
      const response = await fetchImpl(url, {
        method: 'PUT',
        headers: { access_token: apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ billingType: 'CREDIT_CARD', value: input.renewal.amount, dueDate, description: input.renewal.itemDescription }),
        signal: providerTimeout(deps),
      })
      if (!response.ok) throw new RailStepError(`asaas-renewal-invoice-update-http-${response.status}`, await asaasErrorDetail(response))
      const read = await fetchImpl(url, { headers: { access_token: apiKey }, signal: providerTimeout(deps) })
      if (!read.ok) throw new Error(`asaas-renewal-invoice-read-http-${read.status}`)
      const after = record(await read.json().catch(() => ({})))
      if (cents(after.value) !== renewalCents || text(after.dueDate)?.slice(0, 10) !== dueDate || text(after.status)?.toUpperCase() !== 'PENDING') {
        throw new RailStepError('asaas-renewal-invoice-unchanged',
          `value ${cents(after.value) === null ? 'unknown' : cents(after.value)! / 100}, ${text(after.status) ?? 'no status'}, due ${text(after.dueDate) ?? 'unknown'}`)
      }
      moved += 1
      // The line to look for when Asaas generates the invoice of a renewal: what it was born with
      // and what Asaas reads back for it now.
      console.log('[membership-rails] renewal-invoice', JSON.stringify({
        subscription: input.subscriptionId, invoice: id, plan: input.plan.key, renewalPlan: input.renewal.key,
        dueDate, valueBefore: promoCents / 100, valueNow: renewalCents / 100,
      }))
    } catch (error) {
      problem ??= error
    }
  }
  if (problem) throw problem
  return moved
}

/**
 * Moves a Black Friday card subscription to its renewal price after the promo cycle was paid, and
 * records the switch so later renewals map to the full-price plan. Only the promo price moves: a
 * value another flow set since (a plan change) is left alone and reported. `updatePendingPayments`
 * goes only when Asaas already generated the next charge (the monthly plan), to reprice it too;
 * the promo charge itself is paid by now.
 *
 * A subscription that no longer charges (paused, expired, removed or unknown to Asaas) ends the
 * step: its row closes with the reason (`RAIL_STEP_CLOSED`) and no retry takes it again. Resuming
 * the subscription reopens it (`reopenRenewalPriceStep`).
 *
 * When Asaas refuses the price because the subscription has a paid invoice (HTTP 400 with that
 * refusal, `refusedForPaidInvoices`), the subscription stays as it is and its pending invoices
 * move instead (`moveInvoicesToRenewalPrice`). The step then waits (`RAIL_STEP_WAITING`) and no
 * plan switch is recorded: the subscription never switched, and its next invoice is born at the
 * promo price again. From then on a run goes straight to the invoices; `askSubscription` (the
 * maintenance call) sends the price to the subscription once more. Any other answer, another
 * HTTP 400 included, is a failure like the rest: the row stays pending and is retried.
 */
export async function moveToRenewalPrice(
  db: BillingDbClient,
  input: { userId: string; plan: BrCheckoutPlan; subscriptionId: string; checkoutId?: string; askSubscription?: boolean },
  deps: RailDeps,
): Promise<RailStepResult> {
  const renewal = brRenewalPlan(input.plan.key)
  if (!renewal) return 'skipped'
  const fetchImpl = deps.fetchImpl ?? fetch
  const switchKey = `plan-switch:${input.subscriptionId}`
  const failure: RailFailure = { userId: input.userId, plan: input.plan.key, step: RENEWAL_PRICE_STEP }
  // Whether the subscription refused the price, now or on an earlier run.
  let byInvoice = false
  try {
    // One switch per subscription. Once it is recorded, a late event of the first payment must not
    // undo a price the player changed since (a scheduled downgrade).
    const { data: switched, error: switchedError } = await db.from('billing_attempts')
      .select('attempt_key')
      .eq('provider', 'asaas')
      .eq('attempt_key', switchKey)
      .maybeSingle()
    if (switchedError && switchedError.code !== 'PGRST116') throw new Error(`plan-switch-read-failed:${switchedError.code ?? 'unknown'}`)
    if (switched) {
      await closeRailFailure(db, 'asaas', failure)
      return 'already'
    }
    const { data: profile, error: profileReadError } = await db.from('profiles')
      .select('pending_plan_change')
      .eq('id', input.userId)
      .maybeSingle()
    if (profileReadError) throw new Error(`profile-read-failed:${profileReadError.code ?? 'unknown'}`)
    // A scheduled downgrade already set the next price. Record the switch and leave the price alone.
    const keepPrice = !!text(profile?.pending_plan_change)
    if (!keepPrice && !deps.asaasApiKey) throw new Error('asaas-not-configured')
    const current = keepPrice || !deps.asaasApiKey
      ? null
      : await asaasSubscription(input.subscriptionId, deps.asaasApiKey, fetchImpl, providerTimeout(deps))
    let result: RailStepResult = 'already'
    const before = current ? cents(current.value) : null
    const renewalCents = Math.round(renewal.amount * 100)
    // Nothing to move on a subscription that no longer charges, and nothing a retry could change.
    // One that already holds the renewal price is recorded as switched below, stopped or not.
    const stopped = keepPrice || before === renewalCents ? undefined : asaasSubscriptionStopped(current)
    if (stopped) throw new RailStepClosed(stopped)
    let nextDueDate = text(current?.nextDueDate)
    let pendingRepriced = 0
    if (current && deps.asaasApiKey && before !== renewalCents) {
      // This step can run long after the payment (a retry). A price that is no longer the promo
      // one was changed by something else since, and is not this step's to overwrite.
      if (before !== Math.round(input.plan.amount * 100)) {
        throw new RailStepError('asaas-subscription-value-unexpected', `value ${before === null ? 'unknown' : before / 100}`)
      }
      const pending = await asaasPendingPayments(input.subscriptionId, deps.asaasApiKey, fetchImpl, providerTimeout(deps))
      const row = await railStepRow(db, failure)
      byInvoice = row.byInvoice && !input.askSubscription
      let refusal: RailStepError | undefined
      if (!byInvoice) {
        const url = `${ASAAS_API}/subscriptions/${encodeURIComponent(input.subscriptionId)}`
        const response = await fetchImpl(url, {
          method: 'PUT',
          headers: { access_token: deps.asaasApiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            value: renewal.amount,
            description: renewal.itemDescription,
            ...(pending.length ? { updatePendingPayments: true } : {}),
          }),
          signal: providerTimeout(deps),
        })
        // Asaas explains a refusal in the body. Without it a 400 cannot be told apart from another.
        if (!response.ok) {
          const answer = await asaasRefusal(response)
          refusal = new RailStepError(`asaas-subscription-update-http-${response.status}`, answer.detail)
          // Only the refusal for paid invoices sends the step to the invoices. An Asaas that is
          // down, or that refuses for any other reason, leaves a failure that is tried again.
          if (response.status !== 400 || !refusedForPaidInvoices(answer.errors)) throw refusal
          byInvoice = true
          console.warn('[membership-rails] renewal-price refused on the subscription, its invoices move instead', JSON.stringify({
            subscription: input.subscriptionId, plan: input.plan.key, reason: refusal.message, detail: refusal.detail,
          }))
        } else {
          // Asaas has changed which update fields it honors before; read the price back.
          const after = await asaasSubscription(input.subscriptionId, deps.asaasApiKey, fetchImpl, providerTimeout(deps))
          if (cents(after?.value) !== renewalCents) throw new Error('asaas-subscription-value-unchanged')
          nextDueDate = text(after?.nextDueDate) ?? nextDueDate
          pendingRepriced = pending.length
          result = 'done'
        }
      }
      if (byInvoice) {
        const moved = await moveInvoicesToRenewalPrice(
          { subscriptionId: input.subscriptionId, plan: input.plan, renewal, pending }, deps.asaasApiKey, fetchImpl, deps,
        )
        // While an invoice waits to be charged the step looks again tomorrow. With none, nothing
        // can change before Asaas generates the next one, some weeks before `nextDueDate`.
        const nextDueAt = Date.parse(`${nextDueDate?.slice(0, 10)}T00:00:00Z`)
        const lookAt = pending.length || !Number.isFinite(nextDueAt) ? undefined : new Date(nextDueAt - INVOICE_LOOK_AHEAD_MS).toISOString()
        console.log('[membership-rails] renewal-price', JSON.stringify({
          subscription: input.subscriptionId,
          plan: input.plan.key,
          renewalPlan: renewal.key,
          result: 'waiting',
          valueBefore: before / 100,
          valueNow: before / 100,
          nextDueDate,
          pendingInvoices: pending.length,
          invoicesMoved: moved,
          ...(lookAt ? { lookAt } : {}),
        }))
        await recordRailWaiting(db, {
          ...failure, subscriptionId: input.subscriptionId, checkoutId: input.checkoutId, lookAt,
          // What Asaas answered to the subscription stays on the row while it waits. A run that
          // did not ask keeps that text, unless the row held a failure that is over now.
          ...(refusal ? { reason: refusal.message, detail: refusal.detail } : row.waiting ? {} : { reason: 'asaas-subscription-price-refused' }),
        })
        return 'waiting'
      }
    }
    // The line to look for after the first real card sale of each promo plan (no sandbox exists for
    // this account): the subscription, the price Asaas held before, the price it reads back now and
    // the date of its next charge.
    console.log('[membership-rails] renewal-price', JSON.stringify({
      subscription: input.subscriptionId,
      plan: input.plan.key,
      renewalPlan: renewal.key,
      result: keepPrice ? 'kept-scheduled-downgrade' : result,
      valueBefore: before === null ? null : before / 100,
      valueNow: keepPrice ? null : renewal.amount,
      nextDueDate,
      ...(pendingRepriced ? { pendingRepriced } : {}),
    }))
    // resolveBillingPlan picks the newest attempt of a checkout or subscription. This row makes every
    // renewal of this subscription map to the full-price plan. `ignored` keeps it out of the
    // abandoned-checkout funnel.
    const { error } = await db.from('billing_attempts').upsert({
      provider: 'asaas',
      attempt_key: switchKey,
      user_id: input.userId,
      checkout_id: input.checkoutId,
      subscription_id: input.subscriptionId,
      plan: renewal.key,
      tier: renewal.tier,
      status: 'ignored',
      provider_status: 'RENEWAL_PRICE',
      event_type: 'PROMO_RENEWAL_PRICE',
      amount: renewal.amount,
      currency: 'BRL',
      updated_at: new Date().toISOString(),
    }, { onConflict: 'provider,attempt_key' })
    if (error) throw new Error(`plan-switch-not-saved:${error.code ?? 'unknown'}`)
    if (!keepPrice) {
      const { error: profileError } = await db.from('profiles')
        .update({ asaas_plan: renewal.key })
        .eq('id', input.userId)
        .eq('asaas_subscription_id', input.subscriptionId)
      if (profileError) console.warn('[membership-rails] asaas_plan not saved', profileError.code ?? 'unknown')
    }
    await closeRailFailure(db, 'asaas', failure)
    return result
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'renewal-price-failed'
    if (error instanceof RailStepClosed) {
      console.warn('[membership-rails] renewal-price closed', JSON.stringify({ subscription: input.subscriptionId, plan: input.plan.key, reason }))
      await recordRailFailure(db, 'asaas', { ...failure, reason, subscriptionId: input.subscriptionId, checkoutId: input.checkoutId, closed: true })
      return 'closed'
    }
    const detail = error instanceof RailStepError ? error.detail : undefined
    console.error('[membership-rails] renewal-price FAILED', JSON.stringify({ subscription: input.subscriptionId, plan: input.plan.key, reason, detail }))
    await recordRailFailure(db, 'asaas', { ...failure, reason, detail, subscriptionId: input.subscriptionId, checkoutId: input.checkoutId, byInvoice })
    return 'failed'
  }
}

/** A renewal-price step that is not over: it failed after the grant, or it waits for an invoice. */
export interface PendingRenewalPriceStep {
  userId: string
  plan: BrCheckoutPlan
  /** `waiting`: the subscription keeps the promo price and its invoices are moved one by one. */
  state: 'failed' | 'waiting'
  /** Missing when it cannot be told which subscription the step belongs to (`unresolved` says why). */
  subscriptionId?: string
  checkoutId?: string
  unresolved?: string
  error?: string
  failedAt?: string
  lastAttemptAt?: string
  /** When the step may run again (epoch ms). */
  dueAt: number
  /** A waiting step: the day it starts looking for the next invoice, when it has one. */
  lookAt?: string
}

/** A failing step waits as long as it has been failing: 5 min, 10, 20 ... up to once a day. */
export function railRetryDueAt(row: { created_at?: unknown; updated_at?: unknown }): number {
  const last = Date.parse(String(row.updated_at ?? ''))
  if (!Number.isFinite(last)) return 0
  const first = Date.parse(String(row.created_at ?? ''))
  const failingFor = Number.isFinite(first) ? Math.max(0, last - first) : 0
  return last + Math.min(RETRY_MAX_MS, Math.max(RETRY_FIRST_MS, failingFor))
}

/**
 * A waiting step is looked at once a day, and not before the day its row names (`context.lookAt`,
 * some weeks before the next invoice is due): until then no run reads Asaas for it.
 */
export function railWaitingDueAt(row: { updated_at?: unknown; context?: unknown }): number {
  const last = Date.parse(String(row.updated_at ?? ''))
  if (!Number.isFinite(last)) return 0
  const lookAt = Date.parse(String(record(row.context).lookAt ?? ''))
  return Math.max(last + INVOICE_LOOK_EVERY_MS, Number.isFinite(lookAt) ? lookAt : 0)
}

/**
 * Failure rows written before they carried the subscription: it is the one the approved payments
 * of that plan belong to. Two subscriptions for one account and plan are not guessed between.
 */
async function promoSubscriptionOf(
  db: BillingDbClient,
  userId: string,
  planKey: string,
): Promise<{ subscriptionId?: string; checkoutId?: string; unresolved?: string }> {
  const { data, error } = await db.from('billing_attempts')
    .select('subscription_id,checkout_id')
    .eq('provider', 'asaas')
    .eq('user_id', userId)
    .eq('plan', planKey)
    .eq('status', 'approved')
    .order('created_at', { ascending: true })
    .limit(20)
  if (error) return { unresolved: `payment-read-failed:${error.code ?? 'unknown'}` }
  const found = new Map<string, string | undefined>()
  for (const row of data ?? []) {
    const id = text(row.subscription_id)
    if (id && !found.has(id)) found.set(id, text(row.checkout_id))
  }
  if (found.size !== 1) return { unresolved: found.size ? 'subscription-ambiguous' : 'subscription-unknown' }
  const [[subscriptionId, checkoutId]] = [...found]
  return { subscriptionId, checkoutId }
}

/**
 * The renewal-price steps that are not over: the failed ones, the one that has waited longest
 * first, then the ones that wait for an invoice. Each kind is read by itself (`limit` rows of
 * each), so steps that sleep for months never push a failed one out of the list.
 *
 * The waiting ones come the nearest invoice first: the rows with an invoice already generated
 * (they name no day, `context.lookAt`), then by the day each one starts to look, which is its
 * next due date less 60 days; among equals, the one not looked at for longest. So a step that
 * sleeps for a year never stands before one whose invoice is near. With `dueBy` (a scheduled
 * round, epoch ms) the rows looked at less than a day before it are left out, as they are not
 * due: every row of the list that is due then stands before every row that is not, and a full
 * list is a list of due rows.
 */
export async function pendingRenewalPriceSteps(
  db: BillingDbClient,
  limit = RETRY_SCAN,
  options: { dueBy?: number } = {},
): Promise<PendingRenewalPriceStep[]> {
  const steps: PendingRenewalPriceStep[] = []
  for (const providerStatus of [RAIL_STEP_FAILED, RAIL_STEP_WAITING]) {
    const waiting = providerStatus === RAIL_STEP_WAITING
    let query = db.from('billing_attempts')
      .select('user_id,plan,subscription_id,checkout_id,error,context,created_at,updated_at')
      .eq('provider', 'asaas')
      .eq('provider_status', providerStatus)
      .eq('event_type', RENEWAL_PRICE_STEP)
    if (waiting) {
      if (options.dueBy !== undefined) query = query.lte('updated_at', new Date(options.dueBy - INVOICE_LOOK_EVERY_MS).toISOString())
      // `lookAt` is an ISO time, so its text sorts by date.
      query = query.order('context->>lookAt', { ascending: true, nullsFirst: true })
    }
    const { data, error } = await query.order('updated_at', { ascending: true }).limit(limit)
    if (error) throw new Error(`rail-steps-read-failed:${error.code ?? 'unknown'}`)
    for (const row of data ?? []) {
      const userId = text(row.user_id)
      const plan = brPlanFromKey(row.plan)
      // A deleted account has no user, and only a promo plan has a renewal price.
      if (!userId || !plan || !brRenewalPlan(plan.key)) continue
      const known = text(row.subscription_id)
      const target = known ? { subscriptionId: known, checkoutId: text(row.checkout_id) } : await promoSubscriptionOf(db, userId, plan.key)
      const lookAt = waiting ? text(record(row.context).lookAt) : undefined
      steps.push({
        userId,
        plan,
        state: waiting ? 'waiting' : 'failed',
        ...target,
        error: text(row.error),
        failedAt: text(row.created_at),
        lastAttemptAt: text(row.updated_at),
        dueAt: waiting ? railWaitingDueAt(row) : railRetryDueAt(row),
        ...(lookAt ? { lookAt } : {}),
      })
    }
  }
  return steps
}

/**
 * The player resumed a paused subscription (asaas-reactivate), so it charges again: a
 * renewal-price step that closed while it was paused goes back to pending, and the scheduled
 * retry takes it within minutes. Without this the subscription would renew at its promo price.
 * A step that waits for an invoice goes back in line too: the day it meant to look again was
 * worked out before the pause. Only that account's step of that subscription is touched. Never
 * throws.
 */
export async function reopenRenewalPriceStep(
  db: BillingDbClient,
  input: { userId: string; subscriptionId: string },
): Promise<void> {
  try {
    const now = new Date().toISOString()
    const { error } = await db.from('billing_attempts').update({
      status: 'error',
      provider_status: RAIL_STEP_FAILED,
      error: 'asaas-subscription-reactivated',
      // The wait before a retry grows with the time the step has been failing: it starts over.
      created_at: now,
      updated_at: now,
    }).eq('provider', 'asaas')
      .eq('user_id', input.userId)
      .eq('subscription_id', input.subscriptionId)
      .eq('event_type', RENEWAL_PRICE_STEP)
      .in('provider_status', [RAIL_STEP_CLOSED, RAIL_STEP_WAITING])
    if (error) console.warn('[membership-rails] closed renewal-price step not reopened', error.code ?? 'unknown')
  } catch (error) {
    console.warn('[membership-rails] closed renewal-price step not reopened', errorMessage(error))
  }
}

export interface RailRetryOutcome {
  userId: string
  plan: string
  subscriptionId?: string
  result: RailStepResult | 'unresolved'
}

export interface RailRetryRound {
  /** The steps this round ran, in order. */
  outcomes: RailRetryOutcome[]
  /** Due steps this round did not start (its row limit or its time ended). They wait for the next. */
  left: number
}

/**
 * Runs the pending renewal-price steps that are due (all of them with `force`). It repeats only
 * the provider step of a payment that was granted long ago: no grant, no payment row, no clock.
 * A step that works closes its failure row; one that fails again waits longer; one whose
 * subscription no longer charges closes for good; one whose subscription refuses the price moves
 * the invoices Asaas generated and waits for the next. A waiting step that is not due costs the
 * round nothing: no Asaas call, no row of its limit, none of its time. Never throws.
 *
 * A round is bounded: at most `limit` steps, and with `budgetMs` no step starts once that time
 * has passed and no Asaas call of a running step waits past it. What is left is logged. The
 * steps run in the order of `pendingRenewalPriceSteps`, so what a round leaves for the next is
 * never more urgent than what it ran: the failed ones, then the waiting ones by nearest invoice.
 */
export async function retryRenewalPriceSteps(
  db: BillingDbClient,
  deps: RailDeps,
  options: { limit?: number; budgetMs?: number; force?: boolean; now?: number } = {},
): Promise<RailRetryRound> {
  const outcomes: RailRetryOutcome[] = []
  let due = 0
  let stopped: 'limit' | 'time' | undefined
  try {
    const deadline = options.budgetMs === undefined ? undefined : Date.now() + options.budgetMs
    const limit = options.limit ?? 3
    const now = options.now ?? Date.now()
    const steps = (await pendingRenewalPriceSteps(db, RETRY_SCAN, options.force ? {} : { dueBy: now }))
      .filter((step) => options.force || step.dueAt <= now)
    due = steps.length
    for (const step of steps) {
      if (outcomes.length >= limit) { stopped = 'limit'; break }
      if (deadline !== undefined && Date.now() >= deadline) { stopped = 'time'; break }
      const subscriptionId = step.subscriptionId
      if (!subscriptionId) {
        // Keep the reason on the row and move its clock, so the next look waits longer.
        const reason = `renewal-price-${step.unresolved ?? 'subscription-unknown'}`
        console.error('[membership-rails] renewal-price retry has no subscription', JSON.stringify({ plan: step.plan.key, reason }))
        await recordRailFailure(db, 'asaas', { userId: step.userId, plan: step.plan.key, step: RENEWAL_PRICE_STEP, reason })
        outcomes.push({ userId: step.userId, plan: step.plan.key, result: 'unresolved' })
        continue
      }
      const result = await moveToRenewalPrice(db, {
        userId: step.userId, plan: step.plan, subscriptionId, checkoutId: step.checkoutId,
        // Only a forced run (the maintenance call) sends the price to a subscription that refused it.
        askSubscription: options.force === true,
      }, deadline === undefined ? deps : { ...deps, deadline })
      console.log('[membership-rails] renewal-price retry', JSON.stringify({ subscription: subscriptionId, plan: step.plan.key, result }))
      outcomes.push({ userId: step.userId, plan: step.plan.key, subscriptionId, result })
    }
  } catch (error) {
    console.error('[membership-rails] renewal-price retry stopped', errorMessage(error))
  }
  const left = Math.max(0, due - outcomes.length)
  if (due) {
    console.log('[membership-rails] renewal-price retry round', JSON.stringify({
      due, ran: outcomes.length, left, ...(left && stopped ? { stopped } : {}),
    }))
  }
  return { outcomes, left }
}

/** What Asaas holds for a subscription: its price, its next charge and the charges not billed yet. */
export interface AsaasSubscriptionState {
  value?: number | null
  nextDueDate?: string
  status?: string
  pendingPayments?: number
  /** The due date and the value of each charge not billed yet, when there is one. */
  pendingInvoices?: { dueDate?: string; value: number | null }[]
  readError?: string
}

async function asaasSubscriptionState(id: string, deps: RailDeps): Promise<AsaasSubscriptionState> {
  if (!deps.asaasApiKey) return { readError: 'asaas-not-configured' }
  if (outOfTime(deps)) return { readError: NOT_READ_OUT_OF_TIME }
  const fetchImpl = deps.fetchImpl ?? fetch
  try {
    const current = await asaasSubscription(id, deps.asaasApiKey, fetchImpl, providerTimeout(deps))
    if (!current) return { readError: 'asaas-subscription-not-found' }
    const value = cents(current.value)
    const pending = await asaasPendingPayments(id, deps.asaasApiKey, fetchImpl, providerTimeout(deps))
    return {
      value: value === null ? null : value / 100,
      nextDueDate: text(current.nextDueDate),
      status: current.deleted === true ? 'DELETED' : text(current.status),
      pendingPayments: pending.length,
      ...(pending.length ? {
        pendingInvoices: pending.map((payment) => {
          const amount = cents(payment.value)
          return { dueDate: text(payment.dueDate)?.slice(0, 10), value: amount === null ? null : amount / 100 }
        }),
      } : {}),
    }
  } catch (error) {
    return { readError: error instanceof Error ? error.message : 'asaas-read-failed' }
  }
}

export interface RenewalPriceStepReport {
  userId: string
  plan: string
  renewalPlan?: string
  subscriptionId?: string
  /** `waiting`: Asaas refused the price on the subscription; its invoices are moved one by one. */
  state: 'failed' | 'waiting'
  /** A waiting step: the day the scheduled runs start looking for the next invoice. */
  nextLookAt?: string
  error?: string
  failedAt?: string
  lastAttemptAt?: string
  before?: AsaasSubscriptionState
  result?: RailRetryOutcome['result']
  after?: AsaasSubscriptionState
}

/**
 * The maintenance view of the renewal-price steps that are not over (asaas-admin-reconcile): what
 * Asaas holds for each subscription now and, with `apply`, the outcome of running the step again
 * and what Asaas holds after it. One call takes 20: the failed ones that have waited longest, then
 * the ones that wait for an invoice, the nearest invoice first. A step that fails again goes to
 * the back, so the next call takes the following ones.
 *
 * With `deps.deadline` the call is bounded: once that time has passed no step starts and Asaas is
 * not read (`readError: not-read-out-of-time`), and no Asaas call waits past it. A listed step
 * that did not run has no `result`, and its row is untouched.
 */
export async function renewalPriceStepsReport(
  db: BillingDbClient,
  deps: RailDeps,
  options: { apply: boolean },
): Promise<RenewalPriceStepReport[]> {
  const steps = (await pendingRenewalPriceSteps(db, REPORT_STEPS)).slice(0, REPORT_STEPS)
  const report: RenewalPriceStepReport[] = []
  for (const step of steps) {
    report.push({
      userId: step.userId,
      plan: step.plan.key,
      renewalPlan: brRenewalPlan(step.plan.key)?.key,
      subscriptionId: step.subscriptionId,
      state: step.state,
      ...(step.lookAt ? { nextLookAt: step.lookAt } : {}),
      error: step.error,
      failedAt: step.failedAt,
      lastAttemptAt: step.lastAttemptAt,
      ...(step.subscriptionId ? { before: await asaasSubscriptionState(step.subscriptionId, deps) } : {}),
    })
  }
  if (!options.apply) return report
  const { outcomes } = await retryRenewalPriceSteps(db, deps, {
    force: true, limit: steps.length, ...(deps.deadline === undefined ? {} : { budgetMs: deps.deadline - Date.now() }),
  })
  for (const entry of report) {
    const outcome = outcomes.find((item) => item.userId === entry.userId && item.plan === entry.plan)
    if (!outcome) continue
    entry.result = outcome.result
    if (entry.subscriptionId) entry.after = await asaasSubscriptionState(entry.subscriptionId, deps)
  }
  return report
}

/**
 * The tier a rail bills, as billing recorded it for the subscription: the plan of its newest row
 * that names one (a payment, a checkout claim). Null when no row of this account says.
 */
export async function recordedRailTier(
  db: BillingDbClient,
  provider: 'asaas' | 'woovi',
  userId: string,
  subscriptionId: string,
): Promise<MembershipTier | null> {
  const { data, error } = await db.from('billing_attempts')
    .select('plan,tier')
    .eq('provider', provider)
    .eq('user_id', userId)
    .eq('subscription_id', subscriptionId)
    .order('updated_at', { ascending: false })
    .limit(20)
  if (error) throw new Error(`rail-tier-read-failed:${error.code ?? 'unknown'}`)
  for (const row of data ?? []) {
    const tier = brPlanFromKey(row.plan)?.tier ?? (row.tier === 'patron' || row.tier === 'member' ? row.tier : null)
    if (tier) return tier
  }
  return null
}

/**
 * One Pix Automático mandate per account, with one way up: a Patrono mandate may take the place of
 * the member mandate the account pays on (`mandate`). Its first paid installment points the profile
 * at it (`_woovi_replaces` of the grant, 0224) and then cancels the member one (`replacePixMandate`).
 * Any other second mandate is refused: a Patrono one over a Patrono one, a member one over either,
 * and one over a mandate whose tier billing never recorded for this account. A failed read throws.
 */
export async function pixMandateTakeoverAllowed(
  db: BillingDbClient,
  input: { userId: string; mandate: string; plan: BrCheckoutPlan },
): Promise<boolean> {
  if (input.plan.method !== 'pix' || !brPlanSwitchesRail(input.plan) || input.plan.tier !== 'patron') return false
  return await recordedRailTier(db, 'woovi', input.userId, input.mandate) === 'member'
}

/**
 * The tier an Asaas card subscription bills. Its price says it: an upgrade or a downgrade changes
 * the price in place, and the profile records no plan for a plain subscription. A price no plan
 * has falls back to what billing recorded for the subscription.
 */
async function asaasRailTier(
  db: BillingDbClient,
  userId: string,
  subscriptionId: string,
  current: Record<string, unknown> | null,
): Promise<MembershipTier | null> {
  const price = cents(current?.value)
  const priced = price === null ? null : brPlanFromAmount(price / 100, 'card')
  return priced?.tier ?? await recordedRailTier(db, 'asaas', userId, subscriptionId)
}

/** One line per rail a paid plan left running. */
function logRailKept(plan: BrCheckoutPlan, rail: 'asaas' | 'woovi', subscriptionId: string): void {
  console.log('[membership-rails] rail kept: it bills Patrono and the paid plan covers the membership only',
    JSON.stringify({ plan: plan.key, rail, subscription: subscriptionId }))
}

async function pauseAsaasRail(
  db: BillingDbClient,
  userId: string,
  subscriptionId: string,
  plan: BrCheckoutPlan,
  deps: RailDeps,
): Promise<RailStepResult> {
  if (!deps.asaasApiKey) throw new Error('asaas-not-configured')
  const fetchImpl = deps.fetchImpl ?? fetch
  const current = await asaasSubscription(subscriptionId, deps.asaasApiKey, fetchImpl, providerTimeout(deps))
  // Before anything is changed: a rail the paid plan does not cover is not this step's to stop.
  if (brPlanKeepsRail(plan, 'patron') && brPlanKeepsRail(plan, await asaasRailTier(db, userId, subscriptionId, current))) {
    logRailKept(plan, 'asaas', subscriptionId)
    return 'skipped'
  }
  let result: RailStepResult = 'already'
  if (!asaasSubscriptionStopped(current)) {
    // The same pause the player's own cancel uses (asaas-cancel): no new charges, card kept.
    const response = await fetchImpl(`${ASAAS_API}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
      method: 'PUT',
      headers: { access_token: deps.asaasApiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'INACTIVE' }),
      signal: providerTimeout(deps),
    })
    if (!response.ok) throw new Error(`asaas-subscription-pause-http-${response.status}`)
    result = 'done'
  }
  // A charge the old subscription already generated would still bill the card on its due date.
  // The new plan covers that period, so remove the pending ones (never a confirmed or paid charge).
  if (current) {
    for (const payment of await asaasPendingPayments(subscriptionId, deps.asaasApiKey, fetchImpl, providerTimeout(deps))) {
      const removed = await fetchImpl(`${ASAAS_API}/payments/${encodeURIComponent(String(payment.id))}`, {
        method: 'DELETE',
        headers: { access_token: deps.asaasApiKey },
        signal: providerTimeout(deps),
      })
      if (!removed.ok && removed.status !== 404) throw new Error(`asaas-pending-delete-http-${removed.status}`)
      result = 'done'
    }
  }
  // Only while the profile still points at this subscription. A new Asaas plan already replaced it.
  const { error } = await db.from('profiles')
    .update({ asaas_canceled: true })
    .eq('id', userId)
    .eq('asaas_subscription_id', subscriptionId)
  if (error) throw new Error(`asaas-cancel-flag-not-saved:${error.code ?? 'unknown'}`)
  return result
}

async function cancelWooviRail(
  db: BillingDbClient,
  userId: string,
  subscriptionId: string,
  plan: BrCheckoutPlan,
  deps: RailDeps,
): Promise<RailStepResult> {
  // A Pix mandate never changes price (an upgrade authorizes a new mandate), so the plan billing
  // recorded for it is the plan it bills. A rail the paid plan does not cover is left as it is.
  if (brPlanKeepsRail(plan, 'patron') && brPlanKeepsRail(plan, await recordedRailTier(db, 'woovi', userId, subscriptionId))) {
    logRailKept(plan, 'woovi', subscriptionId)
    return 'skipped'
  }
  return cancelMandate(db, userId, subscriptionId, deps)
}

/** The billing_attempts row of a cancelled mandate, written by the player's own cancel and by `cancelMandate`. */
function mandateCancelKey(subscriptionId: string): string {
  return `subscription:${subscriptionId}:cancel`
}

/**
 * Cancels a Pix Automático mandate at Woovi, once: the cancel row of the mandate (the player's own
 * cancel writes it too) ends the step without a provider call. `context` says what took the place
 * of the mandate, when something did, and goes on that row.
 */
async function cancelMandate(
  db: BillingDbClient,
  userId: string,
  subscriptionId: string,
  deps: RailDeps,
  context?: Record<string, unknown>,
): Promise<RailStepResult> {
  const cancelKey = mandateCancelKey(subscriptionId)
  const { data: done, error: doneError } = await db.from('billing_attempts')
    .select('attempt_key')
    .eq('provider', 'woovi')
    .eq('attempt_key', cancelKey)
    .maybeSingle()
  if (doneError && doneError.code !== 'PGRST116') throw new Error(`woovi-cancel-read-failed:${doneError.code ?? 'unknown'}`)
  if (!done) {
    const apiUrl = wooviApiBaseUrl(deps.wooviApiUrl)
    const appId = wooviText(deps.wooviAppId)
    if (!apiUrl || !appId) throw new Error('woovi-not-configured')
    // The same call the player's own cancel makes (woovi-cancel).
    await wooviApiRequest(apiUrl, appId, `/api/v1/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
      method: 'PUT',
    }, deps.fetchImpl ?? fetch, providerTimeLeft(deps))
    const now = new Date().toISOString()
    const { error: openError } = await db.from('billing_attempts').update({
      status: 'canceled', provider_status: 'CANCELED', updated_at: now,
    }).eq('provider', 'woovi').eq('user_id', userId).eq('subscription_id', subscriptionId).eq('status', 'started')
    if (openError) console.warn('[membership-rails] woovi open attempt not closed', openError.code ?? 'unknown')
    // Keep one final provider read queued, like woovi-cancel: an installment paid just before the
    // cancel still has to become access when its webhook was lost.
    const { error: targetError } = await db.from('woovi_reconcile_targets').update({
      state: 'active', next_reconcile_at: now, last_error: null, updated_at: now,
    }).eq('user_id', userId).eq('provider_id', subscriptionId)
    if (targetError) console.warn('[membership-rails] woovi reconcile target not queued', targetError.code ?? 'unknown')
    const { error: auditError } = await db.from('billing_attempts').upsert({
      provider: 'woovi',
      attempt_key: cancelKey,
      user_id: userId,
      subscription_id: subscriptionId,
      status: 'canceled',
      provider_status: 'CANCELED',
      event_type: 'CANCEL_REPLACED',
      ...(context ? { context } : {}),
      currency: 'BRL',
      updated_at: now,
    }, { onConflict: 'provider,attempt_key' })
    if (auditError) console.warn('[membership-rails] woovi cancel audit not saved', auditError.code ?? 'unknown')
  }
  const { error } = await db.rpc('mark_woovi_subscription_canceled', {
    p_user_id: userId,
    p_subscription_id: subscriptionId,
  })
  if (error) throw new Error(`woovi-cancel-flag-not-saved:${error.code ?? 'unknown'}`)
  return done ? 'already' : 'done'
}

/** The step that stops one rail a paid plan replaces. Its name is the `event_type` of its row. */
export const RAIL_REPLACEMENT_STEP = { asaas: 'replace-asaas', woovi: 'replace-woovi' } as const
export type ReplacedRail = keyof typeof RAIL_REPLACEMENT_STEP
/**
 * A step the scheduled retry no longer runs: it failed `RAIL_RETRY_LIMIT` retries in a row. Its row
 * stays an `error`, because the rail it names may still be charging next to the plan that replaced
 * it. A later event of the payment and the maintenance run (`--rail-steps --apply`) still run it.
 */
export const RAIL_STEP_GAVE_UP = 'RAIL_STEP_GAVE_UP'
/** How many retries a step that keeps failing gets: about two days of the growing wait. */
export const RAIL_RETRY_LIMIT = 10
/** Why a pending step closed without stopping the rail: the paid plan does not cover what it bills. */
export const RAIL_KEPT = 'rail-kept-bills-patron'

/** The billing_attempts row of a rail a paid plan could not stop: one per account, plan and provider. */
export function railReplacementKey(rail: ReplacedRail, userId: string, plan: string): string {
  return railFailureKey({ userId, plan, step: RAIL_REPLACEMENT_STEP[rail] })
}

/**
 * What the row of a replacement step keeps in `context`: the subscription or mandate to stop
 * (`subscription`) and how many retries of the step failed (`retries`).
 */
export function railReplacementState(row: unknown): { state?: string; subscriptionId?: string; retries: number } {
  const context = record(record(row).context)
  const retries = Number(context.retries)
  return {
    state: text(record(row).provider_status),
    subscriptionId: text(context.subscription),
    retries: Number.isSafeInteger(retries) && retries > 0 ? retries : 0,
  }
}

/**
 * What the failure of a step that ends a rail writes on its pending row: how many retries failed
 * so far, whether the scheduled retry stops there (`RAIL_RETRY_LIMIT`), and the clock of the row.
 * A new failure starts its wait over; a failed retry keeps the time of the first failure, so the
 * wait grows (`railRetryDueAt`). The step that gives up says so in the log.
 */
function failedRailStep(
  retried: { retries: number } | undefined,
  evidence: { rail: ReplacedRail; step: string; plan: string; subscription: string; reason: string },
): { retries: number; provider_status: string; clock: { created_at?: string; updated_at: string } } {
  const now = new Date().toISOString()
  const retries = retried ? retried.retries + 1 : 0
  const gaveUp = retries >= RAIL_RETRY_LIMIT
  if (gaveUp) {
    console.error('[membership-rails] rail replacement GAVE UP: the rail may still be charging', JSON.stringify({
      rail: evidence.rail, step: evidence.step, plan: evidence.plan, subscription: evidence.subscription, retries, reason: evidence.reason,
    }))
  }
  return {
    retries,
    provider_status: gaveUp ? RAIL_STEP_GAVE_UP : RAIL_STEP_FAILED,
    clock: { ...(retried ? {} : { created_at: now }), updated_at: now },
  }
}

/**
 * The rail could not be stopped: one pending row says which one, so a run without a new event of
 * the payment can stop it (`retryRailReplacements`). An event that fails again leaves a row that is
 * already pending for the same rail as it is: the retry owns its wait and its count. A failed retry
 * counts on the row, and at `RAIL_RETRY_LIMIT` the row stops being retried. Never throws.
 */
async function recordRailReplacementFailure(
  db: BillingDbClient,
  rail: ReplacedRail,
  input: { userId: string; plan: BrCheckoutPlan; subscriptionId: string },
  reason: string,
  retried?: { retries: number },
): Promise<void> {
  const attemptKey = railReplacementKey(rail, input.userId, input.plan.key)
  try {
    if (!retried) {
      const { data, error } = await db.from('billing_attempts')
        .select('provider_status,context')
        .eq('provider', rail)
        .eq('attempt_key', attemptKey)
        .maybeSingle()
      const row = railReplacementState(error ? null : data)
      const pending = row.state === RAIL_STEP_FAILED || row.state === RAIL_STEP_GAVE_UP
      if (pending && row.subscriptionId === input.subscriptionId) return
      // The row has room for one rail. One an earlier purchase of the plan left pending about
      // another rail gives its place to this failure, and the log keeps which rail that was.
      if (pending && row.subscriptionId) {
        console.error('[membership-rails] rail replacement row now about another rail: the earlier one may still be charging', JSON.stringify({
          row: attemptKey, rail, subscription: row.subscriptionId, state: row.state, retries: row.retries,
        }))
      }
    }
    const failed = failedRailStep(retried, {
      rail, step: RAIL_REPLACEMENT_STEP[rail], plan: input.plan.key, subscription: input.subscriptionId, reason,
    })
    const { error } = await db.from('billing_attempts').upsert({
      provider: rail,
      attempt_key: attemptKey,
      user_id: input.userId,
      plan: input.plan.key,
      status: 'error',
      provider_status: failed.provider_status,
      event_type: RAIL_REPLACEMENT_STEP[rail],
      error: reason.slice(0, 300),
      // The rail lives here and not in `subscription_id`: that column says which rows tell the
      // plan a subscription bills, and this row carries the plan that replaced it.
      context: { subscription: input.subscriptionId, retries: failed.retries },
      currency: 'BRL',
      ...failed.clock,
    }, { onConflict: 'provider,attempt_key' })
    if (error) console.warn('[membership-rails] failure evidence not saved', error.code ?? 'unknown')
  } catch {
    console.warn('[membership-rails] failure evidence not saved', 'write-threw')
  }
}

/**
 * A pending replacement row stops asking for a retry: the rail is stopped (`RAIL_STEP_DONE`), or,
 * with `closed`, the step will not run again and `error` keeps why (`RAIL_STEP_CLOSED`). A row
 * that is not pending is left as it is. Never throws.
 *
 * The row is one per account, plan and provider, and a plan can be bought again (the annual
 * Patrono, a year later). So it closes only when it is about this rail: `context.subscription` is
 * `subscriptionId`, or the row names no rail (one written before rows named it). A row an earlier
 * purchase left about another subscription stays as it is, pending or given up: that rail may
 * still be charging, and what happened to this one says nothing about it.
 */
export async function closeRailReplacement(
  db: BillingDbClient,
  rail: ReplacedRail,
  attemptKey: string,
  subscriptionId: string | undefined,
  closed?: string,
): Promise<void> {
  try {
    const { data, error: readError } = await db.from('billing_attempts')
      .select('provider_status,context')
      .eq('provider', rail)
      .eq('attempt_key', attemptKey)
      .maybeSingle()
    if (readError) {
      console.warn('[membership-rails] rail replacement row not closed', readError.code ?? 'unknown')
      return
    }
    const row = railReplacementState(data)
    if (row.state !== RAIL_STEP_FAILED && row.state !== RAIL_STEP_GAVE_UP) return
    if (row.subscriptionId && row.subscriptionId !== subscriptionId) {
      console.warn('[membership-rails] rail replacement row kept: it is about another rail', JSON.stringify({ row: attemptKey, state: row.state }))
      return
    }
    const pending = db.from('billing_attempts').update({
      status: 'ignored',
      provider_status: closed ? RAIL_STEP_CLOSED : RAIL_STEP_DONE,
      error: closed ?? null,
      updated_at: new Date().toISOString(),
    }).eq('provider', rail).eq('attempt_key', attemptKey).in('provider_status', [RAIL_STEP_FAILED, RAIL_STEP_GAVE_UP])
    // The write asks for the rail that was read, so a failure about another rail that lands in
    // between is not closed by it.
    const { error } = await (row.subscriptionId
      ? pending.eq('context->>subscription', row.subscriptionId)
      : pending.is('context->>subscription', null))
    if (error) console.warn('[membership-rails] rail replacement row not closed', error.code ?? 'unknown')
  } catch {
    console.warn('[membership-rails] rail replacement row not closed', 'write-threw')
  }
}

/**
 * Stops one rail a paid plan replaces: the Asaas card subscription is paused, the Woovi Pix
 * mandate cancelled. A rail that bills Patrono is not touched by the lifetime Membro plan
 * (`brPlanKeepsRail`): its outcome is `skipped`. A failure leaves the pending row of the step; the
 * run that stops the rail, or finds nothing left to stop, closes it. `retried` is given by the
 * retry of a pending row, with the retries that row already counts. Never throws.
 */
export async function replaceRail(
  db: BillingDbClient,
  rail: ReplacedRail,
  input: { userId: string; plan: BrCheckoutPlan; subscriptionId: string },
  deps: RailDeps,
  retried?: { retries: number },
): Promise<RailStepResult> {
  let result: RailStepResult
  try {
    result = rail === 'asaas'
      ? await pauseAsaasRail(db, input.userId, input.subscriptionId, input.plan, deps)
      : await cancelWooviRail(db, input.userId, input.subscriptionId, input.plan, deps)
  } catch (error) {
    // Woovi's refusal carries its HTTP status and what it answered, already stripped of personal data.
    const reason = error instanceof WooviApiError ? error.diagnostic
      : error instanceof Error ? error.message : rail === 'asaas' ? 'asaas-pause-failed' : 'woovi-cancel-failed'
    console.error(rail === 'asaas'
      ? '[membership-rails] previous card subscription not paused'
      : '[membership-rails] previous Pix mandate not cancelled', reason)
    await recordRailReplacementFailure(db, rail, input, reason, retried)
    return 'failed'
  }
  await closeRailReplacement(
    db, rail, railReplacementKey(rail, input.userId, input.plan.key), input.subscriptionId, result === 'skipped' ? RAIL_KEPT : undefined,
  )
  return result
}

/**
 * Pauses the rails a paid plan replaces. `keep` names the rail this very plan bills on, which is
 * never touched. A rail that bills Patrono is not touched by the lifetime Membro plan either
 * (`brPlanKeepsRail`): its outcome is `skipped`. Never throws.
 */
export async function replaceMembershipRails(
  db: BillingDbClient,
  input: { userId: string; plan: BrCheckoutPlan; replaces: ReplacedRails; keep?: ReplacedRails },
  deps: RailDeps,
): Promise<RailReplacementResult> {
  const result: RailReplacementResult = {}
  const asaas = input.replaces.asaas
  if (asaas && asaas !== input.keep?.asaas) {
    result.asaas = await replaceRail(db, 'asaas', { userId: input.userId, plan: input.plan, subscriptionId: asaas }, deps)
  }
  const woovi = input.replaces.woovi
  if (woovi && woovi !== input.keep?.woovi) {
    result.woovi = await replaceRail(db, 'woovi', { userId: input.userId, plan: input.plan, subscriptionId: woovi }, deps)
  }
  return result
}

// What the retry of these steps reads at Asaas (`_shared/railReplacementRetry.ts`).
export { asaasSubscriptionState }

/** A card subscription removed because a newer one, or a Pix mandate, of the same account took its place. */
export const CARD_REPLACED_EVENT = 'CARD_REPLACED'

/** Why a change of rail left a rail running: the tier it bills, or that nothing tells it. */
function railKeptReason(railTier: MembershipTier | null): string {
  return railTier ? `rail-bills-${railTier}` : 'rail-tier-unknown'
}

/**
 * The profile says the card subscription it names no longer renews, while it still names that
 * one (a newer card subscription already took its place otherwise). False when the write failed.
 */
async function markCardRailStopped(db: BillingDbClient, userId: string, subscriptionId: string): Promise<boolean> {
  const { error } = await db.from('profiles')
    .update({ asaas_canceled: true })
    .eq('id', userId)
    .eq('asaas_subscription_id', subscriptionId)
  if (error) console.warn('[membership-rails] card subscription not marked as stopped', error.code ?? 'unknown')
  return !error
}

const NOT_OF_ACCOUNT = 'asaas-subscription-not-of-account'

/** Whether billing itself tied a card subscription to this account. */
async function cardRailOwned(db: BillingDbClient, userId: string, subscriptionId: string): Promise<boolean> {
  const { data, error } = await db.from('billing_attempts')
    .select('attempt_key')
    .eq('provider', 'asaas')
    .eq('user_id', userId)
    .eq('subscription_id', subscriptionId)
    .limit(1)
  if (error) throw new Error(`card-replacement-owner-read-failed:${error.code ?? 'unknown'}`)
  return !!data?.length
}

/** Whether `plan` ends the rail whatever tier it bills: a Patrono plan, or a new card subscription over the earlier one. */
function endsEitherTier(rail: ReplacedRail, plan: BrCheckoutPlan): boolean {
  return brRailSwitchEnds(plan, 'patron') || (rail === 'asaas' && plan.method === 'card')
}

/** What the row of an ended rail keeps in `context`. */
interface TakeoverEvidence extends Record<string, unknown> {
  removed: string
  replacedBy: string
  plan: string
  /** The subscriptions that decided before `replacedBy`. Missing when there is none. */
  decidedBefore?: string[]
}

function decidedBefore(recorded: unknown): string[] {
  const list = record(record(recorded).context).decidedBefore
  return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []
}

/** What `input.current` writes on the row of the rail it ends. The ones that decided before it stay named. */
function takeoverEvidence(input: { plan: BrCheckoutPlan; previous: string; current: string }, recorded: unknown): TakeoverEvidence {
  const writer = text(record(record(recorded).context).replacedBy)
  const before = [...new Set([...decidedBefore(recorded), ...(writer ? [writer] : [])])].filter((id) => id !== input.current)
  return { removed: input.previous, replacedBy: input.current, plan: input.plan.key, ...(before.length ? { decidedBefore: before } : {}) }
}

/**
 * What the row of an ended rail (one per rail, `subscription:<id>:replaced`) says to a payment of
 * `current`, a subscription of `plan`. Each subscription decides once and the last one to decide
 * keeps the row, so replays of two living ones never take it from each other in turns:
 *
 * - `superseded`: it decided before, and another subscription decided after it. Nothing to ask.
 * - `reopened`: it never decided and has something to decide, and the row becomes its own. Over a
 *   closed card subscription always, since the player may have resumed it or moved it to another
 *   price. Over a closed mandate, which does neither, only when a member plan left it charging and
 *   this plan ends more.
 * - `ended`: it would reopen the row, but it no longer renews (`mandateState`). The rail on the row
 *   may be the only one the player kept, so the decision stays.
 * - `closed`: decided, nothing to ask again.
 * - `held`: the removal is pending for a plan that ends more. This one would decide to keep the
 *   rail and drop it, so it leaves the row alone. Not a removal of a card subscription that was given
 *   up: nothing retries it, and a new mandate is only signed once the one that asked for it ended.
 */
function takeoverOnRecord(
  rail: ReplacedRail,
  { plan, current, currentRenews }: { plan: BrCheckoutPlan; current: string; currentRenews?: boolean },
  recorded: unknown,
): 'superseded' | 'closed' | 'reopened' | 'ended' | 'held' | null {
  const state = text(record(recorded).provider_status)
  const pending = state === RAIL_STEP_FAILED || state === RAIL_STEP_GAVE_UP
  if (!pending && state !== RAIL_STEP_CLOSED) return null
  if (decidedBefore(recorded).includes(current)) return 'superseded'
  const context = record(record(recorded).context)
  const writer = brPlanFromKey(context.plan)
  const reopened = currentRenews === false ? 'ended' : 'reopened'
  if (writer && endsEitherTier(rail, plan) && !endsEitherTier(rail, writer)) return reopened
  const decidedBy = text(context.replacedBy)
  const another = !!decidedBy && decidedBy !== current
  if (!pending) return another && rail === 'asaas' ? reopened : 'closed'
  const retried = state === RAIL_STEP_FAILED || rail === 'woovi'
  if (retried && writer && endsEitherTier(rail, writer) && !endsEitherTier(rail, plan)) return 'held'
  return another ? reopened : null
}

/**
 * Whether a Pix Automático mandate still renews, by what billing holds: the profile, the cancel row
 * of the mandate, which stays after a grant writes the profile again, and the notice of a cancel in
 * the bank, which is all there is when it arrives before the profile names the mandate. The notice is
 * told by its event: a refused installment leaves the same `rejected` status while the mandate goes on
 * charging. `unread` is a read that failed: it must not end a card subscription, which cannot be
 * undone, and the installment is read again in a few hours. Never throws.
 */
export async function mandateState(db: BillingDbClient, userId: string, mandate: string): Promise<'renews' | 'ended' | 'unread'> {
  try {
    const { data: profile, error: profileError } = await db.from('profiles')
      .select('woovi_subscription_id,woovi_canceled')
      .eq('id', userId)
      .maybeSingle()
    if (profileError) throw new Error(`profile-read-failed:${profileError.code ?? 'unknown'}`)
    if (profile?.woovi_subscription_id === mandate && profile.woovi_canceled === true) return 'ended'
    const { data: canceled, error: canceledError } = await db.from('billing_attempts')
      .select('attempt_key')
      .eq('provider', 'woovi')
      .eq('attempt_key', mandateCancelKey(mandate))
      .maybeSingle()
    if (canceledError && canceledError.code !== 'PGRST116') throw new Error(`woovi-cancel-read-failed:${canceledError.code ?? 'unknown'}`)
    if (canceled) return 'ended'
    const { data: notice, error: noticeError } = await db.from('billing_attempts')
      .select('attempt_key')
      .eq('provider', 'woovi')
      .eq('user_id', userId)
      .eq('subscription_id', mandate)
      .eq('event_type', 'PIX_AUTOMATIC_REJECTED')
      .limit(1)
      .maybeSingle()
    if (noticeError && noticeError.code !== 'PGRST116') throw new Error(`woovi-notice-read-failed:${noticeError.code ?? 'unknown'}`)
    return notice ? 'ended' : 'renews'
  } catch (error) {
    console.warn('[membership-rails] mandate not read: it takes over no earlier decision', errorName(error))
    return 'unread'
  }
}

/** How long the grant of a first installment may wait for Asaas to say what the card bills. */
const CARD_END_READ_MS = 5_000

/**
 * Asked before the grant of a mandate's first installment: does this payment end the card
 * subscription its checkout named (`replaceCardSubscription`, which runs after the grant and decides
 * by the same rule)? The grant then adds the month after the days already paid on the card (0278).
 *
 * When Asaas does not answer in time, the plan billing recorded for the subscription decides: the
 * removal is retried until it is done. What still cannot be told is false, and the account keeps the
 * later of the two dates. Once a decision is on record the installment was already granted, so Asaas
 * is not asked again, unless another subscription decided and this one, which still renews
 * (`currentRenews`), never did (`takeoverOnRecord`).
 * Never throws, never blocks the grant.
 */
export async function cardEndsWithMandate(
  db: BillingDbClient,
  input: { userId: string; plan: BrCheckoutPlan; previous: string; current: string; currentRenews?: boolean },
  deps: RailDeps,
): Promise<boolean> {
  try {
    const { data: recorded } = await db.from('billing_attempts')
      .select('status,provider_status,context')
      .eq('provider', 'asaas')
      .eq('attempt_key', cardReplacementKey(input.previous))
      .maybeSingle()
    if (recorded?.status === 'canceled') return true
    const onRecord = takeoverOnRecord('asaas', input, recorded)
    if (onRecord === 'closed' || onRecord === 'superseded' || onRecord === 'ended') return false
    if (!await cardRailOwned(db, input.userId, input.previous)) return false
    const bounded = { ...deps, deadline: Math.min(deps.deadline ?? Infinity, Date.now() + CARD_END_READ_MS) }
    let tier: MembershipTier | null
    try {
      if (!deps.asaasApiKey) throw new Error('asaas-not-configured')
      const current = await asaasSubscription(input.previous, deps.asaasApiKey, deps.fetchImpl ?? fetch, providerTimeout(bounded))
      if (asaasSubscriptionStopped(current)) return true
      tier = await asaasRailTier(db, input.userId, input.previous, current)
    } catch (error) {
      console.warn('[membership-rails] card subscription not read before the grant', errorName(error))
      tier = await recordedRailTier(db, 'asaas', input.userId, input.previous)
    }
    return brRailSwitchEnds(input.plan, tier)
  } catch (error) {
    console.warn('[membership-rails] the end of the card subscription is not known before the grant', errorName(error))
    return false
  }
}

/** A Pix Automático mandate cancelled because a card subscription of the same account took its place. */
export const MANDATE_REPLACED_EVENT = 'MANDATE_REPLACED'

/**
 * The step that ends the rail a new recurring plan took the place of, by the provider of the rail
 * that ends. Its name is the `event_type` of its row.
 */
export const RAIL_TAKEOVER_STEP = { asaas: CARD_REPLACED_EVENT, woovi: MANDATE_REPLACED_EVENT } as const

/**
 * The rail a new recurring plan took the place of could not be ended: its row, one per card
 * subscription or mandate, stays pending for the scheduled retry (`retryRailReplacements`), with
 * what the step is about and how many retries failed in `context`. The rule of
 * `recordRailReplacementFailure`: an event that fails again leaves a row that is already pending
 * as it is (`recorded` is the row as the step read it), because the retry owns its wait and its
 * count. Not when that row is of another subscription and this one decides now (`takeoverOnRecord`):
 * the retry goes by the plan on the row, which may keep the rail, and may have given up. A failed
 * retry counts on the row, and at `RAIL_RETRY_LIMIT` the row stops being retried. When the row could
 * not be read (`recorded` undefined), one that exists stays as it is: writing over it would drop the
 * decision it holds and who decided before. Never throws.
 */
async function recordTakeoverFailure(
  db: BillingDbClient,
  rail: ReplacedRail,
  step: { attemptKey: string; userId: string; plan: BrCheckoutPlan; evidence: TakeoverEvidence; reason: string },
  recorded: unknown,
  retried?: { retries: number },
): Promise<void> {
  try {
    const state = text(record(recorded).provider_status)
    const pending = state === RAIL_STEP_FAILED || state === RAIL_STEP_GAVE_UP
    if (!retried && pending && takeoverOnRecord(rail, { plan: step.plan, current: step.evidence.replacedBy }, recorded) !== 'reopened') return
    const failed = failedRailStep(retried, {
      rail, step: RAIL_TAKEOVER_STEP[rail], plan: step.evidence.plan, subscription: step.evidence.removed, reason: step.reason,
    })
    const { error } = await db.from('billing_attempts').upsert({
      provider: rail,
      attempt_key: step.attemptKey,
      user_id: step.userId,
      status: 'error',
      provider_status: failed.provider_status,
      event_type: RAIL_TAKEOVER_STEP[rail],
      error: step.reason.slice(0, 300),
      context: { ...step.evidence, retries: failed.retries },
      currency: 'BRL',
      ...failed.clock,
    }, { onConflict: 'provider,attempt_key', ignoreDuplicates: recorded === undefined })
    if (error) console.warn('[membership-rails] failure evidence not saved', error.code ?? 'unknown')
  } catch {
    console.warn('[membership-rails] failure evidence not saved', 'write-threw')
  }
}

/** The billing_attempts row of a removed card subscription: one per subscription, whatever the outcome. */
export function cardReplacementKey(subscriptionId: string): string {
  return `subscription:${subscriptionId}:replaced`
}

/**
 * One card subscription per account. A new card subscription that was just paid for the first time
 * takes the place of the one the account held when it opened the checkout (`previous`): that one
 * is removed at Asaas, which removes its charges nobody paid (pending or overdue) with it and
 * keeps the paid ones. No clock is touched: every day already paid stays, and the days of the new
 * payment were added by the grant before this runs.
 *
 * Only a subscription that still charges is removed. One the player paused (`INACTIVE`), one that
 * ran out and one Asaas no longer has are left as they are. `previous` must have a billing row of
 * this same account, and `current`, the subscription just paid, is never touched.
 *
 * The outcome is one row (`cardReplacementKey`): `canceled` + `DELETED` once Asaas confirms the
 * removal, `error` + `RAIL_STEP_FAILED` with the reason while it could not be removed (a later event
 * of the same first payment and the scheduled `retryCardReplacements` run it again), `ignored` +
 * `RAIL_STEP_CLOSED` when billing never tied the subscription to the account, or when a pending
 * removal finds the subscription no longer charging. A row already `canceled` ends the step
 * without a provider call. Never throws.
 *
 * A pending row belongs to the scheduled retry, which gives `retried` with the retries the row
 * already counts: a retry that fails counts one more, and after `RAIL_RETRY_LIMIT` of them the
 * row is `RAIL_STEP_GAVE_UP`, still an `error`, and no scheduled run takes it. An event that fails
 * while the row is pending or given up leaves it as it is; one that removes the subscription, or
 * finds it stopped, closes it like any other run.
 *
 * A change of rail runs here too: the first installment of a Pix Automático mandate (`plan` is a
 * Pix plan, `current` the mandate) takes the place of the card subscription the account paid on.
 * Two things differ then. Only a subscription the new plan covers is removed (`brRailSwitchEnds`,
 * the tier read from its price at Asaas): a Patrono mandate removes a subscription of either tier,
 * a member mandate a member subscription only, and a Patrono subscription keeps charging next to
 * it. And the profile still points at the removed subscription, so it is marked as not renewing.
 * A mandate's installments are read again every few hours for as long as it lives, so here every
 * decision leaves its row, also the ones that remove nothing (`ignored` + `RAIL_STEP_CLOSED`: the
 * subscription had stopped, or bills Patrono under a member mandate), and a decision on record is
 * not asked of Asaas again, by the mandate that took it or by one that decided before. A mandate
 * that never decided does decide (`takeoverOnRecord`): the player may have cancelled the earlier one
 * and resumed the card, or moved it to the member price. Not one that no longer renews
 * (`currentRenews` false): it would remove the only rail the player kept.
 *
 * `byHand` is a removal a person asked for (`doubleCharge`): it runs whoever decided last.
 */
export async function replaceCardSubscription(
  db: BillingDbClient,
  input: { userId: string; plan: BrCheckoutPlan; previous: string; current: string; currentRenews?: boolean; byHand?: boolean },
  deps: RailDeps,
  retried?: { retries: number },
): Promise<RailStepResult> {
  if (input.previous === input.current) return 'skipped'
  // A Pix plan holds no card subscription of its own: it only ever takes the place of one.
  const switching = input.plan.method === 'pix'
  const attemptKey = cardReplacementKey(input.previous)
  let evidence = takeoverEvidence(input, null)
  let recorded: Record<string, unknown> | null | undefined
  try {
    const { data, error: recordedError } = await db.from('billing_attempts')
      .select('status,provider_status,context')
      .eq('provider', 'asaas')
      .eq('attempt_key', attemptKey)
      .maybeSingle()
    if (recordedError && recordedError.code !== 'PGRST116') throw new Error(`card-replacement-read-failed:${recordedError.code ?? 'unknown'}`)
    recorded = data
    evidence = takeoverEvidence(input, recorded)
    if (recorded?.status === 'canceled') return 'already'
    const onRecord = takeoverOnRecord('asaas', input, recorded)
    if (switching && onRecord === 'closed') return 'closed'
    if (onRecord === 'superseded' && !input.byHand) return 'closed'
    if (onRecord === 'ended') return 'closed'
    if (onRecord === 'held') return 'skipped'
    // The subscription to remove comes from the server's own records. Even so, nothing is removed
    // at the provider unless billing itself tied that subscription to this account.
    if (!await cardRailOwned(db, input.userId, input.previous)) throw new RailStepClosed(NOT_OF_ACCOUNT)
    if (!deps.asaasApiKey) throw new Error('asaas-not-configured')
    const fetchImpl = deps.fetchImpl ?? fetch
    const before = await asaasSubscription(input.previous, deps.asaasApiKey, fetchImpl, providerTimeout(deps))
    const stopped = asaasSubscriptionStopped(before)
    if (stopped) {
      console.log('[membership-rails] previous card subscription left as it is', JSON.stringify({ ...evidence, reason: stopped }))
      // After a change of rail the profile names this subscription, not the mandate: it reads as
      // not renewing. The decision goes on record, so a replay of the installment asks nothing.
      if (switching) await markCardRailStopped(db, input.userId, input.previous)
      // A removal that was pending has nothing left to do (the subscription was paused or removed
      // some other way since): its row stops asking for a retry.
      if (recorded || switching) throw new RailStepClosed(stopped)
      return 'already'
    }
    if (switching) {
      // Before anything is changed: only a rail the new mandate covers ends.
      const railTier = await asaasRailTier(db, input.userId, input.previous, before)
      if (!brRailSwitchEnds(input.plan, railTier)) {
        console.log('[membership-rails] previous card subscription kept: the new mandate does not cover what it bills',
          JSON.stringify({ ...evidence, railTier }))
        throw new RailStepClosed(railKeptReason(railTier))
      }
    }
    const response = await fetchImpl(`${ASAAS_API}/subscriptions/${encodeURIComponent(input.previous)}`, {
      method: 'DELETE',
      headers: { access_token: deps.asaasApiKey },
      signal: providerTimeout(deps),
    })
    if (!response.ok && response.status !== 404) {
      throw new RailStepError(`asaas-subscription-delete-http-${response.status}`, await asaasErrorDetail(response))
    }
    // The answer alone is not trusted: the subscription is read again, and it must be gone.
    const after = await asaasSubscription(input.previous, deps.asaasApiKey, fetchImpl, providerTimeout(deps))
    if (after && after.deleted !== true) throw new Error('asaas-subscription-not-removed')
    // After a change of rail the profile still names this subscription. A write that fails keeps
    // the row pending: the next run finds the subscription gone, marks the profile and closes.
    if (switching && !(await markCardRailStopped(db, input.userId, input.previous))) throw new Error('asaas-cancel-flag-not-saved')
    console.log('[membership-rails] previous card subscription removed', JSON.stringify(evidence))
    const { error } = await db.from('billing_attempts').upsert({
      provider: 'asaas',
      attempt_key: attemptKey,
      user_id: input.userId,
      status: 'canceled',
      provider_status: 'DELETED',
      event_type: CARD_REPLACED_EVENT,
      error: null,
      context: evidence,
      currency: 'BRL',
      updated_at: new Date().toISOString(),
    }, { onConflict: 'provider,attempt_key' })
    // The removal is done either way; without its row the next event only reads Asaas once more.
    if (error) console.warn('[membership-rails] card replacement not recorded', error.code ?? 'unknown')
    return 'done'
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'card-replacement-failed'
    const detail = error instanceof RailStepError ? error.detail : undefined
    // Nothing a retry could change: the row keeps the reason and no run takes it again.
    const closed = error instanceof RailStepClosed
    if (!closed || reason === NOT_OF_ACCOUNT) {
      console.error('[membership-rails] previous card subscription NOT removed', JSON.stringify({ ...evidence, reason, detail }))
    }
    if (!closed) {
      await recordTakeoverFailure(db, 'asaas', {
        attemptKey, userId: input.userId, plan: input.plan, evidence, reason: detail ? `${reason} | ${detail}` : reason,
      }, recorded, retried)
      return 'failed'
    }
    try {
      const { error: saveError } = await db.from('billing_attempts').upsert({
        provider: 'asaas',
        attempt_key: attemptKey,
        user_id: input.userId,
        status: 'ignored',
        provider_status: RAIL_STEP_CLOSED,
        event_type: CARD_REPLACED_EVENT,
        error: reason.slice(0, 300),
        context: evidence,
        currency: 'BRL',
        updated_at: new Date().toISOString(),
      }, { onConflict: 'provider,attempt_key' })
      if (saveError) console.warn('[membership-rails] card replacement failure not saved', saveError.code ?? 'unknown')
    } catch {
      console.warn('[membership-rails] card replacement failure not saved', 'write-threw')
    }
    return 'closed'
  }
}

/** The billing_attempts row of a mandate a card subscription took the place of: one per mandate. */
export function mandateReplacementKey(subscriptionId: string): string {
  return `subscription:${subscriptionId}:replaced`
}

/**
 * The change of rail the other way round: a new card subscription that was just paid for the first
 * time takes the place of the Pix Automático mandate the account paid on when it opened the
 * checkout (`previous`), which is cancelled at Woovi with the call the player's own cancel makes.
 * No clock is touched: every day already paid stays, and the days of the card payment were added
 * by the grant before this runs.
 *
 * Only a mandate the new plan covers is cancelled (`brRailSwitchEnds`): a Patrono subscription
 * cancels a mandate of either tier, a member subscription a member mandate only. A mandate never
 * changes price, so the plan billing recorded for it, on rows of this same account, is the plan it
 * bills; a mandate billing never tied to the account with a plan is left alone.
 *
 * The outcome is one row (`mandateReplacementKey`, provider `woovi`): `ignored` + `RAIL_STEP_DONE`
 * once the mandate is cancelled (the cancel itself is the mandate's own cancel row, like every
 * other cancel), `error` + `RAIL_STEP_FAILED` with the reason while Woovi refused (a later event of
 * the same first payment and the scheduled `retryMandateReplacements` run it again), `ignored` +
 * `RAIL_STEP_CLOSED` when the mandate bills Patrono under a member subscription, or nothing tells
 * what it bills. A row that is done or closed ends the step without a provider call, unless a member
 * subscription closed it and this one is Patrono (`takeoverOnRecord`). Never throws.
 *
 * A pending row counts its failed retries and gives up like the one of a card subscription
 * (`replaceCardSubscription`, `retried`). Before it asks for the cancel again, the retry reads the
 * mandate at Woovi and closes the row of one that already ended (`retryRailReplacements`).
 */
export async function replacePixMandate(
  db: BillingDbClient,
  input: { userId: string; plan: BrCheckoutPlan; previous: string; current: string },
  deps: RailDeps,
  retried?: { retries: number },
): Promise<RailStepResult> {
  const attemptKey = mandateReplacementKey(input.previous)
  let evidence = takeoverEvidence(input, null)
  let recorded: Record<string, unknown> | null | undefined
  const save = async (row: { provider_status: string; error: string | null }) => {
    try {
      const { error } = await db.from('billing_attempts').upsert({
        provider: 'woovi',
        attempt_key: attemptKey,
        user_id: input.userId,
        status: 'ignored',
        ...row,
        event_type: MANDATE_REPLACED_EVENT,
        context: evidence,
        currency: 'BRL',
        updated_at: new Date().toISOString(),
      }, { onConflict: 'provider,attempt_key' })
      if (error) console.warn('[membership-rails] mandate replacement not recorded', error.code ?? 'unknown')
    } catch {
      console.warn('[membership-rails] mandate replacement not recorded', 'write-threw')
    }
  }
  try {
    const { data, error: recordedError } = await db.from('billing_attempts')
      .select('provider_status,context')
      .eq('provider', 'woovi')
      .eq('attempt_key', attemptKey)
      .maybeSingle()
    if (recordedError && recordedError.code !== 'PGRST116') throw new Error(`mandate-replacement-read-failed:${recordedError.code ?? 'unknown'}`)
    recorded = data
    evidence = takeoverEvidence(input, recorded)
    if (recorded?.provider_status === RAIL_STEP_DONE) return 'already'
    const onRecord = takeoverOnRecord('woovi', input, recorded)
    if (onRecord === 'closed' || onRecord === 'superseded') return 'closed'
    if (onRecord === 'held') return 'skipped'
    // Before anything is changed: only a rail the new subscription covers ends.
    const railTier = await recordedRailTier(db, 'woovi', input.userId, input.previous)
    if (!brRailSwitchEnds(input.plan, railTier)) {
      console.log('[membership-rails] previous Pix mandate kept: the new card subscription does not cover what it bills',
        JSON.stringify({ ...evidence, railTier }))
      throw new RailStepClosed(railKeptReason(railTier))
    }
    const result = await cancelMandate(db, input.userId, input.previous, deps, evidence)
    console.log('[membership-rails] previous Pix mandate cancelled', JSON.stringify({ ...evidence, result }))
    await save({ provider_status: RAIL_STEP_DONE, error: null })
    return result
  } catch (error) {
    const closed = error instanceof RailStepClosed
    // Woovi explains a refusal in its answer; the summary it keeps carries no personal data.
    const reason = error instanceof WooviApiError ? error.diagnostic : error instanceof Error ? error.message : 'mandate-replacement-failed'
    if (!closed) {
      console.error('[membership-rails] previous Pix mandate NOT cancelled', JSON.stringify({ ...evidence, reason }))
      await recordTakeoverFailure(db, 'woovi', { attemptKey, userId: input.userId, plan: input.plan, evidence, reason }, recorded, retried)
      return 'failed'
    }
    await save({ provider_status: RAIL_STEP_CLOSED, error: reason.slice(0, 300) })
    return 'closed'
  }
}
