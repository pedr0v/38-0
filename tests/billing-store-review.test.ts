// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import products from '../src/nativeStoreProducts.json'
import { STORELESS_NATIVE } from './native-runtime'

const fake = vi.hoisted(() => {
  const order = vi.fn(async () => undefined)
  const callbacks = { approved: vi.fn(), verified: vi.fn() }
  callbacks.approved.mockReturnValue(callbacks)
  callbacks.verified.mockReturnValue(callbacks)
  return {
    invoke: vi.fn(),
    order,
    store: {
      get: vi.fn(() => ({ getOffer: () => ({ order }) })),
      initialize: vi.fn(async () => []),
      manageSubscriptions: vi.fn(async () => undefined),
      register: vi.fn(),
      restorePurchases: vi.fn(async () => undefined),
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
    auth: { getSession: async () => ({ data: { session: { user: { id: 'synthetic-review-account' } } } }) },
    functions: { invoke: fake.invoke },
    rpc: vi.fn(async () => ({ data: null, error: null })),
  }),
}))

let restoreRuntime: (() => void) | undefined

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  // A web rail is available so an accidental native fallback reaches the spy.
  vi.stubEnv('VITE_STRIPE_PRICE_USD', 'price_synthetic_usd')
  vi.stubEnv('VITE_ASAAS_ENABLED', '')
  vi.stubEnv('VITE_ABACATEPAY_ENABLED', '')
  fake.invoke.mockResolvedValue({ data: { url: location.href }, error: null })
})

afterEach(() => {
  restoreRuntime?.()
  restoreRuntime = undefined
  vi.unstubAllEnvs()
})

describe('store release billing routing', () => {
  it.each([
    { device: 'iOS', store: 'apple', platform: 'ios-appstore' },
    { device: 'Android', store: 'google', platform: 'android-playstore' },
  ] as const)('orders, restores and manages through the $device store adapter', async ({ store, platform }) => {
    const { nativeRuntimeOf } = await import('./native-runtime')
    restoreRuntime = nativeRuntimeOf({ store })
    const { manageSubscription, startCheckout } = await import('../src/billing')
    const { restoreNativePurchases } = await import('../src/nativeBilling')

    await expect(startCheckout('card-annual')).resolves.toEqual({ ok: true })
    expect(fake.store.initialize).toHaveBeenCalledExactlyOnceWith([platform])
    expect(fake.store.get).toHaveBeenCalledExactlyOnceWith(products[store].annual, platform)
    expect(fake.order).toHaveBeenCalledOnce()
    expect(fake.invoke).toHaveBeenCalledWith('native-store-sync', { body: {} })

    await expect(restoreNativePurchases('synthetic-review-account')).resolves.toEqual({ ok: true })
    expect(fake.store.restorePurchases).toHaveBeenCalledOnce()
    expect(fake.order).toHaveBeenCalledOnce()
    await expect(manageSubscription(store)).resolves.toEqual({ ok: true })
    expect(fake.store.manageSubscriptions).toHaveBeenCalledExactlyOnceWith(platform)
    expect(fake.invoke.mock.calls.map(([name]) => name)).not.toContain('create-portal')
    expect(fake.invoke.mock.calls.map(([name]) => name)).not.toContain('create-checkout')
  })

  it.each(STORELESS_NATIVE)('rejects checkout and keeps Stripe cancellation in place in a storeless shell ($bridge bridge)', async (runtime) => {
    const { nativeRuntimeOf } = await import('./native-runtime')
    restoreRuntime = nativeRuntimeOf(runtime)
    const { manageSubscription, startCheckout } = await import('../src/billing')
    const { restoreNativePurchases } = await import('../src/nativeBilling')
    const before = location.href

    await expect(startCheckout('card-annual')).resolves.toMatchObject({ ok: false })
    await expect(startCheckout('card', { trial: true })).resolves.toMatchObject({ ok: false })
    expect(fake.invoke).not.toHaveBeenCalled()
    await expect(restoreNativePurchases()).resolves.toEqual({ ok: false, error: 'native-billing-unavailable' })
    await expect(manageSubscription('stripe')).resolves.toMatchObject({ ok: true, canceled: true })
    expect(fake.invoke).toHaveBeenCalledExactlyOnceWith('stripe-cancel', { body: {} })
    expect(fake.store.initialize).not.toHaveBeenCalled()
    expect(fake.order).not.toHaveBeenCalled()
    expect(location.href).toBe(before)
  })
})

it('keeps the store closed when the session changes during initialization', async () => {
  const { nativeRuntimeOf } = await import('./native-runtime')
  restoreRuntime = nativeRuntimeOf({ store: 'apple' })
  const { manageSubscription } = await import('../src/billing')
  let current = true
  fake.store.initialize.mockImplementationOnce(async () => {
    current = false
    return []
  })
  const result = await manageSubscription('apple', {
    userId: 'synthetic-review-account', isCurrent: () => current,
  })
  expect(fake.store.manageSubscriptions).not.toHaveBeenCalled()
  expect(result.ok).toBe(false)
})
