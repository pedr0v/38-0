// The lazy chunk of Sentry (see src/sentry.ts). The integrations are listed one by one instead of
// the SDK defaults: no Replay, no Feedback, no session or user tracking, no console breadcrumbs.
import {
  breadcrumbsIntegration,
  browserApiErrorsIntegration,
  browserTracingIntegration,
  captureException,
  consoleLoggingIntegration,
  dedupeIntegration,
  eventFiltersIntegration,
  functionToStringIntegration,
  globalHandlersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
  type BrowserOptions,
  type ExhaustiveDataCollection,
} from '@sentry/browser'
import type { SentryClient, SentrySettings } from './sentry'
import { createEventGate, createLogGate, scrubBreadcrumb, scrubEvent, scrubLog, scrubSpan } from './sentryScrub'

const MAX_ERROR_EVENTS_PER_PAGE = 20
const MAX_LOGS_PER_PAGE = 50

// Every key the SDK knows, all off: a new key in an SDK update breaks the build until it is decided.
const NO_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies ExhaustiveDataCollection

// Trace headers only on requests to our own origin: never to Supabase or any other host.
export const SAME_ORIGIN_ONLY = [/^\/(?!\/)/]

export function sentryOptions(settings: SentrySettings): BrowserOptions {
  const passes = createEventGate(MAX_ERROR_EVENTS_PER_PAGE)
  const logPasses = createLogGate(MAX_LOGS_PER_PAGE)
  return {
    dsn: settings.dsn,
    release: settings.release,
    environment: settings.environment,
    tunnel: settings.tunnel,
    initialScope: { tags: { surface: settings.surface } },
    dataCollection: NO_DATA_COLLECTION,
    defaultIntegrations: false,
    integrations: [
      {
        name: 'OmitTraceTransaction',
        setup(client) {
          // beforeSendSpan only scrubs the item. The header still carries the original root name.
          client.on('beforeEnvelope', ([header]) => {
            const { trace } = header
            if (trace && typeof trace === 'object' && 'transaction' in trace) {
              header.trace = { ...trace, transaction: undefined }
            }
          })
        },
      },
      eventFiltersIntegration(),
      functionToStringIntegration(),
      browserApiErrorsIntegration(),
      breadcrumbsIntegration({ dom: false, fetch: true, xhr: true, history: true, sentry: false }),
      globalHandlersIntegration(),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
      browserTracingIntegration(),
      consoleLoggingIntegration({ levels: ['warn', 'error'] }),
    ],
    tracesSampleRate: settings.tracesSampleRate,
    tracePropagationTargets: SAME_ORIGIN_ONLY,
    maxBreadcrumbs: 30,
    beforeBreadcrumb: scrubBreadcrumb,
    beforeSend: (event) => {
      const clean = scrubEvent(event)
      return passes(clean) ? clean : null
    },
    beforeSendSpan: scrubSpan,
    beforeSendLog: (log) => {
      const clean = scrubLog(log)
      return clean && logPasses() ? clean : null
    },
  }
}

export function startSentry(settings: SentrySettings): SentryClient {
  init(sentryOptions(settings))
  return { captureException: (error) => void captureException(error) }
}
