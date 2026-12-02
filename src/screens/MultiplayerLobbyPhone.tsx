import { useEffect, useState, type ReactNode } from 'react'
import { useAuth } from '../authContext'
import { fmtNum, L } from '../i18n'
import { subscribeFriends } from '../friendsStore'
import { AppChevron } from '../components/appShell/AppKit'
import './MultiplayerLobbyPhone.css'

// The Multi tab in the app shell of a phone (mobile rework, phase 4): the pieces of the lobby that
// the kit has no component for. Only the phone lobby of Multiplayer.tsx renders them; the state,
// the requests and the handlers stay in that screen.

/**
 * The chat of the lobby, in the right side of the app header. It counts the unread messages of the
 * friends. `desk`: beside the rail of a desktop, a button of the head of the page with its name.
 */
export function MultiLobbyChatButton({ onOpen, desk = false }: { onOpen: () => void; desk?: boolean }) {
  const { isRegistered } = useAuth()
  const [unread, setUnread] = useState(0)
  // Friends belong to an account: the visitor of the guest lobby asks nothing (the server would refuse).
  useEffect(() => {
    if (!isRegistered) return
    return subscribeFriends((overview) => {
      setUnread(overview.friends.reduce((sum, friend) => sum + friend.unread, 0))
    })
  }, [isRegistered])
  return (
    <button
      type="button"
      className={desk ? 'multi-desk-chat' : 'app-header-icon multi-header-chat'}
      aria-haspopup="dialog"
      aria-label={unread > 0
        ? L(`Chat com amigos, ${fmtNum(unread)} mensagens novas`, `Chat with friends, ${fmtNum(unread)} new messages`, `Chat con amigos, ${fmtNum(unread)} mensajes nuevos`)
        : L('Chat com amigos', 'Chat with friends', 'Chat con amigos')}
      onClick={onOpen}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
      {desk && <span className="multi-desk-chat-label" aria-hidden="true">Chat</span>}
      {unread > 0 && <span className="app-shell-badge" aria-hidden="true">{fmtNum(unread)}</span>}
    </button>
  )
}

interface MultiMineRowProps {
  /** The mark of the room: the initials of its competition. */
  leading: ReactNode
  title: ReactNode
  sub?: ReactNode
  /** The state of the room: "Ao vivo", "3/8", "encerrada". */
  pill?: ReactNode
  openLabel: string
  leaveLabel: string
  disabled?: boolean
  onOpen: () => void
  onLeave: () => void
}

/** A room of the player: the row goes back to the room, and the small button at its end gives the seat up. */
export function MultiMineRow({ leading, title, sub, pill, openLabel, leaveLabel, disabled = false, onOpen, onLeave }: MultiMineRowProps) {
  return (
    <div className="app-row multi-mine-row">
      <button type="button" className="multi-mine-open" aria-label={openLabel} disabled={disabled} onClick={onOpen}>
        {leading}
        <span className="app-row-main">
          <span className="app-row-title">{title}</span>
          {sub && <span className="app-row-sub">{sub}</span>}
        </span>
        {pill}
        <AppChevron />
      </button>
      <button type="button" className="multi-mine-leave" aria-label={leaveLabel} disabled={disabled} onClick={onLeave}>
        <span aria-hidden="true">×</span>
      </button>
    </div>
  )
}

interface MultiBoardRowProps {
  /** The id of the name: the button of the row is described by it. */
  nameId: string
  name: ReactNode
  /** The marks after the name: the live pill, the member room. */
  marks?: ReactNode
  sub: ReactNode
  /** The lines under the facts: the mode of the weekend, the timer. */
  notes?: ReactNode
  member?: boolean
  /** A shorter row: a room already playing, which is only watched. */
  compact?: boolean
  action: ReactNode
}

/** A public room: what it plays, who is in it, and the button that joins or watches. */
export function MultiBoardRow({ nameId, name, marks, sub, notes, member = false, compact = false, action }: MultiBoardRowProps) {
  return (
    <li className={`app-row multi-board-row${member ? ' is-member' : ''}${compact ? ' is-compact' : ''}`}>
      <span className="app-row-main">
        <span className="app-row-title multi-board-name">
          <span id={nameId}>{name}</span>
          {marks}
        </span>
        <span className="app-row-sub">{sub}</span>
        {notes}
      </span>
      {action}
    </li>
  )
}
