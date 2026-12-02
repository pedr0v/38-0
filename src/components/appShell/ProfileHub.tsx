import type { Lang } from '../../i18n'
import type { MemberUpsell } from '../../memberCallPrice'
import { ProfileHubPhone } from './ProfileHubPhone'

export interface ProfileHubProps {
  lang: Lang
  onLang: (lang: Lang) => void
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  /** The account drawer: sign in, or the account of a signed-in player. */
  onAccount: () => void
  /** The App-level upsell handler, as the site header calls it. */
  onUpsell: MemberUpsell
  onSubscription: () => void
  onPlayer: () => void
  onFriends: () => void
  onTrophies: () => void
  /** Present only while the Squad Bank is launched. */
  onSquadBank?: () => void
  /** Unused since the hub of phase 1 left: the bell of the header and the Avisos of the rail open them. */
  onNotifications: () => void
  friendsWaiting?: number
  /** Unused since the hub of phase 1 left (see onNotifications). */
  notificationsUnread?: number
}

/**
 * The first screen of the Perfil tab, in the app shell only (App renders it while the shell is on).
 * The tab of the new design (ProfileHubPhone, mobile rework phase 4): on a phone in one column,
 * beside the side rail of a desktop in two (desktop rework, D3).
 */
export function ProfileHub(props: ProfileHubProps) {
  return <ProfileHubPhone {...props} />
}
