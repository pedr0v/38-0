// Provider webhook: delivered, bounced, marked as spam and suppressed emails (Resend, via Svix).
// The request is authenticated by the Svix signature of the body, never by a JWT.
//
// Deploy: `supabase functions deploy resend-webhook --no-verify-jwt`.
// Secrets needed: RESEND_WEBHOOK_SECRET (the signing secret of the webhook, `whsec_...`).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  emailProviderEventResult,
  emailProviderEventRpcArgs,
  handleResendWebhook,
} from '../_shared/resendWebhook.ts'
import { withSentry } from '../_shared/sentry.ts'

function requiredEnv(name: string): string {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`missing-${name.toLowerCase().replaceAll('_', '-')}`)
  return value
}

Deno.serve(withSentry('resend-webhook', (req) =>
  handleResendWebhook(req, {
    secret: () => Deno.env.get('RESEND_WEBHOOK_SECRET'),
    record: async (event) => {
      const admin = createClient(
        requiredEnv('SUPABASE_URL'),
        requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
        { auth: { persistSession: false } },
      )
      const { data, error } = await admin.rpc('record_email_provider_event', emailProviderEventRpcArgs(event))
      if (error) throw new Error(error.message ?? error.code ?? 'record-email-provider-event-failed')
      return emailProviderEventResult(data)
    },
  }))
)
