import { clearPendingMembershipPurchase, rememberPendingMembershipPurchase, trackEvent, trackMembershipPurchasedOnce } from './analytics'
import { getSupabase } from './lib/supabase'
import { isNativeApp, isNativeStorePreview, nativeStoreProvider } from './native'
import defaultNativeProductIds from './nativeStoreProducts.json'
import { checkoutPlanTier } from './membershipTiers'

export type NativeBillingCycle = 'monthly' | 'annual'
export type NativeBillingTier = 'member' | 'patron'

type PurchaseModule = typeof import('capacitor-plugin-cdv-purchase')

export const NATIVE_PURCHASE_SYNCED = '38-0:native-purchase-synced'

const MEMBER_GROUP = 'member'
const PRODUCT_IDS = {
  apple: {
    monthly: import.meta.env.VITE_APPLE_MEMBER_MONTHLY_ID || defaultNativeProductIds.apple.monthly,
    annual: import.meta.env.VITE_APPLE_MEMBER_ANNUAL_ID || defaultNativeProductIds.apple.annual,
    patronMonthly: import.meta.env.VITE_APPLE_PATRON_MONTHLY_ID || defaultNativeProductIds.apple.patronMonthly,
    patronAnnual: import.meta.env.VITE_APPLE_PATRON_ANNUAL_ID || defaultNativeProductIds.apple.patronAnnual,
  },
  google: {
    monthly: import.meta.env.VITE_GOOGLE_MEMBER_MONTHLY_ID || defaultNativeProductIds.google.monthly,
    annual: import.meta.env.VITE_GOOGLE_MEMBER_ANNUAL_ID || defaultNativeProductIds.google.annual,
  },
} as const

let purchaseModule: Promise<PurchaseModule> | null = null
let initializePromise: Promise<{ ok: boolean; error?: string }> | null = null
let nativeStoreUserId: string | null = null
let nativeStoreHandlersInstalled = false
let nativeStoreProductsRegisteredFor: unknown = null

// A purchase is not done when offer.order() resolves — that only means the order was placed. The
// money-critical part is the tail: approved -> verify -> verified -> finish, which crosses two edge
// functions. Applying an OTA bundle in the middle reloads the webview and the transaction is never
// acknowledged; Google auto-refunds an unacknowledged purchase after 3 days. So OTA must wait.
let purchasesInFlight = 0
let purchaseBusyUntil = 0
// An order placed by startNativeCheckout whose membership_purchased is still owed. Restores and
// launch-time receipt refreshes also reach `.verified` and must not count as a purchase.
let purchaseAwaitingAnalytics = false

// Escape hatch: an abandoned StoreKit sheet never reaches `.verified`, and without a deadline that
// device would refuse every future update — trading a refund risk for a permanently unpatchable app.
const PURCHASE_BUSY_MAX_MS = 5 * 60_000

function beginNativePurchase(): void {
  purchasesInFlight += 1
  purchaseBusyUntil = Date.now() + PURCHASE_BUSY_MAX_MS
}

function endNativePurchase(): void {
  purchasesInFlight = Math.max(0, purchasesInFlight - 1)
}

export function nativeStoreBusy(): boolean {
  if (purchasesInFlight <= 0) return false
  if (Date.now() > purchaseBusyUntil) {
    purchasesInFlight = 0
    return false
  }
  return true
}

export function setNativeStoreUserId(userId: string | null) {
  nativeStoreUserId = userId
}

function getPurchaseModule(): Promise<PurchaseModule> {
  purchaseModule ??= import('capacitor-plugin-cdv-purchase')
  return purchaseModule
}

function storeProductId(cycle: NativeBillingCycle, tier: NativeBillingTier = 'member'): string | null {
  const provider = nativeStoreProvider()
  if (!provider) return null
  if (tier === 'patron') {
    if (provider !== 'apple') return null
    return cycle === 'annual' ? PRODUCT_IDS.apple.patronAnnual : PRODUCT_IDS.apple.patronMonthly
  }
  return PRODUCT_IDS[provider][cycle]
}

async function purchasePlatform() {
  const provider = nativeStoreProvider()
  if (!provider) return null
  const { Platform } = await getPurchaseModule()
  return provider === 'apple' ? Platform.APPLE_APPSTORE : Platform.GOOGLE_PLAY
}

export function nativeBillingConfigured(): boolean {
  return (isNativeApp() || isNativeStorePreview()) && !!nativeStoreProvider()
}

export function nativePatronBillingConfigured(): boolean {
  return nativeBillingConfigured() && nativeStoreProvider() === 'apple'
}

async function ensureNativeStore(): Promise<{ ok: boolean; error?: string }> {
  if (!nativeBillingConfigured()) return { ok: false, error: 'native-billing-unavailable' }
  if (initializePromise) return initializePromise
  initializePromise = (async () => {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    const platform = await purchasePlatform()
    if (!platform) return { ok: false, error: 'native-billing-unavailable' }
    const { store, ProductType } = await getPurchaseModule()

    // The raw Supabase UUID stays inside the validator request. StoreKit/Play receive the plugin's
    // deterministic MD5-to-UUID account token, matching Google Play's obfuscated-ID guidance while
    // keeping Apple appAccountToken in valid UUID form.
    store.obfuscator = 'uuid'
    store.applicationUsername = () => nativeStoreUserId ?? undefined
    store.validator_privacy_policy = ['fraud', 'support']
    store.validator = (receipt, callback) => {
      void supabase.functions.invoke('native-store-validate', { body: { receipt } })
        .then(({ data, error }) => {
          if (error) {
            callback({ ok: false, message: error.message })
            return
          }
          callback((data as { validator?: CdvPurchase.Validator.Response.Payload } | null)?.validator ?? {
            ok: false,
            message: 'invalid-validator-response',
          })
        })
        .catch((e: unknown) => callback({ ok: false, message: e instanceof Error ? e.message : 'validator-failed' }))
    }

    if (!nativeStoreHandlersInstalled) {
      store.when()
        .approved((transaction) => { void transaction.verify() })
        .verified((receipt) => {
          void receipt.finish()
          void supabase.functions.invoke('native-store-sync', { body: {} })
            .then((result) => {
              window.dispatchEvent(new Event(NATIVE_PURCHASE_SYNCED))
              // invoke() resolves with { error } on an HTTP failure instead of rejecting: without
              // a synced entitlement this is not a purchase yet. The pending record stays, so the
              // account modal (which checks `paid` after refreshing the profile) or the next
              // successful sync of this checkout still counts it once.
              if (result?.error) return
              if (purchaseAwaitingAnalytics) {
                purchaseAwaitingAnalytics = false
                // Once per checkout (the pending record from checkout_started); AccountModal may
                // call it again after refreshing the profile, which is a no-op.
                trackMembershipPurchasedOnce()
              }
            })
            .catch(() => {})
            // Released only here, after finish() and the entitlement sync: this is the first
            // moment an OTA reload can no longer strand an unacknowledged transaction.
            .finally(() => endNativePurchase())
        })
      nativeStoreHandlersInstalled = true
    }

    if (nativeStoreProductsRegisteredFor !== platform) {
      store.register([
        { id: storeProductId('monthly')!, type: ProductType.PAID_SUBSCRIPTION, platform, group: MEMBER_GROUP },
        { id: storeProductId('annual')!, type: ProductType.PAID_SUBSCRIPTION, platform, group: MEMBER_GROUP },
        ...(nativeStoreProvider() === 'apple' ? [
          { id: storeProductId('monthly', 'patron')!, type: ProductType.PAID_SUBSCRIPTION, platform, group: MEMBER_GROUP },
          { id: storeProductId('annual', 'patron')!, type: ProductType.PAID_SUBSCRIPTION, platform, group: MEMBER_GROUP },
        ] : []),
      ])
      nativeStoreProductsRegisteredFor = platform
    }

    const errors = await store.initialize([platform])
    const firstError = errors.find(Boolean)
    if (firstError) return { ok: false, error: firstError.message ?? firstError.code?.toString() ?? 'store-init-failed' }
    return { ok: true }
  })()
  const result = await initializePromise.catch((e: unknown) => {
    initializePromise = null
    return { ok: false, error: e instanceof Error ? e.message : 'store-init-failed' }
  })
  if (!result.ok) initializePromise = null
  return result
}

async function registerNativeStoreAccount(): Promise<{ ok: boolean; error?: string }> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { error } = await supabase.functions.invoke('native-store-sync', { body: {} })
  return error ? { ok: false, error: error.message } : { ok: true }
}

export async function nativePriceLabel(cycle: NativeBillingCycle, tier: NativeBillingTier = 'member'): Promise<string | null> {
  const ready = await ensureNativeStore()
  if (!ready.ok) return null
  const platform = await purchasePlatform()
  const id = storeProductId(cycle, tier)
  if (!platform || !id) return null
  const { store } = await getPurchaseModule()
  let product = store.get(id, platform)
  if (!product?.pricing?.price) {
    await store.update()
    product = store.get(id, platform)
  }
  return product?.pricing?.price ?? null
}

// checkout_started / membership_purchased for store purchases (provider apple or google, method
// app_store or google_play), from every caller: billing.ts and the account modal's direct path.
// The account modal names only a cycle, so the plan key is built here, the same for both callers:
// `native-patron-monthly` is the key the plans page sells the store Patrono by, and the Membro
// product gets the same shape (`native-member-monthly`).
function trackNativeCheckoutStarted(cycle: NativeBillingCycle, tier: NativeBillingTier, product: 'membership' | 'gift'): void {
  const provider = nativeStoreProvider()
  if (!provider) return
  const method = provider === 'apple' ? 'app_store' : 'google_play'
  const plan = `native-${tier}-${cycle}`
  trackEvent('checkout_started', { provider, cycle, method, plan, tier: checkoutPlanTier(plan) }, { product })
  rememberPendingMembershipPurchase({ provider, cycle, method, product })
  purchaseAwaitingAnalytics = true
}

export async function startNativeCheckout(
  cycle: NativeBillingCycle,
  userId: string | null,
  tier: NativeBillingTier = 'member',
  analyticsProduct: 'membership' | 'gift' = 'membership',
): Promise<{ ok: boolean; error?: string }> {
  setNativeStoreUserId(userId)
  const ready = await ensureNativeStore()
  if (!ready.ok) return ready
  const platform = await purchasePlatform()
  const id = storeProductId(cycle, tier)
  if (!platform || !id) return { ok: false, error: 'native-product-missing' }
  const { store } = await getPurchaseModule()
  const product = store.get(id, platform)
  const offer = product?.getOffer()
  if (!product || !offer) return { ok: false, error: 'native-product-unavailable' }
  const registered = await registerNativeStoreAccount()
  if (!registered.ok) return registered
  trackNativeCheckoutStarted(cycle, tier, analyticsProduct)
  beginNativePurchase()
  const error = await offer.order()
  // On failure no approved/verified chain will ever run, so release immediately rather than
  // making the device wait out the deadline before it can accept an update.
  if (error) {
    purchaseAwaitingAnalytics = false
    // A failed or cancelled order must not leave a pending record that a later, unrelated payment
    // (e.g. a Pix confirmation in the account modal) would be attributed to.
    clearPendingMembershipPurchase()
    endNativePurchase()
    return { ok: false, error: error.message ?? error.code?.toString() ?? 'native-order-failed' }
  }
  return { ok: true }
}

export async function restoreNativePurchases(userId?: string | null): Promise<{ ok: boolean; error?: string }> {
  if (userId !== undefined) setNativeStoreUserId(userId)
  const ready = await ensureNativeStore()
  if (!ready.ok) return ready
  const { store } = await getPurchaseModule()
  // Restore is held only for the duration of the call. Unlike a fresh order there is no new money
  // in flight, and a restore that finds nothing never fires `.verified` — holding past the call
  // would block updates until the deadline for the commonest outcome.
  beginNativePurchase()
  const error = await store.restorePurchases().finally(() => endNativePurchase())
  return error ? { ok: false, error: error.message ?? error.code?.toString() ?? 'restore-failed' } : { ok: true }
}

export async function syncNativePurchases(userId?: string | null): Promise<{ ok: boolean; error?: string }> {
  if (userId !== undefined) setNativeStoreUserId(userId)
  const ready = await ensureNativeStore()
  if (!ready.ok) return ready
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { store } = await getPurchaseModule()
  await store.update()
  return registerNativeStoreAccount()
}

export async function manageNativeSubscription(): Promise<{ ok: boolean; error?: string }> {
  const ready = await ensureNativeStore()
  if (!ready.ok) return ready
  const platform = await purchasePlatform()
  const { store } = await getPurchaseModule()
  const error = await store.manageSubscriptions(platform ?? undefined)
  return error ? { ok: false, error: error.message ?? error.code?.toString() ?? 'manage-failed' } : { ok: true }
}
