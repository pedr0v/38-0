// The screens' way into a Durable Object room (src/mpRoomTransport.ts): the legacy function's room
// requests answered by the room's socket, the room's connection over the same socket, and the
// legacy codes the screen reads. The real room (the hub, its runtime and the reducer, through
// tests/mpRoomWire.ts) where the room decides; a scripted socket where only the mapping matters.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { roomSeatOfUser } from '../supabase/functions/_shared/mpCore/room.ts'
import type { MpOp } from '../supabase/functions/_shared/mpCore/protocol.ts'
import { multiplayerPlayerOnline, type MultiplayerSnapshot } from '../src/multiplayer'
import type { RoomConnectionHandlers } from '../src/multiplayerClient'
import { MP_ROOM_SESSION_TOKEN } from '../src/mpRoomRoute'
import { openMpRoomSocket, type MpRoomAck, type MpRoomSocket, type MpRoomSocketHandlers } from '../src/mpRoomSocket'
import { foldMpRoomEvent, mpRoomViewFrom, type MpRoomView } from '../src/mpRoomView'
import { mpRoomPlayerConnected, mpRoomPresenceSnapshot } from '../src/mpRoomPresence'
import {
  MP_ROOM_GIFT_SYNC_DELAYS_MS,
  MP_ROOM_PRESENCE_CHECK_MS,
  MP_ROOM_PRESENCE_IDLE_REPEAT_MS,
  MP_ROOM_TRANSPORT_IDLE_CLOSE_MS,
  connectMpRoom,
  mpRoomAckError,
  mpRoomFatalCode,
  mpRoomGiftSync,
  mpRoomRequest,
  mpRoomTransportSocketsForTests,
  setMpRoomTransportDepsForTests,
  type MpRoomAccount,
} from '../src/mpRoomTransport'
import { T0, U, type Who } from './mpRoomHarness'
import { Link, TestRoom, advance, until } from './mpRoomWire'

const CODE = 'ABC2345'

function whoOf(userId: string): Who {
  const entry = Object.entries(U).find(([, id]) => id === userId)
  if (!entry) throw new Error(`no account ${userId}`)
  return entry[0] as Who
}

function account(who: Who): MpRoomAccount {
  return { userId: U[who], accessToken: `token-of-${who}` }
}

// A lobby with the creator seated (it came through the create route: no socket of its own).
function lobby(): TestRoom {
  return new TestRoom((room) => {
    room.connect('creator')
    room.cmd('creator', 'chat_send', { clientMessageId: 'msg-lobby-01', body: 'bem-vindos' })
    room.disconnect('creator')
  })
}

interface Wired {
  current: MpRoomAccount | null
  tickets: { who: Who; formationId: string | undefined }[]
}

// The transport over the real room: tickets signed as mp-api signs them, for the account signed in.
function wire(room: TestRoom, first: Who | null): Wired {
  const wired: Wired = { current: first ? account(first) : null, tickets: [] }
  setMpRoomTransportDepsForTests({
    session: async () => wired.current,
    ticket: (_code, acc, formationId) => {
      const who = whoOf(acc.userId)
      wired.tickets.push({ who, formationId })
      return room.ticketOf(who, formationId ? { formationId } : {})
    },
    open: (_code, options, handlers) => openMpRoomSocket({
      url: `wss://mp.test/v1/rooms/${CODE}/ws`,
      hello: { clientBuildId: 'build-test', engineVersion: room.state().engineVersion, engineFingerprint: '0'.repeat(64) },
      WebSocket: class extends Link {
        constructor() {
          super(room)
        }
      },
      random: () => 0.5,
      ...options,
    }, handlers),
  })
  return wired
}

// Waits for a promise by the real clock (WebCrypto answers off the fake one).
async function settled<T>(promise: Promise<T>, what: string): Promise<T> {
  let done = false
  let value: T | undefined
  let failure: unknown = null
  promise.then((result) => { done = true; value = result }, (error: unknown) => { done = true; failure = error ?? new Error('rejected') })
  await until(() => done, what)
  if (failure) throw failure
  return value as T
}

interface Heard {
  snapshots: MultiplayerSnapshot[]
  chat: { lines: unknown[]; incoming: boolean }[]
  // onChatHistory (`history`) and onChat (`chat`, or `new` with incoming), in the order they came.
  chatCalls: string[]
  errors: { error: string; requestClass: string }[]
  realtime: boolean[]
}

function listener(): { heard: Heard; handlers: RoomConnectionHandlers } {
  const heard: Heard = { snapshots: [], chat: [], chatCalls: [], errors: [], realtime: [] }
  const bodies = (lines: { body: string }[]) => lines.map((line) => line.body).join('|')
  return {
    heard,
    handlers: {
      onSnapshot: (snapshot) => heard.snapshots.push(snapshot),
      onChat: (lines, incoming) => {
        heard.chat.push({ lines, incoming })
        heard.chatCalls.push(`${incoming ? 'new' : 'chat'}: ${bodies(lines)}`)
      },
      onChatHistory: (lines) => heard.chatCalls.push(`history: ${bodies(lines)}`),
      onError: (error, requestClass) => { heard.errors.push({ error: error.message, requestClass }) },
      onRealtimeStatus: (connected) => heard.realtime.push(connected),
    },
  }
}

// A socket that answers what the test says: the view it shows and the ack of each op.
function scripted(view: MpRoomView, acks: Partial<Record<MpOp, MpRoomAck | ((args: unknown) => MpRoomAck)>> = {}) {
  const calls: { op: MpOp; args: unknown }[] = []
  const opened: string[] = []
  let current = view
  let handlers: MpRoomSocketHandlers = {}
  const socket: MpRoomSocket = {
    command: async (op, args) => {
      calls.push({ op, args })
      const ack = acks[op]
      return typeof ack === 'function' ? ack(args) : ack ?? { ok: true }
    },
    view: () => current,
    setOwnXi: vi.fn(),
    recover: vi.fn(),
    close: vi.fn(),
  }
  return {
    calls,
    opened,
    socket,
    emit(next: MpRoomView) {
      current = next
      handlers.onView?.(next, 'event')
    },
    fatal(error: string) {
      handlers.onFatal?.(error)
    },
    install(acc: MpRoomAccount | null = account('ana')) {
      setMpRoomTransportDepsForTests({
        session: async () => acc,
        open: (code, _options, next) => {
          opened.push(code)
          handlers = next
          queueMicrotask(() => {
            next.onStatus?.('open')
            next.onView?.(current, 'welcome')
          })
          return socket
        },
      })
    },
  }
}

function viewOf(status: string, currentRound: number, players: { id: string; draft_status: string; is_cpu?: boolean }[], playerId: string | null = 'seat-ana'): MpRoomView {
  return {
    seq: 1,
    playerId,
    snapshot: {
      room: { id: 'room-do', code: CODE, status, current_round: currentRound, live_state: null } as unknown as MultiplayerSnapshot['room'],
      players: players as unknown as MultiplayerSnapshot['players'],
    },
    chat: [],
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(T0 + 1000)
})

afterEach(() => {
  setMpRoomTransportDepsForTests(null)
  vi.useRealTimers()
})

describe('room requests on the room socket (src/mpRoomTransport.ts) against the room hub', () => {
  it('join_room takes the seat with the ticket of the account and answers the legacy shape; the connection keeps the same socket', async () => {
    const room = lobby()
    const wired = wire(room, 'ana')
    const joined = await settled(mpRoomRequest('join_room', { code: CODE.toLowerCase(), formationId: '4-4-2' }), 'join')
    const seat = roomSeatOfUser(room.state(), U.ana)!
    expect(joined.ok).toBe(true)
    // The seat is the account's: the session carries a marker, no secret of the seat.
    expect(joined.session).toEqual({ roomCode: CODE, playerId: seat.id, playerToken: MP_ROOM_SESSION_TOKEN })
    expect(joined.snapshot?.players.map((player) => player.id)).toContain(seat.id)
    expect(seat.formationId).toBe('4-4-2')
    expect(wired.tickets).toEqual([{ who: 'ana', formationId: '4-4-2' }])

    const { heard, handlers } = listener()
    const connection = await settled(connectMpRoom({ roomId: 'room-do', code: CODE, session: joined.session }, handlers), 'connect')
    // One socket for the request and the connection; the connection shows the room at once.
    expect(room.links).toHaveLength(1)
    expect(heard.snapshots.at(-1)?.players.some((player) => player.id === seat.id)).toBe(true)
    expect(heard.chat[0]).toMatchObject({ incoming: false, lines: [expect.objectContaining({ body: 'bem-vindos' })] })
    expect(heard.realtime.at(-1)).toBe(true)

    // Another player arrives and talks: the room reaches the connection by its events.
    wired.current = account('bia')
    const bia = await settled(mpRoomRequest('join_room', { code: CODE }), 'join of bia')
    expect(bia.ok).toBe(true)
    await until(() => (heard.snapshots.at(-1)?.players.filter((player) => !player.is_cpu && player.draft_status !== 'left').length ?? 0) === 3, 'bia at ana')
    const sent = await settled(mpRoomRequest('send_chat', { code: CODE, clientMessageId: 'chat-0001-bia', body: 'oi' }), 'chat')
    expect(sent.ok).toBe(true)
    expect(sent.messages?.[0]).toMatchObject({ body: 'oi' })
    await until(() => heard.chat.some((entry) => entry.incoming), 'chat at ana')
    expect(room.links).toHaveLength(2)

    connection.dispose()
    await advance(MP_ROOM_TRANSPORT_IDLE_CLOSE_MS + 1)
    expect(mpRoomTransportSocketsForTests()).toEqual([])
    expect(room.live()).toHaveLength(0)
  })

  it('tells the connection which lines the room still has before it hands them over: on the way in and when the room takes lines back, never with a new line', async () => {
    const room = lobby()
    const wired = wire(room, 'ana')
    const joined = await settled(mpRoomRequest('join_room', { code: CODE }), 'join')
    const { heard, handlers } = listener()
    // The socket already shows the room (the join opened it): the connection gets its chat at once.
    const connection = await settled(connectMpRoom({ roomId: 'room-do', code: CODE, session: joined.session }, handlers), 'connect')
    expect(heard.chatCalls).toEqual(['history: bem-vindos', 'chat: bem-vindos'])

    wired.current = account('bia')
    expect((await settled(mpRoomRequest('join_room', { code: CODE }), 'join of bia')).ok).toBe(true)
    expect((await settled(mpRoomRequest('send_chat', { code: CODE, clientMessageId: 'chat-0002-bia', body: 'da bia' }), 'chat')).ok).toBe(true)
    await until(() => heard.chatCalls.length === 3, 'the line at ana')
    // A new line says nothing about the others.
    expect(heard.chatCalls[2]).toBe('new: da bia')

    // The room forgets Bia: the lines it still has, then the same lines as chat that is not new.
    expect(room.hub.accountDeleted(U.bia)).toBe(true)
    await until(() => heard.chatCalls.length >= 5, 'the deletion at ana')
    expect(heard.chatCalls.slice(3)).toEqual(['history: bem-vindos', 'chat: bem-vindos'])
    expect(heard.chat.filter((entry) => entry.incoming)).toHaveLength(1)
    wired.current = account('ana')
    connection.dispose()
  })

  it('a visitor watches without a ticket; a command needs an account', async () => {
    const room = lobby()
    const wired = wire(room, null)
    const watched = await settled(mpRoomRequest('get_room', { code: CODE }), 'get_room')
    expect(watched.ok).toBe(true)
    expect(watched.snapshot?.room.code).toBe(CODE)
    expect(wired.tickets).toEqual([])
    expect(await settled(mpRoomRequest('join_room', { code: CODE }), 'join')).toEqual({ ok: false, error: 'not-authenticated' })
  })

  it('the host starts the draft; a seat that is not the host is refused host-only', async () => {
    const room = lobby()
    const wired = wire(room, 'ana')
    await settled(mpRoomRequest('join_room', { code: CODE }), 'join of ana')
    expect(await settled(mpRoomRequest('start_draft', { code: CODE }), 'start by ana')).toEqual({ ok: false, error: 'host-only' })
    wired.current = account('creator')
    await settled(mpRoomRequest('join_room', { code: CODE }), 'join of creator')
    const started = await settled(mpRoomRequest('start_draft', { code: CODE }), 'start by creator')
    expect(started.ok).toBe(true)
    expect(started.snapshot?.room.status).toBe('drafting')
  })

  it('a ticket asked after the account changed stops the socket, and the connection hears it', async () => {
    const room = lobby()
    const wired = wire(room, 'ana')
    const joined = await settled(mpRoomRequest('join_room', { code: CODE }), 'join')
    const { heard, handlers } = listener()
    await settled(connectMpRoom({ roomId: 'room-do', code: CODE, session: joined.session }, handlers), 'connect')
    wired.current = account('bia')
    room.links[0].cut()
    await advance(2_000)
    await until(() => heard.errors.length > 0, 'fatal at the connection')
    expect(heard.errors).toEqual([{ error: 'account-changed', requestClass: 'heartbeat' }])
    // No ticket of the new account for the old account's socket.
    expect(wired.tickets.map((entry) => entry.who)).toEqual(['ana'])
    expect(room.links).toHaveLength(1)
  })
})

describe('the legacy actions as commands (scripted socket)', () => {
  it('start_live_round is `ready` of the next round and mark_live_ready `ready` of the current one', async () => {
    const socket = scripted(viewOf('ready', 2, [{ id: 'seat-ana', draft_status: 'confirmed' }]))
    socket.install()
    expect((await mpRoomRequest('start_live_round', { code: CODE, speed: 'fast' })).ok).toBe(true)
    expect((await mpRoomRequest('mark_live_ready', { code: CODE })).ok).toBe(true)
    expect(socket.calls).toEqual([{ op: 'ready', args: { round: 3 } }, { op: 'ready', args: { round: 2 } }])
  })

  it('draft_progress sends the whole trace from 0; confirm_draft sends trace and XI and the view takes the XI it sent', async () => {
    const socket = scripted(viewOf('drafting', 0, [{ id: 'seat-ana', draft_status: 'drafting' }]))
    socket.install()
    const ops = [['r'], ['p', 1, 2], ['s', 0, 3]] as const
    expect((await mpRoomRequest('draft_progress', { code: CODE, draftOps: ops.map((op) => [...op]) as never })).ok).toBe(true)
    const xi = Array.from({ length: 11 }, (_, index) => ({ pos: 'MEI', name: `P${index}`, overall: 70 }))
    expect((await mpRoomRequest('confirm_draft', { code: CODE, draftOps: ops.map((op) => [...op]) as never, xi, average: 70 })).ok).toBe(true)
    expect(socket.calls[0]).toEqual({ op: 'draft_ops', args: { fromIndex: 0, ops: [['r'], ['p', 1, 2], ['s', 0, 3]] } })
    expect(socket.calls[1]).toEqual({ op: 'confirm_draft', args: { ops: [['r'], ['p', 1, 2], ['s', 0, 3]], xi } })
    expect(socket.socket.setOwnXi).toHaveBeenCalledWith(xi, 70)
  })

  it('a refused confirm keeps the XI out of the view and answers the legacy code with its reason', async () => {
    const socket = scripted(viewOf('drafting', 0, [{ id: 'seat-ana', draft_status: 'drafting' }]), {
      confirm_draft: { ok: false, error: 'invalid-confirm-xi', result: { reason: 'reroll-budget' } },
    })
    socket.install()
    const xi = Array.from({ length: 11 }, (_, index) => ({ pos: 'MEI', name: `P${index}`, overall: 70 }))
    expect(await mpRoomRequest('confirm_draft', { code: CODE, draftOps: [], xi, average: 70 })).toEqual({ ok: false, error: 'invalid-confirm-xi:reroll-budget' })
    expect(socket.socket.setOwnXi).not.toHaveBeenCalled()
  })

  it('moderation, report, speed and presence take the arguments of the protocol', async () => {
    const socket = scripted(viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'joined' }]))
    socket.install()
    const target = '33333333-3333-4333-8333-333333333333'
    await mpRoomRequest('admin_chat_ban', { code: CODE, target_player_id: target, ban_hours: 24, reason: 'spam' })
    await mpRoomRequest('admin_chat_ban', { code: CODE, target_player_id: target, ban_permanent: true })
    await mpRoomRequest('admin_chat_ban', { code: CODE, target_player_id: target, unban: true })
    await mpRoomRequest('report_chat_message', { code: CODE, message_id: target, reason: 'hate', reason_detail: null })
    await mpRoomRequest('set_speed', { code: CODE, speed: 'fast' })
    await mpRoomRequest('heartbeat', { code: CODE, idle: true })
    expect(socket.calls).toEqual([
      { op: 'chat_moderate', args: { targetPlayerId: target, reason: 'spam', banHours: 24 } },
      { op: 'chat_moderate', args: { targetPlayerId: target, permanent: true } },
      { op: 'chat_moderate', args: { targetPlayerId: target, unban: true } },
      { op: 'chat_report', args: { messageId: target, reason: 'hate' } },
      { op: 'set_speed', args: { speed: 'fast' } },
      { op: 'presence', args: { idle: true } },
    ])
    expect(await mpRoomRequest('admin_chat_ban', { code: CODE, target_player_id: target })).toEqual({ ok: false, error: 'bad-request' })
  })

  it('admin_reset_name is name_reset of the seat with the kind asked (none: the name), answered with the view', async () => {
    const renamed = viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'joined' }])
    const socket = scripted(viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'joined' }]), {
      name_reset: (args) => (args as { kind: string }).kind === 'club_name'
        ? { ok: false, error: 'name-reset-rate-limited' }
        : { ok: true, result: { kind: 'display_name', displayName: 'Jogador0123456789ABCDEF' } },
    })
    socket.install()
    const target = '33333333-3333-4333-8333-333333333333'
    expect(await mpRoomRequest('admin_reset_name', { code: CODE, target_player_id: target })).toEqual({ ok: true, snapshot: renamed.snapshot })
    expect(await mpRoomRequest('admin_reset_name', { code: CODE, target_player_id: target, name_kind: 'display_name' })).toMatchObject({ ok: true })
    // The moderator's ceiling: the code of the legacy path, which the sheet reads (`rate-limited`).
    expect(await mpRoomRequest('admin_reset_name', { code: CODE, target_player_id: target, name_kind: 'club_name' })).toEqual({ ok: false, error: 'rate-limited' })
    expect(await mpRoomRequest('admin_reset_name', { code: CODE, target_player_id: target, name_kind: 'club' })).toEqual({ ok: false, error: 'invalid-reset-name' })
    expect(socket.calls).toEqual([
      { op: 'name_reset', args: { targetPlayerId: target, kind: 'display_name' } },
      { op: 'name_reset', args: { targetPlayerId: target, kind: 'display_name' } },
      { op: 'name_reset', args: { targetPlayerId: target, kind: 'club_name' } },
    ])
  })

  it('a paid gift checkout asks the room for its gifts now, after 12 s and after 30 s; never without an account or a seat', async () => {
    const socket = scripted(viewOf('live', 1, [{ id: 'seat-ana', draft_status: 'confirmed' }]))
    socket.install()
    expect(MP_ROOM_GIFT_SYNC_DELAYS_MS).toEqual([0, 12_000, 30_000])
    const done = mpRoomGiftSync(CODE.toLowerCase())
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.calls).toEqual([{ op: 'gift_sync', args: {} }])
    await vi.advanceTimersByTimeAsync(11_999)
    expect(socket.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(socket.calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(18_000)
    await settled(done, 'gift sync')
    expect(socket.calls).toEqual([{ op: 'gift_sync', args: {} }, { op: 'gift_sync', args: {} }, { op: 'gift_sync', args: {} }])
    expect(socket.opened).toEqual([CODE])

    // A seat the room does not know any more: asked once.
    const left = scripted(viewOf('live', 1, [{ id: 'seat-ana', draft_status: 'left' }]), { gift_sync: { ok: false, error: 'player-left' } })
    setMpRoomTransportDepsForTests(null)
    left.install()
    const once = mpRoomGiftSync('XYZ2345')
    await vi.advanceTimersByTimeAsync(31_000)
    await settled(once, 'gift sync of a seat that left')
    expect(left.calls).toEqual([{ op: 'gift_sync', args: {} }])

    // Signed out, or no code: nothing is opened or sent.
    const visitor = scripted(viewOf('live', 1, []))
    setMpRoomTransportDepsForTests(null)
    visitor.install(null)
    await settled(mpRoomGiftSync(CODE), 'gift sync without an account')
    await settled(mpRoomGiftSync(''), 'gift sync without a code')
    expect(visitor.opened).toEqual([])
    expect(visitor.calls).toEqual([])
  })

  it('what a room of this phase has no command for is unsupported, with nothing sent', async () => {
    const socket = scripted(viewOf('lobby', 0, []))
    socket.install()
    for (const action of ['live_draft_state', 'live_draft_act'] as const) {
      expect(await mpRoomRequest(action, { code: CODE })).toEqual({ ok: false, error: 'unsupported-op' })
    }
    expect(await mpRoomRequest('list_public', { code: CODE })).toEqual({ ok: false, error: 'unsupported-op' })
    expect(socket.calls).toEqual([])
    expect(socket.opened).toEqual([])
  })

  it('keeps the legacy codes the screen reads', () => {
    expect(mpRoomAckError({ ok: false, error: 'chat-banned', result: { bannedUntil: '2026-12-01T00:00:00.000Z' } })).toBe('chat_banned:2026-12-01T00:00:00.000Z')
    expect(mpRoomAckError({ ok: false, error: 'chat-banned', result: { bannedUntil: null } })).toBe('chat_banned')
    expect(mpRoomAckError({ ok: false, error: 'chat-rate-limited' })).toBe('chat_rate_limited')
    expect(mpRoomAckError({ ok: false, error: 'invalid-confirm-xi' })).toBe('invalid-confirm-xi')
    expect(mpRoomAckError({ ok: false, error: 'rate-limited' })).toBe('rate-limit')
    expect(mpRoomAckError({ ok: false, error: 'name-reset-rate-limited' })).toBe('rate-limited')
    expect(mpRoomAckError({ ok: false, error: 'unauthorized' })).toBe('not-authenticated')
    // A socket that could not answer: a failure that may pass (the screen's transientFunctionError).
    expect(mpRoomAckError({ ok: false, error: 'closed' })).toBe('room-connection-unavailable')
    expect(mpRoomAckError({ ok: false, error: 'cmd-timeout' })).toBe('cmd-timeout')
    expect(mpRoomAckError({ ok: false, error: 'room-full' })).toBe('room-full')
    expect(mpRoomFatalCode('room-not-found')).toBe('room-not-found')
    expect(mpRoomFatalCode('room-runtime-off')).toBe('room-not-found')
    expect(mpRoomFatalCode('engine-version')).toBe('room-engine-version-mismatch')
    expect(mpRoomFatalCode('client-build-stale')).toBe('client-build-stale')
    expect(mpRoomFatalCode('join-limit-active')).toBe('join-limit-active')
  })
})

describe('the room connection over the socket (scripted)', () => {
  const seated = { roomCode: CODE, playerId: 'seat-ana', playerToken: MP_ROOM_SESSION_TOKEN }

  it('a seat that went (swept from the lobby) is reported once as player-left, as the legacy heartbeat did', async () => {
    const socket = scripted(viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'joined' }]))
    socket.install()
    const { heard, handlers } = listener()
    await connectMpRoom({ roomId: 'room-do', code: CODE, session: seated }, handlers)
    await vi.advanceTimersByTimeAsync(0)
    socket.emit(viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'left' }]))
    socket.emit(viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'left' }, { id: 'seat-bia', draft_status: 'joined' }]))
    expect(heard.errors).toEqual([{ error: 'player-left', requestClass: 'heartbeat' }])
  })

  it('a leave of the player is no seat lost: the socket goes and nothing asks the seat back', async () => {
    const socket: ReturnType<typeof scripted> = scripted(viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'joined' }]), {
      // The room's events come before its ack.
      leave: () => {
        socket.emit(viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'left' }]))
        return { ok: true }
      },
    })
    socket.install()
    const { heard, handlers } = listener()
    await connectMpRoom({ roomId: 'room-do', code: CODE, session: seated }, handlers)
    await vi.advanceTimersByTimeAsync(0)
    expect(await mpRoomRequest('leave_room', { code: CODE })).toEqual({ ok: true })
    expect(heard.errors).toEqual([])
    expect(socket.socket.close).toHaveBeenCalledTimes(1)
    expect(mpRoomTransportSocketsForTests()).toEqual([])
  })

  it('a room that is gone stops the connection with the legacy room-not-found', async () => {
    const socket = scripted(viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'joined' }]))
    socket.install()
    const { heard, handlers } = listener()
    await connectMpRoom({ roomId: 'room-do', code: CODE, session: seated }, handlers)
    await vi.advanceTimersByTimeAsync(0)
    socket.fatal('room-not-found')
    expect(heard.errors).toEqual([{ error: 'room-not-found', requestClass: 'heartbeat' }])
    // A watcher's connection: the same code, as a read.
    const watcher = scripted(viewOf('lobby', 0, []))
    watcher.install(null)
    const other = listener()
    await connectMpRoom({ roomId: 'room-do', code: CODE }, other.handlers)
    await vi.advanceTimersByTimeAsync(0)
    watcher.fatal('room-runtime-off')
    expect(other.heard.errors).toEqual([{ error: 'room-not-found', requestClass: 'get_room' }])
  })

  it('says the player is idle with the presence command when it changes, again after a minute, and back', async () => {
    const socket = scripted(viewOf('lobby', 0, [{ id: 'seat-ana', draft_status: 'joined' }]))
    socket.install()
    let idle = false
    const { handlers } = listener()
    const connection = await connectMpRoom({ roomId: 'room-do', code: CODE, session: seated, getIdleState: () => ({ idle, idleForMs: idle ? 1 : 0 }) }, handlers)
    await vi.advanceTimersByTimeAsync(MP_ROOM_PRESENCE_CHECK_MS * 3)
    expect(socket.calls).toEqual([])
    idle = true
    await vi.advanceTimersByTimeAsync(MP_ROOM_PRESENCE_CHECK_MS)
    await vi.advanceTimersByTimeAsync(MP_ROOM_PRESENCE_IDLE_REPEAT_MS - MP_ROOM_PRESENCE_CHECK_MS)
    expect(socket.calls).toEqual([{ op: 'presence', args: { idle: true } }])
    await vi.advanceTimersByTimeAsync(MP_ROOM_PRESENCE_CHECK_MS)
    expect(socket.calls).toHaveLength(2)
    idle = false
    await vi.advanceTimersByTimeAsync(MP_ROOM_PRESENCE_CHECK_MS)
    expect(socket.calls.at(-1)).toEqual({ op: 'presence', args: { idle: false } })
    connection.dispose()
    const count = socket.calls.length
    await vi.advanceTimersByTimeAsync(MP_ROOM_PRESENCE_IDLE_REPEAT_MS * 2)
    expect(socket.calls).toHaveLength(count)
  })

  it('delivers DO socket presence and real timestamps through welcome and presence events', async () => {
    const now = Date.now()
    const old = new Date(now - 10 * 60_000).toISOString()
    const fresh = new Date(now - 30_000).toISOString()
    const welcome = mpRoomViewFrom({
      seq: 1,
      playerId: 'seat-ana',
      snapshot: {
        room: { id: 'room-do', code: CODE, status: 'lobby' },
        players: [
          { id: 'seat-ana', draft_status: 'joined', last_seen_at: old, presence_connected: true },
          { id: 'seat-bia', draft_status: 'joined', last_seen_at: fresh, presence_connected: false },
          { id: 'seat-caio', draft_status: 'joined', last_seen_at: fresh },
        ],
      },
    })
    const socket = scripted(welcome)
    socket.install()
    const { heard, handlers } = listener()
    const connection = await connectMpRoom({ roomId: 'room-do', code: CODE, session: seated }, handlers)
    await vi.advanceTimersByTimeAsync(0)

    const first = heard.snapshots[0]!
    expect(first.players.map(mpRoomPlayerConnected)).toEqual([true, false, false])
    const forNotices = mpRoomPresenceSnapshot(first, now)
    expect(first.players.map((player) => player.last_seen_at)).toEqual([old, fresh, fresh])
    expect(forNotices.players.map((player) => player.last_seen_at)).toEqual([new Date(now).toISOString(), fresh, fresh])
    expect(forNotices.players.map((player) => multiplayerPlayerOnline(player, now))).toEqual([true, true, true])

    const folded = foldMpRoomEvent(welcome, {
      seq: 2, event: 'presence', data: { playerId: 'seat-ana', connected: false, idle: true, lastSeenAt: fresh },
    })
    if (folded.kind !== 'applied') throw new Error('presence event did not fold')
    socket.emit(folded.view)
    const updated = heard.snapshots[1]!
    expect(updated.players[0]).toMatchObject({ presence_connected: false, presence_idle: true, last_seen_at: fresh })
    expect(mpRoomPlayerConnected(updated.players[0]!)).toBe(false)
    expect(multiplayerPlayerOnline(updated.players[0]!, now)).toBe(true)
    expect(first.players[0]?.last_seen_at).toBe(old)
    expect(mpRoomPlayerConnected(first.players[0]!)).toBe(true)
    connection.dispose()
  })

  it('a watcher sends no presence', async () => {
    const socket = scripted(viewOf('lobby', 0, []), {})
    socket.install()
    const { handlers } = listener()
    await connectMpRoom({ roomId: 'room-do', code: CODE, getIdleState: () => ({ idle: true, idleForMs: 1 }) }, handlers)
    await vi.advanceTimersByTimeAsync(MP_ROOM_PRESENCE_IDLE_REPEAT_MS * 2)
    expect(socket.calls).toEqual([])
  })
})
