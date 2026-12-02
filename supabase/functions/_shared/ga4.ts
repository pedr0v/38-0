// Server-side GA4 `purchase` (Measurement Protocol), sent once per paid web membership grant.
//
// Fail-open for the grant: nothing here can delay, fail or change a grant or a webhook reply.
// - Without the GA4_MP_MEASUREMENT_ID / GA4_MP_API_SECRET secrets every call is a no-op (no read).
// - The opt-out read and the HTTP call both have a short timeout, never throw, and run through
//   EdgeRuntime.waitUntil, so a caller fires and forgets `sendGa4Purchase` after the grant.
//
// The player's opt-out is fail-closed, like the PostHog server events: the purchase goes out only
// when the account's profiles.analytics_opt_out (migration 0172) was read and is exactly false
// (`analyticsConsent` in posthog.ts). An error, a timeout or a missing row sends nothing. The raw
// send is not exported, so no caller can skip the check.
//
// No raw id leaves: client_id is a hash of the account id and transaction_id is a hash of the
// provider payment id (`ga4TransactionId`).

import { analyticsConsent, ANALYTICS_CONSENT_TIMEOUT_MS, type AnalyticsConsentDb, runInBackground, sha256Hex } from './posthog.ts'

const GA4_ENDPOINT = 'https://www.google-analytics.com/mp/collect'
export const GA4_TIMEOUT_MS = 1500
/** Hex characters kept from the SHA-256 of the payment id (128 bits). */
export const GA4_TRANSACTION_ID_LENGTH = 32

export interface Ga4PurchaseArgs {
  userId: string
  provider: string
  method: string
  cycle: string
  value: number
  currency: string
  /** Provider payment id (cs_..., pay_..., a Woovi charge). Only its hash leaves: see `ga4TransactionId`. */
  transactionId: string
}

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function hash32(input: string, seed: number): number {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash || 1
}

function clientIdForUser(userId: string): string {
  return `${hash32(userId, 0x811c9dc5)}.${hash32(userId, 0x9e3779b9)}`
}

/**
 * transaction_id of the GA4 purchase: sha256("<provider>:<payment id>"), hex, first 32 characters.
 * Deterministic on purpose: a retried webhook for the same payment sends the same id, and GA4
 * keeps one purchase per transaction_id. The provider's own id never reaches Google.
 */
export async function ga4TransactionId(provider: string, paymentId: string): Promise<string> {
  return (await sha256Hex(`${provider}:${paymentId}`)).slice(0, GA4_TRANSACTION_ID_LENGTH)
}

/** The raw send. Not exported: every purchase goes through the opt-out check of `sendGa4Purchase`. */
async function postGa4Purchase(measurementId: string, apiSecret: string, args: Ga4PurchaseArgs): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const body = JSON.stringify({
      client_id: clientIdForUser(args.userId),
      events: [{
        name: 'purchase',
        params: {
          transaction_id: await ga4TransactionId(args.provider, args.transactionId),
          value: args.value,
          currency: args.currency.toUpperCase(),
          items: [{ item_name: `membership-${args.cycle || args.method}` }],
          provider: args.provider,
          method: args.method,
          cycle: args.cycle,
        },
      }],
    })
    const url = new URL(GA4_ENDPOINT)
    url.searchParams.set('measurement_id', measurementId)
    url.searchParams.set('api_secret', apiSecret)
    const controller = new AbortController()
    timeout = setTimeout(() => controller.abort(), GA4_TIMEOUT_MS)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body,
    })
    if (!res.ok) console.warn('[ga4] purchase send failed', res.status)
  } catch (e) {
    // The name only: a fetch error message can carry the request URL, and with it the API secret.
    console.warn('[ga4] purchase send failed', e instanceof Error ? e.name : 'unknown-error')
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
  }
}

async function sendIfAllowed(
  db: AnalyticsConsentDb,
  measurementId: string,
  apiSecret: string,
  args: Ga4PurchaseArgs,
): Promise<void> {
  try {
    const consent = await analyticsConsent(db, [args.userId], ANALYTICS_CONSENT_TIMEOUT_MS, 'ga4')
    // Fail-closed: opted out, unread (error or timeout) or no row sends nothing. analyticsConsent
    // already logged a failed read, without the account id.
    if (!consent.allowed.has(args.userId)) return
    await postGa4Purchase(measurementId, apiSecret, args)
  } catch (e) {
    console.warn('[ga4] purchase skipped', e instanceof Error ? e.name : 'unknown-error')
  }
}

/**
 * The GA4 purchase of one paid grant, sent only if the account did not opt out. Without the GA4
 * secrets it reads nothing. Never throws and never needs to be awaited: the task is registered with
 * EdgeRuntime.waitUntil. The returned promise settles once the purchase was sent or skipped.
 */
export function sendGa4Purchase(db: AnalyticsConsentDb, args: Ga4PurchaseArgs): Promise<void> {
  try {
    const measurementId = text(Deno.env.get('GA4_MP_MEASUREMENT_ID'))
    const apiSecret = text(Deno.env.get('GA4_MP_API_SECRET'))
    if (!measurementId || !apiSecret) return Promise.resolve()
    if (!text(args.userId) || !text(args.transactionId) || !Number.isFinite(args.value)) return Promise.resolve()
    const task = sendIfAllowed(db, measurementId, apiSecret, args)
    runInBackground(task)
    return task
  } catch (e) {
    console.warn('[ga4] purchase skipped', e instanceof Error ? e.name : 'unknown-error')
    return Promise.resolve()
  }
}
