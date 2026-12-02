import { L } from '../i18n'
import { OverlaySheet } from './OverlaySheet'
import './MultiplayerSeatSheet.css'

interface MultiplayerSeatSheetProps {
  open: boolean
  /** "Agora não", Escape, the backdrop or the handle: the visitor stays in the lobby. */
  onClose: () => void
  /** "Entrar ou criar conta": the account sheet of the App. */
  onSignIn: () => void
  /** The room the visitor asked to sit in, when there is one. */
  code?: string | null
}

/**
 * The guest lobby of /multi asks for an account here, at the moment a visitor tries to take a
 * seat (create a room, join one, the queues). Watching a room needs no account and never opens it.
 * The same sheet in the site and in the app shell: a centered dialog on a desktop, a bottom sheet
 * on a phone.
 */
export function MultiplayerSeatSheet({ open, onClose, onSignIn, code = null }: MultiplayerSeatSheetProps) {
  return (
    <OverlaySheet open={open} onClose={onClose} desktop="modal" labelledBy="mp-seat-sheet-title" className="mp-seat-sheet">
      {open && (
        <div className="mp-seat-sheet-body">
          {code && <p className="mp-seat-sheet-code">{L(`Sala ${code}`, `Room ${code}`, `Sala ${code}`)}</p>}
          <h2 id="mp-seat-sheet-title">{L('Entre para sentar na sala', 'Sign in to take a seat', 'Entra para sentarte en la sala')}</h2>
          <p>{L(
            'Com a conta, a sala guarda o seu lugar e você volta pelo link de qualquer aparelho.',
            'With an account, the room keeps your seat and you come back through the link from any device.',
            'Con la cuenta, la sala guarda tu lugar y vuelves por el enlace desde cualquier dispositivo.',
          )}</p>
          <div className="mp-seat-sheet-actions">
            <button type="button" className="btn green" onClick={onSignIn}>
              {L('Entrar ou criar conta', 'Sign in or create account', 'Entrar o crear cuenta')} →
            </button>
            <button type="button" className="btn ghost" onClick={onClose}>
              {L('Agora não', 'Not now', 'Ahora no')}
            </button>
          </div>
        </div>
      )}
    </OverlaySheet>
  )
}
