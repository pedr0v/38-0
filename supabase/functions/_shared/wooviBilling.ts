import type { BillingDbClient } from './billing.ts'
import { wooviAttemptStatus } from './billingAudit.ts'
import { brAccessPeriodMs, brGa4Cycle, brPlanEndsStripeRail, brPlanReplacesRails, brPlanSwitchesRail, brVisiblePeriodMs, isUpgradePlanKey } from './brPlans.ts'
import {
  applyBillingEvent,
  definedRow,
  recordBillingAttempt,
  recordCreatedAttempt,
  resolveBillingUser,
  type AttemptRow,
} from './membership.ts'
import {
  railDepsFromEnv,
  cardEndsWithMandate,
  mandateState,
  replaceCardSubscription,
  replacedRailsOf,
  replaceMembershipRails,
  replacePixMandate,
  type RailDeps,
} from './membershipRails.ts'
import { PROMO_REPEAT, promoRepeatPayment } from './promoOnce.ts'
import { announceRoomGift } from './roomGift.ts'
import { reverseReferralPayment } from './referralBilling.ts'
import { replaceStripeRail } from './stripeMemberRail.ts'
import {
  wooviInstallmentPaidAt,
  markWooviMandateCanceled,
  wooviMandateClosedByCheckout,
  wooviPaymentResult,
  wooviPlan,
  wooviPlanFromAmount,
  wooviRecurringPeriod,
  bindDeferredWooviMandate,
  wooviRecurringStartOf,
  wooviStartAppends,
  wooviText,
  type WooviPaymentResult,
  type WooviRecord,
} from './woovi.ts'
import { errorMessage } from './errorLabel.ts'

export interface WooviProcessResult {
  state: 'paid' | 'duplicate' | 'pending' | 'failed'
  eventType: string
  /** The paying account. A gift keeps the payer here and names the recipient separately. */
  userId?: string
  beneficiaryUserId?: string
  tier?: 'member' | 'patron'
  gift?: boolean
  lifetime?: boolean
  paidUntil?: string
  reason?: string
}

function record(value: unknown): WooviRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as WooviRecord : {}
}

function correlationOf(payload: unknown): string | undefined {
  const root = record(payload)
  return wooviText(root.correlationID) ?? wooviText(record(root.charge).correlationID)
}

function eventIdOf(payload: unknown): string | undefined {
  const root = record(payload)
  const charge = record(root.charge)
  return wooviText(root.globalID) ?? wooviText(charge.globalID) ?? wooviText(charge.transactionID)
}

function subscriptionIdOf(payload: unknown): string | undefined {
  const root = record(payload)
  return wooviText(root.paymentSubscriptionGlobalID) ?? wooviText(record(root.subscription).globalID)
}

/** The amount the claim stored for a per-account upgrade price, in cents. */
function upgradeAttemptCents(attempt: WooviRecord | null): number | undefined {
  const plan = wooviText(attempt?.plan)
  if (!plan || !isUpgradePlanKey(plan)) return undefined
  const amount = Number(attempt?.amount)
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : undefined
}

export async function findWooviCheckoutAttempt(db: BillingDbClient, correlationId: string): Promise<WooviRecord | null> {
  const { data, error } = await db.from('billing_attempts')
    .select('user_id,checkout_id,payment_id,customer_id,subscription_id,plan,email,tier,lifetime,beneficiary_user_id,gift_message,amount,upgrade_from,context,status,provider_status,error')
    .eq('provider', 'woovi')
    .eq('checkout_id', correlationId)
    // Poll/webhook audit rows share this correlation but do not own price or gift metadata.
    .eq('attempt_key', `attempt:${correlationId}`)
    .maybeSingle()
  if (error && error.code !== 'PGRST116') throw new Error(error.message ?? error.code ?? 'woovi-attempt-read-failed')
  return data ?? null
}

async function recordNonGrant(
  db: BillingDbClient,
  payload: unknown,
  parsed: Exclude<WooviPaymentResult, { kind: 'paid' }>,
): Promise<WooviProcessResult> {
  const correlationId = correlationOf(payload)
  const subscriptionId = subscriptionIdOf(payload)
  let attempt: WooviRecord | null = null
  if (correlationId) attempt = await findWooviCheckoutAttempt(db, correlationId)
  const effectiveSubscriptionId = subscriptionId ?? wooviText(attempt?.subscription_id)
  const userId = wooviText(attempt?.user_id) ?? await resolveBillingUser(db, 'woovi', {
    correlationId,
    subscriptionId: effectiveSubscriptionId,
  })
  const providerStatus = parsed.providerStatus
  const status = parsed.kind === 'invalid' ? 'error'
    : parsed.eventType === 'OPENPIX:CHARGE_COMPLETED' ? 'ignored'
      : wooviAttemptStatus(parsed.eventType, providerStatus)
  const eventId = eventIdOf(payload)
  // The approval and the cancellation of a mandate share its row (both are the subscription, with the
  // same `globalID`) and come in any order: a late approval leaves the cancellation on it.
  const recordEvent = parsed.eventType === 'PIX_AUTOMATIC_APPROVED' ? recordCreatedAttempt : recordBillingAttempt
  await recordEvent(db, 'woovi', definedRow({
    attempt_key: eventId ? `event:${eventId}` : `event:${parsed.eventType || 'unknown'}:${correlationId ?? 'unmapped'}`,
    status,
    user_id: userId,
    email: attempt?.email,
    checkout_id: correlationId,
    subscription_id: effectiveSubscriptionId,
    plan: attempt?.plan,
    provider_status: providerStatus,
    event_id: eventId,
    event_type: parsed.eventType,
    error: parsed.kind === 'invalid' ? parsed.reason : undefined,
  }) as AttemptRow)
  if (providerStatus === 'REFUNDED') {
    const charge = record(record(payload).charge)
    await reverseReferralPayment(db, 'woovi', wooviText(charge.globalID) ?? wooviText(charge.transactionID), parsed.eventType)
  }
  if (correlationId && status !== 'ignored') {
    const { error } = await db.from('billing_attempts').update(definedRow({
      status,
      provider_status: providerStatus,
      error: parsed.kind === 'invalid' ? parsed.reason : undefined,
      updated_at: new Date().toISOString(),
    })).eq('provider', 'woovi').eq('checkout_id', correlationId).eq('status', 'started')
    if (error) console.warn('[woovi] checkout audit update failed', error.code ?? 'unknown')
  }
  // The approval of a mandate that starts after the paid period: record it on the profile now,
  // its first payment is weeks away. The payload is the subscription itself (`globalID`).
  if (parsed.eventType === 'PIX_AUTOMATIC_APPROVED' && attempt) {
    const root = record(payload)
    await bindDeferredWooviMandate(db, {
      attempt,
      subscriptionId: effectiveSubscriptionId ?? wooviText(root.globalID),
      customerId: wooviText(record(root.customer).globalID) ?? wooviText(record(root.customer).id),
      mandateStatus: wooviText(record(root.pixRecurring).status),
    })
  }
  if (parsed.eventType === 'PIX_AUTOMATIC_REJECTED' && userId && effectiveSubscriptionId) {
    const { error } = await db.rpc('mark_woovi_subscription_canceled', {
      p_user_id: userId,
      p_subscription_id: effectiveSubscriptionId,
    })
    if (error) console.warn('[woovi] mandate cancellation update failed', error.code ?? 'unknown')
  }
  const attemptPlan = wooviPlan(attempt?.plan)
  if (correlationId && userId && attemptPlan) {
    const terminal = status === 'canceled' || status === 'rejected'
    const { error } = await db.rpc('upsert_woovi_reconcile_target', {
      p_correlation_id: correlationId,
      p_user_id: userId,
      p_plan: attemptPlan.key,
      p_provider_id: effectiveSubscriptionId ?? null,
      p_state: terminal ? 'canceled' : status === 'error' ? 'error' : 'pending',
      p_next_reconcile_at: terminal ? null : new Date(Date.now() + 15 * 60_000).toISOString(),
      p_error: parsed.kind === 'invalid' ? parsed.reason : null,
    })
    if (error && error.code !== '42P01') console.warn('[woovi] reconcile target update failed', error.code ?? 'unknown')
  }
  return parsed.kind === 'invalid'
    ? { state: 'failed', eventType: parsed.eventType, userId, reason: parsed.reason }
    : { state: 'pending', eventType: parsed.eventType, userId }
}

export interface WooviUpgradeContext {
  userId: string
  /** The rail the player is leaving: an Asaas card subscription or a Woovi PIX mandate. */
  upgradeFrom: 'card' | 'pix-recurring'
  plan: string
}

export interface WooviProcessOptions {
  /**
   * Runs after a pro-rata upgrade is granted, to move the recurring rail onto the patron price.
   * A failure here never rolls back the grant; the reconcile queue retries it.
   */
  onPatronUpgrade?: (context: WooviUpgradeContext) => Promise<void>
  /** Woovi just answered that the mandate of this installment is over. Billing may not hold it yet. */
  mandateEnded?: boolean
  /** Provider access to stop the rails a paid plan replaces. Defaults to the function's secrets. */
  railDeps?: RailDeps
}

/**
 * Closes the audit rows of a paid checkout. A paid Pix is ONE payment: its `payment:` row (written with
 * the grant) and its claim `attempt:<correlationID>`, which turns `approved`. The claim is approved from
 * `error` too (a failed status poll leaves it there while its QR stays payable), because an open claim
 * keeps its Black Friday offer from opening another charge (0178).
 *
 * The other rows of the checkout are status reads and provider events recorded while the QR was pending
 * (`event:`, no payment id and no amount). Approving them made every Pix look like up to three approved
 * payments (t_8359e8e2), so the `started` ones close as `ignored`: they are no longer open, and they never
 * read as a payment. One left in `error` keeps its status and reason as evidence. The second update runs
 * only after the claim's, so it can never close a claim that is still open.
 */
async function closePaidWooviCheckout(
  db: BillingDbClient,
  correlationId: string,
  providerStatus: string | undefined,
  warnings: readonly string[],
): Promise<void> {
  const updatedAt = new Date().toISOString()
  let claimClosed = true
  for (const openStatus of ['started', 'error']) {
    const { error } = await db.from('billing_attempts').update({
      status: 'approved',
      provider_status: providerStatus,
      error: warnings.length ? warnings.join(',') : null,
      updated_at: updatedAt,
    }).eq('provider', 'woovi').eq('checkout_id', correlationId).eq('attempt_key', `attempt:${correlationId}`)
      .eq('status', openStatus)
    if (error) {
      claimClosed = false
      console.warn('[woovi] paid checkout audit update failed', error.code ?? 'unknown')
    }
  }
  if (!claimClosed) return
  const { error } = await db.from('billing_attempts').update({
    status: 'ignored',
    provider_status: providerStatus,
    updated_at: updatedAt,
  }).eq('provider', 'woovi').eq('checkout_id', correlationId).eq('status', 'started')
  if (error) console.warn('[woovi] paid checkout status rows not closed', error.code ?? 'unknown')
}

export async function processWooviPayment(
  db: BillingDbClient,
  payload: unknown,
  options: WooviProcessOptions = {},
): Promise<WooviProcessResult> {
  // An upgrade is priced per account, so the attempt is read BEFORE the amount is validated. The
  // stored amount is what the server itself charged; it is the only accepted value for those plans.
  const probeCorrelationId = correlationOf(payload)
  const earlyAttempt = probeCorrelationId ? await findWooviCheckoutAttempt(db, probeCorrelationId) : null
  const attemptCents = upgradeAttemptCents(earlyAttempt)

  const parsed = wooviPaymentResult(payload, attemptCents)
  if (parsed.kind !== 'paid') return recordNonGrant(db, payload, parsed)

  const proof = parsed.proof
  const attempt = proof.correlationId === probeCorrelationId
    ? earlyAttempt
    : await findWooviCheckoutAttempt(db, proof.correlationId)
  // How this PIX Automático started (decided when its checkout opened).
  const start = proof.kind === 'recurring' ? wooviRecurringStartOf(attempt?.context) : null
  const paidAtSource = proof.kind === 'recurring' ? wooviInstallmentPaidAt(payload, start) : proof.paidAt
  const paidAt = paidAtSource && Number.isFinite(Date.parse(paidAtSource))
    ? new Date(paidAtSource).toISOString() : undefined
  const userId = wooviText(attempt?.user_id) ?? await resolveBillingUser(db, 'woovi', {
    correlationId: proof.correlationId,
    paymentId: proof.chargeId,
    subscriptionId: proof.subscriptionId,
    customerId: proof.customerId,
  })
  const failPaid = async (reason: string): Promise<never> => {
    await recordBillingAttempt(db, 'woovi', definedRow({
      attempt_key: `payment:${proof.chargeId}`,
      status: 'error',
      user_id: userId,
      email: attempt?.email,
      checkout_id: proof.correlationId,
      payment_id: proof.chargeId,
      customer_id: proof.customerId,
      subscription_id: proof.subscriptionId,
      plan: attempt?.plan,
      provider_status: parsed.providerStatus,
      event_id: proof.chargeId,
      event_type: proof.eventType,
      amount: proof.amount,
      currency: 'BRL',
      error: reason,
    }) as AttemptRow)
    throw new Error(reason)
  }
  if (!userId) return failPaid('woovi-payment-user-not-found')

  const recurring = proof.kind === 'recurring'
  // Every Pix Automático installment except the first is a renewal (a missing number counts as one:
  // the renewal rule never grants less than a month from the payment). So is the first installment
  // of an account that had paid time running when its checkout opened (a one-off PIX): its month
  // goes after that time, whether it is charged on approval or when the paid period ends. Counting
  // it from the payment would charge the days already paid a second time.
  const renewal = recurring && (proof.installmentNumber !== 1 || wooviStartAppends(start))
  // The stored attempt is authoritative. Amount inference only covers events that arrive without one.
  const storedPlan = wooviPlan(attempt?.plan)
  const kindMatches = storedPlan?.recurring === recurring
  const plan = (kindMatches ? storedPlan : null) ?? wooviPlanFromAmount(proof.amount, recurring)
  if (!plan) return failPaid('woovi-payment-plan-not-found')
  // A patron month must never be granted for a member price, nor the other way round. An upgrade
  // is priced per account, so its expected amount comes from the attempt the server itself wrote.
  const upgradeCents = isUpgradePlanKey(plan.key) ? upgradeAttemptCents(attempt) : undefined
  const expectedCents = upgradeCents ?? Math.round(plan.amount * 100)
  if (isUpgradePlanKey(plan.key) && upgradeCents === undefined) {
    return failPaid('woovi-upgrade-amount-missing')
  }
  if (expectedCents !== Math.round(proof.amount * 100)) {
    return failPaid('woovi-payment-amount-mismatch')
  }
  const expectedPlan = plan.key
  // The rails this mandate takes the place of, named by woovi-checkout when it opened. Its first
  // installment ends them; the other installments never do.
  const switched = recurring && proof.installmentNumber === 1 && !plan.gift && brPlanSwitchesRail(plan)
    ? replacedRailsOf(attempt?.context)
    : {}
  // A Patrono mandate that takes the place of a member mandate (woovi-checkout only names one for
  // a Patrono plan): the grant points the profile at the new mandate while it still points at that
  // one (0224). The installment is the first whether or not it adds its month after the paid period.
  const replacedMandate = switched.woovi && plan.tier === 'patron' ? switched.woovi : undefined
  // The card subscription this first installment ends below (`replaceCardSubscription`): the grant
  // then adds its month after the days already paid on the card (0278).
  // Read once for both. A checkout that closed the mandate leaves its reason on the attempt only.
  const knownEnded = options.mandateEnded === true || wooviMandateClosedByCheckout(attempt)
  const mandate = !renewal && switched.asaas && proof.subscriptionId
    ? knownEnded ? 'ended' : await mandateState(db, userId, proof.subscriptionId)
    : undefined
  let currentRenews = mandate && mandate === 'renews'
  const endedCard = !renewal && switched.asaas && proof.subscriptionId
    && await cardEndsWithMandate(db, { userId, plan, previous: switched.asaas, current: proof.subscriptionId, currentRenews }, options.railDeps ?? railDepsFromEnv())
    ? switched.asaas : undefined

  // A gift never touches the payer's own clocks or provider identifiers.
  const beneficiaryUserId = plan.gift ? wooviText(attempt?.beneficiary_user_id) : undefined
  if (plan.gift && !beneficiaryUserId) return failPaid('woovi-gift-recipient-missing')
  const grantUserId = beneficiaryUserId ?? userId

  const knownSubscriptionId = wooviText(attempt?.subscription_id)
  const customerId = proof.customerId ?? wooviText(attempt?.customer_id)
  const mappingWarnings = [
    ...(proof.warnings ?? []),
    storedPlan && !kindMatches ? 'plan-mismatch' : storedPlan ? undefined : 'plan-inferred',
    recurring && knownSubscriptionId && knownSubscriptionId !== proof.subscriptionId
      ? 'subscription-mismatch'
      : undefined,
  ].filter((value): value is string => !!value)
  // One purchase per account and Black Friday offer: a second paid charge of an offer is still
  // granted (fail-open) and marked on its audit row for a manual refund. A resent event of this
  // same charge never counts.
  if (!plan.gift && await promoRepeatPayment(db, {
    userId, plan: plan.key, paymentId: proof.chargeId, checkoutId: proof.correlationId,
  })) mappingWarnings.push(PROMO_REPEAT)

  const period = proof.kind === 'recurring'
    // Any installment but the first renews the subscription: the grant adds a calendar month to the
    // running period under the profile lock (0182). Its payload has no payment time (createdAt is
    // when the installment was created, inside the period already paid), so a lapsed period
    // restarts from now.
    ? wooviRecurringPeriod(renewal ? undefined : proof.paidAt)
    : {
        renewsAt: new Date(Date.now() + brVisiblePeriodMs(plan)).toISOString(),
        paidUntil: undefined,
      }
  const result = await applyBillingEvent(db, {
    provider: 'woovi',
    grantKey: proof.grantKey,
    eventId: proof.chargeId,
    eventType: proof.eventType,
    userId: grantUserId,
    paid: true,
    referralEligible: !!paidAt && (proof.kind === 'one-off' || proof.installmentNumber === 1),
    tier: plan.tier,
    lifetime: plan.lifetime,
    plan: { accessMs: brAccessPeriodMs(plan), renewsAt: period.renewsAt, paidUntil: period.paidUntil },
    // A gift recipient keeps their own billing provider. Only the payer owns these identifiers.
    providerPatch: plan.gift ? {} : definedRow({
      woovi_customer_id: customerId,
      woovi_subscription_id: proof.subscriptionId,
      woovi_charge_id: proof.chargeId,
      // A payment that crossed the close of its mandate is access all the same, but the profile must
      // hold that mandate as canceled: the next one paid takes its place, and the app cancels that one.
      // The same for one that ended any other way, or a replay would read it as running.
      woovi_canceled: proof.kind === 'recurring' ? String(knownEnded || mandate === 'ended') : undefined,
      _membership_renewal: renewal ? 'true' : undefined,
      _woovi_replaces: replacedMandate,
      _asaas_replaces: endedCard,
      _membership_promo_key: plan.lifetime ? plan.key : undefined,
      // A pro-rata upgrade buys the rest of the running cycle, so the patron clock matches the
      // member clock instead of adding another month on top.
      _membership_patron_until_sync: plan.key === 'patron-upgrade-pix' ? 'true' : undefined,
    }),
    audit: definedRow({
      attempt_key: `payment:${proof.chargeId}`,
      status: 'approved',
      user_id: userId,
      email: attempt?.email,
      checkout_id: proof.correlationId,
      payment_id: proof.chargeId,
      customer_id: customerId,
      subscription_id: proof.subscriptionId,
      plan: expectedPlan,
      provider_status: parsed.providerStatus,
      event_id: proof.chargeId,
      event_type: proof.eventType,
      amount: proof.amount,
      currency: 'BRL',
      created_at: paidAt,
      tier: plan.tier,
      lifetime: plan.lifetime,
      beneficiary_user_id: beneficiaryUserId,
      gift_message: plan.gift ? wooviText(attempt?.gift_message) : undefined,
      error: mappingWarnings.length ? mappingWarnings.join(',') : undefined,
    }) as AttemptRow,
    ga4: proof.kind === 'one-off' || proof.installmentNumber === 1 ? {
      userId,
      provider: 'woovi',
      method: proof.kind === 'recurring' ? 'pix-recurring' : 'pix',
      cycle: brGa4Cycle(plan),
      value: proof.amount,
      currency: 'BRL',
      transactionId: proof.chargeId,
    } : undefined,
  })

  // The close may land between the read of the attempt and the grant, which then wrote the mandate as
  // running. It stores its reason before it marks the profile, so either that mark lands after the
  // grant or this read sees the reason. The grant already landed: a failed read is only logged.
  if (recurring && proof.subscriptionId) {
    const current = await findWooviCheckoutAttempt(db, proof.correlationId).catch((error: unknown) => {
      console.error('[woovi] attempt not read again after the grant', errorMessage(error))
      return attempt
    })
    if (wooviMandateClosedByCheckout(current)) {
      await markWooviMandateCanceled(db, userId, proof.subscriptionId)
      currentRenews = false
    }
    // The same for a cancel in the bank or by the player: a card is ended only under a mandate that
    // still renews after the grant.
    if (currentRenews) {
      const now = await mandateState(db, userId, proof.subscriptionId)
      if (now === 'ended') await markWooviMandateCanceled(db, userId, proof.subscriptionId)
      currentRenews = now === 'renews'
    }
  }

  // Move the recurring rail onto the patron price. The grant already landed, so a provider failure
  // only logs and leaves the reconcile target to retry.
  const upgradeFrom = wooviText(attempt?.upgrade_from)
  if (result === 'applied' && plan.key === 'patron-upgrade-pix'
    && (upgradeFrom === 'card' || upgradeFrom === 'pix-recurring') && options.onPatronUpgrade) {
    try {
      await options.onPatronUpgrade({ userId, upgradeFrom, plan: plan.key })
    } catch (error) {
      console.error('[woovi] patron upgrade rail update failed',
        errorMessage(error))
      const { error: targetError } = await db.rpc('upsert_woovi_reconcile_target', {
        p_correlation_id: proof.correlationId,
        p_user_id: userId,
        p_plan: plan.key,
        p_provider_id: proof.chargeId,
        p_state: 'error',
        p_next_reconcile_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        p_error: 'patron-upgrade-rail-pending',
      })
      if (targetError && targetError.code !== '42P01') {
        console.warn('[woovi] upgrade retry not queued', targetError.code ?? 'unknown')
      }
    }
  }

  // The member mandate a Patrono mandate takes the place of is cancelled at Woovi once the first
  // installment of the new one is granted (the grant already pointed the profile at it), like the
  // mandate a card subscription takes the place of: one `MANDATE_REPLACED` row, retried by the
  // billing worker while Woovi refuses. Also on a replay of this installment; one on record asks
  // nothing. The installment counts as the first one even when it adds its month after the paid
  // period (a mandate opened while a Patrono clock ran).
  if (replacedMandate && proof.subscriptionId && replacedMandate !== proof.subscriptionId) {
    await replacePixMandate(db, {
      userId, plan, previous: replacedMandate, current: proof.subscriptionId,
    }, options.railDeps ?? railDepsFromEnv())
  }

  // A paid annual plan (Black Friday or the annual Patrono) replaces the monthly rail the payer was
  // on when the checkout opened. After the grant only, never for a gift, and also on a replay: a
  // step that failed runs again. It never throws and never touches the access just granted.
  if (!plan.gift && brPlanReplacesRails(plan.key)) {
    await replaceMembershipRails(db, {
      userId,
      plan,
      replaces: replacedRailsOf(attempt?.context),
    }, options.railDeps ?? railDepsFromEnv())
  } else if (recurring && !renewal && brPlanSwitchesRail(plan)) {
    // A change of rail: the first installment of a Pix Automático mandate takes the place of the
    // card subscription the account paid on when the checkout opened (woovi-checkout recorded it),
    // when the new plan covers what that one bills: a Patrono mandate ends a member subscription
    // too, a member mandate never ends a Patrono one. After the grant only, never on a renewal, and
    // also on a replay of this installment: a removal that failed runs again, one on record asks
    // nothing.
    const { asaas: previous } = replacedRailsOf(attempt?.context)
    if (previous && proof.subscriptionId) {
      await replaceCardSubscription(db, {
        userId, plan, previous, current: proof.subscriptionId, currentRenews,
      }, options.railDeps ?? railDepsFromEnv())
    }
  }
  // A Patrono paid here also ends the subscription the account paid on Stripe when the checkout
  // opened (woovi-checkout recorded its customer), so a member who pays outside Brazil is not
  // charged for both (`_shared/stripeMemberRail.ts`). After the grant only: on the one charge of a
  // plan paid once and on the first installment of a mandate, never on a later one, and also on a
  // replay, where a step on record asks nothing of Stripe.
  if (brPlanEndsStripeRail(plan) && (!recurring || proof.installmentNumber === 1)) {
    const { stripe: customer } = replacedRailsOf(attempt?.context)
    if (customer) {
      await replaceStripeRail(db, {
        userId, plan, previous: customer, current: proof.subscriptionId ?? proof.chargeId,
      }, options.railDeps ?? railDepsFromEnv())
    }
  }

  // One gift row per grant. The unique grant key makes provider replays harmless.
  if (plan.gift && beneficiaryUserId && result === 'applied') {
    const { error: giftError } = await db.rpc('record_membership_gift', {
      p_grant_key: proof.grantKey,
      p_payer_user_id: userId,
      p_recipient_user_id: beneficiaryUserId,
      p_plan: plan.key,
      p_tier: plan.tier,
      p_access_seconds: Math.ceil(brAccessPeriodMs(plan) / 1000),
      p_message: wooviText(attempt?.gift_message) ?? null,
    })
    if (giftError) console.warn('[woovi] gift record failed', giftError.code ?? 'unknown')
  }
  // A gift bought inside a multiplayer room also appears in that room chat. The RPC dedupes by
  // grant key, so a replay (webhook, status poll or reconcile) repairs a skipped announcement.
  if (plan.gift && beneficiaryUserId) {
    await announceRoomGift(db, {
      correlationId: proof.correlationId,
      grantKey: proof.grantKey,
      payerUserId: userId,
      recipientUserId: beneficiaryUserId,
      tier: plan.tier,
    })
  }
  await closePaidWooviCheckout(db, proof.correlationId, parsed.providerStatus, mappingWarnings)
  const nextReconcileAt = proof.kind === 'recurring' ? new Date(Date.now() + 6 * 3600_000).toISOString() : null
  const { error: targetError } = await db.rpc('upsert_woovi_reconcile_target', {
    p_correlation_id: proof.correlationId,
    p_user_id: userId,
    p_plan: expectedPlan,
    p_provider_id: proof.subscriptionId ?? proof.chargeId,
    p_state: proof.kind === 'recurring' ? 'active' : 'complete',
    p_next_reconcile_at: nextReconcileAt,
    p_error: mappingWarnings.length ? mappingWarnings.join(',') : null,
  })
  if (targetError && targetError.code !== '42P01') console.warn('[woovi] reconcile target update failed', targetError.code ?? 'unknown')
  return {
    state: result === 'duplicate' ? 'duplicate' : 'paid',
    eventType: proof.eventType,
    userId,
    beneficiaryUserId,
    tier: plan.tier,
    gift: plan.gift,
    lifetime: plan.lifetime,
    paidUntil: period.paidUntil,
  }
}

/** One account the renewal guard repaired: its newest paid installment had not extended the access. */
export interface WooviRenewalRepair {
  userId: string
  grantKey: string
  tier: string
  grantedAt: string
  /** Where the month of the installment starts: its grant, or its payment for a subscription's first. */
  monthFrom: string
  paidUntilBefore: string | null
  paidUntilAfter: string | null
  patronUntilBefore: string | null
  patronUntilAfter: string | null
}

/**
 * The renewal guard (0182). Every paid installment must keep the access at least one calendar month
 * after it was granted (a subscription's first installment: after it was paid); the SQL raises a
 * clock that fell short and returns what it changed. Each repair is logged with the tag
 * [woovi-renewal-gap] (the database logs it too). Never throws: the reconcile run goes on whatever
 * happens here.
 */
export async function repairWooviRenewalGaps(db: BillingDbClient, limit = 50): Promise<WooviRenewalRepair[]> {
  try {
    const { data, error } = await db.rpc('repair_woovi_renewal_gaps', { p_limit: limit })
    if (error) {
      console.error('[woovi-renewal-gap] guard failed', error.code ?? error.message ?? 'unknown')
      return []
    }
    const repaired = Array.isArray(data) ? data as WooviRenewalRepair[] : []
    for (const row of repaired) {
      console.warn('[woovi-renewal-gap] paid installment had not extended the access; repaired', JSON.stringify(row))
    }
    return repaired
  } catch (error) {
    console.error('[woovi-renewal-gap] guard failed', errorMessage(error))
    return []
  }
}
