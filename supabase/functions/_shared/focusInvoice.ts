import { wooviInstallmentPaidAt, type WooviRecurringStart } from './woovi.ts'

export type FocusEnvironment = 'homologation' | 'production'
export type FiscalRecord = Record<string, unknown>

export interface FocusPayment {
  payment_id: string
  checkout_id: string
  amount: number
  paid_at: string
}

export const FOCUS_CREDENTIAL_REFUSED = 'focus-credential-refused'

export class FocusInvoiceError extends Error {
  readonly permanent: boolean
  constructor(code: string, permanent = false) {
    super(code)
    this.permanent = permanent
  }
}

/**
 * Focus refused our token (401) or its permission (403). That says nothing about the invoice, so it
 * stays in the queue and is tried again once the credential is fixed.
 */
export class FocusCredentialError extends FocusInvoiceError {
  readonly status: number
  constructor(status: number, diagnostic: string) {
    super(`${FOCUS_CREDENTIAL_REFUSED}:${status}:${diagnostic}`)
    this.status = status
  }
}

export function fiscalRecord(value: unknown): FiscalRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as FiscalRecord : {}
}

function required(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function focusBaseUrl(environment: FocusEnvironment): string {
  if (environment === 'production') return 'https://api.focusnfe.com.br'
  if (environment === 'homologation') return 'https://homologacao.focusnfe.com.br'
  throw new FocusInvoiceError('focus-environment-invalid', true)
}

/** The reviewed template supplies tax fields. The worker never chooses tax codes or rates. */
export function validateFiscalTemplate(value: unknown): FiscalRecord {
  const template = fiscalRecord(value)
  for (const field of ['cnpj_prestador', 'codigo_municipio_emissora', 'codigo_municipio_prestacao',
    'codigo_opcao_simples_nacional', 'regime_especial_tributacao', 'codigo_tributacao_nacional_iss',
    'descricao_servico', 'tributacao_iss', 'tipo_retencao_iss']) {
    if (template[field] === undefined || template[field] === null || String(template[field]).trim() === '') {
      throw new FocusInvoiceError(`focus-config-missing:${field}`, true)
    }
  }
  if (!/^\d{14}$/.test(String(template.cnpj_prestador))
    || !/^\d{7}$/.test(String(template.codigo_municipio_emissora))
    || !/^\d{7}$/.test(String(template.codigo_municipio_prestacao))
    || !/^\d{6}$/.test(String(template.codigo_tributacao_nacional_iss))) {
    throw new FocusInvoiceError('focus-config-code-format', true)
  }
  if (Number(template.codigo_opcao_simples_nacional) === 3
    && ![1, 2, 3].includes(Number(template.regime_tributario_simples_nacional))) {
    throw new FocusInvoiceError('focus-config-simples-regime-missing', true)
  }
  for (const field of Object.keys(template)) {
    if (field.endsWith('_tomador') || ['data_emissao', 'data_competencia', 'valor_servico',
      'numero_dps', 'serie_dps', 'emitente_dps'].includes(field)) {
      throw new FocusInvoiceError(`focus-config-reserved-field:${field}`, true)
    }
  }
  if (!required(template.descricao_servico) || required(template.descricao_servico).length > 900) {
    throw new FocusInvoiceError('focus-config-description-invalid', true)
  }
  return template
}

export function fiscalDate(value: string): string {
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime())) throw new FocusInvoiceError('focus-payment-date-invalid', true)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(parsed)
  return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type)!.value).join('-')
}

/** Focus receives the emission timestamp with the issuer's explicit UTC offset. */
export function fiscalTimestamp(value: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
  }).formatToParts(value)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}${part('timeZoneName').replace('GMT', '')}`
}

/** Recurring payments use installment IDs, not charge IDs. */
export async function loadFocusPaymentProof(
  payment: FocusPayment, subscriptionId: string | null,
  request: (path: string) => Promise<FiscalRecord>,
  start: WooviRecurringStart | null = null,
): Promise<FiscalRecord> {
  if (!subscriptionId) return request(`/api/v1/charge/${encodeURIComponent(payment.payment_id)}`)
  const response = await request(`/api/v1/installments/${encodeURIComponent(payment.payment_id)}`)
  const installment = fiscalRecord(response.installment ?? response)
  const cobr = fiscalRecord(installment.cobr)
  const mismatches = Object.entries({
    globalID: installment.globalID !== payment.payment_id,
    paymentSubscriptionGlobalID: installment.paymentSubscriptionGlobalID !== subscriptionId,
    correlationID: installment.correlationID !== payment.checkout_id,
    value: installment.value !== Math.round(Number(payment.amount) * 100),
    status: installment.status !== 'COMPLETED' && cobr.status !== 'COMPLETED',
    'cobr.status': cobr.status !== undefined && cobr.status !== 'COMPLETED',
    'cobr.value': cobr.value !== undefined && cobr.value !== installment.value,
  }).filter(([, mismatch]) => mismatch).map(([field]) => field)
  if (mismatches.length) {
    throw new FocusInvoiceError(`focus-installment-proof-mismatch:${mismatches.join(',')}`, true)
  }
  const subscriptionResponse = await request(`/api/v1/subscriptions/${encodeURIComponent(subscriptionId)}`)
  const subscription = fiscalRecord(subscriptionResponse.subscription)
  if (subscription.globalID !== subscriptionId || subscription.correlationID !== payment.checkout_id) {
    throw new FocusInvoiceError('focus-subscription-proof-mismatch', true)
  }
  return { charge: {
    globalID: installment.globalID, correlationID: installment.correlationID,
    status: 'COMPLETED', value: installment.value,
    paidAt: wooviInstallmentPaidAt(installment, start),
    customer: subscription.customer,
  } }
}

/** The provider charge identifies the payer, including when the payment buys a gift. */
export function buildFocusInvoice(
  templateValue: unknown, payment: FocusPayment, response: unknown, now = new Date(),
): FiscalRecord {
  const template = validateFiscalTemplate(templateValue)
  const charge = fiscalRecord(fiscalRecord(response).charge)
  const cents = Math.round(Number(payment.amount) * 100)
  if (!Number.isSafeInteger(cents) || cents <= 0
    || charge.value !== cents || charge.correlationID !== payment.checkout_id
    || ![charge.globalID, charge.transactionID].includes(payment.payment_id)) {
    throw new FocusInvoiceError('focus-payment-proof-mismatch', true)
  }
  if (charge.status !== 'COMPLETED') throw new FocusInvoiceError('focus-payment-not-completed', true)
  const customer = fiscalRecord(charge.customer)
  const taxId = (required(customer.taxID) || required(fiscalRecord(customer.taxID).taxID)).replace(/\D/g, '')
  const name = required(customer.name)
  if (!/^\d{11}$|^\d{14}$/.test(taxId) || !name || name.length > 150) {
    throw new FocusInvoiceError('focus-payer-fiscal-data-missing', true)
  }
  const paidAt = required(charge.paidAt)
  // By fiscal day, not by instant: Woovi charges a renewal early in the morning, and its charge date
  // carries the hour the subscription was opened, often later on that same day.
  if (!paidAt || fiscalDate(paidAt) !== fiscalDate(payment.paid_at)
    || fiscalDate(paidAt) > fiscalDate(now.toISOString())) {
    throw new FocusInvoiceError('focus-payment-date-mismatch', true)
  }
  return {
    ...template,
    emitente_dps: '1',
    data_emissao: fiscalTimestamp(now),
    data_competencia: fiscalDate(paidAt),
    valor_servico: cents / 100,
    [taxId.length === 11 ? 'cpf_tomador' : 'cnpj_tomador']: taxId,
    razao_social_tomador: name,
    ...(required(customer.email) ? { email_tomador: required(customer.email) } : {}),
    descricao_servico: `${template.descricao_servico}\nPagamento Woovi: ${payment.payment_id}`,
  }
}

export interface FocusClient {
  get(reference: string): Promise<FiscalRecord | null>
  issue(reference: string, payload: FiscalRecord): Promise<FiscalRecord>
}

export function createFocusClient(
  environment: FocusEnvironment, token: string, fetcher: typeof fetch = fetch,
): FocusClient {
  if (!token.trim()) throw new FocusInvoiceError('focus-token-missing', true)
  const base = focusBaseUrl(environment)
  const request = async (method: 'GET' | 'POST', path: string, payload?: FiscalRecord) => {
    let response: Response
    try {
      response = await fetcher(`${base}${path}`, {
        method,
        headers: { Authorization: `Basic ${btoa(`${token}:`)}`, 'Content-Type': 'application/json' },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
        signal: AbortSignal.timeout(20_000), redirect: 'error',
      })
    } catch {
      throw new FocusInvoiceError('focus-request-indeterminate')
    }
    const body = await response.json().then(fiscalRecord, () => null)
    // Before the body check: a refusal is a refusal whatever the answer carries.
    if (response.status === 401 || response.status === 403) {
      throw new FocusCredentialError(response.status, JSON.stringify(body).slice(0, 2000))
    }
    if (!body) throw new FocusInvoiceError(`focus-response-invalid:${response.status}`)
    if (method === 'GET' && response.status === 404 && body.codigo === 'nao_encontrado') return null
    if (!response.ok) {
      // Preserve provider diagnostics in the private queue, never in public responses.
      throw new FocusInvoiceError(
        `focus-http:${response.status}:${JSON.stringify(body).slice(0, 2000)}`,
        [400, 422].includes(response.status),
      )
    }
    return body
  }
  return {
    get: reference => request('GET', `/v2/nfsen/${encodeURIComponent(reference)}`),
    issue: async (reference, payload) => (await request('POST', `/v2/nfsen?ref=${encodeURIComponent(reference)}`, payload))!,
  }
}

export function focusResultStatus(result: FiscalRecord): 'authorized' | 'processing' | 'blocked' | 'canceled' {
  if (result.status === 'autorizado') return 'authorized'
  if (result.status === 'processando_autorizacao') return 'processing'
  if (result.status === 'cancelado') return 'canceled'
  return 'blocked'
}

/** A saved payload and a stable reference make an uncertain response safe to reconcile. */
export async function reconcileFocusInvoice(input: {
  reference: string
  savedPayload: FiscalRecord | null
  client: FocusClient
  prepare: () => Promise<FiscalRecord>
  savePayload: (payload: FiscalRecord) => Promise<void>
  retryRejected?: boolean
}): Promise<FiscalRecord> {
  const existing = await input.client.get(input.reference)
  const correcting = input.retryRejected === true && existing?.status === 'erro_autorizacao'
  if (existing && !correcting) return existing
  const payload = correcting ? await input.prepare() : input.savedPayload ?? await input.prepare()
  if (correcting || !input.savedPayload) await input.savePayload(payload)
  return input.client.issue(input.reference, payload)
}
