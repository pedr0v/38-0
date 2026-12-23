// Over-the-air bundle application gate and health signal.
//
// The plugin is configured with autoUpdate:'onlyDownload' (see capacitor.config.ts), so it fetches
// and verifies a new bundle but never swaps it in. This module owns the swap. Two jobs:
//
//   1. APPLY ONLY WHEN NOTHING IS AT STAKE. Reloading the webview mid-draft, mid-broadcast,
//      mid-purchase or mid-auth destroys work that the player cannot get back — and in the
//      purchase case leaves a transaction un-acknowledged, which Google auto-refunds after 3 days.
//   2. REPORT HEALTH HONESTLY. notifyAppReady() must mean "a real screen rendered", not "JS ran".
//      Everything below exists because the obvious hook points are all lies (see markRealScreen).
//
// Inert unless isNativeApp(). Deliberately uses isNativeApp() and not nativePlatform() !== 'web':
// nativePlatform() honours VITE_NATIVE_SCREENSHOT_PLATFORM and reports 'ios'/'android' in the web
// screenshot build, which would try to drive the updater in a browser.

import { isNativeApp, nativePlatform } from './native'
import { nativeStoreBusy } from './nativeBilling'
import type { BundleInfo, DownloadEvent, DownloadOptions, LatestVersion, TriggerUpdateCheckResult } from '@capgo/capacitor-updater'

type UpdaterPlugin = {
  notifyAppReady(): Promise<unknown>
  set(options: { id: string }): Promise<void>
  reset(options?: { toLastSuccessful?: boolean }): Promise<void>
  getLatest(): Promise<LatestVersion>
  current(): Promise<{ bundle?: { id?: string } }>
  download(options: DownloadOptions): Promise<BundleInfo>
  triggerUpdateCheck(): Promise<TriggerUpdateCheckResult>
  addListener(event: 'updateAvailable', fn: (state: { bundle: { id: string; version: string } }) => void): Promise<unknown>
  addListener(event: 'download', fn: (state: DownloadEvent) => void): Promise<unknown>
  addListener(event: 'downloadFailed', fn: (state: { version: string }) => void): Promise<unknown>
  addListener(event: 'noNeedUpdate', fn: () => void): Promise<unknown>
}

// "Something is happening that an app reload would ruin." Every entry blocks application.
type OtaHold = 'screen' | 'multiplayer-room' | 'live-broadcast' | 'auth'

// A bundle that booted but never painted a real screen is the dangerous case: it satisfies every
// native health check and dies later, on a lazy chunk. Give it a hard ceiling.
const REAL_SCREEN_WATCHDOG_MS = 20_000

export const OTA_CHECK_TIMEOUT_MS = 15_000
// Longer than the plugin's own network limits (60 s without data on Android), so a transfer that
// fails there reports its own error first. It also has to outlast the end of a slow transfer:
// Android reports progress in steps of 10% and nothing at all between 70% and the end.
export const OTA_DOWNLOAD_IDLE_MS = 90_000

const holds = new Set<OtaHold>()
let pendingBundleId: string | null = null
const updateListeners = new Set<() => void>()

export function subscribeOtaUpdate(listener: () => void): () => void {
  updateListeners.add(listener)
  return () => { updateListeners.delete(listener) }
}

export function getPendingOtaUpdate(): string | null {
  return pendingBundleId
}

function setPendingUpdate(id: string | null): void {
  pendingBundleId = id
  for (const listener of updateListeners) listener()
}

type ActiveDownload = { version: string; bundleId: Promise<string | null>; onProgress: (() => void) | null }

// A download the plugin runs by itself, known here only through its events.
type BackgroundDownload = ActiveDownload & {
  // Asked for through triggerUpdateCheck(): the plugin decides the version, so any version answers it.
  requested: boolean
  transferring: boolean
  ended: boolean
  end: (id: string | null) => void
}

let runningUpdate: Promise<boolean> | null = null
// Outlives the attempt that started it: the plugin cannot abort a download, so one that went quiet
// may still finish, and the next attempt waits for it instead of starting a second one.
let activeDownload: ActiveDownload | null = null
let backgroundDownload: BackgroundDownload | null = null
let listening = false

let realScreenSeen = false
let watchdogTimer: ReturnType<typeof setTimeout> | null = null
// CapacitorUpdater is a Capacitor proxy that answers ANY property as a plugin method — including
// `then`. That makes it look like a thenable, so the moment a promise resolves to it, the runtime
// tries to assimilate it and calls `CapacitorUpdater.then()`, which the web shim rejects with
// UNIMPLEMENTED. The rejection has no owner and surfaces as a crash from a healthy device.
//
// So the proxy is kept boxed and never crosses a promise boundary: `withUpdater` hands it to a
// callback and only the callback's own result is ever resolved.
let updaterModule: Promise<{ plugin: UpdaterPlugin } | null> | null = null
let started = false

async function withUpdater<T>(run: (plugin: UpdaterPlugin) => Promise<T> | T, fallback: T): Promise<T> {
  if (!isNativeApp()) return fallback
  updaterModule ??= import('@capgo/capacitor-updater')
    .then((module) => ({ plugin: module.CapacitorUpdater as unknown as UpdaterPlugin }))
    .catch(() => null)
  const boxed = await updaterModule.catch(() => null)
  if (!boxed) return fallback
  try {
    return await run(boxed.plugin)
  } catch {
    return fallback
  }
}

/** Why application is currently blocked, or null when it is safe to swap the bundle. */
export function otaApplyBlockedBy(): OtaHold | 'purchase' | null {
  // Read live rather than as a stored flag: the purchase chain is fire-and-forget `void` calls
  // across two edge functions, so a snapshot taken at hold-time would go stale mid-transaction.
  if (nativeStoreBusy()) return 'purchase'
  for (const hold of holds) return hold
  return null
}

export function setOtaHold(hold: OtaHold, held: boolean): void {
  if (held) holds.add(hold)
  else holds.delete(hold)
}

/** Whether one hold is on now. The store review request (src/reviewPrompt.ts) reads 'auth' and 'live-broadcast'. */
export function otaHoldActive(hold: OtaHold): boolean {
  return holds.has(hold)
}

/**
 * The app is on a screen where a reload costs nothing. Only Home qualifies: every other screen is
 * either a game in progress or a flow the player would have to restart.
 */
export function setOtaScreen(screen: string): void {
  setOtaHold('screen', screen !== 'home')
}

/**
 * Called from the first successful render of a REAL screen.
 *
 * Not from createRoot().render() — that schedules, it does not commit, so it fires even for a
 * bundle that throws during render. Not from the lazy() success branch either: that fires when the
 * chunk module resolves, before the component has rendered anything. And never from
 * RootErrorBoundary's fallback, which renders a polished "Falha ao carregar o jogo" screen and
 * would otherwise make a broken bundle look healthy enough to keep.
 */
export function markRealScreen(): void {
  if (realScreenSeen) return
  realScreenSeen = true
  if (watchdogTimer) {
    clearTimeout(watchdogTimer)
    watchdogTimer = null
  }
  void withUpdater((plugin) => plugin.notifyAppReady(), null)
}

/**
 * Give up on the running bundle and fall back to the last one that worked.
 *
 * Exported because the stale-chunk recovery path needs it: on the web a reload cures a missing
 * chunk because the server already has the new deploy, but under OTA the same reload re-serves the
 * identical broken local bundle and the player is stuck on the error screen with no CDN to purge.
 */
export async function otaRevertToLastSuccessful(): Promise<boolean> {
  return withUpdater(async (plugin) => {
    await plugin.reset({ toLastSuccessful: true })
    return true
  }, false)
}

/** Id of the bundle running now ('builtin' for the one inside the binary), or null off-device. */
export async function otaCurrentBundleId(): Promise<string | null> {
  return withUpdater(async (plugin) => {
    const id = (await plugin.current())?.bundle?.id
    return typeof id === 'string' && id ? id : null
  }, null)
}

async function checkForUpdate(plugin: UpdaterPlugin): Promise<LatestVersion | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), OTA_CHECK_TIMEOUT_MS)
  })
  try {
    return await Promise.race([plugin.getLatest(), expired])
  } finally {
    clearTimeout(timer)
  }
}

function trackBackgroundDownload(version: string, requested: boolean): BackgroundDownload {
  let resolve!: (id: string | null) => void
  const bundleId = new Promise<string | null>((done) => { resolve = done })
  const download: BackgroundDownload = {
    version,
    bundleId,
    onProgress: null,
    requested,
    transferring: false,
    ended: false,
    end: (id) => {
      download.ended = true
      if (backgroundDownload === download) backgroundDownload = null
      resolve(id)
    },
  }
  backgroundDownload = download
  return download
}

function backgroundDownloadOf(version: string | undefined): BackgroundDownload | null {
  return backgroundDownload && (backgroundDownload.requested || backgroundDownload.version === version)
    ? backgroundDownload
    : null
}

function listenToUpdater(plugin: UpdaterPlugin): void {
  if (listening) return
  listening = true
  Promise.all([
    plugin.addListener('updateAvailable', (state) => {
      // Wait for the player to accept the notice, including when already on Home.
      const id = state?.bundle?.id ?? null
      setPendingUpdate(id)
      backgroundDownloadOf(state?.bundle?.version)?.end(id)
    }),
    plugin.addListener('download', (state) => {
      const version = state?.bundle?.version
      if (!version) return
      if (activeDownload?.version === version) {
        activeDownload.onProgress?.()
        return
      }
      let download = backgroundDownloadOf(version)
      // The 100% event can arrive after 'updateAvailable', when nothing is in progress any more.
      if (!download && state.percent < 100 && !backgroundDownload?.onProgress) {
        download = trackBackgroundDownload(version, false)
      }
      if (!download) return
      download.transferring = true
      download.onProgress?.()
    }),
    plugin.addListener('downloadFailed', (state) => {
      backgroundDownloadOf(state?.version)?.end(null)
    }),
    plugin.addListener('noNeedUpdate', () => {
      if (backgroundDownload?.requested) backgroundDownload.end(null)
    }),
  ]).catch(() => { listening = false })
}

/**
 * On iOS the plugin guards its own background download against a second one, but not download():
 * leaving and reopening the app during download() starts the same transfer again. So the player's
 * request goes through that guarded path, which also joins a download already running.
 */
function requestBackgroundDownload(plugin: UpdaterPlugin, version: string): BackgroundDownload {
  const download = trackBackgroundDownload(version, true)
  plugin.triggerUpdateCheck().then(
    ({ status }) => { if (status !== 'queued' && status !== 'already_running') download.end(null) },
    () => download.end(null),
  )
  return download
}

function startDownload(plugin: UpdaterPlugin, latest: LatestVersion & { url: string }): ActiveDownload {
  const finish = (id: string | null): string | null => {
    if (activeDownload === download) {
      activeDownload = null
      if (id) setPendingUpdate(id)
    }
    return id
  }
  const download: ActiveDownload = {
    version: latest.version,
    onProgress: null,
    bundleId: plugin.download({
      url: latest.url,
      version: latest.version,
      ...(latest.sessionKey ? { sessionKey: latest.sessionKey } : {}),
      ...(latest.checksum ? { checksum: latest.checksum } : {}),
      ...(latest.manifest ? { manifest: latest.manifest } : {}),
    }).then((bundle) => finish(bundle?.id || null), () => finish(null)),
  }
  activeDownload = download
  return download
}

/** The downloaded bundle id, or null when the download failed or stopped making progress. */
function waitWhileProgressing(download: ActiveDownload): Promise<string | null> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (id: string | null) => {
      clearTimeout(timer)
      download.onProgress = null
      resolve(id)
    }
    const restartTimer = () => {
      clearTimeout(timer)
      timer = setTimeout(() => settle(null), OTA_DOWNLOAD_IDLE_MS)
    }
    download.onProgress = restartTimer
    restartTimer()
    void download.bundleId.then(settle)
  })
}

/**
 * Immediately installs the newest compatible native bundle while the player is still on Home.
 *
 * Used by the update notice and after the server identifies this JavaScript bundle as stale. A bundle
 * already downloaded by autoUpdate:'onlyDownload' wins; otherwise this performs one explicit
 * update check and joins the plugin's download of that version or starts one. No-update,
 * native-incompatible, blocked, and transport outcomes all
 * return false so the caller can keep the Daily hard-blocked without destroying current work.
 *
 * A check without an answer and a download without progress also return false. That download, if it
 * finishes later, becomes the pending update and waits for the player like any other.
 */
export async function applyLatestOtaUpdateNow(): Promise<boolean> {
  if (!isNativeApp() || otaApplyBlockedBy()) return false
  if (runningUpdate) return runningUpdate
  const update = applyLatestUpdate().finally(() => {
    if (runningUpdate === update) runningUpdate = null
  })
  runningUpdate = update
  return update
}

async function applyLatestUpdate(): Promise<boolean> {
  if (pendingBundleId) {
    const id = pendingBundleId
    const applied = await withUpdater(async (plugin) => {
      if (otaApplyBlockedBy()) return false
      await plugin.set({ id })
      return true
    }, false)
    if (applied && pendingBundleId === id) setPendingUpdate(null)
    return applied
  }

  return withUpdater(async (plugin) => {
    listenToUpdater(plugin)
    const id = activeDownload ? await waitWhileProgressing(activeDownload) : await downloadLatest(plugin)
    // The player may have entered a match or started a purchase during the download.
    if (!id || otaApplyBlockedBy()) return false
    await plugin.set({ id })
    if (pendingBundleId === id) setPendingUpdate(null)
    return true
  }, false)
}

async function downloadLatest(plugin: UpdaterPlugin): Promise<string | null> {
  const latest = await checkForUpdate(plugin)
  // A background download may have finished during the check.
  if (pendingBundleId) return pendingBundleId
  if (
    !latest || latest.breaking === true || latest.kind === 'up_to_date' || latest.kind === 'blocked' ||
    !!latest.error || !latest.url || !latest.version
  ) return null

  const background = backgroundDownloadOf(latest.version) ??
    (nativePlatform() === 'ios' ? requestBackgroundDownload(plugin, latest.version) : null)
  if (background) {
    const id = await waitWhileProgressing(background)
    if (id) return id
    // Silent for too long: the next attempt asks the plugin again instead of trusting old events.
    if (backgroundDownload === background) backgroundDownload = null
    // The plugin ended without a transfer when it cannot run the check, or refuses a version that
    // failed before. download() still can, and nothing else is downloading now.
    if (!background.ended || background.transferring) return null
  }
  return waitWhileProgressing(startDownload(plugin, { ...latest, url: latest.url }))
}

export function initializeOta(): void {
  if (started || !isNativeApp()) return
  started = true

  watchdogTimer = setTimeout(() => {
    watchdogTimer = null
    // Booted, never painted. notifyAppReady() was never called, so the native appReadyTimeout would
    // eventually revert too — but only on the next launch, which strands the player right now.
    if (!realScreenSeen) void otaRevertToLastSuccessful()
  }, REAL_SCREEN_WATCHDOG_MS)

  void withUpdater(listenToUpdater, undefined)
}

/** Test seam: module state would otherwise leak between cases. */
export function resetOtaForTests(): void {
  holds.clear()
  pendingBundleId = null
  runningUpdate = null
  activeDownload = null
  backgroundDownload = null
  listening = false
  realScreenSeen = false
  if (watchdogTimer) clearTimeout(watchdogTimer)
  watchdogTimer = null
  updaterModule = null
  started = false
}
