import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { wooviApiBaseUrl, WooviApiError, wooviApiRequest, wooviText } from '../_shared/woovi.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(withSentry('woovi-cancel', async (req) => {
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

    const appId = wooviText(Deno.env.get('WOOVI_APP_ID'))
    const apiUrl = wooviApiBaseUrl(Deno.env.get('WOOVI_API_URL'))
    if (!appId || !apiUrl) return json({ error: 'woovi-not-configured' }, 503)
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: profile, error: profileError } = await admin.from('profiles')
      .select('woovi_subscription_id,woovi_canceled')
      .eq('id', user.id)
      .maybeSingle()
    if (profileError?.code === '42703') return json({ error: 'woovi-migration-missing' }, 500)
    if (profileError) return json({ error: 'woovi-profile-read-failed' }, 500)
    const subscriptionId = wooviText(profile?.woovi_subscription_id)
    if (!subscriptionId) return json({ error: 'no-subscription' }, 400)
    if (profile?.woovi_canceled === true) return json({ ok: true, canceled: true })

    await wooviApiRequest(apiUrl, appId, `/api/v1/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, { method: 'PUT' })
    const { data: marked, error: markError } = await admin.rpc('mark_woovi_subscription_canceled', {
      p_user_id: user.id,
      p_subscription_id: subscriptionId,
    })
    if (markError) throw new Error(markError.message ?? markError.code ?? 'woovi-cancel-not-saved')

    const attemptUpdate = await admin.from('billing_attempts').update({
      status: 'canceled', provider_status: 'CANCELED', updated_at: new Date().toISOString(),
    }).eq('provider', 'woovi').eq('user_id', user.id).eq('subscription_id', subscriptionId).eq('status', 'started')
    if (attemptUpdate.error) throw new Error('woovi-cancel-attempt-update-failed')
    const targetUpdate = await admin.from('woovi_reconcile_targets').update({
      // Keep one final provider read queued: cancellation stops future debits but a just-paid
      // installment still has to become access when its webhook was lost.
      state: 'active', next_reconcile_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString(),
    }).eq('user_id', user.id).eq('provider_id', subscriptionId)
    if (targetUpdate.error) throw new Error('woovi-cancel-target-update-failed')

    const audit = await admin.from('billing_attempts').upsert({
      provider: 'woovi',
      attempt_key: `subscription:${subscriptionId}:cancel`,
      user_id: user.id,
      email: user.email,
      subscription_id: subscriptionId,
      plan: 'pix-recurring',
      status: 'canceled',
      provider_status: 'CANCELED',
      event_type: 'CANCEL',
      currency: 'BRL',
      updated_at: new Date().toISOString(),
    }, { onConflict: 'provider,attempt_key' })
    if (audit.error) throw new Error('woovi-cancel-audit-failed')
    return json({ ok: true, canceled: marked === true })
  } catch (error) {
    const message = error instanceof WooviApiError ? error.message : error instanceof Error ? error.message : 'woovi-cancel-failed'
    console.error('[woovi-cancel] failed', message)
    return json({ error: message }, error instanceof WooviApiError && error.status < 500 ? 400 : 502)
  }
}))
