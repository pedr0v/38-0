import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as billing from '../supabase/functions/_shared/billing'
import * as membershipManage from '../supabase/functions/_shared/membershipManage'
import * as woovi from '../supabase/functions/_shared/woovi'
import {
  cancelDowngrade,
  memberPlanForRail,
  scheduleDowngrade,
} from '../supabase/functions/_shared/membershipManage'
import { setAsaasSubscriptionPlan } from '../supabase/functions/_shared/asaasPayments'
import { toSubscriptionStatus } from '../src/membershipManage'
import { planSwitchOffered } from '../src/membershipTiers'
import { loadEdgeFunction } from './edge-function'

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')
const migration = () => read('supabase/migrations/0118_membership_downgrade.sql')

const userId = '00000000-0000-4000-8000-000000000001'
const attemptId = '00000000-0000-4000-8000-000000000002'

function database(profile: Record<string, unknown> = {}) {
  const rpc = vi.fn(async () => ({ data: true, error: null }))
  const update = vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) }))
  const select = () => {
    const query = {
      eq: vi.fn(() => query),
      maybeSingle: vi.fn(async () => ({ data: profile, error: null })),
    }
    return query
  }
  return { db: { from: vi.fn(() => ({ select, update })), rpc } as never, rpc, update }
}

/** Asaas replies to the PUT, then to the read-back that confirms the new price. */
function asaasApi(readBackValue: number) {
  return vi.fn(async (_url: string | URL, init?: RequestInit) => {
    if (init?.method === 'PUT') return new Response('{}', { status: 200 })
    return new Response(JSON.stringify({ value: readBackValue }), { status: 200 })
  }) as unknown as typeof fetch
}

describe('subscription status SQL contract', () => {
  it('derives the rail from the provider columns in priority order', () => {
    const sql = migration()
    expect(sql).toContain('create or replace function public.membership_subscription_rail(p profiles)')
    expect(sql).toContain("when p.native_store_platform is not null then 'native'")
    expect(sql).toContain("when p.woovi_subscription_id is not null and p.woovi_canceled is not true then 'woovi-pix-recurring'")
    expect(sql).toContain("when p.asaas_subscription_id is not null and p.asaas_canceled is not true then 'asaas-card'")
    expect(sql).toContain("when p.paid_until = public.membership_lifetime_until() then 'lifetime'")
    expect(sql).toContain("when p.stripe_customer_id is not null then 'stripe-card'")
    expect(sql).toContain("when p.paid_until is not null then 'pix-once'")
  })

  it('reads as the caller and never selects an identifier into the payload', () => {
    const sql = migration()
    expect(sql).toContain('create or replace function public.membership_subscription_status()')
    expect(sql).toContain('security definer')
    expect(sql).toContain("raise exception 'not-authenticated'")
    expect(sql).toContain('where attempt.user_id = auth.uid()')
    expect(sql).toContain('grant execute on function public.membership_subscription_status() to authenticated, service_role')
    // The payment summary selects four display columns and no provider identifier.
    const start = sql.indexOf("'plan', attempt.plan")
    const selected = sql.slice(start, sql.indexOf(') as row', start))
    for (const column of ['payment_id', 'checkout_id', 'customer_id', 'subscription_id', 'email', 'user_id']) {
      expect(selected).not.toContain(column)
    }
  })

  it('counts only the member days that run past the patron clock', () => {
    const sql = migration()
    expect(sql).toContain('create or replace function public.membership_saved_member_days(p profiles)')
    expect(sql).toContain('when p.paid_until <= p.patron_until then 0')
    expect(sql).toContain('ceil(extract(epoch from (p.paid_until - p.patron_until)) / 86400)::integer')
    // A lifetime clock has nothing to save.
    expect(sql).toContain('when p.paid_until = public.membership_lifetime_until() then 0')
  })

  it('renames the pending mandate column without breaking the upgrade path', () => {
    const sql = migration()
    expect(sql).toContain('alter table public.profiles rename column pending_upgrade_subscription_id to pending_subscription_id')
    expect(sql).toContain("where table_schema = 'public' and table_name = 'profiles'")
    expect(sql).toContain('add column if not exists pending_subscription_plan text')
    expect(sql).toContain('add column if not exists pending_plan_change text')
    // The upgrade path must speak the new name.
    expect(read('supabase/functions/_shared/patronUpgrade.ts')).not.toContain('pending_upgrade_subscription_id')
    expect(read('supabase/functions/_shared/patronUpgrade.ts')).toContain('pending_subscription_id')
  })

  it('applies a due downgrade and leaves a future one alone', () => {
    const sql = migration()
    expect(sql).toContain('create or replace function public.membership_apply_due_plan_changes')
    expect(sql).toContain('and pending_plan_change_at <= now()')
    expect(sql).toContain('patron_until = least(coalesce(profile.patron_until, profile.pending_plan_change_at), profile.pending_plan_change_at)')
  })

  it('schedules the apply step, since nothing else calls it', () => {
    const sql = migration()
    expect(sql).toContain("cron.unschedule('membership-apply-plan-changes')")
    expect(sql).toContain("'membership-apply-plan-changes',")
    expect(sql).toContain("'*/15 * * * *'")
    expect(sql).toContain('select public.membership_apply_due_plan_changes(200);')
    // Re-running the file replaces the job instead of duplicating it.
    expect(sql).toContain("if exists (select 1 from cron.job where jobname = 'membership-apply-plan-changes') then")
  })

  it('holds a Woovi downgrade until the replacement mandate is active', () => {
    const sql = migration()
    // An unauthorized replacement means the R$30 mandate still charges; dropping the tier there
    // would bill Patrono and deliver Membro.
    expect(sql).toContain('pending_subscription_id is null')
    expect(sql).toContain('or woovi_subscription_id is null')
    expect(sql).toContain('or woovi_canceled is true')
    expect(sql).toContain('keeps renewing and charging the patron price')
  })
})

describe('scheduled downgrade rails', () => {
  it('maps each recurring rail to its member plan', () => {
    expect(memberPlanForRail('asaas-card')?.key).toBe('card')
    expect(memberPlanForRail('stripe-card')?.key).toBe('card')
    expect(memberPlanForRail('woovi-pix-recurring')?.key).toBe('pix-recurring')
    expect(memberPlanForRail('pix-once')).toBeNull()
    expect(memberPlanForRail('lifetime')).toBeNull()
  })

  it('moves an Asaas card subscription to the member price and records the schedule', async () => {
    const { db, rpc } = database({ asaas_subscription_id: 'sub_card' })
    const fetchImpl = asaasApi(10)
    const result = await scheduleDowngrade(
      { db, asaasApiKey: 'key', fetchImpl },
      { userId, rail: 'asaas-card', effectiveAt: '2026-10-01T00:00:00.000Z' },
    )
    expect(result).toMatchObject({ ok: true, action: 'scheduled', effectiveAt: '2026-10-01T00:00:00.000Z' })
    const put = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls
      .find((call) => call[1]?.method === 'PUT')!
    // Charges already generated keep the patron price; the member price starts next cycle.
    expect(JSON.parse(put[1].body as string)).toMatchObject({ value: 10, updatePendingPayments: false })
    expect(rpc).toHaveBeenCalledWith('membership_set_pending_plan_change', expect.objectContaining({
      p_user_id: userId, p_change: 'member', p_at: '2026-10-01T00:00:00.000Z',
    }))
  })

  it('refuses to record the schedule when the provider silently ignores the new price', async () => {
    const { db, rpc } = database({ asaas_subscription_id: 'sub_card' })
    // Asaas answers 200 to the PUT but the subscription still bills R$30.
    await expect(scheduleDowngrade(
      { db, asaasApiKey: 'key', fetchImpl: asaasApi(30) },
      { userId, rail: 'asaas-card', effectiveAt: null },
    )).rejects.toThrow('asaas-subscription-value-unchanged')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('creates a replacement PIX mandate billing at the cycle end, and leaves the old one running', async () => {
    const { db, rpc } = database({ woovi_subscription_id: 'sub_pix' })
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      subscription: { globalID: 'sub_new', pixRecurring: { emv: 'BRCODE' }, qrCodeImage: 'https://qr' },
    }), { status: 200 })) as unknown as typeof fetch
    const result = await scheduleDowngrade(
      {
        db,
        wooviApiUrl: 'https://api.woovi.com',
        wooviAppId: 'app',
        fetchImpl,
      },
      {
        userId,
        rail: 'woovi-pix-recurring',
        effectiveAt: '2026-10-01T00:00:00.000Z',
        attemptId,
        email: 'owner@example.com',
        customer: {
          name: 'Jogador Um', taxId: '12345678901',
          address: {
            zipcode: '01234567', street: 'Rua A', number: '10',
            neighborhood: 'Centro', city: 'Sao Paulo', state: 'SP', country: 'BR',
          },
        },
      },
    )
    expect(result).toMatchObject({ ok: true, action: 'authorize-mandate', brCode: 'BRCODE', attemptId })
    const body = JSON.parse(
      (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body as string,
    )
    // R$10 mandate whose first charge lands when the paid cycle ends.
    expect(body).toMatchObject({ value: 1000, dayGenerateCharge: '2026-10-01T00:00:00.000Z' })
    expect(rpc).toHaveBeenCalledWith('membership_set_pending_plan_change', expect.objectContaining({
      p_change: 'member', p_subscription_id: 'sub_new', p_subscription_plan: 'pix-recurring',
    }))
  })

  it('rejects a PIX downgrade without usable customer details', async () => {
    const { db } = database({ woovi_subscription_id: 'sub_pix' })
    await expect(scheduleDowngrade(
      { db, wooviApiUrl: 'https://api.woovi.com', wooviAppId: 'app' },
      { userId, rail: 'woovi-pix-recurring', effectiveAt: null, attemptId, customer: {}, email: 'a@b.com' },
    )).rejects.toThrow('invalid-recurring-customer')
  })

  it('sends a store subscriber to the store instead of touching the entitlement', async () => {
    const { db, rpc } = database({})
    await expect(scheduleDowngrade({ db }, { userId, rail: 'native', effectiveAt: null }))
      .resolves.toMatchObject({ ok: true, action: 'store-managed' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('restores the patron price and drops the unauthorized mandate when cancelling', async () => {
    const { db, rpc } = database({
      pending_subscription_id: 'sub_new',
      pending_plan_change: 'member',
      asaas_subscription_id: 'sub_card',
    })
    const fetchImpl = asaasApi(30)
    await expect(cancelDowngrade({ db, asaasApiKey: 'key', fetchImpl }, { userId, rail: 'asaas-card' }))
      .resolves.toMatchObject({ ok: true, action: 'cancelled' })
    const put = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls
      .find((call) => call[1]?.method === 'PUT')!
    expect(JSON.parse(put[1].body as string)).toMatchObject({ value: 30 })
    expect(rpc).toHaveBeenCalledWith('membership_set_pending_plan_change', expect.objectContaining({
      p_change: null, p_at: null,
    }))
  })

  it('verifies the Asaas price change instead of trusting the 200', async () => {
    const { db } = database({ asaas_subscription_id: 'sub_card' })
    const fetchImpl = asaasApi(10)
    await setAsaasSubscriptionPlan(db, userId, 'key', memberPlanForRail('asaas-card')!, fetchImpl)
    const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[1][1]?.method).toBeUndefined()
  })
})

describe('membership-manage edge contract', () => {
  const fn = () => read('supabase/functions/membership-manage/index.ts')

  it('stays a first-party authenticated surface', () => {
    expect(fn()).toContain('verify_jwt stays TRUE')
    expect(fn()).toContain("const { data: { user } } = await supa.auth.getUser()")
    expect(fn()).toContain("if (!user) return json({ error: 'unauthorized' }, 401)")
    // The status read runs on the caller's client, so it can only see the caller's own row.
    expect(fn()).toContain("await supa.rpc('membership_subscription_status')")
  })

  it('refuses a downgrade that makes no sense', () => {
    expect(fn()).toContain("if (status.tier !== 'patron') return json({ error: 'not-a-patron' }, 409)")
    expect(fn()).toContain("'lifetime-patron-not-downgradable'")
    expect(fn()).toContain("'rail-not-downgradable'")
    expect(fn()).toContain("'already-scheduled'")
    expect(fn()).toContain("'no-pending-change'")
  })

  it('schedules the change for the end of the cycle already paid for', () => {
    expect(fn()).toContain('const effectiveAt = text(status.patronUntil) ?? text(status.paidUntil) ?? null')
  })
})

// The real function over a fake database and fake providers.
describe('membership-manage on each rail', () => {
  const recurringRails = ['asaas-card', 'woovi-pix-recurring', 'stripe-card'] as const
  const effectiveAt = '2026-10-01T00:00:00.000Z'

  function edge(rail: string, options: { pending?: boolean; fetchImpl?: typeof fetch } = {}) {
    const status = {
      tier: 'patron',
      rail,
      lifetimePatron: false,
      patronUntil: effectiveAt,
      pendingChange: options.pending ? { kind: 'downgrade-member', effectiveAt } : null,
    }
    const { db, rpc, update } = database({
      asaas_subscription_id: 'sub_card',
      woovi_subscription_id: 'sub_pix',
      pending_plan_change: options.pending ? 'member' : null,
      pending_subscription_id: options.pending && rail === 'woovi-pix-recurring' ? 'sub_new' : null,
    })
    const caller = {
      auth: { getUser: async () => ({ data: { user: { id: userId, email: 'owner@example.invalid' } } }) },
      rpc: async () => ({ data: status, error: null }),
    }
    const provider = vi.fn(options.fetchImpl ?? (async () => new Response('{}', { status: 200 })))
    vi.stubGlobal('fetch', provider)
    const env = {
      SUPABASE_URL: 'https://db.example.invalid',
      SUPABASE_ANON_KEY: 'anon-test',
      SUPABASE_SERVICE_ROLE_KEY: 'service-test',
      ASAAS_API_KEY: 'asaas-test',
      WOOVI_API_URL: 'https://api.woovi.com',
      WOOVI_APP_ID: 'woovi-test',
    }
    const handler = loadEdgeFunction('membership-manage', {
      'https://esm.sh/@supabase/supabase-js@2.108.2': {
        createClient: (_url: string, key: string) => key === env.SUPABASE_SERVICE_ROLE_KEY ? db : caller,
      },
      '../_shared/billing.ts': billing,
      '../_shared/woovi.ts': woovi,
      '../_shared/membershipManage.ts': membershipManage,
    }, env)
    const call = async (action: string) => {
      const response = await handler(new Request('https://db.example.invalid/functions/v1/membership-manage', {
        method: 'POST',
        headers: { Authorization: 'Bearer caller', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          attemptId,
          customer: {
            name: 'Jogador Um', taxId: '12345678901',
            address: {
              zipcode: '01234567', street: 'Rua A', number: '10',
              neighborhood: 'Centro', city: 'Sao Paulo', state: 'SP', country: 'BR',
            },
          },
        }),
      }))
      return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    return { call, provider, rpc, update }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each(recurringRails)('refuses a new downgrade on %s before any provider call or write, and logs why', async (rail) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { call, provider, rpc, update } = edge(rail)

    expect(await call('schedule_downgrade')).toEqual({ status: 409, body: { error: 'rail-not-downgradable' } })
    expect(provider).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(warn.mock.calls).toEqual([
      ['[membership-manage] downgrade refused', JSON.stringify({ reason: 'rail-not-downgradable', rail })],
    ])
  })

  it.each(recurringRails)('still undoes a downgrade already scheduled on %s', async (rail) => {
    const { call, provider, rpc } = edge(rail, { pending: true, fetchImpl: asaasApi(30) })

    expect(await call('cancel_downgrade')).toMatchObject({ status: 200, body: { ok: true, action: 'cancelled' } })
    expect(rpc).toHaveBeenCalledWith('membership_set_pending_plan_change', expect.objectContaining({
      p_user_id: userId, p_change: null, p_at: null,
    }))
    const requests = provider.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`)
    expect(requests).toEqual({
      'asaas-card': [
        'PUT https://api.asaas.com/v3/subscriptions/sub_card',
        'GET https://api.asaas.com/v3/subscriptions/sub_card',
      ],
      'woovi-pix-recurring': ['POST https://api.woovi.com/api/v1/subscriptions/sub_new/cancel'],
      'stripe-card': [],
    }[rail])
  })

  it.each([...recurringRails, 'pix-once', 'native'] as const)('refuses a new downgrade on %s exactly when the page does not offer it', async (rail) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { body } = await edge(rail).call('schedule_downgrade')

    expect(body.error === 'rail-not-downgradable').toBe(!planSwitchOffered(rail))
  })

  it('still records the end of a one-off period and sends a store subscriber to the store', async () => {
    const oneOff = edge('pix-once')
    expect(await oneOff.call('schedule_downgrade')).toMatchObject({ status: 200, body: { ok: true, action: 'scheduled', effectiveAt } })
    expect(oneOff.rpc).toHaveBeenCalledWith('membership_set_pending_plan_change', expect.objectContaining({ p_change: 'member', p_at: effectiveAt }))

    const store = edge('native')
    expect(await store.call('schedule_downgrade')).toMatchObject({ status: 200, body: { ok: true, action: 'store-managed' } })
    expect(store.rpc).not.toHaveBeenCalled()
  })
})

describe('client subscription status mapping', () => {
  it('normalizes the payload and drops anything unexpected', () => {
    const status = toSubscriptionStatus({
      tier: 'patron',
      rail: 'asaas-card',
      lifetimeMember: false,
      subscriptionActive: true,
      currentPlanKey: 'patron-card',
      savedMemberDays: 15,
      pendingChange: { kind: 'downgrade-member', effectiveAt: '2026-10-01T00:00:00.000Z' },
      payments: [{ plan: 'patron-card', amount: 30, status: 'approved', createdAt: '2026-09-01T00:00:00Z' }, 'junk'],
      gifts: [{ id: 'g1', payerName: 'Ana', tier: 'patron', days: 33 }],
    })
    expect(status).toMatchObject({
      tier: 'patron',
      rail: 'asaas-card',
      savedMemberDays: 15,
      pendingChange: { kind: 'downgrade-member', effectiveAt: '2026-10-01T00:00:00.000Z' },
    })
    expect(status!.payments).toEqual([
      { plan: 'patron-card', amountBrl: 30, status: 'approved', createdAt: '2026-09-01T00:00:00Z' },
    ])
    expect(status!.gifts[0]).toMatchObject({ payerName: 'Ana', tier: 'patron', days: 33 })
  })

  it('falls back to a safe shape for an unknown rail or tier', () => {
    const status = toSubscriptionStatus({ tier: 'wizard', rail: 'carrier-pigeon', payments: null })
    expect(status).toMatchObject({ tier: 'free', rail: 'none', payments: [], gifts: [], pendingChange: null })
    expect(toSubscriptionStatus(null)).toBeNull()
  })
})
