// Black Friday 2026 and the annual Patrono plan on the server side. The database rules (window,
// eligibility, price) are covered by supabase/tests/black-friday.sql and the end-to-end run in
// tests/deno/blackFridayBillingDb.ts; these tests pin the TypeScript mirrors and the provider steps.
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  BR_CHECKOUT_PLANS,
  BR_BLACK_FRIDAY_PLAN_KEYS,
  brOfferCardPlanFromRequest,
  brPlanFromAmount,
  brPlanFromRequest,
  brPlanList,
  brPlanOffer,
  brPlanPromoKey,
  brPlanReplacesRails,
  brPromoOnceKey,
  brPromoOncePlanKeys,
  brRenewalPlan,
} from '../supabase/functions/_shared/brPlans'
import { wooviPlan, wooviPlanFromAmount } from '../supabase/functions/_shared/woovi'
import { asaasErrorDetail, moveToRenewalPrice, replacedRailsOf, replaceMembershipRails } from '../supabase/functions/_shared/membershipRails'
import { cancelDowngrade, scheduleDowngrade } from '../supabase/functions/_shared/membershipManage'
import { resolveBillingPlan } from '../supabase/functions/_shared/membership'
import { openPromoChargeOf, reusableCardCheckout } from '../supabase/functions/_shared/promoCharges'
import { PAID_INVOICE_REFUSAL } from './asaas-invoice-fake'

;(globalThis as typeof globalThis & { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }

const root = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
const migration = () => read('supabase/migrations/0178_black_friday_2026.sql')

/** The body of a SQL function as its newest migration defines it. */
function newestSqlFunction(fn: string): string {
  const marker = `create or replace function public.${fn}(`
  const files = readdirSync(resolve(root, 'supabase/migrations')).filter((name) => name.endsWith('.sql')).sort()
  const sql = files.map((name) => read(`supabase/migrations/${name}`)).filter((text) => text.includes(marker)).at(-1)
  if (!sql) throw new Error(`no migration defines ${fn}`)
  const start = sql.indexOf(marker)
  return sql.slice(start, sql.indexOf('$$;', sql.indexOf('as $$', start)))
}

/** `when p_plan in ('a', 'b') then 'x'` lines of one SQL function, as a plan -> value map. */
function sqlCaseMap(fn: string): Map<string, string> {
  const sql = migration()
  const start = sql.indexOf(`create or replace function public.${fn}(`)
  const body = sql.slice(start, sql.indexOf('$$;', sql.indexOf('as $$', start)))
  const map = new Map<string, string>()
  for (const match of body.matchAll(/when p_plan in \(([^)]*)\)\s*then '([a-z0-9-]+)'/g)) {
    for (const key of match[1].matchAll(/'([a-z0-9-]+)'/g)) map.set(key[1], match[2])
  }
  return map
}

describe('Black Friday plans mirror the SQL catalog rules', () => {
  it('maps every plan to the same promo row, offer and rail replacement as SQL', () => {
    const promo = sqlCaseMap('membership_plan_promo_key')
    const offer = sqlCaseMap('membership_plan_offer')
    // 0196 added the lifetime plans to the list 0178 created.
    const replaces = new Set([...newestSqlFunction('membership_plan_replaces_rails').matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]))
    for (const plan of brPlanList()) {
      expect(brPlanPromoKey(plan.key), plan.key).toBe(promo.get(plan.key) ?? (plan.key.startsWith('lifetime-') ? plan.key : null))
      expect(brPlanOffer(plan.key), plan.key).toBe(offer.get(plan.key) ?? null)
      expect(brPlanReplacesRails(plan.key), plan.key).toBe(replaces.has(plan.key))
    }
  })

  it('prices the first period and renews on a full-price plan of the same tier, access and cycle', () => {
    expect(BR_BLACK_FRIDAY_PLAN_KEYS.map((key) => [key, BR_CHECKOUT_PLANS[key].amount])).toEqual([
      ['black-2026-member-annual-card', 59],
      ['black-2026-member-annual-pix', 59],
      ['black-2026-patron-annual-card', 179],
      ['black-2026-patron-annual-pix', 179],
      ['black-2026-patron-upgrade-card', 15],
      ['black-2026-patron-upgrade-pix', 15],
    ])
    expect(BR_CHECKOUT_PLANS['patron-card-annual']).toMatchObject({ amount: 360, asaasCycle: 'YEARLY', tier: 'patron', recurring: true })
    expect(BR_CHECKOUT_PLANS['patron-pix-annual']).toMatchObject({ amount: 360, accessDays: 370, tier: 'patron', recurring: false })
    for (const key of ['black-2026-member-annual-card', 'black-2026-patron-annual-card', 'black-2026-patron-upgrade-card'] as const) {
      const promo = BR_CHECKOUT_PLANS[key]
      const renewal = brRenewalPlan(key)!
      expect(renewal.amount, key).toBeGreaterThan(promo.amount)
      expect([renewal.tier, renewal.accessDays, renewal.asaasCycle, renewal.method], key)
        .toEqual([promo.tier, promo.accessDays, promo.asaasCycle, promo.method])
    }
    expect(brRenewalPlan('black-2026-member-annual-card')?.key).toBe('card-annual')
    expect(brRenewalPlan('black-2026-patron-annual-card')?.key).toBe('patron-card-annual')
    expect(brRenewalPlan('black-2026-patron-upgrade-card')?.key).toBe('patron-card')
    expect(brRenewalPlan('black-2026-member-annual-pix')).toBeNull()
  })

  it('sells the offers only on their own rails: Asaas card offers, Woovi Pix plans', () => {
    for (const key of [...BR_BLACK_FRIDAY_PLAN_KEYS, 'patron-card-annual', 'patron-pix-annual']) {
      expect(brPlanFromRequest(key), key).toBeNull()
    }
    expect(['patron-card-annual', 'black-2026-member-annual-card', 'black-2026-patron-annual-card', 'black-2026-patron-upgrade-card']
      .map((key) => brOfferCardPlanFromRequest(key)?.key)).toEqual(['patron-card-annual', 'black-2026-member-annual-card', 'black-2026-patron-annual-card', 'black-2026-patron-upgrade-card'])
    for (const key of ['card', 'patron-card', 'black-2026-member-annual-pix', 'lifetime-member', 'nope']) {
      expect(brOfferCardPlanFromRequest(key), key).toBeNull()
    }
    expect(['patron-pix-annual', 'black-2026-member-annual-pix', 'black-2026-patron-annual-pix', 'black-2026-patron-upgrade-pix']
      .map((key) => wooviPlan(key)?.key)).toEqual(['patron-pix-annual', 'black-2026-member-annual-pix', 'black-2026-patron-annual-pix', 'black-2026-patron-upgrade-pix'])
    expect(wooviPlan('black-2026-member-annual-card')).toBeNull()
  })

  it('still grants the plan a paid amount proves when an event arrives without metadata', () => {
    expect(brPlanFromAmount(59, 'pix')?.key).toBe('black-2026-member-annual-pix')
    expect(brPlanFromAmount(59, 'card')?.key).toBe('black-2026-member-annual-card')
    expect(brPlanFromAmount(179, 'card')?.key).toBe('black-2026-patron-annual-card')
    expect(brPlanFromAmount(15, 'card')?.key).toBe('black-2026-patron-upgrade-card')
    expect(brPlanFromAmount(360, 'card')?.key).toBe('patron-card-annual')
    expect(wooviPlanFromAmount(59, false)?.key).toBe('black-2026-member-annual-pix')
    expect(wooviPlanFromAmount(179, false)?.key).toBe('black-2026-patron-annual-pix')
    expect(wooviPlanFromAmount(15, false)?.key).toBe('black-2026-patron-upgrade-pix')
    expect(wooviPlanFromAmount(360, false)?.key).toBe('patron-pix-annual')
  })

  it('creates the three promo rows with the server window and no client-side price', () => {
    const sql = migration()
    expect(sql).toContain("('black-2026-member-annual',  'member',  59, 1000000, now(), timestamptz '2026-11-28 02:59:59+00')")
    expect(sql).toContain("('black-2026-patron-annual',  'patron', 179, 1000000, now(), timestamptz '2026-11-28 02:59:59+00')")
    expect(sql).toContain("('black-2026-patron-upgrade', 'patron',  15, 1000000, now(), timestamptz '2026-11-28 02:59:59+00')")
    expect(sql).toContain('on conflict (key) do nothing')
  })
})

type Call = { table: string; op: string; row?: unknown; filters: [string, unknown][] }

/** A BillingDbClient that answers selects from fixed rows and records every write. */
function fakeDb(rows: { attempts?: Record<string, unknown>[]; profile?: Record<string, unknown> } = {}) {
  const calls: Call[] = []
  const rpc = vi.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: boolean; error: null }>>(
    async () => ({ data: true, error: null }),
  )
  const db = {
    from(table: string) {
      return {
        select() {
          const filters: [string, unknown][] = []
          const answer = () => {
            if (table === 'profiles') return rows.profile ?? null
            return (rows.attempts ?? []).find((row) => filters.every(([column, value]) => row[column] === value)) ?? null
          }
          const query = {
            eq(column: string, value: unknown) { filters.push([column, value]); return query },
            in() { return query },
            order() { return query },
            limit() { return query },
            maybeSingle: async () => ({ data: answer(), error: null }),
            then: (done: (value: unknown) => unknown) => Promise.resolve({ data: answer() ? [answer()] : [], error: null }).then(done),
          }
          return query
        },
        upsert: async (row: unknown) => { calls.push({ table, op: 'upsert', row, filters: [] }); return { error: null } },
        insert: async (row: unknown) => { calls.push({ table, op: 'insert', row, filters: [] }); return { error: null } },
        update(row: unknown) {
          const call: Call = { table, op: 'update', row, filters: [] }
          calls.push(call)
          const mutation = {
            eq(column: string, value: unknown) { call.filters.push([column, value]); return mutation },
            in(column: string, values: readonly unknown[]) { call.filters.push([column, values]); return mutation },
            then: (done: (value: unknown) => unknown) => Promise.resolve({ error: null }).then(done),
          }
          return mutation
        },
      }
    },
    rpc,
  }
  return { db: db as never, calls, rpc }
}

/** Asaas as seen by the rails code: one subscription with a value and a status. */
function fakeAsaas(
  subscriptions: Record<string, { value: number; status?: string }>,
  options: { ignoreValue?: boolean; failPut?: boolean; refuse?: unknown; refuseStatus?: number; pending?: string[] } = {},
) {
  const calls: string[] = []
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url.pathname}${url.search}`)
    const id = decodeURIComponent(url.pathname.split('/').pop() ?? '')
    if (url.pathname.startsWith('/v3/subscriptions/')) {
      const sub = subscriptions[id]
      if (!sub) return new Response('{}', { status: 404 })
      if (method === 'PUT') {
        if (options.failPut) return new Response('{}', { status: 500 })
        if (options.refuse) return Response.json(options.refuse, { status: options.refuseStatus ?? 400 })
        const body = JSON.parse(String(init?.body ?? '{}'))
        if (typeof body.value === 'number' && !options.ignoreValue) sub.value = body.value
        if (typeof body.status === 'string') sub.status = body.status
      }
      return Response.json({ id, value: sub.value, status: sub.status ?? 'ACTIVE' })
    }
    if (url.pathname === '/v3/payments') {
      const subscription = url.searchParams.get('subscription')
      const data = (options.pending ?? []).filter((id) => id === subscription)
        .map((id) => ({ id: `pay_next_${id}`, subscription: id, status: 'PENDING' }))
      return Response.json({ data, hasMore: false })
    }
    if (url.pathname.includes('/api/v1/subscriptions/')) return Response.json({})
    return new Response('{}', { status: 599 })
  })
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls }
}

const userId = '00000000-0000-4000-8000-000000017890'

describe('the promo card subscription moves to its renewal price once', () => {
  it('moves the price after the first payment, records the switch and the plan the card bills', async () => {
    const { db, calls } = fakeDb()
    const asaas = fakeAsaas({ sub_bf: { value: 59 } })
    await expect(moveToRenewalPrice(db, {
      userId, plan: BR_CHECKOUT_PLANS['black-2026-member-annual-card'], subscriptionId: 'sub_bf', checkoutId: 'chk_bf',
    }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })).resolves.toBe('done')
    expect(asaas.calls).toContain('PUT /v3/subscriptions/sub_bf')
    const put = (asaas.fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[1]?.method === 'PUT')!
    // A yearly plan has no next charge yet (Asaas creates it 40 days before it is due): the request
    // is the new price and nothing else.
    expect(JSON.parse(String(put[1].body))).toEqual({ value: 90, description: 'Membro 38-0 · assinatura anual' })
    expect(calls).toContainEqual(expect.objectContaining({
      table: 'billing_attempts', op: 'upsert',
      row: expect.objectContaining({ attempt_key: 'plan-switch:sub_bf', plan: 'card-annual', status: 'ignored', amount: 90 }),
    }))
    expect(calls).toContainEqual(expect.objectContaining({ table: 'profiles', op: 'update', row: { asaas_plan: 'card-annual' } }))
  })

  it('reprices the next charge too, only when Asaas already generated it (the monthly plan)', async () => {
    const asaas = fakeAsaas({ sub_up: { value: 15 } }, { pending: ['sub_up'] })
    await expect(moveToRenewalPrice(fakeDb().db, {
      userId, plan: BR_CHECKOUT_PLANS['black-2026-patron-upgrade-card'], subscriptionId: 'sub_up',
    }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })).resolves.toBe('done')
    expect(asaas.calls).toContain('GET /v3/payments?subscription=sub_up&status=PENDING&limit=20')
    const put = (asaas.fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[1]?.method === 'PUT')!
    expect(JSON.parse(String(put[1].body))).toEqual({
      value: 30, description: 'Patrono 38-0 · mensal (cartão)', updatePendingPayments: true,
    })
  })

  it('never runs twice: a late event after the switch leaves the price alone', async () => {
    const { db, calls } = fakeDb({ attempts: [{ provider: 'asaas', attempt_key: 'plan-switch:sub_bf', plan: 'card-annual' }] })
    const asaas = fakeAsaas({ sub_bf: { value: 90 } })
    await expect(moveToRenewalPrice(db, {
      userId, plan: BR_CHECKOUT_PLANS['black-2026-member-annual-card'], subscriptionId: 'sub_bf',
    }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })).resolves.toBe('already')
    expect(asaas.calls).toEqual([])
    // Its only write closes a failure row an earlier run may have left pending.
    expect(calls).toEqual([expect.objectContaining({
      table: 'billing_attempts', op: 'update',
      row: expect.objectContaining({ status: 'ignored', provider_status: 'RAIL_STEP_DONE', error: null }),
      filters: [['provider', 'asaas'], ['attempt_key', `rail:renewal-price:${userId}:black-2026-member-annual-card`],
        ['provider_status', ['RAIL_STEP_FAILED', 'RAIL_STEP_CLOSED', 'RAIL_STEP_WAITING']]],
    })])
  })

  it('keeps the price a scheduled downgrade already set', async () => {
    const { db, calls } = fakeDb({ profile: { pending_plan_change: 'member' } })
    const asaas = fakeAsaas({ sub_bf: { value: 90 } })
    await expect(moveToRenewalPrice(db, {
      userId, plan: BR_CHECKOUT_PLANS['black-2026-patron-annual-card'], subscriptionId: 'sub_bf',
    }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })).resolves.toBe('already')
    expect(asaas.calls).toEqual([])
    expect(calls.map((call) => `${call.table}:${call.op}`)).toEqual(['billing_attempts:upsert', 'billing_attempts:update'])
    expect(calls[0].row).toMatchObject({ attempt_key: 'plan-switch:sub_bf', plan: 'patron-card-annual' })
    expect(calls[1].row).toMatchObject({ provider_status: 'RAIL_STEP_DONE' })
  })

  it('leaves evidence and never throws when Asaas does not take the new price', async () => {
    for (const options of [{ ignoreValue: true }, { failPut: true }]) {
      const { db, calls } = fakeDb()
      const asaas = fakeAsaas({ sub_bf: { value: 15 } }, options)
      await expect(moveToRenewalPrice(db, {
        userId, plan: BR_CHECKOUT_PLANS['black-2026-patron-upgrade-card'], subscriptionId: 'sub_bf',
      }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })).resolves.toBe('failed')
      expect(calls).toContainEqual(expect.objectContaining({
        table: 'billing_attempts', op: 'upsert',
        row: expect.objectContaining({ provider_status: 'RAIL_STEP_FAILED', status: 'error', event_type: 'renewal-price' }),
      }))
      expect(calls.some((call) => call.row && (call.row as Record<string, unknown>).attempt_key === 'plan-switch:sub_bf')).toBe(false)
      // A step that failed never closes a failure row.
      expect(calls.some((call) => call.op === 'update')).toBe(false)
    }
  })

  const ANSWER = { errors: [
    { code: 'invalid_action', description: 'Para alterar o valor da assinatura a tokenização deve estar habilitada.' },
    { code: 'invalid_customer', description: 'Cliente cus_000000000001 (fulano.silva+1@example.com, CPF 123.456.789-09, tel (11) 98765-4321)' },
  ] }
  const ANSWER_DETAIL = 'invalid_action: Para alterar o valor da assinatura a tokenização deve estar habilitada.'
    + ' | invalid_customer: Cliente cus_<id> (<email>, CPF <number>, tel (<number>)'
  // The one refusal that sends the step to the invoices (a paid invoice on the subscription), with the same second entry.
  const PAID_ANSWER = { errors: [PAID_INVOICE_REFUSAL, ANSWER.errors[1]] }
  const PAID_ANSWER_DETAIL = `${PAID_INVOICE_REFUSAL.code}: ${PAID_INVOICE_REFUSAL.description}`
    + ' | invalid_customer: Cliente cus_<id> (<email>, CPF <number>, tel (<number>)'

  it.each([
    ['Asaas failing with a body (HTTP 500)', 500, ANSWER, ANSWER_DETAIL],
    ['a refusal that is not the one for paid invoices (HTTP 400)', 400, ANSWER, ANSWER_DETAIL],
    // Only a refusal (HTTP 400) is read for its reason: the same body on a failing Asaas decides nothing.
    ['the body of the paid-invoice refusal on an HTTP 500', 500, PAID_ANSWER, PAID_ANSWER_DETAIL],
  ])('keeps what Asaas answered on the failure row and in the log, without personal data: %s', async (_case, status, answer, detail) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { db, calls } = fakeDb()
      const asaas = fakeAsaas({ sub_bf: { value: 59 } }, { refuse: answer, refuseStatus: status })
      await expect(moveToRenewalPrice(db, {
        userId, plan: BR_CHECKOUT_PLANS['black-2026-member-annual-card'], subscriptionId: 'sub_bf', checkoutId: 'chk_bf',
      }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })).resolves.toBe('failed')
      // One write: the failure row. No invoice is looked for, nothing waits.
      expect(calls.map((call) => `${call.table}:${call.op}`)).toEqual(['billing_attempts:upsert'])
      const row = calls.find((call) => call.op === 'upsert')!.row as Record<string, unknown>
      expect(row).toMatchObject({
        attempt_key: `rail:renewal-price:${userId}:black-2026-member-annual-card`,
        status: 'error', provider_status: 'RAIL_STEP_FAILED', event_type: 'renewal-price',
        // What the retry needs to find the subscription again.
        subscription_id: 'sub_bf', checkout_id: 'chk_bf',
        error: `asaas-subscription-update-http-${status} | ${detail}`,
      })
      // Not the refusal for paid invoices: the next run asks the subscription again.
      expect(row).not.toHaveProperty('context')
      expect(warn.mock.calls.some((call) => String(call[0]).includes('its invoices move instead'))).toBe(false)
      const failed = error.mock.calls.find((call) => call[0] === '[membership-rails] renewal-price FAILED')
      expect(JSON.parse(String(failed?.[1]))).toEqual({
        subscription: 'sub_bf', plan: 'black-2026-member-annual-card', reason: `asaas-subscription-update-http-${status}`, detail,
      })
      expect(JSON.stringify([row, error.mock.calls])).not.toMatch(/fulano|123\.456|98765|000217290009/)
    } finally {
      error.mockRestore()
      warn.mockRestore()
    }
  })

  it('keeps what Asaas answered when it refuses the price for the paid invoices, on a row that waits for the invoices, without personal data', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const { db, calls } = fakeDb()
      const asaas = fakeAsaas({ sub_bf: { value: 59 } }, { refuse: PAID_ANSWER })
      await expect(moveToRenewalPrice(db, {
        userId, plan: BR_CHECKOUT_PLANS['black-2026-member-annual-card'], subscriptionId: 'sub_bf', checkoutId: 'chk_bf',
      }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })).resolves.toBe('waiting')
      // One write: the row that waits. No plan switch (the subscription did not switch), no profile write.
      expect(calls.map((call) => `${call.table}:${call.op}`)).toEqual(['billing_attempts:upsert'])
      const row = calls[0].row as Record<string, unknown>
      expect(row).toMatchObject({
        attempt_key: `rail:renewal-price:${userId}:black-2026-member-annual-card`,
        status: 'ignored', provider_status: 'RAIL_STEP_WAITING', event_type: 'renewal-price',
        subscription_id: 'sub_bf', checkout_id: 'chk_bf',
        error: `asaas-subscription-update-http-400 | ${PAID_ANSWER_DETAIL}`,
        context: { renewalByInvoice: true },
      })
      const refused = warn.mock.calls.find((call) => call[0] === '[membership-rails] renewal-price refused on the subscription, its invoices move instead')
      expect(JSON.parse(String(refused?.[1]))).toEqual({
        subscription: 'sub_bf', plan: 'black-2026-member-annual-card', reason: 'asaas-subscription-update-http-400', detail: PAID_ANSWER_DETAIL,
      })
      // Waiting is not a failure: nothing is logged as one.
      expect(error).not.toHaveBeenCalled()
      expect(JSON.stringify([row, warn.mock.calls, log.mock.calls])).not.toMatch(/fulano|123\.456|98765|000217290009/)
    } finally {
      error.mockRestore()
      warn.mockRestore()
      log.mockRestore()
    }
  })

  it('reads a refusal with no usable body as such, never as text to store', async () => {
    expect(await asaasErrorDetail(new Response('', { status: 400 }))).toBeUndefined()
    expect(await asaasErrorDetail(new Response('<html>Maria da Silva 123.456.789-09</html>', { status: 400 }))).toBe('non-json-body')
    expect(await asaasErrorDetail(Response.json({ message: 'x' }, { status: 400 }))).toBe('no-error-list')
    expect(await asaasErrorDetail(Response.json({ errors: [{ code: 'invalid_value' }, { description: 'Só a descrição' }] }, { status: 400 })))
      .toBe('invalid_value | Só a descrição')
  })

  it('only moves the promo price: a value something else set since is left alone and reported', async () => {
    // A retry can run long after the payment. By then a plan change may own the price.
    const { db, calls } = fakeDb()
    const asaas = fakeAsaas({ sub_bf: { value: 30 } })
    await expect(moveToRenewalPrice(db, {
      userId, plan: BR_CHECKOUT_PLANS['black-2026-member-annual-card'], subscriptionId: 'sub_bf',
    }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })).resolves.toBe('failed')
    expect(asaas.calls).toEqual(['GET /v3/subscriptions/sub_bf'])
    expect(calls.map((call) => call.op)).toEqual(['upsert'])
    expect(calls[0].row).toMatchObject({ provider_status: 'RAIL_STEP_FAILED', error: 'asaas-subscription-value-unexpected | value 30' })
  })

  it('logs one line to check after the first real card sale: the price before and the price read back', async () => {
    // No Asaas sandbox exists for this account: the PR names this line as the check of the first sale.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const asaas = fakeAsaas({ sub_bf: { value: 59 } })
      await moveToRenewalPrice(fakeDb().db, {
        userId, plan: BR_CHECKOUT_PLANS['black-2026-member-annual-card'], subscriptionId: 'sub_bf',
      }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })
      const line = log.mock.calls.find((call) => call[0] === '[membership-rails] renewal-price')
      expect(JSON.parse(String(line?.[1]))).toEqual({
        subscription: 'sub_bf', plan: 'black-2026-member-annual-card', renewalPlan: 'card-annual',
        result: 'done', valueBefore: 59, valueNow: 90,
      })

      await moveToRenewalPrice(fakeDb().db, {
        userId, plan: BR_CHECKOUT_PLANS['black-2026-patron-upgrade-card'], subscriptionId: 'sub_up',
      }, { asaasApiKey: 'k', fetchImpl: fakeAsaas({ sub_up: { value: 15 } }, { ignoreValue: true }).fetchImpl })
      const failed = error.mock.calls.find((call) => call[0] === '[membership-rails] renewal-price FAILED')
      expect(JSON.parse(String(failed?.[1]))).toEqual({
        subscription: 'sub_up', plan: 'black-2026-patron-upgrade-card', reason: 'asaas-subscription-value-unchanged',
      })
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  })
})

describe('one purchase and one open charge per account and offer (0178)', () => {
  it('mirrors the SQL offer key of every plan', () => {
    expect(BR_BLACK_FRIDAY_PLAN_KEYS.map((key) => brPromoOnceKey(key))).toEqual(BR_BLACK_FRIDAY_PLAN_KEYS.map((key) =>
      key.replace(/-(card|pix)$/, '')))
    for (const key of ['lifetime-member', 'lifetime-patron', 'card-annual', 'patron-card-annual', 'patron-pix-annual', 'pix']) {
      expect(brPromoOnceKey(key), key).toBeNull()
    }
    expect(brPromoOncePlanKeys('black-2026-patron-upgrade').sort()).toEqual(['black-2026-patron-upgrade-card', 'black-2026-patron-upgrade-pix'])
    // SQL keeps the same rule: the plan's promo row, only when it is a Black Friday row.
    expect(migration()).toContain("select case when public.membership_plan_promo_key(p_plan) like 'black-2026-%'")
  })

  it('sends a player back only to the same hosted Asaas checkout, while it has time left', () => {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    const open = (checkoutUrl: string, createdAt = minutesAgo(10)) => openPromoChargeOf({
      provider: 'asaas', attemptKey: 'checkout:chk_bf', plan: 'black-2026-member-annual-card', checkoutId: 'chk_bf', createdAt, checkoutUrl,
    })
    expect(reusableCardCheckout(open('https://www.asaas.com/checkoutSession/show?id=chk_bf')))
      .toBe('https://www.asaas.com/checkoutSession/show?id=chk_bf')
    expect(reusableCardCheckout(open('https://asaas.com/c/chk_bf'))).toBe('https://asaas.com/c/chk_bf')
    for (const url of ['http://www.asaas.com/c/chk_bf', 'https://asaas.com.evil.example/c', 'https://evil.example/www.asaas.com',
      'https://notasaas.com/c', 'javascript:alert(1)', 'not a url']) {
      expect(reusableCardCheckout(open(url)), url).toBeNull()
    }
    // A checkout lives 60 minutes: one opened 45 minutes ago is closed and replaced instead.
    expect(reusableCardCheckout(open('https://www.asaas.com/c/chk_bf', minutesAgo(46)))).toBeNull()
    expect(reusableCardCheckout(openPromoChargeOf({
      provider: 'woovi', attemptKey: 'attempt:u:a', plan: 'black-2026-member-annual-pix', checkoutUrl: 'https://www.asaas.com/c/x',
    }))).toBeNull()
    expect(openPromoChargeOf(null)).toBeNull()
    expect(openPromoChargeOf({ provider: 'stripe', attemptKey: 'checkout:x', plan: 'black-2026-member-annual-card' })).toBeNull()
  })

  it('writes only the three Black Friday promo rows: the lifetime rows (R$90, R$270, closed 06/10) stay as they are', () => {
    const sql = migration().replace(/--[^\n]*/g, '')
    const writes = [...sql.matchAll(/\b(?:insert\s+into|update|delete\s+from)\s+public\.membership_promos\b[\s\S]*?;/gi)].map((match) => match[0])
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatch(/^insert into public\.membership_promos \(key, tier, amount_brl, quota, starts_at, ends_at\)/)
    expect([...writes[0].matchAll(/\('([a-z0-9-]+)'/g)].map((match) => match[1]))
      .toEqual(['black-2026-member-annual', 'black-2026-patron-annual', 'black-2026-patron-upgrade'])
    expect(writes[0]).toContain('on conflict (key) do nothing')
    expect(writes[0]).not.toContain('lifetime')
  })
})

describe('a paid annual plan replaces the rails the account paid on', () => {
  it('pauses the old card subscription and cancels the Pix mandate, never the new subscription', async () => {
    const { db, calls, rpc } = fakeDb()
    const asaas = fakeAsaas({ sub_old: { value: 10 }, sub_new: { value: 179 } })
    const result = await replaceMembershipRails(db, {
      userId,
      plan: BR_CHECKOUT_PLANS['black-2026-patron-annual-card'],
      replaces: replacedRailsOf({ replaces: { asaas: 'sub_old', woovi: 'mandate_old' } }),
      keep: { asaas: 'sub_new' },
    }, { asaasApiKey: 'k', wooviAppId: 'app', fetchImpl: asaas.fetchImpl })
    expect(result).toEqual({ asaas: 'done', woovi: 'done' })
    expect(asaas.calls).toContain('PUT /v3/subscriptions/sub_old')
    expect(asaas.calls.some((call) => call.includes('sub_new'))).toBe(false)
    expect(asaas.calls).toContain('PUT /api/v1/subscriptions/mandate_old/cancel')
    expect(calls).toContainEqual(expect.objectContaining({
      table: 'profiles', op: 'update', row: { asaas_canceled: true },
      filters: [['id', userId], ['asaas_subscription_id', 'sub_old']],
    }))
    expect(rpc).toHaveBeenCalledWith('mark_woovi_subscription_canceled', { p_user_id: userId, p_subscription_id: 'mandate_old' })
    const kept = await replaceMembershipRails(db, {
      userId, plan: BR_CHECKOUT_PLANS['black-2026-patron-annual-card'], replaces: { asaas: 'sub_new' }, keep: { asaas: 'sub_new' },
    }, { asaasApiKey: 'k', fetchImpl: asaas.fetchImpl })
    expect(kept).toEqual({})
  })

  it('reads only well-formed rails from the checkout context', () => {
    expect(replacedRailsOf(null)).toEqual({})
    expect(replacedRailsOf({ replaces: { asaas: ' ', woovi: 42, other: 'x' } })).toEqual({})
    expect(replacedRailsOf({ replaces: { woovi: 'mandate' } })).toEqual({ woovi: 'mandate' })
  })
})

describe('renewals of a switched subscription map to the full-price plan', () => {
  it('prefers the payment row, then the switch row, then the checkout', async () => {
    const attempts = [
      { provider: 'asaas', payment_id: 'pay_1', plan: 'black-2026-member-annual-card' },
      { provider: 'asaas', attempt_key: 'plan-switch:sub_bf', plan: 'card-annual' },
      { provider: 'asaas', checkout_id: 'chk_bf', plan: 'black-2026-member-annual-card' },
    ]
    const { db } = fakeDb({ attempts })
    await expect(resolveBillingPlan(db, 'asaas', { paymentId: 'pay_1', subscriptionId: 'sub_bf', checkoutId: 'chk_bf' }))
      .resolves.toMatchObject({ key: 'black-2026-member-annual-card' })
    await expect(resolveBillingPlan(db, 'asaas', { paymentId: 'pay_2', subscriptionId: 'sub_bf', checkoutId: 'chk_bf' }))
      .resolves.toMatchObject({ key: 'card-annual' })
    await expect(resolveBillingPlan(db, 'asaas', { paymentId: 'pay_3', subscriptionId: 'sub_other', checkoutId: 'chk_bf' }))
      .resolves.toMatchObject({ key: 'black-2026-member-annual-card' })
  })
})

describe('a yearly Patrono downgrade keeps the yearly cycle', () => {
  it('moves a yearly card subscription to R$90 a year, never R$10 billed once a year', async () => {
    for (const [asaasPlan, memberPrice, patronPrice] of [['patron-card-annual', 90, 360], ['patron-card', 10, 30]] as const) {
      const { db } = fakeDb({ profile: { asaas_plan: asaasPlan, asaas_subscription_id: 'sub_p', pending_plan_change: 'member' } })
      const asaas = fakeAsaas({ sub_p: { value: patronPrice } })
      await scheduleDowngrade({ db, asaasApiKey: 'k', fetchImpl: asaas.fetchImpl }, {
        userId, rail: 'asaas-card', effectiveAt: null,
      })
      const puts = (asaas.fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((call) => call[1]?.method === 'PUT')
      expect(JSON.parse(String(puts[0][1].body)).value, asaasPlan).toBe(memberPrice)
      await cancelDowngrade({ db, asaasApiKey: 'k', fetchImpl: asaas.fetchImpl }, { userId, rail: 'asaas-card' })
      const restore = (asaas.fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((call) => call[1]?.method === 'PUT').at(-1)!
      expect(JSON.parse(String(restore[1].body)).value, asaasPlan).toBe(patronPrice)
    }
  })
})

describe('the checkout functions price offers on the server', () => {
  it('asks membership_card_offer before creating the Asaas checkout and charges the catalog price today', () => {
    const fn = read('supabase/functions/asaas-checkout/index.ts')
    expect(fn.indexOf("admin.rpc('membership_card_offer'")).toBeGreaterThan(0)
    expect(fn.indexOf("admin.rpc('membership_card_offer'")).toBeLessThan(fn.indexOf('/checkouts`'))
    // An offer plan never defers its first charge (a switch that replaces a charging rail does not either).
    expect(fn).toContain('if (!isPix && !offerPlan && !chargesToday) {')
    expect(fn).toContain('value: plan.amount,')
    expect(fn).toContain('context: Object.keys(replaces).length ? { replaces } : undefined')
    expect(fn).not.toMatch(/value:\s*(rawPlan|body\.|input\.)/)
  })

  // The BRL plans. Outside Brazil the same offers sell in US dollars under their own plan keys
  // (`black-2026-*-usd`, 0188), priced by `membership_usd_offer`: tests/black-friday-usd-checkout.test.ts.
  it('never lets Stripe sell a BRL Black Friday or annual Patrono plan', () => {
    const fn = read('supabase/functions/create-checkout/index.ts')
    expect(fn.indexOf("if (typeof plan === 'string' && brPlanOffer(plan)) {")).toBeGreaterThan(0)
    expect(fn.indexOf('brPlanOffer(plan)')).toBeLessThan(fn.indexOf('stripe.checkout.sessions.create'))
    for (const key of [...BR_BLACK_FRIDAY_PLAN_KEYS, 'patron-card-annual', 'patron-pix-annual']) expect(brPlanOffer(key), key).not.toBeNull()
    for (const key of ['card', 'patron-card', 'card-annual']) expect(brPlanOffer(key), key).toBeNull()
    expect(fn).toContain("return json({ error: 'billing-plan-not-eligible' }, 409)")
  })

  it('reports a misconfigured promo row as a server fault, never a sale', () => {
    expect(read('supabase/functions/woovi-checkout/index.ts')).toContain("if (reason === 'billing-promo-misconfigured')")
  })
})
