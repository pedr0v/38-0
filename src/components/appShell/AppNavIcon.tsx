import type { ReactNode } from 'react'
import type { AppTab } from '../../shellEvents'

// Stroke 2, square joins: the paper's identity, not a bubble. `app-tab-fill` takes the yellow of
// the tab on view.
const ICONS: Record<AppTab, ReactNode> = {
  play: (
    <svg viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <circle className="app-tab-fill" cx="13" cy="13" r="10" />
      <path d="m13 8.2 4.4 3.2-1.7 5.1h-5.4l-1.7-5.1z" />
      <path d="M13 3v5.2M22.4 10.2l-5 1.2M18.8 21l-3.1-4.5M7.2 21l3.1-4.5M3.6 10.2l5 1.2" />
    </svg>
  ),
  career: (
    <svg viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path className="app-tab-fill" d="M3 8h20v14H3z" />
      <path d="M9 8V4h8v4M3 14h20m-12 0v3h4v-3" />
    </svg>
  ),
  multi: (
    <svg viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <circle className="app-tab-fill" cx="9.5" cy="9" r="3.6" />
      <path className="app-tab-fill" d="M2.5 21c.6-4 3.3-6.2 7-6.2s6.4 2.2 7 6.2z" />
      <circle cx="17.8" cy="8.2" r="3" />
      <path d="M18.5 13.6c3 .3 4.6 2.4 5 5.4h-4.6" />
    </svg>
  ),
  passport: (
    <svg viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path className="app-tab-fill" d="M5 3h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H5z" />
      <circle cx="13" cy="11" r="4" />
      <path d="M9 18.5h8M8 3v20" />
    </svg>
  ),
  profile: (
    <svg viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path className="app-tab-fill" d="M13 2.8 21.5 6v6.6c0 5.2-3.6 8.9-8.5 10.6-4.9-1.7-8.5-5.4-8.5-10.6V6z" />
      <circle cx="13" cy="10.5" r="2.8" />
      <path d="M8.6 17.6c.8-2.3 2.4-3.4 4.4-3.4s3.6 1.1 4.4 3.4" />
    </svg>
  ),
}

/** The icon of a tab, on the tab bar and on the rail. */
export function AppTabIcon({ tab }: { tab: AppTab }) {
  return ICONS[tab]
}

/** The bell of the notifications, in the app header and on the rail. */
export function AppBellIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M6 17V11a6 6 0 1 1 12 0v6l2 2H4z" /><path d="M10 21h4" /></svg>
  )
}
