// @vitest-environment jsdom
import './dom-setup'
import { createHash } from 'node:crypto'
import { TextEncoder as NodeTextEncoder } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { applyAsaasPayment } from '../supabase/functions/_shared/asaasPayments'
import {
  applyBillingEvent,
  billingEventFactTime,
  MEMBERSHIP_AFTER_GRANT_TIMEOUT_MS,
  MEMBERSHIP_SNAPSHOT_TIMEOUT_MS,
  type BillingEvent,
} from '../supabase/functions/_shared/membership'
import {
  membershipEndReason,
  membershipLifecycleEvent,
  type MembershipChangeInput,
} from '../supabase/functions/_shared/membershipAnalytics'
import {
  analyticsConsent,
  analyticsDistinctId,
  ANALYTICS_CONSENT_CHUNK,
  ANALYTICS_CONSENT_TIMEOUT_MS,
  factTimestamp,
  captureForUser,
  captureForUsers,
  POSTHOG_TIMEOUT_MS,
  posthogEventUuid,
  sanitizePosthogProperties,
} from '../supabase/functions/_shared/posthog'
import * as posthogServer from '../supabase/functions/_shared/posthog'
import { handleWooviWebhookRequest } from '../supabase/functions/_shared/wooviWebhook'
import {
  divisionChangeEvents,
  expiredMembershipEvents,
  POSTHOG_SYNC_MAX_PAGES,
  readAllPages,
} from '../supabase/functions/_shared/posthogSync'

const USER_ID = '7d0c2b8e-4f5a-4c1d-9e2b-3a4f5b6c7d8e'
const EMAIL = 'player@example.com'
const PAYMENT_ID = 'pay_x7Kq9mN2pL4rT8'
const PAID_AT = '2026-10-01T12:00:00.000Z'
const env: Record<string, string | undefined> = {}

type DenoShim = { env: { get: (name: string) => string | undefined } }

function installDeno() {
  ;(globalThis as typeof globalThis & { Deno?: DenoShim }).Deno = { env: { get: (name) => env[name] } }
}

function sentBodies(fetchMock: ReturnType<typeof vi.fn>): Array<Record<string, unknown>> {
  return fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>)
}

/**
 * Every read returns `profile` (or throws it); writes and the grant RPC succeed. The opt-out read
 * (`select('id,analytics_opt_out').in('id', ids)`) answers from `consent` (account id -> column).
 */
function fakeDb(
  profile: Record<string, unknown> | Error,
  rpcData: unknown = true,
  consent: Record<string, unknown> = { [USER_ID]: false },
) {
  const maybeSingle = vi.fn(async () => {
    if (profile instanceof Error) throw profile
    return { data: profile, error: null }
  })
  const consentRead = vi.fn(async (_column: string, ids: string[]) => ({
    data: ids.filter((id) => id in consent).map((id) => ({ id, analytics_opt_out: consent[id] })),
    error: null,
  }))
  const query: Record<string, unknown> = { maybeSingle, in: consentRead }
  for (const method of ['eq', 'order', 'limit']) query[method] = vi.fn(() => query)
  const select = vi.fn(() => query)
  const rpc = vi.fn(async () => ({ data: rpcData, error: null }))
  const from = vi.fn(() => ({
    select,
    upsert: vi.fn(async () => ({ error: null })),
    update: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
  }))
  return { db: { from, rpc } as never, rpc, select, maybeSingle, consentRead }
}

/** Only the opt-out read: every account in `optedIn` has analytics_opt_out = false. */
function consentDb(optedIn: readonly string[] = [USER_ID]) {
  const read = vi.fn(async (_column: string, ids: string[]) => ({
    data: ids.filter((id) => optedIn.includes(id)).map((id) => ({ id, analytics_opt_out: false })),
    error: null,
  }))
  const from = vi.fn(() => ({ select: () => ({ in: read }) }))
  return { db: { from }, from, read }
}

function wooviEvent(overrides: Partial<BillingEvent> = {}): BillingEvent {
  return {
    provider: 'woovi',
    grantKey: `payment:${PAYMENT_ID}`,
    eventId: PAYMENT_ID,
    eventType: 'OPENPIX:CHARGE_COMPLETED',
    userId: USER_ID,
    paid: true,
    tier: 'member',
    plan: { accessMs: 33 * 24 * 3600_000, renewsAt: '2026-12-01T00:00:00.000Z' },
    audit: {
      attempt_key: `payment:${PAYMENT_ID}`,
      status: 'approved',
      user_id: USER_ID,
      email: EMAIL,
      payment_id: PAYMENT_ID,
      plan: 'pix',
      amount: 9.9,
      currency: 'BRL',
      created_at: PAID_AT,
    },
    ga4: {
      userId: USER_ID, provider: 'woovi', method: 'pix', cycle: 'monthly',
      value: 9.9, currency: 'BRL', transactionId: PAYMENT_ID,
    },
    ...overrides,
  }
}

function change(overrides: Partial<MembershipChangeInput> = {}): MembershipChangeInput {
  return {
    provider: 'woovi',
    userId: USER_ID,
    eventType: 'OPENPIX:CHARGE_COMPLETED',
    paid: true,
    applied: true,
    before: { memberSince: null, active: false, tier: 'free', nativeTransactionId: null },
    renewal: true,
    paymentKey: PAYMENT_ID,
    details: { product: 'pix', tier: 'member', cycle: 'monthly', method: 'pix', amount: 9.9, currency: 'BRL' },
    ...overrides,
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  for (const key of Object.keys(env)) delete env[key]
  installDeno()
  Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: NodeTextEncoder })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('PostHog server identity', () => {
  it('hashes the account exactly like the client pseudonymousUserId', async () => {
    const gtag = vi.fn()
    ;(window as typeof window & { gtag?: typeof gtag }).gtag = gtag
    const { setAnalyticsIdentity } = await import('../src/analytics')
    await setAnalyticsIdentity(USER_ID, {
      account_type: 'registered', membership_status: 'member', app_surface: 'web', preferred_locale: 'pt',
    })
    const clientId = (gtag.mock.calls[0][1] as { user_id: string }).user_id

    const serverId = await analyticsDistinctId(USER_ID)
    expect(serverId).toBe(clientId)
    expect(serverId).toBe(createHash('sha256').update(`38zero-analytics-v1:${USER_ID}`).digest('hex'))
    expect(serverId).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('PostHog capture helper', () => {
  it('is a no-op without the POSTHOG_KEY secret, and reads no opt-out', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const consent = consentDb()
    await captureForUser(consent.db, 'membership_activated', USER_ID, { provider: 'woovi' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(consent.from).not.toHaveBeenCalled()
  })

  it('exports no send that skips the opt-out check', () => {
    // The raw send takes an already hashed id, which cannot lead back to the account's opt-out.
    expect(Object.keys(posthogServer)).not.toContain('capture')
    expect(Object.keys(posthogServer)).not.toContain('send')
  })

  it('derives the same uuid from the same payment and a different one from another', async () => {
    expect(await posthogEventUuid('membership_renewed:woovi:pay_1')).toBe(await posthogEventUuid('membership_renewed:woovi:pay_1'))
    expect(await posthogEventUuid('membership_renewed:woovi:pay_1')).not.toBe(await posthogEventUuid('membership_renewed:woovi:pay_2'))
    expect(await posthogEventUuid('x')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)

    // A retried webhook for the same payment builds the same event and the same uuid.
    const first = membershipLifecycleEvent(change({ before: { memberSince: '2026-01-01T00:00:00Z', active: true, tier: 'member', nativeTransactionId: null } }))
    const retry = membershipLifecycleEvent(change({ before: { memberSince: '2026-01-01T00:00:00Z', active: true, tier: 'member', nativeTransactionId: null } }))
    expect(first?.event).toBe('membership_renewed')
    expect(retry?.uuidSeed).toBe(first?.uuidSeed)

    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const consent = consentDb()
    await captureForUser(consent.db, first!.event, USER_ID, first!.properties, { uuidSeed: first!.uuidSeed })
    await captureForUser(consent.db, retry!.event, USER_ID, retry!.properties, { uuidSeed: retry!.uuidSeed })
    const [a, b] = sentBodies(fetchMock)
    expect(a.uuid).toBe(b.uuid)
    expect(a.distinct_id).toBe(await analyticsDistinctId(USER_ID))
  })

  it('reads the time of the fact from ISO, epoch seconds and epoch milliseconds', () => {
    expect(factTimestamp(undefined, '', 'not a date', '2026-10-01T12:00:00Z')).toBe(PAID_AT)
    expect(factTimestamp(Date.parse(PAID_AT) / 1000)).toBe(PAID_AT)
    expect(factTimestamp(Date.parse(PAID_AT))).toBe(PAID_AT)
    expect(factTimestamp(null, 0, Number.NaN)).toBeUndefined()
  })

  it('never throws on a time outside the Date range, it skips to the next value', () => {
    // new Date(x).toISOString() throws RangeError past ±8.64e15 ms; webhooks call this before the grant.
    expect(() => factTimestamp(1e20, 8.64e15 + 1, 1e300, '+275760-09-13T00:00:00.001Z')).not.toThrow()
    expect(factTimestamp(1e20, 8.64e15 + 1, 1e300)).toBeUndefined()
    expect(factTimestamp(1e20, PAID_AT)).toBe(PAID_AT)
  })

  it('posts to the capture endpoint with the key and only the hash of the account', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await captureForUser(consentDb().db, 'membership_activated', USER_ID, { provider: 'woovi' }, { uuidSeed: 'seed', timestamp: '2026-10-01T12:00:00Z' })
    expect(fetchMock.mock.calls[0][0]).toBe('https://us.i.posthog.com/i/v0/e/')
    expect(sentBodies(fetchMock)[0]).toMatchObject({
      api_key: 'phc_test',
      event: 'membership_activated',
      distinct_id: await analyticsDistinctId(USER_ID),
      timestamp: '2026-10-01T12:00:00.000Z',
      properties: { provider: 'woovi', source: 'server', $geoip_disable: true },
    })
    expect(JSON.stringify(sentBodies(fetchMock)[0])).not.toContain(USER_ID)
  })

  it('never rejects when PostHog is down, errors or hangs', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const consent = consentDb()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down') }))
    await expect(captureForUser(consent.db, 'membership_activated', USER_ID, {})).resolves.toBeUndefined()

    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad', { status: 503 })))
    await expect(captureForUser(consent.db, 'membership_activated', USER_ID, {})).resolves.toBeUndefined()

    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })))
    const started = Date.now()
    await expect(captureForUser(consent.db, 'membership_activated', USER_ID, {})).resolves.toBeUndefined()
    expect(Date.now() - started).toBeLessThan(POSTHOG_TIMEOUT_MS + 1000)
  })

  it('drops e-mails, UUIDs and provider ids from the properties', () => {
    expect(sanitizePosthogProperties({
      provider: 'woovi',
      product: 'pix-monthly',
      amount_brl: 9.9,
      gift: false,
      email: EMAIL,
      user: USER_ID,
      payment: PAYMENT_ID,
      stripe: 'cs_test_a1B2c3D4e5F6g7H8',
      name: 'Pedro <script>',
      nested: { a: 1 },
      'Bad-Key': 'x',
      inf: Number.POSITIVE_INFINITY,
    })).toEqual({ provider: 'woovi', product: 'pix-monthly', amount_brl: 9.9, gift: false })
  })
})

describe('membership lifecycle classification', () => {
  const member = { memberSince: '2026-01-01T00:00:00Z', active: true, tier: 'member', nativeTransactionId: null }

  it('activates once per account, keyed by the account, with the purchase properties', () => {
    const event = membershipLifecycleEvent(change())
    expect(event).toEqual({
      event: 'membership_activated',
      uuidSeed: `membership_activated:${USER_ID}`,
      properties: {
        provider: 'woovi', product: 'pix', tier: 'member', cycle: 'monthly', method: 'pix',
        amount_brl: 9.9, currency: 'BRL', gift: false, lifetime: false,
      },
    })
    // Another provider for the same first access keeps the same uuid.
    expect(membershipLifecycleEvent(change({ provider: 'stripe', paymentKey: 'other' }))?.uuidSeed).toBe(event?.uuidSeed)
  })

  it('renews only for a new payment of an existing member and skips duplicates and unknown state', () => {
    expect(membershipLifecycleEvent(change({ before: member }))).toMatchObject({ event: 'membership_renewed', properties: { lapsed: false } })
    expect(membershipLifecycleEvent(change({ before: { ...member, active: false } }))).toMatchObject({ properties: { lapsed: true } })
    expect(membershipLifecycleEvent(change({ before: member, renewal: false }))).toBeNull()
    expect(membershipLifecycleEvent(change({ applied: false }))).toBeNull()
    expect(membershipLifecycleEvent(change({ before: null }))).toBeNull()
  })

  it('ends only when access actually stopped', () => {
    const removal = change({ paid: false, before: member, eventType: 'customer.subscription.deleted', provider: 'stripe' })
    expect(membershipLifecycleEvent({ ...removal, after: { ...member, active: false, tier: 'free' } })).toMatchObject({
      event: 'membership_ended',
      properties: { provider: 'stripe', reason: 'canceled', tier: 'member' },
    })
    expect(membershipLifecycleEvent({ ...removal, after: member })).toBeNull()
    expect(membershipLifecycleEvent({ ...removal, before: { ...member, active: false }, after: { ...member, active: false } })).toBeNull()
  })

  it('maps provider events to a short reason vocabulary', () => {
    expect(membershipEndReason('REVOKE')).toBe('revoked')
    expect(membershipEndReason('EXPIRED')).toBe('expired')
    expect(membershipEndReason('SUBSCRIPTION_STATE_EXPIRED')).toBe('expired')
    expect(membershipEndReason('SUBSCRIPTION_STATE_ON_HOLD')).toBe('payment_failed')
    expect(membershipEndReason('customer.subscription.updated', 'unpaid')).toBe('payment_failed')
    expect(membershipEndReason('customer.subscription.updated', 'canceled')).toBe('canceled')
    expect(membershipEndReason('PAYMENT_REFUNDED')).toBe('refunded')
  })
})

describe('billing grants with PostHog', () => {
  it('reads nothing and sends nothing without the key', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const db = fakeDb({ member_since: null })
    await expect(applyBillingEvent(db.db, wooviEvent())).resolves.toBe('applied')
    expect(db.select).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('grants while PostHog hangs, without waiting for it', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    const db = fakeDb({ member_since: null, paid: false })
    await expect(applyBillingEvent(db.db, wooviEvent())).resolves.toBe('applied')
    expect(db.rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.objectContaining({ p_user_id: USER_ID }))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  })

  it('grants when PostHog is down or the snapshot read fails', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const down = vi.fn(async () => { throw new TypeError('network down') })
    vi.stubGlobal('fetch', down)
    await expect(applyBillingEvent(fakeDb({ member_since: null }).db, wooviEvent())).resolves.toBe('applied')
    await expect(applyBillingEvent(fakeDb(new Error('read failed')).db, wooviEvent())).resolves.toBe('applied')
    // Let the fire-and-forget send settle inside this test: one try for the first grant, none
    // for the grant whose snapshot read failed.
    await vi.waitFor(() => expect(down).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(down).toHaveBeenCalledTimes(1)
  })

  it('grants without the event when the PostHog-only profile read hangs', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const db = fakeDb({})
    db.maybeSingle.mockImplementation(() => new Promise(() => {}))
    const started = Date.now()
    await expect(applyBillingEvent(db.db, wooviEvent())).resolves.toBe('applied')
    expect(Date.now() - started).toBeLessThan(MEMBERSHIP_SNAPSHOT_TIMEOUT_MS + 1000)
    expect(db.rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.objectContaining({ p_user_id: USER_ID }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends one hashed membership_activated with no PII in the payload', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await applyBillingEvent(fakeDb({ member_since: null, paid: false }).db, wooviEvent())
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [body] = sentBodies(fetchMock)
    expect(body).toMatchObject({
      event: 'membership_activated',
      distinct_id: await analyticsDistinctId(USER_ID),
      uuid: await posthogEventUuid(`membership_activated:${USER_ID}`),
      properties: { provider: 'woovi', product: 'pix', tier: 'member', cycle: 'monthly', method: 'pix', amount_brl: 9.9 },
    })
    const raw = JSON.stringify(body)
    expect(raw).not.toContain(USER_ID)
    expect(raw).not.toContain(EMAIL)
    expect(raw).not.toContain(PAYMENT_ID)
  })

  it('sends nothing for a duplicate grant', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(applyBillingEvent(fakeDb({ member_since: null }, false).db, wooviEvent())).resolves.toBe('duplicate')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends membership_ended after a removal that stopped access, without holding the reply', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const db = fakeDb({})
    const active = { member_since: '2026-01-01T00:00:00Z', paid: true, paid_until: '2999-01-01T00:00:00Z', woovi_customer_id: 'cus_1' }
    let releaseAfter: (() => void) | undefined
    db.maybeSingle
      .mockImplementationOnce(async () => ({ data: active, error: null }))
      // The post-removal read is slow: the grant path must return before it settles.
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseAfter = () => resolve({ data: { ...active, paid: false, paid_until: null }, error: null })
      }))
    const removal = wooviEvent({
      paid: false,
      eventType: 'OPENPIX:CHARGE_EXPIRED',
      providerPatch: { paid: false },
      ga4: undefined,
      audit: { ...wooviEvent().audit, status: 'canceled' },
    })
    await expect(applyBillingEvent(db.db, removal)).resolves.toBe('preserved')
    await vi.waitFor(() => expect(releaseAfter).toBeDefined())
    expect(fetchMock).not.toHaveBeenCalled()
    releaseAfter!()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [body] = sentBodies(fetchMock)
    expect(body).toMatchObject({
      event: 'membership_ended',
      uuid: await posthogEventUuid(`membership_ended:woovi:${PAYMENT_ID}`),
      properties: { provider: 'woovi', reason: 'expired', tier: 'member' },
    })
    expect(JSON.stringify(body)).not.toContain(PAYMENT_ID)
    expect(JSON.stringify(body)).not.toContain(USER_ID)
  })

  it('resends a retried payment with the same uuid and the same fact timestamp', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const member = { member_since: '2026-01-01T00:00:00Z', paid: true, paid_until: '2999-01-01T00:00:00Z', woovi_customer_id: 'cus_1' }
    // Two deliveries of the same payment, minutes apart. (The database drops the second grant in
    // production; even if both get through, PostHog must see two identical events.)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-01T12:05:00Z'))
    await applyBillingEvent(fakeDb(member).db, wooviEvent())
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    vi.setSystemTime(new Date('2026-10-01T12:45:00Z'))
    await applyBillingEvent(fakeDb(member).db, wooviEvent())
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const [a, b] = sentBodies(fetchMock)
    expect(a.event).toBe('membership_renewed')
    expect(b.uuid).toBe(a.uuid)
    expect(b.distinct_id).toBe(a.distinct_id)
    expect(a.timestamp).toBe(PAID_AT)
    expect(b.timestamp).toBe(a.timestamp)
  })

  it('stamps membership_activated with member_since, so a race of two first payments converges', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const memberSince = '2026-10-01T12:00:03.123+00:00'
    // Both payments read member_since=null before their grant; the trigger writes it once.
    const racing = () => {
      const db = fakeDb({})
      db.maybeSingle
        .mockImplementationOnce(async () => ({ data: { member_since: null, paid: false }, error: null }))
        .mockImplementationOnce(async () => ({ data: { member_since: memberSince, paid: true, paid_until: '2999-01-01T00:00:00Z' }, error: null }))
      return db
    }
    await applyBillingEvent(racing().db, wooviEvent())
    await applyBillingEvent(racing().db, wooviEvent({
      provider: 'abacatepay',
      grantKey: 'checkout:bill_other000001',
      audit: { ...wooviEvent().audit, attempt_key: 'checkout:bill_other000001', payment_id: 'bill_other000001', created_at: '2026-10-01T12:00:09Z' },
    }))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const [a, b] = sentBodies(fetchMock)
    expect([a.event, b.event]).toEqual(['membership_activated', 'membership_activated'])
    expect(b.uuid).toBe(a.uuid)
    expect(a.timestamp).toBe(new Date(memberSince).toISOString())
    expect(b.timestamp).toBe(a.timestamp)
  })

  it('sends the same activation uuid for two racing first payments whose post-grant read times out', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    // Both payments see member_since=null before the grant; the read after it never answers.
    const racing = () => {
      const db = fakeDb({})
      db.maybeSingle
        .mockImplementationOnce(async () => ({ data: { member_since: null, paid: false }, error: null }))
        .mockImplementationOnce(() => new Promise(() => {}))
      return db
    }
    const started = Date.now()
    await expect(Promise.all([
      applyBillingEvent(racing().db, wooviEvent()),
      applyBillingEvent(racing().db, wooviEvent({
        provider: 'abacatepay',
        grantKey: 'checkout:bill_other000001',
        audit: { ...wooviEvent().audit, attempt_key: 'checkout:bill_other000001', payment_id: 'bill_other000001', created_at: '2026-10-01T12:00:09Z' },
      })),
    ])).resolves.toEqual(['applied', 'applied'])
    // The grants never wait for the post-grant read: it runs in the background.
    expect(Date.now() - started).toBeLessThan(MEMBERSHIP_AFTER_GRANT_TIMEOUT_MS)
    expect(fetchMock).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: MEMBERSHIP_AFTER_GRANT_TIMEOUT_MS + 2000 })
    const [a, b] = sentBodies(fetchMock)
    expect([a.event, b.event]).toEqual(['membership_activated', 'membership_activated'])
    // Keyed by the account only: no payment, provider or time in the seed.
    expect(a.uuid).toBe(await posthogEventUuid(`membership_activated:${USER_ID}`))
    expect(b.uuid).toBe(a.uuid)
    expect(b.distinct_id).toBe(a.distinct_id)
    // Each fell back to its own payment time; same UTC day, which is what PostHog's dedupe keys on.
    expect([a.timestamp, b.timestamp].sort()).toEqual([PAID_AT, '2026-10-01T12:00:09.000Z'])
    expect(String(a.timestamp).slice(0, 10)).toBe(String(b.timestamp).slice(0, 10))
  }, MEMBERSHIP_AFTER_GRANT_TIMEOUT_MS + 5000)

  it('falls back to the payment time for the activation when the post-grant read fails', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const db = fakeDb({})
    db.maybeSingle
      .mockImplementationOnce(async () => ({ data: { member_since: null, paid: false }, error: null }))
      .mockImplementationOnce(async () => { throw new Error('read failed') })
    await expect(applyBillingEvent(db.db, wooviEvent())).resolves.toBe('applied')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(sentBodies(fetchMock)[0]).toMatchObject({ event: 'membership_activated', timestamp: PAID_AT })
  })

  it('takes the fact time from the provider, never from the send', () => {
    const base = wooviEvent({ audit: { attempt_key: 'k', status: 'approved' } })
    expect(billingEventFactTime(wooviEvent())).toBe(PAID_AT)
    expect(billingEventFactTime({ ...base, analytics: { occurredAt: 1759320000 } })).toBe('2025-10-01T12:00:00.000Z')
    expect(billingEventFactTime({ ...base, provider: 'stripe', providerPatch: { stripe_event_created_at: Date.parse(PAID_AT) / 1000 } })).toBe(PAID_AT)
    expect(billingEventFactTime({ ...base, provider: 'apple', providerPatch: { native_subscription_purchased_at: PAID_AT } })).toBe(PAID_AT)
    // A store removal uses its expiry only once it is in the past.
    const removal = { ...base, provider: 'google' as const, paid: false }
    const now = Date.parse('2026-10-02T00:00:00Z')
    expect(billingEventFactTime({ ...removal, providerPatch: { native_subscription_expires_at: PAID_AT } }, now)).toBe(PAID_AT)
    expect(billingEventFactTime({ ...removal, providerPatch: { native_subscription_expires_at: '2026-11-01T00:00:00Z' } }, now)).toBeUndefined()
    expect(billingEventFactTime(base)).toBeUndefined()
  })

  it('renews an Asaas installment for an existing member, keyed by the payment', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const db = fakeDb({ member_since: '2026-01-01T00:00:00Z', paid: true, paid_until: '2999-01-01T00:00:00Z', plan: 'card' })
    const payment = { id: PAYMENT_ID, status: 'CONFIRMED', value: 9.9, billingType: 'CREDIT_CARD', subscription: 'sub_a1B2c3D4e5F6', confirmedDate: '2026-10-01' }
    await expect(applyAsaasPayment(db.db, payment, { userId: USER_ID, eventType: 'PAYMENT_CONFIRMED', initialPaymentId: 'pay_first0000001' })).resolves.toBe(true)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [body] = sentBodies(fetchMock)
    expect(body).toMatchObject({
      event: 'membership_renewed',
      uuid: await posthogEventUuid(`membership_renewed:asaas:${PAYMENT_ID}`),
      // asaasDate pins a date-only confirmedDate to noon in São Paulo: fixed for this payment.
      timestamp: '2026-10-01T15:00:00.000Z',
      properties: { provider: 'asaas', amount_brl: 9.9, lapsed: false },
    })
    expect(JSON.stringify(body)).not.toContain(PAYMENT_ID)
  })
})

describe('webhook reply with PostHog off or down', () => {
  async function wooviReply(db: ReturnType<typeof fakeDb>) {
    const response = await handleWooviWebhookRequest(new Request('https://example.test/woovi-webhook', {
      method: 'POST',
      body: JSON.stringify({ event: 'OPENPIX:CHARGE_COMPLETED' }),
    }), {
      apiUrl: 'https://api.woovi.com',
      verifyWebhook: async () => true,
      processPayment: async () => {
        const result = await applyBillingEvent(db.db, wooviEvent())
        return { state: result === 'duplicate' ? 'duplicate' as const : 'paid' as const, eventType: 'OPENPIX:CHARGE_COMPLETED' }
      },
    })
    return { status: response.status, text: await response.text() }
  }

  it('answers 200 and grants without the key', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const db = fakeDb({ member_since: null })
    await expect(wooviReply(db)).resolves.toEqual({ status: 200, text: 'ok' })
    expect(db.rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.objectContaining({ p_user_id: USER_ID }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('answers 200 and grants while PostHog is down or hangs', async () => {
    env.POSTHOG_KEY = 'phc_test'
    const down = vi.fn(async () => { throw new TypeError('network down') })
    vi.stubGlobal('fetch', down)
    const first = fakeDb({ member_since: null })
    await expect(wooviReply(first)).resolves.toEqual({ status: 200, text: 'ok' })
    expect(first.rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.anything())
    await vi.waitFor(() => expect(down).toHaveBeenCalledTimes(1))

    const hang = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', hang)
    const started = Date.now()
    await expect(wooviReply(fakeDb({ member_since: null }))).resolves.toEqual({ status: 200, text: 'ok' })
    // The reply does not wait for the PostHog timeout.
    expect(Date.now() - started).toBeLessThan(POSTHOG_TIMEOUT_MS)
    // The background send still starts (after the opt-out read); wait for it, so it cannot land on
    // the fetch of the next test.
    await vi.waitFor(() => expect(hang).toHaveBeenCalledTimes(1))
  })
})

describe('the player opt-out covers every server event (fail-closed)', () => {
  const OPTED_OUT = { [USER_ID]: true }
  const member = { member_since: '2026-01-01T00:00:00Z', paid: true, paid_until: '2999-01-01T00:00:00Z', woovi_customer_id: 'cus_1' }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

  function postHogUp() {
    env.POSTHOG_KEY = 'phc_test'
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  function removalDb(consent?: Record<string, unknown>) {
    const db = fakeDb({}, true, consent)
    db.maybeSingle
      .mockImplementationOnce(async () => ({ data: member, error: null }))
      .mockImplementationOnce(async () => ({ data: { ...member, paid: false, paid_until: null }, error: null }))
    return db
  }

  const removal = () => wooviEvent({
    paid: false,
    eventType: 'OPENPIX:CHARGE_EXPIRED',
    providerPatch: { paid: false },
    ga4: undefined,
    audit: { ...wooviEvent().audit, status: 'canceled' },
  })

  const asaasRenewal = { id: PAYMENT_ID, status: 'CONFIRMED', value: 9.9, billingType: 'CREDIT_CARD', subscription: 'sub_a1B2c3D4e5F6', confirmedDate: '2026-10-01' }
  const asaasOptions = { userId: USER_ID, eventType: 'PAYMENT_CONFIRMED', initialPaymentId: 'pay_first0000001' }

  it('activation: grants and sends nothing for an account that opted out', async () => {
    const fetchMock = postHogUp()
    const optedOut = fakeDb({ member_since: null, paid: false }, true, OPTED_OUT)
    await expect(applyBillingEvent(optedOut.db, wooviEvent())).resolves.toBe('applied')
    await vi.waitFor(() => expect(optedOut.consentRead).toHaveBeenCalledWith('id', [USER_ID]))
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()

    // The same payment for an account that did not opt out still sends.
    await expect(applyBillingEvent(fakeDb({ member_since: null, paid: false }).db, wooviEvent())).resolves.toBe('applied')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(sentBodies(fetchMock)[0].event).toBe('membership_activated')
  })

  it('renewal: sends nothing for an account that opted out, on both grant paths', async () => {
    const fetchMock = postHogUp()
    const optedOut = fakeDb(member, true, OPTED_OUT)
    await expect(applyBillingEvent(optedOut.db, wooviEvent())).resolves.toBe('applied')
    const asaasOptedOut = fakeDb({ ...member, plan: 'card' }, true, OPTED_OUT)
    await expect(applyAsaasPayment(asaasOptedOut.db, asaasRenewal, asaasOptions)).resolves.toBe(true)
    await vi.waitFor(() => {
      expect(optedOut.consentRead).toHaveBeenCalledOnce()
      expect(asaasOptedOut.consentRead).toHaveBeenCalledOnce()
    })
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()

    await applyBillingEvent(fakeDb(member).db, wooviEvent())
    await applyAsaasPayment(fakeDb({ ...member, plan: 'card' }).db, asaasRenewal, asaasOptions)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(sentBodies(fetchMock).map((body) => body.event)).toEqual(['membership_renewed', 'membership_renewed'])
  })

  it('end of access: sends no membership_ended for an account that opted out', async () => {
    const fetchMock = postHogUp()
    const optedOut = removalDb(OPTED_OUT)
    await expect(applyBillingEvent(optedOut.db, removal())).resolves.toBe('preserved')
    await vi.waitFor(() => expect(optedOut.consentRead).toHaveBeenCalledOnce())
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()

    await expect(applyBillingEvent(removalDb().db, removal())).resolves.toBe('preserved')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(sentBodies(fetchMock)[0]).toMatchObject({ event: 'membership_ended', properties: { reason: 'expired' } })
  })

  it('grants but sends nothing when the opt-out read fails, throws, finds no row or an odd value', async () => {
    const fetchMock = postHogUp()
    const failing = [
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: null, error: { code: '57014' } } as never),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockRejectedValueOnce(new TypeError('fetch failed')),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: [], error: null }),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: [{ id: USER_ID, analytics_opt_out: null }], error: null }),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: [{ id: USER_ID, analytics_opt_out: 'false' }], error: null }),
      (db: ReturnType<typeof fakeDb>) => db.consentRead.mockResolvedValueOnce({ data: [{ id: 'someone-else', analytics_opt_out: false }], error: null }),
    ]
    for (const breakRead of failing) {
      const db = fakeDb({ member_since: null, paid: false })
      breakRead(db)
      await expect(applyBillingEvent(db.db, wooviEvent())).resolves.toBe('applied')
      expect(db.rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.objectContaining({ p_user_id: USER_ID }))
      await vi.waitFor(() => expect(db.consentRead).toHaveBeenCalledOnce())
    }
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()
    // The logs say what failed, never whose account it was.
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls)
    expect(logged).toContain('opt-out read failed')
    expect(logged).not.toContain(USER_ID)
  })

  it('gives up on a hanging opt-out read after its budget and sends nothing', async () => {
    const fetchMock = postHogUp()
    const hanging = { from: () => ({ select: () => ({ in: () => new Promise<{ data: unknown; error: unknown }>(() => {}) }) }) }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let settled = false
    const pending = captureForUser(hanging, 'membership_activated', USER_ID, {}).then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(ANALYTICS_CONSENT_TIMEOUT_MS - 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads each account once, in chunks, and a failed chunk only skips its own accounts', async () => {
    const ids = Array.from({ length: ANALYTICS_CONSENT_CHUNK + 50 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    const read = vi.fn(async (_column: string, chunk: string[]) => chunk.includes(ids[0])
      ? { data: null, error: { code: '08006' } }
      : { data: chunk.map((id, i) => ({ id, analytics_opt_out: i % 2 === 1 })), error: null })
    const db = { from: () => ({ select: () => ({ in: read }) }) }
    const consent = await analyticsConsent(db, [...ids, ...ids, ''])
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls.map(([, chunk]) => chunk.length)).toEqual([ANALYTICS_CONSENT_CHUNK, 50])
    expect(consent.failed).toBe(true)
    // First chunk unread: none allowed. Second chunk: only the rows that say false.
    expect([...consent.allowed]).toEqual(ids.slice(ANALYTICS_CONSENT_CHUNK).filter((_, i) => i % 2 === 0))

    const fetchMock = postHogUp()
    const summary = await captureForUsers(db, ids.map((userId) => ({ event: 'division_changed', userId, properties: { season: '2026-10' } })))
    expect(summary).toEqual({ allowed: 25, skipped: ids.length - 25, consentReadFailed: true })
    expect(fetchMock).toHaveBeenCalledTimes(25)
    const allowed = await Promise.all([...consent.allowed].map((id) => analyticsDistinctId(id)))
    expect(sentBodies(fetchMock).map((body) => body.distinct_id).sort()).toEqual(allowed.sort())
  })

  it('counts on a dry run without sending, and reads nothing without the key', async () => {
    const consent = consentDb([USER_ID])
    const captures = [
      { event: 'division_changed', userId: USER_ID },
      { event: 'membership_ended', userId: 'opted-out-account' },
    ]
    await expect(captureForUsers(consent.db, captures)).resolves.toEqual({ allowed: 0, skipped: 0, consentReadFailed: false })
    expect(consent.from).not.toHaveBeenCalled()

    const fetchMock = postHogUp()
    await expect(captureForUsers(consent.db, captures, { dryRun: true })).resolves.toEqual({ allowed: 1, skipped: 1, consentReadFailed: false })
    expect(consent.read).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('scheduled PostHog events', () => {
  it('builds one division_changed per promotion or relegation of the draw', () => {
    const rows = [
      { season_key: '2026-10', user_id: USER_ID, series: 'B', previous_series: 'C', movement: 'promoted', assigned_at: '2026-10-01T03:07:00Z' },
      { season_key: '2026-10', user_id: 'u2', series: 'C', previous_series: 'B', movement: 'relegated', assigned_at: '2026-10-01T03:07:00Z' },
      { season_key: '2026-10', user_id: 'u3', series: 'A', previous_series: 'A', movement: 'stayed', assigned_at: '2026-10-01T03:07:00Z' },
      { season_key: '2026-10', user_id: 'u4', series: 'A', previous_series: null, movement: 'seeded', assigned_at: '2026-10-01T03:07:00Z' },
    ]
    const events = divisionChangeEvents(rows)
    expect(events).toHaveLength(2)
    expect(events[0]).toEqual({
      event: 'division_changed',
      userId: USER_ID,
      uuidSeed: `division_changed:2026-10:${USER_ID}`,
      timestamp: '2026-10-01T03:07:00.000Z',
      properties: { season: '2026-10', from_division: 'C', to_division: 'B', direction: 'promoted' },
    })
    expect(divisionChangeEvents(rows)[0].uuidSeed).toBe(events[0].uuidSeed)
  })

  it('builds membership_ended(expired) for lapsed paid periods and skips refunds and renewals', () => {
    const from = Date.parse('2026-10-01T00:00:00Z')
    const to = Date.parse('2026-10-01T03:00:00Z')
    const events = expiredMembershipEvents([
      { id: USER_ID, paid: true, paid_until: '2026-10-01T01:00:00Z', woovi_customer_id: 'cus_1', email: EMAIL },
      { id: 'refunded', paid: false, paid_until: '2026-10-01T01:00:00Z' },
      { id: 'store', paid: false, paid_until: '2026-10-01T02:00:00Z', native_subscription_status: 'expired', native_store_platform: 'apple', patron_until: '2026-10-01T02:00:00Z' },
      { id: 'renewed', paid: true, paid_until: '2026-11-01T01:00:00Z' },
    ], from, to)
    expect(events.map((e) => e.userId)).toEqual([USER_ID, 'store'])
    expect(events[0]).toEqual({
      event: 'membership_ended',
      userId: USER_ID,
      uuidSeed: `membership_ended:expired:${USER_ID}:${Date.parse('2026-10-01T01:00:00Z')}`,
      timestamp: '2026-10-01T01:00:00.000Z',
      properties: { provider: 'woovi', reason: 'expired', tier: 'member' },
    })
    expect(events[1].properties).toEqual({ provider: 'apple', reason: 'expired', tier: 'patron' })
    expect(JSON.stringify(events.map((e) => e.properties))).not.toContain(EMAIL)
  })

  it('pages through the whole window and reports, instead of hiding, a capped read', async () => {
    const table = Array.from({ length: 25 }, (_, i) => ({ i }))
    const ranges: Array<[number, number]> = []
    const page = async (from: number, to: number) => {
      ranges.push([from, to])
      return { data: table.slice(from, to + 1), error: null }
    }
    await expect(readAllPages(page, 10)).resolves.toEqual({ rows: table, truncated: false })
    expect(ranges).toEqual([[0, 9], [10, 19], [20, 29]])

    // An exact multiple needs one more (empty) page to know it is done.
    await expect(readAllPages(async (from, to) => ({ data: table.slice(0, 20).slice(from, to + 1), error: null }), 10))
      .resolves.toMatchObject({ truncated: false })

    const capped = await readAllPages(page, 10, 2)
    expect(capped.rows).toHaveLength(20)
    expect(capped.truncated).toBe(true)
    expect(POSTHOG_SYNC_MAX_PAGES).toBeGreaterThan(1)

    await expect(readAllPages(async () => ({ data: null, error: { code: '57014' } }), 10)).rejects.toThrow('57014')
  })
})
