import type { FocusEvent } from 'react'

const FOCUS_OUTLINE_CLEARANCE = 4

/**
 * Scrolls a horizontal strip so the button that Tab just focused sits wholly inside it, with room for
 * its focus outline. A browser may leave a partially visible button in place when Tab focuses it
 * (Chromium does with the club editor's last section tab at 390 px). Only the strip moves: the page
 * keeps its vertical position. A button focused by a pointer is left where it is.
 */
export function revealFocusedAction({ currentTarget, target }: FocusEvent<HTMLElement>) {
  if (!(target instanceof HTMLButtonElement) || !target.matches(':focus-visible')) return
  if (currentTarget.scrollWidth <= currentTarget.clientWidth) return

  const left = currentTarget.getBoundingClientRect().left + currentTarget.clientLeft
  const right = left + currentTarget.clientWidth
  const button = target.getBoundingClientRect()
  const clippedLeft = button.left - FOCUS_OUTLINE_CLEARANCE - left
  const clippedRight = button.right + FOCUS_OUTLINE_CLEARANCE - right
  if (clippedLeft < 0) {
    currentTarget.scrollLeft += Math.floor(clippedLeft)
  } else if (clippedRight > 0) {
    currentTarget.scrollLeft += Math.ceil(clippedRight)
  }
}
