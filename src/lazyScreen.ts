import { lazy } from 'react'
import { isNativeApp } from './native'
import { otaRevertToLastSuccessful } from './ota'

// Holds the version of the page that already spent its automatic reload (see chunkReloadPageVersion).
export const CHUNK_RELOAD_STORAGE_KEY = '38-0:chunk-reload'
// Set by the inline script of index.html when a boot script fails and the page reloads for it.
export const BOOT_RELOAD_STORAGE_KEY = '38-0:boot-reload'

// The words each engine uses for a file of this release that the server no longer has, or that
// came back from another release: a missing chunk, a module without the export this one asks for
// (Chromium "does not provide an export named 'x'", Firefox "doesn't provide an export named: 'x'"),
// and the stylesheet of a lazy screen that Vite's preload could not load (only under /assets/).
const DYNAMIC_IMPORT_ERROR_PATTERN =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|importing binding name\s+['"][^'"\r\n]+['"]\s+is not found\b|the requested module\s+['"][^'"\r\n]+['"]\s+(?:does not provide an export named|doesn't provide an export named:)\s+['"][^'"\r\n]+['"]|import not found:\s*(?:['"][^'"\r\n]+['"]|[\w$]+)|ambiguous indirect export\b|unable to preload css for \/assets\/[^\s'"]+\.css\b/i

export type ChunkReloadStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function browserChunkReloadStorage(): ChunkReloadStorage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

/**
 * Called once the entry runs: every file it imports statically has loaded, so the next boot failure
 * in this tab is a new one and gets its own reload.
 */
export function clearBootReload(storage: ChunkReloadStorage | null = browserChunkReloadStorage()) {
  try {
    storage?.removeItem(BOOT_RELOAD_STORAGE_KEY)
  } catch {
    // Storage is blocked, so the inline script could not have set the key either.
  }
}

export function isStaleChunkLoadError(error: unknown): boolean {
  if (typeof error === 'string') return DYNAMIC_IMPORT_ERROR_PATTERN.test(error)
  if (!error || typeof error !== 'object') return false
  const { name, message } = error as { name?: unknown; message?: unknown }
  return name === 'ChunkLoadError' ||
    (typeof message === 'string' && DYNAMIC_IMPORT_ERROR_PATTERN.test(message))
}

/**
 * Which release this page runs: the build commit plus the module scripts it booted from. The
 * published HTML only declares the career bootstrap, which appends the real entry, so the hashed
 * entry is among them by the time any chunk can fail. A deploy changes the hashes; a reload that
 * gets the same release back does not. Only /assets/ counts: a script injected by an extension may
 * change its address on every load, which would make every load a new version.
 */
export function chunkReloadPageVersion(): string {
  const sha = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : ''
  let scripts: string[] = []
  try {
    scripts = typeof document === 'undefined'
      ? []
      : Array.from(document.querySelectorAll('script[type="module"][src^="/assets/"]'), (script) => script.getAttribute('src') ?? '')
  } catch {
    // No document to read: the build commit alone still tells releases apart.
  }
  return [sha, ...scripts].join(' ')
}

export function reloadForStaleChunk(
  error: unknown,
  reloadPage: () => void = () => location.reload(),
  storage: ChunkReloadStorage | null = browserChunkReloadStorage(),
  pageVersion: string = chunkReloadPageVersion(),
): boolean {
  if (!isStaleChunkLoadError(error)) return false
  // Native is handled first, and deliberately INSIDE the body rather than in the reloadPage
  // default: this function is called both from lazyWithChunkRecovery (defaults only) and from
  // RootErrorBoundary with an injected reloadPage, and a branch living in the default would be
  // silently bypassed by the second caller.
  //
  // On the web a reload cures a stale chunk, because the server is already serving the new deploy.
  // Under OTA the broken bundle is local, so a reload re-serves the identical missing chunk and the
  // player is stuck on the error screen with no CDN to purge. Reverting to the last bundle that
  // actually worked is the only exit.
  //
  // The sessionStorage one-shot guard is skipped on purpose: it exists to stop reload loops against
  // the same bundle, whereas a revert swaps in a different one. Consuming that flag here would let
  // a device that already spent its single reload get no revert at all.
  if (isNativeApp()) {
    void otaRevertToLastSuccessful()
    return true
  }
  // At most one reload per page version. A chunk that is gone because a deploy replaced this
  // release comes back under the new release after the reload, which then has a version of its
  // own: a later deploy in the same tab gets its reload too. A chunk that fails for any other reason
  // (a blocked or flaky file, like the login client) fails again on the same version, and the page
  // stays put. The flag is never cleared on a successful load: another screen loading fine says
  // nothing about the chunk that failed, and clearing it there re-armed the reload on every page
  // load, a loop.
  if (!storage) return false
  try {
    if (storage.getItem(CHUNK_RELOAD_STORAGE_KEY) === pageVersion) return false
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, pageVersion)
  } catch {
    return false
  }
  reloadPage()
  return true
}

// The code of a lazy component, by component: `preloadLazy` asks for it ahead of the render.
const lazyLoads = new WeakMap<object, { loaded: () => boolean; preload: () => Promise<void> }>()

// The component types React.lazy accepts, read from its own signature so every screen keeps its
// own inferred props.
export type LazyComponentType = Awaited<ReturnType<Parameters<typeof lazy>[0]>>['default']

export function lazyWithChunkRecovery<T extends LazyComponentType>(
  load: () => Promise<{ default: T }>,
) {
  let loaded: { default: T } | null = null
  let pending: Promise<{ default: T }> | null = null
  const loadOnce = () => {
    pending ??= load().then(
      (module) => {
        loaded = module
        return module
      },
      (error: unknown) => {
        reloadForStaleChunk(error)
        throw error
      },
    )
    return pending
  }
  // React suspends on the promise of a lazy component even when its code is already in memory,
  // and shows the loading line for a moment. A component whose code `preloadLazy` already brought
  // answers inside `then`, so its first render shows the component itself.
  const component = lazy(() => {
    const module = loaded
    if (!module) return loadOnce()
    return { then: (resolve: (value: { default: T }) => void) => { resolve(module) } } as unknown as Promise<{ default: T }>
  })
  lazyLoads.set(component, { loaded: () => loaded !== null, preload: () => loadOnce().then(() => {}, () => {}) })
  return component
}

export function preloadLazy(component: object): Promise<void> | undefined {
  const entry = lazyLoads.get(component)
  if (entry && !entry.loaded()) return entry.preload()
}
