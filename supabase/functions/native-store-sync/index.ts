// Registers the signed-in user's obfuscated native store account id and returns the current
// native-store entitlement after native-store-validate has processed a receipt. This function
// deliberately does not grant membership; it only prepares webhook attribution and reads state.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { nativeStoreAccountId } from '../_shared/nativeStoreAccount.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(withSentry('native-store-sync', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const supa = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
  )
  const { data: { user } } = await supa.auth.getUser()
  if (!user) return json({ error: 'unauthorized' }, 401)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const accountWrite = await admin.from('profiles').upsert({
    id: user.id,
    native_store_account_id: nativeStoreAccountId(user.id),
  }, { onConflict: 'id' })
  if (accountWrite.error) return json({ error: accountWrite.error.message }, 400)

  const { data, error } = await supa.from('profiles')
    .select('paid,paid_until,renews_at,native_store_platform,native_store_account_id,native_subscription_product_id,native_subscription_status,native_subscription_renews')
    .eq('id', user.id)
    .maybeSingle()
  if (error) return json({ error: error.message }, 400)
  return json({ profile: data })
}))
