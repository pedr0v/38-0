// Apple App Store Server Notifications v2 + Google Play RTDN handler.
// Deploy unauthenticated:
//   supabase functions deploy native-store-webhook --no-verify-jwt
//
// Configure:
//   NATIVE_STORE_WEBHOOK_SECRET=...  (required; pass as ?secret=... or x-webhook-secret)
//   Apple:  APPLE_IAP_ISSUER_ID, APPLE_IAP_KEY_ID, APPLE_IAP_PRIVATE_KEY, APPLE_BUNDLE_ID
//   Google: GOOGLE_PLAY_PACKAGE_NAME, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON
//   Optional: NATIVE_STORE_PRODUCT_IDS=ios_member_monthly,ios_member_annual,ios_patron_monthly,ios_patron_annual,play_member_monthly,play_member_annual
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { appleApiHosts, appleSubscriptionRenews } from '../_shared/appleRenewal.ts'
import { asBillingDbClient } from '../_shared/billing.ts'
import {
  appleSubscriptionEntitlementPaid,
  appleTransactionAudit,
  googlePlaySubscriptionEntitlementPaid,
  nativeAttemptStatus,
  type AppleTransactionAudit,
} from '../_shared/billingAudit.ts'
import { applyBillingEvent, definedRow, recordBillingAttempt, resolveBillingUser, type AttemptRow, type BillingEvent } from '../_shared/membership.ts'
import { nativeStoreAccountId, userIdFromStoreAccount } from '../_shared/nativeStoreAccount.ts'
import { factTimestamp } from '../_shared/posthog.ts'
import { webhookSecretAuthorized } from '../_shared/webhookSecret.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-webhook-secret',
}

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
const db = asBillingDbClient(admin)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

type Row = Record<string, unknown>

type Entitlement = {
  platform: 'apple' | 'google'
  productId: string
  expiresAt: string
  purchasedAt?: string
  /** Time of the store fact (revocation, notification). PostHog only, keeps resends identical. */
  occurredAt?: string
  paid: boolean
  eventId?: string
  eventType: string
  providerStatus?: string
  renews?: boolean
  purchaseId?: string
  transactionId?: string
  appleOriginalTransactionId?: string
  appleTransactionId?: string
  googlePurchaseToken?: string
  googleOrderId?: string
  appleAudit?: AppleTransactionAudit
}

function billingAttempt(userId: string | undefined, entitlement: Entitlement, attemptKey: string): AttemptRow {
  return definedRow({
    attempt_key: attemptKey,
    user_id: userId,
    payment_id: entitlement.transactionId ?? entitlement.googleOrderId,
    subscription_id: entitlement.appleOriginalTransactionId ?? entitlement.googlePurchaseToken,
    plan: entitlement.productId,
    status: nativeAttemptStatus(
      entitlement.eventType,
      entitlement.providerStatus ?? (entitlement.paid ? 'active' : 'expired'),
      entitlement.appleAudit?.sandbox,
    ),
    provider_status: entitlement.providerStatus,
    event_id: entitlement.eventId,
    event_type: entitlement.eventType,
    amount: entitlement.appleAudit?.amount,
    currency: entitlement.appleAudit?.currency,
    context: entitlement.appleAudit?.context,
  }) as AttemptRow
}

function billingEvent(userId: string, entitlement: Entitlement): BillingEvent {
  const attemptKey = `${entitlement.platform}:${entitlement.eventId ?? entitlement.transactionId ?? entitlement.purchaseId ?? entitlement.googlePurchaseToken ?? crypto.randomUUID()}`
  return {
    provider: entitlement.platform,
    grantKey: attemptKey,
    eventId: entitlement.eventId,
    eventType: entitlement.eventType,
    userId,
    expiresAt: entitlement.expiresAt,
    paid: entitlement.paid,
    tier: entitlement.platform === 'apple' && entitlement.productId.startsWith('ios_patron_') ? 'patron' : 'member',
    providerPatch: {
      native_store_account_id: nativeStoreAccountId(userId),
      native_subscription_product_id: entitlement.productId,
      native_subscription_purchased_at: entitlement.purchasedAt,
      native_subscription_status: entitlement.providerStatus,
      native_subscription_renews: entitlement.renews,
      native_subscription_expires_at: entitlement.expiresAt,
      apple_original_transaction_id: entitlement.appleOriginalTransactionId,
      apple_transaction_id: entitlement.appleTransactionId,
      google_purchase_token: entitlement.googlePurchaseToken,
      google_order_id: entitlement.googleOrderId,
    },
    audit: billingAttempt(userId, entitlement, attemptKey),
    analytics: entitlement.occurredAt ? { occurredAt: entitlement.occurredAt } : undefined,
  }
}

/** Google RTDN eventTimeMillis (a string of epoch ms), as ISO. Never throws (see factTimestamp). */
function googleEventTime(value: unknown): string | undefined {
  const ms = num(value)
  return ms && ms > 1e12 ? factTimestamp(ms) : undefined
}

function record(v: unknown): Row {
  return v && typeof v === 'object' ? v as Row : {}
}

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined
}

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v)
  return undefined
}

function productAllowlist(): Set<string> {
  return new Set((Deno.env.get('NATIVE_STORE_PRODUCT_IDS') || 'ios_member_monthly,ios_member_annual,ios_patron_monthly,ios_patron_annual,play_member_monthly,play_member_annual')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean))
}

function assertProduct(id: string) {
  if (!productAllowlist().has(id)) throw new Error(`unexpected-product:${id}`)
}

function assertSameUser(platform: 'apple' | 'google', mappedUserId: string | undefined, storeUserId: string | undefined) {
  if (mappedUserId && storeUserId && mappedUserId !== storeUserId) throw new Error(`${platform}-account-mismatch`)
}

function decodeBase64(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='))
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

function decodeJwtPayload(token: string): Row {
  const part = token.split('.')[1]
  if (!part) throw new Error('invalid-jws')
  return JSON.parse(new TextDecoder().decode(decodeBase64(part))) as Row
}

function pemToDer(pem: string): Uint8Array {
  const normalized = pem.replace(/\\n/g, '\n')
  const base64 = normalized
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '')
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function b64urlBytes(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function b64urlJson(obj: unknown): string {
  return b64urlBytes(new TextEncoder().encode(JSON.stringify(obj)))
}

function derEcdsaToJose(sig: Uint8Array): Uint8Array {
  if (sig.length === 64) return sig
  if (sig[0] !== 0x30) throw new Error('invalid-ecdsa-signature')
  let offset = 2
  if (sig[1] & 0x80) offset += sig[1] & 0x7f
  if (sig[offset++] !== 0x02) throw new Error('invalid-ecdsa-r')
  const rLen = sig[offset++]
  const r = sig.slice(offset, offset + rLen)
  offset += rLen
  if (sig[offset++] !== 0x02) throw new Error('invalid-ecdsa-s')
  const sLen = sig[offset++]
  const s = sig.slice(offset, offset + sLen)
  const out = new Uint8Array(64)
  out.set(r.slice(Math.max(0, r.length - 32)), 32 - Math.min(32, r.length))
  out.set(s.slice(Math.max(0, s.length - 32)), 64 - Math.min(32, s.length))
  return out
}

async function signJwt(
  alg: 'ES256' | 'RS256',
  keyPem: string,
  header: Row,
  payload: Row,
): Promise<string> {
  const unsigned = `${b64urlJson({ alg, typ: 'JWT', ...header })}.${b64urlJson(payload)}`
  const der = bytesToArrayBuffer(pemToDer(keyPem))
  const key = alg === 'ES256'
    ? await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
    : await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign(
    alg === 'ES256' ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'RSASSA-PKCS1-v1_5' },
    key,
    new TextEncoder().encode(unsigned),
  ))
  return `${unsigned}.${b64urlBytes(alg === 'ES256' ? derEcdsaToJose(signature) : signature)}`
}

async function appleJwt(): Promise<string> {
  const issuer = Deno.env.get('APPLE_IAP_ISSUER_ID')
  const keyId = Deno.env.get('APPLE_IAP_KEY_ID')
  const privateKey = Deno.env.get('APPLE_IAP_PRIVATE_KEY')
  const bundleId = Deno.env.get('APPLE_BUNDLE_ID')
  if (!issuer || !keyId || !privateKey || !bundleId) throw new Error('apple-iap-not-configured')
  const now = Math.floor(Date.now() / 1000)
  return signJwt('ES256', privateKey, { kid: keyId }, {
    iss: issuer,
    iat: now,
    exp: now + 15 * 60,
    aud: 'appstoreconnect-v1',
    bid: bundleId,
  })
}

async function fetchAppleTransaction(transactionId: string, environment?: string): Promise<Row> {
  const jwt = await appleJwt()
  let last = 'apple-transaction-not-found'
  for (const host of appleApiHosts(environment)) {
    const res = await fetch(`${host}/inApps/v1/transactions/${encodeURIComponent(transactionId)}`, {
      headers: { Authorization: `Bearer ${jwt}` },
    })
    const data = record(await res.json().catch(() => ({})))
    if (res.ok && Object.keys(data).length) return data
    last = text(data.errorMessage) ?? `${res.status}`
  }
  throw new Error(last)
}

async function googleAccessToken(): Promise<string> {
  const raw = Deno.env.get('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON')
  if (!raw) throw new Error('google-play-not-configured')
  const service = JSON.parse(raw) as { client_email?: string; private_key?: string }
  if (!service.client_email || !service.private_key) throw new Error('google-play-service-account-invalid')
  const now = Math.floor(Date.now() / 1000)
  const assertion = await signJwt('RS256', service.private_key, {}, {
    iss: service.client_email,
    scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  })
  const data = await res.json().catch(() => null) as { access_token?: string; error_description?: string } | null
  if (!res.ok || !data?.access_token) throw new Error(data?.error_description ?? 'google-token-failed')
  return data.access_token
}

async function fetchGoogleSubscription(token: string): Promise<Row> {
  const packageName = Deno.env.get('GOOGLE_PLAY_PACKAGE_NAME')
  if (!packageName) throw new Error('google-play-package-not-configured')
  const accessToken = await googleAccessToken()
  const res = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  const data = record(await res.json().catch(() => ({})))
  if (!res.ok || !Object.keys(data).length) throw new Error(text(data.error) ?? `google-verify-failed:${res.status}`)
  return data
}

function authorized(req: Request) {
  return webhookSecretAuthorized(req, text(Deno.env.get('NATIVE_STORE_WEBHOOK_SECRET')))
}

function handleAppleRenewalOnly(eventType: string, eventId: string | undefined) {
  // The notification JWS is decoded but not verified. A renewal-only event cannot change access.
  console.warn('[native-store-webhook] ignored unverified Apple renewal notification', eventType, eventId)
  return { ok: true, provider: 'apple', ignored: true, eventType, eventId }
}

async function handleApple(body: Row) {
  const signedPayload = text(body.signedPayload)
  if (!signedPayload) throw new Error('missing-apple-signedPayload')
  const payload = decodeJwtPayload(signedPayload)
  const data = record(payload.data)
  const eventType = text(payload.notificationType) ?? 'UNKNOWN'
  const eventId = text(payload.notificationUUID)
  const signedTransaction = text(data.signedTransactionInfo)
  if (!signedTransaction) {
    return handleAppleRenewalOnly(eventType, eventId)
  }

  const localTx = decodeJwtPayload(signedTransaction)
  const transactionId = text(localTx.transactionId)
  if (!transactionId) throw new Error('missing-apple-transaction-id')
  const appStoreData = await fetchAppleTransaction(transactionId, text(data.environment) ?? text(localTx.environment))
  const signedTransactionInfo = text(appStoreData.signedTransactionInfo)
  if (!signedTransactionInfo) throw new Error('missing-apple-signed-transaction-info')
  const verifiedTx = decodeJwtPayload(signedTransactionInfo)
  const productId = text(verifiedTx.productId)
  if (!productId) throw new Error('missing-apple-product-id')
  assertProduct(productId)
  const bundleId = Deno.env.get('APPLE_BUNDLE_ID')
  if (bundleId && text(verifiedTx.bundleId) !== bundleId) throw new Error('apple-bundle-mismatch')
  const expiresMs = num(verifiedTx.expiresDate)
  if (!expiresMs) throw new Error('missing-apple-expiry')
  const purchasedMs = num(verifiedTx.purchaseDate)
  const revoked = !!num(verifiedTx.revocationDate)
  const verifiedEventType = revoked ? 'REVOKE' : expiresMs <= Date.now() ? 'EXPIRED' : 'SUBSCRIBED'
  const original = text(verifiedTx.originalTransactionId)
  const tx = text(verifiedTx.transactionId) ?? transactionId
  const storeUserId = await userIdFromStoreAccount(admin, text(verifiedTx.appAccountToken))
  // Whether the App Store will charge again. Asked from the App Store, as the transaction is: the
  // notification body is not verified, and it may arrive after a newer state.
  const renews = await appleSubscriptionRenews({
    transactionId: tx,
    originalTransactionId: original,
    environment: text(verifiedTx.environment),
    expiresMs,
    purchasedMs,
    revoked,
  }, { jwt: appleJwt })
  const entitlement: Entitlement = {
    platform: 'apple',
    productId,
    expiresAt: new Date(expiresMs).toISOString(),
    // Optional facts: an out-of-range store date drops the field instead of failing the grant.
    purchasedAt: purchasedMs ? factTimestamp(purchasedMs) : undefined,
    occurredAt: revoked ? factTimestamp(num(verifiedTx.revocationDate)) : undefined,
    paid: appleSubscriptionEntitlementPaid(expiresMs, revoked),
    eventId,
    eventType: verifiedEventType,
    providerStatus: revoked ? 'revoked' : expiresMs <= Date.now() ? 'expired' : 'active',
    renews,
    purchaseId: original,
    transactionId: tx,
    appleOriginalTransactionId: original,
    appleTransactionId: tx,
    appleAudit: appleTransactionAudit(verifiedTx),
  }
  const mappedUserId = await resolveBillingUser(db, 'apple', { appleOriginalTransactionId: original })
  assertSameUser('apple', mappedUserId, storeUserId)
  const userId = mappedUserId ?? storeUserId
  if (userId) await applyBillingEvent(db, billingEvent(userId, entitlement))
  else {
    const attemptKey = `apple:${entitlement.eventId ?? entitlement.transactionId ?? entitlement.purchaseId ?? crypto.randomUUID()}`
    await recordBillingAttempt(db, 'apple', billingAttempt(undefined, entitlement, attemptKey))
  }
  return { ok: true, provider: 'apple', userId, paid: entitlement.paid, eventType: verifiedEventType, eventId }
}

function handleGoogleVoidedPurchase(payload: Row, messageId: string | undefined) {
  const eventId = messageId ?? text(payload.eventTimeMillis)
  // Pub/Sub data has no signature here. The verified subscription path handles access changes.
  console.warn('[native-store-webhook] ignored unverified Google voided purchase', eventId)
  return { ok: true, provider: 'google', ignored: true, eventType: 'VOIDED_PURCHASE', eventId }
}

async function handleGoogle(body: Row) {
  const message = record(body.message)
  const rawData = text(message.data)
  if (!rawData) throw new Error('missing-google-pubsub-data')
  const payload = JSON.parse(new TextDecoder().decode(decodeBase64(rawData))) as Row
  const packageName = text(payload.packageName)
  const expectedPackage = Deno.env.get('GOOGLE_PLAY_PACKAGE_NAME')
  if (expectedPackage && packageName !== expectedPackage) throw new Error('google-package-mismatch')
  if (payload.voidedPurchaseNotification) return handleGoogleVoidedPurchase(payload, text(message.messageId))
  const notification = record(payload.subscriptionNotification)
  const token = text(notification.purchaseToken)
  if (!token) {
    return { ok: true, provider: 'google', ignored: true, eventType: 'RTDN_TEST', eventId: text(message.messageId) }
  }
  const subscription = await fetchGoogleSubscription(token)
  const storeUserId = await userIdFromStoreAccount(admin, text(record(subscription.externalAccountIdentifiers).obfuscatedExternalAccountId))
  const lineItem = Array.isArray(subscription.lineItems)
    ? subscription.lineItems[0] as Row | undefined
    : undefined
  const productId = text(lineItem?.productId) ?? text(notification.subscriptionId)
  if (!productId) throw new Error('missing-google-product-id')
  assertProduct(productId)
  const expiresAt = text(lineItem?.expiryTime)
  if (!expiresAt) throw new Error('missing-google-expiry')
  const expiryMs = new Date(expiresAt).getTime()
  const state = text(subscription.subscriptionState)
  const eventType = state ?? 'SUBSCRIPTION_STATE_UNSPECIFIED'
  const paid = googlePlaySubscriptionEntitlementPaid(expiryMs, state)
  const entitlement: Entitlement = {
    platform: 'google',
    productId,
    expiresAt: new Date(expiryMs).toISOString(),
    paid,
    eventId: text(message.messageId) ?? text(payload.eventTimeMillis),
    occurredAt: googleEventTime(payload.eventTimeMillis),
    eventType,
    providerStatus: state,
    renews: state === 'SUBSCRIPTION_STATE_ACTIVE' || state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
    purchaseId: text(subscription.latestOrderId),
    transactionId: text(subscription.latestOrderId),
    googlePurchaseToken: token,
    googleOrderId: text(subscription.latestOrderId),
  }
  const mappedUserId = await resolveBillingUser(db, 'google', { googlePurchaseToken: token })
  assertSameUser('google', mappedUserId, storeUserId)
  const userId = mappedUserId ?? storeUserId
  if (userId) await applyBillingEvent(db, billingEvent(userId, entitlement))
  else {
    const attemptKey = `google:${entitlement.eventId ?? entitlement.transactionId ?? entitlement.googlePurchaseToken ?? crypto.randomUUID()}`
    await recordBillingAttempt(db, 'google', billingAttempt(undefined, entitlement, attemptKey))
  }
  return { ok: true, provider: 'google', userId, paid: entitlement.paid, eventType, eventId: entitlement.eventId }
}

Deno.serve(withSentry('native-store-webhook', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const auth = authorized(req)
  if (!auth.ok) return json({ error: auth.error }, auth.status ?? 500)

  try {
    const body = record(await req.json())
    if (text(body.signedPayload)) return json(await handleApple(body))
    if (record(body.message).data) return json(await handleGoogle(body))
    return json({ error: 'unsupported-native-webhook' }, 400)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    console.error('[native-store-webhook]', message)
    return json({ error: message }, 400)
  }
}))
