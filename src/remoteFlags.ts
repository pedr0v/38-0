// Remote flags of the mobile rework: PostHog feature flags, read without the SDK.
//
// - A flag is off until PostHog answers that it is on for this device, except the app and site
//   shells. Each shell is on within its own surface when there is no answer
//   (no key, slow or blocked request, or opt-out). `false`, `control`, and a complete answer that
//   omits the flag still turn it off.
// - The request is one small POST to the same proxy as the events (/ingest/flags/). The slim SDK
//   has no flags extension and loads late; the shell of the app has to know its flags before the
//   first screen, so the last answer is kept in localStorage and read synchronously at boot.
// - A value does not change under the player: the first read of a flag in a page load pins it. A
//   newer answer is stored and used by the next page load.
// - The cut by platform is made in PostHog, on the properties of the request (`platform`, `layout`,
//   `locale`, `env`, `site_host`). The registered surface is the hard limit of the client: a flag never turns
//   on outside its surface, whatever the project answers.
// - Identity: the request carries the id this device sends to PostHog with its events. A new device
//   makes that id at its first boot (the SDK then starts with it, see setPosthogBootstrapId), so its
//   first request goes out at once and can reach its first screen. A build that sends no events (the Android app) sends
//   no id: its request is evaluated as NO_ID_DISTINCT_ID and carries `platform_no_id` in place of
//   `platform`, so a condition on `platform` never matches it. See ANALYTICS.md, "Remote flags".
// - A visitor who opted out of usage statistics asks nothing and keeps no answer: every flag is
//   off, except the default-on shells.
// - PostHog bills each request: a device asks at most once in REMOTE_FLAGS_REFRESH_AFTER_MS,
//   whatever happens in between (a reload, another tab, a sign-in), unless the flag epoch moved.
// - The flag epoch (GET /v1/client-flags on mp-api, workers/mp-api/src/clientFlags.ts) is a number
//   the team moves after changing a flag in PostHog (`npm run flags:bump`). A device reads it at
//   boot, when the page comes back to the front and every REMOTE_FLAGS_EPOCH_POLL_MS while it is in
//   front: the same epoch asks PostHog nothing; a new one asks once, at once. Its `off` list turns a
//   flag off on the device without asking PostHog (the kill switch). A flag that turns off this way,
//   or in a new answer, leaves its pin at the next safe point of navigation
//   (releaseRemoteFlagPins) when its registry entry allows it; the rest wait for the next page load.
// - The exposure of a flag ($feature_flag_called) is owed until the SDK has it: a page that goes
//   away before its SDK loaded leaves it on the device, and the next page load sends it, once.
// - A device that never read an epoch does not know the kill list: until its first epoch read
//   ends, or for at most FIRST_EPOCH_HOLD_MS after that read starts (FIRST_EPOCH_LOAD_WAIT_MS when
//   the site's load event never comes), its events carry no `$feature/<key>` and the exposures of
//   the flags it reads wait. The screens read their values at once all the same.
// - Fail-open: nothing here throws into the app.

import {
  analyticsOptedOut,
  capturePosthog,
  onPosthogDistinctId,
  posthogApiHost,
  posthogConfigured,
  posthogKey,
  posthogStoredDistinctId,
  posthogSuperProperties,
  setPosthogBootstrapId,
  setPosthogExtraProperties,
} from './posthog'
import { mpApiOrigin } from './mpApiOrigin'
import { isNativeExperience } from './native'
import { storageGet, storageSet } from './posthogCommon'
import type { PosthogProperties } from './posthogEvents'
import { flagRegistry, REMOTE_FLAG_KEYS, type RemoteFlagKey } from './flags/registry'

export { REMOTE_FLAG_KEYS, type RemoteFlagKey }
export type RemoteFlagValue = boolean | string

// v2 (24/11): a new key makes every device ask once now, so a flag turned on in PostHog reaches
// the players who asked less than REMOTE_FLAGS_REFRESH_AFTER_MS ago (the shells on the site).
// v3 (07/12): the same, for career_mode and match_3d. The v2 answer left behind is removed.
// Since the flag epoch, moving it (`npm run flags:bump`) does the same without a new key.
const STALE_CACHE_KEYS = ['38-0:flags:v2'] as const
export const REMOTE_FLAGS_CACHE_KEY = '38-0:flags:v3'
// The PostHog id of this device, copied here when the SDK is ready so the next boot can ask for
// its flags before the SDK loads. Removed when the visitor opts out of usage statistics.
export const REMOTE_FLAGS_ID_KEY = '38-0:flags:id:v1'
// QA and development: {"app_shell": true} turns a flag on for this device only, inside its surface.
export const REMOTE_FLAGS_OVERRIDE_KEY = '38-0:flags:override:v1'
// The exposures this device still owes PostHog: {"onboarding_v1": "test"}. A flag enters when its
// exposure is asked for and leaves when the SDK has the event. The SDK loads late (the first
// interaction, or seconds after the load), so a page that reloads or closes before that leaves its
// exposures here, and the next page load sends them. Removed when the visitor opts out.
export const REMOTE_FLAGS_EXPOSURE_KEY = '38-0:flags:exposure:v1'
// The last flag epoch this device read: {"v": 1, "epoch": 7, "off": ["match_3d"], "at": <ms>}.
// Shared by the tabs of the device. Removed when the visitor opts out.
export const REMOTE_FLAGS_EPOCH_KEY = '38-0:flags:epoch:v1'
export const NO_ID_DISTINCT_ID = 'no-id'

// A new answer is asked for at boot and when the page comes back to the front, at most this often
// per device: the time of the last request is kept with the answer, so a reload, a second tab or a
// new id does not ask again before it.
export const REMOTE_FLAGS_REFRESH_AFTER_MS = 12 * 60 * 60_000
// A request that got no answer is tried again by a later page load, after this long. The page
// load that sent it does not try again.
export const REMOTE_FLAGS_RETRY_AFTER_MS = 60 * 60_000
// The epoch read by any tab of this device is reused this long.
export const REMOTE_FLAGS_EPOCH_FRESH_MS = 60_000
// While the page is in front, the epoch is read again this often.
export const REMOTE_FLAGS_EPOCH_POLL_MS = 3 * 60_000
export const REMOTE_FLAGS_EPOCH_PATH = '/v1/client-flags'
// The longest a device with no epoch holds `$feature/<key>` and its exposures for its first epoch
// read: the hold fails open after it.
export const FIRST_EPOCH_HOLD_MS = 3000
// The site starts that read at the load event, which can come late: until then the hold lasts at
// most this long, and FIRST_EPOCH_HOLD_MS starts over when the read starts.
export const FIRST_EPOCH_LOAD_WAIT_MS = 10_000
const REQUEST_TIMEOUT_MS = 5000
const CAREER_BOOT_WAIT_MS = 3000
const PHONE_QUERY = '(max-width: 640px)'
const DESKTOP_QUERY = '(min-width: 1024px)'

type Snapshot = Partial<Record<RemoteFlagKey, RemoteFlagValue>>
type Edge = { epoch: number; off: ReadonlySet<RemoteFlagKey>; at: number }

let loaded = false
let exposuresResent = false
let current: Snapshot = {}
// Flags the kill list wrote `false` over, with no answer of PostHog behind it. A flag that leaves the
// list stays here, with no value, until an answer asked under the epoch that released it arrives:
// until then the device is in no arm of the flag, so it sends no exposure and no `$feature/<key>`.
let forced = new Set<RemoteFlagKey>()
let overrides: Snapshot = {}
// When PostHog last answered, and when this device last asked (both kept in the cache).
let cachedAt = 0
// Only a fresh Career decision can start its cache lifetime.
let careerAt = 0
let askedAt = 0
// The flag epoch of the last request (null: asked before the device knew one).
let askedEpoch: number | null = null
// This page load sent the request of `askedAt`.
let askedHere = false
let inFlight: Promise<void> | null = null
// The last flag epoch this device read (null: none yet, or the route could not be read).
let edge: Edge | null = null
let epochInFlight: Promise<void> | null = null
let epochTriedAt = 0
let epochTimer: ReturnType<typeof setInterval> | undefined
let settled = false
let installed = false
// No epoch known when this page load installed: what PostHog hears about the flags waits for the
// first epoch read (see holdForFirstEpoch).
let holding = false
let holdTimer: ReturnType<typeof setTimeout> | undefined
// The exposures read while holding, sent when the hold ends unless the epoch killed the flag.
const heldExposures = new Map<RemoteFlagKey, RemoteFlagValue>()
const pinned = new Map<RemoteFlagKey, RemoteFlagValue | undefined>()
// Flags pinned while the kill list (or the wait for an answer after it) held them out: their pinned
// `false` is no answer of PostHog, so it stays out of `$feature/<key>` until the pin leaves.
const heldOut = new Set<RemoteFlagKey>()
// The flags this page load already told PostHog about (or had nothing to tell about).
const exposed = new Set<RemoteFlagKey>()
// The exposures an earlier page load owed, sent again by this one: a read of the same value in
// this page load is that same exposure, not a second one.
const resent = new Map<RemoteFlagKey, RemoteFlagValue>()
const settleWaiters: (() => void)[] = []
// Whether the app is at a safe point of navigation now (setRemoteFlagSafePoint).
let safePoint: (() => boolean) | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function surfaceAllows(key: RemoteFlagKey): boolean {
  const surface = flagRegistry[key].surface
  if (surface === 'any') return true
  return isNativeExperience() ? surface === 'app' : surface === 'web'
}

// Known keys, valid values, and only inside the surface of each flag.
function cleanSnapshot(raw: unknown): Snapshot {
  const clean: Snapshot = {}
  if (!isRecord(raw)) return clean
  for (const key of REMOTE_FLAG_KEYS) {
    const value = raw[key]
    if (validFlagValue(value) && surfaceAllows(key)) clean[key] = value
  }
  return clean
}

function validFlagValue(value: unknown): value is RemoteFlagValue {
  return typeof value === 'boolean' || (typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value))
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function timeOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

// The kept answer, when it is at least as new as what this page has: its own at boot, and the
// one another tab of this device got since.
function readCache(): void {
  const cache = parseJson(storageGet(REMOTE_FLAGS_CACHE_KEY))
  if (!isRecord(cache) || cache.v !== 1) return
  const at = timeOf(cache.at)
  const asked = Math.max(timeOf(cache.asked), at)
  if (asked < askedAt) return
  if (asked > askedAt) askedHere = false
  current = cleanSnapshot(cache.flags)
  forced = offList(cache.forced) as Set<RemoteFlagKey>
  cachedAt = at
  careerAt = timeOf(cache.careerAt)
  askedAt = asked
  askedEpoch = epochOf(cache.epoch)
  killOff()
  adoptEdge()
}

function writeCache(): void {
  storageSet(REMOTE_FLAGS_CACHE_KEY, JSON.stringify({
    v: 1, at: cachedAt, careerAt, asked: askedAt, flags: current, ...(forced.size > 0 ? { forced: [...forced] } : {}), ...(askedEpoch === null ? {} : { epoch: askedEpoch }),
  }))
}

function epochOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

// The kill list of the epoch, in the answer this device keeps: the inline boot script of
// index.html reads that answer, so the next page load starts with the flag off too.
function killOff(): boolean {
  let changed = false
  for (const key of edge?.off ?? []) {
    if (current[key] === false && !forced.has(key)) continue
    if (current[key] !== false) changed = true
    current[key] = false
    forced.add(key)
  }
  // Out of the list: the `false` written for it is not an answer, so it goes until one arrives.
  for (const key of forced) {
    if (killed(key) || !(key in current)) continue
    delete current[key]
    changed = true
  }
  return changed
}

function killed(key: RemoteFlagKey): boolean {
  return edge?.off.has(key) === true
}

// A device that asked before it knew an epoch takes the first one it reads as the epoch of that
// answer: the epoch tells about changes made after it, not before.
function adoptEdge(): boolean {
  if (!edge || askedEpoch !== null || askedAt <= 0) return false
  askedEpoch = edge.epoch
  return true
}

// The epoch the tabs of this device share, when it is at least as new as this page's.
function readEdge(): void {
  const kept = parseJson(storageGet(REMOTE_FLAGS_EPOCH_KEY))
  if (!isRecord(kept) || kept.v !== 1) return
  const epoch = epochOf(kept.epoch)
  const at = timeOf(kept.at)
  if (epoch === null || at < (edge?.at ?? 0)) return
  edge = { epoch, off: offList(kept.off), at }
}

function offList(raw: unknown): Set<RemoteFlagKey> {
  const keys = new Set<RemoteFlagKey>()
  if (!Array.isArray(raw)) return keys
  for (const key of REMOTE_FLAG_KEYS) if (raw.includes(key)) keys.add(key)
  return keys
}

// Every flag back to off, and nothing kept: the visitor opted out of usage statistics.
function forget(): void {
  current = {}
  forced = new Set()
  cachedAt = 0
  careerAt = 0
  askedAt = 0
  askedEpoch = null
  askedHere = false
  edge = null
  storageSet(REMOTE_FLAGS_CACHE_KEY, null)
  storageSet(REMOTE_FLAGS_ID_KEY, null)
  storageSet(REMOTE_FLAGS_EXPOSURE_KEY, null)
  storageSet(REMOTE_FLAGS_EPOCH_KEY, null)
}

function owedExposures(): Snapshot {
  const kept = parseJson(storageGet(REMOTE_FLAGS_EXPOSURE_KEY))
  return isRecord(kept) && kept.v === 1 ? cleanSnapshot(kept.flags) : {}
}

function keepOwedExposures(owed: Snapshot): void {
  storageSet(REMOTE_FLAGS_EXPOSURE_KEY, Object.keys(owed).length > 0 ? JSON.stringify({ v: 1, flags: owed }) : null)
}

// While holding for the first epoch the exposure is only owed on the device (a page that goes away
// keeps it), and goes out when the hold ends.
function exposeOrHold(key: RemoteFlagKey, value: RemoteFlagValue): void {
  if (!holding) {
    sendExposure(key, value)
    return
  }
  if (!posthogConfigured() || analyticsOptedOut()) return
  keepOwedExposures({ ...owedExposures(), [key]: value })
  heldExposures.set(key, value)
}

// What is owed of a flag goes, unless another value of it was asked for since.
function dropOwedExposure(key: RemoteFlagKey, value: RemoteFlagValue): void {
  const owed = owedExposures()
  if (owed[key] !== value) return
  keepOwedExposures(Object.fromEntries(Object.entries(owed).filter(([name]) => name !== key)))
}

// The exposure event of a flag ($feature_flag_called). It is owed until the SDK has it: from then
// on the SDK sends it, at the latest when the page goes away (its own pagehide beacon). A build
// that sends no events owes nothing.
function sendExposure(key: RemoteFlagKey, value: RemoteFlagValue): void {
  if (!posthogConfigured() || analyticsOptedOut()) return
  keepOwedExposures({ ...owedExposures(), [key]: value })
  // Read again when the SDK has it: another exposure may have been asked for, or paid, since.
  capturePosthog('$feature_flag_called', { $feature_flag: key, $feature_flag_response: value }, () => dropOwedExposure(key, value))
}

// What an earlier page load owed (it reloaded or closed before its SDK loaded) goes out now, with
// the value that page load read, whoever the device is by now: a visitor counted when the first-open
// flow started is not a candidate of it any more, and would never be counted.
function resendOwedExposures(): void {
  try {
    if (!posthogConfigured()) {
      storageSet(REMOTE_FLAGS_EXPOSURE_KEY, null)
      return
    }
    const owed = owedExposures()
    for (const key of REMOTE_FLAG_KEYS) {
      const value = owed[key]
      if (value === undefined) continue
      resent.set(key, value)
      exposeOrHold(key, value)
    }
  } catch {
    // Fail-open: the flags are read all the same.
  }
}

function load(beforeEntry = false): void {
  if (!loaded) {
    loaded = true
    for (const key of STALE_CACHE_KEYS) storageSet(key, null)
    if (analyticsOptedOut()) forget()
    else {
      readEdge()
      readCache()
    }
    overrides = cleanSnapshot(parseJson(storageGet(REMOTE_FLAGS_OVERRIDE_KEY)))
  }
  if (!beforeEntry && !exposuresResent) {
    exposuresResent = true
    resendOwedExposures()
  }
}

function cachedCareerValue(): RemoteFlagValue | undefined {
  const age = Date.now() - careerAt
  return careerAt > 0 && age >= 0 && age < REMOTE_FLAGS_REFRESH_AFTER_MS ? current.career_mode : undefined
}

function valueOf(key: RemoteFlagKey, beforeEntry = false): RemoteFlagValue | undefined {
  // The Play graph stays off even if the boot request writes a positive answer for the next load.
  if (key === 'career_mode' && typeof __CAREER_PLAY_REFERENCE__ !== 'undefined' && __CAREER_PLAY_REFERENCE__) {
    return undefined
  }
  load(beforeEntry)
  if (pinned.has(key)) return pinned.get(key)
  return freshValueOf(key)
}

// The value of a flag now, whatever this page load pinned.
function freshValueOf(key: RemoteFlagKey): RemoteFlagValue | undefined {
  if (key === 'match_3d' && analyticsOptedOut()) return undefined
  if (key === 'career_mode') {
    if (analyticsOptedOut()) return undefined
    // The inline shell captured this before the first paint. Use the same value after the
    // entry loads, even if another tab or a refresh has since updated localStorage.
    const bootValue = typeof document === 'undefined' ? null : document.documentElement.getAttribute('data-career-boot-flag')
    if (bootValue !== null) {
      const value = parseJson(bootValue)
      return validFlagValue(value) ? value : undefined
    }
    if (key in overrides) return overrides[key]
    // Fallback for callers without index.html. An expired positive must not survive offline.
    return cachedCareerValue()
  }
  return key in overrides ? overrides[key] : current[key]
}

// The first read of a flag in a page load: the value stays until the next page load, and PostHog
// hears which value this device got ($feature_flag_called, the exposure event of its experiments),
// once per page load. A flag the project did not answer about (off for everyone, or not created)
// sends nothing. A read with `expose` off pins the value the same way and tells PostHog nothing.
// A page load that sent again what an earlier one owed (resendOwedExposures) already told PostHog
// this value: its own read adds no second event.
function read(key: RemoteFlagKey, expose = true, beforeEntry = false): RemoteFlagValue | undefined {
  const firstRead = !pinned.has(key)
  const value = valueOf(key, beforeEntry)
  if (firstRead) holdOutIfKilled(key)
  pinned.set(key, value)
  if (expose && !exposed.has(key)) {
    exposed.add(key)
    if (value !== undefined && !(key in overrides) && !killed(key) && !heldOut.has(key) && resent.get(key) !== value) exposeOrHold(key, value)
  }
  return value
}

function holdOutIfKilled(key: RemoteFlagKey): void {
  if (killed(key) || forced.has(key)) heldOut.add(key)
  else heldOut.delete(key)
}

// A device with no epoch, at install: it reads its first one now (the app) or after the load event
// (the site), and a PostHog answer may arrive before it. Until then nothing about the flags goes to
// PostHog, so a flag the kill list turns off is never reported with the value of that answer.
function holdForFirstEpoch(readsNow: boolean): void {
  if (edge || !posthogConfigured() || analyticsOptedOut() || typeof fetch !== 'function') return
  holding = true
  holdTimer = setTimeout(endFirstEpochHold, readsNow ? FIRST_EPOCH_HOLD_MS : FIRST_EPOCH_LOAD_WAIT_MS)
}

// The first epoch read ended (read, failed or timed out): a flag read while holding that the kill
// list turned off follows the rule of heldOut, and the exposures of the rest go out.
function endFirstEpochHold(): void {
  if (!holding) return
  holding = false
  if (holdTimer !== undefined) clearTimeout(holdTimer)
  holdTimer = undefined
  for (const key of pinned.keys()) if (killed(key) || forced.has(key)) heldOut.add(key)
  const owed = [...heldExposures]
  heldExposures.clear()
  for (const [key, value] of owed) {
    if (!killed(key) && !heldOut.has(key)) sendExposure(key, value)
    else dropOwedExposure(key, value)
  }
}

// On for the screen: an answer that says so, or, with no answer, the default of the flag (on for a
// default-on flag inside its surface, off for every other).
function isOn(key: RemoteFlagKey, value: RemoteFlagValue | undefined): boolean {
  if (value === undefined) return defaultOn(key)
  return value === true || (typeof value === 'string' && value !== 'control')
}

/**
 * True when the flag is on for this device. The `control` variant of an A/B test counts as off. A
 * default-on flag is on, inside its surface, while PostHog has not answered about it.
 */
export function remoteFlag(key: RemoteFlagKey): boolean {
  try {
    return isOn(key, read(key))
  } catch {
    return false
  }
}

/**
 * The same answer as remoteFlag (the default of a default-on flag included), with no
 * exposure event: for a device that is outside the experiment of the flag (it cannot get what the
 * experiment measures) and whose screen follows the flag all the same. The value is pinned like
 * any read; a remoteFlag of the same page load still sends the exposure.
 */
export function remoteFlagUnexposed(key: RemoteFlagKey): boolean {
  try {
    return isOn(key, read(key, false))
  } catch {
    return false
  }
}

/**
 * Whether a read of the flag now is final for this page load: this device has an answer (kept or
 * new), already read the flag, or asks nothing. While it is false, `remoteFlagsReady` is the wait.
 */
export function remoteFlagResolved(key: RemoteFlagKey): boolean {
  try {
    load()
    return settled || cachedAt > 0 || pinned.has(key) || key in overrides || !posthogKey() || analyticsOptedOut()
  } catch {
    return true
  }
}

function defaultOn(key: RemoteFlagKey): boolean {
  return flagRegistry[key].defaultOn && surfaceAllows(key)
}

/** The variant of a multivariate flag (`control`, `test`...), or null when the flag has none. */
export function remoteFlagVariant(key: RemoteFlagKey): string | null {
  try {
    const value = read(key)
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

// `$feature/<key>` on every PostHog event of a device the project answered about, false included,
// so a retention or funnel insight splits by flag without joining on the exposure event. A flag
// forced by the QA override or turned off by the epoch's kill list is left out, like its exposure
// event: the device is in no arm of the flag.
function flagEventProperties(): PosthogProperties {
  const properties: PosthogProperties = {}
  if (holding) return properties
  for (const key of REMOTE_FLAG_KEYS) {
    const value = valueOf(key)
    if (value !== undefined && !(key in overrides) && !killed(key) && !heldOut.has(key)) properties[`$feature/${key}`] = value
  }
  return properties
}

function matchesLayout(query: string): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches
  } catch {
    return false
  }
}

type FlagsRequest = { token: string; distinct_id: string; person_properties: Record<string, string> }

// A random id in the format of the SDK's own (UUID v7: the time in ms, then random bits).
function newEventsId(now = Date.now()): string | null {
  try {
    const random = globalThis.crypto
    if (!random || typeof random.getRandomValues !== 'function') return null
    const bytes = random.getRandomValues(new Uint8Array(16))
    let time = Math.max(0, Math.floor(now))
    for (let i = 5; i >= 0; i--) {
      bytes[i] = time % 256
      time = Math.floor(time / 256)
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x70
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  } catch {
    return null
  }
}

// The id is sent only by a build that sends events (PostHog on for this build and platform). A
// copy left by an earlier build does not outlive that. A device that has none yet takes the one
// its SDK kept, or, on its first boot, a new one that the SDK will start with: no request waits for
// the SDK.
function eventsId(): string | null {
  if (!posthogConfigured()) {
    storageSet(REMOTE_FLAGS_ID_KEY, null)
    return null
  }
  const kept = storageGet(REMOTE_FLAGS_ID_KEY)
  if (kept || analyticsOptedOut()) return kept
  const id = posthogStoredDistinctId() ?? newEventsId()
  if (id) storageSet(REMOTE_FLAGS_ID_KEY, id)
  return id
}

// A device that sends events asks with their id: one whose id could not be made (no crypto, or
// storage refused it) asks nothing until the SDK reports its own, so its one request carries it.
function awaitsEventsId(): boolean {
  return posthogConfigured() && !analyticsOptedOut() && !eventsId()
}

// Null when this device asks nothing: no project key, a visitor who opted out of usage statistics,
// a device still waiting for its id. A build that sends no events asks as NO_ID_DISTINCT_ID, with
// `platform_no_id` instead of `platform`.
export function remoteFlagsRequest(): FlagsRequest | null {
  const token = posthogKey()
  if (!token || analyticsOptedOut() || awaitsEventsId()) return null
  const base = posthogSuperProperties()
  const platform = String(base.platform)
  const id = eventsId()
  return {
    token,
    distinct_id: id || NO_ID_DISTINCT_ID,
    person_properties: {
      ...(id ? { platform } : { platform_no_id: platform }),
      layout: matchesLayout(PHONE_QUERY) ? 'phone' : 'desktop',
      locale: String(base.locale),
      env: String(base.env),
      site_host: String(base.site_host),
    },
  }
}

// /flags?v=2 answers { flags: { <key>: { enabled, variant, failed? } }, errorsWhileComputingFlags,
// quotaLimited? }. A flag that is not active in the project is absent. The last value of a flag
// stays when the answer does not really say: a flag marked `failed`, a flag missing from a partial
// answer (errorsWhileComputingFlags), and every flag when the project is over its flags quota
// (PostHog then answers with no flags at all, which must not read as "everything off"; it is
// still an answer, so the device waits the full REMOTE_FLAGS_REFRESH_AFTER_MS before asking again).
function applyAnswer(payload: unknown, now: number, sentEpoch: number | null = null): boolean {
  if (!isRecord(payload) || !isRecord(payload.flags) || analyticsOptedOut()) return false
  if (Array.isArray(payload.quotaLimited) && payload.quotaLimited.includes('feature_flags')) {
    cachedAt = now
    writeCache()
    return true
  }
  const values: Record<string, unknown> = {}
  let partial = payload.errorsWhileComputingFlags === true
  const absent: RemoteFlagKey[] = []
  for (const key of REMOTE_FLAG_KEYS) {
    const entry = payload.flags[key]
    if (entry === undefined) absent.push(key)
    if (!isRecord(entry) || typeof entry.enabled !== 'boolean') continue
    if (entry.failed === true) {
      partial = true
      continue
    }
    values[key] = entry.enabled && typeof entry.variant === 'string' && entry.variant ? entry.variant : entry.enabled
  }
  // A complete answer that leaves out a default-on flag says it is disabled (or deleted)
  // in the project: off, as it was before the flag defaulted to on, so disabling it stays a kill switch.
  if (!partial) for (const key of absent) if (flagRegistry[key].defaultOn) values[key] = false
  const answered = cleanSnapshot(values)
  current = partial ? { ...current, ...answered } : answered
  if (!partial || answered.career_mode !== undefined) careerAt = now
  cachedAt = now
  // Only an answer asked under the epoch that let a flag out of the list says what that flag is.
  if (sentEpoch !== null && (!edge || sentEpoch >= edge.epoch)) for (const key of [...forced]) if (!killed(key)) forced.delete(key)
  killOff()
  writeCache()
  return true
}

// Every epoch check and flags request ends here: a flag they turned off while the app already sits
// at a safe point leaves its pin now, since no navigation will come before the next match or room.
function settle(): void {
  settled = true
  for (const resolve of settleWaiters.splice(0)) resolve()
  releaseAtSafePoint()
}

function releaseAtSafePoint(): void {
  try {
    if (safePoint?.() === true) releaseRemoteFlagPins()
  } catch {
    // Fail-open: the pins stay until the next safe point.
  }
}

/**
 * The app tells whether it is at a safe point of navigation (no match, draft or room on screen).
 * A flag turned off while it is there leaves its pin at once (releaseRemoteFlagPins), so the next
 * match or room reads it off. Null when the app goes away.
 */
export function setRemoteFlagSafePoint(isSafe: (() => boolean) | null): void {
  safePoint = isSafe
}

async function request(body: FlagsRequest, sentEpoch: number | null): Promise<void> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : undefined
  try {
    const response = await fetch(`${posthogApiHost()}/flags/?v=2`, {
      method: 'POST',
      // text/plain keeps the request "simple": the app's WebView posts from another origin, and a
      // JSON content type would add a preflight round trip before the first screen.
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(body),
      credentials: 'omit',
      signal: controller?.signal,
    })
    if (response.ok) applyAnswer(await response.json(), Date.now(), sentEpoch)
  } catch {
    // Offline, blocked, proxy not deployed yet: the last answer (or off) stays.
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

// True when this device may ask now: at once when the flag epoch moved since its last request,
// REMOTE_FLAGS_REFRESH_AFTER_MS after its last request, or REMOTE_FLAGS_RETRY_AFTER_MS after one
// that got no answer and was sent by an earlier page load.
function due(now: number): boolean {
  if (askedAt <= 0) return true
  if (edge && askedEpoch !== null && edge.epoch !== askedEpoch) return true
  if (askedHere) return now - askedAt >= REMOTE_FLAGS_REFRESH_AFTER_MS
  // A time in the future is a clock that was wrong when it was kept.
  if (now < askedAt) return true
  return now - askedAt >= (cachedAt >= askedAt ? REMOTE_FLAGS_REFRESH_AFTER_MS : REMOTE_FLAGS_RETRY_AFTER_MS)
}

/**
 * Asks PostHog for the flags of this device, when it is time: at most one request per device in
 * REMOTE_FLAGS_REFRESH_AFTER_MS, and none for a visitor who opted out of usage statistics. Never
 * throws; the answer is for the next page load, or for a flag nobody read yet in this one.
 */
export function refreshRemoteFlags(): Promise<void> {
  return refreshFlags(false)
}

function refreshFlags(beforeEntry: boolean): Promise<void> {
  try {
    load(beforeEntry)
    if (inFlight) return inFlight
    readCache()
    const now = Date.now()
    const body = due(now) && typeof fetch === 'function' ? remoteFlagsRequest() : null
    if (!body) {
      settle()
      return Promise.resolve()
    }
    askedAt = now
    askedHere = true
    askedEpoch = edge?.epoch ?? askedEpoch
    writeCache()
    // The separate Play graph can only see an early request through the stored timestamp.
    // If storage refuses it, let the app entry own the request so the two graphs cannot both ask.
    if (beforeEntry) {
      const persisted = parseJson(storageGet(REMOTE_FLAGS_CACHE_KEY))
      if (!isRecord(persisted) || persisted.asked !== now) {
        askedAt = timeOf(isRecord(persisted) ? persisted.asked : null)
        askedHere = false
        settle()
        return Promise.resolve()
      }
    }
    const sentEpoch = askedEpoch
    inFlight = request(body, sentEpoch).finally(() => {
      inFlight = null
      // An epoch read while the request was out is covered by it: the request left after the
      // change that moved the epoch. A request that got no answer keeps its retry time all the same.
      // Not when a flag let out of the kill list still waits for its answer: this request left before
      // the epoch that released it was read, so the next one has to ask again.
      const waiting = [...forced].some(key => !killed(key))
      if (edge && askedEpoch !== edge.epoch && askedAt === now && !(waiting && (sentEpoch ?? -1) < edge.epoch)) {
        askedEpoch = edge.epoch
        writeCache()
      }
      settle()
    })
    return inFlight
  } catch {
    settle()
    return Promise.resolve()
  }
}

/**
 * Resolves when the first request of this page load answered (or was not needed), or after
 * `timeoutMs`. For a first screen that must not flip: wait for it, then read the flag. A new device
 * asks at its first boot too (the app at once, the site after its load event), with the id it made
 * for its events, so the first screen of a new install can follow a flag. A screen that reads a flag
 * before the answer (it did not wait, or the wait ran out) reads it as off, a default-on flag as
 * on, and keeps that value for the page load.
 */
export function remoteFlagsReady(timeoutMs = 1500): Promise<void> {
  if (settled) return Promise.resolve()
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    settleWaiters.push(finish)
  })
}

// The SDK is ready, the account changed, or the visitor opted out (null). A new id asks only when
// a request is due: the first one of a new device, which was waiting for it. After a sign-in or a
// sign-out the device keeps its answer until the next request, with the new id.
function onDistinctId(id: string | null): void {
  try {
    load()
    if (analyticsOptedOut()) {
      forget()
      settle()
      return
    }
    const next = id && posthogConfigured() ? id : null
    if (next === storageGet(REMOTE_FLAGS_ID_KEY)) return
    storageSet(REMOTE_FLAGS_ID_KEY, next)
    void refreshRemoteFlags()
  } catch {
    // Fail-open.
  }
}

/** Resolve the static web shell and Career graph after the same bounded wait. */
export async function resolvePendingCareerBoot() {
  void refreshFlags(true)
  await remoteFlagsReady(CAREER_BOOT_WAIT_MS)
  const career = analyticsOptedOut() ? undefined : overrides.career_mode ?? cachedCareerValue()
  // After a timeout, the mounted entry owns the first visible navigation.
  const shell = inFlight ? null : {
    phone: matchesLayout(PHONE_QUERY) && isOn('mobile_web_shell', valueOf('mobile_web_shell', true)),
    desktop: matchesLayout(DESKTOP_QUERY) && isOn('desktop_shell', valueOf('desktop_shell', true)),
  }
  return { career, shell }
}

/** Pin the first-paint decision before selecting a graph or mounting the app. */
export function selectCareerAtBoot(): boolean {
  try {
    return isOn('career_mode', read('career_mode', false, true))
  } catch {
    return false
  }
}

async function fetchEdge(): Promise<void> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : undefined
  try {
    // A plain GET with no credentials: no preflight from the app's WebView.
    const response = await fetch(`${mpApiOrigin()}${REMOTE_FLAGS_EPOCH_PATH}`, {
      credentials: 'omit', cache: 'no-store', signal: controller?.signal,
    })
    if (!response.ok) return
    const payload: unknown = await response.json()
    const epoch = isRecord(payload) ? epochOf(payload.epoch) : null
    if (!isRecord(payload) || epoch === null || analyticsOptedOut()) return
    edge = { epoch, off: offList(payload.off), at: Date.now() }
    storageSet(REMOTE_FLAGS_EPOCH_KEY, JSON.stringify({ v: 1, epoch, off: [...edge.off], at: edge.at }))
    // The kill list and the adopted epoch go into the kept answer too (readCache applies both).
    readCache()
    killOff()
    adoptEdge()
    if (askedAt > 0 || edge.off.size > 0) writeCache()
  } catch {
    // Offline, blocked, route not deployed yet: the last epoch (or none) stays.
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function recent(at: number, now: number): boolean {
  return at > 0 && at <= now && now - at < REMOTE_FLAGS_EPOCH_FRESH_MS
}

/**
 * Reads the flag epoch (at most once in REMOTE_FLAGS_EPOCH_FRESH_MS per device), then asks PostHog
 * when it is due: at once when the epoch moved since the last request, nothing when it did not.
 * Only a device that may ask PostHog reads the epoch. Never throws.
 */
export function checkFlagEpoch(): Promise<void> {
  try {
    load()
    if (epochInFlight) return epochInFlight
    if (!posthogKey() || analyticsOptedOut() || typeof fetch !== 'function') return Promise.resolve()
    const now = Date.now()
    readEdge()
    if (recent(edge?.at ?? 0, now) || recent(epochTriedAt, now)) return refreshFlags(false)
    epochTriedAt = now
    // The first epoch read gets the whole hold, whenever it starts.
    if (holding) {
      if (holdTimer !== undefined) clearTimeout(holdTimer)
      holdTimer = setTimeout(endFirstEpochHold, FIRST_EPOCH_HOLD_MS)
    }
    epochInFlight = fetchEdge()
      .then(() => {
        try {
          endFirstEpochHold()
        } catch {
          // Fail-open.
        }
        return refreshFlags(false)
      })
      .finally(() => { epochInFlight = null })
    return epochInFlight
  } catch {
    return Promise.resolve()
  }
}

/**
 * The safe point of navigation (no match, draft or room on screen): a flag this page load pinned on
 * that is off now (the epoch's kill list, or a newer answer) leaves its pin, when its registry entry
 * says `navigation`. The next read gets the new value. Returns the flags it let go.
 */
export function releaseRemoteFlagPins(): RemoteFlagKey[] {
  const released: RemoteFlagKey[] = []
  try {
    if (!loaded || analyticsOptedOut()) return released
    readEdge()
    readCache()
    for (const [key, value] of pinned) {
      if (flagRegistry[key].release !== 'navigation' || key in overrides) continue
      if (!isOn(key, value) || isOn(key, freshValueOf(key))) continue
      pinned.delete(key)
      heldOut.delete(key)
      exposed.delete(key)
      resent.delete(key)
      released.push(key)
    }
  } catch {
    // Fail-open: the pins stay until the next page load.
  }
  return released
}

export function installRemoteFlags(): void {
  try {
    if (installed || typeof window === 'undefined') return
    installed = true
    // Before load(): what it sends again (resendOwedExposures) carries `$feature/<key>` like any event.
    setPosthogExtraProperties(flagEventProperties)
    // The hold starts before what an earlier page load owed is sent again, so that waits too.
    load(true)
    const readsNow = isNativeExperience() || document.readyState === 'complete'
    holdForFirstEpoch(readsNow)
    load()
    // A new device: the id made for its first request is the one its SDK starts with.
    setPosthogBootstrapId(() => (analyticsOptedOut() ? null : storageGet(REMOTE_FLAGS_ID_KEY)))
    onPosthogDistinctId(onDistinctId)
    // The app asks at once (the answer may arrive before its first screen needs it). The site
    // waits for the load event, like every other analytics request, to stay out of the LCP. Both
    // only when a request is due (refreshRemoteFlags).
    // The epoch is read with them, and every REMOTE_FLAGS_EPOCH_POLL_MS while the page is in front.
    const start = () => {
      void refreshRemoteFlags()
      void checkFlagEpoch()
    }
    if (readsNow) start()
    else window.addEventListener('load', start, { once: true })
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') start()
    })
    epochTimer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void checkFlagEpoch()
    }, REMOTE_FLAGS_EPOCH_POLL_MS)
  } catch {
    // Fail-open: every flag stays off.
  }
}

// Test helper.
export function resetRemoteFlagsForTests(): void {
  loaded = false
  exposuresResent = false
  current = {}
  forced = new Set()
  overrides = {}
  cachedAt = 0
  careerAt = 0
  askedAt = 0
  askedEpoch = null
  askedHere = false
  inFlight = null
  edge = null
  epochInFlight = null
  epochTriedAt = 0
  if (epochTimer !== undefined) clearInterval(epochTimer)
  epochTimer = undefined
  settled = false
  installed = false
  holding = false
  if (holdTimer !== undefined) clearTimeout(holdTimer)
  holdTimer = undefined
  heldExposures.clear()
  safePoint = null
  pinned.clear()
  heldOut.clear()
  exposed.clear()
  resent.clear()
  settleWaiters.length = 0
}
