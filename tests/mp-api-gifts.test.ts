// The effect sink of mp-api for the gifts paid in a Durable Object room (workers/mp-api/src/roomGifts.ts;
// issue #1, Phase 3, 5/7): the check of the envelope, the statement it runs, and what each answer of
// the database becomes for the room, end to end with the reducer: the effect the room builds, the
// envelope mp-api reads, the answer the room applies. The function itself runs against Postgres as
// mp_api_writer in tests/deno/mpRoomGiftDb.ts (db:verify); here the database is a fake.
import { describe, expect, it } from 'vitest'
import { roomGiftNotices, type RoomEffect, type RoomOutput } from '../supabase/functions/_shared/mpCore/room.ts'
import { applyRoomEffect, parseRoomEffectEnvelope, type EffectDb, type RoomEffectAnswer } from '../workers/mp-api/src/roomEffects'
import { GIFT_SYNC_SQL } from '../workers/mp-api/src/roomGifts'
import { roomDeliveryOf, type RoomDelivery } from '../workers/mp-rooms/src/roomRuntime'
import { ROOM_ID, Room, T0, U } from './mpRoomHarness'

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
          queries.push({ text, params })
          const out = answer({ text, params })
          if (out instanceof Error) throw out
          return out
        },
        begin: async () => { throw new Error('a gift read opened a transaction') },
      },
      close: async () => { closed += 1 },
    }
  }
  return { openDb, queries, opened: () => opened, closed: () => closed }
}

function envelopeOf(effect: RoomEffect, attempt = 1) {
  const seq = Number(effect.id.slice(effect.id.lastIndexOf(':') + 1))
  return { id: effect.id, seq, kind: effect.kind, attempt, roomCode: 'ABC2345', effect: JSON.parse(JSON.stringify(effect)) as Record<string, unknown> }
}

async function sinkRun(envelope: unknown, db: ReturnType<typeof fakeDb> | null) {
  const logs: Record<string, unknown>[] = []
  const answer: RoomEffectAnswer = await applyRoomEffect(envelope, { openDb: db ? db.openDb : () => null, log: (line) => logs.push(line) })
  const delivery: RoomDelivery = answer
  // What crosses the service binding is what the room reads back.
  expect(roomDeliveryOf(JSON.parse(JSON.stringify(answer)))).toEqual(delivery)
  return { answer, logs }
}

function deliver(room: Room, effectId: string, answer: RoomEffectAnswer): RoomOutput {
  if (answer.status !== 'answered') throw new Error('a retry is not applied to the room')
  return room.input({ type: 'effect_result', effectId, ok: answer.ok, ...('error' in answer ? { error: answer.error } : {}), ...('result' in answer && answer.result ? { result: answer.result } : {}) })
}

function giftRoom(): { room: Room; effect: RoomEffect } {
  const room = new Room(6)
  room.connect('creator')
  for (const who of ['ana', 'bia'] as const) {
    room.connect(who)
    room.cmd(who, 'join_seat', {})
  }
  const effect = room.cmd('ana', 'gift_sync', {}).effects.find((entry) => entry.kind === 'gift_sync')
  if (!effect) throw new Error('no gift_sync effect')
  return { room, effect }
}

const GIFT = { id: '0123456789abcdef0123456789abcdef', at: T0 + 1_000, payerUserId: U.ana, recipientUserId: U.bia, tier: 'patron' }

describe('mp-api sink: gift_sync', () => {
  it('reads the gifts of the effect\'s room as one statement and gives the room its notices', async () => {
    const { room, effect } = giftRoom()
    const db = fakeDb(() => [{ gifts: [GIFT] }])
    const { answer, logs } = await sinkRun(envelopeOf(effect), db)
    expect(db.queries).toEqual([{ text: GIFT_SYNC_SQL, params: [ROOM_ID] }])
    expect(GIFT_SYNC_SQL).toBe('select public.mp_room_gifts($1::text::uuid) as gifts')
    expect(answer).toEqual({ status: 'answered', ok: true, result: { gifts: [GIFT] } })
    expect(db.closed()).toBe(1)
    // The log: outcome and count, never an account.
    expect(logs).toEqual([{ evt: 'mp-room-effect', effectId: effect.id, kind: 'gift_sync', seq: Number(effect.id.split(':')[1]), attempt: 1, outcome: 'read', gifts: 1 }])
    expect(JSON.stringify(logs)).not.toContain(U.ana)
    const out = deliver(room, effect.id, answer)
    expect(out.events.map((event) => event.event)).toEqual(['player', 'gift'])
    expect(roomGiftNotices(room.state)).toEqual([{ id: GIFT.id, at: new Date(GIFT.at).toISOString(), payerName: 'Ana', recipientName: 'Bia', tier: 'patron' }])
    // Delivered again (a retry after a lost answer): the same answer, nothing new in the room.
    const again = await sinkRun(envelopeOf(effect, 2), db)
    expect(again.answer).toEqual(answer)
    expect(deliver(room, effect.id, again.answer).events).toEqual([])
  })

  it('takes the text of the list from a client without a jsonb parser, and an empty room', async () => {
    const { effect } = giftRoom()
    expect((await sinkRun(envelopeOf(effect), fakeDb(() => [{ gifts: JSON.stringify([GIFT]) }]))).answer).toEqual({ status: 'answered', ok: true, result: { gifts: [GIFT] } })
    expect((await sinkRun(envelopeOf(effect), fakeDb(() => [{ gifts: [] }]))).answer).toEqual({ status: 'answered', ok: true, result: { gifts: [] } })
  })

  it('retries what is not the function\'s answer, a database error and a deploy without the writer', async () => {
    const { effect } = giftRoom()
    for (const rows of [[], [{ gifts: null }], [{ gifts: '{' }], [{ gifts: { id: 'x' } }], [{ gifts: ['x'] }], [{ gifts: [[GIFT]] }], [{ gifts: Array.from({ length: 21 }, () => GIFT) }]]) {
      const { answer, logs } = await sinkRun(envelopeOf(effect), fakeDb(() => rows))
      expect(answer, JSON.stringify(rows).slice(0, 60)).toEqual({ status: 'retry', error: 'db-error' })
      expect(logs.at(-1)).toMatchObject({ outcome: 'retry', error: 'db-error', read: 'unreadable' })
    }
    const failing = await sinkRun(envelopeOf(effect), fakeDb(() => Object.assign(new Error('boom'), { code: '57014' })))
    expect(failing.answer).toEqual({ status: 'retry', error: 'db-error' })
    expect((await sinkRun(envelopeOf(effect), null)).answer).toEqual({ status: 'retry', error: 'db-unavailable' })
  })

  it('checks the envelope: the room of the effect is the room of its id', () => {
    const { effect } = giftRoom()
    const good = envelopeOf(effect)
    expect(parseRoomEffectEnvelope(good)).toEqual({ ok: true, envelope: { id: effect.id, seq: good.seq, attempt: 1, roomCode: 'ABC2345', effect: { kind: 'gift_sync', roomId: ROOM_ID } } })
    const otherRoom = { ...good, effect: { ...good.effect, roomId: '99999999-9999-4999-8999-999999999999' } }
    expect(parseRoomEffectEnvelope(otherRoom)).toMatchObject({ ok: false, error: 'bad-envelope' })
    expect(parseRoomEffectEnvelope({ ...good, effect: { ...good.effect, kind: 'name_reset' } })).toMatchObject({ ok: false })
  })
})
