// @vitest-environment jsdom
//
// auth.deleteAccount deletes only the account the player was asked about, while it is still the
// session of this client, and with that session's own token. Another tab can sign in as someone
// else, or sign out, while the question is open (QA of #90 on 900740d: the profile hub's yes went
// out with the token of the account that took over the session).
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({ getSupabase: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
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
import { useAuth } from '../src/authContext'

const session = (userId: string): Session =>
  ({ user: { id: userId, email: `${userId}@test.invalid` }, access_token: `token-${userId}` }) as Session

function DeleteProbe({ account }: { account: string | null }) {
  const auth = useAuth()
  const [result, setResult] = useState('idle')
  return (
    <>
      <span data-testid="user">{auth.userId ?? 'none'}</span>
      <button onClick={() => void auth.deleteAccount(account).then((next) => setResult(next.ok ? 'ok' : next.error ?? 'error'))}>delete</button>
      <span data-testid="result">{result}</span>
    </>
  )
}

let stored: Session | null
let authChanged: ((event: string, next: Session | null) => void) | null
let invoke: ReturnType<typeof vi.fn>
let signOut: ReturnType<typeof vi.fn>

beforeEach(() => {
  localStorage.clear()
  // A stored session: the provider wakes Supabase only when there is one.
  localStorage.setItem('sb-test-auth-token', '{}')
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  stored = session('user-a')
  authChanged = null
  invoke = vi.fn(async () => ({ data: { ok: true }, error: null }))
  signOut = vi.fn(async () => { stored = null; return { error: null } })
  mocks.getSupabase.mockResolvedValue({
    auth: {
      // What the client holds now: the storage another tab writes to.
      getSession: vi.fn(async () => ({ data: { session: stored } })),
      onAuthStateChange: vi.fn((callback: typeof authChanged) => {
        authChanged = callback
        return { data: { subscription: { unsubscribe: vi.fn() } } }
      }),
      signOut,
    },
    functions: { invoke },
    from: vi.fn(() => ({
      select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn(async () => ({ data: { display_name: 'Craque', paid: false } })) })) })),
    })),
    rpc: vi.fn(async () => ({ data: null, error: null })),
  })
})

async function mount(account: string | null) {
  render(<AuthProvider><DeleteProbe account={account} /></AuthProvider>)
  await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-a'))
}

const remove = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'delete' }))
  await waitFor(() => expect(screen.getByTestId('result').textContent).not.toBe('idle'))
  return screen.getByTestId('result').textContent
}

/** Another tab of the same browser: the stored session changes, then its broadcast arrives. */
const otherTab = (next: Session | null) => act(() => {
  stored = next
  authChanged?.(next ? 'SIGNED_IN' : 'SIGNED_OUT', next)
})

describe('auth.deleteAccount', () => {
  it('deletes the account it was asked about, with its own token, and signs it out', async () => {
    await mount('user-a')
    expect(await remove()).toBe('ok')
    expect(invoke).toHaveBeenCalledExactlyOnceWith('delete-account', { body: {}, headers: { Authorization: 'Bearer token-user-a' } })
    expect(signOut).toHaveBeenCalledOnce()
  })

  it('deletes nothing when another tab signed in as another account', async () => {
    await mount('user-a')
    otherTab(session('user-b'))
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-b'))
    expect(await remove()).toBe('account-changed')
    expect(invoke).not.toHaveBeenCalled()
    expect(signOut).not.toHaveBeenCalled()
  })

  it('deletes nothing when the stored session changed before this tab heard of it', async () => {
    await mount('user-a')
    stored = session('user-b')
    expect(await remove()).toBe('account-changed')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('deletes nothing when another tab signed out', async () => {
    await mount('user-a')
    otherTab(null)
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'))
    expect(await remove()).toBe('account-changed')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('deletes nothing for a question asked of no account', async () => {
    await mount(null)
    expect(await remove()).toBe('account-changed')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('keeps the token it read when the session changes during the call, and does not sign out the new account', async () => {
    let finish: (value: unknown) => void = () => {}
    invoke.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    await mount('user-a')
    fireEvent.click(screen.getByRole('button', { name: 'delete' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledOnce())
    otherTab(session('user-b'))
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-b'))
    await act(async () => { finish({ data: { ok: true }, error: null }) })
    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('ok'))
    expect(invoke.mock.calls[0][1]).toEqual({ body: {}, headers: { Authorization: 'Bearer token-user-a' } })
    expect(signOut).not.toHaveBeenCalled()
    expect(screen.getByTestId('user').textContent).toBe('user-b')
  })
})
