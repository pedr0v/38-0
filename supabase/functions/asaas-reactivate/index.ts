// Reactivate a PAUSED Asaas subscription in one click — no re-checkout, no new payment. Called by the
// client (src/billing.ts) with the user's JWT; sets the subscription status back to ACTIVE. We do not
// send nextDueDate here: Asaas rejects due-date changes for credit-card subscriptions that already have
// paid invoices, and reactivation should only resume the existing subscription schedule.
// Deploy: `supabase functions deploy asaas-reactivate`.
// Secrets needed: ASAAS_API_KEY.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { reopenRenewalPriceStep } from '../_shared/membershipRails.ts'
import { withSentry } from '../_shared/sentry.ts'

const ASAAS_KEY = Deno.env.get('ASAAS_API_KEY')!
const ASAAS_API = 'https://api.asaas.com/v3'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(withSentry('asaas-reactivate', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)

    const { data: profile } = await supa.from('profiles')
      .select('asaas_subscription_id,woovi_subscription_id,woovi_canceled,abacatepay_subscription_id,abacatepay_canceled')
      .eq('id', user.id)
      .maybeSingle()
    const subId = profile?.asaas_subscription_id as string | undefined
    if (!subId) return json({ error: 'no-subscription' }, 400)
    // No card subscription resumes next to another recurring rail that still charges the account: a live
    // PIX Automático authorization (the card -> PIX switch, #140) or an AbacatePay subscription. Same
    // rule as the account drawer (`liveRecurringRail`, src/profileBilling.ts) and as SQL
    // `membership_subscription_rail` (0118), held here for a direct call or a page from before it.
    const otherRail = profile?.woovi_subscription_id && profile.woovi_canceled !== true ? 'woovi'
      : profile?.abacatepay_subscription_id && profile.abacatepay_canceled !== true ? 'abacatepay'
        : null
    if (otherRail) return json({ error: 'other-rail-active', rail: otherRail }, 409)

    const res = await fetch(`${ASAAS_API}/subscriptions/${subId}`, {
      method: 'PUT',
      headers: { access_token: ASAAS_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'ACTIVE' }),
    })
    const data = await res.json()
    if (!res.ok) {
      console.error('[asaas-reactivate] error', res.status, JSON.stringify(data))
      return json({ error: data?.errors?.[0]?.description || 'asaas-error' }, 400)
    }
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    await admin.from('profiles').update({ asaas_canceled: false }).eq('id', user.id)
    // A promo subscription paused before its move to the renewal price held has that step closed.
    // It charges again from here, so the step goes back to the scheduled retry (it never throws).
    await reopenRenewalPriceStep(asBillingDbClient(admin), { userId: user.id, subscriptionId: subId })

    return json({ ok: true })
  } catch (e) {
    return json({ error: String(e) }, 400)
  }
}))
