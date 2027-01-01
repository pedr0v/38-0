// The charges Asaas still holds for card subscriptions canceled before asaas-cancel removed them,
// through the real asaas-admin-reconcile. Only Asaas and the database are fakes.
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasCanceledCharges from '../supabase/functions/_shared/asaasCanceledCharges'
import type { CanceledChargesReport } from '../supabase/functions/_shared/asaasCanceledCharges'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import * as billing from '../supabase/functions/_shared/billing'
import * as doubleCharge from '../supabase/functions/_shared/doubleCharge'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as trialCheckoutRecovery from '../supabase/functions/_shared/trialCheckoutRecovery'
import * as trialRestart from '../supabase/functions/_shared/trialRestart'
import * as trialCheckoutReport from '../supabase/functions/_shared/trialCheckoutReport'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import { doubleChargeProviders } from './double-charge-providers'
import { loadEdgeFunction } from './edge-function'

type Row = Record<string, unknown>

const ENV = {
  ASAAS_API_KEY: 'asaas-test-key',
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
}
const USER = '00000000-0000-4000-8000-000000041651'
const OTHER = '00000000-0000-4000-8000-000000041652'
const SUB = 'sub_canceled_live'
const PUT = `PUT /v3/subscriptions/${SUB}`
const READ = `GET /v3/subscriptions/${SUB}`
const LIST = 'GET /v3/payments'
const md5 = (value: string, length: number) => createHash('md5').update(value).digest('hex').slice(0, length)
const NAMES = { account: md5(USER, 8), subscription: md5(SUB, 6) }
const canceled = (row: Row = {}): Row => ({
  id: USER, asaas_subscription_id: SUB, asaas_canceled: true, paid: true, paid_until: '2030-01-05T15:00:00.000Z', email: 'member@example.test', ...row,
})

/** Profiles only: any other table, and any write, fails the test. */
function database(...profiles: Row[]) {
  const state: { broken?: boolean } = {}
  const from = (table: string) => {
    if (table !== 'profiles') throw new Error(`Unexpected table: ${table}`)
    const filters: ((row: Row) => boolean)[] = []
    let window = [0, Infinity]
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query },
      order: () => query,
      range: (first: number, last: number) => { window = [first, last + 1]; return query },
      then: (done: (value: unknown) => unknown) => done(state.broken
        ? { data: null, error: { code: '57014' } }
        : { data: profiles.filter((row) => filters.every((test) => test(row))).slice(...window).map((row) => ({ ...row })), error: null }),
    }
    return query
  }
  // The function asks this of a caller whose token is not the service key.
  const auth = { admin: { listUsers: async () => ({ error: { message: 'not allowed' } }) } }
  return { client: { from, auth }, state, profiles }
}
type Db = ReturnType<typeof database>

function provider(charges: Record<string, string>, status = 'INACTIVE') {
  const fake = doubleChargeProviders()
  fake.subscription(SUB, charges, { status })
  // `answer` takes the place of Asaas's answer to a call when it gives one; `after` runs once Asaas answered.
  const state: { answer?: (call: string) => Response | undefined; after?: (call: string) => void } = {}
  const puts: Row[] = []
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const call = `${request.method} ${new URL(request.url).pathname}`
    if (request.method === 'PUT') puts.push(await request.clone().json() as Row)
    const answer = state.answer?.(call)
    if (answer) fake.calls.push(call)
    const response = answer ?? await fake.fetchImpl(request)
    state.after?.(call)
    return response
  }) as typeof fetch)
  const open = () => [...fake.asaas.payments.values()]
    .filter((row) => row.deleted !== true && (row.status === 'PENDING' || row.status === 'OVERDUE')).map((row) => row.id)
  return { ...fake, puts, state, open, status: () => fake.asaas.subscriptions.get(SUB)?.status }
}

const down = () => Response.json({ errors: [{ code: 'internal_error', description: `no ${SUB}` }] }, { status: 500 })

function send(db: Db, body: Row, token = ENV.SUPABASE_SERVICE_ROLE_KEY) {
  const handler = loadEdgeFunction('asaas-admin-reconcile', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db.client },
    '../_shared/asaasCanceledCharges.ts': asaasCanceledCharges,
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/billing.ts': billing,
    '../_shared/doubleCharge.ts': doubleCharge,
    '../_shared/errorLabel.ts': errorLabel,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/railReplacementRetry.ts': railReplacementRetry,
    '../_shared/trialCheckoutRecovery.ts': trialCheckoutRecovery,
    '../_shared/trialRestart.ts': trialRestart,
    '../_shared/trialCheckoutReport.ts': trialCheckoutReport,
    '../_shared/webhookSecret.ts': webhookSecret,
  }, ENV)
  return handler(new Request('https://functions.example.invalid/asaas-admin-reconcile', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }))
}
/** The report, after checking that it names nobody. */
async function report(db: Db, body: Row = {}) {
  const response = await send(db, { canceledCharges: true, offset: -1, ...body })
  expect(response.status).toBe(200)
  const text = await response.text()
  for (const secret of [USER, OTHER, 'sub_', 'pay_', 'cus_', '@', ENV.ASAAS_API_KEY]) expect(text).not.toContain(secret)
  return JSON.parse(text) as CanceledChargesReport
}
const writesOf = (calls: string[]) => calls.filter((call) => !call.startsWith('GET '))

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('asaas-admin-reconcile: canceledCharges', () => {
  it('without apply lists the state and each open charge of the canceled accounts, and writes nothing', async () => {
    const asaas = provider({ pay_paid: 'RECEIVED', pay_late: 'OVERDUE', pay_next: 'PENDING' })
    Object.assign(asaas.asaas.payments.get('pay_late')!, { dueDate: '2029-12-05', value: 10 })
    Object.assign(asaas.asaas.payments.get('pay_next')!, { dueDate: '2030-01-05', value: 12.5 })
    asaas.subscription('sub_kept_live', { pay_kept: 'PENDING' })
    const db = database(canceled(), { id: OTHER, asaas_subscription_id: 'sub_kept_live', asaas_canceled: false }, canceled({ id: 'none', asaas_subscription_id: null }))
    expect(await report(db)).toEqual({
      canceledCharges: true, apply: false, next: null,
      entries: [{ ...NAMES, before: { status: 'INACTIVE', openCharges: expect.arrayContaining([
        { status: 'OVERDUE', dueDate: '2029-12-05', value: 10 }, { status: 'PENDING', dueDate: '2030-01-05', value: 12.5 },
      ]) } }],
    })
    expect(asaas.calls).toEqual([READ, LIST])
  })

  it('with apply pauses, removes only the open charges, confirms with a new read and leaves the access alone', async () => {
    const asaas = provider({ pay_paid: 'RECEIVED', pay_card: 'CONFIRMED', pay_late: 'OVERDUE', pay_next: 'PENDING' }, 'ACTIVE')
    const db = database(canceled())
    const { entries } = await report(db, { apply: true })
    expect(entries).toMatchObject([{ ...NAMES, before: { status: 'ACTIVE' }, result: 'removed', after: { status: 'INACTIVE', openCharges: [] } }])
    expect(asaas.calls).toEqual([READ, LIST, PUT, LIST, 'DELETE /v3/payments/pay_late', 'DELETE /v3/payments/pay_next', READ, LIST])
    expect(asaas.puts).toEqual([{ status: 'INACTIVE' }])
    for (const paid of ['pay_paid', 'pay_card']) expect(asaas.asaas.payments.get(paid)).toMatchObject({ deleted: false })
    expect(db.profiles).toEqual([canceled()])
    // Running it again has nothing left to do.
    asaas.calls.length = 0
    expect((await report(db, { apply: true })).entries).toMatchObject([{ result: 'already' }])
    expect(writesOf(asaas.calls)).toEqual([])
  })

  it.each([
    ['resumed the card', { asaas_canceled: false }],
    ['moved to another subscription', { asaas_subscription_id: 'sub_new' }],
  ])('does nothing to a person who %s after the first read', async (_name, change) => {
    const asaas = provider({ pay_next: 'PENDING' }, 'ACTIVE')
    const db = database(canceled())
    asaas.state.after = (call) => { if (call === LIST) Object.assign(db.profiles[0], change) }
    expect((await report(db, { apply: true })).entries).toMatchObject([{ result: 'not-canceled' }])
    expect(writesOf(asaas.calls)).toEqual([])
    expect(asaas.open()).toEqual(['pay_next'])
  })

  it('does nothing to a subscription another profile holds uncanceled', async () => {
    const asaas = provider({ pay_next: 'PENDING' }, 'ACTIVE')
    const { entries } = await report(database(canceled(), canceled({ id: OTHER, asaas_canceled: false })), { apply: true })
    expect(entries).toMatchObject([{ result: 'not-canceled' }])
    expect(writesOf(asaas.calls)).toEqual([])
  })

  it('makes the card active again when the resume is saved right after the pause, and keeps its charges', async () => {
    const asaas = provider({ pay_next: 'PENDING' }, 'ACTIVE')
    asaas.asaas.subscriptions.get(SUB)!.nextDueDate = '2030-01-05'
    const db = database(canceled())
    asaas.state.after = (call) => { if (call === PUT) db.profiles[0].asaas_canceled = false }
    expect((await report(db, { apply: true })).entries).toMatchObject([{ result: 'changed', after: { status: 'ACTIVE' } }])
    expect(asaas.puts).toEqual([{ status: 'INACTIVE' }, { status: 'ACTIVE', nextDueDate: '2030-01-05' }])
    expect(asaas.open()).toEqual(['pay_next'])
  })

  it('leaves paused the old subscription of a person who moved to another one while it ran', async () => {
    const asaas = provider({ pay_next: 'PENDING' }, 'ACTIVE')
    const db = database(canceled())
    asaas.state.after = (call) => { if (call === PUT) Object.assign(db.profiles[0], { asaas_subscription_id: 'sub_new', asaas_canceled: false }) }
    expect((await report(db, { apply: true })).entries).toMatchObject([{ result: 'changed' }])
    expect(asaas.puts).toEqual([{ status: 'INACTIVE' }])
    expect(asaas.status()).toBe('INACTIVE')
  })

  it('says a resume it could not restore was changed, with the failure', async () => {
    const asaas = provider({}, 'ACTIVE')
    asaas.asaas.subscriptions.get(SUB)!.nextDueDate = '2030-01-05'
    const db = database(canceled())
    asaas.state.answer = (call) => call === PUT && asaas.puts.length === 2 ? down() : undefined
    asaas.state.after = (call) => { if (call === PUT) db.profiles[0].asaas_canceled = false }
    expect((await report(db, { apply: true })).entries).toMatchObject([{ result: 'changed', failure: 'asaas-subscription-update-http-500' }])
  })

  it.each([
    ['pause', PUT, 'asaas-subscription-update-http-500'],
    ['removal', 'DELETE /v3/payments/pay_next', 'asaas-payment-delete-http-500'],
  ])('shows a failed %s as a failure; running it again finishes what was left', async (_name, broken, failure) => {
    const asaas = provider({ pay_late: 'OVERDUE', pay_next: 'PENDING' }, 'ACTIVE')
    const db = database(canceled())
    asaas.state.answer = (call) => call === broken ? down() : undefined
    expect((await report(db, { apply: true })).entries).toMatchObject([{ result: 'failed', failure }])
    expect(asaas.open()).toContain('pay_next')
    asaas.state.answer = undefined
    expect((await report(db, { apply: true })).entries).toMatchObject([{ result: 'removed', after: { status: 'INACTIVE', openCharges: [] } }])
    expect(asaas.open()).toEqual([])
  })

  it.each([
    ['subscription', READ, 'asaas-read-http-500'],
    ['list of charges', LIST, 'asaas-payment-list-http-500'],
  ])('shows a %s it cannot read as a failure, never as no charges, and does not act on it', async (_name, broken, failure) => {
    const asaas = provider({ pay_next: 'PENDING' }, 'ACTIVE')
    asaas.state.answer = (call) => call === broken ? down() : undefined
    expect((await report(database(canceled()))).entries).toEqual([{ ...NAMES, before: null, failure }])
    expect((await report(database(canceled()), { apply: true })).entries).toEqual([{ ...NAMES, before: null, result: 'failed', failure }])
    expect(writesOf(asaas.calls)).toEqual([])
  })

  it('does not say removed when the new read fails or still shows a charge', async () => {
    const asaas = provider({ pay_next: 'PENDING' })
    let removed = false
    asaas.state.after = (call) => { if (call.startsWith('DELETE ')) removed = true }
    asaas.state.answer = (call) => removed && call === READ ? down() : undefined
    expect((await report(database(canceled()), { apply: true })).entries).toMatchObject([{ result: 'unconfirmed', after: null, failure: 'asaas-read-http-500' }])
    asaas.asaas.payments.get('pay_next')!.deleted = false
    asaas.state.answer = (call) => call.startsWith('DELETE ') ? Response.json({ deleted: true }) : undefined
    expect((await report(database(canceled()), { apply: true })).entries).toMatchObject([{ result: 'unconfirmed', after: { openCharges: [{ status: 'PENDING' }] } }])
  })

  it('removes the charges of a subscription Asaas no longer has, with no pause', async () => {
    const asaas = provider({ pay_next: 'PENDING' })
    asaas.state.answer = (call) => call === READ ? Response.json({}, { status: 404 }) : undefined
    expect((await report(database(canceled()), { apply: true })).entries).toMatchObject([{ before: { status: 'NOT_FOUND' }, result: 'removed', after: { openCharges: [] } }])
    expect(asaas.puts).toEqual([])
    expect(asaas.open()).toEqual([])
  })

  it('stops starting accounts when its time is over, and the next call goes on from there', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const asaas = provider({})
    asaas.subscription('sub_second_live', {})
    asaas.state.after = () => { vi.setSystemTime(Date.now() + 40_000) }
    const db = database(canceled(), canceled({ id: OTHER, asaas_subscription_id: 'sub_second_live' }))
    const [first, second] = [USER, OTHER].sort((a, b) => md5(a, 32) < md5(b, 32) ? -1 : 1)
    const one = await report(db)
    expect([one.entries.map((entry) => entry.account), one.next]).toEqual([[md5(first, 8)], md5(first, 32)])
    const two = await report(db, { after: one.next })
    expect([two.entries.map((entry) => entry.account), two.next]).toEqual([[md5(second, 8)], null])
  })

  it('is refused with any other mode or a malformed request, before it reads anything', async () => {
    const asaas = provider({ pay_next: 'PENDING' })
    for (const extra of [
      { webhookQueue: true }, { trialCheckouts: true }, { recoverTrialCheckouts: true }, { railSteps: true }, { doubleCharge: { userId: USER } },
      { offset: 0 }, { apply: 'yes' }, { after: USER }, { canceledCharges: 'yes' }, { limit: 1 },
    ]) {
      const response = await send(database(canceled()), { canceledCharges: true, apply: true, ...extra })
      expect([response.status, await response.json()]).toEqual([400, { error: 'invalid-canceled-charges-request' }])
    }
    expect(asaas.calls).toEqual([])
  })

  it('answers only the service role, and a fixed error when the profiles cannot be read', async () => {
    const asaas = provider({ pay_next: 'PENDING' })
    const db = database(canceled())
    expect((await send(db, { canceledCharges: true, apply: true }, 'someone')).status).toBe(403)
    db.state.broken = true
    const response = await send(db, { canceledCharges: true, apply: true })
    expect([response.status, await response.json()]).toEqual([500, { error: 'canceled-charges-failed' }])
    expect(asaas.calls).toEqual([])
  })
})
