// The OTA gate decides when it is safe to swap the running JS bundle out from under a player.
// Every case here is a way that decision costs real money or real progress if it goes wrong.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const nativeMocks = vi.hoisted(() => ({ isNativeApp: vi.fn(() => false) }))
const billingMocks = vi.hoisted(() => ({ nativeStoreBusy: vi.fn(() => false) }))
const updaterMocks = vi.hoisted(() => ({
  notifyAppReady: vi.fn(async () => {}),
  set: vi.fn(async () => {}),
  reset: vi.fn(async () => {}),
  getLatest: vi.fn(),
  download: vi.fn(),
  addListener: vi.fn<(event: string, listener: (state: { percent?: number; bundle: { id: string; version: string } }) => void) => Promise<{ remove: () => void }>>(async () => ({ remove: vi.fn() })),
}))

vi.mock('../src/native', () => ({
  isNativeApp: nativeMocks.isNativeApp,
}))

vi.mock('../src/nativeBilling', () => ({
  nativeStoreBusy: billingMocks.nativeStoreBusy,
}))

vi.mock('@capgo/capacitor-updater', () => ({
  CapacitorUpdater: updaterMocks,
}))

import {
  OTA_CHECK_TIMEOUT_MS,
  OTA_DOWNLOAD_IDLE_MS,
  applyLatestOtaUpdateNow,
  getPendingOtaUpdate,
  initializeOta,
  markRealScreen,
  otaApplyBlockedBy,
  resetOtaForTests,
  setOtaHold,
  setOtaScreen,
} from '../src/ota'

beforeEach(() => {
  resetOtaForTests()
  vi.clearAllMocks()
  nativeMocks.isNativeApp.mockReturnValue(false)
  billingMocks.nativeStoreBusy.mockReturnValue(false)
})

afterEach(() => {
  resetOtaForTests()
})

describe('OTA application gate', () => {
  it('announces downloaded updates and waits for acceptance even after returning Home', async () => {
    nativeMocks.isNativeApp.mockReturnValue(true)
    initializeOta()
    markRealScreen()
    await vi.waitFor(() => expect(updaterMocks.addListener).toHaveBeenCalled())
    setOtaScreen('season')
    updaterMocks.addListener.mock.calls[0][1]({ bundle: { id: 'ready', version: '1.1.0' } })
    expect(getPendingOtaUpdate()).toBe('ready')
    await expect(applyLatestOtaUpdateNow()).resolves.toBe(false)
    setOtaScreen('home')
    expect(updaterMocks.set).not.toHaveBeenCalled()
    updaterMocks.set.mockRejectedValueOnce(new Error('temporary failure'))
    await expect(applyLatestOtaUpdateNow()).resolves.toBe(false)
    expect(getPendingOtaUpdate()).toBe('ready')
    await expect(applyLatestOtaUpdateNow()).resolves.toBe(true)
    expect(getPendingOtaUpdate()).toBeNull()
  })

  it('retains the downloaded update when a match starts during download', async () => {
    nativeMocks.isNativeApp.mockReturnValue(true)
    updaterMocks.getLatest.mockResolvedValue({ version: '1.1.0', url: 'https://updates.example/latest.zip' })
    updaterMocks.download.mockImplementationOnce(async () => {
      setOtaScreen('multiplayer')
      return { id: 'ready-after-download' }
    })
    await expect(applyLatestOtaUpdateNow()).resolves.toBe(false)
    expect(updaterMocks.set).not.toHaveBeenCalled()
    expect(getPendingOtaUpdate()).toBe('ready-after-download')
  })

  it('applies only on Home, because every other screen is work in progress', () => {
    setOtaScreen('home')
    expect(otaApplyBlockedBy()).toBeNull()

    // A draft, a season, the ranking — all of them are either unfinished work or a flow the
    // player would have to restart from the top after a reload.
    for (const screen of ['draft', 'season', 'multiplayer', 'challenge', 'trophies', 'ranking', 'squadBank', 'benefits', 'admin']) {
      setOtaScreen(screen)
      expect(otaApplyBlockedBy(), `${screen} must hold the OTA gate`).toBe('screen')
    }

    setOtaScreen('home')
    expect(otaApplyBlockedBy()).toBeNull()
  })

  it('refuses to swap the bundle while a purchase is in flight', () => {
    setOtaScreen('home')
    // The player can be sitting on Home while approved -> verify -> verified -> finish is still
    // crossing two edge functions. Reloading there leaves the transaction unacknowledged, and
    // Google auto-refunds an unacknowledged purchase after three days.
    billingMocks.nativeStoreBusy.mockReturnValue(true)
    expect(otaApplyBlockedBy()).toBe('purchase')

    billingMocks.nativeStoreBusy.mockReturnValue(false)
    expect(otaApplyBlockedBy()).toBeNull()
  })

  it('refuses during a live broadcast, an open room, and an auth round-trip', () => {
    setOtaScreen('home')
    for (const hold of ['live-broadcast', 'multiplayer-room', 'auth'] as const) {
      setOtaHold(hold, true)
      expect(otaApplyBlockedBy(), `${hold} must hold the OTA gate`).toBe(hold)
      setOtaHold(hold, false)
      expect(otaApplyBlockedBy()).toBeNull()
    }
  })

  it('keeps blocking while any one hold remains', () => {
    setOtaScreen('season')
    setOtaHold('live-broadcast', true)
    setOtaHold('auth', true)
    expect(otaApplyBlockedBy()).not.toBeNull()

    // Releasing two of three is not enough — the gate is an AND of every condition.
    setOtaHold('live-broadcast', false)
    setOtaHold('auth', false)
    expect(otaApplyBlockedBy()).toBe('screen')

    setOtaScreen('home')
    expect(otaApplyBlockedBy()).toBeNull()
  })

  it('is inert off-device, so the browser build never drives the updater', async () => {
    // markRealScreen resolves the plugin lazily; with isNativeApp() false it must never import it.
    nativeMocks.isNativeApp.mockReturnValue(false)
    expect(() => markRealScreen()).not.toThrow()
    await Promise.resolve()
  })

  it('downloads and immediately applies the latest compatible native OTA bundle', async () => {
    nativeMocks.isNativeApp.mockReturnValue(true)
    updaterMocks.getLatest.mockResolvedValue({
      version: '2026-08-08.2',
      url: 'https://updates.example/latest.zip',
      checksum: 'checksum',
      sessionKey: 'session-key',
    })
    updaterMocks.download.mockResolvedValue({ id: 'bundle-current' })

    await expect(applyLatestOtaUpdateNow()).resolves.toBe(true)
    expect(updaterMocks.download).toHaveBeenCalledWith({
      url: 'https://updates.example/latest.zip',
      version: '2026-08-08.2',
      checksum: 'checksum',
      sessionKey: 'session-key',
    })
    expect(updaterMocks.set).toHaveBeenCalledWith({ id: 'bundle-current' })
  })

  it('reports no applicable OTA without swapping or weakening the stale-client block', async () => {
    nativeMocks.isNativeApp.mockReturnValue(true)
    updaterMocks.getLatest.mockResolvedValue({
      version: '2026-08-08.1',
      kind: 'up_to_date',
      error: 'no_new_version_available',
    })

    await expect(applyLatestOtaUpdateNow()).resolves.toBe(false)
    expect(updaterMocks.download).not.toHaveBeenCalled()
    expect(updaterMocks.set).not.toHaveBeenCalled()
  })
})

describe('OTA update that gets no answer', () => {
  const latest = { version: '1.2.0', url: 'https://updates.example/1.2.0.zip' }
  type Bundle = { id: string }

  beforeEach(() => {
    vi.useFakeTimers()
    nativeMocks.isNativeApp.mockReturnValue(true)
    updaterMocks.getLatest.mockReset()
    updaterMocks.download.mockReset()
    updaterMocks.getLatest.mockResolvedValue(latest)
    setOtaScreen('home')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function heldDownload() {
    let finish!: (bundle: Bundle) => void
    let fail!: (error: Error) => void
    updaterMocks.download.mockImplementationOnce(() => new Promise<Bundle>((resolve, reject) => {
      finish = resolve
      fail = reject
    }))
    return { finish: (bundle: Bundle) => finish(bundle), fail: (error: Error) => fail(error) }
  }

  function attempt() {
    const state: { result: boolean | 'waiting' } = { result: 'waiting' }
    void applyLatestOtaUpdateNow().then((applied) => { state.result = applied })
    return state
  }

  async function downloadStarted(times = 1) {
    await vi.waitFor(() => expect(updaterMocks.download).toHaveBeenCalledTimes(times))
  }

  function reportProgress(percent: number, version = latest.version) {
    for (const [event, listener] of updaterMocks.addListener.mock.calls) {
      if (event === 'download') listener({ percent, bundle: { id: 'downloading', version } })
    }
  }

  it('gives up on a check without an answer, ignores the late one and lets the player try again', async () => {
    let answer!: (value: typeof latest) => void
    updaterMocks.getLatest.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    const first = attempt()
    await vi.waitFor(() => expect(updaterMocks.getLatest).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(OTA_CHECK_TIMEOUT_MS - 1_000)
    expect(first.result).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(first.result).toBe(false)

    answer(latest)
    await vi.advanceTimersByTimeAsync(0)
    expect(updaterMocks.download).not.toHaveBeenCalled()

    updaterMocks.download.mockResolvedValueOnce({ id: 'second-try' })
    await expect(applyLatestOtaUpdateNow()).resolves.toBe(true)
    expect(updaterMocks.set).toHaveBeenCalledWith({ id: 'second-try' })
  })

  it('gives up on a download without progress and keeps the late bundle pending, without a reload', async () => {
    const download = heldDownload()
    const first = attempt()
    await downloadStarted()
    await vi.advanceTimersByTimeAsync(OTA_DOWNLOAD_IDLE_MS)
    expect(first.result).toBe(false)
    expect(getPendingOtaUpdate()).toBeNull()

    download.finish({ id: 'late' })
    await vi.advanceTimersByTimeAsync(0)
    expect(getPendingOtaUpdate()).toBe('late')
    expect(updaterMocks.set).not.toHaveBeenCalled()

    await expect(applyLatestOtaUpdateNow()).resolves.toBe(true)
    expect(updaterMocks.set).toHaveBeenCalledWith({ id: 'late' })
    expect(updaterMocks.download).toHaveBeenCalledTimes(1)
  })

  it('waits for a slow download for as long as it moves, and stops when it no longer does', async () => {
    heldDownload()
    const slow = attempt()
    await downloadStarted()
    for (const percent of [10, 20, 30, 40, 50]) {
      await vi.advanceTimersByTimeAsync(OTA_DOWNLOAD_IDLE_MS - 1_000)
      expect(slow.result).toBe('waiting')
      reportProgress(percent)
    }
    await vi.advanceTimersByTimeAsync(OTA_DOWNLOAD_IDLE_MS - 1_000)
    reportProgress(60, 'another-version')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(slow.result).toBe(false)
  })

  it('applies a slow download that finishes while the player is still waiting', async () => {
    const download = heldDownload()
    const slow = attempt()
    await downloadStarted()
    await vi.advanceTimersByTimeAsync(OTA_DOWNLOAD_IDLE_MS - 1_000)
    reportProgress(50)
    await vi.advanceTimersByTimeAsync(OTA_DOWNLOAD_IDLE_MS - 1_000)
    download.finish({ id: 'slow' })
    await vi.advanceTimersByTimeAsync(0)
    expect(slow.result).toBe(true)
    expect(updaterMocks.set).toHaveBeenCalledWith({ id: 'slow' })
  })

  it('joins the download that went quiet instead of starting a second one', async () => {
    const download = heldDownload()
    const first = attempt()
    await downloadStarted()
    await vi.advanceTimersByTimeAsync(OTA_DOWNLOAD_IDLE_MS)
    expect(first.result).toBe(false)

    const second = attempt()
    await vi.advanceTimersByTimeAsync(OTA_DOWNLOAD_IDLE_MS - 1_000)
    expect(second.result).toBe('waiting')
    reportProgress(70)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(second.result).toBe('waiting')
    download.finish({ id: 'joined' })
    await vi.advanceTimersByTimeAsync(0)
    expect(second.result).toBe(true)
    expect(updaterMocks.download).toHaveBeenCalledTimes(1)
    expect(updaterMocks.set).toHaveBeenCalledTimes(1)
  })

  it('downloads again after the quiet download fails', async () => {
    const download = heldDownload()
    const first = attempt()
    await downloadStarted()
    await vi.advanceTimersByTimeAsync(OTA_DOWNLOAD_IDLE_MS)
    expect(first.result).toBe(false)
    download.fail(new Error('network'))
    await vi.advanceTimersByTimeAsync(0)
    expect(getPendingOtaUpdate()).toBeNull()

    updaterMocks.download.mockResolvedValueOnce({ id: 'fresh' })
    await expect(applyLatestOtaUpdateNow()).resolves.toBe(true)
    expect(updaterMocks.download).toHaveBeenCalledTimes(2)
    expect(updaterMocks.set).toHaveBeenCalledWith({ id: 'fresh' })
  })

  it('runs one check, one download and one swap when the button is tapped twice', async () => {
    const download = heldDownload()
    const taps = [attempt(), attempt()]
    await downloadStarted()
    taps.push(attempt())
    download.finish({ id: 'once' })
    await vi.advanceTimersByTimeAsync(0)
    expect(taps.map((tap) => tap.result)).toEqual([true, true, true])
    expect(updaterMocks.getLatest).toHaveBeenCalledTimes(1)
    expect(updaterMocks.download).toHaveBeenCalledTimes(1)
    expect(updaterMocks.set).toHaveBeenCalledTimes(1)
  })
})
