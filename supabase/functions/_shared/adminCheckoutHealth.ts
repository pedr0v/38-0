import { paymentMethodFor, type AdminPaymentMethod } from './adminMembers.ts'
import type { AdminPaymentAttempt } from './adminPayments.ts'
import { TRIAL_STARTED_EVENT } from './memberTrial.ts'

// A few abandoned checkouts are common. Five independent attempts give an early signal without warning on each abandonment.
const MIN_OPENED_FOR_ALERT = 5
const WINDOW_MS = 48 * 60 * 60 * 1000

function counts() {
  return { opened: 0, completed: 0, alert: false }
}

export function checkoutHealth(
  checkouts: readonly AdminPaymentAttempt[], attempts: readonly AdminPaymentAttempt[], now: number,
) {
  const byMethod: Record<AdminPaymentMethod, ReturnType<typeof counts>> = {
    card: counts(), pix: counts(), store: counts(), unknown: counts(),
  }
  // Starting a trial completes the checkout before the first charge. It must never add revenue.
  const trials = new Set<string>()
  for (const row of attempts) {
    if (row.provider === 'asaas' && row.eventType === TRIAL_STARTED_EVENT && row.attemptKey?.startsWith('trial:')
      && row.userId && row.checkoutId) trials.add(`${row.userId}:${row.checkoutId}`)
  }
  for (const row of checkouts) {
    const opened = Date.parse(row.createdAt ?? '')
    if (!Number.isFinite(opened) || opened < now - WINDOW_MS || opened > now) continue
    const bucket = byMethod[paymentMethodFor(row.provider, row.plan)]
    bucket.opened++
    if (row.status === 'approved' || (row.provider === 'asaas' && trials.has(`${row.userId}:${row.checkoutId}`))) {
      bucket.completed++
    }
  }
  for (const bucket of Object.values(byMethod)) {
    bucket.alert = bucket.opened >= MIN_OPENED_FOR_ALERT && bucket.completed === 0
  }
  return byMethod
}
