// The two dialogs of the free trial, in the masthead of the other club notices (useNoticeDialog):
// the answer of a trial checkout on the way back (started or refused), and the warning before the
// first charge. The words live in src/memberTrialStatus.ts. Inside the store apps they name no price
// and no payment method: the gate is the `webBilling` of Minha assinatura, inlined since tests mock
// ../native per function.
import { trackPosthogEvent } from '../analytics'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import {
  checkoutTrialWords,
  requestTrialCancelConfirm,
  trialReminderWords,
  type CheckoutTrialNotice,
  type MemberTrialStatus,
} from '../memberTrialStatus'
import { isNativeExperience, nativeStoreProvider } from '../native'
import { useNoticeDialog } from './useNoticeDialog'
import './MemberTrialNotice.css'

function Masthead({ onClose }: { onClose: () => void }) {
  return <header className="app-launch-masthead">
    <span className="app-launch-wordmark"><b>38<span>-0</span></b> · {L('AVISO DO CLUBE', 'CLUB ANNOUNCEMENT', 'AVISO DEL CLUB')}</span>
    <button type="button" autoFocus onClick={onClose} aria-label={L('Fechar aviso', 'Close announcement', 'Cerrar aviso')}>×</button>
  </header>
}

/** "Teste grátis ativado", or why the trial did not start, once, after the checkout. */
export function MemberTrialCheckoutNotice({ notice, onClose }: { notice: CheckoutTrialNotice | null; onClose: () => void }) {
  const dialog = useNoticeDialog(!!notice)
  if (!notice) return null
  const webBilling = !isNativeExperience() && !nativeStoreProvider()
  const words = checkoutTrialWords(notice, webBilling)
  return <dialog ref={dialog} className="lifetime-dialog app-launch-dialog account-notice-dialog member-trial-dialog" data-notice={`member-trial-${notice.kind}`} aria-labelledby="member-trial-checkout-title" aria-describedby="member-trial-checkout-text" onCancel={onClose}>
    <Masthead onClose={onClose} />
    <div className="app-launch-hero"><h1 id="member-trial-checkout-title">{words.title}</h1></div>
    <div className="app-launch-content">
      <p id="member-trial-checkout-text">{words.text}</p>
    </div>
    <button type="button" className="lifetime-dialog-skip" onClick={onClose}>{L('Entendi', 'Got it', 'Entendido')}</button>
  </dialog>
}

interface ReminderProps {
  status: MemberTrialStatus | null
  open: boolean
  onDismiss: () => void
  /** Opens Minha assinatura. The trial block opens there with its confirm shown. */
  onCancelTrial: () => void
}

/** The warning TRIAL_REMINDER_DAYS before the first charge (`useMemberTrialReminder`). */
export function MemberTrialNotice({ status, open, onDismiss, onCancelTrial }: ReminderProps) {
  const auth = useAuth()
  const dialog = useNoticeDialog(open && !!status)
  if (!open || !status) return null
  const webBilling = !isNativeExperience() && !nativeStoreProvider()
  const words = trialReminderWords(status, webBilling)
  const keep = () => {
    trackPosthogEvent('trial_reminder_clicked', { action: 'keep' })
    onDismiss()
  }
  const cancel = () => {
    trackPosthogEvent('trial_reminder_clicked', { action: 'cancel' })
    requestTrialCancelConfirm(auth)
    onDismiss()
    onCancelTrial()
  }
  return <dialog ref={dialog} className="lifetime-dialog app-launch-dialog account-notice-dialog member-trial-dialog" data-notice="member-trial-reminder" aria-labelledby="member-trial-reminder-title" aria-describedby="member-trial-reminder-text" onCancel={onDismiss}>
    <Masthead onClose={onDismiss} />
    <div className="app-launch-hero"><h1 id="member-trial-reminder-title">{words.title}</h1></div>
    <div className="app-launch-content">
      <p id="member-trial-reminder-text">{words.text}</p>
      <div className="member-trial-actions">
        <button type="button" className="app-launch-review-link member-trial-keep" onClick={keep}>{words.keep}</button>
        <button type="button" className="member-trial-cancel" onClick={cancel}>{words.cancel}</button>
      </div>
    </div>
  </dialog>
}
