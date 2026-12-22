// The free trial on the two plan surfaces: its block at the top of Minha assinatura, with the one
// cancel, and its line on the plan card of the account drawer. The words and the rules live in
// src/memberTrialStatus.ts; the store gate (`webBilling`) comes from the pinned screen that shows them.
import { useEffect, useRef, useState, type Ref } from 'react'
import type { Confirmation } from '../confirmedRequest'
import { L } from '../i18n'
import {
  trialCancelLabels,
  trialCanceledText,
  trialPlanLine,
  trialRunningText,
  trialRunningTitle,
  type MemberTrialStatus,
} from '../memberTrialStatus'
import './MemberTrialNotice.css'

interface BlockProps {
  /** The trial, while it runs. A cancelled one needs only `canceledUntil`. */
  status: MemberTrialStatus | null
  /** Set once the trial is cancelled: the end of its access (null when the server did not say). */
  canceled: { until: string | null } | null
  webBilling: boolean
  busy: boolean
  /** Opens with the confirm already shown (the "Cancelar teste" of the notice before the first charge). */
  startConfirm?: boolean
  session: Confirmation
  onCancel: (owner: Confirmation, button: HTMLElement) => void
  /** The cancelled trial, which takes the focus of the button that cancelled it. */
  resultRef: Ref<HTMLElement>
}

/**
 * One tap and a confirm in the same block: no second screen and no retention alternatives, since
 * the promise was "cancel with one tap", but a stray tap alone never cancels.
 */
export function MemberTrialBlock({ status, canceled, webBilling, busy, startConfirm = false, session, onCancel, resultRef }: BlockProps) {
  const [owner, setOwner] = useState(startConfirm ? session : null)
  const confirm = owner === session
  const openButton = useRef<HTMLButtonElement>(null)
  const question = useRef<HTMLParagraphElement>(null)
  const wasOpen = useRef(false)
  // The focus follows the step: the question when the confirm opens (a screen reader reads it, and
  // the next Tab reaches the answer), the button that opened it when the player goes back.
  useEffect(() => {
    if (confirm) question.current?.focus()
    else if (wasOpen.current) openButton.current?.focus()
    wasOpen.current = confirm
  }, [confirm])

  if (canceled) {
    return <section ref={resultRef} className="subscription-trial is-canceled" data-trial="canceled" role="status" tabIndex={-1}>
      <p className="subscription-trial-text">{trialCanceledText(canceled.until)}</p>
    </section>
  }
  if (!status) return null
  const labels = trialCancelLabels()
  return <section className="subscription-trial" data-trial="running" aria-labelledby="subscription-trial-title">
    <h2 id="subscription-trial-title">{trialRunningTitle(status)}</h2>
    <p className="subscription-trial-text">{trialRunningText(status, webBilling)}</p>
    {!confirm ? (
      <button ref={openButton} type="button" className="btn ghost subscription-trial-cancel" onClick={() => setOwner(session)}>
        {labels.open}
      </button>
    ) : (
      <div className="subscription-trial-confirm" role="group" aria-labelledby="subscription-trial-question">
        <p id="subscription-trial-question" ref={question} tabIndex={-1}>{labels.question}</p>
        <div className="subscription-trial-answers">
          <button type="button" className="btn red subscription-trial-yes" disabled={busy} onClick={(event) => onCancel(owner, event.currentTarget)}>
            {busy ? labels.busy : labels.confirm}
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={() => setOwner(null)}>{labels.back}</button>
        </div>
      </div>
    )}
  </section>
}

interface LineProps {
  status: MemberTrialStatus
  webBilling: boolean
  /** Opens Minha assinatura, where the trial is cancelled. Absent where the drawer links no website plan. */
  onManage?: () => void
}

/** "Teste grátis até 27/11 · 1ª cobrança de R$10 nesse dia" on the plan card of the drawer. */
export function MemberTrialPlanLine({ status, webBilling, onManage }: LineProps) {
  return <div className="account-plan-renewal account-plan-trial" data-notice="member-trial">
    <p>{trialPlanLine(status, webBilling)}</p>
    {onManage && (
      <button type="button" className="link-btn account-plan-link account-plan-trial-link" onClick={onManage}>
        {L('Minha assinatura', 'My subscription', 'Mi suscripción')}<span aria-hidden="true">{'\u00a0→'}</span>
      </button>
    )}
  </div>
}
