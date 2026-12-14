// @vitest-environment jsdom
//
// How a store order ends besides the store's own errors (#336 QA on iOS): a second purchase on a
// store account that already holds the plan hung for minutes behind StoreKit's "You're currently
// subscribed to this", and a receipt our validator refused read as "no active subscription".
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  const order = vi.fn(async (): Promise<unknown> => undefined)
  const callbacks = { approved: vi.fn(), verified: vi.fn() }
  callbacks.approved.mockReturnValue(callbacks)
  callbacks.verified.mockReturnValue(callbacks)
  const product = { owned: false as boolean | undefined, canPurchase: true as boolean | undefined }
  return {
    invoke: vi.fn(),
    order,
    product,
    store: {
      validator: undefined as undefined | ((receipt: unknown, callback: (payload: { ok: boolean }) => void) => void),
      get: vi.fn(() => ({ owned: product.owned, getOffer: () => ({ order, canPurchase: product.canPurchase }) })),
      initialize: vi.fn(async () => []),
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
    auth: { getSession: async () => ({ data: { session: { user: { id: 'synthetic-order-account' } } } }) },
    functions: { invoke: fake.invoke },
    rpc: vi.fn(async () => ({ data: null, error: null })),
  }),
}))

let restoreRuntime: (() => void) | undefined

async function appleBilling() {
  const { nativeRuntimeOf } = await import('./native-runtime')
  restoreRuntime = nativeRuntimeOf({ store: 'apple' })
  return import('../src/nativeBilling')
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  fake.product.owned = false
  fake.product.canPurchase = true
  fake.store.validator = undefined
  fake.order.mockImplementation(async () => undefined)
  fake.invoke.mockResolvedValue({ data: {}, error: null })
})

afterEach(() => {
  vi.useRealTimers()
  restoreRuntime?.()
  restoreRuntime = undefined
})

describe('native store orders', () => {
  it.each([
    { owned: true, canPurchase: true },
    { owned: false, canPurchase: false },
  ])('sells nothing to a store account that already holds the plan (owned $owned, canPurchase $canPurchase)', async (state) => {
    Object.assign(fake.product, state)
    const billing = await appleBilling()

    await expect(billing.startNativeCheckout('monthly', 'synthetic-order-account')).resolves.toEqual({
      ok: false, error: billing.NATIVE_ALREADY_SUBSCRIBED, code: billing.NATIVE_ALREADY_SUBSCRIBED,
    })
    expect(fake.order).not.toHaveBeenCalled()
    expect(billing.nativeStoreBusy()).toBe(false)
  })

  it('orders when the plugin does not say whether the plan is owned', async () => {
    fake.product.owned = undefined
    fake.product.canPurchase = undefined
    const billing = await appleBilling()

    await expect(billing.startNativeCheckout('annual', 'synthetic-order-account')).resolves.toEqual({ ok: true })
    expect(fake.order).toHaveBeenCalledOnce()
  })

  it('stops waiting for a store that never answers the order, and keeps the update hold for the purchase chain', async () => {
    let ordered: () => void = () => {}
    const orderPlaced = new Promise<void>((resolve) => { ordered = resolve })
    fake.order.mockImplementationOnce(() => {
      ordered()
      return new Promise(() => {})
    })
    const billing = await appleBilling()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const result = billing.startNativeCheckout('monthly', 'synthetic-order-account')
    await orderPlaced
    await vi.advanceTimersByTimeAsync(billing.NATIVE_ORDER_TIMEOUT_MS - 1)
    let settled = false
    void result.then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    await expect(result).resolves.toEqual({ ok: false, error: billing.NATIVE_ORDER_TIMEOUT, code: billing.NATIVE_ORDER_TIMEOUT })
    // The order may still end: the verified chain (or its deadline) releases the OTA hold.
    expect(billing.nativeStoreBusy()).toBe(true)
  })

  it('remembers when our validator refuses a receipt, and waits for its answer', async () => {
    let answer: (value: unknown) => void = () => {}
    fake.invoke.mockImplementation((name: string) => name === 'native-store-validate'
      ? new Promise((resolve) => { answer = resolve })
      : Promise.resolve({ data: {}, error: null }))
    const billing = await appleBilling()
    await billing.restoreNativePurchases('synthetic-order-account')
    expect(fake.store.validator).toBeTypeOf('function')

    const since = Date.now()
    const callback = vi.fn()
    fake.store.validator!({ id: 'synthetic-receipt' }, callback)
    let waited = false
    const settled = billing.nativeValidationSettled(5_000).then(() => { waited = true })
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(waited).toBe(false)
    expect(billing.nativeValidationFailedSince(since)).toBe(false)

    answer({ data: null, error: { message: 'Edge Function returned a non-2xx status code' } })
    await settled
    expect(callback).toHaveBeenCalledWith({ ok: false, message: 'Edge Function returned a non-2xx status code' })
    expect(billing.nativeValidationFailedSince(since)).toBe(true)
    expect(billing.nativeValidationFailedSince(Date.now() + 1)).toBe(false)
  })

  it('does not count a confirmed receipt as a refusal', async () => {
    fake.invoke.mockImplementation(async (name: string) => name === 'native-store-validate'
      ? { data: { validator: { ok: true, data: { id: 'synthetic' } } }, error: null }
      : { data: {}, error: null })
    const billing = await appleBilling()
    await billing.restoreNativePurchases('synthetic-order-account')

    const since = Date.now()
    const callback = vi.fn()
    fake.store.validator!({ id: 'synthetic-receipt' }, callback)
    await billing.nativeValidationSettled(1_000)
    expect(callback).toHaveBeenCalledWith({ ok: true, data: { id: 'synthetic' } })
    expect(billing.nativeValidationFailedSince(since)).toBe(false)
  })
})
