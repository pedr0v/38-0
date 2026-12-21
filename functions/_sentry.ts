// The Cloudflare SDK needs nodejs_compat. Pages configures that flag outside this repository.
import { NOT_AN_ERROR } from '../supabase/functions/_shared/errorLabel.ts'
import {
  ERRORS_PER_MINUTE, LOGS_PER_MINUTE, SendBudget, eventFingerprint,
  scrubEvent, scrubLog, sentryDsn, tracesSampleRate,
} from '../workers/shared/src/sentryScrub.ts'

export interface PagesSentryEnv {
  SENTRY_PAGES_DSN?: string
  SENTRY_TRACES_SAMPLE_RATE?: string
  SENTRY_ENVIRONMENT?: string
  SENTRY_RELEASE?: string
}

interface ReportContext {
  request: Request
  env?: PagesSentryEnv
  waitUntil?: (promise: Promise<unknown>) => void
}

const errors = new SendBudget(ERRORS_PER_MINUTE)
const logs = new SendBudget(LOGS_PER_MINUTE)
const tags = { surface: 'pages-function' }

interface Target {
  url: string
  auth: string
}

/** Where a DSN sends its envelopes, or null for a DSN that is not one. */
export function envelopeTarget(dsn: string): Target | null {
  let url: URL
  try {
    url = new URL(dsn)
  } catch {
    return null
  }
  const parts = url.pathname.split('/').filter(Boolean)
  const project = parts.pop()
  if (!url.username || !project || !/^\d+$/.test(project) || !/^https?:$/.test(url.protocol)) return null
  const prefix = parts.length > 0 ? `/${parts.join('/')}` : ''
  return {
    url: `${url.protocol}//${url.host}${prefix}/api/${project}/envelope/`,
    auth: `Sentry sentry_version=7, sentry_key=${url.username}, sentry_client=38-0-pages/1`,
  }
}

interface Frame {
  function?: string
  filename?: string
  lineno?: number
  colno?: number
  in_app: boolean
}

// V8 stack lines ("    at fn (file:1:2)" or "    at file:1:2"), oldest call first as Sentry wants.
function framesOf(stack: string | undefined): Frame[] {
  if (!stack) return []
  const frames: Frame[] = []
  for (const line of stack.split('\n').slice(1, 40)) {
    const match = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line)
    if (!match) continue
    frames.push({ function: match[1], filename: match[2], lineno: Number(match[3]), colno: Number(match[4]), in_app: true })
  }
  return frames.reverse()
}

function exceptionOf(error: unknown) {
  const err = error instanceof Error ? error : null
  const frames = framesOf(err?.stack)
  return {
    values: [{
      type: err?.name ?? 'NonError',
      value: err?.message ?? NOT_AN_ERROR,
      mechanism: { type: 'pages-middleware', handled: false },
      ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
    }],
  }
}

function id(): string {
  return crypto.randomUUID().replace(/-/g, '')
}

type Outcome = { status: number, error?: unknown }
type ItemType = 'event' | 'transaction' | 'log'

async function send(target: Target, type: ItemType, payload: Record<string, unknown>) {
  const header = { event_id: payload.event_id, sent_at: new Date().toISOString() }
  const item = type === 'log' ? { type, item_count: 1, content_type: 'application/vnd.sentry.items.log+json' } : { type }
  const response = await fetch(target.url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/x-sentry-envelope', 'x-sentry-auth': target.auth },
    body: [header, item, payload].map((part) => JSON.stringify(part)).join('\n') + '\n',
  })
  if (!response.ok) console.warn('Pages telemetry refused', response.status)
}

export function reportPagesRequest(ctx: ReportContext, start: number, outcome: Outcome): void {
  try {
    const env = ctx.env ?? {}
    const dsn = sentryDsn(env.SENTRY_PAGES_DSN)
    if (!dsn) return
    const sampled = Math.random() < tracesSampleRate(env.SENTRY_TRACES_SAMPLE_RATE)
    const { status } = outcome
    const level = status >= 500 ? 'error' : status === 429 ? 'warn' : null
    if (!sampled && !level) return
    const target = envelopeTarget(dsn)
    if (!target) return
    const timestamp = Date.now() / 1000
    const trace = {
      trace_id: id(), span_id: id().slice(0, 16), op: 'http.server',
      status: status >= 500 ? 'internal_error' : status === 429 ? 'resource_exhausted' : status >= 400 ? 'invalid_argument' : 'ok',
      data: { 'http.response.status_code': status },
    }
    const common = {
      timestamp, platform: 'javascript', environment: env.SENTRY_ENVIRONMENT || undefined,
      release: env.SENTRY_RELEASE || undefined, contexts: { trace },
    }
    const queue = (type: ItemType, payload: Record<string, unknown>) => {
      const task = send(target, type, payload).catch(() => { console.warn('Pages telemetry failed') })
      ctx.waitUntil?.(task)
    }
    let logFailure = true
    if ('error' in outcome) {
      const event = scrubEvent({
        ...common, event_id: id(), level: 'error', exception: exceptionOf(outcome.error),
        request: { method: ctx.request.method, url: ctx.request.url },
      }, tags)
      logFailure = errors.admit(eventFingerprint(event))
      if (logFailure) queue('event', event)
    }
    if (sampled) {
      queue('transaction', scrubEvent({
        ...common, event_id: id(), type: 'transaction', transaction: 'Pages request',
        start_timestamp: start / 1000, spans: [],
      }, tags))
    }
    // Keep request data out of logs. Global console hooks could mix concurrent requests.
    if (level && logFailure && logs.admit()) {
      const attributes: Record<string, string> = { ...tags }
      if (common.environment) attributes['sentry.environment'] = common.environment
      if (common.release) attributes['sentry.release'] = common.release
      const log = scrubLog({ level, message: `Pages request failed (HTTP ${status})`, attributes }, attributes)
      if (!log) return
      const items = [{
        timestamp, trace_id: trace.trace_id, level: log.level, body: log.message,
        severity_number: level === 'warn' ? 13 : 17,
        attributes: Object.fromEntries(Object.entries(log.attributes).map(([key, value]) => [key, { type: 'string', value }])),
      }]
      queue('log', { version: 2, items })
    }
  } catch {
    // A broken stack getter or waitUntil must never replace the response or the original exception.
    console.warn('Pages telemetry unavailable')
  }
}
