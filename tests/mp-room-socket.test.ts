// The client socket of a Durable Object room (src/mpRoomSocket.ts) against the room's own socket
// hub (workers/mp-rooms/src/roomSockets.ts), its runtime over Node's SQLite and the reducer, through
// the wire of tests/mpRoomWire.ts. What the client shows must be the room.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MP_CLOSE_CODES } from '../supabase/functions/_shared/mpCore/protocol.ts'
import { roomChatHistory, roomSeatOfUser, roomSnapshot } from '../supabase/functions/_shared/mpCore/room.ts'
import { ROOM_TICKET_EXPIRY_GRACE_MS } from '../supabase/functions/_shared/mpCore/roomTicket.ts'
import { RoomRuntime } from '../workers/mp-rooms/src/roomRuntime.ts'
import { ROOM_SOCKET_CMD_BURST } from '../workers/mp-rooms/src/roomSockets.ts'
import {
  MP_ROOM_CMD_TIMEOUT_MS,
  MP_ROOM_PING_MS,
  MP_ROOM_PONG_TIMEOUT_MS,
  MP_ROOM_TICKET_FAILURES_MAX,
  MP_ROOM_TICKET_REFRESH_LEAD_MS,
  MpRoomFatalError,
  openMpRoomSocket,
  type MpRoomSocket,
  type MpRoomSocketStatus,
  type MpRoomTicket,
  type MpRoomTicketReason,
} from '../src/mpRoomSocket'
import type { MpRoomView } from '../src/mpRoomView'
import { T0, U } from './mpRoomHarness'
import { Link, OTHER_SECRET, TestRoom, advance, openStorage, until } from './mpRoomWire'

type Row = Record<string, unknown>

interface Client {
  socket: MpRoomSocket
  views: MpRoomView[]
  statuses: MpRoomSocketStatus[]
  fatal: string[]
  chat: { lines: Row[]; incoming: boolean }[]
  tickets: MpRoomTicketReason[]
}

function client(room: TestRoom, ticket: (reason: MpRoomTicketReason, count: number) => Promise<MpRoomTicket | null>, engineVersion = room.state().engineVersion): Client {
  const out: Client = { socket: null as unknown as MpRoomSocket, views: [], statuses: [], fatal: [], chat: [], tickets: [] }
  out.socket = openMpRoomSocket(
    {
      url: 'wss://mp.test/v1/rooms/ABC2345/ws',
      hello: { clientBuildId: 'build-test', engineVersion, engineFingerprint: '0'.repeat(64) },
      ticket: (reason) => {
        out.tickets.push(reason)
        return ticket(reason, out.tickets.length)
      },
      WebSocket: class extends Link {
        constructor() {
          super(room)
        }
      },
      random: () => 0.5,
    },
    {
      onView: (view) => out.views.push(view),
      onStatus: (status) => out.statuses.push(status),
      onFatal: (error) => out.fatal.push(error),
      onChat: (lines, incoming) => out.chat.push({ lines: lines as unknown as Row[], incoming }),
    },
  )
  return out
}

function comparable(snapshot: { room: Row; players: Row[] }, viewerId: string | null): unknown {
  const copy = JSON.parse(JSON.stringify(snapshot)) as { room: Row; players: Row[] }
  delete copy.room.updated_at
  for (const player of copy.players) {
    if (player.presence_connected === true) delete player.last_seen_at
    if (player.id === viewerId) delete player.draft_ops
  }
  return copy
}

function expectRoom(room: TestRoom, who: Client): void {
  const view = who.socket.view()!
  expect(view.seq).toBe(room.state().seq)
  expect(comparable(view.snapshot as unknown as { room: Row; players: Row[] }, view.playerId)).toEqual(comparable(roomSnapshot(room.state(), view.playerId, Date.now()), view.playerId))
}

// A lobby with the creator seated (no socket of its own: it came through the create route).
function lobby(): TestRoom {
  return new TestRoom((room) => {
    room.connect('creator')
    room.cmd('creator', 'chat_send', { clientMessageId: 'msg-lobby-01', body: 'bem-vindos' })
    room.disconnect('creator')
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(T0 + 1000)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the client socket of a room (src/mpRoomSocket.ts) against the room hub', () => {
  it('opens with a ticket, takes a seat, and shows the room the others change', async () => {
    const room = lobby()
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome')
    // The welcome brings the chat: no resync on the way in.
    expect(ana.chat[0]).toEqual({ lines: roomChatHistory(room.state()), incoming: false })
    expect(ana.chat[0].lines).toHaveLength(1)
    expect(room.cmds(room.links[0]).map((entry) => entry.op)).toEqual([])
    expect(ana.socket.view()!.playerId).toBeNull()
    const joined = await ana.socket.command('join_seat', {})
    expect(joined.ok).toBe(true)
    const seat = roomSeatOfUser(room.state(), U.ana)!
    expect(ana.socket.view()!.playerId).toBe(seat.id)
    expectRoom(room, ana)

    const bia = client(room, () => room.ticketOf('bia'))
    await until(() => bia.socket.view() != null, 'welcome of bia')
    expect((await bia.socket.command('join_seat', {})).ok).toBe(true)
    expect((await bia.socket.command('chat_send', { clientMessageId: 'msg-bia-0001', body: 'oi' })).ok).toBe(true)
    await until(() => ana.chat.some((entry) => entry.incoming), 'chat line at ana')
    expect(ana.chat.at(-1)).toMatchObject({ incoming: true, lines: [expect.objectContaining({ body: 'oi' })] })
    expectRoom(room, ana)
    expectRoom(room, bia)
    expect(ana.statuses).toEqual(['connecting', 'open'])
    ana.socket.close()
    bia.socket.close()
  })

  it('a spectator watches without a ticket and is refused every command', async () => {
    const room = lobby()
    const watcher = client(room, async () => null)
    await until(() => watcher.socket.view() != null, 'welcome')
    expect(await watcher.socket.command('join_seat', {})).toEqual({ ok: false, error: 'forbidden' })
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome of ana')
    await ana.socket.command('join_seat', {})
    await until(() => watcher.socket.view()!.seq === room.state().seq, 'events at the spectator')
    expectRoom(room, watcher)
    watcher.socket.close()
    ana.socket.close()
  })

  it('takes a new ticket at every connect and sends a command again under its id after a drop: the room runs it once', async () => {
    const room = lobby()
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome')
    await ana.socket.command('join_seat', {})
    // The room runs the chat line, and the connection drops before its ack reaches the client.
    room.dropNext = (text) => text.includes('"type":"ack"')
    const sent = ana.socket.command('chat_send', { clientMessageId: 'msg-ana-00001', body: 'só uma vez' })
    await until(() => room.state().chat.length === 2, 'the line in the room')
    room.links[0].cut()
    await advance(1_000)
    await until(() => room.live().length === 1 && ana.socket.view() != null && ana.statuses.at(-1) === 'open', 'reconnect')
    const ack = await sent
    expect(ack).toMatchObject({ ok: true })
    expect(room.state().chat.filter((line) => line.body === 'só uma vez')).toHaveLength(1)
    // Same id on both sockets; a new ticket for the second (the room burnt the first nonce).
    const first = room.cmds(room.links[0]).find((entry) => entry.op === 'chat_send')!
    const again = room.cmds(room.links[1]).find((entry) => entry.op === 'chat_send')!
    expect(again.id).toBe(first.id)
    expect(ana.tickets).toEqual(['connect', 'connect'])
    expect(ana.statuses).toEqual(['connecting', 'open', 'reconnecting', 'reconnecting', 'open'])
    expectRoom(room, ana)
    ana.socket.close()
  })

  it('sends a command given while the socket is away once it is back', async () => {
    const room = lobby()
    room.refuseOpen = true
    const ana = client(room, () => room.ticketOf('ana'))
    const joined = ana.socket.command('join_seat', {})
    await until(() => ana.statuses.includes('reconnecting'), 'first open refused')
    room.refuseOpen = false
    await advance(1_000)
    expect(await joined).toMatchObject({ ok: true })
    expect(roomSeatOfUser(room.state(), U.ana)).not.toBeNull()
    ana.socket.close()
  })

  it('asks the whole room again after a lost event, and folds what came before the answer', async () => {
    const room = lobby()
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome')
    await ana.socket.command('join_seat', {})
    const bia = client(room, () => room.ticketOf('bia'))
    await until(() => bia.socket.view() != null, 'welcome of bia')
    // The next event to ana is lost (a frame this build could not read).
    const anaLink = room.links[0]
    room.dropNext = (text, link) => link === anaLink && text.includes('"type":"event"')
    await bia.socket.command('join_seat', {})
    await bia.socket.command('chat_send', { clientMessageId: 'msg-bia-0002', body: 'depois' })
    await until(() => room.cmds(room.links[0]).some((entry) => entry.op === 'resync'), 'resync asked')
    await until(() => ana.socket.view()!.seq === room.state().seq, 'resynced')
    expectRoom(room, ana)
    expect(ana.socket.view()!.chat.map((line) => line.body)).toEqual(['bem-vindos', 'depois'])
    ana.socket.close()
    bia.socket.close()
  })

  it('folds the events that come between the resync and its answer (the resync\'s own presence)', async () => {
    const room = lobby()
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome')
    await ana.socket.command('join_seat', {})
    // Idle: the next command of hers (the resync) wakes her seat, and that presence event leaves
    // after the snapshot of the resync was read and before its answer.
    expect((await ana.socket.command('presence', { idle: true })).ok).toBe(true)
    const bia = client(room, () => room.ticketOf('bia'))
    await until(() => bia.socket.view() != null, 'welcome of bia')
    const anaLink = room.links[0]
    room.dropNext = (text, link) => link === anaLink && text.includes('"type":"event"')
    await bia.socket.command('join_seat', {})
    await bia.socket.command('chat_send', { clientMessageId: 'msg-bia-0003', body: 'acorda' })
    await until(() => room.cmds(anaLink).some((entry) => entry.op === 'resync'), 'resync asked')
    await until(() => ana.socket.view()!.seq === room.state().seq, 'the presence event after the answer')
    expect(room.cmds(anaLink).filter((entry) => entry.op === 'resync')).toHaveLength(1)
    expect(ana.socket.view()!.snapshot.players.find((player) => player.id === ana.socket.view()!.playerId)?.presence_idle).toBe(false)
    expectRoom(room, ana)
    ana.socket.close()
    bia.socket.close()
  })

  it('says the chat it holds again when the room takes lines back (a deleted account), and not as new lines', async () => {
    const room = lobby()
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome')
    await ana.socket.command('join_seat', {})
    const bia = client(room, () => room.ticketOf('bia'))
    await until(() => bia.socket.view() != null, 'welcome of bia')
    await bia.socket.command('join_seat', {})
    await bia.socket.command('chat_send', { clientMessageId: 'msg-bia-0004', body: 'da bia' })
    await ana.socket.command('chat_send', { clientMessageId: 'msg-ana-0004', body: 'da ana' })
    await until(() => ana.socket.view()!.chat.length === 3, 'the lines at ana')
    const heard = ana.chat.length

    expect(room.hub.accountDeleted(U.bia)).toBe(true)
    await until(() => ana.socket.view()!.seq === room.state().seq, 'the deletion at ana')
    // One call: every line the view holds now, `incoming` false. The lines are not new, and the
    // room was not asked again.
    expect(ana.chat.slice(heard).map((entry) => ({ bodies: entry.lines.map((line) => line.body), incoming: entry.incoming }))).toEqual([
      { bodies: ['bem-vindos', 'da ana'], incoming: false },
    ])
    expect(ana.chat.at(-1)!.lines).toEqual(ana.socket.view()!.chat)
    expect(roomChatHistory(room.state()).map((line) => line.body)).toEqual(['bem-vindos', 'da ana'])
    expect(room.cmds(room.links[0]).map((entry) => entry.op)).not.toContain('resync')
    // The next line is a new one again.
    await ana.socket.command('chat_send', { clientMessageId: 'msg-ana-0005', body: 'depois' })
    await until(() => ana.chat.length === heard + 2, 'the next line')
    expect(ana.chat.at(-1)).toMatchObject({ incoming: true, lines: [{ body: 'depois' }] })
    ana.socket.close()
    bia.socket.close()
  })

  it('says an empty chat when the event that took the lines back was lost and the resync answers a room without lines', async () => {
    const room = new TestRoom()
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome')
    await ana.socket.command('join_seat', {})
    const bia = client(room, () => room.ticketOf('bia'))
    await until(() => bia.socket.view() != null, 'welcome of bia')
    await bia.socket.command('join_seat', {})
    await bia.socket.command('chat_send', { clientMessageId: 'msg-bia-0005', body: 'da bia' })
    await until(() => ana.socket.view()!.chat.length === 1, 'the line at ana')
    const anaLink = room.links[0]
    const heard = ana.chat.length
    room.dropNext = (text, link) => link === anaLink && text.includes('"removed"')

    expect(room.hub.accountDeleted(U.bia)).toBe(true)
    await until(() => room.cmds(anaLink).some((entry) => entry.op === 'resync'), 'resync asked')
    await until(() => ana.socket.view()!.seq === room.state().seq, 'resynced')
    expect(room.dropNext).toBeNull()
    expect(ana.chat.slice(heard)).toEqual([{ lines: [], incoming: false }])
    expect(ana.socket.view()!.chat).toEqual([])
    ana.socket.close()
    bia.socket.close()
  })

  it('says no chat for a welcome that brings none (an older room): the resync it asks says which lines the room has', async () => {
    const room = lobby()
    const chat: { bodies: unknown[]; incoming: boolean }[] = []
    const socket = openMpRoomSocket(
      {
        url: 'wss://mp.test/v1/rooms/ABC2345/ws',
        hello: { clientBuildId: 'build-test', engineVersion: room.state().engineVersion, engineFingerprint: '0'.repeat(64) },
        ticket: () => room.ticketOf('ana'),
        // The welcome of a room of before the chat in it.
        WebSocket: class extends Link {
          constructor() {
            super(room)
          }
          override toClient(text: string): void {
            const frame = text.startsWith('{') ? JSON.parse(text) as Row : null
            if (frame?.type === 'welcome') delete frame.chat
            super.toClient(frame ? JSON.stringify(frame) : text)
          }
        },
        random: () => 0.5,
      },
      { onChat: (lines, incoming) => chat.push({ bodies: lines.map((line) => line.body), incoming }) },
    )
    await until(() => socket.view() != null, 'welcome')
    await until(() => chat.length > 0, 'the chat of the resync')
    // Nothing said the room had no line while only the welcome was in: one call, with the history.
    expect(chat).toEqual([{ bodies: ['bem-vindos'], incoming: false }])
    expect(room.cmds(room.links[0]).map((entry) => entry.op)).toEqual(['resync'])
    socket.close()
  })

  it('drops a socket the room stopped answering and opens another', async () => {
    const room = lobby()
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome')
    await advance(MP_ROOM_PING_MS)
    expect(room.links[0].sentByClient.filter((text) => text === 'ping')).toHaveLength(1)
    expect(room.live()).toHaveLength(1)
    room.mutePongs = true
    await advance(MP_ROOM_PING_MS + MP_ROOM_PONG_TIMEOUT_MS)
    expect(room.links[0].clientClosed).toBe(true)
    room.mutePongs = false
    await advance(1_000)
    await until(() => ana.statuses.at(-1) === 'open' && room.live().length === 1, 'back')
    ana.socket.close()
  })

  it('goes on past the burst of its socket: a refused command goes again under its id', async () => {
    const room = lobby()
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome')
    const acks = Array.from({ length: ROOM_SOCKET_CMD_BURST + 6 }, (_, index) => ana.socket.command('presence', { idle: index % 2 === 0 }))
    await until(() => room.cmds(room.links[0]).length >= ROOM_SOCKET_CMD_BURST + 6, 'all sent')
    for (let turn = 0; turn < 10; turn += 1) await advance(1_000)
    expect((await Promise.all(acks)).every((ack) => ack.ok)).toBe(true)
    // The ones past the burst were sent twice, each time with its own id.
    const ids = room.cmds(room.links[0]).map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ROOM_SOCKET_CMD_BURST + 6)
    expect(ids.length).toBeGreaterThan(ROOM_SOCKET_CMD_BURST + 6)
    ana.socket.close()
  })

  it('replaces its ticket before it expires and keeps the socket', async () => {
    const room = lobby()
    const ana = client(room, (reason) => room.ticketOf('ana', reason === 'refresh' ? {} : { exp: Math.floor(Date.now() / 1000) + 600 }))
    await until(() => ana.socket.view() != null, 'welcome')
    const first = room.links[0].server.attachment()!.claims!
    await advance(600_000 - MP_ROOM_TICKET_REFRESH_LEAD_MS)
    await until(() => room.links[0].sentByClient.some((text) => text.startsWith('{"type":"auth"')), 'auth sent')
    // The room checks the new ticket's MAC off the fake clock (WebCrypto): the clock moves only
    // once the room holds it, still before the first ticket's exp.
    await until(() => room.links[0].server.attachment()?.claims?.nonce !== first.nonce, 'the room took the new ticket')
    expect(Date.now()).toBeLessThan(first.exp * 1000)
    expect(room.links[0].server.attachment()!.claims!.exp).toBeGreaterThan(first.exp)
    await advance(5_000)
    // Past the first ticket's exp and its grace: the room's sweep keeps the socket.
    await advance(MP_ROOM_TICKET_REFRESH_LEAD_MS + ROOM_TICKET_EXPIRY_GRACE_MS)
    room.hub.sweep()
    await advance(0)
    expect(room.links[0].clientClosed).toBe(false)
    expect(ana.tickets).toEqual(['connect', 'refresh'])
    expect((await ana.socket.command('resync', {})).ok).toBe(true)
    expect(room.links).toHaveLength(1)
    ana.socket.close()
  })

  it('without a new ticket, the same clock takes the socket away at the first ticket deadline', async () => {
    const room = lobby()
    const ana = client(room, (reason) => (reason === 'refresh' ? Promise.resolve(null) : room.ticketOf('ana', { exp: Math.floor(Date.now() / 1000) + 600 })))
    await until(() => ana.socket.view() != null, 'welcome')
    await advance(600_000 - MP_ROOM_TICKET_REFRESH_LEAD_MS)
    await until(() => ana.tickets.length === 2, 'refresh asked')
    await advance(5_000)
    await advance(MP_ROOM_TICKET_REFRESH_LEAD_MS + ROOM_TICKET_EXPIRY_GRACE_MS)
    room.hub.sweep()
    await advance(0)
    expect(ana.tickets.slice(0, 2)).toEqual(['connect', 'refresh'])
    expect(room.links[0].sentByClient.some((text) => text.startsWith('{"type":"auth"'))).toBe(false)
    expect(room.links[0].server.closedWith).toEqual({ code: MP_CLOSE_CODES.ticketInvalid, reason: 'ticket-expired' })
    expect(room.links[0].clientClosed).toBe(true)
    ana.socket.close()
  })

  it.each([
    ['chat_moderate', (target: string) => ({ targetPlayerId: target, banHours: 1 })],
    ['name_reset', (target: string) => ({ targetPlayerId: target, kind: 'display_name' })],
  ] as const)('gives a moderator a new ticket once when the room says forbidden to %s, and sends the command again under a new id', async (op, argsOf) => {
    const room = lobby()
    const ana = client(room, () => room.ticketOf('ana'))
    await until(() => ana.socket.view() != null, 'welcome')
    await ana.socket.command('join_seat', {})
    const target = roomSeatOfUser(room.state(), U.ana)!.id
    // The first ticket does not carry the role (as a ticket whose proof lapsed); the new one does.
    const mod = client(room, (reason) => room.ticketOf('mod', { mod: reason === 'roles' }))
    await until(() => mod.socket.view() != null, 'welcome of mod')
    await mod.socket.command('join_seat', {})
    let answered: unknown = null
    const pending = mod.socket.command(op, argsOf(target) as never)
    void pending.then((ack) => { answered = ack })
    await until(() => room.links.filter((link) => room.cmds(link).some((entry) => entry.op === op)).length === 2, 'sent again')
    await until(() => room.state().cmds.some((record) => record.pending != null), 'the moderation waits for mp-api')
    expect(mod.tickets).toEqual(['connect', 'roles'])
    const [first, second] = room.links
      .filter((link) => room.cmds(link).some((entry) => entry.op === op))
      .map((link) => room.cmds(link).find((entry) => entry.op === op)!.id)
    expect(second).not.toBe(first)
    // The ban waits for mp-api (there is none here): the forbidden answer never reached the caller.
    expect(answered).toBeNull()
    // Only once: a second forbidden is the answer.
    mod.socket.close()
    expect(await pending).toEqual({ ok: false, error: 'closed' })
    ana.socket.close()
  })

  it('stops for good on another engine, on a room that is gone, and after tickets the room keeps refusing', async () => {
    const room = lobby()
    const other = client(room, () => room.ticketOf('ana'), room.state().engineVersion + 1)
    await until(() => other.fatal.length > 0, 'engine refused')
    expect(other.fatal).toEqual(['engine-version'])
    expect(await other.socket.command('join_seat', {})).toEqual({ ok: false, error: 'closed' })

    const forged = client(room, () => room.ticketOf('ana', {}, OTHER_SECRET))
    for (let turn = 0; turn <= MP_ROOM_TICKET_FAILURES_MAX + 1 && forged.fatal.length === 0; turn += 1) {
      await until(() => forged.fatal.length > 0 || forged.statuses.at(-1) === 'reconnecting', 'refused')
      await advance(1_000)
    }
    await until(() => forged.fatal.length > 0, 'ticket refused for good')
    expect(forged.fatal).toEqual(['ticket-invalid'])
    expect(forged.tickets).toHaveLength(MP_ROOM_TICKET_FAILURES_MAX + 1)

    // A build the room no longer takes, and a socket the room forbids: no reconnect either.
    for (const [code, error] of [[MP_CLOSE_CODES.clientBuildStale, 'client-build-stale'], [MP_CLOSE_CODES.forbidden, 'forbidden']] as const) {
      const seen = client(room, () => room.ticketOf('bia'))
      await until(() => seen.socket.view() != null, 'welcome')
      const links = room.links.length
      room.links.at(-1)!.server.close(code, 'test')
      await until(() => seen.fatal.length > 0, `${code} refused`)
      expect(seen.fatal).toEqual([error])
      await advance(60_000)
      expect(room.links).toHaveLength(links)
    }

    const gone = new TestRoom()
    gone.runtime = new RoomRuntime(openStorage(), gone.room.h.deps, () => {})
    // No room in this object (a code nobody created): the room closes before it reads the ticket.
    const lost = client(gone, async () => ({ ticket: 'test-ticket_0123.sig-ABC_xyz', expiresAt: new Date(Date.now() + 3_600_000).toISOString() }), 8)
    await until(() => lost.fatal.length > 0, 'room gone')
    expect(lost.fatal).toEqual(['room-not-found'])
    expect(MP_CLOSE_CODES.roomGone).toBe(4410)
  })

  it('stops when the ticket source says no for good, and retries when it failed', async () => {
    const room = lobby()
    let calls = 0
    const ana = client(room, async () => {
      calls += 1
      if (calls === 1) throw new Error('db-unavailable')
      throw new MpRoomFatalError('join-limit-active')
    })
    await until(() => ana.statuses.includes('reconnecting'), 'retry')
    await advance(1_000)
    await until(() => ana.fatal.length > 0, 'fatal')
    expect(ana.fatal).toEqual(['join-limit-active'])
    expect(room.links).toHaveLength(0)
  })

  it('answers cmd-timeout to a command the room never answers, and closed after close()', async () => {
    const room = lobby()
    room.refuseOpen = true
    const ana = client(room, () => room.ticketOf('ana'))
    const pending = ana.socket.command('join_seat', {})
    await advance(MP_ROOM_CMD_TIMEOUT_MS)
    expect(await pending).toEqual({ ok: false, error: 'cmd-timeout' })
    const late = ana.socket.command('join_seat', {})
    ana.socket.close()
    expect(await late).toEqual({ ok: false, error: 'closed' })
    const links = room.links.length
    await advance(60_000)
    expect(room.links).toHaveLength(links)
    expect(ana.statuses.at(-1)).toBe('closed')
  })
})
