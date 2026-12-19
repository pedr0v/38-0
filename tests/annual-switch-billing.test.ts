// A member who pays R$10 a month switches to the annual card plan (`card-annual`, R$90 a year, an
// Asaas card subscription billed YEARLY). The owner's two rules for the switch:
//
// - no paid day is lost: the annual year starts where the period already paid ends;
// - no double charge: the monthly rail ends once the annual is paid.
//
// Nothing in production is specific to this switch. `card-annual` is a plain card plan, so:
//
// - asaas-checkout records on the checkout attempt the rails the account pays on
//   (`context.replaces`: the Asaas card subscription, and the Woovi Pix Automático mandate unless it
//   was already cancelled);
// - the first payment of the new subscription is granted, adding its 370 days after the running
//   `paid_until`, and only then `applyAsaasPayment` -> `afterOfferGrant` removes the monthly card
//   subscription at Asaas (`replaceCardSubscription`, PR #130) or cancels the member mandate at Woovi
//   (`replacePixMandate`, PR #140), leaving a pending row the scheduled worker retries when the
//   provider refuses.
//
// The real asaas-checkout, asaas-webhook and woovi-reconcile entrypoints run here, with the real
// payment and rail code. Only the database (an in-memory PostgREST, copied from
// tests/double-charge-rails.test.ts) and the provider HTTP (tests/double-charge-providers.ts) are
// fakes.
//
// The last block pins where the first annual charge falls: asaas-checkout asks Asaas to start the
// annual subscription on the day the paid period ends, and the monthly rail keeps billing until
// that first annual payment.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasPromoInvoice from '../supabase/functions/_shared/asaasPromoInvoice'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as cardCheckouts from '../supabase/functions/_shared/cardCheckouts'
import * as checkoutEligibility from '../supabase/functions/_shared/checkoutEligibility'
import * as discord from '../supabase/functions/_shared/discord'
import * as membership from '../supabase/functions/_shared/membership'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as patronUpgrade from '../supabase/functions/_shared/patronUpgrade'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as referralBilling from '../supabase/functions/_shared/referralBilling'
import * as stripeMemberRail from '../supabase/functions/_shared/stripeMemberRail'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import * as woovi from '../supabase/functions/_shared/woovi'
import * as wooviBilling from '../supabase/functions/_shared/wooviBilling'
import * as wooviCron from '../supabase/functions/_shared/wooviCron'
import { doubleChargeProviders } from './double-charge-providers'
import { loadEdgeFunction } from './edge-function'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

const {
  BR_CHECKOUT_PLANS, brOfferCardPlanFromRequest, brPlanFromRequest, brPlanReplacesRails, brPlanSwitchesRail, brRailSwitchEnds,
} = brPlans
const {
  cardReplacementKey, mandateReplacementKey, CARD_REPLACED_EVENT, MANDATE_REPLACED_EVENT, RAIL_STEP_DONE, RAIL_STEP_FAILED,
} = membershipRails

type Row = Record<string, unknown>

const env: Record<string, string> = {
  ASAAS_API_KEY: 'asaas-test-key',
  ASAAS_WEBHOOK_TOKEN: 'webhook-test-token',
  WOOVI_APP_ID: 'woovi-test-app',
  WOOVI_API_URL: 'https://api.woovi.com',
  WOOVI_CRON_SECRET: 'cron-test-secret',
  WOOVI_RECURRING_ENABLED: '1',
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
}
// The shared rail helpers read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => env[name] } }

const userId = '00000000-0000-4000-8000-000000021601'
const email = 'annual-switch@example.invalid'
const DAY_MS = 86_400_000
const MINUTE = 60_000

// The in-memory database of tests/double-charge-rails.test.ts (`memoryDb`), copied as it is so the
// kit file stays untouched.
const CONFLICT_KEYS: Record<string, string[]> = {
  billing_attempts: ['provider', 'attempt_key'],
  profiles: ['id'],
  asaas_checkout_sessions: ['checkout_id'],
}

/**
 * PostgREST as the billing code uses it, over tables in memory: filters, order, limit, upsert by
 * the conflict key and updates that change only the rows they match. `timeline` records the grant
 * next to the provider calls, so a test can tell which came first. The grant RPCs do what the SQL
 * does to the profile: one grant per payment, days added to the paid clock (a Pix Automático
 * installment raises it to its own period instead), the provider columns. The Pix claim writes the
 * attempt row woovi-checkout then works on.
 */
function memoryDb(seed: { profile?: Row; attempts?: Row[] } = {}) {
  const timeline: string[] = []
  const tables: Record<string, Row[]> = {
    profiles: [{ id: userId, paid: false, paid_until: null, patron_until: null, ...seed.profile }],
    billing_attempts: (seed.attempts ?? []).map((row) => ({ ...row })),
    asaas_checkout_sessions: [],
  }
  const grants = new Set<string>()
  /** Makes the next read or write of a table fail, like PostgREST answering an error. */
  const failing: { table?: string; op?: 'select' | 'upsert' | 'update' } = {}
  const rowsOf = (table: string) => (tables[table] ??= [])
  const profile = () => rowsOf('profiles').find((row) => row.id === userId)!
  /** A column, or a text key of a jsonb column (`context->>subscription`), as PostgREST takes it. */
  const cell = (row: Row, column: string) => {
    const [name, key] = column.split('->>')
    if (key === undefined) return row[name]
    const value = (row[name] as Row | null | undefined)?.[key]
    return value === undefined || value === null ? null : typeof value === 'string' ? value : JSON.stringify(value)
  }

  function from(table: string) {
    const filters: ((row: Row) => boolean)[] = []
    let sort: { column: string; ascending: boolean } | undefined
    let max = Number.POSITIVE_INFINITY
    let patch: Row | undefined
    const matching = () => {
      const found = rowsOf(table).filter((row) => filters.every((test) => test(row)))
      if (sort) {
        const { column, ascending } = sort
        found.sort((a, b) => String(a[column] ?? '').localeCompare(String(b[column] ?? '')) * (ascending ? 1 : -1))
      }
      return found.slice(0, max)
    }
    const failed = (op: 'select' | 'upsert' | 'update') => failing.table === table && failing.op === op
    const run = () => {
      if (patch) {
        if (failed('update')) return { data: null, error: { code: 'XX000', message: 'write failed' } }
        const hit = matching()
        hit.forEach((row) => Object.assign(row, patch))
        return { data: hit, error: null }
      }
      if (failed('select')) return { data: null, error: { code: 'XX000', message: 'read failed' } }
      return { data: matching(), error: null }
    }
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push((row) => cell(row, column) === value); return query },
      in: (column: string, values: readonly unknown[]) => { filters.push((row) => values.includes(row[column])); return query },
      is: (column: string, value: null) => { filters.push((row) => (cell(row, column) ?? null) === value); return query },
      // Only times are compared, and every row here holds them as ISO text.
      lte: (column: string, value: unknown) => { filters.push((row) => typeof row[column] === 'string' && String(row[column]) <= String(value)); return query },
      order: (column: string, options?: { ascending?: boolean }) => { sort = { column, ascending: options?.ascending !== false }; return query },
      limit: (count: number) => { max = count; return query },
      maybeSingle: async () => {
        const result = run()
        return { data: result.data?.[0] ?? null, error: result.error }
      },
      update: (row: Row) => { patch = row; return query },
      upsert: async (row: Row) => {
        if (failed('upsert')) return { error: { code: 'XX000', message: 'write failed' } }
        const keys = CONFLICT_KEYS[table] ?? ['id']
        const defined = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
        const existing = rowsOf(table).find((item) => keys.every((key) => item[key] === defined[key]))
        const now = new Date().toISOString()
        if (existing) Object.assign(existing, defined)
        else rowsOf(table).push({ created_at: now, updated_at: now, ...defined })
        return { error: null }
      },
      insert: async (row: Row) => { rowsOf(table).push({ ...row }); return { error: null } },
      then: (done: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => Promise.resolve(run()).then(done, fail),
    }
    return query
  }

  const extend = (clock: unknown, seconds: number) => {
    const from = Math.max(Date.now(), Date.parse(String(clock ?? '')) || 0)
    return new Date(from + seconds * 1000).toISOString()
  }
  const rpc = vi.fn(async (name: string, args: Row = {}): Promise<{ data: unknown; error: unknown }> => {
    if (name === 'grant_asaas_payment') {
      const key = `asaas:${args.p_payment_id}`
      if (grants.has(key)) return { data: false, error: null }
      grants.add(key)
      timeline.push(`grant ${args.p_payment_id}`)
      const patchOf = (args.p_profile_patch ?? {}) as Row
      const account = profile()
      Object.assign(account, {
        paid: true,
        paid_until: extend(account.paid_until, Number(args.p_access_seconds)),
        ...(args.p_tier === 'patron' ? { patron_until: extend(account.patron_until, Number(args.p_access_seconds)) } : {}),
        ...Object.fromEntries(Object.entries(patchOf).filter(([, value]) => value !== undefined && value !== null)),
      })
      return { data: true, error: null }
    }
    if (name === 'grant_billing_entitlement') {
      const key = `${args.p_provider}:${args.p_grant_key}`
      if (grants.has(key)) return { data: false, error: null }
      grants.add(key)
      timeline.push(`grant ${args.p_grant_key}`)
      const account = profile()
      const patchOf = (args.p_profile_patch ?? {}) as Row
      if (args.p_lifetime === true) {
        account.paid = true
        account.paid_until = brPlans.LIFETIME_UNTIL
        if (args.p_tier === 'patron') account.patron_until = brPlans.LIFETIME_UNTIL
      } else {
        // A Pix Automático installment names its period: the clock is the later of the two. Any
        // other payment adds its days after the ones already paid.
        const period = Date.parse(String(patchOf._membership_paid_until ?? ''))
        const grown = (clock: unknown) => Number.isFinite(period)
          ? new Date(Math.max(period, Date.parse(String(clock ?? '')) || 0)).toISOString()
          : extend(clock, Number(args.p_access_seconds))
        account.paid = true
        account.paid_until = grown(account.paid_until)
        if (args.p_tier === 'patron') account.patron_until = grown(account.patron_until)
      }
      for (const [column, value] of Object.entries(patchOf)) {
        if (!column.startsWith('_') && value !== undefined && value !== null) account[column] = value === 'true' ? true : value === 'false' ? false : value
      }
      return { data: true, error: null }
    }
    if (name === 'claim_woovi_checkout_attempt') {
      const key = String(args.p_attempt_key)
      const existing = rowsOf('billing_attempts').find((row) => row.provider === 'woovi' && row.attempt_key === key)
      if (existing) {
        existing.provider_status = 'CREATING'
        return { data: { claimed: true, amount: existing.amount }, error: null }
      }
      const plan = BR_CHECKOUT_PLANS[args.p_plan as keyof typeof BR_CHECKOUT_PLANS]
      const now = new Date().toISOString()
      rowsOf('billing_attempts').push({
        provider: 'woovi', attempt_key: key, user_id: args.p_user_id, email: args.p_email, checkout_id: args.p_correlation_id,
        plan: plan.key, tier: plan.tier, lifetime: plan.lifetime, amount: args.p_amount, status: 'started', provider_status: 'CREATING',
        created_at: now, updated_at: now,
      })
      return { data: { claimed: true, amount: args.p_amount }, error: null }
    }
    if (name === 'mark_woovi_subscription_canceled') {
      const account = profile()
      if (account.woovi_subscription_id === args.p_subscription_id) account.woovi_canceled = true
      return { data: true, error: null }
    }
    return { data: true, error: null }
  })
  const auth = { getUser: async () => ({ data: { user: { id: userId, email } } }) }
  const attempt = (provider: string, key: string) =>
    rowsOf('billing_attempts').find((row) => row.provider === provider && row.attempt_key === key)
  return { from, rpc, auth, tables, timeline, failing, profile, attempt, attempts: () => rowsOf('billing_attempts') }
}

type MemoryDb = ReturnType<typeof memoryDb>

const ANNUAL = BR_CHECKOUT_PLANS['card-annual']
const MONTHLY_CARD = BR_CHECKOUT_PLANS.card
const MONTHLY_PIX = BR_CHECKOUT_PLANS['pix-recurring']
/** The day the member opens the annual checkout, and the end of the period the monthly rail already paid. */
const T0 = Date.parse('2026-12-01T15:00:00.000Z')
const PAID_UNTIL = '2026-12-21T15:00:00.000Z'
const plusDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * DAY_MS).toISOString()
const writes = (calls: string[]) => calls.filter((call) => !call.startsWith('GET'))

/** The providers of tests/double-charge-providers.ts, with every call on the database timeline too. */
function providers(db: MemoryDb) {
  const provider = doubleChargeProviders((call) => db.timeline.push(call))
  const deps = { asaasApiKey: env.ASAAS_API_KEY, wooviAppId: env.WOOVI_APP_ID, wooviApiUrl: env.WOOVI_API_URL, fetchImpl: provider.fetchImpl }
  return { ...provider, deps }
}

/** A paid monthly card invoice as billing recorded it: what ties the subscription to the account. */
function monthlyCardRow(subscription: string, paymentId: string): Row {
  return {
    provider: 'asaas', attempt_key: `payment:${paymentId}`, user_id: userId, payment_id: paymentId, subscription_id: subscription,
    plan: MONTHLY_CARD.key, tier: MONTHLY_CARD.tier, status: 'approved', amount: MONTHLY_CARD.amount,
    created_at: '2026-11-16T12:00:00.000Z', updated_at: '2026-11-16T12:00:00.000Z',
  }
}

/** A paid Pix Automático installment as billing recorded it: what tells the plan the mandate bills. */
function monthlyInstallmentRow(mandate: string, number: number): Row {
  return {
    provider: 'woovi', attempt_key: `payment:inst_${mandate}_${number}`, user_id: userId, payment_id: `inst_${mandate}_${number}`,
    subscription_id: mandate, plan: MONTHLY_PIX.key, tier: MONTHLY_PIX.tier, status: 'approved', amount: MONTHLY_PIX.amount,
    created_at: '2026-11-18T12:00:00.000Z', updated_at: '2026-11-18T12:00:00.000Z',
  }
}

function quiet() {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
}

function checkoutHandler(db: MemoryDb) {
  return loadEdgeFunction('asaas-checkout', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/asaasPromoInvoice.ts': asaasPromoInvoice,
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/cardCheckouts.ts': cardCheckouts,
    '../_shared/checkoutEligibility.ts': checkoutEligibility,
    '../_shared/membership.ts': membership,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/promoCharges.ts': promoCharges,
  }, env)
}

function webhookHandler(db: MemoryDb) {
  return loadEdgeFunction('asaas-webhook', {
    '../_shared/errorLabel.ts': errorLabel,
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/billing.ts': billing,
    '../_shared/billingAudit.ts': billingAudit,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/membership.ts': membership,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/webhookSecret.ts': webhookSecret,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/referralBilling.ts': referralBilling,
  }, env)
}

/** woovi-reconcile with an empty Woovi queue, as the cron calls it every few minutes. */
function reconcileWorker(db: MemoryDb) {
  const worker = loadEdgeFunction('woovi-reconcile', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/discord.ts': discord,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/railReplacementRetry.ts': railReplacementRetry,
    '../_shared/promoCharges.ts': promoCharges,
    '../_shared/stripeMemberRail.ts': stripeMemberRail,
    '../_shared/woovi.ts': { ...woovi, wooviApiRequest: () => { throw new Error('unexpected Woovi call') } },
    '../_shared/wooviBilling.ts': wooviBilling,
    '../_shared/patronUpgrade.ts': patronUpgrade,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/wooviCron.ts': wooviCron,
  }, env)
  // The worker's own queue RPCs find nothing to do; the grant and the mandate mark keep their memory behaviour.
  const memory = db.rpc.getMockImplementation()!
  db.rpc.mockImplementation(async (name: string, args?: Row) =>
    name.startsWith('grant') || name === 'mark_woovi_subscription_canceled' ? memory(name, args) : { data: [], error: null })
  return () => worker(new Request('https://functions.example.invalid/woovi-reconcile', {
    method: 'POST', headers: { 'x-cron-secret': env.WOOVI_CRON_SECRET }, body: '{"limit":12}',
  }))
}

const webhook = (db: MemoryDb, event: string, payment: Row, id = `evt_${event}_${payment.id}`) =>
  webhookHandler(db)(new Request('https://example.invalid/asaas-webhook', {
    method: 'POST', headers: { 'asaas-access-token': env.ASAAS_WEBHOOK_TOKEN }, body: JSON.stringify({ id, event, payment }),
  }))

type Rail = 'card' | 'pix'

/**
 * A member who pays the membership every month on one rail, two monthly payments made, with
 * `paid_until` 20 days ahead. The card rail: subscription `sub_monthly`, whose next invoice Asaas
 * already generated (`pay_m_3`, PENDING). The Pix rail: the ACTIVE mandate `mandate_monthly`.
 * Every provider call goes through the global fetch, so the edge functions reach the fakes too;
 * `opened` keeps the body of every hosted checkout asaas-checkout asks Asaas for.
 */
function monthlyMember(rail: Rail) {
  const db = memoryDb({
    profile: rail === 'card'
      ? { paid: true, paid_until: PAID_UNTIL, asaas_customer_id: 'cus_test', asaas_subscription_id: 'sub_monthly', asaas_canceled: false }
      : { paid: true, paid_until: PAID_UNTIL, woovi_subscription_id: 'mandate_monthly', woovi_canceled: false },
    attempts: rail === 'card'
      ? [monthlyCardRow('sub_monthly', 'pay_m_1'), monthlyCardRow('sub_monthly', 'pay_m_2')]
      : [monthlyInstallmentRow('mandate_monthly', 1), monthlyInstallmentRow('mandate_monthly', 2)],
  })
  const provider = providers(db)
  if (rail === 'card') {
    provider.subscription('sub_monthly', { pay_m_1: 'RECEIVED', pay_m_2: 'RECEIVED', pay_m_3: 'PENDING' }, { nextDueDate: '2026-12-16' })
    for (const [id, dueDate] of [['pay_m_1', '2026-10-16'], ['pay_m_2', '2026-11-16'], ['pay_m_3', '2026-12-16']]) {
      provider.asaas.payments.get(id)!.dueDate = dueDate
    }
  } else {
    provider.mandates.set('mandate_monthly', 'ACTIVE')
  }
  const opened: Row[] = []
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    if (request.method === 'POST' && new URL(request.url).pathname === '/v3/checkouts') opened.push(await request.clone().json() as Row)
    return provider.fetchImpl(request)
  }) as typeof fetch)
  /** The member asks for the annual card plan, through the real asaas-checkout. */
  const openAnnual = async () => {
    const response = await checkoutHandler(db)(new Request('https://example.invalid/asaas-checkout', {
      method: 'POST', body: JSON.stringify({ plan: 'card-annual', origin: 'https://38zero.com.br' }),
    }))
    expect(response.status).toBe(200)
    return await response.json() as Row
  }
  /** The buyer pays the hosted checkout: Asaas creates the YEARLY subscription and charges R$90, and the webhook hears of it. */
  const payAnnual = async () => {
    const payment = provider.payCheckout('chk_1', 'sub_annual', 'pay_a_1', ANNUAL.amount)
    provider.asaas.subscriptions.get('sub_annual')!.cycle = 'YEARLY'
    const response = await webhook(db, 'PAYMENT_CONFIRMED', payment)
    expect(response.status).toBe(200)
    return payment
  }
  const grants = () => db.timeline.filter((entry) => entry.startsWith('grant '))
  /** Every provider call that names the monthly rail. */
  const oldRailCalls = () => provider.calls.filter((call) => call.includes(rail === 'card' ? 'sub_monthly' : 'mandate_monthly'))
  return { db, provider, opened, openAnnual, payAnnual, grants, oldRailCalls }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('card-annual is a plain card plan for the switch rules', () => {
  it('is sold as a plain plan that changes rail and ends a member rail, not as an offer plan that pauses rails', () => {
    // asaas-checkout records `context.replaces` only for a plain plan (not an offer plan), and the
    // first payment removes or cancels the rails of a plan that switches rail, not of one that pauses them.
    expect(brPlanFromRequest('card-annual')?.key).toBe('card-annual')
    expect(brOfferCardPlanFromRequest('card-annual')).toBeNull()
    expect(brPlanReplacesRails('card-annual')).toBe(false)
    expect(brPlanSwitchesRail(ANNUAL)).toBe(true)
    expect(brRailSwitchEnds(ANNUAL, 'member')).toBe(true)
    expect(ANNUAL).toMatchObject({ method: 'card', tier: 'member', amount: 90, accessDays: 370, asaasCycle: 'YEARLY', recurring: true })
    // The two monthly rails the offer is shown to bill the membership.
    expect(MONTHLY_CARD).toMatchObject({ method: 'card', tier: 'member', amount: 10, asaasCycle: 'MONTHLY' })
    expect(MONTHLY_PIX).toMatchObject({ method: 'pix', tier: 'member', amount: 10 })
  })
})

describe('a monthly card member switches to the annual card plan', () => {
  it('opens the annual checkout naming the monthly subscription, and stops nothing yet', async () => {
    quiet()
    const { db, provider, opened, openAnnual } = monthlyMember('card')

    expect(await openAnnual()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_1' })

    expect(db.attempt('asaas', 'checkout:chk_1')).toMatchObject({
      user_id: userId, plan: 'card-annual', status: 'started', amount: 90, context: { replaces: { asaas: 'sub_monthly' } },
    })
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({
      chargeTypes: ['RECURRENT'], billingTypes: ['CREDIT_CARD'], items: [expect.objectContaining({ value: 90 })],
      subscription: { cycle: 'YEARLY', nextDueDate: '2026-12-01' },
    })
    // Opening a checkout ends nothing: the monthly subscription and its next invoice are as they were.
    expect(provider.calls).toEqual(['POST /v3/checkouts'])
    expect(provider.asaas.subscriptions.get('sub_monthly')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.asaas.payments.get('pay_m_3')).toMatchObject({ status: 'PENDING', deleted: false })
    expect(db.profile()).toMatchObject({ paid_until: PAID_UNTIL, asaas_subscription_id: 'sub_monthly' })
  })

  it('grants the annual once on top of the paid period, then removes the monthly subscription and its pending invoice', async () => {
    quiet()
    const { db, provider, openAnnual, payAnnual, grants } = monthlyMember('card')
    await openAnnual()
    const before = db.profile().paid_until as string

    await payAnnual()

    // One grant, and its 370 days start where the paid period ends: no paid day is lost.
    expect(grants()).toEqual(['grant pay_a_1'])
    expect(db.profile()).toMatchObject({
      paid: true, paid_until: plusDays(before, 370), asaas_subscription_id: 'sub_annual', asaas_canceled: false,
    })
    expect(db.attempt('asaas', 'payment:pay_a_1')).toMatchObject({
      status: 'approved', plan: 'card-annual', tier: 'member', amount: 90, subscription_id: 'sub_annual',
    })
    // The monthly subscription is removed at Asaas, after the grant, with the invoice nobody paid:
    // nothing is left that could charge R$10 again. The paid invoices stay.
    expect(db.timeline.indexOf('grant pay_a_1')).toBeGreaterThanOrEqual(0)
    expect(db.timeline.indexOf('grant pay_a_1')).toBeLessThan(db.timeline.indexOf('DELETE /v3/subscriptions/sub_monthly'))
    expect(provider.asaas.subscriptions.get('sub_monthly')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_m_3')?.deleted).toBe(true)
    expect([...provider.asaas.payments.values()].filter((invoice) => invoice.subscription === 'sub_monthly' && invoice.deleted !== true)
      .map((invoice) => [invoice.id, invoice.status])).toEqual([['pay_m_1', 'RECEIVED'], ['pay_m_2', 'RECEIVED']])
    // The annual subscription is untouched, and nothing else was written at any provider.
    expect(provider.asaas.subscriptions.get('sub_annual')).toMatchObject({ status: 'ACTIVE', deleted: false, cycle: 'YEARLY', value: 90 })
    expect(provider.calls.some((call) => call.includes('sub_annual') && !call.startsWith('GET'))).toBe(false)
    expect(writes(provider.calls)).toEqual(['POST /v3/checkouts', 'DELETE /v3/subscriptions/sub_monthly'])
    // One row tells the removal.
    const replaced = db.attempts().filter((row) => row.event_type === CARD_REPLACED_EVENT)
    expect(replaced).toEqual([expect.objectContaining({
      provider: 'asaas', attempt_key: 'subscription:sub_monthly:replaced', user_id: userId, status: 'canceled',
      provider_status: 'DELETED', error: null, context: { removed: 'sub_monthly', replacedBy: 'sub_annual', plan: 'card-annual' },
    })])
    expect(db.attempts().some((row) => row.event_type === MANDATE_REPLACED_EVENT)).toBe(false)
  })

  it('grants nothing more and asks no provider anything when the same payment is told again', async () => {
    quiet()
    const { db, provider, openAnnual, payAnnual, grants, oldRailCalls } = monthlyMember('card')
    await openAnnual()
    const payment = await payAnnual()
    const until = db.profile().paid_until
    const written = writes(provider.calls).length
    const asked = oldRailCalls().length

    // The same webhook delivered again, then the PAYMENT_RECEIVED of the same charge weeks later.
    expect((await webhook(db, 'PAYMENT_CONFIRMED', payment)).status).toBe(200)
    vi.setSystemTime(T0 + 30 * DAY_MS)
    expect((await webhook(db, 'PAYMENT_RECEIVED', { ...payment, status: 'RECEIVED' })).status).toBe(200)

    expect(grants()).toEqual(['grant pay_a_1'])
    expect(db.profile().paid_until).toBe(until)
    expect(writes(provider.calls).length).toBe(written)
    expect(oldRailCalls().length).toBe(asked)
    expect(db.attempts().filter((row) => row.event_type === CARD_REPLACED_EVENT)).toHaveLength(1)
  })

  it('keeps the annual access when Asaas refuses the removal, and the scheduled worker removes the monthly subscription later', async () => {
    quiet()
    const { db, provider, openAnnual, payAnnual, grants } = monthlyMember('card')
    await openAnnual()
    const before = db.profile().paid_until as string
    provider.asaas.refuse.remove = true

    await payAnnual()

    expect(grants()).toEqual(['grant pay_a_1'])
    expect(db.profile()).toMatchObject({ paid: true, paid_until: plusDays(before, 370), asaas_subscription_id: 'sub_annual' })
    expect(provider.asaas.subscriptions.get('sub_monthly')?.deleted).toBe(false)
    expect(db.attempt('asaas', cardReplacementKey('sub_monthly'))).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, event_type: CARD_REPLACED_EVENT,
      context: expect.objectContaining({ removed: 'sub_monthly', replacedBy: 'sub_annual', plan: 'card-annual' }),
    })

    // The cron runs woovi-reconcile: while Asaas is still down the row waits, then the removal goes through.
    const tick = reconcileWorker(db)
    vi.setSystemTime(T0 + 6 * MINUTE)
    const down = await tick()
    expect(down.status).toBe(200)
    expect(await down.json()).toMatchObject({ ok: true, cardSubscriptionsRemoved: 0 })
    expect(provider.asaas.subscriptions.get('sub_monthly')?.deleted).toBe(false)

    provider.asaas.refuse.remove = false
    vi.setSystemTime(T0 + 20 * MINUTE)
    const up = await tick()
    expect(up.status).toBe(200)
    expect(await up.json()).toMatchObject({ ok: true, cardSubscriptionsRemoved: 1, cardRemovalsLeft: 0 })
    expect(provider.asaas.subscriptions.get('sub_monthly')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_m_3')?.deleted).toBe(true)
    expect(provider.asaas.subscriptions.get('sub_annual')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.attempt('asaas', cardReplacementKey('sub_monthly'))).toMatchObject({ status: 'canceled', provider_status: 'DELETED', error: null })
    // Only the provider step ran again: no second grant, the paid clock as it was.
    expect(grants()).toEqual(['grant pay_a_1'])
    expect(db.profile().paid_until).toBe(plusDays(before, 370))

    // Done: the next rounds ask Asaas nothing.
    const written = writes(provider.calls).length
    vi.setSystemTime(T0 + DAY_MS)
    expect((await tick()).status).toBe(200)
    expect(writes(provider.calls).length).toBe(written)
  })

  it('renews the annual subscription a year later without touching the monthly rail again', async () => {
    quiet()
    const { db, provider, openAnnual, payAnnual, grants, oldRailCalls } = monthlyMember('card')
    await openAnnual()
    await payAnnual()
    const until = db.profile().paid_until as string
    const written = writes(provider.calls).length
    const asked = oldRailCalls().length

    // A year later Asaas charges the second annual invoice of the subscription.
    vi.setSystemTime(Date.parse('2027-12-01T10:00:00.000Z'))
    const renewal = {
      id: 'pay_a_2', subscription: 'sub_annual', checkoutSession: 'chk_1', customer: 'cus_test', billingType: 'CREDIT_CARD',
      value: 90, status: 'CONFIRMED', dueDate: '2027-12-01', confirmedDate: '2027-12-01', deleted: false,
    }
    provider.asaas.payments.set('pay_a_2', { ...renewal })
    expect((await webhook(db, 'PAYMENT_CONFIRMED', renewal)).status).toBe(200)

    expect(grants()).toEqual(['grant pay_a_1', 'grant pay_a_2'])
    expect(db.profile()).toMatchObject({ paid_until: plusDays(until, 370), asaas_subscription_id: 'sub_annual' })
    expect(db.attempt('asaas', 'payment:pay_a_2')).toMatchObject({ status: 'approved', plan: 'card-annual', subscription_id: 'sub_annual' })
    expect(writes(provider.calls).length).toBe(written)
    expect(oldRailCalls().length).toBe(asked)
    expect(db.attempts().filter((row) => row.event_type === CARD_REPLACED_EVENT)).toHaveLength(1)
  })
})

describe('a monthly Pix Automático member switches to the annual card plan', () => {
  const CANCEL = 'PUT /api/v1/subscriptions/mandate_monthly/cancel'

  it('opens the annual checkout naming the mandate, and stops nothing yet', async () => {
    quiet()
    const { db, provider, opened, openAnnual } = monthlyMember('pix')

    expect(await openAnnual()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_1' })

    expect(db.attempt('asaas', 'checkout:chk_1')).toMatchObject({
      user_id: userId, plan: 'card-annual', status: 'started', amount: 90, context: { replaces: { woovi: 'mandate_monthly' } },
    })
    expect(opened[0]).toMatchObject({ subscription: { cycle: 'YEARLY', nextDueDate: '2026-12-01' } })
    expect(provider.calls).toEqual(['POST /v3/checkouts'])
    expect(provider.mandates.get('mandate_monthly')).toBe('ACTIVE')
    expect(db.profile()).toMatchObject({ paid_until: PAID_UNTIL, woovi_canceled: false })
  })

  it('does not name a mandate the member already cancelled', async () => {
    quiet()
    const { db, openAnnual } = monthlyMember('pix')
    db.profile().woovi_canceled = true
    await openAnnual()
    expect(db.attempt('asaas', 'checkout:chk_1')).not.toHaveProperty('context')
  })

  it('grants the annual once on top of the paid period, then cancels the mandate at Woovi', async () => {
    quiet()
    const { db, provider, openAnnual, payAnnual, grants } = monthlyMember('pix')
    await openAnnual()
    const before = db.profile().paid_until as string

    await payAnnual()

    expect(grants()).toEqual(['grant pay_a_1'])
    expect(db.profile()).toMatchObject({
      paid: true, paid_until: plusDays(before, 370), asaas_subscription_id: 'sub_annual', asaas_canceled: false,
      woovi_subscription_id: 'mandate_monthly', woovi_canceled: true,
    })
    // Cancelled at Woovi after the grant; the annual subscription is untouched, nothing else was written.
    expect(provider.mandates.get('mandate_monthly')).toBe('CANCELED')
    expect(db.timeline.indexOf('grant pay_a_1')).toBeGreaterThanOrEqual(0)
    expect(db.timeline.indexOf('grant pay_a_1')).toBeLessThan(db.timeline.indexOf(CANCEL))
    expect(writes(provider.calls)).toEqual(['POST /v3/checkouts', CANCEL])
    expect(provider.asaas.subscriptions.get('sub_annual')).toMatchObject({ status: 'ACTIVE', deleted: false, cycle: 'YEARLY', value: 90 })
    // The mandate's own cancel row, and the step row of the replacement.
    expect(db.attempt('woovi', 'subscription:mandate_monthly:cancel')).toMatchObject({
      user_id: userId, status: 'canceled', provider_status: 'CANCELED', event_type: 'CANCEL_REPLACED',
      context: { removed: 'mandate_monthly', replacedBy: 'sub_annual', plan: 'card-annual' },
    })
    expect(db.attempts().filter((row) => row.event_type === MANDATE_REPLACED_EVENT)).toEqual([expect.objectContaining({
      provider: 'woovi', attempt_key: mandateReplacementKey('mandate_monthly'), user_id: userId, status: 'ignored',
      provider_status: RAIL_STEP_DONE, error: null, context: { removed: 'mandate_monthly', replacedBy: 'sub_annual', plan: 'card-annual' },
    })])
    expect(db.attempts().some((row) => row.event_type === CARD_REPLACED_EVENT)).toBe(false)
  })

  it('grants nothing more and asks no provider anything when the same payment is told again', async () => {
    quiet()
    const { db, provider, openAnnual, payAnnual, grants, oldRailCalls } = monthlyMember('pix')
    await openAnnual()
    const payment = await payAnnual()
    const until = db.profile().paid_until
    const written = writes(provider.calls).length

    expect((await webhook(db, 'PAYMENT_CONFIRMED', payment)).status).toBe(200)
    vi.setSystemTime(T0 + 30 * DAY_MS)
    expect((await webhook(db, 'PAYMENT_RECEIVED', { ...payment, status: 'RECEIVED' })).status).toBe(200)

    expect(grants()).toEqual(['grant pay_a_1'])
    expect(db.profile().paid_until).toBe(until)
    expect(writes(provider.calls).length).toBe(written)
    expect(oldRailCalls()).toEqual([CANCEL])
  })

  it('keeps the annual access when Woovi refuses the cancel, and the scheduled worker cancels the mandate later', async () => {
    quiet()
    const { db, provider, openAnnual, payAnnual, grants } = monthlyMember('pix')
    await openAnnual()
    const before = db.profile().paid_until as string
    provider.quirks.mandateCancelRefused = true

    await payAnnual()

    expect(grants()).toEqual(['grant pay_a_1'])
    expect(db.profile()).toMatchObject({ paid: true, paid_until: plusDays(before, 370), asaas_subscription_id: 'sub_annual', woovi_canceled: false })
    expect(provider.mandates.get('mandate_monthly')).toBe('ACTIVE')
    expect(db.attempt('woovi', mandateReplacementKey('mandate_monthly'))).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, event_type: MANDATE_REPLACED_EVENT,
      context: expect.objectContaining({ removed: 'mandate_monthly', replacedBy: 'sub_annual', plan: 'card-annual' }),
    })

    const tick = reconcileWorker(db)
    vi.setSystemTime(T0 + 6 * MINUTE)
    const down = await tick()
    expect(down.status).toBe(200)
    expect(await down.json()).toMatchObject({ ok: true, pixMandatesCanceled: 0 })
    expect(provider.mandates.get('mandate_monthly')).toBe('ACTIVE')

    provider.quirks.mandateCancelRefused = false
    vi.setSystemTime(T0 + 20 * MINUTE)
    const up = await tick()
    expect(up.status).toBe(200)
    expect(await up.json()).toMatchObject({ ok: true, pixMandatesCanceled: 1, mandateCancelsLeft: 0 })
    expect(provider.mandates.get('mandate_monthly')).toBe('CANCELED')
    expect(db.attempt('woovi', mandateReplacementKey('mandate_monthly'))).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
    expect(db.profile()).toMatchObject({ woovi_canceled: true, asaas_subscription_id: 'sub_annual', paid_until: plusDays(before, 370) })
    expect(grants()).toEqual(['grant pay_a_1'])

    const written = writes(provider.calls).length
    vi.setSystemTime(T0 + DAY_MS)
    expect((await tick()).status).toBe(200)
    expect(writes(provider.calls).length).toBe(written)
  })

  it('renews the annual subscription a year later without asking Woovi anything', async () => {
    quiet()
    const { db, provider, openAnnual, payAnnual, grants, oldRailCalls } = monthlyMember('pix')
    await openAnnual()
    await payAnnual()
    const until = db.profile().paid_until as string
    const written = writes(provider.calls).length

    vi.setSystemTime(Date.parse('2027-12-01T10:00:00.000Z'))
    const renewal = {
      id: 'pay_a_2', subscription: 'sub_annual', checkoutSession: 'chk_1', customer: 'cus_test', billingType: 'CREDIT_CARD',
      value: 90, status: 'CONFIRMED', dueDate: '2027-12-01', confirmedDate: '2027-12-01', deleted: false,
    }
    provider.asaas.payments.set('pay_a_2', { ...renewal })
    expect((await webhook(db, 'PAYMENT_CONFIRMED', renewal)).status).toBe(200)

    expect(grants()).toEqual(['grant pay_a_1', 'grant pay_a_2'])
    expect(db.profile().paid_until).toBe(plusDays(until, 370))
    expect(writes(provider.calls).length).toBe(written)
    expect(oldRailCalls()).toEqual([CANCEL])
  })
})

// Where the first annual charge falls. A plain card plan bought by an account with paid time starts its
// subscription on the day the paid period ends (the "reactivation" rule of asaas-checkout), so a player
// who cancelled and subscribes again is not charged twice. A member who moves to the annual plan still
// has a rail that charges, and that rail is ended only by the first annual payment: a monthly rail
// falls due a few days BEFORE `paid_until` (each R$10 payment grants 33 days for a cycle of about 30),
// so a deferred annual would let it charge once more. asaas-checkout charges such a switch today; the
// annual's 370 days still start where the paid period ends.
describe('where the first annual charge falls', () => {
  it('charges the annual today when it takes the place of a monthly rail that still charges, so no monthly charge comes after it', async () => {
    quiet()
    const { db, provider, opened, openAnnual, grants } = monthlyMember('card')
    await openAnnual()
    expect(opened[0]).toMatchObject({ subscription: { cycle: 'YEARLY', nextDueDate: '2026-12-01' } })

    // The buyer pays today: the monthly invoice due on 16/12 is removed before it can charge.
    const annual = provider.payCheckout('chk_1', 'sub_annual', 'pay_a_1', ANNUAL.amount)
    expect((await webhook(db, 'PAYMENT_CONFIRMED', annual)).status).toBe(200)
    expect(grants()).toEqual(['grant pay_a_1'])
    expect(db.profile()).toMatchObject({ paid_until: plusDays(PAID_UNTIL, 370), asaas_subscription_id: 'sub_annual' })
    expect(provider.asaas.subscriptions.get('sub_monthly')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_m_3')).toMatchObject({ status: 'PENDING', deleted: true })

    // 16/12 comes: nothing of the monthly rail is left to charge.
    vi.setSystemTime(Date.parse('2026-12-16T10:00:00.000Z'))
    expect([...provider.asaas.payments.values()].filter((payment) =>
      payment.subscription === 'sub_monthly' && payment.status === 'PENDING' && payment.deleted !== true)).toEqual([])
    expect(grants()).toEqual(['grant pay_a_1'])
  })

  it('charges the annual today over a live PIX Automático mandate too', async () => {
    quiet()
    const { opened, openAnnual } = monthlyMember('pix')
    await openAnnual()
    expect(opened[0]).toMatchObject({ subscription: { cycle: 'YEARLY', nextDueDate: '2026-12-01' } })
  })

  it('keeps the start on the end of the paid period when the card subscription was cancelled (nothing charges in between)', async () => {
    quiet()
    const { db, opened, openAnnual } = monthlyMember('card')
    db.profile().asaas_canceled = true
    await openAnnual()
    expect(opened[0]).toMatchObject({ subscription: { cycle: 'YEARLY', nextDueDate: '2026-12-21' } })
  })

  it('keeps the start on the end of the paid period when the mandate was cancelled', async () => {
    quiet()
    const { db, opened, openAnnual } = monthlyMember('pix')
    db.profile().woovi_canceled = true
    await openAnnual()
    expect(opened[0]).toMatchObject({ subscription: { cycle: 'YEARLY', nextDueDate: '2026-12-21' } })
  })

  it('keeps the start on the end of the paid period for a Patron buying a Membro plan (it never ends a rail that bills Patrono)', async () => {
    quiet()
    const { db, opened, openAnnual } = monthlyMember('card')
    db.profile().patron_until = PAID_UNTIL
    await openAnnual()
    expect(opened[0]).toMatchObject({ subscription: { cycle: 'YEARLY', nextDueDate: '2026-12-21' } })
  })
})
