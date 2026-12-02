import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { applyAsaasPayment } from '../supabase/functions/_shared/asaasPayments'
import * as ga4Server from '../supabase/functions/_shared/ga4'
import {
  GA4_TIMEOUT_MS,
  GA4_TRANSACTION_ID_LENGTH,
  ga4TransactionId,
  sendGa4Purchase,
  type Ga4PurchaseArgs,
} from '../supabase/functions/_shared/ga4'
import { applyBillingEvent, type BillingEvent } from '../supabase/functions/_shared/membership'
import { ANALYTICS_CONSENT_TIMEOUT_MS } from '../supabase/functions/_shared/posthog'

// The GA4 `purchase` the Edge Functions send on a paid web grant (Measurement Protocol): it honours
// profiles.analytics_opt_out like the PostHog server events (fail-closed), and its transaction_id
// is a hash of the provider payment id, never the id itself.

const USER_ID = '7d0c2b8e-4f5a-4c1d-9e2b-3a4f5b6c7d8e'
const STRIPE_SESSION = 'cs_test_a1B2c3D4e5F6g7H8'
const WOOVI_CHARGE = 'Q2hhcmdlOjY1ZjFhYjJjMDAwMDAx'
const ASAAS_PAYMENT = 'pay_x7Kq9mN2pL4rT8'
const MEASUREMENT_ID = 'G-TEST000001'
const API_SECRET = 'mp-secret-never-logged'
const GA4_ENDPOINT = 'https://www.google-analytics.com/mp/collect'
const OPTED_OUT = { [USER_ID]: true }
const env: Record<string, string | undefined> = {}

type DenoShim = { env: { get: (name: string) => string | undefined } }
type FetchMock = ReturnType<typeof vi.fn>
type Ga4Body = { client_id: string; events: Array<{ name: string; params: Record<string, unknown> }> }

function expectedTransactionId(provider: string, paymentId: string): string {
  return createHash('sha256').update(`${provider}:${paymentId}`).digest('hex').slice(0, 32)
}

/** GA4 secrets set, every fetch answers 204 (what the Measurement Protocol returns). */
function ga4Up(): FetchMock {
  env.GA4_MP_MEASUREMENT_ID = MEASUREMENT_ID
  env.GA4_MP_API_SECRET = API_SECRET
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function ga4Calls(fetchMock: FetchMock): Array<[unknown, RequestInit]> {
  return (fetchMock.mock.calls as Array<[unknown, RequestInit]>).filter(([url]) => String(url).startsWith(GA4_ENDPOINT))
}

function ga4Bodies(fetchMock: FetchMock): Ga4Body[] {
  return ga4Calls(fetchMock).map(([, init]) => JSON.parse(String(init.body)) as Ga4Body)
}

/**
 * Every read returns `profile`; writes and RPCs succeed (`rpcData` is the grant result). The
 * opt-out read (`select('id,analytics_opt_out').in('id', ids)`) answers from `consent`
 * (account id -> analytics_opt_out).
 */
function fakeDb(
  profile: Record<string, unknown> = {},
  rpcData: unknown = true,
  consent: Record<string, unknown> = { [USER_ID]: false },
) {
  const maybeSingle = vi.fn(async () => ({ data: profile, error: null }))
  const consentRead = vi.fn(async (_column: string, ids: string[]) => ({
    data: ids.filter((id) => id in consent).map((id) => ({ id, analytics_opt_out: consent[id] })),
    error: null,
  }))
  const query: Record<string, unknown> = { maybeSingle, in: consentRead }
  for (const method of ['eq', 'order', 'limit']) query[method] = vi.fn(() => query)
  const rpc = vi.fn(async () => ({ data: rpcData, error: null }))
  const from = vi.fn(() => ({
    select: vi.fn(() => query),
    upsert: vi.fn(async () => ({ error: null })),
    update: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
  }))
  return { db: { from, rpc } as never, rpc, consentRead }
}

function purchase(overrides: Partial<Ga4PurchaseArgs> = {}): Ga4PurchaseArgs {
  return {
    userId: USER_ID, provider: 'stripe', method: 'card', cycle: 'monthly',
    value: 9.9, currency: 'brl', transactionId: STRIPE_SESSION,
    ...overrides,
  }
}

/** A first Woovi payment, as wooviBilling.ts builds it: the grant carries the ga4 block. */
function wooviEvent(overrides: Partial<BillingEvent> = {}): BillingEvent {
  return {
    provider: 'woovi',
    grantKey: `payment:${WOOVI_CHARGE}`,
    eventId: WOOVI_CHARGE,
    eventType: 'OPENPIX:CHARGE_COMPLETED',
    userId: USER_ID,
    paid: true,
    tier: 'member',
    plan: { accessMs: 33 * 24 * 3600_000, renewsAt: '2026-12-01T00:00:00.000Z' },
    audit: {
      attempt_key: `payment:${WOOVI_CHARGE}`,
      status: 'approved',
      user_id: USER_ID,
      payment_id: WOOVI_CHARGE,
      plan: 'pix',
      amount: 12,
      currency: 'BRL',
      created_at: '2026-10-01T12:00:00.000Z',
    },
    ga4: {
      userId: USER_ID, provider: 'woovi', method: 'pix', cycle: 'monthly',
      value: 12, currency: 'BRL', transactionId: WOOVI_CHARGE,
    },
    ...overrides,
  }
}

/** The first installment of an Asaas card subscription: the one applyAsaasPayment reports to GA4. */
const asaasFirstPayment = {
  id: ASAAS_PAYMENT, status: 'CONFIRMED', value: 10, billingType: 'CREDIT_CARD',
  subscription: 'sub_a1B2c3D4e5F6', confirmedDate: '2026-10-01',
}
const asaasFirstOptions = { userId: USER_ID, eventType: 'PAYMENT_CONFIRMED', initialPaymentId: ASAAS_PAYMENT }

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

beforeEach(() => {
  for (const key of Object.keys(env)) delete env[key]
  ;(globalThis as typeof globalThis & { Deno?: DenoShim }).Deno = { env: { get: (name) => env[name] } }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GA4 purchase transaction_id', () => {
  it('is sha256("<provider>:<payment id>") in hex, cut to 32 characters', async () => {
    const id = await ga4TransactionId('stripe', STRIPE_SESSION)
    expect(GA4_TRANSACTION_ID_LENGTH).toBe(32)
    expect(id).toBe(expectedTransactionId('stripe', STRIPE_SESSION))
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    // Deterministic, so GA4 still drops a retried webhook; the provider is part of the input.
    expect(await ga4TransactionId('stripe', STRIPE_SESSION)).toBe(id)
    expect(await ga4TransactionId('asaas', STRIPE_SESSION)).not.toBe(id)
    expect(await ga4TransactionId('stripe', 'cs_test_other00000000')).not.toBe(id)
  })
})

describe('sendGa4Purchase', () => {
  it('exports no send that skips the opt-out check', () => {
    const functions = Object.entries(ga4Server).filter(([, value]) => typeof value === 'function').map(([name]) => name)
    expect(functions.sort()).toEqual(['ga4TransactionId', 'sendGa4Purchase'])
  })

  it('reads nothing and sends nothing without both GA4 secrets', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const db = fakeDb()
    await sendGa4Purchase(db.db, purchase())
    env.GA4_MP_MEASUREMENT_ID = MEASUREMENT_ID
    await sendGa4Purchase(db.db, purchase())
    expect(db.consentRead).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends a hashed transaction_id and no raw id for an account that did not opt out', async () => {
    const fetchMock = ga4Up()
    const db = fakeDb()
    await sendGa4Purchase(db.db, purchase())
    expect(db.consentRead).toHaveBeenCalledWith('id', [USER_ID])
    const calls = ga4Calls(fetchMock)
    expect(calls).toHaveLength(1)
    const url = new URL(String(calls[0][0]))
    expect(`${url.origin}${url.pathname}`).toBe(GA4_ENDPOINT)
    expect(url.searchParams.get('measurement_id')).toBe(MEASUREMENT_ID)
    const [body] = ga4Bodies(fetchMock)
    expect(body).toEqual({
      client_id: expect.stringMatching(/^\d+\.\d+$/),
      events: [{
        name: 'purchase',
        params: {
          transaction_id: expectedTransactionId('stripe', STRIPE_SESSION),
          value: 9.9,
          currency: 'BRL',
          items: [{ item_name: 'membership-monthly' }],
          provider: 'stripe',
          method: 'card',
          cycle: 'monthly',
        },
      }],
    })
    const sent = `${String(calls[0][0])} ${String(calls[0][1].body)}`
    expect(sent).not.toContain(STRIPE_SESSION)
    expect(sent).not.toContain(USER_ID)
  })

  it('sends the same transaction_id for two sends of the same payment', async () => {
    const fetchMock = ga4Up()
    await sendGa4Purchase(fakeDb().db, purchase({ provider: 'asaas', transactionId: ASAAS_PAYMENT }))
    await sendGa4Purchase(fakeDb().db, purchase({ provider: 'asaas', transactionId: ASAAS_PAYMENT }))
    await sendGa4Purchase(fakeDb().db, purchase({ provider: 'asaas', transactionId: 'pay_other00000001' }))
    const ids = ga4Bodies(fetchMock).map((body) => body.events[0].params.transaction_id)
    expect(ids).toHaveLength(3)
    expect(ids[0]).toBe(expectedTransactionId('asaas', ASAAS_PAYMENT))
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
    expect(JSON.stringify(ga4Bodies(fetchMock))).not.toContain(ASAAS_PAYMENT)
  })

  it('sends nothing for an account that opted out', async () => {
    const fetchMock = ga4Up()
    const db = fakeDb({}, true, OPTED_OUT)
    await sendGa4Purchase(db.db, purchase())
    expect(db.consentRead).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends nothing when the opt-out read fails, throws, finds no row or an odd value, and logs no account id', async () => {
    const fetchMock = ga4Up()
    const failing = [
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: null, error: { code: '57014' } } as never),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockRejectedValueOnce(new TypeError('fetch failed')),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: [], error: null }),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: [{ id: USER_ID, analytics_opt_out: null }], error: null }),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: [{ id: USER_ID, analytics_opt_out: 'false' }], error: null }),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: [{ id: 'someone-else', analytics_opt_out: false }], error: null }),
    ]
    for (const breakRead of failing) {
      const db = fakeDb()
      breakRead(db)
      await expect(sendGa4Purchase(db.db, purchase())).resolves.toBeUndefined()
      expect(db.consentRead).toHaveBeenCalledOnce()
    }
    expect(fetchMock).not.toHaveBeenCalled()
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls)
    expect(logged).toContain('[ga4] opt-out read failed')
    expect(logged).not.toContain(USER_ID)
  })

  it('gives up on a hanging opt-out read after its budget and sends nothing', async () => {
    const fetchMock = ga4Up()
    const hanging = { from: () => ({ select: () => ({ in: () => new Promise<{ data: unknown; error: unknown }>(() => {}) }) }) }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let settled = false
    const pending = sendGa4Purchase(hanging, purchase()).then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(ANALYTICS_CONSENT_TIMEOUT_MS - 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(fetchMock).not.toHaveBeenCalled()
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls)
    expect(logged).toContain('[ga4] opt-out read timed out')
    expect(logged).not.toContain(USER_ID)
  })

  it('never rejects when GA4 is down, errors or hangs, and never logs the API secret', async () => {
    ga4Up()
    // Deno's fetch errors quote the request URL, which carries the API secret.
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => { throw new TypeError(`error sending request for url (${String(url)})`) }))
    await expect(sendGa4Purchase(fakeDb().db, purchase())).resolves.toBeUndefined()

    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad', { status: 500 })))
    await expect(sendGa4Purchase(fakeDb().db, purchase())).resolves.toBeUndefined()

    vi.stubGlobal('fetch', vi.fn((_url: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })))
    const started = Date.now()
    await expect(sendGa4Purchase(fakeDb().db, purchase())).resolves.toBeUndefined()
    expect(Date.now() - started).toBeLessThan(GA4_TIMEOUT_MS + 1000)

    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls)
    expect(logged).toContain('[ga4] purchase send failed')
    expect(logged).not.toContain(API_SECRET)
  })
})

describe('both GA4 purchase call sites go through the opt-out', () => {
  it('applyBillingEvent: grants either way, sends the hashed purchase only when the account did not opt out', async () => {
    const fetchMock = ga4Up()
    const optedOut = fakeDb({}, true, OPTED_OUT)
    await expect(applyBillingEvent(optedOut.db, wooviEvent())).resolves.toBe('applied')
    expect(optedOut.rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.objectContaining({ p_user_id: USER_ID }))
    await vi.waitFor(() => expect(optedOut.consentRead).toHaveBeenCalledWith('id', [USER_ID]))
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()

    await expect(applyBillingEvent(fakeDb().db, wooviEvent())).resolves.toBe('applied')
    await vi.waitFor(() => expect(ga4Calls(fetchMock)).toHaveLength(1))
    const [body] = ga4Bodies(fetchMock)
    expect(body.events[0]).toEqual({
      name: 'purchase',
      params: {
        transaction_id: expectedTransactionId('woovi', WOOVI_CHARGE),
        value: 12, currency: 'BRL', items: [{ item_name: 'membership-monthly' }],
        provider: 'woovi', method: 'pix', cycle: 'monthly',
      },
    })
    expect(JSON.stringify(body)).not.toContain(WOOVI_CHARGE)
  })

  it('applyBillingEvent: grants and sends nothing when the opt-out read fails', async () => {
    const fetchMock = ga4Up()
    const db = fakeDb()
    db.consentRead.mockRejectedValueOnce(new TypeError('fetch failed'))
    await expect(applyBillingEvent(db.db, wooviEvent())).resolves.toBe('applied')
    expect(db.rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.objectContaining({ p_user_id: USER_ID }))
    await vi.waitFor(() => expect(db.consentRead).toHaveBeenCalledOnce())
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(USER_ID)
  })

  it('applyBillingEvent: the grant never waits for the opt-out read', async () => {
    const fetchMock = ga4Up()
    const db = fakeDb()
    db.consentRead.mockImplementationOnce(() => new Promise(() => {}))
    // With the clock frozen, the read can only end through its 3 s timer: a grant that waited for
    // it would never resolve here.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await expect(applyBillingEvent(db.db, wooviEvent())).resolves.toBe('applied')
    expect(db.consentRead).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(ANALYTICS_CONSENT_TIMEOUT_MS)
    vi.useRealTimers()
    await settle()
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain('[ga4] opt-out read timed out')
    expect(fetchMock).not.toHaveBeenCalled()
  }, 10_000)

  it('applyBillingEvent: a duplicate grant reads nothing and sends nothing', async () => {
    const fetchMock = ga4Up()
    const db = fakeDb({}, false)
    await expect(applyBillingEvent(db.db, wooviEvent())).resolves.toBe('duplicate')
    await settle()
    expect(db.consentRead).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('applyAsaasPayment: grants either way, sends the hashed purchase only when the account did not opt out', async () => {
    const fetchMock = ga4Up()
    const optedOut = fakeDb({ plan: 'card' }, true, OPTED_OUT)
    await expect(applyAsaasPayment(optedOut.db, asaasFirstPayment, asaasFirstOptions)).resolves.toBe(true)
    expect(optedOut.rpc).toHaveBeenCalledWith('grant_asaas_payment', expect.objectContaining({ p_user_id: USER_ID }))
    await vi.waitFor(() => expect(optedOut.consentRead).toHaveBeenCalledWith('id', [USER_ID]))
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()

    await expect(applyAsaasPayment(fakeDb({ plan: 'card' }).db, asaasFirstPayment, asaasFirstOptions)).resolves.toBe(true)
    await vi.waitFor(() => expect(ga4Calls(fetchMock)).toHaveLength(1))
    const [body] = ga4Bodies(fetchMock)
    expect(body.events[0]).toEqual({
      name: 'purchase',
      params: {
        transaction_id: expectedTransactionId('asaas', ASAAS_PAYMENT),
        value: 10, currency: 'BRL', items: [{ item_name: 'membership-monthly' }],
        provider: 'asaas', method: 'card', cycle: 'monthly',
      },
    })
    expect(JSON.stringify(body)).not.toContain(ASAAS_PAYMENT)
  })

  it('applyAsaasPayment: grants and sends nothing when the opt-out read fails', async () => {
    const fetchMock = ga4Up()
    const db = fakeDb({ plan: 'card' })
    db.consentRead.mockResolvedValueOnce({ data: null, error: { code: '42703' } } as never)
    await expect(applyAsaasPayment(db.db, asaasFirstPayment, asaasFirstOptions)).resolves.toBe(true)
    expect(db.rpc).toHaveBeenCalledWith('grant_asaas_payment', expect.objectContaining({ p_user_id: USER_ID }))
    await vi.waitFor(() => expect(db.consentRead).toHaveBeenCalledOnce())
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('applyAsaasPayment: the grant never waits for the opt-out read', async () => {
    const fetchMock = ga4Up()
    const db = fakeDb({ plan: 'card' })
    db.consentRead.mockImplementationOnce(() => new Promise(() => {}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await expect(applyAsaasPayment(db.db, asaasFirstPayment, asaasFirstOptions)).resolves.toBe(true)
    expect(db.consentRead).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(ANALYTICS_CONSENT_TIMEOUT_MS)
    vi.useRealTimers()
    await settle()
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain('[ga4] opt-out read timed out')
    expect(fetchMock).not.toHaveBeenCalled()
  }, 10_000)

  it('with PostHog on too, an opted-out account gets neither the PostHog event nor the GA4 purchase', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = ga4Up()
    const firstPayment = { member_since: null, paid: false }
    const optedOut = fakeDb(firstPayment, true, OPTED_OUT)
    await expect(applyBillingEvent(optedOut.db, wooviEvent())).resolves.toBe('applied')
    // One read per destination, each fail-closed on its own.
    await vi.waitFor(() => expect(optedOut.consentRead).toHaveBeenCalledTimes(2))
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()

    await expect(applyBillingEvent(fakeDb(firstPayment).db, wooviEvent())).resolves.toBe('applied')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const hosts = fetchMock.mock.calls.map(([url]) => new URL(String(url)).hostname).sort()
    expect(hosts).toEqual(['us.i.posthog.com', 'www.google-analytics.com'])
  })
})
