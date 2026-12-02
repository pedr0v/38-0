// A whole room on the path RoomDO runs, compared with the legacy runtime at every step of the
// game: the runtime over SQLite (workers/mp-rooms/src/roomRuntime.ts), the deps RoomDO gives the
// reducer (roomDeps.ts), and the replay pool read from a bucket before every input (roomPools.ts).
// The room is created, seated, drafted from the pool and played round by round to its end through
// reduceRoom; what its sockets get as live_state (liveView, in the snapshot) is, each round, the
// round the legacy Edge Function builds from its own rows and its own previous live_state
// (simulateLiveRound), and its seats after the draft are the ones legacy stores (cleanAutoDrafts),
// with the XI of every human replayed from the trace its client confirms (checkConfirmDraft).
//
// The two chains never share a round: the room's next round is built from what the reducer kept
// (createdAt, speed and engineVersion stamped by it, its ready list), the legacy one from what
// advanceLiveRound stored. A builder that came to read one of those fields would split them here.
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import type { MpCmdArgs, MpOp } from '../supabase/functions/_shared/mpCore/protocol.ts'
import {
  ROOM_DRAFT_SWEEP_MS,
  ROOM_ROUND_START_TIMEOUT_MS,
  roomSnapshot,
  type RoomActor,
  type RoomInput,
  type RoomLog,
  type RoomSeat,
  type RoomState,
} from '../supabase/functions/_shared/mpCore/room.ts'
import { averageFromXI, buildAutoDraftsWithStarsFallback, cleanAutoDrafts, readReplayPoolFile, multiplayerReplayPoolGroup, type RoomReplayPool } from '../supabase/functions/_shared/multiplayerAutoDrafts.ts'
import { simulateLiveRound } from '../supabase/functions/_shared/multiplayerLiveRound.ts'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig } from '../supabase/functions/_shared/multiplayerRoomCreate.ts'
import type { Competition } from '../supabase/functions/_shared/multiplayerResultRows.ts'
import { roomDepsWith, roomEngine } from '../workers/mp-rooms/src/roomDeps.ts'
import { ReplayPoolCache, RoomPoolHolder, replayPoolPinnedPath } from '../workers/mp-rooms/src/roomPools.ts'
import { RoomRuntime, type RoomApplied } from '../workers/mp-rooms/src/roomRuntime.ts'
import type { RoomSql, RoomSqlValue } from '../workers/mp-rooms/src/roomStorage.ts'
import { FakeBucket, honestConfirm, roomPoolFile, type PoolRoomKind } from './mpRoomPools'

type Row = Record<string, unknown>

const T0 = 1_795_000_000_000
const ROOM_ID = '11111111-1111-4111-8111-111111111111'
const SEED = 20261127

// Every competition mp-api creates on the Durable Object (all but the Weekend), at its room size.
const COMPETITIONS = (Object.keys(MULTIPLAYER_ROOM_SIZES) as Competition[]).filter((competition) => competition !== 'weekend')

function kindOf(competition: Competition): PoolRoomKind {
  return { competition, ...multiplayerCompetitionConfig(competition), capacity: MULTIPLAYER_ROOM_SIZES[competition][0] }
}

function openStorage() {
  const db = new DatabaseSync(':memory:')
  const sql: RoomSql = {
    exec: (query: string, ...bindings: RoomSqlValue[]) => db.prepare(query).all(...bindings) as Record<string, unknown>[],
  }
  return {
    sql,
    transactionSync<T>(run: () => T): T {
      db.exec('begin')
      try {
        const result = run()
        db.exec('commit')
        return result
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
  }
}

const iso = (ms: number) => new Date(ms).toISOString()

// The rows of the room as the legacy runtime reads them (select * of multiplayer_rooms and
// multiplayer_players), from the Durable Object's state, with `live_state` the legacy chain's own.
function legacyRows(state: RoomState, status: string, liveState: Row | null): { room: Row; players: Row[] } {
  return {
    room: {
      id: state.id,
      code: state.code,
      visibility: state.visibility,
      competition: state.competition,
      league: state.league,
      mode: state.mode,
      capacity: state.capacity,
      status,
      seed: state.seed,
      engine_version: state.engineVersion,
      host_player_id: state.hostSeatId,
      current_round: state.currentRound,
      live_state: liveState,
      started_at: state.startedAt == null ? null : iso(state.startedAt),
      updated_at: iso(T0),
      replay_pool_hash: state.replayPoolHash,
      settings: { roundSpeed: state.settings.roundSpeed, memberRoom: state.settings.memberRoom, ...(state.settings.stars ? { stars: true } : {}) },
    },
    players: state.seats.map((seat) => ({
      id: seat.id,
      room_id: state.id,
      slot_number: seat.slot,
      display_name: seat.displayName,
      display_names: seat.displayNames,
      formation_id: seat.formationId,
      draft_status: seat.draftStatus,
      is_cpu: seat.isCpu,
      is_member: seat.isMember,
      picks_count: seat.picksCount,
      average: seat.average,
      xi: seat.xi,
      auth_user_id: seat.userId,
      guest_token_hash: null,
      last_seen_at: iso(seat.lastSeenAt),
    })),
  }
}

// What the builder's clock and the ready marks add to a round: not the round itself.
const round = (liveState: unknown): Row => ({ ...(liveState as Row), createdAt: null, readyPlayerIds: [] })

interface Options {
  humans: number
  engineVersion?: number
  stars?: boolean
  // Seats (by index of the accounts) that never confirm their draft: the sweep takes them.
  absent?: number[]
}

interface Played {
  state: RoomState
  rounds: Row[]
  logs: RoomLog[]
  // R2 reads of the whole room.
  reads: number
  // The legacy drafts of the start, by slot.
  startDrafts: Map<number, Row>
}

// One room from its creation to `finished`, as RoomDO drives it: the pool before every input, then
// the input. Throws when the room does not get there.
async function play(kind: PoolRoomKind, options: Options): Promise<Played> {
  const engineVersion = options.engineVersion ?? ENGINE_VERSION
  const file = await roomPoolFile(kind, engineVersion)
  const bucket = new FakeBucket()
  bucket.put(file.path, file.body)
  const pool = (await readReplayPoolFile(file.body, multiplayerReplayPoolGroup(kind.competition)!, engineVersion))!
  let now = T0
  const logs: RoomLog[] = []
  const log = (entry: RoomLog) => logs.push(entry)
  const holder = new RoomPoolHolder(new ReplayPoolCache(() => now), () => bucket, log)
  // The status of the room at each call of a dep that draws from the pool.
  const drew: string[] = []
  const drawing = <A extends unknown[], R>(run: (...args: A) => R) => (...args: A): R => {
    drew.push(runtime.state()!.status)
    return run(...args)
  }
  const base = roomDepsWith((competition, version) => holder.pool(competition, version), log)
  const deps = { ...base, buildAutoDrafts: drawing(base.buildAutoDrafts), verifyDraft: drawing(base.verifyDraft) }
  const storage = openStorage()
  let runtime = new RoomRuntime(storage, deps, log)
  // A new incarnation: the state comes back from its rows.
  const restart = () => {
    runtime = new RoomRuntime(storage, deps, log)
  }
  const input = async (value: RoomInput): Promise<RoomApplied> => {
    await holder.prepare(runtime.state())
    return runtime.input(value, now)
  }
  let commands = 0
  const cmd = async <O extends MpOp>(who: RoomActor, op: O, args: MpCmdArgs[O]): Promise<RoomApplied> => {
    commands += 1
    return input({ type: 'cmd', actor: who, id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(commands).padStart(12, '0')}`, op, args } as RoomInput)
  }
  const accepted = (applied: RoomApplied, what: string) => {
    if (!applied.committed || applied.acks.some((ack) => !ack.ok)) throw new Error(`${kind.competition}: ${what} refused (${applied.error ?? applied.acks.find((ack) => !ack.ok)?.error})`)
  }
  const state = () => runtime.state()!

  const actors: RoomActor[] = Array.from({ length: options.humans }, (_, index) => ({
    socketId: `55555555-5555-4555-8555-${String(index + 1).padStart(12, '0')}`,
    userId: `22222222-2222-4222-8222-${String(index + 1).padStart(12, '0')}`,
    userKey: String(index + 1).padStart(64, '0'),
    displayName: `Técnica ${index + 1}`,
    isMember: true,
    isAdmin: false,
    isModerator: false,
    chatBan: null,
    ticketIssuedAt: null,
  }))
  const created = runtime.create(
    { id: ROOM_ID, code: 'ABC2345', visibility: 'private', competition: kind.competition, league: kind.league, mode: kind.mode, capacity: kind.capacity, seed: SEED, engineVersion, settings: { roundSpeed: 'fast', stars: options.stars === true }, creator: actors[0] },
    now,
  )
  if (!created.committed) throw new Error(`create refused: ${created.error}`)
  for (const [index, actor] of actors.entries()) {
    accepted(await input({ type: 'connect', actor }), 'connect')
    if (index > 0) accepted(await cmd(actor, 'join_seat', {}), 'join_seat')
  }

  // The draft: the squads of the pool, as legacy's startDraft stores them.
  const lobby = legacyRows(state(), 'lobby', null)
  const startDrafts = cleanAutoDrafts(buildAutoDraftsWithStarsFallback(roomEngine, lobby.room, lobby.players, pool, () => {}))
  now += 1000
  accepted(await cmd(actors[0], 'start_draft', {}), 'start_draft')
  expect(state().status).toBe('drafting')
  expect(state().replayPoolHash).toBe(pool.contentHash)
  const seatOf = (slot: number): RoomSeat => state().seats.find((seat) => seat.slot === slot)!
  for (let slot = 1; slot <= kind.capacity; slot += 1) {
    const seat = seatOf(slot)
    const draft = startDrafts.get(slot)!
    expect({ xi: seat.xi, average: seat.average }, `${kind.competition} slot ${slot}`).toEqual({ xi: draft.xi, average: draft.average })
    expect(seat.isCpu).toBe(slot > options.humans)
    // A CPU seat is the squad of the pool; a human keeps the name of its account.
    if (seat.isCpu) expect({ displayName: seat.displayName, displayNames: seat.displayNames, status: seat.draftStatus }).toEqual({ displayName: draft.displayName, displayNames: draft.displayNames, status: 'confirmed' })
    else expect(seat.displayName).toBe(`Técnica ${slot}`)
  }
  const absent = new Set(options.absent ?? [])
  now += 1000
  // Each human drafts as the app does: its own deal, a re-roll for every other seat, the app's
  // auto-complete; it saves the first half of its trace (draft_ops) and confirms the whole of it
  // with its XI. The room keeps the XI it replays, which is the XI the client drafted.
  for (const [index, actor] of actors.entries()) {
    if (absent.has(index)) continue
    const seat = state().seats.find((entry) => entry.userId === actor.userId)!
    const room = { seed: SEED, league: kind.league, mode: kind.mode, stars: options.stars === true, engineVersion }
    const confirm = honestConfirm(room, pool, { slot: seat.slot, formationId: seat.formationId, member: seat.isMember }, index % 2)
    accepted(await cmd(actor, 'draft_ops', { fromIndex: 0, ops: confirm.ops.slice(0, Math.ceil(confirm.ops.length / 2)) }), 'draft_ops')
    accepted(await cmd(actor, 'confirm_draft', confirm), 'confirm_draft')
    expect(seatOf(seat.slot), `${kind.competition} slot ${seat.slot}`).toMatchObject({ draftStatus: 'confirmed', xi: confirm.xi, average: averageFromXI(confirm.xi), draftOps: [] })
  }
  // Every confirm was replayed and matched: none fell back.
  expect(logs.filter((entry) => entry.message.startsWith('confirm-draft-')), kind.competition).toEqual([])
  if (absent.size > 0) {
    // The draft time ends: legacy's finalizeExpiredDraft moves the rows of who did not confirm past
    // the capacity and draws CPU squads for their slots, over the roster without them.
    const before = legacyRows(state(), 'drafting', null)
    const leaving = new Set(actors.filter((_, index) => absent.has(index)).map((actor) => actor.userId))
    const projected = before.players.map((player) => (leaving.has(player.auth_user_id as string) ? { ...player, draft_status: 'left', slot_number: kind.capacity + Number(player.slot_number) } : player))
    const sweepDrafts = cleanAutoDrafts(buildAutoDraftsWithStarsFallback(roomEngine, before.room, projected, pool, () => {}))
    now = state().startedAt! + ROOM_DRAFT_SWEEP_MS
    restart()
    await input({ type: 'alarm' })
    for (const index of absent) {
      const seat = seatOf(index + 1)
      const draft = sweepDrafts.get(index + 1)!
      expect({ isCpu: seat.isCpu, xi: seat.xi, average: seat.average, displayName: seat.displayName, displayNames: seat.displayNames }).toEqual({ isCpu: true, xi: draft.xi, average: draft.average, displayName: draft.displayName, displayNames: draft.displayNames })
      expect(state().seats.find((entry) => entry.userId === actors[index].userId)).toMatchObject({ draftStatus: 'left', slot: kind.capacity + index + 1, xi: null })
    }
  }
  expect(state().status).toBe('ready')
  const staying = actors.filter((_, index) => !absent.has(index))

  // The rounds. `legacyLive` is what multiplayer_rooms.live_state would hold.
  const rounds: Row[] = []
  let legacyLive: Row | null = null
  for (let steps = 0; state().status !== 'finished'; steps += 1) {
    if (steps > 80) throw new Error(`${kind.competition}: the room does not end`)
    const before = state()
    const next = before.currentRound + 1
    const rows = legacyRows(before, 'ready', legacyLive)
    now += 1000
    restart()
    const host = staying.find((actor) => before.seats.some((seat) => seat.id === before.hostSeatId && seat.userId === actor.userId))
    if (host) await cmd(host, 'ready', { round: next })
    if (state().status !== 'live') {
      // No human of this driver is the host any more: the room's own timer starts the round.
      now += ROOM_ROUND_START_TIMEOUT_MS
      await input({ type: 'alarm' })
    }
    const live = state().live
    if (state().status !== 'live' || !live || live.round !== next) throw new Error(`${kind.competition}: round ${next} did not start`)
    const legacy = simulateLiveRound(roomEngine, rows.room, rows.players, 'fast', next)
    // What a socket gets: the snapshot's live_state (liveView of the stored state).
    const seen = roomSnapshot(state(), null, now).room.live_state
    expect(round(seen), `${kind.competition} v${engineVersion} round ${next}`).toEqual(round(legacy))
    expect(seen).toMatchObject({ createdAt: iso(live.startedAt), speed: 'fast', engineVersion, readyPlayerIds: [] })
    rounds.push(seen as Row)
    now = live.startedAt + live.durationMs
    for (const actor of staying) if (state().status === 'live') await cmd(actor, 'ready', { round: next })
    // Legacy keeps the ready marks in the round it stored (merge_multiplayer_live_ready).
    legacyLive = { ...legacy, readyPlayerIds: [...live.ready] }
  }
  // The reducer draws only where the shell has the pool ready (roomNeedsReplayPool).
  expect([...new Set(drew)].sort()).toEqual(['drafting', 'lobby'])
  return { state: state(), rounds, logs, reads: bucket.gets.length, startDrafts }
}

describe('a whole room on RoomDO\'s path, against the legacy runtime', () => {
  it('plays a 48-seat World Cup 2026 of humans to its champion, round by round the legacy rounds', async () => {
    const kind = kindOf('worldcup2026')
    const { state, rounds, logs, reads } = await play(kind, { humans: 48 })
    expect(rounds.map((entry) => entry.roundNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(rounds[0]).toMatchObject({ phase: 'groups' })
    expect(rounds.at(-1)).toMatchObject({ tournamentComplete: true, phase: 'finished' })
    expect(state).toMatchObject({ status: 'finished', finishReason: 'complete', currentRound: 8 })
    const champion = state.seats.find((seat) => seat.id === rounds.at(-1)!.championPlayerId)
    expect(champion).toMatchObject({ isCpu: false, draftStatus: 'confirmed' })
    // The pool was read once, for the lobby and the draft, and nothing was asked after them.
    expect(reads).toBe(1)
    // Each confirm was replayed: the 48 seats play the XIs their clients drafted (play() checks each).
    expect(state.seats.filter((seat) => !seat.isCpu && seat.draftStatus === 'confirmed')).toHaveLength(48)
    expect(logs.filter((entry) => entry.level === 'error')).toEqual([])
  })

  it('plays every competition of a room to its end, drafted from its pool, as the legacy runtime does', async () => {
    for (const competition of COMPETITIONS) {
      const kind = kindOf(competition)
      const { state, rounds, logs } = await play(kind, { humans: 2 })
      expect(state.status, competition).toBe('finished')
      expect(state.finishReason, competition).toBe('complete')
      expect(rounds.length, competition).toBeGreaterThan(0)
      expect(rounds.map((entry) => entry.roundNumber), competition).toEqual(rounds.map((_, index) => index + 1))
      expect(state.seats.filter((seat) => seat.draftStatus !== 'left'), competition).toHaveLength(kind.capacity)
      expect(logs.filter((entry) => entry.level === 'error'), competition).toEqual([])
    }
  }, 120_000)

  it('plays a league to its 38th round with the leader as champion', async () => {
    const { state, rounds } = await play(kindOf('brasileirao'), { humans: 6 })
    expect(rounds).toHaveLength(38)
    for (const entry of rounds.slice(0, 37)) expect(entry).toMatchObject({ tournamentComplete: false, phase: 'league', championPlayerId: null })
    expect(rounds[37]).toMatchObject({ roundNumber: 38, tournamentComplete: true, phase: 'finished' })
    expect(state.seats.some((seat) => seat.id === rounds[37].championPlayerId)).toBe(true)
    expect(state).toMatchObject({ status: 'finished', finishReason: 'complete', currentRound: 38 })
  })

  it('plays the rooms of the previous engine version on that version\'s pool', async () => {
    for (const competition of ['brasileirao', 'worldcup2026', 'copadobrasil'] as Competition[]) {
      const { state, rounds } = await play(kindOf(competition), { humans: 3, engineVersion: PREVIOUS_ENGINE_VERSION })
      expect(state).toMatchObject({ status: 'finished', finishReason: 'complete', engineVersion: PREVIOUS_ENGINE_VERSION })
      for (const entry of rounds) expect(entry.engineVersion).toBe(PREVIOUS_ENGINE_VERSION)
    }
  })

  it('a stars room starts on the stars fallback of its pool and plays to its end', async () => {
    const { state, logs } = await play(kindOf('worldcup2026'), { humans: 4, stars: true })
    expect(state).toMatchObject({ status: 'finished', finishReason: 'complete' })
    expect(logs.filter((entry) => entry.level === 'error').map((entry) => entry.message)).toEqual(['auto-draft-stars-fallback'])
  })

  it('a draft that runs out of time gives the seats of who did not confirm to squads of the pool, and the room plays on', async () => {
    const kind = kindOf('copadobrasil')
    const { state, rounds } = await play(kind, { humans: 5, absent: [1, 3] })
    expect(state).toMatchObject({ status: 'finished', finishReason: 'complete' })
    expect(rounds.at(-1)).toMatchObject({ tournamentComplete: true })
    expect(state.seats.filter((seat) => !seat.isCpu && seat.draftStatus === 'confirmed')).toHaveLength(3)
    expect(state.seats.filter((seat) => seat.isCpu)).toHaveLength(kind.capacity - 3)
  })

  it('a draft swept after an upload and a restart of the object draws from the pool it started on, or waits for it without moving', async () => {
    const kind = kindOf('copadobrasil')
    const started = await roomPoolFile(kind, ENGINE_VERSION)
    const group = multiplayerReplayPoolGroup(kind.competition)!
    const poolA = (await readReplayPoolFile(started.body, group, ENGINE_VERSION))!

    let now = T0
    const bucket = new FakeBucket()
    bucket.put(started.path, started.body)
    const storage = openStorage()
    const logs: RoomLog[] = []
    const log = (entry: RoomLog) => logs.push(entry)
    // One incarnation of the object: its own holder, over a cache of the isolate.
    const incarnation = (cache: ReplayPoolCache) => {
      const holder = new RoomPoolHolder(cache, () => bucket, log)
      const runtime: RoomRuntime = new RoomRuntime(storage, roomDepsWith((competition, version) => holder.pool(competition, version), log), log)
      return async (value: RoomInput) => {
        await holder.prepare(runtime.state())
        return runtime.input(value, now)
      }
    }
    const actors: RoomActor[] = [1, 2, 3].map((index) => ({
      socketId: `55555555-5555-4555-8555-${String(index).padStart(12, '0')}`,
      userId: `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
      userKey: String(index).padStart(64, '0'),
      displayName: `Técnica ${index}`,
      isMember: true,
      isAdmin: false,
      isModerator: false,
      chatBan: null,
      ticketIssuedAt: null,
    }))
    const first = new RoomRuntime(storage, roomDepsWith(() => null), log)
    first.create({ id: ROOM_ID, code: 'ABC2345', visibility: 'private', competition: kind.competition, league: kind.league, mode: kind.mode, capacity: kind.capacity, seed: SEED, engineVersion: ENGINE_VERSION, settings: { roundSpeed: 'fast' }, creator: actors[0] }, now)
    let input = incarnation(new ReplayPoolCache(() => now))
    const cmd = (who: RoomActor, op: MpOp, n: number, args: unknown = {}) => input({ type: 'cmd', actor: who, id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, op, args } as RoomInput)
    // The honest confirm of a seat, on the pool the draft started on.
    const confirmOf = (slot: number) => honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }, poolA, { slot, formationId: '4-3-3', member: true })
    for (const [index, actor] of actors.entries()) {
      await input({ type: 'connect', actor })
      if (index > 0) await cmd(actor, 'join_seat', 10 + index)
    }
    await cmd(actors[0], 'start_draft', 20)
    await cmd(actors[0], 'confirm_draft', 21, confirmOf(1))
    await cmd(actors[2], 'confirm_draft', 22, confirmOf(3))
    const read = () => new RoomRuntime(storage, roomDepsWith(() => null), log).state()!
    expect(read()).toMatchObject({ status: 'drafting', replayPoolHash: poolA.contentHash })
    expect(read().seats.filter((seat) => seat.draftStatus === 'confirmed' && !seat.isCpu).map((seat) => seat.xi)).toEqual([confirmOf(1).xi, confirmOf(3).xi])
    // What legacy's sweep gives slot 2 on each pool.
    const sweepOn = (pool: RoomReplayPool) => {
      const before = legacyRows(read(), 'drafting', null)
      const projected = before.players.map((player) => (player.auth_user_id === actors[1].userId ? { ...player, draft_status: 'left', slot_number: kind.capacity + 2 } : player))
      return cleanAutoDrafts(buildAutoDraftsWithStarsFallback(roomEngine, before.room, projected, pool, () => {})).get(2)!
    }
    const onA = sweepOn(poolA)
    // The upload after the start: A without the squad A gives that seat.
    const parsed = JSON.parse(started.body) as { pools: Record<string, { club: string; year: number }[]> }
    const bodyB = JSON.stringify({ ...parsed, pools: Object.fromEntries(Object.entries(parsed.pools).map(([key, squads]) => [key, squads.filter((squad) => `${squad.club} ${squad.year}` !== onA.displayName)])) })
    const poolB = (await readReplayPoolFile(bodyB, group, ENGINE_VERSION))!
    expect(Object.values(poolB.pools)[0].length).toBe(Object.values(poolA.pools)[0].length - 1)
    expect(sweepOn(poolB).displayName).not.toBe(onA.displayName)

    // The upload replaces the file of the group, and the object restarts (a new isolate too).
    bucket.put(started.path, bodyB)
    const readsBefore = bucket.gets.length
    input = incarnation(new ReplayPoolCache(() => now))
    now = read().startedAt! + ROOM_DRAFT_SWEEP_MS
    const frozen = read()
    await input({ type: 'alarm' })
    // No copy of A: the sweep waits, and nothing of the room but its retry time moved.
    expect({ ...read(), autoStartRetryAt: null, events: [], eventBytes: 0 }).toEqual({ ...frozen, autoStartRetryAt: null, events: [], eventBytes: 0 })
    expect(read().autoStartRetryAt).toBeGreaterThan(now)
    expect(logs.map((entry) => entry.message)).toEqual(expect.arrayContaining(['replay-pool-pinned-unavailable', 'draft-timeout-failed']))
    // The new incarnation asks only for the copy of A, never for the file of the group.
    expect(bucket.gets.slice(readsBefore).map((get) => get.key)).toEqual([replayPoolPinnedPath(group, ENGINE_VERSION, poolA.contentHash)])

    // mp:pools wrote the copy of A: the next try sweeps with A, as legacy on A.
    bucket.put(replayPoolPinnedPath(group, ENGINE_VERSION, poolA.contentHash), started.body)
    now = read().autoStartRetryAt!
    await input({ type: 'alarm' })
    const swept = read()
    expect(swept.status).toBe('ready')
    expect(swept.seats.find((seat) => seat.slot === 2)).toMatchObject({ isCpu: true, xi: onA.xi, average: onA.average, displayName: onA.displayName })
    expect(swept.seats.find((seat) => seat.userId === actors[1].userId)).toMatchObject({ draftStatus: 'left' })
  })

  it('a sweep handed another pool than the one the draft started on (a lobby read that came back late) waits without moving, then sweeps on its own pool', async () => {
    const kind = kindOf('copadobrasil')
    const started = await roomPoolFile(kind, ENGINE_VERSION)
    const group = multiplayerReplayPoolGroup(kind.competition)!
    const poolA = (await readReplayPoolFile(started.body, group, ENGINE_VERSION))!
    const parsed = JSON.parse(started.body) as { pools: Record<string, unknown[]> }
    const bodyB = JSON.stringify({ ...parsed, pools: Object.fromEntries(Object.entries(parsed.pools).map(([key, squads]) => [key, squads.slice(1)])) })
    const poolB = (await readReplayPoolFile(bodyB, group, ENGINE_VERSION))!
    expect(poolB.contentHash).not.toBe(poolA.contentHash)

    let now = T0
    const bucket = new FakeBucket()
    bucket.put(started.path, started.body)
    const storage = openStorage()
    const logs: RoomLog[] = []
    const log = (entry: RoomLog) => logs.push(entry)
    const holder = new RoomPoolHolder(new ReplayPoolCache(() => now), () => bucket, log)
    // What the deps draw from: the pool held, or the other pool while `late` stands for it.
    let late: RoomReplayPool | null = null
    const runtime = new RoomRuntime(storage, roomDepsWith((competition, version) => late ?? holder.pool(competition, version), log), log)
    const input = async (value: RoomInput) => {
      await holder.prepare(runtime.state())
      return runtime.input(value, now)
    }
    const actors: RoomActor[] = [1, 2, 3].map((index) => ({
      socketId: `55555555-5555-4555-8555-${String(index).padStart(12, '0')}`,
      userId: `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
      userKey: String(index).padStart(64, '0'),
      displayName: `Técnica ${index}`,
      isMember: true,
      isAdmin: false,
      isModerator: false,
      chatBan: null,
      ticketIssuedAt: null,
    }))
    runtime.create({ id: ROOM_ID, code: 'ABC2345', visibility: 'private', competition: kind.competition, league: kind.league, mode: kind.mode, capacity: kind.capacity, seed: SEED, engineVersion: ENGINE_VERSION, settings: { roundSpeed: 'fast' }, creator: actors[0] }, now)
    const cmd = (who: RoomActor, op: MpOp, n: number, args: unknown = {}) => input({ type: 'cmd', actor: who, id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, op, args } as RoomInput)
    // The honest confirm of a seat, on the pool the draft started on.
    const confirmOf = (slot: number) => honestConfirm({ seed: SEED, league: kind.league, mode: kind.mode, stars: false, engineVersion: ENGINE_VERSION }, poolA, { slot, formationId: '4-3-3', member: true })
    for (const [index, actor] of actors.entries()) {
      await input({ type: 'connect', actor })
      if (index > 0) await cmd(actor, 'join_seat', 10 + index)
    }
    await cmd(actors[0], 'start_draft', 20)
    await cmd(actors[0], 'confirm_draft', 21, confirmOf(1))
    await cmd(actors[2], 'confirm_draft', 22, confirmOf(3))
    const read = () => new RoomRuntime(storage, roomDepsWith(() => null), log).state()!
    expect(read()).toMatchObject({ status: 'drafting', replayPoolHash: poolA.contentHash })
    expect(read().seats.filter((seat) => seat.draftStatus === 'confirmed' && !seat.isCpu).map((seat) => seat.xi)).toEqual([confirmOf(1).xi, confirmOf(3).xi])
    const before = legacyRows(read(), 'drafting', null)
    const projected = before.players.map((player) => (player.auth_user_id === actors[1].userId ? { ...player, draft_status: 'left', slot_number: kind.capacity + 2 } : player))
    const onA = cleanAutoDrafts(buildAutoDraftsWithStarsFallback(roomEngine, before.room, projected, poolA, () => {})).get(2)!

    // The draft time ends while the shell hands the room the other pool.
    late = poolB
    now = read().startedAt! + ROOM_DRAFT_SWEEP_MS
    const frozen = read()
    await input({ type: 'alarm' })
    expect({ ...read(), autoStartRetryAt: null, events: [], eventBytes: 0 }).toEqual({ ...frozen, autoStartRetryAt: null, events: [], eventBytes: 0 })
    expect(read()).toMatchObject({ status: 'drafting', replayPoolHash: poolA.contentHash })
    expect(read().autoStartRetryAt).toBeGreaterThan(now)
    expect(logs.filter((entry) => entry.message === 'draft-timeout-failed')).toEqual([{ level: 'error', message: 'draft-timeout-failed', data: { roomId: ROOM_ID, error: 'replay-pool-mismatch' } }])

    // The next try has the pool it started on: the sweep is legacy's on that pool.
    late = null
    now = read().autoStartRetryAt!
    await input({ type: 'alarm' })
    const swept = read()
    expect(swept).toMatchObject({ status: 'ready', replayPoolHash: poolA.contentHash })
    expect(swept.seats.find((seat) => seat.slot === 2)).toMatchObject({ isCpu: true, xi: onA.xi, average: onA.average, displayName: onA.displayName })
    expect(swept.seats.find((seat) => seat.userId === actors[1].userId)).toMatchObject({ draftStatus: 'left' })
  })
})
