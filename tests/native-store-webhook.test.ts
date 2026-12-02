// Runs the real native-store-webhook handler (Deno.serve shimmed, supabase-js and the App Store
// API faked) to pin the billing fail-open rule on its synchronous path: an odd store date must
// never turn an Apple notification into an error reply or skip the grant.
import { generateKeyPairSync } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const USER_ID = '7d0c2b8e-4f5a-4c1d-9e2b-3a4f5b6c7d8e'
const STORE_ACCOUNT = '0b6f3c1e-2a4d-4e8f-9a1b-2c3d4e5f6a7b'
const SECRET = 'native-test-secret'

type Handler = (req: Request) => Promise<Response>

const state = vi.hoisted(() => ({
  profileUpserts: [] as Array<Record<string, unknown>>,
  attempts: [] as Array<Record<string, unknown>>,
}))

vi.mock('https://esm.sh/@supabase/supabase-js@2.108.2', () => {
  function query(table: string, columns: string) {
    const q: Record<string, unknown> = {}
    for (const method of ['eq', 'order', 'limit']) q[method] = () => q
    // Every account lookup (store account id, original transaction id) resolves to the same user;
    // the profile read before the grant finds a fresh account.
    q.maybeSingle = async () => ({
      data: table === 'profiles' && columns === 'id' ? { id: USER_ID } : null,
      error: null,
    })
    return q
  }
  const client = {
    from: (table: string) => ({
      select: (columns: string) => query(table, columns),
      upsert: async (row: Record<string, unknown>) => {
        if (table === 'profiles') state.profileUpserts.push(row)
        else state.attempts.push(row)
        return { error: null }
      },
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
    rpc: async () => ({ data: true, error: null }),
  }
  return { createClient: () => client }
})

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

/** The handler only decodes the payload part; the App Store API response is what it trusts. */
function jws(payload: Record<string, unknown>): string {
  return `${b64url({ alg: 'ES256' })}.${b64url(payload)}.sig`
}

const env: Record<string, string> = {}
let handler: Handler
let appleTransaction: Record<string, unknown>

beforeAll(async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  Object.assign(env, {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role',
    NATIVE_STORE_WEBHOOK_SECRET: SECRET,
    APPLE_IAP_ISSUER_ID: 'issuer',
    APPLE_IAP_KEY_ID: 'KEYID12345',
    APPLE_IAP_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    APPLE_BUNDLE_ID: 'br.com.zero38.app',
  })
  ;(globalThis as Record<string, unknown>).Deno = {
    env: { get: (name: string) => env[name] },
    serve: (fn: Handler) => { handler = fn },
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!String(url).includes('/inApps/v1/transactions/')) throw new Error(`unexpected fetch ${url}`)
    return new Response(JSON.stringify({ signedTransactionInfo: jws(appleTransaction) }), { status: 200 })
  }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await import('../supabase/functions/native-store-webhook/index.ts')
  expect(handler).toBeTypeOf('function')
})

afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (globalThis as Record<string, unknown>).Deno
})

beforeEach(() => {
  state.profileUpserts.length = 0
  state.attempts.length = 0
})

async function notify(transaction: Record<string, unknown>) {
  appleTransaction = {
    transactionId: '2000000123456789',
    originalTransactionId: '2000000123450000',
    productId: 'ios_member_monthly',
    bundleId: env.APPLE_BUNDLE_ID,
    appAccountToken: STORE_ACCOUNT,
    purchaseDate: Date.parse('2026-10-01T12:00:00Z'),
    expiresDate: Date.parse('2999-01-01T00:00:00Z'),
    ...transaction,
  }
  const signedPayload = jws({
    notificationType: 'REVOKE',
    notificationUUID: 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e',
    data: { environment: 'Production', signedTransactionInfo: jws(appleTransaction) },
  })
  const res = await handler(new Request(`https://example.test/native-store-webhook?secret=${SECRET}`, {
    method: 'POST',
    body: JSON.stringify({ signedPayload }),
  }))
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}

describe('native-store-webhook dates on the synchronous path', () => {
  it('applies an Apple revocation whose revocationDate is outside the Date range', async () => {
    // 1e20 ms passes the "is it a number" checks but makes new Date(x).toISOString() throw.
    const reply = await notify({ revocationDate: '100000000000000000000' })
    expect(reply).toEqual({
      status: 200,
      body: expect.objectContaining({ ok: true, provider: 'apple', userId: USER_ID, paid: false, eventType: 'REVOKE' }),
    })
    expect(state.profileUpserts).toHaveLength(1)
    expect(state.profileUpserts[0]).toMatchObject({ id: USER_ID, paid: false, native_store_platform: 'apple' })
  })

  it('grants an Apple purchase whose purchaseDate is outside the Date range', async () => {
    const reply = await notify({ purchaseDate: 1e300 })
    expect(reply).toEqual({
      status: 200,
      body: expect.objectContaining({ ok: true, userId: USER_ID, paid: true, eventType: 'SUBSCRIBED' }),
    })
    expect(state.profileUpserts).toHaveLength(1)
    expect(state.profileUpserts[0]).toMatchObject({ id: USER_ID, paid: true, paid_until: '2999-01-01T00:00:00.000Z' })
    expect(state.profileUpserts[0]).not.toHaveProperty('native_subscription_purchased_at')
  })

  it('keeps an in-range revocation time', async () => {
    const reply = await notify({ revocationDate: Date.parse('2026-10-02T08:00:00Z') })
    expect(reply.status).toBe(200)
    expect(state.profileUpserts[0]).toMatchObject({ id: USER_ID, paid: false })
  })
})
