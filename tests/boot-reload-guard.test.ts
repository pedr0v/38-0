// @vitest-environment jsdom
// Two guards reload the page for a file that does not load: the inline script of index.html (the
// entry and its static imports) and reloadForStaleChunk (dynamic imports). These tests run the real
// inline script next to the real module code, over page loads that share one sessionStorage.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOOT_RELOAD_STORAGE_KEY,
  CHUNK_RELOAD_STORAGE_KEY,
  clearBootReload,
  reloadForStaleChunk,
} from '../src/lazyScreen'

const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8')
const bootGuard = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(([, code]) => code)
  .filter((code) => code.includes("target.tagName !== 'SCRIPT'"))

const ENTRY = '/assets/index-a1.js'
type Load = 'ok' | 'entry-fails' | 'chunk-fails'

function moduleScript(src: string) {
  const script = document.createElement('script')
  script.type = 'module'
  script.setAttribute('src', src)
  return script
}

/** Runs the inline script on a fresh page. `fail` is the error event of a script of that page. */
function openPage() {
  const listeners: ((event: { target: unknown }) => void)[] = []
  const replace = vi.fn()
  const page = { addEventListener: (_type: string, listener: (typeof listeners)[number]) => { listeners.push(listener) } }
  new Function('window', 'location', bootGuard[0])(page, { href: 'https://38zero.com.br/', replace })
  return {
    replace,
    fail: (src: string) => listeners.forEach((listener) => listener({ target: moduleScript(src) })),
  }
}

/** One page load. Returns whether the page reloaded itself. */
function loadPage(load: Load): boolean {
  const { replace, fail } = openPage()
  if (load === 'entry-fails') {
    fail(ENTRY)
    return replace.mock.calls.length > 0
  }
  clearBootReload() // what src/main.tsx does first (tests/root-error-boundary.test.tsx checks it)
  if (load === 'ok') return false
  const reload = vi.fn()
  reloadForStaleChunk(new TypeError('Failed to fetch dynamically imported module: /assets/dist-x.js'), reload, sessionStorage, 'release-a')
  return reload.mock.calls.length > 0
}

/** Loads the page until it stops reloading itself, at most 20 times. */
function countLoads(loadAt: (index: number) => Load): number {
  let loads = 0
  while (loads < 20) if (!loadPage(loadAt(loads++))) break
  return loads
}

afterEach(() => {
  sessionStorage.clear()
  document.body.innerHTML = ''
})

describe('inline boot guard of index.html', () => {
  it('is a single inline script', () => {
    expect(bootGuard).toHaveLength(1)
  })

  it('reloads once while the entry keeps failing', () => {
    expect(countLoads(() => 'entry-fails')).toBe(2)
    expect(sessionStorage.getItem(BOOT_RELOAD_STORAGE_KEY)).toBe('1')
  })

  it('recovers again when the entry fails a second time later in the same tab', () => {
    const failsOnce = (index: number): Load => (index === 0 ? 'entry-fails' : 'ok')
    expect(countLoads(failsOnce)).toBe(2)
    expect(countLoads(failsOnce)).toBe(2)
  })

  it('stops when the entry and a chunk fail on alternate loads', () => {
    // Each guard spends its own reload: entry, chunk, entry, then the chunk has none left.
    expect(countLoads((index) => (index % 2 ? 'chunk-fails' : 'entry-fails'))).toBe(4)
  })

  it('leaves the reload of a failing chunk spent when the entry runs', () => {
    expect(countLoads(() => 'chunk-fails')).toBe(2)
    expect(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBe('release-a')
  })

  it.each(['https://extension.example/assets/inject.js', '//extension.example/assets/inject.js', '/ph.js'])(
    'ignores a module script that is not part of the boot: %s',
    (src) => {
      const { replace, fail } = openPage()
      fail(src)
      expect(replace).not.toHaveBeenCalled()
      expect(sessionStorage.getItem(BOOT_RELOAD_STORAGE_KEY)).toBeNull()
    },
  )

  it('reloads for the entry of the dev server', () => {
    const { replace, fail } = openPage()
    fail('/src/main.tsx')
    expect(replace).toHaveBeenCalledTimes(1)
  })
})

describe('clearBootReload', () => {
  it('lets the entry run when storage is blocked', () => {
    const blocked = () => { throw new DOMException('denied', 'SecurityError') }
    expect(() => clearBootReload({ getItem: blocked, setItem: blocked, removeItem: blocked })).not.toThrow()
    expect(() => clearBootReload(null)).not.toThrow()
  })
})
