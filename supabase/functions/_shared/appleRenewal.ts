import { errorName } from './errorLabel.ts'
// Whether an App Store subscription still renews, for `profiles.native_subscription_renews`.
// native-store-validate (the app, at a purchase and whenever it checks its receipts) and
// native-store-webhook (App Store Server Notifications) write it with every Apple event, so the
// plan chip of the account drawer and the "your Patrono ends" notice say what the store will do.
//
// A signed transaction does not say whether the subscription renews. Apple keeps that in the renewal
// info of the subscription (`autoRenewStatus`: 1 on, 0 off), which Get All Subscription Statuses
// returns: GET /inApps/v1/subscriptions/{transactionId}. The functions ask that endpoint with their
// own App Store key, as they already do for the transaction. The body of a notification is never
// the source: it is not verified, and an old notification delivered late would carry an old state.
//
// Billing rule (AGENTS.md, fail-open): this read decides a label, never access. It never throws and
// never holds a grant for longer than `timeoutMs`.

type Row = Record<string, unknown>

const PRODUCTION_API = 'https://api.storekit.itunes.apple.com'
const SANDBOX_API = 'https://api.storekit-sandbox.itunes.apple.com'

/** How long the status read may take. The app waits for native-store-validate after a purchase. */
const STATUS_READ_TIMEOUT_MS = 3_000

/**
 * A transaction bought within this time was charged with the renewal on: a new subscription starts
 * renewing, and a renewal is only charged while the renewal is on.
 */
const JUST_CHARGED_MS = 60 * 60 * 1000

/**
 * The App Store Server API hosts to ask about a transaction, in order. A transaction signed in the
 * sandbox (TestFlight, App Review) only exists there. Without that mark the sandbox is the second try.
 */
export function appleApiHosts(environment: string | undefined): string[] {
  return environment === 'Sandbox' ? [SANDBOX_API] : [PRODUCTION_API, SANDBOX_API]
}

/** What the functions already verified about the transaction (its App Store signed payload). */
export interface AppleSubscriptionFacts {
  transactionId: string
  /** The subscription the transaction belongs to: every renewal keeps it. */
  originalTransactionId?: string
  /** `environment` of the signed transaction: 'Sandbox' or 'Production'. */
  environment?: string
  expiresMs: number
  purchasedMs?: number
  revoked: boolean
}

export interface AppleRenewalDeps {
  /** The App Store Server API token of the function (its own key, as for the transaction read). */
  jwt: () => Promise<string>
  fetchImpl?: typeof fetch
  timeoutMs?: number
  now?: number
}

function record(value: unknown): Row {
  return value && typeof value === 'object' ? value as Row : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** The payload of a JWS the App Store API returned over its own authenticated connection. */
function jwsPayload(token: unknown): Row {
  const part = typeof token === 'string' ? token.split('.')[1] : undefined
  if (!part) return {}
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='))
    return record(JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))))
  } catch {
    return {}
  }
}

/**
 * `autoRenewStatus` of one subscription in a Get All Subscription Statuses answer: true (1), false
 * (0), or undefined when the answer does not hold that subscription or does not say. The answer
 * lists the last transaction of every subscription of the customer, by subscription group.
 */
export function appleAutoRenewStatus(statuses: unknown, originalTransactionId: string | undefined): boolean | undefined {
  if (!originalTransactionId) return undefined
  for (const group of list(record(statuses).data)) {
    for (const item of list(record(group).lastTransactions)) {
      const last = record(item)
      if (last.originalTransactionId !== originalTransactionId) continue
      const status = jwsPayload(last.signedRenewalInfo).autoRenewStatus
      return status === 1 ? true : status === 0 ? false : undefined
    }
  }
  return undefined
}

/** Asks the App Store. Undefined when it did not answer in time or did not say; the reason is logged. */
async function readAutoRenewStatus(tx: AppleSubscriptionFacts, deps: AppleRenewalDeps): Promise<boolean | undefined> {
  let reason = 'no-answer'
  try {
    const token = await deps.jwt()
    const request = deps.fetchImpl ?? fetch
    // One deadline for the whole read, also when the sandbox is the second try.
    const signal = AbortSignal.timeout(deps.timeoutMs ?? STATUS_READ_TIMEOUT_MS)
    for (const host of appleApiHosts(tx.environment)) {
      const res = await request(`${host}/inApps/v1/subscriptions/${encodeURIComponent(tx.transactionId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      })
      const body = record(await res.json().catch(() => null))
      if (!res.ok) {
        const code = typeof body.errorCode === 'number' ? `:${body.errorCode}` : ''
        reason = `http-${res.status}${code}`
        continue
      }
      const renews = appleAutoRenewStatus(body, tx.originalTransactionId)
      if (renews !== undefined) return renews
      reason = 'subscription-not-in-answer'
      break
    }
  } catch (e) {
    // An error message can quote the request: the name says enough (TimeoutError, TypeError).
    reason = errorName(e)
  }
  console.warn('[apple-renewal] status read failed', reason)
  return undefined
}

/**
 * The value of `native_subscription_renews` for an App Store transaction.
 *
 * - false: the purchase was refunded or its period ended (nothing is left to renew), or the App
 *   Store says that the renewal is off;
 * - true: the period runs and the App Store says that the renewal is on;
 * - undefined: the period runs and the App Store did not say. The profile keeps what it has, except
 *   for a transaction just bought, which is written as renewing: without that, a player who
 *   subscribes again after an expiry would keep the false of the expiry for as long as this read fails.
 */
export async function appleSubscriptionRenews(tx: AppleSubscriptionFacts, deps: AppleRenewalDeps): Promise<boolean | undefined> {
  const now = deps.now ?? Date.now()
  if (tx.revoked || !(tx.expiresMs > now)) return false
  const renews = await readAutoRenewStatus(tx, deps)
  if (renews !== undefined) return renews
  const justCharged = typeof tx.purchasedMs === 'number' && Math.abs(now - tx.purchasedMs) <= JUST_CHARGED_MS
  return justCharged ? true : undefined
}
