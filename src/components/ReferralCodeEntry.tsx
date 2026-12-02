import { useState } from 'react'
import { L } from '../i18n'
import { pendingReferralCode, saveReferralDraft } from '../referrals'

/**
 * Optional signup field. A valid edit is saved immediately, before OTP or OAuth starts.
 * `autoFocus`: the visitor asked for the field ("Tem código de influencer?"), so typing starts there.
 */
export function ReferralCodeEntry({ autoFocus = false }: { autoFocus?: boolean }) {
  const [code, setCode] = useState(() => pendingReferralCode() ?? '')
  return <div className="account-referral-entry">
    <label htmlFor="account-referral-code">{L('Tem código de influencer? (opcional)', 'Have an influencer code? (optional)', '¿Tienes un código de influencer? (opcional)')}</label>
    <input
      id="account-referral-code"
      value={code}
      maxLength={24}
      autoComplete="off"
      autoFocus={autoFocus}
      placeholder={L('Código de influencer', 'Influencer code', 'Código de influencer')}
      onChange={(event) => {
        const next = event.target.value.toUpperCase()
        setCode(next)
        saveReferralDraft(next)
      }}
    />
    <small>{L('Vale só ao criar uma conta nova. É diferente do código de 6 dígitos enviado por e-mail.',
      'Only for a new account. This is separate from the 6-digit email sign-in code.',
      'Solo para una cuenta nueva. Es distinto del código de 6 dígitos enviado por correo.')}</small>
  </div>
}
