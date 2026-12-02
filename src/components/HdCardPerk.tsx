import { useAuth } from '../authContext'
import { L } from '../i18n'
import { PATRON_HD_CARD_SURFACE } from '../patronOffer'
import { MembershipBadge } from './MembershipBadge'
import { PatronPerkCall } from './PatronPerkCall'

interface Props {
  /** Opens the plans page for a CTA surface: the lock leads there through the shared call. */
  onUpsell?: (surface: string) => void
}

/**
 * The line under the "save the headline" button of a final paper, about the print of the card
 * (`buildHeadlineCard` in src/share.ts). A Patrono reads that the card is already the Patrono
 * print. Everybody else keeps the standard card and reads what the Patrono gets, with the call to
 * the plans page. The line waits for the account: until the profile of a signed-in account is in,
 * a Patrono reads as "not a Patrono" and would see the lock for a moment.
 */
export function HdCardPerk({ onUpsell }: Props) {
  const auth = useAuth()
  if (!auth.ready || !auth.paidResolved) return null
  return (
    <div className={`hd-card-perk ${auth.patron ? 'is-unlocked' : 'is-locked'}`}>
      <MembershipBadge tier="patron" />
      <span className="hd-card-perk-text">
        {auth.patron
          ? L('Card em alta qualidade, sem marca', 'High-quality card, no watermark', 'Tarjeta en alta calidad, sin marca')
          : L('Card em alta qualidade, sem marca d\'água', 'High-quality card with no watermark', 'Tarjeta en alta calidad, sin marca de agua')}
      </span>
      {!auth.patron && <PatronPerkCall surface={PATRON_HD_CARD_SURFACE} className="btn mini green hd-card-perk-call" onUpsell={onUpsell} />}
    </div>
  )
}
