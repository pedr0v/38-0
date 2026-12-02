// The pure room reducer (supabase/functions/_shared/mpCore/room.ts), Phase 3 (2/7), first part:
// lobby, seats, presence, host, the start of the draft, round speed and chat. Each rule is
// compared with the legacy code it ports (the line references are in the module). The draft and
// the live rounds are in tests/mp-core-room-rounds.test.ts; the driver is tests/mpRoomHarness.ts.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MP_CHAT_BODY_MAX,
  MP_UNSUPPORTED_OP_ERROR,
  encodeServerMessage,
  parseClientMessage,
  type MpServerMessage,
} from '../supabase/functions/_shared/mpCore/protocol.ts'
import {
  ROOM_AUTO_START_RETRY_MS,
  ROOM_CHAT_BUFFER_MAX,
  ROOM_CHAT_HISTORY_MAX,
  ROOM_CHAT_RATE_WINDOW_MS,
  ROOM_CHAT_UNBANS_MAX,
  ROOM_CMD_IDS_MAX,
  ROOM_DRAFT_TIMEOUT_MS,
  ROOM_EFFECT_TIMEOUT_MS,
  ROOM_EVENT_LOG_BYTES_MAX,
  ROOM_EVENT_LOG_MAX,
  ROOM_FORMATION_IDS,
  ROOM_GIFT_SYNC_MIN_MS,
  ROOM_GIFTS_MAX,
  ROOM_HOST_RETURN_GRACE_MS,
  ROOM_IDLE_BEAT_LAG_MS,
  ROOM_IDLE_EVICTED_BEAT_LAG_MS,
  ROOM_IDLE_EVICTION_MS,
  ROOM_LIFETIME_MS,
  ROOM_LOBBY_ONLINE_MS,
  ROOM_LOBBY_TIMEOUT_MS,
  ROOM_NAME_RESET_KEEP_MS,
  ROOM_NAME_RESET_TICKET_MARGIN_MS,
  ROOM_NAME_RESETS_MAX,
  ROOM_PENDING_KEEP_MS,
  ROOM_PENDING_MODERATION_RESERVE,
  ROOM_PENDING_PER_USER_MAX,
  ROOM_PENDING_ROOM_MAX,
  ROOM_REPORTS_MAX,
  ROOM_STALE_MS,
  ROOM_STATE_BYTES_BUDGET,
  createRoom,
  reduceRoom,
  roomChatHistory,
  roomDeadline,
  roomEventsSince,
  roomGiftNotices,
  roomSnapshot,
  seatPresence,
  type RoomActor,
  type RoomAutoDraftResult,
  type RoomInput,
  roomAccountAuthChanges,
  type RoomAccountState,
} from '../supabase/functions/_shared/mpCore/room.ts'
import { MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS } from '../supabase/functions/_shared/multiplayerDraftDeadline.ts'

import {
  ROOM_TICKET_CLOCK_SKEW_MS,
  ROOM_TICKET_EXPIRY_GRACE_MS,
  ROOM_TICKET_MAX_LIFETIME_MS,
  roomActorFromClaims,
  type RoomTicketClaims,
} from '../supabase/functions/_shared/mpCore/roomTicket.ts'
import { publicRoomGiftEvents, roomGiftSeatNames, ROOM_GIFT_EVENT_LIMIT } from '../supabase/functions/_shared/roomGiftEvents.ts'
import { ROOM_ID, T0, U, ack, actor, confirmAll, harness, lobbyOfThree, Room, xi, type Who } from './mpRoomHarness'

const rootDir = resolve(import.meta.dirname, '..')
const legacy = readFileSync(resolve(rootDir, 'supabase/functions/multiplayer-room/index.ts'), 'utf8')


describe('mp room reducer: constants mirror the legacy code', () => {
  it('keeps the legacy presence, lobby, chat and formation values', () => {
    expect(legacy).toContain('const LOBBY_READY_PRESENCE_MS = 90 * 1000')
    expect(ROOM_LOBBY_ONLINE_MS).toBe(90_000)
    expect(legacy).toContain('const PRESENCE_TIMEOUT_MS = 3 * 60 * 1000')
    expect(ROOM_STALE_MS).toBe(180_000)
    expect(legacy).toContain('const IDLE_EVICTION_MS = 10 * 60 * 1000')
    expect(ROOM_IDLE_EVICTION_MS).toBe(600_000)
    expect(legacy).toContain('const DEFAULT_LOBBY_TIMEOUT_MS = 5 * 60 * 1000')
    expect(ROOM_LOBBY_TIMEOUT_MS).toBe(300_000)
    expect(legacy).toContain('const HOST_RETURN_GRACE_MS = 2 * 60 * 1000')
    expect(ROOM_HOST_RETURN_GRACE_MS).toBe(120_000)
    expect(legacy).toContain('const CHAT_HISTORY_LIMIT = 50')
    expect(ROOM_CHAT_HISTORY_MAX).toBe(50)
    expect(legacy).toContain("const VALID_FORMATION_IDS = new Set(['4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4', '4-3-2-1', '5-3-2', '5-4-1', '3-4-3'])")
    expect(ROOM_FORMATION_IDS).toEqual(['4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4', '4-3-2-1', '5-3-2', '5-4-1', '3-4-3'])
    const chatSql = readFileSync(resolve(rootDir, 'supabase/migrations/0237_chat_message_author.sql'), 'utf8')
    expect(chatSql).toContain("created_at > p_now - interval '10 seconds'")
    expect(ROOM_CHAT_RATE_WINDOW_MS).toBe(10_000)
  })
})

describe('mp room reducer: creation and seats', () => {
  it('seats the creator in slot 1 as host, with the legacy default settings and no event', () => {
    const room = new Room(4)
    const [out] = room.outputs
    expect(out.events).toEqual([])
    expect(room.state.status).toBe('lobby')
    expect(room.state.seats).toHaveLength(1)
    expect(room.state.seats[0]).toMatchObject({ slot: 1, userId: U.creator, draftStatus: 'joined', formationId: '4-3-3', isMember: true })
    expect(room.state.hostSeatId).toBe(room.state.seats[0].id)
    expect(room.state.settings).toEqual({ roundSpeed: 'fast', stars: false, playStyle: null, encyclopedia: false, memberRoom: false })
    expect(out.effects).toEqual([{ id: `${ROOM_ID}:1`, kind: 'seat_claimed', roomId: ROOM_ID, userId: U.creator, seatId: room.state.seats[0].id }])
  })

  it('refuses a room the caller built wrong', () => {
    const h = harness()
    const base = { id: ROOM_ID, code: 'ABC2345', visibility: 'public' as const, competition: 'x', league: 'x', mode: 'x', capacity: 4, seed: 1, engineVersion: 8, settings: {}, creator: actor('creator') }
    expect(() => createRoom({ ...base, capacity: 1 }, T0, h.deps)).toThrow('capacity')
    expect(() => createRoom({ ...base, code: 'abc' }, T0, h.deps)).toThrow('code')
    expect(() => createRoom({ ...base, creator: actor(null) }, T0, h.deps)).toThrow('account')
    expect(() => createRoom({ ...base, seed: -1 }, T0, h.deps)).toThrow('seed')
  })

  it('gives the lowest free slot, keeps a rejoin in its seat and refuses a full room', () => {
    const room = new Room(3)
    expect(ack(room.cmd('ana', 'join_seat', {}, { actor: { formationId: '4-4-2' } }))).toMatchObject({ ok: true, result: { playerId: room.seat('ana')?.id } })
    expect(room.seat('ana')).toMatchObject({ slot: 2, formationId: '4-4-2' })
    // A rejoin keeps the seat and the formation (today a rejoin without one resets it to 4-3-3).
    const anaSeat = room.seat('ana')?.id
    expect(ack(room.cmd('ana', 'join_seat', {}, { actor: { displayName: 'Ana Nova' } })).result).toEqual({ playerId: anaSeat })
    expect(room.seat('ana')).toMatchObject({ id: anaSeat, formationId: '4-4-2', displayName: 'Ana Nova' })
    room.cmd('bia', 'join_seat', {})
    expect(room.seat('bia')?.slot).toBe(3)
    expect(ack(room.cmd('mod', 'join_seat', {}))).toMatchObject({ ok: false, error: 'room-full' })
    // The freed slot goes to the next account with a new row: a seat id never changes account.
    room.cmd('ana', 'leave', {})
    const out = room.cmd('mod', 'join_seat', {})
    expect(ack(out).ok).toBe(true)
    expect(room.seat('mod')).toMatchObject({ slot: 2, formationId: '4-3-3', displayName: 'Mod' })
    expect(room.seat('mod')?.id).not.toBe(anaSeat)
    expect(room.state.seats.some((seat) => seat.id === anaSeat)).toBe(false)
    // The room event drops the old id from the clients.
    expect(out.events.find((event) => event.event === 'room')?.data.playerIds).toEqual([...room.state.seats].sort((a, b) => a.slot - b.slot).map((seat) => seat.id))
  })

  it('gives a left row back only to the account that left it', () => {
    const room = new Room(3)
    room.cmd('ana', 'join_seat', {})
    const anaSeat = room.seat('ana')!.id
    room.cmd('ana', 'leave', {})
    room.cmd('ana', 'join_seat', {})
    expect(room.seat('ana')).toMatchObject({ id: anaSeat, slot: 2, draftStatus: 'joined' })
    expect(room.state.seats).toHaveLength(2)
  })

  it('takes a seat only for an account, and only in the lobby', () => {
    const room = lobbyOfThree()
    expect(ack(room.cmd(null, 'join_seat', {}))).toMatchObject({ ok: false, error: 'unauthorized' })
    room.cmd('creator', 'start_draft', {})
    expect(room.state.status).toBe('drafting')
    expect(ack(room.cmd('mod', 'join_seat', {}))).toMatchObject({ ok: false, error: 'room-already-started' })
    // A seated player who reconnects keeps the seat.
    expect(ack(room.cmd('ana', 'join_seat', {})).ok).toBe(true)
  })

  it('answers the Phase 4 op with unsupported-op', () => {
    const room = lobbyOfThree()
    expect(ack(room.cmd('ana', 'live_draft_act', { round: 1, squadIndexes: [] }))).toMatchObject({ ok: false, error: MP_UNSUPPORTED_OP_ERROR })
  })
})

describe('mp room reducer: command ids', () => {
  it('answers a repeated id again and changes nothing; another account gets duplicate-cmd-id', () => {
    const room = new Room(4)
    room.connect('creator')
    const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const first = room.cmd('creator', 'chat_send', { clientMessageId: 'msg-0001-abc', body: 'oi' }, { id })
    const again = room.cmd('creator', 'chat_send', { clientMessageId: 'msg-0002-abc', body: 'oi de novo' }, { id })
    expect(again.acks).toEqual(first.acks)
    expect(again.events).toEqual([])
    expect(room.state.chat).toHaveLength(1)
    expect(ack(room.cmd('ana', 'join_seat', {}, { id }))).toMatchObject({ ok: false, error: 'duplicate-cmd-id' })
    expect(room.seat('ana')).toBeUndefined()
  })
})

describe('mp room reducer: presence, lobby readiness and host', () => {
  it('sets lobbyReadyAt once when two humans are online and clears it when one goes away', () => {
    const room = new Room(4)
    room.connect('creator')
    expect(room.state.lobbyReadyAt).toBeNull()
    room.at(1000).connect('ana')
    room.cmd('ana', 'join_seat', {})
    expect(room.state.lobbyReadyAt).toBe(T0 + 1000)
    room.at(5000).connect('bia')
    room.cmd('bia', 'join_seat', {})
    expect(room.state.lobbyReadyAt).toBe(T0 + 1000)
    // Ana and Bia close their sockets: online for 90 s more, then away.
    room.at(10_000).disconnect('ana')
    room.disconnect('bia')
    expect(roomDeadline(room.state, room.now)).toBe(T0 + 10_000 + ROOM_LOBBY_ONLINE_MS)
    room.at(10_000 + ROOM_LOBBY_ONLINE_MS).alarm()
    expect(room.state.lobbyReadyAt).toBeNull()
    expect(seatPresence(room.state, room.seat('ana')!, room.now)).toBe('away')
  })

  it('lets a lobby seat leave after 3 min without a socket, and an idle one after 10 min', () => {
    const room = lobbyOfThree()
    room.at(1000).disconnect('ana')
    room.at(1000 + ROOM_STALE_MS - 1).alarm()
    expect(room.seat('ana')).toBeDefined()
    room.at(1000 + ROOM_STALE_MS).alarm()
    expect(room.seat('ana')).toBeUndefined()
    expect(room.allEffects()).toContainEqual(expect.objectContaining({ kind: 'seat_released', userId: U.ana }))
    // Bia stays connected but idle: away (out of the online count), stale after 10 min.
    room.at(2000).cmd('bia', 'presence', { idle: true })
    expect(seatPresence(room.state, room.seat('bia')!, room.now)).toBe('away')
    expect(roomDeadline(room.state, room.now)).toBe(T0 + 2000 + ROOM_IDLE_EVICTION_MS)
    room.at(2000 + ROOM_IDLE_EVICTION_MS).alarm()
    expect(room.seat('bia')).toBeUndefined()
  })

  it('a command ends idle, and a short reconnect changes nothing', () => {
    const room = lobbyOfThree()
    room.at(1000).cmd('bia', 'presence', { idle: true })
    const back = room.at(2000).cmd('bia', 'chat_send', { clientMessageId: 'msg-bia-0001', body: 'voltei' })
    expect(seatPresence(room.state, room.seat('bia')!, room.now)).toBe('online')
    expect(back.events.map((event) => event.event)).toEqual(['chat', 'presence'])
    room.at(3000).disconnect('ana')
    room.at(30_000).connect('ana')
    expect(room.seat('ana')?.draftStatus).toBe('joined')
  })

  it('moves the host to the next fresh human by slot, and back to the creator inside the grace', () => {
    const room = lobbyOfThree()
    const creatorSeat = room.seat('creator')!.id
    room.at(1000).disconnect('creator')
    room.at(1000 + ROOM_STALE_MS).alarm()
    expect(room.seat('creator')).toBeUndefined()
    expect(room.state.hostSeatId).toBe(room.seat('ana')!.id)
    expect(room.state.hostReassignedAt).toBe(room.now)
    // The creator comes back within 2 min: host again, in the same row and slot.
    room.at(1000 + ROOM_STALE_MS + 60_000).connect('creator')
    room.cmd('creator', 'join_seat', {})
    expect(room.seat('creator')?.id).toBe(creatorSeat)
    expect(room.state.hostSeatId).toBe(creatorSeat)
    expect(room.state.hostReassignedAt).toBeNull()
  })

  it('drops an expired grace mark and keeps the new host', () => {
    const room = lobbyOfThree()
    room.at(1000).disconnect('creator')
    room.at(1000 + ROOM_STALE_MS).alarm()
    expect(roomDeadline(room.state, room.now)).toBeLessThanOrEqual(room.now + ROOM_HOST_RETURN_GRACE_MS)
    room.at(1000 + ROOM_STALE_MS + ROOM_HOST_RETURN_GRACE_MS + 1).alarm()
    expect(room.state.hostReassignedAt).toBeNull()
    room.connect('creator')
    room.cmd('creator', 'join_seat', {})
    expect(room.state.hostSeatId).toBe(room.seat('ana')!.id)
  })

  it('finishes when every human leaves, and after the start when none is fresh', () => {
    const lobby = new Room(4)
    lobby.connect('creator')
    lobby.cmd('creator', 'leave', {})
    expect(lobby.state).toMatchObject({ status: 'finished', finishReason: 'abandoned', hostSeatId: null })
    expect(lobby.allEffects()).toContainEqual(expect.objectContaining({ kind: 'room_status', status: 'finished', humanCount: 0, reason: 'abandoned' }))
    expect(roomDeadline(lobby.state, lobby.now)).toBeNull()

    const started = lobbyOfThree()
    confirmAll(started, ['creator', 'ana', 'bia'])
    started.h.liveResult = () => ({ ok: false, error: 'no-round' })
    started.at(1000).disconnect('creator')
    started.disconnect('ana')
    started.disconnect('bia')
    // After the start nobody is evicted; the room ends when no human is fresh.
    started.at(1000 + ROOM_STALE_MS - 1).alarm()
    expect(started.state.status).toBe('ready')
    expect(roomDeadline(started.state, started.now)).toBe(T0 + 1000 + ROOM_STALE_MS)
    started.at(1000 + ROOM_STALE_MS).alarm()
    expect(started.state).toMatchObject({ status: 'finished', finishReason: 'abandoned' })
  })

  it('ends at the hard lifetime', () => {
    const room = lobbyOfThree()
    expect(roomDeadline(room.state, room.now)).toBe(T0 + ROOM_LOBBY_TIMEOUT_MS)
    room.cmd('creator', 'start_draft', {})
    // The draft sweep: the deadline the players see plus the grace for the app's own confirmation.
    expect(roomDeadline(room.state, room.now)).toBe(T0 + ROOM_DRAFT_TIMEOUT_MS + MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS)
    // The lifetime goes before any other step of the settle (the draft sweep here).
    room.at(ROOM_LIFETIME_MS).alarm()
    expect(room.state).toMatchObject({ status: 'finished', finishReason: 'lifetime' })
  })
})

describe('mp room reducer: start of the draft', () => {
  it('lets only the host start before the lobby timer, with two humans online', () => {
    const room = new Room(4)
    room.connect('creator')
    expect(ack(room.cmd('creator', 'start_draft', {}))).toMatchObject({ ok: false, error: 'room-needs-players' })
    room.connect('ana')
    room.cmd('ana', 'join_seat', {})
    expect(ack(room.cmd('ana', 'start_draft', {}))).toMatchObject({ ok: false, error: 'host-only' })
    expect(ack(room.cmd(null, 'start_draft', {}))).toMatchObject({ ok: false, error: 'player-not-found' })
    expect(ack(room.cmd('creator', 'start_draft', {})).ok).toBe(true)
    expect(room.state.status).toBe('drafting')
    // Idempotent: a second start answers ok and does nothing.
    const again = room.cmd('creator', 'start_draft', {})
    expect(ack(again).ok).toBe(true)
    expect(again.events).toEqual([])
  })

  it('fills the free slots with CPUs, gives humans their fallback XI and hides every XI from the others', () => {
    const room = lobbyOfThree()
    // Bia leaves: her row stays in slot 3 as left, and a CPU takes that slot at the start.
    const biaSeat = room.seat('bia')!.id
    room.cmd('bia', 'leave', {})
    const out = room.cmd('creator', 'start_draft', {})
    expect(room.h.draftCalls).toHaveLength(1)
    expect(room.h.draftCalls[0]).toEqual({
      room: { seed: 12345, capacity: 4, competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', engineVersion: 8, stars: false },
      humans: [
        { seatId: room.seat('creator')!.id, slot: 1, displayName: 'Creator', formationId: '4-3-3' },
        { seatId: room.seat('ana')!.id, slot: 2, displayName: 'Ana', formationId: '4-3-3' },
      ],
    })
    expect(room.state.seats.map((seat) => [seat.slot, seat.isCpu, seat.draftStatus])).toEqual([
      [1, false, 'drafting'],
      [2, false, 'drafting'],
      [3, true, 'confirmed'],
      [4, true, 'confirmed'],
    ])
    expect(room.state.seats.some((seat) => seat.id === biaSeat)).toBe(false)
    expect(room.seat('ana')).toMatchObject({ xi: xi('S2'), average: 75, picksCount: 0 })
    // Events go to every socket: no XI in them while the draft runs.
    for (const event of out.events.filter((entry) => entry.event === 'player')) {
      expect((event.data.player as Record<string, unknown>).xi).toBeNull()
    }
    const roomEvent = out.events.find((entry) => entry.event === 'room')!
    expect(roomEvent.data.playerIds).toEqual(room.state.seats.map((seat) => seat.id))
    expect((roomEvent.data.room as Record<string, unknown>).status).toBe('drafting')
    // A seat sees its own XI; a spectator sees none.
    const own = roomSnapshot(room.state, room.seat('ana')!.id, room.now)
    expect(own.players.map((player) => player.xi === null)).toEqual([true, false, true, true])
    expect(roomSnapshot(room.state, null, room.now).players.every((player) => player.xi === null)).toBe(true)
    expect(room.allEffects()).toContainEqual(expect.objectContaining({ kind: 'room_status', status: 'drafting', humanCount: 2 }))
  })

  it('refuses a start without a full set of drafts and leaves the lobby as it was', () => {
    const room = lobbyOfThree()
    room.h.draftResult = () => ({ ok: false, error: 'draft-verifier-unavailable' })
    expect(ack(room.cmd('creator', 'start_draft', {}))).toMatchObject({ ok: false, error: 'draft-verifier-unavailable' })
    // A draft for slot 1 only, and then one with a short XI: both refused before any change.
    room.h.draftResult = (): RoomAutoDraftResult => ({ ok: true, bySlot: { 1: { xi: xi('A'), average: 70, displayName: 'x', displayNames: null } } })
    expect(ack(room.cmd('creator', 'start_draft', {}))).toMatchObject({ ok: false, error: 'missing-auto-drafts' })
    room.h.draftResult = (input): RoomAutoDraftResult => ({
      ok: true,
      bySlot: Object.fromEntries(Array.from({ length: input.room.capacity }, (_, index) => [index + 1, { xi: xi('B').slice(0, index === 3 ? 10 : 11), average: 70, displayName: 'x', displayNames: null }])),
    })
    expect(ack(room.cmd('creator', 'start_draft', {}))).toMatchObject({ ok: false, error: 'missing-auto-drafts' })
    expect(room.state.status).toBe('lobby')
    expect(room.state.seats.every((seat) => !seat.isCpu && seat.xi === null)).toBe(true)
  })

  it('starts by itself when the lobby timer ends, and retries after a failure', () => {
    const room = lobbyOfThree()
    room.h.draftResult = () => ({ ok: false, error: 'draft-verifier-unavailable' })
    room.at(ROOM_LOBBY_TIMEOUT_MS - 1).alarm()
    expect(room.h.draftCalls).toHaveLength(0)
    room.at(ROOM_LOBBY_TIMEOUT_MS).alarm()
    expect(room.state.status).toBe('lobby')
    expect(room.state.autoStartRetryAt).toBe(T0 + ROOM_LOBBY_TIMEOUT_MS + ROOM_AUTO_START_RETRY_MS)
    expect(roomDeadline(room.state, room.now)).toBe(T0 + ROOM_LOBBY_TIMEOUT_MS + ROOM_AUTO_START_RETRY_MS)
    room.h.draftResult = null
    // After the timer any seat may start; the alarm does it.
    room.at(ROOM_LOBBY_TIMEOUT_MS + ROOM_AUTO_START_RETRY_MS).alarm()
    expect(room.state.status).toBe('drafting')
  })

  it('lets a non-host start after the lobby timer', () => {
    const room = lobbyOfThree()
    room.h.draftResult = () => ({ ok: false, error: 'draft-verifier-unavailable' })
    room.at(ROOM_LOBBY_TIMEOUT_MS).alarm()
    room.h.draftResult = null
    expect(ack(room.at(ROOM_LOBBY_TIMEOUT_MS + 1000).cmd('ana', 'start_draft', {})).ok).toBe(true)
  })

  it('turns a seat that gives up after the start into a CPU with its XI', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    const anaSeat = room.seat('ana')!.id
    room.cmd('ana', 'leave', {})
    const seat = room.state.seats.find((entry) => entry.id === anaSeat)!
    expect(seat).toMatchObject({ isCpu: true, userId: null, userKey: null, draftStatus: 'confirmed', picksCount: 11, xi: xi('S2'), displayName: 'Ana' })
    expect(room.allEffects()).toContainEqual(expect.objectContaining({ kind: 'seat_released', userId: U.ana, seatId: anaSeat }))
    expect(ack(room.cmd('ana', 'join_seat', {}))).toMatchObject({ ok: false, error: 'room-already-started' })
  })
})

describe('mp room reducer: round speed', () => {
  it('lets the host change the speed until the rounds start', () => {
    const room = lobbyOfThree()
    expect(ack(room.cmd('ana', 'set_speed', { speed: 'normal' }))).toMatchObject({ ok: false, error: 'host-only' })
    const out = room.cmd('creator', 'set_speed', { speed: 'normal' })
    expect(room.state.settings.roundSpeed).toBe('normal')
    expect(out.events.map((event) => event.event)).toEqual(['room'])
    room.state = { ...room.state, status: 'live' }
    room.cmd('creator', 'set_speed', { speed: 'fast' })
    expect(room.state.settings.roundSpeed).toBe('normal')
  })
})

describe('mp room reducer: chat', () => {
  it('sends a line to every socket and answers with it', () => {
    const room = lobbyOfThree()
    const out = room.at(500).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-0001', body: 'bora' })
    const line = {
      id: room.state.chat[0].id,
      room_id: ROOM_ID,
      player_id: room.seat('ana')!.id,
      author_user_key: 'key-ana',
      display_name: 'Ana',
      is_member: false,
      body: 'bora',
      created_at: new Date(T0 + 500).toISOString(),
    }
    expect(ack(out)).toMatchObject({ ok: true, result: { messages: [line] } })
    expect(out.events).toEqual([{ seq: room.state.seq, event: 'chat', data: { messages: [line] }, at: T0 + 500 }])
    expect(roomChatHistory(room.state)).toEqual([line])
  })

  it('refuses a spectator, a left seat and an abuse term', () => {
    const room = lobbyOfThree()
    expect(ack(room.cmd(null, 'chat_send', { clientMessageId: 'msg-spec-0001', body: 'oi' }))).toMatchObject({ ok: false, error: 'player-not-found' })
    room.cmd('bia', 'leave', {})
    expect(ack(room.cmd('bia', 'chat_send', { clientMessageId: 'msg-bia-00001', body: 'oi' }))).toMatchObject({ ok: false, error: 'player-left' })
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00001', body: 'um palavrao' }))).toMatchObject({ ok: false, error: 'chat-message-not-allowed' })
    expect(room.state.chat).toEqual([])
  })

  it('allows 2 lines per seat in 10 s', () => {
    const room = lobbyOfThree()
    room.at(0).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00001', body: '1' })
    room.at(1).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00002', body: '2' })
    expect(ack(room.at(2).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00003', body: '3' }))).toMatchObject({ ok: false, error: 'chat-rate-limited' })
    expect(ack(room.at(2).cmd('bia', 'chat_send', { clientMessageId: 'msg-bia-00001', body: 'b' })).ok).toBe(true)
    expect(ack(room.at(ROOM_CHAT_RATE_WINDOW_MS).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00004', body: '4' })).ok).toBe(true)
  })

  it('answers a repeated clientMessageId with the stored line and sends nothing', () => {
    const room = lobbyOfThree()
    const first = room.cmd('ana', 'chat_send', { clientMessageId: 'msg-same-0001', body: 'uma vez' })
    const again = room.cmd('ana', 'chat_send', { clientMessageId: 'msg-same-0001', body: 'outra' })
    expect(again.acks[0].result).toEqual(first.acks[0].result)
    expect(again.events).toEqual([])
    expect(room.state.chat).toHaveLength(1)
  })

  it('refuses a banned account until the ban ends, and drops an expired ban', () => {
    const room = lobbyOfThree()
    room.input({ type: 'chat_ban', userId: U.ana, ban: { until: T0 + 60_000 } })
    room.input({ type: 'chat_ban', userId: U.bia, ban: { until: null } })
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00001', body: 'oi' }))).toMatchObject({ ok: false, error: 'chat-banned', result: { bannedUntil: new Date(T0 + 60_000).toISOString() } })
    expect(ack(room.cmd('bia', 'chat_send', { clientMessageId: 'msg-bia-00001', body: 'oi' }))).toMatchObject({ ok: false, error: 'chat-banned', result: { bannedUntil: null } })
    expect(ack(room.at(60_000).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-00002', body: 'oi' })).ok).toBe(true)
    expect(room.state.chatBans.map((ban) => ban.userId)).toEqual([U.bia])
    // The ban of the ticket counts too.
    room.connect('creator', { chatBan: { until: null } })
    expect(ack(room.cmd('creator', 'chat_send', { clientMessageId: 'msg-cre-00001', body: 'oi' })).error).toBe('chat-banned')
  })

  it('keeps the last 200 lines', () => {
    const room = lobbyOfThree()
    // The room stays in the lobby: its automatic start finds no pool.
    room.h.draftResult = () => ({ ok: false, error: 'draft-verifier-unavailable' })
    for (let index = 0; index < ROOM_CHAT_BUFFER_MAX + 5; index += 1) {
      room.at(index * ROOM_CHAT_RATE_WINDOW_MS).cmd('ana', 'chat_send', { clientMessageId: `msg-ana-${String(index).padStart(5, '0')}`, body: `${index}` })
    }
    expect(room.state.chat).toHaveLength(ROOM_CHAT_BUFFER_MAX)
    expect(room.state.chat[0].body).toBe('5')
    expect(roomChatHistory(room.state)).toHaveLength(ROOM_CHAT_HISTORY_MAX)
  })
})

describe('mp room reducer: chat reports', () => {
  function roomWithLines(count: number): Room {
    const room = lobbyOfThree()
    for (let index = 0; index < count; index += 1) {
      room.at(index * ROOM_CHAT_RATE_WINDOW_MS).cmd(index % 2 ? 'ana' : 'bia', 'chat_send', { clientMessageId: `msg-line-${String(index).padStart(4, '0')}`, body: `linha ${index}` })
    }
    return room
  }

  it('sends the report with the latest 20 lines, and answers when mp-api does', () => {
    const room = roomWithLines(25)
    const target = room.state.chat[3]
    const out = room.cmd('creator', 'chat_report', { messageId: target.id, reason: 'spam', reasonDetail: 'flood' })
    expect(out.acks).toEqual([])
    const effect = out.effects.find((entry) => entry.kind === 'chat_report')
    expect(effect).toMatchObject({
      kind: 'chat_report',
      reporterUserId: U.creator,
      reason: 'spam',
      reasonDetail: 'flood',
      message: { id: target.id, seatId: target.seatId, authorUserId: U.ana, body: 'linha 3' },
    })
    expect(effect?.kind === 'chat_report' && effect.context.map((line) => line.body)).toEqual(Array.from({ length: 20 }, (_, index) => `linha ${index + 5}`))
    const done = room.input({ type: 'effect_result', effectId: effect!.id, ok: true, result: {} })
    expect(done.acks).toEqual([{ socketId: 'socket-creator', id: expect.any(String), ok: true, result: {} }])
    // A second report of the same line answers ok and sends nothing.
    const again = room.cmd('creator', 'chat_report', { messageId: target.id, reason: 'hate' })
    expect(ack(again)).toMatchObject({ ok: true, result: {} })
    expect(again.effects).toEqual([])
  })

  it('refuses an unknown line, a spectator without an account and the 11th report in an hour', () => {
    const room = roomWithLines(12)
    expect(ack(room.cmd('creator', 'chat_report', { messageId: '99999999-9999-4999-8999-999999999999', reason: 'spam' })).error).toBe('chat-message-not-found')
    expect(ack(room.cmd(null, 'chat_report', { messageId: room.state.chat[0].id, reason: 'spam' })).error).toBe('unauthorized')
    for (let index = 0; index < 10; index += 1) {
      const out = room.cmd('creator', 'chat_report', { messageId: room.state.chat[index].id, reason: 'spam' })
      room.input({ type: 'effect_result', effectId: out.effects[0].id, ok: true, result: {} })
    }
    expect(ack(room.cmd('creator', 'chat_report', { messageId: room.state.chat[10].id, reason: 'spam' })).error).toBe('report-rate-limited')
  })

  it('lets a refused report be sent again', () => {
    const room = roomWithLines(2)
    const out = room.cmd('creator', 'chat_report', { messageId: room.state.chat[0].id, reason: 'spam' })
    const effect = out.effects[0]
    expect(room.input({ type: 'effect_result', effectId: effect.id, ok: false, error: 'report-rate-limited' }).acks[0]).toMatchObject({ ok: false, error: 'report-rate-limited' })
    expect(room.cmd('creator', 'chat_report', { messageId: room.state.chat[0].id, reason: 'spam' }).effects).toHaveLength(1)
  })
})

describe('mp room reducer: chat moderation', () => {
  function moderatedRoom(): Room {
    const room = new Room(6)
    room.connect('creator')
    for (const who of ['ana', 'bia', 'mod'] as const) {
      room.connect(who)
      room.cmd(who, 'join_seat', {})
    }
    for (let index = 0; index < 40; index += 1) {
      // Every 5 s, so the 40 lines fit before the lobby timer starts the draft.
      room.at(index * (ROOM_CHAT_RATE_WINDOW_MS / 2)).cmd(index < 15 ? 'ana' : 'bia', 'chat_send', { clientMessageId: `msg-mod-${String(index).padStart(4, '0')}`, body: `m${index}` })
    }
    return room
  }

  it('refuses an account that is neither admin nor a seated moderator', () => {
    const room = moderatedRoom()
    const target = room.seat('ana')!.id
    expect(ack(room.cmd('bia', 'chat_moderate', { targetPlayerId: target, banHours: 1 })).error).toBe('forbidden')
    expect(ack(room.cmd(null, 'chat_moderate', { targetPlayerId: target, banHours: 1 })).error).toBe('forbidden')
    // A moderator claim without a seat in the room is not enough.
    expect(ack(room.cmd('creator', 'chat_moderate', { targetPlayerId: target, banHours: 1 }, { actor: { userId: '33333333-3333-4333-8333-333333333333', isModerator: true } })).error).toBe('forbidden')
  })

  it('protects the moderator himself, another moderator and an admin seat from a moderator, not from the admin', () => {
    const room = moderatedRoom()
    expect(ack(room.cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('mod')!.id, banHours: 1 })).error).toBe('chat-moderation-protected-target')
    room.connect('admin')
    room.cmd('admin', 'join_seat', {})
    expect(ack(room.cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('admin')!.id, banHours: 1 })).error).toBe('chat-moderation-protected-target')
    const out = room.cmd('admin', 'chat_moderate', { targetPlayerId: room.seat('mod')!.id, permanent: true })
    expect(out.acks).toEqual([])
    expect(out.effects[0]).toMatchObject({ kind: 'chat_moderate', actorRole: 'admin', targetUserId: U.mod, action: 'ban', permanent: true, banHours: null })
    expect(ack(room.cmd('mod', 'chat_moderate', { targetPlayerId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', banHours: 1 })).error).toBe('invalid-chat-ban-target')
  })

  it('sends the last 30 lines and the last 10 of the target, then applies the ban mp-api answered', () => {
    const room = moderatedRoom()
    const target = room.seat('ana')!
    const out = room.cmd('mod', 'chat_moderate', { targetPlayerId: target.id, banHours: 2, reason: 'flood' })
    const effect = out.effects[0]
    expect(effect).toMatchObject({ kind: 'chat_moderate', actorUserId: U.mod, actorRole: 'moderator', targetSeatId: target.id, action: 'ban', banHours: 2, permanent: false, reason: 'flood' })
    if (effect.kind !== 'chat_moderate') throw new Error('kind')
    // Lines m5..m14 are Ana's last 10; m10..m39 are the room's last 30.
    expect(effect.context.map((line) => line.body)).toEqual(Array.from({ length: 35 }, (_, index) => `m${index + 5}`))
    expect(effect.context.filter((line) => line.is_target).map((line) => line.body)).toEqual(Array.from({ length: 10 }, (_, index) => `m${index + 5}`))
    expect(JSON.stringify(effect)).not.toContain('@')
    const until = room.now + 2 * 3_600_000
    const done = room.input({ type: 'effect_result', effectId: effect.id, ok: true, result: { bannedUntil: until } })
    expect(done.acks[0]).toMatchObject({ socketId: 'socket-mod', ok: true, result: { bannedUntil: new Date(until).toISOString() } })
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-after-ban', body: 'oi' })).error).toBe('chat-banned')
    // A ticket issued before the ban (no ban in it) does not lift it.
    room.connect('ana', { socketId: 'socket-ana-2', chatBan: null })
    room.cmd('ana', 'join_seat', {}, { actor: { socketId: 'socket-ana-2', chatBan: null } })
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-after-ticket', body: 'oi' })).error).toBe('chat-banned')
    // A ticket with a shorter ban does not shorten it either.
    room.connect('ana', { socketId: 'socket-ana-3', chatBan: { until: room.now + 1000 } })
    expect(room.state.chatBans).toEqual([{ userId: U.ana, until, at: room.now }])
    // Unban.
    const unban = room.cmd('mod', 'chat_moderate', { targetPlayerId: target.id, unban: true })
    room.input({ type: 'effect_result', effectId: unban.effects[0].id, ok: true, result: {} })
    expect(ack(room.at(500_000).cmd('ana', 'chat_send', { clientMessageId: 'msg-after-unban', body: 'oi' })).ok).toBe(true)
  })

  it('passes a refusal of mp-api to the moderator and bans nobody', () => {
    const room = moderatedRoom()
    const out = room.cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('bia')!.id, banHours: 1 })
    const done = room.input({ type: 'effect_result', effectId: out.effects[0].id, ok: false, error: 'chat-moderation-protected-target' })
    expect(done.acks[0]).toMatchObject({ ok: false, error: 'chat-moderation-protected-target' })
    expect(room.state.chatBans).toEqual([])
    // An effect answer the room does not wait for changes nothing.
    expect(room.input({ type: 'effect_result', effectId: out.effects[0].id, ok: true }).acks).toEqual([])
  })
})

describe('mp room reducer: name reset by a moderator (admin_reset_name)', () => {
  // Ana and Bia chat, Mod is a seated moderator. The clock stays inside the 5-min lobby timer.
  function resetRoom(): Room {
    const room = new Room(6)
    room.connect('creator')
    for (const who of ['ana', 'bia', 'mod'] as const) {
      room.connect(who)
      room.cmd(who, 'join_seat', {})
    }
    for (let index = 0; index < 6; index += 1) {
      room.at(index * (ROOM_CHAT_RATE_WINDOW_MS / 2)).cmd(index % 2 === 0 ? 'ana' : 'bia', 'chat_send', { clientMessageId: `msg-reset-${index}`, body: `m${index}` })
    }
    return room
  }
  const NEW_NAME = 'Jogador0123456789ABCDEF'

  it('takes the roles and the protected targets of a chat ban, with the code of the legacy reset', () => {
    const room = resetRoom()
    const ana = room.seat('ana')!.id
    expect(ack(room.cmd('bia', 'name_reset', { targetPlayerId: ana, kind: 'display_name' })).error).toBe('forbidden')
    expect(ack(room.cmd(null, 'name_reset', { targetPlayerId: ana, kind: 'display_name' })).error).toBe('forbidden')
    // A moderator claim without a seat in the room is not enough.
    expect(ack(room.cmd('creator', 'name_reset', { targetPlayerId: ana, kind: 'display_name' }, { actor: { userId: '33333333-3333-4333-8333-333333333333', isModerator: true } })).error).toBe('forbidden')
    expect(ack(room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('mod')!.id, kind: 'display_name' })).error).toBe('chat-moderation-protected-target')
    room.connect('admin')
    room.cmd('admin', 'join_seat', {})
    expect(ack(room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('admin')!.id, kind: 'club_name' })).error).toBe('chat-moderation-protected-target')
    // Another moderator (the role its ticket carried at join).
    room.connect('carla', { isModerator: true })
    room.cmd('carla', 'join_seat', {}, { actor: { isModerator: true } })
    expect(ack(room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('carla')!.id, kind: 'display_name' })).error).toBe('chat-moderation-protected-target')
    expect(ack(room.cmd('mod', 'name_reset', { targetPlayerId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', kind: 'display_name' })).error).toBe('invalid-reset-name-target')
    expect(room.allEffects().filter((effect) => effect.kind === 'name_reset')).toEqual([])
    // The admin may reset a moderator, with or without a seat.
    const out = room.cmd('admin', 'name_reset', { targetPlayerId: room.seat('mod')!.id, kind: 'club_name' })
    expect(out.acks).toEqual([])
    expect(out.effects).toEqual([{
      id: `${ROOM_ID}:${room.state.effectSeq}`,
      kind: 'name_reset',
      roomId: ROOM_ID,
      roomCode: 'ABC2345',
      actorUserId: U.admin,
      actorRole: 'admin',
      targetUserId: U.mod,
      targetSeatId: room.seat('mod')!.id,
      at: room.now,
      resetKind: 'club_name',
    }])
  })

  it('renames the account in the room with the name mp-api answered: seats, chat lines and one chat event', () => {
    const room = resetRoom()
    const anaSeat = room.seat('ana')!.id
    const out = room.cmd('mod', 'name_reset', { targetPlayerId: anaSeat, kind: 'display_name' })
    expect(out.acks).toEqual([])
    const effect = out.effects[0]
    expect(effect).toMatchObject({ kind: 'name_reset', actorUserId: U.mod, actorRole: 'moderator', targetUserId: U.ana, targetSeatId: anaSeat, resetKind: 'display_name', at: room.now })
    // No name, e-mail or chat text leaves with the effect.
    expect(JSON.stringify(effect)).not.toMatch(/Ana|@|m0/)
    room.at(200_000)
    const done = room.input({ type: 'effect_result', effectId: effect.id, ok: true, result: { changed: true, displayName: ` ${NEW_NAME} ` } })
    expect(done.acks).toEqual([{ socketId: 'socket-mod', id: expect.any(String), ok: true, result: { kind: 'display_name', displayName: NEW_NAME } }])
    expect(room.seat('ana')!.displayName).toBe(NEW_NAME)
    expect(room.state.nameResets).toEqual([{ userId: U.ana, displayName: NEW_NAME, at: room.now }])
    expect(room.seat('bia')!.displayName).toBe('Bia')
    expect(room.state.chat.map((line) => `${line.body}:${line.displayName}`)).toEqual(['m0:' + NEW_NAME, 'm1:Bia', 'm2:' + NEW_NAME, 'm3:Bia', 'm4:' + NEW_NAME, 'm5:Bia'])
    expect(roomChatHistory(room.state).filter((line) => line.player_id === anaSeat).map((line) => line.display_name)).toEqual([NEW_NAME, NEW_NAME, NEW_NAME])
    // A `player` event for the seat and one `chat` event that names the seats whose lines changed.
    expect(done.events.map((event) => event.event).sort()).toEqual(['chat', 'player'])
    expect(done.events.find((event) => event.event === 'chat')!.data).toEqual({ messages: [], renamed: { playerIds: [anaSeat], displayName: NEW_NAME } })
    expect(done.events.find((event) => event.event === 'player')!.data).toMatchObject({ player: { id: anaSeat, display_name: NEW_NAME } })
    // A repeated answer changes nothing.
    const again = room.input({ type: 'effect_result', effectId: effect.id, ok: true, result: { changed: true, displayName: 'Outro' } })
    expect(again.acks).toEqual([])
    expect(again.events).toEqual([])
    expect(room.seat('ana')!.displayName).toBe(NEW_NAME)
  })

  it('keeps the reset name against a ticket issued before it, takes the name of a newer ticket', () => {
    const room = resetRoom()
    const out = room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('ana')!.id, kind: 'display_name' })
    room.at(200_000).input({ type: 'effect_result', effectId: out.effects[0].id, ok: true, result: { changed: true, displayName: NEW_NAME } })
    const resetAt = room.now
    for (const ticketIssuedAt of [null, resetAt - 60_000, resetAt, resetAt + ROOM_NAME_RESET_TICKET_MARGIN_MS]) {
      room.cmd('ana', 'join_seat', {}, { actor: { socketId: 'socket-ana-2', ticketIssuedAt } })
      expect(room.seat('ana')!.displayName, String(ticketIssuedAt)).toBe(NEW_NAME)
    }
    room.at(265_000).cmd('ana', 'join_seat', {}, { actor: { socketId: 'socket-ana-3', ticketIssuedAt: resetAt + ROOM_NAME_RESET_TICKET_MARGIN_MS + 1, displayName: 'Ana Nova' } })
    expect(room.seat('ana')!.displayName).toBe('Ana Nova')
  })

  it('compares a ticket with a reset across two clocks: mp-api 5 s ahead or behind never brings the old name back', () => {
    // The margin is the skew the ticket check already allows (an `iat` past it is refused at join).
    expect(ROOM_NAME_RESET_TICKET_MARGIN_MS).toBe(ROOM_TICKET_CLOCK_SKEW_MS)
    const room = resetRoom()
    const resetAt = resetAna(room)
    // The room's clock is the true one here; mp-api's runs `skew` ms off it. A ticket signed at
    // true time `signedAt` has its `iat` in whole seconds of mp-api's clock, and RoomDO builds the
    // actor from it as the socket does (roomActorFromClaims: never past the room's clock).
    let socket = 0
    const join = (signedAt: number, skew: number, displayName: string) => {
      const iat = Math.floor((signedAt + skew) / 1000)
      const claims: RoomTicketClaims = {
        userId: U.ana, code: 'ABC2345', iat, exp: iat + 3600, nonce: 'n'.repeat(22), displayName,
        member: false, admin: false, mod: false, chatBan: null, formationId: null, authVersion: 0,
      }
      socket += 1
      room.cmd('ana', 'join_seat', {}, { actor: roomActorFromClaims(claims, `socket-ana-skew-${socket}`, 'key-ana', room.now) })
      return room.seat('ana')!.displayName
    }
    room.at(210_000)
    // Signed 2 s before the room took the reset, with the old name. mp-api 5 s ahead makes its
    // `iat` 3 s past the reset: it is still the old ticket.
    expect(join(resetAt - 2_000, 5_000, 'Ana')).toBe(NEW_NAME)
    expect(join(resetAt - 2_000, -5_000, 'Ana')).toBe(NEW_NAME)
    // Signed 2 s after, with mp-api 5 s behind: the name Postgres has now, whatever the order.
    expect(join(resetAt + 2_000, -5_000, NEW_NAME)).toBe(NEW_NAME)
    // A name chosen after the reset, signed inside the margin (mp-api 5 s ahead): the reset name
    // stays until a ticket clearly newer than the reset.
    room.at(256_000)
    expect(join(resetAt + 50_000, 5_000, 'Ana Nova')).toBe(NEW_NAME)
    room.at(262_000)
    expect(join(resetAt + 56_000, 5_000, 'Ana Nova')).toBe('Ana Nova')
    // An old ticket after it still gets the reset name.
    expect(join(resetAt - 2_000, 5_000, 'Ana')).toBe(NEW_NAME)
    // mp-api 5 s behind: a new name signed 64 s after the reset is inside the margin, 70 s after is not.
    room.at(270_000)
    expect(join(resetAt + 64_000, -5_000, 'Ana Nova')).toBe(NEW_NAME)
    expect(join(resetAt + 70_000, -5_000, 'Ana Nova')).toBe('Ana Nova')
  })

  // The reset of Ana's name, answered at 200 s: what a join with an older ticket must keep.
  function resetAna(room: Room): number {
    const out = room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('ana')!.id, kind: 'display_name' })
    room.at(200_000).input({ type: 'effect_result', effectId: out.effects[0].id, ok: true, result: { changed: true, displayName: NEW_NAME } })
    return room.now
  }

  it('keeps the reset by account: a new seat after another account took the slot keeps it against an older ticket', () => {
    const room = resetRoom()
    const anaSeat = room.seat('ana')!
    const resetAt = resetAna(room)
    room.cmd('ana', 'leave', {})
    // Carla takes slot 2: Ana's left row goes with its id (a seat id never changes account).
    room.connect('carla')
    room.cmd('carla', 'join_seat', {})
    expect(room.seat('carla')!.slot).toBe(anaSeat.slot)
    expect(room.state.seats.some((seat) => seat.userId === U.ana)).toBe(false)
    // Ana comes back with tickets issued before the reset (and one with no issue time): a new
    // seat, with the reset name, and every room event shows that name.
    for (const [index, ticketIssuedAt] of [resetAt - 60_000, resetAt, null].entries()) {
      const socketId = `socket-ana-old-${index}`
      const out = room.cmd('ana', 'join_seat', {}, { actor: { socketId, ticketIssuedAt } })
      const seat = room.seat('ana')!
      expect(seat.id, String(ticketIssuedAt)).not.toBe(anaSeat.id)
      expect(seat.displayName, String(ticketIssuedAt)).toBe(NEW_NAME)
      expect(JSON.stringify(out.events)).not.toContain('"Ana"')
      room.cmd('ana', 'leave', {}, { actor: { socketId } })
    }
    // A ticket issued after the reset carries the account's name now: that one counts.
    room.at(265_000).cmd('ana', 'join_seat', {}, { actor: { socketId: 'socket-ana-new', ticketIssuedAt: resetAt + ROOM_NAME_RESET_TICKET_MARGIN_MS + 1, displayName: 'Ana Nova' } })
    expect(room.seat('ana')!.displayName).toBe('Ana Nova')
    // And a later rejoin with the old ticket still cannot bring the old name back.
    room.cmd('ana', 'join_seat', {}, { actor: { socketId: 'socket-ana-old-4', ticketIssuedAt: resetAt - 1 } })
    expect(room.seat('ana')!.displayName).toBe(NEW_NAME)
  })

  it('keeps the reset by account: a new seat in a lower free slot keeps it against an older ticket', () => {
    const room = resetRoom()
    const out = room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('bia')!.id, kind: 'display_name' })
    room.at(200_000).input({ type: 'effect_result', effectId: out.effects[0].id, ok: true, result: { changed: true, displayName: NEW_NAME } })
    const resetAt = room.now
    const biaSeat = room.seat('bia')!
    expect(biaSeat.slot).toBe(3)
    room.cmd('bia', 'leave', {})
    room.cmd('ana', 'leave', {})
    // Slot 2 (Ana's left row) is the lowest free one: Bia gets a new seat there.
    room.cmd('bia', 'join_seat', {}, { actor: { socketId: 'socket-bia-old', ticketIssuedAt: resetAt - 60_000 } })
    expect(room.seat('bia')).toMatchObject({ slot: 2, displayName: NEW_NAME })
    expect(room.seat('bia')!.id).not.toBe(biaSeat.id)
    room.cmd('bia', 'leave', {}, { actor: { socketId: 'socket-bia-old' } })
    room.at(265_000).cmd('bia', 'join_seat', {}, { actor: { socketId: 'socket-bia-new', ticketIssuedAt: resetAt + ROOM_NAME_RESET_TICKET_MARGIN_MS + 1, displayName: 'Bia Nova' } })
    expect(room.seat('bia')!.displayName).toBe('Bia Nova')
  })

  it('keeps a reset as long as a ticket issued before it can act, and drops it after', () => {
    // A ticket not newer than the reset has an `iat` up to the margin past it, and lives up to the
    // longest lifetime plus the grace after its `iat`.
    expect(ROOM_NAME_RESET_KEEP_MS).toBeGreaterThanOrEqual(ROOM_NAME_RESET_TICKET_MARGIN_MS + ROOM_TICKET_MAX_LIFETIME_MS + ROOM_TICKET_EXPIRY_GRACE_MS)
    const room = resetRoom()
    const resetAt = resetAna(room)
    // The reset kept until the last moment an older ticket could still send a command.
    room.now = resetAt + ROOM_NAME_RESET_KEEP_MS - 1
    room.cmd('ana', 'join_seat', {}, { actor: { socketId: 'socket-ana-old', ticketIssuedAt: resetAt - 1 } })
    expect(room.seat('ana')!.displayName).toBe(NEW_NAME)
    // Past it no such ticket is accepted (the socket closes it): the kept reset no longer applies,
    // and the next reset drops it.
    room.now = resetAt + ROOM_NAME_RESET_KEEP_MS
    room.cmd('ana', 'join_seat', {}, { actor: { socketId: 'socket-ana-later', ticketIssuedAt: null, displayName: 'Ana Depois' } })
    expect(room.seat('ana')!.displayName).toBe('Ana Depois')
    const bia = room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('bia')!.id, kind: 'display_name' })
    room.input({ type: 'effect_result', effectId: bia.effects[0].id, ok: true, result: { changed: true, displayName: 'Jogador0123456789ABCDEE' } })
    expect(room.state.nameResets).toEqual([{ userId: U.bia, displayName: 'Jogador0123456789ABCDEE', at: room.now }])
    // A second reset of an account replaces its entry.
    const again = room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('bia')!.id, kind: 'display_name' })
    room.now += 1000
    room.input({ type: 'effect_result', effectId: again.effects[0].id, ok: true, result: { changed: true, displayName: NEW_NAME } })
    expect(room.state.nameResets).toEqual([{ userId: U.bia, displayName: NEW_NAME, at: room.now }])
  })

  it('keeps up to ROOM_NAME_RESETS_MAX accounts at 64 seats, never drops a kept one early, and stays under the state budget', () => {
    expect(ROOM_NAME_RESETS_MAX).toBe(64)
    const room = new Room(64)
    // 62 players with the longest name a ticket carries (24 emoji), the admin and the creator.
    const player = (index: number) => ({
      socketId: `socket-p${index}`,
      userId: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`,
      userKey: 'f'.repeat(64),
      displayName: '\u{1F600}'.repeat(24),
    })
    room.connect('admin')
    room.cmd('admin', 'join_seat', {})
    for (let index = 0; index < 62; index += 1) {
      room.connect('ana', player(index))
      room.cmd('ana', 'join_seat', {}, { actor: player(index) })
    }
    const seated = () => room.state.seats.filter((seat) => !seat.isCpu && seat.draftStatus !== 'left')
    expect(seated()).toHaveLength(64)
    const nameOf = (userId: string) => `Jogador${userId.replace(/-/g, '').slice(-16)}`
    const reset = (seatId: string, kind: 'display_name' | 'club_name' = 'display_name') => room.cmd('admin', 'name_reset', { targetPlayerId: seatId, kind })
    const answer = (out: ReturnType<Room['cmd']>, userId: string) => room.input({ type: 'effect_result', effectId: out.effects[0].id, ok: true, result: { changed: true, displayName: nameOf(userId) } })
    // 63 accounts reset (the admin included); the 64th waits for mp-api.
    const last = player(61)
    for (const seat of seated().filter((entry) => entry.userId !== last.userId)) answer(reset(seat.id), seat.userId!)
    expect(room.state.nameResets).toHaveLength(63)
    const waiting = reset(seated().find((seat) => seat.userId === last.userId)!.id)
    expect(waiting.effects).toHaveLength(1)
    // A 65th account takes the slot of one that left: its reset is refused before any effect,
    // while the waiting one holds its place, even past effect-timeout.
    const leaving = player(0)
    room.cmd('ana', 'leave', {}, { actor: leaving })
    const newcomer = player(99)
    room.connect('ana', newcomer)
    room.cmd('ana', 'join_seat', {}, { actor: newcomer })
    const newSeat = () => seated().find((seat) => seat.userId === newcomer.userId)!
    const refused = reset(newSeat().id)
    expect(ack(refused)).toMatchObject({ ok: false, error: 'name-reset-rate-limited' })
    expect(refused.effects).toEqual([])
    room.at(ROOM_EFFECT_TIMEOUT_MS * 2).alarm()
    expect(ack(reset(newSeat().id))).toMatchObject({ ok: false, error: 'name-reset-rate-limited' })
    // The late answer keeps the 64th account. Nothing was dropped to make room for it.
    const before = structuredClone(room.state.nameResets)
    answer(waiting, last.userId)
    expect(room.state.nameResets).toEqual([...before, { userId: last.userId, displayName: nameOf(last.userId), at: room.now }])
    expect(ack(reset(newSeat().id))).toMatchObject({ ok: false, error: 'name-reset-rate-limited' })
    // A club reset changes no name, and a kept account may be reset again: both still go.
    const club = reset(newSeat().id, 'club_name')
    expect(club.effects).toHaveLength(1)
    answer(club, newcomer.userId)
    answer(reset(room.seat('creator')!.id), U.creator)
    expect(room.state.nameResets).toHaveLength(ROOM_NAME_RESETS_MAX)
    // The account that left comes back with a ticket issued before its reset, in the slot of the
    // newcomer (who left): a new seat, with the reset name.
    room.cmd('ana', 'leave', {}, { actor: newcomer })
    room.cmd('ana', 'join_seat', {}, { actor: { ...leaving, socketId: 'socket-p0-old', ticketIssuedAt: T0 } })
    const back = seated().find((seat) => seat.userId === leaving.userId)!
    expect(back.displayName).toBe(nameOf(leaving.userId))
    expect(seated().every((seat) => seat.displayName === nameOf(seat.userId!))).toBe(true)
    // The state with 64 seats and 64 kept resets, every name at its longest cut.
    expect(Buffer.byteLength(JSON.stringify(room.state.nameResets))).toBeLessThan(8 * 1024)
    expect(Buffer.byteLength(JSON.stringify(room.state))).toBeLessThanOrEqual(ROOM_STATE_BYTES_BUDGET)
    // Kept resets older than ROOM_NAME_RESET_KEEP_MS free their place, and the next reset drops them.
    room.cmd('ana', 'leave', {}, { actor: { ...leaving, socketId: 'socket-p0-old' } })
    room.cmd('ana', 'join_seat', {}, { actor: newcomer })
    room.state.nameResets = room.state.nameResets.map((entry) => ({ ...entry, at: entry.at - ROOM_NAME_RESET_KEEP_MS }))
    answer(reset(newSeat().id), newcomer.userId)
    expect(room.state.nameResets).toEqual([{ userId: newcomer.userId, displayName: nameOf(newcomer.userId), at: room.now }])
  })

  it('a club reset renames nothing in the room; a refusal or an answer without a name renames nobody', () => {
    const room = resetRoom()
    const anaSeat = room.seat('ana')!.id
    const club = room.cmd('mod', 'name_reset', { targetPlayerId: anaSeat, kind: 'club_name' })
    const clubDone = room.input({ type: 'effect_result', effectId: club.effects[0].id, ok: true, result: { changed: true, displayName: NEW_NAME } })
    expect(clubDone.acks[0]).toMatchObject({ ok: true, result: { kind: 'club_name' } })
    expect(clubDone.events).toEqual([])
    const refused = room.cmd('mod', 'name_reset', { targetPlayerId: anaSeat, kind: 'display_name' })
    const refusedDone = room.input({ type: 'effect_result', effectId: refused.effects[0].id, ok: false, error: 'name-reset-rate-limited' })
    expect(refusedDone.acks[0]).toMatchObject({ ok: false, error: 'name-reset-rate-limited' })
    const nameless = room.cmd('mod', 'name_reset', { targetPlayerId: anaSeat, kind: 'display_name' })
    const namelessDone = room.input({ type: 'effect_result', effectId: nameless.effects[0].id, ok: true, result: { changed: true, displayName: '   ' } })
    expect(namelessDone.acks[0]).toMatchObject({ ok: true, result: { kind: 'display_name' } })
    expect(namelessDone.logs).toEqual([expect.objectContaining({ level: 'warn', message: 'name-reset-without-name' })])
    expect(room.seat('ana')!.displayName).toBe('Ana')
    expect(room.state.nameResets).toEqual([])
    expect(room.state.chat.every((line) => line.displayName !== NEW_NAME)).toBe(true)
  })

  it('a reset answered after effect-timeout still renames, with no second ack', () => {
    const room = resetRoom()
    const out = room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('ana')!.id, kind: 'display_name' })
    const timedOut = room.at(30_000 + ROOM_EFFECT_TIMEOUT_MS).alarm()
    expect(timedOut.acks).toEqual([expect.objectContaining({ ok: false, error: 'effect-timeout' })])
    const late = room.input({ type: 'effect_result', effectId: out.effects[0].id, ok: true, result: { changed: true, displayName: NEW_NAME } })
    expect(late.acks).toEqual([])
    expect(room.seat('ana')!.displayName).toBe(NEW_NAME)
  })

  it('a reset answered after effect-timeout and 1000 newer command ids still renames seats and chat, with no second ack', () => {
    const room = resetRoom()
    const anaSeat = room.seat('ana')!.id
    const out = room.cmd('mod', 'name_reset', { targetPlayerId: anaSeat, kind: 'display_name' })
    const record = room.state.cmds.find((entry) => entry.pending?.effectId === out.effects[0].id)!
    expect(room.at(30_000 + ROOM_EFFECT_TIMEOUT_MS).alarm().acks).toEqual([expect.objectContaining({ id: record.id, ok: false, error: 'effect-timeout' })])
    // More than ROOM_CMD_IDS_MAX newer ids: the answered ones go, the one still waiting stays.
    for (let index = 0; index <= ROOM_CMD_IDS_MAX; index += 1) room.cmd('bia', 'presence', { idle: false })
    expect(room.state.cmds).toHaveLength(ROOM_CMD_IDS_MAX)
    expect(room.state.cmds.find((entry) => entry.id === record.id)).toMatchObject({ ack: { ok: false, error: 'effect-timeout' }, pending: { effectId: out.effects[0].id } })
    const late = room.input({ type: 'effect_result', effectId: out.effects[0].id, ok: true, result: { changed: true, displayName: NEW_NAME } })
    expect(late.acks).toEqual([])
    expect(room.seat('ana')!.displayName).toBe(NEW_NAME)
    expect(room.state.chat.filter((line) => line.authorUserId === U.ana).map((line) => line.displayName)).toEqual([NEW_NAME, NEW_NAME, NEW_NAME])
    expect(late.events.find((event) => event.event === 'chat')!.data).toEqual({ messages: [], renamed: { playerIds: [anaSeat], displayName: NEW_NAME } })
    expect(room.state.nameResets).toEqual([{ userId: U.ana, displayName: NEW_NAME, at: room.now }])
    // Answered, it may go now; the moderator asking again gets the effect-timeout it had.
    expect(room.state.cmds.find((entry) => entry.id === record.id)).not.toHaveProperty('pending')
    room.cmd('bia', 'presence', { idle: false })
    expect(room.state.cmds.some((entry) => entry.id === record.id)).toBe(false)
  })

  it('holds at most ROOM_PENDING_ROOM_MAX unanswered effects in the room, and gives up on one after ROOM_PENDING_KEEP_MS', () => {
    expect(ROOM_PENDING_ROOM_MAX).toBe(64)
    expect(ROOM_PENDING_KEEP_MS).toBeGreaterThan(60 * 60 * 1000)
    const room = new Room(20)
    room.connect('creator')
    room.connect('ana')
    room.cmd('ana', 'join_seat', {})
    const target = room.seat('ana')!.id
    // 13 seated moderators, 5 club resets each (none of them counts toward the name resets).
    const moderator = (index: number) => ({
      socketId: `socket-m${index}`,
      userId: `77777777-7777-4777-8777-${String(index).padStart(12, '0')}`,
      userKey: `key-m${index}`,
      displayName: `Mod ${index}`,
      isModerator: true,
    })
    const reset = (index: number) => room.cmd('mod', 'name_reset', { targetPlayerId: target, kind: 'club_name' }, { actor: moderator(index) })
    const sent: ReturnType<Room['cmd']>[] = []
    for (let index = 0; index < 13; index += 1) {
      room.connect('mod', moderator(index))
      room.cmd('mod', 'join_seat', {}, { actor: moderator(index) })
    }
    for (let index = 0; index < 13 && sent.length < ROOM_PENDING_ROOM_MAX; index += 1) {
      for (let count = 0; count < ROOM_PENDING_PER_USER_MAX && sent.length < ROOM_PENDING_ROOM_MAX; count += 1) sent.push(reset(index))
    }
    expect(sent.every((out) => out.effects.length === 1)).toBe(true)
    // The last moderator has room of its own, but the room has none.
    const refused = reset(12)
    expect(ack(refused)).toMatchObject({ ok: false, error: 'too-many-pending' })
    expect(refused.effects).toEqual([])
    // Past effect-timeout they still hold their places: their answers may still come.
    room.now += ROOM_EFFECT_TIMEOUT_MS
    expect(room.alarm().acks).toHaveLength(ROOM_PENDING_ROOM_MAX)
    expect(ack(reset(12))).toMatchObject({ ok: false, error: 'too-many-pending' })
    // An answer frees one.
    room.input({ type: 'effect_result', effectId: sent[0].effects[0].id, ok: true, result: { changed: true } })
    const again = reset(12)
    expect(again.effects).toHaveLength(1)
    // An answer that never comes (its effect-expired lost) is given up after ROOM_PENDING_KEEP_MS.
    const start = room.state.cmds.find((entry) => entry.pending?.effectId === sent[1].effects[0].id)!.at
    room.now = start + ROOM_PENDING_KEEP_MS - 1
    expect(room.alarm().logs.filter((line) => line.message === 'effect-given-up')).toEqual([])
    room.now = start + ROOM_PENDING_KEEP_MS
    const given = room.alarm()
    expect(given.acks).toEqual([])
    expect(given.logs.filter((line) => line.message === 'effect-given-up')).toHaveLength(ROOM_PENDING_ROOM_MAX - 1)
    expect(JSON.stringify(given.logs)).not.toContain(U.ana)
    expect(room.state.cmds.filter((entry) => entry.pending).map((entry) => entry.pending!.effectId)).toEqual([again.effects[0].id])
  })

  it('answers a repeated id past ROOM_PENDING_KEEP_MS once, with its effect-timeout, and gives it up once', () => {
    const room = resetRoom()
    const target = room.seat('ana')!.id
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-00000000beef'
    expect(room.cmd('mod', 'name_reset', { targetPlayerId: target, kind: 'display_name' }, { id }).effects).toHaveLength(1)
    room.now += ROOM_PENDING_KEEP_MS
    const repeated = room.cmd('mod', 'name_reset', { targetPlayerId: target, kind: 'display_name' }, { id })
    expect(repeated.acks).toEqual([{ socketId: 'socket-mod', id, ok: false, error: 'effect-timeout' }])
    expect(repeated.logs.filter((line) => line.message === 'effect-given-up')).toHaveLength(1)
    expect(room.state.cmds.find((record) => record.id === id)).not.toHaveProperty('pending')
  })

  it('counts toward the pending effects of the moderator', () => {
    const room = resetRoom()
    const target = room.seat('ana')!.id
    for (let index = 0; index < ROOM_PENDING_PER_USER_MAX; index += 1) room.cmd('mod', 'name_reset', { targetPlayerId: target, kind: 'club_name' })
    expect(ack(room.cmd('mod', 'name_reset', { targetPlayerId: target, kind: 'display_name' })).error).toBe('too-many-pending')
    expect(ack(room.cmd('mod', 'chat_moderate', { targetPlayerId: target, banHours: 1 })).error).toBe('too-many-pending')
  })
  it('keeps ROOM_PENDING_MODERATION_RESERVE places for moderation: reports never take them, also with mp-api down', () => {
    expect(ROOM_PENDING_MODERATION_RESERVE).toBe(16)
    const room = new Room(8)
    room.connect('creator')
    for (const who of ['ana', 'mod'] as const) {
      room.connect(who)
      room.cmd(who, 'join_seat', {})
    }
    for (let index = 0; index < ROOM_PENDING_PER_USER_MAX; index += 1) {
      room.at(index * ROOM_CHAT_RATE_WINDOW_MS).cmd('ana', 'chat_send', { clientMessageId: `msg-quota-${index}`, body: `m${index}` })
    }
    const lines = room.state.chat.map((line) => line.id)
    const account = (prefix: string, index: number, extra: Partial<RoomActor> = {}): Partial<RoomActor> => ({
      socketId: `socket-${prefix}${index}`,
      userId: `${prefix === 'r' ? '88888888-8888-4888-8888' : '99999999-9999-4999-8999'}-${String(index).padStart(12, '0')}`,
      userKey: `key-${prefix}${index}`,
      displayName: `${prefix} ${index}`,
      ...extra,
    })
    // Ten signed-in accounts with no seat report Ana's lines, five each: 48 of the 50 wait.
    const reports: ReturnType<Room['cmd']>[] = []
    for (let index = 0; index < 10; index += 1) {
      room.connect('creator', account('r', index))
      for (const line of lines) reports.push(room.cmd('creator', 'chat_report', { messageId: line, reason: 'spam' }, { actor: account('r', index) }))
    }
    const waiting = ROOM_PENDING_ROOM_MAX - ROOM_PENDING_MODERATION_RESERVE
    expect(reports.filter((out) => out.effects.length === 1)).toHaveLength(waiting)
    expect(reports.slice(waiting).map((out) => ack(out).error)).toEqual(['too-many-pending', 'too-many-pending'])
    // mp-api is down: every report gets effect-timeout and keeps its place for a late answer.
    room.now += ROOM_EFFECT_TIMEOUT_MS
    expect(room.alarm().acks.filter((entry) => entry.error === 'effect-timeout')).toHaveLength(waiting)
    expect(room.state.cmds.filter((record) => record.pending?.kind === 'chat_report')).toHaveLength(waiting)
    // The reporters have no effect of their own waiting in time any more, and still get no place.
    expect(ack(room.cmd('creator', 'chat_report', { messageId: lines[0], reason: 'spam' }, { actor: account('r', 0) })).error).toBe('too-many-pending')
    // The moderator still bans and resets.
    const target = room.seat('ana')!.id
    expect(room.cmd('mod', 'chat_moderate', { targetPlayerId: target, banHours: 1 }).effects).toHaveLength(1)
    expect(room.cmd('mod', 'name_reset', { targetPlayerId: target, kind: 'display_name' }).effects).toHaveLength(1)
    // The reserve is the moderation's whole: 14 more from three other seated moderators, then the room is full.
    const moderation: ReturnType<Room['cmd']>[] = []
    for (let index = 0; index < 3; index += 1) {
      room.connect('creator', account('m', index, { isModerator: true }))
      room.cmd('creator', 'join_seat', {}, { actor: account('m', index, { isModerator: true }) })
      for (let count = 0; count < ROOM_PENDING_PER_USER_MAX; count += 1) {
        moderation.push(room.cmd('creator', 'name_reset', { targetPlayerId: target, kind: 'club_name' }, { actor: account('m', index, { isModerator: true }) }))
      }
    }
    expect(moderation.slice(0, ROOM_PENDING_MODERATION_RESERVE - 2).every((out) => out.effects.length === 1)).toBe(true)
    expect(ack(moderation[ROOM_PENDING_MODERATION_RESERVE - 2])).toMatchObject({ ok: false, error: 'too-many-pending' })
    expect(room.state.cmds.filter((record) => record.pending)).toHaveLength(ROOM_PENDING_ROOM_MAX)
    // An answer to a report frees a place for one report, not more.
    room.input({ type: 'effect_result', effectId: reports[0].effects[0].id, ok: true, result: {} })
    expect(room.cmd('creator', 'chat_report', { messageId: lines[0], reason: 'spam' }, { actor: account('r', 0) }).effects).toHaveLength(1)
    expect(ack(room.cmd('creator', 'chat_report', { messageId: lines[1], reason: 'spam' }, { actor: account('r', 0) })).error).toBe('too-many-pending')
  })

  it.each([
    ['after the effect-timeout alarm', true],
    ['with no input at all after the commands', false],
  ])('gives up the effects past ROOM_PENDING_KEEP_MS before the caps of the first command, %s', (_label, alarmed) => {
    const room = new Room(8)
    room.connect('creator')
    for (const who of ['ana', 'mod'] as const) {
      room.connect(who)
      room.cmd(who, 'join_seat', {})
    }
    for (let index = 0; index < ROOM_PENDING_PER_USER_MAX; index += 1) {
      room.at(index * ROOM_CHAT_RATE_WINDOW_MS).cmd('ana', 'chat_send', { clientMessageId: `msg-keep-${index}`, body: `m${index}` })
    }
    const lines = room.state.chat.map((line) => line.id)
    const target = room.seat('ana')!.id
    const account = (prefix: 'r' | 'm', index: number): Partial<RoomActor> => ({
      socketId: `socket-${prefix}${index}`,
      userId: `${prefix === 'r' ? '88888888-8888-4888-8888' : '99999999-9999-4999-8999'}-${String(index).padStart(12, '0')}`,
      userKey: `key-${prefix}${index}`,
      displayName: `${prefix} ${index}`,
      ...(prefix === 'm' ? { isModerator: true } : {}),
    })
    const report = (index: number, line: string) => room.cmd('creator', 'chat_report', { messageId: line, reason: 'spam' }, { actor: account('r', index) })
    const fill = () => {
      const sent: ReturnType<Room['cmd']>[] = []
      for (let index = 0; index < 10; index += 1) for (const line of lines) sent.push(report(index, line))
      return sent
    }
    // The room is full: 48 reports and 16 resets of four seated moderators wait for mp-api.
    for (let index = 0; index < 10; index += 1) room.connect('creator', account('r', index))
    const reports = fill()
    const waiting = ROOM_PENDING_ROOM_MAX - ROOM_PENDING_MODERATION_RESERVE
    expect(reports.filter((out) => out.effects.length === 1)).toHaveLength(waiting)
    for (let index = 0; index < 4; index += 1) {
      room.connect('creator', account('m', index))
      room.cmd('creator', 'join_seat', {}, { actor: account('m', index) })
      for (let count = 0; count < ROOM_PENDING_MODERATION_RESERVE / 4; count += 1) {
        expect(room.cmd('creator', 'name_reset', { targetPlayerId: target, kind: 'club_name' }, { actor: account('m', index) }).effects).toHaveLength(1)
      }
    }
    expect(room.state.cmds.filter((record) => record.pending)).toHaveLength(ROOM_PENDING_ROOM_MAX)
    const last = Math.max(...room.state.cmds.filter((record) => record.pending).map((record) => record.at))
    if (alarmed) {
      room.now = last + ROOM_EFFECT_TIMEOUT_MS
      expect(room.alarm().acks.filter((entry) => entry.error === 'effect-timeout')).toHaveLength(ROOM_PENDING_ROOM_MAX)
    }
    // One ms before the last one falls due the room is still full.
    // Two hours on, the lobby has moved on by itself (room_status): only the effects asked count.
    const asked = (out: ReturnType<Room['cmd']>) => out.effects.filter((effect) => effect.kind !== 'room_status')
    room.now = last + ROOM_PENDING_KEEP_MS - 1
    const early = room.cmd('mod', 'name_reset', { targetPlayerId: target, kind: 'display_name' })
    expect(asked(early)).toEqual([])
    expect(early.acks.filter((entry) => entry.error !== 'effect-timeout')).toMatchObject([{ ok: false, error: 'too-many-pending' }])
    // Two hours after the last one, the first command finds every place free.
    room.now = last + ROOM_PENDING_KEEP_MS
    const first = room.cmd('mod', 'name_reset', { targetPlayerId: target, kind: 'display_name' })
    expect(asked(first)).toHaveLength(1)
    const givenUp = [...early.logs, ...first.logs].filter((line) => line.message === 'effect-given-up')
    expect(new Set(givenUp.map((line) => JSON.stringify(line))).size).toBe(ROOM_PENDING_ROOM_MAX)
    // One effect-timeout per record: only those that had none get it, with the give-up.
    const timeouts = [...early.acks, ...first.acks].filter((entry) => entry.error === 'effect-timeout')
    expect(timeouts).toHaveLength(alarmed ? 0 : ROOM_PENDING_ROOM_MAX)
    expect(new Set(timeouts.map((entry) => entry.id)).size).toBe(timeouts.length)
    expect(asked(room.cmd('mod', 'chat_moderate', { targetPlayerId: target, banHours: 1 }))).toHaveLength(1)
    // The reports get their 48 places again, and not one more.
    const again = fill()
    expect(again.filter((out) => asked(out).length === 1)).toHaveLength(waiting)
    expect(again.filter((out) => asked(out).length === 0).map((out) => ack(out).error)).toEqual(['too-many-pending', 'too-many-pending'])
    expect(room.alarm().logs.filter((line) => line.message === 'effect-given-up')).toEqual([])
  })
})

describe('mp room reducer: gifts paid in the room (gift_sync)', () => {
  // Ana pays a gift to Bia from the room; Mod sits too. The clock stays inside the 5-min lobby timer.
  function giftRoom(): Room {
    const room = new Room(6)
    room.connect('creator')
    for (const who of ['ana', 'bia', 'mod'] as const) {
      room.connect(who)
      room.cmd(who, 'join_seat', {})
    }
    return room
  }
  const GIFT_A = '0123456789abcdef0123456789abcdef'
  const GIFT_B = 'fedcba9876543210fedcba9876543210'
  function gift(id: string, at: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { id, at, payerUserId: U.ana, recipientUserId: U.bia, tier: 'member', ...extra }
  }
  function sync(room: Room, who: Who = 'ana') {
    const out = room.cmd(who, 'gift_sync', {})
    return { out, effect: out.effects.find((effect) => effect.kind === 'gift_sync') }
  }
  function answer(room: Room, effectId: string, gifts: unknown, ok = true) {
    return room.input({ type: 'effect_result', effectId, ok, ...(ok ? { result: { gifts } } : { error: 'effect-expired' }) })
  }

  it('asks mp-api for the gifts of the room at most every 10 s, and acks at once', () => {
    const room = giftRoom()
    const first = sync(room)
    expect(first.out.acks).toEqual([{ socketId: 'socket-ana', id: expect.any(String), ok: true, result: {} }])
    expect(first.effect).toEqual({ id: `${ROOM_ID}:${room.state.effectSeq}`, kind: 'gift_sync', roomId: ROOM_ID, roomCode: 'ABC2345' })
    expect(room.state.giftSync).toEqual({ effectId: first.effect!.id, at: room.now })
    // Another one inside the window (any seat): ok, nothing goes out now, and a read is due at the
    // end of the window.
    room.at(ROOM_GIFT_SYNC_MIN_MS - 1)
    const inside = sync(room, 'bia')
    expect(ack(inside.out)).toMatchObject({ ok: true })
    expect(inside.effect).toBeUndefined()
    expect(room.state.giftSync).toEqual({ effectId: first.effect!.id, at: T0, dueAt: T0 + ROOM_GIFT_SYNC_MIN_MS })
    // After it, a new read, which the room waits for in place of the first.
    room.at(ROOM_GIFT_SYNC_MIN_MS)
    const after = sync(room)
    expect(after.effect).toMatchObject({ kind: 'gift_sync' })
    expect(room.state.giftSync).toEqual({ effectId: after.effect!.id, at: room.now })
    expect(ROOM_GIFT_SYNC_MIN_MS).toBe(10_000)
  })

  it('sends by itself, at the end of the window, the read a gift_sync inside it left due', () => {
    const room = giftRoom()
    const first = sync(room)
    answer(room, first.effect!.id, [])
    expect(roomDeadline(room.state, room.now)).toBeGreaterThan(T0 + ROOM_GIFT_SYNC_MIN_MS)
    // Ana pays after the first read went out; her client asks inside the window, twice, then the
    // tab closes: nothing else reaches the room.
    room.at(3_000)
    expect(sync(room).effect).toBeUndefined()
    room.at(6_000)
    expect(ack(sync(room, 'bia').out)).toMatchObject({ ok: true })
    expect(room.state.giftSync).toEqual({ effectId: null, at: T0, dueAt: T0 + ROOM_GIFT_SYNC_MIN_MS })
    room.input({ type: 'disconnect', socketId: 'socket-ana' })
    expect(roomDeadline(room.state, room.now)).toBe(T0 + ROOM_GIFT_SYNC_MIN_MS)
    // An alarm before its time sends nothing.
    room.at(ROOM_GIFT_SYNC_MIN_MS - 1)
    expect(room.alarm().effects).toEqual([])
    // The alarm at its time: one read, and the mark goes.
    room.at(ROOM_GIFT_SYNC_MIN_MS)
    const due = room.alarm()
    expect(due.effects).toEqual([{ id: `${ROOM_ID}:${room.state.effectSeq}`, kind: 'gift_sync', roomId: ROOM_ID, roomCode: 'ABC2345' }])
    expect(room.state.giftSync).toEqual({ effectId: due.effects[0].id, at: room.now })
    expect(roomDeadline(room.state, room.now)).toBeGreaterThan(room.now + ROOM_GIFT_SYNC_MIN_MS)
    const shown = answer(room, due.effects[0].id, [gift(GIFT_A, T0 + 2_000)])
    expect(shown.events.filter((event) => event.event === 'gift').map((event) => event.data)).toEqual([
      { giftEvents: [expect.objectContaining({ id: GIFT_A, payerName: 'Ana', recipientName: 'Bia' })] },
    ])
    expect(room.at(ROOM_GIFT_SYNC_MIN_MS).alarm().effects).toEqual([])
  })

  it('keeps one read per window: the due mark survives the answer of the read before it, and a gift_sync at its time sends it once', () => {
    const room = giftRoom()
    const first = sync(room)
    room.at(4_000)
    sync(room)
    // The first read answers after the mark: the mark stays.
    answer(room, first.effect!.id, [])
    expect(room.state.giftSync).toEqual({ effectId: null, at: T0, dueAt: T0 + ROOM_GIFT_SYNC_MIN_MS })
    // Any input from that time on sends it: here a chat line, before the alarm.
    room.at(ROOM_GIFT_SYNC_MIN_MS)
    const chat = room.cmd('mod', 'chat_send', { clientMessageId: 'msg-gift-due-01', body: 'oi' })
    expect(chat.effects.filter((effect) => effect.kind === 'gift_sync')).toHaveLength(1)
    expect(room.state.giftSync!.dueAt).toBeUndefined()
    // A gift_sync at the time of a mark sends the read itself, once.
    room.at(ROOM_GIFT_SYNC_MIN_MS + 2_000)
    sync(room)
    room.at(2 * ROOM_GIFT_SYNC_MIN_MS)
    const at = sync(room)
    expect(at.out.effects.filter((effect) => effect.kind === 'gift_sync')).toHaveLength(1)
    expect(room.state.giftSync).toEqual({ effectId: at.effect!.id, at: room.now })
  })

  it('sends a read left due in a finished room too, where its gifts still show', () => {
    const room = giftRoom()
    sync(room)
    room.at(ROOM_LIFETIME_MS).alarm()
    expect(room.state.status).toBe('finished')
    const last = room.cmd('ana', 'gift_sync', {})
    room.at(ROOM_LIFETIME_MS + 1_000)
    room.cmd('ana', 'gift_sync', {})
    const due = ROOM_LIFETIME_MS + ROOM_GIFT_SYNC_MIN_MS
    expect(room.state.giftSync).toEqual({ effectId: last.effects[0].id, at: T0 + ROOM_LIFETIME_MS, dueAt: T0 + due })
    expect(roomDeadline(room.state, room.now)).toBe(T0 + due)
    expect(room.at(due).alarm().effects).toMatchObject([{ kind: 'gift_sync' }])
    expect(roomDeadline(room.state, room.now)).toBeNull()
  })

  it('takes the command from a seated account only', () => {
    const room = giftRoom()
    expect(ack(room.cmd(null, 'gift_sync', {})).error).toBe('player-not-found')
    room.connect('carla')
    expect(ack(room.cmd('carla', 'gift_sync', {})).error).toBe('player-not-found')
    room.cmd('bia', 'leave', {})
    expect(ack(room.cmd('bia', 'gift_sync', {})).error).toBe('player-left')
    expect(room.allEffects().filter((effect) => effect.kind === 'gift_sync')).toEqual([])
    expect(room.state.giftSync).toBeNull()
  })

  it('shows the gifts mp-api answered: names of the seats, the member frame of the recipient, no account id', () => {
    const room = giftRoom()
    const { effect } = sync(room)
    expect(room.seat('bia')!.isMember).toBe(false)
    room.at(2_000)
    const done = answer(room, effect!.id, [gift(GIFT_A, T0 + 1_000)])
    expect(room.state.gifts).toEqual([{ id: GIFT_A, at: T0 + 1_000, payerUserId: U.ana, recipientUserId: U.bia, tier: 'member' }])
    expect(room.state.giftSync).toEqual({ effectId: null, at: T0 })
    const notice = { id: GIFT_A, at: new Date(T0 + 1_000).toISOString(), payerName: 'Ana', recipientName: 'Bia', tier: 'member' }
    expect(done.events.map((event) => event.event)).toEqual(['player', 'gift'])
    expect(done.events[0].data).toMatchObject({ player: { id: room.seat('bia')!.id, is_member: true } })
    expect(done.events[1].data).toEqual({ giftEvents: [notice] })
    expect(room.seat('bia')!.isMember).toBe(true)
    const snapshot = roomSnapshot(room.state, null, room.now)
    expect((snapshot.room.settings as Record<string, unknown>).giftEvents).toEqual([notice])
    // The accounts stay in the room: neither the event nor the snapshot names them.
    for (const text of [JSON.stringify(done.events), JSON.stringify(snapshot)]) {
      expect(text).not.toContain(U.ana)
      expect(text).not.toContain(U.bia)
    }
    // A repeated answer of that read changes nothing.
    const again = answer(room, effect!.id, [gift(GIFT_A, T0 + 1_000)])
    expect(again.events).toEqual([])
    expect(again.logs).toEqual([])
    // A later read answers the whole list again: the gift the room holds is not added twice.
    const later = room.at(ROOM_GIFT_SYNC_MIN_MS).cmd('ana', 'gift_sync', {}).effects[0]
    const same = answer(room, later.id, [gift(GIFT_A, T0 + 1_000, { tier: 'patron' })])
    expect(same.events).toEqual([])
    expect(room.state.gifts).toEqual([{ id: GIFT_A, at: T0 + 1_000, payerUserId: U.ana, recipientUserId: U.bia, tier: 'member' }])
    const next = room.at(2 * ROOM_GIFT_SYNC_MIN_MS).cmd('ana', 'gift_sync', {}).effects[0]
    answer(room, next.id, [gift(GIFT_A, T0 + 1_000), gift(GIFT_B, T0 + 3_000)])
    expect(room.state.gifts.map((entry) => entry.id)).toEqual([GIFT_A, GIFT_B])
  })

  it('shows the names of the seats as the legacy snapshot does (publicRoomGiftEvents), then a chat line, then Jogador', () => {
    const room = giftRoom()
    // Carla writes in the chat without a seat row (she left the lobby and her slot went to Admin).
    room.connect('carla')
    room.cmd('carla', 'join_seat', {})
    room.cmd('carla', 'chat_send', { clientMessageId: 'msg-gift-0001', body: 'oi' })
    room.cmd('carla', 'leave', {})
    room.connect('admin')
    room.cmd('admin', 'join_seat', {})
    expect(room.state.seats.some((seat) => seat.userId === U.carla)).toBe(false)
    const { effect } = sync(room)
    const stranger = '33333333-3333-4333-8333-333333333333'
    answer(room, effect!.id, [
      gift(GIFT_A, T0 + 1_000),
      gift(GIFT_B, T0 + 2_000, { payerUserId: null, recipientUserId: U.carla, tier: 'patron' }),
      gift('00000000000000000000000000000001', T0 + 3_000, { recipientUserId: stranger }),
    ])
    const legacySeats = room.state.seats.map((seat) => ({ auth_user_id: seat.userId, display_name: seat.displayName, is_cpu: seat.isCpu, draft_status: seat.draftStatus, joined_at: new Date(seat.joinedAt).toISOString() }))
    const seated = roomGiftSeatNames(legacySeats)
    const legacyEvents = [
      { id: GIFT_A, at: new Date(T0 + 1_000).toISOString(), payerName: 'x', recipientName: 'x', payerUserId: U.ana, recipientUserId: U.bia, tier: 'member' },
      { id: GIFT_B, at: new Date(T0 + 2_000).toISOString(), payerName: 'Jogador', recipientName: 'x', recipientUserId: U.carla, tier: 'patron' },
      { id: '00000000000000000000000000000001', at: new Date(T0 + 3_000).toISOString(), payerName: 'x', recipientName: 'x', payerUserId: U.ana, recipientUserId: stranger, tier: 'member' },
    ]
    // Where the legacy room reads a profile, this one reads the account's chat line.
    expect(roomGiftNotices(room.state)).toEqual(publicRoomGiftEvents(legacyEvents, (account) => seated.get(account) ?? (account === U.carla ? 'Carla' : undefined)))
    expect(roomGiftNotices(room.state).map((notice) => [notice.payerName, notice.recipientName])).toEqual([['Ana', 'Bia'], ['Jogador', 'Carla'], ['Ana', 'Jogador']])
  })

  it('follows a name reset and a seat that goes away, with one gift event each', () => {
    const room = giftRoom()
    const { effect } = sync(room)
    answer(room, effect!.id, [gift(GIFT_A, T0 + 1_000)])
    const reset = room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('ana')!.id, kind: 'display_name' }).effects[0]
    const renamed = room.input({ type: 'effect_result', effectId: reset.id, ok: true, result: { changed: true, displayName: 'Jogador0123456789ABCDEF' } })
    expect(renamed.events.filter((event) => event.event === 'gift').map((event) => event.data)).toEqual([{ giftEvents: [expect.objectContaining({ payerName: 'Jogador0123456789ABCDEF', recipientName: 'Bia' })] }])
    // Bia leaves the lobby and Carla takes her slot: Bia's row goes, and she wrote nothing.
    room.cmd('bia', 'leave', {})
    room.connect('carla')
    const taken = room.cmd('carla', 'join_seat', {})
    expect(room.state.seats.some((seat) => seat.userId === U.bia)).toBe(false)
    expect(taken.events.filter((event) => event.event === 'gift').map((event) => event.data)).toEqual([{ giftEvents: [expect.objectContaining({ recipientName: 'Jogador' })] }])
  })

  it('keeps a gift recipient a member against a ticket issued before the payment', () => {
    const room = giftRoom()
    const { effect } = sync(room)
    answer(room, effect!.id, [gift(GIFT_A, T0 + 1_000)])
    // Bia comes back with a ticket that does not carry the membership yet.
    room.cmd('bia', 'join_seat', {}, { actor: { socketId: 'socket-bia-2', isMember: false } })
    expect(room.seat('bia')!.isMember).toBe(true)
    room.cmd('bia', 'leave', {})
    room.cmd('bia', 'join_seat', {}, { actor: { socketId: 'socket-bia-3', isMember: false } })
    expect(room.seat('bia')!.isMember).toBe(true)
    // Another account's old ticket is not touched.
    room.cmd('ana', 'join_seat', {}, { actor: { socketId: 'socket-ana-2', isMember: false } })
    expect(room.seat('ana')!.isMember).toBe(false)
  })

  it('keeps the newest gifts, oldest first, and frames only the recipients of the ones it keeps', () => {
    const room = giftRoom()
    const id = (n: number) => n.toString(16).padStart(32, '0')
    const first = sync(room).effect!
    answer(room, first.id, Array.from({ length: 15 }, (_, n) => gift(id(n + 10), T0 + (n + 10) * 1000)))
    expect(room.state.gifts.map((entry) => entry.id)).toEqual(Array.from({ length: 15 }, (_, n) => id(n + 10)))
    // Ten more, five of them older than every gift the room holds, one for an account in the room.
    const second = room.at(ROOM_GIFT_SYNC_MIN_MS).cmd('ana', 'gift_sync', {}).effects[0]
    const older = Array.from({ length: 5 }, (_, n) => gift(id(n), T0 + n * 1000, { recipientUserId: U.mod }))
    const newer = Array.from({ length: 5 }, (_, n) => gift(id(n + 30), T0 + (n + 30) * 1000))
    answer(room, second.id, [...older, ...newer])
    expect(ROOM_GIFTS_MAX).toBe(ROOM_GIFT_EVENT_LIMIT)
    expect(room.state.gifts).toHaveLength(ROOM_GIFTS_MAX)
    expect(room.state.gifts.map((entry) => entry.id)).toEqual([...Array.from({ length: 15 }, (_, n) => id(n + 10)), ...Array.from({ length: 5 }, (_, n) => id(n + 30))])
    // The gifts to Mod fell off at once: no member frame for them.
    expect(room.seat('mod')!.isMember).toBe(false)
    // At most the 20 newest of an answer are read.
    const third = room.at(2 * ROOM_GIFT_SYNC_MIN_MS).cmd('ana', 'gift_sync', {}).effects[0]
    answer(room, third.id, [gift(id(99), T0 + 99_000, { recipientUserId: U.mod }), ...Array.from({ length: 20 }, (_, n) => gift(id(n + 40), T0 + (n + 40) * 1000))])
    expect(room.state.gifts.map((entry) => entry.id)).toEqual(Array.from({ length: 20 }, (_, n) => id(n + 40)))
    expect(room.seat('mod')!.isMember).toBe(false)
  })

  it('reads every field of an answer, skips a gift it cannot read and logs ids only', () => {
    const room = giftRoom()
    const { effect } = sync(room)
    const out = answer(room, effect!.id, [
      gift(GIFT_A, T0 + 1_000, { payerUserId: 'ABCDEF01-2345-4678-9ABC-DEF012345678', payerName: 'ignored', extra: true }),
      gift('0123', T0),
      gift(GIFT_B.toUpperCase(), T0),
      gift(GIFT_B, String(T0)),
      gift(GIFT_B, 0),
      gift(GIFT_B, 1.5),
      gift(GIFT_B, T0, { tier: 'gold' }),
      gift(GIFT_B, T0, { payerUserId: 'not-a-uuid' }),
      gift(GIFT_B, T0, { recipientUserId: 7 }),
      gift(GIFT_B, T0, { recipientUserId: undefined }),
      gift(GIFT_B, T0, { payerUserId: null }),
      'x',
      null,
    ])
    expect(room.state.gifts).toEqual([
      { id: GIFT_B, at: T0, payerUserId: null, recipientUserId: U.bia, tier: 'member' },
      { id: GIFT_A, at: T0 + 1_000, payerUserId: 'abcdef01-2345-4678-9abc-def012345678', recipientUserId: U.bia, tier: 'member' },
    ])
    expect(out.logs).toEqual([{ level: 'warn', message: 'gift-sync-skipped', data: { roomId: ROOM_ID, effectId: effect!.id, skipped: 11 } }])
  })

  it('logs an answer it cannot read or a refusal, and stops waiting for that read', () => {
    for (const [result, message] of [[{ gifts: 'x' }, 'gift-sync-unreadable'], [{}, 'gift-sync-unreadable'], [null, 'gift-sync-failed']] as const) {
      const room = giftRoom()
      const { effect } = sync(room)
      const out = result
        ? room.input({ type: 'effect_result', effectId: effect!.id, ok: true, result })
        : answer(room, effect!.id, null, false)
      expect(out.logs).toEqual([{ level: 'warn', message, data: message === 'gift-sync-failed' ? { roomId: ROOM_ID, effectId: effect!.id, error: 'effect-expired' } : { roomId: ROOM_ID, effectId: effect!.id } }])
      expect(room.state.gifts).toEqual([])
      expect(room.state.giftSync).toEqual({ effectId: null, at: T0 })
      expect(out.events).toEqual([])
    }
  })

  it('shows a gift in a finished room, without the member frame', () => {
    const room = giftRoom()
    const { effect } = sync(room)
    room.at(ROOM_LIFETIME_MS).alarm()
    expect(room.state.status).toBe('finished')
    // A finished room still takes the read, as a legacy finished room still shows its notices.
    const late = room.cmd('ana', 'gift_sync', {})
    expect(ack(late)).toMatchObject({ ok: true })
    const done = answer(room, late.effects[0].id, [gift(GIFT_A, T0 + 1_000)])
    expect(done.events.map((event) => event.event)).toEqual(['gift'])
    expect(room.seat('bia')!.isMember).toBe(false)
    // The first read, answered after the second went out, is not the one the room waits for.
    expect(answer(room, effect!.id, [gift(GIFT_B, T0)]).events).toEqual([])
    expect(room.state.gifts.map((entry) => entry.id)).toEqual([GIFT_A])
  })
})

describe('mp room reducer: events, resync and the wire', () => {
  it('numbers events without gaps and resumes from the log', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    const events = room.allEvents()
    expect(events.map((event) => event.seq)).toEqual(Array.from({ length: events.length }, (_, index) => index + 1))
    expect(roomEventsSince(room.state, 0)).toEqual(events)
    expect(roomEventsSince(room.state, room.state.seq)).toEqual([])
    expect(roomEventsSince(room.state, room.state.seq + 1)).toBeNull()
    // Small presence events reach the count cap before the byte cap.
    for (let index = 0; index < ROOM_EVENT_LOG_MAX + 10; index += 1) {
      room.at(index + 1).cmd('ana', 'presence', { idle: index % 2 === 0 })
    }
    expect(room.state.events).toHaveLength(ROOM_EVENT_LOG_MAX)
    expect(roomEventsSince(room.state, 1)).toBeNull()
    expect(roomEventsSince(room.state, room.state.seq - 3)).toHaveLength(3)
  })

  it('answers resync with the snapshot of the viewer and the chat, never cached', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const first = ack(room.cmd('ana', 'resync', {}, { id }))
    expect(first.result).toMatchObject({ seq: room.state.seq, chat: [] })
    const snapshot = first.result!.snapshot as ReturnType<typeof roomSnapshot>
    expect(snapshot.players.find((player) => player.id === room.seat('ana')!.id)?.xi).toEqual(xi('S2'))
    room.cmd('bia', 'chat_send', { clientMessageId: 'msg-resync-01', body: 'oi' })
    expect((ack(room.cmd('ana', 'resync', {}, { id })).result!.chat as unknown[]).length).toBe(1)
  })

  it('builds frames the protocol accepts, with no account id, e-mail or client message id', () => {
    const room = lobbyOfThree()
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-wire-0001', body: 'oi' })
    room.cmd('creator', 'start_draft', {})
    room.at(1000).disconnect('bia')
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-wire-0002', body: 'x' })
    const frames: string[] = []
    for (const event of room.allEvents()) {
      frames.push(encodeServerMessage({ type: 'event', seq: event.seq, event: event.event, data: event.data, serverTime: event.at } as MpServerMessage))
    }
    for (const out of room.outputs) {
      for (const entry of out.acks) {
        frames.push(encodeServerMessage({ type: 'ack', id: entry.id, ok: entry.ok, ...(entry.error ? { error: entry.error } : {}), ...(entry.result ? { result: entry.result } : {}), serverTime: room.now } as MpServerMessage))
      }
    }
    frames.push(encodeServerMessage({ type: 'welcome', v: 1, role: 'seat', playerId: room.seat('ana')!.id, seq: room.state.seq, serverTime: room.now, capabilities: {}, snapshot: roomSnapshot(room.state, room.seat('ana')!.id, room.now) }))
    expect(frames.length).toBeGreaterThan(10)
    const all = frames.join('\n')
    for (const userId of Object.values(U)) expect(all).not.toContain(userId)
    expect(all).not.toContain('msg-wire-0001')
    expect(all).not.toContain('socket-')
  })

  it('reads every op the protocol parses, and leaves the input state as it was', () => {
    const room = lobbyOfThree()
    const frozen = structuredClone(room.state)
    const deepFreeze = (value: unknown): void => {
      if (value && typeof value === 'object') {
        Object.freeze(value)
        for (const inner of Object.values(value)) deepFreeze(inner)
      }
    }
    deepFreeze(room.state)
    const parsed = parseClientMessage(JSON.stringify({ type: 'cmd', id: 'EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEEE', op: 'chat_send', args: { clientMessageId: 'msg-parse-01', body: ' oi\u0000 ' } }))
    if (!parsed.ok || parsed.message.type !== 'cmd') throw new Error('parse')
    const out = reduceRoom(room.state, { ...parsed.message, actor: actor('ana') } as RoomInput, room.now, room.h.deps)
    expect(room.state).toEqual(frozen)
    expect(out.state.chat[0].body).toBe('oi')
    expect(out.acks[0].id).toBe('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
  })

  it('is deterministic: the same inputs give the same outputs', () => {
    const run = () => {
      const room = lobbyOfThree()
      room.at(1000).cmd('ana', 'chat_send', { clientMessageId: 'msg-det-0001', body: 'oi' })
      room.cmd('creator', 'start_draft', {})
      room.at(2000).disconnect('bia')
      room.at(2000 + ROOM_STALE_MS).alarm()
      return JSON.stringify(room.outputs)
    }
    expect(run()).toBe(run())
  })
})


describe('mp room reducer: a seat id never passes to another account (review of 850aeaf1, item 1)', () => {
  // Ana speaks and leaves; Carla takes the same slot. A ban aimed at Ana's seat id must not reach
  // Carla, whether or not the client says whose seat it meant.
  function reusedSlot(): { room: Room; anaSeat: string } {
    const room = new Room(4)
    room.connect('creator')
    for (const who of ['ana', 'mod'] as const) {
      room.connect(who)
      room.cmd(who, 'join_seat', {})
    }
    const anaSeat = room.seat('ana')!.id
    expect(room.seat('ana')?.slot).toBe(2)
    room.at(1000).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-abuse1', body: 'abuso' })
    room.at(2000).cmd('ana', 'leave', {})
    room.connect('carla')
    room.at(3000).cmd('carla', 'join_seat', {})
    room.at(4000).cmd('carla', 'chat_send', { clientMessageId: 'msg-carla-0001', body: 'oi' })
    return { room, anaSeat }
  }

  it('refuses a ban of the old seat id once another account holds the slot', () => {
    const { room, anaSeat } = reusedSlot()
    expect(room.seat('carla')).toMatchObject({ slot: 2 })
    expect(room.seat('carla')!.id).not.toBe(anaSeat)
    const out = room.cmd('mod', 'chat_moderate', { targetPlayerId: anaSeat, banHours: 1 })
    expect(ack(out)).toMatchObject({ ok: false, error: 'invalid-chat-ban-target' })
    expect(out.effects).toEqual([])
    expect(room.state.cmds.some((record) => record.pending)).toBe(false)
    // Ana's line still points at her old seat id: the moderation sheet of that line cannot reach Carla.
    expect(roomChatHistory(room.state)[0]).toMatchObject({ player_id: anaSeat, author_user_key: 'key-ana' })
    // A ban of Carla's own seat reaches Carla, with only her line as the target's.
    const carla = room.cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('carla')!.id, banHours: 1 })
    const effect = carla.effects[0]
    if (effect?.kind !== 'chat_moderate') throw new Error('kind')
    expect(effect).toMatchObject({ targetUserId: U.carla, targetSeatId: room.seat('carla')!.id })
    expect(effect.context.map((line) => [line.body, line.is_target])).toEqual([['abuso', false], ['oi', true]])
    // Every player event names one account per seat id, for the life of the room.
    const keys = new Map<string, Set<unknown>>()
    for (const event of room.allEvents().filter((entry) => entry.event === 'player')) {
      const player = event.data.player as Record<string, unknown>
      if (player.user_key == null) continue
      keys.set(player.id as string, (keys.get(player.id as string) ?? new Set()).add(player.user_key))
    }
    for (const set of keys.values()) expect(set.size).toBe(1)
  })

  it('picks the target lines by the account that wrote them (review item 8)', () => {
    const { room, anaSeat } = reusedSlot()
    // Ana comes back to another slot, with another seat id, and speaks again.
    room.connect('ana')
    room.at(5000).cmd('ana', 'join_seat', {})
    expect(room.seat('ana')).toMatchObject({ slot: 4 })
    expect(room.seat('ana')!.id).not.toBe(anaSeat)
    // 30 lines of the others push Ana's first line out of the room's last 30.
    const fillers = Array.from({ length: 30 }, (_, index) => `f${index}`)
    for (const [index, body] of fillers.entries()) {
      room.at(10_000 + index * 5000).cmd((['creator', 'mod', 'carla'] as const)[index % 3], 'chat_send', { clientMessageId: `msg-fill-${String(index).padStart(5, '0')}`, body })
    }
    room.at(200_000).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-abuse2', body: 'abuso de novo' })
    expect(room.state.status).toBe('lobby')
    const out = room.cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('ana')!.id, banHours: 1 })
    const effect = out.effects[0]
    if (effect?.kind !== 'chat_moderate') throw new Error('kind')
    expect(effect.targetUserId).toBe(U.ana)
    // Her line from the old seat comes in as one of her last 10, and is hers.
    expect(effect.context.map((line) => [line.body, line.is_target])).toEqual([
      ['abuso', true],
      ...fillers.slice(1).map((body) => [body, false]),
      ['abuso de novo', true],
    ])
  })
})

describe('mp room reducer: an idle socket that closes keeps the idle beat (review item 2)', () => {
  it('pins the lag of the legacy idle beat', () => {
    const sql = readFileSync(resolve(rootDir, 'supabase/migrations/0202_multiplayer_engine_v8.sql'), 'utf8')
    expect(sql).toContain("when v_idle_for_ms >= 600000 then p_now - interval '181 seconds'")
    expect(sql).toContain("else p_now - interval '91 seconds'")
    expect(ROOM_IDLE_BEAT_LAG_MS).toBe(91_000)
    expect(ROOM_IDLE_EVICTED_BEAT_LAG_MS).toBe(181_000)
  })

  it('keeps a lobby seat ~89 s after an idle socket closes, not 0', () => {
    const room = new Room(4)
    room.connect('creator')
    room.connect('ana')
    room.cmd('ana', 'join_seat', {})
    room.at(0).cmd('ana', 'presence', { idle: true })
    // The app goes to the background and the socket closes 4 min later.
    const closed = room.at(4 * 60_000).disconnect('ana')
    expect(closed.effects).toEqual([])
    expect(room.seat('ana')?.draftStatus).toBe('joined')
    expect(room.seat('ana')?.lastSeenAt).toBe(room.now - ROOM_IDLE_BEAT_LAG_MS)
    expect(seatPresence(room.state, room.seat('ana')!, room.now)).toBe('away')
    const staleAt = room.now - ROOM_IDLE_BEAT_LAG_MS + ROOM_STALE_MS
    expect(staleAt - room.now).toBe(89_000)
    expect(roomDeadline(room.state, room.now)).toBe(staleAt)
    room.at(staleAt - T0 - 1).alarm()
    expect(room.seat('ana')).toBeDefined()
    // A reconnect inside those 89 s keeps the seat.
    const back = new Room(4)
    back.connect('creator')
    back.connect('ana')
    back.cmd('ana', 'join_seat', {})
    back.at(0).cmd('ana', 'presence', { idle: true })
    back.at(4 * 60_000).disconnect('ana')
    back.at(4 * 60_000 + 60_000).connect('ana')
    expect(back.seat('ana')?.draftStatus).toBe('joined')
    // Without one, the seat leaves at the mark.
    expect(room.at(staleAt - T0).alarm().effects).toContainEqual(expect.objectContaining({ kind: 'seat_released', userId: U.ana }))
    expect(room.seat('ana')).toBeUndefined()
  })

  it('gives 181 s back once the socket was idle for 10 min', () => {
    const room = lobbyOfThree()
    room.h.liveResult = () => ({ ok: false, error: 'no-round' })
    confirmAll(room, ['creator', 'ana', 'bia'])
    room.at(0).cmd('bia', 'presence', { idle: true })
    room.at(ROOM_IDLE_EVICTION_MS + 60_000).disconnect('bia')
    expect(room.seat('bia')?.lastSeenAt).toBe(room.now - ROOM_IDLE_EVICTED_BEAT_LAG_MS)
    expect(seatPresence(room.state, room.seat('bia')!, room.now)).toBe('stale')
    // A socket that was not idle keeps the seat from the moment it closed.
    room.disconnect('ana')
    expect(room.seat('ana')?.lastSeenAt).toBe(room.now)
  })
})

describe('mp room reducer: host grace, ban answers and tickets (review items 5 to 7)', () => {
  it('drops the grace mark at the alarm of its own deadline', () => {
    const room = lobbyOfThree()
    room.h.draftResult = () => ({ ok: false, error: 'draft-verifier-unavailable' })
    room.at(1000).disconnect('creator')
    room.at(1000 + ROOM_STALE_MS).alarm()
    const mark = room.state.hostReassignedAt!
    expect(mark).toBe(room.now)
    room.at(mark - T0 + ROOM_HOST_RETURN_GRACE_MS).alarm()
    expect(room.state.hostReassignedAt).toBeNull()
    expect(roomSnapshot(room.state, null, room.now).room.settings).not.toHaveProperty('hostReassignedAt')
  })

  it('reads bannedUntil as epoch ms or ISO, null as permanent, and anything else as what was asked', () => {
    const cases: [Record<string, unknown> | undefined, { banHours: number } | { permanent: true }, (now: number) => number | null][] = [
      [{ bannedUntil: '2026-12-01T12:00:00.000Z' }, { banHours: 2 }, () => Date.parse('2026-12-01T12:00:00.000Z')],
      [{ bannedUntil: T0 + 5000 }, { banHours: 2 }, () => T0 + 5000],
      [{ bannedUntil: null }, { banHours: 2 }, () => null],
      [{}, { banHours: 2 }, (now) => now + 2 * 3_600_000],
      [undefined, { banHours: 3 }, (now) => now + 3 * 3_600_000],
      [{ bannedUntil: 1.5 }, { banHours: 2 }, (now) => now + 2 * 3_600_000],
      [{ bannedUntil: 'amanhã' }, { banHours: 2 }, (now) => now + 2 * 3_600_000],
      [{ bannedUntil: 'x' }, { permanent: true }, () => null],
    ]
    for (const [result, ask, expected] of cases) {
      const room = new Room(4)
      room.connect('creator')
      room.connect('mod')
      room.cmd('mod', 'join_seat', {})
      room.connect('ana')
      room.cmd('ana', 'join_seat', {})
      const out = room.cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('ana')!.id, ...ask })
      room.at(1000)
      const done = room.input({ type: 'effect_result', effectId: out.effects[0].id, ok: true, ...(result ? { result } : {}) })
      const until = expected(room.now)
      expect(room.state.chatBans).toEqual([{ userId: U.ana, until, at: room.now }])
      expect(done.acks[0]).toMatchObject({ ok: true, result: { bannedUntil: until == null ? null : new Date(until).toISOString() } })
    }
  })

  it('ignores the ban of a ticket issued before the last unban, and keeps a newer one', () => {
    const room = new Room(4)
    room.connect('creator')
    room.connect('mod')
    room.cmd('mod', 'join_seat', {})
    room.connect('ana')
    room.cmd('ana', 'join_seat', {})
    const ban = room.at(1000).cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('ana')!.id, permanent: true })
    room.input({ type: 'effect_result', effectId: ban.effects[0].id, ok: true, result: { bannedUntil: null } })
    const unban = room.at(2000).cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('ana')!.id, unban: true })
    room.at(3000).input({ type: 'effect_result', effectId: unban.effects[0].id, ok: true, result: {} })
    expect(room.state.chatUnbans).toEqual([{ userId: U.ana, at: T0 + 3000 }])
    // Ana reconnects with the ticket she got before the unban: it still says permanent.
    room.connect('ana', { socketId: 'socket-ana-old', chatBan: { until: null }, ticketIssuedAt: T0 + 500 })
    expect(room.state.chatBans).toEqual([])
    expect(ack(room.at(4000).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-unban1', body: 'oi' })).ok).toBe(true)
    // A ticket issued after the unban carries a new ban from elsewhere: it counts.
    room.connect('ana', { socketId: 'socket-ana-new', chatBan: { until: null }, ticketIssuedAt: T0 + 3500 })
    expect(ack(room.at(20_000).cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-unban2', body: 'oi' })).error).toBe('chat-banned')
    // An unban sent by mp-api counts too, and a ticket without an issue time is trusted.
    room.at(21_000).input({ type: 'chat_ban', userId: U.ana, ban: null })
    room.connect('ana', { socketId: 'socket-ana-x', chatBan: { until: null }, ticketIssuedAt: null })
    expect(room.state.chatBans).toEqual([{ userId: U.ana, until: null, at: room.now }])
  })

  it('keeps the last ROOM_CHAT_UNBANS_MAX unbans', () => {
    const room = new Room(4)
    for (let index = 0; index < ROOM_CHAT_UNBANS_MAX + 3; index += 1) {
      room.input({ type: 'chat_ban', userId: `44444444-4444-4444-8444-${String(index).padStart(12, '0')}`, ban: null })
    }
    expect(room.state.chatUnbans).toHaveLength(ROOM_CHAT_UNBANS_MAX)
    expect(room.state.chatUnbans[0].userId).toBe('44444444-4444-4444-8444-000000000003')
  })
})

describe('mp room reducer: effects that do not answer (review item 4)', () => {
  function modRoom(): Room {
    const room = new Room(4)
    room.connect('creator')
    for (const who of ['mod', 'ana'] as const) {
      room.connect(who)
      room.cmd(who, 'join_seat', {})
    }
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-ana-pend01', body: 'linha' })
    return room
  }

  it('lets an account wait for at most 5 effects, and answers effect-timeout after 60 s', () => {
    const room = modRoom()
    const target = room.seat('ana')!.id
    const sent = Array.from({ length: ROOM_PENDING_PER_USER_MAX }, (_, index) => room.at(index).cmd('mod', 'chat_moderate', { targetPlayerId: target, banHours: index + 1 }))
    expect(sent.every((out) => out.acks.length === 0 && out.effects.length === 1)).toBe(true)
    const extra = room.cmd('mod', 'chat_moderate', { targetPlayerId: target, banHours: 9 })
    expect(ack(extra)).toMatchObject({ ok: false, error: 'too-many-pending' })
    expect(extra.effects).toEqual([])
    // Another account is not held by the moderator's queue.
    expect(room.cmd('creator', 'chat_report', { messageId: room.state.chat[0].id, reason: 'spam' }).effects).toHaveLength(1)
    expect(roomDeadline(room.state, room.now)).toBe(T0 + ROOM_EFFECT_TIMEOUT_MS)
    const timeout = room.at(ROOM_EFFECT_TIMEOUT_MS).alarm()
    expect(timeout.acks).toEqual([{ socketId: 'socket-mod', id: expect.any(String), ok: false, error: 'effect-timeout' }])
    // The other 4 bans, and the report sent with the last of them.
    expect(room.at(ROOM_EFFECT_TIMEOUT_MS + 4).alarm().acks.map((entry) => [entry.socketId, entry.error])).toEqual([
      ...Array.from({ length: 4 }, () => ['socket-mod', 'effect-timeout']),
      ['socket-creator', 'effect-timeout'],
    ])
    // The moderator may send again.
    expect(room.cmd('mod', 'chat_moderate', { targetPlayerId: target, banHours: 1 }).effects).toHaveLength(1)
  })

  it('applies a late answer without a second ack, and lets a timed-out report be sent again', () => {
    const room = modRoom()
    const ban = room.cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('ana')!.id, banHours: 1 })
    const report = room.cmd('creator', 'chat_report', { messageId: room.state.chat[0].id, reason: 'spam' })
    room.at(ROOM_EFFECT_TIMEOUT_MS).alarm()
    const late = room.input({ type: 'effect_result', effectId: ban.effects[0].id, ok: true, result: { bannedUntil: T0 + 7_200_000 } })
    expect(late.acks).toEqual([])
    expect(room.state.chatBans).toEqual([{ userId: U.ana, until: T0 + 7_200_000, at: T0 + ROOM_EFFECT_TIMEOUT_MS }])
    // A second answer of the same effect changes nothing.
    expect(room.input({ type: 'effect_result', effectId: ban.effects[0].id, ok: true, result: { bannedUntil: null } }).acks).toEqual([])
    expect(room.state.chatBans).toEqual([{ userId: U.ana, until: T0 + 7_200_000, at: T0 + ROOM_EFFECT_TIMEOUT_MS }])
    expect(room.input({ type: 'effect_result', effectId: report.effects[0].id, ok: true }).acks).toEqual([])
    expect(room.cmd('creator', 'chat_report', { messageId: room.state.chat[0].id, reason: 'spam' }).effects).toHaveLength(1)
    // A finished room still times its effects out.
    room.cmd('creator', 'leave', {})
    room.cmd('mod', 'leave', {})
    room.cmd('ana', 'leave', {})
    expect(room.state.status).toBe('finished')
    expect(roomDeadline(room.state, room.now)).toBe(room.now + ROOM_EFFECT_TIMEOUT_MS)
    expect(room.at(room.now - T0 + ROOM_EFFECT_TIMEOUT_MS).alarm().acks).toMatchObject([{ ok: false, error: 'effect-timeout' }])
    expect(roomDeadline(room.state, room.now)).toBeNull()
  })
})

describe('mp room reducer: bytes of the state (review item 3)', () => {
  const longBody = '\u{1F600}'.repeat(MP_CHAT_BODY_MAX)

  it('bounds the event log in bytes and falls back to a snapshot behind it', () => {
    const room = lobbyOfThree()
    for (let index = 0; index < 400; index += 1) {
      room.at(index * ROOM_CHAT_RATE_WINDOW_MS).cmd(index % 2 ? 'ana' : 'bia', 'chat_send', { clientMessageId: `msg-big-${String(index).padStart(5, '0')}`, body: longBody })
    }
    const bytes = room.state.events.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event)), 0)
    expect(room.state.eventBytes).toBe(bytes)
    expect(bytes).toBeLessThanOrEqual(ROOM_EVENT_LOG_BYTES_MAX)
    expect(room.state.events.length).toBeLessThan(ROOM_EVENT_LOG_MAX)
    expect(room.state.events.at(-1)?.seq).toBe(room.state.seq)
    expect(roomEventsSince(room.state, room.state.events[0].seq - 1)).toHaveLength(room.state.events.length)
    expect(roomEventsSince(room.state, room.state.events[0].seq - 2)).toBeNull()
  })

  it('keeps only the line id of a chat_send answer, and answers a repeat from the buffer', () => {
    const room = lobbyOfThree()
    room.h.draftResult = () => ({ ok: false, error: 'draft-verifier-unavailable' })
    const id = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    const first = room.cmd('ana', 'chat_send', { clientMessageId: 'msg-cache-0001', body: 'oi' }, { id })
    expect(room.state.cmds.find((record) => record.id === id)?.ack).toEqual({ ok: true, chatLineId: room.state.chat[0].id })
    expect(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-cache-0001', body: 'oi' }, { id }).acks).toEqual(first.acks)
    // Once the line left the buffer, the repeat answers ok with no line.
    for (let index = 0; index < ROOM_CHAT_BUFFER_MAX; index += 1) {
      room.at((index + 1) * ROOM_CHAT_RATE_WINDOW_MS).cmd('bia', 'chat_send', { clientMessageId: `msg-fill-${String(index).padStart(5, '0')}`, body: 'x' })
    }
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-cache-0001', body: 'oi' }, { id }))).toEqual({ socketId: 'socket-ana', id, ok: true, result: { messages: [] } })
  })

  it('stays under ROOM_STATE_BYTES_BUDGET in the worst case of this part, with 48 seats', () => {
    let next = 0
    const uuid = (prefix: string) => {
      next += 1
      return `${prefix}-0000-4000-8000-${String(next).padStart(12, '0')}`
    }
    const h = harness()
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
    const actors = Array.from({ length: 48 }, (_, index) => big(index))
    let now = T0
    let state = createRoom({ id: ROOM_ID, code: 'ABC2345', visibility: 'public', competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 48, seed: 1, engineVersion: 8, settings: {}, creator: actors[0] }, now, h.deps).state
    const run = (input: RoomInput) => {
      state = reduceRoom(state, input, now, h.deps).state
    }
    for (const [index, entry] of actors.entries()) {
      run({ type: 'connect', actor: entry })
      if (index > 0) run({ type: 'cmd', actor: entry, id: uuid('7777aaaa'), op: 'join_seat', args: {} })
    }
    // 1000 sent lines: 48 seats, 2 lines each per 10 s.
    for (let index = 0; index < ROOM_CMD_IDS_MAX; index += 1) {
      if (index % 96 === 0) now += ROOM_CHAT_RATE_WINDOW_MS
      run({ type: 'cmd', actor: actors[index % 48], id: uuid('8888aaaa'), op: 'chat_send', args: { clientMessageId: `${uuid('9999aaaa')}-${'c'.repeat(20)}`, body: longBody } })
    }
    expect(state.status).toBe('lobby')
    expect(state.seats).toHaveLength(48)
    expect(state.chat).toHaveLength(ROOM_CHAT_BUFFER_MAX)
    expect(state.cmds).toHaveLength(ROOM_CMD_IDS_MAX)
    expect(state.eventBytes).toBeGreaterThan(ROOM_EVENT_LOG_BYTES_MAX - 4096)
    // The lists the reducer bounds by count, filled to their bound with the largest rows.
    state.reports = Array.from({ length: ROOM_REPORTS_MAX }, () => ({ reporterUserId: uuid('3333aaaa'), messageId: uuid('3333bbbb'), at: now }))
    state.chatUnbans = Array.from({ length: ROOM_CHAT_UNBANS_MAX }, () => ({ userId: uuid('3333cccc'), at: now }))
    state.nameResets = Array.from({ length: ROOM_NAME_RESETS_MAX }, () => ({ userId: uuid('3333dddd'), displayName: '\u{1F600}'.repeat(24), at: now }))
    const bytes = Buffer.byteLength(JSON.stringify(state))
    expect(bytes).toBeLessThanOrEqual(ROOM_STATE_BYTES_BUDGET)
    // The next input still runs on it.
    expect(reduceRoom(state, { type: 'alarm' }, now, h.deps).state.cmds).toHaveLength(ROOM_CMD_IDS_MAX)
  }, 60_000)
})

describe('room: roles and bans that mp-api reports (account_auth)', () => {
  function state(who: Who, extra: Partial<RoomAccountState> = {}): RoomAccountState {
    return { userId: U[who], isAdmin: false, isModerator: false, chatBan: null, ...extra }
  }

  function seatedRoom(): Room {
    const room = new Room(6)
    room.connect('creator')
    for (const who of ['ana', 'mod', 'carla'] as const) {
      room.connect(who)
      room.cmd(who, 'join_seat', {})
    }
    return room
  }

  it('sets the roles of the seat from the answer: a moderator removed outside the room loses his protection', () => {
    const room = seatedRoom()
    // Carla is made a moderator after she sat down; the room learns it from mp-api.
    room.connect('carla', { socketId: 'socket-carla-mod', isModerator: true })
    expect(room.seat('mod')!.isModerator).toBe(true)
    expect(ack(room.cmd('carla', 'chat_moderate', { targetPlayerId: room.seat('mod')!.id, banHours: 1 }, { actor: { isModerator: true } })).error).toBe('chat-moderation-protected-target')
    const out = room.at(1000).input({ type: 'account_auth', accounts: [state('mod'), state('carla', { isModerator: true })], at: T0 + 900 })
    expect(room.seat('mod')!.isModerator).toBe(false)
    expect(room.seat('carla')!.isModerator).toBe(true)
    expect(room.cmd('carla', 'chat_moderate', { targetPlayerId: room.seat('mod')!.id, banHours: 1 }, { actor: { isModerator: true } }).effects).toHaveLength(1)
    // The admin flag is part of the seat every socket sees: its change goes out as the seat.
    expect(out.events).toEqual([])
    const admin = room.at(2000).input({ type: 'account_auth', accounts: [state('ana', { isAdmin: true })], at: T0 + 1900 })
    expect(admin.events.map((event) => event.event)).toEqual(['player'])
    expect(room.seat('ana')!.isAdmin).toBe(true)
  })

  it('gives and lifts a ban decided outside the room, never on a state read before what the room knew', () => {
    const room = seatedRoom()
    room.at(1000).input({ type: 'account_auth', accounts: [state('ana', { chatBan: { until: null } })], at: T0 + 1000 })
    expect(room.state.chatBans).toEqual([{ userId: U.ana, until: null, at: T0 + 1000 }])
    expect(ack(room.cmd('ana', 'chat_send', { clientMessageId: 'msg-auth-0001', body: 'oi' })).error).toBe('chat-banned')
    // An answer read before the room learned the ban cannot lift it.
    room.at(1500).input({ type: 'account_auth', accounts: [state('ana')], at: T0 + 999 })
    expect(room.state.chatBans).toHaveLength(1)
    // The unban, read later: lifted, and remembered against older tickets.
    room.at(3000).input({ type: 'account_auth', accounts: [state('ana')], at: T0 + 2000 })
    expect(room.state.chatBans).toEqual([])
    expect(room.state.chatUnbans).toEqual([{ userId: U.ana, at: T0 + 2000 }])
    expect(ack(room.at(30_000).cmd('ana', 'chat_send', { clientMessageId: 'msg-auth-0002', body: 'oi' })).ok).toBe(true)
    // A ban read before that unban does not come back, from an answer or from a ticket.
    room.input({ type: 'account_auth', accounts: [state('ana', { chatBan: { until: null } })], at: T0 + 1999 })
    room.connect('ana', { socketId: 'socket-ana-old', chatBan: { until: null }, ticketIssuedAt: T0 + 1800 })
    expect(room.state.chatBans).toEqual([])
    // A ban a moderator of this room gave (mp-api answered at 40 s) is not lifted by an answer
    // asked at 39 s that arrives after it.
    const ban = room.at(40_000).cmd('mod', 'chat_moderate', { targetPlayerId: room.seat('ana')!.id, permanent: true })
    room.input({ type: 'effect_result', effectId: ban.effects[0].id, ok: true, result: { bannedUntil: null } })
    room.at(41_000).input({ type: 'account_auth', accounts: [state('ana')], at: T0 + 39_000 })
    expect(room.state.chatBans).toEqual([{ userId: U.ana, until: null, at: T0 + 40_000 }])
    // A timed ban read later replaces it.
    room.at(50_000).input({ type: 'account_auth', accounts: [state('ana', { chatBan: { until: T0 + 3_600_000 } })], at: T0 + 49_000 })
    expect(room.state.chatBans).toEqual([{ userId: U.ana, until: T0 + 3_600_000, at: T0 + 49_000 }])
  })

  it('leaves out what changes nothing, accounts without a seat, a bad id and a time ahead of the room', () => {
    const room = seatedRoom()
    const before = structuredClone(room.state)
    const same = [state('ana'), state('mod', { isModerator: true }), state('carla')]
    expect(roomAccountAuthChanges(room.state, same, T0 + 1)).toEqual([])
    // Bia has no seat: her ban waits for her ticket, the room keeps nothing of her.
    expect(roomAccountAuthChanges(room.state, [state('bia', { chatBan: { until: null } })], T0 + 1)).toEqual([])
    expect(roomAccountAuthChanges(room.state, [{ ...state('ana', { isAdmin: true }), userId: 'not-an-id' }], T0 + 1)).toEqual([])
    const out = room.input({ type: 'account_auth', accounts: [...same, state('bia', { chatBan: { until: null } })], at: T0 + 1 })
    expect(out.events).toEqual([])
    expect(room.state).toEqual(before)
    // `at` past the room's clock counts as now.
    room.at(5000).input({ type: 'account_auth', accounts: [state('ana', { chatBan: { until: null } })], at: T0 + 900_000 })
    expect(room.state.chatBans).toEqual([{ userId: U.ana, until: null, at: T0 + 5000 }])
  })
})
