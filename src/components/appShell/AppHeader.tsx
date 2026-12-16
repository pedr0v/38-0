import { useEffect, useState, type ReactNode } from 'react'
import { fmtNum, L } from '../../i18n'
import { setAppHeaderSlot } from './appHeaderSlot'
import { AppBellIcon } from './AppNavIcon'
import './AppShell.css'

export interface AppHeaderBack {
  /** `back` goes down the stack and names the screen under this one. `close` leaves a campaign. */
  kind: 'back' | 'close'
  /** The name of the screen the button goes to. The header shows no text on a close button; the page head of a desktop prints it. */
  label: string
  ariaLabel: string
  onClick: () => void
}

export interface AppHeaderProps {
  /** The compact title: the name of the screen on view. */
  title: ReactNode
  /** An immersive screen has no large title in the page: its compact title is always there. */
  titleAlways?: boolean
  back: AppHeaderBack | null
  /** The bell of a tab root. Null on the other screens. */
  notifications?: { unread: number; onOpen: () => void } | null
}

// The compact title comes in when the large title of the page (its own heading) has left the top.
const SCROLLED_AFTER_PX = 40

function useScrolled(): boolean {
  const [scrolled, setScrolled] = useState(() => typeof window !== 'undefined' && window.scrollY > SCROLLED_AFTER_PX)
  useEffect(() => {
    const read = () => setScrolled(window.scrollY > SCROLLED_AFTER_PX)
    read()
    window.addEventListener('scroll', read, { passive: true })
    return () => window.removeEventListener('scroll', read)
  }, [])
  return scrolled
}

/**
 * The header of the app shell: Back with the name of the screen under this one, the compact title
 * and the actions. It stays at the top while the page scrolls under it, so focus clearance counts it
 * as a cover of the page (`data-focus-cover`, src/focusClearance.ts): above 760px the club editor's
 * tabs don't stick, and Shift+Tab left a control's focus ring under this header.
 */
export function AppHeader({ title, titleAlways = false, back, notifications = null }: AppHeaderProps) {
  const scrolled = useScrolled()
  const unread = notifications?.unread ?? 0
  return (
    <header className={`app-header${scrolled ? ' is-scrolled' : ''}${titleAlways ? ' is-compact' : ''}`} data-focus-cover="">
      <div className="app-header-row">
        <div className="app-header-left">
          {back && (
            <button
              type="button"
              className={`app-header-back${back.kind === 'close' ? ' is-close' : ''}`}
              aria-label={back.ariaLabel}
              onClick={back.onClick}
            >
              {back.kind === 'close' ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
              ) : (
                <>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 4 7 12l8 8" /></svg>
                  <span aria-hidden="true">{back.label}</span>
                </>
              )}
            </button>
          )}
        </div>
        {/* The page has its own heading: the compact copy is for the eye only. */}
        <div className="app-header-title" aria-hidden="true">{title}</div>
        <div className="app-header-right">
          {/* What the screen on view puts in the header (AppHeaderActions). */}
          <div className="app-header-slot" ref={setAppHeaderSlot} />
          {notifications && (
            <button
              type="button"
              className="app-header-icon"
              aria-label={unread > 0
                ? L(`Notificações, ${fmtNum(unread)} novas`, `Notifications, ${fmtNum(unread)} new`, `Notificaciones, ${fmtNum(unread)} nuevas`)
                : L('Notificações', 'Notifications', 'Notificaciones')}
              onClick={notifications.onOpen}
            >
              <AppBellIcon />
              {unread > 0 && <span className="app-shell-badge" aria-hidden="true">{fmtNum(Math.min(unread, 99))}</span>}
            </button>
          )}
        </div>
      </div>
    </header>
  )
}

/** The large title the shell gives a tab root whose screen has no heading of its own. */
export function AppLargeTitle({ children, logo = false }: { children: ReactNode; logo?: boolean }) {
  return (
    <div className={`app-large-title${logo ? ' is-logo' : ''}`}>
      <h1>{children}</h1>
    </div>
  )
}

/** The 38–0 wordmark, for the Jogar tab: large in the page, compact in the header. */
export function AppLogo() {
  return (
    <span className="app-shell-logo" role="img" aria-label="38-0">
      <span className="site-logo-38" aria-hidden="true">38</span>
      <span aria-hidden="true">–</span>
      <span className="site-logo-0" aria-hidden="true">0</span>
    </span>
  )
}
