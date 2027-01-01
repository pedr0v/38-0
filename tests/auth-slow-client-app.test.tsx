// @vitest-environment jsdom
//
// The file of the Auth client takes 12 seconds to come while the page opens from Google, Apple or a
// payment. What the address carries (`?code=`, `?paid=1`, `?account=1`) and the purchase that waits for
// the account are read once the client is there, so the app has to wait for it. The real App, AuthProvider
// and supabase-js run here; only the file's delay and the network are fake.
import './dom-setup'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.invalid')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
  return { startCheckout: vi.fn() }
})
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  billingConfigured: () => true,
  startCheckout: mocks.startCheckout,
}))
// Same stubs as tests/checkout-sign-in.test.tsx: no ads, squads, Season or room here.
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/data/squads', () => ({
  loadPool: async () => [],
  loadChampionsPool: async () => [],
  getPool: () => [],
  getChampionsPool: () => [],
}))
vi.mock('../src/screens/Season', () => ({ Season: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))

const CLIENT_DELAY_MS = 12_000
const realSetTimeout = globalThis.setTimeout
const SESSION_KEY = 'sb-test-auth-token'
const USER = { id: 'player', aud: 'authenticated', email: 'craque@test.invalid', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
const newSession = () => ({
  access_token: 'access', refresh_token: 'refresh', token_type: 'bearer', expires_in: 3_600,
  expires_at: Math.floor(Date.now() / 1_000) + 3_600, user: USER,
})

type ActEnvironment = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
let actEnvironment: boolean | undefined
let root: Root | null = null
/** The payment reached the profile of the player. */
let paid = false
const exchanged: unknown[] = []

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

async function network(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.searchParams.get('grant_type') === 'pkce') {
    exchanged.push(JSON.parse(String(init?.body)))
    return json(newSession())
  }
  if (url.pathname === '/auth/v1/user') return json(USER)
  if (url.pathname === '/rest/v1/profiles') return json([{ id: USER.id, display_name: 'Craque', paid, paid_until: null }])
  return json([])
}

/** Opens the site at `path`, as the browser does when it comes back from another site. */
async function openSite(path: string) {
  history.replaceState(null, '', path)
  // The Home, a part of it and the account drawer are files of their own: with them here already, only the client is slow.
  const [{ default: App }, { AuthProvider }, { createRoot }] = await Promise.all([
    import('../src/App'), import('../src/auth'), import('react-dom/client'),
    import('../src/screens/Home'), import('../src/components/FreeDraftEntry'), import('../src/components/AccountModal'),
  ])
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  root.render(createElement(AuthProvider, null, createElement(App)))
}

/** The clock moves in small steps, and the page renders between them. */
async function wait(ms: number) {
  for (let passed = 0; passed < ms; passed += 500) {
    await vi.advanceTimersByTimeAsync(500)
    for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => { setImmediate(resolve) })
  }
}

/** React keeps a placeholder for up to 300 ms of the real clock before it shows the Home in its place. */
const homeCanShow = () => new Promise((resolve) => { realSetTimeout(resolve, 500) })

beforeEach(() => {
  vi.resetModules()
  // Registered again for each page: the answer of a mock is kept across vi.resetModules().
  vi.doMock('@supabase/supabase-js', async (importOriginal) => {
    await new Promise((resolve) => { setTimeout(resolve, CLIENT_DELAY_MS) })
    return importOriginal()
  })
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  paid = false
  exchanged.length = 0
  mocks.startCheckout.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('fetch', vi.fn(network))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  actEnvironment = (globalThis as ActEnvironment).IS_REACT_ACT_ENVIRONMENT
  // Inside one `act` the renders wait for its end, and the page would never show what it does meanwhile.
  ;(globalThis as ActEnvironment).IS_REACT_ACT_ENVIRONMENT = false
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})

afterEach(async () => {
  root?.unmount()
  root = null
  document.body.replaceChildren()
  vi.useRealTimers()
  ;(globalThis as ActEnvironment).IS_REACT_ACT_ENVIRONMENT = actEnvironment
  await vi.dynamicImportSettled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  history.replaceState(null, '', '/')
})

const shownAccount = () => document.querySelector('.site-header-account')?.textContent ?? null
const drawer = () => document.querySelector('.account-drawer')
const param = (name: string) => new URLSearchParams(location.search).get(name)

it('signs in with the code of Google or Apple when the client comes late', async () => {
  localStorage.setItem(`${SESSION_KEY}-code-verifier`, JSON.stringify('verifier'))
  await openSite('/?code=abc123')
  await wait(CLIENT_DELAY_MS - 500)
  await homeCanShow()
  // The Home cleans the address when it opens, so it cannot open before the client has read the code.
  expect(param('code')).toBe('abc123')
  expect(shownAccount()).toBeNull()

  await wait(1_000)
  await vi.waitFor(() => expect(shownAccount()).toContain('Craque'))
  expect(exchanged).toEqual([{ auth_code: 'abc123', code_verifier: 'verifier' }])
  expect(localStorage.getItem(SESSION_KEY)).not.toBeNull()
})

it('opens the payment that waited for that sign-in, once', async () => {
  localStorage.setItem(`${SESSION_KEY}-code-verifier`, JSON.stringify('verifier'))
  const { rememberCheckoutForOAuth } = await import('../src/checkoutSignIn')
  rememberCheckoutForOAuth({ kind: 'intent', intent: { method: 'card', cycle: 'annual' } })
  await openSite('/?code=abc123')
  await wait(CLIENT_DELAY_MS - 500)
  expect(mocks.startCheckout).not.toHaveBeenCalled()

  await wait(1_000)
  await vi.waitFor(() => expect(mocks.startCheckout).toHaveBeenCalled())
  await wait(5_000)
  expect(mocks.startCheckout).toHaveBeenCalledOnce()
  expect(mocks.startCheckout).toHaveBeenCalledWith('card-annual', expect.objectContaining({ owner: expect.objectContaining({ userId: USER.id }) as unknown }))
})

// `?paid=1` is the way back from a payment and `?account=1` the one from the billing portal.
it.each(['paid', 'account'])('keeps looking for the membership after ?%s=1, until the payment lands', async (name) => {
  localStorage.setItem(SESSION_KEY, JSON.stringify(newSession()))
  await openSite(`/?${name}=1`)
  await wait(CLIENT_DELAY_MS - 500)
  expect(param(name)).toBe('1')

  await wait(1_000)
  await vi.waitFor(() => expect(drawer()?.textContent).toContain('FREE'))
  expect(param(name)).toBeNull()
  // The provider tells the server about the payment after the player is back.
  paid = true
  await wait(20_000)
  expect(drawer()?.textContent).toContain('★ MEMBER')
})
