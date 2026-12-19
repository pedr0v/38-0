// Why the signed-in account cannot buy a plan at a card checkout, or null (0184,
// `membership_checkout_ineligibility`). Today the answer is 'billing-store-subscription-active': the
// account pays a subscription in the App Store or Google Play that still renews, and the store would
// keep charging next to a website plan. The Pix claim reads the same SQL rules itself, and the card
// offers (Black Friday, the annual Patrono plan) get them from `membership_card_offer`.
import type { BillingDbClient } from './billing.ts'
import { errorMessage } from './errorLabel.ts'

/**
 * Asks the database before a provider checkout opens. A failed check never blocks the checkout
 * (a database hiccup must not stop every card sale): it leaves a log line and answers null.
 */
export async function checkoutIneligibility(
  db: Pick<BillingDbClient, 'rpc'>,
  userId: string,
  plan: string,
  source: string,
): Promise<string | null> {
  try {
    const { data, error } = await db.rpc('membership_checkout_ineligibility', { p_user_id: userId, p_plan: plan })
    if (error) {
      console.warn(`[${source}] checkout eligibility check failed`, error.code ?? 'unknown')
      return null
    }
    return typeof data === 'string' && data.trim() ? data.trim() : null
  } catch (error) {
    console.warn(`[${source}] checkout eligibility check failed`, errorMessage(error).slice(0, 80))
    return null
  }
}
