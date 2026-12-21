// Weekly growth loop post for Discord. docs/painel-do-loop.md explains the columns.
// A pg_cron job (supabase/migrations/0123_growth_weekly.sql) calls this function every Monday at
// 12:00 UTC (09:00 America/Sao_Paulo). Call it with a valid Supabase gateway JWT plus
// x-cron-secret. With ?dry=1 it builds and logs the message, and it does not call Discord.
//
// Deploy: `supabase functions deploy discord-growth-weekly`.
// Secrets needed: DISCORD_BOT_TOKEN, DISCORD_GROWTH_CHANNEL_ID, DISCORD_CRON_SECRET.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  cors,
  discordBot,
  hasPostedMarker,
  isCronAuthorizedRequest,
  json,
  record,
  requiredEnv,
  text,
} from '../_shared/discord.ts'
import { buildGrowthWeeklyMessage, GROWTH_REPORT_WEEKS, growthWeekRows } from '../_shared/growthWeekly.ts'
import { withSentry } from '../_shared/sentry.ts'

Deno.serve(withSentry('discord-growth-weekly', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    if (!isCronAuthorizedRequest(req)) return json({ ok: false, error: 'unauthorized' }, 401)
    const dry = new URL(req.url).searchParams.get('dry') === '1'

    const admin = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false } },
    )
    const { data, error } = await admin.rpc('growth_weekly_report', { p_weeks: GROWTH_REPORT_WEEKS })
    if (error) throw new Error(`growth-report-failed: ${error.message}`)
    const message = buildGrowthWeeklyMessage(growthWeekRows(data))

    if (dry) {
      console.log(`[discord-growth-weekly] dry run ${message.marker}\n${message.payload.content}`)
      return json({
        ok: true,
        dry: true,
        weekStart: message.weekStart,
        marker: message.marker,
        content: message.payload.content,
      })
    }

    const channelId = requiredEnv('DISCORD_GROWTH_CHANNEL_ID')
    if (await hasPostedMarker(channelId, message.marker)) {
      return json({ ok: true, skipped: true, reason: 'already-posted', weekStart: message.weekStart })
    }

    const posted = await discordBot('POST', `/channels/${channelId}/messages`, message.payload)
    if (!posted.ok) throw new Error(`discord-post-failed: ${posted.status} ${posted.error}`)

    return json({
      ok: true,
      posted: true,
      weekStart: message.weekStart,
      messageId: text(record(posted.data).id),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[discord-growth-weekly]', message)
    return json({ ok: false, error: message }, 500)
  }
}))
