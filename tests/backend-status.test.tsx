// @vitest-environment jsdom
//
// "Servidor indisponível" (card #817): the fetch of the Supabase client tells a backend that does not
// answer apart from a device that is offline. A network error or a call without an answer asks the
// health of Auth; only when that fails too is the backend unavailable. Then the reads in flight are
// dropped, new calls fail at once (no endless spinner), nothing is signed out, and the way back loads
// the screens again once. The bar says it in three languages, apart from "sem conexão".
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppRefresh, resetAppRefreshForTests } from '../src/appRefresh'
import {
  BACKEND_FIRST_RECHECK_MS,
  BACKEND_PROBE_TIMEOUT_MS,
  BACKEND_RECHECK_MS,
  BACKEND_RECOVERY_PROBE_TIMEOUT_MS,
  BACKEND_STALL_MS,
  backendAvailableNow,
  backendFetch,
  failureCause,
  failureMessage,
  onBackendAvailabilityChange,
  recheckBackend,
  resetBackendStatusForTests,
} from '../src/backendStatus'
import { FOCUS_CLEARANCE_GAP, clearFocusedControl } from '../src/focusClearance'
import { setLang } from '../src/i18n'
import { FunctionsFetchError } from '@supabase/functions-js'
import { PostgrestClient } from '@supabase/postgrest-js'

vi.mock('../src/nativeFeedback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeFeedback')>()),
  nativeNotify: vi.fn(async () => {}),
}))

// A local address that does not exist: never the official services.
const BASE = 'http://127.0.0.1:9'
const HEALTH = `${BASE}/auth/v1/health`

type Answer = 'ok' | 'network' | 'hang' | number

/** A fetch whose answer depends on the path: the health probe and the calls of the app apart. */
function fakeFetch(answers: { health: Answer; call: Answer }) {
  const calls: { url: string; init?: RequestInit }[] = []
  const impl = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, init })
    const answer = url === HEALTH ? answers.health : answers.call
    if (answer === 'network') return Promise.reject(new TypeError('Failed to fetch'))
    if (answer === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('aborted', 'AbortError')), { once: true })
      })
    }
    return Promise.resolve(new Response('{}', { status: answer === 'ok' ? 200 : answer }))
  })
  return { impl: impl as unknown as typeof fetch, calls }
}

let online = true

beforeEach(() => {
  resetBackendStatusForTests()
  resetAppRefreshForTests()
  localStorage.clear()
  setLang('pt')
  online = true
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  resetBackendStatusForTests()
  delete (navigator as { onLine?: unknown }).onLine
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps the email measurement request alive across navigation without changing other writes', async () => {
  const net = fakeFetch({ health: 'ok', call: 'ok' })
  const send = backendFetch(BASE, 'anon', net.impl)
  await send(`${BASE}/rest/v1/rpc/record_email_funnel_event?`, { method: 'POST' })
  await send(`${BASE}/rest/v1/rpc/other`, { method: 'POST' })
  expect(net.calls.map(({ init }) => init?.keepalive)).toEqual([true, undefined])
})

describe('the detection', () => {
  it('a network error with a health probe that fails too: unavailable, with the reason logged', async () => {
    const net = fakeFetch({ health: 'network', call: 'network' })
    const f = backendFetch(BASE, 'anon', net.impl)
    await expect(f(`${BASE}/rest/v1/profiles`)).rejects.toThrow(TypeError)
    await waitFor(() => expect(backendAvailableNow()).toBe(false))
    expect(net.calls.map((c) => c.url)).toEqual([`${BASE}/rest/v1/profiles`, HEALTH])
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('[backend] unavailable (network error)'))
  })

  it('a call without an answer: unavailable within ~10 s, and the read in flight is dropped', async () => {
    vi.useFakeTimers()
    const net = fakeFetch({ health: 'hang', call: 'hang' })
    const f = backendFetch(BASE, 'anon', net.impl)
    const read = f(`${BASE}/rest/v1/daily_scores?select=*`)
    const settled = read.then(() => 'answered', (error: unknown) => error)
    await vi.advanceTimersByTimeAsync(BACKEND_STALL_MS - 1)
    expect(backendAvailableNow()).toBe(true)
    await vi.advanceTimersByTimeAsync(1 + BACKEND_PROBE_TIMEOUT_MS)
    expect(BACKEND_STALL_MS + BACKEND_PROBE_TIMEOUT_MS).toBeLessThanOrEqual(10_000)
    expect(backendAvailableNow()).toBe(false)
    const outcome = await settled
    expect(outcome).toBeInstanceOf(TypeError)
  })

  it('one slow call with a health that answers: still available, nothing dropped', async () => {
    vi.useFakeTimers()
    const net = fakeFetch({ health: 'ok', call: 'hang' })
    const f = backendFetch(BASE, 'anon', net.impl)
    let settled = false
    void f(`${BASE}/rest/v1/profiles`).finally(() => { settled = true }).catch(() => {})
    await vi.advanceTimersByTimeAsync(BACKEND_STALL_MS + BACKEND_PROBE_TIMEOUT_MS)
    expect(backendAvailableNow()).toBe(true)
    expect(net.calls.filter((c) => c.url === HEALTH)).toHaveLength(1)
    expect(settled).toBe(false)
  })

  it('an answer, any status but a gateway error: available, and no probe', async () => {
    const net = fakeFetch({ health: 'network', call: 401 })
    const f = backendFetch(BASE, 'anon', net.impl)
    const response = await f(`${BASE}/rest/v1/profiles`)
    expect(response.status).toBe(401)
    expect(backendAvailableNow()).toBe(true)
    expect(net.calls).toHaveLength(1)
  })

  it('the gateway of a paused project (540) with a health that fails: unavailable', async () => {
    const net = fakeFetch({ health: 540, call: 540 })
    const f = backendFetch(BASE, 'anon', net.impl)
    await f(`${BASE}/functions/v1/daily-leaderboard`)
    await waitFor(() => expect(backendAvailableNow()).toBe(false))
  })

  it('an offline device is not a backend down: no probe, the state stays', async () => {
    online = false
    const net = fakeFetch({ health: 'network', call: 'network' })
    const f = backendFetch(BASE, 'anon', net.impl)
    await expect(f(`${BASE}/rest/v1/profiles`)).rejects.toThrow()
    expect(net.calls).toHaveLength(1)
    expect(backendAvailableNow()).toBe(true)
  })

  it('a call the caller aborted is not a backend down', async () => {
    const net = fakeFetch({ health: 'network', call: 'hang' })
    const f = backendFetch(BASE, 'anon', net.impl)
    const controller = new AbortController()
    const call = f(`${BASE}/rest/v1/profiles`, { signal: controller.signal })
    controller.abort()
    await expect(call).rejects.toBeDefined()
    expect(net.calls).toHaveLength(1)
    expect(backendAvailableNow()).toBe(true)
  })
})

/**
 * A healthy backend behind a slow network: every request answers 200, after `ms(url)` milliseconds.
 * The health probe carries the apikey header (a preflight in the browser), so it is slow as well.
 */
function slowFetch(ms: (url: string) => number) {
  const calls: string[] = []
  const impl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push(url)
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response('{}', { status: 200 })), ms(url))
      const signal = init?.signal
      signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
    })
  }) as typeof fetch
  return { impl, calls }
}

describe('a slow network with a healthy backend', () => {
  it('a call that answers while the probe runs keeps the backend available', async () => {
    vi.useFakeTimers()
    // 3.5 s per request (past the 3 s of the probe), 7 s for a heavier read.
    const net = slowFetch((url) => (url.includes('/big') ? 7_000 : 3_500))
    const f = backendFetch(BASE, 'anon', net.impl)
    let heavy = 'pending'
    void f(`${BASE}/rest/v1/big`).then(() => { heavy = 'ok' }, () => { heavy = 'rejected' })
    // The stall probe starts at 6 s; the read answers 200 at 7 s; the probe times out at 9 s.
    await vi.advanceTimersByTimeAsync(BACKEND_STALL_MS + BACKEND_PROBE_TIMEOUT_MS + 100)
    expect(heavy).toBe('ok')
    expect(net.calls.filter((url) => url === HEALTH)).toHaveLength(1)
    expect(backendAvailableNow()).toBe(true)
    // The next call goes to the network.
    const next = f(`${BASE}/rest/v1/small`)
    await vi.advanceTimersByTimeAsync(3_500)
    expect((await next).status).toBe(200)
    expect(net.calls.at(-1)).toBe(`${BASE}/rest/v1/small`)
  })

  it('found down by the short probe, it comes back on the recheck and on "Tentar de novo"', async () => {
    vi.useFakeTimers()
    // The call takes 10 s and the probe 3.5 s: down at 9 s, with nothing answered in between.
    const net = slowFetch((url) => (url === HEALTH ? 3_500 : 10_000))
    const f = backendFetch(BASE, 'anon', net.impl)
    void f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await vi.advanceTimersByTimeAsync(BACKEND_STALL_MS + BACKEND_PROBE_TIMEOUT_MS + 100)
    expect(backendAvailableNow()).toBe(false)
    expect(BACKEND_RECOVERY_PROBE_TIMEOUT_MS).toBeLessThan(BACKEND_RECHECK_MS)
    // The recheck waits longer than 3 s: the 3.5 s answer brings it back.
    await vi.advanceTimersByTimeAsync(BACKEND_RECHECK_MS + 3_600)
    expect(backendAvailableNow()).toBe(true)

    // Down again; this time "Tentar de novo" finds the way back before the recheck.
    void f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await vi.advanceTimersByTimeAsync(BACKEND_STALL_MS + BACKEND_PROBE_TIMEOUT_MS + 100)
    expect(backendAvailableNow()).toBe(false)
    const retry = recheckBackend()
    await vi.advanceTimersByTimeAsync(3_600)
    expect(await retry).toBe(true)
    expect(backendAvailableNow()).toBe(true)
  })
})

describe('while unavailable (fail open)', () => {
  async function goDown(answers: { health: Answer; call: Answer } = { health: 'network', call: 'network' }) {
    const net = fakeFetch(answers)
    const f = backendFetch(BASE, 'anon', net.impl)
    await f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await waitFor(() => expect(backendAvailableNow()).toBe(false))
    net.calls.length = 0
    return { f, net }
  }

  it('new calls ask the health once and, still down, fail as a network error without reaching the network', async () => {
    const { f, net } = await goDown()
    await Promise.all([
      expect(f(`${BASE}/auth/v1/user`)).rejects.toThrow(TypeError),
      expect(f(`${BASE}/rest/v1/rpc/submit_daily`, { method: 'POST', body: '{}' })).rejects.toThrow(TypeError),
    ])
    // One probe for both calls, and neither call went out.
    expect(net.calls.map((c) => c.url)).toEqual([HEALTH])
    expect(backendAvailableNow()).toBe(false)
  })

  it('drops the token refresh in flight, but leaves a write in flight alone', async () => {
    vi.useFakeTimers()
    const net = fakeFetch({ health: 'hang', call: 'hang' })
    const f = backendFetch(BASE, 'anon', net.impl)
    const refresh = f(`${BASE}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', body: '{}' })
      .then(() => 'answered', () => 'dropped')
    let write = 'pending'
    void f(`${BASE}/rest/v1/rpc/submit_daily`, { method: 'POST', body: '{}' })
      .then(() => { write = 'answered' }, () => { write = 'dropped' })
    await vi.advanceTimersByTimeAsync(BACKEND_STALL_MS + BACKEND_PROBE_TIMEOUT_MS)
    expect(backendAvailableNow()).toBe(false)
    expect(await refresh).toBe('dropped')
    expect(write).toBe('pending')
  })

  it('never touches the saved session or the local data', async () => {
    localStorage.setItem('sb-local-auth-token', '{"access_token":"made-up"}')
    localStorage.setItem('38-0:career', '{"season":3}')
    await goDown()
    expect(localStorage.getItem('sb-local-auth-token')).toBe('{"access_token":"made-up"}')
    expect(localStorage.getItem('38-0:career')).toBe('{"season":3}')
  })

  it('"Tentar de novo" with the backend back: available, and the screens load again once', async () => {
    const loader = vi.fn(async () => {})
    function Screen() {
      useAppRefresh(loader)
      return null
    }
    render(<Screen />)
    const { net } = await goDown()
    expect(await recheckBackend()).toBe(false)
    expect(loader).not.toHaveBeenCalled()
    // The backend is back: every request answers.
    ;(net.impl as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })))
    expect(await recheckBackend()).toBe(true)
    expect(backendAvailableNow()).toBe(true)
    expect(loader).toHaveBeenCalledTimes(1)
    expect(await recheckBackend()).toBe(true)
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('asks again on its own after 5 s, then 10, 20 and every 30 s, not before', async () => {
    vi.useFakeTimers()
    const net = fakeFetch({ health: 'network', call: 'network' })
    const f = backendFetch(BASE, 'anon', net.impl)
    await f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(backendAvailableNow()).toBe(false)
    const healthCalls = () => net.calls.filter((c) => c.url === HEALTH).length
    expect(healthCalls()).toBe(1)
    expect(BACKEND_FIRST_RECHECK_MS).toBe(5_000)
    // The probe of a dead server fails at once here, so the waits add up exactly.
    for (const wait of [5_000, 10_000, 20_000, 30_000, 30_000]) {
      const before = healthCalls()
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(healthCalls()).toBe(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(healthCalls()).toBe(before + 1)
    }
    expect(BACKEND_RECHECK_MS).toBe(30_000)
  })

  it('a dead server gets a few probes a minute, not a burst: refused at once or hanging', async () => {
    vi.useFakeTimers()
    for (const health of ['network', 'hang'] as const) {
      resetBackendStatusForTests()
      const net = fakeFetch({ health, call: 'network' })
      const f = backendFetch(BASE, 'anon', net.impl)
      await f(`${BASE}/rest/v1/profiles`).catch(() => {})
      await vi.advanceTimersByTimeAsync(BACKEND_PROBE_TIMEOUT_MS)
      expect(backendAvailableNow()).toBe(false)
      const start = net.calls.filter((c) => c.url === HEALTH).length
      await vi.advanceTimersByTimeAsync(60_000)
      const inAMinute = net.calls.filter((c) => c.url === HEALTH).length - start
      // 5 s, 10 s and 20 s apart (plus the 15 s of each probe that hangs): at most 3 in the first minute.
      expect(inAMinute).toBeGreaterThan(0)
      expect(inAMinute).toBeLessThanOrEqual(3)
      // Then one every 30 s at most.
      const later = net.calls.filter((c) => c.url === HEALTH).length
      await vi.advanceTimersByTimeAsync(60_000)
      expect(net.calls.filter((c) => c.url === HEALTH).length - later).toBeLessThanOrEqual(2)
      expect(backendAvailableNow()).toBe(false)
    }
  })
})

describe('one blip (the app back from the background)', () => {
  let visibility: DocumentVisibilityState = 'visible'

  beforeEach(() => {
    visibility = 'visible'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  })

  afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState
  })

  function setVisibility(next: DocumentVisibilityState) {
    visibility = next
    document.dispatchEvent(new Event('visibilitychange'))
  }

  /** Down after one failed call; then the backend answers again, the probe after `healthMs`. */
  async function downThenBack(healthMs = 0) {
    vi.useFakeTimers()
    let back = false
    const calls: string[] = []
    const impl = ((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      if (!back) return Promise.reject(new TypeError('Failed to fetch'))
      const delay = url === HEALTH ? healthMs : 0
      return new Promise<Response>((resolve) => setTimeout(() => resolve(new Response('{}', { status: 200 })), delay))
    }) as typeof fetch
    const f = backendFetch(BASE, 'anon', impl)
    await f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(backendAvailableNow()).toBe(false)
    calls.length = 0
    back = true
    return { f, calls }
  }

  it('with nobody touching the screen, the backend that answers again is back within 5 s', async () => {
    const { calls } = await downThenBack()
    await vi.advanceTimersByTimeAsync(BACKEND_FIRST_RECHECK_MS - 1)
    expect(calls).toEqual([])
    expect(backendAvailableNow()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toEqual([HEALTH])
    // The health answers 1 ms later in this fake (a 0 ms timer set inside a timer only runs on the next tick).
    await vi.advanceTimersByTimeAsync(1)
    expect(backendAvailableNow()).toBe(true)
  })

  it('the backoff starts over once the backend answered: the next fall is rechecked after 5 s again', async () => {
    vi.useFakeTimers()
    let down = true
    const calls: string[] = []
    const impl = ((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      return down ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response('{}', { status: 200 }))
    }) as typeof fetch
    const f = backendFetch(BASE, 'anon', impl)
    await f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await vi.advanceTimersByTimeAsync(5_000 + 10_000 + 20_000)
    expect(backendAvailableNow()).toBe(false)
    // The wait is at 30 s now; the backend comes back on "Tentar de novo".
    down = false
    expect(await recheckBackend()).toBe(true)
    // Down again: the first recheck is 5 s away, not 30.
    down = true
    await f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(backendAvailableNow()).toBe(false)
    down = false
    calls.length = 0
    await vi.advanceTimersByTimeAsync(BACKEND_FIRST_RECHECK_MS)
    expect(calls).toEqual([HEALTH])
    expect(backendAvailableNow()).toBe(true)
  })

  it('the page becoming visible asks the health at once, not after the 30 s recheck', async () => {
    const { calls } = await downThenBack()
    setVisibility('hidden')
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toEqual([])
    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toEqual([HEALTH])
    expect(backendAvailableNow()).toBe(true)
  })

  it('the page becoming visible joins the probe in flight instead of starting another', async () => {
    const { calls } = await downThenBack(2_000)
    const retry = recheckBackend()
    setVisibility('hidden')
    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await retry).toBe(true)
    expect(calls).toEqual([HEALTH])
    expect(backendAvailableNow()).toBe(true)
  })

  it('a new call (a login, a checkout) waits for the probe and goes on when the backend answers', async () => {
    const { f, calls } = await downThenBack(1_000)
    const login = f(`${BASE}/auth/v1/token?grant_type=password`, { method: 'POST', body: '{}' })
    const checkout = f(`${BASE}/functions/v1/asaas-checkout`, { method: 'POST', body: '{}' })
    await vi.advanceTimersByTimeAsync(1_000)
    // The calls go out once the probe answered.
    await vi.advanceTimersByTimeAsync(1)
    expect((await login).status).toBe(200)
    expect((await checkout).status).toBe(200)
    // One probe for both, then the calls themselves.
    expect(calls[0]).toBe(HEALTH)
    expect(calls.filter((url) => url === HEALTH)).toHaveLength(1)
    expect(calls).toContain(`${BASE}/functions/v1/asaas-checkout`)
    expect(backendAvailableNow()).toBe(true)
  })

  it('a caller that gives up while the call waits for the probe gets its abort, and the call never goes out', async () => {
    const { f, calls } = await downThenBack(1_000)
    const controller = new AbortController()
    const call = f(`${BASE}/rest/v1/profiles`, { signal: controller.signal })
    const settled = call.then(() => 'answered', (error: unknown) => error)
    controller.abort(new DOMException('gave up', 'AbortError'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await settled).toBeInstanceOf(DOMException)
    expect(calls).toEqual([HEALTH])
  })

  it('a caller that gives up 1 s into a stuck probe gets its abort at once; the others waiting on it go on', async () => {
    const { f, calls } = await downThenBack(10_000)
    const controller = new AbortController()
    const gaveUp = new DOMException('gave up', 'AbortError')
    let rejected: unknown = null
    const call = f(`${BASE}/rest/v1/profiles`, { signal: controller.signal })
    call.catch((error: unknown) => { rejected = error })
    const login = f(`${BASE}/auth/v1/token?grant_type=password`, { method: 'POST', body: '{}' })
    await vi.advanceTimersByTimeAsync(1_000)
    controller.abort(gaveUp)
    await vi.advanceTimersByTimeAsync(0)
    // Its own abort, right away (not when the probe ends, 9 s later), and nothing of it went out.
    expect(rejected).toBe(gaveUp)
    expect(calls).toEqual([HEALTH])
    // The probe goes on, and the login waiting on it goes out once the backend answered.
    await vi.advanceTimersByTimeAsync(9_000)
    await vi.advanceTimersByTimeAsync(1)
    expect((await login).status).toBe(200)
    expect(calls).toEqual([HEALTH, `${BASE}/auth/v1/token?grant_type=password`])
    expect(backendAvailableNow()).toBe(true)
  })

  it('a caller already aborted before the call never waits for the probe nor reaches the network', async () => {
    const { f, calls } = await downThenBack(10_000)
    const controller = new AbortController()
    controller.abort(new DOMException('gave up', 'AbortError'))
    await expect(f(`${BASE}/rest/v1/profiles`, { signal: controller.signal })).rejects.toBeInstanceOf(DOMException)
    expect(calls).toEqual([])
  })

  it('leaves no listener behind on teardown', () => {
    const added = vi.spyOn(document, 'addEventListener')
    const removed = vi.spyOn(document, 'removeEventListener')
    backendFetch(BASE, 'anon', fakeFetch({ health: 'ok', call: 'ok' }).impl)
    const listener = added.mock.calls.find(([type]) => type === 'visibilitychange')?.[1]
    expect(listener).toBeDefined()
    resetBackendStatusForTests()
    expect(removed).toHaveBeenCalledWith('visibilitychange', listener)
  })
})

describe('the message of a failed action', () => {
  it('a call refused while the server is down says so in three languages, without the fetch text', () => {
    const refused = new TypeError('Failed to fetch: backend unavailable')
    setLang('pt')
    expect(failureMessage('Não consegui enviar o código.', refused))
      .toBe('Não consegui enviar o código. O servidor está indisponível no momento. Tente de novo daqui a pouco.')
    setLang('en')
    expect(failureMessage('Couldn\'t send the code.', refused.message))
      .toBe('Couldn\'t send the code. The server is unavailable right now. Try again in a moment.')
    setLang('es')
    expect(failureMessage('No pude enviar el código.', refused))
      .toBe('No pude enviar el código. El servidor no está disponible en este momento. Inténtalo de nuevo en un rato.')
  })

  it('any other cause keeps its text in parentheses, and no cause leaves the base alone', () => {
    expect(failureMessage('Não consegui enviar o código.', 'Email rate limit exceeded'))
      .toBe('Não consegui enviar o código. (Email rate limit exceeded)')
    expect(failureMessage('Não consegui entrar com a Apple.', new Error('popup closed')))
      .toBe('Não consegui entrar com a Apple. (popup closed)')
    expect(failureMessage('Não consegui entrar com a Apple.', new Error('')))
      .toBe('Não consegui entrar com a Apple.')
    expect(failureMessage('Não consegui enviar o código.')).toBe('Não consegui enviar o código.')
  })
})

// #842: an Edge Function call refused while the server is down does not carry the refusal in its
// message ("Failed to send a request to the Edge Function"), only in its context. The checkout,
// manage, reactivate, Discord and delete-account paths keep it through failureCause().
describe('the cause kept of an Edge Function call', () => {
  it('a call refused while the server is down keeps the refusal, and the message says it in three languages', () => {
    const refused = new FunctionsFetchError(new TypeError('Failed to fetch: backend unavailable'))
    expect(refused.message).toBe('Failed to send a request to the Edge Function')
    expect(failureCause(refused)).toBe('Failed to fetch: backend unavailable')
    setLang('pt')
    expect(failureMessage('Não consegui reativar agora.', failureCause(refused)))
      .toBe('Não consegui reativar agora. O servidor está indisponível no momento. Tente de novo daqui a pouco.')
    setLang('en')
    expect(failureMessage('Couldn\'t open management right now.', failureCause(refused)))
      .toBe('Couldn\'t open management right now. The server is unavailable right now. Try again in a moment.')
    setLang('es')
    expect(failureMessage('No pude borrar la cuenta ahora.', failureCause(refused)))
      .toBe('No pude borrar la cuenta ahora. El servidor no está disponible en este momento. Inténtalo de nuevo en un rato.')
  })

  it('any other failure keeps its own message', () => {
    expect(failureCause(new FunctionsFetchError(new TypeError('Failed to fetch')))).toBe('Failed to send a request to the Edge Function')
    expect(failureCause(new Error('rate-limited'))).toBe('rate-limited')
    expect(failureMessage('Não consegui reativar agora.', failureCause(new Error('rate-limited'))))
      .toBe('Não consegui reativar agora. (rate-limited)')
  })
})

// #842: postgrest-js tries a read again 3 times on a network error (1 s, 2 s, 4 s apart, with
// X-Retry-Count). While the backend was unavailable each try waited a probe of its own (up to 15 s),
// so a read with the server stuck took ~60 s to fail. Once a recovery probe hung, the tries are
// refused at once. Before that (#886: a blip whose probes fail fast) each try still asks the health,
// so the read gets its data as soon as the blip ends.
describe('a read of postgrest-js while unavailable', () => {
  async function goDownStuck() {
    vi.useFakeTimers()
    const net = fakeFetch({ health: 'hang', call: 'hang' })
    const f = backendFetch(BASE, 'anon', net.impl)
    void f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await vi.advanceTimersByTimeAsync(BACKEND_STALL_MS + BACKEND_PROBE_TIMEOUT_MS)
    expect(backendAvailableNow()).toBe(false)
    net.calls.length = 0
    return { f, net }
  }

  it('with the server stuck, fails within one probe plus the backoff of the client, not one probe per try', async () => {
    const { f, net } = await goDownStuck()
    const client = new PostgrestClient(`${BASE}/rest/v1`, { fetch: f })
    const started = Date.now()
    let settledAt: number | null = null
    const read = client.from('profiles').select('*').then((result) => { settledAt = Date.now(); return result })
    // One probe (15 s), then the 3 tries of the client after 1 + 2 + 4 s, each refused at once.
    const budget = BACKEND_RECOVERY_PROBE_TIMEOUT_MS + 7_000
    await vi.advanceTimersByTimeAsync(budget + 10)
    expect(settledAt).not.toBeNull()
    expect(settledAt! - started).toBeLessThanOrEqual(budget + 10)
    const result = await read
    expect(result.error?.message).toContain('Failed to fetch: backend unavailable')
    // One probe for the read and its 3 tries, and none of them reached the network.
    expect(net.calls.map((c) => c.url)).toEqual([HEALTH])
  })

  it('a try of the client that carries X-Retry-Count is refused at once once a recovery probe hung, without a probe nor the network', async () => {
    const { f, net } = await goDownStuck()
    // Down by the short probe only: the try still asks the health (with the recovery budget).
    const first = f(`${BASE}/rest/v1/profiles`, { headers: { 'X-Retry-Count': '1' } })
    const firstFailure = expect(first).rejects.toThrow('Failed to fetch: backend unavailable')
    await vi.advanceTimersByTimeAsync(0)
    expect(net.calls.map((c) => c.url)).toEqual([HEALTH])
    await vi.advanceTimersByTimeAsync(BACKEND_RECOVERY_PROBE_TIMEOUT_MS)
    await firstFailure
    // That probe hung: the next try is refused at once.
    net.calls.length = 0
    await expect(f(`${BASE}/rest/v1/profiles`, { headers: { 'X-Retry-Count': '2' } })).rejects.toThrow('Failed to fetch: backend unavailable')
    expect(net.calls).toHaveLength(0)
  })

  it('a new fall starts over: a try after the backend answered and went down again asks the health', async () => {
    const { f, net } = await goDownStuck()
    void recheckBackend()
    await vi.advanceTimersByTimeAsync(BACKEND_RECOVERY_PROBE_TIMEOUT_MS)
    expect(await f(`${BASE}/rest/v1/profiles`, { headers: { 'X-Retry-Count': '1' } }).catch((e: Error) => e.message))
      .toContain('backend unavailable')
    // Back, then down again by a short probe that failed fast.
    let health: Answer = 'ok'
    let call: Answer = 'ok'
    const impl = ((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      net.calls.push({ url })
      const answer = url === HEALTH ? health : call
      return answer === 'ok' ? Promise.resolve(new Response('{}', { status: 200 })) : Promise.reject(new TypeError('Failed to fetch'))
    }) as typeof fetch
    const g = backendFetch(BASE, 'anon', impl)
    await g(`${BASE}/rest/v1/profiles`)
    expect(backendAvailableNow()).toBe(true)
    health = 'network'
    call = 'network'
    await g(`${BASE}/rest/v1/profiles`).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(backendAvailableNow()).toBe(false)
    net.calls.length = 0
    await g(`${BASE}/rest/v1/profiles`, { headers: { 'X-Retry-Count': '1' } }).catch(() => {})
    expect(net.calls.map((c) => c.url)).toEqual([HEALTH])
  })

  it('with the backend available, the client still tries a failed read again and gets its answer', async () => {
    vi.useFakeTimers()
    let failures = 1
    const calls: string[] = []
    const impl = vi.fn((input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      if (url === HEALTH) return Promise.resolve(new Response('{}', { status: 200 }))
      if (failures-- > 0) return Promise.reject(new TypeError('Failed to fetch'))
      return Promise.resolve(new Response('[{"id":1}]', { status: 200, headers: { 'content-type': 'application/json' } }))
    }) as unknown as typeof fetch
    const client = new PostgrestClient(`${BASE}/rest/v1`, { fetch: backendFetch(BASE, 'anon', impl) })
    // The builder only fetches once something waits on it.
    const read = client.from('profiles').select('*').then((result) => result)
    await vi.advanceTimersByTimeAsync(1_000 + 10)
    const result = await read
    expect(result.error).toBeNull()
    expect(result.data).toEqual([{ id: 1 }])
    expect(backendAvailableNow()).toBe(true)
    expect(calls.filter((url) => url.includes('/rest/v1/profiles'))).toHaveLength(2)
  })
})

// #886: one blip (the network refuses every request, the health too, for a moment) on a read that
// started with the backend available. The first try only fires a short probe, which fails fast and
// marks the backend down; the retries of the client must still ask the health, or the read waits for
// the 5 s recheck (and a blip of 5 to 7 s becomes an error).
describe('a read of postgrest-js during a blip', () => {
  async function readThroughBlip(blipMs: number) {
    vi.useFakeTimers()
    const started = Date.now()
    let backAt: number | null = null
    const impl = ((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (Date.now() - started < blipMs) return Promise.reject(new TypeError('Failed to fetch'))
      if (url === HEALTH) return Promise.resolve(new Response('{}', { status: 200 }))
      return Promise.resolve(new Response('[{"id":1}]', { status: 200, headers: { 'content-type': 'application/json' } }))
    }) as typeof fetch
    const f = backendFetch(BASE, 'anon', impl)
    onBackendAvailabilityChange(() => { if (backendAvailableNow() && backAt === null) backAt = Date.now() - started })
    const client = new PostgrestClient(`${BASE}/rest/v1`, { fetch: f })
    let settledAt: number | null = null
    const read = client.from('profiles').select('*').then((result) => { settledAt = Date.now() - started; return result })
    await vi.advanceTimersByTimeAsync(0)
    expect(backendAvailableNow()).toBe(false)
    await vi.advanceTimersByTimeAsync(8_000)
    return { result: await read, settledAt: settledAt as number | null, backAt: backAt as number | null }
  }

  it.each([
    [500, 1_000],
    [2_500, 3_000],
    [6_000, 7_000],
  ])('a blip of %i ms: the read gets its data on the next try of the client (%i ms), not after the recheck', async (blipMs, tryAt) => {
    const { result, settledAt, backAt } = await readThroughBlip(blipMs)
    expect(result.error).toBeNull()
    expect(result.data).toEqual([{ id: 1 }])
    expect(settledAt).not.toBeNull()
    expect(settledAt!).toBeLessThanOrEqual(tryAt + 50)
    // The bar leaves with that try too, not with a later recheck.
    expect(backAt).not.toBeNull()
    expect(backAt!).toBeLessThanOrEqual(tryAt + 50)
  })

  it('a blip longer than the tries of the client still fails the read after its last try (~7 s)', async () => {
    const { result, settledAt } = await readThroughBlip(12_000)
    expect(result.error?.message).toContain('Failed to fetch')
    expect(settledAt).not.toBeNull()
    expect(settledAt!).toBeLessThanOrEqual(7_000 + 50)
  })
})

describe('the bar', () => {
  async function downWithBar(variant: 'shell' | 'banner') {
    const { BackendUnavailableBar } = await import('../src/components/BackendUnavailableBar')
    const net = fakeFetch({ health: 'network', call: 'network' })
    const f = backendFetch(BASE, 'anon', net.impl)
    render(<BackendUnavailableBar variant={variant} />)
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => { await f(`${BASE}/rest/v1/profiles`).catch(() => {}) })
    await waitFor(() => expect(backendAvailableNow()).toBe(false))
    return net
  }

  it('says it in three languages, with "Tentar de novo"', async () => {
    await downWithBar('banner')
    expect(screen.getByRole('status').textContent).toBe('Servidor indisponível no momento. Os modos offline continuam funcionando.')
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    cleanup()
    const { BackendUnavailableBar } = await import('../src/components/BackendUnavailableBar')
    setLang('en')
    render(<BackendUnavailableBar variant="banner" />)
    expect(screen.getByRole('status').textContent).toBe('The server is unavailable right now. Offline modes still work.')
    cleanup()
    setLang('es')
    render(<BackendUnavailableBar variant="banner" />)
    expect(screen.getByRole('status').textContent).toBe('El servidor no está disponible en este momento. Los modos sin conexión siguen funcionando.')
  })

  it('in the shell of a phone it takes the place of the "sem conexão" bar, which wins while offline', async () => {
    const { AppOfflineBar } = await import('../src/components/appShell/AppOfflineBar')
    const net = fakeFetch({ health: 'network', call: 'network' })
    const f = backendFetch(BASE, 'anon', net.impl)
    render(<AppOfflineBar />)
    expect(document.querySelector('.app-offline-bar')).toBeNull()
    await act(async () => { await f(`${BASE}/rest/v1/profiles`).catch(() => {}) })
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Servidor indisponível'))
    expect(document.querySelector('.app-offline-bar.is-backend')).toBeTruthy()
    act(() => {
      online = false
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByRole('status').textContent).toBe('Sem conexão. Mostrando o que já estava salvo.')
  })

  // What sticks under the bar (NativeUpdateNotice.css) reads its height: the text takes two or more lines on a phone.
  it('tells the page the height of the bar on view, and nothing once it leaves', async () => {
    let height = 59.5
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ height }) as DOMRect)
    const published = () => document.documentElement.style.getPropertyValue('--connection-bar-h')
    const { AppOfflineBar } = await import('../src/components/appShell/AppOfflineBar')
    online = false
    render(<AppOfflineBar />)
    expect(published()).toBe('60px')
    height = 78
    act(() => {
      online = true
      window.dispatchEvent(new Event('online'))
    })
    expect(published()).toBe('')
    await downWithBar('shell')
    expect(published()).toBe('78px')
    cleanup()
    expect(published()).toBe('')

    const { BackendUnavailableBar } = await import('../src/components/BackendUnavailableBar')
    render(<BackendUnavailableBar variant="banner" />)
    expect(published()).toBe('78px')
  })

  // Above 760px the club editor's tabs don't stick: the shell's header (y 0–48) and the bar under it
  // (y 48–100) stay over the page, and the page keeps that band free with `scroll-padding-top`.
  // Offline, Shift+Tab left a control's focus ring under the bar (up to 45px in Firefox at 1024x768
  // and 1180x820, 13px in WebKit, 2.5px in Chromium): the bar must count as a cover of the page, as
  // the header does. The banner off the shell sticks over the top of the page the same way.
  // jsdom has no layout: the boxes and what is drawn at a point are laid out by hand, and the bar
  // sticks as its stylesheet says.
  it.each([
    { bar: '"sem conexão" in the shell', top: 48, show: 'offline' },
    { bar: '"servidor indisponível" in the shell', top: 48, show: 'shell' },
    { bar: '"servidor indisponível" off the shell', top: 0, show: 'banner' },
  ] as const)('the $bar bar is a cover of the page: Shift+Tab brings a control out from under it', async ({ top, show }) => {
    if (show === 'offline') {
      const { AppOfflineBar } = await import('../src/components/appShell/AppOfflineBar')
      online = false
      render(<AppOfflineBar />)
    } else {
      await downWithBar(show)
    }
    const bar = screen.getByRole('status').parentElement!
    expect(bar.matches('[data-focus-cover]')).toBe(true)

    const bottom = top + 52
    const rect = (from: number, to: number) => ({ top: from, bottom: to, left: 0, right: 1024, width: 1024, height: to - from, x: 0, y: from, toJSON: () => ({}) }) as DOMRect
    const header = document.createElement('header')
    header.style.position = 'fixed'
    header.setAttribute('data-focus-cover', '')
    header.getBoundingClientRect = () => rect(0, 48)
    bar.style.position = 'sticky'
    bar.getBoundingClientRect = () => rect(top, bottom)
    const part = document.createElement('section')
    part.setAttribute('data-focus-clearance', '')
    const tile = document.createElement('button')
    tile.textContent = 'Círculos'
    part.append(tile)
    document.body.append(header, part)
    const root = document.documentElement
    let scrollTop = 0
    const tileAt = 1000
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => root })
    Object.defineProperty(root, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = Math.max(0, value) } })
    Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => 768 })
    root.style.setProperty('scroll-padding-top', `${bottom}px`)
    tile.getBoundingClientRect = () => rect(tileAt - scrollTop, tileAt - scrollTop + 95)
    const elementFromPoint = document.elementFromPoint
    // The text of the bar answers over its band: the walk up from it finds the sticky bar.
    const text = screen.getByRole('status')
    document.elementFromPoint = (_x: number, y: number) => {
      if (y >= 0 && y < 48 && top > 0) return header
      if (y >= top && y < bottom) return text
      if (y >= tileAt - scrollTop && y < tileAt - scrollTop + 95) return tile
      return y >= 0 && y < 768 ? part : null
    }
    try {
      // Firefox scrolls nothing for a control partly in view: the tile's top is left under the bar.
      scrollTop = tileAt - (bottom - 40)
      tile.focus()
      clearFocusedControl(tile)
      expect(tile.getBoundingClientRect().top).toBe(bottom + FOCUS_CLEARANCE_GAP)
    } finally {
      document.elementFromPoint = elementFromPoint
      delete (document as { scrollingElement?: unknown }).scrollingElement
      delete (root as { scrollTop?: unknown }).scrollTop
      delete (root as { clientHeight?: unknown }).clientHeight
      root.style.removeProperty('scroll-padding-top')
      header.remove()
      part.remove()
    }
  })

  it('"Tentar de novo" still down: "Ainda indisponível"; with the backend back the bar leaves', async () => {
    const net = await downWithBar('banner')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' })) })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ainda indisponível' })).toBeTruthy())
    ;(net.impl as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })))
    await act(async () => { fireEvent.click(screen.getByRole('button')) })
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })
})
