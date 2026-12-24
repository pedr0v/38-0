// The Stripe side of "no rail left charging for what a new one covers" (`_shared/membershipRails.ts`).
//
// A player who pays the membership on Stripe (the card rail outside Brazil) and subscribes to
// Patrono on a Brazilian rail (the card on Asaas, Pix on Woovi) used to pay both: the rails a paid
// plan ends were only the Asaas card subscription and the Woovi Pix mandate. Now the checkout of a
// Patrono plan that ends rails (`brPlanEndsStripeRail`) also records the Stripe customer the
// account pays on (`context.replaces.stripe`), and the first payment of that plan ends the
// subscriptions of that customer here.
//
// How a subscription ends: it is cancelled at once, with no proration and no refund, and the days
// Stripe was already paid for stay with the account on its own member clock.
//   * Stripe gives back unused time only as a credit on the customer's Stripe balance, which a
//     customer with no further Stripe invoice never spends: handing that money back would take a
//     refund made by hand. So no credit is asked of Stripe.
//   * `cancel_at_period_end` would leave a subscription that the player can resume in the Stripe
//     portal, and whose every later event writes on a profile another rail now carries (the next
//     charge date, and `paid = false` at its end). A cancelled subscription sends one last event
//     and cannot come back.
//   * What the account paid for is kept in days instead (`settle_replaced_stripe_clock`, 0274). A
//     Stripe member has an open member clock (`paid` with no `paid_until`), which the Patrono
//     payment leaves open. Once the subscription that kept it open is over, the clock gets its
//     end: the time paid on the Brazilian rails (the Patrono, and any Pix month paid while the clock
//     was open), plus the days Stripe had been paid for and did not deliver. They run after the
//     Patrono, like the member days of a card or one-off Pix member.
//
// Each subscription is first marked `replaced_by` (the mark of `_shared/stripeOffers.ts`), so
// stripe-webhook records the events of the cancel and applies none of them to the membership.
//
// The step runs after the grant and never undoes or delays access. It is one row per purchase
// (`stripeRailKey`): done once every subscription is over and the clock is settled, pending with
// the reason while Stripe or the database refused (a later event of the same payment and the
// scheduled `retryStripeRails` run it again, a fixed number of times), closed when there is
// nothing for it to end. A row that is done or closed ends the step without a call to Stripe, so
// a replay of the payment never reaches a subscription the player opened later. A pending step
// ends nothing once the Patrono it ran for is over: then Stripe is the only rail left paying for
// the membership.
import type { BillingDbClient } from './billing.ts'
import { brPlanEndsStripeRail, brPlanFromKey, type BrCheckoutPlan } from './brPlans.ts'
import {
  providerTimeLeft,
  RAIL_RETRY_LIMIT,
  RAIL_STEP_CLOSED,
  RAIL_STEP_DONE,
  RAIL_STEP_FAILED,
  RAIL_STEP_GAVE_UP,
  railRetryDueAt,
  type RailDeps,
  type RailStepResult,
} from './membershipRails.ts'
import { STRIPE_REPLACED_BY } from './stripeOffers.ts'
import { errorMessage, errorName } from './errorLabel.ts'

const STRIPE_API = 'https://api.stripe.com/v1'
/** The API version stripe-webhook, stripe-cancel and create-checkout pin: a subscription carries its own period there. */
const STRIPE_API_VERSION = '2024-06-20'
/** Every log line of the step starts with this. */
export const STRIPE_RAIL_LOG = '[stripe-member-rail]'
/** The `event_type` of the step's row: the Stripe subscriptions a Patrono paid in Brazil took the place of. */
export const STRIPE_REPLACED_EVENT = 'STRIPE_REPLACED'
/** A subscription in one of these is over: nothing left to end, and no charge still to come. */
const ENDED_STATUSES = new Set(['canceled', 'incomplete_expired'])
/** Stripe was paid for the running period of a subscription in one of these. */
const PAID_STATUSES = new Set(['active', 'trialing'])
/** How many pending rows one retry round reads. */
const RETRY_SCAN = 100

const NOT_OF_ACCOUNT = 'stripe-customer-not-of-account'
const PATRON_OVER = 'patron-period-over'
const NOTHING_TO_END = 'stripe-no-subscription'

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** The billing_attempts row of the step: one per Stripe customer and purchase that took its place. */
export function stripeRailKey(customer: string, current: string): string {
  return `customer:${customer}:replaced:${current}`
}

/** A failure Stripe explained, or one of the step itself. `reason` is what is stored and logged. */
class StripeRailError extends Error {}

/** The step has nothing to end and must not be retried. The message is the reason. */
class StripeRailClosed extends Error {}

/**
 * One call to the Stripe API. A refusal becomes its error code or type and the HTTP status, never
 * its message: the text Stripe writes can quote values of the request.
 */
async function stripeCall(
  deps: RailDeps,
  step: string,
  path: string,
  init: { method?: 'GET' | 'POST' | 'DELETE'; form?: Record<string, string> } = {},
): Promise<Record<string, unknown>> {
  if (!deps.stripeApiKey) throw new StripeRailError('stripe-not-configured')
  const response = await (deps.fetchImpl ?? fetch)(`${STRIPE_API}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${deps.stripeApiKey}`,
      'Stripe-Version': STRIPE_API_VERSION,
      ...(init.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    ...(init.form ? { body: new URLSearchParams(init.form).toString() } : {}),
    signal: AbortSignal.timeout(providerTimeLeft(deps)),
  })
  const body = record(await response.json().catch(() => ({})))
  if (!response.ok) {
    const error = record(body.error)
    const why = text(error.code) ?? text(error.type)
    throw new StripeRailError(`stripe-${step}-http-${response.status}${why ? `:${why.slice(0, 60)}` : ''}`)
  }
  return body
}

interface StripeSubscription {
  id: string
  status: string
  /** The end of the period Stripe charged last, in epoch ms. */
  periodEnd?: number
  tier: 'member' | 'patron'
  userId?: string
  replacedBy?: string
  /**
   * Whether the invoice of the running period is paid; undefined when Stripe did not say. Stripe
   * moves `current_period_end` about an hour before it charges, and a subscription is still
   * `active` then, and through the first declined tries: the period on it is not always a paid one.
   */
  invoicePaid?: boolean
}

/** The subscriptions of one Stripe customer, in every status, each with the invoice of its running period. */
async function customerSubscriptions(deps: RailDeps, customer: string): Promise<StripeSubscription[]> {
  const query = new URLSearchParams({ customer, status: 'all', limit: '100' })
  query.append('expand[]', 'data.latest_invoice')
  const body = await stripeCall(deps, 'list', `/subscriptions?${query}`)
  // A member holds one or two. A list that long is not a member's, and the step says so.
  if (body.has_more === true) console.warn(`${STRIPE_RAIL_LOG} subscription list cut at 100`)
  const found: StripeSubscription[] = []
  for (const entry of Array.isArray(body.data) ? body.data : []) {
    const row = record(entry)
    const id = text(row.id)
    // Nothing the customer filter let through by mistake is ever touched.
    const owner = text(row.customer) ?? text(record(row.customer).id)
    if (!id || owner !== customer) continue
    const metadata = record(row.metadata)
    const periodEnd = Number(row.current_period_end)
    const invoiceStatus = text(record(row.latest_invoice).status)
    found.push({
      id,
      status: text(row.status) ?? '',
      periodEnd: Number.isFinite(periodEnd) && periodEnd > 0 ? periodEnd * 1000 : undefined,
      tier: metadata.tier === 'patron' ? 'patron' : 'member',
      userId: text(metadata.user_id),
      replacedBy: text(metadata[STRIPE_REPLACED_BY]),
      ...(invoiceStatus ? { invoicePaid: invoiceStatus === 'paid' } : {}),
    })
  }
  return found
}

interface StepInput {
  userId: string
  plan: BrCheckoutPlan
  /** The Stripe customer the account paid on when it opened the checkout. */
  previous: string
  /** What took its place: the card subscription, the Pix mandate, or the one charge of a plan paid once. */
  current: string
}

/**
 * The step could not finish: its row stays pending for the scheduled retry. An event that fails
 * again leaves a row that is already pending as it is, because the retry owns its wait and its
 * count; a failed retry counts on the row, and at `RAIL_RETRY_LIMIT` the row stops being retried
 * (`RAIL_STEP_GAVE_UP`, still an error for a person to read). Never throws.
 */
async function recordFailure(
  db: BillingDbClient,
  input: StepInput,
  reason: string,
  recorded: unknown,
  retried?: { retries: number },
): Promise<void> {
  try {
    const state = text(record(recorded).provider_status)
    if (!retried && (state === RAIL_STEP_FAILED || state === RAIL_STEP_GAVE_UP)) return
    const now = new Date().toISOString()
    const retries = retried ? retried.retries + 1 : 0
    const gaveUp = retries >= RAIL_RETRY_LIMIT
    if (gaveUp) {
      console.error(`${STRIPE_RAIL_LOG} GAVE UP: the Stripe subscription may still be charging`, JSON.stringify({
        customer: input.previous, replacedBy: input.current, plan: input.plan.key, retries, reason,
      }))
    }
    const { error } = await db.from('billing_attempts').upsert({
      provider: 'stripe',
      attempt_key: stripeRailKey(input.previous, input.current),
      user_id: input.userId,
      status: 'error',
      provider_status: gaveUp ? RAIL_STEP_GAVE_UP : RAIL_STEP_FAILED,
      event_type: STRIPE_REPLACED_EVENT,
      error: reason.slice(0, 300),
      // The plan and the ids live here, not in the `plan` and `subscription_id` columns: those say
      // what a subscription bills, and this row is no payment of any.
      context: { removed: input.previous, replacedBy: input.current, plan: input.plan.key, retries },
      // A new failure starts its wait over; a failed retry keeps the time of the first failure.
      ...(retried ? {} : { created_at: now }),
      updated_at: now,
    }, { onConflict: 'provider,attempt_key' })
    if (error) console.warn(`${STRIPE_RAIL_LOG} failure evidence not saved`, error.code ?? 'unknown')
  } catch {
    console.warn(`${STRIPE_RAIL_LOG} failure evidence not saved`, 'write-threw')
  }
}

/** The step is over: done, or closed with the reason. Never throws. */
async function recordOutcome(
  db: BillingDbClient,
  input: StepInput,
  outcome: { closed?: string; ended?: string[]; paidUntil?: string | null },
): Promise<void> {
  try {
    const { error } = await db.from('billing_attempts').upsert({
      provider: 'stripe',
      attempt_key: stripeRailKey(input.previous, input.current),
      user_id: input.userId,
      status: 'ignored',
      provider_status: outcome.closed ? RAIL_STEP_CLOSED : RAIL_STEP_DONE,
      event_type: STRIPE_REPLACED_EVENT,
      error: outcome.closed ?? null,
      context: {
        removed: input.previous, replacedBy: input.current, plan: input.plan.key,
        ...(outcome.ended?.length ? { ended: outcome.ended.slice(0, 5) } : {}),
        ...(outcome.paidUntil ? { paidUntil: outcome.paidUntil } : {}),
      },
      updated_at: new Date().toISOString(),
    }, { onConflict: 'provider,attempt_key' })
    // Stripe is done either way; without the row the next event only reads Stripe once more.
    if (error) console.warn(`${STRIPE_RAIL_LOG} outcome not recorded`, error.code ?? 'unknown')
  } catch {
    console.warn(`${STRIPE_RAIL_LOG} outcome not recorded`, 'write-threw')
  }
}

/**
 * Ends the Stripe subscriptions of the customer the account paid on when it opened the checkout of
 * a Patrono plan (`previous`), once that plan is paid, and gives the member clock its end. See the
 * top of this file for the rule and for why the cancel is immediate.
 *
 * Every subscription of that customer that is not over ends, also one already set to end with its
 * period (its end would still write `paid = false` on the profile), and only one stamped with this
 * account's id. Each one is tried, so one that Stripe refuses never keeps the others alive.
 *
 * `retried` is given by the retry of a pending row, with the retries that row already counts.
 * Never throws.
 */
export async function replaceStripeRail(
  db: BillingDbClient,
  input: StepInput,
  deps: RailDeps,
  retried?: { retries: number },
): Promise<RailStepResult> {
  if (!brPlanEndsStripeRail(input.plan)) return 'skipped'
  const evidence = { customer: input.previous, replacedBy: input.current, plan: input.plan.key }
  let recorded: { provider_status?: unknown } | null = null
  try {
    const { data, error: recordedError } = await db.from('billing_attempts')
      .select('provider_status')
      .eq('provider', 'stripe')
      .eq('attempt_key', stripeRailKey(input.previous, input.current))
      .maybeSingle()
    if (recordedError && recordedError.code !== 'PGRST116') throw new StripeRailError(`stripe-rail-read-failed:${recordedError.code ?? 'unknown'}`)
    recorded = data ?? null
    if (recorded?.provider_status === RAIL_STEP_DONE) return 'already'
    if (recorded?.provider_status === RAIL_STEP_CLOSED) return 'closed'

    // Before anything is asked of Stripe. The customer comes from the server's own records; even
    // so, nothing ends unless the profile still names it. And a step that runs late (a retry, a
    // replay of the payment) ends nothing once the Patrono it ran for is over.
    const { data: profile, error: profileError } = await db.from('profiles')
      .select('stripe_customer_id,patron_until')
      .eq('id', input.userId)
      .maybeSingle()
    if (profileError) throw new StripeRailError(`profile-read-failed:${profileError.code ?? 'unknown'}`)
    if (text(profile?.stripe_customer_id) !== input.previous) throw new StripeRailClosed(NOT_OF_ACCOUNT)
    const patronUntil = Date.parse(String(profile?.patron_until ?? ''))
    if (!Number.isFinite(patronUntil) || patronUntil <= Date.now()) throw new StripeRailClosed(PATRON_OVER)

    const ended: string[] = []
    const alive: string[] = []
    // The end of the last period Stripe was paid for, among the member subscriptions this step ended.
    let paidThrough = 0
    for (const sub of await customerSubscriptions(deps, input.previous)) {
      const over = ENDED_STATUSES.has(sub.status)
      // One an earlier run of this step ended: its days still count when the clock is settled now.
      const endedHere = over && sub.replacedBy === input.current
      if (over && !endedHere) continue
      if (sub.userId !== input.userId) {
        console.error(`${STRIPE_RAIL_LOG} subscription of the customer belongs to another account, left alone`, sub.id)
        continue
      }
      if (!over) {
        let step = 'mark'
        try {
          // The mark first: the events of the cancel then say nothing to the membership.
          if (!sub.replacedBy) {
            await stripeCall(deps, step, `/subscriptions/${encodeURIComponent(sub.id)}`, {
              method: 'POST', form: { [`metadata[${STRIPE_REPLACED_BY}]`]: input.current },
            })
          }
          step = 'cancel'
          await stripeCall(deps, step, `/subscriptions/${encodeURIComponent(sub.id)}`, { method: 'DELETE' })
          console.log(`${STRIPE_RAIL_LOG} subscription ended`, JSON.stringify({ ...evidence, subscription: sub.id, tier: sub.tier, status: sub.status }))
        } catch (stepError) {
          alive.push(sub.id)
          console.error(`${STRIPE_RAIL_LOG} subscription NOT ended`, JSON.stringify({
            ...evidence, subscription: sub.id, step, reason: errorMessage(stepError),
          }))
          continue
        }
      }
      ended.push(sub.id)
      // A Patrono subscription paid for the Patrono clock, which the new payment was added to. The
      // days of a member subscription are the ones the cancel cut short, when its running period
      // was paid for: an invoice Stripe says is not paid counts no day, whatever the status.
      const paid = sub.invoicePaid !== false && (over || PAID_STATUSES.has(sub.status))
      if (paid && sub.tier === 'member' && sub.periodEnd) paidThrough = Math.max(paidThrough, sub.periodEnd)
    }
    if (alive.length) throw new StripeRailError(`stripe-subscription-not-ended:${alive.join(',')}`.slice(0, 200))
    if (!ended.length) throw new StripeRailClosed(NOTHING_TO_END)

    const { data: paidUntil, error: clockError } = await db.rpc('settle_replaced_stripe_clock', {
      p_user_id: input.userId,
      p_stripe_customer_id: input.previous,
      p_paid_through: paidThrough ? new Date(paidThrough).toISOString() : null,
    })
    // The subscriptions are over and marked, so no event of theirs closes the open clock: the row
    // stays pending until this write lands, and the next run comes straight back here.
    if (clockError) throw new StripeRailError(`stripe-clock-not-settled:${clockError.code ?? 'unknown'}`)
    // The line to look for after the first real case (no Stripe key exists outside production).
    console.log(`${STRIPE_RAIL_LOG} done`, JSON.stringify({
      ...evidence, ended, paidThrough: paidThrough ? new Date(paidThrough).toISOString() : null, memberClock: text(paidUntil) ?? null,
    }))
    await recordOutcome(db, input, { ended, paidUntil: text(paidUntil) ?? null })
    return 'done'
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'stripe-rail-failed'
    if (error instanceof StripeRailClosed) {
      const log = reason === NOT_OF_ACCOUNT ? console.error : console.log
      log(`${STRIPE_RAIL_LOG} nothing ended`, JSON.stringify({ ...evidence, reason }))
      await recordOutcome(db, input, { closed: reason })
      return 'closed'
    }
    // A timeout or a network error says nothing of the request: only its name is kept.
    const stored = error instanceof StripeRailError ? reason : `stripe-rail-failed:${errorName(error)}`
    console.error(`${STRIPE_RAIL_LOG} step pending, the account may be charged twice until it runs again`, JSON.stringify({ ...evidence, reason: stored }))
    await recordFailure(db, input, stored, recorded, retried)
    return 'failed'
  }
}

export interface StripeRailRound {
  /** Pending steps this round ran, by outcome. */
  ran: number
  /** The ones that ended the Stripe subscriptions. */
  ended: number
  /** Due steps this round did not start (its row limit or its time ended). They wait for the next. */
  left: number
}

/**
 * Runs the pending steps again (the rows `replaceStripeRail` left as `RAIL_STEP_FAILED`), the one
 * that has waited longest first. While one is pending, the Stripe subscription keeps charging next
 * to the Patrono, so the scheduled billing worker carries this like the other rails. A step that
 * keeps failing waits as long as it has been failing (5 min, 10, 20 ... once a day,
 * `railRetryDueAt`) and is given up after `RAIL_RETRY_LIMIT` retries.
 *
 * It only repeats the provider step of a payment granted earlier: no grant and no payment row. A
 * round is bounded: at most `limit` steps, and with `budgetMs` none starts once that time has
 * passed and no Stripe call waits past it. Never throws.
 */
export async function retryStripeRails(
  db: BillingDbClient,
  deps: RailDeps,
  options: { limit?: number; budgetMs?: number; now?: number } = {},
): Promise<StripeRailRound> {
  const round: StripeRailRound = { ran: 0, ended: 0, left: 0 }
  let due = 0
  try {
    const deadline = options.budgetMs === undefined ? undefined : Date.now() + options.budgetMs
    const limit = options.limit ?? 2
    const now = options.now ?? Date.now()
    const { data, error } = await db.from('billing_attempts')
      .select('attempt_key,user_id,context,created_at,updated_at')
      .eq('provider', 'stripe')
      .eq('status', 'error')
      .eq('provider_status', RAIL_STEP_FAILED)
      .eq('event_type', STRIPE_REPLACED_EVENT)
      .order('updated_at', { ascending: true })
      .limit(RETRY_SCAN)
    if (error) throw new Error(`stripe-rails-read-failed:${error.code ?? 'unknown'}`)
    const pending = (data ?? []).filter((row) => railRetryDueAt(row) <= now)
    due = pending.length
    for (const row of pending) {
      if (round.ran >= limit) break
      if (deadline !== undefined && Date.now() >= deadline) break
      const context = record(row.context)
      const userId = text(row.user_id)
      const previous = text(context.removed)
      const current = text(context.replacedBy)
      const plan = brPlanFromKey(context.plan)
      const retries = Number(context.retries)
      round.ran += 1
      if (!userId || !previous || !current || !plan) {
        // A deleted account has no user, and a row without its ids names nothing to end. It closes
        // with that reason, so it never holds the rows behind it.
        console.error(`${STRIPE_RAIL_LOG} row cannot be retried`, JSON.stringify({ row: text(row.attempt_key) ?? null, user: !!userId }))
        const { error: closeError } = await db.from('billing_attempts').update({
          status: 'ignored',
          provider_status: RAIL_STEP_CLOSED,
          error: userId ? 'stripe-rail-row-incomplete' : 'stripe-rail-account-gone',
          updated_at: new Date().toISOString(),
        }).eq('provider', 'stripe').eq('attempt_key', row.attempt_key).eq('provider_status', RAIL_STEP_FAILED)
        if (closeError) console.warn(`${STRIPE_RAIL_LOG} row not closed`, closeError.code ?? 'unknown')
        continue
      }
      const result = await replaceStripeRail(
        db, { userId, plan, previous, current }, deadline === undefined ? deps : { ...deps, deadline },
        { retries: Number.isSafeInteger(retries) && retries > 0 ? retries : 0 },
      )
      if (result === 'done') round.ended += 1
    }
  } catch (error) {
    console.error(`${STRIPE_RAIL_LOG} retry stopped`, errorMessage(error))
  }
  round.left = Math.max(0, due - round.ran)
  if (due) console.log(`${STRIPE_RAIL_LOG} retry round`, JSON.stringify({ due, ...round }))
  return round
}
