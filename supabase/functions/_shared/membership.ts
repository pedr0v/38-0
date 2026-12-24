import type { BillingAttemptStatus } from './billingAudit.ts'
import type { BillingDbClient, BillingGrantRpcClient } from './billing.ts'
import {
  brPlanFromAmount,
  brPlanFromKey,
  BR_CHECKOUT_PLANS,
  LIFETIME_UNTIL,
  type BrCheckoutPlan,
  type MembershipTier,
} from './brPlans.ts'
import { sendGa4Purchase, type Ga4PurchaseArgs } from './ga4.ts'
import {
  membershipCycleOf,
  reportMembershipChange,
  type MembershipPurchaseDetails,
  type MembershipSnapshot,
} from './membershipAnalytics.ts'
import { factTimestamp, posthogEnabled, runInBackground } from './posthog.ts'
import { recordReferralPayment, referralPaymentFromAudit, reverseReferralPayment } from './referralBilling.ts'
import { errorName } from './errorLabel.ts'

export type BillingProvider = 'stripe' | 'asaas' | 'abacatepay' | 'woovi' | 'apple' | 'google'
export type ApplyBillingEventResult = 'applied' | 'duplicate' | 'preserved'

type Row = Record<string, unknown>

export type MembershipTierName = 'free' | MembershipTier

export interface Membership {
  active: boolean
  until: string | null
  provider: BillingProvider | null
  /** Patrono is a second, additive clock. An active patron is always an active member. */
  patron: boolean
  patronUntil: string | null
  tier: MembershipTierName
  lifetimeMember: boolean
  lifetimePatron: boolean
}

const LIFETIME_UNTIL_MS = Date.parse(LIFETIME_UNTIL)

/** True when the clock holds the lifetime timestamp the grant writes. */
export function isLifetimeUntil(value: unknown): boolean {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) && parsed === LIFETIME_UNTIL_MS
}

export interface AttemptRow extends Row {
  attempt_key: string
  status: BillingAttemptStatus
}

export type PurchaseArgs = Ga4PurchaseArgs

export interface BillingEventPlan {
  accessMs: number
  renewsAt?: string | null
  paidUntil?: string | null
}

export interface BillingEvent {
  provider: BillingProvider
  grantKey: string
  eventId?: string
  eventType: string
  /** The account the grant lands on. A gift names the recipient here. */
  userId: string
  plan?: BillingEventPlan
  expiresAt?: string | null
  paid: boolean
  /** Tier the payment grants. Defaults to `member`. */
  tier?: MembershipTier
  /** The grant sets both clocks to the lifetime timestamp. */
  lifetime?: boolean
  providerPatch?: Row
  audit: AttemptRow
  referralEligible?: boolean
  /**
   * GA4 `purchase` of the payment. Sent only when a paid event applied, after the opt-out check.
   * PostHog reads the purchase details from it whether or not the event is paid.
   */
  ga4?: PurchaseArgs
  /** PostHog hints. Analytics only: never read by the grant itself. */
  analytics?: BillingEventAnalytics
}

export interface BillingEventAnalytics {
  /** The event is a new approved payment (e.g. a Stripe period rollover). */
  renewal?: boolean
  /** Stable id of that payment. Hashed into the PostHog uuid, never sent as a property. */
  paymentKey?: string
  /** Time of the fact when the audit row has none (ISO, epoch s or ms). Keeps resends identical. */
  occurredAt?: string | number
  /** Purchase details when the event carries no ga4 block (e.g. a Stripe renewal). */
  cycle?: string
  amount?: number
  currency?: string
}

export interface BillingUserIds {
  userId?: string
  metadata?: Row
  externalId?: string
  externalReference?: string
  correlationId?: string
  checkoutId?: string
  paymentId?: string
  subscriptionId?: string
  customerId?: string
  appleOriginalTransactionId?: string
  googlePurchaseToken?: string
}

export interface BillingPlanIds {
  metadata?: Row
  checkoutId?: string
  paymentId?: string
  subscriptionId?: string
  customerId?: string
  amount?: number
  method?: 'card' | 'pix'
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function timestamp(value: unknown): number | undefined {
  const raw = text(value)
  if (!raw) return undefined
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

function providerOf(profile: Row | null | undefined): BillingProvider | null {
  if (!profile) return null
  if (profile.native_store_platform === 'apple' || text(profile.apple_original_transaction_id) || text(profile.apple_transaction_id)) return 'apple'
  if (profile.native_store_platform === 'google' || text(profile.google_purchase_token) || text(profile.google_order_id)) return 'google'
  if (text(profile.woovi_customer_id) || text(profile.woovi_subscription_id)) return 'woovi'
  if (text(profile.abacatepay_customer_id) || text(profile.abacatepay_subscription_id) || text(profile.abacatepay_checkout_id)) return 'abacatepay'
  if (text(profile.asaas_customer_id) || text(profile.asaas_subscription_id) || text(profile.asaas_checkout_id)) return 'asaas'
  if (text(profile.stripe_customer_id)) return 'stripe'
  return text(profile.woovi_charge_id) ? 'woovi' : null
}

export function membershipOf(profile: Row | null | undefined, now = Date.now()): Membership {
  const until = timestamp(profile?.paid_until)
  const hasNoEnd = profile?.paid_until == null
  const active = profile?.paid === true && (hasNoEnd || (until !== undefined && until > now))
  // Patrono never grants access on its own. The member clock always runs at least as long.
  const patronUntil = timestamp(profile?.patron_until)
  const patron = active && patronUntil !== undefined && patronUntil > now
  return {
    active,
    until: until === undefined ? null : new Date(until).toISOString(),
    provider: providerOf(profile),
    patron,
    patronUntil: patronUntil === undefined ? null : new Date(patronUntil).toISOString(),
    tier: patron ? 'patron' : active ? 'member' : 'free',
    lifetimeMember: active && until !== undefined && until === LIFETIME_UNTIL_MS,
    lifetimePatron: patron && patronUntil === LIFETIME_UNTIL_MS,
  }
}

/** Patrono state at an arbitrary instant. Mirrors `membershipAt` for the second clock. */
export function patronAt(profile: Row | null | undefined, atIso: string): boolean {
  if (membershipOf(profile).patron) return true
  const at = timestamp(atIso)
  const patronUntil = timestamp(profile?.patron_until)
  return at !== undefined && patronUntil !== undefined && patronUntil >= at
}

export function membershipAt(profile: Row | null | undefined, atIso: string): boolean {
  if (membershipOf(profile).active) return true
  const at = timestamp(atIso)
  if (at === undefined) return false
  const paidUntil = timestamp(profile?.paid_until)
  const renewsAt = timestamp(profile?.renews_at)
  return (paidUntil !== undefined && paidUntil >= at) || (renewsAt !== undefined && renewsAt >= at)
}

export function definedRow(row: Row): Row {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
}

function sameNativeEntitlement(row: Row, profile: Row): boolean {
  const rowPlatform = text(row.native_store_platform)
  const profilePlatform = text(profile.native_store_platform)
  if (rowPlatform && profilePlatform && rowPlatform !== profilePlatform) return false
  if (text(row.apple_original_transaction_id) && text(row.apple_original_transaction_id) === text(profile.apple_original_transaction_id)) return true
  if (text(row.google_purchase_token) && text(row.google_purchase_token) === text(profile.google_purchase_token)) return true
  return !!rowPlatform && !!profilePlatform && text(row.native_store_account_id) === text(profile.native_store_account_id)
}

export function preserveWebMembershipFields(row: Row, profile: Row): Row {
  const hasWebProvider = !!(
    text(profile.stripe_customer_id) || text(profile.asaas_customer_id) || text(profile.abacatepay_customer_id)
      || text(profile.woovi_customer_id) || text(profile.woovi_subscription_id) || text(profile.woovi_charge_id)
  )
  if (row.paid !== false || !hasWebProvider || !membershipOf(profile).active) return row
  const preserved = { ...row }
  delete preserved.paid
  delete preserved.paid_until
  delete preserved.renews_at
  return preserved
}

export function preserveNewerNativeEntitlementFields(row: Row, profile: Row, now = Date.now()): Row {
  const incomingExpiry = timestamp(row.native_subscription_expires_at) ?? timestamp(row.paid_until)
  const currentExpiry = timestamp(profile.native_subscription_expires_at) ?? timestamp(profile.paid_until)
  if (!sameNativeEntitlement(row, profile)) return row
  const incomingProduct = text(row.native_subscription_product_id)
  const currentProduct = text(profile.native_subscription_product_id)
  const productChanged = !!incomingProduct && !!currentProduct && incomingProduct !== currentProduct
  const incomingPurchase = timestamp(row.native_subscription_purchased_at)
  const currentPurchase = timestamp(profile.native_subscription_purchased_at)
  // An immediate StoreKit upgrade can have a shorter new period. Compare the signed purchase
  // dates when the product changes; comparing expiry alone would reject an approved upgrade.
  const olderProduct = productChanged && !!incomingPurchase && !!currentPurchase && incomingPurchase < currentPurchase
  const newerProduct = productChanged && !!incomingPurchase && (!currentPurchase || incomingPurchase > currentPurchase)
  const olderExpiry = !!incomingExpiry && !!currentExpiry && incomingExpiry < currentExpiry && currentExpiry > now && profile.paid === true
  if (!olderProduct && (!olderExpiry || newerProduct)) return row

  const preserved = { ...row }
  for (const field of [
    'paid',
    'paid_until',
    'renews_at',
    'native_subscription_product_id',
    'native_subscription_status',
    'native_subscription_renews',
    'native_subscription_expires_at',
    'native_subscription_purchased_at',
    'patron_until',
    'native_store_platform',
    'native_store_account_id',
    'apple_original_transaction_id',
    'google_purchase_token',
    'apple_transaction_id',
    'google_order_id',
  ]) delete preserved[field]
  return preserved
}

function uuidPrefix(value: unknown): string | undefined {
  const id = text(value)?.split(':')[0]
  return id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : undefined
}

export interface ResolveBillingUserOptions {
  /**
   * Throw when a lookup fails, instead of reading the failure as "no user". A caller that answers a
   * payment with "no user" for good (asaas-webhook) must not take a database error for that answer.
   * A table or column that does not exist still reads as no user, as it always did.
   */
  throwOnLookupError?: boolean
}

export async function resolveBillingUser(
  db: BillingDbClient,
  provider: BillingProvider,
  ids: BillingUserIds,
  options: ResolveBillingUserOptions = {},
): Promise<string | undefined> {
  const lookupFailed = (what: string, error: { code?: string }) => {
    if (options.throwOnLookupError) throw new Error(`billing-user-lookup-failed:${what}:${error.code ?? 'unknown'}`)
  }
  const metadataUser = text(ids.metadata?.userId) ?? text(ids.metadata?.user_id)
  let userId = text(ids.userId) ?? metadataUser
  if (!userId && provider === 'asaas') userId = text(ids.externalReference)
  if (!userId && provider === 'abacatepay') userId = uuidPrefix(ids.externalId)
  if (!userId && provider === 'woovi') {
    const parts = text(ids.correlationId)?.split(':') ?? []
    userId = parts.length === 2 && uuidPrefix(parts[0]) && uuidPrefix(parts[1]) ? parts[0] : undefined
  }
  if (userId) return userId

  if (provider === 'asaas' && ids.checkoutId) {
    const { data, error } = await db.from('asaas_checkout_sessions')
      .select('user_id')
      .eq('checkout_id', ids.checkoutId)
      .maybeSingle()
    if (error && error.code !== '42P01') {
      lookupFailed('asaas_checkout_sessions', error)
      console.warn('[membership] Asaas checkout user lookup failed', JSON.stringify(error))
    }
    userId = text(data?.user_id)
  }

  const attemptIds: Array<[string, string | undefined]> = [
    ['checkout_id', ids.checkoutId],
    ['payment_id', ids.paymentId],
    ['subscription_id', ids.subscriptionId],
    ['customer_id', ids.customerId],
  ]
  for (const [column, value] of attemptIds) {
    if (userId || !value) continue
    const { data, error } = await db.from('billing_attempts')
      .select('user_id')
      .eq('provider', provider)
      .eq(column, value)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error && error.code !== '42P01') {
      lookupFailed(`billing_attempts.${column}`, error)
      console.warn('[membership] billing attempt user lookup failed', provider, column, JSON.stringify(error))
    }
    userId = text(data?.user_id)
  }

  const profileIds: Array<[string, string | undefined]> = provider === 'asaas'
    ? [
        ['asaas_checkout_id', ids.checkoutId],
        ['asaas_subscription_id', ids.subscriptionId],
        ['asaas_customer_id', ids.customerId],
      ]
    : provider === 'abacatepay'
      ? [
          ['abacatepay_checkout_id', ids.checkoutId],
          ['abacatepay_subscription_id', ids.subscriptionId],
          ['abacatepay_customer_id', ids.customerId],
        ]
      : provider === 'woovi'
        ? [
            ['woovi_charge_id', ids.paymentId],
            ['woovi_subscription_id', ids.subscriptionId],
            ['woovi_customer_id', ids.customerId],
          ]
      : provider === 'apple'
        ? [['apple_original_transaction_id', ids.appleOriginalTransactionId]]
        : provider === 'google'
          ? [['google_purchase_token', ids.googlePurchaseToken]]
          : [['stripe_customer_id', ids.customerId]]
  for (const [column, value] of profileIds) {
    if (userId || !value) continue
    const { data, error } = await db.from('profiles').select('id').eq(column, value).maybeSingle()
    if (error && error.code !== '42703') {
      lookupFailed(`profiles.${column}`, error)
      console.warn('[membership] profile user lookup failed', provider, column, JSON.stringify(error))
    }
    userId = text(data?.id)
  }
  return userId
}

export async function resolveBillingPlan(
  db: BillingDbClient,
  provider: 'asaas' | 'abacatepay' | 'woovi',
  ids: BillingPlanIds,
): Promise<BrCheckoutPlan> {
  const metadataPlan = brPlanFromKey(ids.metadata?.plan)
  if (metadataPlan) return metadataPlan
  const attemptIds: Array<[string, string | undefined]> = [
    // The payment's own row wins: a later event of the same payment (PAYMENT_RECEIVED after
    // PAYMENT_CONFIRMED) keeps the plan that payment was sold as.
    ['payment_id', ids.paymentId],
    // A promo subscription renews on the full-price plan once its first cycle is paid
    // (`membershipRails.ts` writes this row when it moves the subscription's price).
    ['attempt_key', ids.subscriptionId ? `plan-switch:${ids.subscriptionId}` : undefined],
    ['checkout_id', ids.checkoutId],
    ['subscription_id', ids.subscriptionId],
    ['customer_id', ids.customerId],
  ]
  for (const [column, value] of attemptIds) {
    if (!value) continue
    const { data, error } = await db.from('billing_attempts')
      .select('plan')
      .eq('provider', provider)
      .eq(column, value)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error && error.code !== '42P01') console.warn('[membership] billing plan lookup failed', provider, column, JSON.stringify(error))
    const plan = brPlanFromKey(data?.plan)
    if (plan) return plan
  }
  return brPlanFromAmount(ids.amount, ids.method) ?? BR_CHECKOUT_PLANS.card
}

function attemptRow(provider: BillingProvider, attempt: AttemptRow): Record<string, unknown> {
  const currency = attempt.currency ?? (provider === 'asaas' || provider === 'abacatepay' || provider === 'woovi' ? 'BRL' : undefined)
  return definedRow({ ...attempt, provider, currency, updated_at: attempt.updated_at ?? new Date().toISOString() })
}

async function upsertBillingAttempt(
  db: BillingDbClient,
  provider: BillingProvider,
  attempt: AttemptRow,
): Promise<{ code?: string } | null> {
  const { error } = await db.from('billing_attempts').upsert(attemptRow(provider, attempt), { onConflict: 'provider,attempt_key' })
  return error ?? null
}

export async function recordBillingAttempt(
  db: BillingDbClient,
  provider: BillingProvider,
  attempt: AttemptRow,
): Promise<void> {
  try {
    const error = await upsertBillingAttempt(db, provider, attempt)
    if (error?.code === '42P01') console.warn('[membership] billing_attempts missing; billing audit is incomplete', provider)
    else if (error) console.warn('[membership] billing attempt write failed', provider, JSON.stringify(error))
  } catch (error) {
    console.warn('[membership] billing attempt write failed', provider, String(error))
  }
}

/**
 * `recordBillingAttempt` for the event that creates a charge. It can come after the charge was paid,
 * refunded or closed (a queue that stopped and goes on), and what it says is then old: an
 * `approved`, `canceled` or `rejected` row stays as it is. Each write checks that by itself, so a
 * payment recorded between the two is kept too.
 */
export async function recordCreatedAttempt(
  db: BillingDbClient,
  provider: BillingProvider,
  attempt: AttemptRow,
): Promise<void> {
  try {
    const row = attemptRow(provider, attempt)
    const table = () => db.from('billing_attempts')
    const { data, error } = await table().update(row)
      .eq('provider', provider)
      .eq('attempt_key', attempt.attempt_key)
      .in('status', ['started', 'error', 'ignored'])
      .select('attempt_key')
    const failed = error ?? (data?.length ? null
      : (await table().upsert(row, { onConflict: 'provider,attempt_key', ignoreDuplicates: true })).error)
    if (failed) console.warn('[membership] billing attempt write failed', provider, JSON.stringify(failed))
  } catch (error) {
    console.warn('[membership] billing attempt write failed', provider, String(error))
  }
}

/**
 * The same write as `recordBillingAttempt`, for a caller whose answer depends on the row being there:
 * a failed write throws (asaas-webhook answers a failed event as received only once its failure is
 * on a row).
 */
export async function writeBillingAttempt(
  db: BillingDbClient,
  provider: BillingProvider,
  attempt: AttemptRow,
): Promise<void> {
  const error = await upsertBillingAttempt(db, provider, attempt)
  if (error) throw new Error(`billing-attempt-write-failed:${error.code ?? 'unknown'}`)
}

export interface BillingEntitlementGrant {
  provider: 'asaas' | 'abacatepay' | 'woovi'
  grantKey: string
  eventId?: string
  eventType: string
  userId: string
  accessMs: number
  renewsAt?: string | null
  tier?: MembershipTier
  lifetime?: boolean
  profilePatch?: Record<string, string | undefined>
}

export async function grantBillingEntitlement(
  db: BillingGrantRpcClient,
  grant: BillingEntitlementGrant,
): Promise<boolean> {
  const accessSeconds = Math.ceil(grant.accessMs / 1000)
  if (!Number.isSafeInteger(accessSeconds) || accessSeconds <= 0) throw new Error('invalid-access-period')
  const patch = Object.fromEntries(
    Object.entries(grant.profilePatch ?? {}).filter((entry): entry is [string, string] => !!entry[1]),
  )
  const { data, error } = await db.rpc('grant_billing_entitlement', {
    p_provider: grant.provider,
    p_grant_key: grant.grantKey,
    p_event_id: grant.eventId ?? null,
    p_event_type: grant.eventType,
    p_user_id: grant.userId,
    p_access_seconds: accessSeconds,
    p_renews_at: grant.renewsAt ?? null,
    p_profile_patch: patch,
    p_tier: grant.tier ?? 'member',
    p_lifetime: grant.lifetime === true,
  })
  if (error) throw new Error(error.message ?? error.code ?? 'billing-grant-failed')
  return data === true
}

/** Longest a grant waits for the PostHog-only profile read. */
export const MEMBERSHIP_SNAPSHOT_TIMEOUT_MS = 300
/**
 * Budget of the post-grant read that stamps membership_activated with member_since. It runs in
 * the background (the reply never waits for it), so it can wait longer than the pre-grant read:
 * the longer it waits, the more often two racing first payments send the same timestamp too.
 */
export const MEMBERSHIP_AFTER_GRANT_TIMEOUT_MS = 3000

/**
 * Membership state for the PostHog lifecycle events. Returns null (event skipped) when PostHog is
 * off or the read fails: analytics never blocks or fails a grant.
 */
export async function readMembershipSnapshot(
  db: BillingDbClient,
  userId: string,
  timeoutMs = MEMBERSHIP_SNAPSHOT_TIMEOUT_MS,
): Promise<MembershipSnapshot | null> {
  if (!posthogEnabled() || !userId) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const read = db.from('profiles')
      .select('member_since,paid,paid_until,patron_until,apple_transaction_id,google_order_id')
      .eq('id', userId)
      .maybeSingle()
    // A slow read only skips the event: the grant never waits more than this for analytics.
    const timedOut = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs) })
    const settled = await Promise.race([Promise.resolve(read), timedOut])
    if (!settled) {
      console.warn('[posthog] membership snapshot read timed out')
      return null
    }
    const { data, error } = settled
    if (error) {
      console.warn('[posthog] membership snapshot read failed', error.code ?? 'unknown')
      return null
    }
    const profile = (data ?? {}) as Row
    const membership = membershipOf(profile)
    return {
      memberSince: text(profile.member_since) ?? null,
      active: membership.active,
      tier: membership.tier,
      nativeTransactionId: text(profile.apple_transaction_id) ?? text(profile.google_order_id) ?? null,
    }
  } catch (e) {
    console.warn('[posthog] membership snapshot read failed', errorName(e))
    return null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

const STRIPE_CHECKOUT_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded'])

function purchaseDetails(event: BillingEvent): MembershipPurchaseDetails {
  const native = event.provider === 'apple' || event.provider === 'google'
  const product = native ? text(event.providerPatch?.native_subscription_product_id) : text(event.audit.plan)
  const brPlan = native ? undefined : brPlanFromKey(event.audit.plan)
  const auditAmount = typeof event.audit.amount === 'number' ? event.audit.amount : undefined
  return {
    product,
    tier: event.tier ?? brPlan?.tier ?? 'member',
    cycle: event.ga4?.cycle ?? brPlan?.cycle ?? event.analytics?.cycle ?? membershipCycleOf(product, event.lifetime),
    method: event.ga4?.method ?? brPlan?.method ?? (native ? event.provider : event.provider === 'stripe' ? 'card' : undefined),
    amount: event.ga4?.value ?? auditAmount ?? event.analytics?.amount,
    currency: event.ga4?.currency ?? text(event.audit.currency) ?? event.analytics?.currency ?? (brPlan ? 'BRL' : undefined),
    gift: !!text(event.audit.beneficiary_user_id),
    lifetime: event.lifetime === true,
  }
}

/**
 * Time of the billing fact for PostHog: the provider's own time, never the time of the send, so a
 * resent event is identical. Order: explicit hint, audit row time, Stripe event time, store
 * purchase time (grants) or a past store expiry (removals).
 */
export function billingEventFactTime(event: BillingEvent, nowMs = Date.now()): string | undefined {
  const patch = event.providerPatch ?? {}
  const nativeExpiry = factTimestamp(patch.native_subscription_expires_at)
  return factTimestamp(
    event.analytics?.occurredAt,
    event.audit.created_at,
    patch.stripe_event_created_at,
    event.paid ? patch.native_subscription_purchased_at : undefined,
    !event.paid && nativeExpiry && Date.parse(nativeExpiry) <= nowMs ? nativeExpiry : undefined,
  )
}

async function reportBillingEvent(
  db: BillingDbClient,
  event: BillingEvent,
  result: ApplyBillingEventResult,
  before: MembershipSnapshot | null,
): Promise<void> {
  try {
    if (!before) return
    const native = event.provider === 'apple' || event.provider === 'google'
    const nativeTx = native
      ? text(event.providerPatch?.apple_transaction_id) ?? text(event.providerPatch?.google_order_id)
      : undefined
    const renewal = event.analytics?.renewal === true
      || event.provider === 'asaas' || event.provider === 'abacatepay' || event.provider === 'woovi'
      || (event.provider === 'stripe' && STRIPE_CHECKOUT_EVENTS.has(event.eventType) && !before.active)
      || (native && !!nativeTx && nativeTx !== before.nativeTransactionId)
    const applied = event.paid ? result === 'applied' : result !== 'duplicate'
    const after = !event.paid && applied && before.active ? await readMembershipSnapshot(db, event.userId) : null
    await reportMembershipChange(db, {
      provider: event.provider,
      userId: event.userId,
      eventType: event.eventType,
      paid: event.paid,
      applied,
      before,
      after,
      renewal,
      paymentKey: event.analytics?.paymentKey ?? nativeTx ?? text(event.audit.payment_id) ?? event.grantKey,
      providerStatus: text(event.audit.provider_status),
      details: purchaseDetails(event),
    }, {
      timestamp: billingEventFactTime(event),
      readAfterGrant: () => readMembershipSnapshot(db, event.userId, MEMBERSHIP_AFTER_GRANT_TIMEOUT_MS),
    })
  } catch (e) {
    console.warn('[posthog] membership event skipped', errorName(e))
  }
}

async function applyRpcEvent(db: BillingDbClient, event: BillingEvent): Promise<ApplyBillingEventResult> {
  const stripe = event.provider === 'stripe'
  const accessSeconds = stripe ? 0 : Math.ceil((event.plan?.accessMs ?? 0) / 1000)
  if (!stripe && (!Number.isSafeInteger(accessSeconds) || accessSeconds <= 0)) throw new Error('invalid-access-period')
  const patch = definedRow({
    ...event.providerPatch,
    _membership_paid: stripe ? event.paid : undefined,
    _stripe_event_created_at: stripe ? event.providerPatch?.stripe_event_created_at : undefined,
    _membership_paid_until: event.provider === 'woovi' ? event.plan?.paidUntil : undefined,
  })
  const { data, error } = await db.rpc('grant_billing_entitlement', {
    p_provider: event.provider,
    p_grant_key: event.grantKey,
    p_event_id: event.eventId ?? null,
    p_event_type: event.eventType,
    p_user_id: event.userId,
    p_access_seconds: accessSeconds,
    p_renews_at: event.plan?.renewsAt ?? event.expiresAt ?? null,
    p_profile_patch: patch,
    p_tier: event.tier ?? 'member',
    p_lifetime: event.lifetime === true,
  })
  if (error) throw new Error(error.message ?? error.code ?? 'billing-grant-failed')
  return data === true ? 'applied' : 'duplicate'
}

async function applyNativeEvent(db: BillingDbClient, event: BillingEvent): Promise<ApplyBillingEventResult> {
  if (!event.expiresAt) throw new Error('missing-native-expiry')
  const { data, error: readError } = await db.from('profiles')
    .select('paid,paid_until,patron_until,stripe_customer_id,asaas_customer_id,abacatepay_customer_id,woovi_customer_id,woovi_subscription_id,woovi_charge_id,native_store_platform,native_store_account_id,native_subscription_product_id,native_subscription_expires_at,native_subscription_purchased_at,apple_original_transaction_id,google_purchase_token')
    .eq('id', event.userId)
    .maybeSingle()
  if (readError) throw new Error(readError.message ?? readError.code ?? 'billing-profile-read-failed')
  const profile = data ?? {}
  const hasWebProvider = !!(
    text(profile.stripe_customer_id) || text(profile.asaas_customer_id) || text(profile.abacatepay_customer_id)
    || text(profile.woovi_customer_id) || text(profile.woovi_subscription_id) || text(profile.woovi_charge_id)
  )
  const webExpiry = timestamp(profile.paid_until)
  const nativeExpiry = timestamp(event.expiresAt)
  const paidUntil = event.paid && hasWebProvider && profile.paid === true && webExpiry && nativeExpiry
    ? new Date(Math.max(webExpiry, nativeExpiry)).toISOString()
    : event.expiresAt
  const priorPatronExpiry = timestamp(profile.patron_until)
  const patronUntil = event.paid && event.tier === 'patron' && nativeExpiry
    ? new Date(Math.max(priorPatronExpiry ?? 0, nativeExpiry)).toISOString()
    : undefined
  const incoming = definedRow({
    id: event.userId,
    paid: event.paid,
    paid_until: paidUntil,
    renews_at: event.expiresAt,
    patron_until: patronUntil,
    native_store_platform: event.provider,
    ...event.providerPatch,
  })
  const row = preserveWebMembershipFields(preserveNewerNativeEntitlementFields(incoming, profile), profile)
  const preserved = !Object.prototype.hasOwnProperty.call(row, 'paid')
    || (Object.prototype.hasOwnProperty.call(incoming, 'native_subscription_expires_at')
      && !Object.prototype.hasOwnProperty.call(row, 'native_subscription_expires_at'))
  const { error } = await db.from('profiles').upsert(row, { onConflict: 'id' })
  if (error) throw new Error(error.message ?? error.code ?? 'billing-profile-write-failed')
  return preserved ? 'preserved' : 'applied'
}

export async function applyBillingEvent(db: BillingDbClient, event: BillingEvent): Promise<ApplyBillingEventResult> {
  // PostHog only: who was already a member, read alongside the audit write so the grant does not
  // wait for it twice. Null (no read) when PostHog is off; never throws.
  const beforeRead = readMembershipSnapshot(db, event.userId)
  await recordBillingAttempt(db, event.provider, definedRow({
    ...event.audit,
    user_id: event.audit.user_id ?? event.userId,
    event_id: event.audit.event_id ?? event.eventId,
    event_type: event.audit.event_type ?? event.eventType,
  }) as AttemptRow)

  const before = await beforeRead
  let result: ApplyBillingEventResult
  if (event.provider === 'apple' || event.provider === 'google') {
    result = await applyNativeEvent(db, event)
  } else if (event.provider === 'stripe' || event.paid) {
    result = await applyRpcEvent(db, event)
  } else {
    const patch = definedRow(event.providerPatch ?? {})
    if (!Object.keys(patch).length) return 'preserved'
    const { error } = await db.from('profiles').update(patch).eq('id', event.userId)
    if (error) console.warn('[membership] billing cancellation patch failed', event.provider, JSON.stringify(error))
    result = 'preserved'
  }

  if (event.paid && (result === 'applied' || result === 'duplicate')) {
    const referral = referralPaymentFromAudit(event.provider, event.audit.user_id as string ?? event.userId, event.eventType, event.audit, event.referralEligible)
    if (referral) await recordReferralPayment(db, referral)
    else if (event.audit.status === 'approved' && (
      (event.provider === 'stripe' && ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.eventType)
        && event.audit.provider_status === 'paid')
      || (event.provider === 'abacatepay' && ['checkout.completed', 'subscription.completed'].includes(event.eventType))
      || (event.provider === 'woovi' && !event.audit.beneficiary_user_id)
    )) console.warn('[referral] paid event lacks a verified amount or stable payment id', event.provider, event.audit.attempt_key)
  }
  if (!event.paid && ['REFUND', 'REVOKE', 'VOIDED_PURCHASE', 'SUBSCRIPTION_REVOKED'].includes(event.eventType)) {
    await reverseReferralPayment(db, event.provider,
      typeof event.audit.payment_id === 'string' ? event.audit.payment_id : event.audit.subscription_id as string | undefined,
      event.eventType)
  }
  // Background, after the player's opt-out check (fail-closed); the reply never waits for it.
  if (event.paid && result === 'applied' && event.ga4) void sendGa4Purchase(db, event.ga4)
  // Fire and forget: the reply never waits for the post-removal read or the PostHog send.
  runInBackground(reportBillingEvent(db, event, result, before))
  return result
}
