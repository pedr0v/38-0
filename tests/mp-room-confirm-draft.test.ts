// The draft verifier of both room runtimes (supabase/functions/_shared/multiplayerConfirmDraft.ts):
// the legacy Edge Function's confirmDraft over its rows, and RoomDO's RoomDeps.verifyDraft over the
// reducer's input (workers/mp-rooms/src/roomDeps.ts), both on the engine bundle's
// verifyMultiplayerDraftTrace and the room's replay pool. An honest confirm gives the XI the client
// drafted, the same verdict on both paths; only a proof on the room's own pool refuses; anything
// else confirms with the confirm's XI (fail-open).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Squad } from '../src/data/types'
import { xiFromDraft } from '../src/engine/dailyReplay'
import { eligibleSlotsFor, isDraftDone, pickPlayer, potPicksFor, reroll, rerollBudget, startDraft, type DraftState } from '../src/engine/draft'
import { draftSwapTargets, swapDraftSlots } from '../src/engine/draftSwap'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { deriveMultiplayerDraftSeed } from '../src/multiplayer'
import type { MpConfirmDraftArgs, MpDraftOp } from '../supabase/functions/_shared/mpCore/protocol.ts'
import type { RoomDraftVerifyInput } from '../supabase/functions/_shared/mpCore/room.ts'
import { multiplayerReplayPoolGroup, readReplayPoolFile, safeXI, type RoomReplayPool } from '../supabase/functions/_shared/multiplayerAutoDrafts.ts'
import {
  CONFIRM_DRAFT_NO_POOL,
  buildRoomDraftVerdict,
  checkConfirmDraft,
  roomConfirmDraftRows,
  type ConfirmDraftEngine,
} from '../supabase/functions/_shared/multiplayerConfirmDraft.ts'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig } from '../supabase/functions/_shared/multiplayerRoomCreate.ts'
import type { Competition } from '../supabase/functions/_shared/multiplayerResultRows.ts'
import { roomDeps, roomDepsWith, roomEngine } from '../workers/mp-rooms/src/roomDeps.ts'
import { honestConfirm, roomPoolFile, type PoolRoomKind } from './mpRoomPools'

type Row = Record<string, unknown>

const rootDir = resolve(import.meta.dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')

const SEED = 20261127
const OTHER_HASH = 'e'.repeat(64)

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

interface Seat {
  slot: number
  formationId: string
  member: boolean
}

const seatId = (slot: number) => `00000000-0000-4000-8000-${String(slot).padStart(12, '0')}`

// The reducer's input for a confirm of `seat` in a room of `kind` started on `pool`.
function input(kind: PoolRoomKind, pool: RoomReplayPool, seat: Seat, confirm: MpConfirmDraftArgs, options: { stars?: boolean; engineVersion?: number; replayPoolHash?: string | null; storedOps?: MpDraftOp[] } = {}): RoomDraftVerifyInput {
  return {
    room: {
      seed: SEED,
      competition: kind.competition,
      league: kind.league,
      mode: kind.mode,
      engineVersion: options.engineVersion ?? ENGINE_VERSION,
      stars: options.stars ?? false,
      replayPoolHash: options.replayPoolHash === undefined ? pool.contentHash : options.replayPoolHash,
    },
    seat: { seatId: seatId(seat.slot), slot: seat.slot, formationId: seat.formationId },
    trace: confirm.ops,
    xi: confirm.xi,
    storedOps: options.storedOps ?? confirm.ops.slice(0, Math.floor(confirm.ops.length / 2)),
    paidEntitled: seat.member,
  }
}

// The rows of the same room and seat as the legacy confirmDraft reads them (select * of
// multiplayer_rooms and multiplayer_players), with the columns the Durable Object does not carry.
function legacyRows(value: RoomDraftVerifyInput): { room: Row; player: Row } {
  return {
    room: {
      id: '11111111-1111-4111-8111-111111111111',
      code: 'ABC234',
      visibility: 'private',
      competition: value.room.competition,
      league: value.room.league,
      mode: value.room.mode,
      capacity: 20,
      status: 'drafting',
      seed: value.room.seed,
      engine_version: value.room.engineVersion,
      current_round: 0,
      live_state: null,
      started_at: '2026-11-27T12:00:00.000Z',
      replay_pool_hash: value.room.replayPoolHash,
      settings: { roundSpeed: 'normal', ...(value.room.stars ? { stars: true } : {}) },
    },
    player: {
      id: value.seat.seatId,
      slot_number: value.seat.slot,
      display_name: 'Técnica',
      formation_id: value.seat.formationId,
      draft_status: 'drafting',
      is_member: value.paidEntitled,
      draft_ops: value.storedOps,
      xi: null,
    },
  }
}

// The legacy confirm's verdict over its rows: checkConfirmDraft as confirmDraft calls it.
function legacyCheck(value: RoomDraftVerifyInput, pool: RoomReplayPool | null) {
  const rows = legacyRows(value)
  return checkConfirmDraft(roomEngine, rows.room, rows.player, { trace: value.trace, xi: value.xi, storedOps: rows.player.draft_ops, savedXi: rows.player.xi }, value.paidEntitled, pool)
}

const SEATS: Seat[] = [
  { slot: 1, formationId: '4-3-3', member: true },
  { slot: 2, formationId: '4-4-2', member: false },
]

beforeAll(async () => {
  for (const competition of COMPETITIONS) await poolOf(kindOf(competition))
})

describe('the draft verifier of both room runtimes', () => {
  it('is wired into RoomDO and into the legacy confirmDraft, with the bundle as the engine', () => {
    const worker = read('workers/mp-rooms/src/roomDeps.ts')
    expect(worker).toContain('verifyDraft: (input) => buildRoomDraftVerdict(input, roomEngine, poolOf(input.room.competition, input.room.engineVersion)),')
    const legacy = read('supabase/functions/multiplayer-room/index.ts')
    const confirm = legacy.slice(legacy.indexOf('async function confirmDraft'), legacy.indexOf('// The engine bundle as the confirm check'))
    expect(confirm).toContain('const check = checkConfirmDraft(CONFIRM_DRAFT_ENGINE, room, player, {')
    expect(confirm).toContain('trace: body.draftOps,\n    xi: body.xi,\n    storedOps: player.draft_ops,\n    savedXi: player.xi,\n  }, paidEntitled, replayPools)')
    expect(confirm).not.toContain('judgeOnRecordedPool(')
    expect(legacy).toContain('const CONFIRM_DRAFT_ENGINE: ConfirmDraftEngine = { verifyMultiplayerDraftTrace }')
    // The bundle is the one the other shells use, unchanged (no new export).
    expect(roomEngine.verifyMultiplayerDraftTrace).toBeTypeOf('function')
  })

  it('maps the reducer input to the rows the bundle reads', () => {
    const kind = kindOf('worldcup2026')
    const pool = pools.get(`${ENGINE_VERSION}:worldcup2026`)!
    const value = input(kind, pool, { slot: 7, formationId: '3-5-2', member: false }, { ops: [['r']], xi: [] }, { stars: true })
    expect(roomConfirmDraftRows(value)).toEqual({
      room: { seed: SEED, competition: 'worldcup2026', league: 'wc2026', mode: 'worldcup', engine_version: ENGINE_VERSION, settings: { stars: true }, replay_pool_hash: pool.contentHash },
      player: { id: seatId(7), slot_number: 7, formation_id: '3-5-2' },
    })
  })

  it('gives an honest confirm the XI the client drafted, the legacy verdict, in every competition of the Durable Object', async () => {
    for (const competition of COMPETITIONS) {
      const kind = kindOf(competition)
      const pool = await poolOf(kind)
      for (const stars of [false, true]) {
        for (const seat of SEATS) {
          const room = { seed: SEED, league: kind.league, mode: kind.mode, stars, engineVersion: ENGINE_VERSION }
          // The member spends the extra re-roll of its budget.
          const confirm = honestConfirm(room, pool, seat, rerollBudget(false, seat.member).total)
          const value = input(kind, pool, seat, confirm, { stars })
          const label = `${competition} stars=${stars} slot ${seat.slot}`
          const verdict = buildRoomDraftVerdict(value, roomEngine, pool)
          expect(verdict, label).toEqual({ verdict: 'match', xi: confirm.xi })
          expect(legacyCheck(value, pool), label).toEqual({ status: 'match', xi: confirm.xi })
          // And as the bundle says it on the legacy rows, without the shell.
          const rows = legacyRows(value)
          expect(roomEngine.verifyMultiplayerDraftTrace(rows.room, rows.player, confirm.ops, confirm.xi, seat.member, pool, rows.player.draft_ops), label).toEqual({ status: 'match', xi: confirm.xi })
        }
      }
    }
  }, 120_000)

  it('replays a room on the pool of its own engine version', async () => {
    for (const competition of ['brasileirao', 'worldcup2026'] as Competition[]) {
      const kind = kindOf(competition)
      for (const engineVersion of [PREVIOUS_ENGINE_VERSION, ENGINE_VERSION]) {
        const pool = await poolOf(kind, engineVersion)
        const confirm = honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion }, pool, SEATS[0])
        expect(buildRoomDraftVerdict(input(kind, pool, SEATS[0], confirm, { engineVersion }), roomEngine, pool), `${competition} v${engineVersion}`).toEqual({ verdict: 'match', xi: confirm.xi })
      }
      // A room of one version on the pool of the other cannot be judged.
      const pool = await poolOf(kind, ENGINE_VERSION)
      const confirm = honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }, pool, SEATS[0])
      expect(buildRoomDraftVerdict(input(kind, pool, SEATS[0], confirm, { engineVersion: PREVIOUS_ENGINE_VERSION }), roomEngine, pool)).toEqual({ verdict: 'indeterminate', reason: 'pool-engine-version', xi: confirm.xi })
    }
  })

  // Palmeiras and Estudiantes of 2026 joined the Brasileirão and Libertadores pools of engine v8 after
  // it started (src/data/v7/addedInV8.json): the upload of the replay pools changes the pool under a
  // room whose draft is in progress. The pool before the upload is today's without the two squads.
  describe('a room that started its draft before the 2026 Libertadores finalists joined its pool', () => {
    const FINALISTS = ['2026-palmeiras-lib', '2026-estudiantes-de-la-plata-lib']
    const CHANGED: Competition[] = ['brasileirao', 'brasileirao_knockout', 'copadobrasil', 'libertadores']

    async function poolBefore(kind: PoolRoomKind): Promise<RoomReplayPool> {
      const file = JSON.parse((await roomPoolFile(kind, ENGINE_VERSION)).body) as { pools: Record<string, Squad[]> }
      const pools = Object.fromEntries(Object.entries(file.pools).map(([key, squads]) => [key, squads.filter((squad) => !FINALISTS.includes(squad.id))]))
      return (await readReplayPoolFile(JSON.stringify({ ...file, pools }), multiplayerReplayPoolGroup(kind.competition)!, ENGINE_VERSION))!
    }

    it.each(CHANGED)('%s: the confirm of a draft made on the old pool is accepted with its own XI, never refused', async (competition) => {
      const kind = kindOf(competition)
      const after = await poolOf(kind)
      const before = await poolBefore(kind)
      expect(before.contentHash).not.toBe(after.contentHash)
      let onAnotherDraft = 0
      for (const stars of [false, true]) {
        for (const seat of SEATS) {
          const label = `${competition} stars=${stars} slot ${seat.slot}`
          const room = { seed: SEED, league: kind.league, mode: kind.mode, stars, engineVersion: ENGINE_VERSION }
          const confirm = honestConfirm(room, before, seat, rerollBudget(false, seat.member).total)
          // Before the upload the server holds the old pool: an honest confirm is a match.
          expect(legacyCheck(input(kind, before, seat, confirm, { stars }), before), label).toEqual({ status: 'match', xi: confirm.xi })
          // After it, the room still names the pool it started on (replay_pool_hash).
          const value = input(kind, before, seat, confirm, { stars })
          const legacy = legacyCheck(value, after)
          const verdict = buildRoomDraftVerdict(value, roomEngine, after)
          if (legacy.status === 'match') {
            // The same seed can deal the same squads on both pools.
            expect(legacy, label).toEqual({ status: 'match', xi: confirm.xi })
            expect(verdict, label).toEqual({ verdict: 'match', xi: confirm.xi })
            continue
          }
          onAnotherDraft += 1
          expect(legacy.status, label).toBe('indeterminate')
          expect(legacy, label).toMatchObject({ reason: expect.stringMatching(/^replay-pool-changed:/), fallbackXi: confirm.xi })
          expect(verdict, label).toMatchObject({ verdict: 'indeterminate', reason: expect.stringMatching(/^replay-pool-changed:/), xi: confirm.xi })
        }
      }
      // The case this test is for: at least one of the four drafts is not the draft of the new pool.
      expect(onAnotherDraft, competition).toBeGreaterThan(0)
    })

    // What the fail-open covers: without the recorded pool the same honest confirm would be refused.
    it('the two pools deal different drafts: judged as a room of the new pool, the old draft is a mismatch', async () => {
      let refused = 0
      for (const competition of CHANGED) {
        const kind = kindOf(competition)
        const after = await poolOf(kind)
        const before = await poolBefore(kind)
        const confirm = honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }, before, SEATS[1])
        if (legacyCheck(input(kind, after, SEATS[1], confirm), after).status === 'mismatch') refused += 1
      }
      expect(refused).toBeGreaterThan(0)
    })
  })

  describe('refuses only a proof on the pool the room started on', () => {
    const kind = kindOf('brasileirao')
    const honest = () => honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }, pools.get(`${ENGINE_VERSION}:brasileirao`)!, SEATS[1])

    // Each cheat, and the reason both runtimes refuse it with.
    const cheats: [string, (confirm: MpConfirmDraftArgs) => { confirm: MpConfirmDraftArgs; storedOps?: MpDraftOp[] }, string][] = [
      ['another XI than the draft\'s', (confirm) => ({ confirm: { ...confirm, xi: confirm.xi.map((entry, index) => (index === 4 ? { ...entry, overall: entry.overall + 1 } : entry)) } }), 'xi:4'],
      ['a pick the draft never offered', (confirm) => ({ confirm: { ...confirm, ops: confirm.ops.map((op, index) => (index === 0 && op[0] === 'p' ? ['p', 999, op[2]] as MpDraftOp : op)) } }), 'multiplayer:player-index'],
      ['a re-roll over the seat\'s budget', (confirm) => ({ confirm: { ...confirm, ops: [...Array.from({ length: rerollBudget(false, false).total + 1 }, () => ['r'] as MpDraftOp), ...confirm.ops] } }), 'multiplayer:reroll-budget'],
      ['a trace that ends before the XI', (confirm) => ({ confirm: { ...confirm, ops: confirm.ops.slice(0, -1) } }), 'multiplayer:incomplete'],
      ['a redraft over squads already seen (F5)', (confirm) => ({ confirm, storedOps: [['r']] }), 'ops-prefix'],
      // Input the replay rejects as a move the screen never offered, never as a fault of the replay:
      // indices far out of range, moves of an empty slot, moves after the XI is complete, a trace that
      // is no trace and an XI of another size.
      ['a pick to a slot the player cannot hold', (confirm) => ({ confirm: { ...confirm, ops: confirm.ops.map((op, index) => (index === 0 ? ['p', op[1], 99] as MpDraftOp : op)) } }), 'multiplayer:illegal-pick'],
      ['a pick of an index far out of range', (confirm) => ({ confirm: { ...confirm, ops: confirm.ops.map((op, index) => (index === 0 ? ['p', 1e300, Number.MAX_SAFE_INTEGER] as MpDraftOp : op)) } }), 'multiplayer:player-index'],
      ['a move of an empty slot', (confirm) => ({ confirm: { ...confirm, ops: [['s', 0, 1], ...confirm.ops] } }), 'multiplayer:illegal-swap'],
      ['a move to a slot far out of range', (confirm) => ({ confirm: { ...confirm, ops: [...confirm.ops, ['s', 0, Number.MAX_SAFE_INTEGER]] } }), 'multiplayer:illegal-swap'],
      ['a pick after the XI is complete', (confirm) => ({ confirm: { ...confirm, ops: [...confirm.ops, ['p', 0, 0]] } }), 'multiplayer:pick-after-complete'],
      ['a re-roll after the XI is complete', (confirm) => ({ confirm: { ...confirm, ops: [...confirm.ops, ['r']] } }), 'multiplayer:reroll-after-complete'],
      ['a trace that is not a trace', (confirm) => ({ confirm: { ...confirm, ops: [['p', -1, 0], ...confirm.ops] } }), 'trace-shape'],
      ['a trace longer than any draft', (confirm) => ({ confirm: { ...confirm, ops: [...confirm.ops, ...Array.from({ length: 81 - confirm.ops.length }, () => ['r'] as MpDraftOp)] } }), 'trace-shape'],
      ['an XI of another size', (confirm) => ({ confirm: { ...confirm, xi: confirm.xi.slice(0, 10) } }), 'xi-shape'],
    ]

    it.each(cheats)('refuses %s', (_name, cheat, reason) => {
      const pool = pools.get(`${ENGINE_VERSION}:brasileirao`)!
      const { confirm, storedOps } = cheat(honest())
      const value = input(kind, pool, SEATS[1], confirm, storedOps ? { storedOps } : {})
      expect(buildRoomDraftVerdict(value, roomEngine, pool)).toEqual({ verdict: 'mismatch', reason })
      expect(legacyCheck(value, pool)).toEqual({ status: 'mismatch', reason })
    })

    it.each(cheats)('cannot judge %s on another pool than the room\'s, or in a room with no pool recorded', (_name, cheat, reason) => {
      const pool = pools.get(`${ENGINE_VERSION}:brasileirao`)!
      const { confirm, storedOps } = cheat(honest())
      // The XI the fallback keeps: the confirm's own when it has the shape of an XI (safeXI).
      const kept = safeXI(confirm.xi)
      for (const [replayPoolHash, prefix] of [[OTHER_HASH, 'replay-pool-changed'], [null, 'replay-pool-unrecorded']] as const) {
        const value = input(kind, pool, SEATS[1], confirm, { replayPoolHash, ...(storedOps ? { storedOps } : {}) })
        expect(buildRoomDraftVerdict(value, roomEngine, pool), prefix).toEqual({ verdict: 'indeterminate', reason: `${prefix}:${reason}`, xi: kept })
        expect(legacyCheck(value, pool), prefix).toEqual({ status: 'indeterminate', reason: `${prefix}:${reason}`, fallbackXi: kept })
      }
    })

    it('takes a trace whose stored part is shorter (a delta lost on the way) or empty', () => {
      const pool = pools.get(`${ENGINE_VERSION}:brasileirao`)!
      const confirm = honest()
      for (const storedOps of [[], confirm.ops.slice(0, 1), confirm.ops]) {
        expect(buildRoomDraftVerdict(input(kind, pool, SEATS[1], confirm, { storedOps }), roomEngine, pool)).toEqual({ verdict: 'match', xi: confirm.xi })
      }
    })

    it('a member\'s extra re-roll is no proof against the member, and is against who is not one', () => {
      const pool = pools.get(`${ENGINE_VERSION}:brasileirao`)!
      const room = { seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }
      const member = { ...SEATS[1], member: true }
      const confirm = honestConfirm(room, pool, member, rerollBudget(false, true).total)
      expect(buildRoomDraftVerdict(input(kind, pool, member, confirm), roomEngine, pool)).toEqual({ verdict: 'match', xi: confirm.xi })
      expect(buildRoomDraftVerdict(input(kind, pool, SEATS[1], confirm), roomEngine, pool)).toEqual({ verdict: 'mismatch', reason: 'multiplayer:reroll-budget' })
    })
  })

  describe('confirms with the confirm\'s XI when the replay cannot decide (fail-open)', () => {
    const kind = kindOf('brasileirao')

    it('with no pool at hand: RoomDO\'s deps without a pool, and the legacy confirm with no file', () => {
      const pool = pools.get(`${ENGINE_VERSION}:brasileirao`)!
      const confirm = honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }, pool, SEATS[0])
      const value = input(kind, pool, SEATS[0], confirm)
      expect(roomDeps.verifyDraft(value)).toEqual({ verdict: 'indeterminate', reason: CONFIRM_DRAFT_NO_POOL, xi: confirm.xi })
      expect(legacyCheck(value, null)).toEqual({ status: 'indeterminate', reason: CONFIRM_DRAFT_NO_POOL, fallbackXi: confirm.xi })
      // With the pool the deps hold, the same input is a match.
      expect(roomDepsWith(() => pool).verifyDraft(value)).toEqual({ verdict: 'match', xi: confirm.xi })
    })

    it('with a pool that lacks the room\'s league, of another group, or a replay that throws', () => {
      const pool = pools.get(`${ENGINE_VERSION}:brasileirao`)!
      const confirm = honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }, pool, SEATS[0])
      const value = input(kind, pool, SEATS[0], confirm)
      const emptied = { ...pool, pools: {} }
      expect(buildRoomDraftVerdict(value, roomEngine, emptied)).toEqual({ verdict: 'indeterminate', reason: 'pool-data:brasileirao:base', xi: confirm.xi })
      expect(buildRoomDraftVerdict(value, roomEngine, { ...pool, pool: 'daily-brasileirao' })).toEqual({ verdict: 'indeterminate', reason: 'pool-data-group', xi: confirm.xi })
      const throwing: ConfirmDraftEngine = { verifyMultiplayerDraftTrace: () => { throw new Error('boom') } }
      // The reducer catches a throw of its dep (verifyDraft in mpCore/room.ts) and fails open.
      expect(() => buildRoomDraftVerdict(value, throwing, pool)).toThrow('boom')
    })

    it('keeps only an XI the legacy runtime would keep: cleaned, else the seat\'s own (legacy), else none (RoomDO falls back in the reducer)', () => {
      const pool = pools.get(`${ENGINE_VERSION}:brasileirao`)!
      const confirm = honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }, pool, SEATS[0])
      const long = { ...confirm, xi: confirm.xi.map((entry, index) => (index === 0 ? { ...entry, name: 'n'.repeat(60), overall: 140 } : entry)) }
      const cleaned = [{ pos: long.xi[0].pos, name: 'n'.repeat(40), overall: 100 }, ...confirm.xi.slice(1)]
      expect(buildRoomDraftVerdict(input(kind, pool, SEATS[0], long, { replayPoolHash: null }), roomEngine, null)).toEqual({ verdict: 'indeterminate', reason: CONFIRM_DRAFT_NO_POOL, xi: cleaned })
      // A CPU's name or a position no formation has: nothing of the confirm is kept.
      for (const bad of [{ name: 'CPU 3-7' }, { pos: 'ALA' }]) {
        const fake = { ...confirm, xi: confirm.xi.map((entry, index) => (index === 5 ? { ...entry, ...bad } : entry)) }
        const value = input(kind, pool, SEATS[0], fake)
        expect(buildRoomDraftVerdict(value, roomEngine, null)).toEqual({ verdict: 'indeterminate', reason: CONFIRM_DRAFT_NO_POOL, xi: null })
        const rows = legacyRows(value)
        const saved = confirm.xi.map((entry) => ({ ...entry, name: `${entry.name} (início)` }))
        expect(checkConfirmDraft(roomEngine, rows.room, rows.player, { trace: value.trace, xi: value.xi, storedOps: [], savedXi: saved }, false, null)).toEqual({ status: 'indeterminate', reason: CONFIRM_DRAFT_NO_POOL, fallbackXi: saved })
      }
    })

    // A fault inside the bundle's replay (verifyMultiplayerDraftTrace catches it as
    // `exception:<message>`), injected through the pool: the squads of a copy of the room's pool
    // throw on the k-th read of their players, at the start of the draft, in the middle of the
    // replay and on its last read. Same pool hash, so a mismatch would still be a proof.
    it('when a fault inside the replay throws: both runtimes, and RoomDO\'s real deps', () => {
      const pool = pools.get(`${ENGINE_VERSION}:brasileirao`)!
      const key = Object.keys(pool.pools)[0]
      const faulty = (faultAt: number) => {
        let reads = 0
        const squads = (pool.pools[key] as Row[]).map((squad) => new Proxy(squad, {
          get(target, property, receiver) {
            if (property === 'players') {
              reads += 1
              if (reads === faultAt) throw new Error('injected replay fault')
            }
            return Reflect.get(target, property, receiver)
          },
        }))
        return { pool: { ...pool, pools: { [key]: squads } } as RoomReplayPool, reads: () => reads }
      }
      const confirm = honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }, pool, SEATS[1])
      const value = input(kind, pool, SEATS[1], confirm)
      // The proxies change nothing when no read throws, and count the reads of an honest replay.
      const counting = faulty(0)
      expect(buildRoomDraftVerdict(value, roomEngine, counting.pool)).toEqual({ verdict: 'match', xi: confirm.xi })
      const total = counting.reads()
      expect(total).toBeGreaterThan(2)
      const reason = 'exception:injected replay fault'
      for (const faultAt of [1, Math.floor(total / 2), total]) {
        const label = `fault on read ${faultAt} of ${total}`
        expect(buildRoomDraftVerdict(value, roomEngine, faulty(faultAt).pool), label).toEqual({ verdict: 'indeterminate', reason, xi: confirm.xi })
        expect(roomDepsWith(() => faulty(faultAt).pool).verifyDraft(value), label).toEqual({ verdict: 'indeterminate', reason, xi: confirm.xi })
        expect(legacyCheck(value, faulty(faultAt).pool), label).toEqual({ status: 'indeterminate', reason, fallbackXi: confirm.xi })
      }
      // A cheat the replay refuses stops reading the pool at the refusal: a fault later in the replay
      // (the last read of the honest one) does not turn the refusal into a fallback.
      const cheat = { ...confirm, ops: confirm.ops.map((op, index) => (index === 0 ? ['p', 999, op[2]] as MpDraftOp : op)) }
      const cheatValue = input(kind, pool, SEATS[1], cheat, { storedOps: [] })
      const cheatCount = faulty(0)
      expect(buildRoomDraftVerdict(cheatValue, roomEngine, cheatCount.pool)).toEqual({ verdict: 'mismatch', reason: 'multiplayer:player-index' })
      expect(cheatCount.reads()).toBeLessThan(total)
      expect(buildRoomDraftVerdict(cheatValue, roomEngine, faulty(total).pool)).toEqual({ verdict: 'mismatch', reason: 'multiplayer:player-index' })
      expect(legacyCheck(cheatValue, faulty(total).pool)).toEqual({ status: 'mismatch', reason: 'multiplayer:player-index' })
    })
  })

  // Reviewer's question on the fail-open of a fault: can a trace that passes the shape check make
  // the replay throw, and so turn any draft into a fallback? Random drafts a player could make
  // (picks, re-rolls and moves of signed players, each one the screen offers), and the same traces
  // with a move changed, added, dropped or repeated: on the room's own pool every one is a match or
  // a refusal, never `indeterminate`, in every competition of the Durable Object.
  it('judges every trace a player could send on the room\'s own pool: a match or a refusal, never indeterminate', () => {
    let judged = 0
    for (const competition of COMPETITIONS) {
      const kind = kindOf(competition)
      const pool = pools.get(`${ENGINE_VERSION}:${competition}`)!
      const isCup = kind.mode === 'copadobrasil' || kind.mode === 'facup'
      const squads = pool.pools[`${kind.league}:${isCup ? 'cup' : 'base'}`] as Squad[]
      for (let n = 0; n < 6; n += 1) {
        const rng = mulberry32(0x5eed + n * 7919 + competition.length * 31)
        const pick = (count: number) => Math.floor(rng() * count)
        const stars = n % 2 === 1
        const seat: Seat = { slot: 1 + pick(kind.capacity), formationId: FORMATIONS[pick(FORMATIONS.length)].id, member: n % 3 === 0 }
        const walk = randomDraft(squads, kind, seat, stars, rng)
        const traces: MpDraftOp[][] = [walk.ops]
        for (let m = 0; m < 6; m += 1) {
          const ops = walk.ops.map((op) => [...op] as MpDraftOp)
          const at = pick(Math.max(1, ops.length))
          const change = m % 6
          if (change === 0) ops.splice(at, 0, ['r'])
          else if (change === 1) ops.splice(at, 0, ['s', pick(12), pick(12)])
          else if (change === 2) ops.splice(at, 1)
          else if (change === 3) ops[at] = ['p', pick(30), pick(12)]
          else if (change === 4) ops.splice(at, 0, ops[at] ?? ['r'])
          else ops.push(['s', pick(11), pick(11)], ['p', pick(30), pick(11)])
          traces.push(ops)
        }
        for (const [index, ops] of traces.entries()) {
          const label = `${competition} stars=${stars} slot ${seat.slot} ${seat.formationId} trace ${index}`
          const value = input(kind, pool, seat, { ops, xi: walk.xi }, { stars })
          const verdict = buildRoomDraftVerdict(value, roomEngine, pool)
          expect(verdict.verdict, `${label}: ${JSON.stringify(verdict)}`).not.toBe('indeterminate')
          if (index === 0) expect(verdict, label).toEqual({ verdict: 'match', xi: walk.xi })
          expect(legacyCheck(value, pool).status, label).toBe(verdict.verdict)
          judged += 1
        }
      }
    }
    expect(judged).toBe(COMPETITIONS.length * 6 * 7)
  }, 120_000)
})

// A whole draft a player could make: each move is one the draft screen offers (a re-roll while the
// budget lasts, a move of a signed player to a slot that takes him, a pick of a player to a slot he
// can hold), chosen at random.
function randomDraft(squads: Squad[], kind: PoolRoomKind, seat: Seat, stars: boolean, rng: () => number): MpConfirmDraftArgs {
  const pick = (count: number) => Math.floor(rng() * count)
  const formation = FORMATIONS.find((item) => item.id === seat.formationId)!
  const budget = rerollBudget(false, seat.member)
  let draft: DraftState = startDraft(squads, formation, mulberry32(deriveMultiplayerDraftSeed(SEED, seat.slot)), budget.total, stars, potPicksFor(kind.mode), budget.adGated, ENGINE_VERSION)
  const ops: MpDraftOp[] = []
  while (!isDraftDone(draft)) {
    const choice = rng()
    if (choice < 0.15 && draft.rerolls > 0) {
      ops.push(['r'])
      draft = reroll(draft)
      continue
    }
    const signed = draft.picks.flatMap((entry, index) => (entry ? [index] : []))
    const from = signed.length > 0 ? signed[pick(signed.length)] : -1
    const targets = from >= 0 && choice < 0.55 ? draftSwapTargets(draft, from) : []
    if (targets.length > 0) {
      const to = targets[pick(targets.length)]
      ops.push(['s', from, to])
      draft = swapDraftSlots(draft, from, to)
      continue
    }
    const options = draft.current.players.flatMap((player, index) => {
      const slots = eligibleSlotsFor(player, draft)
      return slots.length > 0 ? [{ index, slots }] : []
    })
    const option = options[pick(options.length)]
    const slot = option.slots[pick(option.slots.length)]
    ops.push(['p', option.index, slot])
    draft = pickPlayer(draft, draft.current.players[option.index], slot)
  }
  return { ops, xi: xiFromDraft(draft).map((entry) => ({ pos: entry.pos, name: entry.name, overall: entry.overall })) }
}
