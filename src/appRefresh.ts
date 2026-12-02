// The data of the screen on view, loaded again on demand (mobile rework, phase 5): the pull to
// refresh of Multi and Passaporte, and "Tentar" on the "sem conexão" bar. A screen registers its
// loader while it is mounted (useAppRefresh); refreshScreens() runs every registered loader and
// resolves when all of them settled. A loader that throws counts as settled: nothing here throws.

import { useEffect, useRef } from 'react'

export type ScreenLoader = () => unknown

const loaders = new Set<{ current: ScreenLoader | null }>()

/** Registers the loader of a screen while it is mounted. `null` registers nothing. */
export function useAppRefresh(loader: ScreenLoader | null): void {
  const ref = useRef<ScreenLoader | null>(loader)
  useEffect(() => { ref.current = loader })
  const active = loader !== null
  useEffect(() => {
    if (!active) return
    const entry = ref
    loaders.add(entry)
    return () => { loaders.delete(entry) }
  }, [active])
}

/** True when a mounted screen can load its data again. */
export function screensCanRefresh(): boolean {
  for (const entry of loaders) if (entry.current) return true
  return false
}

/** Loads the data of the mounted screens again. */
export async function refreshScreens(): Promise<void> {
  const runs = [...loaders].map(async (entry) => {
    try {
      await entry.current?.()
    } catch {
      // A failed load shows its own state; the refresh is over all the same.
    }
  })
  await Promise.all(runs)
}

// Test helper.
export function resetAppRefreshForTests(): void {
  loaders.clear()
}
