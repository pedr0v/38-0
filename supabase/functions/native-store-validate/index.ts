// Validates Apple App Store / Google Play subscription receipts for the Capacitor app and grants the
// local membership entitlement. Called by capacitor-plugin-cdv-purchase as its receipt validator.
//
// Deploy:
//   supabase functions deploy native-store-validate
//
// Required secrets:
//   Apple:  APPLE_IAP_ISSUER_ID, APPLE_IAP_KEY_ID, APPLE_IAP_PRIVATE_KEY, APPLE_BUNDLE_ID
//   Google: GOOGLE_PLAY_PACKAGE_NAME, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON
// Optional:
//   NATIVE_STORE_PRODUCT_IDS=ios_member_monthly,ios_member_annual,ios_patron_monthly,ios_patron_annual,play_member_monthly,play_member_annual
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
import { applyBillingEvent, definedRow, type AttemptRow, type BillingEvent } from '../_shared/membership.ts'
import { nativeStoreAccountId, requireRestorableNativeStoreAccount } from '../_shared/nativeStoreAccount.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

type ValidatorBody = {
  id?: string
  type?: string
  transaction?: {
    type?: string
    id?: string
    jwsRepresentation?: string
    purchaseToken?: string
    receipt?: string
    signature?: string
  }
  additionalData?: {
    applicationUsername?: string | number
    obfuscatedUsername?: string
  }
}

type Entitlement = {
  platform: 'apple' | 'google'
  productId: string
  expiresAt: string
  purchasedAt?: string
  paid: boolean
  providerStatus?: string
  renews?: boolean
  purchaseId?: string
  transactionId?: string
  appleOriginalTransactionId?: string
  appleTransactionId?: string
  googlePurchaseToken?: string
  googleOrderId?: string
  appleAudit?: AppleTransactionAudit
  nativeTransaction: Record<string, unknown>
}

type Row = Record<string, unknown>
type NativeReceiptOwnerColumn = 'apple_original_transaction_id' | 'google_purchase_token'

function billingEvent(userId: string, entitlement: Entitlement): BillingEvent {
  const eventType = entitlement.paid ? 'SUBSCRIPTION_PURCHASED' : 'SUBSCRIPTION_EXPIRED'
  const attemptKey = `${entitlement.platform}:${entitlement.transactionId ?? entitlement.purchaseId ?? crypto.randomUUID()}`
  return {
    provider: entitlement.platform,
    grantKey: attemptKey,
    eventType,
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
    audit: definedRow({
      attempt_key: attemptKey,
      user_id: userId,
      payment_id: entitlement.transactionId,
      subscription_id: entitlement.appleOriginalTransactionId ?? entitlement.googlePurchaseToken,
      plan: entitlement.productId,
      status: nativeAttemptStatus(eventType, entitlement.paid ? 'active' : 'expired', entitlement.appleAudit?.sandbox),
      provider_status: entitlement.paid ? 'active' : 'expired',
      event_type: eventType,
      amount: entitlement.appleAudit?.amount,
      currency: entitlement.appleAudit?.currency,
      context: entitlement.appleAudit?.context,
    }) as AttemptRow,
  }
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

function b64urlBytes(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function b64urlJson(obj: unknown): string {
  return b64urlBytes(new TextEncoder().encode(JSON.stringify(obj)))
}

function decodeB64url(input: string): Uint8Array {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=')
  const binary = atob(base64)
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const part = token.split('.')[1]
  if (!part) throw new Error('invalid-jws')
  return JSON.parse(new TextDecoder().decode(decodeB64url(part))) as Record<string, unknown>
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
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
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

async function fetchAppleTransaction(transactionId: string, environment?: string): Promise<Record<string, unknown>> {
  const jwt = await appleJwt()
  let last = 'apple-transaction-not-found'
  for (const host of appleApiHosts(environment)) {
    const res = await fetch(`${host}/inApps/v1/transactions/${encodeURIComponent(transactionId)}`, {
      headers: { Authorization: `Bearer ${jwt}` },
    })
    const data = await res.json().catch(() => null)
    if (res.ok && data && typeof data === 'object') return data as Record<string, unknown>
    last = text((data as { errorMessage?: unknown } | null)?.errorMessage) ?? `${res.status}`
  }
  throw new Error(last)
}

async function validateApple(body: ValidatorBody, userId: string): Promise<Entitlement> {
  const jws = text(body.transaction?.jwsRepresentation)
  if (!jws) throw new Error('missing-apple-jws')
  const localPayload = decodeJwtPayload(jws)
  const transactionId = text(localPayload.transactionId) ?? text(body.transaction?.id)
  if (!transactionId) throw new Error('missing-apple-transaction-id')
  const appStoreData = await fetchAppleTransaction(transactionId, text(localPayload.environment))
  const signed = text(appStoreData.signedTransactionInfo)
  if (!signed) throw new Error('missing-apple-signed-transaction-info')
  const payload = decodeJwtPayload(signed)
  const productId = text(payload.productId) ?? text(body.id)
  if (!productId) throw new Error('missing-apple-product-id')
  assertProduct(productId)
  const bundleId = text(Deno.env.get('APPLE_BUNDLE_ID'))
  if (bundleId && text(payload.bundleId) !== bundleId) throw new Error('apple-bundle-mismatch')
  const expiresMs = num(payload.expiresDate)
  if (!expiresMs) throw new Error('missing-apple-expiry')
  const purchasedMs = num(payload.purchaseDate)
  const revoked = !!num(payload.revocationDate)
  const original = text(payload.originalTransactionId)
  await requireProfileRestorableNativeStoreAccount('apple', text(payload.appAccountToken), userId, 'apple_original_transaction_id', original)
  const tx = text(payload.transactionId) ?? transactionId
  // Whether the App Store will charge again, so the profile says "renews" or "canceled" as the store
  // does. A purchase made after an expiry writes true over the false that the expiry left.
  const renews = await appleSubscriptionRenews({
    transactionId: tx,
    originalTransactionId: original,
    environment: text(payload.environment),
    expiresMs,
    purchasedMs,
    revoked,
  }, { jwt: appleJwt })
  return {
    platform: 'apple',
    productId,
    expiresAt: new Date(expiresMs).toISOString(),
    purchasedAt: purchasedMs ? new Date(purchasedMs).toISOString() : undefined,
    paid: appleSubscriptionEntitlementPaid(expiresMs, revoked),
    providerStatus: revoked ? 'revoked' : undefined,
    renews,
    purchaseId: original,
    transactionId: tx,
    appleOriginalTransactionId: original,
    appleTransactionId: tx,
    appleAudit: appleTransactionAudit(payload),
    nativeTransaction: { type: 'apple-sk2' },
  }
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

function parseGoogleReceipt(body: ValidatorBody): Record<string, unknown> {
  const raw = text(body.transaction?.receipt)
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

async function profileUserIdFor(
  column: NativeReceiptOwnerColumn | 'native_store_account_id',
  value: string | undefined,
): Promise<string | undefined> {
  if (!value) return undefined
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data, error } = await admin.from('profiles')
    .select('id')
    .eq(column, value)
    .maybeSingle()
  if (error) throw new Error(`native-store-owner-check-failed:${error.message ?? error.code ?? column}`)
  return text(data?.id)
}

async function requireProfileRestorableNativeStoreAccount(
  platform: 'apple' | 'google',
  storeAccountId: string | undefined,
  userId: string,
  receiptColumn: NativeReceiptOwnerColumn,
  receiptValue: string | undefined,
) {
  await requireRestorableNativeStoreAccount(platform, storeAccountId, userId, {
    userIdForStoreAccount: (id) => profileUserIdFor('native_store_account_id', id),
    userIdForReceipt: () => profileUserIdFor(receiptColumn, receiptValue),
  })
}

async function validateGoogle(body: ValidatorBody, userId: string): Promise<Entitlement> {
  const receipt = parseGoogleReceipt(body)
  const token = text(body.transaction?.purchaseToken) ?? text(receipt.purchaseToken)
  if (!token) throw new Error('missing-google-purchase-token')
  const packageName = Deno.env.get('GOOGLE_PLAY_PACKAGE_NAME')
  if (!packageName) throw new Error('google-play-package-not-configured')
  const accessToken = await googleAccessToken()
  const res = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  const data = await res.json().catch(() => null) as Record<string, unknown> | null
  if (!res.ok || !data) throw new Error(text(data?.error) ?? `google-verify-failed:${res.status}`)
  const externalAccount = record(data.externalAccountIdentifiers)
  await requireProfileRestorableNativeStoreAccount('google', text(externalAccount.obfuscatedExternalAccountId), userId, 'google_purchase_token', token)
  const lineItem = Array.isArray(data.lineItems) ? data.lineItems[0] as Record<string, unknown> | undefined : undefined
  const productId = text(lineItem?.productId) ?? text(receipt.productId) ?? text(body.id)
  if (!productId) throw new Error('missing-google-product-id')
  assertProduct(productId)
  const expiresAt = text(lineItem?.expiryTime)
  if (!expiresAt) throw new Error('missing-google-expiry')
  const expiryMs = new Date(expiresAt).getTime()
  const state = text(data.subscriptionState)
  const paid = googlePlaySubscriptionEntitlementPaid(expiryMs, state)
  return {
    platform: 'google',
    productId,
    expiresAt: new Date(expiryMs).toISOString(),
    paid,
    providerStatus: state,
    renews: state === 'SUBSCRIPTION_STATE_ACTIVE' || state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
    purchaseId: text(data.latestOrderId) ?? text(receipt.orderId),
    transactionId: text(data.latestOrderId) ?? text(receipt.orderId),
    googlePurchaseToken: token,
    googleOrderId: text(data.latestOrderId) ?? text(receipt.orderId),
    nativeTransaction: { type: 'android-playstore', ...data },
  }
}

function validatorResponse(e: Entitlement) {
  const expiry = new Date(e.expiresAt).getTime()
  return {
    ok: true,
    data: {
      id: e.productId,
      latest_receipt: true,
      transaction: e.nativeTransaction,
      collection: [{
        id: e.productId,
        platform: e.platform === 'apple' ? 'ios-appstore' : 'android-playstore',
        purchaseId: e.purchaseId,
        transactionId: e.transactionId,
        expiryDate: expiry,
        isExpired: !e.paid,
        quantity: 1,
      }],
      date: new Date().toISOString(),
    },
  }
}

Deno.serve(withSentry('native-store-validate', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ validator: { ok: false, status: 401, message: 'unauthorized' } }, 401)

    const { receipt } = await req.json() as { receipt?: ValidatorBody }
    if (!receipt?.transaction?.type) return json({ validator: { ok: false, message: 'missing-receipt' } }, 400)
    const appUser = receipt.additionalData?.applicationUsername
    if (appUser && String(appUser) !== user.id) {
      return json({ validator: { ok: false, status: 403, message: 'user-mismatch' } }, 403)
    }
    const obfuscatedUser = receipt.additionalData?.obfuscatedUsername
    if (obfuscatedUser && String(obfuscatedUser).toLowerCase() !== nativeStoreAccountId(user.id)) {
      return json({ validator: { ok: false, status: 403, message: 'user-mismatch' } }, 403)
    }

    const entitlement = receipt.transaction.type === 'apple-sk2' || receipt.transaction.type === 'ios-appstore'
      ? await validateApple(receipt, user.id)
      : receipt.transaction.type === 'android-playstore'
        ? await validateGoogle(receipt, user.id)
        : (() => { throw new Error(`unsupported-store:${receipt.transaction?.type}`) })()

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    await applyBillingEvent(asBillingDbClient(admin), billingEvent(user.id, entitlement))
    return json({ paid: entitlement.paid, validator: validatorResponse(entitlement) })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return json({ validator: { ok: false, message }, error: message }, 400)
  }
}))
