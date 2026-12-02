import { useAuth } from '../authContext'
import { dailyRematchLockText } from '../dailyRematch'
import { L } from '../i18n'
import { PATRON_DAILY_REMATCH_SURFACE } from '../patronOffer'
import { MembershipBadge } from './MembershipBadge'
import { PatronPerkCall } from './PatronPerkCall'
import './DailyRematchPaper.css'

interface Props {
  /** Opens the rematches screen, where a Patrono picks the friend. */
  onOpen?: () => void
  /** Opens the plans page for a CTA surface. */
  onUpsell?: (surface: string) => void
}

/**
 * The Daily rematch on the final paper of a ranked Daily: a Patrono goes to the rematches screen to
 * challenge a friend on the Daily just played; everybody else reads what the perk is, with the
 * PATRONO badge and the call for the tier. Nothing shows until the profile of a signed-in account
 * is in, so a Patrono never sees the lock for an instant.
 */
export function DailyRematchEntry({ onOpen, onUpsell }: Props) {
  const auth = useAuth()
  if (!auth.ready || !auth.paidResolved) return null
  if (auth.patron) {
    if (!onOpen) return null
    return (
      <div className="daily-rematch-entry">
        <button type="button" className="btn mini daily-rematch-entry-open" onClick={onOpen}>
          {L('Revanche com um amigo →', 'Rematch with a friend →', 'Revancha con un amigo →')}
        </button>
      </div>
    )
  }
  return (
    <div className="daily-rematch-entry is-locked">
      <p>
        <MembershipBadge tier="patron" />
        {dailyRematchLockText()}
      </p>
      <PatronPerkCall surface={PATRON_DAILY_REMATCH_SURFACE} onUpsell={onUpsell} />
    </div>
  )
}
