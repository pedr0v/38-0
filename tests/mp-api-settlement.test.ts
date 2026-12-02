// The effect sink of mp-api, part 2 (workers/mp-api/src/roomSettlement.ts; issue #1, Phase 3,
// 4/7): the check of the two effects of the game, the rows mp-api builds from them against the
// rows the legacy runtime builds from the same room, and what each outcome becomes for the room.
// The settlement itself runs against Postgres as mp_api_writer in tests/deno/mpRoomSettlementDb.ts
// (db:verify).
import { describe, expect, it } from 'vitest'
import { buildMultiplayerLiveRound } from '../src/multiplayerLive'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import {
  ROOM_DRAFT_SWEEP_MS,
  ROOM_LOBBY_TIMEOUT_MS,
  ROOM_ROUND_READY_TIMEOUT_MS,
  ROOM_ROUND_START_TIMEOUT_MS,
  type RoomEffect,
  type RoomState,
} from '../supabase/functions/_shared/mpCore/room.ts'
import { payloadHash, settlementPayload } from '../supabase/functions/_shared/mpSettlement/compute.ts'
import type { SqlClient } from '../supabase/functions/_shared/mpSettlement/writer.ts'
import { multiplayerHeadToHeadRows, type MultiplayerHeadToHeadLiveState } from '../supabase/functions/_shared/multiplayerHeadToHead.ts'
import { buildMultiplayerResultRows, cleanName } from '../supabase/functions/_shared/multiplayerResultRows.ts'
import { roomUserKey } from '../supabase/functions/_shared/mpCore/roomTicket.ts'
import { applyRoomEffect, parseRoomEffectEnvelope, type RoomEffectAnswer } from '../workers/mp-api/src/roomEffects'
import { HEAD_TO_HEAD_SQL, ROOM_RESULT_ACCOUNTS_SQL, roomResultsPayload, type ResultsEffect, type RoundEffect } from '../workers/mp-api/src/roomSettlement'
import type { RoomDelivery } from '../workers/mp-rooms/src/roomRuntime'
import { COPA_DO_BRASIL, FullRoom, WORLD_CUP_2026, type FullRoomKind, type LegacyRoundBuilder } from './mpRoomFull'
import { CONFIRM } from './mpRoomHarness'

const ROOM = 'a1111111-1111-4111-8111-11111111111b'
const CODE = 'ABC2345'
const USERS = ['c2222222-2222-4222-8222-222222222201', 'c2222222-2222-4222-8222-222222222202', 'c2222222-2222-4222-8222-222222222203']
const SEATS = ['33333333-3333-4333-8333-333333333301', '33333333-3333-4333-8333-333333333302', '33333333-3333-4333-8333-333333333303']
const T = Date.parse('2026-11-26T12:00:00Z')

function players() {
  return USERS.map((userId, index) => ({ seatId: SEATS[index], userId, displayName: `Nome ${index + 1}`, isMember: index === 0, average: 80.5 - index, slot: index + 1 }))
}

function liveState(round = 2, complete = true) {
  return {
    roundNumber: round,
    createdAt: new Date(T + round * 60_000).toISOString(),
    engineVersion: ENGINE_VERSION,
    tournamentComplete: complete,
    championPlayerId: SEATS[0],
    fixtures: [{ id: 'm1', homePlayerId: SEATS[1], awayPlayerId: SEATS[0], homeGoals: 0, awayGoals: 3 }, { id: 'm2', homePlayerId: SEATS[2], awayPlayerId: 'cpu-4', homeGoals: 1, awayGoals: 1 }],
    table: [...SEATS, 'cpu-4'].map((playerId, index) => ({ playerId, played: 2, w: 2 - Math.min(2, index), d: 0, l: Math.min(2, index), gf: 5 - index, ga: index, pts: 3 * (2 - Math.min(2, index)) })),
  }
}

function resultsEnvelope(effect: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) {
  const id = `${ROOM}:40`
  return {
    id, seq: 40, kind: 'room_results', attempt: 1, roomCode: CODE,
    effect: {
      id, kind: 'room_results', roomId: ROOM, roomCode: CODE, competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', visibility: 'private',
      engineVersion: ENGINE_VERSION, createdAt: T, startedAt: T + 30_000, finishedAt: T + 600_000, settings: { stars: true, encyclopedia: false },
      players: players(), liveState: liveState(), ...effect,
    },
    ...overrides,
  }
}

function roundEnvelope(effect: Record<string, unknown> = {}) {
  const id = `${ROOM}:31`
  return {
    id, seq: 31, kind: 'round_played', attempt: 3, roomCode: CODE,
    effect: { id, kind: 'round_played', roomId: ROOM, competition: 'brasileirao', engineVersion: ENGINE_VERSION, round: 2, players: players(), liveState: liveState(2, false), ...effect },
  }
}

describe('room effect envelope: the effects of the game', () => {
  it('accepts a room_results and a round_played as the room sends them, keeping the known fields only', () => {
    const results = parseRoomEffectEnvelope(resultsEnvelope({ extra: 1 }))
    expect(results).toEqual({
      ok: true,
      envelope: {
        id: `${ROOM}:40`, seq: 40, attempt: 1, roomCode: CODE,
        effect: {
          kind: 'room_results', roomId: ROOM, roomCode: CODE, competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', visibility: 'private',
          engineVersion: ENGINE_VERSION, createdAt: T, startedAt: T + 30_000, finishedAt: T + 600_000, settings: { stars: true, encyclopedia: false },
          players: players(), liveState: liveState(),
        },
      },
    })
    expect(parseRoomEffectEnvelope(roundEnvelope())).toEqual({
      ok: true,
      envelope: {
        id: `${ROOM}:31`, seq: 31, attempt: 3, roomCode: CODE,
        effect: { kind: 'round_played', roomId: ROOM, competition: 'brasileirao', engineVersion: ENGINE_VERSION, round: 2, players: players(), liveState: liveState(2, false) },
      },
    })
    // A room that never left the lobby by its own clock, no human seat, the envelope's code gone
    // with the room's state, the engine this one replaced: all sound.
    for (const effect of [{ startedAt: null }, { players: [] }, { engineVersion: PREVIOUS_ENGINE_VERSION, liveState: { ...liveState(), engineVersion: PREVIOUS_ENGINE_VERSION } }]) {
      expect(parseRoomEffectEnvelope(resultsEnvelope(effect)), JSON.stringify(Object.keys(effect))).toMatchObject({ ok: true })
    }
    expect(parseRoomEffectEnvelope(resultsEnvelope({}, { roomCode: null }))).toMatchObject({ ok: true, envelope: { roomCode: null, effect: { roomCode: CODE } } })
    expect(parseRoomEffectEnvelope(resultsEnvelope({ players: [{ ...players()[0], average: null, extra: true }] }))).toMatchObject({ ok: true, envelope: { effect: { players: [{ ...players()[0], average: null }] } } })
  })

  it('refuses every field of a room_results out of shape as bad-envelope', () => {
    const one = players()[0]
    const bad: Record<string, unknown>[] = [
      { roomCode: 'abc2345' }, { roomCode: null }, { roomCode: undefined },
      { competition: 7 }, { competition: undefined },
      { league: '' }, { league: 'a b' }, { league: 'x'.repeat(65) }, { mode: null },
      { visibility: 'secret' }, { visibility: undefined },
      { engineVersion: 0 }, { engineVersion: '8' }, { engineVersion: 8.5 },
      { createdAt: 0 }, { createdAt: '1' }, { startedAt: 0 }, { startedAt: undefined }, { startedAt: 'x' }, { finishedAt: null }, { finishedAt: -1 }, { finishedAt: 2 ** 53 },
      { settings: null }, { settings: { stars: 1, encyclopedia: false } }, { settings: { stars: true } }, { settings: Object.create({ stars: true, encyclopedia: true }) },
      { players: null }, { players: {} }, { players: Array.from({ length: 65 }, () => one) },
      { players: [{ ...one, seatId: one.seatId.replace('3', 'A') }] }, { players: [{ ...one, seatId: 'seat-1' }] }, { players: [{ ...one, userId: 'x' }] }, { players: [{ ...one, displayName: 5 }] },
      { players: [{ ...one, displayName: 'n'.repeat(201) }] }, { players: [{ ...one, isMember: 'true' }] }, { players: [{ ...one, average: '80' }] },
      { players: [{ ...one, average: Number.NaN }] }, { players: [{ ...one, average: undefined }] }, { players: [{ ...one, slot: 0 }] }, { players: [{ ...one, slot: 65 }] },
      { players: [null] }, { players: [Object.create(one)] },
      // Two seats of one account, or one seat twice: a result is unique per room and account.
      { players: [one, { ...players()[1], userId: one.userId }] }, { players: [one, { ...players()[1], seatId: one.seatId }] },
      { liveState: null }, { liveState: [] }, { liveState: 'x' },
      // Not a finished tournament, or a round of another engine version than the room's.
      { liveState: { ...liveState(), tournamentComplete: false } }, { liveState: { ...liveState(), tournamentComplete: 'true' } },
      { liveState: { ...liveState(), engineVersion: PREVIOUS_ENGINE_VERSION } }, { liveState: { ...liveState(), engineVersion: undefined } },
    ]
    for (const effect of bad) {
      expect(parseRoomEffectEnvelope(resultsEnvelope(effect)), `#${bad.indexOf(effect)} ${JSON.stringify(effect).slice(-90)}`).toEqual({ ok: false, error: 'bad-envelope', id: `${ROOM}:40`, kind: 'room_results', seq: 40 })
    }
    for (const effect of [{ round: 0 }, { round: '2' }, { round: 3 }, { round: undefined }, { players: null }, { liveState: null }, { engineVersion: 0 }, { competition: null }]) {
      expect(parseRoomEffectEnvelope(roundEnvelope(effect)), JSON.stringify(effect)).toEqual({ ok: false, error: 'bad-envelope', id: `${ROOM}:31`, kind: 'round_played', seq: 31 })
    }
    // A round is not asked to be the last one.
    expect(parseRoomEffectEnvelope(roundEnvelope({ round: 3, liveState: liveState(3, true) })).ok).toBe(true)
  })

  it('names what this part does not settle, so the row waits: the Weekend, a competition or an engine this build does not know', () => {
    for (const envelope of [resultsEnvelope, roundEnvelope]) {
      expect(parseRoomEffectEnvelope(envelope({ competition: 'weekend' }))).toMatchObject({ ok: false, error: 'room-kind-unsupported' })
      expect(parseRoomEffectEnvelope(envelope({ competition: 'superliga2031' }))).toMatchObject({ ok: false, error: 'room-kind-unsupported' })
      for (const version of [ENGINE_VERSION + 1, PREVIOUS_ENGINE_VERSION - 1]) {
        expect(parseRoomEffectEnvelope(envelope({ engineVersion: version, liveState: { ...liveState(), engineVersion: version } })), String(version)).toMatchObject({ ok: false, error: 'engine-version-unknown' })
      }
    }
  })
})

// --------------------------------------------------------------------------------------------
// The rows: mp-api gets the human seats of the room, the legacy runtime read every row of
// multiplayer_players. The same room must give the same results either way.
// --------------------------------------------------------------------------------------------

// The engine's round builder. FullRoom gives it to the room through the round shell RoomDO runs
// (buildRoomLiveRound, _shared/multiplayerLiveRound.ts), which also ends a league after its last
// round (maybeCompleteRoundRobinLiveState), as the legacy runtime does.
const realBuilder = buildMultiplayerLiveRound as unknown as LegacyRoundBuilder
const BUNDESLIGA: FullRoomKind = { competition: 'bundesliga', league: 'bundesliga', mode: 'roundRobin', capacity: 18 }
const iso = (ms: number) => new Date(ms).toISOString()

interface Played {
  state: RoomState
  results: Extract<RoomEffect, { kind: 'room_results' }>
  rounds: Extract<RoomEffect, { kind: 'round_played' }>[]
}

// A room of the real engine played to its results: `humans` accounts sit, `confirm` of them
// confirm their draft (the others are swept at the draft's time), and the rest are CPUs.
function play(kind: FullRoomKind, humans: number, confirm = humans): Played {
  const effects: RoomEffect[] = []
  const room = new FullRoom({ kind, buildLiveRound: realBuilder, onStep: (step) => effects.push(...step.out.effects) })
  const seated = room.actors.slice(0, humans)
  for (const [index, entry] of seated.entries()) {
    room.run('connect', { type: 'connect', actor: { ...entry, displayName: `Jogadora ${index + 1}`, isMember: index % 2 === 0 } })
    if (index > 0) room.cmd({ ...entry, displayName: `Jogadora ${index + 1}`, isMember: index % 2 === 0 }, 'join_seat', {})
  }
  if (humans < kind.capacity) {
    room.now = room.state.lobbyReadyAt! + ROOM_LOBBY_TIMEOUT_MS
    room.run('alarm', { type: 'alarm' })
  } else {
    room.cmd(seated[0], 'start_draft', {})
  }
  expect(room.state.status).toBe('drafting')
  room.now += 1000
  for (const entry of seated.slice(0, confirm)) room.cmd(entry, 'confirm_draft', CONFIRM)
  if (confirm < humans) {
    room.now = room.state.startedAt! + ROOM_DRAFT_SWEEP_MS
    room.run('alarm', { type: 'alarm' })
  }
  expect(room.state.status).toBe('ready')
  for (let turns = 0; room.state.status !== 'finished'; turns += 1) {
    // A step the room refuses leaves it where it was: fail, do not spin.
    if (turns >= 200) throw new Error(`the room does not end: ${room.state.status} round ${room.state.currentRound} retry ${room.state.autoStartRetryAt} complete ${String(room.state.live?.state.tournamentComplete)}`)
    if (room.state.status === 'ready') {
      room.now = room.state.roundReadyAt! + ROOM_ROUND_START_TIMEOUT_MS
      room.run('kickoff', { type: 'alarm' })
      continue
    }
    const live = room.state.live!
    room.now = live.startedAt + live.durationMs + ROOM_ROUND_READY_TIMEOUT_MS
    room.run('ready-timeout', { type: 'alarm' })
  }
  expect(room.state.finishReason).toBe('complete')
  const results = effects.filter((effect) => effect.kind === 'room_results')
  expect(results).toHaveLength(1)
  return { state: room.state, results: results[0] as Played['results'], rounds: effects.filter((effect) => effect.kind === 'round_played') as Played['rounds'] }
}

function envelopeOf(effect: RoomEffect, code: string) {
  return { id: effect.id, seq: Number(effect.id.slice(effect.id.lastIndexOf(':') + 1)), kind: effect.kind, attempt: 1, roomCode: code, effect: structuredClone(effect) }
}

// Every seat row of the finished room, as the legacy runtime read multiplayer_players.
function legacyPlayers(state: RoomState) {
  return state.seats.map((seat) => ({
    id: seat.id, auth_user_id: seat.userId, slot_number: seat.slot, display_name: seat.displayName, draft_status: seat.draftStatus,
    is_cpu: seat.isCpu, is_member: seat.isMember, average: seat.average,
  }))
}

describe('the rows mp-api builds are the legacy runtime\'s, from the human seats alone', () => {
  const cases: [string, FullRoomKind, number, number][] = [
    ['World Cup 2026, 48 humans', WORLD_CUP_2026, 48, 48],
    ['World Cup 2026, 5 humans and 43 CPUs', WORLD_CUP_2026, 5, 5],
    ['World Cup 2026, 6 humans seated, 2 of them swept at the draft', WORLD_CUP_2026, 6, 4],
    ['Copa do Brasil, 64 humans', COPA_DO_BRASIL, 64, 64],
    ['Copa do Brasil, 7 humans and 57 CPUs', COPA_DO_BRASIL, 7, 7],
    ['Bundesliga (a league table), 4 humans and 14 CPUs', BUNDESLIGA, 4, 4],
  ]

  it.each(cases)('%s', async (_label, kind, humans, confirmed) => {
    const { state, results, rounds } = play(kind, humans, confirmed)
    const parsed = parseRoomEffectEnvelope(envelopeOf(results, state.code))
    if (!parsed.ok) throw new Error(parsed.error)
    const payload = roomResultsPayload(parsed.envelope.effect as ResultsEffect)
    expect(payload.results).toHaveLength(confirmed)

    const legacy = buildMultiplayerResultRows({
      room: {
        id: state.id, code: state.code, competition: state.competition, visibility: state.visibility, league: state.league, engine_version: state.engineVersion,
        started_at: iso(state.startedAt!), created_at: iso(state.createdAt), settings: { stars: state.settings.stars, encyclopedia: state.settings.encyclopedia },
      },
      players: legacyPlayers(state),
      liveState: results.liveState,
      dailyAttemptByUser: new Map(),
      fallbackEngineVersion: ENGINE_VERSION,
      now: iso(state.finishedAt!),
    })!
    const expected = settlementPayload({ roomId: state.id, roomCode: state.code, competition: state.competition, weekendPointsMultiplier: null, finishedAt: iso(state.finishedAt!), rows: legacy.rows })
    expect(payload).toEqual(expected)
    expect(await payloadHash(payload)).toBe(await payloadHash(expected))
    // Every human has a rank of its own, the champion's seat is first, and the stats are there.
    expect(new Set(payload.results.map((row) => row.final_rank)).size).toBe(confirmed)
    expect(payload.results.every((row) => row.human_count === confirmed && row.server_verified && row.engine_version === state.engineVersion)).toBe(true)
    expect(payload.results.every((row) => row.wins != null && row.gf != null && row.camp_max_pts != null)).toBe(true)
    // The room's own times, to the millisecond.
    expect(Date.parse(payload.finishedAt)).toBe(state.finishedAt)
    expect(payload.results.map((row) => Date.parse(row.season_started_at))).toEqual(payload.results.map(() => state.startedAt))

    // The head-to-head rows of every round, the same way.
    expect(rounds.length).toBeGreaterThan(0)
    let fixtures = 0
    for (const round of rounds) {
      const sent = parseRoomEffectEnvelope(envelopeOf(round, state.code))
      if (!sent.ok) throw new Error(sent.error)
      const effect = sent.envelope.effect as RoundEffect
      const queries: unknown[][] = []
      const sql = { unsafe: async (text: string, params: unknown[] = []) => { queries.push([text, ...params]); return [{ written: 0 }] }, begin: async () => { throw new Error('no transaction for a round') } } as unknown as SqlClient
      const answer = await applyRoomEffect(envelopeOf(round, state.code), { openDb: () => ({ sql, close: async () => {} }), log: () => {} })
      expect(answer).toEqual({ status: 'answered', ok: true })
      const legacyHumans = await Promise.all(legacyPlayers(state).filter((row) => !row.is_cpu && row.draft_status === 'confirmed' && row.auth_user_id).map(async (row) => ({
        id: row.id, authUserId: row.auth_user_id!, userKey: await roomUserKey(row.auth_user_id!), displayName: cleanName(row.display_name), isMember: row.is_member,
      })))
      const legacyRows = multiplayerHeadToHeadRows(state.id, state.competition, legacyHumans, round.liveState as MultiplayerHeadToHeadLiveState)
      fixtures += legacyRows.length
      if (legacyRows.length === 0) {
        expect(queries).toEqual([])
        continue
      }
      expect(queries).toHaveLength(1)
      const [text, json, roomId, competition, roundNumber] = queries[0]
      expect([text, roomId, competition, roundNumber]).toEqual([HEAD_TO_HEAD_SQL, state.id, state.competition, String(effect.round)])
      const sentRows = (JSON.parse(json as string) as Record<string, unknown>[]).map((row) => ({ ...row, room_id: state.id, competition: state.competition, round_number: effect.round }))
      expect(sentRows).toEqual(legacyRows.map((row) => ({ ...row })))
    }
    // Humans met each other at least once in every one of these rooms but the knockouts' draw says.
    if (kind === BUNDESLIGA || humans === kind.capacity) expect(fixtures).toBeGreaterThan(0)
  }, 120_000)
})

// --------------------------------------------------------------------------------------------
// What each outcome of the settlement becomes for the room.
// --------------------------------------------------------------------------------------------

type Query = { text: string; params: unknown[] }

// A database that answers the writer's statements by what they are. `fail` throws on the first
// statement that matches it.
function settlementDb(options: { existing?: { payload_hash: string; result_count: number }; fail?: RegExp; seasonTotals?: boolean; stored?: string[] } = {}) {
  const queries: Query[] = []
  let began = 0
  const unsafe = async (text: string, params: unknown[] = []) => {
    queries.push({ text, params })
    if (options.fail?.test(text)) throw Object.assign(new Error(`duplicate key for ${USERS[0]} Nome 1`), { name: 'PostgresError', code: '40001' })
    if (/insert into public\.multiplayer_room_settlements/.test(text)) return options.existing ? [] : [{ room_id: ROOM }]
    if (/select payload_hash, result_count/.test(text)) return options.existing ? [options.existing] : []
    if (/insert into public\.multiplayer_results/.test(text)) return (JSON.parse(params[0] as string) as { user_id: string }[]).map((row, index) => ({ id: `r-${index}`, user_id: row.user_id, server_verified: true }))
    if (/set result_count =/.test(text)) return [{ result_count: 3 }]
    if (text === ROOM_RESULT_ACCOUNTS_SQL) return (options.stored ?? USERS).map((user_id) => ({ user_id }))
    return []
  }
  const sql = { unsafe, begin: async <T,>(fn: (tx: { unsafe: typeof unsafe }) => Promise<T>) => { began += 1; return fn({ unsafe }) } } as unknown as SqlClient
  return { sql, queries, began: () => began }
}

async function run(envelope: unknown, db: ReturnType<typeof settlementDb>) {
  const logs: Record<string, unknown>[] = []
  const answer: RoomEffectAnswer = await applyRoomEffect(envelope, { openDb: () => ({ sql: db.sql, close: async () => {} }), log: (line) => logs.push(line) })
  // What the room reads: mp-api's answer is a RoomDelivery.
  const delivery: RoomDelivery = answer
  return { answer: delivery, logs }
}

describe('room_results in the sink', () => {
  const base = { evt: 'mp-room-effect', effectId: `${ROOM}:40`, kind: 'room_results', seq: 40, attempt: 1 }

  it('settles through the two functions of the role, with no write mode, and answers the points of every seat', async () => {
    const db = settlementDb()
    const { answer, logs } = await run(resultsEnvelope(), db)
    // No result is read back here (the stand-in has none): every seat gets 0, never a missing key.
    expect(answer).toEqual({ status: 'answered', ok: true, result: { rankingPointsByPlayerId: Object.fromEntries(SEATS.map((seat) => [seat, 0])) } })
    expect(logs).toEqual([{ ...base, outcome: 'settled', results: 3 }])
    const settlement = db.queries.find((query) => /insert into public\.multiplayer_room_settlements/.test(query.text))!
    expect(settlement.params.slice(0, 2)).toEqual([ROOM, CODE])
    // write_mode: null. The row is no evidence of MP_STANDINGS_WRITE.
    expect(settlement.params[4]).toBeNull()
    const results = db.queries.find((query) => /insert into public\.multiplayer_results/.test(query.text))!
    expect(results.text).toContain('join public.mp_room_existing_accounts(')
    expect(results.text).not.toContain('auth.users')
    // created_at of the results: the room's finish, whenever the effect arrives.
    expect(results.params.slice(1, 5)).toEqual([ROOM, CODE, 'brasileirao', '1.00'])
    expect(Date.parse(results.params[5] as string)).toBe(T + 600_000)
    const rows = JSON.parse(results.params[0] as string) as Record<string, unknown>[]
    expect(rows.map((row) => [row.user_id, row.final_rank, row.display_name, row.is_member, Date.parse(row.season_started_at as string), row.stars, row.human_count])).toEqual(
      USERS.map((user, index) => [user, index + 1, `Nome ${index + 1}`, index === 0, T + 30_000, true, 3]),
    )
    const emails = db.queries.find((query) => /mp_room_queue_result_emails/.test(query.text))!
    expect(emails.params).toEqual([JSON.stringify(['r-0', 'r-1', 'r-2'])])
    expect(db.queries.some((query) => /upsert_email_automation_candidate|email_automation_variant/.test(query.text))).toBe(false)
  })

  it('a seat without a stored result has no key in the points, as in the legacy runtime', async () => {
    // The account of the second seat was deleted before the settlement: its row was not stored.
    const db = settlementDb({ stored: [USERS[0], USERS[2]] })
    const { answer } = await run(resultsEnvelope(), db)
    expect(answer).toEqual({ status: 'answered', ok: true, result: { rankingPointsByPlayerId: { [SEATS[0]]: 0, [SEATS[2]]: 0 } } })
    const read = db.queries.find((query) => query.text === ROOM_RESULT_ACCOUNTS_SQL)!
    expect(read.params).toEqual([ROOM])
    // No stored result at all: an empty map, still answered.
    expect((await run(resultsEnvelope(), settlementDb({ stored: [] }))).answer).toEqual({ status: 'answered', ok: true, result: { rankingPointsByPlayerId: {} } })
  })

  it('a second delivery finds the settlement row: no result, no e-mail, the same answer shape', async () => {
    const first = settlementDb()
    await run(resultsEnvelope(), first)
    const hash = first.queries.find((query) => /insert into public\.multiplayer_room_settlements/.test(query.text))!.params[2] as string
    const db = settlementDb({ existing: { payload_hash: hash, result_count: 3 } })
    const { answer, logs } = await run(resultsEnvelope({}, { attempt: 2 }), db)
    expect(answer).toMatchObject({ status: 'answered', ok: true, result: { rankingPointsByPlayerId: {} } })
    expect(logs).toEqual([{ ...base, attempt: 2, outcome: 'replayed', results: 3 }])
    expect(db.queries.some((query) => /insert into public\.multiplayer_results|mp_room_queue_result_emails/.test(query.text))).toBe(false)
    // The hash does not move with the delivery: the attempt, the envelope's code, the time.
    const again = settlementDb()
    await run(resultsEnvelope({}, { attempt: 9, roomCode: null }), again)
    expect(again.queries.find((query) => /insert into public\.multiplayer_room_settlements/.test(query.text))!.params[2]).toBe(hash)
    // Another hash on the row: counted, logged by name, and still answered.
    const other = settlementDb({ existing: { payload_hash: 'f'.repeat(64), result_count: 3 } })
    const mismatch = await run(resultsEnvelope(), other)
    expect(mismatch.answer).toMatchObject({ status: 'answered', ok: true })
    expect(mismatch.logs).toEqual([{ ...base, outcome: 'writer-event', event: 'mp-settlement-hash-mismatch' }, { ...base, outcome: 'hash-mismatch', results: 3 }])
    expect(other.queries.some((query) => /hash_conflicts = hash_conflicts \+ 1/.test(query.text))).toBe(true)
  })

  it('never answers ok:false: a failed transaction of the results and failed standings are both retried, with no database text in the log', async () => {
    const results = await run(resultsEnvelope(), settlementDb({ fail: /insert into public\.multiplayer_results/ }))
    expect(results.answer).toEqual({ status: 'retry', error: 'db-error' })
    expect(results.logs).toEqual([{ ...base, outcome: 'retry', error: 'db-error', errorClass: 'PostgresError:40001' }])
    const standings = await run(resultsEnvelope(), settlementDb({ fail: /from public\.multiplayer_results r\s+left join[\s\S]*where r\.room_id = \$1::uuid order by r\.user_id/ }))
    expect(standings.answer).toEqual({ status: 'retry', error: 'standings-pending' })
    expect(standings.logs).toEqual([
      { ...base, outcome: 'writer-event', event: 'mp-settlement-standings-failed' },
      { ...base, outcome: 'retry', error: 'standings-pending', settlement: 'settled', results: 3 },
    ])
    for (const { logs } of [results, standings]) {
      const text = JSON.stringify(logs)
      for (const secret of [...USERS, ...SEATS, CODE, 'Nome', 'duplicate key']) expect(text).not.toContain(secret)
    }
  })

  it('what this part does not settle is retried before any database work', async () => {
    for (const [effect, error] of [[{ competition: 'weekend' }, 'room-kind-unsupported'], [{ liveState: { ...liveState(), tournamentComplete: false } }, 'bad-envelope']] as const) {
      const db = settlementDb()
      const { answer, logs } = await run(resultsEnvelope(effect), db)
      expect(answer).toEqual({ status: 'retry', error })
      expect(logs).toEqual([{ ...base, attempt: null, outcome: 'retry', error }])
      expect([db.queries, db.began()]).toEqual([[], 0])
    }
  })
})

describe('round_played in the sink', () => {
  const base = { evt: 'mp-room-effect', effectId: `${ROOM}:31`, kind: 'round_played', seq: 31, attempt: 3 }

  it('files the fixtures between two humans in one statement, with clean names and the public keys', async () => {
    const db = settlementDb()
    db.sql.unsafe = (async (text: string, params: unknown[] = []) => { db.queries.push({ text, params }); return [{ written: 1 }] }) as SqlClient['unsafe']
    const named = players().map((player, index) => (index === 1 ? { ...player, displayName: '  ' } : player))
    const { answer, logs } = await run(roundEnvelope({ players: named }), db)
    expect(answer).toEqual({ status: 'answered', ok: true })
    expect(logs).toEqual([{ ...base, outcome: 'applied', fixtures: 1, written: 1 }])
    expect(db.queries).toHaveLength(1)
    expect(db.began()).toBe(0)
    expect(db.queries[0].params.slice(1)).toEqual([ROOM, 'brasileirao', '2'])
    // Seat 2 (home, 0) x seat 1 (away, 3): the accounts in id order; the CPU's fixture is left out.
    expect(JSON.parse(db.queries[0].params[0] as string)).toEqual([{
      fixture_id: 'm1', user_a_id: USERS[0], user_b_id: USERS[1], user_a_key: await roomUserKey(USERS[0]), user_b_key: await roomUserKey(USERS[1]),
      user_a_display_name: 'Nome 1', user_b_display_name: 'Jogador', user_a_is_member: true, user_b_is_member: false,
      user_a_goals: 3, user_b_goals: 0, winner_user_id: USERS[0], played_at: new Date(T + 120_000).toISOString(),
    }])
  })

  it('nothing to file is answered without a statement; a database error is retried', async () => {
    const alone = settlementDb()
    expect(await run(roundEnvelope({ players: [players()[0]] }), alone)).toEqual({ answer: { status: 'answered', ok: true }, logs: [{ ...base, outcome: 'unchanged', fixtures: 0, written: 0 }] })
    expect(alone.queries).toEqual([])
    const failed = await run(roundEnvelope(), settlementDb({ fail: /multiplayer_head_to_head_matches/ }))
    expect(failed.answer).toEqual({ status: 'retry', error: 'db-error' })
    expect(failed.logs).toEqual([{ ...base, outcome: 'retry', error: 'db-error', errorClass: 'PostgresError:40001' }])
  })
})
