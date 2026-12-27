import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient, brazilCheckoutMarket } from '../_shared/billing.ts'
import { brPlanEndsStripeRail, brPlanSwitchesRail, brPromoOnceKey } from '../_shared/brPlans.ts'
import { heldStripeCustomer, pixMandateTakeoverAllowed, railDepsFromEnv, replacedRailsOf } from '../_shared/membershipRails.ts'
import {
  activeCheckoutReply,
  closedAttemptReply,
  closeDuplicatePixClaim,
  deleteOrphanWooviCharge,
  duplicateClaimDecision,
  markPromoChargeClosed,
  oneOpenPixApplies,
  openMandateDecision,
  openPromoChargeOf,
  PIX_EXPIRED,
  promoChargeStep,
  promoOpenChargeReadFailed,
  promoPurchaseStep,
  promoReuseApplies,
  recurringOwnAttemptStale,
  recurringOwnAttemptUnusable,
  settleOpenPixCharge,
  settlePromoChargeForPix,
  wooviAttemptOpen,
  wooviChargeBeingCreated,
  wooviChargeEnded,
  WOOVI_MANDATE_CREATING_MS,
  type CheckoutReply,
  type CheckoutStep,
} from '../_shared/promoCharges.ts'
import { resolveGiftRoomContext } from '../_shared/roomGift.ts'
import {
  bindDeferredWooviMandate,
  closeStaleWooviMandate,
  wooviMandateClosed,
  normalizeWooviCustomer,
  wooviApiBaseUrl,
  WooviApiError,
  wooviApiRequest,
  wooviAttemptId,
  wooviChargeBody,
  wooviCheckoutDetails,
  wooviCorrelationId,
  WooviCreateRefusedError,
  wooviCreateOrResumeSubscription,
  wooviCustomerProblem,
  wooviPlan,
  wooviPublicStart,
  wooviRecurringStartFor,
  WOOVI_START_COLUMNS,
  wooviRecurringStartOf,
  wooviSubscriptionBody,
  wooviText,
  WOOVI_PLAN_KEYS,
  type WooviMandateCloseReason,
  type WooviRecord,
  type WooviRecurringStart,
} from '../_shared/woovi.ts'
import { errorMessage } from '../_shared/errorLabel.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const reply = (answer: CheckoutReply) => json(answer.body, answer.status)

/** Prints the log line of a reuse step and answers when the step ends the request (`null`: go on). */
function follow(step: CheckoutStep): Response | null {
  if (step.log) console[step.log.level](...step.log.args)
  return step.reply ? reply(step.reply) : null
}

function record(value: unknown): WooviRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as WooviRecord : {}
}

// The claim RPC raises these codes as its message. Each one is a caller mistake, not a server fault.
const CLAIM_CONFLICT_CODES = new Set([
  'billing-plan-unknown',
  'billing-plan-amount-mismatch',
  'billing-plan-not-eligible',
  'billing-promo-closed',
  'billing-promo-sold-out',
  // Black Friday: the offer was already bought, another charge of it is open, or this QR was closed.
  'billing-promo-already-used',
  'billing-promo-pending',
  'billing-promo-attempt-closed',
  // The account pays a store subscription that still renews: no website plan for itself (0184).
  'billing-store-subscription-active',
  'billing-gift-recipient-required',
  'billing-gift-recipient-not-found',
  'billing-gift-recipient-mismatch',
  'billing-gift-self',
  'billing-gift-message-too-long',
  'billing-gift-not-supported',
])

function claimFailure(error: { code?: string; message?: string }): Response {
  if (error.code === '42883') return json({ error: 'woovi-migration-missing' }, 500)
  const reason = (error.message ?? '').trim()
  if (CLAIM_CONFLICT_CODES.has(reason)) {
    console.warn('[woovi-checkout] claim rejected', reason)
    return json({ error: reason }, 409)
  }
  // The promo row and the plan catalog disagree on the price: an operator error, never a sale.
  if (reason === 'billing-promo-misconfigured') {
    console.error('[woovi-checkout] promo price differs from the catalog')
    return json({ error: reason }, 503)
  }
  return json({ error: 'woovi-attempt-write-failed' }, 500)
}

Deno.serve(withSentry('woovi-checkout', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405)
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user?.email) return json({ error: 'unauthorized' }, 401)

    const input = record(await req.json().catch(() => ({})))
    if (input.billingCountry !== undefined && !brazilCheckoutMarket('https://38zero.com.br', input.billingCountry)) {
      console.warn('[woovi-checkout] non-Brazil market')
      return json({ error: 'billing-country-changed' }, 409)
    }
    const plan = wooviPlan(input.plan)
    const attemptId = wooviAttemptId(input.attemptId)
    if (!plan || !attemptId) return json({ error: 'invalid-checkout-request' }, 400)
    const recipient = wooviText(input.recipient)
    const giftMessage = typeof input.message === 'string' ? input.message.slice(0, 140) : undefined
    if (plan.recurring && Deno.env.get('WOOVI_RECURRING_ENABLED') !== '1') {
      return json({ error: 'woovi-recurring-disabled' }, 503)
    }
    const appId = wooviText(Deno.env.get('WOOVI_APP_ID'))
    const apiUrl = wooviApiBaseUrl(Deno.env.get('WOOVI_API_URL'))
    if (!appId || !apiUrl) return json({ error: 'woovi-not-configured' }, 503)

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    // The card subscription the account holds, read by the server for a Pix Automático plan.
    let heldCardSubscription: string | undefined
    // The member mandate a Patrono mandate takes the place of (see `pixMandateTakeoverAllowed`).
    let heldMandate: string | undefined
    // The account's clocks and rails decide how a PIX Automático starts (see `wooviRecurringStartFor`).
    let recurringProfile: WooviRecord | null = null
    if (plan.recurring) {
      const { data: profile, error: profileError } = await admin.from('profiles')
        .select(`woovi_subscription_id,woovi_canceled,${WOOVI_START_COLUMNS}`)
        .eq('id', user.id)
        .maybeSingle()
      if (profileError?.code === '42703') return json({ error: 'woovi-migration-missing' }, 500)
      if (profileError) return json({ error: 'woovi-profile-read-failed' }, 500)
      // One mandate per account. A member on Pix Automático may subscribe to Patrono on it: the
      // first paid installment of the new mandate takes the place of the member one, which is then
      // cancelled. Every other second mandate is refused, a Patrono one over a Patrono one included.
      const activeMandate = profile?.woovi_canceled !== true ? wooviText(profile?.woovi_subscription_id) : undefined
      if (activeMandate) {
        let takeover: boolean
        try {
          takeover = await pixMandateTakeoverAllowed(asBillingDbClient(admin), { userId: user.id, mandate: activeMandate, plan })
        } catch (error) {
          console.error('[woovi-checkout] mandate tier not read', errorMessage(error))
          return json({ error: 'woovi-attempt-read-failed' }, 500)
        }
        if (!takeover) return json({ error: 'woovi-active-subscription' }, 409)
        heldMandate = activeMandate
      }
      heldCardSubscription = wooviText(profile?.asaas_subscription_id)
      recurringProfile = record(profile)
    }
    const attemptKey = `attempt:${user.id}:${attemptId}`
    const correlationID = wooviCorrelationId(user.id, attemptId)
    // A mandate nobody authorized is ended at Woovi before anything else is opened, because the
    // account never holds two (`reason` says why it ends). One that was approved meanwhile is kept
    // instead: it is the account's subscription, and nothing else opens.
    const closeMandate = async (
      row: { attempt_key: string; checkout_id?: string | null; user_id?: string | null; subscription_id?: string | null; customer_id?: string | null; context?: unknown },
      reason: WooviMandateCloseReason,
    ): Promise<Response | null> => {
      const correlationId = wooviText(row.checkout_id)
      if (!correlationId) {
        console.warn('[woovi-checkout] open mandate without a checkout id', reason)
        return json({ error: 'woovi-active-checkout' }, 409)
      }
      const closed = await closeStaleWooviMandate(admin, apiUrl, appId, {
        userId: user.id, attemptKey: row.attempt_key, correlationId, reason,
      })
      if (closed.outcome === 'failed') return json({ error: 'woovi-api-unavailable' }, 502)
      if (closed.outcome === 'approved') {
        console.warn('[woovi-checkout] open mandate approved meanwhile, no other opens', reason)
        await bindDeferredWooviMandate(admin, {
          attempt: { ...row, user_id: user.id },
          subscriptionId: wooviText(closed.subscription.globalID),
          mandateStatus: 'APPROVED',
        })
        return json({ error: 'woovi-active-subscription' }, 409)
      }
      return null
    }
    const { data: existing, error: existingError } = await admin.from('billing_attempts')
      .select('user_id,plan,status,provider_status,updated_at,checkout_id,subscription_id,customer_id,context')
      .eq('provider', 'woovi')
      .eq('attempt_key', attemptKey)
      .maybeSingle()
    if (existingError && existingError.code !== 'PGRST116') return json({ error: 'woovi-attempt-read-failed' }, 500)
    // A browser may hold the attempt of another PIX Automático under this plan: that one is answered
    // below with an attempt it can use, instead of a conflict it could never leave.
    const otherMandate = plan.recurring && wooviPlan(existing?.plan)?.recurring === true
    if (existing && (existing.user_id !== user.id || (existing.plan !== plan.key && !otherMandate))) {
      console.warn('[woovi-checkout] attempt conflict', {
        asked: plan.key, stored: existing.plan, sameAccount: existing.user_id === user.id,
      })
      return json({ error: 'attempt-conflict' }, 409)
    }
    // Black Friday: one open charge per account and offer (0178). This browser's own attempt resumes
    // as before while its QR may be payable (`error` is a failed status poll) or once it is paid.
    // Otherwise the offer's open charge is reused (the same QR, while Woovi still sells it) or closed
    // (an expired QR, or a hosted card checkout of the offer) before a new QR opens. What each answer
    // means is in `_shared/wooviCheckoutReuse.ts`.
    const promoOnceKey = brPromoOnceKey(plan.key)
    const promoDeps = { ...railDepsFromEnv(), wooviApiUrl: apiUrl, wooviAppId: appId }
    const ownAttemptOpen = wooviAttemptOpen(existing?.status)
    if (promoOnceKey && promoReuseApplies(promoOnceKey, existing?.status)) {
      const purchased = follow(promoPurchaseStep(await admin.rpc('membership_promo_purchased', {
        p_user_id: user.id,
        p_promo_key: promoOnceKey,
      })))
      if (purchased) return purchased
      const { data: openRow, error: openError } = await admin.rpc('membership_promo_open_charge', {
        p_user_id: user.id,
        p_promo_key: promoOnceKey,
        p_except_attempt: attemptKey,
      })
      if (openError) return follow(promoOpenChargeReadFailed(openError))!
      const decision = await settlePromoChargeForPix(asBillingDbClient(admin), {
        userId: user.id,
        open: openPromoChargeOf(openRow),
      }, promoDeps)
      const settled = follow(promoChargeStep(decision, {
        userId: user.id, promoOnceKey, ownAttempt: !!existing, newAttemptId: () => crypto.randomUUID(),
      }))
      if (settled) return settled
    }
    const { email } = user
    const customer = plan.recurring ? normalizeWooviCustomer(input.customer, email) : null
    const refuseCustomer = () => {
      // The form marks the field. Only its name leaves the function, never what was typed.
      const field = wooviCustomerProblem(input.customer, email)
      console.warn('[woovi-checkout] recurring customer incomplete', field ?? 'unknown')
      return json({ error: 'invalid-recurring-customer', ...(field ? { field } : {}) }, 400)
    }
    // PIX Automático: one open mandate per account.
    if (plan.recurring) {
      // This browser's own attempt, when its mandate can no longer start on its date: it closes and
      // the page retries once under a fresh attempt, the same way it follows a resumed code.
      if (existing && recurringOwnAttemptStale(existing)) {
        const refusal = await closeMandate({ ...existing, attempt_key: attemptKey }, 'deferred-start-stale')
        if (refusal) return refusal
        return reply(activeCheckoutReply(crypto.randomUUID()))
      }
      const { data: openAttempts, error: openError } = await admin.from('billing_attempts')
        .select('attempt_key,plan,status,provider_status,updated_at,checkout_id,subscription_id,customer_id,context')
        .eq('provider', 'woovi')
        .eq('user_id', user.id)
        .in('plan', WOOVI_PLAN_KEYS.filter((key) => wooviPlan(key)?.recurring))
        .in('status', ['started', 'error'])
        .order('updated_at', { ascending: false })
      if (openError) return json({ error: 'woovi-attempt-read-failed' }, 500)
      const mandate = openMandateDecision(openAttempts ?? [], { attemptKey, userId: user.id, plan: plan.key, heldMandate })
      if (mandate.kind === 'reply') return reply(mandate.reply)
      if (recurringOwnAttemptUnusable(existing, plan.key)) return reply(activeCheckoutReply(crypto.randomUUID()))
      // An incomplete form opens nothing, so it must not cost the person the code they still have.
      if (mandate.close.length > 0 && !customer) return refuseCustomer()
      for (const { row, reason } of mandate.close) {
        // Woovi may still be creating it, and a mandate it does not know yet cannot be canceled.
        if (wooviChargeBeingCreated(row.provider_status, row.updated_at, Date.now(), WOOVI_MANDATE_CREATING_MS)) {
          return json({ error: 'woovi-checkout-in-progress' }, 409)
        }
        const refusal = await closeMandate(row, reason)
        if (refusal) return refusal
      }
    }
    // Every other one-off Pix: one open charge per account and plan (`settleOpenPixCharge`). An
    // attempt of this browser that was closed (its code expired, or another attempt took its place)
    // never opens a charge again: the page goes to the code the account still holds open, or
    // retries once with a fresh attempt, the same way it resumes a code.
    const oneOpenPix = oneOpenPixApplies(plan, promoOnceKey)
    if (oneOpenPix && existing && !ownAttemptOpen) {
      const decision = await settleOpenPixCharge(asBillingDbClient(admin), { userId: user.id, plan: plan.key, attemptKey }, promoDeps)
      return reply(closedAttemptReply(decision, { userId: user.id, newAttemptId: () => crypto.randomUUID() }))
    }
    // A gift bought inside a multiplayer room names that room so the room chat can announce it.
    // The payer must hold an active seat there. A bad context never blocks the gift: the checkout
    // keeps going without the announcement and leaves a log line.
    const roomContext = plan.gift
      ? await resolveGiftRoomContext(asBillingDbClient(admin), user.id, input.context)
      : null
    if (roomContext && !roomContext.ok) {
      console.warn('[woovi-checkout] gift room context dropped', roomContext.reason)
    }
    if (plan.recurring && !customer) return refuseCustomer()
    if (wooviChargeBeingCreated(existing?.provider_status, existing?.updated_at)) {
      return json({ error: 'woovi-checkout-in-progress' }, 409)
    }
    // How this PIX Automático starts. The first request of an attempt decides and stores it; every
    // later request of the same attempt reads what was stored, because Woovi may already hold the
    // mandate created with it. An attempt from before this rule (a mandate and no stored start)
    // keeps the charge on approval it was created with.
    let start: WooviRecurringStart | null = null
    let startStored = false
    if (plan.recurring) {
      start = wooviRecurringStartOf(existing?.context)
      startStored = start !== null
      if (!start && !wooviText(existing?.subscription_id)) {
        start = wooviRecurringStartFor(recurringProfile, plan, {
          requested: input.start === 'after-paid-period',
          // Kill switch of the journey that charges nothing at the authorization. Without it the
          // checkout charges on approval and still adds its month after the running period.
          deferralEnabled: Deno.env.get('WOOVI_DEFERRED_START') !== 'off',
        })
      }
    }
    // The context of an attempt is one object that other rules write too (the rail a paid plan
    // replaces, the room of a gift): the start is added to what the row holds now, never written
    // over it. A rule that writes the context after this one must keep `recurringStart` the same way.
    const saveStart = async (value: WooviRecurringStart): Promise<boolean> => {
      const { data: row, error: readError } = await admin.from('billing_attempts')
        .select('context')
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
        .maybeSingle()
      if (readError) {
        console.error('[woovi-checkout] recurring start not saved', readError.code ?? 'unknown')
        return false
      }
      const context = { ...record(row?.context), recurringStart: value }
      const { error } = await admin.from('billing_attempts')
        .update({ context })
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
      if (error) console.error('[woovi-checkout] recurring start not saved', error.code ?? 'unknown')
      return !error
    }

    const { data: claimed, error: claimError } = await admin.rpc('claim_woovi_checkout_attempt', {
      p_attempt_key: attemptKey,
      p_user_id: user.id,
      p_email: user.email,
      p_correlation_id: correlationID,
      p_plan: plan.key,
      p_amount: plan.amount,
      p_expected_updated_at: existing?.updated_at ?? null,
      p_recipient: recipient ?? null,
      p_gift_message: giftMessage ?? null,
    })
    if (claimError) return claimFailure(claimError)
    const claim = record(claimed)
    if (claim.claimed !== true) return json({ error: 'woovi-checkout-in-progress' }, 409)
    // A new attempt (another browser, a cleared one) of a plan the account already holds an open
    // code of: no second charge. Its claim closes and the page goes back to that code. Two new
    // attempts at once see each other here, and the one recorded later gives way.
    if (oneOpenPix && !existing) {
      const decision = await settleOpenPixCharge(asBillingDbClient(admin), { userId: user.id, plan: plan.key, attemptKey }, promoDeps)
      const duplicate = duplicateClaimDecision(decision, { userId: user.id, plan: plan.key })
      if (duplicate.kind === 'resume') {
        await closeDuplicatePixClaim(asBillingDbClient(admin), user.id, attemptKey, duplicate.openAttemptKey)
        return follow({ reply: duplicate.reply, log: duplicate.log })!
      }
    }
    if (roomContext) {
      // The attempt id repeats per plan, so every gift checkout rewrites the context, even to null.
      const { error: contextError } = await admin.from('billing_attempts')
        .update({ context: roomContext.ok ? roomContext.context : null })
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
      if (contextError) console.warn('[woovi-checkout] gift room context not saved', contextError.code ?? 'unknown')
    }
    // A change of rail: the first installment of this mandate removes the card subscription the
    // account pays on, when the new plan covers what it bills (`replaceCardSubscription`: the same
    // tier, or a member subscription under a new Patrono mandate), so a player who changes from
    // card to Pix Automático is not charged on both. The server names it here, like asaas-checkout
    // does for a second card subscription; whether it still charges, and what it bills, is asked
    // of Asaas at that payment. Only an attempt nobody paid yet takes it: what a paid mandate
    // replaced never changes, so a replay of its first installment can only name a subscription
    // older than the mandate.
    //
    // The same for the member mandate a Patrono mandate takes the place of (`woovi`): its first
    // paid installment points the profile at the new mandate and cancels that one.
    //
    // The attempt id repeats per plan, so every checkout of a plan that changes the rail writes
    // the key, also to say that the account holds no card subscription (`null`): what an earlier
    // checkout of the same attempt named does not stay. And the context is one object other rules
    // write too: the key is set on what the row holds now, never written over it. A read or a
    // write that fails keeps the sale and the subscription.
    if (plan.recurring && brPlanSwitchesRail(plan)) {
      const { data: row, error: readError } = await admin.from('billing_attempts')
        .select('context')
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
        .maybeSingle()
      const replaces = heldCardSubscription || heldMandate
        ? { ...(heldCardSubscription ? { asaas: heldCardSubscription } : {}), ...(heldMandate ? { woovi: heldMandate } : {}) }
        : null
      const { error: railError } = readError ? { error: readError } : await admin.from('billing_attempts')
        .update({ context: { ...record(row?.context), replaces } })
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
        .in('status', ['started', 'error'])
      if (railError) console.warn('[woovi-checkout] held card subscription not recorded', railError.code ?? 'unknown')
    }
    // A member who pays outside Brazil pays on Stripe. A Patrono plan that ends the rails (a year,
    // the lifetime one, Pix Automático) ends that subscription too once it is paid, so the account
    // is not charged for both: its Stripe customer goes on the attempt next to the other rails,
    // and Stripe is asked only at that payment (`_shared/stripeMemberRail.ts`). The key is set on
    // what the row holds now, only on an attempt nobody paid yet, and only when there is a
    // customer to name or one an earlier checkout of this attempt named: every other checkout
    // writes nothing here. A read or a write that fails keeps the sale and the subscription.
    const stripeCustomer = await heldStripeCustomer(asBillingDbClient(admin), user.id, plan)
    if (brPlanEndsStripeRail(plan)) {
      const { data: row, error: readError } = await admin.from('billing_attempts')
        .select('context')
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
        .maybeSingle()
      const context = record(row?.context)
      const { stripe: named, ...rails } = record(context.replaces)
      if (!readError && (stripeCustomer ?? null) !== (named ?? null)) {
        const replaces = { ...rails, ...(stripeCustomer ? { stripe: stripeCustomer } : {}) }
        const { error: railError } = await admin.from('billing_attempts')
          .update({ context: { ...context, replaces: Object.keys(replaces).length ? replaces : null } })
          .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
          .in('status', ['started', 'error'])
        if (railError) console.warn('[woovi-checkout] held Stripe customer not recorded', railError.code ?? 'unknown')
      } else if (readError) {
        console.warn('[woovi-checkout] held Stripe customer not recorded', readError.code ?? 'unknown')
      }
    }

    // The start is on the attempt before Woovi hears of the mandate: the payment reads it there to
    // add its month after the running period. Without it nothing is created (a mandate whose start
    // nobody recorded would restart the clock, or be charged weeks later with nothing saying so).
    if (start && !startStored && (start.mode === 'deferred' || start.append) && !await saveStart(start)) {
      return json({ error: 'woovi-attempt-write-failed' }, 500)
    }
    // A Patrono mandate that takes the place of the member one: the member mandate must be named on
    // the attempt before Woovi hears of the new one. Without it the new mandate would never take
    // its place and both would charge, so nothing is created and the page may try again.
    if (heldMandate) {
      const { data: row, error: readError } = await admin.from('billing_attempts')
        .select('context')
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
        .maybeSingle()
      if (readError || replacedRailsOf(row?.context).woovi !== heldMandate) {
        console.error('[woovi-checkout] member mandate not recorded on the Patrono attempt', readError?.code ?? 'not-named')
        return json({ error: 'woovi-attempt-write-failed' }, 500)
      }
    }

    // The claim priced this checkout. A pro-rata upgrade charges less than the catalog amount.
    const chargedAmount = Number(claim.amount)
    const amountBrl = Number.isFinite(chargedAmount) && chargedAmount > 0 ? chargedAmount : plan.amount
    const recurring = plan.recurring
    // A checkout of another plan may close this attempt while Woovi creates its mandate. A failure is
    // written only over an open status, or over the one this request found and resumed.
    const openStatuses = ['started', 'error', 'approved']
    const writableStatuses = [...openStatuses, ...(existing?.status ? [String(existing.status)] : [])]
    const subscriptionBody = (value: WooviRecurringStart | null) => wooviSubscriptionBody(
      correlationID, customer!, new Date(), plan, value?.mode === 'deferred' ? value.firstChargeAt : undefined,
    )
    const body = recurring ? subscriptionBody(start) : wooviChargeBody(correlationID, plan, amountBrl)
    let payload: WooviRecord
    try {
      if (recurring) {
        try {
          payload = await wooviCreateOrResumeSubscription(apiUrl, appId, body)
        } catch (error) {
          // Woovi refused the mandate that starts after the paid period (HTTP 400, nothing created).
          // The sale is kept: the same request opens the mandate that charges on approval, whose
          // payment adds its month after the paid period, and the page is told which one it got.
          // A refusal of that one too is the payer's, handled below.
          if (!(error instanceof WooviCreateRefusedError) || start?.mode !== 'deferred') throw error
          console.warn('[woovi-checkout] deferred start refused, charging on approval',
            JSON.stringify({ plan: plan.key, reason: error.providerError ?? null }))
          // The reason stays on the attempt as evidence: ASCII and short, the column holds 512 bytes.
          const reason = (error.providerError ?? 'refused').normalize('NFD').replace(/[^\x20-\x7e]/g, '').slice(0, 160)
          start = { mode: 'now', append: true, deferredRefused: reason }
          if (!await saveStart(start)) return json({ error: 'woovi-attempt-write-failed' }, 500)
          payload = await wooviCreateOrResumeSubscription(apiUrl, appId, subscriptionBody(start))
        }
      } else {
        payload = await wooviApiRequest(apiUrl, appId, '/api/v1/charge?return_existing=true', {
          method: 'POST', body: JSON.stringify(body),
        })
      }
    } catch (error) {
      // Woovi answered the create of a PIX Automático with HTTP 400: it refused the payer and created
      // nothing. The claim leaves `CREATING`, so the player corrects the form and sends it again at
      // once (a create still in flight would hold the retry for 30 s). Any other failure stays
      // indeterminate and keeps the claim as it was. That includes a 400 of the read that comes
      // before the create: it is no refusal of the payer and must not ask the form for an address.
      const refusal = recurring && error instanceof WooviCreateRefusedError ? error : null
      const evidence = admin.from('billing_attempts').update({
        error: error instanceof WooviApiError ? error.diagnostic : 'woovi-checkout-failed',
        ...(refusal ? { provider_status: 'CREATE_REFUSED' } : {}),
        updated_at: new Date().toISOString(),
      }).eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
      const { error: evidenceError } = await (recurring ? evidence.in('status', writableStatuses) : evidence)
      if (evidenceError) console.error('[woovi-checkout] could not persist provider failure')
      if (refusal) {
        // The short form sends no address. Woovi's guide and its help center disagree on whether
        // PIX Automático needs one, so a refusal of a request without it asks the form for the
        // address and the next try sends it: the sale is kept either way.
        const askAddress = !customer!.address
        console.warn('[woovi-checkout] recurring creation refused',
          JSON.stringify({ plan: plan.key, address: !askAddress, reason: refusal.providerError ?? null }))
        return json({ error: 'woovi-recurring-refused', ...(askAddress ? { askAddress: true } : {}) }, 400)
      }
      throw error
    }
    const details = wooviCheckoutDetails(plan, payload)
    const entity = record(recurring ? payload.subscription : payload.charge)
    // The page prints the terms of the charge from `start`, so it must be what the code on screen
    // does. A mandate Woovi holds in the journey that charges on approval is never shown as one
    // that charges nothing today.
    if (start?.mode === 'deferred'
      && wooviText(record(entity.pixRecurring).journey)?.toUpperCase() === 'PAYMENT_ON_APPROVAL') {
      console.warn('[woovi-checkout] mandate found in the journey that charges on approval')
      start = { mode: 'now', append: true, deferredRefused: 'journey-mismatch' }
      if (!await saveStart(start)) return json({ error: 'woovi-attempt-write-failed' }, 500)
    }
    if (!details || wooviText(entity.correlationID) !== correlationID
      || entity.value !== Math.round((recurring ? plan.amount : amountBrl) * 100)) {
      const invalid = admin.from('billing_attempts').update({
        status: 'error', error: 'invalid-woovi-checkout-response', updated_at: new Date().toISOString(),
      }).eq('provider', 'woovi').eq('attempt_key', attemptKey)
      // A Black Friday or PIX Automático claim closed meanwhile stays closed: `error` would count it
      // as open again.
      await (promoOnceKey || recurring ? invalid.in('status', ['started', 'error']) : invalid)
      return json({ error: 'invalid-woovi-checkout-response' }, 502)
    }
    // A Black Friday QR resumed after it expired never shows again: the attempt closes and the client
    // retries once with a fresh one, so the offer keeps one payable charge. Every other one-off Pix
    // does the same once Woovi says the charge ended (expired, deleted): the page gets a code it can
    // pay instead of the dead one. A status Woovi does not list as ended keeps the code on screen.
    const resumedStatus = wooviText(entity.status)?.toUpperCase()
    const resumedEnded = promoOnceKey
      ? !!resumedStatus && resumedStatus !== 'ACTIVE' && resumedStatus !== 'COMPLETED'
      : oneOpenPix && wooviChargeEnded(resumedStatus)
    if (!recurring && resumedEnded) {
      await markPromoChargeClosed(asBillingDbClient(admin), user.id, {
        provider: 'woovi', attemptKey, plan: plan.key, checkoutId: correlationID, paymentId: details.providerId,
      }, promoOnceKey ? 'promo-expired' : PIX_EXPIRED)
      return json({ ok: false, error: 'woovi-active-checkout', resumeAttemptId: crypto.randomUUID() }, 409)
    }

    const save = () => admin.from('billing_attempts').update({
      customer_id: details.customerId,
      subscription_id: recurring ? details.providerId : null,
      payment_id: recurring ? null : details.providerId,
      provider_status: details.providerStatus,
      // Keep the amount the claim actually priced and the provider accepted, including credit.
      amount: amountBrl,
      updated_at: new Date().toISOString(),
    }).eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
    // Black Friday: the claim may have been closed while Woovi created this charge (another checkout
    // of the offer found it abandoned and opened its own). The charge is saved only on an open claim
    // (or a paid one, resumed); otherwise it is deleted at Woovi and its QR never shows (review, 11/11).
    // PIX Automático: the same, when its mandate was canceled meanwhile.
    let saved = promoOnceKey || recurring
      ? await save().in('status', openStatuses).select('attempt_key')
      : await save()
    let mandateClosed = false
    // An event (a refused installment) moves the attempt too, and its mandate is still payable. Only a
    // canceled one is over; any other attempt is saved over exactly as it was just read.
    for (let reads = 0; recurring && !saved.error && !saved.data?.length && !mandateClosed && reads < 3; reads++) {
      const { data: moved, error: movedError } = await admin.from('billing_attempts')
        .select('status,provider_status,updated_at')
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
        .maybeSingle()
      if (movedError || !moved) return json({ error: 'woovi-checkout-not-saved' }, 500)
      mandateClosed = wooviMandateClosed(moved)
      if (!mandateClosed) {
        saved = await save().eq('status', moved.status).eq('updated_at', moved.updated_at).select('attempt_key')
      }
    }
    if (saved.error || (recurring && !mandateClosed && !saved.data?.length)) {
      return json({ error: 'woovi-checkout-not-saved' }, 500)
    }
    if (promoOnceKey && !saved.data?.length) {
      const deleted = await deleteOrphanWooviCharge({
        provider: 'woovi', attemptKey, plan: plan.key, checkoutId: correlationID, paymentId: details.providerId,
      }, promoDeps)
      console.warn('[woovi-checkout] promo claim closed while its charge was created',
        JSON.stringify({ plan: plan.key, attempt: attemptKey, charge: details.providerId, deleted }))
      return json({ error: 'billing-promo-pending' }, 409)
    }
    if (mandateClosed) {
      // Two mandates must never be alive: this one ends at Woovi and its code never shows. The page
      // is not sent to a fresh attempt, which would close the plan the account asked for last.
      console.warn('[woovi-checkout] attempt closed while its mandate was created', plan.key)
      const refusal = await closeMandate({
        attempt_key: attemptKey,
        checkout_id: correlationID,
        subscription_id: details.providerId,
        customer_id: details.customerId,
        context: start ? { recurringStart: start } : null,
      }, 'plan-switched')
      return refusal ?? reply(activeCheckoutReply())
    }
    const { data: targetSaved, error: targetError } = await admin.rpc('upsert_woovi_reconcile_target', {
      p_correlation_id: correlationID,
      p_user_id: user.id,
      p_plan: plan.key,
      p_provider_id: details.providerId,
      p_state: 'pending',
      p_next_reconcile_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      p_error: null,
    })
    if (targetError || targetSaved !== true) return json({ error: 'woovi-reconcile-target-not-saved' }, 500)

    // A gift charge keeps the note it was opened with (the claim never rewrites it). A request that
    // resumes it with another note, from this browser or from another one that was sent back to
    // it, is told so, and the page says it. A read that fails says nothing.
    let giftMessageKept = false
    if (plan.gift && existing) {
      const { data: opened, error: openedError } = await admin.from('billing_attempts')
        .select('gift_message')
        .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', user.id)
        .maybeSingle()
      if (openedError) console.warn('[woovi-checkout] gift note not read', openedError.code ?? 'unknown')
      giftMessageKept = !!opened && wooviText(giftMessage) !== wooviText(opened.gift_message)
    }

    return json({
      ok: true,
      provider: 'woovi',
      plan: plan.key,
      attemptId,
      status: 'pending',
      brCode: details.brCode,
      qrCodeImage: details.qrCodeImage,
      expiresAt: details.expiresAt,
      tier: plan.tier,
      gift: plan.gift,
      // The recipient's public display name only. The account UUID stays on the server.
      recipientName: wooviText(claim.recipientName),
      ...(giftMessageKept ? { giftMessageKept: true } : {}),
      // What the player actually pays, after any pro-rata upgrade credit.
      amountBrl,
      creditBrl: Number(claim.creditBrl) || 0,
      creditDays: Number(claim.creditDays) || 0,
      upgradeFrom: wooviText(claim.upgradeFrom),
      // PIX Automático: when the first charge happens. A page from before the field ignores it.
      ...(recurring && start ? { start: wooviPublicStart(start) } : {}),
    })
  } catch (error) {
    const status = error instanceof WooviApiError ? (error.status >= 500 ? 502 : 400) : 500
    const message = error instanceof WooviApiError ? error.message : 'woovi-checkout-failed'
    console.error('[woovi-checkout] failed', error instanceof WooviApiError ? error.diagnostic : message)
    return json({ error: message }, status)
  }
}))
