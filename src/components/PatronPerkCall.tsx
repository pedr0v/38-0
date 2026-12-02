import { trackEvent } from '../analytics'
import { useAuth } from '../authContext'
import { isPatronCallSurface, patronCallAvailable, patronCallLabel } from '../patronOffer'

interface Props {
  /** A `patron_` surface of src/patronOffer.ts: the plans page opens on its Patrono section. */
  surface: string
  className?: string
  /** Opens the plans page for a CTA surface. Without it the call has nowhere to lead and stays out. */
  onUpsell?: (surface: string) => void
}

/**
 * The "Ver como ter" button next to a perk only a Patrono has: the lock of a screen, a list row or
 * a share option. It prints no price and sells nothing; it opens the plans page on the Patrono
 * section. It shows only where the tier sells to this account (`patronCallAvailable`), and only
 * once the profile of a signed-in account is in (`paidResolved`): until then a Patrono reads as
 * "not a Patrono", and would see the call for a moment. The lock itself (what the perk is, the
 * PATRONO badge) belongs to the screen and stays when the call is out.
 */
export function PatronPerkCall({ surface, className = 'btn mini green', onUpsell }: Props) {
  const auth = useAuth()
  if (!onUpsell || !isPatronCallSurface(surface) || !auth.paidResolved || !patronCallAvailable(auth)) return null
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        trackEvent('membership_cta_clicked', { surface, action: 'see_patron' })
        onUpsell(surface)
      }}
    >
      {patronCallLabel()}
    </button>
  )
}
