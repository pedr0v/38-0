// Push notifications in the store apps (app 1.0.2): permission, the device token, the per-category
// switches and what a tapped push opens. The server side is migrations 0187 and 0223 and the Edge
// Function push-send; docs/push-notifications.md has the whole flow.
//
// Native only. isNativeExperience() keeps the website out, isNativeApp() the store screenshot build
// (the native bundle in a browser), and Capacitor.isPluginAvailable('PushNotifications') a binary
// from before 1.0.2 that runs this bundle by OTA: there nothing here does anything. The plugin is
// loaded with a dynamic import after those checks.
//
// The permission is asked only after the player says yes to the in-app question
// (src/components/PushOptInPrompt.tsx) or turns a switch on in the menu, never at launch. Launch
// only renews the token of an account that already opted in on this device and still has the
// permission. The token goes to the server through push_device_register, which writes the
// caller's own row; the app never reads tokens back.
//
// Sign-out takes the token off the account (push_device_unregister, with the session). When the
// server does not answer (the phone is offline), the device keeps the pair (token, account) under
// PUSH_RELEASE_KEY and asks again at every launch and return to the app, with or without a
// session (push_device_release), until the server answers or another registration takes the token.

import { Capacitor } from '@capacitor/core'
import { getLang, L, type Lang } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { normalizeLeagueKey } from './multiplayerLeagues'
import { isNativeApp, isNativeExperience } from './native'
import { scopedStorageKey } from './storageScope'

export const PUSH_PLUGIN = 'PushNotifications'
export const PUSH_STATE_KEY = '38-0:push:v1'
/** Not per account: whoever opens the app next (or nobody) finishes an offline sign-out. */
export const PUSH_RELEASE_KEY = '38-0:push:release:v1'
export const PUSH_ANDROID_CHANNEL = 'avisos'
const DAY_MS = 24 * 60 * 60 * 1000
/** The in-app question at most every 21 days, 3 times in all, per account on a device. */
export const PUSH_ASK_GAP_MS = 21 * DAY_MS
export const PUSH_MAX_ASKS = 3
/** Launch and foreground renew a registered device at most twice a day. */
export const PUSH_RESYNC_MS = 12 * 60 * 60 * 1000
const UNREGISTER_TIMEOUT_MS = 2_500
const PUSH_RELEASE_MAX = 5
const PUSH_RELEASE_TTL_MS = 60 * DAY_MS
const TOKEN_SHAPE = /^[A-Za-z0-9_:.-]{32,4096}$/

export type PushCategory = 'invites' | 'weekend' | 'daily' | 'account'
export type PushPreferences = Record<PushCategory, boolean>
export const DEFAULT_PUSH_PREFERENCES: PushPreferences = { invites: true, weekend: true, daily: false, account: true }
export type PushPermission = 'granted' | 'denied' | 'prompt' | 'unavailable'
export type PushEnableResult = 'enabled' | 'denied' | 'unavailable' | 'error'

/** What this device remembers per account. Never the preferences: those live on the server. */
export interface PushState {
  /** The player said yes (the question or a switch) and the permission was granted. */
  optedIn: boolean
  /** The token last saved on the server for this account, to remove it at sign-out. */
  token: string | null
  /** The language the server has for the token. */
  locale: Lang | null
  /** When the token was last saved (epoch ms). */
  syncedAt: number
  /** When the in-app question was shown (epoch ms), oldest first. */
  asks: number[]
}

const EMPTY_STATE: PushState = { optedIn: false, token: null, locale: null, syncedAt: 0, asks: [] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function sanitizePushState(value: unknown): PushState {
  const row = isRecord(value) ? value : {}
  const asks = Array.isArray(row.asks)
    ? row.asks.filter((at): at is number => typeof at === 'number' && Number.isFinite(at) && at > 0).sort((a, b) => a - b).slice(-PUSH_MAX_ASKS)
    : []
  const token = typeof row.token === 'string' && TOKEN_SHAPE.test(row.token) ? row.token : null
  const locale = row.locale === 'pt' || row.locale === 'en' || row.locale === 'es' ? row.locale : null
  const syncedAt = typeof row.syncedAt === 'number' && Number.isFinite(row.syncedAt) && row.syncedAt > 0 ? row.syncedAt : 0
  return { optedIn: row.optedIn === true, token, locale, syncedAt, asks }
}

export function readPushState(userId: string): PushState {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(scopedStorageKey(PUSH_STATE_KEY, userId))
    return sanitizePushState(raw ? JSON.parse(raw) : null)
  } catch {
    return { ...EMPTY_STATE }
  }
}

function writePushState(userId: string, state: PushState): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(scopedStorageKey(PUSH_STATE_KEY, userId), JSON.stringify(sanitizePushState(state)))
    return true
  } catch {
    return false
  }
}

function updatePushState(userId: string, change: (state: PushState) => PushState): PushState {
  const next = change(readPushState(userId))
  writePushState(userId, next)
  return next
}

/** A row of push_devices that this device must still remove: the token and the account it was left on. */
export interface PushRelease {
  token: string
  userId: string
  /** When the removal was first due (epoch ms). */
  at: number
}

// Well-formed entries only, one per token and account, the 5 newest, none older than 60 days (an
// entry the server never accepts must not be sent for ever).
function sanitizePushReleases(value: unknown, now: number): PushRelease[] {
  if (!Array.isArray(value)) return []
  const newest = new Map<string, PushRelease>()
  for (const item of value) {
    if (!isRecord(item)) continue
    const { token, userId, at } = item
    if (typeof token !== 'string' || !TOKEN_SHAPE.test(token)) continue
    if (typeof userId !== 'string' || userId.length === 0 || userId.length > 64) continue
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0 || now - at > PUSH_RELEASE_TTL_MS) continue
    const key = `${userId} ${token}`
    if ((newest.get(key)?.at ?? 0) < at) newest.set(key, { token, userId, at })
  }
  return [...newest.values()].sort((a, b) => a.at - b.at).slice(-PUSH_RELEASE_MAX)
}

/** The server rows this device still has to remove, oldest first. */
export function readPushReleases(): PushRelease[] {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(PUSH_RELEASE_KEY)
    return raw ? sanitizePushReleases(JSON.parse(raw), Date.now()) : []
  } catch {
    return []
  }
}

function updatePushReleases(change: (entries: PushRelease[]) => PushRelease[]): void {
  try {
    if (typeof localStorage === 'undefined') return
    const next = sanitizePushReleases(change(readPushReleases()), Date.now())
    if (next.length > 0) localStorage.setItem(PUSH_RELEASE_KEY, JSON.stringify(next))
    else localStorage.removeItem(PUSH_RELEASE_KEY)
  } catch {
    // Without storage the removal is tried once, at sign-out.
  }
}

function dropPushReleases(done: (entry: PushRelease) => boolean): void {
  if (readPushReleases().some(done)) updatePushReleases((entries) => entries.filter((entry) => !done(entry)))
}

/** A store app whose binary has the push plugin. */
export function pushAvailable(): boolean {
  try {
    return isNativeExperience() && isNativeApp() && Capacitor.isPluginAvailable(PUSH_PLUGIN)
  } catch {
    return false
  }
}

function devicePlatform(): 'ios' | 'android' | null {
  const platform = Capacitor.getPlatform()
  return platform === 'ios' || platform === 'android' ? platform : null
}

// The plugin is a Capacitor proxy that answers every property with a native call, `then` included,
// and that call never settles the promise that read it ("PushNotifications.then() is not
// implemented"). So no promise may resolve with the plugin: nothing returns it from an async
// function or awaits it, or every await on it hangs. The loader resolves with the module, and each
// caller reads the plugin off it. src/ota.ts boxes the updater for the same reason.
function pushModule() {
  return import('@capacitor/push-notifications')
}

function permissionOf(value: unknown): PushPermission {
  if (value === 'granted') return 'granted'
  if (value === 'denied') return 'denied'
  return 'prompt'
}

/** The OS permission, without asking. */
export async function pushPermission(): Promise<PushPermission> {
  if (!pushAvailable()) return 'unavailable'
  try {
    const { PushNotifications } = await pushModule()
    return permissionOf((await PushNotifications.checkPermissions()).receive)
  } catch {
    return 'unavailable'
  }
}

export type PushAskBlock = 'opted_in' | 'denied' | 'too_soon' | 'limit'

/** Why the in-app question must not be shown now, or null when it may. Pure. */
export function pushAskBlockedBy(state: PushState, permission: PushPermission, now: number): PushAskBlock | null {
  if (state.optedIn && permission === 'granted') return 'opted_in'
  // iOS never shows its prompt twice, and Android stops after two refusals: the phone's settings
  // are the way back (the menu says so).
  if (permission === 'denied') return 'denied'
  if (state.asks.length >= PUSH_MAX_ASKS) return 'limit'
  // A clock that went back counts as a recent question.
  if (state.asks.some((at) => now - at < PUSH_ASK_GAP_MS)) return 'too_soon'
  return null
}

/** Records that the question was shown now. False when it could not be stored: then do not ask. */
export function notePushAsk(userId: string, now: number = Date.now()): boolean {
  const state = readPushState(userId)
  return writePushState(userId, { ...state, asks: [...state.asks, now].slice(-PUSH_MAX_ASKS) })
}

// ---------------------------------------------------------------------------
// The token.

let listenersReady: Promise<void> | null = null
// The account whose token the next 'registration' event belongs to.
let registeringFor: string | null = null
let tokenWaiters: Array<(saved: boolean) => void> = []
// Registrations and the removal of rows left behind (flushPushReleases) run one at a time, in the
// order they were asked. A removal sent while the same token is being registered again could
// reach the server after the registration and delete the row it just wrote.
let serialTasks: Promise<unknown> = Promise.resolve()
let flushing: Promise<void> | null = null
// How many times each account left this device (sign-out, a withdrawn permission). A token that
// the server saved across one of them may have been written after the removal.
const departures = new Map<string, number>()

function noteDeparture(userId: string): void {
  departures.set(userId, (departures.get(userId) ?? 0) + 1)
  // A token the OS has not delivered yet is no longer this account's to save.
  if (registeringFor === userId) registeringFor = null
}

function inSerial<T>(task: () => Promise<T>): Promise<T> {
  const run = serialTasks.then(task, task)
  serialTasks = run.catch(() => {})
  return run
}

// The answer of a server call, or false after 2.5 s. The request is cancelled then: a removal that
// reached the server later could delete a row registered again meanwhile.
function capped(attempt: (signal: AbortSignal) => Promise<boolean>): Promise<boolean> {
  const controller = new AbortController()
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      controller.abort()
      resolve(false)
    }, UNREGISTER_TIMEOUT_MS)
    void attempt(controller.signal).catch(() => false).then((answered) => {
      clearTimeout(timer)
      resolve(answered)
    })
  })
}

function settleTokenWaiters(saved: boolean): void {
  const waiters = tokenWaiters
  tokenWaiters = []
  for (const resolve of waiters) resolve(saved)
}

// The server writes the row of whoever the client is signed in as, so the session is checked
// first: a token meant for one account never lands on another that signed in meanwhile.
async function saveDeviceToken(userId: string, token: string): Promise<boolean> {
  const platform = devicePlatform()
  if (!platform) return false
  try {
    const supabase = await getSupabase()
    if (!supabase) return false
    const { data: auth } = await supabase.auth.getSession()
    if (auth.session?.user?.id !== userId) return false
    const locale = getLang()
    const departed = departures.get(userId) ?? 0
    const { error } = await supabase.rpc('push_device_register', { p_platform: platform, p_token: token, p_locale: locale })
    if (error) {
      console.warn('[push] token not saved:', error.code ?? 'unknown')
      return false
    }
    if ((departures.get(userId) ?? 0) !== departed) {
      // The account signed out while the server was saving: the row may be newer than the
      // removal sign-out asked for. It is removed like one an offline sign-out left.
      updatePushReleases((entries) => [...entries, { token, userId, at: Date.now() }])
      void flushPushReleases()
      return false
    }
    updatePushState(userId, (state) => ({ ...state, token, locale, syncedAt: Date.now() }))
    // The row of this token is the registration just made (one token, one account on the server):
    // a removal still pending for the token, of this account or of another, would delete nothing
    // or delete this row.
    dropPushReleases((entry) => entry.token === token)
    return true
  } catch {
    return false
  }
}

function ensureRegistrationListeners(): Promise<void> {
  listenersReady ??= (async () => {
    const { PushNotifications } = await pushModule()
    await PushNotifications.addListener('registration', (token) => {
      const userId = registeringFor
      if (!userId || typeof token?.value !== 'string') {
        settleTokenWaiters(false)
        return
      }
      void saveDeviceToken(userId, token.value).then(settleTokenWaiters)
    })
    await PushNotifications.addListener('registrationError', (error) => {
      console.warn('[push] registration failed:', typeof error?.error === 'string' ? error.error.slice(0, 120) : 'unknown')
      settleTokenWaiters(false)
    })
  })().catch((error) => {
    listenersReady = null
    throw error
  })
  return listenersReady
}

async function ensureAndroidChannel(): Promise<void> {
  if (devicePlatform() !== 'android') return
  const { PushNotifications } = await pushModule()
  await PushNotifications.createChannel({
    id: PUSH_ANDROID_CHANNEL,
    name: L('Avisos do 38-0', '38-0 alerts', 'Avisos de 38-0'),
    description: L('Convites, Liga do Fim de Semana, duelo diário e assinatura', 'Invitations, Weekend League, Daily Duel and membership', 'Invitaciones, Liga del Fin de Semana, duelo diario y membresía'),
    importance: 4,
    visibility: 1,
  }).catch(() => {})
}

// Asks the OS for the token (APNs on iOS, FCM on Android) and waits until the server has it.
// Starts only after a removal of rows left behind that was asked first has ended.
function registerDevice(userId: string): Promise<boolean> {
  return inSerial(async () => {
    await ensureRegistrationListeners()
    await ensureAndroidChannel()
    registeringFor = userId
    const saved = new Promise<boolean>((resolve) => {
      tokenWaiters.push(resolve)
      setTimeout(() => resolve(false), 15_000)
    })
    await (await pushModule()).PushNotifications.register()
    return saved
  })
}

/**
 * The player said yes: asks the OS permission when it was never asked, then registers the device.
 * 'denied' when the OS (or the player in the OS prompt) refused. Never throws.
 */
export async function enablePushNotifications(userId: string | null): Promise<PushEnableResult> {
  if (!userId || !pushAvailable()) return 'unavailable'
  try {
    const { PushNotifications } = await pushModule()
    let permission = permissionOf((await PushNotifications.checkPermissions()).receive)
    if (permission === 'prompt') permission = permissionOf((await PushNotifications.requestPermissions()).receive)
    if (permission !== 'granted') {
      updatePushState(userId, (state) => ({ ...state, optedIn: false }))
      return 'denied'
    }
    updatePushState(userId, (state) => ({ ...state, optedIn: true }))
    return await registerDevice(userId) ? 'enabled' : 'error'
  } catch {
    return 'error'
  }
}

/**
 * Launch, sign-in and foreground: renews the token of an account that opted in on this device
 * (tokens rotate, and last_seen_at keeps the device alive), at most every 12 hours or when the
 * language changed. Never asks for anything. A permission withdrawn in the phone's settings
 * removes the token from the server. Never throws.
 */
export async function resumePushNotifications(userId: string | null, now: number = Date.now()): Promise<void> {
  if (!userId || !pushAvailable()) return
  try {
    const state = readPushState(userId)
    if (!state.optedIn) return
    const permission = await pushPermission()
    if (permission !== 'granted') {
      if (state.token) await removeDeviceToken(userId, state.token)
      updatePushState(userId, (current) => ({ ...current, optedIn: false, token: null, syncedAt: 0 }))
      return
    }
    if (state.token && state.locale === getLang() && now - state.syncedAt < PUSH_RESYNC_MS && state.syncedAt <= now) return
    await registerDevice(userId)
  } catch {
    // The next launch tries again.
  }
}

function unregisterToken(userId: string, token: string): Promise<boolean> {
  return capped(async (signal) => {
    const supabase = await getSupabase()
    if (!supabase) return false
    const { data: auth } = await supabase.auth.getSession()
    if (auth.session?.user?.id !== userId) return false
    const { error } = await supabase.rpc('push_device_unregister', { p_token: token }).abortSignal(signal)
    return !error
  })
}

// Takes the token off the account, with its session. The row to remove is written down first and
// the token forgotten here, so closing the app or a server that does not answer (2.5 s at most)
// leaves the removal for flushPushReleases; it is crossed out only when the server answered.
async function removeDeviceToken(userId: string, token: string): Promise<void> {
  noteDeparture(userId)
  updatePushReleases((entries) => [...entries, { token, userId, at: Date.now() }])
  updatePushState(userId, (current) => ({ ...current, token: null, syncedAt: 0 }))
  if (await unregisterToken(userId, token)) dropPushReleases((entry) => entry.token === token && entry.userId === userId)
}

/**
 * Sign-out: the device stops receiving this account's pushes, so the next person on the phone does
 * not see them. Runs while the session is still valid. When the server does not answer (offline,
 * or slower than 2.5 s) the token is forgotten here all the same and the server row stays written
 * down for flushPushReleases, which removes it at the next launch. The account keeps its "yes" on
 * this device: signing in again renews the token without asking. Never throws, waits at most 2.5 s.
 */
export async function forgetPushDevice(userId: string | null): Promise<void> {
  if (!userId) return
  try {
    const state = readPushState(userId)
    if (!state.token) {
      // No token saved yet, but one may be on its way to the server.
      noteDeparture(userId)
      return
    }
    await removeDeviceToken(userId, state.token)
  } catch {
    // Signing out never waits on this.
  }
}

async function sendPushReleases(): Promise<void> {
  await Promise.all(readPushReleases().map(async ({ token, userId }) => {
    const removed = await capped(async (signal) => {
      const supabase = await getSupabase()
      if (!supabase) return false
      const { error } = await supabase.rpc('push_device_release', { p_token: token, p_user: userId }).abortSignal(signal)
      return !error
    })
    if (removed) dropPushReleases((entry) => entry.token === token && entry.userId === userId)
  }))
}

/**
 * Launch and foreground, whoever is signed in, or nobody: asks the server to remove the rows that
 * a sign-out (or a withdrawn permission) could not remove. push_device_release takes the token and
 * the account it was left on, no session, and removes the row only while it still belongs to that
 * account. An entry goes when the server answered; otherwise it waits for the next call (2.5 s at
 * most each). Calls made while one is running share it. Never throws.
 */
export function flushPushReleases(): Promise<void> {
  if (flushing) return flushing
  if (readPushReleases().length === 0) return Promise.resolve()
  const run: Promise<void> = inSerial(sendPushReleases).catch(() => {}).finally(() => {
    if (flushing === run) flushing = null
  })
  flushing = run
  return run
}

// ---------------------------------------------------------------------------
// The switches.

function preferencesFromRow(value: unknown): PushPreferences | null {
  const row: unknown = Array.isArray(value) ? value[0] : value
  if (!isRecord(row) || typeof row.invites !== 'boolean' || typeof row.weekend !== 'boolean' || typeof row.daily !== 'boolean') return null
  // A server from before migration 0223 answers no `account`: the category is on by default.
  const account = typeof row.account === 'boolean' ? row.account : DEFAULT_PUSH_PREFERENCES.account
  return { invites: row.invites, weekend: row.weekend, daily: row.daily, account }
}

export async function fetchPushPreferences(): Promise<PushPreferences | null> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    const reply: RpcAnswer = await supabase.rpc('push_preferences_get')
    const { data, error } = reply
    return error ? null : preferencesFromRow(data)
  } catch {
    return null
  }
}

export async function savePushPreference(category: PushCategory, enabled: boolean): Promise<PushPreferences | null> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    const reply: RpcAnswer = await supabase.rpc('push_preference_set', { p_category: category, p_enabled: enabled })
    const { data, error } = reply
    return error ? null : preferencesFromRow(data)
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// A tapped push.

export type PushRoute =
  | { screen: 'notifications' }
  | { screen: 'league'; leagueKey: string }
  | { screen: 'leagues' }
  | { screen: 'multiplayer' }
  | { screen: 'daily' }
  | { screen: 'subscription' }

/** Where a tapped push leads, from the data push-send put in it. Pure. */
export function pushRoute(data: unknown): PushRoute | null {
  if (!isRecord(data)) return null
  const kind = data.kind
  if (kind === 'friend_request') return { screen: 'notifications' }
  if (kind === 'league_invite') {
    const leagueKey = normalizeLeagueKey(data.leagueKey)
    return leagueKey ? { screen: 'league', leagueKey } : { screen: 'notifications' }
  }
  // The push speaks for every league of the account, so it opens the "Minhas ligas" tab.
  if (kind === 'league_season_end') return { screen: 'leagues' }
  if (kind === 'weekend_start' || kind === 'weekend_last_call') return { screen: 'multiplayer' }
  if (kind === 'daily_ready') return { screen: 'daily' }
  // The free trial ends in 2 days: Minha assinatura, where it is cancelled in one tap.
  if (kind === 'trial_ending') return { screen: 'subscription' }
  // Minha assinatura ('/assinatura'): the store app renews there, through the store.
  if (kind === 'membership_expiring') return { screen: 'subscription' }
  return null
}

/**
 * Calls `onRoute` for every push the player taps, including the one that launched the app (the
 * plugin keeps that event until a listener exists). Adds a listener only; asks nothing. Returns
 * the cleanup.
 */
export function listenForPushTaps(onRoute: (route: PushRoute) => void): () => void {
  if (!pushAvailable()) return () => {}
  let active = true
  let remove: (() => void) | null = null
  void pushModule().then(({ PushNotifications }) => PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
    if (!active) return
    const route = pushRoute(action?.notification?.data)
    if (route) onRoute(route)
  })).then((handle) => {
    if (!active) {
      void handle.remove()
      return
    }
    remove = () => { void handle.remove() }
  }).catch(() => {})
  return () => {
    active = false
    remove?.()
  }
}

/** Test seam. */
export function resetPushNotificationsForTests(): void {
  listenersReady = null
  registeringFor = null
  settleTokenWaiters(false)
  serialTasks = Promise.resolve()
  flushing = null
  departures.clear()
}
