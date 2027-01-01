// The renewal price of a Black Friday card subscription, when Asaas refuses it after the grant.
//
// The first real sale (15/11/2026) left exactly this: an approved R$59 payment, the subscription
// still at R$59 and one `RAIL_STEP_FAILED` row with no subscription on it. These tests start from
// that state and hold what the retry promises: it finds the subscription again, repeats only the
// Asaas step until it holds, closes the failure row, waits longer after each refusal, and never
// grants, never writes a payment and never touches another account or another kind of step. A
// subscription that no longer charges ends the step instead (until the player resumes it), and a
// round of the retry is bounded in rows and in time, so it cannot hold the worker it rides on.
//
// Asaas refuses a new price on a card subscription with a paid invoice (production, 17/11/2026),
// which is what that first sale is. Such a subscription keeps its R$59 for good, so the step gives
// each invoice the renewal price by itself, as Asaas generates it, and waits in between. Only that
// refusal does it: any other answer, another HTTP 400 included, stays a failure in sight. The
// steps that wait are taken the nearest invoice first, so one that sleeps for a year never stands
// before one that is due.
//
// The shared code and the real entrypoints (asaas-admin-reconcile, woovi-reconcile) run here; only
// the database and Asaas are fakes. The SQL side (no second grant on a replayed payment) is in
// tests/deno/blackFridayBillingDb.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasPause from '../supabase/functions/_shared/asaasPause'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasCanceledCharges from '../supabase/functions/_shared/asaasCanceledCharges'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'
import * as billing from '../supabase/functions/_shared/billing'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as discord from '../supabase/functions/_shared/discord'
import * as doubleCharge from '../supabase/functions/_shared/doubleCharge'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membership from '../supabase/functions/_shared/membership'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as patronUpgrade from '../supabase/functions/_shared/patronUpgrade'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as stripeMemberRail from '../supabase/functions/_shared/stripeMemberRail'
import * as trialCheckoutRecovery from '../supabase/functions/_shared/trialCheckoutRecovery'
import * as trialRestart from '../supabase/functions/_shared/trialRestart'
import * as trialCheckoutReport from '../supabase/functions/_shared/trialCheckoutReport'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import * as woovi from '../supabase/functions/_shared/woovi'
import * as wooviBilling from '../supabase/functions/_shared/wooviBilling'
import * as wooviCron from '../supabase/functions/_shared/wooviCron'
import {
  moveToRenewalPrice,
  pendingRenewalPriceSteps,
  railRetryDueAt,
  railWaitingDueAt,
  renewalPriceStepsReport,
  reopenRenewalPriceStep,
  retryRenewalPriceSteps,
} from '../supabase/functions/_shared/membershipRails'
import { fakeAsaasInvoices, PAID_INVOICE_REFUSAL } from './asaas-invoice-fake'
import { loadEdgeFunction } from './edge-function'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'

type Row = Record<string, unknown>

const USER = '00000000-0000-4000-8000-000000019101'
const OTHER = '00000000-0000-4000-8000-000000019102'
const THIRD = '00000000-0000-4000-8000-000000019103'
const PLAN = 'black-2026-member-annual-card'
const RAIL_KEY = `rail:renewal-price:${USER}:${PLAN}`
const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  ASAAS_API_KEY: 'asaas-test-key',
  WOOVI_APP_ID: 'woovi-test-app',
  WOOVI_API_URL: 'https://api.woovi.com',
  WOOVI_CRON_SECRET: 'cron-test-secret',
}
// The shared billing modules read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => ENV[name] } }

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const T0 = Date.parse('2026-11-15T17:27:04.000Z')
const at = (ms: number) => new Date(ms).toISOString()

/** PostgREST as the billing code uses it, over rows kept in memory. Every write is recorded. */
function database(seed: { attempts?: Row[]; profiles?: Row[] } = {}) {
  const tables: Record<string, Row[]> = {
    billing_attempts: (seed.attempts ?? []).map((row) => ({ ...row })),
    profiles: (seed.profiles ?? []).map((row) => ({ ...row })),
  }
  const writes: { table: string; op: string; row: Row }[] = []
  const rpc = vi.fn<(name: string, args: Row) => Promise<{ data: unknown; error: unknown }>>(async () => ({ data: [], error: null }))
  let clock = T0
  // A column, or a text key of a jsonb column (`context->>lookAt`): text, like PostgREST's `->>`.
  const cell = (row: Row, column: string) => {
    const [name, key] = column.split('->>')
    if (key === undefined) return row[name]
    const value = (row[name] as Row | null | undefined)?.[key]
    return value === undefined || value === null || typeof value === 'string' ? value : JSON.stringify(value)
  }
  function from(table: string) {
    const rows = tables[table] ??= []
    return {
      select() {
        const filters: ((row: Row) => boolean)[] = []
        const orders: { column: string; ascending: boolean; nullsFirst: boolean }[] = []
        let limit = Infinity
        const run = () => {
          const found = rows.filter((row) => filters.every((test) => test(row)))
          found.sort((a, b) => {
            for (const { column, ascending, nullsFirst } of orders) {
              const [left, right] = [cell(a, column), cell(b, column)]
              const [noLeft, noRight] = [left === null || left === undefined, right === null || right === undefined]
              if (noLeft && noRight) continue
              if (noLeft || noRight) return (noLeft ? -1 : 1) * (nullsFirst ? 1 : -1)
              const compared = String(left).localeCompare(String(right)) * (ascending ? 1 : -1)
              if (compared) return compared
            }
            return 0
          })
          return found.slice(0, limit).map((row) => ({ ...row }))
        }
        const query = {
          // Also a text key of a jsonb column (`context->>trialSweep`, the trial sweep's queue).
          eq(column: string, value: unknown) { filters.push((row) => cell(row, column) === value); return query },
          in(column: string, values: readonly unknown[]) { filters.push((row) => values.includes(row[column])); return query },
          // Only times are compared, and every row here holds them as ISO text.
          lte(column: string, value: unknown) { filters.push((row) => typeof row[column] === 'string' && String(row[column]) <= String(value)); return query },
          // Like PostgreSQL: the rows without a value come last going up and first going down, unless told.
          order(column: string, options?: Row) {
            const ascending = options?.ascending !== false
            orders.push({ column, ascending, nullsFirst: options?.nullsFirst === undefined ? !ascending : options.nullsFirst === true })
            return query
          },
          limit(count: number) { limit = count; return query },
          maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
          then: (done: (value: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(done),
        }
        return query
      },
      async upsert(row: Row, options?: Row) {
        writes.push({ table, op: 'upsert', row })
        const keys = String(options?.onConflict ?? 'id').split(',')
        const defined = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
        const existing = rows.find((item) => keys.every((key) => item[key] === row[key]))
        if (existing) Object.assign(existing, defined)
        else rows.push({ created_at: at(clock), updated_at: at(clock), ...defined })
        return { error: null }
      },
      async insert(row: Row) {
        writes.push({ table, op: 'insert', row })
        rows.push({ created_at: at(clock), ...row })
        return { error: null }
      },
      update(patch: Row) {
        const filters: ((row: Row) => boolean)[] = []
        const run = () => {
          const changed = rows.filter((row) => filters.every((test) => test(row)))
          if (changed.length) writes.push({ table, op: 'update', row: patch })
          for (const row of changed) Object.assign(row, patch)
          return changed
        }
        const mutation = {
          eq(column: string, value: unknown) { filters.push((row) => cell(row, column) === value); return mutation },
          in(column: string, values: readonly unknown[]) { filters.push((row) => values.includes(row[column])); return mutation },
          is(column: string) { filters.push((row) => cell(row, column) === null || cell(row, column) === undefined); return mutation },
          select: () => Promise.resolve({ data: run(), error: null }),
          then: (done: (value: unknown) => unknown) => Promise.resolve({ error: run() && null }).then(done),
        }
        return mutation
      },
    }
  }
  const attempt = (key: string) => tables.billing_attempts.find((row) => row.attempt_key === key)
  return {
    client: { from, rpc }, db: { from, rpc } as never, tables, writes, rpc, attempt,
    /** Moves the clock the database stamps new rows with. */
    setClock(ms: number) { clock = ms },
  }
}

/**
 * Asaas: subscriptions with a price and a status, the charges not billed yet, and an optional
 * refusal. `onCall` runs before each answer (a slow Asaas moves the clock there); with `hung` a
 * call never answers and ends only when the caller's own timeout aborts it, like a real fetch.
 */
function fakeAsaas(subscriptions: Record<string, { value: number; status?: string; deleted?: boolean; nextDueDate?: string; pending?: number }>) {
  const state = { refuse: null as null | { status: number; body: unknown }, down: false, hung: false, onCall: null as null | (() => void) }
  const calls: string[] = []
  const puts: Row[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url.pathname}`)
    expect(url.origin).toBe('https://api.asaas.com')
    expect((init?.headers as Record<string, string>).access_token).toBe('asaas-test-key')
    if (state.down) throw new TypeError('fetch failed')
    if (state.hung) {
      const signal = init?.signal as AbortSignal
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    }
    state.onCall?.()
    if (url.pathname === '/v3/payments') {
      const id = url.searchParams.get('subscription') ?? ''
      const data = Array.from({ length: subscriptions[id]?.pending ?? 0 }, (_, index) => ({
        id: `pay_next_${id}_${index}`, subscription: id, status: 'PENDING',
      }))
      return Response.json({ data, hasMore: false })
    }
    const id = decodeURIComponent(url.pathname.replace('/v3/subscriptions/', ''))
    const subscription = subscriptions[id]
    if (!subscription) return Response.json({ errors: [{ code: 'not_found' }] }, { status: 404 })
    if (method === 'PUT') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Row
      puts.push({ id, ...body })
      if (state.refuse) return Response.json(state.refuse.body, { status: state.refuse.status })
      if (typeof body.value === 'number') subscription.value = body.value
      if (typeof body.status === 'string') subscription.status = body.status
      if (typeof body.nextDueDate === 'string') subscription.nextDueDate = body.nextDueDate
    }
    return Response.json({
      id, value: subscription.value, status: subscription.status ?? 'ACTIVE', nextDueDate: subscription.nextDueDate,
      ...(subscription.deleted ? { deleted: true } : {}),
    })
  }) as typeof fetch
  return { fetchImpl, calls, puts, state, subscriptions }
}

const TOKENIZATION = { errors: [{ code: 'invalid_action', description: 'Para alterar o valor da assinatura a tokenização deve estar habilitada.' }] }
const TOKENIZATION_DETAIL = `${TOKENIZATION.errors[0].code}: ${TOKENIZATION.errors[0].description}`
// Asaas failing, as opposed to refusing (HTTP 400): the step stays a failure and is retried.
const UNAVAILABLE = { status: 503, body: { errors: [{ code: 'service_unavailable', description: 'Serviço temporariamente indisponível.' }] } }

/** Production on 15/11: the approved R$59 payment and the failure row, which has no subscription. */
function firstSale(overrides: { failure?: Row } = {}) {
  return database({
    attempts: [
      { provider: 'asaas', attempt_key: 'payment:pay_first', user_id: USER, payment_id: 'pay_first', checkout_id: 'chk_first',
        subscription_id: 'sub_first', plan: PLAN, tier: 'member', status: 'approved', provider_status: 'CONFIRMED',
        event_type: 'PAYMENT_CONFIRMED', amount: 59, created_at: '2026-11-15T15:00:00.000Z', updated_at: at(T0) },
      { provider: 'asaas', attempt_key: 'checkout:chk_first', user_id: USER, checkout_id: 'chk_first', plan: PLAN,
        status: 'started', provider_status: 'NO_PAYMENT', event_type: 'RECONCILE', amount: 59, created_at: at(T0 - MINUTE), updated_at: at(T0) },
      { provider: 'asaas', attempt_key: RAIL_KEY, user_id: USER, plan: PLAN, status: 'error', provider_status: 'RAIL_STEP_FAILED',
        event_type: 'renewal-price', error: 'asaas-subscription-update-http-400', currency: 'BRL', created_at: at(T0), updated_at: at(T0),
        ...overrides.failure },
    ],
    profiles: [{ id: USER, paid: true, paid_until: '2027-11-20T17:27:04.684Z', asaas_subscription_id: 'sub_first', asaas_plan: null, pending_plan_change: null }],
  })
}

const deps = (asaas: ReturnType<typeof fakeAsaas>) => ({ asaasApiKey: 'asaas-test-key', fetchImpl: asaas.fetchImpl })

/** A pending step of the newer kind: its row already says which subscription it is about. */
function pendingStep(userId: string, plan: string, subscriptionId: string, failedAt: number): Row {
  return {
    provider: 'asaas', attempt_key: `rail:renewal-price:${userId}:${plan}`, user_id: userId, plan, subscription_id: subscriptionId,
    status: 'error', provider_status: 'RAIL_STEP_FAILED', event_type: 'renewal-price', error: 'asaas-subscription-update-http-400',
    currency: 'BRL', created_at: at(failedAt), updated_at: at(failedAt),
  }
}

/**
 * A step that waits for the invoices of its subscription, as an earlier run left it: last looked
 * at on `lookedAt` and, when no invoice exists yet, asleep until `lookAt`.
 */
function waitingStep(userId: string, plan: string, subscriptionId: string, lookedAt: number, lookAt?: number): Row {
  return {
    provider: 'asaas', attempt_key: `rail:renewal-price:${userId}:${plan}`, user_id: userId, plan, subscription_id: subscriptionId,
    status: 'ignored', provider_status: 'RAIL_STEP_WAITING', event_type: 'renewal-price', currency: 'BRL', error: PAID_REFUSAL,
    context: { renewalByInvoice: true, ...(lookAt === undefined ? {} : { lookAt: at(lookAt) }) },
    created_at: at(T0), updated_at: at(lookedAt),
  }
}

/** Three accounts with a pending step, the oldest first: sub_first (R$59), sub_b (R$179), sub_c (R$15). */
function threePending() {
  const world = firstSale()
  world.tables.billing_attempts.push(
    pendingStep(OTHER, 'black-2026-patron-annual-card', 'sub_b', T0 + MINUTE),
    pendingStep(THIRD, 'black-2026-patron-upgrade-card', 'sub_c', T0 + 2 * MINUTE),
  )
  return { world, asaas: fakeAsaas({ sub_first: { value: 59 }, sub_b: { value: 179 }, sub_c: { value: 15 } }) }
}

const roundLine = (round: Row) => ['[membership-rails] renewal-price retry round', JSON.stringify(round)]

const DAY = 24 * HOUR
const day = (date: string, time = '00:05:00') => Date.parse(`${date}T${time}.000Z`)
/** What production holds on the failure row of the first sale since 17/11. */
const PAID_REFUSAL = `asaas-subscription-update-http-400 | ${PAID_INVOICE_REFUSAL.code}: ${PAID_INVOICE_REFUSAL.description}`
const RENEWAL_DESCRIPTION: Record<string, string> = {
  'black-2026-member-annual-card': 'Membro 38-0 · assinatura anual',
  'black-2026-patron-annual-card': 'Patrono 38-0 · assinatura anual',
  'black-2026-patron-upgrade-card': 'Patrono 38-0 · mensal (cartão)',
}

/**
 * A promo card plan sold through the hosted Checkout, at Asaas as the invoice fake models it: the
 * subscription was created at the promo price on 15/11/2026 and its first invoice is paid, so
 * Asaas refuses a new price on it. `failure`: the row the step left, as production holds it;
 * without it the step has not run yet. The clock must be faked at `T0` before.
 */
async function hostedSale(plan: string = PLAN, options: { failure?: boolean } = {}) {
  const asaas = fakeAsaasInvoices()
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) =>
    await asaas.handle(input, init) ?? Response.json({ error: 'unexpected call' }, { status: 599 })) as typeof fetch
  const promo = brPlans.brPlanFromKey(plan)!
  const created = await fetchImpl('https://api.asaas.com/v3/subscriptions', {
    method: 'POST', headers: { access_token: 'asaas-test-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customer: 'cus_first', billingType: 'CREDIT_CARD', value: promo.amount, nextDueDate: '2026-11-15', cycle: promo.asaasCycle,
      description: promo.itemDescription, externalReference: USER,
    }),
  })
  const subscriptionId = String((await created.json() as Row).id)
  const first = [...asaas.payments.values()].find((payment) => payment.dueDate === '2026-11-15')!
  asaas.pay(String(first.id))
  // No charge is due yet; this only puts `nextDueDate` on the first one Asaas has yet to generate.
  asaas.generate()
  asaas.calls.length = 0
  asaas.sent.length = 0
  const key = `rail:renewal-price:${USER}:${plan}`
  const world = database({
    attempts: [
      { provider: 'asaas', attempt_key: `payment:${first.id}`, user_id: USER, payment_id: first.id, checkout_id: 'chk_first',
        subscription_id: subscriptionId, plan, tier: promo.tier, status: 'approved', provider_status: 'CONFIRMED',
        event_type: 'PAYMENT_CONFIRMED', amount: promo.amount, created_at: '2026-11-15T15:00:00.000Z', updated_at: at(T0) },
      { provider: 'asaas', attempt_key: 'checkout:chk_first', user_id: USER, checkout_id: 'chk_first', plan,
        status: 'started', provider_status: 'NO_PAYMENT', event_type: 'RECONCILE', amount: promo.amount, created_at: at(T0 - MINUTE), updated_at: at(T0) },
      ...(options.failure === false ? [] : [{
        provider: 'asaas', attempt_key: key, user_id: USER, plan, subscription_id: subscriptionId, checkout_id: 'chk_first',
        status: 'error', provider_status: 'RAIL_STEP_FAILED', event_type: 'renewal-price', error: PAID_REFUSAL, currency: 'BRL',
        created_at: at(T0), updated_at: at(T0 + 2 * DAY),
      }]),
    ],
    profiles: [{ id: USER, paid: true, paid_until: '2027-11-20T17:27:04.684Z', asaas_subscription_id: subscriptionId, asaas_plan: null, pending_plan_change: null }],
  })
  const calls = (prefix: string) => asaas.calls.filter((call) => call.startsWith(prefix)).length
  /** The scheduled worker runs at `now`, with the rows and the time woovi-reconcile gives the retry. */
  const tick = async (now: number) => {
    vi.setSystemTime(now)
    world.setClock(now)
    return await retryRenewalPriceSteps(world.db, { asaasApiKey: 'asaas-test-key', fetchImpl }, { limit: 2, budgetMs: 20_000 })
  }
  /** Asaas generates the charges due within 40 days of `now`. */
  const generateAt = (now: number) => {
    vi.setSystemTime(now)
    return asaas.generate()
  }
  const waiting = [{ userId: USER, plan, subscriptionId, result: 'waiting' }]
  return {
    world, asaas, fetchImpl, deps: { asaasApiKey: 'asaas-test-key', fetchImpl }, subscriptionId, first, key, calls, tick, generateAt, waiting,
    subscription: () => asaas.subscriptions.get(subscriptionId)!,
    row: () => world.attempt(key),
  }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a renewal price Asaas refused is retried until it holds', () => {
  it('finds the subscription of the failure row production holds, moves it to R$90 and closes the row', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59, nextDueDate: '2027-11-15' } })
    const paymentBefore = { ...world.attempt('payment:pay_first') }
    const profileBefore = { ...world.tables.profiles[0] }

    const round = await retryRenewalPriceSteps(world.db, deps(asaas), { now: T0 + 2 * 24 * HOUR })

    expect(round).toEqual({ outcomes: [{ userId: USER, plan: PLAN, subscriptionId: 'sub_first', result: 'done' }], left: 0 })
    expect(asaas.puts).toEqual([{ id: 'sub_first', value: 90, description: 'Membro 38-0 · assinatura anual' }])
    expect(asaas.subscriptions.sub_first.value).toBe(90)
    // Renewals of this subscription now map to the full-price plan.
    expect(world.attempt('plan-switch:sub_first')).toMatchObject({
      plan: 'card-annual', status: 'ignored', provider_status: 'RENEWAL_PRICE', amount: 90, checkout_id: 'chk_first', user_id: USER,
    })
    // The failure row is closed, never turned into a payment.
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_DONE', error: null })
    // Nothing was granted: no RPC at all, the payment row untouched, the access clock untouched.
    expect(world.rpc).not.toHaveBeenCalled()
    expect(world.attempt('payment:pay_first')).toEqual(paymentBefore)
    expect(world.tables.profiles[0]).toEqual({ ...profileBefore, asaas_plan: 'card-annual' })
    expect(world.tables.billing_attempts.filter((row) => row.status === 'approved')).toHaveLength(1)

    // Done is done: the next run finds nothing and calls nobody.
    const callsBefore = asaas.calls.length
    expect(await retryRenewalPriceSteps(world.db, deps(asaas), { force: true })).toEqual({ outcomes: [], left: 0 })
    expect(asaas.calls).toHaveLength(callsBefore)
  })

  it('keeps the answer on the row while Asaas still fails, then finishes on the run that works', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    asaas.state.refuse = UNAVAILABLE
    world.setClock(T0 + 10 * MINUTE)

    expect((await retryRenewalPriceSteps(world.db, deps(asaas), { now: T0 + 10 * MINUTE })).outcomes)
      .toEqual([{ userId: USER, plan: PLAN, subscriptionId: 'sub_first', result: 'failed' }])
    expect(world.attempt(RAIL_KEY)).toMatchObject({
      status: 'error', provider_status: 'RAIL_STEP_FAILED',
      // From now on the row says which subscription it is about and what Asaas answered.
      subscription_id: 'sub_first', checkout_id: 'chk_first',
      error: 'asaas-subscription-update-http-503 | service_unavailable: Serviço temporariamente indisponível.',
      created_at: at(T0),
    })
    expect(world.attempt('plan-switch:sub_first')).toBeUndefined()
    expect(asaas.subscriptions.sub_first.value).toBe(59)

    asaas.state.refuse = null
    expect((await retryRenewalPriceSteps(world.db, deps(asaas), { force: true })).outcomes[0].result).toBe('done')
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_DONE', error: null })
    expect(asaas.subscriptions.sub_first.value).toBe(90)
    expect(world.rpc).not.toHaveBeenCalled()
  })

  it.each([
    ['tokenization is not enabled', TOKENIZATION, TOKENIZATION_DETAIL],
    ['the code of the paid-invoice refusal with another reason',
      { errors: [{ code: 'invalid_value', description: 'O valor informado é menor que o mínimo permitido.' }] },
      'invalid_value: O valor informado é menor que o mínimo permitido.'],
    ['the words of the paid-invoice refusal under another code',
      { errors: [{ code: 'invalid_action', description: PAID_INVOICE_REFUSAL.description }] }, `invalid_action: ${PAID_INVOICE_REFUSAL.description}`],
    ['no error list', { message: 'Bad Request' }, 'no-error-list'],
  ])('an HTTP 400 that is not the refusal for paid invoices stays a failure in sight (%s): no invoice is sent and the subscription is asked again', async (_case, body, detail) => {
    const world = firstSale()
    // The next charge already exists, at R$59: on the way to the invoices it is what would be sent.
    const asaas = fakeAsaas({ sub_first: { value: 59, nextDueDate: '2027-11-15', pending: 1 } })
    asaas.state.refuse = { status: 400, body }
    const failed = [{ userId: USER, plan: PLAN, subscriptionId: 'sub_first', result: 'failed' }]
    const error = `asaas-subscription-update-http-400 | ${detail}`
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(T0 + 10 * MINUTE)
      expect((await retryRenewalPriceSteps(world.db, deps(asaas), {})).outcomes).toEqual(failed)
      expect(asaas.calls).toEqual(['GET /v3/subscriptions/sub_first', 'GET /v3/payments', 'PUT /v3/subscriptions/sub_first'])
      const row = world.attempt(RAIL_KEY)!
      expect(row).toMatchObject({
        status: 'error', provider_status: 'RAIL_STEP_FAILED', event_type: 'renewal-price', subscription_id: 'sub_first', error,
        created_at: at(T0), updated_at: at(T0 + 10 * MINUTE),
      })
      // Nothing says the subscription refuses the price for good: the row carries no mark of it.
      expect(row.context).toBeUndefined()
      expect(world.attempt('plan-switch:sub_first')).toBeUndefined()
      expect(console.error).toHaveBeenCalledWith('[membership-rails] renewal-price FAILED', JSON.stringify({
        subscription: 'sub_first', plan: PLAN, reason: 'asaas-subscription-update-http-400', detail,
      }))
      expect(console.warn).not.toHaveBeenCalled()
      // Listed as a failed step, with what Asaas answered.
      expect((await pendingRenewalPriceSteps(world.db)).map((step) => [step.subscriptionId, step.state, step.error]))
        .toEqual([['sub_first', 'failed', error]])
      expect(await renewalPriceStepsReport(world.db, deps(asaas), { apply: false }))
        .toEqual([expect.objectContaining({ subscriptionId: 'sub_first', state: 'failed', error })])

      // Retried like any failure, and each retry sends the price to the subscription again.
      vi.setSystemTime(T0 + 15 * MINUTE)
      expect((await retryRenewalPriceSteps(world.db, deps(asaas), {})).outcomes).toEqual([])
      vi.setSystemTime(T0 + 20 * MINUTE)
      expect((await retryRenewalPriceSteps(world.db, deps(asaas), {})).outcomes).toEqual(failed)
      expect(asaas.puts.map((put) => put.id)).toEqual(['sub_first', 'sub_first'])
      expect(asaas.calls.filter((call) => call.startsWith('PUT /v3/payments'))).toEqual([])
      expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'error', provider_status: 'RAIL_STEP_FAILED', error })
      expect(world.attempt(RAIL_KEY)!.context).toBeUndefined()

      // The day Asaas takes the price the subscription moves, with the charge it had generated.
      asaas.state.refuse = null
      expect((await retryRenewalPriceSteps(world.db, deps(asaas), { force: true })).outcomes[0].result).toBe('done')
      expect(asaas.puts[2]).toEqual({ id: 'sub_first', value: 90, description: 'Membro 38-0 · assinatura anual', updatePendingPayments: true })
      expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_DONE', error: null })
      expect(world.rpc).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits as long as the step has been failing: 5 minutes, 10, 20 ... and once a day at most', async () => {
    expect(railRetryDueAt({ created_at: at(T0), updated_at: at(T0) })).toBe(T0 + 5 * MINUTE)
    expect(railRetryDueAt({ created_at: at(T0), updated_at: at(T0 + 5 * MINUTE) })).toBe(T0 + 10 * MINUTE)
    expect(railRetryDueAt({ created_at: at(T0), updated_at: at(T0 + 40 * MINUTE) })).toBe(T0 + 80 * MINUTE)
    expect(railRetryDueAt({ created_at: at(T0), updated_at: at(T0 + 3 * 24 * HOUR) })).toBe(T0 + 4 * 24 * HOUR)
    expect(railRetryDueAt({ updated_at: at(T0) })).toBe(T0 + 5 * MINUTE)
    expect(railRetryDueAt({})).toBe(0)

    // The scheduled worker runs every 5 minutes; Asaas fails for two days.
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    asaas.state.refuse = UNAVAILABLE
    const attempts: number[] = []
    // Only the clock is faked: the failure row is stamped with the time of each attempt.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      for (let now = T0; now <= T0 + 48 * HOUR; now += 5 * MINUTE) {
        vi.setSystemTime(now)
        const before = asaas.puts.length
        await retryRenewalPriceSteps(world.db, deps(asaas), { now })
        if (asaas.puts.length > before) attempts.push((now - T0) / MINUTE)
      }
    } finally {
      vi.useRealTimers()
    }
    // 577 runs of the worker in two days, 10 calls to Asaas.
    expect(attempts).toEqual([5, 10, 20, 40, 80, 160, 320, 640, 1280, 2560])
  })

  it('runs a step that is not due only when forced (the maintenance call)', async () => {
    const world = firstSale({ failure: { created_at: at(T0), updated_at: at(T0 + 6 * HOUR) } })
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    expect((await retryRenewalPriceSteps(world.db, deps(asaas), { now: T0 + 7 * HOUR })).outcomes).toEqual([])
    expect(asaas.calls).toEqual([])
    expect((await retryRenewalPriceSteps(world.db, deps(asaas), { now: T0 + 7 * HOUR, force: true })).outcomes[0].result).toBe('done')
  })

  it('touches only pending renewal-price steps of Asaas: no other step, provider or account', async () => {
    const world = firstSale()
    const others: Row[] = [
      // Another kind of step, the Stripe step that shares the status, and a step already closed.
      { provider: 'asaas', attempt_key: `rail:replace-asaas:${OTHER}:${PLAN}`, user_id: OTHER, plan: PLAN, status: 'error',
        provider_status: 'RAIL_STEP_FAILED', event_type: 'replace-asaas', error: 'asaas-subscription-pause-http-500', created_at: at(T0), updated_at: at(T0) },
      { provider: 'woovi', attempt_key: `rail:replace-woovi:${OTHER}:${PLAN}`, user_id: OTHER, plan: PLAN, status: 'error',
        provider_status: 'RAIL_STEP_FAILED', event_type: 'replace-woovi', error: 'woovi-not-configured', created_at: at(T0), updated_at: at(T0) },
      { provider: 'stripe', attempt_key: `rail:replace-stripe:${OTHER}`, user_id: OTHER, plan: 'black-2026-patron-upgrade-usd', status: 'error',
        provider_status: 'RAIL_STEP_FAILED', event_type: 'renewal-price', created_at: at(T0), updated_at: at(T0) },
      { provider: 'asaas', attempt_key: `rail:renewal-price:${OTHER}:black-2026-patron-annual-card`, user_id: OTHER, plan: 'black-2026-patron-annual-card',
        subscription_id: 'sub_other', status: 'ignored', provider_status: 'RAIL_STEP_DONE', event_type: 'renewal-price', created_at: at(T0), updated_at: at(T0) },
      // A subscription of another account that is healthy at its promo price.
      { provider: 'asaas', attempt_key: 'payment:pay_other', user_id: OTHER, payment_id: 'pay_other', subscription_id: 'sub_other',
        plan: 'black-2026-patron-annual-card', status: 'approved', amount: 179, created_at: at(T0), updated_at: at(T0) },
    ]
    world.tables.billing_attempts.push(...others.map((row) => ({ ...row })))
    const asaas = fakeAsaas({ sub_first: { value: 59 }, sub_other: { value: 179 } })

    expect((await pendingRenewalPriceSteps(world.db)).map((step) => [step.userId, step.subscriptionId])).toEqual([[USER, 'sub_first']])
    await retryRenewalPriceSteps(world.db, deps(asaas), { force: true })

    expect(asaas.calls.some((call) => call.includes('sub_other'))).toBe(false)
    expect(asaas.subscriptions.sub_other.value).toBe(179)
    for (const row of others) expect(world.attempt(String(row.attempt_key)), String(row.attempt_key)).toEqual(row)
    expect(world.writes.every((write) => write.row.user_id === undefined || write.row.user_id === USER)).toBe(true)
  })

  it('does not guess a subscription: with none or two for the plan it says so on the row and waits', async () => {
    for (const [extra, reason] of [
      [null, 'renewal-price-subscription-unknown'],
      [{ provider: 'asaas', attempt_key: 'payment:pay_second', user_id: USER, payment_id: 'pay_second', subscription_id: 'sub_second',
        plan: PLAN, status: 'approved', amount: 59, created_at: at(T0 + HOUR), updated_at: at(T0 + HOUR) }, 'renewal-price-subscription-ambiguous'],
    ] as const) {
      const world = firstSale()
      if (extra) world.tables.billing_attempts.push({ ...extra })
      else world.tables.billing_attempts.splice(0, 1)
      const asaas = fakeAsaas({ sub_first: { value: 59 }, sub_second: { value: 59 } })
      world.setClock(T0 + HOUR)
      expect((await retryRenewalPriceSteps(world.db, deps(asaas), { force: true })).outcomes).toEqual([{ userId: USER, plan: PLAN, result: 'unresolved' }])
      expect(asaas.calls).toEqual([])
      expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'error', provider_status: 'RAIL_STEP_FAILED', error: reason })
    }
  })

  it('leaves a price that is no longer the promo one alone, and a step that fails never stops the next one', async () => {
    const world = firstSale()
    world.tables.billing_attempts.push(
      { provider: 'asaas', attempt_key: `rail:renewal-price:${OTHER}:black-2026-patron-upgrade-card`, user_id: OTHER,
        plan: 'black-2026-patron-upgrade-card', subscription_id: 'sub_up', status: 'error', provider_status: 'RAIL_STEP_FAILED',
        event_type: 'renewal-price', error: 'asaas-subscription-update-http-400', created_at: at(T0 + MINUTE), updated_at: at(T0 + MINUTE) },
    )
    // Since the failure the first account moved to another price (a plan change owns it now).
    const asaas = fakeAsaas({ sub_first: { value: 30 }, sub_up: { value: 15, pending: 1 } })
    const { outcomes } = await retryRenewalPriceSteps(world.db, deps(asaas), { force: true })
    expect(outcomes.map((outcome) => [outcome.subscriptionId, outcome.result])).toEqual([['sub_first', 'failed'], ['sub_up', 'done']])
    expect(asaas.subscriptions.sub_first.value).toBe(30)
    expect(world.attempt(RAIL_KEY)).toMatchObject({ provider_status: 'RAIL_STEP_FAILED', error: 'asaas-subscription-value-unexpected | value 30' })
    // The monthly upgrade: its next charge already exists, so it is repriced with the subscription.
    expect(asaas.puts).toEqual([{ id: 'sub_up', value: 30, description: 'Patrono 38-0 · mensal (cartão)', updatePendingPayments: true }])
  })

  it('never throws: with Asaas or the database down the run ends and the row stays pending', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    asaas.state.down = true
    expect((await retryRenewalPriceSteps(world.db, deps(asaas), { force: true })).outcomes)
      .toEqual([{ userId: USER, plan: PLAN, subscriptionId: 'sub_first', result: 'failed' }])
    expect(world.attempt(RAIL_KEY)).toMatchObject({ provider_status: 'RAIL_STEP_FAILED', error: 'fetch failed' })
    const broken = { from: () => { throw new Error('database is down') }, rpc: world.rpc } as never
    await expect(retryRenewalPriceSteps(broken, deps(asaas), { force: true })).resolves.toEqual({ outcomes: [], left: 0 })
  })
})

describe('a subscription that no longer charges ends the step, and nothing retries it', () => {
  const STOPPED = [
    ['paused (the player cancelled, or a newer plan replaced it)', { value: 59, status: 'INACTIVE' }, 'asaas-subscription-inactive'],
    ['expired', { value: 59, status: 'EXPIRED' }, 'asaas-subscription-expired'],
    ['removed', { value: 59, deleted: true }, 'asaas-subscription-deleted'],
    ['unknown to Asaas (404)', null, 'asaas-subscription-not-found'],
  ] as const

  it.each(STOPPED)('%s: the row closes with the reason, and two days of scheduled runs call Asaas once', async (_case, subscription, reason) => {
    const world = firstSale()
    const asaas = fakeAsaas(subscription ? { sub_first: { ...subscription } } : {})
    const paymentBefore = { ...world.attempt('payment:pay_first') }
    const profileBefore = { ...world.tables.profiles[0] }
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // The scheduled worker, every 5 minutes for two days. The step is due on the second run.
      for (let now = T0; now <= T0 + 48 * HOUR; now += 5 * MINUTE) {
        vi.setSystemTime(now)
        const round = await retryRenewalPriceSteps(world.db, deps(asaas), { now })
        expect(round, at(now)).toEqual(now === T0 + 5 * MINUTE
          ? { outcomes: [{ userId: USER, plan: PLAN, subscriptionId: 'sub_first', result: 'closed' }], left: 0 }
          : { outcomes: [], left: 0 })
      }
    } finally {
      vi.useRealTimers()
    }
    // One read of the subscription in 577 runs, and no write to Asaas at all.
    expect(asaas.calls).toEqual(['GET /v3/subscriptions/sub_first'])
    expect(asaas.puts).toEqual([])
    // A final state, out of the abandoned-checkout funnel, that keeps why and which subscription.
    expect(world.attempt(RAIL_KEY)).toMatchObject({
      status: 'ignored', provider_status: 'RAIL_STEP_CLOSED', error: reason, event_type: 'renewal-price',
      subscription_id: 'sub_first', checkout_id: 'chk_first', created_at: at(T0), updated_at: at(T0 + 5 * MINUTE),
    })
    // The price did not move, so no switch is recorded. Nothing is granted or taken.
    expect(world.attempt('plan-switch:sub_first')).toBeUndefined()
    expect(world.rpc).not.toHaveBeenCalled()
    expect(world.attempt('payment:pay_first')).toEqual(paymentBefore)
    expect(world.tables.profiles[0]).toEqual(profileBefore)
    // Not pending any more: the maintenance call does not list it, and forcing runs nothing.
    expect(await pendingRenewalPriceSteps(world.db)).toEqual([])
    expect(await retryRenewalPriceSteps(world.db, deps(asaas), { force: true })).toEqual({ outcomes: [], left: 0 })
    expect(asaas.calls).toHaveLength(1)
  })

  it('closes on the first run after the payment too, leaving the row that says the price never moved', async () => {
    const world = firstSale()
    world.tables.billing_attempts.splice(2, 1)
    expect(world.attempt(RAIL_KEY)).toBeUndefined()
    const asaas = fakeAsaas({ sub_first: { value: 59, status: 'INACTIVE' } })
    await expect(moveToRenewalPrice(world.db, {
      userId: USER, plan: brPlans.brPlanFromKey(PLAN)!, subscriptionId: 'sub_first', checkoutId: 'chk_first',
    }, deps(asaas))).resolves.toBe('closed')
    expect(asaas.puts).toEqual([])
    expect(world.attempt(RAIL_KEY)).toMatchObject({
      status: 'ignored', provider_status: 'RAIL_STEP_CLOSED', error: 'asaas-subscription-inactive', subscription_id: 'sub_first', user_id: USER, plan: PLAN,
    })
    expect(world.attempt('plan-switch:sub_first')).toBeUndefined()
  })

  it('records the switch, not a closed step, when the stopped subscription already holds the renewal price', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 90, status: 'INACTIVE' } })
    expect((await retryRenewalPriceSteps(world.db, deps(asaas), { force: true })).outcomes[0].result).toBe('already')
    expect(asaas.puts).toEqual([])
    expect(world.attempt('plan-switch:sub_first')).toMatchObject({ plan: 'card-annual', amount: 90 })
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_DONE', error: null })
  })

  it('shows in the maintenance call as closed, with what Asaas holds, and then leaves the list', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59, status: 'INACTIVE', nextDueDate: '2027-11-15' } })
    const state = { value: 59, nextDueDate: '2027-11-15', status: 'INACTIVE', pendingPayments: 0 }
    expect(await renewalPriceStepsReport(world.db, deps(asaas), { apply: true }))
      .toEqual([expect.objectContaining({ subscriptionId: 'sub_first', before: state, result: 'closed', after: state })])
    expect(asaas.puts).toEqual([])
    expect(await renewalPriceStepsReport(world.db, deps(asaas), { apply: true })).toEqual([])
  })
})

describe('a subscription Asaas does not let change price: each invoice gets the renewal price by itself', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })
  afterEach(() => { vi.useRealTimers() })

  it('the sale production holds: waits without a call until an invoice can exist, moves it to R$90, and does the same every year', async () => {
    const sale = await hostedSale()
    const paymentBefore = { ...sale.world.attempt(`payment:${sale.first.id}`) }
    const profileBefore = { ...sale.world.tables.profiles[0] }
    const untouched = () => {
      expect(sale.world.rpc).not.toHaveBeenCalled()
      expect(sale.world.attempt(`payment:${sale.first.id}`)).toEqual(paymentBefore)
      expect(sale.world.tables.profiles[0]).toEqual(profileBefore)
      expect(sale.world.attempt(`plan-switch:${sale.subscriptionId}`)).toBeUndefined()
      expect(sale.world.tables.billing_attempts.filter((row) => row.status === 'approved')).toHaveLength(1)
      // The subscription keeps the price it was sold at, and the invoice of 2026 the price it was paid at.
      expect(sale.subscription()).toMatchObject({ value: 59, status: 'ACTIVE' })
      expect(sale.first).toMatchObject({ value: 59, status: 'CONFIRMED' })
    }

    // The run the pending row is due on: Asaas refuses the subscription once more, there is no
    // invoice to move, and the row waits. It is no longer an error.
    expect(await sale.tick(T0 + 3 * DAY)).toEqual({ outcomes: sale.waiting, left: 0 })
    expect(sale.asaas.calls).toEqual([`GET /v3/subscriptions/${sale.subscriptionId}`, 'GET /v3/payments', `PUT /v3/subscriptions/${sale.subscriptionId}`])
    expect(sale.row()).toMatchObject({
      status: 'ignored', provider_status: 'RAIL_STEP_WAITING', event_type: 'renewal-price', error: PAID_REFUSAL,
      subscription_id: sale.subscriptionId, checkout_id: 'chk_first', created_at: at(T0), updated_at: at(T0 + 3 * DAY),
      // 60 days before the 15/11/2027 the next invoice is due on.
      context: { renewalByInvoice: true, lookAt: '2027-09-16T00:00:00.000Z' },
    })
    expect(console.error).not.toHaveBeenCalled()
    untouched()

    // Ten months of the worker: every 5 minutes for two days, then once a day. No Asaas call, no
    // write, no line in the log, and no row of a round taken.
    const callsBefore = sale.asaas.calls.length
    const writesBefore = sale.world.writes.length
    vi.mocked(console.log).mockClear()
    for (let now = T0 + 3 * DAY + 5 * MINUTE; now <= T0 + 5 * DAY; now += 5 * MINUTE) {
      expect(await sale.tick(now), at(now)).toEqual({ outcomes: [], left: 0 })
    }
    for (let now = T0 + 6 * DAY; now < day('2027-09-16', '00:00:00'); now += DAY) {
      expect(await sale.tick(now), at(now)).toEqual({ outcomes: [], left: 0 })
    }
    expect(sale.asaas.calls).toHaveLength(callsBefore)
    expect(sale.world.writes).toHaveLength(writesBefore)
    expect(console.log).not.toHaveBeenCalled()

    // From the day it named it looks once a day: two reads, nothing sent, the subscription not asked again.
    for (let now = day('2027-09-16'); now <= day('2027-10-05'); now += DAY) {
      const before = sale.asaas.calls.length
      expect(await sale.tick(now), at(now)).toEqual({ outcomes: sale.waiting, left: 0 })
      expect(sale.asaas.calls.slice(before), at(now)).toEqual([`GET /v3/subscriptions/${sale.subscriptionId}`, 'GET /v3/payments'])
      // In between the runs of the day leave it alone.
      expect(await sale.tick(now + 12 * HOUR)).toEqual({ outcomes: [], left: 0 })
    }
    expect(sale.row()).toMatchObject({ provider_status: 'RAIL_STEP_WAITING', error: PAID_REFUSAL, context: { renewalByInvoice: true, lookAt: '2027-09-16T00:00:00.000Z' } })

    // 40 days before it is due Asaas generates the invoice of the renewal, at the price of the subscription.
    const [invoice] = sale.generateAt(day('2027-10-06', '12:00:00'))
    expect(invoice).toMatchObject({ subscription: sale.subscriptionId, value: 59, status: 'PENDING', dueDate: '2027-11-15' })
    sale.asaas.sent.length = 0
    const before = sale.asaas.calls.length
    expect(await sale.tick(day('2027-10-07'))).toEqual({ outcomes: sale.waiting, left: 0 })
    expect(sale.asaas.calls.slice(before)).toEqual([
      `GET /v3/subscriptions/${sale.subscriptionId}`, 'GET /v3/payments', `PUT /v3/payments/${invoice.id}`, `GET /v3/payments/${invoice.id}`,
    ])
    // The value changes; the method and the due date go back as they were, so nothing is charged sooner.
    expect(sale.asaas.sent).toEqual([{ call: `PUT /v3/payments/${invoice.id}`, body: {
      billingType: 'CREDIT_CARD', value: 90, dueDate: '2027-11-15', description: 'Membro 38-0 · assinatura anual',
    } }])
    expect(invoice).toMatchObject({ value: 90, status: 'PENDING', dueDate: '2027-11-15', billingType: 'CREDIT_CARD' })
    expect(console.log).toHaveBeenCalledWith('[membership-rails] renewal-invoice', JSON.stringify({
      subscription: sale.subscriptionId, invoice: invoice.id, plan: PLAN, renewalPlan: 'card-annual',
      dueDate: '2027-11-15', valueBefore: 59, valueNow: 90,
    }))
    // While that invoice waits to be charged the step looks every day (no date to sleep until).
    expect(sale.row()).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_WAITING', error: PAID_REFUSAL, context: { renewalByInvoice: true } })
    expect((sale.row()!.context as Row).lookAt).toBeUndefined()
    untouched()

    // Until the due date it only reads: the invoice holds R$90 and is never sent again.
    for (let now = day('2027-10-08'); now <= day('2027-11-15'); now += DAY) {
      expect(await sale.tick(now), at(now)).toEqual({ outcomes: sale.waiting, left: 0 })
    }
    expect(sale.calls('PUT /v3/payments')).toBe(1)
    expect(sale.calls('PUT /v3/subscriptions')).toBe(1)
    expect(invoice.value).toBe(90)

    // The card is charged R$90. The step sleeps again, until 60 days before 15/11/2028.
    sale.asaas.pay(String(invoice.id))
    expect(await sale.tick(day('2027-11-16'))).toEqual({ outcomes: sale.waiting, left: 0 })
    expect(sale.row()).toMatchObject({ provider_status: 'RAIL_STEP_WAITING', context: { renewalByInvoice: true, lookAt: '2028-09-16T00:00:00.000Z' } })
    const asleep = sale.asaas.calls.length
    for (let now = day('2027-11-17'); now < day('2028-09-16', '00:00:00'); now += 7 * DAY) {
      expect(await sale.tick(now), at(now)).toEqual({ outcomes: [], left: 0 })
    }
    expect(sale.asaas.calls).toHaveLength(asleep)

    // The next year is born at R$59 again, because the subscription still holds it, and moves the same way.
    const [second] = sale.generateAt(day('2028-10-06', '12:00:00'))
    expect(second).toMatchObject({ value: 59, status: 'PENDING', dueDate: '2028-11-15' })
    expect(await sale.tick(day('2028-10-07'))).toEqual({ outcomes: sale.waiting, left: 0 })
    expect(second).toMatchObject({ value: 90, status: 'PENDING', dueDate: '2028-11-15' })
    expect(sale.calls('PUT /v3/payments')).toBe(2)
    expect(sale.calls('PUT /v3/subscriptions')).toBe(1)
    // Two years of runs: nothing granted, no payment written, no failure logged.
    expect(sale.world.rpc).not.toHaveBeenCalled()
    expect(sale.world.tables.billing_attempts.filter((row) => row.status === 'approved')).toHaveLength(1)
    expect(sale.world.attempt(`plan-switch:${sale.subscriptionId}`)).toBeUndefined()
    expect(sale.world.tables.profiles[0]).toEqual(profileBefore)
    expect(console.error).not.toHaveBeenCalled()
  })

  it('keeps what Asaas answers when it refuses the invoice too: the row is a failure again, listed, retried once a day', async () => {
    const sale = await hostedSale()
    await sale.tick(T0 + 3 * DAY)
    await sale.tick(day('2027-09-16'))
    const [invoice] = sale.generateAt(day('2027-10-06', '12:00:00'))
    sale.asaas.refuse.invoiceChange = true

    const failed = [{ userId: USER, plan: PLAN, subscriptionId: sale.subscriptionId, result: 'failed' }]
    expect(await sale.tick(day('2027-10-07'))).toEqual({ outcomes: failed, left: 0 })
    const refusal = 'asaas-renewal-invoice-update-http-400 | invalid_action: Não é possível alterar esta cobrança.'
    expect(sale.row()).toMatchObject({
      status: 'error', provider_status: 'RAIL_STEP_FAILED', error: refusal, subscription_id: sale.subscriptionId,
      created_at: at(T0), updated_at: at(day('2027-10-07')), context: { renewalByInvoice: true },
    })
    expect(invoice).toMatchObject({ value: 59, status: 'PENDING', dueDate: '2027-11-15' })
    expect(console.error).toHaveBeenCalledWith('[membership-rails] renewal-price FAILED', JSON.stringify({
      subscription: sale.subscriptionId, plan: PLAN, reason: 'asaas-renewal-invoice-update-http-400',
      detail: 'invalid_action: Não é possível alterar esta cobrança.',
    }))
    // The maintenance view lists it as failed, with the invoice still at R$59 and its due date.
    expect(await renewalPriceStepsReport(sale.world.db, sale.deps, { apply: false })).toEqual([{
      userId: USER, plan: PLAN, renewalPlan: 'card-annual', subscriptionId: sale.subscriptionId, state: 'failed',
      error: refusal, failedAt: at(T0), lastAttemptAt: at(day('2027-10-07')),
      before: {
        value: 59, nextDueDate: '2028-11-15', status: 'ACTIVE', pendingPayments: 1,
        pendingInvoices: [{ dueDate: '2027-11-15', value: 59 }],
      },
    }])

    // It has been failing since 2026, so it is tried once a day: the invoice again, never the subscription.
    const tries = () => sale.calls(`PUT /v3/payments/${invoice.id}`)
    expect(tries()).toBe(1)
    expect(await sale.tick(day('2027-10-07') + 5 * MINUTE)).toEqual({ outcomes: [], left: 0 })
    expect(await sale.tick(day('2027-10-08'))).toEqual({ outcomes: failed, left: 0 })
    expect(await sale.tick(day('2027-10-09'))).toEqual({ outcomes: failed, left: 0 })
    expect(tries()).toBe(3)
    expect(sale.calls('PUT /v3/subscriptions')).toBe(1)
    expect(sale.world.rpc).not.toHaveBeenCalled()

    // The day Asaas takes it the row waits again; what it says is that the subscription refused.
    sale.asaas.refuse.invoiceChange = false
    expect(await sale.tick(day('2027-10-10'))).toEqual({ outcomes: sale.waiting, left: 0 })
    expect(invoice.value).toBe(90)
    expect(sale.row()).toMatchObject({
      status: 'ignored', provider_status: 'RAIL_STEP_WAITING', error: 'asaas-subscription-price-refused', context: { renewalByInvoice: true },
    })
  })

  it.each([
    ['another value', { value: 70 }, '2027-10-07', 'asaas-renewal-invoice-unexpected | value 70, CREDIT_CARD, due 2027-11-15'],
    ['another payment method', { billingType: 'BOLETO' }, '2027-10-07', 'asaas-renewal-invoice-unexpected | value 59, BOLETO, due 2027-11-15'],
    ['no due date', { dueDate: undefined }, '2027-10-07', 'asaas-renewal-invoice-unexpected | value 59, CREDIT_CARD, due unknown'],
    ['a due date a day away or less', {}, '2027-11-14', 'asaas-renewal-invoice-due | due 2027-11-15'],
  ] as const)('never sends an invoice with %s: it stays as it is and the row says why', async (_case, change, runOn, reason) => {
    const sale = await hostedSale()
    await sale.tick(T0 + 3 * DAY)
    await sale.tick(day('2027-09-16'))
    const [invoice] = sale.generateAt(day('2027-10-06', '12:00:00'))
    Object.assign(invoice, change)
    const kept = { ...invoice }
    expect((await sale.tick(day(runOn))).outcomes[0].result).toBe('failed')
    expect(sale.calls('PUT /v3/payments')).toBe(0)
    expect(invoice).toEqual(kept)
    expect(sale.row()).toMatchObject({ status: 'error', provider_status: 'RAIL_STEP_FAILED', error: reason, context: { renewalByInvoice: true } })
  })

  it('leaves alone what is not a pending invoice of this subscription at the promo price', async () => {
    const sale = await hostedSale()
    await sale.tick(T0 + 3 * DAY)
    await sale.tick(day('2027-09-16'))
    const [invoice] = sale.generateAt(day('2027-10-06', '12:00:00'))
    // Already at the renewal price: nothing is sent.
    invoice.value = 90
    expect(await sale.tick(day('2027-10-07'))).toEqual({ outcomes: sale.waiting, left: 0 })
    // Overdue or paid, at whatever price: not a pending invoice. Only one that waits for its due
    // date is changed, never one Asaas is charging or has charged.
    for (const status of ['OVERDUE', 'CONFIRMED', 'RECEIVED']) {
      Object.assign(invoice, { value: 59, status })
      vi.setSystemTime(day('2027-10-08'))
      expect((await retryRenewalPriceSteps(sale.world.db, sale.deps, { force: true })).outcomes, status).toEqual(sale.waiting)
    }
    // A list that ignores its filters: it brings an invoice of another subscription and one of
    // this subscription that is overdue. Neither is sent.
    Object.assign(invoice, { value: 59, status: 'OVERDUE' })
    const foreign = { id: 'pay_foreign', subscription: 'sub_foreign', status: 'PENDING', value: 59, dueDate: '2027-12-20', billingType: 'CREDIT_CARD' }
    const listing = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      const answer = await sale.fetchImpl(input, init)
      if (url.pathname !== '/v3/payments') return answer
      const body = await answer.json() as { data: Row[] }
      return Response.json({ ...body, data: [...body.data, foreign, { ...invoice }] })
    }) as typeof fetch
    vi.setSystemTime(day('2027-10-10'))
    await expect(moveToRenewalPrice(sale.world.db, {
      userId: USER, plan: brPlans.brPlanFromKey(PLAN)!, subscriptionId: sale.subscriptionId, checkoutId: 'chk_first',
    }, { asaasApiKey: 'asaas-test-key', fetchImpl: listing })).resolves.toBe('waiting')
    expect(sale.calls('PUT /v3/payments')).toBe(0)
    expect(sale.asaas.calls.some((call) => call.includes('pay_foreign'))).toBe(false)
    expect(invoice).toMatchObject({ value: 59, status: 'OVERDUE' })
    expect(console.error).not.toHaveBeenCalled()
  })

  it('does not trust an update Asaas accepts: an invoice that reads back unchanged is a failure', async () => {
    const sale = await hostedSale()
    await sale.tick(T0 + 3 * DAY)
    await sale.tick(day('2027-09-16'))
    const [invoice] = sale.generateAt(day('2027-10-06', '12:00:00'))
    sale.asaas.quirks.invoiceChangeIgnored = true
    expect((await sale.tick(day('2027-10-07'))).outcomes[0].result).toBe('failed')
    expect(invoice.value).toBe(59)
    expect(sale.row()).toMatchObject({
      status: 'error', provider_status: 'RAIL_STEP_FAILED', error: 'asaas-renewal-invoice-unchanged | value 59, PENDING, due 2027-11-15',
    })
  })

  it('moves every pending invoice of a monthly plan on the first run after the payment, and each new one after it', async () => {
    const plan = 'black-2026-patron-upgrade-card'
    const sale = await hostedSale(plan, { failure: false })
    // A monthly subscription is born with the invoice of its second month too, at R$15.
    const second = [...sale.asaas.payments.values()].find((payment) => payment.dueDate === '2026-12-15')!
    expect(second).toMatchObject({ value: 15, status: 'PENDING' })
    sale.world.setClock(T0)

    // The first event of the payment (the webhook), before any row exists.
    await expect(moveToRenewalPrice(sale.world.db, {
      userId: USER, plan: brPlans.brPlanFromKey(plan)!, subscriptionId: sale.subscriptionId, checkoutId: 'chk_first',
    }, sale.deps)).resolves.toBe('waiting')
    expect(sale.asaas.sent).toEqual([
      { call: `PUT /v3/subscriptions/${sale.subscriptionId}`, body: { value: 30, description: RENEWAL_DESCRIPTION[plan], updatePendingPayments: true } },
      { call: `PUT /v3/payments/${second.id}`, body: { billingType: 'CREDIT_CARD', value: 30, dueDate: '2026-12-15', description: RENEWAL_DESCRIPTION[plan] } },
    ])
    expect(second).toMatchObject({ value: 30, status: 'PENDING', dueDate: '2026-12-15' })
    expect(sale.first).toMatchObject({ value: 15, status: 'CONFIRMED' })
    expect(sale.subscription().value).toBe(15)
    expect(sale.row()).toMatchObject({
      user_id: USER, plan, status: 'ignored', provider_status: 'RAIL_STEP_WAITING', error: PAID_REFUSAL,
      subscription_id: sale.subscriptionId, checkout_id: 'chk_first', created_at: at(T0), context: { renewalByInvoice: true },
    })
    expect(sale.world.attempt(`plan-switch:${sale.subscriptionId}`)).toBeUndefined()

    // Two months of the worker: each invoice Asaas generates moves within a day, and only once.
    for (let now = T0 + DAY; now <= T0 + 60 * DAY; now += DAY) {
      sale.generateAt(now - HOUR)
      await sale.tick(now)
    }
    const invoices = [...sale.asaas.payments.values()].sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))
    expect(invoices.map((invoice) => [invoice.dueDate, invoice.value, invoice.status])).toEqual([
      ['2026-11-15', 15, 'CONFIRMED'], ['2026-12-15', 30, 'PENDING'], ['2027-01-15', 30, 'PENDING'], ['2027-02-15', 30, 'PENDING'],
    ])
    expect(sale.calls('PUT /v3/payments')).toBe(3)
    expect(sale.calls('PUT /v3/subscriptions')).toBe(1)
    expect(sale.world.rpc).not.toHaveBeenCalled()
    expect(console.error).not.toHaveBeenCalled()
  })

  it('tries every pending invoice before it reports the first problem, and remembers the refusal of the subscription on a failure row', async () => {
    const plan = 'black-2026-patron-upgrade-card'
    const sale = await hostedSale(plan, { failure: false })
    const [third] = sale.generateAt(T0 + 25 * DAY)
    const second = [...sale.asaas.payments.values()].find((payment) => payment.dueDate === '2026-12-15')!
    expect([second.value, third.value, third.dueDate]).toEqual([15, 15, '2027-01-15'])
    // Something else gave the invoice of December another value: it is not this step's to change.
    second.value = 20
    sale.world.setClock(T0 + 25 * DAY)

    // The first run after the payment: the subscription refuses, and one of the two invoices cannot move.
    await expect(moveToRenewalPrice(sale.world.db, {
      userId: USER, plan: brPlans.brPlanFromKey(plan)!, subscriptionId: sale.subscriptionId, checkoutId: 'chk_first',
    }, sale.deps)).resolves.toBe('failed')
    expect([second.value, third.value]).toEqual([20, 30])
    // A failure row born in the run that met the refusal: it carries the mark, so the retries go
    // straight to the invoices and the subscription is not asked every time.
    expect(sale.row()).toMatchObject({
      status: 'error', provider_status: 'RAIL_STEP_FAILED', subscription_id: sale.subscriptionId,
      error: 'asaas-renewal-invoice-unexpected | value 20, CREDIT_CARD, due 2026-12-15', context: { renewalByInvoice: true },
    })
    expect((await sale.tick(T0 + 25 * DAY + 5 * MINUTE)).outcomes[0].result).toBe('failed')
    expect((await sale.tick(T0 + 25 * DAY + 15 * MINUTE)).outcomes[0].result).toBe('failed')
    expect(sale.calls('PUT /v3/subscriptions')).toBe(1)
    expect(sale.calls('PUT /v3/payments')).toBe(1)
  })

  it('asks the subscription again only on a forced run, and finishes for good the day Asaas takes the price', async () => {
    const sale = await hostedSale()
    await sale.tick(T0 + 3 * DAY)
    await sale.tick(day('2027-09-16'))
    const [invoice] = sale.generateAt(day('2027-10-06', '12:00:00'))

    // The maintenance call (`--rail-steps --apply`): refused again, so the invoice moves by itself.
    vi.setSystemTime(day('2027-10-06', '13:00:00'))
    sale.asaas.sent.length = 0
    expect((await retryRenewalPriceSteps(sale.world.db, sale.deps, { force: true })).outcomes).toEqual(sale.waiting)
    expect(sale.asaas.sent.map((sent) => sent.call)).toEqual([`PUT /v3/subscriptions/${sale.subscriptionId}`, `PUT /v3/payments/${invoice.id}`])
    expect(sale.calls('PUT /v3/subscriptions')).toBe(2)
    expect(invoice.value).toBe(90)
    expect(sale.row()).toMatchObject({ provider_status: 'RAIL_STEP_WAITING', error: PAID_REFUSAL })

    // Asaas lets the price change (the account got it enabled): the forced run moves the
    // subscription, records the switch and closes the row. Nothing is left to wait for.
    invoice.value = 59
    sale.asaas.quirks.priceChangeAfterPayment = true
    sale.asaas.sent.length = 0
    expect((await retryRenewalPriceSteps(sale.world.db, sale.deps, { force: true })).outcomes)
      .toEqual([{ userId: USER, plan: PLAN, subscriptionId: sale.subscriptionId, result: 'done' }])
    expect(sale.asaas.sent).toEqual([{ call: `PUT /v3/subscriptions/${sale.subscriptionId}`, body: {
      value: 90, description: 'Membro 38-0 · assinatura anual', updatePendingPayments: true,
    } }])
    expect(sale.subscription().value).toBe(90)
    expect(invoice).toMatchObject({ value: 90, status: 'PENDING', dueDate: '2027-11-15' })
    expect(sale.world.attempt(`plan-switch:${sale.subscriptionId}`)).toMatchObject({ plan: 'card-annual', amount: 90, status: 'ignored' })
    expect(sale.row()).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_DONE', error: null })
    expect(sale.world.tables.profiles[0].asaas_plan).toBe('card-annual')
    expect(await pendingRenewalPriceSteps(sale.world.db)).toEqual([])
    const settled = sale.asaas.calls.length
    expect(await sale.tick(day('2027-10-08'))).toEqual({ outcomes: [], left: 0 })
    expect(sale.asaas.calls).toHaveLength(settled)
    expect(sale.world.rpc).not.toHaveBeenCalled()
  })

  it('a forced run that meets another refusal leaves a failure in sight, and the scheduled runs keep to the invoices', async () => {
    const sale = await hostedSale()
    await sale.tick(T0 + 3 * DAY)
    await sale.tick(day('2027-09-16'))
    const [invoice] = sale.generateAt(day('2027-10-06', '12:00:00'))

    // The maintenance call sends the price to the subscription again, and this time Asaas refuses
    // it for another reason. That answer is not hidden behind a row that waits.
    sale.asaas.refuse.priceChange = TOKENIZATION.errors[0]
    vi.setSystemTime(day('2027-10-06', '13:00:00'))
    expect((await retryRenewalPriceSteps(sale.world.db, sale.deps, { force: true })).outcomes)
      .toEqual([{ userId: USER, plan: PLAN, subscriptionId: sale.subscriptionId, result: 'failed' }])
    expect(sale.calls('PUT /v3/subscriptions')).toBe(2)
    expect(sale.calls('PUT /v3/payments')).toBe(0)
    expect(invoice.value).toBe(59)
    expect(sale.row()).toMatchObject({
      status: 'error', provider_status: 'RAIL_STEP_FAILED', error: `asaas-subscription-update-http-400 | ${TOKENIZATION_DETAIL}`,
      // What an earlier run learned stays: the subscription has a paid invoice.
      context: { renewalByInvoice: true, lookAt: '2027-09-16T00:00:00.000Z' },
    })
    expect(console.error).toHaveBeenCalledWith('[membership-rails] renewal-price FAILED', JSON.stringify({
      subscription: sale.subscriptionId, plan: PLAN, reason: 'asaas-subscription-update-http-400', detail: TOKENIZATION_DETAIL,
    }))

    // The scheduled retry of that failure does not ask the subscription: it moves the invoice.
    expect(await sale.tick(day('2027-10-07', '12:55:00'))).toEqual({ outcomes: [], left: 0 })
    expect(await sale.tick(day('2027-10-07', '13:00:00'))).toEqual({ outcomes: sale.waiting, left: 0 })
    expect(sale.calls('PUT /v3/subscriptions')).toBe(2)
    expect(invoice).toMatchObject({ value: 90, status: 'PENDING', dueDate: '2027-11-15' })
    expect(sale.row()).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_WAITING', error: 'asaas-subscription-price-refused' })
    expect(sale.world.rpc).not.toHaveBeenCalled()
  })

  it('closes when the subscription is paused, and looks again within minutes when the player resumes it', async () => {
    const sale = await hostedSale()
    await sale.tick(T0 + 3 * DAY)
    // Resumed while the step sleeps (a pause the step never saw): the day it named was worked out
    // before the pause, so it goes back in line. It goes straight to the invoices.
    vi.setSystemTime(T0 + 30 * DAY)
    await reopenRenewalPriceStep(sale.world.db, { userId: USER, subscriptionId: sale.subscriptionId })
    expect(sale.row()).toMatchObject({
      status: 'error', provider_status: 'RAIL_STEP_FAILED', error: 'asaas-subscription-reactivated',
      created_at: at(T0 + 30 * DAY), updated_at: at(T0 + 30 * DAY), context: { renewalByInvoice: true, lookAt: '2027-09-16T00:00:00.000Z' },
    })
    expect(await sale.tick(T0 + 30 * DAY + 5 * MINUTE)).toEqual({ outcomes: sale.waiting, left: 0 })
    expect(sale.calls('PUT /v3/subscriptions')).toBe(1)
    expect(sale.row()).toMatchObject({
      status: 'ignored', provider_status: 'RAIL_STEP_WAITING', error: 'asaas-subscription-price-refused',
      context: { renewalByInvoice: true, lookAt: '2027-09-16T00:00:00.000Z' },
    })

    // Paused when the step looks: nothing to move, the row closes like any other.
    sale.subscription().status = 'INACTIVE'
    expect((await sale.tick(day('2027-09-16'))).outcomes[0].result).toBe('closed')
    expect(sale.row()).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_CLOSED', error: 'asaas-subscription-inactive' })
    expect(await pendingRenewalPriceSteps(sale.world.db)).toEqual([])
    // Resumed: pending again, still marked as a subscription that refuses the price.
    sale.subscription().status = 'ACTIVE'
    vi.setSystemTime(day('2027-09-20'))
    await reopenRenewalPriceStep(sale.world.db, { userId: USER, subscriptionId: sale.subscriptionId })
    expect(await sale.tick(day('2027-09-20') + 5 * MINUTE)).toEqual({ outcomes: sale.waiting, left: 0 })
    expect(sale.calls('PUT /v3/subscriptions')).toBe(1)
  })

  it('a waiting step that is not due takes no row and no time of a round; the failed ones run first', async () => {
    const sale = await hostedSale()
    await sale.tick(T0 + 3 * DAY)
    // Three failed steps of other accounts, on subscriptions Asaas does not answer for: they fail again.
    sale.world.tables.billing_attempts.push(
      pendingStep(OTHER, 'black-2026-patron-annual-card', 'sub_b', T0 + MINUTE),
      pendingStep(THIRD, 'black-2026-patron-upgrade-card', 'sub_c', T0 + 2 * MINUTE),
      pendingStep(THIRD, 'black-2026-patron-annual-card', 'sub_d', T0 + 3 * MINUTE),
    )
    const sleeping = await sale.tick(T0 + 4 * DAY)
    expect(sleeping.outcomes.map((outcome) => outcome.subscriptionId)).toEqual(['sub_b', 'sub_c'])
    expect(sleeping.left).toBe(1)
    expect(console.log).toHaveBeenCalledWith(...roundLine({ due: 3, ran: 2, left: 1, stopped: 'limit' }))
    expect(sale.asaas.calls.filter((call) => call.includes(sale.subscriptionId))).toHaveLength(2)

    expect(railWaitingDueAt({ updated_at: at(T0), context: { lookAt: at(T0 + 90 * DAY) } })).toBe(T0 + 90 * DAY)
    expect(railWaitingDueAt({ updated_at: at(T0), context: { lookAt: at(T0 - 90 * DAY) } })).toBe(T0 + DAY)
    expect(railWaitingDueAt({ updated_at: at(T0), context: { lookAt: 'soon' } })).toBe(T0 + DAY)
    expect(railWaitingDueAt({ updated_at: at(T0) })).toBe(T0 + DAY)
    expect(railWaitingDueAt({})).toBe(0)
    // The list names both kinds, the failed ones first.
    expect((await pendingRenewalPriceSteps(sale.world.db)).map((step) => [step.subscriptionId, step.state, step.lookAt])).toEqual([
      ['sub_d', 'failed', undefined], ['sub_b', 'failed', undefined], ['sub_c', 'failed', undefined],
      [sale.subscriptionId, 'waiting', '2027-09-16T00:00:00.000Z'],
    ])
  })
})

describe('asaas-reactivate: a subscription the player resumes puts its closed step back in line', () => {
  type Client = ReturnType<typeof database>['client']
  function resumeHandler(world: ReturnType<typeof database>, from: Client['from'] = world.client.from) {
    const client = { from, rpc: world.client.rpc, auth: { getUser: async () => ({ data: { user: { id: USER } } }) } }
    return loadEdgeFunction('asaas-reactivate', {
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => client },
      '../_shared/asaasPause.ts': asaasPause,
      '../_shared/billing.ts': billing,
      '../_shared/brPlans.ts': brPlans,
      '../_shared/membership.ts': membership,
      '../_shared/membershipRails.ts': membershipRails,
    }, { ...ENV, SUPABASE_ANON_KEY: 'anon-test' })
  }
  const resume = () => new Request('https://functions.example.invalid/asaas-reactivate', {
    method: 'POST', headers: { Authorization: 'Bearer a-player-jwt' }, body: '{}',
  })
  /** The first sale, paused by the player, after the scheduled retry closed its step. */
  async function pausedAndClosed() {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59, status: 'INACTIVE' }, sub_b: { value: 179, status: 'INACTIVE' } })
    vi.stubGlobal('fetch', asaas.fetchImpl)
    vi.setSystemTime(T0 + 5 * MINUTE)
    expect((await retryRenewalPriceSteps(world.db, deps(asaas), {})).outcomes[0].result).toBe('closed')
    return { world, asaas }
  }
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('reopens the step when Asaas resumes the subscription, and the scheduled runs move it to R$90', async () => {
    const { world, asaas } = await pausedAndClosed()
    // Closed steps that are not this account's step of this subscription: another account, an older
    // plan of this one, and a row of another account that names the same subscription.
    const others: Row[] = [
      { ...pendingStep(OTHER, 'black-2026-patron-annual-card', 'sub_b', T0), status: 'ignored', provider_status: 'RAIL_STEP_CLOSED', error: 'asaas-subscription-inactive' },
      { ...pendingStep(USER, 'black-2026-patron-upgrade-card', 'sub_old', T0), status: 'ignored', provider_status: 'RAIL_STEP_CLOSED', error: 'asaas-subscription-deleted' },
      { ...pendingStep(THIRD, 'black-2026-patron-upgrade-card', 'sub_first', T0), status: 'ignored', provider_status: 'RAIL_STEP_CLOSED', error: 'asaas-subscription-inactive' },
    ]
    world.tables.billing_attempts.push(...others.map((row) => ({ ...row })))
    const resumedAt = T0 + 3 * 24 * HOUR
    vi.setSystemTime(resumedAt)

    const response = await resumeHandler(world)(resume())
    expect([response.status, await response.json()]).toEqual([200, { ok: true }])
    expect(asaas.puts).toEqual([{ id: 'sub_first', status: 'ACTIVE', nextDueDate: '2027-11-20' }])
    // Pending again, and its wait starts over: the worker takes it in 5 minutes, not in a day.
    expect(world.attempt(RAIL_KEY)).toMatchObject({
      status: 'error', provider_status: 'RAIL_STEP_FAILED', error: 'asaas-subscription-reactivated',
      subscription_id: 'sub_first', created_at: at(resumedAt), updated_at: at(resumedAt),
    })
    for (const row of others) expect(world.attempt(String(row.attempt_key)), String(row.attempt_key)).toEqual(row)
    expect(world.rpc).not.toHaveBeenCalled()

    expect((await retryRenewalPriceSteps(world.db, deps(asaas), {})).outcomes).toEqual([])
    vi.setSystemTime(resumedAt + 5 * MINUTE)
    expect((await retryRenewalPriceSteps(world.db, deps(asaas), {})).outcomes)
      .toEqual([{ userId: USER, plan: PLAN, subscriptionId: 'sub_first', result: 'done' }])
    expect(asaas.subscriptions.sub_first).toMatchObject({ value: 90, status: 'ACTIVE' })
    expect(world.attempt('plan-switch:sub_first')).toMatchObject({ plan: 'card-annual', amount: 90 })
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_DONE', error: null })
  })

  it('keeps the step closed when Asaas does not resume the subscription', async () => {
    const { world, asaas } = await pausedAndClosed()
    asaas.state.refuse = { status: 400, body: { errors: [{ code: 'invalid_action', description: 'Assinatura removida.' }] } }
    const response = await resumeHandler(world)(resume())
    expect(response.status).toBe(400)
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_CLOSED', error: 'asaas-subscription-inactive' })
  })

  it.each([
    ['a live PIX Automático authorization', { woovi_subscription_id: 'mandate_live', woovi_canceled: false }, 'woovi'],
    ['a PIX Automático authorization with no canceled flag', { woovi_subscription_id: 'mandate_live', woovi_canceled: null }, 'woovi'],
    ['a live AbacatePay subscription', { abacatepay_subscription_id: 'abacate_live' }, 'abacatepay'],
  ])('refuses to resume the card next to %s: no call to Asaas, nothing written', async (_name, rail, name) => {
    const { world, asaas } = await pausedAndClosed()
    Object.assign(world.tables.profiles[0], { asaas_canceled: true, ...rail })
    const profileBefore = { ...world.tables.profiles[0] }
    const callsBefore = asaas.calls.length
    const response = await resumeHandler(world)(resume())
    expect([response.status, await response.json()]).toEqual([409, { error: 'other-rail-active', rail: name }])
    expect(asaas.calls).toHaveLength(callsBefore)
    expect(asaas.puts).toEqual([])
    expect(asaas.subscriptions.sub_first.status).toBe('INACTIVE')
    expect(world.tables.profiles[0]).toEqual(profileBefore)
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_CLOSED', error: 'asaas-subscription-inactive' })
  })

  it('resumes the card next to rails that no longer charge: a canceled PIX Automático and a canceled AbacatePay', async () => {
    const { world, asaas } = await pausedAndClosed()
    Object.assign(world.tables.profiles[0], {
      asaas_canceled: true,
      woovi_subscription_id: 'mandate_old', woovi_canceled: true,
      abacatepay_subscription_id: 'abacate_old', abacatepay_canceled: true,
    })
    const response = await resumeHandler(world)(resume())
    expect([response.status, await response.json()]).toEqual([200, { ok: true }])
    expect(asaas.puts).toEqual([{ id: 'sub_first', status: 'ACTIVE', nextDueDate: '2027-11-20' }])
    expect(world.tables.profiles[0].asaas_canceled).toBe(false)
  })

  it('never fails the resume when the step cannot be reopened', async () => {
    const { world, asaas } = await pausedAndClosed()
    const from = ((table: string) => table === 'billing_attempts'
      ? { ...world.client.from(table), update: () => { throw new Error('database is down') } }
      : world.client.from(table)) as Client['from']
    const response = await resumeHandler(world, from)(resume())
    expect([response.status, await response.json()]).toEqual([200, { ok: true }])
    expect(asaas.subscriptions.sub_first.status).toBe('ACTIVE')
    expect(world.tables.profiles[0].asaas_canceled).toBe(false)
  })

  it('marks a closed row done when the step runs after all (a late event of the payment on a resumed subscription)', async () => {
    const { world, asaas } = await pausedAndClosed()
    asaas.subscriptions.sub_first.status = 'ACTIVE'
    await expect(moveToRenewalPrice(world.db, {
      userId: USER, plan: brPlans.brPlanFromKey(PLAN)!, subscriptionId: 'sub_first', checkoutId: 'chk_first',
    }, deps(asaas))).resolves.toBe('done')
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_DONE', error: null })
  })
})

describe('a round of the retry is bounded in rows and in time', () => {
  it('runs at most `limit` rows, the oldest first, and logs how many due rows wait for the next round', async () => {
    const { world, asaas } = threePending()
    const round = await retryRenewalPriceSteps(world.db, deps(asaas), { force: true, limit: 2 })
    expect(round.outcomes.map((outcome) => [outcome.subscriptionId, outcome.result])).toEqual([['sub_first', 'done'], ['sub_b', 'done']])
    expect(round.left).toBe(1)
    expect(asaas.calls.some((call) => call.includes('sub_c'))).toBe(false)
    expect(world.attempt(`rail:renewal-price:${THIRD}:black-2026-patron-upgrade-card`)).toMatchObject({ provider_status: 'RAIL_STEP_FAILED', updated_at: at(T0 + 2 * MINUTE) })
    expect(console.log).toHaveBeenCalledWith(...roundLine({ due: 3, ran: 2, left: 1, stopped: 'limit' }))

    // The row it left is the next round's first.
    const next = await retryRenewalPriceSteps(world.db, deps(asaas), { force: true, limit: 2 })
    expect(next).toEqual({ outcomes: [{ userId: THIRD, plan: 'black-2026-patron-upgrade-card', subscriptionId: 'sub_c', result: 'done' }], left: 0 })
    expect(console.log).toHaveBeenCalledWith(...roundLine({ due: 1, ran: 1, left: 0 }))
    // With nothing due there is no round to report.
    vi.mocked(console.log).mockClear()
    await retryRenewalPriceSteps(world.db, deps(asaas), { force: true, limit: 2 })
    expect(console.log).not.toHaveBeenCalled()
  })

  it('starts no step once the time of the round has passed: a slow Asaas costs the round one step', async () => {
    const { world, asaas } = threePending()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(T0 + HOUR)
      // Asaas takes 6 s to answer each call, so the first step (four calls) ends 24 s into the round.
      asaas.state.onCall = () => vi.setSystemTime(Date.now() + 6_000)
      const round = await retryRenewalPriceSteps(world.db, deps(asaas), { force: true, limit: 5, budgetMs: 20_000 })
      expect(round).toEqual({ outcomes: [{ userId: USER, plan: PLAN, subscriptionId: 'sub_first', result: 'done' }], left: 2 })
      expect(asaas.calls).toEqual([
        'GET /v3/subscriptions/sub_first', 'GET /v3/payments', 'PUT /v3/subscriptions/sub_first', 'GET /v3/subscriptions/sub_first',
      ])
      expect(console.log).toHaveBeenCalledWith(...roundLine({ due: 3, ran: 1, left: 2, stopped: 'time' }))
      // The rows it did not start are untouched: still pending, their wait not moved.
      expect(world.attempt(`rail:renewal-price:${OTHER}:black-2026-patron-annual-card`)).toMatchObject({ provider_status: 'RAIL_STEP_FAILED', updated_at: at(T0 + MINUTE) })
      // A round that is given no time limit: the same slow Asaas finishes the other two.
      const rest = await retryRenewalPriceSteps(world.db, deps(asaas), { force: true, limit: 5 })
      expect(rest.outcomes.map((outcome) => [outcome.subscriptionId, outcome.result])).toEqual([['sub_b', 'done'], ['sub_c', 'done']])
      expect(rest.left).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends a call Asaas never answers when the time of the round ends, instead of 15 s later', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    asaas.state.hung = true
    const started = Date.now()
    const round = await retryRenewalPriceSteps(world.db, deps(asaas), { force: true, budgetMs: 150 })
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(round).toEqual({ outcomes: [{ userId: USER, plan: PLAN, subscriptionId: 'sub_first', result: 'failed' }], left: 0 })
    expect(asaas.calls).toEqual(['GET /v3/subscriptions/sub_first'])
    // A step cut short is a failed attempt like any other: still pending, retried later.
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'error', provider_status: 'RAIL_STEP_FAILED', subscription_id: 'sub_first' })
  })
})

describe('the steps that wait for an invoice are taken the nearest invoice first', () => {
  const NOW = Date.parse('2027-10-07T00:05:00.000Z')
  const sleeper = (index: number) => `00000000-0000-4000-8000-0000000${String(20_000 + index)}`
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => { vi.useRealTimers() })

  it('a step that sleeps for a year never takes the place of one whose invoice is near, however many sleep', async () => {
    const world = database()
    // 150 subscriptions that renewed a month ago: each sleeps until 60 days before its next invoice,
    // most of a year from now. They are the rows a run has looked at the longest ago.
    for (let index = 0; index < 150; index += 1) {
      world.tables.billing_attempts.push(waitingStep(sleeper(index), PLAN, `sub_asleep_${index}`,
        NOW - 30 * DAY + index * MINUTE, Date.parse('2028-08-01T00:00:00.000Z') + (149 - index) * DAY))
    }
    world.tables.billing_attempts.push(
      // The day this one named came two days ago: its invoice is due in under 60 days.
      waitingStep(OTHER, PLAN, 'sub_near', NOW - DAY - HOUR, NOW - 2 * DAY),
      // The invoice of this one exists already (the row names no day): due in 40 days at most.
      waitingStep(THIRD, PLAN, 'sub_invoice', NOW - DAY - MINUTE),
    )
    // 120 more with an invoice generated, but a run looked at each within the last hour: not due before tomorrow.
    for (let index = 0; index < 120; index += 1) {
      world.tables.billing_attempts.push(waitingStep(sleeper(1_000 + index), PLAN, `sub_today_${index}`, NOW - HOUR + index * 1_000))
    }
    const before = JSON.stringify(world.tables.billing_attempts.filter((row) => String(row.subscription_id).startsWith('sub_asleep_')))
    const asaas = fakeAsaas({ sub_near: { value: 59, nextDueDate: '2027-12-04' }, sub_invoice: { value: 59, nextDueDate: '2028-11-15' } })
    const ids = (steps: { subscriptionId?: string }[]) => steps.map((step) => step.subscriptionId)

    // The whole list (the maintenance view): the invoices that exist, then by the day each row named.
    expect(ids(await pendingRenewalPriceSteps(world.db, 3))).toEqual(['sub_invoice', 'sub_today_0', 'sub_today_1'])
    expect(ids((await pendingRenewalPriceSteps(world.db, 500)).slice(121, 124))).toEqual(['sub_near', 'sub_asleep_149', 'sub_asleep_148'])
    // The list of a scheduled round leaves out the rows looked at today, and the due ones stand first.
    const scheduled = await pendingRenewalPriceSteps(world.db, 100, { dueBy: NOW })
    expect(ids(scheduled.slice(0, 4))).toEqual(['sub_invoice', 'sub_near', 'sub_asleep_149', 'sub_asleep_148'])
    expect(scheduled.map((step) => step.dueAt <= NOW)).toEqual([true, true, ...Array.from({ length: 98 }, () => false)])

    // The scheduled worker (two rows, 20 s): it runs the two that are due, the invoice that exists first.
    const round = await retryRenewalPriceSteps(world.db, deps(asaas), { limit: 2, budgetMs: 20_000 })
    expect(round).toEqual({ outcomes: [
      { userId: THIRD, plan: PLAN, subscriptionId: 'sub_invoice', result: 'waiting' },
      { userId: OTHER, plan: PLAN, subscriptionId: 'sub_near', result: 'waiting' },
    ], left: 0 })
    expect(asaas.calls).toEqual([
      'GET /v3/subscriptions/sub_invoice', 'GET /v3/payments', 'GET /v3/subscriptions/sub_near', 'GET /v3/payments',
    ])
    expect(console.log).toHaveBeenCalledWith(...roundLine({ due: 2, ran: 2, left: 0 }))
    // The 150 that sleep and the 120 looked at today cost nothing: not a call, not a write.
    expect(JSON.stringify(world.tables.billing_attempts.filter((row) => String(row.subscription_id).startsWith('sub_asleep_')))).toBe(before)
    expect(world.writes.map((write) => write.row.user_id)).toEqual([THIRD, OTHER])
    // Five minutes later nothing is due.
    vi.setSystemTime(NOW + 5 * MINUTE)
    expect(await retryRenewalPriceSteps(world.db, deps(asaas), { limit: 2, budgetMs: 20_000 })).toEqual({ outcomes: [], left: 0 })
    expect(asaas.calls).toHaveLength(4)
  })

  it('more due rows than a round takes: the ones it leaves are the ones further from their invoice, and the next rounds reach them', async () => {
    const world = database()
    // Five rows whose day has come, the furthest invoice looked at the longest ago, and one with its invoice generated.
    for (let index = 0; index < 5; index += 1) {
      world.tables.billing_attempts.push(waitingStep(sleeper(index), PLAN, `sub_due_${index}`, NOW - (20 - index) * DAY, NOW - (index + 1) * DAY))
    }
    world.tables.billing_attempts.push(waitingStep(THIRD, PLAN, 'sub_invoice', NOW - DAY - MINUTE))
    const asaas = fakeAsaas(Object.fromEntries(['sub_invoice', ...Array.from({ length: 5 }, (_, index) => `sub_due_${index}`)]
      .map((id) => [id, { value: 59, nextDueDate: '2027-11-20' }])))
    const ran: (string | undefined)[][] = []
    for (let tick = 0; tick < 4; tick += 1) {
      vi.setSystemTime(NOW + tick * 5 * MINUTE)
      const round = await retryRenewalPriceSteps(world.db, deps(asaas), { limit: 2, budgetMs: 20_000 })
      ran.push(round.outcomes.map((outcome) => outcome.subscriptionId))
      expect(round.left, `round ${tick}`).toBe([4, 2, 0, 0][tick])
    }
    // The row whose day came first (4) is the nearest to its invoice; every row is reached, none twice.
    expect(ran).toEqual([['sub_invoice', 'sub_due_4'], ['sub_due_3', 'sub_due_2'], ['sub_due_1', 'sub_due_0'], []])
  })

  it('when the time of a round ends after one step, the step it ran is the one nearest to its invoice', async () => {
    const world = database()
    world.tables.billing_attempts.push(
      waitingStep(USER, PLAN, 'sub_asleep', NOW - 300 * DAY, NOW + 300 * DAY),
      waitingStep(OTHER, PLAN, 'sub_near', NOW - 10 * DAY, NOW - 2 * DAY),
      waitingStep(THIRD, PLAN, 'sub_invoice', NOW - DAY - MINUTE),
    )
    const asaas = fakeAsaas({
      sub_asleep: { value: 59, nextDueDate: '2028-09-30' }, sub_near: { value: 59, nextDueDate: '2027-12-04' },
      sub_invoice: { value: 59, nextDueDate: '2028-11-15' },
    })
    // Asaas takes 11 s to answer each call: the first step (two reads) ends 22 s into a round of 20 s.
    asaas.state.onCall = () => vi.setSystemTime(Date.now() + 11_000)
    const round = await retryRenewalPriceSteps(world.db, deps(asaas), { limit: 5, budgetMs: 20_000 })
    expect(round).toEqual({ outcomes: [{ userId: THIRD, plan: PLAN, subscriptionId: 'sub_invoice', result: 'waiting' }], left: 1 })
    expect(asaas.calls).toEqual(['GET /v3/subscriptions/sub_invoice', 'GET /v3/payments'])
    expect(console.log).toHaveBeenCalledWith(...roundLine({ due: 2, ran: 1, left: 1, stopped: 'time' }))
    // The row it did not start is untouched, and is the next round's first. The one asleep is never read.
    expect(world.attempt(`rail:renewal-price:${OTHER}:${PLAN}`)).toMatchObject({ provider_status: 'RAIL_STEP_WAITING', updated_at: at(NOW - 10 * DAY) })
    asaas.state.onCall = null
    expect((await retryRenewalPriceSteps(world.db, deps(asaas), { limit: 5, budgetMs: 20_000 })).outcomes.map((outcome) => outcome.subscriptionId))
      .toEqual(['sub_near'])
    expect(asaas.calls.some((call) => call.includes('sub_asleep'))).toBe(false)
  })
})

describe('asaas-admin-reconcile: the maintenance view of the pending steps', () => {
  function adminHandler(world: ReturnType<typeof database>) {
    const client = {
      ...world.client,
      // The verifier of a caller's token: only the service role may list users.
      auth: { admin: { listUsers: async () => ({ error: { message: 'not allowed' } }) } },
    }
    return loadEdgeFunction('asaas-admin-reconcile', {
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => client },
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
    }, ENV)
  }
  const call = (body: Row, token = 'service-test') => new Request('https://functions.example.invalid/asaas-admin-reconcile', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  })

  it('previews without changing anything: what Asaas holds for the subscription of each pending step', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59, nextDueDate: '2027-11-15' } })
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const rowsBefore = JSON.stringify(world.tables)
    const response = await adminHandler(world)(call({ railSteps: true }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ railSteps: true, apply: false, steps: [{
      userId: USER, plan: PLAN, renewalPlan: 'card-annual', subscriptionId: 'sub_first', state: 'failed',
      error: 'asaas-subscription-update-http-400', failedAt: at(T0), lastAttemptAt: at(T0),
      before: { value: 59, nextDueDate: '2027-11-15', status: 'ACTIVE', pendingPayments: 0 },
    }], replacements: [], stepsLeft: 0, replacementsLeft: 0 })
    expect(asaas.puts).toEqual([])
    expect(JSON.stringify(world.tables)).toBe(rowsBefore)
    expect(world.writes).toEqual([])
  })

  it('with apply runs the step now, due or not, and reports the price before and after', async () => {
    const world = firstSale({ failure: { updated_at: at(Date.now()) } })
    const asaas = fakeAsaas({ sub_first: { value: 59, nextDueDate: '2027-11-15' } })
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const body = await (await adminHandler(world)(call({ railSteps: true, apply: true }))).json() as { steps: Row[] }
    expect(body.steps).toEqual([expect.objectContaining({
      subscriptionId: 'sub_first',
      before: { value: 59, nextDueDate: '2027-11-15', status: 'ACTIVE', pendingPayments: 0 },
      result: 'done',
      after: { value: 90, nextDueDate: '2027-11-15', status: 'ACTIVE', pendingPayments: 0 },
    })])
    expect(world.attempt(RAIL_KEY)).toMatchObject({ provider_status: 'RAIL_STEP_DONE' })
    // The reconcile of payments (the default operation) did not run, and nothing was granted.
    expect(world.rpc).not.toHaveBeenCalled()
    expect(asaas.calls.filter((call) => call.startsWith('GET /v3/payments')).length).toBe(3)
  })

  describe('one call has 100 s for everything it asks of the providers', () => {
    const NOT_READ = { readError: 'not-read-out-of-time' }
    type Report = { steps: Row[]; replacements: Row[]; stepsLeft: number; replacementsLeft: number }
    const run = async (world: ReturnType<typeof database>, apply = true) =>
      await (await adminHandler(world)(call({ railSteps: true, apply }))).json() as Report
    /** Asaas answers what it is asked at once and takes `seconds` to answer each change. */
    function slowWrites(asaas: ReturnType<typeof fakeAsaas>, seconds: number) {
      const state = { seconds }
      vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') vi.setSystemTime(Date.now() + state.seconds * 1000)
        return asaas.fetchImpl(input, init)
      }) as typeof fetch)
      return state
    }
    const pendingKey = (userId: string, plan: string) => `rail:renewal-price:${userId}:${plan}`

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(T0 + HOUR)
    })
    afterEach(() => { vi.useRealTimers() })

    it('with apply starts no step once that time has passed, says how many it left, and the next call runs them', async () => {
      const { world, asaas } = threePending()
      // Each price change takes Asaas a minute: the second step ends 120 s into the call.
      const slow = slowWrites(asaas, 60)
      const body = await run(world)
      expect(body.steps.map((step) => [step.subscriptionId, step.result])).toEqual([['sub_first', 'done'], ['sub_b', 'done'], ['sub_c', undefined]])
      expect(body.stepsLeft).toBe(1)
      // The step it did not start: read before the time ended, never changed, its row as it was.
      expect(body.steps[2]).toMatchObject({ before: { value: 15 } })
      expect(body.steps[2]).not.toHaveProperty('after')
      expect(asaas.puts.map((put) => put.id)).toEqual(['sub_first', 'sub_b'])
      expect(world.attempt(pendingKey(THIRD, 'black-2026-patron-upgrade-card'))).toMatchObject({ provider_status: 'RAIL_STEP_FAILED', updated_at: at(T0 + 2 * MINUTE) })
      // The time ended before Asaas could be read again for the steps that ran.
      expect(body.steps[0].after).toEqual(NOT_READ)
      expect(body.steps[1].after).toEqual(NOT_READ)

      // The next call, with Asaas answering in time, takes the one that was left.
      slow.seconds = 1
      const next = await run(world)
      expect(next.steps.map((step) => [step.subscriptionId, step.result])).toEqual([['sub_c', 'done']])
      expect(next.steps[0].after).toMatchObject({ value: asaas.subscriptions.sub_c.value })
      expect(next.stepsLeft).toBe(0)
    })

    it('shares that time between the two lists: what the renewal prices took is not there for the rails', async () => {
      const world = firstSale()
      world.tables.billing_attempts.push({
        provider: 'asaas', attempt_key: `rail:replace-asaas:${OTHER}:lifetime-patron`, user_id: OTHER, plan: 'lifetime-patron',
        status: 'error', provider_status: 'RAIL_STEP_FAILED', event_type: 'replace-asaas', error: 'asaas-subscription-pause-http-500',
        context: { subscription: 'sub_rail', retries: 1 }, created_at: at(T0), updated_at: at(T0 + MINUTE),
      })
      const asaas = fakeAsaas({ sub_first: { value: 59 }, sub_rail: { value: 10 } })
      // The one price change takes two minutes: the call's time is over when the rails come.
      slowWrites(asaas, 120)
      const rail = structuredClone(world.attempt(`rail:replace-asaas:${OTHER}:lifetime-patron`))
      const body = await run(world)
      expect(body.steps).toEqual([expect.objectContaining({ subscriptionId: 'sub_first', result: 'done', after: NOT_READ })])
      expect(body.stepsLeft).toBe(0)
      // The rail is listed from the database, with nothing asked of Asaas about it and nothing run.
      expect(body.replacements).toEqual([expect.objectContaining({ rail: 'asaas', subscriptionId: 'sub_rail', state: 'pending', before: NOT_READ })])
      expect(body.replacements[0]).not.toHaveProperty('result')
      expect(body.replacementsLeft).toBe(1)
      expect(asaas.calls.some((made) => made.includes('sub_rail'))).toBe(false)
      expect(world.attempt(`rail:replace-asaas:${OTHER}:lifetime-patron`)).toEqual(rail)
    })

    it('counts nothing as left on a preview, and reads no provider once the time has passed', async () => {
      const { world, asaas } = threePending()
      // Asaas takes 40 s to answer each read: the time ends while the second step is being read.
      vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) => {
        vi.setSystemTime(Date.now() + 40_000)
        return asaas.fetchImpl(input, init)
      }) as typeof fetch)
      const rows = JSON.stringify(world.tables)
      const body = await run(world, false)
      expect(body.steps.map((step) => step.subscriptionId)).toEqual(['sub_first', 'sub_b', 'sub_c'])
      expect(body.steps[0].before).toMatchObject({ value: 59 })
      expect(body.steps[2].before).toEqual(NOT_READ)
      expect(asaas.calls.some((made) => made.includes('sub_c'))).toBe(false)
      expect([body.stepsLeft, body.replacementsLeft]).toEqual([0, 0])
      expect(JSON.stringify(world.tables)).toBe(rows)
    })
  })

  it('reports an Asaas failure with what Asaas said and leaves the step pending', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    asaas.state.refuse = UNAVAILABLE
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const body = await (await adminHandler(world)(call({ railSteps: true, apply: true }))).json() as { steps: Row[] }
    expect(body.steps[0]).toMatchObject({ state: 'failed', result: 'failed', before: { value: 59 }, after: { value: 59 } })
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'error', provider_status: 'RAIL_STEP_FAILED' })
    expect(world.attempt(RAIL_KEY)?.error).toContain('Serviço temporariamente indisponível')
  })

  it('reports a refusal that is not the one for paid invoices as a failure, and the step stays listed as failed', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59, nextDueDate: '2027-11-15' } })
    asaas.state.refuse = { status: 400, body: TOKENIZATION }
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const body = await (await adminHandler(world)(call({ railSteps: true, apply: true }))).json() as { steps: Row[] }
    expect(body.steps[0]).toMatchObject({ state: 'failed', result: 'failed', before: { value: 59 }, after: { value: 59 } })
    const error = `asaas-subscription-update-http-400 | ${TOKENIZATION_DETAIL}`
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'error', provider_status: 'RAIL_STEP_FAILED', error })
    const next = await (await adminHandler(world)(call({ railSteps: true }))).json() as { steps: Row[] }
    expect(next.steps).toEqual([expect.objectContaining({ subscriptionId: 'sub_first', state: 'failed', error })])
    expect(next.steps[0]).not.toHaveProperty('nextLookAt')
  })

  it('reports the refusal for paid invoices as a step that waits for the invoices, with what Asaas said', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59, nextDueDate: '2027-11-15' } })
    asaas.state.refuse = { status: 400, body: { errors: [PAID_INVOICE_REFUSAL] } }
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const body = await (await adminHandler(world)(call({ railSteps: true, apply: true }))).json() as { steps: Row[] }
    expect(body.steps[0]).toMatchObject({ state: 'failed', result: 'waiting', before: { value: 59 }, after: { value: 59 } })
    expect(world.attempt(RAIL_KEY)).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_WAITING', error: PAID_REFUSAL })
    // The next preview lists it as waiting, with the day the scheduled runs look at it again.
    const next = await (await adminHandler(world)(call({ railSteps: true }))).json() as { steps: Row[] }
    expect(next.steps).toEqual([expect.objectContaining({ subscriptionId: 'sub_first', state: 'waiting', nextLookAt: '2027-09-16T00:00:00.000Z' })])
  })

  it('lists a step that waits for an invoice with what that invoice holds, and with apply moves it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(T0)
      const sale = await hostedSale()
      await sale.tick(T0 + 3 * DAY)
      await sale.tick(day('2027-09-16'))
      sale.generateAt(day('2027-10-06', '12:00:00'))
      vi.stubGlobal('fetch', sale.fetchImpl)
      const writesBefore = sale.world.writes.length
      const preview = await (await adminHandler(sale.world)(call({ railSteps: true }))).json() as { steps: Row[] }
      const held = { value: 59, nextDueDate: '2028-11-15', status: 'ACTIVE', pendingPayments: 1 }
      expect(preview.steps).toEqual([{
        userId: USER, plan: PLAN, renewalPlan: 'card-annual', subscriptionId: sale.subscriptionId,
        state: 'waiting', nextLookAt: '2027-09-16T00:00:00.000Z', error: PAID_REFUSAL, failedAt: at(T0), lastAttemptAt: at(day('2027-09-16')),
        before: { ...held, pendingInvoices: [{ dueDate: '2027-11-15', value: 59 }] },
      }])
      expect(sale.calls('PUT ')).toBe(1)
      expect(sale.world.writes).toHaveLength(writesBefore)

      const applied = await (await adminHandler(sale.world)(call({ railSteps: true, apply: true }))).json() as { steps: Row[] }
      expect(applied.steps).toEqual([expect.objectContaining({
        state: 'waiting', result: 'waiting',
        before: { ...held, pendingInvoices: [{ dueDate: '2027-11-15', value: 59 }] },
        // The subscription keeps R$59; the invoice of the renewal holds R$90, due the same day.
        after: { ...held, pendingInvoices: [{ dueDate: '2027-11-15', value: 90 }] },
      })])
      expect(sale.row()).toMatchObject({ status: 'ignored', provider_status: 'RAIL_STEP_WAITING', error: PAID_REFUSAL })
      expect(sale.world.rpc).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stays service-role only', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await adminHandler(world)(call({ railSteps: true, apply: true }, 'a-player-jwt'))
    expect(response.status).toBe(403)
    expect(asaas.calls).toEqual([])
    expect(world.writes).toEqual([])
  })
})

describe('woovi-reconcile, the scheduled billing worker, carries the retry', () => {
  function workerHandler(world: ReturnType<typeof database>, options: { claimFails?: boolean } = {}) {
    world.rpc.mockImplementation(async (name: string) => name === 'claim_woovi_reconcile_targets' && options.claimFails
      ? { data: null, error: { code: '57014' } }
      : { data: [], error: null })
    return loadEdgeFunction('woovi-reconcile', {
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => world.client },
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
    }, ENV)
  }
  const tick = (secret = 'cron-test-secret') => new Request('https://functions.example.invalid/woovi-reconcile', {
    method: 'POST', headers: { 'x-cron-secret': secret }, body: '{"limit":12}',
  })

  it('moves the pending subscription on its next run and reports it', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await workerHandler(world)(tick())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, claimed: 0, renewalGaps: 0, railSteps: 1 })
    expect(asaas.subscriptions.sub_first.value).toBe(90)
    expect(world.attempt(RAIL_KEY)).toMatchObject({ provider_status: 'RAIL_STEP_DONE' })
    // The worker's own RPCs only: the renewal guard and the queue claim. No grant.
    expect(world.rpc.mock.calls.map(([name]) => name)).toEqual(['repair_woovi_renewal_gaps', 'claim_woovi_reconcile_targets'])

    // With nothing pending the next runs make no Asaas call but the webhook queue check.
    const callsBefore = asaas.calls.length
    expect(await (await workerHandler(world)(tick())).json()).toMatchObject({ ok: true, railSteps: 0 })
    expect(asaas.calls.slice(callsBefore)).toEqual(['GET /v3/webhooks'])
  })

  it('never fails or stops the Woovi run when Asaas is down, and still retries when the queue claim fails', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    asaas.state.down = true
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const down = await workerHandler(world)(tick())
    expect(down.status).toBe(200)
    expect(await down.json()).toMatchObject({ ok: true, claimed: 0, railSteps: 1 })
    expect(world.attempt(RAIL_KEY)).toMatchObject({ provider_status: 'RAIL_STEP_FAILED' })

    asaas.state.down = false
    world.attempt(RAIL_KEY)!.updated_at = at(T0)
    const claimFailed = await workerHandler(world, { claimFails: true })(tick())
    expect(claimFailed.status).toBe(500)
    expect(await claimFailed.json()).toMatchObject({ ok: false, error: 'woovi-reconcile-claim-failed', railSteps: 1 })
    expect(asaas.subscriptions.sub_first.value).toBe(90)
  })

  it('gives the retry two rows of a run and answers how many due rows it left', async () => {
    const { world, asaas } = threePending()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    expect(await (await workerHandler(world)(tick())).json()).toMatchObject({ ok: true, claimed: 0, railSteps: 2, railStepsLeft: 1 })
    expect(console.log).toHaveBeenCalledWith(...roundLine({ due: 3, ran: 2, left: 1, stopped: 'limit' }))
    expect(asaas.subscriptions).toMatchObject({ sub_first: { value: 90 }, sub_b: { value: 360 }, sub_c: { value: 15 } })
    // Five minutes later the next run takes the one that waited.
    expect(await (await workerHandler(world)(tick())).json()).toMatchObject({ ok: true, railSteps: 1, railStepsLeft: 0 })
    expect(asaas.subscriptions.sub_c.value).toBe(30)
  })

  it('gives the retry 20 s of a run: a slow Asaas costs it one step and the Woovi run still answers', async () => {
    const { world, asaas } = threePending()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(T0 + HOUR)
      // 6 s per Asaas call: the first step ends 24 s into the run, past the 20 s the retry gets.
      asaas.state.onCall = () => vi.setSystemTime(Date.now() + 6_000)
      const response = await workerHandler(world)(tick())
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ ok: true, claimed: 0, railSteps: 1, railStepsLeft: 2 })
      expect(console.log).toHaveBeenCalledWith(...roundLine({ due: 3, ran: 1, left: 2, stopped: 'time' }))
      expect(asaas.calls.filter((call) => call !== 'GET /v3/webhooks')).toHaveLength(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('spends nothing on a step that waits for an invoice, and moves the invoice on the run that finds it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(T0)
      const sale = await hostedSale()
      await sale.tick(T0 + 3 * DAY)
      vi.stubGlobal('fetch', sale.fetchImpl)
      const callsBefore = sale.asaas.calls.length
      const writesBefore = sale.world.writes.length
      vi.mocked(console.log).mockClear()
      for (const now of [T0 + 3 * DAY + 5 * MINUTE, T0 + 100 * DAY, day('2027-09-15')]) {
        vi.setSystemTime(now)
        const response = await workerHandler(sale.world)(tick())
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ ok: true, claimed: 0, railSteps: 0, railStepsLeft: 0 })
      }
      expect(sale.asaas.calls).toHaveLength(callsBefore)
      expect(sale.world.writes).toHaveLength(writesBefore)
      expect(console.log).not.toHaveBeenCalled()

      const [invoice] = sale.generateAt(day('2027-10-06', '12:00:00'))
      vi.setSystemTime(day('2027-10-06', '12:05:00'))
      expect(await (await workerHandler(sale.world)(tick())).json()).toMatchObject({ ok: true, claimed: 0, railSteps: 1, railStepsLeft: 0 })
      expect(invoice).toMatchObject({ value: 90, status: 'PENDING', dueDate: '2027-11-15' })
      // Five minutes later it is not due: the invoice is read again tomorrow.
      const moved = sale.asaas.calls.length
      vi.setSystemTime(day('2027-10-06', '12:10:00'))
      expect(await (await workerHandler(sale.world)(tick())).json()).toMatchObject({ ok: true, railSteps: 0, railStepsLeft: 0 })
      expect(sale.asaas.calls).toHaveLength(moved)
      // The worker's own RPCs only, on every run. No grant.
      expect([...new Set(sale.world.rpc.mock.calls.map(([name]) => name))]).toEqual(['repair_woovi_renewal_gaps', 'claim_woovi_reconcile_targets'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs nothing for a caller without the cron secret', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({ sub_first: { value: 59 } })
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await workerHandler(world)(tick('wrong'))
    expect(response.status).toBe(401)
    expect(asaas.calls).toEqual([])
    expect(world.rpc).not.toHaveBeenCalled()
  })
})

describe('the report the maintenance call returns', () => {
  it('says why a subscription could not be read instead of failing the whole report', async () => {
    const world = firstSale()
    const asaas = fakeAsaas({})
    const report = await renewalPriceStepsReport(world.db, deps(asaas), { apply: false })
    expect(report).toEqual([expect.objectContaining({ subscriptionId: 'sub_first', before: { readError: 'asaas-subscription-not-found' } })])
    expect(await renewalPriceStepsReport(world.db, {}, { apply: false }))
      .toEqual([expect.objectContaining({ before: { readError: 'asaas-not-configured' } })])
  })
})
