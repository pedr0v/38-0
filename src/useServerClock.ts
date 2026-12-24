import { useCallback, useEffect, useState } from 'react'
import { serverClockOffsetMs, serverMoment, subscribeServerClock } from './serverClock'

export interface ClockReading {
  /** The clock of the device, for the functions that apply the offset themselves (competitionAccess). */
  now: number
  /** The same moment on the clock of the server: the one that says which Daily is open. */
  serverTime: number
}

function read(): ClockReading {
  const now = Date.now()
  return { now, serverTime: serverMoment(now) }
}

/**
 * The time a screen was drawn with. It stays put until `refresh`, and moves by itself when the app
 * learns the time of the server or sees the clock of the device corrected.
 */
export function useServerClock(): ClockReading & { refresh: () => void } {
  const [reading, setReading] = useState(read)
  const refresh = useCallback(() => setReading(read()), [])
  useEffect(() => {
    const unsubscribe = subscribeServerClock(refresh)
    // An answer that landed between the first render and this effect.
    setReading((current) => (current.serverTime - current.now === serverClockOffsetMs() ? current : read()))
    return unsubscribe
  }, [refresh])
  return { ...reading, refresh }
}
