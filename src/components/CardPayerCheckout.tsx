import { useEffect, useRef, useState, type FormEvent } from 'react'
import { holdPaymentScreen } from '../ads'
import { startCheckout, type CheckoutPlan } from '../billing'
import type { Confirmation } from '../confirmedRequest'
import { L } from '../i18n'
import { offerErrorMessage, PAYER_INVALID, PAYER_REQUIRED } from '../offerErrors'
import { CheckoutField } from './CheckoutField'
import './WooviPixCheckout.css'

export interface CardPayerCheckoutProps {
  plan: CheckoutPlan
  onBack: () => void
  initialName?: string
  /** The session on screen: the payer's data goes only with it. */
  owner?: Confirmation
}

/** A CPF has 11 digits and a CNPJ 14. The server checks the check digits. */
function documentDigits(value: string): string {
  return value.replace(/\D/g, '')
}

function documentComplete(value: string): boolean {
  const length = documentDigits(value).length
  return length === 11 || length === 14
}

/**
 * The payer step of a card offer on Asaas: the processor needs the payer's full name and CPF/CNPJ
 * to create the customer of the charge. The form sends them with the checkout and never keeps them.
 */
export function CardPayerCheckout({ plan, onBack, initialName = '', owner }: CardPayerCheckoutProps) {
  const [name, setName] = useState(initialName)
  const [taxId, setTaxId] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [documentRefused, setDocumentRefused] = useState(false)
  const mounted = useRef(true)

  // No floating AdSense format may cover the payment form.
  useEffect(() => holdPaymentScreen(), [])
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const nameMissing = !name.trim()
  const documentInvalid = !documentComplete(taxId)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setSubmitted(true)
    setError('')
    if (nameMissing || documentInvalid) return
    setBusy(true)
    setDocumentRefused(false)
    let result: Awaited<ReturnType<typeof startCheckout>>
    try {
      result = await startCheckout(plan, { payerStep: true, payer: { name: name.trim(), cpfCnpj: documentDigits(taxId) }, owner })
    } catch {
      result = { ok: false }
    }
    if (!mounted.current) return
    // On success startCheckout already sends the page to the card checkout: the button stays off.
    if (result.ok) return
    setBusy(false)
    if (result.code === PAYER_INVALID) setDocumentRefused(true)
    // Without a text of its own, the generic "could not open checkout" line.
    setError(result.error ?? offerErrorMessage(undefined))
  }

  const localAlert = submitted && (nameMissing || documentInvalid) ? offerErrorMessage(PAYER_REQUIRED) : ''
  const alert = localAlert || error

  return (
    <section className="woovi-pix" aria-labelledby="card-payer-title">
      <form className="woovi-pix-form" onSubmit={(event) => { void submit(event) }} noValidate>
        <div className="woovi-pix-form-intro">
          <strong id="card-payer-title">{L('Dados para pagar no cartão', 'Details to pay by card', 'Datos para pagar con tarjeta')}</strong>
          <p>{L(
            'A Asaas, que processa o cartão, precisa do nome e do CPF ou CNPJ de quem paga para emitir a cobrança. O 38-0 não guarda esses dados. Na próxima tela você informa o cartão.',
            'Asaas, which processes the card, needs the payer’s name and CPF or CNPJ to issue the charge. 38-0 does not keep this data. You enter the card on the next screen.',
            'Asaas, que procesa la tarjeta, necesita el nombre y el CPF o CNPJ de quien paga para emitir el cobro. 38-0 no guarda estos datos. En la siguiente pantalla indicas la tarjeta.',
          )}</p>
        </div>

        <CheckoutField
          label={L('Nome completo', 'Full name', 'Nombre completo')}
          value={name}
          onChange={setName}
          autoComplete="name"
          invalid={submitted && nameMissing}
        />
        <CheckoutField
          label={L('CPF ou CNPJ', 'CPF or CNPJ', 'CPF o CNPJ')}
          value={taxId}
          onChange={(value) => { setTaxId(value); setDocumentRefused(false) }}
          inputMode="numeric"
          autoComplete="off"
          invalid={(submitted && documentInvalid) || documentRefused}
        />

        {alert && <p className="woovi-pix-alert" role="alert">{alert}</p>}

        <button type="submit" className="btn green woovi-pix-primary" disabled={busy}>
          {busy
            ? L('Abrindo…', 'Opening…', 'Abriendo…')
            : L('Continuar para o cartão →', 'Continue to card →', 'Continuar a la tarjeta →')}
        </button>
        <button type="button" className="link-btn woovi-pix-back" onClick={onBack}>
          {L('Voltar', 'Back', 'Volver')}
        </button>
      </form>
    </section>
  )
}
