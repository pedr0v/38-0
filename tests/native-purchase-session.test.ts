// @vitest-environment jsdom
//
// Store orders, restores and launch syncs belong to the account on screen. Another tab, or a sign-in
// this page has not heard about, can replace the stored session: its token must not register a store
// account for the wrong profile. The store, the accounts and the network are fake.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  const callbacks = { approved: vi.fn(), verified: vi.fn() }
  const order = vi.fn(async (): Promise<unknown> => undefined)
  return {
    stored: { id: 'buyer-a', token: 'token-a' } as { id: string; token: string } | null,
    invoke: vi.fn(),
    callbacks,
    order,
    store: {
      get: vi.fn(() => ({ owned: false, getOffer: () => ({ order, canPurchase: true }) })),
      initialize: vi.fn(async (): Promise<unknown[]> => []),
      manageSubscriptions: vi.fn(async () => undefined),
      register: vi.fn(),
      restorePurchases: vi.fn(async () => undefined),
      update: vi.fn(async () => undefined),
      when: () => callbacks,
    },
  }
})

vi.mock('capacitor-plugin-cdv-purchase', () => ({
  Platform: { APPLE_APPSTORE: 'ios-appstore', GOOGLE_PLAY: 'android-playstore' },
  ProductType: { PAID_SUBSCRIPTION: 'paid subscription' },
  store: fake.store,
}))
vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: {
      getSession: async () => ({
        data: { session: fake.stored && { user: { id: fake.stored.id }, access_token: fake.stored.token } }, error: null,
      }),
    },
    functions: { invoke: fake.invoke },
    rpc: vi.fn(async () => ({ data: null, error: null })),
  }),
}))

const PENDING_PURCHASE = '38-0:membership-purchase-pending'
const A = { id: 'buyer-a', token: 'token-a' }
const B = { id: 'player-b', token: 'token-b' }
// The token each store sync carried. supabase-js sends the stored session's when the call names none.
const synced: (string | undefined)[] = []
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

let restoreRuntime: (() => void) | undefined
async function appleBilling() {
  const { nativeRuntimeOf } = await import('./native-runtime')
  restoreRuntime = nativeRuntimeOf({ store: 'apple' })
  return import('../src/nativeBilling')
}

/** The store confirms a receipt: the last step of an order, a restore or a launch refresh. */
async function verifiedReceipt() {
  const verified = fake.callbacks.verified.mock.calls.at(-1)![0] as (receipt: { finish: () => void }) => void
  const receipt = { finish: vi.fn() }
  verified(receipt)
  await flush()
  return receipt
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  synced.length = 0
  fake.stored = A
  fake.callbacks.approved.mockReturnValue(fake.callbacks)
  fake.callbacks.verified.mockReturnValue(fake.callbacks)
  fake.invoke.mockImplementation(async (name: string, options?: { headers?: { Authorization: string } }) => {
    if (name === 'native-store-sync') synced.push(options?.headers?.Authorization.replace('Bearer ', '') ?? fake.stored?.token)
    return { data: {}, error: null }
  })
})
afterEach(() => {
  restoreRuntime?.()
  restoreRuntime = undefined
})

describe('a store order', () => {
  it('registers the store account of the session on screen, then orders', async () => {
    const billing = await appleBilling()
    await expect(billing.startNativeCheckout('monthly', A.id)).resolves.toEqual({ ok: true })
    expect(synced).toEqual(['token-a'])
    expect(fake.order).toHaveBeenCalledOnce()
  })

  it('is not placed while another account is the stored session', async () => {
    const billing = await appleBilling()
    fake.stored = B
    const result = await billing.startNativeCheckout('monthly', A.id)
    expect(synced).toEqual([])
    expect(fake.order).not.toHaveBeenCalled()
    expect(result).toEqual({ ok: false, error: 'session-unavailable' })
    expect(localStorage.getItem(PENDING_PURCHASE)).toBeNull()
    expect(billing.nativeStoreBusy()).toBe(false)
  })

  it('is not placed for A when B takes the screen while the account is being registered', async () => {
    const billing = await appleBilling()
    fake.invoke.mockImplementationOnce(async () => {
      fake.stored = B
      billing.setNativeStoreUserId(B.id)
      return { data: {}, error: null }
    })
    const result = await billing.startNativeCheckout('monthly', A.id)
    expect(fake.order).not.toHaveBeenCalled()
    expect(result).toEqual({ ok: false, error: 'session-unavailable' })
    expect(localStorage.getItem(PENDING_PURCHASE)).toBeNull()
  })
})

describe('a store sync', () => {
  it('goes with the token of the session on screen', async () => {
    const billing = await appleBilling()
    await expect(billing.syncNativePurchases(A.id)).resolves.toEqual({ ok: true })
    // Named in the request: the stored session can change between the check and the send.
    expect(fake.invoke).toHaveBeenCalledExactlyOnceWith('native-store-sync', { body: {}, headers: { Authorization: 'Bearer token-a' } })
  })

  it('registers nothing for another stored account, and works once the session on screen is back', async () => {
    const billing = await appleBilling()
    fake.stored = B
    const refused = await billing.syncNativePurchases(A.id)
    expect(synced).toEqual([])
    expect(refused).toEqual({ ok: false, error: 'session-unavailable' })
    fake.stored = A
    await expect(billing.syncNativePurchases(A.id)).resolves.toEqual({ ok: true })
    expect(synced).toEqual(['token-a'])
  })

  it('of A that ends after B took the screen registers nothing', async () => {
    const billing = await appleBilling()
    fake.store.update.mockImplementationOnce(async () => {
      fake.stored = B
      billing.setNativeStoreUserId(B.id)
      return undefined
    })
    const refused = await billing.syncNativePurchases(A.id)
    expect(synced).toEqual([])
    expect(refused).toEqual({ ok: false, error: 'session-unavailable' })
  })
})

describe('a confirmed receipt', () => {
  it('of the launch, before an account is on screen, syncs with the stored session', async () => {
    const billing = await appleBilling()
    const announced = vi.fn()
    window.addEventListener(billing.NATIVE_PURCHASE_SYNCED, announced, { once: true })
    // The prices open the store before the profile is loaded.
    await billing.nativePriceLabel('monthly')
    const receipt = await verifiedReceipt()
    expect(receipt.finish).toHaveBeenCalledOnce()
    expect(synced).toEqual(['token-a'])
    expect(announced).toHaveBeenCalledOnce()
  })

  it('syncs the account that bought and counts the purchase', async () => {
    const billing = await appleBilling()
    await billing.startNativeCheckout('monthly', A.id)
    synced.length = 0
    const receipt = await verifiedReceipt()
    expect(receipt.finish).toHaveBeenCalledOnce()
    expect(synced).toEqual(['token-a'])
    expect(localStorage.getItem(PENDING_PURCHASE)).toBeNull()
    expect(billing.nativeStoreBusy()).toBe(false)
  })

  it('is finished without registering another stored account, and the next sync of the buyer links it', async () => {
    const billing = await appleBilling()
    await billing.startNativeCheckout('monthly', A.id)
    synced.length = 0
    fake.stored = B
    const receipt = await verifiedReceipt()
    expect(receipt.finish).toHaveBeenCalledOnce()
    expect(synced).toEqual([])
    expect(localStorage.getItem(PENDING_PURCHASE)).not.toBeNull()
    expect(billing.nativeStoreBusy()).toBe(false)

    fake.stored = A
    await expect(billing.syncNativePurchases(A.id)).resolves.toEqual({ ok: true })
    expect(synced).toEqual(['token-a'])
  })
})
