import { useEffect } from 'react'

// A wheel or drag that reaches the end of a dialog, or lands on its backdrop, otherwise scrolls the
// page behind it. Dialogs stack, so the body gets its overflow back only when the last one closes.

let locks = 0
let savedBodyOverflow = ''

/** Holds the page still until the returned function runs (once). */
export function lockPageScroll(): () => void {
  if (typeof document === 'undefined') return () => {}
  if (locks === 0) {
    savedBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  locks += 1
  let released = false
  return () => {
    if (released) return
    released = true
    locks = Math.max(0, locks - 1)
    if (locks === 0) document.body.style.overflow = savedBodyOverflow
  }
}

/** Holds the page still while `active` (a modal dialog on screen). */
export function usePageScrollLock(active = true): void {
  useEffect(() => (active ? lockPageScroll() : undefined), [active])
}
