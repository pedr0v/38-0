// Cancel a member's AbacatePay subscription in place. We do not revoke local membership immediately:
// access keeps following paid_until and future renewals stop at the provider.
//
// Deploy: `supabase functions deploy abacatepay-cancel`.
// Secrets needed: ABACATEPAY_API_KEY.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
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

function envelopeError(payload: Row): string {
  const err = payload.error
  if (typeof err === 'string' && err.trim()) return err
  const obj = record(err)
  return text(obj.message) ?? text(obj.code) ?? 'abacatepay-error'
}

Deno.serve(withSentry('abacatepay-cancel', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    if (!ABACATEPAY_KEY) return json({ error: 'abacatepay-not-configured' }, 500)
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)

    const { data: profile, error: profileError } = await supa.from('profiles')
      .select('abacatepay_subscription_id')
      .eq('id', user.id)
      .maybeSingle()
    if (profileError?.code === '42703') return json({ error: 'abacatepay-migration-missing' }, 500)
    if (profileError) return json({ error: profileError.message }, 500)
    const subId = text(profile?.abacatepay_subscription_id)
    if (!subId) return json({ error: 'no-subscription' }, 400)

    const res = await fetch(`${ABACATEPAY_API}/subscriptions/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ABACATEPAY_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: subId }),
    })
    const data = record(await res.json().catch(() => ({})))
    if (!res.ok || data.success === false) {
      console.error('[abacatepay-cancel] error', res.status, JSON.stringify(data))
      return json({ error: envelopeError(data) }, 400)
    }

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    await admin.from('profiles').update({ abacatepay_canceled: true }).eq('id', user.id)
    await admin.from('billing_attempts').upsert({
      provider: 'abacatepay',
      attempt_key: `subscription:${subId}:cancel`,
      user_id: user.id,
      email: user.email,
      subscription_id: subId,
      status: 'canceled',
      provider_status: text(record(data.data).status) ?? 'CANCELLED',
      event_type: 'CANCEL',
      currency: 'BRL',
      updated_at: new Date().toISOString(),
    }, { onConflict: 'provider,attempt_key' })

    return json({ ok: true })
  } catch (e) {
    return json({ error: String(e) }, 400)
  }
}))
