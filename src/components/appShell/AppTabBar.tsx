import { appTabLabel } from '../../appShell'
import { haptic } from '../../haptics'
import { fmtNum, L } from '../../i18n'
import { appTabs, type AppTab } from '../../shellEvents'
import { AppTabIcon } from './AppNavIcon'
import './AppShell.css'

export interface AppTabBarProps {
  tab: AppTab
  careerEnabled?: boolean
  onSelect: (tab: AppTab) => void
  /** What waits for the player in a tab (friend requests, unread messages). */
  badges?: Partial<Record<AppTab, number>>
}

/**
 * The tab bar of the app shell: Jogar, Carreira (when enabled), Multi, Passaporte, Perfil. A tap on the tab on view goes
 * back to its first screen, and from there to the top of the page (the caller decides). It stays over
 * the page, so focus clearance counts it as a cover (`data-focus-cover`, src/focusClearance.ts): Tab
 * onto a control partly under it left its ring there in Firefox, which scrolls nothing for a control
 * partly in view.
 */
export function AppTabBar({ tab, careerEnabled = false, onSelect, badges = {} }: AppTabBarProps) {
  return (
    <nav className={`app-tabbar${careerEnabled ? ' has-career-tab' : ''}`} data-focus-cover="" aria-label={L('Navegação principal', 'Main navigation', 'Navegación principal')}>
      {appTabs(careerEnabled).map((id) => {
        const label = appTabLabel(id)
        const badge = badges[id] ?? 0
        const selected = id === tab
        return (
          <button
            key={id}
            type="button"
            className="app-tab"
            data-tab={id}
            aria-current={selected ? 'page' : undefined}
            aria-label={badge > 0
              ? L(`${label}, ${fmtNum(badge)} novidades`, `${label}, ${fmtNum(badge)} new`, `${label}, ${fmtNum(badge)} novedades`)
              : label}
            onClick={() => {
              haptic('tab')
              onSelect(id)
            }}
          >
            <span className="app-tab-icon">
              <AppTabIcon tab={id} />
              {badge > 0 && <span className="app-shell-badge" aria-hidden="true">{fmtNum(Math.min(badge, 99))}</span>}
            </span>
            <span className="app-tab-label" aria-hidden="true">{label}</span>
          </button>
        )
      })}
    </nav>
  )
}
