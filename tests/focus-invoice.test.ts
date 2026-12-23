import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildFocusInvoice, createFocusClient, fiscalDate, fiscalTimestamp, focusResultStatus, loadFocusPaymentProof,
  reconcileFocusInvoice, validateFiscalTemplate,
} from '../supabase/functions/_shared/focusInvoice.ts'
import * as focusInvoice from '../supabase/functions/_shared/focusInvoice.ts'
import * as discord from '../supabase/functions/_shared/discord.ts'
import * as sentry from '../supabase/functions/_shared/sentry.ts'
import * as woovi from '../supabase/functions/_shared/woovi.ts'
import { loadEdgeFunction } from './edge-function'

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
  const installment = {
    globalID: payment.payment_id, correlationID: payment.checkout_id,
    paymentSubscriptionGlobalID: 'subscription-1', status: 'COMPLETED', value: 1000,
    createdAt: payment.paid_at, cobr: { status: 'COMPLETED', value: 1000 } as Record<string, unknown> | undefined,
  }
  it.each([
    ['globalID', { globalID: 'other-1' }],
    ['paymentSubscriptionGlobalID', { paymentSubscriptionGlobalID: 'other-1' }],
    ['correlationID', { correlationID: 'other-1' }],
    ['value', { value: 900, cobr: undefined }],
    ['status', { status: 'ACTIVE', cobr: undefined }],
    ['cobr.status', { cobr: { status: 'REJECTED', value: 1000 } }],
    ['cobr.value', { cobr: { status: 'COMPLETED', value: 900 } }],
    ['value,cobr.value', { value: 900 }],
    ['status,cobr.status', { status: 'ACTIVE', cobr: { status: 'REJECTED' } }],
  ])('blocks the installment and names only the field that failed: %s', async (fields, change) => {
    const request = vi.fn().mockResolvedValue({ installment: { ...installment, ...change } })
    await expect(loadFocusPaymentProof(payment, 'subscription-1', request)).rejects.toMatchObject({
      message: `focus-installment-proof-mismatch:${fields}`, permanent: true,
    })
    expect(request).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['no cobr', { cobr: undefined }],
    ['a completed cobr on an open installment', { status: 'ACTIVE' }],
  ])('still accepts an installment with %s', async (_case, change) => {
    const request = vi.fn().mockResolvedValueOnce({ installment: { ...installment, ...change } })
      .mockResolvedValueOnce({ subscription: {
        globalID: 'subscription-1', correlationID: payment.checkout_id, customer: charge.charge.customer,
      } })
    await expect(loadFocusPaymentProof(payment, 'subscription-1', request)).resolves.toHaveProperty('charge')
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

describe('the reconcile worker and a refusal by Focus', () => {
  type Row = Record<string, unknown> & { id: string, attempts: number }
  const token = 'fixture-focus-token'
  const refusal = { codigo: 'nao_autorizado', mensagem: 'Fixture refusal text' }
  const savedPayload = { data_emissao: '2026-10-01T10:00:00-03:00', valor_servico: 10 }
  const missing = () => Response.json({ codigo: 'nao_encontrado' }, { status: 404 })
  const queueRow = (n: number, change: Record<string, unknown> = {}): Row => ({
    ...payment, id: `queue-row-${n}`, payment_id: `payment-${n}`, reference: `reference-${n}`,
    environment: 'homologation', status: 'pending', payload: null, attempts: 1, ...change,
  })

  let logs: unknown[][] = []
  beforeEach(() => {
    logs = []
    for (const level of ['warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => { logs.push([level, ...args]) })
    }
    vi.useFakeTimers({ now, toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** Runs the real worker once over `rows`. Focus answers with `focus`; the database is in memory. */
  async function runWorker(rows: Row[], focus: (method: string, url: string) => Response) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => focus(init.method!, url)))
    const events: Array<{ message: string, context: unknown }> = []
    const sdk = {
      init: () => {}, denoServeIntegration: () => ({}), consoleLoggingIntegration: () => ({}),
      withIsolationScope: (run: (scope: unknown) => unknown) => run({ setTag: () => {} }),
      startSpan: (_options: unknown, run: (span: unknown) => unknown) => run({}),
      setHttpStatus: () => {}, flush: () => Promise.resolve(true),
      captureException: (error: unknown) => { events.push({ message: String(error), context: null }) },
      captureMessage: (message: string, context: unknown) => { events.push({ message, context }) },
    }
    const reporter = sentry.createEdgeSentry({
      env: () => ({ get: name => name === 'SENTRY_DSN' ? 'https://public@sentry.invalid/1' : undefined }),
      loadSdk: () => Promise.resolve(sdk as never),
    })
    const config = {
      enabled: true, environment: 'homologation', fiscal_template: template,
      reviewed_at: '2026-09-01', external_history_reviewed: true, eligible_since: '2026-09-01',
    }
    const admin = {
      rpc: async (name: string) => ({ data: name === 'claim_focus_invoices' ? rows.map(row => ({ ...row })) : 0, error: null }),
      from: (table: string) => {
        let change: Record<string, unknown> | null = null
        const filters: Record<string, unknown> = {}
        const query = {
          select: () => query,
          update: (values: Record<string, unknown>) => { change = values; return query },
          eq: (column: string, value: unknown) => { filters[column] = value; return query },
          gt: () => query,
          single: async () => ({
            data: table === 'focus_invoice_config' ? config : { subscription_id: null, status: 'approved' }, error: null,
          }),
          maybeSingle: async () => {
            const row = rows.find(({ id }) => id === filters.id)
            if (row && change) Object.assign(row, change)
            return { data: row ? { id: row.id } : null, error: null }
          },
        }
        return query
      },
    }
    const handler = loadEdgeFunction('focus-invoice-reconcile', {
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => admin },
      '../_shared/discord.ts': discord,
      '../_shared/focusInvoice.ts': focusInvoice,
      '../_shared/sentry.ts': { ...sentry, withSentry: reporter.wrap },
      '../_shared/woovi.ts': {
        ...woovi,
        wooviApiRequest: async (_base: string, _appId: string, path: string) =>
          ({ charge: { ...charge.charge, globalID: path.split('/').at(-1) } }),
      },
    }, {
      SUPABASE_URL: 'https://database.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role',
      FOCUS_NFE_HOMOLOG_TOKEN: token, WOOVI_API_URL: 'https://api.woovi-sandbox.com', WOOVI_APP_ID: 'fixture-app',
    })
    const response = await handler(new Request('https://edge.test/functions/v1/focus-invoice-reconcile', {
      method: 'POST', headers: { Authorization: 'Bearer fixture-service-role' }, body: '{}',
    }))
    return { status: response.status, body: await response.json(), events }
  }
  const minutesUntilRetry = (row: Row) => (Date.parse(String(row.next_attempt_at)) - now.getTime()) / 60_000

  it.each([401, 403])('keeps the invoice in the queue with a growing wait and its payload after HTTP %i', async status => {
    const waits: number[] = []
    for (const attempts of [1, 2, 5, 40]) {
      const row = queueRow(1, { status: 'processing', payload: savedPayload, attempts })
      await runWorker([row], () => Response.json(refusal, { status }))
      expect(row).toMatchObject({ status: 'processing', payload: savedPayload, lease_token: null })
      expect(row.last_error).toBe(`focus-credential-refused:${status}:${JSON.stringify(refusal)}`)
      waits.push(minutesUntilRetry(row))
    }
    expect(waits).toEqual([2, 4, 32, 360])
  })
  it('keeps an invoice that has no payload yet, also when the refusal is not JSON', async () => {
    const row = queueRow(1)
    const { body } = await runWorker([row], () => new Response('denied', { status: 401 }))
    expect(row).toMatchObject({ status: 'pending', payload: null })
    expect(body).toMatchObject({ error: 'focus-credential-refused', retry: 1, blocked: 0 })
  })
  it('sends the payload saved before a refused submission, once the credential works', async () => {
    const row = queueRow(1)
    await runWorker([row], method => method === 'GET' ? missing() : Response.json(refusal, { status: 403 }))
    expect(row.status).toBe('pending')
    const payload = row.payload
    expect(payload).toMatchObject({ valor_servico: 10 })
    vi.setSystemTime(new Date('2026-10-07T19:00:00Z'))
    const { status, body } = await runWorker([row],
      method => method === 'GET' ? missing() : Response.json({ status: 'autorizado' }))
    expect([status, body.authorized]).toEqual([200, 1])
    expect(row).toMatchObject({ status: 'authorized', payload, last_error: null })
    const posts = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(posts.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([payload])
  })
  it('does not issue again an invoice that Focus already has', async () => {
    const row = queueRow(1, { payload: savedPayload, last_error: 'focus-credential-refused:401:{}' })
    await runWorker([row], () => Response.json({ status: 'autorizado' }))
    expect(row.status).toBe('authorized')
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual(['GET'])
  })
  it.each([400, 422])('still blocks the invoice after HTTP %i, without a credential alert', async status => {
    const row = queueRow(1, { payload: savedPayload })
    const { status: answered, body, events } = await runWorker([row],
      method => method === 'GET' ? missing() : Response.json({ codigo: 'requisicao_invalida' }, { status }))
    expect(row).toMatchObject({ status: 'blocked', payload: savedPayload })
    expect(answered).toBe(200)
    expect(body).toMatchObject({ ok: true, blocked: 1, retry: 0 })
    expect(events).toEqual([])
    expect(logs).toEqual([['warn', '[focus-invoice] invoice failed', 'queue-row-1', 'focus-http']])
  })
  it('raises one alert for the whole run, with nothing of the token, the answer or the payment', async () => {
    const rows = [queueRow(1), queueRow(2), queueRow(3)]
    const { status, body, events } = await runWorker(rows,
      (_method, url) => Response.json(refusal, { status: url.endsWith('reference-2') ? 403 : 401 }))
    expect(status).toBe(503)
    expect(body).toEqual({
      ok: false, error: 'focus-credential-refused', environment: 'homologation',
      enqueued: 0, claimed: 3, authorized: 0, processing: 0, blocked: 0, canceled: 0, retry: 3,
    })
    expect(logs).toEqual([['error',
      '[focus-invoice] focus-credential-refused: Focus answered 401,403 in homologation, 3 invoice(s) kept in the queue']])
    expect(events).toEqual([{
      message: 'focus-invoice-reconcile answered 503: focus-credential-refused',
      context: {
        level: 'error', tags: { status: '503', category: 'focus-credential-refused' },
        fingerprint: ['edge-function-5xx', 'focus-invoice-reconcile', '503', 'focus-credential-refused'],
      },
    }])
    const said = JSON.stringify({ body, logs, events })
    for (const secret of [token, btoa(`${token}:`), refusal.codigo, refusal.mensagem, 'payment-', 'reference-',
      'checkout-1', 'queue-row', 'Fixture payer', '12345678901', 'payer@example.test']) {
      expect(said).not.toContain(secret)
    }
  })
})
