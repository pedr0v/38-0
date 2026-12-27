// Asaas as the promo invoice path sees it (supabase/functions/_shared/asaasPromoInvoice.ts):
// customers, subscriptions created without card data, their invoices and the rule production
// answered on 17/11/2026, that the price of a card subscription cannot change once one of its
// invoices is paid. Shared by the Vitest suite and the Deno suite that runs against the db:verify
// database, so it uses nothing but web globals.
//
// What is modelled comes from the Asaas documentation (POST /v3/customers, POST and PUT
// /v3/subscriptions, GET /v3/payments, PUT /v3/payments/{id}, DELETE /v3/subscriptions/{id}, and
// the FAQ de Assinaturas: each charge of a subscription is generated 40 days before it is due, so
// a monthly subscription due today is born with the charge of next month too); what Asaas really
// does on the production account is only known from the first real sale.

export type FakeAsaasRow = Record<string, unknown>

/** The answer production gave to a price change after the first invoice was paid. */
export const PAID_INVOICE_REFUSAL = {
  code: 'invalid_value',
  description: 'Não é possível alterar o valor de assinaturas via cartão de crédito que já possuam faturas pagas',
}

const PAID = new Set(['CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'])
const DAY_MS = 24 * 60 * 60_000

/** The due dates of a subscription, `count` cycles after its first one (`YYYY-MM-DD`). */
function cycleDate(firstDue: string, cycle: unknown, count: number): string {
  const [year, month, day] = firstDue.split('-').map(Number)
  const months = cycle === 'YEARLY' ? 12 * count : count
  // The last day of a shorter month stands for a day it does not have (31 Jan -> 28 Feb).
  const lastDay = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10)
}

export function fakeAsaasInvoices() {
  /** `METHOD /v3/path` of every call this fake answered, in order. */
  const calls: string[] = []
  /** The JSON bodies sent, by call. */
  const sent: { call: string; body: FakeAsaasRow }[] = []
  const customers = new Map<string, FakeAsaasRow>()
  const subscriptions = new Map<string, FakeAsaasRow>()
  const payments = new Map<string, FakeAsaasRow>()
  /**
   * Calls Asaas answers with an error. `priceChange`: a new price on a subscription, with the
   * answer production gave for a paid invoice or, when one is given, with that answer instead.
   * `invoiceChange`: the value of an invoice by itself.
   */
  const refuse: {
    customer?: boolean; callback?: boolean; subscription?: boolean; priceChange?: boolean | { code: string; description: string }
    invoiceChange?: boolean; remove?: boolean
  } = {}
  /** Calls Asaas accepts while doing something else than asked. */
  const quirks: {
    priceChangeIgnored?: boolean
    priceChangeReachesInvoice?: boolean
    /** The invoice due on the first day is not generated (the ones after it still are). */
    noFirstInvoice?: boolean
    /** An invoice after the first exists from the start and shows in the list only from its second read on. */
    laterInvoiceListedLate?: boolean
    /** The value of an invoice is accepted and stays as it was. */
    invoiceChangeIgnored?: boolean
    /** The first invoice is due this many days after the date the subscription was created with. */
    firstDueShiftDays?: number
    /**
     * An invoice after the first shows as paid, with this status. `created`: it is born that way,
     * so the subscription has a paid invoice before its price changes. `priceChanged`: it is paid
     * while the price changes, so the change is accepted (no invoice was paid yet) and every list
     * after it shows that invoice paid, at the value given or else at the one it had.
     */
    laterInvoicePaid?: { status: string; when: 'created' | 'priceChanged'; value?: number }
    /** A paid invoice no longer stops a price change (what enabling it on the account would do). */
    priceChangeAfterPayment?: boolean
    /** A new `nextDueDate` is accepted and the subscription keeps the date it had. */
    dueDateIgnored?: boolean
  } = {}
  /** How long before its due date Asaas generates a charge of a subscription (account setting). */
  const settings = { generationDays: 40 }
  const listReads = new Map<string, number>()
  /** The first due date of each subscription and how many of its cycles have a charge by now. */
  const schedule = new Map<string, { firstDue: string; cycles: number }>()
  let serial = 0

  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const refusal = (code: string, description: string, status = 400) => reply({ errors: [{ code, description }] }, status)
  const invoicesOf = (subscriptionId: string) =>
    [...payments.values()].filter((payment) => payment.subscription === subscriptionId && payment.deleted !== true)
  // A subscription created here, or an ID shaped like one of them that Asaas does not know.
  const mine = (subscriptionId: string) => subscriptions.has(subscriptionId) || subscriptionId.startsWith('sub_fake_')

  /** Answers a call to the customer, subscription and invoice endpoints; null for any other call. */
  async function handle(input: RequestInfo | URL, init?: RequestInit): Promise<Response | null> {
    const request = input instanceof Request ? input : new Request(input, init)
    const target = new URL(request.url)
    if (target.origin !== 'https://api.asaas.com') return null
    const path = target.pathname
    const subscription = path.match(/^\/v3\/subscriptions\/([^/]+)$/)
    const payment = path.match(/^\/v3\/payments\/([^/]+)$/)
    const listed = path === '/v3/payments' && target.searchParams.has('subscription')
    const known = (request.method === 'POST' && (path === '/v3/customers' || path === '/v3/subscriptions'))
      || (subscription && mine(decodeURIComponent(subscription[1])))
      || (payment && (request.method === 'GET' || request.method === 'PUT') && payments.has(decodeURIComponent(payment[1])))
      || (listed && mine(target.searchParams.get('subscription') ?? ''))
    if (!known) return null
    const call = `${request.method} ${path}`
    calls.push(call)
    const body = request.method === 'POST' || request.method === 'PUT'
      ? await request.clone().json().catch(() => ({})) as FakeAsaasRow
      : {}
    if (request.method === 'POST' || request.method === 'PUT') sent.push({ call, body })

    if (path === '/v3/customers') {
      if (refuse.customer || typeof body.name !== 'string' || typeof body.cpfCnpj !== 'string') {
        return refusal('invalid_cpfCnpj', 'O CPF/CNPJ informado é inválido.')
      }
      const id = `cus_fake_${serial += 1}`
      customers.set(id, { id, ...body })
      return reply({ object: 'customer', id, ...body })
    }

    if (path === '/v3/subscriptions') {
      if (refuse.subscription) return refusal('invalid_action', 'Não foi possível criar a assinatura.')
      if (body.callback && refuse.callback) {
        return refusal('invalid_object', 'O domínio informado em callback.successUrl não é o cadastrado na sua conta.')
      }
      const id = `sub_fake_${serial += 1}`
      subscriptions.set(id, {
        id, customer: body.customer, billingType: body.billingType, value: body.value, cycle: body.cycle,
        nextDueDate: body.nextDueDate, description: body.description, externalReference: body.externalReference,
        status: 'ACTIVE', deleted: false,
      })
      // Every charge due within the generation window exists from the start, at the value the
      // subscription is created with.
      const firstDue = String(body.nextDueDate)
      const horizon = new Date(Date.now() + settings.generationDays * DAY_MS).toISOString().slice(0, 10)
      const cycles = { firstDue, cycles: 0 }
      schedule.set(id, cycles)
      for (let cycle = 0, dueDate = firstDue; dueDate <= horizon; cycle += 1, dueDate = cycleDate(firstDue, body.cycle, cycle)) {
        cycles.cycles = cycle + 1
        if (cycle === 0 && quirks.noFirstInvoice) continue
        const paymentId = `pay_fake_${serial += 1}`
        const shifted = cycle === 0 && quirks.firstDueShiftDays
          ? new Date(Date.parse(`${dueDate}T00:00:00Z`) + quirks.firstDueShiftDays * DAY_MS).toISOString().slice(0, 10)
          : dueDate
        payments.set(paymentId, {
          id: paymentId, subscription: id, customer: body.customer, billingType: 'CREDIT_CARD', value: body.value,
          status: cycle > 0 && quirks.laterInvoicePaid?.when === 'created' ? quirks.laterInvoicePaid.status : 'PENDING',
          dueDate: shifted, description: body.description,
          externalReference: body.externalReference, invoiceUrl: `https://www.asaas.com/i/${paymentId}`, deleted: false,
        })
      }
      return reply({ object: 'subscription', ...subscriptions.get(id) })
    }

    if (subscription) {
      const id = decodeURIComponent(subscription[1])
      const current = subscriptions.get(id)
      if (!current) return refusal('not_found', 'Assinatura não encontrada.', 404)
      if (request.method === 'DELETE') {
        if (refuse.remove) return refusal('internal_error', 'Erro interno.', 500)
        if (current.deleted === true) return refusal('not_found', 'Assinatura não encontrada.', 404)
        current.deleted = true
        // Asaas removes the invoices nobody paid with the subscription; a paid one stays.
        for (const invoice of invoicesOf(id)) {
          if (invoice.status === 'PENDING' || invoice.status === 'OVERDUE') invoice.deleted = true
        }
        return reply({ deleted: true, id })
      }
      if (current.deleted === true) return refusal('not_found', 'Assinatura não encontrada.', 404)
      if (request.method === 'PUT') {
        const priced = typeof body.value === 'number' && body.value !== current.value
        const paid = !quirks.priceChangeAfterPayment && invoicesOf(id).some((invoice) => PAID.has(String(invoice.status)))
        if (priced && (refuse.priceChange || paid)) {
          const answer = typeof refuse.priceChange === 'object' ? refuse.priceChange : PAID_INVOICE_REFUSAL
          return refusal(answer.code, answer.description)
        }
        if (priced && !quirks.priceChangeIgnored) {
          current.value = body.value
          if (typeof body.description === 'string') current.description = body.description
          if (body.updatePendingPayments === true || quirks.priceChangeReachesInvoice) {
            for (const invoice of invoicesOf(id)) if (invoice.status === 'PENDING') invoice.value = body.value
          }
          if (quirks.laterInvoicePaid?.when === 'priceChanged') {
            const { status, value } = quirks.laterInvoicePaid
            for (const invoice of invoicesOf(id)) {
              if (String(invoice.dueDate) > String(schedule.get(id)?.firstDue)) Object.assign(invoice, { status, ...(value === undefined ? {} : { value }) })
            }
          }
        }
        if (typeof body.status === 'string') current.status = body.status
        if (typeof body.nextDueDate === 'string' && !quirks.dueDateIgnored) current.nextDueDate = body.nextDueDate
      }
      return reply({ object: 'subscription', ...current })
    }

    if (payment) {
      const invoice = payments.get(decodeURIComponent(payment[1]))!
      if (request.method === 'PUT') {
        if (invoice.deleted === true) return refusal('not_found', 'Cobrança não encontrada.', 404)
        // Only a charge that waits for payment or is overdue can change.
        if (refuse.invoiceChange || (invoice.status !== 'PENDING' && invoice.status !== 'OVERDUE')) {
          return refusal('invalid_action', 'Não é possível alterar esta cobrança.')
        }
        // The three fields the reference marks as required on every update.
        if (typeof body.billingType !== 'string' || typeof body.value !== 'number' || typeof body.dueDate !== 'string') {
          return refusal('invalid_object', 'Informe a forma de pagamento, o valor e o vencimento.')
        }
        if (!quirks.invoiceChangeIgnored) {
          Object.assign(invoice, { value: body.value, dueDate: body.dueDate, billingType: body.billingType })
          if (typeof body.description === 'string') invoice.description = body.description
        }
      }
      return reply({ object: 'payment', ...invoice })
    }

    const id = target.searchParams.get('subscription') ?? ''
    const status = target.searchParams.get('status')
    const reads = (listReads.get(id) ?? 0) + 1
    listReads.set(id, reads)
    const firstDue = String(schedule.get(id)?.firstDue ?? '')
    const visible = invoicesOf(id)
      .filter((invoice) => !(quirks.laterInvoiceListedLate && reads === 1 && String(invoice.dueDate) > firstDue))
      .filter((invoice) => !status || invoice.status === status)
    return reply({ data: visible, hasMore: false })
  }

  /** The buyer pays an invoice by card: what Asaas then sends in `payment` of its webhook. */
  function pay(paymentId: string, status = 'CONFIRMED'): FakeAsaasRow {
    const invoice = payments.get(paymentId)
    if (!invoice || invoice.deleted === true) throw new Error(`no payable invoice ${paymentId}`)
    const today = new Date().toISOString().slice(0, 10)
    Object.assign(invoice, { status, confirmedDate: today })
    return { ...invoice }
  }

  /**
   * Time passed. Asaas generates the charges that are due within the generation window by now,
   * each at the value its subscription holds, and `nextDueDate` moves to the first charge it has
   * yet to generate. (At creation the fake leaves `nextDueDate` on the first due date.) A paused or
   * removed subscription generates nothing. Answers the charges it created.
   */
  function generate(): FakeAsaasRow[] {
    const created: FakeAsaasRow[] = []
    const horizon = new Date(Date.now() + settings.generationDays * DAY_MS).toISOString().slice(0, 10)
    for (const [id, subscription] of subscriptions) {
      const cycles = schedule.get(id)
      if (!cycles || subscription.deleted === true || subscription.status !== 'ACTIVE') continue
      for (let dueDate = cycleDate(cycles.firstDue, subscription.cycle, cycles.cycles); dueDate <= horizon;
        dueDate = cycleDate(cycles.firstDue, subscription.cycle, cycles.cycles)) {
        cycles.cycles += 1
        const paymentId = `pay_fake_${serial += 1}`
        const invoice = {
          id: paymentId, subscription: id, customer: subscription.customer, billingType: 'CREDIT_CARD', value: subscription.value,
          status: 'PENDING', dueDate, description: subscription.description, externalReference: subscription.externalReference,
          invoiceUrl: `https://www.asaas.com/i/${paymentId}`, deleted: false,
        }
        payments.set(paymentId, invoice)
        created.push(invoice)
      }
      subscription.nextDueDate = cycleDate(cycles.firstDue, subscription.cycle, cycles.cycles)
    }
    return created
  }

  return { calls, sent, customers, subscriptions, payments, refuse, quirks, settings, handle, pay, generate }
}
