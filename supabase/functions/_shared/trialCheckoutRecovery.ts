// Service-role recovery. Build the account groups before the first write, including checkouts
// superseded locally or closed by a previous sweep. Only aggregate outcomes leave this module, plus,
// for each account left to a person, its fixed reason and short md5 digests (never an id).
import { createHash } from 'node:crypto'
import { applyAsaasPayment, asaasPaid, asaasPaymentAt, asaasText, firstAsaasPayment } from './asaasPayments.ts'
import type { BillingDbClient } from './billing.ts'
import { asaasGet } from './doubleCharge.ts'
import {
  cardCharge, closeRemovedSubscriptionCharges, removeAsaasSubscription, startCardTrial,
  subscriptionPages, trialFirstChargeAt, trialOf, trialPaymentList, TRIAL_DAYS, type MemberTrialDeps,
} from './memberTrial.ts'
import { outOfTime } from './membershipRails.ts'
import { dbRows, type PagedSelect } from './trialCheckoutReport.ts'

type Row = Record<string, unknown>
export type TrialCandidate = { checkout: Row; subscription: Row; id: string; session: string }

/**
 * Why the recovery leaves an account to a person: one fixed word per `needs-decision`, counted in
 * `needsDecisionReasons` and printed by scripts/reconcile-asaas.mjs. A new way out of `recover` that
 * leaves the account is a new word here, never a reused one.
 */
export const NEEDS_DECISION_REASONS = [
  /** The checkout attempt names no account. */
  'no-user',
  /** More than two completed trial checkouts of the account have a subscription. */
  'too-many-subscriptions',
  /** The account has no profile row. */
  'no-profile',
  /** The account has a trial on another provider, or on a subscription that is not one of these. */
  'other-trial',
  /** The account's trial was canceled. */
  'trial-canceled',
  /** Another account's profile or trial holds one of the subscriptions. */
  'owned-by-another-user',
  /** The checkout is not a card checkout with the trial of TRIAL_DAYS, or the subscription has no id. */
  'not-a-trial-checkout',
  /** The subscription is not ACTIVE at Asaas. */
  'subscription-not-active',
  /** The subscription names another account, or the checkout attempt another subscription. */
  'subscription-mismatch',
  /** A charge of the subscription has no id, or names another checkout, account or customer. */
  'charge-mismatch',
  /** The subscription has no charge. */
  'no-charge',
  /** A paid charge has no payment date. */
  'charge-unreadable',
  /** The first unpaid charge is not a card charge. */
  'charge-not-card',
  /** The first unpaid charge is not due on the trial's first charge day. */
  'trial-date-mismatch',
  /** The trial's first charge day has passed with the charge unpaid. */
  'trial-due-passed',
  /** The trial's first charge day is more than 9 days away. */
  'trial-due-too-far',
  /** A charge is not PENDING, or has no due date. */
  'charge-not-pending',
  /**
   * The subscription that would be removed has a paid charge. Not proof of two payments: a running
   * trial is kept first even when unpaid, so a paid second subscription alone also lands here.
   */
  'paid-duplicate',
  /** The profile links a subscription that is not one of these. */
  'linked-not-an-option',
  /** With apply, the trial RPC did not start the trial (it was refused or already there). */
  'trial-not-started',
] as const
export type NeedsDecisionReason = typeof NEEDS_DECISION_REASONS[number]

/** The first `length` hex characters of the md5 of `value`: how scripts/reconcile-asaas.mjs names an account (8) or a subscription (6). */
export const md5 = (value: string, length: number) => createHash('md5').update(value).digest('hex').slice(0, length)

/** The subscription names another account, or the checkout attempt another subscription. */
export function isAnotherSubscription({ checkout, subscription, id }: TrialCandidate, userId: string): boolean {
  return !!(subscription.externalReference && subscription.externalReference !== userId)
    || !!(checkout.subscription_id && checkout.subscription_id !== id)
}

/** The charges Asaas holds for the candidate, without the deleted ones; null when one is not its own. */
export async function candidateCharges({ subscription, id, session }: TrialCandidate, userId: string, deps: MemberTrialDeps) {
  const charges = (await trialPaymentList(deps, { subscription: id })).filter(p => !p.deleted)
  return charges.some(p => !asaasText(p.id) || (p.checkoutSession && p.checkoutSession !== session)
    || (p.externalReference && p.externalReference !== userId)
    || (p.customer && subscription.customer && p.customer !== subscription.customer)) ? null : charges
}

/** The candidate's subscription read at Asaas now, or null when it is gone or is not the one listed. */
export async function rereadSubscription({ id, session, subscription: listed }: TrialCandidate, deps: MemberTrialDeps): Promise<Row | null> {
  const subscription = await asaasGet({ deps }, `/subscriptions/${encodeURIComponent(id)}`)
  return !subscription || subscription.id !== id || subscription.deleted || subscription.checkoutSession !== session
    || subscription.customer !== listed.customer ? null : subscription
}

/** Another account's profile or trial holds the subscription. */
export async function ownedByAnotherUser(db: BillingDbClient, subscriptionId: string, userId: string): Promise<boolean> {
  const owners = await db.from('profiles').select('id').eq('asaas_subscription_id', subscriptionId).limit(2)
  const trials = await db.from('membership_trials').select('user_id').eq('provider', 'asaas').eq('subscription_id', subscriptionId).limit(2)
  if (owners.error || trials.error) throw new Error('owner-read-failed')
  return !!owners.data?.some(row => row.id !== userId) || !!trials.data?.some(row => row.user_id !== userId)
}

/**
 * Every subscription at Asaas that came from a trial checkout, by the account of the checkout. A
 * subscription whose checkout names no account goes to `noUser` instead.
 */
export async function trialCandidates(
  db: BillingDbClient, deps: MemberTrialDeps, noUser: (subscriptionId: string) => void,
): Promise<Map<string, TrialCandidate[]>> {
  const attempts = await dbRows(() => (db.from('billing_attempts')
    .select('attempt_key,checkout_id,user_id,subscription_id,plan,context,created_at') as unknown as PagedSelect)
    .eq('provider', 'asaas').eq('context->trial->>days', String(TRIAL_DAYS)), 'attempt_key', 'checkouts')
  const checkouts = new Map<string, Row>()
  for (const row of attempts) {
    const id = asaasText(row.checkout_id)
    if (id && row.attempt_key === `checkout:${id}`) checkouts.set(id, row)
  }
  const groups = new Map<string, TrialCandidate[]>()
  const seen = new Set<string>()
  for await (const page of subscriptionPages(deps)) {
    for (const subscription of page) {
      const session = asaasText(subscription.checkoutSession)
      const checkout = session && checkouts.get(session)
      if (!session || !checkout || subscription.deleted) continue
      const id = asaasText(subscription.id) ?? ''
      if (seen.has(id)) throw new Error('unstable-subscription-list')
      seen.add(id)
      const user = asaasText(checkout.user_id)
      if (!user) { noUser(id); continue }
      groups.set(user, [...groups.get(user) ?? [], { checkout, subscription, id, session }])
    }
  }
  return groups
}

async function inspect(candidate: TrialCandidate, userId: string, deps: MemberTrialDeps) {
  const { checkout, subscription, id } = candidate
  const trial = trialOf(checkout.context)
  if (!trial || trial.days !== TRIAL_DAYS || checkout.plan !== 'card' || !id) return 'not-a-trial-checkout'
  if (subscription.status !== 'ACTIVE') return 'subscription-not-active'
  if (isAnotherSubscription(candidate, userId)) return 'subscription-mismatch'
  const charges = await candidateCharges(candidate, userId, deps)
  if (!charges) return 'charge-mismatch'
  const first = firstAsaasPayment(charges)
  if (!first) return 'no-charge'
  const paid = charges.filter(asaasPaid)
  if (paid.length) {
    if (paid.some(p => !asaasPaymentAt(p))) return 'charge-unreadable'
    return { ...candidate, first, paid }
  }
  const payment = cardCharge(subscription, first)
  const due = trialFirstChargeAt(trial.firstDue)
  if (payment.billingType !== 'CREDIT_CARD') return 'charge-not-card'
  if (first.dueDate !== trial.firstDue || due.slice(0, 10) !== trial.firstDue) return 'trial-date-mismatch'
  if (Date.parse(due) <= Date.now()) return 'trial-due-passed'
  if (Date.parse(due) > Date.now() + 9 * 86_400_000) return 'trial-due-too-far'
  if (charges.some(p => p.status !== 'PENDING' || !p.dueDate)) return 'charge-not-pending'
  return { ...candidate, first: payment, paid }
}

type Option = Exclude<Awaited<ReturnType<typeof inspect>>, NeedsDecisionReason>

/**
 * The same candidates read at Asaas now, or null when one is gone or no longer what was planned on.
 * The list that named them is already old when its account's turn comes. A read that fails throws.
 */
async function reread(options: readonly Option[], userId: string, deps: MemberTrialDeps): Promise<Option[] | null> {
  const fresh: Option[] = []
  for (const option of options) {
    const { checkout, id, session } = option
    const subscription = await rereadSubscription(option, deps)
    if (!subscription) return null
    const now = await inspect({ checkout, subscription, id, session }, userId, deps)
    const ids = (charges: readonly Row[]) => charges.map(charge => String(charge.id)).sort().join()
    if (typeof now === 'string' || now.first.id !== option.first.id || ids(now.paid) !== ids(option.paid)) return null
    fresh.push(now)
  }
  return fresh
}

/** One account left to a person: its md5 (8), the md5 (6) of each of its subscriptions, and why. */
export type NeedsDecisionEntry = { account: string | null; subscriptions: string[]; reason: NeedsDecisionReason }

export async function recoverTrialCheckouts(db: BillingDbClient, deps: MemberTrialDeps, apply: boolean) {
  const result = {
    recoverTrialCheckouts: true, apply, activate: 0, grant: 0, removeDuplicate: 0, already: 0, 'needs-decision': 0, failed: 0,
    needsDecisionReasons: {} as Partial<Record<NeedsDecisionReason, number>>,
    needsDecision: [] as NeedsDecisionEntry[],
  }
  // `account` is null when the checkout names none (`no-user`): then the entry is that one subscription.
  const leave = (reason: NeedsDecisionReason, account: string | null, subscriptions: readonly string[]) => {
    result['needs-decision']++
    result.needsDecisionReasons[reason] = (result.needsDecisionReasons[reason] ?? 0) + 1
    result.needsDecision.push({ account: account && md5(account, 8), subscriptions: subscriptions.map(id => md5(id, 6)), reason })
  }
  const groups = await trialCandidates(db, deps, id => leave('no-user', null, [id]))

  type Action = 'activate' | 'grant' | 'already' | 'failed'
  async function recover(userId: string, group: TrialCandidate[]): Promise<Action | { reason: NeedsDecisionReason }> {
    if (group.length > 2) return { reason: 'too-many-subscriptions' }
    const { data: profile, error } = await db.from('profiles').select('asaas_subscription_id').eq('id', userId).maybeSingle()
    const { data: trial, error: trialError } = await db.from('membership_trials')
      .select('subscription_id,provider,canceled_at').eq('user_id', userId).maybeSingle()
    if (error || trialError) throw new Error('account-read-failed')
    const existing = asaasText(trial?.subscription_id)
    if (!profile) return { reason: 'no-profile' }
    if (trial && (trial.provider !== 'asaas' || !group.some(c => c.id === existing))) return { reason: 'other-trial' }
    if (trial?.canceled_at) return { reason: 'trial-canceled' }
    if (existing && group.length === 1) return 'already'

    const options = []
    for (const candidate of group) {
      if (await ownedByAnotherUser(db, candidate.id, userId)) return { reason: 'owned-by-another-user' }
      const option = await inspect(candidate, userId, deps)
      if (typeof option === 'string') return { reason: option }
      options.push(option)
    }
    // Keep a running trial or a paid subscription. For two unpaid checkouts prefer the
    // profile's subscription, then the newer checkout, with a stable tie break on retries.
    const linked = profile.asaas_subscription_id
    options.sort((a, b) => Number(b.id === existing) - Number(a.id === existing)
      || Number(!!b.paid.length) - Number(!!a.paid.length) || Number(b.id === linked) - Number(a.id === linked)
      || String(b.checkout.created_at).localeCompare(String(a.checkout.created_at)) || a.id.localeCompare(b.id))
    let [keep, duplicate] = options
    // Only the one to remove is judged: the kept one may be an unpaid running trial.
    if (duplicate?.paid.length) return { reason: 'paid-duplicate' }
    if (linked && !options.some(c => c.id === linked)) return { reason: 'linked-not-an-option' }
    const action = existing ? 'already' : keep.paid.length ? 'grant' : 'activate'
    if (apply) {
      const fresh = await reread(options, userId, deps)
      if (!fresh) return 'failed'
      ;[keep, duplicate] = fresh
      if (action === 'activate') {
        const started = await startCardTrial(db, { payment: keep.first, checkoutId: keep.session, recoveryUserId: userId }, deps)
        if (!started) return 'failed'
        if (started.state !== 'started') return { reason: 'trial-not-started' }
      } else if (action === 'grant') {
        for (const payment of keep.paid) {
          await applyAsaasPayment(db, payment, {
            userId, checkoutId: keep.session, initialPaymentId: asaasText(keep.first.id),
            recovery: true, eventType: 'ADMIN_RECONCILE', railDeps: deps,
          })
        }
      }
      if (duplicate) {
        // Access first. Never delete on a stale read: the other card may have been charged
        // meanwhile, or the subscription that stays may be gone.
        if (!await reread([keep, duplicate], userId, deps)
          || !(await removeAsaasSubscription(duplicate.id, deps)).removed) return 'failed'
        await closeRemovedSubscriptionCharges(db, duplicate.id, { anonymous: true })
      }
    }
    if (duplicate) result.removeDuplicate++
    return action
  }

  for (const [user, group] of groups) {
    if (outOfTime(deps)) { result.failed++; continue }
    try {
      const outcome = await recover(user, group)
      if (typeof outcome === 'string') result[outcome]++
      else leave(outcome.reason, user, group.map(c => c.id))
    } catch {
      result.failed++
    }
  }
  return result
}
