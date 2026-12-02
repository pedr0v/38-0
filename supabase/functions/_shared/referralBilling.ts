import type { BillingDbClient } from './billing.ts'
import type { AttemptRow, BillingProvider } from './membership.ts'

function money(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(number) && number > 0 && Math.round(number * 100) / 100 === number ? number : null
}

function value(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Checkout invoice is immutable; a subscription's latest invoice changes on renewal. */
export function stripeCheckoutInvoiceId(session: { invoice?: unknown }): string | undefined {
  const invoice = session.invoice
  return (typeof invoice === 'string' ? value(invoice)
    : invoice && typeof invoice === 'object' && 'id' in invoice ? value(invoice.id) : null) ?? undefined
}

export interface ReferralPayment {
  provider: BillingProvider
  userId: string
  paymentKey: string
  amount: number | null
  currency: string | null
  eligible?: boolean
  purchasedAt?: string
  checkoutId?: string
  paymentId?: string
  subscriptionId?: string
  invoiceId?: string
}

/** Called only after an access grant has succeeded. Accounting may fail without denying access. */
export async function recordReferralPayment(db: BillingDbClient, payment: ReferralPayment): Promise<void> {
  try {
    const { error } = await db.rpc('referral_record_payment', {
      p_user_id: payment.userId,
      p_provider: payment.provider,
      p_payment_key: payment.paymentKey,
      p_amount: payment.amount,
      p_currency: payment.currency,
      p_purchased_at: payment.purchasedAt ?? new Date().toISOString(),
      p_checkout_id: payment.checkoutId ?? null,
      p_payment_id: payment.paymentId ?? null,
      p_subscription_id: payment.subscriptionId ?? null,
      p_invoice_id: payment.invoiceId ?? null,
      p_eligible: payment.eligible ?? true,
    })
    if (error) console.error('[referral] payment accounting failed', payment.provider, payment.paymentKey, error.code ?? error.message)
  } catch (error) {
    console.error('[referral] payment accounting failed', payment.provider, payment.paymentKey, String(error))
  }
}

/** The audit represents a provider-confirmed charge, never a catalog price or a free trial. */
export function referralPaymentFromAudit(
  provider: BillingProvider,
  userId: string,
  eventType: string,
  audit: AttemptRow,
  eligible = true,
): ReferralPayment | null {
  // A gift is the payer's purchase, not the beneficiary's. Require the audit's payer identity.
  if (audit.status !== 'approved' || (audit.beneficiary_user_id && !audit.user_id) || !userId) return null
  if (provider === 'stripe' && (
    !['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(eventType)
    || audit.provider_status !== 'paid'
  )) return null
  if (provider === 'abacatepay' && eventType === 'subscription.renewed') eligible = false
  if ((provider === 'apple' || provider === 'google') && /RENEW/i.test(eventType)) eligible = false
  if (provider === 'apple' || provider === 'google') {
    const context = audit.context as { store_environment?: string } | undefined
    if (context?.store_environment !== 'production') return null
  }
  const amount = money(audit.amount)
  const currency = value(audit.currency)?.toUpperCase()
  // A verified paid event with an unknown amount still reserves first-purchase position.
  // A documented zero charge is free and has no first paid purchase.
  if (audit.amount !== null && audit.amount !== undefined && Number(audit.amount) <= 0) return null
  const paymentKey = value(audit.payment_id) ?? value(audit.checkout_id)
    ?? value(audit.event_id) ?? (provider === 'apple' || provider === 'google' ? value(audit.attempt_key) : null)
  if (!paymentKey || (amount !== null && (!currency || !/^[A-Z]{3}$/.test(currency)))) return null
  return {
    provider, userId, paymentKey, amount, currency: amount === null ? null : currency ?? null,
    eligible,
    purchasedAt: value(audit.created_at) ?? undefined,
    checkoutId: value(audit.checkout_id) ?? undefined,
    paymentId: value(audit.payment_id) ?? undefined,
    subscriptionId: value(audit.subscription_id) ?? undefined,
    invoiceId: value(audit.invoice_id) ?? undefined,
  }
}

export async function reverseReferralPayment(
  db: BillingDbClient, provider: BillingProvider, key: string | null | undefined, reason: string,
): Promise<void> {
  if (!key) return
  try {
    const { error } = await db.rpc('referral_reverse_payment', {
      p_provider: provider, p_payment_key: key, p_reason: reason,
    })
    if (error) console.error('[referral] reversal accounting failed', provider, key, error.code ?? error.message)
  } catch (error) {
    console.error('[referral] reversal accounting failed', provider, key, String(error))
  }
}

export async function recordReferralRefund(
  db: BillingDbClient, provider: BillingProvider, paymentKey: string | null | undefined,
  refundKey: string, amount: number, reason: string,
): Promise<void> {
  if (!paymentKey || !refundKey || !Number.isFinite(amount) || amount <= 0) return
  try {
    const { error } = await db.rpc('referral_record_refund', {
      p_provider: provider, p_payment_key: paymentKey, p_refund_key: refundKey,
      p_amount: amount, p_reason: reason,
    })
    if (error) console.error('[referral] refund accounting failed', provider, paymentKey, refundKey, error.code ?? error.message)
  } catch (error) {
    console.error('[referral] refund accounting failed', provider, paymentKey, refundKey, String(error))
  }
}
