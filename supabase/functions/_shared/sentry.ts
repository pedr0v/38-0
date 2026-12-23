// Error reporting of the Edge Functions to Sentry.
//
// Every function serves its requests through `withSentry('<name>', handler)`. With no SENTRY_DSN in
// the environment the wrapper only calls the handler: the SDK is never loaded. With one, the SDK is
// loaded and initialised once per isolate, on the first request.
//
// One isolate serves many requests at the same time, so the default integrations stay off (their
// breadcrumbs and context would be shared by every request) and each request runs in its own
// isolation scope. Events, logs and spans go through the scrubbers below before they leave: the
// reason a request failed reaches Sentry, the player and the payment never do (AGENTS.md rule 5).
import type * as SentryDeno from 'npm:@sentry/deno@10.78.2'
import { keepAlive } from './background.ts'
import { errorName } from './errorLabel.ts'

type Sdk = typeof SentryDeno
type SentryEvent = SentryDeno.Event
type ErrorEvent = SentryDeno.ErrorEvent
type Breadcrumb = SentryDeno.Breadcrumb
type Log = SentryDeno.Log

/** A Deno.serve handler. `info` is passed through untouched; no function of this repository reads it. */
export type EdgeHandler = (request: Request, info?: unknown) => Response | Promise<Response>

interface EnvReader {
  get(name: string): string | undefined
}

export const REDACTED = '[redacted]'
const DEFAULT_ENVIRONMENT = 'production'
export const DEFAULT_TRACES_SAMPLE_RATE = 0.05
const MAX_TRACES_SAMPLE_RATE = 0.2
export const FLUSH_TIMEOUT_MS = 2_000
export const MAX_ERROR_EVENTS_PER_MINUTE = 30
export const MAX_LOGS_PER_MINUTE = 60
const MINUTE_MS = 60_000
const LOG_LEVELS = new Set(['warn', 'error', 'fatal'])

export interface SentryConfig {
  dsn: string
  release?: string
  environment: string
  tracesSampleRate: number
}

/** The Sentry settings of the environment, or null when there is no SENTRY_DSN (Sentry stays off). */
export function readSentryConfig(env: EnvReader | undefined): SentryConfig | null {
  const read = (name: string) => {
    const value = env?.get(name)?.trim()
    return value ? value : undefined
  }
  const dsn = read('SENTRY_DSN')
  if (!dsn) return null
  return {
    dsn,
    release: read('SENTRY_RELEASE'),
    environment: read('SENTRY_ENVIRONMENT') ?? DEFAULT_ENVIRONMENT,
    tracesSampleRate: tracesSampleRate(read('SENTRY_TRACES_SAMPLE_RATE')),
  }
}

/** The traces sample rate asked for, never above MAX_TRACES_SAMPLE_RATE; the default when unreadable. */
function tracesSampleRate(raw: string | undefined): number {
  const value = raw === undefined ? Number.NaN : Number(raw)
  if (!Number.isFinite(value) || value < 0) return DEFAULT_TRACES_SAMPLE_RATE
  return Math.min(value, MAX_TRACES_SAMPLE_RATE)
}

// Order matters: a JWT or an email is replaced whole before the digit and token rules see its parts.
const TEXT_RULES: RegExp[] = [
  /\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, // JWT
  /\b(?:Bearer|Basic)\s+[^\s"',;]+/gi,
  /[\w.%+-]+(?:@|%40)[\w-]+(?:\.[\w-]+)+/g, // email
  /(?<![\w+-])[\w+-]+\.AO-[\w+=-]+/g, // Google Play purchase token
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, // UUID (account, room, payment)
  /\$aact_[\w$.-]+/g, // Asaas API key
  // Provider ids and keys: cus_…, sub_…, pi_…, evt_…, whsec_…, sk_live_…, pay_…, bill_…, pix_char_….
  /\b[a-z][a-z0-9]{0,9}(?:_[a-z0-9]+)*_(?=[a-z0-9]*\d)[a-z0-9]{6,}\b/gi,
  /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, // CNPJ
  /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, // CPF
  /\b(?:\d[ -]?){12,18}\d\b/g, // card number
  /(?<![\w+])(?:\+\d{1,3}[\s.-]?)?\(?\d{2,3}\)?[\s.-]?9?\d{4}[\s.-]?\d{4}(?![\w])/g, // phone
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/g, // IPv4
  /\b\d{8,}\b/g, // other long numbers: store transaction ids, Discord ids, order numbers
]

// Tokens with no known shape: long runs of letters and digits mixed (API keys, purchase tokens).
const LONG_TOKEN = /[A-Za-z0-9_+=-]{24,}/g

function stripUrlSuffix(word: string): string {
  const start = word.search(/[?#]/)
  if (start < 1) return word
  const path = word.slice(0, start)
  const suffix = word.slice(start)
  // Keep diagnostic text such as Error#42 and order?.id.
  if (!/[/.]/.test(path) && (suffix.startsWith('?.') || /^#\d+$/.test(suffix))) return word
  return path + (suffix.match(/[),.;\]}]+$/)?.[0] ?? '')
}

/** `text` with every email, token, id, document, card, phone and IP address replaced by REDACTED. */
export function scrubText(text: string): string {
  let out = text.replace(/[^\s"'<>]+/g, stripUrlSuffix)
  for (const rule of TEXT_RULES) out = out.replace(rule, REDACTED)
  return out.replace(LONG_TOKEN, (token) => (/\d/.test(token) && /[A-Za-z]/.test(token) ? REDACTED : token))
}

// Keys whose value is never sent, whatever it holds: credentials, request and webhook bodies, and
// what identifies a player or a payer.
const SENSITIVE_KEY =
  /authorization|cookie|api[-_]?key|token|secret|password|passwd|signature|session|^body$|payload|^data$|email|cpf|cnpj|document|phone|card|^ip$|ip_address|remote_?addr|user|customer|payer|account|tax/i
const MAX_DEPTH = 6

/** A copy of `value` with every string scrubbed and every sensitive key replaced by REDACTED. */
function scrubValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value)
  if (typeof value === 'number') return Number.isInteger(value) && Math.abs(value) >= 1e7 ? REDACTED : value
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return REDACTED
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? REDACTED : scrubValue(item, depth + 1)
  }
  return out
}

function scrubOptional<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : (scrubValue(value) as T)
}

/** The URL without its query string and fragment, its path scrubbed. */
function scrubUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  const parsed = URL.parse(url)
  const path = parsed && parsed.origin !== 'null' ? `${parsed.origin}${parsed.pathname}` : url.split(/[?#]/)[0]
  return scrubText(path)
}

function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb {
  return {
    ...crumb,
    message: crumb.message === undefined ? undefined : scrubText(crumb.message),
    data: scrubOptional(crumb.data),
  }
}

/**
 * The event as Sentry may receive it: no user, IP, headers, cookies, query string or request body,
 * and every message, exception value, breadcrumb, tag, extra and context scrubbed. The trace context
 * keeps its ids so the event stays linked to its trace.
 */
export function scrubEvent<T extends SentryEvent>(event: T): T {
  const out: T = { ...event }
  delete out.user
  delete out.server_name
  if (out.request) out.request = { method: out.request.method, url: scrubUrl(out.request.url) }
  if (typeof out.message === 'string') out.message = scrubText(out.message)
  if (out.logentry) {
    out.logentry = {
      message: out.logentry.message === undefined ? undefined : scrubText(out.logentry.message),
      params: scrubOptional(out.logentry.params),
    }
  }
  if (out.exception?.values) {
    out.exception = {
      ...out.exception,
      values: out.exception.values.map((value) => ({
        ...value,
        value: value.value === undefined ? undefined : scrubText(value.value),
        stacktrace: value.stacktrace && {
          ...value.stacktrace,
          frames: value.stacktrace.frames?.map((frame) => {
            const copy = { ...frame }
            if (copy.filename) copy.filename = scrubUrl(copy.filename)
            if (copy.abs_path) copy.abs_path = scrubUrl(copy.abs_path)
            delete copy.vars
            return copy
          }),
        },
      })),
    }
  }
  if (out.breadcrumbs) out.breadcrumbs = out.breadcrumbs.map(scrubBreadcrumb)
  out.extra = scrubOptional(out.extra)
  out.tags = scrubOptional(out.tags)
  if (typeof out.transaction === 'string') out.transaction = scrubText(out.transaction)
  if (out.contexts) {
    const { trace, ...rest } = out.contexts
    out.contexts = {
      ...(scrubValue(rest) as typeof rest),
      ...(trace ? { trace: { ...trace, data: scrubOptional(trace.data) } } : {}),
    }
  }
  if (out.spans) {
    out.spans = out.spans.map((span) => ({
      ...span,
      description: span.description === undefined ? undefined : scrubText(span.description),
      data: scrubValue(span.data) as typeof span.data,
    }))
  }
  return out
}

/** The log as Sentry may receive it, or null for a level below warn. */
export function scrubLog(log: Log): Log | null {
  if (!LOG_LEVELS.has(log.level)) return null
  const message = typeof log.message === 'string' ? log.message : String(log.message)
  return { ...log, message: scrubText(message), attributes: scrubOptional(log.attributes) }
}

/** What makes two events the same problem: the explicit fingerprint, or the error and the function. */
function eventFingerprint(event: ErrorEvent): string {
  if (event.fingerprint?.length) return event.fingerprint.join('|')
  const exception = event.exception?.values?.at(-1)
  return [event.tags?.function ?? '', exception?.type ?? '', exception?.value ?? event.message ?? ''].join('|')
}

export interface Budget {
  admit(fingerprint?: string): boolean
}

/**
 * At most `limit` items a minute, each fingerprint once a minute. Sentry also rate-limits the key;
 * this keeps one isolate stuck in a loop from spending the quota of the whole project.
 */
export function createBudget(limit: number, now: () => number = Date.now): Budget {
  let windowStart = Number.NEGATIVE_INFINITY
  let used = 0
  const seen = new Set<string>()
  return {
    admit(fingerprint?: string): boolean {
      const time = now()
      if (time - windowStart >= MINUTE_MS) {
        windowStart = time
        used = 0
        seen.clear()
      }
      if (fingerprint !== undefined && seen.has(fingerprint)) return false
      if (used >= limit) return false
      used += 1
      if (fingerprint !== undefined) seen.add(fingerprint)
      return true
    },
  }
}

const failureCategories = new WeakMap<Response, string>()

/**
 * `response`, a 5xx, reported as a problem of its own instead of with every other answer of that
 * status. `category` is a fixed code: never put a value of the request or of a provider in it.
 */
export function withFailureCategory(response: Response, category: string): Response {
  failureCategories.set(response, category)
  return response
}

export interface EdgeSentryDeps {
  env: () => EnvReader | undefined
  loadSdk: () => Promise<Sdk>
  now?: () => number
}

/** The Sentry of one isolate. `withSentry` below uses the one of the real runtime. */
export function createEdgeSentry({ env, loadSdk, now = Date.now }: EdgeSentryDeps) {
  let ready: Promise<Sdk | null> | undefined

  function start(config: SentryConfig): Promise<Sdk | null> {
    const errors = createBudget(MAX_ERROR_EVENTS_PER_MINUTE, now)
    const logs = createBudget(MAX_LOGS_PER_MINUTE, now)
    return loadSdk().then(
      (sdk) => {
        try {
          init(sdk, config, errors, logs)
        } catch (error) {
          console.warn('[sentry] SDK did not start', errorName(error))
          return null
        }
        return sdk
      },
      (error: unknown) => {
        // Reporting is off for this isolate; the functions answer as they always did.
        console.warn('[sentry] SDK did not load', errorName(error))
        return null
      },
    )
  }

  function init(sdk: Sdk, config: SentryConfig, errors: Budget, logs: Budget) {
    sdk.init({
      dsn: config.dsn,
      release: config.release,
      environment: config.environment,
      sendDefaultPii: false,
      defaultIntegrations: false,
      // DenoServe is here only for the per-request async context it installs: the functions
      // called Deno.serve before the SDK loaded, so the Deno.serve it wraps is never called.
      integrations: [sdk.denoServeIntegration(), sdk.consoleLoggingIntegration({ levels: ['warn', 'error'] })],
      // The runtime may export its own OpenTelemetry traces; the SDK would replace its tracer.
      skipOpenTelemetrySetup: true,
      tracesSampleRate: config.tracesSampleRate,
      enableLogs: true,
      maxBreadcrumbs: 20,
      initialScope: { tags: { surface: 'edge-function' } },
      beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
      beforeSend: (event) => {
        const scrubbed = scrubEvent(event)
        return errors.admit(eventFingerprint(scrubbed)) ? scrubbed : null
      },
      beforeSendTransaction: (event) => scrubEvent(event),
      beforeSendLog: (log) => {
        const scrubbed = scrubLog(log)
        return scrubbed && logs.admit() ? scrubbed : null
      },
    })
  }

  function sdkFor(): Promise<Sdk | null> | null {
    if (ready) return ready
    const config = readSentryConfig(env())
    if (!config) return null
    ready = start(config)
    return ready
  }

  function flushInBackground(sdk: Sdk) {
    keepAlive(sdk.flush(FLUSH_TIMEOUT_MS).then(
      () => undefined,
      (error: unknown) => { console.warn('[sentry] flush failed', errorName(error)) },
    ))
  }

  /**
   * `handler` with its unhandled exceptions and its 5xx answers reported. The answer and the
   * exception are the handler's own: the response object is returned untouched (its body is never
   * read) and the exception is thrown again, so the runtime answers 500 as it did before.
   */
  function wrap(name: string, handler: EdgeHandler): (request: Request, info?: unknown) => Promise<Response> {
    return async (request, info) => {
      const pending = sdkFor()
      const sdk = pending && (await pending)
      if (!sdk) return handler(request, info)
      return sdk.withIsolationScope(async (scope) => {
        scope.setTag('function', name)
        try {
          return await sdk.startSpan(
            { name: `${request.method} /${name}`, op: 'http.server', forceTransaction: true },
            async (span) => {
              let response: Response
              try {
                response = await handler(request, info)
              } catch (error) {
                sdk.captureException(error, { mechanism: { type: 'edge-function', handled: false } })
                throw error
              }
              sdk.setHttpStatus(span, response.status)
              if (response.status >= 500) {
                const status = String(response.status)
                const category = failureCategories.get(response)
                sdk.captureMessage(`${name} answered ${status}${category ? `: ${category}` : ''}`, {
                  level: 'error',
                  tags: { status, ...(category ? { category } : {}) },
                  fingerprint: ['edge-function-5xx', name, status, ...(category ? [category] : [])],
                })
              }
              return response
            },
          )
        } finally {
          // After the span ends, so a sampled transaction leaves with the errors.
          flushInBackground(sdk)
        }
      })
    }
  }

  return { wrap }
}

const runtimeSentry = createEdgeSentry({
  env: () => (globalThis as { Deno?: { env?: EnvReader } }).Deno?.env,
  loadSdk: () => import('npm:@sentry/deno@10.78.2'),
})

/** The function's handler for Deno.serve, reporting to Sentry when SENTRY_DSN is set. */
export function withSentry(name: string, handler: EdgeHandler) {
  return runtimeSentry.wrap(name, handler)
}
