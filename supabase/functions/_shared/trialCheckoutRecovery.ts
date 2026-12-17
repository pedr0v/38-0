// Service-role recovery. Build the account groups before the first write, including checkouts
// superseded locally or closed by a previous sweep. Only aggregate outcomes leave this module.
import { applyAsaasPayment, asaasPaid, asaasPaymentAt, asaasText, firstAsaasPayment } from './asaasPayments.ts'
import type { BillingDbClient } from './billing.ts'
import {
  cardCharge, closeRemovedSubscriptionCharges, removeAsaasSubscription, startCardTrial,
  subscriptionPages, trialFirstChargeAt, trialOf, trialPaymentList, TRIAL_DAYS, type MemberTrialDeps,
} from './memberTrial.ts'
import { outOfTime } from './membershipRails.ts'
import { dbRows, type PagedSelect } from './trialCheckoutReport.ts'

type Row = Record<string, unknown>
type Candidate = { checkout: Row; subscription: Row; id: string; session: string }

async function inspect(candidate: Candidate, userId: string, deps: MemberTrialDeps) {
  const { checkout, subscription, id, session } = candidate
  const trial = trialOf(checkout.context)
  if (!trial || trial.days !== TRIAL_DAYS || checkout.plan !== 'card' || !id || subscription.status !== 'ACTIVE'
    || (subscription.externalReference && subscription.externalReference !== userId)
    || (checkout.subscription_id && checkout.subscription_id !== id)) return null
  const charges = (await trialPaymentList(deps, { subscription: id })).filter(p => !p.deleted)
  if (charges.some(p => !asaasText(p.id) || (p.checkoutSession && p.checkoutSession !== session)
    || (p.externalReference && p.externalReference !== userId)
    || (p.customer && subscription.customer && p.customer !== subscription.customer))) return null
  const first = firstAsaasPayment(charges)
  if (!first) return null
  const paid = charges.filter(asaasPaid)
  if (paid.length) {
    if (paid.some(p => !asaasPaymentAt(p))) return null
    return { ...candidate, first, paid }
  }
  const payment = cardCharge(subscription, first)
  const due = trialFirstChargeAt(trial.firstDue)
  if (payment.billingType !== 'CREDIT_CARD' || first.dueDate !== trial.firstDue || due.slice(0, 10) !== trial.firstDue
    || Date.parse(due) <= Date.now() || Date.parse(due) > Date.now() + 9 * 86_400_000
    || charges.some(p => p.status !== 'PENDING' || !p.dueDate)) return null
  return { ...candidate, first: payment, paid }
}

export async function recoverTrialCheckouts(db: BillingDbClient, deps: MemberTrialDeps, apply: boolean) {
  const result = { recoverTrialCheckouts: true, apply, activate: 0, grant: 0, removeDuplicate: 0, already: 0, 'needs-decision': 0, failed: 0 }
  const attempts = await dbRows(() => (db.from('billing_attempts')
    .select('attempt_key,checkout_id,user_id,subscription_id,plan,context,created_at') as unknown as PagedSelect)
    .eq('provider', 'asaas').eq('context->trial->>days', String(TRIAL_DAYS)), 'attempt_key', 'checkouts')
  const checkouts = new Map<string, Row>()
  for (const row of attempts) {
    const id = asaasText(row.checkout_id)
    if (id && row.attempt_key === `checkout:${id}`) checkouts.set(id, row)
  }
  const groups = new Map<string, Candidate[]>()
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
      if (!user) { result['needs-decision']++; continue }
      groups.set(user, [...groups.get(user) ?? [], { checkout, subscription, id, session }])
    }
  }

  async function recover(userId: string, group: Candidate[]) {
    if (group.length > 2) return 'needs-decision'
    const { data: profile, error } = await db.from('profiles').select('asaas_subscription_id').eq('id', userId).maybeSingle()
    const { data: trial, error: trialError } = await db.from('membership_trials')
      .select('subscription_id,provider,canceled_at').eq('user_id', userId).maybeSingle()
    if (error || trialError) throw new Error('account-read-failed')
    const existing = asaasText(trial?.subscription_id)
    if (!profile || (trial && (trial.provider !== 'asaas' || trial.canceled_at || !group.some(c => c.id === existing)))) return 'needs-decision'
    if (existing && group.length === 1) return 'already'

    const options = []
    for (const candidate of group) {
      const owners = await db.from('profiles').select('id').eq('asaas_subscription_id', candidate.id).limit(2)
      const trials = await db.from('membership_trials').select('user_id').eq('provider', 'asaas').eq('subscription_id', candidate.id).limit(2)
      if (owners.error || trials.error) throw new Error('owner-read-failed')
      if (owners.data?.some(row => row.id !== userId) || trials.data?.some(row => row.user_id !== userId)) return 'needs-decision'
      const option = await inspect(candidate, userId, deps)
      if (!option) return 'needs-decision'
      options.push(option)
    }
    // Keep a running trial or a paid subscription. For two unpaid checkouts prefer the
    // profile's subscription, then the newer checkout, with a stable tie break on retries.
    const linked = profile.asaas_subscription_id
    options.sort((a, b) => Number(b.id === existing) - Number(a.id === existing)
      || Number(!!b.paid.length) - Number(!!a.paid.length) || Number(b.id === linked) - Number(a.id === linked)
      || String(b.checkout.created_at).localeCompare(String(a.checkout.created_at)) || a.id.localeCompare(b.id))
    const [keep, duplicate] = options
    if (duplicate?.paid.length || (linked && !options.some(c => c.id === linked))) return 'needs-decision'
    const action = existing ? 'already' : keep.paid.length ? 'grant' : 'activate'
    if (apply) {
      if (action === 'activate') {
        const started = await startCardTrial(db, { payment: keep.first, checkoutId: keep.session, recoveryUserId: userId }, deps)
        if (!started) return 'failed'
        if (started.state !== 'started') return 'needs-decision'
      } else if (action === 'grant') {
        for (const payment of keep.paid) {
          await applyAsaasPayment(db, payment, {
            userId, checkoutId: keep.session, initialPaymentId: asaasText(keep.first.id),
            recovery: true, eventType: 'ADMIN_RECONCILE', railDeps: deps,
          })
        }
      }
      if (duplicate) {
        // Access first. Never delete on a stale read if the other card was just charged.
        const fresh = await inspect(duplicate, userId, deps)
        if (!fresh || fresh.paid.length || fresh.first.id !== duplicate.first.id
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
      result[await recover(user, group)]++
    } catch {
      result.failed++
    }
  }
  return result
}
