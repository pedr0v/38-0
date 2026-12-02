// The shell around the engine's auto-draft builder and the replay pool file, shared by the two room
// runtimes: the legacy Edge Function (multiplayer-room/index.ts: startDraft, finalizeExpiredDraft)
// and the Durable Object room (RoomDO, workers/mp-rooms, through RoomDeps.buildAutoDrafts of
// mpCore/room.ts). One implementation of: which pool file a room drafts from and how it is read
// (the header check and the content hash), the stars fallback of the CPU squads, and the cleaning
// of what the builder returns (cleanAutoDrafts, cleanXI).
//
// The engine comes in as a parameter (the bundle's buildAuthoritativeMultiplayerAutoDrafts,
// engineBundle.mjs), as in multiplayerLiveRound.ts: this module imports neither the bundle nor
// anything outside Deno-clean files, and runs unchanged in Deno, workerd and Node.
import type { RoomAutoDraft, RoomAutoDraftInput, RoomAutoDraftResult } from './mpCore/room.ts'
import { cleanDisplayName, cleanName, roomSettings, validCompetition } from './multiplayerResultRows.ts'
import { withReplayPoolContentHash, type HashedReplayPool } from './replayPoolHash.ts'
import { int, record, text, type Row } from './rowValues.ts'

// A replay pool file (ReplayPoolData of engineBundle.d.ts): `v<engine>/<group>.json`, written by
// `npm run replay-pools:upload`.
export interface ReplayPoolFile {
  engineVersion?: number
  pool?: string
  generatedAt?: string
  pools: Record<string, unknown[]>
}

// A pool file as a runtime read it, with the hash of its squads (replayPoolHash.ts).
export type RoomReplayPool = HashedReplayPool<ReplayPoolFile>

// What the shell takes from the engine bundle (engineBundle.d.ts): the bundle module itself
// satisfies it.
export interface AutoDraftEngine {
  buildAuthoritativeMultiplayerAutoDrafts(
    room: Record<string, unknown>,
    players: Record<string, unknown>[],
    pools: ReplayPoolFile,
  ): Record<string, unknown>[]
}

export const XI_POSITIONS = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'PE', 'CA'] as const
const VALID_XI_POSITIONS = new Set<string>(XI_POSITIONS)

export function averageFromXI(xi: Row[]): number | null {
  const ratings = xi.map((p) => Number(p.overall)).filter((n) => Number.isFinite(n))
  if (!ratings.length) return null
  return Math.round(ratings.reduce((sum, n) => sum + n, 0) / ratings.length)
}

export function cleanXIEntry(v: unknown): Row {
  const row = record(v)
  const pos = text(row.pos)
  const name = text(row.name)
  const overall = int(row.overall)
  if (!pos || !VALID_XI_POSITIONS.has(pos) || !name || overall == null) throw new Error('invalid-xi-entry')
  if (/^CPU\s+\d+-\d+$/i.test(name)) throw new Error('fake-cpu-xi-entry')
  return {
    pos,
    name: name.slice(0, 40),
    overall: Math.max(1, Math.min(100, overall)),
  }
}

export function cleanXI(v: unknown): Row[] | null {
  if (!Array.isArray(v) || v.length < 11) return null
  return v.slice(0, 11).map(cleanXIEntry)
}

export function safeXI(v: unknown): Row[] | null {
  try {
    return cleanXI(v)
  } catch {
    return null
  }
}

// Trilingual CPU squad title ({pt,en,es}) produced by the engine bundle. Clients localize it via
// tr(); display_name keeps the canonical single string for old clients and version hashing.
export function cleanDisplayNames(v: unknown): Row | null {
  const row = record(v)
  const pt = cleanDisplayName(row.pt)
  const en = cleanDisplayName(row.en)
  const es = cleanDisplayName(row.es)
  return pt && en && es ? { pt, en, es } : null
}

export function cleanAutoDrafts(v: unknown): Map<number, Row> {
  const map = new Map<number, Row>()
  if (!Array.isArray(v)) return map
  for (const raw of v) {
    const row = record(raw)
    const slotNumber = int(row.slotNumber)
    const xi = cleanXI(row.xi)
    if (!slotNumber || !xi) throw new Error('invalid-auto-draft')
    if (map.has(slotNumber)) throw new Error('duplicate-auto-draft')
    map.set(slotNumber, {
      slotNumber,
      displayName: cleanName(row.displayName),
      displayNames: cleanDisplayNames(row.displayNames),
      average: averageFromXI(xi),
      xi,
    })
  }
  return map
}

// The pool file of a competition's rooms (REPLAY_POOL_CONFIGS, src/engine/dailyReplay.ts).
export function multiplayerReplayPoolGroup(competition: unknown): string | null {
  const key = validCompetition(competition)
  if (!key) return null
  if (key === 'worldcup') return 'multi-selecoes'
  if (key === 'worldcup2026') return 'multi-wc2026'
  return `multi-${key}`
}

// Where the file is, in the Storage bucket of the Edge Functions and in the R2 bucket of the
// Workers alike (decision 6 of docs/multiplayer-refactor-plan.md).
export function multiplayerReplayPoolPath(group: string, engineVersion: number): string {
  return `v${engineVersion}/${group}.json`
}

// The text of the file at multiplayerReplayPoolPath(group, engineVersion), as a pool with its
// content hash. Null when it is not that file (another version or group in its header), has no
// squads or is not JSON: the caller has no pool then.
export async function readReplayPoolFile(body: string, group: string, engineVersion: number, requireHeader = false): Promise<RoomReplayPool | null> {
  try {
    const parsed = record(JSON.parse(body))
    if (requireHeader && (parsed.engineVersion !== engineVersion || parsed.pool !== group)) return null
    if (parsed.engineVersion !== undefined && parsed.engineVersion !== engineVersion) return null
    if (parsed.pool !== undefined && parsed.pool !== group) return null
    return parsed.pools && typeof parsed.pools === 'object'
      ? await withReplayPoolContentHash({ ...(parsed as unknown as ReplayPoolFile), engineVersion })
      : null
  } catch {
    return null
  }
}

// The engine's drafts of a room: one per slot. In a stars room whose pool has fewer top-half
// squads than the room has seats, the CPU and timeout XIs come from the whole pool instead
// (`onStarsFallback` gets the engine's error first, for the log).
export function buildAutoDraftsWithStarsFallback(
  engine: AutoDraftEngine,
  room: Row,
  players: Row[],
  replayPools: ReplayPoolFile,
  onStarsFallback: (error: string) => void,
): Record<string, unknown>[] {
  try {
    return engine.buildAuthoritativeMultiplayerAutoDrafts(room, players, replayPools)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (roomSettings(room).stars !== true || !message.startsWith('cpu-draft-failed:')) throw error

    // A small current-era pool can contain fewer top-half historical squads than the room has
    // seats (World Cup 2026 is the common case). The player-facing draft stays stars-only; this
    // fallback only widens the server-generated CPU and timeout XIs so a full room can start.
    onStarsFallback(message)
    return engine.buildAuthoritativeMultiplayerAutoDrafts({
      ...room,
      settings: { ...roomSettings(room), stars: false },
    }, players, replayPools)
  }
}

// The rows the draft builder reads (buildCpuAutoDraftsFromPool, src/multiplayerDraft.ts), from the
// Durable Object room's input: the seats that stay human. The builder draws a CPU squad for every
// slot without one of them, so the legacy rows of CPU seats and of seats that left (which it
// skips) are not here. A weekend or live draft room's settings are not here either: mp-api does
// not create those on the Durable Object (workers/mp-api/src/roomCreate.ts).
export function roomAutoDraftRows(input: RoomAutoDraftInput): { room: Row; players: Row[] } {
  return {
    room: {
      competition: input.room.competition,
      league: input.room.league,
      mode: input.room.mode,
      capacity: input.room.capacity,
      seed: input.room.seed,
      engine_version: input.room.engineVersion,
      settings: { stars: input.room.stars },
    },
    players: input.humans.map((human) => ({
      id: human.seatId,
      slot_number: human.slot,
      display_name: human.displayName,
      formation_id: human.formationId,
      draft_status: 'joined',
      is_cpu: false,
    })),
  }
}

// The shell's own refusals, which the reducer logs and answers as they are.
const AUTO_DRAFT_ERRORS = new Set(['invalid-auto-draft', 'duplicate-auto-draft', 'invalid-xi-entry', 'fake-cpu-xi-entry', 'missing-auto-drafts'])

function autoDraftError(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (AUTO_DRAFT_ERRORS.has(message)) return message
  // The engine could not draw a squad for a slot (`cpu-draft-failed:<slot>`).
  if (message.startsWith('cpu-draft-failed:')) return 'cpu-draft-failed'
  // The file has no squads for the room's league (MissingReplayPool, `pool-data:<key>`).
  if (message.startsWith('pool-data:')) return 'draft-pool-incomplete'
  return 'auto-draft-exception'
}

// RoomDeps.buildAutoDrafts of the Durable Object room: the drafts startDraft and
// finalizeExpiredDraft build (the builder with the stars fallback, then cleanAutoDrafts), as an
// answer instead of a throw. Without a pool it answers `draft-verifier-unavailable`, the legacy
// code: the reducer keeps the room where it is and tries again.
export function buildRoomAutoDrafts(
  input: RoomAutoDraftInput,
  engine: AutoDraftEngine,
  pool: RoomReplayPool | null,
  onStarsFallback: (error: string) => void = () => {},
): RoomAutoDraftResult {
  if (!pool) return { ok: false, error: 'draft-verifier-unavailable' }
  try {
    const rows = roomAutoDraftRows(input)
    const drafts = cleanAutoDrafts(buildAutoDraftsWithStarsFallback(engine, rows.room, rows.players, pool, onStarsFallback))
    if (drafts.size < input.room.capacity) throw new Error('missing-auto-drafts')
    const bySlot: Record<number, RoomAutoDraft> = {}
    for (const [slot, draft] of drafts) {
      const average = int(draft.average)
      if (average == null) throw new Error('missing-auto-drafts')
      bySlot[slot] = {
        xi: draft.xi as Row[],
        average,
        displayName: String(draft.displayName),
        displayNames: draft.displayNames as RoomAutoDraft['displayNames'],
      }
    }
    return { ok: true, bySlot, poolHash: pool.contentHash }
  } catch (error) {
    return { ok: false, error: autoDraftError(error) }
  }
}
