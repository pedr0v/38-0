// iOS reports "active" after every notification banner pulled down, Control Center, system alert or app
// switch, so one device can come back many times a minute without the membership having changed.

const NATIVE_FOREGROUND_SYNC_INTERVAL_MS = 60_000
// After a failed sync, doubled at each failure in a row up to the interval: a player who comes back
// without a connection waits little, and a server that keeps failing is not called in a burst.
const NATIVE_FOREGROUND_SYNC_RETRY_MS = 10_000
// Neither the store plugin nor the server call has a time limit of its own.
const NATIVE_FOREGROUND_SYNC_LIMIT_MS = 30_000

/**
 * Limits the syncs of one account to one per interval. Returns the handler of the app state changes and
 * the call that ends it (sign-out, account switch).
 *
 * A return inside the interval is not lost: one sync waits for its end, and leaving the app cancels it,
 * because the next return asks again. `cannotWait` is read once per return that could sync: true syncs
 * at once (a purchase in progress, the way back from the store), and if that sync fails the next return
 * syncs at once too, one time.
 *
 * `sync` answers whether it worked. A rejection or no answer within the limit counts as a failure, and
 * an answer that comes after the limit is ignored.
 */
export function nativeForegroundSync(sync: () => Promise<boolean>, cannotWait: () => boolean) {
  let lastStartedAt: number | null = null
  let failuresInARow = 0
  let retryAtOnce = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let returnedWhileRunning = false
  let stopped = false

  const cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    returnedWhileRunning = false
  }

  const run = (urgent: boolean) => {
    cancel()
    lastStartedAt = Date.now()
    running = true
    let ended = false
    const end = (synced: boolean) => {
      if (ended) return
      ended = true
      clearTimeout(limit)
      running = false
      failuresInARow = synced ? 0 : failuresInARow + 1
      retryAtOnce = urgent && !synced
      if (returnedWhileRunning) onReturn()
    }
    const limit = setTimeout(() => end(false), NATIVE_FOREGROUND_SYNC_LIMIT_MS)
    void sync().then(end, () => end(false))
  }

  const onReturn = () => {
    if (running) {
      returnedWhileRunning = true
      return
    }
    cancel()
    const interval = failuresInARow === 0
      ? NATIVE_FOREGROUND_SYNC_INTERVAL_MS
      : Math.min(NATIVE_FOREGROUND_SYNC_INTERVAL_MS, NATIVE_FOREGROUND_SYNC_RETRY_MS * 2 ** (failuresInARow - 1))
    const elapsed = lastStartedAt === null ? Infinity : Date.now() - lastStartedAt
    const urgent = cannotWait()
    // A clock set back gives a negative time: it must not hold the sync for longer than the interval.
    if (urgent || retryAtOnce || elapsed < 0 || elapsed >= interval) run(urgent)
    else timer = setTimeout(() => run(false), interval - elapsed)
  }

  return {
    onStateChange(isActive: boolean): void {
      if (stopped) return
      if (isActive) onReturn()
      else cancel()
    },
    stop(): void {
      stopped = true
      cancel()
    },
  }
}
