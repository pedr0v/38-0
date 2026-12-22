// Ends the renewal of the caller's Stripe subscription at the end of the period Stripe already
// charged (cancel_at_period_end). The store apps call it instead of opening the Stripe Customer
// Portal: the portal can offer a plan change, and its way back leads to the site's plans and
// checkout, a purchase outside the store (App Store 3.1.1, Google Play payments policy). The site
// still opens the portal (create-portal).
// Called by the client (src/billing.ts) with the user's JWT. The Stripe customer comes from the
// caller's own profile, never from the request, so this reaches exactly the subscriptions the portal
// shows that member. Nothing is revoked here: the access runs until the paid period ends, when
// customer.subscription.deleted (stripe-webhook) ends it. stripe_canceled (0186) tells Minha
// assinatura at once; stripe-webhook writes the same state when Stripe's event arrives.
// The answer matches woovi-cancel: { ok: true, canceled: true }.
// Deploy: `supabase functions deploy stripe-cancel` (JWT verified). Secrets needed: STRIPE_SECRET_KEY.
import Stripe from 'https://esm.sh/stripe@14.25.0?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { stripeRenewalCancelable } from '../_shared/stripeRenewal.ts'
import { NOT_AN_ERROR } from '../_shared/errorLabel.ts'
import { withSentry } from '../_shared/sentry.ts'

const stripeSecretKey = Deno.env.get('STRIPE_SECRET_KEY')
const stripe = stripeSecretKey ? new Stripe(stripeSecretKey, { apiVersion: '2024-06-20' }) : null

/** A customer with more subscriptions than this is not a member's: stop listing there. */
const MAX_PAGES = 10

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

/** Every subscription of the customer that can still charge again and is not set to end yet. */
async function subscriptionsToCancel(client: Stripe, customer: string): Promise<Stripe.Subscription[]> {
  const found: Stripe.Subscription[] = []
  let startingAfter: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const list = await client.subscriptions.list({
      customer,
      status: 'all',
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    })
    found.push(...list.data.filter(stripeRenewalCancelable))
    if (!list.has_more || !list.data.length) return found
    startingAfter = list.data[list.data.length - 1].id
  }
  console.warn('[stripe-cancel] subscription list cut at', MAX_PAGES * 100)
  return found
}

function failure(error: unknown): string {
  if (!(error instanceof Error)) return NOT_AN_ERROR
  const status = (error as { statusCode?: unknown }).statusCode
  return typeof status === 'number' ? `${status} ${error.message}` : error.message
}

Deno.serve(withSentry('stripe-cancel', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405)
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)
    if (!stripe) return json({ error: 'stripe-not-configured' }, 503)

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: profile, error: profileError } = await admin.from('profiles')
      .select('stripe_customer_id')
      .eq('id', user.id)
      .maybeSingle()
    if (profileError) {
      console.error('[stripe-cancel] profile read failed', profileError.code ?? 'unknown')
      return json({ error: 'stripe-profile-read-failed' }, 500)
    }
    const customer = typeof profile?.stripe_customer_id === 'string' ? profile.stripe_customer_id.trim() : ''
    if (!customer) return json({ error: 'no-subscription' }, 400)

    // Stripe's state decides, never the saved flag: a renewal resumed in the portal since then has to
    // be canceled again. A subscription already set to end needs no second call.
    for (const sub of await subscriptionsToCancel(stripe, customer)) {
      await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true })
    }

    // The page reads it right after this answer. Only while the profile still names this customer.
    const { error: saveError } = await admin.from('profiles')
      .update({ stripe_canceled: true })
      .eq('id', user.id)
      .eq('stripe_customer_id', customer)
    // The renewal is canceled at Stripe either way, and the webhook saves the same state next.
    if (saveError) console.error('[stripe-cancel] renewal state not saved', saveError.code ?? 'unknown')
    return json({ ok: true, canceled: true })
  } catch (error) {
    console.error('[stripe-cancel] failed', failure(error))
    return json({ error: 'stripe-cancel-failed' }, 502)
  }
}))
