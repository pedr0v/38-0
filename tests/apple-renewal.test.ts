// Whether an App Store subscription renews, on the profile (`native_subscription_renews`).
//
// Before this rule the two App Store functions only ever wrote false (on a refund or an expiry) and
// left the column alone for a running subscription. A player whose subscription expired and who
// subscribed again kept that false, and the account read "Cancelada" while the App Store charged
// every month. The functions now ask the App Store for `autoRenewStatus` and write true or false.
//
// The real entrypoints run here over one profile and a fake App Store (tests/apple-store-world.ts).
// tests/apple-renewal-screens.test.tsx follows the same profile to the account drawer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  appleApiHosts, appleAutoRenewStatus, appleSubscriptionRenews, type AppleSubscriptionFacts,
} from '../supabase/functions/_shared/appleRenewal'
import {
  APPLE_USER, DAY_MS, ORIGINAL_TRANSACTION, appleStoreWorld, jws, type AppleStatusFault, type Row,
} from './apple-store-world'

const NOW = Date.parse('2026-11-20T15:00:00Z')
const PRODUCTION = 'https://api.storekit.itunes.apple.com'
const SANDBOX = 'https://api.storekit-sandbox.itunes.apple.com'

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** One subscription of a Get All Subscription Statuses answer. */
function lastTransaction(originalTransactionId: string, renewalInfo?: Row) {
  return { originalTransactionId, status: 1, ...(renewalInfo ? { signedRenewalInfo: jws(renewalInfo) } : {}) }
}
const statuses = (...lastTransactions: Row[]) => ({ data: [{ subscriptionGroupIdentifier: '21500001', lastTransactions }] })

describe('appleAutoRenewStatus: the answer of Get All Subscription Statuses', () => {
  it.each([
    ['on', 1, true],
    ['off', 0, false],
  ])('reads a renewal that is %s', (_case, autoRenewStatus, renews) => {
    expect(appleAutoRenewStatus(statuses(lastTransaction('sub-1', { autoRenewStatus })), 'sub-1')).toBe(renews)
  })

  it('reads the subscription of the transaction among the others of the customer', () => {
    const answer = {
      data: [
        { lastTransactions: [lastTransaction('sub-old', { autoRenewStatus: 0 })] },
        { lastTransactions: [lastTransaction('sub-other', { autoRenewStatus: 0 }), lastTransaction('sub-1', { autoRenewStatus: 1 })] },
      ],
    }
    expect(appleAutoRenewStatus(answer, 'sub-1')).toBe(true)
    expect(appleAutoRenewStatus(answer, 'sub-old')).toBe(false)
  })

  it.each([
    ['another subscription only', statuses(lastTransaction('sub-2', { autoRenewStatus: 1 })), 'sub-1'],
    ['the subscription without its renewal info', statuses(lastTransaction('sub-1')), 'sub-1'],
    ['a renewal info without the status', statuses(lastTransaction('sub-1', { autoRenewProductId: 'ios_member_monthly' })), 'sub-1'],
    ['a status that is neither 0 nor 1', statuses(lastTransaction('sub-1', { autoRenewStatus: '1' })), 'sub-1'],
    ['a renewal info that is not a JWS', statuses({ originalTransactionId: 'sub-1', signedRenewalInfo: 'nonsense' }), 'sub-1'],
    ['no subscription at all', { data: [] }, 'sub-1'],
    ['an error body', { errorCode: 4040010, errorMessage: 'Transaction id not found.' }, 'sub-1'],
    ['nothing', null, 'sub-1'],
    ['a transaction without its subscription id', statuses(lastTransaction('sub-1', { autoRenewStatus: 1 })), undefined],
    ['a transaction and an answer that both lack the subscription id', statuses({ status: 1, signedRenewalInfo: jws({ autoRenewStatus: 1 }) }), undefined],
  ])('does not say for %s', (_case, answer, original) => {
    expect(appleAutoRenewStatus(answer, original)).toBeUndefined()
  })
})

describe('appleSubscriptionRenews: the value of native_subscription_renews', () => {
  const running: AppleSubscriptionFacts = {
    transactionId: 'tx-7', originalTransactionId: 'sub-1', environment: 'Production',
    expiresMs: NOW + 20 * DAY_MS, purchasedMs: NOW - 10 * DAY_MS, revoked: false,
  }
  const jwt = async () => 'app-store-token'
  const answering = (autoRenewStatus: number) => vi.fn<typeof fetch>(async () =>
    new Response(JSON.stringify(statuses(lastTransaction('sub-1', { autoRenewStatus })))))

  it.each([
    ['on', 1, true],
    ['off', 0, false],
  ])('is what the App Store says for a running subscription whose renewal is %s', async (_case, autoRenewStatus, renews) => {
    const fetchImpl = answering(autoRenewStatus)
    expect(await appleSubscriptionRenews(running, { jwt, fetchImpl })).toBe(renews)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(`${PRODUCTION}/inApps/v1/subscriptions/tx-7`)
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer app-store-token')
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([
    ['a refunded purchase', { revoked: true }],
    ['a period that ended', { expiresMs: NOW - 1 }],
    ['a period that ends now', { expiresMs: NOW }],
    ['a refunded purchase bought a minute ago', { revoked: true, purchasedMs: NOW - 60_000 }],
  ])('is false without asking the App Store for %s', async (_case, facts) => {
    const fetchImpl = answering(1)
    expect(await appleSubscriptionRenews({ ...running, ...facts }, { jwt, fetchImpl })).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('asks the sandbox alone about a sandbox transaction, and the sandbox second about any other', async () => {
    expect(appleApiHosts('Sandbox')).toEqual([SANDBOX])
    expect(appleApiHosts('Production')).toEqual([PRODUCTION, SANDBOX])
    expect(appleApiHosts(undefined)).toEqual([PRODUCTION, SANDBOX])

    const sandboxOnly = answering(0)
    expect(await appleSubscriptionRenews({ ...running, environment: 'Sandbox' }, { jwt, fetchImpl: sandboxOnly })).toBe(false)
    expect(sandboxOnly.mock.calls.map(([url]) => url)).toEqual([`${SANDBOX}/inApps/v1/subscriptions/tx-7`])

    // A transaction the production host does not know (404) is asked from the sandbox.
    const second = vi.fn<typeof fetch>(async (url) => String(url).startsWith(SANDBOX)
      ? new Response(JSON.stringify(statuses(lastTransaction('sub-1', { autoRenewStatus: 1 }))))
      : new Response(JSON.stringify({ errorCode: 4040010 }), { status: 404 }))
    expect(await appleSubscriptionRenews({ ...running, environment: undefined }, { jwt, fetchImpl: second })).toBe(true)
    expect(second.mock.calls.map(([url]) => url)).toEqual([
      `${PRODUCTION}/inApps/v1/subscriptions/tx-7`, `${SANDBOX}/inApps/v1/subscriptions/tx-7`,
    ])
  })

  // The read decides a label, never access: every failure answers, and none throws.
  const failures: Array<[string, () => typeof fetch, string, (() => Promise<string>)?]> = [
    ['the App Store answers 500', () => async () => new Response(JSON.stringify({ errorCode: 5000000 }), { status: 500 }), 'http-500:5000000'],
    ['the App Store answers 429 with no body', () => async () => new Response('', { status: 429 }), 'http-429'],
    ['the request fails', () => async () => { throw new TypeError('fetch failed: Bearer app-store-token') }, 'TypeError'],
    ['the answer does not hold the subscription', () => async () => new Response(JSON.stringify(statuses(lastTransaction('sub-2', { autoRenewStatus: 0 })))), 'subscription-not-in-answer'],
    ['the answer is not JSON', () => async () => new Response('<html>'), 'subscription-not-in-answer'],
    ['the App Store key is not configured', () => async () => new Response('{}'), 'Error', async () => { throw new Error('apple-iap-not-configured') }],
    // The fake never answers: it ends when the read gives up.
    ['the App Store does not answer in time', () => (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    }), 'TimeoutError'],
  ]

  it.each(failures)('leaves the profile as it is when %s', async (_case, fetchOf, reason, failingJwt) => {
    const renews = await appleSubscriptionRenews(running, { jwt: failingJwt ?? jwt, fetchImpl: fetchOf(), timeoutMs: 40 })
    expect(renews).toBeUndefined()
    expect(warn).toHaveBeenCalledWith('[apple-renewal] status read failed', reason)
    // The log never carries the App Store token.
    expect(JSON.stringify(warn.mock.calls)).not.toContain('app-store-token')
  })

  it('does not ask the sandbox once production answered, with or without the subscription', async () => {
    const other = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(statuses(lastTransaction('sub-2', { autoRenewStatus: 0 })))))
    expect(await appleSubscriptionRenews(running, { jwt, fetchImpl: other })).toBeUndefined()
    expect(other.mock.calls.map(([url]) => url)).toEqual([`${PRODUCTION}/inApps/v1/subscriptions/tx-7`])
    expect(warn).toHaveBeenCalledWith('[apple-renewal] status read failed', 'subscription-not-in-answer')
  })

  it.each(failures)('writes a transaction just bought as renewing when %s', async (_case, fetchOf, _reason, failingJwt) => {
    const justBought = { ...running, purchasedMs: NOW - 2 * 60_000 }
    expect(await appleSubscriptionRenews(justBought, { jwt: failingJwt ?? jwt, fetchImpl: fetchOf(), timeoutMs: 40 })).toBe(true)
  })

  it('counts as just bought only the hour around the charge', async () => {
    const down = (): typeof fetch => async () => new Response('', { status: 503 })
    const at = (purchasedMs: number | undefined) => appleSubscriptionRenews({ ...running, purchasedMs }, { jwt, fetchImpl: down() })
    const HOUR = 60 * 60 * 1000
    expect(await at(NOW - HOUR)).toBe(true)
    expect(await at(NOW - HOUR - 1)).toBeUndefined()
    // The App Store charges a renewal shortly before its period starts.
    expect(await at(NOW + 30 * 60_000)).toBe(true)
    expect(await at(NOW + HOUR + 1)).toBeUndefined()
    // A date outside the Date range, which the grant path already tolerates.
    expect(await at(1e300)).toBeUndefined()
    expect(await at(undefined)).toBeUndefined()
  })

  it('gives up both hosts within one deadline', async () => {
    vi.useRealTimers()
    const hanging = vi.fn<typeof fetch>((_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    }))
    const started = performance.now()
    expect(await appleSubscriptionRenews({ ...running, expiresMs: Date.now() + DAY_MS, purchasedMs: 0 }, { jwt, fetchImpl: hanging, timeoutMs: 60 })).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(hanging).toHaveBeenCalledTimes(1)
  })
})

// The plans the App Store sells: the Patrono of the card, and Member.
describe.each([
  ['Patrono', 'ios_patron_monthly'],
  ['Member', 'ios_member_monthly'],
])('an App Store %s subscription (%s) on the profile', (_tier, productId) => {
  /** The profile an expiry left: the subscription ended a month ago and the webhook wrote false. */
  const expired = (): Row => ({
    paid: false, paid_until: new Date(NOW - 30 * DAY_MS).toISOString(), renews_at: new Date(NOW - 30 * DAY_MS).toISOString(),
    patron_until: productId.startsWith('ios_patron_') ? new Date(NOW - 30 * DAY_MS).toISOString() : null,
    native_store_platform: 'apple', native_subscription_product_id: productId,
    native_subscription_status: 'expired', native_subscription_renews: false,
    native_subscription_expires_at: new Date(NOW - 30 * DAY_MS).toISOString(),
    native_subscription_purchased_at: new Date(NOW - 60 * DAY_MS).toISOString(),
    apple_original_transaction_id: ORIGINAL_TRANSACTION, apple_transaction_id: '2000000123450001',
  })
  const ENDS = NOW + 3 * DAY_MS
  const renewal = (fields: Row = {}): Row => ({
    transactionId: '2000000123459999', productId, purchaseDate: NOW - 27 * DAY_MS, expiresDate: ENDS, ...fields,
  })

  it.each([
    ['the webhook hears of the new period', 'notify'],
    ['the app validates the new purchase before any notification', 'validate'],
  ] as const)('writes true over the false of an old expiry when %s', async (_case, path) => {
    const world = appleStoreWorld(expired())
    const reply = await world[path](world.transaction(renewal()))
    expect(reply.status).toBe(200)
    expect(world.profile).toMatchObject({
      paid: true,
      native_subscription_renews: true,
      native_subscription_expires_at: new Date(ENDS).toISOString(),
      apple_transaction_id: '2000000123459999',
    })
    // One status read, about the verified transaction, with the function's own App Store token.
    expect(world.apple.statusReads().map((request) => request.url)).toEqual([`${PRODUCTION}/inApps/v1/subscriptions/2000000123459999`])
    expect(world.apple.statusReads()[0].authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)
  })

  it.each([
    ['a notification', 'notify'],
    ['the app, when it checks its receipts', 'validate'],
  ] as const)('writes false when the player turned the renewal off in the App Store, through %s', async (_case, path) => {
    const world = appleStoreWorld(expired())
    const tx = world.transaction(renewal())
    await world.validate(tx)
    expect(world.profile.native_subscription_renews).toBe(true)

    world.apple.autoRenew = false
    const reply = path === 'notify' ? await world.notify(tx, 'DID_CHANGE_RENEWAL_STATUS') : await world.validate(tx)
    expect(reply.status).toBe(200)
    // The period already paid stays: only the renewal changed.
    expect(world.profile).toMatchObject({
      paid: true, native_subscription_renews: false, native_subscription_expires_at: new Date(ENDS).toISOString(),
    })

    // And back to true when the player turns it on again.
    world.apple.autoRenew = true
    if (path === 'notify') await world.notify(tx, 'DID_CHANGE_RENEWAL_STATUS')
    else await world.validate(tx)
    expect(world.profile).toMatchObject({ paid: true, native_subscription_renews: true })
  })

  it('reads the state from the App Store, not from the body of the notification', async () => {
    const world = appleStoreWorld(expired())
    const tx = world.transaction(renewal())
    // A notification delivered late: it still says that the renewal is off, and the player turned it on since.
    await world.notify(tx, 'DID_CHANGE_RENEWAL_STATUS', { autoRenewStatus: 0 })
    expect(world.profile.native_subscription_renews).toBe(true)

    world.apple.autoRenew = false
    await world.notify(tx, 'DID_CHANGE_RENEWAL_STATUS', { autoRenewStatus: 1 })
    expect(world.profile.native_subscription_renews).toBe(false)
  })

  it.each([
    // The same transaction, read a minute after its period ended.
    ['the period ended', ENDS + 60_000, {}, 'EXPIRED', 'expired'],
    ['Apple refunded the purchase', NOW + DAY_MS, { revocationDate: NOW + DAY_MS - 60_000 }, 'REFUND', 'revoked'],
  ])('writes false, without a status read, when %s', async (_case, later, fields, notificationType, status) => {
    const world = appleStoreWorld(expired())
    await world.notify(world.transaction(renewal()))
    expect(world.profile).toMatchObject({ paid: true, native_subscription_renews: true })
    const readsBefore = world.apple.statusReads().length

    vi.setSystemTime(later)
    const ended = world.transaction(renewal(fields))
    expect((await world.notify(ended, notificationType)).status).toBe(200)
    expect(world.profile).toMatchObject({ paid: false, native_subscription_renews: false, native_subscription_status: status })
    // The app, opened after that, validates the same receipt.
    world.profile.native_subscription_renews = null
    expect((await world.validate(ended)).status).toBe(200)
    expect(world.profile).toMatchObject({ paid: false, native_subscription_renews: false })
    expect(world.apple.statusReads()).toHaveLength(readsBefore)
  })

  // An ended period is written as false without asking the App Store, so the false of an older
  // period must never land on the period that runs. applyBillingEvent drops the store columns of an
  // event older than the paid period of the profile (preserveNewerNativeEntitlementFields), and
  // `native_subscription_renews` is one of them.
  describe.each([
    ['ended', 'EXPIRED', {}],
    ['was refunded', 'REFUND', { revocationDate: NOW - 40 * DAY_MS }],
  ])('when an older period that %s is heard of after the running one', (_case, notificationType, fields) => {
    it.each([
      ['a notification delivered late', 'notify'],
      ['the app, validating an old receipt', 'validate'],
    ] as const)('keeps the renewal of the running period, through %s', async (_through, path) => {
      const world = appleStoreWorld(expired())
      await world.notify(world.transaction(renewal()))
      expect(world.profile).toMatchObject({ paid: true, native_subscription_renews: true })
      const readsBefore = world.apple.statusReads().length

      const older = world.transaction({
        transactionId: '2000000123450001', productId, purchaseDate: NOW - 60 * DAY_MS, expiresDate: NOW - 30 * DAY_MS, ...fields,
      })
      world.profileWrites.length = 0
      const reply = path === 'notify' ? await world.notify(older, notificationType) : await world.validate(older)
      expect(reply.status).toBe(200)
      expect(world.profileWrites).toHaveLength(1)
      expect(world.profileWrites[0]).not.toHaveProperty('native_subscription_renews')
      expect(world.profile).toMatchObject({
        paid: true,
        native_subscription_renews: true,
        native_subscription_expires_at: new Date(ENDS).toISOString(),
        apple_transaction_id: '2000000123459999',
      })
      expect(world.apple.statusReads()).toHaveLength(readsBefore)
    })
  })

  const faults: AppleStatusFault[] = ['error', 'unreachable', 'other-subscription', 'no-renewal-info']

  // Fail-open: the status read is about a label. The payment becomes access whatever it answers.
  describe.each(faults)('when the status read fails (%s)', (fault) => {
    it.each(['notify', 'validate'] as const)('still grants the period and leaves the renewal as the profile has it (%s)', async (path) => {
      const world = appleStoreWorld(expired())
      const tx = world.transaction(renewal())
      await world.validate(tx)
      world.apple.autoRenew = false
      await world.validate(tx)
      expect(world.profile.native_subscription_renews).toBe(false)

      world.apple.statusFault = fault
      world.profileWrites.length = 0
      const reply = await world[path](tx)
      expect(reply.status).toBe(200)
      expect(reply.body.paid).toBe(true)
      expect(world.profileWrites).toHaveLength(1)
      expect(world.profileWrites[0]).toMatchObject({ id: APPLE_USER, paid: true })
      expect(world.profileWrites[0]).not.toHaveProperty('native_subscription_renews')
      expect(world.profile).toMatchObject({ paid: true, native_subscription_renews: false })
      expect(warn).toHaveBeenCalledWith('[apple-renewal] status read failed', expect.any(String))
    })

    it.each(['notify', 'validate'] as const)('writes a purchase made minutes ago as renewing, over the false of an old expiry (%s)', async (path) => {
      const world = appleStoreWorld(expired())
      world.apple.statusFault = fault
      const reply = await world[path](world.transaction(renewal({ purchaseDate: NOW - 5 * 60_000, expiresDate: NOW + 30 * DAY_MS })))
      expect(reply.status).toBe(200)
      expect(world.profile).toMatchObject({ paid: true, native_subscription_renews: true })
    })
  })

  it.each(['notify', 'validate'] as const)('asks the sandbox alone about a TestFlight purchase (%s)', async (path) => {
    const world = appleStoreWorld()
    world.apple.autoRenew = false
    expect((await world[path](world.transaction(renewal({ environment: 'Sandbox' })))).status).toBe(200)
    expect(world.profile).toMatchObject({ paid: true, native_subscription_renews: false })
    expect(world.apple.statusReads().map((request) => request.url)).toEqual([`${SANDBOX}/inApps/v1/subscriptions/2000000123459999`])
  })
})
