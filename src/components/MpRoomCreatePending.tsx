import { L } from '../i18n'
import { mpRoomCreatePendingMessage, mpRoomCreatePendingTitle } from '../mpRoomCreateCopy'

interface MpRoomCreatePendingCardProps {
  // Why the last try did not end the request (null: it was asked before, e.g. before a reload).
  error: string | null
  busy: boolean
  onRetry: () => void
  onGiveUp: () => void
}

// A custom room asked from mp-api that may exist (src/mpRoomCreateFlow.ts, `pending`): in the create
// form, with "try again" (the same request: the room of the first try) and "give it up". AppKit's
// error card with two actions; never a legacy create from here.
export function MpRoomCreatePendingCard({ error, busy, onRetry, onGiveUp }: MpRoomCreatePendingCardProps) {
  return (
    <div className="app-error mp-create-pending" role="alert">
      <div className="app-error-card">
        <span className="app-row-main">
          <span className="app-row-title">{mpRoomCreatePendingTitle()}</span>
          <span className="app-row-sub">{mpRoomCreatePendingMessage(error)}</span>
        </span>
      </div>
      <div className="app-btn-pair">
        <button type="button" className="app-btn is-ink is-small" disabled={busy} onClick={onRetry}>
          {L('Tentar de novo', 'Try again', 'Intentar de nuevo')}
        </button>
        <button type="button" className="app-btn is-ghost is-small" disabled={busy} onClick={onGiveUp}>
          {L('Desistir desta sala', 'Give up this room', 'Desistir de esta sala')}
        </button>
      </div>
    </div>
  )
}
