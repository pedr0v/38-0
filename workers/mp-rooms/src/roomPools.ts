// The replay pools of the rooms: the squads a room's draft is drawn from (the CPU seats, the
// fallback XI of a human seat), one JSON file per competition and engine version in R2
// (`v<engine>/<group>.json`, the files `npm run replay-pools:upload` writes to Storage; decision 6
// of docs/multiplayer-refactor-plan.md).
//
// The reducer is synchronous and takes the pool through its deps, so the shell reads the file
// before it delivers an input to a room that can still draw from it (roomNeedsReplayPool: the
// lobby and the draft). Two parts:
//   - ReplayPoolCache: the parsed files of this isolate, shared by its rooms, bounded in bytes.
//     A file is asked for again after ROOM_POOL_FRESH_MS with its etag, so an upload reaches a
//     running isolate without a deploy and an unchanged file costs no download.
//   - RoomPoolHolder: the pool one room draws from. A room in its draft draws only from the pool it
//     started on (state.replayPoolHash): after an upload or a restart of its object it reads that
//     pool's own copy (`v<engine>/<group>/<hash>.json`, which `npm run mp:pools` writes next to the
//     file and never replaces), and without it the room waits instead of drawing from another pool.
//
// Without a pool (no binding, no file, a file of another version, R2 slow or failing) the deps
// answer as the reducer expects of a missing pool: the start of the draft and the sweep of an
// expired one are refused and tried again, and nothing is drawn from half a file.
//
// No `cloudflare:workers` here: the bucket is an interface R2Bucket satisfies, so Node tests run
// the same code over a fake bucket.
import type { RoomLog, RoomState } from '../../../supabase/functions/_shared/mpCore/room.ts'
import { roomNeedsReplayPool } from '../../../supabase/functions/_shared/mpCore/room.ts'
import { isReplayPoolHash } from '../../../supabase/functions/_shared/replayPoolHash.ts'
import {
  multiplayerReplayPoolGroup,
  multiplayerReplayPoolPath,
  readReplayPoolFile,
  type RoomReplayPool,
} from '../../../supabase/functions/_shared/multiplayerAutoDrafts.ts'
import { errorName, NOT_AN_ERROR } from '../../../supabase/functions/_shared/errorLabel.ts'

// What the cache reads of an R2 object. `text` is missing on the answer to a conditional read
// whose etag still matches (R2 returns the object without its body).
export interface ReplayPoolObject {
  etag: string
  size: number
  text?: () => Promise<string>
}

export interface ReplayPoolBucket {
  get(key: string, options?: { onlyIf: { etagDoesNotMatch: string } }): Promise<ReplayPoolObject | null>
}

// A cached file is used without asking R2 for this long.
export const ROOM_POOL_FRESH_MS = 5 * 60 * 1000
// After a read that gave no pool (no file, a failure, a slow answer), the next one waits this long:
// the inputs of a room in the lobby do not each ask R2 for a file that is not there.
export const ROOM_POOL_RETRY_MS = 5 * 1000
// How long an input waits for R2. The read goes on after it, and its file serves the next input.
export const ROOM_POOL_READ_TIMEOUT_MS = 3 * 1000
// A read that never answered is given up after this long, and the next load starts another.
export const ROOM_POOL_READ_ABANDON_MS = 30 * 1000
// The largest file read (the largest today is multi-weekend, 6.2 MB; a room's own is under 2 MB).
export const ROOM_POOL_FILE_BYTES_MAX = 16 * 1024 * 1024
// The files kept, in bytes of JSON (a parsed file takes about twice that of heap, measured in the
// plan: 5.9 MB -> 13 MB). The least recently used go first; the one just read always stays.
export const ROOM_POOL_CACHE_BYTES = 24 * 1024 * 1024

interface CachedPool {
  pool: RoomReplayPool
  etag: string
  bytes: number
  checkedAt: number
  // The copy of one pool by its hash: never replaced, so never asked for again.
  pinned: boolean
}

// Where `npm run mp:pools` keeps the copy of a pool by the hash of its squads (scripts/mp-workers.mjs,
// replayPoolPinnedKey): written before the file of the group, and never replaced.
export function replayPoolPinnedPath(group: string, engineVersion: number, hash: string): string {
  return `v${engineVersion}/${group}/${hash}.json`
}

interface PoolRead {
  startedAt: number
  result: Promise<RoomReplayPool | null>
}

const TIMED_OUT = Symbol('timed-out')

function poolErrorName(error: unknown): string {
  const name = errorName(error)
  return /^[A-Za-z0-9-]{1,40}$/.test(name) ? name : NOT_AN_ERROR
}

// Whether a pool is the file of this competition and engine version.
export function replayPoolIsFor(pool: RoomReplayPool, competition: string, engineVersion: number): boolean {
  const group = multiplayerReplayPoolGroup(competition)
  return group != null && pool.engineVersion === engineVersion && (pool.pool === undefined || pool.pool === group)
}

export class ReplayPoolCache {
  // Insertion order is the order of use: the first key is the least recently used.
  readonly #pools = new Map<string, CachedPool>()
  readonly #failedAt = new Map<string, number>()
  readonly #reads = new Map<string, PoolRead>()
  readonly #clock: () => number
  #unboundLogged = false

  constructor(clock: () => number = () => Date.now()) {
    this.#clock = clock
  }

  // The paths kept, least recently used first, and their bytes.
  kept(): { path: string; bytes: number }[] {
    return [...this.#pools].map(([path, cached]) => ({ path, bytes: cached.bytes }))
  }

  // The pool of a competition's rooms on an engine version, or null when there is none to give.
  // Never throws. A file read before is given back when R2 cannot be asked or does not answer: a
  // pool that may be one upload old still starts a room, and the room notes its hash.
  async load(bucket: ReplayPoolBucket | null, competition: string, engineVersion: number, log: (entry: RoomLog) => void): Promise<RoomReplayPool | null> {
    const group = multiplayerReplayPoolGroup(competition)
    if (!group || !Number.isInteger(engineVersion) || engineVersion < 1) return null
    return this.#load(bucket, multiplayerReplayPoolPath(group, engineVersion), group, engineVersion, null, log)
  }

  // The pool whose squads hash to `hash`, from its own copy, or null. Its content is checked
  // against the hash: a copy that is not that pool is no pool.
  async loadPinned(bucket: ReplayPoolBucket | null, competition: string, engineVersion: number, hash: string, log: (entry: RoomLog) => void): Promise<RoomReplayPool | null> {
    const group = multiplayerReplayPoolGroup(competition)
    if (!group || !Number.isInteger(engineVersion) || engineVersion < 1 || !isReplayPoolHash(hash)) return null
    return this.#load(bucket, replayPoolPinnedPath(group, engineVersion, hash), group, engineVersion, hash, log)
  }

  // The file of the group as this cache holds it, whatever its age, without asking R2.
  peek(competition: string, engineVersion: number): RoomReplayPool | null {
    const group = multiplayerReplayPoolGroup(competition)
    return group ? this.#pools.get(multiplayerReplayPoolPath(group, engineVersion))?.pool ?? null : null
  }

  async #load(bucket: ReplayPoolBucket | null, path: string, group: string, engineVersion: number, pinned: string | null, log: (entry: RoomLog) => void): Promise<RoomReplayPool | null> {
    const now = this.#clock()
    const cached = this.#pools.get(path)
    if (cached && (cached.pinned || now - cached.checkedAt < ROOM_POOL_FRESH_MS)) return this.#use(path, cached)
    const kept = () => {
      const current = this.#pools.get(path)
      return current ? this.#use(path, current) : null
    }
    if (!bucket) {
      if (!this.#unboundLogged) {
        this.#unboundLogged = true
        log({ level: 'error', message: 'replay-pool-unbound', data: {} })
      }
      return kept()
    }
    const failedAt = this.#failedAt.get(path)
    if (failedAt != null && now - failedAt < ROOM_POOL_RETRY_MS) return kept()
    let read = this.#reads.get(path)
    if (read && now - read.startedAt >= ROOM_POOL_READ_ABANDON_MS) {
      log({ level: 'error', message: 'replay-pool-read-abandoned', data: { path } })
      read = undefined
    }
    if (!read) {
      const started: PoolRead = { startedAt: now, result: this.#read(bucket, path, group, engineVersion, cached ?? null, pinned, log) }
      read = started
      this.#reads.set(path, started)
      void started.result.then(() => {
        if (this.#reads.get(path) === started) this.#reads.delete(path)
      })
    }
    const result = read.result
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      const timer = setTimeout(() => resolve(TIMED_OUT), ROOM_POOL_READ_TIMEOUT_MS)
      void result.then(() => clearTimeout(timer))
    })
    const answer = await Promise.race([result, timeout])
    if (answer === TIMED_OUT) {
      // The inputs that come while R2 is slow do not each wait for it.
      this.#failedAt.set(path, this.#clock())
      log({ level: 'warn', message: 'replay-pool-read-slow', data: { path, ms: ROOM_POOL_READ_TIMEOUT_MS } })
      return kept()
    }
    return answer ?? kept()
  }

  #use(path: string, cached: CachedPool): RoomReplayPool {
    this.#pools.delete(path)
    this.#pools.set(path, cached)
    return cached.pool
  }

  #keep(path: string, cached: CachedPool): void {
    this.#pools.delete(path)
    this.#pools.set(path, cached)
    this.#failedAt.delete(path)
    let bytes = 0
    for (const entry of this.#pools.values()) bytes += entry.bytes
    for (const [key, entry] of this.#pools) {
      if (bytes <= ROOM_POOL_CACHE_BYTES || key === path) break
      this.#pools.delete(key)
      bytes -= entry.bytes
    }
  }

  // One read of R2, which never rejects. `known` is the file this cache had when the read began:
  // R2 sends the body only when its etag is another.
  async #read(bucket: ReplayPoolBucket, path: string, group: string, engineVersion: number, known: CachedPool | null, pinned: string | null, log: (entry: RoomLog) => void): Promise<RoomReplayPool | null> {
    const failed = (level: RoomLog['level'], message: string, data: Record<string, unknown>): null => {
      this.#failedAt.set(path, this.#clock())
      log({ level, message, data: { path, ...data } })
      return null
    }
    try {
      const object = await (known ? bucket.get(path, { onlyIf: { etagDoesNotMatch: known.etag } }) : bucket.get(path))
      if (!object) return failed('error', 'replay-pool-missing', {})
      if (typeof object.text !== 'function') {
        // The same file as before (or R2 answered without a body to a plain read: nothing to parse).
        if (!known) return failed('error', 'replay-pool-unreadable', { reason: 'no-body' })
        this.#keep(path, { ...known, checkedAt: this.#clock() })
        return known.pool
      }
      if (!Number.isFinite(object.size) || object.size > ROOM_POOL_FILE_BYTES_MAX) return failed('error', 'replay-pool-too-large', { bytes: object.size, max: ROOM_POOL_FILE_BYTES_MAX })
      const pool = await readReplayPoolFile(await object.text(), group, engineVersion)
      // Not JSON, no squads, or the header of another version or group.
      if (!pool) return failed('error', 'replay-pool-unreadable', { reason: 'content' })
      // A copy by hash that holds other squads.
      if (pinned != null && pool.contentHash !== pinned) return failed('error', 'replay-pool-unreadable', { reason: 'hash' })
      this.#keep(path, { pool, etag: object.etag, bytes: object.size, checkedAt: this.#clock(), pinned: pinned != null })
      if (known && known.pool.contentHash !== pool.contentHash) log({ level: 'info', message: 'replay-pool-replaced', data: { path } })
      return pool
    } catch (error) {
      return failed('warn', 'replay-pool-read-failed', { error: poolErrorName(error) })
    }
  }
}

// The parsed files of this isolate. Every RoomDO of the isolate reads through it.
export const roomPools = new ReplayPoolCache()

export class RoomPoolHolder {
  readonly #cache: ReplayPoolCache
  readonly #bucket: () => ReplayPoolBucket | null
  readonly #log: (entry: RoomLog) => void
  #pool: RoomReplayPool | null = null
  // The prepare that began last (prepare).
  #turn = 0

  constructor(cache: ReplayPoolCache, bucket: () => ReplayPoolBucket | null, log: (entry: RoomLog) => void) {
    this.#cache = cache
    this.#bucket = bucket
    this.#log = log
  }

  // What the deps draw from (roomDepsWith): the pool held, when it is this room's file.
  pool(competition: string, engineVersion: number): RoomReplayPool | null {
    return this.#pool && replayPoolIsFor(this.#pool, competition, engineVersion) ? this.#pool : null
  }

  // Before every input of the room. Past the draft the room draws nothing more and lets the pool
  // go (the cache may still hold it for other rooms).
  //
  // In the draft the room draws only from the pool it started on (state.replayPoolHash: the sweep
  // of a timeout must give the free seats squads of the same pool as the start). Held, it stays;
  // else (a restart of the object, an upload since the start) the file of the group when the
  // cache holds that very pool, or its own copy by hash. Without it the room holds no pool: the
  // sweep is refused and tried again (draft-verifier-unavailable), and nothing of the room moves.
  //
  // In the lobby the cache answers, and a read that gives nothing leaves the pool held before.
  //
  // The inputs of an object can overlap while one waits for R2: only the last prepare sets the
  // pool. A read that comes back after a later prepare began (a lobby read that ends once the draft
  // has started on another pool) leaves the pool alone; the cache keeps its file for the next one.
  async prepare(state: RoomState | null): Promise<void> {
    const turn = ++this.#turn
    if (!state || !roomNeedsReplayPool(state)) {
      this.#pool = null
      return
    }
    const pinned = state.status === 'drafting' && isReplayPoolHash(state.replayPoolHash) ? state.replayPoolHash : null
    if (pinned != null) {
      if (this.#pool?.contentHash === pinned) return
      const current = this.#cache.peek(state.competition, state.engineVersion)
      if (current?.contentHash === pinned) {
        this.#pool = current
        return
      }
      const copy = await this.#cache.loadPinned(this.#bucket(), state.competition, state.engineVersion, pinned, this.#log)
      if (turn !== this.#turn) return
      this.#pool = copy
      if (!copy) this.#log({ level: 'error', message: 'replay-pool-pinned-unavailable', data: { competition: state.competition, engineVersion: state.engineVersion } })
      return
    }
    const loaded = await this.#cache.load(this.#bucket(), state.competition, state.engineVersion, this.#log)
    if (loaded && turn === this.#turn) this.#pool = loaded
  }
}
