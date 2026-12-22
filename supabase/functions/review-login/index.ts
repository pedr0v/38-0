// Exchanges the fixed App Store / Play review credential for a short-lived Supabase email token.
// The credential is stored only in Edge Function secrets and store reviewer notes; it is never
// compiled into the native bundle. Keep JWT verification enabled when deploying this function.
//
// Deploy only after review:
//   supabase functions deploy review-login
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { reviewCredentialMatches } from '../_shared/reviewLogin.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(withSentry('review-login', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') {
    console.warn('[review-login] rejected unsupported method')
    return json({ error: 'method-not-allowed' }, 405)
  }

  try {
    const expectedEmail = Deno.env.get('APP_REVIEW_LOGIN_EMAIL')?.trim() ?? ''
    const expectedCode = Deno.env.get('APP_REVIEW_LOGIN_CODE')?.trim() ?? ''
    if (!expectedEmail || !expectedCode) {
      console.error('[review-login] missing review credential configuration')
      return json({ error: 'review-login-unavailable' }, 503)
    }

    const body = await req.json().catch(() => null) as { email?: unknown; code?: unknown } | null
    const email = typeof body?.email === 'string' ? body.email : ''
    const code = typeof body?.code === 'string' ? body.code.trim() : ''
    if (!await reviewCredentialMatches(email, code, expectedEmail, expectedCode)) {
      // Do not log the submitted email or code. The rejection still leaves production evidence.
      console.warn('[review-login] rejected invalid credential')
      return json({ error: 'invalid-review-credential' }, 401)
    }

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    )
    const { data, error } = await admin.auth.admin.generateLink({
      type: 'magiclink',
      email: expectedEmail,
    })
    const tokenHash = data?.properties?.hashed_token
    if (error || !tokenHash) {
      console.error('[review-login] failed to generate review session token', error?.message ?? 'missing-token')
      return json({ error: 'review-login-unavailable' }, 503)
    }

    return json({ token_hash: tokenHash })
  } catch (error) {
    console.error('[review-login] unexpected failure', error instanceof Error ? error.message : String(error))
    return json({ error: 'review-login-unavailable' }, 503)
  }
}))
