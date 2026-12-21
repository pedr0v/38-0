// What our own Sentry events may carry, for the Workers (mp-api, mp-rooms) and the Pages Functions.
// No SDK import: the Pages middleware reads this module without loading @sentry/cloudflare.
//
// An event keeps its exception types, stack frames (no local variables), error codes, the HTTP
// method and the path of the request with every id taken out. It loses the user, the headers, the
// cookies, the query string, the body and the address, and every e-mail, token, room ticket,
// account id and room code in its text becomes REDACTED.

export const REDACTED = '[redacted]'

/** Default share of traced requests in the Workers: the rooms see a lot of traffic. */
export const DEFAULT_TRACES_SAMPLE_RATE = 0.02
/** Hard ceiling of the traced share, whatever SENTRY_TRACES_SAMPLE_RATE says. */
export const MAX_TRACES_SAMPLE_RATE = 0.1

/** Errors one isolate (or Durable Object) sends per minute at most. */
export const ERRORS_PER_MINUTE = 30
/** Log lines one isolate sends per minute at most. */
export const LOGS_PER_MINUTE = 60
/** Within this window an event of the same fingerprint is sent once. */
export const DEDUPE_WINDOW_MS = 60_000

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

// Order matters: a JWT or a ticket is redacted whole before the generic long-token rule sees its parts.
const TEXT_RULES: readonly [RegExp, string][] = [
  [/\b(Bearer|Basic)\s+[^\s"',;]+/gi, `$1 ${REDACTED}`],
  [/\beyJ[\w-]*\.[\w-]+\.[\w-]*/g, REDACTED],
  // Room tickets: v<n>.<payload>.<mac> (mpCore/roomTicket.ts).
  [/\bv\d+\.[\w-]{8,}\.[\w-]{8,}/g, REDACTED],
  [/[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g, REDACTED],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, REDACTED],
  // The query string of any URL: tokens and ids ride there.
  [/(https?:\/\/[^\s?#"']*)\?[^\s#"']*/g, '$1'],
  // The id segment of a room, share-link or challenge path.
  [/\/(rooms|s|d)\/(?!\[redacted\])[^/?#\s"']+/g, `/$1/${REDACTED}`],
  // Keys, secrets, hashes and other opaque tokens.
  [/\b[\w-]{32,}\b/g, REDACTED],
  [/\b[0-9a-f]{16,}\b/gi, REDACTED],
  // Room codes (4 to 8 of A-Z0-9, mpCore/roomTicket.ts): with a digit, or the 7 letters of a DO room.
  [/\b(?=[A-Z0-9]{4,8}\b)(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{4,8}\b/g, REDACTED],
  [/\b[A-Z0-9]{7}\b/g, REDACTED],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, REDACTED],
  [/(?:[a-f0-9]{0,4}:){2,7}[a-f0-9]{0,4}/gi, REDACTED],
]

export function scrubText(text: string): string {
  let out = text
  for (const [pattern, replacement] of TEXT_RULES) out = out.replace(pattern, replacement)
  return out
}

// A value under one of these keys is dropped whole, whatever it looks like.
const SECRET_KEY = /authori[sz]ation|cookie|token|ticket|secret|passw|email|e-mail|dsn|signature|api[-_]?key|^key$|^code$|room[-_]?code|user[-_]?id|account[-_]?id|^ip$|ip[-_]?address|cf-connecting-ip|x-forwarded-for|^body$|^data$|^payload$|^frame$|header|^user$|websocket|query_string/i

const MAX_DEPTH = 6

/** A deep copy of `value` with every string scrubbed and every secret key redacted. */
export function scrubValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value)
  if (value == null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return REDACTED
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY.test(key) ? REDACTED : scrubValue(item, depth + 1)
  }
  return out
}

/** The URL with its query, fragment and ids taken out. */
export function scrubUrl(url: string): string {
  const cut = url.split(/[?#]/, 1)[0] ?? ''
  return scrubText(cut)
}

type Loose = Record<string, unknown>

function isLoose(value: unknown): value is Loose {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function scrubRequest(request: unknown): Loose | undefined {
  if (!isLoose(request)) return undefined
  const out: Loose = {}
  if (typeof request.method === 'string') out.method = request.method
  if (typeof request.url === 'string') out.url = scrubUrl(request.url)
  return out
}

function scrubFrames(stacktrace: unknown): void {
  if (!isLoose(stacktrace) || !Array.isArray(stacktrace.frames)) return
  for (const frame of stacktrace.frames as unknown[]) {
    if (!isLoose(frame)) continue
    delete frame.vars
    if (typeof frame.filename === 'string') frame.filename = scrubUrl(frame.filename)
    if (typeof frame.function === 'string') frame.function = scrubText(frame.function)
    if (typeof frame.abs_path === 'string') frame.abs_path = scrubUrl(frame.abs_path)
  }
}

/** A breadcrumb as it may be sent, or null to drop it (a WebSocket frame never is). */
export function scrubBreadcrumb<T extends object>(breadcrumb: T): T | null {
  const crumb = breadcrumb as Loose
  if (typeof crumb.category === 'string' && /websocket/i.test(crumb.category)) return null
  const out: Loose = { ...crumb }
  if (typeof out.message === 'string') out.message = scrubText(out.message)
  if (out.data !== undefined) {
    const data = isLoose(out.data) ? { ...out.data } : {}
    // fetch and xhr breadcrumbs: keep where the call went (without its query) and how it ended.
    const kept: Loose = {}
    if (typeof data.url === 'string') kept.url = scrubUrl(data.url)
    if (typeof data.method === 'string') kept.method = data.method
    if (typeof data.status_code === 'number') kept.status_code = data.status_code
    // console breadcrumbs: the arguments, scrubbed.
    if (Array.isArray(data.arguments)) kept.arguments = scrubValue(data.arguments)
    if (typeof data.logger === 'string') kept.logger = data.logger
    out.data = kept
  }
  return out as T
}

/**
 * The event as it may be sent: errors and transactions alike. Mutates and returns the event,
 * as the SDK hooks expect, after copying what it rewrites.
 */
export function scrubEvent<T extends object>(event: T, tags: Record<string, string> = {}): T {
  const e = event as Loose
  delete e.user
  delete e.server_name
  if (e.request !== undefined) e.request = scrubRequest(e.request)
  if (typeof e.message === 'string') e.message = scrubText(e.message)
  if (isLoose(e.logentry)) {
    e.logentry = {
      ...(typeof e.logentry.message === 'string' ? { message: scrubText(e.logentry.message) } : {}),
      ...(Array.isArray(e.logentry.params) ? { params: scrubValue(e.logentry.params) } : {}),
    }
  }
  if (typeof e.transaction === 'string') e.transaction = scrubText(e.transaction)
  const exception = isLoose(e.exception) ? e.exception : null
  if (exception && Array.isArray(exception.values)) {
    for (const value of exception.values as unknown[]) {
      if (!isLoose(value)) continue
      if (typeof value.type === 'string') value.type = scrubText(value.type)
      if (typeof value.value === 'string') value.value = scrubText(value.value)
      scrubFrames(value.stacktrace)
    }
  }
  if (Array.isArray(e.threads)) {
    for (const thread of e.threads as unknown[]) if (isLoose(thread)) scrubFrames(thread.stacktrace)
  }
  if (Array.isArray(e.breadcrumbs)) {
    e.breadcrumbs = (e.breadcrumbs as object[]).map((crumb) => scrubBreadcrumb(crumb)).filter((crumb) => crumb !== null)
  }
  if (e.extra !== undefined) e.extra = scrubValue(e.extra)
  if (e.contexts !== undefined) e.contexts = scrubContexts(e.contexts)
  if (Array.isArray(e.spans)) {
    for (const span of e.spans as unknown[]) {
      if (!isLoose(span)) continue
      if (typeof span.description === 'string') span.description = scrubText(span.description)
      if (span.data !== undefined) span.data = scrubSpanData(span.data)
    }
  }
  e.tags = { ...(scrubValue(e.tags ?? {}) as Loose), ...tags }
  return event
}

// The trace context keeps its ids (they are Sentry's, not ours) and loses the request data.
function scrubContexts(contexts: unknown): unknown {
  if (!isLoose(contexts)) return contexts
  const out: Loose = {}
  for (const [name, context] of Object.entries(contexts)) {
    if (name === 'trace' && isLoose(context)) {
      const trace: Loose = { ...context }
      if (trace.data !== undefined) trace.data = scrubSpanData(trace.data)
      out[name] = trace
    } else {
      out[name] = scrubValue(context)
    }
  }
  return out
}

// Span attributes: the URL ones lose their query and ids, headers and bodies go.
function scrubSpanData(data: unknown): unknown {
  if (!isLoose(data)) return data
  const out: Loose = {}
  for (const [key, value] of Object.entries(data)) {
    if (/header|cookie|query|body|client\.address|user/i.test(key)) continue
    out[key] = typeof value === 'string' && /url|target|route|path/i.test(key) ? scrubUrl(value) : scrubValue(value)
  }
  return out
}

/** A log line as it may be sent, or null: only warn and error go. */
export function scrubLog<T extends object>(log: T, attributes: Record<string, string> = {}): T | null {
  const l = log as Loose
  if (l.level !== 'warn' && l.level !== 'error') return null
  const out: Loose = { ...l }
  if (typeof out.message === 'string') out.message = scrubText(out.message)
  const own: Loose = {}
  for (const [key, value] of Object.entries(isLoose(out.attributes) ? out.attributes : {})) {
    // A release may be a commit hash. Other SDK fields can contain console arguments.
    own[key] = key === 'sentry.release' ? value : SECRET_KEY.test(key) ? REDACTED : scrubValue(value)
  }
  out.attributes = { ...own, ...attributes }
  return out as T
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
