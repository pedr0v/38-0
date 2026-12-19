// The flag epoch of the client (src/remoteFlags.ts): GET /v1/client-flags.
//
// PostHog bills every /flags request, so a device keeps its answer and asks again only when this
// epoch moves (`npm run flags:bump`). `off` is the kill switch: a flag listed there is off on every
// device that reads the epoch, without asking PostHog.
//
// The value is one KV key, CLIENT_FLAGS_EPOCH = {"epoch": <integer>, "off": ["<flag>"]}. Each
// isolate keeps it for 30 s. The answer itself is not cached (no-store): the Worker runs for every
// request on its custom domain anyway, and the device keeps its own copy for a minute. A value
// that does not parse or a KV error answer the last value this isolate read, else epoch 0 with
// nothing off: the route never answers 5xx because of the store. A missing key is epoch 0.
import type { Env } from './env.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

export const CLIENT_FLAGS_KEY = 'CLIENT_FLAGS_EPOCH'
export const CLIENT_FLAGS_FRESH_MS = 30_000
// A kill list, not a rollout: the client has a handful of flags.
export const CLIENT_FLAGS_OFF_MAX = 32

export type ClientFlags = { epoch: number; off: string[] }

export const DEFAULT_CLIENT_FLAGS: ClientFlags = Object.freeze({ epoch: 0, off: Object.freeze([]) as unknown as string[] })

const FLAG_NAME = /^[a-z][a-z0-9_]{0,63}$/

/** The epoch and the kill list of a stored value, or null when it is not one. */
export function parseClientFlags(raw: string | null | undefined): ClientFlags | null {
  if (typeof raw !== 'string') return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { epoch, off } = value as Record<string, unknown>
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0) return null
  if (off !== undefined && !Array.isArray(off)) return null
  const names = [...new Set((off ?? []).filter((name): name is string => typeof name === 'string' && FLAG_NAME.test(name)))]
  return { epoch, off: names.slice(0, CLIENT_FLAGS_OFF_MAX) }
}

let cached: { flags: ClientFlags; readAt: number } | null = null

export function resetClientFlagsCacheForTests(): void {
  cached = null
}

/** The client flags as this isolate sees them now. Never throws. */
export async function readClientFlags(env: Env, now: number = Date.now()): Promise<ClientFlags> {
  if (cached && now - cached.readAt >= 0 && now - cached.readAt < CLIENT_FLAGS_FRESH_MS) return cached.flags
  const last = cached?.flags ?? DEFAULT_CLIENT_FLAGS
  if (!env.FLAGS) return DEFAULT_CLIENT_FLAGS
  try {
    const raw = await env.FLAGS.get(CLIENT_FLAGS_KEY)
    const flags = raw === null ? DEFAULT_CLIENT_FLAGS : parseClientFlags(raw)
    if (!flags) console.warn(JSON.stringify({ evt: 'mp-client-flags-invalid' }))
    cached = { flags: flags ?? last, readAt: now }
  } catch (error) {
    // The retry waits for the next window, so an outage does not add a failing read to each request.
    console.warn(JSON.stringify({ evt: 'mp-client-flags-unavailable', error: errorName(error) }))
    cached = { flags: last, readAt: now }
  }
  return cached.flags
}
