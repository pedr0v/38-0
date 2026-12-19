// One promotional purchase per account and Black Friday offer (0178, lead decision of 11/11). The
// checkouts refuse a second one and never leave two charges of an offer open. If a second
// promotional payment still arrives (a charge paid in the instant it was being closed), the webhook
// grants it anyway, because an approved payment always becomes access (fail-open), and this marks
// the payment's audit row so it can be found and refunded by hand.
import type { BillingDbClient } from './billing.ts'
import { brPromoOnceKey, brPromoOncePlanKeys } from './brPlans.ts'
import { errorMessage } from './errorLabel.ts'

/** Audit evidence on a promotional payment of an offer the account had already paid. */
export const PROMO_REPEAT = 'promo-repeat'

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * True when the account already has another approved payment of this plan's Black Friday offer.
 * Rows of the same payment or the same checkout (a resent event, a renewal) never count. Never
 * throws: a failed lookup only skips the evidence.
 */
export async function promoRepeatPayment(
  db: BillingDbClient,
  input: { userId: string; plan: string; paymentId?: string; checkoutId?: string },
): Promise<boolean> {
  const onceKey = brPromoOnceKey(input.plan)
  if (!onceKey) return false
  try {
    const { data, error } = await db.from('billing_attempts')
      .select('attempt_key,payment_id,checkout_id')
      .eq('user_id', input.userId)
      .eq('status', 'approved')
      .in('plan', brPromoOncePlanKeys(onceKey))
      .limit(20)
    if (error) {
      console.warn('[promo-once] purchase lookup failed', error.code ?? 'unknown')
      return false
    }
    const other = (Array.isArray(data) ? data : []).find((row) => {
      const paymentId = text(row.payment_id)
      const checkoutId = text(row.checkout_id)
      if (input.paymentId && paymentId === input.paymentId) return false
      if (input.checkoutId && checkoutId === input.checkoutId) return false
      return true
    })
    if (!other) return false
    // A clear line for the operator: the second payment of one offer, granted on purpose.
    console.error('[promo-once] promo-repeat: second paid charge of one Black Friday offer, access granted (fail-open); refund by hand',
      JSON.stringify({ offer: onceKey, plan: input.plan, payment: input.paymentId ?? null, checkout: input.checkoutId ?? null, earlier: text(other.attempt_key) ?? null }))
    return true
  } catch (error) {
    console.warn('[promo-once] purchase lookup failed', errorMessage(error))
    return false
  }
}
