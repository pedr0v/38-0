import { describe, expect, it, vi } from 'vitest'
import {
  buildFocusInvoice, createFocusClient, fiscalDate, fiscalTimestamp, focusResultStatus, loadFocusPaymentProof,
  reconcileFocusInvoice, validateFiscalTemplate,
} from '../supabase/functions/_shared/focusInvoice.ts'

// These values test the API contract. They are not the company's fiscal configuration.
const template = {
  cnpj_prestador: '12345678000195', codigo_municipio_emissora: '4314902',
  codigo_municipio_prestacao: '4314902', codigo_opcao_simples_nacional: '3',
  regime_tributario_simples_nacional: '1', regime_especial_tributacao: '0',
  codigo_tributacao_nacional_iss: '010501', descricao_servico: 'Fixture service',
  tributacao_iss: '1', tipo_retencao_iss: '1',
}
const payment = { payment_id: 'payment-1', checkout_id: 'checkout-1', amount: 10, paid_at: '2026-09-30T23:00:00Z' }
const charge = {
  charge: {
    globalID: 'payment-1', correlationID: 'checkout-1', status: 'COMPLETED', value: 1000,
    paidAt: payment.paid_at,
    customer: { name: 'Fixture payer', taxID: '12345678901', email: 'payer@example.test' },
  },
}
const now = new Date('2026-10-05T19:00:00Z')

describe('Focus fiscal payload', () => {
  it('keeps the payment competence and uses the actual emission date', () => {
    const result = buildFocusInvoice(template, payment, charge, now)
    expect(result).toMatchObject({
      data_emissao: '2026-10-05T16:00:00-03:00', data_competencia: '2026-09-30', valor_servico: 10,
      cpf_tomador: '12345678901', razao_social_tomador: 'Fixture payer',
    })
    expect(result).not.toHaveProperty('numero_dps')
    expect(fiscalDate('2026-10-01T01:30:00Z')).toBe('2026-09-30')
    expect(Date.parse(fiscalTimestamp(now))).toBe(now.getTime())
  })
  it('uses the payer rather than a gift recipient', () => {
    const result = buildFocusInvoice(template, { ...payment, beneficiary_user_id: 'recipient' } as typeof payment, charge, now)
    expect(result.razao_social_tomador).toBe('Fixture payer')
    expect(result).not.toHaveProperty('beneficiary_user_id')
  })
  it('reads the tax identifier object returned by the live Woovi API', () => {
    const response = { charge: { ...charge.charge,
      customer: { ...charge.charge.customer, taxID: { taxID: '123.456.789-01', type: 'BR:CPF' } },
    } }
    expect(buildFocusInvoice(template, payment, response, now).cpf_tomador).toBe('12345678901')
  })
  it.each([
    { value: 900 }, { correlationID: 'other' }, { globalID: 'other' },
    { status: 'REFUNDED' }, { paidAt: '2026-10-01T12:00:00Z' },
    { customer: { name: 'Fixture payer' } },
  ])('blocks incomplete or conflicting provider proof: %j', change => {
    expect(() => buildFocusInvoice(template, payment, { charge: { ...charge.charge, ...change } }, now)).toThrow()
  })
  it('requires tax configuration and rejects payer or numbering fields in the template', () => {
    expect(() => validateFiscalTemplate({})).toThrow('focus-config-missing')
    expect(() => validateFiscalTemplate({ ...template, regime_tributario_simples_nacional: undefined })).toThrow()
    for (const field of ['cpf_tomador', 'numero_dps', 'valor_servico', 'data_competencia']) {
      expect(() => validateFiscalTemplate({ ...template, [field]: 'override' })).toThrow('reserved-field')
    }
  })
})

describe('Focus reconciliation', () => {
  it('loads the exact recurring installment and its subscription customer', async () => {
    const request = vi.fn().mockResolvedValueOnce({ installment: {
      globalID: payment.payment_id, correlationID: payment.checkout_id,
      paymentSubscriptionGlobalID: 'subscription-1', status: 'COMPLETED', value: 1000,
      createdAt: payment.paid_at, cobr: { status: 'COMPLETED', value: 1000 },
    } }).mockResolvedValueOnce({ subscription: {
      globalID: 'subscription-1', correlationID: payment.checkout_id, customer: charge.charge.customer,
    } })
    const proof = await loadFocusPaymentProof(payment, 'subscription-1', request)
    expect(buildFocusInvoice(template, payment, proof, now).valor_servico).toBe(10)
    expect(request.mock.calls).toEqual([['/api/v1/installments/payment-1'], ['/api/v1/subscriptions/subscription-1']])
  })
  it('blocks a mismatched installment before loading customer data', async () => {
    const request = vi.fn().mockResolvedValue({ installment: { globalID: 'other', status: 'COMPLETED' } })
    await expect(loadFocusPaymentProof(payment, 'subscription-1', request)).rejects.toThrow('installment-proof-mismatch')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('does not resubmit an existing invoice', async () => {
    const existing = { status: 'autorizado', ref: 'stable' }
    const client = { get: vi.fn().mockResolvedValue(existing), issue: vi.fn() }
    const prepare = vi.fn()
    const savePayload = vi.fn()
    expect(await reconcileFocusInvoice({ reference: 'stable', savedPayload: null, client, prepare, savePayload })).toEqual(existing)
    expect(prepare).not.toHaveBeenCalled()
    expect(savePayload).not.toHaveBeenCalled()
    expect(client.issue).not.toHaveBeenCalled()
  })
  it('corrects a rejected invoice only when the operator explicitly requests it', async () => {
    const existing = { status: 'erro_autorizacao' }
    const client = { get: vi.fn().mockResolvedValue(existing), issue: vi.fn().mockResolvedValue({ status: 'processando_autorizacao' }) }
    const prepare = vi.fn().mockResolvedValue({ corrected: true })
    const savePayload = vi.fn()
    const input = { reference: 'stable', savedPayload: { old: true }, client, prepare, savePayload }
    expect(await reconcileFocusInvoice(input)).toEqual(existing)
    expect(client.issue).not.toHaveBeenCalled()
    await reconcileFocusInvoice({ ...input, retryRejected: true })
    expect(savePayload).toHaveBeenCalledWith({ corrected: true })
    expect(client.issue).toHaveBeenCalledWith('stable', { corrected: true })
    client.get.mockResolvedValue({ status: 'autorizado' })
    await reconcileFocusInvoice({ ...input, retryRejected: true })
    expect(client.issue).toHaveBeenCalledTimes(1)
  })
  it('persists the payload before submission and reuses it after an uncertain response', async () => {
    let saved: Record<string, unknown> | null = null
    const payload = { data_emissao: now.toISOString(), valor_servico: 10 }
    const client = {
      get: vi.fn().mockResolvedValue(null),
      issue: vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ status: 'processando_autorizacao' }),
    }
    const prepare = vi.fn().mockResolvedValue(payload)
    const savePayload = vi.fn(async p => { saved = p })
    await expect(reconcileFocusInvoice({ reference: 'stable', savedPayload: saved, client, prepare, savePayload })).rejects.toThrow('timeout')
    expect(saved).toEqual(payload)
    await reconcileFocusInvoice({ reference: 'stable', savedPayload: saved, client, prepare, savePayload })
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(savePayload).toHaveBeenCalledTimes(1)
    expect(client.issue.mock.calls).toEqual([['stable', payload], ['stable', payload]])
  })
  it('never submits when the reference lookup or payload persistence fails', async () => {
    const client = { get: vi.fn().mockRejectedValue(new Error('lookup failed')), issue: vi.fn() }
    const prepare = vi.fn().mockResolvedValue({})
    const savePayload = vi.fn().mockRejectedValue(new Error('database failed'))
    await expect(reconcileFocusInvoice({ reference: 'stable', savedPayload: null, client, prepare, savePayload })).rejects.toThrow('lookup failed')
    client.get.mockResolvedValue(null)
    await expect(reconcileFocusInvoice({ reference: 'stable', savedPayload: null, client, prepare, savePayload })).rejects.toThrow('database failed')
    expect(client.issue).not.toHaveBeenCalled()
  })
  it('counts only an authorized provider response as issued', () => {
    expect(focusResultStatus({ status: 'autorizado' })).toBe('authorized')
    expect(focusResultStatus({ status: 'processando_autorizacao' })).toBe('processing')
    expect(focusResultStatus({ status: 'erro_autorizacao' })).toBe('blocked')
    expect(focusResultStatus({})).toBe('blocked')
    expect(focusResultStatus({ status: 'cancelado' })).toBe('canceled')
  })
})

describe('Focus API isolation', () => {
  it.each(['homologation', 'production'] as const)('uses the matching %s host and token', async environment => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'autorizado' })))
    await createFocusClient(environment, 'fixture-token', fetcher).get('stable')
    expect(fetcher.mock.calls[0][0]).toBe(`https://${environment === 'production' ? 'api' : 'homologacao'}.focusnfe.com.br/v2/nfsen/stable`)
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe(`Basic ${btoa('fixture-token:')}`)
    expect(fetcher.mock.calls[0][1].redirect).toBe('error')
  })
  it('accepts only the documented missing-reference response as absence', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ codigo: 'nao_encontrado' }), { status: 404 }))
      .mockResolvedValueOnce(new Response('gateway unavailable', { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ codigo: 'other' }), { status: 404 }))
    const client = createFocusClient('homologation', 'fixture', fetcher)
    expect(await client.get('stable')).toBeNull()
    await expect(client.get('stable')).rejects.toThrow('response-invalid')
    await expect(client.get('stable')).rejects.toThrow('focus-http:404')
  })
})
