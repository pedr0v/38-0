// @vitest-environment jsdom
//
// The payer step of a Black Friday card offer on Asaas: name and CPF/CNPJ, checked for presence and
// length only (the server checks the digits), then the checkout again with the payer.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setLang } from '../src/i18n'

const mocks = vi.hoisted(() => ({
  startCheckout: vi.fn(),
}))

// Only the network call is stubbed: the copy comes from the real offerErrors.
vi.mock('../src/billing', () => ({
  startCheckout: mocks.startCheckout,
}))

import { CardPayerCheckout } from '../src/components/CardPayerCheckout'

const PLAN = 'black-2026-member-annual-card' as const

function renderForm(props: Partial<React.ComponentProps<typeof CardPayerCheckout>> = {}) {
  const onBack = vi.fn()
  render(<CardPayerCheckout plan={PLAN} onBack={onBack} {...props} />)
  return { onBack }
}

const nameField = () => screen.getByLabelText('Nome completo') as HTMLInputElement
const documentField = () => screen.getByLabelText('CPF ou CNPJ') as HTMLInputElement
const submitButton = () => screen.getByRole('button', { name: /Continuar para o cartão|Abrindo/ }) as HTMLButtonElement
const fill = (name: string, document: string) => {
  fireEvent.change(nameField(), { target: { value: name } })
  fireEvent.change(documentField(), { target: { value: document } })
}

beforeEach(() => {
  setLang('pt')
  mocks.startCheckout.mockReset()
  mocks.startCheckout.mockResolvedValue({ ok: true })
})

describe('card payer checkout', () => {
  it('shows the title, the reason, only the two fields and the buttons', () => {
    renderForm({ initialName: 'Maria' })
    expect(screen.getByText('Dados para pagar no cartão')).toBeTruthy()
    expect(screen.getByText(/A Asaas, que processa o cartão, precisa do nome e do CPF ou CNPJ/)).toBeTruthy()
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
    expect(nameField().value).toBe('Maria')
    expect(nameField().autocomplete).toBe('name')
    expect(documentField().inputMode).toBe('numeric')
    expect(documentField().autocomplete).toBe('off')
    expect(submitButton().textContent).toBe('Continuar para o cartão →')
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeTruthy()
  })

  it('speaks English and Spanish', () => {
    setLang('en')
    const { unmount } = render(<CardPayerCheckout plan={PLAN} onBack={() => {}} />)
    expect(screen.getByText('Details to pay by card')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continue to card →' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    unmount()
    setLang('es')
    render(<CardPayerCheckout plan={PLAN} onBack={() => {}} />)
    expect(screen.getByText('Datos para pagar con tarjeta')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continuar a la tarjeta →' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Volver' })).toBeTruthy()
  })

  it('blocks an empty name and marks it, without calling the server', () => {
    renderForm()
    fill('   ', '123.456.789-09')
    fireEvent.click(submitButton())
    expect(mocks.startCheckout).not.toHaveBeenCalled()
    expect(nameField().getAttribute('aria-invalid')).toBe('true')
    expect(documentField().getAttribute('aria-invalid')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('Informe nome e CPF ou CNPJ para pagar no cartão.')
  })

  it.each(['123.456.789-0', '1234567890123', '123456789012345', ''])('blocks the document %j and marks it', (document) => {
    renderForm()
    fill('Maria da Silva', document)
    fireEvent.click(submitButton())
    expect(mocks.startCheckout).not.toHaveBeenCalled()
    expect(documentField().getAttribute('aria-invalid')).toBe('true')
    expect(nameField().getAttribute('aria-invalid')).toBeNull()
  })

  it('sends a CPF or a CNPJ once, digits only, with the trimmed name', async () => {
    renderForm()
    fill('  Maria da Silva ', '123.456.789-09')
    fireEvent.click(submitButton())
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledOnce())
    expect(mocks.startCheckout).toHaveBeenCalledWith(PLAN, {
      payerStep: true,
      payer: { name: 'Maria da Silva', cpfCnpj: '12345678909' },
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('accepts a CNPJ', async () => {
    renderForm({ initialName: 'Clube Ltda' })
    fireEvent.change(documentField(), { target: { value: '12.345.678/0001-95' } })
    fireEvent.click(submitButton())
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith(PLAN, {
      payerStep: true,
      payer: { name: 'Clube Ltda', cpfCnpj: '12345678000195' },
    }))
  })

  it('marks the document and says why when the server refuses the payer', async () => {
    mocks.startCheckout.mockResolvedValue({ ok: false, code: 'billing-payer-invalid', error: 'Confira o nome e o CPF ou CNPJ informados.' })
    renderForm()
    fill('Maria da Silva', '111.111.111-11')
    fireEvent.click(submitButton())
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Confira o nome e o CPF ou CNPJ informados.')
    expect(documentField().getAttribute('aria-invalid')).toBe('true')
    expect(submitButton().disabled).toBe(false)
    // Editing the document clears the server's mark.
    fireEvent.change(documentField(), { target: { value: '123.456.789-09' } })
    expect(documentField().getAttribute('aria-invalid')).toBeNull()
  })

  it('shows the text of any other failure in the alert', async () => {
    mocks.startCheckout.mockResolvedValue({ ok: false, error: 'A Black Friday terminou. Essa oferta não está mais disponível.' })
    renderForm()
    fill('Maria da Silva', '12345678909')
    fireEvent.click(submitButton())
    expect((await screen.findByRole('alert')).textContent).toBe('A Black Friday terminou. Essa oferta não está mais disponível.')
    expect(documentField().getAttribute('aria-invalid')).toBeNull()
    expect(submitButton().disabled).toBe(false)
  })

  it('falls back to the generic text when a failure has none', async () => {
    mocks.startCheckout.mockResolvedValue({ ok: false })
    renderForm()
    fill('Maria da Silva', '12345678909')
    fireEvent.click(submitButton())
    expect((await screen.findByRole('alert')).textContent).toBe('Não consegui abrir o pagamento agora.')
  })

  it('calls onBack from Voltar', () => {
    const { onBack } = renderForm()
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(onBack).toHaveBeenCalledOnce()
    expect(mocks.startCheckout).not.toHaveBeenCalled()
  })

  it('keeps the button off while the request runs and after a success', async () => {
    let finish: (value: { ok: boolean }) => void = () => {}
    mocks.startCheckout.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    renderForm()
    fill('Maria da Silva', '12345678909')
    fireEvent.click(submitButton())
    await waitFor(() => expect(submitButton().disabled).toBe(true))
    expect(submitButton().textContent).toBe('Abrindo…')
    fireEvent.click(submitButton())
    fireEvent.submit(submitButton().closest('form')!)
    expect(mocks.startCheckout).toHaveBeenCalledOnce()
    await act(async () => { finish({ ok: true }) })
    // startCheckout sends the page to Asaas: nothing to click any more.
    expect(submitButton().disabled).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
