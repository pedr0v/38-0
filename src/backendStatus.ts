// Whether the backend (Supabase) answers, apart from whether the device has a connection
// (src/useOnline.ts). When the project stops answering (paused, down) while the site is up and the
// device is online, the screens that read the cloud would wait on fetches that never settle.
//
// The fetch of the Supabase client goes through backendFetch(). It watches the calls, it starts no
// traffic of its own while the backend answers:
// - a call that fails at the network level, that answers with a gateway error, or that is still
//   without an answer after STALL_MS asks the health of Auth once (a probe of PROBE_TIMEOUT_MS);
// - only a probe that fails too makes the backend unavailable: one slow call does not, and neither
//   does a probe that fails while some call got an answer from the backend after it started;
// - while it is unavailable, the reads in flight (and a token refresh, which the server never got)
//   are aborted. A write already in flight is left alone. Nothing is signed out and nothing local is
//   cleared: the Auth client keeps a session whose refresh failed at the network (fail open);
// - a new call while it is unavailable asks the health first (the probe in flight, if there is one)
//   and waits for it: when the backend answers, the call goes on; when it does not, the call fails as
//   a network error does, so no screen waits forever. One blip (the app back from the background on a
//   phone) does not keep a login or a checkout out until the next recheck;
// - a retry of the client (postgrest-js tries a read again on a network error, with X-Retry-Count)
//   asks the health like any new call, until a probe made while unavailable ran out of its recovery
//   budget (a server that hangs). From then on, and until it answers again, a retry fails at once:
//   a read with the server stuck pays one recovery probe, not one per try. A probe that fails fast
//   (a blip, a paused project) costs little, so the retries of a read keep asking and the read gets
//   its data as soon as the blip ends;
// - a probe while the page is visible, first FIRST_RECHECK_MS after it went down and then twice as
//   long each time up to RECHECK_MS (one blip with nobody touching the screen clears in seconds, and
//   a backend that stays down gets a few probes a minute, not a burst), the page becoming visible
//   again, the online event, and "Tentar de novo" (recheckBackend) look for the way back, with the longer
//   RECOVERY_PROBE_TIMEOUT_MS: a network that is slow but works is not kept out by the short budget
//   that found it down. When it answers, the screens on view load again, once.

import { useSyncExternalStore } from 'react'
import { refreshScreens } from './appRefresh'
import { L } from './i18n'
import { onlineNow } from './network'

/** A call still without an answer after this long asks the health of the backend. */
export const BACKEND_STALL_MS = 6_000
/** How long the health probe waits while available. STALL + PROBE stays under the ~10 s of the card. */
export const BACKEND_PROBE_TIMEOUT_MS = 3_000
/** How long the health probe waits while unavailable (recheck, online, "Tentar de novo"). */
export const BACKEND_RECOVERY_PROBE_TIMEOUT_MS = 15_000
/** While unavailable, the first probe of its own runs this long after it went down. */
export const BACKEND_FIRST_RECHECK_MS = 5_000
/** Each probe of its own that finds it still down doubles the wait, up to this (page visible only). */
export const BACKEND_RECHECK_MS = 30_000

// Statuses that mean the gateway in front of the project answered for a project that did not:
// 540 is Supabase's "project paused", 544 its upstream timeout.
const GATEWAY_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 540, 544])

type Fetch = typeof fetch

type InFlight = { abortable: boolean; controller: AbortController }

let available = true
// Counts the answers (not gateway errors) the calls got: a probe that fails after one came in since
// it started does not make the backend unavailable, the backend did answer.
let answers = 0
let probing: Promise<boolean> | null = null
// Since it went down, the last probe made while unavailable ran out of its (recovery) budget: the
// server hangs, and a retry of the client is refused at once instead of waiting another probe.
let recoveryProbeTimedOut = false
let recheckTimer: ReturnType<typeof setTimeout> | null = null
let recheckDelay = BACKEND_FIRST_RECHECK_MS
let baseUrl: string | null = null
let apiKey: string | null = null
let baseFetch: Fetch | null = null
const inFlight = new Set<InFlight>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function getAvailable(): boolean {
  return available
}

/** True while the backend answers (or nobody found out otherwise yet). */
export function backendAvailableNow(): boolean {
  return available
}

/** True while the backend answers; false once a call and the health probe both found it down. */
export function useBackendAvailable(): boolean {
  return useSyncExternalStore(subscribe, getAvailable, () => true)
}

/** A plain listener of the state, for code outside React. */
export function onBackendAvailabilityChange(listener: () => void): () => void {
  return subscribe(listener)
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  const method = init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
  return method.toUpperCase()
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

// A read, or the refresh of the session token: safe to drop when the server is known to be gone.
// The refresh is retried by the Auth client, which keeps the session on a network failure.
function abortableCall(method: string, url: string): boolean {
  if (method === 'GET' || method === 'HEAD') return true
  return url.includes('/auth/v1/token') && url.includes('grant_type=refresh_token')
}

// postgrest-js sends this header on each new try of a read (1, 2, 3); the first try has none.
function isClientRetry(init?: RequestInit): boolean {
  if (!init?.headers) return false
  const count = new Headers(init.headers).get('X-Retry-Count')
  return !!count && count !== '0'
}

const UNAVAILABLE_MESSAGE = 'Failed to fetch: backend unavailable'

function unavailableError(): TypeError {
  // The same kind of error a fetch throws without a network: every client of the app already
  // handles it as "could not reach", and the Auth client counts it as retryable.
  return new TypeError(UNAVAILABLE_MESSAGE)
}

/** Whether a failure (an error, or the message a client kept of it) is a call refused while the backend is down. */
export function isBackendUnavailableError(error: unknown): boolean {
  const message = typeof error === 'string' ? error : error instanceof Error ? error.message : ''
  return message.includes(UNAVAILABLE_MESSAGE)
}

/**
 * The text to keep of a failed client call. An Edge Function call that never left (FunctionsFetchError)
 * says only "Failed to send a request to the Edge Function" and keeps the fetch error as its
 * `context`: a call refused because the backend is down is kept as such, so failureMessage() tells it.
 */
export function failureCause(error: { message: string; context?: unknown }): string {
  return isBackendUnavailableError(error.context) ? UNAVAILABLE_MESSAGE : error.message
}

/** The message of an action that failed because the server could not be reached. */
export function unavailableMessage(base: string): string {
  return `${base} ${L(
    'O servidor está indisponível no momento. Tente de novo daqui a pouco.',
    'The server is unavailable right now. Try again in a moment.',
    'El servidor no está disponible en este momento. Inténtalo de nuevo en un rato.',
  )}`
}

/**
 * The message of a failed action: `base` with its cause in parentheses. A call refused because the
 * backend is down says so in the language of the player, not with the technical text of the fetch.
 */
export function failureMessage(base: string, cause?: unknown): string {
  if (isBackendUnavailableError(cause)) return unavailableMessage(base)
  const detail = typeof cause === 'string' ? cause : cause instanceof Error ? cause.message : ''
  return detail ? `${base} (${detail})` : base
}

function setAvailable(next: boolean, reason: string): void {
  if (available === next) return
  available = next
  recoveryProbeTimedOut = false
  if (!next) {
    console.warn(`[backend] unavailable (${reason}): reads in flight dropped, new calls fail until it answers`)
    for (const call of [...inFlight]) {
      if (call.abortable) call.controller.abort(unavailableError())
    }
    recheckDelay = BACKEND_FIRST_RECHECK_MS
    scheduleRecheck()
  } else {
    console.info(`[backend] available again (${reason})`)
    clearRecheck()
    recheckDelay = BACKEND_FIRST_RECHECK_MS
    // The screens on view load their data again, once.
    void refreshScreens()
  }
  emit()
}

function clearRecheck(): void {
  if (recheckTimer) clearTimeout(recheckTimer)
  recheckTimer = null
}

// Backoff: 5 s, 10 s, 20 s, then every 30 s, counted from the end of the last probe of its own. A
// hidden page only waits (no request) and the wait does not grow.
function scheduleRecheck(): void {
  clearRecheck()
  recheckTimer = setTimeout(() => {
    recheckTimer = null
    if (available) return
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
    if (hidden) { scheduleRecheck(); return }
    recheckDelay = Math.min(recheckDelay * 2, BACKEND_RECHECK_MS)
    void probe('recheck').then((ok) => { if (!ok) scheduleRecheck() })
  }, recheckDelay)
}

// One request to the health of Auth, through the plain fetch. Any answer that is not a gateway error
// means the project is there: a 401 too. 'timeout' when it got no answer within its budget.
async function probeOnce(timeoutMs: number): Promise<'ok' | 'down' | 'timeout'> {
  if (!baseFetch || !baseUrl) return 'ok'
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
  try {
    const response = await baseFetch(`${baseUrl}/auth/v1/health`, {
      method: 'GET',
      headers: apiKey ? { apikey: apiKey } : undefined,
      cache: 'no-store',
      signal: controller.signal,
    })
    return GATEWAY_STATUSES.has(response.status) ? 'down' : 'ok'
  } catch {
    return timedOut ? 'timeout' : 'down'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Asks the health of the backend (one probe at a time) and records the answer. Without a connection
 * the device is offline, not the backend: the state does not change and the answer is false.
 */
function probe(reason: string): Promise<boolean> {
  if (!onlineNow()) return Promise.resolve(false)
  if (probing) return probing
  const answersAtStart = answers
  const recovery = !available
  const timeoutMs = recovery ? BACKEND_RECOVERY_PROBE_TIMEOUT_MS : BACKEND_PROBE_TIMEOUT_MS
  probing = probeOnce(timeoutMs).then((health) => {
    probing = null
    const healthOk = health === 'ok'
    // A call answered while the probe ran: the backend is there, whatever the probe got.
    const ok = healthOk || answers !== answersAtStart
    // The device may have gone offline while the probe ran: that is not the backend's fault.
    if (!ok && !onlineNow()) return false
    setAvailable(ok, healthOk ? 'health answered' : ok ? 'a call answered during the probe' : reason)
    // Still down after a probe made while down: remember whether it hung (the last one decides).
    if (!ok && recovery && !available) recoveryProbeTimedOut = health === 'timeout'
    return ok
  })
  return probing
}

/**
 * A call waiting for the probe: a caller that gives up gets its own abort at once, without waiting
 * for the probe (up to the recovery budget). The probe is shared and goes on for the other calls.
 */
function probeOrAbort(answer: Promise<boolean>, signal: AbortSignal | null | undefined): Promise<boolean> {
  if (!signal) return answer
  if (signal.aborted) return abortedBy(signal)
  // Settled by adopting a promise, so a rejection keeps whatever reason it had.
  return new Promise<boolean>((resolve) => {
    const onAbort = () => resolve(abortedBy(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    const settle = () => {
      signal.removeEventListener('abort', onAbort)
      resolve(answer)
    }
    void answer.then(settle, settle)
  })
}

/** Rejects with the signal's own reason, as fetch does, whatever the caller aborted with. */
function abortedBy(signal: AbortSignal): Promise<never> {
  return new Promise<never>(() => {
    throw signal.reason
  })
}

/** "Tentar de novo": asks the backend again. Resolves whether it answered. */
export function recheckBackend(): Promise<boolean> {
  return probe('retry')
}

/**
 * Wraps the fetch of the Supabase client. `url` and `key` are the public project URL and anon key the
 * client is created with; the probe reads the health of Auth there.
 */
export function backendFetch(url: string, key: string, fetchImpl?: Fetch): Fetch {
  baseUrl = url.replace(/\/+$/, '')
  apiKey = key
  const plain: Fetch = fetchImpl ?? ((...args) => fetch(...args))
  baseFetch = plain
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisible)
  }
  return async (input, init) => {
    const outer = init?.signal
    // A caller that already gave up neither asks the health nor reaches the network.
    if (outer?.aborted) throw outer.reason
    if (!available && onlineNow()) {
      // A retry of the client (postgrest-js tries a read again 3 times on a network error) once a
      // recovery probe hung: it fails at once, so a read with the server stuck fails within one
      // probe, not one probe per try. Before that (a blip, found by a short probe or by a probe that
      // failed fast) it asks the health like a new call and goes on as soon as the backend answers.
      if (recoveryProbeTimedOut && isClientRetry(init)) throw unavailableError()
      // Ask the health (or join the probe in flight) before refusing: the state may be a blip.
      const ok = await probeOrAbort(probe('new call'), outer)
      // Logged once, when it went down (setAvailable); each refused call only rejects.
      if (!ok && !available && onlineNow()) throw unavailableError()
    }
    const method = requestMethod(input, init)
    const controller = new AbortController()
    if (outer) {
      if (outer.aborted) controller.abort(outer.reason)
      else outer.addEventListener('abort', () => controller.abort(outer.reason), { once: true })
    }
    const target = requestUrl(input)
    // Trial checkout sends this small event just before navigation.
    if (method === 'POST' && target.split('?')[0] === `${baseUrl}/rest/v1/rpc/record_email_funnel_event`) {
      init = { ...init, keepalive: true }
    }
    const call: InFlight = { abortable: abortableCall(method, target), controller }
    inFlight.add(call)
    const stall = setTimeout(() => { void probe('no answer') }, BACKEND_STALL_MS)
    try {
      const response = await plain(input, { ...init, signal: controller.signal })
      if (GATEWAY_STATUSES.has(response.status)) void probe(`gateway ${response.status}`)
      else {
        answers++
        setAvailable(true, 'a call answered')
      }
      return response
    } catch (error) {
      // An abort the caller asked for is not the backend's fault, and neither is an offline device.
      if (!outer?.aborted && onlineNow() && available) void probe('network error')
      throw error
    } finally {
      clearTimeout(stall)
      inFlight.delete(call)
    }
  }
}

function onOnline(): void {
  if (!available) void probe('online')
}

function onVisible(): void {
  if (!available && document.visibilityState === 'visible') void probe('visible')
}

// Test helper.
export function resetBackendStatusForTests(): void {
  available = true
  answers = 0
  probing = null
  recoveryProbeTimedOut = false
  clearRecheck()
  recheckDelay = BACKEND_FIRST_RECHECK_MS
  inFlight.clear()
  listeners.clear()
  baseUrl = null
  apiKey = null
  baseFetch = null
  if (typeof window !== 'undefined') window.removeEventListener('online', onOnline)
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
}
