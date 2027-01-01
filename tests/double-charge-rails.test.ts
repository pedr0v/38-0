// Two ways an account ended up paying twice (the double-charge list of 18/11/2026):
//
// 1. A lifetime purchase left the card subscription or the Pix Automático mandate running. The
//    lifetime plans now replace the rails, like the annual plans (`BR_RAIL_REPLACING_PLAN_KEYS`,
//    SQL `membership_plan_replaces_rails`, 0196).
// 2. A second purchase by card created a second subscription and the first one kept charging. The
//    checkout now records the card subscription the account holds, and the first payment of the
//    new one removes it at Asaas (`replaceCardSubscription`).
//
// Two rules on top of those (review of the first round):
//
// 3. The lifetime Membro plan ends only the rails that bill the membership. A rail that bills
//    Patrono keeps running and the account stays a Patron (`brPlanKeepsRail`); the lifetime Patrono
//    ends every rail.
// 4. One open card checkout per account (`_shared/cardCheckouts.ts`): two open at once would name
//    the same earlier subscription, and with both paid the two new ones would keep charging. So
//    asaas-checkout cancels the one still open before it opens another.
//
// And the change of rail (the caveat the review of those left open):
//
// 5. No rail left charging for what a new one covers, across the two providers. The first payment
//    of a plain card subscription cancels the Pix Automático mandate the account paid on, and the
//    first installment of a mandate removes the card subscription it paid on, when the new plan
//    covers what that rail bills (`brPlanSwitchesRail`, `brRailSwitchEnds`): the same tier, and
//    the member rail under a new Patrono plan (Patrono includes the membership, and there is no
//    paid upgrade any more). Never the other way round: a member plan leaves a Patrono rail running.
//
// The real entrypoints and payment code run here: asaas-checkout, woovi-checkout, asaas-webhook,
// woovi-reconcile, applyAsaasPayment and processWooviPayment. Only the database (an in-memory PostgREST) and the provider HTTP are
// fakes. The same flows run against the real SQL in tests/deno/doubleChargeBillingDb.ts.
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasPromoInvoice from '../supabase/functions/_shared/asaasPromoInvoice'
import * as asaasCanceledCharges from '../supabase/functions/_shared/asaasCanceledCharges'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as cardCheckouts from '../supabase/functions/_shared/cardCheckouts'
import * as checkoutEligibility from '../supabase/functions/_shared/checkoutEligibility'
import * as discord from '../supabase/functions/_shared/discord'
import * as doubleCharge from '../supabase/functions/_shared/doubleCharge'
import * as membership from '../supabase/functions/_shared/membership'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as patronUpgrade from '../supabase/functions/_shared/patronUpgrade'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as referralBilling from '../supabase/functions/_shared/referralBilling'
import * as roomGift from '../supabase/functions/_shared/roomGift'
import * as stripeMemberRail from '../supabase/functions/_shared/stripeMemberRail'
import * as trialCheckoutRecovery from '../supabase/functions/_shared/trialCheckoutRecovery'
import * as trialRestart from '../supabase/functions/_shared/trialRestart'
import * as trialCheckoutReport from '../supabase/functions/_shared/trialCheckoutReport'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import * as woovi from '../supabase/functions/_shared/woovi'
import * as wooviBilling from '../supabase/functions/_shared/wooviBilling'
import * as wooviCron from '../supabase/functions/_shared/wooviCron'
import { doubleChargeProviders } from './double-charge-providers'
import { loadEdgeFunction } from './edge-function'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

const { applyAsaasPayment } = asaasPayments
const { BR_CHECKOUT_PLANS, BR_RAIL_REPLACING_PLAN_KEYS, brPlanKeepsRail, brPlanReplacesRails, brPlanSwitchesRail, brRailSwitchEnds } = brPlans
const { CARD_CHECKOUT_PENDING, CARD_DUPLICATE, CARD_SUPERSEDED } = cardCheckouts
const {
  cardEndsWithMandate, cardReplacementKey, mandateReplacementKey, replaceCardSubscription, replaceMembershipRails, replacePixMandate,
  CARD_REPLACED_EVENT, MANDATE_REPLACED_EVENT, RAIL_STEP_CLOSED, RAIL_STEP_DONE, RAIL_STEP_FAILED,
} = membershipRails
const { retryCardReplacements, retryMandateReplacements } = railReplacementRetry
const { processWooviPayment } = wooviBilling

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

const root = resolve(__dirname, '..')
const userId = '00000000-0000-4000-8000-000000019601'
const otherUser = '00000000-0000-4000-8000-000000019602'
const email = 'double@example.invalid'
const DAY_MS = 86_400_000

/** One calendar month after a clock, its 3 days of grace counted once, as the grant does it. */
const monthAfter = (clock: number) => {
  const paid = new Date(clock - 3 * DAY_MS)
  const day = paid.getUTCDate()
  paid.setUTCDate(1)
  paid.setUTCMonth(paid.getUTCMonth() + 1)
  paid.setUTCDate(Math.min(day, new Date(Date.UTC(paid.getUTCFullYear(), paid.getUTCMonth() + 1, 0)).getUTCDate()))
  return paid.getTime() + 3 * DAY_MS
}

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
      upsert: async (row: Row, options?: { ignoreDuplicates?: boolean }) => {
        if (failed('upsert')) return { error: { code: 'XX000', message: 'write failed' } }
        const keys = CONFLICT_KEYS[table] ?? ['id']
        const defined = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
        const existing = rowsOf(table).find((item) => keys.every((key) => item[key] === defined[key]))
        const now = new Date().toISOString()
        if (existing && options?.ignoreDuplicates) return { error: null }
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
        // A Pix Automático installment names its period: the clock is the later of the two, and one
        // month after the days paid on the card this installment ends (0278). Any other payment adds
        // its days after the ones already paid.
        const period = Date.parse(String(patchOf._membership_paid_until ?? ''))
        const endsCard = !!patchOf._asaas_replaces && patchOf._asaas_replaces === account.asaas_subscription_id
        const grown = (clock: unknown) => {
          if (!Number.isFinite(period)) return extend(clock, Number(args.p_access_seconds))
          const end = Date.parse(String(clock ?? '')) || 0
          return new Date(Math.max(period, endsCard && end > Date.now() ? monthAfter(end) : end)).toISOString()
        }
        account.paid = true
        account.paid_until = grown(account.paid_until)
        if (args.p_tier === 'patron') account.patron_until = grown(account.patron_until)
      }
      // One mandate on the profile (0188, 0224): a running mandate keeps its place against another
      // one, unless a Patrono installment names it as the member mandate it takes the place of.
      const running = typeof account.woovi_subscription_id === 'string' && account.woovi_canceled !== true
      const keepsMandate = running && typeof patchOf.woovi_subscription_id === 'string'
        && patchOf.woovi_subscription_id !== account.woovi_subscription_id
        && !(args.p_tier === 'patron' && patchOf._woovi_replaces === account.woovi_subscription_id)
      for (const [column, value] of Object.entries(patchOf)) {
        if (keepsMandate && (column === 'woovi_subscription_id' || column === 'woovi_canceled')) continue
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

/** The providers of tests/double-charge-providers.ts, with every call on the database timeline too. */
function providers(db: MemoryDb) {
  const provider = doubleChargeProviders((call) => db.timeline.push(call))
  const deps = { asaasApiKey: env.ASAAS_API_KEY, wooviAppId: env.WOOVI_APP_ID, wooviApiUrl: env.WOOVI_API_URL, fetchImpl: provider.fetchImpl }
  return { ...provider, deps }
}

/** What Asaas sends in `payment` once a card charge is confirmed. */
function cardPayment(id: string, subscription: string, checkoutSession: string, value = 10): Row {
  const today = new Date().toISOString().slice(0, 10)
  return {
    id, value, subscription, checkoutSession, customer: 'cus_new', status: 'CONFIRMED', billingType: 'CREDIT_CARD',
    dueDate: today, confirmedDate: today,
  }
}

/** A paid row of a subscription: what ties that subscription to the account in billing. */
function paidRow(subscription: string, paymentId: string, plan = 'card', owner = userId): Row {
  return {
    provider: 'asaas', attempt_key: `payment:${paymentId}`, user_id: owner, payment_id: paymentId,
    subscription_id: subscription, plan, tier: BR_CHECKOUT_PLANS[plan as keyof typeof BR_CHECKOUT_PLANS].tier,
    status: 'approved', amount: 10, created_at: '2026-10-05T15:00:00.000Z', updated_at: '2026-10-05T15:00:00.000Z',
  }
}

/** The checkout attempt as asaas-checkout leaves it, naming the subscription the account held. */
function checkoutRow(checkoutId: string, plan: string, previous?: string): Row {
  return {
    provider: 'asaas', attempt_key: `checkout:${checkoutId}`, user_id: userId, checkout_id: checkoutId, plan,
    status: 'started', created_at: '2026-11-18T12:00:00.000Z', updated_at: '2026-11-18T12:00:00.000Z',
    ...(previous ? { context: { replaces: { asaas: previous } } } : {}),
  }
}

function quiet() {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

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

const openCheckout = (db: MemoryDb, plan: string) => checkoutHandler(db)(new Request('https://example.invalid/asaas-checkout', {
  method: 'POST', body: JSON.stringify({ plan, origin: 'https://38zero.com.br' }),
}))

const webhook = (db: MemoryDb, event: string, payment: Row, id = `evt_${event}_${payment.id}`) =>
  webhookHandler(db)(new Request('https://example.invalid/asaas-webhook', {
    method: 'POST', headers: { 'asaas-access-token': env.ASAAS_WEBHOOK_TOKEN }, body: JSON.stringify({ id, event, payment }),
  }))

/** The body of a SQL function as its newest migration defines it. */
function newestSqlFunction(fn: string): string {
  const marker = `create or replace function public.${fn}(`
  const read = (name: string) => readFileSync(resolve(root, 'supabase/migrations', name), 'utf8')
  const sql = readdirSync(resolve(root, 'supabase/migrations')).filter((name) => name.endsWith('.sql')).sort()
    .map(read).filter((text) => text.includes(marker)).at(-1)
  if (!sql) throw new Error(`no migration defines ${fn}`)
  const start = sql.indexOf(marker)
  return sql.slice(start, sql.indexOf('$$;', sql.indexOf('as $$', start)))
}

// ─── 1. A lifetime purchase ends the recurring rail ───

const correlation = `${userId}:00000000-0000-4000-8000-0000000000c1`
const lifetimePaid = (cents: number, globalID = 'charge_lifetime'): Row => ({
  event: 'OPENPIX:CHARGE_COMPLETED',
  charge: { status: 'COMPLETED', value: cents, correlationID: correlation, globalID, paidAt: new Date().toISOString() },
})
/** The Pix claim of a lifetime plan, with the rails SQL recorded on it. */
const claim = (plan: 'lifetime-member' | 'lifetime-patron', replaces?: Row): Row => ({
  provider: 'woovi', attempt_key: `attempt:${correlation}`, user_id: userId, email, checkout_id: correlation,
  plan, tier: BR_CHECKOUT_PLANS[plan].tier, lifetime: true, amount: BR_CHECKOUT_PLANS[plan].amount, status: 'started',
  ...(replaces ? { context: { replaces } } : {}),
})

describe('a lifetime purchase ends the rail the account pays on', () => {
  it('lists both lifetime plans among the plans that replace the rails, in TypeScript and in SQL', () => {
    expect(brPlanReplacesRails('lifetime-member')).toBe(true)
    expect(brPlanReplacesRails('lifetime-patron')).toBe(true)
    const sql = new Set([...newestSqlFunction('membership_plan_replaces_rails').matchAll(/'([a-z0-9-]+)'/g)].map((match) => match[1]))
    expect([...sql].sort()).toEqual([...BR_RAIL_REPLACING_PLAN_KEYS].sort())
    // The Pix claim records the rails of every plan that function names, and the payment reads them.
    const claimSql = newestSqlFunction('claim_woovi_checkout_attempt')
    expect(claimSql).toContain('if public.membership_plan_replaces_rails(v_plan.plan) then')
    expect(claimSql).toContain("jsonb_build_object('replaces', v_rails)")
    // The one-month Pix upgrade and every plain plan leave the rails alone.
    for (const key of ['card', 'pix', 'pix-recurring', 'card-annual', 'pix-annual', 'patron-card', 'patron-pix',
      'patron-upgrade-pix', 'black-2026-patron-upgrade-pix', 'gift-pix']) {
      expect(brPlanReplacesRails(key), key).toBe(false)
    }
  })

  it.each([
    ['lifetime-member', 9000],
    ['lifetime-patron', 27000],
  ] as const)('pauses the card subscription and cancels the Pix mandate once %s is paid, after the grant', async (plan, cents) => {
    quiet()
    const db = memoryDb({
      profile: { paid: true, paid_until: new Date(Date.now() + 12 * DAY_MS).toISOString(), asaas_subscription_id: 'sub_card', asaas_canceled: false,
        woovi_subscription_id: 'mandate_pix', woovi_canceled: false },
      attempts: [claim(plan, { asaas: 'sub_card', woovi: 'mandate_pix' })],
    })
    const provider = providers(db)
    provider.subscription('sub_card', { pay_paid: 'RECEIVED', pay_next: 'PENDING' })

    const result = await processWooviPayment(db as never, lifetimePaid(cents), { railDeps: provider.deps })

    expect(result).toMatchObject({ state: 'paid', lifetime: true, tier: BR_CHECKOUT_PLANS[plan].tier })
    expect(db.profile()).toMatchObject({ paid: true, paid_until: brPlans.LIFETIME_UNTIL, asaas_canceled: true, woovi_canceled: true })
    // The card subscription stops charging (the pause the player's own cancel uses), the charge it
    // had already generated is gone, and the one it was paid stays.
    expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ status: 'INACTIVE', deleted: false })
    expect(provider.asaas.payments.get('pay_next')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_paid')).toMatchObject({ status: 'RECEIVED', deleted: false })
    expect(provider.calls).toContain('PUT /api/v1/subscriptions/mandate_pix/cancel')
    expect(db.attempt('woovi', 'subscription:mandate_pix:cancel')).toMatchObject({ status: 'canceled', event_type: 'CANCEL_REPLACED' })
    // Access first: no provider is asked to stop anything before the grant landed.
    expect(db.timeline[0]).toBe('grant charge:charge_lifetime')

    // The same payment again (status poll, reconcile): no second grant, nothing stopped twice.
    const before = provider.calls.filter((call) => !call.startsWith('GET')).length
    await expect(processWooviPayment(db as never, lifetimePaid(cents), { railDeps: provider.deps })).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.calls.filter((call) => !call.startsWith('GET')).length).toBe(before)
  })

  it('asks no provider anything when the account paid on no recurring rail', async () => {
    quiet()
    const db = memoryDb({ attempts: [claim('lifetime-member')] })
    const provider = providers(db)
    await expect(processWooviPayment(db as never, lifetimePaid(9000), { railDeps: provider.deps })).resolves.toMatchObject({ state: 'paid', lifetime: true })
    expect(provider.calls).toEqual([])
  })

  it('keeps the lifetime access and leaves evidence when a provider refuses to stop the rail', async () => {
    quiet()
    const db = memoryDb({
      profile: { asaas_subscription_id: 'sub_card', asaas_canceled: false },
      attempts: [claim('lifetime-member', { asaas: 'sub_card' })],
    })
    const provider = providers(db)
    provider.subscription('sub_card')
    provider.quirks.pauseRefused = true
    await expect(processWooviPayment(db as never, lifetimePaid(9000), { railDeps: provider.deps })).resolves.toMatchObject({ state: 'paid', lifetime: true })
    expect(db.profile().paid_until).toBe(brPlans.LIFETIME_UNTIL)
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('ACTIVE')
    expect(db.attempt('asaas', `rail:replace-asaas:${userId}:lifetime-member`)).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, error: 'asaas-subscription-pause-http-500',
    })
    // The next read of the same payment finishes the step, and its row stops reading as a failure.
    provider.quirks.pauseRefused = false
    await processWooviPayment(db as never, lifetimePaid(9000), { railDeps: provider.deps })
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('INACTIVE')
    expect(db.attempt('asaas', `rail:replace-asaas:${userId}:lifetime-member`)).toMatchObject({
      status: 'ignored', provider_status: 'RAIL_STEP_DONE', error: null,
    })
  })

  // ─── The lifetime Membro plan ends the member rails only (lead decision on the review) ───

  /** What billing recorded for a Pix mandate: a paid installment of the plan it bills. */
  const mandateRow = (mandate: string, plan: 'pix-recurring' | 'patron-pix-recurring'): Row => ({
    provider: 'woovi', attempt_key: `payment:charge_${mandate}`, user_id: userId, payment_id: `charge_${mandate}`,
    subscription_id: mandate, plan, tier: BR_CHECKOUT_PLANS[plan].tier, status: 'approved', amount: BR_CHECKOUT_PLANS[plan].amount,
    created_at: '2026-10-05T15:00:00.000Z', updated_at: '2026-10-05T15:00:00.000Z',
  })
  const writes = (calls: string[]) => calls.filter((call) => !call.startsWith('GET'))
  const patronUntil = new Date(Date.now() + 12 * DAY_MS).toISOString()
  /** An account that pays on a card subscription, on a Pix mandate or on both, and its lifetime claim. */
  function payingAccount(plan: 'lifetime-member' | 'lifetime-patron', rails: { card?: { price: number; recorded?: string }; mandate?: 'pix-recurring' | 'patron-pix-recurring' | null }) {
    const replaces = { ...(rails.card ? { asaas: 'sub_rail' } : {}), ...(rails.mandate !== undefined ? { woovi: 'mandate_rail' } : {}) }
    const db = memoryDb({
      profile: {
        paid: true, paid_until: new Date(Date.now() + 12 * DAY_MS).toISOString(), patron_until: patronUntil,
        ...(rails.card ? { asaas_subscription_id: 'sub_rail', asaas_canceled: false } : {}),
        ...(rails.mandate !== undefined ? { woovi_subscription_id: 'mandate_rail', woovi_canceled: false } : {}),
      },
      attempts: [
        claim(plan, replaces),
        ...(rails.card?.recorded ? [paidRow('sub_rail', 'pay_rail_1', rails.card.recorded)] : []),
        ...(rails.mandate ? [mandateRow('mandate_rail', rails.mandate)] : []),
      ],
    })
    const provider = providers(db)
    if (rails.card) provider.subscription('sub_rail', { pay_rail_1: 'RECEIVED', pay_rail_2: 'PENDING' }, { value: rails.card.price })
    const pay = () => processWooviPayment(db as never, lifetimePaid(BR_CHECKOUT_PLANS[plan].amount * 100), { railDeps: provider.deps })
    return { db, provider, pay }
  }

  it('says which rails a paid plan leaves running: only the lifetime Membro plan, and only a rail that bills Patrono', () => {
    for (const plan of Object.values(BR_CHECKOUT_PLANS)) {
      expect(brPlanKeepsRail(plan, 'patron'), plan.key).toBe(plan.key === 'lifetime-member')
      expect(brPlanKeepsRail(plan, 'member'), plan.key).toBe(false)
      // A rail nothing tells the tier of is not kept: it would go on charging for access owned for good.
      expect(brPlanKeepsRail(plan, null), plan.key).toBe(false)
    }
  })

  it('leaves the Patrono card subscription running when the lifetime Membro is paid: the account stays a Patron', async () => {
    quiet()
    const { db, provider, pay } = payingAccount('lifetime-member', { card: { price: 30, recorded: 'patron-card' } })

    await expect(pay()).resolves.toMatchObject({ state: 'paid', lifetime: true, tier: 'member' })

    // The member clock is the lifetime one; the Patrono clock and its rail are exactly as they were.
    expect(db.profile()).toMatchObject({
      paid: true, paid_until: brPlans.LIFETIME_UNTIL, patron_until: patronUntil, asaas_subscription_id: 'sub_rail', asaas_canceled: false,
    })
    expect(provider.asaas.subscriptions.get('sub_rail')).toMatchObject({ status: 'ACTIVE', deleted: false, value: 30 })
    expect(provider.asaas.payments.get('pay_rail_2')).toMatchObject({ status: 'PENDING', deleted: false })
    // Asaas was only asked what the subscription bills.
    expect(provider.calls).toEqual(['GET /v3/subscriptions/sub_rail'])
    expect(db.attempt('asaas', `rail:replace-asaas:${userId}:lifetime-member`)).toBeUndefined()

    // The same payment again asks the same and changes nothing.
    await expect(pay()).resolves.toMatchObject({ state: 'duplicate' })
    expect(writes(provider.calls)).toEqual([])
    expect(db.profile()).toMatchObject({ asaas_canceled: false, patron_until: patronUntil })

    // And the Patrono goes on renewing on that rail: its next charge is granted as a Patrono month.
    await expect(applyAsaasPayment(db as never, cardPayment('pay_rail_2', 'sub_rail', 'chk_rail', 30), {
      userId, initialPaymentId: 'pay_rail_1', eventType: 'PAYMENT_CONFIRMED', railDeps: provider.deps,
    })).resolves.toBe(true)
    expect(db.attempt('asaas', 'payment:pay_rail_2')).toMatchObject({ status: 'approved', plan: 'patron-card', tier: 'patron' })
    expect(Date.parse(String(db.profile().patron_until))).toBeGreaterThan(Date.parse(patronUntil) + 32 * DAY_MS)
    expect(writes(provider.calls)).toEqual([])
  })

  it('leaves the Patrono Pix mandate running when the lifetime Membro is paid, without asking Woovi anything', async () => {
    quiet()
    const { db, provider, pay } = payingAccount('lifetime-member', { mandate: 'patron-pix-recurring' })

    await expect(pay()).resolves.toMatchObject({ state: 'paid', lifetime: true })

    expect(db.profile()).toMatchObject({
      paid_until: brPlans.LIFETIME_UNTIL, patron_until: patronUntil, woovi_subscription_id: 'mandate_rail', woovi_canceled: false,
    })
    expect(provider.calls).toEqual([])
    expect(db.attempt('woovi', 'subscription:mandate_rail:cancel')).toBeUndefined()
    expect(db.attempt('woovi', `rail:replace-woovi:${userId}:lifetime-member`)).toBeUndefined()
  })

  it('ends the member rail and keeps the Patrono one when the account pays on both', async () => {
    quiet()
    // Membro on the card, Patrono on Pix Automático.
    const first = payingAccount('lifetime-member', { card: { price: 10, recorded: 'card' }, mandate: 'patron-pix-recurring' })
    await expect(first.pay()).resolves.toMatchObject({ state: 'paid' })
    expect(first.provider.asaas.subscriptions.get('sub_rail')).toMatchObject({ status: 'INACTIVE' })
    expect(first.provider.asaas.payments.get('pay_rail_2')?.deleted).toBe(true)
    expect(first.provider.calls.some((call) => call.includes('mandate_rail'))).toBe(false)
    expect(first.db.profile()).toMatchObject({ asaas_canceled: true, woovi_canceled: false })

    // Patrono on the card, Membro on Pix Automático.
    const second = payingAccount('lifetime-member', { card: { price: 30, recorded: 'patron-card' }, mandate: 'pix-recurring' })
    await expect(second.pay()).resolves.toMatchObject({ state: 'paid' })
    expect(second.provider.asaas.subscriptions.get('sub_rail')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(second.provider.asaas.payments.get('pay_rail_2')).toMatchObject({ status: 'PENDING', deleted: false })
    expect(writes(second.provider.calls)).toEqual(['PUT /api/v1/subscriptions/mandate_rail/cancel'])
    expect(second.db.profile()).toMatchObject({ asaas_canceled: false, woovi_canceled: true })
    expect(second.db.attempt('woovi', 'subscription:mandate_rail:cancel')).toMatchObject({ status: 'canceled', event_type: 'CANCEL_REPLACED' })
  })

  it('ends both rails when the lifetime Patrono is paid, the ones that bill Patrono included', async () => {
    quiet()
    const { db, provider, pay } = payingAccount('lifetime-patron', { card: { price: 30, recorded: 'patron-card' }, mandate: 'patron-pix-recurring' })

    await expect(pay()).resolves.toMatchObject({ state: 'paid', lifetime: true, tier: 'patron' })

    expect(db.profile()).toMatchObject({
      paid_until: brPlans.LIFETIME_UNTIL, patron_until: brPlans.LIFETIME_UNTIL, asaas_canceled: true, woovi_canceled: true,
    })
    expect(provider.asaas.subscriptions.get('sub_rail')).toMatchObject({ status: 'INACTIVE', deleted: false })
    expect(provider.asaas.payments.get('pay_rail_2')?.deleted).toBe(true)
    expect(provider.calls).toContain('PUT /api/v1/subscriptions/mandate_rail/cancel')
  })

  it.each([
    // What the card subscription charges now decides, whatever its earlier payments were sold as.
    ['a member subscription moved up to the Patrono price', 30, 'card', true],
    ['a Patrono subscription moved down to the member price', 10, 'patron-card', false],
    ['the yearly Patrono', 360, 'patron-card-annual', true],
    ['the Patrono of a Black Friday first month, still at its promo price', 15, 'black-2026-patron-upgrade-card', true],
    ['the yearly member plan', 90, 'card-annual', false],
    // A price no plan has: what billing recorded for the subscription decides.
    ['a price of no plan, sold as Patrono', 47, 'patron-card', true],
    ['a price of no plan, sold as Membro', 47, 'card', false],
    // Nothing tells: it is ended like a member rail, so nothing goes on charging for access owned for good.
    ['a price of no plan with nothing on record', 47, undefined, false],
  ] as const)('reads what the card subscription bills: %s', async (_case, price, recorded, kept) => {
    quiet()
    const { db, provider, pay } = payingAccount('lifetime-member', { card: { price, recorded } })
    await expect(pay()).resolves.toMatchObject({ state: 'paid', lifetime: true })
    expect(provider.asaas.subscriptions.get('sub_rail')?.status).toBe(kept ? 'ACTIVE' : 'INACTIVE')
    expect(provider.asaas.payments.get('pay_rail_2')?.deleted).toBe(!kept)
    expect(db.profile().asaas_canceled).toBe(!kept)
  })

  it('ends a Pix mandate billing recorded nothing for, like a member rail', async () => {
    quiet()
    const { db, provider, pay } = payingAccount('lifetime-member', { mandate: null })
    await expect(pay()).resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls).toEqual(['PUT /api/v1/subscriptions/mandate_rail/cancel'])
    expect(db.profile().woovi_canceled).toBe(true)
  })

  it('reads only what billing recorded for this account', async () => {
    quiet()
    const { db, provider, pay } = payingAccount('lifetime-member', { mandate: null })
    // A row of someone else that names the same mandate says nothing about the rail of this account.
    db.attempts().push({ ...mandateRow('mandate_rail', 'patron-pix-recurring'), user_id: otherUser })
    await expect(pay()).resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls).toEqual(['PUT /api/v1/subscriptions/mandate_rail/cancel'])
    expect(db.profile().woovi_canceled).toBe(true)
  })

  it('stops nothing while it cannot read what a rail bills, leaves evidence, and the next event decides', async () => {
    quiet()
    const { db, provider, pay } = payingAccount('lifetime-member', { mandate: 'patron-pix-recurring' })
    const grant = db.rpc.getMockImplementation()!
    db.rpc.mockImplementation(async (name: string, args?: Row) => {
      const result = await grant(name, args)
      if (name === 'grant_billing_entitlement') Object.assign(db.failing, { table: 'billing_attempts', op: 'select' })
      return result
    })

    await expect(pay()).resolves.toMatchObject({ state: 'paid', lifetime: true })

    expect(db.profile()).toMatchObject({ paid_until: brPlans.LIFETIME_UNTIL, woovi_canceled: false })
    expect(provider.calls).toEqual([])
    expect(db.attempt('woovi', `rail:replace-woovi:${userId}:lifetime-member`)).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, error: 'rail-tier-read-failed:XX000',
    })

    // The database answers again: the mandate bills Patrono, so it stays.
    db.rpc.mockImplementation(grant)
    Object.assign(db.failing, { table: undefined, op: undefined })
    await expect(pay()).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.calls).toEqual([])
    expect(db.profile().woovi_canceled).toBe(false)
  })
})

// ─── 2. A new card subscription takes the place of the earlier one ───

describe('asaas-checkout records the card subscription the account holds', () => {
  it('names it on the attempt of every plain card plan, whatever the profile says about its state', async () => {
    for (const [plan, canceled] of [['card', false], ['card-annual', true], ['patron-card', false]] as const) {
      const db = memoryDb({ profile: { asaas_subscription_id: 'sub_old', asaas_canceled: canceled } })
      vi.stubGlobal('fetch', providers(db).fetchImpl)
      const response = await openCheckout(db, plan)
      expect(response.status, plan).toBe(200)
      expect(db.attempt('asaas', 'checkout:chk_1'), plan).toMatchObject({
        plan, status: 'started', user_id: userId, context: { replaces: { asaas: 'sub_old' } },
      })
    }
  })

  it('records nothing for a first subscription, nor for a Pix charge', async () => {
    const first = memoryDb()
    vi.stubGlobal('fetch', providers(first).fetchImpl)
    expect((await openCheckout(first, 'card')).status).toBe(200)
    expect(first.attempt('asaas', 'checkout:chk_1')).toMatchObject({ plan: 'card' })
    expect(first.attempt('asaas', 'checkout:chk_1')?.context).toBeUndefined()

    const pix = memoryDb({ profile: { asaas_subscription_id: 'sub_old' } })
    vi.stubGlobal('fetch', providers(pix).fetchImpl)
    expect((await openCheckout(pix, 'pix')).status).toBe(200)
    expect(pix.attempt('asaas', 'checkout:chk_1')?.context).toBeUndefined()
  })

  it('never reads the subscription from the request', async () => {
    const db = memoryDb({ profile: { asaas_subscription_id: 'sub_old' } })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    const response = await checkoutHandler(db)(new Request('https://example.invalid/asaas-checkout', {
      method: 'POST',
      body: JSON.stringify({ plan: 'card', origin: 'https://38zero.com.br', replaces: { asaas: 'sub_of_someone_else' }, previous: 'sub_of_someone_else' }),
    }))
    expect(response.status).toBe(200)
    expect(db.attempt('asaas', 'checkout:chk_1')?.context).toEqual({ replaces: { asaas: 'sub_old' } })
  })
})

// ─── 2b. One open card checkout per account ───

describe('asaas-checkout keeps one card checkout open per account', () => {
  const pageOf = (id: string) => `https://www.asaas.com/checkoutSession/show?id=${id}`
  function account(seed: Parameters<typeof memoryDb>[0] = {}) {
    const db = memoryDb(seed)
    const provider = providers(db)
    vi.stubGlobal('fetch', provider.fetchImpl)
    return { db, provider }
  }
  /** The checkouts Asaas would still let the buyer pay. */
  const payable = (provider: ReturnType<typeof providers>) =>
    [...provider.checkouts].filter(([, state]) => state === 'ACTIVE').map(([id]) => id)
  const openRows = (db: MemoryDb) => db.attempts()
    .filter((row) => row.provider === 'asaas' && String(row.attempt_key).startsWith('checkout:') && row.status === 'started')
    .map((row) => row.attempt_key)
  /** A checkout opened `minutes` ago, as asaas-checkout left it, still payable at Asaas. */
  function opened(provider: ReturnType<typeof providers>, id: string, plan: string, minutes: number): Row {
    provider.checkouts.set(id, 'ACTIVE')
    const at = new Date(Date.now() - minutes * 60_000).toISOString()
    return { ...checkoutRow(id, plan), created_at: at, updated_at: at }
  }

  it('cancels the open checkout at Asaas before it opens another one', async () => {
    quiet()
    const { db, provider } = account({ profile: { asaas_subscription_id: 'sub_old' } })
    expect((await openCheckout(db, 'card')).status).toBe(200)

    const yearly = await openCheckout(db, 'card-annual')

    expect(yearly.status).toBe(200)
    expect(await yearly.json()).toEqual({ url: pageOf('chk_2') })
    // Closed first, opened after: at no moment could both be paid.
    expect(provider.calls).toEqual(['POST /v3/checkouts', 'POST /v3/checkouts/chk_1/cancel', 'POST /v3/checkouts'])
    expect(payable(provider)).toEqual(['chk_2'])
    expect(db.attempt('asaas', 'checkout:chk_1')).toMatchObject({ status: 'canceled', error: CARD_SUPERSEDED })
    expect(db.attempt('asaas', 'checkout:chk_2')).toMatchObject({
      status: 'started', plan: 'card-annual', context: { replaces: { asaas: 'sub_old' } },
    })
    expect(openRows(db)).toEqual(['checkout:chk_2'])
  })

  it('gives a buyer who comes back to the same plan a new page, and closes the one left behind', async () => {
    quiet()
    const { db, provider } = account()
    expect(await (await openCheckout(db, 'card')).json()).toEqual({ url: pageOf('chk_1') })
    // The buyer left the Asaas page and tries again: whatever became of that page, this one works.
    expect(await (await openCheckout(db, 'card')).json()).toEqual({ url: pageOf('chk_2') })
    expect(await (await openCheckout(db, 'card')).json()).toEqual({ url: pageOf('chk_3') })
    expect(payable(provider)).toEqual(['chk_3'])
    expect(openRows(db)).toEqual(['checkout:chk_3'])
  })

  it('opens the new checkout when the buyer had already cancelled the earlier one on the Asaas page', async () => {
    quiet()
    const { db, provider } = account()
    expect((await openCheckout(db, 'card')).status).toBe(200)
    // Asaas refuses to cancel what is already cancelled, and no payment of it exists.
    provider.checkouts.set('chk_1', 'CANCELED')

    const again = await openCheckout(db, 'card')

    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ url: pageOf('chk_2') })
    expect(provider.calls).toEqual(['POST /v3/checkouts', 'POST /v3/checkouts/chk_1/cancel', 'GET /v3/payments', 'POST /v3/checkouts'])
    expect(db.attempt('asaas', 'checkout:chk_1')).toMatchObject({ status: 'canceled', error: CARD_SUPERSEDED })
    expect(payable(provider)).toEqual(['chk_2'])
  })

  it('refuses a new checkout with 409 while a payment of the open one exists and is not granted yet', async () => {
    quiet()
    const { db, provider } = account()
    expect((await openCheckout(db, 'card')).status).toBe(200)
    // Paid on the Asaas page a moment ago; its webhook has not arrived.
    provider.payCheckout('chk_1', 'sub_1', 'pay_1')

    const patron = await openCheckout(db, 'patron-card')

    expect(patron.status).toBe(409)
    expect(await patron.json()).toEqual({ error: CARD_CHECKOUT_PENDING })
    expect(provider.calls.filter((call) => call === 'POST /v3/checkouts')).toHaveLength(1)
    expect(provider.checkouts.get('chk_1')).toBe('PAID')
    // The paid checkout keeps its row: the payment still finds its plan there.
    expect(db.attempt('asaas', 'checkout:chk_1')).toMatchObject({ status: 'started', plan: 'card' })
  })

  it('refuses a new checkout with 409 when Asaas does not cancel the open one', async () => {
    quiet()
    const { db, provider } = account()
    expect((await openCheckout(db, 'card')).status).toBe(200)
    provider.quirks.checkoutCancelDown = true

    const yearly = await openCheckout(db, 'card-annual')

    expect(yearly.status).toBe(409)
    expect(await yearly.json()).toEqual({ error: CARD_CHECKOUT_PENDING })
    expect(payable(provider)).toEqual(['chk_1'])
    expect(openRows(db)).toEqual(['checkout:chk_1'])
    // Asaas answers again: the same request goes through.
    provider.quirks.checkoutCancelDown = false
    expect((await openCheckout(db, 'card-annual')).status).toBe(200)
    expect(payable(provider)).toEqual(['chk_2'])
  })

  it.each(['approved', 'started'])('allows a Patrono upgrade after a payment grant with checkout status %s', async (status) => {
    quiet()
    const { db, provider } = account()
    expect((await openCheckout(db, 'card')).status).toBe(200)
    if (status === 'started') {
      db.failing.table = 'billing_attempts'
      db.failing.op = 'update'
    }
    expect((await webhook(db, 'PAYMENT_CONFIRMED', provider.payCheckout('chk_1', 'sub_1', 'pay_1'))).status).toBe(200)
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_1' })
    db.failing.op = undefined
    expect(db.attempt('asaas', 'checkout:chk_1')).toMatchObject({ status })
    expect(db.attempt('asaas', 'payment:pay_1')).toMatchObject({ status: 'approved' })
    const before = provider.calls.length

    const patron = await openCheckout(db, 'patron-card')

    expect(patron.status).toBe(200)
    expect(provider.calls.slice(before)).toEqual(['POST /v3/checkouts'])
    // And the subscription just paid is the one the Patrono checkout will take the place of.
    expect(db.attempt('asaas', 'checkout:chk_2')).toMatchObject({ plan: 'patron-card', context: { replaces: { asaas: 'sub_1' } } })
  })

  it('forgets a checkout that ran out: Asaas let it expire, and nothing is asked about it', async () => {
    quiet()
    // 70 minutes old: the hosted checkout lives 60.
    const gone = account()
    gone.db.attempts().push(opened(gone.provider, 'chk_gone', 'card', 70))
    gone.provider.checkouts.set('chk_gone', 'EXPIRED')
    expect((await openCheckout(gone.db, 'card')).status).toBe(200)
    expect(gone.provider.calls).toEqual(['POST /v3/checkouts'])

    // 50 minutes old: still payable, so it is closed first.
    const late = account()
    late.db.attempts().push(opened(late.provider, 'chk_late', 'card', 50))
    expect(await (await openCheckout(late.db, 'card')).json()).toEqual({ url: pageOf('chk_2') })
    expect(late.provider.calls).toEqual(['POST /v3/checkouts/chk_late/cancel', 'POST /v3/checkouts'])
    expect(payable(late.provider)).toEqual(['chk_2'])
  })

  it('closes every checkout still open, not only the last one (two opened before this rule shipped)', async () => {
    quiet()
    const { db, provider } = account()
    db.attempts().push(opened(provider, 'chk_a', 'card', 30), opened(provider, 'chk_b', 'card-annual', 10))
    expect(await (await openCheckout(db, 'patron-card')).json()).toEqual({ url: pageOf('chk_3') })
    expect(provider.calls.filter((call) => call.endsWith('/cancel')).sort()).toEqual(['POST /v3/checkouts/chk_a/cancel', 'POST /v3/checkouts/chk_b/cancel'])
    expect(provider.calls.at(-1)).toBe('POST /v3/checkouts')
    expect(payable(provider)).toEqual(['chk_3'])
    expect(openRows(db)).toEqual(['checkout:chk_3'])
  })

  it('closes the open card checkout of an offer too, and an offer plan closes a plain one', async () => {
    quiet()
    const { db, provider } = account()
    db.attempts().push(opened(provider, 'chk_offer', 'black-2026-member-annual-card', 10))
    expect((await openCheckout(db, 'card')).status).toBe(200)
    expect(provider.calls).toEqual(['POST /v3/checkouts/chk_offer/cancel', 'POST /v3/checkouts'])
    expect(payable(provider)).toEqual(['chk_2'])

    // The annual Patrono plan (an offer plan: the server prices it) while the monthly checkout is open.
    const offer = db.rpc.getMockImplementation()!
    db.rpc.mockImplementation(async (name: string, args?: Row) => name === 'membership_card_offer'
      ? { data: { plan: args?.p_plan, amount: 360, replaces: {}, open: null }, error: null }
      : offer(name, args))
    const before = provider.calls.length
    expect((await openCheckout(db, 'patron-card-annual')).status).toBe(200)
    expect(provider.calls.slice(before)).toEqual(['POST /v3/checkouts/chk_2/cancel', 'POST /v3/checkouts'])
    expect(payable(provider)).toEqual(['chk_3'])
  })

  it('leaves a Pix charge out of it: a Pix closes no card checkout and is closed by none', async () => {
    quiet()
    const { db, provider } = account()
    expect((await openCheckout(db, 'card')).status).toBe(200)
    expect((await openCheckout(db, 'pix')).status).toBe(200)
    expect(provider.calls).toEqual(['POST /v3/checkouts', 'POST /v3/checkouts'])
    expect((await openCheckout(db, 'card-annual')).status).toBe(200)
    expect(provider.calls.slice(2)).toEqual(['POST /v3/checkouts/chk_1/cancel', 'POST /v3/checkouts'])
    // The Pix charge is still there to pay; of the card checkouts, only the last one.
    expect(payable(provider)).toEqual(['chk_2', 'chk_3'])
  })

  it('never looks at the checkouts of another account', async () => {
    quiet()
    const { db, provider } = account()
    db.attempts().push({ ...opened(provider, 'chk_theirs', 'card', 5), user_id: otherUser })
    expect(await (await openCheckout(db, 'card')).json()).toEqual({ url: pageOf('chk_2') })
    expect(provider.calls).toEqual(['POST /v3/checkouts'])
    expect(provider.checkouts.get('chk_theirs')).toBe('ACTIVE')
    expect(db.attempt('asaas', 'checkout:chk_theirs')).toMatchObject({ status: 'started', user_id: otherUser })
  })

  it('gives way when another checkout of the account opened at the same moment', async () => {
    quiet()
    const { db, provider } = account()
    // The first request found nothing open and waits for Asaas to create its checkout.
    const release = provider.holdNextCheckout()
    const slow = openCheckout(db, 'card')
    await vi.waitFor(() => expect(provider.calls).toEqual(['POST /v3/checkouts']))
    // Meanwhile a second request finds nothing open either, and opens its own.
    const fast = await openCheckout(db, 'card-annual')
    expect(fast.status).toBe(200)
    expect(await fast.json()).toEqual({ url: pageOf('chk_1') })

    release()
    const late = await slow

    // The one that finds another open closes its own: one checkout is left to pay, not two.
    expect(late.status).toBe(409)
    expect(await late.json()).toEqual({ error: CARD_CHECKOUT_PENDING })
    expect(provider.calls.at(-1)).toBe('POST /v3/checkouts/chk_2/cancel')
    expect(payable(provider)).toEqual(['chk_1'])
    expect(db.attempt('asaas', 'checkout:chk_2')).toMatchObject({ status: 'canceled', error: CARD_DUPLICATE })
    expect(openRows(db)).toEqual(['checkout:chk_1'])
  })

  it('never leaves two checkouts payable when the two requests run side by side', async () => {
    quiet()
    const { db, provider } = account()
    const answers = await Promise.all([openCheckout(db, 'card'), openCheckout(db, 'card-annual')])
    const opened = answers.filter((answer) => answer.status === 200)
    for (const answer of answers) expect([200, 409]).toContain(answer.status)
    // Every checkout the buyer was sent to is payable, and there is one at most.
    expect(payable(provider).length).toBe(opened.length)
    expect(payable(provider).length).toBeLessThanOrEqual(1)
    expect(openRows(db).length).toBe(opened.length)
    // The next try opens exactly one.
    expect((await openCheckout(db, 'card')).status).toBe(200)
    expect(payable(provider)).toHaveLength(1)
  })

  it('keeps the sale when the open checkouts cannot be read', async () => {
    quiet()
    const { db, provider } = account()
    db.attempts().push(opened(provider, 'chk_open', 'card-annual', 5))
    Object.assign(db.failing, { table: 'billing_attempts', op: 'select' })
    const answer = await openCheckout(db, 'card')
    expect(answer.status).toBe(200)
    expect(await answer.json()).toEqual({ url: pageOf('chk_2') })
  })

  it('ends with one subscription when the buyer opens two plans and pays the one that is left', async () => {
    quiet()
    const { db, provider } = account({
      profile: { paid: false, paid_until: new Date(Date.now() - DAY_MS).toISOString(), asaas_subscription_id: 'sub_old', asaas_canceled: false },
      attempts: [paidRow('sub_old', 'pay_old_1')],
    })
    provider.subscription('sub_old', { pay_old_1: 'RECEIVED', pay_old_2: 'PENDING' })
    expect((await openCheckout(db, 'card')).status).toBe(200)
    expect((await openCheckout(db, 'card-annual')).status).toBe(200)
    // The monthly page takes no payment any more; the buyer pays the yearly one.
    expect(provider.checkouts.get('chk_1')).toBe('CANCELED')
    expect((await webhook(db, 'PAYMENT_CONFIRMED', provider.payCheckout('chk_2', 'sub_new', 'pay_new_1', 90))).status).toBe(200)
    const charging = [...provider.asaas.subscriptions.values()].filter((row) => row.deleted !== true && row.status === 'ACTIVE').map((row) => row.id)
    expect(charging).toEqual(['sub_new'])
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_new' })
  })
})

describe('the first payment of a new card subscription removes the earlier one', () => {
  /** An account whose earlier subscription still charges, and the checkout that names it. */
  function secondPurchase(options: { plan?: string; previous?: string | null; invoices?: Record<string, string>; fields?: Row } = {}) {
    const plan = options.plan ?? 'card'
    const previous = options.previous === undefined ? 'sub_old' : options.previous
    const db = memoryDb({
      profile: { paid: false, paid_until: new Date(Date.now() - 2 * DAY_MS).toISOString(), asaas_subscription_id: 'sub_old', asaas_canceled: false },
      attempts: [paidRow('sub_old', 'pay_old_1'), checkoutRow('chk_new', plan, previous ?? undefined)],
    })
    const provider = providers(db)
    provider.subscription('sub_old', options.invoices ?? { pay_old_1: 'RECEIVED', pay_old_2: 'OVERDUE', pay_old_3: 'PENDING' }, options.fields)
    provider.subscription('sub_new', { pay_new_1: 'CONFIRMED', pay_new_2: 'PENDING' })
    const pay = (overrides: { id?: string; initial?: string | null; eventType?: string } = {}) =>
      applyAsaasPayment(db as never, cardPayment(overrides.id ?? 'pay_new_1', 'sub_new', 'chk_new', BR_CHECKOUT_PLANS[plan as keyof typeof BR_CHECKOUT_PLANS].amount), {
        userId, eventType: overrides.eventType ?? 'PAYMENT_CONFIRMED', railDeps: provider.deps,
        ...(overrides.initial === null ? {} : { initialPaymentId: overrides.initial ?? 'pay_new_1' }),
      })
    return { db, provider, pay }
  }
  const removals = (calls: string[]) => calls.filter((call) => call.startsWith('DELETE'))

  it('removes it at Asaas with the charges nobody paid, keeps what was paid, and never touches the new one', async () => {
    quiet()
    const { db, provider, pay } = secondPurchase()
    const before = Date.parse(String(db.profile().paid_until))

    await expect(pay()).resolves.toBe(true)

    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_old_2')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_old_3')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_old_1')).toMatchObject({ status: 'RECEIVED', deleted: false })
    // The subscription just paid: still there, still charging, its invoices untouched.
    expect(provider.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.asaas.payments.get('pay_new_2')).toMatchObject({ status: 'PENDING', deleted: false })
    expect(provider.calls.some((call) => call.includes('sub_new'))).toBe(false)
    expect(removals(provider.calls)).toEqual(['DELETE /v3/subscriptions/sub_old'])
    // Access: the grant came first and only added days. The profile now points at the new one.
    expect(db.timeline.indexOf('grant pay_new_1')).toBeLessThan(db.timeline.indexOf('DELETE /v3/subscriptions/sub_old'))
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThan(Math.max(before, Date.now()) + 32 * DAY_MS)
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_new', asaas_canceled: false })
    // One row tells it: which subscription was removed, which one replaced it, on which purchase.
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({
      provider: 'asaas', attempt_key: 'subscription:sub_old:replaced', user_id: userId, status: 'canceled',
      provider_status: 'DELETED', event_type: CARD_REPLACED_EVENT, error: null,
      context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card' },
    })
    // The row is no payment and names no subscription column a plan or user lookup could pick up.
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).not.toHaveProperty('subscription_id')
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).not.toHaveProperty('amount')
  })

  it.each(['card-annual', 'patron-card', 'patron-card-lifetime-member'])('does the same for %s', async (plan) => {
    quiet()
    const { db, provider, pay } = secondPurchase({ plan })
    await expect(pay()).resolves.toBe(true)
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    expect(provider.asaas.subscriptions.get('sub_new')?.deleted).toBe(false)
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({ status: 'canceled', context: { plan } })
  })

  it('runs once: a later event of the same payment and every renewal ask Asaas nothing', async () => {
    quiet()
    const { provider, pay } = secondPurchase()
    await pay()
    const after = provider.calls.length
    // PAYMENT_RECEIVED of the first payment, weeks later.
    await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
    // The renewal of the new subscription.
    await expect(pay({ id: 'pay_new_2' })).resolves.toBe(true)
    expect(provider.calls.length).toBe(after)
    expect(removals(provider.calls)).toHaveLength(1)
  })

  it('never runs on a renewal, even before the first payment was ever seen', async () => {
    quiet()
    const { provider, pay } = secondPurchase()
    await expect(pay({ id: 'pay_new_2' })).resolves.toBe(true)
    expect(provider.calls).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(false)
  })

  it('leaves alone a subscription that no longer charges: paused by the player, ran out, or unknown to Asaas', async () => {
    quiet()
    for (const fields of [{ status: 'INACTIVE' }, { status: 'EXPIRED' }]) {
      const { db, provider, pay } = secondPurchase({ fields })
      await expect(pay()).resolves.toBe(true)
      expect(removals(provider.calls), String(fields.status)).toEqual([])
      expect(provider.asaas.subscriptions.get('sub_old')).toMatchObject({ ...fields, deleted: false })
      expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toBeUndefined()
    }
    const unknown = secondPurchase({ previous: 'sub_gone' })
    unknown.db.attempts().push(paidRow('sub_gone', 'pay_gone_1'))
    await expect(unknown.pay()).resolves.toBe(true)
    expect(unknown.provider.calls).toEqual(['GET /v3/subscriptions/sub_gone'])
    expect(unknown.provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(false)
  })

  it('removes nothing when the checkout named no subscription (opened before this shipped, or a first purchase)', async () => {
    quiet()
    const { provider, pay } = secondPurchase({ previous: null })
    await expect(pay()).resolves.toBe(true)
    expect(provider.calls).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(false)
  })

  it('removes nothing that billing never tied to this account', async () => {
    quiet()
    const { db, provider, pay } = secondPurchase({ previous: 'sub_theirs' })
    db.attempts().push(paidRow('sub_theirs', 'pay_theirs_1', 'card', otherUser))
    provider.subscription('sub_theirs', { pay_theirs_1: 'RECEIVED', pay_theirs_2: 'PENDING' })
    await expect(pay()).resolves.toBe(true)
    expect(provider.calls).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_theirs')).toMatchObject({ status: 'ACTIVE', deleted: false })
    // Kept as evidence, closed: no retry takes a row that names a subscription of someone else.
    expect(db.attempt('asaas', cardReplacementKey('sub_theirs'))).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'asaas-subscription-not-of-account',
    })
    await expect(retryCardReplacements(db as never, provider.deps, { now: Date.now() + 2 * DAY_MS })).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
    expect(provider.calls).toEqual([])
  })

  it('never removes the subscription that was just paid, even when the checkout names it', async () => {
    quiet()
    const { db, provider, pay } = secondPurchase({ previous: 'sub_new' })
    db.attempts().push(paidRow('sub_new', 'pay_new_0'))
    await expect(pay()).resolves.toBe(true)
    expect(provider.calls).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_new')?.deleted).toBe(false)
    await expect(replaceCardSubscription(db as never, {
      userId, plan: BR_CHECKOUT_PLANS.card, previous: 'sub_new', current: 'sub_new',
    }, provider.deps)).resolves.toBe('skipped')
  })

  it('keeps the payment and its access when Asaas refuses the removal, and the next event finishes it', async () => {
    quiet()
    const { db, provider, pay } = secondPurchase()
    provider.asaas.refuse.remove = true

    await expect(pay()).resolves.toBe(true)

    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_new' })
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(false)
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, event_type: CARD_REPLACED_EVENT,
      error: 'asaas-subscription-delete-http-500 | internal_error: Erro interno.',
      context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card' },
    })

    provider.asaas.refuse.remove = false
    await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({ status: 'canceled', provider_status: 'DELETED', error: null })
  })

  it('does not record a removal Asaas accepted and did not do', async () => {
    quiet()
    const { db, provider, pay } = secondPurchase()
    provider.quirks.removalIgnored = true
    await expect(pay()).resolves.toBe(true)
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({ status: 'error', error: 'asaas-subscription-not-removed' })
  })

  it('still grants when the database cannot be read for the step, and when it cannot save its row', async () => {
    quiet()
    const unreadable = secondPurchase()
    const grantThenFail = unreadable.db.rpc.getMockImplementation()!
    unreadable.db.rpc.mockImplementation(async (name: string, args?: Row) => {
      const result = await grantThenFail(name, args)
      if (name === 'grant_asaas_payment') Object.assign(unreadable.db.failing, { table: 'billing_attempts', op: 'select' })
      return result
    })
    await expect(unreadable.pay()).resolves.toBe(true)
    expect(unreadable.db.profile().paid).toBe(true)
    expect(removals(unreadable.provider.calls)).toEqual([])

    const unsaved = secondPurchase()
    const grantThenFailWrite = unsaved.db.rpc.getMockImplementation()!
    unsaved.db.rpc.mockImplementation(async (name: string, args?: Row) => {
      const result = await grantThenFailWrite(name, args)
      if (name === 'grant_asaas_payment') Object.assign(unsaved.db.failing, { table: 'billing_attempts', op: 'upsert' })
      return result
    })
    await expect(unsaved.pay()).resolves.toBe(true)
    expect(unsaved.provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
  })

  it('leaves the plans that pause the rails as they were: a Black Friday year pauses, it does not remove', async () => {
    quiet()
    const db = memoryDb({
      profile: { paid: true, paid_until: new Date(Date.now() + 10 * DAY_MS).toISOString(), asaas_subscription_id: 'sub_old', asaas_canceled: false },
      attempts: [paidRow('sub_old', 'pay_old_1'), checkoutRow('chk_bf', 'black-2026-patron-annual-card', 'sub_old')],
    })
    const provider = providers(db)
    provider.subscription('sub_old', { pay_old_1: 'RECEIVED', pay_old_2: 'PENDING' })
    provider.subscription('sub_bf', { pay_bf_1: 'CONFIRMED' }, { value: 360, cycle: 'YEARLY' })
    await expect(applyAsaasPayment(db as never, cardPayment('pay_bf_1', 'sub_bf', 'chk_bf', 179), {
      userId, initialPaymentId: 'pay_bf_1', eventType: 'PAYMENT_CONFIRMED', railDeps: provider.deps,
    })).resolves.toBe(true)
    expect(provider.asaas.subscriptions.get('sub_old')).toMatchObject({ status: 'INACTIVE', deleted: false })
    expect(provider.calls).not.toContain('DELETE /v3/subscriptions/sub_old')
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toBeUndefined()
  })

  it('does nothing for a one-off Pix paid at Asaas', async () => {
    quiet()
    const db = memoryDb({
      profile: { asaas_subscription_id: 'sub_old' },
      attempts: [paidRow('sub_old', 'pay_old_1'), { ...checkoutRow('chk_pix', 'pix'), context: { replaces: { asaas: 'sub_old' } } }],
    })
    const provider = providers(db)
    provider.subscription('sub_old')
    const today = new Date().toISOString().slice(0, 10)
    await expect(applyAsaasPayment(db as never, {
      id: 'pay_pix_1', value: 12, checkoutSession: 'chk_pix', status: 'RECEIVED', billingType: 'PIX', dueDate: today, paymentDate: today,
    }, { userId, eventType: 'PAYMENT_RECEIVED', railDeps: provider.deps })).resolves.toBe(true)
    expect(provider.calls).toEqual([])
  })
})

describe('a removal Asaas refused is run again by the scheduled billing worker', () => {
  const MINUTE = 60_000
  const T0 = Date.parse('2026-11-18T15:00:00.000Z')

  /** A second purchase whose first payment was granted while Asaas refused to remove the earlier subscription. */
  async function refusedRemoval() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const db = memoryDb({
      profile: { paid: false, paid_until: new Date(T0 - 2 * DAY_MS).toISOString(), asaas_subscription_id: 'sub_old', asaas_canceled: false },
      attempts: [paidRow('sub_old', 'pay_old_1'), checkoutRow('chk_new', 'card', 'sub_old')],
    })
    const provider = providers(db)
    provider.subscription('sub_old', { pay_old_1: 'RECEIVED', pay_old_2: 'PENDING' })
    provider.subscription('sub_new', { pay_new_1: 'CONFIRMED' })
    provider.asaas.refuse.remove = true
    await expect(applyAsaasPayment(db as never, cardPayment('pay_new_1', 'sub_new', 'chk_new'), {
      userId, initialPaymentId: 'pay_new_1', eventType: 'PAYMENT_CONFIRMED', railDeps: provider.deps,
    })).resolves.toBe(true)
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED })
    /** A later event of that first payment: Asaas confirms a card payment, and receives it some 30 days later. */
    const laterEvent = () => applyAsaasPayment(db as never, { ...cardPayment('pay_new_1', 'sub_new', 'chk_new'), status: 'RECEIVED' }, {
      userId, initialPaymentId: 'pay_new_1', eventType: 'PAYMENT_RECEIVED', railDeps: provider.deps,
    })
    return { db, provider, laterEvent }
  }
  const round = (db: MemoryDb, provider: ReturnType<typeof providers>, options: { limit?: number } = {}) =>
    retryCardReplacements(db as never, provider.deps, options)
  const { RAIL_RETRY_LIMIT, RAIL_STEP_GAVE_UP, railRetryDueAt } = membershipRails
  const at = (ms: number) => new Date(ms).toISOString()
  const row = (db: MemoryDb) => db.attempt('asaas', cardReplacementKey('sub_old'))!

  afterEach(() => { vi.useRealTimers() })

  it('removes the subscription once Asaas accepts, with no new grant, and then asks nothing more', async () => {
    quiet()
    const { db, provider } = await refusedRemoval()
    const grants = db.rpc.mock.calls.length
    const until = db.profile().paid_until

    // Five minutes have not passed: the row waits and Asaas is not called.
    const early = provider.calls.length
    vi.setSystemTime(T0 + 4 * MINUTE)
    await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
    expect(provider.calls.length).toBe(early)

    provider.asaas.refuse.remove = false
    vi.setSystemTime(T0 + 6 * MINUTE)
    await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_old_2')?.deleted).toBe(true)
    expect(provider.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({ status: 'canceled', provider_status: 'DELETED', error: null })
    // Only the provider step ran again: no RPC at all, the clock and the profile as they were.
    expect(db.rpc.mock.calls.length).toBe(grants)
    expect(db.profile()).toMatchObject({ paid_until: until, asaas_subscription_id: 'sub_new' })

    const done = provider.calls.length
    vi.setSystemTime(T0 + DAY_MS)
    await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
    expect(provider.calls.length).toBe(done)
  })

  it('waits as long as the removal has been failing before it tries again', async () => {
    quiet()
    const { db, provider } = await refusedRemoval()
    vi.setSystemTime(T0 + 6 * MINUTE)
    await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED })
    // Failing for 6 minutes: the next try is 6 minutes after the last one, not before.
    const tried = provider.calls.length
    vi.setSystemTime(T0 + 11 * MINUTE)
    await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
    expect(provider.calls.length).toBe(tried)
    vi.setSystemTime(T0 + 13 * MINUTE)
    await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
    expect(provider.calls.length).toBeGreaterThan(tried)
  })

  it(`waits longer after each failed retry and stops retrying after ${RAIL_RETRY_LIMIT} of them`, async () => {
    quiet()
    const { db, provider } = await refusedRemoval()
    expect(row(db)).toMatchObject({ context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card', retries: 0 }, created_at: at(T0), updated_at: at(T0) })
    for (let retry = 1; retry <= RAIL_RETRY_LIMIT; retry++) {
      const dueAt = railRetryDueAt(row(db))
      // A minute before it is due nothing is asked of Asaas.
      const calls = provider.calls.length
      vi.setSystemTime(dueAt - MINUTE)
      await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
      expect(provider.calls.length).toBe(calls)
      vi.setSystemTime(dueAt)
      await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
      expect(row(db)).toMatchObject({
        status: 'error', provider_status: retry < RAIL_RETRY_LIMIT ? RAIL_STEP_FAILED : RAIL_STEP_GAVE_UP, event_type: CARD_REPLACED_EVENT,
        error: 'asaas-subscription-delete-http-500 | internal_error: Erro interno.',
        context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card', retries: retry },
        // The wait grows with the time since the first failure, which a failed retry never moves.
        created_at: at(T0), updated_at: at(dueAt),
      })
    }
    // 5 min, 10, 20 ... the last retry comes in the second day.
    expect(Date.now() - T0).toBeGreaterThan(DAY_MS)
    expect(Date.now() - T0).toBeLessThan(2 * DAY_MS)
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('rail replacement GAVE UP'), expect.stringContaining('"step":"CARD_REPLACED","plan":"card","subscription":"sub_old"'),
    )

    // Given up: no scheduled round takes it again, and the row still reads as an error.
    const calls = provider.calls.length
    vi.setSystemTime(T0 + 30 * DAY_MS)
    await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
    expect(provider.calls.length).toBe(calls)
    expect(provider.asaas.subscriptions.get('sub_old')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(row(db)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_GAVE_UP })
  })

  it('leaves the wait and the count to the retry when a later event of the payment fails again', async () => {
    quiet()
    const { db, provider, laterEvent } = await refusedRemoval()
    vi.setSystemTime(T0 + 6 * MINUTE)
    await round(db, provider)
    const pending = { ...row(db) }
    expect(pending).toMatchObject({ context: { retries: 1 }, created_at: at(T0), updated_at: at(T0 + 6 * MINUTE) })
    // A resent webhook of the same payment: the step runs, fails, and the row is as it was.
    vi.setSystemTime(T0 + 8 * MINUTE)
    const calls = provider.calls.length
    await expect(laterEvent()).resolves.toBe(false)
    expect(provider.calls.slice(calls)).toContain('DELETE /v3/subscriptions/sub_old')
    expect(row(db)).toEqual(pending)
  })

  it('runs a removal it gave up on when a later event of the payment comes, and records the removal', async () => {
    quiet()
    const { db, provider, laterEvent } = await refusedRemoval()
    Object.assign(row(db), { provider_status: RAIL_STEP_GAVE_UP, context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card', retries: RAIL_RETRY_LIMIT } })
    const givenUp = { ...row(db) }
    // It fails once more: still given up, nothing reopened.
    vi.setSystemTime(T0 + 3 * DAY_MS)
    await laterEvent()
    expect(row(db)).toEqual(givenUp)
    provider.asaas.refuse.remove = false
    await laterEvent()
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    expect(row(db)).toMatchObject({ status: 'canceled', provider_status: 'DELETED', error: null })
  })

  it('closes a removal it gave up on when a later event finds the subscription no longer charging', async () => {
    quiet()
    const { db, provider, laterEvent } = await refusedRemoval()
    Object.assign(row(db), { provider_status: RAIL_STEP_GAVE_UP, context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card', retries: RAIL_RETRY_LIMIT } })
    // The player paused it in the meantime.
    provider.asaas.subscriptions.get('sub_old')!.status = 'INACTIVE'
    await laterEvent()
    expect(row(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'asaas-subscription-inactive' })
    expect(provider.calls.filter((call) => call.startsWith('DELETE'))).toEqual(['DELETE /v3/subscriptions/sub_old'])
  })

  it('starts the wait and the count over when a removal fails after its row had closed', async () => {
    quiet()
    const { db, provider, laterEvent } = await refusedRemoval()
    // Closed weeks ago, while the player had the subscription paused; it was resumed since.
    Object.assign(row(db), {
      status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'asaas-subscription-inactive',
      context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card', retries: 7 },
      created_at: at(T0 - 40 * DAY_MS), updated_at: at(T0 - 39 * DAY_MS),
    })
    vi.setSystemTime(T0 + MINUTE)
    await laterEvent()
    expect(row(db)).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, context: { removed: 'sub_old', retries: 0 },
      created_at: at(T0 + MINUTE), updated_at: at(T0 + MINUTE),
    })
    // So the scheduled retry takes it five minutes later, not a day later.
    vi.setSystemTime(T0 + 7 * MINUTE)
    provider.asaas.refuse.remove = false
    await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
  })

  it('takes only its own step: a rail a paid plan could not stop and a pending mandate cancel are left to their own rounds', async () => {
    quiet()
    const { db, provider } = await refusedRemoval()
    const stamp = { created_at: at(T0), updated_at: at(T0) }
    const others: Row[] = [
      {
        provider: 'asaas', attempt_key: `rail:replace-asaas:${userId}:lifetime-member`, user_id: userId, plan: 'lifetime-member', status: 'error',
        provider_status: RAIL_STEP_FAILED, event_type: 'replace-asaas', context: { subscription: 'sub_new', retries: 0 }, ...stamp,
      },
      {
        provider: 'woovi', attempt_key: mandateReplacementKey('mandate_x'), user_id: userId, status: 'error', provider_status: RAIL_STEP_FAILED,
        event_type: MANDATE_REPLACED_EVENT, context: { removed: 'mandate_x', replacedBy: 'sub_new', plan: 'card', retries: 0 }, ...stamp,
      },
    ]
    db.attempts().push(...others.map((other) => ({ ...other })))
    provider.asaas.refuse.remove = false
    vi.setSystemTime(T0 + 6 * MINUTE)
    await expect(round(db, provider, { limit: 10 })).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
    for (const other of others) expect(db.attempt(String(other.provider), String(other.attempt_key))).toEqual(other)
    expect(provider.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.calls.some((call) => call.includes('mandate_x'))).toBe(false)
  })

  it('takes a bounded number of removals per round and leaves the rest for the next', async () => {
    quiet()
    const { db, provider } = await refusedRemoval()
    provider.asaas.refuse.remove = false
    for (const id of ['sub_b', 'sub_c']) {
      provider.subscription(id)
      db.attempts().push(paidRow(id, `pay_${id}`), {
        provider: 'asaas', attempt_key: cardReplacementKey(id), user_id: userId, status: 'error', provider_status: RAIL_STEP_FAILED,
        event_type: CARD_REPLACED_EVENT, context: { removed: id, replacedBy: 'sub_new', plan: 'card' },
        created_at: new Date(T0 + MINUTE).toISOString(), updated_at: new Date(T0 + MINUTE).toISOString(),
      })
    }
    vi.setSystemTime(T0 + 10 * MINUTE)
    await expect(round(db, provider, { limit: 2 })).resolves.toEqual({ ran: 2, removed: 2, left: 1 })
    await expect(round(db, provider, { limit: 2 })).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
    expect(['sub_old', 'sub_b', 'sub_c'].map((id) => provider.asaas.subscriptions.get(id)?.deleted)).toEqual([true, true, true])
    expect(provider.asaas.subscriptions.get('sub_new')?.deleted).toBe(false)
  })

  it('closes a pending removal whose subscription stopped charging some other way, or whose account is gone', async () => {
    quiet()
    const { db, provider } = await refusedRemoval()
    provider.asaas.refuse.remove = false
    // Removed by hand in the Asaas panel while the row was pending.
    provider.asaas.subscriptions.get('sub_old')!.deleted = true
    // And a pending row of an account that was deleted since (billing rows keep no user then).
    provider.subscription('sub_orphan')
    db.attempts().push({
      provider: 'asaas', attempt_key: cardReplacementKey('sub_orphan'), user_id: null, status: 'error', provider_status: RAIL_STEP_FAILED,
      event_type: CARD_REPLACED_EVENT, context: { removed: 'sub_orphan', replacedBy: 'sub_x', plan: 'card' },
      created_at: new Date(T0).toISOString(), updated_at: new Date(T0).toISOString(),
    })
    vi.setSystemTime(T0 + 6 * MINUTE)
    await expect(round(db, provider)).resolves.toEqual({ ran: 2, removed: 0, left: 0 })
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'asaas-subscription-not-found',
    })
    expect(db.attempt('asaas', cardReplacementKey('sub_orphan'))).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'card-replacement-account-gone',
    })
    expect(provider.asaas.subscriptions.get('sub_orphan')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.calls.filter((call) => call.startsWith('DELETE'))).toEqual(['DELETE /v3/subscriptions/sub_old'])
    // Nothing is pending any more.
    const calls = provider.calls.length
    vi.setSystemTime(T0 + 2 * DAY_MS)
    await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
    expect(provider.calls.length).toBe(calls)
  })

  it('closes a pending removal whose row does not say what took the place of the subscription', async () => {
    quiet()
    const { db, provider } = await refusedRemoval()
    row(db).context = { removed: 'sub_old', plan: 'card', retries: 0 }
    vi.setSystemTime(T0 + 6 * MINUTE)
    const calls = provider.calls.length
    await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
    expect(provider.calls.length).toBe(calls)
    expect(row(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'card-replacement-row-incomplete' })
    expect(provider.asaas.subscriptions.get('sub_old')).toMatchObject({ status: 'ACTIVE', deleted: false })
  })

  it('rides on woovi-reconcile, which answers the same whether Asaas accepts or is down', async () => {
    quiet()
    const { db, provider } = await refusedRemoval()
    db.rpc.mockImplementation(async () => ({ data: [], error: null }))
    vi.stubGlobal('fetch', provider.fetchImpl)
    const worker = loadEdgeFunction('woovi-reconcile', {
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
      '../_shared/billing.ts': billing,
      '../_shared/brPlans.ts': brPlans,
      '../_shared/discord.ts': discord,
      '../_shared/membershipRails.ts': membershipRails,
      '../_shared/railReplacementRetry.ts': railReplacementRetry,
      '../_shared/memberTrial.ts': memberTrial,
      '../_shared/promoCharges.ts': promoCharges,
      '../_shared/stripeMemberRail.ts': stripeMemberRail,
      '../_shared/woovi.ts': { ...woovi, wooviApiRequest: () => { throw new Error('unexpected Woovi call') } },
      '../_shared/wooviBilling.ts': wooviBilling,
      '../_shared/patronUpgrade.ts': patronUpgrade,
      '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
      '../_shared/wooviCron.ts': wooviCron,
    }, env)
    const tick = () => worker(new Request('https://functions.example.invalid/woovi-reconcile', {
      method: 'POST', headers: { 'x-cron-secret': env.WOOVI_CRON_SECRET }, body: '{"limit":12}',
    }))

    vi.setSystemTime(T0 + 6 * MINUTE)
    const down = await tick()
    expect(down.status).toBe(200)
    expect(await down.json()).toMatchObject({ ok: true, cardSubscriptionsRemoved: 0, cardRemovalsLeft: 0 })
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(false)

    provider.asaas.refuse.remove = false
    vi.setSystemTime(T0 + 20 * MINUTE)
    const up = await tick()
    expect(up.status).toBe(200)
    expect(await up.json()).toMatchObject({ ok: true, claimed: 0, cardSubscriptionsRemoved: 1, cardRemovalsLeft: 0 })
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    // The worker's own RPCs only: the renewal guard and the queue claim. No grant.
    expect(db.rpc.mock.calls.map(([name]) => name).filter((name) => name.startsWith('grant'))).toEqual(['grant_asaas_payment'])
  })
})

// ─── 3. A rail a paid plan could not stop ───

describe('a rail a paid plan could not stop is stopped by the billing workers', () => {
  const { RAIL_KEPT, RAIL_RETRY_LIMIT, RAIL_STEP_DONE, RAIL_STEP_GAVE_UP, railReplacementKey, railRetryDueAt } = membershipRails
  const { retryRailReplacements } = railReplacementRetry
  const MINUTE = 60_000
  const T0 = Date.parse('2026-11-18T15:00:00.000Z')
  const at = (ms: number) => new Date(ms).toISOString()
  const cardKey = railReplacementKey('asaas', userId, 'lifetime-member')
  const mandateKey = railReplacementKey('woovi', userId, 'lifetime-member')

  /** A lifetime Membro purchase granted while the provider refused to stop the member rail. */
  async function refused(rail: 'card' | 'mandate') {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const db = memoryDb({
      profile: {
        paid: true, paid_until: at(T0 + 12 * DAY_MS),
        ...(rail === 'card' ? { asaas_subscription_id: 'sub_card', asaas_canceled: false } : { woovi_subscription_id: 'mandate_pix', woovi_canceled: false }),
      },
      attempts: [claim('lifetime-member', rail === 'card' ? { asaas: 'sub_card' } : { woovi: 'mandate_pix' })],
    })
    const provider = providers(db)
    provider.subscription('sub_card', { pay_card_1: 'RECEIVED', pay_card_2: 'PENDING' })
    provider.quirks.pauseRefused = true
    provider.quirks.mandateCancelRefused = true
    await expect(pay(db, provider)).resolves.toMatchObject({ state: 'paid', lifetime: true })
    return { db, provider }
  }
  const pay = (db: MemoryDb, provider: ReturnType<typeof providers>) =>
    processWooviPayment(db as never, lifetimePaid(9000), { railDeps: provider.deps })
  const round = (db: MemoryDb, provider: ReturnType<typeof providers>, options: Parameters<typeof retryRailReplacements>[2] = {}) =>
    retryRailReplacements(db as never, provider.deps, options)
  /** A pending row as the payment leaves it, written `seconds` after T0. */
  const pendingRow = (rail: 'asaas' | 'woovi', owner: string | null, plan: string, subscription: string | null, seconds = 0): Row => ({
    provider: rail, attempt_key: `rail:replace-${rail}:${owner ?? 'gone'}:${plan}`, user_id: owner, plan, status: 'error',
    provider_status: RAIL_STEP_FAILED, event_type: `replace-${rail}`, error: 'refused',
    ...(subscription ? { context: { subscription, retries: 0 } } : {}),
    created_at: at(T0 + seconds * 1000), updated_at: at(T0 + seconds * 1000),
  })
  const grants = (db: MemoryDb) => db.rpc.mock.calls.map(([name]) => name).filter((name) => name.startsWith('grant'))
  const writes = (calls: string[]) => calls.filter((call) => !call.startsWith('GET'))

  afterEach(() => { vi.useRealTimers() })

  it('pauses the card subscription once Asaas accepts, with no new grant, closes its row and then asks nothing more', async () => {
    quiet()
    const { db, provider } = await refused('card')
    expect(db.attempt('asaas', cardKey)).toMatchObject({
      user_id: userId, plan: 'lifetime-member', status: 'error', provider_status: RAIL_STEP_FAILED, event_type: 'replace-asaas',
      error: 'asaas-subscription-pause-http-500', context: { subscription: 'sub_card', retries: 0 },
    })
    // The rail is named in `context` only: a `subscription_id` here would make this row, which
    // carries the lifetime plan, answer what that subscription bills.
    expect(db.attempt('asaas', cardKey)?.subscription_id).toBeUndefined()
    const rpcs = db.rpc.mock.calls.length

    // Five minutes have not passed: the row waits and Asaas is not called.
    const early = provider.calls.length
    vi.setSystemTime(T0 + 4 * MINUTE)
    await expect(round(db, provider)).resolves.toEqual({ outcomes: [], left: 0 })
    expect(provider.calls.length).toBe(early)

    provider.quirks.pauseRefused = false
    vi.setSystemTime(T0 + 6 * MINUTE)
    await expect(round(db, provider)).resolves.toEqual({ outcomes: [{ attemptKey: cardKey, rail: 'asaas', result: 'done' }], left: 0 })
    expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ status: 'INACTIVE', deleted: false })
    expect(provider.asaas.payments.get('pay_card_2')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_card_1')).toMatchObject({ status: 'RECEIVED', deleted: false })
    expect(db.attempt('asaas', cardKey)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
    // Only the provider step ran again: no RPC at all, and the lifetime clock as the grant left it.
    expect(db.rpc.mock.calls.length).toBe(rpcs)
    expect(db.profile()).toMatchObject({ paid_until: brPlans.LIFETIME_UNTIL, asaas_canceled: true })

    const done = provider.calls.length
    vi.setSystemTime(T0 + DAY_MS)
    await expect(round(db, provider)).resolves.toEqual({ outcomes: [], left: 0 })
    expect(provider.calls.length).toBe(done)
  })

  it('cancels the Pix mandate the same way, with what Woovi answered on the pending row', async () => {
    quiet()
    const { db, provider } = await refused('mandate')
    expect(db.attempt('woovi', mandateKey)).toMatchObject({
      user_id: userId, plan: 'lifetime-member', status: 'error', provider_status: RAIL_STEP_FAILED, event_type: 'replace-woovi',
      error: 'woovi-api-error (HTTP 500): Erro interno', context: { subscription: 'mandate_pix', retries: 0 },
    })
    expect(db.profile().woovi_canceled).toBe(false)

    provider.quirks.mandateCancelRefused = false
    vi.setSystemTime(T0 + 6 * MINUTE)
    const before = provider.calls.length
    await expect(round(db, provider)).resolves.toEqual({ outcomes: [{ attemptKey: mandateKey, rail: 'woovi', result: 'done' }], left: 0 })
    expect(provider.calls.slice(before)).toEqual(['GET /api/v1/subscriptions/mandate_pix', 'PUT /api/v1/subscriptions/mandate_pix/cancel'])
    expect(db.profile()).toMatchObject({ paid_until: brPlans.LIFETIME_UNTIL, woovi_canceled: true })
    expect(db.attempt('woovi', 'subscription:mandate_pix:cancel')).toMatchObject({ status: 'canceled', event_type: 'CANCEL_REPLACED' })
    expect(db.attempt('woovi', mandateKey)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
    expect(grants(db)).toEqual(['grant_billing_entitlement'])
  })

  it(`waits longer after each failed retry and stops retrying after ${RAIL_RETRY_LIMIT} of them`, async () => {
    quiet()
    const { db, provider } = await refused('card')
    const row = () => db.attempt('asaas', cardKey)!
    for (let retry = 1; retry <= RAIL_RETRY_LIMIT; retry++) {
      const dueAt = railRetryDueAt(row())
      // A minute before it is due nothing is asked of Asaas.
      const calls = provider.calls.length
      vi.setSystemTime(dueAt - MINUTE)
      await expect(round(db, provider)).resolves.toEqual({ outcomes: [], left: 0 })
      expect(provider.calls.length).toBe(calls)
      vi.setSystemTime(dueAt)
      await expect(round(db, provider)).resolves.toEqual({ outcomes: [{ attemptKey: cardKey, rail: 'asaas', result: 'failed' }], left: 0 })
      expect(row()).toMatchObject({
        status: 'error', provider_status: retry < RAIL_RETRY_LIMIT ? RAIL_STEP_FAILED : RAIL_STEP_GAVE_UP,
        error: 'asaas-subscription-pause-http-500', context: { subscription: 'sub_card', retries: retry },
        // The wait grows with the time since the first failure, which a failed retry never moves.
        created_at: at(T0), updated_at: at(dueAt),
      })
    }
    // 5 min, 10, 20 ... the last retry comes in the second day.
    expect(Date.now() - T0).toBeGreaterThan(DAY_MS)
    expect(Date.now() - T0).toBeLessThan(2 * DAY_MS)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('rail replacement GAVE UP'), expect.stringContaining('"subscription":"sub_card"'))

    // Given up: the scheduled retry never takes it again, and the row still reads as an error.
    const calls = provider.calls.length
    vi.setSystemTime(T0 + 30 * DAY_MS)
    await expect(round(db, provider)).resolves.toEqual({ outcomes: [], left: 0 })
    expect(provider.calls.length).toBe(calls)
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('ACTIVE')

    // The maintenance run still does. A failure there leaves it given up; the run that works closes it.
    await expect(round(db, provider, { force: true })).resolves.toMatchObject({ outcomes: [{ result: 'failed' }] })
    expect(row()).toMatchObject({ status: 'error', provider_status: RAIL_STEP_GAVE_UP, context: { retries: RAIL_RETRY_LIMIT + 1 } })
    provider.quirks.pauseRefused = false
    await expect(round(db, provider, { force: true })).resolves.toMatchObject({ outcomes: [{ result: 'done' }] })
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('INACTIVE')
    expect(row()).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
  })

  it('leaves the wait and the count to the retry when a later event of the payment fails again', async () => {
    quiet()
    const { db, provider } = await refused('card')
    vi.setSystemTime(T0 + 6 * MINUTE)
    await round(db, provider)
    const pending = { ...db.attempt('asaas', cardKey)! }
    expect(pending).toMatchObject({ context: { retries: 1 }, created_at: at(T0), updated_at: at(T0 + 6 * MINUTE) })
    // A status poll or a resent webhook of the same payment: the step runs, fails, and the row is as it was.
    vi.setSystemTime(T0 + 8 * MINUTE)
    const calls = provider.calls.length
    await expect(pay(db, provider)).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.calls.length).toBeGreaterThan(calls)
    expect(db.attempt('asaas', cardKey)).toEqual(pending)
  })

  it('runs a step it gave up on when a later event of the payment comes, and closes its row', async () => {
    quiet()
    const { db, provider } = await refused('card')
    Object.assign(db.attempt('asaas', cardKey)!, { provider_status: RAIL_STEP_GAVE_UP, context: { subscription: 'sub_card', retries: RAIL_RETRY_LIMIT } })
    // It fails once more: still given up, nothing reopened.
    await pay(db, provider)
    expect(db.attempt('asaas', cardKey)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_GAVE_UP, context: { retries: RAIL_RETRY_LIMIT } })
    provider.quirks.pauseRefused = false
    await pay(db, provider)
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('INACTIVE')
    expect(db.attempt('asaas', cardKey)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
  })

  it('starts the wait and the count over when the same plan fails to stop another rail', async () => {
    quiet()
    const { db, provider } = await refused('card')
    // A row left by an older purchase of the plan, about another subscription and long given up.
    Object.assign(db.attempt('asaas', cardKey)!, {
      provider_status: RAIL_STEP_GAVE_UP, context: { subscription: 'sub_older', retries: RAIL_RETRY_LIMIT },
      created_at: at(T0 - 400 * DAY_MS), updated_at: at(T0 - 398 * DAY_MS),
    })
    vi.setSystemTime(T0 + MINUTE)
    await pay(db, provider)
    expect(db.attempt('asaas', cardKey)).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, context: { subscription: 'sub_card', retries: 0 },
      created_at: at(T0 + MINUTE), updated_at: at(T0 + MINUTE),
    })
  })

  describe('the same plan bought again, with a row an earlier purchase left about another rail', () => {
    const annual = BR_CHECKOUT_PLANS['patron-pix-annual']
    const annualKey = { asaas: railReplacementKey('asaas', userId, annual.key), woovi: railReplacementKey('woovi', userId, annual.key) }
    /**
     * Last year's annual Patrono could not stop `sub_last_year` and `mandate_last_year`, and the
     * retries gave up: both may still be charging. This year the account pays on other rails.
     */
    function boughtAgain(leftBy: { asaas?: Row | null; woovi?: Row | null } = {}) {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(T0)
      const gaveUp = (rail: 'asaas' | 'woovi', subscription: string): Row => ({
        ...pendingRow(rail, userId, annual.key, subscription), provider_status: RAIL_STEP_GAVE_UP, error: 'refused-last-year',
        context: { subscription, retries: RAIL_RETRY_LIMIT }, created_at: at(T0 - 365 * DAY_MS), updated_at: at(T0 - 363 * DAY_MS),
      })
      const db = memoryDb({
        profile: { asaas_subscription_id: 'sub_this_year', asaas_canceled: false, woovi_subscription_id: 'mandate_this_year', woovi_canceled: false },
        attempts: [
          { ...gaveUp('asaas', 'sub_last_year'), ...leftBy.asaas },
          { ...gaveUp('woovi', 'mandate_last_year'), ...leftBy.woovi },
        ],
      })
      const provider = providers(db)
      provider.subscription('sub_last_year', { pay_last_1: 'PENDING' })
      provider.subscription('sub_this_year', { pay_this_1: 'PENDING' })
      const buy = () => replaceMembershipRails(db as never, {
        userId, plan: annual, replaces: { asaas: 'sub_this_year', woovi: 'mandate_this_year' },
      }, provider.deps)
      return { db, provider, buy, rows: () => [db.attempt('asaas', annualKey.asaas), db.attempt('woovi', annualKey.woovi)] }
    }

    it('stops the rails of this purchase and leaves the given-up rows of the old ones as they were', async () => {
      quiet()
      const { db, provider, buy, rows } = boughtAgain()
      const before = structuredClone(rows())

      await expect(buy()).resolves.toEqual({ asaas: 'done', woovi: 'done' })

      expect(provider.asaas.subscriptions.get('sub_this_year')?.status).toBe('INACTIVE')
      expect(provider.mandates.get('mandate_this_year')).toBe('CANCELED')
      // Last year's rails were not this purchase's to stop, and nothing here says they stopped:
      // their rows still ask for a person, with the rail, the reason and the dates they had.
      expect(provider.asaas.subscriptions.get('sub_last_year')?.status).toBe('ACTIVE')
      expect(rows()).toEqual(before)
      expect(rows()).toEqual([
        expect.objectContaining({ status: 'error', provider_status: RAIL_STEP_GAVE_UP, context: { subscription: 'sub_last_year', retries: RAIL_RETRY_LIMIT } }),
        expect.objectContaining({ status: 'error', provider_status: RAIL_STEP_GAVE_UP, context: { subscription: 'mandate_last_year', retries: RAIL_RETRY_LIMIT } }),
      ])
      expect(console.warn).toHaveBeenCalledWith(
        '[membership-rails] rail replacement row kept: it is about another rail', JSON.stringify({ row: annualKey.asaas, state: RAIL_STEP_GAVE_UP }),
      )
      // The maintenance run still lists them, and running it stops last year's rails and closes their rows.
      await expect(round(db, provider, { force: true })).resolves.toMatchObject({ outcomes: [{ rail: 'asaas', result: 'done' }, { rail: 'woovi', result: 'done' }] })
      expect(provider.asaas.subscriptions.get('sub_last_year')?.status).toBe('INACTIVE')
      expect(provider.mandates.get('mandate_last_year')).toBe('CANCELED')
      expect(rows()).toEqual([
        expect.objectContaining({ status: 'ignored', provider_status: RAIL_STEP_DONE }),
        expect.objectContaining({ status: 'ignored', provider_status: RAIL_STEP_DONE }),
      ])
    })

    it('does the same while the old rows are still being retried, and when this rail was found already stopped or kept', async () => {
      quiet()
      const pending = { provider_status: RAIL_STEP_FAILED, context: { subscription: 'sub_last_year', retries: 3 } }
      const { provider, buy, rows } = boughtAgain({ asaas: pending })
      // This year's card subscription was paused by the player before the purchase: `already`.
      provider.asaas.subscriptions.get('sub_this_year')!.status = 'INACTIVE'
      provider.asaas.payments.get('pay_this_1')!.status = 'RECEIVED'
      const before = structuredClone(rows())
      await expect(buy()).resolves.toEqual({ asaas: 'already', woovi: 'done' })
      expect(rows()).toEqual(before)

      // The lifetime Membro leaves a Patrono rail running (`skipped`): that closes no row about another rail either.
      const kept = boughtAgain()
      const lifetimeKey = railReplacementKey('asaas', userId, 'lifetime-member')
      Object.assign(kept.db.attempt('asaas', annualKey.asaas)!, { attempt_key: lifetimeKey, plan: 'lifetime-member' })
      kept.provider.asaas.subscriptions.get('sub_this_year')!.value = 30
      const left = structuredClone(kept.db.attempt('asaas', lifetimeKey))
      await expect(replaceMembershipRails(kept.db as never, {
        userId, plan: BR_CHECKOUT_PLANS['lifetime-member'], replaces: { asaas: 'sub_this_year' },
      }, kept.provider.deps)).resolves.toEqual({ asaas: 'skipped' })
      expect(kept.db.attempt('asaas', lifetimeKey)).toEqual(left)
    })

    it('still closes the row of the rail it stopped, and a row written before rows named their rail', async () => {
      quiet()
      // The row is about this year's rail: a first try of this purchase failed, the next event stops it.
      const same = boughtAgain({
        asaas: { provider_status: RAIL_STEP_FAILED, context: { subscription: 'sub_this_year', retries: 2 } },
        woovi: { context: { subscription: 'mandate_this_year', retries: RAIL_RETRY_LIMIT } },
      })
      await expect(same.buy()).resolves.toEqual({ asaas: 'done', woovi: 'done' })
      expect(same.rows()).toEqual([
        expect.objectContaining({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null }),
        expect.objectContaining({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null }),
      ])

      // A row with no rail in `context` cannot be about another one: it closes, as before.
      const unnamed = boughtAgain({ asaas: { provider_status: RAIL_STEP_FAILED, context: null }, woovi: { context: { retries: 4 } } })
      await expect(unnamed.buy()).resolves.toEqual({ asaas: 'done', woovi: 'done' })
      expect(unnamed.rows()).toEqual([
        expect.objectContaining({ status: 'ignored', provider_status: RAIL_STEP_DONE }),
        expect.objectContaining({ status: 'ignored', provider_status: RAIL_STEP_DONE }),
      ])
    })

    it('says which rail the row was about when this purchase fails to stop its own and the row starts over for it', async () => {
      quiet()
      const { provider, buy, rows } = boughtAgain()
      provider.quirks.pauseRefused = true

      await expect(buy()).resolves.toEqual({ asaas: 'failed', woovi: 'done' })

      // The row has room for one rail: it is now about the one this purchase could not stop, from the start.
      expect(rows()[0]).toMatchObject({
        status: 'error', provider_status: RAIL_STEP_FAILED, error: 'asaas-subscription-pause-http-500',
        context: { subscription: 'sub_this_year', retries: 0 }, created_at: at(T0), updated_at: at(T0),
      })
      // Last year's rail, which may still be charging, is no longer in a row: the log keeps it.
      expect(console.error).toHaveBeenCalledWith(
        '[membership-rails] rail replacement row now about another rail: the earlier one may still be charging',
        JSON.stringify({ row: annualKey.asaas, rail: 'asaas', subscription: 'sub_last_year', state: RAIL_STEP_GAVE_UP, retries: RAIL_RETRY_LIMIT }),
      )
      // The mandate of this purchase stopped, and the row about last year's mandate is as it was.
      expect(rows()[1]).toMatchObject({ status: 'error', provider_status: RAIL_STEP_GAVE_UP, context: { subscription: 'mandate_last_year', retries: RAIL_RETRY_LIMIT } })
      // An event of the same payment that fails again says nothing new: the row is already about this rail.
      vi.mocked(console.error).mockClear()
      await expect(buy()).resolves.toMatchObject({ asaas: 'failed' })
      expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('now about another rail'), expect.anything())
    })

    it('closes nothing when the row comes to be about another rail between its read and its write', async () => {
      quiet()
      const { db, provider, rows } = boughtAgain({ asaas: { provider_status: RAIL_STEP_FAILED, context: { subscription: 'sub_this_year', retries: 0 } } })
      // Another run of the account rewrites the row for another rail right after this one read it.
      const racing = {
        ...db,
        from: (table: string) => {
          const query = db.from(table)
          const update = query.update
          query.update = (patch: Row) => {
            if (patch.provider_status === RAIL_STEP_DONE) db.attempt('asaas', annualKey.asaas)!.context = { subscription: 'sub_other', retries: 0 }
            return update(patch)
          }
          return query
        },
      }
      await expect(replaceMembershipRails(racing as never, { userId, plan: annual, replaces: { asaas: 'sub_this_year' } }, provider.deps))
        .resolves.toEqual({ asaas: 'done' })
      expect(rows()[0]).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, context: { subscription: 'sub_other', retries: 0 } })
    })
  })

  it('stops nothing and closes the row when the rail bills Patrono by the time the retry runs', async () => {
    quiet()
    const { db, provider } = await refused('card')
    // The member subscription moved up to the Patrono price since (the upgrade changes it in place).
    provider.asaas.subscriptions.get('sub_card')!.value = 30
    provider.quirks.pauseRefused = false
    vi.setSystemTime(T0 + 6 * MINUTE)
    const before = provider.calls.length
    await expect(round(db, provider)).resolves.toEqual({ outcomes: [{ attemptKey: cardKey, rail: 'asaas', result: 'skipped' }], left: 0 })
    expect(provider.calls.slice(before)).toEqual(['GET /v3/subscriptions/sub_card'])
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('ACTIVE')
    expect(provider.asaas.payments.get('pay_card_2')?.deleted).toBe(false)
    expect(db.profile().asaas_canceled).toBe(false)
    expect(db.attempt('asaas', cardKey)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: RAIL_KEPT })
  })

  it('closes the row of a card subscription the player paused since, without pausing it again', async () => {
    quiet()
    const { db, provider } = await refused('card')
    provider.quirks.pauseRefused = false
    provider.asaas.subscriptions.get('sub_card')!.status = 'INACTIVE'
    provider.asaas.payments.get('pay_card_2')!.status = 'RECEIVED'
    vi.setSystemTime(T0 + 6 * MINUTE)
    const before = provider.calls.length
    await expect(round(db, provider)).resolves.toEqual({ outcomes: [{ attemptKey: cardKey, rail: 'asaas', result: 'already' }], left: 0 })
    expect(writes(provider.calls.slice(before))).toEqual([])
    expect(db.profile().asaas_canceled).toBe(true)
    expect(db.attempt('asaas', cardKey)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
  })

  it('closes the row of a mandate the payer cancelled in the bank, and still cancels when Woovi cannot be read', async () => {
    quiet()
    const ended = await refused('mandate')
    ended.provider.quirks.mandateCancelRefused = false
    ended.provider.mandates.set('mandate_pix', 'CANCELED')
    vi.setSystemTime(T0 + 6 * MINUTE)
    const before = ended.provider.calls.length
    await expect(round(ended.db, ended.provider)).resolves.toEqual({ outcomes: [{ attemptKey: mandateKey, rail: 'woovi', result: 'closed' }], left: 0 })
    expect(ended.provider.calls.slice(before)).toEqual(['GET /api/v1/subscriptions/mandate_pix'])
    expect(ended.db.attempt('woovi', mandateKey)).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'woovi-subscription-canceled',
    })

    // A read that fails decides nothing: the cancel is still sent.
    const down = await refused('mandate')
    down.provider.quirks.mandateCancelRefused = false
    down.provider.quirks.mandateReadDown = true
    vi.setSystemTime(T0 + 6 * MINUTE)
    await expect(round(down.db, down.provider)).resolves.toEqual({ outcomes: [{ attemptKey: mandateKey, rail: 'woovi', result: 'done' }], left: 0 })
    expect(down.provider.mandates.get('mandate_pix')).toBe('CANCELED')
    expect(down.db.profile().woovi_canceled).toBe(true)
  })

  it('closes a row it cannot run, so it never holds the rows behind it: account gone, no rail named, a plan that replaces nothing', async () => {
    quiet()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0 + 10 * MINUTE)
    const gone = pendingRow('asaas', null, 'lifetime-member', 'sub_gone', 0)
    const unnamed = pendingRow('asaas', otherUser, 'lifetime-patron', null, 1)
    const plain = pendingRow('asaas', otherUser, 'card', 'sub_plain', 2)
    const good = pendingRow('asaas', userId, 'lifetime-member', 'sub_card', 3)
    const db = memoryDb({ profile: { asaas_subscription_id: 'sub_card', asaas_canceled: false }, attempts: [gone, unnamed, plain, good] })
    const provider = providers(db)
    for (const id of ['sub_gone', 'sub_plain', 'sub_card']) provider.subscription(id)

    const result = await round(db, provider, { limit: 4 })

    expect(result.outcomes.map((outcome) => outcome.result)).toEqual(['closed', 'closed', 'closed', 'done'])
    expect(result.left).toBe(0)
    expect(db.attempt('asaas', String(gone.attempt_key))).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-replacement-account-gone' })
    expect(db.attempt('asaas', String(unnamed.attempt_key))).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-replacement-row-incomplete' })
    expect(db.attempt('asaas', String(plain.attempt_key))).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-replacement-row-incomplete' })
    // Asaas was asked about the one rail there was something to do for, and no other.
    expect(provider.calls.every((call) => call.includes('sub_card') || call === 'GET /v3/payments')).toBe(true)
    expect(['sub_gone', 'sub_plain', 'sub_card'].map((id) => provider.asaas.subscriptions.get(id)?.status)).toEqual(['ACTIVE', 'ACTIVE', 'INACTIVE'])
    await expect(round(db, provider, { limit: 4 })).resolves.toEqual({ outcomes: [], left: 0 })
  })

  it('takes the rail from the purchase for a row written before rows named it', async () => {
    quiet()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0 + 10 * MINUTE)
    const db = memoryDb({
      profile: { asaas_subscription_id: 'sub_card', asaas_canceled: false },
      attempts: [
        claim('lifetime-member', { asaas: 'sub_card' }),
        // A checkout of another plan of the account says nothing about this purchase, and neither
        // does the same plan bought by another account.
        { ...checkoutRow('chk_other', 'card', 'sub_other'), created_at: at(T0 + MINUTE) },
        { ...claim('lifetime-member', { asaas: 'sub_stranger' }), attempt_key: 'attempt:stranger', user_id: otherUser, created_at: at(T0 + 2 * MINUTE) },
        pendingRow('asaas', userId, 'lifetime-member', null),
      ],
    })
    const provider = providers(db)
    provider.subscription('sub_card', { pay_card_2: 'PENDING' })
    provider.subscription('sub_other')
    provider.subscription('sub_stranger')
    await expect(round(db, provider)).resolves.toEqual({ outcomes: [{ attemptKey: cardKey, rail: 'asaas', result: 'done' }], left: 0 })
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('INACTIVE')
    expect(provider.asaas.subscriptions.get('sub_other')?.status).toBe('ACTIVE')
    expect(provider.asaas.subscriptions.get('sub_stranger')?.status).toBe('ACTIVE')
    expect(db.attempt('asaas', cardKey)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE })
  })

  /** Three due rows: a card subscription and a mandate of one account, a card subscription of another. */
  function threeDue() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0 + 10 * MINUTE)
    const db = memoryDb({
      profile: { asaas_subscription_id: 'sub_a', asaas_canceled: false, woovi_subscription_id: 'mandate_a', woovi_canceled: false },
      attempts: [
        pendingRow('asaas', userId, 'lifetime-member', 'sub_a', 0),
        pendingRow('woovi', userId, 'lifetime-member', 'mandate_a', 1),
        pendingRow('asaas', otherUser, 'lifetime-patron', 'sub_b', 2),
      ],
    })
    const provider = providers(db)
    provider.subscription('sub_a')
    provider.subscription('sub_b')
    const stopped = () => [provider.asaas.subscriptions.get('sub_a')?.status, provider.mandates.get('mandate_a') ?? 'ACTIVE', provider.asaas.subscriptions.get('sub_b')?.status]
    return { db, provider, stopped }
  }

  it('takes a bounded number of rails per round, the one that waited longest first', async () => {
    quiet()
    const { db, provider, stopped } = threeDue()
    await expect(round(db, provider, { limit: 2 })).resolves.toMatchObject({ outcomes: [{ rail: 'asaas', result: 'done' }, { rail: 'woovi', result: 'done' }], left: 1 })
    expect(stopped()).toEqual(['INACTIVE', 'CANCELED', 'ACTIVE'])
    await expect(round(db, provider, { limit: 2 })).resolves.toMatchObject({ outcomes: [{ rail: 'asaas', result: 'done' }], left: 0 })
    expect(stopped()).toEqual(['INACTIVE', 'CANCELED', 'INACTIVE'])
  })

  it('starts no step once its time has ended', async () => {
    quiet()
    const { db, provider, stopped } = threeDue()
    // The first row is a mandate cancelled in the bank; Woovi takes six seconds to say so.
    db.attempt('asaas', cardKey)!.updated_at = at(T0 + 5_000)
    provider.mandates.set('mandate_a', 'CANCELED')
    const slow = (async (input: RequestInfo | URL, init?: RequestInit) => {
      vi.setSystemTime(Date.now() + 6_000)
      return provider.fetchImpl(input, init)
    }) as typeof fetch
    await expect(retryRailReplacements(db as never, { ...provider.deps, fetchImpl: slow }, { limit: 3, budgetMs: 5_000 }))
      .resolves.toEqual({ outcomes: [{ attemptKey: mandateKey, rail: 'woovi', result: 'closed' }], left: 2 })
    expect(stopped()).toEqual(['ACTIVE', 'CANCELED', 'ACTIVE'])
  })

  it('stops waiting for Asaas when its time ends, and the step counts as one more failure', async () => {
    quiet()
    const { db, provider } = await refused('card')
    vi.setSystemTime(T0 + 6 * MINUTE)
    // Asaas reads fine and never answers the pause: only the end of the round's time ends the call.
    const hangs = ((input: RequestInfo | URL, init?: RequestInit) => init?.method === 'PUT'
      ? new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)))
      : provider.fetchImpl(input, init)) as typeof fetch
    const started = performance.now()
    await expect(retryRailReplacements(db as never, { ...provider.deps, fetchImpl: hangs }, { budgetMs: 150 }))
      .resolves.toEqual({ outcomes: [{ attemptKey: cardKey, rail: 'asaas', result: 'failed' }], left: 0 })
    // Without the round's time on the call it would wait the 15 s every provider call gets.
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(db.attempt('asaas', cardKey)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, context: { retries: 1 } })
  })

  it('stops waiting for Woovi when its time ends too: the read of the mandate, then its cancel', async () => {
    quiet()
    const { db, provider } = await refused('mandate')
    vi.setSystemTime(T0 + 6 * MINUTE)
    // Woovi takes the calls and never answers: only the end of the round's time ends each one.
    const asked: string[] = []
    const hangs = ((input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))
    }) as typeof fetch
    const started = performance.now()
    await expect(retryRailReplacements(db as never, { ...provider.deps, fetchImpl: hangs }, { budgetMs: 150 }))
      .resolves.toEqual({ outcomes: [{ attemptKey: mandateKey, rail: 'woovi', result: 'failed' }], left: 0 })
    // Without the round's time on them, each of the two calls would wait the 15 s a Woovi call gets.
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(asked).toEqual(['GET /api/v1/subscriptions/mandate_pix', 'PUT /api/v1/subscriptions/mandate_pix/cancel'])
    expect(db.attempt('woovi', mandateKey)).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, error: 'woovi-api-timeout (HTTP 502)', context: { subscription: 'mandate_pix', retries: 1 },
    })
    expect(db.profile().woovi_canceled).toBe(false)
  })

  it('takes only its own steps: a pending renewal price and a pending card removal are left to their own retries', async () => {
    quiet()
    const { db, provider, stopped } = threeDue()
    const others: Row[] = [
      { ...pendingRow('asaas', userId, 'black-2026-member-annual-card', null), attempt_key: `rail:renewal-price:${userId}:black-2026-member-annual-card`, event_type: 'renewal-price', subscription_id: 'sub_a' },
      { ...pendingRow('asaas', userId, 'card', null), attempt_key: cardReplacementKey('sub_b'), event_type: CARD_REPLACED_EVENT, context: { removed: 'sub_b', replacedBy: 'sub_a', plan: 'card' } },
    ]
    db.attempts().push(...others.map((row) => ({ ...row })))
    await expect(round(db, provider, { limit: 10 })).resolves.toMatchObject({ outcomes: [{ rail: 'asaas' }, { rail: 'woovi' }, { rail: 'asaas' }], left: 0 })
    expect(stopped()).toEqual(['INACTIVE', 'CANCELED', 'INACTIVE'])
    for (const row of others) expect(db.attempt('asaas', String(row.attempt_key))).toEqual(row)
    expect(provider.asaas.subscriptions.get('sub_b')?.deleted).toBe(false)
  })

  it('keeps to one account when it is asked to', async () => {
    quiet()
    const { db, provider, stopped } = threeDue()
    await expect(round(db, provider, { userId: otherUser, limit: 5 })).resolves.toMatchObject({ outcomes: [{ rail: 'asaas', result: 'done' }], left: 0 })
    expect(stopped()).toEqual(['ACTIVE', 'ACTIVE', 'INACTIVE'])
  })

  it('never throws: a database that cannot be read ends the round, and the rows wait', async () => {
    quiet()
    const { db, provider } = await refused('card')
    vi.setSystemTime(T0 + 6 * MINUTE)
    const pending = { ...db.attempt('asaas', cardKey)! }
    Object.assign(db.failing, { table: 'billing_attempts', op: 'select' })
    await expect(round(db, provider)).resolves.toEqual({ outcomes: [], left: 0 })
    expect(db.attempt('asaas', cardKey)).toEqual(pending)
    expect(console.error).toHaveBeenCalledWith('[membership-rails] rail replacement retry stopped', 'rail-replacements-read-failed:XX000')
  })

  /** woovi-reconcile with an empty Woovi queue, as the cron calls it. */
  function reconcileWorker(db: MemoryDb) {
    const worker = loadEdgeFunction('woovi-reconcile', {
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
      '../_shared/billing.ts': billing,
      '../_shared/brPlans.ts': brPlans,
      '../_shared/discord.ts': discord,
      '../_shared/membershipRails.ts': membershipRails,
      '../_shared/railReplacementRetry.ts': railReplacementRetry,
      '../_shared/memberTrial.ts': memberTrial,
      '../_shared/promoCharges.ts': promoCharges,
      '../_shared/stripeMemberRail.ts': stripeMemberRail,
      '../_shared/woovi.ts': { ...woovi, wooviApiRequest: () => { throw new Error('unexpected Woovi call') } },
      '../_shared/wooviBilling.ts': wooviBilling,
      '../_shared/patronUpgrade.ts': patronUpgrade,
      '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
      '../_shared/wooviCron.ts': wooviCron,
    }, env)
    return () => worker(new Request('https://functions.example.invalid/woovi-reconcile', {
      method: 'POST', headers: { 'x-cron-secret': env.WOOVI_CRON_SECRET }, body: '{"limit":12}',
    }))
  }

  it('rides on woovi-reconcile, which answers the same whether Asaas accepts or is down', async () => {
    quiet()
    const { db, provider } = await refused('card')
    db.rpc.mockImplementation(async () => ({ data: [], error: null }))
    vi.stubGlobal('fetch', provider.fetchImpl)
    const tick = reconcileWorker(db)

    vi.setSystemTime(T0 + 6 * MINUTE)
    const down = await tick()
    expect(down.status).toBe(200)
    expect(await down.json()).toMatchObject({ ok: true, railsStopped: 0, railStopsLeft: 0 })
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('ACTIVE')
    expect(db.attempt('asaas', cardKey)).toMatchObject({ provider_status: RAIL_STEP_FAILED, context: { retries: 1 } })

    provider.quirks.pauseRefused = false
    vi.setSystemTime(T0 + 20 * MINUTE)
    const up = await tick()
    expect(up.status).toBe(200)
    expect(await up.json()).toMatchObject({ ok: true, claimed: 0, railsStopped: 1, railStopsLeft: 0 })
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('INACTIVE')
    // The worker's own RPCs only: the renewal guard and the queue claim. No grant.
    expect(grants(db)).toEqual(['grant_billing_entitlement'])
  })

  it('gets two rails of a woovi-reconcile run, and the answer says how many due ones it left', async () => {
    quiet()
    const { db, provider, stopped } = threeDue()
    db.rpc.mockImplementation(async (name: string) => ({ data: name === 'mark_woovi_subscription_canceled' ? true : [], error: null }))
    vi.stubGlobal('fetch', provider.fetchImpl)
    const response = await reconcileWorker(db)()
    expect(await response.json()).toMatchObject({ ok: true, railsStopped: 2, railStopsLeft: 1 })
    expect(stopped()).toEqual(['INACTIVE', 'CANCELED', 'ACTIVE'])
    expect(await (await reconcileWorker(db)()).json()).toMatchObject({ ok: true, railsStopped: 1, railStopsLeft: 0 })
    expect(stopped()).toEqual(['INACTIVE', 'CANCELED', 'INACTIVE'])
  })

  /**
   * asaas-reconcile as the browser of `caller` calls it (null: no session). It answers before the
   * rails run: `background` holds what it handed to the edge runtime to finish after the answer.
   */
  function reconcileHandler(db: MemoryDb, caller: string | null = userId) {
    const background: Promise<unknown>[] = []
    vi.stubGlobal('EdgeRuntime', { waitUntil: (task: Promise<unknown>) => { background.push(task) } })
    const client = { ...db, auth: { getUser: async () => ({ data: { user: caller ? { id: caller, email } : null } }) } }
    const handler = loadEdgeFunction('asaas-reconcile', {
      '../_shared/errorLabel.ts': errorLabel,
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => client },
      '../_shared/asaasPayments.ts': asaasPayments,
      '../_shared/asaasPromoInvoice.ts': asaasPromoInvoice,
      '../_shared/billing.ts': billing,
      '../_shared/billingAudit.ts': billingAudit,
      '../_shared/membership.ts': membership,
      '../_shared/memberTrial.ts': memberTrial,
      '../_shared/membershipRails.ts': membershipRails,
      '../_shared/railReplacementRetry.ts': railReplacementRetry,
    }, env)
    const call = () => handler(new Request('https://functions.example.invalid/asaas-reconcile', { method: 'POST', body: '{}' })) as Promise<Response>
    /** The call, and then everything it left running. */
    const settled = async () => {
      const response = await call()
      await Promise.all(background)
      return response
    }
    return { call, settled, background }
  }

  it('rides on asaas-reconcile for the account that calls it, and for no other', async () => {
    quiet()
    const { db, provider, stopped } = threeDue()
    vi.stubGlobal('fetch', provider.fetchImpl)
    // The rail of the other account has waited longest: a run for every account would take it first.
    const stranger = db.attempt('asaas', railReplacementKey('asaas', otherUser, 'lifetime-patron'))!
    Object.assign(stranger, { created_at: at(T0 - MINUTE), updated_at: at(T0 - MINUTE) })

    // No session: nothing runs.
    const nobody = reconcileHandler(db, null)
    const anonymous = await nobody.settled()
    expect(anonymous.status).toBe(401)
    expect(nobody.background).toEqual([])
    expect(provider.calls).toEqual([])

    // The answer about the checkout is the one it always gave; the account's two rails stop.
    const response = await reconcileHandler(db).settled()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ paid: false, reason: 'no-checkout' })
    expect(stopped()).toEqual(['INACTIVE', 'CANCELED', 'ACTIVE'])
    expect(stranger).toMatchObject({ provider_status: RAIL_STEP_FAILED, updated_at: at(T0 - MINUTE) })
    expect(provider.calls.some((call) => call.includes('sub_b'))).toBe(false)
    expect(grants(db)).toEqual([])
  })

  it('keeps the wait of a step on asaas-reconcile: calling it again and again asks the provider nothing', async () => {
    quiet()
    const { db, provider } = await refused('card')
    vi.stubGlobal('fetch', provider.fetchImpl)
    const back = reconcileHandler(db)
    vi.setSystemTime(T0 + 6 * MINUTE)
    await back.settled()
    expect(db.attempt('asaas', cardKey)).toMatchObject({ provider_status: RAIL_STEP_FAILED, context: { retries: 1 } })
    const calls = provider.calls.length
    for (let again = 0; again < 5; again++) await back.settled()
    expect(provider.calls.length).toBe(calls)
    expect(db.attempt('asaas', cardKey)).toMatchObject({ context: { retries: 1 }, updated_at: at(T0 + 6 * MINUTE) })
  })

  /** A provider whose calls to `host` are taken and answered only when `release()` is called. */
  function heldAt(host: string, provider: ReturnType<typeof providers>) {
    let release = () => {}
    const open = new Promise<void>((resolve) => { release = resolve })
    const waiting: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.host === host) {
        waiting.push(`${init?.method ?? 'GET'} ${url.pathname}`)
        await open
      }
      return provider.fetchImpl(input, init)
    }) as typeof fetch
    return { fetchImpl, waiting, release }
  }
  const WAITED = 'the answer waited for the provider'
  /** The answer, or `WAITED` when it has not come after a second of real time. */
  const answerOf = (call: Promise<Response>) => Promise.race([call, new Promise<string>((resolve) => setTimeout(() => resolve(WAITED), 1_000))])

  it.each([
    { rail: 'mandate', slow: 'Woovi', host: 'api.woovi.com', first: 'GET /api/v1/subscriptions/mandate_pix' },
    { rail: 'card', slow: 'Asaas', host: 'api.asaas.com', first: 'GET /v3/subscriptions/sub_card' },
  ] as const)('answers the player at once on asaas-reconcile while $slow is slow, and the rail stops after the answer', async ({ rail, host, first }) => {
    quiet()
    const { db, provider } = await refused(rail)
    provider.quirks.pauseRefused = false
    provider.quirks.mandateCancelRefused = false
    const held = heldAt(host, provider)
    vi.stubGlobal('fetch', held.fetchImpl)
    vi.setSystemTime(T0 + 6 * MINUTE)
    const back = reconcileHandler(db)
    const key = rail === 'card' ? cardKey : mandateKey
    const stopped = () => rail === 'card' ? provider.asaas.subscriptions.get('sub_card')?.status : provider.mandates.get('mandate_pix') ?? 'ACTIVE'

    // The provider has the call and says nothing. The answer about the checkout comes all the same.
    const response = await answerOf(back.call())
    expect(response).not.toBe(WAITED)
    expect((response as Response).status).toBe(200)
    expect(await (response as Response).json()).toEqual({ paid: false, reason: 'no-checkout' })
    // The round was handed to the edge runtime, which keeps the worker alive until it ends.
    expect(back.background).toHaveLength(1)
    await vi.waitFor(() => expect(held.waiting).toEqual([first]))
    expect(stopped()).toBe('ACTIVE')
    expect(db.attempt(rail === 'card' ? 'asaas' : 'woovi', key)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, context: { retries: 0 } })

    // The player asks again while that round still runs: answered at once too, and no second round starts.
    expect(await answerOf(back.call())).not.toBe(WAITED)
    expect(back.background).toHaveLength(1)
    expect(held.waiting).toEqual([first])

    held.release()
    await expect(back.background[0]).resolves.toEqual({ outcomes: [{ attemptKey: key, rail: rail === 'card' ? 'asaas' : 'woovi', result: 'done' }], left: 0 })
    expect(stopped()).toBe(rail === 'card' ? 'INACTIVE' : 'CANCELED')
    expect(db.attempt(rail === 'card' ? 'asaas' : 'woovi', key)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE })
    // A later call finds nothing due, and the account's next round is free to start.
    await back.settled()
    expect(back.background).toHaveLength(2)
    expect(grants(db)).toEqual(['grant_billing_entitlement'])
  })

  it('still runs the round where the runtime gives nothing to hand it to', async () => {
    quiet()
    const { db, provider } = await refused('card')
    provider.quirks.pauseRefused = false
    vi.stubGlobal('fetch', provider.fetchImpl)
    vi.setSystemTime(T0 + 6 * MINUTE)
    const back = reconcileHandler(db)
    vi.stubGlobal('EdgeRuntime', undefined)
    expect((await back.call()).status).toBe(200)
    await vi.waitFor(() => expect(db.attempt('asaas', cardKey)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE }))
    expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('INACTIVE')
  })

  describe('asaas-admin-reconcile lists them, and with apply runs them', () => {
    function maintenance(db: MemoryDb) {
      const handler = loadEdgeFunction('asaas-admin-reconcile', {
        'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
        '../_shared/asaasCanceledCharges.ts': asaasCanceledCharges,
        '../_shared/errorLabel.ts': errorLabel,
        '../_shared/billing.ts': billing,
        '../_shared/asaasPayments.ts': asaasPayments,
        '../_shared/doubleCharge.ts': doubleCharge,
        '../_shared/membershipRails.ts': membershipRails,
        '../_shared/railReplacementRetry.ts': railReplacementRetry,
        '../_shared/trialCheckoutRecovery.ts': trialCheckoutRecovery,
        '../_shared/trialRestart.ts': trialRestart,
        '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
        '../_shared/trialCheckoutReport.ts': trialCheckoutReport,
        '../_shared/webhookSecret.ts': webhookSecret,
      }, env)
      return async (apply: boolean) => {
        const response = await handler(new Request('https://functions.example.invalid/asaas-admin-reconcile', {
          method: 'POST', headers: { Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` }, body: JSON.stringify({ railSteps: true, apply }),
        }))
        expect(response.status).toBe(200)
        return await response.json() as { steps: Row[]; replacements: Row[]; stepsLeft: number; replacementsLeft: number }
      }
    }
    /** A card subscription the retry still runs, and a mandate it gave up on a week ago. */
    function pendingAndGivenUp() {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(T0 + MINUTE)
      const db = memoryDb({
        profile: { asaas_subscription_id: 'sub_card', asaas_canceled: false, woovi_subscription_id: 'mandate_pix', woovi_canceled: false },
        attempts: [
          { ...pendingRow('asaas', userId, 'lifetime-member', 'sub_card'), error: 'asaas-subscription-pause-http-500' },
          {
            ...pendingRow('woovi', userId, 'lifetime-member', 'mandate_pix'), provider_status: RAIL_STEP_GAVE_UP,
            error: 'woovi-api-error (HTTP 500): Erro interno', context: { subscription: 'mandate_pix', retries: RAIL_RETRY_LIMIT },
            created_at: at(T0 - 9 * DAY_MS), updated_at: at(T0 - 7 * DAY_MS),
          },
        ],
      })
      const provider = providers(db)
      provider.subscription('sub_card', { pay_card_1: 'RECEIVED', pay_card_2: 'PENDING' })
      vi.stubGlobal('fetch', provider.fetchImpl)
      return { db, provider }
    }
    // What Asaas holds for the card subscription; the report may say more about its pending charge.
    const card = { value: 10, nextDueDate: '2026-12-05', status: 'ACTIVE', pendingPayments: 1 }

    it('previews without changing anything: each rail, how long it has failed and what the provider holds for it', async () => {
      quiet()
      const { db, provider } = pendingAndGivenUp()
      const rows = JSON.stringify(db.tables)
      const body = await maintenance(db)(false)
      expect(body.steps).toEqual([])
      expect(body.replacements).toEqual([
        {
          userId, rail: 'woovi', step: 'replace-woovi', plan: 'lifetime-member', subscriptionId: 'mandate_pix', state: 'gave-up',
          retries: RAIL_RETRY_LIMIT, error: 'woovi-api-error (HTTP 500): Erro interno', failedAt: at(T0 - 9 * DAY_MS), lastAttemptAt: at(T0 - 7 * DAY_MS),
          before: { status: 'ACTIVE' },
        },
        {
          userId, rail: 'asaas', step: 'replace-asaas', plan: 'lifetime-member', subscriptionId: 'sub_card', state: 'pending',
          retries: 0, error: 'asaas-subscription-pause-http-500', failedAt: at(T0), lastAttemptAt: at(T0), nextAttemptAt: at(T0 + 5 * MINUTE),
          before: expect.objectContaining(card),
        },
      ])
      expect(writes(provider.calls)).toEqual([])
      expect(JSON.stringify(db.tables)).toBe(rows)
    })

    it('with apply runs them now, due or not and given up or not, and reports the rail before and after', async () => {
      quiet()
      const { db, provider } = pendingAndGivenUp()
      const body = await maintenance(db)(true)
      expect(body.replacements).toEqual([
        expect.objectContaining({ rail: 'woovi', state: 'gave-up', before: { status: 'ACTIVE' }, result: 'done', after: { status: 'CANCELED' } }),
        expect.objectContaining({ rail: 'asaas', state: 'pending', before: expect.objectContaining(card), result: 'done', after: { ...card, status: 'INACTIVE', pendingPayments: 0 } }),
      ])
      expect(provider.asaas.subscriptions.get('sub_card')?.status).toBe('INACTIVE')
      expect(db.profile()).toMatchObject({ asaas_canceled: true, woovi_canceled: true })
      expect(db.attempt('asaas', cardKey)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE })
      expect(db.attempt('woovi', mandateKey)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE })
      expect(grants(db)).toEqual([])
      expect(body.replacementsLeft).toBe(0)
      // Nothing is left to list.
      expect((await maintenance(db)(false)).replacements).toEqual([])
    })

    it('lists the rail a new recurring plan took the place of too, and with apply runs it, given up or not', async () => {
      quiet()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(T0 + MINUTE)
      const cancel = (mandate: string, row: Row): Row => ({
        provider: 'woovi', attempt_key: mandateReplacementKey(mandate), user_id: userId, status: 'error', event_type: MANDATE_REPLACED_EVENT,
        error: 'woovi-api-error (HTTP 500): Erro interno', ...row,
      })
      const db = memoryDb({
        profile: { asaas_subscription_id: 'sub_new', asaas_canceled: false, woovi_subscription_id: 'mandate_old', woovi_canceled: false },
        attempts: [
          paidRow('sub_old', 'pay_old_1'),
          installmentRow('mandate_old', 'pix-recurring'),
          installmentRow('mandate_bank', 'pix-recurring'),
          // The removal of the earlier card subscription, given up a week ago.
          {
            provider: 'asaas', attempt_key: cardReplacementKey('sub_old'), user_id: userId, status: 'error', provider_status: RAIL_STEP_GAVE_UP,
            event_type: CARD_REPLACED_EVENT, error: 'asaas-subscription-delete-http-500 | internal_error: Erro interno.',
            context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card', retries: RAIL_RETRY_LIMIT },
            created_at: at(T0 - 9 * DAY_MS), updated_at: at(T0 - 7 * DAY_MS),
          },
          // The cancel of a mandate the payer ended in the bank app, given up before anything read it at Woovi.
          cancel('mandate_bank', {
            provider_status: RAIL_STEP_GAVE_UP, context: { removed: 'mandate_bank', replacedBy: 'sub_new', plan: 'card', retries: RAIL_RETRY_LIMIT },
            created_at: at(T0 - 5 * DAY_MS), updated_at: at(T0 - 3 * DAY_MS),
          }),
          // And the cancel of a mandate that still lives, in the retry's hands.
          cancel('mandate_old', {
            provider_status: RAIL_STEP_FAILED, context: { removed: 'mandate_old', replacedBy: 'sub_new', plan: 'card', retries: 2 },
            created_at: at(T0 - 60 * MINUTE), updated_at: at(T0),
          }),
        ],
      })
      const provider = providers(db)
      provider.subscription('sub_old', { pay_old_1: 'RECEIVED', pay_old_2: 'PENDING' })
      provider.subscription('sub_new', { pay_new_1: 'CONFIRMED' })
      provider.mandates.set('mandate_bank', 'CANCELED')
      vi.stubGlobal('fetch', provider.fetchImpl)
      const rows = JSON.stringify(db.tables)

      const preview = await maintenance(db)(false)
      expect(preview.replacements).toEqual([
        {
          userId, rail: 'asaas', step: 'CARD_REPLACED', plan: 'card', subscriptionId: 'sub_old', state: 'gave-up', retries: RAIL_RETRY_LIMIT,
          error: 'asaas-subscription-delete-http-500 | internal_error: Erro interno.', failedAt: at(T0 - 9 * DAY_MS), lastAttemptAt: at(T0 - 7 * DAY_MS),
          before: expect.objectContaining({ status: 'ACTIVE', pendingPayments: 1 }),
        },
        {
          userId, rail: 'woovi', step: 'MANDATE_REPLACED', plan: 'card', subscriptionId: 'mandate_bank', state: 'gave-up', retries: RAIL_RETRY_LIMIT,
          error: 'woovi-api-error (HTTP 500): Erro interno', failedAt: at(T0 - 5 * DAY_MS), lastAttemptAt: at(T0 - 3 * DAY_MS),
          before: { status: 'CANCELED' },
        },
        {
          userId, rail: 'woovi', step: 'MANDATE_REPLACED', plan: 'card', subscriptionId: 'mandate_old', state: 'pending', retries: 2,
          error: 'woovi-api-error (HTTP 500): Erro interno', failedAt: at(T0 - 60 * MINUTE), lastAttemptAt: at(T0), nextAttemptAt: at(T0 + 60 * MINUTE),
          before: { status: 'ACTIVE' },
        },
      ])
      expect(writes(provider.calls)).toEqual([])
      expect(JSON.stringify(db.tables)).toBe(rows)

      const applied = await maintenance(db)(true)
      expect(applied.replacements.map((entry) => [entry.subscriptionId, entry.state, entry.result])).toEqual([
        ['sub_old', 'gave-up', 'done'], ['mandate_bank', 'gave-up', 'closed'], ['mandate_old', 'pending', 'done'],
      ])
      expect(applied.replacements[2].after).toEqual({ status: 'CANCELED' })
      expect(applied.replacementsLeft).toBe(0)
      // The subscription is removed and the living mandate cancelled; the one that had ended is asked nothing.
      expect(writes(provider.calls)).toEqual(['DELETE /v3/subscriptions/sub_old', 'PUT /api/v1/subscriptions/mandate_old/cancel'])
      expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
      expect(provider.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', deleted: false })
      expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({ status: 'canceled', provider_status: 'DELETED', error: null })
      expect(db.attempt('woovi', mandateReplacementKey('mandate_bank'))).toMatchObject({
        status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'woovi-subscription-canceled',
      })
      expect(db.attempt('woovi', mandateReplacementKey('mandate_old'))).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
      expect(grants(db)).toEqual([])
      // Nothing is left to list.
      expect((await maintenance(db)(false)).replacements).toEqual([])
    })

    it('with apply counts one more failed retry on a removal it gave up on, and leaves it given up', async () => {
      quiet()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(T0 + MINUTE)
      const db = memoryDb({
        profile: { asaas_subscription_id: 'sub_new', asaas_canceled: false },
        attempts: [paidRow('sub_old', 'pay_old_1'), {
          provider: 'asaas', attempt_key: cardReplacementKey('sub_old'), user_id: userId, status: 'error', provider_status: RAIL_STEP_GAVE_UP,
          event_type: CARD_REPLACED_EVENT, error: 'refused', context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card', retries: RAIL_RETRY_LIMIT },
          created_at: at(T0 - 9 * DAY_MS), updated_at: at(T0 - 7 * DAY_MS),
        }],
      })
      const provider = providers(db)
      provider.subscription('sub_old')
      provider.asaas.refuse.remove = true
      vi.stubGlobal('fetch', provider.fetchImpl)
      const body = await maintenance(db)(true)
      expect(body.replacements).toEqual([expect.objectContaining({ step: 'CARD_REPLACED', state: 'gave-up', result: 'failed' })])
      expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({
        status: 'error', provider_status: RAIL_STEP_GAVE_UP, context: { removed: 'sub_old', retries: RAIL_RETRY_LIMIT + 1 },
        created_at: at(T0 - 9 * DAY_MS), updated_at: at(T0 + MINUTE),
      })
    })

    it('with apply starts no rail once the 100 s of the call have passed, says how many it left, and the next call takes them first', async () => {
      quiet()
      const { db, provider, stopped } = threeDue()
      // Asaas and Woovi answer what they are asked at once and take a minute to answer each change.
      const slow = { seconds: 60 }
      vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') vi.setSystemTime(Date.now() + slow.seconds * 1000)
        return provider.fetchImpl(input, init)
      }) as typeof fetch)
      const third = railReplacementKey('asaas', otherUser, 'lifetime-patron')
      const untouched = structuredClone(db.attempt('asaas', third))

      // The card subscription ends 60 s into the call and the mandate 120 s into it: the third rail does not start.
      const body = await maintenance(db)(true)
      expect(body.replacements.map((entry) => [entry.rail, entry.subscriptionId, entry.result])).toEqual([
        ['asaas', 'sub_a', 'done'], ['woovi', 'mandate_a', 'done'], ['asaas', 'sub_b', undefined],
      ])
      expect(body.replacementsLeft).toBe(1)
      expect(body.stepsLeft).toBe(0)
      expect(stopped()).toEqual(['INACTIVE', 'CANCELED', 'ACTIVE'])
      // The one it left was read before the time ended, was asked nothing more, and its row is as it was.
      expect(body.replacements[2]).toMatchObject({ state: 'pending', before: { status: 'ACTIVE' } })
      expect(body.replacements[2]).not.toHaveProperty('after')
      expect(writes(provider.calls).some((made) => made.includes('sub_b'))).toBe(false)
      expect(db.attempt('asaas', third)).toEqual(untouched)
      // No provider is read once the time has passed, so the rails that ran say so instead of `after`.
      expect(body.replacements[0].after).toEqual({ readError: 'not-read-out-of-time' })
      expect(body.replacements[1].after).toEqual({ readError: 'not-read-out-of-time' })

      // The next call lists the one that was left, and runs it.
      slow.seconds = 1
      const next = await maintenance(db)(true)
      expect(next.replacements).toEqual([expect.objectContaining({ rail: 'asaas', subscriptionId: 'sub_b', result: 'done', after: expect.objectContaining({ status: 'INACTIVE' }) })])
      expect(next.replacementsLeft).toBe(0)
      expect(stopped()).toEqual(['INACTIVE', 'CANCELED', 'INACTIVE'])
    })

    it('a rail that fails goes behind the ones the call left, so no rail waits behind one that keeps failing', async () => {
      quiet()
      const { db, provider, stopped } = threeDue()
      provider.quirks.pauseRefused = true
      // Asaas refuses the first rail after a minute and a half; the mandate ends past the 100 s.
      vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') vi.setSystemTime(Date.now() + 90_000)
        return provider.fetchImpl(input, init)
      }) as typeof fetch)
      const first = await maintenance(db)(true)
      expect(first.replacements.map((entry) => [entry.subscriptionId, entry.result])).toEqual([['sub_a', 'failed'], ['mandate_a', 'done'], ['sub_b', undefined]])
      expect(first.replacementsLeft).toBe(1)
      // The next call starts with the rail that was left; the one that failed comes after it, 90 s in.
      provider.quirks.pauseRefused = false
      const next = await maintenance(db)(true)
      expect(next.replacements.map((entry) => [entry.subscriptionId, entry.result])).toEqual([['sub_b', 'done'], ['sub_a', 'done']])
      expect(next.replacementsLeft).toBe(0)
      expect(stopped()).toEqual(['INACTIVE', 'CANCELED', 'INACTIVE'])
    })
  })
})

describe('from the checkout to the webhook: a second purchase by card leaves one subscription', () => {
  it('opens the checkout, takes the paid webhook and ends with the earlier subscription removed', async () => {
    quiet()
    // The account of the list: its card subscription still charges, its access ran out, it buys again.
    const db = memoryDb({
      profile: { paid: false, paid_until: new Date(Date.now() - DAY_MS).toISOString(), asaas_subscription_id: 'sub_old', asaas_canceled: false },
      attempts: [paidRow('sub_old', 'pay_old_1')],
    })
    const provider = providers(db)
    provider.subscription('sub_old', { pay_old_1: 'RECEIVED', pay_old_2: 'PENDING' })
    vi.stubGlobal('fetch', provider.fetchImpl)

    const opened = await openCheckout(db, 'card')
    expect(await opened.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_1' })
    // Opening the checkout stops nothing: only a paid subscription takes the place of the earlier one.
    expect(provider.asaas.subscriptions.get('sub_old')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.calls).toEqual(['POST /v3/checkouts'])

    // The buyer pays on the hosted page: Asaas creates the subscription and confirms its first charge.
    provider.subscription('sub_new', { pay_new_1: 'CONFIRMED', pay_new_2: 'PENDING' })
    const confirmed = await webhook(db, 'PAYMENT_CONFIRMED', cardPayment('pay_new_1', 'sub_new', 'chk_1'))
    expect(confirmed.status).toBe(200)

    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_new', asaas_canceled: false })
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThan(Date.now() + 32 * DAY_MS)
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_old_2')?.deleted).toBe(true)
    expect(provider.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.attempt('asaas', 'payment:pay_new_1')).toMatchObject({ status: 'approved', plan: 'card', subscription_id: 'sub_new' })
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({
      status: 'canceled', provider_status: 'DELETED', context: { removed: 'sub_old', replacedBy: 'sub_new', plan: 'card' },
    })

    // Asaas tells the webhook about what it removed. Those events are recorded and grant or revoke nothing.
    const until = db.profile().paid_until
    for (const event of ['PAYMENT_DELETED', 'SUBSCRIPTION_DELETED']) {
      const told = await webhook(db, event, { id: 'pay_old_2', subscription: 'sub_old', status: 'PENDING', value: 10, deleted: true })
      expect(told.status).toBe(200)
    }
    expect(db.profile()).toMatchObject({ paid: true, paid_until: until, asaas_subscription_id: 'sub_new', asaas_canceled: false })

    // The renewal of the new subscription, a month later: one charge, one grant, no provider write.
    const writes = provider.calls.filter((call) => !call.startsWith('GET')).length
    provider.asaas.payments.get('pay_new_2')!.status = 'CONFIRMED'
    expect((await webhook(db, 'PAYMENT_CONFIRMED', cardPayment('pay_new_2', 'sub_new', 'chk_1'))).status).toBe(200)
    expect(provider.calls.filter((call) => !call.startsWith('GET')).length).toBe(writes)
    expect(db.profile().asaas_subscription_id).toBe('sub_new')
  })
})

// ─── 5. A change of rail between the card (Asaas) and Pix Automático (Woovi) ───

type MandatePlan = 'pix-recurring' | 'patron-pix-recurring' | 'patron-pix-recurring-lifetime-member'
type CardPlan = 'card' | 'card-annual' | 'patron-card' | 'patron-card-lifetime-member'

const planOf = (key: string) => BR_CHECKOUT_PLANS[key as keyof typeof BR_CHECKOUT_PLANS]
const providerWrites = (calls: string[]) => calls.filter((call) => !call.startsWith('GET'))

/** What billing recorded for a Pix Automático mandate: a paid installment of the plan it bills. */
function installmentRow(mandate: string, plan: MandatePlan, owner = userId): Row {
  return {
    provider: 'woovi', attempt_key: `payment:inst_${mandate}_1`, user_id: owner, payment_id: `inst_${mandate}_1`,
    subscription_id: mandate, plan, tier: planOf(plan).tier, status: 'approved', amount: planOf(plan).amount,
    created_at: '2026-10-05T15:00:00.000Z', updated_at: '2026-10-05T15:00:00.000Z',
  }
}

/** What Woovi sends once an installment of a mandate is paid. */
function installmentPaid(correlationID: string, mandate: string, cents: number, number = 1): Row {
  const at = new Date().toISOString()
  return {
    event: 'PIX_AUTOMATIC_COBR_COMPLETED', status: 'COMPLETED', correlationID, globalID: `inst_${mandate}_${number}`,
    paymentSubscriptionGlobalID: mandate, value: cents, installmentNumber: number, createdAt: at, dateGenerateCharge: at,
    cobr: { status: 'COMPLETED', value: cents },
  }
}

function pixCheckoutHandler(db: MemoryDb) {
  return loadEdgeFunction('woovi-checkout', {
    '../_shared/errorLabel.ts': errorLabel,
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/promoCharges.ts': promoCharges,
    '../_shared/roomGift.ts': roomGift,
    '../_shared/woovi.ts': woovi,
  }, env)
}

const pixAttempt = '00000000-0000-4000-8000-0000000000a1'
const pixCorrelation = `${userId}:${pixAttempt}`
const payer = {
  name: 'Ana Lima', taxID: '123.456.789-09', phone: '11999990000',
  address: { zipcode: '01310-100', street: 'Avenida Paulista', number: '1000', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' },
}
const openPixCheckout = (db: MemoryDb, plan: string, extra: Row = {}) =>
  pixCheckoutHandler(db)(new Request('https://example.invalid/woovi-checkout', {
    method: 'POST', body: JSON.stringify({ plan, attemptId: pixAttempt, customer: payer, ...extra }),
  }))

describe('which plans change the rail, and which rail a change ends', () => {
  it('counts every plain plan that bills by itself as a change of rail, and no other', () => {
    const switching = Object.values(BR_CHECKOUT_PLANS).filter(brPlanSwitchesRail).map((plan) => plan.key).sort()
    expect(switching).toEqual([
      'card', 'card-annual', 'patron-card', 'patron-card-lifetime-member',
      'patron-pix-recurring', 'patron-pix-recurring-lifetime-member', 'pix-recurring',
    ])
    // The plans that stop the rails under their own rule are not switches, whatever they bill on.
    for (const key of BR_RAIL_REPLACING_PLAN_KEYS) expect(brPlanSwitchesRail(planOf(key)), key).toBe(false)
  })

  it('ends the rail the new plan covers: a Patrono plan ends both tiers, a member plan the member rail only', () => {
    const ends = (key: string) => (['member', 'patron', null] as const).map((railTier) => brRailSwitchEnds(planOf(key), railTier))
    // Patrono includes the membership: the member rail ends with the Patrono one.
    for (const key of ['patron-card', 'patron-card-lifetime-member', 'patron-pix-recurring', 'patron-pix-recurring-lifetime-member']) {
      expect(ends(key), key).toEqual([true, true, false])
    }
    // Never the other way round: a member plan leaves the Patrono rail running.
    for (const key of ['card', 'card-annual', 'pix-recurring']) expect(ends(key), key).toEqual([true, false, false])
    // Every plan that changes the rail is in one of the two lists, and a rail nothing tells the
    // tier of (also one billing never tied to the account) is never ended.
    for (const plan of Object.values(BR_CHECKOUT_PLANS).filter(brPlanSwitchesRail)) {
      expect(brRailSwitchEnds(plan, 'member'), plan.key).toBe(true)
      expect(brRailSwitchEnds(plan, 'patron'), plan.key).toBe(plan.tier === 'patron')
      expect(brRailSwitchEnds(plan, null), plan.key).toBe(false)
    }
  })
})

describe('asaas-checkout records the Pix Automático mandate the account pays on', () => {
  it('names it on the attempt of every plain card plan, next to the card subscription when there is one', async () => {
    for (const plan of ['card', 'card-annual', 'patron-card']) {
      const db = memoryDb({ profile: { woovi_subscription_id: 'mandate_old', woovi_canceled: false } })
      vi.stubGlobal('fetch', providers(db).fetchImpl)
      expect((await openCheckout(db, plan)).status, plan).toBe(200)
      expect(db.attempt('asaas', 'checkout:chk_1'), plan).toMatchObject({ plan, status: 'started', user_id: userId })
      expect(db.attempt('asaas', 'checkout:chk_1')?.context, plan).toEqual({ replaces: { woovi: 'mandate_old' } })
    }
    const both = memoryDb({ profile: { asaas_subscription_id: 'sub_old', woovi_subscription_id: 'mandate_old', woovi_canceled: false } })
    vi.stubGlobal('fetch', providers(both).fetchImpl)
    expect((await openCheckout(both, 'card')).status).toBe(200)
    expect(both.attempt('asaas', 'checkout:chk_1')?.context).toEqual({ replaces: { asaas: 'sub_old', woovi: 'mandate_old' } })
  })

  it('does not name a mandate that was cancelled, nor any mandate for a Pix charge', async () => {
    const canceled = memoryDb({ profile: { woovi_subscription_id: 'mandate_old', woovi_canceled: true } })
    vi.stubGlobal('fetch', providers(canceled).fetchImpl)
    expect((await openCheckout(canceled, 'card')).status).toBe(200)
    expect(canceled.attempt('asaas', 'checkout:chk_1')?.context).toBeUndefined()

    const pix = memoryDb({ profile: { woovi_subscription_id: 'mandate_old', woovi_canceled: false } })
    vi.stubGlobal('fetch', providers(pix).fetchImpl)
    expect((await openCheckout(pix, 'pix')).status).toBe(200)
    expect(pix.attempt('asaas', 'checkout:chk_1')?.context).toBeUndefined()
  })

  it('never reads the mandate from the request', async () => {
    const db = memoryDb({ profile: { woovi_subscription_id: 'mandate_old', woovi_canceled: false } })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    const response = await checkoutHandler(db)(new Request('https://example.invalid/asaas-checkout', {
      method: 'POST',
      body: JSON.stringify({ plan: 'card', origin: 'https://38zero.com.br', replaces: { woovi: 'mandate_of_someone_else' }, mandate: 'mandate_of_someone_else' }),
    }))
    expect(response.status).toBe(200)
    expect(db.attempt('asaas', 'checkout:chk_1')?.context).toEqual({ replaces: { woovi: 'mandate_old' } })
  })
})

describe('woovi-checkout records the card subscription the account holds', () => {
  const claimKey = `attempt:${pixCorrelation}`

  it('names it on the attempt of every Pix Automático plan, whatever the profile says about its state', async () => {
    quiet()
    for (const [plan, canceled] of [['pix-recurring', false], ['patron-pix-recurring', true], ['patron-pix-recurring-lifetime-member', false]] as const) {
      const db = memoryDb({ profile: { asaas_subscription_id: 'sub_card', asaas_canceled: canceled } })
      const provider = providers(db)
      vi.stubGlobal('fetch', provider.fetchImpl)
      const response = await openPixCheckout(db, plan)
      expect(response.status, plan).toBe(200)
      expect(await response.json(), plan).toMatchObject({ ok: true, plan, brCode: 'emv-of-mandate_1' })
      expect(db.attempt('woovi', claimKey), plan).toMatchObject({
        plan, status: 'started', user_id: userId, subscription_id: 'mandate_1', context: { replaces: { asaas: 'sub_card' } },
      })
      // Opening the checkout changes nothing at Asaas: only a paid installment does.
      expect(provider.calls.filter((call) => call.includes('/v3/')), plan).toEqual([])
    }
  })

  it('says so when the account holds no card subscription, and records nothing for a one-off Pix', async () => {
    quiet()
    for (const plan of ['pix-recurring', 'patron-pix-recurring', 'patron-pix-recurring-lifetime-member']) {
      const first = memoryDb()
      vi.stubGlobal('fetch', providers(first).fetchImpl)
      expect((await openPixCheckout(first, plan)).status, plan).toBe(200)
      expect(first.attempt('woovi', claimKey), plan).toMatchObject({ plan, subscription_id: 'mandate_1' })
      expect(first.attempt('woovi', claimKey)?.context, plan).toEqual({ replaces: null })
    }

    const oneOff = memoryDb({ profile: { asaas_subscription_id: 'sub_card', asaas_canceled: false } })
    vi.stubGlobal('fetch', providers(oneOff).fetchImpl)
    expect((await openPixCheckout(oneOff, 'pix')).status).toBe(200)
    expect(oneOff.attempt('woovi', claimKey)).toMatchObject({ plan: 'pix', payment_id: 'charge_pix_1' })
    expect(oneOff.attempt('woovi', claimKey)?.context).toBeUndefined()
  })

  it('never reads the subscription from the request', async () => {
    quiet()
    const db = memoryDb({ profile: { asaas_subscription_id: 'sub_card' } })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    const response = await openPixCheckout(db, 'pix-recurring', { replaces: { asaas: 'sub_of_someone_else' }, previous: 'sub_of_someone_else' })
    expect(response.status).toBe(200)
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { asaas: 'sub_card' } })
  })

  it('forgets the card subscription an earlier checkout of the same attempt named, once the account holds none', async () => {
    quiet()
    // The attempt id repeats per plan: the same row serves every checkout of the plan in this browser.
    const db = memoryDb({ profile: { asaas_subscription_id: 'sub_a' }, attempts: [paidRow('sub_a', 'pay_a_1')] })
    const provider = providers(db)
    provider.subscription('sub_a', { pay_a_1: 'RECEIVED', pay_a_2: 'PENDING' })
    vi.stubGlobal('fetch', provider.fetchImpl)
    expect((await openPixCheckout(db, 'pix-recurring')).status).toBe(200)
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { asaas: 'sub_a' } })

    // The account no longer holds a card subscription when it opens the code again.
    db.profile().asaas_subscription_id = null
    expect((await openPixCheckout(db, 'pix-recurring')).status).toBe(200)
    expect(db.attempt('woovi', claimKey)).toMatchObject({ status: 'started', subscription_id: 'mandate_1', context: { replaces: null } })

    // Paid: the installment names no subscription, so Asaas is asked nothing.
    await expect(processWooviPayment(db as never, installmentPaid(pixCorrelation, 'mandate_1', 1000), { railDeps: provider.deps }))
      .resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls.filter((call) => call.includes('/v3/'))).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_a')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.attempt('asaas', cardReplacementKey('sub_a'))).toBeUndefined()
  })

  it('keeps what other rules wrote on the context of the attempt, with or without a card subscription', async () => {
    quiet()
    // The context is one object: how the mandate starts, the room of a gift and this rail share it.
    const start = { mode: 'deferred', firstChargeAt: '2026-12-20' }
    // The checkout refuses a deferred start too close to its first charge, so the clock stays on the
    // day of the attempt, weeks before that charge (the root afterEach puts the real clock back).
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-11-18T15:00:00.000Z'))
    expect(woovi.wooviDeferredStartStale({ mode: 'deferred', firstChargeAt: start.firstChargeAt })).toBe(false)
    const seeded = (profile: Row, status = 'started') => memoryDb({
      profile,
      attempts: [{
        provider: 'woovi', attempt_key: claimKey, user_id: userId, email, checkout_id: pixCorrelation, plan: 'pix-recurring',
        tier: 'member', lifetime: false, amount: 10, status, provider_status: 'CREATED',
        context: { recurringStart: start, replaces: { asaas: 'sub_before' }, note: 'kept' },
        created_at: '2026-11-18T12:00:00.000Z', updated_at: '2026-11-18T12:00:00.000Z',
      }],
    })
    const held = seeded({ asaas_subscription_id: 'sub_card' })
    vi.stubGlobal('fetch', providers(held).fetchImpl)
    expect((await openPixCheckout(held, 'pix-recurring')).status).toBe(200)
    expect(held.attempt('woovi', claimKey)?.context).toEqual({ recurringStart: start, replaces: { asaas: 'sub_card' }, note: 'kept' })

    const none = seeded({})
    vi.stubGlobal('fetch', providers(none).fetchImpl)
    expect((await openPixCheckout(none, 'pix-recurring')).status).toBe(200)
    expect(none.attempt('woovi', claimKey)?.context).toEqual({ recurringStart: start, replaces: null, note: 'kept' })

    // A paid attempt keeps every key as it was, the rail included.
    const paid = seeded({}, 'approved')
    vi.stubGlobal('fetch', providers(paid).fetchImpl)
    await openPixCheckout(paid, 'pix-recurring')
    expect(paid.attempt('woovi', claimKey)?.context).toEqual({ recurringStart: start, replaces: { asaas: 'sub_before' }, note: 'kept' })
  })

  it('keeps the sale and the context as it was when the attempt cannot be read for the rail', async () => {
    quiet()
    const db = memoryDb({
      profile: { asaas_subscription_id: 'sub_card' },
      attempts: [{
        provider: 'woovi', attempt_key: claimKey, user_id: userId, email, checkout_id: pixCorrelation, plan: 'pix-recurring',
        tier: 'member', lifetime: false, amount: 10, status: 'started', provider_status: 'CREATED',
        context: { recurringStart: { mode: 'now', append: true } },
        created_at: '2026-11-18T12:00:00.000Z', updated_at: '2026-11-18T12:00:00.000Z',
      }],
    })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    const select = db.from.bind(db)
    let reads = 0
    // The third read of billing_attempts in the checkout: its own attempt, the open one, then the context.
    vi.spyOn(db, 'from').mockImplementation((table: string) => {
      if (table === 'billing_attempts') {
        reads += 1
        Object.assign(db.failing, reads === 3 ? { table: 'billing_attempts', op: 'select' } : { table: undefined, op: undefined })
      }
      return select(table)
    })
    const response = await openPixCheckout(db, 'pix-recurring')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, brCode: 'emv-of-mandate_1' })
    // Nothing was written over what the row held.
    expect(db.attempt('woovi', claimKey)).toMatchObject({ subscription_id: 'mandate_1', context: { recurringStart: { mode: 'now', append: true } } })
    expect(db.attempt('woovi', claimKey)?.context).not.toHaveProperty('replaces')
  })

  it('follows the account while the mandate is unpaid, and never changes what a paid mandate replaced', async () => {
    quiet()
    const db = memoryDb({ profile: { asaas_subscription_id: 'sub_a' } })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    expect((await openPixCheckout(db, 'pix-recurring')).status).toBe(200)
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { asaas: 'sub_a' } })

    // The account bought another card subscription before it paid this code, and opens it again.
    db.profile().asaas_subscription_id = 'sub_b'
    expect((await openPixCheckout(db, 'pix-recurring')).status).toBe(200)
    expect(db.attempt('woovi', claimKey)).toMatchObject({ subscription_id: 'mandate_1', context: { replaces: { asaas: 'sub_b' } } })

    // Paid. Whatever card subscription the account holds later is newer than this mandate, and a
    // replay of its first installment must never reach it.
    db.attempt('woovi', claimKey)!.status = 'approved'
    db.profile().asaas_subscription_id = 'sub_c'
    await openPixCheckout(db, 'pix-recurring')
    expect(db.attempt('woovi', claimKey)).toMatchObject({ status: 'approved', context: { replaces: { asaas: 'sub_b' } } })
  })
})

describe('the first installment of a Pix Automático mandate removes the card subscription the new plan covers', () => {
  const correlation = `${userId}:00000000-0000-4000-8000-0000000000d1`
  /** An account that pays on a card subscription, and the mandate checkout that names it. */
  function switchToPix(options: {
    plan?: MandatePlan; price?: number; recorded?: string; fields?: Row; previous?: string | null; profile?: Row
  } = {}) {
    const plan = options.plan ?? 'pix-recurring'
    const previous = options.previous === undefined ? 'sub_card' : options.previous
    const db = memoryDb({
      profile: {
        paid: false, paid_until: new Date(Date.now() - 2 * DAY_MS).toISOString(), asaas_subscription_id: 'sub_card', asaas_canceled: false,
        ...options.profile,
      },
      attempts: [
        paidRow('sub_card', 'pay_card_1', options.recorded ?? 'card'),
        {
          provider: 'woovi', attempt_key: `attempt:${correlation}`, user_id: userId, email, checkout_id: correlation, plan,
          tier: planOf(plan).tier, lifetime: false, amount: planOf(plan).amount, status: 'started', subscription_id: 'mandate_new',
          ...(previous ? { context: { replaces: { asaas: previous } } } : {}),
        },
      ],
    })
    const provider = providers(db)
    provider.subscription('sub_card', { pay_card_1: 'RECEIVED', pay_card_2: 'OVERDUE', pay_card_3: 'PENDING' }, { value: options.price ?? 10, ...options.fields })
    const pay = (number = 1) =>
      processWooviPayment(db as never, installmentPaid(correlation, 'mandate_new', planOf(plan).amount * 100, number), { railDeps: provider.deps })
    return { db, provider, pay }
  }
  const replaced = (db: MemoryDb, id = 'sub_card') => db.attempt('asaas', cardReplacementKey(id))

  it('removes it at Asaas with the charges nobody paid, after the grant, and keeps what was paid', async () => {
    quiet()
    const { db, provider, pay } = switchToPix()

    await expect(pay()).resolves.toMatchObject({ state: 'paid', tier: 'member' })

    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_card_2')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_card_3')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_card_1')).toMatchObject({ status: 'RECEIVED', deleted: false })
    // One write, at Asaas, and the mandate that was just paid is never touched.
    expect(providerWrites(provider.calls)).toEqual(['DELETE /v3/subscriptions/sub_card'])
    expect(provider.calls.some((call) => call.startsWith('PUT') || call.includes('/api/v1/'))).toBe(false)
    // The access came first, and the month the installment paid is there.
    expect(db.timeline.indexOf('grant installment:inst_mandate_new_1')).toBeGreaterThanOrEqual(0)
    expect(db.timeline.indexOf('grant installment:inst_mandate_new_1')).toBeLessThan(db.timeline.indexOf('DELETE /v3/subscriptions/sub_card'))
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThan(Date.now() + 27 * DAY_MS)
    // The profile still names the card subscription, so it says that one no longer renews.
    expect(db.profile()).toMatchObject({
      paid: true, woovi_subscription_id: 'mandate_new', woovi_canceled: false, asaas_subscription_id: 'sub_card', asaas_canceled: true,
    })
    // One row tells it: which subscription was removed, which mandate replaced it, on which plan.
    expect(replaced(db)).toMatchObject({
      provider: 'asaas', attempt_key: 'subscription:sub_card:replaced', user_id: userId, status: 'canceled',
      provider_status: 'DELETED', event_type: CARD_REPLACED_EVENT, error: null,
      context: { removed: 'sub_card', replacedBy: 'mandate_new', plan: 'pix-recurring' },
    })
    expect(replaced(db)).not.toHaveProperty('subscription_id')
    expect(replaced(db)).not.toHaveProperty('amount')
  })

  it('takes no paid day away: a member with most of a paid year left gets the month after it', async () => {
    quiet()
    const until = new Date(Date.now() + 200 * DAY_MS).toISOString()
    const { db, provider, pay } = switchToPix({ price: 90, recorded: 'card-annual', profile: { paid: true, paid_until: until } })
    await expect(pay()).resolves.toMatchObject({ state: 'paid' })
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    expect(db.profile()).toMatchObject({ paid: true, paid_until: new Date(monthAfter(Date.parse(until))).toISOString() })
  })

  it.each([
    ['patron-pix-recurring', 30, 'patron-card'],
    ['patron-pix-recurring-lifetime-member', 20, 'patron-card-lifetime-member'],
    ['patron-pix-recurring', 20, 'patron-card-lifetime-member'],
  ] as const)('does the same between Patrono rails: %s takes the place of a card subscription of %i (%s)', async (plan, price, recorded) => {
    quiet()
    const patronUntil = new Date(Date.now() + 3 * DAY_MS).toISOString()
    const { db, provider, pay } = switchToPix({ plan, price, recorded, profile: { paid: true, paid_until: patronUntil, patron_until: patronUntil } })
    await expect(pay()).resolves.toMatchObject({ state: 'paid', tier: 'patron' })
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    expect(Date.parse(String(db.profile().patron_until))).toBeGreaterThan(Date.parse(patronUntil))
    expect(replaced(db)).toMatchObject({ status: 'canceled', context: { replacedBy: 'mandate_new', plan } })
  })

  it.each([
    ['patron-pix-recurring', 10, 'card'],
    ['patron-pix-recurring', 90, 'card-annual'],
    ['patron-pix-recurring-lifetime-member', 10, 'card'],
  ] as const)('Patrono takes the place of the membership: %s removes a member card subscription of %i (%s)', async (plan, price, recorded) => {
    quiet()
    // A member with paid days left, who subscribes to Patrono by Pix Automático.
    const memberUntil = new Date(Date.now() + 200 * DAY_MS).toISOString()
    const { db, provider, pay } = switchToPix({ plan, price, recorded, profile: { paid: true, paid_until: memberUntil } })

    await expect(pay()).resolves.toMatchObject({ state: 'paid', tier: 'patron' })

    expect(providerWrites(provider.calls)).toEqual(['DELETE /v3/subscriptions/sub_card'])
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_card_3')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_card_1')).toMatchObject({ status: 'RECEIVED', deleted: false })
    // After the grant: the Patrono month is there, and the member month goes after the days already paid.
    expect(db.timeline.indexOf('grant installment:inst_mandate_new_1')).toBeGreaterThanOrEqual(0)
    expect(db.timeline.indexOf('grant installment:inst_mandate_new_1')).toBeLessThan(db.timeline.indexOf('DELETE /v3/subscriptions/sub_card'))
    expect(Date.parse(String(db.profile().patron_until))).toBeGreaterThan(Date.now() + 27 * DAY_MS)
    expect(db.profile()).toMatchObject({
      paid: true, paid_until: new Date(monthAfter(Date.parse(memberUntil))).toISOString(), woovi_subscription_id: 'mandate_new', woovi_canceled: false,
      asaas_subscription_id: 'sub_card', asaas_canceled: true,
    })
    expect(replaced(db)).toMatchObject({
      status: 'canceled', provider_status: 'DELETED', event_type: CARD_REPLACED_EVENT, error: null,
      context: { removed: 'sub_card', replacedBy: 'mandate_new', plan },
    })
    // A replay of the installment and the next installment ask Asaas nothing.
    const asked = provider.calls.length
    await expect(pay()).resolves.toMatchObject({ state: 'duplicate' })
    await expect(pay(2)).resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls.length).toBe(asked)
  })

  it.each([
    ['pix-recurring', 30, 'patron-card', 'rail-bills-patron'],
    ['pix-recurring', 20, 'patron-card-lifetime-member', 'rail-bills-patron'],
  ] as const)('never the other way round: %s leaves a Patrono card subscription of %i (%s) charging', async (plan, price, recorded, reason) => {
    quiet()
    const { db, provider, pay } = switchToPix({ plan, price, recorded })

    await expect(pay()).resolves.toMatchObject({ state: 'paid' })

    expect(providerWrites(provider.calls)).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.asaas.payments.get('pay_card_3')).toMatchObject({ status: 'PENDING', deleted: false })
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_card', asaas_canceled: false, woovi_subscription_id: 'mandate_new' })
    // The decision is on record, with its reason, and a replay of the installment asks Asaas nothing.
    expect(replaced(db)).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_CLOSED, event_type: CARD_REPLACED_EVENT, error: reason,
      context: { removed: 'sub_card', replacedBy: 'mandate_new', plan },
    })
    const asked = provider.calls.length
    await expect(pay()).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.calls.length).toBe(asked)
  })

  it('reads the tier from the price the subscription holds now, and from billing when no plan has that price', async () => {
    quiet()
    // Sold as the member plan and moved to the Patrono price since: it bills Patrono.
    const upgraded = switchToPix({ price: 30, recorded: 'card' })
    await upgraded.pay()
    expect(upgraded.provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(false)
    expect(replaced(upgraded.db)).toMatchObject({ provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron' })
    // Sold as Patrono and moved down to the member price: it bills the membership.
    const downgraded = switchToPix({ price: 10, recorded: 'patron-card' })
    await downgraded.pay()
    expect(downgraded.provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    // A price of no plan: what billing recorded for the subscription says it.
    const odd = switchToPix({ price: 13, recorded: 'card' })
    await odd.pay()
    expect(odd.provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    const oddPatron = switchToPix({ price: 13, recorded: 'patron-card' })
    await oddPatron.pay()
    expect(oddPatron.provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(false)
    expect(replaced(oddPatron.db)).toMatchObject({ provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron' })
    // A Patrono mandate covers both tiers, so every one of those subscriptions ends under it.
    for (const [price, recorded] of [[30, 'card'], [10, 'patron-card'], [13, 'card'], [13, 'patron-card']] as const) {
      const patron = switchToPix({ plan: 'patron-pix-recurring', price, recorded })
      await patron.pay()
      expect(patron.provider.asaas.subscriptions.get('sub_card')?.deleted, `${price} ${recorded}`).toBe(true)
    }
  })

  it('leaves a card subscription nothing tells the tier of, also under a Patrono mandate', async () => {
    quiet()
    // Billing tied the subscription to the account on a row with no plan, and no plan has its price.
    for (const plan of ['pix-recurring', 'patron-pix-recurring'] as const) {
      const { db, provider, pay } = switchToPix({ plan, price: 13 })
      Object.assign(db.attempt('asaas', 'payment:pay_card_1')!, { plan: null, tier: null })
      await expect(pay()).resolves.toMatchObject({ state: 'paid' })
      expect(providerWrites(provider.calls), plan).toEqual([])
      expect(provider.asaas.subscriptions.get('sub_card'), plan).toMatchObject({ status: 'ACTIVE', deleted: false })
      expect(replaced(db), plan).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-tier-unknown' })
    }
  })

  it('runs once: a replay of the installment and every renewal ask Asaas nothing', async () => {
    quiet()
    const { provider, pay } = switchToPix()
    await pay()
    const after = provider.calls.length
    // woovi-reconcile reads the installments of a living mandate again every few hours.
    await expect(pay()).resolves.toMatchObject({ state: 'duplicate' })
    await expect(pay(2)).resolves.toMatchObject({ state: 'paid' })
    await expect(pay(2)).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.calls.length).toBe(after)
    expect(provider.calls.filter((call) => call.startsWith('DELETE'))).toHaveLength(1)
  })

  it('never runs on a renewal, even before the first installment was ever seen', async () => {
    quiet()
    const { provider, pay } = switchToPix()
    await expect(pay(2)).resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(false)
  })

  it('leaves alone a card subscription that no longer charges, says so once and asks nothing again', async () => {
    quiet()
    const asked = ['GET /v3/subscriptions/sub_card', 'GET /v3/subscriptions/sub_card']
    for (const [fields, reason] of [[{ status: 'INACTIVE' }, 'asaas-subscription-inactive'], [{ status: 'EXPIRED' }, 'asaas-subscription-expired']] as const) {
      const { db, provider, pay } = switchToPix({ fields })
      await expect(pay()).resolves.toMatchObject({ state: 'paid' })
      // Read before the grant, for the days paid on it, and after it.
      expect(provider.calls, reason).toEqual(asked)
      expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ ...fields, deleted: false })
      expect(replaced(db), reason).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: reason })
      // The profile names that subscription and not the mandate: it reads as not renewing.
      expect(db.profile().asaas_canceled, reason).toBe(true)
      await expect(pay()).resolves.toMatchObject({ state: 'duplicate' })
      expect(provider.calls, reason).toEqual(asked)
    }
  })

  /** The card subscription the grant was told this installment ends: its month then goes after the days paid on it. */
  const endedCardOf = async ({ db, pay }: ReturnType<typeof switchToPix>, number = 1) => {
    const rpc = vi.spyOn(db, 'rpc')
    await expect(pay(number)).resolves.toMatchObject({ state: 'paid' })
    const grant = rpc.mock.calls.find(([name]) => name === 'grant_billing_entitlement')
    rpc.mockRestore()
    return ((grant?.[1] as Row).p_profile_patch as Row)._asaas_replaces
  }

  it.each([
    ['a member card under a member mandate', {}, 'sub_card'],
    ['a member card under a Patrono mandate', { plan: 'patron-pix-recurring' }, 'sub_card'],
    ['a Patrono card under a Patrono mandate', { plan: 'patron-pix-recurring', price: 30, recorded: 'patron-card' }, 'sub_card'],
    ['a card already stopped at Asaas', { fields: { status: 'INACTIVE' } }, 'sub_card'],
    ['a Patrono card under a member mandate, which keeps charging', { price: 30, recorded: 'patron-card' }, undefined],
    ['a checkout that named no card', { previous: null }, undefined],
    ['a card billing never tied to the account', { previous: 'sub_of_nobody' }, undefined],
  ] as const)('tells the grant which card it ends: %s', async (_label, options, expected) => {
    quiet()
    expect(await endedCardOf(switchToPix(options))).toBe(expected)
  })

  it('tells the grant nothing about the card on a renewal, or when nothing tells its tier', async () => {
    quiet()
    expect(await endedCardOf(switchToPix(), 2)).toBeUndefined()
    const unknown = switchToPix({ price: 13 })
    Object.assign(unknown.db.attempt('asaas', 'payment:pay_card_1')!, { plan: null, tier: null })
    expect(await endedCardOf(unknown)).toBeUndefined()
  })

  it.each([
    ['card', 'sub_card'],
    ['patron-card', undefined],
  ] as const)('grants the installment when Asaas does not answer, by the plan billing recorded (%s)', async (recorded, expected) => {
    quiet()
    const account = switchToPix({ recorded })
    account.provider.deps.fetchImpl = async () => { throw new TypeError('network') }
    expect(await endedCardOf(account)).toBe(expected)
    expect(account.db.profile()).toMatchObject({ paid: true, woovi_subscription_id: 'mandate_new' })
  })

  it('grants the installment when billing cannot be read for the card', async () => {
    quiet()
    const { db, provider } = switchToPix()
    Object.assign(db.failing, { table: 'billing_attempts', op: 'select' })
    await expect(cardEndsWithMandate(db as never, { userId, plan: planOf('pix-recurring'), previous: 'sub_card', current: 'mandate_new' }, provider.deps)).resolves.toBe(false)
    expect(provider.calls).toEqual([])
  })

  it('goes by the decision on record without asking Asaas again', async () => {
    quiet()
    const { db, provider, pay } = switchToPix()
    await pay()
    const asked = provider.calls.length
    const ends = () => cardEndsWithMandate(db as never, { userId, plan: planOf('pix-recurring'), previous: 'sub_card', current: 'mandate_new' }, provider.deps)
    await expect(ends()).resolves.toBe(true)
    Object.assign(replaced(db)!, { status: 'ignored', provider_status: RAIL_STEP_CLOSED })
    await expect(ends()).resolves.toBe(false)
    expect(provider.calls.length).toBe(asked)
  })

  it('removes nothing when the checkout named no subscription (opened before this shipped, or no card subscription)', async () => {
    quiet()
    const { provider, pay } = switchToPix({ previous: null })
    await expect(pay()).resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(false)
  })

  it('removes nothing that billing never tied to this account', async () => {
    quiet()
    const { db, provider, pay } = switchToPix({ previous: 'sub_theirs' })
    db.attempts().push(paidRow('sub_theirs', 'pay_theirs_1', 'card', otherUser))
    provider.subscription('sub_theirs', { pay_theirs_1: 'RECEIVED', pay_theirs_2: 'PENDING' })
    await expect(pay()).resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_theirs')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(replaced(db, 'sub_theirs')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'asaas-subscription-not-of-account' })
  })

  it('keeps the installment and its access when Asaas refuses the removal, and a replay finishes it', async () => {
    quiet()
    const { db, provider, pay } = switchToPix()
    provider.asaas.refuse.remove = true

    await expect(pay()).resolves.toMatchObject({ state: 'paid' })

    expect(db.profile()).toMatchObject({ paid: true, woovi_subscription_id: 'mandate_new', asaas_canceled: false })
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(false)
    expect(replaced(db)).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, event_type: CARD_REPLACED_EVENT,
      error: 'asaas-subscription-delete-http-500 | internal_error: Erro interno.',
      context: { removed: 'sub_card', replacedBy: 'mandate_new', plan: 'pix-recurring' },
    })

    provider.asaas.refuse.remove = false
    await expect(pay()).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    expect(replaced(db)).toMatchObject({ status: 'canceled', provider_status: 'DELETED', error: null })
    expect(db.profile().asaas_canceled).toBe(true)
  })

  it('keeps the removal pending while the profile cannot be marked, and the next run marks it', async () => {
    quiet()
    const { db, provider, pay } = switchToPix()
    // The profile takes the grant (an RPC) and refuses the plain write that follows the removal.
    Object.assign(db.failing, { table: 'profiles', op: 'update' })
    await expect(pay()).resolves.toMatchObject({ state: 'paid' })
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    expect(db.profile().asaas_canceled).toBe(false)
    expect(replaced(db)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, error: 'asaas-cancel-flag-not-saved' })

    Object.assign(db.failing, { table: undefined, op: undefined })
    await expect(retryCardReplacements(db as never, provider.deps, { now: Date.now() + 6 * 60_000 })).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
    expect(db.profile()).toMatchObject({ asaas_subscription_id: 'sub_card', asaas_canceled: true })
    // Nothing is pending: the subscription is gone (Asaas no longer knows it) and the row says so.
    expect(replaced(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'asaas-subscription-not-found' })
    expect(provider.calls.filter((call) => call.startsWith('DELETE'))).toEqual(['DELETE /v3/subscriptions/sub_card'])
  })

  it('does not record a removal Asaas accepted and did not do', async () => {
    quiet()
    const { db, provider, pay } = switchToPix()
    provider.quirks.removalIgnored = true
    await expect(pay()).resolves.toMatchObject({ state: 'paid' })
    expect(replaced(db)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, error: 'asaas-subscription-not-removed' })
    expect(db.profile().asaas_canceled).toBe(false)
  })

  it('removes nothing while it cannot read what the subscription bills, leaves evidence, and the next run decides', async () => {
    quiet()
    // A price of no plan, so billing has to say what the subscription bills.
    const { db, provider } = switchToPix({ price: 13, recorded: 'card' })
    const step = () => replaceCardSubscription(db as never, {
      userId, plan: BR_CHECKOUT_PLANS['pix-recurring'], previous: 'sub_card', current: 'mandate_new',
    }, provider.deps)
    const select = db.from.bind(db)
    let reads = 0
    // The tier read is the third read of billing_attempts in the step (its own row, the owner, the tier).
    vi.spyOn(db, 'from').mockImplementation((table: string) => {
      if (table === 'billing_attempts' && ++reads === 3) Object.assign(db.failing, { table: 'billing_attempts', op: 'select' })
      return select(table)
    })
    await expect(step()).resolves.toBe('failed')
    expect(providerWrites(provider.calls)).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(false)
    expect(replaced(db)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, error: 'rail-tier-read-failed:XX000' })

    vi.mocked(db.from).mockRestore()
    Object.assign(db.failing, { table: undefined, op: undefined })
    await expect(step()).resolves.toBe('done')
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
  })

  it('does nothing for a one-off Pix, even on an attempt that names a card subscription', async () => {
    quiet()
    const db = memoryDb({
      profile: { asaas_subscription_id: 'sub_card', asaas_canceled: false },
      attempts: [paidRow('sub_card', 'pay_card_1'), {
        provider: 'woovi', attempt_key: `attempt:${correlation}`, user_id: userId, email, checkout_id: correlation, plan: 'pix',
        tier: 'member', lifetime: false, amount: 12, status: 'started', context: { replaces: { asaas: 'sub_card' } },
      }],
    })
    const provider = providers(db)
    provider.subscription('sub_card', { pay_card_1: 'RECEIVED', pay_card_2: 'PENDING' })
    await expect(processWooviPayment(db as never, {
      event: 'OPENPIX:CHARGE_COMPLETED',
      charge: { status: 'COMPLETED', value: 1200, correlationID: correlation, globalID: 'charge_pix', paidAt: new Date().toISOString() },
    }, { railDeps: provider.deps })).resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls).toEqual([])
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(false)
  })

  describe('and the scheduled billing worker runs a refused removal again, under the same rule', () => {
    const MINUTE = 60_000
    const T0 = Date.parse('2026-11-19T15:00:00.000Z')
    async function refused(plan: MandatePlan = 'pix-recurring') {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(T0)
      const account = switchToPix({ plan })
      account.provider.asaas.refuse.remove = true
      await expect(account.pay()).resolves.toMatchObject({ state: 'paid' })
      expect(replaced(account.db)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED })
      account.provider.asaas.refuse.remove = false
      return account
    }
    afterEach(() => { vi.useRealTimers() })

    it('removes the subscription once Asaas accepts, with no new grant', async () => {
      quiet()
      const { db, provider } = await refused()
      const grants = db.rpc.mock.calls.length
      const until = db.profile().paid_until
      vi.setSystemTime(T0 + 4 * MINUTE)
      await expect(retryCardReplacements(db as never, provider.deps)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
      vi.setSystemTime(T0 + 6 * MINUTE)
      await expect(retryCardReplacements(db as never, provider.deps)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
      expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
      expect(replaced(db)).toMatchObject({ status: 'canceled', provider_status: 'DELETED', error: null })
      expect(db.rpc.mock.calls.length).toBe(grants)
      expect(db.profile()).toMatchObject({ paid_until: until, asaas_canceled: true, woovi_subscription_id: 'mandate_new', woovi_canceled: false })
    })

    it('leaves the wait and the count of a pending removal to the retry when the installment is read again', async () => {
      quiet()
      const { db, provider, pay } = await refused()
      provider.asaas.refuse.remove = true
      vi.setSystemTime(T0 + 6 * MINUTE)
      await expect(retryCardReplacements(db as never, provider.deps)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
      const pending = { ...replaced(db)! }
      expect(pending).toMatchObject({
        status: 'error', provider_status: RAIL_STEP_FAILED,
        context: { removed: 'sub_card', replacedBy: 'mandate_new', plan: 'pix-recurring', retries: 1 },
        created_at: new Date(T0).toISOString(), updated_at: new Date(T0 + 6 * MINUTE).toISOString(),
      })
      // woovi-reconcile reads the paid installments of a living mandate again every six hours:
      // the removal runs, fails, and the row is as the retry left it.
      vi.setSystemTime(T0 + 6 * 60 * MINUTE)
      const calls = provider.calls.length
      await expect(pay()).resolves.toMatchObject({ state: 'duplicate' })
      expect(provider.calls.slice(calls)).toContain('DELETE /v3/subscriptions/sub_card')
      expect(replaced(db)).toEqual(pending)
    })

    it('removes the member subscription a Patrono mandate took the place of, whatever it bills by then', async () => {
      quiet()
      for (const price of [10, 30]) {
        const { db, provider } = await refused('patron-pix-recurring')
        provider.asaas.subscriptions.get('sub_card')!.value = price
        vi.setSystemTime(T0 + 6 * MINUTE)
        await expect(retryCardReplacements(db as never, provider.deps)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
        expect(provider.asaas.subscriptions.get('sub_card')?.deleted, String(price)).toBe(true)
        expect(replaced(db), String(price)).toMatchObject({
          status: 'canceled', provider_status: 'DELETED', error: null, context: { plan: 'patron-pix-recurring' },
        })
        expect(db.profile(), String(price)).toMatchObject({ asaas_canceled: true, woovi_subscription_id: 'mandate_new', woovi_canceled: false })
      }
    })

    it('keeps a subscription the player moved to Patrono while the removal by a member mandate was pending', async () => {
      quiet()
      const { db, provider } = await refused()
      provider.asaas.subscriptions.get('sub_card')!.value = 30
      vi.setSystemTime(T0 + 6 * MINUTE)
      await expect(retryCardReplacements(db as never, provider.deps)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
      expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ status: 'ACTIVE', deleted: false })
      expect(replaced(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron' })
      // Closed: no round takes it again.
      const calls = provider.calls.length
      vi.setSystemTime(T0 + 2 * DAY_MS)
      await expect(retryCardReplacements(db as never, provider.deps)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
      expect(provider.calls.length).toBe(calls)
    })
  })
})

describe('the first payment of a new card subscription cancels the Pix Automático mandate the new plan covers', () => {
  /** An account that pays on a Pix Automático mandate, and the card checkout that names it. */
  function switchToCard(options: { plan?: CardPlan; mandate?: MandatePlan | null; named?: Row | null; profile?: Row; attempts?: Row[] } = {}) {
    const plan = options.plan ?? 'card'
    const mandate = options.mandate === undefined ? 'pix-recurring' : options.mandate
    const named = options.named === undefined ? { woovi: 'mandate_old' } : options.named
    const db = memoryDb({
      profile: {
        paid: true, paid_until: new Date(Date.now() + 5 * DAY_MS).toISOString(), woovi_subscription_id: 'mandate_old', woovi_canceled: false,
        ...options.profile,
      },
      attempts: [
        ...(mandate ? [installmentRow('mandate_old', mandate)] : []),
        { ...checkoutRow('chk_new', plan), ...(named ? { context: { replaces: named } } : {}) },
        ...(options.attempts ?? []),
      ],
    })
    const provider = providers(db)
    provider.mandates.set('mandate_old', 'ACTIVE')
    provider.subscription('sub_new', { pay_new_1: 'CONFIRMED', pay_new_2: 'PENDING' }, { value: planOf(plan).amount })
    const pay = (overrides: { id?: string; eventType?: string } = {}) =>
      applyAsaasPayment(db as never, cardPayment(overrides.id ?? 'pay_new_1', 'sub_new', 'chk_new', planOf(plan).amount), {
        userId, initialPaymentId: 'pay_new_1', eventType: overrides.eventType ?? 'PAYMENT_CONFIRMED', railDeps: provider.deps,
      })
    return { db, provider, pay }
  }
  const CANCEL = 'PUT /api/v1/subscriptions/mandate_old/cancel'
  const step = (db: MemoryDb, id = 'mandate_old') => db.attempt('woovi', mandateReplacementKey(id))

  it('cancels it at Woovi after the grant, keeps every paid day, and never touches the new subscription', async () => {
    quiet()
    const { db, provider, pay } = switchToCard()
    const before = Date.parse(String(db.profile().paid_until))

    await expect(pay()).resolves.toBe(true)

    expect(providerWrites(provider.calls)).toEqual([CANCEL])
    expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
    expect(provider.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.asaas.payments.get('pay_new_2')).toMatchObject({ status: 'PENDING', deleted: false })
    // Access: the grant came first and only added days to the ones the mandate had paid.
    expect(db.timeline.indexOf('grant pay_new_1')).toBeLessThan(db.timeline.indexOf(CANCEL))
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThan(before + 32 * DAY_MS)
    expect(db.profile()).toMatchObject({
      paid: true, asaas_subscription_id: 'sub_new', asaas_canceled: false, woovi_subscription_id: 'mandate_old', woovi_canceled: true,
    })
    // The cancel is the mandate's own cancel row, like every other cancel, and says what replaced it.
    expect(db.attempt('woovi', 'subscription:mandate_old:cancel')).toMatchObject({
      user_id: userId, status: 'canceled', provider_status: 'CANCELED', event_type: 'CANCEL_REPLACED',
      context: { removed: 'mandate_old', replacedBy: 'sub_new', plan: 'card' },
    })
    // And the step has its row: done, no payment, no column a plan or user lookup could pick up.
    expect(step(db)).toMatchObject({
      provider: 'woovi', attempt_key: 'subscription:mandate_old:replaced', user_id: userId, status: 'ignored',
      provider_status: RAIL_STEP_DONE, event_type: MANDATE_REPLACED_EVENT, error: null,
      context: { removed: 'mandate_old', replacedBy: 'sub_new', plan: 'card' },
    })
    for (const column of ['subscription_id', 'plan', 'tier', 'amount']) expect(step(db), column).not.toHaveProperty(column)
  })

  it.each([
    ['card-annual', 'pix-recurring'],
    ['patron-card', 'patron-pix-recurring'],
    ['patron-card', 'patron-pix-recurring-lifetime-member'],
    ['patron-card-lifetime-member', 'patron-pix-recurring-lifetime-member'],
  ] as const)('does the same when %s takes the place of a %s mandate', async (plan, mandate) => {
    quiet()
    const { db, provider, pay } = switchToCard({ plan, mandate, profile: { patron_until: new Date(Date.now() + 5 * DAY_MS).toISOString() } })
    await expect(pay()).resolves.toBe(true)
    expect(providerWrites(provider.calls)).toEqual([CANCEL])
    expect(db.profile().woovi_canceled).toBe(true)
    expect(step(db)).toMatchObject({ provider_status: RAIL_STEP_DONE, context: { plan } })
  })

  it.each([
    ['patron-card', 'pix-recurring'],
    ['patron-card-lifetime-member', 'pix-recurring'],
  ] as const)('Patrono takes the place of the membership: %s cancels a %s mandate', async (plan, mandate) => {
    quiet()
    // A member with paid days left, who subscribes to Patrono by card.
    const { db, provider, pay } = switchToCard({ plan, mandate })
    const memberUntil = Date.parse(String(db.profile().paid_until))

    await expect(pay()).resolves.toBe(true)

    expect(providerWrites(provider.calls)).toEqual([CANCEL])
    expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
    expect(provider.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', deleted: false })
    // After the grant: the Patrono month is there, on top of the member days already paid.
    expect(db.timeline.indexOf('grant pay_new_1')).toBeLessThan(db.timeline.indexOf(CANCEL))
    expect(Date.parse(String(db.profile().patron_until))).toBeGreaterThan(Date.now() + 32 * DAY_MS)
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThan(memberUntil + 32 * DAY_MS)
    expect(db.profile()).toMatchObject({
      paid: true, asaas_subscription_id: 'sub_new', asaas_canceled: false, woovi_subscription_id: 'mandate_old', woovi_canceled: true,
    })
    expect(db.attempt('woovi', 'subscription:mandate_old:cancel')).toMatchObject({
      status: 'canceled', event_type: 'CANCEL_REPLACED', context: { removed: 'mandate_old', replacedBy: 'sub_new', plan },
    })
    expect(step(db)).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_DONE, event_type: MANDATE_REPLACED_EVENT, error: null,
      context: { removed: 'mandate_old', replacedBy: 'sub_new', plan },
    })
    // A later event of the payment and the renewal ask Woovi nothing.
    const asked = provider.calls.length
    await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
    await expect(pay({ id: 'pay_new_2' })).resolves.toBe(true)
    expect(provider.calls.length).toBe(asked)
  })

  it.each([
    ['card', 'patron-pix-recurring', 'rail-bills-patron'],
    ['card-annual', 'patron-pix-recurring-lifetime-member', 'rail-bills-patron'],
  ] as const)('never the other way round: %s leaves a %s mandate charging', async (plan, mandate, reason) => {
    quiet()
    const { db, provider, pay } = switchToCard({ plan, mandate })

    await expect(pay()).resolves.toBe(true)

    expect(provider.calls).toEqual([])
    expect(provider.mandates.get('mandate_old')).toBe('ACTIVE')
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_new', woovi_subscription_id: 'mandate_old', woovi_canceled: false })
    expect(db.attempt('woovi', 'subscription:mandate_old:cancel')).toBeUndefined()
    expect(step(db)).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_CLOSED, event_type: MANDATE_REPLACED_EVENT, error: reason,
      context: { removed: 'mandate_old', replacedBy: 'sub_new', plan },
    })
    // A later event of the payment decides nothing again.
    await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
    expect(provider.calls).toEqual([])
  })

  it('ends both when the account paid on a card subscription and on a mandate', async () => {
    quiet()
    const { db, provider, pay } = switchToCard({
      named: { asaas: 'sub_old', woovi: 'mandate_old' },
      profile: { asaas_subscription_id: 'sub_old', asaas_canceled: false },
      attempts: [paidRow('sub_old', 'pay_old_1')],
    })
    provider.subscription('sub_old', { pay_old_1: 'RECEIVED', pay_old_2: 'PENDING' })
    await expect(pay()).resolves.toBe(true)
    expect(providerWrites(provider.calls)).toEqual(['DELETE /v3/subscriptions/sub_old', CANCEL])
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    expect(provider.asaas.subscriptions.get('sub_new')?.deleted).toBe(false)
    expect(db.profile()).toMatchObject({ asaas_subscription_id: 'sub_new', asaas_canceled: false, woovi_canceled: true })
  })

  it('ends the member rail at both providers when a member who paid on both subscribes to Patrono by card', async () => {
    quiet()
    const { db, provider, pay } = switchToCard({
      plan: 'patron-card',
      named: { asaas: 'sub_old', woovi: 'mandate_old' },
      profile: { asaas_subscription_id: 'sub_old', asaas_canceled: false },
      attempts: [paidRow('sub_old', 'pay_old_1')],
    })
    provider.subscription('sub_old', { pay_old_1: 'RECEIVED', pay_old_2: 'PENDING' })
    await expect(pay()).resolves.toBe(true)
    // The same provider (the earlier card subscription) and the other one (the mandate).
    expect(providerWrites(provider.calls)).toEqual(['DELETE /v3/subscriptions/sub_old', CANCEL])
    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
    expect(provider.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.profile()).toMatchObject({ asaas_subscription_id: 'sub_new', asaas_canceled: false, woovi_canceled: true })
    expect(Date.parse(String(db.profile().patron_until))).toBeGreaterThan(Date.now() + 32 * DAY_MS)
  })

  it('runs once: a later event of the same payment and every renewal ask Woovi nothing', async () => {
    quiet()
    const { provider, pay } = switchToCard()
    await pay()
    const after = provider.calls.length
    await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
    await expect(pay({ id: 'pay_new_2' })).resolves.toBe(true)
    expect(provider.calls.length).toBe(after)
    expect(provider.calls.filter((call) => call === CANCEL)).toHaveLength(1)
  })

  it('never runs on a renewal, even before the first payment was ever seen', async () => {
    quiet()
    const { db, provider, pay } = switchToCard()
    await expect(pay({ id: 'pay_new_2' })).resolves.toBe(true)
    expect(provider.calls).toEqual([])
    expect(db.profile().woovi_canceled).toBe(false)
  })

  it('cancels nothing when the checkout named no mandate (opened before this shipped, or no mandate)', async () => {
    quiet()
    const { db, provider, pay } = switchToCard({ named: null })
    await expect(pay()).resolves.toBe(true)
    expect(provider.calls).toEqual([])
    expect(db.profile().woovi_canceled).toBe(false)
  })

  it('keeps the payment and its access when Woovi refuses the cancel, and the next event finishes it', async () => {
    quiet()
    const { db, provider, pay } = switchToCard()
    provider.quirks.mandateCancelRefused = true

    await expect(pay()).resolves.toBe(true)

    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_new', woovi_canceled: false })
    expect(provider.mandates.get('mandate_old')).toBe('ACTIVE')
    expect(db.attempt('woovi', 'subscription:mandate_old:cancel')).toBeUndefined()
    expect(step(db)).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, event_type: MANDATE_REPLACED_EVENT,
      error: 'woovi-api-error (HTTP 500): Erro interno',
      context: { removed: 'mandate_old', replacedBy: 'sub_new', plan: 'card' },
    })

    provider.quirks.mandateCancelRefused = false
    await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
    expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
    expect(step(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
    expect(db.profile().woovi_canceled).toBe(true)
  })

  it('asks Woovi nothing when the player cancelled the mandate between the checkout and the payment', async () => {
    quiet()
    const { db, provider, pay } = switchToCard({
      profile: { woovi_canceled: true },
      attempts: [{
        provider: 'woovi', attempt_key: 'subscription:mandate_old:cancel', user_id: userId, subscription_id: 'mandate_old', plan: 'pix-recurring',
        status: 'canceled', provider_status: 'CANCELED', event_type: 'CANCEL', updated_at: '2026-11-18T12:30:00.000Z',
      }],
    })
    await expect(pay()).resolves.toBe(true)
    expect(provider.calls).toEqual([])
    expect(step(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE })
    // The player's own cancel row stays as it was.
    expect(db.attempt('woovi', 'subscription:mandate_old:cancel')).toMatchObject({ event_type: 'CANCEL' })
  })

  it('cancels nothing that billing never tied to this account with a plan', async () => {
    quiet()
    const unknown = switchToCard({ mandate: null })
    await expect(unknown.pay()).resolves.toBe(true)
    expect(unknown.provider.calls).toEqual([])
    expect(step(unknown.db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-tier-unknown' })

    // The same under a Patrono subscription, which would end a mandate of either tier.
    const patron = switchToCard({ plan: 'patron-card', mandate: null })
    await expect(patron.pay()).resolves.toBe(true)
    expect(patron.provider.calls).toEqual([])
    expect(patron.provider.mandates.get('mandate_old')).toBe('ACTIVE')
    expect(step(patron.db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-tier-unknown' })

    // A mandate of someone else, named on the checkout: the rows of the other account say nothing here.
    for (const plan of ['card', 'patron-card'] as const) {
      const theirs = switchToCard({ plan, mandate: null, named: { woovi: 'mandate_theirs' }, attempts: [installmentRow('mandate_theirs', 'pix-recurring', otherUser)] })
      await expect(theirs.pay()).resolves.toBe(true)
      expect(theirs.provider.calls, plan).toEqual([])
      expect(step(theirs.db, 'mandate_theirs'), plan).toMatchObject({ provider_status: RAIL_STEP_CLOSED, error: 'rail-tier-unknown' })
    }
  })

  it('cancels nothing while it cannot read what the mandate bills, leaves evidence, and the next run decides', async () => {
    quiet()
    const { db, provider } = switchToCard()
    const run = () => replacePixMandate(db as never, { userId, plan: BR_CHECKOUT_PLANS.card, previous: 'mandate_old', current: 'sub_new' }, provider.deps)
    const select = db.from.bind(db)
    let reads = 0
    // The tier read is the second read of billing_attempts in the step (its own row, then the tier).
    vi.spyOn(db, 'from').mockImplementation((table: string) => {
      if (table === 'billing_attempts' && ++reads === 2) Object.assign(db.failing, { table: 'billing_attempts', op: 'select' })
      return select(table)
    })
    await expect(run()).resolves.toBe('failed')
    expect(provider.calls).toEqual([])
    expect(db.profile().woovi_canceled).toBe(false)
    expect(step(db)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, error: 'rail-tier-read-failed:XX000' })

    vi.mocked(db.from).mockRestore()
    Object.assign(db.failing, { table: undefined, op: undefined })
    await expect(run()).resolves.toBe('done')
    expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
    expect(step(db)).toMatchObject({ provider_status: RAIL_STEP_DONE, error: null })
  })

  it('leaves the plans that pause the rails as they were: a Black Friday year cancels a mandate of any tier', async () => {
    quiet()
    const db = memoryDb({
      profile: { paid: true, paid_until: new Date(Date.now() + 5 * DAY_MS).toISOString(), woovi_subscription_id: 'mandate_old', woovi_canceled: false },
      attempts: [installmentRow('mandate_old', 'patron-pix-recurring'), {
        ...checkoutRow('chk_black', 'black-2026-member-annual-card'), context: { replaces: { woovi: 'mandate_old' } },
      }],
    })
    const provider = providers(db)
    provider.subscription('sub_black', { pay_black_1: 'CONFIRMED' }, { value: 59, cycle: 'YEARLY' })
    await expect(applyAsaasPayment(db as never, cardPayment('pay_black_1', 'sub_black', 'chk_black', 59), {
      userId, initialPaymentId: 'pay_black_1', eventType: 'PAYMENT_CONFIRMED', railDeps: provider.deps,
    })).resolves.toBe(true)
    expect(provider.calls).toContain(CANCEL)
    // Its own rule and its own rows: the change-of-rail step never ran.
    expect(step(db)).toBeUndefined()
  })

  describe('and the scheduled billing worker runs a refused cancel again', () => {
    const MINUTE = 60_000
    const T0 = Date.parse('2026-11-19T15:00:00.000Z')
    async function refused(plan: CardPlan = 'card') {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(T0)
      const account = switchToCard({ plan })
      account.provider.quirks.mandateCancelRefused = true
      await expect(account.pay()).resolves.toBe(true)
      expect(step(account.db)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED })
      return account
    }
    const round = (db: MemoryDb, provider: ReturnType<typeof providers>, options: { limit?: number } = {}) =>
      retryMandateReplacements(db as never, provider.deps, options)
    const { RAIL_RETRY_LIMIT, RAIL_STEP_GAVE_UP, railRetryDueAt } = membershipRails
    const at = (ms: number) => new Date(ms).toISOString()
    afterEach(() => { vi.useRealTimers() })

    it('cancels the mandate once Woovi accepts, with no new grant, and then asks nothing more', async () => {
      quiet()
      const { db, provider } = await refused()
      const grants = db.rpc.mock.calls.filter(([name]) => String(name).startsWith('grant')).length
      const until = db.profile().paid_until

      // Five minutes have not passed: the row waits and Woovi is not called.
      const early = provider.calls.length
      vi.setSystemTime(T0 + 4 * MINUTE)
      await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
      expect(provider.calls.length).toBe(early)

      // Still down: it tried, and waits longer.
      vi.setSystemTime(T0 + 6 * MINUTE)
      await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
      expect(step(db)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED })
      vi.setSystemTime(T0 + 11 * MINUTE)
      await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })

      provider.quirks.mandateCancelRefused = false
      vi.setSystemTime(T0 + 13 * MINUTE)
      await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
      expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
      expect(step(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
      expect(db.attempt('woovi', 'subscription:mandate_old:cancel')).toMatchObject({ event_type: 'CANCEL_REPLACED' })
      // Only the provider step ran again: no grant, the clock as it was, the card subscription untouched.
      expect(db.rpc.mock.calls.filter(([name]) => String(name).startsWith('grant')).length).toBe(grants)
      expect(db.profile()).toMatchObject({ paid_until: until, asaas_subscription_id: 'sub_new', asaas_canceled: false, woovi_canceled: true })
      expect(provider.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', deleted: false })

      const done = provider.calls.length
      vi.setSystemTime(T0 + DAY_MS)
      await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
      expect(provider.calls.length).toBe(done)
    })

    it.each(['CANCELED', 'CANCELLED', 'REJECTED'])('closes the row of a mandate that already ended at Woovi (%s) and asks for no cancel', async (ended) => {
      quiet()
      const { db, provider, pay } = await refused()
      // The payer cancelled the authorization in the bank app: Woovi holds it as ended and refuses the cancel for good.
      provider.mandates.set('mandate_old', ended)
      vi.setSystemTime(T0 + 6 * MINUTE)
      const before = provider.calls.length
      await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
      expect(provider.calls.slice(before)).toEqual(['GET /api/v1/subscriptions/mandate_old'])
      expect(step(db)).toMatchObject({
        status: 'ignored', provider_status: RAIL_STEP_CLOSED, event_type: MANDATE_REPLACED_EVENT, error: `woovi-subscription-${ended.toLowerCase()}`,
        context: { removed: 'mandate_old', replacedBy: 'sub_new', plan: 'card' },
      })
      // No cancel of ours is on record, and the access is as the card payment left it.
      expect(db.attempt('woovi', 'subscription:mandate_old:cancel')).toBeUndefined()
      expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_new' })

      // Nothing is pending: no later round and no later event of the card payment asks Woovi again.
      vi.setSystemTime(T0 + 2 * DAY_MS)
      await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
      await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
      expect(provider.calls.slice(before)).toEqual(['GET /api/v1/subscriptions/mandate_old'])
    })

    it('leaves the row as another run finished it while this one was reading the mandate', async () => {
      quiet()
      const { db, provider, pay } = await refused()
      provider.quirks.mandateCancelRefused = false
      vi.setSystemTime(T0 + 6 * MINUTE)
      // A later event of the card payment cancels the mandate while the retry waits for Woovi's
      // read, which then says the mandate has ended.
      let raced = false
      const racing = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!raced && new URL(String(input)).pathname === '/api/v1/subscriptions/mandate_old') {
          raced = true
          await pay({ eventType: 'PAYMENT_RECEIVED' })
        }
        return provider.fetchImpl(input, init)
      }) as typeof fetch
      await expect(retryMandateReplacements(db as never, { ...provider.deps, fetchImpl: racing })).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
      expect(raced).toBe(true)
      expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
      expect(step(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
    })

    it('still asks for the cancel when Woovi cannot be read: a read that fails decides nothing', async () => {
      quiet()
      const { db, provider } = await refused()
      provider.quirks.mandateReadDown = true
      provider.quirks.mandateCancelRefused = false
      vi.setSystemTime(T0 + 6 * MINUTE)
      const before = provider.calls.length
      await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
      expect(provider.calls.slice(before)).toEqual(['GET /api/v1/subscriptions/mandate_old', CANCEL])
      expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
      expect(step(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
    })

    it(`waits longer after each failed retry and stops retrying after ${RAIL_RETRY_LIMIT} of them, until an event or a person runs it`, async () => {
      quiet()
      const { db, provider, pay } = await refused()
      expect(step(db)).toMatchObject({ context: { removed: 'mandate_old', replacedBy: 'sub_new', plan: 'card', retries: 0 }, created_at: at(T0), updated_at: at(T0) })
      for (let retry = 1; retry <= RAIL_RETRY_LIMIT; retry++) {
        const dueAt = railRetryDueAt(step(db)!)
        // A minute before it is due nothing is asked of Woovi.
        const calls = provider.calls.length
        vi.setSystemTime(dueAt - MINUTE)
        await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
        expect(provider.calls.length).toBe(calls)
        vi.setSystemTime(dueAt)
        await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
        // The mandate still lives at Woovi, so the cancel is asked again.
        expect(provider.calls.slice(calls)).toEqual(['GET /api/v1/subscriptions/mandate_old', CANCEL])
        expect(step(db)).toMatchObject({
          status: 'error', provider_status: retry < RAIL_RETRY_LIMIT ? RAIL_STEP_FAILED : RAIL_STEP_GAVE_UP, event_type: MANDATE_REPLACED_EVENT,
          error: 'woovi-api-error (HTTP 500): Erro interno',
          context: { removed: 'mandate_old', replacedBy: 'sub_new', plan: 'card', retries: retry },
          created_at: at(T0), updated_at: at(dueAt),
        })
      }
      expect(Date.now() - T0).toBeGreaterThan(DAY_MS)
      expect(Date.now() - T0).toBeLessThan(2 * DAY_MS)
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('rail replacement GAVE UP'), expect.stringContaining('"step":"MANDATE_REPLACED","plan":"card","subscription":"mandate_old"'),
      )

      // Given up: no scheduled round takes it again, and the row still reads as an error.
      const calls = provider.calls.length
      vi.setSystemTime(T0 + 30 * DAY_MS)
      await expect(round(db, provider)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
      expect(provider.calls.length).toBe(calls)
      expect(provider.mandates.get('mandate_old')).toBe('ACTIVE')

      // A later event of the card payment still runs it. One that fails leaves the row as it is,
      // and the one that works cancels the mandate and closes the row.
      const givenUp = { ...step(db)! }
      expect(givenUp).toMatchObject({ status: 'error', provider_status: RAIL_STEP_GAVE_UP })
      await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
      expect(provider.calls.slice(calls)).toEqual([CANCEL])
      expect(step(db)).toEqual(givenUp)
      provider.quirks.mandateCancelRefused = false
      await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
      expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
      expect(step(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
      expect(db.profile().woovi_canceled).toBe(true)
    })

    it('leaves the wait and the count to the retry when a later event of the payment fails again', async () => {
      quiet()
      const { db, provider, pay } = await refused()
      vi.setSystemTime(T0 + 6 * MINUTE)
      await round(db, provider)
      const pending = { ...step(db)! }
      expect(pending).toMatchObject({ provider_status: RAIL_STEP_FAILED, context: { retries: 1 }, created_at: at(T0), updated_at: at(T0 + 6 * MINUTE) })
      vi.setSystemTime(T0 + 8 * MINUTE)
      const calls = provider.calls.length
      await expect(pay({ eventType: 'PAYMENT_RECEIVED' })).resolves.toBe(false)
      expect(provider.calls.slice(calls)).toEqual([CANCEL])
      expect(step(db)).toEqual(pending)
    })

    it('cancels the member mandate a Patrono subscription took the place of, under the same rule', async () => {
      quiet()
      const { db, provider } = await refused('patron-card')
      expect(step(db)).toMatchObject({ context: { removed: 'mandate_old', replacedBy: 'sub_new', plan: 'patron-card' } })
      provider.quirks.mandateCancelRefused = false
      vi.setSystemTime(T0 + 6 * MINUTE)
      await expect(round(db, provider)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
      expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
      expect(step(db)).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
      expect(db.profile()).toMatchObject({ asaas_subscription_id: 'sub_new', asaas_canceled: false, woovi_canceled: true })
    })

    it('takes a bounded number of cancels per round, and closes a row whose account is gone', async () => {
      quiet()
      const { db, provider } = await refused()
      provider.quirks.mandateCancelRefused = false
      const at = new Date(T0 + MINUTE).toISOString()
      for (const id of ['mandate_b', 'mandate_c']) {
        db.attempts().push(installmentRow(id, 'pix-recurring'), {
          provider: 'woovi', attempt_key: mandateReplacementKey(id), user_id: userId, status: 'error', provider_status: RAIL_STEP_FAILED,
          event_type: MANDATE_REPLACED_EVENT, context: { removed: id, replacedBy: 'sub_new', plan: 'card' }, created_at: at, updated_at: at,
        })
      }
      // And a pending row of an account that was deleted since (billing rows keep no user then).
      db.attempts().push({
        provider: 'woovi', attempt_key: mandateReplacementKey('mandate_orphan'), user_id: null, status: 'error', provider_status: RAIL_STEP_FAILED,
        event_type: MANDATE_REPLACED_EVENT, context: { removed: 'mandate_orphan', replacedBy: 'sub_x', plan: 'card' },
        created_at: new Date(T0 + 2 * MINUTE).toISOString(), updated_at: new Date(T0 + 2 * MINUTE).toISOString(),
      })
      vi.setSystemTime(T0 + 10 * MINUTE)
      await expect(round(db, provider, { limit: 2 })).resolves.toEqual({ ran: 2, removed: 2, left: 2 })
      await expect(round(db, provider, { limit: 2 })).resolves.toEqual({ ran: 2, removed: 1, left: 0 })
      expect(['mandate_old', 'mandate_b', 'mandate_c'].map((id) => provider.mandates.get(id))).toEqual(['CANCELED', 'CANCELED', 'CANCELED'])
      expect(provider.mandates.has('mandate_orphan')).toBe(false)
      expect(step(db, 'mandate_orphan')).toMatchObject({
        status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'mandate-replacement-account-gone',
      })
      // The card queue is another queue: it has nothing to run.
      await expect(retryCardReplacements(db as never, provider.deps)).resolves.toEqual({ ran: 0, removed: 0, left: 0 })
    })

    it('rides on woovi-reconcile, which answers the same whether Woovi accepts or is down', async () => {
      quiet()
      const { db, provider } = await refused()
      db.rpc.mockImplementation(async () => ({ data: [], error: null }))
      vi.stubGlobal('fetch', provider.fetchImpl)
      const worker = loadEdgeFunction('woovi-reconcile', {
        'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
        '../_shared/billing.ts': billing,
        '../_shared/brPlans.ts': brPlans,
        '../_shared/discord.ts': discord,
        '../_shared/membershipRails.ts': membershipRails,
        '../_shared/railReplacementRetry.ts': railReplacementRetry,
        '../_shared/memberTrial.ts': memberTrial,
        '../_shared/promoCharges.ts': promoCharges,
        '../_shared/stripeMemberRail.ts': stripeMemberRail,
        '../_shared/woovi.ts': { ...woovi, wooviApiRequest: () => { throw new Error('unexpected Woovi call') } },
        '../_shared/wooviBilling.ts': wooviBilling,
        '../_shared/patronUpgrade.ts': patronUpgrade,
        '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
        '../_shared/wooviCron.ts': wooviCron,
      }, env)
      const tick = () => worker(new Request('https://functions.example.invalid/woovi-reconcile', {
        method: 'POST', headers: { 'x-cron-secret': env.WOOVI_CRON_SECRET }, body: '{"limit":12}',
      }))

      vi.setSystemTime(T0 + 6 * MINUTE)
      const down = await tick()
      expect(down.status).toBe(200)
      expect(await down.json()).toMatchObject({ ok: true, pixMandatesCanceled: 0, mandateCancelsLeft: 0, cardSubscriptionsRemoved: 0 })
      expect(provider.mandates.get('mandate_old')).toBe('ACTIVE')

      provider.quirks.mandateCancelRefused = false
      vi.setSystemTime(T0 + 20 * MINUTE)
      const up = await tick()
      expect(up.status).toBe(200)
      expect(await up.json()).toMatchObject({ ok: true, claimed: 0, pixMandatesCanceled: 1, mandateCancelsLeft: 0 })
      expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
      // No grant but the one of the card payment.
      expect(db.rpc.mock.calls.map(([name]) => name).filter((name) => name.startsWith('grant'))).toEqual(['grant_asaas_payment'])
    })
  })
})

describe('from the checkout to the payment: a change of rail leaves one rail', () => {
  it('Pix Automático to card: the card checkout names the mandate, and the paid webhook cancels it', async () => {
    quiet()
    // The mandate still charges, the access ran out (a debit that did not go through), the member subscribes by card.
    const db = memoryDb({
      profile: { paid: false, paid_until: new Date(Date.now() - DAY_MS).toISOString(), woovi_subscription_id: 'mandate_old', woovi_canceled: false },
      attempts: [installmentRow('mandate_old', 'pix-recurring')],
    })
    const provider = providers(db)
    provider.mandates.set('mandate_old', 'ACTIVE')
    vi.stubGlobal('fetch', provider.fetchImpl)

    const opened = await openCheckout(db, 'card')
    expect(await opened.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_1' })
    // Opening the checkout stops nothing: only a paid subscription takes the place of the mandate.
    expect(provider.calls).toEqual(['POST /v3/checkouts'])
    expect(provider.mandates.get('mandate_old')).toBe('ACTIVE')

    provider.subscription('sub_new', { pay_new_1: 'CONFIRMED', pay_new_2: 'PENDING' })
    expect((await webhook(db, 'PAYMENT_CONFIRMED', cardPayment('pay_new_1', 'sub_new', 'chk_1'))).status).toBe(200)

    expect(provider.mandates.get('mandate_old')).toBe('CANCELED')
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_new', asaas_canceled: false, woovi_canceled: true })
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThan(Date.now() + 32 * DAY_MS)
    expect(db.attempt('woovi', mandateReplacementKey('mandate_old'))).toMatchObject({
      provider_status: RAIL_STEP_DONE, context: { removed: 'mandate_old', replacedBy: 'sub_new', plan: 'card' },
    })

    // The renewal of the card subscription, a month later: one charge, one grant, no provider write.
    const writes = providerWrites(provider.calls).length
    const until = Date.parse(String(db.profile().paid_until))
    provider.asaas.payments.get('pay_new_2')!.status = 'CONFIRMED'
    expect((await webhook(db, 'PAYMENT_CONFIRMED', cardPayment('pay_new_2', 'sub_new', 'chk_1'))).status).toBe(200)
    expect(providerWrites(provider.calls).length).toBe(writes)
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThan(until)
    expect(db.profile()).toMatchObject({ asaas_subscription_id: 'sub_new', woovi_canceled: true })
  })

  it('card to Pix Automático: the Pix checkout names the subscription, and the paid installment removes it', async () => {
    quiet()
    // The card subscription still charges (a charge is overdue), the access ran out, the member picks Pix Automático.
    const db = memoryDb({
      profile: { paid: false, paid_until: new Date(Date.now() - DAY_MS).toISOString(), asaas_subscription_id: 'sub_old', asaas_canceled: false },
      attempts: [paidRow('sub_old', 'pay_old_1')],
    })
    const provider = providers(db)
    provider.subscription('sub_old', { pay_old_1: 'RECEIVED', pay_old_2: 'OVERDUE', pay_old_3: 'PENDING' })
    vi.stubGlobal('fetch', provider.fetchImpl)

    const opened = await openPixCheckout(db, 'pix-recurring')
    expect(opened.status).toBe(200)
    expect(await opened.json()).toMatchObject({ ok: true, plan: 'pix-recurring', status: 'pending', brCode: 'emv-of-mandate_1' })
    // Opening the checkout stops nothing: only a paid installment takes the place of the subscription.
    expect(provider.asaas.subscriptions.get('sub_old')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.calls.filter((call) => call.includes('/v3/'))).toEqual([])

    // The member authorizes the mandate in the bank app: Woovi sends its first installment, paid.
    const paid = () => processWooviPayment(db as never, installmentPaid(pixCorrelation, 'mandate_1', 1000), { railDeps: provider.deps })
    await expect(paid()).resolves.toMatchObject({ state: 'paid', userId })

    expect(provider.asaas.subscriptions.get('sub_old')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_old_2')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_old_3')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_old_1')).toMatchObject({ status: 'RECEIVED', deleted: false })
    expect(provider.mandates.get('mandate_1')).toBe('ACTIVE')
    expect(db.profile()).toMatchObject({
      paid: true, woovi_subscription_id: 'mandate_1', woovi_canceled: false, asaas_subscription_id: 'sub_old', asaas_canceled: true,
    })
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThan(Date.now() + 27 * DAY_MS)
    expect(db.attempt('asaas', cardReplacementKey('sub_old'))).toMatchObject({
      status: 'canceled', provider_status: 'DELETED', context: { removed: 'sub_old', replacedBy: 'mandate_1', plan: 'pix-recurring' },
    })

    // Asaas tells the webhook about what it removed: recorded, and nothing is granted or revoked.
    const until = db.profile().paid_until
    for (const event of ['PAYMENT_DELETED', 'SUBSCRIPTION_DELETED']) {
      expect((await webhook(db, event, { id: 'pay_old_3', subscription: 'sub_old', status: 'PENDING', value: 10, deleted: true })).status).toBe(200)
    }
    expect(db.profile()).toMatchObject({ paid: true, paid_until: until, woovi_subscription_id: 'mandate_1', woovi_canceled: false })

    // The replays of the installment and the next installment: nothing more is asked of Asaas.
    const calls = provider.calls.length
    await expect(paid()).resolves.toMatchObject({ state: 'duplicate' })
    await expect(processWooviPayment(db as never, installmentPaid(pixCorrelation, 'mandate_1', 1000, 2), { railDeps: provider.deps }))
      .resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls.length).toBe(calls)
  })
})

// ─── 6. Patrono takes the place of the membership, and never the other way round ───

describe('from the checkout to the payment: a member who subscribes to Patrono stops paying the membership', () => {
  const memberUntil = () => new Date(Date.now() + 12 * DAY_MS).toISOString()

  it('member on the card, Patrono by Pix Automático: the paid installment removes the member subscription', async () => {
    quiet()
    const until = memberUntil()
    const db = memoryDb({
      profile: { paid: true, paid_until: until, asaas_subscription_id: 'sub_member', asaas_canceled: false },
      attempts: [paidRow('sub_member', 'pay_member_1')],
    })
    const provider = providers(db)
    provider.subscription('sub_member', { pay_member_1: 'RECEIVED', pay_member_2: 'PENDING' })
    vi.stubGlobal('fetch', provider.fetchImpl)

    const opened = await openPixCheckout(db, 'patron-pix-recurring')
    expect(opened.status).toBe(200)
    expect(await opened.json()).toMatchObject({ ok: true, plan: 'patron-pix-recurring', tier: 'patron', amountBrl: 30 })
    expect(db.attempt('woovi', `attempt:${pixCorrelation}`)?.context).toEqual({ replaces: { asaas: 'sub_member' } })
    // Opening the checkout stops nothing: only a paid installment takes the place of the subscription.
    expect(provider.asaas.subscriptions.get('sub_member')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.calls.filter((call) => call.includes('/v3/'))).toEqual([])

    const paid = (number = 1) => processWooviPayment(db as never, installmentPaid(pixCorrelation, 'mandate_1', 3000, number), { railDeps: provider.deps })
    await expect(paid()).resolves.toMatchObject({ state: 'paid', tier: 'patron', userId })

    expect(providerWrites(provider.calls).filter((call) => call.includes('/v3/'))).toEqual(['DELETE /v3/subscriptions/sub_member'])
    expect(provider.asaas.subscriptions.get('sub_member')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_member_2')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_member_1')).toMatchObject({ status: 'RECEIVED', deleted: false })
    expect(provider.mandates.get('mandate_1')).toBe('ACTIVE')
    // The grant came first. The account is a Patron for the month it paid, and no member day is lost.
    expect(db.timeline.indexOf('grant installment:inst_mandate_1_1')).toBeLessThan(db.timeline.indexOf('DELETE /v3/subscriptions/sub_member'))
    expect(Date.parse(String(db.profile().patron_until))).toBeGreaterThan(Date.now() + 27 * DAY_MS)
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThanOrEqual(Date.parse(until))
    expect(db.profile()).toMatchObject({
      paid: true, woovi_subscription_id: 'mandate_1', woovi_canceled: false, asaas_subscription_id: 'sub_member', asaas_canceled: true,
    })
    expect(db.attempt('asaas', cardReplacementKey('sub_member'))).toMatchObject({
      status: 'canceled', provider_status: 'DELETED', context: { removed: 'sub_member', replacedBy: 'mandate_1', plan: 'patron-pix-recurring' },
    })

    // The replays of the installment and the next installment: nothing more is asked of Asaas.
    const calls = provider.calls.length
    await expect(paid()).resolves.toMatchObject({ state: 'duplicate' })
    await expect(paid(2)).resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls.length).toBe(calls)
  })

  it('member on Pix Automático, Patrono by card: the paid webhook cancels the member mandate', async () => {
    quiet()
    const until = memberUntil()
    const db = memoryDb({
      profile: { paid: true, paid_until: until, woovi_subscription_id: 'mandate_member', woovi_canceled: false },
      attempts: [installmentRow('mandate_member', 'pix-recurring')],
    })
    const provider = providers(db)
    provider.mandates.set('mandate_member', 'ACTIVE')
    vi.stubGlobal('fetch', provider.fetchImpl)

    const opened = await openCheckout(db, 'patron-card')
    expect(await opened.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_1' })
    expect(db.attempt('asaas', 'checkout:chk_1')).toMatchObject({ plan: 'patron-card', context: { replaces: { woovi: 'mandate_member' } } })
    // Opening the checkout stops nothing: only a paid subscription takes the place of the mandate.
    expect(provider.calls).toEqual(['POST /v3/checkouts'])
    expect(provider.mandates.get('mandate_member')).toBe('ACTIVE')

    provider.subscription('sub_patron', { pay_patron_1: 'CONFIRMED', pay_patron_2: 'PENDING' }, { value: 30 })
    expect((await webhook(db, 'PAYMENT_CONFIRMED', cardPayment('pay_patron_1', 'sub_patron', 'chk_1', 30))).status).toBe(200)

    expect(providerWrites(provider.calls)).toEqual(['POST /v3/checkouts', 'PUT /api/v1/subscriptions/mandate_member/cancel'])
    expect(provider.mandates.get('mandate_member')).toBe('CANCELED')
    expect(provider.asaas.subscriptions.get('sub_patron')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.timeline.indexOf('grant pay_patron_1')).toBeLessThan(db.timeline.indexOf('PUT /api/v1/subscriptions/mandate_member/cancel'))
    // A Patron for the month it paid, on top of the member days the mandate had paid.
    expect(Date.parse(String(db.profile().patron_until))).toBeGreaterThan(Date.now() + 32 * DAY_MS)
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThan(Date.parse(until) + 32 * DAY_MS)
    expect(db.profile()).toMatchObject({
      paid: true, asaas_subscription_id: 'sub_patron', asaas_canceled: false, woovi_subscription_id: 'mandate_member', woovi_canceled: true,
    })
    expect(db.attempt('woovi', mandateReplacementKey('mandate_member'))).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_DONE, context: { removed: 'mandate_member', replacedBy: 'sub_patron', plan: 'patron-card' },
    })

    // The renewal of the Patrono subscription: one charge, one grant, no provider write.
    const writes = providerWrites(provider.calls).length
    provider.asaas.payments.get('pay_patron_2')!.status = 'CONFIRMED'
    expect((await webhook(db, 'PAYMENT_CONFIRMED', cardPayment('pay_patron_2', 'sub_patron', 'chk_1', 30))).status).toBe(200)
    expect(providerWrites(provider.calls).length).toBe(writes)
  })

  it('member on the card, Patrono by card (the same provider): one subscription is left, the Patrono one', async () => {
    quiet()
    const db = memoryDb({
      profile: { paid: true, paid_until: memberUntil(), asaas_subscription_id: 'sub_member', asaas_canceled: false },
      attempts: [paidRow('sub_member', 'pay_member_1')],
    })
    const provider = providers(db)
    provider.subscription('sub_member', { pay_member_1: 'RECEIVED', pay_member_2: 'PENDING' })
    vi.stubGlobal('fetch', provider.fetchImpl)

    expect((await openCheckout(db, 'patron-card')).status).toBe(200)
    expect(db.attempt('asaas', 'checkout:chk_1')?.context).toEqual({ replaces: { asaas: 'sub_member' } })
    provider.subscription('sub_patron', { pay_patron_1: 'CONFIRMED', pay_patron_2: 'PENDING' }, { value: 30 })
    expect((await webhook(db, 'PAYMENT_CONFIRMED', cardPayment('pay_patron_1', 'sub_patron', 'chk_1', 30))).status).toBe(200)

    expect(provider.asaas.subscriptions.get('sub_member')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_member_2')?.deleted).toBe(true)
    expect(provider.asaas.subscriptions.get('sub_patron')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_patron', asaas_canceled: false })
    expect(Date.parse(String(db.profile().patron_until))).toBeGreaterThan(Date.now() + 32 * DAY_MS)
  })

  it('member on Pix Automático, Patrono by Pix Automático (the same provider): the Patrono mandate takes the place of the member one', async () => {
    quiet()
    const until = memberUntil()
    const db = memoryDb({
      profile: { paid: true, paid_until: until, woovi_subscription_id: 'mandate_member', woovi_canceled: false },
      attempts: [installmentRow('mandate_member', 'pix-recurring')],
    })
    const provider = providers(db)
    provider.mandates.set('mandate_member', 'ACTIVE')
    vi.stubGlobal('fetch', provider.fetchImpl)

    const opened = await openPixCheckout(db, 'patron-pix-recurring')
    expect(opened.status).toBe(200)
    // No Patrono clock runs, so the first charge is paid on approval and its month starts then.
    expect(await opened.json()).toMatchObject({ ok: true, plan: 'patron-pix-recurring', tier: 'patron', amountBrl: 30, start: { mode: 'now', append: false } })
    expect(db.attempt('woovi', `attempt:${pixCorrelation}`)?.context).toEqual({ replaces: { woovi: 'mandate_member' } })
    // Opening the checkout stops nothing: only a paid installment takes the place of the member mandate.
    expect(providerWrites(provider.calls)).toEqual(['POST /api/v1/subscriptions'])
    expect(provider.mandates.get('mandate_member')).toBe('ACTIVE')
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_member', woovi_canceled: false })

    const paid = (number = 1) => processWooviPayment(db as never, installmentPaid(pixCorrelation, 'mandate_1', 3000, number), { railDeps: provider.deps })
    await expect(paid()).resolves.toMatchObject({ state: 'paid', tier: 'patron', userId })
    const grant = db.rpc.mock.calls.find(([name, args]) => name === 'grant_billing_entitlement' && (args as Row).p_grant_key === 'installment:inst_mandate_1_1')
    expect((grant?.[1] as Row).p_profile_patch).toMatchObject({ woovi_subscription_id: 'mandate_1', _woovi_replaces: 'mandate_member' })

    // The profile points at the Patrono mandate, and the member one is cancelled at Woovi after the grant.
    expect(db.profile()).toMatchObject({ paid: true, woovi_subscription_id: 'mandate_1', woovi_canceled: false })
    expect(Date.parse(String(db.profile().patron_until))).toBeGreaterThan(Date.now() + 27 * DAY_MS)
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThanOrEqual(Date.parse(until))
    expect(providerWrites(provider.calls)).toEqual(['POST /api/v1/subscriptions', 'PUT /api/v1/subscriptions/mandate_member/cancel'])
    expect(provider.mandates.get('mandate_member')).toBe('CANCELED')
    expect(provider.mandates.get('mandate_1')).toBe('ACTIVE')
    expect(db.timeline.indexOf('grant installment:inst_mandate_1_1')).toBeLessThan(db.timeline.indexOf('PUT /api/v1/subscriptions/mandate_member/cancel'))
    expect(db.attempt('woovi', mandateReplacementKey('mandate_member'))).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_DONE, event_type: MANDATE_REPLACED_EVENT,
      context: { removed: 'mandate_member', replacedBy: 'mandate_1', plan: 'patron-pix-recurring' },
    })
    expect(db.attempt('woovi', 'subscription:mandate_member:cancel')).toMatchObject({ status: 'canceled', event_type: 'CANCEL_REPLACED' })

    // The replays of the installment and the next installment: nothing more is asked of Woovi.
    const calls = provider.calls.length
    await expect(paid()).resolves.toMatchObject({ state: 'duplicate' })
    await expect(paid(2)).resolves.toMatchObject({ state: 'paid', tier: 'patron' })
    expect(provider.calls.length).toBe(calls)
    const renewal = db.rpc.mock.calls.find(([name, args]) => name === 'grant_billing_entitlement' && (args as Row).p_grant_key === 'installment:inst_mandate_1_2')
    expect((renewal?.[1] as Row).p_profile_patch).not.toHaveProperty('_woovi_replaces')
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_1', woovi_canceled: false })

    // A Patron now: a second Patrono mandate is refused.
    const again = await openPixCheckout(db, 'patron-pix-recurring', { attemptId: '00000000-0000-4000-8000-0000000000a2' })
    expect(again.status).toBe(409)
    expect(await again.json()).toEqual({ error: 'woovi-active-subscription' })
    expect(provider.calls.length).toBe(calls)
  })

  it('member on Pix Automático, Patrono by Pix Automático, Woovi refuses the cancel: the billing worker finishes it', async () => {
    quiet()
    const db = memoryDb({
      profile: { paid: true, paid_until: memberUntil(), woovi_subscription_id: 'mandate_member', woovi_canceled: false },
      attempts: [installmentRow('mandate_member', 'pix-recurring')],
    })
    const provider = providers(db)
    provider.mandates.set('mandate_member', 'ACTIVE')
    vi.stubGlobal('fetch', provider.fetchImpl)
    expect((await openPixCheckout(db, 'patron-pix-recurring')).status).toBe(200)
    provider.quirks.mandateCancelRefused = true
    await expect(processWooviPayment(db as never, installmentPaid(pixCorrelation, 'mandate_1', 3000), { railDeps: provider.deps }))
      .resolves.toMatchObject({ state: 'paid', tier: 'patron' })
    // The access and the profile do not wait for Woovi; the row says what is pending.
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_1', woovi_canceled: false })
    expect(provider.mandates.get('mandate_member')).toBe('ACTIVE')
    expect(db.attempt('woovi', mandateReplacementKey('mandate_member'))).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, error: 'woovi-api-error (HTTP 500): Erro interno',
    })
    provider.quirks.mandateCancelRefused = false
    await expect(retryMandateReplacements(db as never, provider.deps, { now: Date.now() + 6 * 60_000 }))
      .resolves.toEqual({ ran: 1, removed: 1, left: 0 })
    expect(provider.mandates.get('mandate_member')).toBe('CANCELED')
    // The cancel flag is about the member mandate: the Patrono one on the profile still renews.
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_1', woovi_canceled: false })
    expect(db.attempt('woovi', mandateReplacementKey('mandate_member'))).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE })
  })

  it('member on Pix Automático while a Patrono clock runs: the start after that clock is kept, and its first charge still takes the place', async () => {
    quiet()
    const patronUntil = new Date(Date.now() + 20 * DAY_MS).toISOString()
    const db = memoryDb({
      profile: { paid: true, paid_until: patronUntil, patron_until: patronUntil, woovi_subscription_id: 'mandate_member', woovi_canceled: false },
      attempts: [installmentRow('mandate_member', 'pix-recurring')],
    })
    const provider = providers(db)
    provider.mandates.set('mandate_member', 'ACTIVE')
    vi.stubGlobal('fetch', provider.fetchImpl)
    const opened = await openPixCheckout(db, 'patron-pix-recurring', { start: 'after-paid-period' })
    expect(opened.status).toBe(200)
    const firstChargeAt = new Date(Date.parse(patronUntil) - 3 * DAY_MS).toISOString()
    expect(await opened.json()).toMatchObject({ ok: true, start: { mode: 'deferred', firstChargeAt } })
    // Both keys on one context: the start of #141 and the member mandate.
    expect(db.attempt('woovi', `attempt:${pixCorrelation}`)?.context).toEqual({
      replaces: { woovi: 'mandate_member' }, recurringStart: { mode: 'deferred', firstChargeAt },
    })
    // Its first installment adds its month after the paid period (a renewal), and is still the one
    // that takes the place of the member mandate.
    await expect(processWooviPayment(db as never, installmentPaid(pixCorrelation, 'mandate_1', 3000), { railDeps: provider.deps }))
      .resolves.toMatchObject({ state: 'paid', tier: 'patron' })
    const grant = db.rpc.mock.calls.find(([name]) => name === 'grant_billing_entitlement')
    expect((grant?.[1] as Row).p_profile_patch).toMatchObject({ _membership_renewal: 'true', _woovi_replaces: 'mandate_member' })
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_1', woovi_canceled: false })
    expect(provider.mandates.get('mandate_member')).toBe('CANCELED')
  })

  it('no second mandate opens over a Patrono one, nor a member one over any, so two never charge', async () => {
    quiet()
    const cases: { mandate: MandatePlan | null; plan: string }[] = [
      { mandate: 'patron-pix-recurring', plan: 'patron-pix-recurring' },
      { mandate: 'patron-pix-recurring', plan: 'pix-recurring' },
      { mandate: 'pix-recurring', plan: 'pix-recurring' },
      // A mandate whose tier billing never recorded for this account is not taken over.
      { mandate: null, plan: 'patron-pix-recurring' },
    ]
    for (const { mandate, plan } of cases) {
      const label = `${mandate ?? 'unknown'} -> ${plan}`
      const db = memoryDb({
        profile: { paid: true, paid_until: memberUntil(), woovi_subscription_id: 'mandate_held', woovi_canceled: false },
        attempts: mandate ? [installmentRow('mandate_held', mandate)] : [],
      })
      const provider = providers(db)
      vi.stubGlobal('fetch', provider.fetchImpl)
      const refused = await openPixCheckout(db, plan)
      expect(refused.status, label).toBe(409)
      expect(await refused.json(), label).toEqual({ error: 'woovi-active-subscription' })
      expect(provider.calls, label).toEqual([])
      expect(db.attempt('woovi', `attempt:${pixCorrelation}`), label).toBeUndefined()
    }
  })

  it('opens no mandate when it cannot read what the running one bills, nor when it cannot name it on the attempt', async () => {
    quiet()
    const seed = () => memoryDb({
      profile: { paid: true, paid_until: memberUntil(), woovi_subscription_id: 'mandate_member', woovi_canceled: false },
      attempts: [installmentRow('mandate_member', 'pix-recurring')],
    })
    const unread = seed()
    const unreadProvider = providers(unread)
    vi.stubGlobal('fetch', unreadProvider.fetchImpl)
    unread.failing.table = 'billing_attempts'
    unread.failing.op = 'select'
    const failedRead = await openPixCheckout(unread, 'patron-pix-recurring')
    expect(failedRead.status).toBe(500)
    expect(await failedRead.json()).toEqual({ error: 'woovi-attempt-read-failed' })
    expect(unreadProvider.calls).toEqual([])
    expect(unread.attempt('woovi', `attempt:${pixCorrelation}`)).toBeUndefined()

    // Without the member mandate on the attempt the new one would never take its place: Woovi hears nothing.
    const unnamed = seed()
    const unnamedProvider = providers(unnamed)
    vi.stubGlobal('fetch', unnamedProvider.fetchImpl)
    unnamed.failing.table = 'billing_attempts'
    unnamed.failing.op = 'update'
    const failedWrite = await openPixCheckout(unnamed, 'patron-pix-recurring')
    expect(failedWrite.status).toBe(500)
    expect(await failedWrite.json()).toEqual({ error: 'woovi-attempt-write-failed' })
    expect(unnamedProvider.calls).toEqual([])

    // The name was written, but the read that checks it fails: nothing is created either.
    const unchecked = seed()
    const uncheckedProvider = providers(unchecked)
    vi.stubGlobal('fetch', uncheckedProvider.fetchImpl)
    const from = unchecked.from
    vi.spyOn(unchecked, 'from').mockImplementation((table: string) => {
      const named = (unchecked.attempt('woovi', `attempt:${pixCorrelation}`)?.context as Row | undefined)?.replaces
      if (table === 'billing_attempts' && named) Object.assign(unchecked.failing, { table, op: 'select' })
      return from(table)
    })
    const failedCheck = await openPixCheckout(unchecked, 'patron-pix-recurring')
    expect(unchecked.attempt('woovi', `attempt:${pixCorrelation}`)?.context).toEqual({ replaces: { woovi: 'mandate_member' } })
    expect(failedCheck.status).toBe(500)
    expect(await failedCheck.json()).toEqual({ error: 'woovi-attempt-write-failed' })
    expect(uncheckedProvider.calls).toEqual([])
  })
})

describe('from the checkout to the payment: a Patron who adds a member plan keeps paying the Patrono', () => {
  const patronUntil = () => new Date(Date.now() + 12 * DAY_MS).toISOString()

  it('Patron on the card, member plan by Pix Automático: the Patrono subscription keeps charging', async () => {
    quiet()
    const until = patronUntil()
    const db = memoryDb({
      profile: { paid: true, paid_until: until, patron_until: until, asaas_subscription_id: 'sub_patron', asaas_canceled: false },
      attempts: [paidRow('sub_patron', 'pay_patron_1', 'patron-card')],
    })
    const provider = providers(db)
    provider.subscription('sub_patron', { pay_patron_1: 'RECEIVED', pay_patron_2: 'PENDING' }, { value: 30 })
    vi.stubGlobal('fetch', provider.fetchImpl)

    expect((await openPixCheckout(db, 'pix-recurring')).status).toBe(200)
    expect(db.attempt('woovi', `attempt:${pixCorrelation}`)?.context).toEqual({ replaces: { asaas: 'sub_patron' } })
    const paid = () => processWooviPayment(db as never, installmentPaid(pixCorrelation, 'mandate_1', 1000), { railDeps: provider.deps })
    await expect(paid()).resolves.toMatchObject({ state: 'paid', tier: 'member' })

    // Asaas was only asked what the subscription bills, before the grant and after it. Nothing was removed.
    expect(provider.calls.filter((call) => call.includes('/v3/')))
      .toEqual(['GET /v3/subscriptions/sub_patron', 'GET /v3/subscriptions/sub_patron'])
    expect(provider.asaas.subscriptions.get('sub_patron')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(provider.asaas.payments.get('pay_patron_2')).toMatchObject({ status: 'PENDING', deleted: false })
    expect(provider.mandates.get('mandate_1')).toBe('ACTIVE')
    // Still a Patron on the card: the profile keeps the subscription as renewing, and the Patrono clock is untouched.
    expect(db.profile()).toMatchObject({
      paid: true, patron_until: until, asaas_subscription_id: 'sub_patron', asaas_canceled: false, woovi_subscription_id: 'mandate_1',
    })
    expect(db.attempt('asaas', cardReplacementKey('sub_patron'))).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron',
      context: { removed: 'sub_patron', replacedBy: 'mandate_1', plan: 'pix-recurring' },
    })
    // The decision is on record: a replay of the installment asks Asaas nothing more.
    const calls = provider.calls.length
    await expect(paid()).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.calls.length).toBe(calls)
  })

  it('Patron on Pix Automático, member plan by card: the Patrono mandate keeps charging', async () => {
    quiet()
    const until = patronUntil()
    const db = memoryDb({
      profile: { paid: true, paid_until: until, patron_until: until, woovi_subscription_id: 'mandate_patron', woovi_canceled: false },
      attempts: [installmentRow('mandate_patron', 'patron-pix-recurring')],
    })
    const provider = providers(db)
    provider.mandates.set('mandate_patron', 'ACTIVE')
    vi.stubGlobal('fetch', provider.fetchImpl)

    expect((await openCheckout(db, 'card')).status).toBe(200)
    expect(db.attempt('asaas', 'checkout:chk_1')?.context).toEqual({ replaces: { woovi: 'mandate_patron' } })
    provider.subscription('sub_member', { pay_member_1: 'CONFIRMED', pay_member_2: 'PENDING' })
    expect((await webhook(db, 'PAYMENT_CONFIRMED', cardPayment('pay_member_1', 'sub_member', 'chk_1'))).status).toBe(200)

    // Woovi was asked nothing (billing knows what the mandate bills), and no provider was written to.
    expect(provider.calls.filter((call) => call.includes('/api/v1/'))).toEqual([])
    expect(providerWrites(provider.calls)).toEqual(['POST /v3/checkouts'])
    expect(provider.mandates.get('mandate_patron')).toBe('ACTIVE')
    expect(db.profile()).toMatchObject({
      paid: true, patron_until: until, woovi_subscription_id: 'mandate_patron', woovi_canceled: false, asaas_subscription_id: 'sub_member',
    })
    expect(db.attempt('woovi', 'subscription:mandate_patron:cancel')).toBeUndefined()
    expect(db.attempt('woovi', mandateReplacementKey('mandate_patron'))).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron',
      context: { removed: 'mandate_patron', replacedBy: 'sub_member', plan: 'card' },
    })
  })
})

// ─── 7. A member plan in between never keeps the Patrono rail charging under a new Patrono plan ───

describe('from the checkout to the payment: a Patron who added a member plan and then changes the Patrono rail', () => {
  const { RAIL_STEP_GAVE_UP } = membershipRails
  const patronUntil = () => new Date(Date.now() + 12 * DAY_MS).toISOString()
  const grantPatch = (db: MemoryDb, key: string) => {
    const grant = db.rpc.mock.calls.find(([name, args]) => name === 'grant_billing_entitlement' && (args as Row).p_grant_key === key)
    return (grant?.[1] as Row).p_profile_patch as Row
  }

  /** A Patron on the card who added the membership by Pix Automático (`mandate_1`), and opened the Patrono one (`mandate_2`). */
  async function patronCardThenBothMandates(options: { asaasDown?: boolean } = {}) {
    const until = patronUntil()
    const db = memoryDb({
      profile: { paid: true, paid_until: until, patron_until: until, asaas_subscription_id: 'sub_patron', asaas_canceled: false },
      attempts: [paidRow('sub_patron', 'pay_patron_1', 'patron-card')],
    })
    const provider = providers(db)
    provider.subscription('sub_patron', { pay_patron_1: 'RECEIVED', pay_patron_2: 'PENDING' }, { value: 30 })
    vi.stubGlobal('fetch', provider.fetchImpl)
    const pay = (mandate: 'mandate_1' | 'mandate_2', number = 1) => {
      const [attempt, cents] = mandate === 'mandate_1' ? [pixCorrelation, 1000] as const : [secondCorrelation, 3000] as const
      return processWooviPayment(db as never, installmentPaid(attempt, mandate, cents, number), { railDeps: provider.deps })
    }
    if (options.asaasDown) provider.deps.fetchImpl = failingAsaas(provider.fetchImpl)
    expect((await openPixCheckout(db, 'pix-recurring')).status).toBe(200)
    await expect(pay('mandate_1')).resolves.toMatchObject({ state: 'paid', tier: 'member' })
    expect(card(db)).toMatchObject({
      ...(options.asaasDown ? { provider_status: RAIL_STEP_FAILED } : { provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron' }),
      context: { replacedBy: 'mandate_1', plan: 'pix-recurring' },
    })
    expect((await openPixCheckout(db, 'patron-pix-recurring', { attemptId: secondAttempt })).status).toBe(200)
    expect(db.attempt('woovi', `attempt:${secondCorrelation}`)?.context).toEqual({ replaces: { asaas: 'sub_patron', woovi: 'mandate_1' } })
    return { db, provider, pay, until }
  }
  const secondAttempt = '00000000-0000-4000-8000-0000000000a2'
  const secondCorrelation = `${userId}:${secondAttempt}`
  const failingAsaas = (fetchImpl: typeof fetch) => (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).includes('api.asaas.com')) throw new TypeError('network')
    return fetchImpl(input, init)
  }) as typeof fetch
  const later = { now: Date.now() + DAY_MS }
  const card = (db: MemoryDb) => db.attempt('asaas', cardReplacementKey('sub_patron'))
  const mandateStep = (db: MemoryDb) => db.attempt('woovi', mandateReplacementKey('mandate_patron'))

  it('Patrono card, member Pix Automático, Patrono Pix Automático: only the Patrono mandate keeps charging', async () => {
    quiet()
    const { db, provider, pay, until } = await patronCardThenBothMandates()

    await expect(pay('mandate_2')).resolves.toMatchObject({ state: 'paid', tier: 'patron' })

    expect(provider.asaas.subscriptions.get('sub_patron')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_patron_2')?.deleted).toBe(true)
    expect(provider.mandates.get('mandate_1')).toBe('CANCELED')
    expect(provider.mandates.get('mandate_2')).toBe('ACTIVE')
    // The grant knew the card ends: the Patrono month goes after the days already paid on it.
    expect(grantPatch(db, 'installment:inst_mandate_2_1')).toMatchObject({ _asaas_replaces: 'sub_patron', _woovi_replaces: 'mandate_1' })
    expect(db.profile()).toMatchObject({
      paid: true, patron_until: new Date(monthAfter(Date.parse(until))).toISOString(),
      woovi_subscription_id: 'mandate_2', woovi_canceled: false, asaas_subscription_id: 'sub_patron', asaas_canceled: true,
    })
    expect(card(db)).toMatchObject({
      status: 'canceled', provider_status: 'DELETED', error: null,
      context: { removed: 'sub_patron', replacedBy: 'mandate_2', plan: 'patron-pix-recurring' },
    })
    // The replays of both first installments, and the next one, ask the providers nothing.
    const calls = provider.calls.length
    for (const mandate of ['mandate_1', 'mandate_2', 'mandate_1'] as const) await expect(pay(mandate)).resolves.toMatchObject({ state: 'duplicate' })
    await expect(pay('mandate_2', 2)).resolves.toMatchObject({ state: 'paid' })
    expect(provider.calls.length).toBe(calls)
  })

  /** A Patron on Pix Automático (`mandate_patron`) who added the membership by card (`sub_member`), and opened the Patrono card checkout. */
  async function patronMandateThenBothCards() {
    const until = patronUntil()
    const db = memoryDb({
      profile: { paid: true, paid_until: until, patron_until: until, woovi_subscription_id: 'mandate_patron', woovi_canceled: false },
      attempts: [installmentRow('mandate_patron', 'patron-pix-recurring')],
    })
    const provider = providers(db)
    provider.mandates.set('mandate_patron', 'ACTIVE')
    vi.stubGlobal('fetch', provider.fetchImpl)
    expect((await openCheckout(db, 'card')).status).toBe(200)
    const memberPayment = provider.payCheckout('chk_1', 'sub_member', 'pay_member_1')
    expect((await webhook(db, 'PAYMENT_CONFIRMED', memberPayment)).status).toBe(200)
    expect(mandateStep(db)).toMatchObject({ provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron', context: { plan: 'card' } })
    expect((await openCheckout(db, 'patron-card')).status).toBe(200)
    expect(db.attempt('asaas', 'checkout:chk_2')?.context).toEqual({ replaces: { asaas: 'sub_member', woovi: 'mandate_patron' } })
    const patronPayment = provider.payCheckout('chk_2', 'sub_patron', 'pay_patron_1', 30)
    return { db, provider, memberPayment, patronPayment }
  }

  it('Patrono Pix Automático, member card, Patrono card: only the Patrono card keeps charging', async () => {
    quiet()
    const { db, provider, memberPayment, patronPayment } = await patronMandateThenBothCards()

    expect((await webhook(db, 'PAYMENT_CONFIRMED', patronPayment)).status).toBe(200)

    expect(provider.mandates.get('mandate_patron')).toBe('CANCELED')
    expect(provider.asaas.subscriptions.get('sub_member')?.deleted).toBe(true)
    expect(provider.asaas.subscriptions.get('sub_patron')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.profile()).toMatchObject({
      paid: true, asaas_subscription_id: 'sub_patron', asaas_canceled: false, woovi_subscription_id: 'mandate_patron', woovi_canceled: true,
    })
    expect(mandateStep(db)).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_DONE, error: null,
      context: { removed: 'mandate_patron', replacedBy: 'sub_patron', plan: 'patron-card' },
    })
    // A later event of either first payment asks the providers nothing.
    const calls = provider.calls.length
    for (const payment of [memberPayment, patronPayment]) {
      expect((await webhook(db, 'PAYMENT_RECEIVED', { ...payment, status: 'RECEIVED' })).status).toBe(200)
    }
    // The webhook only looks up which payment of the subscription is its first.
    expect(provider.calls.slice(calls).filter((call) => call !== 'GET /v3/payments')).toEqual([])
  })

  it('Asaas refuses the removal: a replay of the member installment does not drop it, and the worker finishes it', async () => {
    quiet()
    const { db, provider, pay } = await patronCardThenBothMandates()
    provider.asaas.refuse.remove = true
    await expect(pay('mandate_2')).resolves.toMatchObject({ state: 'paid', tier: 'patron' })
    const pending = { status: 'error', provider_status: RAIL_STEP_FAILED, context: { replacedBy: 'mandate_2', plan: 'patron-pix-recurring', retries: 0 } }
    expect(card(db)).toMatchObject(pending)
    await expect(pay('mandate_1')).resolves.toMatchObject({ state: 'duplicate' })
    expect(card(db)).toMatchObject(pending)
    // Nor once the scheduled retry gave up on it.
    Object.assign(card(db)!, { provider_status: RAIL_STEP_GAVE_UP })
    await expect(pay('mandate_1')).resolves.toMatchObject({ state: 'duplicate' })
    expect(card(db)).toMatchObject({ ...pending, provider_status: RAIL_STEP_GAVE_UP })

    Object.assign(card(db)!, { provider_status: RAIL_STEP_FAILED })
    provider.asaas.refuse.remove = false
    await expect(retryCardReplacements(db as never, provider.deps, later)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
    expect(provider.asaas.subscriptions.get('sub_patron')?.deleted).toBe(true)
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_2', woovi_canceled: false, asaas_canceled: true })
  })

  it.each([RAIL_STEP_FAILED, RAIL_STEP_GAVE_UP])('Asaas down for both payments: the pending row of the member mandate (%s) becomes the Patrono one', async (state) => {
    quiet()
    const { db, provider, pay } = await patronCardThenBothMandates({ asaasDown: true })
    Object.assign(card(db)!, { provider_status: state, context: { ...card(db)!.context as Row, retries: 3 } })
    await expect(pay('mandate_2')).resolves.toMatchObject({ state: 'paid', tier: 'patron' })
    // By the plan of the member mandate the retry would keep the Patrono card charging.
    expect(card(db)).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED,
      context: { removed: 'sub_patron', replacedBy: 'mandate_2', plan: 'patron-pix-recurring', retries: 0 },
    })
    provider.deps.fetchImpl = provider.fetchImpl
    await expect(retryCardReplacements(db as never, provider.deps, later)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
    expect(provider.asaas.subscriptions.get('sub_patron')?.deleted).toBe(true)
  })

  it('a decision of the Patrono mandate stands: no replay of either mandate asks Asaas again', async () => {
    quiet()
    const { db, provider, pay } = await patronCardThenBothMandates()
    // Nothing tells what the subscription bills any more, so the Patrono mandate leaves it too.
    provider.asaas.subscriptions.get('sub_patron')!.value = 13
    Object.assign(db.attempt('asaas', 'payment:pay_patron_1')!, { plan: null, tier: null })
    await expect(pay('mandate_2')).resolves.toMatchObject({ state: 'paid', tier: 'patron' })
    const decided = { provider_status: RAIL_STEP_CLOSED, error: 'rail-tier-unknown', context: { replacedBy: 'mandate_2', plan: 'patron-pix-recurring' } }
    expect(card(db)).toMatchObject(decided)
    const calls = provider.calls.length
    for (const mandate of ['mandate_1', 'mandate_2', 'mandate_1'] as const) await expect(pay(mandate)).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.calls.length).toBe(calls)
    expect(card(db)).toMatchObject(decided)
  })

  it('Woovi refuses the cancel: a later event of the member payment does not drop it, and the worker finishes it', async () => {
    quiet()
    const { db, provider, memberPayment, patronPayment } = await patronMandateThenBothCards()
    provider.quirks.mandateCancelRefused = true
    expect((await webhook(db, 'PAYMENT_CONFIRMED', patronPayment)).status).toBe(200)
    const pending = { status: 'error', provider_status: RAIL_STEP_FAILED, context: { replacedBy: 'sub_patron', plan: 'patron-card', retries: 0 } }
    expect(mandateStep(db)).toMatchObject(pending)
    expect((await webhook(db, 'PAYMENT_RECEIVED', { ...memberPayment, status: 'RECEIVED' })).status).toBe(200)
    expect(mandateStep(db)).toMatchObject(pending)
    provider.quirks.mandateCancelRefused = false
    await expect(retryMandateReplacements(db as never, provider.deps, later)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
    expect(provider.mandates.get('mandate_patron')).toBe('CANCELED')
  })

  it('Woovi refuses the cancel over a pending row of the member card: the row becomes the Patrono one', async () => {
    quiet()
    const { db, provider, patronPayment } = await patronMandateThenBothCards()
    // The member payment could not read what the mandate bills, so its step was left pending.
    Object.assign(mandateStep(db)!, { status: 'error', provider_status: RAIL_STEP_FAILED, error: 'rail-tier-read-failed:XX000' })
    provider.quirks.mandateCancelRefused = true
    expect((await webhook(db, 'PAYMENT_CONFIRMED', patronPayment)).status).toBe(200)
    expect(mandateStep(db)).toMatchObject({
      status: 'error', provider_status: RAIL_STEP_FAILED, context: { removed: 'mandate_patron', replacedBy: 'sub_patron', plan: 'patron-card', retries: 0 },
    })
  })

  it('a new card subscription over the Patrono one: a replay of the member mandate does not drop its pending removal', async () => {
    quiet()
    const { db, provider, pay } = await patronCardThenBothMandates()
    // Any new card subscription takes the place of the earlier one, whatever the tiers.
    const replace = () => replaceCardSubscription(db as never, { userId, plan: planOf('card'), previous: 'sub_patron', current: 'sub_member' }, provider.deps)
    provider.asaas.refuse.remove = true
    await expect(replace()).resolves.toBe('failed')
    await expect(pay('mandate_1')).resolves.toMatchObject({ state: 'duplicate' })
    expect(card(db)).toMatchObject({ provider_status: RAIL_STEP_FAILED, context: { replacedBy: 'sub_member', plan: 'card' } })
    provider.asaas.refuse.remove = false
    await expect(replace()).resolves.toBe('done')
  })
})

// ─── 8. A newer subscription of the same tier decides again what an earlier one left charging ───

describe('from the checkout to the payment: a Pix Automático cancelled and signed again ends the card it finds charging', () => {
  const { RAIL_RETRY_LIMIT, RAIL_STEP_GAVE_UP } = membershipRails
  const secondAttempt = '00000000-0000-4000-8000-0000000000a2'
  const secondCorrelation = `${userId}:${secondAttempt}`
  const later = { now: Date.now() + DAY_MS }
  const card = (db: MemoryDb) => db.attempt('asaas', cardReplacementKey('sub_card'))
  type Price = 10 | 30
  const cardPlanAt = (price: Price) => price === 30 ? 'patron-card' : 'card'

  /** An account on the card (`sub_card`; a paused one ran out of paid days), with both mandate checkouts ready to be opened and paid in turns. */
  function accountOnCard(options: { price?: Price; paused?: boolean; plans?: [MandatePlan, MandatePlan] } = {}) {
    const { price = 10, paused = false, plans = ['pix-recurring', 'pix-recurring'] } = options
    const until = new Date(Date.now() + (paused ? -1 : 12) * DAY_MS).toISOString()
    const db = memoryDb({
      profile: {
        paid: !paused, paid_until: until, patron_until: price === 30 ? until : null, asaas_subscription_id: 'sub_card', asaas_canceled: paused,
      },
      attempts: [paidRow('sub_card', 'pay_card_1', cardPlanAt(price))],
    })
    const provider = providers(db)
    provider.subscription('sub_card', { pay_card_1: 'RECEIVED', pay_card_2: 'PENDING' }, { value: price, status: paused ? 'INACTIVE' : 'ACTIVE' })
    vi.stubGlobal('fetch', provider.fetchImpl)
    const pay = (mandate: 1 | 2, number = 1, options: { mandateEnded?: boolean } = {}) => processWooviPayment(
      db as never,
      installmentPaid(mandate === 1 ? pixCorrelation : secondCorrelation, `mandate_${mandate}`, planOf(plans[mandate - 1]).amount * 100, number),
      { railDeps: provider.deps, ...options },
    )
    const sign = async (mandate: 1 | 2) => {
      expect((await openPixCheckout(db, plans[mandate - 1], mandate === 1 ? {} : { attemptId: secondAttempt })).status).toBe(200)
      expect(db.attempt('woovi', `attempt:${mandate === 1 ? pixCorrelation : secondCorrelation}`)?.context).toMatchObject({ replaces: { asaas: 'sub_card' } })
      await expect(pay(mandate)).resolves.toMatchObject({ state: 'paid' })
    }
    /** What woovi-cancel leaves: the mandate ended at Woovi, the profile marked. */
    const cancelMandate = () => {
      provider.mandates.set('mandate_1', 'CANCELED')
      db.profile().woovi_canceled = true
    }
    /** What asaas-reactivate leaves: the card subscription charges again. */
    const resumeCard = () => {
      provider.asaas.subscriptions.get('sub_card')!.status = 'ACTIVE'
      db.profile().asaas_canceled = false
    }
    const replaysAskNothing = async () => {
      const calls = provider.calls.length
      const row = structuredClone(card(db))
      for (const mandate of [1, 2, 1] as const) await expect(pay(mandate)).resolves.toMatchObject({ state: 'duplicate' })
      expect(provider.calls.length).toBe(calls)
      expect(card(db)).toEqual(row)
    }
    return { db, provider, pay, sign, cancelMandate, resumeCard, replaysAskNothing }
  }

  /** Only the second mandate charges, and its month goes after the days already paid. */
  function onlySecondMandateCharges({ db, provider }: ReturnType<typeof accountOnCard>, paidBefore: number) {
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_card_2')?.deleted).toBe(true)
    expect(provider.asaas.payments.get('pay_card_1')).toMatchObject({ status: 'RECEIVED', deleted: false })
    expect(provider.mandates.get('mandate_2')).toBe('ACTIVE')
    expect(db.profile()).toMatchObject({
      paid: true, paid_until: new Date(monthAfter(paidBefore)).toISOString(), asaas_canceled: true, woovi_subscription_id: 'mandate_2', woovi_canceled: false,
    })
    expect(card(db)).toMatchObject({ status: 'canceled', provider_status: 'DELETED', error: null, context: { removed: 'sub_card', replacedBy: 'mandate_2' } })
  }

  it('a Patrono card kept under the first mandate and then moved to the member price', async () => {
    quiet()
    const account = accountOnCard({ price: 30 })
    const { db, provider } = account
    await account.sign(1)
    expect(card(db)).toMatchObject({ provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron', context: { replacedBy: 'mandate_1' } })
    account.cancelMandate()
    provider.asaas.subscriptions.get('sub_card')!.value = 10

    const paidBefore = Date.parse(String(db.profile().paid_until))
    await account.sign(2)
    onlySecondMandateCharges(account, paidBefore)
    await account.replaysAskNothing()
  })

  it('a card paused under the first mandate and then resumed', async () => {
    quiet()
    const account = accountOnCard({ paused: true })
    const { db } = account
    await account.sign(1)
    expect(card(db)).toMatchObject({ provider_status: RAIL_STEP_CLOSED, context: { replacedBy: 'mandate_1' } })
    account.cancelMandate()
    account.resumeCard()

    const paidBefore = Date.parse(String(db.profile().paid_until))
    await account.sign(2)
    onlySecondMandateCharges(account, paidBefore)
    await account.replaysAskNothing()
  })

  it('the same when the first mandate was a Patrono one and the second is not: the Patrono replay does not decide again', async () => {
    quiet()
    const account = accountOnCard({ paused: true, plans: ['patron-pix-recurring', 'pix-recurring'] })
    const { db, provider } = account
    await account.sign(1)
    account.cancelMandate()
    account.resumeCard()
    // The card is a Patrono one by now: the member mandate leaves it charging, and so does a replay of the Patrono one.
    provider.asaas.subscriptions.get('sub_card')!.value = 30
    await account.sign(2)
    expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(card(db)).toMatchObject({ provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron', context: { replacedBy: 'mandate_2' } })
    await account.replaysAskNothing()
  })

  it('keeps a card that still bills Patrono, and no replay of either mandate asks Asaas or takes the decision back', async () => {
    quiet()
    const account = accountOnCard({ price: 30 })
    const { db, provider } = account
    await account.sign(1)
    account.cancelMandate()
    await account.sign(2)
    expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(card(db)).toMatchObject({ provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron', context: { replacedBy: 'mandate_2' } })
    await account.replaysAskNothing()
    // Not even once the card moved to the member price: that decision is a new subscription's to take.
    provider.asaas.subscriptions.get('sub_card')!.value = 10
    await account.replaysAskNothing()
  })

  it('Asaas refuses the removal: a replay of the first mandate leaves the pending row alone, and the worker finishes it', async () => {
    quiet()
    const account = accountOnCard({ paused: true })
    const { db, provider, pay } = account
    await account.sign(1)
    account.cancelMandate()
    account.resumeCard()
    provider.asaas.refuse.remove = true
    await account.sign(2)
    for (const state of [RAIL_STEP_FAILED, RAIL_STEP_GAVE_UP]) {
      card(db)!.provider_status = state
      const calls = provider.calls.length
      const row = structuredClone(card(db))
      await expect(pay(1)).resolves.toMatchObject({ state: 'duplicate' })
      expect(provider.calls.length).toBe(calls)
      expect(card(db)).toEqual(row)
    }
    card(db)!.provider_status = RAIL_STEP_FAILED
    // A retry that fails keeps on the row that the first mandate already decided.
    await expect(retryCardReplacements(db as never, provider.deps, later)).resolves.toEqual({ ran: 1, removed: 0, left: 0 })
    expect(card(db)).toMatchObject({ provider_status: RAIL_STEP_FAILED, context: { replacedBy: 'mandate_2', retries: 1 } })
    const calls = provider.calls.length
    await expect(pay(1)).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.calls.length).toBe(calls)

    provider.asaas.refuse.remove = false
    await expect(retryCardReplacements(db as never, provider.deps, { now: Date.now() + 3 * DAY_MS })).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    await account.replaysAskNothing()
  })

  it('a removal given up under the first mandate starts its retries over under the second', async () => {
    quiet()
    const account = accountOnCard()
    const { db, provider } = account
    provider.asaas.refuse.remove = true
    await account.sign(1)
    Object.assign(card(db)!, { provider_status: RAIL_STEP_GAVE_UP, context: { ...card(db)!.context as Row, retries: RAIL_RETRY_LIMIT } })
    account.cancelMandate()
    await account.sign(2)
    expect(card(db)).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, context: { replacedBy: 'mandate_2', retries: 0 } })
    provider.asaas.refuse.remove = false
    await expect(retryCardReplacements(db as never, provider.deps, later)).resolves.toEqual({ ran: 1, removed: 1, left: 0 })
  })

  /** What the code before `decidedBefore` left: the row names the first mandate only, and the card charges next to the second one. */
  async function bothChargeOnAnOldRow(plans?: [MandatePlan, MandatePlan]) {
    const account = accountOnCard({ paused: true, plans })
    await account.sign(1)
    account.cancelMandate()
    account.resumeCard()
    const old = structuredClone(card(account.db)!)
    const subscription = account.provider.asaas.subscriptions.get('sub_card')!
    const running = { ...subscription }
    await account.sign(2)
    Object.assign(card(account.db)!, old)
    Object.assign(subscription, running)
    account.db.profile().asaas_canceled = false
    return account
  }
  const cancelRow = { provider: 'woovi', attempt_key: 'subscription:mandate_2:cancel', user_id: userId, subscription_id: 'mandate_2', status: 'canceled', provider_status: 'CANCELED' }
  function cardStays({ db, provider }: ReturnType<typeof accountOnCard>, calls: number, row: Row) {
    expect(provider.calls.length).toBe(calls)
    expect(card(db)).toEqual(row)
    expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.profile().asaas_canceled).toBe(false)
  }

  it.each<[string, (db: MemoryDb) => void]>([
    ['on the profile', (db) => { db.profile().woovi_canceled = true }],
    ['on its cancel row', (db) => { db.tables.billing_attempts.push({ ...cancelRow }) }],
  ])('a row written before this rule: a replay of the second mandate, cancelled %s, leaves the card the player kept', async (_where, cancel) => {
    quiet()
    for (const plans of [undefined, ['pix-recurring', 'patron-pix-recurring']] as const) {
      const account = await bothChargeOnAnOldRow(plans && [...plans])
      const { db, provider, pay } = account
      cancel(db)
      for (const state of [RAIL_STEP_CLOSED, RAIL_STEP_GAVE_UP]) {
        card(db)!.provider_status = state
        const calls = provider.calls.length
        const row = structuredClone(card(db)!)
        await expect(pay(2)).resolves.toMatchObject({ state: 'duplicate' })
        cardStays(account, calls, row)
      }
    }
  })

  it('a row written before this rule: a replay of the second mandate, still running, removes the card', async () => {
    quiet()
    const account = await bothChargeOnAnOldRow()
    await expect(account.pay(2)).resolves.toMatchObject({ state: 'duplicate' })
    expect(account.provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    await account.replaysAskNothing()
  })

  /** The reads `mandateState` makes: the column and the value that tell each one apart. */
  const mandateReads: [string, string, string, string][] = [
    ['the profile', 'profiles', 'id', userId],
    ['its cancel row', 'billing_attempts', 'attempt_key', cancelRow.attempt_key],
    ['the notice of the bank', 'billing_attempts', 'event_type', 'PIX_AUTOMATIC_REJECTED'],
  ]
  function failMandateRead(db: MemoryDb, table: string, column: string, value: string) {
    const from = db.from
    const reads = { count: 0 }
    const spy = vi.spyOn(db, 'from').mockImplementation((name: string) => {
      const query = from(name)
      const eq = query.eq
      query.eq = (by: string, wanted: unknown) => {
        if (name === table && by === column && wanted === value) {
          query.maybeSingle = async () => {
            reads.count++
            return { data: null, error: { code: 'XX000', message: 'read failed' } } as never
          }
        }
        return eq(by, wanted)
      }
      return query
    })
    return { reads, restore: () => spy.mockRestore() }
  }

  it.each(mandateReads)('a mandate that cannot be read (%s) removes nothing, and the next replay decides', async (_what, table, column, value) => {
    quiet()
    const account = await bothChargeOnAnOldRow()
    const { db, provider, pay } = account
    const calls = provider.calls.length
    const row = structuredClone(card(db)!)
    const failing = failMandateRead(db, table, column, value)
    await expect(pay(2)).resolves.toMatchObject({ state: 'duplicate' })
    expect(failing.reads.count).toBeGreaterThan(0)
    cardStays(account, calls, row)
    failing.restore()
    await expect(pay(2)).resolves.toMatchObject({ state: 'duplicate' })
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
  })

  /** The first mandate cancelled, the card charging again, and the checkout of the second one open: the profile still names the first. */
  async function secondMandateOpen() {
    const account = accountOnCard({ paused: true })
    await account.sign(1)
    account.cancelMandate()
    account.resumeCard()
    expect((await openPixCheckout(account.db, 'pix-recurring', { attemptId: secondAttempt })).status).toBe(200)
    expect(account.db.profile().woovi_subscription_id).toBe('mandate_1')
    return account
  }

  it.each(mandateReads)('a first installment granted while its mandate cannot be read (%s) keeps the card and does not mark the mandate as cancelled', async (_what, table, column, value) => {
    quiet()
    const account = await secondMandateOpen()
    const { db, provider, pay } = account
    const calls = provider.calls.length
    const row = structuredClone(card(db)!)
    const failing = failMandateRead(db, table, column, value)
    await expect(pay(2)).resolves.toMatchObject({ state: 'paid' })
    expect(failing.reads.count).toBeGreaterThan(0)
    failing.restore()
    cardStays(account, calls, row)
    expect(db.profile()).toMatchObject({ paid: true, woovi_subscription_id: 'mandate_2', woovi_canceled: false })
  })

  /** What Woovi sends about the second mandate without a payment in it. */
  const noticeOf = (event: string, fields: Row): Row => ({ event, correlationID: secondCorrelation, value: 1000, ...fields })
  /** The notice about the mandate itself: approved, or cancelled at the bank. */
  const mandateNotice = (event: string): Row => noticeOf(event, {
    globalID: 'mandate_2',
    status: event === 'PIX_AUTOMATIC_REJECTED' ? 'INACTIVE' : 'ACTIVE',
    pixRecurring: { status: event.slice('PIX_AUTOMATIC_'.length) },
  })

  it('a second mandate cancelled at the bank before its first installment arrives decides nothing, nor does a replay', async () => {
    quiet()
    const account = await secondMandateOpen()
    const { db, provider, pay } = account
    await expect(processWooviPayment(db as never, mandateNotice('PIX_AUTOMATIC_REJECTED'), { railDeps: provider.deps })).resolves.toMatchObject({ state: 'pending' })
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_1' })
    expect(db.tables.billing_attempts.find((row) => row.attempt_key === cancelRow.attempt_key)).toBeUndefined()

    const calls = provider.calls.length
    const row = structuredClone(card(db)!)
    await expect(pay(2)).resolves.toMatchObject({ state: 'paid' })
    cardStays(account, calls, row)
    expect(db.profile()).toMatchObject({ paid: true, woovi_subscription_id: 'mandate_2', woovi_canceled: true })
    await expect(pay(2)).resolves.toMatchObject({ state: 'duplicate' })
    cardStays(account, calls, row)
  })

  // Both are the subscription itself, with the same `globalID`, and Woovi sends them in any order.
  it.each([
    ['after', ['PIX_AUTOMATIC_APPROVED', 'PIX_AUTOMATIC_REJECTED']],
    ['before', ['PIX_AUTOMATIC_REJECTED', 'PIX_AUTOMATIC_APPROVED']],
  ])('the cancel notice of the bank that comes %s the approval of the same mandate still counts: the card stays, also after a replay', async (_when, events) => {
    quiet()
    const account = await secondMandateOpen()
    const { db, provider, pay } = account
    for (const event of events) await processWooviPayment(db as never, mandateNotice(event), { railDeps: provider.deps })
    expect(db.attempt('woovi', 'event:mandate_2')).toMatchObject({ status: 'rejected', event_type: 'PIX_AUTOMATIC_REJECTED', subscription_id: 'mandate_2' })
    const calls = provider.calls.length
    const row = structuredClone(card(db)!)
    await expect(pay(2)).resolves.toMatchObject({ state: 'paid' })
    cardStays(account, calls, row)
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_2', woovi_canceled: true })
    await expect(pay(2)).resolves.toMatchObject({ state: 'duplicate' })
    cardStays(account, calls, row)
  })

  it('the approval of the mandate alone does not end it: the card is removed', async () => {
    quiet()
    const account = await secondMandateOpen()
    await processWooviPayment(account.db as never, mandateNotice('PIX_AUTOMATIC_APPROVED'), { railDeps: account.provider.deps })
    await expect(account.pay(2)).resolves.toMatchObject({ state: 'paid' })
    expect(account.provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    expect(account.db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_2', woovi_canceled: false })
  })

  it('the cancel notice of the bank that lands while the first installment is granted counts: the card stays', async () => {
    quiet()
    const account = await secondMandateOpen()
    const { db, provider, pay } = account
    const row = structuredClone(card(db)!)
    const rpc = db.rpc.getMockImplementation()!
    db.rpc.mockImplementation(async (name, args) => {
      if (name === 'grant_billing_entitlement') {
        await processWooviPayment(db as never, mandateNotice('PIX_AUTOMATIC_REJECTED'), { railDeps: provider.deps })
      }
      return rpc(name, args)
    })
    await expect(pay(2)).resolves.toMatchObject({ state: 'paid' })
    expect(card(db)).toEqual(row)
    expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_2', woovi_canceled: true })
  })

  it('the notice of the bank about another mandate says nothing about this one', async () => {
    quiet()
    const account = await secondMandateOpen()
    await processWooviPayment(account.db as never, noticeOf('PIX_AUTOMATIC_REJECTED', {
      correlationID: pixCorrelation, globalID: 'mandate_1', status: 'INACTIVE', pixRecurring: { status: 'REJECTED' },
    }), { railDeps: account.provider.deps })
    await expect(account.pay(2)).resolves.toMatchObject({ state: 'paid' })
    expect(account.provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
  })

  it.each(['PIX_AUTOMATIC_COBR_REJECTED', 'PIX_AUTOMATIC_COBR_TRY_REJECTED'])('an installment refused before it is paid (%s) does not end its mandate: the card is removed', async (event) => {
    quiet()
    const account = await secondMandateOpen()
    const { db, provider, pay } = account
    await processWooviPayment(db as never, noticeOf(event, {
      globalID: 'inst_refused', paymentSubscriptionGlobalID: 'mandate_2', status: 'REJECTED', installmentNumber: 1, cobr: { status: 'REJECTED', value: 1000 },
    }), { railDeps: provider.deps })
    expect(db.attempt('woovi', 'event:inst_refused')).toMatchObject({ status: 'rejected', event_type: event, subscription_id: 'mandate_2' })
    await expect(pay(2)).resolves.toMatchObject({ state: 'paid' })
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_2', woovi_canceled: false, asaas_canceled: true })
  })

  const attemptOf = (db: MemoryDb) => db.attempt('woovi', `attempt:${secondCorrelation}`)!
  /** What `closeStaleWooviMandate` leaves on the attempt when another plan is asked for. */
  const closeByCheckout = (db: MemoryDb) => Object.assign(attemptOf(db), { status: 'canceled', provider_status: 'CANCELED', error: 'plan-switched' })

  it.each<[string, { before?: (db: MemoryDb) => void; duringGrant?: (db: MemoryDb) => void; options?: { mandateEnded: boolean } }]>([
    ['on the profile, which names it since the approval', { before: (db) => { Object.assign(db.profile(), { woovi_subscription_id: 'mandate_2', woovi_canceled: true }) } }],
    ['on its cancel row', { before: (db) => { db.tables.billing_attempts.push({ ...cancelRow }) } }],
    ['by a checkout of another plan', { before: closeByCheckout }],
    ['by a checkout of another plan, while the grant runs', { duringGrant: closeByCheckout }],
    ['at the bank, as Woovi just answered', { options: { mandateEnded: true } }],
  ])('a second mandate that ended before its first installment is granted decides nothing, nor does a replay: %s', async (_where, { before, duringGrant, options }) => {
    quiet()
    const account = await secondMandateOpen()
    const { db, provider, pay } = account
    before?.(db)
    const rpc = db.rpc.getMockImplementation()!
    db.rpc.mockImplementation(async (name, args) => {
      const answer = await rpc(name, args)
      if (name === 'grant_billing_entitlement') duringGrant?.(db)
      return answer
    })
    const row = structuredClone(card(db)!)
    const calls = provider.calls.length
    await expect(pay(2, 1, options)).resolves.toMatchObject({ state: 'paid' })
    // Known before the grant, it does not even read the card.
    if (!duringGrant) expect(provider.calls.length).toBe(calls)
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_2', woovi_canceled: true })
    // The webhook of the same installment again: it carries no answer of Woovi about the mandate.
    await expect(pay(2)).resolves.toMatchObject({ state: 'duplicate' })
    expect(card(db)).toEqual(row)
    expect(provider.asaas.subscriptions.get('sub_card')).toMatchObject({ status: 'ACTIVE', deleted: false })
    expect(db.profile().asaas_canceled).toBe(false)
  })

  it.each<[string, Price, Row]>([
    ['a member one: it ends', 10, { status: 'canceled', provider_status: 'DELETED' }],
    ['a Patrono one: it stays, and the row says why', 30, { status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron' }],
  ])('a removal given up under a cancelled Patrono mandate does not hold the row of a member mandate. The card is %s', async (_what, price, outcome) => {
    quiet()
    const account = accountOnCard({ price, plans: ['patron-pix-recurring', 'pix-recurring'] })
    const { db, provider } = account
    provider.asaas.refuse.remove = true
    await account.sign(1)
    Object.assign(card(db)!, { provider_status: RAIL_STEP_GAVE_UP })
    account.cancelMandate()
    provider.asaas.refuse.remove = false
    await account.sign(2)
    expect(card(db)).toMatchObject({ ...outcome, context: { replacedBy: 'mandate_2', decidedBefore: ['mandate_1'] } })
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(price === 10)
    await account.replaysAskNothing()
  })

  it('a removal still being retried under a Patrono mandate holds the row: a member mandate does not decide', async () => {
    quiet()
    const account = accountOnCard({ price: 30, plans: ['patron-pix-recurring', 'pix-recurring'] })
    account.provider.asaas.refuse.remove = true
    await account.sign(1)
    account.cancelMandate()
    const row = structuredClone(card(account.db)!)
    expect(row).toMatchObject({ provider_status: RAIL_STEP_FAILED, context: { replacedBy: 'mandate_1' } })
    await account.sign(2)
    expect(card(account.db)).toEqual(row)
  })

  it('the cancel of a mandate given up under a Patrono card still holds its row against a member card', async () => {
    quiet()
    const { db, provider } = accountOnCard()
    db.tables.billing_attempts.push({
      provider: 'woovi', attempt_key: mandateReplacementKey('mandate_1'), user_id: userId, status: 'error', provider_status: RAIL_STEP_GAVE_UP,
      context: { removed: 'mandate_1', replacedBy: 'sub_patron', plan: 'patron-card', retries: RAIL_RETRY_LIMIT },
    })
    const row = structuredClone(db.attempt('woovi', mandateReplacementKey('mandate_1'))!)
    await expect(replacePixMandate(db as never, { userId, plan: planOf('card'), previous: 'mandate_1', current: 'sub_card' }, provider.deps)).resolves.toBe('skipped')
    expect(db.attempt('woovi', mandateReplacementKey('mandate_1'))).toEqual(row)
  })

  it('a row that cannot be read keeps the decision it holds and who decided before', async () => {
    quiet()
    const account = accountOnCard({ paused: true })
    const { db, pay } = account
    await account.sign(1)
    account.cancelMandate()
    account.resumeCard()
    account.provider.asaas.refuse.remove = true
    await account.sign(2)
    const row = structuredClone(card(db)!)
    expect(row).toMatchObject({ provider_status: RAIL_STEP_FAILED, context: { replacedBy: 'mandate_2', decidedBefore: ['mandate_1'] } })
    const from = db.from
    let reads = 0
    const spy = vi.spyOn(db, 'from').mockImplementation((name: string) => {
      const query = from(name)
      const eq = query.eq
      query.eq = (column: string, value: unknown) => {
        if (value === cardReplacementKey('sub_card')) {
          reads++
          query.maybeSingle = async () => ({ data: null, error: { code: 'XX000', message: 'read failed' } }) as never
        }
        return eq(column, value)
      }
      return query
    })
    await expect(pay(1)).resolves.toMatchObject({ state: 'duplicate' })
    expect(reads).toBeGreaterThan(0)
    expect(card(db)).toEqual(row)
    spy.mockRestore()
  })

  it('a late event of an earlier card subscription does not take the row back, and a removal a person asks for still runs', async () => {
    quiet()
    const account = accountOnCard({ price: 30 })
    const { db, provider } = account
    const replace = (current: string, plan: string, byHand?: boolean) =>
      replaceCardSubscription(db as never, { userId, plan: planOf(plan), previous: 'sub_card', current, byHand }, provider.deps)
    provider.asaas.refuse.remove = true
    await expect(replace('sub_first', 'card')).resolves.toBe('failed')
    await expect(replace('sub_second', 'card')).resolves.toBe('failed')
    expect(card(db)).toMatchObject({ provider_status: RAIL_STEP_FAILED, context: { replacedBy: 'sub_second' } })
    provider.asaas.refuse.remove = false
    const calls = provider.calls.length
    await expect(replace('sub_first', 'card')).resolves.toBe('closed')
    expect(provider.calls.length).toBe(calls)
    expect(card(db)).toMatchObject({ provider_status: RAIL_STEP_FAILED, context: { replacedBy: 'sub_second' } })
    await expect(replace('sub_first', 'card', true)).resolves.toBe('done')
    expect(provider.asaas.subscriptions.get('sub_card')?.deleted).toBe(true)
  })
})

describe('from the checkout to the payment: the other way round, a second card subscription has nothing new to decide about a mandate', () => {
  /** A Patron on Pix Automático who added the membership by card (`sub_first`), left it, and opened another one (`chk_2`). */
  async function twoMemberCards(between: (db: MemoryDb, provider: ReturnType<typeof providers>) => void = () => {}) {
    const until = new Date(Date.now() + 12 * DAY_MS).toISOString()
    const db = memoryDb({
      profile: { paid: true, paid_until: until, patron_until: until, woovi_subscription_id: 'mandate_patron', woovi_canceled: false },
      attempts: [installmentRow('mandate_patron', 'patron-pix-recurring')],
    })
    const provider = providers(db)
    provider.mandates.set('mandate_patron', 'ACTIVE')
    vi.stubGlobal('fetch', provider.fetchImpl)
    expect((await openCheckout(db, 'card')).status).toBe(200)
    expect((await webhook(db, 'PAYMENT_CONFIRMED', provider.payCheckout('chk_1', 'sub_first', 'pay_first_1'))).status).toBe(200)
    expect(db.attempt('woovi', mandateReplacementKey('mandate_patron'))).toMatchObject({ provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron' })
    provider.asaas.subscriptions.get('sub_first')!.status = 'INACTIVE'
    db.profile().asaas_canceled = true
    between(db, provider)
    expect((await openCheckout(db, 'card')).status).toBe(200)
    expect((await webhook(db, 'PAYMENT_CONFIRMED', provider.payCheckout('chk_2', 'sub_second', 'pay_second_1'))).status).toBe(200)
    return { db, provider }
  }

  it('a mandate never changes price: the Patrono one stays, and Woovi is asked nothing', async () => {
    quiet()
    const { db, provider } = await twoMemberCards()
    expect(db.attempt('asaas', 'checkout:chk_2')?.context).toEqual({ replaces: { asaas: 'sub_first', woovi: 'mandate_patron' } })
    expect(provider.mandates.get('mandate_patron')).toBe('ACTIVE')
    expect(provider.calls.filter((call) => call.includes('/api/v1/'))).toEqual([])
    expect(db.attempt('woovi', mandateReplacementKey('mandate_patron'))).toMatchObject({
      provider_status: RAIL_STEP_CLOSED, error: 'rail-bills-patron', context: { replacedBy: 'sub_first' },
    })
  })

  it('a mandate that ended never charges again: the second checkout does not name it', async () => {
    quiet()
    const { db, provider } = await twoMemberCards((account, { mandates }) => {
      mandates.set('mandate_patron', 'CANCELED')
      account.profile().woovi_canceled = true
    })
    expect(db.attempt('asaas', 'checkout:chk_2')?.context).toEqual({ replaces: { asaas: 'sub_first' } })
    expect(provider.calls.filter((call) => call.includes('/api/v1/'))).toEqual([])
  })
})
