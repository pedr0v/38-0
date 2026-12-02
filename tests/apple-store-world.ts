// One App Store account as the server sees it: the real `native-store-webhook` and
// `native-store-validate` entrypoints over one in-memory profile and one fake App Store Server API,
// shared by every request of a test. The App Store side keeps what Apple keeps: the signed
// transactions, and whether the subscription renews (`autoRenewStatus` of its renewal info, which
// only Get All Subscription Statuses returns).
import { generateKeyPairSync } from 'node:crypto'
import { vi } from 'vitest'
import * as appleRenewal from '../supabase/functions/_shared/appleRenewal'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as membership from '../supabase/functions/_shared/membership'
import * as nativeStoreAccount from '../supabase/functions/_shared/nativeStoreAccount'
import * as posthog from '../supabase/functions/_shared/posthog'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import { loadEdgeFunction } from './edge-function'

;(globalThis as typeof globalThis & { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }

export type Row = Record<string, unknown>

export const APPLE_USER = '7d0c2b8e-4f5a-4c1d-9e2b-3a4f5b6c7d8e'
/** The subscription: every renewal of it keeps this id. */
export const ORIGINAL_TRANSACTION = '2000000123450000'
const BUNDLE = 'br.com.zero38.app'
const SECRET = 'native-test-secret'
const PRODUCTION = 'https://api.storekit.itunes.apple.com'
const SANDBOX = 'https://api.storekit-sandbox.itunes.apple.com'
export const DAY_MS = 24 * 60 * 60 * 1000

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

/** The functions only decode the payload part: the App Store API answer is what they trust. */
export function jws(payload: Row): string {
  return `${b64url({ alg: 'ES256' })}.${b64url(payload)}.sig`
}

/**
 * Every store column of a profile, as `select('*')` returns them for an account that opened the app
 * and bought nothing: the app registers its store account id (native-store-sync) before any purchase.
 */
export function emptyStoreProfile(): Row {
  return {
    id: APPLE_USER, paid: false, paid_until: null, renews_at: null, patron_until: null,
    native_store_platform: null, native_store_account_id: nativeStoreAccount.nativeStoreAccountId(APPLE_USER),
    native_subscription_product_id: null,
    native_subscription_status: null, native_subscription_renews: null, native_subscription_expires_at: null,
    native_subscription_purchased_at: null, apple_original_transaction_id: null, apple_transaction_id: null,
    google_purchase_token: null, google_order_id: null,
  }
}

export type AppleStatusFault =
  /** The App Store answers 500 to the status read. */
  | 'error'
  /** The status read never gets an answer (the connection fails). */
  | 'unreachable'
  /** The answer lists another subscription of the customer, not this one. */
  | 'other-subscription'
  /** The answer holds the subscription without its renewal info. */
  | 'no-renewal-info'

/** Call it inside a test: it stubs the global `fetch` (undo with `vi.unstubAllGlobals()`). */
export function appleStoreWorld(seed: Row = {}) {
  const profile: Row = { ...emptyStoreProfile(), ...seed }
  const attempts: Row[] = []
  /** Every profile write of the functions, as sent: a key that is absent was left as it was. */
  const profileWrites: Row[] = []

  const apple = {
    /** Signed transactions by id. `environment: 'Sandbox'` ones exist on the sandbox host only. */
    transactions: new Map<string, Row>(),
    /** Whether the subscription renews: what the player set in the App Store. */
    autoRenew: true,
    statusFault: null as AppleStatusFault | null,
    /** Every App Store Server API request: the path with its host, and the Authorization header. */
    requests: [] as Array<{ url: string; authorization: string | null }>,
    statusReads: () => apple.requests.filter((request) => request.url.includes('/inApps/v1/subscriptions/')),
  }

  function appleAnswer(url: string): Response {
    const sandbox = url.startsWith(SANDBOX)
    const [, kind, id] = /\/inApps\/v1\/(transactions|subscriptions)\/([^/?]+)$/.exec(url) ?? []
    const transaction = apple.transactions.get(decodeURIComponent(id ?? ''))
    const here = transaction && (transaction.environment === 'Sandbox') === sandbox
    if (!kind || !transaction || !here) {
      return new Response(JSON.stringify({ errorCode: 4040010, errorMessage: 'Transaction id not found.' }), { status: 404 })
    }
    if (kind === 'transactions') return new Response(JSON.stringify({ signedTransactionInfo: jws(transaction) }), { status: 200 })
    if (apple.statusFault === 'error') {
      return new Response(JSON.stringify({ errorCode: 5000000, errorMessage: 'An unknown error occurred.' }), { status: 500 })
    }
    const original = apple.statusFault === 'other-subscription' ? '2000000999990000' : transaction.originalTransactionId
    const last = {
      originalTransactionId: original,
      status: 1,
      signedTransactionInfo: jws(transaction),
      ...(apple.statusFault === 'no-renewal-info' ? {} : {
        signedRenewalInfo: jws({
          originalTransactionId: original,
          productId: transaction.productId,
          autoRenewProductId: transaction.productId,
          autoRenewStatus: apple.autoRenew ? 1 : 0,
          environment: transaction.environment ?? 'Production',
        }),
      }),
    }
    return new Response(JSON.stringify({
      environment: transaction.environment ?? 'Production',
      bundleId: BUNDLE,
      data: [{ subscriptionGroupIdentifier: '21500001', lastTransactions: [last] }],
    }), { status: 200 })
  }

  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith(PRODUCTION) && !url.startsWith(SANDBOX)) throw new Error(`unexpected fetch ${url}`)
    apple.requests.push({ url, authorization: new Headers(init?.headers).get('authorization') })
    if (apple.statusFault === 'unreachable' && url.includes('/subscriptions/')) throw new TypeError('fetch failed')
    return appleAnswer(url)
  }))

  // The one account of this world, through the calls the two functions make.
  function from(table: string) {
    const rows = table === 'profiles' ? [profile] : table === 'billing_attempts' ? attempts : []
    const filters: Array<[string, unknown]> = []
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => ({
        data: rows.filter((row) => filters.every(([column, value]) => row[column] === value)).at(-1) ?? null,
        error: null,
      }),
      upsert: async (row: Row) => {
        if (table === 'profiles') {
          profileWrites.push(row)
          if (row.id === profile.id) Object.assign(profile, row)
        } else if (table === 'billing_attempts') attempts.push(row)
        return { error: null }
      },
      update: (patch: Row) => ({
        eq: async () => {
          if (table === 'profiles') Object.assign(profile, patch)
          return { error: null }
        },
      }),
    }
    return query
  }
  const client = {
    from,
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: { id: APPLE_USER } } }) },
  }

  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role',
    NATIVE_STORE_WEBHOOK_SECRET: SECRET,
    APPLE_IAP_ISSUER_ID: 'issuer',
    APPLE_IAP_KEY_ID: 'KEYID12345',
    APPLE_IAP_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    APPLE_BUNDLE_ID: BUNDLE,
  }
  const modules = {
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => client },
    '../_shared/appleRenewal.ts': appleRenewal,
    '../_shared/billing.ts': billing,
    '../_shared/billingAudit.ts': billingAudit,
    '../_shared/membership.ts': membership,
    '../_shared/nativeStoreAccount.ts': nativeStoreAccount,
    '../_shared/posthog.ts': posthog,
    '../_shared/webhookSecret.ts': webhookSecret,
  }
  const webhook = loadEdgeFunction('native-store-webhook', modules, env)
  const validator = loadEdgeFunction('native-store-validate', modules, env)

  /** Registers a signed transaction of the subscription at the fake App Store and returns it. */
  function transaction(fields: Row = {}): Row {
    const tx: Row = {
      transactionId: '2000000123456789',
      originalTransactionId: ORIGINAL_TRANSACTION,
      productId: 'ios_member_monthly',
      bundleId: BUNDLE,
      appAccountToken: nativeStoreAccount.nativeStoreAccountId(APPLE_USER),
      environment: 'Production',
      purchaseDate: Date.now() - 10 * DAY_MS,
      expiresDate: Date.now() + 20 * DAY_MS,
      ...fields,
    }
    apple.transactions.set(String(tx.transactionId), tx)
    return tx
  }

  /**
   * An App Store Server Notification about `tx`. `said` is the renewal info that the notification
   * itself carries, which the function must not read.
   */
  async function notify(tx: Row, notificationType = 'DID_RENEW', said: Row = {}) {
    const signedPayload = jws({
      notificationType,
      notificationUUID: crypto.randomUUID(),
      data: {
        environment: tx.environment ?? 'Production',
        signedTransactionInfo: jws(tx),
        signedRenewalInfo: jws({ originalTransactionId: tx.originalTransactionId, autoRenewStatus: apple.autoRenew ? 1 : 0, ...said }),
      },
    })
    const response = await webhook(new Request(`https://example.test/native-store-webhook?secret=${SECRET}`, {
      method: 'POST',
      body: JSON.stringify({ signedPayload }),
    }))
    return { status: response.status, body: await response.json() as Row }
  }

  /** The app sends the receipt of `tx` to the validator (a purchase, a restore, or the app opening). */
  async function validate(tx: Row) {
    const response = await validator(new Request('https://example.test/native-store-validate', {
      method: 'POST',
      headers: { Authorization: 'Bearer player-session' },
      body: JSON.stringify({
        receipt: {
          id: tx.productId,
          type: 'application',
          transaction: { type: 'apple-sk2', id: tx.transactionId, jwsRepresentation: jws(tx) },
        },
      }),
    }))
    return { status: response.status, body: await response.json() as Row }
  }

  return { profile, attempts, profileWrites, apple, transaction, notify, validate }
}

export type AppleStoreWorld = ReturnType<typeof appleStoreWorld>
