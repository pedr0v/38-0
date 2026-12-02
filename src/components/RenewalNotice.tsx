// The notice of the plan card that a paid period is about to end. The account drawer shows it for the
// member access and for the Patrono period, with one count and one markup. It has no stylesheet of
// its own: the classes belong to the drawer (AccountModal.css).
import type { ReactNode } from 'react'
import { L } from '../i18n'

export type RenewalNoticePlan = 'member' | 'patron'

export interface RenewalNoticeProps {
  /** Whose period ends: the member access or the Patrono period. */
  plan: RenewalNoticePlan
  /** Days left, as the drawer counts them. 0 is less than 24 hours: the period ends today. */
  days: number
  /** The sentence after the count: how to renew, or where the renewal is managed. */
  detail: string
  /** The `data-notice` of the block, for a notice that tests and QA select by name. */
  notice?: string
  /** What follows the text: the way to renew of each notice. */
  children?: ReactNode
}

/** "Teu Patrono vence em 3 dias." and, in the last 24 hours, "Teu Patrono termina hoje." */
function renewalCount(plan: RenewalNoticePlan, days: number): string {
  const patron = plan === 'patron'
  const period = patron
    ? L('Teu Patrono', 'Your Patron period', 'Tu Patrono')
    : L('Teu acesso de membro', 'Your membership access', 'Tu acceso de miembro')
  if (days < 1) return L(`${period} termina hoje.`, `${period} ends today.`, `${period} termina hoy.`)
  const one = days === 1
  return L(
    `${period} vence em ${days} ${one ? 'dia' : 'dias'}.`,
    `${period} ${patron ? 'ends' : 'expires'} in ${days} ${one ? 'day' : 'days'}.`,
    `${period} vence en ${days} ${one ? 'día' : 'días'}.`,
  )
}

export function RenewalNotice({ plan, days, detail, notice, children }: RenewalNoticeProps) {
  return (
    <div className="account-plan-renewal" data-notice={notice}>
      <p>{`${renewalCount(plan, days)} ${detail}`}</p>
      {children}
    </div>
  )
}
