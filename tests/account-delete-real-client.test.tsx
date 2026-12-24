// @vitest-environment jsdom
//
// auth.deleteAccount and auth.signOut with the real Supabase client and a server made of `fetch`:
// what the client does to the stored session when a refresh or a logout fails is what the refusals
// and the sign-out rely on (the mocked cases are in tests/account-delete-session.test.tsx).
import './dom-setup'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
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

let refresh: () => Response
let logout: () => Response
let calls: string[]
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
  calls = []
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
          const answer = logout()
          if (answer.ok) endSessions(token, searchParams.get('scope'))
          return answer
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
