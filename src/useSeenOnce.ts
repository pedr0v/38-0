import { useCallback, useEffect, useRef, type RefCallback } from 'react'

const HALF = 0.5
// The points the browser reports a crossing of. The ones below one half serve a box taller than
// two screens, which never has half of itself on screen: a box of N screens fills half of the
// screen while between 0.5/N and 1/N of it shows, and the steps below 0.1 halve so that one of them
// falls in that range up to 80 screens. 0 reports the box entering and leaving the screen.
const STEPS = [0, 0.0125, 0.025, 0.05, 0.1, 0.2, 0.3, 0.4, HALF]

/** Half of the box is in the viewport, or the box fills half of the viewport. */
function onScreen(entry: IntersectionObserverEntry): boolean {
  if (!entry.isIntersecting) return false
  if (entry.intersectionRatio >= HALF) return true
  const viewport = entry.rootBounds?.height
  const shown = entry.intersectionRect?.height
  return !!viewport && !!shown && shown >= viewport * HALF
}

/**
 * A ref for an element whose first time on screen is an event: `onSeen` runs once per mount of the
 * caller, when the element is really in the viewport. An element without a box (inside a `hidden`
 * panel) is not on screen, so a folded section sends nothing until it is open and scrolled to.
 * Where IntersectionObserver does not exist (old browsers, jsdom) nothing is sent, and nothing
 * here ever throws.
 */
export function useSeenOnce<T extends Element>(onSeen: () => void): RefCallback<T> {
  const seen = useRef(false)
  const latest = useRef(onSeen)
  useEffect(() => { latest.current = onSeen })
  return useCallback((node: T | null) => {
    if (!node || seen.current || typeof IntersectionObserver === 'undefined') return
    try {
      const observer = new IntersectionObserver((entries) => {
        if (seen.current || !entries.some(onScreen)) return
        seen.current = true
        observer.disconnect()
        latest.current()
      }, { threshold: STEPS })
      observer.observe(node)
      return () => observer.disconnect()
    } catch {
      // An observer the browser refuses is an event that is not sent, never a broken page.
    }
  }, [])
}
