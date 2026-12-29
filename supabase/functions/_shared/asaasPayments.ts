import type { BillingDbClient } from './billing.ts'
import {
  brAccessPeriodMs,
  brCardSubscriptionPlan,
  brPlanEndsStripeRail,
  brPlanPromoKey,
  brPlanReplacesRails,
  brRenewalPlan,
  brVisiblePeriodMs,
  type BrCheckoutPlan,
} from './brPlans.ts'
import {
  MEMBERSHIP_AFTER_GRANT_TIMEOUT_MS,
  readMembershipSnapshot,
  recordBillingAttempt,
  resolveBillingPlan,
} from './membership.ts'
import { isPromoInvoiceId } from './asaasPromoInvoice.ts'
import { sendGa4Purchase } from './ga4.ts'
import { reportMembershipChange } from './membershipAnalytics.ts'
import {
  asaasErrorDetail,
  moveToRenewalPrice,
  railDepsFromEnv,
  replaceCardSubscription,
  replacedRailsOf,
  replaceMembershipRails,
  replacePixMandate,
  type RailDeps,
  type ReplacedRails,
} from './membershipRails.ts'
import { factTimestamp, runInBackground } from './posthog.ts'
import { PROMO_REPEAT, promoRepeatPayment } from './promoOnce.ts'
import { recordReferralPayment } from './referralBilling.ts'
import { replaceStripeRail } from './stripeMemberRail.ts'
import { errorMessage, errorName } from './errorLabel.ts'

export type AsaasPayment = Record<string, unknown>
export const ASAAS_PAID_STATUSES = new Set(['CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'])

export function asaasText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function asaasPaid(payment: AsaasPayment): boolean {
  return !payment.deleted && ASAAS_PAID_STATUSES.has(String(payment.status))
}

function asaasDate(value: unknown): string | undefined {
  const raw = asaasText(value)
  if (!raw) return undefined
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00-03:00` : raw)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

export function asaasPaymentAt(payment: AsaasPayment): string | undefined {
  // Card confirmation precedes the later settlement into the merchant account.
  return asaasDate(payment.confirmedDate) ?? asaasDate(payment.clientPaymentDate) ?? asaasDate(payment.paymentDate)
}

export function firstAsaasPayment(payments: readonly AsaasPayment[]): AsaasPayment | undefined {
  return [...payments].filter((p) => asaasText(p.id) && !p.deleted).sort((a, b) => {
    const order = String(a.dueDate ?? a.dateCreated ?? '').localeCompare(String(b.dueDate ?? b.dateCreated ?? ''))
    return order || String(a.dateCreated ?? '').localeCompare(String(b.dateCreated ?? '')) || String(a.id).localeCompare(String(b.id))
  })[0]
}

export async function listAsaasPayments(
  key: string,
  filter: { subscription?: string; checkoutSession?: string },
  request: typeof fetch = fetch,
): Promise<AsaasPayment[]> {
  if (!key || (!filter.subscription && !filter.checkoutSession)) throw new Error('missing-asaas-payment-filter')
  const payments: AsaasPayment[] = []
  for (let offset = 0; offset < 2000; offset += 100) {
    const url = new URL('https://api.asaas.com/v3/payments')
    for (const [name, value] of Object.entries(filter)) if (value) url.searchParams.set(name, value)
    url.searchParams.set('limit', '100')
    url.searchParams.set('offset', String(offset))
    const response = await request(url, { headers: { access_token: key }, signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error(`asaas-payment-list-http-${response.status}`)
    const body = await response.json()
    if (!Array.isArray(body.data)) throw new Error('invalid-asaas-payment-list')
    // Reject an ignored provider filter before it can affect another subscription.
    for (const payment of body.data) {
      if (filter.subscription && payment.subscription !== filter.subscription) throw new Error('asaas-subscription-filter-mismatch')
      if (filter.checkoutSession && payment.checkoutSession !== filter.checkoutSession) throw new Error('asaas-checkout-filter-mismatch')
      payments.push(payment)
    }
    if (!body.hasMore) return payments
    if (!body.data.length) throw new Error('incomplete-asaas-payment-list')
  }
  throw new Error('asaas-payment-list-limit')
}

/**
 * Repoint a running Asaas card subscription at another plan price, then read the subscription back
 * and confirm the new value stuck.
 *
 * The read-back is not paranoia. Asaas documents that subscription updates apply to FUTURE charges
 * only (`updatePendingPayments` defaults to false, which is what we want: the change lands at the
 * end of the paid cycle). But its published `SubscriptionUpdateRequestDTO` schema does not list
 * `value`, while the surrounding prose says the amount can be changed. Until that is unambiguous,
 * a silent no-op would leave a Patrono paying member price, so we verify instead of assuming.
 *
 * The profile records the new plan so later webhook payments map to the right tier.
 */
export async function setAsaasSubscriptionPlan(
  db: BillingDbClient,
  userId: string,
  apiKey: string,
  plan: BrCheckoutPlan,
  request: typeof fetch = fetch,
): Promise<void> {
  const { data: profile, error } = await db.from('profiles')
    .select('asaas_subscription_id').eq('id', userId).maybeSingle()
  if (error) throw new Error(error.message ?? 'asaas-profile-read-failed')
  const subscriptionId = asaasText(profile?.asaas_subscription_id)
  if (!subscriptionId) throw new Error('asaas-subscription-missing')
  const url = `https://api.asaas.com/v3/subscriptions/${encodeURIComponent(subscriptionId)}`

  const response = await request(url, {
    method: 'PUT',
    headers: { access_token: apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      value: plan.amount,
      description: plan.itemDescription,
      // Charges already generated keep their price; the new price starts next cycle.
      updatePendingPayments: false,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    // The same call as the Black Friday renewal price. Asaas says why in the body, and production
    // has no other record of it; the caller keeps its stable error code.
    console.error('[asaas] subscription update refused', JSON.stringify({
      status: response.status, plan: plan.key, detail: await asaasErrorDetail(response),
    }))
    throw new Error(`asaas-subscription-update-http-${response.status}`)
  }

  const check = await request(url, {
    headers: { access_token: apiKey },
    signal: AbortSignal.timeout(15_000),
  })
  if (!check.ok) throw new Error(`asaas-subscription-read-http-${check.status}`)
  const current = await check.json().catch(() => ({})) as Record<string, unknown>
  if (Math.round(Number(current.value) * 100) !== Math.round(plan.amount * 100)) {
    throw new Error('asaas-subscription-value-unchanged')
  }

  const { error: patchError } = await db.from('profiles')
    .update({ asaas_plan: plan.key }).eq('id', userId)
  if (patchError) throw new Error(patchError.message ?? 'asaas-plan-write-failed')
}

/** Kept for the upgrade path that shipped in 0115. */
export const upgradeAsaasSubscriptionToPatron = setAsaasSubscriptionPlan

/**
 * The rails a checkout recorded (`asaas-checkout` stores them on the checkout attempt): the ones a
 * Black Friday or annual Patrono plan pauses, or the card subscription and the Pix Automático
 * mandate a new card subscription takes the place of. A renewal event may carry only the
 * subscription, so that is the fallback key.
 */
async function asaasReplacedRails(
  db: BillingDbClient,
  ids: { checkoutId?: string; subscriptionId?: string },
): Promise<ReplacedRails> {
  let checkoutId = ids.checkoutId
  if (!checkoutId && ids.subscriptionId) {
    const { data } = await db.from('billing_attempts')
      .select('checkout_id')
      .eq('provider', 'asaas')
      .eq('subscription_id', ids.subscriptionId)
      .order('created_at', { ascending: true })
      .limit(5)
    checkoutId = (data ?? []).map((row) => asaasText(row.checkout_id)).find(Boolean)
  }
  if (!checkoutId) return {}
  const { data, error } = await db.from('billing_attempts')
    .select('context')
    .eq('provider', 'asaas')
    .eq('attempt_key', `checkout:${checkoutId}`)
    .maybeSingle()
  if (error) console.warn('[asaas] replaced rails lookup failed', error.code ?? 'unknown')
  return replacedRailsOf(data?.context)
}

async function closePaidCheckoutAttempt(
  db: BillingDbClient, userId: string, checkoutId: string, payment: AsaasPayment,
): Promise<void> {
  try {
    const { error } = await db.from('billing_attempts').update({
      status: 'approved',
      provider_status: asaasText(payment.status) ?? 'CONFIRMED',
      ...(asaasText(payment.checkoutSession) ? { event_type: 'CHECKOUT_PAYMENT_ALIAS' } : {}),
      updated_at: new Date().toISOString(),
    }).eq('provider', 'asaas').eq('user_id', userId).eq('checkout_id', checkoutId)
      .eq('attempt_key', `checkout:${checkoutId}`).eq('status', 'started')
    if (error) console.warn('[asaas] paid checkout attempt not closed', error.code ?? 'unknown')
  } catch (error) {
    console.warn('[asaas] paid checkout attempt not closed', errorName(error))
  }
}

/** A plan the card bills again every cycle: its first payment starts a new Asaas subscription. */
function startsCardSubscription(plan: BrCheckoutPlan, subscriptionId: string | undefined): subscriptionId is string {
  return !!subscriptionId && brCardSubscriptionPlan(plan)
}

/**
 * After the grant of the first payment of a card plan. A Black Friday or annual Patrono plan moves
 * the subscription to its renewal price (the promo is the first cycle only) and pauses the rails
 * the plan replaces. Any other card subscription takes the place of the one the account held when
 * it opened the checkout, which is removed at Asaas: one card subscription per account. It takes
 * the place of the Pix Automático mandate the account paid on too, when the new plan covers what
 * that one bills (a Patrono subscription covers a member mandate, not the other way round): the
 * mandate is cancelled at Woovi. Every step is idempotent and logs its own failure, so each later
 * event of the payment retries it.
 *
 * A promo plan sold through the invoice path already holds the renewal price: the step then only
 * records the plan switch. It stays the safety net of a sale that went through the hosted Checkout.
 */
async function afterOfferGrant(
  db: BillingDbClient,
  input: { userId: string; plan: BrCheckoutPlan; checkoutId?: string; subscriptionId?: string },
  deps: RailDeps,
): Promise<void> {
  try {
    if (input.subscriptionId && brRenewalPlan(input.plan.key)) {
      await moveToRenewalPrice(db, {
        userId: input.userId,
        plan: input.plan,
        subscriptionId: input.subscriptionId,
        checkoutId: input.checkoutId,
      }, deps)
    } else if (input.subscriptionId && input.plan.method === 'card' && brPlanReplacesRails(input.plan.key)) {
      // The subscription page and a later downgrade read the plan the card subscription bills. A
      // scheduled downgrade already wrote the next plan there; a late event must not undo it.
      const { data: profile } = await db.from('profiles')
        .select('pending_plan_change')
        .eq('id', input.userId)
        .maybeSingle()
      if (!asaasText(profile?.pending_plan_change)) {
        const { error } = await db.from('profiles')
          .update({ asaas_plan: input.plan.key })
          .eq('id', input.userId)
          .eq('asaas_subscription_id', input.subscriptionId)
        if (error) console.warn('[asaas] subscription plan not saved', error.code ?? 'unknown')
      }
    }
    if (brPlanReplacesRails(input.plan.key)) {
      const replaces = await asaasReplacedRails(db, input)
      await replaceMembershipRails(db, {
        userId: input.userId,
        plan: input.plan,
        replaces,
        keep: input.subscriptionId ? { asaas: input.subscriptionId } : undefined,
      }, deps)
    } else if (startsCardSubscription(input.plan, input.subscriptionId)) {
      const { asaas: previous, woovi: mandate } = await asaasReplacedRails(db, input)
      if (previous) {
        await replaceCardSubscription(db, {
          userId: input.userId, plan: input.plan, previous, current: input.subscriptionId,
        }, deps)
      }
      // A change of rail: the player paid by Pix Automático and now pays by card.
      if (mandate) {
        await replacePixMandate(db, {
          userId: input.userId, plan: input.plan, previous: mandate, current: input.subscriptionId,
        }, deps)
      }
    }
    // A Patrono paid here also ends the subscription the account paid on Stripe when it opened
    // the checkout, so a member who pays outside Brazil is not charged for both
    // (`_shared/stripeMemberRail.ts`). What took its place is the card subscription, or the
    // checkout of a plan paid once.
    const takeover = input.subscriptionId ?? input.checkoutId
    if (takeover && brPlanEndsStripeRail(input.plan)) {
      const { stripe: customer } = await asaasReplacedRails(db, input)
      if (customer) {
        await replaceStripeRail(db, { userId: input.userId, plan: input.plan, previous: customer, current: takeover }, deps)
      }
    }
  } catch (error) {
    console.error('[asaas] offer follow-up failed', errorMessage(error))
  }
}

/** Slack between the clocks of the database (converted_at) and of this function. */
const TRIAL_CONVERSION_SLACK_MS = 10 * 60_000

/**
 * PostHog only: the payment is the first one of a subscription that began with a 7-day trial
 * (docs/member-trial.md). The trial row of the subscription says so; with the first payment
 * unknown (the lookup failed) only while the trial converts in this run (the 0259 trigger sets
 * `converted_at` when this payment's row is written). False on any doubt. Never throws.
 */
async function firstPaymentOfTrial(
  db: BillingDbClient,
  input: { userId: string; subscriptionId: string; paymentId: string; initialPaymentId?: string; since: number },
): Promise<boolean> {
  try {
    const { data, error } = await db.from('membership_trials')
      .select('user_id,subscription_id,converted_at')
      .eq('provider', 'asaas')
      .eq('subscription_id', input.subscriptionId)
      .maybeSingle()
    if (error || !data || data.subscription_id !== input.subscriptionId || data.user_id !== input.userId) return false
    if (input.initialPaymentId === input.paymentId) return true
    if (data.converted_at === null || data.converted_at === undefined) return true
    const converted = Date.parse(String(data.converted_at))
    return Number.isFinite(converted) && converted >= input.since - TRIAL_CONVERSION_SLACK_MS
  } catch {
    return false
  }
}

/**
 * The `asaas_canceled` a grant writes: false for a subscription the profile does not name yet, and
 * nothing for the one it names. A charge generated before a cancel can still be paid after it, and
 * the subscription stays paused, so the member's own cancel and resume are the only ones to move
 * the mark then. `isNew` decides when the profile cannot be read. Never throws: the grant goes on.
 */
export async function canceledMarkOfGrant(
  db: BillingDbClient,
  input: { userId: string; subscriptionId: string | undefined; isNew: boolean },
): Promise<false | undefined> {
  if (!input.subscriptionId) return undefined
  let isNew = input.isNew
  try {
    const { data, error } = await db.from('profiles').select('asaas_subscription_id').eq('id', input.userId).maybeSingle()
    if (error) console.warn('[asaas] subscription of the profile not read', error.code ?? 'unknown')
    else isNew = data?.asaas_subscription_id !== input.subscriptionId
  } catch (error) {
    console.warn('[asaas] subscription of the profile not read', errorName(error))
  }
  return isNew ? false : undefined
}

/**
 * A recovered payment links its subscription to a profile that names none, and the grant leaves the
 * mark as it is. A mark an earlier subscription left would then say canceled for a card that charges,
 * and no later payment clears it. It goes before the grant, which writes no renewal date under it.
 * Never throws: the grant goes on.
 */
async function clearMarkOfNoSubscription(db: BillingDbClient, userId: string): Promise<void> {
  try {
    const { error } = await db.from('profiles').update({ asaas_canceled: false }).eq('id', userId).is('asaas_subscription_id', null)
    if (error) console.error('[asaas] canceled mark not cleared before the recovery', error.code ?? 'unknown')
  } catch (error) {
    console.error('[asaas] canceled mark not cleared before the recovery', errorName(error))
  }
}

export async function applyAsaasPayment(
  db: BillingDbClient,
  payment: AsaasPayment,
  options: {
    userId: string
    initialPaymentId?: string
    checkoutId?: string
    eventId?: string
    eventType: string
    recovery?: boolean
    /** Provider access for the offer follow-up. Defaults to the function's secrets. */
    railDeps?: RailDeps
  },
): Promise<boolean> {
  const paymentId = asaasText(payment.id)
  if (!paymentId || !asaasPaid(payment)) throw new Error('asaas-payment-not-approved')
  const session = asaasText(payment.checkoutSession)
  const checkoutId = session ?? options.checkoutId
  const subscriptionId = asaasText(payment.subscription)
  const paymentAt = asaasPaymentAt(payment)
  if (options.recovery && !paymentAt) throw new Error('asaas-payment-date-missing')
  const soldAs = await resolveBillingPlan(db, 'asaas', {
    checkoutId, paymentId, subscriptionId,
    amount: typeof payment.value === 'number' ? payment.value : undefined,
    method: payment.billingType === 'PIX' ? 'pix' : 'card',
  })
  // A promo plan is the first payment of its subscription only. An invoice Asaas generated before
  // that payment (a monthly subscription is born with the invoice of its second month) gets its
  // first events while no plan switch is on record, so its own row can carry the promo plan. Known
  // not to be the first payment and charged the renewal price, it is the renewal plan. A later
  // invoice charged anything else keeps the plan it resolved to.
  const renewalPlan = brRenewalPlan(soldAs.key)
  const laterInvoice = !!subscriptionId && !!options.initialPaymentId && options.initialPaymentId !== paymentId
  const plan = renewalPlan && laterInvoice && typeof payment.value === 'number'
    && Math.round(payment.value * 100) === Math.round(renewalPlan.amount * 100)
    ? renewalPlan
    : soldAs
  // A promo price is fixed when the checkout opens. A paid amount that differs never blocks the
  // grant (fail-open); it leaves evidence on the audit row instead.
  const promoAmountMismatch = !!brPlanPromoKey(plan.key) && typeof payment.value === 'number'
    && Math.round(payment.value * 100) !== Math.round(plan.amount * 100)
  if (promoAmountMismatch) console.warn('[asaas] promo payment amount differs from the plan', plan.key)
  // The first payment of the subscription (a renewal never is), or of a one-off charge. An unknown
  // first payment (the lookup failed) counts as the first one.
  const maybeInitial = !subscriptionId || !options.initialPaymentId || options.initialPaymentId === paymentId
  // One purchase per account and Black Friday offer: a second paid one is still granted (fail-open)
  // and marked on its audit row for a manual refund.
  const promoRepeat = maybeInitial && await promoRepeatPayment(db, { userId: options.userId, plan: plan.key, paymentId, checkoutId })
  const auditError = [promoAmountMismatch ? 'promo-amount-mismatch' : null, promoRepeat ? PROMO_REPEAT : null]
    .filter((value): value is string => !!value).join(',')
  const confirmedAt = paymentAt ?? new Date().toISOString()
  const dueAt = asaasDate(payment.dueDate) ?? confirmedAt
  const renewsAt = new Date(Date.parse(dueAt) + brVisiblePeriodMs(plan)).toISOString()
  // PostHog only: who was already a member, read alongside the audit write so the grant does not
  // wait for it twice. Null (no read) when PostHog is off; never throws.
  const beforeRead = readMembershipSnapshot(db, options.userId)
  const canceledMark = options.recovery ? undefined
    : canceledMarkOfGrant(db, { userId: options.userId, subscriptionId, isNew: maybeInitial })
  const runStart = Date.now()
  await recordBillingAttempt(db, 'asaas', {
    attempt_key: `payment:${paymentId}`,
    user_id: options.userId,
    payment_id: paymentId,
    checkout_id: checkoutId,
    subscription_id: subscriptionId,
    customer_id: asaasText(payment.customer),
    status: 'approved',
    provider_status: payment.status,
    event_id: options.eventId,
    event_type: options.eventType,
    plan: plan.key,
    tier: plan.tier,
    lifetime: plan.lifetime,
    amount: payment.value,
    currency: 'BRL',
    created_at: confirmedAt,
    error: auditError || undefined,
  })
  const before = await beforeRead
  if (options.recovery && subscriptionId) await clearMarkOfNoSubscription(db, options.userId)
  const { data, error } = await db.rpc('grant_asaas_payment', {
    p_user_id: options.userId,
    p_payment_id: paymentId,
    p_checkout_id: checkoutId ?? null,
    p_initial_payment_id: options.initialPaymentId ?? (!subscriptionId ? paymentId : null),
    p_event_id: options.eventId ?? null,
    p_event_type: options.eventType,
    p_payment_at: confirmedAt,
    p_access_seconds: Math.ceil(brAccessPeriodMs(plan) / 1000),
    p_renews_at: renewsAt,
    p_profile_patch: {
      asaas_customer_id: asaasText(payment.customer),
      asaas_subscription_id: subscriptionId,
      asaas_canceled: await canceledMark,
    },
    p_recovery: options.recovery ?? false,
    p_tier: plan.tier,
    p_lifetime: plan.lifetime,
  })
  if (error) throw new Error(error.message ?? 'asaas-payment-grant-failed')
  // A repeated delivery can repair a failed audit update without extending access again.
  // A promotional invoice has no hosted session. Its first payment uses the subscription ID as the checkout key.
  const paidCheckout = session ?? (maybeInitial && isPromoInvoiceId(subscriptionId) ? subscriptionId : undefined)
  if (paidCheckout) await closePaidCheckoutAttempt(db, options.userId, paidCheckout, payment)
  if (maybeInitial && (brRenewalPlan(plan.key) || brPlanReplacesRails(plan.key) || startsCardSubscription(plan, subscriptionId))) {
    await afterOfferGrant(db, { userId: options.userId, plan, checkoutId, subscriptionId }, options.railDeps ?? railDepsFromEnv())
  }
  const paidValue = typeof payment.value === 'number' && Number.isFinite(payment.value) && payment.value > 0
    ? payment.value : null
  if (payment.value !== 0) await recordReferralPayment(db, {
    provider: 'asaas', userId: options.userId, paymentKey: paymentId,
    amount: paidValue, currency: paidValue === null ? null : 'BRL', purchasedAt: confirmedAt,
    checkoutId, paymentId, subscriptionId,
    // Without proof that this is the first installment, preserve buyer history but award nothing.
    eligible: !!paymentAt && (!subscriptionId || options.initialPaymentId === paymentId),
  })
  if (data === true && !options.recovery && (!subscriptionId || options.initialPaymentId === paymentId)) {
    // Background, after the player's opt-out check (fail-closed); the grant never waits for it.
    void sendGa4Purchase(db, { userId: options.userId, provider: 'asaas', method: plan.method, cycle: plan.cycle,
      value: typeof payment.value === 'number' ? payment.value : plan.amount, currency: 'BRL', transactionId: paymentId })
  }
  // Every Asaas grant is one approved payment: the first one activates, later ones renew. The
  // first payment after a free trial activates too (the trial set member_since): asked only when
  // it can matter, in the background, never failing the grant.
  // Fire and forget, with the payment's own time so a resend is identical in PostHog.
  const trialConversion = data === true && !!before?.memberSince && maybeInitial && !!subscriptionId
    ? firstPaymentOfTrial(db, { userId: options.userId, subscriptionId, paymentId, initialPaymentId: options.initialPaymentId, since: runStart })
    : Promise.resolve(false)
  runInBackground(trialConversion.then((fromTrial) => reportMembershipChange(db, {
    provider: 'asaas',
    userId: options.userId,
    eventType: options.eventType,
    paid: true,
    applied: data === true,
    before,
    renewal: true,
    trialConversion: fromTrial,
    paymentKey: paymentId,
    details: {
      product: plan.key,
      tier: plan.tier,
      cycle: plan.cycle,
      method: plan.method,
      amount: typeof payment.value === 'number' ? payment.value : plan.amount,
      currency: 'BRL',
      gift: plan.gift,
      lifetime: plan.lifetime,
    },
  }, {
    timestamp: factTimestamp(paymentAt, asaasDate(payment.dueDate)),
    readAfterGrant: () => readMembershipSnapshot(db, options.userId, MEMBERSHIP_AFTER_GRANT_TIMEOUT_MS),
  })))
  return data === true
}
