import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  createEmailBroadcastStore,
  EmailBroadcastValidationError,
  executeEmailBroadcast,
  FULL_BASE_BROADCAST_FLAG,
  isFullBaseBroadcastAllowed,
  parseEmailBroadcastPayload,
  type EmailBroadcastAdminClient,
} from '../_shared/emailBroadcast.ts'
import { addEmailRefToBroadcastPayload, addUtmToBroadcastPayload } from '../_shared/emailLinks.ts'
import { EMAIL_MARKETING_DOMAIN_ENV, emailMarketingDomain } from '../_shared/emailSender.ts'
import {
  isCronAuthorizedRequest,
  requiredEnv,
  timingSafeEqual,
} from '../_shared/discord.ts'
import { withSentry } from '../_shared/sentry.ts'

const DRY_RUN_SAMPLE_LINK_COUNT = 3
// A placeholder with the shape of a token, only to count the links a real one would reach.
const DRY_RUN_EMAIL_REF = '00000000-0000-4000-8000-000000000000'

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function isEmailBroadcastAuthorizedRequest(req: Request): boolean {
  const secret = Deno.env.get('EMAIL_BROADCAST_SECRET') ?? ''
  if (
    secret &&
    timingSafeEqual(req.headers.get('x-email-broadcast-secret') ?? '', secret)
  ) return true
  return isCronAuthorizedRequest(req)
}

Deno.serve(withSentry('email-broadcast', async (req) => {
  if (!isEmailBroadcastAuthorizedRequest(req)) {
    return json({ ok: false, error: 'unauthorized' }, 401)
  }
  if (req.method !== 'POST') {
    return json({ ok: false, error: 'method-not-allowed' }, 405)
  }

  let input: unknown
  try {
    input = await req.json()
  } catch {
    return json({ ok: false, error: 'invalid-json' }, 400)
  }

  try {
    // WHY: tag links with UTM before the hash runs, so the payload hash and the
    // sent email both reflect the final, tagged links.
    const { payload, rewrittenLinks } = addUtmToBroadcastPayload(
      parseEmailBroadcastPayload(input),
    )
    const admin = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false } },
    )
    const store = createEmailBroadcastStore(admin as unknown as EmailBroadcastAdminClient)
    const result = await executeEmailBroadcast({
      store,
      payload,
      allowFullBase: isFullBaseBroadcastAllowed(Deno.env.get(FULL_BASE_BROADCAST_FLAG)),
      senderDomain: emailMarketingDomain(Deno.env.get(EMAIL_MARKETING_DOMAIN_ENV)),
    })
    if (payload.dryRun) {
      const sampleLinks = rewrittenLinks.slice(0, DRY_RUN_SAMPLE_LINK_COUNT)
      console.log('[email-broadcast] sample UTM links', sampleLinks)
      // How many links of each email will carry the recipient's `email_ref` token. Zero means the
      // campaign has no funnel: its links open something other than the app (a store, a static page).
      const emailRefLinks = addEmailRefToBroadcastPayload(payload, DRY_RUN_EMAIL_REF).rewrittenLinks.length
      return json({ ...result.body, sampleLinks, emailRefLinks }, result.status)
    }
    return json(result.body, result.status)
  } catch (error) {
    if (error instanceof EmailBroadcastValidationError) {
      return json({ ok: false, error: error.message }, 400)
    }
    const message = error instanceof Error ? error.message : String(error)
    console.error('[email-broadcast]', message)
    return json({ ok: false, error: message }, 502)
  }
}))
