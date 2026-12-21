// The options of @sentry/cloudflare for the multiplayer Workers (withSentry in mp-api and mp-rooms,
// instrumentDurableObjectWithSentry on RoomDO). This is our own error report, apart from the Sentry
// of the wrangler CLI, which scripts/mp-workers.mjs keeps off.
//
// SENTRY_DSN is a Worker secret: without it nothing is sent. SENTRY_ENVIRONMENT, SENTRY_RELEASE and
// SENTRY_TRACES_SAMPLE_RATE are vars. What leaves the Worker passes sentryScrub.ts first.
import { consoleLoggingIntegration, type CloudflareOptions } from '@sentry/cloudflare'
import {
  ERRORS_PER_MINUTE,
  LOGS_PER_MINUTE,
  SendBudget,
  eventFingerprint,
  scrubBreadcrumb,
  scrubEvent,
  scrubLog,
  sentryDsn,
  tracesSampleRate,
} from './sentryScrub.ts'

export interface SentryEnv {
  SENTRY_DSN?: string
  SENTRY_ENVIRONMENT?: string
  SENTRY_RELEASE?: string
  SENTRY_TRACES_SAMPLE_RATE?: string
}

export type SentryWorker = 'mp-api' | 'mp-rooms'

// Module state lives as long as the isolate, which also holds its Durable Objects: the ceiling counts
// per isolate, and every object of mp-rooms in it shares it.
const errorBudget = new SendBudget(ERRORS_PER_MINUTE)
const logBudget = new SendBudget(LOGS_PER_MINUTE)

/** Whether the Worker reports to Sentry at all. */
export function sentryEnabled(env: SentryEnv): boolean {
  return sentryDsn(env.SENTRY_DSN) !== null
}

export function workerSentryOptions(env: SentryEnv, worker: SentryWorker, budgets = { errors: errorBudget, logs: logBudget }): CloudflareOptions {
  const dsn = sentryDsn(env.SENTRY_DSN)
  const tags = { surface: 'worker', worker }
  return {
    dsn: dsn ?? undefined,
    enabled: dsn !== null,
    environment: env.SENTRY_ENVIRONMENT || undefined,
    release: env.SENTRY_RELEASE || undefined,
    // Set here so the SDK never reads SENTRY_DEBUG, SENTRY_TUNNEL or SENTRY_TRACE_LIFECYCLE from env.
    debug: false,
    tunnel: undefined,
    traceLifecycle: 'static',
    tracesSampleRate: tracesSampleRate(env.SENTRY_TRACES_SAMPLE_RATE),
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    // No trace argument on an RPC to the other Worker: RoomAuth and RoomEffects are not instrumented.
    rpcTracePropagationBindings: [],
    // The SDK would pipe a streamed body through a TransformStream; a WebSocket upgrade must pass as is.
    isStreamingResponse: () => false,
    integrations: (defaults) => [...defaults, consoleLoggingIntegration({ levels: ['warn', 'error'] })],
    beforeSend: (event) => (budgets.errors.admit(eventFingerprint(event)) ? scrubEvent(event, tags) : null),
    beforeSendTransaction: (event) => scrubEvent(event, tags),
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
    beforeSendLog: (log) => {
      const kept = scrubLog(log, tags)
      return kept && budgets.logs.admit() ? kept : null
    },
  }
}
