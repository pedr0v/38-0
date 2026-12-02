export interface SingleFlightLock {
  current: boolean
}

export function acquireSingleFlight(lock: SingleFlightLock): (() => void) | null {
  if (lock.current) return null
  lock.current = true
  let released = false
  return () => {
    if (released) return
    released = true
    lock.current = false
  }
}
