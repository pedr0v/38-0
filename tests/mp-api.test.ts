// mp-api (issue #1, Phase 2, first step): the local JWT check, the flags, the probe and the
// handler. These run the Worker code in Node; tests/mp-workers-runtime.test.ts runs it in workerd.
import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCEPTED_CLIENT_BUILD_IDS, CLIENT_BUILD_ID } from '../src/clientBuild'
import { MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS } from '../src/engine/engineCompatibility'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT_MS, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { compatibilityDifferences } from '../scripts/productionCompatibility.mjs'
import { bearerToken, resetAuthCacheForTests, supabaseIssuer, verifySupabaseJwt } from '../workers/mp-api/src/auth'
import type { Env } from '../workers/mp-api/src/env'
import { DEFAULT_FLAGS, parseFlags, readFlags, resetFlagsCacheForTests, roomRuntime } from '../workers/mp-api/src/flags'
import { handleRequest } from '../workers/mp-api/src/handler'
import { probeFingerprint } from '../workers/mp-api/src/probe'
import { createTestSigner, supabaseClaims, TEST_USER_ID, unsignedToken } from './mp-api-jwt'
import type { TestSigner } from './mp-api-jwt'

const SUPABASE_URL = 'https://project-ref.supabase.co'
const ISSUER = `${SUPABASE_URL}/auth/v1`
const NOW = Date.parse('2026-11-20T12:00:00Z')

type JwksStub = {
  fetchImpl: typeof fetch
  calls: string[]
  /** What the next reads answer: a JWKS document, an HTTP status, or a network error. */
  answer: { keys: unknown[] } | number | 'network-error'
}

function jwksStub(answer: JwksStub['answer']): JwksStub {
  const stub: JwksStub = {
    calls: [],
    answer,
    fetchImpl: (async (input: RequestInfo | URL) => {
      stub.calls.push(String(input))
      if (stub.answer === 'network-error') throw new TypeError('fetch failed')
      if (typeof stub.answer === 'number') return new Response('nope', { status: stub.answer })
      return new Response(JSON.stringify(stub.answer), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch,
  }
  return stub
}

describe('mp-api JWT check', () => {
  let signer: TestSigner
  let jwks: JwksStub
  let now = NOW
  const deps = () => ({ fetchImpl: jwks.fetchImpl, now: () => now })
  const verify = (token: string | null, url: string | undefined = SUPABASE_URL) => verifySupabaseJwt(token, url, deps())
  const claims = (overrides: Record<string, unknown> = {}) => supabaseClaims(ISSUER, now, overrides)

  beforeEach(async () => {
    resetAuthCacheForTests()
    now = NOW
    signer = await createTestSigner()
    jwks = jwksStub(signer.jwks)
  })

  it('accepts a token Supabase Auth signed for a signed-in user', async () => {
    const result = await verify(await signer.sign(claims()))
    expect(result).toEqual({
      ok: true,
      user: { userId: TEST_USER_ID, exp: Math.floor(NOW / 1000) + 3600, isAnonymous: false },
    })
    expect(jwks.calls).toEqual([`${ISSUER}/.well-known/jwks.json`])
  })

  it('reports an anonymous sign-in, and accepts an audience list', async () => {
    const result = await verify(await signer.sign(claims({ is_anonymous: true, aud: ['authenticated'] })))
    expect(result).toMatchObject({ ok: true, user: { isAnonymous: true } })
  })

  it('reads the keys once for many requests', async () => {
    const token = await signer.sign(claims())
    for (let i = 0; i < 5; i++) expect((await verify(token)).ok).toBe(true)
    expect(jwks.calls).toHaveLength(1)
  })

  it('refuses a request with no token without reading the keys', async () => {
    expect(await verify(null)).toEqual({ ok: false, error: 'missing-token' })
    expect(jwks.calls).toHaveLength(0)
  })

  it('refuses every algorithm but ES256 before any key is looked up', async () => {
    const payload = claims()
    // `none`: no signature at all.
    expect(await verify(unsignedToken({ alg: 'none', kid: signer.kid }, payload))).toEqual({ ok: false, error: 'invalid-token' })
    // Algorithm confusion: an HMAC keyed with the public key, which anyone can read.
    const header = { alg: 'HS256', typ: 'JWT', kid: signer.kid }
    const signed = unsignedToken(header, payload).slice(0, -1)
    const hmac = createHmac('sha256', JSON.stringify(signer.jwks.keys[0])).update(signed).digest('base64url')
    expect(await verify(`${signed}.${hmac}`)).toEqual({ ok: false, error: 'invalid-token' })
    // A real ES256 signature under a header that names another algorithm.
    expect(await verify(await signer.sign(payload, { alg: 'RS256', typ: 'JWT', kid: signer.kid }))).toEqual({ ok: false, error: 'invalid-token' })
    expect(await verify(await signer.sign(payload, { alg: 'ES256', typ: 'JWT' }))).toEqual({ ok: false, error: 'invalid-token' })
    expect(jwks.calls).toHaveLength(0)
  })

  it('refuses a token signed by another key, a changed payload and a signature that is not 64 bytes', async () => {
    const stranger = await createTestSigner(signer.kid)
    expect(await verify(await stranger.sign(claims()))).toEqual({ ok: false, error: 'invalid-token' })

    const [head, , signature] = (await signer.sign(claims())).split('.')
    const otherPayload = Buffer.from(JSON.stringify(claims({ sub: '00000000-0000-4000-8000-000000000001' }))).toString('base64url')
    expect(await verify(`${head}.${otherPayload}.${signature}`)).toEqual({ ok: false, error: 'invalid-token' })

    const der = Buffer.concat([Buffer.from([0x30, 0x44]), Buffer.alloc(68, 1)]).toString('base64url')
    expect(await verify(`${head}.${otherPayload}.${der}`)).toEqual({ ok: false, error: 'invalid-token' })
    expect(await verify('a.b')).toEqual({ ok: false, error: 'invalid-token' })
    expect(await verify(`${'a'.repeat(9000)}.b.c`)).toEqual({ ok: false, error: 'invalid-token' })
  })

  it.each([
    ['another issuer', { iss: 'https://other-project.supabase.co/auth/v1' }],
    ['another audience', { aud: 'anon' }],
    ['the service role', { role: 'service_role' }],
    ['the anon role', { role: 'anon' }],
    ['a subject that is not a user id', { sub: 'admin' }],
    ['no subject', { sub: undefined }],
    ['no expiry', { exp: undefined }],
    ['an expiry that is not a number', { exp: '9999999999' }],
    ['a start in the future', { nbf: Math.floor(NOW / 1000) + 600 }],
    ['an issue time in the future', { iat: Math.floor(NOW / 1000) + 600 }],
  ])('refuses a correctly signed token with %s', async (_label, overrides) => {
    expect(await verify(await signer.sign(claims(overrides)))).toEqual({ ok: false, error: 'invalid-token' })
  })

  it('tells an expired token apart, with no grace on the expiry', async () => {
    const token = await signer.sign(claims({ exp: Math.floor(NOW / 1000) + 30 }))
    expect((await verify(token)).ok).toBe(true)
    now = NOW + 30_000
    expect(await verify(token)).toEqual({ ok: false, error: 'token-expired' })
  })

  it('reads the keys again for an unknown key id, at most once a minute', async () => {
    expect((await verify(await signer.sign(claims()))).ok).toBe(true)
    for (let i = 0; i < 20; i++) {
      const forged = await signer.sign(claims(), { alg: 'ES256', typ: 'JWT', kid: `unknown-${i}` })
      expect(await verify(forged)).toEqual({ ok: false, error: 'invalid-token' })
    }
    // The first unknown id came within a minute of the first read, so none of them fetched.
    expect(jwks.calls).toHaveLength(1)

    // Rotation: Supabase now publishes a second key. Its tokens pass after the next allowed read.
    const rotated = await createTestSigner('test-key-2')
    jwks.answer = { keys: [...signer.jwks.keys, ...rotated.jwks.keys] }
    const rotatedToken = await rotated.sign(claims())
    expect(await verify(rotatedToken)).toEqual({ ok: false, error: 'invalid-token' })
    now = NOW + 61_000
    expect((await verify(await rotated.sign(claims()))).ok).toBe(true)
    expect(jwks.calls).toHaveLength(2)
    expect((await verify(await signer.sign(claims()))).ok).toBe(true)
  })

  it('answers auth-unavailable, not invalid-token, when the keys cannot be read', async () => {
    const token = await signer.sign(claims())
    jwks.answer = 'network-error'
    expect(await verify(token)).toEqual({ ok: false, error: 'auth-unavailable' })
    jwks.answer = 500
    now = NOW + 61_000
    expect(await verify(await signer.sign(claims()))).toEqual({ ok: false, error: 'auth-unavailable' })
    // It recovers by itself on the next allowed read.
    jwks.answer = signer.jwks
    now = NOW + 122_000
    expect((await verify(await signer.sign(claims()))).ok).toBe(true)
  })

  it('keeps working on the keys it has for an hour when Supabase stops answering', async () => {
    expect((await verify(await signer.sign(claims()))).ok).toBe(true)
    jwks.answer = 'network-error'
    now = NOW + 30 * 60_000
    expect((await verify(await signer.sign(claims()))).ok).toBe(true)
    now = NOW + 61 * 60_000
    expect(await verify(await signer.sign(claims()))).toEqual({ ok: false, error: 'auth-unavailable' })
  })

  it('never replaces working keys with an empty or malformed answer', async () => {
    expect((await verify(await signer.sign(claims()))).ok).toBe(true)
    jwks.answer = { keys: [] }
    now = NOW + 11 * 60_000
    expect((await verify(await signer.sign(claims()))).ok).toBe(true)
  })

  it('imports only P-256 signature keys, and only their public point', async () => {
    const rsa = { kty: 'RSA', kid: 'rsa-1', n: 'AQAB', e: 'AQAB', alg: 'RS256', use: 'sig' }
    const encryption = { ...signer.jwks.keys[0], kid: 'enc-1', use: 'enc' }
    const withPrivateScalar = { ...signer.jwks.keys[0], d: signer.privateJwk.d }
    jwks.answer = { keys: [rsa, encryption, null, 'junk', withPrivateScalar] }
    expect((await verify(await signer.sign(claims()))).ok).toBe(true)
    const viaEncryptionKey = await signer.sign(claims(), { alg: 'ES256', typ: 'JWT', kid: 'enc-1' })
    expect(await verify(viaEncryptionKey)).toEqual({ ok: false, error: 'invalid-token' })
  })

  it('accepts no token when the project URL is missing or not https', async () => {
    const token = await signer.sign(claims())
    for (const url of [undefined, '', 'not a url', 'http://project-ref.supabase.co', 'ftp://project-ref.supabase.co']) {
      expect(await verifySupabaseJwt(token, url, deps())).toEqual({ ok: false, error: 'auth-unavailable' })
    }
    expect(jwks.calls).toHaveLength(0)
    expect(supabaseIssuer('https://project-ref.supabase.co/')).toBe(ISSUER)
    expect(supabaseIssuer('http://127.0.0.1:54321')).toBe('http://127.0.0.1:54321/auth/v1')
  })

  it('takes the token from the Authorization header only', () => {
    const request = (headers: Record<string, string>, url = 'https://mp.38zero.com.br/v1/whoami') => new Request(url, { headers })
    expect(bearerToken(request({ authorization: 'Bearer abc.def.ghi' }))).toBe('abc.def.ghi')
    expect(bearerToken(request({ authorization: 'bearer abc.def.ghi' }))).toBe('abc.def.ghi')
    expect(bearerToken(request({ authorization: 'Basic abc' }))).toBeNull()
    expect(bearerToken(request({ authorization: 'Bearer a b' }))).toBeNull()
    expect(bearerToken(request({}, 'https://mp.38zero.com.br/v1/whoami?token=abc.def.ghi&access_token=abc.def.ghi'))).toBeNull()
  })
})

describe('mp-api flags', () => {
  beforeEach(() => resetFlagsCacheForTests())

  function kv(values: Record<string, string>, options: { fail?: () => boolean } = {}) {
    const reads: string[] = []
    const store = {
      get: async (key: string) => {
        reads.push(key)
        if (options.fail?.()) throw new Error('kv down')
        return values[key] ?? null
      },
    } as unknown as NonNullable<Env['FLAGS']>
    return { store, reads, values }
  }

  it('reads every flag as "legacy" by default', () => {
    expect(parseFlags({})).toEqual({ settler: 'off', roomRuntime: { mode: 'edge' }, arenaRuntime: 'edge', weekendRuntime: 'edge', readApi: 'off', roomStaff: new Set() })
    expect(DEFAULT_FLAGS).toEqual(parseFlags({}))
  })

  it('accepts only the documented values, and a typo never switches anything on', () => {
    expect(parseFlags({ MP_SETTLER: ' Dry-Run ', MP_ROOM_RUNTIME: 'do-percent:25', MP_ARENA_RUNTIME: 'DO', MP_WEEKEND_RUNTIME: 'do', MP_READ_API: ' On ' })).toEqual({
      settler: 'dry-run',
      roomRuntime: { mode: 'do-percent', percent: 25 },
      arenaRuntime: 'do',
      weekendRuntime: 'do',
      readApi: 'on',
      roomStaff: new Set(),
    })
    expect(parseFlags({ MP_SETTLER: 'true', MP_ROOM_RUNTIME: 'all', MP_ARENA_RUNTIME: 'on', MP_WEEKEND_RUNTIME: '1', MP_READ_API: 'true' })).toEqual(DEFAULT_FLAGS)
    for (const value of ['do-percent:0', 'do-percent:101', 'do-percent:', 'do-percent:2.5', 'do-percent:-5', 'do', 'do-staff ; do-all']) {
      expect(roomRuntime(value)).toEqual({ mode: 'edge' })
    }
    expect(roomRuntime('do-percent:100')).toEqual({ mode: 'do-percent', percent: 100 })
    expect(roomRuntime('do-staff')).toEqual({ mode: 'do-staff' })
    expect(roomRuntime('do-all')).toEqual({ mode: 'do-all' })
  })

  it('reads the store once per 30 seconds per isolate', async () => {
    const { store, reads, values } = kv({ MP_SETTLER: 'dry-run' })
    const env: Env = { FLAGS: store }
    expect((await readFlags(env, NOW)).settler).toBe('dry-run')
    values.MP_SETTLER = 'on'
    expect((await readFlags(env, NOW + 29_000)).settler).toBe('dry-run')
    expect(reads).toHaveLength(6)
    expect((await readFlags(env, NOW + 30_000)).settler).toBe('on')
    expect(reads).toHaveLength(12)
  })

  it('falls to the defaults with no store, and keeps the last answer when the store fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await readFlags({}, NOW)).toEqual(DEFAULT_FLAGS)

      let failing = true
      const { store } = kv({ MP_ROOM_RUNTIME: 'do-staff' }, { fail: () => failing })
      const env: Env = { FLAGS: store }
      expect(await readFlags(env, NOW)).toEqual(DEFAULT_FLAGS)
      failing = false
      expect((await readFlags(env, NOW + 30_000)).roomRuntime).toEqual({ mode: 'do-staff' })
      failing = true
      expect((await readFlags(env, NOW + 60_000)).roomRuntime).toEqual({ mode: 'do-staff' })
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ evt: 'mp-flags-unavailable', error: 'Error' }))
    } finally {
      warn.mockRestore()
    }
  })

  it('MP_FORCE_LEGACY=1 ignores the store', async () => {
    const { store, reads } = kv({ MP_SETTLER: 'on', MP_ROOM_RUNTIME: 'do-all', MP_ARENA_RUNTIME: 'do', MP_WEEKEND_RUNTIME: 'do', MP_READ_API: 'on' })
    expect(await readFlags({ FLAGS: store, MP_FORCE_LEGACY: '1' }, NOW)).toEqual(DEFAULT_FLAGS)
    expect(reads).toHaveLength(0)
  })
})

describe('mp-api handler', () => {
  let signer: TestSigner
  let jwks: JwksStub
  let logs: string[]
  let log: ReturnType<typeof vi.spyOn>
  let error: ReturnType<typeof vi.spyOn>
  const env = (overrides: Env = {}): Env => ({ MP_ENV: 'staging', SUPABASE_URL, ...overrides })
  const call = (path: string, init: RequestInit = {}, overrides: Env = {}) =>
    handleRequest(new Request(`https://mp.38zero.com.br${path}`, init), env(overrides), { fetchImpl: jwks.fetchImpl, now: () => NOW })

  beforeEach(async () => {
    resetAuthCacheForTests()
    signer = await createTestSigner()
    jwks = jwksStub(signer.jwks)
    logs = []
    log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logs.push(String(line)) })
    error = vi.spyOn(console, 'error').mockImplementation((line: unknown) => { logs.push(String(line)) })
  })

  afterEach(() => {
    log.mockRestore()
    error.mockRestore()
  })

  it('probe answers what the release gate compares, with no difference for this build', async () => {
    const response = await call(`/v1/probe?clientBuildId=${CLIENT_BUILD_ID}&engineVersion=${ENGINE_VERSION}&engineFingerprint=${ENGINE_FINGERPRINT}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json() as Record<string, unknown>
    expect(body).toMatchObject({
      ok: true,
      service: 'mp-api',
      env: 'staging',
      clientBuildId: CLIENT_BUILD_ID,
      acceptedClientBuildIds: [...ACCEPTED_CLIENT_BUILD_IDS],
      engineFingerprint: ENGINE_FINGERPRINT,
      engineSchedule: { version: ENGINE_VERSION, startsAt: new Date(ENGINE_VERSION_STARTS_AT_MS).toISOString() },
      // 2026-11-20 is before the start of ENGINE_VERSION.
      engineVersion: NOW < ENGINE_VERSION_STARTS_AT_MS ? PREVIOUS_ENGINE_VERSION : ENGINE_VERSION,
    })
    const expected = {
      clientBuildId: CLIENT_BUILD_ID,
      engineVersion: ENGINE_VERSION,
      previousEngineVersion: PREVIOUS_ENGINE_VERSION,
      engineFingerprint: ENGINE_FINGERPRINT,
    }
    expect(compatibilityDifferences(expected, body, NOW)).toEqual([])
  })

  it('probe reports the caller\'s fingerprint only while it is rollout-compatible', () => {
    expect(probeFingerprint(null)).toBe(ENGINE_FINGERPRINT)
    expect(probeFingerprint(ENGINE_FINGERPRINT)).toBe(ENGINE_FINGERPRINT)
    expect(probeFingerprint('f'.repeat(64))).toBe(ENGINE_FINGERPRINT)
    expect(probeFingerprint('<script>')).toBe(ENGINE_FINGERPRINT)
    for (const compatible of MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS) expect(probeFingerprint(compatible)).toBe(compatible)
  })

  it('whoami answers the token owner and logs neither the token nor the user', async () => {
    const token = await signer.sign(supabaseClaims(ISSUER, NOW))
    const response = await call('/v1/whoami?debug=secret-in-query', { headers: { authorization: `Bearer ${token}` } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      userId: TEST_USER_ID,
      isAnonymous: false,
      expiresAt: new Date((Math.floor(NOW / 1000) + 3600) * 1000).toISOString(),
    })
    expect(logs).toEqual([JSON.stringify({ evt: 'mp-api-request', route: 'whoami', method: 'GET', status: 200, latency_ms: 0 })])
    const everything = logs.join('\n')
    for (const secret of [token, token.split('.')[2], TEST_USER_ID, 'secret-in-query']) expect(everything).not.toContain(secret)
  })

  it('whoami answers 401 for a bad token and 503 when the keys cannot be read', async () => {
    expect((await call('/v1/whoami')).status).toBe(401)
    const forged = await (await createTestSigner(signer.kid)).sign(supabaseClaims(ISSUER, NOW))
    const refused = await call('/v1/whoami', { headers: { authorization: `Bearer ${forged}` } })
    expect(refused.status).toBe(401)
    expect(await refused.json()).toEqual({ ok: false, error: 'invalid-token' })

    resetAuthCacheForTests()
    jwks.answer = 'network-error'
    const down = await call('/v1/whoami', { headers: { authorization: `Bearer ${forged}` } })
    expect(down.status).toBe(503)
    expect(await down.json()).toEqual({ ok: false, error: 'auth-unavailable' })
  })

  it('answers 404 for an unknown path and 405 for a method a route does not take', async () => {
    // A room path with a code no Durable Object room has (7 characters) is not a route.
    for (const path of ['/v1/rooms/ABCDEFG/snapshot', '/v1/rooms/ABCDEF/ws', '/v1/rooms/ABCDEFGH/ticket']) {
      const unknown = await call(path)
      expect(unknown.status).toBe(404)
      expect(await unknown.json()).toEqual({ ok: false, error: 'not-found' })
    }
    const post = await call('/v1/whoami', { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, OPTIONS')
  })

  it('echoes the origin of the site and of the apps, and no other', async () => {
    for (const origin of ['https://38zero.com.br', 'https://38nil.fun', 'https://8nil.fun', 'capacitor://localhost', 'https://localhost']) {
      const response = await call('/v1/probe', { headers: { origin } })
      expect(response.headers.get('access-control-allow-origin')).toBe(origin)
      expect(response.headers.get('vary')).toBe('Origin')
    }
    for (const origin of ['https://example.com', 'https://38zero.com.br.evil.example', 'http://38zero.com.br', 'null']) {
      const response = await call('/v1/probe', { headers: { origin } })
      expect(response.headers.get('access-control-allow-origin')).toBeNull()
      const options = await call('/v1/whoami', { method: 'OPTIONS', headers: { origin } })
      expect(options.status).toBe(204)
      expect(options.headers.get('access-control-allow-origin')).toBeNull()
    }
    const extra = await call('/v1/probe', { headers: { origin: 'http://localhost:5173' } }, { ALLOWED_ORIGINS: 'http://localhost:5173, *, https://ok.example' })
    expect(extra.headers.get('access-control-allow-origin')).toBe('http://localhost:5173')
    const star = await call('/v1/probe', { headers: { origin: 'https://example.com' } }, { ALLOWED_ORIGINS: '*' })
    expect(star.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('MP_API_DISABLED=1 closes every route but the probe', async () => {
    const token = await signer.sign(supabaseClaims(ISSUER, NOW))
    const closed = await call('/v1/whoami', { headers: { authorization: `Bearer ${token}` } }, { MP_API_DISABLED: '1' })
    expect(closed.status).toBe(503)
    expect(await closed.json()).toEqual({ ok: false, error: 'mp-api-disabled' })
    expect(jwks.calls).toHaveLength(0)
    expect((await call('/v1/probe', {}, { MP_API_DISABLED: '1' })).status).toBe(200)
  })

  it('limits by client IP, and lets the request through when the limiter fails', async () => {
    const keys: string[] = []
    const limiter = (success: boolean | 'throw') => ({
      limit: async ({ key }: { key: string }) => {
        keys.push(key)
        if (success === 'throw') throw new Error('limiter down')
        return { success }
      },
    }) as unknown as NonNullable<Env['IP_LIMIT']>
    const token = await signer.sign(supabaseClaims(ISSUER, NOW))
    const headers = { authorization: `Bearer ${token}`, 'cf-connecting-ip': '203.0.113.7' }

    const limited = await call('/v1/whoami', { headers }, { IP_LIMIT: limiter(false) })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')
    expect(jwks.calls).toHaveLength(0)
    expect((await call('/v1/whoami', { headers }, { IP_LIMIT: limiter(true) })).status).toBe(200)
    expect((await call('/v1/whoami', { headers }, { IP_LIMIT: limiter('throw') })).status).toBe(200)
    expect(keys).toEqual(['203.0.113.7', '203.0.113.7', '203.0.113.7'])
  })

  it('writes one metrics point per request, and a metrics failure does not fail the request', async () => {
    const points: unknown[] = []
    const METRICS = { writeDataPoint: (point: unknown) => { points.push(point) } } as unknown as NonNullable<Env['METRICS']>
    await call('/v1/probe', {}, { METRICS })
    expect(points).toEqual([{ blobs: ['probe', 'GET', '200'], doubles: [0], indexes: ['probe'] }])
    const broken = { writeDataPoint: () => { throw new Error('dataset down') } } as unknown as NonNullable<Env['METRICS']>
    expect((await call('/v1/probe', {}, { METRICS: broken })).status).toBe(200)
  })

  it('answers 500 "internal" on an unexpected error and logs the error class only', async () => {
    const token = await signer.sign(supabaseClaims(ISSUER, NOW))
    // Every expected failure has its own answer, so the unexpected one is forced: reading the
    // kill switch throws, with text that looks like a secret.
    const broken = new Proxy(env(), {
      get: (target, key) => {
        if (key === 'MP_API_DISABLED') throw new RangeError('token=abc.def.ghi')
        return Reflect.get(target, key)
      },
    })
    const response = await handleRequest(
      new Request('https://mp.38zero.com.br/v1/whoami', { headers: { authorization: `Bearer ${token}` } }),
      broken,
      { fetchImpl: jwks.fetchImpl, now: () => NOW },
    )
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ ok: false, error: 'internal' })
    expect(logs[0]).toBe(JSON.stringify({ evt: 'mp-api-error', route: 'whoami', error: 'RangeError' }))
    expect(logs.join('\n')).not.toContain('abc.def.ghi')
  })
})
