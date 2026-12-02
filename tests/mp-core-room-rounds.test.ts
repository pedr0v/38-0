// The pure room reducer (supabase/functions/_shared/mpCore/room.ts), Phase 3 (2/7), second part:
// the draft (draft_ops, confirm_draft, the draft timeout) and the live rounds (kickoff, broadcast
// clock, ready, finish, results). Each rule is compared with the legacy code it ports; the timing
// and the ready set are checked against the legacy functions themselves.
import { appendFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../src/engine/rng'
import { MP_CHAT_BAN_HOURS_MAX } from '../supabase/functions/_shared/mpCore/protocol.ts'
import { DRAFT_TRACE_OPS_MAX } from '../src/multiplayerDraft'
// The round builder the server bundles (buildAuthoritativeMultiplayerLiveRound, engineBundle.entry.ts:86-92).
import { buildMultiplayerLiveRound } from '../src/multiplayerLive'
import {
  MP_DRAFT_OP_INDEX_MAX,
  MP_DRAFT_OPS_MAX,
  encodeServerMessage,
  type MpDraftOp,
  type MpServerMessage,
} from '../supabase/functions/_shared/mpCore/protocol.ts'
import {
  ROOM_AUTO_START_RETRY_MS,
  ROOM_CHAT_BUFFER_MAX,
  ROOM_CHAT_RATE_WINDOW_MS,
  ROOM_CHAT_UNBANS_MAX,
  ROOM_GIFT_SYNC_MIN_MS,
  ROOM_GIFTS_MAX,
  ROOM_NAME_RESETS_MAX,
  ROOM_CMD_IDS_MAX,
  ROOM_DRAFT_SWEEP_MS,
  ROOM_DRAFT_TIMEOUT_MS,
  ROOM_EFFECT_TIMEOUT_MS,
  ROOM_EVENT_LOG_BYTES_MAX,
  ROOM_EVENT_LOG_MAX,
  ROOM_LIVE_HOLD_MAX_MS,
  ROOM_LIVE_TICK_MS,
  ROOM_PENALTY_KICK_MINUTES,
  ROOM_PENDING_ROOM_MAX,
  ROOM_REPORTS_MAX,
  ROOM_ROUND_READY_TIMEOUT_MS,
  ROOM_ROUND_START_TIMEOUT_MS,
  ROOM_STALE_MS,
  ROOM_STATE_BYTES_BUDGET,
  createRoom,
  reduceRoom,
  roomBroadcastMs,
  roomDeadline,
  roomEventsSince,
  roomGameDeadline,
  roomSnapshot,
  type RoomActor,
  type RoomAutoDraft,
  type RoomCmdRecord,
  type RoomAutoDraftInput,
  type RoomAutoDraftResult,
  type RoomEffect,
  type RoomInput,
  type RoomLiveRoundInput,
  type RoomOutput,
  type RoomState,
} from '../supabase/functions/_shared/mpCore/room.ts'
import { activeLiveHumans, liveBroadcastExpired, liveReadyExpired } from '../supabase/functions/_shared/multiplayerRoomSession'
import { MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS } from '../supabase/functions/_shared/multiplayerDraftDeadline.ts'
import { buildRoomLiveRound, type LiveRoundEngine } from '../supabase/functions/_shared/multiplayerLiveRound.ts'
import { roomEngine } from '../workers/mp-rooms/src/roomDeps.ts'
import { CONFIRM, ROOM_ID, T0, U, ack, confirmAll, harness, lobbyOfThree, Room, xi, type Who } from './mpRoomHarness'

const rootDir = resolve(import.meta.dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')
const legacy = read('supabase/functions/multiplayer-room/index.ts')
const session = read('supabase/functions/_shared/multiplayerRoomSession.ts')
const liveRoundShell = read('supabase/functions/_shared/multiplayerLiveRound.ts')

const HUMANS: Who[] = ['creator', 'ana', 'bia']
// When the seats that did not confirm are swept: the draft deadline the players see plus the grace
// for the app's own confirmation at zero (_shared/multiplayerDraftDeadline.ts), counted here from
// its two parts and not from the reducer's constant.
const SWEEP_MS = ROOM_DRAFT_TIMEOUT_MS + MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS
// The fake round of the harness: 90 minutes at the fast tick, plus holdMs 1300.
const FAKE_BROADCAST_MS = 90 * ROOM_LIVE_TICK_MS.fast + 1300

function seatId(room: Room, who: Who): string {
  const seat = room.seat(who)
  if (!seat) throw new Error(`no seat for ${who}`)
  return seat.id
}

function effectsOf<K extends RoomEffect['kind']>(room: Room, kind: K): Extract<RoomEffect, { kind: K }>[] {
  return room.allEffects().filter((effect): effect is Extract<RoomEffect, { kind: K }> => effect.kind === kind)
}

// Three humans confirmed: the room waits in `ready` for round 1.
function readyRoom(): Room {
  const room = lobbyOfThree()
  confirmAll(room, HUMANS)
  expect(room.state.status).toBe('ready')
  return room
}

// Round 1 on the air, kicked off by the round start timer.
function liveRoom(rounds = 2): Room {
  const room = readyRoom()
  room.h.rounds = rounds
  room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
  expect(room.state.status).toBe('live')
  return room
}

describe('mp room reducer (draft, rounds): constants mirror the legacy code', () => {
  it('keeps the legacy draft, round and broadcast values', () => {
    expect(legacy).toContain('const DEFAULT_DRAFT_TIMEOUT_MS = 3 * 60 * 1000')
    expect(ROOM_DRAFT_TIMEOUT_MS).toBe(180_000)
    // The sweep of the draft waits the same grace as the legacy code (draftExpired, index.ts).
    expect(legacy).toContain('multiplayerDraftSweepAfterMs(liveDraftAwareDraftTimeoutMs(room, draftTimeoutMs()), isLiveDraftRoom(room))')
    expect(session).toContain('multiplayerDraftSweepAfterMs(draftTimeoutMs, isLiveDraftRoom(snapshot.room))')
    expect(ROOM_DRAFT_SWEEP_MS).toBe(SWEEP_MS)
    expect(ROOM_DRAFT_SWEEP_MS).toBe(190_000)
    expect(legacy).toContain('const DEFAULT_ROUND_START_TIMEOUT_MS = 20 * 1000')
    expect(ROOM_ROUND_START_TIMEOUT_MS).toBe(20_000)
    expect(legacy).toContain('const DEFAULT_ROUND_READY_TIMEOUT_MS = 20 * 1000')
    expect(ROOM_ROUND_READY_TIMEOUT_MS).toBe(20_000)
    expect(legacy).toContain('const DEFAULT_LIVE_TICK_MS = { normal: 240, fast: 60 } as const')
    expect(ROOM_LIVE_TICK_MS).toEqual({ normal: 240, fast: 60 })
    expect(liveRoundShell).toContain('const PENALTY_KICK_BROADCAST_MINUTES = 4')
    expect(ROOM_PENALTY_KICK_MINUTES).toBe(4)
    expect(session).toContain('boundedInteger(timingState.holdMs, 120_000)')
    expect(ROOM_LIVE_HOLD_MAX_MS).toBe(120_000)
    expect(MP_DRAFT_OPS_MAX).toBe(DRAFT_TRACE_OPS_MAX)
  })

  it('times a broadcast as liveBroadcastExpired and liveReadyExpired do', () => {
    const random = mulberry32(20261126)
    const pick = <T,>(values: T[]): T => values[Math.floor(random() * values.length)]
    for (let run = 0; run < 300; run += 1) {
      const fixtures = Array.from({ length: 1 + Math.floor(random() * 4) }, () => {
        const fixture: Record<string, unknown> = {}
        const duration = pick<unknown>([undefined, 90, 120, 180, 89.5, '120'])
        if (duration !== undefined) fixture.duration = duration
        const broadcast = pick<unknown>([undefined, 90, 130, 240, 300, 100.2])
        if (broadcast !== undefined) fixture.broadcastDuration = broadcast
        const kicks = pick([0, 0, 5, 10, 30])
        if (kicks) fixture.shootout = Array.from({ length: kicks }, () => ({ team: 'home', taker: 'x', scored: true }))
        return fixture
      })
      const liveState: Record<string, unknown> = { fixtures }
      const duration = pick<unknown>([undefined, 60, 90, 150, 400])
      if (duration !== undefined) liveState.duration = duration
      const hold = pick<unknown>([undefined, 0, 1300, -5, 500_000, 2.5])
      if (hold !== undefined) liveState.holdMs = hold
      const speed = pick(['fast', 'normal'] as const)
      const ms = roomBroadcastMs(liveState, speed)
      const created = Date.UTC(2026, 10, 26)
      const legacyRoom = { live_state: { ...liveState, speed, createdAt: new Date(created).toISOString() } }
      const label = JSON.stringify(legacyRoom)
      expect(liveBroadcastExpired(legacyRoom, { now: created + ms - 1 }), label).toBe(false)
      expect(liveBroadcastExpired(legacyRoom, { now: created + ms }), label).toBe(true)
      expect(liveReadyExpired(legacyRoom, { now: created + ms + ROOM_ROUND_READY_TIMEOUT_MS - 1 }), label).toBe(false)
      expect(liveReadyExpired(legacyRoom, { now: created + ms + ROOM_ROUND_READY_TIMEOUT_MS }), label).toBe(true)
    }
  })
})

describe('mp room reducer: draft_ops', () => {
  it('keeps a longer trace that starts with the stored one, counts the picks and shows the trace only to its seat', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    const out = room.cmd('ana', 'draft_ops', { fromIndex: 0, ops: [['p', 3, 0], ['r'], ['p', 1, 4]] })
    expect(ack(out)).toMatchObject({ ok: true, result: { opsCount: 3 } })
    expect(room.seat('ana')).toMatchObject({ draftStatus: 'drafting', picksCount: 2, draftOps: [['p', 3, 0], ['r'], ['p', 1, 4]] })
    // The event every socket gets has the pick count and no trace and no XI.
    expect(out.events).toEqual([expect.objectContaining({ event: 'player' })])
    const player = out.events[0].data.player as Record<string, unknown>
    expect(player).toMatchObject({ id: seatId(room, 'ana'), picks_count: 2, xi: null, average: null })
    expect(player).not.toHaveProperty('draft_ops')
    // A delta from the end, and a resend that overlaps what is stored.
    expect(ack(room.cmd('ana', 'draft_ops', { fromIndex: 3, ops: [['s', 0, 4]] })).result).toEqual({ opsCount: 4 })
    expect(ack(room.cmd('ana', 'draft_ops', { fromIndex: 2, ops: [['p', 1, 4], ['s', 0, 4], ['p', 7, 2]] })).result).toEqual({ opsCount: 5 })
    expect(room.seat('ana')!.picksCount).toBe(3)
    const own = roomSnapshot(room.state, seatId(room, 'ana'), room.now).players.find((row) => row.id === seatId(room, 'ana'))
    expect(own?.draft_ops).toEqual([['p', 3, 0], ['r'], ['p', 1, 4], ['s', 0, 4], ['p', 7, 2]])
    const seenByBia = roomSnapshot(room.state, seatId(room, 'bia'), room.now).players.find((row) => row.id === seatId(room, 'ana'))
    expect(seenByBia).not.toHaveProperty('draft_ops')
    expect(seenByBia).toMatchObject({ xi: null, average: null })
  })

  it('ignores a gap, a rewrite and a shorter trace, and answers how long the stored one is', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('ana', 'draft_ops', { fromIndex: 0, ops: [['p', 3, 0], ['p', 1, 4]] })
    const stored = structuredClone(room.seat('ana')!.draftOps)
    for (const args of [
      { fromIndex: 3, ops: [['r']] },
      { fromIndex: 1, ops: [['p', 9, 9], ['r']] },
      { fromIndex: 0, ops: [['p', 3, 0]] },
      { fromIndex: 0, ops: [['p', 3, 0], ['p', 1, 4]] },
    ] as { fromIndex: number; ops: MpDraftOp[] }[]) {
      const out = room.cmd('ana', 'draft_ops', args)
      expect(ack(out)).toMatchObject({ ok: true, result: { opsCount: 2 } })
      expect(out.events).toEqual([])
    }
    expect(room.seat('ana')!.draftOps).toEqual(stored)
    // The trace never passes the cap.
    const full = Array.from({ length: MP_DRAFT_OPS_MAX - 2 }, () => ['r'] as MpDraftOp)
    expect(ack(room.cmd('ana', 'draft_ops', { fromIndex: 2, ops: full })).result).toEqual({ opsCount: MP_DRAFT_OPS_MAX })
    expect(ack(room.cmd('ana', 'draft_ops', { fromIndex: MP_DRAFT_OPS_MAX, ops: [['r']] })).result).toEqual({ opsCount: MP_DRAFT_OPS_MAX })
  })

  it('refuses outside the draft and changes nothing after the confirm', () => {
    const room = lobbyOfThree()
    expect(ack(room.cmd('ana', 'draft_ops', { fromIndex: 0, ops: [['r']] }))).toMatchObject({ ok: false, error: 'room-not-drafting' })
    room.cmd('creator', 'start_draft', {})
    expect(ack(room.cmd(null, 'draft_ops', { fromIndex: 0, ops: [['r']] }))).toMatchObject({ ok: false, error: 'player-not-found' })
    room.cmd('ana', 'confirm_draft', CONFIRM)
    expect(ack(room.cmd('ana', 'draft_ops', { fromIndex: 0, ops: [['r']] }))).toMatchObject({ ok: true, result: { opsCount: 0 } })
    expect(room.seat('ana')!.draftOps).toEqual([])
  })
})

describe('mp room reducer: confirm_draft', () => {
  it('replays the confirm\'s trace over the stored one and keeps the XI the server computed', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('creator', 'draft_ops', { fromIndex: 0, ops: [['p', 2, 0]] })
    const confirm = { ops: [['p', 2, 0], ['r'], ['p', 1, 3]] as MpDraftOp[], xi: xi('Cliente') }
    const out = room.cmd('creator', 'confirm_draft', confirm)
    expect(ack(out)).toMatchObject({ ok: true, result: {} })
    expect(room.h.verifyCalls).toEqual([{
      room: { seed: 12345, competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', engineVersion: 8, stars: false, replayPoolHash: 'pool-hash-1' },
      seat: { seatId: seatId(room, 'creator'), slot: 1, formationId: '4-3-3' },
      // The whole trace and the XI of the confirm, and the trace draft_ops stored.
      trace: [['p', 2, 0], ['r'], ['p', 1, 3]],
      xi: xi('Cliente'),
      storedOps: [['p', 2, 0]],
      // is_member frozen on the seat: the creator of the harness is a member.
      paidEntitled: true,
    }])
    // The verifier's XI, not the confirm's.
    expect(room.seat('creator')!.xi).toEqual(xi('V1'))
    expect(room.seat('creator')).toMatchObject({ draftStatus: 'confirmed', picksCount: 11, xi: xi('V1'), average: 75, confirmedAt: room.now })
    // Still drafting: the others do not see the XI.
    expect((out.events[0].data.player as Record<string, unknown>).xi).toBeNull()
    // A second confirm answers ok and replays nothing.
    expect(ack(room.cmd('creator', 'confirm_draft', CONFIRM)).ok).toBe(true)
    expect(room.h.verifyCalls).toHaveLength(1)
  })

  it('keeps the membership the seat started the draft with when the app joins again', () => {
    const room = lobbyOfThree()
    // In the lobby a join again still follows the ticket: ana became a member before the start.
    room.cmd('ana', 'join_seat', {}, { actor: { isMember: true } })
    expect(room.seat('ana')).toMatchObject({ isMember: true })
    room.cmd('creator', 'start_draft', {})
    // During the draft the creator's membership ends and bia buys one; both reload the app.
    const out = room.cmd('creator', 'join_seat', {}, { actor: { isMember: false, displayName: 'Criador' } })
    expect(ack(out)).toMatchObject({ ok: true, result: { playerId: seatId(room, 'creator') } })
    room.cmd('bia', 'join_seat', {}, { actor: { isMember: true } })
    // The rest of the identity still follows the ticket.
    expect(room.seat('creator')).toMatchObject({ isMember: true, displayName: 'Criador' })
    expect(room.seat('bia')).toMatchObject({ isMember: false })
    expect((roomSnapshot(room.state, null, room.now).players as Record<string, unknown>[]).map((player) => player.is_member)).toEqual([true, true, false, false])
    // An honest trace of the creator spends the member's extra re-roll: the replay gets the
    // budget of the seat, so the confirm is not refused as `reroll-budget`.
    room.h.verifyResult = (input) => (input.paidEntitled === (input.seat.slot !== 3)
      ? { verdict: 'match', xi: xi(`V${input.seat.slot}`) }
      : { verdict: 'mismatch', reason: 'reroll-budget' })
    for (const who of HUMANS) expect(ack(room.cmd(who, 'confirm_draft', CONFIRM, { actor: { isMember: who === 'bia' } }))).toMatchObject({ ok: true })
    expect(room.h.verifyCalls.map((call) => call.paidEntitled)).toEqual([true, true, false])
    // After the draft too: the results carry the same membership.
    expect(room.state.status).toBe('ready')
    room.cmd('creator', 'join_seat', {}, { actor: { isMember: false } })
    expect(room.seat('creator')).toMatchObject({ isMember: true })
  })

  it('refuses only a mismatch, with its reason and a log line, and leaves the seat as it was', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    // A stored trace, so the refusal has a prefix to keep.
    room.cmd('ana', 'draft_ops', { fromIndex: 0, ops: [['p', 3, 0], ['r'], ['p', 1, 4]] })
    const before = structuredClone(room.seat('ana'))
    expect(before).toMatchObject({ draftStatus: 'drafting', picksCount: 2, draftOps: [['p', 3, 0], ['r'], ['p', 1, 4]], xi: xi('S2'), confirmedAt: null })
    room.h.verifyResult = () => ({ verdict: 'mismatch', reason: 'multiplayer:illegal-pick' })
    const out = room.cmd('ana', 'confirm_draft', CONFIRM)
    expect(ack(out)).toMatchObject({ ok: false, error: 'invalid-confirm-xi', result: { reason: 'multiplayer:illegal-pick' } })
    expect(out.logs).toEqual([{ level: 'warn', message: 'confirm-draft-mismatch', data: { roomId: ROOM_ID, seatId: seatId(room, 'ana'), reason: 'multiplayer:illegal-pick' } }])
    // Status, XI, average, pick count, confirmedAt and the stored trace (draftOps) are the same.
    expect(room.seat('ana')).toEqual(before)
    expect(out.events).toEqual([])
    // The seat drafts on from its own prefix: the next delta is taken from where the trace stopped.
    expect(ack(room.cmd('ana', 'draft_ops', { fromIndex: 3, ops: [['p', 7, 2]] })).result).toEqual({ opsCount: 4 })
  })

  it('confirms with the XI of the confirm when the replay cannot decide and the shell cleaned it (fail-open)', () => {
    // No pool, or a fault inside the replay (the bundle answers `exception:<message>`).
    for (const reason of ['pool-unavailable', 'exception:Draft pool exhausted before the formation was complete']) {
      const room = lobbyOfThree()
      room.cmd('creator', 'start_draft', {})
      room.h.verifyResult = () => ({ verdict: 'indeterminate', reason, xi: xi('Limpo') })
      const out = room.cmd('ana', 'confirm_draft', CONFIRM)
      expect(ack(out).ok).toBe(true)
      expect(room.seat('ana')).toMatchObject({ draftStatus: 'confirmed', xi: xi('Limpo'), average: 75, draftOps: [] })
      expect(out.logs).toEqual([{ level: 'warn', message: 'confirm-draft-indeterminate-fail-open', data: { roomId: ROOM_ID, seatId: seatId(room, 'ana'), competition: 'brasileirao', engineVersion: 8, reason } }])
    }
  })

  it('confirms with the fallback XI of the start when the replay cannot decide and the confirm has no XI to keep (fail-open)', () => {
    for (const verdict of [
      () => ({ verdict: 'indeterminate' as const, reason: 'replay-pool-changed:xi:3' }),
      () => ({ verdict: 'indeterminate' as const, reason: 'pool-unavailable', xi: null }),
      () => ({ verdict: 'indeterminate' as const, reason: 'pool-unavailable', xi: [{ pos: 'MEI', name: 'x', overall: 70 }] }),
      () => { throw new Error('pool exploded') },
      () => ({ verdict: 'match' as const, xi: [{ pos: 'MEI', name: 'x', overall: 70 }] }),
    ]) {
      const room = lobbyOfThree()
      room.cmd('creator', 'start_draft', {})
      room.h.verifyResult = verdict
      const out = room.cmd('ana', 'confirm_draft', CONFIRM)
      expect(ack(out).ok).toBe(true)
      expect(room.seat('ana')).toMatchObject({ draftStatus: 'confirmed', xi: xi('S2'), average: 75 })
      expect(out.logs).toEqual([expect.objectContaining({ level: 'warn', message: 'confirm-draft-indeterminate-fail-open' })])
    }
  })

  it('goes to ready when the last human confirms, and every XI becomes public', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.at(1000).cmd('creator', 'confirm_draft', CONFIRM)
    room.cmd('ana', 'confirm_draft', CONFIRM)
    expect(room.state.status).toBe('drafting')
    const out = room.at(2000).cmd('bia', 'confirm_draft', CONFIRM)
    expect(room.state).toMatchObject({ status: 'ready', currentRound: 0, roundReadyAt: T0 + 2000 })
    const players = out.events.filter((event) => event.event === 'player').map((event) => event.data.player as Record<string, unknown>)
    // The three humans and the CPU, now with their XIs.
    expect(players.map((player) => player.slot_number)).toEqual([1, 2, 3, 4])
    expect(players.every((player) => Array.isArray(player.xi) && player.average === 75)).toBe(true)
    expect(out.events.find((event) => event.event === 'room')?.data.room).toMatchObject({ status: 'ready', current_round: 0 })
    expect(roomDeadline(room.state, room.now)).toBe(T0 + 2000 + ROOM_ROUND_START_TIMEOUT_MS)
  })

  it('answers draft-abandoned once the draft time and its grace are over, even before the alarm ran', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('creator', 'confirm_draft', CONFIRM)
    room.at(SWEEP_MS).cmd('ana', 'confirm_draft', CONFIRM)
    expect(ack(room.outputs.at(-1)!)).toMatchObject({ ok: false, error: 'draft-abandoned' })
  })

  // The app completes an unfinished draft when its clock reaches zero and confirms it, so that
  // confirm leaves at or after the deadline. It must find the seat.
  it('keeps the seat of a human whose trace and confirm arrive inside the grace after the deadline', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('creator', 'confirm_draft', CONFIRM)
    const anaSeat = seatId(room, 'ana')
    // Nothing happens at the deadline the players see: the alarm is at the end of the grace.
    expect(roomDeadline(room.state, room.now)).toBe(T0 + SWEEP_MS)
    expect(roomGameDeadline(room.state, room.now)).toBe(T0 + SWEEP_MS)
    room.at(ROOM_DRAFT_TIMEOUT_MS).alarm()
    expect(room.state.status).toBe('drafting')
    expect(room.seat('ana')).toMatchObject({ draftStatus: 'drafting', slot: 2 })
    expect(roomDeadline(room.state, room.now)).toBe(T0 + SWEEP_MS)
    // Another seat's command inside the grace does not sweep either.
    expect(ack(room.at(ROOM_DRAFT_TIMEOUT_MS + 500).cmd('creator', 'chat_send', { clientMessageId: 'msg-grace-01', body: 'oi' }))).toMatchObject({ ok: true })
    expect(room.seat('ana')).toMatchObject({ draftStatus: 'drafting', slot: 2 })
    // Ana's app: the trace, then the confirmation, about a second after zero.
    expect(ack(room.at(ROOM_DRAFT_TIMEOUT_MS + 1000).cmd('ana', 'draft_ops', { fromIndex: 0, ops: [['p', 1, 1]] }))).toMatchObject({ ok: true })
    expect(ack(room.at(ROOM_DRAFT_TIMEOUT_MS + 1200).cmd('ana', 'confirm_draft', CONFIRM))).toMatchObject({ ok: true })
    expect(room.seat('ana')).toMatchObject({ id: anaSeat, draftStatus: 'confirmed', slot: 2, isCpu: false, userId: U.ana })
    // Bia's, on a slow network: the last millisecond of the grace.
    expect(ack(room.at(SWEEP_MS - 1).cmd('bia', 'confirm_draft', CONFIRM))).toMatchObject({ ok: true })
    expect(room.seat('bia')).toMatchObject({ draftStatus: 'confirmed', slot: 3, isCpu: false, userId: U.bia })
    // Everyone confirmed: the room is ready with its three humans, nobody released.
    expect(room.state.status).toBe('ready')
    expect(room.state.seats.filter((seat) => !seat.isCpu && seat.draftStatus === 'confirmed')).toHaveLength(3)
    expect(room.state.seats.some((seat) => seat.draftStatus === 'left')).toBe(false)
    expect(room.allEffects().some((effect) => effect.kind === 'seat_released')).toBe(false)
  })
})

describe('mp room reducer: the draft timeout', () => {
  it('sends the seats that did not confirm out and gives their slots to CPUs', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('creator', 'confirm_draft', CONFIRM)
    room.cmd('ana', 'draft_ops', { fromIndex: 0, ops: [['p', 1, 1]] })
    const anaSeat = seatId(room, 'ana')
    const biaSeat = seatId(room, 'bia')
    expect(roomDeadline(room.state, room.now)).toBe(T0 + SWEEP_MS)
    room.at(SWEEP_MS - 1).alarm()
    expect(room.state.status).toBe('drafting')
    const out = room.at(SWEEP_MS).alarm()
    expect(room.state).toMatchObject({ status: 'ready', roundReadyAt: T0 + SWEEP_MS })
    // The rows move past the capacity (finalize_expired_multiplayer_draft, 0057).
    // They stay as identity rows, without the fallback XI and the trace (2.5 KB a row with a full
    // trace, 0.5 KB without: 47 swept rows stay in the state until the room ends).
    expect(room.state.seats.find((seat) => seat.id === anaSeat)).toMatchObject({ draftStatus: 'left', slot: 6, lastSeenAt: room.now, userId: U.ana, xi: null, average: null, draftOps: [] })
    expect(room.state.seats.find((seat) => seat.id === biaSeat)).toMatchObject({ draftStatus: 'left', slot: 7, userId: U.bia, xi: null, average: null, draftOps: [] })
    // The squads are drawn over the roster without them.
    expect(room.h.draftCalls.at(-1)!.humans).toEqual([{ seatId: seatId(room, 'creator'), slot: 1, displayName: 'Creator', formationId: '4-3-3' }])
    const cpus = room.state.seats.filter((seat) => seat.isCpu).sort((a, b) => a.slot - b.slot)
    expect(cpus.map((seat) => seat.slot)).toEqual([2, 3, 4])
    expect(cpus[0]).toMatchObject({ draftStatus: 'confirmed', xi: xi('S2'), displayName: 'CPU 02' })
    expect(out.effects).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'seat_released', userId: U.ana, seatId: anaSeat }),
      expect.objectContaining({ kind: 'seat_released', userId: U.bia, seatId: biaSeat }),
      expect.objectContaining({ kind: 'room_status', status: 'ready', humanCount: 1 }),
    ]))
    // The room event lists the seat rows, the moved ones included.
    expect(out.events.find((event) => event.event === 'room')?.data.playerIds).toHaveLength(6)
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-swept-01', body: 'oi' }))).toMatchObject({ ok: false, error: 'draft-abandoned' })
    expect(ack(room.cmd('bia', 'ready', { round: 1 }))).toMatchObject({ ok: false, error: 'draft-abandoned' })
  })

  it('waits in the draft without a pool and tries again, with a log line', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('creator', 'confirm_draft', CONFIRM)
    room.h.draftResult = () => ({ ok: false, error: 'draft-verifier-unavailable' })
    const out = room.at(SWEEP_MS).alarm()
    expect(room.state.status).toBe('drafting')
    expect(room.seat('ana')!.draftStatus).toBe('drafting')
    expect(out.logs).toEqual([{ level: 'error', message: 'draft-timeout-failed', data: { roomId: ROOM_ID, error: 'draft-verifier-unavailable' } }])
    expect(roomDeadline(room.state, room.now)).toBe(T0 + SWEEP_MS + ROOM_AUTO_START_RETRY_MS)
    room.h.draftResult = null
    room.at(SWEEP_MS + ROOM_AUTO_START_RETRY_MS).alarm()
    expect(room.state.status).toBe('ready')
  })

  it('refuses squads of another pool than the one the draft started on: nothing moves, the hash stays, and it tries again', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('creator', 'confirm_draft', CONFIRM)
    expect(room.state.replayPoolHash).toBe('pool-hash-1')
    const draftsOn = (poolHash: string | null | undefined) => (input: RoomAutoDraftInput): RoomAutoDraftResult => {
      const bySlot: Record<number, RoomAutoDraft> = {}
      for (let slot = 1; slot <= input.room.capacity; slot += 1) bySlot[slot] = { xi: xi(`B${slot}`), average: 70, displayName: `Other ${slot}`, displayNames: null }
      return poolHash === undefined ? { ok: true, bySlot } : { ok: true, bySlot, poolHash }
    }
    // A pool of another hash, and squads that say no pool: each is refused like no pool at all.
    let at = SWEEP_MS
    for (const other of ['pool-hash-2', null, undefined]) {
      room.h.draftResult = draftsOn(other)
      const before = structuredClone(room.state)
      const out = room.at(at).alarm()
      expect({ ...room.state, autoStartRetryAt: null }).toEqual({ ...before, autoStartRetryAt: null })
      expect(room.state).toMatchObject({ status: 'drafting', replayPoolHash: 'pool-hash-1', autoStartRetryAt: room.now + ROOM_AUTO_START_RETRY_MS })
      expect(room.seat('ana')).toMatchObject({ draftStatus: 'drafting', slot: 2 })
      expect(room.state.seats.some((seat) => seat.isCpu && seat.slot <= 3)).toBe(false)
      expect(out.effects).toEqual([])
      expect(out.logs).toEqual([{ level: 'error', message: 'draft-timeout-failed', data: { roomId: ROOM_ID, error: 'replay-pool-mismatch' } }])
      expect(roomDeadline(room.state, room.now)).toBe(room.now + ROOM_AUTO_START_RETRY_MS)
      at += ROOM_AUTO_START_RETRY_MS
    }
    // The pool it started on, at the next try: the sweep goes on as ever, on the same hash.
    room.h.draftResult = null
    const out = room.at(at).alarm()
    expect(room.state).toMatchObject({ status: 'ready', replayPoolHash: 'pool-hash-1', autoStartRetryAt: null })
    expect(room.state.seats.filter((seat) => seat.isCpu).sort((a, b) => a.slot - b.slot).map((seat) => [seat.slot, seat.xi])).toEqual([[2, xi('S2')], [3, xi('S3')], [4, xi('S4')]])
    expect(out.effects).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'seat_released', userId: U.ana })]))
  })

  it('a room whose draft has no pool hash sweeps on the pool it is given', () => {
    const room = lobbyOfThree()
    room.h.draftResult = (input) => {
      const bySlot: Record<number, RoomAutoDraft> = {}
      for (let slot = 1; slot <= input.room.capacity; slot += 1) bySlot[slot] = { xi: xi(`S${slot}`), average: 75, displayName: `CPU ${slot}`, displayNames: null }
      return { ok: true, bySlot }
    }
    room.cmd('creator', 'start_draft', {})
    room.cmd('creator', 'confirm_draft', CONFIRM)
    expect(room.state.replayPoolHash).toBeNull()
    room.h.draftResult = null
    room.at(SWEEP_MS).alarm()
    expect(room.state).toMatchObject({ status: 'ready', replayPoolHash: null })
  })

  it('ends the room when nobody confirmed', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.at(SWEEP_MS).alarm()
    expect(room.state).toMatchObject({ status: 'finished', finishReason: 'abandoned' })
    expect(room.h.draftCalls).toHaveLength(1)
  })

  it('turns a seat that gives up during the draft into a CPU with its fallback XI', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('creator', 'confirm_draft', CONFIRM)
    room.cmd('ana', 'confirm_draft', CONFIRM)
    const biaSeat = seatId(room, 'bia')
    room.cmd('bia', 'leave', {})
    expect(room.state.seats.find((seat) => seat.id === biaSeat)).toMatchObject({ isCpu: true, userId: null, draftStatus: 'confirmed', xi: xi('S3'), average: 75 })
    expect(room.state.status).toBe('ready')
  })
})

describe('mp room reducer: kickoff', () => {
  it('kicks round 1 off when the round start timer ends, on the room clock', () => {
    const room = readyRoom()
    room.at(ROOM_ROUND_START_TIMEOUT_MS - 1).alarm()
    expect(room.state.status).toBe('ready')
    const out = room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
    expect(room.state).toMatchObject({ status: 'live', currentRound: 1, roundReadyAt: null })
    const input = room.h.liveCalls[0]
    expect(input.room).toMatchObject({ id: ROOM_ID, seed: 12345, capacity: 4, competition: 'brasileirao', engineVersion: 8, currentRound: 0, liveState: null })
    expect(input.speed).toBe('fast')
    expect(input.players.map((player) => [player.slot, player.draftStatus, player.isCpu, player.xi?.length])).toEqual([
      [1, 'confirmed', false, 11], [2, 'confirmed', false, 11], [3, 'confirmed', false, 11], [4, 'confirmed', true, 11],
    ])
    const live = room.state.live!
    expect(live).toMatchObject({ round: 1, startedAt: room.now, durationMs: FAKE_BROADCAST_MS, ready: [], played: false })
    // The builder's own clock and ready list give way to the room's.
    expect(live.state).toMatchObject({ createdAt: new Date(room.now).toISOString(), speed: 'fast', engineVersion: 8 })
    expect(live.state).not.toHaveProperty('readyPlayerIds')
    // The room event says live; the round event carries the live_state, once.
    expect(out.events.map((event) => event.event)).toEqual(['room', 'round'])
    expect(out.events[0].data.room).toMatchObject({ status: 'live', current_round: 1 })
    expect(out.events[0].data.room).not.toHaveProperty('live_state')
    expect(out.events[1].data).toEqual({ round: 1, liveState: { ...live.state, readyPlayerIds: [] } })
    expect(roomSnapshot(room.state, null, room.now).room.live_state).toEqual({ ...live.state, readyPlayerIds: [] })
    expect(roomDeadline(room.state, room.now)).toBe(room.now + FAKE_BROADCAST_MS)
  })

  it('lets the host start the next round at once, and the others only after the timer', () => {
    const room = readyRoom()
    expect(ack(room.at(1000).cmd('ana', 'ready', { round: 1 }))).toMatchObject({ ok: false, error: 'host-only' })
    expect(ack(room.cmd('creator', 'ready', { round: 2 })).ok).toBe(true)
    expect(room.state.status).toBe('ready')
    expect(ack(room.cmd('creator', 'ready', { round: 1 })).ok).toBe(true)
    expect(room.state).toMatchObject({ status: 'live', currentRound: 1 })
    expect(room.state.live!.startedAt).toBe(T0 + 1000)
  })

  it('uses the speed the host chose before the kickoff', () => {
    const room = readyRoom()
    room.cmd('creator', 'set_speed', { speed: 'normal' })
    room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
    expect(room.h.liveCalls[0].speed).toBe('normal')
    expect(room.state.live).toMatchObject({ durationMs: 90 * ROOM_LIVE_TICK_MS.normal + 1300 })
    expect(room.state.live!.state.speed).toBe('normal')
    // During the round the speed stays.
    room.cmd('creator', 'set_speed', { speed: 'fast' })
    expect(room.state.settings.roundSpeed).toBe('normal')
  })

  it('stays ready when the round cannot be built, tells the host why and tries again', () => {
    const room = readyRoom()
    room.h.liveResult = () => ({ ok: false, error: 'invalid-live-round' })
    const out = room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
    expect(room.state.status).toBe('ready')
    expect(out.logs).toEqual([{ level: 'error', message: 'live-round-failed', data: { roomId: ROOM_ID, round: 1, error: 'invalid-live-round' } }])
    expect(roomDeadline(room.state, room.now)).toBe(room.now + ROOM_AUTO_START_RETRY_MS)
    // Another input before the retry time does not build the round again.
    const calls = room.h.liveCalls.length
    room.at(ROOM_ROUND_START_TIMEOUT_MS + ROOM_AUTO_START_RETRY_MS - 1).cmd('ana', 'chat_send', { clientMessageId: 'msg-retry-01', body: 'e ai' })
    expect(room.h.liveCalls).toHaveLength(calls)
    for (const result of [
      () => ({ ok: true as const, liveState: { roundNumber: 2, fixtures: [{}] } }),
      () => ({ ok: true as const, liveState: { roundNumber: 1, fixtures: [] } }),
      () => ({ ok: false as const, error: 'Not An Ack Code' }),
      (): never => { throw new Error('engine bug') },
    ]) {
      room.h.liveResult = result
      expect(ack(room.cmd('creator', 'ready', { round: 1 })).ok).toBe(false)
      expect(room.state.status).toBe('ready')
    }
    room.h.liveResult = (input: RoomLiveRoundInput) => {
      room.h.liveResult = () => ({ ok: false, error: 'unused' })
      return { ok: true, liveState: { roundNumber: input.room.currentRound + 1, fixtures: [{ duration: 90 }] } }
    }
    // Each failed try moved the retry on.
    expect(roomDeadline(room.state, room.now)).toBe(room.now + ROOM_AUTO_START_RETRY_MS)
    room.at(room.now - T0 + ROOM_AUTO_START_RETRY_MS).alarm()
    expect(room.state.status).toBe('live')
  })
})

describe('mp room reducer: the broadcast and the ready set', () => {
  it('answers early during the broadcast and marks nothing', () => {
    const room = liveRoom()
    const out = room.at(ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS - 1).cmd('ana', 'ready', { round: 1 })
    expect(ack(out)).toMatchObject({ ok: true, result: { early: true } })
    expect(room.state.live!.ready).toEqual([])
    expect(out.effects).toEqual([])
  })

  it('writes the head-to-head of a round once, then moves on with a majority of the humans', () => {
    const room = liveRoom()
    const end = ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS
    const first = room.at(end).alarm()
    const played = effectsOf(room, 'round_played')
    expect(played).toHaveLength(1)
    expect(played[0]).toMatchObject({ kind: 'round_played', roomId: ROOM_ID, competition: 'brasileirao', engineVersion: 8, round: 1 })
    expect(played[0].players.map((player) => [player.slot, player.userId])).toEqual([[1, U.creator], [2, U.ana], [3, U.bia]])
    expect(played[0].liveState.roundNumber).toBe(1)
    expect(first.events).toEqual([])
    const out = room.cmd('ana', 'ready', { round: 1 })
    expect(ack(out).ok).toBe(true)
    expect(out.events).toEqual([expect.objectContaining({ event: 'ready', data: { round: 1, readyPlayerIds: [seatId(room, 'ana')] } })])
    expect(room.state.status).toBe('live')
    // A repeat, and a ready for another round, change nothing.
    expect(room.cmd('ana', 'ready', { round: 1 }).events).toEqual([])
    expect(room.cmd('bia', 'ready', { round: 3 }).events).toEqual([])
    const second = room.at(end + 500).cmd('bia', 'ready', { round: 1 })
    expect(room.state).toMatchObject({ status: 'ready', currentRound: 1, roundReadyAt: T0 + end + 500 })
    expect(second.events.map((event) => event.event)).toEqual(['room', 'ready'])
    expect(effectsOf(room, 'round_played')).toHaveLength(1)
    // The next round starts 20 s later, from the previous one: its empty ready set rides in the
    // round event, with no ready event of its own.
    const kicked = room.at(end + 500 + ROOM_ROUND_START_TIMEOUT_MS).alarm()
    expect(room.state).toMatchObject({ status: 'live', currentRound: 2 })
    expect(kicked.events.map((event) => event.event)).toEqual(['room', 'round'])
    expect(room.h.liveCalls[1].room).toMatchObject({ currentRound: 1, liveState: expect.objectContaining({ roundNumber: 1 }) })
    expect(room.state.live!.ready).toEqual([])
  })

  it('counts a stale or idle human as ready after the broadcast, and everyone after the ready window', () => {
    const room = liveRoom()
    const end = ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS
    room.at(end - 100).cmd('bia', 'presence', { idle: true })
    expect(roomDeadline(room.state, room.now)).toBe(T0 + end)
    room.at(end).alarm()
    expect(room.state.live!.ready).toEqual([seatId(room, 'bia')])
    expect(room.state.status).toBe('live')
    expect(roomDeadline(room.state, room.now)).toBe(T0 + end + ROOM_ROUND_READY_TIMEOUT_MS)
    room.at(end + ROOM_ROUND_READY_TIMEOUT_MS).alarm()
    expect(room.state.status).toBe('ready')
    expect(room.state.live!.ready).toEqual(HUMANS.map((who) => seatId(room, who)).sort())
  })

  it('does not wait for the humans out of the tournament', () => {
    const room = readyRoom()
    const anaSeat = seatId(room, 'ana')
    const biaSeat = seatId(room, 'bia')
    // Ana and Bia are out: only the creator holds the next round.
    room.h.liveResult = (input) => ({ ok: true, liveState: { roundNumber: input.room.currentRound + 1, fixtures: [{ duration: 90 }], eliminatedPlayerIds: [anaSeat, biaSeat] } })
    room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
    const end = ROOM_ROUND_START_TIMEOUT_MS + 90 * ROOM_LIVE_TICK_MS.fast
    room.at(end).alarm()
    expect(room.state.live!.ready).toEqual([anaSeat, biaSeat].sort())
    expect(room.state.status).toBe('live')
    room.cmd('creator', 'ready', { round: 1 })
    expect(room.state.status).toBe('ready')
  })

  it('picks the humans still in it as the legacy activeLiveHumans does', () => {
    const random = mulberry32(7)
    for (let run = 0; run < 200; run += 1) {
      const room = readyRoom()
      const ids = room.state.seats.map((seat) => seat.id)
      const some = () => ids.filter(() => random() < 0.4)
      const extra: Record<string, unknown> = {}
      if (random() < 0.5) extra.advancingPlayerIds = some()
      if (random() < 0.5) extra.eliminatedPlayerIds = some()
      if (random() < 0.3) {
        extra.tournamentComplete = true
        if (random() < 0.7) extra.championPlayerId = ids[Math.floor(random() * ids.length)]
      }
      room.h.liveResult = (input) => ({ ok: true, liveState: { roundNumber: input.room.currentRound + 1, fixtures: [{ duration: 90 }], ...extra } })
      room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
      const rows = room.state.seats.map((seat) => ({ id: seat.id, is_cpu: seat.isCpu, draft_status: seat.draftStatus }))
      const expected = activeLiveHumans(rows, room.state.live!.state).map((row) => row.id).sort()
      // After the broadcast, everyone not in that list is ready at once.
      room.at(ROOM_ROUND_START_TIMEOUT_MS + 90 * ROOM_LIVE_TICK_MS.fast).alarm()
      const humans = HUMANS.map((who) => seatId(room, who))
      const label = JSON.stringify(extra)
      if (room.state.status === 'live') {
        expect(room.state.live!.ready, label).toEqual(humans.filter((id) => !expected.includes(id)).sort())
      } else {
        // No human left to wait for, or a finished tournament with no human champion.
        expect(expected.length === 0, label).toBe(true)
      }
    }
  })

  it('lets a seat that gives up during the round become a CPU, and recounts the majority', () => {
    const room = liveRoom()
    const end = ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS
    room.at(end).cmd('ana', 'ready', { round: 1 })
    expect(room.state.status).toBe('live')
    // Bia leaves: two humans left, Ana ready is not yet half plus one of 2.
    room.cmd('bia', 'leave', {})
    expect(room.state.status).toBe('live')
    room.cmd('creator', 'ready', { round: 1 })
    expect(room.state.status).toBe('ready')
  })
})

describe('mp room reducer: the end of the room', () => {
  it('finishes at the first ready of the last round and sends the results', () => {
    const room = liveRoom(1)
    const hostSeat = room.state.hostSeatId
    const end = ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS
    room.at(end).alarm()
    expect(room.state.status).toBe('live')
    const out = room.cmd('bia', 'ready', { round: 1 })
    expect(room.state).toMatchObject({ status: 'finished', finishReason: 'complete', finishedAt: T0 + end, hostSeatId: hostSeat, currentRound: 1 })
    const results = effectsOf(room, 'room_results')
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      roomId: ROOM_ID,
      roomCode: 'ABC2345',
      competition: 'brasileirao',
      league: 'brasileirao',
      visibility: 'public',
      engineVersion: 8,
      createdAt: T0,
      startedAt: T0,
      finishedAt: T0 + end,
      settings: { stars: false, encyclopedia: false },
    })
    expect(results[0].players).toEqual(HUMANS.map((who, index) => ({ seatId: seatId(room, who), userId: U[who], displayName: who[0].toUpperCase() + who.slice(1), isMember: who === 'creator', average: 75, slot: index + 1 })))
    expect(results[0].liveState).toMatchObject({ roundNumber: 1, tournamentComplete: true, championPlayerId: seatId(room, 'creator') })
    expect(out.effects).toContainEqual(expect.objectContaining({ kind: 'room_status', status: 'finished', reason: 'complete', humanCount: 3 }))
    expect(out.events.at(-1)).toMatchObject({ event: 'finish', data: { reason: 'complete', round: 1, championPlayerId: seatId(room, 'creator') } })
    expect(roomDeadline(room.state, room.now)).toBeNull()
    // The chat stays open on the final screen.
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-final-01', body: 'gg' })).ok).toBe(true)
  })

  it('passes the points mp-api answered to every socket, only for human seats of the room', () => {
    const room = liveRoom(1)
    room.at(ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS).cmd('ana', 'ready', { round: 1 })
    const [results] = effectsOf(room, 'room_results')
    const cpuSeat = room.state.seats.find((seat) => seat.isCpu)!.id
    const out = room.input({
      type: 'effect_result',
      effectId: results.id,
      ok: true,
      result: { rankingPointsByPlayerId: { [seatId(room, 'creator')]: 30, [seatId(room, 'ana')]: 12, [cpuSeat]: 99, 'not-a-seat': 5, [seatId(room, 'bia')]: 'x' } },
    })
    const points = { [seatId(room, 'creator')]: 30, [seatId(room, 'ana')]: 12 }
    expect(out.events).toEqual([expect.objectContaining({ event: 'points', data: { round: 1, rankingPointsByPlayerId: points } })])
    expect(roomSnapshot(room.state, null, room.now).room.live_state).toMatchObject({ rankingPointsByPlayerId: points })
    // The same answer again sends nothing.
    expect(room.input({ type: 'effect_result', effectId: results.id, ok: true, result: { rankingPointsByPlayerId: points } }).events).toEqual([])
  })

  it('keeps a refused settlement as a log line, and the room finished', () => {
    const room = liveRoom(1)
    room.at(ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS).cmd('ana', 'ready', { round: 1 })
    const [results] = effectsOf(room, 'room_results')
    const out = room.input({ type: 'effect_result', effectId: results.id, ok: false, error: 'settle-failed' })
    expect(out.logs).toEqual([{ level: 'error', message: 'room-results-failed', data: { roomId: ROOM_ID, effectId: results.id, error: 'settle-failed' } }])
    expect(room.state).toMatchObject({ status: 'finished', results: { points: null } })
    const silent = room.input({ type: 'effect_result', effectId: results.id, ok: true, result: {} })
    expect(silent.logs).toEqual([expect.objectContaining({ message: 'room-results-without-points' })])
  })

  it('finishes at the end of the broadcast when no human won', () => {
    const room = readyRoom()
    room.h.liveResult = (input) => ({ ok: true, liveState: { roundNumber: input.room.currentRound + 1, fixtures: [{ duration: 90 }], tournamentComplete: true, championPlayerId: room.state.seats.find((seat) => seat.isCpu)!.id } })
    room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
    room.at(ROOM_ROUND_START_TIMEOUT_MS + 90 * ROOM_LIVE_TICK_MS.fast).alarm()
    expect(room.state).toMatchObject({ status: 'finished', finishReason: 'complete' })
    expect(room.allEvents().at(-1)).toMatchObject({ event: 'finish', data: { championPlayerId: room.state.seats.find((seat) => seat.isCpu)!.id } })
  })

  it('ends a room left with no fresh human during a round, with no results', () => {
    const room = liveRoom()
    for (const who of HUMANS) room.at(30_000).disconnect(who)
    room.at(30_000 + ROOM_STALE_MS).alarm()
    expect(room.state).toMatchObject({ status: 'finished', finishReason: 'abandoned', hostSeatId: null })
    expect(effectsOf(room, 'room_results')).toEqual([])
    expect(room.allEvents().at(-1)).toMatchObject({ event: 'finish', data: { reason: 'abandoned', championPlayerId: null } })
  })
})

describe('mp room reducer: a whole room on the wire', () => {
  function play(): Room {
    const room = liveRoom(2)
    let at = ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS
    room.at(at).cmd('ana', 'chat_send', { clientMessageId: 'msg-whole-01', body: 'boa' })
    room.cmd('ana', 'ready', { round: 1 })
    room.cmd('bia', 'ready', { round: 1 })
    at += 1000
    room.at(at).cmd('creator', 'ready', { round: 2 })
    at += FAKE_BROADCAST_MS
    room.at(at).cmd('ana', 'ready', { round: 2 })
    const [results] = effectsOf(room, 'room_results')
    room.input({ type: 'effect_result', effectId: results.id, ok: true, result: { rankingPointsByPlayerId: { [seatId(room, 'ana')]: 10 } } })
    return room
  }

  it('builds frames the protocol accepts, with no account id and no trace of another seat', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('ana', 'draft_ops', { fromIndex: 0, ops: [['p', 4, 2], ['s', 2, 3]] })
    for (const who of HUMANS) room.cmd(who, 'confirm_draft', CONFIRM)
    room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
    room.at(ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS).cmd('ana', 'ready', { round: 1 })
    const frames: string[] = []
    for (const event of room.allEvents()) {
      frames.push(encodeServerMessage({ type: 'event', seq: event.seq, event: event.event, data: event.data, serverTime: event.at } as MpServerMessage))
    }
    for (const out of room.outputs) {
      for (const entry of out.acks) {
        frames.push(encodeServerMessage({ type: 'ack', id: entry.id, ok: entry.ok, ...(entry.error ? { error: entry.error } : {}), ...(entry.result ? { result: entry.result } : {}), serverTime: room.now } as MpServerMessage))
      }
    }
    frames.push(encodeServerMessage({ type: 'welcome', v: 1, role: 'spectator', seq: room.state.seq, serverTime: room.now, capabilities: {}, snapshot: roomSnapshot(room.state, null, room.now) }))
    const all = frames.join('\n')
    for (const userId of Object.values(U)) expect(all).not.toContain(userId)
    expect(all).not.toContain('draft_ops')
    expect(all).not.toContain('socket-')
    expect(room.allEvents().map((event) => event.seq)).toEqual(room.allEvents().map((_, index) => index + 1))
  })

  it('plays a whole room the same way twice', () => {
    expect(JSON.stringify(play().outputs)).toBe(JSON.stringify(play().outputs))
    const room = play()
    expect(room.state).toMatchObject({ status: 'finished', finishReason: 'complete', currentRound: 2 })
    expect(room.allEvents().filter((event) => event.event === 'round').map((event) => event.data.round)).toEqual([1, 2])
    expect(room.allEvents().filter((event) => event.event === 'points')).toHaveLength(1)
  })
})

const POSITIONS = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'PE', 'CA']
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

// The lists of the state with a bound of their own (first part): the chat buffer, the event log,
// the command ids, the reports, the unbans and the name resets. What is left of the state is what
// the seats, the draft and the rounds put there: rows, XIs, traces, the live state, the results.
type RoomLists = Pick<RoomState, 'chat' | 'events' | 'eventBytes' | 'cmds' | 'reports' | 'chatUnbans' | 'nameResets' | 'gifts' | 'giftSync'>
const NO_LISTS: RoomLists = { chat: [], events: [], eventBytes: 0, cmds: [], reports: [], chatUnbans: [], nameResets: [], gifts: [], giftSync: null }

const WORLD_CUP = { competition: 'worldcup2026', league: 'wc2026', mode: 'worldcup', capacity: 48 }
const COPA_DO_BRASIL = { competition: 'copadobrasil', league: 'brasileirao', mode: 'copadobrasil', capacity: 64 }

// Play to the end with the real round builder. The first `confirming` seats confirm; the others
// are swept by the draft timeout. Sample every transition without the lists, including kickoff,
// ready and results (the reducer never mutates an earlier state).
function playTournament(format: typeof WORLD_CUP, confirming: number) {
  const { capacity } = format
  let next = 0
  const uuid = (prefix: string) => {
    next += 1
    return `${prefix}-0000-4000-8000-${String(next).padStart(12, '0')}`
  }
  const h = harness()
  // XIs with names at the 40-character cut of cleanXIEntry.
  const xiOf = (slot: number) => POSITIONS.map((pos, index) => ({ pos, name: `${'Jogadorinho'.repeat(4)} ${slot}-${index}`.slice(0, 40), overall: 70 + ((slot + index) % 25) }))
  h.draftResult = (input) => {
    const bySlot: Record<number, { xi: Record<string, unknown>[]; average: number; displayName: string; displayNames: Record<string, string> }> = {}
    for (let slot = 1; slot <= input.room.capacity; slot += 1) {
      bySlot[slot] = { xi: xiOf(slot), average: 80, displayName: `Seleção ${slot}`, displayNames: { pt: `Seleção ${slot}`, en: `Team ${slot}`, es: `Selección ${slot}` } }
    }
    return { ok: true, bySlot, poolHash: 'f'.repeat(64) }
  }
  h.verifyResult = (input) => ({ verdict: 'match', xi: xiOf(input.seat.slot) })
  // The round shell RoomDO runs (_shared/multiplayerLiveRound.ts) over the engine's builder.
  h.liveResult = (input) => buildRoomLiveRound(input, { ...roomEngine, buildAuthoritativeMultiplayerLiveRound: buildMultiplayerLiveRound as unknown as LiveRoundEngine['buildAuthoritativeMultiplayerLiveRound'] })
  const big = (index: number): RoomActor => ({
    socketId: uuid('5555aaaa'),
    userId: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`,
    userKey: 'f'.repeat(64),
    displayName: '\u{1F600}'.repeat(24),
    isMember: true,
    isAdmin: false,
    isModerator: false,
    chatBan: null,
    ticketIssuedAt: null,
  })
  const actors = Array.from({ length: capacity }, (_, index) => big(index))
  const game = {
    uuid,
    actors,
    now: T0,
    state: createRoom({ id: ROOM_ID, code: 'ABC2345', visibility: 'public', ...format, seed: 20261126, engineVersion: 8, settings: {}, creator: actors[0] }, T0, h.deps).state as RoomState,
    rounds: 0,
    largest: { draft: null, broadcast: null, rounds: null } as Record<'draft' | 'broadcast' | 'rounds', { bytes: number; state: RoomState } | null>,
    run(input: RoomInput): RoomOutput {
      const out = reduceRoom(game.state, input, game.now, h.deps)
      game.state = out.state
      if (game.state.status !== 'lobby') {
        const phase = game.state.status === 'drafting' ? 'draft' : 'rounds'
        const bytes = bytesOf({ ...game.state, ...NO_LISTS })
        if (bytes > (game.largest[phase]?.bytes ?? 0)) game.largest[phase] = { bytes, state: game.state }
        // Keep a separate pre-finish peak even when points make the final state larger.
        if (game.state.status === 'live' && bytes > (game.largest.broadcast?.bytes ?? 0)) {
          game.largest.broadcast = { bytes, state: game.state }
        }
      }
      return out
    },
    cmd(who: RoomActor, op: string, args: unknown) {
      return game.run({ type: 'cmd', actor: who, id: uuid('7777aaaa'), op, args } as RoomInput)
    },
  }
  for (const [index, entry] of actors.entries()) {
    game.run({ type: 'connect', actor: entry })
    if (index > 0) game.cmd(entry, 'join_seat', {})
  }
  game.cmd(actors[0], 'start_draft', {})
  expect(game.state.status).toBe('drafting')
  // Every seat holds the longest trace the protocol takes, with its largest numbers, before
  // anyone confirms: every seat's trace is in the state at the same time.
  const trace: MpDraftOp[] = Array.from({ length: MP_DRAFT_OPS_MAX }, (_, index) => (index % 3 === 2 ? ['s', MP_DRAFT_OP_INDEX_MAX, MP_DRAFT_OP_INDEX_MAX - 1] : ['p', MP_DRAFT_OP_INDEX_MAX, MP_DRAFT_OP_INDEX_MAX]))
  for (const entry of actors) game.cmd(entry, 'draft_ops', { fromIndex: 0, ops: trace })
  expect(game.state.seats.filter((seat) => seat.draftStatus === 'drafting' && seat.draftOps.length === MP_DRAFT_OPS_MAX && seat.xi)).toHaveLength(capacity)
  expect(game.largest.draft?.state).toBe(game.state)
  for (const entry of actors.slice(0, confirming)) game.cmd(entry, 'confirm_draft', CONFIRM)
  if (confirming < capacity) {
    game.now = (game.state.startedAt as number) + SWEEP_MS
    game.run({ type: 'alarm' })
    expect(game.state.seats.filter((seat) => seat.draftStatus === 'left')).toHaveLength(capacity - confirming)
    expect(game.state.seats.filter((seat) => seat.isCpu && seat.draftStatus === 'confirmed')).toHaveLength(capacity - confirming)
  }
  expect(game.state.status).toBe('ready')
  expect(game.state.seats.every((seat) => seat.draftOps.length === 0)).toBe(true)
  // Every round: the host kicks off, every human is ready after the broadcast.
  while (game.state.status !== 'finished') {
    game.now += 1000
    const before = game.state.seq
    const out = game.cmd(actors[0], 'ready', { round: game.state.currentRound + 1 })
    expect(game.state.status).toBe('live')
    expect(out.events.some((event) => event.event === 'round')).toBe(true)
    expect(roomEventsSince(game.state, before)).toEqual(out.events)
    game.rounds += 1
    game.now = game.state.live!.startedAt + game.state.live!.durationMs
    for (const entry of actors.slice(0, confirming)) {
      if (game.state.status === 'live') game.cmd(entry, 'ready', { round: game.state.currentRound })
    }
    expect(game.rounds).toBeLessThan(20)
  }
  expect(game.state).toMatchObject({ finishReason: 'complete' })
  // mp-api answers points for every row of an account (the reducer keeps those).
  const points = Object.fromEntries(game.state.seats.filter((seat) => !seat.isCpu).map((seat) => [seat.id, 99_999]))
  game.run({ type: 'effect_result', effectId: game.state.results!.effectId, ok: true, result: { rankingPointsByPlayerId: points } })
  expect(Object.keys(game.state.results!.points ?? {})).toHaveLength(capacity)
  return game
}

function fullHistories(game: ReturnType<typeof playTournament>) {
  const { actors, uuid } = game
  // Two lines per seat per window fill chat, the event log, and the command cache via the reducer.
  const args = () => ({ clientMessageId: `${uuid('9999aaaa')}-${'c'.repeat(20)}`, body: '\u{1F600}'.repeat(180) })
  for (let index = 0; index < ROOM_CMD_IDS_MAX; index += 1) {
    if (index % (2 * actors.length) === 0) game.now += ROOM_CHAT_RATE_WINDOW_MS
    game.cmd(actors[index % actors.length], 'chat_send', args())
  }
  const { chat, events, eventBytes, cmds } = game.state
  expect(chat).toHaveLength(ROOM_CHAT_BUFFER_MAX)
  expect(cmds).toHaveLength(ROOM_CMD_IDS_MAX)
  expect(eventBytes).toBeGreaterThan(ROOM_EVENT_LOG_BYTES_MAX - 4096)
  expect(eventBytes).toBeLessThanOrEqual(ROOM_EVENT_LOG_BYTES_MAX)
  expect(events.length).toBeLessThan(ROOM_EVENT_LOG_MAX) // Trimming here was by bytes, not count.
  expect(roomEventsSince(game.state, events[0].seq - 1)).toEqual(events)
  expect(roomEventsSince(game.state, events[0].seq - 2)).toBeNull()
  const resync = ack(game.cmd(actors[0], 'resync', {}))
  const seatId = game.state.seats.find((seat) => seat.userId === actors[0].userId)!.id
  expect(resync.result).toMatchObject({
    seq: game.state.seq,
    snapshot: roomSnapshot(game.state, seatId, game.now),
  })

  const success: RoomLists = {
    chat, events, eventBytes, cmds,
    reports: Array.from({ length: ROOM_REPORTS_MAX }, () => ({ reporterUserId: uuid('3333aaaa'), messageId: uuid('3333bbbb'), at: game.now })),
    chatUnbans: Array.from({ length: ROOM_CHAT_UNBANS_MAX }, () => ({ userId: uuid('3333cccc'), at: game.now })),
    nameResets: Array.from({ length: ROOM_NAME_RESETS_MAX }, () => ({ userId: uuid('3333dddd'), displayName: '\u{1F600}'.repeat(24), at: game.now })),
    // Every gift a room keeps, each with two accounts, and a read still waiting with the longest
    // effect id and the next one due.
    gifts: Array.from({ length: ROOM_GIFTS_MAX }, (_, index) => ({
      id: index.toString(16).padStart(32, 'f'),
      at: game.now,
      payerUserId: uuid('3333eeee'),
      recipientUserId: uuid('3333ffff'),
      tier: 'patron' as const,
    })),
    giftSync: { effectId: `${game.state.id}:${Number.MAX_SAFE_INTEGER}`, at: game.now, dueAt: game.now + ROOM_GIFT_SYNC_MIN_MS },
  }
  const until = game.now + 60 * 60 * 1000
  game.run({ type: 'chat_ban', userId: actors[0].userId!, ban: { until } })
  expect(ack(game.cmd(actors[0], 'chat_send', args()))).toMatchObject({ ok: false, error: 'chat-banned', result: { bannedUntil: new Date(until).toISOString() } })
  // Composition, not traffic replay: use the actual stored ban ack shape on each command record.
  const banAck = game.state.cmds.at(-1)!.ack
  expect(bytesOf(banAck)).toBeGreaterThan(bytesOf(cmds[0].ack))
  const banned: RoomLists = { ...success, cmds: cmds.map((record) => ({ ...record, ack: banAck })) }
  // The records kept for a late answer (ROOM_PENDING_ROOM_MAX of the 1000, past effect-timeout),
  // each with the largest pending effect the reducer stores, every effect id at its longest.
  const waiting = largestTimedOutRecord()
  const pending: RoomLists = {
    ...success,
    cmds: cmds.map((record, index) => index < ROOM_PENDING_ROOM_MAX
      ? { ...record, ack: waiting.ack, pending: { ...waiting.pending!, effectId: `${game.state.id}:${Number.MAX_SAFE_INTEGER - index}`, targetUserId: uuid('4444aaaa') } }
      : { ...record, ack: banAck }),
  }
  return { success, banned, pending }
}

// A chat report, a ban and a name reset that passed effect-timeout, as the reducer keeps them:
// the record of the largest one.
function largestTimedOutRecord(): RoomCmdRecord {
  const room = new Room(6)
  room.connect('creator')
  for (const who of ['ana', 'bia', 'mod'] as const) {
    room.connect(who)
    room.cmd(who, 'join_seat', {})
  }
  room.cmd('ana', 'chat_send', { clientMessageId: 'msg-size-0001', body: 'linha' })
  const ana = room.seat('ana')!.id
  room.cmd('bia', 'chat_report', { messageId: room.state.chat.at(-1)!.id, reason: 'spam' })
  room.cmd('mod', 'chat_moderate', { targetPlayerId: ana, banHours: MP_CHAT_BAN_HOURS_MAX })
  room.cmd('mod', 'name_reset', { targetPlayerId: ana, kind: 'display_name' })
  room.at(ROOM_EFFECT_TIMEOUT_MS).alarm()
  const records = room.state.cmds.filter((record) => record.pending && record.ack)
  expect(records.map((record) => record.pending!.kind).sort()).toEqual(['chat_moderate', 'chat_report', 'name_reset'])
  const largest = records.sort((a, b) => bytesOf(b) - bytesOf(a))[0]
  expect(largest.pending!.kind).toBe('name_reset') // As room.ts's sizing note says.
  return largest
}

function composedBytes(state: RoomState, lists: RoomLists) {
  // eventBytes counts each event JSON, not separators; allow for up to the count cap's commas.
  return bytesOf({ ...state, ...lists, eventBytes: ROOM_EVENT_LOG_BYTES_MAX })
    + (ROOM_EVENT_LOG_BYTES_MAX - lists.eventBytes) + (ROOM_EVENT_LOG_MAX - lists.events.length)
}

describe('mp room reducer: state bytes with the real round builder', () => {
  it.each([
    { name: 'World Cup 2026 (48)', format: WORLD_CUP, partial: [2, 1], minRounds: 7 },
    { name: 'Copa do Brasil (64)', format: COPA_DO_BRASIL, partial: [3], minRounds: 13 },
  ])('keeps headroom at the draft and round peaks of $name', ({ name, format, partial, minRounds }) => {
    const full = playTournament(format, format.capacity)
    const games = [full, ...partial.map((confirming) => playTournament(format, confirming))]
    expect(full.rounds).toBeGreaterThanOrEqual(minRounds)
    const fullRoundPeak = full.largest.rounds!.state.currentRound
    expect(fullRoundPeak).toBeGreaterThan(0)
    // Unlike the World Cup, the Copa do Brasil peak can be in the last broadcast.
    if (format === WORLD_CUP) expect(fullRoundPeak).toBeLessThan(full.rounds)

    const histories = fullHistories(full)
    let max = 0
    for (const [index, game] of games.entries()) {
      for (const [phase, peak] of Object.entries(game.largest)) {
        expect(peak).not.toBeNull()
        if (phase === 'rounds') expect(peak!.state.live).not.toBeNull()
        for (const [kind, lists] of Object.entries(histories)) {
          const measured = composedBytes(peak!.state, lists)
          const scenario = `${name}, ${index === 0 ? format.capacity : partial[index - 1]} confirmed, ${phase} ${peak!.state.currentRound}, ${kind} acks`
          expect(measured, scenario).toBeLessThanOrEqual(ROOM_STATE_BYTES_BUDGET)
          max = Math.max(max, measured)
        }
      }
    }
    // Guard the reserve, not just a 1-byte pass at the ceiling. Shell limits are separate.
    if (process.env.MP_ROOM_PRINT_BYTES) appendFileSync(process.env.MP_ROOM_PRINT_BYTES, `${name}: largest ${max} B, reserve ${ROOM_STATE_BYTES_BUDGET - max} B\n`)
    expect(ROOM_STATE_BYTES_BUDGET - max).toBeGreaterThanOrEqual(50 * 1024)
  }, 120_000)
})
