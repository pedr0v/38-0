// The effect sink of mp-api for the name reset of a moderator (workers/mp-api/src/roomNameReset.ts;
// issue #1, Phase 3, 5/7): the check of the effect, the statement it runs, and what each answer of
// the database becomes for the room, end to end with the reducer: the effect the room builds, the
// envelope mp-api reads, the answer the room applies. The function itself runs against Postgres as
// mp_api_writer in tests/deno/mpRoomNameResetDb.ts (db:verify); here the database is a fake.
import { describe, expect, it } from 'vitest'
import type { RoomEffect, RoomOutput } from '../supabase/functions/_shared/mpCore/room.ts'
import { CHAT_MODERATION_MAX_AGE_MS, CHAT_MODERATION_MAX_AHEAD_MS } from '../workers/mp-api/src/roomChat'
import { applyRoomEffect, parseRoomEffectEnvelope, type EffectDb, type RoomEffectAnswer } from '../workers/mp-api/src/roomEffects'
import { NAME_RESET_SQL } from '../workers/mp-api/src/roomNameReset'
import { roomDeliveryOf, type RoomDelivery } from '../workers/mp-rooms/src/roomRuntime'
import { ROOM_ID, Room, U, ack } from './mpRoomHarness'

type Query = { text: string; params: unknown[] }

function fakeDb(answer: (query: Query) => Record<string, unknown>[] | Error) {
  const queries: Query[] = []
  let opened = 0
  const openDb = (): EffectDb => {
    opened += 1
    return {
      sql: {
        unsafe: async (text: string, params: unknown[] = []) => {
          queries.push({ text, params })
          const out = answer({ text, params })
          if (out instanceof Error) throw out
          return out
        },
        begin: async () => { throw new Error('a name reset opened a transaction') },
      },
      close: async () => {},
    }
  }
  return { openDb, queries, opened: () => opened }
}

function envelopeOf(effect: RoomEffect, attempt = 1) {
  const seq = Number(effect.id.slice(effect.id.lastIndexOf(':') + 1))
  return { id: effect.id, seq, kind: effect.kind, attempt, roomCode: 'ABC2345', effect: JSON.parse(JSON.stringify(effect)) as Record<string, unknown> }
}

async function sinkRun(envelope: unknown, db: ReturnType<typeof fakeDb> | null, now?: number) {
  const logs: Record<string, unknown>[] = []
  const at = (envelope as { effect?: { at?: unknown } } | null)?.effect?.at
  const clock = now ?? (typeof at === 'number' ? at : Date.now())
  const answer: RoomEffectAnswer = await applyRoomEffect(envelope, { openDb: db ? db.openDb : () => null, log: (line) => logs.push(line), now: () => clock })
  const delivery: RoomDelivery = answer
  expect(roomDeliveryOf(JSON.parse(JSON.stringify(answer)))).toEqual(delivery)
  return { answer, logs }
}

function deliver(room: Room, effectId: string, answer: RoomEffectAnswer): RoomOutput {
  if (answer.status !== 'answered') throw new Error('a retry is not applied to the room')
  return room.input({ type: 'effect_result', effectId, ok: answer.ok, ...('error' in answer ? { error: answer.error } : {}), ...('result' in answer && answer.result ? { result: answer.result } : {}) })
}

function moderatedRoom(): Room {
  const room = new Room(6)
  room.connect('creator')
  for (const who of ['ana', 'bia', 'mod'] as const) {
    room.connect(who)
    room.cmd(who, 'join_seat', {})
  }
  room.cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00000001', body: 'nome feio' })
  return room
}

function resetOf(room: Room, kind: 'display_name' | 'club_name' = 'display_name', who: 'mod' | 'admin' = 'mod') {
  if (who === 'admin') {
    room.connect('admin')
    room.cmd('admin', 'join_seat', {})
  }
  const out = room.cmd(who, 'name_reset', { targetPlayerId: room.seat('ana')!.id, kind })
  const effect = out.effects.find((entry) => entry.kind === 'name_reset')
  if (!effect) throw new Error('no name reset effect')
  return effect
}

const NEW_NAME = 'Jogador0123456789ABCDEF'

describe('name reset envelope', () => {
  it('reads the reset the reducer builds and keeps only the known keys', () => {
    const room = moderatedRoom()
    const effect = resetOf(room)
    const parsed = parseRoomEffectEnvelope({ ...envelopeOf(effect), effect: { ...envelopeOf(effect).effect, displayName: 'Ana', email: 'x@y' } })
    expect(parsed).toEqual({
      ok: true,
      envelope: {
        id: effect.id,
        seq: Number(effect.id.split(':')[1]),
        attempt: 1,
        roomCode: 'ABC2345',
        effect: { kind: 'name_reset', roomId: ROOM_ID, actorUserId: U.mod, actorRole: 'moderator', targetUserId: U.ana, targetSeatId: room.seat('ana')!.id, at: room.now, resetKind: 'display_name' },
      },
    })
  })

  it('refuses what the reducer never sends', () => {
    const room = moderatedRoom()
    const effect = resetOf(room)
    const base = envelopeOf(effect)
    const broken: [string, unknown][] = [
      ['actorUserId', 'mod'], ['actorRole', 'owner'], ['actorRole', 'Moderator'], ['targetUserId', null], ['targetSeatId', 'seat-1'],
      ['at', 0], ['at', 1.5], ['at', '1795000000000'], ['resetKind', 'club'], ['resetKind', null], ['resetKind', 'constructor'],
    ]
    for (const [key, value] of broken) {
      expect(parseRoomEffectEnvelope({ ...base, effect: { ...base.effect, [key]: value } }), `${key} ${String(value)}`).toMatchObject({ ok: false, error: 'bad-envelope' })
    }
    for (const key of ['actorUserId', 'actorRole', 'targetUserId', 'targetSeatId', 'at', 'resetKind']) {
      const effectWithout = { ...base.effect }
      delete effectWithout[key]
      expect(parseRoomEffectEnvelope({ ...base, effect: effectWithout }), key).toMatchObject({ ok: false, error: 'bad-envelope' })
    }
  })
})

describe('name reset through the sink and back to the room', () => {
  it('a reset: one statement keyed by the effect id; the new name reaches the room, which renames the seat', async () => {
    const room = moderatedRoom()
    const effect = resetOf(room)
    const db = fakeDb(() => [{ outcome: 'reset', display_name: NEW_NAME }])
    const { answer, logs } = await sinkRun(envelopeOf(effect), db)
    const seq = Number(effect.id.split(':')[1])
    expect(db.queries).toEqual([{ text: NAME_RESET_SQL, params: [effect.id, ROOM_ID, String(seq), String(room.now), U.mod, 'moderator', 'display_name', U.ana, room.seat('ana')!.id] }])
    expect(answer).toEqual({ status: 'answered', ok: true, result: { changed: true, displayName: NEW_NAME } })
    expect(logs).toEqual([{ evt: 'mp-room-effect', effectId: effect.id, kind: 'name_reset', seq, attempt: 1, outcome: 'reset' }])
    const out = deliver(room, effect.id, answer)
    expect(out.acks[0]).toMatchObject({ socketId: 'socket-mod', ok: true, result: { kind: 'display_name', displayName: NEW_NAME } })
    expect(room.seat('ana')!.displayName).toBe(NEW_NAME)
    expect(room.state.chat[room.state.chat.length - 1].displayName).toBe(NEW_NAME)
  })

  it('a club reset answers no name; a club with nothing to reset is ok too', async () => {
    for (const outcome of ['reset', 'unchanged']) {
      const room = moderatedRoom()
      const effect = resetOf(room, 'club_name', 'admin')
      const db = fakeDb(() => [{ outcome, display_name: null }])
      const { answer } = await sinkRun(envelopeOf(effect), db)
      expect(db.queries[0].params.slice(5, 7)).toEqual(['admin', 'club_name'])
      expect(answer).toEqual({ status: 'answered', ok: true, result: { changed: outcome === 'reset', displayName: null } })
      expect(deliver(room, effect.id, answer).acks[0]).toMatchObject({ ok: true, result: { kind: 'club_name' } })
      expect(room.seat('ana')!.displayName).toBe('Ana')
    }
  })

  it('each refusal of the database is the room\'s code, and the room acks the moderator with it', async () => {
    const codes: Record<string, string> = {
      forbidden: 'forbidden',
      'protected-target': 'chat-moderation-protected-target',
      'invalid-target': 'invalid-reset-name-target',
      'rate-limited': 'name-reset-rate-limited',
      superseded: 'name-reset-superseded',
    }
    for (const [outcome, error] of Object.entries(codes)) {
      const room = moderatedRoom()
      const effect = resetOf(room)
      const { answer, logs } = await sinkRun(envelopeOf(effect), fakeDb(() => [{ outcome, display_name: null }]))
      expect(answer, outcome).toEqual({ status: 'answered', ok: false, error })
      expect(logs[0]).toMatchObject({ outcome })
      expect(ack(deliver(room, effect.id, answer))).toMatchObject({ ok: false, error })
      expect(room.seat('ana')!.displayName).toBe('Ana')
    }
  })

  it('a reset taken more than 65 minutes ago or over a minute ahead of mp-api is refused before the database', async () => {
    const room = moderatedRoom()
    const effect = resetOf(room)
    if (effect.kind !== 'name_reset') throw new Error('kind')
    for (const now of [effect.at + CHAT_MODERATION_MAX_AGE_MS + 1, effect.at - CHAT_MODERATION_MAX_AHEAD_MS - 1]) {
      const db = fakeDb(() => [{ outcome: 'reset', display_name: NEW_NAME }])
      const { answer, logs } = await sinkRun(envelopeOf(effect), db, now)
      expect(answer).toEqual({ status: 'answered', ok: false, error: 'name-reset-stale' })
      expect(logs).toEqual([expect.objectContaining({ outcome: 'stale' })])
      expect(db.opened()).toBe(0)
    }
    for (const now of [effect.at + CHAT_MODERATION_MAX_AGE_MS, effect.at - CHAT_MODERATION_MAX_AHEAD_MS]) {
      const { answer } = await sinkRun(envelopeOf(effect), fakeDb(() => [{ outcome: 'reset', display_name: NEW_NAME }]), now)
      expect(answer).toMatchObject({ status: 'answered', ok: true })
    }
  })

  it('no directory row, a member row on its way, a reset with no name, an unknown answer or a database error: retry, never ok:false', async () => {
    const room = moderatedRoom()
    const effect = resetOf(room)
    const cases: [() => Record<string, unknown>[] | Error, string][] = [
      [() => [{ outcome: 'room-not-in-directory', display_name: null }], 'room-not-in-directory'],
      [() => [{ outcome: 'member-pending', display_name: null }], 'member-pending'],
      [() => [{ outcome: 'reset', display_name: null }], 'db-error'],
      [() => [{ outcome: 'reset', display_name: 'x'.repeat(65) }], 'db-error'],
      [() => [{ outcome: 'renamed', display_name: NEW_NAME }], 'db-error'],
      [() => [], 'db-error'],
      [() => Object.assign(new Error('connection lost'), { code: '08006' }), 'db-error'],
    ]
    for (const [answerOf, error] of cases) {
      const { answer } = await sinkRun(envelopeOf(effect), fakeDb(answerOf))
      expect(answer, error).toEqual({ status: 'retry', error })
    }
    expect((await sinkRun(envelopeOf(effect), null)).answer).toEqual({ status: 'retry', error: 'db-unavailable' })
  })

  it('logs carry no account id, seat id, name or database message', async () => {
    const room = moderatedRoom()
    const effect = resetOf(room)
    const lines: Record<string, unknown>[] = []
    for (const answerOf of [() => [{ outcome: 'reset', display_name: NEW_NAME }], () => [{ outcome: 'forbidden', display_name: null }], () => Object.assign(new Error(`bad ${U.ana} ${NEW_NAME}`), { code: 'XX000' })]) {
      lines.push(...(await sinkRun(envelopeOf(effect), fakeDb(answerOf))).logs)
    }
    const text = JSON.stringify(lines)
    for (const secret of [U.ana, U.mod, room.seat('ana')!.id, NEW_NAME, 'Ana', 'bad']) expect(text).not.toContain(secret)
  })
})
