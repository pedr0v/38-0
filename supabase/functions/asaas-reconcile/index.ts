// Reconcile a signed-in user's latest Asaas Checkout after returning from the hosted payment page.
// This is a webhook backstop: if Asaas redirects the browser before our webhook grant arrives, or if
// the checkout webhook queue is delayed/interrupted, the client can ask this trusted function to query
// Asaas and grant membership only when the stored checkout has a confirmed/received payment.
//
// Deploy: `supabase functions deploy asaas-reconcile`.
// Secrets needed: ASAAS_API_KEY. (SUPABASE_URL + keys are auto-injected.)
import { applyAsaasPayment, asaasPaid, firstAsaasPayment, listAsaasPayments } from '../_shared/asaasPayments.ts'
import { isPromoInvoiceId } from '../_shared/asaasPromoInvoice.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient, type BillingDbClient } from '../_shared/billing.ts'
import { asaasAttemptStatus, asaasPaymentStatus } from '../_shared/billingAudit.ts'
import { recordBillingAttempt, resolveBillingPlan, type AttemptRow } from '../_shared/membership.ts'
import { memberTrialDepsFromEnv, refusedTrialOfCheckout, startCardTrial, trialCheckoutLookup, trialOf } from '../_shared/memberTrial.ts'
import { railDepsFromEnv } from '../_shared/membershipRails.ts'
import { retryRailReplacementsInBackground } from '../_shared/railReplacementRetry.ts'
import { errorMessage } from '../_shared/errorLabel.ts'
import { withSentry } from '../_shared/sentry.ts'

const ASAAS_KEY = Deno.env.get('ASAAS_API_KEY')!
// The rails a plan this account paid for was to stop (its card subscription, its Pix mandate) and
// the provider refused: the ones due run again here, for this account only, once its checkouts
// were looked at. The answer to the browser does not wait for them: they run in the background.
// Two at most, and no step starts and no call to Asaas or to Woovi waits past 10 s.
const RAIL_STOP_ROWS = 2
const RAIL_STOP_BUDGET_MS = 10_000

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined
}

function amount(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

async function checkoutSessionsForUser(admin: BillingDbClient, userId: string): Promise<string[]> {
  const ids: string[] = []
  const seen = new Set<string>()
  const add = (id: unknown) => {
    const checkoutId = text(id)
    if (checkoutId && !seen.has(checkoutId)) {
      seen.add(checkoutId)
      ids.push(checkoutId)
    }
  }

  const { data: sessions, error } = await admin.from('asaas_checkout_sessions')
    .select('checkout_id')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(10)
  if (error && error.code !== '42P01') throw new Error(error.message)
  if (error?.code === '42P01') {
    console.warn('[asaas-reconcile] asaas_checkout_sessions missing; falling back to profiles.asaas_checkout_id only')
  }
  if (Array.isArray(sessions)) sessions.forEach((s) => add(s.checkout_id))

  const { data: profile } = await admin.from('profiles').select('asaas_checkout_id').eq('id', userId).maybeSingle()
  add(profile?.asaas_checkout_id)
  return ids
}

Deno.serve(withSentry('asaas-reconcile', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  let railStops: (() => void) | undefined
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const db = asBillingDbClient(admin)
    // The account comes from the session and the rails from the rows the server wrote, never from
    // the request. The retry keeps each step's wait and its limit of tries, grants nothing and never throws.
    railStops = () => {
      void retryRailReplacementsInBackground(db, railDepsFromEnv(), { userId: user.id, limit: RAIL_STOP_ROWS, budgetMs: RAIL_STOP_BUDGET_MS })
    }
    const checkoutSessions = await checkoutSessionsForUser(db, user.id)
    if (!checkoutSessions.length) return json({ paid: false, reason: 'no-checkout' })

    // Each direct read of a checkout's payments keeps its own provider timeout. Only the subscription
    // list, which a miss reads to the end, shares one 15 s budget across the checkouts.
    const trialDeps = memberTrialDepsFromEnv()
    const lookup = trialCheckoutLookup(trialDeps, { ...trialDeps, deadline: Date.now() + 15_000 })
    let latestStatus: string | null = null
    // A trial checkout whose lookup failed: the answer cannot say that nothing was paid.
    let unread = false
    for (const checkoutSession of checkoutSessions) {
      // A promo card plan opens an invoice instead of a hosted checkout (asaas-checkout): it is on
      // record under its subscription, whose payments carry no checkout.
      const invoice = isPromoInvoiceId(checkoutSession)
      let trialContext = null
      if (!invoice) {
        const { data: attempt, error } = await db.from('billing_attempts').select('user_id,context')
          .eq('provider', 'asaas').eq('attempt_key', `checkout:${checkoutSession}`).maybeSingle()
        if (error) console.warn('[asaas-reconcile] trial checkout read failed')
        if (attempt?.user_id === user.id) trialContext = trialOf(attempt.context)
      }
      let payments
      if (trialContext) {
        try {
          payments = (await lookup(checkoutSession, user.id, trialContext)).payments
        } catch (error) {
          // A failed or slow lookup must not stop the read of an older checkout that is paid. The
          // checkout gets no NO_PAYMENT row: nobody knows yet whether it was paid.
          console.warn('[asaas-reconcile] trial checkout not read', errorMessage(error))
          unread = true
          if (checkoutSession !== checkoutSessions[0]) continue
          // Only a refusal whose subscription Asaas removed is final. Asaas can still charge one it
          // did not remove, so the older checkouts are read and a paid one gets its access.
          const refused = await refusedTrialOfCheckout(db, checkoutSession, { removedOnly: true })
          if (refused) return json({ paid: false, trial: refused })
          continue
        }
      } else {
        payments = await listAsaasPayments(ASAAS_KEY, invoice ? { subscription: checkoutSession } : { checkoutSession })
      }
      latestStatus ??= text(payments[0]?.status) ?? null
      const latest = payments[0]
      const latestPlan = await resolveBillingPlan(db, 'asaas', {
        checkoutId: checkoutSession,
        paymentId: text(latest?.id),
        subscriptionId: text(latest?.subscription),
        amount: amount(latest?.value),
      })
      const audit = latest ? {
          attempt_key: `checkout:${checkoutSession}`,
          user_id: user.id,
          email: user.email,
          checkout_id: checkoutSession,
          payment_id: text(latest.id),
          customer_id: text(latest.customer),
          subscription_id: text(latest.subscription),
          plan: latestPlan.key,
          status: asaasAttemptStatus('RECONCILE', asaasPaymentStatus(latest)),
          provider_status: asaasPaymentStatus(latest),
          amount: amount(latest.value),
          event_type: 'RECONCILE',
        } as AttemptRow : {
          attempt_key: `checkout:${checkoutSession}`,
          user_id: user.id,
          email: user.email,
          checkout_id: checkoutSession,
          plan: latestPlan.key,
          status: 'started',
          provider_status: 'NO_PAYMENT',
          event_type: 'RECONCILE',
        } as AttemptRow
      const payment = payments.find(asaasPaid)
      if (payment) {
        const initialPaymentId = text(firstAsaasPayment(payments)?.id)
        for (const confirmed of payments.filter(asaasPaid)) {
          await applyAsaasPayment(db, confirmed, {
            userId: user.id, checkoutId: invoice ? undefined : checkoutSession, initialPaymentId,
            eventType: 'RECONCILE',
          })
        }
        return json({ paid: true })
      }
      // The attempt of an unpaid invoice is complete as asaas-checkout recorded it, and the sweep
      // that removes abandoned invoices finds it by what is written there. The audit leaves out
      // `context`, so the upsert keeps what the checkout wrote there (`replaces`, `trial`).
      if (invoice) continue
      await recordBillingAttempt(db, 'asaas', audit)
      // A trial checkout whose card Asaas accepted: its subscription's first charge is pending,
      // due on day 7, and the browser came back before the webhook (or the webhook was lost).
      // Nothing happens for a checkout without a trial.
      const trialCharge = firstAsaasPayment(payments.filter((charge) =>
        !charge.deleted && charge.billingType === 'CREDIT_CARD' && !!text(charge.subscription)))
      if (trialCharge) {
        const trial = await startCardTrial(db, { payment: trialCharge, checkoutId: checkoutSession }, memberTrialDepsFromEnv())
        // Retry cleanup even for older trials, but only the current checkout can end polling with a refusal.
        if (trial?.state === 'refused' && checkoutSession !== checkoutSessions[0]) continue
        if (trial) return json({ paid: false, trial })
      }
      // The webhook refused the trial first and removed the subscription with its charge: the
      // refusal it recorded is still the browser's answer, so the player reads why. Only for the
      // newest checkout: the browser came back from that one, and an older refusal must not answer
      // for a newer checkout Asaas has not shown as paid yet.
      if (checkoutSession !== checkoutSessions[0]) continue
      const refused = await refusedTrialOfCheckout(db, checkoutSession)
      if (refused) return json({ paid: false, trial: refused })
    }
    // Nothing paid, but a trial checkout was not read: not a complete answer, so the browser asks again.
    if (unread) return json({ paid: false, error: 'trial-checkout-unread' }, 503)
    return json({ paid: false, reason: 'not-paid-yet', status: latestStatus })
  } catch (e) {
    console.error('[asaas-reconcile] reconciliation failed', String(e))
    return json({ error: String(e) }, 400)
  } finally {
    // Whatever the answer about the checkout is, and after it was worked out. Started, not waited
    // for: the player's answer leaves now.
    railStops?.()
  }
}))
