// Opens the Stripe Customer Portal so a member can manage or cancel their subscription. Called by
// the client (src/billing.ts) with the user's JWT; looks up their stripe_customer_id and returns a
// portal session URL. Deploy: `supabase functions deploy create-portal`.
// Secrets needed: STRIPE_SECRET_KEY. Also activate the Customer Portal in the Stripe dashboard
// (Settings → Billing → Customer portal) and allow cancellation.
import Stripe from 'https://esm.sh/stripe@14.25.0?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { safeCheckoutOrigin } from '../_shared/billing.ts'
import { withSentry } from '../_shared/sentry.ts'

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-06-20' })

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(withSentry('create-portal', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    // Anon client scoped to the caller's JWT — RLS lets them read their own profile row.
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)

    const { data: profile } = await supa.from('profiles').select('stripe_customer_id').eq('id', user.id).maybeSingle()
    const customer = profile?.stripe_customer_id as string | undefined
    if (!customer) return json({ error: 'no-subscription' }, 400)

    const { origin } = await req.json()
    const safeOrigin = safeCheckoutOrigin(origin)
    if (!safeOrigin) return json({ error: 'invalid-origin' }, 400)
    const session = await stripe.billingPortal.sessions.create({
      customer,
      return_url: `${safeOrigin}/?account=1`,
    })
    return json({ url: session.url })
  } catch (e) {
    return json({ error: String(e) }, 400)
  }
}))
