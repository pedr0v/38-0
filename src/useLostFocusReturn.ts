import { useCallback, useEffect, useState } from 'react'
import { clearFocusedControl } from './focusClearance'

/**
 * Puts the focus back on a control once an action that disabled its button has ended. A screen
 * disables its buttons while a call runs, and a browser drops the focus of a disabled button to the
 * top of the page (Firefox keeps it on the disabled button): a keyboard or screen reader user lost
 * their place.
 *
 * The function it returns takes the control to focus and, when it is another one, the button the
 * action disabled. It is state and not a direct focus(): the screen enables its controls in the same
 * render, and a disabled control takes no focus. `result` finds what the action left on the page: it
 * takes the focus when the action took the control away.
 */
export function useLostFocusReturn() {
  const [ended, setEnded] = useState<{ target: HTMLElement; from: HTMLElement | null; result?: () => HTMLElement | null } | null>(null)
  useEffect(() => {
    if (!ended) return
    const { from, result } = ended
    const target = ended.target.isConnected ? ended.target : result?.()
    if (!target) return
    // A sheet above the control can lose its own focus the same way (its save button, disabled while
    // it saves): the focus never goes to a control behind it. The newest sheet is last in the page.
    const top = [...document.querySelectorAll('[aria-modal="true"]')].at(-1)
    if (top && !top.contains(target)) return
    const active = document.activeElement
    // Only a lost focus: whatever the player moved to meanwhile, or a notice that opened, keeps it.
    if (active && active !== document.body && active !== from) return
    target.focus({ preventScroll: true })
    // The scroll was prevented: a control under a fixed head or foot of its sheet comes out from under it.
    clearFocusedControl(target)
  }, [ended])
  return useCallback((target: HTMLElement | null, from: HTMLElement | null = null, result?: () => HTMLElement | null) => {
    if (target) setEnded({ target, from, result })
  }, [])
}
