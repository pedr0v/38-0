import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { wooviAttemptStatus } from '../supabase/functions/_shared/billingAudit'
import { brPlanFromAmount, brPlanFromKey, brPlanFromRequest } from '../supabase/functions/_shared/brPlans'
import {
  normalizeWooviCustomer,
  wooviCustomerProblem,
  verifyWooviWebhook,
  WOOVI_RECURRING_GRACE_DAYS,
  wooviApiBaseUrl,
  wooviApiRequest,
  WooviApiError,
  wooviAttemptIdFromKey,
  wooviChargeBody,
  wooviCorrelationId,
  WooviCreateRefusedError,
  wooviCreateOrResumeSubscription,
  wooviPaymentResult,
  wooviRecurringPeriod,
  wooviSubscriptionBody,
} from '../supabase/functions/_shared/woovi'
import { processWooviPayment } from '../supabase/functions/_shared/wooviBilling'
import {
  handleWooviWebhookRequest,
  isWooviWebhookRegistrationProbe,
} from '../supabase/functions/_shared/wooviWebhook'
import { isWooviCronAuthorizedRequest } from '../supabase/functions/_shared/wooviCron'

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')
const userId = '00000000-0000-4000-8000-000000000001'
const attemptId = '00000000-0000-4000-8000-000000000002'
const correlationID = wooviCorrelationId(userId, attemptId)

function recurringPayment(globalID: string, installmentNumber = 2) {
  return {
    event: 'PIX_AUTOMATIC_COBR_COMPLETED',
    status: 'COMPLETED',
    value: 1000,
    createdAt: '2026-09-10T12:00:00.000Z',
    installmentNumber,
    correlationID,
    paymentSubscriptionGlobalID: 'sub_1',
    globalID,
    cobr: {
      status: 'COMPLETED', value: 1000, identifierId: `cobr_${globalID}`,
      recurrencyId: 'mandate_1', endToEndId: `e2e_${globalID}`, tries: [{ tryStatus: 'PAID' }],
    },
  }
}

function fakeBillingDb(rpcResults: boolean[] = [true]) {
  const rpc = vi.fn(async (...call: [string, Record<string, unknown>]) => ({
    data: call[0] === 'grant_billing_entitlement' ? (rpcResults.shift() ?? false) : true,
    error: null,
  }))
  const upsert = vi.fn(async () => ({ error: null }))
  const updateQuery = {
    eq: vi.fn(() => updateQuery),
    then: (resolve: (value: { error: null }) => unknown) => Promise.resolve({ error: null }).then(resolve),
  }
  const update = vi.fn(() => updateQuery)
  const attempt = {
    user_id: userId,
    checkout_id: correlationID,
    subscription_id: 'sub_1',
    plan: 'pix-recurring',
    email: 'member@example.com',
  }
  const select = () => {
    const query = {
      eq: vi.fn(() => query),
      order: vi.fn(() => query),
      limit: vi.fn(() => query),
      maybeSingle: vi.fn(async () => ({ data: attempt, error: null })),
      then: undefined,
    }
    return query
  }
  const from = vi.fn(() => ({ select, upsert, update }))
  return { db: { from, rpc } as never, rpc, upsert }
}

describe('Woovi server-authoritative checkout contracts', () => {
  it.each([
    [400, 'Assinatura não encontrada'],
    [400, 'Subscription not found'],
    [404, 'not found'],
  ])('creates a subscription after confirmed absence (%s %s)', async (status, reason) => {
    const response = { subscription: { correlationID: 'attempt-1', value: 1000 } }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: reason }), { status }))
      .mockResolvedValueOnce(new Response(JSON.stringify(response), { status: 200 }))
    const body = { correlationID: 'attempt-1', value: 1000 }
    expect(await wooviCreateOrResumeSubscription('https://api.woovi.com', 'test-key', body, fetchMock)).toEqual(response)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.woovi.com/api/v1/subscriptions/attempt-1')
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.woovi.com/api/v1/subscriptions')
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'POST', body: JSON.stringify(body) })
  })

  it('resumes an existing subscription without creating another', async () => {
    const response = { subscription: { correlationID: 'attempt-1', value: 1000 } }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(response), { status: 200 }))
    expect(await wooviCreateOrResumeSubscription('https://api.woovi.com', 'test-key', { correlationID: 'attempt-1' }, fetchMock)).toEqual(response)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    [400, 'Invalid customer'],
    [401, 'Unauthorized'],
    [500, 'Assinatura não encontrada'],
  ])('does not create subscriptions on indeterminate or unrelated failures (%s)', async (status, reason) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: reason }), { status }))
    await expect(wooviCreateOrResumeSubscription('https://api.woovi.com', 'test-key', { correlationID: 'attempt-1' }, fetchMock))
      .rejects.toMatchObject({ status, message: 'woovi-api-error' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('marks as a refusal only an HTTP 400 of the create itself', async () => {
    const absent = () => new Response(JSON.stringify({ error: 'Assinatura não encontrada' }), { status: 400 })
    const run = (fetchMock: typeof fetch) =>
      wooviCreateOrResumeSubscription('https://api.woovi.com', 'test-key', { correlationID: 'attempt-1' }, fetchMock)
        .then(() => null, (error: unknown) => error)

    const refused = await run(vi.fn()
      .mockResolvedValueOnce(absent())
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Invalid customer for ana@example.com' }), { status: 400 })))
    expect(refused).toBeInstanceOf(WooviCreateRefusedError)
    expect(refused).toBeInstanceOf(WooviApiError)
    expect(refused).toMatchObject({ status: 400, message: 'woovi-api-error', providerError: 'Invalid customer for [email]' })

    // The read that comes before the create answered 400 with something else: nothing was refused.
    const readFailed = await run(vi.fn()
      .mockResolvedValue(new Response(JSON.stringify({ error: 'Invalid correlationID' }), { status: 400 })))
    expect(readFailed).toBeInstanceOf(WooviApiError)
    expect(readFailed).not.toBeInstanceOf(WooviCreateRefusedError)

    // A create that failed without an answer of Woovi about the payer may still be running.
    const unavailable = await run(vi.fn()
      .mockResolvedValueOnce(absent())
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Unavailable' }), { status: 500 })))
    expect(unavailable).toMatchObject({ status: 500 })
    expect(unavailable).not.toBeInstanceOf(WooviCreateRefusedError)
  })

  it('keeps the client error stable and preserves a redacted provider diagnostic', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      error: 'Subscription not found for player@example.com 123.456.789-09',
    }), { status: 400 })) as unknown as typeof fetch
    const error = await wooviApiRequest('https://api.woovi.com', 'test-key', '/api/v1/subscriptions/missing', {}, fetchImpl)
      .catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(WooviApiError)
    expect(error).toMatchObject({ status: 400, message: 'woovi-api-error' })
    expect((error as WooviApiError).diagnostic).toBe('woovi-api-error (HTTP 400): Subscription not found for [email] [number]')
  })
  it('keeps only the two Woovi PIX products and preserves legacy R$10 PIX fallback', () => {
    expect(brPlanFromKey('pix')).toMatchObject({ amount: 12, accessDays: 33 })
    expect(brPlanFromKey('pix-recurring')).toMatchObject({ amount: 10, cycle: 'monthly', accessDays: 33 })
    expect(brPlanFromAmount(10, 'pix')?.key).toBe('pix')
    expect(wooviChargeBody(correlationID)).toEqual({
      correlationID, value: 1200, type: 'DYNAMIC', comment: '38-0',
    })
  })

  it('keeps Pix Automático outside the shared legacy provider request parser', () => {
    expect(brPlanFromRequest('pix-recurring')).toBeNull()
    expect(brPlanFromKey('pix-recurring')).toMatchObject({ key: 'pix-recurring', amount: 10 })
  })

  it('builds Journey 3 recurring payload with the authenticated email and no client price', () => {
    const customer = normalizeWooviCustomer({
      name: 'Jogador Um', taxId: '123.456.789-01', phone: '5511999999999',
      address: {
        zipcode: '01234-567', street: 'Rua A', number: '10', neighborhood: 'Centro',
        city: 'Sao Paulo', state: 'sp', country: 'BR',
      },
    }, 'Owner@Example.com')
    expect(customer).toMatchObject({ taxID: '12345678901', email: 'owner@example.com', phone: '5511999999999' })
    const body = wooviSubscriptionBody(correlationID, customer!, new Date('2026-09-30T12:00:00Z'))
    expect(body).toMatchObject({
      correlationID, value: 1000, frequency: 'MONTHLY', type: 'PIX_RECURRING',
      dayGenerateCharge: '2026-09-30T12:00:00.000Z', dayDue: 3,
      pixRecurringOptions: { journey: 'PAYMENT_ON_APPROVAL', retryPolicy: 'THREE_RETRIES_7_DAYS' },
    })
    expect(body).not.toHaveProperty('installmentCount')
  })

  it('builds the payer from the name and the CPF or CNPJ alone, with the authenticated e-mail', () => {
    const customer = normalizeWooviCustomer({ name: ' Jogador Um ', taxId: '123.456.789-09' }, 'Owner@Example.com')
    expect(customer).toEqual({ name: 'Jogador Um', taxID: '12345678909', email: 'owner@example.com' })
    // No `address` key at all: Woovi refuses an address that is present and incomplete.
    expect(wooviSubscriptionBody(correlationID, customer!, new Date('2026-09-30T12:00:00Z')).customer).toEqual(customer)
    expect(normalizeWooviCustomer({ name: 'Empresa Ltda', taxID: '11.222.333/0001-81' }, 'owner@example.com'))
      .toEqual({ name: 'Empresa Ltda', taxID: '11222333000181', email: 'owner@example.com' })
  })

  it.each([
    ['a missing part', { zipcode: '01234-567', street: 'Rua A', number: '', neighborhood: 'Centro', city: 'Sao Paulo', state: 'SP' }],
    ['a short postal code', { zipcode: '0123-567', street: 'Rua A', number: '10', neighborhood: 'Centro', city: 'Sao Paulo', state: 'SP' }],
    ['a state that is not a code', { zipcode: '01234-567', street: 'Rua A', number: '10', neighborhood: 'Centro', city: 'Sao Paulo', state: 'São Paulo' }],
    ['no field at all', {}],
    ['something that is not an address', 'Rua A, 10'],
  ])('leaves out an address with %s and keeps the payer', (_label, address) => {
    const customer = normalizeWooviCustomer({ name: 'Jogador Um', taxId: '12345678909', address }, 'owner@example.com')
    expect(customer).toEqual({ name: 'Jogador Um', taxID: '12345678909', email: 'owner@example.com' })
  })

  it.each([
    ['name', { taxId: '12345678909' }],
    ['name', { name: 'x'.repeat(161), taxId: '12345678909' }],
    ['taxId', { name: 'Jogador Um' }],
    ['taxId', { name: 'Jogador Um', taxId: '1234567890' }],
    ['taxId', { name: 'Jogador Um', taxId: '123456789012' }],
    ['phone', { name: 'Jogador Um', taxId: '12345678909', phone: '99999' }],
    ['name', null],
  ])('names the field that stops a payer (%s)', (field, value) => {
    expect(wooviCustomerProblem(value, 'owner@example.com')).toBe(field)
    expect(normalizeWooviCustomer(value, 'owner@example.com')).toBeNull()
  })

  // The same words the form of the site refuses and takes (tests/woovi-pix-checkout.test.tsx).
  it.each(['A', 'Ana', '  Ana  ', 'Ana 1', '- Ana', 'Ana .', '12 34'])('refuses a payer whose name is one word ("%s")', (name) => {
    expect(wooviCustomerProblem({ name, taxId: '12345678909' }, 'owner@example.com')).toBe('name')
    expect(normalizeWooviCustomer({ name, taxId: '12345678909' }, 'owner@example.com')).toBeNull()
  })

  it.each(['Li Yu', 'Ana Lima', 'José D’Ávila', 'Maria da Silva Sauro', 'Padaria Ltda.'])('takes a payer whose name has two words or more ("%s")', (name) => {
    expect(wooviCustomerProblem({ name, taxId: '12345678909' }, 'owner@example.com')).toBeNull()
    expect(normalizeWooviCustomer({ name: ` ${name} `, taxId: '12345678909' }, 'owner@example.com')?.name).toBe(name)
  })

  // A company has one registered name, often one word: the two words are asked of a person (CPF) only.
  it.each(['Natura', 'C&A', 'Itaú', 'Padaria Ltda.', '3M do Brasil', '99A', '1 a', '123 Ç'])('takes a company name of one word or more with a CNPJ ("%s")', (name) => {
    for (const document of [{ taxId: '11.222.333/0001-81' }, { taxId: '11222333000181' }, { taxID: '11222333000181' }]) {
      expect(wooviCustomerProblem({ name, ...document }, 'owner@example.com')).toBeNull()
      expect(normalizeWooviCustomer({ name: ` ${name} `, ...document }, 'owner@example.com'))
        .toEqual({ name, taxID: '11222333000181', email: 'owner@example.com' })
    }
  })

  it.each(['A', 'AB', '  AB  ', 'A ', ' '])('refuses a company name under 3 characters with a CNPJ ("%s")', (name) => {
    expect(wooviCustomerProblem({ name, taxId: '11.222.333/0001-81' }, 'owner@example.com')).toBe('name')
    expect(normalizeWooviCustomer({ name, taxId: '11.222.333/0001-81' }, 'owner@example.com')).toBeNull()
  })

  // Three characters are not a name without a letter among them.
  it.each(['123', '1234567', '12 34', '1.2', '---', '& 1', ' 123 '])('refuses a company name without a letter with a CNPJ ("%s")', (name) => {
    for (const document of [{ taxId: '11.222.333/0001-81' }, { taxId: '11222333000181' }, { taxID: '11222333000181' }]) {
      expect(wooviCustomerProblem({ name, ...document }, 'owner@example.com')).toBe('name')
      expect(normalizeWooviCustomer({ name, ...document }, 'owner@example.com')).toBeNull()
    }
  })

  it('judges the same one-word name by the document beside it', () => {
    expect(wooviCustomerProblem({ name: 'Natura', taxId: '123.456.789-09' }, 'owner@example.com')).toBe('name')
    expect(wooviCustomerProblem({ name: 'Natura', taxId: '11.222.333/0001-81' }, 'owner@example.com')).toBeNull()
    // A document that is neither keeps the answer of the name, the first field of the form.
    expect(wooviCustomerProblem({ name: 'Natura', taxId: '1122233300018' }, 'owner@example.com')).toBe('name')
    expect(wooviCustomerProblem({ name: 'Natura' }, 'owner@example.com')).toBe('name')
  })

  it('needs the e-mail of the signed-in account', () => {
    expect(wooviCustomerProblem({ name: 'Jogador Um', taxId: '12345678909' }, ' ')).toBe('email')
    expect(wooviCustomerProblem({ name: 'Jogador Um', taxId: '12345678909' }, 'owner@example.com')).toBeNull()
  })

  it('uses the unambiguous current ISO instant required by Journey 3', () => {
    const customer = normalizeWooviCustomer({
      name: 'Jogador Um', taxId: '12345678901', address: {
        zipcode: '01234567', street: 'Rua A', number: '10', neighborhood: 'Centro',
        city: 'Sao Paulo', state: 'SP', country: 'BR',
      },
    }, 'owner@example.com')!
    expect(wooviSubscriptionBody(correlationID, customer, new Date('2026-10-01T01:30:00Z')).dayGenerateCharge)
      .toBe('2026-10-01T01:30:00.000Z')
  })

  it('restricts API overrides to Woovi production and sandbox', () => {
    expect(wooviApiBaseUrl(undefined)).toBe('https://api.woovi.com')
    expect(wooviApiBaseUrl('https://api.woovi-sandbox.com')).toBe('https://api.woovi-sandbox.com')
    expect(wooviApiBaseUrl('https://api.woovi.com/evil')).toBeNull()
    expect(wooviApiBaseUrl('https://attacker.example')).toBeNull()
  })

  it('reveals a resumable attempt only when its key belongs to the JWT owner', () => {
    expect(wooviAttemptIdFromKey(`attempt:${userId}:${attemptId}`, userId)).toBe(attemptId)
    expect(wooviAttemptIdFromKey(`attempt:00000000-0000-4000-8000-000000000099:${attemptId}`, userId)).toBeNull()
    expect(wooviAttemptIdFromKey(`payment:${userId}:${attemptId}`, userId)).toBeNull()
  })
})

describe('Woovi payment proof and idempotency', () => {
  it('does not grant on mandate approval and rejects a tampered completed installment', () => {
    expect(wooviAttemptStatus('PIX_AUTOMATIC_APPROVED', 'APPROVED')).toBe('started')
    expect(wooviPaymentResult({ event: 'PIX_AUTOMATIC_APPROVED', status: 'APPROVED' }).kind).toBe('ignored')
    expect(wooviPaymentResult({ ...recurringPayment('installment_1'), value: 999 })).toEqual(expect.objectContaining({
      kind: 'invalid', reason: 'invalid-completed-installment',
    }))
    const withoutRedundantTry = recurringPayment('installment_1')
    delete (withoutRedundantTry.cobr as { tries?: unknown }).tries
    expect(wooviPaymentResult(withoutRedundantTry).kind).toBe('paid')
    const withoutRedundantStatuses = recurringPayment('installment_1') as Record<string, unknown>
    delete withoutRedundantStatuses.status
    delete (withoutRedundantStatuses.cobr as Record<string, unknown>).status
    expect(wooviPaymentResult(withoutRedundantStatuses).kind).toBe('paid')
    const contradictoryStatuses = recurringPayment('installment_1')
    contradictoryStatuses.status = 'REJECTED'
    contradictoryStatuses.cobr.status = 'FAILED'
    expect(wooviPaymentResult(contradictoryStatuses)).toEqual(expect.objectContaining({
      kind: 'paid',
      proof: expect.objectContaining({ warnings: ['status-mismatch', 'cobr-status-mismatch'] }),
    }))
  })

  it('validates the exact paid charge amount and stable charge id', () => {
    const paid = wooviPaymentResult({
      event: 'OPENPIX:CHARGE_COMPLETED',
      charge: { status: 'COMPLETED', value: 1200, correlationID, globalID: 'charge_1', paidAt: '2026-09-10T12:00:00Z' },
      pix: { status: 'CONFIRMED' },
    })
    expect(paid).toEqual(expect.objectContaining({
      kind: 'paid', proof: expect.objectContaining({ grantKey: 'charge:charge_1', amount: 12 }),
    }))
    expect(wooviPaymentResult({
      event: 'OPENPIX:CHARGE_COMPLETED',
      charge: { status: 'COMPLETED', value: 1000, correlationID, globalID: 'charge_1' },
    }).kind).toBe('ignored')
    expect(wooviPaymentResult({
      event: 'OPENPIX:CHARGE_COMPLETED',
      charge: { status: 'COMPLETED', value: 1199, correlationID, globalID: 'charge_1' },
    }).kind).toBe('invalid')
  })

  it('claims a replay once and gives each renewal its own installment grant key', async () => {
    const replay = fakeBillingDb([true, false])
    await expect(processWooviPayment(replay.db, recurringPayment('installment_2', 2))).resolves.toMatchObject({ state: 'paid' })
    await expect(processWooviPayment(replay.db, recurringPayment('installment_2', 2))).resolves.toMatchObject({ state: 'duplicate' })
    const replayGrants = replay.rpc.mock.calls.filter((call) => call[0] === 'grant_billing_entitlement')
    expect(replayGrants[0][1]).toMatchObject({ p_provider: 'woovi', p_grant_key: 'installment:installment_2' })
    expect(replayGrants[1][1]).toMatchObject({ p_grant_key: 'installment:installment_2' })

    const renewals = fakeBillingDb([true, true])
    await processWooviPayment(renewals.db, recurringPayment('installment_2', 2))
    await processWooviPayment(renewals.db, recurringPayment('installment_3', 3))
    expect(renewals.rpc.mock.calls.filter((call) => call[0] === 'grant_billing_entitlement').map((call) => call[1].p_grant_key)).toEqual([
      'installment:installment_2', 'installment:installment_3',
    ])
  })

  it('anchors recurring grace to the calendar month instead of accumulating it', () => {
    expect(wooviRecurringPeriod('2026-01-31T12:00:00.000Z')).toEqual({
      renewsAt: '2026-02-28T12:00:00.000Z',
      paidUntil: '2026-03-03T12:00:00.000Z',
    })
  })
})

// Woovi's documented PIX_AUTOMATIC_COBR_COMPLETED body, with the createdAt values production recorded
// for one subscriber (the payment audit rows keep them): installment 1 was created with the
// subscription at 12:33:22.541 on 09/10 and paid on approval a minute later; installment 2 was
// created 56 ms after installment 1 and charged on 09/11. Taking the period from createdAt gave
// installment 2 the month already paid, so its grant moved paid_until by 56 ms. dateGenerateCharge
// is the charge date, as the docs describe it.
function productionInstallment(installmentNumber: 1 | 2, overrides: Record<string, unknown> = {}) {
  const createdAt = installmentNumber === 1 ? '2026-10-09T12:33:22.541Z' : '2026-10-09T12:33:22.597Z'
  const dateGenerateCharge = installmentNumber === 1 ? '2026-10-09T12:33:22.276Z' : '2026-11-09T12:33:22.276Z'
  return {
    event: 'PIX_AUTOMATIC_COBR_COMPLETED',
    dateGenerateCharge,
    expiration: 259200,
    installmentNumber,
    value: 1000,
    status: 'COMPLETED',
    createdAt,
    cobr: {
      identifierId: `cobr_${installmentNumber}`, recurrencyId: 'RN_production_shape', status: 'COMPLETED',
      endToEndId: `E2E_${installmentNumber}`, value: 1000, createdAt,
      tries: [{ tryStatus: 'PAID', value: 1000, finalityPurpose: 'AGND', requestedExecutionDate: dateGenerateCharge }],
    },
    correlationID,
    paymentSubscriptionGlobalID: 'sub_1',
    globalID: `installment_production_${installmentNumber}`,
    ...overrides,
  }
}

describe('Woovi Pix Automático renewals', () => {
  it('dates a renewal by its charge date and never by createdAt, the previous payment', () => {
    const first = wooviPaymentResult(productionInstallment(1))
    const second = wooviPaymentResult(productionInstallment(2))
    expect(first).toMatchObject({ kind: 'paid', proof: { installmentNumber: 1, paidAt: '2026-10-09T12:33:22.541Z' } })
    expect(second).toMatchObject({
      kind: 'paid',
      proof: { installmentNumber: 2, paidAt: '2026-11-09T12:33:22.276Z', grantKey: 'installment:installment_production_2' },
    })
    const withoutChargeDate = productionInstallment(2) as Record<string, unknown>
    delete withoutChargeDate.dateGenerateCharge
    expect(wooviPaymentResult(withoutChargeDate)).toMatchObject({ kind: 'paid', proof: { paidAt: undefined } })
  })

  it('asks the grant to add a month for every installment but the first', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-09T08:27:05.129Z'))
    try {
      const { db, rpc } = fakeBillingDb([true, true, true])
      await processWooviPayment(db, productionInstallment(1))
      await processWooviPayment(db, productionInstallment(2))
      const unnumbered = productionInstallment(2, { globalID: 'installment_production_unnumbered' }) as Record<string, unknown>
      delete unnumbered.installmentNumber
      await processWooviPayment(db, unnumbered)
      const grants = rpc.mock.calls.filter((call) => call[0] === 'grant_billing_entitlement').map((call) => call[1])
      expect(grants).toHaveLength(3)
      // The first installment keeps its period from the approval, with no month on top.
      expect(grants[0].p_profile_patch).not.toHaveProperty('_membership_renewal')
      expect(grants[0]).toMatchObject({
        p_renews_at: '2026-11-09T12:33:22.541Z',
        p_profile_patch: { _membership_paid_until: '2026-11-12T12:33:22.541Z' },
      })
      // A renewal (a missing number counts as one) asks for a month on top of the running period,
      // with one month and the grace from the payment as its floor, never the period already paid.
      for (const grant of grants.slice(1)) {
        expect(grant).toMatchObject({
          p_grant_key: expect.stringMatching(/^installment:installment_production_/),
          p_renews_at: '2026-12-09T08:27:05.129Z',
          p_profile_patch: {
            _membership_renewal: 'true',
            _membership_paid_until: '2026-12-12T08:27:05.129Z',
            woovi_subscription_id: 'sub_1',
          },
        })
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the SQL renewal grace equal to the TypeScript grace', () => {
    const migration = read('supabase/migrations/0182_woovi_renewal_extends_access.sql')
    const monthLines = migration.split('\n').filter((line) => line.includes("interval '1 month' + interval"))
    expect(monthLines.length).toBeGreaterThanOrEqual(3)
    for (const line of monthLines) {
      const graces = [...line.matchAll(/interval '(\d+) days'/g)].map((match) => Number(match[1]))
      expect(graces.length).toBeGreaterThan(0)
      expect(new Set(graces)).toEqual(new Set([WOOVI_RECURRING_GRACE_DAYS]))
    }
    const grant = migration.slice(migration.indexOf('create or replace function public.grant_billing_entitlement('),
      migration.indexOf('create function public.repair_woovi_renewal_gaps('))
    expect(grant).toContain("v_renewal := p_provider = 'woovi' and coalesce(p_profile_patch->>'_membership_renewal', '') = 'true';")
    // The grant key is claimed before any clock moves, so an installment counts once.
    expect(grant.indexOf('on conflict (provider, grant_key) do nothing;')).toBeLessThan(grant.indexOf('elsif v_renewal then'))
  })
})

describe('Woovi webhook authentication', () => {
  it('accepts the documented legacy HMAC-SHA1 and rejects tampering', async () => {
    const raw = new TextEncoder().encode('{"event":"OPENPIX:CHARGE_COMPLETED"}')
    const secret = 'test-only-secret'
    const signature = createHmac('sha1', secret).update(raw).digest('base64')
    const headers = new Headers({ 'X-OpenPix-Signature': signature })
    await expect(verifyWooviWebhook(raw, headers, { apiUrl: 'https://api.woovi.com', webhookSecret: secret })).resolves.toBe(true)
    await expect(verifyWooviWebhook(new TextEncoder().encode('{"tampered":true}'), headers, {
      apiUrl: 'https://api.woovi.com', webhookSecret: secret,
    })).resolves.toBe(false)
  })

  it('verifies RSA-SHA256 against every published rotation key', async () => {
    const raw = new TextEncoder().encode('{"event":"PIX_AUTOMATIC_COBR_COMPLETED"}')
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const signature = sign('sha256', raw, privateKey).toString('base64')
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      public_keys: [
        { key_identifier: 'old', is_current: false, key: pem },
        { key_identifier: 'current', is_current: true, key: pem },
      ],
    }), { status: 200 })) as unknown as typeof fetch
    await expect(verifyWooviWebhook(raw, new Headers({ 'x-webhook-signature': signature }), {
      apiUrl: 'https://api.woovi-sandbox.com', fetchImpl,
    })).resolves.toBe(true)
    expect(fetchImpl).toHaveBeenCalledWith('https://api.woovi-sandbox.com/api/v1/webhook/public-keys')
  })

  it.each([
    'OPENPIX:CHARGE_COMPLETED',
    'PIX_AUTOMATIC_APPROVED',
    'PIX_AUTOMATIC_REJECTED',
    'PIX_AUTOMATIC_COBR_COMPLETED',
  ])('returns an empty 200 response for an authenticated %s registration probe', async (event) => {
    const rawText = JSON.stringify({
      data_criacao: '2026-09-10T12:00:00.000Z',
      evento: 'teste_webhook',
      event,
    })
    const secret = 'registration-probe-secret'
    const signature = createHmac('sha1', secret).update(rawText).digest('base64')
    const processPayment = vi.fn()
    const response = await handleWooviWebhookRequest(new Request('https://example.test/woovi-webhook', {
      method: 'POST',
      headers: { 'X-OpenPix-Signature': signature },
      body: rawText,
    }), {
      apiUrl: 'https://api.woovi.com', webhookSecret: secret, processPayment,
    })
    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe('')
    expect(processPayment).not.toHaveBeenCalled()
    expect(isWooviWebhookRegistrationProbe({
      data_criacao: '2026-09-10T12:00:00.000Z',
      event: 'OPENPIX:CHARGE_COMPLETED',
    })).toBe(true)
  })

  it('rejects an unauthenticated registration probe before processing it', async () => {
    const rawText = JSON.stringify({
      data_criacao: '2026-09-10T12:00:00.000Z',
      event: 'OPENPIX:CHARGE_COMPLETED',
    })
    const processPayment = vi.fn()
    const response = await handleWooviWebhookRequest(new Request('https://example.test/woovi-webhook', {
      method: 'POST', body: rawText,
    }), {
      apiUrl: 'https://api.woovi.com', webhookSecret: 'registration-probe-secret', processPayment,
    })
    expect(response.status).toBe(401)
    await expect(response.text()).resolves.toBe('invalid signature')
    expect(processPayment).not.toHaveBeenCalled()
  })

  it.each(['charge', 'cobr'])('does not treat a signed probe with %s data as registration', async (field) => {
    const payload = {
      data_criacao: '2026-09-10T12:00:00.000Z',
      event: 'OPENPIX:CHARGE_COMPLETED',
      [field]: { status: 'COMPLETED', value: 1200 },
    }
    const rawText = JSON.stringify(payload)
    const secret = 'registration-probe-secret'
    const signature = createHmac('sha1', secret).update(rawText).digest('base64')
    const processPayment = vi.fn(async () => ({ state: 'pending' as const, eventType: 'OPENPIX:CHARGE_COMPLETED' }))
    const response = await handleWooviWebhookRequest(new Request('https://example.test/woovi-webhook', {
      method: 'POST',
      headers: { 'X-OpenPix-Signature': signature },
      body: rawText,
    }), {
      apiUrl: 'https://api.woovi.com', webhookSecret: secret, processPayment,
    })
    expect(isWooviWebhookRegistrationProbe(payload)).toBe(false)
    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe('ignored')
    expect(processPayment).toHaveBeenCalledOnce()
  })

  it('rejects unknown registration markers and events', () => {
    expect(isWooviWebhookRegistrationProbe({
      data_criacao: '2026-09-10T12:00:00.000Z',
      evento: 'outro_evento',
      event: 'OPENPIX:CHARGE_COMPLETED',
    })).toBe(false)
    expect(isWooviWebhookRegistrationProbe({
      data_criacao: '2026-09-10T12:00:00.000Z',
      evento: 'teste_webhook',
      event: 'OPENPIX:CHARGE_REFUNDED',
    })).toBe(false)
  })
})

describe('Woovi database and endpoint boundaries', () => {
  it('uses a dedicated Woovi cron secret and preserves the existing fallback', () => {
    const request = (secret?: string) => new Request('https://example.test/woovi-reconcile', {
      method: 'POST', headers: secret ? { 'x-cron-secret': secret } : undefined,
    })
    const fallback = vi.fn(() => false)
    expect(isWooviCronAuthorizedRequest(request('woovi-secret'), {
      wooviSecret: 'woovi-secret', fallback,
    })).toBe(true)
    expect(fallback).not.toHaveBeenCalled()
    expect(isWooviCronAuthorizedRequest(request('wrong-secret'), {
      wooviSecret: 'woovi-secret', fallback,
    })).toBe(false)
    expect(isWooviCronAuthorizedRequest(request('woovi-secret'), {
      wooviSecret: '', fallback,
    })).toBe(false)
    expect(isWooviCronAuthorizedRequest(request(), {
      wooviSecret: 'woovi-secret', fallback: () => true,
    })).toBe(true)
    const worker = read('supabase/functions/woovi-reconcile/index.ts')
    expect(worker).toContain('isWooviCronAuthorizedRequest(req)')
    expect(read('supabase/functions/_shared/wooviCron.ts')).toContain("Deno.env.get('WOOVI_CRON_SECRET')")
  })

  it('provisions a missing profile, claims grants transactionally, and preserves paid time on cancel', () => {
    const migration = read('supabase/migrations/0112_woovi_billing.sql')
    expect(migration).toContain("p_provider not in ('stripe', 'asaas', 'abacatepay', 'woovi')")
    expect(migration).toContain('insert into public.profiles (id) values (p_user_id)')
    expect(migration).toContain('on conflict (provider, grant_key) do nothing')
    expect(migration).toContain("p_profile_patch ? '_membership_paid_until'")
    expect(migration).toContain('where id = p_user_id and woovi_subscription_id = p_subscription_id')
    expect(migration).toContain('revoke update (woovi_customer_id, woovi_subscription_id, woovi_charge_id, woovi_canceled)')
    const cancelFunction = migration.slice(migration.indexOf('create or replace function public.mark_woovi_subscription_canceled'))
    expect(cancelFunction.slice(0, cancelFunction.indexOf('$$;', 3))).not.toContain('paid_until =')
  })

  it('atomically serializes recurring checkout creation and leases a fair reconcile queue', () => {
    const migration = read('supabase/migrations/0112_woovi_billing.sql')
    const checkout = read('supabase/functions/woovi-checkout/index.ts')
    expect(migration).toContain('create or replace function public.claim_woovi_checkout_attempt')
    expect(migration).toContain('on conflict do nothing;')
    expect(migration).toContain('billing_attempts_woovi_open_recurring_idx')
    expect(checkout).toContain("admin.rpc('claim_woovi_checkout_attempt'")
    expect(checkout).toContain('payload = await wooviCreateOrResumeSubscription')
    expect(checkout.indexOf("admin.rpc('claim_woovi_checkout_attempt'"))
      .toBeLessThan(checkout.indexOf('payload = await wooviCreateOrResumeSubscription'))
    expect(migration).toContain('order by target.next_reconcile_at nulls first, target.last_reconciled_at nulls first')
    expect(migration).toContain('for update skip locked')
  })

  it('reconciles expired recurring members and persists retryable worker failures', () => {
    const migration = read('supabase/migrations/0112_woovi_billing.sql')
    const worker = read('supabase/functions/woovi-reconcile/index.ts')
    const claimStart = migration.indexOf('create or replace function public.claim_woovi_reconcile_targets')
    const claim = migration.slice(claimStart, migration.indexOf('create or replace function public.finish_woovi_reconcile_target'))
    expect(claim).not.toMatch(/paid_until\s*>|public\.is_member/)
    expect(claim).toContain('where profile.woovi_subscription_id is not null')
    expect(worker).toContain('isWooviCronAuthorizedRequest(req)')
    expect(worker).toContain("event: 'PIX_AUTOMATIC_COBR_COMPLETED'")
    expect(worker).toContain('processWooviPayment(db')
    expect(worker).toContain("await finish(target, 'error', { error: message })")
    expect(migration).toContain("last_error = case when p_state = 'error'")
  })

  it('releases a canceled mandate before the retryable installments lookup', () => {
    const worker = read('supabase/functions/woovi-reconcile/index.ts')
    const terminal = worker.indexOf('if (subscriptionTerminal)')
    const closeStarted = worker.indexOf(".eq('checkout_id', target.correlation_id).eq('status', 'started')", terminal)
    const installments = worker.indexOf('`/api/v1/subscriptions/${encodeURIComponent(subscriptionId)}/installments`', terminal)
    const terminalFinish = worker.indexOf("finish(target, subscriptionTerminal ? 'canceled' : 'active'", installments)
    expect(closeStarted).toBeGreaterThan(terminal)
    expect(closeStarted).toBeLessThan(installments)
    expect(terminalFinish).toBeGreaterThan(installments)
  })

  it('binds polling to the JWT user and never trusts a client paid flag', () => {
    const status = read('supabase/functions/woovi-status/index.ts')
    expect(status).toContain("`attempt:${user.id}:${attemptId}`")
    expect(status).toContain(".eq('user_id', user.id)")
    expect(status).toContain('processWooviPayment')
    expect(status).not.toMatch(/input\.paid|body\.paid/)
  })

  it('keeps raw bodies for signature verification without logging PII or QR secrets', () => {
    const webhook = read('supabase/functions/_shared/wooviWebhook.ts')
    expect(webhook.indexOf('req.arrayBuffer()')).toBeLessThan(webhook.indexOf('JSON.parse'))
    expect(webhook).toContain('verifyWooviWebhook)(rawBody')
    expect(webhook).not.toMatch(/JSON\.stringify\(payload|console\.(?:log|warn|error)\([^\n]*(?:rawBody|payload)/)
  })
})
