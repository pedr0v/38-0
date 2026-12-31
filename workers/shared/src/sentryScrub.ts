// What our own Sentry events may carry, for the Workers (mp-api, mp-rooms) and the Pages Functions.
// No SDK import: the Pages middleware reads this module without loading @sentry/cloudflare.
//
export const REDACTED = '[redacted]'

/** Default share of traced requests in the Workers: the rooms see a lot of traffic. */
const DEFAULT_TRACES_SAMPLE_RATE = 0.02
/** Hard ceiling of the traced share, whatever SENTRY_TRACES_SAMPLE_RATE says. */
export const MAX_TRACES_SAMPLE_RATE = 0.1

/** Errors one isolate (or Durable Object) sends per minute at most. */
export const ERRORS_PER_MINUTE = 30
/** Log lines one isolate sends per minute at most. */
export const LOGS_PER_MINUTE = 60
/** Within this window an event of the same fingerprint is sent once. */
const DEDUPE_WINDOW_MS = 60_000

/** The traced share: SENTRY_TRACES_SAMPLE_RATE when it is a number, clamped to [0, MAX]. */
export function tracesSampleRate(value: string | undefined, fallback = DEFAULT_TRACES_SAMPLE_RATE): number {
  const parsed = value == null || value.trim() === '' ? Number.NaN : Number(value)
  const rate = Number.isFinite(parsed) ? parsed : fallback
  return Math.min(MAX_TRACES_SAMPLE_RATE, Math.max(0, rate))
}

/** The DSN to send to, or null: without one nothing is sent. */
export function sentryDsn(value: string | undefined): string | null {
  const dsn = value?.trim()
  return dsn ? dsn : null
}

type Loose = Record<string, unknown>

function isLoose(value: unknown): value is Loose {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function known(value: unknown, allowed: readonly string[], fallback = REDACTED): string {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']
const ERRORS = ['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'AbortError', 'NonError']
const EVENTS = [
  'mp-room-account-deletions', 'mp-room-effect', 'mp-api-error', 'mp-api-db-close-error',
  'mp-api-ticket-refused', 'mp-api-ticket-secret-unusable', 'mp-api-ticket-seat-check-error',
  'mp-api-ticket-claims-error', 'mp-api-room-forward-error', 'mp-api-room-create-error',
  'mp-api-room-list-error', 'mp-api-read-error', 'mp-api-room-auth-error', 'mp-api-jwk-skipped',
  'mp-room-writer-volume-exceeded', 'mp-room-writer-volume-unmeasured',
  'mp-flags-unavailable', 'mp-client-flags-unavailable', 'mp-client-flags-invalid',
]

export function scrubText(text: string): string {
  if (/^Pages request failed \(HTTP [45]\d\d\)$/.test(text)) return text
  if (text.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (isLoose(parsed)) return known(parsed.evt, EVENTS)
    } catch {
      return REDACTED
    }
  }
  return known(text, EVENTS)
}

function route(url: string): string {
  let path: string
  try {
    path = new URL(url, 'https://local.invalid').pathname
  } catch {
    return '/:unknown'
  }
  if (/^\/(?:multi|s|d)\//.test(path)) return '/' + path.split('/')[1] + '/:id'
  if (/^\/v1\/rooms\//.test(path)) return '/v1/rooms/:id' + (path.endsWith('/ws') ? '/ws' : '')
  return known(path, ['/', '/v1/probe', '/v1/whoami', '/v1/client-flags', '/v1/rooms', '/v1/rankings'], '/:unknown')
}

function httpFields(input: Loose): Loose {
  const out: Loose = {}
  if (typeof input.method === 'string') out.method = known(input.method, METHODS)
  if (typeof input.url === 'string') out.url = route(input.url)
  if (typeof input.status_code === 'number') out.status_code = input.status_code
  return out
}

export function scrubBreadcrumb<T extends object>(breadcrumb: T): T | null {
  const crumb = breadcrumb as Loose
  if (crumb.category !== 'fetch' && crumb.category !== 'xhr' && crumb.category !== 'console') return null
  const out: Loose = { category: crumb.category }
  if (typeof crumb.timestamp === 'number') out.timestamp = crumb.timestamp
  if (typeof crumb.message === 'string') out.message = scrubText(crumb.message)
  if (isLoose(crumb.data)) out.data = httpFields(crumb.data)
  return out as T
}

function numeric(input: Loose, keys: string[]): Loose {
  const out: Loose = {}
  for (const key of keys) if (typeof input[key] === 'number') out[key] = input[key]
  return out
}

// The counts of the volume alert (mp-api roomWriterVolume.ts, VolumeCounts): whole numbers under
// these keys. Anything else in the context is dropped.
const VOLUME_KEYS = [
  'rooms', 'rooms_inserted', 'rooms_unreported', 'reported_seats', 'results', 'moderations',
  'changes', 'changes_irregular', 'additions', 'name_resets',
  'limit_rooms', 'limit_unreported', 'limit_results', 'limit_moderations',
  'limit_changes', 'limit_changes_irregular', 'limit_additions', 'limit_name_resets', 'window_minutes',
]

function scrubVolume(input: Loose): Loose {
  const out: Loose = {}
  for (const key of VOLUME_KEYS) if (Number.isSafeInteger(input[key]) && (input[key] as number) >= 0) out[key] = input[key]
  return out
}

function scrubException(value: Loose): Loose {
  const out: Loose = { type: known(value.type, ERRORS, 'Error'), value: REDACTED }
  if (isLoose(value.mechanism) && typeof value.mechanism.handled === 'boolean') {
    out.mechanism = { type: known(value.mechanism.type, ['pages-middleware', 'auto.http.cloudflare', 'auto.faas.cloudflare.durable_object'], 'generic'), handled: value.mechanism.handled }
  }
  if (isLoose(value.stacktrace) && Array.isArray(value.stacktrace.frames)) {
    out.stacktrace = { frames: value.stacktrace.frames.filter(isLoose).map((frame) => ({
      filename: known(frame.filename, ['index.js', 'worker.js', '_worker.js'], 'bundle.js'),
      ...numeric(frame, ['lineno', 'colno']),
      in_app: frame.in_app === true,
    })) }
  }
  return out
}

function scrubSpan(span: Loose): Loose {
  const out = numeric(span, ['start_timestamp', 'timestamp'])
  if (typeof span.trace_id === 'string' && /^[a-f0-9]{32}$/.test(span.trace_id)) out.trace_id = span.trace_id
  for (const key of ['span_id', 'parent_span_id']) {
    const id = span[key]
    if (typeof id === 'string' && /^[a-f0-9]{16}$/.test(id)) out[key] = id
  }
  out.op = known(span.op, ['http.server', 'http.client', 'function', 'db', 'rpc', 'cron', 'queue.process'], 'other')
  if (typeof span.status === 'string') out.status = known(span.status, ['ok', 'internal_error', 'resource_exhausted', 'invalid_argument', 'not_found', 'unauthenticated', 'permission_denied'], 'unknown_error')
  if (isLoose(span.data)) out.data = numeric(span.data, ['http.response.status_code', 'http.status_code'])
  return out
}

// The SDK promotes sdkProcessingMetadata.dynamicSamplingContext into envelope
// headers after beforeSend. Only copy the fields intended for the collector.
export function scrubEvent<T extends object>(event: T, tags: Record<string, string> = {}): T {
  const e = event as Loose
  const out: Loose = { ...numeric(e, ['timestamp', 'start_timestamp']), platform: 'javascript', tags }
  if (typeof e.event_id === 'string' && /^[a-f0-9]{32}$/.test(e.event_id)) out.event_id = e.event_id
  for (const key of ['environment', 'release']) if (typeof e[key] === 'string') out[key] = e[key]
  if (e.level) out.level = known(e.level, ['fatal', 'error', 'warning', 'info', 'debug'], 'error')
  if (isLoose(e.request)) out.request = httpFields(e.request)
  if (typeof e.message === 'string') out.message = scrubText(e.message)
  if (isLoose(e.logentry)) out.logentry = { message: REDACTED }
  if (e.type === 'transaction') out.type = 'transaction'
  if (typeof e.transaction === 'string') {
    out.transaction = e.transaction === 'Pages request' ? e.transaction : 'Worker request'
    if (isLoose(out.request) && out.request.url) out.transaction = out.request.url
  }
  if (isLoose(e.exception) && Array.isArray(e.exception.values)) {
    out.exception = { values: e.exception.values.filter(isLoose).map(scrubException) }
  }
  if (Array.isArray(e.breadcrumbs)) out.breadcrumbs = e.breadcrumbs.filter(isLoose).map(scrubBreadcrumb).filter(Boolean)
  if (isLoose(e.contexts)) {
    const contexts: Loose = {}
    if (isLoose(e.contexts.trace)) contexts.trace = scrubSpan(e.contexts.trace)
    if (e.message === 'mp-room-writer-volume-exceeded' && isLoose(e.contexts.writer_volume)) {
      contexts.writer_volume = scrubVolume(e.contexts.writer_volume)
    }
    if (Object.keys(contexts).length > 0) out.contexts = contexts
  }
  if (Array.isArray(e.spans)) out.spans = e.spans.filter(isLoose).map(scrubSpan)
  return out as T
}

export function scrubLog<T extends object>(log: T, attributes: Record<string, string> = {}): T | null {
  const l = log as Loose
  if (l.level !== 'warn' && l.level !== 'error') return null
  const message = typeof l.message === 'string' ? scrubText(l.message) : REDACTED
  return { level: l.level, message, attributes } as T
}

function str(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

/** What makes two error events the same one, for the dedupe. */
export function eventFingerprint(event: object): string {
  const e = event as Loose
  if (Array.isArray(e.fingerprint) && e.fingerprint.length > 0) return e.fingerprint.join('|')
  const exception = isLoose(e.exception) && Array.isArray(e.exception.values) ? (e.exception.values as unknown[]) : []
  const last = exception[exception.length - 1]
  if (isLoose(last)) {
    const frames = isLoose(last.stacktrace) && Array.isArray(last.stacktrace.frames) ? (last.stacktrace.frames as unknown[]) : []
    const top = frames[frames.length - 1]
    const where = isLoose(top) ? `${str(top.filename)}:${str(top.function)}:${str(top.lineno)}` : ''
    return `${str(last.type)}|${scrubText(str(last.value))}|${where}`
  }
  const message = typeof e.message === 'string' ? e.message : isLoose(e.logentry) ? str(e.logentry.message) : ''
  return `message|${scrubText(message)}`
}

/**
 * The per-isolate ceiling on top of the rate limit of the key in Sentry: at most `perMinute`
 * sends in any fixed minute, and one per fingerprint per DEDUPE_WINDOW_MS.
 */
export class SendBudget {
  readonly #perMinute: number
  readonly #clock: () => number
  #minute = -1
  #sent = 0
  readonly #seen = new Map<string, number>()

  constructor(perMinute: number, clock: () => number = () => Date.now()) {
    this.#perMinute = perMinute
    this.#clock = clock
  }

  admit(fingerprint: string | null = null): boolean {
    const now = this.#clock()
    const minute = Math.floor(now / 60_000)
    if (minute !== this.#minute) {
      this.#minute = minute
      this.#sent = 0
    }
    if (fingerprint != null) {
      const last = this.#seen.get(fingerprint)
      if (last != null && now - last < DEDUPE_WINDOW_MS) return false
    }
    if (this.#sent >= this.#perMinute) return false
    this.#sent += 1
    if (fingerprint != null) {
      this.#seen.set(fingerprint, now)
      // A long-lived isolate must not keep every fingerprint it ever saw.
      if (this.#seen.size > 256) {
        for (const [key, at] of this.#seen) if (now - at >= DEDUPE_WINDOW_MS) this.#seen.delete(key)
      }
    }
    return true
  }
}
