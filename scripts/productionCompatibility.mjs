import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ENGINE_FINGERPRINT_FROM_SOURCE } from './otaFingerprint.mjs'

export const COMPATIBILITY_FIELDS = [
  ['clientBuildId', 'client build ID'],
  ['engineVersion', 'engine version'],
  ['engineFingerprint', 'engine fingerprint'],
]

function readSource(root, relativePath) {
  return readFileSync(join(root, relativePath), 'utf8')
}

function readStringConstant(root, relativePath, name) {
  const source = readSource(root, relativePath)
  const match = source.match(new RegExp(`export const ${name}\\s*=\\s*'([^']+)'`))
  if (!match) throw new Error(`Could not read ${name} from ${relativePath}.`)
  return match[1]
}

function readIntegerConstant(root, relativePath, name) {
  const source = readSource(root, relativePath)
  const match = source.match(new RegExp(`export const ${name}\\s*=\\s*(\\d+)`))
  if (!match) throw new Error(`Could not read ${name} from ${relativePath}.`)
  return Number(match[1])
}

export function readLocalCompatibility(root) {
  return {
    clientBuildId: readStringConstant(root, 'src/clientBuild.ts', 'CLIENT_BUILD_ID'),
    engineVersion: readIntegerConstant(root, 'src/engine/engineVersion.ts', 'ENGINE_VERSION'),
    previousEngineVersion: readIntegerConstant(root, 'src/engine/engineVersion.ts', 'PREVIOUS_ENGINE_VERSION'),
    engineFingerprint: ENGINE_FINGERPRINT_FROM_SOURCE(root),
  }
}

// The functions stamp the engine version live now. A release ships before its ENGINE_VERSION starts
// (src/engine/engineVersion.ts): until then the server says PREVIOUS_ENGINE_VERSION and, in
// `engineSchedule`, that this build's ENGINE_VERSION starts later. Both answers are this build.
function engineVersionMatches(expected, candidate, nowMs) {
  if (candidate.engineVersion === expected.engineVersion) return true
  const schedule = candidate.engineSchedule && typeof candidate.engineSchedule === 'object' ? candidate.engineSchedule : {}
  const startsAt = typeof schedule.startsAt === 'string' ? Date.parse(schedule.startsAt) : Number.NaN
  return expected.previousEngineVersion !== undefined
    && candidate.engineVersion === expected.previousEngineVersion
    && schedule.version === expected.engineVersion
    && Number.isFinite(startsAt) && nowMs < startsAt
}

export function compatibilityDifferences(expected, actual, nowMs = Date.now()) {
  const candidate = actual && typeof actual === 'object' && !Array.isArray(actual) ? actual : {}
  return COMPATIBILITY_FIELDS
    .filter(([field]) => (field === 'engineVersion'
      ? !engineVersionMatches(expected, candidate, nowMs)
      : candidate[field] !== expected[field]))
    .map(([field, label]) => ({
      field,
      label,
      expected: expected[field],
      actual: candidate[field],
    }))
}

const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1']

// The multiplayer Worker API (mp-api) is probed only when its URL is configured (MP_API_URL): the
// Worker is not deployed everywhere yet, and an empty value must leave the gate as it was.
function mpApiProbeTarget(mpApiUrl) {
  const value = typeof mpApiUrl === 'string' ? mpApiUrl.trim() : ''
  if (!value) return null

  let base
  try {
    base = new URL(value)
  } catch {
    throw new Error('MP_API_URL is not a valid URL.')
  }
  const localHttp = base.protocol === 'http:' && LOCAL_HOSTNAMES.includes(base.hostname)
  if (base.protocol !== 'https:' && !localHttp) {
    throw new Error('MP_API_URL must use https (http is accepted only for localhost and 127.0.0.1).')
  }

  // The origin alone: no path, query or credentials from the configured value.
  return { name: 'mp-api', url: new URL('/v1/probe', base.origin).href, method: 'GET' }
}

export function productionProbeTargets(supabaseUrl, mpApiUrl) {
  const base = new URL(supabaseUrl)
  if (!['http:', 'https:'].includes(base.protocol)) {
    throw new Error('VITE_SUPABASE_URL must use http or https.')
  }
  const mpApi = mpApiProbeTarget(mpApiUrl)

  return [
    {
      name: 'multiplayer-room',
      url: new URL('/functions/v1/multiplayer-room', base).href,
      action: 'engine_probe',
    },
    {
      name: 'daily-challenge-submit',
      url: new URL('/functions/v1/daily-challenge-submit', base).href,
      action: 'client_probe',
    },
    ...(mpApi ? [mpApi] : []),
  ]
}

// One request per target. mp-api is another host: it gets this build's identity in the query string
// and nothing else. The Supabase anon key must never leave the Supabase project.
function probeRequest(target, anonKey, expected) {
  if (target.method === 'GET') {
    const query = new URLSearchParams(COMPATIBILITY_FIELDS.map(([field]) => [field, String(expected[field])]))
    return [`${target.url}?${query}`, { method: 'GET' }]
  }
  return [target.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
    },
    // Multiplayer can bridge an older fingerprint during a server-first rollout.
    // Send this build's identity so the response represents this exact client.
    body: JSON.stringify({ action: target.action, ...expected }),
  }]
}

/**
 * @param {{ supabaseUrl: string, anonKey: string, expected: object, mpApiUrl?: string | null,
 *   fetchImpl?: (url: string, init: RequestInit) => Promise<{ status: number, json(): Promise<unknown> }> }} options
 */
export async function probeProductionCompatibility({
  supabaseUrl,
  anonKey,
  expected,
  fetchImpl = fetch,
  mpApiUrl,
}) {
  if (!anonKey?.trim()) throw new Error('VITE_SUPABASE_ANON_KEY is missing.')

  return Promise.all(productionProbeTargets(supabaseUrl, mpApiUrl).map(async (target) => {
    let response
    try {
      response = await fetchImpl(...probeRequest(target, anonKey, expected))
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`${target.name} probe failed: ${detail}`)
    }

    let payload
    try {
      payload = await response.json()
    } catch {
      throw new Error(`${target.name} returned non-JSON data (HTTP ${response.status}).`)
    }

    return {
      ...target,
      status: response.status,
      payload,
      differences: compatibilityDifferences(expected, payload),
    }
  }))
}

export function displayCompatibilityValue(field, value) {
  if (value === undefined) return 'missing'
  if (field === 'engineFingerprint' && typeof value === 'string') return value.slice(0, 12)
  return JSON.stringify(value)
}
