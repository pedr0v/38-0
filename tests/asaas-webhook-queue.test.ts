// The queue of the Asaas webhook that sends payment events to asaas-webhook. Asaas interrupts it
// after 15 failed deliveries in a row, and then no payment reaches the site.
//
// - asaas-admin-reconcile `webhookQueue`: reads the queue (and changes nothing); with `apply` it
//   reactivates it and subscribes PAYMENT_CREATED, on the site's webhook only, and reads it again.
// - woovi-reconcile: each run reads the queue and logs an interrupted one as an error.
// - asaas-webhook: no answer of it keeps an event failing for good, and each delivery is answered in
//   time, whatever Asaas or the database do.
//
// The functions are the real ones; Asaas and the database are fakes (behind the real supabase-js
// client in the tests of a slow database).
import { readFileSync } from 'node:fs'
import * as supabaseJs from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import type { AsaasWebhookQueueReport } from '../supabase/functions/_shared/asaasWebhookQueue'
import * as asaasCanceledCharges from '../supabase/functions/_shared/asaasCanceledCharges'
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
import * as trialCheckoutRecovery from '../supabase/functions/_shared/trialCheckoutRecovery'
import * as trialRestart from '../supabase/functions/_shared/trialRestart'
import * as trialCheckoutReport from '../supabase/functions/_shared/trialCheckoutReport'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import * as woovi from '../supabase/functions/_shared/woovi'
import * as wooviBilling from '../supabase/functions/_shared/wooviBilling'
import { loadEdgeFunction } from './edge-function'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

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
 * A database that answers every read with nothing and records every write. `billing_attempts` keeps
 * its rows by `attempt_key`, and a read by `attempt_key` answers the row written. `grantError` makes
 * the grant RPC fail, `attemptWriteError` every write to `billing_attempts`, `failureReadError` the
 * read of a `webhook-failed:` row, and `lookupError` the
 * user lookups (any read of `asaas_checkout_sessions` or `profiles`, and of `billing_attempts` by
 * anything but `attempt_key`). `lookupAt` narrows `lookupError` to one site (`asaas_checkout_sessions`,
 * `billing_attempts.<column>`, `profiles.<column>`), and `lookupCode` sets its code, or one per site.
 * `grantDelayMs` holds every grant RPC that long, and `failureReadDelayMs` the read of a
 * `webhook-failed:` row. A payment is granted once: the grant of a payment already granted answers
 * false, as the RPC does, and `landed` lists the payments granted. The options can change between
 * deliveries.
 */
function database(options: {
  grantError?: string; attemptWriteError?: string; failureReadError?: string; lookupError?: string
  lookupAt?: string; lookupCode?: string | Record<string, string>; grantDelayMs?: number; failureReadDelayMs?: number; failureWriteDelayMs?: number
} = {}) {
  const writes: { table: string; kind: string; row: Row }[] = []
  const rpcs: string[] = []
  const landed: string[] = []
  const rows = new Map<string, Row>()
  const query = (table: string): unknown => {
    const filters: Row = {}
    const proxy: unknown = new Proxy({}, {
      get: (_, key) => {
        if (key === 'then') return (done: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done, fail)
        if (key === 'eq') return (column: string, value: unknown) => { filters[column] = value; return proxy }
        if (key === 'maybeSingle' || key === 'single') return async () => {
          const byKey = table === 'billing_attempts' && 'attempt_key' in filters
          if (options.lookupError && !byKey && ['billing_attempts', 'profiles', 'asaas_checkout_sessions'].includes(table)) {
            const column = Object.keys(filters).find((name) => name !== 'provider')
            const site = table === 'asaas_checkout_sessions' ? table : `${table}.${column}`
            const code = typeof options.lookupCode === 'object' ? options.lookupCode[table] : options.lookupCode
            if (!options.lookupAt || options.lookupAt === site) return { data: null, error: { code: code ?? '57014', message: options.lookupError } }
          }
          if (byKey && options.failureReadDelayMs && String(filters.attempt_key).startsWith('webhook-failed:'))
            await new Promise((done) => setTimeout(done, options.failureReadDelayMs))
          if (byKey && options.failureReadError && String(filters.attempt_key).startsWith('webhook-failed:'))
            return { data: null, error: { code: '08006', message: options.failureReadError } }
          return { data: byKey ? rows.get(String(filters.attempt_key)) ?? null : null, error: null }
        }
        if (key === 'upsert' || key === 'insert') return async (row: Row) => {
          if (table === 'billing_attempts' && options.attemptWriteError) return { data: null, error: { code: '08006', message: options.attemptWriteError } }
          if (options.failureWriteDelayMs && String(row.attempt_key).startsWith('webhook-failed:'))
            await new Promise((done) => setTimeout(done, options.failureWriteDelayMs))
          writes.push({ table, kind: String(key), row })
          if (table === 'billing_attempts') rows.set(String(row.attempt_key), { ...rows.get(String(row.attempt_key)), ...row })
          return { data: null, error: null }
        }
        if (key === 'update') return (row: Row) => { writes.push({ table, kind: 'update', row }); return proxy }
        if (key === 'delete') return () => { writes.push({ table, kind: 'delete', row: {} }); return proxy }
        return () => proxy
      },
    })
    return proxy
  }
  const rpc = vi.fn(async (name: string, args?: Row) => {
    rpcs.push(name)
    if (name.startsWith('grant_') && options.grantDelayMs) await new Promise((done) => setTimeout(done, options.grantDelayMs))
    if (name === 'grant_asaas_payment' && options.grantError) return { data: null, error: { message: options.grantError } }
    if (name === 'grant_asaas_payment') {
      const payment = String(args?.p_payment_id)
      if (landed.includes(payment)) return { data: false, error: null }
      landed.push(payment)
    }
    return { data: name.startsWith('grant_') ? true : [], error: null }
  })
  const auth = { admin: { listUsers: async () => ({ error: { message: 'not allowed' } }) } }
  return {
    from: (table: string) => query(table), rpc, auth, writes, rpcs, landed, options,
    attempts: () => writes.filter((write) => write.table === 'billing_attempts').map((write) => write.row),
    /** The failure row of an event, as it stands. */
    failed: (eventId: string) => rows.get(`webhook-failed:${eventId}`),
  }
}
type Db = ReturnType<typeof database>

const supabase = (db: Db) => ({ 'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db } })
const realSupabase = { 'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseJs }

function admin(db: Db) {
  const call = loadEdgeFunction('asaas-admin-reconcile', {
    ...supabase(db),
    '../_shared/asaasCanceledCharges.ts': asaasCanceledCharges,
    '../_shared/errorLabel.ts': errorLabel,
    '../_shared/billing.ts': billing,
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/doubleCharge.ts': doubleCharge,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/railReplacementRetry.ts': railReplacementRetry,
    '../_shared/trialCheckoutRecovery.ts': trialCheckoutRecovery,
    '../_shared/trialRestart.ts': trialRestart,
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
  return webhookOn(supabase(db), ENV)
}

/** The webhook on a client of its own: `supabase(db)`, or the real supabase-js over `fetch`. */
function webhookOn(client: Record<string, unknown>, env: Record<string, string>) {
  const call = loadEdgeFunction('asaas-webhook', {
    '../_shared/errorLabel.ts': errorLabel,
    ...client,
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/billing.ts': billing,
    '../_shared/billingAudit.ts': billingAudit,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/membership.ts': membership,
    '../_shared/webhookSecret.ts': webhookSecret,
    '../_shared/referralBilling.ts': referralBilling,
  }, env)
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

  it('with apply, sends nothing when the webhook\'s event list is absent or not a list, so no subscription is dropped', async () => {
    for (const events of [undefined, null, 'PAYMENT_CONFIRMED', { 0: 'PAYMENT_CONFIRMED' }]) {
      const hook = ourHook()
      if (events === undefined) delete hook.events
      else hook.events = events
      const provider = asaas([hook])
      const { report } = await queue(provider, true)
      expect(provider.writes(), String(events)).toEqual([])
      expect(report.applied, String(events)).toEqual({ result: 'refused', reason: 'webhook-events-unread', confirmed: false })
    }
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

  it('fails a grant while the event is young, so Asaas retries it, counting each failure on the event\'s row', async () => {
    const { error } = quiet()
    const db = database({ grantError: 'could not serialize access' })
    for (const [index, age] of [0, 30 * 60_000, 119 * 60_000].entries()) {
      const response = await webhook(db)(confirmed(brasilia(Date.now() - age)))
      expect([response.status, await response.text()], String(age)).toEqual([500, 'db error'])
      expect(db.failed('evt_confirmed_1')?.context, String(age)).toMatchObject({ failures: index + 1 })
    }
    expect(logged(error)).toContain('[asaas-webhook] grant failed; Asaas will retry')
  })

  it('fails an old event at its first failure too, and grants it when Asaas sends it again', async () => {
    const { error } = quiet()
    const db = database({ grantError: 'could not serialize access' })
    const event = confirmed(brasilia(Date.now() - 3 * 24 * 3_600_000))
    const first = await webhook(db)(event)
    expect([first.status, await first.text()]).toEqual([500, 'db error'])
    expect(db.failed('evt_confirmed_1')).toMatchObject({ status: 'error', context: expect.objectContaining({ failures: 1 }) })
    expect(logged(error)).not.toContain('recorded and answered')

    delete db.options.grantError
    const again = await webhook(db)(event)
    expect([again.status, await again.text()]).toEqual([200, 'ok'])
    expect(db.rpcs.filter((name) => name === 'grant_asaas_payment')).toHaveLength(2)
    // The row of a failure that was retried and granted is not one of the answered ones the deploy
    // notes send to a person: granting it by hand would give a second month.
    expect(db.failed('evt_confirmed_1')?.context).not.toHaveProperty('answered_at')
  })

  it('answers an event past the retry window at its 3rd failure, with the failure on its own row, so the queue goes on', async () => {
    const { error } = quiet()
    // Asaas' first retries come 30 s and 1 min after a failure.
    const deliveredAt = [0, 30_000, 90_000].map((delay) => new Date(NOW.getTime() + delay).toISOString())
    for (const dateCreated of [brasilia(NOW.getTime() - 121 * 60_000), '2026-03-01T10:00:00Z', undefined, 'not a date']) {
      const db = database({ grantError: 'could not serialize access' })
      const answers: unknown[] = []
      const contexts: unknown[] = []
      for (const at of deliveredAt) {
        vi.setSystemTime(new Date(at))
        const response = await webhook(db)(confirmed(dateCreated))
        answers.push([response.status, await response.text()])
        contexts.push({ ...db.failed('evt_confirmed_1')?.context as Row })
      }
      expect(answers, String(dateCreated)).toEqual([[500, 'db error'], [500, 'db error'], [200, 'recorded: grant failed']])
      // The first failure's time stays; the last one moves; only the answered failure is marked.
      expect(contexts, String(dateCreated)).toEqual(deliveredAt.map((at, index) => expect.objectContaining({
        failures: index + 1, first_failed_at: deliveredAt[0], last_failed_at: at,
      })))
      expect(contexts.slice(0, 2).map((context) => Object.hasOwn(context as Row, 'answered_at')), String(dateCreated)).toEqual([false, false])
      const row = db.failed('evt_confirmed_1')
      expect(row, String(dateCreated)).toMatchObject({
        attempt_key: 'webhook-failed:evt_confirmed_1', status: 'error', event_id: 'evt_confirmed_1', event_type: 'PAYMENT_CONFIRMED',
        error: expect.stringContaining('could not serialize access'),
        context: expect.objectContaining({ failures: 3, payment_id: 'pay_1', user_id: USER, first_failed_at: deliveredAt[0], answered_at: deliveredAt[2] }),
      })
      // The ids stay out of the row's columns: the user and plan lookups read the newest row of a payment.
      for (const column of ['payment_id', 'user_id', 'checkout_id', 'subscription_id', 'customer_id', 'plan'])
        expect(row, `${String(dateCreated)} ${column}`).not.toHaveProperty(column)
    }
    expect(logged(error)).toContain('[asaas-webhook] grant failed past the retry window; recorded and answered, needs reconcile')
  })

  it('fails the event when its failure row cannot be read or written, however old it is and however often it failed', async () => {
    const { error } = quiet()
    for (const broken of [{ attemptWriteError: 'connection terminated' }, { failureReadError: 'connection terminated' }]) {
      const db = database({ grantError: 'could not serialize access', ...broken })
      for (let delivery = 0; delivery < 4; delivery++) {
        const response = await webhook(db)(confirmed(brasilia(Date.now() - 3 * 24 * 3_600_000)))
        expect([response.status, await response.text()], `${Object.keys(broken)[0]} ${delivery}`).toEqual([500, 'db error'])
      }
      expect(db.failed('evt_confirmed_1'), Object.keys(broken)[0]).toBeUndefined()
    }
    expect(logged(error)).toContain('[asaas-webhook] grant failed and its failure row was not written; Asaas will retry')
    expect(logged(error)).not.toContain('recorded and answered')
  })

  it('logs a failed grant by the error\'s name only, never its message, the database\'s text or the event\'s ids', async () => {
    const { error } = quiet()
    // A young event (will retry), an old one at its 3rd failure (answered), and a failure row that cannot be written.
    const young = database({ grantError: 'private name violates check constraint' })
    await webhook(young)(confirmed(brasilia(Date.now())))
    const old = database({ grantError: 'private name violates check constraint' })
    for (const delay of [0, 30_000, 90_000]) {
      vi.setSystemTime(new Date(NOW.getTime() + delay))
      await webhook(old)(confirmed(brasilia(NOW.getTime() - 3 * 24 * 3_600_000)))
    }
    await webhook(database({ grantError: 'private name violates check constraint', attemptWriteError: 'private name connection terminated' }))(confirmed(brasilia(Date.now())))
    const lines = logged(error).split('\n').filter((entry) => entry.includes('grant failed'))
    expect(lines.map((line) => line.slice(0, line.indexOf(' {')))).toEqual([
      '[asaas-webhook] grant failed; Asaas will retry',
      '[asaas-webhook] grant failed; Asaas will retry',
      '[asaas-webhook] grant failed; Asaas will retry',
      '[asaas-webhook] grant failed past the retry window; recorded and answered, needs reconcile',
      '[asaas-webhook] grant failed and its failure row was not written; Asaas will retry',
    ])
    for (const line of lines) {
      expect(line).toContain('"event":"PAYMENT_CONFIRMED","eventId":"evt_confirmed_1","reason":"Error"')
      for (const leak of ['violates', 'connection terminated', 'pay_1', 'cus_1', USER, ...SECRETS]) expect(line, leak).not.toContain(leak)
    }
    expect(lines[4]).toContain('"write":"Error","code":"08006"')
    // The row keeps the message, for the person who reconciles it.
    expect(old.failed('evt_confirmed_1')?.error).toContain('private name violates check constraint')
  })

  it('logs the Postgres code of a failure row that cannot be read or written, and none of the database\'s text', async () => {
    const { error } = quiet()
    for (const broken of [{ attemptWriteError: 'private name connection terminated' }, { failureReadError: 'private name connection terminated' }]) {
      error.mockClear()
      await webhook(database({ grantError: 'could not serialize access', ...broken }))(confirmed(brasilia(Date.now())))
      const line = logged(error).split('\n').find((entry) => entry.includes('failure row was not written'))
      expect(line, Object.keys(broken)[0]).toContain('"write":"Error","code":"08006"')
      for (const leak of ['private name', 'connection terminated', 'billing-attempt-write-failed', 'webhook-failure-read-failed'])
        expect(line, `${Object.keys(broken)[0]} ${leak}`).not.toContain(leak)
    }
    // A write that fails for another reason (the deadline) logs no code.
    expect(logged(error)).not.toMatch(/"code":"(?![0-9A-Z]{5}"|unknown")/)
  })

  it('logs the lookups that fail by error name only, and a payment or checkout with no user by its ids, status and billing type', async () => {
    const { warn } = quiet()
    const warned = () => warn.mock.calls.map((args) => args.map(String).join(' '))
    vi.stubGlobal('fetch', asaas([]).fetchImpl)
    const leaks = ['private name', 'private description', 'cus_1', 'asaas-payment-list-http', 'billing-user-lookup-failed', '57014', ...SECRETS]

    // No user: the payment is named by its id, status and billing type, never by its customer or description.
    await webhook(database())(confirmed(brasilia(Date.now()), { externalReference: undefined, description: 'private description' }))
    expect(warned().filter((line) => line.startsWith('[asaas-webhook] no user for payment'))).toEqual([
      '[asaas-webhook] no user for payment {"event":"PAYMENT_CONFIRMED","eventId":"evt_confirmed_1","paymentId":"pay_1","status":"CONFIRMED","billingType":"CREDIT_CARD"}',
    ])

    // A user lookup that fails.
    await webhook(database({ lookupError: 'private name statement timeout' }))(confirmed(brasilia(Date.now()), { externalReference: undefined }))
    // Asaas' payment list answers an error, for a subscription payment and for a paid checkout.
    await webhook(database())(confirmed(brasilia(Date.now()), { subscription: 'sub_1' }))
    await webhook(database())({
      id: 'evt_checkout_4', event: 'CHECKOUT_PAID', dateCreated: brasilia(Date.now()),
      checkout: { id: 'chk_4', customer: 'cus_1', status: 'PAID', customerData: { name: 'private name', email: 'owner@example.invalid' } },
    })
    expect(warned()).toContain('[asaas-webhook] no user for checkout {"event":"CHECKOUT_PAID","eventId":"evt_checkout_4","checkoutId":"chk_4","status":"PAID"}')
    for (const line of [
      '[asaas-webhook] billing user lookup failed Error',
      '[asaas-webhook] initial payment lookup failed; granting confirmed payment Error',
      '[asaas-webhook] checkout payment list failed Error',
    ]) expect(warned()).toContain(line)
    for (const line of warned().filter((entry) => entry.startsWith('[asaas-webhook]')))
      for (const leak of leaks) expect(line, leak).not.toContain(leak)
  })

  it('logs no error\'s text and no whole payment anywhere in asaas-webhook', () => {
    const source = readFileSync(new URL('../supabase/functions/asaas-webhook/index.ts', import.meta.url), 'utf8')
    const logs = source.match(/console\.(?:log|warn|error)\([\s\S]*?\)\)?\n/g) ?? []
    expect(logs.length).toBeGreaterThan(10)
    for (const call of logs) {
      expect(call).not.toMatch(/String\((?:e|error|err|writeError)\)/)
      expect(call).not.toMatch(/JSON\.stringify\((?:p|c|payment|checkout|body|error|e)\)/)
      expect(call).not.toMatch(/\.message\b/)
    }
  })

  it('fails an old event when only the write of its 3rd failure fails', async () => {
    quiet()
    const db = database({ grantError: 'could not serialize access' })
    const old = confirmed(brasilia(Date.now() - 3 * 24 * 3_600_000))
    const answers: unknown[] = []
    for (let delivery = 0; delivery < 3; delivery++) {
      if (delivery === 2) db.options.attemptWriteError = 'connection terminated'
      const response = await webhook(db)(old)
      answers.push([response.status, await response.text()])
    }
    expect(answers).toEqual([[500, 'db error'], [500, 'db error'], [500, 'db error']])
    // The row stands as the 2nd failure left it: nothing says this event was answered.
    expect(db.failed('evt_confirmed_1')?.context).toMatchObject({ failures: 2 })
    expect(db.failed('evt_confirmed_1')?.context).not.toHaveProperty('answered_at')
  })

  it('fails a paid event whose user lookup fails, instead of answering it "no user"', async () => {
    const { error } = quiet()
    vi.stubGlobal('fetch', asaas([]).fetchImpl)
    const payment = confirmed(brasilia(Date.now() - 3 * 24 * 3_600_000), { externalReference: undefined })
    const checkout = { id: 'evt_checkout_2', event: 'CHECKOUT_PAID', dateCreated: brasilia(Date.now()), checkout: { id: 'chk_2', customer: 'cus_1', status: 'PAID' } }
    for (const [name, event] of [['payment', payment], ['checkout', checkout]] as const) {
      const db = database({ lookupError: 'canceling statement due to statement timeout' })
      const response = await webhook(db)(event)
      expect([response.status, await response.text()], name).toEqual([500, 'db error'])
      expect(db.failed(event.id)?.error, name).toContain('billing-user-lookup-failed')
      expect(db.rpcs.filter((rpc) => rpc.startsWith('grant_')), name).toEqual([])
    }
    expect(logged(error)).toContain('[asaas-webhook] grant failed; Asaas will retry')

    // A lookup that worked and found no one is still "no user".
    const db = database()
    const response = await webhook(db)(payment)
    expect([response.status, await response.text()]).toEqual([200, 'no user'])
  })

  it('fails a paid event when any one of its user lookups fails, the others finding no one', async () => {
    quiet()
    vi.stubGlobal('fetch', asaas([]).fetchImpl)
    const payment = confirmed(brasilia(Date.now()), { externalReference: undefined, checkoutSession: 'chk_1', subscription: 'sub_1', customer: 'cus_1' })
    for (const site of [
      'asaas_checkout_sessions',
      'billing_attempts.checkout_id', 'billing_attempts.subscription_id', 'billing_attempts.customer_id',
      'profiles.asaas_checkout_id', 'profiles.asaas_subscription_id', 'profiles.asaas_customer_id',
    ]) {
      const db = database({ lookupError: 'canceling statement due to statement timeout', lookupAt: site })
      const response = await webhook(db)(payment)
      expect([response.status, await response.text()], site).toEqual([500, 'db error'])
      expect(db.failed('evt_confirmed_1')?.error, site).toContain(`billing-user-lookup-failed:${site}:57014`)
      expect(db.rpcs.filter((rpc) => rpc.startsWith('grant_')), site).toEqual([])
    }
  })

  it('still reads a missing table or column as no user when the lookup is strict', async () => {
    quiet()
    vi.stubGlobal('fetch', asaas([]).fetchImpl)
    const payment = confirmed(brasilia(Date.now()), { externalReference: undefined, checkoutSession: 'chk_1', subscription: 'sub_1', customer: 'cus_1' })
    const checkout = { id: 'evt_checkout_3', event: 'CHECKOUT_PAID', dateCreated: brasilia(Date.now()), checkout: { id: 'chk_3', customer: 'cus_1', status: 'PAID' } }
    for (const [name, event] of [['payment', payment], ['checkout', checkout]] as const) {
      const db = database({
        lookupError: 'relation or column does not exist',
        lookupCode: { asaas_checkout_sessions: '42P01', billing_attempts: '42P01', profiles: '42703' },
      })
      const response = await webhook(db)(event)
      expect([response.status, await response.text()], name).toEqual([200, 'no user'])
      expect(db.failed(event.id), name).toBeUndefined()
    }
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

  it('answers within Asaas\' 10 s when the database answers 503 to its reads, or does not answer at all', { timeout: 20_000 }, async () => {
    vi.useRealTimers()
    const { error } = quiet()
    // The real supabase-js retries a read answered 503 after 1, 2 and 4 s: the reads of one event
    // once took about 42 s. A database that does not answer would hold the delivery for good.
    const calls: { host: string; method: string; path: string }[] = []
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      calls.push({ host: url.hostname, method: request.method, path: url.pathname })
      if (url.hostname === 'silent.example.invalid') {
        const signal = init?.signal ?? request.signal
        return await new Promise<Response>((_, reject) => {
          if (signal.aborted) return reject(signal.reason)
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      }
      if (request.method === 'GET') return Response.json({ message: 'schema cache not loaded' }, { status: 503 })
      return Response.json(url.pathname.startsWith('/rest/v1/rpc/grant_') ? true : null, { status: 200 })
    }) as typeof fetch)
    const answers = await Promise.all(['down', 'silent'].map(async (host) => {
      const started = Date.now()
      const response = await webhookOn(realSupabase, { ...ENV, SUPABASE_URL: `https://${host}.example.invalid` })(confirmed(brasilia(Date.now())))
      return { host, status: response.status, ms: Date.now() - started }
    }))
    for (const answer of answers) {
      expect(answer.status, answer.host).toBe(500)
      expect(answer.ms, answer.host).toBeLessThan(9_000)
    }
    // The reads did reach each database, and nothing was granted without the user.
    expect(new Set(calls.filter((call) => call.method === 'GET').map((call) => call.host))).toEqual(new Set(['down.example.invalid', 'silent.example.invalid']))
    expect(calls.filter((call) => call.path.startsWith('/rest/v1/rpc/grant_'))).toEqual([])
    expect(logged(error)).not.toContain('recorded and answered')
  })

  it('starts no database request after the 500, when the database answered 503 until the deadline', { timeout: 30_000 }, async () => {
    vi.useRealTimers()
    quiet()
    // supabase-js retries a read answered 503 after 1, 2 and 4 s. Without the deadline on its client,
    // the delivery would go on after its 500 (the reads, then the grant), racing the redelivery.
    const calls: { at: number; method: string; path: string }[] = []
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      calls.push({ at: Date.now(), method: request.method, path: url.pathname })
      if (request.method === 'GET') return Response.json({ message: 'schema cache not loaded' }, { status: 503 })
      return Response.json(url.pathname.startsWith('/rest/v1/rpc/grant_') ? true : null, { status: 200 })
    }) as typeof fetch)
    const response = await webhookOn(realSupabase, ENV)(confirmed(brasilia(Date.now())))
    const answeredAt = Date.now()
    expect([response.status, await response.text()]).toEqual([500, 'out of time'])
    expect(calls.length).toBeGreaterThan(0)
    await new Promise((done) => setTimeout(done, 6_000))
    expect(calls.filter((call) => call.at >= answeredAt)).toEqual([])
  })

  it('writes the answered_at marker of a 200 picked near the deadline, and nothing else after the answer', async () => {
    const { error } = quiet()
    // The clock is fake (Date only): the failure write moves it to 100 ms before the deadline, and
    // the database's own time limits stay real. The marker write then takes 500 ms.
    const started = Date.now()
    const calls: { at: number; method: string; path: string; marker: boolean }[] = []
    let markerLanded = 0
    const held = (ms: number, signal?: AbortSignal | null) => new Promise<void>((done, fail) => {
      if (signal?.aborted) return fail(signal.reason)
      const timer = setTimeout(done, ms)
      signal?.addEventListener('abort', () => { clearTimeout(timer); fail(signal.reason) }, { once: true })
    })
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const body = request.method === 'POST' ? await request.text() : ''
      const marker = body.includes('"answered_at"')
      calls.push({ at: Date.now(), method: request.method, path: url.pathname, marker })
      if (url.pathname === '/rest/v1/rpc/grant_asaas_payment')
        return Response.json({ code: '40001', message: 'could not serialize access' }, { status: 400 })
      if (request.method === 'GET') {
        // The event failed twice before: its 3rd failure answers it.
        const failedTwice = url.searchParams.get('attempt_key') === 'eq.webhook-failed:evt_confirmed_1'
        return Response.json(failedTwice ? [{ context: { failures: 2, first_failed_at: new Date(started - 60_000).toISOString() } }] : [])
      }
      if (url.pathname === '/rest/v1/billing_attempts' && body.includes('webhook-failed:')) {
        if (marker) {
          await held(500, init?.signal)
          markerLanded = Date.now()
        } else vi.setSystemTime(started + 7_900)
      }
      return new Response(null, { status: 201 })
    }) as typeof fetch)
    const response = await webhookOn(realSupabase, ENV)(confirmed(brasilia(started - 3 * 24 * 3_600_000)))
    const answeredAt = Date.now()
    expect([response.status, await response.text()]).toEqual([200, 'recorded: grant failed'])
    await vi.waitFor(() => expect(markerLanded).toBeGreaterThan(0), { timeout: 3_000 })
    expect(logged(error)).not.toContain('marker write failed')
    // The marker is the only request sent from the answer on, and it landed after the answer.
    expect(calls.filter((call) => call.at >= answeredAt)).toEqual([{ at: expect.any(Number), method: 'POST', path: '/rest/v1/billing_attempts', marker: true }])
  })

  it('logs why the answered_at marker write failed, by error name only', async () => {
    const { error } = quiet()
    const started = Date.now()
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const body = request.method === 'POST' ? await request.text() : ''
      if (url.pathname === '/rest/v1/rpc/grant_asaas_payment')
        return Response.json({ code: '40001', message: 'could not serialize access' }, { status: 400 })
      if (request.method === 'GET') {
        // The event failed twice before: its 3rd failure answers it.
        const failedTwice = url.searchParams.get('attempt_key') === 'eq.webhook-failed:evt_confirmed_1'
        return Response.json(failedTwice ? [{ context: { failures: 2, first_failed_at: new Date(started - 60_000).toISOString() } }] : [])
      }
      if (body.includes('"answered_at"'))
        return Response.json({ code: '23514', message: 'private name violates check constraint' }, { status: 400 })
      return new Response(null, { status: 201 })
    }) as typeof fetch)
    const response = await webhookOn(realSupabase, ENV)(confirmed(brasilia(started - 3 * 24 * 3_600_000)))
    expect([response.status, await response.text()]).toEqual([200, 'recorded: grant failed'])
    await vi.waitFor(() => expect(logged(error)).toContain('marker write failed'), { timeout: 3_000 })
    const line = logged(error).split('\n').find((entry) => entry.includes('marker write failed'))
    expect(line).toContain('"eventId":"evt_confirmed_1"')
    expect(line).toContain('"reason":"Error"')
    // The name of the error, never its message nor what the database said.
    expect(line).not.toContain('billing-attempt-write-failed')
    expect(line).not.toContain('23514')
    for (const secret of SECRETS) expect(line).not.toContain(secret)
  })

  it('logs a timeout when the answered_at marker write does not end in its time, and the 200 does not wait for it', async () => {
    const { error } = quiet()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW)
    const started = Date.now()
    let markers = 0
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const body = request.method === 'POST' ? await request.text() : ''
      if (url.pathname === '/rest/v1/rpc/grant_asaas_payment')
        return Response.json({ code: '40001', message: 'could not serialize access' }, { status: 400 })
      if (request.method === 'GET') {
        // The event failed twice before: its 3rd failure answers it.
        const failedTwice = url.searchParams.get('attempt_key') === 'eq.webhook-failed:evt_confirmed_1'
        return Response.json(failedTwice ? [{ context: { failures: 2, first_failed_at: new Date(started - 60_000).toISOString() } }] : [])
      }
      if (body.includes('"answered_at"')) {
        markers++
        // Hangs for good, deaf to its abort signal.
        return await new Promise<Response>(() => {})
      }
      return new Response(null, { status: 201 })
    }) as typeof fetch)
    // No fake time passes before the answer: a 200 that waited for the marker would never come.
    const response = await webhookOn(realSupabase, ENV)(confirmed(brasilia(started - 3 * 24 * 3_600_000)))
    expect([response.status, await response.text()]).toEqual([200, 'recorded: grant failed'])
    await vi.waitFor(() => expect(markers).toBe(1))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(logged(error)).not.toContain('marker write failed')
    await vi.advanceTimersByTimeAsync(1_500)
    const line = logged(error).split('\n').find((entry) => entry.includes('marker write failed'))
    expect(line).toContain('{"event":"PAYMENT_CONFIRMED","eventId":"evt_confirmed_1","reason":"timeout"}')
    expect(markers).toBe(1)
  })

  it('rejects a late result even if it arrives before the timer callback', async () => {
    const deadline = Date.now() + 8_000
    const work = Promise.resolve().then(() => {
      vi.setSystemTime(deadline)
      return new Response('ok')
    })
    const late = vi.fn(() => new Response('out of time', { status: 500 }))
    expect((await asaasWebhookQueue.answerBy(work, deadline, late)).status).toBe(500)
    expect(late).toHaveBeenCalledOnce()
  })

  it('answers 500 when the grant outlasts the deadline, and the event sent again grants once', async () => {
    const { error } = quiet()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW)
    const db = database({ grantDelayMs: 9_000 })
    const event = confirmed(brasilia(Date.now()))
    const pending = webhook(db)(event)
    await vi.advanceTimersByTimeAsync(8_000)
    const first = await pending
    expect([first.status, await first.text()]).toEqual([500, 'out of time'])
    expect(logged(error)).toContain('[asaas-webhook] out of time; answered 500, so Asaas will retry')
    // The grant that was already on its way lands after the answer.
    expect(db.landed).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(db.landed).toEqual(['pay_1'])
    expect(db.failed('evt_confirmed_1')).toBeUndefined()

    // Asaas sends it again: the payment is found granted, so access is given once.
    delete db.options.grantDelayMs
    const again = await webhook(db)(event)
    expect([again.status, await again.text()]).toEqual([200, 'ok'])
    expect(db.rpcs.filter((name) => name === 'grant_asaas_payment')).toHaveLength(2)
    expect(db.landed).toEqual(['pay_1'])
  })

  it('does not mark a failure answered when its write lands after the 500', async () => {
    quiet()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW)
    const db = database({ grantError: 'could not serialize access' })
    const old = confirmed(brasilia(Date.now() - 3 * 24 * 3_600_000))
    for (let i = 0; i < 2; i++) expect((await webhook(db)(old)).status).toBe(500)
    db.options.failureWriteDelayMs = 9_000
    const pending = webhook(db)(old)
    await vi.advanceTimersByTimeAsync(8_000)
    expect((await pending).status).toBe(500)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(db.failed('evt_confirmed_1')?.context).toMatchObject({ failures: 3 })
    expect(db.failed('evt_confirmed_1')?.context).not.toHaveProperty('answered_at')
  })

  it('never counts or marks answered a failure that came after the answer went out of time', async () => {
    quiet()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW)
    const db = database({ grantError: 'could not serialize access' })
    const old = confirmed(brasilia(Date.now() - 3 * 24 * 3_600_000))
    for (let delivery = 0; delivery < 2; delivery++) {
      const response = await webhook(db)(old)
      expect([response.status, await response.text()]).toEqual([500, 'db error'])
    }
    // The 3rd failure would answer it, but its row is read after the deadline: Asaas gets a 500.
    db.options.failureReadDelayMs = 9_000
    const pending = webhook(db)(old)
    await vi.advanceTimersByTimeAsync(8_000)
    const third = await pending
    expect([third.status, await third.text()]).toEqual([500, 'out of time'])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(db.failed('evt_confirmed_1')?.context).toMatchObject({ failures: 2 })
    expect(db.failed('evt_confirmed_1')?.context).not.toHaveProperty('answered_at')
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

  it('answers a failed event only past the window and after 3 failures, counted from its deliveries, not its age', () => {
    const answered = asaasWebhookQueue.asaasWebhookFailureAnswered
    const old = brasilia(NOW.getTime() - 3 * 24 * 3_600_000)
    expect([1, 2, 3, 4].map((failures) => answered(old, failures, NOW.getTime()))).toEqual([false, false, true, true])
    expect(answered(undefined, 2, NOW.getTime())).toBe(false)
    expect(answered(undefined, 3, NOW.getTime())).toBe(true)
    expect(answered(brasilia(NOW.getTime() - 119 * 60_000), 8, NOW.getTime())).toBe(false)
    expect(answered(brasilia(NOW.getTime() - 121 * 60_000), 8, NOW.getTime())).toBe(true)
  })
})
