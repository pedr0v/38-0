// Settlement sweeper (issue #1, Phase 1). pg_cron calls it every 2 minutes (see
// supabase/rollout/multiplayer-settlement-cron.sql; not scheduled by any migration).
//
// It repairs what the request path could not finish:
//   1. rooms whose results were written (transaction 1) but whose standings did not apply
//      (transaction 2): it re-runs transaction 2;
//   2. finished rooms whose tournament completed and that have no settlement row after 2
//      minutes: it builds the same payload as persistMultiplayerResults from the room row, its
//      players and its live state, and settles it. prune_multiplayer_rooms keeps such rooms for up
//      to 24 hours (30 minutes once legacy results exist);
//   3. rooms that hold the prize of a Weekend edition still to be paid and that 1 and 2 do not
//      reach: results written the legacy way (transaction 1 failed and the room function wrote
//      them) with no settlement row, 5 minutes old, of a player whose Weekend standings miss a
//      result. It runs transaction 2 on them, with or without a row in multiplayer_rooms. From the
//      read switch (0244) on, settle_weekend_league pays an edition only when no such gap is left,
//      so this is what keeps a legacy write from holding the prize. A gap older than 10 minutes
//      that is still there after the sweep is logged as `mp-settlement-weekend-gaps-left`
//      (editions, players, results, oldest_minutes, event_ids) on every run, until it is gone;
//      supabase/rollout/weekend-settle-pending.sql is the runbook for it.
// With MP_STANDINGS_WRITE=off it does nothing. It connects through the MP_SETTLEMENT_DB_URL secret
// (transaction pooler, one connection per isolate; see mpSettlement/postgres.ts); without it every
// run answers sweep-failed. Invoke with the service-role JWT or the
// x-cron-secret header (MP_SETTLEMENT_CRON_SECRET, or the shared DISCORD_CRON_SECRET).
//
// Logs carry room ids and counts only: no names, e-mails or tokens.
import { cors, isCronAuthorizedRequest, json, timingSafeEqual } from '../_shared/discord.ts'
import { MP_STANDINGS_WRITE, standingsWriteMode } from '../_shared/mpSettlement/flag.ts'
import { settlementSql } from '../_shared/mpSettlement/postgres.ts'
import { sweepSettlements } from '../_shared/mpSettlement/sweep.ts'
import { record } from '../_shared/rowValues.ts'
import { errorMessage } from '../_shared/errorLabel.ts'
import { withSentry } from '../_shared/sentry.ts'

function authorized(req: Request): boolean {
  const secret = Deno.env.get('MP_SETTLEMENT_CRON_SECRET')?.trim() ?? ''
  if (secret && timingSafeEqual(req.headers.get('x-cron-secret') ?? '', secret)) return true
  return isCronAuthorizedRequest(req)
}

function limitFrom(body: unknown): number {
  const requested = record(body).limit
  return typeof requested === 'number' && Number.isInteger(requested) ? Math.max(1, Math.min(requested, 50)) : 20
}

Deno.serve(withSentry('multiplayer-settlement', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ ok: false, error: 'method-not-allowed' }, 405)
  if (!authorized(req)) return json({ ok: false, error: 'unauthorized' }, 401)

  const mode = standingsWriteMode(Deno.env.get(MP_STANDINGS_WRITE))
  if (mode === 'off') return json({ ok: true, mode })

  const limit = limitFrom(await req.json().catch(() => ({})))
  try {
    // The mode goes on every settlement row the sweep writes (write_mode, read by 0168).
    const counts = await sweepSettlements(settlementSql(), limit, undefined, mode)
    console.log('mp-settlement-sweep', JSON.stringify({ mode, ...counts }))
    return json({ ok: true, mode, ...counts })
  } catch (error) {
    console.error('mp-settlement-sweep-failed', errorMessage(error).slice(0, 300))
    return json({ ok: false, error: 'sweep-failed' }, 500)
  }
}))
