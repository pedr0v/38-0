// Scheduled/manual Discord role revalidation. Invoke with a valid Supabase gateway JWT plus x-cron-secret.
//
// Deploy: `supabase functions deploy discord-revalidate`.
// Secrets needed: DISCORD_BOT_TOKEN, DISCORD_GUILD_ID, DISCORD_MEMBER_ROLE_ID, DISCORD_CRON_SECRET.
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  cors,
  isCronAuthorizedRequest,
  json,
  record,
  requiredEnv,
  setDiscordMemberRole,
  sleep,
  text,
} from '../_shared/discord.ts'
import { withSentry } from '../_shared/sentry.ts'

const ROLE_CALL_DELAY_MS = 350
const OUTBOX_BATCH_SIZE = 50
const DEFAULT_PROFILE_CHECK_BATCH_SIZE = 50
const DEFAULT_RUNTIME_MS = 40_000
const MAX_RUNTIME_MS = 45_000
const PROVIDER_SETTLE_MARGIN_MS = 2_000
const WORKER_LEASE_SECONDS = 60

type DiscordDatabase = {
  public: {
    Tables: {
      profiles: { Row: Record<string, unknown>; Insert: Record<string, unknown>; Update: Record<string, unknown>; Relationships: [] }
      discord_role_outbox: { Row: Record<string, unknown>; Insert: Record<string, unknown>; Update: Record<string, unknown>; Relationships: [] }
    }
    Views: Record<string, never>
    Functions: {
      enqueue_due_discord_role_checks: {
        Args: { p_limit: number }
        Returns: number
      }
      claim_discord_role_worker_lease: {
        Args: { p_holder: string; p_lease_seconds: number }
        Returns: boolean
      }
    }
    Enums: Record<string, never>
    CompositeTypes: Record<string, never>
  }
}
type DiscordAdmin = SupabaseClient<DiscordDatabase>

async function processRoleOutbox(admin: DiscordAdmin, deadlineMs: number): Promise<{ processed: number; failed: number }> {
  const { data, error } = await admin
    .from('discord_role_outbox')
    .select('id,discord_id,action,generation,attempts')
    .in('status', ['pending', 'failed', 'processing'])
    .lte('next_attempt_at', new Date().toISOString())
    .order('created_at', { ascending: true })
    .limit(OUTBOX_BATCH_SIZE)
  if (error?.code === '42P01') return { processed: 0, failed: 0 }
  if (error) throw new Error(error.message)
  let processed = 0
  let failed = 0
  for (const raw of data ?? []) {
    if (Date.now() >= deadlineMs - PROVIDER_SETTLE_MARGIN_MS) break
    const row = record(raw)
    const id = text(row.id)
    const discordId = text(row.discord_id)
    const action = row.action === 'add' ? 'add' : row.action === 'remove' ? 'remove' : null
    if (!id || !discordId || !action) continue
    const generation = typeof row.generation === 'number' ? row.generation : 1
    const priorAttempts = typeof row.attempts === 'number' ? row.attempts : 0
    const attempts = priorAttempts + 1
    const claimCutoff = new Date().toISOString()
    const leaseUntil = new Date(Date.now() + 5 * 60_000).toISOString()
    const { data: claimed, error: claimError } = await admin.from('discord_role_outbox')
      // `next_attempt_at` is also the processing lease. A crashed worker becomes eligible again
      // after five minutes; the conditional update lets only one concurrent worker acquire it.
      .update({ status: 'processing', attempts, next_attempt_at: leaseUntil, updated_at: claimCutoff })
      .eq('id', id)
      .eq('action', action)
      .eq('generation', generation)
      .in('status', ['pending', 'failed', 'processing'])
      .lte('next_attempt_at', claimCutoff)
      .select('id')
      .maybeSingle()
    if (claimError || !claimed) continue
    const result = await setDiscordMemberRole(discordId, action === 'add', {
      deadlineMs: deadlineMs - PROVIDER_SETTLE_MARGIN_MS,
    })
    const { data: current, error: currentError } = await admin.from('discord_role_outbox')
      .select('action,generation,status')
      .eq('id', id)
      .maybeSingle()
    if (currentError) throw new Error(currentError.message)
    const latest = record(current)
    const latestAction = latest.action === 'add' ? 'add' : latest.action === 'remove' ? 'remove' : null
    const latestGeneration = typeof latest.generation === 'number' ? latest.generation : generation
    if (latestAction && (latestAction !== action || latestGeneration !== generation)) {
      // This stale provider call finished after a newer desired generation was queued or started.
      // Always create a generation newer than both calls: otherwise the newer worker can settle its
      // row just before this stale call changes Discord, leaving the database incorrectly marked sent.
      const compensation = await admin.from('discord_role_outbox').update({
        generation: latestGeneration + 1,
        status: 'pending', attempts: 0, next_attempt_at: new Date().toISOString(),
        last_error: null, updated_at: new Date().toISOString(),
      }).eq('id', id).eq('action', latestAction).eq('generation', latestGeneration)
      if (compensation.error) throw new Error(compensation.error.message)
      processed++
      const delay = Math.min(ROLE_CALL_DELAY_MS, Math.max(0, deadlineMs - Date.now()))
      if (delay > 0) await sleep(delay)
      continue
    }
    if (result.deadlineExceeded) {
      const { error: requeueError } = await admin.from('discord_role_outbox').update({
        status: 'pending', attempts: priorAttempts, next_attempt_at: new Date().toISOString(),
        last_error: null, updated_at: new Date().toISOString(),
      }).eq('id', id).eq('action', action).eq('generation', generation)
        .eq('status', 'processing').eq('attempts', attempts)
      if (requeueError) throw new Error(requeueError.message)
      break
    }
    const retryMinutes = Math.min(24 * 60, 2 ** Math.min(attempts, 10))
    const { error: settleError } = await admin.from('discord_role_outbox').update({
      status: result.ok ? 'sent' : 'failed',
      next_attempt_at: new Date(Date.now() + (result.ok ? 0 : retryMinutes * 60_000)).toISOString(),
      last_error: result.ok ? null : `${result.status ?? 'error'}:${result.error ?? 'discord-error'}`.slice(0, 500),
      updated_at: new Date().toISOString(),
    }).eq('id', id).eq('action', action).eq('generation', generation)
      .eq('status', 'processing').eq('attempts', attempts)
    if (settleError) throw new Error(settleError.message)
    processed++
    if (!result.ok) failed++
    const delay = Math.min(ROLE_CALL_DELAY_MS, Math.max(0, deadlineMs - Date.now()))
    if (delay > 0) await sleep(delay)
  }
  return { processed, failed }
}

Deno.serve(withSentry('discord-revalidate', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    if (!isCronAuthorizedRequest(req)) return json({ ok: false, error: 'unauthorized' }, 401)
    const serviceRole = requiredEnv('SUPABASE_SERVICE_ROLE_KEY')

    const admin = createClient<DiscordDatabase>(
      requiredEnv('SUPABASE_URL'),
      serviceRole,
      { auth: { persistSession: false } },
    )
    const startedAt = Date.now()
    const requestedProfileBatch = Number.parseInt(Deno.env.get('DISCORD_REVALIDATE_PROFILE_BATCH') ?? '', 10)
    const profileBatch = Number.isFinite(requestedProfileBatch)
      ? Math.max(1, Math.min(requestedProfileBatch, 500))
      : DEFAULT_PROFILE_CHECK_BATCH_SIZE
    const requestedRuntime = Number.parseInt(Deno.env.get('DISCORD_REVALIDATE_RUNTIME_MS') ?? '', 10)
    const runtimeMs = Number.isFinite(requestedRuntime)
      ? Math.max(5_000, Math.min(requestedRuntime, MAX_RUNTIME_MS))
      : DEFAULT_RUNTIME_MS
    const workerId = crypto.randomUUID()
    const { data: leaseClaimed, error: leaseError } = await admin.rpc('claim_discord_role_worker_lease', {
      p_holder: workerId,
      p_lease_seconds: WORKER_LEASE_SECONDS,
    })
    if (leaseError) throw new Error(leaseError.message)
    if (leaseClaimed !== true) {
      return json({ ok: true, skipped: 'worker-lease-held', elapsedMs: Date.now() - startedAt })
    }
    const { data: queuedProfileChecks, error: queueError } = await admin.rpc(
      'enqueue_due_discord_role_checks',
      { p_limit: profileBatch },
    )
    if (queueError) throw new Error(queueError.message)
    const outbox = await processRoleOutbox(admin, startedAt + runtimeMs)

    return json({
      ok: outbox.failed === 0,
      queuedProfileChecks: typeof queuedProfileChecks === 'number' ? queuedProfileChecks : 0,
      outboxProcessed: outbox.processed,
      outboxFailed: outbox.failed,
      elapsedMs: Date.now() - startedAt,
    }, outbox.failed ? 207 : 200)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[discord-revalidate]', message)
    return json({ ok: false, error: message }, 500)
  }
}))
