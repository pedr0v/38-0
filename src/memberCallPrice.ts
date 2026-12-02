import { blackFridayMemberYearIn, blackFridayPriceLine, useBlackFridayAccountOffers, withBlackFridayMemberYear, type BlackFridayOffer } from './blackFriday'
import { memberPlanOptions, type MemberPlan } from './memberPlans'
import { isNativeExperience, nativeStoreProvider } from './native'
import { memberTrialCallLabel, useMemberTrial } from './memberTrial'

// The one price of the membership on the website (Pedro, 17/11). Every member call prints it: the
// header button, the Home line, the menu, the house ad, the sign-in sheet, the account drawer and
// the lock of a members-only feature. No call carries a price of its own, so a visitor never reads
// three prices for one product.

export interface MemberCallPrice {
  /**
   * `black-friday` while the member year sells at the campaign price to this account. `trial` while
   * the 7-day free trial is offered to this visitor (src/memberTrial.ts): the call names the trial,
   * not a price. Otherwise `plan`: the plan the picker opens on (`memberPlanOptions` puts it first).
   */
  source: 'black-friday' | 'trial' | 'plan'
  /** `R$59`, `R$10`, `US$5`; the trial label (`7 dias grátis`) for the trial. */
  amount: string
  /** What follows the amount: ` no 1º ano` for the campaign year, `/mês` for a plan, nothing for the trial. */
  period: string
  /** The amount and its period as one text: `R$59 no 1º ano`, `R$10/mês`, `7 dias grátis`. */
  label: string
  /** The full price the campaign replaces (`R$90`), for a surface that strikes it out. */
  was: string | null
}

/**
 * The price a member call shows. With the Black Friday member year open for the account, the year
 * at the campaign price; else, while the 7-day trial is offered (`trial`), the trial; otherwise the
 * price of the plan the picker opens on. `plans` is the website list of the market
 * (`memberPlanOptions`), `memberYear` the campaign year the account may take or null. Call it during
 * render: the words follow the active language.
 */
export function memberCallPrice(plans: readonly MemberPlan[], memberYear: BlackFridayOffer | null, trial = false): MemberCallPrice | null {
  // Only while the in-place offer lists that year: a call and the offer it opens read the same list
  // (`withBlackFridayMemberYear`), so a call never names a campaign price the offer does not sell.
  // The offer sells it in one PIX where Woovi is on, else on the card. With the card rail off and
  // PIX on, the year sells on the plans page only, and the calls keep the price of the opening plan.
  if (memberYear && blackFridayMemberYearIn(withBlackFridayMemberYear([...plans], memberYear, 'offer'))) {
    const price = blackFridayPriceLine(memberYear)
    return { source: 'black-friday', amount: price.to, period: ` ${price.period}`, label: `${price.to} ${price.period}`, was: price.from }
  }
  // The picker opens on the trial plan while the trial is offered (`useMemberPlanChoice`).
  if (trial) {
    const label = memberTrialCallLabel()
    return { source: 'trial', amount: label, period: '', label, was: null }
  }
  const opening = plans[0]
  if (!opening) return null
  return { source: 'plan', amount: opening.amount, period: opening.period, label: `${opening.amount}${opening.period}`, was: null }
}

/**
 * What a member call that printed its price hands to the picker it opens. `black-friday`: the call
 * showed the campaign year, so the picker opens with that year selected (`useMemberPlanChoice`).
 * `trial`: the call showed the 7-day trial, so the picker opens on the trial plan. A call without a
 * price, or with the price of the opening plan, hands over nothing.
 */
export type MemberCallPromise = 'black-friday' | 'trial'

/** The upsell handler of a screen: the CTA surface, and what the call promised when it printed a price. */
export type MemberUpsell = (surface: string, promised?: MemberCallPromise) => void

/**
 * The promise of a call that prints `price`, read on its click. `printed` is the element that holds
 * the price in a call whose narrow layout drops it (the header button, the draft perk): hidden there,
 * the call promised nothing.
 */
export function memberCallPromise(price: MemberCallPrice | null, printed?: Element | null): MemberCallPromise | undefined {
  const promise = price?.source === 'black-friday' || price?.source === 'trial' ? price.source : undefined
  if (!promise) return undefined
  if (printed === undefined) return promise
  if (!printed) return undefined
  for (let node: Element | null = printed; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return undefined
  }
  return promise
}

/**
 * The price for the member calls on screen, or null in the store builds: an app shows the store
 * price on its own offer screen and never a website price.
 */
export function useMemberCallPrice(): MemberCallPrice | null {
  // No countdown here: a call prints a price, and the status read of every minute is enough for it.
  const { offers } = useBlackFridayAccountOffers({ countdown: false })
  const trial = useMemberTrial()
  if (isNativeExperience() || nativeStoreProvider()) return null
  const memberYear = offers.find((offer) => offer.key === 'member-annual') ?? null
  return memberCallPrice(memberPlanOptions({ scope: 'offer', native: false }), memberYear, trial.offered)
}
