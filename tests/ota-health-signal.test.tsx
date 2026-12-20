// @vitest-environment jsdom
//
// The OTA revert mechanism rests entirely on notifyAppReady() meaning "a real screen rendered".
// If a broken bundle can reach that call, it marks itself healthy, the revert window closes, and
// the device is stranded on a bundle no future update can rescue — because a bundle that cannot
// boot also cannot run the code that would fetch its replacement.
//
// Every assertion here defends that one sentence.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { ReactNode } from 'react'

const otaMocks = vi.hoisted(() => ({
  markRealScreen: vi.fn(),
  otaRevertToLastSuccessful: vi.fn(async () => true),
  setOtaHold: vi.fn(),
  setOtaScreen: vi.fn(),
  initializeOta: vi.fn(),
}))
const nativeMocks = vi.hoisted(() => ({ isNativeApp: vi.fn(() => false) }))
const mainMocks = vi.hoisted(() => ({ bootstrapRender: vi.fn() }))

vi.mock('../src/ota', () => otaMocks)

// Importing src/main runs its module body, and dom-setup creates no #root. Same shim as
// tests/root-error-boundary.test.tsx: a null container yields a stub root instead of throwing.
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>()
  return {
    ...actual,
    createRoot: (
      container: Parameters<typeof actual.createRoot>[0],
      options?: Parameters<typeof actual.createRoot>[1],
    ) => container ? actual.createRoot(container, options) : { render: mainMocks.bootstrapRender },
  }
})

vi.mock('../src/ga4', () => ({ installGa4: vi.fn() }))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  initializeAnalytics: vi.fn(),
  reportFatalAnalyticsError: vi.fn(),
}))

vi.mock('../src/nativeChrome', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeChrome')>()),
  configureNativeChrome: vi.fn(),
}))

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: nativeMocks.isNativeApp,
}))

import { reloadForStaleChunk, type ChunkReloadStorage } from '../src/lazyScreen'

function storageMock() {
  const values = new Map<string, string>()
  const storage: ChunkReloadStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  }
  return storage
}

function staleChunkError() {
  return new TypeError('Failed to fetch dynamically imported module: /assets/Season-abc123.js')
}

beforeEach(() => {
  vi.clearAllMocks()
  nativeMocks.isNativeApp.mockReturnValue(false)
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('OTA health signal and stale-chunk recovery', () => {
  it('reverts instead of reloading on native, because the broken bundle is local', () => {
    nativeMocks.isNativeApp.mockReturnValue(true)
    const reloadPage = vi.fn()

    expect(reloadForStaleChunk(staleChunkError(), reloadPage, storageMock())).toBe(true)

    // A reload would re-serve the identical bundle from local storage forever: there is no CDN to
    // purge and no newer deploy to pick up. Only a revert changes what actually loads.
    expect(reloadPage).not.toHaveBeenCalled()
    expect(otaMocks.otaRevertToLastSuccessful).toHaveBeenCalledTimes(1)
  })

  it('still reverts when the one-shot reload flag was already spent', () => {
    nativeMocks.isNativeApp.mockReturnValue(true)
    const storage = storageMock()
    storage.setItem('38-0:chunk-reload', '1')

    // The sessionStorage guard exists to stop reload loops against the same bundle. A revert swaps
    // in a different bundle, so letting that flag suppress it would deny recovery to exactly the
    // devices that already tried once and failed.
    expect(reloadForStaleChunk(staleChunkError(), vi.fn(), storage)).toBe(true)
    expect(otaMocks.otaRevertToLastSuccessful).toHaveBeenCalledTimes(1)
  })

  it('reverts even when the caller injects its own reloadPage', () => {
    nativeMocks.isNativeApp.mockReturnValue(true)
    const injected = vi.fn()

    // RootErrorBoundary calls reloadForStaleChunk with an injected reloadPage. A native branch
    // living in the default parameter would be silently bypassed by that caller — which is the
    // crash path, i.e. the one that matters most.
    reloadForStaleChunk(staleChunkError(), injected, storageMock())

    expect(injected).not.toHaveBeenCalled()
    expect(otaMocks.otaRevertToLastSuccessful).toHaveBeenCalled()
  })

  it('keeps the plain web reload path untouched', () => {
    nativeMocks.isNativeApp.mockReturnValue(false)
    const reloadPage = vi.fn()

    expect(reloadForStaleChunk(staleChunkError(), reloadPage, storageMock())).toBe(true)
    expect(reloadPage).toHaveBeenCalledTimes(1)
    expect(otaMocks.otaRevertToLastSuccessful).not.toHaveBeenCalled()
  })

  it('ignores ordinary errors on both platforms', () => {
    const ordinary = new TypeError('ordinary render failure')
    for (const native of [true, false]) {
      nativeMocks.isNativeApp.mockReturnValue(native)
      const reloadPage = vi.fn()
      expect(reloadForStaleChunk(ordinary, reloadPage, storageMock())).toBe(false)
      expect(reloadPage).not.toHaveBeenCalled()
      expect(otaMocks.otaRevertToLastSuccessful).not.toHaveBeenCalled()
    }
  })

  it('never reports health from a crashed render', async () => {
    const { RootErrorBoundary } = await import('../src/main')

    function Throws(): ReactNode {
      throw staleChunkError()
    }

    render(
      <RootErrorBoundary reloadPage={vi.fn()} chunkReloadStorage={storageMock()}>
        <Throws />
      </RootErrorBoundary>,
    )

    // The boundary renders a polished "failed to load" screen. That is a rendered screen by any
    // naive definition, and treating it as one would let every broken bundle certify itself.
    expect(otaMocks.markRealScreen).not.toHaveBeenCalled()
  })
})
