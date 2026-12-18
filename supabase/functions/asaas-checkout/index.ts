// Asaas hosted Checkout creator (BR billing). Called by the client (src/billing.ts) with the user's
// JWT. Creates an Asaas Checkout and returns its URL so the browser redirects the customer to pay.
//   plan 'card'        → RECURRENT credit-card subscription (R$10/mês, renews automatically)
//   plan 'pix'         → one-off PIX charge (R$12 = ~30 days, renew by paying again)
//   plan 'card-annual' → RECURRENT credit-card subscription (R$90/ano, renews automatically)
//   plan 'pix-annual'  → one-off PIX charge (R$90 = ~1 year, renew by paying again)
// The user_id rides on externalReference so the webhook maps every payment back to the user. Asaas's
// hosted page collects name/CPF/card; on success it redirects to /?paid=1 and fires the webhook.
//
// The Black Friday card plans bill a promo price once and renew at full price. Asaas does not let
// the price of a card subscription change after a paid invoice, and the hosted Checkout creates the
// subscription and charges it in one step, so those plans do not use it: the subscription is
// created through the API with the renewal price on it before the first payment, and the buyer
// pays its first invoice (promo price) on the Asaas invoice page (`_shared/asaasPromoInvoice.ts`).
// That needs an Asaas customer: the account's own from an earlier payment, or one registered with
// the name and CPF/CNPJ the page asks for (`payerForm` says the page can ask; `payer` carries them).
// Secret ASAAS_PROMO_INVOICE: unset = that path, and the hosted Checkout when Asaas refuses a step
// of it (the sale is kept; the renewal price is then the pending step of membershipRails);
// `strict` = never the hosted Checkout for these plans; `off` = always the hosted Checkout.
//
// `trial: true` asks for the 7-day free trial of plan 'card' (docs/member-trial.md): the database
// says whether the offer stands (`membership_trial_checkout`), the subscription is first charged on
// day 7, and the checkout attempt carries `context.trial` for the webhook that starts it.
//
// Deploy: `supabase functions deploy asaas-checkout`.
// Secrets needed (supabase secrets set ...): ASAAS_API_KEY (the production key, starts with $aact_).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient, safeCheckoutOrigin, brazilCheckoutMarket } from '../_shared/billing.ts'
import { brCardSubscriptionPlan, brOfferCardPlanFromRequest, brPlanFromRequest, brPromoOnceKey, brRenewalPlan } from '../_shared/brPlans.ts'
import { asaasText } from '../_shared/asaasPayments.ts'
import {
  openPromoInvoice,
  PAYER_INVALID,
  PAYER_REQUIRED,
  PromoInvoiceError,
  promoPayerOf,
  type PromoInvoice,
  type PromoPayer,
} from '../_shared/asaasPromoInvoice.ts'
import {
  CARD_CHECKOUT_PENDING,
  CARD_DUPLICATE,
  closeOpenCardCheckouts,
  otherOpenCardCheckout,
} from '../_shared/cardCheckouts.ts'
import { checkoutIneligibility } from '../_shared/checkoutEligibility.ts'
import { TRIAL_DAYS, TRIAL_PLAN_KEYS, TRIAL_REFUSAL_CODES, TRIAL_SWEEP_KEY, TRIAL_SWEEP_PENDING } from '../_shared/memberTrial.ts'
import { isLifetimeUntil } from '../_shared/membership.ts'
import { recordBillingAttempt } from '../_shared/membership.ts'
import { heldStripeCustomer, railDepsFromEnv } from '../_shared/membershipRails.ts'
import {
  closePromoCharge,
  openPromoChargeOf,
  PROMO_INVOICE_EVENT,
  recordPromoInvoice,
  reusableCardCheckout,
  settlePromoChargeForCard,
  type OpenPromoCharge,
} from '../_shared/promoCharges.ts'

const ASAAS_KEY = Deno.env.get('ASAAS_API_KEY')!
const ASAAS_API = 'https://api.asaas.com/v3'

// `membership_card_offer` raises these as its message. Each one is a caller or window state, not a
// server fault, so the client gets the reason and no checkout exists.
const OFFER_CONFLICT_CODES = new Set([
  'billing-plan-unknown',
  'billing-plan-not-eligible',
  'billing-promo-closed',
  'billing-promo-sold-out',
  // Black Friday: the account already bought this offer (one purchase per account and offer).
  'billing-promo-already-used',
  // The account pays a store subscription that still renews: no website plan for itself (0184). It
  // answers before the offer rules, so the player reads where the plan changes.
  'billing-store-subscription-active',
])

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

function asaasDate(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const val = (type: string) => parts.find((p) => p.type === type)?.value
  return `${val('year')}-${val('month')}-${val('day')}`
}

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined
}

/**
 * The Asaas item of a trial checkout says the trial first: the page shows the full price and "Pagar".
 * `firstDue` is YYYY-MM-DD. Asaas takes at most 30 characters of name and 150 of description.
 */
function trialItem(itemDescription: string, firstDue: string): { name: string; description: string } {
  const [year, month, day] = firstDue.split('-')
  return {
    name: `Membro 38-0 · ${TRIAL_DAYS} dias grátis`,
    description: `${TRIAL_DAYS} dias grátis, 1ª cobrança em ${day}/${month}/${year}. ${itemDescription}`,
  }
}

/** How the promo card plans open their charge (secret ASAAS_PROMO_INVOICE, see the top of the file). */
function promoInvoiceMode(): 'on' | 'strict' | 'off' {
  const mode = (Deno.env.get('ASAAS_PROMO_INVOICE') ?? '').trim().toLowerCase()
  return mode === 'off' || mode === 'strict' ? mode : 'on'
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user?.email) return json({ error: 'unauthorized' }, 401)

    const { plan: rawPlan, origin, billingCountry, payerForm, payer: rawPayer, trial: rawTrial } = await req.json()
    const safeOrigin = safeCheckoutOrigin(origin)
    if (!safeOrigin) return json({ error: 'invalid-origin' }, 400)
    if (billingCountry !== undefined && !brazilCheckoutMarket(safeOrigin, billingCountry)) {
      console.warn('[asaas-checkout] non-Brazil market')
      return json({ error: 'billing-country-changed' }, 409)
    }
    const offerPlan = brOfferCardPlanFromRequest(rawPlan)
    const plan = offerPlan ?? brPlanFromRequest(rawPlan)
    if (!plan) return json({ error: 'invalid-plan' }, 400)
    const isPix = plan.method === 'pix'
    const adminUrl = Deno.env.get('SUPABASE_URL')!
    const admin = createClient(adminUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    // The 7-day free trial (docs/member-trial.md): the plain monthly card plan only, and only when
    // the database says the offer stands for this account. A refusal or a check that failed opens
    // no checkout: a player who asked for a trial is never charged today, and no trial goes out
    // unchecked. A page from before the trial never sends `trial` and gets the checkout it always got.
    let trial: { days: number; firstDue: string; firstChargeAt: string } | null = null
    if (rawTrial === true) {
      if (offerPlan || !TRIAL_PLAN_KEYS.includes(plan.key)) return json({ error: 'billing-trial-plan' }, 409)
      const { data: trialOffer, error: trialError } = await admin.rpc('membership_trial_checkout', {
        p_user_id: user.id,
        p_plan: plan.key,
      })
      if (trialError) {
        const reason = (trialError.message ?? '').trim()
        if (TRIAL_REFUSAL_CODES.has(reason)) {
          console.warn('[asaas-checkout] trial refused', reason)
          return json({ error: reason }, 409)
        }
        console.error('[asaas-checkout] trial check failed', trialError.code ?? 'unknown', reason.slice(0, 80))
        return json({ error: 'billing-trial-check-failed' }, 503)
      }
      const offered = trialOffer && typeof trialOffer === 'object' ? trialOffer as Record<string, unknown> : {}
      const firstChargeAt = text(offered.firstChargeAt)
      const firstChargeMs = firstChargeAt ? Date.parse(firstChargeAt) : Number.NaN
      // Asaas charges on a calendar day of its account (Brasília). A first charge today or earlier
      // would charge the player now, so it is a fault, never a checkout.
      const firstDue = Number.isFinite(firstChargeMs) ? asaasDate(new Date(firstChargeMs)) : undefined
      if (!firstChargeAt || !firstDue || firstDue <= asaasDate()) {
        console.error('[asaas-checkout] trial check failed', 'invalid-first-charge')
        return json({ error: 'billing-trial-check-failed' }, 503)
      }
      trial = { days: TRIAL_DAYS, firstDue, firstChargeAt }
    }

    // The annual Patrono plan and the Black Friday card plans: the server decides eligibility, the
    // promo window and the price. The client only named the plan.
    let replaces: Record<string, string> = {}
    let promoOpen: OpenPromoCharge | null = null
    if (offerPlan) {
      const { data: offer, error: offerError } = await admin.rpc('membership_card_offer', {
        p_user_id: user.id,
        p_plan: offerPlan.key,
      })
      if (offerError) {
        const reason = (offerError.message ?? '').trim()
        if (OFFER_CONFLICT_CODES.has(reason)) {
          console.warn('[asaas-checkout] offer refused', reason)
          return json({ error: reason }, 409)
        }
        console.error('[asaas-checkout] offer check failed', offerError.code ?? 'unknown', reason.slice(0, 80))
        return json({ error: reason === 'billing-promo-misconfigured' ? reason : 'billing-offer-check-failed' }, 503)
      }
      const offerRow = offer && typeof offer === 'object' ? offer as Record<string, unknown> : {}
      if (offerRow.plan !== offerPlan.key
        || Math.round(Number(offerRow.amount) * 100) !== Math.round(offerPlan.amount * 100)) {
        console.error('[asaas-checkout] offer price differs from the catalog', offerPlan.key)
        return json({ error: 'billing-promo-misconfigured' }, 503)
      }
      const rails = offerRow.replaces && typeof offerRow.replaces === 'object' ? offerRow.replaces as Record<string, unknown> : {}
      replaces = Object.fromEntries(Object.entries(rails)
        .filter((entry): entry is [string, string] => (entry[0] === 'asaas' || entry[0] === 'woovi') && !!asaasText(entry[1])))
      promoOpen = openPromoChargeOf(offerRow.open)
    }

    // Every other plan: a member who pays in the App Store or Google Play buys none here while that
    // store subscription renews, because the store would keep charging next to it (0184). The offer
    // plans got the same answer from membership_card_offer above.
    if (!offerPlan) {
      const refusal = await checkoutIneligibility(asBillingDbClient(admin), user.id, plan.key, 'asaas-checkout')
      if (refusal) {
        console.warn('[asaas-checkout] plan refused', refusal)
        return json({ error: refusal }, 409)
      }
    }

    // One card subscription per account. The one this account holds now is removed at Asaas once
    // the first payment of the new one is granted (`replaceCardSubscription`), so a second purchase
    // never leaves two subscriptions charging. The server reads it, like the rails of an offer
    // plan; whether it still charges is asked of Asaas at that payment, not assumed here. A read
    // that fails keeps the sale and leaves the earlier subscription as it is.
    //
    // The Pix Automático mandate the account pays on is recorded the same way: the first payment
    // of the new subscription cancels it at Woovi when the new plan covers what it bills
    // (`replacePixMandate`: the same tier, or a member mandate under a new Patrono subscription),
    // so a player who changes from Pix to card is not charged on both. A mandate already cancelled
    // charges nothing and is not named.
    let replacesChargingRail = false
    if (!offerPlan && !isPix) {
      const { data: held, error: heldError } = await admin.from('profiles')
        .select('asaas_subscription_id,asaas_canceled,woovi_subscription_id,woovi_canceled').eq('id', user.id).maybeSingle()
      if (heldError) console.warn('[asaas-checkout] held recurring rails not read', heldError.code ?? 'unknown')
      const previous = asaasText(held?.asaas_subscription_id)
      const mandate = held?.woovi_canceled === true ? undefined : asaasText(held?.woovi_subscription_id)
      replaces = { ...(previous ? { asaas: previous } : {}), ...(mandate ? { woovi: mandate } : {}) }
      // A rail that still charges: a card subscription the player did not cancel, or a live mandate.
      replacesChargingRail = (!!previous && held?.asaas_canceled !== true) || !!mandate
    }

    // A member who pays outside Brazil pays on Stripe. A Patrono plan that ends the rails ends that
    // subscription too once it is paid, so the account is not charged for both: its Stripe customer
    // is recorded with the other rails, and Stripe is asked only at that payment
    // (`_shared/stripeMemberRail.ts`). Any other plan, or an account with no Stripe customer, names none.
    const stripeCustomer = await heldStripeCustomer(asBillingDbClient(admin), user.id, plan)
    if (stripeCustomer) replaces = { ...replaces, stripe: stripeCustomer }

    // A promo card plan opens its charge as an invoice of a subscription that already holds the
    // renewal price. That takes an Asaas customer: the account's own, or the payer the page sent.
    // A page that cannot ask for the payer (one loaded before this shipped) keeps the hosted Checkout.
    const renewalPlan = offerPlan ? brRenewalPlan(offerPlan.key) : null
    const invoiceMode = renewalPlan ? promoInvoiceMode() : 'off'
    let invoiceCustomerId: string | undefined
    let invoicePayer: PromoPayer | null = null
    let invoicePath = false
    if (offerPlan && renewalPlan && invoiceMode !== 'off') {
      const { data: asaasProfile } = await admin.from('profiles')
        .select('asaas_customer_id').eq('id', user.id).maybeSingle()
      invoiceCustomerId = asaasText(asaasProfile?.asaas_customer_id)
      const payerSent = rawPayer !== undefined && rawPayer !== null
      invoicePayer = payerSent ? promoPayerOf(rawPayer) : null
      invoicePath = !!invoiceCustomerId || !!invoicePayer
      if (!invoicePath && payerSent) return json({ error: PAYER_INVALID }, 400)
      // The charge of this offer still open and reusable is sent back below without asking again.
      if (!invoicePath && !reusableCardCheckout(promoOpen)) {
        if (payerForm === true) return json({ error: PAYER_REQUIRED }, 409)
        if (invoiceMode === 'strict') {
          console.warn('[asaas-checkout] promo card plan refused: the page cannot ask for the payer', offerPlan.key)
          return json({ error: 'billing-offer-check-failed' }, 503)
        }
        console.warn('[asaas-checkout] promo card plan on the hosted checkout: the page cannot ask for the payer', offerPlan.key)
      }
    }

    // Black Friday: one open charge per account and offer (0178). The hosted checkout of this offer
    // that still has time is reused; any other open charge of it (an older checkout, a Pix QR) is
    // closed at the provider first. A charge that cannot be closed blocks only this new checkout.
    const promoOnceKey = offerPlan ? brPromoOnceKey(offerPlan.key) : null
    if (promoOnceKey) {
      const decision = await settlePromoChargeForCard(asBillingDbClient(admin), { userId: user.id, open: promoOpen }, railDepsFromEnv())
      if (decision.kind === 'reuse') {
        console.log('[asaas-checkout] promo checkout reused', promoOnceKey)
        return json({ url: decision.url })
      }
      if (decision.kind === 'refuse') {
        console.warn('[asaas-checkout] promo checkout refused', promoOnceKey, decision.error)
        return json({ error: decision.error }, 409)
      }
    }

    const { data: prof } = await supa.from('profiles')
      .select('paid_until,patron_until').eq('id', user.id).maybeSingle()
    const memberUntil = asaasText(prof?.paid_until)

    // The reduced Patrono price exists only for an account that already owns a lifetime member clock.
    // The provider returns a timestamptz, so the comparison parses instead of matching strings.
    if (plan.eligibility === 'lifetime-member' && !isLifetimeUntil(memberUntil)) {
      return json({ error: 'billing-plan-not-eligible' }, 409)
    }

    // A card subscription's first charge starts TODAY for a new member, but on the date the current
    // paid period ENDS for a reactivation (cancelled then re-subscribed) — so we never double-charge
    // or hand out an extra free month. PIX is one-off and stacks onto paid_until in the webhook.
    // Patrono runs on its own clock, so it defers against patron_until, never against the member
    // clock; otherwise a lifetime member would get a first charge in the year 2999.
    // An offer plan always charges today: its promo price is valid only now, and the webhook pauses
    // the rail the account paid on before, whose next charge would otherwise land on the same date.
    // Its days stack on the paid clocks in the grant, so no paid day is lost.
    // A card subscription that takes the place of a rail that still charges (the monthly card
    // subscription or the PIX Automático mandate of a member who moves to the annual plan) charges
    // today too, for the same reason: that rail is ended only by this subscription's first payment,
    // and it would charge once more before a deferred date (a monthly payment grants 33 days for a
    // 30-day cycle). Its days stack after the paid period. A Membro plan bought by a Patron keeps the
    // deferral: it never ends a rail that bills Patrono (`brRailSwitchEnds`).
    const patronNow = !!asaasText(prof?.patron_until) && Date.parse(asaasText(prof?.patron_until)!) > Date.now()
    const chargesToday = replacesChargingRail && (plan.tier === 'patron' || !patronNow)
    let firstDue = asaasDate() // today in the Asaas account's local billing calendar
    if (!isPix && !offerPlan && !chargesToday) {
      const raw = plan.tier === 'patron' ? asaasText(prof?.patron_until) : memberUntil
      const until = raw && !isLifetimeUntil(raw) ? new Date(raw) : null
      if (until && until.getTime() > Date.now()) firstDue = asaasDate(until)
    }
    // A trial's subscription is first charged on day 7, the day the database set for it.
    if (trial) firstDue = trial.firstDue

    // One open card checkout per account (`_shared/cardCheckouts.ts`). Paid, each one becomes a
    // subscription that removes the one the account held when it opened, so two of them open at
    // once would leave two subscriptions charging. Every one still open and unpaid is cancelled at
    // Asaas first; one that cannot be closed refuses this checkout. A Black Friday plan settled the
    // charges of its own offer above, under the rules of the offer, so what is left for it to
    // close here are the checkouts of other plans.
    const cardSubscription = brCardSubscriptionPlan(plan)
    if (cardSubscription && !(await closeOpenCardCheckouts(asBillingDbClient(admin), { userId: user.id, plan }, railDepsFromEnv()))) {
      return json({ error: CARD_CHECKOUT_PENDING }, 409)
    }

    if (invoicePath && offerPlan && renewalPlan && promoOnceKey) {
      const deps = railDepsFromEnv()
      const db = asBillingDbClient(admin)
      const invoiceAttempt = (subscriptionId: string): OpenPromoCharge =>
        ({ provider: 'asaas', attemptKey: `checkout:${subscriptionId}`, plan: offerPlan.key, checkoutId: subscriptionId })
      // A subscription that exists at Asaas and could not be removed stays on record as an open
      // charge of the offer, so the next checkout and the scheduled sweep remove it.
      const keepOrphan = (subscriptionId: string, reason: string) => recordBillingAttempt(db, 'asaas', {
        attempt_key: `checkout:${subscriptionId}`,
        status: 'started',
        user_id: user.id,
        email: user.email,
        checkout_id: subscriptionId,
        subscription_id: subscriptionId,
        plan: offerPlan.key,
        tier: offerPlan.tier,
        provider_status: 'INVOICE_ORPHAN',
        event_type: PROMO_INVOICE_EVENT,
        amount: offerPlan.amount,
        error: reason,
      })
      let invoice: PromoInvoice | null = null
      try {
        invoice = await openPromoInvoice({
          userId: user.id,
          email: user.email,
          plan: offerPlan,
          renewal: renewalPlan,
          customerId: invoiceCustomerId,
          payer: invoicePayer ?? undefined,
          dueDate: firstDue,
          successUrl: `${safeOrigin}/?paid=1`,
        }, deps)
      } catch (error) {
        const failure = error instanceof PromoInvoiceError
          ? error
          : new PromoInvoiceError(error instanceof Error ? error.message : 'promo-invoice-failed')
        // Why Asaas refused, kept where billing evidence lives: the step that failed tells whether
        // this path works on the production account at all.
        console.error('[asaas-checkout] promo invoice not opened', JSON.stringify({
          plan: offerPlan.key, reason: failure.message, detail: failure.detail, orphan: !!failure.orphan, mode: invoiceMode,
        }))
        await recordBillingAttempt(db, 'asaas', {
          attempt_key: `promo-invoice:${user.id}:${offerPlan.key}`,
          status: 'ignored',
          user_id: user.id,
          plan: offerPlan.key,
          tier: offerPlan.tier,
          provider_status: 'PROMO_INVOICE_FAILED',
          event_type: PROMO_INVOICE_EVENT,
          error: (failure.detail ? `${failure.message} | ${failure.detail}` : failure.message).slice(0, 300),
        })
        if (failure.orphan) {
          await keepOrphan(failure.orphan, failure.message.slice(0, 120))
          return json({ error: 'billing-promo-pending' }, 409)
        }
        if (failure.payer) return json({ error: PAYER_INVALID }, 400)
        if (invoiceMode === 'strict') return json({ error: 'billing-offer-check-failed' }, 503)
        console.warn('[asaas-checkout] promo card plan on the hosted checkout: the invoice path failed', offerPlan.key)
      }
      if (invoice) {
        const opened = invoice
        const open = invoiceAttempt(opened.subscriptionId)
        // Whatever goes wrong from here removes the invoice again: the buyer never got its page.
        const abandon = async (reason: string) => {
          const closed = await closePromoCharge(db, { userId: user.id, open, reason }, deps)
          if (closed === 'failed') await keepOrphan(opened.subscriptionId, reason)
          return closed
        }
        // Recorded under the per-account lock of the offer, like a hosted checkout: when another
        // charge of it opened meanwhile or the offer was paid, this invoice is removed again.
        const recorded = await recordPromoInvoice(db, {
          userId: user.id, email: user.email, plan: offerPlan, invoice: opened, replaces,
        })
        if (!recorded.ok) {
          const closed = await abandon(recorded.refused ? 'promo-duplicate' : 'promo-invoice-not-linked')
          console.warn('[asaas-checkout] promo invoice not recorded', recorded.reason.slice(0, 80), closed)
          if (recorded.refused && (recorded.reason === 'billing-promo-pending' || OFFER_CONFLICT_CODES.has(recorded.reason))) {
            return json({ error: recorded.reason }, 409)
          }
          return json({ error: 'checkout-link-not-saved' }, 500)
        }
        // Another card checkout of the account opened at the same moment: this one gives way.
        if (await otherOpenCardCheckout(db, { userId: user.id, own: open.attemptKey })) {
          const closed = await abandon(CARD_DUPLICATE)
          console.warn('[asaas-checkout] two card checkouts at once: this invoice was closed', offerPlan.key, closed)
          return json({ error: CARD_CHECKOUT_PENDING }, 409)
        }
        return json({ url: opened.url })
      }
    }

    const body: Record<string, unknown> = {
      billingTypes: isPix ? ['PIX'] : ['CREDIT_CARD'],
      chargeTypes: isPix ? ['DETACHED'] : ['RECURRENT'],
      minutesToExpire: 60,
      callback: { successUrl: `${safeOrigin}/?paid=1`, cancelUrl: `${safeOrigin}/?paid=0` },
      items: [{
        ...(trial ? trialItem(plan.itemDescription, trial.firstDue) : {
          name: plan.tier === 'patron' ? 'Patrono 38-0' : 'Membro 38-0',
          description: plan.itemDescription,
        }),
        quantity: 1,
        value: plan.amount,
      }],
      externalReference: user.id, // maps every webhook payment back to the user
    }
    if (!isPix) body.subscription = { cycle: plan.asaasCycle, nextDueDate: firstDue }

    const res = await fetch(`${ASAAS_API}/checkouts`, {
      method: 'POST',
      headers: { access_token: ASAAS_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    if (!res.ok) {
      console.error('[asaas-checkout] error', res.status, JSON.stringify(data))
      return json({ error: data?.errors?.[0]?.description || 'asaas-error' }, 400)
    }
    if (!data.id) {
      console.error('[asaas-checkout] no checkout id in response', JSON.stringify(data))
      return json({ error: 'no-checkout-id' }, 400)
    }
    // Asaas does NOT copy externalReference onto the resulting payment, so we can't map the webhook
    // by it. Instead, store the checkout id on the profile now; the webhook payment carries it as
    // `checkoutSession`, so we map user → payment through it. (Service role: the user can't write paid.)
    const profileWrite = await admin.from('profiles').upsert({ id: user.id, asaas_checkout_id: data.id }, { onConflict: 'id' })
    if (profileWrite.error) {
      console.error('[asaas-checkout] checkout id profile write failed', JSON.stringify(profileWrite.error))
      return json({ error: 'checkout-link-not-saved' }, 500)
    }
    const sessionWrite = await admin.from('asaas_checkout_sessions').upsert({
      checkout_id: data.id,
      user_id: user.id,
    }, { onConflict: 'checkout_id' })
    if (sessionWrite.error && sessionWrite.error.code !== '42P01') {
      console.error('[asaas-checkout] checkout session write failed', JSON.stringify(sessionWrite.error))
      return json({ error: 'checkout-link-not-saved' }, 500)
    }
    if (sessionWrite.error?.code === '42P01') {
      console.warn('[asaas-checkout] asaas_checkout_sessions missing; falling back to profiles.asaas_checkout_id only')
    }
    // Asaas returns the hosted-checkout URL; field name has varied, so accept the common ones.
    const url = data.link || data.url || data.checkoutUrl || data.invoiceUrl
      || `https://www.asaas.com/checkoutSession/show?id=${data.id}`
    if (promoOnceKey) {
      // Recorded under the per-account lock of the offer. When another charge of it opened (two
      // checkouts at once) or the offer was paid meanwhile, this checkout is cancelled again.
      const { error: recordError } = await admin.rpc('record_card_offer_checkout', {
        p_user_id: user.id,
        p_plan: plan.key,
        p_checkout_id: data.id,
        p_email: user.email,
        p_checkout_url: url,
        p_replaces: Object.keys(replaces).length ? replaces : null,
      })
      if (recordError) {
        const reason = (recordError.message ?? '').trim()
        const closed = await closePromoCharge(asBillingDbClient(admin), {
          userId: user.id,
          open: { provider: 'asaas', attemptKey: `checkout:${data.id}`, plan: plan.key, checkoutId: data.id },
          reason: 'promo-duplicate',
        }, railDepsFromEnv())
        console.warn('[asaas-checkout] promo checkout not recorded', reason.slice(0, 80), closed)
        if (reason === 'billing-promo-pending' || OFFER_CONFLICT_CODES.has(reason)) return json({ error: reason }, 409)
        return json({ error: 'checkout-link-not-saved' }, 500)
      }
    } else {
      await recordBillingAttempt(asBillingDbClient(admin), 'asaas', {
        attempt_key: `checkout:${data.id}`,
        status: 'started',
        user_id: user.id,
        email: user.email,
        checkout_id: data.id,
        plan: plan.key,
        tier: plan.tier,
        provider_status: text(data.status) ?? 'CHECKOUT_CREATED',
        amount: plan.amount,
        // The rails the webhook pauses once this plan is paid, read by the server at checkout time.
        context: Object.keys(replaces).length ? { replaces } : undefined,
        // A trial checkout also carries its first charge day: the first charge of its subscription
        // starts the trial (`startCardTrial`), and only on a checkout that says so. `trialSweep`
        // puts it in the queue of the scheduled sweep, which starts the trial when no event did.
        ...(trial ? {
          context: {
            ...(Object.keys(replaces).length ? { replaces } : {}),
            trial: { days: trial.days, firstDue: trial.firstDue },
            [TRIAL_SWEEP_KEY]: TRIAL_SWEEP_PENDING,
          },
        } : {}),
      })
    }
    // Two card checkouts opened at the same moment both found nothing open. Now that this one is on
    // record, another one open means exactly that: this one is cancelled again and gives way.
    if (cardSubscription) {
      const own = `checkout:${data.id}`
      if (await otherOpenCardCheckout(asBillingDbClient(admin), { userId: user.id, own })) {
        const closed = await closePromoCharge(asBillingDbClient(admin), {
          userId: user.id,
          open: { provider: 'asaas', attemptKey: own, plan: plan.key, checkoutId: data.id },
          reason: CARD_DUPLICATE,
        }, railDepsFromEnv())
        console.warn('[asaas-checkout] two card checkouts at once: this one was closed', plan.key, closed)
        return json({ error: CARD_CHECKOUT_PENDING }, 409)
      }
    }
    if (!url) {
      console.error('[asaas-checkout] no url in response', JSON.stringify(data))
      return json({ error: 'no-checkout-url' }, 400)
    }
    return json(trial ? { url, trial: { days: trial.days, firstChargeAt: trial.firstChargeAt } } : { url })
  } catch (e) {
    return json({ error: String(e) }, 400)
  }
})
