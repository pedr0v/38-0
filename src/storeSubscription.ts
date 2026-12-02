// A member who pays in the App Store or Google Play, seen from the website. While that store
// subscription may still charge, the server refuses every website plan for the account itself (0184,
// `membership_store_subscription_renews`), because the store would keep charging next to it, and the
// site offers none: no Patrono upgrade, no lifetime promo, no Black Friday price. It says where the
// plan changes instead. A gift for another account still sells.
//
// Kept apart from membershipCopy.ts on purpose: offerErrors.ts (and through it src/billing.ts) reads
// the text, and this module only needs i18n.
import { L } from './i18n'

/**
 * Whether the account's store subscription may still charge: a member whose store entitlement has not
 * expired and whose store has not ended it. Google Play reports the renewal on every notification,
 * and a canceled one no longer charges. An App Store subscription counts while it runs and was not
 * refunded, whatever `native_subscription_renews` says: the player can turn the renewal back on in
 * the App Store until the period ends, and the column is as fresh as the last answer of the App Store
 * (supabase/functions/_shared/appleRenewal.ts; a row written before that rule may hold the false of
 * an old expiry). The plan chip and the "your Patrono ends" notice read the column
 * (`billingStateFromProfile`); this rule decides whether the website may sell a plan next to the
 * store, so it leans to "may charge".
 * Mirrors the SQL function on the same profile columns.
 */
export function storeSubscriptionRenews(profile: Record<string, unknown>, isPaid: boolean, now = Date.now()): boolean {
  const expires = typeof profile.native_subscription_expires_at === 'string'
    ? Date.parse(profile.native_subscription_expires_at)
    : NaN
  if (!isPaid || !Number.isFinite(expires) || expires <= now) return false
  if (profile.native_store_platform === 'apple') return profile.native_subscription_status !== 'revoked'
  if (profile.native_store_platform === 'google') return profile.native_subscription_renews !== false
  return false
}

/** Where the plan of a store subscription changes. The lead's text. */
export function storeSubscriptionCopy(): string {
  return L(
    'Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.',
    'Your subscription is managed by the App Store / Google Play. To change your plan, use the app.',
    'Tu suscripción la gestiona App Store / Google Play. Para cambiar de plan, usa la app.',
  )
}

/** Only the App Store sells Patrono, by the products whose id starts with this. */
const APP_STORE_PATRON_PRODUCT = 'ios_patron_'

/**
 * The end of the Patrono period that a store sold, or null when the store subscription of the
 * account is not a Patrono one. The store functions (native-store-validate, native-store-webhook)
 * grant the Patrono clock by this rule: an App Store product whose id starts with `ios_patron_`.
 * Google Play sells Member only. A refunded purchase (revoked) is no longer a store plan.
 */
export function storePatronPeriodEnd(profile: Record<string, unknown>): string | null {
  if (profile.native_store_platform !== 'apple' || profile.native_subscription_status === 'revoked') return null
  const product = profile.native_subscription_product_id
  if (typeof product !== 'string' || !product.startsWith(APP_STORE_PATRON_PRODUCT)) return null
  const expires = profile.native_subscription_expires_at
  return typeof expires === 'string' && Number.isFinite(Date.parse(expires)) ? expires : null
}

/**
 * Where a Patrono that a store sold is renewed. The "your Patrono ends" notice of the account drawer
 * says it when the period that ends is that one (`patronEndsInStore`), because the drawer cannot
 * renew it. Only the App Store sells Patrono, so the sentence names no other store.
 */
export function storeRenewalCopy(): string {
  return L('Gerencie a renovação na App Store.', 'Manage the renewal in the App Store.', 'Gestiona la renovación en App Store.')
}
