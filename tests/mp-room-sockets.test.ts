// The socket hub of RoomDO (workers/mp-rooms/src/roomSockets.ts) over Node's SQLite and fake
// sockets: a command reaches the reducer only through a verified ticket, a ticket opens one socket,
// spectators read only, nothing goes out before its commit, and the alarm closes sockets past their
// hello or their ticket. tests/mp-workers-runtime.test.ts runs the same path in workerd.
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MP_CLOSE_CODES, encodeClientMessage, parseServerMessage, type MpClientMessage, type MpServerMessage } from '../supabase/functions/_shared/mpCore/protocol.ts'
import { roomChatHistory, roomSeatOfUser, type RoomInput, type RoomLog } from '../supabase/functions/_shared/mpCore/room.ts'
import {
  ROOM_TICKET_EXPIRY_GRACE_MS,
  newRoomTicketNonce,
  signRoomTicket,
  type RoomAccountAuth,
  type RoomTicketClaims,
} from '../supabase/functions/_shared/mpCore/roomTicket.ts'
import { ROOM_OUTBOX_CHAT_MAX } from '../workers/mp-rooms/src/roomOutbox.ts'
import { RoomPersistence } from '../workers/mp-rooms/src/roomPersistence.ts'
import { RoomRuntime } from '../workers/mp-rooms/src/roomRuntime.ts'
import {
  ROOM_AUTH_CHECK_MS,
  ROOM_AUTH_CHECK_SOON_MS,
  ROOM_AUTH_CHECK_TIMEOUT_MS,
  ROOM_AUTH_ADMIT_TIMEOUT_MS,
  ROOM_AUTH_FRESH_MS,
  ROOM_AUTH_TICKET_CLOCK_MARGIN_MS,
  ROOM_AUTH_VALID_MS,
  ROOM_UPGRADES_PER_CLIENT_BURST,
  ROOM_UPGRADES_PER_CLIENT_PER_SECOND,
  roomClientAddress,
  roomClientKey,
  ROOM_SOCKETS_PENDING_MAX,
  ROOM_SOCKETS_PER_USER,
  ROOM_SOCKET_HELLO_MS,
  ROOM_SOCKET_CMD_BURST,
  ROOM_SOCKET_CMD_PER_SECOND,
  ROOM_SOCKET_FRAMES_MAX,
  ROOM_SOCKET_FRAMES_WINDOW_MS,
  ROOM_SPECTATORS_MAX,
  ROOM_SPECTATOR_RESYNC_MS,
  ROOM_TICKET_SOCKETS_MAX,
  RoomSocketHub,
  type RoomSocket,
  type RoomSocketAttachment,
} from '../workers/mp-rooms/src/roomSockets.ts'
import type { RoomSql, RoomSqlValue } from '../workers/mp-rooms/src/roomStorage.ts'
import { CONFIRM, Room, T0, U, type Who } from './mpRoomHarness'
import { foldMpRoomEvent, mpRoomViewFrom, type MpRoomView } from '../src/mpRoomView'

const SECRET = 'test-secret-0123456789-abcdefghijklmnop'
const OTHER_SECRET = 'other-secret-0123456789-abcdefghijklmno'
const MINUTE = 60_000

class FakeSocket implements RoomSocket {
  readonly sent: string[] = []
  closedWith: { code: number; reason: string } | null = null
  #attachment: RoomSocketAttachment | null = null

  send(text: string): void {
    if (this.closedWith) throw new Error('closed')
    this.sent.push(text)
  }

  close(code: number, reason: string): void {
    this.closedWith = { code, reason }
  }

  attachment(): RoomSocketAttachment | null {
    return this.#attachment == null ? null : structuredClone(this.#attachment)
  }

  attach(value: RoomSocketAttachment): void {
    this.#attachment = structuredClone(value)
  }

  frames(): MpServerMessage[] {
    return this.sent.map((text) => {
      const parsed = parseServerMessage(text)
      if (!parsed.ok || !parsed.known) throw new Error('bad server frame')
      return parsed.message
    })
  }

  last(): MpServerMessage | undefined {
    return this.frames().at(-1)
  }
}

function openStorage() {
  const db = new DatabaseSync(':memory:')
  const sql: RoomSql = {
    exec(query: string, ...bindings: RoomSqlValue[]) {
      return db.prepare(query).all(...bindings) as Record<string, unknown>[]
    },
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

let now = T0
let room: Room
let runtime: RoomRuntime
let sockets: FakeSocket[]
let logs: RoomLog[]
let hub: RoomSocketHub
let secrets: (string | undefined)[]
let storage: ReturnType<typeof openStorage>
// What the fake mp-api answers to the room's check of the authorization versions.
let authSource: ((userIds: string[]) => Promise<RoomAccountAuth[]>) | undefined
let authAsked: string[][]
let subscribe: (roomId: string, userId: string) => Promise<unknown>

// mp-api's answer about one account: a plain account at `version` unless `extra` says more.
function authOf(userId: string, version: number, extra: Partial<RoomAccountAuth> = {}): RoomAccountAuth {
  return { userId, version, admin: false, mod: false, chatBan: null, ...extra }
}

function setup(prepare: (room: Room) => void = () => {}, source?: (userIds: string[]) => Promise<RoomAccountAuth[]>) {
  subscribe = async () => 'subscribed'
  authSource = source
  authAsked = []
  now = T0 + 1000
  room = new Room(4)
  prepare(room)
  storage = openStorage()
  new RoomPersistence(storage).commit(room.state)
  logs = []
  sockets = []
  secrets = [SECRET]
  reopenHub()
}

function reopenHub() {
  runtime = new RoomRuntime(storage, room.h.deps, (entry) => logs.push(entry))
  let next = sockets.length
  hub = new RoomSocketHub({
    runtime: () => runtime,
    sockets: () => sockets.filter((socket) => !socket.closedWith),
    secrets: () => secrets,
    clock: () => now,
    log: (entry) => logs.push(entry),
    newSocketId: () => `sock-${++next}`,
    subscribeReport: (roomId, userId) => subscribe(roomId, userId),
    accountAuth: authSource
      ? (userIds) => {
        authAsked.push(userIds)
        return authSource!(userIds)
      }
      : undefined,
  })
}

function open(client: string | null = null): FakeSocket {
  const socket = new FakeSocket()
  sockets.push(socket)
  hub.accept(socket, client)
  return socket
}

function claimsOf(who: Who, extra: Partial<RoomTicketClaims> = {}): RoomTicketClaims {
  const iat = Math.floor(now / 1000)
  return {
    userId: U[who],
    code: room.state.code,
    iat,
    exp: iat + 3600,
    nonce: newRoomTicketNonce(),
    displayName: who[0].toUpperCase() + who.slice(1),
    member: false,
    admin: false,
    mod: false,
    chatBan: null,
    formationId: null,
    authVersion: 0,
    ...extra,
  }
}

function ticket(who: Who, extra: Partial<RoomTicketClaims> = {}, secret = SECRET): Promise<string> {
  return signRoomTicket(claimsOf(who, extra), secret)
}

function hello(ticketText?: string, engineVersion = room.state.engineVersion): string {
  const message: MpClientMessage = {
    type: 'hello',
    v: 1,
    ...(ticketText ? { ticket: ticketText } : {}),
    clientBuildId: 'build-test',
    engineVersion,
    engineFingerprint: '0'.repeat(64),
  }
  return encodeClientMessage(message)
}

let cmdCount = 0
function cmd(op: string, args: Record<string, unknown> = {}): { id: string; frame: string } {
  cmdCount += 1
  // Not the harness's ids (mpRoomHarness: aaaaaaaa-...), which a prepared room already holds.
  const id = `bbbbbbbb-bbbb-4bbb-8bbb-${String(cmdCount).padStart(12, '0')}`
  return { id, frame: encodeClientMessage({ type: 'cmd', id, op, args } as MpClientMessage) }
}

async function player(who: Who, extra: Partial<RoomTicketClaims> = {}): Promise<FakeSocket> {
  const socket = open()
  await hub.message(socket, hello(await ticket(who, extra)))
  expect(socket.closedWith).toBeNull()
  return socket
}

async function send(socket: FakeSocket, op: string, args: Record<string, unknown> = {}) {
  const { id, frame } = cmd(op, args)
  await hub.message(socket, frame)
  return socket.frames().find((frame) => frame.type === 'ack' && frame.id === id)
}

beforeEach(() => setup())

describe('room sockets: hello', () => {
  it('welcomes a ticket holder after the connect committed, and the actor comes from the ticket', async () => {
    const watcher = open()
    await hub.message(watcher, hello())
    const ana = await player('ana', { member: true })
    const welcome = ana.frames()[0]
    expect(welcome).toMatchObject({ type: 'welcome', role: 'spectator', seq: runtime.state()!.seq })
    // The chat comes with the welcome: no resync (a second snapshot) to show it.
    expect(welcome.type === 'welcome' && welcome.chat).toEqual(roomChatHistory(runtime.state()!))
    expect(runtime.state()!.connections).toEqual([{ socketId: 'sock-2', userId: U.ana, idleSince: null }])
    const ack = await send(ana, 'join_seat')
    expect(ack).toMatchObject({ type: 'ack', ok: true })
    const seat = runtime.state()!.seats.find((entry) => entry.userId === U.ana)!
    expect(seat).toMatchObject({ isMember: true, displayName: 'Ana' })
    // The spectator gets the events of the join, in sequence.
    const events = watcher.frames().filter((frame) => frame.type === 'event')
    expect(events.length).toBeGreaterThan(0)
    expect(events.map((frame) => frame.type === 'event' && frame.event)).toContain('player')
    expect(events.at(-1)).toMatchObject({ seq: runtime.state()!.seq })
    // A reconnect of the seated account is welcomed as its seat, with a new ticket.
    // She drops, then comes back on a new socket with a new ticket.
    ana.close(1000, 'gone')
    hub.closed(ana)
    const seen = watcher.sent.length
    const again = await player('ana')
    expect(again.frames()[0]).toMatchObject({ type: 'welcome', role: 'seat', playerId: seat.id, seq: runtime.state()!.seq })
    // Its own connect is in the welcome's snapshot: the events of it went to the others only.
    expect(watcher.sent.length).toBeGreaterThan(seen)
    expect(again.frames()).toHaveLength(1)
  })

  it('refuses a ticket of another key, another room, past exp + 60 s, or longer than an hour', async () => {
    const iat = Math.floor(now / 1000)
    const cases = [
      await ticket('ana', {}, OTHER_SECRET),
      await ticket('ana', { code: 'ZZZZ999' }),
      await ticket('ana', { iat: iat - 3600, exp: Math.floor((now - ROOM_TICKET_EXPIRY_GRACE_MS) / 1000) }),
      await ticket('ana', { exp: iat + 3601 }),
      'v1.not.a-ticket',
    ]
    for (const text of cases) {
      const socket = open()
      await hub.message(socket, hello(text))
      expect(socket.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-invalid' })
      expect(socket.sent).toEqual([])
    }
    expect(runtime.state()!.connections).toEqual([])
    // Without a secret, no ticket works.
    secrets = [undefined]
    const socket = open()
    await hub.message(socket, hello(await ticket('ana')))
    expect(socket.closedWith?.code).toBe(MP_CLOSE_CODES.ticketInvalid)
    // The previous secret still works while it rotates.
    secrets = [OTHER_SECRET, SECRET]
    expect((await player('ana')).frames()[0]).toMatchObject({ type: 'welcome' })
  })

  it('opens one socket per ticket: a replayed nonce closes with 4401 and changes nothing', async () => {
    const text = await ticket('ana')
    const first = open()
    await hub.message(first, hello(text))
    expect(first.closedWith).toBeNull()
    const before = runtime.state()
    const second = open()
    await hub.message(second, hello(text))
    expect(second.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-replayed' })
    expect(runtime.state()).toEqual(before)
  })

  it('closes a socket whose first frame is not a hello, a second hello, a stale engine, a gone room', async () => {
    const first = open()
    await hub.message(first, cmd('resync').frame)
    expect(first.closedWith).toEqual({ code: MP_CLOSE_CODES.badHello, reason: 'hello-first' })
    const binary = open()
    await hub.message(binary, new ArrayBuffer(4))
    expect(binary.closedWith).toEqual({ code: MP_CLOSE_CODES.badHello, reason: 'not-text' })
    const twice = await player('ana')
    await hub.message(twice, hello())
    expect(twice.closedWith).toEqual({ code: MP_CLOSE_CODES.badHello, reason: 'hello-twice' })
    // Its connection went with it.
    expect(runtime.state()!.connections).toEqual([])
    const stale = open()
    await hub.message(stale, hello(undefined, room.state.engineVersion - 1))
    expect(stale.closedWith).toEqual({ code: MP_CLOSE_CODES.clientBuildStale, reason: 'engine-version' })
  })

  it('closes a socket that sends no hello within 5 s, on the alarm', () => {
    const socket = open()
    expect(hub.nextDeadline()).toBe(now + ROOM_SOCKET_HELLO_MS)
    now += ROOM_SOCKET_HELLO_MS - 1
    hub.sweep()
    expect(socket.closedWith).toBeNull()
    now += 1
    hub.sweep()
    expect(socket.closedWith).toEqual({ code: MP_CLOSE_CODES.badHello, reason: 'hello-timeout' })
    expect(hub.nextDeadline()).toBeNull()
  })

  it('caps the sockets of one account and the spectators', async () => {
    for (let index = 0; index < ROOM_SOCKETS_PER_USER; index += 1) await player('ana')
    const extra = open()
    await hub.message(extra, hello(await ticket('ana')))
    expect(extra.closedWith).toEqual({ code: MP_CLOSE_CODES.rateLimited, reason: 'user-sockets-full' })
    for (let index = 0; index < ROOM_SPECTATORS_MAX; index += 1) await hub.message(open(), hello())
    const late = open()
    await hub.message(late, hello())
    expect(late.closedWith).toEqual({ code: MP_CLOSE_CODES.rateLimited, reason: 'spectators-full' })
  })

  it('closes the oldest socket that sent no hello when one more than the cap waits, never the new one', async () => {
    const waiting: FakeSocket[] = []
    for (let index = 0; index < ROOM_SOCKETS_PENDING_MAX; index += 1) {
      now += 1
      waiting.push(open())
    }
    expect(waiting.every((socket) => socket.closedWith == null)).toBe(true)
    now += 1
    const next = open()
    expect(waiting[0].closedWith).toEqual({ code: MP_CLOSE_CODES.rateLimited, reason: 'pending-full' })
    expect(waiting.slice(1).every((socket) => socket.closedWith == null)).toBe(true)
    expect(next.closedWith).toBeNull()
    // The new socket is a player: its hello passes.
    await hub.message(next, hello(await ticket('ana')))
    expect(next.frames()[0]).toMatchObject({ type: 'welcome' })
    // A welcomed socket no longer waits: one more does not close another.
    open()
    expect(waiting.slice(1).every((socket) => socket.closedWith == null)).toBe(true)
  })

  it('lets a ticket holder in while sockets without a ticket fill every place they can take', async () => {
    const ana = await player('ana')
    await send(ana, 'join_seat')
    for (let index = 0; index < ROOM_SPECTATORS_MAX; index += 1) await hub.message(open(), hello())
    // A flood of sockets that never send a hello, and of spectators over their cap, all of it
    // within the time a socket has for its hello.
    for (let index = 0; index < 5 * ROOM_SOCKETS_PENDING_MAX; index += 1) {
      now += 1
      open()
      if (index % 3 === 0) await hub.message(open(), hello())
    }
    expect(now).toBeLessThan(T0 + 1000 + ROOM_SOCKET_HELLO_MS)
    expect(ana.closedWith).toBeNull()
    expect(sockets.filter((socket) => !socket.closedWith).length).toBeLessThanOrEqual(ROOM_SPECTATORS_MAX + ROOM_SOCKETS_PENDING_MAX + 1)
    // Ana's phone drops and comes back; Bia arrives and takes a seat.
    ana.close(1006, 'lost')
    hub.closed(ana)
    const back = await player('ana')
    expect(back.frames()[0]).toMatchObject({ type: 'welcome', role: 'seat' })
    const bia = await player('bia')
    expect(await send(bia, 'join_seat')).toMatchObject({ ok: true })
  })

  it('keeps a place for the accounts with a seat when the room is full of ticket sockets', async () => {
    setup((prepared) => {
      prepared.connect('ana')
      prepared.cmd('ana', 'join_seat', {})
      prepared.input({ type: 'disconnect', socketId: 'socket-ana' })
      prepared.connect('bia')
      prepared.cmd('bia', 'join_seat', {})
      prepared.input({ type: 'disconnect', socketId: 'socket-bia' })
    })
    // Bia, who has a seat, holds the oldest socket of the room.
    const bia = await player('bia')
    const userOf = (index: number) => `99999999-9999-4999-8999-${String(index).padStart(12, '0')}`
    const loose: FakeSocket[] = []
    for (let index = 1; index < ROOM_TICKET_SOCKETS_MAX; index += 1) {
      now += 1
      loose.push(await player('creator', { userId: userOf(Math.floor(index / ROOM_SOCKETS_PER_USER)) }))
    }
    expect(runtime.state()!.connections).toHaveLength(ROOM_TICKET_SOCKETS_MAX)
    // One more account without a seat is refused, and takes no one's place.
    const extra = open()
    await hub.message(extra, hello(await ticket('creator', { userId: userOf(9999) })))
    expect(extra.closedWith).toEqual({ code: MP_CLOSE_CODES.rateLimited, reason: 'sockets-full' })
    expect(loose.every((socket) => socket.closedWith == null)).toBe(true)
    // Ana has a seat: she gets in, in the place of the oldest socket of an account without one.
    const ana = await player('ana')
    expect(ana.frames()[0]).toMatchObject({ type: 'welcome', role: 'seat' })
    expect(bia.closedWith).toBeNull()
    expect(loose[0].closedWith).toEqual({ code: MP_CLOSE_CODES.rateLimited, reason: 'sockets-full' })
    expect(loose.slice(1).every((socket) => socket.closedWith == null)).toBe(true)
    const connections = runtime.state()!.connections
    expect(connections).toHaveLength(ROOM_TICKET_SOCKETS_MAX)
    expect(connections.some((entry) => entry.socketId === loose[0].attachment()!.socketId)).toBe(false)
    expect(connections.some((entry) => entry.userId === U.ana)).toBe(true)
  })
})

describe('room sockets: commands', () => {
  it('lets a spectator resync and nothing else', async () => {
    const spectator = open()
    await hub.message(spectator, hello())
    expect(spectator.frames()[0]).toMatchObject({ type: 'welcome', role: 'spectator' })
    expect(await send(spectator, 'join_seat')).toMatchObject({ ok: false, error: 'forbidden' })
    expect(await send(spectator, 'resync')).toMatchObject({ ok: true, result: { seq: runtime.state()!.seq } })
    expect(runtime.state()!.seats.some((seat) => seat.userId === null && !seat.isCpu)).toBe(false)
    // The whole room again only now and then; another spectator has its own time.
    now += ROOM_SPECTATOR_RESYNC_MS - 1
    const refused = await send(spectator, 'resync')
    expect(refused).toMatchObject({ ok: false, error: 'rate-limited' })
    expect(refused).not.toHaveProperty('result')
    const other = open()
    await hub.message(other, hello())
    expect(await send(other, 'resync')).toMatchObject({ ok: true })
    now += 1
    expect(await send(spectator, 'resync')).toMatchObject({ ok: true, result: { seq: runtime.state()!.seq } })
    // An auth on a spectator socket closes it: sign in means a new socket.
    await hub.message(spectator, encodeClientMessage({ type: 'auth', ticket: await ticket('ana') }))
    expect(spectator.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'auth-spectator' })
  })

  it('answers a malformed command with its error, and closes on a frame without an id', async () => {
    const ana = await player('ana')
    await hub.message(ana, JSON.stringify({ type: 'cmd', id: 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000ff', op: 'no_such_op', args: {} }))
    expect(ana.last()).toMatchObject({ type: 'ack', id: 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000ff', ok: false, error: 'unknown-op' })
    await hub.message(ana, '{"type":"cmd"')
    expect(ana.closedWith).toEqual({ code: MP_CLOSE_CODES.badHello, reason: 'bad-json' })
  })

  it('never takes the type of an input or its actor from a frame', async () => {
    const ana = await player('ana')
    await send(ana, 'join_seat')
    const bia = await player('bia')
    await send(bia, 'join_seat')
    const seats = () => runtime.state()!.seats.map((seat) => [seat.id, seat.userId, seat.draftStatus, seat.isAdmin])
    const before = seats()
    const forged = { op: 'leave', args: {}, actor: { socketId: bia.attachment()!.socketId, userId: U.bia, isAdmin: true, isModerator: true }, socketId: bia.attachment()!.socketId, userId: U.bia }
    // A frame that names another input of the reducer is not a frame of the protocol.
    // It closes the socket that sent it (4400), and nothing else: Bia keeps her seat and her socket.
    for (const [index, type] of ['alarm', 'effect_result', 'connect', 'disconnect', 'chat_ban', 'account_auth'].entries()) {
      const sender = await player('ana')
      const acks = sender.frames().length
      await hub.message(sender, JSON.stringify({ ...forged, type, id: `bbbbbbbb-bbbb-4bbb-8bbb-00000000000${index}` }))
      expect(sender.closedWith?.code).toBe(MP_CLOSE_CODES.badHello)
      expect(sender.frames()).toHaveLength(acks)
      expect(seats()).toEqual(before)
      expect(bia.closedWith).toBeNull()
      expect(runtime.state()!.connections.filter((entry) => entry.userId === U.bia)).toHaveLength(1)
    }
    // A command with an actor of its own acts as the ticket's account: Ana leaves, not Bia.
    const mine = await player('ana')
    const id = 'bbbbbbbb-bbbb-4bbb-8bbb-0000000000aa'
    await hub.message(mine, JSON.stringify({ ...forged, type: 'cmd', id }))
    expect(mine.frames().find((frame) => frame.type === 'ack' && frame.id === id)).toMatchObject({ ok: true })
    expect(roomSeatOfUser(runtime.state()!, U.bia)).not.toBeNull()
    expect(roomSeatOfUser(runtime.state()!, U.ana)).toBeNull()
  })

  it('publishes nothing of a refused input: the error ack goes to its socket only', async () => {
    setup((prepared) => {
      prepared.connect('ana')
      prepared.cmd('ana', 'join_seat', {})
      prepared.cmd('ana', 'chat_send', { clientMessageId: 'msg-sock-0001', body: 'linha' })
    })
    const watcher = open()
    await hub.message(watcher, hello())
    const bia = await player('bia')
    await send(bia, 'join_seat')
    // The room's chat effect queue is full: the report is refused.
    for (let index = 0; index < ROOM_OUTBOX_CHAT_MAX; index += 1) {
      storage.sql.exec(`insert into room_outbox (id, seq, kind, ckey, body, created_at, attempts, next_at, expires_at) values (?, 0, 'chat_report', null, '{}', ?, 0, ?, ?)`, `x:${index}`, now, now + MINUTE, now + MINUTE)
    }
    const line = runtime.state()!.chat.at(-1)!
    const seen = watcher.sent.length
    const before = runtime.state()
    expect(await send(bia, 'chat_report', { messageId: line.id, reason: 'spam' })).toMatchObject({ ok: false, error: 'effect-queue-full' })
    expect(runtime.state()).toEqual(before)
    expect(watcher.sent.length).toBe(seen)
  })

  it('sends the events of a step of the game that was committed before a refused connect', async () => {
    const watcher = open()
    await hub.message(watcher, hello())
    const seen = watcher.sent.length
    // The runtime committed what time changed, then refused the connect itself (RoomRuntime.input).
    const real = runtime
    const step = { seq: real.state()!.seq + 1, at: now, event: 'presence', data: { playerId: '00000000-0000-4000-8000-000000000001', connected: false, idle: false, lastSeenAt: null } }
    runtime = {
      state: () => real.state(),
      input: (input: RoomInput, at: number) => real.input(input, at),
      connect: () => ({ committed: false, error: 'room-storage-full', events: [step], acks: [] }),
    } as unknown as RoomRuntime
    const ana = open()
    await hub.message(ana, hello(await ticket('ana')))
    expect(ana.closedWith).toEqual({ code: 1013, reason: 'room-storage-full' })
    expect(ana.sent).toEqual([])
    expect(watcher.frames().slice(seen)).toMatchObject([{ type: 'event', seq: step.seq, event: 'presence' }])
    // The same on an auth.
    runtime = real
    const bia = await player('bia')
    const before = watcher.sent.length
    runtime = { state: () => real.state(), input: (input: RoomInput, at: number) => real.input(input, at), connect: () => ({ committed: false, error: 'room-storage-full', events: [{ ...step, seq: step.seq + 5 }], acks: [] }) } as unknown as RoomRuntime
    await hub.message(bia, encodeClientMessage({ type: 'auth', ticket: await ticket('bia') }))
    expect(bia.closedWith).toEqual({ code: 1013, reason: 'room-storage-full' })
    expect(watcher.frames().slice(before).filter((frame) => frame.type === 'event' && frame.seq === step.seq + 5)).toHaveLength(1)
  })

  it('refuses a command after the ticket expired, and the alarm closes the socket', async () => {
    const ana = await player('ana')
    const deadline = hub.nextDeadline()!
    expect(deadline).toBe((Math.floor(now / 1000) + 3600) * 1000 + ROOM_TICKET_EXPIRY_GRACE_MS)
    now = deadline
    await hub.message(ana, cmd('join_seat').frame)
    expect(ana.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-expired' })
    expect(runtime.state()!.seats.some((seat) => seat.userId === U.ana)).toBe(false)
    expect(runtime.state()!.connections).toEqual([])
    const bia = await player('bia')
    now += 3600 * 1000 + ROOM_TICKET_EXPIRY_GRACE_MS
    hub.sweep()
    expect(bia.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-expired' })
    expect(runtime.state()!.connections).toEqual([])
  })

  it('takes a new ticket of the same account on auth, once, and refuses another account', async () => {
    const ana = await player('ana')
    const firstDeadline = hub.nextDeadline()!
    now += 30 * MINUTE
    const fresh = await ticket('ana')
    await hub.message(ana, encodeClientMessage({ type: 'auth', ticket: fresh }))
    expect(ana.closedWith).toBeNull()
    expect(hub.nextDeadline()!).toBe(firstDeadline + 30 * MINUTE)
    // The same ticket again: replayed.
    await hub.message(ana, encodeClientMessage({ type: 'auth', ticket: fresh }))
    expect(ana.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-replayed' })
    const bia = await player('bia')
    await hub.message(bia, encodeClientMessage({ type: 'auth', ticket: await ticket('ana') }))
    expect(bia.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-invalid' })
  })

})

// Every ack a socket got that the command bucket refused.
function rateLimited(socket: FakeSocket): number {
  return socket.frames().filter((frame) => frame.type === 'ack' && !frame.ok && frame.error === 'rate-limited').length
}

describe('room sockets: command rate', () => {
  it('pins the bucket to the legacy budget of an account', () => {
    // 240 a minute, the default of the budget this bucket replaces.
    expect(ROOM_SOCKET_CMD_PER_SECOND * 60).toBe(240)
    expect(readFileSync(new URL('../supabase/functions/multiplayer-room/index.ts', import.meta.url), 'utf8')).toContain(
      "const MULTIPLAYER_USER_BUDGET_PER_MINUTE = integerEnv('MULTIPLAYER_USER_BUDGET_PER_MINUTE', 240)",
    )
    // A client that waits for its answers never reaches the close: the most the bucket lets
    // through in a window, with the frames of a hello and an auth, stays under the frame cap.
    const window = ROOM_SOCKET_FRAMES_WINDOW_MS / 1000
    expect(ROOM_SOCKET_CMD_BURST + window * ROOM_SOCKET_CMD_PER_SECOND + 2).toBeLessThan(ROOM_SOCKET_FRAMES_MAX)
  })

  it('takes the reconnect burst of every seat at once, then refuses the next command without running it', async () => {
    const who: Who[] = ['creator', 'ana', 'bia']
    const first = await Promise.all(who.map((name) => player(name)))
    for (const [index, socket] of first.entries()) if (index > 0) expect(await send(socket, 'join_seat')).toMatchObject({ ok: true })
    now += 20_000
    // Everyone drops and comes back in the same instant, each sending at once the whole bucket:
    // its resync, its presence, two chat lines, the speed, a stale ready, then presence again.
    for (const socket of first) {
      socket.close(1006, 'gone')
      hub.closed(socket)
    }
    const again = await Promise.all(who.map((name) => player(name)))
    const burst = (index: number): [string, Record<string, unknown>] => {
      if (index === 0) return ['resync', {}]
      if (index === 1) return ['presence', { idle: false }]
      if (index === 2 || index === 3) return ['chat_send', { clientMessageId: `msg-burst-${cmdCount}`, body: `linha ${index}` }]
      if (index === 4) return ['set_speed', { speed: 'fast' }]
      if (index === 5) return ['ready', { round: 1 }]
      return ['presence', { idle: index % 2 === 0 }]
    }
    for (let index = 0; index < ROOM_SOCKET_CMD_BURST; index += 1) {
      for (const socket of again) {
        const [op, args] = burst(index)
        const answer = await send(socket, op, args)
        expect(answer).toMatchObject({ type: 'ack' })
        expect(answer).not.toMatchObject({ error: 'rate-limited' })
      }
    }
    for (const socket of again) expect([socket.closedWith, rateLimited(socket)]).toEqual([null, 0])
    // One more, in the same instant: refused, nothing runs, nothing goes to the others.
    const [ana, bia] = again.slice(1)
    const before = runtime.state()
    const seen = bia.sent.length
    const { id, frame } = cmd('presence', { idle: true })
    await hub.message(ana, frame)
    expect(ana.frames().filter((entry) => entry.type === 'ack' && entry.id === id)).toMatchObject([{ ok: false, error: 'rate-limited' }])
    expect(ana.closedWith).toBeNull()
    expect(runtime.state()).toEqual(before)
    expect(bia.sent.length).toBe(seen)
    // A token comes back every 1000 / ROOM_SOCKET_CMD_PER_SECOND ms; the same command, with the
    // same id, then goes through: a refusal took nothing of it.
    now += 1000 / ROOM_SOCKET_CMD_PER_SECOND - 1
    await hub.message(ana, frame)
    expect(rateLimited(ana)).toBe(2)
    now += 1
    await hub.message(ana, frame)
    expect(ana.frames().filter((entry) => entry.type === 'ack' && entry.id === id).at(-1)).toMatchObject({ ok: true })
    expect(runtime.state()!.connections.find((entry) => entry.socketId === ana.attachment()!.socketId)?.idleSince).toBe(now)
  })

  it('never slows a draft and its rounds played at the speed of a person', async () => {
    const who: Who[] = ['creator', 'ana', 'bia']
    const sockets = await Promise.all(who.map((name) => player(name)))
    for (const [index, socket] of sockets.entries()) if (index > 0) expect(await send(socket, 'join_seat')).toMatchObject({ ok: true })
    expect(await send(sockets[0], 'start_draft')).toMatchObject({ ok: true })
    // A tap every 300 ms for each player: 11 picks and 11 swaps, each sent on its own (no debounce),
    // a chat line now and then, then the confirm, and the confirm again for good measure.
    for (let tap = 0; tap < 22; tap += 1) {
      now += 300
      for (const socket of sockets) {
        const ops = Array.from({ length: tap + 1 }, (_, index): [string, number, number] => (index % 2 === 0 ? ['p', index / 2, 0] : ['s', 0, 1]))
        expect(await send(socket, 'draft_ops', { fromIndex: tap, ops: ops.slice(tap) })).toMatchObject({ ok: true })
        if (tap % 8 === 0) await send(socket, 'chat_send', { clientMessageId: `msg-draft-${cmdCount}`, body: 'boa' })
      }
    }
    for (const socket of sockets) for (let repeat = 0; repeat < 3; repeat += 1) await send(socket, 'confirm_draft', { ...CONFIRM })
    expect(runtime.state()!.status).toBe('ready')
    // The rounds: the host kicks off, everyone taps ready a few times while the broadcast runs and
    // after it, a tap every 200 ms, until the room is over.
    for (let step = 0; step < 4000 && runtime.state()!.status !== 'finished'; step += 1) {
      now += 200
      const state = runtime.state()!
      if (state.status === 'ready') await send(sockets[0], 'ready', { round: state.currentRound + 1 })
      else for (const socket of sockets) await send(socket, 'ready', { round: state.currentRound })
    }
    expect(runtime.state()!.status).toBe('finished')
    for (const socket of sockets) expect([socket.closedWith, rateLimited(socket)]).toEqual([null, 0])
  })

  it('takes 4 commands a second for 10 minutes', async () => {
    const ana = await player('ana')
    for (let index = 0; index < 10 * 60 * ROOM_SOCKET_CMD_PER_SECOND; index += 1) {
      now += 1000 / ROOM_SOCKET_CMD_PER_SECOND
      await hub.message(ana, cmd('presence', { idle: index % 2 === 0 }).frame)
    }
    expect([ana.closedWith, rateLimited(ana)]).toEqual([null, 0])
    // A quiet minute fills the bucket, never past its size.
    now += MINUTE
    for (let index = 0; index <= ROOM_SOCKET_CMD_BURST; index += 1) await hub.message(ana, cmd('presence', { idle: index % 2 === 0 }).frame)
    expect([ana.closedWith, rateLimited(ana)]).toEqual([null, 1])
  })

  it('closes a socket that keeps sending past its refusals with 4429, and slows no one else', async () => {
    const ana = await player('ana')
    const bia = await player('bia')
    await send(ana, 'join_seat')
    const anaAnswers: unknown[] = []
    // Bia floods in one instant; Ana goes on beside her.
    for (let index = 0; index < ROOM_SOCKET_FRAMES_MAX + 10; index += 1) {
      await hub.message(bia, cmd('presence', { idle: false }).frame)
      if (index % 10 === 0) anaAnswers.push(await send(ana, 'presence', { idle: false }))
      // Bia's frames up to the cap get an answer; the one after it closes her socket.
      if (index + 2 === ROOM_SOCKET_FRAMES_MAX) expect(bia.closedWith).toBeNull()
    }
    // Bia's hello was a frame of the window too.
    expect(bia.closedWith).toEqual({ code: MP_CLOSE_CODES.rateLimited, reason: 'rate-limited' })
    expect(rateLimited(bia)).toBe(ROOM_SOCKET_FRAMES_MAX - 1 - ROOM_SOCKET_CMD_BURST)
    expect(runtime.state()!.connections.some((entry) => entry.userId === U.bia)).toBe(false)
    expect(anaAnswers.every((answer) => (answer as { ok?: boolean }).ok === true)).toBe(true)
    expect([ana.closedWith, rateLimited(ana)]).toEqual([null, 0])
    // A malformed command with an id spends a token too, and gets the same answer.
    const carla = await player('carla')
    for (let index = 0; index < ROOM_SOCKET_CMD_BURST; index += 1) await hub.message(carla, cmd('presence', { idle: false }).frame)
    const bad = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000fe'
    await hub.message(carla, JSON.stringify({ type: 'cmd', id: bad, op: 'no_such_op', args: {} }))
    expect(carla.last()).toMatchObject({ type: 'ack', id: bad, ok: false, error: 'rate-limited' })
    // The bucket fills again with time.
    now += 1000 / ROOM_SOCKET_CMD_PER_SECOND
    expect(await send(carla, 'presence', { idle: false })).toMatchObject({ ok: true })
  })
})

describe('room sockets: client addresses', () => {
  it('lets a whole room behind one address come back at once, then slows that address alone', async () => {
    setup((prepared) => {
      for (const who of ['ana', 'bia'] as const) {
        prepared.connect(who)
        prepared.cmd(who, 'join_seat', {})
        prepared.input({ type: 'disconnect', socketId: `socket-${who}` })
      }
    })
    const lan = 'lan-address'
    // A school's network: the burst of the largest room, every socket welcomed.
    for (let index = 0; index < ROOM_UPGRADES_PER_CLIENT_BURST; index += 1) {
      expect(hub.admit(lan)).toBe(true)
      const socket = open(lan)
      await hub.message(socket, hello(index % 2 === 0 ? await ticket('ana') : undefined))
      if (index < 2) expect(socket.frames()[0]).toMatchObject({ type: 'welcome' })
    }
    // One more from that address waits for its refill; another address goes on.
    expect(hub.admit(lan)).toBe(false)
    expect(hub.admit(lan)).toBe(false)
    expect(logs.filter((entry) => entry.message === 'upgrades-rate-limited')).toHaveLength(1)
    expect(hub.admit('home-address')).toBe(true)
    now += 1000 / ROOM_UPGRADES_PER_CLIENT_PER_SECOND
    expect(hub.admit(lan)).toBe(true)
    expect(hub.admit(lan)).toBe(false)
    // A minute later the address has its whole burst again.
    now += MINUTE
    for (let index = 0; index < ROOM_UPGRADES_PER_CLIENT_BURST; index += 1) expect(hub.admit(lan)).toBe(true)
    expect(hub.admit(lan)).toBe(false)
  })

  it('makes the key of an address a salted hash, and none for a request without one', async () => {
    const key = await roomClientKey('203.0.113.9', 'salt-1')
    expect(key).toMatch(/^[0-9a-f]{16}$/)
    expect(key).not.toContain('203')
    expect(await roomClientKey('203.0.113.9', 'salt-1')).toBe(key)
    expect(await roomClientKey('203.0.113.9', 'salt-2')).not.toBe(key)
    expect(await roomClientKey(null, 'salt-1')).toBeNull()
  })

  it('never lets a flood from one address push out a socket of another one that waits for its hello', async () => {
    const ana = open('ana-address')
    // The flood: five times the pool, faster than a hello's time.
    const flood: FakeSocket[] = []
    for (let index = 0; index < 5 * ROOM_SOCKETS_PENDING_MAX; index += 1) {
      now += 1
      flood.push(open('flood-address'))
    }
    expect(now).toBeLessThan(T0 + 1000 + ROOM_SOCKET_HELLO_MS)
    expect(ana.closedWith).toBeNull()
    expect(flood.filter((socket) => socket.closedWith == null)).toHaveLength(ROOM_SOCKETS_PENDING_MAX - 1)
    // The flood's own oldest went first: the ones still waiting are its newest.
    expect(flood.slice(-(ROOM_SOCKETS_PENDING_MAX - 1)).every((socket) => socket.closedWith == null)).toBe(true)
    await hub.message(ana, hello(await ticket('ana')))
    expect(ana.frames()[0]).toMatchObject({ type: 'welcome' })
    // Two addresses as large as each other: the older socket goes, never the new one.
    setup()
    const first = Array.from({ length: ROOM_SOCKETS_PENDING_MAX / 2 }, () => {
      now += 1
      return open('one')
    })
    const second = Array.from({ length: ROOM_SOCKETS_PENDING_MAX / 2 }, () => {
      now += 1
      return open('two')
    })
    const late = open('three')
    expect(late.closedWith).toBeNull()
    expect(first[0].closedWith).toEqual({ code: MP_CLOSE_CODES.rateLimited, reason: 'pending-full' })
    expect([...first.slice(1), ...second].every((socket) => socket.closedWith == null)).toBe(true)
  })

  it('counts an IPv6 address by its /64 and an IPv4 written as IPv6 as that IPv4; anything else is no address', async () => {
    expect(roomClientAddress('203.0.113.9')).toBe('203.0.113.9')
    expect(roomClientAddress(' 203.0.113.9 ')).toBe('203.0.113.9')
    expect(roomClientAddress('2001:db8:85a3:8d3:1319:8a2e:370:7348')).toBe('2001:db8:85a3:8d3::/64')
    expect(roomClientAddress('2001:DB8:85A3:08D3::1')).toBe('2001:db8:85a3:8d3::/64')
    expect(roomClientAddress('2001:db8::')).toBe('2001:db8:0:0::/64')
    expect(roomClientAddress('::ffff:203.0.113.9')).toBe('203.0.113.9')
    expect(roomClientAddress('::ffff:cb00:7109')).toBe('203.0.113.9')
    expect(roomClientAddress('::1')).toBe('0:0:0:0::/64')
    for (const bad of [null, '', 'unknown', '203.0.113.256', '1.2.3', '2001:db8::1::2', '1:2:3:4:5:6:7:8:9', 'fe80::1%eth0', '2001:db8:g::1', '1:2:3:4:5:6:7']) {
      expect(roomClientAddress(bad)).toBeNull()
    }
    // One subscriber, any address of its /64: one bucket.
    const a = await roomClientKey('2001:db8:85a3:8d3:1319:8a2e:370:7348', 'salt-1')
    expect(await roomClientKey('2001:db8:85a3:8d3::beef', 'salt-1')).toBe(a)
    expect(await roomClientKey('2001:db8:85a3:8d4::beef', 'salt-1')).not.toBe(a)
    expect(await roomClientKey('::ffff:203.0.113.9', 'salt-1')).toBe(await roomClientKey('203.0.113.9', 'salt-1'))
    expect(await roomClientKey('not an address', 'salt-1')).toBeNull()
  })

  it('keeps the waiting socket of a player\'s address while as many fresh addresses as the pool holds flood it', async () => {
    setup((prepared) => {
      prepared.connect('ana')
      prepared.cmd('ana', 'join_seat', {})
      prepared.input({ type: 'disconnect', socketId: 'socket-ana' })
    })
    // Ana connected once from her address: the room knows it.
    const first = open('ana-home')
    await hub.message(first, hello(await ticket('ana')))
    expect(first.frames()[0]).toMatchObject({ type: 'welcome', role: 'seat' })
    first.close(1006, 'network')
    hub.closed(first)
    // Her phone opens a new socket; before its hello, one socket from each of 2 x 64 fresh
    // addresses arrives (the QA case of PR #305: every address holds one, the counts tie).
    const back = open('ana-home')
    const stranger = open('first-visit')
    const flood = Array.from({ length: 2 * ROOM_SOCKETS_PENDING_MAX }, (_, index) => {
      now += 1
      return open(`flood-${index}`)
    })
    expect(back.closedWith).toBeNull()
    expect(flood.filter((socket) => socket.closedWith == null)).toHaveLength(ROOM_SOCKETS_PENDING_MAX - 1)
    await hub.message(back, hello(await ticket('ana')))
    expect(back.frames()[0]).toMatchObject({ type: 'welcome', role: 'seat' })
    // An address the room never saw has no such place: its socket can be pushed out, and the
    // client opens a new one, which passes once the flood's sockets time out.
    expect(stranger.closedWith).toEqual({ code: MP_CLOSE_CODES.rateLimited, reason: 'pending-full' })
    now += ROOM_SOCKET_HELLO_MS
    hub.sweep()
    const retry = open('first-visit')
    await hub.message(retry, hello(await ticket('bia')))
    expect(retry.frames()[0]).toMatchObject({ type: 'welcome' })
  })
})

describe('room sockets: revocation', () => {
  function seated(...who: Who[]) {
    return (prepared: Room) => {
      for (const name of who) {
        prepared.connect(name)
        prepared.cmd(name, 'join_seat', {})
        prepared.input({ type: 'disconnect', socketId: `socket-${name}` })
      }
    }
  }

  it('closes the older sockets of an account when a ticket raises its version, and refuses a ticket below it', async () => {
    setup(seated('ana'))
    const phone = await player('ana', { authVersion: 1 })
    const tab = await player('ana', { authVersion: 1 })
    const bia = await player('bia')
    const spectator = open()
    await hub.message(spectator, hello())
    // A role or a ban of Ana changed: her next ticket carries version 2.
    const laptop = await player('ana', { authVersion: 2 })
    expect(phone.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'auth-changed' })
    expect(tab.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'auth-changed' })
    expect(laptop.closedWith).toBeNull()
    expect(bia.closedWith).toBeNull()
    expect(spectator.closedWith).toBeNull()
    // A ticket signed before the change, unused until now: refused, on a hello and on an auth.
    const old = open()
    await hub.message(old, hello(await ticket('ana', { authVersion: 1 })))
    expect(old.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-auth-stale' })
    await hub.message(laptop, encodeClientMessage({ type: 'auth', ticket: await ticket('ana', { authVersion: 1 }) }))
    expect(laptop.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-auth-stale' })
    expect(runtime.state()!.connections.some((entry) => entry.userId === U.ana)).toBe(false)
    // Her current ticket gets her back to her seat.
    expect((await player('ana', { authVersion: 2 })).frames()[0]).toMatchObject({ type: 'welcome', role: 'seat' })
  })

  it('takes the moderator role away from a live socket at the next check, and a renewed ticket cannot bring it back', async () => {
    let modVersion = 1
    setup(seated('mod', 'ana'), async (userIds) => userIds.map((userId) => authOf(userId, userId === U.mod ? modVersion : 0, { mod: userId === U.mod && modVersion === 1 })))
    const mod = await player('mod', { mod: true, authVersion: 1 })
    const ana = await player('ana')
    const target = roomSeatOfUser(runtime.state()!, U.ana)!.id
    // Accepted: the ban goes to mp-api (an outbox row), and the ack waits for its answer.
    const waiting = runtime.outbox().length
    expect(await send(mod, 'chat_moderate', { targetPlayerId: target, banHours: 1 })).toBeUndefined()
    expect(runtime.outbox().length).toBe(waiting + 1)
    // Fresh tickets: the first check is a full interval away.
    expect(hub.authCheckDue()).toBe(now + ROOM_AUTH_CHECK_MS)
    // The moderator is removed in Postgres: version 2.
    modVersion = 2
    now += ROOM_AUTH_CHECK_MS - 1
    await hub.checkAuth()
    expect(authAsked).toEqual([])
    now += 1
    await hub.checkAuth()
    expect(authAsked).toEqual([[U.mod, U.ana]])
    expect(mod.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'auth-changed' })
    expect(ana.closedWith).toBeNull()
    expect(hub.authCheckDue()).toBe(now + ROOM_AUTH_CHECK_MS)
    // The ticket he still holds from before: refused.
    const old = open()
    await hub.message(old, hello(await ticket('mod', { mod: true, authVersion: 1 })))
    expect(old.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-auth-stale' })
    // mp-api's new ticket carries what Postgres says now.
    const back = await player('mod', { mod: false, authVersion: 2 })
    expect(await send(back, 'chat_moderate', { targetPlayerId: target, banHours: 1 })).toMatchObject({ ok: false, error: 'forbidden' })
  })

  it('checks soon after a connect with a ticket mp-api did not sign just now, and never without a source', async () => {
    setup(seated('ana'), async () => [])
    expect(hub.authCheckDue()).toBeNull()
    const iat = Math.floor((now - 20_000) / 1000)
    await player('ana', { iat, exp: iat + 3600 })
    expect(hub.authCheckDue()).toBe(now + ROOM_AUTH_CHECK_SOON_MS)
    expect(hub.nextDeadline()).toBe(now + ROOM_AUTH_CHECK_SOON_MS)
    // No source (mp-api's binding unset): nothing is ever due.
    setup(seated('ana'))
    await player('ana', { iat, exp: iat + 3600 })
    expect(hub.authCheckDue()).toBeNull()
    // Only spectators: nothing to check.
    setup(seated('ana'), async () => [])
    await hub.message(open(), hello())
    expect(hub.authCheckDue()).toBeNull()
  })

  it('logs a check that fails or times out, keeps the sockets, and tries again an interval later', async () => {
    let answer: () => Promise<RoomAccountAuth[]> = () => Promise.reject(new Error('down'))
    setup(seated('ana'), () => answer())
    const ana = await player('ana', { authVersion: 1 })
    now += ROOM_AUTH_CHECK_MS
    await hub.checkAuth()
    expect(ana.closedWith).toBeNull()
    expect(logs).toContainEqual({ level: 'warn', message: 'auth-check-failed', data: { reason: 'failed', accounts: 1 } })
    expect(hub.authCheckDue()).toBe(now + ROOM_AUTH_CHECK_MS)
    // mp-api hangs: the room stops waiting.
    answer = () => new Promise(() => {})
    now += ROOM_AUTH_CHECK_MS
    vi.useFakeTimers()
    try {
      const checking = hub.checkAuth()
      await vi.advanceTimersByTimeAsync(ROOM_AUTH_CHECK_TIMEOUT_MS - 1)
      expect(logs.some((entry) => entry.message === 'auth-check-failed' && entry.data?.reason === 'timeout')).toBe(false)
      expect(hub.authCheckDue()).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      await checking
    } finally {
      vi.useRealTimers()
    }
    expect(logs).toContainEqual({ level: 'warn', message: 'auth-check-failed', data: { reason: 'timeout', accounts: 1 } })
    // Answers about accounts it did not ask for, and malformed versions, change nothing.
    answer = async () => [
      authOf(U.bia, 9),
      authOf(U.ana, -1),
      authOf(U.ana, 1.5),
      { ...authOf(U.ana, 4), mod: 'yes' as unknown as boolean },
      { ...authOf(U.ana, 4), chatBan: { until: -5 } },
      null as unknown as RoomAccountAuth,
    ]
    now += ROOM_AUTH_CHECK_MS
    await hub.checkAuth()
    expect(ana.closedWith).toBeNull()
    expect(runtime.authVersion(U.bia)).toBeNull()
    expect(runtime.authVersion(U.ana)).toBe(1)
  })

  it('logs no account id when versions rise', async () => {
    setup(seated('ana'), async (userIds) => userIds.map((userId) => authOf(userId, 5)))
    await player('ana', { authVersion: 1 })
    now += ROOM_AUTH_CHECK_MS
    await hub.checkAuth()
    const text = JSON.stringify(logs)
    expect(text).not.toContain(U.ana)
    expect(logs).toContainEqual({ level: 'info', message: 'auth-versions-raised', data: { accounts: 1, closed: 1 } })
  })
})

describe('room sockets: admission and elevated roles', () => {
  function seated(...who: Who[]) {
    return (prepared: Room) => {
      for (const name of who) {
        prepared.connect(name)
        prepared.cmd(name, 'join_seat', {})
        prepared.input({ type: 'disconnect', socketId: `socket-${name}` })
      }
    }
  }

  // A ticket mp-api signed `age` ms ago.
  function aged(age: number, extra: Partial<RoomTicketClaims> = {}): Partial<RoomTicketClaims> {
    const iat = Math.floor((now - age) / 1000)
    return { iat, exp: iat + 3600, ...extra }
  }

  it('asks mp-api before a ticket that waited connects, for an account the room never saw too', async () => {
    let version = 2
    setup(seated('mod'), async (userIds) => userIds.map((userId) => authOf(userId, version, { mod: version === 1 })))
    // Bia's ticket waited 20 s; her version rose meanwhile (a ban, a role): refused.
    const stale = open()
    await hub.message(stale, hello(await ticket('bia', aged(20_000, { authVersion: 1 }))))
    expect(authAsked).toEqual([[U.bia]])
    expect(stale.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-auth-stale' })
    // The moderator removed while his ticket waited: refused too, never seen by this room before.
    version = 2
    const mod = open()
    await hub.message(mod, hello(await ticket('mod', aged(60_000, { mod: true, authVersion: 1 }))))
    expect(mod.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-auth-stale' })
    expect(runtime.authVersion(U.mod)).toBe(2)
    // A waited ticket with the current version gets in, and a fresh one is not asked about.
    await player('bia', aged(20_000, { authVersion: 2 }))
    const asked = authAsked.length
    await player('bia', { authVersion: 2 })
    expect(authAsked).toHaveLength(asked)
    // A second socket right after uses the answer the room just got.
    await player('bia', aged(20_000, { authVersion: 2 }))
    expect(authAsked).toHaveLength(asked)
    now += ROOM_AUTH_FRESH_MS + 1
    await player('bia', aged(20_000, { authVersion: 2 }))
    expect(authAsked).toHaveLength(asked + 1)
  })

  it('admits a waited ticket when mp-api does not answer in time, with its roles unproved, and logs it', async () => {
    let answer: () => Promise<RoomAccountAuth[]> = () => Promise.reject(new Error('down'))
    setup(seated('mod', 'ana'), () => answer())
    const ana = await player('ana')
    const target = roomSeatOfUser(runtime.state()!, U.ana)!.id
    const mod = await player('mod', aged(ROOM_AUTH_VALID_MS + 1000, { mod: true }))
    expect(logs).toContainEqual({ level: 'warn', message: 'auth-admit-unverified', data: { reason: 'failed', accounts: 1 } })
    expect(await send(mod, 'chat_moderate', { targetPlayerId: target, banHours: 1 })).toMatchObject({ ok: false, error: 'forbidden' })
    expect(logs).toContainEqual({ level: 'warn', message: 'auth-roles-unproved', data: { socketId: expect.any(String) } })
    // A name reset is a moderation too: refused the same way, and logged.
    const unproved = () => logs.filter((entry) => entry.message === 'auth-roles-unproved').length
    const before = unproved()
    expect(await send(mod, 'name_reset', { targetPlayerId: target, kind: 'display_name' })).toMatchObject({ ok: false, error: 'forbidden' })
    expect(unproved()).toBe(before + 1)
    // The game and the chat go on.
    expect(await send(mod, 'chat_send', { clientMessageId: 'msg-unproved-01', body: 'oi' })).toMatchObject({ ok: true })
    expect(ana.closedWith).toBeNull()
    // mp-api hangs: the hello waits ROOM_AUTH_ADMIT_TIMEOUT_MS at most.
    answer = () => new Promise(() => {})
    const late = open()
    const lateTicket = await ticket('ana', aged(60_000))
    const asked = authAsked.length
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const welcomed = hub.message(late, hello(lateTicket))
      // The MAC check runs first (WebCrypto, outside the fake clock): wait for it by the real
      // clock, not by a number of turns (a loaded machine takes more of them than any count).
      const macBy = performance.now() + 10_000
      while (authAsked.length === asked && performance.now() < macBy) await new Promise((resolve) => setImmediate(resolve))
      expect(authAsked).toHaveLength(asked + 1)
      await vi.advanceTimersByTimeAsync(ROOM_AUTH_ADMIT_TIMEOUT_MS - 1)
      expect(late.sent).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      await welcomed
    } finally {
      vi.useRealTimers()
    }
    expect(late.frames()[0]).toMatchObject({ type: 'welcome', role: 'seat' })
    expect(logs).toContainEqual({ level: 'warn', message: 'auth-admit-unverified', data: { reason: 'timeout', accounts: 1 } })
  })

  it('suspends the roles of a live socket when mp-api stops answering, keeps the game going, and gives them back with the next answer', async () => {
    let up = true
    setup(seated('mod', 'ana'), async (userIds) => {
      if (!up) throw new Error('down')
      return userIds.map((userId) => authOf(userId, 1, { mod: userId === U.mod }))
    })
    const mod = await player('mod', { mod: true, authVersion: 1 })
    const ana = await player('ana', { authVersion: 1 })
    const target = roomSeatOfUser(runtime.state()!, U.ana)!.id
    const moderate = () => send(mod, 'chat_moderate', { targetPlayerId: target, banHours: 1 })
    // A proof every check.
    now += ROOM_AUTH_CHECK_MS
    await hub.checkAuth()
    const proved = now
    // mp-api goes down. One failed check changes nothing.
    up = false
    now += ROOM_AUTH_CHECK_MS
    await hub.checkAuth()
    expect(await moderate()).toBeUndefined()
    // The last proof is ROOM_AUTH_VALID_MS old: no more moderation, everything else goes on.
    now = proved + ROOM_AUTH_VALID_MS
    await hub.checkAuth()
    expect(await moderate()).toBeUndefined()
    now += 1
    expect(await moderate()).toMatchObject({ ok: false, error: 'forbidden' })
    expect(await send(mod, 'chat_send', { clientMessageId: 'msg-suspend-01', body: 'oi' })).toMatchObject({ ok: true })
    expect([mod.closedWith, ana.closedWith]).toEqual([null, null])
    expect(runtime.state()!.seats.find((seat) => seat.userId === U.mod)!.isModerator).toBe(true)
    // mp-api is back with the same version: the role is proved again.
    up = true
    now += ROOM_AUTH_CHECK_MS
    await hub.checkAuth()
    expect(await moderate()).toBeUndefined()
  })

  it('brings the roles and the bans of an answer into the room: an unban and a role removed outside the room', async () => {
    setup((prepared) => {
      seated('mod', 'ana')(prepared)
      prepared.input({ type: 'chat_ban', userId: U.ana, ban: { until: null } })
    }, async (userIds) => userIds.map((userId) => authOf(userId, 1)))
    const watcher = open()
    await hub.message(watcher, hello())
    // Tickets signed before the room learned the ban (a second, as their `iat` counts).
    now -= 1000
    const anaTicket = await ticket('ana', { authVersion: 0 })
    now += 1000
    const ana = open()
    await hub.message(ana, hello(anaTicket))
    const mod = await player('mod', { authVersion: 0, mod: true })
    expect(await send(ana, 'chat_send', { clientMessageId: 'msg-sync-0001', body: 'oi' })).toMatchObject({ ok: false, error: 'chat-banned' })
    now += ROOM_AUTH_CHECK_MS
    await hub.checkAuth()
    const state = runtime.state()!
    expect(state.chatBans).toEqual([])
    expect(state.seats.find((seat) => seat.userId === U.mod)!.isModerator).toBe(false)
    // Both accounts' versions rose: their sockets come back with new tickets.
    expect([ana.closedWith?.reason, mod.closedWith?.reason]).toEqual(['auth-changed', 'auth-changed'])
    const back = await player('ana', { authVersion: 1 })
    expect(await send(back, 'chat_send', { clientMessageId: 'msg-sync-0002', body: 'oi' })).toMatchObject({ ok: true })
    // An answer below the version the room holds changes nothing, however late it was read.
    now += MINUTE
    const stale = [
      { userId: U.ana, version: 0, isAdmin: false, isModerator: false, chatBan: { until: null } },
      { userId: U.mod, version: 0, isAdmin: false, isModerator: true, chatBan: null },
    ]
    expect(runtime.syncAuth(stale, now, now)).toEqual({ raised: [], applied: null })
    expect(runtime.state()!.chatBans).toEqual([])
    expect(runtime.state()!.seats.find((seat) => seat.userId === U.mod)!.isModerator).toBe(false)
  })

  it('takes the roles of a proved ticket into the seat when it connects', async () => {
    setup(seated('mod'))
    expect(runtime.state()!.seats.find((seat) => seat.userId === U.mod)!.isModerator).toBe(true)
    await player('mod', { mod: false, authVersion: 3 })
    expect(runtime.state()!.seats.find((seat) => seat.userId === U.mod)!.isModerator).toBe(false)
    // A ticket whose roles are not proved (old, no mp-api to ask) does not write them.
    await player('mod', aged(ROOM_AUTH_VALID_MS + 1000, { mod: true, authVersion: 3 }))
    expect(runtime.state()!.seats.find((seat) => seat.userId === U.mod)!.isModerator).toBe(false)
    // A ban the room learned at T0: a ticket signed a second later does not lift it (the clock
    // margin), one signed well after it, without the ban, does.
    setup((prepared) => {
      seated('ana')(prepared)
      prepared.input({ type: 'chat_ban', userId: U.ana, ban: { until: null } })
    })
    await player('ana')
    expect(runtime.state()!.chatBans).toHaveLength(1)
    now += ROOM_AUTH_TICKET_CLOCK_MARGIN_MS + 1000
    await player('ana')
    expect(runtime.state()!.chatBans).toEqual([])
  })
})

describe('room sockets: close and restart', () => {
  it('disconnects on close, once, and tells the other sockets', async () => {
    const watcher = open()
    await hub.message(watcher, hello())
    const ana = await player('ana')
    await send(ana, 'join_seat')
    const seen = watcher.sent.length
    ana.close(1000, 'bye')
    hub.closed(ana)
    hub.closed(ana)
    expect(runtime.state()!.connections).toEqual([])
    expect(watcher.sent.length).toBeGreaterThan(seen)
  })

  it('connects nothing for a socket that closed while its ticket was being checked', async () => {
    const seated = await player('bia')
    const before = runtime.state()
    const socket = open()
    const checking = hub.message(socket, hello(await ticket('ana')))
    socket.close(1006, 'lost')
    hub.closed(socket)
    await checking
    expect(runtime.state()).toEqual(before)
    expect(socket.sent).toEqual([])
    // The same for a new ticket on an open socket: the old socket's connection went with its
    // close, and the auth that was on its way does not bring it back.
    const fresh = hub.message(seated, encodeClientMessage({ type: 'auth', ticket: await ticket('bia') }))
    seated.close(1006, 'lost')
    hub.closed(seated)
    await fresh
    expect(runtime.state()!.connections).toEqual([])
  })

  it('drops the connections of sockets a restart took away', async () => {
    setup((prepared) => {
      prepared.connect('ana')
      prepared.cmd('ana', 'join_seat', {})
    })
    expect(runtime.state()!.connections.map((entry) => entry.socketId)).toEqual(['socket-ana'])
    const bia = await player('bia')
    hub.reconcile()
    expect(runtime.state()!.connections.map((entry) => entry.socketId)).toEqual([bia.attachment()!.socketId])
  })

  it('never logs a ticket, an account id or a name', async () => {
    const text = await ticket('ana', { displayName: 'Nome Secreto' })
    const first = open()
    await hub.message(first, hello(text))
    await hub.message(open(), hello(text))
    await hub.message(open(), hello(await ticket('ana', {}, OTHER_SECRET)))
    const logged = JSON.stringify(logs)
    expect(logs.length).toBeGreaterThan(0)
    expect(logged).not.toContain(text.split('.')[1])
    expect(logged).not.toContain(U.ana)
    expect(logged).not.toContain('Nome Secreto')
  })
})

describe('room sockets: the deletion of an account', () => {
  it('revokes only the seatless socket named in the periodic account check', async () => {
    let deleted = false
    setup(undefined, async (ids) => ids.map((id) => authOf(id, 0, id === U.bia && deleted ? { deleted: true } : {})))
    const gone = await player('bia')
    const live = await player('carla')
    const watcher = open()
    await hub.message(watcher, hello())
    expect(roomSeatOfUser(runtime.state()!, U.bia)).toBeNull()
    deleted = true
    now += ROOM_AUTH_CHECK_MS
    await hub.checkAuth()
    expect(authAsked).toEqual([[U.bia, U.carla]])
    expect(gone.closedWith).toEqual({ code: MP_CLOSE_CODES.forbidden, reason: 'account-deleted' })
    expect(live.closedWith).toBeNull()
    expect(watcher.closedWith).toBeNull()
    expect(runtime.isAccountDeleted(U.bia)).toBe(true)
  })

  it('forgets a seatless reporter on queue delivery after the last socket closed and the room reloaded', async () => {
    setup((prepared) => {
      prepared.connect('ana')
      prepared.cmd('ana', 'join_seat', {})
      prepared.cmd('ana', 'chat_send', { clientMessageId: 'fixture-line-1', body: 'linha' })
    })
    const reporter = await player('bia')
    const line = runtime.state()!.chat[0]
    await send(reporter, 'chat_report', { messageId: line.id, reason: 'spam' })
    hub.closed(reporter)
    reopenHub()
    expect(runtime.state()!.reports.map((report) => report.reporterUserId)).toEqual([U.bia])
    expect(hub.accountDeleted(U.bia)).toBe(true)
    expect(hub.accountDeleted(U.bia)).toBe(true)
    expect(JSON.stringify(runtime.state())).not.toContain(U.bia)
    reopenHub()
    expect(runtime.isAccountDeleted(U.bia)).toBe(true)

    const sendEffect = vi.fn(async () => ({ status: 'retry' as const, error: 'db-unavailable' }))
    await runtime.deliver(sendEffect, () => now)
    expect(sendEffect).toHaveBeenCalledWith(expect.objectContaining({ kind: 'chat_report', effect: expect.objectContaining({ reporterUserId: U.bia }) }))
    const retry = runtime.outbox().find((row) => row.kind === 'chat_report')!
    expect(retry.attempts).toBe(1)
    now = retry.nextAt
    const deliver = vi.fn(async () => ({ status: 'answered' as const, ok: true }))
    await runtime.deliver(deliver, () => now)
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ id: retry.id, kind: 'chat_report' }))
    expect(runtime.outbox().find((row) => row.id === retry.id)).toBeUndefined()
    expect(JSON.stringify(runtime.state())).not.toContain(U.bia)
  })

  it('does not persist a report on writer failure or a stale authorization after revocation', async () => {
    setup((prepared) => {
      prepared.connect('ana')
      prepared.cmd('ana', 'join_seat', {})
      prepared.cmd('ana', 'chat_send', { clientMessageId: 'fixture-race-line', body: 'linha' })
    })
    const reporter = await player('bia')
    const report = cmd('chat_report', { messageId: runtime.state()!.chat[0].id, reason: 'spam' })
    subscribe = async () => { throw new Error('writer unavailable') }
    await hub.message(reporter, report.frame)
    expect(reporter.last()).toMatchObject({ id: report.id, ok: false, error: 'report-auth-unavailable' })
    expect(runtime.state()!.cmds.some((record) => record.id === report.id)).toBe(false)
    let done!: (answer: string) => void
    subscribe = () => new Promise((resolve) => { done = resolve })
    const sending = hub.message(reporter, report.frame)
    expect(hub.accountDeleted(U.bia)).toBe(true)
    done('subscribed')
    await sending
    expect(reporter.closedWith?.reason).toBe('account-deleted')
    expect(runtime.outbox().filter((row) => row.kind === 'chat_report')).toEqual([])
  })

  it('keeps queued seatless evidence across reload but refuses new evidence for a deleted account', async () => {
    setup((prepared) => {
      prepared.connect('ana')
      prepared.cmd('ana', 'join_seat', {})
      for (let i = 0; i < 2; i += 1) prepared.cmd('ana', 'chat_send', { clientMessageId: `fixture-line-${i}`, body: `linha ${i}` })
    })
    const watcher = open()
    await hub.message(watcher, hello())
    const bia = await player('bia')
    const control = await player('carla')
    const stale = await ticket('bia')
    const [first, second] = runtime.state()!.chat.map((line) => ({ messageId: line.id, reason: 'spam' }))
    const reports = () => runtime.outbox().filter((row) => row.kind === 'chat_report')
    expect(roomSeatOfUser(runtime.state()!, U.bia)).toBeNull()
    expect(await send(watcher, 'chat_report', first)).toMatchObject({ ok: false, error: 'forbidden' })
    await send(bia, 'chat_report', first)
    const evidence = reports()[0]
    expect(evidence).toBeDefined()
    // One tab goes away, an existing authenticated tab survives the reload.
    const tab = await player('bia')
    hub.closed(bia)
    reopenHub()
    expect(runtime.state()!.reports.map((report) => report.reporterUserId)).toEqual([U.bia])
    expect(reports()).toEqual([evidence])

    subscribe = async (roomId, userId) => {
      expect(roomId).toBe(runtime.state()!.id)
      return userId === U.bia ? 'account-deleted' : 'subscribed'
    }
    // Even before the next cron tick, admitting new evidence requires a live account.
    await send(tab, 'chat_report', second)
    expect(tab.closedWith).toEqual({ code: MP_CLOSE_CODES.forbidden, reason: 'account-deleted' })
    expect(JSON.stringify(runtime.state())).not.toContain(U.bia)
    expect(reports()).toEqual([evidence])
    expect(hub.accountDeleted(U.bia)).toBe(true) // cron delivery after the inline refusal
    expect(hub.accountDeleted(U.bia)).toBe(true) // lost acknowledgement
    expect(reports()).toEqual([evidence])
    const again = open()
    await hub.message(again, hello(stale))
    expect(again.closedWith).toEqual({ code: MP_CLOSE_CODES.forbidden, reason: 'account-deleted' })
    expect(watcher.closedWith).toBeNull()
    expect(control.closedWith).toBeNull()
    await send(control, 'chat_report', second)
    expect(reports()).toHaveLength(2)
  })

  it('publishes the scrub, then closes the account\'s sockets with 4403, and refuses its tickets for good', async () => {
    const watcher = open()
    await hub.message(watcher, hello())
    const ana = await player('ana')
    await send(ana, 'join_seat')
    await send(ana, 'chat_send', { clientMessageId: 'msg-gone-0001', body: 'oi' })
    const tab = await player('ana')
    const bia = await player('bia')
    await send(bia, 'join_seat')
    const seq = runtime.state()!.seq
    const seen = watcher.sent.length

    expect(hub.accountDeleted(U.ana)).toBe(true)
    expect(ana.closedWith).toEqual({ code: MP_CLOSE_CODES.forbidden, reason: 'account-deleted' })
    expect(tab.closedWith).toEqual({ code: MP_CLOSE_CODES.forbidden, reason: 'account-deleted' })
    expect(bia.closedWith).toBeNull()
    expect(watcher.closedWith).toBeNull()
    // The other sockets get the scrub in sequence: the lines that went, then the seat.
    const events = watcher.frames().slice(seen).filter((frame) => frame.type === 'event')
    expect(events.map((frame) => frame.type === 'event' && frame.event)).toEqual(['chat', 'player'])
    expect(events.map((frame) => frame.type === 'event' && frame.seq)).toEqual([seq + 1, seq + 2])
    expect(runtime.state()!.connections.some((entry) => entry.userId === U.ana)).toBe(false)
    expect(runtime.state()!.chat).toEqual([])
    // Her ticket, an old one or a new one, never gets in again, and the client is told not to ask.
    for (const version of [0, 5]) {
      const again = open()
      await hub.message(again, hello(await ticket('ana', { authVersion: version })))
      expect(again.closedWith).toEqual({ code: MP_CLOSE_CODES.forbidden, reason: 'account-deleted' })
    }
    expect(logs).toContainEqual({ level: 'info', message: 'account-deleted', data: { closed: 2 } })
    expect(JSON.stringify(logs)).not.toContain(U.ana)
    // The game goes on for Bia.
    expect(await send(bia, 'chat_send', { clientMessageId: 'msg-stay-0001', body: 'ainda aqui' })).toMatchObject({ ok: true })
  })

  it('a second delivery sends nothing to a room of 64 sockets and costs no client a snapshot', async () => {
    // 62 watchers and two players: every socket folds what it gets into its view, as the client
    // does (src/mpRoomView.ts); a gap there is a resync, a whole snapshot again.
    const watchers: FakeSocket[] = []
    for (let index = 0; index < 62; index += 1) {
      const watcher = open()
      await hub.message(watcher, hello())
      watchers.push(watcher)
    }
    const ana = await player('ana')
    await send(ana, 'join_seat')
    await send(ana, 'chat_send', { clientMessageId: 'msg-gone-0002', body: 'oi' })
    const bia = await player('bia')
    await send(bia, 'join_seat')
    const everyone = [...watchers, bia]
    expect(everyone).toHaveLength(63)

    expect(hub.accountDeleted(U.ana)).toBe(true)
    const log = structuredClone(runtime.state()!.events)
    expect(log.length).toBeGreaterThan(0)
    const sentAfterFirst = everyone.map((socket) => socket.sent.length)
    const writes: string[] = []
    const exec = storage.sql.exec.bind(storage.sql)
    storage.sql.exec = (query, ...bindings) => {
      if (!/^\s*select/i.test(query)) writes.push(query.trim().split(/\s+/).slice(0, 3).join(' '))
      return exec(query, ...bindings)
    }
    const before = structuredClone(runtime.state())
    now += 1000
    expect(hub.accountDeleted(U.ana)).toBe(true)
    storage.sql.exec = exec
    // Nothing went out, nothing was written, and the log is the one the clients folded.
    expect(everyone.map((socket) => socket.sent.length)).toEqual(sentAfterFirst)
    expect(writes).toEqual([])
    expect(runtime.state()!.events).toEqual(log)
    expect(runtime.state()).toEqual(before)

    // Each client: one snapshot (its welcome), every event folded in order, no gap to resync.
    for (const socket of everyone) {
      let view: MpRoomView | null = null
      let snapshots = 0
      let gaps = 0
      for (const frame of socket.frames()) {
        if (frame.type === 'welcome') {
          snapshots += 1
          view = mpRoomViewFrom({ seq: frame.seq, playerId: frame.playerId ?? null, snapshot: frame.snapshot as never, chat: frame.chat as never })
        } else if (frame.type === 'ack' && frame.result && 'snapshot' in frame.result) {
          snapshots += 1
        } else if (frame.type === 'event' && view) {
          const fold = foldMpRoomEvent(view, { seq: frame.seq, event: frame.event, data: frame.data })
          if (fold.kind === 'gap') gaps += 1
          if (fold.kind === 'applied') view = fold.view
        }
      }
      expect({ snapshots, gaps }).toEqual({ snapshots: 1, gaps: 0 })
      expect(view!.seq).toBe(runtime.state()!.seq)
      expect(JSON.stringify(view)).not.toContain(U.ana)
    }
  })

  it('refuses the hello of a ticket checked while the account was deleted', async () => {
    const socket = open()
    const checking = hub.message(socket, hello(await ticket('ana')))
    expect(hub.accountDeleted(U.ana)).toBe(true)
    await checking
    expect(socket.closedWith).toEqual({ code: MP_CLOSE_CODES.forbidden, reason: 'account-deleted' })
    expect(runtime.state()!.connections).toEqual([])
  })
})

describe('room sockets: failed sends', () => {
  // A socket whose connection is gone before the runtime tells the room: send throws, but the
  // socket is still in the list and its close event has not come yet.
  function breakSend(socket: FakeSocket) {
    socket.send = () => {
      throw new Error('gone')
    }
  }

  it('logs a socket whose sends fail once, with its id, not once per frame', async () => {
    const watcher = open()
    await hub.message(watcher, hello())
    const other = open()
    await hub.message(other, hello())
    breakSend(watcher)
    breakSend(other)
    const ana = await player('ana')
    expect(await send(ana, 'join_seat')).toMatchObject({ type: 'ack', ok: true })
    const bia = await player('bia')
    expect(await send(bia, 'join_seat')).toMatchObject({ type: 'ack', ok: true })
    const failed = logs.filter((entry) => entry.message === 'socket-send-failed')
    expect(failed).toEqual([
      { level: 'info', message: 'socket-send-failed', data: { socketId: watcher.attachment()!.socketId } },
      { level: 'info', message: 'socket-send-failed', data: { socketId: other.attachment()!.socketId } },
    ])
  })

  it('forgets a socket at its close, so a later socket with the same id logs its failed send again', async () => {
    const watcher = open()
    await hub.message(watcher, hello())
    breakSend(watcher)
    const ana = await player('ana')
    expect(await send(ana, 'join_seat')).toMatchObject({ type: 'ack', ok: true })
    const attachment = watcher.attachment()!
    hub.closed(watcher)
    // The hub keeps nothing of a closed socket: a socket that comes back with its id (a restarted
    // room counts its ids again) is a new socket, and its first failed send is logged.
    const reused = new FakeSocket()
    sockets.push(reused)
    reused.attach({ ...attachment, phase: 'open' })
    breakSend(reused)
    const bia = await player('bia')
    expect(await send(bia, 'join_seat')).toMatchObject({ type: 'ack', ok: true })
    const failed = logs.filter((entry) => entry.message === 'socket-send-failed')
    expect(failed).toEqual([
      { level: 'info', message: 'socket-send-failed', data: { socketId: attachment.socketId } },
      { level: 'info', message: 'socket-send-failed', data: { socketId: attachment.socketId } },
    ])
  })
})
