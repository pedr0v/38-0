// Server-side PostHog capture for the events that only the backend sees (billing, séries).
//
// Fail-open by design: analytics never decides a grant, a webhook reply or a cron result.
// - Without the POSTHOG_KEY secret every call is a no-op.
// - The HTTP call has a short timeout, never throws, and runs through EdgeRuntime.waitUntil, so a
//   caller fires and forgets it instead of waiting on PostHog.
// - The distinct_id is the same irreversible hash the client uses (`pseudonymousUserId` in
//   src/analytics.ts). Raw account UUIDs, e-mails, names and provider payment ids never leave.
// - The event uuid is derived from a stable seed (payment, provider event, season move) and the
//   timestamp is the time of the fact (`factTimestamp`), so a retried webhook resends an identical
//   event and PostHog keeps one (it dedupes on uuid + event + distinct_id + day of the timestamp:
//   the events table is ordered by toDate(timestamp), not the full timestamp).
//
// The player's opt-out is fail-closed, the opposite of the rest: every event about an account goes
// through `captureForUsers`, which first reads profiles.analytics_opt_out (migration 0172) and
// sends only for accounts whose row was read and says false. An error, a timeout or a missing row
// sends nothing for that account. The raw send (`capture`) is not exported, so no caller can skip
// the check. The server GA4 `purchase` (ga4.ts) goes through the same `analyticsConsent` check.
//
// Secrets: POSTHOG_KEY (project API key, phc_...), optional POSTHOG_HOST
// (default https://us.i.posthog.com).

import { keepAlive } from './background.ts'

export const POSTHOG_TIMEOUT_MS = 1500
export const POSTHOG_DEFAULT_HOST = 'https://us.i.posthog.com'
/** Same prefix as `pseudonymousUserId` in src/analytics.ts. Changing it splits every person. */
export const ANALYTICS_ID_PREFIX = '38zero-analytics-v1:'
const EVENT_UUID_PREFIX = '38zero-posthog-event-v1:'

export type PosthogValue = string | number | boolean | null
export type PosthogProperties = Record<string, PosthogValue>

export interface CaptureOptions {
  /** Stable seed for the event uuid: the payment, provider event or season move. */
  uuidSeed?: string
  /** ISO time of the fact. A fixed time keeps retried sends identical. */
  timestamp?: string
}

function env(name: string): string | undefined {
  try {
    const deno = (globalThis as typeof globalThis & { Deno?: { env?: { get?: (key: string) => string | undefined } } }).Deno
    const value = deno?.env?.get?.(name)
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
  } catch (e) {
    console.warn('[posthog] env not read', name, e instanceof Error ? e.name : 'unknown-error')
    return undefined
  }
}

/** True when the POSTHOG_KEY secret is set. Callers skip any extra work for analytics otherwise. */
export function posthogEnabled(): boolean {
  return !!env('POSTHOG_KEY')
}

/** sha256 of the UTF-8 text, hex. Shared with ga4.ts (hashed transaction_id). */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** sha256("38zero-analytics-v1:" + user_id), hex. Identical to the client identity hash. */
export function analyticsDistinctId(userId: string): Promise<string> {
  return sha256Hex(`${ANALYTICS_ID_PREFIX}${userId}`)
}

/** Deterministic RFC 4122 shaped uuid (version 5 bits) from a seed. Same seed, same uuid. */
export async function posthogEventUuid(seed: string): Promise<string> {
  const hex = (await sha256Hex(`${EVENT_UUID_PREFIX}${seed}`)).slice(0, 32).split('')
  hex[12] = '5'
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  const h = hex.join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

/**
 * First usable time of the fact, as ISO. Accepts ISO strings, epoch seconds (Stripe `created`)
 * and epoch milliseconds. PostHog only drops a resent event when uuid, event, distinct_id AND
 * the day of the timestamp match, so a retried webhook must send the time of the fact, never "now".
 *
 * Never throws: webhooks call it on their synchronous path, before the grant. A value outside the
 * Date range (a store sending 1e20 ms) is skipped like any other unusable value, instead of the
 * RangeError `new Date(x).toISOString()` would raise.
 */
export function factTimestamp(...values: unknown[]): string | undefined {
  for (const value of values) {
    let ms = NaN
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) ms = value < 1e12 ? value * 1000 : value
    else if (typeof value === 'string' && value.trim()) ms = Date.parse(value.trim())
    const date = new Date(ms)
    // getTime() is NaN for NaN and for anything past ±8.64e15 ms, the only inputs toISOString rejects.
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  return undefined
}

const DISTINCT_ID = /^[0-9a-f]{64}$/
const PROPERTY_KEY = /^[a-z][a-z0-9_]{0,39}$/
const SAFE_TEXT = /^[A-Za-z0-9 _.:/+-]{0,64}$/
const UUID_LIKE = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i
// Provider ids (pay_x7Kq9..., cus_..., pi_..., charge ids, tokens) are long letter+digit runs.
const OPAQUE_ID = /(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{12,}/

/**
 * Keeps only flat, low-cardinality values: enums, slugs, amounts, flags. Anything that could be
 * an e-mail, a name with odd characters, a UUID or an opaque provider id is dropped, even if a
 * caller passes it by mistake. The server events do not go through the client's before_send.
 */
export function sanitizePosthogProperties(props: Record<string, unknown>): PosthogProperties {
  const clean: PosthogProperties = {}
  for (const [key, value] of Object.entries(props)) {
    if (!PROPERTY_KEY.test(key)) continue
    if (value === null || typeof value === 'boolean') clean[key] = value
    else if (typeof value === 'number') {
      if (Number.isFinite(value)) clean[key] = value
    } else if (typeof value === 'string') {
      const text = value.trim()
      if (!text || !SAFE_TEXT.test(text) || text.includes('@') || UUID_LIKE.test(text) || OPAQUE_ID.test(text)) continue
      clean[key] = text
    }
  }
  return clean
}

function captureUrl(): string | undefined {
  try {
    const url = new URL(env('POSTHOG_HOST') ?? POSTHOG_DEFAULT_HOST)
    if (url.protocol !== 'https:') return undefined
    return new URL('/i/v0/e/', url.origin).toString()
  } catch (e) {
    console.warn('[posthog] POSTHOG_HOST is not a URL', e instanceof Error ? e.name : 'unknown-error')
    return undefined
  }
}

async function send(
  apiKey: string,
  url: string,
  event: string,
  distinctId: string,
  props: Record<string, unknown>,
  options: CaptureOptions,
): Promise<void> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), POSTHOG_TIMEOUT_MS)
  try {
    const timestamp = options.timestamp && Number.isFinite(Date.parse(options.timestamp))
      ? new Date(options.timestamp).toISOString()
      : new Date().toISOString()
    const body = {
      api_key: apiKey,
      event,
      distinct_id: distinctId,
      timestamp,
      uuid: options.uuidSeed ? await posthogEventUuid(options.uuidSeed) : undefined,
      properties: {
        ...sanitizePosthogProperties(props),
        source: 'server',
        $lib: '38zero-edge',
        // The request comes from a Supabase datacenter. Its IP says nothing about the player.
        $geoip_disable: true,
      },
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body),
    })
    if (!res.ok) console.warn('[posthog] capture failed', event, res.status)
  } catch (e) {
    console.warn('[posthog] capture failed', event, e instanceof Error ? e.name : 'unknown-error')
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Keeps an analytics task alive after the response (EdgeRuntime.waitUntil) without making the
 * caller wait for it. The task must already swallow its own errors; a rejection is only logged.
 */
export function runInBackground(task: Promise<unknown>): void {
  keepAlive(task.catch((e) => console.warn('[posthog] background task failed', e instanceof Error ? e.name : 'unknown-error')))
}

/**
 * Sends one event for an already hashed distinct id. Not exported on purpose: it cannot check the
 * opt-out (the hash does not lead back to the account), so every caller goes through
 * `captureForUsers`. Never throws; the returned promise settles when the send is done.
 */
function capture(
  event: string,
  distinctId: string,
  props: Record<string, unknown> = {},
  options: CaptureOptions = {},
): Promise<void> {
  try {
    const apiKey = env('POSTHOG_KEY')
    if (!apiKey) return Promise.resolve()
    if (!PROPERTY_KEY.test(event) || !DISTINCT_ID.test(distinctId)) {
      console.warn('[posthog] capture refused: invalid event name or distinct id', PROPERTY_KEY.test(event) ? event : 'invalid-event')
      return Promise.resolve()
    }
    const url = captureUrl()
    if (!url) {
      console.warn('[posthog] capture refused: POSTHOG_HOST must be an https URL')
      return Promise.resolve()
    }
    return send(apiKey, url, event, distinctId, props, options)
  } catch (e) {
    console.warn('[posthog] capture failed', event, e instanceof Error ? e.name : 'unknown-error')
    return Promise.resolve()
  }
}

/** Longest the opt-out read of one call may take, for all its accounts. The rest are skipped. */
export const ANALYTICS_CONSENT_TIMEOUT_MS = 3000
/** Account ids per `in` filter: about 3.7 KB of query string, far below PostgREST's URL limit. */
export const ANALYTICS_CONSENT_CHUNK = 100

/** The one read the opt-out check needs. A supabase-js client and BillingDbClient both fit. */
export interface AnalyticsConsentDb {
  from: (table: string) => {
    select: (columns?: string) => {
      in: (column: string, values: string[]) => PromiseLike<{ data?: unknown; error?: unknown }>
    }
  }
}

export interface AnalyticsConsent {
  /** Accounts whose profile row was read and says analytics_opt_out = false. */
  allowed: Set<string>
  /** Some read failed or timed out. Its accounts are not in `allowed`. */
  failed: boolean
}

function errorCode(error: unknown): string {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  return typeof code === 'string' && /^[A-Za-z0-9_-]{1,16}$/.test(code) ? code : 'unknown'
}

/**
 * Which accounts may get server events: profiles.analytics_opt_out (migration 0172) is the
 * player's "do not send usage statistics" choice. Fail-closed: an account is allowed only when its
 * row was read and the column is exactly false. An error, a timeout (`timeoutMs` for the whole
 * call), a missing row or any other value leaves it out. Never throws; logs no account id.
 * `logTag` names the destination in the logs (the GA4 purchase passes 'ga4').
 */
export async function analyticsConsent(
  db: AnalyticsConsentDb,
  userIds: readonly string[],
  timeoutMs = ANALYTICS_CONSENT_TIMEOUT_MS,
  logTag = 'posthog',
): Promise<AnalyticsConsent> {
  const allowed = new Set<string>()
  let failed = false
  const ids = [...new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0))]
  const deadline = Date.now() + timeoutMs
  for (let start = 0; start < ids.length; start += ANALYTICS_CONSENT_CHUNK) {
    const chunk = ids.slice(start, start + ANALYTICS_CONSENT_CHUNK)
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      failed = true
      console.warn(`[${logTag}] opt-out read timed out; accounts skipped`, ids.length - start)
      break
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const read = db.from('profiles').select('id,analytics_opt_out').in('id', chunk)
      const timedOut = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), remaining) })
      const settled = await Promise.race([Promise.resolve(read), timedOut])
      if (!settled) {
        failed = true
        console.warn(`[${logTag}] opt-out read timed out; accounts skipped`, ids.length - start)
        break
      }
      if (settled.error || !Array.isArray(settled.data)) {
        failed = true
        console.warn(`[${logTag}] opt-out read failed; accounts skipped`, errorCode(settled.error), chunk.length)
        continue
      }
      const wanted = new Set(chunk)
      for (const row of settled.data) {
        if (!row || typeof row !== 'object') continue
        const { id, analytics_opt_out: optOut } = row as Record<string, unknown>
        if (typeof id === 'string' && wanted.has(id) && optOut === false) allowed.add(id)
      }
    } catch (e) {
      failed = true
      console.warn(`[${logTag}] opt-out read failed; accounts skipped`, e instanceof Error ? e.name : 'unknown-error', chunk.length)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
  return { allowed, failed }
}

/** One event about an account. Only the hash of `userId` leaves, as the distinct_id. */
export interface UserCapture extends CaptureOptions {
  event: string
  userId: string
  properties?: Record<string, unknown>
}

export interface UserCaptureSummary {
  /** Events that passed the opt-out check: sent, or counted only on a dry run. */
  allowed: number
  /** Events dropped because the account opted out or its opt-out could not be read. */
  skipped: number
  /** Some opt-out read failed or timed out (fail-closed: those accounts were skipped). */
  consentReadFailed: boolean
}

/**
 * The only way the backend sends events about people. Reads the opt-out of every account once
 * (`analyticsConsent`, at most `consentTimeoutMs` in all), then sends the events of the allowed
 * accounts. Without POSTHOG_KEY it reads nothing. Never throws; the send is registered with
 * EdgeRuntime.waitUntil, so a caller may fire and forget it. With `dryRun` it does the read and the
 * counting but sends nothing.
 */
export function captureForUsers(
  db: AnalyticsConsentDb,
  captures: readonly UserCapture[],
  options: { dryRun?: boolean; consentTimeoutMs?: number } = {},
): Promise<UserCaptureSummary> {
  const task = (async (): Promise<UserCaptureSummary> => {
    const summary: UserCaptureSummary = { allowed: 0, skipped: 0, consentReadFailed: false }
    try {
      if (!env('POSTHOG_KEY') || captures.length === 0) return summary
      const consent = await analyticsConsent(db, captures.map((c) => c.userId), options.consentTimeoutMs)
      const allowed = captures.filter((c) => consent.allowed.has(c.userId))
      summary.allowed = allowed.length
      summary.skipped = captures.length - allowed.length
      summary.consentReadFailed = consent.failed
      if (options.dryRun) return summary
      await Promise.all(allowed.map((c) => analyticsDistinctId(c.userId)
        .then((distinctId) => capture(c.event, distinctId, c.properties ?? {}, { uuidSeed: c.uuidSeed, timestamp: c.timestamp }))
        .catch((e) => console.warn('[posthog] capture failed', c.event, e instanceof Error ? e.name : 'unknown-error'))))
    } catch (e) {
      console.warn('[posthog] capture failed', e instanceof Error ? e.name : 'unknown-error')
    }
    return summary
  })()
  keepAlive(task)
  return task
}

/** One event about one account. Same opt-out check and fail-open contract as `captureForUsers`. */
export async function captureForUser(
  db: AnalyticsConsentDb,
  event: string,
  userId: string,
  props: Record<string, unknown> = {},
  options: CaptureOptions = {},
): Promise<void> {
  if (!userId) return
  await captureForUsers(db, [{ event, userId, properties: props, uuidSeed: options.uuidSeed, timestamp: options.timestamp }])
}
