import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { forgetSheetPage } from './sheetPageHold'

// Where the page scroll goes when the app changes screen. The app is one document: without this a
// new screen inherits the scroll of the screen it replaced, so the season opened scrolled to the end
// of the draft, with its play button above the fold of a phone.
//
//  - A new screen (a click that goes forward, or "go home") opens at its top.
//  - Back and Forward return to where that history entry was left.
//
// The browser's own restoration runs against the page it is leaving (the next screen is not rendered
// yet), so it is turned off and each entry's position is kept here instead.

export interface ScreenScroll {
  /** Call before leaving the history entry `index`: remembers where the page is. */
  leave(index: number): void
  /** A Back/Forward step landed on the entry `index`: restore its position (the top when unknown). */
  traverse(index: number): void
  /** A history step that is a fresh start, not a return ("go home"): open at the top. */
  restart(): void
  /**
   * The app shell shows a screen it kept a position for (a tab, the entry under a pop): open at
   * `top`, and stay there while the screen settles. The screen mounts again and loads again: it
   * can be shorter than the position when it lands, drop to a loading line after it, or grow
   * above the fold and be moved by the browser's scroll anchoring. So for SETTLE_MS the page is
   * put back at `top` every time its height or its scroll changes, and after that, until
   * LAND_LIMIT_MS, every time its height changes (the data of a slow network). The first touch,
   * wheel, key or click ends it.
   */
  land(top: number): void
}

// How long `land` keeps the page at its position while the screen it landed on settles.
export const SCROLL_SETTLE_MS = 1500
// How long after landing a change of height still puts the page back: the time a screen is
// given to get its data. Past it, a page that grows is followed by the browser alone.
export const SCROLL_LAND_LIMIT_MS = 8000

function pageScrollY(): number {
  return typeof window === 'undefined' ? 0 : Math.round(window.scrollY || 0)
}

function pageHeight(): number {
  return document.documentElement.scrollHeight
}

function scrollPageTo(top: number): void {
  if (typeof window === 'undefined') return
  // A sheet whose text field has the focus keeps the page where it is (src/sheetPageHold.ts).
  // From here on the position is this screen's.
  forgetSheetPage()
  if (pageScrollY() === top) return
  window.scrollTo(0, top)
}

// What tells that the player took the page: a touch, the wheel, a key, a press of the mouse. And a
// click, because an activation by a screen reader or a switch reaches the page as a click alone,
// and a screen that answers it by moving the page (a match that starts at the top) must be obeyed.
const USER_SCROLL_EVENTS = ['touchstart', 'wheel', 'keydown', 'mousedown', 'click'] as const

// Keeps the page at `top` while the screen it landed on settles. Returns what stops it.
//
// Reaching `top` is not the end: a screen that renders, then shows its loading line, makes the
// page shorter than `top` after the position was reached, and the browser clamps the scroll. A
// change of height reaches the ResizeObserver; a clamp or an anchoring shift whose height ends
// the frame as it started reaches only the scroll event. Both put the page back.
//
// That is the first SETTLE_MS. A screen whose data takes longer is still on its loading line
// then (the Passaporte: one screen tall, nowhere to scroll to), or still to be moved by what
// arrives (the Multi lobby). So the page is watched until LAND_LIMIT_MS, with a narrower rule:
// only a change of height puts it back. A scroll on a page as tall as it was last seen is not
// the screen settling (a screen reader, the scroll bar, the screen itself), and ends the watch
// as a touch does.
function holdPageAt(top: number): () => void {
  if (typeof window === 'undefined' || top <= 0) return () => {}
  let observer: ResizeObserver | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  // Null during the first SETTLE_MS. Then the page as this last left it.
  let seen: { height: number; y: number } | null = null
  const stop = () => {
    observer?.disconnect()
    observer = null
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    window.removeEventListener('scroll', keep)
    for (const name of USER_SCROLL_EVENTS) window.removeEventListener(name, stop, true)
  }
  const keep = () => {
    if (seen) {
      const height = pageHeight()
      if (height === seen.height) {
        if (Math.abs(pageScrollY() - seen.y) > 1) stop()
        return
      }
      scrollPageTo(top)
      seen = { height, y: pageScrollY() }
      return
    }
    scrollPageTo(top)
  }
  const watch = () => {
    // A height that changed in this task has told nobody yet: put the page back before the
    // page as it is now is taken for the page as it was left.
    scrollPageTo(top)
    seen = { height: pageHeight(), y: pageScrollY() }
    timer = setTimeout(stop, SCROLL_LAND_LIMIT_MS - SCROLL_SETTLE_MS)
  }
  if (typeof ResizeObserver === 'function' && document.body) {
    observer = new ResizeObserver(keep)
    observer.observe(document.body)
  }
  window.addEventListener('scroll', keep, { passive: true })
  timer = setTimeout(watch, SCROLL_SETTLE_MS)
  for (const name of USER_SCROLL_EVENTS) window.addEventListener(name, stop, { capture: true, passive: true })
  return stop
}

/**
 * `view` names what is on screen (the screen, plus the campaign for a season: a rematch is a new
 * view). A change of `view` scrolls to the top unless a history step asked for a saved position.
 */
export function useScreenScroll(view: string): ScreenScroll {
  const positions = useRef(new Map<number, number>())
  // The position the next history step lands on; null when the last change was not a history step.
  const landing = useRef<number | null>(null)
  // True when the landing position is held while the screen settles (`land`).
  const settle = useRef(false)
  const stopSettling = useRef<() => void>(() => {})
  const [steps, setSteps] = useState(0)
  const shown = useRef({ view, steps })

  useEffect(() => {
    if (typeof history === 'undefined' || !('scrollRestoration' in history)) return
    try { history.scrollRestoration = 'manual' } catch { /* a browser that refuses keeps its own */ }
  }, [])

  useLayoutEffect(() => {
    const previous = shown.current
    if (previous.view === view && previous.steps === steps) return
    shown.current = { view, steps }
    const top = previous.steps !== steps ? landing.current ?? 0 : 0
    const wait = previous.steps !== steps && settle.current
    landing.current = null
    settle.current = false
    stopSettling.current()
    scrollPageTo(top)
    stopSettling.current = wait ? holdPageAt(top) : () => {}
  }, [view, steps])

  useEffect(() => () => stopSettling.current(), [])

  return useMemo<ScreenScroll>(() => ({
    leave(index) { positions.current.set(index, pageScrollY()) },
    traverse(index) {
      landing.current = positions.current.get(index) ?? 0
      setSteps((count) => count + 1)
    },
    restart() {
      landing.current = 0
      setSteps((count) => count + 1)
    },
    land(top) {
      landing.current = Math.max(0, Math.round(top))
      settle.current = true
      setSteps((count) => count + 1)
    },
  }), [])
}
