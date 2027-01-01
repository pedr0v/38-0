import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

// Keep the maintenance key in process memory. Never print provider credentials.
const projectRef = process.env.SUPABASE_PROJECT_REF
if (!projectRef || !/^[a-z]{20}$/.test(projectRef)) throw new Error('Set SUPABASE_PROJECT_REF explicitly.')
const apply = process.argv.includes('--apply')
// --canceled-charges goes alone or with --apply, refused before the key is loaded.
const canceledCharges = process.argv.includes('--canceled-charges')
if (canceledCharges && process.argv.slice(2).some((flag) => !['--canceled-charges', '--apply'].includes(flag))) {
  throw new Error('Run --canceled-charges alone or with --apply.')
}
// --webhook-queue goes alone (with --apply or without): one mode per run, refused before the key is
// loaded.
if (process.argv.includes('--webhook-queue')) {
  const others = ['--restart-trials', '--trial-checkouts', '--recover-trial-checkouts', '--rail-steps', '--verify-double-charge', '--refund', '--remove-subscription'].filter((flag) => process.argv.includes(flag))
  if (others.length) throw new Error(`--webhook-queue goes alone: run it without ${others.join(', ')}.`)
}
// --trial-checkouts only reads, so it goes alone: refused here, before the key is loaded and before
// any other mode can run.
if (process.argv.includes('--trial-checkouts')) {
  const others = ['--restart-trials', '--recover-trial-checkouts', '--apply', '--rail-steps', '--verify-double-charge', '--refund', '--remove-subscription'].filter((flag) => process.argv.includes(flag))
  if (others.length) throw new Error(`--trial-checkouts only reads: run it without ${others.join(', ')}.`)
}
const since = process.argv.includes('--since') ? process.argv[process.argv.indexOf('--since') + 1] : undefined
if (process.argv.includes('--trial-checkouts')) {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(since) ? Date.parse(`${since}T00:00:00Z`) : NaN
  if (!Number.isFinite(start) || start > Date.now() || new Date(start).toISOString().slice(0, 10) !== since) {
    throw new Error('Supply a valid --since YYYY-MM-DD through today.')
  }
}
const recover = process.argv.includes('--recover-trial-checkouts')
// The reasons --recover-trial-checkouts may print: NEEDS_DECISION_REASONS of
// supabase/functions/_shared/trialCheckoutRecovery.ts (tests/reconcile-asaas-script.test.ts keeps them equal).
const NEEDS_DECISION_REASONS = [
  'no-user', 'too-many-subscriptions', 'no-profile', 'other-trial', 'trial-canceled', 'owned-by-another-user',
  'not-a-trial-checkout', 'subscription-not-active', 'subscription-mismatch', 'charge-mismatch', 'no-charge',
  'charge-unreadable', 'charge-not-card', 'trial-date-mismatch', 'trial-due-passed', 'trial-due-too-far',
  'charge-not-pending', 'paid-duplicate', 'linked-not-an-option', 'trial-not-started',
]
if (recover && process.argv.slice(2).some(flag => !['--recover-trial-checkouts', '--apply'].includes(flag))) {
  throw new Error('Run --recover-trial-checkouts alone or with --apply.')
}
// --restart-trials [<account> ...]: the account as the first 8 characters of the md5 of its id, or all 32.
const restartTrials = process.argv.includes('--restart-trials')
// TRIAL_RESTART_REASONS of supabase/functions/_shared/trialRestart.ts (tests/reconcile-asaas-script.test.ts keeps them equal).
const TRIAL_RESTART_REASONS = [
  'not-found', 'ambiguous-account', 'out-of-time', 'read-failed', 'no-profile',
  'active-access', 'store-subscription', 'was-member', 'trial-used', 'trial-on-paused-subscription', 'payer-used-trial',
  'canceled-by-player', 'trial-refused-before', 'too-many-subscriptions', 'linked-elsewhere', 'owned-by-another-user',
  'not-a-trial-checkout', 'subscription-changed', 'subscription-mismatch', 'subscription-not-active',
  'charge-mismatch', 'paid-charge', 'charge-not-open', 'no-charge', 'charge-not-card', 'trial-date-mismatch', 'not-past-due',
  'not-recorded',
  'paid-meanwhile', 'duplicate-not-removed', 'charges-not-removed', 'date-not-set', 'date-not-held',
  'new-charge-unread', 'new-charge-mismatch', 'trial-refused', 'trial-not-started',
]
const restartAccounts = restartTrials ? process.argv.slice(2).filter((flag) => !['--restart-trials', '--apply'].includes(flag)) : []
if (restartTrials) {
  if (restartAccounts.some((name) => !/^([0-9a-f]{8}|[0-9a-f]{32})$/.test(name)) || restartAccounts.length > 20) {
    throw new Error('Run --restart-trials with up to 20 accounts (md5 of the id, 8 or 32 characters) and --apply only.')
  }
  if (apply && !restartAccounts.length) throw new Error('--restart-trials --apply needs the accounts on the command line.')
}
const response = spawnSync('supabase', ['projects', 'api-keys', '--project-ref', projectRef, '-o', 'json'], { encoding: 'utf8' })
if (response.status !== 0) throw new Error('Supabase could not load the maintenance credential.')
const keys = JSON.parse(response.stdout)
const key = keys.find((entry) => entry.name === 'service_role')?.api_key
if (!key) throw new Error('The project has no service-role credential.')

// --verify-double-charge <account>: one account that may have paid twice for the same period. It
// prints every payment of the account as the provider holds it, who paid each one and which paid
// payments cover the same period. The account is named as in the cards: the first 8 characters of
// the md5 of its id. Payments, subscriptions and customers print as the first 6 of the md5 of
// theirs. The payer's document, name and card come from the function as keyed digests that only
// compare inside one answer; no document, name, card number or e-mail is ever printed.
//
// --refund <payment> and --remove-subscription <subscription> (each may repeat, named as printed)
// act on that account, and only on what DOUBLE_CHARGE_CASES lists. Without --apply the function
// says what it would do and changes nothing. With --apply it refunds the whole payment, or removes
// the subscription, reads the provider again and writes a billing_attempts row (MANUAL_REFUND,
// MANUAL_SUB_REMOVED). The function refuses a refund unless the same CPF/CNPJ paid another payment
// of the same account that covers the whole period, and never refunds both halves of a pair. When
// only the proof that the money is the same payer's is missing (another card, a Pix from another
// CPF, a card or bank account the provider does not tell), or billing does not know the plan of
// one of the two payments, the verdict is `needs-decision` and nothing is refunded: a person decides.
//
// The closed list of what this script may ask to refund or remove (card t_a0c68b1e, 19/11/2026).
// A new case is a new line here, reviewed like any other change.
const DOUBLE_CHARGE_CASES = {
  '3ade1cec': { remove: ['3e6333'], refund: ['4b376c', '528c49', '56f808'] },
  'f696c904': { remove: ['d8488b'], refund: ['d125cf', '419bc7'] },
  'bc7f3c37': { remove: ['fcb95b'], refund: ['631b30'] },
  '423c9c3b': { remove: ['50ce88'], refund: ['748192'] },
  '49fc8083': { remove: ['b6c142'], refund: ['c6cecb'] },
  'bc94a126': { remove: ['fb1e47'], refund: [] },
  '41f766b9': { remove: ['55df25'], refund: [] },
}
if (process.argv.includes('--verify-double-charge')) {
  const md5 = (value, length) => value ? createHash('md5').update(String(value)).digest('hex').slice(0, length) : null
  const valuesOf = (flag) => process.argv.flatMap((arg, index) => arg === flag ? [process.argv[index + 1]] : [])
  const account = valuesOf('--verify-double-charge')[0]
  if (!account || !/^[0-9a-f]{8}$/.test(account)) throw new Error('Name the account by the first 8 characters of the md5 of its id.')
  const wanted = { refund: valuesOf('--refund'), remove: valuesOf('--remove-subscription') }
  for (const [kind, refs] of Object.entries(wanted)) {
    for (const ref of refs) {
      if (!ref || !/^[0-9a-f]{6}$/.test(ref)) throw new Error(`Name what to ${kind} by the 6 characters the read printed.`)
      if (!DOUBLE_CHARGE_CASES[account]?.[kind].includes(ref)) throw new Error(`${ref} is not in the closed list of account ${account}: nothing was asked.`)
    }
  }
  // The account id is found among the accounts that ever paid, and stays in memory.
  const headers = { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' }
  const users = new Set()
  for (let offset = 0; ; offset += 1000) {
    const page = await fetch(`https://${projectRef}.supabase.co/rest/v1/billing_payments?select=user_id&order=user_id,payment_key&limit=1000&offset=${offset}`, {
      headers, signal: AbortSignal.timeout(60_000),
    })
    const rows = await page.json()
    if (!page.ok || !Array.isArray(rows)) throw new Error(`Could not list the accounts that paid (HTTP ${page.status}).`)
    for (const row of rows) users.add(row.user_id)
    if (rows.length < 1000) break
  }
  const matches = [...users].filter((id) => md5(id, 8) === account)
  if (matches.length !== 1) throw new Error(`${matches.length} accounts with a payment match ${account}.`)
  // `act` is false for the read that comes first: it carries nothing to act on, and no apply.
  const ask = async (request, act) => {
    const result = await fetch(`https://${projectRef}.supabase.co/functions/v1/asaas-admin-reconcile`, {
      method: 'POST', headers, body: JSON.stringify({ doubleCharge: { userId: matches[0], ...request }, apply: act && apply }), signal: AbortSignal.timeout(120_000),
    })
    const body = await result.json()
    // A failure may name the account: only its kind is printed.
    if (!result.ok || !Array.isArray(body.payments)) throw new Error(`Double charge read failed (HTTP ${result.status}): ${String(body.error ?? 'unknown').split(':').slice(0, 2).join(':').slice(0, 80)}`)
    return body
  }
  let body = await ask({}, false)
  if (wanted.refund.length || wanted.remove.length) {
    // What was named by its short form is found in the read of this very account, one match each.
    const idOf = (ref, ids, what) => {
      const found = [...new Set(ids)].filter((id) => md5(id, 6) === ref)
      if (found.length !== 1) throw new Error(`${found.length} ${what} of account ${account} match ${ref}: nothing was asked.`)
      return found[0]
    }
    body = await ask({
      refund: wanted.refund.map((ref) => idOf(ref, body.payments.map((payment) => payment.paymentId), 'payments')),
      removeSubscription: wanted.remove.map((ref) => idOf(ref, body.subscriptions.map((subscription) => subscription.subscriptionId), 'subscriptions')),
    }, true)
  }
  for (const payment of body.payments) {
    console.log(JSON.stringify({
      account, payment: md5(payment.paymentId, 6), provider: payment.provider, subscription: md5(payment.subscriptionId, 6),
      customer: md5(payment.customerId, 6), plan: payment.plan, method: payment.method, amount: payment.amount, paidAt: payment.paidAt,
      status: payment.providerStatus, paid: payment.paid, refunded: payment.refunded, gift: payment.gift, lifetime: payment.lifetime,
      readError: payment.readError, payer: payment.payer,
      overlaps: payment.overlaps.map((other) => ({ ...other, paymentId: undefined, payment: md5(other.paymentId, 6) })),
      coveredBy: md5(payment.coveredBy, 6) ?? undefined,
      manualRefund: payment.manualRefund ? { status: payment.manualRefund.status, coveredBy: md5(payment.manualRefund.coveredBy, 6) } : undefined,
      verdict: payment.verdict, refundable: payment.refundable, blockers: payment.blockers,
    }))
  }
  for (const subscription of body.subscriptions) {
    console.log(JSON.stringify({
      account, subscription: md5(subscription.subscriptionId, 6), provider: subscription.provider, plan: subscription.plan,
      isProfile: subscription.isProfile, state: subscription.state, removable: subscription.removable, blockers: subscription.blockers,
    }))
  }
  for (const action of body.actions) {
    console.log(JSON.stringify({
      account, action: action.kind, target: md5(action.id, 6), result: action.result, blockers: action.blockers, error: action.error,
      amount: action.amount, coveredBy: md5(action.coveredBy, 6) ?? undefined, after: action.after,
    }))
  }
  console.log(JSON.stringify({
    account, apply, payments: body.payments.length,
    refundable: body.payments.filter((payment) => payment.refundable).map((payment) => md5(payment.paymentId, 6)),
    // Same CPF/CNPJ, but the card or the bank account the money came from is not proven the same,
    // or the plan of one of the two payments is not known: the function refunds none of these. A
    // person decides, outside this script.
    needsDecision: body.payments.filter((payment) => payment.verdict === 'needs-decision').map((payment) => md5(payment.paymentId, 6)),
    removable: body.subscriptions.filter((subscription) => subscription.removable).map((subscription) => md5(subscription.subscriptionId, 6)),
    idsInAnotherAccount: body.idsInAnotherAccount, access: body.access,
  }))
  // An action that did not end as asked fails the run, so nobody reads a half-done list as done.
  const settled = apply ? ['done', 'already'] : ['would-run', 'already']
  process.exit(body.actions.some((action) => !settled.includes(action.result)) || body.access.unchanged !== true ? 1 : 0)
}
// --rail-steps: the promo card subscriptions still on their first-cycle price because the move to
// the renewal price failed after the grant, or because Asaas refuses it on the subscription and
// each invoice is moved by itself (`state: waiting`). Without --apply it only reads what Asaas
// holds for each one; with --apply it runs the step again and reads Asaas once more. It never
// grants. Accounts print as a short hash, so the output can go into a PR or a card.
// One call has 100 s on the server for everything it asks of Asaas and Woovi. With --apply, `left`
// counts the listed steps it did not get to: nothing was changed for them, so run it again.
if (process.argv.includes('--rail-steps')) {
  const result = await fetch(`https://${projectRef}.supabase.co/functions/v1/asaas-admin-reconcile`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ railSteps: true, apply }), signal: AbortSignal.timeout(120_000),
  })
  const body = await result.json()
  if (!result.ok || !Array.isArray(body.steps)) throw new Error(`Rail steps failed: ${JSON.stringify(body)}`)
  const short = (value) => value ? createHash('sha256').update(String(value)).digest('hex').slice(0, 8) : null
  for (const step of body.steps) {
    console.log(JSON.stringify({
      account: short(step.userId), subscription: short(step.subscriptionId), plan: step.plan, renewalPlan: step.renewalPlan,
      state: step.state, nextLookAt: step.nextLookAt,
      failure: step.error, failedAt: step.failedAt, lastAttemptAt: step.lastAttemptAt,
      before: step.before, result: step.result, after: step.after,
    }))
  }
  const results = body.steps.map((step) => step.result)
  console.log(JSON.stringify({
    apply, pending: body.steps.length,
    // Asaas refuses the price on the subscription: its invoices are moved as Asaas generates them.
    waitingForInvoice: body.steps.filter((step) => step.state === 'waiting' || step.result === 'waiting').length,
    moved: results.filter((value) => value === 'done' || value === 'already').length,
    // The subscription no longer charges (paused, expired or removed): the step is closed for good.
    closed: results.filter((value) => value === 'closed').length,
    stillFailing: results.filter((value) => value === 'failed' || value === 'unresolved').length,
    left: body.stepsLeft,
  }))
  // The card subscriptions and Pix mandates a paid plan was to stop (a lifetime purchase, an annual
  // plan) or a new recurring plan took the place of (`step` CARD_REPLACED, MANDATE_REPLACED), and the
  // provider refused, so the account may be paying twice. `pending` ones are run again by the
  // scheduled worker; `gave-up` ones failed every retry and only --apply runs them again.
  // `before` and `after` are what Asaas or Woovi holds for the rail.
  if (!Array.isArray(body.replacements)) {
    console.log(JSON.stringify({ railReplacements: null, note: 'The deployed asaas-admin-reconcile does not report them yet.' }))
    process.exit(0)
  }
  for (const entry of body.replacements) {
    console.log(JSON.stringify({
      account: short(entry.userId), rail: entry.rail, step: entry.step, plan: entry.plan, subscription: short(entry.subscriptionId),
      state: entry.state, retries: entry.retries, failure: entry.error, failedAt: entry.failedAt,
      lastAttemptAt: entry.lastAttemptAt, nextAttemptAt: entry.nextAttemptAt,
      before: entry.before, result: entry.result, after: entry.after,
    }))
  }
  const outcomes = body.replacements.map((entry) => entry.result)
  console.log(JSON.stringify({
    apply, railReplacements: body.replacements.length,
    gaveUp: body.replacements.filter((entry) => entry.state === 'gave-up').length,
    stopped: outcomes.filter((value) => value === 'done' || value === 'already').length,
    // The rail bills Patrono and the paid plan covers the membership only, or it had already ended.
    closed: outcomes.filter((value) => value === 'skipped' || value === 'closed').length,
    stillFailing: outcomes.filter((value) => value === 'failed').length,
    left: body.replacementsLeft,
  }))
  const left = (body.stepsLeft ?? 0) + (body.replacementsLeft ?? 0)
  if (left) console.log(JSON.stringify({ left, note: 'The time of the call ended before these steps ran. Nothing was changed for them: run the command again.' }))
  process.exit(0)
}
// --recover-trial-checkouts previews all completed trial checkouts. Only --apply changes access
// or deletes a duplicate. A negative offset forces older deployments to reject the request
// before they can fall through to the default payment importer with apply enabled.
if (recover) {
  const result = await fetch(`https://${projectRef}.supabase.co/functions/v1/asaas-admin-reconcile`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ recoverTrialCheckouts: true, offset: -1, apply }), signal: AbortSignal.timeout(120_000),
  })
  const body = await result.json()
  if (!result.ok || body.recoverTrialCheckouts !== true || body.apply !== apply) throw new Error('Trial recovery failed.')
  const counts = {}
  for (const action of ['activate', 'grant', 'removeDuplicate', 'already', 'needs-decision', 'failed']) {
    if (!Number.isSafeInteger(body[action]) || body[action] < 0) throw new Error('Invalid trial recovery response.')
    counts[action] = body[action]
  }
  // Each account left to a person, with its fixed reason (NEEDS_DECISION_REASONS in
  // supabase/functions/_shared/trialCheckoutRecovery.ts): the account as the first 8 characters of
  // the md5 of its id (as --verify-double-charge names it, null when the checkout names no account)
  // and its subscriptions as the first 6. Only what has exactly that shape is printed, so no id can
  // leave through this list.
  const reasons = body.needsDecisionReasons
  if (reasons === undefined && body.needsDecision === undefined) {
    console.log(JSON.stringify({ apply, ...counts, needsDecisionReasons: null, note: 'The deployed asaas-admin-reconcile does not say why yet.' }))
    process.exit(counts.failed || counts['needs-decision'] ? 1 : 0)
  }
  // regex.test() would read 12345678 or ['abcdef'] as text: check the type first.
  const digest = (value, length) => typeof value === 'string' && new RegExp(`^[0-9a-f]{${length}}$`).test(value)
  const known = (word) => typeof word === 'string' && NEEDS_DECISION_REASONS.includes(word)
  const entries = Array.isArray(body.needsDecision) ? body.needsDecision : null
  if (!reasons || typeof reasons !== 'object' || Array.isArray(reasons) || !entries || entries.length !== counts['needs-decision']
    || Object.entries(reasons).some(([word, count]) => !known(word) || !Number.isSafeInteger(count) || count < 1)
    || Object.values(reasons).reduce((sum, count) => sum + count, 0) !== counts['needs-decision']
    || entries.some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry) || !known(entry.reason)
      || !(entry.account === null || digest(entry.account, 8))
      || !Array.isArray(entry.subscriptions) || entry.subscriptions.some((value) => !digest(value, 6)))
    || Object.entries(reasons).some(([word, count]) => entries.filter((entry) => entry.reason === word).length !== count)) {
    throw new Error('Invalid trial recovery response.')
  }
  for (const entry of entries) {
    console.log(JSON.stringify({ needsDecision: entry.reason, account: entry.account, subscriptions: entry.subscriptions }))
  }
  console.log(JSON.stringify({ apply, ...counts, needsDecisionReasons: reasons }))
  process.exit(counts.failed || counts['needs-decision'] ? 1 : 0)
}
// --restart-trials: accounts that chose the card trial, never got it and whose first charge day passed
// unpaid. Without --apply it only reads (every such account when none is named) and prints, for each,
// what it would do or why it would refuse. With --apply, and only for the accounts named, it removes
// the old open charges and the older of two subscriptions, moves the next charge 7 days ahead and
// starts the trial. `failed` with `paused: false` and a reason other than paid-meanwhile means the card
// may still be charged. Running it again never gives a second trial.
if (restartTrials) {
  const result = await fetch(`https://${projectRef}.supabase.co/functions/v1/asaas-admin-reconcile`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ restartTrials: true, accounts: restartAccounts, offset: -1, apply }), signal: AbortSignal.timeout(150_000),
  })
  const body = await result.json()
  if (!result.ok || body.restartTrials !== true || body.apply !== apply || !Array.isArray(body.accounts)) throw new Error('Trial restart failed.')
  // Only what has exactly this shape is printed, so no id can leave through the answer.
  const matches = (pattern) => (value) => typeof value === 'string' && pattern.test(value)
  const orNull = (check) => (value) => value === null || check(value)
  const shape = {
    account: matches(/^[0-9a-f]{8}$/),
    action: (value) => ['restart', 'already', 'refused', 'failed'].includes(value),
    reason: orNull((value) => TRIAL_RESTART_REASONS.includes(value)),
    subscription: orNull(matches(/^[0-9a-f]{6}$/)),
    duplicate: orNull(matches(/^[0-9a-f]{6}$/)),
    openCharges: orNull((value) => Number.isSafeInteger(value) && value >= 0),
    nextCharge: orNull(matches(/^\d{4}-\d{2}-\d{2}$/)),
    paused: orNull((value) => typeof value === 'boolean'),
  }
  const entries = body.accounts
  if (entries.some((entry) => !entry || typeof entry !== 'object'
    || Object.entries(shape).some(([field, valid]) => !valid(entry[field]))
    || (['refused', 'failed'].includes(entry.action)) !== (entry.reason !== null)
    || (restartAccounts.length && !restartAccounts.some((name) => name.startsWith(entry.account))))) {
    throw new Error('Invalid trial restart response.')
  }
  const counts = { restart: 0, already: 0, refused: 0, failed: 0 }
  for (const entry of entries) {
    counts[entry.action]++
    console.log(JSON.stringify(Object.fromEntries(Object.keys(shape).map((field) => [field, entry[field]]))))
  }
  console.log(JSON.stringify({ apply, ...counts }))
  process.exit(counts.failed || (restartAccounts.length && counts.refused) ? 1 : 0)
}
// --trial-checkouts --since YYYY-MM-DD: what Asaas holds for the trial checkouts opened since that
// day. It only reads, and is refused with --apply or another mode (top of the file). Everything it
// prints is a count, an event name or a digest keyed for that one answer, so the output can go into
// a card; nothing in it is an id.
//
// How to read it. `trialCheckout` are the subscriptions that lead back to a trial checkout and
// `linkedBy` says through which field: both charge and subscription checkout sessions can identify
// a trial. An external reference alone does not establish which checkout was completed.
// `noCheckout.firstChargedLikeATrial` are the ones no field leads back to a checkout. In
// `trialCheckout`, `openChargeWithoutTrial` are cards that will be charged with no trial given, and
// `openChargeWithTrialRefused` the ones whose trial was refused and whose card can still be charged.
//
// Conclude only from `complete: true`. Both groups at zero do not prove that no trial checkout ended
// in a subscription: one removed at Asaas, with no link and no charge left, counts in neither. Check
// `noCheckout.subscriptions` and `noCheckout.deleted` too.
if (process.argv.includes('--trial-checkouts')) {
  const result = await fetch(`https://${projectRef}.supabase.co/functions/v1/asaas-admin-reconcile`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ trialCheckouts: true, since }), signal: AbortSignal.timeout(120_000),
  })
  const body = await result.json()
  // A function deployed before this mode answers its default read, which names accounts: not printed.
  if (!result.ok || body.trialCheckouts !== true) {
    throw new Error(`Trial checkouts read failed (HTTP ${result.status}): ${String(body.error ?? 'the deployed function does not have this read yet').slice(0, 80)}`)
  }
  for (const entry of body.listed) console.log(JSON.stringify(entry))
  for (const webhook of body.webhooks ?? []) console.log(JSON.stringify({ webhook }))
  for (const [group, counts] of Object.entries(body.subscriptions ?? {})) console.log(JSON.stringify({ group, ...counts }))
  console.log(JSON.stringify({
    missingDateCreated: body.missingDateCreated, since: body.since, complete: body.complete, notRead: body.notRead, recorded: body.recorded, charges: body.charges,
    trialEvents: body.trialEvents, listed: body.subscriptions === null ? null : body.listed.length, notListed: body.notListed,
  }))
  process.exit(body.complete === true ? 0 : 1)
}
// --webhook-queue: the queue of the Asaas webhook that sends payment events to asaas-webhook.
// Asaas interrupts it after 15 failed deliveries in a row; then no payment event reaches the site
// until it is reactivated, and Asaas deletes events older than 14 days. Without --apply it only
// reads: the queue's state and the events it subscribes. With --apply it reactivates the queue and
// subscribes PAYMENT_CREATED, on the site's webhook only, and reads it again: `confirmed` says the
// queue is running with every event the site needs. It prints states and event names, never an
// address, a token, an e-mail or an id, and exits 1 when the queue is not confirmed running.
if (process.argv.includes('--webhook-queue')) {
  const result = await fetch(`https://${projectRef}.supabase.co/functions/v1/asaas-admin-reconcile`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ webhookQueue: true, apply }), signal: AbortSignal.timeout(120_000),
  })
  const body = await result.json()
  // A function deployed before this mode answers its default read, which names accounts: not printed.
  if (!result.ok || body.webhookQueue !== true) {
    throw new Error(`Webhook queue read failed (HTTP ${result.status}): ${String(body.error ?? 'the deployed function does not have this mode yet').slice(0, 80)}`)
  }
  const hook = (entry) => ({
    enabled: entry.enabled, interrupted: entry.interrupted, penalizedRequests: entry.penalizedRequests, sendType: entry.sendType,
    hasAuthToken: entry.hasAuthToken, events: entry.events, missingEvents: entry.missingEvents,
  })
  const queue = (read) => read ? { state: read.state, notRead: read.notRead, otherWebhooks: read.otherWebhooks, webhooks: (read.webhooks ?? []).map(hook) } : undefined
  const applied = body.applied
  console.log(JSON.stringify({
    apply: body.apply, ...queue(body),
    applied: applied ? { result: applied.result, reason: applied.reason, confirmed: applied.confirmed, after: queue(applied.after) } : undefined,
  }))
  const running = (read) => read?.state === 'ok' && read.webhooks?.[0]?.interrupted === false
  process.exit((apply ? applied?.confirmed === true : running(body)) ? 0 : 1)
}
// --canceled-charges: the card subscriptions their owner canceled, as Asaas holds them, and every
// charge that can still bill the card (PENDING or OVERDUE): status, due date and value in BRL.
// Without --apply it only reads. With --apply it pauses each subscription whose profile is still
// canceled, removes its open charges and reads Asaas again. It never touches a paid charge or
// anyone's access. Accounts print as the first 8 characters of the md5 of their id and
// subscriptions as the first 6, and only what has the expected shape is printed.
//
// Results that end the run with 1: `failed` and `unconfirmed` (run it again, it finishes what is
// left) and `changed` (the profile changed while this ran: a person checks the subscription).
if (canceledCharges) {
  const matches = (value, pattern) => typeof value === 'string' && pattern.test(value)
  const state = (value) => {
    if (value === null || value === undefined) return value
    if (!matches(value.status, /^[A-Z_]{1,20}$/) || !Array.isArray(value.openCharges)) throw new Error('Invalid canceled charges response.')
    return {
      status: value.status,
      openCharges: value.openCharges.map((charge) => {
        if (!['PENDING', 'OVERDUE'].includes(charge?.status) || !(charge.dueDate === null || matches(charge.dueDate, /^\d{4}-\d{2}-\d{2}$/))
          || !(charge.value === null || Number.isFinite(charge.value))) throw new Error('Invalid canceled charges response.')
        return { status: charge.status, dueDate: charge.dueDate, value: charge.value }
      }),
    }
  }
  // CanceledChargesResult of supabase/functions/_shared/asaasCanceledCharges.ts.
  const results = ['removed', 'already', 'not-canceled', 'changed', 'unconfirmed', 'failed']
  const total = { accounts: 0, withOpenCharges: 0, openCharges: 0, notRead: 0 }
  const counts = {}
  let after
  do {
    const result = await fetch(`https://${projectRef}.supabase.co/functions/v1/asaas-admin-reconcile`, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
      // A function deployed before this mode refuses the negative offset. Without it, it would run
      // the default payment importer with apply enabled.
      body: JSON.stringify({ canceledCharges: true, offset: -1, apply, after }), signal: AbortSignal.timeout(120_000),
    })
    const body = await result.json()
    if (!result.ok || body.canceledCharges !== true || body.apply !== apply || !Array.isArray(body.entries)) {
      throw new Error(`Canceled charges failed (HTTP ${result.status}). The deployed function may not have this mode yet.`)
    }
    const lines = body.entries.map((entry) => {
      if (!matches(entry?.account, /^[0-9a-f]{8}$/) || !matches(entry.subscription, /^[0-9a-f]{6}$/)
        || (apply ? !results.includes(entry.result) : entry.result !== undefined)
        || !(entry.failure === undefined || matches(entry.failure, /^[a-z]+(-[a-z]+)+(-\d{3})?$/))
        || entry.before === undefined) throw new Error('Invalid canceled charges response.')
      return {
        account: entry.account, subscription: entry.subscription, before: state(entry.before),
        result: entry.result, after: state(entry.after), failure: entry.failure,
      }
    })
    // Each call starts after the last account of the one before, so the run always ends.
    if (body.next !== null && !(matches(body.next, /^[0-9a-f]{32}$/) && body.next > (after ?? ''))) throw new Error('Invalid canceled charges response.')
    for (const line of lines) {
      console.log(JSON.stringify(line))
      total.accounts++
      if (line.before === null) total.notRead++
      if (line.before?.openCharges.length) total.withOpenCharges++
      total.openCharges += line.before?.openCharges.length ?? 0
      if (line.result) counts[line.result] = (counts[line.result] ?? 0) + 1
    }
    after = body.next
  } while (after !== null)
  console.log(JSON.stringify({ apply, ...total, results: apply ? counts : undefined }))
  process.exit(total.notRead || counts.failed || counts.unconfirmed || counts.changed ? 1 : 0)
}
const users = new Map()
let offset = 0
let receipts = 0
let missing = 0
let imported = 0
let legacyAliases = 0
let subscriptions = 0
let amount = 0
do {
  const result = await fetch(`https://${projectRef}.supabase.co/functions/v1/asaas-admin-reconcile`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ offset, apply }), signal: AbortSignal.timeout(120_000),
  })
  const body = await result.json()
  if (!result.ok) throw new Error(`Reconciliation failed at offset ${offset}: ${JSON.stringify(body)}`)
  for (const row of body.results) {
    const first = users.get(row.userId)
    users.set(row.userId, { before: first?.before ?? row.before, after: row.after, latestPayment: [first?.latestPayment, ...row.receipts.map((p) => p.paymentAt)].filter(Boolean).sort().at(-1) })
    subscriptions++
    for (const payment of row.receipts) {
      receipts++
      if (!payment.existing && !payment.legacyInitial) { missing++; amount += payment.amount ?? 0 }
      if (payment.legacyInitial) legacyAliases++
      if (payment.applied) imported++
    }
  }
  console.log(JSON.stringify({ apply, subscriptions, totalSubscriptions: body.totalSubscriptions, receipts, missing, legacyAliases, imported }))
  offset = body.nextOffset
} while (offset !== null)
const active = (p) => p?.paid && (p.paid_until === null || Date.parse(p.paid_until) > Date.now())
console.log(JSON.stringify({ apply, subscriptions, users: users.size, receipts, missing, legacyAliases, imported, missingAmountBRL: amount,
  activeBefore: [...users.values()].filter((u) => active(u.before)).length,
  activeAfter: [...users.values()].filter((u) => active(u.after)).length,
  restored: [...users.values()].filter((u) => !active(u.before) && active(u.after)).length,
  expiredWithRecentPayment: [...users.values()].filter((u) => !active(u.after) && Date.parse(u.latestPayment) + 33 * 86400000 > Date.now()).length,
}))
