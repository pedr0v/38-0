import { useEffect, useEffectEvent } from 'react'
import { holdPaymentScreen } from '../ads'
import { priceLabelParts } from '../billing'
import { L } from '../i18n'
import { brasiliaDay } from '../memberTrialDates'
import type { MemberTrialIntroView } from '../useMemberTrialIntro'
import { OverlaySheet } from './OverlaySheet'
// The same small sheet as a confirmation: a title, its text and two buttons.
import './ConfirmSheet.css'

interface MemberTrialIntroProps {
  view: MemberTrialIntroView
  onContinue: () => void
  /** "Voltar", Escape, the backdrop, the handle or the browser's back: no checkout opens. */
  onBack: () => void
}

/**
 * The last word of the game before the Asaas page of a free trial. That page is built for a charge:
 * it shows the full price and "Pagar", and asks for the card. This sheet says first that nothing is
 * paid today and on which day the first charge is.
 */
export function MemberTrialIntro({ view, onContinue, onBack }: MemberTrialIntroProps) {
  const day = brasiliaDay(view.firstChargeAt)
  const { amount } = priceLabelParts('monthly')
  // As the Asaas page writes it: R$ 10,00.
  const asaasAmount = amount.replace(/^R\$(\d+)$/, 'R$ $1,00')

  // No floating AdSense format may cover what the sheet says about the charge.
  useEffect(() => holdPaymentScreen(), [])

  // One listener for the life of the sheet. The app redraws inside the same `popstate`, and a
  // listener replaced by that redraw would never hear the event.
  const goBack = useEffectEvent(() => onBack())
  useEffect(() => {
    const onPopState = () => goBack()
    // Back from Asaas to a page the browser kept: the sheet would still say it is opening.
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) goBack() }
    window.addEventListener('popstate', onPopState)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      window.removeEventListener('popstate', onPopState)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [])

  return (
    <OverlaySheet
      key={view.id}
      open
      onClose={onBack}
      desktop="modal"
      labelledBy="member-trial-intro-title member-trial-intro-charge"
      className="confirm-sheet"
    >
      <div className="confirm-sheet-body">
        <h2 id="member-trial-intro-title">{L('Hoje você não paga nada', 'You pay nothing today', 'Hoy no pagas nada')}</h2>
        <p id="member-trial-intro-charge">
          {view.moved && L('A data mudou. ', 'The date changed. ', 'La fecha cambió. ')}
          <strong>{L(`A 1ª cobrança é em ${day}`, `The first charge is on ${day}`, `El primer cobro es el ${day}`)}</strong>
          {L(`: ${amount} no cartão, e depois todo mês.`, `: ${amount} to your card, then every month.`, `: ${amount} en tu tarjeta, y luego cada mes.`)}
        </p>
        <p>{L(
          `A próxima página é do Asaas, que cuida do pagamento. Ela mostra “Pagar ${asaasAmount}” e pede CPF, endereço e cartão, mas hoje nada é cobrado.`,
          `The next page belongs to Asaas, which handles the payment. It shows “Pagar ${asaasAmount}” (pay) and asks for your CPF, address and card, but nothing is charged today.`,
          `La próxima página es de Asaas, que se encarga del pago. Muestra “Pagar ${asaasAmount}” y pide CPF, dirección y tarjeta, pero hoy no se cobra nada.`,
        )}</p>
        <p>{L(
          `Dá pra cancelar antes de ${day}, em Minha assinatura.`,
          `You can cancel before ${day}, in My subscription.`,
          `Puedes cancelar antes del ${day}, en Mi suscripción.`,
        )}</p>
        {/* A key held down on the button that opened the sheet goes on repeating here, on the
            button that has the focus: only a new press answers the sheet. */}
        <div className="confirm-sheet-actions" onKeyDown={(event) => { if (event.repeat && event.key === 'Enter') event.preventDefault() }}>
          <button type="button" className="btn green" disabled={view.opening} onClick={onContinue}>
            {view.opening
              ? L('Abrindo o Asaas…', 'Opening Asaas…', 'Abriendo Asaas…')
              : L('Continuar para o Asaas →', 'Continue to Asaas →', 'Continuar a Asaas →')}
          </button>
          <button type="button" className="btn ghost" onClick={onBack}>{L('Voltar', 'Back', 'Volver')}</button>
        </div>
      </div>
    </OverlaySheet>
  )
}
