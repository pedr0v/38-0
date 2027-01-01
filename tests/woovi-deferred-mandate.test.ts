// One-off PIX -> PIX Automático without charging the paid month twice.
//
// A member who paid the one-off PIX (30 days) and turns on PIX Automático used to pay the first
// monthly charge at once, and that charge restarted the clock from the day of the payment: the
// days already paid were lost. These tests run the real edge entrypoints (woovi-checkout,
// woovi-status, woovi-reconcile) and the real payment code (`processWooviPayment`) over an
// in-memory database and a fake Woovi that keeps its mandates, and pin the two ways out:
//   - `deferred`: Woovi's journey 2, nothing charged at the authorization, first charge on the day
//     the paid period ends;
//   - `now` + `append`: the charge on approval, whose month goes after the running period.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as discord from '../supabase/functions/_shared/discord'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as patronUpgrade from '../supabase/functions/_shared/patronUpgrade'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as roomGift from '../supabase/functions/_shared/roomGift'
import * as stripeMemberRail from '../supabase/functions/_shared/stripeMemberRail'
import * as woovi from '../supabase/functions/_shared/woovi'
import {
  WOOVI_DEFERRED_MIN_LEAD_DAYS,
  WOOVI_RECURRING_GRACE_DAYS,
  wooviDeferredFirstCharge,
  wooviDeferredStartStale,
  wooviPlan,
  wooviRecurringStartFor,
  wooviRecurringStartOf,
  wooviStartAppends,
  wooviSubscriptionBody,
} from '../supabase/functions/_shared/woovi'
import * as wooviBilling from '../supabase/functions/_shared/wooviBilling'
import { processWooviPayment } from '../supabase/functions/_shared/wooviBilling'
import { PIX_AUTO_GRACE_DAYS, PIX_AUTO_MIN_LEAD_DAYS, pixAutoFirstChargeAt } from '../src/pixAutoRenewal'
import { loadEdgeFunction } from './edge-function'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }

type Row = Record<string, unknown>

const DAY = 86_400_000
const NOW = Date.parse('2026-11-18T15:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const USER = '00000000-0000-4000-8000-0000000000a1'
const ATTEMPT = '00000000-0000-4000-8000-0000000000b1'
const OTHER_ATTEMPT = '00000000-0000-4000-8000-0000000000b2'
const correlation = (attempt = ATTEMPT) => `${USER}:${attempt}`
const attemptKey = (attempt = ATTEMPT) => `attempt:${USER}:${attempt}`
const payer = { name: 'Ana Lima', taxId: '123.456.789-09' }
/** The one-off PIX just paid: 30 days sold, 33 of access. */
const PAID_UNTIL = iso(NOW + 33 * DAY)
const FIRST_CHARGE = iso(NOW + 30 * DAY)

function addUtcMonth(ms: number): number {
  const date = new Date(ms)
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 2, 0)).getUTCDate()
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, Math.min(date.getUTCDate(), last),
    date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds())
}

/**
 * The database: profiles, attempts and reconcile targets in memory, with the RPCs the billing code
 * calls. `grant_billing_entitlement` models the member clock of the real function (0188): a renewal
 * adds a calendar month to the running period and never ends before a month from now; any other
 * Woovi grant takes the requested end, so a running period swallows it. `bind_woovi_mandate` is the
 * rule of 0222. supabase/tests/smoke.sql runs the same cases on the real SQL.
 */
function world(profile: Row = {}) {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: USER, paid: false, paid_until: null, patron_until: null, renews_at: null, woovi_subscription_id: null, woovi_canceled: false, woovi_customer_id: null, ...profile }],
    billing_attempts: [],
    woovi_reconcile_targets: [],
  }
  const grantKeys = new Set<string>()
  const timeline: string[] = []
  const fail = { contextWrite: false, bind: false }
  const me = () => tables.profiles[0]

  function from(table: string) {
    const rows = tables[table] ??= []
    const filters: Array<(row: Row) => boolean> = []
    let mutation: Row | undefined
    let descending = false
    let columns: string[] | null = null
    // Only the columns asked for, as the real client returns: one missing from a select is missing here.
    const read = (row: Row): Row => columns
      ? Object.fromEntries(columns.filter((key) => key in row).map((key) => [key, row[key]]))
      : { ...row }
    const matches = () => rows.filter((row) => filters.every((test) => test(row)))
    const query = {
      select: (list?: string) => {
        columns = list && list !== '*' ? list.split(',').map((key) => key.trim()) : null
        return query
      },
      eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query },
      in: (key: string, values: unknown[]) => { filters.push((row) => values.includes(row[key])); return query },
      is: (key: string, value: null) => { filters.push((row) => (row[key] ?? null) === value); return query },
      order: () => { descending = true; return query },
      limit: () => query,
      // A copy, as the real client returns: a later write never changes a row already read.
      maybeSingle: async () => {
        const row = (descending ? [...matches()].reverse() : matches())[0]
        return { data: row ? read(row) : null, error: null }
      },
      update: (row: Row) => { mutation = row; return query },
      upsert: async (row: Row) => {
        const existing = rows.find((item) => item.provider === row.provider && item.attempt_key === row.attempt_key)
        if (existing) Object.assign(existing, row)
        else rows.push({ ...row })
        return { error: null }
      },
      then: (done: (value: { data: Row[]; error: { code: string } | null }) => unknown) => {
        if (mutation && 'context' in mutation && table === 'billing_attempts') {
          if (fail.contextWrite) return Promise.resolve({ data: [], error: { code: 'XX000' } }).then(done)
          // The rail change of every Pix Automático checkout (`replaces`) is written before the start.
          const saved = mutation.context as Row | null
          timeline.push(saved && typeof saved === 'object' && 'recurringStart' in saved ? 'context-saved' : 'replaces-saved')
        }
        const hit = descending ? [...matches()].reverse() : matches()
        if (mutation) hit.forEach((row) => Object.assign(row, mutation))
        return Promise.resolve({ data: hit.map(read), error: null }).then(done)
      },
    }
    return query
  }

  const rpc = vi.fn(async (name: string, args: Row) => {
    if (name === 'claim_woovi_checkout_attempt') {
      const rows = tables.billing_attempts
      const existing = rows.find((row) => row.attempt_key === args.p_attempt_key)
      if (args.p_expected_updated_at != null) {
        if (!existing) return { data: { claimed: false }, error: null }
        existing.provider_status = 'CREATING'
        return { data: { claimed: true, amount: existing.amount }, error: null }
      }
      if (existing) return { data: { claimed: false }, error: null }
      const plan = wooviPlan(args.p_plan)!
      // `billing_attempts_woovi_open_mandate_idx` (0115): one started recurring claim per account.
      const openMandate = rows.some((row) => row.status === 'started' && row.user_id === args.p_user_id
        && String(row.attempt_key).startsWith('attempt:') && wooviPlan(row.plan)?.recurring)
      if (plan.recurring && openMandate) return { data: { claimed: false }, error: null }
      rows.push({
        provider: 'woovi', attempt_key: args.p_attempt_key, user_id: args.p_user_id, email: args.p_email,
        checkout_id: args.p_correlation_id, plan: plan.key, status: 'started', provider_status: 'CREATING',
        amount: plan.amount, tier: plan.tier, context: null, updated_at: iso(Date.now()),
      })
      return { data: { claimed: true, amount: plan.amount }, error: null }
    }
    if (name === 'bind_woovi_mandate') {
      if (fail.bind) return { data: null, error: { code: 'XX000' } }
      const row = me()
      const subscription = String(args.p_subscription_id)
      if (row.woovi_subscription_id === subscription) return { data: row.woovi_canceled !== true, error: null }
      if (row.woovi_subscription_id && row.woovi_canceled !== true) return { data: false, error: null }
      Object.assign(row, {
        woovi_subscription_id: subscription,
        woovi_canceled: false,
        woovi_customer_id: args.p_customer_id ?? row.woovi_customer_id,
        renews_at: args.p_first_charge_at ?? row.renews_at,
      })
      timeline.push('mandate-bound')
      return { data: true, error: null }
    }
    if (name === 'mark_woovi_subscription_canceled') {
      const row = me()
      if (row.woovi_subscription_id !== args.p_subscription_id) return { data: false, error: null }
      row.woovi_canceled = true
      return { data: true, error: null }
    }
    if (name === 'grant_billing_entitlement') {
      const key = String(args.p_grant_key)
      if (grantKeys.has(key)) return { data: false, error: null }
      grantKeys.add(key)
      const patch = (args.p_profile_patch ?? {}) as Row
      const row = me()
      const now = Date.now()
      const current = typeof row.paid_until === 'string' ? Date.parse(row.paid_until) : null
      const requested = typeof patch._membership_paid_until === 'string' ? Date.parse(patch._membership_paid_until) : null
      let until: number
      if (patch._membership_renewal === 'true') {
        const floor = Math.max(requested ?? 0, addUtcMonth(now))
        until = current === null ? floor : Math.max(floor, addUtcMonth(current))
      } else if (requested !== null && requested > now) {
        until = Math.max(now, current ?? now, requested)
      } else {
        until = Math.max(now, current ?? now) + Number(args.p_access_seconds) * 1000
      }
      Object.assign(row, { paid: true, paid_until: iso(until) })
      if (patch.woovi_subscription_id && (!row.woovi_subscription_id || row.woovi_subscription_id === patch.woovi_subscription_id || row.woovi_canceled === true)) {
        row.woovi_subscription_id = patch.woovi_subscription_id
        if ('woovi_canceled' in patch) row.woovi_canceled = patch.woovi_canceled === 'true'
      }
      timeline.push(`grant:${key}`)
      return { data: true, error: null }
    }
    if (name === 'upsert_woovi_reconcile_target') {
      const target = tables.woovi_reconcile_targets.find((row) => row.correlation_id === args.p_correlation_id)
      const values = { plan: args.p_plan, provider_id: args.p_provider_id, state: args.p_state, next_reconcile_at: args.p_next_reconcile_at }
      if (!target) tables.woovi_reconcile_targets.push({ correlation_id: args.p_correlation_id, user_id: args.p_user_id, ...values })
      else if (target.state !== 'canceled') Object.assign(target, values)
      return { data: true, error: null }
    }
    if (name === 'claim_woovi_reconcile_targets') {
      return { data: tables.woovi_reconcile_targets.filter((row) => row.state !== 'canceled'), error: null }
    }
    if (name === 'repair_woovi_renewal_gaps') return { data: [], error: null }
    return { data: true, error: null }
  })

  const db = {
    from,
    rpc,
    auth: { getUser: async () => ({ data: { user: { id: USER, email: 'test@example.invalid' } } }) },
  }
  const attempt = (id = ATTEMPT) => tables.billing_attempts.find((row) => row.attempt_key === attemptKey(id))
  const target = (id = ATTEMPT) => tables.woovi_reconcile_targets.find((row) => row.correlation_id === correlation(id))
  const grants = () => rpc.mock.calls.filter(([name]) => name === 'grant_billing_entitlement').map(([, args]) => args)
  const binds = () => rpc.mock.calls.filter(([name]) => name === 'bind_woovi_mandate').map(([, args]) => args)
  return { db, tables, timeline, fail, me, attempt, target, grants, binds, rpc }
}

type Mandate = { correlationID: string; globalID: string; value: number; status: string; journey: string; mandate: string; dayGenerateCharge: unknown; installments: Row[] }

/** Woovi's side: the mandates it holds, by correlation and by id, and what each request did. */
function fakeWoovi(timeline: string[] = []) {
  const mandates: Mandate[] = []
  const created: Row[] = []
  const calls: string[] = []
  const refuse = { deferred: false, all: false }
  let down = false
  const find = (id: string) => mandates.find((item) => item.correlationID === id || item.globalID === id)
  const view = (item: Mandate) => ({ subscription: {
    correlationID: item.correlationID, globalID: item.globalID, value: item.value, status: item.status,
    dayGenerateCharge: item.dayGenerateCharge, customer: { globalID: 'customer-1' },
    pixRecurring: { emv: `code-${item.globalID}`, journey: item.journey, status: item.mandate },
  } })
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.origin !== 'https://api.woovi.com') return Response.json({})
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url.pathname}`)
    if (down) return Response.json({ error: 'unavailable' }, { status: 503 })
    const parts = url.pathname.split('/').filter(Boolean)
    if (method === 'POST' && url.pathname === '/api/v1/subscriptions') {
      const body = JSON.parse(String(init?.body)) as Row
      const journey = String((body.pixRecurringOptions as Row).journey)
      if (refuse.all || (refuse.deferred && journey === 'ONLY_RECURRENCY')) {
        return Response.json({ error: 'A data de início precisa estar a pelo menos 3 dias de hoje' }, { status: 400 })
      }
      created.push(body)
      timeline.push(`woovi-created:${journey}`)
      const item: Mandate = {
        correlationID: String(body.correlationID), globalID: `sub-${mandates.length + 1}`, value: Number(body.value),
        status: 'ACTIVE', journey, mandate: 'CREATED', dayGenerateCharge: body.dayGenerateCharge, installments: [],
      }
      mandates.push(item)
      return Response.json(view(item))
    }
    const item = find(decodeURIComponent(parts[3] ?? ''))
    if (!item) return Response.json({ error: 'Assinatura não encontrada' }, { status: 400 })
    if (method === 'PUT' && parts[4] === 'cancel') {
      item.status = 'INACTIVE'
      item.mandate = 'CANCELED'
      timeline.push('woovi-canceled')
      return Response.json(view(item))
    }
    if (parts[4] === 'installments') return Response.json({ installments: item.installments, pageInfo: { hasNextPage: false } })
    return Response.json(view(item))
  })
  vi.stubGlobal('fetch', fetchImpl)
  return {
    mandates, created, calls, refuse, find,
    approve: (id: string) => { find(id)!.mandate = 'APPROVED' },
    setDown: (value: boolean) => { down = value },
    posts: () => calls.filter((call) => call === 'POST /api/v1/subscriptions').length,
    cancels: () => calls.filter((call) => call.startsWith('PUT ')).length,
  }
}

const sharedModules = {
  '../_shared/billing.ts': billing,
  '../_shared/billingAudit.ts': billingAudit,
  '../_shared/brPlans.ts': brPlans,
  '../_shared/discord.ts': discord,
  '../_shared/membershipRails.ts': membershipRails,
  '../_shared/memberTrial.ts': memberTrial,
  '../_shared/patronUpgrade.ts': patronUpgrade,
  '../_shared/promoCharges.ts': promoCharges,
  '../_shared/railReplacementRetry.ts': railReplacementRetry,
  '../_shared/roomGift.ts': roomGift,
  '../_shared/stripeMemberRail.ts': stripeMemberRail,
  '../_shared/errorLabel.ts': errorLabel,
  '../_shared/woovi.ts': woovi,
  '../_shared/wooviBilling.ts': wooviBilling,
  '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
  '../_shared/wooviCron.ts': { isWooviCronAuthorizedRequest: () => true },
}
const baseEnv = {
  SUPABASE_URL: 'https://db.example.invalid', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
  WOOVI_APP_ID: 'test-only', WOOVI_API_URL: 'https://api.woovi.com', WOOVI_RECURRING_ENABLED: '1',
}
const edge = (name: string, db: unknown, env: Record<string, string> = {}) => loadEdgeFunction(name, {
  'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
  ...sharedModules,
}, { ...baseEnv, ...env })
const post = (body: Row) => new Request('https://example.invalid/fn', { method: 'POST', body: JSON.stringify(body) })
const checkout = async (db: unknown, body: Row, env: Record<string, string> = {}) => {
  const response = await edge('woovi-checkout', db, env)(post({ plan: 'pix-recurring', attemptId: ATTEMPT, customer: payer, ...body }))
  return { status: response.status, body: await response.json() as Row }
}
const status = async (db: unknown, attemptId = ATTEMPT) => {
  const response = await edge('woovi-status', db)(post({ attemptId }))
  return { status: response.status, body: await response.json() as Row }
}
const asked = { start: 'after-paid-period' }
/** The installment Woovi reports as paid. A mandate creates its first one with itself. */
const paidInstallment = (item: Mandate, fields: Row = {}) => ({
  event: 'PIX_AUTOMATIC_COBR_COMPLETED', status: 'COMPLETED', value: item.value, installmentNumber: 1,
  globalID: `installment-${item.globalID}-1`, correlationID: item.correlationID, paymentSubscriptionGlobalID: item.globalID,
  createdAt: iso(NOW), dateGenerateCharge: iso(NOW), cobr: { status: 'COMPLETED', value: item.value, recurrencyId: 'RN1' },
  ...fields,
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('when the first charge of a PIX Automático happens', () => {
  const memberPlan = wooviPlan('pix-recurring')!
  const patronPlan = wooviPlan('patron-pix-recurring')!
  const on = { requested: true, deferralEnabled: true, now: new Date(NOW) }
  const store = { paid: true, paid_until: PAID_UNTIL, native_subscription_status: 'active', native_subscription_expires_at: PAID_UNTIL }

  it('starts after the paid period when the page asks and the period ends 4 days or more ahead', () => {
    expect(wooviRecurringStartFor({ paid_until: PAID_UNTIL }, memberPlan, on)).toEqual({ mode: 'deferred', firstChargeAt: FIRST_CHARGE })
  })

  it('charges on approval and appends the month when the paid period is too close to its end', () => {
    // The clock ends in 6 days and 23 hours: its paid period ends in 3 days and 23 hours.
    const close = iso(NOW + (WOOVI_RECURRING_GRACE_DAYS + WOOVI_DEFERRED_MIN_LEAD_DAYS) * DAY - 3_600_000)
    expect(wooviRecurringStartFor({ paid_until: close }, memberPlan, on)).toEqual({ mode: 'now', append: true })
    const exact = iso(NOW + (WOOVI_RECURRING_GRACE_DAYS + WOOVI_DEFERRED_MIN_LEAD_DAYS) * DAY)
    expect(wooviRecurringStartFor({ paid_until: exact }, memberPlan, on)).toMatchObject({ mode: 'deferred' })
  })

  it('never defers for a page that did not ask, and still appends the month', () => {
    expect(wooviRecurringStartFor({ paid_until: PAID_UNTIL }, memberPlan, { ...on, requested: false })).toEqual({ mode: 'now', append: true })
  })

  it('the kill switch keeps the charge on approval with the month appended', () => {
    expect(wooviRecurringStartFor({ paid_until: PAID_UNTIL }, memberPlan, { ...on, deferralEnabled: false })).toEqual({ mode: 'now', append: true })
  })

  it.each([
    ['no paid time', {}],
    ['a paid period that already ended', { paid_until: iso(NOW - DAY) }],
    ['the lifetime clock', { paid_until: '2999-12-31T00:00:00.000Z' }],
    ['a card subscription that renews the clock', { paid_until: PAID_UNTIL, asaas_subscription_id: 'sub_card' }],
    ['an AbacatePay subscription that renews the clock', { paid_until: PAID_UNTIL, abacatepay_subscription_id: 'bill_1' }],
    ['an App Store subscription that runs', { ...store, native_store_platform: 'apple' }],
    ['an App Store subscription that runs, with renewal turned off', { ...store, native_store_platform: 'apple', native_subscription_renews: false }],
    ['an App Store subscription that runs, whose renewal is unknown', { ...store, native_store_platform: 'apple', native_subscription_renews: null }],
    ['a Google Play subscription that runs', { ...store, native_store_platform: 'google', native_subscription_renews: true }],
    ['a Google Play subscription that runs, whose renewal is unknown', { ...store, native_store_platform: 'google', native_subscription_renews: null }],
  ])('leaves the clock alone with %s', (_label, profile) => {
    expect(wooviRecurringStartFor(profile, memberPlan, on)).toEqual({ mode: 'now', append: false })
  })

  it.each([
    ['expired', { ...store, native_store_platform: 'apple', native_subscription_status: 'expired', native_subscription_expires_at: iso(NOW - DAY) }],
    ['with no end on record', { ...store, native_store_platform: 'apple', native_subscription_expires_at: null }],
    ['revoked', { ...store, native_store_platform: 'apple', native_subscription_status: 'revoked' }],
    ['canceled on Google Play, with days left', { ...store, native_store_platform: 'google', native_subscription_renews: false }],
  ])('a store subscription that ended no longer renews the clock: %s', (_label, profile) => {
    expect(wooviRecurringStartFor(profile, memberPlan, on)).toEqual({ mode: 'deferred', firstChargeAt: FIRST_CHARGE })
  })

  it('a card subscription the account canceled no longer renews the clock: the month is appended', () => {
    expect(wooviRecurringStartFor({ paid_until: PAID_UNTIL, asaas_subscription_id: 'sub_card', asaas_canceled: true }, memberPlan, on))
      .toEqual({ mode: 'deferred', firstChargeAt: FIRST_CHARGE })
  })

  it('reads the Patrono clock for a Patrono plan and the member clock for a member plan', () => {
    const profile = { paid_until: iso(NOW + 10 * DAY), patron_until: PAID_UNTIL }
    expect(wooviRecurringStartFor(profile, patronPlan, on)).toEqual({ mode: 'deferred', firstChargeAt: FIRST_CHARGE })
    expect(wooviRecurringStartFor(profile, memberPlan, on)).toEqual({ mode: 'deferred', firstChargeAt: iso(NOW + 7 * DAY) })
    expect(wooviRecurringStartFor({ paid_until: PAID_UNTIL }, patronPlan, on)).toEqual({ mode: 'now', append: false })
  })

  it('the page mirrors the date rule of the server on every clock', () => {
    expect(PIX_AUTO_GRACE_DAYS).toBe(WOOVI_RECURRING_GRACE_DAYS)
    expect(PIX_AUTO_MIN_LEAD_DAYS).toBe(WOOVI_DEFERRED_MIN_LEAD_DAYS)
    for (let hours = -48; hours <= 40 * 24; hours += 7) {
      const clock = iso(NOW + hours * 3_600_000)
      expect(pixAutoFirstChargeAt(clock, NOW), clock).toBe(wooviDeferredFirstCharge(clock, new Date(NOW)))
    }
    expect(pixAutoFirstChargeAt(null, NOW)).toBe(wooviDeferredFirstCharge(null, new Date(NOW)))
  })

  it('asks Woovi for the journey that charges nothing at the authorization, on the day the period ends', () => {
    const customer = { name: 'Ana Lima', taxID: '12345678909', email: 'a@example.invalid' }
    expect(wooviSubscriptionBody('c1', customer, new Date(NOW), memberPlan, FIRST_CHARGE)).toMatchObject({
      type: 'PIX_RECURRING', frequency: 'MONTHLY', value: 1000, dayDue: 3, dayGenerateCharge: FIRST_CHARGE,
      pixRecurringOptions: { journey: 'ONLY_RECURRENCY', retryPolicy: 'THREE_RETRIES_7_DAYS' },
    })
    expect(wooviSubscriptionBody('c1', customer, new Date(NOW), memberPlan)).toMatchObject({
      dayGenerateCharge: iso(NOW), pixRecurringOptions: { journey: 'PAYMENT_ON_APPROVAL' },
    })
  })

  it('reads back only a well-formed stored start', () => {
    expect(wooviRecurringStartOf({ recurringStart: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } })).toEqual({ mode: 'deferred', firstChargeAt: FIRST_CHARGE })
    expect(wooviRecurringStartOf({ recurringStart: { mode: 'deferred', firstChargeAt: 'soon' } })).toBeNull()
    expect(wooviRecurringStartOf({ recurringStart: { mode: 'now', append: true } })).toEqual({ mode: 'now', append: true })
    expect(wooviRecurringStartOf({ replaces: { asaas: 'sub' } })).toBeNull()
    expect(wooviRecurringStartOf(null)).toBeNull()
    expect(wooviStartAppends(null)).toBe(false)
    expect(wooviStartAppends({ mode: 'now', append: false })).toBe(false)
    expect(wooviStartAppends({ mode: 'now', append: true })).toBe(true)
    expect(wooviStartAppends({ mode: 'deferred', firstChargeAt: FIRST_CHARGE })).toBe(true)
    expect(wooviDeferredStartStale({ mode: 'deferred', firstChargeAt: iso(NOW + 3 * DAY) }, new Date(NOW))).toBe(false)
    expect(wooviDeferredStartStale({ mode: 'deferred', firstChargeAt: iso(NOW + 3 * DAY - 1) }, new Date(NOW))).toBe(true)
    expect(wooviDeferredStartStale({ mode: 'now', append: true }, new Date(NOW))).toBe(false)
  })
})

describe('woovi-checkout: PIX Automático for an account that already paid a one-off PIX', () => {
  it('opens a mandate that charges nothing today and starts on the day the paid period ends', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    const result = await checkout(w.db, asked)

    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ ok: true, plan: 'pix-recurring', amountBrl: 10, start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } })
    expect(provider.created).toHaveLength(1)
    expect(provider.created[0]).toMatchObject({
      value: 1000, dayGenerateCharge: FIRST_CHARGE, pixRecurringOptions: { journey: 'ONLY_RECURRENCY' },
    })
    // The start is on the attempt before Woovi hears of the mandate: the payment reads it there.
    // The rail change every Pix Automático checkout records (`replaces`) is written just before.
    expect(w.timeline).toEqual(['replaces-saved', 'context-saved', 'woovi-created:ONLY_RECURRENCY'])
    expect(w.attempt()).toMatchObject({
      status: 'started', subscription_id: 'sub-1', context: { recurringStart: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } },
    })
    // Opening the checkout grants nothing, binds nothing and moves no clock.
    expect(w.grants()).toEqual([])
    expect(w.binds()).toEqual([])
    expect(w.me()).toMatchObject({ paid_until: PAID_UNTIL, woovi_subscription_id: null })
  })

  it('a page loaded before the rule gets the charge on approval it can show, with the month appended', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    const result = await checkout(w.db, {})

    expect(result.status).toBe(200)
    expect(result.body.start).toEqual({ mode: 'now', append: true })
    expect(provider.created[0]).toMatchObject({ dayGenerateCharge: iso(NOW), pixRecurringOptions: { journey: 'PAYMENT_ON_APPROVAL' } })
    expect(w.attempt()?.context).toEqual({ replaces: null, recurringStart: { mode: 'now', append: true } })
  })

  it('an account with no paid time buys PIX Automático exactly as before', async () => {
    const w = world()
    const provider = fakeWoovi(w.timeline)
    const result = await checkout(w.db, asked)

    expect(result.status).toBe(200)
    expect(result.body.start).toEqual({ mode: 'now', append: false })
    expect(provider.created[0]).toMatchObject({ pixRecurringOptions: { journey: 'PAYMENT_ON_APPROVAL' } })
    // No start is written: the attempt holds only the rail change of every Pix Automático checkout.
    expect(w.attempt()?.context).toEqual({ replaces: null })
    expect(w.timeline).toEqual(['replaces-saved', 'woovi-created:PAYMENT_ON_APPROVAL'])
  })

  it('the D-3 reminder: the period ends too soon to wait for, so the charge is made now and appended', async () => {
    const w = world({ paid: true, paid_until: iso(NOW + 3 * DAY) })
    const provider = fakeWoovi(w.timeline)
    const result = await checkout(w.db, asked)

    expect(result.body.start).toEqual({ mode: 'now', append: true })
    expect(provider.created[0]).toMatchObject({ pixRecurringOptions: { journey: 'PAYMENT_ON_APPROVAL' } })
  })

  it('the switch WOOVI_DEFERRED_START=off keeps the sale on the charge on approval', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    const result = await checkout(w.db, asked, { WOOVI_DEFERRED_START: 'off' })

    expect(result.body.start).toEqual({ mode: 'now', append: true })
    expect(provider.created[0]).toMatchObject({ pixRecurringOptions: { journey: 'PAYMENT_ON_APPROVAL' } })
  })

  it('Patrono waits for the end of the Patrono period', async () => {
    const w = world({ paid: true, paid_until: iso(NOW + 12 * DAY), patron_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    const result = await checkout(w.db, { ...asked, plan: 'patron-pix-recurring' })

    expect(result.status).toBe(200)
    expect(result.body.start).toEqual({ mode: 'deferred', firstChargeAt: FIRST_CHARGE })
    expect(provider.created[0]).toMatchObject({ dayGenerateCharge: FIRST_CHARGE, value: Math.round(wooviPlan('patron-pix-recurring')!.amount * 100) })
  })

  it('Woovi refuses the deferred mandate: the same request opens the one that charges on approval and says so', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    provider.refuse.deferred = true
    const result = await checkout(w.db, asked)

    expect(result.status).toBe(200)
    expect(result.body.start).toEqual({ mode: 'now', append: true })
    expect(provider.posts()).toBe(2)
    expect(provider.created).toHaveLength(1)
    expect(provider.created[0]).toMatchObject({ dayGenerateCharge: iso(NOW), pixRecurringOptions: { journey: 'PAYMENT_ON_APPROVAL' } })
    // The refusal stays on the attempt as evidence, and never reaches the page.
    expect(w.attempt()?.context).toEqual({ replaces: null, recurringStart: { mode: 'now', append: true, deferredRefused: 'A data de inicio precisa estar a pelo menos 3 dias de hoje' } })
    expect(new TextEncoder().encode(JSON.stringify(w.attempt()?.context)).length).toBeLessThan(512)
    expect(JSON.stringify(result.body)).not.toContain('deferredRefused')
    expect(console.warn).toHaveBeenCalledWith('[woovi-checkout] deferred start refused, charging on approval', expect.any(String))
  })

  it('a refusal of the payer still asks for the address, as before', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    provider.refuse.all = true
    const result = await checkout(w.db, asked)

    expect(result.status).toBe(400)
    expect(result.body).toEqual({ error: 'woovi-recurring-refused', askAddress: true })
    expect(provider.created).toEqual([])
    expect(w.attempt()).toMatchObject({ provider_status: 'CREATE_REFUSED', status: 'started' })
  })

  it('nothing is created at Woovi when the start cannot be stored', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    w.fail.contextWrite = true
    const result = await checkout(w.db, asked)

    expect(result.status).toBe(500)
    expect(provider.posts()).toBe(0)
  })

  it('the same attempt again shows the same mandate with the start stored the first time', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    // The clock moved meanwhile (a gift): the mandate Woovi holds keeps the date it was created with.
    w.me().paid_until = iso(NOW + 63 * DAY)
    vi.setSystemTime(NOW + 60_000)
    const again = await checkout(w.db, {})

    expect(again.status).toBe(200)
    expect(again.body.start).toEqual({ mode: 'deferred', firstChargeAt: FIRST_CHARGE })
    expect(provider.posts()).toBe(1)
    expect(provider.mandates).toHaveLength(1)
  })

  it('adds the start to what the attempt already holds, and a refused deferral keeps it too', async () => {
    // Another rule of the checkout wrote on the attempt first (the rail a paid plan replaces).
    const w = world({ paid: true, paid_until: PAID_UNTIL, asaas_subscription_id: 'sub_card', asaas_canceled: true })
    const provider = fakeWoovi(w.timeline)
    provider.refuse.deferred = true
    const real = w.rpc.getMockImplementation()!
    w.rpc.mockImplementation(async (name, args) => {
      const answer = await real(name, args)
      if (name === 'claim_woovi_checkout_attempt' && w.attempt()) w.attempt()!.context = { replaces: { asaas: 'sub_card' } }
      return answer
    })
    const result = await checkout(w.db, asked)

    expect(result.status).toBe(200)
    // Two writes of the start: the deferred one, then the charge on approval after Woovi's refusal.
    expect(w.timeline.filter((step) => step === 'context-saved')).toHaveLength(2)
    expect(w.attempt()?.context).toEqual({
      replaces: { asaas: 'sub_card' },
      recurringStart: { mode: 'now', append: true, deferredRefused: 'A data de inicio precisa estar a pelo menos 3 dias de hoje' },
    })
  })

  it('never shows as charge-free a mandate Woovi holds in the journey that charges on approval', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    provider.find(correlation())!.journey = 'PAYMENT_ON_APPROVAL'
    vi.setSystemTime(NOW + 60_000)
    const again = await checkout(w.db, asked)

    expect(again.status).toBe(200)
    expect(again.body.start).toEqual({ mode: 'now', append: true })
    expect(w.attempt()?.context).toEqual({ replaces: null, recurringStart: { mode: 'now', append: true, deferredRefused: 'journey-mismatch' } })
  })

  it('another checkout while the deferred code is open is sent back to that code', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    const second = await checkout(w.db, { attemptId: OTHER_ATTEMPT })

    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ error: 'woovi-active-checkout', resumeAttemptId: ATTEMPT })
    expect(provider.posts()).toBe(1)
  })

  describe('a deferred mandate nobody authorized in time', () => {
    const openThenWait = async () => {
      const w = world({ paid: true, paid_until: PAID_UNTIL })
      const provider = fakeWoovi(w.timeline)
      await checkout(w.db, asked)
      // 28 days later: the first charge is 2 days ahead, the D-3 reminder brought the member back.
      vi.setSystemTime(NOW + 28 * DAY)
      return { w, provider }
    }

    it('is ended at Woovi before a new checkout opens, which then charges on approval and appends', async () => {
      const { w, provider } = await openThenWait()
      const result = await checkout(w.db, { ...asked, attemptId: OTHER_ATTEMPT })

      expect(result.status).toBe(200)
      expect(result.body.start).toEqual({ mode: 'now', append: true })
      expect(provider.find(correlation())).toMatchObject({ status: 'INACTIVE', mandate: 'CANCELED' })
      expect(w.attempt()).toMatchObject({ status: 'canceled', error: 'deferred-start-stale' })
      expect(w.attempt(OTHER_ATTEMPT)).toMatchObject({ status: 'started', context: { recurringStart: { mode: 'now', append: true } } })
      // The old mandate is canceled before the new one exists: never two mandates at once.
      expect(w.timeline.indexOf('woovi-canceled')).toBeLessThan(w.timeline.lastIndexOf('woovi-created:PAYMENT_ON_APPROVAL'))
      expect(provider.mandates.filter((item) => item.status === 'ACTIVE')).toHaveLength(1)
    })

    it('reopened under its own attempt, it closes and the page is sent to a fresh attempt', async () => {
      const { w, provider } = await openThenWait()
      const result = await checkout(w.db, asked)

      expect(result.status).toBe(409)
      expect(result.body.error).toBe('woovi-active-checkout')
      expect(result.body.resumeAttemptId).toMatch(/^[0-9a-f-]{36}$/)
      expect(result.body.resumeAttemptId).not.toBe(ATTEMPT)
      expect(provider.cancels()).toBe(1)
      expect(provider.posts()).toBe(1)
      expect(w.attempt()).toMatchObject({ status: 'canceled' })
    })

    it('approved in the bank meanwhile, it is kept and recorded: no cancel, no second mandate', async () => {
      const { w, provider } = await openThenWait()
      provider.approve(correlation())
      const result = await checkout(w.db, { ...asked, attemptId: OTHER_ATTEMPT })

      expect(result.status).toBe(409)
      expect(result.body).toEqual({ error: 'woovi-active-subscription' })
      expect(provider.cancels()).toBe(0)
      expect(provider.posts()).toBe(1)
      expect(w.me()).toMatchObject({ woovi_subscription_id: 'sub-1', woovi_canceled: false, paid_until: PAID_UNTIL })
    })

    it('with Woovi down nothing changes and no second mandate opens', async () => {
      const { w, provider } = await openThenWait()
      provider.setDown(true)
      const result = await checkout(w.db, { ...asked, attemptId: OTHER_ATTEMPT })

      expect(result.status).toBe(502)
      expect(w.attempt()).toMatchObject({ status: 'started' })
      expect(w.attempt(OTHER_ATTEMPT)).toBeUndefined()
      expect(provider.posts()).toBe(1)
    })
  })
})

describe('woovi-status: the wait of a deferred PIX Automático ends with the approval', () => {
  const opened = async (body: Row = asked) => {
    const w = world({ paid: true, paid_until: PAID_UNTIL, renews_at: FIRST_CHARGE })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, body)
    return { w, provider }
  }

  it('stays pending while nobody approved the mandate', async () => {
    const { w } = await opened()
    const result = await status(w.db)

    expect(result.body).toMatchObject({ ok: true, status: 'pending', paid: false })
    expect(result.body).not.toHaveProperty('firstChargeAt')
    expect(w.binds()).toEqual([])
  })

  it('answers `authorized` once the bank approved it: the mandate is on the profile and no clock moved', async () => {
    const { w, provider } = await opened()
    provider.approve(correlation())
    const result = await status(w.db)

    expect(result.body).toMatchObject({ ok: true, status: 'authorized', paid: false, firstChargeAt: FIRST_CHARGE })
    expect(w.binds()).toEqual([{ p_user_id: USER, p_subscription_id: 'sub-1', p_customer_id: 'customer-1', p_first_charge_at: FIRST_CHARGE }])
    expect(w.me()).toMatchObject({ paid_until: PAID_UNTIL, woovi_subscription_id: 'sub-1', woovi_canceled: false, renews_at: FIRST_CHARGE })
    // An approval is never a payment.
    expect(w.grants()).toEqual([])
    expect(w.attempt()).toMatchObject({ status: 'started' })
    // Asked again (another tab): the same answer, the profile untouched.
    const again = await status(w.db)
    expect(again.body).toMatchObject({ status: 'authorized', paid: false })
    expect(w.timeline.filter((entry) => entry === 'mandate-bound')).toHaveLength(1)
  })

  it('a mandate that charges on approval is never `authorized`: only its payment ends the wait', async () => {
    const { w, provider } = await opened({})
    provider.approve(correlation())
    const result = await status(w.db)

    expect(result.body).toMatchObject({ status: 'pending', paid: false })
    expect(w.binds()).toEqual([])
    expect(w.me().woovi_subscription_id).toBeNull()
  })

  it('stays pending when the approval could not be recorded, and records it on the next poll', async () => {
    const { w, provider } = await opened()
    provider.approve(correlation())
    w.fail.bind = true
    expect((await status(w.db)).body).toMatchObject({ status: 'pending', paid: false })
    w.fail.bind = false
    expect((await status(w.db)).body).toMatchObject({ status: 'authorized' })
  })

  it('stays pending when the account already holds another running mandate', async () => {
    const { w, provider } = await opened()
    Object.assign(w.me(), { woovi_subscription_id: 'sub-other', woovi_canceled: false })
    provider.approve(correlation())

    expect((await status(w.db)).body).toMatchObject({ status: 'pending', paid: false })
    expect(w.me().woovi_subscription_id).toBe('sub-other')
  })

  it('ends a code nobody approved once its first charge is under 3 days away', async () => {
    const { w, provider } = await opened()
    vi.setSystemTime(NOW + 27 * DAY + 3_600_000)
    const result = await status(w.db)

    expect(result.body).toMatchObject({ status: 'expired', paid: false })
    expect(provider.find(correlation())).toMatchObject({ mandate: 'CANCELED' })
    expect(w.attempt()).toMatchObject({ status: 'canceled', error: 'deferred-start-stale' })
  })

  it('keeps the code while its first charge is 3 days or more away', async () => {
    const { w, provider } = await opened()
    vi.setSystemTime(NOW + 27 * DAY)
    expect((await status(w.db)).body).toMatchObject({ status: 'pending' })
    expect(provider.cancels()).toBe(0)
  })
})

describe('the payment of a PIX Automático that started over paid time', () => {
  it('deferred: the first installment, charged when the period ends, adds exactly one month after it', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    provider.approve(correlation())
    await status(w.db)
    // The day of the first charge, an hour before the paid period ends. Woovi created the
    // installment with the mandate, 30 days ago.
    vi.setSystemTime(Date.parse(FIRST_CHARGE) - 3_600_000)
    const paid = paidInstallment(provider.find(correlation())!, { createdAt: iso(NOW), dateGenerateCharge: FIRST_CHARGE })
    const result = await processWooviPayment(w.db as never, paid)

    expect(result).toMatchObject({ state: 'paid', tier: 'member' })
    expect(w.grants()).toHaveLength(1)
    expect(w.grants()[0].p_profile_patch).toMatchObject({ _membership_renewal: 'true', woovi_subscription_id: 'sub-1' })
    // One calendar month after the period the one-off PIX paid for: no day charged twice, none lost.
    expect(w.me().paid_until).toBe(iso(addUtcMonth(Date.parse(PAID_UNTIL))))
    // The payment is dated by its charge, never by the day the mandate was created.
    const audit = w.tables.billing_attempts.find((row) => row.attempt_key === `payment:${paid.globalID}`)
    expect(audit).toMatchObject({ status: 'approved', amount: 10, created_at: FIRST_CHARGE, subscription_id: 'sub-1' })
    expect(w.attempt()).toMatchObject({ status: 'approved' })

    // Webhook, status poll and reconcile all report it: one grant.
    expect(await processWooviPayment(w.db as never, paid)).toMatchObject({ state: 'duplicate' })
    expect(w.me().paid_until).toBe(iso(addUtcMonth(Date.parse(PAID_UNTIL))))
  })

  it('deferred, charged late (the bank retried): never less than a month from the payment', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    // Five days after the access ended.
    const late = Date.parse(PAID_UNTIL) + 5 * DAY
    vi.setSystemTime(late)
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!, { createdAt: iso(NOW), dateGenerateCharge: FIRST_CHARGE }))

    expect(Date.parse(String(w.me().paid_until))).toBeGreaterThanOrEqual(addUtcMonth(late))
  })

  it('charged on approval over paid time: the month goes after the days already paid', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, {})
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))

    expect(w.grants()[0].p_profile_patch).toMatchObject({ _membership_renewal: 'true' })
    expect(w.me().paid_until).toBe(iso(addUtcMonth(Date.parse(PAID_UNTIL))))
  })

  it('before this rule the same payment restarted the clock: the paid days were charged twice', async () => {
    // An attempt with no stored start is one from before the rule: its first installment still
    // takes the end the payment asks for, a month and the grace from today, and the 33 days of
    // the one-off PIX vanish inside it. This is the behaviour the stored start replaces.
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, {})
    w.attempt()!.context = null
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))

    expect(w.grants()[0].p_profile_patch).not.toHaveProperty('_membership_renewal')
    const until = Date.parse(String(w.me().paid_until))
    expect(until).toBe(addUtcMonth(NOW) + WOOVI_RECURRING_GRACE_DAYS * DAY)
    expect(until - Date.parse(PAID_UNTIL)).toBeLessThan(3 * DAY)
  })

  it('an account with no paid time keeps the first month counted from its payment', async () => {
    const w = world()
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))

    expect(w.grants()[0].p_profile_patch).not.toHaveProperty('_membership_renewal')
    expect(w.me().paid_until).toBe(iso(addUtcMonth(NOW) + WOOVI_RECURRING_GRACE_DAYS * DAY))
  })

  it('the second installment renews as it always did', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    const mandate = provider.find(correlation())!
    vi.setSystemTime(Date.parse(FIRST_CHARGE))
    await processWooviPayment(w.db as never, paidInstallment(mandate, { dateGenerateCharge: FIRST_CHARGE }))
    const afterFirst = Date.parse(String(w.me().paid_until))
    vi.setSystemTime(addUtcMonth(Date.parse(FIRST_CHARGE)))
    await processWooviPayment(w.db as never, paidInstallment(mandate, {
      installmentNumber: 2, globalID: 'installment-2', dateGenerateCharge: iso(addUtcMonth(Date.parse(FIRST_CHARGE))),
    }))

    expect(w.grants()).toHaveLength(2)
    expect(Date.parse(String(w.me().paid_until))).toBe(addUtcMonth(afterFirst))
  })
})

describe('the approval of a deferred mandate reaches the profile by every path', () => {
  const approvedEvent = (item: Mandate, mandate = 'APPROVED') => ({
    event: 'PIX_AUTOMATIC_APPROVED', status: 'ACTIVE', value: item.value, correlationID: item.correlationID, globalID: item.globalID,
    customer: { name: 'Ana Lima', correlationID: 'customer-correlation' },
    pixRecurring: { recurrencyId: 'RN1', journey: item.journey, status: mandate },
  })

  it('the webhook records it, grants nothing, and a resent event changes nothing', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    const event = approvedEvent(provider.find(correlation())!)

    expect(await processWooviPayment(w.db as never, event)).toMatchObject({ state: 'pending', eventType: 'PIX_AUTOMATIC_APPROVED' })
    expect(w.me()).toMatchObject({ woovi_subscription_id: 'sub-1', woovi_canceled: false, renews_at: FIRST_CHARGE, paid_until: PAID_UNTIL })
    expect(w.grants()).toEqual([])
    await processWooviPayment(w.db as never, event)
    expect(w.timeline.filter((entry) => entry === 'mandate-bound')).toHaveLength(1)
  })

  it('the approval of a mandate that charges on approval records nothing: its payment does', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, {})
    await processWooviPayment(w.db as never, approvedEvent(provider.find(correlation())!))

    expect(w.binds()).toEqual([])
    expect(w.me().woovi_subscription_id).toBeNull()
  })

  it('a late approval event never puts back a mandate the account canceled', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    const event = approvedEvent(provider.find(correlation())!)
    await processWooviPayment(w.db as never, event)
    w.me().woovi_canceled = true
    await processWooviPayment(w.db as never, event)

    expect(w.me()).toMatchObject({ woovi_subscription_id: 'sub-1', woovi_canceled: true })
  })

  it('only an approved mandate is recorded: created, rejected or canceled ones are not', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    for (const mandateStatus of ['CREATED', 'REJECTED', 'CANCELED', undefined]) {
      expect(await woovi.bindDeferredWooviMandate(w.db as never, { attempt: w.attempt()!, subscriptionId: 'sub-1', mandateStatus }))
        .toBe('not-approved')
      // An approval event whose mandate says otherwise records nothing either.
      await processWooviPayment(w.db as never, approvedEvent(provider.find(correlation())!, mandateStatus ?? ''))
    }
    expect(w.binds()).toEqual([])
    expect(w.me().woovi_subscription_id).toBeNull()
    expect(await woovi.bindDeferredWooviMandate(w.db as never, { attempt: w.attempt()!, subscriptionId: 'sub-1', mandateStatus: 'approved' }))
      .toBe('bound')
  })

  it('the reconcile records an approval whose webhook was lost', async () => {
    const w = world({ paid: true, paid_until: PAID_UNTIL })
    const provider = fakeWoovi(w.timeline)
    await checkout(w.db, asked)
    provider.approve(correlation())
    const response = await edge('woovi-reconcile', w.db)(post({}))

    expect(await response.json()).toMatchObject({ ok: true, claimed: 1, failed: 0 })
    expect(w.me()).toMatchObject({ woovi_subscription_id: 'sub-1', woovi_canceled: false, paid_until: PAID_UNTIL })
    expect(w.grants()).toEqual([])
  })
})

describe('a PIX Automático of another plan is open and nobody authorized it', () => {
  const MEMBER = 'pix-recurring'
  const PATRON = 'patron-pix-recurring'
  const alive = (provider: ReturnType<typeof fakeWoovi>) => provider.mandates.filter((item) => item.status === 'ACTIVE')
  const started = async (plan = MEMBER, body: Row = {}, profile: Row = {}) => {
    const w = world(profile)
    const provider = fakeWoovi(w.timeline)
    expect((await checkout(w.db, { plan, ...body })).status).toBe(200)
    return { w, provider }
  }
  /** The page: it asks once, follows the attempt the server names (one hop) and answers the last reply. */
  const page = async (db: unknown, body: Row) => {
    const first = await checkout(db, body)
    const resume = first.body.resumeAttemptId
    if (!resume) return { ...first, attemptId: String(body.attemptId ?? ATTEMPT) }
    return { ...await checkout(db, { ...body, attemptId: resume }), attemptId: String(resume) }
  }

  it.each([
    ['member to Patrono', MEMBER, PATRON],
    ['Patrono to member', PATRON, MEMBER],
    ['member to the lifetime member\'s Patrono', MEMBER, 'patron-pix-recurring-lifetime-member'],
  ])('%s: the old mandate ends at Woovi, then the new one opens', async (_, from, to) => {
    const { w, provider } = await started(from)
    const result = await checkout(w.db, { plan: to, attemptId: OTHER_ATTEMPT })

    expect(result).toMatchObject({ status: 200, body: { plan: to, attemptId: OTHER_ATTEMPT } })
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED', error: 'plan-switched' })
    expect(w.attempt(OTHER_ATTEMPT)).toMatchObject({ status: 'started', plan: to })
    expect(alive(provider).map((item) => item.correlationID)).toEqual([correlation(OTHER_ATTEMPT)])
    expect(w.timeline.indexOf('woovi-canceled')).toBeLessThan(w.timeline.lastIndexOf('woovi-created:PAYMENT_ON_APPROVAL'))
    // One last read of the old mandate stays queued, for a payment made just before the cancel.
    expect(w.target()).toMatchObject({ state: 'active', next_reconcile_at: iso(NOW) })
  })

  it('a deferred mandate that still can start closes for the other plan too', async () => {
    const { w, provider } = await started(MEMBER, asked, { paid: true, paid_until: PAID_UNTIL })
    const result = await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })

    expect(result.status).toBe(200)
    expect(w.attempt()).toMatchObject({ status: 'canceled', error: 'plan-switched' })
    expect(alive(provider)).toHaveLength(1)
  })

  it('the same plan keeps resuming the open code', async () => {
    const { w, provider } = await started(PATRON)
    const result = await page(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })

    expect(result).toMatchObject({ status: 200, attemptId: ATTEMPT })
    expect(provider.posts()).toBe(1)
    expect(provider.cancels()).toBe(0)
  })

  it.each([[MEMBER, PATRON], [PATRON, MEMBER]])('a browser that stored the %s attempt for %s recovers by itself', async (from, to) => {
    const { w, provider } = await started(from)
    const result = await page(w.db, { plan: to })

    expect(result.status).toBe(200)
    expect(result.attemptId).not.toBe(ATTEMPT)
    expect(w.attempt()).toMatchObject({ status: 'canceled', error: 'plan-switched' })
    expect(w.attempt(result.attemptId)).toMatchObject({ status: 'started', plan: to })
    expect(alive(provider)).toHaveLength(1)
  })

  it('a stored id of the other plan goes to the open code of the plan asked for', async () => {
    const { w, provider } = await started()
    await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })
    const result = await page(w.db, { plan: PATRON })

    expect(result).toMatchObject({ status: 200, attemptId: OTHER_ATTEMPT })
    expect(provider.posts()).toBe(2)
    expect(alive(provider)).toHaveLength(1)
  })

  it('back to the first plan, the closed code never shows again', async () => {
    const { w, provider } = await started()
    await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })
    const back = await page(w.db, { plan: MEMBER })

    expect(back.status).toBe(200)
    expect(back.attemptId).not.toBe(ATTEMPT)
    expect(back.body.brCode).not.toBe('code-sub-1')
    expect(w.attempt(OTHER_ATTEMPT)).toMatchObject({ status: 'canceled', error: 'plan-switched' })
    expect(alive(provider).map((item) => item.correlationID)).toEqual([correlation(back.attemptId)])
  })

  it('a stored id of a one-off plan or of another account is still a conflict', async () => {
    const { w } = await started()
    w.attempt()!.plan = 'pix'
    expect(await checkout(w.db, { plan: PATRON })).toMatchObject({ status: 409, body: { error: 'attempt-conflict' } })
    Object.assign(w.attempt()!, { plan: MEMBER, user_id: 'someone-else' })
    expect(await checkout(w.db, { plan: PATRON })).toMatchObject({ status: 409, body: { error: 'attempt-conflict' } })
  })

  it('approved meanwhile, a mandate charged on approval is kept and its payment becomes access', async () => {
    const { w, provider } = await started()
    provider.approve(correlation())
    const result = await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })

    expect(result).toEqual({ status: 409, body: { error: 'woovi-active-subscription' } })
    expect(provider.cancels()).toBe(0)
    expect(provider.posts()).toBe(1)
    expect(w.attempt()).toMatchObject({ status: 'started' })
    expect(w.target()).toMatchObject({ state: 'active', next_reconcile_at: iso(NOW) })

    provider.find(correlation())!.installments = [paidInstallment(provider.find(correlation())!)]
    expect((await status(w.db)).body).toMatchObject({ status: 'paid', paid: true })
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-1' })
  })

  it('paid before Woovi shows the approval, the mandate is kept too', async () => {
    const { w, provider } = await started()
    provider.find(correlation())!.installments = [paidInstallment(provider.find(correlation())!)]
    const result = await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })

    expect(result).toEqual({ status: 409, body: { error: 'woovi-active-subscription' } })
    expect(provider.cancels()).toBe(0)
    expect(provider.posts()).toBe(1)
  })

  it('approved meanwhile, a deferred mandate is recorded on the profile', async () => {
    const { w, provider } = await started(MEMBER, asked, { paid: true, paid_until: PAID_UNTIL })
    provider.approve(correlation())
    const result = await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })

    expect(result).toEqual({ status: 409, body: { error: 'woovi-active-subscription' } })
    expect(provider.posts()).toBe(1)
    expect(w.me()).toMatchObject({ woovi_subscription_id: 'sub-1', woovi_canceled: false, paid_until: PAID_UNTIL })
  })

  it('a payment made just before the cancel still becomes access', async () => {
    const { w, provider } = await started()
    await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })
    provider.find(correlation())!.installments = [paidInstallment(provider.find(correlation())!)]
    await edge('woovi-reconcile', w.db)(post({}))

    expect(w.grants()).toHaveLength(1)
    expect(w.me()).toMatchObject({ paid: true })
  })

  // One signal at a time: with both set, dropping either check goes unnoticed.
  it.each(['woovi-reconcile', 'woovi-status'].flatMap((name) => [
    { name, signal: { status: 'INACTIVE', mandate: 'APPROVED' }, canceled: true },
    { name, signal: { status: 'ACTIVE', mandate: 'CANCELED' }, canceled: true },
    { name, signal: { status: 'ACTIVE', mandate: 'REJECTED' }, canceled: true },
    { name, signal: { status: 'ACTIVE', mandate: 'APPROVED' }, canceled: false },
  ]))('$name: a first installment paid on a mandate that Woovi answers as $signal.status / $signal.mandate is access, and the profile holds it with woovi_canceled $canceled', async ({ name, signal, canceled }) => {
    const { w, provider } = await started()
    const mandate = provider.find(correlation())!
    Object.assign(mandate, signal, { installments: [paidInstallment(mandate)] })
    expect(w.me().woovi_subscription_id).toBeNull()
    await edge(name, w.db)(post({ attemptId: ATTEMPT }))

    expect(w.grants()).toHaveLength(1)
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-1', woovi_canceled: canceled })
  })

  it('with Woovi down nothing closes or opens, and the next try works', async () => {
    const { w, provider } = await started()
    provider.setDown(true)
    const refused = await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })

    expect(refused).toEqual({ status: 502, body: { error: 'woovi-api-unavailable' } })
    expect(w.attempt()).toMatchObject({ status: 'started' })
    expect(w.attempt(OTHER_ATTEMPT)).toBeUndefined()
    expect(provider.posts()).toBe(1)

    provider.setDown(false)
    expect((await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })).status).toBe(200)
    expect(alive(provider)).toHaveLength(1)
  })

  it('a mandate that already ended at Woovi closes here without another cancel', async () => {
    const { w, provider } = await started()
    Object.assign(provider.find(correlation())!, { status: 'INACTIVE', mandate: 'CANCELED' })
    expect((await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })).status).toBe(200)

    expect(provider.cancels()).toBe(0)
    expect(w.attempt()).toMatchObject({ status: 'canceled', error: 'plan-switched' })
  })

  it('closes every open attempt of the other plan, one a failed poll left in error included', async () => {
    const { w, provider } = await started()
    w.attempt()!.status = 'error'
    expect((await checkout(w.db, { plan: MEMBER, attemptId: OTHER_ATTEMPT })).status).toBe(200)
    expect(alive(provider)).toHaveLength(2)
    const third = '00000000-0000-4000-8000-0000000000b3'
    expect((await checkout(w.db, { plan: PATRON, attemptId: third })).status).toBe(200)

    expect(w.attempt()).toMatchObject({ status: 'canceled', error: 'plan-switched' })
    expect(w.attempt(OTHER_ATTEMPT)).toMatchObject({ status: 'canceled', error: 'plan-switched' })
    expect(alive(provider).map((item) => item.correlationID)).toEqual([correlation(third)])
  })

  it('an event row of the open code never hides its attempt', async () => {
    const { w, provider } = await started()
    w.tables.billing_attempts.push({ ...w.attempt()!, attempt_key: 'event:1', context: null })
    expect(await page(w.db, { plan: MEMBER, attemptId: OTHER_ATTEMPT })).toMatchObject({ status: 200, attemptId: ATTEMPT })
    expect((await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })).status).toBe(200)
    expect(alive(provider)).toHaveLength(1)
  })

  it('never closes the member mandate a Patrono one is to take the place of', async () => {
    const { w, provider } = await started()
    provider.approve(correlation())
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))
    w.attempt()!.status = 'error'
    const result = await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })

    expect(result.status).toBe(200)
    expect(provider.cancels()).toBe(0)
    expect(w.attempt(OTHER_ATTEMPT)?.context).toMatchObject({ replaces: { woovi: 'sub-1' } })
  })

  it('waits for a mandate another request is still creating', async () => {
    const { w, provider } = await started()
    Object.assign(w.attempt()!, { provider_status: 'CREATING', subscription_id: null, updated_at: iso(NOW) })
    expect(await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT }))
      .toEqual({ status: 409, body: { error: 'woovi-checkout-in-progress' } })
    expect(provider.cancels()).toBe(0)
  })

  it('an incomplete form closes nothing', async () => {
    const { w, provider } = await started()
    const result = await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT, customer: { name: 'Ana Lima' } })

    expect(result).toMatchObject({ status: 400, body: { error: 'invalid-recurring-customer' } })
    expect(provider.cancels()).toBe(0)
    expect(w.attempt()).toMatchObject({ status: 'started' })
  })

  it('a tab still polling the closed code never opens it again', async () => {
    const { w, provider } = await started()
    await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })
    expect((await status(w.db)).body).toMatchObject({ status: 'canceled', paid: false })
    expect(w.attempt()).toMatchObject({ status: 'canceled', error: 'plan-switched' })

    // The switch may close the attempt while the poll is reading Woovi.
    const race = await started()
    const fetchNow = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/installments')) race.w.attempt()!.status = 'canceled'
      return fetchNow(input, init)
    })
    await status(race.w.db)
    expect(race.w.attempt()).toMatchObject({ status: 'canceled' })
    expect(provider.cancels()).toBe(1)
  })

  /** Holds the create of the first attempt at Woovi until `land`, optionally with another answer. */
  const slowCreate = async (w: ReturnType<typeof world>, answer?: () => Response) => {
    const fetchNow = globalThis.fetch
    let land = () => {}
    const landed = new Promise<void>((done) => { land = done })
    let arrive = () => {}
    const arrived = new Promise<void>((done) => { arrive = done })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && String(init.body).includes(correlation())) {
        arrive()
        await landed
        if (answer) return answer()
      }
      return fetchNow(input, init)
    })
    const reply = checkout(w.db, {})
    await arrived
    return { reply, land }
  }

  it.each([31, 60, 89])('a create still running after %i s makes the other plan wait', async (seconds) => {
    const w = world()
    const provider = fakeWoovi(w.timeline)
    const slow = await slowCreate(w)
    vi.setSystemTime(NOW + seconds * 1000)
    expect(await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT }))
      .toEqual({ status: 409, body: { error: 'woovi-checkout-in-progress' } })

    slow.land()
    expect((await slow.reply).status).toBe(200)
    expect((await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })).status).toBe(200)
    expect(alive(provider).map((item) => item.correlationID)).toEqual([correlation(OTHER_ATTEMPT)])
  })

  it('a create that lands after its attempt closed ends at Woovi and shows no code', async () => {
    const w = world()
    const provider = fakeWoovi(w.timeline)
    const slow = await slowCreate(w)
    vi.setSystemTime(NOW + 91_000)
    expect((await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })).status).toBe(200)
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED', error: 'plan-switched' })

    slow.land()
    expect(await slow.reply).toEqual({ status: 409, body: { error: 'woovi-active-checkout' } })
    expect(provider.posts()).toBe(2)
    expect(alive(provider).map((item) => item.correlationID)).toEqual([correlation(OTHER_ATTEMPT)])
    await status(w.db)
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED', error: 'plan-switched' })
    expect(w.attempt(OTHER_ATTEMPT)).toMatchObject({ status: 'started', plan: PATRON })
  })

  it('a late create Woovi does not let end shows no code either', async () => {
    const w = world()
    const provider = fakeWoovi(w.timeline)
    const slow = await slowCreate(w)
    vi.setSystemTime(NOW + 91_000)
    await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })
    const fetchNow = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => init?.method === 'PUT'
      ? Response.json({ error: 'unavailable' }, { status: 503 }) : fetchNow(input, init))

    slow.land()
    expect(await slow.reply).toEqual({ status: 502, body: { error: 'woovi-api-unavailable' } })
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED' })
    expect(provider.cancels()).toBe(0)
  })

  it.each([
    ['a refusal', () => Response.json({ error: 'CPF inválido' }, { status: 400 }), 400],
    ['an answer that is not the mandate asked for', () => Response.json({ subscription: { correlationID: 'other' } }), 502],
  ])('%s that lands late never reopens the closed attempt', async (_, answer, code) => {
    const w = world()
    fakeWoovi(w.timeline)
    const slow = await slowCreate(w, answer)
    vi.setSystemTime(NOW + 91_000)
    await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })

    slow.land()
    expect((await slow.reply).status).toBe(code)
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED', error: 'plan-switched' })
  })

  it('an attempt a refused payment left as rejected still shows its code', async () => {
    const { w, provider } = await started()
    w.attempt()!.status = 'rejected'
    expect(await checkout(w.db, {})).toMatchObject({ status: 200, body: { brCode: 'code-sub-1' } })
    expect(provider.cancels()).toBe(0)
  })

  it('a payment that crossed the cancel is access, and the new mandate takes the profile once paid', async () => {
    const { w, provider } = await started()
    await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-1', woovi_canceled: true })
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED' })

    provider.approve(correlation(OTHER_ATTEMPT))
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation(OTHER_ATTEMPT))!))
    expect(w.grants()).toHaveLength(2)
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-2', woovi_canceled: false })

    const third = await checkout(w.db, { plan: PATRON, attemptId: '00000000-0000-4000-8000-0000000000b3' })
    expect(third).toEqual({ status: 409, body: { error: 'woovi-active-subscription' } })
    expect(provider.posts()).toBe(2)
  })

  /** Holds what Woovi answers to the first request `matches` picks, already read there, until `land`. */
  const holdAnswer = async (matches: (method: string, url: string) => boolean, send: () => Promise<unknown>) => {
    const fetchNow = globalThis.fetch
    let land = () => {}
    const landed = new Promise<void>((done) => { land = done })
    let arrive = () => {}
    const arrived = new Promise<void>((done) => { arrive = done })
    let held = false
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const answer = await fetchNow(input, init)
      if (!held && matches(init?.method ?? 'GET', String(input))) {
        held = true
        arrive()
        await landed
      }
      return answer
    })
    const reply = send()
    await arrived
    return { reply, land }
  }
  const isRead = (method: string) => method === 'GET'
  const isCancel = (method: string) => method === 'PUT'
  /** The event of one installment the bank refused or canceled. */
  const installmentEvent = (item: Mandate, value: string) => paidInstallment(item, {
    event: 'PIX_AUTOMATIC_COBR_REJECTED', status: value, cobr: { status: value, value: item.value, recurrencyId: 'RN1' },
  })
  const canceledEvent = (item: Mandate) => ({ ...installmentEvent(item, 'CANCELED'), event: 'PIX_AUTOMATIC_COBR_CREATED' })

  it.each(['REJECTED', 'FAILED'])('an installment refused as %s while the code is resumed keeps the mandate and its code', async (value) => {
    const { w, provider } = await started()
    const resumed = await holdAnswer(isRead, () => checkout(w.db, {}))
    await processWooviPayment(w.db as never, installmentEvent(provider.find(correlation())!, value))
    expect(w.attempt()).toMatchObject({ status: 'rejected' })

    resumed.land()
    expect(await resumed.reply).toMatchObject({ status: 200, body: { brCode: 'code-sub-1' } })
    expect(provider.cancels()).toBe(0)
    expect(alive(provider)).toHaveLength(1)

    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-1', woovi_canceled: false })
  })

  it('a mandate the person cancels in the app while its code is resumed shows no code', async () => {
    const { w, provider } = await started(MEMBER, asked, { paid: true, paid_until: PAID_UNTIL })
    const resumed = await holdAnswer(isRead, () => checkout(w.db, asked))
    Object.assign(w.me(), { woovi_subscription_id: 'sub-1', woovi_canceled: false })
    expect((await edge('woovi-cancel', w.db)(post({}))).status).toBe(200)
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED' })

    resumed.land()
    expect(await resumed.reply).toEqual({ status: 409, body: { error: 'woovi-active-checkout' } })
    expect(alive(provider)).toEqual([])
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED' })
    expect(w.me()).toMatchObject({ woovi_canceled: true, paid_until: PAID_UNTIL })
  })

  it.each([
    ['canceled', canceledEvent],
    ['rejected', (item: Mandate) => installmentEvent(item, 'REJECTED')],
  ])('an event that leaves the attempt %s during the close does not lose why it closed', async (moved, event) => {
    const { w, provider } = await started()
    const closing = await holdAnswer(isCancel, () => checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT }))
    await processWooviPayment(w.db as never, event(provider.find(correlation())!))
    expect(w.attempt()).toMatchObject({ status: moved })

    closing.land()
    expect(await closing.reply).toMatchObject({ status: 200 })
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED', error: 'plan-switched' })
    expect(w.target()).toMatchObject({ state: 'active', next_reconcile_at: iso(NOW) })

    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-1', woovi_canceled: true })
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation(OTHER_ATTEMPT))!))
    expect(w.grants()).toHaveLength(2)
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-2', woovi_canceled: false })
  })

  it('a payment recorded between the cancel at Woovi and the close is access on a canceled mandate', async () => {
    const { w, provider } = await started()
    const closing = await holdAnswer(isCancel, () => checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT }))
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-1', woovi_canceled: false })
    const paidUntil = w.me().paid_until

    closing.land()
    await closing.reply
    expect(w.attempt()).toMatchObject({ status: 'approved' })
    expect(w.me()).toMatchObject({ paid: true, paid_until: paidUntil, woovi_canceled: true })
  })

  /** The checkout of another plan closes the attempt after the payment read it and before the grant. */
  const closeBeforeGrant = (w: ReturnType<typeof world>) => {
    let closed = false
    return { ...w.db, rpc: async (name: string, args: Row) => {
      if (name === 'grant_billing_entitlement' && !closed) {
        closed = true
        expect((await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })).status).toBe(200)
      }
      return w.db.rpc(name, args)
    } }
  }

  it('a payment that read the attempt before the close and was granted after it leaves one mandate alive', async () => {
    const { w, provider } = await started()
    await processWooviPayment(closeBeforeGrant(w) as never, paidInstallment(provider.find(correlation())!))
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-1', woovi_canceled: true })

    provider.approve(correlation(OTHER_ATTEMPT))
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation(OTHER_ATTEMPT))!))
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-2', woovi_canceled: false })
    expect(await checkout(w.db, { plan: PATRON, attemptId: '00000000-0000-4000-8000-0000000000b3' }))
      .toEqual({ status: 409, body: { error: 'woovi-active-subscription' } })
    expect(provider.posts()).toBe(2)
  })

  it('an attempt that cannot be read again after the grant keeps the access, and a later read repairs the profile', async () => {
    const { w, provider } = await started()
    const mandate = provider.find(correlation())!
    const crossing = closeBeforeGrant(w)
    const unread = { ...crossing, from: (table: string) => {
      const query = w.db.from(table)
      if (table === 'billing_attempts' && w.grants().length) {
        query.maybeSingle = (async () => ({ data: null, error: { code: 'XX000' } })) as never
      }
      return query
    } }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await processWooviPayment(unread as never, paidInstallment(mandate))
    expect(logged).toHaveBeenCalledWith('[woovi] attempt not read again after the grant', 'XX000')
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-1', woovi_canceled: false })
    expect(w.target()).toMatchObject({ state: 'active' })
    const paidUntil = w.me().paid_until

    mandate.installments = [paidInstallment(mandate)]
    await edge('woovi-reconcile', w.db)(post({}))
    expect(w.me()).toMatchObject({ paid: true, paid_until: paidUntil, woovi_subscription_id: 'sub-1', woovi_canceled: true })
  })

  /** Runs `move` each time the checkout has just read again an attempt its save did not match. */
  const afterReread = (w: ReturnType<typeof world>, move: () => Promise<void>) => ({ ...w.db, from: (table: string) => {
    const query = w.db.from(table)
    const { select, maybeSingle } = query
    query.select = (list?: string) => {
      if (list === 'status,provider_status,updated_at') {
        query.maybeSingle = async () => {
          const row = await maybeSingle()
          await move()
          return row
        }
      }
      return select(list)
    }
    return query
  } })
  /** Resumes the code on `db` while a refused installment moves its attempt. */
  const resumeOverRefusal = async (w: ReturnType<typeof world>, provider: ReturnType<typeof fakeWoovi>, db: unknown) => {
    const resumed = await holdAnswer(isRead, () => checkout(db, {}))
    await processWooviPayment(w.db as never, installmentEvent(provider.find(correlation())!, 'REJECTED'))
    resumed.land()
    return resumed.reply
  }

  it('an attempt that moves after every reread is not saved, and nothing is canceled', async () => {
    const { w, provider } = await started()
    let rereads = 0
    const db = afterReread(w, async () => { w.attempt()!.updated_at = iso(NOW + ++rereads) })
    expect(await resumeOverRefusal(w, provider, db)).toEqual({ status: 500, body: { error: 'woovi-checkout-not-saved' } })
    expect(rereads).toBe(3)
    expect(provider.cancels()).toBe(0)
    expect(alive(provider)).toHaveLength(1)

    vi.setSystemTime(NOW + 60_000)
    expect(await checkout(w.db, {})).toMatchObject({ status: 200, body: { brCode: 'code-sub-1' } })
  })

  it('an attempt closed between the reread and the save shows no code', async () => {
    const { w, provider } = await started()
    let rereads = 0
    const db = afterReread(w, async () => {
      if (++rereads > 1) return
      // A poll opens the refused attempt again, and the checkout of another plan then closes it.
      await status(w.db)
      expect((await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })).status).toBe(200)
      expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED', error: 'plan-switched' })
    })
    expect(await resumeOverRefusal(w, provider, db)).toEqual({ status: 409, body: { error: 'woovi-active-checkout' } })
    expect(rereads).toBe(2)
    expect(alive(provider).map((item) => item.correlationID)).toEqual([correlation(OTHER_ATTEMPT)])
    expect(w.attempt()).toMatchObject({ status: 'canceled', provider_status: 'CANCELED', error: 'plan-switched' })
  })

  it('one canceled installment does not mark the mandate that was then paid as canceled', async () => {
    const { w, provider } = await started()
    Object.assign(w.attempt()!, { status: 'canceled', provider_status: 'CANCELED', error: null })
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-1', woovi_canceled: false })
  })

  it('a payment that crossed the cancel, read after the new mandate was paid, leaves that one on the profile', async () => {
    const { w, provider } = await started()
    await checkout(w.db, { plan: PATRON, attemptId: OTHER_ATTEMPT })
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation(OTHER_ATTEMPT))!))
    await processWooviPayment(w.db as never, paidInstallment(provider.find(correlation())!))

    expect(w.grants()).toHaveLength(2)
    expect(w.me()).toMatchObject({ paid: true, woovi_subscription_id: 'sub-2', woovi_canceled: false })
  })
})

describe('migration 0222: the mandate is recorded without moving a clock', () => {
  const sql = readFileSync(resolve(__dirname, '../supabase/migrations/0222_woovi_mandate_after_paid_period.sql'), 'utf8')
  const body = sql.slice(sql.indexOf('create or replace function public.bind_woovi_mandate'))

  it('writes the mandate and its renewal day only, for the service role only', () => {
    const update = body.slice(body.indexOf('update public.profiles set'), body.indexOf('where id = p_user_id;'))
    expect(update).toContain('woovi_subscription_id = v_subscription')
    expect(update).toContain('woovi_canceled = false')
    expect(update).not.toMatch(/\bpaid\s*=|paid_until\s*=|patron_until\s*=/)
    expect(body).toContain("raise exception 'service-role-only' using errcode = '42501'")
    expect(sql).toMatch(/revoke execute on function public\.bind_woovi_mandate\(uuid, text, text, timestamptz\)\s+from public, anon, authenticated;/)
    expect(sql).toMatch(/grant execute on function public\.bind_woovi_mandate\(uuid, text, text, timestamptz\)\s+to service_role;/)
  })
})
