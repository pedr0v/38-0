// Error reports of the Pages Functions to our Sentry. Underscore prefix: not a route.
//
// Not @sentry/cloudflare: it imports node:diagnostics_channel and AsyncLocalStorage, which need the
// nodejs_compat flag, and the Pages project is configured outside this repository. This sends one
// error event as a Sentry envelope with fetch, after the same scrub as the Workers
// (workers/shared/src/sentryScrub.ts), and only when SENTRY_DSN is set. No traces, no logs.
import { NOT_AN_ERROR, errorName } from '../supabase/functions/_shared/errorLabel.ts'
import { ERRORS_PER_MINUTE, SendBudget, eventFingerprint, scrubEvent, sentryDsn } from '../workers/shared/src/sentryScrub.ts'

export interface PagesSentryEnv {
  SENTRY_DSN?: string
  SENTRY_ENVIRONMENT?: string
  SENTRY_RELEASE?: string
}

interface ReportContext {
  request: Request
  env?: PagesSentryEnv
  waitUntil?: (promise: Promise<unknown>) => void
}

const budget = new SendBudget(ERRORS_PER_MINUTE)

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

export function pagesErrorEvent(error: unknown, request: Request, env: PagesSentryEnv, now = Date.now()): Record<string, unknown> {
  const err = error instanceof Error ? error : null
  const frames = framesOf(err?.stack)
  return {
    event_id: crypto.randomUUID().replace(/-/g, ''),
    timestamp: now / 1000,
    platform: 'javascript',
    level: 'error',
    environment: env.SENTRY_ENVIRONMENT || undefined,
    release: env.SENTRY_RELEASE || undefined,
    request: { method: request.method, url: request.url },
    exception: {
      values: [{
        type: err?.name ?? 'NonError',
        value: err?.message ?? NOT_AN_ERROR,
        mechanism: { type: 'pages-middleware', handled: false },
        ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
      }],
    },
  }
}

/** The envelope body of one event: header, item header, item. */
export function envelopeOf(event: Record<string, unknown>, now = Date.now()): string {
  const header = { event_id: event.event_id, sent_at: new Date(now).toISOString() }
  return `${JSON.stringify(header)}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`
}

/**
 * Reports a thrown error of a Pages Function, in the background. Never throws: the caller rethrows
 * the error, so the page fails as it did before.
 */
export function reportPagesError(error: unknown, ctx: ReportContext, send: typeof fetch = fetch, sendBudget = budget): boolean {
  const env = ctx.env ?? {}
  const dsn = sentryDsn(env.SENTRY_DSN)
  if (!dsn) return false
  const target = envelopeTarget(dsn)
  if (!target) {
    console.warn(JSON.stringify({ evt: 'pages-sentry-dsn-invalid' }))
    return false
  }
  const event = scrubEvent(pagesErrorEvent(error, ctx.request, env), { surface: 'pages-function' })
  if (!sendBudget.admit(eventFingerprint(event))) return false
  const sent = send(target.url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-sentry-envelope', 'x-sentry-auth': target.auth },
    body: envelopeOf(event),
  }).then(
    (response) => {
      if (!response.ok) console.warn(JSON.stringify({ evt: 'pages-sentry-send-refused', status: response.status }))
    },
    (sendError: unknown) => {
      console.warn(JSON.stringify({ evt: 'pages-sentry-send-failed', error: errorName(sendError) }))
    },
  )
  ctx.waitUntil?.(sent)
  return true
}
