import type { ReactNode } from 'react'
import { L } from '../i18n'
import './MultiplayerLobbyFrame.css'

// The tabs of the Multiplayer lobby. Minhas ligas (/ligas) and Meu perfil (/medals) are routes.
export type MultiplayerLobbyTab = 'rooms' | 'leagues' | 'arena' | 'ranking' | 'profile'
// The sections that the Multiplayer screen shows at /multi. "weekend" is the Liga FdS segment of the
// phone app shell; everywhere else the Weekend League is a block of the rooms tab.
export type MultiplayerLobbySection = Extract<MultiplayerLobbyTab, 'rooms' | 'arena'> | 'weekend'

const LOBBY_TABS: readonly MultiplayerLobbyTab[] = ['rooms', 'leagues', 'arena', 'ranking', 'profile']

function tabLabels(tab: MultiplayerLobbyTab): { full: string; short: string } {
  switch (tab) {
    case 'rooms':
      return { full: L('Salas', 'Rooms', 'Salas'), short: L('Salas', 'Rooms', 'Salas') }
    case 'leagues':
      return { full: L('Minhas ligas', 'My leagues', 'Mis ligas'), short: L('Ligas', 'Leagues', 'Ligas') }
    case 'arena':
      return { full: 'Arena', short: 'Arena' }
    case 'ranking':
      return { full: 'Ranking', short: 'Ranking' }
    case 'profile':
      return { full: L('Meu perfil', 'My profile', 'Mi perfil'), short: L('Perfil', 'Profile', 'Perfil') }
  }
}

interface Props {
  tab: MultiplayerLobbyTab
  onTab: (tab: MultiplayerLobbyTab) => void
  onBack: () => void
  /** A short note at the end of the mobile bar, for example the number of open rooms. */
  barNote?: ReactNode
  /** What closes the bar, after the note: the lobby puts its chat button here on a phone. */
  barEnd?: ReactNode
  children: ReactNode
}

/**
 * The frame that the Multiplayer lobby and the league list share: the back bar, the tabs and the
 * tab panel. A click on the active tab does nothing. The screen decides what the other tabs do.
 */
export function MultiplayerLobbyFrame({ tab, onTab, onBack, barNote, barEnd, children }: Props) {
  const newLabel = L('novo', 'new', 'nuevo')
  const sectionName = L('Multiplayer', 'Multiplayer', 'Multijugador')
  return (
    <div className="mpl-frame">
      <div className="mpl-bar">
        <button type="button" className="mpl-back" onClick={onBack} aria-label={L('Voltar', 'Back', 'Volver')}>
          <span aria-hidden="true">←</span>
          <span className="mpl-back-word" aria-hidden="true">{L('voltar', 'back', 'volver')}</span>
        </button>
        <span className="mpl-crumbs" aria-hidden="true">
          <span className="mpl-crumb-sep">/</span>
          <span>{sectionName}</span>
          {tab === 'leagues' && (
            <span className="mpl-crumb-leaf">
              <span className="mpl-crumb-sep">/</span>
              <span>{L('Ligas', 'Leagues', 'Ligas')}</span>
            </span>
          )}
        </span>
        {barNote && <span className="mpl-bar-note">{barNote}</span>}
        {barEnd}
      </div>
      <div className="mpl-tabs" role="tablist" aria-label={sectionName}>
        {LOBBY_TABS.map((id) => {
          const labels = tabLabels(id)
          const selected = id === tab
          return (
            <button
              key={id}
              id={`mpl-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls="mpl-panel"
              aria-label={id === 'leagues' ? `${labels.full} · ${newLabel}` : labels.full}
              className={`mpl-tab mpl-tab-${id}${selected ? ' is-active' : ''}`}
              onClick={() => { if (!selected) onTab(id) }}
            >
              <span className="mpl-tab-full">{labels.full}</span>
              <span className="mpl-tab-short">{labels.short}</span>
              {id === 'leagues' && <span className="mpl-tab-new">{newLabel}</span>}
            </button>
          )
        })}
      </div>
      <div id="mpl-panel" className="mpl-panel" role="tabpanel" aria-labelledby={`mpl-tab-${tab}`}>
        {children}
      </div>
    </div>
  )
}
