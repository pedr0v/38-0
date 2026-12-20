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

const mocks = vi.hoisted(() => ({ getSupabase: vi.fn(), forgetPushDevice: vi.fn(async (userId: string | null) => { void userId }) }))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
vi.mock('../src/native', () => ({
  isNativeApp: () => false,
  isNativeExperience: () => false,
  nativeStoreProvider: () => null,
  NATIVE_APP_BUILD: false,
  NATIVE_AUTH_REDIRECT: 'zero38://auth/callback',
}))
vi.mock('../src/pushNotifications', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/pushNotifications')>(),
  forgetPushDevice: mocks.forgetPushDevice,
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
let getSession: ReturnType<typeof vi.fn>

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
  // What the client holds now: the storage another tab writes to.
  getSession = vi.fn(async () => ({ data: { session: stored }, error: null }))
  mocks.getSupabase.mockResolvedValue({
    auth: {
      getSession,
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
  it('deletes the account it was asked about, with its own token, and signs it out of this device only', async () => {
    await mount('user-a')
    localStorage.setItem('38-0:pending-influencer-code:v1', 'CRAQUE10')
    expect(await remove()).toBe('ok')
    expect(invoke).toHaveBeenCalledExactlyOnceWith('delete-account', { body: {}, headers: { Authorization: 'Bearer token-user-a' } })
    // Its tokens died with it: a global sign-out has nothing left to end elsewhere.
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' })
    expect(mocks.forgetPushDevice).toHaveBeenCalledExactlyOnceWith('user-a')
    expect(localStorage.getItem('38-0:pending-influencer-code:v1')).toBeNull()
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('keeps the account and reports the cause when delete-account fails', async () => {
    await mount('user-a')
    invoke.mockResolvedValueOnce({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: {} } })
    expect(await remove()).toBe('Edge Function returned a non-2xx status code')
    expect(signOut).not.toHaveBeenCalled()
    expect(screen.getByTestId('user').textContent).toBe('user-a')
  })

  it('reports a delete-account call refused while the backend is down as unavailable', async () => {
    await mount('user-a')
    invoke.mockResolvedValueOnce({
      data: null,
      error: { message: 'Failed to send a request to the Edge Function', context: new TypeError('Failed to fetch: backend unavailable') },
    })
    expect(await remove()).toBe('Failed to fetch: backend unavailable')
    expect(signOut).not.toHaveBeenCalled()
    expect(screen.getByTestId('user').textContent).toBe('user-a')
  })

  it('keeps the account another tab signed in to before this tab heard of it', async () => {
    let finish: (value: unknown) => void = () => {}
    invoke.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    await mount('user-a')
    fireEvent.click(screen.getByRole('button', { name: 'delete' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledOnce())
    // The other tab wrote its session; its broadcast has not reached this tab yet.
    stored = session('user-b')
    await act(async () => { finish({ data: { ok: true }, error: null }) })
    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('ok'))
    expect(invoke.mock.calls[0][1]).toEqual({ body: {}, headers: { Authorization: 'Bearer token-user-a' } })
    // No logout at all, so none with the token of user-b, and its session stays stored.
    expect(signOut).not.toHaveBeenCalled()
    expect(stored?.user.id).toBe('user-b')
    // The deleted account's push device is forgotten here; user-b keeps its own.
    expect(mocks.forgetPushDevice).toHaveBeenCalledExactlyOnceWith('user-a')
    // This tab shows the account that stayed.
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-b'))
  })

  it('keeps the account another tab signed in to while the push device was being forgotten', async () => {
    await mount('user-a')
    // That wait is up to 2.5 s of network, between the delete and the sign-out.
    mocks.forgetPushDevice.mockImplementationOnce(async () => { stored = session('user-b') })
    expect(await remove()).toBe('ok')
    expect(signOut).not.toHaveBeenCalled()
    expect(stored?.user.id).toBe('user-b')
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-b'))
  })

  describe('when the client could not sign out', () => {
    const STORAGE_KEY = 'sb-test-auth-token'
    const serverError = () => Object.assign(new Error('secret detail'), { name: 'AuthApiError', status: 500 })

    it.each([
      ['resolves with an error', async () => ({ error: serverError() })],
      ['rejects', async () => { throw serverError() }],
    ])('%s: the deleted account does not come back on a reload, and the log has no detail', async (_, fail) => {
      await mount('user-a')
      localStorage.setItem(STORAGE_KEY, JSON.stringify(session('user-a')))
      signOut.mockImplementation(fail)
      expect(await remove()).toBe('ok')
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
      expect(screen.getByTestId('user').textContent).toBe('none')
      const logged = vi.mocked(console.warn).mock.calls
      expect(logged).toContainEqual(['[auth] local sign-out failed:', 'AuthApiError', 500])
      for (const detail of ['secret detail', 'user-a', 'token-']) expect(JSON.stringify(logged)).not.toContain(detail)
    })

    it('leaves alone the session of another account stored during the logout call', async () => {
      await mount('user-a')
      localStorage.setItem(STORAGE_KEY, JSON.stringify(session('user-a')))
      signOut.mockImplementation(async () => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(session('user-b')))
        return { error: serverError() }
      })
      expect(await remove()).toBe('ok')
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).user.id).toBe('user-b')
    })
  })

  it('still leaves the deleted account when the stored session is already gone', async () => {
    await mount('user-a')
    invoke.mockImplementation(async () => { stored = null; return { data: { ok: true }, error: null } })
    expect(await remove()).toBe('ok')
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' })
    expect(mocks.forgetPushDevice).toHaveBeenCalledExactlyOnceWith('user-a')
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('tells an unreadable session apart from another account, and deletes nothing', async () => {
    await mount('user-a')
    // An expired token while the login server is down: no session, with an error, at every read.
    getSession.mockResolvedValue({ data: { session: null }, error: new Error('Failed to fetch') })
    expect(await remove()).toBe('session-unavailable')
    expect(invoke).not.toHaveBeenCalled()
    expect(signOut).not.toHaveBeenCalled()
    expect(screen.getByTestId('user').textContent).toBe('user-a')
  })

  it.each(['AuthApiError', 'AuthSessionMissingError'])('tells a session the login server ended (%s) apart from a server that is down', async (name) => {
    await mount('user-a')
    // The refresh was refused: the client dropped the session and returns the server's answer.
    getSession.mockImplementationOnce(async () => {
      stored = null
      return { data: { session: null }, error: Object.assign(new Error('refused'), { name }) }
    })
    expect(await remove()).toBe('session-ended')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('names the other account when it was stored while the token was being refreshed', async () => {
    await mount('user-a')
    // The client discards its refresh and keeps what the other tab stored.
    getSession.mockImplementationOnce(async () => {
      stored = session('user-b')
      return { data: { session: null }, error: Object.assign(new Error('discarded'), { name: 'AuthRefreshDiscardedError' }) }
    })
    expect(await remove()).toBe('account-changed')
    expect(invoke).not.toHaveBeenCalled()
    expect(signOut).not.toHaveBeenCalled()
  })

  it('names no other account when the stored session is gone before this tab heard of it', async () => {
    await mount('user-a')
    stored = null
    expect(await remove()).toBe('session-ended')
    expect(invoke).not.toHaveBeenCalled()
    expect(signOut).not.toHaveBeenCalled()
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
    expect(await remove()).toBe('session-ended')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('deletes nothing for a question asked of no account', async () => {
    await mount(null)
    expect(await remove()).toBe('session-ended')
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
