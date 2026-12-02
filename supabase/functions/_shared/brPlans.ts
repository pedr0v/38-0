export type BrLegacyPlanKey = 'card' | 'pix' | 'pix-recurring' | 'card-annual' | 'pix-annual'
export type BrPatronPlanKey =
  | 'patron-card'
  | 'patron-card-lifetime-member'
  | 'patron-pix'
  | 'patron-pix-recurring'
  | 'patron-pix-lifetime-member'
  | 'patron-pix-recurring-lifetime-member'
export type BrGiftPlanKey = 'gift-pix' | 'gift-patron-pix'
export type BrUpgradePlanKey = 'patron-upgrade-pix'
export type BrLifetimePlanKey = 'lifetime-member' | 'lifetime-patron'
/** The annual Patrono plan: R$360 a year (12 x R$30), card renewing yearly or one Pix for a year. */
export type BrPatronAnnualPlanKey = 'patron-card-annual' | 'patron-pix-annual'
/** Black Friday 2026 (migration 0178). Each offer sells on both rails: card (Asaas) and Pix (Woovi). */
export type BrBlackFridayPlanKey =
  | 'black-2026-member-annual-card'
  | 'black-2026-member-annual-pix'
  | 'black-2026-patron-annual-card'
  | 'black-2026-patron-annual-pix'
  | 'black-2026-patron-upgrade-card'
  | 'black-2026-patron-upgrade-pix'
export type BrCheckoutPlanKey =
  | BrLegacyPlanKey
  | BrPatronPlanKey
  | BrGiftPlanKey
  | BrLifetimePlanKey
  | BrUpgradePlanKey
  | BrPatronAnnualPlanKey
  | BrBlackFridayPlanKey
export type BrPaymentMethod = 'card' | 'pix'
export type BrBillingCycle = 'monthly' | 'annual' | 'lifetime'
export type MembershipTier = 'member' | 'patron'
/**
 * `lifetime-member` = the buyer must already own a lifetime member clock. `promo` = the promo window
 * and quota decide (plus the offer rules of a Black Friday plan). `patron-annual` = the offer rules
 * of the annual Patrono plan alone. SQL: `membership_offer_ineligibility()`.
 */
export type BrPlanEligibility = 'any' | 'lifetime-member' | 'promo' | 'recurring-member' | 'patron-annual'

/** The offer rules that gate a plan on the server, beyond the catalog eligibility. */
export type BrPlanOffer = 'member-annual' | 'patron-annual' | 'patron-upgrade'

/** Plans the server prices per account, because a pro-rata credit changes the amount. */
export const BR_UPGRADE_PLAN_KEYS: readonly string[] = [
  'patron-pix',
  'patron-pix-lifetime-member',
  'patron-upgrade-pix',
]

export function isUpgradePlanKey(key: string): boolean {
  return BR_UPGRADE_PLAN_KEYS.includes(key)
}

export interface BrCheckoutPlan {
  key: BrCheckoutPlanKey
  method: BrPaymentMethod
  cycle: BrBillingCycle
  amount: number
  accessDays: number
  visibleDays: number
  asaasCycle?: 'MONTHLY' | 'YEARLY'
  itemDescription: string
  /** Tier the payment grants. A patron plan also extends the member clock. */
  tier: MembershipTier
  /** The payer buys access for another account. */
  gift: boolean
  /** The payment sets both clocks to the lifetime timestamp. */
  lifetime: boolean
  /** The provider charges the same amount again every period. */
  recurring: boolean
  eligibility: BrPlanEligibility
}

export const DAY_MS = 24 * 3600_000

/** Members never expire on this clock. SQL mirrors the value in `public.membership_lifetime_until()`. */
export const LIFETIME_UNTIL = '2999-12-31T00:00:00Z'

/** Lifetime plans still need a positive access period; the grant replaces it with the lifetime clock. */
const LIFETIME_ACCESS_DAYS = 20000

export const BR_CHECKOUT_PLANS: Record<BrCheckoutPlanKey, BrCheckoutPlan> = {
  card: {
    key: 'card',
    method: 'card',
    cycle: 'monthly',
    amount: 10,
    accessDays: 33,
    visibleDays: 30,
    asaasCycle: 'MONTHLY',
    itemDescription: 'Membro 38-0 · assinatura mensal',
    tier: 'member',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'any',
  },
  pix: {
    key: 'pix',
    method: 'pix',
    cycle: 'monthly',
    amount: 12,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Membro 38-0 · 30 dias (PIX)',
    tier: 'member',
    gift: false,
    lifetime: false,
    recurring: false,
    eligibility: 'any',
  },
  'pix-recurring': {
    key: 'pix-recurring',
    method: 'pix',
    cycle: 'monthly',
    amount: 10,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Membro 38-0 · Pix Automático mensal',
    tier: 'member',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'any',
  },
  'card-annual': {
    key: 'card-annual',
    method: 'card',
    cycle: 'annual',
    amount: 90,
    accessDays: 370,
    visibleDays: 365,
    asaasCycle: 'YEARLY',
    itemDescription: 'Membro 38-0 · assinatura anual',
    tier: 'member',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'any',
  },
  'pix-annual': {
    key: 'pix-annual',
    method: 'pix',
    cycle: 'annual',
    amount: 90,
    accessDays: 370,
    visibleDays: 365,
    itemDescription: 'Membro 38-0 · 1 ano (PIX)',
    tier: 'member',
    gift: false,
    lifetime: false,
    recurring: false,
    eligibility: 'any',
  },
  'patron-card': {
    key: 'patron-card',
    method: 'card',
    cycle: 'monthly',
    amount: 30,
    accessDays: 33,
    visibleDays: 30,
    asaasCycle: 'MONTHLY',
    itemDescription: 'Patrono 38-0 · mensal (cartão)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'any',
  },
  'patron-card-lifetime-member': {
    key: 'patron-card-lifetime-member',
    method: 'card',
    cycle: 'monthly',
    amount: 20,
    accessDays: 33,
    visibleDays: 30,
    asaasCycle: 'MONTHLY',
    itemDescription: 'Patrono 38-0 · mensal (cartão, membro vitalício)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'lifetime-member',
  },
  'patron-card-annual': {
    key: 'patron-card-annual',
    method: 'card',
    cycle: 'annual',
    amount: 360,
    accessDays: 370,
    visibleDays: 365,
    asaasCycle: 'YEARLY',
    itemDescription: 'Patrono 38-0 · assinatura anual',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'patron-annual',
  },
  'patron-pix': {
    key: 'patron-pix',
    method: 'pix',
    cycle: 'monthly',
    amount: 36,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Patrono 38-0 · 30 dias (PIX)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: false,
    eligibility: 'any',
  },
  'patron-pix-recurring': {
    key: 'patron-pix-recurring',
    method: 'pix',
    cycle: 'monthly',
    amount: 30,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Patrono 38-0 · Pix Automático mensal',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'any',
  },
  'patron-pix-lifetime-member': {
    key: 'patron-pix-lifetime-member',
    method: 'pix',
    cycle: 'monthly',
    amount: 24,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Patrono 38-0 · 30 dias (PIX, membro vitalício)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: false,
    eligibility: 'lifetime-member',
  },
  'patron-pix-recurring-lifetime-member': {
    key: 'patron-pix-recurring-lifetime-member',
    method: 'pix',
    cycle: 'monthly',
    amount: 20,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Patrono 38-0 · Pix Automático mensal (membro vitalício)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'lifetime-member',
  },
  'patron-pix-annual': {
    key: 'patron-pix-annual',
    method: 'pix',
    cycle: 'annual',
    amount: 360,
    accessDays: 370,
    visibleDays: 365,
    itemDescription: 'Patrono 38-0 · 1 ano (PIX)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: false,
    eligibility: 'patron-annual',
  },
  'patron-upgrade-pix': {
    key: 'patron-upgrade-pix',
    method: 'pix',
    cycle: 'monthly',
    amount: 30,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Patrono 38-0 · upgrade do mês corrente (PIX)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: false,
    eligibility: 'recurring-member',
  },
  'gift-pix': {
    key: 'gift-pix',
    method: 'pix',
    cycle: 'monthly',
    amount: 12,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Presente 38-0 · Membro por 30 dias (PIX)',
    tier: 'member',
    gift: true,
    lifetime: false,
    recurring: false,
    eligibility: 'any',
  },
  'gift-patron-pix': {
    key: 'gift-patron-pix',
    method: 'pix',
    cycle: 'monthly',
    amount: 36,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Presente 38-0 · Patrono por 30 dias (PIX)',
    tier: 'patron',
    gift: true,
    lifetime: false,
    recurring: false,
    eligibility: 'any',
  },
  'lifetime-member': {
    key: 'lifetime-member',
    method: 'pix',
    cycle: 'lifetime',
    amount: 90,
    accessDays: LIFETIME_ACCESS_DAYS,
    visibleDays: LIFETIME_ACCESS_DAYS,
    itemDescription: 'Membro 38-0 · vitalício (PIX)',
    tier: 'member',
    gift: false,
    lifetime: true,
    recurring: false,
    eligibility: 'promo',
  },
  'lifetime-patron': {
    key: 'lifetime-patron',
    method: 'pix',
    cycle: 'lifetime',
    amount: 270,
    accessDays: LIFETIME_ACCESS_DAYS,
    visibleDays: LIFETIME_ACCESS_DAYS,
    itemDescription: 'Patrono 38-0 · vitalício (PIX)',
    tier: 'patron',
    gift: false,
    lifetime: true,
    recurring: false,
    eligibility: 'promo',
  },
  'black-2026-member-annual-card': {
    key: 'black-2026-member-annual-card',
    method: 'card',
    cycle: 'annual',
    amount: 59,
    accessDays: 370,
    visibleDays: 365,
    asaasCycle: 'YEARLY',
    itemDescription: 'Membro 38-0 · anual (Black Friday: 1º ano)',
    tier: 'member',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'promo',
  },
  'black-2026-member-annual-pix': {
    key: 'black-2026-member-annual-pix',
    method: 'pix',
    cycle: 'annual',
    amount: 59,
    accessDays: 370,
    visibleDays: 365,
    itemDescription: 'Membro 38-0 · 1 ano (PIX, Black Friday)',
    tier: 'member',
    gift: false,
    lifetime: false,
    recurring: false,
    eligibility: 'promo',
  },
  'black-2026-patron-annual-card': {
    key: 'black-2026-patron-annual-card',
    method: 'card',
    cycle: 'annual',
    amount: 179,
    accessDays: 370,
    visibleDays: 365,
    asaasCycle: 'YEARLY',
    itemDescription: 'Patrono 38-0 · anual (Black Friday: 1º ano)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'promo',
  },
  'black-2026-patron-annual-pix': {
    key: 'black-2026-patron-annual-pix',
    method: 'pix',
    cycle: 'annual',
    amount: 179,
    accessDays: 370,
    visibleDays: 365,
    itemDescription: 'Patrono 38-0 · 1 ano (PIX, Black Friday)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: false,
    eligibility: 'promo',
  },
  'black-2026-patron-upgrade-card': {
    key: 'black-2026-patron-upgrade-card',
    method: 'card',
    cycle: 'monthly',
    amount: 15,
    accessDays: 33,
    visibleDays: 30,
    asaasCycle: 'MONTHLY',
    itemDescription: 'Patrono 38-0 · mensal (Black Friday: 1º mês)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: true,
    eligibility: 'promo',
  },
  'black-2026-patron-upgrade-pix': {
    key: 'black-2026-patron-upgrade-pix',
    method: 'pix',
    cycle: 'monthly',
    amount: 15,
    accessDays: 33,
    visibleDays: 30,
    itemDescription: 'Patrono 38-0 · 30 dias (PIX, Black Friday)',
    tier: 'patron',
    gift: false,
    lifetime: false,
    recurring: false,
    eligibility: 'promo',
  },
}

/** Black Friday 2026 plans. SQL: `membership_plan_promo_key()` (0178). */
export const BR_BLACK_FRIDAY_PLAN_KEYS: readonly BrBlackFridayPlanKey[] = [
  'black-2026-member-annual-card',
  'black-2026-member-annual-pix',
  'black-2026-patron-annual-card',
  'black-2026-patron-annual-pix',
  'black-2026-patron-upgrade-card',
  'black-2026-patron-upgrade-pix',
]

/** The promo row that dates a plan. Mirrors SQL `membership_plan_promo_key()`. */
export function brPlanPromoKey(key: string): string | null {
  if (key === 'lifetime-member' || key === 'lifetime-patron') return key
  if (key === 'black-2026-member-annual-card' || key === 'black-2026-member-annual-pix') return 'black-2026-member-annual'
  if (key === 'black-2026-patron-annual-card' || key === 'black-2026-patron-annual-pix') return 'black-2026-patron-annual'
  if (key === 'black-2026-patron-upgrade-card' || key === 'black-2026-patron-upgrade-pix') return 'black-2026-patron-upgrade'
  return null
}

/**
 * The Black Friday offer a plan sells, or null. Each offer sells once per account, with one open
 * charge at a time, on either rail. Mirrors SQL `membership_promo_once_key()`.
 */
export function brPromoOnceKey(key: string): string | null {
  const promo = brPlanPromoKey(key)
  return promo?.startsWith('black-2026-') ? promo : null
}

/** Both rails' plans of one Black Friday offer (`brPromoOnceKey`). */
export function brPromoOncePlanKeys(onceKey: string): BrBlackFridayPlanKey[] {
  return BR_BLACK_FRIDAY_PLAN_KEYS.filter((key) => brPromoOnceKey(key) === onceKey)
}

/** The offer rules that gate a plan. Mirrors SQL `membership_plan_offer()`. */
export function brPlanOffer(key: string): BrPlanOffer | null {
  if (key === 'black-2026-member-annual-card' || key === 'black-2026-member-annual-pix') return 'member-annual'
  if (key === 'black-2026-patron-annual-card' || key === 'black-2026-patron-annual-pix'
    || key === 'patron-card-annual' || key === 'patron-pix-annual') return 'patron-annual'
  if (key === 'black-2026-patron-upgrade-card' || key === 'black-2026-patron-upgrade-pix') return 'patron-upgrade'
  return null
}

/**
 * Plans whose payment pauses the account's other web recurring rails (an Asaas card subscription,
 * a Woovi Pix mandate), so the player never pays twice. Mirrors SQL `membership_plan_replaces_rails()`.
 * The R$15 Pix upgrade is one Patrono month on top of the member rail, which keeps running.
 * A lifetime plan replaces them too: the account keeps its access for good, with nothing to renew.
 * Which of those rails a lifetime Membro plan leaves running is `brPlanKeepsRail`.
 */
export const BR_RAIL_REPLACING_PLAN_KEYS: readonly BrCheckoutPlanKey[] = [
  'black-2026-member-annual-card',
  'black-2026-member-annual-pix',
  'black-2026-patron-annual-card',
  'black-2026-patron-annual-pix',
  'black-2026-patron-upgrade-card',
  'patron-card-annual',
  'patron-pix-annual',
  'lifetime-member',
  'lifetime-patron',
]

export function brPlanReplacesRails(key: string): boolean {
  return (BR_RAIL_REPLACING_PLAN_KEYS as readonly string[]).includes(key)
}

/**
 * Whether a paid plan that replaces the rails leaves running a rail that bills `railTier`. The
 * lifetime Membro plan pays for the member clock only: it ends what the account pays for the
 * membership, and the Patrono it pays on a card subscription or a Pix mandate keeps renewing, so
 * the account stays a Patron. The lifetime Patrono covers both clocks and ends every rail, and so
 * does every other replacing plan. A rail whose tier nothing tells (`null`) is not kept.
 */
export function brPlanKeepsRail(plan: BrCheckoutPlan, railTier: MembershipTier | null): boolean {
  return plan.lifetime && plan.tier === 'member' && railTier === 'patron'
}

/**
 * A plain plan that bills again by itself on its own rail: a card subscription (Asaas) or a Pix
 * Automático mandate (Woovi). Its first payment is a change of rail when the account paid on the
 * other provider: the rail it paid on there ends when the new plan covers what that rail bills, so
 * the player is not charged twice for it (`brRailSwitchEnds` says which one). The plans of
 * `BR_RAIL_REPLACING_PLAN_KEYS` stop the rails under their own, wider rule and are not switches; a
 * gift is paid for someone else.
 */
export function brPlanSwitchesRail(plan: BrCheckoutPlan): boolean {
  return plan.recurring && !plan.gift && !brPlanReplacesRails(plan.key)
}

/**
 * Whether a change of rail ends the rail of the other provider that bills `railTier`: one the new
 * plan covers. A Patrono plan covers both tiers (Patrono includes the membership, and there is no
 * paid upgrade any more), so it ends the Patrono rail and the member rail the account paid on. A
 * member plan covers the membership only: it ends a member rail, and a Patron who adds a member
 * plan keeps the Patrono rail. A rail whose tier nothing tells (`null`) is left as it is, whatever
 * the plan: that is also a rail billing never tied to the account.
 */
export function brRailSwitchEnds(plan: BrCheckoutPlan, railTier: MembershipTier | null): boolean {
  if (!railTier) return false
  return plan.tier === 'patron' || railTier === 'member'
}

/**
 * Whether a paid plan ends the subscription the account pays on Stripe (the card rail outside
 * Brazil), so a player who pays the membership there and subscribes to Patrono here is not charged
 * for both. The rule of the Brazilian rails, for the Patrono plans: the ones that replace the rails
 * (`BR_RAIL_REPLACING_PLAN_KEYS`: a year, the lifetime Patrono) and the ones that bill again by
 * themselves (`brPlanSwitchesRail`: the card subscription, Pix Automático). A Patrono plan covers
 * both tiers, so what the Stripe subscription bills never changes the answer. The one-off Pix of 30
 * days changes no rail, here as there, and neither does a gift.
 *
 * A member plan is left out: its payment adds nothing to the open member clock of a Stripe member
 * (`grant_billing_entitlement`), so ending the Stripe subscription would end the membership too.
 */
export function brPlanEndsStripeRail(plan: BrCheckoutPlan): boolean {
  if (plan.gift || plan.tier !== 'patron') return false
  return brPlanReplacesRails(plan.key) || brPlanSwitchesRail(plan)
}

/**
 * The full-price plan a Black Friday card subscription renews on. The first cycle bills the promo
 * price; once it is paid, the webhook moves the Asaas subscription to this plan's price.
 */
export const BR_BLACK_FRIDAY_RENEWAL_PLAN: Readonly<Partial<Record<BrCheckoutPlanKey, BrCheckoutPlanKey>>> = {
  'black-2026-member-annual-card': 'card-annual',
  'black-2026-patron-annual-card': 'patron-card-annual',
  'black-2026-patron-upgrade-card': 'patron-card',
}

export function brRenewalPlan(key: string): BrCheckoutPlan | null {
  const renewal = BR_BLACK_FRIDAY_RENEWAL_PLAN[key as BrCheckoutPlanKey]
  return renewal ? BR_CHECKOUT_PLANS[renewal] : null
}

/** Plans the hosted card providers (Asaas, AbacatePay, Stripe) still create. */
export const BR_LEGACY_PLAN_KEYS: readonly BrLegacyPlanKey[] = [
  'card',
  'pix',
  'pix-recurring',
  'card-annual',
  'pix-annual',
]

export function brPlanList(): BrCheckoutPlan[] {
  return Object.values(BR_CHECKOUT_PLANS)
}

export function brPlanFromKey(value: unknown): BrCheckoutPlan | null {
  if (typeof value !== 'string' || !value.trim()) return null
  // Own keys only: `constructor`, `toString` and the like are on every object and are no plan.
  return Object.hasOwn(BR_CHECKOUT_PLANS, value) ? BR_CHECKOUT_PLANS[value as BrCheckoutPlanKey] : null
}

/** A plan the card bills again every cycle: its checkout, once paid, is a card subscription. */
export function brCardSubscriptionPlan(plan: BrCheckoutPlan | null): plan is BrCheckoutPlan {
  return !!plan && plan.method === 'card' && plan.recurring
}

/** Card plans the hosted providers create for the Patrono tier. */
export const BR_PATRON_CARD_PLAN_KEYS: readonly BrCheckoutPlanKey[] = [
  'patron-card',
  'patron-card-lifetime-member',
]

/**
 * Card plans only the Asaas checkout sells: the annual Patrono plan and the Black Friday card
 * plans. Each one asks the server (`membership_card_offer`) for its price and eligibility first.
 */
export const BR_OFFER_CARD_PLAN_KEYS: readonly BrCheckoutPlanKey[] = [
  'patron-card-annual',
  'black-2026-member-annual-card',
  'black-2026-patron-annual-card',
  'black-2026-patron-upgrade-card',
]

export function brPlanFromRequest(value: unknown): BrCheckoutPlan | null {
  if (value === undefined || value === null || value === '') return BR_CHECKOUT_PLANS.card
  const plan = brPlanFromKey(value)
  if (!plan) return null
  const offered = BR_LEGACY_PLAN_KEYS.includes(plan.key as BrLegacyPlanKey)
    || BR_PATRON_CARD_PLAN_KEYS.includes(plan.key)
  if (!offered) return null
  return plan.key === 'pix-recurring' ? null : plan
}

/** An offer card plan, for the Asaas checkout only. Every other provider keeps `brPlanFromRequest`. */
export function brOfferCardPlanFromRequest(value: unknown): BrCheckoutPlan | null {
  const plan = brPlanFromKey(value)
  return plan && BR_OFFER_CARD_PLAN_KEYS.includes(plan.key) ? plan : null
}

export function brPlanFromAmount(amount: unknown, method?: BrPaymentMethod): BrCheckoutPlan | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null
  const rounded = Math.round(amount * 100) / 100
  if (rounded === 90) return method === 'pix' ? BR_CHECKOUT_PLANS['pix-annual'] : BR_CHECKOUT_PLANS['card-annual']
  if (rounded === 12) return BR_CHECKOUT_PLANS.pix
  if (rounded === 36) return BR_CHECKOUT_PLANS['patron-pix']
  if (rounded === 30) return method === 'pix' ? BR_CHECKOUT_PLANS['patron-pix-recurring'] : BR_CHECKOUT_PLANS['patron-card']
  if (rounded === 24) return BR_CHECKOUT_PLANS['patron-pix-lifetime-member']
  if (rounded === 20) {
    return method === 'pix'
      ? BR_CHECKOUT_PLANS['patron-pix-recurring-lifetime-member']
      : BR_CHECKOUT_PLANS['patron-card-lifetime-member']
  }
  if (rounded === 270) return BR_CHECKOUT_PLANS['lifetime-patron']
  if (rounded === 360) return method === 'pix' ? BR_CHECKOUT_PLANS['patron-pix-annual'] : BR_CHECKOUT_PLANS['patron-card-annual']
  // Black Friday prices are unique in the catalog, so a paid event without plan metadata still
  // becomes the access it paid for (fail-open). The stored checkout attempt stays authoritative.
  if (rounded === 59) return method === 'pix' ? BR_CHECKOUT_PLANS['black-2026-member-annual-pix'] : BR_CHECKOUT_PLANS['black-2026-member-annual-card']
  if (rounded === 179) return method === 'pix' ? BR_CHECKOUT_PLANS['black-2026-patron-annual-pix'] : BR_CHECKOUT_PLANS['black-2026-patron-annual-card']
  if (rounded === 15) return method === 'pix' ? BR_CHECKOUT_PLANS['black-2026-patron-upgrade-pix'] : BR_CHECKOUT_PLANS['black-2026-patron-upgrade-card']
  // Keep recognizing R$10 PIX payments created before the price change. Checkout metadata remains
  // authoritative; this is only the fail-open fallback for provider events that arrive without it.
  if (rounded === 10) return method === 'pix' ? BR_CHECKOUT_PLANS.pix : BR_CHECKOUT_PLANS.card
  return null
}

export function brAccessPeriodMs(plan: BrCheckoutPlan): number {
  return plan.accessDays * DAY_MS
}

export function brVisiblePeriodMs(plan: BrCheckoutPlan): number {
  return plan.visibleDays * DAY_MS
}

/** GA4 accepts two cycles only. A lifetime purchase reports as the long cycle. */
export function brGa4Cycle(plan: BrCheckoutPlan): 'monthly' | 'annual' {
  return plan.cycle === 'monthly' ? 'monthly' : 'annual'
}
