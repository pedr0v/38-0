// Runtime flags of the multiplayer refactor (decision 10 of docs/multiplayer-refactor-plan.md).
//
// The values live in the FLAGS KV namespace, one key per flag, so a canary moves without a deploy.
// Each isolate keeps them for 30 s. Everything fails to the legacy side: a missing key, an unknown
// value, a KV error or a missing binding reads as the default, and the default of every flag is
// "the new code does nothing". MP_FORCE_LEGACY=1 (environment) ignores the store altogether.
//
// A flag only chooses the runtime of something that starts now. A running room never changes
// runtime, and room behavior flags are fixed at room init (not here).
import type { Env } from './env.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

export type SettlerMode = 'off' | 'dry-run' | 'on'
export type RoomRuntime =
  | { mode: 'edge' }
  | { mode: 'do-staff' }
  | { mode: 'do-percent'; percent: number }
  | { mode: 'do-all' }
export type QueueRuntime = 'edge' | 'do'
export type ReadApiMode = 'off' | 'on'

export type MpFlags = {
  /** MP_SETTLER: who closes seasons, Arena days and Weekend events. */
  settler: SettlerMode
  /** MP_ROOM_RUNTIME: where a new custom room runs. */
  roomRuntime: RoomRuntime
  /** MP_ARENA_RUNTIME, flipped only between Arena windows. */
  arenaRuntime: QueueRuntime
  /** MP_WEEKEND_RUNTIME, flipped only between Weekend events. */
  weekendRuntime: QueueRuntime
  /** MP_READ_API: whether the read routes (/v1/rankings/*) answer, or 503 so the client keeps its RPCs. */
  readApi: ReadApiMode
  /**
   * MP_ROOM_STAFF: the accounts whose new custom rooms go to a Durable Object under
   * MP_ROOM_RUNTIME=do-staff (and under do-percent, whatever their bucket). Account ids, comma or
   * space separated; anything that is not a UUID is skipped. Not a secret, never logged.
   */
  roomStaff: ReadonlySet<string>
}

export const FLAG_KEYS = ['MP_SETTLER', 'MP_ROOM_RUNTIME', 'MP_ARENA_RUNTIME', 'MP_WEEKEND_RUNTIME', 'MP_READ_API', 'MP_ROOM_STAFF'] as const
export type FlagKey = (typeof FLAG_KEYS)[number]

export const DEFAULT_FLAGS: MpFlags = Object.freeze({
  settler: 'off',
  roomRuntime: Object.freeze({ mode: 'edge' }),
  arenaRuntime: 'edge',
  weekendRuntime: 'edge',
  readApi: 'off',
  roomStaff: Object.freeze(new Set<string>()),
})

const FLAGS_FRESH_MS = 30_000

function clean(raw: string | null | undefined): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

export function settlerMode(raw: string | null | undefined): SettlerMode {
  const value = clean(raw)
  return value === 'dry-run' || value === 'on' ? value : 'off'
}

export function roomRuntime(raw: string | null | undefined): RoomRuntime {
  const value = clean(raw)
  if (value === 'do-staff' || value === 'do-all') return { mode: value }
  const percent = /^do-percent:(\d{1,3})$/.exec(value)
  if (percent) {
    const n = Number(percent[1])
    // 0% is the legacy runtime; above 100 is a typo, and a typo never moves rooms.
    if (n >= 1 && n <= 100) return { mode: 'do-percent', percent: n }
  }
  return { mode: 'edge' }
}

export function queueRuntime(raw: string | null | undefined): QueueRuntime {
  return clean(raw) === 'do' ? 'do' : 'edge'
}

export function readApiMode(raw: string | null | undefined): ReadApiMode {
  return clean(raw) === 'on' ? 'on' : 'off'
}

/** The most accounts MP_ROOM_STAFF holds: a canary list, not a rollout. */
export const ROOM_STAFF_MAX = 256
const STAFF_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function roomStaff(raw: string | null | undefined): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const part of clean(raw).split(/[\s,]+/)) {
    if (ids.size >= ROOM_STAFF_MAX) break
    if (STAFF_ID.test(part)) ids.add(part)
  }
  return ids
}

export function parseFlags(raw: Partial<Record<FlagKey, string | null>>): MpFlags {
  return {
    settler: settlerMode(raw.MP_SETTLER),
    roomRuntime: roomRuntime(raw.MP_ROOM_RUNTIME),
    arenaRuntime: queueRuntime(raw.MP_ARENA_RUNTIME),
    weekendRuntime: queueRuntime(raw.MP_WEEKEND_RUNTIME),
    readApi: readApiMode(raw.MP_READ_API),
    roomStaff: roomStaff(raw.MP_ROOM_STAFF),
  }
}

let cached: { flags: MpFlags; readAt: number } | null = null

export function resetFlagsCacheForTests(): void {
  cached = null
}

/** The flags as this isolate sees them now. Never throws. */
export async function readFlags(env: Env, now: number = Date.now()): Promise<MpFlags> {
  if (env.MP_FORCE_LEGACY === '1' || !env.FLAGS) return DEFAULT_FLAGS
  if (cached && now - cached.readAt < FLAGS_FRESH_MS) return cached.flags
  try {
    const store = env.FLAGS
    const values = await Promise.all(FLAG_KEYS.map((key) => store.get(key)))
    const raw: Partial<Record<FlagKey, string | null>> = {}
    FLAG_KEYS.forEach((key, index) => {
      raw[key] = values[index]
    })
    cached = { flags: parseFlags(raw), readAt: now }
    return cached.flags
  } catch (error) {
    // Keep the last answer when the store fails; with none, the defaults. The retry waits for the
    // next window so an outage does not add a failing read to every request.
    console.warn(JSON.stringify({ evt: 'mp-flags-unavailable', error: errorName(error) }))
    cached = { flags: cached?.flags ?? DEFAULT_FLAGS, readAt: now }
    return cached.flags
  }
}
