// `trialCheckouts` of asaas-admin-reconcile: what Asaas holds for the trial checkouts. It must tell
// which field leads from a subscription to the checkout that opened it, change nothing anywhere and
// return nothing that names anyone. Asaas and the database are fakes; the function is the real one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasCanceledCharges from '../supabase/functions/_shared/asaasCanceledCharges'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'
import * as billing from '../supabase/functions/_shared/billing'
import * as doubleCharge from '../supabase/functions/_shared/doubleCharge'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as trialCheckoutRecovery from '../supabase/functions/_shared/trialCheckoutRecovery'
import * as trialRestart from '../supabase/functions/_shared/trialRestart'
import * as trialCheckoutReport from '../supabase/functions/_shared/trialCheckoutReport'
import type { TrialCheckoutReport } from '../supabase/functions/_shared/trialCheckoutReport'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import { loadEdgeFunction } from './edge-function'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'

type Row = Record<string, unknown>

const SINCE = '2026-03-02'
const CREATED = '2026-03-03'
const FIRST_DUE = '2026-03-10'
const ENV = { SUPABASE_URL: 'https://project.example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'service-test', ASAAS_API_KEY: 'asaas-test' }
const account = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** The tables this read asks for, answered as PostgREST does: filters, order and at most 1000 rows. */
function database(tables: Record<string, Row[]>) {
  const writes: string[] = []
  const selects: string[] = []
  const write = (kind: string) => () => { writes.push(kind); throw new Error(`unexpected ${kind}`) }
  const from = (name: string) => ({
    insert: write('insert'), update: write('update'), upsert: write('upsert'), delete: write('delete'),
    select: () => {
      selects.push(name)
      let rows = [...tables[name] ?? []]
      const query = {
        eq: (column: string, value: unknown) => { rows = rows.filter((row) => row[column] === value); return query },
        gte: (column: string, value: string) => { rows = rows.filter((row) => Date.parse(String(row[column])) >= Date.parse(value)); return query },
        order: (column: string) => { rows.sort((a, b) => String(a[column]).localeCompare(String(b[column]))); return query },
        range: (first: number, last: number) => { rows = rows.slice(first, Math.min(last + 1, first + 1000)); return query },
        then: (done: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(done),
      }
      return query
    },
  })
  return { from, rpc: write('rpc'), writes, selects }
}

function checkout(id: string, user: number, fields: Row = {}, trial = true): Row {
  return {
    provider: 'asaas', attempt_key: `checkout:${id}`, checkout_id: id, user_id: account(user), status: 'started', event_type: null,
    created_at: `${CREATED}T15:00:00.000Z`,
    context: trial ? { trial: { days: 7, firstDue: FIRST_DUE }, trialSweep: 'no-payment' } : {}, ...fields,
  }
}

/** Asaas: three lists, paged by `offset` and `limit`. `down` answers a status instead of a list. */
function asaas(lists: { subscriptions?: Row[]; payments?: Row[]; webhooks?: Row[] }, down: Record<string, number> = {}) {
  const calls: { method: string; path: string; query: URLSearchParams }[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const name = url.pathname.replace('/v3/', '') as keyof typeof lists
    calls.push({ method: request.method, path: url.pathname, query: url.searchParams })
    if (url.origin !== 'https://api.asaas.com' || request.method !== 'GET') return Response.json({}, { status: 599 })
    if (down[name]) return Response.json({ errors: [{ description: 'private text of Asaas' }] }, { status: down[name] })
    const offset = Number(url.searchParams.get('offset'))
    const limit = Number(url.searchParams.get('limit'))
    const all = lists[name] ?? []
    return Response.json({ data: all.slice(offset, offset + limit), hasMore: offset + limit < all.length })
  }) as typeof fetch
  return { calls, fetchImpl }
}

const subscription = (id: string, fields: Row = {}): Row => ({
  id, customer: `cus_${id}`, dateCreated: CREATED, nextDueDate: '2026-04-10', status: 'ACTIVE', deleted: false, billingType: 'CREDIT_CARD',
  creditCard: { creditCardNumber: '8829', creditCardToken: 'card-token-private' }, description: 'private description', ...fields,
})
const charge = (id: string, subscriptionId: string | undefined, fields: Row = {}): Row => ({
  id, subscription: subscriptionId, customer: `cus_${subscriptionId}`, dateCreated: CREATED, dueDate: FIRST_DUE, status: 'PENDING', deleted: false,
  billingType: 'CREDIT_CARD', invoiceUrl: 'https://www.asaas.com/i/private', ...fields,
})
const webhook = (fields: Row = {}): Row => ({
  id: 'hook-private', name: 'private hook', url: 'https://project.example.invalid/functions/v1/asaas-webhook?token=private', email: 'owner@example.invalid',
  enabled: true, interrupted: false, penalizedRequestsCount: 0, events: ['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED'], ...fields,
})

function edge(world: ReturnType<typeof database>) {
  const call = loadEdgeFunction('asaas-admin-reconcile', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': {
      createClient: () => ({ from: world.from, rpc: world.rpc, auth: { admin: { listUsers: async () => ({ error: { message: 'not allowed' } }) } } }),
    },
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
  return (body: Row, token = 'service-test') => call(new Request('https://functions.example.invalid/asaas-admin-reconcile', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }))
}

async function read(tables: Record<string, Row[]>, provider: ReturnType<typeof asaas>, body: Row = {}) {
  const world = database(tables)
  vi.stubGlobal('fetch', provider.fetchImpl)
  const response = await edge(world)({ trialCheckouts: true, since: SINCE, ...body })
  expect(response.status).toBe(200)
  return { world, report: await response.json() as TrialCheckoutReport }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-03-05T12:00:00Z'))
  // `railDepsFromEnv` reads the key from the global `Deno`.
  vi.stubGlobal('Deno', { env: { get: (key: string) => (ENV as Record<string, string>)[key] } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('asaas-admin-reconcile: trialCheckouts', () => {
  it('tells which field leads each subscription back to its trial checkout, and which ones got no trial', async () => {
    const provider = asaas({
      subscriptions: [
        // The field only on the subscription, only on the charge, only the account, and nothing at all.
        subscription('sub_by_subscription', { checkoutSession: 'chk_a' }),
        subscription('sub_by_charge'),
        subscription('sub_by_account', { externalReference: account(3) }),
        subscription('sub_by_nothing'),
        // Created with no charge yet, and one whose trial started.
        subscription('sub_no_charge', { checkoutSession: 'chk_d', nextDueDate: FIRST_DUE }),
        subscription('sub_started', { checkoutSession: 'chk_e' }),
        // A checkout that charged at once, and a subscription older than the day asked for.
        subscription('sub_paid', { checkoutSession: 'chk_paid' }),
        subscription('sub_old', { checkoutSession: 'chk_old', dateCreated: '2026-01-10' }),
      ],
      payments: [
        charge('pay_a', 'sub_by_subscription'),
        charge('pay_b', 'sub_by_charge', { checkoutSession: 'chk_b', status: 'OVERDUE' }),
        charge('pay_c', 'sub_by_account'),
        charge('pay_n', 'sub_by_nothing'),
        charge('pay_e', 'sub_started', { checkoutSession: 'chk_e' }),
        charge('pay_p', 'sub_paid', { checkoutSession: 'chk_paid', status: 'CONFIRMED', dueDate: CREATED }),
        charge('pay_alone', undefined, { checkoutSession: 'chk_f' }),
      ],
      webhooks: [webhook()],
    })
    const { report } = await read({
      billing_attempts: [
        checkout('chk_a', 1), checkout('chk_b', 2), checkout('chk_c', 3, { status: 'canceled' }), checkout('chk_d', 4),
        checkout('chk_e', 5, { context: { trial: { days: 7, firstDue: FIRST_DUE }, trialSweep: 'done' } }), checkout('chk_f', 6),
        checkout('chk_paid', 7, { status: 'approved' }, false),
      ],
      membership_trials: [{ provider: 'asaas', subscription_id: 'sub_started', started_at: `${CREATED}T15:05:00.000Z` }],
    }, provider)

    expect(report).toMatchObject({
      trialCheckouts: true, since: SINCE, complete: true, notRead: {},
      recorded: {
        trialCheckouts: 6, trialCheckoutAccounts: 6, byStatus: { canceled: 1, started: 5 }, bySweep: { done: 1, 'no-payment': 5 },
        otherCheckouts: 1, trialsStarted: 1,
      },
      charges: { created: 7, withCheckoutSession: 4, ofTrialCheckouts: 3, ofTrialCheckoutsWithoutSubscription: 1 },
    })
    expect(report.subscriptions!.trialCheckout).toEqual({
      subscriptions: 5, deleted: 0, withCheckoutSession: 3, withExternalReference: 1,
      linkedBy: { subscriptionCheckout: 3, chargeCheckout: 2, externalReference: 1 },
      withCharge: 4, withOpenCharge: 4, withCheckoutSessionOnCharge: 2, firstChargedLikeATrial: 5,
      trial: { started: 1, refused: 0, unexpected: 0, none: 4 }, openChargeWithoutTrial: 3, openChargeWithTrialRefused: 0,
    })
    expect(report.subscriptions!.otherCheckout).toMatchObject({ subscriptions: 1, linkedBy: { subscriptionCheckout: 1, chargeCheckout: 1 }, firstChargedLikeATrial: 0 })
    expect(report.subscriptions!.noCheckout).toMatchObject({ subscriptions: 1, firstChargedLikeATrial: 1, openChargeWithoutTrial: 1 })
    expect(report.listed.map((row) => [row.linkedBy.join('+'), row.charges, row.openCharges, row.firstChargeInDays, row.trial])).toEqual([
      ['subscriptionCheckout', 1, 1, 7, 'none'],
      ['chargeCheckout', 1, 1, 7, 'none'],
      ['externalReference', 1, 1, 7, 'none'],
      ['', 1, 1, 7, 'none'],
      ['subscriptionCheckout', 0, 0, 7, 'none'],
      ['subscriptionCheckout+chargeCheckout', 1, 1, 7, 'started'],
    ])
  })

  it('reads only, and returns nothing that names anyone', async () => {
    const provider = asaas({
      subscriptions: [subscription('sub_a', { checkoutSession: 'chk_a', externalReference: account(1) })],
      payments: [charge('pay_a', 'sub_a', { checkoutSession: 'chk_a' })],
      webhooks: [webhook({ events: ['PAYMENT_RECEIVED', 'free text owner@example.invalid'] })],
    })
    const tables = { billing_attempts: [checkout('chk_a', 1)], membership_trials: [] }
    const before = JSON.stringify(tables)
    const { world, report } = await read(tables, provider)
    expect(world.writes).toEqual([])
    expect(JSON.stringify(tables)).toBe(before)
    expect(provider.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /v3/webhooks', 'GET /v3/subscriptions', 'GET /v3/payments'])
    expect(provider.calls[2].query.get('dateCreated[ge]')).toBe(SINCE)

    const answer = JSON.stringify(report)
    for (const secret of ['sub_a', 'chk_a', 'pay_a', 'cus_', account(1), '8829', 'private', 'http', '@', 'asaas-test', 'service-test']) expect(answer).not.toContain(secret)
    // The digests are keyed for one answer: the same subscription reads differently in the next.
    expect(report.listed[0].subscription).toMatch(/^[0-9a-f]{12}$/)
    const again = await read(tables, provider)
    expect(again.report.listed[0].subscription).not.toBe(report.listed[0].subscription)
  })

  it('says which events the live webhook of the project gets', async () => {
    const events = async (hooks: Row[]) => (await read({}, asaas({ webhooks: hooks }))).report
    expect(await events([webhook()])).toMatchObject({
      webhooks: [{ isAsaasWebhook: true, enabled: true, interrupted: false, penalizedRequests: 0, events: ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'] }],
      trialEvents: { CHECKOUT_PAID: false, SUBSCRIPTION_CREATED: false, PAYMENT_CREATED: false },
    })
    const all = { events: ['CHECKOUT_PAID', 'PAYMENT_CREATED'] }
    expect((await events([webhook(all)])).trialEvents).toEqual({ CHECKOUT_PAID: true, SUBSCRIPTION_CREATED: false, PAYMENT_CREATED: true })
    // One that is paused, or that sends somewhere else, brings the site nothing.
    expect((await events([webhook({ ...all, interrupted: true }), webhook({ ...all, url: 'https://other.example.invalid/hook' })])).trialEvents)
      .toEqual({ CHECKOUT_PAID: false, SUBSCRIPTION_CREATED: false, PAYMENT_CREATED: false })
  })

  it('counts rows excluded for missing creation days even on a complete read', async () => {
    const { report } = await read({}, asaas({
      subscriptions: [subscription('sub_a', { dateCreated: null })],
      payments: [charge('pay_a', 'sub_a', { dateCreated: undefined }), charge('pay_b', 'sub_a', { dateCreated: '' })],
    }))
    expect(report).toMatchObject({ complete: true, missingDateCreated: { subscriptions: 1, charges: 2 } })
  })

  it('returns null totals when the second subscription page fails', async () => {
    const provider = asaas({ subscriptions: Array.from({ length: 101 }, (_, i) => subscription(`sub_${i}`)) })
    const original = provider.fetchImpl
    provider.fetchImpl = (async (input, init) => String(input).includes('offset=100')
      ? Response.json({}, { status: 503 }) : original(input, init)) as typeof fetch
    const { report } = await read({}, provider)
    expect(report).toMatchObject({ complete: false, subscriptions: null, notListed: null, notRead: { subscriptions: 'asaas-read-http-503' } })
  })

  it('keeps a timeout while reading the response body distinct from malformed JSON', async () => {
    const provider = asaas({})
    provider.fetchImpl = (async () => {
      const response = Response.json({})
      response.json = async () => { throw new DOMException('private', 'TimeoutError') }
      return response
    }) as typeof fetch
    expect((await read({}, provider)).report.notRead).toEqual({
      webhooks: 'asaas-read-timeout', subscriptions: 'asaas-read-timeout', charges: 'asaas-read-timeout',
    })
  })

  it('rejects mixed recovery modes and non-boolean apply before reads', async () => {
    const world = database({})
    const call = edge(world)
    for (const extra of [{ railSteps: false }, { trialCheckouts: true }, { doubleCharge: {} }, { apply: 'true' }, { apply: 1 }, { recoverTrialCheckouts: false }]) {
      expect((await call({ recoverTrialCheckouts: true, ...extra })).status).toBe(400)
    }
    expect(world.selects).toEqual([])
  })

  it('reads every page of Asaas and of the database', async () => {
    const many = Array.from({ length: 1005 }, (_, n) => n)
    const provider = asaas({
      subscriptions: many.slice(0, 205).map((n) => subscription(`sub_${n}`, { checkoutSession: `chk_${n}` })),
      payments: many.slice(0, 205).map((n) => charge(`pay_${n}`, `sub_${n}`)),
    })
    const { report } = await read({ billing_attempts: many.map((n) => checkout(`chk_${n}`, n)) }, provider)
    expect(report.recorded.trialCheckouts).toBe(1005)
    expect(report.subscriptions!.trialCheckout).toMatchObject({ subscriptions: 205, withOpenCharge: 205 })
    // The list is capped, the counts are not, and the answer says how many lines it left out.
    expect([report.listed.length, report.notListed]).toEqual([200, 5])
  })

  it('names what it could not read and never counts it as zero', async () => {
    const lists = { subscriptions: [subscription('sub_a', { checkoutSession: 'chk_a' })], payments: [charge('pay_a', 'sub_a')], webhooks: [webhook()] }
    const tables = { billing_attempts: [checkout('chk_a', 1)] }
    const { report } = await read(tables, asaas(lists, { payments: 500, webhooks: 403 }))
    expect(report).toMatchObject({
      complete: false, notRead: { webhooks: 'asaas-read-http-403', charges: 'asaas-read-http-500' }, webhooks: null, trialEvents: null, charges: null,
    })
    expect(report.subscriptions!.trialCheckout).toMatchObject({
      subscriptions: 1, withCharge: null, withOpenCharge: null, openChargeWithoutTrial: null, openChargeWithTrialRefused: null, firstChargedLikeATrial: null,
      linkedBy: { subscriptionCheckout: 1, chargeCheckout: null },
    })
    expect(report.listed[0]).toMatchObject({ charges: null, openCharges: null, firstChargeInDays: null })
    // A failure that carries an address says only that it failed.
    const broken = { calls: [], fetchImpl: (async () => { throw new Error('connect https://api.asaas.com/v3/private') }) as typeof fetch }
    const unread = (await read(tables, broken)).report
    expect(unread.subscriptions).toBeNull()
    expect(unread.notRead).toEqual({ webhooks: 'asaas-read-failed', subscriptions: 'asaas-read-failed', charges: 'asaas-read-failed' })
  })

  it('is refused next to a mode or flag that can write, or with a value other than true, before anything is read or asked', async () => {
    const provider = asaas({ subscriptions: [subscription('sub_a', { checkoutSession: 'chk_a' })], payments: [charge('pay_a', 'sub_a')], webhooks: [webhook()] })
    const world = database({ billing_attempts: [checkout('chk_a', 1)] })
    vi.stubGlobal('fetch', provider.fetchImpl)
    const call = edge(world)
    const doubleChargeRequest = { userId: account(1), refund: ['pay_a'], removeSubscription: ['sub_a'] }
    const others: Row[] = [
      { railSteps: true }, { railSteps: false }, { doubleCharge: doubleChargeRequest }, { doubleCharge: null }, { apply: true }, { apply: false }, { apply: 'true' },
      { railSteps: true, apply: true }, { doubleCharge: doubleChargeRequest, apply: true }, { railSteps: true, doubleCharge: doubleChargeRequest, apply: true },
    ]
    const requests: Row[] = [
      ...others.map((other) => ({ trialCheckouts: true, ...other })),
      ...['true', 'false', '', 1, 0, false, null, {}, []].flatMap((value) => [{ trialCheckouts: value }, { trialCheckouts: value, apply: true }, { trialCheckouts: value, railSteps: true, apply: true }]),
    ]
    for (const body of requests) {
      const response = await call({ since: SINCE, ...body })
      expect([response.status, await response.json()], JSON.stringify(body)).toEqual([400, { error: 'invalid-trial-checkouts-request' }])
    }
    expect([provider.calls, world.selects, world.writes]).toEqual([[], [], []])
  })

  it('counts apart a refused trial whose card can still be charged', async () => {
    const refused = (id: string) => ({ provider: 'asaas', attempt_key: `trial:${id}`, event_type: 'TRIAL_REFUSED', status: 'ignored', created_at: `${CREATED}T16:00:00.000Z` })
    const { report } = await read({
      billing_attempts: [checkout('chk_a', 1), checkout('chk_b', 2), checkout('chk_c', 3), refused('sub_open'), refused('sub_removed'), refused('sub_closed')],
    }, asaas({
      subscriptions: [
        subscription('sub_open', { checkoutSession: 'chk_a' }), subscription('sub_removed', { checkoutSession: 'chk_b', deleted: true }),
        subscription('sub_closed', { checkoutSession: 'chk_c' }),
      ],
      payments: [charge('pay_a', 'sub_open'), charge('pay_b', 'sub_removed'), charge('pay_c', 'sub_closed', { deleted: true })],
    }))
    expect(report.subscriptions!.trialCheckout).toMatchObject({
      trial: { refused: 3, none: 0 }, openChargeWithoutTrial: 0, openChargeWithTrialRefused: 1,
    })
  })

  it('returns only the subscription statuses Asaas documents', async () => {
    const statuses = ['ACTIVE', 'EXPIRED', 'INACTIVE', 'owner@example.invalid', undefined]
    const { report } = await read({ billing_attempts: statuses.map((_, n) => checkout(`chk_${n}`, n)) }, asaas({
      subscriptions: statuses.map((status, n) => subscription(`sub_${n}`, { checkoutSession: `chk_${n}`, status })),
    }))
    expect(report.listed.map((row) => row.status)).toEqual(['ACTIVE', 'EXPIRED', 'INACTIVE', 'other', 'unknown'])
  })

  it('counts once a row that two pages repeat', async () => {
    const rows = Array.from({ length: 100 }, (_, n) => n)
    const { report } = await read({ billing_attempts: rows.map((n) => checkout(`chk_${n}`, n)) }, asaas({
      // The last of the first page comes again as the first of the second.
      subscriptions: [...rows, 99].map((n) => subscription(`sub_${n}`, { checkoutSession: `chk_${n}` })),
      payments: [...rows, 99].map((n) => charge(`pay_${n}`, `sub_${n}`)),
    }))
    expect(report).toMatchObject({ complete: true, charges: { created: 100 } })
    expect(report.subscriptions!.trialCheckout).toMatchObject({ subscriptions: 100, withOpenCharge: 100 })
    expect(report.listed.map((row) => row.charges)).toEqual(rows.map(() => 1))
  })

  it('asks for the subscriptions oldest first, and reads them unsorted when Asaas refuses the order', async () => {
    const lists = { subscriptions: [subscription('sub_a', { checkoutSession: 'chk_a' })] }
    const tables = { billing_attempts: [checkout('chk_a', 1)] }
    const asked = (provider: ReturnType<typeof asaas>) => provider.calls.filter((call) => call.path === '/v3/subscriptions')
      .map((call) => [call.query.get('sort'), call.query.get('order'), call.query.get('includeDeleted')])
    const sorted = asaas(lists)
    await read(tables, sorted)
    expect(asked(sorted)).toEqual([['dateCreated', 'asc', 'true']])

    const refusing = asaas(lists)
    const { fetchImpl } = refusing
    refusing.fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const answer = await fetchImpl(input, init)
      return new URL(new Request(input, init).url).searchParams.has('sort') ? Response.json({}, { status: 400 }) : answer
    }) as typeof fetch
    const { report } = await read(tables, refusing)
    expect(asked(refusing)).toEqual([['dateCreated', 'asc', 'true'], [null, null, 'true']])
    expect(report).toMatchObject({ complete: true, notRead: {}, subscriptions: { trialCheckout: { subscriptions: 1 } } })

    // A key with no permission is not a refused order: one call, and the reason is kept.
    const denied = asaas(lists, { subscriptions: 403 })
    expect((await read(tables, denied)).report.notRead).toEqual({ subscriptions: 'asaas-read-http-403' })
    expect(asked(denied)).toHaveLength(1)
  })

  it('is for the service role only, and refuses a day it cannot read before asking anything', async () => {
    const provider = asaas({})
    const world = database({})
    vi.stubGlobal('fetch', provider.fetchImpl)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await edge(world)({ trialCheckouts: true, since: SINCE }, 'a-player-jwt')).status).toBe(403)
    for (const since of [undefined, '', '2026-02-31', '02/03/2026', '2026-03-09']) {
      const response = await edge(world)({ trialCheckouts: true, since })
      expect([response.status, (await response.json() as Row).error]).toEqual([400, 'invalid-trial-checkouts-since'])
    }
    expect([provider.calls, world.selects]).toEqual([[], []])
  })
})
