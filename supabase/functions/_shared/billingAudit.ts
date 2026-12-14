export type BillingAttemptStatus = 'started' | 'approved' | 'rejected' | 'canceled' | 'error' | 'ignored'

const ASAAS_APPROVED_EVENTS = new Set(['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED', 'CHECKOUT_PAID'])
const ASAAS_CANCELED_EVENTS = new Set(['PAYMENT_DELETED', 'PAYMENT_REFUNDED', 'PAYMENT_REFUND_REQUESTED'])
const ASAAS_REJECTED_EVENTS = new Set([
  'PAYMENT_OVERDUE',
  'PAYMENT_CHARGEBACK_REQUESTED',
  'PAYMENT_CHARGEBACK_DISPUTE',
  'PAYMENT_AWAITING_CHARGEBACK_REVERSAL',
])
const ASAAS_APPROVED_STATUSES = new Set(['CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'])
const ASAAS_STARTED_STATUSES = new Set(['PENDING', 'AWAITING_RISK_ANALYSIS'])
const ASAAS_CANCELED_STATUSES = new Set(['DELETED', 'REFUNDED', 'REFUND_REQUESTED', 'CANCELLED', 'CANCELED'])
const ASAAS_REJECTED_STATUSES = new Set(['OVERDUE', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE', 'AWAITING_CHARGEBACK_REVERSAL'])

/**
 * The status an Asaas payment (or checkout) object reports, for `provider_status`. A charge removed
 * with its subscription keeps `status: PENDING` and carries `deleted: true`: it reads DELETED, which
 * `asaasAttemptStatus` takes as canceled.
 */
export function asaasPaymentStatus(source: Record<string, unknown> | null | undefined): string | undefined {
  if (source?.deleted === true) return 'DELETED'
  const status = source?.status
  return typeof status === 'string' && status.trim() ? status.trim() : undefined
}

export function asaasAttemptStatus(eventType: string | undefined, providerStatus?: string): BillingAttemptStatus {
  const event = (eventType ?? '').toUpperCase()
  const status = (providerStatus ?? '').toUpperCase()
  if (ASAAS_APPROVED_EVENTS.has(event) || ASAAS_APPROVED_STATUSES.has(status)) return 'approved'
  if (ASAAS_CANCELED_EVENTS.has(event) || ASAAS_CANCELED_STATUSES.has(status)) return 'canceled'
  if (ASAAS_REJECTED_EVENTS.has(event) || ASAAS_REJECTED_STATUSES.has(status)) return 'rejected'
  if (ASAAS_STARTED_STATUSES.has(status)) return 'started'
  if (event.includes('ERROR') || status.includes('ERROR')) return 'error'
  if (event.startsWith('CHECKOUT_') || event.startsWith('PAYMENT_')) return 'started'
  return 'ignored'
}

const STRIPE_APPROVED_EVENTS = new Set([
  'checkout.session.completed',
  'charge.succeeded',
  'invoice.paid',
  'invoice.payment_succeeded',
  'payment_intent.succeeded',
])
const STRIPE_REJECTED_EVENTS = new Set([
  'checkout.session.async_payment_failed',
  'charge.failed',
  'charge.dispute.created',
  'charge.dispute.funds_withdrawn',
  'charge.dispute.updated',
  'invoice.payment_failed',
  'payment_intent.payment_failed',
])
const STRIPE_CANCELED_EVENTS = new Set([
  'charge.refunded',
  'checkout.session.expired',
  'customer.subscription.deleted',
  'refund.created',
  'refund.updated',
])
const STRIPE_ACTIVE_STATUSES = new Set(['active', 'trialing', 'paid', 'succeeded', 'won'])
const STRIPE_REJECTED_STATUSES = new Set([
  'failed',
  'lost',
  'needs_response',
  'past_due',
  'requires_payment_method',
  'unpaid',
  'incomplete_expired',
  'warning_needs_response',
  'warning_under_review',
])
const STRIPE_CANCELED_STATUSES = new Set(['canceled', 'cancelled', 'expired', 'partially_refunded', 'refunded'])

export function stripeAttemptStatus(eventType: string | undefined, providerStatus?: string): BillingAttemptStatus {
  const event = eventType ?? ''
  const status = (providerStatus ?? '').toLowerCase()
  if (STRIPE_APPROVED_EVENTS.has(event) || STRIPE_ACTIVE_STATUSES.has(status)) return 'approved'
  if (STRIPE_CANCELED_EVENTS.has(event) || STRIPE_CANCELED_STATUSES.has(status)) return 'canceled'
  if (STRIPE_REJECTED_EVENTS.has(event) || STRIPE_REJECTED_STATUSES.has(status)) return 'rejected'
  if (event.includes('failed')) return 'rejected'
  if (
    event.startsWith('charge.') ||
    event.startsWith('checkout.') ||
    event.startsWith('customer.subscription.') ||
    event.startsWith('invoice.') ||
    event.startsWith('payment_intent.') ||
    event.startsWith('refund.')
  ) return 'started'
  return 'ignored'
}

const ABACATEPAY_APPROVED_EVENTS = new Set([
  'checkout.completed',
  'subscription.completed',
  'subscription.renewed',
])
const ABACATEPAY_CANCELED_EVENTS = new Set([
  'checkout.refunded',
  'subscription.cancelled',
])
const ABACATEPAY_REJECTED_EVENTS = new Set([
  'checkout.disputed',
  'checkout.lost',
  'transparent.disputed',
  'transparent.lost',
])
const ABACATEPAY_APPROVED_STATUSES = new Set(['PAID', 'ACTIVE', 'COMPLETED', 'COMPLETE'])
const ABACATEPAY_STARTED_STATUSES = new Set(['PENDING', 'PROCESSING', 'TRIALING'])
const ABACATEPAY_CANCELED_STATUSES = new Set(['CANCELLED', 'CANCELED', 'REFUNDED', 'EXPIRED'])
const ABACATEPAY_REJECTED_STATUSES = new Set(['DISPUTED', 'LOST', 'FAILED'])

export function abacatepayAttemptStatus(eventType: string | undefined, providerStatus?: string): BillingAttemptStatus {
  const event = eventType ?? ''
  const status = (providerStatus ?? '').toUpperCase()
  if (ABACATEPAY_CANCELED_EVENTS.has(event) || ABACATEPAY_CANCELED_STATUSES.has(status)) return 'canceled'
  if (ABACATEPAY_REJECTED_EVENTS.has(event) || ABACATEPAY_REJECTED_STATUSES.has(status)) return 'rejected'
  if (ABACATEPAY_APPROVED_EVENTS.has(event) || ABACATEPAY_APPROVED_STATUSES.has(status)) return 'approved'
  if (ABACATEPAY_STARTED_STATUSES.has(status)) return 'started'
  if (event.includes('failed') || status.includes('ERROR')) return 'error'
  if (event.startsWith('checkout.') || event.startsWith('subscription.') || event.startsWith('transparent.')) return 'started'
  return 'ignored'
}

const WOOVI_PAID_EVENTS = new Set(['OPENPIX:CHARGE_COMPLETED', 'PIX_AUTOMATIC_COBR_COMPLETED'])
const WOOVI_REJECTED_EVENTS = new Set([
  'PIX_AUTOMATIC_REJECTED',
  'PIX_AUTOMATIC_COBR_REJECTED',
  'PIX_AUTOMATIC_COBR_TRY_REJECTED',
])
const WOOVI_STARTED_EVENTS = new Set([
  'PIX_AUTOMATIC_APPROVED',
  'PIX_AUTOMATIC_COBR_CREATED',
  'PIX_AUTOMATIC_COBR_APPROVED',
  'PIX_AUTOMATIC_COBR_TRY_REQUESTED',
])

export function wooviAttemptStatus(eventType: string | undefined, providerStatus?: string): BillingAttemptStatus {
  const event = (eventType ?? '').toUpperCase()
  const status = (providerStatus ?? '').toUpperCase()
  if (WOOVI_PAID_EVENTS.has(event) && (status === 'COMPLETED' || status === 'CONFIRMED')) return 'approved'
  if (WOOVI_REJECTED_EVENTS.has(event) || ['REJECTED', 'FAILED', 'ERROR'].includes(status)) return 'rejected'
  if (['CANCELLED', 'CANCELED', 'EXPIRED', 'REFUNDED'].includes(status)) return 'canceled'
  // Mandate approval is deliberately only a started checkout. Access requires a completed charge.
  if (WOOVI_STARTED_EVENTS.has(event) || ['ACTIVE', 'CREATED', 'PENDING', 'APPROVED'].includes(status)) return 'started'
  if (event.startsWith('PIX_AUTOMATIC_') || event.startsWith('OPENPIX:CHARGE_')) return 'started'
  return 'ignored'
}

const NATIVE_APPROVED_EVENTS = new Set([
  'SUBSCRIBED',
  'DID_RENEW',
  'DID_RECOVER',
  'REFUND_REVERSED',
  'SUBSCRIPTION_IN_GRACE_PERIOD',
  'SUBSCRIPTION_RECOVERED',
  'SUBSCRIPTION_RENEWED',
  'SUBSCRIPTION_PURCHASED',
  'SUBSCRIPTION_RESTARTED',
])
const NATIVE_CANCELED_EVENTS = new Set([
  'EXPIRED',
  'REFUND',
  'REVOKE',
  'VOIDED_PURCHASE',
  'SUBSCRIPTION_EXPIRED',
  'SUBSCRIPTION_REVOKED',
])
const NATIVE_REJECTED_EVENTS = new Set([
  'DID_FAIL_TO_RENEW',
  'GRACE_PERIOD_EXPIRED',
  'SUBSCRIPTION_ON_HOLD',
])
const NATIVE_APPROVED_STATUSES = new Set([
  'active',
  'trialing',
  'SUBSCRIPTION_STATE_ACTIVE',
  'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
  'SUBSCRIPTION_STATE_CANCELED',
])
const NATIVE_CANCELED_STATUSES = new Set([
  'expired',
  'revoked',
  'refunded',
  'SUBSCRIPTION_STATE_EXPIRED',
])
const NATIVE_REJECTED_STATUSES = new Set([
  'billing_retry',
  'SUBSCRIPTION_STATE_ON_HOLD',
  'SUBSCRIPTION_STATE_PAUSED',
])

export function nativeAttemptStatus(
  eventType: string | undefined,
  providerStatus?: string,
  sandbox = false,
): BillingAttemptStatus {
  // App Review and TestFlight buy in the sandbox. That purchase grants access, but it moves no money.
  if (sandbox) return 'ignored'
  const event = eventType ?? ''
  const status = providerStatus ?? ''
  if (NATIVE_CANCELED_EVENTS.has(event) || NATIVE_CANCELED_STATUSES.has(status)) return 'canceled'
  if (NATIVE_REJECTED_EVENTS.has(event) || NATIVE_REJECTED_STATUSES.has(status)) return 'rejected'
  if (NATIVE_APPROVED_EVENTS.has(event) || NATIVE_APPROVED_STATUSES.has(status)) return 'approved'
  if (event.startsWith('SUBSCRIPTION_') || event.startsWith('DID_') || event.startsWith('REFUND')) return 'started'
  return 'ignored'
}

export type AppleTransactionAudit = {
  sandbox: boolean
  amount?: number
  currency?: string
  context: { store_environment: 'production' | 'sandbox'; storefront?: string }
}

// Audit fields from a verified App Store transaction. Apple sends the price in thousandths of the currency.
// Only an explicit Sandbox environment marks a test purchase, so the dashboard never hides a real sale.
export function appleTransactionAudit(tx: Record<string, unknown>): AppleTransactionAudit {
  const sandbox = tx.environment === 'Sandbox'
  const storeEnvironment = sandbox ? 'sandbox' : 'production'
  const price = typeof tx.price === 'number'
    ? tx.price
    : typeof tx.price === 'string' && /^\d+$/.test(tx.price) ? Number(tx.price) : Number.NaN
  const currency = typeof tx.currency === 'string' ? tx.currency.toUpperCase() : ''
  const storefront = typeof tx.storefront === 'string' ? tx.storefront.toUpperCase() : ''
  return {
    sandbox,
    amount: Number.isFinite(price) && price >= 0 ? Math.round(price / 10) / 100 : undefined,
    currency: /^[A-Z]{3}$/.test(currency) ? currency : undefined,
    context: /^[A-Z]{3}$/.test(storefront)
      ? { store_environment: storeEnvironment, storefront }
      : { store_environment: storeEnvironment },
  }
}

const GOOGLE_PLAY_PAID_UNTIL_EXPIRY_STATUSES = new Set([
  'SUBSCRIPTION_STATE_ACTIVE',
  'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
  'SUBSCRIPTION_STATE_CANCELED',
])
const GOOGLE_PLAY_ACCESS_BLOCKED_STATUSES = new Set([
  'SUBSCRIPTION_STATE_EXPIRED',
  'SUBSCRIPTION_STATE_ON_HOLD',
  'SUBSCRIPTION_STATE_PAUSED',
  'SUBSCRIPTION_STATE_PENDING',
])

export function appleSubscriptionEntitlementPaid(
  expiresAtMs: number,
  revoked = false,
  nowMs = Date.now(),
): boolean {
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return false
  if (revoked) return false
  return true
}

export function googlePlaySubscriptionEntitlementPaid(
  expiresAtMs: number,
  providerStatus?: string,
  nowMs = Date.now(),
): boolean {
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return false
  const status = providerStatus ?? ''
  if (GOOGLE_PLAY_PAID_UNTIL_EXPIRY_STATUSES.has(status)) return true
  if (GOOGLE_PLAY_ACCESS_BLOCKED_STATUSES.has(status)) return false
  return false
}

export function isUnsuccessfulAttempt(status: string | undefined): boolean {
  return status === 'started' || status === 'rejected' || status === 'canceled' || status === 'error'
}

export function isFailedAttemptStatus(status: string | undefined): boolean {
  return status === 'rejected' || status === 'canceled' || status === 'error'
}
