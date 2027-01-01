import { getLang, type Lang } from './i18n'
import type { League, Mode } from './engine/sim'
import { parseShareRoute } from './shareLinks'
import { nativePlatform } from './native'
import { analyticsOptedOut, capturePosthog, capturePosthogException, posthogScreenEvent, setPosthogIdentity } from './posthog'
import { toPosthogEvent, type AdapterEventName, type PosthogOnlyEventName } from './posthogEvents'
import { captureGa4LandingCampaign, ga4LandingCampaignLocation, settleGa4LandingCampaign } from './ga4Campaign'

// Product analytics for the SPA. Everything in this module is deliberately fail-open: analytics
// can be blocked, unavailable, or throw and gameplay must still work normally.

type Gtag = (...args: unknown[]) => void
const getGtag = (): Gtag | undefined =>
  typeof window !== 'undefined' ? (window as unknown as { gtag?: Gtag }).gtag : undefined

export type TrackScreen =
  | 'home'
  | 'draft'
  | 'season'
  | 'trophies'
  | 'challenge'
  | 'benefits'
  | 'multiplayer'
  | 'player_profile'
  | 'ranking'
  | 'medals'
  | 'friends'
  | 'profile'
  | 'squad_bank'
  | 'leagues'
  | 'league'
  | 'subscription'
  | 'passport'
  | 'career_stats'
  | 'career_mode'
  | 'daily_archive'
  | 'daily_rematch'

export interface TrackCtx {
  league?: League
  mode?: Mode
  stars?: boolean // squad: Stars (elite only) vs Full pool
  encyclopedia?: boolean // draft mode: Encyclopedia (blind) vs Classic
  manager?: boolean // role: Manager (Técnico) vs Armchair (Cartola)
  daily?: boolean // this run is today's Daily Challenge (never a replay from the archive)
  rankingMode?: 'daily' | 'multiplayer'
}

export type AcquisitionContext = Partial<{
  source_page: string
  campaign_id: string
  content_id: string
  entry_type: string
  experiment_id: string
  variant: string
  traffic_source: string
  traffic_medium: string
  challenge_id: string
  referral_id: string
}>

// The first campaign touch of this device (UTM / campaign_id), kept in localStorage so a visitor who
// comes back on D1/D7 without UTM, or signs out, is still attributed to the post that brought them.
// Sent to PostHog only (GA4 keeps its session-scoped context).
export type FirstTouchContext = Partial<{
  first_traffic_source: string
  first_traffic_medium: string
  first_campaign_id: string
  first_content_id: string
  first_source_page: string
  first_entry_type: string
  first_touch_date: string
}>

export type AnalyticsIdentityProperties = {
  account_type: 'guest' | 'anonymous' | 'registered'
  membership_status: 'free' | 'member'
  app_surface: 'web' | 'native'
  preferred_locale: Lang
}

const SESSION_CONTEXT_KEY = '38-0:analytics:session-context:v1'
const SESSION_LANDING_SENT_KEY = '38-0:analytics:landing-sent:v1'
const SESSION_PLAYER_TYPE_KEY = '38-0:analytics:player-type:v1'
const SESSION_NAV_TIMING_KEY = '38-0:analytics:navigation-timing:v1'
const PLAYER_SEEN_KEY = '38-0:analytics:seen:v1'
// When this device first opened the game (epoch ms), or 0 for a device that was already playing
// when the stamp was introduced. FIRST_ROOM_D0_KEY marks first_room_created_d0 as sent.
const FIRST_OPEN_KEY = '38-0:analytics:first-open:v1'
const FIRST_ROOM_D0_KEY = '38-0:analytics:first-room-d0:v1'
const FIRST_OPEN_DAY_MS = 24 * 60 * 60 * 1000
export const FIRST_TOUCH_KEY = '38zero_first_touch_v1'
const EXPOSURE_KEY_PREFIX = '38-0:analytics:exposure:v1:'
const MEMBERSHIP_CTA_LOG_KEY_PREFIX = '38-0:membership-cta-log:v1:'
const DRAFT_STARTED_AT_KEY = '38-0:analytics:draft-started-at:v1'
const SESSION_EXPERIMENT_ARMS_KEY = '38-0:analytics:experiment-arms:v1'
// When this device first ran 38-0 (ISO time). Not analytics: the 7-day trial compares it with the
// opening of its window to tell an existing visitor from a new one (src/memberTrial.ts).
const FIRST_SEEN_KEY = '38-0:first-seen'
const OAUTH_PENDING_KEY = '38-0:analytics:oauth-pending:v1'
const SAFE_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/
const PRIOR_PLAYER_KEY_PREFIXES = [
  '38-0:save',
  '38-0:draft-progress',
  '38-0:campanhas',
  '38-0:carreira',
  '38-0:daily-played',
  '38-0:multiplayer-name',
]

let acquisitionContext: AcquisitionContext | undefined
let firstTouchContext: FirstTouchContext | undefined
let playerType: 'new' | 'returning' | undefined
let experimentArms: ExperimentArms | undefined
let initialized = false
let identityGeneration = 0
const memoryExposures = new Set<string>()
const memoryMembershipCtaLogs = new Set<string>()
const reportedErrors = new Set<string>()

function sessionGet(key: string): string | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function sessionSet(key: string, value: string): void {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, value)
  } catch {
    // Storage may be disabled. The in-memory fallback still keeps the current page safe.
  }
}

function cleanSlug(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const normalized = value.trim().toLowerCase()
  return SAFE_SLUG.test(normalized) ? normalized : undefined
}

function cleanContext(value: unknown): AcquisitionContext {
  if (!value || typeof value !== 'object') return {}
  const raw = value as Record<string, unknown>
  const clean: AcquisitionContext = {}
  const keys: (keyof AcquisitionContext)[] = [
    'source_page', 'campaign_id', 'content_id', 'entry_type', 'experiment_id',
    'variant', 'traffic_source', 'traffic_medium', 'challenge_id', 'referral_id',
  ]
  for (const key of keys) {
    const next = typeof raw[key] === 'string' ? cleanSlug(raw[key]) : undefined
    if (next) clean[key] = next
  }
  return clean
}

function storedAcquisitionContext(): AcquisitionContext | undefined {
  const raw = sessionGet(SESSION_CONTEXT_KEY)
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; context?: unknown }
    if (parsed.version !== 1) return undefined
    return cleanContext(parsed.context)
  } catch {
    return undefined
  }
}

function inferredEntryType(params: URLSearchParams, pathname: string): string | undefined {
  if (params.get('via') === 'invite' && /^\/multi\/[a-z0-9]+/i.test(pathname)) return 'multiplayer_invite'
  // Short links: /s/<code> is a room invite and /d/<id> is a friend challenge. The path parser keeps
  // the room code and the link id out of the context.
  const shareRoute = parseShareRoute(pathname)
  if (shareRoute?.kind === 'room') return 'multiplayer_invite'
  if (shareRoute?.kind === 'challenge') return 'friend_challenge'
  if (params.has('challenge') || params.has('desafio')) return 'friend_challenge'
  if (params.has('play')) return 'play_link'
  if (params.has('paid') || params.has('account')) return 'billing_return'
  if (params.has('discord')) return 'discord_return'
  return undefined
}

// Capture first-touch context before Home/App clean the URL. The session envelope is written even
// for direct traffic so a later internal navigation cannot incorrectly claim a new campaign.
export function captureAcquisitionContext(
  search = typeof location !== 'undefined' ? location.search : '',
  pathname = typeof location !== 'undefined' ? location.pathname : '/',
): AcquisitionContext {
  if (acquisitionContext !== undefined) return acquisitionContext
  const stored = storedAcquisitionContext()
  if (stored !== undefined) {
    acquisitionContext = stored
    return acquisitionContext
  }

  try {
    const params = new URLSearchParams(search)
    const context: AcquisitionContext = {
      source_page: cleanSlug(params.get('source_page')),
      campaign_id: cleanSlug(params.get('campaign_id')) ?? cleanSlug(params.get('utm_campaign')),
      content_id: cleanSlug(params.get('content_id')) ?? cleanSlug(params.get('utm_content')),
      entry_type: cleanSlug(params.get('entry_type')) ?? inferredEntryType(params, pathname),
      experiment_id: cleanSlug(params.get('experiment_id')),
      variant: cleanSlug(params.get('variant')),
      traffic_source: cleanSlug(params.get('utm_source')),
      traffic_medium: cleanSlug(params.get('utm_medium')),
      challenge_id: cleanSlug(params.get('play')),
      referral_id: cleanSlug(params.get('referral_id')),
    }
    acquisitionContext = cleanContext(context)
  } catch {
    acquisitionContext = {}
  }
  sessionSet(SESSION_CONTEXT_KEY, JSON.stringify({ version: 1, context: acquisitionContext }))
  rememberFirstTouch(acquisitionContext)
  return acquisitionContext
}

function localGet(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
  } catch {
    return null
  }
}

const FIRST_TOUCH_FIELDS: [keyof FirstTouchContext, keyof AcquisitionContext][] = [
  ['first_traffic_source', 'traffic_source'],
  ['first_traffic_medium', 'traffic_medium'],
  ['first_campaign_id', 'campaign_id'],
  ['first_content_id', 'content_id'],
  ['first_source_page', 'source_page'],
  ['first_entry_type', 'entry_type'],
]

function storedFirstTouch(): FirstTouchContext | undefined {
  const raw = localGet(FIRST_TOUCH_KEY)
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || parsed.version !== 1) return undefined
    const clean: FirstTouchContext = {}
    for (const [key] of FIRST_TOUCH_FIELDS) {
      const value = typeof parsed[key] === 'string' ? cleanSlug(parsed[key] as string) : undefined
      if (value) clean[key] = value
    }
    if (typeof parsed.first_touch_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.first_touch_date)) {
      clean.first_touch_date = parsed.first_touch_date
    }
    return clean
  } catch {
    return undefined
  }
}

// Only a campaign arrival (UTM or campaign/content id) is a first touch. Direct and organic
// sessions never overwrite it, and the first campaign wins over later ones.
// An opted-out visitor (privacy page) gets no first-touch record on the device.
function rememberFirstTouch(context: AcquisitionContext): void {
  try {
    if (analyticsOptedOut()) return
    if (firstTouchContext === undefined) firstTouchContext = storedFirstTouch()
    if (firstTouchContext && Object.keys(firstTouchContext).length > 0) return
    if (!context.traffic_source && !context.campaign_id && !context.content_id) return
    const next: FirstTouchContext = {}
    for (const [key, source] of FIRST_TOUCH_FIELDS) {
      const value = context[source]
      if (value) next[key] = value
    }
    next.first_touch_date = localDayKey()
    firstTouchContext = next
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(FIRST_TOUCH_KEY, JSON.stringify({ version: 1, ...next }))
    }
  } catch {
    // Attribution is optional.
  }
}

export function getFirstTouchContext(): FirstTouchContext {
  try {
    captureAcquisitionContext()
    if (firstTouchContext === undefined) firstTouchContext = storedFirstTouch() ?? {}
    return { ...firstTouchContext }
  } catch {
    return {}
  }
}

export function getAcquisitionContext(): AcquisitionContext {
  return { ...captureAcquisitionContext() }
}

// A short challenge link resolves its author key after the first-touch capture. Merge it as the
// referral_id of this session. An earlier referral_id (for example from a campaign URL) wins.
export function attachReferralId(value: string | null | undefined): void {
  try {
    const referralId = cleanSlug(value)
    if (!referralId) return
    const context = captureAcquisitionContext()
    if (context.referral_id) return
    acquisitionContext = { ...context, referral_id: referralId }
    sessionSet(SESSION_CONTEXT_KEY, JSON.stringify({ version: 1, context: acquisitionContext }))
  } catch {
    // Attribution is optional; the challenge flow continues without it.
  }
}

function hasPriorPlayerState(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    if (localStorage.getItem(PLAYER_SEEN_KEY) === '1') return true
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && PRIOR_PLAYER_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) return true
    }
  } catch {
    return false
  }
  return false
}

function getPlayerType(): 'new' | 'returning' | undefined {
  if (playerType) return playerType
  const stored = sessionGet(SESSION_PLAYER_TYPE_KEY)
  if (stored === 'new' || stored === 'returning') {
    playerType = stored
    return playerType
  }
  try {
    const returning = hasPriorPlayerState()
    playerType = returning ? 'returning' : 'new'
    sessionSet(SESSION_PLAYER_TYPE_KEY, playerType)
    if (typeof localStorage !== 'undefined') localStorage.setItem(PLAYER_SEEN_KEY, '1')
    return playerType
  } catch {
    return undefined
  }
}

// The first session of this device: no game or analytics state existed when it started (the
// player_type 'new' rule). Unknown (storage unavailable) counts as the first.
export function isFirstSession(): boolean {
  return getPlayerType() !== 'returning'
}

// When this device was first seen, written once at boot (initializeAnalytics). A device that already
// held 38-0 data when the marker shipped gets the epoch: it was seen before any window the marker is
// compared with. Null without storage.
export function deviceFirstSeen(now = Date.now()): string | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const stored = localStorage.getItem(FIRST_SEEN_KEY)
    if (stored && Number.isFinite(Date.parse(stored))) return stored
    const value = new Date(isFirstSession() ? now : 0).toISOString()
    localStorage.setItem(FIRST_SEEN_KEY, value)
    return value
  } catch {
    return null
  }
}

// The moment of the first open of a new device, stamped at its first page load (initializeAnalytics).
// Null for a device that already had game state when the stamp was introduced, when storage is
// unavailable, and for a visitor who opted out of analytics (nothing is stored for them).
export function firstOpenAt(now = Date.now()): number | null {
  try {
    const stored = localGet(FIRST_OPEN_KEY)
    if (stored !== null) {
      const at = Number(stored)
      return Number.isFinite(at) && at > 0 ? at : null
    }
    if (analyticsOptedOut() || typeof localStorage === 'undefined') return null
    const at = getPlayerType() === 'new' ? now : 0
    localStorage.setItem(FIRST_OPEN_KEY, String(at))
    return at > 0 ? at : null
  } catch {
    return null
  }
}

// The arms of the experiments that run on the site, by the event field that carries each one. Like
// the acquisition context: allowlisted, slug-sanitized and kept for the browser session, so the
// return from a hosted checkout still carries them.
const EXPERIMENT_ARM_FIELDS = ['trial_7d', 'trial_cohort'] as const
export type ExperimentArms = Partial<Record<(typeof EXPERIMENT_ARM_FIELDS)[number], string>>
// The membership funnel (ANALYTICS.md) is where an arm is read, so only its events carry the arms.
const EXPERIMENT_ARM_EVENTS: ReadonlySet<string> = new Set([
  'membership_offer_viewed', 'membership_plan_selected', 'membership_cta_clicked', 'account_modal_viewed',
  'checkout_started', 'trial_started', 'trial_refused', 'trial_canceled', 'checkout_returned', 'membership_purchased',
])

function cleanExperimentArms(value: unknown): ExperimentArms {
  if (!value || typeof value !== 'object') return {}
  const raw = value as Record<string, unknown>
  const clean: ExperimentArms = {}
  for (const field of EXPERIMENT_ARM_FIELDS) {
    const next = typeof raw[field] === 'string' ? cleanSlug(raw[field] as string) : undefined
    if (next) clean[field] = next
  }
  return clean
}

function currentExperimentArms(): ExperimentArms {
  if (experimentArms !== undefined) return experimentArms
  try {
    const raw = sessionGet(SESSION_EXPERIMENT_ARMS_KEY)
    experimentArms = raw ? cleanExperimentArms(JSON.parse(raw)) : {}
  } catch {
    experimentArms = {}
  }
  return experimentArms
}

// The arm of this visitor in an experiment, from the code that draws it. Later events of the
// membership funnel carry it without each call site adding it.
export function setExperimentArms(arms: ExperimentArms): void {
  try {
    const next = { ...currentExperimentArms(), ...cleanExperimentArms(arms) }
    experimentArms = next
    sessionSet(SESSION_EXPERIMENT_ARMS_KEY, JSON.stringify(next))
  } catch {
    // Attribution is optional.
  }
}

function experimentArmsFor(name: string): ExperimentArms {
  return EXPERIMENT_ARM_EVENTS.has(name) ? currentExperimentArms() : {}
}

// first_room_created_d0 (PostHog only): the first multiplayer room this device created within
// 24 hours of its first open. Once per device; `hours_since_first_open` is 0 to 23.
function trackFirstRoomCreatedD0(params: Record<string, unknown>, now = Date.now()): void {
  try {
    if (analyticsOptedOut() || localGet(FIRST_ROOM_D0_KEY) === '1') return
    const openedAt = firstOpenAt(now)
    if (openedAt === null || now < openedAt || now - openedAt >= FIRST_OPEN_DAY_MS) return
    localStorage.setItem(FIRST_ROOM_D0_KEY, '1')
    trackPosthogEvent('first_room_created_d0', {
      hours_since_first_open: Math.floor((now - openedAt) / (60 * 60 * 1000)),
      competition: params.competition,
      visibility: params.visibility,
      room_kind: params.room_kind,
    })
  } catch {
    // Analytics must never break the app.
  }
}

function analyticsBasePayload(): Record<string, unknown> {
  const payload: Record<string, unknown> = { ...captureAcquisitionContext() }
  const lifecycle = getPlayerType()
  if (lifecycle) payload.player_type = lifecycle
  return payload
}

// Stable, language-agnostic slug for the competition (so reports group cleanly). Exported so event
// call sites can tag events with the same `mode` slug the page_view paths use.
export function compSlug(league: League, mode: Mode): string {
  if (mode === 'worldcup') return league === 'wc2026' ? 'world-cup-2026' : 'classic-world-cup'
  if (mode === 'copaamerica') return 'copa-america'
  if (mode === 'clubworldcup') return 'club-world-cup'
  if (mode === 'libertadores') return 'libertadores'
  if (mode === 'sudamericana') return 'sudamericana'
  if (mode === 'champions') return 'champions'
  if (mode === 'season') return league === 'english' ? 'english-season' : 'brazilian-season'
  if (mode === 'copadobrasil') return 'copa-do-brasil'
  if (mode === 'facup') return 'fa-cup'
  if (league === 'english') return 'premier-league'
  if (league === 'brasileirao2026') return 'brasileirao-2026'
  if (league === 'bundesliga') return 'bundesliga'
  if (league === 'seriea') return 'serie-a'
  if (league === 'ligue1') return 'ligue-1'
  if (league === 'mls') return 'mls'
  if (league === 'ligamx') return 'liga-mx'
  if (league === 'argentina') return 'argentina'
  return mode === 'knockout2002' ? 'mata-mata' : 'pontos-corridos'
}

// Builds the virtual path + title for a screen — the full config is baked into the slug so reports
// can group by language, competition and mode.
function pathFor(screen: TrackScreen, lang: Lang, ctx?: TrackCtx): { path: string; name: string } {
  const lp = `/${lang}`
  if (screen === 'trophies') return { path: `${lp}/${lang === 'pt' ? 'trofeus' : 'trophies'}`, name: 'Trophies' }
  if (screen === 'challenge') return { path: `${lp}/${lang === 'pt' ? 'desafio' : 'challenge'}`, name: 'Friend Challenge' }
  if (screen === 'benefits') return { path: `${lp}/${lang === 'pt' ? 'membro' : 'member'}`, name: 'Benefits' }
  if (screen === 'multiplayer') return { path: `${lp}/multi`, name: 'Multiplayer' }
  if (screen === 'player_profile') return { path: `${lp}/multi/user`, name: 'Multiplayer Player Profile' }
  if (screen === 'medals') return { path: `${lp}/${lang === 'pt' ? 'medalhas' : lang === 'es' ? 'medallas' : 'medals'}`, name: 'Multiplayer Medals' }
  if (screen === 'friends') return { path: `${lp}/friends`, name: 'Friends' }
  if (screen === 'profile') return { path: `${lp}/profile`, name: 'Profile' }
  if (screen === 'squad_bank') return { path: `${lp}/${lang === 'pt' ? 'elencos' : 'squads'}`, name: 'Squad Bank' }
  if (screen === 'leagues') return { path: `${lp}/ligas`, name: 'Leagues' }
  if (screen === 'subscription') return { path: `${lp}/${lang === 'pt' ? 'assinatura' : 'subscription'}`, name: 'Subscription' }
  if (screen === 'league') return { path: `${lp}/liga`, name: 'League' }
  if (screen === 'passport') return { path: `${lp}/${lang === 'pt' ? 'passaporte' : lang === 'es' ? 'pasaporte' : 'passport'}`, name: 'Passport' }
  if (screen === 'career_stats') return { path: `${lp}/${lang === 'pt' ? 'estatisticas' : lang === 'es' ? 'estadisticas' : 'career-stats'}`, name: 'Career Stats' }
  if (screen === 'daily_archive') return { path: `${lp}/${lang === 'en' ? 'archive' : lang === 'es' ? 'archivo' : 'arquivo'}`, name: 'Daily Archive' }
  if (screen === 'daily_rematch') return { path: `${lp}/${lang === 'en' ? 'rematches' : lang === 'es' ? 'revanchas' : 'revanches'}`, name: 'Daily Rematches' }
  if (screen === 'ranking') {
    const suffix = ctx?.rankingMode === 'multiplayer' ? '/multiplayer' : ''
    return { path: `${lp}/ranking${suffix}`, name: ctx?.rankingMode === 'multiplayer' ? 'Ranking · Multiplayer' : 'Ranking' }
  }
  if ((screen === 'draft' || screen === 'season') && ctx?.league && ctx.mode) {
    const pt = lang === 'pt'
    const flags = [
      ctx.daily ? (pt ? 'desafio' : 'daily') : '',
      ctx.stars ? (pt ? 'estrelas' : 'stars') : '',
      ctx.encyclopedia ? (pt ? 'enciclopedia' : 'encyclopedia') : '',
      ctx.manager ? (pt ? 'tecnico' : 'manager') : '',
    ].filter(Boolean)
    const parts = [compSlug(ctx.league, ctx.mode), ...flags]
    const seg = screen === 'draft' ? (pt ? 'escalacao' : 'draft') : pt ? 'jogo' : 'match'
    return { path: `${lp}/${seg}/${parts.join('/')}`, name: `${screen === 'draft' ? 'Draft' : 'Match'} · ${parts.join(' · ')}` }
  }
  return { path: `${lp}/`, name: 'Home' }
}

type ActiveScreen = {
  screen: TrackScreen
  path: string
  name: string
  startedAt: number
  activeSince: number | null
  activeMs: number
}

let activeScreen: ActiveScreen | null = null

function clockNow(): number {
  try {
    return typeof performance !== 'undefined' ? performance.now() : Date.now()
  } catch {
    return Date.now()
  }
}

function pageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

function pauseActiveScreen(at = clockNow()): void {
  if (!activeScreen || activeScreen.activeSince === null) return
  activeScreen.activeMs += Math.max(0, at - activeScreen.activeSince)
  activeScreen.activeSince = null
}

function resumeActiveScreen(at = clockNow()): void {
  if (!activeScreen || activeScreen.activeSince !== null || !pageVisible()) return
  activeScreen.activeSince = at
}

function flushActiveScreen(reason: 'navigation' | 'page_exit', nextScreen?: TrackScreen): void {
  if (!activeScreen) return
  const now = clockNow()
  pauseActiveScreen(now)
  const finished = activeScreen
  activeScreen = null
  trackEvent('screen_engagement', {
    screen_name: finished.screen,
    screen_path: finished.path,
    next_screen: nextScreen,
    exit_type: reason,
    engagement_time_msec: Math.max(0, Math.round(finished.activeMs)),
    elapsed_time_msec: Math.max(0, Math.round(now - finished.startedAt)),
  })
}

export function trackScreen(screen: TrackScreen, lang: Lang, ctx?: TrackCtx): void {
  try {
    const { path, name } = pathFor(screen, lang, ctx)
    // React Strict Mode and a Ranking-local effect can legitimately call this twice. A virtual path
    // transition, not a render, is the page-view boundary.
    if (activeScreen?.path === path) return
    const previousScreen = activeScreen?.screen
    if (activeScreen) flushActiveScreen('navigation', screen)

    const now = clockNow()
    activeScreen = {
      screen,
      path,
      name,
      startedAt: now,
      activeSince: pageVisible() ? now : null,
      activeMs: 0,
    }

    const origin = typeof location === 'undefined' ? '' : location.origin
    // Draft and match screens are covered by the campaign events (draft_started, match_played...),
    // so PostHog skips their pageviews to stay inside the event budget. The app sends $screen.
    if (screen !== 'draft' && screen !== 'season') {
      const properties: Record<string, unknown> = {
        ...getFirstTouchContext(),
        ...analyticsBasePayload(),
        $current_url: origin + path,
        $pathname: path,
        screen_name: screen,
      }
      if (previousScreen) properties.previous_screen = previousScreen
      if (screen === 'ranking') properties.ranking_mode = ctx?.rankingMode ?? 'daily'
      const event = posthogScreenEvent()
      if (event === '$screen') properties.$screen_name = screen
      capturePosthog(event, properties)
    }

    const g = getGtag()
    if (!g) return
    // The first page_view of a campaign arrival carries the UTM and the click id the Home has
    // already taken out of the address (src/ga4Campaign.ts).
    const campaignLocation = ga4LandingCampaignLocation(origin + path)
    const payload: Record<string, unknown> = {
      ...analyticsBasePayload(),
      page_title: `38-0 — ${name}`,
      page_location: campaignLocation ?? origin + path,
      page_path: path,
      screen_name: screen,
      previous_screen: previousScreen,
      locale: lang,
    }
    if (DEBUG) payload.debug_mode = true
    if (screen === 'ranking') payload.ranking_mode = ctx?.rankingMode ?? 'daily'
    g('event', 'page_view', payload)
    if (campaignLocation) settleGa4LandingCampaign()
  } catch {
    // Analytics must never break navigation.
  }
}

export type AnalyticsEventName =
  | 'membership_offer_viewed' | 'membership_plan_selected' | 'membership_faq_opened' | 'patron_card_viewed'
  // first-party subscription management page
  | 'subscription_page_viewed' | 'subscription_downgrade_scheduled' | 'subscription_downgrade_cancelled'
  // analytics foundation
  | 'landing_arrived' | 'screen_engagement' | 'experiment_exposed'
  | 'outbound_clicked' | 'app_error' | 'navigation_timing' | 'web_vital'
  | 'language_changed' | 'theme_changed'
  // main game funnel
  | 'game_start_clicked' | 'draft_started' | 'draft_pick' | 'draft_completed'
  | 'season_started' | 'match_played' | 'fast_forward_used' | 'season_completed'
  | 'midseason_draft_opened' | 'midseason_draft_pick' | 'midseason_draft_completed'
  | 'worldcup_callup_opened' | 'worldcup_callup_preview_seen' | 'worldcup_callup_completed' | 'worldcup_callup_declined'
  // sharing
  | 'share_copy_clicked' | 'share_whatsapp_clicked' | 'share_x_clicked' | 'share_native_clicked' | 'share_image_saved'
  // primary share button of the final paper: outcome = title | perfect | out, share_method = native | copy
  | 'share_primary_clicked'
  // short links: kind = challenge | room; link_id only for challenge links (never a room code)
  | 'share_link_created' | 'share_link_opened'
  | 'new_draft_clicked'
  // practice run of the Patrono (free draft): sent instead of the campaign funnel events
  | 'practice_started' | 'practice_completed'
  // daily challenge
  | 'daily_challenge' | 'daily_started' | 'daily_completed'
  // a past Daily started from the archive (a Patrono perk): practice, never counted as a Daily
  | 'daily_archive_started'
  // the Daily rematch with a friend (a Patrono perk): sent by the Patrono, played by the friend as a
  // replay that is never counted as a Daily
  | 'daily_rematch_sent' | 'daily_rematch_started' | 'daily_rematch_finished'
  // the Patrono streak shield covered a missed Daily (src/streakShield.ts)
  | 'daily_streak_shield_used'
  // deep-linked "challenge" funnel (?play= landing links)
  | 'challenge_link_opened' | 'challenge_started' | 'challenge_completed'
  // "challenge a friend" — a shared result link replayed by a friend (?challenge= / ?desafio=)
  | 'friend_challenge_opened' | 'friend_challenge_accepted' | 'friend_challenge_completed'
  // multiplayer (profile_lock_tapped: a locked option of the profile customizer, with tier + lock_section)
  | 'spectate_started' | 'multiplayer_room_created' | 'multiplayer_invite_shared' | 'profile_lock_tapped'
  | 'multiplayer_invite_opened' | 'multiplayer_join_completed'
  | 'multiplayer_room_started' | 'multiplayer_room_completed'
  // account/auth
  | 'account_modal_viewed' | 'auth_code_requested' | 'auth_code_sent'
  | 'auth_code_failed' | 'auth_completed' | 'auth_failed' | 'account_signed_out' | 'account_deleted'
  // monetization / support
  | 'support_clicked' | 'ad_slot_visible' | 'ad_slot_outcome' | 'membership_cta_clicked'
  | 'checkout_started' | 'membership_purchased'
  // gifts bought for another player (tier + surface)
  | 'gift_started' | 'gift_paid'
  // the Patrono monthly gift (free, no checkout): surface + has_message
  | 'patron_gift_sent'
  // Discord member role
  | 'discord_link_started' | 'discord_link_completed'

function localDayKey(now = new Date()): string {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-')
}

function currentMembership(profile: { paid?: unknown; paid_until?: unknown }): boolean {
  if (profile.paid !== true) return false
  if (typeof profile.paid_until !== 'string' || !profile.paid_until) return true
  const paidUntil = Date.parse(profile.paid_until)
  return Number.isNaN(paidUntil) || paidUntil > Date.now()
}

async function logMembershipCtaInterest(surfaceValue: unknown): Promise<void> {
  try {
    if (typeof surfaceValue !== 'string') return
    const source = surfaceValue.trim()
    if (!source || source.length > 64) return

    const { getSupabase } = await import('./lib/supabase')
    const supabase = await getSupabase()
    if (!supabase) return
    const { data: sessionData } = await supabase.auth.getSession()
    const userId = sessionData.session?.user.id
    if (!userId) return

    const { data: profile, error: profileError } = await supabase.from('profiles')
      .select('paid,paid_until')
      .eq('id', userId)
      .maybeSingle()
    if (profileError || !profile || currentMembership(profile)) return

    const marker = `${MEMBERSHIP_CTA_LOG_KEY_PREFIX}${localDayKey()}:${encodeURIComponent(source)}`
    let stored = false
    try {
      stored = typeof localStorage !== 'undefined' && localStorage.getItem(marker) === '1'
    } catch {
      // The in-memory marker still prevents duplicate inserts during this page lifetime.
    }
    if (stored || memoryMembershipCtaLogs.has(marker)) return
    memoryMembershipCtaLogs.add(marker)
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(marker, '1')
    } catch {
      // Private browsing can disable storage; logging remains best-effort and fail-open.
    }

    await supabase.from('membership_cta_events').insert({ user_id: userId, source })
  } catch {
    // Interest logging is optional and must never surface an error in the membership flow.
  }
}

// Log events to the console in local dev or when ?analytics_debug is in the URL.
const DEBUG: boolean = (() => {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env?.DEV) return true
    return typeof location !== 'undefined' && /[?&]analytics_debug\b/.test(location.search)
  } catch {
    return false
  }
})()

function withoutNullish(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  for (const key in source) {
    const value = source[key]
    if (value !== undefined && value !== null) target[key] = value
  }
  return target
}

// PostHog gets the GA payload translated by the adapter (src/posthogEvents.ts), plus the device's
// first campaign touch. Never throws. app_error becomes $exception, sent with the raw error (from
// posthogParams.error) so the SDK can attach the stack trace.
function sendToPosthog(
  name: AdapterEventName,
  payload: Record<string, unknown>,
  posthogParams?: Record<string, unknown>,
  options?: { beacon?: boolean },
): void {
  try {
    const merged = posthogParams ? withoutNullish({ ...payload }, posthogParams) : payload
    const mapped = toPosthogEvent(name, merged)
    if (!mapped) return
    const properties = { ...getFirstTouchContext(), ...mapped.properties }
    if (mapped.event === '$exception') capturePosthogException(posthogParams?.error, properties)
    else if (options) capturePosthog(mapped.event, properties, undefined, options)
    else capturePosthog(mapped.event, properties)
  } catch {
    // Fail-open.
  }
}

// The single entry point for product events. Auto-tags locale, acquisition, and new/returning
// lifecycle; drops nullish params; never throws. `posthogParams` go to PostHog only: they carry the
// details of GA events that PostHog merges (for example the Daily fields on draft_started) without
// changing the GA4 payload during the parallel period.
export function trackEvent(
  name: AnalyticsEventName,
  params: Record<string, unknown> = {},
  posthogParams?: Record<string, unknown>,
): void {
  try {
    const payload = withoutNullish({ ...analyticsBasePayload(), ...experimentArmsFor(name), locale: getLang() }, params)
    if (name === 'membership_cta_clicked') void logMembershipCtaInterest(payload.surface)
    if (DEBUG) payload.debug_mode = true
    if (DEBUG) console.debug('[analytics]', name, payload, posthogParams ?? '')
    sendToPosthog(name, payload, posthogParams)
    if (name === 'multiplayer_room_created') trackFirstRoomCreatedD0({ ...params, ...posthogParams })
    const g = getGtag()
    if (!g) return
    g('event', name, withLandingCampaign(payload))
  } catch {
    // Analytics must never break the app — swallow unsupported browser, storage, and blocker errors.
  }
}

// An event sent before the first page_view of a campaign arrival (landing_arrived is one) is the
// first thing GA4 hears of the session. It carries the landing campaign on its address too, or the
// session would start without one. Only the path and the campaign go: never the rest of the query.
function withLandingCampaign(payload: Record<string, unknown>): Record<string, unknown> {
  if (typeof location === 'undefined') return payload
  const campaignLocation = ga4LandingCampaignLocation(location.origin + location.pathname)
  return campaignLocation ? { ...payload, page_location: campaignLocation } : payload
}

// Events that only PostHog receives (leagues, friendships, Apple/Google sign-in). Same automatic
// properties and adapter as trackEvent, but GA4 is never called. Never throws. `beacon`: the event
// is captured while the page goes away (pagehide) and is sent at once (capturePosthog).
export function trackPosthogEvent(
  name: PosthogOnlyEventName,
  params: Record<string, unknown> = {},
  options?: { beacon?: boolean },
): void {
  try {
    const payload = withoutNullish({ ...analyticsBasePayload(), ...experimentArmsFor(name), locale: getLang() }, params)
    if (DEBUG) console.debug('[analytics:posthog]', name, payload)
    sendToPosthog(name, payload, undefined, options)
  } catch {
    // Analytics must never break the app.
  }
}

// draft_completed details for PostHog: time since the draft started in this tab (omitted when the
// draft was resumed in another session) and the squad re-rolls spent.
// Nothing is stored for a visitor who opted out of analytics.
export function markDraftStarted(now = Date.now()): void {
  if (analyticsOptedOut()) return
  sessionSet(DRAFT_STARTED_AT_KEY, String(now))
}

export function draftCompletionDetails(
  draft: { rerolls?: number; rerollsTotal?: number } | null | undefined,
  now = Date.now(),
): { draft_duration_sec?: number; rerolls_used?: number } {
  const details: { draft_duration_sec?: number; rerolls_used?: number } = {}
  try {
    const startedAt = Number(sessionGet(DRAFT_STARTED_AT_KEY))
    // A draft left open for more than a day is a resumed draft, not a duration.
    if (startedAt > 0 && now >= startedAt && now - startedAt < 24 * 60 * 60 * 1000) {
      details.draft_duration_sec = Math.round((now - startedAt) / 1000)
    }
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(DRAFT_STARTED_AT_KEY)
  } catch {
    // Optional detail.
  }
  if (draft && Number.isInteger(draft.rerolls) && Number.isInteger(draft.rerollsTotal)) {
    details.rerolls_used = Math.max(0, (draft.rerollsTotal as number) - (draft.rerolls as number))
  }
  return details
}

type AuthUserLike = {
  is_anonymous?: boolean
  created_at?: string
  email_confirmed_at?: string | null
  app_metadata?: { provider?: string; providers?: unknown }
  identities?: { provider?: string }[] | null
} | null | undefined

// A new account: its creation (OAuth) or first e-mail confirmation (e-mail code, whose user row
// exists from the moment the code is requested) happened after `since`.
export function isNewAccount(user: AuthUserLike, method: 'email_code' | 'apple' | 'google', since: number): boolean | undefined {
  const stamp = method === 'email_code' ? user?.email_confirmed_at ?? user?.created_at : user?.created_at
  const at = stamp ? Date.parse(stamp) : NaN
  return Number.isFinite(at) ? at >= since - 60_000 : undefined
}

// Apple / Google sign-in leaves the page (web) or the app (native browser). The method is kept
// until the session comes back, and auth_completed is sent once from adoptSession.
export function rememberPendingOAuth(method: 'apple' | 'google', surface = 'account_modal'): void {
  try {
    if (typeof localStorage === 'undefined' || analyticsOptedOut()) return
    localStorage.setItem(OAUTH_PENDING_KEY, JSON.stringify({ method, surface, at: Date.now() }))
  } catch {
    // Optional measurement.
  }
}

export function clearPendingOAuth(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(OAUTH_PENDING_KEY)
  } catch {
    // Optional measurement.
  }
}

export function trackOAuthCompletedOnce(user: AuthUserLike, now = Date.now()): void {
  try {
    if (!user || user.is_anonymous || typeof localStorage === 'undefined') return
    const raw = localStorage.getItem(OAUTH_PENDING_KEY)
    if (!raw) return
    const pending = JSON.parse(raw) as { method?: unknown; surface?: unknown; at?: unknown } | null
    const method = pending?.method === 'apple' || pending?.method === 'google' ? pending.method : null
    const at = typeof pending?.at === 'number' ? pending.at : NaN
    // Abandoned attempt (cancelled at the provider): forget it after 30 minutes.
    if (!method || !Number.isFinite(at) || now - at > 30 * 60 * 1000 || now < at) {
      clearPendingOAuth()
      return
    }
    const listed: unknown = user.app_metadata?.providers
    const providers = [
      user.app_metadata?.provider,
      ...(Array.isArray(listed) ? listed.filter((provider): provider is string => typeof provider === 'string') : []),
      ...(user.identities ?? []).map((identity) => identity.provider),
    ]
    // A session from another sign-in (the anonymous one restored on load) is not the answer yet.
    if (!providers.includes(method)) return
    clearPendingOAuth()
    trackPosthogEvent('oauth_completed', {
      surface: typeof pending?.surface === 'string' ? cleanSlug(pending.surface) : undefined,
      method,
      is_new_account: isNewAccount(user, method, at),
    })
  } catch {
    // Optional measurement.
  }
}

export function trackDailyChallenge(opts: {
  group: string
  league: League
  mode: Mode
  number: number
  streak: number
}): void {
  trackEvent('daily_challenge', {
    pool: opts.group,
    competition: compSlug(opts.league, opts.mode),
    challenge_number: opts.number,
    streak: opts.streak,
  })
}

function taggedArrival(context: AcquisitionContext): boolean {
  return !!(
    context.source_page || context.campaign_id || context.content_id || context.experiment_id ||
    context.variant || context.traffic_source || context.traffic_medium || context.referral_id
  )
}

function trackLandingArrival(): void {
  try {
    const context = captureAcquisitionContext()
    if (!taggedArrival(context) || sessionGet(SESSION_LANDING_SENT_KEY) === '1' || !getGtag()) return
    trackEvent('landing_arrived')
    sessionSet(SESSION_LANDING_SENT_KEY, '1')
  } catch {
    // Optional measurement only.
  }
}

export function trackExperimentExposure(input: {
  experimentId: string
  variant: string
  eligibility: string | boolean
}): void {
  const experimentId = cleanSlug(input.experimentId)
  const variant = cleanSlug(input.variant)
  if (!experimentId || !variant) return
  const key = `${experimentId}:${variant}`
  if (memoryExposures.has(key) || sessionGet(`${EXPOSURE_KEY_PREFIX}${key}`) === '1') return
  memoryExposures.add(key)
  sessionSet(`${EXPOSURE_KEY_PREFIX}${key}`, '1')
  trackEvent('experiment_exposed', {
    experiment_id: experimentId,
    variant,
    eligibility: typeof input.eligibility === 'boolean' ? input.eligibility : cleanSlug(input.eligibility),
  })
}

async function pseudonymousUserId(rawUserId: string): Promise<string | null> {
  try {
    if (!globalThis.crypto?.subtle || typeof TextEncoder === 'undefined') return null
    const encoded = new TextEncoder().encode(`38zero-analytics-v1:${rawUserId}`)
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded)
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    return null
  }
}

// Person properties written once, on the first sign-in seen by PostHog.
function posthogSetOnce(): Record<string, unknown> {
  const firstTouch = getFirstTouchContext()
  const setOnce: Record<string, unknown> = { first_platform: nativePlatform() }
  for (const key of ['first_traffic_source', 'first_campaign_id', 'first_content_id', 'first_source_page', 'first_entry_type'] as const) {
    if (firstTouch[key]) setOnce[key] = firstTouch[key]
  }
  return setOnce
}

// GA user_id is an irreversible hash of the internal UUID. Raw IDs and profile fields never leave
// this boundary. A generation guard prevents a slow hash for account A applying after sign-out/B.
export async function setAnalyticsIdentity(
  rawUserId: string | null,
  properties: AnalyticsIdentityProperties,
): Promise<void> {
  const generation = ++identityGeneration
  try {
    // PostHog: only registered accounts become identified people. A guest or an anonymous Supabase
    // session stays anonymous, and leaving a registered account resets to a new anonymous id.
    const registered = !!rawUserId && properties.account_type === 'registered'
    if (!registered) setPosthogIdentity(null)
    const g = getGtag()
    if (!rawUserId) {
      if (!g) return
      g('set', { user_id: null })
      g('set', 'user_properties', properties)
      return
    }
    const userId = await pseudonymousUserId(rawUserId)
    if (generation !== identityGeneration || !userId) return
    if (registered) setPosthogIdentity(userId, { ...properties }, posthogSetOnce())
    if (!g) return
    g('set', { user_id: userId })
    g('set', 'user_properties', properties)
  } catch {
    // Identity enrichment is optional and can never block auth.
  }
}

type VitalMetric = 'FCP' | 'LCP' | 'CLS' | 'INP'
const vitalValues: Partial<Record<VitalMetric, number>> = {}

function vitalRating(metric: VitalMetric, value: number): 'good' | 'needs_improvement' | 'poor' {
  const limits: Record<VitalMetric, [number, number]> = {
    FCP: [1800, 3000], LCP: [2500, 4000], CLS: [0.1, 0.25], INP: [200, 500],
  }
  const [good, poor] = limits[metric]
  return value <= good ? 'good' : value <= poor ? 'needs_improvement' : 'poor'
}

function observeWebVitals(): void {
  if (typeof PerformanceObserver === 'undefined') return
  const observe = (type: string, onEntries: (entries: PerformanceEntry[]) => void) => {
    try {
      const observer = new PerformanceObserver((list) => onEntries(list.getEntries()))
      observer.observe({ type, buffered: true } as PerformanceObserverInit)
    } catch {
      // Unsupported observer type.
    }
  }
  observe('paint', (entries) => {
    const fcp = entries.find((entry) => entry.name === 'first-contentful-paint')
    if (fcp) vitalValues.FCP = fcp.startTime
  })
  observe('largest-contentful-paint', (entries) => {
    const last = entries.at(-1)
    if (last) vitalValues.LCP = last.startTime
  })
  observe('layout-shift', (entries) => {
    for (const entry of entries as (PerformanceEntry & { value?: number; hadRecentInput?: boolean })[]) {
      if (!entry.hadRecentInput && typeof entry.value === 'number') {
        vitalValues.CLS = (vitalValues.CLS ?? 0) + entry.value
      }
    }
  })
  observe('event', (entries) => {
    for (const entry of entries as (PerformanceEntry & { duration?: number; interactionId?: number })[]) {
      if (!entry.interactionId || typeof entry.duration !== 'number') continue
      vitalValues.INP = Math.max(vitalValues.INP ?? 0, entry.duration)
    }
  })
}

function reportWebVitals(): void {
  for (const metric of ['FCP', 'LCP', 'CLS', 'INP'] as const) {
    const value = vitalValues[metric]
    if (value === undefined) continue
    trackEvent('web_vital', {
      metric_name: metric,
      metric_value: metric === 'CLS' ? Math.round(value * 1000) / 1000 : Math.round(value),
      metric_rating: vitalRating(metric, value),
    })
  }
}

function reportNavigationTiming(): void {
  try {
    if (sessionGet(SESSION_NAV_TIMING_KEY) === '1' || !getGtag() || typeof performance === 'undefined') return
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (!nav) return
    trackEvent('navigation_timing', {
      ttfb_msec: Math.max(0, Math.round(nav.responseStart)),
      dom_interactive_msec: Math.max(0, Math.round(nav.domInteractive)),
      page_load_msec: Math.max(0, Math.round(nav.loadEventEnd || nav.duration)),
      navigation_type: nav.type,
    })
    sessionSet(SESSION_NAV_TIMING_KEY, '1')
  } catch {
    // Performance data is optional.
  }
}

function reportError(type: string, source: string, fatal = false, error?: unknown): void {
  const safeType = cleanSlug(type) ?? 'unknown_error'
  const key = `${safeType}:${source}:${fatal}`
  if (reportedErrors.has(key) || reportedErrors.size >= 10) return
  reportedErrors.add(key)
  // The raw error goes to PostHog only ($exception with stack trace, when error tracking is on).
  trackEvent('app_error', { error_type: safeType, error_source: source, fatal }, { error })
}

/** On a link whose click has an event of its own: the page sends no `outbound_clicked` for it. */
export const OWN_CLICK_ATTRIBUTE = 'data-own-click'

// Install browser-wide signals once. Called after installGa4(), but still before React renders or
// any route cleanup runs.
export function initializeAnalytics(recoverRuntimeError?: (error: unknown) => unknown): void {
  captureAcquisitionContext()
  deviceFirstSeen()
  if (initialized || typeof window === 'undefined') {
    trackLandingArrival()
    return
  }
  initialized = true
  // Before any event: a new device gets its first-open stamp at its first page load.
  firstOpenAt()
  // Once per page load, while the address is still the one the visitor arrived on.
  captureGa4LandingCampaign()
  trackLandingArrival()
  observeWebVitals()
  // Back from a hosted checkout: a reload or a new load of the site reads the URL before any route
  // cleanup drops `?paid`; a page the browser kept in its back-forward cache comes back on pageshow.
  trackCheckoutReturnOnce()
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) trackCheckoutReturnOnce()
  })

  const onVisibility = () => {
    if (pageVisible()) resumeActiveScreen()
    else pauseActiveScreen()
  }
  const onPageHide = () => {
    flushActiveScreen('page_exit')
    reportWebVitals()
  }
  const onClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
    if (!target || !target.href) return
    // A link that reports its own click. The store link of another app would count as a download of 38-0.
    if (target.hasAttribute(OWN_CLICK_ATTRIBUTE)) return
    try {
      const url = new URL(target.href, location.href)
      if (!/^https?:$/.test(url.protocol) || url.origin === location.origin) return
      trackEvent('outbound_clicked', { link_domain: url.hostname.toLowerCase(), link_type: 'external' })
    } catch {
      // Ignore malformed links.
    }
  }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', onPageHide)
  document.addEventListener('click', onClick)
  window.addEventListener('error', (event) => {
    const name = event.error instanceof Error ? event.error.name : 'resource_error'
    reportError(name, 'window', false, event.error ?? event.message)
    recoverRuntimeError?.(event.error ?? event.message)
  })
  window.addEventListener('unhandledrejection', (event) => {
    const name = event.reason instanceof Error ? event.reason.name : 'unhandled_rejection'
    reportError(name, 'promise', false, event.reason)
    recoverRuntimeError?.(event.reason)
  })
  if (document.readyState === 'complete') {
    window.setTimeout(reportNavigationTiming, 0)
  } else {
    window.addEventListener('load', () => window.setTimeout(reportNavigationTiming, 0), { once: true })
  }
}

export function reportFatalAnalyticsError(error: unknown, source = 'root_boundary'): void {
  reportError(error instanceof Error ? error.name : 'unknown_error', source, true, error)
}

const MEMBERSHIP_PURCHASE_PENDING_KEY = '38-0:membership-purchase-pending'
const MEMBERSHIP_PURCHASE_TRACKED_PREFIX = '38-0:membership-purchase-tracked:'
// Per tab (sessionStorage): the id of the pending purchase whose hosted checkout this tab left for.
export const CHECKOUT_AWAY_KEY = '38-0:checkout-away'
const EXTERNAL_CHECKOUT_PROVIDERS = new Set(['asaas', 'abacatepay', 'stripe'])
const CHECKOUT_RETURN_WINDOW_MS = 2 * 60 * 60 * 1000

type PendingMembershipPurchase = {
  id: string
  provider?: string
  cycle?: string
  method?: string
  product?: 'membership' | 'gift'
  startedAt: number
  attribution?: AcquisitionContext
}

export function rememberPendingMembershipPurchase(params: {
  provider: string
  cycle: string
  method: string
  product?: 'membership' | 'gift'
}): void {
  try {
    if (typeof localStorage === 'undefined') return
    const pending: PendingMembershipPurchase = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      provider: params.provider,
      cycle: params.cycle,
      method: params.method,
      product: params.product,
      startedAt: Date.now(),
      attribution: getAcquisitionContext(),
    }
    localStorage.setItem(MEMBERSHIP_PURCHASE_PENDING_KEY, JSON.stringify(pending))
    // A hosted checkout (Asaas, AbacatePay, Stripe) takes this tab to the provider's page. The tab
    // remembers which checkout it left for, so its way back is measured once (trackCheckoutReturnOnce).
    // Like the draft start mark, it is not stored for a visitor who opted out of analytics.
    if (
      EXTERNAL_CHECKOUT_PROVIDERS.has(params.provider) &&
      typeof sessionStorage !== 'undefined' &&
      !analyticsOptedOut()
    ) {
      sessionStorage.setItem(CHECKOUT_AWAY_KEY, pending.id)
    }
  } catch {
    // Analytics state must never break checkout.
  }
}

/**
 * PostHog `checkout_returned`: this tab is back on the site after it left for a hosted checkout.
 * `return_via` says how: the provider's success or cancel link (`?paid=1` / `?paid=0`), or `back`
 * (the browser's Back, or the site opened again in the same tab). `seconds_away` is the time on the
 * provider's page: a return within seconds is a buyer who left at the sight of it, a long one a
 * buyer who tried to pay. Sent once per checkout, within 2 h of it; a payment stays the webhook's
 * truth (`membership_purchased`, billing_attempts).
 */
export function trackCheckoutReturnOnce(search = typeof location !== 'undefined' ? location.search : ''): void {
  try {
    if (typeof sessionStorage === 'undefined' || typeof localStorage === 'undefined') return
    const awayId = sessionStorage.getItem(CHECKOUT_AWAY_KEY)
    if (!awayId) return
    sessionStorage.removeItem(CHECKOUT_AWAY_KEY)
    const raw = localStorage.getItem(MEMBERSHIP_PURCHASE_PENDING_KEY)
    const pending = raw ? JSON.parse(raw) as Partial<PendingMembershipPurchase> | null : null
    if (!pending || pending.id !== awayId || typeof pending.startedAt !== 'number') return
    const away = Date.now() - pending.startedAt
    if (away < 0 || away > CHECKOUT_RETURN_WINDOW_MS) return
    const paid = new URLSearchParams(search).get('paid')
    trackPosthogEvent('checkout_returned', {
      provider: pending.provider,
      cycle: pending.cycle,
      method: pending.method,
      product: pending.product === 'gift' ? 'gift' : 'membership',
      seconds_away: Math.round(away / 1000),
      return_via: paid === '1' ? 'success_url' : paid === '0' ? 'cancel_url' : 'back',
    })
  } catch {
    // Analytics must never break the app.
  }
}

/** A checkout start this device remembers and no confirmation has counted yet. */
export function hasPendingMembershipPurchase(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(MEMBERSHIP_PURCHASE_PENDING_KEY) !== null
  } catch {
    return false
  }
}

export function clearPendingMembershipPurchase(): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.removeItem(MEMBERSHIP_PURCHASE_PENDING_KEY)
  } catch {
    // Analytics state must never break checkout.
  }
}

export function trackMembershipPurchasedOnce(): void {
  try {
    if (typeof localStorage === 'undefined') return
    const raw = localStorage.getItem(MEMBERSHIP_PURCHASE_PENDING_KEY)
    if (!raw) return
    const pending = JSON.parse(raw) as Partial<PendingMembershipPurchase> | null
    const id = pending && typeof pending.id === 'string' ? pending.id : 'unknown'
    const trackedKey = `${MEMBERSHIP_PURCHASE_TRACKED_PREFIX}${id}`
    if (localStorage.getItem(trackedKey) === '1') {
      localStorage.removeItem(MEMBERSHIP_PURCHASE_PENDING_KEY)
      return
    }
    localStorage.setItem(trackedKey, '1')
    localStorage.removeItem(MEMBERSHIP_PURCHASE_PENDING_KEY)
    const startedAt = typeof pending?.startedAt === 'number' ? pending.startedAt : undefined
    trackEvent('membership_purchased', {
      ...cleanContext(pending?.attribution),
      provider: pending?.provider,
      cycle: pending?.cycle,
      method: pending?.method,
      checkout_duration_msec: startedAt === undefined ? undefined : Math.max(0, Date.now() - startedAt),
    }, { product: pending?.product === 'gift' ? 'gift' : 'membership' })
    if (pending?.cycle === 'annual' && pending.method === 'card' && pending.product !== 'gift') trackAnnualSwitchAcceptedOnce()
  } catch {
    // Analytics must never break the app.
  }
}

// The annual plan offered to a monthly member (src/annualSwitchOffer.ts). A click on its button keeps
// a mark per account; when this device then counts an annual card purchase within 24 h
// (trackMembershipPurchasedOnce), PostHog hears `annual_switch_offer_accepted` once, with the surface
// and the rail of the click. The server (membership_annual_switch_report) stays the truth.
const ANNUAL_SWITCH_CLICK_PREFIX = '38-0:annual-switch-clicked:'
const ANNUAL_SWITCH_ACCEPT_WINDOW_MS = 24 * 60 * 60 * 1000

/** Remembers a click on the annual offer of `userId`. Nothing is stored for a visitor who opted out. */
export function rememberAnnualSwitchClick(userId: string, params: { surface: string; rail: string }, now = Date.now()): void {
  try {
    if (typeof localStorage === 'undefined' || analyticsOptedOut()) return
    localStorage.setItem(`${ANNUAL_SWITCH_CLICK_PREFIX}${userId}`, JSON.stringify({ surface: params.surface, rail: params.rail, at: now }))
  } catch {
    // Analytics state must never break checkout.
  }
}

// Reads and clears every click mark: the newest one younger than 24 h is the offer accepted.
function trackAnnualSwitchAcceptedOnce(now = Date.now()): void {
  const keys: string[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (key?.startsWith(ANNUAL_SWITCH_CLICK_PREFIX)) keys.push(key)
  }
  let accepted: { surface: string; rail: string; at: number } | null = null
  for (const key of keys) {
    const raw = localStorage.getItem(key)
    localStorage.removeItem(key)
    try {
      const mark = raw ? JSON.parse(raw) as { surface?: unknown; rail?: unknown; at?: unknown } | null : null
      const at = typeof mark?.at === 'number' ? mark.at : NaN
      if (typeof mark?.surface !== 'string' || typeof mark.rail !== 'string') continue
      if (!(now - at >= 0 && now - at <= ANNUAL_SWITCH_ACCEPT_WINDOW_MS)) continue
      if (!accepted || at > accepted.at) accepted = { surface: mark.surface, rail: mark.rail, at }
    } catch {
      // A broken mark counts nothing.
    }
  }
  if (accepted) trackPosthogEvent('annual_switch_offer_accepted', { surface: accepted.surface, rail: accepted.rail })
}

// Deep-link ("challenge") session tracking: a ?play= landing link opens a specific competition.
let sessionChallengeId: string | null = null
export function getSessionChallengeId(): string | null {
  return sessionChallengeId
}
export function trackChallengeLinkOpened(challengeId: string): void {
  const next = cleanSlug(challengeId) ?? null
  if (!next || next === sessionChallengeId) return
  sessionChallengeId = next
  trackEvent('challenge_link_opened', { challenge_id: sessionChallengeId, surface: 'deeplink' })
}
