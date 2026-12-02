// Stripe as the rail tests see it: the subscriptions of a customer, listed, marked and cancelled
// through the REST calls `_shared/stripeMemberRail.ts` makes. It uses nothing but web globals, so a
// Deno suite can share it with Vitest. `handle` answers a call to api.stripe.com and returns
// undefined for any other host, so it chains in front of another provider fake.

export interface FakeStripeSubscription {
  id: string
  customer: string
  status: string
  /** Epoch seconds, as Stripe sends it. */
  current_period_end: number
  cancel_at_period_end: boolean
  metadata: Record<string, string>
  /** The invoice of the running period. The list answers its id, or the object when asked to expand it. */
  latest_invoice: { id: string; status: 'draft' | 'open' | 'paid' | 'uncollectible' | 'void' } | null
}

/** What a refused call answers. The message quotes an e-mail on purpose: no test may find it stored. */
export const STRIPE_REFUSAL = {
  error: { type: 'api_error', code: 'lock_timeout', message: 'Could not update the subscription of member@example.invalid (cus_secret)' },
}

export function fakeStripe(key = 'stripe-test-key') {
  const subscriptions = new Map<string, FakeStripeSubscription>()
  /** `METHOD /path` of every call, in order. */
  const calls: string[] = []
  /**
   * `list`, `mark`, `cancel`: Stripe answers 500 to that call (`mark` and `cancel` take `true` for
   * every subscription or the id of one). `down`: the request never gets an answer.
   * `customerFilter`: the list ignores the customer asked for and answers every subscription.
   */
  const refuse: { list?: boolean; mark?: boolean | string; cancel?: boolean | string; down?: boolean; customerFilter?: boolean } = {}
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const refused = (rule: boolean | string | undefined, id: string) => rule === true || rule === id

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url)
    if (url.origin !== 'https://api.stripe.com') return undefined
    calls.push(`${request.method} ${url.pathname}`)
    if (refuse.down) throw new DOMException('The operation timed out.', 'TimeoutError')
    if (request.headers.get('Authorization') !== `Bearer ${key}`) return reply({ error: { type: 'invalid_request_error', code: 'api_key_invalid' } }, 401)
    if (request.headers.get('Stripe-Version') !== '2024-06-20') return reply({ error: { type: 'invalid_request_error', code: 'version_missing' } }, 400)
    if (url.pathname === '/v1/subscriptions' && request.method === 'GET') {
      if (refuse.list) return reply(STRIPE_REFUSAL, 500)
      // `status=all` is what makes Stripe list the cancelled ones too.
      const all = url.searchParams.get('status') === 'all'
      const invoices = url.searchParams.getAll('expand[]').includes('data.latest_invoice')
      const data = [...subscriptions.values()]
        .filter((sub) => (refuse.customerFilter || sub.customer === url.searchParams.get('customer')) && (all || sub.status !== 'canceled'))
        .map((sub) => ({
          ...sub, object: 'subscription', metadata: { ...sub.metadata },
          latest_invoice: sub.latest_invoice && (invoices ? { ...sub.latest_invoice, object: 'invoice' } : sub.latest_invoice.id),
        }))
      return reply({ object: 'list', data, has_more: false })
    }
    const one = url.pathname.match(/^\/v1\/subscriptions\/([^/]+)$/)
    const sub = one ? subscriptions.get(decodeURIComponent(one[1])) : undefined
    if (one && !sub) return reply({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, 404)
    if (sub && request.method === 'POST') {
      if (refused(refuse.mark, sub.id)) return reply(STRIPE_REFUSAL, 500)
      for (const [name, value] of new URLSearchParams(await request.text())) {
        const field = name.match(/^metadata\[(.+)\]$/)
        if (!field) return reply({ error: { type: 'invalid_request_error', code: 'parameter_unknown' } }, 400)
        sub.metadata[field[1]] = value
      }
      return reply({ ...sub })
    }
    if (sub && request.method === 'DELETE') {
      if (refused(refuse.cancel, sub.id)) return reply(STRIPE_REFUSAL, 500)
      // Cancelled at once: the period it was charged for stays on the object.
      sub.status = 'canceled'
      return reply({ ...sub })
    }
    return reply({ error: { type: 'invalid_request_error', code: 'unexpected_call' } }, 599)
  }

  /** A subscription as Stripe holds it: active, of `customer`, paid until `periodEnd` (epoch ms). */
  function subscription(id: string, customer: string, periodEnd: number, fields: Partial<FakeStripeSubscription> = {}): FakeStripeSubscription {
    const sub: FakeStripeSubscription = {
      id, customer, status: 'active', current_period_end: Math.round(periodEnd / 1000), cancel_at_period_end: false,
      latest_invoice: { id: `in_${id}`, status: 'paid' },
      ...fields, metadata: { ...fields.metadata },
    }
    subscriptions.set(id, sub)
    return sub
  }

  return { subscriptions, calls, refuse, handle, subscription, key }
}
