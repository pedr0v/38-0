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
  BACKEND_PROBE_TIMEOUT_MS,
  BACKEND_RECHECK_MS,
  BACKEND_STALL_MS,
  backendAvailableNow,
  backendFetch,
  recheckBackend,
  resetBackendStatusForTests,
} from '../src/backendStatus'
import { setLang } from '../src/i18n'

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

describe('while unavailable (fail open)', () => {
  async function goDown(answers: { health: Answer; call: Answer } = { health: 'network', call: 'network' }) {
    const net = fakeFetch(answers)
    const f = backendFetch(BASE, 'anon', net.impl)
    await f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await waitFor(() => expect(backendAvailableNow()).toBe(false))
    net.calls.length = 0
    return { f, net }
  }

  it('new calls fail at once, as a network error, without reaching the network', async () => {
    const { f, net } = await goDown()
    await expect(f(`${BASE}/auth/v1/user`)).rejects.toThrow(TypeError)
    await expect(f(`${BASE}/rest/v1/rpc/submit_daily`, { method: 'POST', body: '{}' })).rejects.toThrow(TypeError)
    expect(net.calls).toHaveLength(0)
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

  it('asks again on its own every 30 s, not before', async () => {
    vi.useFakeTimers()
    const net = fakeFetch({ health: 'network', call: 'network' })
    const f = backendFetch(BASE, 'anon', net.impl)
    await f(`${BASE}/rest/v1/profiles`).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(backendAvailableNow()).toBe(false)
    const healthCalls = () => net.calls.filter((c) => c.url === HEALTH).length
    expect(healthCalls()).toBe(1)
    await vi.advanceTimersByTimeAsync(BACKEND_RECHECK_MS - 1)
    expect(healthCalls()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(healthCalls()).toBe(2)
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

  it('"Tentar de novo" still down: "Ainda indisponível"; with the backend back the bar leaves', async () => {
    const net = await downWithBar('banner')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' })) })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ainda indisponível' })).toBeTruthy())
    ;(net.impl as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })))
    await act(async () => { fireEvent.click(screen.getByRole('button')) })
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })
})
