import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { applyAsaasPayment, asaasPaid, asaasPaymentAt, asaasText, firstAsaasPayment, listAsaasPayments } from '../_shared/asaasPayments.ts'
import { canceledChargesReport } from '../_shared/asaasCanceledCharges.ts'
import { doubleCharge } from '../_shared/doubleCharge.ts'
import { railDepsFromEnv, renewalPriceStepsReport } from '../_shared/membershipRails.ts'
import { railReplacementsReport } from '../_shared/railReplacementRetry.ts'
import { recoverTrialCheckouts } from '../_shared/trialCheckoutRecovery.ts'
import { restartTrials } from '../_shared/trialRestart.ts'
import { sinceDay, trialCheckoutReport } from '../_shared/trialCheckoutReport.ts'
import { asaasWebhookQueueReport } from '../_shared/asaasWebhookQueue.ts'
import { errorName } from '../_shared/errorLabel.ts'
import { timingSafeEqual } from '../_shared/webhookSecret.ts'
import { withSentry } from '../_shared/sentry.ts'

// One `railSteps`, `doubleCharge` or `trialCheckouts` call has this long for everything it asks of Asaas and Woovi,
// so its answer leaves before the platform ends the request (150 s) and before
// scripts/reconcile-asaas.mjs stops waiting for it (120 s). What `railSteps` did not get to is
// counted in the answer, for the next call; `doubleCharge` refuses what it had no time for, and
// `trialCheckouts` names the list it cut short.
const RAIL_STEPS_BUDGET_MS = 100_000

// Maintenance requires the service role. The default operation only reads data.
Deno.serve(withSentry('asaas-admin-reconcile', async (req) => {
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const authorization = req.headers.get('Authorization') ?? ''
  const token = authorization.match(/^Bearer (\S+)$/)?.[1]
  let authorized = !!serviceKey && timingSafeEqual(authorization, `Bearer ${serviceKey}`)
  // A project's valid CLI service JWT can differ from its injected runtime key.
  // Verify the presented credential against Auth's service-role-only admin API.
  if (!authorized && token) {
    const verifier = createClient(Deno.env.get('SUPABASE_URL')!, token)
    const { error } = await verifier.auth.admin.listUsers({ page: 1, perPage: 1 })
    authorized = !error
  }
  if (!serviceKey || !authorized) {
    return Response.json({ error: 'service-role-only' }, { status: 403 })
  }
  try {
    const body = await req.json()
    // `canceledCharges`: the charges Asaas still holds for card subscriptions their owner canceled,
    // alone; with `apply` it removes them (`_shared/asaasCanceledCharges.ts`). It is checked before
    // the other modes, so none of them can run next to it. `offset` -1 is what makes a function
    // deployed before this mode refuse the request instead of importing payments.
    if (body.canceledCharges !== undefined) {
      if (body.canceledCharges !== true || (body.apply !== undefined && typeof body.apply !== 'boolean')
        || Object.keys(body).some((key) => !['canceledCharges', 'apply', 'offset', 'after'].includes(key))
        || (body.offset !== undefined && body.offset !== -1)
        || (body.after !== undefined && (typeof body.after !== 'string' || !/^[0-9a-f]{32}$/.test(body.after)))) {
        return Response.json({ error: 'invalid-canceled-charges-request' }, { status: 400 })
      }
      try {
        const db = asBillingDbClient(createClient(Deno.env.get('SUPABASE_URL')!, serviceKey))
        return Response.json(await canceledChargesReport(db, Deno.env.get('ASAAS_API_KEY') ?? '', { apply: body.apply === true, after: body.after }))
      } catch (error) {
        console.error('[asaas-admin-reconcile] canceled charges failed', errorName(error))
        return Response.json({ error: 'canceled-charges-failed' }, { status: 500 })
      }
    }
    // `restartTrials`: the trial of accounts whose first charge day passed unpaid, alone
    // (`_shared/trialRestart.ts`). `accounts` are md5 digests of account ids; `apply` needs them.
    if (body.restartTrials !== undefined) {
      const names = body.accounts ?? []
      if (body.restartTrials !== true || (body.apply !== undefined && typeof body.apply !== 'boolean')
        || Object.keys(body).some((key) => !['restartTrials', 'accounts', 'apply', 'offset'].includes(key))
        || (body.offset !== undefined && body.offset !== -1)
        || !Array.isArray(names) || names.length > 20
        || names.some((name) => typeof name !== 'string' || !/^([0-9a-f]{8}|[0-9a-f]{32})$/.test(name))
        || (body.apply === true && !names.length)) {
        return Response.json({ error: 'invalid-trial-restart-request' }, { status: 400 })
      }
      try {
        const db = asBillingDbClient(createClient(Deno.env.get('SUPABASE_URL')!, serviceKey))
        const deps = { ...railDepsFromEnv(), serviceRoleKey: serviceKey, deadline: Date.now() + RAIL_STEPS_BUDGET_MS }
        return Response.json(await restartTrials(db, deps, { names, apply: body.apply === true }))
      } catch (error) {
        console.error('[asaas-admin-reconcile] trial restart failed', errorName(error))
        return Response.json({ error: 'trial-restart-failed' }, { status: 500 })
      }
    }
    // `webhookQueue`: the queue of the Asaas webhook that sends to asaas-webhook, alone; with `apply`
    // it reactivates the queue and subscribes PAYMENT_CREATED (`_shared/asaasWebhookQueue.ts`).
    if (body.webhookQueue !== undefined) {
      if (body.webhookQueue !== true || (body.apply !== undefined && typeof body.apply !== 'boolean')
        || [body.railSteps, body.doubleCharge, body.trialCheckouts, body.recoverTrialCheckouts].some((other) => other !== undefined)) {
        return Response.json({ error: 'invalid-webhook-queue-request' }, { status: 400 })
      }
      return Response.json(await asaasWebhookQueueReport({ ...railDepsFromEnv(), deadline: Date.now() + 30_000 }, { apply: body.apply === true }))
    }
    // `trialCheckouts` only reads, so it goes alone. With a mode or a flag that can write, or with a
    // value that is not `true` (which would fall through to another mode), nothing is read or asked.
    if (body.trialCheckouts !== undefined && (body.trialCheckouts !== true
      || [body.railSteps, body.doubleCharge, body.apply, body.recoverTrialCheckouts, body.offset].some((other) => other !== undefined))) {
      return Response.json({ error: 'invalid-trial-checkouts-request' }, { status: 400 })
    }
    if (body.trialCheckouts && !sinceDay(body.since)) {
      return Response.json({ error: 'invalid-trial-checkouts-since' }, { status: 400 })
    }
    if (body.recoverTrialCheckouts !== undefined) {
      if (body.recoverTrialCheckouts !== true || (body.apply !== undefined && typeof body.apply !== 'boolean')
        || Object.keys(body).some(key => !['recoverTrialCheckouts', 'apply', 'offset'].includes(key))
        || (body.offset !== undefined && body.offset !== -1)) {
        return Response.json({ error: 'invalid-trial-recovery-request' }, { status: 400 })
      }
      try {
        const db = asBillingDbClient(createClient(Deno.env.get('SUPABASE_URL')!, serviceKey))
        const deps = { ...railDepsFromEnv(), serviceRoleKey: serviceKey, deadline: Date.now() + RAIL_STEPS_BUDGET_MS }
        return Response.json(await recoverTrialCheckouts(db, deps, body.apply === true))
      } catch {
        console.error('[asaas-admin-reconcile] trial recovery failed')
        return Response.json({ error: 'trial-recovery-failed' }, { status: 500 })
      }
    }
    const offset = Number(body.offset ?? 0)
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('invalid-offset')
    const apply = body.apply === true
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey)
    const db = asBillingDbClient(admin)
    // `railSteps`: the promo card subscriptions whose move to the renewal price failed after the
    // grant, or that Asaas does not let change price (their invoices are moved one by one). It
    // reads what Asaas holds for each one; with `apply` it runs the step again and reads Asaas
    // once more. It never grants and never touches a subscription without a pending step.
    if (body.railSteps === true) {
      // Both lists share the time of the call: once it has passed no step starts, between one row
      // and the next, and no provider call waits past it.
      const deps = { ...railDepsFromEnv(), deadline: Date.now() + RAIL_STEPS_BUDGET_MS }
      const steps = await renewalPriceStepsReport(db, deps, { apply })
      // `replacements`: the card subscriptions and Pix mandates a paid plan was to stop and the
      // provider refused. The same view: what the provider holds, and with `apply` the step run again.
      const replacements = await railReplacementsReport(db, deps, { apply })
      // With `apply`, the listed steps this call did not run (they have no `result`): its time
      // ended first. Their rows are untouched, for the next call.
      const notRun = (entries: { result?: unknown }[]) => apply ? entries.filter((entry) => entry.result === undefined).length : 0
      return Response.json({
        railSteps: true, apply, steps, replacements, stepsLeft: notRun(steps), replacementsLeft: notRun(replacements),
      })
    }
    // `doubleCharge`: one account that may have paid twice for the same period. It reads every
    // payment of the account at its provider and who paid each one, as digests: no document, name
    // or card number leaves the function. `refund` and `removeSubscription` name what to act on;
    // each is checked again here (same account, same payer, a paid payment that covers the period)
    // and refused otherwise. Without `apply` nothing is changed anywhere. It never touches access.
    if (body.doubleCharge !== undefined) {
      const request = body.doubleCharge && typeof body.doubleCharge === 'object' ? body.doubleCharge as Record<string, unknown> : {}
      const userId = typeof request.userId === 'string' ? request.userId : ''
      // Only to compare with the e-mail the provider holds for the payer; it is not returned.
      const { data: owner } = /^[0-9a-f-]{36}$/i.test(userId) ? await admin.auth.admin.getUserById(userId) : { data: null }
      const report = await doubleCharge(db, { ...railDepsFromEnv(), deadline: Date.now() + RAIL_STEPS_BUDGET_MS }, {
        userId, apply, accountEmail: owner?.user?.email ?? undefined,
        refund: request.refund as string[] | undefined,
        removeSubscription: request.removeSubscription as string[] | undefined,
      })
      return Response.json(report)
    }
    // `trialCheckouts`: what Asaas holds for the trial checkouts opened since a day (`since`), and
    // which events its webhook sends. It only reads, and a request that also carries `apply` was
    // refused above: counts and digests of this call, no id and nothing about a person
    // (`_shared/trialCheckoutReport.ts`).
    if (body.trialCheckouts === true) {
      const deps = { ...railDepsFromEnv(), deadline: Date.now() + RAIL_STEPS_BUDGET_MS }
      return Response.json(await trialCheckoutReport(db, deps, { since: body.since }))
    }
    const subscriptions = new Map<string, string>()
    for (let page = 0; ; page += 1000) {
      const { data, error } = await admin.from('billing_attempts')
        .select('subscription_id,user_id').eq('provider', 'asaas')
        .not('subscription_id', 'is', null).order('attempt_key').range(page, page + 999)
      if (error) throw new Error(error.message)
      for (const row of data ?? []) {
        if (!row.user_id) continue
        const existing = subscriptions.get(row.subscription_id)
        if (existing && existing !== row.user_id) throw new Error('ambiguous-asaas-subscription-owner')
        subscriptions.set(row.subscription_id, row.user_id)
      }
      if ((data?.length ?? 0) < 1000) break
    }
    const { data: profiles, error: profileError } = await admin.from('profiles')
      .select('id,asaas_subscription_id').not('asaas_subscription_id', 'is', null)
    if (profileError) throw new Error(profileError.message)
    for (const profile of profiles ?? []) {
      const existing = subscriptions.get(profile.asaas_subscription_id)
      if (existing && existing !== profile.id) throw new Error('ambiguous-asaas-profile-owner')
      subscriptions.set(profile.asaas_subscription_id, profile.id)
    }
    const entries = [...subscriptions.entries()].sort(([a], [b]) => a.localeCompare(b))
    const batch = entries.slice(offset, offset + 5)
    const results = []
    for (const [subscriptionId, userId] of batch) {
      const payments = await listAsaasPayments(Deno.env.get('ASAAS_API_KEY') ?? '', { subscription: subscriptionId })
      const initialPaymentId = asaasText(firstAsaasPayment(payments)?.id)
      const { data: before, error: beforeError } = await admin.from('profiles').select('paid,paid_until').eq('id', userId).maybeSingle()
      if (beforeError) throw new Error(beforeError.message)
      const { data: grants, error: grantsError } = await admin.from('billing_webhook_events')
        .select('grant_key,event_type').eq('provider', 'asaas').eq('user_id', userId)
      if (grantsError) throw new Error(grantsError.message)
      const keys = new Set((grants ?? []).map((g) => g.grant_key))
      const legacyKeys = new Set((grants ?? []).filter((g) => g.event_type !== 'CHECKOUT_PAYMENT_ALIAS').map((g) => g.grant_key))
      const receipts = []
      for (const payment of payments.filter(asaasPaid)) {
        const reference = asaasText(payment.externalReference)
        if (reference && reference !== userId) throw new Error('asaas-payment-owner-mismatch')
        const at = asaasPaymentAt(payment)
        if (!at) throw new Error('asaas-recovery-payment-date-missing')
        const checkoutId = asaasText(payment.checkoutSession)
        const existing = keys.has(`payment:${payment.id}`)
        const legacyInitial = payment.id === initialPaymentId && !!checkoutId && legacyKeys.has(`checkout:${checkoutId}`)
        const applied = apply ? await applyAsaasPayment(db, payment, {
          userId, initialPaymentId, eventType: 'ADMIN_RECONCILE', recovery: true,
        }) : false
        receipts.push({ paymentId: payment.id, checkoutId, paymentAt: at, amount: payment.value, status: payment.status, existing, legacyInitial, applied })
      }
      const { data: after, error: afterError } = await admin.from('profiles').select('paid,paid_until').eq('id', userId).maybeSingle()
      if (afterError) throw new Error(afterError.message)
      results.push({ subscriptionId, userId, before, after, receipts, pending: payments.filter((p) => !asaasPaid(p)).length })
    }
    return Response.json({ apply, offset, totalSubscriptions: entries.length, nextOffset: offset + batch.length < entries.length ? offset + batch.length : null, results })
  } catch (error) {
    console.error('[asaas-admin-reconcile] reconciliation failed', String(error))
    return Response.json({ error: String(error) }, { status: 500 })
  }
}))
