import type { SupabaseClient } from '@supabase/supabase-js'
import { invokeConfirmed, SESSION_UNAVAILABLE, type Confirmation } from './confirmedRequest'
import { recordEmailFunnelEvent } from './emailAttribution'
import { getOrCreateWooviAttempt } from './wooviAttempt'
import { CARD_CHECKOUT_PENDING, CHECKOUT_LEFT, isTrialRefusal, offerErrorMessage, PAYER_INVALID, PAYER_REQUIRED, STORE_SUBSCRIPTION_ACTIVE, type TrialRefusalCode } from './offerErrors'
import { failureCause } from './backendStatus'
import { hasJsonBody, INVALID_RPC_RESPONSE } from './rpcAnswer'
import { cloudEnabled, getSupabase, type InvokeAnswer, type RpcAnswer } from './lib/supabase'
import { isNativeExperience, nativeStoreProvider } from './native'
import { manageNativeSubscription, NATIVE_ALREADY_SUBSCRIBED, NATIVE_ORDER_TIMEOUT, nativeBillingConfigured, startNativeCheckout } from './nativeBilling'
import { L } from './i18n'
import { CHECKOUT_AWAY_KEY, rememberPendingMembershipPurchase, trackEvent } from './analytics'
import { claimPendingReferral } from './referrals'
import { billingCountry, billingRegionPayload, initializeBillingRegion } from './billingRegion'
import {
  checkoutPlanTier,
  dollarPricePeriodLabel,
  INTERNATIONAL_PRICES,
  internationalPriceLabel,
  membershipPlan,
  pricePeriodLabel,
  type MembershipPromoStatus,
} from './membershipTiers'

export type BillingProvider = 'asaas' | 'stripe' | 'abacatepay' | 'woovi' | 'apple' | 'google'
export type MemberCheckoutPlan = 'card' | 'pix' | 'pix-recurring' | 'card-annual' | 'pix-annual'
export type PatronCheckoutPlan =
  | 'patron-card'
  | 'patron-card-lifetime-member'
  | 'patron-upgrade-pix'
  | 'patron-pix'
  | 'patron-pix-recurring'
  | 'patron-pix-lifetime-member'
  | 'patron-pix-recurring-lifetime-member'
export type GiftCheckoutPlan = 'gift-pix' | 'gift-patron-pix'
export type LifetimeCheckoutPlan = 'lifetime-member' | 'lifetime-patron'
export type NativePatronCheckoutPlan = 'native-patron-monthly' | 'native-patron-annual'
/** The yearly Patrono plan: card renewing every year, or one PIX for a year. Web only. */
export type PatronAnnualCheckoutPlan = 'patron-card-annual' | 'patron-pix-annual'
/** Black Friday 2026: Brazilian web only, priced and dated by the server (`membership_promos`). */
export type BlackFridayCheckoutPlan =
  | 'black-2026-member-annual-card'
  | 'black-2026-member-annual-pix'
  | 'black-2026-patron-annual-card'
  | 'black-2026-patron-annual-pix'
  | 'black-2026-patron-upgrade-card'
  | 'black-2026-patron-upgrade-pix'
/**
 * Black Friday 2026 outside Brazil: website only, by card on Stripe, in US dollars. The server holds
 * the Stripe price and the first-period discount, so the client sends the plan key and no price id.
 */
export type BlackFridayUsdCheckoutPlan =
  | 'black-2026-member-annual-usd'
  | 'black-2026-patron-annual-usd'
  | 'black-2026-patron-upgrade-usd'
export type CheckoutPlan = MemberCheckoutPlan | PatronCheckoutPlan | GiftCheckoutPlan | LifetimeCheckoutPlan
  | NativePatronCheckoutPlan | PatronAnnualCheckoutPlan | BlackFridayCheckoutPlan | BlackFridayUsdCheckoutPlan

/** Plans Woovi charges over PIX. Everything else routes to the card providers. */
const WOOVI_CHECKOUT_PLANS: readonly CheckoutPlan[] = [
  'pix',
  'pix-recurring',
  'patron-upgrade-pix',
  'patron-pix',
  'patron-pix-recurring',
  'patron-pix-lifetime-member',
  'patron-pix-recurring-lifetime-member',
  'gift-pix',
  'gift-patron-pix',
  'lifetime-member',
  'lifetime-patron',
  'patron-pix-annual',
  'black-2026-member-annual-pix',
  'black-2026-patron-annual-pix',
  'black-2026-patron-upgrade-pix',
]

/** Plans only the Brazilian web rails sell: never a store, never Stripe. */
const BRAZIL_WEB_ONLY_PLANS: readonly CheckoutPlan[] = [
  'patron-card-annual',
  'patron-pix-annual',
  'black-2026-member-annual-card',
  'black-2026-member-annual-pix',
  'black-2026-patron-annual-card',
  'black-2026-patron-annual-pix',
  'black-2026-patron-upgrade-card',
  'black-2026-patron-upgrade-pix',
]

/** Plans only Stripe sells, on the website outside Brazil: never a store, never a Brazilian rail. */
const STRIPE_OFFER_PLANS: readonly CheckoutPlan[] = [
  'black-2026-member-annual-usd',
  'black-2026-patron-annual-usd',
  'black-2026-patron-upgrade-usd',
]

const WOOVI_RECURRING_PLANS: readonly CheckoutPlan[] = [
  'pix-recurring',
  'patron-pix-recurring',
  'patron-pix-recurring-lifetime-member',
]

/**
 * What a store build sells: the Membro plans (the store's monthly and yearly products) and the App
 * Store Patrono. Every other key is a web plan with no store product.
 */
const STORE_CHECKOUT_PLANS: readonly CheckoutPlan[] = [
  'card',
  'pix',
  'card-annual',
  'pix-annual',
  'native-patron-monthly',
  'native-patron-annual',
]

export function isWooviCheckoutPlan(plan: CheckoutPlan): boolean {
  return WOOVI_CHECKOUT_PLANS.includes(plan)
}

export function isRecurringCheckoutPlan(plan: CheckoutPlan): boolean {
  return WOOVI_RECURRING_PLANS.includes(plan)
}
export type BillingCycle = 'monthly' | 'annual'
export type CheckoutMethod = 'card' | 'pix' | 'pix-recurring'
/** `trial`: the 7-day free trial of the monthly card plan (src/memberTrial.ts). No other plan has one. */
export type CheckoutIntent = { method: CheckoutMethod; cycle: BillingCycle; trial?: boolean }

// Asaas incident 2026-08-31 resolved 2026-09-02 18:58 BRT; verified 2026-09-08.
// https://status.asaas.com/incidents/c5nf5s6d9mf1 — enable only for a confirmed new incident.
export const PIX_INSTABILITY_NOTICE = false

// Web billing follows the visitor's country. Native stores choose their own currency.
// Legacy clients without region initialization retain the previous domain behavior:
//   .com.br              -> AbacatePay when VITE_ABACATEPAY_ENABLED=1, else Asaas when VITE_ASAAS_ENABLED=1
//   38nil-test.pages.dev -> Asaas test surface when VITE_ASAAS_ENABLED=1
//   elsewhere            -> Stripe
// "Cancel" routes by the member's OWN provider (auth.provider), so existing members still manage
// their subscription through the provider they originally used.
export function isBrazil(): boolean {
  if (billingCountry() !== undefined) return billingCountry() === 'BR'
  return typeof location !== 'undefined' && /\.com\.br$/.test(location.hostname)
}

const asaasOn = (): boolean => import.meta.env.VITE_ASAAS_ENABLED === '1'
const abacatepayOn = (): boolean => import.meta.env.VITE_ABACATEPAY_ENABLED === '1'

/** Pix rolls out independently from the existing card provider. */
export function wooviPixAvailable(): boolean {
  return !isNativeExperience() && !nativeStoreProvider() && isBrazilBillingHost() && import.meta.env.VITE_WOOVI_ENABLED === '1'
}

export function pixRecurringAvailable(): boolean {
  return wooviPixAvailable() && import.meta.env.VITE_WOOVI_RECURRING_ENABLED === '1'
}

export function pixRecurringPriceLabel(): string {
  return `R$10${pricePeriodLabel('monthly')}`
}
const ASAAS_PENDING_KEY = '38-0:asaas-pending-checkout'
const PENDING_PROVIDER_KEY = '38-0:pending-checkout-provider'
// The account that left for the checkout. A mark without it is from a page older than the key.
const PENDING_ACCOUNT_KEY = '38-0:pending-checkout-account'
const PENDING_RECONCILE_COOLDOWN_MS = 2_500

/**
 * `trial` is the reconcile's word on a 7-day trial checkout (docs/member-trial.md), passed on as the
 * server sent it: src/memberTrialStatus.ts reads it (`checkoutTrialAnswer`).
 */
export type PendingCheckoutSyncResult = { ok: boolean; paid?: boolean; error?: string; trial?: unknown }

const pendingReconciles = new Map<string, Promise<PendingCheckoutSyncResult>>()
let recentPendingReconcile: {
  key: string
  completedAt: number
  result: PendingCheckoutSyncResult
} | null = null

function isAsaasTestHost(): boolean {
  if (typeof location === 'undefined') return false
  return /(^|\.)38nil-test\.pages\.dev$/.test(location.hostname) || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
}

/** Brazilian billing: the visitor's country, or the Asaas test hosts before the region resolves. */
export function isBrazilBillingHost(): boolean {
  return isBrazil() || (billingCountry() === undefined && isAsaasTestHost())
}

// Provider for a new subscription in this country.
type CheckoutProvider = BillingProvider | 'unavailable'

function newSubProvider(): CheckoutProvider {
  const nativeProvider = nativeStoreProvider()
  if (nativeProvider) return nativeProvider
  // A missing store bridge does not turn a native bundle into a website.
  if (isNativeExperience()) return 'unavailable'
  if (abacatepayOn() && isBrazilBillingHost()) return 'abacatepay'
  return asaasOn() && isBrazilBillingHost() ? 'asaas' : 'stripe'
}

// Stripe uses BRL in Brazil and USD elsewhere.
function stripePriceId(): string | undefined {
  return isBrazil() ? import.meta.env.VITE_STRIPE_PRICE_BRL : import.meta.env.VITE_STRIPE_PRICE_USD
}

// Patrono by card splits by currency like the member price. The server re-checks currency and amount.
function stripePatronPriceId(): string | undefined {
  return (isBrazil()
    ? import.meta.env.VITE_STRIPE_PATRON_PRICE_BRL
    : import.meta.env.VITE_STRIPE_PATRON_PRICE_USD) || undefined
}

// Brazil runs card subscriptions on Asaas. Stripe is the rail everywhere else.
export function patronCardAvailable(): boolean {
  const provider = newSubProvider()
  if (provider === 'asaas' || provider === 'abacatepay') return true
  return provider === 'stripe' && !!stripePatronPriceId()
}

/** The annual Patrono plan and the Black Friday card plans sell on the Asaas card rail only. */
export function asaasCardOffersAvailable(): boolean {
  return !nativeStoreProvider() && newSubProvider() === 'asaas'
}

/**
 * The Black Friday card plans in US dollars sell on Stripe only: on the website, to a visitor whose
 * country is known and is not Brazil. An unknown country sells nothing (the price would be a guess).
 */
export function stripeCardOffersAvailable(): boolean {
  const country = billingCountry()
  return !nativeStoreProvider() && newSubProvider() === 'stripe' && !!country && country !== 'BR'
}

export function billingConfigured(): boolean {
  if (!cloudEnabled) return false
  const provider = newSubProvider()
  if (provider === 'unavailable') return false
  if (provider === 'apple' || provider === 'google') return nativeBillingConfigured()
  return wooviPixAvailable() || provider === 'asaas' || provider === 'abacatepay' || !!stripePriceId()
}

// The card membership price shown in the UI. The currency follows the country that pays (R$10/R$90
// on BR billing, US$5/US$45 elsewhere); the period follows the language of the player. English says
// "US$5/mo" and "R$10/month": see `dollarPricePeriodLabel`.
export function priceLabel(cycle: BillingCycle = 'monthly'): string {
  const provider = newSubProvider()
  if (provider === 'unavailable') return ''
  const period = pricePeriodLabel(cycle)
  // In the apps the store sets the price (and its currency) per account: until the store answers
  // there is no price to print, so the line prints none instead of a "store price" placeholder.
  if (provider === 'apple' || provider === 'google') return ''
  if (isBrazil() || provider === 'asaas' || provider === 'abacatepay') {
    return `${cycle === 'annual' ? 'R$90' : 'R$10'}${period}`
  }
  return `${cycle === 'annual' ? 'US$45' : 'US$5'}${dollarPricePeriodLabel(cycle)}`
}

/** The card price in two parts, for a large amount and a small period: "R$10" and "mês" ("month", "mes"). */
export function priceLabelParts(cycle: BillingCycle = 'monthly'): { amount: string; period: string } {
  const label = priceLabel(cycle)
  const slash = label.indexOf('/')
  return slash < 0
    ? { amount: label, period: '' }
    : { amount: label.slice(0, slash), period: label.slice(slash + 1) }
}

// The Patrono card price by country: R$30 a month on BR billing, US$15 elsewhere, with the period in
// the language of the player. Both amounts come from the shared catalog, so no screen carries a
// price of its own.
export function patronPriceLabel(): string {
  const provider = newSubProvider()
  if (provider === 'unavailable' || provider === 'apple' || provider === 'google') return ''
  if (isBrazil() || provider === 'asaas' || provider === 'abacatepay') {
    return `R$${membershipPlan('patron-card')?.amountBrl ?? INTERNATIONAL_PRICES.patron}${pricePeriodLabel('monthly')}`
  }
  return internationalPriceLabel('patron')
}

/** The short two-tier price line the ad slots and banners print (no price where the store sets it). */
export function membershipTiersPriceLine(): string {
  const tier = (name: string, price: string) => (price ? `${name} ${price}` : name)
  return [
    tier(L('Membro', 'Member', 'Miembro'), priceLabel()),
    tier(L('Patrono', 'Patron', 'Patrono'), patronPriceLabel()),
  ].join(' · ')
}

// PIX is offered only by the Brazilian providers and is a one-off payment, so its label is kept
// separate from the recurring card price. The annual PIX price remains aligned with the annual card.
export function pixPriceLabel(cycle: BillingCycle = 'monthly'): string {
  return cycle === 'annual' ? 'R$90' : 'R$12'
}

export function checkoutIntentLabel(intent: CheckoutIntent, storePrice?: string | null): string {
  const cycle = intent.cycle === 'annual' ? L('Anual', 'Yearly', 'Anual') : L('Mensal', 'Monthly', 'Mensual')
  // In the apps the store charges, and how the account pays is set in the store: the line names
  // the period and the price the store returned for it (with its period), or the period alone.
  if (nativeStoreProvider()) return storePrice ? `${cycle} · ${storePrice}` : cycle
  if (intent.method === 'pix' && wooviPixAvailable()) return L('PIX avulso · R$12 · 30 dias · sem renovação', 'One-time PIX · R$12 · 30 days · no renewal', 'PIX único · R$12 · 30 días · sin renovación')
  if (intent.method === 'pix-recurring') return `${L('PIX Automático', 'Automatic PIX', 'PIX Automático')} · ${pixRecurringPriceLabel()}`
  const method = intent.method === 'pix' ? L('PIX', 'PIX', 'PIX') : L('Cartão', 'Card', 'Tarjeta')
  const price = intent.method === 'pix' ? pixPriceLabel(intent.cycle) : priceLabel(intent.cycle)
  return `${method} · ${cycle} · ${price}`
}

export function annualBillingAvailable(): boolean {
  const provider = newSubProvider()
  if (provider === 'apple' || provider === 'google') return true
  return isBrazilBillingHost() && (provider === 'asaas' || provider === 'abacatepay')
}

export function checkoutPlanFor(cycle: BillingCycle, method: CheckoutMethod): CheckoutPlan {
  if (method === 'pix-recurring') return 'pix-recurring'
  if (method === 'pix' && wooviPixAvailable()) return 'pix'
  if (cycle === 'annual') return method === 'pix' ? 'pix-annual' : 'card-annual'
  return method
}

export function checkoutIntentForPlan(plan: CheckoutPlan): CheckoutIntent {
  if (isRecurringCheckoutPlan(plan)) return { method: 'pix-recurring', cycle: 'monthly' }
  const annual = plan === 'card-annual' || plan === 'pix-annual' || plan === 'native-patron-annual'
    || plan === 'patron-card-annual' || plan === 'patron-pix-annual'
    || plan === 'black-2026-member-annual-card' || plan === 'black-2026-member-annual-pix'
    || plan === 'black-2026-patron-annual-card' || plan === 'black-2026-patron-annual-pix'
    || plan === 'black-2026-member-annual-usd' || plan === 'black-2026-patron-annual-usd'
  return {
    method: plan === 'pix-annual' || isWooviCheckoutPlan(plan) ? 'pix' : 'card',
    cycle: annual ? 'annual' : 'monthly',
  }
}

/**
 * Open lifetime promos, read straight from the server. A closed promo reports `active: false`.
 * Throws on an error (a read `signal` cancelled included) and on an answer it cannot read: only an
 * empty list from the server means there is no promo.
 */
export async function fetchMembershipPromoStatus(signal?: AbortSignal): Promise<MembershipPromoStatus[]> {
  const supabase = await getSupabase()
  if (!supabase) return []
  const call = supabase.rpc('membership_promo_status')
  const answer: RpcAnswer = await (signal ? call.abortSignal(signal) : call)
  const { data, error } = answer
  if (error) throw new Error(error.message)
  if (!Array.isArray(data)) throw new Error(INVALID_RPC_RESPONSE)
  const promos = data.flatMap((row): MembershipPromoStatus[] => {
    if (typeof row !== 'object' || row === null) return []
    const entry = row as Record<string, unknown>
    const key = typeof entry.key === 'string' ? entry.key : null
    if (!key) return []
    return [{
      key,
      tier: entry.tier === 'patron' ? 'patron' : 'member',
      amountBrl: typeof entry.amount_brl === 'number' ? entry.amount_brl : 0,
      remaining: typeof entry.remaining === 'number' ? entry.remaining : 0,
      startsAt: typeof entry.starts_at === 'string' ? entry.starts_at : null,
      endsAt: typeof entry.ends_at === 'string' ? entry.ends_at : null,
      active: entry.active === true,
      eligible: typeof entry.eligible === 'boolean' ? entry.eligible : null,
      // Black Friday in USD (Stripe, outside Brazil). An older server sends none of the three.
      amountUsd: typeof entry.amount_usd === 'number' ? entry.amount_usd : null,
      renewalUsd: typeof entry.renewal_usd === 'number' ? entry.renewal_usd : null,
      eligibleUsd: typeof entry.eligible_usd === 'boolean' ? entry.eligible_usd : null,
    }]
  })
  if (data.length > 0 && promos.length === 0) throw new Error(INVALID_RPC_RESPONSE)
  return promos
}

// PIX (one-off, ~30 days) is offered only by the Brazilian checkout providers.
export function pixAvailable(): boolean {
  if (wooviPixAvailable()) return true
  const provider = newSubProvider()
  if (provider === 'apple' || provider === 'google') return false
  return provider === 'asaas' || provider === 'abacatepay'
}

function pendingProvider(): 'asaas' | 'abacatepay' | null {
  try {
    if (typeof sessionStorage === 'undefined') return null
    const provider = sessionStorage.getItem(PENDING_PROVIDER_KEY)
    if (provider === 'abacatepay') return 'abacatepay'
    if (provider === 'asaas' || sessionStorage.getItem(ASAAS_PENDING_KEY) === '1') return 'asaas'
  } catch { /* sessionStorage can be unavailable in embedded browsers */ }
  return null
}

function setPendingProvider(provider: BillingProvider, userId: string) {
  try {
    if (typeof sessionStorage === 'undefined') return
    sessionStorage.setItem(PENDING_ACCOUNT_KEY, userId)
    if (provider === 'stripe') return
    sessionStorage.setItem(PENDING_PROVIDER_KEY, provider)
    if (provider === 'asaas') sessionStorage.setItem(ASAAS_PENDING_KEY, '1')
  } catch { /* best effort only */ }
}

// The trip to a trial checkout this page started, until the page is gone or Back stops it.
let tripUnderway: { account: string; plan: string; restore: () => void } | null = null
// A trip Back stopped after it was counted, kept for the tab: the next trip of that account to that
// plan, while the checkout it opened can still be open, is the same attempt, already counted once.
const TRIP_STOPPED_KEY = '38-0:checkout-trip-stopped'
const TRIP_STOPPED_FOR_MS = 60 * 60 * 1000

function takeStoppedTrip(account: string, plan: string): boolean {
  try {
    if (typeof sessionStorage === 'undefined') return false
    const raw = sessionStorage.getItem(TRIP_STOPPED_KEY)
    sessionStorage.removeItem(TRIP_STOPPED_KEY)
    const stopped = raw ? JSON.parse(raw) as { account?: unknown; plan?: unknown; at?: unknown } : null
    return stopped?.account === account && stopped.plan === plan
      && typeof stopped.at === 'number' && Date.now() - stopped.at < TRIP_STOPPED_FOR_MS
  } catch { return false }
}

function keepSessionMarks(keys: string[]): () => void {
  let before: (string | null)[] = []
  try {
    if (typeof sessionStorage !== 'undefined') before = keys.map((key) => sessionStorage.getItem(key))
  } catch { /* sessionStorage can be unavailable in embedded browsers */ }
  return () => {
    try {
      if (typeof sessionStorage === 'undefined') return
      keys.forEach((key, index) => {
        const value = before[index] ?? null
        if (value === null) sessionStorage.removeItem(key)
        else sessionStorage.setItem(key, value)
      })
    } catch { /* best effort only */ }
  }
}

/**
 * Back stopped the page on its way to a trial checkout (`window.stop()`): the visitor stays in the
 * game. The marks of a checkout to come back from go, and the next trip to the same checkout is not
 * counted again (its `checkout_started` was already sent). Nothing happens once the page is gone (a page the browser kept and showed again).
 */
export function stopCheckoutTrip(): void {
  const trip = tripUnderway
  if (!trip) return
  tripUnderway = null
  trip.restore()
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(TRIP_STOPPED_KEY, JSON.stringify({ account: trip.account, plan: trip.plan, at: Date.now() }))
    }
  } catch { /* best effort only */ }
}

/** False when another account of this tab left for the checkout: only that account recovers it. */
export function pendingCheckoutIsOf(userId: string | null): boolean {
  try {
    const buyer = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(PENDING_ACCOUNT_KEY)
    return !buyer || buyer === userId
  } catch { /* sessionStorage can be unavailable in embedded browsers */ }
  return true
}

export function hasPendingAsaasCheckoutRecovery(userId: string | null): boolean {
  return !!pendingProvider() && pendingCheckoutIsOf(userId)
}

export function clearPendingAsaasCheckoutRecovery(userId: string | null) {
  if (!pendingCheckoutIsOf(userId)) return
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(ASAAS_PENDING_KEY)
      sessionStorage.removeItem(PENDING_PROVIDER_KEY)
      sessionStorage.removeItem(PENDING_ACCOUNT_KEY)
    }
  } catch { /* sessionStorage can be unavailable in embedded browsers */ }
}

// The fields of a function's answer body; anything that is not an object has none.
function fieldsOf(body: unknown): object {
  return typeof body === 'object' && body !== null ? body : {}
}

// A fixed code for an answer's unusable URL: the log names its kind, never its value.
function urlRefusal(url: unknown): 'missing' | 'empty' | 'not-a-string' {
  if (url === undefined || url === null) return 'missing'
  return url === '' ? 'empty' : 'not-a-string'
}

// Pulls the real provider error out of a FunctionsHttpError (whose top-level message is generic).
async function detailOf(error: NonNullable<InvokeAnswer['error']>): Promise<string> {
  try {
    const { error: detail }: { error?: unknown } = fieldsOf(hasJsonBody(error.context) ? await error.context.json() : undefined)
    if (typeof detail === 'string' && detail) return detail
  } catch { /* keep the generic message */ }
  return failureCause(error)
}

// Start a checkout. Domestic providers receive a concrete plan:
//   card / pix = monthly; card-annual / pix-annual = yearly.
// Stripe currently uses the card monthly subscription. The provider returns a hosted URL we redirect
// to; on success the webhook grants membership and we land back on /?paid=1.
export function checkoutProvider(plan: CheckoutPlan): CheckoutProvider {
  return wooviPixAvailable() && isWooviCheckoutPlan(plan) ? 'woovi' : newSubProvider()
}

/** Where a checkout started. A gift from a multiplayer room names the room that announces it. */
export interface CheckoutContext {
  roomCode: string
}

export type CheckoutResult = {
  ok: boolean
  error?: string
  /**
   * The server's refusal when another try gets the same answer: today only an App Store or Google Play
   * subscription that renews (0184). `error` then says where the plan changes. The payer codes ask the
   * caller that sent `payerStep` for the payer's name and CPF/CNPJ (required) or to fix them (invalid).
   * An open card checkout that could not be closed asks the player to wait: `error` is that sentence
   * for any plan, so a caller shows it as it is. The native codes say the store order did not end:
   * the store account already holds the plan, or the store gave no answer in time. `session-unavailable`
   * says the account changed since the click: nothing opened, and `error` is a whole sentence.
   */
  code?: typeof STORE_SUBSCRIPTION_ACTIVE | typeof PAYER_REQUIRED | typeof PAYER_INVALID | typeof CARD_CHECKOUT_PENDING | typeof CHECKOUT_LEFT | typeof SESSION_UNAVAILABLE | TrialRefusalCode
    | typeof NATIVE_ALREADY_SUBSCRIBED | typeof NATIVE_ORDER_TIMEOUT
  /** A checkout that started the 7-day trial: the server's day of the first charge. */
  trial?: { days: number; firstChargeAt: string }
  inline?: {
    provider: 'woovi'
    plan: CheckoutPlan
    attemptId: string
    recipient?: string
    message?: string
    context?: CheckoutContext
  }
}

/** A checkout the membership page starts by plan key: Patrono, a gift or a lifetime promo. */
export interface MembershipCheckoutRequest extends CheckoutOptions {
  plan: CheckoutPlan
}

export interface CheckoutOptions {
  /** The session on screen at the click: the checkout and its answer are only for it. */
  owner?: Confirmation
  /** Public identifier of a gift recipient: a 64-hex user key or a multiplayer slug. */
  recipient?: string
  /** Optional note the recipient reads. The server trims it to 140 characters. */
  message?: string
  /** A gift bought inside a multiplayer room. The server checks that the payer holds a seat there. */
  context?: CheckoutContext
  /** The caller can show the card payer form: Asaas may then answer `billing-payer-required`. */
  payerStep?: boolean
  /** Name and CPF/CNPJ of who pays by card on Asaas. Never logged or stored by the client. */
  payer?: { name: string; cpfCnpj: string }
  /** The 7-day free trial of the monthly card plan: only `card` on Asaas sells it. */
  trial?: boolean
  /**
   * Asked with the server's day of the first charge of a trial, before the page leaves for the
   * checkout. A no stays on the page and answers `CHECKOUT_LEFT`.
   */
  confirmFirstCharge?: (firstChargeAt: string) => Promise<boolean>
  /**
   * Asked again right before the page leaves for the checkout, after the wait for the email funnel:
   * the visitor may have gone back meanwhile. A no stays on the page, counts no `checkout_started`
   * and answers `CHECKOUT_LEFT`. A yes is the moment the page leaves.
   */
  stillLeaving?: () => boolean
  /**
   * PIX Automático offered to a one-off PIX payer: the mandate starts when the period already paid
   * ends. The account drawer hands it to the PIX checkout screen, which sends it to woovi-checkout.
   */
  start?: 'after-paid-period'
}

function sessionChanged(): CheckoutResult {
  console.warn('[billing] checkout refused: the session is not the one on screen')
  return { ok: false, error: offerErrorMessage(SESSION_UNAVAILABLE), code: SESSION_UNAVAILABLE }
}

// Without an origin the request goes with whatever session is stored.
function invokeFor(supabase: SupabaseClient, name: string, body: Record<string, unknown>, origin?: Confirmation): Promise<InvokeAnswer> {
  return origin ? invokeConfirmed(supabase, name, body, origin) : supabase.functions.invoke(name, { body })
}

function nativeCheckoutUnavailable(): CheckoutResult {
  console.warn('[billing] native checkout unavailable')
  return { ok: false, error: L('Pagamento indisponível no app.', 'Payment is unavailable in the app.', 'Pago no disponible en la app.') }
}

export async function startCheckout(
  plan: CheckoutPlan = 'card',
  options: CheckoutOptions = {},
): Promise<CheckoutResult> {
  if (newSubProvider() === 'unavailable') return nativeCheckoutUnavailable()
  if (!nativeStoreProvider() && billingCountry() !== undefined) {
    const hadCountry = !!billingCountry()
    await initializeBillingRegion()
    if (!billingCountry()) return { ok: false, error: L(
      'Não consegui identificar seu país. Tente abrir o pagamento novamente.',
      'Could not identify your country. Please try opening checkout again.',
      'No pude identificar tu país. Intenta abrir el pago de nuevo.',
    ) }
    if (!hadCountry) return { ok: false, error: L(
      'País identificado. Confira o preço atualizado e clique novamente para continuar.',
      'Country identified. Review the updated price and click again to continue.',
      'País identificado. Revisa el precio actualizado y pulsa de nuevo para continuar.',
    ) }
  }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return { ok: false, error: 'not-signed-in' }
  const { owner } = options
  const left = () => !!owner && !owner.isCurrent()
  if ((owner && session.user.id !== owner.userId) || left()) return sessionChanged()
  await claimPendingReferral().catch((error) => console.warn('[referral] pre-checkout claim failed', error))
  const nativePatron = plan === 'native-patron-monthly' || plan === 'native-patron-annual'
  if (nativePatron && newSubProvider() !== 'apple') return { ok: false, error: 'native-patron-unavailable' }
  // In a store build every checkout below opens a store product, and a web plan (Patrono by PIX or
  // card, a gift, a lifetime promo) would open the Membro one. Refuse it instead of selling the
  // wrong product.
  if (nativeStoreProvider() && !STORE_CHECKOUT_PLANS.includes(plan)) {
    console.warn('[billing] store build refused a web plan:', plan)
    return { ok: false, error: offerErrorMessage('billing-plan-not-eligible') }
  }
  // The annual Patrono plan and Black Friday exist on the Brazilian web only. A store build never
  // sells them (guidelines 3.1.1/3.1.3) and Stripe never carries their price.
  const webOnly = BRAZIL_WEB_ONLY_PLANS.includes(plan)
  if (webOnly && (nativeStoreProvider() || !isBrazilBillingHost())) return { ok: false, error: offerErrorMessage('billing-plan-not-eligible') }
  if (webOnly && isWooviCheckoutPlan(plan) && !wooviPixAvailable()) return { ok: false, error: offerErrorMessage('woovi-unavailable') }
  if (webOnly && !isWooviCheckoutPlan(plan) && newSubProvider() !== 'asaas') return { ok: false, error: offerErrorMessage('billing-plan-not-eligible') }
  // Black Friday in US dollars is the other way round: Stripe only, never on Brazilian billing.
  const stripeOffer = STRIPE_OFFER_PLANS.includes(plan)
  if (stripeOffer && !stripeCardOffersAvailable()) return { ok: false, error: offerErrorMessage('billing-plan-not-eligible') }
  const origin = location.origin

  let res: InvokeAnswer
  if (isRecurringCheckoutPlan(plan) && !pixRecurringAvailable()) return { ok: false, error: 'woovi-recurring-unavailable' }
  if (wooviPixAvailable() && plan === 'pix-annual') plan = 'pix'
  const provider = checkoutProvider(plan)
  if (provider === 'unavailable') return nativeCheckoutUnavailable()
  const intent = checkoutIntentForPlan(plan)
  // A trial promised on any other plan or rail would open a checkout that charges at once: refuse it,
  // and the offer drops the trial (`forgetMemberTrialOffer`) so the plan sells as usual.
  const trial = options.trial === true
  if (trial && (provider !== 'asaas' || plan !== 'card')) {
    const code: TrialRefusalCode = provider !== 'asaas' ? 'billing-trial-not-offered' : 'billing-trial-plan'
    console.warn('[billing] trial refused on the client:', code, provider, plan)
    return { ok: false, error: offerErrorMessage(code), code }
  }
  // The plan key this checkout opens with (after the rewrite above) and the tier it sells.
  const tier = checkoutPlanTier(plan)
  // PostHog only: a checkout with a recipient is a gift, so gifts are not counted as the buyer's
  // membership (GA4 keeps its separate gift_* events).
  const product = options.recipient ? 'gift' : 'membership'
  const measureCheckout = () => recordEmailFunnelEvent('checkout_started', intent.method === 'pix-recurring' ? 'pix' : intent.method, intent.cycle)
  const waitForMeasurement = (event: Promise<void>) => Promise.race([event, new Promise<void>((resolve) => setTimeout(resolve, 1200))])
  if (provider === 'woovi' && isWooviCheckoutPlan(plan)) {
    const attemptId = getOrCreateWooviAttempt(session.user.id, plan, options.recipient)
    await waitForMeasurement(measureCheckout())
    if (left()) return sessionChanged()
    trackEvent('checkout_started', { provider, cycle: intent.cycle, method: intent.method, plan, tier }, { product })
    rememberPendingMembershipPurchase({ provider, cycle: intent.cycle, method: intent.method, product })
    return {
      ok: true,
      inline: {
        provider,
        plan,
        attemptId,
        ...(options.recipient ? { recipient: options.recipient } : {}),
        ...(options.message ? { message: options.message } : {}),
        ...(options.context ? { context: options.context } : {}),
      },
    }
  }
  if (provider === 'apple' || provider === 'google') {
    await waitForMeasurement(measureCheckout())
    // checkout_started / membership_purchased are tracked inside startNativeCheckout, which the
    // account modal also calls directly.
    if (left()) return sessionChanged()
    const order = await startNativeCheckout(
      plan === 'card-annual' || plan === 'pix-annual' || plan === 'native-patron-annual' ? 'annual' : 'monthly',
      session.user.id,
      nativePatron ? 'patron' : 'member',
      product,
    )
    return order.error === SESSION_UNAVAILABLE ? sessionChanged() : order
  }
  if (provider === 'asaas') {
    const payer = options.payer ? { payer: { name: options.payer.name.trim(), cpfCnpj: options.payer.cpfCnpj.replace(/\D/g, '') } } : {}
    res = await invokeFor(supabase, 'asaas-checkout', { plan, origin, ...billingRegionPayload(), ...(options.payerStep ? { payerForm: true } : {}), ...payer, ...(trial ? { trial: true } : {}) }, owner)
  } else if (provider === 'abacatepay') {
    res = await invokeFor(supabase, 'abacatepay-checkout', { plan, origin, ...billingRegionPayload() }, owner)
  } else {
    // The reduced patron price is a Brazilian (Asaas) discount tied to the lifetime promo, which
    // only sells over PIX. Stripe carries the full patron price only.
    if (plan === 'patron-card-lifetime-member') return { ok: false, error: 'billing-plan-not-eligible' }
    if (billingCountry() !== undefined && plan !== 'card' && plan !== 'patron-card' && !stripeOffer) {
      return { ok: false, error: L(
        'Escolha uma assinatura mensal no cartão para continuar.',
        'Choose a monthly card subscription to continue.',
        'Elige una suscripción mensual con tarjeta para continuar.',
      ) }
    }
    // A Stripe offer names the plan only: the server resolves its price and its discount.
    const price = stripeOffer ? undefined : plan === 'patron-card' ? stripePatronPriceId() : stripePriceId()
    if (!price && !stripeOffer) return { ok: false, error: 'billing-not-configured' }
    res = await invokeFor(supabase, 'create-checkout', { ...(price ? { price } : {}), origin, plan, ...billingRegionPayload() }, owner)
  }
  if (left() || res.error?.message === SESSION_UNAVAILABLE) return sessionChanged()
  if (res.error) {
    const detail = await detailOf(res.error)
    console.error('[billing] checkout failed:', detail)
    if (detail === STORE_SUBSCRIPTION_ACTIVE || detail === PAYER_REQUIRED || detail === PAYER_INVALID || detail === CARD_CHECKOUT_PENDING) return { ok: false, error: offerErrorMessage(detail), code: detail }
    if (trial && isTrialRefusal(detail)) return { ok: false, error: offerErrorMessage(detail), code: detail }
    return { ok: false, error: webOnly || stripeOffer ? offerErrorMessage(detail) : detail }
  }
  const { url, trial: answeredTrial }: { url?: unknown; trial?: unknown } = fieldsOf(res.data)
  if (typeof url !== 'string' || !url) {
    console.error('[billing] checkout answered without a url:', urlRefusal(url))
    return { ok: false, error: 'no-checkout-url' }
  }
  const started: { days?: unknown; firstChargeAt?: unknown } = trial ? fieldsOf(answeredTrial) : {}
  // A server that did not answer for the trial (one from before its rollout) opened a checkout that
  // charges today: the page promised nothing is charged today, so it does not go there.
  if (trial && typeof started.firstChargeAt !== 'string') {
    console.error('[billing] checkout answered without the trial it was asked for')
    return { ok: false, error: offerErrorMessage('billing-trial-not-offered'), code: 'billing-trial-not-offered' }
  }
  if (typeof started.firstChargeAt === 'string' && options.confirmFirstCharge && !(await options.confirmFirstCharge(started.firstChargeAt))) {
    return { ok: false, code: CHECKOUT_LEFT }
  }
  if (left()) return sessionChanged()
  let counted = false
  if (options.stillLeaving) {
    // Back can still cancel the trial while the email visit is pending.
    await waitForMeasurement(recordEmailFunnelEvent('visited'))
    if (left()) return sessionChanged()
    if (!options.stillLeaving()) return { ok: false, code: CHECKOUT_LEFT }
    counted = takeStoppedTrip(session.user.id, plan)
    // Send both events and start navigation in the same turn.
    if (!counted) void measureCheckout()
    const restore = keepSessionMarks([ASAAS_PENDING_KEY, PENDING_PROVIDER_KEY, PENDING_ACCOUNT_KEY, CHECKOUT_AWAY_KEY])
    tripUnderway = { account: session.user.id, plan, restore }
    // The page is gone: a Back on a page the browser kept is a way back from Asaas, not a stop.
    window.addEventListener('pagehide', () => { tripUnderway = null }, { once: true })
  } else {
    await waitForMeasurement(measureCheckout())
    if (left()) return sessionChanged()
  }
  if (!counted) trackEvent('checkout_started', { provider, cycle: intent.cycle, method: intent.method, plan, tier, ...(trial ? { trial: true } : {}) }, { product })
  rememberPendingMembershipPurchase({ provider, cycle: intent.cycle, method: intent.method, product })
  setPendingProvider(provider, session.user.id)
  location.href = url
  return typeof started.firstChargeAt === 'string'
    ? { ok: true, trial: { days: typeof started.days === 'number' ? started.days : 7, firstChargeAt: started.firstChargeAt } }
    : { ok: true }
}

// Best-effort recovery after returning from the BR hosted Checkout. The server verifies the current
// user's stored checkout against the provider before granting membership; the client never flips paid locally.
export async function syncPendingAsaasCheckout(owner?: Confirmation): Promise<PendingCheckoutSyncResult> {
  if (isNativeExperience() || nativeStoreProvider()) return { ok: false, error: 'web-checkout-unavailable' }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return { ok: false, error: 'not-signed-in' }
  if (owner && (session.user.id !== owner.userId || !owner.isCurrent())) {
    console.warn('[billing] checkout recovery waits: the session is not the one on screen')
    return { ok: false, error: SESSION_UNAVAILABLE }
  }
  const provider = pendingProvider() ?? (abacatepayOn() && isBrazilBillingHost() ? 'abacatepay' : 'asaas')
  const reconcileKey = `${session.user.id}:${provider}`
  const inFlight = pendingReconciles.get(reconcileKey)
  if (inFlight) return inFlight
  if (
    recentPendingReconcile?.key === reconcileKey
    && Date.now() - recentPendingReconcile.completedAt < PENDING_RECONCILE_COOLDOWN_MS
  ) return recentPendingReconcile.result

  const functionName = provider === 'abacatepay' ? 'abacatepay-reconcile' : 'asaas-reconcile'
  const reconcile = (async (): Promise<PendingCheckoutSyncResult> => {
    const answer: InvokeAnswer = await invokeFor(supabase, functionName, {}, owner)
    const { data, error } = answer
    if (error) return { ok: false, error: await detailOf(error) }
    const { paid, trial }: { paid?: unknown; trial?: unknown } = fieldsOf(data)
    return { ok: true, paid: !!paid, ...(trial ? { trial } : {}) }
  })()
  pendingReconciles.set(reconcileKey, reconcile)

  try {
    const result = await reconcile
    recentPendingReconcile = { key: reconcileKey, completedAt: Date.now(), result }
    return result
  } finally {
    if (pendingReconciles.get(reconcileKey) === reconcile) pendingReconciles.delete(reconcileKey)
  }
}

// Manage / cancel, routed by the member's OWN provider:
//   • stripe → on the website, opens the Stripe Customer Portal (redirect). Nothing is canceled until
//              the member confirms it there, so the answer has no `canceled`. Inside the apps,
//              stripe-cancel ends the renewal in place (see below).
//   • asaas  → cancels the Asaas subscription in place; `canceled` signals the UI (access rides until paid_until).
export async function manageSubscription(
  provider: BillingProvider | null,
  origin?: Confirmation,
): Promise<{ ok: boolean; error?: string; canceled?: boolean; trial?: boolean; accessUntil?: string | null }> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  if (!provider) return { ok: false, error: 'no-subscription' }

  if (provider === 'woovi') {
    const { cancelWooviSubscription } = await import('./wooviBilling')
    const result = await cancelWooviSubscription(origin)
    return result.ok ? { ...result, canceled: true } : result
  }

  const invoke = (name: string, body: Record<string, unknown> = {}) => invokeFor(supabase, name, body, origin)

  if (provider === 'asaas') {
    const answer = await invoke('asaas-cancel')
    const { data, error } = answer
    if (error) return { ok: false, error: await detailOf(error) }
    // A running free trial is removed, not paused: `trial` says so, and the access ends at
    // `accessUntil` (the 7 days promised) with nothing charged and nothing to reactivate.
    const { trial, accessUntil }: { trial?: unknown; accessUntil?: unknown } = fieldsOf(data)
    if (trial === true) return { ok: true, canceled: true, trial: true, accessUntil: typeof accessUntil === 'string' ? accessUntil : null }
    return { ok: true, canceled: true }
  }
  if (provider === 'abacatepay') {
    const cancel = await invoke('abacatepay-cancel')
    const { error } = cancel
    if (error) return { ok: false, error: await detailOf(error) }
    return { ok: true, canceled: true }
  }
  if (provider === 'apple' || provider === 'google') return manageNativeSubscription(origin?.isCurrent)
  if (provider === 'stripe' && (isNativeExperience() || nativeStoreProvider())) {
    // The apps never open the portal: it can offer a plan change, and its way back leads to the site's
    // plans and checkout (App Store 3.1.1, Google Play payments). The renewal ends with the paid period.
    const cancel = await invoke('stripe-cancel')
    const { error } = cancel
    if (error) return { ok: false, error: await detailOf(error) }
    return { ok: true, canceled: true }
  }
  const answer = await invoke('create-portal', { origin: location.origin })
  if (origin && !origin.isCurrent()) return { ok: false, error: SESSION_UNAVAILABLE }
  const { data, error } = answer
  if (error) return { ok: false, error: await detailOf(error) }
  const { url }: { url?: unknown } = fieldsOf(data)
  if (typeof url !== 'string' || !url) {
    console.error('[billing] portal answered without a url:', urlRefusal(url))
    return { ok: false, error: 'no-portal-url' }
  }
  location.href = url
  return { ok: true }
}

// Resume a paused Asaas subscription in place — no re-checkout, no new payment (Asaas keeps the card).
export async function reactivateSubscription(origin?: Confirmation): Promise<{ ok: boolean; error?: string }> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { error } = await invokeFor(supabase, 'asaas-reactivate', {}, origin)
  if (error) return { ok: false, error: await detailOf(error) }
  return { ok: true }
}
