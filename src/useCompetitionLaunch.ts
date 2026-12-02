// Re-renders a screen at the moment a competition opens (src/competitionLaunch.ts): the start of the
// next engine version, or the answer of the store binary.

import { useSyncExternalStore } from 'react'
import { activeEngineVersion, engineVersionStartsAtMs } from './engineSchedule'
import { nativeBinaryVersion, subscribeNativeBinaryVersion } from './nativeBinary'
import { serverNow } from './serverClock'

// setTimeout takes at most 2^31 - 1 ms (about 24.8 days).
const MAX_TIMER_MS = 2_147_483_647

function subscribe(listener: () => void): () => void {
  const unsubscribeBinary = subscribeNativeBinaryVersion(listener)
  let timer: ReturnType<typeof setTimeout> | null = null
  // Wake up when the next engine version starts. The server can move the moment
  // (noteServerEngineSchedule), so each wake-up reads it again.
  const arm = () => {
    const wait = engineVersionStartsAtMs() - serverNow()
    if (wait <= 0) return
    timer = setTimeout(() => {
      timer = null
      listener()
      arm()
    }, Math.min(wait + 250, MAX_TIMER_MS))
  }
  arm()
  return () => {
    unsubscribeBinary()
    if (timer) clearTimeout(timer)
  }
}

const snapshot = (): string => `${activeEngineVersion()}|${nativeBinaryVersion() ?? ''}`

/**
 * Re-renders the component when a competition opens: the start of the next engine version, or the
 * answer of the store binary. The value only identifies the state; ask leagueIsLive for a league.
 */
export function useCompetitionLaunch(): string {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
