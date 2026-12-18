// The queue of the Asaas webhook that sends payment events to `asaas-webhook`.
//
// Asaas sends a webhook's events one at a time, in order. An answer other than success (or none
// within 10 s) is retried later, and after 15 failures in a row Asaas interrupts the queue: events
// are still generated and kept, nothing reaches the site until the queue is reactivated, and events
// older than 14 days are deleted for good. Reactivating is `PUT /v3/webhooks/{id}` with
// `interrupted: false`; the fields left out keep their values.
//
// Three uses, all bounded in time:
// - `asaasWebhookQueueReport` (asaas-admin-reconcile `webhookQueue`, service role): the state of the
//   queue and the events it subscribes. With `apply` it reactivates the queue and subscribes
//   PAYMENT_CREATED (the event that starts a card trial), on the site's webhook only, then reads it
//   again to confirm.
// - `checkAsaasWebhookQueue` (woovi-reconcile, every few minutes): one read; an interrupted or
//   missing queue is logged as an error, so it shows in the logs the same day.
// - `asaasWebhookFailureAnswered`, `boundedFetch`, `deadlineFetch`, `answerBy` and `settleBy` (asaas-webhook): an
//   event that keeps failing is answered, with its failures counted on a row, before its retries can
//   interrupt the queue, and each delivery is answered within those 10 s: its calls to Asaas and to
//   the database stop in time, and an answer leaves by the deadline whatever is still running.
//
// Nothing that names anyone or anything leaves this module: no address, e-mail, token or id of a
// webhook, only its state and its event names.
import { keepAlive } from './background.ts'
import type { RailDeps } from './membershipRails.ts'

type Row = Record<string, unknown>

const ASAAS_API = 'https://api.asaas.com/v3'
const PAGE = 100
/** Asaas allows 10 webhooks per account; more pages than this is a list that never ends. */
const MAX_PAGES = 5
const CALL_TIMEOUT_MS = 15_000
/**
 * The site's webhook, as its address ends. The host is not compared: the address registered at
 * Asaas may be a domain of its own, not `SUPABASE_URL`.
 */
export const ASAAS_WEBHOOK_PATH = '/functions/v1/asaas-webhook'
/** What the site needs from the webhook: the payments that grant, and the charge that starts a trial. */
export const ASAAS_WEBHOOK_EVENTS = ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED', 'PAYMENT_CREATED'] as const
/** The one event `apply` adds when it is missing. */
const ADDED_EVENT = 'PAYMENT_CREATED'
const SEND_TYPES = new Set(['SEQUENTIALLY', 'NON_SEQUENTIALLY'])

/**
 * How long asaas-webhook keeps failing an event it could not process, counted from when Asaas created
 * it. Asaas retries after 30 s, 1 min, 3.5 min, 5 min, 15 min, 25 min and then hourly, and interrupts
 * the queue at 15 failures in a row: within 2 h an event fails at most 8 times, so a transient
 * failure (the database restarting) is retried and a lasting one never pauses the queue.
 */
export const ASAAS_EVENT_RETRY_WINDOW_MS = 2 * 3_600_000
/**
 * The failed deliveries every event gets before asaas-webhook answers it as received, however old it
 * is: an event Asaas held for days in an interrupted queue is past the window at its first delivery,
 * and a transient failure there still gets retried (3 failures are about 1.5 min of Asaas' schedule).
 */
export const ASAAS_EVENT_MIN_FAILURES = 3

export type AsaasWebhookQueueStateName = 'ok' | 'interrupted' | 'disabled' | 'missing' | 'ambiguous' | 'unread'

export interface AsaasWebhookQueueHook {
  enabled: boolean | null
  interrupted: boolean | null
  penalizedRequests: number | null
  /** `SEQUENTIALLY` or `NON_SEQUENTIALLY`; `other` for anything else, null when absent. */
  sendType: string | null
  hasAuthToken: boolean | null
  /** Event names only, sorted. */
  events: string[]
  /** The events of `ASAAS_WEBHOOK_EVENTS` it does not subscribe. */
  missingEvents: string[]
}

export interface AsaasWebhookQueueRead {
  state: AsaasWebhookQueueStateName
  /** Why the list was not read: a code of ours, never the provider's text. */
  notRead?: string
  /** Webhooks of the account that send somewhere else. They are never changed. */
  otherWebhooks: number
  /** The webhooks that send to asaas-webhook (one, normally). */
  webhooks: AsaasWebhookQueueHook[]
}

export interface AsaasWebhookQueueReport extends AsaasWebhookQueueRead {
  webhookQueue: true
  apply: boolean
  /** With `apply`: what was done, and the state read again after it. */
  applied?: {
    result: 'updated' | 'unchanged' | 'refused' | 'failed'
    /** Why it was refused or failed: a code of ours. */
    reason?: string
    /** Read again after the update. */
    after?: AsaasWebhookQueueRead
    /** The queue reads back running, with every event the site needs. */
    confirmed: boolean
  }
}

/** A code of ours or a fixed word: the text of any other error may carry an address or an id. */
function failure(error: unknown): string {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'asaas-timeout'
  const message = error instanceof Error ? error.message : ''
  return /^(asaas-(read|write)-http-\d{3}|asaas-not-configured|asaas-out-of-time|invalid-asaas-list|incomplete-asaas-list)$/.test(message)
    ? message : 'asaas-failed'
}

function timeLeft(deps: RailDeps): number {
  const left = deps.deadline === undefined ? CALL_TIMEOUT_MS : deps.deadline - Date.now()
  if (left <= 0) throw new Error('asaas-out-of-time')
  return Math.min(CALL_TIMEOUT_MS, left)
}

async function asaasCall(deps: RailDeps, method: 'GET' | 'PUT', path: string, body?: Row): Promise<Row> {
  if (!deps.asaasApiKey) throw new Error('asaas-not-configured')
  const response = await (deps.fetchImpl ?? fetch)(`${ASAAS_API}${path}`, {
    method,
    headers: { access_token: deps.asaasApiKey, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeLeft(deps)),
  })
  if (!response.ok) throw new Error(`asaas-${method === 'GET' ? 'read' : 'write'}-http-${response.status}`)
  const value = await response.json().catch(() => null)
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function isOurs(hook: Row): boolean {
  return (text(hook.url) ?? '').split(/[?#]/)[0].replace(/\/+$/, '').endsWith(ASAAS_WEBHOOK_PATH)
}

function eventNames(hook: Row): string[] {
  // Event names only: anything else in the list would be text nobody reviewed.
  return (Array.isArray(hook.events) ? hook.events : [])
    .filter((event): event is string => typeof event === 'string' && /^[A-Z_]+$/.test(event))
}

function describe(hook: Row): AsaasWebhookQueueHook {
  const events = [...new Set(eventNames(hook))].sort()
  const sendType = text(hook.sendType)
  return {
    enabled: typeof hook.enabled === 'boolean' ? hook.enabled : null,
    interrupted: typeof hook.interrupted === 'boolean' ? hook.interrupted : null,
    penalizedRequests: typeof hook.penalizedRequestsCount === 'number' ? hook.penalizedRequestsCount : null,
    sendType: sendType === undefined ? null : SEND_TYPES.has(sendType) ? sendType : 'other',
    hasAuthToken: typeof hook.hasAuthToken === 'boolean' ? hook.hasAuthToken : null,
    events,
    missingEvents: ASAAS_WEBHOOK_EVENTS.filter((event) => !events.includes(event)),
  }
}

/** Every webhook of the account, each id once. */
async function listWebhooks(deps: RailDeps): Promise<Row[]> {
  const found = new Map<string, Row>()
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ limit: String(PAGE), offset: String(page * PAGE) })
    const body = await asaasCall(deps, 'GET', `/webhooks?${query}`)
    if (!Array.isArray(body.data)) throw new Error('invalid-asaas-list')
    for (const row of body.data as Row[]) found.set(text(row.id) ?? `no-id:${found.size}`, row)
    if (!body.hasMore) return [...found.values()]
    if (!body.data.length) throw new Error('incomplete-asaas-list')
  }
  throw new Error('incomplete-asaas-list')
}

function stateOf(hooks: AsaasWebhookQueueHook[]): AsaasWebhookQueueStateName {
  if (!hooks.length) return 'missing'
  if (hooks.length > 1) return 'ambiguous'
  if (hooks[0].interrupted === true) return 'interrupted'
  if (hooks[0].enabled === false) return 'disabled'
  return 'ok'
}

async function readQueue(deps: RailDeps): Promise<{ read: AsaasWebhookQueueRead; ours: Row[] }> {
  try {
    const all = await listWebhooks(deps)
    const ours = all.filter(isOurs)
    const webhooks = ours.map(describe)
    return { read: { state: stateOf(webhooks), otherWebhooks: all.length - ours.length, webhooks }, ours }
  } catch (error) {
    return { read: { state: 'unread', notRead: failure(error), otherWebhooks: 0, webhooks: [] }, ours: [] }
  }
}

/** Running, enabled, and subscribed to every event the site needs. */
function confirmed(read: AsaasWebhookQueueRead): boolean {
  return read.state === 'ok' && read.webhooks[0].interrupted === false && !read.webhooks[0].missingEvents.length
}

/**
 * The state of the site's webhook queue. Without `apply` it only reads (one list of webhooks). With
 * `apply` it changes the site's webhook only, and only when it is the one webhook sending there:
 * `interrupted: false` when the queue is interrupted, and PAYMENT_CREATED added to the events it
 * already has. Every other field stays as Asaas holds it. Then it reads the queue again.
 */
export async function asaasWebhookQueueReport(deps: RailDeps, request: { apply: boolean }): Promise<AsaasWebhookQueueReport> {
  const { read, ours } = await readQueue(deps)
  const report: AsaasWebhookQueueReport = { webhookQueue: true, apply: request.apply, ...read }
  if (!request.apply) return report
  if (read.state === 'unread' || read.state === 'missing' || read.state === 'ambiguous') {
    report.applied = { result: 'refused', reason: `webhook-${read.state}`, confirmed: false }
    return report
  }
  const hook = ours[0]
  const id = text(hook.id)
  if (!id) {
    report.applied = { result: 'refused', reason: 'webhook-without-id', confirmed: false }
    return report
  }
  const change: Row = {}
  if (hook.interrupted !== false) change.interrupted = false
  // The list Asaas holds, as it holds it, plus the one event: the update replaces the whole list.
  // A list that cannot be read is never sent back as just the one event: that would drop the rest.
  if (!Array.isArray(hook.events)) {
    report.applied = { result: 'refused', reason: 'webhook-events-unread', confirmed: false }
    return report
  }
  const events = hook.events
  if (!events.includes(ADDED_EVENT)) change.events = [...events, ADDED_EVENT]
  if (!Object.keys(change).length) {
    report.applied = { result: 'unchanged', after: read, confirmed: confirmed(read) }
    return report
  }
  try {
    await asaasCall(deps, 'PUT', `/webhooks/${encodeURIComponent(id)}`, change)
  } catch (error) {
    const reason = failure(error)
    console.error('[asaas-webhook-queue] update failed', reason)
    // An update that timed out may still have happened: read again either way.
    const after = (await readQueue(deps)).read
    report.applied = { result: 'failed', reason, after, confirmed: confirmed(after) }
    return report
  }
  const after = (await readQueue(deps)).read
  report.applied = { result: 'updated', after, confirmed: confirmed(after) }
  if (!report.applied.confirmed) console.error('[asaas-webhook-queue] update not confirmed', JSON.stringify({ state: after.state }))
  return report
}

/**
 * One read for the scheduled worker: never throws, and logs an interrupted, disabled, missing or
 * ambiguous queue as an error (with the state only). A list it could not read is a warning: the key
 * may lack the permission to read webhooks, and that is no news every five minutes.
 */
export async function checkAsaasWebhookQueue(deps: RailDeps, options: { budgetMs: number }): Promise<AsaasWebhookQueueStateName> {
  const { read } = await readQueue({ ...deps, deadline: Date.now() + options.budgetMs })
  if (read.state === 'unread') {
    console.warn('[asaas-webhook-queue] not read', read.notRead)
  } else if (read.state !== 'ok') {
    console.error(`[asaas-webhook-queue] ${read.state}: Asaas is not sending payment events to asaas-webhook`, JSON.stringify({
      state: read.state,
      webhooks: read.webhooks.map((hook) => ({ enabled: hook.enabled, interrupted: hook.interrupted, penalizedRequests: hook.penalizedRequests })),
    }))
  } else if (read.webhooks[0].missingEvents.length) {
    console.warn('[asaas-webhook-queue] events not subscribed', JSON.stringify(read.webhooks[0].missingEvents))
  }
  return read.state
}

/**
 * When Asaas created an event, from its `dateCreated` ("2026-06-19 14:30:00", Brasília time, or a
 * date with its own zone). Undefined when it cannot be read.
 */
export function asaasEventCreatedAt(value: unknown): number | undefined {
  const raw = text(value)?.trim()
  if (!raw) return undefined
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(raw)
  const at = Date.parse(local ? `${local[1]}T${local[2]}-03:00` : raw)
  return Number.isFinite(at) ? at : undefined
}

/**
 * An event asaas-webhook could not process is answered with an error while it is young, so Asaas
 * retries it; once it is older than `ASAAS_EVENT_RETRY_WINDOW_MS` it is answered as received, with
 * the failure recorded, before its retries interrupt the queue. An event with no readable date is
 * past the window: there is no telling how long it has been failing.
 */
export function asaasEventPastRetryWindow(dateCreated: unknown, now = Date.now()): boolean {
  const at = asaasEventCreatedAt(dateCreated)
  return at === undefined || now - at > ASAAS_EVENT_RETRY_WINDOW_MS
}

/**
 * Whether asaas-webhook answers an event it could not process as received: only once the event is
 * past `ASAAS_EVENT_RETRY_WINDOW_MS` and has failed at least `ASAAS_EVENT_MIN_FAILURES` times
 * (`failures` counts this one). Before that it fails, so Asaas sends it again.
 */
export function asaasWebhookFailureAnswered(dateCreated: unknown, failures: number, now = Date.now()): boolean {
  return failures >= ASAAS_EVENT_MIN_FAILURES && asaasEventPastRetryWindow(dateCreated, now)
}

/** A fetch whose every call stops by `deadline` and after `perCallMs` at most. */
export function boundedFetch(deadline: number, perCallMs: number, request: typeof fetch = fetch): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => request(input, {
    ...init, signal: AbortSignal.timeout(Math.max(1, Math.min(perCallMs, deadline - Date.now()))),
  })) as typeof fetch
}

/** Stop new database calls at the deadline. Supabase skips retries on AbortError. */
export function deadlineFetch(deadline: number, request: typeof fetch = fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const left = deadline - Date.now()
    if (left <= 0) throw new DOMException('the delivery is out of time', 'AbortError')
    const timeout = AbortSignal.timeout(left)
    try {
      return await request(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout })
    } catch (error) {
      if (timeout.aborted) throw new DOMException('the delivery is out of time', 'AbortError')
      throw error
    }
  }) as typeof fetch
}

/** Return a timeout if the timer wins or the runtime schedules the timer too late. */
export async function answerBy(
  work: Promise<Response>, deadline: number, late: () => Response,
  afterSuccess?: () => Promise<void> | undefined,
): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, deadline - Date.now()))
  })
  try {
    const response = await Promise.race([work, timeout])
    if (!response || Date.now() >= deadline) return late()
    // A late write can still commit. Send the marker only after we select a successful response.
    const marker = response.ok ? afterSuccess?.() : undefined
    if (marker) keepAlive(marker)
    return response
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Wait for `work` until `deadline`: 'done' once it resolved, 'timeout' when the deadline came
 * first (the work is not stopped). A failure of the work before the deadline rejects.
 */
export async function settleBy(work: Promise<unknown>, deadline: number): Promise<'done' | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), Math.max(0, deadline - Date.now()))
  })
  try {
    return await Promise.race([work.then(() => 'done' as const), timeout])
  } finally {
    clearTimeout(timer)
  }
}
