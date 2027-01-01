// Service-role maintenance: gives the trial to an account that chose it on the card checkout, never
// got it and whose first charge day passed unpaid. `startCardTrial` cannot: it only starts a trial on
// the day the checkout set. Here the old open charges go, Asaas gets a new first charge day
// TRIAL_DAYS ahead, and only then the trial starts. Only md5 digests and fixed words leave this module.
import { asaasPaid, asaasText, firstAsaasPayment, type AsaasPayment } from './asaasPayments.ts'
import {
  billingDay, isOpenAsaasCharge, pauseAsaasAgain, removeOpenAsaasCharges, updateAsaasSubscription,
} from './asaasPause.ts'
import type { BillingDbClient, BillingDbResult } from './billing.ts'
import { writeBillingAttempt } from './membership.ts'
import {
  cardCharge, closeRemovedSubscriptionCharges, isLaterTrialInvoice, readTrialPayer, recordTrialStarted, removeAsaasSubscription,
  requestTrialStart, trialOf, trialPaymentList, TRIAL_DAYS, TRIAL_REFUSED_EVENT, TRIAL_UNEXPECTED_EVENT,
  type MemberTrialDeps, type TrialStart,
} from './memberTrial.ts'
import {
  candidateCharges, isAnotherSubscription, md5, ownedByAnotherUser, rereadSubscription, trialCandidates,
  type TrialCandidate,
} from './trialCheckoutRecovery.ts'

/** Why an account was left as it was (`refused`) or not finished (`failed`). Printed by scripts/reconcile-asaas.mjs. */
export const TRIAL_RESTART_REASONS = [
  // Refused: nothing was changed.
  'not-found', 'ambiguous-account', 'out-of-time', 'read-failed', 'no-profile',
  'active-access', 'store-subscription', 'was-member', 'trial-used', 'trial-on-paused-subscription', 'payer-used-trial',
  'canceled-by-player', 'trial-refused-before', 'too-many-subscriptions', 'linked-elsewhere', 'owned-by-another-user',
  'not-a-trial-checkout', 'subscription-changed', 'subscription-mismatch', 'subscription-not-active',
  'charge-mismatch', 'paid-charge', 'charge-not-open', 'no-charge', 'charge-not-card', 'trial-date-mismatch', 'not-past-due',
  'not-recorded',
  // Failed: some of it was changed and the trial did not start. `paused` says how the card was left.
  'paid-meanwhile', 'duplicate-not-removed', 'charges-not-removed', 'date-not-set', 'date-not-held',
  'new-charge-unread', 'new-charge-mismatch', 'trial-refused', 'trial-not-started',
] as const
export type TrialRestartReason = typeof TRIAL_RESTART_REASONS[number]

export interface TrialRestartEntry {
  /** md5 of the account (8), or the name given when it matches no account or more than one. */
  account: string
  action: 'restart' | 'already' | 'refused' | 'failed'
  reason: TrialRestartReason | null
  /** md5 (6) of the subscription that stays, and of the one that goes. */
  subscription: string | null
  duplicate: string | null
  openCharges: number | null
  nextCharge: string | null
  /** After a failure: the subscription is paused and holds no open charge. Null when nothing failed. */
  paused: boolean | null
}

/** `billing_attempts.error` of a restart that began and did not finish: the next run may go on from there. */
const RESTART_MARK = 'trial-restart'
// What one account may still need once its changes begin. A restart is not begun with less.
const ACCOUNT_BUDGET_MS = 30_000
/** Paid, being charged or refunded: anything that is no longer just waiting for a payment. */
const isPaidOrSettling = (charge: AsaasPayment) => charge.deleted !== true && !isOpenAsaasCharge(charge)

type Row = Record<string, unknown>
type Plan = { userId: string; keep: TrialCandidate; duplicate?: TrialCandidate; openCharges: number; start: TrialStart }
type Refusal = { refused: TrialRestartReason }

class RestartFailure extends Error {
  constructor(readonly reason: TrialRestartReason, readonly detail?: string) {
    super(reason)
  }
}

/** Runs one step; whatever it throws becomes `reason`, except a failure that already has its own. */
async function step<T>(reason: TrialRestartReason, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw error instanceof RestartFailure ? error : new RestartFailure(reason)
  }
}

async function readRow(query: PromiseLike<BillingDbResult<Row>>): Promise<Row | null> {
  const { data, error } = await query
  if (error) throw new Error('account-read-failed')
  return data ?? null
}

/** Mirrors `membership_was_member` and the other refusals of `start_membership_trial`, before anything changes. */
async function accountRefusal(db: BillingDbClient, userId: string, group: readonly TrialCandidate[]): Promise<Refusal | 'already' | null> {
  const profile = await readRow(db.from('profiles')
    .select('paid,paid_until,patron_until,stripe_event_created_at,native_subscription_expires_at,asaas_subscription_id,asaas_canceled')
    .eq('id', userId).maybeSingle())
  if (!profile) return { refused: 'no-profile' }
  const trial = await readRow(db.from('membership_trials').select('provider,subscription_id').eq('user_id', userId).maybeSingle())
  if (trial) {
    const own = trial.provider === 'asaas' && group.find(c => c.id === trial.subscription_id)
    if (!own) return { refused: 'trial-used' }
    return own.subscription.status === 'ACTIVE' ? 'already' : { refused: 'trial-on-paused-subscription' }
  }
  if (profile.native_subscription_expires_at) return { refused: 'store-subscription' }
  if (profile.paid) return { refused: 'active-access' }
  if (profile.paid_until || profile.patron_until || profile.stripe_event_created_at) return { refused: 'was-member' }
  if (await readRow(db.from('billing_webhook_events').select('user_id').eq('user_id', userId).limit(1).maybeSingle())) {
    return { refused: 'was-member' }
  }
  if (profile.asaas_canceled) return { refused: 'canceled-by-player' }
  if (group.length > 2) return { refused: 'too-many-subscriptions' }
  const linked = profile.asaas_subscription_id
  return linked && !group.some(c => c.id === linked) ? { refused: 'linked-elsewhere' } : null
}

/** Null when the candidate may go on. `resuming`: an earlier restart already paused it or removed its charges. */
function chargesRefusal(candidate: TrialCandidate, charges: readonly AsaasPayment[], resuming: boolean): TrialRestartReason | null {
  if (charges.some(asaasPaid)) return 'paid-charge'
  if (charges.some(isPaidOrSettling)) return 'charge-not-open'
  if (resuming) return null
  const first = firstAsaasPayment(charges)
  if (!first) return 'no-charge'
  if (cardCharge(candidate.subscription, first).billingType !== 'CREDIT_CARD') return 'charge-not-card'
  const firstDue = trialOf(candidate.checkout.context)?.firstDue
  if (!firstDue || first.dueDate !== firstDue) return 'trial-date-mismatch'
  return firstDue < billingDay(new Date()) ? null : 'not-past-due'
}

async function payerUsedTrial(db: BillingDbClient, payer: TrialStart['payer']): Promise<boolean> {
  for (const [column, hash] of [['payer_hash', payer.docHash], ['card_hash', payer.cardHash]] as const) {
    if (hash && await readRow(db.from('membership_trials').select('user_id').eq(column, hash).limit(1).maybeSingle())) return true
  }
  return false
}

/** Reads the account, its subscriptions and their charges again, and says what would be done. Only reads. */
async function judge(db: BillingDbClient, deps: MemberTrialDeps, userId: string, group: readonly TrialCandidate[]): Promise<Plan | Refusal | 'already'> {
  const refusal = await accountRefusal(db, userId, group)
  if (refusal) return refusal
  const listed = [...group].sort((a, b) =>
    String(b.checkout.created_at).localeCompare(String(a.checkout.created_at)) || a.id.localeCompare(b.id))
  const mark = await readRow(db.from('billing_attempts').select('event_type,error')
    .eq('provider', 'asaas').eq('attempt_key', `trial:${listed[0].id}`).maybeSingle())
  if (mark?.event_type === TRIAL_REFUSED_EVENT) return { refused: 'trial-refused-before' }
  const resuming = String(mark?.error ?? '').split(' | ')[0] === RESTART_MARK

  const fresh: TrialCandidate[] = []
  let openCharges = 0
  for (const candidate of listed) {
    if (trialOf(candidate.checkout.context)?.days !== TRIAL_DAYS || candidate.checkout.plan !== 'card' || !candidate.id) return { refused: 'not-a-trial-checkout' }
    if (await ownedByAnotherUser(db, candidate.id, userId)) return { refused: 'owned-by-another-user' }
    const subscription = await rereadSubscription(candidate, deps)
    if (!subscription) return { refused: 'subscription-changed' }
    const now = { ...candidate, subscription }
    if (isAnotherSubscription(now, userId)) return { refused: 'subscription-mismatch' }
    if (subscription.status !== 'ACTIVE' && !(resuming && subscription.status === 'INACTIVE')) return { refused: 'subscription-not-active' }
    const charges = await candidateCharges(now, userId, deps)
    if (!charges) return { refused: 'charge-mismatch' }
    const reason = chargesRefusal(now, charges, resuming)
    if (reason) return { refused: reason }
    openCharges += charges.length
    fresh.push(now)
  }
  const [keep, duplicate] = fresh
  const customerId = asaasText(keep.subscription.customer)
  const payer = await readTrialPayer({ customerId, subscriptionId: keep.id }, deps)
  if (await payerUsedTrial(db, payer)) return { refused: 'payer-used-trial' }
  return {
    userId, keep, duplicate, openCharges,
    start: {
      userId, plan: 'card', checkoutId: keep.session, subscriptionId: keep.id, customerId, payer,
      firstDue: billingDay(new Date(Date.now() + TRIAL_DAYS * 86_400_000)),
    },
  }
}

/** The `trial:<subscription>` row while the trial has not started. The sweep only acts on TRIAL_REFUSED rows. */
function mark(db: BillingDbClient, { start }: Plan, failure?: RestartFailure): Promise<void> {
  return writeBillingAttempt(db, 'asaas', {
    attempt_key: `trial:${start.subscriptionId}`,
    status: 'ignored',
    user_id: start.userId,
    checkout_id: start.checkoutId,
    provider_status: 'TRIAL',
    event_type: TRIAL_UNEXPECTED_EVENT,
    error: [RESTART_MARK, failure?.reason, failure?.detail].filter(Boolean).join(' | ').slice(0, 300),
    context: { subscription: start.subscriptionId.slice(0, 64), firstDue: start.firstDue },
  })
}

async function restart(db: BillingDbClient, deps: MemberTrialDeps, plan: Plan): Promise<{ reason: TrialRestartReason; paused: boolean | null } | null> {
  const { keep, duplicate, start } = plan
  const key = deps.asaasApiKey ?? ''
  const unpaidCharges = async (subscriptionId: string) => {
    const charges = (await trialPaymentList(deps, { subscription: subscriptionId })).filter(c => !c.deleted)
    if (charges.some(isPaidOrSettling)) throw new RestartFailure('paid-meanwhile')
    return charges
  }
  try {
    await mark(db, plan)
  } catch {
    return { reason: 'not-recorded', paused: null }
  }
  let dateSent = false
  try {
    if (duplicate) {
      await step('duplicate-not-removed', async () => {
        await unpaidCharges(duplicate.id)
        // Paused first, so Asaas generates no charge between the removals.
        const stopped = await pauseAsaasAgain(key, duplicate.id, 'trial-restart')
        const left = await unpaidCharges(duplicate.id)
        if (!stopped.chargesRemoved || left.length
          || !(await removeAsaasSubscription(duplicate.id, deps)).removed) throw new Error('duplicate-left')
      })
      await closeRemovedSubscriptionCharges(db, duplicate.id, { anonymous: true })
    }
    await step('charges-not-removed', async () => {
      await removeOpenAsaasCharges(key, keep.id, await unpaidCharges(keep.id))
      if ((await unpaidCharges(keep.id)).length) throw new Error('charges-left')
    })
    dateSent = true
    const held = await step('date-not-set', () => updateAsaasSubscription(key, keep.id, { status: 'ACTIVE', nextDueDate: start.firstDue }))
    if (held !== start.firstDue) throw new RestartFailure('date-not-held')
    // Asaas may generate the new charge at once or days later, and with it the invoice of the month after:
    // none is fine, else exactly one is due on the new date and the others in later months, one a day.
    const created = await step('new-charge-unread', () => unpaidCharges(keep.id))
    const first = created.find(c => c.dueDate === start.firstDue)
    if (created.length && (!first || new Set(created.map(c => c.dueDate)).size !== created.length
      || created.some(c => c !== first && !isLaterTrialInvoice(String(c.dueDate), start.firstDue)))) throw new RestartFailure('new-charge-mismatch')
    const ready = { ...start, paymentId: asaasText(first?.id) }
    // The database answers `already` to a repeat, so a lost answer is asked for once more.
    const answer = await step('trial-not-started', () => requestTrialStart(db, ready).catch(() => requestTrialStart(db, ready)))
    if (answer.status === 'refused') throw new RestartFailure('trial-refused', answer.reason)
    await recordTrialStarted(db, ready, true)
    return null
  } catch (error) {
    const failure = error instanceof RestartFailure ? error : new RestartFailure('trial-not-started')
    return await stop(failure)
  }

  async function stop(failure: RestartFailure) {
    const paid = await trialPaymentList({ ...deps, deadline: undefined }, { subscription: keep.id })
      .then(charges => charges.some(isPaidOrSettling), () => false)
    const outcome = paid ? new RestartFailure('paid-meanwhile') : failure
    // A payment on the old date is a normal purchase: the subscription goes on. Once the new date was
    // sent, it would bill the card again in TRIAL_DAYS days, so it stops like every other failure.
    const undone = paid && !dateSent ? null : await pauseAsaasAgain(key, keep.id, 'trial-restart')
    await mark(db, plan, outcome).catch(() => console.error('[trial-restart] reason not recorded'))
    return { reason: outcome.reason, paused: !!undone?.chargesRemoved }
  }
}

/**
 * Without `apply` only reads, and with no `names` it looks at every account with a trial checkout.
 * `names` are md5 digests of account ids, whole or their first 8 characters. Nothing is ever done to
 * an account that is not named.
 */
export async function restartTrials(
  db: BillingDbClient, deps: MemberTrialDeps, request: { names: readonly string[]; apply: boolean },
) {
  const { names, apply } = request
  if (apply && !names.length) throw new Error('accounts-required')
  const groups = await trialCandidates(db, deps, () => {})
  const accounts: TrialRestartEntry[] = []
  const entry = (account: string, values: Partial<TrialRestartEntry> & Pick<TrialRestartEntry, 'action'>): TrialRestartEntry => ({
    account, reason: null, subscription: null, duplicate: null, openCharges: null, nextCharge: null, paused: null, ...values,
  })
  const chosen = new Set<string>(names.length ? [] : groups.keys())
  for (const name of new Set(names)) {
    const users = [...groups.keys()].filter(user => md5(user, 32).startsWith(name))
    if (users.length === 1) chosen.add(users[0])
    else accounts.push(entry(name.slice(0, 8), { action: 'refused', reason: users.length ? 'ambiguous-account' : 'not-found' }))
  }

  async function run(userId: string, group: readonly TrialCandidate[]): Promise<TrialRestartEntry> {
    const account = md5(userId, 8)
    if (deps.deadline !== undefined && deps.deadline - Date.now() < ACCOUNT_BUDGET_MS) return entry(account, { action: 'refused', reason: 'out-of-time' })
    const plan = await judge(db, deps, userId, group).catch((): Refusal => ({ refused: 'read-failed' }))
    if (plan === 'already') return entry(account, { action: 'already' })
    if ('refused' in plan) return entry(account, { action: 'refused', reason: plan.refused })
    const facts = {
      subscription: md5(plan.keep.id, 6), duplicate: plan.duplicate ? md5(plan.duplicate.id, 6) : null,
      openCharges: plan.openCharges, nextCharge: plan.start.firstDue,
    }
    const failed = apply ? await restart(db, deps, plan) : null
    if (!failed) return entry(account, { ...facts, action: 'restart' })
    return entry(account, { ...facts, ...failed, action: failed.reason === 'not-recorded' ? 'refused' : 'failed' })
  }

  for (const userId of chosen) accounts.push(await run(userId, groups.get(userId) ?? []))
  return { restartTrials: true, apply, accounts }
}
