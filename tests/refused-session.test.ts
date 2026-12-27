// @vitest-environment jsdom
//
// A device whose clock is behind keeps a token the server already refuses (card #3331). The real
// client of the app (getSupabase) runs here against a server made of `fetch` that has its own clock:
// the token is refused by the hour of the server, in the formats of PostgREST and of the gateway of
// the Edge Functions, while the device still counts it as valid.
import './dom-setup'
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetBackendStatusForTests } from '../src/backendStatus'
import { REMOTE_FLAGS_OVERRIDE_KEY } from '../src/remoteFlags'
import { FRESH_TOKEN_MS, REFUSED_SESSION_WAIT_MS, retryRefusedSession, type SessionSource } from '../src/refusedSession'

const URL_BASE = 'https://test.supabase.invalid'
const STORAGE_KEY = 'sb-test-auth-token'
const ANON = 'sb_publishable_test'
const HOUR = 3600
/** How far the clock of the device is behind the server. */
const BEHIND = 50 * 60

const JWT_EXPIRED = { code: 'PGRST303', details: null, hint: null, message: 'JWT expired' }
const GATEWAY_REFUSAL = { code: 'UNAUTHORIZED_ASYMMETRIC_JWT', message: 'Invalid JWT' }

type Call = { url: string; path: string; method: string; body: unknown; token: string | null; headers: Headers; signal: AbortSignal | null | undefined }
type Handler = (call: Call) => Response | undefined | Promise<Response | undefined>

const serverNow = () => Math.floor(Date.now() / 1000) + BEHIND
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
let serial = 0

/** A session as Auth issues it: `expires_at` by the clock of the server. */
function session(userId: string, secondsLeft = HOUR) {
  const exp = serverNow() + secondsLeft
  serial += 1
  return {
    access_token: `${part({ alg: 'ES256', typ: 'JWT' })}.${part({ sub: userId, role: 'authenticated', exp, name: 'Zé', serial })}.c2ln`,
    refresh_token: `refresh-${userId}-${serial}`,
    token_type: 'bearer',
    expires_in: HOUR,
    expires_at: exp,
    user: { id: userId, email: `${userId}@test.invalid`, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
  }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const store = (value: unknown) => localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
const expiredOnServer = (token: string) =>
  (JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { exp: number }).exp <= serverNow()

let calls: Call[]
let handle: Handler
let refresh: () => Response | Promise<Response>
let client: SupabaseClient

const to = (path: string) => calls.filter((call) => call.path === path)
const refreshes = () => to('/auth/v1/token').length

beforeEach(async () => {
  resetBackendStatusForTests()
  localStorage.clear()
  vi.resetModules()
  vi.stubEnv('VITE_SUPABASE_URL', URL_BASE)
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', ANON)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  calls = []
  handle = () => undefined
  refresh = () => json(session('user-a'))
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    const token = headers.get('Authorization')?.replace('Bearer ', '') ?? null
    const call: Call = {
      url: String(input), path: new URL(input).pathname, method: init?.method ?? 'GET', body: init?.body, token, headers, signal: init?.signal,
    }
    calls.push(call)
    const special = await handle(call)
    if (special) return special
    if (call.path === '/auth/v1/token') return refresh()
    if (token && token !== ANON && expiredOnServer(token)) {
      if (call.path.startsWith('/rest/')) return json(JWT_EXPIRED, 401)
      if (call.path.startsWith('/functions/')) return json(GATEWAY_REFUSAL, 401)
    }
    return json({ ok: true })
  })
  const { getSupabase } = await import('../src/lib/supabase')
  client = (await getSupabase())!
  await client.auth.stopAutoRefresh()
})

afterEach(async () => {
  await client.auth.stopAutoRefresh()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Expired on the server 10 minutes ago; the slow device still gives it 40 minutes. */
function storeRefusedSession(userId = 'user-a') {
  const stored = session(userId, -10 * 60)
  expect(stored.expires_at * 1000).toBeGreaterThan(Date.now() + 90_000)
  store(stored)
  return stored
}

describe('a session the server refuses and the device still counts as valid', () => {
  it('PostgREST (PGRST303): one refresh, and the call again with the new token', async () => {
    const old = storeRefusedSession()
    const { data, error } = await client.rpc('touch_presence', { p_screen: 'home' })
    expect(error).toBeNull()
    expect(data).toEqual({ ok: true })
    expect(refreshes()).toBe(1)
    const [first, second, ...more] = to('/rest/v1/rpc/touch_presence')
    expect(more).toEqual([])
    expect(first.token).toBe(old.access_token)
    expect(second.token).not.toBe(old.access_token)
    expect(expiredOnServer(second.token!)).toBe(false)
  })

  it.each(['UNAUTHORIZED_ASYMMETRIC_JWT', 'UNAUTHORIZED_LEGACY_JWT'])('the gateway of the Edge Functions (%s): the same', async (code) => {
    const old = storeRefusedSession()
    handle = (call) => call.path === '/functions/v1/friends' && call.token === old.access_token
      ? json({ code, message: 'Invalid JWT' }, 401)
      : undefined
    const { data, error } = await client.functions.invoke('friends', { body: { action: 'list' } })
    expect(error).toBeNull()
    expect(data).toEqual({ ok: true })
    expect(refreshes()).toBe(1)
    expect(to('/functions/v1/friends')).toHaveLength(2)
  })

  it('a function called in the region of the database is repeated there', async () => {
    localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ functions_near_database: true }))
    const old = storeRefusedSession()
    const { data, error } = await client.functions.invoke('friends', { body: { action: 'list' } })
    expect(error).toBeNull()
    expect(data).toEqual({ ok: true })
    expect(refreshes()).toBe(1)
    const [first, second, ...more] = to('/functions/v1/friends')
    expect(more).toEqual([])
    expect(first.token).toBe(old.access_token)
    expect(expiredOnServer(second.token!)).toBe(false)
    expect([first.url, second.url]).toEqual(Array(2).fill(`${URL_BASE}/functions/v1/friends?forceFunctionRegion=sa-east-1`))
  })

  it('repeats the same method, body and headers, with only the token changed', async () => {
    storeRefusedSession()
    await client.functions.invoke('multiplayer-room', {
      body: { action: 'join', code: 'ABC123' }, headers: { 'x-request-id': 'r-1' },
    })
    const [first, second] = to('/functions/v1/multiplayer-room')
    expect(second.method).toBe('POST')
    expect(second.body).toBe(JSON.stringify({ action: 'join', code: 'ABC123' }))
    expect(second.body).toBe(first.body)
    const others = (call: Call) => [...call.headers].filter(([name]) => name !== 'authorization')
    expect(others(second)).toEqual(others(first))
    expect(second.headers.get('x-request-id')).toBe('r-1')

    storeRefusedSession()
    calls = []
    await client.from('profiles').update({ name: 'Zé' }).eq('id', 'user-a')
    const patches = to('/rest/v1/profiles')
    expect(patches.map(({ method, body }) => ({ method, body }))).toEqual([
      { method: 'PATCH', body: '{"name":"Zé"}' }, { method: 'PATCH', body: '{"name":"Zé"}' },
    ])
  })

  it('several calls refused together share one refresh', async () => {
    storeRefusedSession()
    const answers = await Promise.all([
      client.rpc('one'), client.rpc('two'), client.rpc('three'),
      client.functions.invoke('friends', { body: {} }), client.functions.invoke('multiplayer-room', { body: {} }),
    ])
    expect(answers.map(({ error }) => error)).toEqual([null, null, null, null, null])
    expect(refreshes()).toBe(1)
    expect(calls).toHaveLength(11)
  })

  // The Auth client shares a refresh in flight, but a call that asks right after it ends starts another.
  it('several calls refused together ask the Auth client once', async () => {
    const [old, next] = [session('user-a', -60), session('user-a')]
    const auth = {
      getSession: vi.fn(async () => ({ data: { session: old } })),
      refreshSession: vi.fn(async () => ({ data: { session: next, user: next.user }, error: null })),
    }
    const send = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Headers(init?.headers).get('Authorization') === `Bearer ${old.access_token}` ? json(JWT_EXPIRED, 401) : json({ ok: true }))
    const call = retryRefusedSession(send, URL_BASE, () => auth as unknown as SessionSource)
    const answers = await Promise.all(['one', 'two', 'three'].map((name) =>
      call(`${URL_BASE}/rest/v1/rpc/${name}`, { method: 'POST', headers: { Authorization: `Bearer ${old.access_token}` } })))
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200])
    expect(auth.refreshSession).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(6)
  })

  it('a refusal that arrives after the refresh uses the new session, without another one', async () => {
    const old = storeRefusedSession()
    let release = () => {}
    const late = new Promise<void>((resolve) => { release = resolve })
    handle = async (call) => {
      if (call.path === '/rest/v1/rpc/late' && call.token === old.access_token) await late
      return undefined
    }
    const slow = client.rpc('late').then((answer) => answer)
    await client.rpc('quick')
    release()
    expect((await slow).error).toBeNull()
    expect(refreshes()).toBe(1)
  })
})

describe('the original answer comes back', () => {
  it('when the new token is refused too, and the next calls do not refresh again until it ages', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    const old = storeRefusedSession()
    handle = (call) => call.path.startsWith('/rest/')
      ? json(call.token === old.access_token ? JWT_EXPIRED : { ...JWT_EXPIRED, message: 'second refusal' }, 401)
      : undefined
    const { error, status } = await client.rpc('touch_presence')
    expect(status).toBe(401)
    expect(error).toEqual(JWT_EXPIRED)
    expect(to('/rest/v1/rpc/touch_presence')).toHaveLength(2)
    expect((await client.rpc('touch_presence')).status).toBe(401)
    expect(to('/rest/v1/rpc/touch_presence')).toHaveLength(3)
    expect(refreshes()).toBe(1)
    vi.advanceTimersByTime(FRESH_TOKEN_MS)
    await client.rpc('touch_presence')
    expect(refreshes()).toBe(2)
  })

  it.each([
    ['refused', () => json({ code: 'refresh_token_not_found', message: 'refused' }, 400)],
    ['too many requests', () => json({ code: 'over_request_rate_limit', message: 'slow down' }, 429)],
  ])('when the refresh fails (%s): nothing is repeated, the session stays', async (_name, answer) => {
    const old = storeRefusedSession()
    refresh = answer
    const { error, status } = await client.rpc('touch_presence')
    expect(status).toBe(401)
    expect(error).toEqual(JWT_EXPIRED)
    expect((await client.rpc('touch_presence')).status).toBe(401)
    expect(refreshes()).toBe(1)
    expect(to('/rest/v1/rpc/touch_presence')).toHaveLength(2)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ access_token: old.access_token })
  })

  it('when the call has no user token', async () => {
    handle = (call) => call.path.startsWith('/rest/') ? json(JWT_EXPIRED, 401) : undefined
    expect((await client.rpc('public_stats')).status).toBe(401)
    expect(calls.map(({ path }) => path)).toEqual(['/rest/v1/rpc/public_stats'])
  })

  it.each([
    ['a function', '/functions/v1/friends', { ok: false, error: 'unauthorized' }],
    ['a function that passes on the answer of PostgREST', '/functions/v1/friends', JWT_EXPIRED],
    ['an RPC', '/rest/v1/friends', { code: '28000', details: null, hint: null, message: 'unauthorized' }],
  ])('when %s decided the 401 itself: it may have done something', async (_name, path, body) => {
    storeRefusedSession()
    handle = (call) => call.path === path ? json(body, 401) : undefined
    if (path.startsWith('/rest/')) await client.from('friends').insert({ id: 1 })
    else await client.functions.invoke('friends', { body: {} })
    expect(calls.map((call) => call.path)).toEqual([path])
  })

  it('the 401 the function gives to the repeated call is the answer', async () => {
    const old = storeRefusedSession()
    handle = (call) => call.path === '/functions/v1/friends' && call.token !== old.access_token
      ? json({ ok: false, error: 'unauthorized' }, 401)
      : undefined
    const { error } = await client.functions.invoke('friends', { body: {} })
    expect(await (error as { context: Response }).context.json()).toEqual({ ok: false, error: 'unauthorized' })
    expect(to('/functions/v1/friends')).toHaveLength(2)
  })
})

describe('the account', () => {
  it('changed before the refusal arrived: nothing is refreshed or repeated', async () => {
    storeRefusedSession('user-a')
    const other = session('user-b')
    handle = (call) => {
      if (call.path.startsWith('/rest/')) store(other)
      return undefined
    }
    expect((await client.rpc('touch_presence')).status).toBe(401)
    expect(calls.map(({ path }) => path)).toEqual(['/rest/v1/rpc/touch_presence'])
  })

  it('changed during the refresh: nothing is repeated, and the new account stays stored', async () => {
    storeRefusedSession('user-a')
    const other = session('user-b')
    refresh = () => {
      store(other)
      return json(session('user-a'))
    }
    expect((await client.rpc('touch_presence')).status).toBe(401)
    expect(to('/rest/v1/rpc/touch_presence')).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ user: { id: 'user-b' } })
  })

  it('signed out before the refusal arrived: nothing is repeated', async () => {
    storeRefusedSession()
    handle = (call) => {
      if (call.path.startsWith('/rest/')) localStorage.removeItem(STORAGE_KEY)
      return undefined
    }
    expect((await client.rpc('touch_presence')).status).toBe(401)
    expect(calls).toHaveLength(1)
  })
})

describe('no deadlock', () => {
  it('a 401 of /auth/ never refreshes, whatever its body says', async () => {
    storeRefusedSession()
    handle = (call) => call.path === '/auth/v1/user' ? json(JWT_EXPIRED, 401) : undefined
    const { error } = await client.auth.getUser()
    expect(error).not.toBeNull()
    expect(calls.map(({ path }) => path)).toEqual(['/auth/v1/user'])
  })

  it('a refresh answered with a 401 ends there', async () => {
    storeRefusedSession()
    refresh = () => json(JWT_EXPIRED, 401)
    expect((await client.rpc('touch_presence')).status).toBe(401)
    expect(refreshes()).toBe(1)
  })

  it('a refresh without an answer gives the refusal back in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    storeRefusedSession()
    let answer: (response: Response) => void = () => {}
    refresh = () => new Promise((resolve) => { answer = resolve })
    const call = client.rpc('touch_presence').then((result) => result)
    await vi.waitFor(() => expect(refreshes()).toBe(1))
    await vi.advanceTimersByTimeAsync(REFUSED_SESSION_WAIT_MS)
    expect((await call).status).toBe(401)
    // The refresh goes on: what comes next uses it.
    answer(json(session('user-a')))
    expect((await client.rpc('touch_presence')).error).toBeNull()
    expect(refreshes()).toBe(1)
  })

  it('a listener of the refresh that waits for a refused call does not hold it forever', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    storeRefusedSession()
    handle = (call) => call.path === '/rest/v1/rpc/inside' ? json(JWT_EXPIRED, 401) : undefined
    let inside: number | undefined
    client.auth.onAuthStateChange(async (event) => {
      if (event === 'TOKEN_REFRESHED') inside = (await client.rpc('inside')).status
    })
    const call = client.rpc('touch_presence').then((result) => result)
    await vi.waitFor(() => expect(to('/rest/v1/rpc/inside')).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(REFUSED_SESSION_WAIT_MS)
    await call
    await vi.waitFor(() => expect(inside).toBe(401))
    expect(refreshes()).toBe(1)
  })

  it('a caller that gives up during the refresh gets its own abort, and nothing is repeated', async () => {
    storeRefusedSession()
    let answer: (response: Response) => void = () => {}
    refresh = () => new Promise((resolve) => { answer = resolve })
    const controller = new AbortController()
    const call = client.functions.invoke('friends', { body: {}, signal: controller.signal })
    await vi.waitFor(() => expect(refreshes()).toBe(1))
    controller.abort(new DOMException('gave up', 'AbortError'))
    expect((await call).error).toMatchObject({ context: { name: 'AbortError', message: 'gave up' } })
    answer(json(session('user-a')))
    expect(to('/functions/v1/friends')).toHaveLength(1)
  })
})
