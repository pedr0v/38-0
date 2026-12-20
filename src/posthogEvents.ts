// Pure helpers for the PostHog side of analytics: the GA → PostHog event adapter and the privacy
// filter applied in before_send. No SDK import here, so the rules are cheap to test.
//
// The plan lives in issue #2. In short: GA4 keeps receiving the 73 event names exactly as before
// while both tools run in parallel; PostHog receives the smaller set of ~35 client events (merged
// or cut to stay inside the free 1M events/month).

import type { AnalyticsEventName } from './analytics'

export type PosthogProperties = Record<string, unknown>
export type PosthogEvent = { event: string; properties: PosthogProperties }

// Events GA4 never received. They go to PostHog only (trackPosthogEvent in analytics.ts), so the
// GA4 payload stays exactly the same during the parallel period.
export type PosthogOnlyEventName =
  // The annual plan offered to a monthly member (src/annualSwitchOffer.ts): the card was shown, its
  // button or "Agora não" was clicked, and an annual card purchase followed a click. `surface`, `rail`.
  | 'annual_switch_offer_viewed' | 'annual_switch_offer_clicked' | 'annual_switch_offer_dismissed'
  | 'annual_switch_offer_accepted'
  | 'league_created' | 'league_joined'
  | 'friend_request_sent' | 'friendship_accepted'
  // Apple / Google sign-in, confirmed when the OAuth redirect comes back with a session.
  | 'oauth_completed'
  // The iOS app (#4): cold start, or back to the foreground after 30 min (src/nativeAnalytics.ts).
  | 'app_opened'
  // The PIX checkout (Woovi): a bank code reached the screen, the code was copied, and a field of
  // the PIX Automático form showed a problem. All carry `plan`.
  | 'pix_qr_generated' | 'pix_code_copied' | 'pix_form_field_error'
  // The 7-day free trial once a checkout started it (src/memberTrialStatus.ts): started or refused
  // on the way back, cancelled, and the in-game notice before the first charge. A trial is not a
  // payment, so none of them is a GA4 conversion.
  | 'trial_started' | 'trial_refused' | 'trial_canceled' | 'trial_reminder_viewed' | 'trial_reminder_clicked'
  // PIX Automático offered to a one-off PIX payer (src/pixAutoRenewal.ts): the offer was shown, it
  // was accepted, and the bank approved a mandate whose first charge waits for the paid period's end.
  | 'pix_auto_offer_viewed' | 'pix_auto_offer_clicked' | 'pix_auto_authorized'
  // The app asked the store for the native review sheet (src/reviewPrompt.ts).
  | 'review_prompt_requested'
  // A click on a sign-in button of the account drawer: Google, Apple or "Enviar código".
  | 'auth_method_clicked'
  // Back on the site from a hosted checkout (Asaas, Stripe), with the time spent on its page.
  | 'checkout_returned' | 'match_3d_fallback'
  // The app shell and the first open (src/shellEvents.ts): a step of the first-open flow, a change
  // of tab, a sheet that opened, and the first room a device created within a day of its first open.
  | 'onboarding_step' | 'tab_switch' | 'sheet_open' | 'first_room_created_d0'
  // A seat left a multiplayer room between its start and its end (src/multiplayerRoomLeft.ts), with
  // the phase of the room and the way out (`exit`): per room and seat, at most one that kept the
  // seat and one that gave it up.
  | 'multiplayer_room_left'

export type AdapterEventName = AnalyticsEventName | PosthogOnlyEventName

type Rule =
  | { kind: 'same' }
  | { kind: 'drop' }
  | { kind: 'rename'; to: string; add?: PosthogProperties }
  | { kind: 'custom'; map: (properties: PosthogProperties) => PosthogEvent | null }

const same: Rule = { kind: 'same' }
const drop: Rule = { kind: 'drop' }
const rename = (to: string, add?: PosthogProperties): Rule => ({ kind: 'rename', to, add })
const custom = (map: (properties: PosthogProperties) => PosthogEvent | null): Rule => ({ kind: 'custom', map })

const APP_STORE_HOSTS: Record<string, 'app_store' | 'google_play'> = {
  'apps.apple.com': 'app_store',
  'itunes.apple.com': 'app_store',
  'play.google.com': 'google_play',
}

// Every GA event name needs a rule (the Record type enforces it), so a new trackEvent name cannot
// silently skip the PostHog decision.
const RULES: Record<AdapterEventName, Rule> = {
  // Monetization
  // The second-attempt offer of the Daily Challenge is an A/B test (`daily_retry_offer_v2`,
  // src/memberOffer.ts). On a device PostHog put in an arm, these events carry `retry_offer_variant`
  // (`control` / `v2`) and `exposure_n` (how many times the offer opened by itself on this device,
  // the opening on screen included):
  // - the view of that offer, the plan picked in it and its plan clicks, whatever opened it
  //   (`surface` or `offer_surface` = `daily_retry`, `daily_retry_auto`, `daily_retry_click`,
  //   `daily_retry_home`);
  // - the two clicks of the final paper that open it (`surface` = `daily_retry`, `daily_retry_click`).
  // The click on the second-attempt call of the Home (`surface` = `daily_retry_home`) carries
  // neither: that call is the same in both arms, and the flag is read only where the arms differ.
  // The view that follows that click carries both, and the click has `$feature/daily_retry_offer_v2`
  // like every event of a device PostHog answered about. Neither field is a GA4 dimension: read them
  // in PostHog.
  membership_offer_viewed: same,
  patron_card_viewed: same, // the Patrono card of the plans page, once it is on screen
  membership_plan_selected: same,
  membership_cta_clicked: same,
  membership_faq_opened: drop, // declared, never fired
  checkout_started: custom((p) => ({ event: 'checkout_started', properties: { product: 'membership', ...p } })),
  membership_purchased: custom((p) => ({ event: 'membership_purchased', properties: { product: 'membership', ...p } })),
  // Gifts: the generic checkout_started / membership_purchased already fire with product=gift
  // (billing.ts), so the gift_* events would double count them.
  gift_started: drop,
  gift_paid: drop,
  patron_gift_sent: same, // the Patrono monthly gift: free, no checkout event covers it
  subscription_page_viewed: drop, // the subscription $pageview covers it
  subscription_downgrade_scheduled: rename('subscription_changed', { action: 'downgrade_scheduled' }),
  subscription_downgrade_cancelled: rename('subscription_changed', { action: 'downgrade_cancelled' }),
  support_clicked: same,
  ad_slot_visible: drop, // one per impression; AdSense reports cover it
  ad_slot_outcome: drop,

  // Foundation signals that PostHog or Cloudflare already measure
  landing_arrived: drop, // the first $pageview of the session carries the campaign
  screen_engagement: drop, // PostHog session duration
  experiment_exposed: drop, // $feature_flag_called once experiments exist
  outbound_clicked: custom((p) => {
    const store = typeof p.link_domain === 'string' ? APP_STORE_HOSTS[p.link_domain] : undefined
    if (!store) return null
    const rest = { ...p }
    delete rest.link_domain
    delete rest.link_type
    return { event: 'app_download_clicked', properties: { surface: 'link', ...rest, store } }
  }),
  // $exception through posthog.captureException (stack trace included) when error tracking is on;
  // capturePosthogException drops it while VITE_POSTHOG_ERROR_TRACKING is off.
  app_error: custom((p) => ({
    event: '$exception',
    properties: { error_type: p.error_type, error_source: p.error_source, fatal: p.fatal === true },
  })),
  navigation_timing: drop, // Cloudflare Web Analytics
  web_vital: drop,
  language_changed: drop, // `locale` is on every event
  theme_changed: drop,

  // Core game
  game_start_clicked: drop, // merged into draft_started (surface)
  draft_started: same,
  draft_pick: drop, // 11 to 22 per draft
  draft_completed: same,
  season_started: drop, // fires with draft_completed
  match_played: custom((p) => (p.round === 1 ? { event: 'match_played', properties: p } : null)), // the aha: 1st match only
  // Skipping straight to the end (or simulating the 1st stage) before the first match also plays
  // the first match: count it as the aha so the funnel does not lose those players.
  fast_forward_used: custom((p) => (p.round === 1
    ? { event: 'match_played', properties: { ...p, fast_forward: true } }
    : null)),
  season_completed: same,
  midseason_draft_opened: drop,
  midseason_draft_pick: drop,
  midseason_draft_completed: rename('signing_window_completed', { kind: 'midseason' }),
  worldcup_callup_opened: drop,
  worldcup_callup_preview_seen: drop,
  worldcup_callup_completed: rename('signing_window_completed', { kind: 'worldcup_callup' }),
  worldcup_callup_declined: rename('signing_window_completed', { kind: 'worldcup_callup', declined: true, signings: 0 }),
  new_draft_clicked: drop,
  // The practice run of the Patrono (free draft). Never merged into the campaign funnel.
  practice_started: same,
  practice_completed: same,

  // Sharing: one event per share action. share_primary_clicked always fires next to the native or
  // copy event of the same tap, so it is dropped to avoid a double count.
  share_copy_clicked: rename('result_shared'),
  share_whatsapp_clicked: rename('result_shared'),
  share_x_clicked: rename('result_shared'),
  share_native_clicked: rename('result_shared'),
  share_image_saved: rename('result_shared'),
  share_primary_clicked: drop,
  share_link_created: same,
  share_link_opened: drop, // friend_challenge_opened (link_type=short) or multiplayer_invite_opened

  // Daily Challenge and deep-link funnels are flags on the core events
  daily_challenge: drop,
  daily_started: drop,
  daily_completed: drop,
  daily_archive_started: same, // the use of a Patrono perk: one per archive run
  // The Daily rematch with a friend, a Patrono perk: one per rematch sent, started and finished.
  daily_rematch_sent: same,
  daily_rematch_started: same,
  daily_rematch_finished: same,
  daily_streak_shield_used: same, // a Patrono perk at work: at most one per account and week
  challenge_link_opened: drop,
  challenge_started: drop,
  challenge_completed: drop,
  friend_challenge_opened: same,
  friend_challenge_accepted: same,
  friend_challenge_completed: drop, // season_completed with friend_challenge=true

  // Multiplayer
  spectate_started: custom((p) => {
    const { surface, ...rest } = p
    return {
      event: 'multiplayer_join_completed',
      properties: { ...rest, join_source: surface, participant_role: 'spectator' },
    }
  }),
  multiplayer_room_created: same,
  multiplayer_invite_shared: same,
  profile_lock_tapped: same, // a locked option of the profile customizer: tier, lock_section
  multiplayer_invite_opened: same,
  multiplayer_join_completed: same,
  multiplayer_room_started: same,
  multiplayer_room_completed: same,
  multiplayer_room_left: same,

  // Account
  account_modal_viewed: same,
  auth_code_requested: drop, // auth_code_sent
  auth_code_sent: same,
  auth_code_failed: rename('auth_failed', { method: 'email_code' }),
  auth_completed: same,
  auth_failed: same,
  account_signed_out: same,
  account_deleted: same,
  discord_link_started: drop,
  discord_link_completed: rename('discord_linked'),

  // PostHog only (no GA4 counterpart)
  annual_switch_offer_viewed: same,
  annual_switch_offer_clicked: same,
  annual_switch_offer_dismissed: same,
  annual_switch_offer_accepted: same,
  league_created: same,
  league_joined: same,
  friend_request_sent: same,
  friendship_accepted: same,
  pix_qr_generated: same,
  pix_code_copied: same,
  pix_form_field_error: same,
  trial_started: same,
  trial_refused: same,
  trial_canceled: same,
  trial_reminder_viewed: same,
  trial_reminder_clicked: same,
  pix_auto_offer_viewed: same,
  pix_auto_offer_clicked: same,
  pix_auto_authorized: same,
  oauth_completed: rename('auth_completed'),
  app_opened: same,
  review_prompt_requested: same,
  auth_method_clicked: same,
  checkout_returned: same,
  match_3d_fallback: same,
  onboarding_step: same,
  tab_switch: same,
  sheet_open: same,
  first_room_created_d0: same,
}

export function posthogRule(name: AdapterEventName): Rule['kind'] | undefined {
  return RULES[name]?.kind
}

// GA name + the final payload (GA params plus any PostHog-only params) → PostHog event, or null
// when the event is not sent to PostHog.
export function toPosthogEvent(name: AdapterEventName, properties: PosthogProperties): PosthogEvent | null {
  const rule = RULES[name]
  if (!rule) return null
  const clean = { ...properties }
  delete clean.debug_mode
  if (rule.kind === 'drop') return null
  if (rule.kind === 'same') return { event: name, properties: clean }
  if (rule.kind === 'rename') return { event: rule.to, properties: { ...clean, ...rule.add } }
  return rule.map(clean)
}

// ---------------------------------------------------------------------------------------------
// Privacy filter (before_send)
// ---------------------------------------------------------------------------------------------

const OWN_HOSTS = /(^|\.)(38zero\.com\.br|38nil\.fun|8nil\.fun)$|^localhost$|^127\.0\.0\.1$/
const URL_PARAM_ALLOWLIST = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'source_page', 'campaign_id', 'content_id', 'entry_type', 'play', 'lang', 'via',
])
const SAFE_PARAM_VALUE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
// Non-URL values the SDK writes into URL properties: `$direct` is posthog-js's "no referrer"
// marker ($referrer, $session_entry_referrer, $initial_referrer). Parsed as a relative URL it
// would become "/$direct" and split direct traffic away from PostHog's built-in channel logic.
const URL_SENTINELS = new Set(['$direct'])
const URL_PROPERTY = /(^|[_$])(url|href|referrer|pathname)$/i
// No quotes in the match: inside $elements_chain an address sits between attr__x="...", and
// eating the closing quote would corrupt the chain.
const EMAIL = /[^\s@/?#&="]+@[^\s@/?#&="]+\.[a-z]{2,}/gi
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
// Ids the SDK generates (UUIDv7) or needs untouched.
const SYSTEM_KEYS = new Set([
  'distinct_id', 'token', 'uuid', '$device_id', '$session_id', '$window_id', '$anon_distinct_id',
  '$user_id', '$insert_id', '$current_url_hash', '$pageview_id', '$prev_pageview_id',
])
// Property names that must never reach PostHog, whatever their value.
const BLOCKED_KEYS = new Set([
  'email', 'e_mail', 'nick', 'nickname', 'display_name', 'user_name', 'username', 'name', 'phone',
  'room_code', 'room_id', 'player_id', 'user_id', 'raw_user_id', 'access_token', 'refresh_token',
  'email_ref', 'payment_id', 'checkout_id', 'team_name', 'club_name', 'message', 'chat',
  // Another player's public key and a league invite key (friends and leagues events).
  'user_key', 'friend_user_key', 'league_key', 'league_name',
])
// Properties posthog-js derives before before_send, so the URL allowlist never sees them: the ad
// click ids it copies from the landing URL (its PERSONAL_DATA_CAMPAIGN_PARAMS list, plus the
// li_fat_id cookie) and ph_keyword, the search term it reads from a search engine referrer
// (q= / p=). Each one also comes as $session_entry_<key> and, in $set_once, $initial_<key>.
const CLICK_ID_KEYS = [
  'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'twclid', 'li_fat_id', 'igshid',
  'ttclid', 'rdt_cid', 'epik', 'qclid', 'sccid', 'oppref', 'bfcid', 'irclid', '_kx',
]
const SDK_DERIVED_BLOCKED_KEYS = new Set([...CLICK_ID_KEYS, 'ph_keyword'])
const SDK_KEY_PREFIX = /^\$(session_entry_|initial_)?/

function isBlockedKey(key: string): boolean {
  const lower = key.toLowerCase()
  return BLOCKED_KEYS.has(lower) || SDK_DERIVED_BLOCKED_KEYS.has(lower.replace(SDK_KEY_PREFIX, ''))
}

// Public paths that carry a room code, a challenge id, a league invite key, a user key or a
// profile slug. Any other long hex or id-like segment is masked too, as a safety net.
function maskPath(pathname: string): string {
  return pathname
    .replace(/^\/multi\/user\/[^/]+/i, '/multi/user/:slug')
    .replace(/^\/multi\/(?!user(\/|$))[^/]+/i, '/multi/:code')
    .replace(/^\/s\/[^/]+/i, '/s/:code')
    .replace(/^\/d\/[^/]+/i, '/d/:id')
    .replace(/^\/liga\/[^/]+/i, '/liga/:key')
    .replace(/^\/u\/[^/]+/i, '/u/:key')
    .split('/')
    .map((segment) => (/^[0-9a-f]{16,}$/i.test(segment) || /^(?=.*\d)[A-Za-z0-9_-]{20,}$/.test(segment) ? ':id' : segment))
    .join('/')
}

// Keeps our own URLs with only the allow-listed attribution parameters (safe slugs), masks room
// codes and challenge ids in the path, and drops every hash (Supabase puts auth tokens there).
// Third-party URLs (a referrer) keep only their origin.
export function sanitizeUrl(value: string): string {
  if (URL_SENTINELS.has(value)) return value
  try {
    const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
    const url = new URL(value, 'https://38zero.com.br')
    // capacitor://localhost is the iOS app's WebView, our own origin like https://localhost on Android.
    if (!/^https?:$/.test(url.protocol) && !(url.protocol === 'capacitor:' && url.hostname === 'localhost')) return ''
    if (absolute && !OWN_HOSTS.test(url.hostname)) return url.origin
    url.hash = ''
    url.username = ''
    url.password = ''
    url.pathname = maskPath(url.pathname)
    for (const key of [...url.searchParams.keys()]) {
      const keep = URL_PARAM_ALLOWLIST.has(key) && url.searchParams.getAll(key).every((v) => SAFE_PARAM_VALUE.test(v))
      if (!keep) url.searchParams.delete(key)
    }
    return absolute ? url.toString() : `${url.pathname}${url.search}`
  } catch {
    return ''
  }
}

// Page URL for the replay recorder (Meta href, $url_changed, $pageview). sanitizeUrl answers ''
// for any scheme other than http(s), and the recorder drops a Meta event with an empty href, so
// a page in the native app (capacitor://localhost/...) keeps its masked path, relative.
export function sanitizeReplayHref(value: string): string {
  const clean = sanitizeUrl(value)
  if (clean) return clean
  try {
    const url = new URL(value, 'https://38zero.com.br')
    return url.pathname.startsWith('/') ? sanitizeUrl(`${url.pathname}${url.search}`) || '/' : '/'
  } catch {
    return '/'
  }
}

// URLs inside free text (an error message, a stack line): each one goes through sanitizeUrl.
// Relative links to the routes that carry a code (/multi, /s, /d, /liga, /u) do too, and any
// auth or invite parameter left over (a fragment pasted alone) is redacted.
const URL_IN_TEXT = /https?:\/\/[^\s"'<>()[\]{}`]+/gi
const OWN_PATH_IN_TEXT = /(?<![\w/.:-])\/(?:multi|s|d|liga|u)\/[^\s"'<>()[\]{}`]+/gi
const SECRET_PARAM_IN_TEXT = /\b(access_token|refresh_token|provider_token|provider_refresh_token|token|code|invite|key)=[^\s&#"'<>()]+/gi

export function scrubText(value: string): string {
  return value
    .replace(URL_IN_TEXT, (url) => sanitizeUrl(url) || '[url]')
    .replace(OWN_PATH_IN_TEXT, (path) => sanitizeUrl(path) || '[url]')
    .replace(SECRET_PARAM_IN_TEXT, '$1=[redacted]')
    .replace(EMAIL, '[email]')
    .replace(UUID, '[uuid]')
    .replace(JWT, '[token]')
}

// Autocapture (static pages only) also sends the clicked elements as one string, e.g.
// a.cta:attr__href="/?play=x&fbclid=..."href="..."text="Jogar". The links inside it go through the
// same URL allowlist as $current_url.
const CHAIN_HREF = /(attr__href|href)="((?:\\.|[^"\\])*)"/g

export function sanitizeElementsChain(chain: string): string {
  return scrubText(chain.replace(CHAIN_HREF, (_match, name: string, href: string) => (
    `${name}="${sanitizeUrl(href.replace(/\\"/g, '"')).replace(/"/g, '%22')}"`
  )))
}

// Nested objects past this depth are dropped, never sent raw.
const MAX_DEPTH = 3

function sanitizeValue(key: string, value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    if (key === '$elements_chain') return sanitizeElementsChain(value)
    if (URL_PROPERTY.test(key)) return sanitizeUrl(value)
    return scrubText(value)
  }
  if (value && typeof value === 'object') {
    if (depth >= MAX_DEPTH) return undefined
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeValue(key, item, depth + 1)).filter((item) => item !== undefined)
    }
    return sanitizeProperties(value as PosthogProperties, depth + 1)
  }
  return value
}

export function sanitizeProperties(properties: PosthogProperties, depth = 0): PosthogProperties {
  const clean: PosthogProperties = {}
  for (const key of Object.keys(properties)) {
    if (isBlockedKey(key)) continue
    const value = properties[key]
    // SDK ids (UUIDv7) look like UUIDs on purpose; leave them alone. Every other property, SDK
    // ones included ($current_url, $initial_utm_content, $session_entry_url...), is sanitized.
    if (SYSTEM_KEYS.has(key)) {
      clean[key] = value
      continue
    }
    const sanitized = sanitizeValue(key, value, depth)
    if (sanitized !== undefined) clean[key] = sanitized
  }
  return clean
}

// $exception: the stack frames sit too deep for the generic walk, so they are rebuilt here.
// filename/abs_path can carry the document URL (inline scripts), with a room code or the OAuth
// hash; they go through sanitizeUrl. Only the newest frames are kept.
const MAX_EXCEPTIONS = 5
const MAX_FRAMES = 30
const FRAME_URL_KEYS = new Set(['filename', 'abs_path'])

function sanitizeFrameUrl(value: string): string {
  return /^(https?:)?\/\//i.test(value) || value.startsWith('/') ? sanitizeUrl(value) : scrubText(value)
}

function sanitizeFrame(frame: unknown): PosthogProperties | undefined {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return undefined
  const clean: PosthogProperties = {}
  for (const [key, value] of Object.entries(frame as PosthogProperties)) {
    if (typeof value === 'string') clean[key] = FRAME_URL_KEYS.has(key) ? sanitizeFrameUrl(value) : scrubText(value)
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) clean[key] = value
    else if (Array.isArray(value)) clean[key] = value.filter((line) => typeof line === 'string').map((line) => scrubText(line as string))
  }
  return clean
}

function sanitizeException(entry: unknown): PosthogProperties | undefined {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined
  const { stacktrace, ...rest } = entry as PosthogProperties
  const clean = sanitizeProperties(rest, 1)
  if (stacktrace && typeof stacktrace === 'object' && !Array.isArray(stacktrace)) {
    const { frames, ...meta } = stacktrace as PosthogProperties
    const cleanStack: PosthogProperties = sanitizeProperties(meta, 2)
    if (Array.isArray(frames)) {
      cleanStack.frames = frames.slice(-MAX_FRAMES).map(sanitizeFrame).filter((frame) => frame !== undefined)
    }
    clean.stacktrace = cleanStack
  }
  return clean
}

function sanitizeExceptionList(list: unknown): unknown[] {
  if (!Array.isArray(list)) return []
  return list.slice(0, MAX_EXCEPTIONS).map(sanitizeException).filter((entry) => entry !== undefined)
}

// $snapshot (session replay): the rrweb events are passed through untouched. The SDK gzips full
// snapshots and mutations into latin1 strings before before_send runs, so any regex replacement
// would corrupt them; masking there is rrweb's job (maskAllInputs, maskTextSelector '*',
// maskAttributeFn with the layout allowlist, blockSelector). Only page URLs are sanitized:
// data.href of meta events (type 4), and data.href / data.payload.href of custom events (type 5,
// any tag: the recorder logs $url_changed on every SPA navigation with origin+pathname+search,
// plus $pageview and $json_ld).
// Neither type is compressed, so rewriting them is safe; full snapshots and mutations (types 2, 3)
// are left alone. Plugin events (type 6) are dropped for console (rrweb/console: raw console
// arguments, never masked) and network (rrweb/network: the full URL of every navigation and
// request, query included). The client pins both off; any that still show up are dropped here.
const RRWEB_META = 4
const RRWEB_CUSTOM = 5
const RRWEB_PLUGIN = 6
const DROPPED_PLUGINS = /^rrweb\/(console|network)@/

function sanitizeSnapshotData(data: unknown): unknown {
  if (!Array.isArray(data)) return data
  const events: unknown[] = data
  return events
    .filter((event) => {
      const plugin = event as { type?: unknown; data?: { plugin?: unknown } } | null
      return !(plugin && plugin.type === RRWEB_PLUGIN && typeof plugin.data?.plugin === 'string' && DROPPED_PLUGINS.test(plugin.data.plugin))
    })
    .map((event) => {
      const rrweb = event as { type?: unknown; data?: unknown } | null
      if (!rrweb || (rrweb.type !== RRWEB_META && rrweb.type !== RRWEB_CUSTOM)) return event
      if (!rrweb.data || typeof rrweb.data !== 'object') return event
      let data = sanitizeHref(rrweb.data as Record<string, unknown>)
      if (rrweb.type === RRWEB_CUSTOM && data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)) {
        const payload = sanitizeHref(data.payload as Record<string, unknown>)
        if (payload !== data.payload) data = { ...data, payload }
      }
      return data === rrweb.data ? event : { ...rrweb, data }
    })
}

function sanitizeHref(object: Record<string, unknown>): Record<string, unknown> {
  return typeof object.href === 'string' ? { ...object, href: sanitizeUrl(object.href) } : object
}

function sanitizeEventProperties(event: string | undefined, properties: PosthogProperties): PosthogProperties {
  if (event === '$snapshot' && '$snapshot_data' in properties) {
    const { $snapshot_data: snapshotData, ...rest } = properties
    return { ...sanitizeProperties(rest), $snapshot_data: sanitizeSnapshotData(snapshotData) }
  }
  if (Array.isArray(properties.$exception_list)) {
    const { $exception_list: exceptionList, ...rest } = properties
    return { ...sanitizeProperties(rest), $exception_list: sanitizeExceptionList(exceptionList) }
  }
  return sanitizeProperties(properties)
}

type CaptureLike = {
  event?: string
  properties?: PosthogProperties
  $set?: PosthogProperties
  $set_once?: PosthogProperties
}

export function sanitizeCapture<T extends CaptureLike>(capture: T): T {
  const next = { ...capture }
  if (next.properties) next.properties = sanitizeEventProperties(next.event, next.properties)
  if (next.$set) next.$set = sanitizeProperties(next.$set)
  if (next.$set_once) next.$set_once = sanitizeProperties(next.$set_once)
  return next
}
