// First-party subscription management. The signed-in player reads their own subscription and
// schedules or cancels a downgrade from Patrono back to Membro.
//
// Deploy: `supabase functions deploy membership-manage`  (verify_jwt stays TRUE — this is a
// first-party, user-authenticated surface, never a provider webhook.)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { wooviAttemptId } from '../_shared/woovi.ts'
import {
  cancelDowngrade,
  scheduleDowngrade,
  type MembershipRail,
} from '../_shared/membershipManage.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

type Row = Record<string, unknown>

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

// The rails that accept a new move back to Membro. The recurring website rails accept none, but a move
// already scheduled on them can still be undone. src/membershipTiers.ts keeps the pages in step.
const DOWNGRADEABLE: ReadonlySet<string> = new Set(['pix-once', 'native'])

const CALLER_ERRORS: ReadonlySet<string> = new Set([
  'missing-attempt-id',
  'invalid-recurring-customer',
  'asaas-subscription-missing',
  'woovi-mandate-missing',
])

Deno.serve(withSentry('membership-manage', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405)

  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)

    const input = record(await req.json().catch(() => ({})))
    const action = text(input.action) ?? 'status'

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const db = asBillingDbClient(admin)

    // The status RPC runs as the CALLER, so it can only ever read the caller's own row.
    const readStatus = async (): Promise<Row> => {
      const { data, error } = await supa.rpc('membership_subscription_status')
      if (error) throw new Error(error.message ?? 'membership-status-failed')
      return record(data)
    }

    if (action === 'status') return json({ ok: true, status: await readStatus() })

    if (action !== 'schedule_downgrade' && action !== 'cancel_downgrade') {
      return json({ error: 'invalid-action' }, 400)
    }

    const status = await readStatus()
    const rail = (text(status.rail) ?? 'none') as MembershipRail
    if (status.tier !== 'patron') return json({ error: 'not-a-patron' }, 409)
    if (status.lifetimePatron === true) return json({ error: 'lifetime-patron-not-downgradable' }, 409)

    const deps = {
      db,
      asaasApiKey: Deno.env.get('ASAAS_API_KEY') ?? undefined,
      wooviApiUrl: Deno.env.get('WOOVI_API_URL') ?? undefined,
      wooviAppId: Deno.env.get('WOOVI_APP_ID') ?? undefined,
    }

    if (action === 'cancel_downgrade') {
      if (!status.pendingChange) return json({ error: 'no-pending-change' }, 409)
      const result = await cancelDowngrade(deps, { userId: user.id, rail })
      return json({ ...result, status: await readStatus() })
    }

    if (!DOWNGRADEABLE.has(rail)) {
      console.warn('[membership-manage] downgrade refused', JSON.stringify({ reason: 'rail-not-downgradable', rail }))
      return json({ error: 'rail-not-downgradable' }, 409)
    }
    if (status.pendingChange === 'downgrade-member') return json({ error: 'already-scheduled' }, 409)

    // The downgrade lands at the end of the cycle the player already paid for.
    const effectiveAt = text(status.patronUntil) ?? text(status.paidUntil) ?? null
    const result = await scheduleDowngrade(deps, {
      userId: user.id,
      rail,
      effectiveAt,
      attemptId: wooviAttemptId(input.attemptId) ?? undefined,
      customer: input.customer,
      email: user.email ?? undefined,
    })
    return json({ ...result, status: await readStatus() })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'membership-manage-failed'
    if (CALLER_ERRORS.has(message)) return json({ error: message }, 400)
    console.error('[membership-manage] failed', message)
    return json({ error: 'membership-manage-failed' }, 502)
  }
}))
