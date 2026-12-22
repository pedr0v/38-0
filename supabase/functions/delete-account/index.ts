// Deletes the signed-in user's account and associated app data. This is required for app-store
// compliance because the app supports account creation. Provider-side billing records remain with
// Apple/Google/Stripe/Asaas/AbacatePay, but app-local identifiers are removed before deleting auth.
//
// Deploy:
//   supabase functions deploy delete-account
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(withSentry('delete-account', async (req) => {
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
    // The auth.users BEFORE DELETE trigger atomically scrubs billing/multiplayer data and queues the
    // Discord removal. If GoTrue cannot delete the account, the entire database transaction rolls
    // back instead of leaving a live account with its profile or entitlement already removed.
    const { error } = await admin.auth.admin.deleteUser(user.id)
    if (error) return json({ error: error.message }, 400)
    return json({ ok: true })
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 400)
  }
}))
