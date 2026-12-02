import { accountNoticeText, PATRON_LEAGUE_NOTICE_SURFACE, type AccountNotice } from '../accountNotices'
import { trackEvent } from '../analytics'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import { patronCallAvailable } from '../patronOffer'
import { useNoticeDialog } from './useNoticeDialog'
import './AccountNoticeDialog.css'

interface Props {
  notice: AccountNotice | null
  onDismiss: () => void
  /** Opens the Patrono section of the plans page (the `see_patron` action of a notice). */
  onSeePatron?: () => void
}

/**
 * An account notice (src/accountNotices.ts) in the masthead of the other club notices. The text
 * sells nothing, so the native apps show it too. The one button that leads to the plans page
 * (`action: 'see_patron'`) shows only where a call for the Patrono tier may show
 * (`patronCallAvailable`): not to a Patrono, and not where the tier is not sold to this account,
 * as in a store app without the products. The plain close button is always there.
 */
export function AccountNoticeDialog({ notice, onDismiss, onSeePatron }: Props) {
  const auth = useAuth()
  const dialog = useNoticeDialog(!!notice)
  if (!notice) return null
  const text = accountNoticeText(notice)
  const seePatron = notice.action === 'see_patron' && onSeePatron && patronCallAvailable(auth)
    ? () => {
      trackEvent('membership_cta_clicked', { surface: PATRON_LEAGUE_NOTICE_SURFACE, action: 'see_patron' })
      onDismiss()
      onSeePatron()
    }
    : null
  return <dialog ref={dialog} className="lifetime-dialog app-launch-dialog account-notice-dialog" data-notice={notice.key} aria-labelledby="account-notice-title" aria-describedby="account-notice-body" onCancel={onDismiss}>
    <header className="app-launch-masthead"><span className="app-launch-wordmark"><b>38<span>-0</span></b> · {L('AVISO DO CLUBE', 'CLUB ANNOUNCEMENT', 'AVISO DEL CLUB')}</span><button type="button" autoFocus onClick={onDismiss} aria-label={L('Fechar aviso', 'Close announcement', 'Cerrar aviso')}>×</button></header>
    <div className="app-launch-hero"><h1 id="account-notice-title">{text.title}</h1></div>
    <div className="app-launch-content">
      <p id="account-notice-body">{text.body}</p>
      <p className="account-notice-signature">{text.signature}</p>
      {seePatron && <button type="button" className="app-launch-review-link account-notice-action" onClick={seePatron}>{L('Ver o Patrono →', 'See Patron →', 'Ver el Patrono →')}</button>}
    </div>
    <button type="button" className="lifetime-dialog-skip" onClick={onDismiss}>{L('Fechar', 'Close', 'Cerrar')}</button>
  </dialog>
}
