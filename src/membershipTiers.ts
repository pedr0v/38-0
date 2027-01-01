// Client mirror of `supabase/functions/_shared/brPlans.ts`. The server still decides every price
// and every eligibility rule; this catalog only lets the UI label a plan before the call.
// `tests/membership-tiers.test.ts` asserts the two catalogs stay identical.

import { L } from './i18n'
import nativeStoreProducts from './nativeStoreProducts.json'

export type MembershipTier = 'member' | 'patron'
export type MembershipTierName = 'free' | MembershipTier
export type MembershipPlanCycle = 'monthly' | 'annual' | 'once' | 'lifetime'
export type MembershipPlanEligibility = 'any' | 'lifetime-member' | 'promo' | 'recurring-member' | 'patron-annual'

/** Which provider owns the next charge. `lifetime` and `none` have no charge to manage. */
export type SubscriptionRail =
  | 'stripe-card'
  | 'asaas-card'
  | 'woovi-pix-recurring'
  | 'pix-once'
  | 'native'
  | 'lifetime'
  | 'none'

/** membership-manage refuses a new move back to Membro on these rails, so no page offers it. */
const RAILS_WITHOUT_PLAN_SWITCH: ReadonlySet<SubscriptionRail> = new Set(['asaas-card', 'stripe-card', 'woovi-pix-recurring'])

export function planSwitchOffered(rail: SubscriptionRail): boolean {
  return !RAILS_WITHOUT_PLAN_SWITCH.has(rail)
}

export type SubscriptionChangeKind = 'downgrade-member' | 'upgrade-patron'

export interface SubscriptionPendingChange {
  kind: SubscriptionChangeKind
  effectiveAt: string | null
}

export interface SubscriptionPayment {
  plan: string
  amountBrl: number
  status: string
  createdAt: string | null
}

export interface SubscriptionGift {
  id: string
  payerName: string
  tier: MembershipTier
  days: number
  message: string | null
  createdAt: string | null
  seenAt: string | null
}

export interface SubscriptionStatus {
  tier: MembershipTierName
  rail: SubscriptionRail
  lifetimeMember: boolean
  lifetimePatron: boolean
  renewsAt: string | null
  paidUntil: string | null
  patronUntil: string | null
  memberSince: string | null
  subscriptionActive: boolean
  subscriptionCanceled: boolean
  /** The plan the recurring rail bills today. `null` on a one-off or lifetime account. */
  currentPlanKey: string | null
  /** Member days already paid that run past the patron clock. */
  savedMemberDays: number
  pendingChange: SubscriptionPendingChange | null
  payments: SubscriptionPayment[]
  gifts: SubscriptionGift[]
}

export type MembershipDowngradeResult =
  | { ok: false; error: string }
  | {
      ok: true
      /** `authorize-mandate` means the player must still approve a replacement PIX mandate. */
      action: 'scheduled' | 'authorize-mandate' | 'store-managed'
      effectiveAt: string | null
      brCode?: string
      qrCodeImage?: string
      attemptId?: string
      status: SubscriptionStatus | null
    }

export type MembershipPayMethod = 'pix' | 'pix-recurring' | 'card'

/** Both clocks hold this timestamp after a lifetime purchase. SQL: `public.membership_lifetime_until()`. */
export const LIFETIME_UNTIL = '2999-12-31T00:00:00Z'

const LIFETIME_UNTIL_MS = Date.parse(LIFETIME_UNTIL)

export function isLifetimeUntil(value: unknown): boolean {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) && parsed === LIFETIME_UNTIL_MS
}

export interface MembershipPlan {
  key: string
  tier: MembershipTier
  amountBrl: number
  cycle: MembershipPlanCycle
  gift: boolean
  lifetime: boolean
  eligibility: MembershipPlanEligibility
}

export const MEMBERSHIP_PLAN_CATALOG: readonly MembershipPlan[] = [
  { key: 'card', tier: 'member', amountBrl: 10, cycle: 'monthly', gift: false, lifetime: false, eligibility: 'any' },
  { key: 'pix', tier: 'member', amountBrl: 12, cycle: 'once', gift: false, lifetime: false, eligibility: 'any' },
  { key: 'pix-recurring', tier: 'member', amountBrl: 10, cycle: 'monthly', gift: false, lifetime: false, eligibility: 'any' },
  { key: 'card-annual', tier: 'member', amountBrl: 90, cycle: 'annual', gift: false, lifetime: false, eligibility: 'any' },
  { key: 'pix-annual', tier: 'member', amountBrl: 90, cycle: 'once', gift: false, lifetime: false, eligibility: 'any' },
  { key: 'patron-card', tier: 'patron', amountBrl: 30, cycle: 'monthly', gift: false, lifetime: false, eligibility: 'any' },
  { key: 'patron-card-lifetime-member', tier: 'patron', amountBrl: 20, cycle: 'monthly', gift: false, lifetime: false, eligibility: 'lifetime-member' },
  { key: 'patron-card-annual', tier: 'patron', amountBrl: 360, cycle: 'annual', gift: false, lifetime: false, eligibility: 'patron-annual' },
  { key: 'patron-pix', tier: 'patron', amountBrl: 36, cycle: 'once', gift: false, lifetime: false, eligibility: 'any' },
  { key: 'patron-pix-recurring', tier: 'patron', amountBrl: 30, cycle: 'monthly', gift: false, lifetime: false, eligibility: 'any' },
  { key: 'patron-pix-lifetime-member', tier: 'patron', amountBrl: 24, cycle: 'once', gift: false, lifetime: false, eligibility: 'lifetime-member' },
  { key: 'patron-pix-recurring-lifetime-member', tier: 'patron', amountBrl: 20, cycle: 'monthly', gift: false, lifetime: false, eligibility: 'lifetime-member' },
  { key: 'patron-pix-annual', tier: 'patron', amountBrl: 360, cycle: 'once', gift: false, lifetime: false, eligibility: 'patron-annual' },
  { key: 'patron-upgrade-pix', tier: 'patron', amountBrl: 30, cycle: 'once', gift: false, lifetime: false, eligibility: 'recurring-member' },
  { key: 'gift-pix', tier: 'member', amountBrl: 12, cycle: 'once', gift: true, lifetime: false, eligibility: 'any' },
  { key: 'gift-patron-pix', tier: 'patron', amountBrl: 36, cycle: 'once', gift: true, lifetime: false, eligibility: 'any' },
  { key: 'lifetime-member', tier: 'member', amountBrl: 90, cycle: 'lifetime', gift: false, lifetime: true, eligibility: 'promo' },
  { key: 'lifetime-patron', tier: 'patron', amountBrl: 270, cycle: 'lifetime', gift: false, lifetime: true, eligibility: 'promo' },
  { key: 'black-2026-member-annual-card', tier: 'member', amountBrl: 59, cycle: 'annual', gift: false, lifetime: false, eligibility: 'promo' },
  { key: 'black-2026-member-annual-pix', tier: 'member', amountBrl: 59, cycle: 'once', gift: false, lifetime: false, eligibility: 'promo' },
  { key: 'black-2026-patron-annual-card', tier: 'patron', amountBrl: 179, cycle: 'annual', gift: false, lifetime: false, eligibility: 'promo' },
  { key: 'black-2026-patron-annual-pix', tier: 'patron', amountBrl: 179, cycle: 'once', gift: false, lifetime: false, eligibility: 'promo' },
  { key: 'black-2026-patron-upgrade-card', tier: 'patron', amountBrl: 15, cycle: 'monthly', gift: false, lifetime: false, eligibility: 'promo' },
  { key: 'black-2026-patron-upgrade-pix', tier: 'patron', amountBrl: 15, cycle: 'once', gift: false, lifetime: false, eligibility: 'promo' },
]

export function membershipPlan(key: string | null | undefined): MembershipPlan | null {
  return MEMBERSHIP_PLAN_CATALOG.find((plan) => plan.key === key) ?? null
}

/**
 * The checkout keys that are not plans of the catalog, each with the tier it sells: the store
 * checkouts (`native-<tier>-<cycle>`, built by nativeBilling.ts) and the Black Friday offers in US
 * dollars on Stripe. A new checkout key outside the catalog needs its line here.
 */
const CHECKOUT_TIER_OUTSIDE_CATALOG: ReadonlyMap<string, MembershipTier> = new Map([
  ['native-member-monthly', 'member'],
  ['native-member-annual', 'member'],
  ['native-patron-monthly', 'patron'],
  ['native-patron-annual', 'patron'],
  ['black-2026-member-annual-usd', 'member'],
  ['black-2026-patron-annual-usd', 'patron'],
  ['black-2026-patron-upgrade-usd', 'patron'],
])

/**
 * The tier a checkout opened by this plan key sells, for the `tier` of `checkout_started`: the
 * catalog for its plans, the table above for the keys outside it. Nothing is read from the name of
 * the key. A key that neither knows counts as Membro and says so in the console of a dev build, so
 * a new plan does not reach the funnel under the wrong tier unnoticed.
 */
export function checkoutPlanTier(key: string): MembershipTier {
  const tier = membershipPlan(key)?.tier ?? CHECKOUT_TIER_OUTSIDE_CATALOG.get(key)
  if (tier) return tier
  if (import.meta.env.DEV) console.warn('[checkout] plan key without a tier, counted as member:', key)
  return 'member'
}

/** The patron plan for one payment method. A lifetime member pays the reduced price. */
export function patronPlanFor(input: { method: MembershipPayMethod; lifetimeMember: boolean }): MembershipPlan | null {
  if (input.method === 'card') {
    return membershipPlan(input.lifetimeMember ? 'patron-card-lifetime-member' : 'patron-card')
  }
  if (input.method === 'pix-recurring') {
    return membershipPlan(input.lifetimeMember ? 'patron-pix-recurring-lifetime-member' : 'patron-pix-recurring')
  }
  return membershipPlan(input.lifetimeMember ? 'patron-pix-lifetime-member' : 'patron-pix')
}

/** The yearly Patrono plan (12 x R$30) on a Brazilian web rail: card renewing every year, or one PIX. */
export function patronAnnualPlanFor(method: MembershipPayMethod): MembershipPlan | null {
  if (method === 'card') return membershipPlan('patron-card-annual')
  if (method === 'pix') return membershipPlan('patron-pix-annual')
  return null
}

/**
 * The website rails a member subscription renews on: the card in Brazil (Asaas), PIX Automático
 * (Woovi), or the card outside Brazil (Stripe).
 */
export type MemberRenewalRail = 'asaas' | 'woovi' | 'stripe'

/**
 * What subscribing to Patrono does to the member subscription the buyer still pays, so the Patrono
 * card can say it before the purchase. It restates what the server does once the first payment is
 * granted (`supabase/functions/_shared/membershipRails.ts`): the page never decides it.
 *
 * - `ends`: the member subscription stops. A Patrono plan that bills again by itself (a card
 *   subscription on Asaas, PIX Automático) takes the place of the member rail: a new card
 *   subscription removes the earlier one, and the rail of the other provider ends
 *   (`brRailSwitchEnds`). A yearly Patrono plan, by card or by one PIX, ends both rails
 *   (`membership_plan_replaces_rails`). The same plans end the subscription a member pays on
 *   Stripe (`brPlanEndsStripeRail`, `_shared/stripeMemberRail.ts`).
 * - `continues`: a one-off PIX of 30 days changes no rail, so the member subscription keeps charging
 *   next to the Patrono it pays for.
 * - null: nothing to say. The account pays no member subscription on these rails, the card is not
 *   charged by Asaas here (a Patrono by card on Stripe ends no earlier subscription), or the pick
 *   is PIX Automático on top of a member mandate, which woovi-checkout refuses (one mandate per
 *   account).
 */
export function memberRailAfterPatron(input: {
  method: MembershipPayMethod
  /** The yearly Patrono plan, not the monthly one. */
  annual: boolean
  memberRail: MemberRenewalRail | null
  /** The card checkout of this page is Asaas. Another card provider ends no Brazilian rail. */
  asaasCard: boolean
}): 'ends' | 'continues' | null {
  if (!input.memberRail) return null
  if (input.method === 'pix') return input.annual ? 'ends' : 'continues'
  if (input.method === 'pix-recurring') return input.memberRail === 'woovi' ? null : 'ends'
  return input.asaasCard ? 'ends' : null
}

/** One-off PIX plans that pay for a whole year rather than 30 days. */
const ANNUAL_ONE_OFF_PLANS = new Set(['pix-annual', 'patron-pix-annual', 'black-2026-member-annual-pix', 'black-2026-patron-annual-pix'])

export function giftPlanFor(tier: MembershipTier): MembershipPlan | null {
  return membershipPlan(tier === 'patron' ? 'gift-patron-pix' : 'gift-pix')
}

export function lifetimePlanFor(tier: MembershipTier): MembershipPlan | null {
  return membershipPlan(tier === 'patron' ? 'lifetime-patron' : 'lifetime-member')
}

export function membershipPriceLabel(plan: MembershipPlan): string {
  return `R$ ${plan.amountBrl}`
}

/**
 * Monthly card prices outside Brazil, in USD. Stripe holds the real prices; these exist so no
 * screen hard-codes a number. PIX plans (gifts and the lifetime promo) stay Brazil-only.
 */
export const INTERNATIONAL_PRICES: Record<MembershipTier, number> = { member: 5, patron: 15 }

/**
 * The period after a recurring price: `/mês`, `/month`, `/mes`. The currency of a price follows the
 * country that pays; its period follows the language of the player. Every price with a period reads
 * it here or in `dollarPricePeriodLabel`, so `US$5` is never followed by an English word on a
 * Portuguese screen, nor `R$10` by a Portuguese one on an English screen.
 */
export function pricePeriodLabel(cycle: 'monthly' | 'annual'): string {
  return cycle === 'annual' ? L('/ano', '/year', '/año') : L('/mês', '/month', '/mes')
}

/**
 * The period after a price in dollars: the same words, except that English keeps the short `/mo`
 * these prices always had. `US$5/month` is three letters longer, and for an English reader outside
 * Brazil that puts one more line in the menu offer, the Patrono header of the plans page and the
 * Passport button at 360px, and in the private-room reason of the lobby on a desktop.
 */
export function dollarPricePeriodLabel(cycle: 'monthly' | 'annual'): string {
  return cycle === 'annual' ? pricePeriodLabel('annual') : L('/mês', '/mo', '/mes')
}

export function internationalPriceLabel(tier: MembershipTier): string {
  return `US$${INTERNATIONAL_PRICES[tier]}${dollarPricePeriodLabel('monthly')}`
}

/**
 * The one price formatter the membership page uses. It adds the period to a recurring plan.
 * It writes `R$10/mês`, the tight style the rest of the app already prints; the PIX checkout keeps
 * the wider `membershipPriceLabel` above, because that screen shows the amount on its own line.
 */
export function membershipPlanPriceLabel(plan: MembershipPlan): string {
  const amount = `R$${plan.amountBrl}`
  if (plan.cycle === 'monthly' || plan.cycle === 'annual') return `${amount}${pricePeriodLabel(plan.cycle)}`
  return amount
}

/** The short line under the price: what the player gets for that money. */
export function membershipPlanCadenceLabel(plan: MembershipPlan): string {
  if (plan.cycle === 'lifetime') return L('pagamento único · pra sempre', 'one-time payment · forever', 'pago único · para siempre')
  if (plan.cycle === 'once' && ANNUAL_ONE_OFF_PLANS.has(plan.key)) return L('pagamento único · 1 ano', 'one-time payment · 1 year', 'pago único · 1 año')
  if (plan.cycle === 'once') return L('pagamento único · 30 dias', 'one-time payment · 30 days', 'pago único · 30 días')
  if (plan.cycle === 'annual') return L('renova todo ano · cancela quando quiser', 'renews every year · cancel anytime', 'se renueva cada año · cancela cuando quieras')
  return L('renova todo mês · cancela quando quiser', 'renews every month · cancel anytime', 'se renueva cada mes · cancela cuando quieras')
}

/**
 * A plan key in words, short enough for a payment row. A store product id names its store and its
 * plan, or only its store when the app does not know the id. Any other unknown key falls back to
 * the key itself, so a plan added on the server never prints an empty cell.
 */
export function membershipPlanShortLabel(planKey: string | null | undefined): string {
  if (!planKey) return '—'
  if (planKey === 'card') return L('Cartão', 'Card', 'Tarjeta')
  if (planKey === 'pix') return L('PIX avulso', 'One-time PIX', 'PIX por única vez')
  if (planKey === 'pix-recurring') return L('PIX automático', 'Automatic PIX', 'PIX automático')
  if (planKey === 'card-annual') return L('Cartão anual', 'Yearly card', 'Tarjeta anual')
  if (planKey === 'pix-annual') return L('PIX anual', 'Yearly PIX', 'PIX anual')
  if (planKey === 'patron-upgrade-pix') return L('Upgrade Patrono', 'Patron upgrade', 'Upgrade Patrono')
  if (planKey.startsWith('black-2026-')) {
    const offer = planKey.includes('upgrade')
      ? L('Upgrade Patrono', 'Patron upgrade', 'Upgrade Patrono')
      : `${membershipTierLabel(planKey.includes('patron') ? 'patron' : 'member')} ${L('anual', 'yearly', 'anual')}`
    return `Black Friday · ${offer}`
  }
  if (planKey === 'patron-card-annual') return `${membershipTierLabel('patron')} · ${L('Cartão anual', 'Yearly card', 'Tarjeta anual')}`
  if (planKey === 'patron-pix-annual') return `${membershipTierLabel('patron')} · ${L('PIX anual', 'Yearly PIX', 'PIX anual')}`
  const patron = membershipTierLabel('patron')
  if (planKey.startsWith('patron-')) {
    const rail = planKey.includes('pix-recurring')
      ? L('PIX automático', 'Automatic PIX', 'PIX automático')
      : planKey.includes('pix')
        ? L('PIX avulso', 'One-time PIX', 'PIX por única vez')
        : L('Cartão', 'Card', 'Tarjeta')
    return `${patron} · ${rail}`
  }
  const plan = membershipPlan(planKey)
  if (planKey.startsWith('gift-')) {
    return `${L('Presente', 'Gift', 'Regalo')} · ${membershipTierLabel(plan?.tier ?? 'member')}`
  }
  if (planKey.startsWith('lifetime-')) {
    return `${L('Vitalício', 'Lifetime', 'Vitalicio')} · ${membershipTierLabel(plan?.tier ?? 'member')}`
  }
  return storePlanLabel(planKey) ?? planKey
}

/**
 * The stores of the apps. `native-store-webhook` writes the store product id
 * (src/nativeStoreProducts.json) as the plan of an App Store or Google Play payment.
 */
const PLAN_STORES = [
  { prefix: 'ios_', name: 'App Store', products: nativeStoreProducts.apple },
  { prefix: 'play_', name: 'Google Play', products: nativeStoreProducts.google },
] as const

/** A store product in words, by its field in src/nativeStoreProducts.json. */
function storeProductLabel(product: string): string | null {
  if (product === 'monthly') return L('Membro mensal', 'Monthly member', 'Miembro mensual')
  if (product === 'annual') return L('Membro anual', 'Yearly member', 'Miembro anual')
  if (product === 'patronMonthly') return L('Patrono mensal', 'Monthly Patron', 'Patrono mensual')
  if (product === 'patronAnnual') return L('Patrono anual', 'Yearly Patron', 'Patrono anual')
  return null
}

/** A payment made in the App Store or Google Play: the store, then the plan. Null for any other key. */
function storePlanLabel(planKey: string): string | null {
  const store = PLAN_STORES.find((entry) => planKey.startsWith(entry.prefix))
  if (!store) return null
  const product = Object.entries(store.products).find(([, id]) => id === planKey)?.[0]
  const label = product ? storeProductLabel(product) : null
  return label ? `${store.name} · ${label}` : store.name
}

export function membershipTierLabel(tier: MembershipTier): string {
  return tier === 'patron' ? L('Patrono', 'Patron', 'Patrono') : L('Membro', 'Member', 'Miembro')
}

/** The tier a profile currently holds, from the two clocks. */
export function membershipTierOf(input: { paid: boolean; patron: boolean }): MembershipTierName {
  if (input.patron) return 'patron'
  return input.paid ? 'member' : 'free'
}

export interface MembershipPromoStatus {
  key: string
  tier: MembershipTier
  amountBrl: number
  remaining: number
  startsAt: string | null
  endsAt: string | null
  active: boolean
  /**
   * Black Friday rows only: whether the signed-in account may buy the offer now, by the same rules
   * the checkouts apply (0178). Null for visitors, for the lifetime rows and for an older server.
   */
  eligible?: boolean | null
  /**
   * Black Friday in US dollars (website outside Brazil, card on Stripe): the price of the first
   * period. Null on a row that does not sell in USD, and missing on an older server.
   */
  amountUsd?: number | null
  /** The full USD price the offer renews at: per year on the yearly offers, per month on the upgrade. */
  renewalUsd?: number | null
  /**
   * The server's answer for the signed-in account on the USD offer. `eligible` above answers for the
   * BRL one. Null for visitors, for rows outside Black Friday and for an older server.
   */
  eligibleUsd?: boolean | null
}

/** The lifetime promos that still sell: active on the server and with quota left. */
export function openLifetimePromos(promos: readonly MembershipPromoStatus[]): MembershipPromoStatus[] {
  // membership_promo_status() lists every promo row, Black Friday included. Only these two keys
  // are lifetime plans.
  return promos.filter((promo) => (promo.key === 'lifetime-member' || promo.key === 'lifetime-patron')
    && promo.active && promo.remaining > 0)
}
