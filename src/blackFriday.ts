// Black Friday 2026 on the website. The server owns the window, the prices and who may buy:
// `membership_promos` rows `black-2026-*` (migration 0178). This module only reads that state to
// decide what to show; every checkout is re-checked by `asaas-checkout` / `woovi-checkout` (Brazil)
// or `create-checkout` (everywhere else).
//
// Two surfaces share the one server window: BRL prices on the Brazilian rails (card on Asaas, Pix on
// Woovi), and USD prices by card on Stripe for a visitor whose country is known and is not Brazil.
// Never on the native apps (App Store 3.1.1/3.1.3, Google Play payments policy).
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { useAuth, type AuthValue } from './authContext'
import {
  asaasCardOffersAvailable,
  fetchMembershipPromoStatus,
  isBrazilBillingHost,
  stripeCardOffersAvailable,
  wooviPixAvailable,
  type CheckoutPlan,
} from './billing'
import { L } from './i18n'
import { isNativeExperience, nativeStoreProvider } from './native'
import { isLifetimeUntil, membershipPlan, pricePeriodLabel, type MembershipPromoStatus, type MembershipTier } from './membershipTiers'
import type { MemberPlan, MemberPlanScope } from './memberPlans'
import { loadRecords, RECORDS_CHANGED } from './records'
import type { StorageScope } from './storageScope'
import { onTabReturn } from './tabReturn'

export const BLACK_FRIDAY_CAMPAIGN = 'black-friday-2026'

export type BlackFridayOfferKey = 'member-annual' | 'patron-annual' | 'patron-upgrade'
/** The currency a surface sells in: BRL on Brazilian billing, USD on the website everywhere else. */
export type BlackFridayCurrency = 'BRL' | 'USD'

interface OfferDefinition {
  key: BlackFridayOfferKey
  promoKey: string
  tier: MembershipTier
  /** BRL, card on Asaas. */
  card: CheckoutPlan
  /** BRL, Pix on Woovi. */
  pix: CheckoutPlan
  /** USD, card on Stripe: the only rail outside Brazil. */
  usd: CheckoutPlan
  /** BRL only: the full-price plan the offer is compared with ("de") and renews on. */
  regularPlan: string
}

const OFFERS: readonly OfferDefinition[] = [
  {
    key: 'member-annual',
    promoKey: 'black-2026-member-annual',
    tier: 'member',
    card: 'black-2026-member-annual-card',
    pix: 'black-2026-member-annual-pix',
    usd: 'black-2026-member-annual-usd',
    regularPlan: 'card-annual',
  },
  {
    key: 'patron-annual',
    promoKey: 'black-2026-patron-annual',
    tier: 'patron',
    card: 'black-2026-patron-annual-card',
    pix: 'black-2026-patron-annual-pix',
    usd: 'black-2026-patron-annual-usd',
    regularPlan: 'patron-card-annual',
  },
  {
    key: 'patron-upgrade',
    promoKey: 'black-2026-patron-upgrade',
    tier: 'patron',
    card: 'black-2026-patron-upgrade-card',
    pix: 'black-2026-patron-upgrade-pix',
    usd: 'black-2026-patron-upgrade-usd',
    regularPlan: 'patron-card',
  },
]

/**
 * The offers the screens list. The Patrono upgrade offer left them with the paid upgrade: a member
 * subscribes to Patrono at the catalog price, or takes the Patrono year. Its promo row and its plans
 * stay in OFFERS, so a purchase already under way (a checkout that waited for a sign-in, a Pix code
 * still open) keeps its name and its rail, and the server goes on accepting them.
 */
const LISTED_OFFERS: readonly OfferDefinition[] = OFFERS.filter((offer) => offer.key !== 'patron-upgrade')

export interface BlackFridayOffer extends OfferDefinition {
  /** The currency of `price` and `regular`, and so the rails that sell the offer. */
  currency: BlackFridayCurrency
  /** What the server sells the first period for (`amount_brl` or `amount_usd` of the promo row). */
  price: number
  /**
   * The full price of the same period, which the card renews at. BRL: from the plan catalog. USD: the
   * server's `renewal_usd`.
   */
  regular: number
  endsAt: string | null
  /**
   * The server's answer for the signed-in account in this currency (`eligible` or `eligible_usd` of
   * `membership_promo_status()`): the same rules the checkouts apply, including one purchase per
   * account. Null for a visitor.
   */
  eligible: boolean | null
}

/** The account facts the page already has. The server re-checks all of them at checkout. */
export interface BlackFridayAccount {
  isRegistered: boolean
  paid: boolean
  patron: boolean
  lifetimeMember: boolean
  lifetimePatron: boolean
  subscriptionActive: boolean
  /** Stripe only reports a renewal that was canceled (`stripe_canceled`), never one that is active. */
  subscriptionCanceled?: boolean
  provider: string | null
  paidUntil?: string | null
  patronUntil?: string | null
}

/** The account facts of the signed-in session (`useAuth`), as every Black Friday surface reads them. */
export function blackFridayAccount(auth: Pick<AuthValue, 'isRegistered' | 'paid' | 'patron' | 'lifetimeMember'
  | 'lifetimePatron' | 'subscriptionActive' | 'subscriptionCanceled' | 'provider' | 'paidUntil' | 'patronUntil'>): BlackFridayAccount {
  return {
    isRegistered: auth.isRegistered,
    paid: auth.paid,
    patron: auth.patron,
    lifetimeMember: auth.lifetimeMember,
    lifetimePatron: auth.lifetimePatron,
    subscriptionActive: auth.subscriptionActive,
    subscriptionCanceled: auth.subscriptionCanceled === true,
    provider: auth.provider,
    paidUntil: auth.paidUntil ?? null,
    patronUntil: auth.patronUntil ?? null,
  }
}

/**
 * Where the campaign shows, by the currency it sells in: BRL on Brazilian billing, USD on the website
 * for a visitor whose country is known and is not Brazil, nowhere else. The native apps never show
 * the campaign or its prices.
 */
export function blackFridaySurface(): BlackFridayCurrency | null {
  if (isNativeExperience() || nativeStoreProvider()) return null
  if (isBrazilBillingHost()) return 'BRL'
  return stripeCardOffersAvailable() ? 'USD' : null
}

/**
 * The offers the server reports open now, with the price it charges in `currency`. The window is the
 * same for both currencies; a row without USD amounts (or an older server) sells nothing in USD.
 */
export function openBlackFridayOffers(
  promos: readonly MembershipPromoStatus[],
  now: number,
  currency: BlackFridayCurrency = 'BRL',
): BlackFridayOffer[] {
  const usd = currency === 'USD'
  return LISTED_OFFERS.flatMap((offer): BlackFridayOffer[] => {
    const promo = promos.find((row) => row.key === offer.promoKey)
    if (!promo || !promo.active || promo.remaining <= 0) return []
    if (promo.startsAt && Date.parse(promo.startsAt) > now) return []
    if (promo.endsAt && Date.parse(promo.endsAt) <= now) return []
    const price = (usd ? promo.amountUsd : promo.amountBrl) ?? 0
    // BRL: the catalog plan the offer renews on. USD: the server sends the renewal price.
    const regular = (usd ? promo.renewalUsd : membershipPlan(offer.regularPlan)?.amountBrl) ?? 0
    if (price <= 0 || regular <= 0) return []
    const eligible = usd ? promo.eligibleUsd : promo.eligible
    return [{
      ...offer,
      currency,
      price,
      regular,
      endsAt: promo.endsAt,
      eligible: typeof eligible === 'boolean' ? eligible : null,
    }]
  })
}

const DAY_MS = 86_400_000

/**
 * Mirrors SQL `membership_offer_ineligibility()` closely enough to hide offers the server refuses.
 * Used for visitors and while the server has not answered for the account (`offer.eligible`).
 * These are the rules of the BRL offers; `blackFridayUsdOfferEligible` holds the USD ones.
 */
export function blackFridayOfferEligible(offer: BlackFridayOfferKey, account: BlackFridayAccount, now: number): boolean {
  // A store, Stripe or AbacatePay subscription cannot be paused from here, so it would keep charging.
  const foreignRail = account.paid && (account.provider === 'apple' || account.provider === 'google' || account.provider === 'stripe')
  if (foreignRail || (account.provider === 'abacatepay' && account.subscriptionActive)) return false
  if (offer === 'patron-annual') {
    if (account.lifetimePatron) return false
    // A Patrono who already holds a year is not sold another one at the promo price.
    const patronUntil = account.patronUntil ? Date.parse(account.patronUntil) : NaN
    return !(Number.isFinite(patronUntil) && patronUntil > now + 45 * DAY_MS)
  }
  if (offer === 'member-annual') {
    if (account.patron || account.lifetimeMember || account.lifetimePatron) return false
    if (!account.paid) return true
    const until = account.paidUntil ? Date.parse(account.paidUntil) : NaN
    // A monthly member migrates. An annual one already pays the year.
    return Number.isFinite(until) && !isLifetimeUntil(account.paidUntil) && until <= now + 45 * DAY_MS
  }
  // patron-upgrade: a member who still pays every cycle on the Brazilian rails.
  return account.paid && !account.patron && !account.lifetimeMember && account.subscriptionActive
    && (account.provider === 'asaas' || account.provider === 'woovi')
}

/**
 * The same for the USD offers (card on Stripe, outside Brazil): mirrors what `create-checkout` refuses.
 * Used for visitors and while the server has not answered for the account (`eligible_usd`).
 */
export function blackFridayUsdOfferEligible(offer: BlackFridayOfferKey, account: BlackFridayAccount, now: number): boolean {
  // A store subscription keeps charging, and so does a recurring Brazilian rail: neither can be
  // ended from a Stripe checkout.
  if (account.paid && (account.provider === 'apple' || account.provider === 'google')) return false
  const brazilianRail = account.provider === 'asaas' || account.provider === 'woovi' || account.provider === 'abacatepay'
  if (brazilianRail && account.subscriptionActive) return false
  // A member clock with an end date still running (a Pix month or year, a card year): Stripe would
  // charge on top of days already paid. The lifetime timestamp is not such a clock.
  const paidUntil = account.paidUntil ? Date.parse(account.paidUntil) : NaN
  if (Number.isFinite(paidUntil) && paidUntil > now && !isLifetimeUntil(account.paidUntil)) return false
  if (offer === 'patron-annual') {
    if (account.lifetimePatron) return false
    const patronUntil = account.patronUntil ? Date.parse(account.patronUntil) : NaN
    return !(account.patron && Number.isFinite(patronUntil) && patronUntil > now + 45 * DAY_MS)
  }
  // A free account, or a member who pays Stripe every month.
  if (offer === 'member-annual') return !account.patron && !account.lifetimeMember && !account.lifetimePatron
  // patron-upgrade: a member whose Stripe subscription still renews. Never a visitor.
  return account.isRegistered && account.paid && account.provider === 'stripe' && !account.patron
    && !account.lifetimeMember && !account.subscriptionCanceled
}

/**
 * Whether to show an offer to this account. The server's answer wins (it also knows what the account
 * already bought); the mirrors above cover visitors and an older server.
 */
export function blackFridayOfferVisible(offer: BlackFridayOffer, account: BlackFridayAccount, now: number): boolean {
  if (offer.eligible !== null) return offer.eligible
  return offer.currency === 'USD'
    ? blackFridayUsdOfferEligible(offer.key, account, now)
    : blackFridayOfferEligible(offer.key, account, now)
}

/**
 * Whether the account pays a subscription that buying an offer ends, so the band says what happens
 * to it. On the USD surface that is a Stripe subscription, whose profile carries no "active" flag.
 */
export function blackFridaySubscriber(account: BlackFridayAccount, offers: readonly BlackFridayOffer[]): boolean {
  if (!account.paid) return false
  if (offers[0]?.currency === 'USD') return account.provider === 'stripe' && !account.subscriptionCanceled
  return account.subscriptionActive
}

/**
 * True when a rail sells these offers here: card (Asaas) or Pix in reais, card (Stripe) in dollars.
 * The offers of one surface share a currency. Without a rail nothing announces them as on sale.
 */
export function blackFridayRailsSell(offers: readonly Pick<BlackFridayOffer, 'currency'>[]): boolean {
  if (offers.length === 0) return false
  return offers[0].currency === 'USD' ? stripeCardOffersAvailable() : asaasCardOffersAvailable() || wooviPixAvailable()
}

/** The Black Friday offer a checkout plan sells, on any of its rails. Null for any other plan. */
export function blackFridayOfferForPlan(plan: string): BlackFridayOfferKey | null {
  return OFFERS.find((offer) => offer.card === plan || offer.pix === plan || offer.usd === plan)?.key ?? null
}

/**
 * The rail a Black Friday checkout plan pays on: `card` (Asaas, BRL), `pix` (Woovi, BRL) or `usd`
 * (card on Stripe, outside Brazil). Null for any other plan.
 */
export function blackFridayPlanRail(plan: string): 'card' | 'pix' | 'usd' | null {
  for (const offer of OFFERS) {
    if (offer.card === plan) return 'card'
    if (offer.pix === plan) return 'pix'
    if (offer.usd === plan) return 'usd'
  }
  return null
}

// One status read per minute for the whole page: the top bar, the notice and the plans page share it.
// A tab that comes back to the foreground reads it again (src/tabReturn.ts): an offer paid in another
// tab must leave this one too.
interface PromoSnapshot { rows: readonly MembershipPromoStatus[]; loaded: boolean }
const EMPTY_SNAPSHOT: PromoSnapshot = { rows: [], loaded: false }
let snapshot = EMPTY_SNAPSHOT
let inflight: Promise<void> | null = null
let refreshAgain = false
let timer: ReturnType<typeof setInterval> | null = null
let stopTabReturn: (() => void) | null = null
const listeners = new Set<() => void>()
// The account the readers on screen show (`blackFridayAccountKey`), and the one it was when the
// latest read was sent. The per-account answer (`eligible`) is only good for that account.
let shownAccount: string | undefined
let readAccount: string | undefined

function refreshPromoSnapshot(): void {
  if (inflight) {
    // A read already in flight may carry the previous session: read once more after it.
    refreshAgain = true
    return
  }
  readAccount = shownAccount
  inflight = fetchMembershipPromoStatus().then((rows) => {
    if (listeners.size === 0) return
    snapshot = { rows, loaded: true }
    for (const listener of listeners) listener()
  }).catch((error) => console.warn('[black-friday] status failed', error)).finally(() => {
    inflight = null
    const again = refreshAgain
    refreshAgain = false
    if (again && listeners.size > 0) refreshPromoSnapshot()
  })
}

function subscribePromoSnapshot(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    refreshPromoSnapshot()
    timer = setInterval(refreshPromoSnapshot, 60_000)
    stopTabReturn = onTabReturn(refreshPromoSnapshot)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    if (timer) clearInterval(timer)
    timer = null
    stopTabReturn?.()
    stopTabReturn = null
    // Nothing on screen reads it: the next reader starts from a fresh server read.
    snapshot = EMPTY_SNAPSHOT
  }
}

/**
 * Reads the promo status again now, for a reader that learned the server's answer changed (a
 * checkout that refused an offer). Only while something on screen reads it.
 */
export function refreshMembershipPromoStatus(): void {
  if (listeners.size > 0) refreshPromoSnapshot()
}

const noSubscription = () => () => {}
const readSnapshot = () => snapshot
const readEmpty = () => EMPTY_SNAPSHOT

/**
 * Whether the trophy room of `scope` (an account, or this device for a visitor) holds a finished
 * campaign: a season, a Daily Challenge or a multiplayer room. Every finished campaign leaves a
 * card on the wall (`saveRecord`), and reading the wall writes nothing.
 */
export function hasFinishedCampaign(scope: StorageScope): boolean {
  return loadRecords(scope).length > 0
}

/**
 * The one-time notice waits until the player has finished a first campaign (Pedro, 17/11): a first
 * visit meets the game, not a sales dialog. Follows the trophy room, so the campaign that just ended
 * and the ones a sign-in brings from the cloud both count. The top bar does not wait.
 */
export function useFinishedCampaign(userId: string | null): boolean {
  const [finished, setFinished] = useState(() => hasFinishedCampaign(userId))
  useEffect(() => {
    const refresh = () => setFinished(hasFinishedCampaign(userId))
    refresh()
    window.addEventListener(RECORDS_CHANGED, refresh)
    return () => window.removeEventListener(RECORDS_CHANGED, refresh)
  }, [userId])
  return finished
}

/**
 * A clock running only while the server reports a Black Friday row open: every second for a
 * countdown on screen, every `stepMs` for a reader that only needs to notice the window ending.
 */
function useCountdownClock(active: boolean, stepMs = 1000): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), stepMs)
    return () => clearInterval(id)
  }, [active, stepMs])
  return now
}

/**
 * What the status answers for: the account and its membership. A change (sign-in, sign-out, a paid
 * offer) reads the status again, so an offer the account just bought disappears at once.
 */
export function blackFridayAccountKey(account: BlackFridayAccount & { userId?: string | null }): string {
  return [account.userId ?? 'guest', account.paid, account.patron, account.paidUntil ?? '', account.patronUntil ?? '',
    account.provider ?? '', account.subscriptionActive, account.subscriptionCanceled === true].join('|')
}

/**
 * Reads the window from the server once a minute; the clock ticks every second for the countdown.
 * `accountKey` (`blackFridayAccountKey`) reads the status again when the account changes, so the
 * per-account answer never belongs to another session and an offer just bought disappears.
 * `rows` are every promo row of that read, for another promotion of the same status (the 7-day
 * trial, src/memberTrial.ts): one read per page, never a second poll.
 */
export function useBlackFridayOffers(
  accountKey?: string,
  options: { countdown?: boolean } = {},
): { offers: BlackFridayOffer[]; rows: readonly MembershipPromoStatus[]; now: number; loaded: boolean } {
  const surface = blackFridaySurface()
  // Before the store subscription reads (layout effects run first), so that read already counts
  // for this account and the page sends one read, not two.
  useLayoutEffect(() => {
    if (surface && accountKey !== undefined) shownAccount = accountKey
  }, [surface, accountKey])
  const state = useSyncExternalStore(surface ? subscribePromoSnapshot : noSubscription, surface ? readSnapshot : readEmpty, readEmpty)
  useEffect(() => {
    if (!surface || accountKey === undefined || readAccount === accountKey) return
    refreshPromoSnapshot()
  }, [surface, accountKey])
  const open = !!surface && state.rows.some((row) => row.active && LISTED_OFFERS.some((offer) => offer.promoKey === row.key)
    // A row without a USD price sells nothing outside Brazil: no countdown to run for it.
    && (surface === 'BRL' || (row.amountUsd ?? 0) > 0))
  // A reader that prints no countdown (a price on a button) does not render every second: twice a
  // minute is enough to drop a window that ended.
  const now = useCountdownClock(open, options.countdown === false ? 30_000 : 1000)
  return { offers: surface && open ? openBlackFridayOffers(state.rows, now, surface) : [], rows: state.rows, now, loaded: state.loaded }
}

/**
 * The open offers the signed-in account (or the visitor) may take, for a surface that reads the
 * session itself: the plans page, the in-place offer and every member call that prints a price.
 */
export function useBlackFridayAccountOffers(options: { countdown?: boolean } = {}): {
  offers: BlackFridayOffer[]
  rows: readonly MembershipPromoStatus[]
  account: BlackFridayAccount
  now: number
  loaded: boolean
} {
  const auth = useAuth()
  const account = blackFridayAccount(auth)
  const { offers, rows, now, loaded } = useBlackFridayOffers(blackFridayAccountKey({ ...account, userId: auth.userId }), options)
  return { offers: offers.filter((offer) => blackFridayOfferVisible(offer, account, now)), rows, account, now, loaded }
}

export function blackFridayOfferTitle(offer: BlackFridayOfferKey): string {
  if (offer === 'member-annual') return L('Membro anual', 'Yearly Member', 'Miembro anual')
  if (offer === 'patron-annual') return L('Patrono anual', 'Yearly Patron', 'Patrono anual')
  return L('Vire Patrono', 'Become a Patron', 'Hazte Patrono')
}

/**
 * The one money formatter of the campaign: `R$59` on the BRL surface, `US$29` on the USD one. Every
 * Black Friday price on the site goes through it, so no surface prints a currency of its own.
 */
export function blackFridayMoney(offer: Pick<BlackFridayOffer, 'currency'>, amount: number): string {
  return `${offer.currency === 'USD' ? 'US$' : 'R$'}${amount}`
}

/** The "de/por" price line, e.g. `de R$90 por R$59 no 1º ano` or `was US$45, US$29 for the first year`. */
export function blackFridayPriceLine(offer: BlackFridayOffer): { from: string; to: string; period: string } {
  const period = offer.key === 'patron-upgrade'
    ? L('no 1º mês', 'for the first month', 'el 1.er mes')
    : L('no 1º ano', 'for the first year', 'el 1.er año')
  return { from: blackFridayMoney(offer, offer.regular), to: blackFridayMoney(offer, offer.price), period }
}

/**
 * The annual member plan of the plans page while the member year sells at the Black Friday price:
 * the same card year, at the offer price, with the full price struck out. No button on the page
 * shows the full price right under the offer (Pedro, 11/11).
 */
export function blackFridayMemberYearPlan(plan: MemberPlan, offer: BlackFridayOffer): MemberPlan {
  const price = blackFridayPriceLine(offer)
  return {
    ...plan,
    amount: price.to,
    was: price.from,
    tag: 'Black Friday',
    detail: L(`cartão · 1º ano, depois ${price.from}/ano`, `card · first year, then ${price.from}/year`, `tarjeta · 1.er año, después ${price.from}/año`),
    cta: L(`Assinar anual · ${price.to} →`, `Subscribe yearly · ${price.to} →`, `Suscribirse anual · ${price.to} →`),
    note: L(
      `Cartão · ${price.to} no 1º ano, depois ${price.from}/ano · cancela quando quiser`,
      `Card · ${price.to} the first year, then ${price.from}/year · cancel anytime`,
      `Tarjeta · ${price.to} el 1.er año, después ${price.from}/año · cancela cuando quieras`,
    ),
  }
}

/** The same year in one PIX, the other rail of the offer in reais: 12 months, no renewal. */
export function blackFridayMemberYearPixPlan(offer: BlackFridayOffer): MemberPlan {
  const price = blackFridayPriceLine(offer)
  return {
    id: 'pix-annual',
    intent: { method: 'pix', cycle: 'annual' },
    planKey: offer.pix,
    name: L('Anual no PIX', 'Yearly by PIX', 'Anual con PIX'),
    amount: price.to,
    was: price.from,
    period: pricePeriodLabel('annual'),
    tag: 'Black Friday',
    detail: L('1 ano · pagamento único · não renova', '1 year · one-time payment · no renewal', '1 año · pago único · no se renueva'),
    cta: L(`Pagar ${price.to} no PIX →`, `Pay ${price.to} with PIX →`, `Pagar ${price.to} con PIX →`),
    note: L('PIX · 1 ano, pagamento único · não renova sozinho', 'PIX · 1 year, one-time payment · no automatic renewal', 'PIX · 1 año, pago único · no se renueva solo'),
    ready: true,
  }
}

/**
 * The member plans of a surface while the member year sells at the Black Friday price: the campaign
 * is a badge on the yearly plan, not a band of its own (Pedro, 17/11). The plans page lists the year
 * on both rails: the yearly card plan at the offer price, sold by the offer's plan key, then the same
 * year in one PIX. The in-place offer lists one year: the PIX one where Woovi sells it, else the card
 * one, and none while the card rail of the campaign is off. Outside Brazil, where the list has no
 * yearly plan, the offer adds it (card on Stripe). The
 * order does not change: the first plan stays first, and a surface opens on it unless the call that
 * led there promised the campaign price (`useMemberPlanChoice`). `offer` is the member year the
 * account may take (`blackFridayOfferVisible`), or null.
 */
export function withBlackFridayMemberYear(plans: MemberPlan[], offer: BlackFridayOffer | null, scope: MemberPlanScope): MemberPlan[] {
  if (!offer || offer.key !== 'member-annual' || plans.length === 0) return plans
  if (offer.currency === 'USD') {
    if (!stripeCardOffersAvailable()) return plans
    const price = blackFridayPriceLine(offer)
    const yearly: MemberPlan = blackFridayMemberYearPlan({
      id: 'annual',
      intent: { method: 'card', cycle: 'annual' },
      name: L('Anual', 'Yearly', 'Anual'),
      amount: price.to,
      period: pricePeriodLabel('annual'),
      detail: '',
      tag: null,
      cta: '',
      note: '',
      ready: true,
    }, offer)
    return [...plans.filter((plan) => plan.id !== 'annual'), { ...yearly, planKey: offer.usd }]
  }
  const card = asaasCardOffersAvailable()
  const pix = wooviPixAvailable()
  const listed = plans.flatMap((plan): MemberPlan[] => {
    if (plan.id !== 'annual' || !card) return [plan]
    // The in-place offer has room for one year: the PIX one where Woovi sells it. It opens from
    // calls the player did not seek out, and the card year opened from there was mostly a tap on
    // the plan already selected that left the payment page within seconds (t_98c1393c). The card
    // year stays on the plans page, one link away.
    if (scope === 'offer' && pix) return [blackFridayMemberYearPixPlan(offer)]
    return [{ ...blackFridayMemberYearPlan(plan, offer), planKey: offer.card }, ...(pix ? [blackFridayMemberYearPixPlan(offer)] : [])]
  })
  // No yearly card plan to sit under: the PIX year follows the plan the surface opens on. The
  // in-place offer has no room for it next to the plain yearly plan.
  if (scope === 'page' && pix && !listed.some((plan) => plan.planKey === offer.pix)) listed.splice(1, 0, blackFridayMemberYearPixPlan(offer))
  return listed
}

/**
 * The member year of the campaign in a list `withBlackFridayMemberYear` wrote, or null: the plan the
 * member calls price and a picker opens on when the call promised it. Only the campaign gives a plan
 * a key of its own. Where the list sells the year on both rails, the PIX year: a call promises the
 * price, not the card, and the PIX stays the marked rail on the website (#93). Of the players who
 * opened the card year already selected, almost none paid (t_98c1393c).
 */
export function blackFridayMemberYearIn(plans: readonly MemberPlan[]): MemberPlan | null {
  const campaign = plans.filter((plan) => plan.planKey !== undefined)
  return campaign.find((plan) => plan.intent.method === 'pix') ?? campaign[0] ?? null
}

/**
 * What happens after the promo period, on each rail. The USD offers sell by card only (`pix` is
 * null), and their card line names the renewal price outright: Stripe charges it without asking again.
 */
export function blackFridayRenewalNote(offer: BlackFridayOffer): { card: string; pix: string | null } {
  const regular = blackFridayMoney(offer, offer.regular)
  if (offer.key === 'patron-upgrade') {
    return {
      card: L(`Cartão: depois, ${regular}/mês. Cancela quando quiser.`, `Card: then ${regular}/month. Cancel anytime.`, `Tarjeta: después, ${regular}/mes. Cancela cuando quieras.`),
      pix: offer.currency === 'USD'
        ? null
        : L(`Pix: 30 dias de Patrono, pagamento único. Depois, o Patrono custa ${regular}/mês.`, `PIX: 30 days of Patron, one-time payment. After that, Patron costs ${regular}/month.`, `PIX: 30 días de Patrono, pago único. Después, Patrono cuesta ${regular}/mes.`),
    }
  }
  if (offer.currency === 'USD') {
    return {
      card: L(`Cartão: depois, ${regular}/ano a partir do 2º ano. Cancela quando quiser.`, `Card: then ${regular}/year from the second year. Cancel anytime.`, `Tarjeta: después, ${regular}/año desde el 2.º año. Cancela cuando quieras.`),
      pix: null,
    }
  }
  return {
    card: L(`Cartão: renova por ${regular}/ano a partir do 2º ano. Cancela quando quiser.`, `Card: renews at ${regular}/year from the second year. Cancel anytime.`, `Tarjeta: se renueva por ${regular}/año desde el 2.º año. Cancela cuando quieras.`),
    pix: L('Pix: 1 ano, pagamento único. Não renova sozinho.', 'PIX: 1 year, one-time payment. It does not renew on its own.', 'PIX: 1 año, pago único. No se renueva solo.'),
  }
}

/** Countdown text until the window closes, e.g. `3d 04:12:33`. */
export { promoCountdownLabel as blackFridayCountdown } from './lifetimeCampaign'
