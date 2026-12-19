// Scheduled downgrade from Patrono back to Membro. It mirrors the upgrade rails in
// `patronUpgrade.ts`, but every change lands at the END of the paid cycle: the player keeps the
// tier they already paid for, and only the NEXT charge moves to the member price.
import type { BillingDbClient } from './billing.ts'
import { BR_CHECKOUT_PLANS, type BrCheckoutPlan } from './brPlans.ts'
import { setAsaasSubscriptionPlan } from './asaasPayments.ts'
import {
  wooviApiBaseUrl,
  wooviApiRequest,
  wooviCorrelationId,
  wooviSubscriptionBody,
  wooviText,
  normalizeWooviCustomer,
  type WooviCustomer,
  type WooviPlan,
  type WooviRecord,
} from './woovi.ts'
import { errorMessage } from './errorLabel.ts'

export type MembershipRail = 'stripe-card' | 'asaas-card' | 'woovi-pix-recurring' | 'pix-once'
  | 'native' | 'lifetime' | 'none'

export interface ScheduleDowngradeResult {
  ok: true
  /** Where the player has to finish the change, when the rail cannot do it server-side. */
  action: 'scheduled' | 'authorize-mandate' | 'store-managed'
  effectiveAt: string | null
  /** Set when the player must authorize a replacement PIX mandate. */
  brCode?: string
  qrCodeImage?: string
  attemptId?: string
}

export interface MembershipManageDeps {
  db: BillingDbClient
  asaasApiKey?: string
  wooviApiUrl?: string
  wooviAppId?: string
  fetchImpl?: typeof fetch
}

function record(value: unknown): WooviRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as WooviRecord : {}
}

/** The member plan that replaces a patron plan on the same rail. */
export function memberPlanForRail(rail: MembershipRail): BrCheckoutPlan | null {
  if (rail === 'asaas-card' || rail === 'stripe-card') return BR_CHECKOUT_PLANS.card
  if (rail === 'woovi-pix-recurring') return BR_CHECKOUT_PLANS['pix-recurring']
  return null
}

/**
 * An Asaas subscription keeps its cycle when its price changes. A yearly Patrono subscription
 * (annual plan, or Black Friday after its first year) moves to the yearly member price, never to
 * the monthly R$10 billed once a year.
 */
async function asaasCyclePlans(db: BillingDbClient, userId: string): Promise<{ member: BrCheckoutPlan; patron: BrCheckoutPlan }> {
  const { data, error } = await db.from('profiles').select('asaas_plan').eq('id', userId).maybeSingle()
  if (error) throw new Error(error.message ?? 'asaas-profile-read-failed')
  const yearly = data?.asaas_plan === 'patron-card-annual' || data?.asaas_plan === 'card-annual'
  return yearly
    ? { member: BR_CHECKOUT_PLANS['card-annual'], patron: BR_CHECKOUT_PLANS['patron-card-annual'] }
    : { member: BR_CHECKOUT_PLANS.card, patron: BR_CHECKOUT_PLANS['patron-card'] }
}

/**
 * Asaas can change the price of a running subscription, and the change applies to the next charge
 * only. So the downgrade is a single call plus a recorded schedule.
 */
async function scheduleAsaasDowngrade(
  deps: MembershipManageDeps,
  userId: string,
  effectiveAt: string | null,
): Promise<ScheduleDowngradeResult> {
  if (!deps.asaasApiKey) throw new Error('asaas-not-configured')
  const plans = await asaasCyclePlans(deps.db, userId)
  await setAsaasSubscriptionPlan(
    deps.db,
    userId,
    deps.asaasApiKey,
    plans.member,
    deps.fetchImpl ?? fetch,
  )
  await recordPendingChange(deps.db, userId, 'member', effectiveAt)
  return { ok: true, action: 'scheduled', effectiveAt }
}

/**
 * A Woovi mandate cannot change price in place. The downgrade creates a NEW R$10 mandate whose
 * first charge falls on the current cycle end, and records it as pending. The R$30 mandate is
 * cancelled only once the replacement is active, so a player who never authorizes keeps their
 * Patrono tier and nothing breaks.
 */
async function scheduleWooviDowngrade(
  deps: MembershipManageDeps,
  userId: string,
  effectiveAt: string | null,
  attemptId: string,
  customer: WooviCustomer,
): Promise<ScheduleDowngradeResult> {
  const apiUrl = wooviApiBaseUrl(deps.wooviApiUrl)
  const appId = wooviText(deps.wooviAppId)
  if (!apiUrl || !appId) throw new Error('woovi-not-configured')

  const plan = BR_CHECKOUT_PLANS['pix-recurring'] as WooviPlan
  const correlationID = wooviCorrelationId(userId, attemptId)
  const firstCharge = effectiveAt ? new Date(effectiveAt) : new Date()
  const body = wooviSubscriptionBody(correlationID, customer, firstCharge, plan)
  const payload = await wooviApiRequest(apiUrl, appId, '/api/v1/subscriptions', {
    method: 'POST',
    body: JSON.stringify(body),
  }, deps.fetchImpl ?? fetch)

  const subscription = record(payload.subscription)
  const subscriptionId = wooviText(subscription.globalID)
  const brCode = wooviText(record(subscription.pixRecurring).emv) ?? wooviText(subscription.brCode)
  if (!subscriptionId) throw new Error('woovi-downgrade-mandate-missing')

  await recordPendingChange(deps.db, userId, 'member', effectiveAt, subscriptionId, plan.key)
  return {
    ok: true,
    action: 'authorize-mandate',
    effectiveAt,
    attemptId,
    ...(brCode ? { brCode } : {}),
    ...(wooviText(subscription.qrCodeImage) ? { qrCodeImage: wooviText(subscription.qrCodeImage) } : {}),
  }
}

async function recordPendingChange(
  db: BillingDbClient,
  userId: string,
  change: 'member' | 'patron' | null,
  effectiveAt: string | null,
  subscriptionId?: string,
  subscriptionPlan?: string,
): Promise<void> {
  const { error } = await db.rpc('membership_set_pending_plan_change', {
    p_user_id: userId,
    p_change: change,
    p_at: effectiveAt,
    p_subscription_id: subscriptionId ?? null,
    p_subscription_plan: subscriptionPlan ?? null,
  })
  if (error) throw new Error(error.message ?? 'membership-plan-change-write-failed')
}

export async function scheduleDowngrade(
  deps: MembershipManageDeps,
  input: {
    userId: string
    rail: MembershipRail
    effectiveAt: string | null
    attemptId?: string
    customer?: unknown
    email?: string
  },
): Promise<ScheduleDowngradeResult> {
  if (input.rail === 'native') {
    // Apple and Google own their own plan changes; the app must send the player to the store.
    return { ok: true, action: 'store-managed', effectiveAt: input.effectiveAt }
  }
  if (input.rail === 'asaas-card') return scheduleAsaasDowngrade(deps, input.userId, input.effectiveAt)
  if (input.rail === 'woovi-pix-recurring') {
    if (!input.attemptId) throw new Error('missing-attempt-id')
    const customer = normalizeWooviCustomer(input.customer, input.email ?? '')
    if (!customer) throw new Error('invalid-recurring-customer')
    return scheduleWooviDowngrade(deps, input.userId, input.effectiveAt, input.attemptId, customer)
  }
  // A one-off PIX patron and a Stripe patron simply stop renewing; recording the schedule is enough
  // for the page to explain what happens, and the clock lapses on its own.
  await recordPendingChange(deps.db, input.userId, 'member', input.effectiveAt)
  return { ok: true, action: 'scheduled', effectiveAt: input.effectiveAt }
}

export async function cancelDowngrade(
  deps: MembershipManageDeps,
  input: { userId: string; rail: MembershipRail },
): Promise<{ ok: true; action: 'cancelled' }> {
  const { data: profile, error } = await deps.db.from('profiles')
    .select('pending_subscription_id,pending_plan_change')
    .eq('id', input.userId)
    .maybeSingle()
  if (error) throw new Error(error.message ?? 'membership-profile-read-failed')

  // Put the card subscription back on the patron price before forgetting the schedule.
  if (input.rail === 'asaas-card' && profile?.pending_plan_change === 'member') {
    if (!deps.asaasApiKey) throw new Error('asaas-not-configured')
    const plans = await asaasCyclePlans(deps.db, input.userId)
    await setAsaasSubscriptionPlan(
      deps.db,
      input.userId,
      deps.asaasApiKey,
      plans.patron,
      deps.fetchImpl ?? fetch,
    )
  }

  // Drop the unauthorized replacement mandate so it can never start billing later.
  const pendingId = wooviText(profile?.pending_subscription_id)
  const apiUrl = wooviApiBaseUrl(deps.wooviApiUrl)
  const appId = wooviText(deps.wooviAppId)
  if (pendingId && input.rail === 'woovi-pix-recurring' && apiUrl && appId) {
    try {
      await wooviApiRequest(apiUrl, appId, `/api/v1/subscriptions/${encodeURIComponent(pendingId)}/cancel`, {
        method: 'POST',
      }, deps.fetchImpl ?? fetch)
    } catch (cancelError) {
      // The schedule is being dropped either way; a stale unauthorized mandate never charges.
      console.warn('[membership-manage] pending mandate cancel failed',
        errorMessage(cancelError))
    }
  }

  await recordPendingChange(deps.db, input.userId, null, null)
  return { ok: true, action: 'cancelled' }
}
