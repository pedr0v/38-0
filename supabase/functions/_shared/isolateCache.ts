// A one-value cache that lives as long as the Edge isolate. Each isolate keeps its own copy, so
// two isolates can serve values up to `ttlMs` apart. Use it only for public reads that tolerate
// that staleness.
//
// Concurrent callers share one load. A load that fails is not cached: the next call retries.
export type IsolateTtlCache<T> = {
  get(load: () => Promise<T>): Promise<T>
  clear(): void
}

export function createIsolateTtlCache<T>(ttlMs: number, now: () => number = Date.now): IsolateTtlCache<T> {
  let entry: { expiresAt: number; value: Promise<T> } | null = null
  return {
    get(load) {
      const at = now()
      if (entry && entry.expiresAt > at) return entry.value
      const current = { expiresAt: at + ttlMs, value: load() }
      entry = current
      current.value.catch(() => {
        if (entry === current) entry = null
      })
      return current.value
    },
    clear() {
      entry = null
    },
  }
}
