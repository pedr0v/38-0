// Hourly PostHog sync for the events with no webhook behind them: division_changed after the
// season draw and membership_ended(reason=expired) when a paid period runs out.
// A pg_cron job (supabase/rollout/posthog-sync-cron.sql, run by hand after the deploy) calls it at
// :20 every hour.
// Call it with a valid Supabase gateway JWT plus x-cron-secret. With ?dry=1 it reads everything,
// including the opt-outs, and returns the counts, but sends nothing.
//
// Fail-open: without the POSTHOG_KEY secret it returns before any read. A failed read or send only
// logs; the next runs look back over the same window and resend the same uuids.
// The player's opt-out is fail-closed: captureForUsers skips every account whose
// profiles.analytics_opt_out is true or could not be read (`skipped`, and `opt-out` in `errors`
// when a read failed). The next run tries those accounts again.
//
// Deploy: `supabase functions deploy posthog-sync` (keeps JWT verification).
// Secrets needed: POSTHOG_KEY, optional POSTHOG_HOST, DISCORD_CRON_SECRET.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { cors, isCronAuthorizedRequest, json, requiredEnv } from '../_shared/discord.ts'
import { type AnalyticsConsentDb, captureForUsers, posthogEnabled } from '../_shared/posthog.ts'
import {
  divisionChangeEvents,
  EXPIRY_PROFILE_COLUMNS,
  expiredMembershipEvents,
  MEMBERSHIP_EXPIRY_GRACE_MS,
  POSTHOG_SYNC_CONSENT_TIMEOUT_MS,
  POSTHOG_SYNC_LOOKBACK_MS,
  readAllPages,
  type ScheduledPosthogEvent,
} from '../_shared/posthogSync.ts'
import { errorMessage } from '../_shared/errorLabel.ts'
import { withSentry } from '../_shared/sentry.ts'

Deno.serve(withSentry('posthog-sync', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (!isCronAuthorizedRequest(req)) return json({ ok: false, error: 'unauthorized' }, 401)
  if (!posthogEnabled()) return json({ ok: true, skipped: true, reason: 'posthog-disabled' })
  const dry = new URL(req.url).searchParams.get('dry') === '1'

  const admin = createClient(
    requiredEnv('SUPABASE_URL'),
    requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { persistSession: false } },
  )
  const nowMs = Date.now()
  const events: ScheduledPosthogEvent[] = []
  const errors: string[] = []

  const since = new Date(nowMs - POSTHOG_SYNC_LOOKBACK_MS).toISOString()
  try {
    const { rows, truncated } = await readAllPages<Record<string, unknown>>((from, to) =>
      admin.from('multiplayer_series_assignments')
        .select('season_key,user_id,series,previous_series,movement,assigned_at')
        .in('movement', ['promoted', 'relegated'])
        .gte('assigned_at', since)
        .order('assigned_at', { ascending: true })
        .order('season_key', { ascending: true })
        .order('user_id', { ascending: true })
        .range(from, to))
    if (truncated) {
      errors.push('divisions-truncated')
      console.warn('[posthog-sync] series read hit the page cap; later rows wait for the next run', rows.length)
    }
    events.push(...divisionChangeEvents(rows))
  } catch (e) {
    errors.push('divisions')
    console.warn('[posthog-sync] series read failed', errorMessage(e))
  }

  try {
    const toMs = nowMs - MEMBERSHIP_EXPIRY_GRACE_MS
    const fromMs = toMs - POSTHOG_SYNC_LOOKBACK_MS
    const { rows, truncated } = await readAllPages<Record<string, unknown>>((from, to) =>
      admin.from('profiles')
        .select(EXPIRY_PROFILE_COLUMNS)
        .gte('paid_until', new Date(fromMs).toISOString())
        .lt('paid_until', new Date(toMs).toISOString())
        .order('paid_until', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<{ data: Record<string, unknown>[] | null; error: { code?: string; message?: string } | null }>)
    if (truncated) {
      errors.push('expiries-truncated')
      console.warn('[posthog-sync] expiry read hit the page cap; later rows wait for the next run', rows.length)
    }
    events.push(...expiredMembershipEvents(rows, fromMs, toMs))
  } catch (e) {
    errors.push('expiries')
    console.warn('[posthog-sync] expiry read failed', errorMessage(e))
  }

  const counts = {
    division_changed: events.filter((e) => e.event === 'division_changed').length,
    membership_ended: events.filter((e) => e.event === 'membership_ended').length,
  }
  // Every account goes through the opt-out check, on a dry run too (it only skips the send).
  const { allowed, skipped, consentReadFailed } = await captureForUsers(
    admin as unknown as AnalyticsConsentDb,
    events.map((e) => ({ event: e.event, userId: e.userId, properties: e.properties, uuidSeed: e.uuidSeed, timestamp: e.timestamp })),
    { dryRun: dry, consentTimeoutMs: POSTHOG_SYNC_CONSENT_TIMEOUT_MS },
  )
  if (consentReadFailed) errors.push('opt-out')
  // A failed read is logged and retried by the next run; the cron never needs a 500 to recover.
  // `allowed` passed the opt-out check (sent unless dry); `skipped` did not.
  return json({ ok: true, dry, counts, allowed, skipped, errors })
}))
