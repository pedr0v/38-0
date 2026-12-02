// Test helpers for the mp-api JWT check: an ES256 key pair, its JWKS document and signed tokens,
// in the shape Supabase Auth issues them.
import { webcrypto } from 'node:crypto'

const subtle = webcrypto.subtle

function base64Url(bytes: Uint8Array | string): string {
  const buffer = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes)
  return buffer.toString('base64url')
}

export type TestSigner = {
  kid: string
  jwks: { keys: Record<string, unknown>[] }
  privateJwk: Record<string, unknown>
  /** Signs `header.payload` as given: the tests also sign bad headers and bad claims. */
  sign: (payload: Record<string, unknown>, header?: Record<string, unknown>) => Promise<string>
}

export async function createTestSigner(kid = 'test-key-1'): Promise<TestSigner> {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const publicJwk = await subtle.exportKey('jwk', pair.publicKey) as Record<string, unknown>
  const privateJwk = await subtle.exportKey('jwk', pair.privateKey) as Record<string, unknown>
  return {
    kid,
    jwks: { keys: [{ kty: 'EC', crv: 'P-256', x: publicJwk.x, y: publicJwk.y, kid, alg: 'ES256', use: 'sig' }] },
    privateJwk,
    async sign(payload, header = { alg: 'ES256', typ: 'JWT', kid }) {
      const signed = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`
      const signature = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, Buffer.from(signed, 'utf8'))
      return `${signed}.${base64Url(new Uint8Array(signature))}`
    },
  }
}

export const TEST_USER_ID = '6f1c1c52-6f0f-4f43-9c61-0d6a4c1f2b11'

/** Claims of a signed-in user, as Supabase Auth writes them. */
export function supabaseClaims(issuer: string, nowMs: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const nowS = Math.floor(nowMs / 1000)
  return {
    iss: issuer,
    aud: 'authenticated',
    role: 'authenticated',
    sub: TEST_USER_ID,
    iat: nowS - 10,
    exp: nowS + 3600,
    is_anonymous: false,
    ...overrides,
  }
}

export function unsignedToken(header: Record<string, unknown>, payload: Record<string, unknown>, signature = ''): string {
  return `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}.${signature}`
}
