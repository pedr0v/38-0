// The queue of the Asaas webhook that sends payment events to asaas-webhook. Asaas interrupts it
// after 15 failed deliveries in a row, and then no payment reaches the site.
//
// - asaas-admin-reconcile `webhookQueue`: reads the queue (and changes nothing); with `apply` it
//   reactivates it and subscribes PAYMENT_CREATED, on the site's webhook only, and reads it again.
// - woovi-reconcile: each run reads the queue and logs an interrupted one as an error.
// - asaas-webhook: no answer of it keeps an event failing for good, and its lookups stop in time.
//
// The functions are the real ones; Asaas and the database are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import type { AsaasWebhookQueueReport } from '../supabase/functions/_shared/asaasWebhookQueue'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as discord from '../supabase/functions/_shared/discord'
import * as doubleCharge from '../supabase/functions/_shared/doubleCharge'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membership from '../supabase/functions/_shared/membership'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as patronUpgrade from '../supabase/functions/_shared/patronUpgrade'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as referralBilling from '../supabase/functions/_shared/referralBilling'
import * as stripeMemberRail from '../supabase/functions/_shared/stripeMemberRail'
import * as trialCheckoutReport from '../supabase/functions/_shared/trialCheckoutReport'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import * as woovi from '../supabase/functions/_shared/woovi'
import * as wooviBilling from '../supabase/functions/_shared/wooviBilling'
import { loadEdgeFunction } from './edge-function'

type Row = Record<string, unknown>

const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://project.example.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  ASAAS_API_KEY: 'asaas-test-key',
  ASAAS_WEBHOOK_TOKEN: 'webhook-test-token-0123456789abcdef',
  WOOVI_APP_ID: 'woovi-test-app',
  WOOVI_API_URL: 'https://api.woovi.com',
}
const NOW = new Date('2026-03-05T15:00:00Z')
const USER = '00000000-0000-4000-8000-000000137901'
const SECRETS = ['hook-private', 'owner@example.invalid', 'https://', 'private-auth-token', 'asaas-test-key', 'service-test', 'private name']

/** The site's webhook as GET /v3/webhooks lists it. */
const ourHook = (fields: Row = {}): Row => ({
  id: 'hook-private', name: 'private name', url: 'https://project.example.invalid/functions/v1/asaas-webhook', email: 'owner@example.invalid',
  enabled: true, interrupted: true, apiVersion: 3, hasAuthToken: true, authToken: 'private-auth-token', sendType: 'SEQUENTIALLY',
  penalizedRequestsCount: 15, events: ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'], ...fields,
})
const otherHook = (fields: Row = {}): Row => ({
  id: 'hook-other-private', name: 'other private name', url: 'https://erp.example.invalid/hooks/asaas', email: 'owner@example.invalid',
  enabled: true, interrupted: true, sendType: 'NON_SEQUENTIALLY', events: ['PAYMENT_OVERDUE'], ...fields,
})

/** Asaas' webhook configuration: the list, paged by `offset` and `limit`, and the update by id. */
function asaas(hooks: Row[], options: { listStatus?: number; putStatus?: number; putIgnored?: boolean; hang?: boolean } = {}) {
  const calls: { method: string; path: string; body?: Row; key: string | null }[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const body = request.method === 'PUT' ? JSON.parse(await request.text()) as Row : undefined
    calls.push({ method: request.method, path: url.pathname, body, key: request.headers.get('access_token') })
    if (options.hang) {
      // The signal the caller passed, held here: the copy inside `Request` follows it only weakly,
      // and a collected timeout would leave this promise hanging.
      const signal = init?.signal ?? request.signal
      return await new Promise<Response>((_, reject) => {
        if (signal.aborted) return reject(signal.reason)
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    }
    if (url.origin !== 'https://api.asaas.com') return Response.json({}, { status: 599 })
    if (request.method === 'GET' && url.pathname === '/v3/webhooks') {
      if (options.listStatus) return Response.json({ errors: [{ description: 'private text of Asaas' }] }, { status: options.listStatus })
      const offset = Number(url.searchParams.get('offset'))
      const limit = Number(url.searchParams.get('limit'))
      return Response.json({ data: hooks.slice(offset, offset + limit).map((hook) => ({ ...hook })), hasMore: offset + limit < hooks.length })
    }
    const one = url.pathname.match(/^\/v3\/webhooks\/([^/]+)$/)
    if (request.method === 'PUT' && one) {
      if (options.putStatus) return Response.json({ errors: [{ description: 'private text of Asaas' }] }, { status: options.putStatus })
      const hook = hooks.find((entry) => entry.id === decodeURIComponent(one[1]))
      if (!hook) return Response.json({}, { status: 404 })
      if (!options.putIgnored) Object.assign(hook, body)
      return Response.json(hook)
    }
    return Response.json({}, { status: 599 })
  }) as typeof fetch
  return { hooks, calls, fetchImpl, writes: () => calls.filter((call) => call.method !== 'GET') }
}

/**
 * A database that answers every read with nothing and records every write; `grantError` makes the
 * grant RPC fail.
 */
function database(options: { grantError?: string } = {}) {
  const writes: { table: string; kind: string; row: Row }[] = []
  const rpcs: string[] = []
  const query = (table: string): unknown => {
    const proxy: unknown = new Proxy({}, {
      get: (_, key) => {
        if (key === 'then') return (done: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done, fail)
        if (key === 'maybeSingle' || key === 'single') return async () => ({ data: null, error: null })
        if (key === 'upsert' || key === 'insert') return async (row: Row) => { writes.push({ table, kind: String(key), row }); return { data: null, error: null } }
        if (key === 'update') return (row: Row) => { writes.push({ table, kind: 'update', row }); return proxy }
        if (key === 'delete') return () => { writes.push({ table, kind: 'delete', row: {} }); return proxy }
        return () => proxy
      },
    })
    return proxy
  }
  const rpc = vi.fn(async (name: string) => {
    rpcs.push(name)
    if (name === 'grant_asaas_payment' && options.grantError) return { data: null, error: { message: options.grantError } }
    return { data: name.startsWith('grant_') ? true : [], error: null }
  })
  const auth = { admin: { listUsers: async () => ({ error: { message: 'not allowed' } }) } }
  return { from: (table: string) => query(table), rpc, auth, writes, rpcs, attempts: () => writes.filter((write) => write.table === 'billing_attempts').map((write) => write.row) }
}
type Db = ReturnType<typeof database>

const supabase = (db: Db) => ({ 'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db } })

function admin(db: Db) {
  const call = loadEdgeFunction('asaas-admin-reconcile', {
    ...supabase(db),
    '../_shared/billing.ts': billing,
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/doubleCharge.ts': doubleCharge,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/railReplacementRetry.ts': railReplacementRetry,
    '../_shared/trialCheckoutReport.ts': trialCheckoutReport,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/webhookSecret.ts': webhookSecret,
  }, ENV)
  return (body: Row, token = ENV.SUPABASE_SERVICE_ROLE_KEY) => call(new Request('https://functions.example.invalid/asaas-admin-reconcile', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }))
}

async function queue(provider: ReturnType<typeof asaas>, apply?: boolean) {
  const db = database()
  vi.stubGlobal('fetch', provider.fetchImpl)
  const response = await admin(db)({ webhookQueue: true, ...(apply === undefined ? {} : { apply }) })
  expect(response.status).toBe(200)
  return { db, report: await response.json() as AsaasWebhookQueueReport }
}

function worker(db: Db) {
  const call = loadEdgeFunction('woovi-reconcile', {
    ...supabase(db),
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/discord.ts': discord,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/railReplacementRetry.ts': railReplacementRetry,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/promoCharges.ts': promoCharges,
    '../_shared/stripeMemberRail.ts': stripeMemberRail,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/woovi.ts': { ...woovi, wooviApiRequest: () => { throw new Error('unexpected Woovi call') } },
    '../_shared/wooviBilling.ts': wooviBilling,
    '../_shared/patronUpgrade.ts': patronUpgrade,
    '../_shared/wooviCron.ts': { isWooviCronAuthorizedRequest: () => true },
  }, ENV)
  return async () => {
    const response = await call(new Request('https://functions.example.invalid/woovi-reconcile', { method: 'POST', body: '{"limit":12}' }))
    return { status: response.status, body: await response.json() as Row }
  }
}

function webhook(db: Db) {
  const call = loadEdgeFunction('asaas-webhook', {
    ...supabase(db),
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/billing.ts': billing,
    '../_shared/billingAudit.ts': billingAudit,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/membership.ts': membership,
    '../_shared/webhookSecret.ts': webhookSecret,
    '../_shared/referralBilling.ts': referralBilling,
  }, ENV)
  return (body: unknown, token: string | null = ENV.ASAAS_WEBHOOK_TOKEN) => call(new Request('https://functions.example.invalid/asaas-webhook', {
    method: 'POST', headers: token === null ? {} : { 'asaas-access-token': token }, body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
}

/** "2026-03-05 11:30:00" in Brasília (-03:00) is 14:30 UTC. */
const brasilia = (ms: number) => new Date(ms - 3 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ')
const confirmed = (dateCreated: string | undefined, payment: Row = {}) => ({
  id: 'evt_confirmed_1', event: 'PAYMENT_CONFIRMED', ...(dateCreated === undefined ? {} : { dateCreated }),
  payment: {
    id: 'pay_1', status: 'CONFIRMED', value: 9.9, billingType: 'CREDIT_CARD', externalReference: USER, customer: 'cus_1',
    confirmedDate: '2026-03-05', dueDate: '2026-03-05', ...payment,
  },
})

function quiet() {
  return {
    log: vi.spyOn(console, 'log').mockImplementation(() => {}),
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
  }
}
const logged = (spy: ReturnType<typeof quiet>['error']) => spy.mock.calls.map((args) => args.map(String).join(' ')).join('\n')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  // `railDepsFromEnv` reads the key from the global `Deno`.
  vi.stubGlobal('Deno', { env: { get: (key: string) => ENV[key] } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('asaas-admin-reconcile: webhookQueue', () => {
  it('reads the state of the queue and its events, changes nothing, and names nothing', async () => {
    const provider = asaas([otherHook(), ourHook()])
    const before = JSON.stringify(provider.hooks)
    const { db, report } = await queue(provider)
    expect(report).toEqual({
      webhookQueue: true, apply: false, state: 'interrupted', otherWebhooks: 1,
      webhooks: [{
        enabled: true, interrupted: true, penalizedRequests: 15, sendType: 'SEQUENTIALLY', hasAuthToken: true,
        events: ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'], missingEvents: ['PAYMENT_CREATED'],
      }],
    })
    // One list read, with the key, and nothing written at Asaas or in the database.
    expect(provider.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /v3/webhooks'])
    expect(provider.calls[0].key).toBe(ENV.ASAAS_API_KEY)
    expect([provider.writes(), db.writes, db.rpcs]).toEqual([[], [], []])
    expect(JSON.stringify(provider.hooks)).toBe(before)
    const answer = JSON.stringify(report)
    for (const secret of SECRETS) expect(answer).not.toContain(secret)
  })

  it('with apply, reactivates the queue and adds PAYMENT_CREATED on the site\'s webhook only, then reads it again', async () => {
    const provider = asaas([otherHook(), ourHook({ events: ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED', 'PAYMENT_REFUNDED'] })])
    const { db, report } = await queue(provider, true)
    // The update names the site's webhook, carries the events it had plus the one, and nothing else:
    // the fields left out keep their values at Asaas.
    expect(provider.writes()).toEqual([{
      method: 'PUT', path: '/v3/webhooks/hook-private', key: ENV.ASAAS_API_KEY,
      body: { interrupted: false, events: ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED', 'PAYMENT_REFUNDED', 'PAYMENT_CREATED'] },
    }])
    expect(provider.calls.map((call) => call.method)).toEqual(['GET', 'PUT', 'GET'])
    expect(provider.hooks[0]).toEqual(otherHook())
    expect(provider.hooks[1]).toMatchObject({ url: ourHook().url, email: ourHook().email, authToken: 'private-auth-token', enabled: true, sendType: 'SEQUENTIALLY' })
    expect(report).toMatchObject({
      apply: true, state: 'interrupted',
      applied: {
        result: 'updated', confirmed: true,
        after: { state: 'ok', otherWebhooks: 1, webhooks: [{ interrupted: false, missingEvents: [], events: ['PAYMENT_CONFIRMED', 'PAYMENT_CREATED', 'PAYMENT_RECEIVED', 'PAYMENT_REFUNDED'] }] },
      },
    })
    expect(db.writes).toEqual([])
    const answer = JSON.stringify(report)
    for (const secret of SECRETS) expect(answer).not.toContain(secret)
  })

  it('with apply, sends only what is missing, and nothing when the queue already runs with every event', async () => {
    const running = asaas([ourHook({ interrupted: false })])
    expect((await queue(running, true)).report.applied).toMatchObject({ result: 'updated', confirmed: true })
    expect(running.writes().map((call) => call.body)).toEqual([{ events: ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED', 'PAYMENT_CREATED'] }])

    const subscribed = asaas([ourHook({ events: ['PAYMENT_CONFIRMED', 'PAYMENT_CREATED', 'PAYMENT_RECEIVED'] })])
    await queue(subscribed, true)
    expect(subscribed.writes().map((call) => call.body)).toEqual([{ interrupted: false }])

    const fine = asaas([ourHook({ interrupted: false, events: ['PAYMENT_CONFIRMED', 'PAYMENT_CREATED', 'PAYMENT_RECEIVED'] })])
    const { report } = await queue(fine, true)
    expect(fine.writes()).toEqual([])
    expect(report.applied).toMatchObject({ result: 'unchanged', confirmed: true })
  })

  it('with apply, changes nothing when the site\'s webhook is missing, doubled or unreadable', async () => {
    for (const [hooks, options, reason] of [
      [[otherHook()], {}, 'webhook-missing'],
      [[ourHook(), ourHook({ id: 'hook-private-2', url: 'https://other-domain.example.invalid/functions/v1/asaas-webhook?x=1' })], {}, 'webhook-ambiguous'],
      [[ourHook()], { listStatus: 403 }, 'webhook-unread'],
    ] as const) {
      const provider = asaas([...hooks], options)
      const { report } = await queue(provider, true)
      expect(provider.writes(), reason).toEqual([])
      expect(report.applied, reason).toEqual({ result: 'refused', reason, confirmed: false })
    }
    const { report } = await queue(asaas([ourHook()], { listStatus: 403 }))
    expect(report).toMatchObject({ state: 'unread', notRead: 'asaas-read-http-403', webhooks: [] })
    expect(JSON.stringify(report)).not.toContain('private text')
  })

  it('with apply, says so when Asaas refuses the update or the read again does not show it', async () => {
    const error = quiet().error
    const refused = asaas([ourHook()], { putStatus: 400 })
    const { report } = await queue(refused, true)
    expect(report.applied).toMatchObject({ result: 'failed', reason: 'asaas-write-http-400', confirmed: false, after: { state: 'interrupted' } })
    expect(JSON.stringify(report)).not.toContain('private text')

    const ignored = asaas([ourHook()], { putIgnored: true })
    expect((await queue(ignored, true)).report.applied).toMatchObject({ result: 'updated', confirmed: false, after: { state: 'interrupted' } })
    expect(logged(error)).toContain('[asaas-webhook-queue] update not confirmed')
  })

  it('goes alone, and is refused with another mode or a value it does not take, before anything is asked', async () => {
    const provider = asaas([ourHook()])
    const db = database()
    vi.stubGlobal('fetch', provider.fetchImpl)
    const call = admin(db)
    for (const body of [
      { webhookQueue: 'true' }, { webhookQueue: false }, { webhookQueue: 1 }, { webhookQueue: null }, { webhookQueue: {} },
      { webhookQueue: true, apply: 'true' }, { webhookQueue: true, apply: 1 }, { webhookQueue: true, apply: null },
      { webhookQueue: true, railSteps: true }, { webhookQueue: true, doubleCharge: {} }, { webhookQueue: true, trialCheckouts: true, since: '2026-03-01' },
      { webhookQueue: true, railSteps: true, apply: true },
    ] as Row[]) {
      const response = await call(body)
      expect([response.status, await response.json()], JSON.stringify(body)).toEqual([400, { error: 'invalid-webhook-queue-request' }])
    }
    expect(await (await call({ webhookQueue: true }, 'a-player-jwt')).json()).toEqual({ error: 'service-role-only' })
    expect([provider.calls, db.writes, db.rpcs]).toEqual([[], [], []])
  })
})

describe('woovi-reconcile: the Asaas webhook queue', () => {
  it('logs an interrupted queue as an error on each run and says it in its answer, changing nothing', async () => {
    const { error } = quiet()
    const provider = asaas([ourHook()])
    vi.stubGlobal('fetch', provider.fetchImpl)
    const db = database()
    const run = await worker(db)()
    expect(run).toMatchObject({ status: 200, body: { ok: true, asaasWebhookQueue: 'interrupted' } })
    expect(logged(error)).toContain('[asaas-webhook-queue] interrupted: Asaas is not sending payment events to asaas-webhook')
    expect(provider.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /v3/webhooks'])
    for (const secret of SECRETS) expect(logged(error)).not.toContain(secret)
  })

  it('stays quiet about a running queue, and only warns when it cannot read it', async () => {
    const { error, warn } = quiet()
    vi.stubGlobal('fetch', asaas([ourHook({ interrupted: false, events: ['PAYMENT_CONFIRMED', 'PAYMENT_CREATED', 'PAYMENT_RECEIVED'] })]).fetchImpl)
    expect((await worker(database())()).body).toMatchObject({ ok: true, asaasWebhookQueue: 'ok' })
    expect(logged(error)).not.toContain('asaas-webhook-queue')

    vi.stubGlobal('fetch', asaas([], { listStatus: 403 }).fetchImpl)
    expect((await worker(database())()).body).toMatchObject({ ok: true, asaasWebhookQueue: 'unread' })
    expect(logged(error)).not.toContain('asaas-webhook-queue')
    expect(logged(warn)).toContain('[asaas-webhook-queue] not read')

    vi.stubGlobal('fetch', asaas([otherHook()]).fetchImpl)
    expect((await worker(database())()).body).toMatchObject({ asaasWebhookQueue: 'missing' })
    expect(logged(error)).toContain('[asaas-webhook-queue] missing')
  })

  it('stops waiting for Asaas when its time ends', async () => {
    vi.useRealTimers()
    quiet()
    const started = Date.now()
    const state = await asaasWebhookQueue.checkAsaasWebhookQueue({ asaasApiKey: 'asaas-test-key', fetchImpl: asaas([], { hang: true }).fetchImpl }, { budgetMs: 50 })
    expect(state).toBe('unread')
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

describe('asaas-webhook: no answer holds the queue', () => {
  it('answers a body that is not an event, and still refuses a request without the token, logging both', async () => {
    const { error } = quiet()
    const db = database()
    for (const body of ['not json', '[]', 'null']) {
      const response = await webhook(db)(body)
      expect([response.status, await response.text()]).toEqual([200, 'ignored: bad body'])
    }
    expect(logged(error)).toContain('[asaas-webhook] body is not an event')

    expect((await webhook(db)(confirmed(brasilia(Date.now())), null)).status).toBe(401)
    expect((await webhook(db)(confirmed(brasilia(Date.now())), 'wrong-token')).status).toBe(401)
    expect(logged(error)).toContain('"tokenHeader":"absent"')
    expect(logged(error)).toContain('"tokenHeader":"present"')
    expect(logged(error)).not.toContain('wrong-token')
    expect(logged(error)).not.toContain(ENV.ASAAS_WEBHOOK_TOKEN)
    expect(db.writes).toEqual([])
  })

  it('records and answers a paid checkout that carries no checkout id', async () => {
    const { error } = quiet()
    const db = database()
    const response = await webhook(db)({ id: 'evt_checkout_1', event: 'CHECKOUT_PAID', checkout: { customer: 'cus_1', status: 'PAID' } })
    expect([response.status, await response.text()]).toEqual([200, 'ignored: bad checkout'])
    expect(db.attempts()).toEqual([expect.objectContaining({ attempt_key: 'event:evt_checkout_1', status: 'error', error: 'checkout-without-id', event_type: 'CHECKOUT_PAID' })])
    expect(logged(error)).toContain('[asaas-webhook] checkout event without a checkout id')
  })

  it('fails a grant while the event is young, so Asaas retries it', async () => {
    const { error } = quiet()
    const db = database({ grantError: 'could not serialize access' })
    for (const age of [0, 30 * 60_000, 119 * 60_000]) {
      const response = await webhook(db)(confirmed(brasilia(Date.now() - age)))
      expect([response.status, await response.text()], String(age)).toEqual([500, 'db error'])
    }
    expect(db.attempts().filter((row) => String(row.attempt_key).startsWith('webhook-failed:'))).toEqual([])
    expect(logged(error)).toContain('[asaas-webhook] grant failed; Asaas will retry')
  })

  it('past the retry window, records the failure on its own row, logs it and answers, so the queue goes on', async () => {
    const { error } = quiet()
    for (const dateCreated of [brasilia(Date.now() - 121 * 60_000), '2026-03-01T10:00:00Z', undefined, 'not a date']) {
      const db = database({ grantError: 'could not serialize access' })
      const response = await webhook(db)(confirmed(dateCreated))
      expect([response.status, await response.text()], String(dateCreated)).toEqual([200, 'recorded: grant failed'])
      const failed = db.attempts().filter((row) => String(row.attempt_key).startsWith('webhook-failed:'))
      expect(failed, String(dateCreated)).toEqual([expect.objectContaining({
        attempt_key: 'webhook-failed:evt_confirmed_1', status: 'error', payment_id: 'pay_1', user_id: USER, event_type: 'PAYMENT_CONFIRMED',
        error: expect.stringContaining('could not serialize access'),
      })])
    }
    expect(logged(error)).toContain('[asaas-webhook] grant failed past the retry window; recorded and answered, needs reconcile')
  })

  it('stops the payment lookup in time to answer Asaas within its 10 s', { timeout: 15_000 }, async () => {
    vi.useRealTimers()
    quiet()
    const provider = asaas([], { hang: true })
    vi.stubGlobal('fetch', provider.fetchImpl)
    const db = database()
    const started = Date.now()
    const response = await webhook(db)(confirmed(brasilia(Date.now()), { subscription: 'sub_1' }))
    expect([response.status, await response.text()]).toEqual([200, 'ok'])
    expect(Date.now() - started).toBeLessThan(8_000)
    expect(provider.calls.map((call) => call.path)).toEqual(['/v3/payments'])
    expect(db.rpcs).toContain('grant_asaas_payment')
  })
})

describe('the age of an Asaas event', () => {
  it('reads Brasília time, or the zone the date carries', () => {
    expect(asaasWebhookQueue.asaasEventCreatedAt('2026-03-05 11:30:00')).toBe(Date.parse('2026-03-05T14:30:00Z'))
    expect(asaasWebhookQueue.asaasEventCreatedAt('2026-03-05T11:30')).toBe(Date.parse('2026-03-05T14:30:00Z'))
    expect(asaasWebhookQueue.asaasEventCreatedAt('2026-03-05T11:30:00Z')).toBe(Date.parse('2026-03-05T11:30:00Z'))
    for (const value of [undefined, null, '', 'yesterday', 5]) expect(asaasWebhookQueue.asaasEventCreatedAt(value)).toBeUndefined()
  })

  it('keeps an event failing for 2 h at most: 8 deliveries of Asaas\' schedule, under the 15 that interrupt the queue', () => {
    // Asaas' retries after a failure, in minutes, cumulated from the first delivery.
    const schedule = [0, 0.5, 1, 3.5, 5, 15, 25, 60, 60, 60, 60, 60, 120, 120, 180]
    const at = schedule.reduce<number[]>((all, step) => [...all, (all.at(-1) ?? 0) + step * 60_000], [])
    const created = NOW.getTime()
    const failed = at.filter((delay) => !asaasWebhookQueue.asaasEventPastRetryWindow(brasilia(created), created + delay))
    expect(failed.length).toBeLessThan(15)
    expect(failed.length).toBe(8)
  })
})
