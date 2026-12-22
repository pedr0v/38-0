// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setLang } from '../src/i18n'
import { createCssResolver } from './css-computed'

const wooviMocks = vi.hoisted(() => ({
  create: vi.fn(),
  status: vi.fn(),
}))

const qrMocks = vi.hoisted(() => ({
  toDataURL: vi.fn(),
}))

vi.mock('../src/wooviBilling', () => ({
  createWooviCheckout: wooviMocks.create,
  getWooviCheckoutStatus: wooviMocks.status,
}))

vi.mock('qrcode', () => ({
  toDataURL: qrMocks.toDataURL,
}))

const analyticsMocks = vi.hoisted(() => ({ track: vi.fn() }))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackPosthogEvent: analyticsMocks.track,
}))

// Where the checkout runs. A store build (`store`) and the app shell (`native`) never show the PIX
// Automático offer; the real src/billing.ts reads the same store through this mock.
const platformMocks = vi.hoisted(() => ({ native: false, store: null as 'apple' | 'google' | null }))

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeExperience: () => platformMocks.native,
  nativeStoreProvider: () => platformMocks.store,
}))

import { WooviPixCheckout } from '../src/components/WooviPixCheckout'
import { clearWooviAttempt } from '../src/wooviAttempt'

function pendingCheckout(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    provider: 'woovi',
    plan: 'pix',
    attemptId: 'attempt-1',
    status: 'pending',
    brCode: '00020101021226850014br.gov.bcb.pix',
    qrCodeImage: 'data:image/png;base64,cXItY29kZQ==',
    ...overrides,
  }
}

function pendingStatus(overrides: Record<string, unknown> = {}) {
  return { ok: true, status: 'pending', paid: false, ...overrides }
}

function renderCheckout(overrides: Partial<React.ComponentProps<typeof WooviPixCheckout>> = {}) {
  const onPaid = vi.fn()
  const onBack = vi.fn()
  const checkout = (
    <WooviPixCheckout
      plan="pix"
      attemptId="attempt-1"
      onPaid={onPaid}
      onBack={onBack}
      {...overrides}
    />
  )
  const result = render(checkout)
  /**
   * Runs the effects React still holds. A screen drawn outside act runs its effects in a later
   * Scheduler task; a render inside act runs them first. A check that an effect did NOT happen
   * calls this before it, or it could pass on an effect that is only late.
   */
  const runPendingEffects = () => result.rerender(checkout)
  return { ...result, onPaid, onBack, runPendingEffects }
}

/** A CPF and a CNPJ whose check digits are right, as the form now asks. */
const CPF = '123.456.789-09'
const CNPJ = '11.222.333/0001-81'
const SUBMIT = 'Gerar PIX Automático · R$ 10/mês'

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function fillPayer(name = 'Ana Lima', taxId = CPF) {
  fill('Nome completo', name)
  fill('CPF ou CNPJ', taxId)
}

/** The events of one name that the screen sent, without the automatic properties. */
function events(name: string): Array<Record<string, unknown>> {
  return analyticsMocks.track.mock.calls.filter(([event]) => event === name).map(([, properties]) => properties)
}

const originalMatchMedia = window.matchMedia

/** A phone: the viewport answers the checkout's own `(max-width: 640px)` question with yes. */
function onPhone() {
  window.matchMedia = ((query: string) => ({
    matches: query === '(max-width: 640px)',
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
}

afterEach(() => {
  window.matchMedia = originalMatchMedia
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  platformMocks.native = false
  platformMocks.store = null
  analyticsMocks.track.mockReset()
  wooviMocks.create.mockReset()
  wooviMocks.status.mockReset()
  qrMocks.toDataURL.mockReset()
  wooviMocks.create.mockResolvedValue(pendingCheckout())
  wooviMocks.status.mockResolvedValue(pendingStatus())
  qrMocks.toDataURL.mockResolvedValue('data:image/png;base64,bG9jYWwtY3I=')
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
})

describe('WooviPixCheckout', () => {
  it('puts the copy action before the QR and copies the full bank code', async () => {
    renderCheckout({ plan: 'lifetime-member' })
    const copy = await screen.findByRole('button', { name: 'Copiar código PIX' })
    const qr = screen.getByRole('img', { name: 'QR Code do pagamento PIX' })
    expect(copy.compareDocumentPosition(qr) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(copy)
    await screen.findByRole('button', { name: '✓ Código copiado' })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(pendingCheckout().brCode)
  })

  it('shows the one-time price, QR and pending state without granting membership', async () => {
    const { onPaid } = renderCheckout()

    expect(screen.getByText('R$ 12')).toBeTruthy()
    expect(screen.getByText('30 dias de membro')).toBeTruthy()
    expect(screen.getByText('Pagamento único. Não renova automaticamente.')).toBeTruthy()
    expect(await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })).toBeTruthy()
    expect(screen.getByText('Aguardando o banco')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'voltar às formas de pagamento' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /cancelar/i })).toBeNull()
    expect(screen.getByText(/Voltar não cancela este PIX/i)).toBeTruthy()
    await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledWith('attempt-1', undefined))
    expect(onPaid).not.toHaveBeenCalled()
  })

  it('asks PIX Automático for two fields: the name and the CPF or CNPJ', async () => {
    renderCheckout({ plan: 'pix-recurring', customer: { name: 'Ana' } })

    expect(screen.getByText('R$ 10 / mês')).toBeTruthy()
    expect(screen.getByText(/primeira cobrança e a autorização das próximas/i)).toBeTruthy()
    expect([...document.querySelectorAll('.woovi-pix-form input')].map((input) => input.getAttribute('name')))
      .toEqual(['name', 'taxId'])
    expect((screen.getByLabelText('Nome completo') as HTMLInputElement).value).toBe('Ana')
    expect(screen.queryByLabelText(/e-mail/i)).toBeNull()
    expect(screen.queryByLabelText('CEP')).toBeNull()
    expect(screen.queryByLabelText(/telefone/i)).toBeNull()
  })

  it('names what is missing in each field and sends nothing', async () => {
    renderCheckout({ plan: 'pix-recurring' })

    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    expect(screen.getByText('Informe o nome completo.')).toBeTruthy()
    expect(screen.getByText('Informe o CPF ou CNPJ.')).toBeTruthy()
    const name = screen.getByLabelText('Nome completo')
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(name.getAttribute('aria-describedby')!)?.textContent).toBe('Informe o nome completo.')
    // The first field with a problem takes the focus.
    expect(document.activeElement).toBe(name)
    expect(wooviMocks.create).not.toHaveBeenCalled()
    await waitFor(() => expect(events('pix_form_field_error')).toEqual([
      { plan: 'pix-recurring', field: 'name', reason: 'missing' },
      { plan: 'pix-recurring', field: 'tax_id', reason: 'missing' },
    ]))
  })

  it.each([
    ['1234567890', 'O CPF tem 11 dígitos e o CNPJ, 14.', 'length'],
    ['123.456.789-01', 'Esse número não é um CPF ou CNPJ válido. Confira os dígitos.', 'check_digit'],
    ['11.222.333/0001-80', 'Esse número não é um CPF ou CNPJ válido. Confira os dígitos.', 'check_digit'],
  ])('checks the CPF or CNPJ in its own field when the player leaves it (%s)', async (typed, text, reason) => {
    renderCheckout({ plan: 'pix-recurring' })
    const taxId = screen.getByLabelText('CPF ou CNPJ') as HTMLInputElement

    fill('CPF ou CNPJ', typed)
    // Nothing is flagged while the player is still typing.
    expect(screen.queryByText(text)).toBeNull()
    fireEvent.blur(taxId)

    expect(screen.getByText(text)).toBeTruthy()
    expect(taxId.getAttribute('aria-invalid')).toBe('true')
    // The other field was not visited: it stays quiet, and what was typed stays in the field.
    expect(screen.queryByText('Informe o nome completo.')).toBeNull()
    expect(taxId.value).toBe(typed)
    await waitFor(() => expect(events('pix_form_field_error')).toEqual([{ plan: 'pix-recurring', field: 'tax_id', reason }]))

    // The message leaves as soon as the number is right.
    fill('CPF ou CNPJ', CPF)
    expect(screen.queryByText(text)).toBeNull()
    expect(taxId.getAttribute('aria-invalid')).toBeNull()
  })

  it.each([
    ['pt', 'Informe nome e sobrenome.'],
    ['en', 'Enter your first and last name.'],
    ['es', 'Indica nombre y apellido.'],
  ] as const)('asks for the first and the last name when one letter was typed (%s)', async (lang, text) => {
    setLang(lang)
    wooviMocks.create.mockResolvedValue(pendingCheckout({ plan: 'pix-recurring' }))
    const { container } = renderCheckout({ plan: 'pix-recurring' })
    const form = container.querySelector('.woovi-pix-form') as HTMLFormElement
    const name = form.querySelector('input[name="name"]') as HTMLInputElement
    fireEvent.change(form.querySelector('input[name="taxId"]')!, { target: { value: CPF } })

    fireEvent.change(name, { target: { value: 'A' } })
    // Nothing is flagged while the player is still typing.
    expect(screen.queryByText(text)).toBeNull()
    fireEvent.blur(name)

    expect(document.getElementById(name.getAttribute('aria-describedby')!)?.textContent).toBe(text)
    expect(name.getAttribute('aria-invalid')).toBe('true')
    fireEvent.submit(form)
    expect(document.activeElement).toBe(name)
    expect(name.value).toBe('A')
    expect(wooviMocks.create).not.toHaveBeenCalled()
    await waitFor(() => expect(events('pix_form_field_error')).toEqual([{ plan: 'pix-recurring', field: 'name', reason: 'incomplete' }]))

    // The message leaves with the second word, and the form goes through.
    fireEvent.change(name, { target: { value: 'A Lima' } })
    expect(screen.queryByText(text)).toBeNull()
    expect(name.getAttribute('aria-invalid')).toBeNull()
    fireEvent.submit(form)
    await waitFor(() => expect(wooviMocks.create).toHaveBeenCalledWith({
      plan: 'pix-recurring',
      attemptId: 'attempt-1',
      customer: { name: 'A Lima', taxId: '12345678909' },
    }))
  })

  it.each(['A', 'Ana', '  Ana  ', 'Ana 1', '- Ana', 'Ana .', '12 34'])('sends no PIX Automático request for a name of one word ("%s")', (typed) => {
    renderCheckout({ plan: 'pix-recurring' })

    fillPayer(typed)
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    expect(screen.getByText('Informe nome e sobrenome.')).toBeTruthy()
    expect(wooviMocks.create).not.toHaveBeenCalled()
  })

  it.each(['Li Yu', 'Ana Lima', 'José D’Ávila', 'Maria da Silva Sauro', 'Padaria Ltda.'])('takes a name of two words or more ("%s")', async (typed) => {
    wooviMocks.create.mockResolvedValue(pendingCheckout({ plan: 'pix-recurring' }))
    renderCheckout({ plan: 'pix-recurring' })

    fillPayer(typed)
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    await waitFor(() => expect(wooviMocks.create).toHaveBeenCalledTimes(1))
    expect(wooviMocks.create.mock.calls[0][0].customer).toEqual({ name: typed, taxId: '12345678909' })
    expect(events('pix_form_field_error')).toEqual([])
  })

  // A company has one registered name, often one word: the two words are asked of a person (CPF) only.
  it.each(['Natura', 'C&A', 'Itaú', '  Natura  ', 'Padaria Ltda.', '99A'])('takes a company name of one word or more with a CNPJ ("%s")', async (typed) => {
    wooviMocks.create.mockResolvedValue(pendingCheckout({ plan: 'pix-recurring' }))
    renderCheckout({ plan: 'pix-recurring' })

    fillPayer(typed, CNPJ)
    fireEvent.blur(screen.getByLabelText('Nome completo ou razão social'))
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    await waitFor(() => expect(wooviMocks.create).toHaveBeenCalledTimes(1))
    expect(wooviMocks.create.mock.calls[0][0].customer).toEqual({ name: typed.trim(), taxId: '11222333000181' })
    expect(events('pix_form_field_error')).toEqual([])
  })

  it.each([
    ['pt', 'Informe a razão social, com 3 caracteres ou mais e pelo menos uma letra.', 'Informe a razão social.'],
    ['en', 'Enter the legal name of the company, 3 characters or more and at least one letter.', 'Enter the legal name of the company.'],
    ['es', 'Indica la razón social, con 3 caracteres o más y al menos una letra.', 'Indica la razón social.'],
  ] as const)('speaks of the company name, not of a surname, when the document is a CNPJ (%s)', async (lang, short, missing) => {
    setLang(lang)
    wooviMocks.create.mockResolvedValue(pendingCheckout({ plan: 'pix-recurring' }))
    const { container } = renderCheckout({ plan: 'pix-recurring' })
    const form = container.querySelector('.woovi-pix-form') as HTMLFormElement
    const name = form.querySelector('input[name="name"]') as HTMLInputElement
    const shown = () => document.getElementById(name.getAttribute('aria-describedby') ?? '')?.textContent ?? null
    fireEvent.change(form.querySelector('input[name="taxId"]')!, { target: { value: CNPJ } })

    fireEvent.change(name, { target: { value: 'AB' } })
    fireEvent.blur(name)
    expect(shown()).toBe(short)
    expect(name.getAttribute('aria-invalid')).toBe('true')
    fireEvent.submit(form)
    expect(document.activeElement).toBe(name)
    expect(wooviMocks.create).not.toHaveBeenCalled()

    fireEvent.change(name, { target: { value: '  ' } })
    expect(shown()).toBe(missing)
    fireEvent.submit(form)
    expect(wooviMocks.create).not.toHaveBeenCalled()
    await waitFor(() => expect(events('pix_form_field_error')).toEqual([
      { plan: 'pix-recurring', field: 'name', reason: 'incomplete' },
      { plan: 'pix-recurring', field: 'name', reason: 'missing' },
    ]))

    // Three characters are not a name without a letter among them: the same message, nothing sent.
    for (const digits of ['123', '12 34', '1.2']) {
      fireEvent.change(name, { target: { value: digits } })
      expect(shown()).toBe(short)
      expect(name.getAttribute('aria-invalid')).toBe('true')
      fireEvent.submit(form)
      expect(document.activeElement).toBe(name)
    }
    expect(wooviMocks.create).not.toHaveBeenCalled()

    // The third character is enough, and nothing asks for a second word.
    fireEvent.change(name, { target: { value: 'ABC' } })
    expect(shown()).toBeNull()
    expect(name.getAttribute('aria-invalid')).toBeNull()
    fireEvent.submit(form)
    await waitFor(() => expect(wooviMocks.create).toHaveBeenCalledWith({
      plan: 'pix-recurring',
      attemptId: 'attempt-1',
      customer: { name: 'ABC', taxId: '11222333000181' },
    }))
  })

  it.each([
    ['pt', 'Nome completo', 'Nome completo ou razão social'],
    ['en', 'Full name', 'Full name or company name'],
    ['es', 'Nombre completo', 'Nombre completo o razón social'],
  ] as const)('labels the name field by the document beside it (%s)', (lang, person, company) => {
    setLang(lang)
    const { container } = renderCheckout({ plan: 'pix-recurring' })
    const form = container.querySelector('.woovi-pix-form') as HTMLFormElement
    const name = form.querySelector('input[name="name"]') as HTMLInputElement
    const taxId = form.querySelector('input[name="taxId"]') as HTMLInputElement
    // The label is the field's whole name: the error under it is not part of it.
    const label = () => name.closest('label')!.querySelector('span')!.textContent
    const labelled = (text: string) => screen.queryByLabelText(text)

    // A person until the document says company: empty, a CPF being typed, a whole CPF.
    for (const document of ['', '123.456.789', CPF, '11.222.333/0001-8']) {
      fireEvent.change(taxId, { target: { value: document } })
      expect(label()).toBe(person)
      expect(labelled(person)).toBe(name)
      expect(labelled(company)).toBeNull()
    }

    // A CNPJ, with or without its punctuation: the field also takes the registered name.
    for (const document of [CNPJ, '11222333000181']) {
      fireEvent.change(taxId, { target: { value: document } })
      expect(label()).toBe(company)
      expect(labelled(company)).toBe(name)
      expect(labelled(person)).toBeNull()
    }

    // Back to a CPF, back to the person's label; what was typed in the name stays.
    fireEvent.change(name, { target: { value: 'Natura' } })
    fireEvent.change(taxId, { target: { value: CPF } })
    expect(label()).toBe(person)
    expect(name.value).toBe('Natura')
  })

  it.each([
    ['pt', 'Informe nome e sobrenome.'],
    ['en', 'Enter your first and last name.'],
    ['es', 'Indica nombre y apellido.'],
  ] as const)('judges the same one-word name by the document beside it (%s)', async (lang, surname) => {
    setLang(lang)
    wooviMocks.create.mockResolvedValue(pendingCheckout({ plan: 'pix-recurring' }))
    const { container } = renderCheckout({ plan: 'pix-recurring' })
    const form = container.querySelector('.woovi-pix-form') as HTMLFormElement
    const name = form.querySelector('input[name="name"]') as HTMLInputElement
    const taxId = form.querySelector('input[name="taxId"]') as HTMLInputElement
    const shown = () => document.getElementById(name.getAttribute('aria-describedby') ?? '')?.textContent ?? null

    // The name comes first in the form. Until the document says person or company, one word is not
    // judged: a company would be asked for a surname before it could type its CNPJ.
    fireEvent.change(name, { target: { value: 'Natura' } })
    fireEvent.blur(name)
    expect(shown()).toBeNull()
    for (const unfinished of ['', '123.456.789', '123.456.789-01', '11.222.333/0001-8', '11.222.333/0001-80']) {
      fireEvent.change(taxId, { target: { value: unfinished } })
      expect(shown()).toBeNull()
    }
    expect(events('pix_form_field_error')).toEqual([])
    // The document's own field holds the form meanwhile.
    fireEvent.submit(form)
    expect(document.activeElement).toBe(taxId)
    expect(wooviMocks.create).not.toHaveBeenCalled()

    // A CPF: a person, who has a surname.
    fireEvent.change(taxId, { target: { value: CPF } })
    expect(shown()).toBe(surname)
    fireEvent.submit(form)
    expect(document.activeElement).toBe(name)
    expect(wooviMocks.create).not.toHaveBeenCalled()

    // A CNPJ: the same word is the company's name, and the form goes through.
    fireEvent.change(taxId, { target: { value: CNPJ } })
    expect(shown()).toBeNull()
    expect(name.getAttribute('aria-invalid')).toBeNull()
    fireEvent.submit(form)
    await waitFor(() => expect(wooviMocks.create).toHaveBeenCalledWith({
      plan: 'pix-recurring',
      attemptId: 'attempt-1',
      customer: { name: 'Natura', taxId: '11222333000181' },
    }))
  })

  it.each([
    ['a CPF', CPF, '12345678909'],
    ['a CNPJ', CNPJ, '11222333000181'],
  ])('sends the name and %s, with no phone and no address', async (_label, typed, digits) => {
    wooviMocks.create.mockResolvedValue(pendingCheckout({ plan: 'pix-recurring' }))
    renderCheckout({ plan: 'pix-recurring' })

    fillPayer(' Ana Lima ', typed)
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    await waitFor(() => expect(wooviMocks.create).toHaveBeenCalledWith({
      plan: 'pix-recurring',
      attemptId: 'attempt-1',
      customer: { name: 'Ana Lima', taxId: digits },
    }))
    await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
    expect(events('pix_form_field_error')).toEqual([])
  })

  it('retries creation idempotently with the same attemptId', async () => {
    wooviMocks.create
      .mockResolvedValueOnce({ ok: false, error: 'Falha temporária' })
      .mockResolvedValueOnce(pendingCheckout())
    renderCheckout()

    expect(await screen.findByText('Falha temporária')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })).toBeTruthy()

    expect(wooviMocks.create).toHaveBeenCalledTimes(2)
    expect(wooviMocks.create.mock.calls.map(([request]) => request.attemptId)).toEqual([
      'attempt-1',
      'attempt-1',
    ])
  })

  it('resumes an existing recurring attempt once and polls only its canonical id', async () => {
    wooviMocks.create
      .mockResolvedValueOnce({
        ok: false,
        error: 'Já existe uma autorização aberta.',
        resumeAttemptId: 'attempt-canonical',
      })
      .mockResolvedValueOnce(pendingCheckout({
        plan: 'pix-recurring',
        attemptId: 'attempt-canonical',
      }))
    renderCheckout({ plan: 'pix-recurring', attemptId: 'attempt-local' })

    fillPayer()
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
    await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledWith('attempt-canonical', undefined))
    expect(wooviMocks.status).not.toHaveBeenCalledWith('attempt-local', undefined)
    expect(wooviMocks.create).toHaveBeenCalledTimes(2)
    expect(wooviMocks.create.mock.calls.map(([request]) => request.attemptId)).toEqual([
      'attempt-local',
      'attempt-canonical',
    ])
    expect(wooviMocks.create.mock.calls[1][0].customer).toEqual(wooviMocks.create.mock.calls[0][0].customer)
  })

  // QA of #145: a second tab that opens while the first one's charge is still being created at Woovi
  // gets `409 woovi-checkout-in-progress`. Nothing is wrong and the code exists in a moment, so the
  // screen waits and asks again by itself. tests/woovi-one-open-pix-page.test.tsx plays the race
  // against the real woovi-checkout; here the rules of the wait, one by one.
  describe('a charge another request of the account is still creating', () => {
    const BEING_CREATED = {
      ok: false,
      code: 'woovi-checkout-in-progress',
      error: 'Seu PIX está sendo preparado. Aguarde alguns segundos e tente novamente.',
    }
    const PREPARING = { pt: 'Preparando seu PIX…', en: 'Preparing your PIX…', es: 'Preparando tu PIX…' } as const
    const askedAttempts = () => wooviMocks.create.mock.calls.map(([request]) => request.attemptId)

    /**
     * The 1.5 s the screen waits between two tries, without the wait: each one is kept here and
     * `end()` ends the one that is running. Every other timer of the page runs as usual.
     */
    function heldWaits() {
      const realSetTimeout = window.setTimeout.bind(window)
      const waits: Array<() => void> = []
      vi.spyOn(window, 'setTimeout').mockImplementation(((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
        if (delay !== 1_500) return realSetTimeout(handler, delay, ...rest)
        waits.push(handler as () => void)
        return 0
      }) as typeof window.setTimeout)
      return {
        /** How many waits the screen started so far. */
        started: () => waits.length,
        /** The screen is in its `count`-th wait: that many started, and nothing new was asked. */
        running: (count: number) => waitFor(() => expect(waits.length).toBe(count)),
        end: async () => {
          const wait = waits[waits.length - 1]
          await act(async () => { wait() })
        },
      }
    }

    afterEach(() => { vi.restoreAllMocks() })

    it.each(['pt', 'en', 'es'] as const)('keeps saying the PIX is being prepared and asks again by itself, with no error (%s)', async (lang) => {
      setLang(lang)
      const waits = heldWaits()
      wooviMocks.create
        .mockResolvedValueOnce(BEING_CREATED)
        .mockResolvedValueOnce(pendingCheckout())
      renderCheckout()

      await waits.running(1)
      // The wait is the same quiet state the first request shows, announced as a status.
      expect(screen.getByRole('status').textContent).toContain(PREPARING[lang])
      expect(screen.queryByRole('alert')).toBeNull()
      // Nothing is asked while the wait runs.
      expect(wooviMocks.create).toHaveBeenCalledTimes(1)

      await waits.end()
      expect(await screen.findByLabelText(/PIX/, { selector: 'textarea' })).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
      // The same attempt both times: Woovi holds one charge per attempt, so no second one is opened.
      expect(askedAttempts()).toEqual(['attempt-1', 'attempt-1'])
      expect(waits.started()).toBe(1)
      expect(events('pix_qr_generated')).toEqual([{ plan: 'pix', layout: 'desktop', regenerated: false }])
    })

    it('shows the error only after four new tries got the same answer, and "Tentar novamente" starts over', async () => {
      const waits = heldWaits()
      wooviMocks.create.mockResolvedValue(BEING_CREATED)
      renderCheckout()

      for (let retry = 1; retry <= 4; retry += 1) {
        await waits.running(retry)
        expect(wooviMocks.create).toHaveBeenCalledTimes(retry)
        expect(screen.getByText(PREPARING.pt)).toBeTruthy()
        expect(screen.queryByRole('alert')).toBeNull()
        await waits.end()
      }

      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('O PIX não abriu')
      expect(alert.textContent).toContain(BEING_CREATED.error)
      // The first request and four new tries. No fifth wait is started.
      expect(wooviMocks.create).toHaveBeenCalledTimes(5)
      expect(waits.started()).toBe(4)

      // The player's own retry is a new round, with its own waits.
      wooviMocks.create.mockReset()
      wooviMocks.create.mockResolvedValueOnce(BEING_CREATED).mockResolvedValueOnce(pendingCheckout())
      fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
      await waits.running(5)
      expect(screen.queryByRole('alert')).toBeNull()
      await waits.end()
      expect(await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })).toBeTruthy()
      expect(askedAttempts()).toEqual(['attempt-1', 'attempt-1'])
    })

    it('asks again for the attempt the server sent it to, not for its own', async () => {
      const waits = heldWaits()
      // Another browser of the account: its own attempt is sent to the open one, which is being created.
      wooviMocks.create
        .mockResolvedValueOnce({ ok: false, code: 'woovi-active-checkout', error: 'Já existe um PIX aberto.', resumeAttemptId: 'attempt-open' })
        .mockResolvedValueOnce(BEING_CREATED)
        .mockResolvedValueOnce(BEING_CREATED)
        .mockResolvedValueOnce(pendingCheckout({ attemptId: 'attempt-open' }))
      renderCheckout()

      await waits.running(1)
      await waits.end()
      await waits.running(2)
      expect(screen.queryByRole('alert')).toBeNull()
      await waits.end()

      await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
      expect(askedAttempts()).toEqual(['attempt-1', 'attempt-open', 'attempt-open', 'attempt-open'])
      await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledWith('attempt-open', undefined))
      expect(wooviMocks.status).not.toHaveBeenCalledWith('attempt-1', undefined)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('follows the server when a new try names another attempt (the one it waited for ended meanwhile)', async () => {
      const waits = heldWaits()
      wooviMocks.create
        .mockResolvedValueOnce({ ok: false, code: 'woovi-active-checkout', error: 'Já existe um PIX aberto.', resumeAttemptId: 'attempt-open' })
        .mockResolvedValueOnce(BEING_CREATED)
        .mockResolvedValueOnce({ ok: false, code: 'woovi-active-checkout', error: 'Já existe um PIX aberto.', resumeAttemptId: 'attempt-next' })
        .mockResolvedValueOnce(pendingCheckout({ attemptId: 'attempt-next' }))
      renderCheckout()

      await waits.running(1)
      await waits.end()
      await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
      expect(askedAttempts()).toEqual(['attempt-1', 'attempt-open', 'attempt-open', 'attempt-next'])
      await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledWith('attempt-next', undefined))
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('follows one attempt per answer: a server that keeps naming another one is not chased', async () => {
      const waits = heldWaits()
      // It names a new attempt ten times over (and then stops, so a chase would end and be counted).
      wooviMocks.create.mockImplementation(async (request: { attemptId: string }) => ({
        ok: false,
        code: 'woovi-active-checkout',
        error: 'Já existe um PIX aberto.',
        ...(wooviMocks.create.mock.calls.length <= 10 ? { resumeAttemptId: `${request.attemptId}-next` } : {}),
      }))
      renderCheckout()

      expect((await screen.findByRole('alert')).textContent).toContain('Já existe um PIX aberto.')
      expect(askedAttempts()).toEqual(['attempt-1', 'attempt-1-next'])
      expect(waits.started()).toBe(0)
    })

    it.each([
      ['an answer with no code (no network)', { ok: false, error: 'Não foi possível consultar a Woovi. Tente novamente.' }],
      ['Woovi out', { ok: false, code: 'woovi-unavailable', error: 'Pix indisponível no momento.' }],
      ['a provider error', { ok: false, code: 'woovi-api-error', error: 'Não foi possível consultar a Woovi. Tente novamente.' }],
      ['a closed promo', { ok: false, code: 'billing-promo-closed', error: 'Essa promoção está fechada.' }],
    ])('shows %s at once, with one request and no wait', async (_what, failure) => {
      const waits = heldWaits()
      wooviMocks.create.mockResolvedValue(failure)
      renderCheckout()

      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('O PIX não abriu')
      expect(alert.textContent).toContain(failure.error)
      expect(wooviMocks.create).toHaveBeenCalledTimes(1)
      expect(waits.started()).toBe(0)
    })

    it('asks nothing more once the player left the checkout during the wait', async () => {
      const waits = heldWaits()
      wooviMocks.create.mockResolvedValue(BEING_CREATED)
      const { unmount } = renderCheckout()
      await waits.running(1)

      unmount()
      await waits.end()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(wooviMocks.create).toHaveBeenCalledTimes(1)
      expect(waits.started()).toBe(1)
    })

    it('drops the wait of a plan the host replaced: only the new plan is asked for', async () => {
      const waits = heldWaits()
      wooviMocks.create.mockImplementation(async (request: { plan: string; attemptId: string }) => request.attemptId === 'attempt-old'
        ? BEING_CREATED
        : pendingCheckout({ plan: request.plan, attemptId: request.attemptId }))
      const onPaid = vi.fn()
      const onBack = vi.fn()
      const { rerender } = render(<WooviPixCheckout plan="pix" attemptId="attempt-old" onPaid={onPaid} onBack={onBack} />)
      await waits.running(1)

      rerender(<WooviPixCheckout plan="patron-pix" attemptId="attempt-new" onPaid={onPaid} onBack={onBack} />)
      await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
      await waits.end()
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(askedAttempts()).toEqual(['attempt-old', 'attempt-new'])
      expect(screen.getByRole('img', { name: 'QR Code do pagamento PIX' })).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('waits the same way for a PIX Automático, and brings the form back with the reason after the last try', async () => {
      const waits = heldWaits()
      wooviMocks.create.mockResolvedValue(BEING_CREATED)
      renderCheckout({ plan: 'pix-recurring' })
      fillPayer()
      fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

      for (let retry = 1; retry <= 4; retry += 1) {
        await waits.running(retry)
        // The form is away while the screen waits: no second authorization can be sent meanwhile.
        expect(screen.getByText(PREPARING.pt)).toBeTruthy()
        expect(screen.queryByRole('button', { name: SUBMIT })).toBeNull()
        expect(screen.queryByRole('alert')).toBeNull()
        await waits.end()
      }

      expect((await screen.findByRole('alert')).textContent).toBe(BEING_CREATED.error)
      expect((screen.getByLabelText('Nome completo') as HTMLInputElement).value).toBe('Ana Lima')
      expect(wooviMocks.create).toHaveBeenCalledTimes(5)
      // Every try sent the same payer under the same attempt.
      const payer = { name: 'Ana Lima', taxId: '12345678909' }
      expect(wooviMocks.create.mock.calls.map(([request]) => [request.attemptId, request.customer])).toEqual(
        Array.from({ length: 5 }, () => ['attempt-1', payer]),
      )
    })
  })

  it('brings the form back after a refusal with the reason and everything that was typed', async () => {
    wooviMocks.create
      .mockResolvedValueOnce({ ok: false, error: 'A Woovi não aceitou esses dados. Confira o nome e o CPF ou CNPJ e tente de novo.' })
      .mockResolvedValueOnce(pendingCheckout({ plan: 'pix-recurring' }))
    renderCheckout({ plan: 'pix-recurring' })

    fillPayer('Ana Lima', CPF)
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    // No error screen in between: the form itself returns, with the reason above its button.
    expect((await screen.findByRole('alert')).textContent).toContain('A Woovi não aceitou esses dados')
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull()
    expect((screen.getByLabelText('Nome completo') as HTMLInputElement).value).toBe('Ana Lima')
    expect((screen.getByLabelText('CPF ou CNPJ') as HTMLInputElement).value).toBe(CPF)
    expect(screen.queryByLabelText('CEP')).toBeNull()
    expect(events('pix_form_field_error')).toEqual([{ plan: 'pix-recurring', field: 'form', reason: 'server' }])

    fill('CPF ou CNPJ', CNPJ)
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))
    await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })

    expect(wooviMocks.create).toHaveBeenCalledTimes(2)
    expect(wooviMocks.create.mock.calls.map(([request]) => request.attemptId)).toEqual([
      'attempt-1',
      'attempt-1',
    ])
    expect(wooviMocks.create.mock.calls[1][0].customer).toEqual({ name: 'Ana Lima', taxId: '11222333000181' })
  })

  it('marks the field the server could not use and keeps the rest', async () => {
    wooviMocks.create.mockResolvedValueOnce({ ok: false, error: 'Confira os dados informados e tente novamente.', field: 'taxId' })
    renderCheckout({ plan: 'pix-recurring' })

    fillPayer('Ana Lima', CPF)
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    const taxId = await screen.findByLabelText('CPF ou CNPJ') as HTMLInputElement
    expect(taxId.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(taxId.getAttribute('aria-describedby')!)?.textContent).toBe('Confira este campo.')
    expect(screen.getByLabelText('Nome completo').getAttribute('aria-invalid')).toBeNull()
    expect(taxId.value).toBe(CPF)
    expect(events('pix_form_field_error')).toEqual([{ plan: 'pix-recurring', field: 'tax_id', reason: 'server' }])

    // Editing the field takes the server's mark away.
    fill('CPF ou CNPJ', CNPJ)
    expect(taxId.getAttribute('aria-invalid')).toBeNull()
  })

  it('asks for the address only after Woovi refuses a request without one, and then sends it', async () => {
    wooviMocks.create
      .mockResolvedValueOnce({ ok: false, error: 'A Woovi não aceitou esses dados.', askAddress: true })
      .mockResolvedValueOnce(pendingCheckout({ plan: 'pix-recurring' }))
    renderCheckout({ plan: 'pix-recurring' })

    fillPayer('Ana Lima', CPF)
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    expect((await screen.findByRole('alert')).textContent)
      .toBe('A Woovi não aceitou o pedido só com nome e CPF. Confira os dois e informe o endereço para tentar de novo.')
    expect((screen.getByLabelText('Nome completo') as HTMLInputElement).value).toBe('Ana Lima')
    expect((screen.getByLabelText('CPF ou CNPJ') as HTMLInputElement).value).toBe(CPF)
    expect(events('pix_form_field_error')).toEqual([{ plan: 'pix-recurring', field: 'address', reason: 'provider_asked' }])

    // The address is part of the form now: an empty one is not sent.
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))
    expect(screen.getByText('Informe o CEP com 8 dígitos.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('CEP'))
    expect(wooviMocks.create).toHaveBeenCalledTimes(1)

    const address: Array<[string, string]> = [
      ['CEP', '01310-100'],
      ['Estado', 'sp'],
      ['Rua', 'Avenida Paulista'],
      ['Número', '1000'],
      ['Bairro', 'Bela Vista'],
      ['Cidade', 'São Paulo'],
    ]
    for (const [label, value] of address) fill(label, value)
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
    expect(wooviMocks.create.mock.calls[1][0]).toEqual({
      plan: 'pix-recurring',
      attemptId: 'attempt-1',
      customer: {
        name: 'Ana Lima',
        taxId: '12345678909',
        address: {
          zipcode: '01310100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
          country: 'BR',
        },
      },
    })
  })

  it('ignores an old checkout response after the parent changes plan and attempt', async () => {
    let resolveOld: (result: ReturnType<typeof pendingCheckout>) => void = () => {}
    wooviMocks.create.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
    const onPaid = vi.fn()
    const onBack = vi.fn()
    const { rerender } = render(
      <WooviPixCheckout plan="pix" attemptId="attempt-old" onPaid={onPaid} onBack={onBack} />,
    )

    rerender(
      <WooviPixCheckout plan="pix-recurring" attemptId="attempt-new" onPaid={onPaid} onBack={onBack} />,
    )
    await act(async () => resolveOld(pendingCheckout({ attemptId: 'attempt-old' })))

    expect(screen.getByText('Dados para o PIX Automático')).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'QR Code do pagamento PIX' })).toBeNull()
    expect(wooviMocks.status).not.toHaveBeenCalledWith('attempt-old', undefined)
  })

  it('selects the copy-and-paste code when the clipboard is blocked', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) },
    })
    renderCheckout()
    const code = await screen.findByLabelText('PIX Copia e Cola') as HTMLTextAreaElement

    fireEvent.click(screen.getByRole('button', { name: 'Copiar código PIX' }))

    expect(await screen.findByText(/código ficou selecionado/i)).toBeTruthy()
    expect(document.activeElement).toBe(code)
    expect(code.selectionStart).toBe(0)
    expect(code.selectionEnd).toBe(code.value.length)
  })

  it('generates the QR locally when Woovi returns only the bank code', async () => {
    wooviMocks.create.mockResolvedValue(pendingCheckout({ qrCodeImage: undefined }))
    renderCheckout()

    expect((await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })).getAttribute('src'))
      .toBe('data:image/png;base64,bG9jYWwtY3I=')
    expect(qrMocks.toDataURL).toHaveBeenCalledWith(
      '00020101021226850014br.gov.bcb.pix',
      expect.objectContaining({ errorCorrectionLevel: 'M' }),
    )
  })

  it('does not show success for an approved authorization while payment is pending', async () => {
    wooviMocks.status.mockResolvedValue(pendingStatus({ paid: true, mandateStatus: 'approved' }))
    const { onPaid } = renderCheckout({ plan: 'pix-recurring' })

    // Recurring checkout waits for explicit customer submission.
    fillPayer('Bia Souza', CPF)
    fireEvent.click(screen.getByRole('button', { name: SUBMIT }))

    await waitFor(() => expect(wooviMocks.status).toHaveBeenCalled())
    expect(screen.queryByText('Pagamento confirmado')).toBeNull()
    expect(onPaid).not.toHaveBeenCalled()
  })

  it('shows success and refreshes the parent only after PAID', async () => {
    wooviMocks.status.mockResolvedValue({ ok: true, status: 'paid', paid: true, paidUntil: '2026-10-10T00:00:00Z' })
    const { onPaid } = renderCheckout()

    expect(await screen.findByText('Pagamento confirmado')).toBeTruthy()
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1))
  })

  it('replaces an expired code in place, under a new attempt that the browser resumes', async () => {
    const stored = '38-0:woovi-attempt:user-1:pix'
    localStorage.setItem(stored, 'attempt-1')
    // The real status call forgets an attempt that ended, as here.
    wooviMocks.status.mockImplementationOnce(async (attempt: string) => {
      clearWooviAttempt(attempt)
      return { ok: true, status: 'expired', paid: false }
    })
    const onPlans = vi.fn()
    const { onBack } = renderCheckout({ onPlans })

    const ended = (await screen.findByText('Este código expirou sem confirmação.')).closest('[role="alert"]') as HTMLElement
    const another = [...ended.querySelectorAll('button')].find((button) => button.textContent === 'Gerar outro código')!
    expect(screen.queryByRole('img', { name: 'QR Code do pagamento PIX' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull()
    expect(wooviMocks.create).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(stored)).toBeNull()

    wooviMocks.create.mockImplementationOnce(async (request: { attemptId: string }) =>
      pendingCheckout({ attemptId: request.attemptId, brCode: '00020101021226850014br.gov.bcb.pix-new' }))
    fireEvent.click(another)

    expect(await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })).toBeTruthy()
    expect(wooviMocks.create).toHaveBeenCalledTimes(2)
    // The ended attempt is never asked again: its charge would come back expired.
    const fresh = wooviMocks.create.mock.calls[1][0].attemptId
    expect(fresh).toMatch(/^[0-9a-f-]{36}$/)
    expect(fresh).not.toBe('attempt-1')
    await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledWith(fresh, undefined))
    // A reload resumes the code on screen instead of opening a third charge.
    expect(localStorage.getItem(stored)).toBe(fresh)
    expect(events('pix_qr_generated')).toEqual([
      { plan: 'pix', layout: 'desktop', regenerated: false },
      { plan: 'pix', layout: 'desktop', regenerated: true },
    ])
    expect(onBack).not.toHaveBeenCalled()
    expect(onPlans).not.toHaveBeenCalled()
  })

  it('stores the new code also when its first request failed and "Tentar novamente" got it', async () => {
    const stored = '38-0:woovi-attempt:user-1:pix'
    localStorage.setItem(stored, 'attempt-1')
    wooviMocks.status.mockImplementationOnce(async (attempt: string) => {
      clearWooviAttempt(attempt)
      return { ok: true, status: 'expired', paid: false }
    })
    renderCheckout()
    const ended = (await screen.findByText('Este código expirou sem confirmação.')).closest('[role="alert"]') as HTMLElement

    wooviMocks.create
      .mockResolvedValueOnce({ ok: false, error: 'Pix indisponível no momento.' })
      .mockImplementationOnce(async (request: { attemptId: string }) => pendingCheckout({ attemptId: request.attemptId }))
    fireEvent.click([...ended.querySelectorAll('button')].find((button) => button.textContent === 'Gerar outro código')!)
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar novamente' }))

    await screen.findByLabelText('PIX Copia e Cola')
    const fresh = wooviMocks.create.mock.calls[2][0].attemptId
    expect(fresh).toBe(wooviMocks.create.mock.calls[1][0].attemptId)
    expect(localStorage.getItem(stored)).toBe(fresh)
  })

  it('keeps the way back beside "Gerar outro código" on an ended PIX', async () => {
    wooviMocks.status.mockResolvedValue({ ok: true, status: 'expired', paid: false })
    const { onBack } = renderCheckout()

    await screen.findByText('Este código expirou sem confirmação.')
    expect(screen.getByRole('button', { name: 'Gerar outro código' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'voltar às formas de pagamento' }))
    expect(onBack).toHaveBeenCalledOnce()
    expect(wooviMocks.create).toHaveBeenCalledTimes(1)
  })

  it('sends "Voltar aos planos" to the plans the host names, not back to the account (QA 11/11)', async () => {
    wooviMocks.create.mockResolvedValue(pendingCheckout({ plan: 'black-2026-member-annual-pix' }))
    wooviMocks.status.mockResolvedValue({ ok: true, status: 'canceled', paid: false, reason: 'superseded' })
    const onPlans = vi.fn()
    const { onBack } = renderCheckout({ plan: 'black-2026-member-annual-pix', onPlans })

    fireEvent.click(await screen.findByRole('button', { name: 'Voltar aos planos' }))
    expect(onPlans).toHaveBeenCalledOnce()
    expect(onBack).not.toHaveBeenCalled()
  })

  it.each([
    ['pt', 'PIX cancelado', 'Este PIX foi cancelado porque você escolheu outro pagamento.', 'Voltar aos planos', 'QR Code do pagamento PIX'],
    ['en', 'PIX canceled', 'This PIX was canceled because you chose another payment method.', 'Back to plans', 'PIX payment QR code'],
    ['es', 'PIX cancelado', 'Este PIX se canceló porque elegiste otra forma de pago.', 'Volver a los planes', 'Código QR del pago PIX'],
  ] as const)('replaces the QR with why it ended once the card checkout of the offer canceled it (%s, QA 11/11)', async (lang, title, text, back, qrName) => {
    setLang(lang)
    const setIntervalSpy = vi.spyOn(window, 'setInterval')
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval')
    try {
      wooviMocks.create.mockResolvedValue(pendingCheckout({ plan: 'black-2026-member-annual-pix' }))
      // The QR is on screen while its poll runs; the answer says the card checkout deleted it.
      let answer!: (value: unknown) => void
      wooviMocks.status.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      const { onBack, onPaid } = renderCheckout({ plan: 'black-2026-member-annual-pix' })
      expect(await screen.findByRole('img', { name: qrName })).toBeTruthy()
      await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))
      await act(async () => answer({ ok: true, status: 'canceled', paid: false, reason: 'superseded' }))

      const alert = screen.getByRole('alert')
      expect(alert.querySelector('strong')?.textContent).toBe(title)
      expect(alert.querySelector('p')?.textContent).toBe(text)
      expect(screen.queryByRole('img', { name: qrName })).toBeNull()
      expect(document.querySelector('.woovi-pix-code textarea')).toBeNull()
      expect(document.querySelector('.woovi-pix-awaiting')).toBeNull()
      // Nothing polls the deleted QR any more.
      const pollTimers = setIntervalSpy.mock.calls.flatMap(([, delay], index) => delay === 3_000 ? [setIntervalSpy.mock.results[index].value] : [])
      expect(pollTimers).toHaveLength(1)
      expect(clearIntervalSpy).toHaveBeenCalledWith(pollTimers[0])
      fireEvent.click(screen.getByRole('button', { name: back }))
      expect(onBack).toHaveBeenCalledOnce()
      expect(onPaid).not.toHaveBeenCalled()
    } finally {
      setIntervalSpy.mockRestore()
      clearIntervalSpy.mockRestore()
    }
  })

  it('keeps the plain ending for a canceled PIX the player did not replace', async () => {
    wooviMocks.status.mockResolvedValue({ ok: true, status: 'canceled', paid: false })
    renderCheckout()
    expect(await screen.findByText('Este PIX não foi concluído.')).toBeTruthy()
    expect(screen.getByText('PIX encerrado')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Gerar outro código' })).toBeTruthy()
  })

  // 0184: the server sells no plan of its own to an account whose App Store or Google Play subscription
  // renews. Another try gets the same answer, so the error offers only the way back.
  it.each([
    ['pt', 'Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.', 'O PIX não abriu', 'Tentar novamente', 'voltar às formas de pagamento'],
    ['en', 'Your subscription is managed by the App Store / Google Play. To change your plan, use the app.', 'PIX did not open', 'Try again', 'back to payment methods'],
    ['es', 'Tu suscripción la gestiona App Store / Google Play. Para cambiar de plan, usa la app.', 'PIX no se abrió', 'Intentar de nuevo', 'volver a las formas de pago'],
  ] as const)('offers no retry when the plan is refused next to a store subscription (%s)', async (lang, note, title, retry, back) => {
    setLang(lang)
    wooviMocks.create.mockResolvedValue({ ok: false, error: note, code: 'billing-store-subscription-active' })
    const { onBack, onPaid } = renderCheckout({ plan: 'black-2026-member-annual-pix' })

    const alert = (await screen.findByText(note)).closest('[role="alert"]') as HTMLElement
    expect(alert.querySelector('strong')?.textContent).toBe(title)
    expect(screen.queryByRole('button', { name: retry })).toBeNull()
    expect([...alert.querySelectorAll('button')].map((button) => button.textContent)).toEqual([back])
    fireEvent.click(screen.getByRole('button', { name: back }))
    expect(onBack).toHaveBeenCalledOnce()
    expect(onPaid).not.toHaveBeenCalled()
    expect(wooviMocks.create).toHaveBeenCalledTimes(1)
    expect(wooviMocks.status).not.toHaveBeenCalled()
  })

  it('cleans up polling and countdown timers when the checkout leaves the page', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval')
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval')
    wooviMocks.create.mockResolvedValue(pendingCheckout({ expiresAt: new Date(Date.now() + 60_000).toISOString() }))

    const { unmount } = renderCheckout()
    await screen.findByText('Aguardando o banco')
    await waitFor(() => {
      expect(setIntervalSpy.mock.calls.some(([, delay]) => delay === 3_000)).toBe(true)
      expect(setIntervalSpy.mock.calls.some(([, delay]) => delay === 1_000)).toBe(true)
    })

    const timerIds = setIntervalSpy.mock.calls.flatMap(([, delay], index) =>
      delay === 3_000 || delay === 1_000 ? [setIntervalSpy.mock.results[index].value] : [],
    )
    unmount()
    for (const timerId of timerIds) expect(clearIntervalSpy).toHaveBeenCalledWith(timerId)
    setIntervalSpy.mockRestore()
    clearIntervalSpy.mockRestore()
  })

  it('shows the 24 hours of a PIX in hours, not as 1439 minutes, in the three languages', async () => {
    const labels = { pt: 'Expira em', en: 'Expires in', es: 'Vence en' } as const
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      wooviMocks.create.mockResolvedValue(pendingCheckout({ expiresAt: new Date(Date.now() + 86_400_000).toISOString() }))
      const { container, unmount } = renderCheckout()
      await waitFor(() => expect(container.querySelector('.woovi-pix-expiry')).toBeTruthy())
      expect(container.querySelector('.woovi-pix-expiry')?.textContent)
        .toMatch(new RegExp(`^${labels[lang]} (24:00:00|23:59:5\\d)$`))
      unmount()
    }
  })

  it('keeps minutes and seconds for a PIX with less than one hour left', async () => {
    wooviMocks.create.mockResolvedValue(pendingCheckout({ expiresAt: new Date(Date.now() + 600_000).toISOString() }))
    const { container } = renderCheckout()
    await waitFor(() => expect(container.querySelector('.woovi-pix-expiry')).toBeTruthy())
    expect(container.querySelector('.woovi-pix-expiry')?.textContent).toMatch(/^Expira em (10:00|09:5\d)$/)
  })

  it('holds the floating AdSense formats while the payment screen is open (QA 17/11)', async () => {
    // The search-intent chip, as AdSense adds it: a child of <html>, above the payment drawer.
    const chip = document.createElement('div')
    chip.id = 'google-anno-sa'
    chip.setAttribute('style', 'display: initial !important; clip-path: initial !important; position: fixed !important; z-index: 1000 !important;')
    document.documentElement.appendChild(chip)
    try {
      const { unmount } = renderCheckout()
      await screen.findByText('Aguardando o banco')
      expect(chip.style.getPropertyValue('clip-path')).toBe('inset(50%)')
      expect(chip.style.getPropertyPriority('clip-path')).toBe('important')

      unmount()
      expect(chip.style.getPropertyValue('clip-path')).toBe('initial')
      expect(chip.style.getPropertyPriority('clip-path')).toBe('important')
    } finally {
      chip.remove()
    }
  })

  describe('the bank code first on a phone', () => {
    const EXPIRES = () => new Date(Date.now() + 86_400_000).toISOString()

    it('leads with a big copy button and keeps the QR folded until asked for', async () => {
      onPhone()
      wooviMocks.create.mockResolvedValue(pendingCheckout({ expiresAt: EXPIRES() }))
      const { container } = renderCheckout()

      const copy = await screen.findByRole('button', { name: 'Copiar código PIX' })
      expect(container.querySelector('.woovi-pix-payment-phone')).toBeTruthy()
      // First thing of the payment block, in the green of the main action.
      expect(container.querySelector('.woovi-pix-payment')?.firstElementChild).toBe(copy)
      expect(copy.className).toContain('green')
      expect(screen.queryByRole('img', { name: 'QR Code do pagamento PIX' })).toBeNull()
      // The deadline and the way to another code sit right under the button, before the steps.
      const order = [...container.querySelectorAll('.woovi-pix-copy, .woovi-pix-validity, .woovi-pix-instructions, .woovi-pix-qr-toggle, .woovi-pix-code')]
        .map((element) => element.className.split(' ').find((name) => name.startsWith('woovi-pix-')))
      expect(order).toEqual(['woovi-pix-copy', 'woovi-pix-validity', 'woovi-pix-instructions', 'woovi-pix-qr-toggle', 'woovi-pix-code'])
      expect(container.querySelector('.woovi-pix-expiry')?.textContent).toMatch(/^Expira em (24:00:00|23:59:5\d)$/)
      expect(screen.getByText('Copie e pague no app do banco')).toBeTruthy()
      expect(screen.getByText('Cole o código e confirme o pagamento de R$ 12.')).toBeTruthy()
      expect(screen.queryByText('Escaneie e pague no banco')).toBeNull()

      const toggle = screen.getByRole('button', { name: 'Mostrar o QR Code' })
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(toggle)
      expect(screen.getByRole('img', { name: 'QR Code do pagamento PIX' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Esconder o QR Code' }).getAttribute('aria-expanded')).toBe('true')
      fireEvent.click(screen.getByRole('button', { name: 'Esconder o QR Code' }))
      expect(screen.queryByRole('img', { name: 'QR Code do pagamento PIX' })).toBeNull()
    })

    it('keeps the wide screen as it was: the QR open, no fold, the scan steps', async () => {
      wooviMocks.create.mockResolvedValue(pendingCheckout({ expiresAt: EXPIRES() }))
      const { container } = renderCheckout()

      const copy = await screen.findByRole('button', { name: 'Copiar código PIX' })
      expect(container.querySelector('.woovi-pix-payment-phone')).toBeNull()
      expect(copy.className).not.toContain('green')
      expect(screen.getByRole('img', { name: 'QR Code do pagamento PIX' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Mostrar o QR Code' })).toBeNull()
      expect(screen.getByText('Escaneie e pague no banco')).toBeTruthy()
      // The deadline stays under the QR, now with the way to another code beside it.
      const validity = container.querySelector('.woovi-pix-qr-wrap .woovi-pix-validity')!
      expect(validity.querySelector('.woovi-pix-expiry')?.textContent).toMatch(/^Expira em /)
      expect(validity.querySelector('button')?.textContent).toBe('Gerar outro código')
    })

    it.each([
      ['pix', 'Copie e pague no app do banco', 'Cole o código e confirme o pagamento de R$ 12.'],
      ['black-2026-member-annual-pix', 'Copie e pague no app do banco', 'Cole o código e confirme o pagamento de R$ 59.'],
      ['pix-recurring', 'Copie e autorize no app do banco', 'Cole o código e confirme a primeira cobrança e o PIX Automático.'],
    ] as const)('does it for the one-off PIX, the year and PIX Automático (%s)', async (plan, title, step) => {
      onPhone()
      wooviMocks.create.mockResolvedValue(pendingCheckout({ plan }))
      const { container } = renderCheckout({ plan })
      if (plan === 'pix-recurring') {
        fillPayer()
        fireEvent.click(screen.getByRole('button', { name: SUBMIT }))
      }

      const copy = await screen.findByRole('button', { name: 'Copiar código PIX' })
      expect(container.querySelector('.woovi-pix-payment')?.firstElementChild).toBe(copy)
      expect(screen.getByText(title)).toBeTruthy()
      expect(screen.getByText(step)).toBeTruthy()
      expect(screen.queryByRole('img', { name: 'QR Code do pagamento PIX' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Gerar outro código' })).toBeTruthy()
      expect(events('pix_qr_generated')).toEqual([{ plan, layout: 'phone', regenerated: false }])
    })

    it.each([
      ['pt', 'Copiar código PIX', 'Mostrar o QR Code', 'Gerar outro código', 'Copie e pague no app do banco'],
      ['en', 'Copy PIX code', 'Show the QR code', 'Create another code', 'Copy and pay in your bank app'],
      ['es', 'Copiar código PIX', 'Mostrar el código QR', 'Generar otro código', 'Copia y paga en la app de tu banco'],
    ] as const)('says it in %s', async (lang, copy, show, another, title) => {
      setLang(lang)
      onPhone()
      renderCheckout()

      expect(await screen.findByRole('button', { name: copy })).toBeTruthy()
      expect(screen.getByRole('button', { name: show })).toBeTruthy()
      expect(screen.getByRole('button', { name: another })).toBeTruthy()
      expect(screen.getByText(title)).toBeTruthy()
    })

    it('shows no fold when there is no QR image to open', async () => {
      onPhone()
      wooviMocks.create.mockResolvedValue(pendingCheckout({ qrCodeImage: undefined }))
      qrMocks.toDataURL.mockRejectedValue(new Error('no canvas'))
      renderCheckout()

      await screen.findByRole('button', { name: 'Copiar código PIX' })
      expect(screen.queryByRole('button', { name: 'Mostrar o QR Code' })).toBeNull()
      expect(screen.getByLabelText('PIX Copia e Cola')).toBeTruthy()
    })
  })

  describe('"Gerar outro código"', () => {
    const CODE = '00020101021226850014br.gov.bcb.pix'
    const NEW_CODE = '00020101021226850014br.gov.bcb.pix-new'
    /** Every one-off plan: none has the one-open-charge rule of the Black Friday offers on the server. */
    const ONE_OFF_PLANS = [
      'pix', 'patron-pix', 'gift-pix', 'gift-patron-pix', 'lifetime-member', 'lifetime-patron', 'patron-pix-annual',
    ] as const

    /** A server that would sell a second charge to whoever asked under another attempt. */
    function sellsAnyAttempt(plan: string) {
      wooviMocks.create.mockImplementation(async (request: { attemptId: string }) => request.attemptId === 'attempt-1'
        ? pendingCheckout({ plan })
        : pendingCheckout({ plan, attemptId: request.attemptId, brCode: NEW_CODE }))
    }

    /** The status poll that is running, without its 3 s wait. */
    async function pollNow(setIntervalSpy: { mock: { calls: unknown[][] } }) {
      const polls = setIntervalSpy.mock.calls.filter(([, delay]) => delay === 3_000)
      await act(async () => { (polls[polls.length - 1][0] as () => void)() })
    }

    it.each([...ONE_OFF_PLANS, 'black-2026-member-annual-pix'] as const)(
      'opens no second charge of %s while the code on screen can still be paid',
      async (plan) => {
        const stored = `38-0:woovi-attempt:user-1:${plan}`
        localStorage.setItem(stored, 'attempt-1')
        sellsAnyAttempt(plan)
        const { onPaid } = renderCheckout({ plan })
        const code = await screen.findByLabelText('PIX Copia e Cola') as HTMLTextAreaElement
        await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledWith('attempt-1', undefined))

        fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))

        expect(await screen.findByText('Este código ainda vale. Continue com ele.')).toBeTruthy()
        expect(code.value).toBe(CODE)
        expect(screen.getByText('Aguardando o banco')).toBeTruthy()
        // One charge: nothing was asked under another attempt, and the browser still resumes this one.
        expect(wooviMocks.create).toHaveBeenCalledTimes(1)
        expect(wooviMocks.status.mock.calls.length).toBeGreaterThanOrEqual(2)
        expect(wooviMocks.status.mock.calls.every(([attempt]) => attempt === 'attempt-1')).toBe(true)
        expect(localStorage.getItem(stored)).toBe('attempt-1')
        expect(events('pix_qr_generated')).toEqual([{ plan, layout: 'desktop', regenerated: false }])
        expect(onPaid).not.toHaveBeenCalled()
      },
    )

    it('confirms a payment the webhook has not delivered yet when the player asks for another code', async () => {
      // Paid in the bank, the screen still says "Aguardando o banco", the player taps "Gerar outro
      // código": the tap reads the code on screen, finds the payment and confirms it. The 3 s poll
      // never runs again here, so the confirmation is the tap's own.
      const startInterval = window.setInterval.bind(window)
      const setIntervalSpy = vi.spyOn(window, 'setInterval').mockImplementation(((handler: TimerHandler, delay?: number) =>
        delay === 3_000 ? 0 : startInterval(handler, delay)) as typeof window.setInterval)
      try {
        let paidInTheBank = false
        wooviMocks.status.mockImplementation(async (attempt: string) => attempt === 'attempt-1' && paidInTheBank
          ? { ok: true, status: 'paid', paid: true }
          : pendingStatus())
        sellsAnyAttempt('lifetime-member')
        const { onPaid } = renderCheckout({ plan: 'lifetime-member' })
        await screen.findByLabelText('PIX Copia e Cola')
        await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledWith('attempt-1', undefined))

        paidInTheBank = true
        fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))

        expect(await screen.findByText('Pagamento confirmado')).toBeTruthy()
        await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1))
        expect(wooviMocks.create).toHaveBeenCalledTimes(1)
        expect(wooviMocks.status).toHaveBeenCalledTimes(2)
      } finally {
        setIntervalSpy.mockRestore()
      }
    })

    it('keeps watching the code on screen after the tap and confirms a payment made with it', async () => {
      const setIntervalSpy = vi.spyOn(window, 'setInterval')
      try {
        let paidInTheBank = false
        wooviMocks.status.mockImplementation(async (attempt: string) => attempt === 'attempt-1' && paidInTheBank
          ? { ok: true, status: 'paid', paid: true }
          : pendingStatus())
        sellsAnyAttempt('lifetime-member')
        const { onPaid } = renderCheckout({ plan: 'lifetime-member' })
        await screen.findByLabelText('PIX Copia e Cola')
        await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledWith('attempt-1', undefined))

        fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))
        // The tap was answered: the button is back.
        await waitFor(() => expect((screen.getByRole('button', { name: 'Gerar outro código' }) as HTMLButtonElement).disabled).toBe(false))

        // The code that was on screen when the player tapped is paid afterwards.
        paidInTheBank = true
        await pollNow(setIntervalSpy)

        expect(await screen.findByText('Pagamento confirmado')).toBeTruthy()
        await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1))
        expect(wooviMocks.status.mock.calls.every(([attempt]) => attempt === 'attempt-1')).toBe(true)
      } finally {
        setIntervalSpy.mockRestore()
      }
    })

    it('says the code ended when the server says so, and only then sells another one', async () => {
      wooviMocks.status.mockResolvedValueOnce(pendingStatus())
      renderCheckout()
      await screen.findByLabelText('PIX Copia e Cola')
      await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))

      wooviMocks.status.mockResolvedValueOnce({ ok: true, status: 'expired', paid: false })
      fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))

      const ended = (await screen.findByText('Este código expirou sem confirmação.')).closest('[role="alert"]') as HTMLElement
      expect(wooviMocks.create).toHaveBeenCalledTimes(1)
      sellsAnyAttempt('pix')
      fireEvent.click([...ended.querySelectorAll('button')].find((button) => button.textContent === 'Gerar outro código')!)

      const code = await screen.findByLabelText('PIX Copia e Cola') as HTMLTextAreaElement
      expect(code.value).toBe(NEW_CODE)
      expect(wooviMocks.create).toHaveBeenCalledTimes(2)
      // The new code starts with a working button, not with the wait of the old tap.
      expect((screen.getByRole('button', { name: 'Gerar outro código' }) as HTMLButtonElement).disabled).toBe(false)
    })

    it('leaves a working button on the new code when the old tap was still unanswered', async () => {
      const setIntervalSpy = vi.spyOn(window, 'setInterval')
      try {
        wooviMocks.status.mockResolvedValueOnce(pendingStatus())
        renderCheckout()
        await screen.findByLabelText('PIX Copia e Cola')
        await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))

        // The tap waits for its answer while the poll learns that the code expired.
        let answerTap!: (value: unknown) => void
        wooviMocks.status
          .mockImplementationOnce(() => new Promise((resolve) => { answerTap = resolve }))
          .mockResolvedValueOnce({ ok: true, status: 'expired', paid: false })
        fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))
        await pollNow(setIntervalSpy)
        const ended = (await screen.findByText('Este código expirou sem confirmação.')).closest('[role="alert"]') as HTMLElement
        sellsAnyAttempt('pix')
        fireEvent.click([...ended.querySelectorAll('button')].find((button) => button.textContent === 'Gerar outro código')!)

        const code = await screen.findByLabelText('PIX Copia e Cola') as HTMLTextAreaElement
        expect(code.value).toBe(NEW_CODE)
        expect((screen.getByRole('button', { name: 'Gerar outro código' }) as HTMLButtonElement).disabled).toBe(false)
        // The late answer about the old code changes nothing on the new one.
        await act(async () => answerTap({ ok: true, status: 'expired', paid: false }))
        expect(code.value).toBe(NEW_CODE)
        expect(screen.getByText('Aguardando o banco')).toBeTruthy()
        expect(wooviMocks.create).toHaveBeenCalledTimes(2)
      } finally {
        setIntervalSpy.mockRestore()
      }
    })

    it('opens no second charge while the server still holds a code whose countdown reached zero', async () => {
      // The clock of the device ran out first: until Woovi ends the charge, it is the open one.
      wooviMocks.create.mockResolvedValue(pendingCheckout({ expiresAt: new Date(Date.now() - 1_000).toISOString() }))
      renderCheckout()
      await screen.findByText('Código expirado · conferindo o pagamento')

      fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))

      expect(await screen.findByText('Ainda estamos conferindo este código. Quando ele for encerrado, dá para gerar outro aqui.')).toBeTruthy()
      expect(screen.queryByText('Este código ainda vale. Continue com ele.')).toBeNull()
      expect(wooviMocks.create).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['answers with an error', async () => ({ ok: false, error: 'Não foi possível consultar a Woovi.' })],
      ['does not answer', async () => { throw new Error('offline') }],
    ])('keeps the code on screen, and payable, when the server %s', async (_case, failure) => {
      wooviMocks.status.mockResolvedValueOnce(pendingStatus())
      renderCheckout()
      const code = await screen.findByLabelText('PIX Copia e Cola') as HTMLTextAreaElement
      await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))

      let answer!: () => void
      wooviMocks.status.mockImplementationOnce(() => new Promise((resolve, reject) => {
        answer = () => { failure().then(resolve, reject) }
      }))
      fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))
      // While the answer is on its way the code stays, and a second tap asks for nothing.
      const busy = screen.getByRole('button', { name: 'Conferindo…' }) as HTMLButtonElement
      expect(busy.getAttribute('aria-disabled')).toBe('true')
      expect(code.value).toBe(CODE)
      const asked = wooviMocks.status.mock.calls.length
      fireEvent.click(busy)
      expect(wooviMocks.status.mock.calls.length).toBe(asked)
      await act(async () => answer())

      expect(await screen.findByText('Não deu para gerar outro agora. O código atual continua valendo.')).toBeTruthy()
      expect(code.value).toBe(CODE)
      expect(screen.getByText('Aguardando o banco')).toBeTruthy()
      expect((screen.getByRole('button', { name: 'Gerar outro código' }) as HTMLButtonElement).disabled).toBe(false)
      expect(wooviMocks.create).toHaveBeenCalledTimes(1)
    })

    describe('keyboard focus and what a screen reader hears', () => {
      /** The link as a keyboard reaches it: focused, then activated. */
      function press(button: HTMLElement) {
        button.focus()
        expect(document.activeElement).toBe(button)
        fireEvent.click(button)
      }

      it('keeps the focus on the link while it checks, and says the answer in a live region that was already there', async () => {
        wooviMocks.status.mockResolvedValueOnce(pendingStatus())
        const { container } = renderCheckout()
        await screen.findByLabelText('PIX Copia e Cola')
        await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))
        // The region is on the page, empty, before there is anything to say.
        const note = container.querySelector('.woovi-pix-validity-note') as HTMLElement
        expect(note.getAttribute('role')).toBe('status')
        expect(note.getAttribute('aria-live')).toBe('polite')
        expect(note.textContent).toBe('')

        let answer!: (value: unknown) => void
        wooviMocks.status.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
        const link = screen.getByRole('button', { name: 'Gerar outro código' }) as HTMLButtonElement
        press(link)

        // A disabled button drops the focus to the page: this one only says it is busy.
        const busy = screen.getByRole('button', { name: 'Conferindo…' }) as HTMLButtonElement
        expect(busy).toBe(link)
        expect(busy.disabled).toBe(false)
        expect(busy.getAttribute('aria-disabled')).toBe('true')
        expect(document.activeElement).toBe(busy)

        await act(async () => answer(pendingStatus()))

        expect(document.activeElement).toBe(link)
        expect(link.textContent).toBe('Gerar outro código')
        expect(link.getAttribute('aria-disabled')).toBeNull()
        expect(container.querySelector('.woovi-pix-validity-note')).toBe(note)
        expect(note.textContent).toBe('Este código ainda vale. Continue com ele.')
      })

      it('moves the focus to the confirmation when the tap finds the payment', async () => {
        wooviMocks.status.mockResolvedValueOnce(pendingStatus())
        renderCheckout({ plan: 'lifetime-member' })
        await screen.findByLabelText('PIX Copia e Cola')
        await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))

        wooviMocks.status.mockResolvedValue({ ok: true, status: 'paid', paid: true })
        press(screen.getByRole('button', { name: 'Gerar outro código' }))

        const paid = (await screen.findByText('Pagamento confirmado')).closest('.woovi-pix-state') as HTMLElement
        await waitFor(() => expect(document.activeElement).toBe(paid))
        expect(paid.getAttribute('aria-live')).toBe('polite')
      })

      it('moves the focus to the message of an ended code, then to the new code', async () => {
        wooviMocks.status.mockResolvedValueOnce(pendingStatus())
        renderCheckout()
        await screen.findByLabelText('PIX Copia e Cola')
        await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))

        wooviMocks.status.mockResolvedValueOnce({ ok: true, status: 'expired', paid: false })
        press(screen.getByRole('button', { name: 'Gerar outro código' }))

        const ended = (await screen.findByText('Este código expirou sem confirmação.')).closest('[role="alert"]') as HTMLElement
        await waitFor(() => expect(document.activeElement).toBe(ended))

        // The new code is asked for from there: the focus follows "Preparando…" to the copy button.
        let deliver!: (value: unknown) => void
        wooviMocks.create.mockImplementationOnce(() => new Promise((resolve) => { deliver = resolve }))
        press([...ended.querySelectorAll('button')].find((button) => button.textContent === 'Gerar outro código')!)
        const preparing = (await screen.findByText('Preparando seu PIX…')).closest('.woovi-pix-state') as HTMLElement
        await waitFor(() => expect(document.activeElement).toBe(preparing))
        expect(preparing.getAttribute('aria-live')).toBe('polite')

        await act(async () => deliver(pendingCheckout({ attemptId: 'attempt-2', brCode: NEW_CODE })))
        const copy = await screen.findByRole('button', { name: 'Copiar código PIX' })
        await waitFor(() => expect(document.activeElement).toBe(copy))
      })

      it('follows a confirmation of the poll too when the focus was on the payment screen', async () => {
        const setIntervalSpy = vi.spyOn(window, 'setInterval')
        try {
          wooviMocks.status.mockResolvedValueOnce(pendingStatus())
          renderCheckout()
          const copy = await screen.findByRole('button', { name: 'Copiar código PIX' })
          await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))
          copy.focus()

          wooviMocks.status.mockResolvedValue({ ok: true, status: 'paid', paid: true })
          await pollNow(setIntervalSpy)

          const paid = (await screen.findByText('Pagamento confirmado')).closest('.woovi-pix-state') as HTMLElement
          await waitFor(() => expect(document.activeElement).toBe(paid))
        } finally {
          setIntervalSpy.mockRestore()
        }
      })

      it('never takes the focus from somewhere else on the page', async () => {
        const setIntervalSpy = vi.spyOn(window, 'setInterval')
        const elsewhere = document.createElement('button')
        document.body.append(elsewhere)
        try {
          wooviMocks.status.mockResolvedValueOnce(pendingStatus())
          renderCheckout()
          await screen.findByLabelText('PIX Copia e Cola')
          await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))
          elsewhere.focus()

          wooviMocks.status.mockResolvedValue({ ok: true, status: 'paid', paid: true })
          await pollNow(setIntervalSpy)

          await screen.findByText('Pagamento confirmado')
          // The text can reach the page before the effect that hands the focus over has run: let it
          // run, so the focus is read after the screen had its chance to take it.
          await act(async () => {})
          expect(document.activeElement).toBe(elsewhere)
        } finally {
          setIntervalSpy.mockRestore()
          elsewhere.remove()
        }
      })

      it('takes the focus of the form to the reason of a refusal', async () => {
        wooviMocks.create.mockResolvedValue({ ok: false, error: 'A Woovi recusou os dados.', field: 'taxId' })
        renderCheckout({ plan: 'pix-recurring' })
        fillPayer()
        press(screen.getByRole('button', { name: SUBMIT }))

        const reason = await screen.findByText('A Woovi recusou os dados.')
        expect(reason.getAttribute('role')).toBe('alert')
        await waitFor(() => expect(document.activeElement).toBe(reason))
      })
    })

    describe('touch area on a phone', () => {
      const stylesheets = ['../src/index.css', '../src/components/WooviPixCheckout.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
      const minHeight = (element: Element, width: number) =>
        Number.parseFloat(createCssResolver(stylesheets, { width, hover: false }).winners(element).get('min-height')?.value ?? '0')

      it.each([320, 360, 390, 430, 640])('gives the text links under the copy button 44 px of height at %d px', async (width) => {
        onPhone()
        renderCheckout()
        await screen.findByRole('button', { name: 'Copiar código PIX' })

        expect(minHeight(screen.getByRole('button', { name: 'Gerar outro código' }), width)).toBeGreaterThanOrEqual(44)
        expect(minHeight(screen.getByRole('button', { name: 'Mostrar o QR Code' }), width)).toBeGreaterThanOrEqual(44)
      })

      it('leaves the link under the QR of a wide screen as it was', async () => {
        renderCheckout()
        await screen.findByRole('button', { name: 'Copiar código PIX' })

        expect(minHeight(screen.getByRole('button', { name: 'Gerar outro código' }), 1280)).toBe(32)
      })
    })

    it('keeps a pending PIX Automático authorization and, once it ended, sends the same payer again', async () => {
      wooviMocks.create.mockImplementation(async (request: { attemptId: string }) =>
        pendingCheckout({ plan: 'pix-recurring', attemptId: request.attemptId }))
      renderCheckout({ plan: 'pix-recurring' })
      fillPayer()
      fireEvent.click(screen.getByRole('button', { name: SUBMIT }))
      await screen.findByLabelText('PIX Copia e Cola')

      fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))
      expect(await screen.findByText('Este código ainda vale. Continue com ele.')).toBeTruthy()
      expect(wooviMocks.create).toHaveBeenCalledTimes(1)

      wooviMocks.status.mockResolvedValueOnce({ ok: true, status: 'canceled', paid: false })
      fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))
      const ended = (await screen.findByText('Este PIX não foi concluído.')).closest('[role="alert"]') as HTMLElement
      fireEvent.click([...ended.querySelectorAll('button')].find((button) => button.textContent === 'Gerar outro código')!)

      await screen.findByLabelText('PIX Copia e Cola')
      expect(wooviMocks.create).toHaveBeenCalledTimes(2)
      expect(wooviMocks.create.mock.calls[1][0].customer).toEqual({ name: 'Ana Lima', taxId: '12345678909' })
      expect(wooviMocks.create.mock.calls[1][0].attemptId).not.toBe('attempt-1')
    })
  })

  describe('measurement', () => {
    it('counts a copy with the plan, the layout and how the code left the screen', async () => {
      onPhone()
      renderCheckout({ plan: 'lifetime-member' })
      fireEvent.click(await screen.findByRole('button', { name: 'Copiar código PIX' }))
      await screen.findByRole('button', { name: '✓ Código copiado' })
      expect(events('pix_code_copied')).toEqual([{ plan: 'lifetime-member', layout: 'phone', method: 'clipboard' }])

      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) },
      })
      fireEvent.click(screen.getByRole('button', { name: '✓ Código copiado' }))
      await screen.findByText(/código ficou selecionado/i)
      expect(events('pix_code_copied')[1]).toEqual({ plan: 'lifetime-member', layout: 'phone', method: 'manual' })
    })

    it('sends no name, document or bank code in any event', async () => {
      wooviMocks.create
        .mockResolvedValueOnce({ ok: false, error: 'Confira os dados.', field: 'taxId' })
        .mockResolvedValueOnce(pendingCheckout({ plan: 'pix-recurring' }))
      renderCheckout({ plan: 'pix-recurring' })
      fill('CPF ou CNPJ', '123.456.789-01')
      fireEvent.blur(screen.getByLabelText('CPF ou CNPJ'))
      fillPayer('Ana Lima', CPF)
      fireEvent.click(screen.getByRole('button', { name: SUBMIT }))
      await screen.findByText('Confira este campo.')
      fireEvent.click(screen.getByRole('button', { name: SUBMIT }))
      fireEvent.click(await screen.findByRole('button', { name: 'Copiar código PIX' }))
      await screen.findByRole('button', { name: '✓ Código copiado' })

      const sent = JSON.stringify(analyticsMocks.track.mock.calls)
      expect(analyticsMocks.track.mock.calls.map(([name]) => name)).toEqual([
        'pix_form_field_error', 'pix_form_field_error', 'pix_qr_generated', 'pix_code_copied',
      ])
      for (const secret of ['Ana', 'Lima', '123', '789', '00020101', 'br.gov.bcb']) expect(sent).not.toContain(secret)
    })
  })

  // One-off PIX -> PIX Automático. The paid screen of a one-off PIX offers PIX Automático of the same
  // tier, and that checkout asks the server to start the mandate when the paid period ends.
  describe('PIX Automático after a one-off PIX', () => {
    // "Today" for the mirror of the date rule. Only `Date` is faked: the poll and the waits run.
    const TODAY = '2026-11-18T15:00:00.000Z'
    // The clock a 30-day PIX paid today leaves: 30 days and the 3 grace days. So the period ends on 18/12.
    const PAID_UNTIL = '2026-12-21T15:00:00.000Z'
    const FIRST_CHARGE = '2026-12-18T15:00:00.000Z'
    const START = 'after-paid-period' as const
    const OFFER_TITLE = 'Ative a renovação automática e não perca a borda'
    const OFFER_CTA = 'Ativar renovação automática'
    const OFFER_BODY = 'Autorize o PIX Automático agora. Nada é cobrado hoje: a 1ª cobrança de R$ 10 é em 18/12, quando seus 30 dias terminam. Depois, R$ 10 por mês (o PIX avulso custa R$ 12). Cancele quando quiser.'
    const DEFERRED_QR = 'QR Code da autorização do PIX Automático'
    /** Words that describe a charge made today. A deferred mandate shows none of them. */
    const CHARGED_TODAY = /primeira cobrança|cobra R\$ 10 hoje|é feita agora|pague|pagamento de R\$|após o pagamento|ser pago/i

    function paid(overrides: Record<string, unknown> = {}) {
      return { ok: true, status: 'paid', paid: true, paidUntil: PAID_UNTIL, ...overrides }
    }

    /** The website with PIX Automático on sale, as in production. */
    function sellsPixAutomatico() {
      vi.stubEnv('VITE_WOOVI_ENABLED', '1')
      vi.stubEnv('VITE_WOOVI_RECURRING_ENABLED', '1')
    }

    function recurringCheckout(overrides: Record<string, unknown> = {}) {
      return pendingCheckout({ plan: 'pix-recurring', ...overrides })
    }

    async function submitPayer(button: string = SUBMIT) {
      fillPayer()
      fireEvent.click(screen.getByRole('button', { name: button }))
    }

    /** The view of the offer is counted in an effect, after the paid screen is drawn. A test that reads it, or its place among the events, waits for it. */
    async function offerViewCounted() {
      await waitFor(() => expect(events('pix_auto_offer_viewed')).toHaveLength(1))
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(TODAY))
      sellsPixAutomatico()
    })

    describe('the offer on the paid screen', () => {
      it('offers PIX Automático under the confirmation of a one-off PIX, with the first charge at the end of the paid period', async () => {
        wooviMocks.status.mockResolvedValue(paid())
        const onAutoRenew = vi.fn()
        const { onPaid, onBack, container } = renderCheckout({ onAutoRenew })

        const confirmed = await screen.findByText('Pagamento confirmado')
        const offer = container.querySelector('.pix-auto-offer') as HTMLElement
        expect(offer.querySelector('.pix-auto-offer-title')?.textContent).toBe(OFFER_TITLE)
        expect(offer.querySelector('.pix-auto-offer-body')?.textContent).toBe(OFFER_BODY)
        // The confirmation stays first, the offer comes under it, and the way back is still there.
        expect(confirmed.compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(container.querySelector('.woovi-pix-paid-mark')?.textContent).toBe('✓')
        const activate = screen.getByRole('button', { name: OFFER_CTA })
        const back = screen.getByRole('button', { name: 'Voltar para minha conta' })
        expect(activate.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        // The payment is confirmed to the host as before: the offer delays nothing.
        await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1))
        expect(onAutoRenew).not.toHaveBeenCalled()
        fireEvent.click(back)
        expect(onBack).toHaveBeenCalledOnce()
      })

      describe('which action leads', () => {
        const stylesheets = ['../src/index.css', '../src/components/WooviPixCheckout.css', '../src/components/PixAutoRenewalOffer.css']
          .map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
        const painted = (element: Element, width: number) => {
          const winners = createCssResolver(stylesheets, { width, hover: false }).winners(element)
          return {
            background: winners.get('background')?.value ?? null,
            border: winners.get('border')?.value ?? null,
            minHeight: Number.parseFloat(winners.get('min-height')?.value ?? '0'),
          }
        }

        it.each([360, 1280])('makes the renewal the yellow button and the way back a text link at %d px', async (width) => {
          if (width < 700) onPhone()
          wooviMocks.status.mockResolvedValue(paid())
          const { container } = renderCheckout({ onAutoRenew: vi.fn() })

          const activate = await screen.findByRole('button', { name: OFFER_CTA })
          const back = screen.getByRole('button', { name: 'Voltar para minha conta' })
          // One stamp button on the screen, in the site's yellow: the renewal.
          expect([...container.querySelectorAll('.woovi-pix button.btn')]).toEqual([activate])
          expect(activate.classList.contains('green')).toBe(false)
          expect(painted(activate, width).background).toBe('var(--yellow)')
          // The way back carries no button paint, and keeps a finger's height.
          expect(back.classList.contains('link-btn')).toBe(true)
          expect(back.classList.contains('btn')).toBe(false)
          expect(painted(back, width)).toEqual({ background: 'none', border: 'none', minHeight: 44 })
        })

        it('keeps the way back as the green button when there is no offer', async () => {
          wooviMocks.status.mockResolvedValue(paid())
          const { container } = renderCheckout()

          const back = await screen.findByRole('button', { name: 'Voltar para minha conta' })
          expect([...container.querySelectorAll('.woovi-pix button.btn')]).toEqual([back])
          expect(back.classList.contains('green')).toBe(true)
          expect(painted(back, 360).background).toBe('var(--green)')
        })
      })

      it('counts one view of the offer per paid screen', async () => {
        wooviMocks.status.mockResolvedValue(paid())
        const onAutoRenew = vi.fn()
        const view = renderCheckout({ onAutoRenew })
        await screen.findByRole('button', { name: OFFER_CTA })
        // The host renders again (its account was refreshed): still the same paid screen. Even an
        // offer that left and came back is the one already counted.
        view.rerender(<WooviPixCheckout plan="pix" attemptId="attempt-1" onPaid={() => {}} onBack={view.onBack} onAutoRenew={() => {}} />)
        view.rerender(<WooviPixCheckout plan="pix" attemptId="attempt-1" onPaid={view.onPaid} onBack={view.onBack} />)
        expect(screen.queryByRole('button', { name: OFFER_CTA })).toBeNull()
        view.rerender(<WooviPixCheckout plan="pix" attemptId="attempt-1" onPaid={view.onPaid} onBack={view.onBack} onAutoRenew={onAutoRenew} />)
        expect(screen.getByRole('button', { name: OFFER_CTA })).toBeTruthy()

        expect(events('pix_auto_offer_viewed')).toEqual([
          { plan: 'pix-recurring', from_plan: 'pix', surface: 'pix_paid', offer_variant: 'pix_auto_renewal', deferrable: true },
        ])
        expect(events('pix_auto_offer_clicked')).toEqual([])
      })

      it('hands the host the PIX Automático plan with the later start, and counts the click', async () => {
        wooviMocks.status.mockResolvedValue(paid())
        const onAutoRenew = vi.fn()
        renderCheckout({ onAutoRenew })

        fireEvent.click(await screen.findByRole('button', { name: OFFER_CTA }))

        expect(onAutoRenew).toHaveBeenCalledTimes(1)
        expect(onAutoRenew).toHaveBeenCalledWith({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
        expect(events('pix_auto_offer_clicked')).toEqual([
          { plan: 'pix-recurring', from_plan: 'pix', surface: 'pix_paid', offer_variant: 'pix_auto_renewal', deferrable: true },
        ])
        // The screen itself opens no charge: the host does, under its own attempt.
        expect(wooviMocks.create).toHaveBeenCalledTimes(1)
      })

      it('offers the Patrono PIX Automático to a Patrono, with its prices and its clock', async () => {
        wooviMocks.create.mockResolvedValue(pendingCheckout({ plan: 'patron-pix' }))
        // The member clock runs longer than the Patrono one: the offer reads the Patrono's.
        wooviMocks.status.mockResolvedValue(paid({ paidUntil: '2027-03-01T15:00:00.000Z', patronUntil: PAID_UNTIL, tier: 'patron' }))
        const onAutoRenew = vi.fn()
        const { container } = renderCheckout({ plan: 'patron-pix', onAutoRenew })

        await screen.findByText('Pagamento confirmado')
        expect(container.querySelector('.pix-auto-offer-title')?.textContent).toBe('Ative a renovação automática e não perca a moldura de Patrono')
        expect(container.querySelector('.pix-auto-offer-body')?.textContent)
          .toBe('Autorize o PIX Automático agora. Nada é cobrado hoje: a 1ª cobrança de R$ 30 é em 18/12, quando seus 30 dias terminam. Depois, R$ 30 por mês (o PIX avulso custa R$ 36). Cancele quando quiser.')
        fireEvent.click(screen.getByRole('button', { name: OFFER_CTA }))
        expect(onAutoRenew).toHaveBeenCalledWith({ plan: 'patron-pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
        expect(events('pix_auto_offer_clicked')[0]).toMatchObject({ plan: 'patron-pix-recurring', from_plan: 'patron-pix' })
      })

      it('names no date when the payment answer carries no clock, and promises none to the host', async () => {
        wooviMocks.status.mockResolvedValue({ ok: true, status: 'paid', paid: true })
        const onAutoRenew = vi.fn()
        const { container } = renderCheckout({ onAutoRenew })

        await screen.findByText('Pagamento confirmado')
        expect(container.querySelector('.pix-auto-offer-body')?.textContent)
          .toBe('Autorize o PIX Automático agora. Nada é cobrado hoje: a 1ª cobrança de R$ 10 só acontece quando seus 30 dias terminam. Depois, R$ 10 por mês (o PIX avulso custa R$ 12). Cancele quando quiser.')
        await offerViewCounted()
        fireEvent.click(screen.getByRole('button', { name: OFFER_CTA }))
        expect(onAutoRenew).toHaveBeenCalledWith({ plan: 'pix-recurring', start: START, firstChargeAt: null })
        expect(events('pix_auto_offer_viewed')[0]).toMatchObject({ deferrable: false })
      })

      it('never promises "nothing today" when the paid period is about to end', async () => {
        // Clock in 5 days: the period ends in 2, under the 4 days a later start needs.
        wooviMocks.status.mockResolvedValue(paid({ paidUntil: '2026-11-23T15:00:00.000Z' }))
        const onAutoRenew = vi.fn()
        const { container } = renderCheckout({ onAutoRenew })

        await screen.findByText('Pagamento confirmado')
        const body = container.querySelector('.pix-auto-offer-body')?.textContent
        expect(body).toBe('Seu acesso termina em 23/11. Ative o PIX Automático: a cobrança de hoje, de R$ 10, soma 1 mês ao fim do período que você já tem.')
        expect(body).not.toMatch(/Nada é cobrado/)
        fireEvent.click(screen.getByRole('button', { name: OFFER_CTA }))
        expect(onAutoRenew).toHaveBeenCalledWith({ plan: 'pix-recurring', start: START, firstChargeAt: null })
        expect(events('pix_auto_offer_clicked')[0]).toMatchObject({ deferrable: false })
      })

      it.each([
        ['en', 'Payment confirmed', 'Turn on automatic renewal and keep your member frame', 'Turn on automatic renewal', 'Authorize Automatic PIX now. Nothing is charged today: the first charge of R$ 10 is on 12/18, when your 30 days end. After that, R$ 10 a month (the one-time PIX costs R$ 12). Cancel anytime.'],
        ['es', 'Pago confirmado', 'Activa la renovación automática y no pierdas el marco de miembro', 'Activar renovación automática', 'Autoriza PIX Automático ahora. Hoy no se cobra nada: el primer cobro de R$ 10 es el 18/12, cuando terminan tus 30 días. Después, R$ 10 al mes (el PIX por única vez cuesta R$ 12). Cancela cuando quieras.'],
      ] as const)('says it in %s', async (lang, confirmed, title, cta, body) => {
        setLang(lang)
        wooviMocks.status.mockResolvedValue(paid())
        const { container } = renderCheckout({ onAutoRenew: vi.fn() })

        await screen.findByText(confirmed)
        expect(container.querySelector('.pix-auto-offer-title')?.textContent).toBe(title)
        expect(container.querySelector('.pix-auto-offer-body')?.textContent).toBe(body)
        expect(screen.getByRole('button', { name: cta })).toBeTruthy()
      })

      it.each([
        'gift-pix', 'gift-patron-pix', 'lifetime-member', 'lifetime-patron', 'patron-pix-annual', 'patron-pix-lifetime-member',
        'black-2026-member-annual-pix', 'black-2026-patron-annual-pix', 'black-2026-patron-upgrade-pix',
      ] as const)('makes no offer after %s', async (plan) => {
        wooviMocks.create.mockResolvedValue(pendingCheckout({ plan }))
        wooviMocks.status.mockResolvedValue(paid({ patronUntil: PAID_UNTIL }))
        const onAutoRenew = vi.fn()
        const { container, onPaid, runPendingEffects } = renderCheckout({ plan, recipient: 'ana', onAutoRenew })

        // The paid screen is there, as it always was. The host hears of the payment before React draws
        // that screen, so the test waits for the screen itself, not for the call.
        const done = await screen.findByRole('button', { name: 'Voltar para minha conta' })
        await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1))
        expect(done.className).toContain('green')
        expect(container.querySelector('.woovi-pix-state-paid')?.contains(done)).toBe(true)
        expect(container.querySelector('.pix-auto-offer')).toBeNull()
        expect(screen.queryByRole('button', { name: OFFER_CTA })).toBeNull()
        // A view is counted in an effect of the paid screen: run it before saying there was none.
        runPendingEffects()
        expect(events('pix_auto_offer_viewed')).toEqual([])
      })

      it.each(['pix-recurring', 'patron-pix-recurring'] as const)('makes no offer after a paid %s', async (plan) => {
        wooviMocks.create.mockResolvedValue(pendingCheckout({ plan }))
        wooviMocks.status.mockResolvedValue(paid({ patronUntil: PAID_UNTIL }))
        const { container, runPendingEffects } = renderCheckout({ plan, onAutoRenew: vi.fn() })
        await submitPayer(plan === 'pix-recurring' ? SUBMIT : 'Gerar PIX Automático · R$ 30/mês')

        await screen.findByText('Pagamento confirmado')
        expect(container.querySelector('.pix-auto-offer')).toBeNull()
        runPendingEffects()
        expect(events('pix_auto_offer_viewed')).toEqual([])
      })

      it.each([
        ['the host cannot open that checkout', () => {}, false],
        ['the checkout runs in the App Store build', () => { platformMocks.native = true; platformMocks.store = 'apple' }, true],
        ['the checkout runs in the Google Play build', () => { platformMocks.native = true; platformMocks.store = 'google' }, true],
        ['the page runs inside the app shell', () => { platformMocks.native = true }, true],
        ['PIX Automático is not sold', () => { vi.stubEnv('VITE_WOOVI_RECURRING_ENABLED', '0') }, true],
        ['the Woovi PIX is off', () => { vi.stubEnv('VITE_WOOVI_ENABLED', '0') }, true],
      ] as const)('makes no offer when %s', async (_case, arrange, withHost) => {
        arrange()
        wooviMocks.status.mockResolvedValue(paid())
        const { container, runPendingEffects } = renderCheckout(withHost ? { onAutoRenew: vi.fn() } : {})

        await screen.findByText('Pagamento confirmado')
        expect(container.querySelector('.pix-auto-offer')).toBeNull()
        expect(screen.getByRole('button', { name: 'Voltar para minha conta' }).className).toContain('green')
        runPendingEffects()
        expect(events('pix_auto_offer_viewed')).toEqual([])
      })
    })

    describe('the checkout that starts after the paid period', () => {
      it('says before the request that nothing is charged today and when the first charge is', async () => {
        wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
        renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })

        expect(screen.getByText('R$ 10 / mês')).toBeTruthy()
        expect(screen.getByText('1ª cobrança em 18/12')).toBeTruthy()
        expect(screen.getByText('Nada é cobrado hoje. Você autoriza o PIX Automático no app do seu banco e a 1ª cobrança de R$ 10 é em 18/12.')).toBeTruthy()
        expect(screen.queryByText(/primeira cobrança e a autorização das próximas/i)).toBeNull()
        expect(screen.queryByRole('button', { name: SUBMIT })).toBeNull()
        expect(wooviMocks.create).not.toHaveBeenCalled()

        await submitPayer('Autorizar · 1ª cobrança em 18/12')

        await waitFor(() => expect(wooviMocks.create).toHaveBeenCalledWith({
          plan: 'pix-recurring',
          attemptId: 'attempt-1',
          customer: { name: 'Ana Lima', taxId: '12345678909' },
          start: START,
        }))
        await screen.findByRole('img', { name: DEFERRED_QR })
      })

      it('states the whole rule, and promises no date, when the host has none', async () => {
        renderCheckout({ plan: 'pix-recurring', start: START })

        expect(screen.getByText('A 1ª cobrança de R$ 10 fica para o fim do período que você já pagou. Se ele termina em menos de 4 dias, a cobrança é feita agora e soma 1 mês ao fim dele.')).toBeTruthy()
        expect(screen.getByText('Renovação mensal')).toBeTruthy()
        expect(screen.queryByText(/Nada é cobrado hoje/)).toBeNull()
        expect(screen.getByRole('button', { name: SUBMIT })).toBeTruthy()
      })

      it('never sends `start` for a one-off plan, whatever the host passed', async () => {
        renderCheckout({ plan: 'pix', start: START, firstChargeAt: FIRST_CHARGE })

        await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
        expect('start' in wooviMocks.create.mock.calls[0][0]).toBe(false)
        expect(screen.getByText('Pagamento único. Não renova automaticamente.')).toBeTruthy()
        expect(events('pix_qr_generated')).toEqual([{ plan: 'pix', layout: 'desktop', regenerated: false }])
      })

      it('prints the terms of a later start from the server answer, with no word of a charge today', async () => {
        // The server's date wins over the one the host expected.
        wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'deferred', firstChargeAt: '2026-12-20T15:00:00.000Z' } }))
        const { container } = renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
        await submitPayer('Autorizar · 1ª cobrança em 18/12')

        await screen.findByRole('img', { name: DEFERRED_QR })
        expect(container.querySelector('.woovi-pix-disclosure')?.textContent).toBe('Nada é cobrado hoje. 1ª cobrança de R$ 10 em 20/12.')
        expect(screen.getByText('1ª cobrança em 20/12')).toBeTruthy()
        expect(container.textContent).not.toContain('18/12')
        expect(screen.getByText('Escaneie e autorize no banco')).toBeTruthy()
        expect(screen.getByText('Autorize o PIX Automático. Nada é cobrado agora.')).toBeTruthy()
        expect(screen.getByText('Esta tela atualiza sozinha após a autorização.')).toBeTruthy()
        expect(screen.getByText('Voltar não cancela esta autorização. Ela continua pendente até ser aprovada ou expirar.')).toBeTruthy()
        expect(container.textContent).not.toMatch(CHARGED_TODAY)
        expect(container.querySelector('.woovi-pix-start-note')).toBeNull()
        expect(events('pix_qr_generated')).toEqual([
          { plan: 'pix-recurring', layout: 'desktop', regenerated: false, start: 'deferred', offer_variant: 'pix_auto_renewal' },
        ])
      })

      it('says "autorize", not "pague", in the phone steps of a later start', async () => {
        onPhone()
        wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
        const { container } = renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
        await submitPayer('Autorizar · 1ª cobrança em 18/12')

        await screen.findByRole('button', { name: 'Copiar código PIX' })
        expect(screen.getByText('Copie e autorize no app do banco')).toBeTruthy()
        expect(screen.getByText('Cole o código e autorize o PIX Automático. Nada é cobrado agora.')).toBeTruthy()
        expect(container.textContent).not.toMatch(CHARGED_TODAY)
        expect(events('pix_qr_generated')[0]).toMatchObject({ layout: 'phone', start: 'deferred' })
      })

      it.each([
        ['en', 'Authorize · first charge on 12/18', 'Automatic PIX authorization QR code', 'Nothing is charged today. First charge of R$ 10 on 12/18.', 'Authorize Automatic PIX. Nothing is charged now.'],
        ['es', 'Autorizar · primer cobro el 18/12', 'Código QR de la autorización de PIX Automático', 'Hoy no se cobra nada. Primer cobro de R$ 10 el 18/12.', 'Autoriza PIX Automático. No se cobra nada ahora.'],
      ] as const)('prints the later start in %s', async (lang, button, qr, terms, step) => {
        setLang(lang)
        wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
        const { container } = renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
        fill(lang === 'en' ? 'Full name' : 'Nombre completo', 'Ana Lima')
        fill(lang === 'en' ? 'CPF or CNPJ' : 'CPF o CNPJ', CPF)
        fireEvent.click(screen.getByRole('button', { name: button }))

        await screen.findByRole('img', { name: qr })
        expect(container.querySelector('.woovi-pix-disclosure')?.textContent).toBe(terms)
        expect(screen.getByText(step)).toBeTruthy()
      })

      it('says above the code that the first charge could not wait, when the server charges on approval', async () => {
        wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'now', append: true } }))
        const { container, onPaid } = renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
        await submitPayer('Autorizar · 1ª cobrança em 18/12')

        const qr = await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
        const note = container.querySelector('.woovi-pix-start-note') as HTMLElement
        expect(note.getAttribute('role')).toBe('status')
        expect(note.textContent).toBe('Não foi possível agendar a 1ª cobrança para depois. Este código cobra R$ 10 hoje e soma 1 mês ao fim do período que você já pagou.')
        expect(note.compareDocumentPosition(qr) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(container.querySelector('.woovi-pix-disclosure')?.textContent)
          .toBe('A 1ª cobrança de R$ 10 é feita agora e soma 1 mês ao fim do período que você já pagou.')
        // Nothing of the promise made before the request is left on screen.
        expect(container.textContent).not.toMatch(/Nada é cobrado|18\/12/)
        expect(screen.getByText('Renovação mensal')).toBeTruthy()
        expect(screen.getByText('Confirme a primeira cobrança e o PIX Automático.')).toBeTruthy()
        expect(screen.getByText('Esta tela atualiza sozinha após o pagamento.')).toBeTruthy()
        expect(events('pix_qr_generated')).toEqual([
          { plan: 'pix-recurring', layout: 'desktop', regenerated: false, start: 'now', offer_variant: 'pix_auto_renewal' },
        ])

        // It is a payment like any other: confirmed as one, with no second offer.
        wooviMocks.status.mockResolvedValue(paid())
        fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))
        expect(await screen.findByText('Pagamento confirmado')).toBeTruthy()
        await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1))
        expect(container.querySelector('.pix-auto-offer')).toBeNull()
        expect(container.querySelector('.woovi-pix-start-note')).toBeNull()
      })

      it('shows the same note without the added month when a server older than the field answers', async () => {
        wooviMocks.create.mockResolvedValue(recurringCheckout())
        const { container } = renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
        await submitPayer('Autorizar · 1ª cobrança em 18/12')

        await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
        expect(container.querySelector('.woovi-pix-start-note')?.textContent)
          .toBe('Não foi possível agendar a 1ª cobrança para depois. Este código cobra R$ 10 hoje.')
        expect(screen.getByText(/primeira cobrança e a autorização das próximas/i)).toBeTruthy()
        expect(container.textContent).not.toMatch(/Nada é cobrado|soma 1 mês/)
        expect(events('pix_qr_generated')[0]).toMatchObject({ start: 'now', offer_variant: 'pix_auto_renewal' })
      })

      it('prints the server terms of a code it resumed, without a note nobody asked for', async () => {
        // The plain PIX Automático checkout: this screen asked for nothing, the server resumed a mandate.
        wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'now', append: true } }))
        const { container } = renderCheckout({ plan: 'pix-recurring' })
        await submitPayer()

        await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })
        expect(container.querySelector('.woovi-pix-disclosure')?.textContent)
          .toBe('A 1ª cobrança de R$ 10 é feita agora e soma 1 mês ao fim do período que você já pagou.')
        expect(container.querySelector('.woovi-pix-start-note')).toBeNull()
        expect(events('pix_qr_generated')).toEqual([{ plan: 'pix-recurring', layout: 'desktop', regenerated: false }])
      })

      it('asks for the later start again when an ended code is replaced', async () => {
        wooviMocks.create.mockImplementation(async (request: { attemptId: string }) =>
          recurringCheckout({ attemptId: request.attemptId, start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
        wooviMocks.status.mockResolvedValue({ ok: true, status: 'expired', paid: false })
        renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
        await submitPayer('Autorizar · 1ª cobrança em 18/12')

        const ended = (await screen.findByText('Este código expirou sem confirmação.')).closest('[role="alert"]') as HTMLElement
        wooviMocks.status.mockResolvedValue(pendingStatus())
        fireEvent.click([...ended.querySelectorAll('button')].find((button) => button.textContent === 'Gerar outro código')!)

        await screen.findByRole('img', { name: DEFERRED_QR })
        expect(wooviMocks.create).toHaveBeenCalledTimes(2)
        expect(wooviMocks.create.mock.calls.map(([request]) => request.start)).toEqual([START, START])
        expect(wooviMocks.create.mock.calls[1][0].attemptId).not.toBe('attempt-1')
      })

      it('asks for the later start on every new try: the code it resumes and the charge still being created', async () => {
        // The 1.5 s wait between two tries of a charge another request is creating, without the wait.
        const realSetTimeout = window.setTimeout.bind(window)
        vi.spyOn(window, 'setTimeout').mockImplementation(((handler: TimerHandler, delay?: number, ...rest: unknown[]) =>
          realSetTimeout(handler, delay === 1_500 ? 0 : delay, ...rest)) as typeof window.setTimeout)
        try {
          wooviMocks.create
            .mockResolvedValueOnce({ ok: false, code: 'woovi-active-checkout', error: 'Já existe uma autorização aberta.', resumeAttemptId: 'attempt-open' })
            .mockResolvedValueOnce({ ok: false, code: 'woovi-checkout-in-progress', error: 'Seu PIX está sendo preparado.' })
            .mockResolvedValueOnce(recurringCheckout({ attemptId: 'attempt-open', start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
          renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
          await submitPayer('Autorizar · 1ª cobrança em 18/12')

          await screen.findByRole('img', { name: DEFERRED_QR })
          expect(wooviMocks.create.mock.calls.map(([request]) => [request.attemptId, request.start]))
            .toEqual([['attempt-1', START], ['attempt-open', START], ['attempt-open', START]])
        } finally {
          vi.mocked(window.setTimeout).mockRestore()
        }
      })
    })

    describe('the mandate approved in the bank', () => {
      it('ends on "Renovação automática ativada", tells the host once and stops the 3 s poll', async () => {
        const setIntervalSpy = vi.spyOn(window, 'setInterval')
        const clearIntervalSpy = vi.spyOn(window, 'clearInterval')
        try {
          wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
          let answer!: (value: unknown) => void
          wooviMocks.status.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
          const onAuthorized = vi.fn()
          const { container, onPaid, onBack } = renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE, onAuthorized })
          await submitPayer('Autorizar · 1ª cobrança em 18/12')
          await screen.findByRole('img', { name: DEFERRED_QR })
          await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))

          // The keyboard is on the copy button when the bank approves: the button leaves the page.
          screen.getByRole('button', { name: 'Copiar código PIX' }).focus()
          await act(async () => answer({ ok: true, status: 'authorized', paid: false, firstChargeAt: FIRST_CHARGE }))

          const done = container.querySelector('.woovi-pix-state-paid') as HTMLElement
          expect(done.getAttribute('role')).toBe('status')
          // The focus goes to the confirmation, like on every other change of view.
          expect(document.activeElement).toBe(done)
          expect(done.querySelector('.woovi-pix-paid-mark')?.textContent).toBe('✓')
          expect(done.querySelector('strong')?.textContent).toBe('Renovação automática ativada')
          expect(done.querySelector('p')?.textContent)
            .toBe('A 1ª cobrança de R$ 10 será em 18/12. Você pode cancelar quando quiser em Minha assinatura.')
          // No payment happened, and the screen says none did.
          expect(screen.queryByText('Pagamento confirmado')).toBeNull()
          expect(onPaid).not.toHaveBeenCalled()
          expect(onAuthorized).toHaveBeenCalledTimes(1)
          expect(events('pix_auto_authorized')).toEqual([{ plan: 'pix-recurring', offer_variant: 'pix_auto_renewal' }])
          // The code is gone and nothing polls it any more.
          expect(screen.queryByRole('img', { name: DEFERRED_QR })).toBeNull()
          expect(container.querySelector('.woovi-pix-code')).toBeNull()
          expect(container.querySelector('.woovi-pix-awaiting')).toBeNull()
          const pollTimers = setIntervalSpy.mock.calls.flatMap(([, delay], index) => delay === 3_000 ? [setIntervalSpy.mock.results[index].value] : [])
          expect(pollTimers).toHaveLength(1)
          expect(clearIntervalSpy).toHaveBeenCalledWith(pollTimers[0])
          expect(wooviMocks.status).toHaveBeenCalledTimes(1)
          // The terms above stay the ones of the mandate.
          expect(container.querySelector('.woovi-pix-disclosure')?.textContent).toBe('Nada é cobrado hoje. 1ª cobrança de R$ 10 em 18/12.')
          expect(container.querySelector('.pix-auto-offer')).toBeNull()

          fireEvent.click(screen.getByRole('button', { name: 'Voltar para minha conta' }))
          expect(onBack).toHaveBeenCalledOnce()
        } finally {
          setIntervalSpy.mockRestore()
          clearIntervalSpy.mockRestore()
        }
      })

      it('tells the host once when the tap and the poll both learn of the approval', async () => {
        wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
        let answerPoll!: (value: unknown) => void
        wooviMocks.status.mockImplementationOnce(() => new Promise((resolve) => { answerPoll = resolve }))
        const onAuthorized = vi.fn()
        renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE, onAuthorized })
        await submitPayer('Autorizar · 1ª cobrança em 18/12')
        await screen.findByRole('img', { name: DEFERRED_QR })
        await waitFor(() => expect(wooviMocks.status).toHaveBeenCalledTimes(1))

        // "Gerar outro código" reads the code on screen and finds the approval first.
        const approved = { ok: true, status: 'authorized', paid: false, firstChargeAt: FIRST_CHARGE }
        wooviMocks.status.mockResolvedValueOnce(approved)
        fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))
        expect(await screen.findByText('Renovação automática ativada')).toBeTruthy()
        await act(async () => answerPoll(approved))

        expect(onAuthorized).toHaveBeenCalledTimes(1)
        expect(events('pix_auto_authorized')).toHaveLength(1)
        expect(wooviMocks.create).toHaveBeenCalledTimes(1)
      })

      it('falls back to the date of the code when the approval carries none, and to no date without both', async () => {
        wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
        wooviMocks.status.mockResolvedValue({ ok: true, status: 'authorized', paid: false })
        const first = renderCheckout({ plan: 'pix-recurring', start: START, firstChargeAt: FIRST_CHARGE })
        await submitPayer('Autorizar · 1ª cobrança em 18/12')
        expect(await screen.findByText('A 1ª cobrança de R$ 10 será em 18/12. Você pode cancelar quando quiser em Minha assinatura.')).toBeTruthy()
        first.unmount()

        wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'deferred', firstChargeAt: '' } }))
        renderCheckout({ plan: 'pix-recurring', start: START })
        await submitPayer()
        expect(await screen.findByText('A 1ª cobrança de R$ 10 será no fim do período que você já pagou. Você pode cancelar quando quiser em Minha assinatura.')).toBeTruthy()
      })

      it('says it in English and Spanish', async () => {
        const copy = {
          en: ['Automatic renewal is on', 'The first charge of R$ 10 will be on 12/18. You can cancel anytime in My subscription.', 'Create Automatic PIX · R$ 10/month', 'Full name', 'CPF or CNPJ'],
          es: ['Renovación automática activada', 'El primer cobro de R$ 10 será el 18/12. Puedes cancelar cuando quieras en Mi suscripción.', 'Generar PIX Automático · R$ 10/mes', 'Nombre completo', 'CPF o CNPJ'],
        } as const
        for (const lang of ['en', 'es'] as const) {
          setLang(lang)
          const [title, body, button, name, taxId] = copy[lang]
          wooviMocks.create.mockResolvedValue(recurringCheckout({ start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
          wooviMocks.status.mockResolvedValue({ ok: true, status: 'authorized', paid: false, firstChargeAt: FIRST_CHARGE })
          const view = renderCheckout({ plan: 'pix-recurring', start: START })
          fill(name, 'Ana Lima')
          fill(taxId, CPF)
          fireEvent.click(screen.getByRole('button', { name: button }))
          expect(await screen.findByText(title)).toBeTruthy()
          expect(screen.getByText(body)).toBeTruthy()
          view.unmount()
        }
      })
    })

    describe('a server older than the later start', () => {
      it('keeps the plain PIX Automático checkout exactly as it was', async () => {
        // No `start` in the request (the page never asked), none in the answer, never `authorized`.
        wooviMocks.create.mockResolvedValue(recurringCheckout())
        const onAuthorized = vi.fn()
        const { container, onPaid } = renderCheckout({ plan: 'pix-recurring', onAuthorized })

        expect(screen.getByText('Renovação mensal')).toBeTruthy()
        expect(screen.getByText(/primeira cobrança e a autorização das próximas/i)).toBeTruthy()
        await submitPayer()
        await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })

        expect(wooviMocks.create).toHaveBeenCalledWith({ plan: 'pix-recurring', attemptId: 'attempt-1', customer: { name: 'Ana Lima', taxId: '12345678909' } })
        expect('start' in wooviMocks.create.mock.calls[0][0]).toBe(false)
        expect(screen.getByText('Renovação mensal')).toBeTruthy()
        expect(screen.getByText(/primeira cobrança e a autorização das próximas/i)).toBeTruthy()
        expect(screen.getByText('Escaneie e autorize no banco')).toBeTruthy()
        expect(screen.getByText('Confirme a primeira cobrança e o PIX Automático.')).toBeTruthy()
        expect(screen.getByText('Esta tela atualiza sozinha após o pagamento.')).toBeTruthy()
        expect(screen.getByText(/Voltar não cancela este PIX/i)).toBeTruthy()
        expect(container.querySelector('.woovi-pix-start-note')).toBeNull()
        expect(events('pix_qr_generated')).toEqual([{ plan: 'pix-recurring', layout: 'desktop', regenerated: false }])

        // Its payment is confirmed as before.
        wooviMocks.status.mockResolvedValue(paid())
        fireEvent.click(screen.getByRole('button', { name: 'Gerar outro código' }))
        expect(await screen.findByText('Pagamento confirmado')).toBeTruthy()
        await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1))
        expect(onAuthorized).not.toHaveBeenCalled()
        expect(events('pix_auto_authorized')).toEqual([])
      })
    })

    it('sends no date, name, document or bank code in the events of the offer and of its checkout', async () => {
      wooviMocks.status.mockResolvedValue(paid())
      const onAutoRenew = vi.fn()
      const first = renderCheckout({ onAutoRenew })
      const activate = await screen.findByRole('button', { name: OFFER_CTA })
      await offerViewCounted()
      fireEvent.click(activate)
      first.unmount()

      wooviMocks.create.mockResolvedValue(recurringCheckout({ attemptId: 'attempt-2', start: { mode: 'deferred', firstChargeAt: FIRST_CHARGE } }))
      wooviMocks.status.mockResolvedValue({ ok: true, status: 'authorized', paid: false, firstChargeAt: FIRST_CHARGE })
      renderCheckout({ ...onAutoRenew.mock.calls[0][0], attemptId: 'attempt-2' })
      await submitPayer('Autorizar · 1ª cobrança em 18/12')
      await screen.findByText('Renovação automática ativada')

      expect(analyticsMocks.track.mock.calls.map(([name]) => name)).toEqual([
        'pix_qr_generated', 'pix_auto_offer_viewed', 'pix_auto_offer_clicked', 'pix_qr_generated', 'pix_auto_authorized',
      ])
      const sent = JSON.stringify(analyticsMocks.track.mock.calls)
      for (const secret of ['Ana', 'Lima', '123', '789', '00020101', 'br.gov.bcb', '2026', '18/12', 'T15:00']) expect(sent).not.toContain(secret)
    })
  })

  it('renders the recurring authorization explanation in Spanish', () => {
    setLang('es')
    renderCheckout({ plan: 'pix-recurring' })

    expect(screen.getByText('R$ 10 / mes')).toBeTruthy()
    expect(screen.getByText(/Autoriza una vez en la app de tu banco/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Generar PIX Automático · R$ 10/mes' })).toBeTruthy()
  })
})
