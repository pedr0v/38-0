import { fmtNum, L } from '../i18n'

interface Props {
  /** The last line of the chat: who wrote it and what it says. Null while the chat has none to show. */
  last: { author: string; body: string } | null
  /** Lines that arrived with the chat closed. */
  unread: number
  onOpen: () => void
}

/**
 * The chat of a room on a phone, in the app shell: a thin bar on the bottom edge of the room, in
 * every state of it. It shows the last line of the chat and counts the unread ones; a tap opens the
 * chat, which is a sheet that comes up from that edge. The one action of the room (AppBottomBar)
 * sits on top of this bar (MultiplayerShell.css).
 */
export function MultiplayerRoomChatBar({ last, unread, onOpen }: Props) {
  return (
    <div className={`room-chatbar${unread > 0 ? ' has-unread' : ''}`}>
      <button
        type="button"
        className="room-chatbar-button"
        aria-haspopup="dialog"
        aria-label={unread > 0
          ? L(`Chat da sala, ${fmtNum(unread)} mensagens novas`, `Room chat, ${fmtNum(unread)} new messages`, `Chat de sala, ${fmtNum(unread)} mensajes nuevos`)
          : L('Chat da sala', 'Room chat', 'Chat de sala')}
        onClick={onOpen}
      >
        <svg className="room-chatbar-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
        {/* A line of the chat is left out of a session replay, as the chat is (REPLAY_BLOCK_SELECTOR). */}
        <span className={`room-chatbar-text${last ? ' ph-no-capture' : ' is-label'}`}>
          {last
            ? <><b>{last.author}</b> {last.body}</>
            : L('Chat da sala', 'Room chat', 'Chat de sala')}
        </span>
        {unread > 0 && <span className="room-chatbar-count" aria-hidden="true">{fmtNum(unread)}</span>}
        <svg className="room-chatbar-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
      </button>
    </div>
  )
}
