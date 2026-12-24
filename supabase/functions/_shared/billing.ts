const OWNED_HOSTS = new Set([
  '38zero.com.br',
  'www.38zero.com.br',
  '38nil.fun',
  'www.38nil.fun',
  '8nil.fun',
  'www.8nil.fun',
  '38nil-test.pages.dev',
])

export interface BillingDbError {
  code?: string
  message?: string
}

export interface BillingDbResult<T = unknown> {
  data?: T | null
  error?: BillingDbError | null
}

export interface BillingDbSelect extends PromiseLike<BillingDbResult<Record<string, unknown>[]>> {
  eq: (column: string, value: unknown) => BillingDbSelect
  in: (column: string, values: readonly unknown[]) => BillingDbSelect
  lte: (column: string, value: unknown) => BillingDbSelect
  order: (column: string, options?: Record<string, unknown>) => BillingDbSelect
  limit: (count: number) => BillingDbSelect
  maybeSingle: () => PromiseLike<BillingDbResult<Record<string, unknown>>>
}

export interface BillingDbMutation extends PromiseLike<BillingDbResult> {
  eq: (column: string, value: unknown) => BillingDbMutation
  in: (column: string, values: readonly unknown[]) => BillingDbMutation
  is: (column: string, value: null) => BillingDbMutation
  lt: (column: string, value: unknown) => BillingDbMutation
  /** The rows the write changed (PostgREST `return=representation`). */
  select: (columns?: string) => PromiseLike<BillingDbResult<Record<string, unknown>[]>>
}

export interface BillingDbTable {
  select: (columns?: string) => BillingDbSelect
  insert: (
    row: Record<string, unknown> | Record<string, unknown>[],
    options?: Record<string, unknown>,
  ) => PromiseLike<BillingDbResult>
  upsert: (
    row: Record<string, unknown> | Record<string, unknown>[],
    options?: Record<string, unknown>,
  ) => PromiseLike<BillingDbResult>
  update: (row: Record<string, unknown>) => BillingDbMutation
}

export interface BillingDbClient {
  from: (table: string) => BillingDbTable
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<BillingDbResult>
}

export type BillingGrantRpcClient = Pick<BillingDbClient, 'rpc'>

export function asBillingDbClient(client: unknown): BillingDbClient {
  return client as BillingDbClient
}

function isOwnedPagesHost(hostname: string): boolean {
  return hostname.endsWith('.38nil.pages.dev') || hostname.endsWith('.38nil-test.pages.dev')
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1'
}

export function safeCheckoutOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const url = new URL(raw)
    const hostname = url.hostname.toLowerCase()
    if (isLocalHost(hostname)) {
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null
    }
    if (url.protocol !== 'https:') return null
    return OWNED_HOSTS.has(hostname) || isOwnedPagesHost(hostname) ? url.origin : null
  } catch {
    return null
  }
}

export interface ExpectedStripePrice {
  id: string
  currency: 'brl' | 'usd'
  unitAmount: number
  /** The billing cycle. Monthly unless the plan says otherwise (the yearly USD offers, 0188). */
  interval?: 'month' | 'year'
}

export interface StripePriceLike {
  id?: string
  active?: boolean
  currency?: string | null
  unit_amount?: number | null
  recurring?: { interval?: string | null } | null
}

const STRIPE_PRICE_BRL = 'price_1TkqYi7fuZAQBdw82HyBU9KU'
const STRIPE_PRICE_USD = 'price_1TmjB87fuZAQBdw8BtAbiRTJ'

/** Country is a pricing hint, not proof of residence. Prices remain server-controlled. */
export function brazilCheckoutMarket(origin: string, country?: unknown): boolean {
  if (country !== undefined) {
    if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country) || country === 'XX') {
      throw new Error('invalid-billing-country')
    }
    return country === 'BR'
  }
  // Keep deployed clients working while the geographic frontend rolls out.
  return /(^|\.)38zero\.com\.br$/.test(new URL(origin).hostname.toLowerCase())
}

export function expectedStripePriceForOrigin(origin: string, country?: unknown): ExpectedStripePrice {
  return brazilCheckoutMarket(origin, country)
    ? { id: STRIPE_PRICE_BRL, currency: 'brl', unitAmount: 1000 }
    : { id: STRIPE_PRICE_USD, currency: 'usd', unitAmount: 500 }
}

/** Patrono by card, in centavos and cents. The member price uses R$10 / US$5. */
export const STRIPE_PATRON_UNIT_AMOUNTS = { brl: 3000, usd: 1500 } as const

/**
 * Patrono by card splits by currency exactly like the member price. The ids are secrets so the
 * operator can change a Stripe price without a deploy; the currency and amount stay pinned here.
 */
export function expectedStripePatronPrice(
  origin: string,
  priceIds: { brl?: string; usd?: string },
  country?: unknown,
): ExpectedStripePrice | null {
  const brazil = brazilCheckoutMarket(origin, country)
  const id = (brazil ? priceIds.brl : priceIds.usd)?.trim()
  if (!id) return null
  return brazil
    ? { id, currency: 'brl', unitAmount: STRIPE_PATRON_UNIT_AMOUNTS.brl }
    : { id, currency: 'usd', unitAmount: STRIPE_PATRON_UNIT_AMOUNTS.usd }
}

export function isExpectedStripePrice(price: StripePriceLike, expected: ExpectedStripePrice): boolean {
  return price.id === expected.id
    && price.active === true
    && price.currency?.toLowerCase() === expected.currency
    && price.unit_amount === expected.unitAmount
    && price.recurring?.interval === (expected.interval ?? 'month')
}

export function abacatepayGrantKey(input: {
  event: string
  checkoutId?: string
  paymentId?: string
  subscriptionId?: string
  eventId?: string
  updatedAt?: string
}): string | null {
  if (input.event === 'subscription.renewed') {
    if (input.paymentId) return `payment:${input.paymentId}`
    if (input.eventId) return `event:${input.eventId}`
    return input.subscriptionId && input.updatedAt
      ? `subscription:${input.subscriptionId}:${input.updatedAt}`
      : null
  }
  if (input.checkoutId) return `checkout:${input.checkoutId}`
  if (input.paymentId) return `payment:${input.paymentId}`
  return input.subscriptionId ? `subscription:${input.subscriptionId}` : null
}

// Last-resort grant key for provider events that carry none of the stable ids abacatepayGrantKey
// wants (seen on `subscription.renewed` payloads without paymentId/eventId/updatedAt). Money rule:
// a paid renewal must be credited, so failing the webhook is not an option — and the key must be
// DETERMINISTIC (never random) because pg_net and the provider redeliver the same event and the
// (provider, grant_key) unique constraint is what makes those redeliveries idempotent. The key is
// a SHA-256 digest of a canonical tuple of every stable field the event does carry.
export async function abacatepayFallbackGrantKey(input: {
  event: string
  checkoutId?: string
  paymentId?: string
  subscriptionId?: string
  customerId?: string
  externalId?: string
  amount?: number
  paidAt?: string
  nextBilling?: string
}): Promise<string> {
  const canonical = JSON.stringify([
    'abacatepay',
    input.event,
    input.checkoutId ?? null,
    input.paymentId ?? null,
    input.subscriptionId ?? null,
    input.customerId ?? null,
    input.externalId ?? null,
    typeof input.amount === 'number' && Number.isFinite(input.amount) ? input.amount : null,
    input.paidAt ?? null,
    input.nextBilling ?? null,
  ])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))
  const hex = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `digest:${hex}`
}
