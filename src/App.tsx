import { useWeekendLeague } from './weekendLeague'
import { WeekendLeagueNotice } from './components/WeekendLeagueNotice'
import { NotificationCenter } from './components/NotificationCenter'
import { PatronNewsNotice } from './components/PatronNewsNotice'
import { BlackFridayNotice } from './components/BlackFridayNotice'
import { BlackFridayLastDaysNotice } from './components/BlackFridayLastDaysNotice'
import { AccountNoticeDialog } from './components/AccountNoticeDialog'
import { PATRON_LEAGUE_NOTICE_SURFACE, useAccountNotice } from './accountNotices'
import { MemberTrialCheckoutNotice, MemberTrialNotice } from './components/MemberTrialNotice'
import { settleCheckoutTrial, useMemberTrialReminder, type CheckoutTrialNotice } from './memberTrialStatus'
import { useLibertadoresMemberNotice } from './libertadoresMemberNotice'
import { useScreenScroll } from './screenScroll'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import type { DraftState, RosterDraftState, PickedPlayer } from './engine/draft'
import type { Squad } from './data/types'
import type { RosterPlayer } from './engine/roster'
import { rngState, type Rng } from './engine/rng'
import type { SeasonState } from './engine/season'
import { competitionName, teamsFor, type League, type Mode, type XIEntry } from './engine/sim'
import type { TeamInfo } from './engine/team'
import {
  clearAnonymousGameClaimResult,
  loadGame,
  loadDraftSnapshot,
  pendingAnonymousGameClaimResult,
  preserveAccountGameProgress,
  saveDraftSnapshot,
  clearDraftSnapshot,
  formatSaveTimestamp,
  promoteDraftToGame,
  saveGame,
  rankedDailyRunInProgress,
  hasAnonymousCareerSave,
  type DraftSnapshot,
  type SaveData,
} from './persistence'
import type { CareerDraftState } from './career/careerDraft'
import type { CareerOfferBid } from './career/market'
import type { CareerDivision, CareerPlayer, CareerPressChoiceId, CareerRegion, CareerState, CareerTactics, ScoutSector, TrainingPlan } from './career/types'
import { L, getLang, setLang, type Lang } from './i18n'
import type { OverallRankingMode } from './overallRanking'
import type { MultiplayerLobbySection } from './components/MultiplayerLobbyFrame'
import { OPEN_BENEFITS_EVENT, OPEN_SUPPORT_EVENT, OPEN_MEMBERSHIP_EVENT, openBenefitsPromise, openBenefitsSurface } from './adblock'
import {
  trackScreen,
  trackDailyChallenge,
  trackEvent,
  trackChallengeLinkOpened,
  getSessionChallengeId,
  compSlug,
  trackMembershipPurchasedOnce,
  setAnalyticsIdentity,
  attachReferralId,
  markDraftStarted,
  draftCompletionDetails,
} from './analytics'
import { AD_SLOTS, adsAllowedOnHost, holdFloatingAds, holdLinkVignettes } from './ads'
import { challengeFromSearch, challengeParamKey, hasChallengeParam, type ChallengePayload } from './engine/challenge'
import { parseShareRoute } from './shareLinks'
import { openShortChallengeLink } from './share'
import { ENGINE_VERSION, isSupportedEngineVersion } from './engine/engineVersion'
import { NEW_SOLO_CATALOG_REVISIONS } from './data/catalogAdmission'
import { allocatedCatalogRevision } from '../supabase/functions/_shared/catalogAllocation'
import { LEGACY_CATALOG_REVISION } from '../supabase/functions/_shared/catalogRevision'
import { useAuth } from './authContext'
import {
  appendDailyTracePick,
  appendDailyTraceReroll,
  appendDailyTraceSwap,
  createDailyChallengeTrace,
  dailyChallengeDateIso,
  dailyTraceAllowsSwap,
  nextPendingDailyRecoveryDelay,
  recoverPendingDailySubmission,
  type DailyChallengeTrace,
  type DailyTraceStage,
} from './dailyLeaderboard'
import { loadDailyAgenda } from './dailyAgenda'
import { loadDailyHomeSnapshot } from './dailyHome'
import { checkDailyClientCurrent } from './dailyClientGate'
import { reloadForCurrentClientBuild } from './clientBuildReload'
import { challengeDayFromNumber, challengeDayIndex, groupForDaily } from './engine/daily'
import { DAILY_REPLAY_ATTEMPT, dailyReplayLabel, dailyRematchRun, isDailyReplay, isRankedDaily } from './dailyReplayRun'
import { dailyRematchWaitText, dailyRematchWaitsForRanked } from './dailyRematch'
import { PATRON_DAILY_ARCHIVE_SURFACE } from './patronOffer'
import { applyStreakShieldBeforeDaily, useAutomaticStreakShield } from './streakShield'
import { AnnounceBar } from './components/AnnounceBar'
import { GiftNotice } from './components/GiftNotice'
import { shouldPromptFavoriteClub } from './favoriteClub'
import { NativeUpdateNotice } from './components/NativeUpdateNotice'
import { NativeOfflineBanner } from './components/NativeOfflineBanner'
import { AppOfflineBar } from './components/appShell/AppOfflineBar'
import { AppErrorCard } from './components/appShell/AppKit'
import { PushOptInPrompt } from './components/PushOptInPrompt'
import { SiteHeader } from './components/SiteHeader'
import type { SiteMenuActions, SiteMenuItemId } from './components/SiteMenu'
import { ADMIN_PATH, isAdminPath } from './admin'
import { SQUAD_BANK_READY } from './libertadores'
import { leagueClosedNotice } from './competitionLaunch'
import { competitionAccess, dailyChallengeAccess } from './entitlements'
import { isNativeApp, isNativeExperience, NATIVE_APP_BUILD, NATIVE_BACK_REQUEST, nativeStoreProvider } from './native'
import { applyLatestOtaUpdateNow, markRealScreen, otaRevertToLastSuccessful, setOtaHold, setOtaScreen } from './ota'
import { noteCompletedDraft, setReviewPromptHold } from './reviewPrompt'
import { hideNativeSplashAfterBootLoaderMount, updateNativeChromeTheme } from './nativeChrome'
import { ImpactStyle, nativeImpact } from './nativeFeedback'
import { offerPushOptIn } from './pushMoments'
import { flushPushReleases, listenForPushTaps, pushAvailable, resumePushNotifications, type PushRoute } from './pushNotifications'
import { followPushRoute } from './pushTapRoute'
import type { CheckoutIntent, MembershipCheckoutRequest } from './billing'
import { forgetCheckoutForOAuth, useCheckoutAfterOAuth } from './checkoutSignIn'
import type { BlackFridayOfferKey } from './blackFriday'
import type { MemberCallPromise } from './memberCallPrice'
import { memberOfferOpens, soloCompetitionUpsellSurface } from './membershipCopy'
import { SOLO_LIBERTADORES_UPSELL_SURFACE } from './membershipCompetitions'
import { PATRON_CUSTOMIZER_LOCK_SURFACE } from './patronOffer'
import { PENDING_CHECKOUT_RECOVERY_MAX_ATTEMPTS, pendingCheckoutRecoveryDelayMs } from './billingRecovery'
import type { GameConfig, HomeSection } from './screens/Home'
import type { BenefitsOfferFocus } from './screens/Benefits'
import { acquireSingleFlight } from './startGate'
import { PATRON_FREE_DRAFT_SURFACE } from './patronOffer'
import { countsForRecords, practiceConfig, practiceStartAllowed } from './practiceRun'
import { confirmPracticeStart } from './practiceStart'
import { activeStorageUser, storageOwnerReadyForRender } from './storageScope'
import {
  isValidUserKey,
  type FriendsOverview,
} from './friends'
import { normalizeLeagueKey } from './multiplayerLeagues'
import {
  refreshFriends,
  setFriendsStoreSession,
  startPresence,
  stopPresence,
  subscribeFriends,
} from './friendsStore'
import { HomeFirstPaintShell } from './components/home/HomeFirstPaintShell'
import { JogarMasthead } from './components/home/JogarMasthead'
import { APP_SHELL_FLAG_WAIT_MS, AppShellProvider, appTabLabel, nativeAppShellOn, webAppShell, type AppShellVariant } from './appShell'
import {
  isCareerPath,
  shellBack,
  shellColdNav,
  shellHistoryState,
  shellNavFromHistoryState,
  shellOpen,
  shellPlace,
  shellPrevious,
  shellRootTabOf,
  shellSelectTab,
  shellSignature,
  shellTop,
  shellTopAt,
  type ShellEntry,
  type ShellMove,
  type ShellNav,
  type ShellStep,
} from './appShellNav'
import { reducedMotion, runShellTransition, setShellMotion } from './appShellTransition'
import { AppHeader, AppLargeTitle, AppLogo, type AppHeaderBack } from './components/appShell/AppHeader'
import { AppPageHead, AppRail } from './components/appShell/AppRail'
import { AppTabBar } from './components/appShell/AppTabBar'
import { ConfirmSheetHost } from './components/ConfirmSheet'
import { askConfirm, confirmThen } from './confirm'
import { fanGameNote } from './siteLinks'
import { remoteFlag, remoteFlagsReady } from './remoteFlags'
import { FIRST_OPEN_FLAG_WAIT_MS, FIRST_OPEN_SPLASH_LIMIT_MS, firstOpenCandidate, nativeBootPlan } from './onboarding'
import { useOnboardingFlow } from './onboardingFlow'

import { trackTabSwitch, type AppTab } from './shellEvents'
import { useDesktopLayout, usePhoneLayout } from './usePhoneLayout'

export const CHUNK_RELOAD_STORAGE_KEY = '38-0:chunk-reload'

const DYNAMIC_IMPORT_ERROR_PATTERN =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|importing binding name\s+['"][^'"\r\n]+['"]\s+is not found\b|the requested module\s+['"][^'"\r\n]+['"]\s+does not provide an export named\s+['"][^'"\r\n]+['"]|import not found:\s*(?:['"][^'"\r\n]+['"]|[\w$]+)|ambiguous indirect export\b/i

export type ChunkReloadStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function browserChunkReloadStorage(): ChunkReloadStorage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

export function isStaleChunkLoadError(error: unknown): boolean {
  if (typeof error === 'string') return DYNAMIC_IMPORT_ERROR_PATTERN.test(error)
  if (!error || typeof error !== 'object') return false
  const { name, message } = error as { name?: unknown; message?: unknown }
  return name === 'ChunkLoadError' ||
    (typeof message === 'string' && DYNAMIC_IMPORT_ERROR_PATTERN.test(message))
}

export function reloadForStaleChunk(
  error: unknown,
  reloadPage: () => void = () => location.reload(),
  storage: ChunkReloadStorage | null = browserChunkReloadStorage(),
): boolean {
  if (!isStaleChunkLoadError(error)) return false
  // Native is handled first, and deliberately INSIDE the body rather than in the reloadPage
  // default: this function is called both from lazyWithChunkRecovery (defaults only) and from
  // RootErrorBoundary with an injected reloadPage, and a branch living in the default would be
  // silently bypassed by the second caller.
  //
  // On the web a reload cures a stale chunk, because the server is already serving the new deploy.
  // Under OTA the broken bundle is local, so a reload re-serves the identical missing chunk and the
  // player is stuck on the error screen with no CDN to purge. Reverting to the last bundle that
  // actually worked is the only exit.
  //
  // The sessionStorage one-shot guard is skipped on purpose: it exists to stop reload loops against
  // the same bundle, whereas a revert swaps in a different one. Consuming that flag here would let
  // a device that already spent its single reload get no revert at all.
  if (isNativeApp()) {
    void otaRevertToLastSuccessful()
    return true
  }
  if (!storage) return false
  try {
    if (storage.getItem(CHUNK_RELOAD_STORAGE_KEY)) return false
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, '1')
  } catch {
    return false
  }
  reloadPage()
  return true
}

function clearChunkReloadFlag(
  storage: ChunkReloadStorage | null = browserChunkReloadStorage(),
): void {
  try {
    storage?.removeItem(CHUNK_RELOAD_STORAGE_KEY)
  } catch {
    // Storage can be unavailable in privacy modes; a successful render needs no recovery.
  }
}

// Renders nothing; its only job is to commit. Mounted INSIDE the Suspense boundary, so React keeps
// it unmounted while any sibling screen is still suspended — which makes its effect the first
// moment a real screen has actually painted. That is the health signal an OTA bundle is judged on:
// "the JS ran" is not good enough, because a bundle with one broken lazy chunk still boots.
function RealScreenReady() {
  useEffect(() => {
    markRealScreen()
  }, [])
  return null
}

// The code of a lazy component, by component: `preloadLazy` asks for it ahead of the render.
const lazyLoads = new WeakMap<object, { loaded: () => boolean; preload: () => Promise<void> }>()

function lazyWithChunkRecovery<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
) {
  let loaded: { default: T } | null = null
  let pending: Promise<{ default: T }> | null = null
  const loadOnce = () => {
    pending ??= load().then(
      (module) => {
        clearChunkReloadFlag()
        loaded = module
        return module
      },
      (error: unknown) => {
        reloadForStaleChunk(error)
        throw error
      },
    )
    return pending
  }
  // React suspends on the promise of a lazy component even when its code is already in memory,
  // and shows the loading line for a moment. A component whose code `preloadLazy` already brought
  // answers inside `then`, so its first render shows the component itself.
  const component = lazy(() => {
    const module = loaded
    if (!module) return loadOnce()
    return { then: (resolve: (value: { default: T }) => void) => { resolve(module) } } as unknown as Promise<{ default: T }>
  })
  lazyLoads.set(component, { loaded: () => loaded !== null, preload: () => loadOnce().then(() => {}, () => {}) })
  return component
}

const Home = lazyWithChunkRecovery(() => import('./screens/Home').then(({ Home }) => ({ default: Home })))
const Challenge = lazyWithChunkRecovery(() => import('./screens/Challenge').then(({ Challenge }) => ({ default: Challenge })))
const AdminDashboard = lazyWithChunkRecovery(() => import('./screens/AdminDashboard').then(({ AdminDashboard }) => ({ default: AdminDashboard })))
const Trophies = lazyWithChunkRecovery(() => import('./screens/Trophies').then(({ Trophies }) => ({ default: Trophies })))
const Benefits = lazyWithChunkRecovery(() => import('./screens/Benefits').then(({ Benefits }) => ({ default: Benefits })))
const Multiplayer = lazyWithChunkRecovery(() => import('./screens/Multiplayer').then(({ Multiplayer }) => ({ default: Multiplayer })))
// The screens of the first open (onboarding_v1): only a device in the flow loads them.
const loadOnboardingIntro = () => import('./components/onboarding/OnboardingIntro')
const OnboardingIntro = lazyWithChunkRecovery(() => loadOnboardingIntro().then(({ OnboardingIntro }) => ({ default: OnboardingIntro })))
const OnboardingInvite = lazyWithChunkRecovery(() => import('./components/onboarding/OnboardingInvite').then(({ OnboardingInvite }) => ({ default: OnboardingInvite })))
const Ranking = lazyWithChunkRecovery(() => import('./screens/Ranking').then(({ Ranking }) => ({ default: Ranking })))
const Passport = lazyWithChunkRecovery(() => import('./screens/Passport').then(({ Passport }) => ({ default: Passport })))
const CareerStats = lazyWithChunkRecovery(() => import('./screens/CareerStats').then(({ CareerStats }) => ({ default: CareerStats })))
const MultiplayerProfile = lazyWithChunkRecovery(() => import('./screens/MultiplayerProfile').then(({ MultiplayerProfile }) => ({ default: MultiplayerProfile })))
const Friends = lazyWithChunkRecovery(() => import('./screens/Friends').then(({ Friends }) => ({ default: Friends })))
const Leagues = lazyWithChunkRecovery(() => import('./screens/Leagues').then(({ Leagues }) => ({ default: Leagues })))
const League = lazyWithChunkRecovery(() => import('./screens/League').then(({ League }) => ({ default: League })))
const SquadBank = lazyWithChunkRecovery(() => import('./screens/SquadBank').then(({ SquadBank }) => ({ default: SquadBank })))
const DailyArchive = lazyWithChunkRecovery(() => import('./screens/DailyArchive').then(({ DailyArchive }) => ({ default: DailyArchive })))
const DailyRematch = lazyWithChunkRecovery(() => import('./screens/DailyRematch').then(({ DailyRematch }) => ({ default: DailyRematch })))
const CareerHub = lazyWithChunkRecovery(() => import('./screens/CareerHub').then(({ CareerHub }) => ({ default: CareerHub })))
const CareerDraft = lazyWithChunkRecovery(() => import('./screens/CareerDraft').then(({ CareerDraft }) => ({ default: CareerDraft })))
const CareerSeasonDesk = lazyWithChunkRecovery(() => import('./components/career/CareerSeasonDesk').then(({ CareerSeasonDesk }) => ({ default: CareerSeasonDesk })))
const Subscription = lazyWithChunkRecovery(() => import('./screens/Subscription').then(({ Subscription }) => ({ default: Subscription })))
// The first screen of the Perfil tab of the app shell (src/appShell.ts).
const ProfileHub = lazyWithChunkRecovery(() => import('./components/appShell/ProfileHub').then(({ ProfileHub }) => ({ default: ProfileHub })))
// Warmed from the account modal, the only place that links to it, so the page opens instantly.
const preloadSubscription = () => { void import('./screens/Subscription') }
const Draft = lazyWithChunkRecovery(() => import('./screens/Draft').then(({ Draft }) => ({ default: Draft })))
const FreeDraft = lazyWithChunkRecovery(() => import('./screens/FreeDraft').then(({ FreeDraft }) => ({ default: FreeDraft })))
const RosterDraft = lazyWithChunkRecovery(() => import('./screens/RosterDraft').then(({ RosterDraft }) => ({ default: RosterDraft })))
const Season = lazyWithChunkRecovery(() => import('./screens/Season').then(({ Season }) => ({ default: Season })))
// Ads are optional by definition: if an adblocker (or a flaky network) blocks this chunk,
// degrade to rendering nothing instead of crashing the whole app.
const PaperInsert = lazy(() =>
  import('./components/PaperInsert')
    .then(({ PaperInsert }) => ({ default: PaperInsert }))
    .catch(() => ({ default: () => null })),
)
const AccountModal = lazyWithChunkRecovery(() => import('./components/AccountModal').then(({ AccountModal }) => ({ default: AccountModal })))
const MemberOffer = lazyWithChunkRecovery(() => import('./components/MemberOffer').then(({ MemberOffer }) => ({ default: MemberOffer })))
// Lazy: the chunk carries the full club list, and only an unanswered registered player needs it.
const FavoriteClubModal = lazyWithChunkRecovery(() => import('./components/FavoriteClubModal').then(({ FavoriteClubModal }) => ({ default: FavoriteClubModal })))

// The lazy components of each screen, for the app shell: a transition waits for their code
// (briefly), so the slide brings the screen in and not its loading line.
const SCREEN_CODE: Record<Screen, readonly object[]> = {
  home: [Home],
  draft: [Draft, RosterDraft],
  season: [Season],
  trophies: [Trophies],
  challenge: [Challenge],
  benefits: [Benefits],
  admin: [AdminDashboard],
  multiplayer: [Multiplayer],
  playerProfile: [ProfileHub, MultiplayerProfile],
  ranking: [Ranking],
  medals: [MultiplayerProfile],
  friends: [Friends],
  profile: [MultiplayerProfile],
  squadBank: [SquadBank],
  leagues: [Leagues],
  league: [League],
  subscription: [Subscription],
  passport: [Passport],
  careerStats: [CareerStats],
  dailyArchive: [DailyArchive],
  dailyRematch: [DailyRematch],
  careerHub: [CareerHub],
}

/** Null when the code of the screen is loaded, else the promise of it (it never rejects). */
function screenCodeReady(screen: Screen, move: ShellMove): Promise<unknown> | null {
  if (move === 'none') return null
  const missing = SCREEN_CODE[screen].map((component) => lazyLoads.get(component)).filter((entry) => entry && !entry.loaded())
  return missing.length ? Promise.all(missing.map((entry) => entry?.preload())) : null
}

// How long after "go home" asked for it a popstate still counts as that step (ms).
const HOME_STEP_WINDOW_MS = 2_000

export type Screen = 'home' | 'draft' | 'season' | 'careerHub' | 'trophies' | 'challenge' | 'benefits' | 'admin' | 'multiplayer' | 'playerProfile' | 'ranking' | 'medals' | 'friends' | 'profile' | 'squadBank' | 'leagues' | 'league' | 'subscription' | 'passport' | 'careerStats' | 'dailyArchive' | 'dailyRematch'
const SCREENS: readonly Screen[] = [
  'home', 'draft', 'season', 'careerHub', 'trophies', 'challenge', 'benefits', 'admin', 'multiplayer', 'playerProfile', 'ranking',
  'medals', 'friends', 'profile', 'squadBank', 'leagues', 'league', 'subscription', 'passport', 'careerStats', 'dailyArchive', 'dailyRematch',
]
const isScreen = (value: unknown): value is Screen => SCREENS.includes(value as Screen)
// Only screens WITHOUT an in-content slot of their own. Draft (rectangle after the line-up), Season (round
// pause), Trophies (stat band), Home (dashboard band) and Multiplayer (the lobby side column and the
// in-room placements) carry their own. Stacking the footer showed two identical membership CTAs in
// one view whenever a unit did not fill.
const FOOTER_AD_SCREEN_ALLOWLIST: readonly Screen[] = [
  'challenge', 'ranking', 'medals', 'squadBank',
]
type DrawLoadingState = { league: League; mode: Mode }
type DrawLoadingProps =
  | (DrawLoadingState & { variant?: 'draw' })
  | { variant: 'boot'; onCycleComplete: () => void }

const APP_NAVIGATION_STATE = '__38zeroNavigation'

type AppNavigationEntry = {
  index: number
  screen: Screen
}

function appNavigationEntry(state: unknown): AppNavigationEntry | null {
  if (!state || typeof state !== 'object') return null
  const entry = (state as Record<string, unknown>)[APP_NAVIGATION_STATE]
  if (!entry || typeof entry !== 'object') return null
  const { index, screen } = entry as Partial<AppNavigationEntry>
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 && typeof screen === 'string'
    ? { index, screen: screen as Screen }
    : null
}

function appHistoryState(index: number, screen: Screen, state: unknown = history.state): Record<string, unknown> {
  const base = state && typeof state === 'object' && !Array.isArray(state)
    ? state as Record<string, unknown>
    : {}
  return { ...base, [APP_NAVIGATION_STATE]: { index, screen } satisfies AppNavigationEntry }
}

const normalizedPath = (pathname: string): string => pathname.replace(/\/+$/, '') || '/'

const locationUrl = (): string => `${location.pathname}${location.search}${location.hash}`

// A challenge URL: /challenge, /?desafio= (or /?challenge=), or a short link /d/<id> whose payload
// is still loading. A resolved short link becomes the ?desafio= form (see App).
function isChallengeUrl(url: URL): boolean {
  const path = normalizedPath(url.pathname)
  return path === '/challenge'
    || (path === '/' && hasChallengeParam(url.search))
    || parseShareRoute(url.pathname)?.kind === 'challenge'
}

export function screenFromUrl(url: URL, playScreen: Screen = 'home', rootScreen: Screen = 'home', careerEnabled = false): Screen {
  const path = normalizedPath(url.pathname)
  if (isAdminPath(path)) return 'admin'
  if (path === '/multi/profile' || /^\/multi\/user\//i.test(path)) return 'playerProfile'
  if (path === '/multi' || multiplayerCodeFromUrl(url.href)) return 'multiplayer'
  if (path === '/friends') return 'friends'
  if (path === '/ligas') return 'leagues'
  if (leagueKeyFromUrl(url.href)) return 'league'
  if (profileUserKeyFromUrl(url.href) || shortProfileSlugFromUrl(url.href)) return 'profile'
  if (path === '/trophies') return 'trophies'
  if (path === '/ranking') return 'ranking'
  if (path === '/passaporte') return 'passport'
  if (path === '/estatisticas') return 'careerStats'
  if (path === '/medals') return 'medals'
  if (path === '/benefits') return 'benefits'
  if (path === '/assinatura') return 'subscription'
  if (path === '/squads') return 'squadBank'
  if (path === '/arquivo') return 'dailyArchive'
  if (path === '/revanches') return 'dailyRematch'
  if (path === '/play') return playScreen === 'draft' || playScreen === 'season' ? playScreen : 'home'
  if (isCareerPath(path)) return careerEnabled ? 'careerHub' : 'home'
  if (isChallengeUrl(url)) return 'challenge'
  return path === '/' ? rootScreen : 'home'
}

export function urlForScreen(
  screen: Screen,
  multiplayerCode?: string | null,
  profileIdentifier?: string | null,
  leagueKey?: string | null,
  careerRun = false,
): string {
  if (typeof location === 'undefined') return '/'
  const url = new URL(location.href)
  switch (screen) {
    case 'home': url.pathname = '/'; break
    case 'draft':
    case 'season': url.pathname = careerRun ? '/carreira/jogo' : '/play'; break
    case 'careerHub': url.pathname = '/carreira'; break
    case 'trophies': url.pathname = '/trophies'; break
    case 'ranking': url.pathname = '/ranking'; break
    case 'passport': url.pathname = '/passaporte'; break
    case 'careerStats': url.pathname = '/estatisticas'; break
    case 'medals': url.pathname = '/medals'; break
    case 'friends': url.pathname = '/friends'; break
    case 'leagues': url.pathname = '/ligas'; break
    case 'league': {
      const key = normalizeLeagueKey(leagueKey)
      url.pathname = key ? `/liga/${key}` : '/ligas'
      break
    }
    case 'profile': {
      const identifier = typeof profileIdentifier === 'string' ? profileIdentifier.trim() : ''
      url.pathname = isValidUserKey(identifier) || isValidProfileSlug(identifier)
        ? `/u/${encodeURIComponent(identifier)}`
        : '/'
      break
    }
    case 'benefits': url.pathname = '/benefits'; break
    case 'subscription': url.pathname = '/assinatura'; break
    case 'squadBank': url.pathname = '/squads'; break
    case 'dailyArchive': url.pathname = '/arquivo'; break
    case 'dailyRematch': url.pathname = '/revanches'; break
    case 'challenge':
      // A short link (/d/<id>) keeps its path until it resolves into the ?desafio= form.
      url.pathname = hasChallengeParam(url.search)
        ? '/'
        : parseShareRoute(url.pathname)?.kind === 'challenge' ? url.pathname : '/challenge'
      break
    case 'admin': url.pathname = isAdminPath(url.pathname) ? url.pathname : ADMIN_PATH; break
    case 'multiplayer': url.pathname = multiplayerCode ? `/multi/${multiplayerCode}` : '/multi'; break
    case 'playerProfile': url.pathname = profileIdentifier ? `/multi/user/${encodeURIComponent(profileIdentifier)}` : '/multi/profile'; break
  }
  if (screen !== 'challenge') {
    url.searchParams.delete('challenge')
    url.searchParams.delete('desafio')
  }
  return `${url.pathname}${url.search}${url.hash}`
}

function seededHomeUrl(rawUrl: string): string {
  const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
  url.pathname = '/'
  for (const key of ['challenge', 'desafio', 'paid', 'account', 'discord', 'reason']) {
    url.searchParams.delete(key)
  }
  return `${url.pathname}${url.search}${url.hash}`
}

const drawPairs = [
  [5, 33], [20, 18], [2, 36], [31, 7], [12, 26], [24, 14], [9, 29], [18, 20],
] as const

export const DRAW_LOADING_TICK_MS = 115
export const DRAW_LOADING_READY_TICK = 9
export const NATIVE_BOOT_COMPLETE_TICK = 12

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function DrawLoading(props: DrawLoadingProps) {
  const [tick, setTick] = useState(0)
  const cycleCompleteRef = useRef(false)
  const boot = props.variant === 'boot'
  const onCycleComplete = boot ? props.onCycleComplete : undefined
  const timerKey = boot ? 'boot' : `${props.league}:${props.mode}`

  useEffect(() => {
    const timer = window.setInterval(
      () => setTick((t) => Math.min(t + 1, NATIVE_BOOT_COMPLETE_TICK)),
      DRAW_LOADING_TICK_MS,
    )
    return () => window.clearInterval(timer)
  }, [timerKey])

  useEffect(() => {
    if (!boot) return
    hideNativeSplashAfterBootLoaderMount()
  }, [boot])

  useEffect(() => {
    if (!boot || tick < NATIVE_BOOT_COMPLETE_TICK || cycleCompleteRef.current) return
    cycleCompleteRef.current = true
    onCycleComplete?.()
  }, [boot, onCycleComplete, tick])

  const ready = tick >= DRAW_LOADING_READY_TICK
  const [left, right] = ready ? [38, 0] : drawPairs[tick % drawPairs.length]
  const bars = ready ? 4 : boot
    ? Math.min(4, Math.floor(tick / 2))
    : Math.min(4, Math.max(1, Math.floor(tick / 2) + 1))
  const status = ready
    ? L('sua folha está pronta!', 'your sheet is ready!', 'tu hoja está lista!')
    : boot
      ? L('preparando seu jogo...', 'preparing your game...', 'preparando tu juego...')
      : L('sorteando seu adversário...', 'drawing your opponent...', 'sorteando tu rival...')
  const modeName = boot
    ? L('carregando a edição...', 'loading the edition...', 'cargando la edición...')
    : competitionName(props.league, props.mode)

  return (
    <div className={`draw-loading${boot ? ' draw-loading-boot' : ''}`} role="alert" aria-live="assertive">
      <div className="draw-loading-inner">
        <p className="draw-loading-kicker">{L('Rolando o sorteio', 'Rolling the draft', 'Tirando el sorteo')}</p>
        <div className="draw-loading-score" aria-label={L(`${left} a ${right}`, `${left} to ${right}`, `${left} a ${right}`)}>
          <span className="draw-left">{left}</span>
          <span className="draw-dash">-</span>
          <span className="draw-right">{right}</span>
        </div>
        <p className="draw-loading-status">{status}</p>
        <p className="draw-loading-mode">{modeName}</p>
        <div className="draw-loading-bars" aria-hidden="true">
          {Array.from({ length: 4 }, (_, i) => <span key={i} className={i < bars ? 'filled' : ''} />)}
        </div>
      </div>
    </div>
  )
}

// Short links (src/shareLinks.ts). /s/<code> is the room invite /multi/<code>?via=invite, so it is
// rewritten here, before any module-level URL read and before analytics captures the entry.
// /d/<id> needs a network read: only its id is kept here, and App resolves it after mount.
const incomingShareRoute = typeof location !== 'undefined' ? parseShareRoute(location.pathname) : null
if (incomingShareRoute?.kind === 'room' && typeof history !== 'undefined') {
  const inviteUrl = new URL(location.href)
  inviteUrl.pathname = `/multi/${incomingShareRoute.code}`
  inviteUrl.searchParams.set('via', 'invite')
  history.replaceState(history.state, '', `${inviteUrl.pathname}${inviteUrl.search}${inviteUrl.hash}`)
}
const incomingShortChallengeId = incomingShareRoute?.kind === 'challenge' ? incomingShareRoute.id : null

// A "challenge a friend" link (?challenge= / ?desafio=) opens straight on the challenge landing —
// even on a cold page load. We resolve it once, synchronously, so the first render is correct:
// `payload` when the link decodes, or null (kept distinct from "no link") for the broken-link screen.
// A short challenge link also counts as open (it takes precedence over a resume), with no payload yet.
const incomingChallenge: { open: boolean; payload: ChallengePayload | null } =
  typeof location !== 'undefined' && hasChallengeParam(location.search)
    ? { open: true, payload: challengeFromSearch(location.search) }
    : { open: incomingShortChallengeId !== null, payload: null }

const returningFromBilling = (): boolean => {
  if (typeof location === 'undefined') return false
  const params = new URLSearchParams(location.search)
  return params.get('paid') !== null || params.get('account') !== null
}

type DiscordReturn = { status: 'linked' | 'error'; reason?: string }

const discordReturnFromUrl = (): DiscordReturn | null => {
  if (typeof location === 'undefined') return null
  const params = new URLSearchParams(location.search)
  const discord = params.get('discord')
  if (discord === 'linked') return { status: 'linked' }
  if (discord === 'error') return { status: 'error', reason: params.get('reason') ?? undefined }
  return null
}

const returningFromAccountEvent = (nativeCheckout: boolean): boolean => {
  if (typeof location === 'undefined') return false
  const params = new URLSearchParams(location.search)
  return (!nativeCheckout && returningFromBilling()) || params.get('discord') !== null
}

function multiplayerCodeFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    if (url.protocol === 'zero38:' && url.hostname === 'multi') {
      const code = url.pathname.replace(/^\//, '')
      return code ? code.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase() : null
    }
    const shareRoute = parseShareRoute(url.pathname)
    if (shareRoute?.kind === 'room') return shareRoute.code
    const match = url.pathname.match(/^\/multi\/([^/?#]+)\/?$/)
    if (!match || /^(?:user|profile)$/i.test(match[1])) return null
    return match[1].replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase() || null
  } catch {
    return null
  }
}

function multiplayerProfileSlugFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    const match = url.pathname.match(/^\/multi\/user\/([^/?#]+)\/?$/i)
    if (!match) return null
    const slug = decodeURIComponent(match[1]).trim().toLowerCase()
    return slug ? slug.slice(0, 48) : null
  } catch {
    return null
  }
}

function isValidProfileSlug(value: unknown): value is string {
  return typeof value === 'string'
    && value.length >= 3
    && value.length <= 48
    && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
}

function shortProfileSlugFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    const match = url.pathname.match(/^\/u\/([^/?#]+)\/?$/)
    if (!match) return null
    const slug = decodeURIComponent(match[1]).trim()
    return isValidProfileSlug(slug) ? slug : null
  } catch {
    return null
  }
}

function leagueKeyFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    const match = url.pathname.match(/^\/liga\/([^/?#]+)\/?$/)
    return match ? normalizeLeagueKey(decodeURIComponent(match[1])) : null
  } catch {
    return null
  }
}

function profileUserKeyFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    const match = url.pathname.match(/^\/u\/([^/?#]+)\/?$/)
    return match && isValidUserKey(match[1]) ? match[1] : null
  } catch {
    return null
  }
}

const initialMultiplayerCode = typeof location !== 'undefined' ? multiplayerCodeFromUrl(location.href) : null
const initialMultiplayerProfileSlug = typeof location !== 'undefined' ? multiplayerProfileSlugFromUrl(location.href) : null
const initialProfileUserKey = typeof location !== 'undefined' ? profileUserKeyFromUrl(location.href) : null
const initialShortProfileSlug = typeof location !== 'undefined' ? shortProfileSlugFromUrl(location.href) : null
const initialLeagueKey = typeof location !== 'undefined' ? leagueKeyFromUrl(location.href) : null
const initialPathIsPlay = typeof location !== 'undefined' && normalizedPath(location.pathname) === '/play'

const teamsForMode = (mode: Mode, league?: League): number => {
  if (mode === 'season') return league === 'english' ? 126 : 66
  switch (mode) {
    case 'knockout2002': return league ? teamsFor(league, mode) : 26
    case 'roundRobin': return league ? teamsFor(league, mode) : 20
    case 'copadobrasil': return 64
    case 'facup': return 112
    case 'worldcup': return 48
    case 'euro': return 24
    case 'copaamerica': return 16
    case 'clubworldcup': return 32
    case 'libertadores': return 32
    case 'sudamericana': return 32
    case 'champions': return 36
  }
}

// The page name after "INÍCIO /" in the desktop header. The Home has no breadcrumb.
function headerCrumb(screen: Screen): string | null {
  switch (screen) {
    case 'home': return null
    case 'draft':
    case 'season': return L('Campanha', 'Campaign', 'Campaña')
    case 'careerHub': return L('Carreira', 'Career', 'Carrera')
    case 'trophies': return L('Troféus', 'Trophies', 'Trofeos')
    case 'challenge': return L('Desafio', 'Challenge', 'Desafío')
    case 'benefits': return L('Membro', 'Member', 'Miembro')
    case 'subscription': return L('Assinatura', 'Subscription', 'Suscripción')
    case 'admin': return 'Admin'
    case 'multiplayer': return L('Multiplayer', 'Multiplayer', 'Multijugador')
    case 'playerProfile':
    case 'profile': return L('Perfil', 'Profile', 'Perfil')
    case 'ranking': return L('Ranking', 'Ranking', 'Ranking')
    case 'passport': return L('Passaporte', 'Passport', 'Pasaporte')
    case 'careerStats': return L('Carreira', 'Career', 'Carrera')
    case 'medals': return L('Meu jogador', 'My player', 'Mi jugador')
    case 'friends': return L('Amigos', 'Friends', 'Amigos')
    case 'squadBank': return L('Elencos', 'Squads', 'Plantillas')
    case 'dailyArchive': return L('Arquivo', 'Archive', 'Archivo')
    case 'dailyRematch': return L('Revanches', 'Rematches', 'Revanchas')
    case 'leagues': return L('Ligas', 'Leagues', 'Ligas')
    case 'league': return L('Liga', 'League', 'Liga')
  }
}

// The menu item that the screen on view belongs to.
function menuItemFor(screen: Screen): SiteMenuItemId | null {
  switch (screen) {
    case 'home': return 'home'
    case 'careerHub': return 'career'
    case 'multiplayer':
    case 'leagues':
    case 'league': return 'multiplayer'
    case 'ranking':
    case 'passport': return 'ranking'
    case 'trophies': return 'trophies'
    case 'friends': return 'friends'
    case 'squadBank': return 'squads'
    default: return null
  }
}

// The name of a stack entry of the app shell: the tab for its first screen, else the page name.
function shellEntryTitle(entry: ShellEntry): string {
  const rootTab = shellRootTabOf(entry.screen, entry.url)
  return rootTab ? appTabLabel(rootTab) : headerCrumb(entry.screen) ?? ''
}

// The first Career URL must wait for the flag before history is seeded. Other screens
// can render while the tab's availability is resolved.
export default function App() {
  const [careerUrlAtBoot] = useState(() => typeof location !== 'undefined' && isCareerPath(normalizedPath(location.pathname)))
  const [careerMode, setCareerMode] = useState<boolean | null>(null)
  useEffect(() => {
    let active = true
    void remoteFlagsReady().then(() => {
      if (active) setCareerMode(remoteFlag('career_mode'))
    })
    return () => { active = false }
  }, [])

  if (careerUrlAtBoot && careerMode === null) {
    return <div className="loading" role="status">{L('Carregando…', 'Loading…', 'Cargando…')}</div>
  }
  return <GameApp careerMode={careerMode} />
}

function GameApp({ careerMode }: { careerMode: boolean | null }) {
  const careerEnabled = careerMode === true
  const auth = useAuth()
  // A Patrono's streak shield is spent as soon as the app knows the tier (src/streakShield.ts).
  useAutomaticStreakShield(auth)
  const nativeRuntime = isNativeApp()
  const nativeExperience = isNativeExperience()
  const nativeCheckout = nativeExperience || !!nativeStoreProvider()
  // A half-finished draft resumes after a reload / refresh / the Stripe redirect (no lost progress).
  // A challenge deep-link takes precedence over a resume.
  const [bootDraft] = useState(() => (auth.ready && !incomingChallenge.open ? loadDraftSnapshot(auth.userId) : null))
  const [bootGame] = useState(() => (
    auth.ready && !incomingChallenge.open && initialPathIsPlay && !bootDraft ? loadGame(auth.userId) : null
  ))
  const [initialScreen] = useState<Screen>(() => {
    if (typeof location === 'undefined') return bootDraft ? 'draft' : bootGame ? 'season' : 'home'
    const playScreen: Screen = bootDraft ? 'draft' : bootGame ? 'season' : !auth.ready && initialPathIsPlay ? 'season' : 'home'
    return screenFromUrl(new URL(location.href), playScreen, bootDraft ? 'draft' : 'home', careerEnabled)
  })
  const [screen, setScreen] = useState<Screen>(initialScreen)
  const [careerResume, setCareerResume] = useState<object | null>(() =>
    careerEnabled && typeof location !== 'undefined' && normalizedPath(location.pathname) === '/carreira/jogo' ? {} : null,
  )
  // The app shell (src/appShell.ts). The site reads the flag of the width it has (a phone, a desktop;
  // between the two it stays as it is) and follows a resize. The store app waits for the answer
  // about its flags under the boot loader, then decides once.
  const phoneLayout = usePhoneLayout()
  const desktopLayout = useDesktopLayout()
  const [nativeShell, setNativeShell] = useState<boolean | null>(() => (nativeExperience ? null : false))
  // The first open of an install (src/onboarding.ts): it waits longer for its flags, under the native
  // splash, and the flow of onboarding_v1 is decided with the shell, in the same tick.
  const [firstOpen] = useState(() => nativeExperience && firstOpenCandidate())
  const decideOnboardingRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!nativeExperience) return
    let live = true
    if (firstOpen) void loadOnboardingIntro().catch(() => null)
    void remoteFlagsReady(firstOpen ? FIRST_OPEN_FLAG_WAIT_MS : APP_SHELL_FLAG_WAIT_MS).then(() => {
      if (!live) return
      decideOnboardingRef.current()
      setNativeShell(nativeAppShellOn())
    })
    return () => { live = false }
  }, [nativeExperience, firstOpen])
  const webShell: AppShellVariant | null = nativeExperience ? null : webAppShell(phoneLayout, desktopLayout)
  const shellOn = nativeExperience ? nativeShell === true : webShell !== null
  // The tabs and their stacks, while the shell is on. The state is what the screen shows; the ref is
  // ahead of it by the frame a transition waits, and is what the next move starts from.
  const [shellNav, setShellNav] = useState<ShellNav | null>(() => {
    if (!shellOn || typeof location === 'undefined') return null
    const url = initialScreen === 'careerHub' ? urlForScreen('careerHub')
      : !careerEnabled && isCareerPath(normalizedPath(location.pathname)) ? urlForScreen('home') : locationUrl()
    const restored = shellNavFromHistoryState(history.state, isScreen, careerEnabled)
    return restored && shellTop(restored).screen === initialScreen
      ? shellTopAt(restored, url)
      : shellColdNav(initialScreen, url)
  })
  const shellNavRef = useRef<ShellNav | null>(shellNav)
  // Where the page of each stack entry was left, by entry id.
  const shellScrollRef = useRef(new Map<number, number>())
  // What each history entry of this page load shows, by navigation index (`shellSignature`).
  const shellTrailRef = useRef(new Map<number, string>())
  const shellBackRef = useRef<() => boolean>(() => false)
  const shell = shellOn ? shellNav : null
  const [multiplayerCode, setMultiplayerCode] = useState<string | null>(initialMultiplayerCode)
  const [multiplayerProfileSlug, setMultiplayerProfileSlug] = useState<string | null>(initialMultiplayerProfileSlug)
  const [profileUserKey, setProfileUserKey] = useState<string | null>(initialProfileUserKey)
  const [shortProfileSlug, setShortProfileSlug] = useState<string | null>(initialShortProfileSlug)
  const [leagueKey, setLeagueKey] = useState<string | null>(initialLeagueKey)
  const [rankingInitialView, setRankingInitialView] = useState<'weekend' | undefined>(undefined)
  const [rankingInitialMode, setRankingInitialMode] = useState<OverallRankingMode | undefined>(undefined)
  useEffect(() => {
    if (screen !== 'ranking') { setRankingInitialMode(undefined); setRankingInitialView(undefined) }
  }, [screen])
  // The CTA surface that opened the Benefits screen. The screen uses it to select the offer copy.
  const [benefitsSurface, setBenefitsSurface] = useState<string | null>(null)
  // What the member call that opened the plans page promised: the page opens on the plan of that price.
  const [benefitsPromise, setBenefitsPromise] = useState<MemberCallPromise | null>(null)
  // The Black Friday offer card the Benefits screen brings into view once ("Voltar aos planos" of a
  // PIX the card checkout replaced). Leaving the screen drops it.
  const [benefitsFocus, setBenefitsFocus] = useState<BenefitsOfferFocus | null>(null)
  useEffect(() => {
    if (screen !== 'benefits') setBenefitsFocus(null)
  }, [screen])
  // The in-place member offer, with the CTA surface and the screen that opened it.
  const [memberOffer, setMemberOffer] = useState<{ surface: string; screen: Screen; promised: MemberCallPromise | null } | null>(null)
  const weekendLeague = useWeekendLeague()
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [notificationsUnread, setNotificationsUnread] = useState(0)
  // "Avisos" of the desktop rail: the notifications open next to it.
  const railNoticesRef = useRef<HTMLButtonElement | null>(null)
  const [friendsOverview, setFriendsOverview] = useState<FriendsOverview | null>(null)
  const [multiplayerRoomViewActive, setMultiplayerRoomViewActive] = useState(false)
  // The last Multiplayer lobby tab. The "Minhas ligas" tab is the leagues screen at /ligas.
  const [multiplayerLobbyTab, setMultiplayerLobbyTab] = useState<MultiplayerLobbySection>('rooms')
  const [seasonBroadcastActive, setSeasonBroadcastActive] = useState(false)
  const [challenge, setChallenge] = useState<ChallengePayload | null>(incomingChallenge.payload)
  const [shortChallengeLoading, setShortChallengeLoading] = useState(incomingShortChallengeId !== null)
  const [config, setConfig] = useState<GameConfig | null>(bootDraft?.config ?? bootGame?.config ?? null)
  const [careerApi, setCareerApi] = useState<typeof import('./career/runtime') | null>(null)
  const [career, setCareer] = useState<CareerState | null>(null)
  const [careerDraft, setCareerDraft] = useState<CareerDraftState | null>(null)
  const [careerRuntimeFailed, setCareerRuntimeFailed] = useState(false)
  const [careerDraftPool, setCareerDraftPool] = useState<readonly Squad[] | null>(null)
  const [careerLineupRev, setCareerLineupRev] = useState(0)
  const [careerError, setCareerError] = useState<string | null>(null)
  const [playDraftOffer, setPlayDraftOffer] = useState<{ owner: string | null; config: GameConfig } | null>(null)
  const [draft, setDraft] = useState<DraftState | null>(bootDraft?.draft ?? null)
  const [rosterDraft, setRosterDraft] = useState<RosterDraftState | null>(bootDraft?.rosterDraft ?? null)
  const [roster, setRoster] = useState<RosterPlayer[]>(bootGame?.roster ?? [])
  const [picks, setPicks] = useState<PickedPlayer[]>(bootGame?.picks ?? [])
  const [season, setSeason] = useState<SeasonState | null>(bootGame?.season ?? null)
  const [dailyTrace, setDailyTrace] = useState<DailyChallengeTrace | null>(bootDraft?.dailyTrace ?? bootGame?.dailyTrace ?? null)
  const [userXI, setUserXI] = useState<XIEntry[]>(bootGame?.userXI ?? [])
  const [userTeam, setUserTeam] = useState<TeamInfo | null>(bootGame?.userTeam ?? null)
  const [savedLineup, setSavedLineup] = useState<(number | null)[] | undefined>(bootGame?.lineup)
  const [savedWorldCupDraft, setSavedWorldCupDraft] = useState<DraftState | null>(bootGame?.worldCupDraft ?? null)
  const [accountOpen, setAccountOpen] = useState(() => returningFromAccountEvent(nativeCheckout))
  const [accountCheckoutIntent, setAccountCheckoutIntent] = useState<CheckoutIntent | null>(null)
  const [accountCheckoutPlan, setAccountCheckoutPlan] = useState<MembershipCheckoutRequest | null>(null)
  // The purchase of the drawer was picked signed out and came back from an Apple / Google sign-in.
  const [accountCheckoutAfterSignIn, setAccountCheckoutAfterSignIn] = useState(false)
  const [discordReturn, setDiscordReturn] = useState<DiscordReturn | null>(discordReturnFromUrl)
  const navigationIndexRef = useRef(0)
  const careerNavigationRef = useRef(0)
  const beginNavigation = useCallback(() => {
    careerNavigationRef.current += 1
    setCareerError(null)
  }, [])
  const playScreenRef = useRef<Screen>(initialScreen === 'draft' || initialScreen === 'season' ? initialScreen : 'home')
  // A screen opens at its top; Back and Forward return to where the entry was left (screenScroll.ts).
  // A season is one view per campaign, so a rematch opens at its top too.
  const screenScroll = useScreenScroll(screen === 'season' ? `season:${season?.id ?? ''}` : screen)
  // When "go home" last asked the history to step back to the Home entry (ms). That step is a fresh
  // start, not a return: the popstate it causes opens the Home at its top.
  const homeStepAtRef = useRef(0)
  // The shell is about to show another entry: the one on view keeps the place of its page, and the
  // URL it has now (a room joined from the lobby moved it). A Back or Forward of the browser has
  // already changed the URL, so it keeps the place only. Null while the shell is off.
  const leaveShellEntry = useCallback((syncUrl = true): ShellNav | null => {
    const nav = shellNavRef.current
    if (!nav || typeof window === 'undefined') return nav
    const pendingCareer = shellTop(nav).screen === 'careerHub' && normalizedPath(location.pathname) === '/carreira/jogo'
    const left = syncUrl && !pendingCareer ? shellTopAt(nav, locationUrl()) : nav
    shellScrollRef.current.set(shellTop(left).id, Math.round(window.scrollY || 0))
    shellNavRef.current = left
    return left
  }, [])
  // The model the history entry `index` now shows. The scroll places of dropped entries go with them.
  const commitShellNav = useCallback((nav: ShellNav, index: number) => {
    shellNavRef.current = nav
    shellTrailRef.current.set(index, shellSignature(nav))
    const kept = new Set<number>()
    for (const stack of Object.values(nav.stacks)) for (const entry of stack) kept.add(entry.id)
    for (const id of shellScrollRef.current.keys()) if (!kept.has(id)) shellScrollRef.current.delete(id)
  }, [])
  const navigateToScreen = useCallback((
    nextScreen: Screen,
    options: {
      replace?: boolean
      careerRun?: boolean
      multiplayerCode?: string | null
      profileSlug?: string | null
      profileUserKey?: string | null
      leagueKey?: string | null
    } = {},
  ) => {
    if (!careerEnabled && nextScreen === 'careerHub') return
    beginNavigation()
    // In the app shell the screen lands in a tab and its stack, and may come in with a transition.
    let move: ShellMove = 'none'
    let nextNav: ShellNav | null = null
    let fresh = false
    if (typeof history !== 'undefined' && typeof location !== 'undefined') {
      screenScroll.leave(navigationIndexRef.current)
      const leftNav = leaveShellEntry()
      const profileIdentifier = nextScreen === 'playerProfile'
        ? options.profileSlug
        : nextScreen === 'profile'
          ? options.profileUserKey ?? options.profileSlug
          : null
      const nextUrl = urlForScreen(nextScreen, options.multiplayerCode, profileIdentifier, options.leagueKey, careerEnabled && options.careerRun)
      const replace = options.replace || nextUrl === locationUrl()
      const nextIndex = replace ? navigationIndexRef.current : navigationIndexRef.current + 1
      let state = appHistoryState(nextIndex, nextScreen)
      if (leftNav) {
        const step = shellOpen(leftNav, nextScreen, nextUrl, { replace })
        move = step.move
        nextNav = step.nav
        fresh = !replace
        state = shellHistoryState(state, nextNav)
        commitShellNav(nextNav, nextIndex)
      }
      if (replace) history.replaceState(state, '', nextUrl)
      else history.pushState(state, '', nextUrl)
      navigationIndexRef.current = nextIndex
    }
    if (nextScreen === 'draft' || nextScreen === 'season') playScreenRef.current = nextScreen
    runShellTransition(move, () => {
      if (nextNav) setShellNav(nextNav)
      // A screen opened in the shell starts at its top, also when it is the same screen again
      // (a profile opened from a profile).
      if (fresh) screenScroll.restart()
      setMultiplayerProfileSlug(nextScreen === 'playerProfile' ? options.profileSlug?.trim().toLowerCase() || null : null)
      setProfileUserKey(nextScreen === 'profile' && isValidUserKey(options.profileUserKey) ? options.profileUserKey : null)
      setShortProfileSlug(nextScreen === 'profile' && isValidProfileSlug(options.profileSlug)
        ? options.profileSlug
        : null)
      setLeagueKey(nextScreen === 'league' ? normalizeLeagueKey(options.leagueKey) : null)
      setCareerResume(null)
      setScreen(nextScreen)
    }, screenCodeReady(nextScreen, move))
  }, [screenScroll, leaveShellEntry, commitShellNav, careerEnabled, beginNavigation])
  /** Opens the Ranking screen on the board the player came from. */
  const openRanking = useCallback((initialMode?: OverallRankingMode, initialView?: 'weekend') => {
    setRankingInitialView(initialView)
    setRankingInitialMode(initialMode)
    navigateToScreen('ranking')
  }, [navigateToScreen])
  /**
   * Opens the Benefits screen. Every route to that screen goes through here, so an old surface
   * cannot stay on the next visit, nor an old promise. A caller without a CTA surface gets the
   * default offer. `promised` is what the call printed (`memberCallPromise`): a call that showed the
   * campaign price opens the picker on the campaign year; any other call opens it on the first plan.
   */
  const openBenefitsPage = useCallback((surface?: string | null, promised?: MemberCallPromise | null) => {
    // A screen can pass a click handler straight through. Only a non-empty string is a surface.
    setBenefitsSurface(typeof surface === 'string' && surface ? surface : null)
    setBenefitsPromise(promised === 'black-friday' ? promised : null)
    navigateToScreen('benefits')
  }, [navigateToScreen])
  // The upsell handler of every screen. A contextual CTA of a free player opens the in-place offer
  // (a modal on desktop, a bottom sheet on mobile); any other call opens the membership page.
  const openBenefitsScreen = useCallback((surface?: string, promised?: MemberCallPromise | null) => {
    if (memberOfferOpens(surface, { paid: auth.paid, onMembershipPage: screen === 'benefits' })) {
      setMemberOffer({ surface, screen, promised: promised === 'black-friday' ? promised : null })
      return
    }
    openBenefitsPage(surface, promised)
  }, [auth.paid, screen, openBenefitsPage])
  // "Ver como ter" of the profile customizer: the Patrono section of the plans page, by the surface of
  // the call that was tapped (beside a Patrono lock, or under the frames of the season). A caller that
  // names none gets the lock's.
  const openPatronCustomizerOffer = useCallback((surface: string = PATRON_CUSTOMIZER_LOCK_SURFACE) => openBenefitsScreen(surface), [openBenefitsScreen])
  // "Voltar aos planos" of a Black Friday PIX that the card checkout of the same offer canceled: the
  // plans page at that offer's card. When the PIX came from the plans page, the page stays as it was
  // and only scrolls to the offer.
  const openBlackFridayOffers = useCallback((offer: BlackFridayOfferKey | null) => {
    setBenefitsFocus({ offer })
    // The PIX of the member year showed its price: the page marks that year. A Patrono offer has its own card.
    if (screen !== 'benefits') openBenefitsPage('black-friday', offer === 'member-annual' ? 'black-friday' : null)
  }, [screen, openBenefitsPage])
  const clearBenefitsFocus = useCallback(() => setBenefitsFocus(null), [])
  useEffect(() => {
    setMemberOffer(null)
  }, [screen])
  const navigateBack = useCallback(() => {
    // In the app shell Back goes down the stack of the tab on view.
    if (shellNavRef.current) {
      shellBackRef.current()
      return
    }
    beginNavigation()
    if (typeof history !== 'undefined' && navigationIndexRef.current > 0) {
      history.back()
      return
    }
    if (typeof history !== 'undefined') {
      history.replaceState(appHistoryState(0, 'home'), '', urlForScreen('home'))
    }
    navigationIndexRef.current = 0
    setMultiplayerCode(null)
    setMultiplayerProfileSlug(null)
    setProfileUserKey(null)
    setShortProfileSlug(null)
    setLeagueKey(null)
    setChallenge(null)
    setScreen('home')
  }, [beginNavigation])
  const navigateHome = useCallback(() => {
    // In the app shell the Home is the first screen of the Jogar tab.
    if (shellNavRef.current) {
      setMultiplayerCode(null)
      setChallenge(null)
      navigateToScreen('home')
      return
    }
    beginNavigation()
    if (typeof history !== 'undefined' && navigationIndexRef.current > 0) {
      homeStepAtRef.current = Date.now()
      history.go(-navigationIndexRef.current)
      return
    }
    if (typeof history !== 'undefined') {
      history.replaceState(appHistoryState(0, 'home'), '', urlForScreen('home'))
    }
    navigationIndexRef.current = 0
    setMultiplayerCode(null)
    setMultiplayerProfileSlug(null)
    setProfileUserKey(null)
    setShortProfileSlug(null)
    setLeagueKey(null)
    setChallenge(null)
    setScreen('home')
  }, [navigateToScreen, beginNavigation])
  const wakeAuth = auth.wakeAuth
  const openAccount = useCallback(() => {
    wakeAuth()
    setAccountCheckoutIntent(null)
    setAccountCheckoutPlan(null)
    setAccountCheckoutAfterSignIn(false)
    setDiscordReturn(null)
    setAccountOpen(true)
  }, [wakeAuth])
  const openAccountCheckout = useCallback((intent: CheckoutIntent) => {
    wakeAuth()
    setAccountCheckoutIntent(intent)
    setAccountCheckoutPlan(null)
    setAccountCheckoutAfterSignIn(false)
    setDiscordReturn(null)
    setAccountOpen(true)
  }, [wakeAuth])
  // The membership page picks a plan key (Patrono, a gift, a lifetime promo). The account modal
  // signs the player in when needed and then opens that checkout.
  const openAccountPlanCheckout = useCallback((request: MembershipCheckoutRequest) => {
    wakeAuth()
    setAccountCheckoutIntent(null)
    setAccountCheckoutPlan(request)
    setAccountCheckoutAfterSignIn(false)
    setDiscordReturn(null)
    setAccountOpen(true)
  }, [wakeAuth])
  // An Apple / Google sign-in that started in the purchase step of the drawer left the page. On the
  // way back the drawer opens again with that purchase, and its payment starts. The drawer is told
  // that the plan was picked signed out: an account that already holds it gets no second payment.
  const webCheckoutPending = useCheckoutAfterOAuth(auth, (waiting) => {
    if (nativeCheckout) return
    if (waiting.kind === 'intent') openAccountCheckout(waiting.intent)
    else openAccountPlanCheckout(waiting.request)
    setAccountCheckoutAfterSignIn(true)
  })
  useEffect(() => {
    if (nativeCheckout) forgetCheckoutForOAuth()
  }, [nativeCheckout])
  // A purchase holds the screen: the drawer that signs the visitor in for it and then shows its
  // payment (the PIX QR code), or the Apple / Google return that is about to open that drawer.
  const purchaseOnScreen = (!nativeCheckout && webCheckoutPending) || (accountOpen && !!(accountCheckoutIntent || accountCheckoutPlan))
  const openSubscription = useCallback(() => {
    navigateToScreen('subscription')
  }, [navigateToScreen])
  // Season has two membership CTAs: the Daily retry and the title win. Season logs the Daily retry
  // click itself. App logs the title-win click, because App knows the competition slug.
  const openSeasonBenefits = useCallback((surface: string) => {
    if (surface === 'title_win') {
      trackEvent('membership_cta_clicked', {
        surface: 'title_win',
        mode: config ? compSlug(config.league, config.mode) : undefined,
      })
    }
    openBenefitsScreen(surface)
  }, [config, openBenefitsScreen])
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const bootTheme = document.documentElement.dataset.theme
    if (bootTheme === 'light' || bootTheme === 'dark') return bootTheme
    try {
      const saved = localStorage.getItem('38-0:theme')
      if (saved === 'light' || saved === 'dark') return saved
    } catch { /* fall back to the device preference */ }
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })
  const [lang, setLangState] = useState<Lang>(getLang())
  const [rng, setRng] = useState<Rng | null>(null)
  const [drawLoading, setDrawLoading] = useState<DrawLoadingState | null>(null)
  const [nativeBootCycleComplete, setNativeBootCycleComplete] = useState(!NATIVE_APP_BUILD)
  const finishNativeBootCycle = useCallback(() => setNativeBootCycleComplete(true), [])
  const startingRef = useRef(false)
  const handledDiscordReturnRef = useRef(false)
  const handledFriendChallengeOpenRef = useRef(false)
  const handledShareRouteRef = useRef(false)
  const shortChallengeRequestRef = useRef(0)
  const [storageOwner, setStorageOwner] = useState<string | null | undefined>(auth.ready ? auth.userId : undefined)

  // Invalidate even when A signs out and signs back in before a request finishes.
  const careerOwnerLifetime = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    if (!careerEnabled || !auth.ready || storageOwner !== auth.userId) return
    const lifetime = new AbortController()
    careerOwnerLifetime.current = lifetime
    return () => lifetime.abort()
  }, [auth.ready, auth.userId, storageOwner, careerEnabled])

  const careerOwnerGuard = () => {
    const lifetime = careerOwnerLifetime.current
    return () => !!lifetime && !lifetime.signal.aborted && activeStorageUser() === storageOwner
  }

  const careerNavigationGuard = () => {
    const ownerStillCurrent = careerOwnerGuard()
    const navigation = careerNavigationRef.current
    return () => ownerStillCurrent() && navigation === careerNavigationRef.current
  }

  const adoptingAnonymousCareer = careerMode !== false && auth.ready &&
    storageOwner === null && auth.userId !== null && hasAnonymousCareerSave()
  useEffect(() => {
    if (!careerEnabled || careerApi || careerRuntimeFailed) return
    if (!adoptingAnonymousCareer && screen !== 'careerHub' && !config?.careerId) return
    let active = true
    void import('./career/runtime').then(
      (api) => { if (active) setCareerApi(api) },
      (error: unknown) => {
        if (!active) return
        console.warn('[career] Runtime could not be loaded', error)
        setCareerRuntimeFailed(true)
      },
    )
    return () => { active = false }
  }, [adoptingAnonymousCareer, screen, config?.careerId, careerApi, careerRuntimeFailed, careerEnabled])

  useEffect(() => {
    if (!careerEnabled || !careerApi || storageOwner !== auth.userId) return
    setCareer(careerApi.loadCareer(storageOwner))
    setCareerDraft(careerApi.loadCareerDraft(storageOwner))
  }, [careerApi, storageOwner, auth.userId, careerEnabled])

  const restoreSavedGame = useCallback(async (save: SaveData, owner: string | null, ownerStillCurrent?: () => boolean): Promise<boolean> => {
    const { newMatchRng, restoreMatchRng } = await import('./gameFlow')
    if (activeStorageUser() !== owner || (ownerStillCurrent && !ownerStillCurrent())) return false
    setRng(() => save.rngState === undefined ? newMatchRng() : restoreMatchRng(save.rngState))
    setConfig(save.config)
    setRoster(save.roster ?? [])
    setPicks(save.picks ?? [])
    setUserXI(save.userXI)
    setUserTeam(save.userTeam)
    setSavedLineup(save.lineup)
    setSavedWorldCupDraft(save.worldCupDraft ?? null)
    setDailyTrace(save.dailyTrace ?? null)
    setSeason(save.season)
    setDraft(null)
    setRosterDraft(null)
    return true
  }, [])

  // Every non-Home cold URL gets an in-app Home entry beneath it. That makes the first Back land
  // inside the app on both web and Android, while a second Back/exit from Home leaves the app.
  useEffect(() => {
    if (typeof history === 'undefined' || typeof location === 'undefined') return
    const existing = appNavigationEntry(history.state)
    if (!careerEnabled && isCareerPath(normalizedPath(location.pathname))) {
      history.replaceState(appHistoryState(0, 'home'), '', urlForScreen('home'))
      return
    }
    if (existing) {
      navigationIndexRef.current = existing.index
      if (existing.screen === 'draft' || existing.screen === 'season') playScreenRef.current = existing.screen
      return
    }
    if (initialScreen === 'home') {
      navigationIndexRef.current = 0
      history.replaceState(appHistoryState(0, 'home'), '', urlForScreen('home'))
      return
    }
    const initialProfileIdentifier = initialScreen === 'playerProfile'
      ? initialMultiplayerProfileSlug
      : initialProfileUserKey ?? initialShortProfileSlug
    const requestedUrl = initialScreen === 'careerHub' && normalizedPath(location.pathname) === '/carreira/jogo'
      ? locationUrl()
      : urlForScreen(initialScreen, initialMultiplayerCode, initialProfileIdentifier, initialLeagueKey)
    const homeUrl = seededHomeUrl(location.href)
    history.replaceState(appHistoryState(0, 'home'), '', homeUrl)
    history.pushState(appHistoryState(1, initialScreen, null), '', requestedUrl)
    navigationIndexRef.current = 1
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // The app shell keeps its model in step with the screen. It turns on with the screen on view in
  // its tab (the store app decides after its flags answer; the site follows the width of the
  // window), and a screen change no move of the shell made (the account changed) is placed in the
  // tab that owns it. The history entry on view carries the model, for Back, Forward and a reload.
  // After the effect above on purpose: that one writes the first history entries.
  useLayoutEffect(() => {
    if (typeof history === 'undefined' || typeof location === 'undefined') return
    if (!shellOn) {
      shellNavRef.current = null
      if (shellNav) setShellNav(null)
      return
    }
    const known = shellNav ?? shellNavFromHistoryState(history.state, isScreen, careerEnabled)
    const next = !known
      ? shellColdNav(screen, locationUrl())
      : shellTop(known).screen === screen ? known : shellPlace(known, screen, locationUrl()).nav
    if (next === shellNav) return
    commitShellNav(next, navigationIndexRef.current)
    setShellNav(next)
  }, [shellOn, shellNav, screen, commitShellNav, careerEnabled])
  useEffect(() => {
    if (!shell || typeof history === 'undefined') return
    if (shellNavFromHistoryState(history.state, isScreen, careerEnabled) && shellTrailRef.current.has(navigationIndexRef.current)) return
    history.replaceState(shellHistoryState(appHistoryState(navigationIndexRef.current, screen), shell), '', locationUrl())
    shellTrailRef.current.set(navigationIndexRef.current, shellSignature(shell))
  }, [shell, screen, careerEnabled])

  useEffect(() => {
    if (screen === 'draft' || screen === 'season') playScreenRef.current = screen
  }, [screen])

  useEffect(() => {
    if (!bootGame) return
    void restoreSavedGame(bootGame, auth.userId)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // The language and the night edition switch live in the ≡ menu.
  const pickLang = useCallback((l: Lang) => {
    if (l !== lang) trackEvent('language_changed', { from_locale: lang, to_locale: l })
    setLang(l) // updates the module-level language read by every L()/posLabel call
    setLangState(l) // re-renders the whole tree so those strings re-evaluate
  }, [lang])
  const toggleTheme = useCallback(() => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark'
    trackEvent('theme_changed', { from_theme: theme, to_theme: nextTheme })
    setTheme(nextTheme)
  }, [theme])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('38-0:theme', theme)
    updateNativeChromeTheme(theme)
  }, [theme])

  // Join signed-in journeys across devices without sending Supabase UUIDs or profile fields to GA.
  // setAnalyticsIdentity hashes the UUID inside the analytics boundary and clears it on sign-out.
  useEffect(() => {
    if (!auth.ready) return
    void setAnalyticsIdentity(auth.userId, {
      account_type: auth.isRegistered ? 'registered' : auth.userId ? 'anonymous' : 'guest',
      membership_status: auth.paid ? 'member' : 'free',
      app_surface: nativeExperience ? 'native' : 'web',
      preferred_locale: lang,
    })
  }, [auth.ready, auth.userId, auth.isRegistered, auth.paid, nativeExperience, lang])

  // Sync <html lang> and the tab title with the detected/chosen language on load.
  useEffect(() => {
    setLang(lang)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Legacy support CTAs route to store-managed membership; no external support payment flow ships.
  useEffect(() => {
    const open = () => {
      trackEvent('support_clicked', { surface: 'ad_slot' })
      openBenefitsPage('ad_slot')
    }
    window.addEventListener(OPEN_SUPPORT_EVENT, open)
    return () => window.removeEventListener(OPEN_SUPPORT_EVENT, open)
  }, [openBenefitsPage])

  // The ad slots are now membership CTAs — opening the account modal (no prop-drilling).
  useEffect(() => {
    const open = () => { trackEvent('membership_cta_clicked', { surface: 'ad_slot' }); openAccount() }
    window.addEventListener(OPEN_MEMBERSHIP_EVENT, open)
    return () => window.removeEventListener(OPEN_MEMBERSHIP_EVENT, open)
  }, [openAccount])

  // The quiet line below a filled unit goes to the full Benefits screen, not the account modal.
  // The event detail names the CTA surface. An event without a surface comes from a filled unit.
  useEffect(() => {
    const open = (event: Event) => {
      const surface = openBenefitsSurface(event) ?? 'filled_ad'
      trackEvent('membership_cta_clicked', { surface })
      openBenefitsScreen(surface, openBenefitsPromise(event))
    }
    window.addEventListener(OPEN_BENEFITS_EVENT, open)
    return () => window.removeEventListener(OPEN_BENEFITS_EVENT, open)
  }, [openBenefitsScreen])

  // A ?play= landing link opens a specific competition — log it once per session as the top of the
  // deep-link "challenge" funnel (challenge_started / challenge_completed follow downstream).
  useEffect(() => {
    if (typeof location === 'undefined') return
    const play = new URLSearchParams(location.search).get('play')
    if (play) trackChallengeLinkOpened(play)
  }, [])

  // Warm the bundled pools as before. An explicitly different catalog must be available before
  // showing (or autosaving) the restored game. The saved draft deck and season are not rebuilt.
  const playConfig = screen === 'draft' || screen === 'season' ? config : null
  const requiresCatalog = !!playConfig && playConfig.catalogRevision !== undefined &&
    (playConfig.engineVersion !== 8 || playConfig.catalogRevision !== LEGACY_CATALOG_REVISION)
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  const [catalogCheck, setCatalogCheck] = useState<{ config: GameConfig; attempt: number; ready: boolean } | null>(null)
  const checkedCatalog = catalogCheck?.config === playConfig && catalogCheck.attempt === catalogAttempt ? catalogCheck : null
  const playPoolReady = !requiresCatalog || checkedCatalog?.ready === true
  useEffect(() => {
    if (!playConfig || !auth.ready || storageOwner !== auth.userId) return
    let live = true
    void import('./gameFlow')
      .then(({ preloadPoolForConfig }) => preloadPoolForConfig(playConfig))
      .then(() => {
        if (live && requiresCatalog) setCatalogCheck({ config: playConfig, attempt: catalogAttempt, ready: true })
      })
      .catch((error: unknown) => {
        if (!live) return
        console.warn('[solo] Saved game catalog could not be loaded', error)
        if (requiresCatalog) setCatalogCheck({ config: playConfig, attempt: catalogAttempt, ready: false })
      })
    return () => { live = false }
  }, [playConfig, requiresCatalog, catalogAttempt, auth.ready, auth.userId, storageOwner])

  // Persist the draft-in-progress on every change, so a reload/refresh/Stripe redirect resumes it.
  useEffect(() => {
    if (!auth.ready || storageOwner !== auth.userId || !playPoolReady) return
    if (screen === 'draft' && config && !config.careerId && (draft || rosterDraft)) {
      saveDraftSnapshot({ config, draft, rosterDraft, dailyTrace }, auth.userId)
    }
  }, [screen, config, draft, rosterDraft, dailyTrace, auth.ready, auth.userId, storageOwner, playPoolReady])

  // The in-memory campaign is finished: it only reads state and (for a Daily) submits its result —
  // it never writes into a campaign slot again, so adopting it across an anonymous -> account
  // sign-in is safe even when the account has its own progress.
  const inMemoryCampaignOver = screen === 'season' && !!season &&
    (season.phase === 'champion' || season.phase === 'eliminated' || season.phase === 'failed')

  // Auth resolves after the app tree mounts. Never keep account A's in-memory run when the owner
  // changes to B; load only the new owner's scoped draft. Anonymous -> account is the one exception:
  // AuthProvider synchronously claims that anonymous bucket, so the current intent can continue.
  useEffect(() => {
    if (!auth.ready) return
    const previousOwner = storageOwner
    const nextOwner = auth.userId
    if (previousOwner === nextOwner) {
      if (nextOwner) clearAnonymousGameClaimResult(nextOwner)
      return
    }
    // Keep the previous owner until the lazy runtime can examine the anonymous save.
    // A failed import must still allow sign-in and leaves the anonymous save untouched.
    if (adoptingAnonymousCareer && !careerApi && !careerRuntimeFailed) return
    const anonymousClaim = nextOwner ? pendingAnonymousGameClaimResult(nextOwner) : null
    const adoptingCareer = careerEnabled && careerApi && previousOwner === null && nextOwner
      ? careerApi.adoptAnonymousCareer(nextOwner) : false
    setStorageOwner(nextOwner)
    setCareerError(null)
    setPlayDraftOffer(null)
    setCareerDraftPool(null)
    setCareer(careerApi?.loadCareer(nextOwner) ?? null)
    setCareerDraft(careerApi?.loadCareerDraft(nextOwner) ?? null)
    if (config?.careerId && previousOwner === null && nextOwner) {
      if (adoptingCareer) return
      setSeason(null)
      setConfig(null)
      navigateToScreen('careerHub', { replace: true })
      return
    }
    if (previousOwner === null && nextOwner && anonymousClaim) {
      if (anonymousClaim.safeToAdoptInMemory) return
      if (inMemoryCampaignOver) {
        // The critical funnel: an anonymous player finishes the Daily and signs in ON the result
        // screen to rank. Keep the terminal campaign mounted so the submission happens. Its
        // season-over autosave clears the save slot it now owns, so park the account's own
        // progress under ':orphan' first — it resurfaces as soon as the slot is vacant again.
        preserveAccountGameProgress(nextOwner)
        return
      }
    }

    const currentUrl = new URL(location.href)
    const path = normalizedPath(currentUrl.pathname)
    const challengeRoute = isChallengeUrl(currentUrl)
    const restoredDraft = challengeRoute ? null : loadDraftSnapshot(nextOwner)
    // Only a cold auth resolution may hydrate /play directly. Switching accounts mid-run keeps the
    // existing isolation behavior: reset to that account's Home (or its resumable draft), rather
    // than silently opening a different account's saved season.
    const restoredGame = previousOwner === undefined && path === '/play' && !restoredDraft ? loadGame(nextOwner) : null
    const nextScreen = screenFromUrl(
      currentUrl,
      restoredDraft ? 'draft' : restoredGame ? 'season' : 'home',
      restoredDraft ? 'draft' : 'home',
      careerEnabled,
    )
    setConfig(restoredDraft?.config ?? restoredGame?.config ?? null)
    setDraft(restoredDraft?.draft ?? null)
    setRosterDraft(restoredDraft?.rosterDraft ?? null)
    setDailyTrace(restoredDraft?.dailyTrace ?? restoredGame?.dailyTrace ?? null)
    setSeason(null)
    setRoster([])
    setPicks([])
    setUserXI([])
    setUserTeam(null)
    setSavedLineup(undefined)
    setSavedWorldCupDraft(null)
    setRng(null)
    setChallenge(nextScreen === 'challenge' ? challengeFromSearch(currentUrl.search) : null)
    setMultiplayerCode(nextScreen === 'multiplayer' ? multiplayerCodeFromUrl(currentUrl.href) : null)
    setMultiplayerProfileSlug(nextScreen === 'playerProfile' ? multiplayerProfileSlugFromUrl(currentUrl.href) : null)
    setProfileUserKey(nextScreen === 'profile' ? profileUserKeyFromUrl(currentUrl.href) : null)
    setShortProfileSlug(nextScreen === 'profile' ? shortProfileSlugFromUrl(currentUrl.href) : null)
    setLeagueKey(nextScreen === 'league' ? leagueKeyFromUrl(currentUrl.href) : null)
    if (restoredGame && nextScreen === 'season') void restoreSavedGame(restoredGame, nextOwner)
    if (nextScreen === 'draft' && path === '/') navigateToScreen('draft')
    else if (nextScreen === 'home' && path === '/play') navigateBack()
    else {
      if (nextScreen === 'draft' || nextScreen === 'season') playScreenRef.current = nextScreen
      setScreen(nextScreen)
    }
  }, [auth.ready, auth.userId, storageOwner, adoptingAnonymousCareer, careerApi, careerRuntimeFailed]) // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch the published Daily data once per boot.
  //
  // App and Home share the same cached request. Anonymous users retain the public agenda fallback.
  useEffect(() => {
    const dayKey = dailyChallengeDateIso(challengeDayIndex(Date.now()))
    if (auth.ready && auth.userId) void loadDailyHomeSnapshot(auth.userId, dayKey)
    else if (auth.ready) void loadDailyAgenda(dayKey)
  }, [auth.ready, auth.userId])

  // App keeps one friends subscription for the full signed-in session.
  useEffect(() => {
    if (!auth.ready || !auth.isRegistered) {
      setFriendsStoreSession(null)
      setFriendsOverview(null)
      return
    }
    setFriendsOverview(null)
    setFriendsStoreSession(auth.userId)
    return subscribeFriends(setFriendsOverview)
  }, [auth.ready, auth.isRegistered, auth.userId])

  // Navigation refreshes stale data. Realtime invalidations refresh it immediately.
  useEffect(() => {
    if (!auth.ready || !auth.isRegistered) return
    if (screen !== 'home' && screen !== 'friends' && screen !== 'profile') return
    void refreshFriends()
  }, [auth.ready, auth.isRegistered, auth.userId, screen])

  useEffect(() => {
    if (!auth.ready || !auth.isRegistered) return
    startPresence()
    return () => {
      stopPresence()
    }
  }, [auth.ready, auth.isRegistered, auth.userId])

  // A completed Daily result is stored in a tiny per-account outbox before its first Edge call.
  // Recover a tiny bounded batch on auth/app start; normal gameplay never creates a polling loop.
  useEffect(() => {
    if (!auth.ready || !auth.isRegistered || !auth.userId) return
    const owner = auth.userId
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const recover = async () => {
      if (stopped) return
      await recoverPendingDailySubmission(owner)
      if (stopped) return
      const nextDelay = nextPendingDailyRecoveryDelay(owner)
      if (nextDelay !== null) {
        // A precise one-shot deadline, not a polling loop. Limit due backlog to three calls per
        // 30-second window; retained failures carry their own 30s/5m/1h nextAttemptAt.
        timer = setTimeout(() => { void recover() }, Math.max(30_000, nextDelay))
      }
    }
    timer = setTimeout(() => { void recover() }, 750)
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }, [auth.ready, auth.isRegistered, auth.userId])

  // What a trial checkout answered on the way back (started or refused), until the player closes it.
  const [checkoutTrialNotice, setCheckoutTrialNotice] = useState<CheckoutTrialNotice | null>(null)

  // Coming back from checkout (?paid=1) or the billing portal (?account=1): re-read the
  // profile (the webhook updates it) and pop the account panel. Clean the param so a refresh
  // doesn't re-trigger it.
  useEffect(() => {
    if (nativeCheckout || typeof location === 'undefined') return
    const params = new URLSearchParams(location.search)
    const back = params.get('paid') !== null || params.get('account') !== null
    const paidReturn = params.get('paid') === '1'
    if (!back) return
    // The auth session and payment webhook can both land after the external redirect. Wait until the
    // session is restored, then poll long enough for slower Asaas webhook delivery.
    if (!auth.ready || !auth.userId) return
    let stopped = false
    let tries = 0
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const owner = auth.userId
    const poll = async () => {
      if (stopped) return
      const billing = paidReturn ? await import('./billing') : null
      const sync = billing?.hasPendingAsaasCheckoutRecovery() ? await billing.syncPendingAsaasCheckout() : null
      if (stopped) return
      const paid = await auth.refreshProfile()
      if (stopped) return
      // A trial checkout (docs/member-trial.md) comes back unpaid: the trial started (the profile is
      // a member, nothing was charged) or was refused. Neither is a purchase to count.
      const trial = billing ? await settleCheckoutTrial(owner, sync?.trial, paid) : null
      if (trial?.notice && !stopped) setCheckoutTrialNotice(trial.notice)
      if (billing && (paid || trial?.refused)) billing.clearPendingAsaasCheckoutRecovery()
      if (paid && billing && !trial) trackMembershipPurchasedOnce()
      if (stopped) return
      tries += 1
      if (!paid && !trial?.refused && tries < PENDING_CHECKOUT_RECOVERY_MAX_ATTEMPTS) {
        retryTimer = setTimeout(() => { void poll() }, pendingCheckoutRecoveryDelayMs(tries))
      }
    }
    void poll()
    if (typeof history !== 'undefined') {
      const url = new URL(location.href)
      url.searchParams.delete('paid')
      url.searchParams.delete('account')
      history.replaceState(appHistoryState(navigationIndexRef.current, screen), '', url.pathname + url.search)
    }
    return () => {
      stopped = true
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [auth.ready, auth.userId, nativeCheckout]) // eslint-disable-line react-hooks/exhaustive-deps

  // Discord deep links from the server button (?discord=verify) and OAuth callback
  // (?discord=linked/error) open the account panel. Successful returns refresh the profile so the
  // connected state appears without a reload.
  useEffect(() => {
    if (typeof location === 'undefined' || handledDiscordReturnRef.current) return
    const params = new URLSearchParams(location.search)
    const discord = params.get('discord')
    if (!discord) return
    handledDiscordReturnRef.current = true
    wakeAuth()
    if (discord === 'linked') {
      void auth.refreshProfile().then(() => {
        trackEvent('discord_link_completed', { surface: 'discord_oauth' })
      })
    }
    if (typeof history !== 'undefined') {
      const url = new URL(location.href)
      url.searchParams.delete('discord')
      url.searchParams.delete('reason')
      history.replaceState(appHistoryState(navigationIndexRef.current, screen), '', url.pathname + url.search)
    }
  }, [auth, wakeAuth])

  // A "challenge a friend" link landed — log it once (valid or broken), so the funnel is visible.
  useEffect(() => {
    if (!incomingChallenge.open || incomingShortChallengeId || handledFriendChallengeOpenRef.current) return
    handledFriendChallengeOpenRef.current = true
    trackEvent('friend_challenge_opened', { valid: !!incomingChallenge.payload, mode: incomingChallenge.payload ? compSlug(incomingChallenge.payload.league, incomingChallenge.payload.mode) : 'invalid' }, { link_type: 'param' })
  }, [])

  // Resolves a short challenge link (/d/<id>). On success the URL becomes the long ?desafio= link,
  // so refresh, Back and the auth hand-over reuse the existing challenge flow. Only the landing
  // counts an open and reports the funnel; Back to a link that never resolved only reads it again.
  const resolveShortChallenge = useCallback((linkId: string, landing: boolean) => {
    const request = ++shortChallengeRequestRef.current
    setShortChallengeLoading(true)
    void (async () => {
      const opened = await openShortChallengeLink(linkId, landing)
      const payload = opened?.link.challenge ?? null
      if (landing) {
        if (opened) attachReferralId(opened.authorKey)
        trackEvent('share_link_opened', { kind: 'challenge', link_id: linkId, valid: !!payload })
        trackEvent('friend_challenge_opened', { valid: !!payload, mode: payload ? compSlug(payload.league, payload.mode) : 'invalid' }, { link_type: 'short', link_id: linkId })
      }
      if (request !== shortChallengeRequestRef.current) return
      setShortChallengeLoading(false)
      // The player may have left this link while it loaded.
      const current = parseShareRoute(location.pathname)
      if (!opened || current?.kind !== 'challenge' || current.id !== linkId) return
      const url = new URL(location.href)
      url.pathname = '/'
      url.searchParams.set(challengeParamKey(getLang()), opened.link.token)
      history.replaceState(appHistoryState(navigationIndexRef.current, 'challenge'), '', `${url.pathname}${url.search}${url.hash}`)
      setChallenge(payload)
    })()
  }, [])

  // Play and Career share the live game state, but save in separate slots. On return to Play,
  // hydrate an ordinary draft or land on Home, where an ordinary season can be resumed.
  const playReturn = useCallback((href: string, target: Screen): DraftSnapshot | null | undefined => {
    if (!config?.careerId || normalizedPath(new URL(href, location.origin).pathname) !== '/play') return
    const saved = target === 'draft' && auth.ready && storageOwner === auth.userId ? loadDraftSnapshot(storageOwner) : null
    return saved && !saved.config.careerId ? saved : null
  }, [config?.careerId, storageOwner, auth.ready, auth.userId])

  const restorePlayDraft = useCallback((saved: DraftSnapshot) => {
    setConfig(saved.config)
    setDraft(saved.draft)
    setRosterDraft(saved.rosterDraft)
    setDailyTrace(saved.dailyTrace ?? null)
    setSeason(null)
    setSavedLineup(undefined)
    setRng(null)
  }, [])

  // Browser history and retained shell entries use the same restoration paths.
  const showLocation = useCallback((nextScreen: Screen, href: string, playDraft?: DraftSnapshot | null) => {
    const url = new URL(href, location.origin)
    setCareerResume(careerEnabled && normalizedPath(url.pathname) === '/carreira/jogo' ? {} : null)
    if (playDraft) restorePlayDraft(playDraft)
    setMultiplayerCode(nextScreen === 'multiplayer' ? multiplayerCodeFromUrl(url.href) : null)
    setMultiplayerProfileSlug(nextScreen === 'playerProfile' ? multiplayerProfileSlugFromUrl(url.href) : null)
    setProfileUserKey(nextScreen === 'profile' ? profileUserKeyFromUrl(url.href) : null)
    setShortProfileSlug(nextScreen === 'profile' ? shortProfileSlugFromUrl(url.href) : null)
    setLeagueKey(nextScreen === 'league' ? leagueKeyFromUrl(url.href) : null)
    setChallenge(nextScreen === 'challenge' ? challengeFromSearch(url.search) : null)
    const shareRoute = nextScreen === 'challenge' ? parseShareRoute(url.pathname) : null
    if (shareRoute?.kind === 'challenge') resolveShortChallenge(shareRoute.id, false)
    if (nextScreen === 'draft' || nextScreen === 'season') playScreenRef.current = nextScreen
    setScreen(nextScreen)
  }, [careerEnabled, resolveShortChallenge, restorePlayDraft])

  // The app shell shows the entry on top of `step`: Back, or a tap on the tab bar. The page comes
  // back where that entry was left. When the history entry under this one already shows exactly
  // that, the step is a history Back, so the browser's own Back button stays in line.
  const showShellStep = useCallback((step: ShellStep) => {
    if (typeof history === 'undefined') return
    beginNavigation()
    const entry = shellTop(step.nav)
    const careerGame = careerEnabled && normalizedPath(new URL(entry.url, location.origin).pathname) === '/carreira/jogo'
    const playDraft = playReturn(entry.url, entry.screen)
    const nextScreen = careerGame ? 'careerHub' : playDraft ? 'draft' : playDraft === null ? 'home' : entry.screen
    const href = playDraft === null ? urlForScreen('home') : entry.url
    const nav = nextScreen === entry.screen && href === entry.url
      ? step.nav
      : shellPlace(step.nav, nextScreen, careerGame ? urlForScreen('careerHub') : href).nav
    const top = shellTop(nav)
    const index = navigationIndexRef.current
    screenScroll.leave(index)
    if (index > 0 && shellTrailRef.current.get(index - 1) === shellSignature(step.nav)) {
      history.back()
      return
    }
    const nextIndex = index + 1
    history.pushState(shellHistoryState(appHistoryState(nextIndex, nextScreen), nav), '', href)
    navigationIndexRef.current = nextIndex
    commitShellNav(nav, nextIndex)
    const landing = shellScrollRef.current.get(top.id) ?? 0
    runShellTransition(step.move, () => {
      setShellNav(nav)
      screenScroll.land(landing)
      showLocation(nextScreen, href, playDraft)
    }, screenCodeReady(nextScreen, step.move))
  }, [screenScroll, commitShellNav, showLocation, careerEnabled, playReturn, beginNavigation])
  // Back in the app shell: down the stack of the tab on view, then from the first screen of another
  // tab to Jogar. False on the first screen of Jogar: nothing is under it.
  const shellGoBack = useCallback((): boolean => {
    const nav = leaveShellEntry()
    const step = nav ? shellBack(nav) : null
    if (!step) return false
    showShellStep(step)
    return true
  }, [leaveShellEntry, showShellStep])
  useLayoutEffect(() => {
    shellBackRef.current = shellGoBack
  }, [shellGoBack])
  // A tap on the tab bar. The tab on view goes back to its first screen; on that screen, the page
  // goes to its top.
  const selectShellTab = useCallback((tab: AppTab) => {
    if (tab === 'career' && !careerEnabled) return
    const nav = leaveShellEntry()
    if (!nav) return
    trackTabSwitch(nav.tab, tab)
    const step = shellSelectTab(nav, tab)
    if (step.move === 'none') {
      window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' })
      return
    }
    showShellStep(step)
  }, [leaveShellEntry, showShellStep, careerEnabled])

  // A short link landed. /s/<code> was already rewritten to the invite URL, so only log it (no room
  // code reaches analytics). /d/<id> resolves its payload.
  useEffect(() => {
    if (!incomingShareRoute || handledShareRouteRef.current) return
    handledShareRouteRef.current = true
    if (incomingShareRoute.kind === 'room') trackEvent('share_link_opened', { kind: 'room' })
    else resolveShortChallenge(incomingShareRoute.id, true)
  }, [resolveShortChallenge])

  useEffect(() => {
    if (accountOpen && auth.paid) preloadSubscription()
  }, [accountOpen, auth.paid])

  // Virtual pageview on every screen change. trackScreen also closes the previous screen's active
  // engagement timer, so Paths and screen-duration reports share the same transition boundary.
  useEffect(() => {
    if (screen === 'admin' || careerResume) return
    trackScreen(
      screen === 'squadBank' ? 'squad_bank' : screen === 'playerProfile' ? 'player_profile' : screen === 'careerStats' ? 'career_stats' : screen === 'careerHub' ? 'career_mode'
        : screen === 'dailyArchive' ? 'daily_archive' : screen === 'dailyRematch' ? 'daily_rematch' : screen,
      lang,
      config
        ? {
            league: config.league, mode: config.mode, stars: config.stars,
            encyclopedia: config.encyclopedia, manager: config.manager, daily: isRankedDaily(config),
          }
        : undefined,
    )
  }, [screen, lang, config, careerResume])

  const offeredDraft = careerEnabled && playDraftOffer?.owner === auth.userId ? playDraftOffer.config : null
  const handleContinue = async () => {
    const owner = auth.userId
    if (offeredDraft) {
      const saved = loadDraftSnapshot(owner)
      setPlayDraftOffer(null)
      if (saved && !saved.config.careerId) {
        restorePlayDraft(saved)
        navigateToScreen('draft')
        return
      }
    }
    const save = loadGame(owner)
    if (!save) return
    if (await restoreSavedGame(save, owner)) navigateToScreen('season')
  }

  const handleCreateCareer = (details: { managerName: string; clubName: string; division: CareerDivision; region: CareerRegion }) => {
    setCareerError(null)
    const seed = (Date.now() >>> 0)
    const created = careerApi!.createCareer({
      managerName: details.managerName,
      clubName: details.clubName,
      division: details.division,
      region: details.region,
      seed,
    })
    if (!careerApi!.saveCareer(created, storageOwner)) {
      setCareerError(L('Não foi possível salvar a carreira neste dispositivo.', 'Could not save the career on this device.', 'No se pudo guardar la carrera en este dispositivo.'))
      return
    }
    setCareer(created)
  }

  const handleStartCareerSeason = async (overrideCareer?: CareerState) => {
    const active = overrideCareer ?? career
    if (!active || active.status !== 'ready') return
    const ownerStillCurrent = careerNavigationGuard()
    if (!ownerStillCurrent()) return
    setCareerError(null)
    const { newGameSeed } = await import('./gameFlow')
    if (!ownerStillCurrent()) return
    const seed = newGameSeed()

    // Season 1 onboarding: open the 22-player Free-Choice Career Draft!
    if (active.squad.length < (careerApi?.MIN_CAREER_SQUAD_SIZE ?? 16)) {
      try {
        const gameCfg = careerApi!.careerGameConfig(active, seed)
        const { loadCatalogPool } = await import('./catalogPools')
        const pool = await loadCatalogPool(gameCfg.league, false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
        if (!ownerStillCurrent()) return
        const nextCareerDraft = careerApi!.startCareerPlayerDraft(pool, seed, auth.paid ? 4 : 3)
        const draftingCareer = careerApi!.beginCareerSeasonDraft(active, seed)
        if (!careerApi!.saveCareerDraft(nextCareerDraft, storageOwner) || !careerApi!.saveCareer(draftingCareer, storageOwner)) {
          setCareerError(L('Não foi possível salvar o draft da carreira.', 'Could not save the career draft.', 'No se pudo guardar el draft de carrera.'))
          return
        }
        setCareerDraftPool(pool)
        setCareerDraft(nextCareerDraft)
        setCareer(draftingCareer)
        setConfig(gameCfg)
        setDraft(null)
        setRosterDraft(null)
        setSeason(null)
        navigateToScreen('draft', { careerRun: true })
      } catch {
        if (!ownerStillCurrent()) return
        setCareerError(L('Não foi possível carregar os elencos do draft.', 'Could not load draft squads.', 'No se pudieron cargar las plantillas del draft.'))
      }
      return
    }

    void handleStart(careerApi!.careerGameConfig(active, seed))
  }

  const restoreCareerSeason = async (active: CareerState, stillCurrent: () => boolean) => {
    const save = careerApi!.resumableCareerSeason(active, storageOwner)
    return save?.config.careerId === active.id && save.config.seed === active.activeSeed
      && await restoreSavedGame(save, auth.userId, stillCurrent)
  }

  const handleContinueCareerSeason = async () => {
    if (!careerApi || !career || career.status !== 'in-season') return
    const stillCurrent = careerNavigationGuard()
    if (!stillCurrent()) return
    setCareerError(null)
    try {
      if (await restoreCareerSeason(career, stillCurrent) && stillCurrent()) {
        navigateToScreen('season', { careerRun: true })
        return
      }
    } catch (error: unknown) {
      if (stillCurrent()) console.warn('[career] Saved season could not be resumed', error)
    }
    if (!stillCurrent()) return
    setCareerError(L('O progresso desta temporada não está disponível. A carreira foi preservada; nenhum resultado será reiniciado.', 'This season checkpoint is unavailable. Your career is preserved; no results will be restarted.', 'El progreso de esta temporada no está disponible. Se conserva la carrera sin reiniciar resultados.'))
  }

  const ensureCareerDraftPool = async (region = career?.region): Promise<readonly Squad[]> => {
    if (careerDraftPool && careerDraftPool.length > 0) return careerDraftPool
    const ownerStillCurrent = careerOwnerGuard()
    const { loadCatalogPool } = await import('./catalogPools')
    const league = careerApi!.careerLeaguePoolFor(region)
    const pool = await loadCatalogPool(league, false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
    if (ownerStillCurrent()) setCareerDraftPool(pool)
    return pool
  }

  const restoreCareerDraft = async (active: CareerState, saved: CareerDraftState, stillCurrent: () => boolean) => {
    if (active.activeSeed !== saved.seed) return false
    await ensureCareerDraftPool(active.region)
    if (!stillCurrent()) return false
    setCareerDraft(saved)
    setConfig(careerApi!.careerGameConfig(active, saved.seed))
    setDraft(null)
    setRosterDraft(null)
    setSeason(null)
    return true
  }

  const handleContinueCareerDraft = async () => {
    if (!careerApi || !career || career.status !== 'drafting') return
    const stillCurrent = careerNavigationGuard()
    if (!stillCurrent()) return
    setCareerError(null)
    const saved = careerDraft ?? careerApi.loadCareerDraft(storageOwner)
    try {
      if (saved && await restoreCareerDraft(career, saved, stillCurrent) && stillCurrent()) {
        navigateToScreen('draft', { careerRun: true })
        return
      }
    } catch {
      if (!stillCurrent()) return
      setCareerError(L('Não foi possível carregar os elencos do draft.', 'Could not load draft squads.', 'No se pudieron cargar las plantillas del draft.'))
      return
    }
    if (!stillCurrent()) return
    setCareerError(L('O draft salvo não está disponível. A carreira foi preservada.', 'The saved draft is unavailable. Your career is preserved.', 'El draft guardado no está disponible. Se conserva la carrera.'))
  }

  const persistCareerDraft = (next: CareerDraftState) => {
    if (!careerApi!.saveCareerDraft(next, storageOwner)) {
      setCareerError(L(
        'Não foi possível salvar o draft da carreira. Tente a ação novamente.',
        'Could not save the career draft. Try the action again.',
        'No se pudo guardar el draft de carrera. Vuelve a intentar la acción.',
      ))
      return
    }
    setCareerError(null)
    setCareerDraft(next)
  }

  const handlePickCareerDraftPlayer = async (playerId: string) => {
    if (!careerDraft) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const pool = await ensureCareerDraftPool()
    if (!ownerStillCurrent()) return
    const next = careerApi!.pickCareerDraftPlayer(careerDraft, pool, playerId)
    if (next === careerDraft) return
    persistCareerDraft(next)
  }

  const handleRerollCareerDraft = async () => {
    if (!careerDraft) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const pool = await ensureCareerDraftPool()
    if (!ownerStillCurrent()) return
    const next = careerApi!.rerollCareerDraftOptions(careerDraft, pool)
    if (next === careerDraft) return
    persistCareerDraft(next)
  }

  const handleFinishCareerDraft = async () => {
    if (!career || !careerDraft || !careerApi!.isCareerDraftDone(careerDraft)) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const release = acquireSingleFlight(startingRef)
    if (!release) return
    const owner = auth.userId
    try {
      void nativeImpact(ImpactStyle.Medium)
      const seed = career.activeSeed ?? careerDraft.seed
      const [{ buildSeasonFlow, buildUserTeam, engineVersionForNewGame, newMatchRng }, { autoPickLineup, lineupToXI }, { FORMATIONS }, pool] = await Promise.all([
        import('./gameFlow'),
        import('./engine/roster'),
        import('./engine/formations'),
        ensureCareerDraftPool(),
      ])
      if (!ownerStillCurrent()) return
      const request = careerApi!.careerGameConfig(career, seed)
      const engineVersion = engineVersionForNewGame(request)
      const gameCfg: GameConfig = {
        ...request,
        paid: auth.paid,
        engineVersion,
        catalogRevision: engineVersion === 8
          ? allocatedCatalogRevision(NEW_SOLO_CATALOG_REVISIONS, request.league, request.league, false)
          : undefined,
      }
      const formation = FORMATIONS.find((f) => f.id === gameCfg.formationId) ?? FORMATIONS[0]
      const startedCareer = careerApi!.startCareerSeason(career, seed)
      const draftWageCap = Math.max(
        startedCareer.finances.wageBudget,
        Math.round((careerApi!.monthlyWageBill(careerDraft.picked) * 1.1) / 10_000) * 10_000,
      )
      const withSquad: CareerState = {
        ...startedCareer,
        squad: careerDraft.picked,
        finances: { ...startedCareer.finances, wageBudget: draftWageCap },
        academy: startedCareer.academy.length > 0 ? startedCareer.academy : careerApi!.youthIntakeFor(startedCareer),
      }
      const activeCareer: CareerState = {
        ...withSquad,
        marketOffers: careerApi!.generateCareerMarketOffers(withSquad, pool),
      }
      const matchRoster = careerApi!.applyCareerMatchPrep(activeCareer.squad, activeCareer.tactics, activeCareer.morale)
      const lineup = autoPickLineup(matchRoster, formation)
      const xi = lineupToXI(matchRoster, lineup, formation)
      const team = buildUserTeam(gameCfg, xi)
      const built = await buildSeasonFlow(gameCfg, team, xi, null, null)
      if (!ownerStillCurrent()) return

      const liveRng = built.liveRng ?? newMatchRng()
      if (!saveGame({
        config: gameCfg,
        season: built.season,
        roster: matchRoster,
        picks: [],
        userXI: xi,
        userTeam: team,
        lineup,
        rngState: rngState(liveRng) ?? undefined,
        savedAt: formatSaveTimestamp(),
      }, owner) || !careerApi!.saveCareer(activeCareer, owner)) {
        setCareerError(L('Não foi possível salvar o estado da carreira.', 'Could not save the career state.', 'No se pudo guardar el estado de la carrera.'))
        return
      }
      careerApi!.clearCareerDraft(owner)
      setCareer(activeCareer)
      setCareerDraft(null)
      setConfig(gameCfg)
      setRoster(matchRoster)
      setPicks([])
      setUserXI(xi)
      setUserTeam(team)
      setSavedLineup(lineup)
      setSavedWorldCupDraft(null)
      setRng(() => liveRng)
      setSeason(built.season)
      navigateToScreen('season', { replace: true, careerRun: true })
    } finally {
      release()
    }
  }

  const syncLiveCareerRoster = useCallback((nextCareer: CareerState) => {
    if (nextCareer.status !== 'in-season' || config?.careerId !== nextCareer.id) return
    setRoster(careerApi!.applyCareerMatchPrep(nextCareer.squad, nextCareer.tactics, nextCareer.morale))
  }, [config?.careerId, careerApi])

  const handleRenewCareerPlayer = (playerId: string) => {
    if (!career) return
    const renewed = careerApi!.renewCareerPlayer(career.squad, career.finances, playerId)
    if (!renewed) {
      setCareerError(L('A folha salarial não comporta esse reajuste. Ajuste o elenco antes de renovar.', 'The wage budget cannot cover this raise. Adjust the squad before renewing.', 'El presupuesto salarial no cubre el aumento. Ajusta la plantilla antes de renovar.'))
      return
    }
    const next = { ...career, ...renewed, morale: careerApi!.adjustMorale(career.morale, 3) }
    if (!careerApi!.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a renovação.', 'Could not save the contract renewal.', 'No se pudo guardar la renovación del contrato.'))
      return
    }
    setCareer(next)
    syncLiveCareerRoster(next)
  }

  const handleCareerTrainingChange = (training: TrainingPlan) => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season')) return
    const next = { ...career, training }
    if (!careerApi!.saveCareer(next, storageOwner)) return
    setCareer(next)
  }

  const handleRunCareerTrainingWeek = () => {
    if (!career || career.status !== 'ready') return
    const next = careerApi!.runCareerTrainingWeek(career)
    if (!next) return
    if (!careerApi!.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a semana de treino.', 'Could not save the training week.', 'No se pudo guardar la semana de entrenamiento.'))
      return
    }
    setCareer(next)
  }

  const handleCareerTacticsChange = (patch: Partial<Omit<CareerTactics, 'familiarity' | 'roles'>> & { roles?: Partial<CareerTactics['roles']> }) => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season')) return
    const next = { ...career, tactics: careerApi!.updateCareerTactics(career.tactics, patch) }
    if (!careerApi!.saveCareer(next, storageOwner)) return
    setCareer(next)
    if (career.status === 'in-season' && config?.careerId === career.id) {
      if (patch.style) setConfig((prev) => (prev ? { ...prev, style: next.tactics.style } : prev))
      setRoster(careerApi!.applyCareerMatchPrep(next.squad, next.tactics, next.morale))
    }
  }

  const careerCatalogActionGuard = (expected: CareerState, ownerStillCurrent: () => boolean) => {
    // The catalog can arrive after another action has saved, or after this slot was deleted.
    const snapshot = JSON.stringify(expected)
    return () => ownerStillCurrent() && JSON.stringify(careerApi!.loadCareer(storageOwner)) === snapshot
  }

  const handleRunScoutMission = async (sector: ScoutSector) => {
    if (!career) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    if (career.status === 'in-season') {
      const queued = careerApi!.startDelayedScoutMission(career, sector)
      if (!queued) {
        setCareerError(L('Caixa insuficiente ou limite de 3 missões simultâneas atingido.', 'Not enough cash or limit of 3 active scout missions reached.', 'Caja insuficiente o límite de 3 misiones activas alcanzado.'))
        return
      }
      if (careerApi!.saveCareer(queued, storageOwner)) setCareer(queued)
      return
    }
    if (career.status !== 'ready') return
    const careerStillCurrent = careerCatalogActionGuard(career, ownerStillCurrent)
    try {
      const { loadCatalogPool } = await import('./catalogPools')
      const pool = await loadCatalogPool(careerApi!.careerLeaguePoolFor(career.region), false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
      if (!careerStillCurrent()) return
      const next = careerApi!.runCareerScoutMission(career, pool, sector)
      if (!next) {
        setCareerError(L('Caixa insuficiente para enviar o olheiro.', 'Not enough cash to send a scout.', 'Caja insuficiente para enviar al ojeador.'))
        return
      }
      if (!careerApi!.saveCareer(next, storageOwner)) {
        setCareerError(L('Não foi possível salvar o relatório do olheiro.', 'Could not save the scout report.', 'No se pudo guardar el informe del ojeador.'))
        return
      }
      setCareer(next)
    } catch {
      if (!careerStillCurrent()) return
      setCareerError(L('Os olheiros não estão disponíveis agora.', 'Scouting is unavailable right now.', 'Los ojeadores no están disponibles ahora.'))
    }
  }

  const handleOpenScoutedNegotiation = (reportId: string) => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season')) return
    const next = careerApi!.openScoutedNegotiation(career, reportId)
    if (!next || !careerApi!.saveCareer(next, storageOwner)) return
    setCareer(next)
  }

  const handlePromoteYouth = (prospectId: string) => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season')) return
    const next = careerApi!.promoteYouthProspect(career, prospectId)
    if (!next) {
      setCareerError(L('A folha salarial ou o tamanho do elenco não permite promover esse jovem.', 'The wage budget or squad size does not allow this promotion.', 'El presupuesto salarial o el tamaño de la plantilla no permite promocionar a este joven.'))
      return
    }
    if (!careerApi!.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a promoção.', 'Could not save the promotion.', 'No se pudo guardar la promoción.'))
      return
    }
    setCareer(next)
    syncLiveCareerRoster(next)
  }

  const handleRefreshCareerMarket = async () => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season') || career.squad.length < (careerApi?.MIN_CAREER_SQUAD_SIZE ?? 16)) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const careerStillCurrent = careerCatalogActionGuard(career, ownerStillCurrent)
    try {
      const { loadCatalogPool } = await import('./catalogPools')
      const pool = await loadCatalogPool(careerApi!.careerLeaguePoolFor(career.region), false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
      if (!careerStillCurrent()) return
      const next = { ...career, marketOffers: careerApi!.generateCareerMarketOffers(career, pool) }
      if (!careerApi!.saveCareer(next, storageOwner)) {
        setCareerError(L('Não foi possível salvar as ofertas do mercado.', 'Could not save the market offers.', 'No se pudieron guardar las ofertas del mercado.'))
        return
      }
      setCareer(next)
    } catch {
      if (!careerStillCurrent()) return
      setCareerError(L('O mercado não está disponível agora. Tente novamente.', 'The transfer market is unavailable right now. Try again.', 'El mercado de fichajes no está disponible ahora. Inténtalo de nuevo.'))
    }
  }

  const handleSubmitCareerMarketBid = (offerId: string, bid: CareerOfferBid) => {
    if (!career) return
    const next = careerApi!.submitCareerOfferBid(career, offerId, bid)
    if (!next) {
      setCareerError(L('Informe uma proposta válida (e certifique-se de que a janela está aberta).', 'Enter a valid offer (and make sure the transfer window is open).', 'Introduce una oferta válida (con el mercado abierto).'))
      return
    }
    if (!careerApi!.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a negociação.', 'Could not save the negotiation.', 'No se pudo guardar la negociación.'))
      return
    }
    setCareer(next)
  }

  const handleSignCareerOffer = (offerId: string) => {
    if (!career) return
    const offer = career.marketOffers.find((entry) => entry.id === offerId)
    if (!offer || !careerApi!.canSignMarketOffer(career, offer)) {
      setCareerError(L('Verifique orçamento, folha salarial, limite do elenco ou abertura da janela.', 'Check budget, wage cap, squad size, or transfer window status.', 'Revisa presupuesto, tope salarial, tamaño de plantilla o apertura del mercado.'))
      return
    }
    const next = careerApi!.signCareerMarketOffer(career, offerId)
    if (!next || !careerApi!.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível concluir a contratação.', 'Could not complete the signing.', 'No se pudo completar el fichaje.'))
      return
    }
    setCareer(next)
    syncLiveCareerRoster(next)
  }

  const handleSellCareerPlayer = (playerId: string) => {
    if (!career) return
    const removedIdx = career.squad.findIndex((p) => p.id === playerId)
    const next = careerApi!.sellCareerPlayer(career, playerId)
    if (!next) {
      setCareerError(L('Para vender, a janela deve estar aberta e o elenco precisa manter ao menos 11 jogadores e 1 goleiro.', 'To sell, the transfer window must be open and the squad must keep at least 11 players and 1 goalkeeper.', 'Para vender, el mercado debe estar abierto y debes mantener al menos 11 jugadores y 1 portero.'))
      return
    }
    if (!careerApi!.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a venda.', 'Could not save the sale.', 'No se pudo guardar la venta.'))
      return
    }
    setCareer(next)
    if (career.status === 'in-season' && config?.careerId === career.id && removedIdx >= 0) {
      setRoster(careerApi!.applyCareerMatchPrep(next.squad, next.tactics, next.morale))
      setSavedLineup((prev) => prev?.map((v) => (v === removedIdx ? null : v !== null && v > removedIdx ? v - 1 : v)))
      setCareerLineupRev((r) => r + 1)
    }
  }

  const handleResolveCareerPress = (choice: CareerPressChoiceId) => {
    if (!career || !career.pendingPress) return
    const { career: next, formTargetName, formDelta } = careerApi!.resolveCareerPressChoice(career, choice)
    if (!careerApi!.saveCareer(next, storageOwner)) return
    setCareer(next)
    syncLiveCareerRoster(next)
    if (formDelta !== 0 && season && config?.careerId === next.id) {
      const nextForm = { ...season.playerForm }
      if (formTargetName) {
        nextForm[formTargetName] = Math.max(-3, Math.min(3, (nextForm[formTargetName] ?? 0) + formDelta))
      } else {
        for (const p of next.squad.slice(0, 6)) {
          nextForm[p.name] = Math.max(-3, Math.min(3, (nextForm[p.name] ?? 0) + formDelta))
        }
      }
      setSeason({ ...season, playerForm: nextForm })
    }
  }

  const handleDeleteCareer = () => {
    if (!career || !careerApi) return
    const owner = storageOwner
    const ownerStillCurrent = careerOwnerGuard()
    confirmThen({
      title: L(`Apagar a carreira no ${career.clubName}?`, `Delete the career at ${career.clubName}?`, `¿Borrar la carrera en ${career.clubName}?`),
      text: L('O histórico local será perdido.', 'Local career history will be lost.', 'Se perderá el historial local.'),
      danger: true, surface: 'career',
    }, () => {
      if (!ownerStillCurrent()) return
      careerApi.deleteCareer(owner)
      setCareerDraft(null)
      setCareer(null)
    })
  }

  // Hydrate CareerDraft config/pool if the browser reloaded directly on /draft mid-career-draft.
  useEffect(() => {
    if (!careerEnabled || !careerApi || screen !== 'draft' || !career || career.status !== 'drafting' || !careerDraft) return
    if (!config && careerApi) setConfig(careerApi.careerGameConfig(career, career.activeSeed ?? careerDraft.seed))
    void ensureCareerDraftPool().catch(() => null)
  }, [screen, career, careerDraft, config]) // eslint-disable-line react-hooks/exhaustive-deps

  const careerMatchOffset = config?.careerResults?.reduce((total, result) => total + result.matches, 0) ?? 0
  const careerCalendarEntries = careerEnabled && careerApi && career ? careerApi!.careerCalendar(career) : []
  const activeCareerCompetition = config?.careerCompetition
  const nextCareerCompetition = activeCareerCompetition
    ? careerCalendarEntries[careerCalendarEntries.indexOf(activeCareerCompetition) + 1]
    : undefined
  const careerCompetitionDone = season !== null &&
    (season.phase === 'champion' || season.phase === 'eliminated' || season.phase === 'failed')
  const [careerAdvancePending, setCareerAdvancePending] = useState(false)

  useEffect(() => {
    if (!careerEnabled || !careerApi || screen !== 'season' || seasonBroadcastActive) return
    if (!season || !config?.careerId || !career || career.id !== config.careerId || career.status !== 'in-season' ||
        career.activeSeed !== config.seed) return
    const startIdx = Math.max(0, career.matchesPlayedInSeason - careerMatchOffset)
    if (season.history.length <= startIdx) return

    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    let cancelled = false
    void (async () => {
      const targetLen = season.history.length
      const targetTotal = careerMatchOffset + targetLen
      const needsCatalog = career.activeScoutMissions.some((m) => m.roundsLeft <= targetLen - startIdx) ||
        (career.matchesPlayedInSeason < 18 && targetTotal >= 18)
      let pool: readonly Squad[] | undefined
      if (needsCatalog) {
        try {
          pool = await ensureCareerDraftPool()
        } catch {
          pool = undefined
        }
      }
      if (cancelled || !ownerStillCurrent()) return

      const playedIndices = new Set((savedLineup ?? []).filter((idx): idx is number => idx !== null))
      let updated = career
      for (let i = startIdx; i < targetLen; i++) {
        const m = season.history[i]
        const [gf, ga] = m.home ? [m.score.homeGoals, m.score.awayGoals] : [m.score.awayGoals, m.score.homeGoals]
        const recent = season.history.slice(Math.max(0, i - 2), i + 1).map((hm) => careerApi!.userMatchOutcome(hm))
        updated = careerApi!.advanceCareerMatchday(updated, {
          home: m.home,
          goalsFor: gf,
          goalsAgainst: ga,
          isKnockout: season.phase === 'playoffs' || m.pens !== undefined || m.aggregate !== undefined,
          recentResults: recent,
          playedIndices,
          seasonRoster: roster,
          catalogPool: pool,
        })
        if (updated.matchesPlayedInSeason === 18 && pool && pool.length > 0) {
          updated = { ...updated, marketOffers: careerApi!.generateCareerMarketOffers(updated, pool) }
        }
      }
      if (careerApi!.saveCareer(updated, storageOwner)) {
        setCareer(updated)
        setRoster(careerApi!.applyCareerMatchPrep(updated.squad, updated.tactics, updated.morale))
      }
    })()
    return () => { cancelled = true }
  }, [screen, seasonBroadcastActive, season, config?.careerId, config?.seed, careerMatchOffset, career, roster, savedLineup, storageOwner]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleAdvanceCareerCompetition = async () => {
    if (!career || !config || !season || !careerCompetitionDone || !activeCareerCompetition || !nextCareerCompetition ||
        config.careerId !== career.id || career.status !== 'in-season' || config.seed === undefined ||
        career.activeSeed !== config.seed || career.matchesPlayedInSeason < careerMatchOffset + season.history.length) return
    const result = careerApi!.careerCompetitionResult(activeCareerCompetition, season)
    if (!result) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const release = acquireSingleFlight(startingRef)
    if (!release) return
    const owner = auth.userId
    setCareerAdvancePending(true)
    try {
      const [{ buildSeasonFlow, buildUserTeam, engineVersionForNewGame, newMatchRng }, { FORMATIONS }, { autoPickLineup, lineupToXI }] =
        await Promise.all([import('./gameFlow'), import('./engine/formations'), import('./engine/roster')])
      if (!ownerStillCurrent()) return
      const request = careerApi!.careerGameConfig(career, config.seed, nextCareerCompetition, [...(config.careerResults ?? []), result])
      const engineVersion = engineVersionForNewGame(request)
      const gameCfg: GameConfig = {
        ...request,
        paid: config.paid,
        engineVersion,
        catalogRevision: engineVersion === 8
          ? allocatedCatalogRevision(NEW_SOLO_CATALOG_REVISIONS, request.league, request.league, false)
          : undefined,
      }
      const formation = FORMATIONS.find((item) => item.id === gameCfg.formationId) ?? FORMATIONS[0]
      const lineup = savedLineup?.length === formation.slots.length &&
        savedLineup.every((index) => index !== null && roster[index] !== undefined)
        ? savedLineup
        : autoPickLineup(roster, formation)
      const xi = lineupToXI(roster, lineup, formation)
      const team = buildUserTeam(gameCfg, xi)
      const built = await buildSeasonFlow(gameCfg, team, xi)
      if (!ownerStillCurrent()) return
      const nextSave: SaveData = {
        config: gameCfg,
        season: built.season,
        roster,
        picks: [],
        userXI: xi,
        userTeam: team,
        lineup,
        rngState: rngState(built.liveRng ?? newMatchRng()) ?? undefined,
        savedAt: formatSaveTimestamp(),
      }
      if (!saveGame(nextSave, owner)) throw new Error('career-competition-save-failed')
      await restoreSavedGame(nextSave, owner, ownerStillCurrent)
    } catch {
      if (ownerStillCurrent()) {
        setCareerError(L('Não foi possível abrir a próxima competição. Tente novamente.', 'Could not open the next competition. Try again.', 'No se pudo abrir la próxima competición. Inténtalo de nuevo.'))
      }
    } finally {
      setCareerAdvancePending(false)
      release()
    }
  }

  const careerCompletionRef = useRef<string | null>(null)
  useEffect(() => {
    if (!careerEnabled || !careerApi || screen !== 'season' || !config?.careerId || !season ||
        !careerCompetitionDone || nextCareerCompetition || seasonBroadcastActive) return
    if (!career || career.id !== config.careerId || career.status !== 'in-season' || config.seed === undefined ||
        career.activeSeed !== config.seed || career.matchesPlayedInSeason < careerMatchOffset + season.history.length) return
    const final = careerApi!.careerCompetitionResult(activeCareerCompetition ?? 'league', season)
    if (!final) return
    const results = [...(config.careerResults ?? []), final]
    const leagueResult = results[0]
    const completionKey = `${career.id}:${config.seed}`
    if (careerCompletionRef.current === completionKey) return
    const next = careerApi!.completeCareerSeason(career, {
      seed: config.seed,
      outcome: leagueResult.outcome,
      matches: careerMatchOffset + season.history.length,
      position: leagueResult.position ?? 20,
      ...(activeCareerCompetition ? { competitions: results } : {}),
      roster: career.squad.length >= (careerApi?.MIN_CAREER_SQUAD_SIZE ?? 16) ? career.squad : careerApi!.mergeCareerRoster(career.seed, roster, career.squad),
    })
    if (!next || !careerApi!.saveCareer(next, storageOwner)) {
      setCareerError(L('A temporada terminou, mas não foi possível salvar a carreira. Libere espaço no dispositivo e tente novamente.', 'The season ended, but the career could not be saved. Free some device storage and try again.', 'La temporada terminó, pero no se pudo guardar la carrera. Libera espacio en el dispositivo e inténtalo de nuevo.'))
      return
    }
    careerCompletionRef.current = completionKey
    setCareer(next)
    careerApi!.clearCareerSeason(storageOwner)
    navigateToScreen('careerHub', { replace: true })
  }, [careerEnabled, screen, config, season, seasonBroadcastActive, career, roster, storageOwner, navigateToScreen,
      activeCareerCompetition, careerCompetitionDone, careerMatchOffset, nextCareerCompetition, careerApi])

  useEffect(() => {
    if (!careerResume || !careerEnabled || !auth.ready || storageOwner !== auth.userId) return
    if (!careerApi && !careerRuntimeFailed) return
    const ownerStillCurrent = careerNavigationGuard()
    let live = true
    const stillCurrent = () => live && ownerStillCurrent() && normalizedPath(location.pathname) === '/carreira/jogo'
    void (async () => {
      if (!stillCurrent()) return
      const active = careerApi?.loadCareer(storageOwner) ?? null
      setCareer(active)
      try {
        if (active?.status === 'in-season') {
          if (await restoreCareerSeason(active, stillCurrent) && stillCurrent()) {
            navigateToScreen('season', { careerRun: true, replace: true })
            return
          }
        } else if (active?.status === 'drafting') {
          const saved = careerApi?.loadCareerDraft(storageOwner)
          if (saved && await restoreCareerDraft(active, saved, stillCurrent) && stillCurrent()) {
            navigateToScreen('draft', { careerRun: true, replace: true })
            return
          }
        }
      } catch (error: unknown) {
        if (stillCurrent()) console.warn('[career] Saved game could not be resumed', error)
      }
      if (stillCurrent()) navigateToScreen('careerHub', { replace: true })
    })()
    return () => { live = false }
  }, [careerResume, careerEnabled, auth.ready, auth.userId, storageOwner, careerApi, careerRuntimeFailed]) // eslint-disable-line react-hooks/exhaustive-deps

  // A new campaign that asks for a membership, met outside the Home (a challenge link, "play
  // again"): the Libertadores opens its own member offer and logs the click under its surface, as
  // its Home card does. Any other member mode opens the membership page, as before.
  const openSoloLockOffer = (cfg: Pick<GameConfig, 'league' | 'mode' | 'daily'>) => {
    const surface = cfg.daily === undefined ? soloCompetitionUpsellSurface(cfg.league, cfg.mode) : null
    if (surface !== SOLO_LIBERTADORES_UPSELL_SURFACE) { openBenefitsScreen(); return }
    trackEvent('membership_cta_clicked', { surface, mode: compSlug(cfg.league, cfg.mode) })
    openBenefitsScreen(surface)
  }

  const handleStart = async (requested: GameConfig, navigation: 'push' | 'replace' = 'push') => {
    const releaseStart = acquireSingleFlight(startingRef)
    if (!releaseStart) return
    const owner = auth.userId
    const paidAtStart = auth.paid
    const ownerStillCurrent = requested.careerId ? careerNavigationGuard() : () => activeStorageUser() === owner
    if (!requested.careerId) setPlayDraftOffer(null)
    const now = Date.now()
    // A practice run is rebuilt from its five choices: it is never also a Daily, a friend challenge
    // or a manager game, whatever the object that asked for it carried.
    const practice = !countsForRecords(requested)
    const cfg = practice ? practiceConfig(requested) : requested
    try {
      if (!ownerStillCurrent()) return
      // A friend's rematch (src/dailyRematch.ts). Its Patrono gate is on the server, where the
      // Patrono creates it: the friend who plays it needs no tier.
      const rematchStart = isDailyReplay(cfg) && cfg.dailyReplay === 'rematch'
      if (isDailyReplay(cfg)) {
        if (rematchStart) {
          // Without the row it answers the run could never send its result: it does not start.
          if (!dailyRematchRun(cfg) || cfg.daily === undefined) return
          // No free practice of a Daily this account can still play ranked.
          const day = { group: groupForDaily(cfg.league, cfg.mode), dayIndex: challengeDayFromNumber(cfg.daily), league: cfg.league, mode: cfg.mode }
          if (dailyRematchWaitsForRanked(day, paidAtStart, owner, now)) {
            window.alert(dailyRematchWaitText())
            return
          }
        } else if (!auth.patron) {
          // The archive of past Dailies is a Patrono perk. The tier is read again here, at the
          // start: a hidden button is no gate.
          openBenefitsScreen(PATRON_DAILY_ARCHIVE_SURFACE)
          return
        }
        // An archive replay is of a day of the archive, whatever built the config: never today's
        // Daily nor a day the ranking still takes (src/dailyArchive.ts). The list offers no other day.
        if (cfg.dailyReplay === 'archive') {
          const { dailyArchiveHolds } = await import('./dailyArchive')
          if (!ownerStillCurrent()) return
          if (cfg.daily === undefined || !dailyArchiveHolds(cfg.daily, now)) return
        }
        // One draft and one campaign are kept at a time. A ranked Daily that already used its
        // attempt stays: the replay waits for it.
        if (rankedDailyRunInProgress(owner)) {
          window.alert(rematchStart
            ? L(
                'Você tem um Desafio do Dia em andamento. Termine-o antes de jogar a revanche.',
                'You have a Daily Challenge in progress. Finish it before you play the rematch.',
                'Tienes un Desafío del Día en curso. Termínalo antes de jugar la revancha.',
              )
            : L(
                'Você tem um Desafio do Dia em andamento. Termine-o antes de jogar um Desafio do Arquivo.',
                'You have a Daily Challenge in progress. Finish it before you play one from the archive.',
                'Tienes un Desafío del Día en curso. Termínalo antes de jugar uno del Archivo.',
              ))
          return
        }
      }
      // Asked again here, whatever the menu showed: only a Patrono starts a practice run.
      if (!practiceStartAllowed(cfg, auth)) {
        openBenefitsScreen(PATRON_FREE_DRAFT_SURFACE)
        return
      }
      // A practice run takes the save and the draft in progress of a campaign: when one of them
      // counts, the player is asked first, and "no" starts nothing.
      if (practice && !(await confirmPracticeStart(owner))) return
      if (!ownerStillCurrent()) return
      const access = cfg.daily !== undefined
        // A rematch is the Patrono's invitation: the friend plays it free, whatever the competition.
        ? dailyChallengeAccess(cfg.league, cfg.mode, paidAtStart || rematchStart, now)
        : competitionAccess(cfg.league, cfg.mode, paidAtStart, now)
      // Career seasons use the Career access rule, independently of solo competition locks.
      if (!access.canEnter && !(careerEnabled && cfg.careerId)) {
        if (access.shouldUpsell) openSoloLockOffer(cfg)
        else {
          // A challenge link of a competition before its date, or of one this store binary does not
          // declare (src/competitionLaunch.ts): the button says why nothing starts.
          const notice = leagueClosedNotice(cfg.league)
          if (notice) window.alert(notice)
        }
        return
      }
      // The gate protects an attempt and a submission. A replay has neither and asks the server nothing.
      if (isRankedDaily(cfg)) {
        const clientGate = await checkDailyClientCurrent()
        if (clientGate.status === 'stale') {
          if (isNativeApp()) {
            const updateApplied = await applyLatestOtaUpdateNow()
            if (!updateApplied) {
              window.alert(L(
                'Este Desafio do Dia exige a versão mais recente do app. Atualize o aplicativo e tente novamente.',
                'This Daily Challenge requires the latest app version. Update the app and try again.',
                'Este Desafío del Día requiere la versión más reciente de la app. Actualiza la aplicación e inténtalo de nuevo.',
              ))
            }
          } else {
            window.alert(L(
              'O jogo foi atualizado. A página será recarregada para iniciar o Desafio do Dia na versão mais recente.',
              'The game has been updated. The page will reload before starting the Daily Challenge on the latest version.',
              'El juego se actualizó. La página se recargará antes de iniciar el Desafío del Día con la versión más reciente.',
            ))
            await reloadForCurrentClientBuild(clientGate.serverClientBuildId)
          }
          return
        }
      }
      void nativeImpact(ImpactStyle.Light)
      setDrawLoading({ league: cfg.league, mode: cfg.mode })
      const minimumLoading = delay(1250)
      // A Patrono's streak shield closes a one-day gap before this Daily ticks the streak. The tier is
      // read again now (and the server checks it); a slow request never holds the start for longer
      // than DAILY_START_SHIELD_TIMEOUT_MS, it runs while the loading screen shows. A replay from the
      // archive ticks no streak, so it asks for nothing.
      const streakShield = cfg.daily !== undefined && isRankedDaily(cfg) ? applyStreakShieldBeforeDaily(auth, cfg.daily) : null
      // Menu choices are already persisted live by the Home screen.
      // Resolve the default team name in the current language only for the actual game.
      // Every campaign carries a seed, so any of them can be shared as a "beat this" challenge later.
      // The seed fixes the draft deal and draw; Daily traces derive match RNG from seed + decisions.
      const { buildSeasonFlow, buildUserTeam, engineVersionForNewGame, newGameSeed, newMatchRng, startDraftFlow, startFreeDraftFlow } = await import('./gameFlow')
      if (cfg.careerId && !ownerStillCurrent()) return
      const seed = cfg.seed ?? newGameSeed()
      const engineVersion = engineVersionForNewGame(cfg)
      const gameCfg: GameConfig = {
        ...cfg,
        seed,
        paid: paidAtStart,
        teamName: cfg.teamName.trim() || L('MEU ESQUADRÃO', 'MY SQUAD', 'MI ESCUADRA'),
        // Chosen once, here: the game keeps it to the end, also across midnight on the day v8 starts.
        engineVersion,
        // Only new ordinary solo campaigns use the allocation row of their league. Daily/seed
        // replays still use A, and the new pin does not come from menu state or an earlier campaign.
        catalogRevision: engineVersion === 8
          ? !cfg.daily && !cfg.challenge
            ? allocatedCatalogRevision(NEW_SOLO_CATALOG_REVISIONS, cfg.league, cfg.league, cfg.stars === true)
            : LEGACY_CATALOG_REVISION
          : undefined,
        // Whoever built the config, a replay is traced with the attempt no ranked run has.
        ...(isDailyReplay(cfg) ? { dailyAttempt: DAILY_REPLAY_ATTEMPT } : {}),
      }
      const nextDailyTrace = gameCfg.daily
        ? createDailyChallengeTrace({ formationId: gameCfg.formationId, style: gameCfg.style, attempt: gameCfg.dailyAttempt, encyclopedia: gameCfg.encyclopedia })
        : null
      setDailyTrace(nextDailyTrace)
      if (streakShield) await streakShield
      const storedCareer = careerEnabled && gameCfg.careerId ? careerApi!.loadCareer(owner) : null
      const savedCareerSquad = storedCareer && storedCareer.id === gameCfg.careerId &&
        storedCareer.status === 'ready' && storedCareer.squad.length >= (careerApi?.MIN_CAREER_SQUAD_SIZE ?? 16)
        ? storedCareer
        : null
      if (savedCareerSquad) {
        const { autoPickLineup, lineupToXI } = await import('./engine/roster')
        const { FORMATIONS } = await import('./engine/formations')
        if (!ownerStillCurrent()) return
        const formation = FORMATIONS.find((item) => item.id === gameCfg.formationId)!
        const { squad: trainedSquad, report: trainingReport } = careerApi!.applyCareerTrainingDetailed(
          savedCareerSquad.squad,
          savedCareerSquad.training,
          savedCareerSquad.seed,
          savedCareerSquad.seasonNumber,
        )
        const careerRoster: CareerPlayer[] = trainedSquad.map((player) => ({
          ...player,
          yellowCards: 0,
          suspendedGames: 0,
          injuredGames: 0,
          fatigue: player.fatigue,
        }))
        const matchRoster = careerApi!.applyCareerMatchPrep(careerRoster, savedCareerSquad.tactics, savedCareerSquad.morale)
        const lineup = autoPickLineup(matchRoster, formation)
        const xi = lineupToXI(matchRoster, lineup, formation)
        const team = buildUserTeam(gameCfg, xi)
        const built = await buildSeasonFlow(gameCfg, team, xi, null, null)
        if (!ownerStillCurrent()) return
        await minimumLoading
        if (!ownerStillCurrent()) return
        const activeCareer = careerApi!.beginCareerSeasonFromSquad({
          ...savedCareerSquad,
          squad: careerRoster,
          lastTrainingReport: trainingReport.length > 0 ? trainingReport : savedCareerSquad.lastTrainingReport,
        }, seed)
        const liveRng = built.liveRng ?? newMatchRng()
        if (!saveGame({
          config: gameCfg,
          season: built.season,
          roster: matchRoster,
          picks: [],
          userXI: xi,
          userTeam: team,
          lineup,
          rngState: rngState(liveRng) ?? undefined,
          savedAt: formatSaveTimestamp(),
        }, owner) || !careerApi!.saveCareer(activeCareer, owner)) {
          setCareerError(L('Não foi possível salvar o estado da carreira.', 'Could not save the career state.', 'No se pudo guardar el estado de la carrera.'))
          return
        }
        setCareer(activeCareer)
        careerApi!.clearCareerDraft(owner)
        setConfig(gameCfg)
        setRoster(matchRoster)
        setPicks([])
        setUserXI(xi)
        setUserTeam(team)
        setSavedLineup(lineup)
        setSavedWorldCupDraft(null)
        setRng(() => liveRng)
        setDraft(null)
        setRosterDraft(null)
        setSeason(built.season)
        trackEvent('season_started', { mode: compSlug(gameCfg.league, gameCfg.mode), team_count: teamsForMode(gameCfg.mode, gameCfg.league) })
        navigateToScreen('season', { replace: navigation === 'replace', careerRun: true })
        return
      }
      const started = practice
        ? await startFreeDraftFlow(gameCfg, ownerStillCurrent)
        : await startDraftFlow(gameCfg, paidAtStart, nextDailyTrace, owner, ownerStillCurrent)
      if (!ownerStillCurrent()) return
      await minimumLoading
      if (!ownerStillCurrent()) return
      setSavedLineup(undefined)
      setSavedWorldCupDraft(null)
      setRng(() => started.rng)
      let careerDraftSaveFailed = false
      if (careerEnabled && careerApi && gameCfg.careerId && career?.id === gameCfg.careerId && career.status === 'ready') {
        const draftingCareer = careerApi!.beginCareerSeasonDraft(career, seed)
        if (careerApi!.saveCareer(draftingCareer, owner)) setCareer(draftingCareer)
        else careerDraftSaveFailed = true
      }
      // Taking on today's challenge locks that pool for the day and keeps the streak alive — and
      // fires the daily_challenge analytics event (pool, competition, #N, streak).
      const eventMode = compSlug(gameCfg.league, gameCfg.mode)
      const rankedDaily = isRankedDaily(gameCfg)
      if (practice) {
        // Its own event: a practice run stays out of the campaign funnel (game start, draft, season).
        trackEvent('practice_started', { mode: eventMode, formation: gameCfg.formationId })
      } else if (isDailyReplay(gameCfg)) {
        // Its own event: a replay is not a Daily of today in any Daily report.
        trackEvent(rematchStart ? 'daily_rematch_started' : 'daily_archive_started', { daily_id: gameCfg.daily, mode: eventMode })
      } else if (gameCfg.daily) {
        const group = started.daily?.group ?? gameCfg.league
        trackDailyChallenge({ group, league: gameCfg.league, mode: gameCfg.mode, number: gameCfg.daily, streak: started.daily?.streak ?? 0 })
        trackEvent('daily_started', {
          daily_id: gameCfg.daily,
          mode: eventMode,
          surface: 'daily_card',
          slot: gameCfg.dailySlot === 'x' ? 'extra' : 'main',
        })
      } else {
        trackEvent('game_start_clicked', {
          mode: eventMode,
          surface: gameCfg.challenge ? 'friend_challenge' : getSessionChallengeId() ? 'deeplink' : 'menu',
        })
        // A run inside a deep-link session is also the start of that challenge funnel.
        if (getSessionChallengeId()) trackEvent('challenge_started', { challenge_id: getSessionChallengeId(), mode: eventMode })
      }
      // PostHog merges the start events above into draft_started, so it carries their details.
      const sessionChallengeId = getSessionChallengeId()
      if (!practice) {
        markDraftStarted()
        trackEvent('draft_started', { mode: eventMode, manager: gameCfg.manager }, {
          stars: gameCfg.stars,
          encyclopedia: gameCfg.encyclopedia,
          daily: rankedDaily,
          daily_id: rankedDaily ? gameCfg.daily : undefined,
          daily_slot: rankedDaily ? (gameCfg.dailySlot === 'x' ? 'extra' : 'main') : undefined,
          daily_streak: rankedDaily ? started.daily?.streak ?? 0 : undefined,
          daily_archive: rankedDaily || rematchStart ? undefined : gameCfg.daily,
          daily_rematch: rematchStart ? gameCfg.daily : undefined,
          surface: rankedDaily ? 'daily_card' : rematchStart ? 'daily_rematch' : gameCfg.daily ? 'daily_archive' : gameCfg.challenge ? 'friend_challenge' : sessionChallengeId ? 'deeplink' : 'menu',
          challenge_id: gameCfg.daily ? undefined : sessionChallengeId,
        })
      }
      setConfig(gameCfg)
      setSeason(null)
      setDraft(started.draft)
      setRosterDraft(started.rosterDraft)
      navigateToScreen('draft', { replace: navigation === 'replace' })
      if (careerDraftSaveFailed) setCareerError(L('O draft começou, mas não foi possível salvar o estado da carreira.', 'The draft started, but the career state could not be saved.', 'El draft comenzó, pero no se pudo guardar el estado de la carrera.'))
    } catch (error) {
      if ((cfg.careerId && !ownerStillCurrent()) || (error instanceof Error && error.message === 'gameplay-owner-changed')) return
      if (error instanceof Error &&
          (error.message === 'daily-draft-persistence-failed' || error.message === 'daily-attempt-persistence-failed')) {
        // Starting a Daily could not persist its resumable draft / attempt charge (storage full or
        // blocked). Nothing was consumed (see dailyLifecycle) — tell the player instead of just
        // dropping the spinner. Native dialog: the same channel goHome's confirm already uses.
        window.alert(L(
          'Não deu pra iniciar o Desafio do Dia: o armazenamento do navegador está cheio ou bloqueado. Libere espaço e tente de novo.',
          "Couldn't start the Daily Challenge: your browser storage is full or blocked. Free up some space and try again.",
          'No se pudo iniciar el Desafío del Día: el almacenamiento del navegador está lleno o bloqueado. Libera espacio e inténtalo de nuevo.',
        ))
        return
      }
      throw error
    } finally {
      releaseStart()
      setDrawLoading(null)
    }
  }

  const handleDraftDone = async () => {
    if (!draft || !config) return
    const release = acquireSingleFlight(startingRef)
    if (!release) return
    const owner = auth.userId
    try {
      void nativeImpact(ImpactStyle.Medium)
      const { buildSeasonFlow, buildUserTeam, pickedPlayersFromDraft, xiFromDraft } = await import('./gameFlow')
      if (activeStorageUser() !== owner) return
      const xi = xiFromDraft(draft)
      const team = buildUserTeam(config, xi)
      const nextPicks = pickedPlayersFromDraft(draft)
      const eventMode = compSlug(config.league, config.mode)
      const built = await buildSeasonFlow(config, team, xi, rng, dailyTrace)
      if (activeStorageUser() !== owner) return
      setUserXI(xi)
      setUserTeam(team)
      // A practice XI is no completed draft: no funnel event, no step toward the store review, and
      // no notification prompt keyed on a first draft.
      if (countsForRecords(config)) {
        trackEvent('draft_completed', { mode: eventMode, manager: false }, { daily: isRankedDaily(config), ...draftCompletionDetails(draft) })
        noteCompletedDraft()
        offerPushOptIn('first_draft')
        trackEvent('season_started', { mode: eventMode, team_count: teamsForMode(config.mode, config.league) })
      }
      const nextRngState = rngState(built.liveRng ?? rng)
      // The completed draft remains resumable until the initial season save is durable.
      const seasonSaved = promoteDraftToGame({
        config,
        season: built.season,
        picks: nextPicks,
        userXI: xi,
        userTeam: team,
        dailyTrace,
        rngState: nextRngState ?? undefined,
        savedAt: formatSaveTimestamp(),
      }, owner)
      if (seasonSaved) clearDraftSnapshot(owner)
      setPicks(nextPicks)
      setSavedWorldCupDraft(null)
      if (built.liveRng) setRng(() => built.liveRng!)
      setSeason(built.season)
      navigateToScreen('season', { replace: true })
    } finally {
      release()
    }
  }

  const handleRosterDraftDone = async () => {
    if (!rosterDraft || !config) return
    const release = acquireSingleFlight(startingRef)
    if (!release) return
    const owner = auth.userId
    try {
      void nativeImpact(ImpactStyle.Medium)
      const { buildSeasonFlow, buildUserTeam, xiFromRosterDraft } = await import('./gameFlow')
      if (activeStorageUser() !== owner) return
      const newRoster = rosterDraft.roster
      const xi = xiFromRosterDraft(rosterDraft, config)
      const team = buildUserTeam(config, xi)
      const eventMode = compSlug(config.league, config.mode)
      const built = await buildSeasonFlow(config, team, xi, rng, dailyTrace)
      if (activeStorageUser() !== owner) return
      setRoster(newRoster)
      setUserXI(xi)
      setUserTeam(team)
      trackEvent('draft_completed', { mode: eventMode, manager: true }, { daily: isRankedDaily(config), ...draftCompletionDetails(rosterDraft) })
      noteCompletedDraft()
      offerPushOptIn('first_draft')
      trackEvent('season_started', { mode: eventMode, team_count: teamsForMode(config.mode, config.league) })
      const nextRngState = rngState(built.liveRng ?? rng)
      const seasonSaved = promoteDraftToGame({
        config,
        season: built.season,
        roster: newRoster,
        picks: [],
        userXI: xi,
        userTeam: team,
        dailyTrace,
        rngState: nextRngState ?? undefined,
        savedAt: formatSaveTimestamp(),
      }, owner)
      if (seasonSaved) clearDraftSnapshot(owner)
      if (built.liveRng) setRng(() => built.liveRng!)
      setSavedWorldCupDraft(null)
      setSeason(built.season)
      navigateToScreen('season', { replace: true })
    } finally {
      release()
    }
  }

  const handleRematch = async () => {
    if (!config || !userTeam) return
    // "Play again" starts a new campaign with the same team: it asks the member rule, like a start.
    // The campaign that just ended was free to finish whoever started it.
    // Another practice run is a start too: only a Patrono gets it, as in handleStart.
    if (!practiceStartAllowed(config, auth)) {
      openBenefitsScreen(PATRON_FREE_DRAFT_SURFACE)
      return
    }
    const access = competitionAccess(config.league, config.mode, auth.paid, Date.now())
    if (!access.canEnter && access.shouldUpsell) {
      openSoloLockOffer(config)
      return
    }
    const owner = auth.userId
    const { buildSeasonFlow, resetManagerRosterStatuses } = await import('./gameFlow')
    if (activeStorageUser() !== owner) return
    if (config.manager) resetManagerRosterStatuses(roster)
    const built = await buildSeasonFlow(config, userTeam, userXI, rng)
    if (activeStorageUser() !== owner) return
    if (built.liveRng) setRng(() => built.liveRng!)
    setSavedWorldCupDraft(null)
    setSeason(built.season)
  }

  // Accept a shared challenge: replay the same competition with the same seed (so the draft deal and
  // the draw match the original exactly), carrying the original result so the final screen can
  // compare. NOT flagged `daily` — a challenge replay must not consume anyone's daily one-shot. The
  // friend drafts their own XI with the default setup; the field/draw is fixed by seed + stars.
  const handleAcceptChallenge = () => {
    if (!challenge) { goHome(); return }
    // Drop the ?challenge= param so a mid-game refresh doesn't bounce back to the landing.
    if (typeof history !== 'undefined') {
      const url = new URL(location.href)
      url.pathname = '/'
      url.searchParams.delete('challenge')
      url.searchParams.delete('desafio')
      history.replaceState(
        appHistoryState(navigationIndexRef.current, 'challenge'),
        '',
        `${url.pathname}${url.search}${url.hash}`,
      )
    }
    trackEvent('friend_challenge_accepted', { mode: compSlug(challenge.league, challenge.mode), daily_id: challenge.daily })
    void handleStart({
      league: challenge.league,
      mode: challenge.mode,
      formationId: '4-3-3',
      style: 'balanced',
      teamName: '',
      encyclopedia: false,
      manager: false,
      stars: challenge.stars ?? false,
      seed: challenge.seed,
      challenge: true,
      challengeOrigin: challenge,
    }, 'replace')
  }

  // Drops the campaign on screen and opens the Home.
  const leaveCampaign = useCallback(() => {
    setChallenge(null)
    setMultiplayerCode(null)
    setMultiplayerProfileSlug(null)
    setProfileUserKey(null)
    setShortProfileSlug(null)
    setDailyTrace(null)
    setSeason(null)
    setDraft(null)
    setRosterDraft(null)
    const gameplay = screen === 'draft' || screen === 'season'
    if (gameplay && config?.careerId && auth.ready && storageOwner === auth.userId) {
      const saved = loadDraftSnapshot(storageOwner)
      setPlayDraftOffer(saved && !saved.config.careerId ? { owner: storageOwner, config: saved.config } : null)
    } else if (screen === 'draft' && config && auth.ready && storageOwner === auth.userId) {
      clearDraftSnapshot(storageOwner)
      setPlayDraftOffer(null)
    }
    navigateHome()
  }, [auth.ready, auth.userId, config, screen, navigateHome, storageOwner])
  // Returns false when the player keeps the campaign instead of leaving it. In the app shell the
  // question is a sheet (src/confirm.ts), so this returns false at once: the campaign is left, and
  // `afterSheet` runs, when the player says yes there.
  const leaveForHome = useCallback((afterSheet?: () => void): boolean => {
    const inSeason = screen === 'season' && season && season.phase !== 'champion' &&
      season.phase !== 'eliminated' && season.phase !== 'failed'
    const inDraft = screen === 'draft'
    if (inSeason || inDraft) {
      const answer = askConfirm({
        title: L('Abandonar a campanha e voltar pro início?', 'Abandon the campaign and go back to the start?', '¿Abandonar la campaña y volver al inicio?'),
        confirmLabel: L('Abandonar a campanha', 'Abandon the campaign', 'Abandonar la campaña'),
        cancelLabel: L('Continuar jogando', 'Keep playing', 'Seguir jugando'),
        danger: true,
        surface: screen,
      })
      if (answer !== true) {
        if (answer) void answer.then((yes) => { if (yes) { leaveCampaign(); afterSheet?.() } })
        return false
      }
    }
    leaveCampaign()
    return true
  }, [screen, season, leaveCampaign])
  const goHome = useCallback((): boolean => leaveForHome(), [leaveForHome])

  // The menu opens a Home section (the Daily card or the solo grid). Home scrolls to it once.
  const [homeFocus, setHomeFocus] = useState<{ section: HomeSection; nonce: number } | null>(null)
  const openHomeSection = useCallback((section: HomeSection) => {
    const focus = () => setHomeFocus((previous) => ({ section, nonce: (previous?.nonce ?? 0) + 1 }))
    if (screen !== 'home' && !leaveForHome(focus)) return
    focus()
  }, [screen, leaveForHome])
  const clearHomeFocus = useCallback(() => setHomeFocus(null), [])

  const openMultiplayer = useCallback((code?: string | null, lobbyTab: MultiplayerLobbySection = 'rooms') => {
    const clean = code ? code.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase() : null
    setMultiplayerCode(clean)
    setMultiplayerProfileSlug(null)
    setProfileUserKey(null)
    setShortProfileSlug(null)
    setMultiplayerLobbyTab(lobbyTab)
    navigateToScreen('multiplayer', { multiplayerCode: clean })
  }, [navigateToScreen])

  // "Jogar agora" from the Home: open the lobby and ask it to enter the queue once. The lobby hands
  // the request back (clearQuickPlayRequest), so a later visit to /multi does not enter again.
  const [quickPlayRequest, setQuickPlayRequest] = useState<number | null>(null)
  const openQuickPlay = useCallback(() => {
    setQuickPlayRequest((previous) => (previous ?? 0) + 1)
    openMultiplayer(null)
  }, [openMultiplayer])
  const clearQuickPlayRequest = useCallback(() => setQuickPlayRequest(null), [])
  // The last step of the first open: the lobby creates a public room and opens its link.
  const [createRoomRequest, setCreateRoomRequest] = useState<number | null>(null)
  const clearCreateRoomRequest = useCallback(() => setCreateRoomRequest(null), [])

  // The first open (onboarding_v1, src/onboardingFlow.ts).
  const onboarding = useOnboardingFlow({
    native: nativeExperience,
    firstOpen,
    flagsDecided: nativeShell !== null,
    authReady: auth.ready,
    signedIn: auth.isRegistered,
    screen,
    inGame: screen === 'draft' || screen === 'season',
    loading: !!drawLoading,
    // The Daily of the flow is the ranked one of today: a replay from the archive is not it.
    dailyOnView: isRankedDaily(config) && ((screen === 'draft' && !!draft) || (screen === 'season' && !!season)),
    pushReady: nativeRuntime && pushAvailable(),
    openAccount,
    goPlay: navigateHome,
    createRoom: () => {
      setCreateRoomRequest((previous) => (previous ?? 0) + 1)
      openMultiplayer(null)
    },
  })
  const onboardingDaily = onboarding.stage === 'daily' || onboarding.stage === 'result'
  // The run of the flow never offers a membership, even after the flow moved on (its invite sits
  // over the same result).
  const [onboardingSeasonId, setOnboardingSeasonId] = useState<number | null>(null)
  const onboardingSeason = {
    ...onboarding.season,
    onResult: () => {
      if (season) setOnboardingSeasonId(season.id)
      onboarding.season.onResult()
    },
  }
  const decideOnboarding = onboarding.decideNative
  useEffect(() => { decideOnboardingRef.current = decideOnboarding }, [decideOnboarding])

  // The Multiplayer lobby tabs. Salas and Arena live on /multi. Meu perfil is the player page.
  const openLobbyTab = useCallback((tab: MultiplayerLobbySection | 'profile' | 'ranking') => {
    if (tab === 'profile') navigateToScreen('medals')
    else if (tab === 'ranking') openRanking('multiplayer')
    else openMultiplayer(null, tab)
  }, [navigateToScreen, openMultiplayer, openRanking])

  const openMultiplayerProfile = useCallback((slug?: string | null) => {
    const clean = slug?.trim().toLowerCase() || null
    // In the app shell /multi/profile is the first screen of the Perfil tab: the player's own page
    // is "Meu jogador".
    if (!clean && shellNavRef.current) {
      navigateToScreen('medals')
      return
    }
    setMultiplayerCode(null)
    setProfileUserKey(null)
    setShortProfileSlug(null)
    setMultiplayerProfileSlug(clean)
    navigateToScreen('playerProfile', { profileSlug: clean })
  }, [navigateToScreen])

  const canonicalizeMultiplayerProfile = useCallback((slug: string) => {
    const clean = slug.trim().toLowerCase()
    setMultiplayerProfileSlug(clean)
    navigateToScreen('playerProfile', { replace: true, profileSlug: clean })
  }, [navigateToScreen])

  const openProfile = useCallback((userKey: string) => {
    if (!isValidUserKey(userKey)) return
    setMultiplayerProfileSlug(null)
    setShortProfileSlug(null)
    setProfileUserKey(userKey)
    navigateToScreen('profile', { profileUserKey: userKey })
  }, [navigateToScreen])

  const openLeagues = useCallback(() => {
    navigateToScreen('leagues')
  }, [navigateToScreen])

  const openLeague = useCallback((key: string) => {
    const clean = normalizeLeagueKey(key)
    if (!clean) return
    navigateToScreen('league', { leagueKey: clean })
  }, [navigateToScreen])

  const canonicalizeShortProfile = useCallback((slug: string) => {
    const clean = slug.trim().toLowerCase()
    if (!isValidProfileSlug(clean)) return
    setMultiplayerProfileSlug(null)
    setProfileUserKey(null)
    setShortProfileSlug(clean)
    navigateToScreen('profile', { replace: true, profileSlug: clean })
  }, [navigateToScreen])

  // pushState/replaceState do not notify React. Browser Back/Forward does, so resolve every app URL
  // through the same screen map used by clicks and native hardware Back.
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      beginNavigation()
      const entry = appNavigationEntry(event.state)
      const entryPlayScreen = entry?.screen === 'draft' || entry?.screen === 'season'
        ? entry.screen
        : playScreenRef.current
      const path = normalizedPath(location.pathname)
      const blockedCareer = !careerEnabled && isCareerPath(path)
      const careerGame = careerEnabled && path === '/carreira/jogo'
      const playDraft = playReturn(location.href, entryPlayScreen)
      const nextScreen = playDraft ? 'draft' : playDraft === null ? 'home'
        : screenFromUrl(new URL(location.href), entryPlayScreen, 'home', careerEnabled)
      if (blockedCareer || playDraft === null) history.replaceState(null, '', urlForScreen('home'))
      const previousIndex = navigationIndexRef.current
      const nextIndex = entry?.index ?? (nextScreen === 'home' ? 0 : Math.max(1, previousIndex))
      screenScroll.leave(previousIndex)
      // "Go home" steps back through the history, but it is a fresh start: the Home opens at its top.
      const homeStep = nextScreen === 'home' && Date.now() - homeStepAtRef.current < HOME_STEP_WINDOW_MS
      homeStepAtRef.current = 0
      // The app shell: the entry carries the tabs and stacks it was written with. An entry without
      // them (a room that rewrote its address, a page loaded before the shell) lands in the tab
      // that owns its screen.
      const leftNav = leaveShellEntry(false)
      let nextNav: ShellNav | null = null
      let move: ShellMove = 'none'
      let landing: number | undefined
      let carried = false
      if (leftNav) {
        const restored = shellNavFromHistoryState(event.state, isScreen, careerEnabled)
        carried = !careerGame && !!restored && shellTop(restored).screen === nextScreen
        nextNav = carried && restored
          ? shellTopAt(restored, locationUrl())
          : shellPlace(careerGame ? restored ?? leftNav : leftNav, nextScreen, careerGame ? urlForScreen('careerHub') : locationUrl()).nav
        landing = shellScrollRef.current.get(shellTop(nextNav).id)
        // A swipe of the browser already showed its own transition.
        const browserMoved = (event as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition === true
        if (!browserMoved) {
          move = nextNav.tab !== leftNav.tab ? 'tab' : nextIndex < previousIndex ? 'pop' : nextIndex > previousIndex ? 'push' : 'none'
        }
        commitShellNav(nextNav, nextIndex)
      }
      navigationIndexRef.current = nextIndex
      if (blockedCareer || careerGame || playDraft !== undefined || !entry || (nextNav && !carried)) {
        const state = appHistoryState(nextIndex, nextScreen)
        history.replaceState(nextNav ? shellHistoryState(state, nextNav) : state, '', locationUrl())
      }
      const href = location.href
      runShellTransition(move, () => {
        if (homeStep) screenScroll.restart()
        else if (landing !== undefined) screenScroll.land(landing)
        else screenScroll.traverse(nextIndex)
        if (nextNav) setShellNav(nextNav)
        showLocation(nextScreen, href, playDraft)
      }, screenCodeReady(nextScreen, move))
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [screenScroll, leaveShellEntry, commitShellNav, showLocation, careerEnabled, playReturn, beginNavigation])

  useEffect(() => {
    if (!nativeRuntime) return
    let active = true
    let removeUrlHandler: (() => void) | undefined
    const handleUrl = (url: string) => {
      const code = multiplayerCodeFromUrl(url)
      if (!code) return
      openMultiplayer(code)
    }
    void CapacitorApp.addListener('appUrlOpen', ({ url }) => { handleUrl(url) }).then((handler) => {
      if (!active) {
        void handler.remove()
        return
      }
      removeUrlHandler = () => { void handler.remove() }
    })
    void CapacitorApp.getLaunchUrl().then((launch) => {
      if (active && launch?.url) handleUrl(launch.url)
    })
    return () => {
      active = false
      removeUrlHandler?.()
    }
  }, [nativeRuntime, openMultiplayer])

  useEffect(() => {
    if (!nativeRuntime) return
    let backHandlerDisposed = false
    let removeBackHandler: (() => void) | undefined
    void CapacitorApp.addListener('backButton', () => {
      const childBackEvent = new Event(NATIVE_BACK_REQUEST, { cancelable: true })
      window.dispatchEvent(childBackEvent)
      if (childBackEvent.defaultPrevented) return
      if (accountOpen) {
        setAccountOpen(false)
        return
      }
      // The app shell: down the stack, then to Jogar, and out of the app from its first screen.
      if (shellNavRef.current) {
        if (!shellGoBack()) void CapacitorApp.exitApp()
        return
      }
      if (screen !== 'home') {
        navigateBack()
        return
      }
      void CapacitorApp.exitApp()
    }).then((handler) => {
      if (backHandlerDisposed) {
        void handler.remove()
        return
      }
      removeBackHandler = () => { void handler.remove() }
    })
    return () => {
      backHandlerDisposed = true
      removeBackHandler?.()
    }
  }, [nativeRuntime, accountOpen, screen, navigateBack, shellGoBack])

  const renderAnonymousClaim = auth.userId ? pendingAnonymousGameClaimResult(auth.userId) : null
  // Adoptable either because the claim proved the account bucket safe (including a conflict the
  // live anonymous run won) or because the mounted campaign is terminal (submit-only, see above).
  const safeAnonymousAdoption = !!renderAnonymousClaim &&
    (renderAnonymousClaim.safeToAdoptInMemory || inMemoryCampaignOver)
  const storageOwnerSettled = storageOwnerReadyForRender(
    auth.ready,
    storageOwner,
    auth.userId,
    safeAnonymousAdoption,
  )
  // The boot loader also covers the wait for the app shell flag, so the first screen never flips.
  // The first open of an install holds the native splash instead while it waits, and with the flow
  // of onboarding_v1 it shows its first screen straight after the splash, with no loader.
  const nativeBoot = nativeBootPlan({
    firstOpen: NATIVE_APP_BUILD && firstOpen,
    decided: nativeShell !== null,
    onboarding: onboarding.active,
  })
  const nativeBootVisible = NATIVE_APP_BUILD && (
    nativeBoot === 'hold' || (nativeBoot === 'loader' && !nativeBootCycleComplete) || !storageOwnerSettled || nativeShell === null
  )
  // Without the loader (which hides the splash when it mounts), the splash goes when the first
  // screen is there; and whatever happens, a first open never keeps it past its limit.
  useEffect(() => {
    if (nativeBoot === 'splash' && !nativeBootVisible) hideNativeSplashAfterBootLoaderMount()
  }, [nativeBoot, nativeBootVisible])
  useEffect(() => {
    if (!NATIVE_APP_BUILD || !firstOpen) return
    const timer = window.setTimeout(hideNativeSplashAfterBootLoaderMount, FIRST_OPEN_SPLASH_LIMIT_MS)
    return () => window.clearTimeout(timer)
  }, [firstOpen])
  const showFooterAd = FOOTER_AD_SCREEN_ALLOWLIST.includes(screen)
  const friendsUnread = friendsOverview?.friends.reduce((total, friend) => total + friend.unread, 0)
  // Everything the old header chips offered now lives in the ≡ menu.
  const menuActions: SiteMenuActions = {
    notifications: () => setNotificationsOpen(true),
    home: () => { goHome() },
    daily: () => openHomeSection('daily'),
    ...(careerEnabled ? { career: () => navigateToScreen('careerHub') } : {}),
    multiplayer: () => openMultiplayer(null),
    solo: () => openHomeSection('solo'),
    ranking: () => openRanking(),
    trophies: () => navigateToScreen('trophies'),
    friends: () => navigateToScreen('friends'),
    ...(SQUAD_BANK_READY ? { squadBank: () => navigateToScreen('squadBank') } : {}),
  }
  // The club notices open on the Home, one at a time. An account notice (an apology to a list of
  // accounts) goes first: the campaign notices wait until it has nothing left to show.
  const clubNoticeEligible = !notificationsOpen && screen === 'home' && storageOwnerSettled && !accountOpen && !nativeBootVisible && !drawLoading && !shouldPromptFavoriteClub(auth) && !checkoutTrialNotice
  const accountNotice = useAccountNotice(clubNoticeEligible)
  // "Ver o Patrono" of the league owner's notice: the Patrono section of the plans page.
  const openPatronLeagueNotice = useCallback(() => openBenefitsScreen(PATRON_LEAGUE_NOTICE_SURFACE), [openBenefitsScreen])
  // The warning before the first charge of a free trial is an account notice too: after the listed
  // ones, before the notice of the Libertadores and the sales notices.
  const trialReminder = useMemberTrialReminder(clubNoticeEligible && accountNotice.settled)
  // The notice of the Libertadores comes after an account notice and before the sales notices.
  const libertadoresNotice = useLibertadoresMemberNotice(clubNoticeEligible && accountNotice.settled && trialReminder.settled)
  // In the app shell no campaign notice opens by itself: each one is an item of Notificações
  // (src/clubNoticeInbox.ts). Nor while the store app still waits to know if its shell is on: a
  // notice claimed then would be spent without being seen.
  const campaignNoticeEligible = clubNoticeEligible && accountNotice.settled && trialReminder.settled && libertadoresNotice.settled && !shell && nativeShell !== null && !onboarding.active
  // Where the one-time Black Friday notice opens (its `eligible`); the reminder of the last days
  // waits for it there (`original`).
  const blackFridayNoticeEligible = weekendLeague.loaded && !weekendLeague.open && campaignNoticeEligible
  // "Últimos dias da Black Friday" (src/blackFridayLastDays.ts) opens on the website in the shell
  // too: on the clear Home, after the account notices and the first open, never over a purchase or
  // an offer sheet, and never in the store apps. Without the shell it waits where the other campaign
  // notices wait, and for the one-time notice's claim (BlackFridayLastDaysNotice).
  const blackFridayLastDaysEligible = clubNoticeEligible && accountNotice.settled && trialReminder.settled && libertadoresNotice.settled && !nativeExperience
    && !onboarding.active && !purchaseOnScreen && !memberOffer && (shell ? true : blackFridayNoticeEligible)

  // Push notifications (src/pushNotifications.ts): a sign-out that could not reach the server left
  // the device's token on that account. The removal is tried again at launch and on every return to
  // the app, whoever is signed in by then, or nobody.
  useEffect(() => {
    if (!nativeRuntime) return
    void flushPushReleases()
    let active = true
    let removeStateHandler: (() => void) | undefined
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void flushPushReleases()
    }).then((handler) => {
      if (!active) {
        void handler.remove()
        return
      }
      removeStateHandler = () => { void handler.remove() }
    })
    return () => {
      active = false
      removeStateHandler?.()
    }
  }, [nativeRuntime])

  // An account that said yes on this device gets its token renewed at launch, sign-in and
  // foreground. Nothing here asks for a permission.
  useEffect(() => {
    if (!nativeRuntime || !auth.isRegistered || !auth.userId) return
    const userId = auth.userId
    void resumePushNotifications(userId)
    let active = true
    let removeStateHandler: (() => void) | undefined
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void resumePushNotifications(userId)
    }).then((handler) => {
      if (!active) {
        void handler.remove()
        return
      }
      removeStateHandler = () => { void handler.remove() }
    })
    return () => {
      active = false
      removeStateHandler?.()
    }
  }, [nativeRuntime, auth.isRegistered, auth.userId])

  // A tapped push opens what it is about, also when it launched the app.
  const pushRouteRef = useRef<(route: PushRoute) => void>(() => {})
  useEffect(() => {
    pushRouteRef.current = (route) => followPushRoute(route, {
      notifications: () => setNotificationsOpen(true),
      league: openLeague,
      leagues: openLeagues,
      multiplayer: () => openMultiplayer(null),
      daily: () => openHomeSection('daily'),
      subscription: openSubscription,
    })
  }, [openLeague, openLeagues, openMultiplayer, openHomeSection, openSubscription])
  useEffect(() => {
    if (!nativeRuntime) return
    return listenForPushTaps((route) => pushRouteRef.current(route))
  }, [nativeRuntime])

  // Mirror the three "do not reload me right now" facts into the OTA gate. Effects, not render-time
  // calls, so the module state always reflects what is actually committed on screen.
  useEffect(() => {
    setOtaScreen(screen)
  }, [screen])
  useEffect(() => {
    setOtaHold('multiplayer-room', multiplayerRoomViewActive)
  }, [multiplayerRoomViewActive])
  useEffect(() => {
    setOtaHold('live-broadcast', seasonBroadcastActive)
  }, [seasonBroadcastActive])
  // The account modal is where sign-in (e-mail code) and the store plans live: no store review
  // request while it is open (src/reviewPrompt.ts).
  useEffect(() => {
    setReviewPromptHold('account', accountOpen)
  }, [accountOpen])

  // ── The app shell (src/appShell.ts) ──
  const shellActive = !!shell
  // The side rail of a desktop, in place of the header and the tab bar of a phone.
  const shellRail = shellActive && webShell === 'rail'
  // `html.app-shell`: what the shell sets outside the app box (AppShell.css). The focus ring is the
  // browser's own `:focus-visible`: none after a touch, one for a keyboard and for switch control.
  // On a phone index.html sets the class before the first paint from the same flag (its boot
  // script), and draws the header and the tab bar under it: the app finds the class there and
  // keeps it. When the two disagree (a window resized before the bundle ran), the app decides,
  // before the browser paints.
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('app-shell', shellActive)
    return () => {
      root.classList.remove('app-shell')
    }
  }, [shellActive])
  // `html.app-shell-rail` lays the page out as the rail and its column. index.html sets it before
  // the first paint from the same flag (its boot script), so this runs before the browser paints:
  // the first screen never shows in the other layout. The rail changes screens without a slide.
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('app-shell-rail', shellRail)
    setShellMotion(!shellRail)
    return () => {
      root.classList.remove('app-shell-rail')
      setShellMotion(true)
    }
  }, [shellRail])
  // An immersive screen (a campaign, a room) folds the rail to its icons at any width.
  const shellRailCompact = shellRail && (screen === 'draft' || screen === 'season' || (screen === 'multiplayer' && multiplayerRoomViewActive))
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('app-shell-rail-compact', shellRailCompact)
    return () => {
      root.classList.remove('app-shell-rail-compact')
    }
  }, [shellRailCompact])
  // The site with the tab bar shows no anchor and no vignette of AdSense: the anchor would sit on
  // the tab bar (Pedro's decision). The units inside the pages stay. The desktop keeps every
  // format of AdSense as it has them today.
  useEffect(() => {
    if (!shellActive || nativeExperience || shellRail) return
    const releaseFloating = holdFloatingAds()
    const releaseLinks = holdLinkVignettes()
    return () => {
      releaseLinks()
      releaseFloating()
    }
  }, [shellActive, nativeExperience, shellRail])
  // The store app has its chunks on the device: the first screens of the other tabs are loaded
  // ahead, so a tab switch does not land on "Carregando…".
  useEffect(() => {
    if (!shellActive || !nativeRuntime) return
    const timer = setTimeout(() => {
      for (const component of [Multiplayer, Passport, ProfileHub]) void lazyLoads.get(component)?.preload()
    }, 2500)
    return () => clearTimeout(timer)
  }, [shellActive, nativeRuntime])

  // A campaign (draft, match) and a multiplayer room are immersive: no tab bar, and a way out in
  // the header. The plans page keeps its own fixed button in that place. The rail of a desktop
  // never leaves: on an immersive screen it folds to its icons.
  const shellCampaign = screen === 'draft' || screen === 'season'
  const shellRoom = screen === 'multiplayer' && multiplayerRoomViewActive
  const shellTabBar = shellActive && !shellRail && !shellCampaign && !shellRoom && screen !== 'benefits' && screen !== 'admin'
  const shellTopEntry = shell ? shellTop(shell) : null
  const shellRootTab = shellTopEntry && shellTopEntry.screen === screen ? shellRootTabOf(screen, shellTopEntry.url) : null
  const shellHub = shellActive && screen === 'playerProfile' && !multiplayerProfileSlug
  let shellBackButton: AppHeaderBack | null = null
  let shellTitle: ReactNode = null
  // The large title the shell gives a first screen that has no heading of its own.
  let shellLargeTitle: ReactNode = null
  if (shell && shellTopEntry) {
    const previous = shellPrevious(shell)
    if (shellCampaign) {
      const leave = L('Sair da campanha', 'Leave the campaign', 'Salir de la campaña')
      // The header of a phone shows the close button alone; the page head of a desktop prints the words.
      shellBackButton = { kind: 'close', label: leave, ariaLabel: leave, onClick: () => { goHome() } }
    } else if (previous || (!shellRail && !shellTabBar && shell.tab !== 'play')) {
      // Without a tab bar, the first screen of another tab still needs its way back to Jogar.
      const target = previous ? shellEntryTitle(previous) : appTabLabel('play')
      shellBackButton = {
        kind: 'back',
        label: target,
        ariaLabel: L(`Voltar para ${target}`, `Back to ${target}`, `Volver a ${target}`),
        onClick: () => { shellGoBack() },
      }
    }
    shellTitle = shellRootTab === 'play'
      ? <AppLogo />
      : shellCampaign && config
        ? (careerEnabled && career && config.careerId === career.id && config.careerCompetition
            ? careerApi!.careerCompetitionName(config.careerCompetition, career)
            : competitionName(config.league, config.mode))
        : shellEntryTitle({ ...shellTopEntry, screen })
    if (shellRootTab === 'play') shellLargeTitle = <JogarMasthead />
    else if (shellRootTab === 'multi' && !shellRoom) shellLargeTitle = <AppLargeTitle>{appTabLabel('multi')}</AppLargeTitle>
  }
  const friendsWaiting = (friendsUnread ?? 0) + (friendsOverview?.incoming.length ?? 0)
  const siteFooter = !shellActive || shellRail

  return (
    <AppShellProvider value={shellActive} rail={shellRail}>
      {/* The bar and the notice print the campaign prices: the page they open marks the campaign year. */}
      <AnnounceBar onBlackFriday={() => openBenefitsPage('black-friday', 'black-friday')} />
      <GiftNotice />
      {/* In the shell of a phone the "sem conexão" bar under the header takes its place. */}
      {(!shell || shellRail) && <NativeOfflineBanner />}
      <NativeUpdateNotice onHome={screen === 'home'} />
      {shell && (shellRail ? (
        <AppRail
          tab={shell.tab}
          careerEnabled={careerEnabled}
          onSelect={selectShellTab}
          badges={{ multi: friendsWaiting }}
          onHome={() => { goHome() }}
          notifications={{ unread: notificationsUnread, open: notificationsOpen, onToggle: () => setNotificationsOpen((open) => !open) }}
          noticesRef={railNoticesRef}
          onAccount={openAccount}
          anchorZone={!auth.paid && adsAllowedOnHost()}
        />
      ) : (
        <AppHeader
          title={shellTitle}
          titleAlways={shellCampaign || shellRoom}
          back={shellBackButton}
          notifications={shellRootTab && shellTabBar ? { unread: notificationsUnread, onOpen: () => setNotificationsOpen(true) } : null}
        />
      ))}
      {shell && !shellRail && <AppOfflineBar />}
      {/* Under the rail the page takes the focus of "Pular para o conteúdo". */}
      <div className={shellActive ? `app app-shell-on${shellRail ? ' app-shell-rail' : ''}${shellTabBar ? ' has-app-tabbar' : ''}` : 'app'} tabIndex={shellRail ? -1 : undefined}>
      {/* The app shell replaces the site header. A phone has its header above, and a large title
          here on a first screen that has no heading of its own; a desktop has the way back here. */}
      {shellActive ? (shellRail ? <AppPageHead back={shellBackButton} /> : shellLargeTitle) : <SiteHeader
        crumb={headerCrumb(screen)}
        current={menuItemFor(screen)}
        onHome={goHome}
        onUpsell={openBenefitsScreen}
        onAccount={openAccount}
        // One member call per screen: the plans pages sell the membership themselves, and on the
        // website the Home has its member line. The store apps keep the button on their Home.
        hideMemberOffer={screen === 'benefits' || screen === 'subscription' || (screen === 'home' && !isNativeExperience())}
        actions={menuActions}
        lang={lang}
        onLang={pickLang}
        theme={theme}
        onToggleTheme={toggleTheme}
        friendsUnread={friendsUnread}
        notificationsUnread={notificationsUnread}
      />}
      {config && (screen === 'draft' || screen === 'season') && (
        <div className="edition-strip">
          <span>
            {`${config.teamName} · ${careerEnabled && career && config.careerId === career.id && config.careerCompetition ? careerApi!.careerCompetitionName(config.careerCompetition, career) : competitionName(config.league, config.mode)} · ${config.formationId}${config.manager ? L(' · técnico', ' · manager', ' · entrenador') : ''}${countsForRecords(config) ? '' : L(' · treino', ' · practice', ' · práctica')}`}
          </span>
          {/* A replay says what it is from the first pick to the final paper. */}
          {isDailyReplay(config) && config.daily !== undefined && (
            <span className="edition-strip-replay">{dailyReplayLabel(config.daily, dailyRematchRun(config))}</span>
          )}
        </div>
      )}

      <Suspense fallback={screen === 'home' ? <HomeFirstPaintShell /> : <div className="loading">{L('Carregando…', 'Loading…', 'Cargando…')}</div>}>
        {/* Not rendered while Home is still the placeholder shell: HomeFirstPaintShell is inert
            (aria-hidden, inert) and painting it proves nothing about the bundle's health. */}
        {!(screen === 'home' && !storageOwnerSettled) && <RealScreenReady />}
        {screen === 'home' && !storageOwnerSettled && <HomeFirstPaintShell />}
        {storageOwnerSettled && screen === 'home' && <Home key={auth.userId ?? 'anonymous'} onStart={handleStart} onContinue={handleContinue} resumeDraft={offeredDraft} onTrophies={() => navigateToScreen('trophies')} onMultiplayer={(code) => openMultiplayer(code ?? null)} onQuickPlay={openQuickPlay} onFriends={() => navigateToScreen('friends')} friendsUnread={friendsUnread} onRanking={() => openRanking()} onDailyRanking={() => openRanking('daily')} onSquadBank={() => navigateToScreen('squadBank')} onUpsell={openBenefitsScreen} onSignIn={openAccount} onDailyArchive={() => navigateToScreen('dailyArchive')} focusSection={homeFocus} onFocusSectionHandled={clearHomeFocus} dailyRequest={onboarding.dailyRequest} onDailyRequestHandled={onboarding.onDailyRequestHandled} />}
        {storageOwnerSettled && careerEnabled && careerError &&
          (screen === 'careerHub' || (playConfig?.careerId && (screen === 'draft' || screen === 'season'))) && (
            <AppErrorCard title={careerError} />
        )}
        {storageOwnerSettled && screen === 'careerHub' && careerEnabled && !careerApi && (
          careerRuntimeFailed ? (
            <AppErrorCard
              title={L('Não foi possível abrir a Carreira', 'Could not open Career', 'No se pudo abrir la Carrera')}
              onRetry={() => location.reload()}
              retryLabel={L('Recarregar página', 'Reload page', 'Recargar página')}
            >
              {L('Seu progresso continua salvo.', 'Your progress is still saved.', 'Tu progreso sigue guardado.')}
            </AppErrorCard>
          ) : (
            <div className="loading" role="status">{L('Carregando Carreira…', 'Loading Career…', 'Cargando Carrera…')}</div>
          )
        )}
        {storageOwnerSettled && screen === 'careerHub' && careerEnabled && careerApi && careerResume && (
          <div className="loading" role="status">{L('Carregando Carreira…', 'Loading Career…', 'Cargando Carrera…')}</div>
        )}
        {storageOwnerSettled && screen === 'careerHub' && careerEnabled && careerApi && !careerResume && (
          <CareerHub
            career={career}
            onCreate={handleCreateCareer}
            onStartSeason={() => { void handleStartCareerSeason() }}
            onContinueDraft={handleContinueCareerDraft}
            onContinueSeason={handleContinueCareerSeason}
            onRenewPlayer={handleRenewCareerPlayer}
            onTrainingChange={handleCareerTrainingChange}
            onRunTrainingWeek={handleRunCareerTrainingWeek}
            onTacticsChange={handleCareerTacticsChange}
            onRunScout={handleRunScoutMission}
            onOpenScoutOffer={handleOpenScoutedNegotiation}
            onPromoteYouth={handlePromoteYouth}
            onRefreshMarket={handleRefreshCareerMarket}
            onSubmitMarketBid={handleSubmitCareerMarketBid}
            onSignMarketOffer={handleSignCareerOffer}
            onSellPlayer={handleSellCareerPlayer}
            onDelete={handleDeleteCareer}
            onHome={() => navigateToScreen('home')}
          />
        )}
        {screen === 'challenge' && (
          <>
            {challenge && !isSupportedEngineVersion(challenge.engineV ?? 1) && (
              <p className="chat-warning challenge-engine-note" role="note">
                {L(
                  '⚠️ Desafio criado numa versão anterior do jogo — o replay pode diferir do original.',
                  '⚠️ Challenge created on an earlier version of the game — the replay may differ from the original.',
                  '⚠️ Desafío creado en una versión anterior del juego — la repetición puede diferir del original.',
                )}
              </p>
            )}
            <Challenge payload={challenge} loading={shortChallengeLoading} onAccept={handleAcceptChallenge} onHome={goHome} />
          </>
        )}
        {screen === 'admin' && <AdminDashboard onHome={goHome} onSignIn={openAccount} />}
        {storageOwnerSettled && screen === 'trophies' && <Trophies onBack={navigateBack} onUpsell={openBenefitsScreen} />}
        {/* A new CTA surface remounts the page, so the offer view is logged once for each surface. */}
        {screen === 'benefits' && <Benefits key={benefitsSurface ?? 'none'} surface={benefitsSurface} promised={benefitsPromise} onBack={navigateBack} onSubscribe={openAccountCheckout} onCheckoutPlan={openAccountPlanCheckout} onSubscriptionPage={openSubscription} focusOffer={benefitsFocus} onFocusOfferHandled={clearBenefitsFocus} />}
        {screen === 'subscription' && <Subscription onBack={navigateBack} onSignIn={openAccount} onBenefits={(surface) => openBenefitsScreen(surface)} onCheckoutPlan={openAccountPlanCheckout} />}
        {storageOwnerSettled && screen === 'multiplayer' && <Multiplayer key={auth.userId ?? 'anonymous'} initialCode={multiplayerCode} onBack={navigateBack} onSignIn={openAccount} onOpenProfile={openProfile} myUserKey={friendsOverview?.me.userKey ?? null} onUpsell={openBenefitsScreen} onRanking={() => openRanking('multiplayer')} onWeekendRanking={() => openRanking('multiplayer', 'weekend')} onMedals={() => navigateToScreen('medals')} onPassport={() => navigateToScreen('passport')} onLeagues={openLeagues} onRoomViewActiveChange={setMultiplayerRoomViewActive} lobbyTab={multiplayerLobbyTab} onLobbyTabChange={setMultiplayerLobbyTab} quickPlayRequest={quickPlayRequest} onQuickPlayRequestHandled={clearQuickPlayRequest} guestLobby={onboarding.guestLobby} createRoomRequest={createRoomRequest} onCreateRoomRequestHandled={clearCreateRoomRequest} />}
        {storageOwnerSettled && shellHub && (
          <ProfileHub
            lang={lang}
            onLang={pickLang}
            theme={theme}
            onToggleTheme={toggleTheme}
            onAccount={openAccount}
            onUpsell={openBenefitsScreen}
            onSubscription={openSubscription}
            onPlayer={() => navigateToScreen('medals')}
            onFriends={() => navigateToScreen('friends')}
            onTrophies={() => navigateToScreen('trophies')}
            onSquadBank={SQUAD_BANK_READY ? () => navigateToScreen('squadBank') : undefined}
            onNotifications={() => setNotificationsOpen(true)}
            friendsWaiting={friendsWaiting}
            notificationsUnread={notificationsUnread}
          />
        )}
        {storageOwnerSettled && screen === 'playerProfile' && !shellHub && <MultiplayerProfile slug={multiplayerProfileSlug} myUserKey={friendsOverview?.me.userKey ?? null} onBack={navigateBack} onSignIn={openAccount} onSlugChange={canonicalizeMultiplayerProfile} onPatronOffer={openPatronCustomizerOffer} />}
        {storageOwnerSettled && screen === 'ranking' && <Ranking key={auth.userId ?? 'anonymous'} onBack={navigateBack} onSignIn={openAccount} onOpenProfile={openProfile} initialMode={rankingInitialMode} initialMultiplayerView={rankingInitialView} onMultiplayer={() => openMultiplayer(null)} onMedals={() => navigateToScreen('medals')} onPlayDaily={navigateHome} onLeagues={openLeagues} onPassport={() => navigateToScreen('passport')} />}
        {storageOwnerSettled && screen === 'passport' && <Passport key={auth.userId ?? 'anonymous'} onBack={navigateBack} onSignIn={openAccount} onUpsell={openBenefitsScreen} onMultiplayer={() => openMultiplayer(null)} onOpenProfile={openProfile} onRanking={() => openRanking('multiplayer')} />}
        {storageOwnerSettled && screen === 'medals' && <MultiplayerProfile myUserKey={friendsOverview?.me.userKey ?? null} onBack={navigateBack} onSignIn={openAccount} onSlugChange={canonicalizeMultiplayerProfile} onPatronOffer={openPatronCustomizerOffer} />}
        {storageOwnerSettled && screen === 'friends' && <Friends onBack={navigateBack} onOpenProfile={openProfile} onSignIn={openAccount} myUserKey={friendsOverview?.me.userKey ?? null} onLeagues={openLeagues} onRematches={() => navigateToScreen('dailyRematch')} />}
        {storageOwnerSettled && screen === 'leagues' && <Leagues onBack={navigateBack} onOpenLeague={openLeague} onSignIn={openAccount} onUpsell={openBenefitsScreen} onLobbyTab={openLobbyTab} />}
        {storageOwnerSettled && screen === 'careerStats' && <CareerStats key={auth.userId ?? 'anonymous'} onBack={navigateBack} onSignIn={openAccount} onUpsell={openBenefitsScreen} />}
        {storageOwnerSettled && screen === 'league' && leagueKey && <League leagueKey={leagueKey} onBack={navigateBack} onSignIn={openAccount} onOpenProfile={openProfile} onLeagues={openLeagues} onUpsell={openBenefitsScreen} />}
        {storageOwnerSettled && screen === 'profile' && (profileUserKey || shortProfileSlug) && <MultiplayerProfile slug={shortProfileSlug} userKey={profileUserKey} myUserKey={friendsOverview?.me.userKey ?? null} onBack={navigateBack} onSignIn={openAccount} onSlugChange={canonicalizeShortProfile} onPatronOffer={openPatronCustomizerOffer} />}
        {storageOwnerSettled && screen === 'squadBank' && <SquadBank onBack={navigateBack} onUpsell={openBenefitsScreen} />}
        {storageOwnerSettled && screen === 'dailyArchive' && <DailyArchive key={auth.userId ?? 'anonymous'} onBack={navigateBack} onStart={handleStart} onUpsell={openBenefitsScreen} onSignIn={openAccount} />}
        {storageOwnerSettled && screen === 'dailyRematch' && <DailyRematch key={auth.userId ?? 'anonymous'} onBack={navigateBack} onStart={handleStart} onUpsell={openBenefitsScreen} onSignIn={openAccount} onFriends={() => navigateToScreen('friends')} onHome={() => navigateToScreen('home')} />}
        {storageOwnerSettled && !playPoolReady && (checkedCatalog ? (
          <AppErrorCard
            title={L('Elencos da campanha indisponíveis', 'Campaign squads are unavailable', 'Las plantillas de la campaña no están disponibles')}
            onRetry={() => setCatalogAttempt((attempt) => attempt + 1)}
          >
            {L('Seu progresso continua salvo.', 'Your progress is still saved.', 'Tu progreso sigue guardado.')}
          </AppErrorCard>
        ) : (
          <div className="loading" role="status">{L('Carregando elencos…', 'Loading squads…', 'Cargando plantillas…')}</div>
        ))}
        {storageOwnerSettled && playPoolReady && screen === 'draft' && careerEnabled && careerApi && careerDraft && career && config?.careerId === career.id && (
          <CareerDraft
            career={career}
            draft={careerDraft}
            onPick={(id) => { void handlePickCareerDraftPlayer(id) }}
            onReroll={() => { void handleRerollCareerDraft() }}
            onFinish={() => { void handleFinishCareerDraft() }}
            onBack={() => navigateToScreen('careerHub')}
          />
        )}
        {storageOwnerSettled && playPoolReady && screen === 'draft' && !(careerEnabled && careerDraft && career && config?.careerId === career.id) && draft && config && !countsForRecords(config) && (
          <FreeDraft draft={draft} config={config} onChange={setDraft} onDone={handleDraftDone} />
        )}
        {storageOwnerSettled && playPoolReady && screen === 'draft' && !(careerEnabled && careerDraft && career && config?.careerId === career.id) && draft && config && !config.manager && countsForRecords(config) && (
          <Draft
            draft={draft}
            teamName={config.teamName}
            encyclopedia={config.encyclopedia}
            onChange={setDraft}
            onDone={handleDraftDone}
            onUpsell={openBenefitsScreen}
            // A Daily run carries a trace the server replays: each move is an op of it, up to the
            // count the trace has room for. The draft refuses the one too many and says why.
            allowSwap
            swapLimitReached={!dailyTraceAllowsSwap(dailyTrace)}
            coach={onboarding.stage === 'daily' && isRankedDaily(config)}
            onTraceReroll={(stage: DailyTraceStage) => {
              setDailyTrace((trace) => (trace ? appendDailyTraceReroll(trace, stage) : trace))
            }}
            onTracePick={(playerIndex: number, slotIndex: number, stage: DailyTraceStage) => {
              setDailyTrace((trace) => (trace ? appendDailyTracePick(trace, playerIndex, slotIndex, stage) : trace))
            }}
            onTraceSwap={(fromSlot: number, toSlot: number, stage: DailyTraceStage) => {
              setDailyTrace((trace) => (trace ? appendDailyTraceSwap(trace, fromSlot, toSlot, stage) : trace))
            }}
          />
        )}
        {storageOwnerSettled && playPoolReady && screen === 'draft' && !(careerEnabled && careerDraft && career && config?.careerId === career.id) && rosterDraft && config && config.manager && (
          <RosterDraft
            draft={rosterDraft}
            teamName={config.teamName}
            encyclopedia={config.encyclopedia}
            onChange={setRosterDraft}
            onDone={handleRosterDraftDone}
            onUpsell={openBenefitsScreen}
          />
        )}
        {storageOwnerSettled && playPoolReady && screen === 'season' && season && config && rng && (
          <Season
            key={config.careerCompetition ? `${season.id}:${config.careerCompetition}` : season.id}
            season={season}
            config={config}
            picks={picks}
            teamName={config.teamName}
            encyclopedia={config.encyclopedia}
            manager={
              config.manager
                ? { roster, style: config.style, initialFormationId: config.formationId }
                : undefined
            }
            initialLineup={savedLineup}
            externalLineupRevision={careerLineupRev}
            careerCompetitionLabel={careerEnabled && career && config.careerId === career.id && config.careerCompetition ? careerApi!.careerCompetitionName(config.careerCompetition, career) : undefined}
            onLineupChange={config.careerId ? setSavedLineup : undefined}
            onFormationChange={(formationId) => {
              if (careerEnabled && careerApi && config.careerId && career?.id === config.careerId && career.tactics.formationId !== formationId) {
                handleCareerTacticsChange({ formationId })
              }
            }}
            careerNextCompetition={
              careerEnabled && career && config.careerId === career.id && nextCareerCompetition && careerCompetitionDone && !seasonBroadcastActive
                ? <button
                    type="button"
                    className="btn green"
                    disabled={careerAdvancePending || career.matchesPlayedInSeason < careerMatchOffset + season.history.length}
                    onClick={() => { void handleAdvanceCareerCompetition() }}
                  >
                    {L('Próxima competição', 'Next competition', 'Próxima competición')} · {careerApi!.careerCompetitionName(nextCareerCompetition, career)} →
                  </button>
                : undefined
            }
            careerDesk={
              careerEnabled && careerApi && config.careerId && career?.id === config.careerId && career.status === 'in-season'
                ? (
                  <CareerSeasonDesk
                    career={career}
                    competition={activeCareerCompetition}
                    onRenewPlayer={handleRenewCareerPlayer}
                    onSellPlayer={handleSellCareerPlayer}
                    onTrainingChange={handleCareerTrainingChange}
                    onTacticsChange={handleCareerTacticsChange}
                    onSendScout={(sector) => { void handleRunScoutMission(sector) }}
                    onOpenScoutOffer={handleOpenScoutedNegotiation}
                    onRefreshMarket={() => { void handleRefreshCareerMarket() }}
                    onSubmitMarketBid={handleSubmitCareerMarketBid}
                    onSignMarketOffer={handleSignCareerOffer}
                    onPromoteYouth={handlePromoteYouth}
                    onResolvePress={handleResolveCareerPress}
                  />
                )
                : undefined
            }
            initialWorldCupDraft={savedWorldCupDraft}
            rng={rng}
            dailyTrace={dailyTrace}
            storageScope={storageOwner ?? null}
            onDailyTraceChange={setDailyTrace}
            onChange={setSeason}
            onHome={goHome}
            onRematch={handleRematch}
            onDailyRematches={() => navigateToScreen('dailyRematch')}
            // The result of the first open's Daily asks for the account, never for a membership.
            onUpsell={(onboardingDaily && isRankedDaily(config)) || season.id === onboardingSeasonId ? undefined : openSeasonBenefits}
            onboarding={onboardingDaily && isRankedDaily(config) ? onboardingSeason : undefined}
            onBroadcastActiveChange={setSeasonBroadcastActive}
          />
        )}
      </Suspense>

      {/* In the app shell of a phone the note and the links of the footer are in Perfil: only its ad
          unit stays. Under the rail of a desktop the footer ends every page, as on the site. */}
      {screen !== 'home' && (siteFooter || showFooterAd) && <footer className="site-footer">
        <Suspense fallback={null}>
          {/* A new unit is allowed only when genuine screen navigation remounts this slot. Never add
              timer-, interval-, or visibility-based refreshes: they create invalid ad traffic. */}
          {/* The explicit allowlist keeps ads off Home, the Benefits paywall and owner-only Admin;
              new screens cannot silently inherit a real unit. */}
          {showFooterAd && (
            <PaperInsert key={screen} slot={AD_SLOTS.footer} format="horizontal" className="ad-footer" />
          )}
        </Suspense>
        {siteFooter && <p className="footer-note">
          {fanGameNote()}
        </p>}
        {siteFooter && <p className="footer-links">
          {/* No Spanish static pages yet — ES uses the English ones (functional, no 404). */}
          <a href={L('/sobre.html', '/about.html', '/about.html')}>{L('Sobre', 'About', 'Acerca de')}</a>
          <span aria-hidden="true"> · </span>
          <a href={L('/termos.html', '/terms.html', '/terms.html')}>{L('Termos de Uso', 'Terms of Use', 'Términos de Uso')}</a>
          <span aria-hidden="true"> · </span>
          <a href={L('/privacidade.html', '/privacy-policy.html', '/privacy-policy.html')}>{L('Política de Privacidade', 'Privacy Policy', 'Política de Privacidad')}</a>
          {!nativeExperience && lang === 'pt' && (
            <>
              <span aria-hidden="true"> · </span>
              <a href="/draft-historico-do-brasileirao">Draft histórico do Brasileirão</a>
              <span aria-hidden="true"> · </span>
              <a href="/simulador-do-brasileirao">Simulador do Brasileirão</a>
              <span aria-hidden="true"> · </span>
              <a href="/jogo-de-futebol-online">Jogo de futebol online</a>
            </>
          )}
          {!nativeExperience && (
            <>
              <span aria-hidden="true"> · </span>
              <a href="https://x.com/jogue38zero" target="_blank" rel="noopener noreferrer">X · @jogue38zero</a>
              <span aria-hidden="true"> · </span>
              <a href="https://discord.gg/DSvbKmnUPJ" target="_blank" rel="noopener noreferrer">Discord</a>
            </>
          )}
        </p>}
      </footer>}

      <Suspense fallback={null}>
        {accountOpen && (
          <AccountModal
            open={accountOpen}
            initialCheckoutIntent={accountCheckoutIntent}
            initialCheckoutPlan={accountCheckoutPlan}
            checkoutAfterSignIn={accountCheckoutAfterSignIn}
            discordReturn={discordReturn}
            onClose={() => { setAccountCheckoutIntent(null); setAccountCheckoutPlan(null); setDiscordReturn(null); setAccountOpen(false) }}
            onSeeBenefits={(surface, promised) => { setAccountCheckoutIntent(null); setAccountCheckoutPlan(null); setDiscordReturn(null); setAccountOpen(false); openBenefitsScreen(surface, promised) }}
            onManageSubscription={() => { setAccountCheckoutIntent(null); setAccountCheckoutPlan(null); setDiscordReturn(null); setAccountOpen(false); openSubscription() }}
            onBlackFridayOffers={(offer) => { setAccountCheckoutIntent(null); setAccountCheckoutPlan(null); setDiscordReturn(null); setAccountOpen(false); openBlackFridayOffers(offer) }}
            onPlayerProfile={() => openMultiplayerProfile(null)}
            onCareerStats={() => { setAccountCheckoutIntent(null); setAccountCheckoutPlan(null); setDiscordReturn(null); setAccountOpen(false); navigateToScreen('careerStats') }}
          />
        )}
      </Suspense>
      {memberOffer && memberOffer.screen === screen && !auth.paid && (
        <Suspense fallback={null}>
          <MemberOffer
            key={memberOffer.surface}
            surface={memberOffer.surface}
            promised={memberOffer.promised}
            season={screen === 'season' ? season : null}
            config={config}
            onClose={() => setMemberOffer(null)}
            onCheckout={(intent) => { setMemberOffer(null); openAccountCheckout(intent) }}
            onCheckoutPlan={(request) => { setMemberOffer(null); openAccountPlanCheckout(request) }}
            onSeeAllPlans={() => { setMemberOffer(null); openBenefitsPage(memberOffer.surface, memberOffer.promised) }}
          />
        </Suspense>
      )}
      <NotificationCenter key={`notifications:${auth.userId ?? 'guest'}`} anchor={shellRail ? railNoticesRef : undefined} open={notificationsOpen} onClose={() => setNotificationsOpen(false)} friends={friendsOverview} onFriends={() => navigateToScreen('friends')} onLeague={openLeague} onSignIn={openAccount} onBuy={plan => openAccountPlanCheckout({ plan })} onCount={setNotificationsUnread} weekendEvent={weekendLeague.event} weekendRotation={weekendLeague.rotation} onWeekend={() => openMultiplayer(null, 'weekend')} onProfile={() => navigateToScreen('medals')} onPassport={() => navigateToScreen('passport')} onBlackFriday={() => openBenefitsPage('black-friday', 'black-friday')} />
      <AccountNoticeDialog notice={clubNoticeEligible ? accountNotice.notice : null} onDismiss={accountNotice.dismiss} onSeePatron={openPatronLeagueNotice} />
      <MemberTrialNotice status={trialReminder.status} open={trialReminder.open} onDismiss={trialReminder.dismiss} onCancelTrial={openSubscription} />
      {/* The return from the checkout opens the account drawer: the answer of a trial checkout opens
          over it, and waits only for the favorite-club question of a new account. */}
      <MemberTrialCheckoutNotice notice={!shouldPromptFavoriteClub(auth) ? checkoutTrialNotice : null} onClose={() => setCheckoutTrialNotice(null)} />
      <AccountNoticeDialog notice={libertadoresNotice.notice} onDismiss={libertadoresNotice.dismiss} />
      {nativeRuntime && <PushOptInPrompt blocked={seasonBroadcastActive || accountOpen || notificationsOpen || screen === 'multiplayer' || screen === 'admin' || !!drawLoading || nativeBootVisible || onboarding.stage === 'intro' || onboarding.stage === 'invite'} onMomentOpen={onboarding.onPushMomentOpen} onMomentEnd={onboarding.onPushMomentEnd} />}
      <WeekendLeagueNotice key={`weekend:${auth.userId ?? 'guest'}:${weekendLeague.event?.id}`} event={weekendLeague.event} rotation={weekendLeague.rotation} eligible={campaignNoticeEligible} onJoin={() => openMultiplayer(null, 'weekend')} />
      <PatronNewsNotice onProfile={() => navigateToScreen('medals')} key={auth.userId ?? 'guest'} eligible={weekendLeague.loaded && !weekendLeague.open && campaignNoticeEligible} onBuy={plan => openAccountPlanCheckout({ plan })} />
      <BlackFridayNotice key={`black-friday:${auth.userId ?? 'guest'}`} eligible={blackFridayNoticeEligible} onBuy={plan => openAccountPlanCheckout({ plan })} onOffers={() => openBenefitsPage('black-friday', 'black-friday')} />
      <BlackFridayLastDaysNotice key={`black-friday-last-days:${auth.userId ?? 'guest'}`} eligible={blackFridayLastDaysEligible} original={blackFridayNoticeEligible} onBuy={plan => openAccountPlanCheckout({ plan })} onOffers={() => openBenefitsPage('black-friday', 'black-friday')} />
      {/* After the account modal, so the prompt sits on top of it right after the first login. A new
          account that signed in to buy gets the question when the drawer of that purchase closes:
          the question has no way out but an answer, and it would cover the payment. */}
      {screen !== 'admin' && !purchaseOnScreen && shouldPromptFavoriteClub(auth) && (
        <Suspense fallback={null}>
          <FavoriteClubModal key={auth.userId ?? 'guest'} />
        </Suspense>
      )}
      {/* The first open (onboarding_v1): the opening screens, then the invite to a room. */}
      {!nativeBootVisible && (onboarding.stage === 'intro' || onboarding.stage === 'invite') && (
        <Suspense fallback={null}>
          {onboarding.stage === 'intro'
            ? <OnboardingIntro onPlay={onboarding.playDaily} onSignIn={onboarding.signIn} behind={accountOpen} />
            : <OnboardingInvite onInvite={onboarding.invite} onLater={onboarding.later} behind={accountOpen} />}
        </Suspense>
      )}
      {drawLoading && <DrawLoading league={drawLoading.league} mode={drawLoading.mode} />}
      {nativeBootVisible && nativeBoot === 'loader' && (
        <DrawLoading variant="boot" onCycleComplete={finishNativeBootCycle} />
      )}
      </div>
      {shell && shellTabBar && <AppTabBar careerEnabled={careerEnabled} tab={shell.tab} onSelect={selectShellTab} badges={{ multi: friendsWaiting }} />}
      {/* The questions of src/confirm.ts, as a sheet while the shell is on. */}
      <ConfirmSheetHost />
    </AppShellProvider>
  )
}
