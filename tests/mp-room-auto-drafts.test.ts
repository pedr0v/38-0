// The auto drafts of both room runtimes (supabase/functions/_shared/multiplayerAutoDrafts.ts): the
// legacy Edge Function's startDraft and finalizeExpiredDraft over its rows, and RoomDO's
// RoomDeps.buildAutoDrafts over the reducer's input (workers/mp-rooms/src/roomDeps.ts), both on the
// engine bundle and the room's replay pool. The same room gets the same squads either way; the
// shell's own rules (which file, the stars fallback, the cleaning) and its failures are pinned here.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { REPLAY_POOL_CONFIGS } from '../src/engine/dailyReplay'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import type { RoomAutoDraftInput, RoomLog } from '../supabase/functions/_shared/mpCore/room.ts'
import {
  XI_POSITIONS,
  buildAutoDraftsWithStarsFallback,
  buildRoomAutoDrafts,
  cleanAutoDrafts,
  multiplayerReplayPoolGroup,
  multiplayerReplayPoolPath,
  readReplayPoolFile,
  roomAutoDraftRows,
  type AutoDraftEngine,
  type RoomReplayPool,
} from '../supabase/functions/_shared/multiplayerAutoDrafts.ts'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig } from '../supabase/functions/_shared/multiplayerRoomCreate.ts'
import type { Competition } from '../supabase/functions/_shared/multiplayerResultRows.ts'
import { replayPoolContentHash } from '../supabase/functions/_shared/replayPoolHash.ts'
import { roomDeps, roomDepsWith, roomEngine } from '../workers/mp-rooms/src/roomDeps.ts'
import { roomPoolFile, type PoolRoomKind } from './mpRoomPools'

type Row = Record<string, unknown>

const rootDir = resolve(import.meta.dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')

const ROOM_ID = '11111111-1111-4111-8111-111111111111'
const SEED = 20261127

// Every competition mp-api creates on the Durable Object (workers/mp-api/src/roomCreate.ts: all
// but the Weekend), at its one room size.
const COMPETITIONS = (Object.keys(MULTIPLAYER_ROOM_SIZES) as Competition[]).filter((competition) => competition !== 'weekend')

function kindOf(competition: Competition): PoolRoomKind {
  return { competition, ...multiplayerCompetitionConfig(competition), capacity: MULTIPLAYER_ROOM_SIZES[competition][0] }
}

const pools = new Map<string, RoomReplayPool>()

async function poolOf(kind: PoolRoomKind, engineVersion = ENGINE_VERSION): Promise<RoomReplayPool> {
  const key = `${engineVersion}:${kind.competition}`
  let pool = pools.get(key)
  if (!pool) {
    const { body } = await roomPoolFile(kind, engineVersion)
    pool = (await readReplayPoolFile(body, multiplayerReplayPoolGroup(kind.competition)!, engineVersion))!
    pools.set(key, pool)
  }
  return pool
}

const seatId = (slot: number) => `00000000-0000-4000-8000-${String(slot).padStart(12, '0')}`

// The reducer's input for a room whose humans sit in `slots`.
function input(kind: PoolRoomKind, slots: number[], options: { stars?: boolean; engineVersion?: number; formationId?: string } = {}): RoomAutoDraftInput {
  return {
    room: { seed: SEED, capacity: kind.capacity, competition: kind.competition, league: kind.league, mode: kind.mode, engineVersion: options.engineVersion ?? ENGINE_VERSION, stars: options.stars ?? false },
    humans: slots.map((slot) => ({ seatId: seatId(slot), slot, displayName: `Técnica ${slot}`, formationId: options.formationId ?? '4-3-3' })),
  }
}

// The rows of the same room as the legacy runtime reads them (select * of multiplayer_rooms and
// multiplayer_players) at the start of the draft or at its sweep: the humans that stay, the CPU
// seats a start already placed, and the rows of who left (in the slot they had before the start,
// or moved past the capacity by the sweep), with the columns the Durable Object does not carry.
function legacyRows(kind: PoolRoomKind, slots: number[], options: { stars?: boolean; engineVersion?: number; formationId?: string; cpus?: number[]; left?: number[] } = {}): { room: Row; players: Row[] } {
  const player = (slot: number, extra: Row): Row => ({
    id: seatId(slot),
    room_id: ROOM_ID,
    slot_number: slot,
    display_name: `Técnica ${slot}`,
    formation_id: options.formationId ?? '4-3-3',
    draft_status: 'joined',
    is_cpu: false,
    is_member: true,
    picks_count: 0,
    average: null,
    xi: null,
    auth_user_id: `22222222-2222-4222-8222-${String(slot).padStart(12, '0')}`,
    guest_token_hash: null,
    joined_at: '2026-11-27T12:00:00.000Z',
    last_seen_at: '2026-11-27T12:04:59.000Z',
    ...extra,
  })
  return {
    room: {
      id: ROOM_ID,
      code: 'ABC2345',
      visibility: 'private',
      competition: kind.competition,
      league: kind.league,
      mode: kind.mode,
      capacity: kind.capacity,
      status: 'drafting',
      seed: SEED,
      engine_version: options.engineVersion ?? ENGINE_VERSION,
      host_player_id: seatId(slots[0]),
      current_round: 0,
      live_state: null,
      started_at: '2026-11-27T12:05:00.000Z',
      settings: { roundSpeed: 'fast', memberRoom: true, ...(options.stars ? { stars: true } : {}), draftInitialization: { token: 'claim', claimedAt: '2026-11-27T12:05:00.000Z' } },
    },
    players: [
      ...slots.map((slot) => player(slot, {})),
      ...(options.cpus ?? []).map((slot) => player(slot, { is_cpu: true, auth_user_id: null, display_name: `CPU ${slot}`, draft_status: 'confirmed', guest_token_hash: `cpu:${ROOM_ID}:${slot}` })),
      ...(options.left ?? []).map((slot) => player(kind.capacity + slot, { id: seatId(900 + slot), draft_status: 'left' })),
    ],
  }
}

// What the legacy runtime stores from the builder (cleanAutoDrafts of the builder with the stars
// fallback), by slot.
function legacyDrafts(rows: { room: Row; players: Row[] }, pool: RoomReplayPool, engine: AutoDraftEngine = roomEngine): Record<number, Row> {
  const drafts = cleanAutoDrafts(buildAutoDraftsWithStarsFallback(engine, rows.room, rows.players, pool, () => {}))
  return Object.fromEntries([...drafts].map(([slot, draft]) => [slot, { xi: draft.xi, average: draft.average, displayName: draft.displayName, displayNames: draft.displayNames }]))
}

function ok(result: ReturnType<typeof buildRoomAutoDrafts>) {
  if (!result.ok) throw new Error(`expected drafts, got ${result.error}`)
  return result
}

beforeAll(async () => {
  for (const competition of COMPETITIONS) await poolOf(kindOf(competition))
})

describe('the auto drafts of both room runtimes', () => {
  it('is wired into RoomDO and into the legacy startDraft and finalizeExpiredDraft, with the bundle as the engine', () => {
    const worker = read('workers/mp-rooms/src/roomDeps.ts')
    expect(worker).toContain('buildAutoDrafts: (input) => buildRoomAutoDrafts(input, roomEngine, poolOf(input.room.competition, input.room.engineVersion), (error) => {')
    // The draft verifier draws on the same pool (tests/mp-room-confirm-draft.test.ts).
    expect(worker).toContain('verifyDraft: (input) => buildRoomDraftVerdict(input, roomEngine, poolOf(input.room.competition, input.room.engineVersion)),')
    const legacy = read('supabase/functions/multiplayer-room/index.ts')
    expect(legacy).toContain('return buildAutoDraftsWithStarsFallback({ buildAuthoritativeMultiplayerAutoDrafts }, room, players, replayPools, (message) => {')
    // The legacy function reads the file through the shell's reader, as the file of the room's
    // group and engine version. A v8 room names an object of its catalog (`ref`): that one has to
    // carry the header, and its squads have to be the ones the catalog lists (the content hash).
    // Without a catalog (v7) the file is the alias of the version and group, as before.
    expect(legacy).toContain('const alias = multiplayerReplayPoolPath(group, engineVersion)')
    expect(legacy).toContain('const path = ref?.path ?? alias')
    expect(legacy).toContain('const body = await data.text()')
    expect(legacy).toContain('const pool = await readReplayPoolFile(body, group, engineVersion, ref !== null)')
    expect(legacy).toContain('if (ref && pool?.contentHash !== ref.contentHash) {')
    expect(legacy.match(/readReplayPoolFile\(/g)).toHaveLength(1)
    for (const moved of ['function cleanAutoDrafts', 'function cleanXI', 'function cleanXIEntry', 'function safeXI', 'function averageFromXI', 'function cleanDisplayNames', 'function multiplayerReplayPoolGroup', 'withReplayPoolContentHash']) {
      expect(legacy).not.toContain(moved)
    }
  })

  it('every competition of a room has its pool file, named as the upload names it', () => {
    const groups = Object.keys(REPLAY_POOL_CONFIGS)
    for (const competition of [...COMPETITIONS, 'weekend'] as Competition[]) {
      const group = multiplayerReplayPoolGroup(competition)
      expect(groups, competition).toContain(group)
    }
    expect(multiplayerReplayPoolGroup('worldcup')).toBe('multi-selecoes')
    expect(multiplayerReplayPoolGroup('worldcup2026')).toBe('multi-wc2026')
    expect(multiplayerReplayPoolGroup('copadobrasil')).toBe('multi-copadobrasil')
    for (const other of ['', 'daily', '../x', null, undefined, 7, {}]) expect(multiplayerReplayPoolGroup(other)).toBeNull()
    expect(multiplayerReplayPoolPath('multi-wc2026', 8)).toBe('v8/multi-wc2026.json')
  })

  it('reads a pool file with the hash of its squads, and only the file of the version and group asked', async () => {
    const kind = kindOf('brasileirao')
    const { path, body } = await roomPoolFile(kind, ENGINE_VERSION)
    expect(path).toBe(`v${ENGINE_VERSION}/multi-brasileirao.json`)
    const pool = (await readReplayPoolFile(body, 'multi-brasileirao', ENGINE_VERSION))!
    expect(pool.engineVersion).toBe(ENGINE_VERSION)
    expect(pool.contentHash).toBe(await replayPoolContentHash(JSON.parse(body).pools))
    expect(pool.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(await readReplayPoolFile(body, 'multi-brasileirao', PREVIOUS_ENGINE_VERSION)).toBeNull()
    expect(await readReplayPoolFile(body, 'multi-english', ENGINE_VERSION)).toBeNull()
    expect(await readReplayPoolFile('not json', 'multi-brasileirao', ENGINE_VERSION)).toBeNull()
    expect(await readReplayPoolFile('[]', 'multi-brasileirao', ENGINE_VERSION)).toBeNull()
    // A file without the header is read as the file asked (old uploads), unless the caller requires
    // the header, as the legacy function does for an object of a catalog: then the file has to say
    // itself that it is of this version and of this group.
    const file = JSON.parse(body) as Row
    const without = (...keys: string[]) => JSON.stringify(Object.fromEntries(Object.entries(file).filter(([key]) => !keys.includes(key))))
    for (const headless of [without('engineVersion', 'pool'), without('engineVersion'), without('pool')]) {
      expect((await readReplayPoolFile(headless, 'multi-brasileirao', ENGINE_VERSION))?.contentHash).toBe(pool.contentHash)
      expect(await readReplayPoolFile(headless, 'multi-brasileirao', ENGINE_VERSION, true)).toBeNull()
    }
    expect((await readReplayPoolFile(body, 'multi-brasileirao', ENGINE_VERSION, true))?.contentHash).toBe(pool.contentHash)
    expect(await readReplayPoolFile(body, 'multi-brasileirao', PREVIOUS_ENGINE_VERSION, true)).toBeNull()
    expect(await readReplayPoolFile(body, 'multi-english', ENGINE_VERSION, true)).toBeNull()
  })

  it('maps the reducer input to the rows the builder reads', () => {
    const rows = roomAutoDraftRows(input(kindOf('worldcup2026'), [1, 3], { stars: true, formationId: '4-4-2' }))
    expect(rows.room).toEqual({ competition: 'worldcup2026', league: 'wc2026', mode: 'worldcup', capacity: 48, seed: SEED, engine_version: ENGINE_VERSION, settings: { stars: true } })
    expect(rows.players).toEqual([
      { id: seatId(1), slot_number: 1, display_name: 'Técnica 1', formation_id: '4-4-2', draft_status: 'joined', is_cpu: false },
      { id: seatId(3), slot_number: 3, display_name: 'Técnica 3', formation_id: '4-4-2', draft_status: 'joined', is_cpu: false },
    ])
  })

  it('at the start of the draft gives every competition the squads the legacy runtime gives, slot by slot', async () => {
    for (const competition of COMPETITIONS) {
      const kind = kindOf(competition)
      const pool = await poolOf(kind)
      // Two humans, a full room, and humans in slots that are not the first ones (seats that left).
      for (const slots of [[1, 2], Array.from({ length: kind.capacity }, (_, index) => index + 1), [2, 5, kind.capacity]]) {
        const built = ok(buildRoomAutoDrafts(input(kind, slots), roomEngine, pool))
        expect(built.poolHash, competition).toBe(pool.contentHash)
        expect(Object.keys(built.bySlot).map(Number), competition).toEqual(Array.from({ length: kind.capacity }, (_, index) => index + 1))
        expect(built.bySlot, `${competition} ${slots.length}`).toEqual(legacyDrafts(legacyRows(kind, slots, { left: slots.includes(1) ? [] : [1] }), pool))
      }
    }
  })

  it('at the sweep of an expired draft gives the free slots the squads the legacy runtime gives', async () => {
    for (const competition of ['brasileirao', 'worldcup', 'worldcup2026', 'copadobrasil', 'champions'] as Competition[]) {
      const kind = kindOf(competition)
      const pool = await poolOf(kind)
      // Humans in 1..4 at the start; 2 and 4 did not confirm: their rows moved past the capacity,
      // the CPU rows of the start are still there.
      const cpus = Array.from({ length: kind.capacity - 4 }, (_, index) => index + 5)
      const built = ok(buildRoomAutoDrafts(input(kind, [1, 3]), roomEngine, pool))
      const legacy = legacyDrafts(legacyRows(kind, [1, 3], { cpus, left: [2, 4] }), pool)
      expect(built.bySlot, competition).toEqual(legacy)
      // The freed slots get squads no other seat of the room has.
      const names = Object.values(built.bySlot).map((draft) => draft.displayName)
      expect(new Set(names.filter((name) => !name.startsWith('Técnica'))).size, competition).toBe(kind.capacity - 2)
    }
  })

  it('draws the same room on each engine version from that version\'s pool', async () => {
    for (const competition of ['brasileirao', 'worldcup2026'] as Competition[]) {
      const kind = kindOf(competition)
      for (const engineVersion of [PREVIOUS_ENGINE_VERSION, ENGINE_VERSION]) {
        const pool = await poolOf(kind, engineVersion)
        expect(pool.engineVersion).toBe(engineVersion)
        const built = ok(buildRoomAutoDrafts(input(kind, [1, 2, 3], { engineVersion }), roomEngine, pool))
        expect(built.bySlot).toEqual(legacyDrafts(legacyRows(kind, [1, 2, 3], { engineVersion }), pool))
      }
    }
  })

  it('a human seat gets a fallback XI in its own formation and keeps its name; a CPU seat gets a squad with its three names', async () => {
    const kind = kindOf('brasileirao')
    const pool = await poolOf(kind)
    const built = ok(buildRoomAutoDrafts(input(kind, [1, 2], { formationId: '3-5-2' }), roomEngine, pool))
    const other = ok(buildRoomAutoDrafts(input(kind, [1, 2], { formationId: '4-3-3' }), roomEngine, pool))
    expect(built.bySlot[1].displayName).toBe('Técnica 1')
    expect(built.bySlot[1].displayNames).toBeNull()
    expect(built.bySlot[1].xi.map((entry) => entry.pos)).not.toEqual(other.bySlot[1].xi.map((entry) => entry.pos))
    // A CPU plays the default formation whatever the humans chose.
    expect(built.bySlot[3]).toEqual(other.bySlot[3])
    expect(built.bySlot[3].displayNames).toEqual({ pt: expect.any(String), en: expect.any(String), es: expect.any(String) })
    expect(built.bySlot[3].displayName).toBe(built.bySlot[3].displayNames!.en)
    // What the room stores of a draft is bounded: 11 rows of position, name (40) and rating, an
    // integer average, names of 24.
    for (const draft of Object.values(built.bySlot)) {
      expect(draft.xi).toHaveLength(11)
      for (const entry of draft.xi) {
        expect(Object.keys(entry)).toEqual(['pos', 'name', 'overall'])
        expect(XI_POSITIONS).toContain(entry.pos)
        expect(String(entry.name).length).toBeLessThanOrEqual(40)
        expect(entry.overall).toBeGreaterThanOrEqual(1)
        expect(entry.overall).toBeLessThanOrEqual(100)
      }
      expect(Number.isInteger(draft.average)).toBe(true)
      expect(draft.displayName.length).toBeLessThanOrEqual(24)
    }
  })

  it('a stars room whose pool has too few top squads draws its CPU seats from the whole pool, and says so', async () => {
    const kind = kindOf('worldcup2026')
    const pool = await poolOf(kind)
    const fallbacks: string[] = []
    const built = ok(buildRoomAutoDrafts(input(kind, [1, 2], { stars: true }), roomEngine, pool, (error) => fallbacks.push(error)))
    expect(fallbacks).toHaveLength(1)
    expect(fallbacks[0]).toMatch(/^cpu-draft-failed:\d+$/)
    // The legacy runtime's own fallback, and the squads of the room without stars.
    expect(built.bySlot).toEqual(legacyDrafts(legacyRows(kind, [1, 2], { stars: true }), pool))
    expect(built.bySlot).toEqual(ok(buildRoomAutoDrafts(input(kind, [1, 2]), roomEngine, pool)).bySlot)
    // RoomDO logs it with the competition and the engine's code, nothing else.
    const logs: RoomLog[] = []
    const deps = roomDepsWith(() => pool, (entry) => logs.push(entry))
    expect(deps.buildAutoDrafts(input(kind, [1, 2], { stars: true })).ok).toBe(true)
    expect(logs).toEqual([{ level: 'error', message: 'auto-draft-stars-fallback', data: { competition: 'worldcup2026', error: fallbacks[0] } }])
    // A stars room with top squads enough needs no fallback.
    const league = kindOf('brasileirao')
    const leaguePool = await poolOf(league)
    const none: string[] = []
    expect(buildRoomAutoDrafts(input(league, [1, 2], { stars: true }), roomEngine, leaguePool, (error) => none.push(error)).ok).toBe(true)
    expect(none).toEqual([])
    // Another error of the engine in a stars room is not retried without stars either.
    const broken: AutoDraftEngine = { buildAuthoritativeMultiplayerAutoDrafts: () => { throw new Error('pool-data:brasileirao:base') } }
    expect(buildRoomAutoDrafts(input(league, [1, 2], { stars: true }), broken, leaguePool, (error) => none.push(error))).toEqual({ ok: false, error: 'draft-pool-incomplete' })
    expect(none).toEqual([])
    // Without stars the engine's refusal is not retried.
    const failing: AutoDraftEngine = { buildAuthoritativeMultiplayerAutoDrafts: () => { throw new Error('cpu-draft-failed:7') } }
    expect(buildRoomAutoDrafts(input(league, [1, 2]), failing, leaguePool, (error) => none.push(error))).toEqual({ ok: false, error: 'cpu-draft-failed' })
    expect(none).toEqual([])
  })

  it('answers an error, never a throw and never part of a room, when there is no pool or the builder fails', async () => {
    const kind = kindOf('brasileirao')
    const pool = await poolOf(kind)
    const room = input(kind, [1, 2])
    // No pool: the legacy code of a room that cannot start yet.
    expect(buildRoomAutoDrafts(room, roomEngine, null)).toEqual({ ok: false, error: 'draft-verifier-unavailable' })
    expect(roomDeps.buildAutoDrafts(room)).toEqual({ ok: false, error: 'draft-verifier-unavailable' })
    // A file without the squads of the room's league.
    expect(buildRoomAutoDrafts(room, roomEngine, { ...pool, pools: {} })).toEqual({ ok: false, error: 'draft-pool-incomplete' })
    expect(buildRoomAutoDrafts(room, roomEngine, { ...pool, pools: { 'brasileirao:base': [] } })).toEqual({ ok: false, error: 'draft-pool-incomplete' })
    // A pool with fewer squads than the room has seats.
    const few = { ...pool, pools: { 'brasileirao:base': pool.pools['brasileirao:base'].slice(0, 5) } }
    expect(buildRoomAutoDrafts(room, roomEngine, few)).toEqual({ ok: false, error: 'cpu-draft-failed' })
    const engine = (build: AutoDraftEngine['buildAuthoritativeMultiplayerAutoDrafts']): AutoDraftEngine => ({ buildAuthoritativeMultiplayerAutoDrafts: build })
    const real = roomEngine.buildAuthoritativeMultiplayerAutoDrafts(roomAutoDraftRows(room).room, roomAutoDraftRows(room).players, pool)
    expect(buildRoomAutoDrafts(room, engine(() => { throw new TypeError('Cannot read properties of undefined') }), pool)).toEqual({ ok: false, error: 'auto-draft-exception' })
    expect(buildRoomAutoDrafts(room, engine(() => { throw 'text' }), pool)).toEqual({ ok: false, error: 'auto-draft-exception' })
    expect(buildRoomAutoDrafts(room, engine(() => real.slice(0, 19)), pool)).toEqual({ ok: false, error: 'missing-auto-drafts' })
    expect(buildRoomAutoDrafts(room, engine(() => null as never), pool)).toEqual({ ok: false, error: 'missing-auto-drafts' })
    expect(buildRoomAutoDrafts(room, engine(() => [...real.slice(0, 19), real[0]]), pool)).toEqual({ ok: false, error: 'duplicate-auto-draft' })
    expect(buildRoomAutoDrafts(room, engine(() => [...real.slice(0, 19), { ...real[19], xi: (real[19].xi as Row[]).slice(0, 10) }]), pool)).toEqual({ ok: false, error: 'invalid-auto-draft' })
    expect(buildRoomAutoDrafts(room, engine(() => [...real.slice(0, 19), { ...real[19], slotNumber: 0 }]), pool)).toEqual({ ok: false, error: 'invalid-auto-draft' })
    const badEntry = (entry: Row) => [...real.slice(0, 19), { ...real[19], xi: [entry, ...(real[19].xi as Row[]).slice(1)] }]
    expect(buildRoomAutoDrafts(room, engine(() => badEntry({ pos: 'XX', name: 'A', overall: 80 })), pool)).toEqual({ ok: false, error: 'invalid-xi-entry' })
    expect(buildRoomAutoDrafts(room, engine(() => badEntry({ pos: 'GOL', name: 'CPU 3-1', overall: 80 })), pool)).toEqual({ ok: false, error: 'fake-cpu-xi-entry' })
    // The real builder still answers after all that.
    expect(buildRoomAutoDrafts(room, roomEngine, pool).ok).toBe(true)
  })

  it('is what RoomDO gives the reducer, from the pool the room holds', async () => {
    const kind = kindOf('copaamerica')
    const pool = await poolOf(kind)
    const asked: [string, number][] = []
    const deps = roomDepsWith((competition, engineVersion) => {
      asked.push([competition, engineVersion])
      return pool
    })
    const room = input(kind, [1, 2, 3])
    expect(deps.buildAutoDrafts(room)).toEqual(buildRoomAutoDrafts(room, roomEngine, pool))
    expect(asked).toEqual([['copaamerica', ENGINE_VERSION]])
  })
})
