// @vitest-environment jsdom
//
// The file of the Auth client does not load while the page opens. The account has to show once the file
// is back, without a reload: src/lib/supabase.ts and src/auth.tsx run as they are, only the package is fake.
import './dom-setup'
import { act, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.invalid')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
  return { createClient: vi.fn() }
})
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))

const SESSION = { access_token: 'token', user: { id: 'player', email: 'player@test.invalid' } }
const unsubscribe = vi.fn()
const onAuthStateChange = vi.fn(() => ({ data: { subscription: { unsubscribe } } }))
const client = {
  auth: { getSession: async () => ({ data: { session: SESSION }, error: null }), onAuthStateChange },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  rpc: async () => ({ data: null, error: null }),
}
const fileIsDown = () => mocks.createClient.mockImplementation(() => { throw new TypeError('Importing a module script failed.') })
const fileIsBack = () => mocks.createClient.mockImplementation(() => client)
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
/** Every state the page rendered, in order. */
const states: string[] = []
const shown = () => screen.getByTestId('auth').textContent

/** Opens a page of a player who is already signed in. */
async function openPage(strict = false) {
  vi.resetModules()
  const { AuthProvider } = await import('../src/auth')
  const { useAuth } = await import('../src/authContext')
  const { getSupabase } = await import('../src/lib/supabase')
  function Probe() {
    const auth = useAuth()
    const state = `${auth.ready ? 'ready' : 'waiting'}|${auth.userId ?? 'signed out'}`
    states.push(state)
    return <span data-testid="auth">{state}</span>
  }
  const page = <AuthProvider><Probe /></AuthProvider>
  const view = render(strict ? <StrictMode>{page}</StrictMode> : page)
  return { ...view, getSupabase }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  states.length = 0
  localStorage.clear()
  localStorage.setItem('sb-test-auth-token', JSON.stringify(SESSION))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers() })

it.each([['', false], [' in StrictMode', true]])('shows the account when another caller loads the client later, with one subscription%s', async (_name, strict) => {
  fileIsDown()
  const { getSupabase, unmount } = await openPage(strict)
  await wait(0)
  expect(shown()).toBe('ready|signed out')

  fileIsBack()
  mocks.createClient.mockClear()
  await act(async () => { await Promise.all([getSupabase(), getSupabase()]) })
  await wait(0)
  expect(shown()).toBe('ready|player')
  await wait(120_000)
  expect(mocks.createClient).toHaveBeenCalledOnce()
  expect(onAuthStateChange).toHaveBeenCalledOnce()
  unmount()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('asks for the client again by itself, and shows the account once the file is back', async () => {
  fileIsDown()
  await openPage()
  await wait(5_000)
  expect(shown()).toBe('ready|signed out')
  fileIsBack()
  await wait(15_000)
  expect(shown()).toBe('ready|player')
  expect(onAuthStateChange).toHaveBeenCalledOnce()
})

it('stops asking after a few tries when the file never comes back', async () => {
  fileIsDown()
  await openPage()
  await wait(120_000)
  const tries = mocks.createClient.mock.calls.length
  await wait(3_600_000)
  expect(mocks.createClient).toHaveBeenCalledTimes(tries)
  expect(shown()).toBe('ready|signed out')
})

it('does not subscribe when the screen is gone before the client comes', async () => {
  fileIsDown()
  const { getSupabase, unmount } = await openPage()
  await wait(0)
  unmount()
  fileIsBack()
  await getSupabase()
  await wait(120_000)
  expect(onAuthStateChange).not.toHaveBeenCalled()
})

it('waits for a slow file, and opens with the account when it comes', async () => {
  let deliver = () => {}
  const file = new Promise<void>((resolve) => { deliver = resolve })
  vi.doMock('@supabase/supabase-js', async () => {
    await file
    return { createClient: mocks.createClient }
  })
  fileIsBack()
  await openPage()
  await wait(120_000)
  expect(shown()).toBe('waiting|signed out')
  await act(async () => { deliver(); await file })
  vi.useRealTimers()
  await vi.waitFor(() => expect(shown()).toBe('ready|player'))
  // Never ready without the account: the screens read that as a player who is signed out.
  expect(states).not.toContain('ready|signed out')
  expect(onAuthStateChange).toHaveBeenCalledOnce()
})
