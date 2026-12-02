import { invalidateFriends } from './friendsStore'
import type { PushRoute } from './pushNotifications'

export interface PushTapTargets {
  notifications: () => void
  league: (leagueKey: string) => void
  /** The "Minhas ligas" tab of the Multiplayer lobby. */
  leagues: () => void
  multiplayer: () => void
  daily: () => void
  /** Minha assinatura (the 'subscription' screen). */
  subscription: () => void
}

/**
 * Opens what a tapped push is about. A push that leads to the notification center announces a
 * request the friends overview in memory has not seen (the store reloads it only on a few
 * screens), so that overview is reloaded: the center must list what the push announced, also when
 * it was already open.
 */
export function followPushRoute(route: PushRoute, open: PushTapTargets): void {
  if (route.screen === 'notifications') {
    invalidateFriends()
    open.notifications()
  } else if (route.screen === 'league') open.league(route.leagueKey)
  else if (route.screen === 'leagues') open.leagues()
  else if (route.screen === 'multiplayer') open.multiplayer()
  else if (route.screen === 'subscription') open.subscription()
  else open.daily()
}
