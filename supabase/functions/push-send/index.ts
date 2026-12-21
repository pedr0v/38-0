// Push notifications of the store apps (migration 0187, docs/push-notifications.md).
//
// A pg_cron job ('push-send', every minute from 08:00 to 22:59 in Brasília) calls this function
// with a valid Supabase gateway JWT plus x-cron-secret (the same convention as the other scheduled
// workers). Each run:
//   1. push_enqueue_scheduled: queues the Weekend League, daily duel and membership (0223: the
//      access of a one-off payment ends in 3 days) pushes that are due;
//   2. push_claim_batch: claims what may go out now (preferences, quiet hours 23:00-08:00, at most
//      2 pushes per account per day, the invite still pending);
//   3. sends through APNs (iOS) and FCM HTTP v1 (Android);
//   4. push_finish: records the result and turns every token the provider rejects into disabled_at.
// With ?dry=1 it reports which providers are configured and sends nothing.
//
// Deploy: `supabase functions deploy push-send` (JWT verification stays on).
// Secrets: APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY, optional APNS_BUNDLE_ID, FCM_SERVICE_ACCOUNT,
// and DISCORD_CRON_SECRET (shared cron secret).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { cors, isCronAuthorizedRequest, json, requiredEnv } from '../_shared/discord.ts'
import {
  claimedPushFromRow,
  deliverClaimed,
  pushConfigFromEnv,
  reachablePlatforms,
  type PushResult,
  type TokenCache,
} from '../_shared/push.ts'
import { withSentry } from '../_shared/sentry.ts'

const BATCH_SIZE = 200
// Provider tokens live as long as the isolate: APNs asks for few new JWTs, FCM for few OAuth calls.
const tokenCache: TokenCache = {}

Deno.serve(withSentry('push-send', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (!isCronAuthorizedRequest(req)) return json({ ok: false, error: 'unauthorized' }, 401)
  try {
    const config = pushConfigFromEnv((name) => Deno.env.get(name))
    const platforms = reachablePlatforms(config)
    if (config.problems.length) console.error('[push-send] unusable secrets:', config.problems.join(','))
    if (new URL(req.url).searchParams.get('dry') === '1') {
      return json({ ok: true, dry: true, platforms, problems: config.problems })
    }

    const admin = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false } },
    )
    const { data: enqueued, error: enqueueError } = await admin.rpc('push_enqueue_scheduled')
    if (enqueueError) throw new Error(`push-enqueue-failed: ${enqueueError.message}`)
    // Without credentials nothing is claimed: the queue waits (and expires) instead of failing.
    if (!platforms.length) return json({ ok: true, enqueued, claimed: 0, skipped: 'not-configured' })

    const { data: rows, error: claimError } = await admin.rpc('push_claim_batch', {
      p_limit: BATCH_SIZE,
      p_platforms: platforms,
    })
    if (claimError) throw new Error(`push-claim-failed: ${claimError.message}`)
    const claimed = Array.isArray(rows) ? rows : []
    if (!claimed.length) return json({ ok: true, enqueued, claimed: 0 })

    const pushes = claimed.map(claimedPushFromRow)
    const unreadable: PushResult[] = claimed.flatMap((row, index) => pushes[index] ? [] : [{
      id: Number((row as Record<string, unknown>)?.outbox_id),
      sent: 0,
      failed: 0,
      retry: false,
      reason: 'unreadable',
      invalid: [],
    }]).filter((result) => Number.isSafeInteger(result.id))
    const results = [
      ...await deliverClaimed(pushes.filter((push) => push !== null), {
        config,
        fetch: (input, init) => fetch(input, init),
        nowMs: Date.now(),
        cache: tokenCache,
      }),
      ...unreadable,
    ]

    const { error: finishError } = await admin.rpc('push_finish', { p_results: results })
    if (finishError) throw new Error(`push-finish-failed: ${finishError.message}`)
    const sent = results.filter((result) => result.sent > 0).length
    const disabled = results.reduce((total, result) => total + result.invalid.length, 0)
    const failed = results.filter((result) => result.sent === 0)
    // Evidence of every push that did not go out: the reason, never a token.
    if (failed.length) {
      console.warn('[push-send] not delivered:', JSON.stringify(failed.map(({ id, reason, retry }) => ({ id, reason, retry }))))
    }
    return json({ ok: true, enqueued, claimed: claimed.length, sent, failed: failed.length, disabled })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[push-send]', message)
    return json({ ok: false, error: message }, 500)
  }
}))
