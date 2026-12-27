// @vitest-environment jsdom
//
// auth.deleteAccount deletes only the account the player was asked about, while it is still the
// session of this client, and with that session's own token. Another tab can sign in as someone
// else, or sign out, while the question is open (QA of #90 on 900740d: the profile hub's yes went
// out with the token of the account that took over the session).
import './dom-setup'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { useState, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({
  getSupabase: vi.fn(),
  forgetPushDevice: vi.fn(async (userId: string | null) => { void userId }),
  setNativeStoreUserId: vi.fn(),
  wooviPix: false,
}))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => false,
  isNativeExperience: () => false,
  nativeStoreProvider: () => null,
  NATIVE_APP_BUILD: false,
  NATIVE_AUTH_REDIRECT: 'zero38://auth/callback',
}))
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  wooviPixAvailable: () => mocks.wooviPix,
}))
vi.mock('../src/pushNotifications', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/pushNotifications')>(),
  forgetPushDevice: mocks.forgetPushDevice,
}))
vi.mock('../src/nativeBilling', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/nativeBilling')>(),
  NATIVE_PURCHASE_SYNCED: 'native-purchase-synced',
  nativeBillingConfigured: () => false,
  nativePatronBillingConfigured: () => false,
  setNativeStoreUserId: mocks.setNativeStoreUserId,
  syncNativePurchases: vi.fn(async () => {}),
}))
// No rail of the website offers the move back to Membro today. Its question and its request stay tested here.
vi.mock('../src/membershipTiers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/membershipTiers')>(),
  planSwitchOffered: () => true,
}))

vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, series: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))

import { AuthProvider } from '../src/auth'
import { AuthCtx, useAuth } from '../src/authContext'
import { AccountModal } from '../src/components/AccountModal'
import { ProfileHubPhone } from '../src/components/appShell/ProfileHubPhone'
import { Subscription } from '../src/screens/Subscription'
import { setLang } from '../src/i18n'
import { manageSubscription } from '../src/billing'
import { scheduleDowngrade } from '../src/membershipManage'
import { setConfirmHost } from '../src/confirm'
import type { Confirmation } from '../src/confirmedRequest'
import { useConfirmedAction } from '../src/useConfirmedAction'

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
/** The logout request of one account, made with its own token. */
let logout: ReturnType<typeof vi.fn>
/** The client's own sign-out, which ends whatever session is stored. */
let signOut: ReturnType<typeof vi.fn>
let getSession: ReturnType<typeof vi.fn>

beforeEach(() => {
  localStorage.clear()
  // A stored session: the provider wakes Supabase only when there is one.
  localStorage.setItem('sb-test-auth-token', '{}')
  vi.clearAllMocks()
  mocks.wooviPix = false
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  stored = session('user-a')
  authChanged = null
  invoke = vi.fn(async () => ({ data: { ok: true }, error: null }))
  logout = vi.fn(async () => ({ data: null, error: null }))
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
      admin: { signOut: logout },
    },
    functions: { invoke },
    from: vi.fn(() => ({
      select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn(async () => ({ data: { display_name: 'Craque', paid: false } })) })) })),
    })),
    rpc: vi.fn(async () => ({ data: null, error: null })),
  })
})

/**
 * The account shows before the effects of its sign-in run (the referral claim drops a code saved
 * without a signup; the subscription page starts its load). Left pending, they run in the middle
 * of the test. React runs them before it renders again.
 */
async function renderSignedIn(page: ReactElement, shown: () => void) {
  const tree = <AuthProvider>{page}</AuthProvider>
  const { rerender } = render(tree)
  await waitFor(shown)
  rerender(tree)
}

const expectNoSignOut = () => {
  expect(logout).not.toHaveBeenCalled()
  expect(signOut).not.toHaveBeenCalled()
}

const mount = (account: string | null) => renderSignedIn(<DeleteProbe account={account} />, () => {
  expect(screen.getByTestId('user').textContent).toBe('user-a')
})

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
    expect(logout).toHaveBeenCalledExactlyOnceWith('token-user-a', 'local')
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' })
    expect(mocks.forgetPushDevice).toHaveBeenCalledExactlyOnceWith('user-a')
    expect(localStorage.getItem('38-0:pending-influencer-code:v1')).toBeNull()
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('keeps the account and reports the cause when delete-account fails', async () => {
    await mount('user-a')
    invoke.mockResolvedValueOnce({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: {} } })
    expect(await remove()).toBe('Edge Function returned a non-2xx status code')
    expectNoSignOut()
    expect(screen.getByTestId('user').textContent).toBe('user-a')
  })

  it('reports a delete-account call refused while the backend is down as unavailable', async () => {
    await mount('user-a')
    invoke.mockResolvedValueOnce({
      data: null,
      error: { message: 'Failed to send a request to the Edge Function', context: new TypeError('Failed to fetch: backend unavailable') },
    })
    expect(await remove()).toBe('Failed to fetch: backend unavailable')
    expectNoSignOut()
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
    expectNoSignOut()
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
    expectNoSignOut()
    expect(stored?.user.id).toBe('user-b')
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-b'))
  })

  describe('when the logout fails', () => {
    const STORAGE_KEY = 'sb-test-auth-token'
    const serverError = () => Object.assign(new Error('secret detail'), { name: 'AuthApiError', status: 500 })

    it.each([
      ['resolves with an error', async () => ({ error: serverError() })],
      ['rejects', async () => { throw serverError() }],
    ])('%s: the deleted account does not come back on a reload, and the log has no detail', async (_, fail) => {
      await mount('user-a')
      localStorage.setItem(STORAGE_KEY, JSON.stringify(session('user-a')))
      logout.mockImplementation(fail)
      expect(await remove()).toBe('ok')
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
      expect(screen.getByTestId('user').textContent).toBe('none')
      const logged = vi.mocked(console.warn).mock.calls
      expect(logged).toContainEqual(['[auth] local sign-out failed:', 'AuthApiError', 500])
      for (const detail of ['secret detail', 'user-a', 'token-']) expect(JSON.stringify(logged)).not.toContain(detail)
    })

    it.each([
      ['AuthApiError', 401], ['AuthApiError', 403], ['AuthApiError', 404], ['AuthSessionMissingError', 400],
    ])('logs nothing when there was no session left to end (%s, %i)', async (name, status) => {
      await mount('user-a')
      logout.mockImplementation(async () => ({ data: null, error: Object.assign(new Error(), { name, status }) }))
      expect(await remove()).toBe('ok')
      expect(vi.mocked(console.warn).mock.calls.flat()).not.toContain('[auth] local sign-out failed:')
      expect(screen.getByTestId('user').textContent).toBe('none')
    })

    it('leaves alone the session of another account stored during the logout call', async () => {
      await mount('user-a')
      localStorage.setItem(STORAGE_KEY, JSON.stringify(session('user-a')))
      logout.mockImplementation(async () => {
        stored = session('user-b')
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
        return { error: serverError() }
      })
      expect(await remove()).toBe('ok')
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).user.id).toBe('user-b')
      expect(signOut).not.toHaveBeenCalled()
      expect(screen.getByTestId('user').textContent).toBe('user-b')
    })
  })

  it('still leaves the deleted account when the stored session is already gone', async () => {
    await mount('user-a')
    invoke.mockImplementation(async () => { stored = null; return { data: { ok: true }, error: null } })
    expect(await remove()).toBe('ok')
    expect(logout).not.toHaveBeenCalled()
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
    expectNoSignOut()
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
    expectNoSignOut()
  })

  it('names no other account when the stored session is gone before this tab heard of it', async () => {
    await mount('user-a')
    stored = null
    expect(await remove()).toBe('session-ended')
    expect(invoke).not.toHaveBeenCalled()
    expectNoSignOut()
  })

  it('deletes nothing when another tab signed in as another account', async () => {
    await mount('user-a')
    otherTab(session('user-b'))
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-b'))
    expect(await remove()).toBe('account-changed')
    expect(invoke).not.toHaveBeenCalled()
    expectNoSignOut()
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
    expectNoSignOut()
    expect(screen.getByTestId('user').textContent).toBe('user-b')
  })
})

describe('auth.signOut', () => {
  const REFERRAL = '38-0:pending-influencer-code:v1'

  function SignOutProbe() {
    const auth = useAuth()
    const [done, setDone] = useState(false)
    return (
      <>
        <span data-testid="user">{auth.userId ?? 'none'}</span>
        <button onClick={() => void auth.signOut().then(() => setDone(true))}>sign out</button>
        <span data-testid="done">{String(done)}</span>
      </>
    )
  }

  const open = async () => {
    await renderSignedIn(<SignOutProbe />, () => { expect(screen.getByTestId('user').textContent).toBe('user-a') })
    localStorage.setItem(REFERRAL, 'CRAQUE10')
    mocks.setNativeStoreUserId.mockClear()
  }
  const leave = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'sign out' }))
    await waitFor(() => expect(screen.getByTestId('done').textContent).toBe('true'))
  }

  it('takes the device off the pushes while the session is valid, then signs out of this device only', async () => {
    await open()
    const steps: string[] = []
    mocks.forgetPushDevice.mockImplementationOnce(async (userId) => {
      await Promise.resolve()
      steps.push(`push ${userId} with ${stored?.access_token}`)
    })
    logout.mockImplementationOnce(async (token: string, scope?: string) => {
      steps.push(`logout ${token} ${scope ?? 'global'}`)
      return { data: null, error: null }
    })
    signOut.mockImplementationOnce(async (options?: { scope?: string }) => {
      steps.push(`sign out ${options?.scope ?? 'global'}`)
      stored = null
      return { error: null }
    })
    await leave()
    expect(steps).toEqual(['push user-a with token-user-a', 'logout token-user-a local', 'sign out local'])
    expect(localStorage.getItem(REFERRAL)).toBeNull()
    expect(mocks.setNativeStoreUserId).toHaveBeenCalledWith(null)
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('still cleans the device when the session ends by itself during the push cleanup', async () => {
    await open()
    mocks.forgetPushDevice.mockImplementationOnce(async () => {
      stored = null
      authChanged?.('SIGNED_OUT', null)
    })
    await leave()
    expect(localStorage.getItem(REFERRAL)).toBeNull()
    expect(mocks.setNativeStoreUserId).toHaveBeenCalledWith(null)
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('leaves alone another account that took over during the push cleanup', async () => {
    await open()
    mocks.forgetPushDevice.mockImplementationOnce(async () => {
      stored = session('user-b')
      authChanged?.('SIGNED_IN', stored)
    })
    await leave()
    expectNoSignOut()
    expect(mocks.setNativeStoreUserId).not.toHaveBeenCalledWith(null)
    expect(screen.getByTestId('user').textContent).toBe('user-b')
  })
})

it('refuses a deletion when another session interrupts the session read without a render of B', async () => {
  await mount('user-a')
  getSession.mockImplementationOnce(async () => {
    authChanged?.('SIGNED_IN', session('user-b'))
    authChanged?.('SIGNED_IN', stored)
    return { data: { session: stored }, error: null }
  })
  expect(await remove()).toBe('account-changed')
  expect(invoke).not.toHaveBeenCalled()
  expectNoSignOut()
})

it.each(['request', 'push cleanup', 'sign-out'])('preserves a new A session during %s', async (step) => {
  await mount('user-a')
  const switchBack = () => {
    authChanged?.('SIGNED_IN', session('user-b'))
    stored = session('user-a')
    authChanged?.('SIGNED_IN', stored)
    localStorage.setItem('sb-test-auth-token', JSON.stringify(stored))
    localStorage.setItem('38-0:pending-influencer-code:v1', 'NEW')
  }
  if (step === 'request') invoke.mockImplementationOnce(async () => { switchBack(); return { error: null } })
  if (step === 'push cleanup') mocks.forgetPushDevice.mockImplementationOnce(async () => switchBack())
  if (step === 'sign-out') logout.mockImplementationOnce(async () => { switchBack(); return { data: null, error: new Error() } })
  expect(await remove()).toBe('ok')
  expect(invoke).toHaveBeenCalledOnce()
  if (step === 'request') expect(mocks.forgetPushDevice).not.toHaveBeenCalled()
  if (step !== 'sign-out') expect(logout).not.toHaveBeenCalled()
  expect(signOut).not.toHaveBeenCalled()
  expect(screen.getByTestId('user').textContent).toBe('user-a')
  expect(localStorage.getItem('sb-test-auth-token')).not.toBeNull()
  expect(localStorage.getItem('38-0:pending-influencer-code:v1')).toBe('NEW')
})

// Each trace starts with a callback from A. A change permanently revokes that callback.
const changes = ['same', 'refresh', 'B', 'BA', 'logout-A'] as const
type Change = typeof changes[number]
const stages = ['before tap', 'before yes', 'before send'] as const
type Stage = typeof stages[number]
function expected(change: Change, stage: Stage, yes: boolean) {
  const revoked = change !== 'same' && change !== 'refresh'
  const questions = revoked && stage === 'before tap' ? 0 : 1
  const actions = yes && (!revoked || stage === 'before send') ? 1 : 0
  return { questions, actions, sends: revoked ? 0 : actions }
}

const seed = 0x5e5510
function traces() {
  const cases = stages.flatMap(stage => changes.flatMap(change => [true, false].map(yes => ({ stage, change, yes }))))
  let state = seed
  for (let i = cases.length - 1; i > 0; i--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    const j = state % (i + 1)
    ;[cases[i], cases[j]] = [cases[j], cases[i]]
  }
  return cases
}

describe(`confirmation model (seed ${seed})`, () => {
  it.each(traces())('$stage / $change / yes=$yes', async ({ stage, change, yes }) => {
    const { result } = renderHook(() => {
      const auth = useAuth()
      const { ask } = useConfirmedAction(auth.userId)
      return { auth, ask }
    }, { wrapper: AuthProvider })
    await waitFor(() => expect(result.current.auth.userId).toBe('user-a'))
    const { auth, ask } = result.current
    const deliver = (at: Stage) => {
      if (stage !== at || change === 'same') return
      if (change === 'logout-A') authChanged?.('SIGNED_OUT', null)
      if (change === 'B' || change === 'BA') authChanged?.('SIGNED_IN', session('user-b'))
      stored = session(change === 'B' ? 'user-b' : 'user-a')
      if (change === 'refresh') stored.access_token = 'renewed'
      if (change !== 'B') authChanged?.(change === 'refresh' ? 'TOKEN_REFRESHED' : 'SIGNED_IN', stored)
    }
    const button = document.createElement('button')
    let answer: (value: boolean) => void = () => {}
    const host = vi.fn(() => new Promise<boolean>(resolve => { answer = resolve }))
    const restore = setConfirmHost(host)
    const action = vi.fn(async (origin: Confirmation) => { await auth.deleteAccount(origin.userId, origin.isCurrent) })
    invoke.mockResolvedValue({ error: { message: 'refused' } })
    getSession.mockImplementationOnce(async () => {
      deliver('before send')
      return { data: { session: stored }, error: null }
    })
    try {
      await act(async () => { deliver('before tap') })
      await act(async () => {
        const tap = () => ask(button, { title: 'Delete?' }, action)
        const first = tap()
        const second = tap()
        deliver('before yes')
        answer(yes)
        answer(true)
        await Promise.all([first, second])
      })
      const model = expected(change, stage, yes)
      expect({ questions: host.mock.calls.length, actions: action.mock.calls.length, sends: invoke.mock.calls.length }).toEqual(model)
      if (model.sends) expect(invoke.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${stored?.access_token}`)
    } finally {
      restore()
    }
  })
})

const operations = [
  ['asaas-cancel', (origin: Confirmation) => manageSubscription('asaas', origin)],
  ['abacatepay-cancel', (origin: Confirmation) => manageSubscription('abacatepay', origin)],
  ['woovi-cancel', (origin: Confirmation) => manageSubscription('woovi', origin)],
  ['membership-manage', (origin: Confirmation) => scheduleDowngrade({}, origin)],
] as const

describe.each(operations)('%s', (name, run) => {
  it.each(['stable', 'changed', 'other tab'])('checks the caller after the session read: %s', async (scenario) => {
    const { result } = renderHook(useAuth, { wrapper: AuthProvider })
    await waitFor(() => expect(result.current.userId).toBe('user-a'))
    const origin = { userId: result.current.userId, isCurrent: result.current.isSessionCurrent! }
    getSession.mockImplementationOnce(async () => {
      if (scenario === 'changed') {
        authChanged?.('SIGNED_IN', session('user-b'))
        authChanged?.('SIGNED_IN', stored)
      }
      if (scenario === 'other tab') stored = session('user-b')
      return { data: { session: stored }, error: null }
    })
    await act(async () => { await run(origin) })
    if (scenario === 'stable') {
      expect(invoke).toHaveBeenCalledExactlyOnceWith(name, {
        headers: { Authorization: 'Bearer token-user-a' },
        body: name === 'membership-manage' ? { action: 'schedule_downgrade' } : {},
      })
    } else expect(invoke).not.toHaveBeenCalled()
  })
})

it('finishes local cleanup when signOut broadcasts the expected sign-out', async () => {
  await mount('user-a')
  localStorage.setItem('38-0:pending-influencer-code:v1', 'OLD')
  signOut.mockImplementationOnce(async () => {
    stored = null
    authChanged?.('SIGNED_OUT', null)
    return { error: null }
  })
  expect(await remove()).toBe('ok')
  expect(localStorage.getItem('38-0:pending-influencer-code:v1')).toBeNull()
})

function SubscriptionWithProfile() {
  const auth = useAuth()
  return <AuthCtx.Provider value={{ ...auth, paid: true, provider: 'asaas' }}>
    <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={() => {}} onCheckoutPlan={() => {}} />
  </AuthCtx.Provider>
}

it.each(['A → B → A', 'token refresh'])('checks the subscription confirmation during %s', async change => {
  setLang('pt')
  await renderSignedIn(<SubscriptionWithProfile />, () => { screen.getByRole('button', { name: 'Cancelar assinatura' }) })
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
  const confirm = screen.getByRole('button', { name: 'Cancelar mesmo assim' })
  await act(async () => {
    if (change === 'A → B → A') authChanged?.('SIGNED_IN', session('user-b'))
    stored = { ...session('user-a'), access_token: 'renewed' }
    authChanged?.(change === 'token refresh' ? 'TOKEN_REFRESHED' : 'SIGNED_IN', stored)
    confirm.click()
  })
  if (change === 'A → B → A') {
    await screen.findByRole('button', { name: 'Cancelar assinatura' })
    expect(invoke).not.toHaveBeenCalled()
  } else {
    await screen.findByText(/^Renovação cancelada/)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('asaas-cancel', {
      body: {}, headers: { Authorization: 'Bearer renewed' },
    })
  }
})

// The browser's own box holds the page. What another tab did meanwhile (its stored session and its
// broadcast) reaches this one in the first task after the answer.
describe("an account change while the browser's own question is open", () => {
  const LOST = 'Você entrou em outra conta. Nada foi apagado.'
  const drawer = <AccountModal open onClose={() => {}} />
  const subscription = <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={() => {}} onCheckoutPlan={() => {}} />

  function Page({ profile, children }: { profile: object; children: ReactNode }) {
    const auth = useAuth()
    return <AuthCtx.Provider value={{ ...auth, ...profile }}>
      <span data-testid="user">{auth.userId ?? 'none'}</span>
      {children}
    </AuthCtx.Provider>
  }

  /** Answers yes to the question `button` opens, after `next` took over the session in another tab. */
  async function confirmWhile(next: Session | null | undefined, button: string, page: ReactNode, profile: object = {}) {
    setLang('pt')
    const confirm = vi.spyOn(window, 'confirm').mockImplementation(() => {
      if (next !== undefined) setTimeout(() => otherTab(next), 0)
      return true
    })
    confirm.mockClear()
    render(<AuthProvider><Page profile={profile}>{page}</Page></AuthProvider>)
    fireEvent.click(await screen.findByRole('button', { name: button }))
    expect(confirm).toHaveBeenCalledOnce()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  }

  it('deletes nothing and says so when another account signed in', async () => {
    await confirmWhile(session('user-b'), 'Apagar conta', drawer)
    expect(invoke).not.toHaveBeenCalled()
    expectNoSignOut()
    expect(screen.getByTestId('user').textContent).toBe('user-b')
    expect(screen.getByText(LOST)).toBeTruthy()
  })

  it('deletes nothing and says so when the account signed out', async () => {
    await confirmWhile(null, 'Apagar conta', drawer)
    expect(invoke).not.toHaveBeenCalled()
    expect(screen.getByTestId('user').textContent).toBe('none')
    expect(screen.getByText('Sua sessão terminou. Nada foi apagado. Entre de novo para apagar a conta.')).toBeTruthy()
  })

  it('still deletes the account when nothing changed', async () => {
    await confirmWhile(undefined, 'Apagar conta', drawer)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('delete-account', { body: {}, headers: { Authorization: 'Bearer token-user-a' } })
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  const asaas = { paid: true, provider: 'asaas', subscriptionActive: true }
  const patron = { paid: true, patron: true, provider: 'asaas', subscriptionActive: true }
  it.each([
    ['cancellation', 'asaas-cancel', 'Cancelar assinatura', drawer, asaas],
    ['move back to Membro', 'membership-manage', 'Voltar para Membro no fim do ciclo', subscription, patron],
  ])('sends the %s only while the account is the same', async (_what, name, button, page, profile) => {
    vi.mocked((await mocks.getSupabase()).rpc).mockResolvedValue({ data: {
      tier: 'patron', rail: 'asaas-card', lifetimeMember: false, lifetimePatron: false, renewsAt: null, paidUntil: null,
      patronUntil: null, memberSince: null, subscriptionActive: true, subscriptionCanceled: false, currentPlanKey: null,
      savedMemberDays: 0, pendingChange: null, payments: [], gifts: [],
    }, error: null })
    const sent = () => invoke.mock.calls.filter(([called]) => called === name)
    await confirmWhile(session('user-b'), button, page, profile)
    expect(sent()).toEqual([])
    cleanup()
    stored = session('user-a')
    await confirmWhile(undefined, button, page, profile)
    expect(sent()).toHaveLength(1)
    expect(sent()[0][1].headers).toEqual({ Authorization: 'Bearer token-user-a' })
  })
})

// Offline with an expired access token, the logout takes almost half a minute to give up.
describe('the account sheet while it signs out', () => {
  const DELETE = { pt: 'Apagar conta', en: 'Delete account', es: 'Borrar cuenta' }

  function Sheet({ open }: { open: boolean }) {
    const auth = useAuth()
    return <>
      <span data-testid="user">{auth.userId ?? 'none'}</span>
      <button onClick={() => { auth.signOut().catch(() => {}) }}>leave elsewhere</button>
      {open && <AccountModal open onClose={() => {}} />}
    </>
  }
  const page = (open = true) => <AuthProvider><Sheet open={open} /></AuthProvider>
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
  const heldLogout = () => {
    let settle: (error?: Error) => void = () => {}
    logout.mockImplementationOnce(() => new Promise((resolve) => {
      settle = (error) => resolve({ data: null, error: error ?? null })
    }))
    return (error?: Error) => act(async () => { settle(error) })
  }

  beforeEach(() => setLang('pt'))

  it.each([
    ['pt', 'Sair', 'Saindo…'],
    ['en', 'Sign out', 'Signing out…'],
    ['es', 'Salir', 'Saliendo…'],
  ] as const)('says so and holds its buttons (%s)', async (lang, idle, leaving) => {
    setLang(lang)
    const settle = heldLogout()
    render(page())
    fireEvent.click(await screen.findByRole('button', { name: idle }))
    expect((await screen.findByRole<HTMLButtonElement>('button', { name: leaving })).disabled).toBe(true)
    expect(button(DELETE[lang]).disabled).toBe(true)
    await waitFor(() => expect(logout).toHaveBeenCalledOnce())
    await settle(new Error('Failed to fetch'))
    expect(screen.getByTestId('user').textContent).toBe('none')
    expect(screen.queryByRole('button', { name: leaving })).toBeNull()
  })

  it.each([
    ['pt', 'Presentear um amigo', 'Sair', 'Saindo…'],
    ['en', 'Gift a friend', 'Sign out', 'Signing out…'],
    ['es', 'Regalar a un amigo', 'Salir', 'Saliendo…'],
  ] as const)('changes no other button, with the gift form open (%s)', async (lang, gift, idle, leaving) => {
    mocks.wooviPix = true
    setLang(lang)
    const settle = heldLogout()
    render(page())
    fireEvent.click(await screen.findByRole('button', { name: gift }))
    const payment = () => document.querySelector<HTMLButtonElement>('.gift-form-cta')!
    const texts = () => screen.getAllByRole('button').map((each) => each.textContent)
    expect(payment().disabled).toBe(false)
    const before = texts()
    fireEvent.click(button(idle))
    await waitFor(() => expect(logout).toHaveBeenCalledOnce())
    expect(payment().disabled).toBe(true)
    expect(texts()).toEqual(before.map((text) => text === idle ? leaving : text))
    await settle()
  })

  it('still says so when it is closed and opened again, and is free for the next account', async () => {
    const settle = heldLogout()
    const { rerender } = render(page())
    fireEvent.click(await screen.findByRole('button', { name: 'Sair' }))
    await waitFor(() => expect(logout).toHaveBeenCalledOnce())
    rerender(page(false))
    expect(screen.queryByRole('button', { name: 'Saindo…' })).toBeNull()
    rerender(page())
    expect(button('Saindo…').disabled).toBe(true)
    expect(button('Apagar conta').disabled).toBe(true)
    await settle()
    otherTab(session('user-a'))
    expect(button('Sair').disabled).toBe(false)
    expect(button('Apagar conta').disabled).toBe(false)
  })

  it('is free as soon as another account comes in, and stays so when the old sign-out ends', async () => {
    const settle = heldLogout()
    render(page())
    fireEvent.click(await screen.findByRole('button', { name: 'Sair' }))
    await waitFor(() => expect(logout).toHaveBeenCalledOnce())
    otherTab(session('user-b'))
    expect(button('Sair').disabled).toBe(false)
    expect(button('Apagar conta').disabled).toBe(false)
    await settle(new Error('Failed to fetch'))
    expect(screen.getByTestId('user').textContent).toBe('user-b')
    expect(button('Sair').disabled).toBe(false)
  })

  it('still says so for a second sign-out of the same account when the first one ends', async () => {
    const settleFirst = heldLogout()
    render(page())
    fireEvent.click(await screen.findByRole('button', { name: 'Sair' }))
    await waitFor(() => expect(logout).toHaveBeenCalledOnce())
    otherTab(null)
    otherTab(session('user-a'))
    const settleSecond = heldLogout()
    fireEvent.click(button('Sair'))
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(2))
    await settleFirst()
    expect(button('Saindo…').disabled).toBe(true)
    await settleSecond()
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('is free again when the sign-out could not run', async () => {
    render(page())
    await screen.findByRole('button', { name: 'Sair' })
    let fail: (reason: Error) => void = () => {}
    mocks.forgetPushDevice.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    fireEvent.click(screen.getByText('leave elsewhere'))
    await waitFor(() => expect(mocks.forgetPushDevice).toHaveBeenCalledOnce())
    expect(button('Saindo…').disabled).toBe(true)
    await act(async () => { fail(new Error('push cleanup failed')) })
    expect(button('Sair').disabled).toBe(false)
    expect(button('Apagar conta').disabled).toBe(false)
  })

  describe('and the Perfil tab behind it', () => {
    const nothing = () => {}
    const tab = (sheetOpen = true) => <AuthProvider>
      <Sheet open={sheetOpen} />
      <ProfileHubPhone lang="pt" theme="light" onLang={nothing} onToggleTheme={nothing} onAccount={nothing} onUpsell={nothing}
        onSubscription={nothing} onPlayer={nothing} onFriends={nothing} onTrophies={nothing} onNotifications={nothing} />
    </AuthProvider>
    /** The two buttons at the end of the tab; a disabled one is in brackets. */
    const wayOut = () => [...document.querySelectorAll<HTMLButtonElement>('.perfil-leave button')]
      .map((each) => each.disabled ? `[${each.textContent}]` : each.textContent)
    const FREE = ['Sair da conta', 'Apagar conta']
    const LEAVING = ['[Saindo…]', '[Apagar conta]']

    it.each([
      ['pt', 'Sair', FREE, LEAVING],
      ['en', 'Sign out', ['Sign out', 'Delete account'], ['[Signing out…]', '[Delete account]']],
      ['es', 'Salir', ['Salir de la cuenta', 'Borrar cuenta'], ['[Saliendo…]', '[Borrar cuenta]']],
    ])('shows a sign-out that started on the sheet, also with the sheet closed (%s)', async (lang, signOutLabel, free, leaving) => {
      setLang(lang as 'pt' | 'en' | 'es')
      const settle = heldLogout()
      const { rerender } = render(tab())
      await waitFor(() => expect(wayOut()).toEqual(free))
      const sheet = document.querySelector<HTMLButtonElement>('.account-foot-signout')!
      expect(sheet.textContent).toBe(signOutLabel)
      fireEvent.click(sheet)
      await waitFor(() => expect(logout).toHaveBeenCalledOnce())
      expect(wayOut()).toEqual(leaving)
      rerender(tab(false))
      expect(wayOut()).toEqual(leaving)
      await settle(new Error('Failed to fetch'))
      expect(screen.getByTestId('user').textContent).toBe('none')
      otherTab(session('user-a'))
      expect(wayOut()).toEqual(free)
    })

    it('shows a sign-out of its own, and is free as soon as another account comes in', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      const settle = heldLogout()
      render(tab(false))
      fireEvent.click(await screen.findByRole('button', { name: 'Sair da conta' }))
      await waitFor(() => expect(logout).toHaveBeenCalledOnce())
      expect(wayOut()).toEqual(LEAVING)
      otherTab(session('user-b'))
      expect(wayOut()).toEqual(FREE)
      await settle(new Error('Failed to fetch'))
      expect(screen.getByTestId('user').textContent).toBe('user-b')
      expect(wayOut()).toEqual(FREE)
    })

    it('is free again when the sign-out could not run', async () => {
      render(tab(false))
      await waitFor(() => expect(wayOut()).toEqual(FREE))
      let fail: (reason: Error) => void = () => {}
      mocks.forgetPushDevice.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
      fireEvent.click(screen.getByText('leave elsewhere'))
      await waitFor(() => expect(mocks.forgetPushDevice).toHaveBeenCalledOnce())
      expect(wayOut()).toEqual(LEAVING)
      await act(async () => { fail(new Error('push cleanup failed')) })
      expect(wayOut()).toEqual(FREE)
    })

    it('still says "Apagando…" for a deletion', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      let refuse: () => void = () => {}
      invoke.mockImplementationOnce(() => new Promise((resolve) => { refuse = () => resolve({ error: { message: 'refused' } }) }))
      render(tab(false))
      fireEvent.click(await screen.findByRole('button', { name: 'Apagar conta' }))
      await waitFor(() => expect(invoke).toHaveBeenCalledOnce())
      expect(wayOut()).toEqual(['[Sair da conta]', '[Apagando…]'])
      await act(async () => { refuse() })
      expect(wayOut()).toEqual(FREE)
    })
  })

  describe('after a sign-in by code', () => {
    const emailField = () => screen.findByPlaceholderText<HTMLInputElement>('seu@email.com')
    const codeField = () => screen.findByPlaceholderText<HTMLInputElement>('código')

    const askForCode = async (email: string) => {
      fireEvent.change(await emailField(), { target: { value: email } })
      fireEvent.click(button('Enviar código'))
      return codeField()
    }

    const signInByCode = async () => {
      stored = null
      const client = await mocks.getSupabase()
      client.auth.signInWithOtp = vi.fn(async () => ({ error: null }))
      client.auth.verifyOtp = vi.fn(async () => {
        stored = session('user-a')
        return { data: { session: stored }, error: null }
      })
      render(page())
      fireEvent.change(await askForCode('user-a@test.invalid'), { target: { value: '123456' } })
      fireEvent.click(button('Confirmar'))
      await screen.findByRole('button', { name: 'Sair' })
    }

    it('goes back to the e-mail step, with no code left', async () => {
      await signInByCode()
      fireEvent.click(button('Sair'))
      await emailField()
      expect(screen.queryByPlaceholderText('código')).toBeNull()
      expect((await askForCode('user-b@test.invalid')).value).toBe('')
    })

    it('goes back to the e-mail step when another tab signs out', async () => {
      await signInByCode()
      otherTab(null)
      await emailField()
      expect(screen.queryByPlaceholderText('código')).toBeNull()
    })

    // The client tells the app that the session is over before its signOut() settles.
    it('keeps the step of a new sign-in when the old sign-out ends after it', async () => {
      await signInByCode()
      const settle = heldLogout()
      fireEvent.click(button('Sair'))
      await waitFor(() => expect(logout).toHaveBeenCalledOnce())
      otherTab(null)
      fireEvent.change(await askForCode('user-b@test.invalid'), { target: { value: '654' } })
      await settle()
      expect((await codeField()).value).toBe('654')
      expect(screen.getByText('user-b@test.invalid')).toBeTruthy()
    })
  })
})
