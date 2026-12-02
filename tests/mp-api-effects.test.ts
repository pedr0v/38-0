// The effect sink of mp-api (workers/mp-api/src/roomEffects.ts; issue #1, Phase 3, 4/7), the envelope
// and the directory effects (the effects of the game: tests/mp-api-settlement.test.ts):
// the envelope check and what each database answer becomes for the room. The SQL itself runs
// against Postgres as mp_api_writer in tests/deno/mpRoomEffectsDb.ts (db:verify); here the
// database is a fake that records the statements and answers what the test says.
import { describe, expect, it } from 'vitest'
import {
  ACCOUNT_GONE_ENQUEUE_SQL,
  SEAT_EFFECT_SQL,
  STATUS_EFFECT_SQL,
  STATUS_EFFECT_UPDATE_SQL,
  applyRoomEffect,
  parseRoomEffectEnvelope,
  type EffectDb,
  type RoomEffectAnswer,
} from '../workers/mp-api/src/roomEffects'
import type { RoomDelivery } from '../workers/mp-rooms/src/roomRuntime'

const ROOM = 'a1111111-1111-4111-8111-11111111111b'
const USER = 'c2222222-2222-4222-8222-22222222222d'
const SEAT = '33333333-3333-4333-8333-333333333333'
const CODE = 'ABC2345'

function seatEnvelope(seq = 5, kind: 'seat_claimed' | 'seat_released' = 'seat_claimed', overrides: Record<string, unknown> = {}) {
  const id = `${ROOM}:${seq}`
  return { id, seq, kind, attempt: 1, roomCode: CODE, effect: { id, kind, roomId: ROOM, userId: USER, seatId: SEAT }, ...overrides }
}

function statusEnvelope(seq = 7, effect: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) {
  const id = `${ROOM}:${seq}`
  return {
    id, seq, kind: 'room_status', attempt: 2, roomCode: CODE,
    effect: { id, kind: 'room_status', roomId: ROOM, status: 'drafting', humanCount: 3, at: Date.parse('2026-11-26T12:00:00Z'), reason: null, ...effect },
    ...overrides,
  }
}

type Query = { text: string; params: unknown[] }

function fakeDb(answer: (query: Query) => Record<string, unknown>[] | Error) {
  const queries: Query[] = []
  let opened = 0
  let closed = 0
  const openDb = (): EffectDb => {
    opened += 1
    return {
      sql: {
        unsafe: async (text: string, params: unknown[] = []) => {
          const query = { text, params }
          queries.push(query)
          const out = answer(query)
          if (out instanceof Error) throw out
          return out
        },
        // The directory effects are one statement each: none opens a transaction.
        begin: async () => { throw new Error('a directory effect opened a transaction') },
      },
      close: async () => {
        closed += 1
      },
    }
  }
  return { openDb, queries, counts: () => ({ opened, closed }) }
}

function pgError(code: string, constraint?: string): Error {
  return Object.assign(new Error(`relation detail with ${USER}`), { name: 'PostgresError', code, constraint_name: constraint })
}

async function run(envelope: unknown, db: ReturnType<typeof fakeDb> | null) {
  const logs: Record<string, unknown>[] = []
  const answer: RoomEffectAnswer = await applyRoomEffect(envelope, { openDb: db ? db.openDb : () => null, log: (line) => logs.push(line) })
  // What the room reads: mp-api's answer is a RoomDelivery.
  const delivery: RoomDelivery = answer
  return { answer: delivery, logs }
}

describe('room effect envelope', () => {
  it('accepts the three directory kinds as the room sends them, and ignores extra keys', () => {
    expect(parseRoomEffectEnvelope(seatEnvelope())).toEqual({
      ok: true,
      envelope: { id: `${ROOM}:5`, seq: 5, attempt: 1, roomCode: CODE, effect: { kind: 'seat_claimed', roomId: ROOM, userId: USER, seatId: SEAT } },
    })
    expect(parseRoomEffectEnvelope(seatEnvelope(6, 'seat_released', { extra: 1 }))).toMatchObject({ ok: true, envelope: { effect: { kind: 'seat_released' } } })
    expect(parseRoomEffectEnvelope(statusEnvelope(9, { status: 'finished', reason: 'complete' }, { roomCode: null }))).toEqual({
      ok: true,
      envelope: {
        id: `${ROOM}:9`, seq: 9, attempt: 2, roomCode: null,
        effect: { kind: 'room_status', roomId: ROOM, status: 'finished', humanCount: 3, at: Date.parse('2026-11-26T12:00:00Z'), reason: 'complete' },
      },
    })
    // A finished room with no reason is what the state type allows.
    expect(parseRoomEffectEnvelope(statusEnvelope(9, { status: 'finished', reason: null })).ok).toBe(true)
  })

  it('refuses every field out of shape as bad-envelope', () => {
    const seat = seatEnvelope()
    const bad = [
      null, 'x', [], 5,
      { ...seat, id: `${ROOM}:6` },
      { ...seat, id: `${ROOM.toUpperCase()}:5`, effect: { ...seat.effect, id: `${ROOM.toUpperCase()}:5`, roomId: ROOM.toUpperCase() } },
      { ...seat, id: `${ROOM}:05` },
      { ...seat, id: `${ROOM}:5 ` },
      { ...seat, seq: 6 },
      { ...seat, seq: '5' },
      { ...seat, seq: 0, id: `${ROOM}:0`, effect: { ...seat.effect, id: `${ROOM}:0` } },
      { ...seat, seq: 2 ** 53, id: `${ROOM}:${2 ** 53}`, effect: { ...seat.effect, id: `${ROOM}:${2 ** 53}` } },
      { ...seat, kind: 'seat_released' },
      { ...seat, kind: 'constructor' },
      { ...seat, attempt: 0 },
      { ...seat, attempt: 1.5 },
      { ...seat, attempt: undefined },
      { ...seat, roomCode: 'abc2345' },
      { ...seat, roomCode: 'ABC' },
      { ...seat, roomCode: 'ABCDEFGHI' },
      { ...seat, roomCode: undefined },
      { ...seat, effect: null },
      { ...seat, effect: [] },
      { ...seat, effect: { ...seat.effect, id: `${ROOM}:4` } },
      { ...seat, effect: { ...seat.effect, kind: 'seat_released' } },
      { ...seat, effect: { ...seat.effect, roomId: 'a1111111-1111-4111-8111-11111111111c' } },
      { ...seat, effect: { ...seat.effect, userId: 'not-a-uuid' } },
      { ...seat, effect: { ...seat.effect, userId: USER.toUpperCase() } },
      { ...seat, effect: { ...seat.effect, seatId: undefined } },
      { ...seat, effect: { ...seat.effect, seatId: 7 } },
      // Inherited fields are not fields.
      Object.create(seat),
      { ...seat, effect: Object.create(seat.effect) },
      statusEnvelope(7, { status: 'paused' }),
      statusEnvelope(7, { humanCount: 65 }),
      statusEnvelope(7, { humanCount: -1 }),
      statusEnvelope(7, { humanCount: 2.5 }),
      statusEnvelope(7, { at: -1 }),
      statusEnvelope(7, { at: '2026-11-26' }),
      statusEnvelope(7, { reason: 'complete' }),
      statusEnvelope(7, { status: 'finished', reason: 'timeout' }),
      statusEnvelope(7, { status: 'finished', reason: undefined }),
    ]
    for (const [index, value] of bad.entries()) {
      expect(parseRoomEffectEnvelope(value), `case ${index}`).toMatchObject({ ok: false, error: 'bad-envelope' })
    }
  })

  it('reads the effects of the game and of the chat field by field: an empty one is refused', () => {
    // tests/mp-api-settlement.test.ts, tests/mp-api-chat.test.ts and tests/mp-api-name-reset.test.ts read the sound ones.
    for (const kind of ['round_played', 'room_results', 'chat_report', 'chat_moderate', 'name_reset']) {
      const id = `${ROOM}:3`
      expect(parseRoomEffectEnvelope({ id, seq: 3, kind, attempt: 1, roomCode: CODE, effect: { id, kind, roomId: ROOM } }))
        .toEqual({ ok: false, error: 'bad-envelope', id, kind, seq: 3 })
    }
    // A broken frame of such a kind is still bad-envelope.
    expect(parseRoomEffectEnvelope({ id: `${ROOM}:3`, seq: 4, kind: 'room_results', attempt: 1, roomCode: CODE, effect: {} })).toMatchObject({ error: 'bad-envelope' })
  })
})

describe('room effect apply', () => {
  it('a seat effect is one statement with the values as text, answered ok when written', async () => {
    const db = fakeDb(() => [{ in_directory: 1, written: 1 }])
    const { answer, logs } = await run(seatEnvelope(5, 'seat_claimed'), db)
    expect(answer).toEqual({ status: 'answered', ok: true })
    expect(db.queries).toEqual([{ text: SEAT_EFFECT_SQL, params: [ROOM, USER, SEAT, 'true', '5'] }])
    expect(db.counts()).toEqual({ opened: 1, closed: 1 })
    expect(logs).toEqual([{ evt: 'mp-room-effect', effectId: `${ROOM}:5`, kind: 'seat_claimed', seq: 5, attempt: 1, outcome: 'applied' }])

    const release = fakeDb(() => [{ in_directory: 1, written: 1 }])
    await run(seatEnvelope(8, 'seat_released'), release)
    expect(release.queries[0].params).toEqual([ROOM, USER, SEAT, 'false', '8'])
  })

  it('an older or repeated seat effect writes nothing and is still answered ok (the room drops its row)', async () => {
    const db = fakeDb(() => [{ in_directory: 1, written: 0 }])
    const { answer, logs } = await run(seatEnvelope(), db)
    expect(answer).toEqual({ status: 'answered', ok: true })
    expect(logs[0]).toMatchObject({ outcome: 'unchanged' })
  })

  it('a seat effect of a room with no directory row is retried, never dropped', async () => {
    const db = fakeDb(() => [{ in_directory: 0, written: 0 }])
    const { answer, logs } = await run(seatEnvelope(), db)
    expect(answer).toEqual({ status: 'retry', error: 'room-not-in-directory' })
    expect(logs[0]).toMatchObject({ outcome: 'retry', error: 'room-not-in-directory' })
  })

  it('a seat effect of an account deleted meanwhile records nothing, queues the deletion for the room and is answered ok', async () => {
    const gone = (queued: unknown) => fakeDb((query) => (query.text === SEAT_EFFECT_SQL ? pgError('23503', 'multiplayer_room_members_user_id_fkey') : [{ queued }]))
    const db = gone(true)
    const { answer, logs } = await run(seatEnvelope(), db)
    expect(answer).toEqual({ status: 'answered', ok: true })
    expect(db.queries).toEqual([
      { text: SEAT_EFFECT_SQL, params: [ROOM, USER, SEAT, 'true', '5'] },
      { text: ACCOUNT_GONE_ENQUEUE_SQL, params: [ROOM, USER] },
    ])
    expect(logs).toEqual([{ evt: 'mp-room-effect', effectId: `${ROOM}:5`, kind: 'seat_claimed', seq: 5, attempt: 1, outcome: 'account-gone' }])
    // A seat_released whose account is gone queues it too.
    const released = gone(true)
    expect((await run(seatEnvelope(8, 'seat_released'), released)).answer).toEqual({ status: 'answered', ok: true })
    expect(released.queries[1]).toEqual({ text: ACCOUNT_GONE_ENQUEUE_SQL, params: [ROOM, USER] })
    // The enqueue found the account (or no directory row): nothing to queue, answered, logged apart.
    for (const queued of [false, null, 'true']) {
      const odd = await run(seatEnvelope(), gone(queued))
      expect(odd.answer).toEqual({ status: 'answered', ok: true })
      expect(odd.logs[0]).toMatchObject({ outcome: 'account-gone-unqueued' })
    }
    // A failed enqueue is retried: the effect comes back and queues it then.
    const failed = fakeDb((query) => (query.text === SEAT_EFFECT_SQL ? pgError('23503', 'multiplayer_room_members_user_id_fkey') : pgError('57014')))
    expect((await run(seatEnvelope(), failed)).answer).toEqual({ status: 'retry', error: 'db-error' })
    expect(failed.counts()).toEqual({ opened: 1, closed: 1 })
    // Any other foreign key is a database error, retried, and queues nothing.
    const other = fakeDb(() => pgError('23503', 'multiplayer_room_members_room_id_fkey'))
    expect((await run(seatEnvelope(), other)).answer).toEqual({ status: 'retry', error: 'db-error' })
    expect(other.queries.map((query) => query.text)).toEqual([SEAT_EFFECT_SQL])
  })

  it('a room_status upserts the directory row with the room code, ok when written or older', async () => {
    const at = Date.parse('2026-11-26T12:00:00Z')
    const db = fakeDb(() => [{ written: 1 }])
    const { answer, logs } = await run(statusEnvelope(7, { status: 'finished', humanCount: 0, reason: 'abandoned' }), db)
    expect(answer).toEqual({ status: 'answered', ok: true })
    expect(db.queries).toEqual([{ text: STATUS_EFFECT_SQL, params: [ROOM, CODE, 'finished', '0', String(at), 'abandoned', '7'] }])
    expect(logs[0]).toMatchObject({ kind: 'room_status', seq: 7, attempt: 2, outcome: 'applied' })

    const older = fakeDb(() => [])
    const repeat = await run(statusEnvelope(), older)
    expect(repeat.answer).toEqual({ status: 'answered', ok: true })
    expect(repeat.logs[0]).toMatchObject({ outcome: 'unchanged' })
  })

  it('a room_status with no room code only updates, and waits for the directory row', async () => {
    const at = Date.parse('2026-11-26T12:00:00Z')
    const db = fakeDb(() => [{ in_directory: 0, written: 0 }])
    expect((await run(statusEnvelope(7, {}, { roomCode: null }), db)).answer).toEqual({ status: 'retry', error: 'room-not-in-directory' })
    expect(db.queries).toEqual([{ text: STATUS_EFFECT_UPDATE_SQL, params: [ROOM, 'drafting', '3', String(at), null, '7'] }])
    const there = fakeDb(() => [{ in_directory: 1, written: 1 }])
    expect((await run(statusEnvelope(7, {}, { roomCode: null }), there)).answer).toEqual({ status: 'answered', ok: true })
  })

  it('a code another room holds is a conflict to look at: retried and logged', async () => {
    const db = fakeDb(() => pgError('23505', 'multiplayer_room_directory_code_key'))
    const { answer, logs } = await run(statusEnvelope(), db)
    expect(answer).toEqual({ status: 'retry', error: 'directory-conflict' })
    expect(logs[0]).toMatchObject({ outcome: 'retry', error: 'directory-conflict' })
  })

  it('no writer binding, a failed open or a database error: retry, with the error class only in the log', async () => {
    expect((await run(seatEnvelope(), null)).answer).toEqual({ status: 'retry', error: 'db-unavailable' })
    const throwing = await (async () => {
      const logs: Record<string, unknown>[] = []
      const answer = await applyRoomEffect(seatEnvelope(), { openDb: () => { throw new TypeError('bad url postgres://user:pw@host') }, log: (line) => logs.push(line) })
      return { answer, logs }
    })()
    expect(throwing.answer).toEqual({ status: 'retry', error: 'db-error' })
    expect(throwing.logs[0]).toMatchObject({ errorClass: 'TypeError' })

    const db = fakeDb(() => pgError('57014'))
    const { answer, logs } = await run(seatEnvelope(), db)
    expect(answer).toEqual({ status: 'retry', error: 'db-error' })
    expect(logs).toEqual([{ evt: 'mp-room-effect', effectId: `${ROOM}:5`, kind: 'seat_claimed', seq: 5, attempt: 1, outcome: 'retry', error: 'db-error', errorClass: 'PostgresError:57014' }])
    // The client is closed on every path that opened one.
    expect(db.counts()).toEqual({ opened: 1, closed: 1 })
  })

  it('a malformed envelope is retried before any database work, never ok:false', async () => {
    const db = fakeDb(() => [{ in_directory: 1, written: 1 }])
    const bad = await run({ ...seatEnvelope(), seq: 6 }, db)
    expect(bad.answer).toEqual({ status: 'retry', error: 'bad-envelope' })
    expect(bad.logs).toEqual([{ evt: 'mp-room-effect', effectId: `${ROOM}:5`, kind: 'seat_claimed', seq: 6, attempt: null, outcome: 'retry', error: 'bad-envelope' }])
    for (const kind of ['chat_report', 'chat_moderate', 'name_reset']) {
      const id = `${ROOM}:3`
      const { answer } = await run({ id, seq: 3, kind, attempt: 1, roomCode: CODE, effect: { id, kind, roomId: ROOM } }, db)
      expect(answer).toEqual({ status: 'retry', error: 'bad-envelope' })
    }
    expect(db.counts()).toEqual({ opened: 0, closed: 0 })
    // A refused id that is not one is not logged.
    expect((await run({ id: 'x'.repeat(500), seq: 1 }, db)).logs[0]).toMatchObject({ effectId: null, kind: null })
  })

  it('logs carry no account id, seat id, room code or error message', async () => {
    const lines: Record<string, unknown>[] = []
    for (const answer of [() => [{ in_directory: 1, written: 1 }], () => pgError('23503', 'multiplayer_room_members_user_id_fkey'), () => pgError('XX000')]) {
      lines.push(...(await run(seatEnvelope(), fakeDb(answer))).logs)
      lines.push(...(await run(statusEnvelope(), fakeDb(answer))).logs)
    }
    const text = JSON.stringify(lines)
    for (const secret of [USER, SEAT, CODE, 'relation detail']) expect(text).not.toContain(secret)
  })
})
