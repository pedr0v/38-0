// The effect sink of mp-api, part 3 (workers/mp-api/src/roomChat.ts; issue #1, Phase 3, 4/7): the check
// of the two chat effects, the statement each one runs, and what each answer of the database becomes
// for the room, end to end with the reducer: the effect the room builds, the envelope mp-api reads,
// the answer the room applies. The two functions themselves run against Postgres as mp_api_writer in
// tests/deno/mpRoomChatDb.ts (db:verify); here the database is a fake.
import { describe, expect, it } from 'vitest'
import { ROOM_CHAT_RATE_WINDOW_MS, type RoomEffect, type RoomOutput } from '../supabase/functions/_shared/mpCore/room.ts'
import { applyRoomEffect, parseRoomEffectEnvelope, type EffectDb, type RoomEffectAnswer } from '../workers/mp-api/src/roomEffects'
import { CHAT_MODERATE_SQL, CHAT_REPORT_SQL } from '../workers/mp-api/src/roomChat'
import { roomDeliveryOf, type RoomDelivery } from '../workers/mp-rooms/src/roomRuntime'
import { ROOM_ID, Room, T0, U, ack, lobbyOfThree } from './mpRoomHarness'

type Query = { text: string; params: unknown[] }

function fakeDb(answer: (query: Query) => Record<string, unknown>[] | Error) {
  const queries: Query[] = []
  const openDb = (): EffectDb => ({
    sql: {
      unsafe: async (text: string, params: unknown[] = []) => {
        queries.push({ text, params })
        const out = answer({ text, params })
        if (out instanceof Error) throw out
        return out
      },
      begin: async () => { throw new Error('a chat effect opened a transaction') },
    },
    close: async () => {},
  })
  return { openDb, queries }
}

// The envelope the room's outbox sends for an effect (roomOutbox.ts: id, sequence, attempt, code).
function envelopeOf(effect: RoomEffect, attempt = 1) {
  const seq = Number(effect.id.slice(effect.id.lastIndexOf(':') + 1))
  return { id: effect.id, seq, kind: effect.kind, attempt, roomCode: 'ABC2345', effect: JSON.parse(JSON.stringify(effect)) as Record<string, unknown> }
}

async function sinkRun(envelope: unknown, db: ReturnType<typeof fakeDb> | null, now?: number) {
  const logs: Record<string, unknown>[] = []
  // mp-api's clock: the room's own time unless a test moves it (the window of a moderation's `at`).
  const at = (envelope as { effect?: { at?: unknown } } | null)?.effect?.at
  const clock = now ?? (typeof at === 'number' ? at : Date.now())
  const answer: RoomEffectAnswer = await applyRoomEffect(envelope, { openDb: db ? db.openDb : () => null, log: (line) => logs.push(line), now: () => clock })
  // What the room reads: mp-api's answer is a RoomDelivery, and it survives the room's own check.
  const delivery: RoomDelivery = answer
  expect(roomDeliveryOf(JSON.parse(JSON.stringify(answer)))).toEqual(delivery)
  return { answer, logs }
}

// The room applies an answered delivery as an effect_result (roomRuntime.ts, #answer).
function deliver(room: Room, effectId: string, answer: RoomEffectAnswer): RoomOutput {
  if (answer.status !== 'answered') throw new Error('a retry is not applied to the room')
  return room.input({ type: 'effect_result', effectId, ok: answer.ok, ...('error' in answer ? { error: answer.error } : {}), ...('result' in answer && answer.result ? { result: answer.result } : {}) })
}

function roomWithLines(count: number): Room {
  const room = lobbyOfThree()
  for (let index = 0; index < count; index += 1) {
    room.at(index * ROOM_CHAT_RATE_WINDOW_MS).cmd(index % 2 ? 'ana' : 'bia', 'chat_send', { clientMessageId: `msg-line-${String(index).padStart(4, '0')}`, body: `linha ${index}` })
  }
  return room
}

function moderatedRoom(): Room {
  const room = new Room(6)
  room.connect('creator')
  for (const who of ['ana', 'bia', 'mod'] as const) {
    room.connect(who)
    room.cmd(who, 'join_seat', {})
  }
  room.cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00000001', body: 'xingamento' })
  room.cmd('bia', 'chat_send', { clientMessageId: 'msg-bia-00000001', body: 'para com isso' })
  return room
}

function reportOf(room: Room) {
  const out = room.cmd('creator', 'chat_report', { messageId: room.state.chat[3].id, reason: 'spam', reasonDetail: 'flood' })
  const effect = out.effects.find((entry) => entry.kind === 'chat_report')
  if (!effect) throw new Error('no report effect')
  return effect
}

function moderationOf(room: Room, args: Record<string, unknown> = { banHours: 2, reason: 'ofensas' }, who: 'mod' | 'admin' = 'mod') {
  if (who === 'admin') room.connect('admin')
  const out = room.cmd(who, 'chat_moderate', { targetPlayerId: room.seat('ana')!.id, ...args } as never)
  const effect = out.effects.find((entry) => entry.kind === 'chat_moderate')
  if (!effect) throw new Error(`no moderation effect: ${JSON.stringify(out.acks)}`)
  return effect
}

describe('chat effect envelope', () => {
  it('reads the report and the moderation the reducer builds, and keeps only the known keys', () => {
    const room = roomWithLines(6)
    const report = reportOf(room)
    const parsed = parseRoomEffectEnvelope({ ...envelopeOf(report), effect: { ...envelopeOf(report).effect, extra: 'x' } })
    expect(parsed).toMatchObject({ ok: true, envelope: { id: report.id, effect: { kind: 'chat_report', roomId: ROOM_ID, reporterUserId: U.creator, reason: 'spam', reasonDetail: 'flood' } } })
    if (!parsed.ok || parsed.envelope.effect.kind !== 'chat_report') throw new Error('not parsed')
    expect(parsed.envelope.effect.message).toMatchObject({ authorUserId: U.ana, body: 'linha 3', displayName: 'Ana' })
    expect(parsed.envelope.effect.context).toHaveLength(6)
    expect(Object.keys(parsed.envelope.effect.context[0]).sort()).toEqual(['body', 'created_at', 'display_name'])
    // The names a report stores are cleaned as reportChatMessage cleans them (cleanName).
    const spaced = envelopeOf(report)
    spaced.effect.message = { ...(spaced.effect.message as Record<string, unknown>), displayName: '  Ana    Maria  ' }
    spaced.effect.context = [{ display_name: ' Bia   Lu ', body: 'oi', created_at: '2026-11-27T10:00:00.000Z' }]
    const cleaned = parseRoomEffectEnvelope(spaced)
    if (!cleaned.ok || cleaned.envelope.effect.kind !== 'chat_report') throw new Error('not parsed')
    expect([cleaned.envelope.effect.message.displayName, cleaned.envelope.effect.context[0].display_name]).toEqual(['Ana Maria', 'Bia Lu'])

    const moderation = moderationOf(moderatedRoom())
    const effect = { ...envelopeOf(moderation).effect }
    effect.context = (effect.context as Record<string, unknown>[]).map((line) => ({ ...line, email: 'x@example.test' }))
    const read = parseRoomEffectEnvelope({ ...envelopeOf(moderation), effect })
    if (!read.ok || read.envelope.effect.kind !== 'chat_moderate') throw new Error('not parsed')
    expect(read.envelope.effect).toMatchObject({ actorUserId: U.mod, actorRole: 'moderator', targetUserId: U.ana, action: 'ban', banHours: 2, permanent: false, reason: 'ofensas' })
    // When the room took the command: the reducer's clock.
    expect(moderation).toMatchObject({ at: T0 })
    expect(read.envelope.effect.at).toBe(T0)
    expect(read.envelope.effect.context.map((line) => [line.body, line.is_target])).toEqual([['xingamento', true], ['para com isso', false]])
    expect(Object.keys(read.envelope.effect.context[0]).sort()).toEqual(['body', 'created_at', 'display_name', 'is_target'])
  })

  it('refuses what the reducer never sends', () => {
    const report = envelopeOf(reportOf(roomWithLines(6)))
    const moderation = envelopeOf(moderationOf(moderatedRoom()))
    const withEffect = (envelope: ReturnType<typeof envelopeOf>, change: Record<string, unknown>) => ({ ...envelope, effect: { ...envelope.effect, ...change } })
    const message = report.effect.message as Record<string, unknown>
    const line = (report.effect.context as Record<string, unknown>[])[0]
    const bad = [
      withEffect(report, { reporterUserId: 'Ana' }),
      withEffect(report, { reason: 'rude' }),
      withEffect(report, { reasonDetail: 'x'.repeat(121) }),
      withEffect(report, { message: { ...message, body: 'x'.repeat(181) } }),
      withEffect(report, { message: { ...message, id: 'line-1' } }),
      withEffect(report, { message: { ...message, authorUserId: 'someone' } }),
      withEffect(report, { message: { ...message, createdAt: '2026-11-27' } }),
      withEffect(report, { context: Array.from({ length: 21 }, () => line) }),
      withEffect(report, { context: [{ ...line, created_at: 'ontem' }] }),
      withEffect(report, { context: [{ ...line, body: 7 }] }),
      withEffect(moderation, { actorRole: 'owner' }),
      withEffect(moderation, { action: 'kick' }),
      withEffect(moderation, { banHours: 0 }),
      withEffect(moderation, { banHours: 87_601 }),
      withEffect(moderation, { banHours: Number.NaN }),
      withEffect(moderation, { banHours: 2, permanent: true }),
      withEffect(moderation, { banHours: null, permanent: false }),
      withEffect(moderation, { action: 'unban', banHours: 2, permanent: false }),
      withEffect(moderation, { action: 'unban', banHours: null, permanent: true }),
      withEffect(moderation, { reason: 'x'.repeat(201) }),
      withEffect(moderation, { targetSeatId: 'seat-1' }),
      withEffect(moderation, { context: Array.from({ length: 41 }, () => ({ ...line, is_target: false })) }),
      withEffect(moderation, { context: [line] }),
      withEffect(moderation, { at: undefined }),
      withEffect(moderation, { at: String(T0) }),
      withEffect(moderation, { at: T0 + 0.5 }),
      withEffect(moderation, { at: 0 }),
    ]
    for (const [index, value] of bad.entries()) {
      expect(parseRoomEffectEnvelope(value), `case ${index}`).toMatchObject({ ok: false, error: 'bad-envelope' })
    }
    // 180 characters of two UTF-16 units each are 180 characters (char_length in Postgres).
    expect(parseRoomEffectEnvelope(withEffect(report, { message: { ...message, body: '😀'.repeat(180) } })).ok).toBe(true)
    expect(parseRoomEffectEnvelope(withEffect(moderation, { action: 'unban', banHours: null, permanent: false })).ok).toBe(true)
    expect(parseRoomEffectEnvelope(withEffect(moderation, { banHours: null, permanent: true })).ok).toBe(true)
  })
})

describe('chat effects through the sink and back to the room', () => {
  it('a report: one statement with the line and its context; filed and repeated answer ok, the room acks ok', async () => {
    const room = roomWithLines(6)
    const report = reportOf(room)
    const db = fakeDb(() => [{ outcome: 'filed' }])
    const { answer, logs } = await sinkRun(envelopeOf(report), db)
    expect(answer).toEqual({ status: 'answered', ok: true })
    expect(db.queries).toHaveLength(1)
    expect(db.queries[0].text).toBe(CHAT_REPORT_SQL)
    const params = db.queries[0].params
    const line = room.state.chat[3]
    expect(params.slice(0, 8)).toEqual([ROOM_ID, U.creator, line.id, U.ana, line.seatId, 'Ana', 'linha 3', String(line.createdAt)])
    expect(JSON.parse(params[8] as string)).toHaveLength(6)
    expect(params.slice(9)).toEqual(['spam', 'flood'])
    expect(logs).toEqual([{ evt: 'mp-room-effect', effectId: report.id, kind: 'chat_report', seq: expect.any(Number), attempt: 1, outcome: 'filed' }])
    expect(ack(deliver(room, report.id, answer))).toMatchObject({ ok: true, result: {} })

    const repeated = await sinkRun(envelopeOf(report, 2), fakeDb(() => [{ outcome: 'repeated' }]))
    expect(repeated.answer).toEqual({ status: 'answered', ok: true })
  })

  it('a report over the limit of the account is refused with the code the room uses; the room lets it be sent again', async () => {
    const room = roomWithLines(6)
    const report = reportOf(room)
    const { answer } = await sinkRun(envelopeOf(report), fakeDb(() => [{ outcome: 'rate-limited' }]))
    expect(answer).toEqual({ status: 'answered', ok: false, error: 'report-rate-limited' })
    expect(ack(deliver(room, report.id, answer))).toMatchObject({ ok: false, error: 'report-rate-limited' })
    expect(room.cmd('creator', 'chat_report', { messageId: room.state.chat[3].id, reason: 'spam' }).effects).toHaveLength(1)
  })

  it('a moderation: the ban\'s end the database wrote reaches the room, which refuses the target\'s next line until then', async () => {
    const room = moderatedRoom()
    const moderation = moderationOf(room)
    const until = room.now + 2 * 60 * 60 * 1000 + 17
    const db = fakeDb(() => [{ outcome: 'banned', banned_until_ms: String(until) }])
    const { answer, logs } = await sinkRun(envelopeOf(moderation), db)
    expect(answer).toEqual({ status: 'answered', ok: true, result: { bannedUntil: until } })
    expect(db.queries[0].text).toBe(CHAT_MODERATE_SQL)
    const seq = Number(moderation.id.split(':')[1])
    expect(db.queries[0].params.slice(0, 12)).toEqual([moderation.id, ROOM_ID, String(seq), String(T0), U.mod, 'moderator', U.ana, room.seat('ana')!.id, 'ban', '2', 'false', 'ofensas'])
    expect(logs.map((line) => line.outcome)).toEqual(['banned'])
    expect(ack(deliver(room, moderation.id, answer))).toMatchObject({ ok: true, result: { bannedUntil: new Date(until).toISOString() } })
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00000002', body: 'de novo' })).error).toMatch(/^chat_banned|chat-banned/)
  })

  it('a permanent ban answers null; an unban answers ok and lifts the ban in the room', async () => {
    const room = moderatedRoom()
    const ban = moderationOf(room, { permanent: true })
    const banned = await sinkRun(envelopeOf(ban), fakeDb(() => [{ outcome: 'banned', banned_until_ms: null }]))
    expect(banned.answer).toEqual({ status: 'answered', ok: true, result: { bannedUntil: null } })
    expect(ack(deliver(room, ban.id, banned.answer))).toMatchObject({ ok: true, result: { bannedUntil: null } })
    const unban = moderationOf(room, { unban: true })
    const db = fakeDb(() => [{ outcome: 'unbanned', banned_until_ms: null }])
    const lifted = await sinkRun(envelopeOf(unban), db)
    expect(db.queries[0].params.slice(8, 11)).toEqual(['unban', null, 'false'])
    expect(lifted.answer).toEqual({ status: 'answered', ok: true })
    expect(ack(deliver(room, unban.id, lifted.answer))).toMatchObject({ ok: true })
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00000003', body: 'voltei' })).ok).toBe(true)
  })

  it('a ban that ran out on its way answers the ban that stands: the room does not start it again', async () => {
    const room = moderatedRoom()
    const moderation = moderationOf(room)
    // Delivered three hours later: the two-hour ban asked at T0 is over, no ban stands.
    const ended = T0 + 2 * 60 * 60 * 1000
    room.at(3 * 60 * 60 * 1000)
    const { answer, logs } = await sinkRun(envelopeOf(moderation), fakeDb(() => [{ outcome: 'expired', banned_until_ms: String(ended) }]), T0 + 60 * 60 * 1000)
    expect(answer).toEqual({ status: 'answered', ok: true, result: { bannedUntil: ended } })
    expect(logs.map((line) => line.outcome)).toEqual(['expired'])
    deliver(room, moderation.id, answer)
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00000004', body: 'livre' })).ok).toBe(true)
    // A permanent ban stands: the room hears it.
    const second = moderatedRoom()
    const again = moderationOf(second)
    const standing = await sinkRun(envelopeOf(again), fakeDb(() => [{ outcome: 'expired', banned_until_ms: null }]))
    expect(standing.answer).toEqual({ status: 'answered', ok: true, result: { bannedUntil: null } })
    // No readable end: retried, never applied as a fresh ban in the room.
    const unread = await sinkRun(envelopeOf(again), fakeDb(() => [{ outcome: 'expired', banned_until_ms: 'soon' }]))
    expect(unread.answer).toEqual({ status: 'retry', error: 'db-error' })
  })

  it('a moderation taken more than 65 minutes ago or over a minute ahead of mp-api is refused before the database', async () => {
    const room = moderatedRoom()
    const moderation = moderationOf(room)
    const minute = 60 * 1000
    for (const [now, refused] of [
      [T0 + 65 * minute, false],
      [T0 + 65 * minute + 1, true],
      [T0 - minute, false],
      [T0 - minute - 1, true],
    ] as const) {
      const db = fakeDb(() => [{ outcome: 'banned', banned_until_ms: String(T0 + 2 * 60 * minute) }])
      const { answer, logs } = await sinkRun(envelopeOf(moderation), db, now)
      if (refused) {
        expect(answer, String(now - T0)).toEqual({ status: 'answered', ok: false, error: 'chat-moderation-stale' })
        expect(db.queries, String(now - T0)).toHaveLength(0)
        expect(logs.map((line) => line.outcome)).toEqual(['stale'])
      } else {
        expect(answer.status === 'answered' && answer.ok, String(now - T0)).toBe(true)
      }
    }
    const { answer } = await sinkRun(envelopeOf(moderation), fakeDb(() => []), T0 + 2 * 60 * minute)
    expect(ack(deliver(room, moderation.id, answer))).toMatchObject({ ok: false, error: 'chat-moderation-stale' })
  })

  it('each refusal of the database is the room\'s code, and the room acks the moderator with it', async () => {
    for (const [outcome, error] of [
      ['forbidden', 'forbidden'],
      ['protected-target', 'chat-moderation-protected-target'],
      ['invalid-target', 'invalid-chat-ban-target'],
      ['superseded', 'chat-moderation-superseded'],
    ] as const) {
      const room = moderatedRoom()
      const moderation = moderationOf(room)
      const { answer } = await sinkRun(envelopeOf(moderation), fakeDb(() => [{ outcome, banned_until_ms: null }]))
      expect(answer, outcome).toEqual({ status: 'answered', ok: false, error })
      expect(ack(deliver(room, moderation.id, answer)), outcome).toMatchObject({ ok: false, error })
    }
  })

  it('the admin\'s moderation names its role; the database decides it (the role only picks the check)', async () => {
    const room = moderatedRoom()
    const moderation = moderationOf(room, { banHours: 1 }, 'admin')
    const db = fakeDb(() => [{ outcome: 'forbidden', banned_until_ms: null }])
    const { answer } = await sinkRun(envelopeOf(moderation), db)
    expect(db.queries[0].params[5]).toBe('admin')
    expect(answer).toEqual({ status: 'answered', ok: false, error: 'forbidden' })
  })

  it('no directory row, a member row on its way, an unknown answer or a database error: retry, never ok:false', async () => {
    const room = moderatedRoom()
    const moderation = envelopeOf(moderationOf(room))
    const report = envelopeOf(reportOf(roomWithLines(6)))
    const cases: [unknown, Record<string, unknown>[] | Error, string][] = [
      [moderation, [{ outcome: 'room-not-in-directory', banned_until_ms: null }], 'room-not-in-directory'],
      [moderation, [{ outcome: 'member-pending', banned_until_ms: null }], 'member-pending'],
      [moderation, [{ outcome: 'something-else' }], 'db-error'],
      [moderation, [], 'db-error'],
      [report, [{ outcome: 'room-not-in-directory' }], 'room-not-in-directory'],
      [report, [{ outcome: 'nope' }], 'db-error'],
      [report, Object.assign(new Error(`detail with ${U.ana} linha 3`), { name: 'PostgresError', code: '57014' }), 'db-error'],
    ]
    for (const [envelope, rows, error] of cases) {
      const { answer, logs } = await sinkRun(envelope, fakeDb(() => rows))
      expect(answer, error).toEqual({ status: 'retry', error })
      expect(logs[0]).toMatchObject({ outcome: 'retry', error })
    }
    expect((await sinkRun(moderation, null)).answer).toEqual({ status: 'retry', error: 'db-unavailable' })
  })

  it('a ban whose end is not readable is still applied; the room keeps what the moderator asked', async () => {
    const room = moderatedRoom()
    const moderation = moderationOf(room)
    const { answer } = await sinkRun(envelopeOf(moderation), fakeDb(() => [{ outcome: 'banned', banned_until_ms: 'soon' }]))
    expect(answer).toEqual({ status: 'answered', ok: true })
    expect(ack(deliver(room, moderation.id, answer))).toMatchObject({ ok: true, result: { bannedUntil: new Date(room.now + 2 * 60 * 60 * 1000).toISOString() } })
  })

  it('logs carry no account id, seat id, name, chat text, reason or database message', async () => {
    const room = moderatedRoom()
    const moderation = envelopeOf(moderationOf(room))
    const report = envelopeOf(reportOf(roomWithLines(6)))
    const lines: Record<string, unknown>[] = []
    for (const [envelope, rows] of [
      [moderation, [{ outcome: 'banned', banned_until_ms: '1795000000000' }]],
      [moderation, [{ outcome: 'protected-target' }]],
      [report, [{ outcome: 'filed' }]],
      [report, Object.assign(new Error(`relation detail with ${U.creator} linha 3`), { name: 'PostgresError', code: '23505' })],
    ] as const) {
      const { logs } = await sinkRun(envelope, fakeDb(() => rows as never))
      lines.push(...logs)
    }
    const text = JSON.stringify(lines)
    for (const secret of [...Object.values(U), room.seat('ana')!.id, 'Ana', 'Bia', 'xingamento', 'linha', 'ofensas', 'flood', 'ABC2345', 'relation detail']) {
      expect(text).not.toContain(secret)
    }
  })
})
