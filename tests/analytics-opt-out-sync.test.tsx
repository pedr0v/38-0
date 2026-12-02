// @vitest-environment jsdom
// The "do not send usage statistics" choice of this browser reaches the signed-in account
// (profiles.analytics_opt_out, 0172), so the PostHog events the server sends honor it too.
import './dom-setup'
import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({
  getSupabase: vi.fn(),
  syncTrophyRoom: vi.fn(async () => ({ ok: true })),
  pushTrophyRoom: vi.fn(async () => {}),
}))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: mocks.syncTrophyRoom, pushTrophyRoom: mocks.pushTrophyRoom }))
vi.mock('../src/native', () => ({
  isNativeApp: () => false,
  isNativeExperience: () => false,
  nativeStoreProvider: () => null,
  NATIVE_APP_BUILD: false,
  NATIVE_AUTH_REDIRECT: 'zero38://auth/callback',
}))
vi.mock('../src/nativeBilling', () => ({
  NATIVE_PURCHASE_SYNCED: 'native-purchase-synced',
  nativeBillingConfigured: () => false,
  setNativeStoreUserId: vi.fn(),
  syncNativePurchases: vi.fn(async () => {}),
}))

import { AuthProvider } from '../src/auth'
import { syncAnalyticsOptOut } from '../src/analyticsOptOutSync'
import { ANALYTICS_OPT_OUT_KEY } from '../src/posthog'

const USER = 'user-a'
const OTHER = 'user-b'
const MARKER = (userId: string) => `38-0:analytics:opt-out-synced:v1:user:${userId}`

function session(userId: string): Session {
  return { user: { id: userId, email: `${userId}@test.local` } } as Session
}

type RpcResult = { data: unknown; error: { code?: string } | null }

/** A signed-in client: `current` is the session, `profile` the row the profile read returns. */
function client(options: {
  current?: Session | null
  profile?: Record<string, unknown> | null
  rpc?: () => Promise<RpcResult>
  onProfileRead?: (state: { current: Session | null }) => void
} = {}) {
  const state = { current: options.current === undefined ? session(USER) : options.current }
  let listener: ((event: string, next: Session | null) => void) | null = null
  const rpc = vi.fn(options.rpc ?? (async () => ({ data: true, error: null })))
  const maybeSingle = vi.fn(async () => {
    options.onProfileRead?.(state)
    return { data: options.profile === undefined ? { paid: false, analytics_opt_out: false } : options.profile, error: null }
  })
  const supabase = {
    rpc,
    auth: {
      getSession: vi.fn(async () => ({ data: { session: state.current } })),
      onAuthStateChange: vi.fn((next: typeof listener) => {
        listener = next
        return { data: { subscription: { unsubscribe: vi.fn() } } }
      }),
    },
    from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
  }
  mocks.getSupabase.mockResolvedValue(supabase)
  return {
    rpc,
    maybeSingle,
    signIn(userId: string) {
      state.current = session(userId)
      act(() => { listener?.('SIGNED_IN', state.current) })
    },
    get listening() { return listener !== null },
  }
}

const optOutCalls = (rpc: ReturnType<typeof vi.fn>) => rpc.mock.calls.filter(([name]) => name === 'set_analytics_opt_out')
const flush = () => new Promise((resolve) => setTimeout(resolve, 20))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('syncAnalyticsOptOut', () => {
  it('writes the browser opt-out to an account that does not have it yet', async () => {
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    const { rpc } = client()
    await expect(syncAnalyticsOptOut(USER, false)).resolves.toBe(true)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('set_analytics_opt_out', { p_opt_out: true })
    expect(localStorage.getItem(MARKER(USER))).toBe('1')

    // Already on the account: nothing to write, the marker stays.
    rpc.mockClear()
    await expect(syncAnalyticsOptOut(USER, true)).resolves.toBe(true)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('writes the opt-out when the account value is unknown (profile read failed)', async () => {
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    const { rpc } = client()
    await expect(syncAnalyticsOptOut(USER, undefined)).resolves.toBe(true)
    expect(optOutCalls(rpc)).toEqual([['set_analytics_opt_out', { p_opt_out: true }]])
  })

  it('keeps the account value and retries later when the write fails or finds no profile', async () => {
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    client({ rpc: async () => ({ data: null, error: { code: 'PGRST202' } }) })
    await expect(syncAnalyticsOptOut(USER, false)).resolves.toBe(false)
    client({ rpc: async () => ({ data: false, error: null }) })
    await expect(syncAnalyticsOptOut(USER, false)).resolves.toBe(false)
    client({ rpc: async () => { throw new TypeError('fetch failed') } })
    await expect(syncAnalyticsOptOut(USER, false)).resolves.toBe(false)
    expect(localStorage.getItem(MARKER(USER))).toBeNull()

    mocks.getSupabase.mockResolvedValue(null)
    await expect(syncAnalyticsOptOut(USER, false)).resolves.toBe(false)
  })

  it('never writes an account other than the signed-in one', async () => {
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    const { rpc } = client({ current: session(OTHER) })
    await expect(syncAnalyticsOptOut(USER, false)).resolves.toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('never undoes an opt-out this browser did not set', async () => {
    const { rpc } = client()
    // Another device opted this account out; this browser simply never chose.
    await expect(syncAnalyticsOptOut(USER, true)).resolves.toBe(true)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('opts the account back in when this browser turns its own opt-out off', async () => {
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    const { rpc } = client()
    await syncAnalyticsOptOut(USER, false)
    localStorage.removeItem(ANALYTICS_OPT_OUT_KEY)
    rpc.mockClear()
    await expect(syncAnalyticsOptOut(USER, true)).resolves.toBe(false)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('set_analytics_opt_out', { p_opt_out: false })
    expect(localStorage.getItem(MARKER(USER))).toBeNull()

    // The marker belongs to one account: it never opts another account back in.
    localStorage.setItem(MARKER(USER), '1')
    const other = client({ current: session(OTHER) })
    await expect(syncAnalyticsOptOut(OTHER, true)).resolves.toBe(true)
    expect(other.rpc).not.toHaveBeenCalled()
  })

  it('drops its marker without a write when the account already sends', async () => {
    localStorage.setItem(MARKER(USER), '1')
    const { rpc } = client()
    await expect(syncAnalyticsOptOut(USER, false)).resolves.toBe(false)
    expect(rpc).not.toHaveBeenCalled()
    expect(localStorage.getItem(MARKER(USER))).toBeNull()
  })
})

describe('AuthProvider copies the opt-out to the account', () => {
  it('at sign-in, when this browser opted out and the profile did not', async () => {
    localStorage.setItem('sb-test-auth-token', '{}')
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    const supabase = client({ current: null })
    render(<AuthProvider><span /></AuthProvider>)
    // Nobody signed in yet: nothing to write.
    await waitFor(() => expect(supabase.listening).toBe(true))
    await flush()
    expect(optOutCalls(supabase.rpc)).toEqual([])

    supabase.signIn(USER)
    await waitFor(() => expect(optOutCalls(supabase.rpc)).toEqual([['set_analytics_opt_out', { p_opt_out: true }]]))
    expect(supabase.maybeSingle.mock.invocationCallOrder[0]).toBeLessThan(supabase.rpc.mock.invocationCallOrder[0])
  })

  it('on a page load with a saved session, and only once while the account has it', async () => {
    localStorage.setItem('sb-test-auth-token', '{}')
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    const supabase = client()
    const view = render(<AuthProvider><span /></AuthProvider>)
    await waitFor(() => expect(optOutCalls(supabase.rpc)).toHaveLength(1))
    view.unmount()

    // Next load: the profile now says true, so there is nothing to write.
    const reloaded = client({ profile: { paid: false, analytics_opt_out: true } })
    render(<AuthProvider><span /></AuthProvider>)
    await waitFor(() => expect(reloaded.maybeSingle).toHaveBeenCalled())
    await flush()
    expect(optOutCalls(reloaded.rpc)).toEqual([])
  })

  it('writes nothing for a browser that never opted out', async () => {
    localStorage.setItem('sb-test-auth-token', '{}')
    const supabase = client({ profile: { paid: false, analytics_opt_out: true } })
    render(<AuthProvider><span /></AuthProvider>)
    await waitFor(() => expect(supabase.maybeSingle).toHaveBeenCalled())
    await flush()
    expect(supabase.rpc).not.toHaveBeenCalledWith('set_analytics_opt_out', expect.anything())
  })

  it('when the privacy page changes the choice in another tab', async () => {
    localStorage.setItem('sb-test-auth-token', '{}')
    const supabase = client()
    render(<AuthProvider><span /></AuthProvider>)
    await waitFor(() => expect(supabase.maybeSingle).toHaveBeenCalled())
    await flush()
    expect(optOutCalls(supabase.rpc)).toEqual([])

    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: ANALYTICS_OPT_OUT_KEY, newValue: '1' })) })
    await waitFor(() => expect(optOutCalls(supabase.rpc)).toEqual([['set_analytics_opt_out', { p_opt_out: true }]]))

    // Back on: this browser set the opt-out, so it may lift it.
    localStorage.removeItem(ANALYTICS_OPT_OUT_KEY)
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: ANALYTICS_OPT_OUT_KEY, newValue: null })) })
    await waitFor(() => expect(optOutCalls(supabase.rpc)).toEqual([
      ['set_analytics_opt_out', { p_opt_out: true }],
      ['set_analytics_opt_out', { p_opt_out: false }],
    ]))

    // Other keys are not the choice.
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'something-else', newValue: '1' })) })
    await flush()
    expect(optOutCalls(supabase.rpc)).toHaveLength(2)
  })

  it('never writes the opt-out to an account that signed in while the write was pending', async () => {
    localStorage.setItem('sb-test-auth-token', '{}')
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    // Another account takes the session while the profile of the first one is being read: the
    // write meant for the first account is dropped (the RPC would write the second one).
    const supabase = client({ onProfileRead: (state) => { state.current = session(OTHER) } })
    render(<AuthProvider><span /></AuthProvider>)
    await waitFor(() => expect(supabase.maybeSingle).toHaveBeenCalled())
    await flush()
    expect(optOutCalls(supabase.rpc)).toEqual([])
    expect(localStorage.getItem(MARKER(USER))).toBeNull()
  })
})
