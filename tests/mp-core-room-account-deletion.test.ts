// The deletion of an account in a Durable Object room (supabase/functions/_shared/mpCore/room.ts,
// deleteAccount; Phase 3, 5/7). Postgres queues the deletion for every room the account has a member
// row in, mp-api brings it to RoomDO (accountDeleted), and the room keeps nothing that names the
// account or that it wrote, while the game goes on for the others. The shell's part (the account
// kept out, its sockets closed) is in tests/mp-room-runtime.test.ts and tests/mp-room-sockets.test.ts.
import { describe, expect, it } from 'vitest'
import {
  ROOM_CHAT_RATE_WINDOW_MS,
  ROOM_DELETED_ACCOUNT_NAME,
  ROOM_NO_ACCOUNT,
  ROOM_ROUND_START_TIMEOUT_MS,
  isRoomAccountId,
  roomChatHistory,
  roomEventsSince,
  roomGiftNotices,
  roomSnapshot,
  type RoomLiveRoundInput,
  type RoomOutput,
} from '../supabase/functions/_shared/mpCore/room.ts'
import { ROOM_GIFT_UNKNOWN_NAME } from '../supabase/functions/_shared/roomGiftEvents.ts'
import { CONFIRM, T0, U, ack, confirmAll, fakeRound, lobbyOfThree, Room, type Who } from './mpRoomHarness'

const HUMANS: Who[] = ['creator', 'ana', 'bia']

function deleteAccount(room: Room, who: Who): RoomOutput {
  return room.input({ type: 'account_deleted', userId: U[who] })
}

function say(room: Room, who: Who, body: string): string {
  room.at(room.now - T0 + ROOM_CHAT_RATE_WINDOW_MS)
  const out = room.cmd(who, 'chat_send', { clientMessageId: `msg-${who}-${body}`.slice(0, 40).padEnd(8, '0'), body })
  expect(ack(out).ok).toBe(true)
  return room.state.chat.at(-1)!.id
}

// The text of the whole state: nothing in it may name or point at the deleted account.
function stateText(room: Room): string {
  return JSON.stringify(room.state)
}

// A round with names on every field that carries one (cleanLiveState of
// _shared/multiplayerLiveRound.ts), the lowest slot champion.
function namedRound(room: Room, input: RoomLiveRoundInput) {
  const result = fakeRound(room.h, input)
  if (!result.ok) return result
  const names = new Map<string, string>(input.players.map((player) => [player.id, player.displayName]))
  const state = result.liveState as Record<string, unknown>
  const fixtures = (state.fixtures as Record<string, unknown>[]).map((fixture) => ({
    ...fixture,
    homeName: names.get(fixture.homePlayerId as string),
    awayName: names.get(fixture.awayPlayerId as string),
  }))
  const scorer = (id: string) => ({ playerId: id, playerName: names.get(id), scorer: 'Atacante', goals: 1 })
  const ids = input.players.filter((player) => player.draftStatus === 'confirmed').map((player) => player.id)
  return {
    ok: true as const,
    liveState: {
      ...state,
      fixtures,
      bracket: [{ label: 'Final', fixtures: fixtures.map((fixture) => ({ ...fixture })), simulated: false }],
      scorers: ids.map(scorer),
      assists: ids.map((id) => ({ ...scorer(id), assists: 1 })),
      previousScorers: ids.map(scorer),
      championPlayerId: ids[0],
      championName: names.get(ids[0]),
      note: 'penaltis',
    },
  }
}

describe('mp room reducer: account deletion in the lobby', () => {
  it('takes the seat, the name, the lines, the reports, the connection and the log, with no seat_released', () => {
    const room = lobbyOfThree()
    const anaSeat = room.seat('ana')!.id
    const anaLine = say(room, 'ana', 'oi pessoal')
    const biaLine = say(room, 'bia', 'oi ana')
    room.cmd('bia', 'chat_report', { messageId: anaLine, reason: 'spam', reasonDetail: null })
    room.cmd('ana', 'chat_report', { messageId: biaLine, reason: 'spam', reasonDetail: null })
    expect(room.state.reports.map((report) => report.reporterUserId).sort()).toEqual([U.ana, U.bia].sort())
    const seqBefore = room.state.seq
    expect(stateText(room)).toContain(U.ana)

    const out = deleteAccount(room, 'ana')
    const seat = room.state.seats.find((entry) => entry.id === anaSeat)!
    expect(seat).toMatchObject({ userId: null, userKey: null, displayName: ROOM_DELETED_ACCOUNT_NAME, displayNames: null, draftStatus: 'left', isMember: false, isAdmin: false, isModerator: false })
    expect(room.state.chat.map((line) => line.id)).toEqual([biaLine])
    // Bia's report was on Ana's line, Ana's was hers: both go.
    expect(room.state.reports).toEqual([])
    expect(room.state.connections.map((connection) => connection.userId)).not.toContain(U.ana)
    // No seat_released: the member row went with the account.
    expect(out.effects).toEqual([])
    // The lines leave the clients; the seat event carries the new name.
    expect(out.events.map((event) => event.event)).toEqual(['chat', 'player'])
    expect(out.events[0].data).toEqual({ messages: [], removed: [anaLine] })
    expect(out.events[1].data.player).toMatchObject({ id: anaSeat, display_name: ROOM_DELETED_ACCOUNT_NAME, user_key: null, draft_status: 'left' })
    // The log starts again with these events: a client behind it reads a snapshot.
    expect(room.state.events.map((event) => event.seq)).toEqual(out.events.map((event) => event.seq))
    expect(room.state.events[0].seq).toBe(seqBefore + 1)
    expect(roomEventsSince(room.state, seqBefore - 1)).toBeNull()
    expect(roomEventsSince(room.state, seqBefore)).toEqual(out.events)
    expect(stateText(room)).not.toContain(U.ana)
    expect(stateText(room)).not.toContain('oi pessoal')
    expect(stateText(room)).not.toContain('"Ana"')
    expect(roomChatHistory(room.state).map((line) => line.id)).toEqual([biaLine])
    // The room goes on: Bia still talks, Carla takes a seat.
    say(room, 'bia', 'tchau')
    expect(ack(room.cmd('carla', 'join_seat', {})).ok).toBe(true)
  })

  it('moves the host off a deleted creator and never gives it back', () => {
    const room = lobbyOfThree()
    const creatorSeat = room.seat('creator')!.id
    expect(room.state.hostSeatId).toBe(creatorSeat)
    deleteAccount(room, 'creator')
    expect(room.state.creatorUserId).toBe(ROOM_NO_ACCOUNT)
    expect(room.state.hostSeatId).toBe(room.seat('ana')!.id)
    expect(room.state.hostReassignedAt).toBeNull()
    expect(stateText(room)).not.toContain(U.creator)
  })

  it('ends a lobby whose last human was deleted', () => {
    const room = new Room(4)
    room.connect('creator')
    const out = deleteAccount(room, 'creator')
    expect(room.state).toMatchObject({ status: 'finished', finishReason: 'abandoned', hostSeatId: null })
    expect(out.effects).toEqual([expect.objectContaining({ kind: 'room_status', status: 'finished', humanCount: 0, reason: 'abandoned' })])
  })

  it('forgets the bans, unbans, name reset and command records of the account', () => {
    const room = lobbyOfThree()
    say(room, 'ana', 'linha')
    expect(room.state.cmds.some((record) => record.userId === U.ana)).toBe(true)
    room.state.chatBans.push({ userId: U.ana, until: null, at: room.now })
    room.state.chatUnbans.push({ userId: U.ana, at: room.now }, { userId: U.bia, at: room.now })
    room.state.nameResets.push({ userId: U.ana, displayName: 'Jogador123', at: room.now })
    deleteAccount(room, 'ana')
    expect(room.state.chatBans).toEqual([])
    expect(room.state.chatUnbans).toEqual([{ userId: U.bia, at: expect.any(Number) }])
    expect(room.state.nameResets).toEqual([])
    expect(room.state.cmds.some((record) => record.userId === U.ana)).toBe(false)
    expect(stateText(room)).not.toContain(U.ana)
  })

  it('answers a ban or a name reset of the account that was waiting for mp-api without bringing it back', () => {
    const room = lobbyOfThree()
    room.connect('mod')
    room.cmd('mod', 'join_seat', {})
    const anaSeat = room.seat('ana')!.id
    const ban = room.cmd('mod', 'chat_moderate', { action: 'ban', targetPlayerId: anaSeat, banHours: 1, reason: 'spam' })
    const reset = room.cmd('mod', 'name_reset', { targetPlayerId: anaSeat, kind: 'display_name' })
    const banEffect = ban.effects.find((effect) => effect.kind === 'chat_moderate')!
    const resetEffect = reset.effects.find((effect) => effect.kind === 'name_reset')!
    deleteAccount(room, 'ana')
    expect(stateText(room)).not.toContain(U.ana)
    const banned = room.input({ type: 'effect_result', effectId: banEffect.id, ok: true, result: { bannedUntil: room.now + 3_600_000 } })
    expect(banned.acks).toEqual([{ socketId: 'socket-mod', id: expect.any(String), ok: true, result: {} }])
    const renamed = room.input({ type: 'effect_result', effectId: resetEffect.id, ok: true, result: { changed: true, displayName: 'Jogador0123456789abcdef' } })
    expect(renamed.acks).toEqual([{ socketId: 'socket-mod', id: expect.any(String), ok: true, result: { kind: 'display_name', displayName: 'Jogador0123456789abcdef' } }])
    expect(renamed.events).toEqual([])
    expect(room.state.chatBans).toEqual([])
    expect(room.state.nameResets).toEqual([])
    expect(stateText(room)).not.toContain(U.ana)
  })

  it('ignores an id that is not an account id, and changes nothing of another account', () => {
    const room = lobbyOfThree()
    const before = structuredClone(room.state)
    const out = room.input({ type: 'account_deleted', userId: `${U.ana}0` })
    expect(out.events).toEqual([])
    expect(room.state).toEqual(before)
    expect(isRoomAccountId(U.ana)).toBe(true)
    expect(isRoomAccountId('AAAAAAAA-2222-4222-8222-222222222202')).toBe(false)
    expect(isRoomAccountId(`${U.ana}0`)).toBe(false)
    expect(isRoomAccountId('not-an-id')).toBe(false)
    expect(isRoomAccountId(null)).toBe(false)
    // An account the room never saw: only the log starts again.
    const seq = room.state.seq
    const unknown = room.input({ type: 'account_deleted', userId: '33333333-3333-4333-8333-333333333333' })
    expect(unknown.events).toEqual([])
    expect(unknown.effects).toEqual([])
    expect({ ...room.state, events: [], eventBytes: 0 }).toEqual({ ...before, events: [], eventBytes: 0 })
    expect(room.state.seq).toBe(seq)
    expect(roomEventsSince(room.state, seq - 1)).toBeNull()
    expect(roomEventsSince(room.state, seq)).toEqual([])
  })

  it('refreshes a pending gift read so an old response cannot undo the scrub', () => {
    const room = lobbyOfThree()
    const pending = room.cmd('bia', 'gift_sync', {}).effects.find((effect) => effect.kind === 'gift_sync')!
    expect(pending).toBeDefined()
    deleteAccount(room, 'ana')
    const nextAt = room.state.giftSync?.dueAt
    expect(nextAt).toBeGreaterThan(room.now)
    expect(room.state.giftSync?.effectId).toBeNull()
    const gift = { id: '0123456789abcdef0123456789abcdef', at: room.now, tier: 'member' }
    room.input({ type: 'effect_result', effectId: pending.id, ok: true, result: { gifts: [{ ...gift, payerUserId: U.ana, recipientUserId: U.bia }] } })
    expect(room.state.gifts).toEqual([])
    const fresh = room.at(nextAt! - T0).alarm().effects.find((effect) => effect.kind === 'gift_sync')!
    expect(fresh.id).not.toBe(pending.id)
    room.input({ type: 'effect_result', effectId: fresh.id, ok: true, result: { gifts: [{ ...gift, payerUserId: null, recipientUserId: U.bia }] } })
    expect(room.state.gifts).toEqual([{ ...gift, payerUserId: null, recipientUserId: U.bia }])
  })

  it('a second delivery finds nothing to change', () => {
    const room = lobbyOfThree()
    say(room, 'ana', 'linha')
    deleteAccount(room, 'ana')
    const before = structuredClone(room.state)
    const again = deleteAccount(room, 'ana')
    expect(again.events).toEqual([])
    expect(again.effects).toEqual([])
    expect({ ...room.state, events: [], eventBytes: 0 }).toEqual({ ...before, events: [], eventBytes: 0 })
  })

  it('a repeat the shell marks (the account already kept out) that finds nothing keeps the log and sends nothing', () => {
    const room = lobbyOfThree()
    say(room, 'ana', 'linha')
    deleteAccount(room, 'ana')
    // The room moves on after the deletion: its log grows again.
    say(room, 'bia', 'segue o jogo')
    room.cmd('carla', 'join_seat', {})
    expect(room.state.events.length).toBeGreaterThan(1)
    const before = structuredClone(room.state)
    const seq = room.state.seq
    const again = room.input({ type: 'account_deleted', userId: U.ana, repeat: true })
    expect(again.events).toEqual([])
    expect(again.effects).toEqual([])
    expect(again.logs).toEqual([])
    // The whole state as it was: the log, its bytes and the sequence included.
    expect(room.state).toEqual(before)
    expect(roomEventsSince(room.state, before.events[0].seq - 1)).toEqual(before.events)
    expect(room.state.seq).toBe(seq)
    // The same input without the mark starts the log again (the first delivery's rule).
    room.input({ type: 'account_deleted', userId: U.ana })
    expect(room.state.events).toEqual([])
    expect(roomEventsSince(room.state, before.events[0].seq - 1)).toBeNull()
  })

  it('a repeat that still finds the account in the room forgets it all, as a first delivery does', () => {
    const room = lobbyOfThree()
    const anaLine = say(room, 'ana', 'linha')
    const seqBefore = room.state.seq
    const out = room.input({ type: 'account_deleted', userId: U.ana, repeat: true })
    expect(out.events.map((event) => event.event)).toEqual(['chat', 'player'])
    expect(out.events[0].data).toEqual({ messages: [], removed: [anaLine] })
    expect(stateText(room)).not.toContain(U.ana)
    expect(room.state.events.map((event) => event.seq)).toEqual(out.events.map((event) => event.seq))
    expect(roomEventsSince(room.state, seqBefore - 1)).toBeNull()
  })

  it('a repeat finds each kind of trace the account can leave on its own', () => {
    // One trace at a time, the rest of the room clean of the account: each is enough to scrub and
    // start the log again under `repeat`.
    const traces: Array<[string, (room: Room) => void]> = [
      ['seat', (room) => room.cmd('ana', 'join_seat', {})],
      ['connection', (room) => room.connect('ana')],
      ['chat line', (room) => {
        room.state.chat.push({ ...room.state.chat[0], id: 'line-ana', authorUserId: U.ana })
      }],
      ['report', (room) => {
        room.state.reports.push({ ...(room.state.reports[0] ?? {}), reporterUserId: U.ana, messageId: 'line-x' } as never)
      }],
      ['ban', (room) => { room.state.chatBans.push({ userId: U.ana } as never) }],
      ['unban', (room) => { room.state.chatUnbans.push({ userId: U.ana } as never) }],
      ['name reset', (room) => { room.state.nameResets.push({ userId: U.ana } as never) }],
      ['creator', (room) => { room.state.creatorUserId = U.ana }],
      ['command record', (room) => { room.state.cmds.push({ ...room.state.cmds[0], userId: U.ana }) }],
      ['pending target', (room) => { room.state.cmds.push({ ...room.state.cmds[0], userId: null, pending: { kind: 'chat_moderate', targetUserId: U.ana } as never }) }],
      ['gift payer', (room) => { room.state.gifts.push({ id: 'g1', at: 1, payerUserId: U.ana, recipientUserId: null, tier: 'member' } as never) }],
      ['gift recipient', (room) => { room.state.gifts.push({ id: 'g2', at: 1, payerUserId: null, recipientUserId: U.ana, tier: 'member' } as never) }],
    ]
    for (const [name, add] of traces) {
      const room = lobbyOfThree()
      say(room, 'bia', 'oi')
      room.input({ type: 'account_deleted', userId: U.ana })
      // A clean room has nothing of Ana: a marked repeat keeps its log.
      room.cmd('bia', 'chat_send', { clientMessageId: 'msg-bia-2x', body: 'de novo' })
      expect(room.state.events.length, name).toBeGreaterThan(0)
      room.state = structuredClone(room.state)
      add(room)
      expect(stateText(room), name).toContain(U.ana)
      const seq = room.state.seq
      room.input({ type: 'account_deleted', userId: U.ana, repeat: true })
      expect(stateText(room), name).not.toContain(U.ana)
      // The log holds only what this input sent.
      expect(room.state.events.every((event) => event.seq > seq), name).toBe(true)
      expect(roomEventsSince(room.state, seq - 1), name).toBeNull()
    }
  })
})

describe('mp room reducer: account deletion after the start', () => {
  function liveNamedRoom(): Room {
    const room = lobbyOfThree()
    room.h.liveResult = (input) => namedRound(room, input)
    confirmAll(room, HUMANS)
    room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
    expect(room.state.status).toBe('live')
    return room
  }

  it('gives the seat to a CPU with its XI and takes the name out of the round on the air', () => {
    const room = liveNamedRoom()
    const anaSeat = room.seat('ana')!.id
    const xiBefore = room.seat('ana')!.xi
    expect(JSON.stringify(room.state.live!.state)).toContain('"Ana"')
    const out = deleteAccount(room, 'ana')
    const seat = room.state.seats.find((entry) => entry.id === anaSeat)!
    expect(seat).toMatchObject({ isCpu: true, userId: null, userKey: null, displayName: ROOM_DELETED_ACCOUNT_NAME, draftStatus: 'confirmed', xi: xiBefore })
    expect(seat).not.toHaveProperty('formerUserId')
    const live = room.state.live!.state
    expect(JSON.stringify(live)).not.toContain('"Ana"')
    const fixtures = live.fixtures as Record<string, unknown>[]
    const anaFixture = fixtures.find((fixture) => fixture.homePlayerId === anaSeat || fixture.awayPlayerId === anaSeat)!
    expect(anaFixture.homePlayerId === anaSeat ? anaFixture.homeName : anaFixture.awayName).toBe(ROOM_DELETED_ACCOUNT_NAME)
    // The other names stay; notes are no names.
    expect(JSON.stringify(live)).toContain('"Creator"')
    expect(JSON.stringify(live)).toContain('"Bia"')
    expect(live.note).toBe('penaltis')
    for (const key of ['scorers', 'assists', 'previousScorers']) {
      const row = (live[key] as Record<string, unknown>[]).find((entry) => entry.playerId === anaSeat)!
      expect(row.playerName).toBe(ROOM_DELETED_ACCOUNT_NAME)
    }
    // The round goes out again with the new names, for the clients that hold it.
    const round = out.events.find((event) => event.event === 'round')!
    expect(round.data).toEqual({ round: 1, liveState: roomSnapshot(room.state, null, room.now).room.live_state })
    expect(room.state.status).toBe('live')
    expect(stateText(room)).not.toContain(U.ana)
    expect(stateText(room)).not.toContain('"Ana"')
    // The next round is built with the new name: past the ready window the room waits in `ready`,
    // and the host kicks round 2 off.
    room.at(ROOM_ROUND_START_TIMEOUT_MS + 10 * 60_000).alarm()
    expect(room.state).toMatchObject({ status: 'ready', currentRound: 1 })
    expect(ack(room.cmd('creator', 'ready', { round: 2 })).ok).toBe(true)
    expect(room.state).toMatchObject({ status: 'live', currentRound: 2 })
    const next = room.h.liveCalls.at(-1)!
    expect(next.players.find((player) => player.id === anaSeat)).toMatchObject({ displayName: ROOM_DELETED_ACCOUNT_NAME, isCpu: true })
  })

  it('renames the champion of a finished room and the seat a CPU took over after a leave', () => {
    const room = liveNamedRoom()
    const anaSeat = room.seat('ana')!.id
    // Ana gave her seat up during the round: a CPU keeps her XI and, until now, her name.
    room.cmd('ana', 'leave', {})
    expect(room.state.seats.find((entry) => entry.id === anaSeat)).toMatchObject({ isCpu: true, userId: null, displayName: 'Ana', formerUserId: U.ana })
    // The creator's account goes; the champion of the round was the creator.
    const creatorSeat = room.seat('creator')!.id
    expect(room.state.live!.state.championPlayerId).toBe(creatorSeat)
    deleteAccount(room, 'creator')
    expect(room.state.live!.state.championName).toBe(ROOM_DELETED_ACCOUNT_NAME)
    deleteAccount(room, 'ana')
    const cpu = room.state.seats.find((entry) => entry.id === anaSeat)!
    expect(cpu).toMatchObject({ isCpu: true, displayName: ROOM_DELETED_ACCOUNT_NAME })
    expect(cpu).not.toHaveProperty('formerUserId')
    expect(stateText(room)).not.toContain(U.ana)
    expect(stateText(room)).not.toContain('"Ana"')
    expect(stateText(room)).not.toContain(U.creator)
    expect(stateText(room)).not.toContain('"Creator"')
  })

  it('scrubs a finished room: seats keep the result with no account, the gifts keep no account', () => {
    const room = lobbyOfThree()
    room.h.liveResult = (input) => namedRound(room, input)
    room.h.rounds = 1
    confirmAll(room, HUMANS)
    room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
    say(room, 'ana', 'boa sorte')
    room.at(ROOM_ROUND_START_TIMEOUT_MS + 10 * 60_000).cmd('bia', 'ready', { round: 1 })
    expect(room.state.status).toBe('finished')
    room.state.gifts.push({ id: '0123456789abcdef0123456789abcdef', at: room.now, payerUserId: U.ana, recipientUserId: U.bia, tier: 'member' })
    room.state.gifts.push({ id: 'fedcba9876543210fedcba9876543210', at: room.now, payerUserId: U.bia, recipientUserId: U.ana, tier: 'member' })
    expect(roomGiftNotices(room.state).map((gift) => [gift.payerName, gift.recipientName])).toEqual([['Ana', 'Bia'], ['Bia', 'Ana']])
    const anaSeat = room.seat('ana')!.id
    const out = deleteAccount(room, 'ana')
    const seat = room.state.seats.find((entry) => entry.id === anaSeat)!
    expect(seat).toMatchObject({ userId: null, displayName: ROOM_DELETED_ACCOUNT_NAME, draftStatus: 'confirmed', isCpu: false })
    expect(room.state.status).toBe('finished')
    expect(room.state.gifts.map((gift) => [gift.payerUserId, gift.recipientUserId])).toEqual([[null, U.bia], [U.bia, null]])
    expect(roomGiftNotices(room.state).map((gift) => [gift.payerName, gift.recipientName])).toEqual([[ROOM_GIFT_UNKNOWN_NAME, 'Bia'], ['Bia', ROOM_GIFT_UNKNOWN_NAME]])
    expect(out.events.map((event) => event.event)).toEqual(['chat', 'round', 'player', 'gift'])
    expect(out.effects).toEqual([])
    expect(stateText(room)).not.toContain(U.ana)
    expect(stateText(room)).not.toContain('"Ana"')
    expect(stateText(room)).not.toContain('boa sorte')
  })

  it('lets the draft go on without the deleted seat', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    room.cmd('creator', 'confirm_draft', CONFIRM)
    room.cmd('bia', 'confirm_draft', CONFIRM)
    expect(room.state.status).toBe('drafting')
    // Ana never confirmed: her seat has the fallback XI of the start, so a CPU takes it.
    deleteAccount(room, 'ana')
    expect(room.state.status).toBe('ready')
    expect(stateText(room)).not.toContain(U.ana)
  })
})
