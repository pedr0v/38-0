// Discord OAuth2 callback. Deploy public because Discord redirects here without a Supabase JWT:
// `supabase functions deploy discord-callback --no-verify-jwt`.
//
// Secrets needed: DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_STATE_SECRET, DISCORD_BOT_TOKEN,
// DISCORD_GUILD_ID, DISCORD_MEMBER_ROLE_ID, SITE_URL.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  asDiscordOutboxClient,
  cors,
  edgeFunctionUrl,
  processDiscordRoleOutboxEntryNow,
  record,
  requiredEnv,
  siteRedirect,
  text,
  verifyDiscordState,
} from '../_shared/discord.ts'
import { withSentry } from '../_shared/sentry.ts'

function callbackError(error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error)
  console.error('[discord-callback]', message)
  const publicReason = message.startsWith('missing-') ? 'server-config' : message
  return siteRedirect('error', publicReason)
}

function uniqueViolation(error: unknown): boolean {
  const e = record(error)
  return e.code === '23505' || String(e.message ?? '').includes('duplicate key')
}

async function exchangeCode(code: string, redirectUri: string): Promise<string> {
  const body = new URLSearchParams({
    client_id: requiredEnv('DISCORD_CLIENT_ID'),
    client_secret: requiredEnv('DISCORD_CLIENT_SECRET'),
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  })
  const res = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  const data = record(await res.json().catch(() => ({})))
  if (!res.ok) {
    console.warn('[discord-callback] token exchange failed', res.status, text(data.error) ?? text(data.error_description) ?? 'discord-error')
    throw new Error('token-exchange-failed')
  }
  const token = text(data.access_token)
  if (!token) throw new Error('missing-discord-access-token')
  return token
}

async function fetchDiscordUserId(accessToken: string): Promise<string> {
  const res = await fetch('https://discord.com/api/users/@me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const data = record(await res.json().catch(() => ({})))
  if (!res.ok) {
    console.warn('[discord-callback] user lookup failed', res.status, text(data.error) ?? text(data.message) ?? 'discord-error')
    throw new Error('discord-user-failed')
  }
  const id = text(data.id)
  if (!id) throw new Error('missing-discord-user-id')
  return id
}

Deno.serve(withSentry('discord-callback', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const url = new URL(req.url)
  const denied = url.searchParams.get('error')
  if (denied) return siteRedirect('error', 'oauth-denied')
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  if (!code || !state) return siteRedirect('error', 'missing-code')

  try {
    const redirectUri = edgeFunctionUrl('discord-callback')
    const { userId } = await verifyDiscordState(state, requiredEnv('DISCORD_STATE_SECRET'))
    const accessToken = await exchangeCode(code, redirectUri)
    const discordId = await fetchDiscordUserId(accessToken)

    const admin = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false } },
    )
    const { error: profileError } = await admin.rpc('relink_discord_account', {
      p_user_id: userId,
      p_discord_id: discordId,
    })
    if (uniqueViolation(profileError)) return siteRedirect('error', 'discord-already-linked')
    if (profileError) {
      console.error('[discord-callback] profile write failed', JSON.stringify(profileError))
      throw new Error('profile-update-failed')
    }

    // relink_discord_account queued the role change in discord_role_outbox for the
    // discord-revalidate cron (30-60min). Try to deliver this user's own entry right now so a
    // member sees the role at link time; any failure just leaves it queued for the cron.
    try {
      await processDiscordRoleOutboxEntryNow(asDiscordOutboxClient(admin), discordId)
    } catch (error) {
      console.warn('[discord-callback] immediate role delivery failed; cron will retry', String(error))
    }

    return siteRedirect('linked')
  } catch (error) {
    return callbackError(error)
  }
}))
