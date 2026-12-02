// The transitions of the app shell: a push and a pop slide, a tab switch fades. They run on the View
// Transitions API (the WebView of iOS 18+, Chrome on Android); a browser without it, and a player
// who asked for reduced motion, get the new screen at once. The animations are in
// src/components/appShell/AppShell.css, keyed by the `data-shell-transition` of <html>.
//
// The browser takes the picture of the old screen one frame after the call, and only then runs
// the update. So the update is late by a frame: `flushShellTransition` runs a waiting update at
// once, and every new step calls it first, so two steps never apply out of order.

import { flushSync } from 'react-dom'
import type { ShellMove } from './appShellNav'

type ViewTransitionLike = { finished: Promise<unknown>; ready?: Promise<unknown> }
type StartViewTransition = (update: () => void) => ViewTransitionLike

// The update of a step runs at most this long after the step, with or without the browser.
export const UPDATE_DEADLINE_MS = 400
// How long a step waits for the code of its screen before it starts the animation anyway.
export const READY_WAIT_MS = 250

let waiting: { serial: number; update: () => void } | null = null
let lastSerial = 0
// The side rail of the desktop changes screens at once: a page of a site does not slide.
let motion = true

/** Turns the animations of the steps on or off. Off, every step applies its update at once. */
export function setShellMotion(on: boolean): void {
  motion = on
}

function startViewTransition(): StartViewTransition | null {
  if (typeof document === 'undefined') return null
  const start = (document as Document & { startViewTransition?: StartViewTransition }).startViewTransition
  return typeof start === 'function' ? start.bind(document) : null
}

/** True for a player who asked the system for reduced motion. */
export function reducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** Runs the update of a step that is still waiting for its frame. */
export function flushShellTransition(): void {
  const step = waiting
  waiting = null
  step?.update()
}

/**
 * Applies `update` (the state of the next screen) with the animation of `move`. Without an
 * animation the update runs before this returns, as a plain state change does.
 *
 * `ready` is the code of the next screen still loading: the animation waits for it, up to
 * READY_WAIT_MS, so the slide brings the screen in and not its loading line.
 */
export function runShellTransition(move: ShellMove, update: () => void, ready?: Promise<unknown> | null): void {
  flushShellTransition()
  const start = move === 'none' || !motion || reducedMotion() ? null : startViewTransition()
  if (!start) {
    update()
    return
  }
  const root = document.documentElement
  const serial = ++lastSerial
  waiting = { serial, update }
  // A later step owns the attribute by then: only the last one removes it.
  const clear = () => {
    if (lastSerial === serial) delete root.dataset.shellTransition
  }
  const begin = () => {
    // A later step, or the deadline, has applied the update already.
    if (waiting?.serial !== serial) return
    root.dataset.shellTransition = move
    try {
      const transition = start(() => {
        if (waiting?.serial !== serial) return
        waiting = null
        // The picture of the new screen is taken when this returns: React has to commit inside it.
        flushSync(update)
      })
      transition.finished.then(clear, clear)
      // A later step skips this transition, and the browser rejects its `ready`. The update of
      // the step ran all the same: without this the page reports an error nobody can act on.
      transition.ready?.catch(() => {})
    } catch {
      // A browser that refuses the transition still gets the screen.
      if (waiting?.serial === serial) flushShellTransition()
      clear()
    }
  }
  // The update must never depend on the browser calling back: a WebView that drops the callback
  // still shows the screen.
  setTimeout(() => {
    if (waiting?.serial === serial) flushShellTransition()
  }, UPDATE_DEADLINE_MS)
  if (!ready) {
    begin()
    return
  }
  ready.then(begin, begin)
  setTimeout(begin, READY_WAIT_MS)
}
