import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { CLIENT_BUILD_ID } from '../src/clientBuild'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import {
  compatibilityDifferences,
  probeProductionCompatibility,
  productionProbeTargets,
  readLocalCompatibility,
} from '../scripts/productionCompatibility.mjs'

const current = {
  clientBuildId: CLIENT_BUILD_ID,
  engineVersion: ENGINE_VERSION,
  previousEngineVersion: PREVIOUS_ENGINE_VERSION,
  engineFingerprint: ENGINE_FINGERPRINT,
}

describe('production compatibility gate', () => {
  it('reads the compatibility identity shipped by the local source', () => {
    expect(readLocalCompatibility(process.cwd())).toEqual(current)
  })

  it('takes the previous version as this build while the server says the next one starts later', () => {
    const startsAt = '2026-11-30T03:00:00.000Z'
    const before = Date.parse(startsAt) - 60_000
    const server = { ...current, engineVersion: PREVIOUS_ENGINE_VERSION, engineSchedule: { version: ENGINE_VERSION, startsAt } }
    // Deployed on the eve: the functions play the previous version until the start.
    expect(compatibilityDifferences(current, server, before)).toEqual([])
    // After the start the server must say ENGINE_VERSION; still saying the previous one is a skew.
    expect(compatibilityDifferences(current, server, Date.parse(startsAt)).map((difference) => difference.field)).toEqual(['engineVersion'])
    // An older server (no schedule of this version) is a skew too.
    expect(compatibilityDifferences(current, { ...server, engineSchedule: undefined }, before).map((difference) => difference.field)).toEqual(['engineVersion'])
    expect(compatibilityDifferences(current, { ...server, engineSchedule: { version: PREVIOUS_ENGINE_VERSION, startsAt } }, before).map((difference) => difference.field)).toEqual(['engineVersion'])
  })

  it('reports each incompatible or missing production field', () => {
    expect(compatibilityDifferences(current, {
      clientBuildId: 'old-client',
      engineVersion: ENGINE_VERSION - 1,
    }).map((difference) => difference.field)).toEqual([
      'clientBuildId',
      'engineVersion',
      'engineFingerprint',
    ])
    expect(compatibilityDifferences(current, current)).toEqual([])
  })

  it('probes the multiplayer and Daily functions independently', async () => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => ({
      status: 401,
      json: async () => current,
      request: init,
    }))

    const results = await probeProductionCompatibility({
      supabaseUrl: 'https://project.supabase.co/path',
      anonKey: 'public-anon-key',
      expected: current,
      fetchImpl,
    })

    expect(productionProbeTargets('https://project.supabase.co')).toEqual([
      {
        name: 'multiplayer-room',
        url: 'https://project.supabase.co/functions/v1/multiplayer-room',
        action: 'engine_probe',
      },
      {
        name: 'daily-challenge-submit',
        url: 'https://project.supabase.co/functions/v1/daily-challenge-submit',
        action: 'client_probe',
      },
    ])
    expect(results).toHaveLength(2)
    expect(results.every((result) => result.differences.length === 0)).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
      action: 'engine_probe',
      ...current,
    })
    expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body))).toEqual({
      action: 'client_probe',
      ...current,
    })
  })
})

describe('optional mp-api probe', () => {
  const supabaseUrl = 'https://project.supabase.co'
  const anonKey = 'public-anon-key'
  const answering = (mpApiAnswer: object = current) => vi.fn(async (...[url]: [string, RequestInit]) => ({
    status: 200,
    json: async () => (new URL(url).pathname === '/v1/probe' ? mpApiAnswer : current),
  }))
  // The script types fetchImpl as the global fetch; this stand-in only answers status and json().
  const probe = (fetchImpl: ReturnType<typeof answering>, mpApiUrl?: string | null) => probeProductionCompatibility({
    supabaseUrl,
    anonKey,
    expected: current,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    mpApiUrl,
  })
  // What the gate sent before mp-api existed. It must stay like this while MP_API_URL is not set.
  const supabaseRequests = [
    ['multiplayer-room', 'engine_probe'],
    ['daily-challenge-submit', 'client_probe'],
  ].map(([name, action]) => [`${supabaseUrl}/functions/v1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: anonKey, Authorization: `Bearer ${anonKey}` },
    body: JSON.stringify({ action, ...current }),
  }])

  it('changes no target and no request while the MP API URL is unset or empty', async () => {
    const targets = productionProbeTargets(supabaseUrl)
    expect(targets.map((target) => Object.keys(target))).toEqual([['name', 'url', 'action'], ['name', 'url', 'action']])

    for (const mpApiUrl of [undefined, null, '', '   ']) {
      expect(productionProbeTargets(supabaseUrl, mpApiUrl), String(mpApiUrl)).toStrictEqual(targets)
      const fetchImpl = answering()
      const results = await probe(fetchImpl, mpApiUrl)
      expect(results.map((result) => result.name), String(mpApiUrl)).toEqual(['multiplayer-room', 'daily-challenge-submit'])
      expect(fetchImpl.mock.calls, String(mpApiUrl)).toStrictEqual(supabaseRequests)
    }
  })

  it('adds a GET /v1/probe that carries the build identity and never the Supabase key', async () => {
    expect(productionProbeTargets(supabaseUrl, ' https://mp.38zero.com.br/ ')).toStrictEqual([
      ...productionProbeTargets(supabaseUrl),
      { name: 'mp-api', url: 'https://mp.38zero.com.br/v1/probe', method: 'GET' },
    ])
    // Only the origin is kept: a path, query or credentials in the variable never reach the request.
    expect(productionProbeTargets(supabaseUrl, 'https://user:secret@mp-staging.38zero.com.br/base?x=1#y')[2].url)
      .toBe('https://mp-staging.38zero.com.br/v1/probe')
    for (const local of ['http://localhost:8787', 'http://127.0.0.1:8787']) {
      expect(productionProbeTargets(supabaseUrl, local)[2].url, local).toBe(`${local}/v1/probe`)
    }

    const fetchImpl = answering()
    const results = await probe(fetchImpl, 'https://mp.38zero.com.br')

    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(fetchImpl.mock.calls.slice(0, 2)).toStrictEqual(supabaseRequests)
    const [url, init] = fetchImpl.mock.calls[2]
    const requested = new URL(url)
    expect(requested.origin + requested.pathname).toBe('https://mp.38zero.com.br/v1/probe')
    expect([...requested.searchParams]).toEqual([
      ['clientBuildId', CLIENT_BUILD_ID],
      ['engineVersion', String(ENGINE_VERSION)],
      ['engineFingerprint', ENGINE_FINGERPRINT],
    ])
    expect(init).toStrictEqual({ method: 'GET' })
    expect(JSON.stringify(fetchImpl.mock.calls[2])).not.toContain(anonKey)
    expect(results.map((result) => result.name)).toEqual(['multiplayer-room', 'daily-challenge-submit', 'mp-api'])
    expect(results[2]).toMatchObject({ url: 'https://mp.38zero.com.br/v1/probe', status: 200, differences: [] })
  })

  it('refuses an MP API URL that is malformed or is not https outside the local machine', async () => {
    const refused = [
      'http://mp.38zero.com.br',
      'http://localhost.example.com',
      'ws://localhost:8787',
      'wss://mp.38zero.com.br',
      'mp.38zero.com.br',
      'not a url',
      'https://',
    ]
    for (const mpApiUrl of refused) {
      expect(() => productionProbeTargets(supabaseUrl, mpApiUrl), mpApiUrl).toThrow(/^MP_API_URL /)
      const fetchImpl = answering()
      await expect(probe(fetchImpl, mpApiUrl), mpApiUrl).rejects.toThrow(/^MP_API_URL /)
      // A bad value stops the gate before any request leaves.
      expect(fetchImpl, mpApiUrl).not.toHaveBeenCalled()
    }
    expect(() => productionProbeTargets(supabaseUrl, 'http://mp.38zero.com.br')).toThrow('MP_API_URL must use https')
    expect(() => productionProbeTargets(supabaseUrl, 'not a url')).toThrow('MP_API_URL is not a valid URL.')
  })

  it('reports a mismatch in the mp-api answer like the other targets', async () => {
    const stale = answering({ ...current, engineFingerprint: 'stale-fingerprint' })
    const results = await probe(stale, 'https://mp.38zero.com.br')

    expect(results.map((result) => [result.name, result.differences.map((difference) => difference.field)])).toEqual([
      ['multiplayer-room', []],
      ['daily-challenge-submit', []],
      ['mp-api', ['engineFingerprint']],
    ])
    expect(results[2].differences[0]).toMatchObject({ expected: ENGINE_FINGERPRINT, actual: 'stale-fingerprint' })
  })

  it('reads the MP API URL from the environment in the production-ready gate', () => {
    // scripts/ota.mjs runs this gate through `npm run app:production-ready`, so it inherits the variable.
    const gate = readFileSync(resolve(process.cwd(), 'scripts/app-production-ready.mjs'), 'utf8')
    expect(gate).toContain('mpApiUrl: process.env.MP_API_URL')
  })
})
