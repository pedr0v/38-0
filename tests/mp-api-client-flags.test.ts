// The flag epoch of the client on mp-api (workers/mp-api/src/clientFlags.ts): GET /v1/client-flags.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLIENT_FLAGS_KEY,
  DEFAULT_CLIENT_FLAGS,
  parseClientFlags,
  readClientFlags,
  resetClientFlagsCacheForTests,
} from '../workers/mp-api/src/clientFlags'
import type { Env } from '../workers/mp-api/src/env'
import { handleRequest } from '../workers/mp-api/src/handler'

const NOW = Date.parse('2026-12-18T12:00:00Z')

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

const call = (path: string, init: RequestInit = {}, env: Env = {}, now = NOW) =>
  handleRequest(new Request(`https://mp.38zero.com.br${path}`, init), { MP_ENV: 'staging', ...env }, { now: () => now })

let warnings: string[]

beforeEach(() => {
  resetClientFlagsCacheForTests()
  warnings = []
  vi.spyOn(console, 'warn').mockImplementation((line: unknown) => { warnings.push(String(line)) })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('mp-api client flags: the stored value', () => {
  it('reads an epoch and a kill list of flag names, deduplicated and bounded', () => {
    expect(parseClientFlags('{"epoch":7,"off":["match_3d","match_3d","career_mode"]}')).toEqual({ epoch: 7, off: ['match_3d', 'career_mode'] })
    expect(parseClientFlags('{"epoch":0}')).toEqual({ epoch: 0, off: [] })
    expect(parseClientFlags('{"epoch":3,"off":["Bad-Name",4,"ok_flag",""]}')).toEqual({ epoch: 3, off: ['ok_flag'] })
    const many = Array.from({ length: 40 }, (_, i) => `flag_${i}`)
    expect(parseClientFlags(JSON.stringify({ epoch: 1, off: many }))?.off).toHaveLength(32)
  })

  it.each([
    null, '', 'not json', '[]', '{}', '{"epoch":-1}', '{"epoch":1.5}', '{"epoch":"3"}',
    `{"epoch":${Number.MAX_SAFE_INTEGER + 2}}`, '{"epoch":1,"off":"match_3d"}',
  ])('rejects %j', (raw) => {
    expect(parseClientFlags(raw)).toBeNull()
  })

  it('reads the store once per 30 seconds per isolate', async () => {
    const { store, reads, values } = kv({ [CLIENT_FLAGS_KEY]: '{"epoch":1}' })
    expect(await readClientFlags({ FLAGS: store }, NOW)).toEqual({ epoch: 1, off: [] })
    values[CLIENT_FLAGS_KEY] = '{"epoch":2,"off":["match_3d"]}'
    expect(await readClientFlags({ FLAGS: store }, NOW + 29_000)).toEqual({ epoch: 1, off: [] })
    expect(reads).toEqual([CLIENT_FLAGS_KEY])
    expect(await readClientFlags({ FLAGS: store }, NOW + 30_000)).toEqual({ epoch: 2, off: ['match_3d'] })
    expect(reads).toHaveLength(2)
  })

  it('answers epoch 0 with nothing off when there is no store or no value', async () => {
    expect(await readClientFlags({}, NOW)).toEqual(DEFAULT_CLIENT_FLAGS)
    expect(await readClientFlags({ FLAGS: kv({}).store }, NOW)).toEqual({ epoch: 0, off: [] })
  })

  it('keeps the last value it read when the store fails or holds something else, and retries in the next window', async () => {
    let down = false
    const { store, reads, values } = kv({ [CLIENT_FLAGS_KEY]: '{"epoch":4,"off":["match_3d"]}' }, { fail: () => down })
    expect(await readClientFlags({ FLAGS: store }, NOW)).toEqual({ epoch: 4, off: ['match_3d'] })
    down = true
    expect(await readClientFlags({ FLAGS: store }, NOW + 30_000)).toEqual({ epoch: 4, off: ['match_3d'] })
    expect(await readClientFlags({ FLAGS: store }, NOW + 45_000)).toEqual({ epoch: 4, off: ['match_3d'] })
    expect(reads).toHaveLength(2)
    down = false
    values[CLIENT_FLAGS_KEY] = 'oops'
    expect(await readClientFlags({ FLAGS: store }, NOW + 60_000)).toEqual({ epoch: 4, off: ['match_3d'] })
    expect(warnings.map(line => JSON.parse(line).evt)).toEqual(['mp-client-flags-unavailable', 'mp-client-flags-invalid'])
  })

  it('answers the default when the store fails before it read anything', async () => {
    const { store } = kv({}, { fail: () => true })
    expect(await readClientFlags({ FLAGS: store }, NOW)).toEqual(DEFAULT_CLIENT_FLAGS)
  })
})

describe('mp-api client flags: GET /v1/client-flags', () => {
  it('answers the epoch with no cache, and asks nothing of PostHog', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const { store } = kv({ [CLIENT_FLAGS_KEY]: '{"epoch":12,"off":["match_3d"]}' })
    const response = await call('/v1/client-flags', {}, { FLAGS: store })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ epoch: 12, off: ['match_3d'] })
    expect(fetchSpy).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('never answers 5xx because of the store, and keeps working with MP_API_DISABLED', async () => {
    const { store } = kv({}, { fail: () => true })
    const down = await call('/v1/client-flags', {}, { FLAGS: store })
    expect(down.status).toBe(200)
    expect(await down.json()).toEqual({ epoch: 0, off: [] })
    resetClientFlagsCacheForTests()
    const disabled = await call('/v1/client-flags', {}, { MP_API_DISABLED: '1', FLAGS: kv({ [CLIENT_FLAGS_KEY]: '{"epoch":2}' }).store })
    expect(disabled.status).toBe(200)
    expect(await disabled.json()).toEqual({ epoch: 2, off: [] })
  })

  it('answers the site and the apps (CORS), GET only', async () => {
    for (const origin of ['https://38zero.com.br', 'capacitor://localhost', 'https://localhost']) {
      const response = await call('/v1/client-flags', { headers: { origin } })
      expect(response.headers.get('access-control-allow-origin')).toBe(origin)
    }
    const other = await call('/v1/client-flags', { headers: { origin: 'https://example.com' } })
    expect(other.headers.get('access-control-allow-origin')).toBeNull()
    const post = await call('/v1/client-flags', { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, OPTIONS')
  })

  it('limits by client IP, and answers when the limiter fails', async () => {
    const keys: string[] = []
    const limiter = (success: boolean | 'throw') => ({
      limit: async ({ key }: { key: string }) => {
        keys.push(key)
        if (success === 'throw') throw new Error('limiter down')
        return { success }
      },
    }) as unknown as NonNullable<Env['FLAGS_IP_LIMIT']>
    const headers = { 'cf-connecting-ip': '203.0.113.9' }
    const limited = await call('/v1/client-flags', { headers }, { FLAGS_IP_LIMIT: limiter(false) })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')
    expect((await call('/v1/client-flags', { headers }, { FLAGS_IP_LIMIT: limiter(true) })).status).toBe(200)
    expect((await call('/v1/client-flags', { headers }, { FLAGS_IP_LIMIT: limiter('throw') })).status).toBe(200)
    expect(keys).toEqual(['203.0.113.9', '203.0.113.9', '203.0.113.9'])
  })

  it('has a limit of its own: exhausting it leaves the other routes alone, and the other way round', async () => {
    const denied = { limit: async () => ({ success: false }) } as unknown as NonNullable<Env['IP_LIMIT']>
    const open = { limit: async () => ({ success: true }) } as unknown as NonNullable<Env['FLAGS_IP_LIMIT']>
    const headers = { 'cf-connecting-ip': '203.0.113.9' }
    const flagsSpent = { FLAGS_IP_LIMIT: denied, IP_LIMIT: open }
    expect((await call('/v1/client-flags', { headers }, flagsSpent)).status).toBe(429)
    expect((await call('/v1/whoami', { headers }, flagsSpent)).status).not.toBe(429)
    const othersSpent = { FLAGS_IP_LIMIT: open, IP_LIMIT: denied }
    expect((await call('/v1/client-flags', { headers }, othersSpent)).status).toBe(200)
    expect((await call('/v1/whoami', { headers }, othersSpent)).status).toBe(429)
  })
})
