import { useId } from 'react'
import { L } from '../i18n'
import { useMemberCallSlot } from '../memberCallSlot'
import { dailyRetryCallCopy, offerVariantFor } from '../membershipCopy'
import { isNativeExperience } from '../native'

export function titleWinOfferCopy() {
  const offer = offerVariantFor('title_win')
  return {
    kicker: L('★ próximo desafio', '★ next challenge', '★ próximo desafío'),
    headline: `${offer.headline} ${offer.accent}`,
    body: offer.sub,
  }
}

interface Props {
  kicker: string
  headline: string
  body?: string
  onClick: () => void
}

export function CampaignMembershipOffer({ kicker, headline, body, onClick }: Props) {
  // The member call of the screen a campaign ends on (website): the header button and the house
  // ads give way to it. The store apps keep their header button next to it.
  useMemberCallSlot('page', !isNativeExperience())
  return (
    <div className="title-win-upsell">
      <div>
        <span className="title-win-upsell-kicker">{kicker}</span>
        <strong>{headline}</strong>
        {body && <p>{body}</p>}
      </div>
      <button type="button" className="btn green" onClick={onClick}>
        {L('Ver benefícios de membro', 'See member benefits', 'Ver beneficios de miembro')} →
      </button>
    </div>
  )
}

/**
 * "Jogar de novo": the main action of the final paper of a lost Daily Challenge run, for a free
 * player in the v2 arm of the offer test (src/memberOffer.ts). It takes the place of the offer card
 * of that paper and, like the card, it is the member call of the screen. The click opens the
 * second-attempt offer; the line under the button says the attempt is a member's.
 */
export function DailyRetryAction({ onClick }: { onClick: () => void }) {
  useMemberCallSlot('page', !isNativeExperience())
  const lineId = useId()
  return (
    <div className="daily-retry-action">
      <button type="button" className="btn green" aria-describedby={lineId} onClick={onClick}>
        <span aria-hidden="true">★ </span>{L('Jogar de novo', 'Play again', 'Jugar de nuevo')}
      </button>
      <p id={lineId}>{dailyRetryCallCopy()}</p>
    </div>
  )
}
