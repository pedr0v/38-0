import type { MouseEvent, RefObject } from 'react'
import { accountName } from '../../accountName'
import { appTabLabel } from '../../appShell'
import { shellTabRootUrl } from '../../appShellNav'
import { useAuth } from '../../authContext'
import { fmtNum, L } from '../../i18n'
import { useInsertSource } from '../../paperInsertSource'
import { appTabs, type AppTab } from '../../shellEvents'
import { MembershipBadge } from '../MembershipBadge'
import { AppBellIcon, AppTabIcon } from './AppNavIcon'
import type { AppHeaderBack } from './AppHeader'
import './AppShell.css'

export interface AppRailProps {
  tab: AppTab
  careerEnabled?: boolean
  onSelect: (tab: AppTab) => void
  /** What waits for the player in a tab (friend requests, unread messages). */
  badges?: Partial<Record<AppTab, number>>
  onHome: () => void
  notifications: { unread: number; open: boolean; onToggle: () => void }
  /** The "Avisos" button: the popover of the notifications opens beside it, and a second click closes it. */
  noticesRef: RefObject<HTMLButtonElement | null>
  /** The account drawer: sign in, or the account of a signed-in player. */
  onAccount: () => void
  /** The page may show the anchor ad of AdSense: the rail ends above the strip it takes. */
  anchorZone?: boolean
}

// A link of the rail is a real address: a click with a modifier key, or the middle button, is the
// browser's (a new tab, a new window). A plain click is a move of the shell.
function shellClick(event: MouseEvent, move: () => void): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  move()
}

function Badge({ count }: { count: number }) {
  if (count <= 0) return null
  return <span className="app-shell-badge app-rail-badge" aria-hidden="true">{fmtNum(Math.min(count, 99))}</span>
}

/**
 * The navigation of the app shell on a desktop: the four tabs of the tab bar as a side rail, with
 * the notifications and the account under them. Below 1280px, and on an immersive screen
 * (`html.app-shell-rail-compact`), it shows the icons with a small label (AppShell.css). It never
 * leaves: on a desktop a way out is expected.
 */
export function AppRail({ tab, careerEnabled = false, onSelect, badges = {}, onHome, notifications, noticesRef, onAccount, anchorZone = false }: AppRailProps) {
  const auth = useAuth()
  const name = accountName(auth.displayName, auth.email)
  const initial = (name.charAt(0) || '?').toUpperCase()
  const member = auth.paid || auth.patron
  const showAccount = auth.cloudEnabled && auth.ready
  // With `paper_insert_estalo` on the page loads no AdSense, so no anchor comes.
  const { source } = useInsertSource(undefined, anchorZone)
  const noticesLabel = L('Avisos', 'Alerts', 'Avisos')

  return (
    <nav
      className={`app-rail${anchorZone && source !== 'drawn' ? ' has-anchor-zone' : ''}`}
      aria-label={L('Navegação principal', 'Main navigation', 'Navegación principal')}
    >
      {/* The first stop of the keyboard: past the rail, to the page. */}
      <button
        type="button"
        className="app-rail-skip"
        onClick={() => document.querySelector<HTMLElement>('.app.app-shell-rail')?.focus()}
      >
        {L('Pular para o conteúdo', 'Skip to content', 'Saltar al contenido')}
      </button>
      <a
        className="app-rail-logo"
        href={shellTabRootUrl('play')}
        aria-label={L('38-0, início', '38-0, home', '38-0, inicio')}
        onClick={(event) => shellClick(event, onHome)}
      >
        <span className="site-logo-38" aria-hidden="true">38</span>
        <span aria-hidden="true">–</span>
        <span className="site-logo-0" aria-hidden="true">0</span>
      </a>
      <div className="app-rail-nav">
        {appTabs(careerEnabled).map((id) => {
          const label = appTabLabel(id)
          const badge = badges[id] ?? 0
          return (
            <a
              key={id}
              className="app-rail-item"
              href={shellTabRootUrl(id)}
              data-tab={id}
              aria-current={id === tab ? 'page' : undefined}
              aria-label={badge > 0
                ? L(`${label}, ${fmtNum(badge)} novidades`, `${label}, ${fmtNum(badge)} new`, `${label}, ${fmtNum(badge)} novedades`)
                : label}
              onClick={(event) => shellClick(event, () => onSelect(id))}
            >
              <AppTabIcon tab={id} />
              <span className="app-rail-label" aria-hidden="true">{label}</span>
              <Badge count={badge} />
            </a>
          )
        })}
        <span className="app-rail-rule" aria-hidden="true" />
        <button
          ref={noticesRef}
          type="button"
          className="app-rail-item app-rail-notices"
          aria-haspopup="dialog"
          aria-expanded={notifications.open}
          aria-label={notifications.unread > 0
            ? L(`${noticesLabel}, ${fmtNum(notifications.unread)} novos`, `${noticesLabel}, ${fmtNum(notifications.unread)} new`, `${noticesLabel}, ${fmtNum(notifications.unread)} nuevos`)
            : noticesLabel}
          onClick={notifications.onToggle}
        >
          <AppBellIcon />
          <span className="app-rail-label" aria-hidden="true">{noticesLabel}</span>
          <Badge count={notifications.unread} />
        </button>
      </div>
      <div className="app-rail-foot">
        {showAccount && !auth.isRegistered && (
          <button
            type="button"
            className="app-rail-signin"
            data-account-entry
            aria-label={L('Entrar ou criar conta', 'Sign in or create account', 'Entrar o crear cuenta')}
            onClick={onAccount}
          >
            {L('Entrar', 'Sign in', 'Entrar')}
          </button>
        )}
        {showAccount && auth.isRegistered && (
          <button
            type="button"
            className={`app-rail-account${member ? ' is-member' : ''}${auth.patron ? ' is-patron' : ''}`}
            data-account-entry
            aria-label={L('Abrir conta', 'Open account', 'Abrir cuenta')}
            onClick={onAccount}
          >
            <span className="app-rail-avatar" aria-hidden="true">{initial}</span>
            <span className="app-rail-account-text" aria-hidden="true">
              <b>{name}</b>
              {/* The tier marks of the site header: the neon badge of a Patrono, the star of a member. */}
              {auth.patron
                ? <MembershipBadge tier="patron" className="app-rail-tier" />
                : <span className="app-rail-tier">{member ? L('★ MEMBRO', '★ MEMBER', '★ MIEMBRO') : L('Conta grátis', 'Free account', 'Cuenta gratis')}</span>}
            </span>
          </button>
        )}
      </div>
    </nav>
  )
}

/**
 * The head of a page under the rail: the way back, with the name of the screen it goes to. It is
 * part of the page and does not shrink; the screens keep their own headings.
 */
export function AppPageHead({ back }: { back: AppHeaderBack | null }) {
  if (!back) return null
  return (
    <div className="app-page-head">
      <button type="button" className="app-page-back" aria-label={back.ariaLabel} onClick={back.onClick}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 4 7 12l8 8" /></svg>
        <span aria-hidden="true">{back.label}</span>
      </button>
    </div>
  )
}
