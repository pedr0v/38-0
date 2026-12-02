// Asaas and Woovi as the double-charge tests see them: the shared Asaas invoice fake (subscriptions,
// their invoices, removal) plus the hosted checkout (opened, cancelled, paid), the removal of one
// charge and the Woovi Pix Automático mandate (opened, read, cancelled). Shared by
// tests/double-charge-rails.test.ts and tests/deno/doubleChargeBillingDb.ts, so it uses nothing
// but web globals.
import { fakeAsaasInvoices, type FakeAsaasRow } from './asaas-invoice-fake.ts'

export function doubleChargeProviders(onCall: (call: string) => void = () => {}) {
  const asaas = fakeAsaasInvoices()
  /** `METHOD /path` of every provider call, in order. */
  const calls: string[] = []
  /**
   * `removalIgnored`: Asaas answers that it removed a subscription and keeps it. `pauseRefused`: a 500
   * on every subscription update. `checkoutCancelDown`: a 500 on every checkout cancel.
   * `mandateCancelRefused`: Woovi answers 500 to every mandate cancel. `mandateReadDown`: and to every mandate read.
   */
  const quirks: {
    removalIgnored?: boolean; pauseRefused?: boolean; checkoutCancelDown?: boolean
    mandateCancelRefused?: boolean; mandateReadDown?: boolean
  } = {}
  /** The Woovi Pix mandates by ID, as Woovi answers their status. One never set here is `ACTIVE`. */
  const mandates = new Map<string, string>()
  /** The mandates opened here through woovi-checkout, by the correlation ID of their checkout. */
  const mandateOf = new Map<string, Record<string, unknown>>()
  /** Every hosted checkout opened here, by ID: `ACTIVE` until it is cancelled, paid or expires. */
  const checkouts = new Map<string, 'ACTIVE' | 'CANCELED' | 'PAID' | 'EXPIRED'>()
  let held: Promise<void> | null = null
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const url = new URL(request.url)
    const call = `${request.method} ${url.pathname}`
    calls.push(call)
    onCall(call)
    const atAsaas = url.origin === 'https://api.asaas.com'
    const subscription = url.pathname.match(/^\/v3\/subscriptions\/([^/]+)$/)
    if (atAsaas && subscription && request.method === 'DELETE' && quirks.removalIgnored) {
      return reply({ deleted: true, id: decodeURIComponent(subscription[1]) })
    }
    if (atAsaas && subscription && request.method === 'PUT' && quirks.pauseRefused) {
      return reply({ errors: [{ code: 'internal_error' }] }, 500)
    }
    const payment = url.pathname.match(/^\/v3\/payments\/([^/]+)$/)
    if (atAsaas && payment && request.method === 'DELETE') {
      const invoice = asaas.payments.get(decodeURIComponent(payment[1]))
      if (!invoice) return reply({ errors: [{ code: 'not_found' }] }, 404)
      invoice.deleted = true
      return reply({ deleted: true, id: invoice.id })
    }
    if (atAsaas && url.pathname === '/v3/checkouts' && request.method === 'POST') {
      const wait = held
      held = null
      if (wait) await wait
      const id = `chk_${checkouts.size + 1}`
      checkouts.set(id, 'ACTIVE')
      return reply({ id, link: `https://www.asaas.com/checkoutSession/show?id=${id}` })
    }
    const cancel = url.pathname.match(/^\/v3\/checkouts\/([^/]+)\/cancel$/)
    if (atAsaas && cancel && request.method === 'POST') {
      const id = decodeURIComponent(cancel[1])
      if (quirks.checkoutCancelDown) return reply({ errors: [{ code: 'internal_error' }] }, 500)
      if (!checkouts.has(id)) return reply({ errors: [{ code: 'not_found' }] }, 404)
      // Asaas refuses to cancel a checkout that was paid, was cancelled or ran out.
      if (checkouts.get(id) !== 'ACTIVE') return reply({ errors: [{ code: 'invalid_action' }] }, 400)
      checkouts.set(id, 'CANCELED')
      return reply({ id, status: 'CANCELED' })
    }
    if (atAsaas && url.pathname === '/v3/payments' && url.searchParams.has('checkoutSession') && request.method === 'GET') {
      const id = url.searchParams.get('checkoutSession')
      return reply({ data: [...asaas.payments.values()].filter((row) => row.checkoutSession === id), hasMore: false })
    }
    const atWoovi = url.origin === 'https://api.woovi.com'
    const mandateCancel = url.pathname.match(/^\/api\/v1\/subscriptions\/([^/]+)\/cancel$/)
    if (atWoovi && mandateCancel && request.method === 'PUT') {
      if (quirks.mandateCancelRefused) return reply({ error: 'Erro interno' }, 500)
      mandates.set(decodeURIComponent(mandateCancel[1]), 'CANCELED')
      return reply({ subscription: { status: 'CANCELED' } })
    }
    const mandate = url.pathname.match(/^\/api\/v1\/subscriptions\/([^/]+)$/)
    if (atWoovi && mandate && request.method === 'GET') {
      if (quirks.mandateReadDown) return reply({ error: 'Erro interno' }, 500)
      const id = decodeURIComponent(mandate[1])
      // woovi-checkout asks for the mandate of its correlation ID (`<user>:<attempt>`) first, and
      // opens one when Woovi has none. Any other ID is a mandate's own.
      const opened = mandateOf.get(id)
      if (opened) return reply({ subscription: opened })
      if (id.includes(':')) return reply({ error: 'Assinatura não encontrada' }, 400)
      return reply({ subscription: { globalID: id, status: mandates.get(id) ?? 'ACTIVE' } })
    }
    if (atWoovi && url.pathname === '/api/v1/subscriptions' && request.method === 'POST') {
      const body = await request.json() as Record<string, unknown>
      const globalID = `mandate_${mandateOf.size + 1}`
      const opened = {
        globalID, correlationID: body.correlationID, value: body.value, status: 'CREATED',
        customer: { globalID: 'woovi_cus_test' }, pixRecurring: { emv: `emv-of-${globalID}` },
      }
      mandateOf.set(String(body.correlationID), opened)
      mandates.set(globalID, 'ACTIVE')
      return reply({ subscription: opened })
    }
    // A one-off Pix charge, as woovi-checkout opens it.
    if (atWoovi && url.pathname === '/api/v1/charge' && request.method === 'POST') {
      const body = await request.json() as Record<string, unknown>
      return reply({ charge: { globalID: 'charge_pix_1', correlationID: body.correlationID, value: body.value, status: 'ACTIVE', brCode: 'brcode-of-charge_pix_1' } })
    }
    const answered = await asaas.handle(request)
    // A subscription Asaas does not know.
    if (!answered && atAsaas && subscription) return reply({ errors: [{ code: 'not_found' }] }, 404)
    return answered ?? reply({ error: 'unexpected call' }, 599)
  }) as typeof fetch

  /** A card subscription as Asaas holds it, with its invoices by status (`{ pay_1: 'RECEIVED', pay_2: 'PENDING' }`). */
  function subscription(id: string, invoices: Record<string, string> = {}, fields: FakeAsaasRow = {}) {
    asaas.subscriptions.set(id, {
      id, customer: 'cus_test', billingType: 'CREDIT_CARD', value: 10, cycle: 'MONTHLY',
      nextDueDate: '2026-12-05', status: 'ACTIVE', deleted: false, ...fields,
    })
    for (const [paymentId, status] of Object.entries(invoices)) {
      asaas.payments.set(paymentId, {
        id: paymentId, subscription: id, customer: 'cus_test', billingType: 'CREDIT_CARD', value: 10,
        status, dueDate: '2026-11-05', deleted: false,
      })
    }
  }
  /** The buyer pays a hosted checkout by card: Asaas creates its subscription and the first charge. */
  function payCheckout(id: string, subscriptionId: string, paymentId: string, value = 10): FakeAsaasRow {
    checkouts.set(id, 'PAID')
    subscription(subscriptionId, { [paymentId]: 'CONFIRMED' }, { value })
    const today = new Date().toISOString().slice(0, 10)
    const payment = { ...asaas.payments.get(paymentId)!, value, checkoutSession: id, dueDate: today, confirmedDate: today }
    asaas.payments.set(paymentId, payment)
    return { ...payment }
  }
  /** The next checkout Asaas is asked to open answers only once the returned function is called. */
  function holdNextCheckout(): () => void {
    let release = () => {}
    held = new Promise<void>((resolve) => { release = resolve })
    return release
  }
  return { asaas, calls, quirks, checkouts, mandates, fetchImpl, subscription, payCheckout, holdNextCheckout }
}
