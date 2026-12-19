import { errorName } from './errorLabel.ts'
// Work an Edge Function leaves running after its answer.
//
// Neutral on purpose: billing (the rail replacement rounds) and analytics (PostHog, GA4) both need
// it, and neither should import the other for it.

interface EdgeRuntimeLike {
  waitUntil?: (promise: Promise<unknown>) => void
}

/**
 * Asks the edge runtime to keep the worker alive until `task` settles (`EdgeRuntime.waitUntil`),
 * without making the caller wait for it. Never throws: where there is no runtime to hand the task
 * to, or the runtime refuses it, the task still runs.
 *
 * The task goes to the runtime as it is. A caller whose task can reject handles the rejection
 * before the call, as `runInBackground` in posthog.ts does.
 */
export function keepAlive(task: Promise<unknown>): void {
  const edgeRuntime = (globalThis as typeof globalThis & { EdgeRuntime?: EdgeRuntimeLike }).EdgeRuntime
  try {
    edgeRuntime?.waitUntil?.(task)
  } catch (error) {
    // The task still runs; only the runtime may end before it does.
    console.warn('[background] waitUntil refused the task', errorName(error))
  }
}
