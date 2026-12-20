import { useEffect, useEffectEvent, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { useAuth } from '../authContext'
import {
  startCheckout, manageSubscription, reactivateSubscription, billingConfigured, priceLabel, pixAvailable,
  pixPriceLabel, wooviPixAvailable, patronCardAvailable, checkoutIntentLabel, annualBillingAvailable, checkoutPlanFor,
  type BillingCycle, type CheckoutIntent, type CheckoutPlan, type CheckoutResult,
  type MembershipCheckoutRequest,
  syncPendingAsaasCheckout, hasPendingAsaasCheckoutRecovery, clearPendingAsaasCheckoutRecovery,
} from '../billing'
import { PENDING_CHECKOUT_RECOVERY_MAX_ATTEMPTS, pendingCheckoutRecoveryDelayMs } from '../billingRecovery'
import {
  NATIVE_ALREADY_SUBSCRIBED, NATIVE_ORDER_TIMEOUT, nativeBillingConfigured, nativePatronBillingConfigured, nativeValidationFailedSince,
  nativeValidationSettled, restoreNativePurchases, startNativeCheckout, syncNativePurchases,
} from '../nativeBilling'
import { accountDeletionFailure, accountDeletionQuestion } from '../accountDeletion'
import { useConfirmedAction } from '../useConfirmedAction'
import { useLostFocusReturn } from '../useLostFocusReturn'
import { useMemberTrialIntro } from '../useMemberTrialIntro'
import { isNativeExperience, nativeStoreProvider } from '../native'
import { ImpactStyle, nativeImpact, nativeNotify, NotificationType } from '../nativeFeedback'
import { useNativeBackHandler } from '../nativeBack'
import { nativeOffline } from '../network'
import { failureMessage } from '../backendStatus'
import { VERIFY_CODE_DEADLINE_MS, sendCodeFailureMessage, thrownSignInFailure, verifyCodeFailureMessage } from '../signInFailure'
import {
  CAPTCHA_BRIDGE_READY_TIMEOUT_MS, captchaBridgeUrl, loadTurnstile, readCaptchaBridgeMessage, resetCaptchaBridge,
  turnstileSiteKey,
} from '../turnstile'
import { L, getLang } from '../i18n'
import { suggestedAccountName } from '../profileName'
import {
  clearPendingMembershipPurchase, rememberPendingMembershipPurchase, trackEvent, trackMembershipPurchasedOnce, trackPosthogEvent,
} from '../analytics'
import { DISCORD_INVITE_URL, startDiscordLink } from '../discord'
import { isProfaneDisplayName, sanitizeDisplayName } from '../profanity'
import { isDisplayNameNotAllowed } from '../nameFilter'
import { isNameNotAllowedError, nameNotAllowedMessage } from '../nameNotAllowed'
import { PixNoticeBar } from './PixNoticeBar'
import { RenewalNotice } from './RenewalNotice'
import { MemberTrialPlanLine } from './MemberTrialBlock'
import { MemberTrialIntro } from './MemberTrialIntro'
import { trialRuns, useMemberTrialState } from '../memberTrialStatus'
import { useNativeMembershipPrices } from '../useNativeMembershipPrices'
import { SubscriptionLegalLinks, StorePriceStatus } from './SubscriptionDisclosure'
import { WooviPixCheckout } from './WooviPixCheckout'
import { CardPayerCheckout } from './CardPayerCheckout'
import type { WooviCheckoutStartRequest, WooviPlan } from '../wooviBilling'
import { pixAutoFirstChargeForPlan, type PixAutoRenewRequest } from '../pixAutoRenewal'
import { isLifetimeUntil, membershipTierOf, pricePeriodLabel, type MembershipTierName } from '../membershipTiers'
import { lifetimeMemberPatronCopy, PATRON_ACCOUNT_DRAWER_SURFACE, patronCallCopy, seePatronLabel } from '../membershipCopy'
import { memberCallPromise, useMemberCallPrice, type MemberCallPromise } from '../memberCallPrice'
import { memberPerks, patronPerks } from '../membershipPerks'
import { careerStatsTitle } from '../careerStats'
import { MembershipBadge } from './MembershipBadge'
import { patronMonthlyGiftOn } from '../patronGift'
import { storeRenewalCopy, storeSubscriptionCopy } from '../storeSubscription'
import {
  DAY_MS, RENEWAL_NOTICE_DAYS, patronEndsInStore, patronNoticeEnd, patronPeriodEnd, planRenewsByItself, type PlanClocks,
} from '../planExpiry'
import { CARD_CHECKOUT_PENDING, CHECKOUT_LEFT, isTrialRefusal, PAYER_REQUIRED, STORE_SUBSCRIPTION_ACTIVE } from '../offerErrors'
import { startMemberTrialCheckout } from '../memberTrial'
import { AccountLegalPanel, type AccountLegalPage } from './AccountLegalPanel'
import { MembershipGiftForm } from './MembershipGiftForm'
import { PatronMonthlyGift } from './PatronMonthlyGift'
import {
  checkoutAlreadyOwned, checkoutAlreadyOwnedCopy, checkoutStepTitle, forgetCheckoutForOAuth, rememberCheckoutForOAuth,
  waitingCheckoutAnalytics, waitingCheckoutLabel, waitingCheckoutOf, type WaitingCheckout,
} from '../checkoutSignIn'
import { pendingReferralCode } from '../referrals'
import { ReferralCodeEntry } from './ReferralCodeEntry'
import { ClubPicker } from './ClubPicker'
import { AnnualSwitchOffer } from './AnnualSwitchOffer'
import { clubById } from '../data/clubs'
import { multiplayerFrameLabel, multiplayerPlayerFrameKey } from '../multiplayerMedals'
import { passLevelLabel } from '../multiplayerPass'
import { multiplayerSeriesMark, multiplayerSeriesOrdinal, multiplayerSeriesStatusKind, multiplayerSeriesWord, type MultiplayerSeriesStanding } from '../multiplayerSeries'
import { PlayerFrameIcon, playerFrameClasses } from './PlayerFrame'
import { OverlaySheet } from './OverlaySheet'
import { forgetAccountPlayerSnapshots, loadAccountPlayerSnapshot, type AccountPlayerSnapshot } from '../accountPlayerSnapshot'
import { blackFridayAccount, blackFridayOfferForPlan, type BlackFridayOfferKey } from '../blackFriday'
import './AccountModal.css'
import './MultiplayerSeriesStatus.css'

const DATE_LOCALE: Record<string, string> = { pt: 'pt-BR', en: 'en-US', es: 'es-ES' }
// The CTA surface of the "your Patrono ends" notice. A surface that starts with `patron_` opens the
// plans page at its Patrono section.
const PATRON_ENDING_SURFACE = 'patron_ending_notice'
// The profile-name function applies the same rule: a free account changes the nick once in
// 30 days, a member (and so a Patrono) changes it at any time.
const DISPLAY_NAME_COOLDOWN_DAYS = 30
const DISPLAY_NAME_COOLDOWN_MS = DISPLAY_NAME_COOLDOWN_DAYS * DAY_MS
// The gap above the drawer on a phone, signed in or not: the sign-in buttons and the e-mail field
// must fit the first screen of a 360 × 640 phone, and the account has as much to show.
const MOBILE_TOP = 70
// How long a purchase that waited for the sign-in waits for the profile of the account that signed
// in, to see whether it already holds the plan. After it the payment opens: a profile that does
// not answer must not cost a sale, and the server decides the purchase anyway.
const SIGN_IN_PROFILE_WAIT_MS = 5000
type ActiveWooviCheckout = {
  plan: WooviPlan
  attemptId: string
  userId: string
  recipient?: string
  message?: string
  /** PIX Automático that starts when the paid period ends, and the first charge this page expects. */
  start?: WooviCheckoutStartRequest
  firstChargeAt?: string | null
  /** Opened by the offer of a paid PIX screen, without `startCheckout`. */
  offered?: true
}
/** A card offer whose Asaas checkout asked for the payer's name and CPF/CNPJ. */
type PayerCheckout = { plan: CheckoutPlan; userId: string }
type Notice = { text: string; tone: 'error' | 'info' }

// "27 out" in the current year, "27 out 2027" in another year. The plan chip prints it in capitals.
function fmtPlanDate(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return date
    .toLocaleDateString(DATE_LOCALE[getLang()] ?? 'pt-BR', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
    .replace(/\./g, '')
    .replace(/ de /g, ' ')
}

function fmtWait(ms: number): string {
  const totalHours = Math.max(1, Math.ceil(ms / (60 * 60 * 1000)))
  if (totalHours < 48) return L(`${totalHours}h`, `${totalHours}h`, `${totalHours}h`)
  const days = Math.ceil(totalHours / 24)
  return L(`${days} dias`, `${days} days`, `${days} días`)
}

function nearExpiryDays(paidUntil: string | null | undefined): number | null {
  if (!paidUntil) return null
  const msLeft = Date.parse(paidUntil) - Date.now()
  if (!Number.isFinite(msLeft) || msLeft <= 0 || msLeft > RENEWAL_NOTICE_DAYS * DAY_MS) return null
  // 0 is less than 24 hours left: the notice says that the period ends today.
  if (msLeft < DAY_MS) return 0
  return Math.max(1, Math.ceil(msLeft / DAY_MS))
}

const profileNameProfanityError = () => L(
  'Escolha um nick sem ofensas ou termos pesados.',
  'Choose a nickname without abuse or hateful terms.',
  'Elige un nick sin insultos ni términos de odio.',
)

/** The one-line pitch of the membership. The free card and the signed-out member line show it. */
function memberPitch(): string {
  return L(
    'Zero anúncios, sala privada e 2× Desafio.',
    'Zero ads, private rooms and 2× Daily Challenge.',
    'Cero anuncios, sala privada y 2× Desafío.',
  )
}

/**
 * The store returned a purchase but our server refused to confirm its receipt
 * (native-store-validate): not the same as an account without a subscription.
 */
function storeValidationFailedMessage(): string {
  return L(
    'A loja encontrou sua assinatura, mas não conseguimos confirmá-la agora. Tente Restaurar compras de novo em alguns minutos.',
    'The store found your subscription, but we couldn\'t confirm it right now. Try Restore purchases again in a few minutes.',
    'La tienda encontró tu suscripción, pero no pudimos confirmarla ahora. Vuelve a intentar Restaurar compras en unos minutos.',
  )
}

function tierChipLabel(tier: MembershipTierName): string {
  if (tier === 'patron') return L('PATRONO', 'PATRON', 'PATRONO')
  if (tier === 'member') return L('★ MEMBRO', '★ MEMBER', '★ MIEMBRO')
  return L('GRÁTIS', 'FREE', 'GRATIS')
}

export interface AccountPlanStatus {
  /** The plan name: the tier, and "lifetime" when its clock never ends. */
  title: string
  /** The state of the plan: lifetime, renews on, canceled, valid until or a store subscription. */
  state: string | null
  /**
   * The end of `state` that carries its date, in the pieces that each stay on one line, joined by a
   * space: ["renova em 12 dez"], or ["Cancelada —", "membro até 12 dez"] so the line may break after
   * the dash. Empty when the state has no date. A long rail label wraps before them, never inside them.
   */
  stateDate: string[]
  /** A second clock, for example the member days that stay after a one-off Patrono period. */
  detail: string | null
}

/**
 * Inside the apps a website rail is named by where it was made, never by its method (PIX, card): the
 * apps sell through their store only (App Store 3.1.1, Google Play billing). The gate is the
 * `webBilling` of Minha assinatura.
 */
function webRailHidden(): boolean {
  const webBilling = !isNativeExperience() && !nativeStoreProvider()
  return !webBilling
}

function checkoutIntentAllowed(intent: CheckoutIntent): boolean {
  return !webRailHidden() || (nativeBillingConfigured() && intent.method === 'card' && !intent.trial)
}

function checkoutPlanAllowed(plan: CheckoutPlan): boolean {
  // The billing router validates that a native Patron plan belongs to the App Store.
  return !webRailHidden() || (nativeBillingConfigured() && (plan === 'native-patron-monthly' || plan === 'native-patron-annual'))
}

const checkoutUnavailable = () => L('Pagamento indisponível no app.', 'Payment is unavailable in the app.', 'Pago no disponible en la app.')

/** The payment rail that the profile shows. Null when the profile does not tell it. */
function planRailLabel(auth: PlanClocks): string | null {
  if (auth.provider === 'apple') return 'App Store'
  if (auth.provider === 'google') return 'Google Play'
  const pixRecurring = auth.provider === 'woovi' && (auth.subscriptionActive || auth.subscriptionCanceled)
  const card = auth.provider === 'stripe' || (auth.provider === 'asaas' && auth.subscriptionActive)
  if (webRailHidden()) {
    if (pixRecurring || card) return L('Assinatura feita fora do app', 'Subscription made outside the app', 'Suscripción hecha fuera de la app')
    if (auth.provider === 'woovi') return L('Pagamento feito fora do app', 'Payment made outside the app', 'Pago hecho fuera de la app')
    return null
  }
  if (pixRecurring) return L('PIX Automático', 'Automatic PIX', 'PIX Automático')
  if (auth.provider === 'woovi') return L('PIX avulso', 'One-time PIX', 'PIX por única vez')
  if (card) return L('Cartão', 'Card', 'Tarjeta')
  return null
}

/**
 * The membership card head: the plan name and its state. The profile row gives every value.
 * A Stripe plan renews until stripe_canceled (0186) says it ends with the paid period.
 */
export function accountPlanStatus(auth: PlanClocks): AccountPlanStatus {
  const lifetimePatron = auth.patron && (auth.lifetimePatron || isLifetimeUntil(auth.patronUntil))
  const title = auth.patron
    ? lifetimePatron ? L('Patrono vitalício', 'Lifetime Patron', 'Patrono vitalicio') : L('Patrono', 'Patron', 'Patrono')
    : auth.lifetimeMember ? L('Membro vitalício', 'Lifetime member', 'Miembro vitalicio') : L('Membro', 'Member', 'Miembro')
  if (lifetimePatron) return { title, state: L('Obrigado de verdade', 'Thank you, really', 'Gracias de verdad'), stateDate: [], detail: null }
  if (!auth.patron && auth.lifetimeMember) {
    return { title, state: L('Pra sempre, sem renovação', 'Forever, no renewal', 'Para siempre, sin renovación'), stateDate: [], detail: null }
  }
  const rail = planRailLabel(auth)
  const recurring = planRenewsByItself(auth)
  const canceled = !recurring && (
    !!auth.subscriptionCanceled || auth.provider === 'asaas' || auth.provider === 'abacatepay' ||
    auth.provider === 'apple' || auth.provider === 'google'
  )
  const memberUntil = auth.renewsAt ?? auth.paidUntil ?? null
  const withRail = (text: string) => rail ? `${rail} · ${text}` : text
  // A state that ends in its date phrase. `cut` splits the phrase where the line may break; each piece
  // stays whole.
  const dated = (text: string, cut?: number) => ({
    state: withRail(text),
    stateDate: cut ? [text.slice(0, cut).trimEnd(), text.slice(cut)] : [text],
  })
  const undated = { state: rail, stateDate: [] }
  if (recurring) {
    const date = memberUntil ?? auth.patronUntil ?? null
    return {
      title,
      ...(date
        ? dated(L(`renova em ${fmtPlanDate(date)}`, `renews ${fmtPlanDate(date)}`, `se renueva el ${fmtPlanDate(date)}`))
        : undated),
      detail: null,
    }
  }
  if (auth.patron) {
    // A one-off Patrono period ends first. The member clock can run past it. A canceled Stripe renewal
    // ends with the period Stripe already charged (renews_at), as Minha assinatura says: see
    // `patronPeriodEnd`, which the "your Patrono ends" notice reads too.
    const patronUntil = patronPeriodEnd(auth)
    const patronDate = patronUntil ? fmtPlanDate(patronUntil) : null
    const memberRunsLonger = auth.lifetimeMember || (!!memberUntil && !!patronUntil && Date.parse(memberUntil) > Date.parse(patronUntil))
    return {
      title,
      ...(patronDate ? dated(L(`até ${patronDate}`, `until ${patronDate}`, `hasta ${patronDate}`)) : undated),
      detail: !memberRunsLonger
        ? null
        : auth.lifetimeMember
          ? L('Depois, Membro vitalício.', 'Then, lifetime member.', 'Después, Miembro vitalicio.')
          : memberUntil
            ? L(`Depois, Membro até ${fmtPlanDate(memberUntil)}.`, `Then, Member until ${fmtPlanDate(memberUntil)}.`, `Después, Miembro hasta ${fmtPlanDate(memberUntil)}.`)
            : null,
    }
  }
  const date = memberUntil ? fmtPlanDate(memberUntil) : null
  if (!date) return { title, ...undated, detail: null }
  if (canceled) {
    const text = L(`Cancelada — membro até ${date}`, `Canceled — member until ${date}`, `Cancelada — miembro hasta ${date}`)
    // The line may break after "Cancelada —", never before the dash nor inside the member clock.
    return { title, ...dated(text, text.indexOf('— ') + 2), detail: null }
  }
  return { title, ...dated(L(`válido até ${date}`, `valid until ${date}`, `válido hasta ${date}`)), detail: null }
}

/** The série stat of the player card: "B · 3º ▲". The mark tells the title (🏆) or the zone (▲ ▼). */
function accountSeriesValue(standing: MultiplayerSeriesStanding): string {
  const kind = multiplayerSeriesStatusKind(standing)
  const mark = kind === 'title' ? ' 🏆' : kind === 'promotion' ? ' ▲' : kind === 'relegation' ? ' ▼' : ''
  const place = standing.position !== null ? ` · ${multiplayerSeriesOrdinal(standing.position)}` : ''
  return `${multiplayerSeriesMark(standing.series)}${place}${mark}`
}

export function AccountModal({
  open,
  onClose,
  onSeeBenefits,
  onManageSubscription,
  onPlayerProfile,
  onCareerStats,
  initialCheckoutIntent,
  initialCheckoutPlan,
  checkoutAfterSignIn = false,
  discordReturn,
  onBlackFridayOffers,
}: {
  open: boolean
  onClose: () => void
  /**
   * Opens the member offer. With a surface, App can open the in-place offer; without one, App
   * opens the membership page. The surface also names the button for the analytics.
   */
  /** Opens the member offer or the plans page, with what the drawer's button promised when it printed the price. */
  onSeeBenefits?: (surface?: string, promised?: MemberCallPromise) => void
  /** Opens the first-party "Minha assinatura" page. The provider call lives there. */
  onManageSubscription?: () => void
  onPlayerProfile?: () => void
  /**
   * Opens the career statistics screen. Every signed-in account sees the row; for an account that is
   * not a Patrono it is locked (PATRONO badge) and the screen shows what it holds and the call.
   */
  onCareerStats?: () => void
  initialCheckoutIntent?: CheckoutIntent | null
  /** A plan the membership page picked: Patrono, a gift or a lifetime promo. */
  initialCheckoutPlan?: MembershipCheckoutRequest | null
  /**
   * The purchase above was picked signed out and the account comes from the Apple / Google sign-in
   * that followed (App reopens the drawer on the way back). The e-mail code signs in inside the
   * drawer, which then knows it by itself.
   */
  checkoutAfterSignIn?: boolean
  discordReturn?: { status: 'linked' | 'error'; reason?: string } | null
  /**
   * "Voltar aos planos" of a Black Friday PIX that the card checkout of the same offer canceled: App
   * closes the drawer and opens the plans page at that offer. Without it, the drawer shows the account.
   */
  onBlackFridayOffers?: (offer: BlackFridayOfferKey | null) => void
}) {
  const auth = useAuth()
  // The one price of every member call on the website. Null in the store apps.
  const memberCallPrice = useMemberCallPrice()
  const wakeAuth = auth.wakeAuth
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState(false)
  // `busy` holds every button of the drawer while any action runs; this names the action, so a
  // purchase in flight does not read "Restoring…" or "Opening…" on the other buttons.
  const [runningAction, setRunningAction] = useState<'restore' | 'manage' | 'reactivate' | 'discord' | null>(null)
  const [socialProvider, setSocialProvider] = useState<'apple' | 'google' | null>(null)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const [captchaBridgeReady, setCaptchaBridgeReady] = useState(false)
  const [captchaBridgeTimedOut, setCaptchaBridgeTimedOut] = useState(false)
  const [captchaBridgeAttempt, setCaptchaBridgeAttempt] = useState(0)
  const [pendingCheckout, setPendingCheckout] = useState<CheckoutIntent | null>(null)
  const [pendingPlan, setPendingPlan] = useState<MembershipCheckoutRequest | null>(null)
  const [giftOpen, setGiftOpen] = useState(false)
  // The sign-in keeps the influencer code behind a link, under the buttons. A code that arrived
  // with the visit shows its field at once.
  const [referralPrefilled] = useState(() => !!pendingReferralCode())
  const [referralAsked, setReferralAsked] = useState(false)
  const [inlineCheckout, setInlineCheckout] = useState<ActiveWooviCheckout | null>(null)
  const [payerCheckout, setPayerCheckout] = useState<PayerCheckout | null>(null)
  const appStoreBilling = webRailHidden()
  const storePrices = useNativeMembershipPrices(open && nativeBillingConfigured())
  const nativePrices = storePrices.prices
  const [legalPage, setLegalPage] = useState<AccountLegalPage | null>(null)
  const [profileNameInput, setProfileNameInput] = useState('')
  const [profileNameNextAt, setProfileNameNextAt] = useState<string | null>(null)
  const [clubDraft, setClubDraft] = useState<string | null>(auth.favoriteClub)
  const [savingProfile, setSavingProfile] = useState(false)
  const [playerSnapshot, setPlayerSnapshot] = useState<{ key: string; value: AccountPlayerSnapshot } | null>(null)
  // The free trial on the plan card: its line, and no expiry notice or "Reativar" over it.
  const memberTrial = useMemberTrialState()
  const captchaRef = useRef<HTMLDivElement>(null)
  const captchaBridgeRef = useRef<HTMLIFrameElement>(null)
  const widgetId = useRef<string | null>(null)
  const consumedInitialCheckoutRef = useRef<CheckoutIntent | null>(null)
  const consumedInitialPlanRef = useRef<MembershipCheckoutRequest | null>(null)
  // The purchase reached this drawer before the account did: the visitor picked the plan signed out.
  const [pickedSignedOut, setPickedSignedOut] = useState(false)
  const [profileWaitOver, setProfileWaitOver] = useState(false)
  const accountViewedRef = useRef(false)
  const modalOpenRef = useRef(open)
  const activeUserIdRef = useRef(auth.userId)
  // `busy` only holds from the next render on, and two Enter can land before it.
  const verifyingRef = useRef(false)
  // Sign-ins this drawer completed. A confirmation that sees it move since it started has been overtaken by
  // another one (a late success during a retry), and its own outcome is dropped.
  const signInsRef = useRef(0)
  modalOpenRef.current = open
  activeUserIdRef.current = auth.userId
  const confirmedAction = useConfirmedAction(auth.userId)
  // A code request or a confirmation that leaves the player on the same step gives the focus to the field
  // to correct: its button was disabled while it ran, and the browser dropped the focus to the page.
  const returnLostFocus = useLostFocusReturn()
  const emailInputRef = useRef<HTMLInputElement>(null)
  const sendButtonRef = useRef<HTMLButtonElement>(null)
  const codeInputRef = useRef<HTMLInputElement>(null)
  const confirmButtonRef = useRef<HTMLButtonElement>(null)
  const returnToEmail = () => returnLostFocus(emailInputRef.current, sendButtonRef.current)
  const returnToCode = () => returnLostFocus(codeInputRef.current, confirmButtonRef.current)
  // The sheet between a trial intent and the Asaas page. It closes with the drawer.
  const trialIntro = useMemberTrialIntro(open ? auth.userId : null)
  const setMsg = (text: string | null) => setNotice(text ? { text, tone: 'error' } : null)
  const setInfo = (text: string) => setNotice({ text, tone: 'info' })
  const captchaRequired = !!turnstileSiteKey
  // The site key accepts only the production domains, so the native app gets the widget from the
  // bridge page on 38zero.com.br in an iframe (see src/turnstile.ts).
  const captchaBridge = captchaRequired && isNativeExperience()
  const captchaBridgeActive = open && captchaBridge && auth.cloudEnabled && !auth.isRegistered && step === 'email'
  const tier = membershipTierOf({ paid: auth.paid, patron: auth.patron })
  // One player card read per account and tier (see src/accountPlayerSnapshot.ts).
  const playerSnapshotKey = auth.cloudEnabled && auth.isRegistered && auth.userId ? `${auth.userId}:${tier}` : null
  useNativeBackHandler(open && !!legalPage, () => setLegalPage(null))

  useEffect(() => {
    if (open) wakeAuth()
  }, [open, wakeAuth])

  // Once per opening: the account and the purchase it names are read as they are then.
  const trackAccountViewed = useEffectEvent(() => {
    if (!open) {
      accountViewedRef.current = false
      return
    }
    if (accountViewedRef.current) return
    accountViewedRef.current = true
    // A plan request (Patrono, a gift, a promo) is a purchase too: PostHog gets it as intent=checkout
    // with the plan key. It rides in the 3rd argument, so the GA4 payload stays the same.
    trackEvent('account_modal_viewed', {
      account_state: auth.isRegistered ? (auth.paid ? 'member' : 'registered') : 'signed_out',
      checkout_intent: initialCheckoutIntent ? `${initialCheckoutIntent.method}_${initialCheckoutIntent.cycle}` : undefined,
      intent: initialCheckoutIntent ? 'checkout' : undefined,
    }, initialCheckoutIntent ? undefined : waitingCheckoutAnalytics(waitingCheckoutOf(null, initialCheckoutPlan)))
  })
  useEffect(() => { trackAccountViewed() }, [open])

  // Render the Turnstile (CAPTCHA) widget on the email step. Its token rides on the OTP-send call so
  // bots can't spam the endpoint. No-op when no site key is configured (degrades to no-captcha).
  // The native app uses the bridge iframe below instead.
  useEffect(() => {
    const sitekey = turnstileSiteKey
    if (!open || step !== 'email' || !sitekey || captchaBridge) return
    let cancelled = false
    void loadTurnstile().then((ok) => {
      if (cancelled || !ok || !captchaRef.current || !window.turnstile || widgetId.current) return
      widgetId.current = window.turnstile.render(captchaRef.current, {
        sitekey,
        callback: (t) => setCaptchaToken(t),
        'error-callback': () => setCaptchaToken(null),
        'expired-callback': () => setCaptchaToken(null),
        theme: 'auto',
      })
    })
    return () => {
      cancelled = true
      if (widgetId.current && window.turnstile) {
        window.turnstile.remove(widgetId.current)
        widgetId.current = null
        setCaptchaToken(null)
      }
    }
  }, [open, step, captchaBridge])

  // Native app: read the messages of the bridge page. The modal accepts a message only from the
  // bridge origin and from the window of the bridge iframe.
  useEffect(() => {
    if (!captchaBridgeActive) return
    const onMessage = (event: MessageEvent) => {
      const message = readCaptchaBridgeMessage(event, captchaBridgeRef.current?.contentWindow)
      if (!message) return
      if (message.type === 'expired' || message.type === 'error') {
        setCaptchaToken(null)
        return
      }
      setCaptchaBridgeReady(true)
      setCaptchaBridgeTimedOut(false)
      if (message.type === 'token') setCaptchaToken(message.token)
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      setCaptchaToken(null)
      setCaptchaBridgeReady(false)
      setCaptchaBridgeTimedOut(false)
    }
  }, [captchaBridgeActive])

  // Native app: show a retry notice when the bridge page does not load. Apple and Google sign-in
  // stay available.
  useEffect(() => {
    if (!captchaBridgeActive || captchaBridgeReady) return
    const timer = window.setTimeout(() => {
      setCaptchaBridgeTimedOut(true)
      trackEvent('auth_code_failed', { surface: 'account_modal', stage: 'captcha_bridge_timeout', reason: 'captcha' })
    }, CAPTCHA_BRIDGE_READY_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [captchaBridgeActive, captchaBridgeReady, captchaBridgeAttempt])

  useEffect(() => {
    if (!open || !auth.isRegistered) return
    setProfileNameInput(auth.displayName ?? suggestedAccountName(auth.email))
    setProfileNameNextAt(null)
  }, [open, auth.isRegistered, auth.displayName, auth.email])

  // A profile that loads after the drawer opens, or a save, moves the club field to the stored club.
  useEffect(() => {
    if (open) setClubDraft(auth.favoriteClub)
  }, [open, auth.favoriteClub])

  // Prefetch the frame and stats for the account; opening rechecks invalidated frame choices.
  useEffect(() => {
    if (!playerSnapshotKey || !auth.userId) return
    let active = true
    const update = (value: AccountPlayerSnapshot) => {
      if (active) setPlayerSnapshot({ key: playerSnapshotKey, value })
    }
    void loadAccountPlayerSnapshot(playerSnapshotKey, auth.userId, update).then(update)
    return () => { active = false }
  }, [playerSnapshotKey, auth.userId, open])

  // If the browser already returned from Asaas and the URL param is gone, opening the account modal
  // should still recover a paid checkout. Asaas can take a few seconds to expose the paid charge, so
  // keep polling while this unpaid account panel is visible.
  const recoverPendingCheckout = useEffectEvent(() => {
    if (appStoreBilling || !open || !auth.isRegistered || auth.paid || !auth.userId || !hasPendingAsaasCheckoutRecovery()) return
    let cancelled = false
    let tries = 0
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const poll = async () => {
      if (cancelled) return
      const r = await syncPendingAsaasCheckout()
      if (cancelled) return
      const paid = r.paid ? await auth.refreshProfile() : false
      if (paid) {
        clearPendingAsaasCheckoutRecovery()
        trackMembershipPurchasedOnce()
        return
      }
      tries += 1
      if (!paid && tries < PENDING_CHECKOUT_RECOVERY_MAX_ATTEMPTS) {
        retryTimer = setTimeout(() => { void poll() }, pendingCheckoutRecoveryDelayMs(tries))
      }
    }
    void poll()
    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
    }
  })
  // `auth` is a context value object; depending on the whole object would restart the recovery poll
  // on every provider render. The scalar guards above are the intended restart boundary, and the poll
  // keeps the `auth` of the run that started it.
  useEffect(() => recoverPendingCheckout(), [appStoreBilling, open, auth.isRegistered, auth.paid, auth.userId])

  useEffect(() => {
    if (!open) {
      consumedInitialCheckoutRef.current = null
      consumedInitialPlanRef.current = null
      setGiftOpen(false)
    }
  }, [open])

  useEffect(() => {
    setInlineCheckout((current) => !open || (current && current.userId !== auth.userId) ? null : current)
    setPayerCheckout((current) => !open || (current && current.userId !== auth.userId) ? null : current)
  }, [open, auth.userId])

  // A purchase stored for an Apple / Google redirect lives only while this drawer waits for it.
  useEffect(() => () => forgetCheckoutForOAuth(), [])

  // A card, PIX or store intent from the membership offer waits here for the account, then starts.
  useEffect(() => {
    if (!open || !initialCheckoutIntent || consumedInitialCheckoutRef.current === initialCheckoutIntent) return
    consumedInitialCheckoutRef.current = initialCheckoutIntent
    if (!checkoutIntentAllowed(initialCheckoutIntent)) {
      setNotice({ tone: 'error', text: checkoutUnavailable() })
      return
    }
    setPendingCheckout(initialCheckoutIntent)
    if (!auth.isRegistered) {
      setPickedSignedOut(true)
      setStep('email')
      // The website says it in the purchase step itself. The apps keep this line.
      if (webRailHidden()) setNotice({ tone: 'info', text: L(
        'Entre com seu e-mail para finalizar a assinatura.',
        'Sign in with your email to finish membership checkout.',
        'Entra con tu correo para finalizar la membresía.',
      ) })
    }
  }, [open, initialCheckoutIntent, auth.isRegistered])

  // A plan picked on the membership page waits for the account, exactly like a card/PIX intent.
  useEffect(() => {
    if (!open || !initialCheckoutPlan || consumedInitialPlanRef.current === initialCheckoutPlan) return
    consumedInitialPlanRef.current = initialCheckoutPlan
    if (!checkoutPlanAllowed(initialCheckoutPlan.plan)) {
      setNotice({ tone: 'error', text: checkoutUnavailable() })
      return
    }
    setPendingPlan(initialCheckoutPlan)
    if (!auth.isRegistered) {
      setPickedSignedOut(true)
      setStep('email')
      // The website says it in the purchase step itself. The apps keep this line.
      if (webRailHidden()) setNotice({ tone: 'info', text: L(
        'Entre com seu e-mail para finalizar a assinatura.',
        'Sign in with your email to finish membership checkout.',
        'Entra con tu correo para finalizar la membresía.',
      ) })
    }
  }, [open, initialCheckoutPlan, auth.isRegistered])

  // A plan picked signed out meets its account only now. The profile of that account says whether
  // it already holds the plan, so the payment waits for it, but not for long.
  const waitsForProfile = open && auth.isRegistered && !auth.paidResolved && !profileWaitOver
    && !!(pendingPlan || pendingCheckout) && (pickedSignedOut || checkoutAfterSignIn)
  useEffect(() => {
    if (!waitsForProfile) return
    const timer = window.setTimeout(() => setProfileWaitOver(true), SIGN_IN_PROFILE_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [waitsForProfile])

  /**
   * The account arrived for a waiting purchase. `wait`: its profile is still loading. `owned`: it
   * already holds the plan, so the drawer said so and shows the account, with no payment. `start`:
   * open the payment. A plan the signed-in account picked on the page always starts.
   */
  function settleSignInCheckout(waiting: WaitingCheckout): 'wait' | 'owned' | 'start' {
    if (!pickedSignedOut && !checkoutAfterSignIn) return 'start'
    if (waitsForProfile) return 'wait'
    setPickedSignedOut(false)
    // A profile that never answered leaves nothing to judge by.
    const owned = auth.paidResolved ? checkoutAlreadyOwned(waiting, blackFridayAccount(auth)) : null
    if (!owned) return 'start'
    setPendingCheckout(null)
    setPendingPlan(null)
    setInfo(checkoutAlreadyOwnedCopy(owned))
    return 'owned'
  }

  // The waiting purchases below start when the drawer, the purchase, the account or the profile wait
  // changes. What they settle with (the profile, the plan helpers) is read as it is then.
  const startPendingPlan = useEffectEvent(() => {
    if (!open || !pendingPlan || !auth.isRegistered) return
    if (settleSignInCheckout({ kind: 'plan', request: pendingPlan }) !== 'start') return
    const request = pendingPlan
    setPendingPlan(null)
    void buyPlan(request.plan, {
      ...(request.recipient ? { recipient: request.recipient } : {}),
      ...(request.message ? { message: request.message } : {}),
      ...(request.start ? { start: request.start } : {}),
    })
  })
  useEffect(() => { startPendingPlan() }, [open, pendingPlan, auth.isRegistered, waitsForProfile])

  const startPendingCheckout = useEffectEvent(() => {
    if (!open || !pendingCheckout || !auth.isRegistered) return
    if (checkoutIntentAllowed(pendingCheckout) && nativeBillingConfigured() && (!auth.userId || !nativePrices[pendingCheckout.cycle])) return
    if (settleSignInCheckout({ kind: 'intent', intent: pendingCheckout }) !== 'start') return
    const intent = pendingCheckout
    setPendingCheckout(null)
    void startPayment(intent)
  })
  useEffect(() => { startPendingCheckout() }, [open, pendingCheckout, auth.isRegistered, auth.userId, nativePrices, waitsForProfile])

  if (!open) return null

  const blockNativeOffline = () => {
    if (!nativeOffline()) return false
    void nativeNotify(NotificationType.Warning)
    setMsg(L(
      'Sem internet. Conecte-se para entrar, restaurar compras, assinar ou apagar a conta pelo app.',
      'Offline. Connect to sign in, restore purchases, subscribe or delete the account in the app.',
      'Sin internet. Conéctate para entrar, restaurar compras, suscribirte o borrar la cuenta en la app.',
    ))
    return true
  }

  // Turnstile tokens are single-use. Ask the widget or the bridge for a fresh token after each send.
  const resetCaptcha = () => {
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current)
    if (captchaBridge) resetCaptchaBridge(captchaBridgeRef.current?.contentWindow)
    setCaptchaToken(null)
  }

  const retryCaptchaBridge = () => {
    setCaptchaToken(null)
    setCaptchaBridgeReady(false)
    setCaptchaBridgeTimedOut(false)
    setCaptchaBridgeAttempt((attempt) => attempt + 1)
  }

  // One event per sign-in button, to see where a visitor stops: PostHog only. `method` uses the
  // values of auth_completed, and `intent` is `checkout` while a purchase waits for the account.
  const trackAuthMethod = (method: 'apple' | 'google' | 'email_code') => {
    trackPosthogEvent('auth_method_clicked', { surface: 'account_modal', method, ...waitingCheckoutAnalytics(waitingCheckout) })
  }

  const sendCode = async () => {
    if (busy || !email.trim()) return
    // Supabase Auth rejects a code request without a token. Do not send it.
    if (captchaRequired && !captchaToken) {
      trackEvent('auth_code_failed', { surface: 'account_modal', stage: 'captcha_missing', reason: 'captcha' })
      return
    }
    trackAuthMethod('email_code')
    trackEvent('auth_code_requested', { surface: 'account_modal', checkout_pending: !!pendingCheckout })
    void nativeImpact(ImpactStyle.Light)
    setBusy(true); setMsg(null)
    const r = await auth.signInWithEmail(email.trim(), captchaToken ?? undefined).catch(thrownSignInFailure)
    setBusy(false)
    resetCaptcha()
    if (r.ok) {
      trackEvent('auth_code_sent', { surface: 'account_modal' })
      void nativeNotify(NotificationType.Success)
      setStep('code')
    } else {
      trackEvent('auth_code_failed', { surface: 'account_modal', stage: 'request_code', reason: r.reason ?? 'other' })
      void nativeNotify(NotificationType.Error)
      setMsg(sendCodeFailureMessage(r.reason, r.error))
      returnToEmail()
    }
  }

  const verify = async () => {
    if (busy || verifyingRef.current || code.trim().length < 6) return
    verifyingRef.current = true
    void nativeImpact(ImpactStyle.Light)
    setBusy(true); setMsg(null)
    const signIns = signInsRef.current
    const overtaken = () => signInsRef.current !== signIns
    const pending = auth.verifyEmailCode(email.trim(), code.trim()).catch(thrownSignInFailure)
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), VERIFY_CODE_DEADLINE_MS) })
    const r = await Promise.race([pending, deadline])
    clearTimeout(timer)
    verifyingRef.current = false
    setBusy(false)
    const completed = (late: { isNewAccount?: boolean }) => {
      signInsRef.current += 1
      // is_new_account goes to PostHog only (3rd argument): the GA4 payload stays the same.
      trackEvent('auth_completed', { surface: 'account_modal', method: 'email_code' }, { is_new_account: late.isNewAccount })
      void nativeNotify(NotificationType.Success)
    }
    if (overtaken()) return
    if (!r) {
      trackEvent('auth_failed', { surface: 'account_modal', method: 'email_code', stage: 'verify_code', reason: 'timeout' })
      void nativeNotify(NotificationType.Error)
      setMsg(verifyCodeFailureMessage('timeout'))
      returnToCode()
      // The code may have been spent by this request: a success that comes late still signs in, without the
      // note above. A late refusal says nothing new.
      void pending.then((late) => {
        if (!late.ok || overtaken()) return
        completed(late)
        setMsg(null)
      })
      return
    }
    if (r.ok) completed(r)
    else {
      trackEvent('auth_failed', { surface: 'account_modal', method: 'email_code', stage: 'verify_code', reason: r.reason ?? 'other' })
      void nativeNotify(NotificationType.Error)
      setMsg(verifyCodeFailureMessage(r.reason, r.error))
      returnToCode()
    }
    // On success, onAuthStateChange swaps this modal to the signed-in view automatically.
  }

  const startSocialSignIn = async (provider: 'apple' | 'google') => {
    trackAuthMethod(provider)
    void nativeImpact(ImpactStyle.Light)
    setBusy(true); setSocialProvider(provider); setMsg(null)
    // On the website Apple and Google take the page, and this drawer's state goes with it: the
    // purchase of the step waits in the tab, and App opens its payment on the way back.
    if (checkoutStep) rememberCheckoutForOAuth(checkoutStep)
    else forgetCheckoutForOAuth()
    const base = provider === 'apple'
      ? L('Não consegui entrar com a Apple.', 'Couldn\'t sign in with Apple.', 'No pude entrar con Apple.')
      : L('Não consegui entrar com o Google.', 'Couldn\'t sign in with Google.', 'No pude entrar con Google.')
    try {
      const r = provider === 'apple' ? await auth.signInWithApple() : await auth.signInWithGoogle()
      if (!r.ok) {
        forgetCheckoutForOAuth()
        void nativeNotify(NotificationType.Error)
        setMsg(failureMessage(base, r.error))
      }
    } catch (e) {
      forgetCheckoutForOAuth()
      void nativeNotify(NotificationType.Error)
      setMsg(failureMessage(base, e))
    } finally {
      setBusy(false)
      setSocialProvider(null)
    }
  }

  // Every plan-key checkout (Patrono, gift, lifetime promo) runs through here.
  async function buyPlan(plan: CheckoutPlan, options: { recipient?: string; message?: string; start?: WooviCheckoutStartRequest } = {}) {
    if (!checkoutPlanAllowed(plan)) {
      setMsg(checkoutUnavailable())
      return
    }
    if (!auth.isRegistered) {
      setStep('email')
      return
    }
    const checkoutUserId = auth.userId
    const nativePatron = plan === 'native-patron-monthly' || plan === 'native-patron-annual'
    if (nativePatron && blockNativeOffline()) return
    setBusy(true)
    setMsg(null)
    const result = await startCheckout(plan, { ...options, payerStep: true })
    setBusy(false)
    // Asaas needs the payer's name and CPF/CNPJ for this card offer: ask for them here, then retry.
    if (!result.ok && result.code === PAYER_REQUIRED) {
      if (checkoutUserId && modalOpenRef.current && activeUserIdRef.current === checkoutUserId) {
        setPayerCheckout({ plan, userId: checkoutUserId })
      }
      return
    }
    if (!result.ok) {
      setMsg(result.error ?? L('Não consegui abrir o pagamento agora.', 'Couldn\'t open checkout right now.', 'No pude abrir el pago ahora.'))
      return
    }
    if (nativePatron) {
      setInfo(L(
        'Compra enviada à App Store. O Patrono aparece assim que a loja confirmar; se demorar, toque em Restaurar compras.',
        'Purchase sent to the App Store. Patron appears when the store confirms it; if delayed, tap Restore purchases.',
        'Compra enviada a App Store. Patrono aparece cuando la tienda la confirma; si tarda, toca Restaurar compras.',
      ))
      return
    }
    if (!result.inline || !checkoutUserId) return
    if (!modalOpenRef.current || activeUserIdRef.current !== checkoutUserId) return
    setInlineCheckout({
      plan: result.inline.plan as WooviPlan,
      attemptId: result.inline.attemptId,
      userId: checkoutUserId,
      recipient: result.inline.recipient,
      message: result.inline.message,
      ...(options.start ? { start: options.start, firstChargeAt: pixAutoFirstChargeForPlan(result.inline.plan, auth, Date.now()) } : {}),
    })
  }

  async function startPayment(intent: CheckoutIntent): Promise<boolean> {
    if (!checkoutIntentAllowed(intent)) {
      setMsg(checkoutUnavailable())
      return false
    }
    if (nativeBillingConfigured() && !nativePrices[intent.cycle]) return false
    void nativeImpact(ImpactStyle.Medium)
    if (nativeBillingConfigured() && blockNativeOffline()) return false
    setBusy(true); setMsg(null)
    const base = L('Não consegui abrir o pagamento agora.', 'Couldn\'t open checkout right now.', 'No pude abrir el pago ahora.')
    const checkoutUserId = auth.userId
    try {
      const appStorePurchase = nativeBillingConfigured()
      const orderStartedAt = Date.now()
      const r: CheckoutResult = appStorePurchase
        ? auth.userId
          ? await startNativeCheckout(intent.cycle, auth.userId)
          : { ok: false, error: 'not-signed-in' }
        : intent.trial
          ? await startMemberTrialCheckout(checkoutUserId, () => trialIntro.run((checks) => (
            startCheckout(checkoutPlanFor(intent.cycle, intent.method), { trial: true, ...checks })
          )))
          : await startCheckout(checkoutPlanFor(intent.cycle, intent.method))
      if (!r.ok && appStorePurchase && auth.userId && (r.code === NATIVE_ALREADY_SUBSCRIBED || r.code === NATIVE_ORDER_TIMEOUT)) {
        // The store order did not end: the store account already holds the plan (StoreKit says
        // "You're currently subscribed to this"), or the store gave no answer. Link what the store
        // holds; the membership may already be on this account.
        const timedOut = r.code === NATIVE_ORDER_TIMEOUT
        await syncNativePurchases(auth.userId).catch(() => {})
        let paid = await auth.refreshProfile()
        if (!paid) {
          await nativeValidationSettled()
          if (nativeValidationFailedSince(orderStartedAt)) {
            void nativeNotify(NotificationType.Warning)
            setMsg(storeValidationFailedMessage())
            return false
          }
          paid = await auth.refreshProfile()
        }
        if (paid) {
          void nativeNotify(NotificationType.Success)
          // Only a timed-out order may be a new purchase; an owned plan was bought before.
          if (timedOut) trackMembershipPurchasedOnce()
          setInfo(L('Assinatura ativada — sua membresia já está valendo.', 'Subscription active — your membership is ready.', 'Suscripción activa — tu membresía ya está lista.'))
          return true
        }
        void nativeNotify(NotificationType.Warning)
        setMsg(timedOut
          ? L('A loja não respondeu à compra. Se você já assina, toque em Restaurar compras; senão, tente de novo em instantes.',
              'The store did not answer the purchase. If you already subscribe, tap Restore purchases; otherwise try again in a moment.',
              'La tienda no respondió a la compra. Si ya estás suscrito, toca Restaurar compras; si no, inténtalo de nuevo en un momento.')
          : L('Esta conta da loja já tem este plano. Toque em Restaurar compras para vinculá-lo a esta conta do 38-0.',
              'This store account already has this plan. Tap Restore purchases to link it to this 38-0 account.',
              'Esta cuenta de tienda ya tiene este plan. Toca Restaurar compras para vincularlo a esta cuenta de 38-0.'))
        return false
      }
      // Back on the sheet before the trial checkout: nothing failed.
      if (r.code === CHECKOUT_LEFT) return false
      if (!r.ok) {
        void nativeNotify(NotificationType.Error)
        // A store subscription refusal already says where the plan changes (0184), and another try gets
        // the same answer: no "could not open" in front of it. An open card checkout says to wait, a
        // whole sentence too.
        // A refused trial says so in a sentence (startMemberTrialCheckout also told the offers): the plans still sell.
        setMsg((r.code === STORE_SUBSCRIPTION_ACTIVE || r.code === CARD_CHECKOUT_PENDING || isTrialRefusal(r.code)) && r.error ? r.error : failureMessage(base, r.error))
        return false
      }
      if (r.inline) {
        if (!checkoutUserId || !modalOpenRef.current || activeUserIdRef.current !== checkoutUserId) return false
        setInlineCheckout({
          plan: r.inline.plan as WooviPlan,
          attemptId: r.inline.attemptId,
          userId: checkoutUserId,
          recipient: r.inline.recipient,
          message: r.inline.message,
        })
        return true
      }
      if (appStorePurchase) {
        if (auth.userId) await syncNativePurchases(auth.userId).catch(() => {})
        const paid = auth.userId ? await auth.refreshProfile() : false
        if (!paid) await nativeValidationSettled()
        if (!paid && nativeValidationFailedSince(orderStartedAt)) {
          // The store charged, but our server refused to confirm the receipt: not a pending purchase.
          void nativeNotify(NotificationType.Warning)
          setMsg(storeValidationFailedMessage())
          return true
        }
        void nativeNotify(paid ? NotificationType.Success : NotificationType.Warning)
        if (paid) trackMembershipPurchasedOnce()
        setInfo(paid
          ? L('Assinatura ativada — sua membresia já está valendo.', 'Subscription active — your membership is ready.', 'Suscripción activa — tu membresía ya está lista.')
          : L('Compra enviada — a Apple/Google pode levar alguns segundos para confirmar. Se não atualizar, toque em Restaurar compras.',
              'Purchase submitted — Apple/Google may take a few seconds to confirm it. If it does not update, tap Restore purchases.',
              'Compra enviada — Apple/Google puede tardar unos segundos en confirmarla. Si no se actualiza, toca Restaurar compras.'))
      }
      return true
    } catch {
      void nativeNotify(NotificationType.Error)
      setMsg(base)
      return false
    } finally {
      setBusy(false)
    }
  }

  const manage = async (event: MouseEvent<HTMLButtonElement>) => {
    if (appStoreBilling && auth.provider !== 'apple' && auth.provider !== 'google') return
    // Domestic providers have no hosted portal — cancel happens in place, so confirm first.
    if (auth.provider === 'asaas' || auth.provider === 'abacatepay' || auth.provider === 'woovi') {
      await confirmedAction(event.currentTarget, {
        title: L('Cancelar sua assinatura de membro?', 'Cancel your membership?', '¿Cancelar tu membresía?'),
        text: L('Você segue membro até o fim do período pago.', 'You stay a member until the end of the paid period.', 'Sigues siendo miembro hasta el fin del período pagado.'),
        confirmLabel: L('Cancelar assinatura', 'Cancel subscription', 'Cancelar suscripción'),
        cancelLabel: L('Manter assinatura', 'Keep subscription', 'Mantener suscripción'),
        danger: true,
        surface: 'account_cancel',
      }, openManagement)
      return
    }
    await openManagement()
  }

  const openManagement = async () => {
    void nativeImpact(ImpactStyle.Light)
    if ((auth.provider === 'apple' || auth.provider === 'google') && blockNativeOffline()) return
    setBusy(true); setRunningAction('manage'); setMsg(null)
    const base = L('Não consegui abrir o gerenciamento agora.', 'Couldn\'t open management right now.', 'No pude abrir la gestión ahora.')
    try {
      const r = await manageSubscription(auth.provider)
      if (!r.ok) {
        void nativeNotify(NotificationType.Error)
        setMsg(failureMessage(base, r.error))
        return
      }
      if (r.canceled) {
        void nativeNotify(NotificationType.Success)
        await auth.refreshProfile()
        setInfo(L('Assinatura cancelada — você segue membro até o fim do período pago.', 'Subscription canceled — you stay a member until the end of the paid period.', 'Suscripción cancelada — sigues siendo miembro hasta el fin del período pagado.'))
      }
    } catch {
      void nativeNotify(NotificationType.Error)
      setMsg(base)
    } finally {
      setBusy(false); setRunningAction(null)
    }
  }

  const reactivate = async () => {
    if (appStoreBilling) return
    void nativeImpact(ImpactStyle.Light)
    setBusy(true); setRunningAction('reactivate'); setMsg(null)
    const base = L('Não consegui reativar agora.', 'Couldn\'t reactivate right now.', 'No pude reactivar ahora.')
    try {
      const r = await reactivateSubscription()
      if (!r.ok) {
        void nativeNotify(NotificationType.Error)
        setMsg(failureMessage(base, r.error))
        return
      }
      await auth.refreshProfile()
      void nativeNotify(NotificationType.Success)
      setInfo(L('Assinatura reativada! A renovação volta no fim do período atual.', 'Subscription reactivated! Renewals resume at the end of the current period.', '¡Suscripción reactivada! La renovación vuelve al final del período actual.'))
    } catch {
      void nativeNotify(NotificationType.Error)
      setMsg(base)
    } finally {
      setBusy(false); setRunningAction(null)
    }
  }

  const restorePurchases = async () => {
    void nativeImpact(ImpactStyle.Light)
    if (blockNativeOffline()) return
    setBusy(true); setRunningAction('restore'); setMsg(null)
    const restoreStartedAt = Date.now()
    let r: { ok: boolean; error?: string }
    let paid = false
    let unconfirmed = false
    try {
      r = await restoreNativePurchases(auth.userId)
      if (r.ok) {
        await syncNativePurchases(auth.userId).catch(() => {})
        paid = await auth.refreshProfile()
        // The store may hand back a purchase that our server then refuses to confirm: that is not an
        // account without a subscription, and the message must not say so.
        if (!paid) {
          await nativeValidationSettled()
          unconfirmed = nativeValidationFailedSince(restoreStartedAt)
          if (unconfirmed) paid = await auth.refreshProfile()
        }
      }
    } catch (e) {
      r = { ok: false, error: e instanceof Error ? e.message : undefined }
    } finally {
      setBusy(false); setRunningAction(null)
    }
    if (!r.ok) {
      void nativeNotify(NotificationType.Error)
      const base = L('Não consegui restaurar compras agora.', 'Couldn\'t restore purchases right now.', 'No pude restaurar compras ahora.')
      setMsg(failureMessage(base, r.error))
      return
    }
    void nativeNotify(paid ? NotificationType.Success : NotificationType.Warning)
    if (!paid && unconfirmed) {
      setMsg(storeValidationFailedMessage())
      return
    }
    setInfo(paid
      ? L('Compra restaurada — sua assinatura de membro está ativa.', 'Purchase restored — your membership is active.', 'Compra restaurada — tu membresía está activa.')
      : L('Nenhuma assinatura ativa encontrada nesta conta da loja.', 'No active subscription found for this store account.', 'No encontré una suscripción activa en esta cuenta de tienda.'))
  }

  const connectDiscord = async () => {
    void nativeImpact(ImpactStyle.Light)
    if (blockNativeOffline()) return
    trackEvent('discord_link_started', { surface: 'account_modal' })
    setBusy(true); setRunningAction('discord'); setMsg(null)
    const r = await startDiscordLink().finally(() => { setBusy(false); setRunningAction(null) })
    if (!r.ok) {
      void nativeNotify(NotificationType.Error)
      const base = L(
        'Não consegui abrir o Discord agora.',
        'Could not open Discord right now.',
        'No pude abrir Discord ahora.',
      )
      setMsg(failureMessage(base, r.error))
    }
  }

  const profileName = sanitizeDisplayName(profileNameInput).slice(0, 24)
  const currentProfileName = auth.displayName ?? ''
  // The rule of the profile-name function, so a refused nick shows before the save. The nick the
  // account already has is not judged: the filter is for a name being saved.
  const profileNameProfane = profileName.length >= 2 && (isProfaneDisplayName(profileName)
    || (profileName !== currentProfileName && isDisplayNameNotAllowed(profileNameInput, profileName)))
  const profileNameChangedAtMs = auth.displayNameChangedAt ? Date.parse(auth.displayNameChangedAt) : NaN
  const profileNameCooldownAt = profileNameNextAt ?? (!auth.paid && Number.isFinite(profileNameChangedAtMs)
    ? new Date(profileNameChangedAtMs + DISPLAY_NAME_COOLDOWN_MS).toISOString()
    : null)
  const profileNameMsLeft = profileNameCooldownAt ? Date.parse(profileNameCooldownAt) - Date.now() : 0
  const profileNameBlocked = !auth.paid && profileNameMsLeft > 0 && profileName !== currentProfileName
  const canSaveProfileName = profileName.length >= 2 && profileName !== currentProfileName && !profileNameBlocked && !profileNameProfane
  // A nick change that the server would refuse keeps "Salvar" off, so the player never thinks
  // that a refused nick was saved together with the club.
  const profileNameInvalid = profileName !== currentProfileName && !canSaveProfileName
  // The club changes only after the player picks a club from the list. A cleared field keeps the
  // stored club; "remover time" removes it.
  const favoriteClubChanged = !!clubDraft && clubDraft !== auth.favoriteClub
  const canSaveProfile = !busy && !profileNameInvalid && (canSaveProfileName || favoriteClubChanged)

  // One "Salvar" for the nick and the club. Each back end gets a call only when its field changed:
  // the nick goes to the profile-name function (profanity and cooldown rules), the club goes to
  // the set_favorite_club RPC.
  const saveProfile = async () => {
    if (!canSaveProfile) return
    const name = profileName
    const saveName = canSaveProfileName
    const clubId = favoriteClubChanged ? clubDraft : null
    setProfileNameInput(name)
    void nativeImpact(ImpactStyle.Light)
    setBusy(true); setSavingProfile(true); setMsg(null)
    const notes: string[] = []
    let failed = false
    if (saveName) {
      const r = await auth.updateDisplayName(name)
      setProfileNameNextAt(r.nextDisplayNameChangeAt ?? null)
      if (!r.ok) {
        failed = true
        notes.push(r.error === 'display-name-locked'
          ? L('A troca de nome está bloqueada para esta conta.', 'Name changes are blocked for this account.', 'El cambio de nombre está bloqueado para esta cuenta.')
          : r.error === 'display-name-cooldown'
            ? L('Ainda não liberou trocar o nick.', 'Nickname change is not available yet.', 'Todavía no puedes cambiar el nick.')
            : r.error === 'display-name-taken'
              ? L('Esse nick já está em uso.', 'That nickname is already taken.', 'Ese nick ya está en uso.')
              : isNameNotAllowedError(r.error)
                ? nameNotAllowedMessage()
                : L('Não consegui trocar o nick agora.', 'Could not change the nickname right now.', 'No pude cambiar el nick ahora.'))
      } else {
        notes.push(L('Nick atualizado.', 'Nickname updated.', 'Nick actualizado.'))
      }
    }
    if (clubId) {
      const r = await auth.setFavoriteClub(clubId)
      const clubName = clubById(clubId)?.name ?? clubId
      if (!r.ok) {
        failed = true
        notes.push(L('Não deu para salvar o time agora.', 'Could not save the club right now.', 'No se pudo guardar el equipo ahora.'))
      } else {
        notes.push(L(`Time salvo: ${clubName}.`, `Club saved: ${clubName}.`, `Equipo guardado: ${clubName}.`))
      }
    }
    setBusy(false); setSavingProfile(false)
    void nativeNotify(failed ? NotificationType.Error : NotificationType.Success)
    setNotice({ text: notes.join(' '), tone: failed ? 'error' : 'info' })
  }

  const removeFavoriteClub = async () => {
    if (busy) return
    setBusy(true); setMsg(null)
    const r = await auth.setFavoriteClub(null)
    setBusy(false)
    if (!r.ok) {
      setMsg(L('Não deu para salvar o time agora.', 'Could not save the club right now.', 'No se pudo guardar el equipo ahora.'))
      return
    }
    setClubDraft(null)
    setInfo(L('Time removido.', 'Club removed.', 'Equipo eliminado.'))
  }

  // Offline is told before the question, and again after the yes (removeAccount): the connection
  // can drop while the sheet is open.
  const deleteAccount = (event: MouseEvent<HTMLButtonElement>) => {
    if (blockNativeOffline()) return
    void confirmedAction(event.currentTarget, {
      ...accountDeletionQuestion(auth),
      confirmLabel: L('Apagar conta', 'Delete account', 'Borrar cuenta'),
      danger: true,
      surface: 'account_delete',
    }, removeAccount)
  }

  const removeAccount = async (account: string | null) => {
    void nativeImpact(ImpactStyle.Medium)
    if (blockNativeOffline()) return
    setBusy(true); setMsg(null)
    const r = await auth.deleteAccount(account)
    setBusy(false)
    if (!r.ok) {
      void nativeNotify(NotificationType.Error)
      setMsg(accountDeletionFailure(r.error))
    } else {
      trackEvent('account_deleted', { surface: 'account_modal' })
      void nativeNotify(NotificationType.Success)
      close()
    }
  }

  const resetEmail = () => { setStep('email'); setCode(''); setMsg(null) }
  const signOut = async () => {
    trackEvent('account_signed_out', { surface: 'account_modal' })
    await auth.signOut()
  }
  const close = () => {
    modalOpenRef.current = false
    forgetCheckoutForOAuth()
    setLegalPage(null); setPendingCheckout(null); setPendingPlan(null); setGiftOpen(false); setInlineCheckout(null); setPayerCheckout(null); resetEmail(); onClose()
  }
  // Back on the sheet before a trial checkout leaves the drawer too: it only opened for that
  // purchase, and the visitor returns to the button they tapped.
  const leaveTrialIntro = () => {
    trialIntro.leave()
    close()
  }
  // Escape, the backdrop, the drag handle and the Android back button close the legal document
  // first. The next request closes the drawer.
  const requestClose = () => {
    if (legalPage) {
      setLegalPage(null)
      return
    }
    close()
  }
  const completeWooviPayment = async (checkout: ActiveWooviCheckout) => {
    if (!modalOpenRef.current || activeUserIdRef.current !== checkout.userId) return
    const paid = await auth.refreshProfile()
    if (!modalOpenRef.current || activeUserIdRef.current !== checkout.userId) return
    // `startCheckout` remembers every purchase it opens. The offered PIX Automático skipped it, so a
    // first charge made on approval is remembered here, when it is confirmed.
    if (checkout.offered) rememberPendingMembershipPurchase({ provider: 'woovi', cycle: 'monthly', method: 'pix-recurring', product: 'membership' })
    trackMembershipPurchasedOnce()
    void nativeNotify(paid ? NotificationType.Success : NotificationType.Warning)
  }
  // The paid screen of a one-off PIX offered PIX Automático: its checkout takes the place of that
  // screen, under a new attempt. Nothing is remembered as a purchase here: the payment of the PIX
  // that was just paid may still be on its way to the analytics.
  const openAutoRenewal = (checkout: ActiveWooviCheckout, request: PixAutoRenewRequest) => {
    setInlineCheckout({
      plan: request.plan,
      attemptId: crypto.randomUUID(),
      userId: checkout.userId,
      start: request.start,
      firstChargeAt: request.firstChargeAt,
      offered: true,
    })
  }
  // The bank approved a PIX Automático that starts later. Nothing was paid: the account is read again
  // (it renews now) and no purchase is counted.
  const completeWooviAuthorization = async (checkout: ActiveWooviCheckout) => {
    if (!modalOpenRef.current || activeUserIdRef.current !== checkout.userId) return
    clearPendingMembershipPurchase()
    await auth.refreshProfile()
  }
  // The card checkout of the same Black Friday offer canceled this PIX. That card may already be paid
  // in the other tab, so the account is read again; then the offers, with the drawer closed (on a
  // phone it covers the page).
  const backToOffers = (checkout: ActiveWooviCheckout) => {
    void auth.refreshProfile()
    if (!onBlackFridayOffers) {
      setInlineCheckout(null)
      return
    }
    onBlackFridayOffers(blackFridayOfferForPlan(checkout.plan))
  }
  const openLegalDoc = (e: MouseEvent<HTMLAnchorElement>, href: string, title: string) => {
    if (!isNativeExperience()) return
    e.preventDefault()
    setLegalPage({ href, title, opener: e.currentTarget })
  }
  // Every membership button of the drawer goes through App. A surface asks App for the in-place
  // member offer and names the button for the admin dashboard. `page` asks for the membership page.
  // `priced` is a button that prints the one member price: the picker opens on the plan of that price.
  const seeBenefits = (surface: string, target: 'offer' | 'page' = 'offer', priced = false) => {
    trackEvent('membership_cta_clicked', { surface, action: 'see_benefits' })
    const to = target === 'page' ? undefined : surface
    if (priced) onSeeBenefits?.(to, memberCallPromise(memberCallPrice))
    else if (to) onSeeBenefits?.(to)
    else onSeeBenefits?.()
  }
  // The Patrono block of a member's plan card sells nothing and prints no price: it opens the plans
  // page, where a `patron_` surface lands on the Patrono section, the one place that sells the tier.
  const seePatron = () => {
    trackEvent('membership_cta_clicked', { surface: PATRON_ACCOUNT_DRAWER_SURFACE, action: 'see_patron' })
    onSeeBenefits?.(PATRON_ACCOUNT_DRAWER_SURFACE)
  }
  const openPlayerPage = () => {
    // The player page changes frames and medals. The next drawer reads the card again.
    forgetAccountPlayerSnapshots()
    close()
    onPlayerProfile?.()
  }
  const openCareerStats = () => {
    close()
    onCareerStats?.()
  }
  // The notice sells nothing: it leads to the Patrono card of the plans page, the one place that
  // renews a Patrono. It names its own action, so it does not go through `seeBenefits`.
  const seePatronRenewal = (daysLeft: number) => {
    trackEvent('membership_cta_clicked', { surface: PATRON_ENDING_SURFACE, action: 'see_patron', days_left: daysLeft })
    onSeeBenefits?.(PATRON_ENDING_SURFACE)
  }
  const renewWithPix = () => {
    trackEvent('membership_cta_clicked', { surface: 'renewal_notice' })
    void startPayment({ method: 'pix', cycle: 'monthly' })
  }

  const canUseAnnual = annualBillingAvailable()
  const billingAvailable = billingConfigured() && (!appStoreBilling || nativeBillingConfigured())
  const nativePeriod = pricePeriodLabel
  // The native app shows only the store prices, and never a web price. The website shows the card
  // prices and the PIX price.
  const storePriceLabel = (cycle: BillingCycle) => nativePrices[cycle] ? `${nativePrices[cycle]}${nativePeriod(cycle)}` : null
  const monthlyPrice = appStoreBilling ? storePriceLabel('monthly') : priceLabel('monthly')
  // The website prints the one price of the membership (the plan the picker opens on, or the Black
  // Friday year) and no second price next to it: the picker lists the other plans. The store apps
  // have no such price (`memberCallPrice` is null there) and keep the store one.
  const webPrice = appStoreBilling ? monthlyPrice : memberCallPrice?.label ?? monthlyPrice
  const annualPrice = !canUseAnnual || !appStoreBilling ? null : storePriceLabel('annual')
  const hasPix = !appStoreBilling && (pixAvailable() || wooviPixAvailable())
  // The plan the player picked (the yearly one of the offer) leads the store line, with its own
  // price; the other plan is the "or". Without a pick, the monthly price leads as before.
  const annualFirst = !!annualPrice && (pendingCheckout ?? initialCheckoutIntent)?.cycle === 'annual'
  const ctaStorePrice = annualFirst ? annualPrice : monthlyPrice
  const otherStorePrice = annualFirst ? monthlyPrice : annualPrice
  const offerLine = otherStorePrice ? L(`ou ${otherStorePrice}`, `or ${otherStorePrice}`, `o ${otherStorePrice}`) : null
  const termsHref = L('/termos.html', '/terms.html', '/terms.html')
  const privacyHref = L('/privacidade.html', '/privacy-policy.html', '/privacy-policy.html')
  const captchaBridgeSrc = captchaBridge && turnstileSiteKey
    ? captchaBridgeUrl({
        sitekey: turnstileSiteKey,
        theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
        parent: window.location.origin,
      })
    : null
  const nativeExternalProvider = appStoreBilling && !!auth.provider && auth.provider !== 'apple' && auth.provider !== 'google'
  const nativeMemberProvider = auth.provider === 'apple' || auth.provider === 'google'
  // On the website, an App Store or Google Play subscription that may still charge gets no website
  // plan of its own (no PIX renewal, no Patrono): the store would keep charging next to it, and the
  // checkouts refuse it (0184). The provider can name an older website rail, so this reads the store.
  const storeRenewsOnWeb = !appStoreBilling && auth.storeSubscriptionRenews === true
  // A running free trial (docs/member-trial.md) is not a plan that expires: its first charge is the
  // renewal, and its line says when. A cancelled one ends like any plan that does not renew, but the
  // server removed its subscription: there is nothing to reactivate.
  const trialRunning = trialRuns(memberTrial.phase)
  const trialRemoved = trialRunning || memberTrial.phase === 'canceled'
  const renewalDays = !appStoreBilling && auth.paid && !auth.subscriptionActive && !nativeMemberProvider && !storeRenewsOnWeb && !trialRunning
    ? nearExpiryDays(auth.paidUntil)
    : null
  // A Patrono period that no rail renews (`patronNoticeEnd`), inside the same days before its end.
  const patronEnd = patronNoticeEnd(auth)
  const patronEndDays = nearExpiryDays(patronEnd)
  // A Patrono that the App Store sold is renewed there, and the drawer has no button for that: the
  // notice then says where. Only for that period: a Patrono paid by PIX or by card, or a prize, reads
  // the usual text also on an account whose Member plan is a store subscription.
  const patronStoreManaged = patronEndsInStore(patronEnd, auth.storePatronUntil)
  // The button needs a Patrono card to land on: the gate of the Patrono section of the plans page
  // (`patronOn` of Benefits for a Patrono). The App Store sells Patrono and Google Play does not; the
  // website sells it by PIX or by card, and not to an account whose store subscription still renews.
  const patronRenewalReachable = patronEndDays !== null && !!onSeeBenefits && billingAvailable && (appStoreBilling
    ? nativePatronBillingConfigured()
    : !storeRenewsOnWeb && (wooviPixAvailable() || patronCardAvailable()))
  const emailIntent = pendingCheckout ?? initialCheckoutIntent
  const checkoutEmailIntent = !auth.isRegistered && emailIntent && checkoutIntentAllowed(emailIntent) ? emailIntent : null
  // The purchase that waits for this sign-in: an offer intent, or a plan the membership page picked.
  const waitingCheckout = !auth.isRegistered
    ? waitingCheckoutOf(pendingCheckout ?? initialCheckoutIntent, pendingPlan ?? initialCheckoutPlan)
    : null
  // The website shows that sign-in as a step of the purchase: the plan and its price, the sign-in
  // buttons first, no way out to the plans page. The apps keep their sign-in (the store sells there).
  const checkoutStep = webRailHidden() ? null : waitingCheckout
  const checkoutTitle = checkoutStep ? checkoutStepTitle(checkoutStep) : null
  // A store checkout from the membership offer waits for the store price. The drawer shows the
  // price status and its retry while it waits.
  const pendingStoreCheckout = appStoreBilling && !!pendingCheckout && !nativePrices[pendingCheckout.cycle]
  const discordReturnNotice: Notice | null = discordReturn
    ? discordReturn.status === 'linked'
      ? {
          tone: 'info',
          text: L(
            'Discord conectado. Se você já entrou no servidor, o cargo de membro aparece em instantes.',
            'Discord connected. If you already joined the server, the member role appears shortly.',
            'Discord conectado. Si ya entraste al servidor, el rol de miembro aparece en breve.',
          ),
        }
      : {
          tone: 'error',
          text: `${L(
            'Não consegui conectar o Discord.',
            'Could not connect Discord.',
            'No pude conectar Discord.',
          )}${discordReturn.reason ? ` (${discordReturn.reason})` : ''}`,
        }
    : null
  // Patrono and gifts run on the Brazilian PIX rails and never appear inside the native app.
  const tierExtrasOn = !appStoreBilling && wooviPixAvailable()

  const statusNotice = notice ?? discordReturnNotice
  const statusLine = statusNotice
    ? <p className="account-msg" role="status" aria-live="polite" data-tone={statusNotice.tone}>{statusNotice.text}</p>
    : null
  const legalLinks = (
    <p className="account-terms account-auth-terms">
      {L('Ao continuar, você concorda com os ', 'By continuing, you agree to the ', 'Al continuar, aceptas los ')}
      <a href={termsHref} onClick={(e) => openLegalDoc(e, termsHref, L('Termos de Uso', 'Terms of Use', 'Términos de Uso'))}>{L('Termos', 'Terms', 'Términos')}</a>
      {L(' e reconhece a ', ' and acknowledge the ', ' y reconoces la ')}
      <a href={privacyHref} onClick={(e) => openLegalDoc(e, privacyHref, L('Política de Privacidade', 'Privacy Policy', 'Política de Privacidad'))}>{L('Privacidade', 'Privacy Policy', 'Privacidad')}</a>.
    </p>
  )

  // ─── signed out: sign in, then the email code ───
  const socialButton = (provider: 'apple' | 'google') => (
    <button
      key={provider}
      type="button"
      className={`btn account-social account-social-${provider}`}
      disabled={busy}
      onClick={() => void startSocialSignIn(provider)}
    >
      {socialProvider === provider
        ? L('Entrando…', 'Signing in…', 'Entrando…')
        : provider === 'apple'
          ? L('Entrar com Apple', 'Sign in with Apple', 'Entrar con Apple')
          : L('Entrar com Google', 'Sign in with Google', 'Entrar con Google')}
    </button>
  )
  const renderSignIn = () => (
    <>
      {checkoutStep && checkoutTitle ? (
        <div className="account-signin-hero is-checkout">
          <p className="account-signin-title">
            {checkoutTitle.lead}
            <span>{checkoutTitle.accent}</span>
          </p>
          <p className="account-renew account-checkout-summary">
            <strong>{waitingCheckoutLabel(checkoutStep)}</strong>
            {step === 'email' && (
              <span>
                {L('Entre na conta e o pagamento abre em seguida.',
                   'Sign in and the payment opens next.',
                   'Entra en tu cuenta y el pago se abre enseguida.')}
              </span>
            )}
          </p>
        </div>
      ) : (
        <>
          {checkoutEmailIntent && (
            <p className="account-renew account-checkout-summary">
              <strong>{checkoutIntentLabel(checkoutEmailIntent, appStoreBilling ? storePriceLabel(checkoutEmailIntent.cycle) : null)}</strong>
            </p>
          )}
          <div className="account-signin-hero">
            <p className="account-signin-title">
              {L('Seus troféus em ', 'Your trophies on ', 'Tus trofeos en ')}
              <span>{L('qualquer aparelho.', 'any device.', 'cualquier dispositivo.')}</span>
            </p>
            {step === 'email' && checkoutEmailIntent && (
              <p className="account-lead">
                {L('Falta só o teu e-mail. A gente manda um código — sem senha, sem enrolação — e você vai direto pro pagamento.',
                   'All we need is your email. We’ll send a code — no password, no hassle — and you’ll go straight to payment.',
                   'Solo falta tu correo. Te mandamos un código — sin contraseña, sin vueltas — y vas directo al pago.')}
              </p>
            )}
          </div>
        </>
      )}
      {step === 'email' ? (
        <>
          {/* The sign-in buttons come first: on a phone they fit the first screen, with the e-mail field. */}
          <div className="account-socials">
            {(webRailHidden() ? ['apple', 'google'] as const : ['google', 'apple'] as const).map(socialButton)}
          </div>
          <div className="account-or">{L('ou por e-mail', 'or with email', 'o con correo')}</div>
          <div className="account-email">
            <div className="account-email-row">
              <label className="account-email-field">
                <span className="account-visually-hidden">{L('E-mail', 'Email', 'Correo')}</span>
                <input
                  ref={emailInputRef}
                  type="email" inputMode="email" autoComplete="email"
                  placeholder={L('seu@email.com', 'you@email.com', 'tu@email.com')}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void sendCode() }}
                />
              </label>
              <button
                ref={sendButtonRef}
                type="button"
                className="account-send"
                disabled={busy || !email.trim() || (captchaRequired && !captchaToken)}
                onClick={sendCode}
              >
                {busy && !socialProvider ? L('Enviando…', 'Sending…', 'Enviando…') : L('Enviar código', 'Send code', 'Enviar código')}
              </button>
            </div>
            {captchaRequired && !captchaBridge && <div ref={captchaRef} className="account-captcha" />}
            {captchaBridgeSrc && (
              <iframe
                key={captchaBridgeAttempt}
                ref={captchaBridgeRef}
                className="account-captcha account-captcha-bridge"
                src={captchaBridgeSrc}
                title={L('Verificação anti-robô', 'Anti-robot check', 'Verificación anti-robot')}
                data-state={captchaBridgeReady ? 'ready' : 'loading'}
                hidden={captchaBridgeTimedOut}
              />
            )}
            {captchaBridgeSrc && captchaBridgeTimedOut && (
              <div className="account-captcha-notice" role="status">
                <p>
                  {L('A verificação anti-robô não carregou. Tente de novo ou entre com Apple ou Google.',
                    'The anti-robot check did not load. Try again, or sign in with Apple or Google.',
                    'La verificación anti-robot no cargó. Inténtalo de nuevo o entra con Apple o Google.')}
                </p>
                <button type="button" className="btn mini ghost" onClick={retryCaptchaBridge}>
                  {L('Tentar de novo', 'Try again', 'Intentar de nuevo')}
                </button>
              </div>
            )}
            <p className="account-email-hint">
              {L('A gente manda um código de 6 dígitos. Sem senha.', 'We send a 6-digit code. No password.', 'Te mandamos un código de 6 dígitos. Sin contraseña.')}
            </p>
            {statusLine}
          </div>
          {referralPrefilled || referralAsked ? (
            <ReferralCodeEntry autoFocus={referralAsked} />
          ) : (
            <button type="button" className="link-btn account-referral-toggle" onClick={() => setReferralAsked(true)}>
              {L('Tem código de influencer?', 'Have an influencer code?', '¿Tienes un código de influencer?')}
            </button>
          )}
          {/* What the free account gives sits under the buttons. The purchase step has none of it. */}
          {!checkoutStep && (
            <>
              {!checkoutEmailIntent && (
                <p className="account-lead">
                  {L('A conta é grátis. Ela guarda sua sala de troféus e libera o multiplayer, o ranking e as ligas.',
                     'The account is free. It keeps your trophy room and unlocks multiplayer, the ranking and leagues.',
                     'La cuenta es gratis. Guarda tu sala de trofeos y libera el multijugador, el ranking y las ligas.')}
                </p>
              )}
              <ol className="account-reasons">
                <li>{L('Sala de troféus salva no celular e no PC', 'Trophy room saved on phone and computer', 'Sala de trofeos guardada en el celular y en la PC')}</li>
                <li>{L('Multiplayer, Arena e ligas com os amigos', 'Multiplayer, Arena and leagues with friends', 'Multijugador, Arena y ligas con los amigos')}</li>
                <li>{L('Seu nome no ranking do Desafio do Dia', 'Your name on the Daily Challenge ranking', 'Tu nombre en el ranking del Desafío del Día')}</li>
              </ol>
            </>
          )}
        </>
      ) : (
        <div className="account-code-step">
          <p className="account-lead">
            {L('Mandamos um código pra ', 'We sent a code to ', 'Enviamos un código a ')}
            <strong>{email}</strong>{L('. Cola ele aqui:', '. Paste it here:', '. Pégalo aquí:')}
          </p>
          <label className="account-field">
            <span>{L('Código', 'Code', 'Código')}</span>
            <input
              ref={codeInputRef}
              className="account-code"
              inputMode="numeric" autoComplete="one-time-code" maxLength={10}
              placeholder={L('código', 'code', 'código')}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => { if (e.key === 'Enter') void verify() }}
              autoFocus
            />
          </label>
          <button ref={confirmButtonRef} type="button" className="account-confirm" disabled={busy || code.trim().length < 6} onClick={verify}>
            {busy ? L('Conferindo…', 'Checking…', 'Verificando…') : L('Confirmar', 'Confirm', 'Confirmar')}
          </button>
          {statusLine}
          <button type="button" className="link-btn account-back" onClick={resetEmail}>
            {L('← usar outro e-mail', '← use another email', '← usar otro correo')}
          </button>
        </div>
      )}
      {legalLinks}
    </>
  )

  // ─── signed in: the player card ───
  const snapshot = playerSnapshot?.key === playerSnapshotKey ? playerSnapshot.value : null
  const playerProfile = snapshot?.profile ?? null
  // The same key and classes as the room seat: the server resolves the equipped frame, and
  // multiplayerPlayerFrameKey applies the member and Patrono rules. The card shows a frame only
  // after the read.
  const frameTuning = {
    isMember: playerProfile ? playerProfile.isMember : auth.paid,
    isPatron: playerProfile ? playerProfile.isPatron : auth.patron,
  }
  const frameKey = playerProfile
    ? multiplayerPlayerFrameKey({
        is_member: frameTuning.isMember,
        is_patron: frameTuning.isPatron,
        equipped_frame_key: playerProfile?.equippedFrameKey ?? null,
      })
    : null
  const displayedMedalKey = playerProfile?.equippedMedalKey ?? null
  const displayName = auth.displayName?.trim() || suggestedAccountName(auth.email) || L('Jogador', 'Player', 'Jugador')
  const statValue = (value: string | null) => snapshot ? value ?? '—' : '…'
  const stats = [
    {
      id: 'series',
      label: multiplayerSeriesWord(),
      value: statValue(snapshot?.series ? accountSeriesValue(snapshot.series) : null),
    },
    {
      id: 'passport',
      label: L('Passaporte', 'Passport', 'Pasaporte'),
      // A season that counts miles shows the level; a season of the stamps keeps the stamps.
      value: statValue(snapshot?.passLevel != null
        ? passLevelLabel(snapshot.passLevel)
        : snapshot?.passport ? `${snapshot.passport.stamps}/${snapshot.passport.total}` : null),
    },
    {
      id: 'titles',
      label: L('Títulos', 'Titles', 'Títulos'),
      value: statValue(snapshot && snapshot.titles !== null ? String(snapshot.titles) : null),
    },
  ]
  const renderPlayerCard = () => (
    <section className="account-player" aria-label={L('Seu jogador', 'Your player', 'Tu jugador')}>
      <div className={`account-player-frame player-actions-profile-frame ${playerFrameClasses(frameKey, frameTuning)}`.trim()}>
        <div className="account-player-card">
          <div className="account-player-id">
            <span className="account-player-avatar" aria-hidden="true">{displayName.charAt(0).toUpperCase()}</span>
            <div className="account-player-names">
              <strong className="account-player-name">{displayName}</strong>
              {auth.email && <span className="account-player-email">{auth.email}</span>}
            </div>
            <span className={`account-tier-chip is-${tier}`}>{tierChipLabel(tier)}</span>
          </div>
          <dl
            className="account-player-stats"
            aria-label={L('Temporada atual', 'Current season', 'Temporada actual')}
            aria-busy={snapshot ? undefined : true}
          >
            {stats.map((stat) => (
              <div key={stat.id} className={`account-player-stat is-${stat.id}`} data-series={stat.id === 'series' ? snapshot?.series?.series : undefined}>
                <dt>{stat.label}</dt>
                <dd>{stat.value}</dd>
              </div>
            ))}
          </dl>
          {onPlayerProfile && (
            <button type="button" className="account-player-frames" onClick={openPlayerPage}>
              <span>{L('Molduras e medalhas', 'Frames and medals', 'Marcos y medallas')}</span>
              <span className="account-player-frame-name">
                {snapshot ? frameKey ? multiplayerFrameLabel(frameKey) : L('sem moldura', 'no frame', 'sin marco') : ''}
                <span aria-hidden="true"> →</span>
              </span>
            </button>
          )}
        </div>
      </div>
      {frameKey && <PlayerFrameIcon frameKey={frameKey} medalKey={displayedMedalKey} />}
    </section>
  )

  // ─── signed in: nick and club, one "Salvar" ───
  const nickNote = profileNameProfane
    ? profileNameProfanityError()
    : auth.paid
      ? L('Membro muda de nick à vontade.', 'Members change their nickname anytime.', 'Los miembros cambian el nick cuando quieran.')
      : profileNameMsLeft > 0
        ? L(`Grátis: 1 troca de nick a cada ${DISPLAY_NAME_COOLDOWN_DAYS} dias. Próxima troca em ${fmtWait(profileNameMsLeft)}.`,
            `Free: 1 nickname change every ${DISPLAY_NAME_COOLDOWN_DAYS} days. Next change in ${fmtWait(profileNameMsLeft)}.`,
            `Gratis: 1 cambio de nick cada ${DISPLAY_NAME_COOLDOWN_DAYS} días. Próximo cambio en ${fmtWait(profileNameMsLeft)}.`)
        : L(`Grátis: 1 troca de nick a cada ${DISPLAY_NAME_COOLDOWN_DAYS} dias. Você pode trocar agora.`,
            `Free: 1 nickname change every ${DISPLAY_NAME_COOLDOWN_DAYS} days. You can change it now.`,
            `Gratis: 1 cambio de nick cada ${DISPLAY_NAME_COOLDOWN_DAYS} días. Puedes cambiarlo ahora.`)
  const renderProfile = () => onPlayerProfile ? (
    <section className="account-profile"><button className="btn" onClick={() => { onClose(); onPlayerProfile() }}>{L('Perfil e customização', 'Profile and customization', 'Perfil y personalización')}</button></section>
  ) : (
    <section className="account-profile" aria-labelledby="account-profile-title">
      <h5 id="account-profile-title" className="account-section-title">{L('Perfil', 'Profile', 'Perfil')}</h5>
      <div className="account-profile-fields">
        <label className="account-field">
          <span>{L('Nick', 'Nickname', 'Nick')}</span>
          <input
            value={profileNameInput}
            maxLength={24}
            placeholder={L('seu nick', 'your nickname', 'tu nick')}
            aria-invalid={profileNameProfane ? 'true' : undefined}
            aria-describedby="account-nick-note"
            onChange={(e) => setProfileNameInput(e.target.value)}
            onBlur={() => setProfileNameInput(profileName)}
            onKeyDown={(e) => { if (e.key === 'Enter' && canSaveProfile) void saveProfile() }}
          />
        </label>
        <div className="account-club">
          {/* key: a new stored club resets the picker text. */}
          <ClubPicker
            key={auth.favoriteClub ?? 'none'}
            value={clubDraft}
            onChange={setClubDraft}
            label={L('Time do coração', 'Favorite club', 'Equipo del corazón')}
            disabled={busy}
            onSubmit={() => { if (canSaveProfile) void saveProfile() }}
          />
          {auth.favoriteClub && (
            <button type="button" className="link-btn account-club-remove" disabled={busy} onClick={() => void removeFavoriteClub()}>
              {L('remover time', 'remove club', 'quitar equipo')}
            </button>
          )}
        </div>
      </div>
      <div className="account-profile-foot">
        <p id="account-nick-note" className="account-nick-note" data-tone={profileNameProfane ? 'error' : undefined}>{nickNote}</p>
        <button type="button" className="account-profile-save" disabled={!canSaveProfile} onClick={() => void saveProfile()}>
          {savingProfile ? L('Salvando…', 'Saving…', 'Guardando…') : L('Salvar', 'Save', 'Guardar')}
        </button>
      </div>
    </section>
  )

  // ─── signed in: the membership ───
  const domesticOneOff = (auth.provider === 'abacatepay' || auth.provider === 'woovi') && !auth.subscriptionActive
  // The first-party page ("Minha assinatura") shows every rail, so every member gets "Gerenciar".
  // A free account keeps the old rule: a link only while a provider has something to manage. The
  // native app never links a web payment.
  const manageAction: ReactNode = nativeExternalProvider
    ? null
    : auth.provider === 'asaas' && auth.subscriptionReactivatable === true && !trialRemoved
      // Cancel PAUSED the Asaas subscription (card kept), so reactivating is one click —
      // no re-checkout, charges resume at the current paid_until. Only a paused subscription of an
      // account no other recurring rail charges (src/profileBilling.ts): a card -> PIX Automático
      // switch also leaves asaas_canceled, on a subscription that no longer exists.
      ? (
        <button type="button" className="link-btn account-plan-link" disabled={busy} onClick={reactivate}>
          {runningAction === 'reactivate' ? L('Reativando…', 'Reactivating…', 'Reactivando…') : L('Reativar assinatura', 'Reactivate subscription', 'Reactivar suscripción')}
        </button>
      )
      : onManageSubscription && (auth.paid || (!!auth.provider && !domesticOneOff))
        // The first-party page owns the provider call now, so cancelling always passes
        // through the alternatives step before it reaches Stripe/Asaas/Woovi.
        ? (
          <button
            type="button"
            className="link-btn account-plan-link account-manage"
            aria-label={L('Gerenciar assinatura', 'Manage subscription', 'Gestionar suscripción')}
            onClick={onManageSubscription}
          >
            {L('Gerenciar', 'Manage', 'Gestionar')}<span aria-hidden="true">{'\u00a0→'}</span>
          </button>
        )
        : !auth.provider || domesticOneOff || onManageSubscription
          ? null
          : (
            <button type="button" className="link-btn account-plan-link" disabled={busy} onClick={manage}>
              {runningAction === 'manage'
                ? L('Abrindo…', 'Opening…', 'Abriendo…')
                : auth.provider === 'asaas' || auth.provider === 'abacatepay' || auth.provider === 'woovi'
                  ? L('Cancelar assinatura', 'Cancel subscription', 'Cancelar suscripción')
                  : L('Gerenciar / cancelar assinatura', 'Manage / cancel subscription', 'Gestionar / cancelar suscripción')}
            </button>
          )
  const restoreAction = nativeBillingConfigured() ? (
    <button type="button" className="link-btn account-plan-link" disabled={busy} onClick={restorePurchases}>
      {runningAction === 'restore' ? L('Restaurando…', 'Restoring…', 'Restaurando…') : L('Restaurar compras', 'Restore purchases', 'Restaurar compras')}
    </button>
  ) : null
  const providerNotes = (
    <>
      {nativeExternalProvider && (
        <p className="account-plan-note">
          {L('Membresia já vinculada a esta conta. Novas compras no app usam Apple/Google.',
             'Membership is already linked to this account. New in-app purchases use Apple/Google.',
             'Membresía ya vinculada a esta cuenta. Nuevas compras en la app usan Apple/Google.')}
        </p>
      )}
      {appStoreBilling && nativeMemberProvider && auth.subscriptionActive && (
        <p className="account-plan-note">
          {L('Cancele a assinatura da loja antes de apagar a conta se quiser parar próximas cobranças.',
             'Cancel the store subscription before deleting the account if you want future billing to stop.',
             'Cancela la suscripción de la tienda antes de borrar la cuenta si quieres parar próximos cobros.')}
        </p>
      )}
      {storeRenewsOnWeb && <p className="account-plan-note">{storeSubscriptionCopy()}</p>}
    </>
  )
  const planStatus = accountPlanStatus(auth)
  // A Patrono also holds every member perk. The Patrono extras follow the member list.
  const perks = [
    ...memberPerks().map((perk) => ({ ...perk, patron: false })),
    ...(auth.patron ? patronPerks().filter((perk) => perk.id !== 'all-member').map((perk) => ({ ...perk, patron: true })) : []),
  ]
  const renderPaidPlan = () => (
    <section className={`account-plan is-${tier}`} aria-labelledby="account-plan-title">
      <div className="account-plan-head">
        <h5 id="account-plan-title">{planStatus.title}</h5>
        {planStatus.state && (
          <span className="account-plan-state">
            {planStatus.state.slice(0, planStatus.state.length - planStatus.stateDate.join(' ').length)}
            {planStatus.stateDate.flatMap((piece, index) => [
              index > 0 ? ' ' : null,
              <span key={index} className="account-plan-date">{piece}</span>,
            ])}
          </span>
        )}
      </div>
      {planStatus.detail && <p className="account-plan-detail">{planStatus.detail}</p>}
      {trialRunning && memberTrial.status && (
        <MemberTrialPlanLine status={memberTrial.status} webBilling={!webRailHidden()} onManage={nativeExternalProvider ? undefined : onManageSubscription} />
      )}
      {patronEndDays !== null && (
        <RenewalNotice
          plan="patron"
          days={patronEndDays}
          notice="patron-ending"
          detail={patronStoreManaged ? storeRenewalCopy() : L(
            'Renova pra continuar com escudo, estádio, entrada na sala e molduras 💠',
            'Renew to keep your crest, stadium, room entrance and frames 💠',
            'Renueva para seguir con escudo, estadio, entrada a la sala y marcos 💠',
          )}
        >
          {patronRenewalReachable && (
            <button type="button" className="account-plan-button" onClick={() => seePatronRenewal(patronEndDays)}>
              {L('Ver como renovar →', 'See how to renew →', 'Ver cómo renovar →')}
            </button>
          )}
        </RenewalNotice>
      )}
      <ul className="account-plan-perks" aria-label={L('Vantagens da sua conta', 'Your account benefits', 'Ventajas de tu cuenta')}>
        {perks.map((perk) => <li key={perk.id} className={perk.patron ? 'is-patron' : undefined}>{perk.text}</li>)}
      </ul>
      <AnnualSwitchOffer surface="account_drawer" busy={busy} onCheckout={() => void buyPlan('card-annual')} />
      {auth.patron && patronMonthlyGiftOn() && <PatronMonthlyGift formatDate={fmtPlanDate} />}
      {renewalDays !== null && (
        <RenewalNotice
          plan="member"
          days={renewalDays}
          detail={L(
            'Renova agora — os dias somam, você não perde nada 👑',
            'Renew now — the days stack, so you lose nothing 👑',
            'Renueva ahora — los días se suman, no pierdes nada 👑',
          )}
        >
          <PixNoticeBar />
          <button type="button" className="account-plan-button" disabled={busy} onClick={renewWithPix}>
            {busy
              ? L('Abrindo…', 'Opening…', 'Abriendo…')
              : L(`Renovar com PIX · ${pixPriceLabel('monthly')}`,
                  `Renew with PIX · ${pixPriceLabel('monthly')}`,
                  `Renovar con PIX · ${pixPriceLabel('monthly')}`)}
          </button>
        </RenewalNotice>
      )}
      {tierExtrasOn && !auth.patron && !storeRenewsOnWeb && (
        <div className="account-plan-patron">
          <div className="account-plan-patron-copy">
            <strong>{L('Patrono', 'Patron', 'Patrono')}</strong>
            <small>{patronCallCopy()}</small>
            {/* What becomes of the member days already paid depends on the rail picked on the plans
                page (see `memberDaysKept` in Benefits), so the drawer promises nothing about them. */}
            {auth.lifetimeMember && <small>{lifetimeMemberPatronCopy()}</small>}
          </div>
          {onSeeBenefits && (
            <button type="button" className="account-plan-button" onClick={seePatron}>{seePatronLabel()}</button>
          )}
        </div>
      )}
      {providerNotes}
      <div className="account-plan-foot">
        <span className="account-plan-thanks">{L('Valeu por apoiar o 38-0.', 'Thanks for backing 38-0.', 'Gracias por apoyar a 38-0.')}</span>
        <span className="account-plan-actions">
          {onSeeBenefits && (
            <button
              type="button"
              className="link-btn account-plan-link"
              aria-label={L('Ver todas as vantagens', 'See all the benefits', 'Ver todas las ventajas')}
              onClick={() => seeBenefits('account_modal_benefits', 'page')}
            >
              {L('Vantagens', 'Benefits', 'Ventajas')}
            </button>
          )}
          {manageAction}
          {restoreAction}
        </span>
      </div>
    </section>
  )
  const nativeSubscribeLabel = ctaStorePrice
    ? L(`Assinar pelo app · ${ctaStorePrice}`, `Subscribe in app · ${ctaStorePrice}`, `Suscribirse en la app · ${ctaStorePrice}`)
    : L('Assinar pelo app', 'Subscribe in app', 'Suscribirse en la app')
  const webSubscribeLabel = webPrice
    ? L(`Assinar · ${webPrice}`, `Subscribe · ${webPrice}`, `Suscribirse · ${webPrice}`)
    : L('Assinar', 'Subscribe', 'Suscribirse')
  const renderFreePlan = () => billingAvailable ? (
    <section className="account-offer" aria-labelledby="account-offer-title">
      <p className="account-offer-kicker">★ {L('Membro 38-0', '38-0 Member', 'Miembro 38-0')}</p>
      <h5 id="account-offer-title" className="account-offer-title">{memberPitch()}</h5>
      {/* The native app opens the offer only with a store price on screen. */}
      <button
        type="button"
        className="account-offer-cta"
        disabled={appStoreBilling && !monthlyPrice}
        onClick={() => seeBenefits('account_modal', 'offer', true)}
      >
        {appStoreBilling ? nativeSubscribeLabel : webSubscribeLabel}
      </button>
      {offerLine && <p className="account-offer-line">{offerLine}</p>}
      {hasPix && <PixNoticeBar />}
      {appStoreBilling && (!monthlyPrice || pendingStoreCheckout) && (
        <StorePriceStatus loading={storePrices.loading} retry={storePrices.retry} />
      )}
      {appStoreBilling && (
        <p className="account-terms account-offer-terms">
          {L('A tela da Apple/Google mostra preço, período e impostos antes de confirmar. Assinatura recorrente; renova automaticamente até cancelar na conta da loja. Apagar a conta do 38-0 ou remover o app não cancela.',
              'The Apple/Google purchase sheet shows price, period and taxes before confirmation. Recurring subscription; auto-renews until canceled in your store account. Deleting your 38-0 account or uninstalling the app does not cancel it.',
              'La pantalla de compra de Apple/Google muestra precio, período e impuestos antes de confirmar. Suscripción recurrente; se renueva automáticamente hasta cancelarla en tu cuenta de tienda. Borrar tu cuenta de 38-0 o quitar el app no la cancela.')}
        </p>
      )}
      {providerNotes}
      {(manageAction || restoreAction) && <span className="account-offer-links">{manageAction}{restoreAction}</span>}
    </section>
  ) : (
    <p className="account-note">{L('Pagamento ainda não está ativado aqui.', 'Payments aren\'t enabled here yet.', 'Los pagos aún no están activados aquí.')}</p>
  )

  // ─── signed in: the career statistics row (a Patrono screen; locked for everyone else) ───
  const renderCareerStatsEntry = () => onCareerStats ? (
    <button
      type="button"
      className={`account-career${auth.patron ? '' : ' is-locked'}`}
      aria-describedby="account-career-sub"
      onClick={openCareerStats}
    >
      <span className="account-career-copy">
        <span className="account-career-title">{careerStatsTitle()}</span>
        <span id="account-career-sub" className="account-career-sub">
          {auth.patron
            ? L('Aproveitamento, melhores drafts, títulos e confrontos', 'Points won, best drafts, titles and head-to-heads', 'Rendimiento, mejores drafts, títulos y enfrentamientos')
            : L('Exclusivo do Patrono', 'Patron only', 'Exclusivo del Patrono')}
        </span>
      </span>
      {!auth.patron && <MembershipBadge tier="patron" className="account-career-badge" />}
      <span className="account-career-arrow" aria-hidden="true">→</span>
    </button>
  ) : null

  // ─── signed in: gift and Discord ───
  const renderDiscordAction = () => {
    if (auth.paid && auth.discordId) {
      return (
        <div className="account-action account-action-discord is-static">
          <span className="account-action-title">Discord</span>
          <span className="account-action-sub">{L('Discord conectado ✓', 'Discord connected ✓', 'Discord conectado ✓')}</span>
        </div>
      )
    }
    if (auth.paid) {
      return (
        <button
          type="button"
          className="account-action account-action-discord"
          aria-label={L('Conectar Discord', 'Connect Discord', 'Conectar Discord')}
          aria-describedby="account-discord-sub"
          disabled={busy}
          onClick={connectDiscord}
        >
          <span className="account-action-title">Discord</span>
          <span id="account-discord-sub" className="account-action-sub">
            {runningAction === 'discord' ? L('Abrindo…', 'Opening…', 'Abriendo…') : L('Pegar cargo de membro', 'Get the member role', 'Obtener el rol de miembro')}
          </span>
        </button>
      )
    }
    // The native app keeps the account free of outside links. There the card offers the member role.
    if (appStoreBilling) {
      return (
        <button type="button" className="account-action account-action-discord" onClick={() => seeBenefits('account_modal_discord')}>
          <span className="account-action-title">Discord</span>
          <span className="account-action-sub">{L('Cargo exclusivo de membro', 'Member-only role', 'Rol exclusivo de miembro')}</span>
        </button>
      )
    }
    return (
      <a className="account-action account-action-discord" href={DISCORD_INVITE_URL} target="_blank" rel="noopener noreferrer">
        <span className="account-action-title">Discord</span>
        <span className="account-action-sub">{L('Entrar na comunidade', 'Join the community', 'Unirse a la comunidad')}</span>
      </a>
    )
  }
  const renderActions = () => (
    <>
      <div className="account-actions">
        {tierExtrasOn && (
          <button
            type="button"
            className="account-action account-action-gift"
            aria-expanded={giftOpen}
            aria-labelledby="account-gift-title"
            aria-describedby="account-gift-sub"
            onClick={() => setGiftOpen((current) => !current)}
          >
            <span id="account-gift-title" className="account-action-title">{L('Presentear um amigo', 'Gift a friend', 'Regalar a un amigo')}</span>
            <span id="account-gift-sub" className="account-action-sub">
              {giftOpen
                ? L('fechar o presente', 'close the gift', 'cerrar el regalo')
                : L('30 dias de Membro ou Patrono', '30 days of Member or Patron', '30 días de Miembro o Patrono')}
            </span>
          </button>
        )}
        {renderDiscordAction()}
      </div>
      {tierExtrasOn && giftOpen && <MembershipGiftForm surface="account_modal" busy={busy} onGift={(plan, options) => void buyPlan(plan, options)} />}
    </>
  )

  const activeInlineCheckout = !appStoreBilling && inlineCheckout?.userId === auth.userId ? inlineCheckout : null
  const activePayerCheckout = !appStoreBilling && payerCheckout?.userId === auth.userId ? payerCheckout : null
  const signedIn = auth.cloudEnabled && auth.isRegistered
  const signedOut = auth.cloudEnabled && !auth.isRegistered
  const title = activePayerCheckout
    ? L('Pagamento no cartão', 'Card payment', 'Pago con tarjeta')
    : activeInlineCheckout
    ? activeInlineCheckout.start ? L('PIX Automático', 'Automatic PIX', 'PIX Automático') : L('Pagamento PIX', 'PIX payment', 'Pago PIX')
    : signedOut
      ? checkoutStep
        ? L('Finalizar compra', 'Finish checkout', 'Finalizar compra')
        : L('Entrar ou criar conta', 'Sign in or create account', 'Entrar o crear cuenta')
      : L('Sua conta', 'Your account', 'Tu cuenta')
  // The member line opens the membership page (/membro), not the in-place offer. The purchase
  // step has none: the visitor already chose a plan there, and the line would take them back.
  const memberLine = signedOut && billingAvailable && !checkoutStep ? (
    <button type="button" className="account-member-line" onClick={() => seeBenefits('account_modal_signed_out_ad', 'page', true)}>
      <span className="account-member-line-copy">
        <strong>★ {webPrice
          ? L(`Membro · ${webPrice}`, `Member · ${webPrice}`, `Miembro · ${webPrice}`)
          : L('Membro 38-0', '38-0 Member', 'Miembro 38-0')}</strong>
        <small>{memberPitch()}</small>
      </span>
      <span className="account-member-line-arrow" aria-hidden="true">→</span>
    </button>
  ) : null
  const footer = activeInlineCheckout || activePayerCheckout
    ? null
    : signedIn
      ? (
        <div className="account-sheet-foot" inert={!!legalPage}>
          {statusLine}
          <div className="account-sheet-foot-row">
            <button type="button" className="link-btn account-foot-signout" disabled={busy} onClick={() => void signOut()}>
              {L('Sair', 'Sign out', 'Salir')}
            </button>
            <button type="button" className="link-btn account-foot-delete" disabled={busy} onClick={deleteAccount}>
              {L('Apagar conta', 'Delete account', 'Borrar cuenta')}
            </button>
          </div>
        </div>
      )
      : memberLine
        ? <div className="account-sheet-foot has-member-line" inert={!!legalPage}>{memberLine}</div>
        : null

  return (
    <OverlaySheet
      open={open}
      onClose={requestClose}
      desktop="drawer"
      labelledBy="account-title"
      mobileTop={MOBILE_TOP}
      className="account-drawer"
      footer={footer ?? undefined}
      // Over the sheet and its foot, outside the scroll area: on iOS the foot painted over its bottom.
      cover={legalPage && <AccountLegalPanel page={legalPage} onClose={() => setLegalPage(null)} />}
      scrollTabStop={false}
    >
      {/* The legal document covers the sheet and its foot: nothing under it takes the focus. */}
      <div className={`account-sheet${signedOut ? ' is-signed-out' : ''}`} inert={!!legalPage}>
        <header className="account-sheet-head">
          <h4 id="account-title">{title}</h4>
          <button type="button" className="account-sheet-close" onClick={close} aria-label={L('fechar', 'close', 'cerrar')}>✕</button>
        </header>
        <div className="account-sheet-body">
          {activePayerCheckout ? (
            <CardPayerCheckout
              plan={activePayerCheckout.plan}
              initialName={auth.displayName ?? undefined}
              onBack={() => setPayerCheckout(null)}
            />
          ) : activeInlineCheckout ? (
            <WooviPixCheckout
              key={activeInlineCheckout.attemptId}
              plan={activeInlineCheckout.plan}
              attemptId={activeInlineCheckout.attemptId}
              start={activeInlineCheckout.start}
              firstChargeAt={activeInlineCheckout.firstChargeAt}
              onAutoRenew={(request) => openAutoRenewal(activeInlineCheckout, request)}
              onAuthorized={() => completeWooviAuthorization(activeInlineCheckout)}
              customer={auth.displayName ? { name: auth.displayName } : undefined}
              recipient={activeInlineCheckout.recipient}
              message={activeInlineCheckout.message}
              onPaid={() => completeWooviPayment(activeInlineCheckout)}
              onBack={() => setInlineCheckout(null)}
              onPlans={() => backToOffers(activeInlineCheckout)}
            />
          ) : (
            <>
              {!auth.cloudEnabled && (
                <>
                  <p className="account-note">{L('Contas ainda não estão ativadas aqui.', 'Accounts aren\'t enabled here yet.', 'Las cuentas aún no están activadas aquí.')}</p>
                  {statusLine}
                </>
              )}
              {signedOut && renderSignIn()}
              {signedIn && (
                <>
                  {renderPlayerCard()}
                  {renderProfile()}
                  {auth.paid ? renderPaidPlan() : renderFreePlan()}
                  {renderCareerStatsEntry()}
                  {renderActions()}
                </>
              )}
              {appStoreBilling && <SubscriptionLegalLinks />}
            </>
          )}
        </div>
      </div>
      {trialIntro.view && <MemberTrialIntro view={trialIntro.view} onContinue={trialIntro.accept} onBack={leaveTrialIntro} />}
    </OverlaySheet>
  )
}
