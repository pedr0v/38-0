import { useEffect, useState } from 'react'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import { trackEvent } from '../analytics'
import {
  fetchPatronGiftStatus,
  patronGiftErrorText,
  sendPatronGift,
  type PatronGiftSent,
  type PatronGiftStatus,
} from '../patronGift'
import { useGiftRecipientForm } from '../useGiftRecipientForm'
import { GiftRecipientFields } from './GiftRecipientFields'

interface Props {
  /** The date format of the screen around the block (the account drawer prints "27 out"). */
  formatDate: (iso: string) => string
}

// "Presente do mês": the Patrono's own block in the account drawer. Once per calendar month the
// Patrono gives 1 month of Membro to a friend who is not a member. Free, so no checkout opens. The
// server decides everything (patron_gift_send); the block only shows its answer. A status that does
// not load leaves the form open: the server still refuses what it must.
export function PatronMonthlyGift({ formatDate }: Props) {
  const auth = useAuth()
  const form = useGiftRecipientForm()
  const [status, setStatus] = useState<PatronGiftStatus | null>(null)
  const [sent, setSent] = useState<{ gift: PatronGiftSent; nextAt: string | null } | null>(null)
  const [sending, setSending] = useState(false)
  // The server refused this attempt because the month was already used (another device). The block
  // then turns to who got the gift, and this keeps the refusal on screen until the drawer closes.
  const [refusedAsUsed, setRefusedAsUsed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void fetchPatronGiftStatus().then((result) => {
      if (!cancelled) setStatus(result)
    })
    return () => { cancelled = true }
  }, [auth.userId])

  const used = sent
    ? { gift: sent.gift, nextAt: sent.nextAt }
    : status?.usedThisMonth && status.lastGift
      ? { gift: status.lastGift, nextAt: status.nextAt }
      : null

  // The server is the judge of the tier: an account it no longer reads as a Patrono sees nothing.
  if (status && !status.patron && !sent) return null

  const submit = async () => {
    if (sending || used) return
    const input = form.read()
    if (!input) return
    setSending(true)
    const result = await sendPatronGift(input.recipient, input.message)
    setSending(false)
    if (result.ok) {
      setSent({ gift: { recipientName: result.recipientName, sentAt: result.sentAt }, nextAt: result.nextAt })
      trackEvent('patron_gift_sent', { surface: 'account_modal', has_message: !!input.message })
      return
    }
    form.setError(patronGiftErrorText(result.error))
    // Another device may have used the month already: read the status again to show who got it.
    if (result.error === 'patron-gift-already-used') {
      setRefusedAsUsed(true)
      void fetchPatronGiftStatus().then((next) => { if (next) setStatus(next) })
    }
  }

  return (
    <section className="patron-gift" aria-labelledby="patron-gift-title">
      <h6 id="patron-gift-title" className="patron-gift-title">{L('Presente do mês', 'Gift of the month', 'Regalo del mes')}</h6>
      {used ? (
        <>
          {refusedAsUsed && !sent && (
            <p className="gift-form-error" role="alert">{patronGiftErrorText('patron-gift-already-used')}</p>
          )}
          <p className="patron-gift-done" role="status">
            {L(
              `🎁 ${used.gift.recipientName} ganhou 1 mês de Membro em ${formatDate(used.gift.sentAt)}.`,
              `🎁 ${used.gift.recipientName} got 1 month of Member on ${formatDate(used.gift.sentAt)}.`,
              `🎁 ${used.gift.recipientName} recibió 1 mes de Miembro el ${formatDate(used.gift.sentAt)}.`,
            )}
          </p>
          {used.nextAt && (
            <p className="patron-gift-next">
              {L(
                `O próximo presente abre em ${formatDate(used.nextAt)}.`,
                `Your next gift opens on ${formatDate(used.nextAt)}.`,
                `El próximo regalo se abre el ${formatDate(used.nextAt)}.`,
              )}
            </p>
          )}
          <button type="button" className="account-plan-button patron-gift-cta" disabled>
            {L('Presente do mês enviado', 'Gift of the month sent', 'Regalo del mes enviado')}
          </button>
        </>
      ) : (
        <>
          <p className="patron-gift-lead">
            {L(
              'Todo mês você dá 1 mês de Membro pra um amigo que ainda não é membro. É por nossa conta.',
              'Every month you give 1 month of Member to a friend who is not a member yet. It is on us.',
              'Cada mes regalas 1 mes de Miembro a un amigo que todavía no es miembro. Va por nuestra cuenta.',
            )}
          </p>
          <div className="gift-form patron-gift-form">
            <GiftRecipientFields form={form} disabled={sending} />
          </div>
          <button type="button" className="account-plan-button patron-gift-cta" disabled={sending} onClick={() => void submit()}>
            {sending
              ? L('Enviando…', 'Sending…', 'Enviando…')
              : L('Presentear 1 mês de Membro', 'Gift 1 month of Member', 'Regalar 1 mes de Miembro')}
          </button>
        </>
      )}
    </section>
  )
}
