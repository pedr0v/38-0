import type { ReactNode } from 'react'
import './AppDesk.css'

// The layout of a tab beside the side rail of a desktop (desktop rework, D3): the head of the page
// and the two columns. The sections, rows and cards inside are the ones of the phone (AppKit).
// Only a screen that asked `useAppShellRail()` renders these, and every rule of AppDesk.css hangs
// on `.app.app-shell-rail`.

interface AppDeskHeadProps {
  title: ReactNode
  titleId?: string
  /** What sits at the right of the title: the segments of the tab, one action. */
  side?: ReactNode
  /** The line under the rule: one `<span>` per end. */
  edition?: ReactNode
}

/** The head of a tab: its name on a heavy rule, and the edition line under it. It does not shrink. */
export function AppDeskHead({ title, titleId, side, edition }: AppDeskHeadProps) {
  return (
    <>
      <header className="app-desk-head">
        <h1 id={titleId}>{title}</h1>
        {side && <div className="app-desk-head-side">{side}</div>}
      </header>
      <p className="app-desk-edition">{edition}</p>
    </>
  )
}

/**
 * Two columns: the page and a column at its right (300px, or `--shell-aside-w` with `wide`). The
 * page scrolls as a document; a column that must follow the scroll is an `AppDeskAside sticky`.
 * `single`: the right column has nothing to show (a member has no ad), and the page takes the width.
 */
export function AppDeskCols({ wide = false, single = false, className, children }: { wide?: boolean; single?: boolean; className?: string; children: ReactNode }) {
  return <div className={`app-desk-cols${wide ? ' is-wide' : ''}${single ? ' is-single' : ''}${className ? ` ${className}` : ''}`}>{children}</div>
}

/** The column at the right of `AppDeskCols`. */
export function AppDeskAside({ sticky = false, ariaLabel, className, children }: { sticky?: boolean; ariaLabel?: string; className?: string; children: ReactNode }) {
  return <aside className={`app-desk-aside${sticky ? ' is-sticky' : ''}${className ? ` ${className}` : ''}`} aria-label={ariaLabel}>{children}</aside>
}
