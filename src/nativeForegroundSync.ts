// iOS reports "active" after every notification banner pulled down, Control Center, system alert or app
// switch, so one device can come back many times a minute without the membership having changed.

const NATIVE_FOREGROUND_SYNC_INTERVAL_MS = 60_000

/**
 * Limits the syncs of one account to one per interval. Returns the handler of the app state changes and
 * the call that ends it (sign-out, account switch).
 *
 * A return inside the interval is not lost: one sync waits for its end, and leaving the app cancels it,
 * because the next return asks again. `cannotWait` is read once per return that could sync: true syncs
 * at once (a purchase in progress, the way back from the store).
 */
export function nativeForegroundSync(sync: () => Promise<void>, cannotWait: () => boolean) {
  let lastStartedAt: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let returnedWhileRunning = false
  let stopped = false

  const cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    returnedWhileRunning = false
  }

  const run = () => {
    cancel()
    lastStartedAt = Date.now()
    running = true
    void sync().finally(() => {
      running = false
      if (returnedWhileRunning) onReturn()
    })
  }

  const onReturn = () => {
    if (running) {
      returnedWhileRunning = true
      return
    }
    cancel()
    const elapsed = lastStartedAt === null ? Infinity : Date.now() - lastStartedAt
    // A clock set back gives a negative time: it must not hold the sync for longer than the interval.
    if (cannotWait() || elapsed < 0 || elapsed >= NATIVE_FOREGROUND_SYNC_INTERVAL_MS) run()
    else timer = setTimeout(run, NATIVE_FOREGROUND_SYNC_INTERVAL_MS - elapsed)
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
