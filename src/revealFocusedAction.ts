import type { FocusEvent } from 'react'
import { matchesFocusVisible } from './focusVisible'

const FOCUS_OUTLINE_CLEARANCE = 4

/**
 * Scrolls a horizontal strip so one of its items sits wholly inside it, with room for a focus outline.
 * Only the strip moves: the page keeps its vertical position, and the focus stays where it is.
 */
export function revealInStrip(strip: HTMLElement, item: Element, clearance = FOCUS_OUTLINE_CLEARANCE) {
  if (strip.scrollWidth <= strip.clientWidth) return

  const left = strip.getBoundingClientRect().left + strip.clientLeft
  const right = left + strip.clientWidth
  const box = item.getBoundingClientRect()
  const clippedLeft = box.left - clearance - left
  const clippedRight = box.right + clearance - right
  if (clippedLeft < 0) {
    strip.scrollLeft += Math.floor(clippedLeft)
  } else if (clippedRight > 0) {
    strip.scrollLeft += Math.ceil(clippedRight)
  }
}

/**
 * Scrolls a horizontal strip so the button that Tab just focused sits wholly inside it, with room for
 * its focus outline. A browser may leave a partially visible button in place when Tab focuses it
 * (Chromium does with the club editor's last section tab at 390 px). Only the strip moves: the page
 * keeps its vertical position. A button focused by a pointer is left where it is.
 */
export function revealFocusedAction({ currentTarget, target }: FocusEvent<HTMLElement>, clearance = FOCUS_OUTLINE_CLEARANCE) {
  if (!(target instanceof HTMLButtonElement) || !matchesFocusVisible(target, false)) return
  revealInStrip(currentTarget, target, clearance)
}
