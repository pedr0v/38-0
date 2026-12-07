import { lazy, type ComponentType } from 'react'
import { isNativeApp } from './native'
import { otaRevertToLastSuccessful } from './ota'

export const CHUNK_RELOAD_STORAGE_KEY = '38-0:chunk-reload'

const DYNAMIC_IMPORT_ERROR_PATTERN =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|importing binding name\s+['"][^'"\r\n]+['"]\s+is not found\b|the requested module\s+['"][^'"\r\n]+['"]\s+does not provide an export named\s+['"][^'"\r\n]+['"]|import not found:\s*(?:['"][^'"\r\n]+['"]|[\w$]+)|ambiguous indirect export\b/i

export type ChunkReloadStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function browserChunkReloadStorage(): ChunkReloadStorage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

export function isStaleChunkLoadError(error: unknown): boolean {
  if (typeof error === 'string') return DYNAMIC_IMPORT_ERROR_PATTERN.test(error)
  if (!error || typeof error !== 'object') return false
  const { name, message } = error as { name?: unknown; message?: unknown }
  return name === 'ChunkLoadError' ||
    (typeof message === 'string' && DYNAMIC_IMPORT_ERROR_PATTERN.test(message))
}

export function reloadForStaleChunk(
  error: unknown,
  reloadPage: () => void = () => location.reload(),
  storage: ChunkReloadStorage | null = browserChunkReloadStorage(),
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
  if (!storage) return false
  try {
    if (storage.getItem(CHUNK_RELOAD_STORAGE_KEY)) return false
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, '1')
  } catch {
    return false
  }
  reloadPage()
  return true
}

function clearChunkReloadFlag(
  storage: ChunkReloadStorage | null = browserChunkReloadStorage(),
): void {
  try {
    storage?.removeItem(CHUNK_RELOAD_STORAGE_KEY)
  } catch {
    // Storage can be unavailable in privacy modes; a successful render needs no recovery.
  }
}

// The code of a lazy component, by component: `preloadLazy` asks for it ahead of the render.
const lazyLoads = new WeakMap<object, { loaded: () => boolean; preload: () => Promise<void> }>()

// Match React.lazy’s constraint so every screen keeps its own inferred props.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithChunkRecovery<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
) {
  let loaded: { default: T } | null = null
  let pending: Promise<{ default: T }> | null = null
  const loadOnce = () => {
    pending ??= load().then(
      (module) => {
        clearChunkReloadFlag()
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
