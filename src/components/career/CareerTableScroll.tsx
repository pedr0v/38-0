import type { FocusEvent, ReactNode } from 'react'
import './CareerControls.css'

const FOCUS_OUTLINE_CLEARANCE = 4

function revealFocusedAction({ currentTarget, target }: FocusEvent<HTMLDivElement>) {
  if (!(target instanceof HTMLButtonElement) || !target.matches(':focus-visible')) return
  if (currentTarget.scrollWidth <= currentTarget.clientWidth) return

  // A browser may leave a partially visible button in place when Tab focuses it.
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

export function CareerTableScroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="career-table-scroll" role="region" aria-label={label} tabIndex={0} onFocus={revealFocusedAction}>
      {children}
    </div>
  )
}
