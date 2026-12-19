// The rails a paid plan or a new recurring plan takes the place of, stopped again after a failure.
//
// A plan that replaces the account's recurring rails (`BR_RAIL_REPLACING_PLAN_KEYS`: the lifetime
// plans, the Black Friday and the annual Patrono ones) pauses the Asaas card subscription and
// cancels the Woovi Pix mandate once it is paid (`replaceMembershipRails`). When the provider
// refuses, the grant stands and one row stays pending in billing_attempts
// (`rail:replace-asaas:<user>:<plan>`, `rail:replace-woovi:<user>:<plan>`, `RAIL_STEP_FAILED`),
// with the rail to stop in `context`. Until that step runs again the account pays twice, and the
// next event of the payment may never come: a one-off Pix has no second event.
//
// So the billing workers run these rows again: the scheduled one (`woovi-reconcile`) for every
// account, `asaas-reconcile` for the account that calls it (in the background: its answer never
// waits for a provider), and the maintenance run (`asaas-admin-reconcile` with `railSteps`) on
// demand. A run only repeats the provider step of a payment granted earlier: no grant, no payment
// row, no clock. The step is the one the payment ran, so it is idempotent and decides again what
// the rail bills (`brPlanKeepsRail`).
//
// A step waits as long as it has been failing (5 min, 10, 20 ... once a day) and stops being
// retried after `RAIL_RETRY_LIMIT` failed retries (`RAIL_STEP_GAVE_UP`): the row stays an error for
// a person to look at, and the maintenance run still takes it.
//
// The rail a new recurring plan took the place of (`RAIL_TAKEOVER_STEP`: one card subscription per
// account, and the change of rail between the card and Pix Automático) is retried here under the
// same rules, from its own rows (`subscription:<id>:replaced`, `CARD_REPLACED` or
// `MANDATE_REPLACED`, with `removed`, `replacedBy` and `plan` in `context`): the same wait, the
// same limit, the same read of the mandate before a cancel and the same maintenance view. Each
// round names the steps it takes (`steps`), so the scheduled worker gives each queue its own rows
// and time (`retryCardReplacements`, `retryMandateReplacements`).
import { keepAlive } from './background.ts'
import type { BillingDbClient } from './billing.ts'
import { brPlanFromKey, brPlanReplacesRails, type BrCheckoutPlan } from './brPlans.ts'
import {
  asaasSubscriptionState,
  closeRailReplacement,
  NOT_READ_OUT_OF_TIME,
  outOfTime,
  providerTimeLeft,
  RAIL_REPLACEMENT_STEP,
  RAIL_STEP_CLOSED,
  RAIL_STEP_FAILED,
  RAIL_STEP_GAVE_UP,
  RAIL_TAKEOVER_STEP,
  railReplacementState,
  railRetryDueAt,
  replaceCardSubscription,
  replacedRailsOf,
  replacePixMandate,
  replaceRail,
  type AsaasSubscriptionState,
  type RailDeps,
  type RailStepResult,
  type ReplacedRail,
} from './membershipRails.ts'
import { wooviApiBaseUrl, WooviApiError, wooviApiRequest, wooviText } from './woovi.ts'
import { errorMessage } from './errorLabel.ts'

// How many pending rows one round looks at, and how many the maintenance report reads at the providers.
const RETRY_SCAN = 100
const REPORT_STEPS = 20
/** A mandate in one of these states charges nothing more (the same list woovi-reconcile ends a target on). */
const MANDATE_ENDED = ['CANCELED', 'CANCELLED', 'REJECTED']
/** The steps a round takes unless it names others: the rails a paid plan replaces. */
const PAID_PLAN_STEPS: readonly string[] = Object.values(RAIL_REPLACEMENT_STEP)
/** Every step that ends a rail: those, and the rail a new recurring plan took the place of. */
const EVERY_STEP: readonly string[] = [...PAID_PLAN_STEPS, ...Object.values(RAIL_TAKEOVER_STEP)]
/** How the logs and the reason of a closed row name each step. */
const STEP_NAME: Record<string, { name: string; code: string }> = {
  [RAIL_TAKEOVER_STEP.asaas]: { name: 'card replacement', code: 'card-replacement' },
  [RAIL_TAKEOVER_STEP.woovi]: { name: 'mandate replacement', code: 'mandate-replacement' },
}
const RAIL_STEP_NAME = { name: 'rail replacement', code: 'rail-replacement' }

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** A rail a paid plan, or a new recurring plan, could not stop, as its billing_attempts row tells it. */
export interface RailReplacementStep {
  rail: ReplacedRail
  /** The `event_type` of the row: which step it is (`RAIL_REPLACEMENT_STEP`, `RAIL_TAKEOVER_STEP`). */
  step: string
  attemptKey: string
  /** Missing once the account was deleted (billing rows keep no user then). */
  userId?: string
  planKey?: string
  plan?: BrCheckoutPlan
  /** The card subscription or the Pix mandate to stop. */
  subscriptionId?: string
  /** The rail as the row itself names it. Missing on a row written before rows named it. */
  namedSubscriptionId?: string
  /** On a row of `RAIL_TAKEOVER_STEP`: the card subscription or mandate that took the place of the rail. */
  replacedBy?: string
  /** Retries that failed so far. */
  retries: number
  /** The scheduled retry no longer runs it (`RAIL_STEP_GAVE_UP`). */
  gaveUp: boolean
  error?: string
  failedAt?: string
  lastAttemptAt?: string
  /** When the step may run again (epoch ms). */
  dueAt: number
}

/**
 * A row written before it carried the rail: the rail is the one the purchase recorded on its
 * checkout attempt (`context.replaces`), read from this account's rows of that plan.
 */
async function replacedRailOfPurchase(
  db: BillingDbClient,
  rail: ReplacedRail,
  userId: string,
  planKey: string,
): Promise<string | undefined> {
  const { data, error } = await db.from('billing_attempts')
    .select('context')
    .eq('user_id', userId)
    .eq('plan', planKey)
    .order('created_at', { ascending: false })
    .limit(20)
  if (error) throw new Error(`rail-replacement-purchase-read-failed:${error.code ?? 'unknown'}`)
  for (const row of data ?? []) {
    const id = replacedRailsOf(row.context)[rail]
    if (id) return id
  }
  return undefined
}

/** A row of `RAIL_TAKEOVER_STEP`: the rail a new recurring plan took the place of. */
function isTakeover(step: { rail: ReplacedRail; step: string }): boolean {
  return step.step === RAIL_TAKEOVER_STEP[step.rail]
}

/**
 * The replacement steps still to run, the one that has waited longest first. `gaveUp` adds the
 * ones the scheduled retry stopped running; `userId` keeps to one account; `steps` names the
 * steps to read (the rails a paid plan replaces, when it names none).
 */
export async function pendingRailReplacements(
  db: BillingDbClient,
  options: { userId?: string; gaveUp?: boolean; limit?: number; steps?: readonly string[] } = {},
): Promise<RailReplacementStep[]> {
  let query = db.from('billing_attempts')
    .select('provider,attempt_key,user_id,plan,provider_status,event_type,context,error,created_at,updated_at')
    .in('provider', Object.keys(RAIL_REPLACEMENT_STEP))
    .eq('status', 'error')
    .in('provider_status', options.gaveUp ? [RAIL_STEP_FAILED, RAIL_STEP_GAVE_UP] : [RAIL_STEP_FAILED])
    .in('event_type', [...(options.steps ?? PAID_PLAN_STEPS)])
  if (options.userId) query = query.eq('user_id', options.userId)
  const { data, error } = await query.order('updated_at', { ascending: true }).limit(options.limit ?? RETRY_SCAN)
  if (error) throw new Error(`rail-replacements-read-failed:${error.code ?? 'unknown'}`)
  const steps: RailReplacementStep[] = []
  for (const row of data ?? []) {
    const rail = row.provider === 'woovi' ? 'woovi' : 'asaas'
    const attemptKey = text(row.attempt_key)
    const step = text(row.event_type)
    // The provider and the step of a row always agree; one that does not is not this queue's.
    if (!attemptKey || (step !== RAIL_REPLACEMENT_STEP[rail] && step !== RAIL_TAKEOVER_STEP[rail])) continue
    const userId = text(row.user_id)
    const state = railReplacementState(row)
    // The row of a takeover step is one per rail and names all of it in `context`: the rail, what
    // took its place and the new plan, which is any recurring plan (the step itself decides
    // whether it covers what the rail bills). The row of a paid plan carries the plan in its own
    // column, and only a plan that replaces the rails ever stops one, whatever a row says.
    const takeover = isTakeover({ rail, step })
    const context = record(row.context)
    const planKey = text(takeover ? context.plan : row.plan)
    const named = takeover ? text(context.removed) : state.subscriptionId
    steps.push({
      rail,
      step,
      attemptKey,
      userId,
      planKey,
      plan: planKey && (takeover || brPlanReplacesRails(planKey)) ? brPlanFromKey(planKey) ?? undefined : undefined,
      subscriptionId: named ?? (!takeover && userId && planKey ? await replacedRailOfPurchase(db, rail, userId, planKey) : undefined),
      namedSubscriptionId: named,
      ...(takeover ? { replacedBy: text(context.replacedBy) } : {}),
      retries: state.retries,
      gaveUp: state.state === RAIL_STEP_GAVE_UP,
      error: text(row.error),
      failedAt: text(row.created_at),
      lastAttemptAt: text(row.updated_at),
      dueAt: railRetryDueAt(row),
    })
  }
  return steps
}

/** What Woovi holds for a Pix mandate. */
export interface WooviMandateState {
  status?: string
  readError?: string
}

async function wooviMandateState(id: string, deps: RailDeps): Promise<WooviMandateState> {
  const apiUrl = wooviApiBaseUrl(deps.wooviApiUrl)
  const appId = wooviText(deps.wooviAppId)
  if (!apiUrl || !appId) return { readError: 'woovi-not-configured' }
  if (outOfTime(deps)) return { readError: NOT_READ_OUT_OF_TIME }
  try {
    const payload = await wooviApiRequest(
      apiUrl, appId, `/api/v1/subscriptions/${encodeURIComponent(id)}`, {}, deps.fetchImpl ?? fetch, providerTimeLeft(deps),
    )
    return { status: wooviText(record(payload.subscription).status)?.toUpperCase() }
  } catch (error) {
    return { readError: error instanceof WooviApiError ? error.diagnostic : error instanceof Error ? error.message : 'woovi-read-failed' }
  }
}

/**
 * A pending step ends without a provider write, and `error` keeps why (`RAIL_STEP_CLOSED`). The
 * row of a takeover step is one per rail, so it closes while it is still pending or given up; the
 * row of a paid plan closes only when it is about this rail (`closeRailReplacement`). Never throws.
 */
async function closeStep(db: BillingDbClient, step: RailReplacementStep, reason: string): Promise<void> {
  if (!isTakeover(step)) return closeRailReplacement(db, step.rail, step.attemptKey, step.namedSubscriptionId, reason)
  try {
    const { error } = await db.from('billing_attempts').update({
      status: 'ignored',
      provider_status: RAIL_STEP_CLOSED,
      error: reason,
      updated_at: new Date().toISOString(),
    }).eq('provider', step.rail).eq('attempt_key', step.attemptKey).in('provider_status', [RAIL_STEP_FAILED, RAIL_STEP_GAVE_UP])
    if (error) console.warn(`[membership-rails] ${STEP_NAME[step.step].name} row not closed`, error.code ?? 'unknown')
  } catch {
    console.warn(`[membership-rails] ${STEP_NAME[step.step].name} row not closed`, 'write-threw')
  }
}

/** One pending step, run again. `closed`: the row ended without a provider write. */
async function runRailReplacement(db: BillingDbClient, step: RailReplacementStep, deps: RailDeps): Promise<RailStepResult> {
  const { userId, plan, subscriptionId, replacedBy } = step
  const takeover = isTakeover(step)
  const { name, code } = STEP_NAME[step.step] ?? RAIL_STEP_NAME
  if (!userId || !plan || !subscriptionId || (takeover && !replacedBy)) {
    // A deleted account has no user, and a row that names no rail has nothing to stop. It closes
    // with that reason, so it never holds the rows behind it.
    const reason = `${code}-${userId ? 'row-incomplete' : 'account-gone'}`
    console.error(`[membership-rails] ${name} row cannot be retried`, JSON.stringify({ row: step.attemptKey, reason }))
    await closeStep(db, step, reason)
    return 'closed'
  }
  if (step.rail === 'woovi') {
    // A mandate the payer cancelled in the bank since has nothing left to cancel. The card steps
    // read their subscription by themselves. A read that fails decides nothing: the step still runs.
    const mandate = await wooviMandateState(subscriptionId, deps)
    if (mandate.status && MANDATE_ENDED.includes(mandate.status)) {
      await closeStep(db, step, `woovi-subscription-${mandate.status.toLowerCase()}`)
      return 'closed'
    }
  }
  const retried = { retries: step.retries }
  const result = !takeover ? await replaceRail(db, step.rail, { userId, plan, subscriptionId }, deps, retried)
    : await (step.rail === 'asaas' ? replaceCardSubscription : replacePixMandate)(
      db, { userId, plan, previous: subscriptionId, current: replacedBy! }, deps, retried,
    )
  console.log(`[membership-rails] ${name} retry`, JSON.stringify({
    rail: step.rail, plan: plan.key, subscription: subscriptionId, result, retry: step.retries + 1,
  }))
  return result
}

export interface RailReplacementOutcome {
  attemptKey: string
  rail: ReplacedRail
  result: RailStepResult
}

export interface RailReplacementRound {
  /** The steps this round ran, in order. */
  outcomes: RailReplacementOutcome[]
  /** Due steps this round did not start (its row limit or its time ended). They wait for the next. */
  left: number
}

/** The rails a round left stopped: paused or cancelled now, or found already stopped. */
export function railsStopped(round: RailReplacementRound): number {
  return round.outcomes.filter((outcome) => outcome.result === 'done' || outcome.result === 'already').length
}

/**
 * Runs the pending replacement steps that are due, the one that has waited longest first. With
 * `userId`, only that account's. With `force` (the maintenance run), every pending step, due or
 * not, and the ones the scheduled retry gave up on. With `steps`, the steps it names instead of
 * the rails a paid plan replaces.
 *
 * A round is bounded: at most `limit` steps, and with `budgetMs` no step starts once that time has
 * passed and no provider call of a running step, Asaas or Woovi, waits past it. Never throws.
 */
export async function retryRailReplacements(
  db: BillingDbClient,
  deps: RailDeps,
  options: { limit?: number; budgetMs?: number; now?: number; force?: boolean; userId?: string; steps?: readonly string[] } = {},
): Promise<RailReplacementRound> {
  const outcomes: RailReplacementOutcome[] = []
  // A round of one takeover step says so in its log lines; any other is a round of rails.
  const { name } = (options.steps?.length === 1 ? STEP_NAME[options.steps[0]] : undefined) ?? RAIL_STEP_NAME
  let due = 0
  try {
    const deadline = options.budgetMs === undefined ? undefined : Date.now() + options.budgetMs
    const limit = options.limit ?? 2
    const now = options.now ?? Date.now()
    const steps = (await pendingRailReplacements(db, { userId: options.userId, gaveUp: options.force, steps: options.steps }))
      .filter((step) => options.force || step.dueAt <= now)
    due = steps.length
    for (const step of steps) {
      if (outcomes.length >= limit) break
      if (deadline !== undefined && Date.now() >= deadline) break
      const result = await runRailReplacement(db, step, deadline === undefined ? deps : { ...deps, deadline })
      outcomes.push({ attemptKey: step.attemptKey, rail: step.rail, result })
    }
  } catch (error) {
    console.error(`[membership-rails] ${name} retry stopped`, errorMessage(error))
  }
  const left = Math.max(0, due - outcomes.length)
  if (due) console.log(`[membership-rails] ${name} retry round`, JSON.stringify({ due, ran: outcomes.length, left }))
  return { outcomes, left }
}

export interface ReplacementRetryRound {
  /** Replacements this round ran, whatever their outcome. */
  ran: number
  /** The ones that ended the earlier rail: the card subscription removed, the mandate cancelled. */
  removed: number
  /** Due replacements this round did not start (its row limit or its time ended). They wait for the next. */
  left: number
}

async function takeoverRound(
  db: BillingDbClient,
  deps: RailDeps,
  options: { limit?: number; budgetMs?: number; now?: number },
  rail: ReplacedRail,
): Promise<ReplacementRetryRound> {
  const { outcomes, left } = await retryRailReplacements(db, deps, { ...options, steps: [RAIL_TAKEOVER_STEP[rail]] })
  return { ran: outcomes.length, removed: outcomes.filter((outcome) => outcome.result === 'done').length, left }
}

/**
 * Runs again the removals of an earlier card subscription that failed (the rows
 * `replaceCardSubscription` left pending), the one that has waited longest first. While one of them
 * is pending, the earlier subscription of that account keeps charging next to the new one (or next
 * to the new mandate), so the scheduled billing worker carries this the way it carries the renewal
 * price. A round of `retryRailReplacements` over that one step: the same wait, the same limit of
 * retries and the same bounds. Never throws.
 */
export function retryCardReplacements(
  db: BillingDbClient,
  deps: RailDeps,
  options: { limit?: number; budgetMs?: number; now?: number } = {},
): Promise<ReplacementRetryRound> {
  return takeoverRound(db, deps, options, 'asaas')
}

/**
 * The same for the mandate cancels Woovi refused (the rows `replacePixMandate` left pending):
 * while one is pending, the mandate keeps charging next to the new card subscription. The mandate
 * is read at Woovi first, and the row of one that already ended closes with no cancel. Never throws.
 */
export function retryMandateReplacements(
  db: BillingDbClient,
  deps: RailDeps,
  options: { limit?: number; budgetMs?: number; now?: number } = {},
): Promise<ReplacementRetryRound> {
  return takeoverRound(db, deps, options, 'woovi')
}

/** The rounds that run after an answer in this worker, by account. */
const backgroundRounds = new Map<string, Promise<RailReplacementRound>>()

/**
 * A round for one account that the caller does not wait for: `asaas-reconcile` is called by the
 * buyer's browser, and its answer must not wait for a slow provider. The round starts here and
 * ends on its own, inside `budgetMs`; `EdgeRuntime.waitUntil` keeps the worker alive until it
 * does. While a round of the account still runs in this worker a new call starts no other one and
 * gets the one that runs, so a browser that asks again every few seconds does not pile up calls
 * to a provider that is slow. The promise it returns never rejects.
 */
export function retryRailReplacementsInBackground(
  db: BillingDbClient,
  deps: RailDeps,
  options: { userId: string; limit?: number; budgetMs: number },
): Promise<RailReplacementRound> {
  const running = backgroundRounds.get(options.userId)
  if (running) return running
  const round = retryRailReplacements(db, deps, options).finally(() => {
    if (backgroundRounds.get(options.userId) === round) backgroundRounds.delete(options.userId)
  })
  backgroundRounds.set(options.userId, round)
  keepAlive(round)
  return round
}

export interface RailReplacementReport {
  userId?: string
  rail: ReplacedRail
  step: string
  plan?: string
  subscriptionId?: string
  /** `pending`: the scheduled retry runs it. `gave-up`: only a run with `apply` does. */
  state: 'pending' | 'gave-up'
  retries: number
  error?: string
  failedAt?: string
  lastAttemptAt?: string
  /** When the scheduled retry takes a pending step again. */
  nextAttemptAt?: string
  before?: AsaasSubscriptionState | WooviMandateState
  result?: RailStepResult
  after?: AsaasSubscriptionState | WooviMandateState
}

function providerState(rail: ReplacedRail, id: string, deps: RailDeps): Promise<AsaasSubscriptionState | WooviMandateState> {
  return rail === 'asaas' ? asaasSubscriptionState(id, deps) : wooviMandateState(id, deps)
}

/**
 * The maintenance view of the rails a paid plan or a new recurring plan could not stop
 * (asaas-admin-reconcile): what the provider holds for each one now and, with `apply`, the outcome
 * of running the step again and what the provider holds after it. One call takes the 20 that have
 * waited longest, of every step, the ones the scheduled retry gave up on included.
 *
 * With `deps.deadline` the call is bounded: once that time has passed no step starts and no
 * provider is read (`readError: not-read-out-of-time`), and no provider call waits past it. A
 * listed step that did not run has no `result` and its row is untouched: it has waited longest,
 * so the next call takes it first.
 */
export async function railReplacementsReport(
  db: BillingDbClient,
  deps: RailDeps,
  options: { apply: boolean },
): Promise<RailReplacementReport[]> {
  const steps = await pendingRailReplacements(db, { gaveUp: true, limit: REPORT_STEPS, steps: EVERY_STEP })
  const report: RailReplacementReport[] = []
  for (const step of steps) {
    report.push({
      userId: step.userId,
      rail: step.rail,
      step: step.step,
      plan: step.planKey,
      subscriptionId: step.subscriptionId,
      state: step.gaveUp ? 'gave-up' : 'pending',
      retries: step.retries,
      error: step.error,
      failedAt: step.failedAt,
      lastAttemptAt: step.lastAttemptAt,
      ...(step.gaveUp || !step.dueAt ? {} : { nextAttemptAt: new Date(step.dueAt).toISOString() }),
      ...(step.subscriptionId ? { before: await providerState(step.rail, step.subscriptionId, deps) } : {}),
    })
  }
  if (options.apply) {
    const { outcomes } = await retryRailReplacements(db, deps, {
      force: true, limit: steps.length, steps: EVERY_STEP, ...(deps.deadline === undefined ? {} : { budgetMs: deps.deadline - Date.now() }),
    })
    for (const [index, entry] of report.entries()) {
      const outcome = outcomes.find((item) => item.rail === entry.rail && item.attemptKey === steps[index].attemptKey)
      if (!outcome) continue
      entry.result = outcome.result
      if (entry.subscriptionId) entry.after = await providerState(entry.rail, entry.subscriptionId, deps)
    }
  }
  return report
}
