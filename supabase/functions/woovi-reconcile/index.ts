// Scheduled Woovi billing backstop. It walks a leased LRU queue of pending charges and recurring
// subscriptions, including profiles whose paid_until has expired. Invoke with the service-role
// gateway JWT or the shared x-cron-secret convention used by the other scheduled workers.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { isUpgradePlanKey } from '../_shared/brPlans.ts'
import { cors, json } from '../_shared/discord.ts'
import { railDepsFromEnv, retryRenewalPriceSteps } from '../_shared/membershipRails.ts'
import { railsStopped, retryCardReplacements, retryMandateReplacements, retryRailReplacements } from '../_shared/railReplacementRetry.ts'
import { memberTrialDepsFromEnv, sweepTrialCheckouts } from '../_shared/memberTrial.ts'
import { sweepPromoInvoices } from '../_shared/promoCharges.ts'
import { retryStripeRails } from '../_shared/stripeMemberRail.ts'
import { checkAsaasWebhookQueue } from '../_shared/asaasWebhookQueue.ts'
import {
  bindDeferredWooviMandate,
  wooviApiBaseUrl,
  WooviApiError,
  wooviApiRequest,
  wooviInstallments,
  wooviPlan,
  wooviText,
  type WooviRecord,
} from '../_shared/woovi.ts'
import { findWooviCheckoutAttempt, processWooviPayment, repairWooviRenewalGaps } from '../_shared/wooviBilling.ts'
import { patronUpgradeHandler } from '../_shared/patronUpgrade.ts'
import { isWooviCronAuthorizedRequest } from '../_shared/wooviCron.ts'
import { withSentry } from '../_shared/sentry.ts'

type Target = { correlation_id: string; user_id: string; plan: string; provider_id?: string }

// The Asaas retry is a guest in this worker. One run gives it two rows and 20 s: past that no
// step starts and no Asaas call is still waiting, so a slow Asaas cannot hold the Woovi run's
// answer. The rows it did not reach stay first in line for the next run, five minutes later.
const RAIL_RETRY_ROWS = 2
const RAIL_RETRY_BUDGET_MS = 20_000
// So is the sweep of the promo card invoices nobody paid: two per run, and it stops waiting for
// Asaas after 15 s. An invoice it did not reach is first in line five minutes later.
const INVOICE_SWEEP_ROWS = 2
const INVOICE_SWEEP_BUDGET_MS = 15_000
// And the earlier card subscription Asaas did not remove when a new one took its place: while it is
// pending the account is charged twice, so two per run, with 15 s of Asaas at most.
const CARD_RETRY_ROWS = 2
const CARD_RETRY_BUDGET_MS = 15_000
// And the card subscription or Pix mandate a paid plan was to stop (a lifetime purchase, an annual
// plan) and the provider refused: the account pays twice while it is pending. Two per run, with
// 15 s at most for what they ask of Asaas and of Woovi.
const RAIL_STOP_ROWS = 2
const RAIL_STOP_BUDGET_MS = 15_000
// The same for the Pix Automático mandate Woovi did not cancel when a card subscription took its
// place: two per run, and none starts after 15 s.
const MANDATE_RETRY_ROWS = 2
const MANDATE_RETRY_BUDGET_MS = 15_000
// And for the Stripe subscription a Patrono paid in Brazil was to end and Stripe (or the write of
// the member clock) refused: two per run, and none starts after 15 s.
const STRIPE_RAIL_ROWS = 2
const STRIPE_RAIL_BUDGET_MS = 15_000
// And the 7-day trials no event started (the webhook was lost or the start failed) and the refused
// ones whose subscription Asaas did not remove: either one charges on day 7 a trial nobody got.
// Two rows that need Asaas per run, and none starts after 10 s.
const TRIAL_SWEEP_ROWS = 2
const TRIAL_SWEEP_BUDGET_MS = 10_000
// And one read of the Asaas webhook queue: when Asaas interrupts it, no payment event reaches the
// site, so each run logs it as an error. At most 5 s.
const WEBHOOK_QUEUE_BUDGET_MS = 5_000

function record(value: unknown): WooviRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as WooviRecord : {}
}

function batchSize(req: Request): Promise<number> {
  return req.json().catch(() => ({})).then((value) => {
    const requested = record(value).limit
    return typeof requested === 'number' && Number.isInteger(requested)
      ? Math.max(1, Math.min(requested, 25))
      : 12
  })
}

Deno.serve(withSentry('woovi-reconcile', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ ok: false, error: 'method-not-allowed' }, 405)
  if (!isWooviCronAuthorizedRequest(req)) return json({ ok: false, error: 'unauthorized' }, 401)

  const appId = wooviText(Deno.env.get('WOOVI_APP_ID'))
  const apiUrl = wooviApiBaseUrl(Deno.env.get('WOOVI_API_URL'))
  if (!appId || !apiUrl) return json({ ok: false, error: 'woovi-not-configured' }, 503)

  const limit = await batchSize(req)
  const leaseToken = crypto.randomUUID()
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const db = asBillingDbClient(admin)
  // The renewal guard runs first, so a failed queue claim never skips it. It repairs any account
  // whose newest paid installment did not extend the access, and logs [woovi-renewal-gap].
  const renewalGaps = (await repairWooviRenewalGaps(db)).length
  // This is the only scheduled billing worker, so the card steps that failed after a grant (a
  // promo subscription still on its first-cycle price at Asaas) ride on it. They run beside the
  // Woovi queue, never before it: the retry never throws, grants nothing and is bounded in rows
  // and in time (it logs how many due rows it left for the next run).
  const railSteps = retryRenewalPriceSteps(db, railDepsFromEnv(), { limit: RAIL_RETRY_ROWS, budgetMs: RAIL_RETRY_BUDGET_MS })
  // The same goes for the promo card invoices nobody paid: a hosted checkout expires by itself
  // after an hour, an invoice opened through the API does not, so this run removes it at Asaas.
  // Bounded like the retry; it never throws, never grants and never removes an invoice with a payment.
  const invoiceSweep = sweepPromoInvoices(db, railDepsFromEnv(), { limit: INVOICE_SWEEP_ROWS, budgetMs: INVOICE_SWEEP_BUDGET_MS })
  // And for the removal of an earlier card subscription that Asaas refused after the first payment
  // of a new one. Bounded the same way; it never throws, never grants, and stops retrying a
  // removal after a fixed number of failures.
  const cardRemovals = retryCardReplacements(db, railDepsFromEnv(), { limit: CARD_RETRY_ROWS, budgetMs: CARD_RETRY_BUDGET_MS })
  // And for the rails a paid plan replaces (the card subscription to pause, the Pix mandate to
  // cancel) when the provider refused after the grant. Bounded the same way; it never throws,
  // never grants, and stops retrying a step after a fixed number of failures.
  const railStops = retryRailReplacements(db, railDepsFromEnv(), { limit: RAIL_STOP_ROWS, budgetMs: RAIL_STOP_BUDGET_MS })
  // And for the cancel of a Pix Automático mandate that Woovi refused after the first payment of
  // the card subscription that took its place. Bounded the same way; it never throws, never
  // grants, closes the row of a mandate that already ended at Woovi and gives up like the others.
  const mandateCancels = retryMandateReplacements(db, railDepsFromEnv(), { limit: MANDATE_RETRY_ROWS, budgetMs: MANDATE_RETRY_BUDGET_MS })
  // And for the Stripe subscription of a member who subscribed to Patrono on a Brazilian rail,
  // when it could not be ended after that payment. Bounded the same way; it never throws and never grants.
  const stripeRails = retryStripeRails(db, railDepsFromEnv(), { limit: STRIPE_RAIL_ROWS, budgetMs: STRIPE_RAIL_BUDGET_MS })
  // And for the card trials (docs/member-trial.md). Bounded the same way; it never throws and never grants.
  const trialSweep = sweepTrialCheckouts(db, memberTrialDepsFromEnv(), { limit: TRIAL_SWEEP_ROWS, budgetMs: TRIAL_SWEEP_BUDGET_MS })
  // It never throws and changes nothing (`_shared/asaasWebhookQueue.ts`).
  const webhookQueue = checkAsaasWebhookQueue(railDepsFromEnv(), { budgetMs: WEBHOOK_QUEUE_BUDGET_MS })
  const { data, error: claimError } = await admin.rpc('claim_woovi_reconcile_targets', {
    p_limit: limit,
    p_lease_token: leaseToken,
    p_ttl_seconds: 120,
  })
  if (claimError) {
    console.error('[woovi-reconcile] claim failed', claimError.code ?? 'unknown')
    const [rail, invoices, cards, stops, mandates, trials] = await Promise.all([railSteps, invoiceSweep, cardRemovals, railStops, mandateCancels, trialSweep])
    return json({
      ok: false, error: 'woovi-reconcile-claim-failed', renewalGaps, railSteps: rail.outcomes.length, railStepsLeft: rail.left,
      promoInvoicesClosed: invoices.closed, promoInvoicesLeft: invoices.left,
      cardSubscriptionsRemoved: cards.removed, cardRemovalsLeft: cards.left,
      railsStopped: railsStopped(stops), railStopsLeft: stops.left,
      pixMandatesCanceled: mandates.removed, mandateCancelsLeft: mandates.left,
      stripeSubscriptionsEnded: (await stripeRails).ended, stripeRailsLeft: (await stripeRails).left,
      trialsStarted: trials.started, trialRemovals: trials.removed, trialSweepLeft: trials.left,
      asaasWebhookQueue: await webhookQueue,
    }, 500)
  }
  const targets = Array.isArray(data) ? data as Target[] : []
  const counts = { claimed: targets.length, paid: 0, pending: 0, terminal: 0, failed: 0, renewalGaps }

  const finish = async (
    target: Target,
    state: 'pending' | 'active' | 'complete' | 'canceled' | 'error',
    options: { providerId?: string; nextAt?: string; error?: string } = {},
  ) => {
    const { data: finished, error } = await admin.rpc('finish_woovi_reconcile_target', {
      p_correlation_id: target.correlation_id,
      p_lease_token: leaseToken,
      p_state: state,
      p_provider_id: options.providerId ?? null,
      p_next_reconcile_at: options.nextAt ?? null,
      p_error: options.error ?? null,
    })
    if (error || finished !== true) throw new Error('woovi-reconcile-finish-failed')
  }

  const run = async (target: Target) => {
    try {
      const plan = wooviPlan(target.plan)
      if (!plan) throw new Error('woovi-reconcile-plan-unknown')
      // A pro-rata upgrade is priced per account, so the stored attempt owns the expected amount.
      let expectedCents = Math.round(plan.amount * 100)
      if (isUpgradePlanKey(plan.key)) {
        const attempt = await findWooviCheckoutAttempt(db, target.correlation_id)
        const amount = Number(attempt?.amount)
        if (!Number.isFinite(amount) || amount <= 0) throw new Error('woovi-upgrade-amount-missing')
        expectedCents = Math.round(amount * 100)
      }
      if (!plan.recurring) {
        const payload = await wooviApiRequest(
          apiUrl,
          appId,
          `/api/v1/charge/${encodeURIComponent(target.provider_id ?? target.correlation_id)}`,
        )
        const charge = record(payload.charge)
        if (wooviText(charge.correlationID) !== target.correlation_id || charge.value !== expectedCents) {
          throw new Error('woovi-charge-query-mismatch')
        }
        const providerStatus = wooviText(charge.status)?.toUpperCase()
        if (providerStatus === 'COMPLETED') {
          const result = await processWooviPayment(db, { ...payload, event: 'OPENPIX:CHARGE_COMPLETED' }, { onPatronUpgrade: patronUpgradeHandler(db) })
          if (result.state === 'failed') throw new Error(result.reason)
          await finish(target, 'complete', { providerId: wooviText(charge.globalID) })
          counts.paid++
        } else if (['EXPIRED', 'CANCELED', 'CANCELLED', 'REFUNDED'].includes(providerStatus ?? '')) {
          await finish(target, 'canceled', { providerId: wooviText(charge.globalID) })
          counts.terminal++
        } else {
          await finish(target, 'pending', {
            providerId: wooviText(charge.globalID),
            nextAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          })
          counts.pending++
        }
        return
      }

      const subscriptionPayload = await wooviApiRequest(
        apiUrl,
        appId,
        `/api/v1/subscriptions/${encodeURIComponent(target.provider_id ?? target.correlation_id)}`,
      )
      const subscription = record(subscriptionPayload.subscription)
      const subscriptionId = wooviText(subscription.globalID)
      const providerStatus = wooviText(subscription.status)?.toUpperCase()
      if (!subscriptionId || wooviText(subscription.correlationID) !== target.correlation_id || subscription.value !== expectedCents) {
        throw new Error('woovi-subscription-query-mismatch')
      }
      const subscriptionTerminal = ['CANCELED', 'CANCELLED', 'REJECTED'].includes(providerStatus ?? '')
      if (subscriptionTerminal) {
        const { error } = await admin.rpc('mark_woovi_subscription_canceled', {
          p_user_id: target.user_id,
          p_subscription_id: subscriptionId,
        })
        if (error) throw new Error('woovi-cancel-state-failed')
        // Release the one-open-mandate guard as soon as remote cancellation is confirmed. The
        // target remains leased and is finished only after installments are checked, so a failed
        // list call still retries without blocking a replacement subscription.
        const { error: attemptError } = await admin.from('billing_attempts').update({
          status: 'canceled',
          provider_status: providerStatus,
          updated_at: new Date().toISOString(),
        }).eq('provider', 'woovi').eq('user_id', target.user_id)
          .eq('checkout_id', target.correlation_id).eq('status', 'started')
        if (attemptError) throw new Error('woovi-terminal-attempt-update-failed')
      }

      // A mandate that starts after the paid period and was approved in the bank has no payment
      // yet: the approval is recorded on the profile here too, in case its webhook was lost. The
      // write is idempotent and never puts back a mandate the account canceled.
      if (!subscriptionTerminal && wooviText(record(subscription.pixRecurring).status)?.toUpperCase() === 'APPROVED') {
        await bindDeferredWooviMandate(db, {
          attempt: await findWooviCheckoutAttempt(db, target.correlation_id),
          subscriptionId,
          customerId: wooviText(record(subscription.customer).globalID) ?? wooviText(record(subscription.customer).id),
          mandateStatus: 'APPROVED',
        })
      }

      const installmentsPayload = await wooviApiRequest(
        apiUrl,
        appId,
        `/api/v1/subscriptions/${encodeURIComponent(subscriptionId)}/installments`,
      )
      let foundPaid = false
      for (const installment of wooviInstallments(installmentsPayload)) {
        const installmentStatus = wooviText(installment.status)?.toUpperCase()
        const cobrStatus = wooviText(record(installment.cobr).status)?.toUpperCase()
        if (installmentStatus !== 'COMPLETED' && cobrStatus !== 'COMPLETED') continue
        const result = await processWooviPayment(db, {
          ...installment,
          event: 'PIX_AUTOMATIC_COBR_COMPLETED',
          correlationID: wooviText(installment.correlationID) ?? target.correlation_id,
          paymentSubscriptionGlobalID: wooviText(installment.paymentSubscriptionGlobalID) ?? subscriptionId,
        })
        if (result.state === 'failed') throw new Error(result.reason)
        foundPaid = true
      }
      const pageInfo = record(installmentsPayload.pageInfo)
      if (pageInfo.hasNextPage === true) throw new Error('woovi-installment-pagination-unsupported')
      const nextAt = new Date(Date.now() + 6 * 3600_000).toISOString()
      await finish(target, subscriptionTerminal ? 'canceled' : 'active', { providerId: subscriptionId, nextAt })
      if (subscriptionTerminal) counts.terminal++
      if (foundPaid) counts.paid++
      else if (!subscriptionTerminal) counts.pending++
    } catch (error) {
      const message = error instanceof WooviApiError ? error.diagnostic : error instanceof Error ? error.message : 'woovi-reconcile-failed'
      try {
        await finish(target, 'error', { error: message })
      } catch {
        console.error('[woovi-reconcile] failed to persist target failure')
      }
      console.warn('[woovi-reconcile] target failed', message)
      counts.failed++
    }
  }

  let cursor = 0
  const concurrency = Math.min(3, targets.length)
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < targets.length) {
      const target = targets[cursor++]
      await run(target)
    }
  }))
  const [rail, invoices, cards, stops, mandates, trials] = await Promise.all([railSteps, invoiceSweep, cardRemovals, railStops, mandateCancels, trialSweep])
  return json({
    ok: true, ...counts, railSteps: rail.outcomes.length, railStepsLeft: rail.left,
    promoInvoicesClosed: invoices.closed, promoInvoicesLeft: invoices.left,
    cardSubscriptionsRemoved: cards.removed, cardRemovalsLeft: cards.left,
    railsStopped: railsStopped(stops), railStopsLeft: stops.left,
    pixMandatesCanceled: mandates.removed, mandateCancelsLeft: mandates.left,
    stripeSubscriptionsEnded: (await stripeRails).ended, stripeRailsLeft: (await stripeRails).left,
    trialsStarted: trials.started, trialRemovals: trials.removed, trialSweepLeft: trials.left,
    asaasWebhookQueue: await webhookQueue,
  })
}))
