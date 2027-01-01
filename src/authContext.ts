import { createContext, useContext } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { BillingProvider } from './billing'
import type { SignInFailure } from './signInFailure'

export interface DeletionResult {
  ok: boolean
  error?: string
  stale?: boolean
  signedOut?: () => boolean
}

export interface AuthValue {
  ready: boolean // The session is resolved.
  paidResolved: boolean // The first profile request for the current user has resolved.
  membershipReady?: boolean // The profile query confirmed membership.
  session: Session | null
  userId: string | null
  isSessionCurrent?: () => boolean
  email: string | null
  isRegistered: boolean
  paid: boolean // unlocked all re-rolls (no ad gate) via purchase
  renewsAt: string | null // ISO date the membership renews or expires, null if unknown
  paidUntil?: string | null // explicit paid_until expiry; omitted by older standalone test providers
  patron: boolean // Patrono tier active (profiles.patron_until in the future); implies paid
  patronUntil?: string | null // explicit patron_until expiry
  lifetimeMember: boolean // the member clock holds the lifetime timestamp
  lifetimePatron: boolean // the patron clock holds the lifetime timestamp
  provider: BillingProvider | null // which billing provider this member is on (for cancel routing)
  subscriptionActive: boolean // provider says renewal is still active (vs canceled-but-still-paid)
  subscriptionCanceled?: boolean // recurring billing was explicitly canceled; false for one-off purchases
  // A paused Asaas card subscription that asaas-reactivate can resume: no other recurring rail charges
  // the account, the profile carries no PIX Automático authorization and the paid access ends after today
  // (src/profileBilling.ts). Omitted by older standalone test providers: no reactivation.
  subscriptionReactivatable?: boolean
  // An App Store / Google Play subscription that may still charge (src/storeSubscription.ts). The site
  // then sells the account no plan of its own: the store would keep charging next to it.
  storeSubscriptionRenews?: boolean
  // The end of the Patrono period that the App Store sold, null when the store subscription of the
  // account is not a Patrono one (src/storeSubscription.ts). Google Play sells no Patrono.
  storePatronUntil?: string | null
  discordId: string | null
  displayName: string | null
  displayNameChangedAt: string | null
  favoriteClub: string | null // club id from src/data/clubs.ts (profiles.favorite_club)
  favoriteClubPrompted: boolean // the player answered the favorite club prompt; true until the profile loads
  cloudEnabled: boolean
  wakeAuth: () => void
  // Sends the code. `reason` is the cause of a failure, in every sign-in below (src/signInFailure.ts).
  signInWithEmail: (email: string, captchaToken?: string) => Promise<{ ok: boolean; error?: string; reason?: SignInFailure }>
  // Six-digit OTP or longer store-review credential. isNewAccount (analytics only): first sign-in.
  verifyEmailCode: (email: string, token: string) => Promise<{ ok: boolean; error?: string; reason?: SignInFailure; isNewAccount?: boolean }>
  signInWithGoogle: () => Promise<{ ok: boolean; error?: string; reason?: SignInFailure }>
  signInWithApple: () => Promise<{ ok: boolean; error?: string; reason?: SignInFailure }>
  signOut: () => Promise<void>
  signingOut?: boolean // signOut is running for the account on screen
  // Deletes `account` only while it is the session of this client, with that session's own token.
  deleteAccount: (account: string | null, stillOpen?: () => boolean) => Promise<DeletionResult>
  refreshProfile: () => Promise<boolean> // resolves to the current paid state (for post-checkout polling)
  updateDisplayName: (displayName: string) => Promise<{ ok: boolean; error?: string; nextDisplayNameChangeAt?: string | null }>
  setFavoriteClub: (clubId: string | null) => Promise<{ ok: boolean; error?: string }> // null = skip or clear
}

// Safe default when there's no provider (e.g. a screen rendered standalone in a test): no account,
// not paid, cloud off — so consumers like <PaperInsert> behave exactly as the pre-accounts app did.
const FALLBACK_AUTH: AuthValue = {
  ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false,
  renewsAt: null, paidUntil: null, patron: false, patronUntil: null, lifetimeMember: false, lifetimePatron: false,
  provider: null, subscriptionActive: false, subscriptionCanceled: false, subscriptionReactivatable: false, storeSubscriptionRenews: false, storePatronUntil: null,
  discordId: null, displayName: null, displayNameChangedAt: null,
  favoriteClub: null, favoriteClubPrompted: true,
  cloudEnabled: false,
  wakeAuth: () => {},
  signInWithEmail: async () => ({ ok: false, error: 'no-provider' }),
  verifyEmailCode: async () => ({ ok: false, error: 'no-provider' }),
  signInWithGoogle: async () => ({ ok: false, error: 'no-provider' }),
  signInWithApple: async () => ({ ok: false, error: 'no-provider' }),
  signOut: async () => {},
  deleteAccount: async () => ({ ok: false, error: 'no-provider' }),
  refreshProfile: async () => false,
  updateDisplayName: async () => ({ ok: false, error: 'no-provider' }),
  setFavoriteClub: async () => ({ ok: false, error: 'no-provider' }),
}

export const AuthCtx = createContext<AuthValue | null>(null)

export function useAuth(): AuthValue {
  return useContext(AuthCtx) ?? FALLBACK_AUTH
}
