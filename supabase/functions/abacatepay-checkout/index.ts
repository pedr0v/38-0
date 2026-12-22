// AbacatePay hosted Checkout creator (BR billing experiment). Called by the client (src/billing.ts)
// with the user's JWT. Returns the hosted checkout URL; membership is granted only by the webhook or
// trusted reconcile after AbacatePay confirms payment.
//
// Deploy: `supabase functions deploy abacatepay-checkout`.
// Secrets needed: ABACATEPAY_API_KEY, ABACATEPAY_SUBSCRIPTION_PRODUCT_ID, and
// ABACATEPAY_PIX_PRODUCT_ID or ABACATEPAY_PRODUCT_ID. Annual plans use optional
// ABACATEPAY_SUBSCRIPTION_ANNUAL_PRODUCT_ID and ABACATEPAY_PIX_ANNUAL_PRODUCT_ID.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient, safeCheckoutOrigin, brazilCheckoutMarket } from '../_shared/billing.ts'
import { brPlanFromRequest, type BrCheckoutPlan } from '../_shared/brPlans.ts'
import { recordBillingAttempt } from '../_shared/membership.ts'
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

function productIdForPlan(plan: BrCheckoutPlan): string | undefined {
  if (plan.method === 'pix' && plan.cycle === 'annual') {
    return text(Deno.env.get('ABACATEPAY_PIX_ANNUAL_PRODUCT_ID'))
      ?? text(Deno.env.get('ABACATEPAY_ANNUAL_PRODUCT_ID'))
  }
  if (plan.method === 'card' && plan.cycle === 'annual') {
    return text(Deno.env.get('ABACATEPAY_SUBSCRIPTION_ANNUAL_PRODUCT_ID'))
      ?? text(Deno.env.get('ABACATEPAY_ANNUAL_SUBSCRIPTION_PRODUCT_ID'))
      ?? text(Deno.env.get('ABACATEPAY_ANNUAL_PRODUCT_ID'))
  }
  return plan.method === 'pix'
    ? text(Deno.env.get('ABACATEPAY_PIX_PRODUCT_ID')) ?? text(Deno.env.get('ABACATEPAY_PRODUCT_ID'))
    : text(Deno.env.get('ABACATEPAY_SUBSCRIPTION_PRODUCT_ID')) ?? text(Deno.env.get('ABACATEPAY_PRODUCT_ID'))
}

function envelopeError(payload: Row): string {
  const err = payload.error
  if (typeof err === 'string' && err.trim()) return err
  const obj = record(err)
  return text(obj.message) ?? text(obj.code) ?? 'abacatepay-error'
}

async function abacatePost(path: string, body: Row): Promise<{ data: Row; error?: string; status?: number }> {
  if (!ABACATEPAY_KEY) return { data: {}, error: 'abacatepay-not-configured', status: 500 }
  const res = await fetch(`${ABACATEPAY_API}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ABACATEPAY_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = record(await res.json().catch(() => ({})))
  if (!res.ok || payload.success === false) return { data: record(payload.data), error: envelopeError(payload), status: res.status }
  return { data: record(payload.data) }
}

Deno.serve(withSentry('abacatepay-checkout', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user?.email) return json({ error: 'unauthorized' }, 401)

    const { plan: rawPlan, origin, billingCountry } = await req.json()
    const safeOrigin = safeCheckoutOrigin(origin)
    if (!safeOrigin) return json({ error: 'invalid-origin' }, 400)
    if (billingCountry !== undefined && !brazilCheckoutMarket(safeOrigin, billingCountry)) {
      console.warn('[abacatepay-checkout] non-Brazil market')
      return json({ error: 'billing-country-changed' }, 409)
    }
    const plan = brPlanFromRequest(rawPlan)
    if (!plan) return json({ error: 'invalid-plan' }, 400)
    const isPix = plan.method === 'pix'
    const productId = productIdForPlan(plan)
    if (!productId) {
      const missing = plan.cycle === 'annual'
        ? (isPix ? 'abacatepay-pix-annual-product-missing' : 'abacatepay-subscription-annual-product-missing')
        : (isPix ? 'abacatepay-pix-product-missing' : 'abacatepay-subscription-product-missing')
      return json({ error: missing }, 500)
    }

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: profile, error: profileReadError } = await admin.from('profiles')
      .select('abacatepay_customer_id')
      .eq('id', user.id)
      .maybeSingle()
    if (profileReadError?.code === '42703') return json({ error: 'abacatepay-migration-missing' }, 500)
    if (profileReadError) return json({ error: profileReadError.message }, 500)

    let customerId = text(profile?.abacatepay_customer_id)
    if (!customerId) {
      const customer = await abacatePost('/customers/create', { email: user.email })
      if (customer.error) {
        console.error('[abacatepay-checkout] customer error', customer.status, customer.error, JSON.stringify(customer.data))
        return json({ error: customer.error }, 400)
      }
      customerId = text(customer.data.id)
      if (!customerId) return json({ error: 'no-customer-id' }, 400)
    }

    const externalId = `${user.id}:${Date.now()}`
    const checkoutBody: Row = {
      items: [{ id: productId, quantity: 1 }],
      customerId,
      externalId,
      returnUrl: `${safeOrigin}/?paid=0`,
      completionUrl: `${safeOrigin}/?paid=1`,
      metadata: { userId: user.id, email: user.email, plan: plan.key, cycle: plan.cycle },
      methods: isPix ? ['PIX'] : ['CARD'],
    }

    const created = await abacatePost(isPix ? '/checkouts/create' : '/subscriptions/create', checkoutBody)
    if (created.error) {
      console.error('[abacatepay-checkout] checkout error', created.status, created.error, JSON.stringify(created.data))
      return json({ error: created.error }, 400)
    }
    const checkoutId = text(created.data.id)
    const url = text(created.data.url)
    if (!checkoutId) return json({ error: 'no-checkout-id' }, 400)
    if (!url) return json({ error: 'no-checkout-url' }, 400)

    const profileWrite = await admin.from('profiles').upsert({
      id: user.id,
      abacatepay_customer_id: customerId,
      abacatepay_checkout_id: checkoutId,
      abacatepay_canceled: false,
    }, { onConflict: 'id' })
    if (profileWrite.error) {
      console.error('[abacatepay-checkout] profile write failed', JSON.stringify(profileWrite.error))
      return json({ error: profileWrite.error.code === '42703' ? 'abacatepay-migration-missing' : 'checkout-link-not-saved' }, 500)
    }

    await recordBillingAttempt(asBillingDbClient(admin), 'abacatepay', {
      attempt_key: `checkout:${checkoutId}`,
      status: 'started',
      user_id: user.id,
      email: user.email,
      checkout_id: checkoutId,
      customer_id: customerId,
      plan: plan.key,
      provider_status: text(created.data.status) ?? 'PENDING',
      amount: amountFromCents(created.data.amount) ?? plan.amount,
    })

    return json({ url })
  } catch (e) {
    return json({ error: String(e) }, 400)
  }
}))
