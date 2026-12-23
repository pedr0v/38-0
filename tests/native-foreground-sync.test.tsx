// @vitest-environment jsdom
//
// The store app asks the server for the membership when it comes back to the foreground, at most once a
// minute per account. The real AuthProvider and nativeBilling run here; the store plugin, the app
// events, the accounts and the clock are fake.
import './dom-setup'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

const fake = vi.hoisted(() => {
  // Installed once per page, by the first test that opens the store.
  let receiptVerified: ((receipt: { finish: () => void }) => void) | null = null
  const receiptEvents = {
    approved: () => receiptEvents,
    verified: (handler: typeof receiptVerified) => { receiptVerified = handler; return receiptEvents },
  }
  return {
    verifyReceipt: () => receiptVerified!({ finish: () => {} }),
    stored: null as unknown,
    authChanged: null as ((event: string, session: unknown) => void) | null,
    stateListeners: new Set<(state: { isActive: boolean }) => void>(),
    invoke: vi.fn(),
    profileReads: [] as string[],
    profileFails: false,
    syncFails: false,
    order: vi.fn(async (): Promise<unknown> => undefined),
    store: {
      get: vi.fn(),
      initialize: vi.fn(async (): Promise<unknown[]> => []),
      manageSubscriptions: vi.fn(async (): Promise<unknown> => undefined),
      register: vi.fn(),
      restorePurchases: vi.fn(async (): Promise<unknown> => undefined),
      update: vi.fn(async () => undefined),
      when: () => receiptEvents,
    },
  }
})

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (event: string, listener: (state: { isActive: boolean }) => void) => {
      if (event === 'appStateChange') fake.stateListeners.add(listener)
      return { remove: async () => { fake.stateListeners.delete(listener) } }
    }),
    getLaunchUrl: vi.fn(async () => undefined),
  },
}))
vi.mock('capacitor-plugin-cdv-purchase', () => ({
  Platform: { APPLE_APPSTORE: 'ios-appstore', GOOGLE_PLAY: 'android-playstore' },
  ProductType: { PAID_SUBSCRIPTION: 'paid subscription' },
  store: fake.store,
}))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: {
      getSession: async () => ({ data: { session: fake.stored }, error: null }),
      onAuthStateChange: (listener: (event: string, session: unknown) => void) => {
        fake.authChanged = listener
        return { data: { subscription: { unsubscribe: vi.fn() } } }
      },
    },
    functions: { invoke: fake.invoke },
    rpc: vi.fn(async () => ({ data: null, error: null })),
    from: () => ({
      select: () => ({
        eq: (_column: string, id: string) => ({
          maybeSingle: async () => {
            fake.profileReads.push(id)
            return fake.profileFails ? { data: null, error: { code: 'offline' } } : { data: { paid: false }, error: null }
          },
        }),
      }),
    }),
  }),
}))

import { AuthProvider } from '../src/auth'
import { manageNativeSubscription, NATIVE_PURCHASE_SYNCED, nativeStoreBusy, restoreNativePurchases, startNativeCheckout } from '../src/nativeBilling'
import { nativeRuntimeOf } from './native-runtime'

const INTERVAL_MS = 60_000
const player = (id: string) => ({ user: { id, email: `${id}@example.test` }, access_token: `token-${id}` }) as unknown as Session
const A = player('player-a')
const B = player('player-b')

// The token of each `native-store-sync` call.
const synced: string[] = []

// Only the timers and the date are fake: a real macrotask lets the lazy imports and the promises end.
const settle = () => act(async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
})
const wait = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  await settle()
}
const appState = async (isActive: boolean) => {
  act(() => { for (const listener of [...fake.stateListeners]) listener({ isActive }) })
  await settle()
}
const comeBack = async () => {
  await appState(false)
  await appState(true)
}
const signIn = async (session: Session | null) => {
  fake.stored = session
  act(() => fake.authChanged!(session ? 'SIGNED_IN' : 'SIGNED_OUT', session))
  await settle()
}

let restoreRuntime: () => void
async function openApp(session: Session) {
  fake.stored = session
  render(<AuthProvider>{null}</AuthProvider>)
  await settle()
  await settle()
}
/** The next sync stops at the store until the returned call; `synced` counts it only then. */
function holdNextSync(): () => void {
  let finish!: () => void
  fake.store.update.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined) }))
  return () => finish()
}
/** The app is open, its launch sync is over and one return has just used the interval. */
async function openAppAndComeBack() {
  await openApp(A)
  await wait(INTERVAL_MS)
  await comeBack()
  synced.length = 0
  fake.profileReads.length = 0
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('sb-test-auth-token', '{}')
  synced.length = 0
  fake.profileReads.length = 0
  fake.profileFails = false
  fake.syncFails = false
  fake.stateListeners.clear()
  fake.store.get.mockReturnValue({ owned: false, getOffer: () => ({ order: fake.order, canPurchase: true }) })
  fake.invoke.mockImplementation(async (name: string, options?: { headers?: { Authorization: string } }) => {
    if (name === 'native-store-sync') synced.push(options?.headers?.Authorization.replace('Bearer ', '') ?? 'stored')
    return name === 'native-store-sync' && fake.syncFails ? { data: null, error: { message: 'offline' } } : { data: {}, error: null }
  })
  restoreRuntime = nativeRuntimeOf({ store: 'apple' })
})
afterEach(() => {
  restoreRuntime()
  vi.useRealTimers()
})

describe('returns to the foreground', () => {
  it('ten in 30 s make one sync at once and one at the end of the interval', async () => {
    await openApp(A)
    synced.length = 0
    for (let i = 0; i < 10; i++) {
      await comeBack()
      expect(synced).toEqual(['token-player-a'])
      await wait(3_000)
    }
    await wait(INTERVAL_MS - 30_000 - 1)
    expect(synced).toHaveLength(1)
    await wait(1)
    expect(synced).toHaveLength(2)
    await wait(10 * INTERVAL_MS)
    expect(synced).toHaveLength(2)
  })

  it('sync at once again after the interval, and read the profile after each sync', async () => {
    await openAppAndComeBack()
    await wait(INTERVAL_MS)
    expect(synced).toEqual([])
    await comeBack()
    expect(synced).toEqual(['token-player-a'])
    expect(fake.profileReads).toEqual(['player-a'])
  })

  it('during a running sync are answered by one more at the end of the interval', async () => {
    await openApp(A)
    synced.length = 0
    const finish = holdNextSync()
    await comeBack()
    await wait(5_000)
    await comeBack()
    await comeBack()
    expect(synced).toEqual([])
    finish()
    await settle()
    expect(synced).toHaveLength(1)
    await wait(INTERVAL_MS - 5_000)
    expect(synced).toHaveLength(2)
  })

  it('are not held when the clock of the phone goes back', async () => {
    await openAppAndComeBack()
    vi.setSystemTime(Date.now() - 86_400_000)
    await comeBack()
    expect(synced).toHaveLength(1)
  })
})

describe('a sync that cannot wait', () => {
  it('runs on the return from the store subscriptions screen, once', async () => {
    await openAppAndComeBack()
    await expect(manageNativeSubscription()).resolves.toEqual({ ok: true })
    await comeBack()
    expect(synced).toHaveLength(1)
    await comeBack()
    expect(synced).toHaveLength(1)
  })

  it('runs after the one in progress when the player comes back from the subscriptions screen meanwhile', async () => {
    await openAppAndComeBack()
    await wait(INTERVAL_MS)
    const finish = holdNextSync()
    await comeBack()
    await manageNativeSubscription()
    await comeBack()
    finish()
    await settle()
    expect(synced).toHaveLength(2)
  })

  it('is not owed when the subscriptions screen did not open', async () => {
    await openAppAndComeBack()
    fake.store.manageSubscriptions.mockResolvedValueOnce({ message: 'no screen' })
    await expect(manageNativeSubscription()).resolves.toEqual({ ok: false, error: 'no screen' })
    await comeBack()
    expect(synced).toEqual([])
  })

  it('runs while a purchase is in progress, and the confirmed purchase reads the profile at once', async () => {
    await openAppAndComeBack()
    await expect(startNativeCheckout('monthly', 'player-a')).resolves.toEqual({ ok: true })
    expect(nativeStoreBusy()).toBe(true)
    synced.length = 0
    await comeBack()
    expect(synced).toHaveLength(1)

    fake.profileReads.length = 0
    const announced = vi.fn()
    window.addEventListener(NATIVE_PURCHASE_SYNCED, announced, { once: true })
    fake.verifyReceipt()
    await settle()
    expect(announced).toHaveBeenCalledOnce()
    expect(fake.profileReads).toEqual(['player-a'])
    expect(nativeStoreBusy()).toBe(false)
  })

  it('runs while a restore is in progress', async () => {
    await openAppAndComeBack()
    let finish!: () => void
    fake.store.restorePurchases.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined) }))
    const restored = restoreNativePurchases('player-a')
    await settle()
    await comeBack()
    expect(synced).toHaveLength(1)
    finish()
    await expect(restored).resolves.toEqual({ ok: true })
  })

  it('runs at the sign-in and at the account switch, and the new account has its own interval', async () => {
    await openAppAndComeBack()
    await signIn(B)
    expect(synced).toEqual(['token-player-b'])
    await comeBack()
    expect(synced).toEqual(['token-player-b', 'token-player-b'])
    await signIn(null)
    await signIn(A)
    expect(synced.at(-1)).toBe('token-player-a')
    expect(synced).toHaveLength(3)
  })
})

describe('a sync that fails', () => {
  const failOnce = async (fail: () => void) => {
    await openAppAndComeBack()
    await wait(INTERVAL_MS)
    fail()
    await comeBack()
    fake.syncFails = false
    fake.profileFails = false
    fake.store.update.mockClear()
  }

  it.each([
    ['the server refuses it', () => { fake.syncFails = true }],
    ['the store throws', () => { fake.store.update.mockRejectedValueOnce(new Error('offline')) }],
    ['the profile cannot be read after it', () => { fake.profileFails = true }],
  ])('is tried again by a return 10 s later, and then holds the full interval: %s', async (_case, fail) => {
    await failOnce(fail)
    await wait(9_000)
    await comeBack()
    expect(fake.store.update).not.toHaveBeenCalled()
    await wait(1_000)
    expect(fake.store.update).toHaveBeenCalledOnce()
    await wait(INTERVAL_MS - 1_000)
    await comeBack()
    expect(fake.store.update).toHaveBeenCalledOnce()
    await wait(1_000)
    expect(fake.store.update).toHaveBeenCalledTimes(2)
  })

  it('is not tried again without a return', async () => {
    await failOnce(() => { fake.syncFails = true })
    await wait(10 * INTERVAL_MS)
    expect(fake.store.update).not.toHaveBeenCalled()
  })

  it('makes at most three calls in any minute when every sync fails and the player keeps coming back', async () => {
    await openAppAndComeBack()
    await wait(INTERVAL_MS)
    fake.syncFails = true
    const startedAt = Date.now()
    const calls: number[] = []
    for (let second = 0; second < 300; second += 2) {
      const before = synced.length
      await comeBack()
      await wait(2_000)
      for (let i = before; i < synced.length; i++) calls.push(second)
    }
    expect(Date.now() - startedAt).toBe(300_000)
    const inTheMinuteFrom = (start: number) => calls.filter((at) => at >= start && at < start + 60).length
    expect(Math.max(...calls.map(inTheMinuteFrom))).toBe(3)
    expect(calls.length).toBeLessThanOrEqual(7)
  })

  it('on the return from the subscriptions screen is tried again at once by the next return, one time', async () => {
    await openAppAndComeBack()
    await manageNativeSubscription()
    fake.syncFails = true
    await comeBack()
    expect(synced).toHaveLength(1)
    await comeBack()
    expect(synced).toHaveLength(2)
    await comeBack()
    await comeBack()
    expect(synced).toHaveLength(2)
  })
})

describe('a sync that never ends', () => {
  it('lets a return sync again after 30 s, and its late end changes nothing', async () => {
    await openAppAndComeBack()
    await wait(INTERVAL_MS)
    const finishFirst = holdNextSync()
    await comeBack()
    await wait(29_999)
    const finishSecond = holdNextSync()
    fake.store.update.mockClear()
    await comeBack()
    expect(fake.store.update).not.toHaveBeenCalled()
    await wait(1)
    expect(fake.store.update).toHaveBeenCalledOnce()

    // The first one ends while the second still runs: not even a return that cannot wait opens a third
    // next to it.
    finishFirst()
    await settle()
    await manageNativeSubscription()
    await comeBack()
    expect(fake.store.update).toHaveBeenCalledOnce()
    finishSecond()
    await settle()
    expect(fake.store.update).toHaveBeenCalledTimes(2)
  })

  it('leaves nothing behind after the sign-out', async () => {
    await openAppAndComeBack()
    await wait(INTERVAL_MS)
    holdNextSync()
    await comeBack()
    await comeBack()
    await signIn(null)
    fake.store.update.mockClear()
    await wait(2 * INTERVAL_MS)
    expect(fake.store.update).not.toHaveBeenCalled()
  })
})

describe('only one sync at a time and one scheduled', () => {
  it('a return during a sync does not open another next to it, even one that cannot wait', async () => {
    await openAppAndComeBack()
    await wait(INTERVAL_MS)
    fake.store.update.mockClear()
    const finish = holdNextSync()
    await comeBack()
    await manageNativeSubscription()
    await comeBack()
    expect(fake.store.update).toHaveBeenCalledOnce()
    finish()
    await settle()
    expect(fake.store.update).toHaveBeenCalledTimes(2)
  })

  it('a return during a sync is forgotten when the player leaves before it ends', async () => {
    await openAppAndComeBack()
    await wait(INTERVAL_MS)
    const finish = holdNextSync()
    await comeBack()
    await comeBack()
    await appState(false)
    finish()
    await settle()
    expect(synced).toHaveLength(1)
    await wait(2 * INTERVAL_MS)
    expect(synced).toHaveLength(1)
  })

  it('two "active" in a row inside the interval leave one scheduled sync, which leaving cancels', async () => {
    await openAppAndComeBack()
    await wait(10_000)
    await appState(true)
    await appState(true)
    await appState(false)
    await wait(2 * INTERVAL_MS)
    expect(synced).toEqual([])
  })
})

describe('a scheduled sync', () => {
  const schedule = async () => {
    await openAppAndComeBack()
    await wait(10_000)
    await comeBack()
    expect(synced).toEqual([])
  }

  it('does not run after the sign-out', async () => {
    await schedule()
    await signIn(null)
    fake.store.update.mockClear()
    await wait(2 * INTERVAL_MS)
    expect(fake.store.update).not.toHaveBeenCalled()
    expect(synced).toEqual([])
  })

  it('does not run for the old account after the switch', async () => {
    await schedule()
    await signIn(B)
    fake.store.update.mockClear()
    await wait(2 * INTERVAL_MS)
    // The server call of an old account is refused later on; the store must not be touched for it either.
    expect(fake.store.update).not.toHaveBeenCalled()
    expect(synced).toEqual(['token-player-b'])
  })

  it('does not run with the app in the background, and the next return asks for it again', async () => {
    await schedule()
    await appState(false)
    await wait(20_000)
    await appState(true)
    expect(synced).toEqual([])
    await wait(INTERVAL_MS - 30_000)
    expect(synced).toHaveLength(1)

    await comeBack()
    await appState(false)
    await wait(10 * INTERVAL_MS)
    expect(synced).toHaveLength(1)
    await appState(true)
    expect(synced).toHaveLength(2)
  })
})
