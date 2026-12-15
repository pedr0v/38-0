import type { ReactNode } from 'react'
import { revealFocusedAction } from '../../revealFocusedAction'
import './CareerControls.css'

export function CareerTableScroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="career-table-scroll" role="region" aria-label={label} tabIndex={0} onFocus={revealFocusedAction}>
      {children}
    </div>
  )
}
