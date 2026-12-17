import { useEffect, useRef, useState } from 'react'
import { billingConfigured, type CheckoutIntent, type MembershipCheckoutRequest } from '../billing'
import { trackEvent } from '../analytics'
import { userRecord, type SeasonState } from '../engine/season'
import { L } from '../i18n'
import { dailyRetryOfferArm, dailyRetryOfferEventFields } from '../memberOffer'
import { dailyRetryOfferV2Copy, OFFER_GAINS, offerHeadlineSize, offerVariantFor } from '../membershipCopy'
import { memberComparison } from '../membershipPerks'
import type { MemberCallPromise } from '../memberCallPrice'
import { useMemberPlanChoice } from '../memberPlanChoice'
import { memberPlanFootnote } from '../memberTrial'
import type { GameConfig } from '../screens/Home'
import { WELCOME_BACK_VARIANT, welcomeBackKicker, withWelcomeBackHeadline } from '../welcomeBack'
import { isRankedDaily } from '../dailyReplayRun'
import { MemberPlanPicker } from './MemberPlanPicker'
import { OverlaySheet } from './OverlaySheet'
import { StorePriceStatus, SubscriptionDisclosure } from './SubscriptionDisclosure'
import './memberRoles.css'
import './MemberOffer.css'

/**
 * Analytics label of this offer. The membership page sends its own version. Since `in-place-1e` the
 * second-attempt offer of the Daily Challenge is under test (`daily_retry_offer_v2`): its events
 * carry `retry_offer_variant` and `exposure_n` (src/memberOffer.ts).
 */
export const MEMBER_OFFER_VERSION = 'in-place-1e'

// The gap above the mobile sheet. With it, every headline, its reasons, the plans and the button fit
// a 360 × 640 screen without scrolling.
const MOBILE_TOP = 24

export interface MemberOfferProps {
  /** The CTA surface that opened the offer. It picks the headline (see `offerVariantFor`). */
  surface: string
  /** What the call that opened the offer promised: the plan of that price opens selected. */
  promised?: MemberCallPromise | null
  /** The campaign on screen. At the end of a Daily Challenge run the offer shows its result. */
  season?: SeasonState | null
  config?: GameConfig | null
  onClose: () => void
  /** Starts the checkout of the selected plan. The account flow signs a signed-out player in first. */
  onCheckout: (intent: CheckoutIntent) => void
  /**
   * Starts a checkout by plan key: the yearly plan while it sells at the Black Friday price. Without
   * it the offer lists the regular plans only.
   */
  onCheckoutPlan?: (request: MembershipCheckoutRequest) => void
  /** Opens the full membership page with the same surface. */
  onSeeAllPlans: () => void
}

function finishedDailyRun(season: SeasonState | null | undefined, config: GameConfig | null | undefined) {
  if (!season || !config?.daily || !isRankedDaily(config)) return null
  if (season.phase !== 'champion' && season.phase !== 'eliminated' && season.phase !== 'failed') return null
  const record = userRecord(season)
  // The points of the run, as the final paper and the Daily ranking count them.
  return { number: config.daily, teamName: config.teamName, record, points: record.w * 3 + record.d }
}

// The in-place member offer: a modal on desktop, a bottom sheet on mobile. It opens where the
// player met the locked feature, names the reason, shows the real prices and starts the checkout
// of the selected plan in one tap. The server still enforces every member gate. The plans and
// their prices are the ones of the membership page: with the Black Friday open, the yearly plan
// carries the campaign price here too, and opens selected for a player whose call showed that price.
// An account that was a member reads the welcome-back headline in place of the surface's own, and
// finds the plan of its last payment selected (`useWelcomeBack`); the rest of the offer is the same.
// The second-attempt offer of the Daily Challenge is under test (src/memberOffer.ts): in the v2 arm
// its headline, the line with the player's score and its paragraph are others. The plans, the plan
// selected and the button are the same in both arms.
export function MemberOffer({ surface, promised = null, season, config, onClose, onCheckout, onCheckoutPlan, onSeeAllPlans }: MemberOfferProps) {
  const configured = billingConfigured()
  // The arm and the automatic openings seen, as they were when the offer opened.
  const [retryFields] = useState(() => dailyRetryOfferEventFields(surface))
  const choice = useMemberPlanChoice({
    scope: 'offer',
    surface: 'member_offer',
    offerVersion: MEMBER_OFFER_VERSION,
    context: { offer_surface: surface, ...retryFields },
    campaign: !!onCheckoutPlan,
    promised,
  })
  const welcomeBack = choice.welcomeBack.lapsed
  const surfaceOffer = offerVariantFor(surface)
  const daily = surfaceOffer.key === 'daily_retry' ? finishedDailyRun(season, config) : null
  const retryV2 = surfaceOffer.key === 'daily_retry' && dailyRetryOfferArm() === 'v2'
    ? dailyRetryOfferV2Copy(daily?.points)
    : null
  const offer = welcomeBack
    ? withWelcomeBackHeadline(retryV2 ?? surfaceOffer, choice.welcomeBack.seasons)
    : retryV2 ?? surfaceOffer
  const offerVariant = welcomeBack ? WELCOME_BACK_VARIANT : offer.key
  const selected = choice.selected
  const rows = memberComparison()
  const gains = OFFER_GAINS[offer.key].flatMap((id) => rows.filter((row) => row.id === id))
  const viewed = useRef(false)

  useEffect(() => {
    if (viewed.current) return
    viewed.current = true
    trackEvent('membership_offer_viewed', {
      surface,
      offer_variant: offerVariant,
      offer_version: MEMBER_OFFER_VERSION,
      member: false,
      billing_available: configured,
      ...retryFields,
    })
  }, [surface, offerVariant, configured, retryFields])

  // The trial plan selected: its own button, whatever the headline (the trial is the offer).
  const cta = offer.key === 'daily_retry' && !selected?.trial
    ? L('★ Virar membro e jogar de novo →', '★ Become a member and play again →', '★ Hazte miembro y juega de nuevo →')
    : selected ? `★ ${selected.cta}` : ''
  const canCheckout = configured && !!selected

  const picker = configured ? (
    <MemberPlanPicker
      layout="tiles"
      plans={choice.plans}
      selectedId={selected?.id ?? null}
      onSelect={choice.select}
      label={L('Planos de membro', 'Membership plans', 'Planes de miembro')}
    />
  ) : (
    <p className="member-offer-unavailable">
      {L('A assinatura não está disponível neste ambiente.', 'Membership is unavailable in this environment.', 'La suscripción no está disponible en este entorno.')}
    </p>
  )

  // On the website the plans sit in the fixed footer, right above the button: on a short phone the
  // reasons scroll and the selected plan, its price and the button stay in view. The store builds
  // keep the plans in the body, followed by the store price status and the subscription terms.
  const footer = (
    <div className="member-offer-foot">
      {!choice.native && picker}
      {canCheckout && (
        <>
          <button
            type="button"
            className="member-offer-cta"
            disabled={!selected.ready}
            onClick={(event) => {
              // Safari does not focus a button on a click, and the sheets of the purchase give the
              // focus back to what had it: after Back on the trial sheet it would be on the page.
              event.currentTarget.focus({ preventScroll: true })
              choice.buy({ onIntent: onCheckout, onPlan: onCheckoutPlan })
            }}
          >
            {cta}
          </button>
          {/* With the trial plan selected, its terms: when the card is charged and how to cancel. */}
          <p className={`member-offer-note${selected.trial ? ' member-trial-terms' : ''}`}>{memberPlanFootnote(selected, choice.trial)}</p>
        </>
      )}
      <div className="member-offer-links">
        <button type="button" className="member-offer-link" onClick={onSeeAllPlans}>
          {L('Ver todos os planos →', 'See all plans →', 'Ver todos los planes →')}
        </button>
        <button type="button" className="member-offer-link member-offer-dismiss" onClick={onClose}>
          {L('Agora não', 'Not now', 'Ahora no')}
        </button>
      </div>
    </div>
  )

  return (
    <OverlaySheet
      open
      onClose={onClose}
      desktop="modal"
      mobileTop={MOBILE_TOP}
      labelledBy="member-offer-title"
      className={`member-offer${daily ? ' member-offer--daily' : ''}`}
      footer={footer}
    >
      <header className="member-offer-strip">
        <span>
          {daily
            ? L(`Desafio do Dia #${daily.number} · fim de campanha`, `Daily Challenge #${daily.number} · campaign over`, `Desafío del Día #${daily.number} · fin de campaña`)
            : welcomeBack ? `★ ${welcomeBackKicker()}` : L('★ Membro 38-0', '★ 38-0 Member', '★ Miembro 38-0')}
        </span>
        <button type="button" className="member-offer-x" onClick={onClose} aria-label={L('Fechar oferta', 'Close offer', 'Cerrar oferta')}>✕</button>
      </header>
      <div className="member-offer-body" data-offer-variant={offer.key}>
        {daily && !retryV2 && (
          <div className="member-offer-result">
            <span>{L('Você', 'You', 'Tú')} · {daily.teamName}</span>
            <strong>{daily.record.w}-{daily.record.d}-{daily.record.l}</strong>
            <small>{L('vitórias · empates · derrotas', 'wins · draws · losses', 'victorias · empates · derrotas')}</small>
          </div>
        )}
        <h2 id="member-offer-title" className="member-offer-title" data-size={offerHeadlineSize(offer)}>
          {offer.headline} <em>{offer.accent}</em>
        </h2>
        {retryV2?.score && <p className="member-offer-score">{retryV2.score}</p>}
        <p className="member-offer-sub">{offer.sub}</p>
        {!daily && (
          <dl className="member-offer-gains">
            {gains.map((row) => (
              <div key={row.id}>
                <dt>{row.feature}</dt>
                <dd>{row.member}</dd>
              </div>
            ))}
          </dl>
        )}
        {choice.native && picker}
        {choice.native && selected && !selected.ready && <StorePriceStatus loading={choice.store.loading} retry={choice.store.retry} />}
        {choice.native && selected && <SubscriptionDisclosure cycle={selected.intent.cycle} />}
      </div>
    </OverlaySheet>
  )
}
