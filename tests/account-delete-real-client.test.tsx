// @vitest-environment jsdom
//
// auth.deleteAccount and auth.signOut with the real Supabase client and a server made of `fetch`:
// what the client does to the stored session when a refresh or a logout fails is what the refusals
// and the sign-out rely on (the mocked cases are in tests/account-delete-session.test.tsx).
import './dom-setup'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getSupabase: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))

import { AuthProvider } from '../src/auth'
import { useAuth } from '../src/authContext'

const STORAGE_KEY = 'sb-test-auth-token'
const HOUR = 3600

const session = (userId: string, secondsLeft = HOUR, device = 'here') => ({
  access_token: `access-${userId}-${device}`,
  refresh_token: `refresh-${userId}-${device}`,
  token_type: 'bearer',
  expires_in: HOUR,
  expires_at: Math.floor(Date.now() / 1000) + secondsLeft,
  user: { id: userId, email: `${userId}@test.invalid`, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
})
const store = (value: unknown) => localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
const storedUser = () => (JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as { user: { id: string } } | null)?.user.id ?? null
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let refresh: () => Response | Promise<Response>
let logout: () => Response | Promise<Response>
/** The session a code signs in with. */
let verified: () => ReturnType<typeof session>
let calls: string[]
/** The access token each logout was asked with. */
let loggedOut: string[]
let client: SupabaseClient
/** The access tokens whose session the server still holds. */
let open: Set<string>

/** What the login server does with a logout: `local` ends the session of the token, `global` all of its account. */
function endSessions(token: string, scope: string | null) {
  const account = token.slice(0, token.lastIndexOf('-') + 1)
  for (const other of open) if (scope === 'local' ? other === token : other.startsWith(account)) open.delete(other)
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  refresh = () => json({}, 500)
  logout = () => new Response(null, { status: 204 })
  verified = () => session('user-b')
  calls = []
  loggedOut = []
  open = new Set()
  client = device()
  mocks.getSupabase.mockResolvedValue(client)
})

/** A client of the app. `storage` is the one of another device; without it, this browser's. */
function device(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  return createClient('https://test.supabase.invalid', 'anon', {
    auth: { persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, ...(storage && { storage }) },
    global: {
      fetch: async (input, init) => {
        const { pathname, searchParams } = new URL(input instanceof Request ? input.url : String(input))
        const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? ''
        calls.push(pathname)
        if (pathname === '/auth/v1/token') return refresh()
        if (pathname === '/auth/v1/logout') {
          loggedOut.push(token)
          const answer = await logout()
          if (answer.ok) endSessions(token, searchParams.get('scope'))
          return answer
        }
        if (pathname === '/auth/v1/verify') {
          const next = verified()
          open.add(next.access_token)
          return json(next)
        }
        if (pathname === '/auth/v1/user') {
          return open.has(token) ? json(session('user-a').user) : json({ code: 'session_not_found', message: 'refused' }, 403)
        }
        if (pathname === '/functions/v1/delete-account') return json({ ok: true })
        return json(null)
      },
    },
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

function DeleteProbe() {
  const auth = useAuth()
  const [result, setResult] = useState('idle')
  return (
    <>
      <span data-testid="user">{auth.userId ?? 'none'}</span>
      <button onClick={() => void auth.deleteAccount('user-a').then((next) => setResult(next.ok ? 'ok' : next.error ?? 'error'))}>delete</button>
      <span data-testid="result">{result}</span>
    </>
  )
}

/** Opens the app as `user-a`, lets `then` change the storage or the server, and deletes. */
async function removeAfter(then: () => void) {
  store(session('user-a'))
  render(<AuthProvider><DeleteProbe /></AuthProvider>)
  await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-a'))
  then()
  fireEvent.click(screen.getByRole('button', { name: 'delete' }))
  await waitFor(() => expect(screen.getByTestId('result').textContent).not.toBe('idle'))
  return screen.getByTestId('result').textContent
}

const deleted = () => calls.includes('/functions/v1/delete-account')

describe('auth.deleteAccount with the real client', () => {
  it.each(['session_not_found', 'refresh_token_not_found'])('a refresh refused as %s is a session that ended', async (code) => {
    expect(await removeAfter(() => {
      store(session('user-a', -60))
      refresh = () => json({ code, message: 'refused' }, 400)
    })).toBe('session-ended')
    expect(deleted()).toBe(false)
    expect(storedUser()).toBeNull()
    expect(screen.getByTestId('user').textContent).toBe('none')
  })

  it('another account stored during the refresh is named, and stays', async () => {
    expect(await removeAfter(() => {
      store(session('user-a', -60))
      refresh = () => {
        store(session('user-b'))
        return json(session('user-a'))
      }
    })).toBe('account-changed')
    expect(deleted()).toBe(false)
    expect(storedUser()).toBe('user-b')
  })

  it('a logout the server fails does not leave the deleted account stored', async () => {
    expect(await removeAfter(() => { logout = () => json({ message: 'down' }, 500) })).toBe('ok')
    expect(calls).toContain('/auth/v1/logout')
    expect(storedUser()).toBeNull()
    expect(screen.getByTestId('user').textContent).toBe('none')
  })
})

function SignOutProbe() {
  const auth = useAuth()
  const [done, setDone] = useState(false)
  return (
    <>
      <span data-testid="user">{auth.ready ? auth.userId ?? 'none' : 'booting'}</span>
      <button onClick={() => void auth.signOut().then(() => setDone(true))}>sign out</button>
      <span data-testid="done">{String(done)}</span>
    </>
  )
}

const openApp = async (shown: string) => {
  render(<AuthProvider><SignOutProbe /></AuthProvider>)
  await waitFor(() => expect(screen.getByTestId('user').textContent).toBe(shown))
}

const signOut = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'sign out' }))
  await waitFor(() => expect(screen.getByTestId('done').textContent).toBe('true'))
}

/** The page opens again, with a client that only knows what the browser stored. */
const reload = async (shown: string) => {
  cleanup()
  mocks.getSupabase.mockResolvedValue(device())
  await openApp(shown)
}

/**
 * Clicks `leave` while the client renews the session of user-a. The renewal is answered first, and
 * the logout `turns` microtasks later, so over a few turns the renewed session is saved before,
 * during and after the removal of the stored one.
 */
async function leaveDuringRenewal(leave: HTMLElement, turns: number, answer: () => Response | Promise<Response>) {
  let renew: () => void = () => {}
  let answerLogout: () => void = () => {}
  const renewed = new Promise<void>((resolve) => { renew = resolve })
  const held = new Promise<void>((resolve) => { answerLogout = resolve })
  refresh = () => renewed.then(() => json(session('user-a', HOUR, 'renewed')))
  logout = () => held.then(answer)
  const supabase = await mocks.getSupabase() as SupabaseClient
  loggedOut = []
  fireEvent.click(leave)
  await waitFor(() => expect(loggedOut).toEqual(['access-user-a-here']))
  calls = []
  const renewal = supabase.auth.refreshSession()
  await waitFor(() => expect(calls).toEqual(['/auth/v1/token']))
  await act(async () => {
    renew()
    for (let turn = 0; turn < turns; turn++) await Promise.resolve()
    answerLogout()
    await renewal
  })
}

/** Enough microtasks for the renewed session to be saved before the logout is answered. */
const TURNS = Array.from({ length: 9 }, (_, turns) => turns)

describe('auth.signOut with the real client', () => {
  const failures: [string, () => Response][] = [
    ['the server fails', () => json({ message: 'down' }, 500)],
    ['the gateway fails', () => json({ message: 'down' }, 503)],
    ['the network fails', () => { throw new TypeError('Failed to fetch') }],
  ]

  it('ends the session of this device and leaves the same account open on another one', async () => {
    const here = session('user-a')
    const there = session('user-a', HOUR, 'there')
    open = new Set([here.access_token, there.access_token])
    store(here)
    const kept = new Map([[STORAGE_KEY, JSON.stringify(there)]])
    const other = device({
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => { kept.set(key, value) },
      removeItem: (key) => { kept.delete(key) },
    })
    expect((await other.auth.getUser()).data.user?.id).toBe('user-a')

    await openApp('user-a')
    await signOut()

    expect(screen.getByTestId('user').textContent).toBe('none')
    expect(storedUser()).toBeNull()
    expect([...open]).toEqual([there.access_token])
    expect((await other.auth.getUser()).data.user?.id).toBe('user-a')
  })

  it.each(failures)('a logout that fails because %s does not bring the account back on a reload', async (_, fail) => {
    store(session('user-a'))
    await openApp('user-a')
    logout = fail
    await signOut()
    expect(calls).toContain('/auth/v1/logout')
    expect(screen.getByTestId('user').textContent).toBe('none')
    expect(storedUser()).toBeNull()
    await reload('none')
  })

  it.each(failures)('a renewal saved while the logout fails because %s does not bring the account back', async (_, fail) => {
    let savedAgain = 0
    for (const turns of TURNS) {
      mocks.getSupabase.mockResolvedValue(device())
      store(session('user-a'))
      await openApp('user-a')
      await leaveDuringRenewal(screen.getByRole('button', { name: 'sign out' }), turns, fail)
      await waitFor(() => expect(screen.getByTestId('done').textContent).toBe('true'))
      if (loggedOut.includes('access-user-a-renewed')) savedAgain++
      expect({ turns, stored: storedUser() }).toEqual({ turns, stored: null })
      expect(screen.getByTestId('user').textContent).toBe('none')
      await reload('none')
      cleanup()
    }
    // Some of the turns hit the moment this is about: saved again after the removal.
    expect(savedAgain).toBeGreaterThan(0)
  })

  it('keeps another account stored during the second logout a renewal causes', async () => {
    let savedAgain = 0
    for (const turns of TURNS) {
      mocks.getSupabase.mockResolvedValue(device())
      store(session('user-a'))
      await openApp('user-a')
      let arrived = false
      await leaveDuringRenewal(screen.getByRole('button', { name: 'sign out' }), turns, () => {
        arrived = loggedOut.length === 2
        if (arrived) store(session('user-b'))
        return json({ message: 'down' }, 500)
      })
      await waitFor(() => expect(screen.getByTestId('done').textContent).toBe('true'))
      if (arrived) savedAgain++
      expect({ turns, stored: storedUser() }).toEqual({ turns, stored: arrived ? 'user-b' : null })
      cleanup()
      localStorage.clear()
    }
    expect(savedAgain).toBeGreaterThan(0)
  })

  it('keeps the same account when another tab signs out and in again during the second logout a renewal causes', async () => {
    let cameBack = 0
    verified = () => session('user-a', HOUR, 'back')
    for (const turns of TURNS) {
      const other = device()
      mocks.getSupabase.mockResolvedValue(device())
      store(session('user-a'))
      await openApp('user-a')
      const shows = (user: string) => waitFor(() => expect(screen.getByTestId('user').textContent).toBe(user))
      let back = false
      await leaveDuringRenewal(screen.getByRole('button', { name: 'sign out' }), turns, async () => {
        // The third logout is the one of the other tab.
        if (loggedOut.length === 3) return new Response(null, { status: 204 })
        if (loggedOut.length === 2) {
          await other.auth.signOut({ scope: 'local' })
          await shows('none')
          await other.auth.verifyOtp({ email: 'user-a@test.invalid', token: '123456', type: 'email' })
          await shows('user-a')
          back = true
        }
        return json({ message: 'down' }, 500)
      })
      await waitFor(() => expect(screen.getByTestId('done').textContent).toBe('true'))
      if (back) cameBack++
      expect({ turns, stored: storedUser() }).toEqual({ turns, stored: back ? 'user-a' : null })
      expect(screen.getByTestId('user').textContent).toBe(back ? 'user-a' : 'none')
      if (back) await reload('user-a')
      cleanup()
      localStorage.clear()
    }
    expect(cameBack).toBeGreaterThan(0)
  })

  it('keeps the session another tab opened for another account, and shows it', async () => {
    store(session('user-a'))
    await openApp('user-a')
    store(session('user-b'))
    await signOut()
    expect(calls).not.toContain('/auth/v1/logout')
    expect(storedUser()).toBe('user-b')
    expect(screen.getByTestId('user').textContent).toBe('user-b')
  })

  it.each(failures)('keeps the session of another account stored while the logout fails because %s', async (_, fail) => {
    store(session('user-a'))
    await openApp('user-a')
    logout = () => {
      store(session('user-b'))
      return fail()
    }
    await signOut()
    expect(storedUser()).toBe('user-b')
    await reload('user-b')
  })
})

// The logout can take half a minute on a bad network. The player signs in as someone else meanwhile.
describe('another account that comes in while the logout is pending', () => {
  const A = 'access-user-a-here'
  const B = 'access-user-b-here'
  const answers: [string, () => Response][] = [
    ['works', () => new Response(null, { status: 204 })],
    ['finds the session already over', () => json({ code: 'session_not_found', message: 'refused' }, 403)],
    ['fails on the server', () => json({ message: 'down' }, 500)],
    ['fails on the network', () => { throw new TypeError('Failed to fetch') }],
  ]

  const code = { email: 'user-b@test.invalid', token: '123456', type: 'email' } as const
  const signIn = (tab: SupabaseClient) => act(async () => { await tab.auth.verifyOtp(code) })
  const arrivals: [string, () => Promise<void>][] = [
    ['by a code in another tab', () => signIn(device())],
    ['in another tab this one has not heard of', async () => {
      open.add(B)
      store(session('user-b'))
    }],
    ['by a code in this tab, signed out by another one', async () => {
      localStorage.removeItem(STORAGE_KEY)
      act(() => { storageNotice(STORAGE_KEY, null) })
      expect(screen.getByTestId('user').textContent).toBe('none')
      await signIn(client)
    }],
  ]

  /** Holds the logout of user-a, started by `leave`, until `arrive` is over; then `answer` comes. */
  async function arriveDuring(leave: () => void, arrive: () => Promise<void>, answer: () => Response) {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    logout = () => held.then(answer)
    leave()
    await waitFor(() => expect(loggedOut).toEqual([A]))
    await arrive()
    expect(storedUser()).toBe('user-b')
    release()
  }

  const staysIn = async () => {
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-b'))
    // Late notices of the client, to this tab and to the others.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 50) }))
    expect(screen.getByTestId('user').textContent).toBe('user-b')
    expect(storedUser()).toBe('user-b')
    expect(loggedOut).toEqual([A])
    expect(open.has(B)).toBe(true)
  }

  describe.each(arrivals)('%s', (_, arrive) => {
    it.each(answers)('stays signed in, also after a reload, when the logout %s', async (_name, answer) => {
      open.add(A)
      store(session('user-a'))
      await openApp('user-a')
      await arriveDuring(() => fireEvent.click(screen.getByRole('button', { name: 'sign out' })), arrive, answer)
      await waitFor(() => expect(screen.getByTestId('done').textContent).toBe('true'))
      await staysIn()
      await reload('user-b')
    })

    it.each(answers)('stays signed in when it follows a deletion whose logout %s', async (_name, answer) => {
      open.add(A)
      store(session('user-a'))
      render(<AuthProvider><DeleteProbe /></AuthProvider>)
      await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('user-a'))
      await arriveDuring(() => fireEvent.click(screen.getByRole('button', { name: 'delete' })), arrive, answer)
      await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('ok'))
      await staysIn()
    })
  })

  it('is not signed out in place of an account whose token could not be renewed', async () => {
    store(session('user-a'))
    await openApp('user-a')
    store(session('user-a', -60))
    refresh = () => {
      open.add(B)
      store(session('user-b'))
      return json(session('user-a'))
    }
    await signOut()
    expect(loggedOut).toEqual([])
    expect(storedUser()).toBe('user-b')
    expect(screen.getByTestId('user').textContent).toBe('user-b')
  })
})

/** What the browser tells a tab when another one changes the stored session. */
const storageNotice = (key: string | null, newValue: string | null) =>
  window.dispatchEvent(new StorageEvent('storage', { key, newValue }))

describe('another tab of the same browser', () => {
  const failures: [string, () => Response][] = [
    ['the server fails', () => json({ message: 'down' }, 500)],
    ['the network fails', () => { throw new TypeError('Failed to fetch') }],
  ]

  // The two tabs share the window of jsdom, which never tells itself what it stored: here a removal does.
  beforeEach(() => {
    const target = Object.hasOwn(localStorage, 'removeItem') ? localStorage : Storage.prototype
    const removeItem = target.removeItem
    vi.spyOn(target, 'removeItem').mockImplementation((key: string) => {
      const stored = localStorage.getItem(key) !== null
      removeItem.call(localStorage, key)
      if (stored) setTimeout(() => act(() => { storageNotice(key, null) }))
    })
  })

  /** One more tab, with its own client on the shared storage. Only the last one opened can act: getSupabase answers with its client. */
  const openTab = async (probe: ReactElement, shown: string) => {
    mocks.getSupabase.mockResolvedValue(device())
    const listen = vi.spyOn(window, 'addEventListener').mockClear()
    const tab = within(render(<AuthProvider>{probe}</AuthProvider>, { container: document.body.appendChild(document.createElement('div')) }).container)
    await waitFor(() => expect(tab.getByTestId('user').textContent).toBe(shown))
    // The account is on screen before the effects run, and a notice sent in between is lost.
    await waitFor(() => expect(listen.mock.calls.map(([type]) => type)).toContain('storage'))
    return tab
  }
  const shownIn = (tab: Awaited<ReturnType<typeof openTab>>) => tab.getByTestId('user').textContent
  const settle = () => act(() => new Promise((resolve) => { setTimeout(resolve, 50) }))

  it.each([...failures, ['nothing fails', () => new Response(null, { status: 204 })] satisfies (typeof failures)[number]])('signs out with the tab that signed out when %s', async (_, answer) => {
    store(session('user-a'))
    const other = await openTab(<SignOutProbe />, 'user-a')
    const leaving = await openTab(<SignOutProbe />, 'user-a')
    logout = answer
    fireEvent.click(leaving.getByRole('button', { name: 'sign out' }))
    await waitFor(() => expect(leaving.getByTestId('done').textContent).toBe('true'))
    await waitFor(() => expect(shownIn(other)).toBe('none'))
    expect(shownIn(leaving)).toBe('none')
    expect(calls.filter((path) => path === '/auth/v1/logout')).toHaveLength(1)
  })

  it.each(failures)('signs out with the tab that signed out when %s and a renewal is saved meanwhile', async (_, fail) => {
    let savedAgain = 0
    for (const turns of TURNS) {
      store(session('user-a'))
      const other = await openTab(<SignOutProbe />, 'user-a')
      const leaving = await openTab(<SignOutProbe />, 'user-a')
      await leaveDuringRenewal(leaving.getByRole('button', { name: 'sign out' }), turns, fail)
      await waitFor(() => expect(leaving.getByTestId('done').textContent).toBe('true'))
      await waitFor(() => expect({ turns, other: shownIn(other) }).toEqual({ turns, other: 'none' }))
      expect(shownIn(leaving)).toBe('none')
      if (loggedOut.includes('access-user-a-renewed')) savedAgain++
      cleanup()
    }
    expect(savedAgain).toBeGreaterThan(0)
  })

  it.each(failures)('signs out with the tab that deleted the account when %s on the logout', async (_, fail) => {
    store(session('user-a'))
    const other = await openTab(<SignOutProbe />, 'user-a')
    const leaving = await openTab(<DeleteProbe />, 'user-a')
    logout = fail
    fireEvent.click(leaving.getByRole('button', { name: 'delete' }))
    await waitFor(() => expect(leaving.getByTestId('result').textContent).toBe('ok'))
    await waitFor(() => expect(shownIn(other)).toBe('none'))
  })

  it.each(failures)('stays in another account when told late of a sign-out where %s', async (_, fail) => {
    store(session('user-a'))
    const leaving = await openTab(<SignOutProbe />, 'user-a')
    logout = fail
    fireEvent.click(leaving.getByRole('button', { name: 'sign out' }))
    await waitFor(() => expect(leaving.getByTestId('done').textContent).toBe('true'))
    store(session('user-b'))
    const other = await openTab(<SignOutProbe />, 'user-b')
    act(() => { storageNotice(STORAGE_KEY, null) })
    await settle()
    expect(shownIn(other)).toBe('user-b')
    expect(storedUser()).toBe('user-b')
  })

  it('stays signed in when another tab renews the session or removes another key', async () => {
    store(session('user-a'))
    const tab = await openTab(<SignOutProbe />, 'user-a')
    const renewed = session('user-a', HOUR, 'renewed')
    store(renewed)
    act(() => {
      storageNotice(STORAGE_KEY, JSON.stringify(renewed))
      storageNotice(`${STORAGE_KEY}-code-verifier`, null)
    })
    await settle()
    expect(shownIn(tab)).toBe('user-a')
  })

  it('signs out when another tab clears the whole storage', async () => {
    store(session('user-a'))
    const tab = await openTab(<SignOutProbe />, 'user-a')
    localStorage.clear()
    act(() => { storageNotice(null, null) })
    await waitFor(() => expect(shownIn(tab)).toBe('none'))
  })
})
