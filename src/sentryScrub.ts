// What leaves the browser for Sentry. Only type imports from the SDK, so the tests read these
// functions without loading @sentry/browser. Nothing about the player may go out: no
// account, no e-mail, no token, no query string, no id that could be joined back to a person.
import type { Breadcrumb, BrowserOptions, ErrorEvent, Log, StackFrame } from '@sentry/browser'
import { maskPath } from './telemetryPath'

export type StreamedSpanJSON = Parameters<NonNullable<BrowserOptions['beforeSendSpan']>>[0]

export const REDACTED = '[redacted]'

// URL_IN_TEXT, EMAIL, JWT and LONG_OPAQUE also match a run that is not what they look for, and their
// callbacks keep it as it is. A run that fails to match is read again from each of its words, which
// takes seconds on a long text.
// A relative request can start with a path, a query or a fragment. The group is a run with no slash.
const URL_IN_TEXT = /(?:\/|\b[\w.%-]+(?=\/)|(?:^|[\s"'(<`])[\w.%~-]*(?=[?#]\S))[^\s"'<>`]+|\b([\w.%-]+)/g
const EMAIL = /[A-Z0-9._%+-]+(@[A-Z0-9.-]+\.[A-Z]{2,})?/gi
const BEARER = /\bBearer\s+[^\s"',;]+/gi
const JWT = /\beyJ[A-Za-z0-9_-]{5,}((?:\.[A-Za-z0-9_-]*){1,2})?/g
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
// A secret passed as name=value or "name": "value" (Supabase, Stripe and OAuth names among them).
const SECRET_PAIR = /\b(access_token|refresh_token|id_token|token|apikey|api_key|secret|password|authorization|signature)(["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi
// Provider keys that look like words: Stripe (sk_/pk_/rk_/whsec_), PostHog (phc_/phx_), GitHub.
const PREFIXED_KEY = /\b(?:sk|pk|rk|whsec|phc|phx|ghp|gho|sbp)_[A-Za-z0-9_-]{8,}/g
// Long opaque strings: hex digests, base64 tokens, session ids. Only with a letter and a digit.
const LONG_OPAQUE = /\b[A-Za-z0-9_-]{32,}\b/g
// Account ids and card numbers (6 or more digits in a row), CPFs and phone numbers.
const LONG_NUMBER = /\b\d{6,}\b|\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\+\d[\d\s()-]{7,}\d/g

function stripQueryAndFragment(url: string): string {
  const cut = url.search(/[?#]/)
  return cut === -1 ? url : url.slice(0, cut)
}

// A slash as JSON writes it (`\/`), with more backslashes for each JSON string around it.
const JSON_SLASH = /\\{1,8}\//g
// A slash as an encoded URL writes it (`%2F`, `%252F`).
const ENCODED_SLASH = /%(?:25)*2F/gi
// An opaque string after an encoded slash. The `2F` counts for its length and as its digit.
const OPAQUE_AFTER_ENCODED_SLASH = /%(?=[\w-]{32})(?:25)*2F[\w-]+/gi

function plainJsonSlashes(text: string): string {
  return text.replace(JSON_SLASH, '/')
}

function redactEmails(text: string): string {
  return text.replace(EMAIL, (run, domain?: string) => (domain ? REDACTED : run))
}

// An encoded slash may be part of an e-mail or of an opaque string, so those go first.
function plainSlashes(text: string): string {
  return plainJsonSlashes(redactEmails(text).replace(OPAQUE_AFTER_ENCODED_SLASH, `/${REDACTED}`).replace(ENCODED_SLASH, '/'))
}

// The longest route that maskPath reads: /v1/rooms/public/<code>.
const ROUTE_SEGMENTS = 4

// The path of a location may start after a host or any other segment, with or without a scheme:
// "//host/multi/<code>", "/host/a/b/multi/<code>". So the mask runs from each slash, over one route
// at a time to stay linear on a long text. Each route is read from the original segments: in
// "/s/multi/<code>", masking `multi` as the code of `/s/` must not hide the route it starts.
function maskLocation(location: string): string {
  const segments = location.replace(/([^:/])\/{2,}/g, '$1/').split('/')
  const out = [...segments]
  for (let i = 1; i < segments.length; i++) {
    const route = segments.slice(i, i + ROUTE_SEGMENTS)
    const masked = maskPath('/' + route.join('/')).split('/')
    for (let j = 0; j < route.length; j++) {
      if (out[i + j] === segments[i + j]) out[i + j] = masked[j + 1]
    }
  }
  return out.join('/')
}

export function scrubText(text: string): string {
  return plainSlashes(text)
    .replace(URL_IN_TEXT, (url, word?: string) => {
      if (word) return word
      const path = stripQueryAndFragment(url)
      return path.startsWith('/') ? maskLocation(path) : maskLocation('/' + path).slice(1)
    })
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(JWT, (run, payload?: string) => (payload ? REDACTED : run))
    .replace(SECRET_PAIR, (_, name: string, separator: string) => `${name}${separator}${REDACTED}`)
    .replace(PREFIXED_KEY, REDACTED)
    .replace(UUID, REDACTED)
    .replace(LONG_OPAQUE, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) ? REDACTED : run))
    .replace(LONG_NUMBER, REDACTED)
}

// A URL as Sentry may keep it: no query string, no fragment, ids in the path redacted.
export function scrubUrl(url: string): string {
  return scrubText(stripQueryAndFragment(url))
}

// Only the path of a URL, for breadcrumbs. A relative URL is read against a placeholder origin.
function urlPath(url: unknown): string {
  if (typeof url !== 'string' || !url) return ''
  try {
    return scrubText(new URL(plainJsonSlashes(url), 'https://placeholder.invalid').pathname)
  } catch {
    return scrubText(stripQueryAndFragment(url))
  }
}

const MAX_DEPTH = 6
const PRIVATE_FIELD = /^(email|cookies?|headers?|authorization|password|token|ip_address)$|(?:^|[._-])(?:account|user|player|profile|member|customer)(?:[._-]?id)?$/i

const DROPPED_ATTRIBUTE = /^(?:(?:url|http)\.(?:query|fragment)|user\..*|client\.address|sentry\.message\.parameter\..*)$/i
const URL_ATTRIBUTE = /^(?:url(?:\.(?:full|path|original))?|http\.(?:url|target)|request\.url)$/i

function scrubValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value)
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return REDACTED
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1))
  return scrubFields(value, depth + 1)
}

function scrubFields(fields: object = {}, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (DROPPED_ATTRIBUTE.test(key)) continue
    if (PRIVATE_FIELD.test(key)) {
      out[key] = REDACTED
      continue
    }
    out[key] = URL_ATTRIBUTE.test(key) && typeof value === 'string' ? scrubUrl(value) : scrubValue(value, depth)
  }
  return out
}

const NAVIGATION = 'navigation'
const NETWORK = new Set(['fetch', 'xhr'])

// Navigation keeps the two paths; a network request only when it failed (no status or >= 400),
// with its method, path and status. Console, clicks, inputs and everything else are dropped.
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  const { category, data, timestamp, level } = breadcrumb
  if (category === NAVIGATION) {
    return { category, timestamp, data: { from: urlPath(data?.from), to: urlPath(data?.to) } }
  }
  if (category && NETWORK.has(category)) {
    const status = typeof data?.status_code === 'number' ? data.status_code : undefined
    if (status !== undefined && status < 400) return null
    const method = typeof data?.method === 'string' ? data.method.toUpperCase().slice(0, 10) : undefined
    return {
      category,
      timestamp,
      level: level ?? 'error',
      type: 'http',
      data: { method, url: urlPath(data?.url), status_code: status },
    }
  }
  return null
}

function scrubFrames(frames: StackFrame[] | undefined): StackFrame[] | undefined {
  return frames?.map((frame) => {
    const rest = { ...frame }
    delete rest.vars
    delete rest.pre_context
    delete rest.context_line
    delete rest.post_context
    return {
      ...rest,
      ...(rest.filename !== undefined && { filename: scrubUrl(rest.filename) }),
      ...(rest.abs_path !== undefined && { abs_path: scrubUrl(rest.abs_path) }),
    }
  })
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const out: ErrorEvent = { ...event }
  delete out.user
  delete out.server_name
  if (out.request) {
    out.request = out.request.url ? { url: scrubUrl(out.request.url) } : {}
  }
  if (out.message) out.message = scrubText(out.message)
  if (out.logentry) {
    out.logentry = {
      ...(out.logentry.message !== undefined && { message: scrubText(out.logentry.message) }),
      ...(out.logentry.params && { params: out.logentry.params.map((param) => scrubValue(param)) }),
    }
  }
  if (out.transaction) out.transaction = scrubUrl(out.transaction)
  if (out.exception?.values) {
    out.exception = {
      ...out.exception,
      values: out.exception.values.map((exception) => ({
        ...exception,
        ...(exception.value !== undefined && { value: scrubText(exception.value) }),
        ...(exception.stacktrace && { stacktrace: { ...exception.stacktrace, frames: scrubFrames(exception.stacktrace.frames) } }),
      })),
    }
  }
  if (out.breadcrumbs) {
    out.breadcrumbs = out.breadcrumbs
      .map(scrubBreadcrumb)
      .filter((breadcrumb): breadcrumb is Breadcrumb => breadcrumb !== null)
  }
  if (out.extra) out.extra = scrubValue(out.extra) as ErrorEvent['extra']
  if (out.tags) out.tags = scrubValue(out.tags) as ErrorEvent['tags']
  if (out.contexts) {
    const { trace, ...contexts } = out.contexts
    delete contexts.user
    out.contexts = scrubValue(contexts) as NonNullable<ErrorEvent['contexts']>
    if (trace) out.contexts.trace = { trace_id: trace.trace_id, span_id: trace.span_id }
  }
  return out
}

const LOG_LEVELS = new Set<Log['level']>(['warn', 'error'])

export function scrubLog(log: Log): Log | null {
  if (!LOG_LEVELS.has(log.level)) return null
  return { ...log, message: scrubText(String(log.message)), attributes: scrubFields(log.attributes) }
}

// The only attributes a span may carry; any other is dropped, also one that a new SDK version adds.
// Never list what describes an element of the page (`browser.web_vital.inp.target`, `.lcp.element`,
// `.lcp.id`, `.lcp.url`, `.cls.source.N`, `ui.*`, `browser.script.invoker`): the SDK builds it from
// aria-label, title, alt and name, which hold room codes and player names.
const SPAN_ATTRIBUTES = new Set([
  'sentry.op',
  'sentry.origin',
  'sentry.kind',
  'sentry.source',
  'sentry.exclusive_time',
  'sentry.trace_lifecycle',
  'sentry.transaction',
  'sentry.segment.id',
  'sentry.segment.name',
  'sentry.segment.name.source',
  'sentry.pageload.span_id',
  'sentry.link.type',
  'sentry.idle_span_finish_reason',
  'sentry.cancellation_reason',
  'sentry.release',
  'sentry.environment',
  'sentry.sdk.name',
  'sentry.sdk.version',
  'url.full',
  'url.path',
  'url.domain',
  'url.scheme',
  'server.address',
  'http.request.method',
  'http.request.same_origin',
  'http.request.time_to_first_byte',
  'http.response.status_code',
  'http.response.size',
  'http.response.body.size',
  'http.response.body.decoded_size',
  'resource.render_blocking_status',
  'network.protocol.name',
  'network.protocol.version',
  'network.connection.effective_type',
  'browser.navigation.type',
  'browser.paint.type',
  'browser.script.invoker_type',
  'browser.script.source_char_position',
  'code.file.path',
  'code.function.name',
  'browser.web_vital.fp.value',
  'browser.web_vital.fcp.value',
  'browser.web_vital.ttfb.value',
  'browser.web_vital.ttfb.request_time',
  'browser.web_vital.cls.value',
  'browser.web_vital.inp.value',
  'browser.web_vital.inp.interaction_type',
  'browser.web_vital.inp.input_delay',
  'browser.web_vital.inp.processing_duration',
  'browser.web_vital.inp.presentation_delay',
  'browser.web_vital.lcp.value',
  'browser.web_vital.lcp.load_time',
  'browser.web_vital.lcp.render_time',
  'browser.web_vital.lcp.size',
  'browser.web_vital.lcp.resource_load_delay',
  'browser.web_vital.lcp.resource_load_duration',
  'browser.web_vital.lcp.element_render_delay',
])

function scrubSpanAttributes(attributes: object = {}): Record<string, unknown> {
  return scrubFields(Object.fromEntries(Object.entries(attributes).filter(([key]) => SPAN_ATTRIBUTES.has(key))))
}

export function scrubSpan(span: StreamedSpanJSON): StreamedSpanJSON {
  return {
    ...span,
    name: scrubText(span.name),
    attributes: scrubSpanAttributes(span.attributes),
    ...(span.links && { links: span.links.map((link) => ({
      ...link,
      ...(link.attributes && { attributes: scrubSpanAttributes(link.attributes) }),
    })) }),
  }
}

// At most `max` error events per page load, and each distinct error once.
export function createEventGate(max = 20): (event: ErrorEvent) => boolean {
  const seen = new Set<string>()
  return (event) => {
    if (seen.size >= max) return false
    const key = eventFingerprint(event)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }
}

function eventFingerprint(event: ErrorEvent): string {
  if (event.fingerprint?.length) return event.fingerprint.join('|')
  const exception = event.exception?.values?.at(-1)
  if (!exception) return `message:${event.message ?? event.logentry?.message ?? ''}`
  const frame = exception.stacktrace?.frames?.at(-1)
  const where = frame ? `${frame.filename ?? ''}:${frame.function ?? ''}:${frame.lineno ?? ''}:${frame.colno ?? ''}` : ''
  return `${exception.type ?? ''}:${exception.value ?? ''}@${where}`
}

export function createLogGate(max = 50): () => boolean {
  let sent = 0
  return () => sent++ < max
}
