import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'
// Supabase JWT check, done locally (issue #1, "Auth"; decision 3 of the refactor plan).
//
// Supabase Auth signs access tokens with ES256 and publishes the public keys at
// <project>/auth/v1/.well-known/jwks.json. mp-api verifies the signature with WebCrypto and keeps
// the keys per isolate, so a request costs no call to GoTrue (today's Edge Function makes one per
// request). There is no shared secret in the Worker and no HS256 path: a token that names any
// other algorithm is refused before a key is looked up.
//
// Never log a token, a header or a claim from here. The callers log the failure code only.

export type AuthUser = {
  userId: string
  /** `exp` of the token, in seconds since the epoch. Connect tickets end with it. */
  exp: number
  /** Supabase anonymous sign-in. Decision 5: anonymous users may watch but not take a seat. */
  isAnonymous: boolean
}

export type AuthFailure =
  | 'missing-token'
  | 'invalid-token'
  | 'token-expired'
  // The keys could not be read (Supabase down, or SUPABASE_URL missing). It answers 503, not 401,
  // so a client does not sign the user out because of an outage.
  | 'auth-unavailable'

export type AuthResult = { ok: true; user: AuthUser } | { ok: false; error: AuthFailure }

export type AuthDeps = {
  fetchImpl?: typeof fetch
  /** Milliseconds since the epoch. */
  now?: () => number
}

// Supabase access tokens are 1-2 KB. Anything much larger is not one of ours.
const MAX_TOKEN_LENGTH = 8192
const MAX_JWKS_BYTES = 64 * 1024
const MAX_JWKS_KEYS = 16
const JWKS_FRESH_MS = 10 * 60_000
// A token with an unknown `kid` may come from a key rotation, so the keys are read again, but at
// most this often: random `kid` values must not turn into a request storm against Supabase.
const JWKS_REFETCH_MIN_MS = 60_000
// When Supabase does not answer, keys already in memory stay good for this long.
const JWKS_STALE_MS = 60 * 60_000
const JWKS_TIMEOUT_MS = 3000
// Tolerance for clock difference on `nbf` and `iat`. `exp` gets none.
const CLOCK_SKEW_S = 60

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const KID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/

type KeySet = {
  keys: Map<string, CryptoKey>
  fetchedAt: number
  lastAttemptAt: number
  inflight: Promise<boolean> | null
}

// One key set per Supabase project URL, for the life of the isolate.
const keySets = new Map<string, KeySet>()

export function resetAuthCacheForTests(): void {
  keySets.clear()
}

/** `Authorization: Bearer <token>` only. A token in the URL would end up in logs. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match ? match[1] : null
}

/** The issuer of the project's tokens, or null when the configured URL cannot be trusted. */
export function supabaseIssuer(supabaseUrl: string | undefined): string | null {
  const value = supabaseUrl?.trim() ?? ''
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null
  return `${url.origin}/auth/v1`
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!BASE64URL_PATTERN.test(value)) return null
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

function decodeJsonObject(segment: string): Record<string, unknown> | null {
  const bytes = decodeBase64Url(segment)
  if (!bytes) return null
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

async function importKeys(body: unknown): Promise<Map<string, CryptoKey>> {
  const keys = new Map<string, CryptoKey>()
  const list = body !== null && typeof body === 'object' ? (body as { keys?: unknown }).keys : null
  if (!Array.isArray(list)) return keys
  for (const entry of list.slice(0, MAX_JWKS_KEYS)) {
    if (entry === null || typeof entry !== 'object') continue
    const jwk = entry as Record<string, unknown>
    // Signature keys on P-256 only. Everything else in the set is ignored, not an error.
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') continue
    if (jwk.use !== undefined && jwk.use !== 'sig') continue
    if (jwk.alg !== undefined && jwk.alg !== 'ES256') continue
    if (typeof jwk.kid !== 'string' || !KID_PATTERN.test(jwk.kid)) continue
    if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') continue
    try {
      // Only the public point is passed on: a private `d` in the document must never be imported.
      const key = await crypto.subtle.importKey(
        'jwk',
        { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify'],
      )
      keys.set(jwk.kid, key)
    } catch (error) {
      // A malformed key is skipped; the others still load.
      console.warn(JSON.stringify({ evt: 'mp-api-jwk-skipped', kid: jwk.kid, error: errorName(error) }))
    }
  }
  return keys
}

async function fetchKeys(issuer: string, set: KeySet, deps: Required<AuthDeps>): Promise<boolean> {
  set.lastAttemptAt = deps.now()
  try {
    const response = await deps.fetchImpl(`${issuer}/.well-known/jwks.json`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
    })
    if (!response.ok) return false
    const text = await response.text()
    if (text.length > MAX_JWKS_BYTES) return false
    const keys = await importKeys(JSON.parse(text))
    // An empty answer never replaces keys that work.
    if (keys.size === 0) return false
    set.keys = keys
    set.fetchedAt = deps.now()
    return true
  } catch {
    return false
  }
}

function refreshKeys(issuer: string, set: KeySet, deps: Required<AuthDeps>): Promise<boolean> {
  if (!set.inflight) {
    set.inflight = fetchKeys(issuer, set, deps).finally(() => {
      set.inflight = null
    })
  }
  return set.inflight
}

async function keyFor(
  issuer: string,
  kid: string,
  deps: Required<AuthDeps>,
): Promise<CryptoKey | 'unknown-kid' | 'unavailable'> {
  let set = keySets.get(issuer)
  if (!set) {
    set = { keys: new Map(), fetchedAt: Number.NEGATIVE_INFINITY, lastAttemptAt: Number.NEGATIVE_INFINITY, inflight: null }
    keySets.set(issuer, set)
  }
  const now = deps.now()
  const fresh = now - set.fetchedAt < JWKS_FRESH_MS
  const known = set.keys.get(kid)
  if (known && fresh) return known

  const mayFetch = set.inflight !== null || now - set.lastAttemptAt >= JWKS_REFETCH_MIN_MS
  if (mayFetch) await refreshKeys(issuer, set, deps)

  const usable = deps.now() - set.fetchedAt < JWKS_STALE_MS
  if (!usable) return 'unavailable'
  return set.keys.get(kid) ?? 'unknown-kid'
}

function audienceMatches(aud: unknown): boolean {
  if (typeof aud === 'string') return aud === 'authenticated'
  return Array.isArray(aud) && aud.includes('authenticated')
}

/**
 * Verifies a Supabase access token. It accepts a token only when the signature is ES256 by a key of
 * this project, and the issuer, audience, role, subject and times are the ones Supabase Auth writes
 * for a signed-in user.
 */
export async function verifySupabaseJwt(
  token: string | null,
  supabaseUrl: string | undefined,
  deps: AuthDeps = {},
): Promise<AuthResult> {
  const resolved: Required<AuthDeps> = {
    fetchImpl: deps.fetchImpl ?? ((input, init) => fetch(input, init)),
    now: deps.now ?? (() => Date.now()),
  }
  if (!token) return { ok: false, error: 'missing-token' }
  if (token.length > MAX_TOKEN_LENGTH) return { ok: false, error: 'invalid-token' }
  const parts = token.split('.')
  if (parts.length !== 3) return { ok: false, error: 'invalid-token' }

  const header = decodeJsonObject(parts[0])
  if (!header || header.alg !== 'ES256') return { ok: false, error: 'invalid-token' }
  if (typeof header.kid !== 'string' || !KID_PATTERN.test(header.kid)) return { ok: false, error: 'invalid-token' }
  const signature = decodeBase64Url(parts[2])
  // ES256 in a JWT is the raw r || s pair: 64 bytes, never DER.
  if (!signature || signature.length !== 64) return { ok: false, error: 'invalid-token' }

  const issuer = supabaseIssuer(supabaseUrl)
  if (!issuer) return { ok: false, error: 'auth-unavailable' }

  const key = await keyFor(issuer, header.kid, resolved)
  if (key === 'unavailable') return { ok: false, error: 'auth-unavailable' }
  if (key === 'unknown-kid') return { ok: false, error: 'invalid-token' }

  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  const valid = await crypto.subtle
    .verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, signed)
    .catch(() => false)
  if (!valid) return { ok: false, error: 'invalid-token' }

  // Claims are read only after the signature holds.
  const claims = decodeJsonObject(parts[1])
  if (!claims) return { ok: false, error: 'invalid-token' }
  const nowS = Math.floor(resolved.now() / 1000)
  const { exp, nbf, iat, sub } = claims
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return { ok: false, error: 'invalid-token' }
  if (claims.iss !== issuer || !audienceMatches(claims.aud) || claims.role !== 'authenticated') {
    return { ok: false, error: 'invalid-token' }
  }
  if (typeof sub !== 'string' || !UUID_PATTERN.test(sub)) return { ok: false, error: 'invalid-token' }
  if (nbf !== undefined && (typeof nbf !== 'number' || nbf > nowS + CLOCK_SKEW_S)) return { ok: false, error: 'invalid-token' }
  if (iat !== undefined && (typeof iat !== 'number' || iat > nowS + CLOCK_SKEW_S)) return { ok: false, error: 'invalid-token' }
  if (exp <= nowS) return { ok: false, error: 'token-expired' }

  return {
    ok: true,
    user: { userId: sub.toLowerCase(), exp: Math.floor(exp), isAnonymous: claims.is_anonymous === true },
  }
}

export function authFailureStatus(error: AuthFailure): number {
  return error === 'auth-unavailable' ? 503 : 401
}
