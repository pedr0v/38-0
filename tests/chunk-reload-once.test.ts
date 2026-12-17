// @vitest-environment jsdom
// The automatic reload for a chunk that does not load happens at most once per page version.
// Before, any lazy screen that loaded cleared the one-shot flag, so a chunk that kept failing (the
// login client, blocked or flaky) reloaded the page again on every load.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHUNK_RELOAD_STORAGE_KEY,
  chunkReloadPageVersion,
  isStaleChunkLoadError,
  lazyWithChunkRecovery,
  preloadLazy,
  reloadForStaleChunk,
  type ChunkReloadStorage,
} from '../src/lazyScreen'

const chunkError = () => new TypeError('Failed to fetch dynamically imported module: https://38zero.com.br/assets/dist-x.js')

function memoryStorage() {
  const values = new Map<string, string>()
  const storage: ChunkReloadStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
    removeItem: (key) => { values.delete(key) },
  }
  return { storage, values }
}

function moduleScript(src: string) {
  const script = document.createElement('script')
  script.type = 'module'
  script.setAttribute('src', src)
  document.head.append(script)
  return script
}

afterEach(() => {
  document.head.querySelectorAll('script[type="module"]').forEach((script) => script.remove())
  sessionStorage.clear()
})

describe('chunkReloadPageVersion', () => {
  it('changes with the module scripts the page booted from', () => {
    const bootstrap = moduleScript('/assets/career-bootstrap-a1.js')
    const entry = moduleScript('/assets/index-a1.js')
    const before = chunkReloadPageVersion()
    expect(before).toContain('/assets/index-a1.js')

    entry.setAttribute('src', '/assets/index-b2.js')
    expect(chunkReloadPageVersion()).not.toBe(before)

    // A reload that gets the same release back is the same version.
    entry.setAttribute('src', '/assets/index-a1.js')
    expect(chunkReloadPageVersion()).toBe(before)
    expect(bootstrap.isConnected).toBe(true)
  })

  it('ignores a module script the release did not publish', () => {
    moduleScript('/assets/index-a1.js')
    const before = chunkReloadPageVersion()

    moduleScript('https://extension.example/inject.js?t=1')

    expect(chunkReloadPageVersion()).toBe(before)
  })
})

describe('reloadForStaleChunk', () => {
  it('reloads once per page version, however many times the chunk fails', () => {
    const { storage, values } = memoryStorage()
    const reload = vi.fn()

    expect(reloadForStaleChunk(chunkError(), reload, storage, 'release-a')).toBe(true)
    expect(values.get(CHUNK_RELOAD_STORAGE_KEY)).toBe('release-a')
    for (let attempt = 0; attempt < 5; attempt++) {
      expect(reloadForStaleChunk(chunkError(), reload, storage, 'release-a')).toBe(false)
    }
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('gives the page a new reload after a deploy replaced its release', () => {
    const { storage, values } = memoryStorage()
    const reload = vi.fn()

    reloadForStaleChunk(chunkError(), reload, storage, 'release-a')
    expect(reloadForStaleChunk(chunkError(), reload, storage, 'release-b')).toBe(true)
    expect(values.get(CHUNK_RELOAD_STORAGE_KEY)).toBe('release-b')
    expect(reloadForStaleChunk(chunkError(), reload, storage, 'release-b')).toBe(false)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('does not count the flag a tab kept from before this change as this version’s reload', () => {
    const { storage } = memoryStorage()
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, '1')
    const reload = vi.fn()

    expect(reloadForStaleChunk(chunkError(), reload, storage, 'release-a')).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('leaves an ordinary error alone', () => {
    const { storage, values } = memoryStorage()
    const reload = vi.fn()

    expect(reloadForStaleChunk(new TypeError('x.map is not a function'), reload, storage, 'release-a')).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    expect(values.size).toBe(0)
  })
})

describe('lazyWithChunkRecovery', () => {
  it('keeps the spent reload when another screen loads fine', async () => {
    moduleScript('/assets/index-a1.js')
    sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, chunkReloadPageVersion())
    const Screen = lazyWithChunkRecovery(async () => ({ default: () => null }))

    await preloadLazy(Screen)

    expect(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBe(chunkReloadPageVersion())
  })

  it('stops after one reload when every page load renders a screen and then a chunk fails', async () => {
    // The production loop: the home screen loads, the login client chunk does not, the page
    // reloads, and the same thing happens on the next load of the same release.
    moduleScript('/assets/index-a1.js')
    const reload = vi.fn()
    for (let pageLoad = 0; pageLoad < 4; pageLoad++) {
      const Home = lazyWithChunkRecovery(async () => ({ default: () => null }))
      await preloadLazy(Home)
      reloadForStaleChunk(chunkError(), reload)
    }
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

// Two errors of an old release that a reload cures, in the exact words the browsers give.
// Firefox: a module of the new release that no longer exports what one of the old release imports.
const FIREFOX_MISSING_EXPORT = "The requested module 'https://38zero.com.br/assets/match-b2.js' doesn't provide an export named: 'MatchScreen'"
// Vite's preload, in every engine: the stylesheet of a lazy screen whose hash the deploy changed.
const STALE_SCREEN_CSS = 'Unable to preload CSS for /assets/Season-a1b2c3.css'

describe('errors of an old release', () => {
  it.each([
    ['Firefox missing export', new SyntaxError(FIREFOX_MISSING_EXPORT)],
    ['stale screen stylesheet', new Error(STALE_SCREEN_CSS)],
  ])('reads %s as an old release', (_case, error) => {
    expect(isStaleChunkLoadError(error)).toBe(true)
    expect(isStaleChunkLoadError(error.message)).toBe(true)
  })

  it.each([
    // Only the site's own files: a stylesheet elsewhere says nothing about this release.
    'Unable to preload CSS for https://cdn.example.com/assets/x.css',
    'Unable to preload CSS for /fonts/inter.css',
    'Unable to preload CSS for /assets/',
    // The Firefox form needs its colon; the Chromium form has none.
    "The requested module './x.js' doesn't provide an export named 'y'",
    "The requested module './x.js' does not provide an export named: 'y'",
    'Unable to preload the stylesheet',
  ])('leaves %s alone', (message) => {
    expect(isStaleChunkLoadError(new Error(message))).toBe(false)
  })

  it.each([
    ['Firefox missing export', () => new SyntaxError(FIREFOX_MISSING_EXPORT)],
    ['stale screen stylesheet', () => new Error(STALE_SCREEN_CSS)],
  ])('reloads once per page version for %s, and stops when the file stays gone', (_case, error) => {
    const { storage } = memoryStorage()
    const reload = vi.fn()

    expect(reloadForStaleChunk(error(), reload, storage, 'release-a')).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
    // The reload got the same release back and the file is still a 404: the error screen stays.
    expect(reloadForStaleChunk(error(), reload, storage, 'release-a')).toBe(false)
    expect(reloadForStaleChunk(error(), reload, storage, 'release-a')).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
    // A later deploy in the same tab gets its own reload.
    expect(reloadForStaleChunk(error(), reload, storage, 'release-b')).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })
})
