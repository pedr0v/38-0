import { trackEvent } from '../analytics'
import { useAuth } from '../authContext'
import { leaguePatronCallLabel, MULTIPLAYER_LEAGUE_PATRON_SURFACE } from '../multiplayerLeagues'
import { patronCallAvailable } from '../patronOffer'

interface Props {
  className: string
  /** Opens the plans page for a CTA surface. Without it the call has nowhere to lead and stays out. */
  onUpsell?: (surface: string) => void
}

/**
 * The "Ver o Patrono" call of the league screens: the locked create card, the frozen league banner
 * and the owner tools. It prints no price and sells nothing; it opens the plans page on the Patrono
 * section. It shows only where a call for the tier may show to this account
 * (`patronCallAvailable`, which also waits for the profile of a signed-in account).
 */
export function LeaguePatronCall({ className, onUpsell }: Props) {
  const auth = useAuth()
  if (!onUpsell || !patronCallAvailable(auth)) return null
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        trackEvent('membership_cta_clicked', { surface: MULTIPLAYER_LEAGUE_PATRON_SURFACE, action: 'see_patron' })
        onUpsell(MULTIPLAYER_LEAGUE_PATRON_SURFACE)
      }}
    >
      {leaguePatronCallLabel()}
    </button>
  )
}
