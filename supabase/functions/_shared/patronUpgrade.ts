// Moves a recurring member onto the Patrono price after the pro-rata upgrade charge is paid.
// The grant has already landed when this runs, so every failure here is retryable, never fatal.
import type { BillingDbClient } from './billing.ts'
import { BR_CHECKOUT_PLANS } from './brPlans.ts'
import { upgradeAsaasSubscriptionToPatron } from './asaasPayments.ts'
import {
  wooviApiBaseUrl,
  wooviApiRequest,
  wooviText,
  type WooviRecord,
} from './woovi.ts'
import type { WooviUpgradeContext } from './wooviBilling.ts'
import { errorMessage } from './errorLabel.ts'

/**
 * The Woovi mandate cannot change price in place, so the upgrade authorizes a NEW R$30 mandate and
 * records it as pending. The old mandate is cancelled only once the new one is active, so a player
 * who never authorizes keeps renewing as a member and nothing breaks.
 */
async function startWooviMandateSwap(db: BillingDbClient, userId: string): Promise<void> {
  const { data: profile, error } = await db.from('profiles')
    .select('woovi_subscription_id,woovi_canceled,pending_subscription_id')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw new Error(error.message ?? 'woovi-profile-read-failed')
  const current = wooviText(profile?.woovi_subscription_id)
  if (!current || profile?.woovi_canceled === true) throw new Error('woovi-mandate-missing')
  // The player authorizes the replacement in the checkout flow; nothing to do if it already exists.
  if (wooviText(profile?.pending_subscription_id)) return

  const { error: patchError } = await db.from('profiles')
    .update({ pending_subscription_id: current }).eq('id', userId)
  if (patchError) throw new Error(patchError.message ?? 'woovi-pending-subscription-write-failed')
}

/**
 * Swap the mandates once the replacement reports active. Cancelling the old mandate last keeps the
 * member covered if the cancel call fails.
 */
export async function completeWooviMandateSwap(
  db: BillingDbClient,
  userId: string,
  activeSubscriptionId: string,
  options: { apiUrl?: string; appId?: string; fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
  const { data: profile, error } = await db.from('profiles')
    .select('woovi_subscription_id,pending_subscription_id')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw new Error(error.message ?? 'woovi-profile-read-failed')
  const previous = wooviText(profile?.pending_subscription_id)
  if (!previous || previous === activeSubscriptionId) return false

  const { error: patchError } = await db.from('profiles').update({
    woovi_subscription_id: activeSubscriptionId,
    pending_subscription_id: null,
    woovi_canceled: false,
  }).eq('id', userId)
  if (patchError) throw new Error(patchError.message ?? 'woovi-mandate-swap-failed')

  const base = wooviApiBaseUrl(options.apiUrl)
  const appId = wooviText(options.appId)
  if (!base || !appId) return true
  try {
    await wooviApiRequest(base, appId, `/api/v1/subscriptions/${encodeURIComponent(previous)}/cancel`, {
      method: 'POST',
    }, options.fetchImpl ?? fetch) as WooviRecord
  } catch (cancelError) {
    // The player is already on the new mandate. A stale old mandate is a billing cleanup, not an outage.
    console.warn('[patron-upgrade] old mandate cancel failed',
      errorMessage(cancelError))
  }
  return true
}

/** The handler the Woovi entry points pass to `processWooviPayment`. */
export function patronUpgradeHandler(db: BillingDbClient) {
  return async (context: WooviUpgradeContext): Promise<void> => {
    if (context.upgradeFrom === 'card') {
      const apiKey = Deno.env.get('ASAAS_API_KEY') ?? ''
      if (!apiKey) throw new Error('asaas-not-configured')
      await upgradeAsaasSubscriptionToPatron(
        db,
        context.userId,
        apiKey,
        BR_CHECKOUT_PLANS['patron-card'],
      )
      return
    }
    await startWooviMandateSwap(db, context.userId)
  }
}
