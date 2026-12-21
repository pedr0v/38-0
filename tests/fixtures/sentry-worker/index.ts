import { addBreadcrumb, captureException, startSpan, withSentry } from '@sentry/cloudflare'
import { localTraceRequest, sentryEnabled, workerSentryOptions, type SentryEnv } from '../../../workers/shared/src/sentry.ts'

const handler: { fetch(request: Request, env: SentryEnv, ctx: ExecutionContext): Response } = {
  fetch(request) {
    const text = 'password=pw-synthetic cookie=cookie-synthetic ticket=ticket-synthetic BCDFGH'
    const frame = { type: 'hello', ticket: 'socket-synthetic', [text]: 'account-synthetic' }
    addBreadcrumb({ category: 'websocket', message: text, data: frame })
    console.warn(text, frame)
    startSpan({ name: request.url, op: 'http.client', attributes: { [text]: text } }, () => {
      captureException(new TypeError(text), { extra: frame })
    })
    return new Response('fixture response', { status: 202, headers: { 'x-fixture': 'unchanged' } })
  },
}

const reported = withSentry<SentryEnv, unknown, unknown, typeof handler>(
  (env) => workerSentryOptions(env, 'mp-api', undefined, () => 0.01), { ...handler },
)

export default {
  fetch(request: Request, env: SentryEnv, ctx: ExecutionContext) {
    return sentryEnabled(env) ? reported.fetch(localTraceRequest(request), env, ctx) : handler.fetch(request, env, ctx)
  },
}
