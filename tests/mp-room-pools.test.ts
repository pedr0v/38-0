// The replay pools of the Durable Object rooms (workers/mp-rooms/src/roomPools.ts): the cache of
// the parsed files of an isolate over an R2 bucket, and the pool one room holds through its lobby
// and its draft. A room without a pool does not draw: every failure here ends as "no pool" (or the
// file read before), never as a throw and never as half a file.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RoomLog, RoomState } from '../supabase/functions/_shared/mpCore/room.ts'
import { roomNeedsReplayPool } from '../supabase/functions/_shared/mpCore/room.ts'
import { replayPoolContentHash } from '../supabase/functions/_shared/replayPoolHash.ts'
import {
  ROOM_POOL_CACHE_BYTES,
  ROOM_POOL_FILE_BYTES_MAX,
  ROOM_POOL_FRESH_MS,
  ROOM_POOL_READ_ABANDON_MS,
  ROOM_POOL_READ_TIMEOUT_MS,
  ROOM_POOL_RETRY_MS,
  ReplayPoolCache,
  RoomPoolHolder,
  replayPoolIsFor,
  replayPoolPinnedPath,
} from '../workers/mp-rooms/src/roomPools.ts'
import { FakeBucket } from './mpRoomPools'

const PATH = 'v8/multi-brasileirao.json'

// A small file with the header of the real ones.
function file(squads: string[], header: Record<string, unknown> = {}): string {
  return JSON.stringify({ engineVersion: 8, pool: 'multi-brasileirao', generatedAt: '2026-11-27T12:00:00.000Z', pools: { 'brasileirao:base': squads.map((id) => ({ id })) }, ...header })
}

function setup() {
  let now = 1_795_000_000_000
  const logs: RoomLog[] = []
  const bucket = new FakeBucket()
  const cache = new ReplayPoolCache(() => now)
  return {
    bucket,
    cache,
    logs,
    log: (entry: RoomLog) => logs.push(entry),
    messages: () => logs.map((entry) => entry.message),
    advance: (ms: number) => {
      now += ms
    },
    load: (competition = 'brasileirao', engineVersion = 8, from: FakeBucket | null = bucket) => cache.load(from, competition, engineVersion, (entry) => logs.push(entry)),
  }
}

afterEach(() => {
  vi.useRealTimers()
})

// Waits for work that runs off the fake clock (WebCrypto, I/O), bounded by real time: a count of
// loop turns ends too early on a loaded runner.
async function realUntil(done: () => boolean): Promise<void> {
  const deadline = performance.now() + 10_000
  while (!done()) {
    if (performance.now() > deadline) throw new Error('timed out waiting')
    await new Promise((next) => setImmediate(next))
  }
}

const hashOf = async (text: string) => replayPoolContentHash(JSON.parse(text).pools)

describe('the replay pool cache of an isolate', () => {
  it('reads the file of the competition and engine version once, with the hash of its squads', async () => {
    const t = setup()
    t.bucket.put(PATH, file(['a', 'b']))
    const pool = await t.load()
    expect(pool).toMatchObject({ engineVersion: 8, pool: 'multi-brasileirao', pools: { 'brasileirao:base': [{ id: 'a' }, { id: 'b' }] } })
    expect(pool!.contentHash).toBe(await replayPoolContentHash({ 'brasileirao:base': [{ id: 'a' }, { id: 'b' }] }))
    // The same object, with no second read, for every room of the isolate.
    expect(await t.load()).toBe(pool)
    expect(await t.load()).toBe(pool)
    expect(t.bucket.gets).toEqual([{ key: PATH, etag: null }])
    expect(t.logs).toEqual([])
  })

  it('names the file as the Storage bucket does: the group of the competition under the version', async () => {
    const t = setup()
    await t.load('worldcup', 7)
    await t.load('worldcup2026', 8)
    await t.load('copadobrasil', 8)
    expect(t.bucket.gets.map((get) => get.key)).toEqual(['v7/multi-selecoes.json', 'v8/multi-wc2026.json', 'v8/multi-copadobrasil.json'])
    // No file for what is not a competition or a version: R2 is not asked.
    expect(await t.load('../secret', 8)).toBeNull()
    expect(await t.load('brasileirao', 0)).toBeNull()
    expect(await t.load('brasileirao', 8.5)).toBeNull()
    expect(await t.load('brasileirao', Number.NaN)).toBeNull()
    expect(t.bucket.gets).toHaveLength(3)
  })

  it('several inputs waiting for the same file share one read', async () => {
    const t = setup()
    t.bucket.put(PATH, file(['a']))
    let release = () => {}
    t.bucket.hold = new Promise((done) => {
      release = done
    })
    const waiting = [t.load(), t.load(), t.load()]
    release()
    const pools = await Promise.all(waiting)
    expect(pools[0]).not.toBeNull()
    expect(pools[1]).toBe(pools[0])
    expect(pools[2]).toBe(pools[0])
    expect(t.bucket.gets).toHaveLength(1)
  })

  it('asks again after ROOM_POOL_FRESH_MS with the etag: the same file costs no body, an upload replaces it', async () => {
    const t = setup()
    const etag = t.bucket.put(PATH, file(['a']))
    const first = await t.load()
    t.advance(ROOM_POOL_FRESH_MS - 1)
    expect(await t.load()).toBe(first)
    expect(t.bucket.gets).toHaveLength(1)
    t.advance(1)
    // Unchanged: the same parsed object, one conditional read, no body.
    expect(await t.load()).toBe(first)
    expect(t.bucket.gets).toEqual([{ key: PATH, etag: null }, { key: PATH, etag }])
    expect(t.bucket.bodies).toBe(1)
    // And fresh again for the same time.
    t.advance(ROOM_POOL_FRESH_MS - 1)
    expect(await t.load()).toBe(first)
    expect(t.bucket.gets).toHaveLength(2)
    // An upload in between (replay-pools:upload): the next check reads the new file.
    t.bucket.put(PATH, file(['a', 'c']))
    t.advance(1)
    const second = await t.load()
    expect(second).not.toBe(first)
    expect(second!.contentHash).not.toBe(first!.contentHash)
    expect(second!.pools['brasileirao:base']).toEqual([{ id: 'a' }, { id: 'c' }])
    expect(t.bucket.bodies).toBe(2)
    expect(t.logs).toEqual([{ level: 'info', message: 'replay-pool-replaced', data: { path: PATH } }])
  })

  it('an upload of the same squads (a new generatedAt) keeps the hash', async () => {
    const t = setup()
    t.bucket.put(PATH, file(['a']))
    const first = await t.load()
    t.bucket.put(PATH, file(['a'], { generatedAt: '2026-12-01T00:00:00.000Z' }))
    t.advance(ROOM_POOL_FRESH_MS)
    const second = await t.load()
    expect(second!.contentHash).toBe(first!.contentHash)
    expect(t.messages()).toEqual([])
  })

  it('a missing file is no pool, logged with its path, and not asked for again before ROOM_POOL_RETRY_MS', async () => {
    const t = setup()
    expect(await t.load()).toBeNull()
    expect(t.logs).toEqual([{ level: 'error', message: 'replay-pool-missing', data: { path: PATH } }])
    // The inputs of a lobby do not each ask R2.
    t.advance(ROOM_POOL_RETRY_MS - 1)
    expect(await t.load()).toBeNull()
    expect(await t.load()).toBeNull()
    expect(t.bucket.gets).toHaveLength(1)
    // The file arrives: the next try after the wait finds it.
    t.bucket.put(PATH, file(['a']))
    t.advance(1)
    expect(await t.load()).not.toBeNull()
    expect(t.bucket.gets).toHaveLength(2)
    // Another file's wait is its own.
    expect(await t.load('english')).toBeNull()
    expect(t.bucket.gets).toHaveLength(3)
  })

  it('refuses a file that is not the one asked for: another version or group in its header, no squads, not JSON, no body', async () => {
    for (const body of [
      file(['a'], { engineVersion: 7 }),
      file(['a'], { pool: 'multi-english' }),
      JSON.stringify({ engineVersion: 8, pool: 'multi-brasileirao' }),
      JSON.stringify({ engineVersion: 8, pool: 'multi-brasileirao', pools: 'x' }),
      '{"engineVersion":8,"pools":{"brasileirao:base":[{"id"',
      '',
      'null',
    ]) {
      const t = setup()
      t.bucket.put(PATH, body)
      expect(await t.load()).toBeNull()
      expect(t.logs).toEqual([{ level: 'error', message: 'replay-pool-unreadable', data: { path: PATH, reason: 'content' } }])
      expect(t.cache.kept()).toEqual([])
    }
    // A header without version and group is the file of the path it was read from (older uploads).
    const t = setup()
    t.bucket.put(PATH, JSON.stringify({ pools: { 'brasileirao:base': [{ id: 'a' }] } }))
    expect(await t.load()).toMatchObject({ engineVersion: 8 })
    // An answer without a body to a plain read.
    const odd = setup()
    odd.bucket.get = async () => ({ etag: 'e', size: 10 })
    expect(await odd.load()).toBeNull()
    expect(odd.logs).toEqual([{ level: 'error', message: 'replay-pool-unreadable', data: { path: PATH, reason: 'no-body' } }])
  })

  it('does not read a file past ROOM_POOL_FILE_BYTES_MAX', async () => {
    const t = setup()
    let read = false
    t.bucket.get = async () => ({
      etag: 'big',
      size: ROOM_POOL_FILE_BYTES_MAX + 1,
      text: async () => {
        read = true
        return file(['a'])
      },
    })
    expect(await t.load()).toBeNull()
    expect(read).toBe(false)
    expect(t.logs).toEqual([{ level: 'error', message: 'replay-pool-too-large', data: { path: PATH, bytes: ROOM_POOL_FILE_BYTES_MAX + 1, max: ROOM_POOL_FILE_BYTES_MAX } }])
    // At the limit it is read; a size that is not a number is not.
    const edge = setup()
    edge.bucket.put(PATH, file(['a']), ROOM_POOL_FILE_BYTES_MAX)
    expect(await edge.load()).not.toBeNull()
    const nan = setup()
    nan.bucket.put(PATH, file(['a']), Number.NaN)
    expect(await nan.load()).toBeNull()
  })

  it('a failing read never rejects: no pool the first time, the file read before afterwards', async () => {
    const t = setup()
    t.bucket.fail = new TypeError('Network connection lost.')
    expect(await t.load()).toBeNull()
    // The error's class, never its text.
    expect(t.logs).toEqual([{ level: 'warn', message: 'replay-pool-read-failed', data: { path: PATH, error: 'TypeError' } }])
    t.bucket.fail = null
    t.bucket.put(PATH, file(['a']))
    t.advance(ROOM_POOL_RETRY_MS)
    const pool = await t.load()
    expect(pool).not.toBeNull()
    // R2 fails at the next check: the room still draws, from the file read before.
    t.bucket.fail = Object.assign(new Error('boom'), { name: 'weird name with spaces' })
    t.advance(ROOM_POOL_FRESH_MS)
    expect(await t.load()).toBe(pool)
    expect(t.logs.at(-1)).toEqual({ level: 'warn', message: 'replay-pool-read-failed', data: { path: PATH, error: 'unknown-error' } })
    // Within the retry wait it is given without asking; after it R2 is asked again.
    const asked = t.bucket.gets.length
    expect(await t.load()).toBe(pool)
    expect(t.bucket.gets).toHaveLength(asked)
    t.bucket.fail = null
    t.advance(ROOM_POOL_RETRY_MS)
    expect(await t.load()).toBe(pool)
    expect(t.bucket.gets).toHaveLength(asked + 1)
    // A file deleted from the bucket: the one read before stays.
    t.bucket.files.clear()
    t.advance(ROOM_POOL_FRESH_MS)
    expect(await t.load()).toBe(pool)
    expect(t.logs.at(-1)).toEqual({ level: 'error', message: 'replay-pool-missing', data: { path: PATH } })
  })

  it('an input waits for R2 for ROOM_POOL_READ_TIMEOUT_MS at most; the late file serves the next ones', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const t = setup()
    t.bucket.put(PATH, file(['a']))
    let release = () => {}
    t.bucket.hold = new Promise((done) => {
      release = done
    })
    let answered: unknown = 'waiting'
    void t.load().then((pool) => {
      answered = pool
    })
    await vi.advanceTimersByTimeAsync(ROOM_POOL_READ_TIMEOUT_MS - 1)
    expect(answered).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toBeNull()
    expect(t.logs).toEqual([{ level: 'warn', message: 'replay-pool-read-slow', data: { path: PATH, ms: ROOM_POOL_READ_TIMEOUT_MS } }])
    // The inputs that come while R2 is slow do not wait at all, and start no second read.
    t.advance(ROOM_POOL_RETRY_MS - 1)
    expect(await t.load()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(t.bucket.gets).toHaveLength(1)
    // After the wait an input joins the read that is still out, for one more timeout.
    t.advance(1)
    answered = 'waiting'
    void t.load().then((pool) => {
      answered = pool
    })
    await vi.advanceTimersByTimeAsync(ROOM_POOL_READ_TIMEOUT_MS)
    expect(answered).toBeNull()
    expect(t.bucket.gets).toHaveLength(1)
    // R2 answers at last: the file is kept, and the next input has it at once.
    release()
    // The late read hashes the file (WebCrypto, off the fake clock): wait for it by the real clock.
    await realUntil(() => t.cache.kept().length > 0)
    const pool = await t.load()
    expect(pool).not.toBeNull()
    expect(t.bucket.gets).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up a read that never answers after ROOM_POOL_READ_ABANDON_MS and starts another', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const t = setup()
    t.bucket.put(PATH, file(['a']))
    t.bucket.hold = new Promise(() => {})
    void t.load()
    await vi.advanceTimersByTimeAsync(ROOM_POOL_READ_TIMEOUT_MS)
    t.advance(ROOM_POOL_READ_ABANDON_MS - 1)
    void t.load()
    await vi.advanceTimersByTimeAsync(ROOM_POOL_READ_TIMEOUT_MS)
    expect(t.bucket.gets).toHaveLength(1)
    // R2 is back; the first read is still hung.
    t.bucket.hold = null
    t.advance(ROOM_POOL_RETRY_MS)
    expect(await t.load()).not.toBeNull()
    expect(t.bucket.gets).toHaveLength(2)
    expect(t.messages()).toContain('replay-pool-read-abandoned')
  })

  it('without a bucket there is no pool, said once', async () => {
    const t = setup()
    expect(await t.load('brasileirao', 8, null)).toBeNull()
    expect(await t.load('english', 8, null)).toBeNull()
    expect(t.logs).toEqual([{ level: 'error', message: 'replay-pool-unbound', data: {} }])
  })

  it('keeps at most ROOM_POOL_CACHE_BYTES of files, the least recently used going first', async () => {
    const t = setup()
    const third = Math.floor(ROOM_POOL_CACHE_BYTES / 3)
    const paths = { brasileirao: 'v8/multi-brasileirao.json', english: 'v8/multi-english.json', bundesliga: 'v8/multi-bundesliga.json', seriea: 'v8/multi-seriea.json' }
    for (const [competition, path] of Object.entries(paths)) t.bucket.put(path, file([competition], { pool: `multi-${competition}` }), third)
    await t.load('brasileirao')
    await t.load('english')
    await t.load('bundesliga')
    expect(t.cache.kept().map((entry) => entry.path)).toEqual([paths.brasileirao, paths.english, paths.bundesliga])
    // A room of the first file plays on: it is now the most recently used.
    await t.load('brasileirao')
    await t.load('seriea')
    expect(t.cache.kept()).toEqual([
      { path: paths.bundesliga, bytes: third },
      { path: paths.brasileirao, bytes: third },
      { path: paths.seriea, bytes: third },
    ])
    // The file that went is read again when a room asks for it.
    const asked = t.bucket.gets.length
    expect(await t.load('english')).not.toBeNull()
    expect(t.bucket.gets).toHaveLength(asked + 1)
    // One file always fits: the largest file read is smaller than the budget.
    expect(ROOM_POOL_FILE_BYTES_MAX).toBeLessThan(ROOM_POOL_CACHE_BYTES)
  })
})

describe('RoomDO and the pool', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../workers/mp-rooms/src/index.ts'), 'utf8')
  const body = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to))

  it('reads the pool before everything that hands the room an input', () => {
    // Any input runs the room's time step (a lobby that starts itself, a draft that is swept): a
    // frame, a socket that closed or failed, the alarm, and the sockets lost in a restart.
    const handlers: [string, string, string][] = [
      ['async webSocketMessage', 'async webSocketClose', 'await this.#hub().message('],
      ['async webSocketClose', 'async webSocketError', 'this.#hub().closed('],
      ['async webSocketError', '// mp-api creates the room', 'this.#hub().closed('],
      ['async alarm()', 'async #schedule', 'room.input('],
      ['constructor(ctx', '// Whether this object was ever made a room', 'this.#hub().reconcile()'],
    ]
    for (const [from, to, input] of handlers) {
      const text = body(from, to)
      const read = text.indexOf('await this.#readPool()')
      expect(read, from).toBeGreaterThan(-1)
      expect(text.indexOf(input), from).toBeGreaterThan(read)
    }
    // And the deps draw from that pool.
    expect(source).toContain('const deps = roomDepsWith((competition, engineVersion) => this.#pool.pool(competition, engineVersion), logLine)')
    expect(source).toContain('readonly #pool = new RoomPoolHolder(roomPools, () => poolBucketOf(this.env.REPLAY_POOLS), logLine)')
  })
})

describe('the pool one room holds', () => {
  const stateOf = (status: RoomState['status'], replayPoolHash: string | null = null, competition = 'brasileirao', engineVersion = 8) => ({ status, replayPoolHash, competition, engineVersion }) as RoomState

  function holder() {
    const t = setup()
    let bound: FakeBucket | null = t.bucket
    const held = new RoomPoolHolder(t.cache, () => bound, t.log)
    return { ...t, held, unbind: () => (bound = null) }
  }

  it('the shell reads the pool in the lobby and the draft, the statuses the reducer draws in', () => {
    expect((['lobby', 'drafting', 'ready', 'live', 'finished'] as const).map((status) => roomNeedsReplayPool(stateOf(status)))).toEqual([true, true, false, false, false])
  })

  it('has the room\'s file before an input of the lobby, and none for a room without a state', async () => {
    const t = holder()
    t.bucket.put(PATH, file(['a']))
    expect(t.held.pool('brasileirao', 8)).toBeNull()
    await t.held.prepare(null)
    expect(t.bucket.gets).toEqual([])
    await t.held.prepare(stateOf('lobby'))
    const pool = t.held.pool('brasileirao', 8)
    expect(pool).toMatchObject({ pool: 'multi-brasileirao', engineVersion: 8 })
    // Only as the file of this room: another competition or version gets nothing from it.
    expect(t.held.pool('english', 8)).toBeNull()
    expect(t.held.pool('brasileirao', 7)).toBeNull()
    expect(t.held.pool('nothing', 8)).toBeNull()
    expect(replayPoolIsFor(pool!, 'brasileirao', 8)).toBe(true)
    expect(replayPoolIsFor({ ...pool!, pool: undefined }, 'brasileirao', 8)).toBe(true)
    expect(replayPoolIsFor({ ...pool!, pool: 'multi-english' }, 'brasileirao', 8)).toBe(false)
  })

  it('in the lobby follows an upload; in the draft keeps the pool the room started on', async () => {
    const t = holder()
    t.bucket.put(PATH, file(['a']))
    await t.held.prepare(stateOf('lobby'))
    const started = t.held.pool('brasileirao', 8)!
    t.bucket.put(PATH, file(['a', 'b']))
    t.advance(ROOM_POOL_FRESH_MS)
    // The draft started on `started`: its hash is in the state, and the room asks nobody.
    const asked = t.bucket.gets.length
    await t.held.prepare(stateOf('drafting', started.contentHash))
    await t.held.prepare(stateOf('drafting', started.contentHash))
    expect(t.held.pool('brasileirao', 8)).toBe(started)
    expect(t.bucket.gets).toHaveLength(asked)
    // A lobby at the same moment gets the new file.
    const other = new RoomPoolHolder(t.cache, () => t.bucket, t.log)
    await other.prepare(stateOf('lobby'))
    expect(other.pool('brasileirao', 8)!.contentHash).not.toBe(started.contentHash)
    expect(other.pool('brasileirao', 8)!.pools['brasileirao:base']).toHaveLength(2)
  })

  it('a draft whose object restarted draws only from the pool it started on: its copy by hash, never the file now in the bucket', async () => {
    const t = holder()
    const started = file(['a', 'b'])
    const hash = await hashOf(started)
    // An upload since the start: the file of the group is another pool.
    t.bucket.put(PATH, file(['a', 'c']))
    const pinnedPath = replayPoolPinnedPath('multi-brasileirao', 8, hash)
    expect(pinnedPath).toBe(`v8/multi-brasileirao/${hash}.json`)
    // No copy yet: no pool, said, and the file of the group is not even read.
    await t.held.prepare(stateOf('drafting', hash))
    expect(t.held.pool('brasileirao', 8)).toBeNull()
    expect(t.bucket.gets.map((get) => get.key)).toEqual([pinnedPath])
    expect(t.logs.map((entry) => entry.message)).toEqual(['replay-pool-missing', 'replay-pool-pinned-unavailable'])
    expect(t.logs[1]).toEqual({ level: 'error', message: 'replay-pool-pinned-unavailable', data: { competition: 'brasileirao', engineVersion: 8 } })
    // The copy is there (mp:pools writes it before the file of the group).
    t.bucket.put(pinnedPath, started)
    t.advance(ROOM_POOL_RETRY_MS)
    await t.held.prepare(stateOf('drafting', hash))
    const pool = t.held.pool('brasileirao', 8)!
    expect(pool.contentHash).toBe(hash)
    expect(pool.pools['brasileirao:base']).toEqual([{ id: 'a' }, { id: 'b' }])
    // Held: no more reads. A copy is never asked for again, by this room or another.
    const asked = t.bucket.gets.length
    await t.held.prepare(stateOf('drafting', hash))
    t.advance(ROOM_POOL_FRESH_MS * 10)
    const other = new RoomPoolHolder(t.cache, () => t.bucket, t.log)
    await other.prepare(stateOf('drafting', hash))
    expect(other.pool('brasileirao', 8)).toBe(pool)
    expect(t.bucket.gets).toHaveLength(asked)
  })

  it('a draft takes the file of the group when the cache holds that very pool, and nothing else', async () => {
    const t = holder()
    const body = file(['a'])
    t.bucket.put(PATH, body)
    await t.held.prepare(stateOf('lobby'))
    const lobby = t.held.pool('brasileirao', 8)!
    // A restarted object of a room that started on that file: from memory, no read.
    const restarted = new RoomPoolHolder(t.cache, () => t.bucket, t.log)
    await restarted.prepare(stateOf('drafting', lobby.contentHash))
    expect(restarted.pool('brasileirao', 8)).toBe(lobby)
    expect(t.bucket.gets).toHaveLength(1)
    // A room that started on another pool does not take it, even when the copy cannot be read.
    t.bucket.fail = new Error('down')
    const elsewhere = new RoomPoolHolder(t.cache, () => t.bucket, t.log)
    await elsewhere.prepare(stateOf('drafting', 'c'.repeat(64)))
    expect(elsewhere.pool('brasileirao', 8)).toBeNull()
    // And a room that held another pool lets it go (no draw from it).
    await t.held.prepare(stateOf('drafting', 'c'.repeat(64)))
    expect(t.held.pool('brasileirao', 8)).toBeNull()
  })

  it('a copy by hash that holds other squads is no pool', async () => {
    const t = holder()
    const hash = await hashOf(file(['a']))
    t.bucket.put(replayPoolPinnedPath('multi-brasileirao', 8, hash), file(['x']))
    await t.held.prepare(stateOf('drafting', hash))
    expect(t.held.pool('brasileirao', 8)).toBeNull()
    expect(t.logs[0]).toEqual({ level: 'error', message: 'replay-pool-unreadable', data: { path: replayPoolPinnedPath('multi-brasileirao', 8, hash), reason: 'hash' } })
    expect(t.cache.kept()).toEqual([])
    // Nor is a copy of another group's file, or a hash that is not one.
    const english = await hashOf(file(['e'], { pool: 'multi-english' }))
    t.bucket.put(replayPoolPinnedPath('multi-brasileirao', 8, english), file(['e'], { pool: 'multi-english' }))
    await t.held.prepare(stateOf('drafting', english))
    expect(t.held.pool('brasileirao', 8)).toBeNull()
    expect(await t.cache.loadPinned(t.bucket, 'brasileirao', 8, '../x', t.log)).toBeNull()
    expect(await t.cache.loadPinned(t.bucket, 'brasileirao', 8, 'A'.repeat(64), t.log)).toBeNull()
    expect(t.bucket.gets.every((get) => /^v8\/multi-brasileirao\/[0-9a-f]{64}\.json$/.test(get.key))).toBe(true)
  })

  it('lets the pool go once the draft is over', async () => {
    const t = holder()
    t.bucket.put(PATH, file(['a']))
    await t.held.prepare(stateOf('drafting'))
    expect(t.held.pool('brasileirao', 8)).not.toBeNull()
    for (const status of ['ready', 'live', 'finished'] as const) {
      await t.held.prepare(stateOf('lobby'))
      await t.held.prepare(stateOf(status))
      expect(t.held.pool('brasileirao', 8)).toBeNull()
    }
    // And asks R2 for nothing from then on.
    const asked = t.bucket.gets.length
    t.advance(ROOM_POOL_FRESH_MS * 3)
    await t.held.prepare(stateOf('live'))
    expect(t.bucket.gets).toHaveLength(asked)
  })

  it('a read that gives nothing leaves the pool held before, and no pool when there was none', async () => {
    const t = holder()
    await t.held.prepare(stateOf('lobby'))
    expect(t.held.pool('brasileirao', 8)).toBeNull()
    t.bucket.put(PATH, file(['a']))
    t.advance(ROOM_POOL_RETRY_MS)
    await t.held.prepare(stateOf('lobby'))
    const pool = t.held.pool('brasileirao', 8)
    expect(pool).not.toBeNull()
    // The binding goes (a bad deploy) while the room is in its lobby.
    t.unbind()
    t.advance(ROOM_POOL_FRESH_MS)
    await t.held.prepare(stateOf('lobby'))
    expect(t.held.pool('brasileirao', 8)).toBe(pool)
  })

  it('a lobby read that comes back after the draft started on the pool held leaves that pool alone', async () => {
    // Only the read's own timeout runs on the fake clock, and it is never reached here.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const t = holder()
    t.bucket.put(PATH, file(['a']))
    await t.held.prepare(stateOf('lobby'))
    const started = t.held.pool('brasileirao', 8)!
    // An upload: the next lobby input finds the file stale and asks R2, which is slow.
    t.bucket.put(PATH, file(['a', 'b']))
    t.advance(ROOM_POOL_FRESH_MS)
    let release = () => {}
    t.bucket.hold = new Promise((done) => {
      release = done
    })
    const late = t.held.prepare(stateOf('lobby'))
    await realUntil(() => t.bucket.gets.length === 2)
    // Meanwhile another input started the draft on the pool held, and the next one is in the draft.
    await t.held.prepare(stateOf('drafting', started.contentHash))
    expect(t.held.pool('brasileirao', 8)).toBe(started)
    // R2 answers the lobby read with the upload: the cache keeps it, the room does not take it.
    release()
    await late
    expect(t.cache.peek('brasileirao', 8)!.contentHash).not.toBe(started.contentHash)
    expect(t.held.pool('brasileirao', 8)).toBe(started)
    await t.held.prepare(stateOf('drafting', started.contentHash))
    expect(t.held.pool('brasileirao', 8)).toBe(started)
    expect(t.bucket.gets).toHaveLength(2)
  })

  it('a copy by hash that comes back after a later input began is not held', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const t = holder()
    const body = file(['a', 'b'])
    const hash = await hashOf(body)
    t.bucket.put(replayPoolPinnedPath('multi-brasileirao', 8, hash), body)
    let release = () => {}
    t.bucket.hold = new Promise((done) => {
      release = done
    })
    const late = t.held.prepare(stateOf('drafting', hash))
    await realUntil(() => t.bucket.gets.length === 1)
    // The draft ends while the copy is on its way: the room draws nothing more.
    await t.held.prepare(stateOf('ready', hash))
    release()
    await late
    expect(t.held.pool('brasileirao', 8)).toBeNull()
    expect(t.messages()).not.toContain('replay-pool-pinned-unavailable')
    // A copy that is not there, read for a draft that ended meanwhile, is not said missing either.
    const gone = holder()
    gone.bucket.hold = new Promise((done) => {
      release = done
    })
    const missing = gone.held.prepare(stateOf('drafting', hash))
    await realUntil(() => gone.bucket.gets.length === 1)
    await gone.held.prepare(stateOf('live', hash))
    release()
    await missing
    expect(gone.messages()).toEqual(['replay-pool-missing'])
  })

  it('keeps its pool when the cache let the file go and R2 then fails', async () => {
    const t = holder()
    t.bucket.put(PATH, file(['a']))
    await t.held.prepare(stateOf('lobby'))
    const pool = t.held.pool('brasileirao', 8)
    expect(pool).not.toBeNull()
    // Other rooms of the isolate fill the cache past its budget: this file goes.
    for (const competition of ['english', 'bundesliga']) {
      t.bucket.put(`v8/multi-${competition}.json`, file([competition], { pool: `multi-${competition}` }), ROOM_POOL_FILE_BYTES_MAX)
      expect(await t.load(competition)).not.toBeNull()
    }
    expect(t.cache.kept().map((entry) => entry.path)).not.toContain(PATH)
    t.bucket.fail = new Error('down')
    t.advance(ROOM_POOL_FRESH_MS)
    await t.held.prepare(stateOf('lobby'))
    expect(t.messages()).toContain('replay-pool-read-failed')
    expect(t.held.pool('brasileirao', 8)).toBe(pool)
  })
})
