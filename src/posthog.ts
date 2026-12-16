// PostHog loader for the web SPA (issue #2). Runs next to GA4 during the parallel period.
//
// - Off unless VITE_POSTHOG_KEY is set at build time. The native app (#4) also needs
//   VITE_POSTHOG_NATIVE_ENABLED=1, which stays off until the App Store privacy declaration is
//   published: without it the app loads nothing and sends nothing.
// - The SDK (slim, no external scripts) is a lazy chunk loaded after the page load or the first
//   interaction, so it never competes with the LCP. Calls made earlier wait in a small queue.
// - Events go to the same-origin proxy /ingest (functions/ingest), so ad blockers that block
//   *.posthog.com do not drop them and no third-party host is added to the CSP. The app's WebView
//   (capacitor://localhost) has no /ingest of its own and posts to the absolute NATIVE_INGEST_HOST.
// - Fail-open: a blocked chunk, a missing key or an SDK exception never reaches the game.
// - Error tracking ($exception) and session replay are separate switches, both off by default
//   (VITE_POSTHOG_ERROR_TRACKING, VITE_POSTHOG_SESSION_REPLAY). Their code is another lazy chunk
//   that only loads when one of them is on.

import type { CaptureResult, PostHog, PostHogConfig } from 'posthog-js/dist/module.slim.no-external'
import { CLIENT_BUILD_ID } from './clientBuild'
import { getLang } from './i18n'
import { isNativeApp, isNativeExperience, isNativeStorePreview, nativePlatform } from './native'
import {
  ANALYTICS_OPT_OUT_KEY,
  analyticsEnv,
  basePosthogConfig,
  initPosthogClient,
  posthogEnvValue,
  posthogKey,
  posthogLocaleFor,
  posthogSampleRate,
  resetPosthogCommonForTests,
  sampleBucket,
  storageGet,
  storageSet,
  storedAnalyticsOptOut,
  webSiteHost,
  type PosthogEnvName,
} from './posthogCommon'
import { sanitizeCapture, sanitizeReplayHref, type PosthogProperties } from './posthogEvents'

export { ANALYTICS_OPT_OUT_KEY, posthogKey, posthogSampleRate }

const IDENTITY_SYNC_KEY = '38-0:analytics:posthog-identity:v1'
const QUEUE_LIMIT = 100
const LOAD_FALLBACK_DELAY_MS = 3000
// The proxy the iOS app posts to. functions/ingest answers CORS for the WebView origins.
export const NATIVE_INGEST_HOST = 'https://38zero.com.br/ingest'
// How long loadPosthog waits for the native version (App.getInfo + the OTA bundle id) before
// sending with the web build id instead.
const NATIVE_VERSION_TIMEOUT_MS = 3000

type QueuedCall =
  // `handed` runs when the SDK took the event (it then sends it, at the latest when the page goes
  // away). An event still waiting here when the page goes away is lost, and `handed` never runs.
  // `beacon` sends the event at once with sendBeacon instead of the SDK's batch: an event captured
  // on pagehide, after the SDK already sent its batch for the page that goes away.
  | { kind: 'capture'; event: string; properties: PosthogProperties; handed?: () => void; beacon?: boolean }
  | { kind: 'exception'; error: unknown; properties: PosthogProperties }
  | { kind: 'identity'; id: string | null; set?: PosthogProperties; setOnce?: PosthogProperties }

type ExtensionClasses = NonNullable<PostHogConfig['__extensionClasses']>
export type PosthogFeatures = { errorTracking: boolean; sessionReplay: boolean }

type State = 'idle' | 'scheduled' | 'loading' | 'ready' | 'disabled'

let state: State = 'idle'
let client: PostHog | null = null
let queue: QueuedCall[] = []
let identifiedId: string | null = null
let memoryOptOut = false
let nativeVersion: string | null = null
let nativeVersionSource: Promise<string | null> | null = null
// Hooks of the remote flags (src/remoteFlags.ts), which imports this module and not the other way
// round: properties added to every event, and the id the SDK sends them with.
let extraProperties: (() => PosthogProperties) | null = null
let distinctIdListener: ((id: string | null) => void) | null = null
// The id a new device asked for its flags with, before the SDK loaded (src/remoteFlags.ts). The SDK
// starts with it when it kept no id of its own, so the flags and the events are one person.
let bootstrapIdProvider: (() => string | null) | null = null

function envFlag(name: PosthogEnvName): boolean {
  return /^(1|true|on)$/i.test(posthogEnvValue(name))
}

// The iOS app (#4). Off unless the build sets VITE_POSTHOG_NATIVE_ENABLED=1, and that may only
// happen after the App Privacy answers in APP_STORE_REVIEW.md are published in App Store Connect. Only
// the real iOS app: the web screenshot build (VITE_NATIVE_SCREENSHOT_PLATFORM) and Android (not in
// the Play Data Safety form yet) stay off with the flag on.
export function posthogNativeEnabled(): boolean {
  return envFlag('VITE_POSTHOG_NATIVE_ENABLED') && isNativeApp() && !isNativeStorePreview() && nativePlatform() === 'ios'
}

export function posthogConfigured(): boolean {
  if (!posthogKey()) return false
  return isNativeExperience() ? posthogNativeEnabled() : true
}

// The app has screens, not pages: PostHog's mobile event, with the same screen rule as the web.
export function posthogScreenEvent(): '$screen' | '$pageview' {
  return isNativeApp() ? '$screen' : '$pageview'
}

// The app's version for app_version: MARKETING_VERSION + the OTA bundle id (src/nativeAnalytics.ts).
// Resolved before the SDK loads; events queued earlier get it when they are sent.
export function setNativeAppVersionSource(source: Promise<string | null>): void {
  nativeVersionSource = source.catch(() => null)
}

async function resolveNativeVersion(): Promise<void> {
  if (!nativeVersionSource || nativeVersion) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), NATIVE_VERSION_TIMEOUT_MS) })
  try {
    const version = await Promise.race([nativeVersionSource, timeout])
    if (typeof version === 'string' && version) nativeVersion = version
  } catch {
    // The web build id stays as app_version.
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

// Both off unless the build sets them to 1. Turning either on needs the privacy review of #2
// (and the policy text) first; see ANALYTICS.md.
export function posthogFeatures(): PosthogFeatures {
  return {
    errorTracking: envFlag('VITE_POSTHOG_ERROR_TRACKING'),
    sessionReplay: envFlag('VITE_POSTHOG_SESSION_REPLAY'),
  }
}

// Fraction of sessions recorded when replay is on (issue #2: about 2%). The project's event
// triggers (offer viewed, account modal, checkout, $exception) are set in PostHog.
export function posthogReplaySampleRate(): number {
  const raw = posthogEnvValue('VITE_POSTHOG_REPLAY_SAMPLE_RATE')
  const rate = raw ? Number(raw) : NaN
  return Number.isFinite(rate) && rate > 0 && rate <= 1 ? rate : 0.02
}

// Replay privacy: every input and every text node is masked (nicks, team names and chat lines are
// all over the UI), element attributes too (except the layout allowlist below), and these areas are not recorded at all: chat, DMs,
// profile settings and checkout. `ph-no-capture` works on any other element.
export const REPLAY_BLOCK_SELECTOR = [
  '.ph-no-capture',
  '.multiplayer-chat', // room and lobby chat
  '.chat-panel', // friends chat (DMs)
  '.friends-dock-dm',
  '.profile-dm',
  '.account-profile', // nick, e-mail and profile settings in the account modal
  '.woovi-pix', // PIX checkout (QR code and payer data)
  '.multiplayer-gift-checkout',
].join(', ')

// Replay attribute masking: every element attribute is masked (same '*' run as the SDK's
// maskAllElementAttributes) except this allowlist, which the player needs to rebuild the layout.
// maskAllElementAttributes itself can't be used: it also masks class, style, data-theme and the
// stylesheets rrweb inlines (_cssText), so the replay showed an unstyled page.
// Checked against the app before listing (keep it that way when adding one):
// - class / style: built from literals and enums (tiers, themes, presence, club shapes, % widths,
//   club colors); no nick, room code or id goes into either. A style with url(...) is masked anyway.
// - _cssText: rrweb's copy of our own stylesheets (link rel=stylesheet / style), static CSS.
// - type, role, open, hidden and the aria state attributes: fixed enums / booleans.
// - rel: link types (stylesheet, modulepreload, icon, noopener noreferrer...). rrweb only inlines a
//   <link> added after the full snapshot (the CSS of a lazy route) when rel reads 'stylesheet'
//   after masking, so masking it left every route but the first one unstyled in the player.
// - colspan / rowspan: cell spans (numbers); masked, the empty-state rows of the admin tables
//   squeezed into the first column.
// - data-*: only the ones our CSS selects on, all enums (theme, ranking column, series zone and
//   movement, size, tone, captcha state, the move of an app shell transition). Any other data-*
//   (data-id, data-player-id...) stays masked.
// - rr_* geometry the recorder adds to blocked areas (chat, checkout) so they keep their size;
//   rr_dataURL (pixels) and rr_src (iframe URL) stay masked.
// - SVG geometry and paint (icons, crests, charts): drawing coordinates and colors.
// Masked on purpose: value, href, src, srcset, alt, title, placeholder, aria-label and every other
// aria text (nicks, team names), and id — some carry record ids (mpl-room-<room id>,
// <list>-<club id>), so only the static ids our CSS selects on (#club-*) are kept.
export const REPLAY_KEPT_ATTRIBUTES: ReadonlySet<string> = new Set([
  'class',
  'style',
  '_csstext',
  'type',
  'role',
  'rel',
  'colspan',
  'rowspan',
  'open',
  'hidden',
  'aria-hidden',
  'aria-pressed',
  'aria-expanded',
  'aria-selected',
  'aria-checked',
  'aria-disabled',
  'aria-invalid',
  'aria-current',
  'data-theme',
  'data-col',
  'data-zone',
  'data-movement',
  'data-series',
  'data-size',
  'data-tone',
  'data-state',
  'data-shell-transition',
  'rr_width',
  'rr_height',
  'rr_left',
  'rr_top',
  'rr_position',
  'rr_transform',
  'rr_display',
  'rr_scrollleft',
  'rr_scrolltop',
  'rr_mediastate',
  'rr_open_mode',
  'viewbox',
  'preserveaspectratio',
  'xmlns',
  'd',
  'points',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'width',
  'height',
  'transform',
  'fill',
  'fill-rule',
  'clip-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'opacity',
  'offset',
  'stop-color',
  'stop-opacity',
  'clip-path',
])

// Static ids our CSS selects on (#club-identity, #club-crest...). Any other id is masked.
// `root` is the mount node: the grid of the desktop shell hangs on it (AppShell.css).
export const REPLAY_KEPT_IDS: ReadonlySet<string> = new Set([
  'root',
  'club-identity',
  'club-medal',
  'club-crest',
  'club-kit',
  'club-stadium',
  'club-theme',
])

export function maskReplayAttribute(name: string, value: string): string {
  if (!value) return value
  const key = name.toLowerCase()
  const keep = key === 'id'
    ? REPLAY_KEPT_IDS.has(value)
    : REPLAY_KEPT_ATTRIBUTES.has(key) && !(key === 'style' && /url\s*\(/i.test(value))
  return keep ? value : '*'.repeat(value.length)
}

// The visitor's choice on the privacy page ("Não enviar estatísticas de uso"). It also stops GA4.
export function analyticsOptedOut(): boolean {
  return memoryOptOut || storedAnalyticsOptOut()
}

export function setAnalyticsOptOut(optOut: boolean): void {
  memoryOptOut = optOut
  storageSet(ANALYTICS_OPT_OUT_KEY, optOut ? '1' : null)
  if (!optOut) {
    // Takes effect on the next page load (the SDK stays off for the rest of this one).
    return
  }
  queue = []
  try {
    client?.opt_out_capturing()
  } catch {
    // The stored flag already stops the next page load.
  }
  state = 'disabled'
  notifyDistinctId(null)
}

// Signed-in users always send, so funnels that need an account stay complete.
export function deviceInSample(): boolean {
  const rate = posthogSampleRate()
  return rate >= 1 || identifiedId !== null || sampleBucket() < rate
}

function siteHost(): string {
  return isNativeExperience() ? 'app' : webSiteHost()
}

// The WebView serves the bundle from localhost; a production build of the app is prod.
function posthogEnv(): 'prod' | 'dev' {
  const env = analyticsEnv()
  return env === 'dev' && isNativeApp() && !import.meta.env.DEV ? 'prod' : env
}

export function appVersion(): string {
  if (nativeVersion && isNativeApp()) return nativeVersion
  const sha = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : ''
  return sha ? `${CLIENT_BUILD_ID}+${sha}` : CLIENT_BUILD_ID
}

function posthogLocale(): string {
  return posthogLocaleFor(getLang())
}

// Super properties on every event. Added per event (not only via register) because reset() on
// sign-out clears registered properties.
export function posthogSuperProperties(): PosthogProperties {
  const rate = posthogSampleRate()
  const properties: PosthogProperties = {
    app: '38zero',
    platform: nativePlatform(),
    app_version: appVersion(),
    locale: posthogLocale(),
    env: posthogEnv(),
    site_host: siteHost(),
  }
  if (rate < 1 && identifiedId === null) properties.sample_rate = rate
  try {
    if (extraProperties) Object.assign(properties, extraProperties())
  } catch {
    // The event goes out without them.
  }
  return properties
}

// Properties a feature adds to every event (the `$feature/<key>` of the remote flags).
export function setPosthogExtraProperties(provider: (() => PosthogProperties) | null): void {
  extraProperties = provider
}

// The id of a new device for its first SDK start (the remote flags made it, see above).
export function setPosthogBootstrapId(provider: (() => string | null) | null): void {
  bootstrapIdProvider = provider
}

// The id the SDK kept on this device (persistence 'localStorage', under the SDK's own key), or null
// before its first start.
export function posthogStoredDistinctId(): string | null {
  try {
    const key = posthogKey()
    const raw = key ? storageGet(`ph_${key}_posthog`) : null
    const stored: unknown = raw ? JSON.parse(raw) : null
    const id = stored && typeof stored === 'object' ? (stored as Record<string, unknown>).distinct_id : null
    return typeof id === 'string' && id ? id : null
  } catch {
    return null
  }
}

// The SDK overwrites a kept id with a bootstrap one, so a bootstrap goes only to a device whose SDK
// kept nothing yet.
function bootstrapDistinctId(): string | null {
  try {
    if (posthogStoredDistinctId()) return null
    const id = bootstrapIdProvider?.()
    return typeof id === 'string' && id ? id : null
  } catch {
    return null
  }
}

// Tells the listener the id the SDK sends events with: when the SDK is ready, after each sign-in
// or sign-out, and null when the visitor opts out of usage statistics.
export function onPosthogDistinctId(listener: ((id: string | null) => void) | null): void {
  distinctIdListener = listener
  if (state === 'ready' && client) notifyDistinctId(client)
}

function notifyDistinctId(ph: PostHog | null): void {
  try {
    if (!distinctIdListener) return
    const id = ph ? ph.get_distinct_id() : null
    distinctIdListener(typeof id === 'string' && id ? id : null)
  } catch {
    // Fail-open.
  }
}

// Where the SDK posts: the same-origin proxy on the site, the absolute one in the app's WebView.
export function posthogApiHost(): string {
  return posthogEnvValue('VITE_POSTHOG_HOST') || (isNativeApp() ? NATIVE_INGEST_HOST : '/ingest')
}

export function beforeSend(capture: CaptureResult | null): CaptureResult | null {
  try {
    if (!capture || analyticsOptedOut() || !deviceInSample()) return null
    return sanitizeCapture(capture)
  } catch {
    return null
  }
}

type ReplayRequestMask = NonNullable<NonNullable<PostHogConfig['session_recording']>['maskCapturedNetworkRequestFn']>

// The recorder calls maskCapturedNetworkRequestFn for two things: every request of the
// rrweb/network@1 plugin (prepareRequest always sets method, initiatorType and entryType, even
// when undefined) and the page URL (the Meta event href, $url_changed and $pageview), passed as
// a bare { name }. A null for the page URL makes the recorder drop the Meta event and skip
// $url_changed / $pageview, so only that one gets through, sanitized; any request is dropped.
export const maskReplayRequest: ReplayRequestMask = (request) => {
  const keys = Object.keys(request)
  if (keys.length !== 1 || keys[0] !== 'name' || typeof request.name !== 'string') return null
  return { ...request, name: sanitizeReplayHref(request.name) }
}

// The site-wide config (posthogCommon) plus what only the SPA has: the app's absolute proxy, and
// the error tracking / replay switches. Explicit events only: pageviews come from trackScreen(),
// which knows the SPA screen.
function posthogConfig(features: PosthogFeatures, extensions?: ExtensionClasses): Partial<PostHogConfig> {
  const replay = features.sessionReplay && !!extensions?.sessionRecording
  return {
    ...basePosthogConfig(beforeSend),
    // No global error handlers from the SDK (capture_exceptions stays false in the base): app_error
    // (analytics.ts) already hooks window errors and sends them through captureException when error
    // tracking is on.
    api_host: posthogApiHost(),
    disable_session_recording: !replay,
    // Replay reads the project's switch, sampling and triggers from the remote config. The SDK's
    // feature flags stay off either way (the slim bundle has no flags extension): the flags of the
    // app are read by src/remoteFlags.ts, with one request of its own.
    advanced_disable_flags: !replay,
    advanced_disable_feature_flags: true,
    // Pinned on the client so a switch in the PostHog project can't turn them on without review:
    // console lines leave unmasked (before_send drops them anyway), canvas frames are pixels, and
    // network capture records the full URL of every navigation and request, query included
    // (invite links, the OAuth ?code= callback, Supabase filters). The SDK ORs the project's
    // networkPayloadCapture (recordHeaders / recordBody) with ours, so recordHeaders/recordBody
    // false alone don't stop the rrweb/network@1 plugin; maskReplayRequest drops every request
    // instead (the initial navigation entry falls back to the SDK's URL-less timing), and
    // before_send drops the plugin events anyway.
    enable_recording_console_log: false,
    session_recording: {
      captureCanvas: { recordCanvas: false },
      maskAllInputs: true,
      maskTextSelector: '*',
      // false (not left undefined) so a project setting can't switch maskAllElementAttributes on:
      // the SDK then drops maskAttributeFn and the replay loses its styling again.
      maskAllElementAttributes: false,
      maskAttributeFn: maskReplayAttribute,
      blockClass: 'ph-no-capture',
      blockSelector: REPLAY_BLOCK_SELECTOR,
      recordHeaders: false,
      recordBody: false,
      maskCapturedNetworkRequestFn: maskReplayRequest,
      recordCrossOriginIframes: false,
      sampleRate: posthogReplaySampleRate(),
    },
    ...(extensions ? { __extensionClasses: extensions } : {}),
  }
}

// The extension classes for the switches that are on. rrweb (posthog-recorder) registers itself
// on window, because external script loading is disabled.
async function importExtensions(features: PosthogFeatures): Promise<ExtensionClasses | undefined> {
  if (!features.errorTracking && !features.sessionReplay) return undefined
  const bundles = await import('posthog-js/dist/extension-bundles')
  const classes: ExtensionClasses = {}
  if (features.errorTracking) classes.exceptions = bundles.ErrorTrackingExtensions.exceptions
  if (features.sessionReplay) {
    await import('posthog-js/dist/posthog-recorder')
    classes.sessionRecording = bundles.SessionReplayExtensions.sessionRecording
  }
  return classes
}

function syncIdentity(ph: PostHog, call: Extract<QueuedCall, { kind: 'identity' }>): void {
  if (call.id) {
    // Same id and same properties as the last sync: nothing to send (avoids a $set per page load).
    const signature = JSON.stringify([call.id, call.set ?? null])
    if (ph.get_distinct_id() === call.id && storageGet(IDENTITY_SYNC_KEY) === signature) return
    // Still identified as another account (switch without a visible sign-out): start a new
    // anonymous id first, so this account does not inherit the other one's events.
    if (ph.get_property('$user_state') === 'identified' && ph.get_distinct_id() !== call.id) ph.reset()
    ph.identify(call.id, call.set, call.setOnce)
    storageSet(IDENTITY_SYNC_KEY, signature)
    return
  }
  // Signed out (or a guest on a device that was signed in last time): new anonymous id.
  if (ph.get_property('$user_state') === 'identified') {
    ph.reset()
    storageSet(IDENTITY_SYNC_KEY, null)
  }
}

function run(ph: PostHog, call: QueuedCall): void {
  try {
    // app_version again at send time: in the app, events queued before the native version was
    // known carry the web build id.
    if (call.kind === 'capture') {
      const properties = { ...call.properties, app_version: appVersion() }
      if (call.beacon) ph.capture(call.event, properties, { transport: 'sendBeacon' })
      else ph.capture(call.event, properties)
      call.handed?.()
    } else if (call.kind === 'exception') ph.captureException(call.error, { ...call.properties, app_version: appVersion() })
    else {
      syncIdentity(ph, call)
      notifyDistinctId(ph)
    }
  } catch {
    // One failed call must not stop the rest of the queue.
  }
}

function enqueue(call: QueuedCall): void {
  if (state === 'disabled') return
  if (state === 'ready' && client) {
    run(client, call)
    return
  }
  if (call.kind === 'identity') {
    // Only the latest identity matters, but its position keeps events before it anonymous.
    queue = queue.filter((item) => item.kind !== 'identity')
  }
  if (queue.length >= QUEUE_LIMIT) queue.shift()
  queue.push(call)
}

// `handed` is for an event that must not be lost with the page (the exposure of a remote flag):
// it runs once the SDK has the event, which may be seconds later (the SDK loads late), or never.
// `beacon` is for an event captured while the page goes away (pagehide): the SDK sends it at once
// with sendBeacon. Its own pagehide handler may already have sent the batch, and a queued event
// would be lost with the page. Before the SDK loaded it is lost anyway, like any queued event.
export function capturePosthog(
  event: string,
  properties: PosthogProperties = {},
  handed?: () => void,
  options?: { beacon?: boolean },
): void {
  try {
    if (!posthogConfigured() || analyticsOptedOut()) return
    enqueue({
      kind: 'capture',
      event,
      properties: { ...properties, ...posthogSuperProperties() },
      ...(handed ? { handed } : {}),
      ...(options?.beacon ? { beacon: true } : {}),
    })
  } catch {
    // Fail-open.
  }
}

// app_error → $exception, with the stack trace the SDK extracts from the error. A no-op while
// VITE_POSTHOG_ERROR_TRACKING is off. Message and stack go through before_send like any event.
export function capturePosthogException(error: unknown, properties: PosthogProperties = {}): void {
  try {
    if (!posthogConfigured() || analyticsOptedOut() || !posthogFeatures().errorTracking) return
    const value = error ?? (typeof properties.error_type === 'string' ? properties.error_type : 'unknown_error')
    enqueue({ kind: 'exception', error: value, properties: { ...properties, ...posthogSuperProperties() } })
  } catch {
    // Fail-open.
  }
}

export function setPosthogIdentity(id: string | null, set?: PosthogProperties, setOnce?: PosthogProperties): void {
  try {
    identifiedId = id
    if (!posthogConfigured() || analyticsOptedOut()) return
    enqueue({ kind: 'identity', id, set, setOnce })
  } catch {
    // Fail-open.
  }
}

export async function loadPosthog(
  importer: () => Promise<{ default: PostHog }> = () => import('posthog-js/dist/module.slim.no-external'),
  extensionsImporter: (features: PosthogFeatures) => Promise<ExtensionClasses | undefined> = importExtensions,
): Promise<void> {
  if (state === 'loading' || state === 'ready' || state === 'disabled') return
  if (!posthogConfigured() || analyticsOptedOut()) {
    state = 'disabled'
    queue = []
    return
  }
  state = 'loading'
  try {
    await resolveNativeVersion()
    const ph = (await importer()).default
    const features = posthogFeatures()
    let extensions: ExtensionClasses | undefined
    try {
      extensions = await extensionsImporter(features)
    } catch {
      // Replay / error tracking chunk blocked: plain analytics still works.
      extensions = undefined
    }
    const config = posthogConfig(features, extensions)
    const bootstrapId = bootstrapDistinctId()
    if (bootstrapId) config.bootstrap = { distinctID: bootstrapId }
    initPosthogClient(ph, config)
    client = ph
    state = 'ready'
    // A guest on a device that was signed in last time: reset before the queued events, so the
    // first pageview is not attributed to the previous account.
    const pending = queue
    queue = []
    const guestIdentity = pending.find((call) => call.kind === 'identity' && call.id === null)
    if (guestIdentity) run(ph, guestIdentity)
    for (const call of pending) if (call !== guestIdentity) run(ph, call)
    notifyDistinctId(ph)
  } catch {
    state = 'disabled'
    client = null
    queue = []
  }
}

// Same deferral as GA4: first interaction, or a short delay after the load event.
export function installPosthog(): void {
  try {
    if (state !== 'idle') return
    if (typeof window === 'undefined' || !posthogConfigured() || analyticsOptedOut()) {
      state = 'disabled'
      return
    }
    state = 'scheduled'
    const interactionEvents = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const
    let timer: number | undefined
    const start = () => {
      window.removeEventListener('load', onLoad)
      for (const event of interactionEvents) window.removeEventListener(event, start)
      if (timer !== undefined) window.clearTimeout(timer)
      state = 'idle'
      void loadPosthog()
    }
    function onLoad() {
      timer = window.setTimeout(start, LOAD_FALLBACK_DELAY_MS)
    }
    if (document.readyState === 'complete') onLoad()
    else window.addEventListener('load', onLoad, { once: true })
    for (const event of interactionEvents) {
      window.addEventListener(event, start, { once: true, passive: event !== 'keydown' })
    }
  } catch {
    state = 'disabled'
  }
}

// Test helper.
export function resetPosthogForTests(): void {
  state = 'idle'
  client = null
  queue = []
  identifiedId = null
  resetPosthogCommonForTests()
  memoryOptOut = false
  nativeVersion = null
  nativeVersionSource = null
  extraProperties = null
  distinctIdListener = null
  bootstrapIdProvider = null
}

export function posthogQueueForTests(): readonly QueuedCall[] {
  return queue
}
