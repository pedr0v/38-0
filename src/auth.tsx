import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { App as CapacitorApp } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { failureCause } from './backendStatus'
import { CLIENT_LOADED } from './clientLoaded'
import { cloudEnabled, getSupabase, type InvokeAnswer } from './lib/supabase'
import { syncTrophyRoom, pushTrophyRoom } from './cloud'
import { RECORDS_CHANGED } from './records'
import { AuthCtx, type AuthValue } from './authContext'
import type { BillingProvider } from './billing'
import { getLang } from './i18n'
import { isNativeApp, NATIVE_APP_BUILD, NATIVE_AUTH_REDIRECT } from './native'
import { setOtaHold } from './ota'
import { NATIVE_PURCHASE_SYNCED, nativeBillingConfigured, nativeStoreBusy, setNativeStoreUserId, syncNativePurchases, takeSubscriptionScreenReturn } from './nativeBilling'
import { nativeForegroundSync } from './nativeForegroundSync'
import { setActiveStorageUser } from './storageScope'
import { claimAnonymousGameProgress } from './persistence'
import { billingStateFromProfile } from './profileBilling'
import { storePatronPeriodEnd, storeSubscriptionRenews } from './storeSubscription'
import { isLifetimeUntil } from './membershipTiers'
import { saveFavoriteClub } from './favoriteClub'
import { claimPendingReferral, clearPendingReferral, prepareReferralSignup } from './referrals'
import { forgetPushDevice } from './pushNotifications'
import { ANALYTICS_OPT_OUT_KEY } from './posthog'
import { syncAnalyticsOptOut } from './analyticsOptOutSync'
import { reviewSignInFailure, signInFailure, thrownSignInFailure } from './signInFailure'
import { clearPendingOAuth, isNewAccount, rememberPendingOAuth, trackOAuthCompletedOnce } from './analytics'
import { onTabReturn } from './tabReturn'

// The email is not a secret; only the fixed reviewer code is. Native builds skip the inbox send for
// this account because App Review cannot access our mailbox. The longer code is verified server-side.
const STORE_REVIEW_EMAIL = 'review@38zero.com.br'

// The page stops waiting for the file of the client after this long and opens signed out. The account
// still shows when the file comes.
const BOOT_WAIT_MS = 10_000
// After a boot that failed, the file is asked for again after each of these waits.
const BOOT_RETRY_WAITS_MS = [3_000, 15_000, 60_000]

// The profiles table has no generated types, so its row is read as unknown.
type ProfileAnswer = { data: unknown; error: { code?: string } | null }

// A text column of the profile row. A value of another type reads as absent: the screens call string
// methods on these, and one wrong value would otherwise take the whole app down after sign-in.
function profileText(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

// A date column of the profile row. Text that does not parse reads as absent too: an unreadable
// paid_until must not take a member's access away (fail open), and no screen gets a date it cannot show.
function profileDate(value: unknown): string | null {
  const text = profileText(value)
  return text !== null && Number.isFinite(Date.parse(text)) ? text : null
}

function paramsFromUrl(url: string): URLSearchParams {
  const u = new URL(url)
  return new URLSearchParams(u.search)
}

function isNativeAuthRedirectUrl(url: string): boolean {
  try {
    const received = new URL(url)
    const expected = new URL(NATIVE_AUTH_REDIRECT)
    return received.protocol === expected.protocol &&
      received.host === expected.host &&
      received.pathname === expected.pathname
  } catch {
    return false
  }
}

/** Where the Supabase client keeps its session: `sb-<project>-auth-token`. */
const isAuthKey = (key: string) => key.startsWith('sb-') && key.endsWith('-auth-token')

function storedAuthKeys(): string[] {
  if (!cloudEnabled || typeof localStorage === 'undefined') return []
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    return keys.filter((key): key is string => !!key && isAuthKey(key) && !!localStorage.getItem(key))
  } catch {
    return []
  }
}

function hasStoredAuthSession(): boolean {
  return storedAuthKeys().length > 0
}

/** Removes the stored session of `account`. One of any other account stays. */
function dropStoredSession(account: string): void {
  for (const key of storedAuthKeys()) {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? 'null') as { user?: { id?: string } } | null
      if (stored?.user?.id === account) localStorage.removeItem(key)
    } catch (e) {
      // Only the kind of error: a parse error can quote the stored text.
      console.warn('[auth] stored session not removed:', e instanceof Error ? e.name : typeof e)
    }
  }
}

/** The logout found no session to end: already signed out, or the account was deleted. */
function isSessionOver(failure: unknown): boolean {
  const { name, status } = failure as { name?: string; status?: number }
  return name === 'AuthSessionMissingError' || status === 401 || status === 403 || status === 404
}

function shouldBootAuthNow(): boolean {
  if (!cloudEnabled) return false
  if (hasStoredAuthSession() || isNativeApp()) return true
  if (typeof location === 'undefined') return false
  const path = location.pathname.replace(/\/+$/, '')
  const params = new URLSearchParams(location.search)
  return path === '/admin/members' ||
    params.has('paid') ||
    params.has('account') ||
    params.has('discord') ||
    params.has('code')
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // With no Supabase configured, or no saved auth session, the app can boot localStorage-only.
  // Real Auth starts lazily when the user logs in or when a saved session exists.
  const initialAuthBoot = shouldBootAuthNow()
  const [authBootRequested, setAuthBootRequested] = useState(initialAuthBoot)
  const [ready, setReady] = useState(!cloudEnabled || !initialAuthBoot)
  const [session, setSession] = useState<Session | null>(null)
  const [sessionResolved, setSessionResolved] = useState(!initialAuthBoot)
  const [paid, setPaid] = useState(false)
  const [paidResolved, setPaidResolved] = useState(false)
  const [membershipReady, setMembershipReady] = useState(false)
  const paidRef = useRef(false)
  const profileRequestRef = useRef(0)
  const appliedProfileRequestRef = useRef(0)
  const [renewsAt, setRenewsAt] = useState<string | null>(null)
  const [paidUntil, setPaidUntil] = useState<string | null>(null)
  const [patron, setPatron] = useState(false)
  const [patronUntil, setPatronUntil] = useState<string | null>(null)
  const [provider, setProvider] = useState<BillingProvider | null>(null)
  const [subscriptionActive, setSubscriptionActive] = useState(false)
  const [subscriptionCanceled, setSubscriptionCanceled] = useState(false)
  const [subscriptionReactivatable, setSubscriptionReactivatable] = useState(false)
  const [storeRenews, setStoreRenews] = useState(false)
  const [storePatronUntil, setStorePatronUntil] = useState<string | null>(null)
  const [discordId, setDiscordId] = useState<string | null>(null)
  const [displayName, setDisplayName] = useState<string | null>(null)
  const [displayNameChangedAt, setDisplayNameChangedAt] = useState<string | null>(null)
  const [favoriteClub, setFavoriteClubState] = useState<string | null>(null)
  // True until a loaded profile proves the player never answered, so the prompt never flashes.
  const [favoriteClubPrompted, setFavoriteClubPrompted] = useState(true)
  // A local answer wins over a slower profile read that started before the RPC.
  const favoriteClubAnsweredRef = useRef(false)
  const userId = session?.user?.id ?? null
  useEffect(() => {
    if (userId) void claimPendingReferral().catch((error) => console.warn('[referral] claim failed', error))
  }, [userId])
  const identityRef = useRef<string | null>(null)
  const profileGenerationRef = useRef(0)
  // Auth events can cross two accounts before React commits a single render.
  const [generation, setGeneration] = useState(0)
  const isSessionCurrent = useCallback(() =>
    identityRef.current === userId && profileGenerationRef.current === generation, [userId, generation])
  // The generation that is signing out. Another session has another one, so it never shows as leaving.
  const [leavingGeneration, setLeavingGeneration] = useState<number | null>(null)
  // profiles.analytics_opt_out of the signed-in account (0172); undefined until a profile read.
  const analyticsOptOutRef = useRef<boolean | undefined>(undefined)
  const analyticsOptOutSyncRef = useRef<Promise<void>>(Promise.resolve())

  // Copies this browser's "do not send usage statistics" choice to the account, so the PostHog
  // events the server sends about it (memberships, divisions) honor it too. Runs after the first
  // profile read of each sign-in or page load, and when the privacy page changes the choice in
  // another tab. Chained: two runs never write the same account at once.
  const syncAnalyticsChoice = useCallback((uid: string) => {
    analyticsOptOutSyncRef.current = analyticsOptOutSyncRef.current.then(async () => {
      if (identityRef.current !== uid) return
      const accountOptOut = await syncAnalyticsOptOut(uid, analyticsOptOutRef.current)
      if (identityRef.current === uid) analyticsOptOutRef.current = accountOptOut
    }).catch((e) => console.warn('[auth] analytics opt-out sync failed:', e))
  }, [])

  const clearProfileState = useCallback(() => {
    setPaid(false)
    setPaidResolved(false)
    paidRef.current = false
    setMembershipReady(false)
    setRenewsAt(null)
    setPaidUntil(null)
    setPatron(false)
    setPatronUntil(null)
    setProvider(null)
    setSubscriptionActive(false)
    setSubscriptionCanceled(false)
    setSubscriptionReactivatable(false)
    setStoreRenews(false)
    setStorePatronUntil(null)
    setDiscordId(null)
    setDisplayName(null)
    setDisplayNameChangedAt(null)
    setFavoriteClubState(null)
    setFavoriteClubPrompted(true)
    favoriteClubAnsweredRef.current = false
    analyticsOptOutRef.current = undefined
  }, [])

  const adoptSession = useCallback((next: Session | null) => {
    const nextUserId = next?.user?.id ?? null
    if (identityRef.current !== nextUserId) {
      if (identityRef.current === null && nextUserId) claimAnonymousGameProgress(nextUserId)
      identityRef.current = nextUserId
      profileGenerationRef.current += 1
      setGeneration(profileGenerationRef.current)
      setActiveStorageUser(nextUserId)
      clearProfileState()
    }
    setSessionResolved(true)
    setSession(next)
    // Apple / Google sign-in started before the redirect: auth_completed once the session is back.
    trackOAuthCompletedOnce(next?.user)
  }, [clearProfileState])

  const wakeAuth = useCallback(() => {
    if (!cloudEnabled) return
    setAuthBootRequested((requested) => {
      if (!requested) {
        setReady(false)
        setSessionResolved(false)
      }
      return true
    })
  }, [])

  // Profiles are created by the auth.users database trigger. Browser clients only read their row;
  // allowing them to insert it would let a new account choose privileged membership columns.
  // select('*') so it still works if the renews_at column hasn't been added yet (degrades to null).
  const loadProfile = async (uid: string): Promise<boolean> => {
    if (identityRef.current !== uid) return false
    const generation = profileGenerationRef.current
    const request = ++profileRequestRef.current
    const supabase = await getSupabase()
    if (!supabase) return false
    const answer: ProfileAnswer = await supabase.from('profiles').select('*').eq('id', uid).maybeSingle()
    const { data, error } = answer
    // Never let a slow request for account A commit profile/entitlement data after account B signs in.
    if (identityRef.current !== uid || profileGenerationRef.current !== generation || request < appliedProfileRequestRef.current) return false
    setPaidResolved(true)
    if (error || !data || typeof data !== 'object') {
      console.warn('[auth] profile unavailable:', error?.code ?? (data ? 'malformed-profile' : 'missing-profile'))
      return paidRef.current
    }
    const row = data as Record<string, unknown>
    // Membership is time-boxed (paid_until): a member only counts as paid while it's in the future.
    // Stripe members have no paid_until (null → never expires here), so they're unaffected.
    appliedProfileRequestRef.current = request
    // Before migration 0172 the column does not exist: unknown.
    analyticsOptOutRef.current = typeof row.analytics_opt_out === 'boolean' ? row.analytics_opt_out : undefined
    const until = profileDate(row.paid_until)
    const isPaid = !!row.paid && (!until || new Date(until).getTime() > Date.now())
    setPaid(isPaid)
    paidRef.current = isPaid
    setMembershipReady(true)
    setRenewsAt(profileDate(row.renews_at) ?? until)
    setPaidUntil(until)
    // Patrono is a second, additive clock: active only while patron_until is in the future.
    const patronAt = profileDate(row.patron_until)
    const isPatron = isPaid && !!patronAt && new Date(patronAt).getTime() > Date.now()
    setPatron(isPatron)
    setPatronUntil(patronAt)
    setDiscordId(profileText(row.discord_id))
    setDisplayName(profileText(row.display_name))
    setDisplayNameChangedAt(profileText(row.display_name_changed_at))
    // Before migration 0120 the columns do not exist. Then the app does not ask.
    if (!favoriteClubAnsweredRef.current) {
      setFavoriteClubState(profileText(row.favorite_club))
      setFavoriteClubPrompted(!('favorite_club_prompted_at' in row) || !!row.favorite_club_prompted_at)
    }
    const billing = billingStateFromProfile(
      row,
      isPaid,
      row.native_subscription_renews !== false,
    )
    setProvider(billing.provider)
    setSubscriptionActive(billing.subscriptionActive)
    setSubscriptionCanceled(billing.subscriptionCanceled)
    setSubscriptionReactivatable(billing.subscriptionReactivatable)
    setStoreRenews(storeSubscriptionRenews(row, isPaid))
    setStorePatronUntil(storePatronPeriodEnd(row))
    return isPaid
  }

  const refreshProfile = async (): Promise<boolean> => {
    if (userId) return loadProfile(userId)
    const supabase = await getSupabase()
    if (!supabase) return false
    const { data } = await supabase.auth.getSession()
    const s = data.session
    if (!s?.user?.id) return false
    adoptSession(s)
    return loadProfile(s.user.id)
  }

  // Boot: resolve the current session, then keep it in sync.
  useEffect(() => {
    if (!cloudEnabled) return
    if (!authBootRequested) {
      setReady(true)
      return
    }
    let active = true
    let connected = false
    let failures = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    let unsubscribe: (() => void) | null = null
    let removeUrlListener: (() => void) | null = null
    const stopWaiting = setTimeout(() => setReady(true), BOOT_WAIT_MS)
    const connect = (supabase: SupabaseClient | null) => {
      if (!active || connected) return
      connected = true
      clearTimeout(stopWaiting)
      clearTimeout(retry)
      if (!supabase) {
        setReady(true)
        return
      }
      const handleAuthUrl = async (url: string) => {
        try {
          if (!isNativeAuthRedirectUrl(url)) return
          const params = paramsFromUrl(url)
          const error = params.get('error') ?? params.get('error_code')
          if (error) throw new Error(error)
          const code = params.get('code')
          if (!code) return
          await supabase.auth.exchangeCodeForSession(code)
          if (isNativeApp()) await Browser.close().catch(() => {})
        } catch (e) {
          console.error('[auth] native callback failed:', e)
        } finally {
          // Released on every outcome, including a rejected or malformed callback: a sign-in the
          // user abandoned must not leave the device unable to take updates.
          setOtaHold('auth', false)
        }
      }
      void supabase.auth.getSession()
        .then(({ data }) => {
          if (!active) return
          adoptSession(data.session)
          setReady(true)
        })
        .catch((e) => {
          if (!active) return
          console.warn('[auth] session boot failed:', e)
          setReady(true)
        })
      const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
        adoptSession(s)
        setReady(true)
      })
      unsubscribe = () => sub.subscription.unsubscribe()
      if (isNativeApp()) {
        void CapacitorApp.addListener('appUrlOpen', ({ url }) => { void handleAuthUrl(url) })
          .then((h) => {
            if (!active) {
              void h.remove()
              return
            }
            removeUrlListener = () => { void h.remove() }
          })
        void CapacitorApp.getLaunchUrl()
          .then((launch) => {
            if (!active || !launch?.url) return
            void handleAuthUrl(launch.url)
          })
      }
    }
    const boot = () => {
      void getSupabase().then(connect).catch((e) => {
        if (!active) return
        console.warn('[auth] supabase boot failed:', e)
        setReady(true)
        if (!connected && failures < BOOT_RETRY_WAITS_MS.length) retry = setTimeout(boot, BOOT_RETRY_WAITS_MS[failures++])
      })
    }
    // Another caller can load the client between the tries, for example the next tap on "Sign in".
    window.addEventListener(CLIENT_LOADED, boot)
    boot()
    return () => {
      if (!active) return
      active = false
      clearTimeout(stopWaiting)
      clearTimeout(retry)
      window.removeEventListener(CLIENT_LOADED, boot)
      unsubscribe?.()
      removeUrlListener?.()
    }
  }, [authBootRequested, adoptSession])

  // Another tab removed the stored session. After a logout call that failed, the client tells the
  // other tabs nothing, so this one would keep showing the account. The storage is read again: a
  // late notice must not sign out an account stored since. A null key is a localStorage.clear().
  useEffect(() => {
    if (!userId) return
    const onStorage = (event: StorageEvent) => {
      const removed = event.key === null || (isAuthKey(event.key) && event.newValue === null)
      if (removed && !hasStoredAuthSession()) adoptSession(null)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [userId, adoptSession])

  // When a user appears: load their profile and merge the trophy room once per user id.
  const trophySyncState = useRef(new Map<string, 'syncing' | 'complete'>())
  useEffect(() => {
    setNativeStoreUserId(userId)
    if (!userId) { trophySyncState.current.clear(); return }
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      void (async () => {
        await loadProfile(userId)
        if (!cancelled) syncAnalyticsChoice(userId)
        if (!cancelled && nativeBillingConfigured()) {
          await syncNativePurchases(userId).catch((e) => console.warn('[auth] native purchase sync failed:', e))
          if (!cancelled) await loadProfile(userId)
        }
      })().catch((e) => console.warn('[auth] profile load failed:', e))
    })
    if (!trophySyncState.current.has(userId)) {
      trophySyncState.current.set(userId, 'syncing')
      void syncTrophyRoom(userId)
        .then((result) => {
          if (result?.ok) trophySyncState.current.set(userId, 'complete')
          else trophySyncState.current.delete(userId)
        })
        .catch((e) => {
          trophySyncState.current.delete(userId)
          console.warn('[auth] trophy room sync failed:', e)
        })
    }
    return () => { cancelled = true }
  }, [userId, generation, syncAnalyticsChoice])

  useEffect(() => {
    if (!userId || !nativeBillingConfigured()) return
    const onNativePurchaseSynced = () => {
      void loadProfile(userId).catch((e) => console.warn('[auth] profile load failed:', e))
    }
    window.addEventListener(NATIVE_PURCHASE_SYNCED, onNativePurchaseSynced)
    return () => window.removeEventListener(NATIVE_PURCHASE_SYNCED, onNativePurchaseSynced)
  }, [userId])

  // A purchase made in another tab or on another device (a card paid in a second tab, for example)
  // reaches this tab when it comes back to the foreground: one profile read per return, debounced,
  // never on a timer (src/tabReturn.ts). The native store build reads it with the store sync below.
  useEffect(() => {
    if (!userId || (isNativeApp() && nativeBillingConfigured())) return
    return onTabReturn(() => {
      void loadProfile(userId).catch((e) => console.warn('[auth] profile load failed:', e))
    })
  }, [userId])

  // The privacy page (another tab, or the in-app legal page) changed the choice: copy it now.
  // A null key is a localStorage.clear() in another tab.
  useEffect(() => {
    if (!userId) return
    const onStorage = (event: StorageEvent) => {
      if (event.key === ANALYTICS_OPT_OUT_KEY || event.key === null) syncAnalyticsChoice(userId)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [userId, syncAnalyticsChoice])

  useEffect(() => {
    if (!userId || !isNativeApp() || !nativeBillingConfigured()) return
    let active = true
    let removeStateListener: (() => void) | null = null
    const foreground = nativeForegroundSync(async () => {
      try {
        const synced = await syncNativePurchases(userId)
        if (!synced.ok) console.warn('[auth] native foreground purchase sync failed:', synced.error)
        if (!active) return false
        const profileBefore = appliedProfileRequestRef.current
        await loadProfile(userId)
        return synced.ok && appliedProfileRequestRef.current !== profileBefore
      } catch (e) {
        console.warn('[auth] native foreground purchase sync failed:', e)
        return false
      }
    }, () => nativeStoreBusy() || takeSubscriptionScreenReturn())
    void CapacitorApp.addListener('appStateChange', (state) => {
      foreground.onStateChange(state.isActive)
    }).then((h) => {
      if (!active) {
        void h.remove()
        return
      }
      removeStateListener = () => { void h.remove() }
    })
    return () => {
      active = false
      foreground.stop()
      removeStateListener?.()
    }
  }, [userId])

  // While signed in, push the trophy room up whenever it changes locally (debounced).
  useEffect(() => {
    if (!userId) return
    let t: ReturnType<typeof setTimeout> | null = null
    const onChange = () => {
      if (t) clearTimeout(t)
      t = setTimeout(() => {
        if (trophySyncState.current.get(userId) !== 'complete') return
        void pushTrophyRoom(userId).catch((e) => console.warn('[auth] trophy room push failed:', e))
      }, 1500)
    }
    window.addEventListener(RECORDS_CHANGED, onChange)
    return () => { window.removeEventListener(RECORDS_CHANGED, onChange); if (t) clearTimeout(t) }
  }, [userId])

  // Sends a 6-digit code to the email (no magic link). Requires the Supabase "Magic Link" email
  // template to include {{ .Token }} so the code is visible — see SETUP_MONETIZACAO.md.
  const signInWithEmail = async (email: string, captchaToken?: string) => {
    wakeAuth()
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    if (NATIVE_APP_BUILD && email.trim().toLowerCase() === STORE_REVIEW_EMAIL) {
      return { ok: true }
    }
    const referralIntent = await prepareReferralSignup('email', email)
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: true, captchaToken, data: {
        language: getLang(), ...(referralIntent ? { referral_signup_intent: referralIntent } : {}),
      } },
    })
    if (error) {
      console.error('[auth] signInWithOtp failed:', error) // expand this in DevTools for the real cause
      const detail = error.message && error.message !== '{}'
        ? error.message
        : `${error.name ?? 'error'}${'status' in error && error.status ? ` (${error.status})` : ''}`
      return { ok: false, error: detail, reason: signInFailure(error) }
    }
    return { ok: true }
  }

  const verifyEmailCode = async (email: string, token: string) => {
    wakeAuth()
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    const credential = token.trim()
    // Email OTP length is configurable in Supabase. Only the dedicated store-review account
    // may exchange a longer reviewer credential through review-login. That account cannot access
    // our test inbox, so its review credential is exchanged by the review-login
    // function for a short-lived email token. The fixed credential stays in server secrets and
    // App Store Connect; it is never compiled into the app or persisted on the device.
    let data: { session: Session | null }
    let error: { message: string } | null
    const isReviewCredential = email.trim().toLowerCase() === STORE_REVIEW_EMAIL && credential.length > 6
    if (!isReviewCredential) {
      ({ data, error } = await supabase.auth.verifyOtp({ email, token: credential, type: 'email' }))
    } else {
      const review: InvokeAnswer<{ token_hash?: string }> = await supabase.functions.invoke<{ token_hash?: string }>('review-login', {
        body: { email, code: credential },
      })
      const tokenHash = review.data?.token_hash
      if (review.error || !tokenHash) {
        return {
          ok: false,
          error: review.error ? failureCause(review.error) : 'review-login-unavailable',
          reason: reviewSignInFailure(review.error),
        }
      }
      ({ data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'email' }))
    }
    if (error) return { ok: false, error: error.message, reason: signInFailure(error) }
    adoptSession(data.session)
    setReady(true)
    return { ok: true, isNewAccount: isNewAccount(data.session?.user, 'email_code', Date.now() - 5 * 60 * 1000) }
  }

  const signInWithOAuth = async (provider: 'apple' | 'google') => {
    wakeAuth()
    try {
      const supabase = await getSupabase()
      if (!supabase) return { ok: false, error: 'cloud-disabled' }
      const referralIntent = await prepareReferralSignup(provider)
      const redirect = NATIVE_APP_BUILD ? NATIVE_AUTH_REDIRECT : window.location.origin
      const redirectTo = referralIntent
        ? `${redirect}${redirect.includes('?') ? '&' : '?'}referral_signup_intent=${encodeURIComponent(referralIntent)}`
        : redirect
      rememberPendingOAuth(provider)
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider,
        options: NATIVE_APP_BUILD
          ? { redirectTo, skipBrowserRedirect: true }
          : { redirectTo },
      })
      if (error) {
        clearPendingOAuth()
        console.error('[auth] signInWithOAuth failed:', error)
        return { ok: false, error: error.message, reason: signInFailure(error) }
      }
      if (NATIVE_APP_BUILD) {
        if (!data.url) return { ok: false, error: 'oauth-url-missing' }
        // From here the app is parked on an external browser waiting for the zero38://auth/callback
        // deep link. Swapping the bundle now reloads the webview and the returning callback lands
        // in an app that has forgotten it asked — the hold is released in handleAuthUrl.
        setOtaHold('auth', true)
        await Browser.open({ url: data.url })
      }
      return { ok: true }
    } catch (e) {
      clearPendingOAuth()
      console.error('[auth] signInWithOAuth failed:', e)
      return thrownSignInFailure(e)
    }
  }

  const signInWithGoogle = async () => signInWithOAuth('google')
  const signInWithApple = async () => signInWithOAuth('apple')

  // Only this device: the account stays open on the player's other ones.
  const signOut = async () => {
    if (!userId) return
    setLeavingGeneration(generation)
    try {
      await leaveAccount(userId)
    } finally {
      setLeavingGeneration((leaving) => leaving === generation ? null : leaving)
    }
  }

  // `account` is the one the player was asked about. Another tab can sign in as someone else, or
  // sign out, while the question is open: then nothing is deleted. The call carries the token of
  // the session read here, so it cannot pick up a session adopted while it starts. Each refusal has
  // its own code, told to the player by accountDeletionFailure (src/accountDeletion.ts).
  const deleteAccount = async (account: string | null, stillOpen?: () => boolean) => {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    if (!account) {
      console.warn('[auth] delete-account refused: no account was asked about')
      return { ok: false, error: 'session-ended' }
    }
    // An error is a refresh that failed. The second read says what it left behind: no session when
    // the login server ended it, the one another tab stored meanwhile, or the error again when the
    // server is down (the client remembers that failure, so it asks nothing twice). Then the
    // session is not known, which is not the same as another account having taken it.
    let read = await supabase.auth.getSession()
    if (read.error) read = await supabase.auth.getSession()
    if (read.error) {
      console.warn('[auth] delete-account refused: the session could not be read')
      return { ok: false, error: 'session-unavailable' }
    }
    const current = read.data.session
    const shown = identityRef.current
    if (current && (current.user.id !== account || (shown && shown !== account))) {
      console.warn('[auth] delete-account refused: another account took over the session')
      return { ok: false, error: 'account-changed' }
    }
    if (!current || !shown) {
      console.warn('[auth] delete-account refused: the session is over')
      return { ok: false, error: 'session-ended' }
    }
    if (!isSessionCurrent() || (stillOpen && !stillOpen())) {
      console.warn('[auth] delete-account refused: the session changed')
      return { ok: false, error: 'account-changed', stale: true }
    }
    const deletion: InvokeAnswer<unknown> = await supabase.functions.invoke('delete-account', {
      body: {},
      headers: { Authorization: `Bearer ${current.access_token}` },
    })
    const { error } = deletion
    if (error) return { ok: false, error: failureCause(error) }
    const signedOut = await leaveAccount(account)
    return { ok: true, signedOut: signedOut ? isNextSignOut : undefined }
  }

  // The client can broadcast our own sign-out before its promise settles.
  const isNextSignOut = () => identityRef.current === null && profileGenerationRef.current === generation + 1

  // After a sign-out or a delete: this device forgets `account`, and only it. The push device goes
  // first, while the session is still valid. Another tab can sign in as someone else before this
  // tab hears of it, so the stored session is read again, after the push device (its removal can
  // wait on the network) and right before the sign-out. A session of another account stays, with
  // its push device, and this tab shows it. Otherwise the sign-out is local: the client's default is
  // global, which ends the account on every device of the player.
  // The logout can take half a minute, and the client's own signOut() ends it by removing whatever
  // session is stored by then. So the server is asked apart, with the token of `account`, and after
  // the wait only the session of `account` is removed.
  const leaveAccount = async (account: string) => {
    // The account can also end by itself on the way (a refresh refused, a sign-out in another tab):
    // what it left on this device is still cleaned.
    const isLeaving = () => isSessionCurrent() || isNextSignOut()
    const supabase = await getSupabase()
    if (!isLeaving()) return
    await forgetPushDevice(account)
    if (!isLeaving()) return
    const readStored = async (): Promise<{ stored: Session | null; failure: unknown }> => {
      if (!supabase) return { stored: null, failure: null }
      return supabase.auth.getSession().then(
        ({ data, error }) => ({ stored: data.session, failure: error }),
        (failure: unknown) => ({ stored: null, failure }),
      )
    }
    const before = await readStored()
    if (!isLeaving()) return
    let failure = before.failure
    if (supabase && before.stored?.user.id === account) {
      failure = await supabase.auth.admin.signOut(before.stored.access_token, 'local').then(({ error }) => error, (e: unknown) => e)
      if (!isLeaving()) return
    }
    if (failure && !isSessionOver(failure)) {
      const { name, status } = failure as { name?: string; status?: number }
      console.warn('[auth] local sign-out failed:', name, status)
    }
    dropStoredSession(account)
    const { stored } = await readStored()
    if (!isLeaving()) return
    const survivor = stored && stored.user.id !== account ? stored : null
    if (!survivor) {
      clearPendingReferral()
      setNativeStoreUserId(null)
      // With nothing stored the client asks the server nothing: it only tells its realtime
      // connection and the other tabs. A renewal of `account` on its way during the removal above
      // stores it again: then the client asks for one more logout, and keeps the session if it fails.
      const kept = supabase && await supabase.auth.signOut({ scope: 'local' }).then(({ error }) => error, (e: unknown) => e)
      if (kept && isLeaving()) dropStoredSession(account)
    }
    if (isSessionCurrent()) adoptSession(survivor)
    return !survivor
  }

  const updateDisplayName = async (nextDisplayName: string) => {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    const answer: InvokeAnswer<unknown> = await supabase.functions.invoke('profile-name', { body: { displayName: nextDisplayName } })
    const { data, error } = answer
    if (error) return { ok: false, error: error.message }
    const payload = (data && typeof data === 'object') ? data as {
      ok?: boolean
      error?: string
      displayName?: string
      displayNameChangedAt?: string | null
      nextDisplayNameChangeAt?: string | null
    } : {}
    if (!payload.ok) return { ok: false, error: payload.error ?? 'display-name-failed', nextDisplayNameChangeAt: payload.nextDisplayNameChangeAt }
    setDisplayName(payload.displayName ?? nextDisplayName)
    setDisplayNameChangedAt(payload.displayNameChangedAt ?? null)
    return { ok: true, nextDisplayNameChangeAt: payload.nextDisplayNameChangeAt }
  }

  const setFavoriteClub = async (clubId: string | null) => {
    const uid = identityRef.current
    const result = await saveFavoriteClub(clubId)
    if (!result.ok || identityRef.current !== uid) return result
    favoriteClubAnsweredRef.current = true
    setFavoriteClubState(clubId)
    setFavoriteClubPrompted(true)
    return { ok: true }
  }

  const value: AuthValue = {
    ready,
    paidResolved: !userId || paidResolved,
    membershipReady: ready && sessionResolved && (!userId || membershipReady),
    session,
    userId,
    isSessionCurrent,
    email: session?.user?.email ?? null,
    isRegistered: !!session?.user && !session.user.is_anonymous,
    paid: userId ? paid : false,
    renewsAt: userId ? renewsAt : null,
    paidUntil: userId ? paidUntil : null,
    patron: userId ? patron : false,
    patronUntil: userId ? patronUntil : null,
    lifetimeMember: !!userId && paid && isLifetimeUntil(paidUntil),
    lifetimePatron: !!userId && patron && isLifetimeUntil(patronUntil),
    provider: userId ? provider : null,
    subscriptionActive: userId ? subscriptionActive : false,
    subscriptionCanceled: userId ? subscriptionCanceled : false,
    subscriptionReactivatable: userId ? subscriptionReactivatable : false,
    storeSubscriptionRenews: userId ? storeRenews : false,
    storePatronUntil: userId ? storePatronUntil : null,
    discordId: userId ? discordId : null,
    displayName: userId ? displayName : null,
    displayNameChangedAt: userId ? displayNameChangedAt : null,
    favoriteClub: userId ? favoriteClub : null,
    favoriteClubPrompted: userId ? favoriteClubPrompted : true,
    cloudEnabled,
    wakeAuth,
    signInWithEmail,
    verifyEmailCode,
    signInWithGoogle,
    signInWithApple,
    signOut,
    signingOut: !!userId && leavingGeneration === generation,
    deleteAccount,
    refreshProfile,
    updateDisplayName,
    setFavoriteClub,
  }
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>
}
