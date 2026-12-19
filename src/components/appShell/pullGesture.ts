// Pull to refresh (mobile rework, phase 5): the Multi lobby and the Passaporte tab of a phone load
// their data again when the player pulls the top of the page down. The gesture is read here; the
// chip that shows it is PullToRefresh.tsx. Only in the app shell of a phone and only for touch: with
// the shell off (or beside the rail of a desktop) no listener is added.
//
// A pull starts when the page is at its top at touchstart, the finger goes down, more down than
// sideways, no sheet or dialog is open, and the touch did not start in a box that scrolls by itself
// (a row of chips, a chat). The distance follows the finger at half its speed, up to PULL_MAX_PX;
// past PULL_ARM_PX the pull is armed (one light haptic). Released armed, the chip spins under the
// app header until `onRefresh` settles (refreshScreens by default), at least PULL_MIN_SPIN_MS.
// Released before, it goes back. The native overscroll is held only while a pull is on.

import { useEffect, useRef, useState } from 'react'
import { useAppShellPhone } from '../../appShell'
import { refreshScreens } from '../../appRefresh'
import { haptic } from '../../haptics'

/** The chip moves this much for each pixel of the finger. */
export const PULL_RESISTANCE = 0.5
/** The distance (after the resistance) that arms the refresh. */
export const PULL_ARM_PX = 64
/** The chip goes no lower. */
export const PULL_MAX_PX = 96
/** Where the chip rests while the data loads. */
export const PULL_REST_PX = 60
/** The spinner shows at least this long, so a fast answer still reads as a refresh. */
export const PULL_MIN_SPIN_MS = 400

export type PullPhase = 'idle' | 'pulling' | 'armed' | 'refreshing'

export interface PullState {
  phase: PullPhase
  /** How far the chip is pulled, in CSS pixels (after the resistance). */
  distance: number
}

const IDLE: PullState = { phase: 'idle', distance: 0 }

// An open sheet or dialog owns the gesture.
const BLOCKING = '.overlay-sheet, dialog[open]'

const scrolls = (value: string) => value === 'auto' || value === 'scroll'

/** The touch started in a box that scrolls by itself: sideways, or up and down inside the page. */
export function startsInScroller(target: EventTarget | null): boolean {
  let node = target instanceof Element ? target : null
  while (node && node !== document.body && node !== document.documentElement) {
    if (node instanceof HTMLElement) {
      const style = window.getComputedStyle(node)
      if (scrolls(style.overflowX) && node.scrollWidth > node.clientWidth) return true
      if (scrolls(style.overflowY) && node.scrollHeight > node.clientHeight) return true
    }
    node = node.parentElement
  }
  return false
}

function reducedMotion(): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** The turn of the arrow: with the finger, or flipped at once when the player asked for less motion. */
export function pullArrowTurn(state: PullState, reduced: boolean): number {
  if (reduced) return state.phase === 'armed' ? 180 : 0
  return Math.round(Math.min(1, state.distance / PULL_ARM_PX) * 180)
}

interface Gesture {
  x: number
  y: number
  pulling: boolean
  armed: boolean
  buzzed: boolean
}

export interface PullView extends PullState {
  /** The player asked for less motion: no spring, no spinning. */
  reduced: boolean
}

/**
 * Reads the pull of the page while the app shell of a phone is on. `onRefresh` loads the data again
 * (default: every screen registered with useAppRefresh).
 */
export function usePullToRefresh(onRefresh: () => unknown = refreshScreens): PullView {
  const active = useAppShellPhone()
  const [state, setState] = useState<PullState>(IDLE)
  const [reduced] = useState(reducedMotion)
  const refresh = useRef(onRefresh)
  useEffect(() => { refresh.current = onRefresh })
  // A refresh on its way: no new pull until it settles.
  const busy = useRef(false)

  useEffect(() => {
    if (!active || typeof document === 'undefined') return
    let gesture: Gesture | null = null
    let alive = true

    const start = (event: TouchEvent) => {
      gesture = null
      if (busy.current || event.touches.length !== 1) return
      if (window.scrollY > 0) return
      if (document.querySelector(BLOCKING)) return
      if (startsInScroller(event.target)) return
      const touch = event.touches[0]
      gesture = { x: touch.clientX, y: touch.clientY, pulling: false, armed: false, buzzed: false }
    }

    const move = (event: TouchEvent) => {
      if (!gesture) return
      const touch = event.touches[0]
      if (!touch || event.touches.length !== 1) {
        if (gesture.pulling) setState(IDLE)
        gesture = null
        return
      }
      const dx = touch.clientX - gesture.x
      const dy = touch.clientY - gesture.y
      if (!gesture.pulling) {
        if (dx === 0 && dy === 0) return
        // Up, sideways, or the page moved meanwhile: the browser's own scroll.
        if (dy <= 0 || Math.abs(dx) >= dy || window.scrollY > 0) {
          gesture = null
          return
        }
        gesture.pulling = true
      }
      if (event.cancelable) event.preventDefault()
      const distance = Math.min(PULL_MAX_PX, Math.max(0, dy * PULL_RESISTANCE))
      gesture.armed = distance >= PULL_ARM_PX
      if (gesture.armed && !gesture.buzzed) {
        gesture.buzzed = true
        haptic('tap')
      }
      setState({ phase: gesture.armed ? 'armed' : 'pulling', distance })
    }

    // Settles every way: a failed load shows its own state on the screen, and the chip goes back.
    const spin = async () => {
      busy.current = true
      setState({ phase: 'refreshing', distance: PULL_REST_PX })
      const started = Date.now()
      try {
        await refresh.current()
      } catch (error) {
        console.warn('[pull-to-refresh] refresh failed:', error)
      } finally {
        const left = PULL_MIN_SPIN_MS - (Date.now() - started)
        if (left > 0) await new Promise((resolve) => window.setTimeout(resolve, left))
        busy.current = false
        if (alive) setState(IDLE)
      }
    }

    const end = (event: TouchEvent) => {
      const done = gesture
      gesture = null
      if (!done?.pulling) return
      if (!done.armed || event.type !== 'touchend') {
        setState(IDLE)
        return
      }
      void spin()
    }

    const moveOptions: AddEventListenerOptions = { passive: false }
    document.addEventListener('touchstart', start, { passive: true })
    document.addEventListener('touchmove', move, moveOptions)
    document.addEventListener('touchend', end)
    document.addEventListener('touchcancel', end)
    return () => {
      alive = false
      document.removeEventListener('touchstart', start)
      document.removeEventListener('touchmove', move, moveOptions)
      document.removeEventListener('touchend', end)
      document.removeEventListener('touchcancel', end)
      setState(IDLE)
    }
  }, [active])

  return { ...state, reduced }
}
