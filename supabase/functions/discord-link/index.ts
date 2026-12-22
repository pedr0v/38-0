// Creates a Discord OAuth2 authorize URL for the signed-in Supabase user. The state is HMAC-signed
// and time-boxed, so the callback can map Discord back to the Supabase user without another table.
//
// Deploy: `supabase functions deploy discord-link`.
// Secrets needed: DISCORD_CLIENT_ID, DISCORD_STATE_SECRET.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { cors, edgeFunctionUrl, json, requiredEnv, signDiscordState } from '../_shared/discord.ts'
import { withSentry } from '../_shared/sentry.ts'

Deno.serve(withSentry('discord-link', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const supa = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_ANON_KEY'),
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)

    const redirectUri = edgeFunctionUrl('discord-callback')
    const state = await signDiscordState(user.id, requiredEnv('DISCORD_STATE_SECRET'))
    const url = new URL('https://discord.com/oauth2/authorize')
    url.searchParams.set('client_id', requiredEnv('DISCORD_CLIENT_ID'))
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', 'identify')
    url.searchParams.set('state', state)
    return json({ url: url.toString() })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[discord-link]', message)
    return json({ error: message }, 400)
  }
}))
