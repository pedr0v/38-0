import type { AuthValue } from './authContext'
import { billingConfigured, patronCardAvailable, wooviPixAvailable } from './billing'
import { L } from './i18n'
import type { MultiplayerRoomStatus } from './multiplayer'
import { isNativeExperience, nativeStoreProvider } from './native'
import { nativeBillingConfigured, nativePatronBillingConfigured } from './nativeBilling'

// The Patrono offer outside the plans page: where the tier sells, and the calls that lead to its
// section of the plans page from the places where a player meets a Patrono perk (a Patrono lock of
// the profile customizer, the locked frames of the season there, the room card of a Patrono).

/**
 * A membership CTA surface that starts with this prefix is a call for the Patrono tier: the plans
 * page opens its Patrono section and brings it into view (`isPatronCallSurface`).
 */
export const PATRON_CALL_PREFIX = 'patron_'

/** The "Ver como ter" button next to the Patrono lock message of the profile customizer. */
export const PATRON_CUSTOMIZER_LOCK_SURFACE = 'patron_customizer_lock'
/** The "Ver como ter" button on the room card of a player who is a Patrono. */
export const PATRON_ROOM_CARD_SURFACE = 'patron_room_card'
/** The "Ver como ter" button under the locked frames of the season in the profile customizer. */
export const PATRON_SEASON_FRAMES_SURFACE = 'patron_season_frames'
/** The "Ver como ter" button of the locked kit section (shirt pattern and colors) of the profile customizer. */
export const PATRON_CLUB_KITS_SURFACE = 'patron_club_kits_lock'
/** The calls of the profile customizer: each one opens the plans page by its own surface. */
export type PatronCustomizerSurface = typeof PATRON_CUSTOMIZER_LOCK_SURFACE | typeof PATRON_SEASON_FRAMES_SURFACE | typeof PATRON_CLUB_KITS_SURFACE
/** The "Ver como ter" button of the locked career statistics screen (and its row in the account drawer). */
export const PATRON_CAREER_STATS_SURFACE = 'patron_career_stats'
/** The "Ver como ter" button of the archive of past Daily Challenges, and its start-time re-check. */
export const PATRON_DAILY_ARCHIVE_SURFACE = 'patron_daily_archive_lock'
/** The "Ver como ter" buttons of the Daily rematch: the rematches screen and the final paper of a ranked Daily. */
export const PATRON_DAILY_REMATCH_SURFACE = 'patron_daily_rematch_lock'
/** The "Ver como ter" button beside the locked Patrono print of the headline card, on a final paper. */
export const PATRON_HD_CARD_SURFACE = 'patron_hd_card_lock'
/** The "Ver como ter" button of the Daily streak card of the trophy room (the streak shield). */
export const PATRON_STREAK_SHIELD_SURFACE = 'patron_streak_shield_lock'

/** The "Ver como ter" button of the locked free draft (practice), opened from the Home. */
export const PATRON_FREE_DRAFT_SURFACE = 'patron_free_draft_lock'

/** True when the surface that opened the plans page is a call for the Patrono tier. */
export function isPatronCallSurface(surface: string | null | undefined): boolean {
  return typeof surface === 'string' && surface.startsWith(PATRON_CALL_PREFIX)
}

/**
 * The text of a call for the Patrono tier. It names no price, no payment and no plan change: the
 * plans page says how the tier is bought on this platform.
 */
export function patronCallLabel(): string {
  return L('Ver como ter', 'See how to get it', 'Ver cómo tenerlo')
}

type PatronOfferAccount = Pick<AuthValue,
  'paid' | 'patron' | 'lifetimeMember' | 'lifetimePatron' | 'provider' | 'subscriptionActive' | 'subscriptionCanceled' | 'storeSubscriptionRenews'>

/**
 * True when the membership renews on the website: card (Asaas, AbacatePay, Stripe) or PIX Automático.
 * Stripe sends the profile no renewal flag, so a paying Stripe account renews, as the server's rail
 * says (`membership_subscription_rail`, 0118).
 */
export function renewsOnWebsite(auth: Pick<AuthValue, 'provider' | 'subscriptionActive' | 'subscriptionCanceled'>): boolean {
  if (!auth.provider || auth.provider === 'apple' || auth.provider === 'google') return false
  return auth.provider === 'stripe' ? !auth.subscriptionCanceled : auth.subscriptionActive
}

export interface PatronOfferGate {
  /**
   * A member whose subscription renews on the website gets no store Patrono inside the apps: it
   * would be a second subscription on top of the website one, both charging, and the server keeps
   * only the longer clock, which muddles a refund. The plans page says where the plan changes
   * instead (lead's decision B, t_ef74ae7d).
   */
  webRenewalInApp: boolean
  /**
   * The other way round: on the website, an account whose App Store or Google Play subscription
   * still renews buys no website plan of its own (Patrono, the lifetime promo): the store would keep
   * charging next to it, and the checkouts refuse it (0184). Gifts still sell. The plans page says
   * where the plan changes instead.
   */
  storeRenewalOnWeb: boolean
  /** The Patrono tier sells to this account on this platform. */
  sold: boolean
}

/**
 * Where the Patrono tier sells, for this account on this platform: the one rule behind the Patrono
 * section of the plans page and behind every call that leads to it. Patrono sells by card outside
 * Brazil too, so the website gate is wider than PIX; inside the apps only the App Store has the
 * products (`nativePatronBillingConfigured`), so the Android app sells none.
 */
export function patronOfferGate(auth: PatronOfferAccount): PatronOfferGate {
  const native = isNativeExperience() || nativeBillingConfigured() || !!nativeStoreProvider()
  const webRenewalInApp = native && auth.paid && !auth.patron && !auth.lifetimeMember && !auth.lifetimePatron
    && renewsOnWebsite(auth)
  const storeRenewalOnWeb = !native && auth.storeSubscriptionRenews === true
  const sold = !webRenewalInApp && !storeRenewalOnWeb && (native
    ? nativePatronBillingConfigured() && billingConfigured()
    : billingConfigured() && (wooviPixAvailable() || patronCardAvailable()))
  return { webRenewalInApp, storeRenewalOnWeb, sold }
}

/** True when the plans page has a Patrono section for this account to land on. */
export function patronOfferAvailable(auth: PatronOfferAccount): boolean {
  return patronOfferGate(auth).sold
}

/**
 * True when a call for the Patrono tier may show to this account: the account is known, it is not a
 * Patrono and the plans page has the section the call leads to. A visitor without an account gets
 * the call too; the sign-in happens at the checkout.
 *
 * "Known" takes two answers. `ready` says only that the session is resolved; the tier comes with the
 * profile, which is read after it (`paidResolved`, true at once for a visitor, who has no profile).
 * Between the two a Patrono reads as "not a Patrono", for seconds on a slow network, so the call
 * waits for both: a Patrono never sees it for an instant.
 */
export function patronCallAvailable(auth: PatronOfferAccount & Pick<AuthValue, 'ready' | 'paidResolved'>): boolean {
  return auth.ready && auth.paidResolved && !auth.patron && patronOfferAvailable(auth)
}

/**
 * True while the room card of a Patrono must keep its call button back. The button leaves the room
 * for the plans page, and leaving in the middle of a draft can cost the seat, so it shows only in
 * the lobby and on the results: never while the room drafts, waits for a round or plays one, and
 * not while a finished room still plays the broadcast of its last round on this screen
 * (`broadcastPlaying`). The line that says what a Patrono has stays.
 */
export function patronRoomCallHeld(status: MultiplayerRoomStatus, broadcastPlaying: boolean): boolean {
  if (status === 'lobby') return false
  return status !== 'finished' || broadcastPlaying
}
