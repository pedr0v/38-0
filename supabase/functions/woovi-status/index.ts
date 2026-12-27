import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { isUpgradePlanKey } from '../_shared/brPlans.ts'
import { wooviAttemptStatus } from '../_shared/billingAudit.ts'
import { closedPromoClaim } from '../_shared/promoCharges.ts'
import {
  bindDeferredWooviMandate,
  closeStaleWooviMandate,
  wooviApiBaseUrl,
  WooviApiError,
  wooviApiRequest,
  wooviAttemptId,
  wooviCorrelationId,
  wooviDeferredStartStale,
  wooviInstallmentPaid,
  wooviInstallments,
  wooviMandateClosed,
  wooviMandateEnded,
  wooviPlan,
  wooviRecurringStartOf,
  wooviText,
  type WooviRecord,
} from '../_shared/woovi.ts'
import { processWooviPayment } from '../_shared/wooviBilling.ts'
import { patronUpgradeHandler } from '../_shared/patronUpgrade.ts'
import { NOT_AN_ERROR } from '../_shared/errorLabel.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

function record(value: unknown): WooviRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as WooviRecord : {}
}

function publicStatus(providerStatus: string | undefined): 'pending' | 'expired' | 'canceled' | 'failed' {
  const status = providerStatus?.toUpperCase() ?? ''
  if (['CANCELLED', 'CANCELED'].includes(status)) return 'canceled'
  if (status === 'EXPIRED') return 'expired'
  if (['REJECTED', 'FAILED', 'ERROR'].includes(status)) return 'failed'
  return 'pending'
}

Deno.serve(withSentry('woovi-status', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405)
  let admin: SupabaseClient | undefined
  let attemptKey: string | undefined
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)
    const input = record(await req.json().catch(() => ({})))
    const attemptId = wooviAttemptId(input.attemptId)
    if (!attemptId) return json({ error: 'invalid-attempt' }, 400)

    admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    attemptKey = `attempt:${user.id}:${attemptId}`
    const { data: attempt, error: attemptError } = await admin.from('billing_attempts')
      .select('user_id,checkout_id,payment_id,subscription_id,customer_id,plan,provider_status,amount,status,error,context')
      .eq('provider', 'woovi')
      .eq('attempt_key', attemptKey)
      .eq('user_id', user.id)
      .maybeSingle()
    if (attemptError && attemptError.code !== 'PGRST116') return json({ error: 'woovi-attempt-read-failed' }, 500)
    if (!attempt) return json({ error: 'checkout-not-found' }, 404)

    const plan = wooviPlan(attempt.plan)
    const correlationID = wooviText(attempt.checkout_id)
    if (!plan || !correlationID || correlationID !== wooviCorrelationId(user.id, attemptId)) {
      return json({ error: 'invalid-checkout-state' }, 409)
    }
    // A pro-rata upgrade is priced per account, so the attempt holds the amount the server charged.
    const attemptAmount = Number(attempt.amount)
    const expectedCents = isUpgradePlanKey(plan.key) && Number.isFinite(attemptAmount) && attemptAmount > 0
      ? Math.round(attemptAmount * 100)
      : Math.round(plan.amount * 100)
    const appId = wooviText(Deno.env.get('WOOVI_APP_ID'))
    const apiUrl = wooviApiBaseUrl(Deno.env.get('WOOVI_API_URL'))
    if (!appId || !apiUrl) return json({ error: 'woovi-not-configured' }, 503)

    // A Black Friday claim another checkout of its offer closed (0178): the card checkout deleted
    // this QR at Woovi, or it expired before the next one opened. Woovi may no longer know a deleted
    // charge, so the claim says why and the tab stops showing a QR nobody can pay (QA, 11/11). A
    // payment Woovi still reports wins.
    const closed = closedPromoClaim(attempt.status, attempt.error)
    let providerStatus: string | undefined
    let paid = false
    // A PIX Automático that starts after the paid period ends its wait with the approval of the
    // mandate, not with a payment: `authorized`. Or it ran out of time before anyone approved it.
    const start = plan.recurring ? wooviRecurringStartOf(attempt.context) : null
    let authorized = false
    let staleClosed = false
    const mandateClosed = plan.recurring && wooviMandateClosed(attempt)
    if (!plan.recurring) {
      const payload = await wooviApiRequest(apiUrl, appId, `/api/v1/charge/${encodeURIComponent(correlationID)}`)
        .catch((error: unknown) => {
          if (!closed) throw error
          console.log('[woovi-status] closed promo claim, charge read failed',
            closed.reason ?? closed.status, error instanceof WooviApiError ? error.diagnostic : NOT_AN_ERROR)
          return null
        })
      if (payload) {
        const charge = record(payload.charge)
        providerStatus = wooviText(charge.status)
        if (wooviText(charge.correlationID) !== correlationID || charge.value !== expectedCents) {
          throw new Error('woovi-charge-query-mismatch')
        }
        const result = await processWooviPayment(asBillingDbClient(admin), {
          ...payload,
          event: providerStatus?.toUpperCase() === 'COMPLETED' ? 'OPENPIX:CHARGE_COMPLETED' : 'WOOVI:CHARGE_STATUS',
        }, { onPatronUpgrade: patronUpgradeHandler(asBillingDbClient(admin)) })
        if (result.state === 'failed') throw new Error(result.reason)
        paid = result.state === 'paid' || result.state === 'duplicate'
      }
    } else {
      const subscriptionId = wooviText(attempt.subscription_id)
      if (!subscriptionId) return json({ error: 'subscription-not-ready' }, 409)
      const subscriptionPayload = await wooviApiRequest(apiUrl, appId, `/api/v1/subscriptions/${encodeURIComponent(subscriptionId)}`)
      const subscription = record(subscriptionPayload.subscription)
      providerStatus = wooviText(subscription.status)
      if (wooviText(subscription.globalID) !== subscriptionId || wooviText(subscription.correlationID) !== correlationID || subscription.value !== expectedCents) {
        throw new Error('woovi-subscription-query-mismatch')
      }
      if (['CANCELED', 'CANCELLED'].includes(providerStatus?.toUpperCase() ?? '')) {
        const { error: canceledError } = await admin.rpc('mark_woovi_subscription_canceled', {
          p_user_id: user.id,
          p_subscription_id: subscriptionId,
        })
        if (canceledError) throw new Error(canceledError.message ?? canceledError.code ?? 'woovi-cancel-state-failed')
        await admin.from('woovi_reconcile_targets').update({
          state: 'active', next_reconcile_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }).eq('correlation_id', correlationID).eq('user_id', user.id)
      }
      const installmentsPayload = await wooviApiRequest(
        apiUrl,
        appId,
        `/api/v1/subscriptions/${encodeURIComponent(subscriptionId)}/installments`,
      )
      for (const installment of wooviInstallments(installmentsPayload)) {
        if (!wooviInstallmentPaid(installment)) continue
        const result = await processWooviPayment(asBillingDbClient(admin), {
          ...installment,
          event: 'PIX_AUTOMATIC_COBR_COMPLETED',
          correlationID: wooviText(installment.correlationID) ?? correlationID,
          paymentSubscriptionGlobalID: wooviText(installment.paymentSubscriptionGlobalID) ?? subscriptionId,
        }, { mandateEnded: wooviMandateEnded(subscription) })
        if (result.state === 'failed') throw new Error(result.reason)
        if (result.state === 'paid' || result.state === 'duplicate') paid = true
      }
      if (!paid && start?.mode === 'deferred') {
        const mandateStatus = wooviText(record(subscription.pixRecurring).status)?.toUpperCase()
        if (mandateStatus === 'APPROVED') {
          // No payment exists yet: the mandate is recorded on the profile, no clock moves.
          const bound = await bindDeferredWooviMandate(admin, {
            attempt, subscriptionId, mandateStatus,
            customerId: wooviText(record(subscription.customer).globalID) ?? wooviText(record(subscription.customer).id),
          })
          authorized = bound === 'bound'
        } else if (mandateStatus === 'CREATED' && attempt.status === 'started' && wooviDeferredStartStale(start)) {
          // Nobody approved it and its first charge is too close: the code ends here, and the page
          // offers a new one (which charges on approval and adds its month after the paid period).
          const closed = await closeStaleWooviMandate(admin, apiUrl, appId, {
            userId: user.id, attemptKey, correlationId: correlationID, reason: 'deferred-start-stale',
          })
          if (closed.outcome === 'approved') {
            authorized = await bindDeferredWooviMandate(admin, {
              attempt, subscriptionId, mandateStatus: 'APPROVED',
            }) === 'bound'
          }
          staleClosed = closed.outcome === 'closed'
        }
      }
      const terminal = ['CANCELED', 'CANCELLED'].includes(providerStatus?.toUpperCase() ?? '')
      const hasUnknownNextPage = record(installmentsPayload.pageInfo).hasNextPage === true
      if (terminal || hasUnknownNextPage) {
        await admin.from('woovi_reconcile_targets').update({
          state: hasUnknownNextPage ? 'error' : 'canceled',
          next_reconcile_at: hasUnknownNextPage ? new Date(Date.now() + 5 * 60_000).toISOString() : null,
          last_error: hasUnknownNextPage ? 'woovi-installment-pagination-unsupported' : null,
          updated_at: new Date().toISOString(),
        }).eq('correlation_id', correlationID).eq('user_id', user.id)
      }
      if (!paid && !staleClosed && !mandateClosed) {
        // Only over the status this poll read: a tab left open on the old code must not reopen an
        // attempt that a checkout of another plan closed while Woovi was answering.
        await admin.from('billing_attempts').update({
          status: wooviAttemptStatus('PIX_AUTOMATIC_STATUS', providerStatus),
          provider_status: providerStatus,
          updated_at: new Date().toISOString(),
        }).eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id).eq('status', attempt.status)
      }
    }

    // Both clocks come from the PAYER's profile. A gift leaves them untouched on purpose.
    let paidUntil: string | null = null
    let patronUntil: string | null = null
    if (paid) {
      const { data: profile } = await admin.from('profiles')
        .select('paid_until,patron_until').eq('id', user.id).maybeSingle()
      paidUntil = wooviText(profile?.paid_until) ?? null
      patronUntil = wooviText(profile?.patron_until) ?? null
    }
    return json({
      ok: true,
      provider: 'woovi',
      plan: plan.key,
      attemptId,
      status: paid ? 'paid'
        : authorized ? 'authorized'
          : staleClosed ? 'expired'
            : mandateClosed ? 'canceled'
              : closed?.status ?? publicStatus(providerStatus),
      ...(!paid && authorized && start?.mode === 'deferred' ? { firstChargeAt: start.firstChargeAt } : {}),
      // Why a closed Black Friday QR ended: `superseded`, the player chose the card for this offer.
      ...(!paid && closed?.reason ? { reason: closed.reason } : {}),
      paid,
      paidUntil,
      patronUntil,
      tier: plan.tier,
      gift: plan.gift,
      lifetime: plan.lifetime,
    })
  } catch (error) {
    const message = error instanceof WooviApiError ? error.message : error instanceof Error ? error.message : 'woovi-status-failed'
    if (admin && attemptKey) {
      // A failed poll marks an open attempt only. A closed or paid attempt keeps its state: for a
      // Black Friday claim, `error` would count a closed QR as the offer's open charge again (0178),
      // e.g. while the tab of a QR the card checkout deleted keeps polling it.
      await admin.from('billing_attempts').update({ status: 'error', error: message, updated_at: new Date().toISOString() })
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).in('status', ['started', 'error'])
    }
    console.error('[woovi-status] failed', message)
    return json({ error: message }, error instanceof WooviApiError && error.status < 500 ? 400 : 502)
  }
}))
