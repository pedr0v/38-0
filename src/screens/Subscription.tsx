import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { useAuth } from '../authContext'
import { L, getLang } from '../i18n'
import { trackEvent, trackPosthogEvent } from '../analytics'
import { manageSubscription, pixRecurringAvailable } from '../billing'
import { manageNativeSubscription, nativePatronBillingConfigured } from '../nativeBilling'
import type { Confirmation } from '../confirmedRequest'
import { useConfirmedAction } from '../useConfirmedAction'
import { useLostFocusReturn } from '../useLostFocusReturn'
import { isNativeExperience, nativeStoreProvider } from '../native'
import { brasiliaDaysUntil } from '../memberTrialDates'
import { BackButton } from '../components/BackButton'
import { MemberTrialBlock } from '../components/MemberTrialBlock'
import { MembershipBadge } from '../components/MembershipBadge'
import { PixAutoRenewalOffer } from '../components/PixAutoRenewalOffer'
import {
  PIX_AUTO_OFFER_VARIANT, PIX_AUTO_START, pixAutoClockEnd, pixAutoOfferCopy, pixAutoOfferDue, pixAutoPlanForTier,
  pixAutoTerms, type PixAutoSurface,
} from '../pixAutoRenewal'
import { cancelDowngrade, fetchSubscriptionStatus, scheduleDowngrade } from '../membershipManage'
import { outsideAppSubscriptionCopy, PATRON_SUBSCRIPTION_PAGE_SURFACE, patronCallCopy, seePatronLabel } from '../membershipCopy'
import {
  clearTrialCancelConfirmRequest,
  refreshMemberTrialStatus,
  rereadReturnedMemberTrial,
  trackTrialCanceled,
  trialCancelConfirmRequested,
  trialCanceledRailLabel,
  trialRuns,
  useMemberTrialState,
} from '../memberTrialStatus'
import { storeSubscriptionCopy } from '../storeSubscription'
import { AnnualSwitchOffer } from '../components/AnnualSwitchOffer'
import {
  membershipPlanShortLabel,
  membershipTierLabel,
  planSwitchOffered,
  type SubscriptionRail,
  type SubscriptionStatus,
} from '../membershipTiers'
import type { MembershipCheckoutRequest } from '../billing'

const DATE_LOCALE: Record<string, string> = { pt: 'pt-BR', en: 'en-US', es: 'es-ES' }

function fmtDate(iso: string | null): string | null {
  if (!iso) return null
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return null
  return new Date(parsed).toLocaleDateString(DATE_LOCALE[getLang()] ?? 'pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
}

/**
 * The rail in plain words. Never a provider brand the player never chose. Inside the apps
 * (`webBilling` false) a website rail is named by where it was made, never by its method: the apps
 * sell through their store only (decision t_a7e1ec29). A canceled renewal (`canceled`) keeps its rail
 * until the paid period ends, so its label says the renewal is off.
 */
function railLabel(rail: SubscriptionRail, webBilling: boolean, canceled: boolean): string {
  if (!webBilling && (rail === 'stripe-card' || rail === 'asaas-card' || rail === 'woovi-pix-recurring')) {
    return canceled
      ? L('Assinatura feita fora do app · renovação cancelada', 'Subscription made outside the app · renewal canceled', 'Suscripción hecha fuera de la app · renovación cancelada')
      : L('Assinatura feita fora do app · renovação automática', 'Subscription made outside the app · renews automatically', 'Suscripción hecha fuera de la app · renovación automática')
  }
  if (!webBilling && rail === 'pix-once') return L('Pagamento feito fora do app · sem renovação', 'Payment made outside the app · no renewal', 'Pago hecho fuera de la app · sin renovación')
  if (rail === 'stripe-card' || rail === 'asaas-card') {
    return canceled
      ? L('Cartão · renovação cancelada', 'Card · renewal canceled', 'Tarjeta · renovación cancelada')
      : L('Cartão · renovação automática', 'Card · renews automatically', 'Tarjeta · renovación automática')
  }
  if (rail === 'woovi-pix-recurring') return L('PIX Automático · renovação mensal', 'Automatic PIX · monthly renewal', 'PIX Automático · renovación mensual')
  if (rail === 'pix-once') return L('PIX avulso · sem renovação', 'One-time PIX · no renewal', 'PIX por única vez · sin renovación')
  if (rail === 'native') return L('Assinatura pela loja do app', 'Subscription through the app store', 'Suscripción por la tienda de la app')
  if (rail === 'lifetime') return L('Vitalício · sem renovação', 'Lifetime · no renewal', 'Vitalicio · sin renovación')
  return L('Sem assinatura ativa', 'No active subscription', 'Sin suscripción activa')
}

function isRecurringRail(rail: SubscriptionRail): boolean {
  return rail === 'stripe-card' || rail === 'asaas-card' || rail === 'woovi-pix-recurring' || rail === 'native'
}

/**
 * A payment the App Store or Google Play recorded: `native-store-webhook` writes the store product
 * id (`ios_member_monthly`, `play_member_annual`…) as the plan of its `billing_attempts` row. Only the
 * App Store rows carry an amount today, so only they reach the list. Every other row is a website
 * payment.
 */
function isStorePayment(plan: string): boolean {
  return plan.startsWith('ios_') || plan.startsWith('play_')
}

interface Props {
  onBack: () => void
  onSignIn: () => void
  /**
   * Opens the plans page. This page sells no tier itself: a call for the Patrono tier passes its CTA
   * surface, and the plans page then lands on its Patrono section; any other call passes none.
   */
  onBenefits: (surface?: string) => void
  /** Opens the PIX Automático checkout that the renewal offer of a one-off PIX plan leads to. */
  onCheckoutPlan: (request: MembershipCheckoutRequest) => void
}

export function Subscription({ onBack, onSignIn, onBenefits, onCheckoutPlan }: Props) {
  const auth = useAuth()
  const [status, setStatus] = useState<SubscriptionStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const msgRef = useRef<HTMLParagraphElement>(null)
  const canceledTrialRef = useRef<HTMLElement>(null)
  const actionResult = useCallback(() => msgRef.current ?? canceledTrialRef.current, [])
  const { ask: confirmedAction, pending, origin: session } = useConfirmedAction(auth.userId, true, actionResult)
  const returnLostFocus = useLostFocusReturn()
  const [pendingRun, setPendingRun] = useState<Confirmation | null>(null)
  const busy = !!pending || pendingRun === session
  const [msg, setMsg] = useState<string | null>(null)
  const [cancelOwner, setCancelOwner] = useState<Confirmation | null>(null)
  const cancelOpen = cancelOwner === session
  const running = useRef<Confirmation | null>(null)
  const [mandate, setMandate] = useState<{ brCode: string | null } | null>(null)
  // The clock the PIX Automático offer judges the paid period by, and the e-mail link that opens it.
  const [openedAt] = useState(() => Date.now())
  const renewLink = useRef(typeof location !== 'undefined' && new URLSearchParams(location.search).get('renew') === 'auto')
  const userId = auth.userId
  // The free trial (docs/member-trial.md): its block, the end a cancel answered, and whether the
  // notice before the first charge sent the player here to cancel (the confirm then opens at once).
  const trial = useMemberTrialState()
  const [trialResult, setTrialResult] = useState<{ owner: Confirmation; until: string | null } | null>(null)
  const trialCanceled = trialResult?.owner === session ? trialResult : null
  const [reminderOwner] = useState(() => trialCancelConfirmRequested(auth) ? session : null)
  const trialConfirm = reminderOwner === session
  useEffect(() => { clearTrialCancelConfirmRequest() }, [])

  const { isSessionCurrent } = auth
  const load = useCallback(async (origin?: Confirmation) => {
    if (!auth.isRegistered) {
      setStatus(null)
      setLoading(false)
      return
    }
    const next = await fetchSubscriptionStatus()
    if (isSessionCurrent?.() === false || (origin && !origin.isCurrent())) return
    setStatus(next)
    setLoading(false)
  }, [auth.isRegistered, isSessionCurrent])
  // For a reply that outlives its session: the `load` it closed over answers for the old one.
  const latestLoad = useRef(load)
  useLayoutEffect(() => { latestLoad.current = load }, [load])

  useEffect(() => {
    setLoading(true)
    setMsg(null)
    setMandate(null)
    setCancelOwner(null)
    void load()
  }, [load, userId])

  useEffect(() => {
    trackEvent('subscription_page_viewed', { tier: status?.tier ?? 'unknown', rail: status?.rail ?? 'unknown' })
  }, [status?.tier, status?.rail])

  const tier = status?.tier ?? (auth.patron ? 'patron' : auth.paid ? 'member' : 'free')
  const rail = status?.rail ?? 'none'
  const nativePatron = rail === 'native' && nativePatronBillingConfigured()
  const lifetime = status ? status.lifetimeMember || status.lifetimePatron : auth.lifetimeMember || auth.lifetimePatron
  // The apps sell through their store only (App Store 3.1.1, Google Play billing), and no store has a
  // product for a website plan. So inside the apps this page neither offers a website plan (PIX or
  // card) nor promises a website price.
  const webBilling = !isNativeExperience() && !nativeStoreProvider()
  // On the website, an account whose App Store or Google Play subscription still renews buys no
  // website plan of its own: the store would keep charging next to it, and the checkouts refuse it
  // (0184). The page says where the plan changes instead.
  const storeRenewsOnWeb = webBilling && auth.storeSubscriptionRenews === true
  // The Patrono of the website is a website plan: a BRL price, then a PIX or card checkout. So the
  // app shows no call for it here, except the App Store Patrono to a member who already pays in the
  // App Store. The call sells nothing and prints no price: a member subscribes to Patrono like anyone
  // else, on the Patrono card of the plans page.
  const patronCall = tier === 'member' && !lifetime && webBilling && !storeRenewsOnWeb

  const renewDate = fmtDate(status?.renewsAt ?? auth.renewsAt)
  // A canceled Stripe renewal runs to the end of the period Stripe already charged: its renewal date.
  // Stripe members carry no paid_until, and Stripe ends the subscription (and the access) on that date,
  // before the grace days of a card Patrono clock.
  const stripeEnds = rail === 'stripe-card' && !!status?.subscriptionCanceled
  const patronEnd = status?.patronUntil, memberEnd = status?.paidUntil
  // Only a running Patrono is dated by its own clock. A member's Patrono is over, and an access that is
  // over ended with its Membro clock, which outlasts the Patrono one.
  const accessEnd = (stripeEnds
    ? status?.renewsAt ?? auth.renewsAt ?? memberEnd
    : (tier === 'patron' ? patronEnd ?? memberEnd : tier === 'member' ? memberEnd : memberEnd ?? patronEnd) ?? auth.paidUntil) ?? null
  const endDate = fmtDate(accessEnd)
  const ended = tier === 'free' && !!endDate && brasiliaDaysUntil(Date.parse(accessEnd!), openedAt) < 0
  const endLine = ended
    ? L(`Terminou em ${endDate}`, `Ended on ${endDate}`, `Terminó el ${endDate}`)
    : L(`Vence em ${endDate}`, `Ends on ${endDate}`, `Vence el ${endDate}`)
  const canceled = !!status?.subscriptionCanceled
  const renews = !!status?.subscriptionActive && !canceled
  // The renewal date of a Patrono that is over can stay on the profile of a member with nothing that renews.
  const staleRenewal = canceled || (!!status && !renews && tier === 'member' && !!patronEnd)
  const pendingDate = fmtDate(status?.pendingChange?.effectiveAt ?? null)

  // A member whose time came from a one-off PIX has nothing that renews. The website offers PIX
  // Automático of the same tier, starting when that time ends: the server charges nothing today when
  // the end is far enough, and otherwise adds the month it charges after it (src/pixAutoRenewal.ts).
  // Only while the paid period is near its end: a year paid by PIX gets the offer in its last weeks.
  const pixAutoClock = status ? pixAutoClockEnd(tier === 'patron' ? 'patron' : 'member', status) : null
  const pixAutoPlan = status && rail === 'pix-once' && tier !== 'free' && !lifetime && webBilling && !storeRenewsOnWeb
    && pixRecurringAvailable() && pixAutoOfferDue(pixAutoClock, openedAt)
    ? pixAutoPlanForTier(tier)
    : null
  const pixAutoOffer = pixAutoPlan && status
    ? { plan: pixAutoPlan, terms: pixAutoTerms(pixAutoClock, openedAt) }
    : null
  const pixAutoShown = pixAutoOffer !== null && !loading
  const pixAutoDeferrable = pixAutoOffer?.terms.kind === 'deferred'
  const pixAutoEvent = (surface: PixAutoSurface) => ({
    plan: pixAutoPlan,
    from_plan: tier === 'patron' ? 'patron-pix' : 'pix',
    surface,
    offer_variant: PIX_AUTO_OFFER_VARIANT,
    deferrable: pixAutoDeferrable,
  })
  const activateAutoRenewal = (surface: PixAutoSurface) => {
    if (!pixAutoPlan) return
    trackPosthogEvent('pix_auto_offer_clicked', pixAutoEvent(surface))
    onCheckoutPlan({ plan: pixAutoPlan, start: PIX_AUTO_START })
  }

  // Once per offer shown: the event's other fields are read as they are then.
  const trackPixAutoViewed = useEffectEvent(() => {
    if (pixAutoShown) trackPosthogEvent('pix_auto_offer_viewed', pixAutoEvent('subscription'))
  })
  useEffect(() => { trackPixAutoViewed() }, [pixAutoShown, pixAutoPlan])

  // `/assinatura?renew=auto` (the link of the renewal e-mail) opens that checkout by itself, once,
  // when the account's status is known. The address loses the parameter either way, so a reload or
  // the way back does not open it again. A signed-out visitor keeps it until the account arrives.
  const openRenewLink = useEffectEvent(() => {
    if (!renewLink.current || loading || !auth.isRegistered || !status) return
    renewLink.current = false
    if (typeof history !== 'undefined') {
      const url = new URL(location.href)
      url.searchParams.delete('renew')
      history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`)
    }
    if (pixAutoShown) activateAutoRenewal('email_link')
  })
  useEffect(() => { openRenewLink() }, [loading, auth.isRegistered, status, pixAutoShown])

  // PIX Automático authorized in the account drawer, over this page, changes the account: it renews
  // now. The page reads its status again, so the offer leaves and the card names the new rail.
  const accountRenewal = `${auth.subscriptionActive}:${auth.renewsAt ?? ''}`
  const seenRenewal = useRef(accountRenewal)
  useEffect(() => {
    if (seenRenewal.current === accountRenewal) return
    seenRenewal.current = accountRenewal
    if (pixAutoShown) void load()
  }, [accountRenewal, pixAutoShown, load])

  // A click handler would hand its event to `onBenefits`, whose argument is a CTA surface.
  const seePlans = () => onBenefits()
  const seePatron = () => {
    trackEvent('membership_cta_clicked', { surface: PATRON_SUBSCRIPTION_PAGE_SURFACE, action: 'see_patron' })
    onBenefits(PATRON_SUBSCRIPTION_PAGE_SURFACE)
  }

  const downgrade = async (event: MouseEvent<HTMLButtonElement>) => {
    if (!webBilling) return
    await confirmedAction(event.currentTarget, {
      title: L(
        'Voltar para Membro quando o Patrono atual acabar?',
        'Go back to Member when the current Patron period ends?',
        '¿Volver a Miembro cuando termine el Patrono actual?',
      ),
      text: L('Você segue Patrono até lá.', 'You stay a Patron until then.', 'Sigues siendo Patrono hasta entonces.'),
      confirmLabel: L('Voltar para Membro', 'Go back to Member', 'Volver a Miembro'),
      cancelLabel: L('Continuar Patrono', 'Stay a Patron', 'Seguir como Patrono'),
      surface: 'subscription_downgrade',
    }, confirmDowngrade)
  }

  const confirmDowngrade = async (origin: Confirmation) => {
    const result = await scheduleDowngrade({}, origin)
    if (!origin.isCurrent()) return
    if (!result.ok) {
      setMsg(L('Não consegui agendar agora.', 'Could not schedule it right now.', 'No pude agendarlo ahora.'))
      return
    }
    trackEvent('subscription_downgrade_scheduled', { rail, action: result.action })
    // A PIX mandate rail needs a fresh R$10 authorization before the change can take effect.
    setMandate(result.action === 'authorize-mandate' ? { brCode: result.brCode ?? null } : null)
    setMsg(result.action === 'authorize-mandate'
      ? L(
          'Falta autorizar o novo PIX Automático de R$10 no app do banco. Sem isso, a troca não vale.',
          'You still have to authorize the new R$10 automatic PIX in your bank app. Without it, the change does not apply.',
          'Falta autorizar el nuevo PIX Automático de R$10 en la app del banco. Sin eso, el cambio no se aplica.',
        )
      : result.action === 'store-managed'
        ? L(
            'Essa assinatura é da loja do app. Termine a troca por lá.',
            'This subscription belongs to the app store. Finish the change there.',
            'Esa suscripción es de la tienda de la app. Termina el cambio allí.',
          )
        : L('Combinado. Você volta a Membro no fim do ciclo.', 'Done. You go back to Member at the end of the cycle.', 'Listo. Vuelves a Miembro al final del ciclo.'))
    if (result.status) setStatus(result.status)
    else await load(origin)
  }

  const undoDowngrade = async (origin: Confirmation) => {
    if (!webBilling) return
    const result = await cancelDowngrade(origin)
    if (!origin.isCurrent()) return
    if (!result.ok) {
      setMsg(L('Não consegui desfazer agora.', 'Could not undo it right now.', 'No pude deshacerlo ahora.'))
      return
    }
    trackEvent('subscription_downgrade_cancelled', { rail })
    setMandate(null)
    setMsg(L('Desfeito. Você segue Patrono.', 'Undone. You stay a Patron.', 'Deshecho. Sigues siendo Patrono.'))
    if (result.status) setStatus(result.status)
    else await load(origin)
  }

  const cancelFailed = () => L('Não consegui abrir o cancelamento agora.', 'Could not open the cancellation right now.', 'No pude abrir la cancelación ahora.')
  const renewalCanceled = () => L('Renovação cancelada. Seu acesso continua até a data já paga.', 'Renewal canceled. Your access continues until the date you already paid for.', 'Renovación cancelada. Tu acceso continúa hasta la fecha ya pagada.')

  const runInSession = async (button: HTMLElement, origin: Confirmation, action: (owner: Confirmation, button: HTMLElement) => Promise<void>) => {
    if (busy || running.current === origin || !origin.isCurrent()) return
    running.current = origin
    setPendingRun(origin)
    try {
      await action(origin, button)
    } finally {
      if (running.current === origin) running.current = null
      if (origin.isCurrent()) {
        setPendingRun(null)
        returnLostFocus(button, null, actionResult)
      }
    }
  }

  const cancelForReal = async (origin: Confirmation, button: HTMLElement) => {
    trackEvent('membership_cta_clicked', { surface: 'subscription', action: 'cancel', rail })
    const result: { ok: boolean; canceled?: boolean } = rail === 'native'
      ? await manageNativeSubscription(origin.isCurrent)
      : await manageSubscription(auth.provider, origin)
    if (!origin.isCurrent()) {
      // Leaving the page unmounts it. The profile still belongs to the session that asked.
      if (result.ok && isSessionCurrent?.()) await auth.refreshProfile()
      return
    }
    if (!result.ok) {
      setMsg(cancelFailed())
      return
    }
    setCancelOwner(null)
    // Only a cancel the server made (`canceled`) is called one. On the website Stripe's portal only
    // opens: nothing ends until the member confirms it there. The apps cancel it in place (stripe-cancel).
    setMsg(rail === 'native'
      ? L('Gerencie a renovação na loja do app. O acesso continua até o fim do período pago.', 'Manage renewal in the app store. Access continues until the paid period ends.', 'Gestiona la renovación en la tienda. El acceso continúa hasta el fin del período pagado.')
      : result.canceled
        ? renewalCanceled()
        : L('Abrimos o portal da assinatura. Conclua o cancelamento por lá.', 'We opened the subscription portal. Finish the cancellation there.', 'Abrimos el portal de la suscripción. Completa la cancelación allí.'))
    // The button is already gone, and the reads below can take a while.
    returnLostFocus(button, null, actionResult)
    await auth.refreshProfile()
    if (origin.isCurrent()) await load(origin)
  }

  // The trial's one cancel: no alternatives step. The server removes the subscription with its
  // pending first charge and answers `trial`; the access runs to `accessUntil`. A trial that
  // converted meanwhile was paused like any card plan, and the page says so.
  const cancelTrial = async (origin: Confirmation, button: HTMLElement) => {
    // An existing Asaas trial can be canceled in place even without store billing. Never open a
    // web portal based on the profile's provider as a fallback inside the app.
    const provider = trial.status?.provider === 'asaas' ? 'asaas' : webBilling ? auth.provider : null
    if (!provider) {
      setMsg(cancelFailed())
      return
    }
    const result = await manageSubscription(provider, origin)
    if (!origin.isCurrent()) {
      if (result.ok && origin.userId && await rereadReturnedMemberTrial(origin.userId) !== undefined) {
        await auth.refreshProfile()
        await latestLoad.current()
      }
      return
    }
    if (!result.ok) {
      setMsg(cancelFailed())
      return
    }
    if (result.trial) {
      setMsg(null)
      setTrialResult({ owner: origin, until: result.accessUntil ?? trial.status?.accessUntil ?? null })
      trackTrialCanceled(trial.status, trialConfirm ? 'trial_reminder' : 'subscription', trial.now)
    } else {
      setMsg(renewalCanceled())
    }
    returnLostFocus(button, null, actionResult)
    await auth.refreshProfile()
    if (origin.isCurrent() && userId) await refreshMemberTrialStatus(userId, isSessionCurrent)
    if (origin.isCurrent()) await load(origin)
  }

  if (!auth.isRegistered) {
    return <div className="subscription-page">
      <BackButton onClick={onBack} />
      <h1 className="subscription-title">{L('Minha assinatura', 'My subscription', 'Mi suscripción')}</h1>
      <p className="subscription-lead">{L('Entre na sua conta para ver sua assinatura.', 'Sign in to see your subscription.', 'Entra en tu cuenta para ver tu suscripción.')}</p>
      <button type="button" className="btn btn-primary" onClick={onSignIn}>{L('Entrar', 'Sign in', 'Entrar')}</button>
    </div>
  }

  // "Cancelar" is always the last door. The alternatives that apply come first.
  // The move back to Membro changes a website plan, and on PIX Automático it ends in a new R$10 PIX
  // authorization (`authorize-mandate`), a payment outside the store. Inside the apps that change and
  // its undo stay out, and the page says where the plan changes instead (lead's decision, t_ef74ae7d).
  const webPatronRenewal = tier === 'patron' && !lifetime && rail !== 'native' && isRecurringRail(rail)
  const webPatronWithoutChange = webPatronRenewal && !status?.pendingChange && webBilling
  const showDowngradeAlternative = webPatronWithoutChange && planSwitchOffered(rail)
  // The one-off PIX is a website plan. Inside the apps Benefícios sells store plans only.
  const showOneOffAlternative = tier === 'member' && !lifetime && isRecurringRail(rail) && rail !== 'native' && webBilling
  // No rail exposes a pause today. The option appears here the moment one does.
  const showPauseAlternative = false
  // With none of them to show, the step's lead never points at a list that is not there (t_0607bcca).
  // A Patrono on the website reads there the one way to Membro; everyone else, only the paid date.
  const hasCancelAlternative = showDowngradeAlternative || showOneOffAlternative || showPauseAlternative
  // Inside the apps a canceled renewal leaves nothing to cancel, and the apps open no portal to resume
  // it. The website keeps its way to the Stripe portal, where a member can also resume the renewal.
  // A free trial that runs or was cancelled has its own block with its own cancel: the renewal line
  // and the cancel link of the card plan would tell it with another date and another door.
  const trialBlock = !!trialCanceled || (!!trial.status && (trialRuns(trial.phase) || trial.phase === 'canceled'))
  const showCancel = tier !== 'free' && !lifetime && rail !== 'pix-once' && !(status?.subscriptionCanceled && !webBilling) && !trialBlock
  const canceledTrial = trialCanceled ?? (trial.phase === 'canceled' && trial.status ? { until: trial.status.accessUntil } : null)
  // A cancelled trial leaves a member clock with no rail, which the server reads as a one-off
  // payment. Nothing was paid: while that clock is the trial's own, the card says so.
  const trialRail = canceledTrial && tier === 'member' && rail === 'pix-once'
    ? trialCanceledRailLabel(canceledTrial.until, status?.paidUntil ?? null)
    : null

  return <div className="subscription-page">
    <BackButton onClick={onBack} />
    <header className="subscription-head">
      <p className="plan-card-eyebrow">{L('Conta', 'Account', 'Cuenta')}</p>
      <h1 className="subscription-title">{L('Minha assinatura', 'My subscription', 'Mi suscripción')}</h1>
    </header>

    {loading ? <p className="subscription-lead">{L('Carregando…', 'Loading…', 'Cargando…')}</p> : <>
      {trialBlock && (
        <MemberTrialBlock
          status={trial.status}
          canceled={canceledTrial}
          webBilling={webBilling}
          busy={busy}
          startConfirm={trialConfirm}
          session={session}
          onCancel={(owner, button) => void runInSession(button, owner, cancelTrial)}
          resultRef={canceledTrialRef}
        />
      )}
      <section className="subscription-card">
        <div className="subscription-card-head">
          <MembershipBadge tier={tier === 'free' ? 'none' : tier} crown />
          <span className="subscription-rail">{trialRail ?? railLabel(rail, webBilling, !!status?.subscriptionCanceled)}</span>
        </div>
        {!trialBlock && <p className="subscription-when">
          {lifetime
            ? L('Vitalício — enquanto o 38-0 existir.', 'Lifetime — for as long as 38-0 exists.', 'Vitalicio — mientras 38-0 exista.')
            : status && !renews && endDate
              ? endLine
              : renewDate && !staleRenewal
                ? L(`Renova em ${renewDate}`, `Renews on ${renewDate}`, `Se renueva el ${renewDate}`)
                : endDate
                  ? endLine
                  : L('Sem data de renovação.', 'No renewal date.', 'Sin fecha de renovación.')}
        </p>}
        {tier === 'patron' && (status?.savedMemberDays ?? 0) > 0 && (
          <p className="subscription-saved">{L(
            `Você tem ${status!.savedMemberDays} dias de membro guardados para depois do Patrono.`,
            `You have ${status!.savedMemberDays} member days saved for after the Patron period.`,
            `Tienes ${status!.savedMemberDays} días de miembro guardados para después del Patrono.`,
          )}</p>
        )}
        {status?.pendingChange?.kind === 'downgrade-member' && (
          <p className="subscription-pending" role="status">
            {pendingDate
              ? L(`Volta a Membro em ${pendingDate}`, `Back to Member on ${pendingDate}`, `Vuelve a Miembro el ${pendingDate}`)
              : L('Volta a Membro no fim do ciclo', 'Back to Member at the end of the cycle', 'Vuelve a Miembro al final del ciclo')}
            {webBilling && <>
              <span aria-hidden="true"> · </span>
              <button type="button" className="link-btn" disabled={busy} onClick={(event) => void runInSession(event.currentTarget, session, undoDowngrade)}>{L('desfazer', 'undo', 'deshacer')}</button>
            </>}
          </p>
        )}
      </section>

      <section className="subscription-actions" aria-label={L('O que dá pra fazer', 'What you can do', 'Lo que puedes hacer')}>
        {tier === 'free' && (
          <button type="button" className="btn btn-primary" onClick={seePlans}>
            {L('Ver planos de membro', 'See membership plans', 'Ver planes de miembro')}
          </button>
        )}
        {pixAutoOffer && (
          <PixAutoRenewalOffer
            copy={pixAutoOfferCopy({ ...pixAutoOffer, period: 'paid-period', now: openedAt })}
            disabled={busy}
            onAccept={() => activateAutoRenewal('subscription')}
          />
        )}
        {tier === 'member' && !lifetime && nativePatron && (
          <button type="button" className="btn btn-primary" onClick={seePlans}>{L('Ver Patrono na App Store', 'See Patron in the App Store', 'Ver Patrono en App Store')}</button>
        )}
        {patronCall && (
          <div className="patron-offer">
            <p className="plan-card-eyebrow">{membershipTierLabel('patron')}</p>
            <p className="patron-offer-line">{patronCallCopy()}</p>
            <button type="button" className="btn btn-primary patron-offer-cta" onClick={seePatron}>{seePatronLabel()}</button>
          </div>
        )}
        {storeRenewsOnWeb && (
          <p className="subscription-note">{storeSubscriptionCopy()}</p>
        )}
        {tier === 'member' && lifetime && (
          // The lower Patrono price of a lifetime member (patron-*-lifetime-member) is a website plan.
          // The stores charge everyone the same for Patrono, so the app leaves that promise out, and so
          // does the website while a store subscription renews (no website plan sells then).
          <p className="subscription-note">{webBilling && !storeRenewsOnWeb
            ? L(
                'Membro vitalício. Não há nada a renovar — e o Patrono sai mais barato pra você.',
                'Lifetime member. There is nothing to renew — and Patron costs you less.',
                'Miembro vitalicio. No hay nada que renovar — y el Patrono te cuesta menos.',
              )
            : L('Membro vitalício. Não há nada a renovar.', 'Lifetime member. There is nothing to renew.', 'Miembro vitalicio. No hay nada que renovar.')}</p>
        )}
        {tier === 'patron' && lifetime && (
          <p className="subscription-note">{L('Patrono vitalício. Obrigado de verdade.', 'Lifetime Patron. Thank you, really.', 'Patrono vitalicio. Gracias de verdad.')}</p>
        )}
        {showDowngradeAlternative && (
          <button type="button" className="btn ghost" disabled={busy} onClick={downgrade}>
            {L('Voltar para Membro no fim do ciclo', 'Go back to Member at the end of the cycle', 'Volver a Miembro al final del ciclo')}
          </button>
        )}
        {webPatronRenewal && !webBilling && (
          <p className="subscription-note">{outsideAppSubscriptionCopy()}</p>
        )}
        {tier === 'patron' && !lifetime && !isRecurringRail(rail) && (
          <p className="subscription-note">{L(
            'Seu Patrono é avulso: ele termina sozinho na data acima, sem cobrança nova.',
            'Your Patron period is one-off: it ends by itself on the date above, with no new charge.',
            'Tu Patrono es por única vez: termina solo en la fecha de arriba, sin cobro nuevo.',
          )}</p>
        )}
        {tier === 'member' && <AnnualSwitchOffer surface="subscription" busy={busy} onCheckout={() => onCheckoutPlan({ plan: 'card-annual' })} />}
      </section>

      {!!status?.payments.length && (
        <section className="subscription-list" aria-label={L('Últimos pagamentos', 'Latest payments', 'Últimos pagos')}>
          <h2>{L('Últimos pagamentos', 'Latest payments', 'Últimos pagos')}</h2>
          <ul>
            {status.payments.slice(0, 5).map((entry, index) => {
              // Inside the apps a website payment shows neither its method nor its price, only that
              // it was made outside the app (decision t_a7e1ec29). A store payment keeps its row.
              const outsideApp = !webBilling && !isStorePayment(entry.plan)
              return (
                <li key={`${entry.plan}-${entry.createdAt ?? index}`}>
                  {!outsideApp && <strong>R${entry.amountBrl}</strong>}
                  <span>{outsideApp
                    ? L('Pagamento feito fora do app', 'Payment made outside the app', 'Pago hecho fuera de la app')
                    : membershipPlanShortLabel(entry.plan)}</span>
                  <small>{fmtDate(entry.createdAt) ?? entry.status}</small>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {!!status?.gifts.length && (
        <section className="subscription-list" aria-label={L('Presentes recebidos', 'Gifts received', 'Regalos recibidos')}>
          <h2>{L('Presentes recebidos', 'Gifts received', 'Regalos recibidos')}</h2>
          <ul>
            {status.gifts.map((entry) => (
              <li key={entry.id}>
                <strong>{entry.days} {L('dias', 'days', 'días')}</strong>
                <span>{entry.tier === 'patron' ? L('Patrono', 'Patron', 'Patrono') : L('Membro', 'Member', 'Miembro')} · {entry.payerName}</span>
                <small>{fmtDate(entry.createdAt) ?? ''}</small>
              </li>
            ))}
          </ul>
        </section>
      )}

      {showCancel && (
        <footer className="subscription-foot">
          {!cancelOpen ? (
            <button type="button" className="link-btn subscription-cancel-link" onClick={() => { setCancelOwner(session); trackEvent('membership_cta_clicked', { surface: 'subscription', action: 'cancel_opened' }) }}>
              {L('Cancelar assinatura', 'Cancel subscription', 'Cancelar suscripción')}
            </button>
          ) : (
            <div className="subscription-cancel-step">
              <h2>{L('Antes de cancelar', 'Before you cancel', 'Antes de cancelar')}</h2>
              <p>{hasCancelAlternative
                ? L(
                    'Talvez uma destas resolva. E, cancelando ou não, seu acesso vai até a data já paga.',
                    'One of these may be enough. Either way, your access runs until the date you already paid for.',
                    'Quizá alguna de estas sirva. De cualquier modo, tu acceso llega hasta la fecha ya pagada.',
                  )
                : webPatronWithoutChange
                  ? L(
                      'Cancelando, você segue Patrono até a data já paga. Depois, pode assinar Membro.',
                      'If you cancel, you stay Patron until the date you already paid for. After that, you can subscribe to Member.',
                      'Si cancelas, sigues siendo Patrono hasta la fecha ya pagada. Después, puedes suscribirte a Miembro.',
                    )
                  : L(
                      'Cancelando ou não, seu acesso vai até a data já paga.',
                      'Whether you cancel or not, your access runs until the date you already paid for.',
                      'Canceles o no, tu acceso llega hasta la fecha ya pagada.',
                    )}</p>
              {hasCancelAlternative && (
                <div className="subscription-cancel-alts">
                  {showDowngradeAlternative && (
                    <button type="button" className="btn ghost" disabled={busy} onClick={downgrade}>
                      {L('Voltar para Membro no fim do ciclo', 'Go back to Member at the end of the cycle', 'Volver a Miembro al final del ciclo')}
                    </button>
                  )}
                  {showOneOffAlternative && (
                    <button type="button" className="btn ghost" disabled={busy} onClick={seePlans}>
                      {L('Trocar para PIX avulso, sem renovação', 'Switch to one-time PIX, no renewal', 'Cambiar a PIX por única vez, sin renovación')}
                    </button>
                  )}
                  {showPauseAlternative && (
                    <button type="button" className="btn ghost" disabled={busy}>
                      {L('Pausar por 30 dias', 'Pause for 30 days', 'Pausar por 30 días')}
                    </button>
                  )}
                </div>
              )}
              <div className="subscription-cancel-final">
                <button type="button" className="link-btn subscription-cancel-confirm" disabled={busy} onClick={(event) => void runInSession(event.currentTarget, cancelOwner, cancelForReal)}>
                  {busy ? L('Abrindo…', 'Opening…', 'Abriendo…') : L('Cancelar mesmo assim', 'Cancel anyway', 'Cancelar de todos modos')}
                </button>
                <button type="button" className="link-btn" onClick={() => setCancelOwner(null)}>
                  {L('voltar', 'back', 'volver')}
                </button>
              </div>
            </div>
          )}
        </footer>
      )}
    </>}
    {msg && <p ref={msgRef} className="subscription-msg" tabIndex={-1} role="status" aria-live="polite">{msg}</p>}
    {/* The PIX code is a payment outside the store: inside the apps it never renders, whatever filled
        the mandate (today only the website move back to Membro does). */}
    {webBilling && mandate?.brCode && (
      <p className="subscription-mandate">
        <span>{L('Código PIX para autorizar:', 'PIX code to authorize:', 'Código PIX para autorizar:')}</span>
        <code>{mandate.brCode}</code>
      </p>
    )}
  </div>
}
