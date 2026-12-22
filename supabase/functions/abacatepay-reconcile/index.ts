// Reconcile a signed-in user's latest AbacatePay Checkout after returning from the hosted payment
// page. Webhook remains authoritative; this is just a backstop so paid users do not wait on redirect.
//
// Deploy: `supabase functions deploy abacatepay-reconcile`.
// Secrets needed: ABACATEPAY_API_KEY.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient, type BillingDbClient } from '../_shared/billing.ts'
import { abacatepayAttemptStatus } from '../_shared/billingAudit.ts'
import { brAccessPeriodMs, brVisiblePeriodMs } from '../_shared/brPlans.ts'
import { applyBillingEvent, recordBillingAttempt, resolveBillingPlan, type AttemptRow } from '../_shared/membership.ts'
import { withSentry } from '../_shared/sentry.ts'

const ABACATEPAY_KEY = Deno.env.get('ABACATEPAY_API_KEY')
const ABACATEPAY_API = 'https://api.abacatepay.com/v2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

type Row = Record<string, unknown>

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined
}

function record(v: unknown): Row {
  return v && typeof v === 'object' ? v as Row : {}
}

function amountFromCents(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v / 100 : undefined
}

function envelopeError(payload: Row): string {
  const err = payload.error
  if (typeof err === 'string' && err.trim()) return err
  const obj = record(err)
  return text(obj.message) ?? text(obj.code) ?? 'abacatepay-error'
}

async function abacateGet(path: string): Promise<{ data: Row; error?: string; status?: number }> {
  if (!ABACATEPAY_KEY) return { data: {}, error: 'abacatepay-not-configured', status: 500 }
  const res = await fetch(`${ABACATEPAY_API}${path}`, { headers: { Authorization: `Bearer ${ABACATEPAY_KEY}` } })
  const payload = record(await res.json().catch(() => ({})))
  if (!res.ok || payload.success === false) return { data: record(payload.data), error: envelopeError(payload), status: res.status }
  return { data: record(payload.data) }
}

async function checkoutIdsForUser(admin: BillingDbClient, userId: string): Promise<string[]> {
  const ids: string[] = []
  const seen = new Set<string>()
  const add = (v: unknown) => {
    const id = text(v)
    if (id && !seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }

  const { data: attempts, error: attemptError } = await admin.from('billing_attempts')
    .select('checkout_id')
    .eq('provider', 'abacatepay')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(10)
  if (attemptError && attemptError.code !== '42P01') throw new Error(attemptError.message)
  if (Array.isArray(attempts)) attempts.forEach((a) => add(a.checkout_id))

  const { data: profile, error: profileError } = await admin.from('profiles')
    .select('abacatepay_checkout_id')
    .eq('id', userId)
    .maybeSingle()
  if (profileError?.code === '42703') return ids
  if (profileError) throw new Error(profileError.message)
  add(profile?.abacatepay_checkout_id)
  return ids
}

Deno.serve(withSentry('abacatepay-reconcile', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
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
    const checkoutIds = await checkoutIdsForUser(db, user.id)
    if (!checkoutIds.length) return json({ paid: false, reason: 'no-checkout' })

    let latestStatus: string | null = null
    let providerLookupError: string | null = null
    for (const checkoutId of checkoutIds) {
      const result = await abacateGet(`/checkouts/get?id=${encodeURIComponent(checkoutId)}`)
      if (result.error) {
        providerLookupError = result.error
        console.warn('[abacatepay-reconcile] checkout lookup failed', checkoutId, result.status, result.error, JSON.stringify(result.data))
        continue
      }
      const checkout = result.data
      const status = text(checkout.status)
      latestStatus ??= status ?? null
      const plan = await resolveBillingPlan(db, 'abacatepay', {
        metadata: record(checkout.metadata),
        checkoutId,
        amount: amountFromCents(checkout.amount),
      })
      const audit = {
        attempt_key: `checkout:${checkoutId}`,
        user_id: user.id,
        email: user.email,
        checkout_id: checkoutId,
        customer_id: text(checkout.customerId),
        plan: plan.key,
        status: abacatepayAttemptStatus('RECONCILE', status),
        provider_status: status,
        amount: amountFromCents(checkout.amount),
        event_type: 'RECONCILE',
      } as AttemptRow
      if (status === 'PAID') {
        const paidAt = text(checkout.updatedAt) ? new Date(text(checkout.updatedAt)!).getTime() : Date.now()
        const renewsAt = new Date((Number.isFinite(paidAt) ? paidAt : Date.now()) + brVisiblePeriodMs(plan)).toISOString()
        await applyBillingEvent(db, {
          provider: 'abacatepay',
          grantKey: `checkout:${checkoutId}`,
          eventType: 'RECONCILE',
          userId: user.id,
          paid: true,
          plan: { accessMs: brAccessPeriodMs(plan), renewsAt },
          providerPatch: {
            abacatepay_checkout_id: checkoutId,
            abacatepay_customer_id: text(checkout.customerId),
            abacatepay_canceled: 'false',
          },
          audit,
          analytics: { occurredAt: text(checkout.updatedAt) },
          ga4: {
            userId: user.id,
            provider: 'abacatepay',
            method: plan.method,
            cycle: plan.cycle,
            value: amountFromCents(checkout.amount) ?? plan.amount,
            currency: 'BRL',
            transactionId: checkoutId,
          },
        })
        return json({ paid: true })
      }
      await recordBillingAttempt(db, 'abacatepay', audit)
    }
    return json({ paid: false, reason: providerLookupError ? 'provider-lookup-failed' : 'not-paid-yet', status: latestStatus, providerLookupError })
  } catch (e) {
    return json({ error: String(e) }, 400)
  }
}))
