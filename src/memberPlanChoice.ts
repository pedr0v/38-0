import { trackEvent } from './analytics'
import type { CheckoutIntent, MembershipCheckoutRequest } from './billing'
import { blackFridayMemberYearIn, useBlackFridayAccountOffers, withBlackFridayMemberYear } from './blackFriday'
import type { MemberCallPromise } from './memberCallPrice'
import { useMemberPlans, type MemberPlan, type MemberPlanEventFields, type MemberPlanOpening, type MemberPlanScope } from './memberPlans'
import { memberTrialPlanIn, useMemberTrial, withMemberTrial } from './memberTrial'
import { useWelcomeBack } from './useWelcomeBack'
import { lastPlanChoice, WELCOME_BACK_VARIANT } from './welcomeBack'

/**
 * The plan choice of a surface with the open campaign on it: the plans of `useMemberPlans`, and,
 * while the Black Friday member year sells to this account, that year as a badge and a price on
 * the yearly plan. The plans page and the in-place offer both use it, so the year costs the same
 * on every surface. `campaign: false` is a host that cannot open a checkout by plan key.
 *
 * The surface opens on the first plan of the market (PIX Automático in Brazil), unless the call that
 * led here printed the campaign price (`promised`): then it opens with the campaign year selected,
 * so the player finds in the picker the price the call promised (lead's rule, 17/11). While the
 * 7-day trial is offered (src/memberTrial.ts) the monthly card plan carries it and the surface opens
 * on that plan, unless a Black Friday promise or a lapsed member's last plan is in play. The order of
 * the list never changes.
 *
 * An account that was a member and whose paid time ended (`useWelcomeBack`) finds the plan of its
 * last payment selected, where the list sells it and no promised campaign plan is in force. The
 * list keeps its order. The events of the surface say which offer the account saw (`offer_variant`)
 * and whether the surface opened on the plan of the last payment (`last_plan_preselected`).
 */
export function useMemberPlanChoice(options: {
  scope: MemberPlanScope
  surface: string
  offerVersion: string
  context?: MemberPlanEventFields
  campaign?: boolean
  /** What the member call that opened the surface promised (`memberCallPromise`), if anything. */
  promised?: MemberCallPromise | null
  /** The plans page prints the countdown of the campaign; the offer does not. */
  countdown?: boolean
}) {
  const blackFriday = useBlackFridayAccountOffers({ countdown: options.countdown === true })
  const memberYear = options.campaign === false
    ? null
    : blackFriday.offers.find((offer) => offer.key === 'member-annual') ?? null
  const trial = useMemberTrial()
  const welcomeBack = useWelcomeBack()
  const lastPlanIn = (plans: readonly MemberPlan[], native: boolean) => lastPlanChoice(welcomeBack.lastPlanKey, plans, native)
  const eventFields = (opened: MemberPlanOpening): MemberPlanEventFields => ({
    ...options.context,
    offer_variant: welcomeBack.lapsed ? WELCOME_BACK_VARIANT : 'default',
    last_plan_preselected: !!opened.preselected && lastPlanIn(opened.plans, opened.native)?.id === opened.preselected.id,
  })
  const choice = useMemberPlans({
    scope: options.scope,
    surface: options.surface,
    offerVersion: options.offerVersion,
    context: eventFields,
    adjust: (plans) => withMemberTrial(withBlackFridayMemberYear(plans, memberYear, options.scope), trial),
    // The promised campaign year first. Where the list holds none (the window closed, the account
    // bought it), the plan of a lapsed member's last payment, then the trial plan; without one the
    // first plan stays. A lapsed member is never offered the trial (the server's eligibility: never
    // a member), so the last plan and the trial plan do not compete in practice.
    opening: (plans, native) => (options.promised === 'black-friday' ? blackFridayMemberYearIn(plans) : null)
      ?? lastPlanIn(plans, native)
      ?? memberTrialPlanIn(plans),
  })

  /**
   * Sends the selected plan to the account flow: a campaign plan by its plan key, any other plan by
   * its intent. Both paths sign a signed-out player in first.
   */
  const buy = (handlers: {
    onIntent: (intent: CheckoutIntent) => void
    onPlan?: (request: MembershipCheckoutRequest) => void
  }) => {
    const selected = choice.selected
    if (!selected?.planKey) {
      choice.checkout(handlers.onIntent)
      return
    }
    if (!handlers.onPlan) return
    trackEvent('membership_cta_clicked', {
      surface: options.surface,
      action: 'black_friday_cta',
      plan: selected.planKey,
      method: selected.intent.method,
      cycle: selected.intent.cycle,
      preselected: selected.id === choice.preselected?.id,
      offer_version: options.offerVersion,
      ...eventFields({ plans: choice.plans, native: choice.native, preselected: choice.preselected }),
    })
    handlers.onPlan({ plan: selected.planKey })
  }

  return { ...choice, blackFriday, memberYear, trial, welcomeBack, buy }
}
