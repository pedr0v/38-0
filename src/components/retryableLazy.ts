import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

// Forgets each failed import, so the next mount of its component imports it again.
const failedImports = new Set<() => void>()

/**
 * Lets every lazy component made by `retryableLazy` whose import failed try again on its next
 * mount. A match calls it when it starts, and again when the player picks 3D, so a failure stays
 * with the match it happened in and never with the page.
 */
export function retryFailedImports() {
  for (const forget of failedImports) forget()
  failedImports.clear()
}

/**
 * A lazy component whose failed import can be tried again. React keeps whatever a `lazy()` resolved
 * to, so turning a failed `import()` into a stand-in component would keep that stand-in, and the 3D
 * off, until the page reloads. The returned function hands out the same lazy component (pending,
 * loaded, or failed until `retryFailedImports`) and a fresh one after a retry.
 *
 * It never reloads the page or reverts an OTA bundle (`reloadForStaleChunk` is for screens): the
 * caller is in the middle of a match, and the stand-in lets it carry on.
 */
// Match React.lazy's constraint so each component keeps its own inferred props.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function retryableLazy<T extends ComponentType<any>>(
  load: () => Promise<T>,
  unavailable: T,
  warning: string,
): () => LazyExoticComponent<T> {
  let current: LazyExoticComponent<T> | null = null
  return () => {
    if (current) return current
    const component = lazy(() => load().then(
      loaded => ({ default: loaded }),
      (error: unknown) => {
        console.warn(warning, error)
        failedImports.add(() => { if (current === component) current = null })
        return { default: unavailable }
      },
    ))
    current = component
    return component
  }
}
