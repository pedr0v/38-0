import { useEffect, useState, type RefObject } from 'react'
import { isNativeExperience } from './native'
import { remoteFlag, remoteFlagResolved, remoteFlagsReady } from './remoteFlags'

// What fills the paper inserts of this page load: AdSense, or the draw between the member call and
// Estalo (`paper_insert_estalo`). `waiting` is a new device whose first answer is still on its way:
// the AdSense script brings floating formats that never leave the page, so it cannot load before.

export type InsertSource = 'waiting' | 'adsense' | 'drawn'

// The flags are asked for at the load event of the page. An answer that takes longer than this is
// for the next page load: the first read pins the flag.
const FLAG_WAIT_MS = 5_000

const readSource = (): InsertSource => remoteFlag('paper_insert_estalo') ? 'drawn' : 'adsense'

function sourceNow(): InsertSource {
  if (isNativeExperience()) return 'adsense'
  return remoteFlagResolved('paper_insert_estalo') ? readSource() : 'waiting'
}

/**
 * `box`: the element that holds the room of the insert while it waits. `reserved` is the height it
 * had then, for AdSense to start from. With `asked` off the flag is not read: a read counts the
 * visitor in it.
 */
export function useInsertSource(box?: RefObject<HTMLElement | null>, asked = true): { source: InsertSource; reserved?: number } {
  const [state, setState] = useState<{ source: InsertSource; reserved?: number }>(() => ({ source: asked ? sourceNow() : 'waiting' }))
  const waiting = asked && state.source === 'waiting'
  useEffect(() => {
    if (!waiting) return
    let live = true
    void remoteFlagsReady(FLAG_WAIT_MS).then(() => {
      if (live) setState({ source: readSource(), reserved: box?.current?.offsetHeight || undefined })
    })
    return () => { live = false }
  }, [waiting, box])
  return state
}
