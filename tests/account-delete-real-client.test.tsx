// @vitest-environment jsdom
//
// auth.deleteAccount with the real Supabase client and a server made of `fetch`: what the client
// does to the stored session when a refresh or a logout fails is what the refusals and the sign-out
// rely on (the mocked cases are in tests/account-delete-session.test.tsx).
import './dom-setup'
import { createClient } from '@supabase/supabase-js'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getSupabase: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))

import { AuthProvider } from '../src/auth'
import { useAuth } from '../src/authContext'

const STORAGE_KEY = 'sb-test-auth-token'
const HOUR = 3600

const session = (userId: string, secondsLeft = HOUR) => ({
  access_token: `access-${userId}`,
  refresh_token: `refresh-${userId}`,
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
let client: ReturnType<typeof createClient>

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  refresh = () => json({}, 500)
  logout = () => new Response(null, { status: 204 })
  calls = []
  client = createClient('https://test.supabase.invalid', 'anon', {
    auth: { persistSession: true, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input) => {
        const { pathname } = new URL(input instanceof Request ? input.url : String(input))
        calls.push(pathname)
        if (pathname === '/auth/v1/token') return refresh()
        if (pathname === '/auth/v1/logout') return logout()
        if (pathname === '/functions/v1/delete-account') return json({ ok: true })
        return json(null)
      },
    },
  })
  mocks.getSupabase.mockResolvedValue(client)
})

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
