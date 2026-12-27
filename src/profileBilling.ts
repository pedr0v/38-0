import type { BillingProvider } from './billing'
import { brasiliaDaysUntil } from './memberTrialDates'
import { isLifetimeUntil } from './membershipTiers'

type BillingProfile = Record<string, unknown>

/** A recurring website rail that still charges: the provider and its subscription on the profile. */
export type LiveRecurringRail = 'woovi' | 'asaas' | 'abacatepay'

/**
 * The recurring rail of the profile that still charges, in the order of SQL
 * `membership_subscription_rail` (0118), which "Minha assinatura" shows: a live PIX Automático
 * authorization first, then the card subscription (Asaas), then AbacatePay. A rail is live while its
 * subscription id is on the profile and its `*_canceled` flag is not true. Null when none is.
 */
export function liveRecurringRail(data: BillingProfile): LiveRecurringRail | null {
  if (data.woovi_subscription_id && data.woovi_canceled !== true) return 'woovi'
  if (data.asaas_subscription_id && data.asaas_canceled !== true) return 'asaas'
  if (data.abacatepay_subscription_id && data.abacatepay_canceled !== true) return 'abacatepay'
  return null
}

/** A paid period a card can resume after: it has an end, on a later Brasília day than today. */
function endsAfterToday(until: unknown): boolean {
  const end = typeof until === 'string' ? Date.parse(until) : NaN
  return Number.isFinite(end) && !isLifetimeUntil(until) && brasiliaDaysUntil(end, Date.now()) > 0
}

/** The Patrono period is over, or ends today, and the Membro access goes on past today. */
export function memberOutlivesPatron({ paid, paidUntil, patronUntil }: {
  paid: boolean
  paidUntil?: string | null
  patronUntil?: string | null
}): boolean {
  return paid && !!patronUntil && !isLifetimeUntil(patronUntil) && !endsAfterToday(patronUntil)
    && (!paidUntil || isLifetimeUntil(paidUntil) || endsAfterToday(paidUntil))
}

export function billingStateFromProfile(
  data: BillingProfile,
  isPaid: boolean,
  nativeSubscriptionRenews = data.native_subscription_renews !== false,
): {
  provider: BillingProvider | null
  subscriptionActive: boolean
  subscriptionCanceled: boolean
  subscriptionReactivatable: boolean
} {
  const declaredProvider = data.billing_provider
  const explicitProvider: BillingProvider | null =
    declaredProvider === 'apple' || declaredProvider === 'google' || declaredProvider === 'woovi' ||
    declaredProvider === 'abacatepay' || declaredProvider === 'asaas' || declaredProvider === 'stripe'
      ? declaredProvider
      : null
  const liveRail = liveRecurringRail(data)
  // Keep identifier inference for profiles created before billing_provider was stored (no migration
  // creates that column, so production always infers). A store purchase comes first, like
  // native_store_platform in SQL; then the rail that still charges, in the server's order; only then
  // the first customer id found. A player who paid by card and now pays by PIX Automático is a
  // Woovi account, as on "Minha assinatura".
  const legacyProvider: BillingProvider | null =
    data.apple_original_transaction_id ? 'apple'
      : data.google_purchase_token ? 'google'
        : liveRail ? liveRail
          : data.abacatepay_customer_id ? 'abacatepay'
            : data.asaas_customer_id ? 'asaas'
              : data.stripe_customer_id ? 'stripe'
                : data.woovi_customer_id || data.woovi_subscription_id || data.woovi_charge_id ? 'woovi'
                  : null
  const provider = explicitProvider ?? legacyProvider
  const hasWooviSubscription = !!data.woovi_subscription_id
  const subscriptionActive = provider === 'woovi'
    ? hasWooviSubscription && !data.woovi_canceled
    : (!!data.asaas_subscription_id && !data.asaas_canceled) ||
      (!!data.abacatepay_subscription_id && !data.abacatepay_canceled) ||
      ((provider === 'apple' || provider === 'google') && isPaid && nativeSubscriptionRenews)

  return {
    provider,
    subscriptionActive,
    // Stripe keeps no subscription id on the profile: its renewal state is stripe_canceled (0186), set
    // when the subscription is set to end with the paid period (portal, or stripe-cancel in the apps).
    subscriptionCanceled: (provider === 'woovi' && hasWooviSubscription && !!data.woovi_canceled)
      || (provider === 'stripe' && data.stripe_canceled === true),
    // asaas-reactivate sets the profile's Asaas subscription back to ACTIVE: there must be one, paused
    // (asaas_canceled), and no other recurring rail may be charging the account. A card -> PIX
    // Automático switch (#140) removes the card subscription and leaves asaas_canceled = true next to
    // a live authorization: reactivating it fails ("Não consegui reativar agora"). Once the player
    // cancels that authorization no rail charges, and the profile reads like a paused card. Only a
    // profile with no PIX Automático authorization at all is resumable: woovi-checkout replaces the
    // card subscription it finds, so a mandate id means the card on the profile was removed. A card
    // bought after a canceled mandate and then paused shows "Gerenciar" instead: a worse screen, no
    // failing click.
    // The first charge falls on the day the access ends, so asaas-reactivate refuses an access that is
    // over, ends today or never ends. It reads the clock of the tier the card bills, which the profile
    // does not always tell: the button goes only when neither clock would do, and a refusal says why.
    subscriptionReactivatable: isPaid && (endsAfterToday(data.paid_until) || endsAfterToday(data.patron_until))
      && provider === 'asaas' && !!data.asaas_subscription_id
      && data.asaas_canceled === true && liveRail === null && !data.woovi_subscription_id,
  }
}
