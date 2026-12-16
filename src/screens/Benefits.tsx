import { isNativeExperience, nativeStoreProvider } from '../native'
import { lifetimeAnchorCopy, lifetimeMemberPatronCopy, memberCountCopy, offerHeadlineSize, offerVariantFor, outsideAppSubscriptionCopy, privateRoomInviteCopy } from '../membershipCopy'
import { storeSubscriptionCopy } from '../storeSubscription'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAuth } from '../authContext'
import {
  asaasCardOffersAvailable,
  billingConfigured,
  fetchMembershipPromoStatus,
  isBrazilBillingHost,
  patronCardAvailable,
  patronPriceLabel,
  pixAvailable,
  pixRecurringAvailable,
  wooviPixAvailable,
  type BillingCycle,
  type CheckoutIntent,
  type CheckoutPlan,
  type MembershipCheckoutRequest,
} from '../billing'
import { L } from '../i18n'
import { trackEvent } from '../analytics'
import { nativeBillingConfigured, nativePatronBillingConfigured } from '../nativeBilling'
import { useNativeMembershipPrices } from '../useNativeMembershipPrices'
import { useSeenOnce } from '../useSeenOnce'
import { SubscriptionDisclosure, StorePriceStatus } from '../components/SubscriptionDisclosure'
import { BackButton } from '../components/BackButton'
import { PixNoticeBar } from '../components/PixNoticeBar'
import { MembershipPlanCard } from '../components/MembershipPlanCard'
import { MembershipGiftForm } from '../components/MembershipGiftForm'
import { LifetimePromoBand } from '../components/LifetimePromoBand'
import { BlackFridayBand, BlackFridayDeadline } from '../components/BlackFridayBand'
import {
  blackFridayCountdown,
  blackFridayMoney,
  blackFridayOfferEligible,
  blackFridayRailsSell,
  blackFridaySubscriber,
  type BlackFridayOfferKey,
} from '../blackFriday'
import { isPatronCallSurface, patronOfferGate, renewsOnWebsite } from '../patronOffer'
import { MemberPlanPicker } from '../components/MemberPlanPicker'
import { memberComparison, memberHighlights, membershipCostCopy, patronPerks } from '../membershipPerks'
import {
  isLifetimeUntil,
  lifetimePlanFor,
  memberRailAfterPatron,
  membershipPlanCadenceLabel,
  membershipPlanPriceLabel,
  openLifetimePromos,
  patronAnnualPlanFor,
  patronPlanFor,
  pricePeriodLabel,
  type MembershipPayMethod,
  type MembershipPromoStatus,
} from '../membershipTiers'
import type { MemberCallPromise } from '../memberCallPrice'
import { useMemberPlanChoice } from '../memberPlanChoice'
import { memberPlanFootnote } from '../memberTrial'
import { trialRuns, useMemberTrialState } from '../memberTrialStatus'
import { brasiliaDaysUntil } from '../memberTrialDates'
import { cachedPublicMemberCount, loadPublicMemberCount } from '../publicMemberCount'
import { WELCOME_BACK_VARIANT, welcomeBackKicker, withWelcomeBackHeadline } from '../welcomeBack'
import { useOfferAccountSettled } from '../useWelcomeBack'
import '../components/memberRoles.css'
import './Benefits.css'

const DAY_MS = 24 * 60 * 60 * 1000

/** Analytics label of this page design. The in-place offer sends its own version. */
const OFFER_VERSION = 'two-tier-1d'

/** Whole days left on a clock. It returns null when the date is missing or already past. */
function daysLeft(until: string | null | undefined, now: number): number | null {
  if (!until) return null
  const left = Date.parse(until) - now
  if (!Number.isFinite(left) || left <= 0) return null
  return Math.max(1, Math.ceil(left / DAY_MS))
}

/**
 * Days left of a running trial: Brasília calendar days to its first charge, the date Home and "Minha
 * assinatura" print. The charge is at noon in Brasília, so counting hours would show 8 on the morning
 * a 7-day trial starts. On the day of the charge it names no count, as a clock that ran out.
 * Not `trialDaysLeft` of `memberTrialStatus`: that one rounds hours up for the analytics `days_left`
 * (8 on the first day), and this one counts calendar days for the page (7 on the same day).
 */
function trialCalendarDaysLeft(firstChargeAt: string | null | undefined, now: number): number | null {
  if (!firstChargeAt) return null
  const at = Date.parse(firstChargeAt)
  if (!Number.isFinite(at)) return null
  const days = brasiliaDaysUntil(at, now)
  return days > 0 ? days : null
}

/**
 * A Black Friday offer card to bring into view once. Each request is a new object, so asking for the
 * same offer again scrolls again.
 */
export interface BenefitsOfferFocus {
  offer: BlackFridayOfferKey | null
}

interface Props {
  onBack: () => void
  onSubscribe: (intent: CheckoutIntent) => void
  /** Opens "Minha assinatura". A paying account reaches its own billing from here. */
  onSubscriptionPage?: () => void
  /**
   * Starts a checkout by plan key: Patrono, a gift or a lifetime promo. The screen hides those
   * offers when the host does not provide it, because it cannot open a checkout on its own.
   */
  onCheckoutPlan?: (request: MembershipCheckoutRequest) => void
  /**
   * The CTA surface that opened the screen. It selects the headline (see `offerVariantFor`); a
   * call for the Patrono tier (`isPatronCallSurface`) lands on the Patrono section.
   */
  surface?: string | null
  /** What the call that opened the screen promised: the plan of that price opens selected. */
  promised?: MemberCallPromise | null
  /**
   * "Voltar aos planos" of a Black Friday PIX that the card checkout of the same offer canceled: the
   * page brings that offer's card into view (the band when the account no longer has the offer), then
   * calls `onFocusOfferHandled`.
   */
  focusOffer?: BenefitsOfferFocus | null
  onFocusOfferHandled?: () => void
}

/**
 * A section of the plans page folded behind its title (Pedro, 17/11): the Patrono tier and the gift
 * stay one tap away, and the page of a visitor ends after the member pitch. The panel keeps its
 * content while closed, so a form half filled survives a fold.
 */
function BenefitsFold({ id, title, aside, open, onToggle, children }: {
  id: string
  title: string
  /** What the closed section costs or sells: a price, a campaign badge. */
  aside?: ReactNode
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <section id={id} className={`benefits-fold${open ? ' is-open' : ''}`}>
      <h2 className="benefits-fold-head">
        <button type="button" aria-expanded={open} aria-controls={`${id}-panel`} onClick={onToggle}>
          <span className="benefits-fold-text">
            <span className="benefits-fold-title">{title}</span>
            {aside && <span className="benefits-fold-aside">{aside}</span>}
          </span>
          <span className="benefits-fold-mark" aria-hidden="true">{open ? '−' : '+'}</span>
        </button>
      </h2>
      <div id={`${id}-panel`} className="benefits-fold-panel" hidden={!open}>{children}</div>
    </section>
  )
}

// The membership page (design "Direção 1A"): the headline of the CTA that opened it, the six
// headline perks, the plan picker with the preferred plan of the market first and selected (see
// `memberPlanOptions`), the free-versus-member table and the FAQ. On the website the Patrono tier
// and the gift are folded sections below; the lifetime promo keeps its band. The Black Friday is a
// badge on the yearly plan of the one picker (`useMemberPlanChoice`), not a band of its own.
export function Benefits({ onBack, onSubscribe, onCheckoutPlan, onSubscriptionPage, surface = null, promised = null, focusOffer = null, onFocusOfferHandled }: Props) {
  const auth = useAuth()
  const choice = useMemberPlanChoice({ scope: 'page', surface: 'benefits', offerVersion: OFFER_VERSION, campaign: !!onCheckoutPlan, countdown: true, promised })
  const native = choice.native || isNativeExperience() || !!nativeStoreProvider()
  // Black Friday: server window and prices, website only (BRL in Brazil, USD by card elsewhere). The
  // server also answers, for the signed-in account, which offers it may still buy; the checkout
  // re-checks. `offerAccount` holds the offer rules the server applies (membership_offer_ineligibility,
  // 0178), as far as the page knows them.
  const blackFriday = choice.blackFriday
  const offerAccount = blackFriday.account
  const blackFridayOffers = !native && onCheckoutPlan ? blackFriday.offers : []
  // The member year of the campaign is a plan of the picker. A member has no picker: the year a
  // monthly member may move to sits in the "you are in" card. The Patrono offers sit in the Patrono
  // section.
  const memberYearOffer = blackFridayOffers.find((offer) => offer.key === 'member-annual') ?? null
  const patronOffers = blackFridayRailsSell(blackFridayOffers) ? blackFridayOffers.filter((offer) => offer.key !== 'member-annual') : []
  const memberPlans = choice.plans
  const campaignPlans = memberPlans.some((plan) => !!plan.planKey)
  const nativePatron = nativePatronBillingConfigured()
  const hasWooviPix = !native && wooviPixAvailable()
  const hasRecurringPix = !native && pixRecurringAvailable()
  const hasPix = !native && pixAvailable()
  const hasLegacyPix = hasPix && !hasWooviPix
  const [promos, setPromos] = useState<readonly MembershipPromoStatus[]>([])
  const [promosLoaded, setPromosLoaded] = useState(false)
  const [memberCount, setMemberCount] = useState<number | null>(() => cachedPublicMemberCount())
  const [patronMethodPick, setPatronMethodPick] = useState<MembershipPayMethod | null>(null)
  const [patronCycle, setPatronCycle] = useState<BillingCycle>('monthly')
  // The folded sections of the website. A member came for the Patrono tier, so it opens for them.
  // So did anyone who arrives by a call for the tier (a `patron_` surface: a Patrono lock of the
  // profile customizer, the room card of a Patrono).
  const patronCall = isPatronCallSurface(surface)
  const [patronFold, setPatronFold] = useState<boolean | null>(null)
  const [giftFold, setGiftFold] = useState(false)
  const patronOpen = patronFold ?? (auth.paid || patronCall)
  const [now] = useState(Date.now)
  const viewed = useRef(false)
  const pageRef = useRef<HTMLDivElement>(null)
  // Who the page speaks to is known (the profile of a signed-in account answered). Until then the
  // head of the page is held hidden and the view is not counted: an account that was a member reads
  // another headline, and a painted headline must not change under the reader.
  const accountSettled = useOfferAccountSettled()
  // An account that was a member reads the welcome-back headline in place of the surface's own.
  const welcomeBack = choice.welcomeBack.lapsed
  const offer = welcomeBack ? withWelcomeBackHeadline(offerVariantFor(surface), choice.welcomeBack.seasons) : offerVariantFor(surface)
  const offerVariant = welcomeBack ? WELCOME_BACK_VARIANT : offer.key
  const patronStore = useNativeMembershipPrices(nativePatron, 'patron')
  const configured = billingConfigured() && (!native || nativeBillingConfigured())
  const selected = choice.selected
  // The Black Friday member year on the card: its button strikes the full price out.
  const memberYearCta = selected?.planKey && selected.id === 'annual' && selected.was
    ? { from: selected.was, to: selected.amount }
    : null
  const campaignCountdown = campaignPlans ? blackFridayCountdown(memberYearOffer?.endsAt ?? null, blackFriday.now) : null
  // Gifts and the lifetime promo settle over the Brazilian PIX rails only.
  const tiersOn = hasWooviPix && !!onCheckoutPlan
  // Where the Patrono tier sells and what holds it back for this account (a website renewal inside
  // the apps, a store renewal on the website): `patronOfferGate`, the same rule that decides the
  // calls leading to the Patrono section. The section also needs a host that opens the checkout.
  const { webRenewalInApp, storeRenewalOnWeb, sold: patronSold } = patronOfferGate(auth)
  const patronOn = !!onCheckoutPlan && patronSold && (!native || nativePatron)
  const renewal = auth.paid && !auth.subscriptionActive && (hasPix || hasRecurringPix) && !!auth.paidUntil
    && Date.parse(auth.paidUntil) > now && Date.parse(auth.paidUntil) <= now + 7 * 86400000
    && !storeRenewalOnWeb
  const canBuy = configured && (!auth.paid || renewal)
  const memberOwned = auth.paid && !renewal
  // While no lifetime promo sells, the lifetime price stays on the page as a price reference. It has no button.
  const lifetimePlan = lifetimePlanFor('member')
  const lifetimeAnchor = tiersOn && promosLoaded && canBuy && lifetimePlan && openLifetimePromos(promos).length === 0
    ? lifetimeAnchorCopy(membershipPlanPriceLabel(lifetimePlan))
    : null
  const period = pricePeriodLabel

  // The yearly Patrono plan (12 x R$30) sells on the Brazilian web rails only: card renewing every
  // year (Asaas) or one PIX for a year. A lifetime member keeps the reduced monthly price instead.
  const patronAnnualOn = !native && !nativePatron && hasWooviPix && isBrazilBillingHost()
    && !auth.patron && !auth.lifetimeMember && blackFridayOfferEligible('patron-annual', offerAccount, now)
  const webPatronCycle: BillingCycle = patronAnnualOn ? patronCycle : 'monthly'
  // The Patrono card has its own rail choice on the Woovi PIX rails. Outside them it has one rail.
  const patronMethods: MembershipPayMethod[] = !hasWooviPix
    ? []
    : webPatronCycle === 'annual'
      ? [...(asaasCardOffersAvailable() ? ['card' as const] : []), 'pix']
      : [...(patronCardAvailable() ? ['card' as const] : []), ...(hasRecurringPix ? ['pix-recurring' as const] : []), 'pix']
  const patronMethod: MembershipPayMethod = !hasWooviPix
    ? 'card'
    : patronMethodPick && patronMethods.includes(patronMethodPick) ? patronMethodPick : patronMethods[0]
  const webPatronPlan = (method: MembershipPayMethod) => webPatronCycle === 'annual'
    ? patronAnnualPlanFor(method)
    : patronPlanFor({ method, lifetimeMember: auth.lifetimeMember })
  const patronPlan = native ? null : webPatronPlan(patronMethod)
  // Outside the Brazilian rails the price is in the domain currency, not in the BRL catalog.
  const nativePatronPrice = (cycle: BillingCycle) => patronStore.prices[cycle] ? `${patronStore.prices[cycle]}${period(cycle)}` : '—'
  const patronPrice = nativePatron
    ? nativePatronPrice(patronCycle)
    : native ? '—' : !hasWooviPix
      ? patronPriceLabel()
      : patronPlan ? membershipPlanPriceLabel(patronPlan) : '—'
  const patronCadence = nativePatron
    ? L('renovação automática pela App Store', 'renews automatically through the App Store', 'renovación automática por App Store')
    : patronPlan ? membershipPlanCadenceLabel(patronPlan) : ''
  const lifetimePatron = auth.lifetimePatron || isLifetimeUntil(auth.patronUntil)
  // A running card trial counts its days to the first charge, the date Home and "Minha assinatura"
  // show: its `paid_until` adds the 3 days of grace after that charge (`start_membership_trial`).
  // While the trial read is on its way the page names no count rather than the longer one.
  const memberTrial = useMemberTrialState()
  const memberDays = trialRuns(memberTrial.phase) && memberTrial.status
    ? trialCalendarDaysLeft(memberTrial.status.firstChargeAt, now)
    : memberTrial.settled ? daysLeft(auth.paidUntil, now) : null
  // A member subscribes to Patrono like anyone else, at the catalog price of the rail picked. What
  // becomes of the member days already paid depends on that rail: a one-off PIX and an Asaas card
  // payment add their period after the member clock (`grant_billing_entitlement`, 0188), so those
  // days run again once the Patrono ends. PIX Automático and Stripe set the member clock by their
  // own period, so there the days run next to the Patrono and the page promises nothing.
  const memberDaysKept = patronMethod === 'pix' || (patronMethod === 'card' && asaasCardOffersAvailable())
  // The member subscription a member still pays on a website rail (card on Asaas, PIX Automático,
  // or the card on Stripe of a member who subscribed outside Brazil), and what the Patrono rail
  // picked does to it: the card says so before the purchase, so nobody finds two charges on the
  // statement.
  const memberRail = auth.paid && !auth.patron && !auth.lifetimeMember && renewsOnWebsite(auth)
    && (auth.provider === 'asaas' || auth.provider === 'woovi' || auth.provider === 'stripe')
    ? auth.provider
    : null
  const memberRailFate = memberRailAfterPatron({
    method: patronMethod, annual: webPatronCycle === 'annual', memberRail, asaasCard: asaasCardOffersAvailable(),
  })

  useEffect(() => {
    if (viewed.current || !accountSettled) return
    viewed.current = true
    trackEvent('membership_offer_viewed', { surface: surface ?? undefined, offer_variant: offerVariant, offer_version: OFFER_VERSION, member: auth.paid, patron: auth.patron, billing_available: configured })
  }, [accountSettled, surface, offerVariant, auth.paid, auth.patron, configured])
  // The Patrono card on screen: in a folded section of the website it has no box until the fold opens.
  const patronCardSeen = useSeenOnce<HTMLElement>(() => {
    trackEvent('patron_card_viewed', { surface: 'benefits', offer_version: OFFER_VERSION, member: auth.paid, patron: auth.patron })
  })

  useEffect(() => {
    if (!tiersOn) return
    let cancelled = false
    const refresh = () => {
      void fetchMembershipPromoStatus().then((rows) => {
        if (cancelled) return
        setPromos(rows)
        setPromosLoaded(true)
      }).catch(error => console.warn('[lifetime-promo] status failed', error))
    }
    refresh()
    const timer = setInterval(refresh, 60_000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [tiersOn])

  useEffect(() => {
    let cancelled = false
    void loadPublicMemberCount().then((count) => {
      if (!cancelled) setMemberCount(count)
    })
    return () => { cancelled = true }
  }, [])

  // A call for the Patrono tier lands on the Patrono section, which is open for it: once, when the
  // page has its boxes, the section comes into view and the button of its title takes the keyboard
  // focus (the App Store layout has no fold, so there the focus stays). The player may fold the
  // section and scroll away afterwards.
  const patronCallShown = useRef(false)
  useEffect(() => {
    if (!patronCall || !patronOn || patronCallShown.current) return
    const frame = window.requestAnimationFrame(() => {
      patronCallShown.current = true
      const section = document.getElementById('patrono')
      if (!section) return
      if (typeof section.scrollIntoView === 'function') section.scrollIntoView({ block: 'start' })
      section.querySelector<HTMLElement>('.benefits-fold-head button')?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [patronCall, patronOn])

  // "Voltar aos planos" of a Black Friday PIX the card checkout replaced: once the offer status has
  // loaded, bring that offer into view and move the focus there. The member year is a plan of the
  // picker (or the offer in the card of a member); a Patrono offer sits in the Patrono section, which
  // opens for it. When the account no longer has that offer (the card was paid), the plan card takes
  // the focus. Then report back, so it happens once.
  const focusPatron = !!focusOffer?.offer && focusOffer.offer !== 'member-annual'
    && patronOffers.some((offer) => offer.key === focusOffer.offer)
  useEffect(() => {
    if (focusPatron && blackFriday.loaded) setPatronFold(true)
  }, [focusPatron, blackFriday.loaded])
  useEffect(() => {
    if (!focusOffer || !blackFriday.loaded) return
    // The Patrono section opens first (the effect above); its offer has a box only after that.
    if (focusPatron && !patronOpen) return
    const frame = window.requestAnimationFrame(() => {
      const page = pageRef.current
      const offerCard = focusOffer.offer ? page?.querySelector<HTMLElement>(`.black-friday-offer[data-offer="${focusOffer.offer}"]`) : null
      const yearPlan = focusOffer.offer === 'member-annual' ? page?.querySelector<HTMLElement>('.member-plan.is-campaign') : null
      const target = offerCard ?? yearPlan ?? page?.querySelector<HTMLElement>('.benefits-plan-card')
      if (target) {
        if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' })
        target.focus({ preventScroll: true })
      }
      onFocusOfferHandled?.()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [focusOffer, focusPatron, patronOpen, blackFriday.loaded, onFocusOfferHandled])

  const buyPlan = (plan: CheckoutPlan, action: string, options: { recipient?: string; message?: string } = {}) => {
    trackEvent('membership_cta_clicked', { surface: 'benefits', action, plan, offer_version: OFFER_VERSION })
    onCheckoutPlan?.({ plan, ...options })
  }
  const toggleFold = (section: 'patron' | 'gift', open: boolean) => {
    if (section === 'patron') setPatronFold(open)
    else setGiftFold(open)
    // A section that is already open sends nothing: the link of the plan card may ask for it again.
    if (open && !(section === 'patron' ? patronOpen : giftFold)) trackEvent('membership_cta_clicked', { surface: 'benefits', action: 'open_section', section, offer_version: OFFER_VERSION })
  }
  const showPatron = () => {
    toggleFold('patron', true)
    // The section opens in this render; the scroll waits for its box.
    window.requestAnimationFrame(() => {
      document.getElementById('patrono')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }
  const blackFridayBand = (offers: typeof blackFridayOffers) => (
    <BlackFridayBand
      compact
      offers={offers}
      now={blackFriday.now}
      subscriber={blackFridaySubscriber(offerAccount, offers)}
      onBuy={(plan) => buyPlan(plan, 'black_friday')}
    />
  )

  const memberOwnedLabel = auth.lifetimeMember
    ? L('Membro vitalício', 'Lifetime member', 'Miembro vitalicio')
    : memberDays
      ? memberDays === 1
        ? L('Membro por mais 1 dia', 'Member for 1 more day', 'Miembro por 1 día más')
        : L(`Membro por mais ${memberDays} dias`, `Member for ${memberDays} more days`, `Miembro por ${memberDays} días más`)
      : L('Membro ativo', 'Member active', 'Miembro activo')
  const patronNote = auth.patron
    ? lifetimePatron
      ? L('Patrono vitalício. Obrigado de verdade.', 'Lifetime Patron. Thank you, really.', 'Patrono vitalicio. Gracias de verdad.')
      : L('Você banca o 38-0. Obrigado.', 'You keep 38-0 running. Thank you.', 'Tú mantienes 38-0 en pie. Gracias.')
    : nativePatron
      ? L('A App Store mostra as condições da troca antes de confirmar.', 'The App Store shows the change terms before confirmation.', 'App Store muestra las condiciones del cambio antes de confirmar.')
    : auth.lifetimeMember
      ? lifetimeMemberPatronCopy()
      : [
          memberRailFate === 'ends'
            ? L('A cobrança do Membro para quando o Patrono começar.', 'The Member charge stops when the Patron plan starts.', 'El cobro de Miembro se detiene cuando empieza el Patrono.')
            : memberRailFate === 'continues'
              ? L('No PIX avulso, sua assinatura de Membro continua cobrando.', 'With a one-time PIX, your Member subscription keeps charging.', 'Con el PIX por única vez, tu suscripción de Miembro sigue cobrando.')
              : null,
          auth.paid && memberDays === 1 && memberDaysKept
            ? L(
                'Seu 1 dia de membro fica guardado e volta quando o Patrono acabar.',
                'Your 1 member day is kept and comes back when the Patron period ends.',
                'Tu 1 día de miembro se guarda y vuelve cuando termine el Patrono.',
              )
            : auth.paid && memberDays && memberDaysKept
            ? L(
                `Seus ${memberDays} dias de membro ficam guardados e voltam quando o Patrono acabar.`,
                `Your ${memberDays} member days are kept and come back when the Patron period ends.`,
                `Tus ${memberDays} días de miembro se guardan y vuelven cuando termine el Patrono.`,
              )
            : null,
        ].filter(Boolean).join(' ') || null
  const patronCta = nativePatron && (auth.patron || !patronStore.prices[patronCycle]) ? undefined : auth.patron
    ? lifetimePatron ? undefined : L(`Renovar Patrono · ${patronPrice}`, `Renew Patron · ${patronPrice}`, `Renovar Patrono · ${patronPrice}`)
    : L(`Virar Patrono · ${patronPrice}`, `Become a Patron · ${patronPrice}`, `Ser Patrono · ${patronPrice}`)
  const patronMethodLabel = (method: MembershipPayMethod) => method === 'card'
    ? L('Cartão', 'Card', 'Tarjeta')
    : method === 'pix-recurring' ? 'PIX Automático' : L('PIX avulso', 'One-time PIX', 'PIX por única vez')
  const patronMethodPrice = (method: MembershipPayMethod) => {
    const plan = webPatronPlan(method)
    return plan ? membershipPlanPriceLabel(plan) : '—'
  }
  const patronCyclePrice = (cycle: BillingCycle) => {
    if (nativePatron) return nativePatronPrice(cycle)
    const plan = cycle === 'annual' ? patronAnnualPlanFor('card') : patronPlanFor({ method: 'card', lifetimeMember: false })
    return plan ? membershipPlanPriceLabel(plan) : '—'
  }
  const selectPatronMethod = (method: MembershipPayMethod) => {
    setPatronMethodPick(method)
    trackEvent('membership_plan_selected', { surface: 'benefits', tier: 'patron', method, offer_version: OFFER_VERSION })
  }
  const selectPatronCycle = (cycle: BillingCycle) => {
    setPatronCycle(cycle)
    trackEvent('membership_plan_selected', { surface: 'benefits', tier: 'patron', cycle, offer_version: OFFER_VERSION })
  }

  const faqs = [
    {
      id: 'friends',
      q: L('Meus amigos precisam ser membros?', 'Do my friends need a membership?', '¿Mis amigos necesitan ser miembros?'),
      a: `${L('Não.', 'No.', 'No.')} ${privateRoomInviteCopy()}`,
    },
    {
      id: 'cancel',
      q: L('Posso cancelar quando quiser?', 'Can I cancel at any time?', '¿Puedo cancelar cuando quiera?'),
      a: native
        ? L('Sim. Cancele a renovação nos ajustes da sua conta na App Store ou no Google Play. Os benefícios seguem até o fim do período pago.', 'Yes. Cancel the renewal in your App Store or Google Play account settings. The benefits stay until the paid period ends.', 'Sí. Cancela la renovación en los ajustes de tu cuenta de App Store o Google Play. Los beneficios siguen hasta el fin del período pagado.')
        : hasRecurringPix
          ? L('Sim. Cancele o cartão ou o PIX Automático em Minha assinatura, a qualquer momento. Os benefícios seguem até o fim do período pago.', 'Yes. Cancel card or automatic PIX in My subscription at any time. The benefits stay until the paid period ends.', 'Sí. Cancela la tarjeta o PIX Automático en Mi suscripción cuando quieras. Los beneficios siguen hasta el fin del período pagado.')
          : L('Sim. Cancele a renovação do cartão em Minha assinatura, a qualquer momento. Os benefícios seguem até o fim do período pago.', 'Yes. Cancel the card renewal in My subscription at any time. The benefits stay until the paid period ends.', 'Sí. Cancela la renovación de la tarjeta en Mi suscripción cuando quieras. Los beneficios siguen hasta el fin del período pagado.'),
    },
    ...(hasWooviPix ? [{
      id: 'pix',
      q: L('O PIX renova sozinho?', 'Does PIX renew by itself?', '¿El PIX se renueva solo?'),
      a: hasRecurringPix
        ? L('O PIX avulso não: são 30 dias e acabou. O PIX Automático renova todo mês até você cancelar: você autoriza uma vez no app do banco.', 'One-time PIX does not: it is 30 days and done. Automatic PIX renews every month until you cancel: you authorize it once in your bank app.', 'El PIX por única vez no: son 30 días y listo. El PIX Automático se renueva cada mes hasta que canceles: lo autorizas una vez en la app del banco.')
        : L('Não. O PIX avulso vale 30 dias e acaba sozinho. Renove quando quiser.', 'No. One-time PIX lasts 30 days and ends by itself. Renew whenever you want.', 'No. El PIX por única vez dura 30 días y termina solo. Renueva cuando quieras.'),
    }] : hasLegacyPix ? [{
      id: 'pix',
      q: L('O PIX renova sozinho?', 'Does PIX renew by itself?', '¿El PIX se renueva solo?'),
      a: L('Não. No PIX é pagamento único: ao terminar o período, você decide se renova. Os dias restantes são preservados quando você renova antes.', 'No. PIX is a one-time payment: you decide whether to renew when the period ends. Remaining days are preserved if you renew early.', 'No. PIX es un pago único: tú decides si renuevas al terminar el período. Los días restantes se conservan si renuevas antes.'),
    }] : []),
    ...(native ? [{
      id: 'included',
      q: L('Mensal e anual dão os mesmos benefícios?', 'Do monthly and yearly give the same benefits?', '¿Mensual y anual dan los mismos beneficios?'),
      a: L('Sim. Os dois planos liberam os mesmos modos e vantagens. Só muda o período da renovação.', 'Yes. Both plans unlock the same modes and benefits. Only the renewal period changes.', 'Sí. Los dos planes incluyen los mismos modos y ventajas. Solo cambia el período de renovación.'),
    }] : [{
      id: 'included',
      q: L('Vale no app e no site?', 'Does it work in the app and on the site?', '¿Vale en la app y en el sitio?'),
      a: L('Vale nos dois. É só entrar com a mesma conta.', 'It works on both. Just sign in with the same account.', 'Vale en los dos. Solo entra con la misma cuenta.'),
    }]),
  ]
  const compare = memberComparison()
  const headlineSize = offerHeadlineSize(offer)
  // The way from the plan card to the Patrono section, the same for a visitor and for a member.
  const patronLink = (
    <button type="button" className="benefits-patron-link" onClick={showPatron}>
      <span>{L('Quer apoiar mais o projeto?', 'Want to back the project more?', '¿Quieres apoyar más el proyecto?')}</span>
      <b>{L(`Patrono · ${patronPrice} →`, `Patron · ${patronPrice} →`, `Patrono · ${patronPrice} →`)}</b>
    </button>
  )

  const planCard = !configured ? (
    <div className="benefits-plan-card" tabIndex={-1}>
      <p className="benefits-plan-empty">{L('A assinatura não está disponível neste ambiente.', 'Membership is unavailable in this environment.', 'La suscripción no está disponible en este entorno.')}</p>
      {/* No plan list to put the campaign year on: it keeps selling as an offer of its own. */}
      {memberYearOffer && blackFridayBand([memberYearOffer])}
    </div>
  ) : memberOwned ? (
    <div className="benefits-plan-card benefits-plan-owned" tabIndex={-1}>
      <h2 className="benefits-plan-head"><span aria-hidden="true">✓ </span>{memberOwnedLabel}</h2>
      <div className="benefits-plan-body benefits-owned">
        <h3>{L('Você já é do clube.', 'You are already in.', 'Ya eres del club.')}</h3>
        <p>{L('Todos esses benefícios já estão liberados na tua conta.', 'All these benefits are already unlocked on your account.', 'Todos estos beneficios ya están disponibles en tu cuenta.')}</p>
        {webRenewalInApp && <p>{outsideAppSubscriptionCopy()}</p>}
        {storeRenewalOnWeb && <p>{storeSubscriptionCopy()}</p>}
        {onSubscriptionPage && <button type="button" className="benefits-plan-secondary" onClick={onSubscriptionPage}>{L('Minha assinatura →', 'My subscription →', 'Mi suscripción →')}</button>}
        <button type="button" className="benefits-plan-secondary" onClick={onBack}>{L('Voltar ao jogo', 'Back to the game', 'Volver al juego')}</button>
        {/* A monthly member may move to the year at the campaign price. */}
        {memberYearOffer && blackFridayBand([memberYearOffer])}
      </div>
      {patronOn && !native && !auth.patron && patronLink}
    </div>
  ) : (
    <div className="benefits-plan-card" tabIndex={-1}>
      <h2 className="benefits-plan-head">{renewal ? L('Continue em campo', 'Keep playing', 'Sigue jugando') : L('Escolha o plano', 'Choose your plan', 'Elige tu plan')}</h2>
      <div className="benefits-plan-body">
        <MemberPlanPicker
          layout="rows"
          plans={memberPlans}
          selectedId={selected?.id ?? null}
          onSelect={choice.select}
          label={L('Planos de membro', 'Membership plans', 'Planes de miembro')}
        />
        {native && selected && !selected.ready && <StorePriceStatus loading={choice.store.loading} retry={choice.store.retry} />}
        {campaignPlans && (
          <div className="benefits-campaign">
            <p className="benefits-campaign-clock">
              <b>Black Friday 38-0</b>
              {campaignCountdown && <> · {L(`termina em ${campaignCountdown}`, `ends in ${campaignCountdown}`, `termina en ${campaignCountdown}`)}</>}
            </p>
            {memberYearOffer?.endsAt && <BlackFridayDeadline endsAt={memberYearOffer.endsAt} usd={memberYearOffer.currency === 'USD'} />}
          </div>
        )}
        {selected && (
          <div className="benefits-plan-cta">
            <button
              type="button"
              className="benefits-cta"
              disabled={!selected.ready}
              aria-label={memberYearCta
                ? L(`Assinar anual · de ${memberYearCta.from} por ${memberYearCta.to} →`, `Subscribe yearly · was ${memberYearCta.from}, now ${memberYearCta.to} →`, `Suscribirse anual · antes ${memberYearCta.from}, ahora ${memberYearCta.to} →`)
                : undefined}
              onClick={(event) => {
                // Safari does not focus a button on a click, and the sheets of the purchase give the
                // focus back to what had it.
                event.currentTarget.focus({ preventScroll: true })
                choice.buy({ onIntent: onSubscribe, onPlan: onCheckoutPlan })
              }}
            >
              {memberYearCta
                ? <>{L('Assinar anual · ', 'Subscribe yearly · ', 'Suscribirse anual · ')}<s>{memberYearCta.from}</s> {memberYearCta.to} →</>
                : selected.cta}
            </button>
            {/* With the trial plan selected, its terms: when the card is charged and how to cancel. */}
            <p className={`benefits-payment-note${selected.trial ? ' member-trial-terms' : ''}`}>{memberPlanFootnote(selected, choice.trial)}</p>
          </div>
        )}
        {native && selected && <SubscriptionDisclosure cycle={selected.intent.cycle} />}
        {hasLegacyPix && <PixNoticeBar />}
        {lifetimeAnchor && <p className="benefits-lifetime-anchor">{lifetimeAnchor}</p>}
      </div>
      {patronOn && !native && patronLink}
    </div>
  )

  const patronCard = (
    <MembershipPlanCard
      ref={patronCardSeen}
      tier="patron"
      eyebrow={L('Banca o jogo', 'Back the game', 'Banca el juego')}
      title={L('Patrono', 'Patron', 'Patrono')}
      tagline={L('Mesmo jogo, outra identidade. E o servidor de pé.', 'Same game, another identity. And the servers alive.', 'El mismo juego, otra identidad. Y el servidor en pie.')}
      price={patronPrice}
      cadence={patronCadence}
      perks={patronPerks()}
      note={patronNote}
      owned={auth.patron}
      ownedLabel={lifetimePatron
        ? L('Patrono vitalício', 'Lifetime Patron', 'Patrono vitalicio')
        : L('Patrono ativo', 'Patron active', 'Patrono activo')}
      cta={patronCta}
      ctaDisabled={nativePatron && !patronStore.prices[patronCycle]}
      onCta={() => {
        const plan = nativePatron
          ? patronCycle === 'annual' ? 'native-patron-annual' : 'native-patron-monthly'
          : patronPlan?.key as CheckoutPlan | undefined
        // `upgrade_patron` is the funnel label of a member's click since the tier exists. The member
        // subscribes at the catalog price like a visitor; only the label tells the two apart.
        if (plan) buyPlan(plan, auth.paid ? 'upgrade_patron' : 'become_patron')
      }}
      footer={nativePatron ? <>
        {!patronStore.prices[patronCycle] && <StorePriceStatus loading={patronStore.loading} retry={patronStore.retry} />}
        <SubscriptionDisclosure cycle={patronCycle} tier="patron" />
      </> : undefined}
    >
      {!auth.patron && (nativePatron || patronAnnualOn) && (
        <div className="benefits-patron-options" role="radiogroup" aria-label={L('Período do Patrono', 'Patron period', 'Período del Patrono')}>
          {(['monthly', 'annual'] as const).map((cycle) => (
            <button key={cycle} type="button" role="radio" aria-checked={patronCycle === cycle} className={patronCycle === cycle ? 'active' : ''} onClick={() => selectPatronCycle(cycle)}>
              <span>{cycle === 'monthly' ? L('Mensal', 'Monthly', 'Mensual') : L('Anual', 'Yearly', 'Anual')}</span>
              <b>{patronCyclePrice(cycle)}</b>
            </button>
          ))}
        </div>
      )}
      {!auth.patron && patronMethods.length > 1 && (
        <div className="benefits-patron-options" role="radiogroup" aria-label={L('Pagamento do Patrono', 'Patron payment', 'Pago del Patrono')}>
          {patronMethods.map((method) => (
            <button key={method} type="button" role="radio" aria-checked={patronMethod === method} className={patronMethod === method ? 'active' : ''} onClick={() => selectPatronMethod(method)}>
              <span>{patronMethodLabel(method)}</span>
              <b>{patronMethodPrice(method)}</b>
            </button>
          ))}
        </div>
      )}
    </MembershipPlanCard>
  )
  // What a folded Patrono section says next to its title: the state of a Patrono, the campaign
  // price while a Black Friday offer is open for the account, else the price of the tier.
  const patronCampaign = patronOffers[0] ?? null
  const patronAside = auth.patron
    ? lifetimePatron ? L('Patrono vitalício', 'Lifetime Patron', 'Patrono vitalicio') : L('Patrono ativo', 'Patron active', 'Patrono activo')
    : patronCampaign
      ? <><em className="member-plan-tag">Black Friday</em> {blackFridayMoney(patronCampaign, patronCampaign.price)} {L('no 1º ano', 'for the first year', 'el 1.er año')}</>
      : patronPrice
  return <div className="benefits-page" data-offer-variant={offer.key} ref={pageRef}>
    <BackButton onClick={onBack} className="benefits-back" />
    <div className="benefits-hero">
      <header className={accountSettled ? 'benefits-intro' : 'benefits-intro is-pending'} aria-busy={accountSettled ? undefined : true}>
        <p className={welcomeBack ? 'benefits-kicker is-welcome-back' : 'benefits-kicker'}>
          <span>★ {welcomeBack ? welcomeBackKicker() : L('Membro 38-0', '38-0 Member', 'Miembro 38-0')}</span>
          {memberCount !== null && memberCount > 0 && <span className="benefits-proof">{memberCountCopy(memberCount)}</span>}
        </p>
        <h1 className="benefits-title" data-size={headlineSize}>{offer.headline}<br /><em>{offer.accent}</em></h1>
        <p className="benefits-lead">{offer.sub}</p>
        {tiersOn && !auth.lifetimeMember && !auth.lifetimePatron && !storeRenewalOnWeb && <LifetimePromoBand promos={promos} onBuy={(plan) => buyPlan(plan, 'lifetime')} />}
      </header>
      <aside className="benefits-checkout" aria-label={L('Planos de membro', 'Membership plans', 'Planes de miembro')}>
        {planCard}
        {renewal && onSubscriptionPage && <button type="button" className="link-btn benefits-manage" onClick={onSubscriptionPage}>{L('Minha assinatura →', 'My subscription →', 'Mi suscripción →')}</button>}
      </aside>
      <ol className="benefits-perks" aria-label={L('Vantagens de membro', 'Member benefits', 'Ventajas de miembro')}>
        {memberHighlights().map((perk, index) => (
          <li key={perk.id}>
            <span aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            <strong>{perk.title}</strong>
            <small>{perk.detail}</small>
          </li>
        ))}
      </ol>
    </div>
    <div className="benefits-more">
      <section className="benefits-compare" aria-labelledby="benefits-compare-title">
        <h2 id="benefits-compare-title">{L('Grátis × Membro', 'Free × Member', 'Gratis × Miembro')}</h2>
        <table>
          <thead>
            <tr>
              <th scope="col"><span className="benefits-compare-caption">{L('O que você ganha', 'What you get', 'Lo que ganas')}</span></th>
              <th scope="col" className="benefits-compare-free">{L('Grátis', 'Free', 'Gratis')}</th>
              <th scope="col" className="benefits-compare-member">★ {L('Membro', 'Member', 'Miembro')}</th>
            </tr>
          </thead>
          <tbody>
            {compare.map((row) => (
              <tr key={row.id}>
                <th scope="row">{row.feature}</th>
                <td className="benefits-compare-free">{row.free}</td>
                <td className="benefits-compare-member">{row.member}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="benefits-faq" aria-labelledby="benefits-faq-title">
        <h2 id="benefits-faq-title">{L('Perguntas', 'Questions', 'Preguntas')}</h2>
        <dl>
          {faqs.map((faq) => (
            <div key={faq.id}>
              <dt>{faq.q}</dt>
              <dd>{faq.a}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
    {patronOn && (native ? (
      <section id="patrono" className="benefits-patron" aria-labelledby="benefits-patron-title">
        <div className="benefits-honest">
          <p className="benefits-kicker"><span>{L('A conta aberta', 'The open books', 'Las cuentas claras')}</span></p>
          <h2 id="benefits-patron-title">{L('Patrono: banca o jogo.', 'Patron: back the game.', 'Patrono: banca el juego.')}</h2>
          <p>{membershipCostCopy()}</p>
        </div>
        {patronCard}
      </section>
    ) : (
      <BenefitsFold
        id="patrono"
        title={L('Patrono: banca o jogo', 'Patron: back the game', 'Patrono: banca el juego')}
        aside={patronAside}
        open={patronOpen}
        onToggle={() => toggleFold('patron', !patronOpen)}
      >
        <div className="benefits-patron">
          <div className="benefits-honest">
            <p className="benefits-kicker"><span>{L('A conta aberta', 'The open books', 'Las cuentas claras')}</span></p>
            <p>{membershipCostCopy()}</p>
            {patronOffers.length > 0 && blackFridayBand(patronOffers)}
          </div>
          {patronCard}
        </div>
      </BenefitsFold>
    ))}
    {/* No Patrono section to hold them (the tier is off for this account): the offers keep a place. */}
    {!patronOn && patronOffers.length > 0 && blackFridayBand(patronOffers)}
    {tiersOn && (
      <BenefitsFold
        id="presentear"
        title={L('Presentear um amigo', 'Gift a friend', 'Regalar a un amigo')}
        aside={L('30 dias no PIX', '30 days by PIX', '30 días por PIX')}
        open={giftFold}
        onToggle={() => toggleFold('gift', !giftFold)}
      >
        <MembershipGiftForm surface="benefits" onGift={(plan, options) => buyPlan(plan, 'gift', options)} />
      </BenefitsFold>
    )}
  </div>
}
