// The wire between a client socket of a Durable Object room (src/mpRoomSocket.ts) and the room's own
// socket hub (workers/mp-rooms/src/roomSockets.ts), its runtime over Node's SQLite and the reducer:
// tickets signed as mp-api signs them, frames through the protocol on both sides, a wire that can
// lose a frame, mute the room's `pong` or drop the connection. Shared by tests/mp-room-socket.test.ts
// and tests/mp-room-transport.test.ts.
import { DatabaseSync } from 'node:sqlite'
import { vi } from 'vitest'
import { parseClientMessage } from '../supabase/functions/_shared/mpCore/protocol.ts'
import type { RoomLog } from '../supabase/functions/_shared/mpCore/room.ts'
import { newRoomTicketNonce, signRoomTicket, type RoomTicketClaims } from '../supabase/functions/_shared/mpCore/roomTicket.ts'
import { RoomPersistence } from '../workers/mp-rooms/src/roomPersistence.ts'
import { RoomRuntime } from '../workers/mp-rooms/src/roomRuntime.ts'
import { RoomSocketHub, type RoomSocket, type RoomSocketAttachment } from '../workers/mp-rooms/src/roomSockets.ts'
import type { RoomSql, RoomSqlValue } from '../workers/mp-rooms/src/roomStorage.ts'
import type { MpRoomTicket, MpWebSocketLike } from '../src/mpRoomSocket'
import { Room, U, type Who } from './mpRoomHarness'

export const SECRET = 'test-secret-0123456789-abcdefghijklmnop'
export const OTHER_SECRET = 'other-secret-0123456789-abcdefghijklmno'

export function openStorage() {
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

// The room's end of one connection (RoomSocket) and the client's (MpWebSocketLike), joined by a
// wire that delivers in order, a frame at a time.
export class ServerEnd implements RoomSocket {
  closedWith: { code: number; reason: string } | null = null
  #attachment: RoomSocketAttachment | null = null
  readonly link: Link
  constructor(link: Link) {
    this.link = link
  }
  send(text: string): void {
    if (this.closedWith) throw new Error('closed')
    this.link.toClient(text)
  }
  close(code: number, reason: string): void {
    if (this.closedWith) return
    this.closedWith = { code, reason }
    this.link.closeClient(code, reason)
  }
  attachment(): RoomSocketAttachment | null {
    return this.#attachment == null ? null : structuredClone(this.#attachment)
  }
  attach(value: RoomSocketAttachment): void {
    this.#attachment = structuredClone(value)
  }
}

export class Link implements MpWebSocketLike {
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  readonly server: ServerEnd
  readonly sentByClient: string[] = []
  clientClosed = false
  #chain: Promise<void> = Promise.resolve()
  readonly room: TestRoom
  constructor(room: TestRoom) {
    this.room = room
    this.server = new ServerEnd(this)
    room.links.push(this)
    queueMicrotask(() => {
      if (room.refuseOpen) return this.closeClient(1006, '')
      room.hub.accept(this.server, '203.0.113.7')
      this.onopen?.({})
    })
  }
  // Client -> room, one frame after the other (the room reads a socket's frames in order).
  send(data: string): void {
    if (this.clientClosed) throw new Error('closed')
    this.sentByClient.push(data)
    if (data === 'ping') {
      if (!this.room.mutePongs) queueMicrotask(() => this.toClient('pong'))
      return
    }
    this.#chain = this.#chain.then(() => (this.server.closedWith ? undefined : this.room.hub.message(this.server, data)))
  }
  close(): void {
    if (this.clientClosed) return
    this.clientClosed = true
    if (!this.server.closedWith) {
      this.server.closedWith = { code: 1000, reason: 'client' }
      this.room.hub.closed(this.server)
    }
  }
  // Room -> client.
  toClient(text: string): void {
    if (this.clientClosed) return
    if (this.room.dropNext?.(text, this)) {
      this.room.dropNext = null
      return
    }
    queueMicrotask(() => {
      if (!this.clientClosed) this.onmessage?.({ data: text })
    })
  }
  closeClient(code: number, reason: string): void {
    if (this.clientClosed) return
    this.clientClosed = true
    queueMicrotask(() => this.onclose?.({ code, reason }))
  }
  // The network goes: both ends see a close, no frame of it gets through.
  cut(): void {
    if (!this.server.closedWith) {
      this.server.closedWith = { code: 1006, reason: '' }
      this.room.hub.closed(this.server)
    }
    this.closeClient(1006, '')
  }
}

export class TestRoom {
  readonly room = new Room(4)
  readonly storage = openStorage()
  readonly logs: RoomLog[] = []
  readonly links: Link[] = []
  runtime!: RoomRuntime
  hub!: RoomSocketHub
  mutePongs = false
  refuseOpen = false
  dropNext: ((text: string, link: Link) => boolean) | null = null
  #ids = 0

  constructor(prepare: (room: Room) => void = () => {}) {
    prepare(this.room)
    new RoomPersistence(this.storage).commit(this.room.state)
    this.runtime = new RoomRuntime(this.storage, this.room.h.deps, (entry) => this.logs.push(entry))
    this.hub = new RoomSocketHub({
      runtime: () => this.runtime,
      sockets: () => this.links.map((link) => link.server).filter((socket) => !socket.closedWith),
      secrets: () => [SECRET],
      clock: () => Date.now(),
      subscribeReport: async () => 'subscribed',
      log: (entry) => this.logs.push(entry),
      newSocketId: () => `sock-${++this.#ids}`,
    })
  }

  state() {
    return this.runtime.state()!
  }

  ticketOf(who: Who, extra: Partial<RoomTicketClaims> = {}, secret = SECRET): Promise<MpRoomTicket> {
    const iat = Math.floor(Date.now() / 1000)
    const claims: RoomTicketClaims = {
      userId: U[who],
      code: this.state().code,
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
    return signRoomTicket(claims, secret).then((ticket) => ({ ticket, expiresAt: new Date(claims.exp * 1000).toISOString() }))
  }

  live(): Link[] {
    return this.links.filter((link) => !link.clientClosed)
  }

  // Frames a client sent, read as the room reads them.
  cmds(link: Link): { id: string; op: string }[] {
    return link.sentByClient
      .map((text) => parseClientMessage(text))
      .flatMap((parsed) => (parsed.ok && parsed.message.type === 'cmd' ? [{ id: parsed.message.id, op: parsed.message.op }] : []))
  }
}

// Waits by the real clock (WebCrypto answers off the fake one), moving the fake one when asked.
export async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = performance.now() + 5_000
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(`timed out: ${what}`)
    // Timers due now (a reconnect at once) run; the fake clock does not move.
    await vi.advanceTimersByTimeAsync(0)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

export async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  // What the timers started (a reconnect, a ticket) may need the real clock.
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}
