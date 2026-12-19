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
  addListener: vi.fn<(event: string, listener: (state: { bundle: { id: string; version: string } }) => void) => Promise<{ remove: () => void }>>(async () => ({ remove: vi.fn() })),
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
