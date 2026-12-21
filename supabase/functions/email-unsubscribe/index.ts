// Public email unsubscribe endpoint. The request is authenticated by the HMAC token in the URL.
// POST unsubscribes (the one-click POST of a mailbox provider, and the confirm button of
// 38zero.com.br/descadastro). GET redirects to that page and writes nothing.
//
// Deploy: `supabase functions deploy email-unsubscribe --no-verify-jwt`.
// Secrets needed: EMAIL_UNSUB_SECRET.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { handleEmailUnsubscribe } from '../_shared/emailUnsubscribe.ts'
import { withSentry } from '../_shared/sentry.ts'

function requiredEnv(name: string): string {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`missing-${name.toLowerCase().replaceAll('_', '-')}`)
  return value
}

Deno.serve(withSentry('email-unsubscribe', (req) =>
  handleEmailUnsubscribe(req, {
    secret: () => requiredEnv('EMAIL_UNSUB_SECRET'),
    suppress: async (userId, reason) => {
      const admin = createClient(
        requiredEnv('SUPABASE_URL'),
        requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
        { auth: { persistSession: false } },
      )
      const { error } = await admin.from('email_suppressions').upsert(
        { user_id: userId, reason },
        { onConflict: 'user_id' },
      )
      if (error) throw new Error(error.message ?? error.code ?? 'suppressions-write-failed')
    },
  }))
)
