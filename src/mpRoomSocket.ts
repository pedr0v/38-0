// The socket of a Durable Object room (Phase 3 client; protocol in
// supabase/functions/_shared/mpCore/protocol.ts, the room side in workers/mp-rooms/src/roomSockets.ts).
// One object per room the screen shows: it opens the socket, says `hello` with a ticket (or none,
// a spectator), keeps the room's view from the welcome and the events (src/mpRoomView.ts), sends
// commands and gives each its ack, and comes back by itself when the socket drops.
//
// Rules this module keeps:
//   - Every connect takes a new ticket (the room burns its nonce at the connect) and the ticket of
//     an open socket is replaced with `auth` before it expires.
//   - A command keeps its id until its ack: sent again after a reconnect with the same id, the room
//     answers the first ack again and runs nothing twice (the id is the idempotency key). A
//     command past its time is answered here with `cmd-timeout`; the room may still have run it.
//   - `rate-limited` (the socket's command bucket) ran nothing: the same command goes again later.
//   - A gap in the event sequence, or an event the view cannot place, asks the room for the whole
//     room again (`resync`); events that come before its answer are kept and folded after it.
//   - A socket that stops answering is closed and opened again: `ping` every MP_ROOM_PING_MS, which
//     the room answers with `pong` without waking up (setWebSocketAutoResponse).
//   - Close codes: 4409 (another build or engine), 4410 (no such room) and 4403 end the socket for
//     good; 4401 takes a new ticket; anything else comes back with a growing delay.
//   - A moderation command refused `forbidden` is sent once more after a reconnect with a new
//     ticket, under a new id: the room proves a moderator's roles for a while only, and a new
//     ticket proves them again (roomSockets.ts, "Revocation").
// Nothing here logs: a ticket, a frame or a name never leaves this module.
import type { MultiplayerChatMessage, MultiplayerPlayer } from './multiplayer'
import {
  MP_CLOSE_CODES,
  MP_PROTOCOL_VERSION,
  encodeClientMessage,
  parseServerMessage,
  type MpAckMessage,
  type MpCapabilities,
  type MpCmdArgs,
  type MpCmdMessage,
  type MpEventMessage,
  type MpOp,
  type MpUnknownEventMessage,
  type MpWelcomeMessage,
} from '../supabase/functions/_shared/mpCore/protocol.ts'
import {
  foldMpRoomEvent,
  mpRoomViewFrom,
  mpRoomViewWithOwnXi,
  mpRoomViewWithSeat,
  type MpRoomView,
  type MpRoomViewEvent,
  type MpRoomViewSource,
} from './mpRoomView'

// A command without its ack after this long is answered `cmd-timeout` here.
export const MP_ROOM_CMD_TIMEOUT_MS = 20_000
// The welcome must come this long after the socket opened (the room asks the hello in 5 s, then
// checks the ticket and may ask mp-api: ROOM_AUTH_ADMIT_TIMEOUT_MS).
export const MP_ROOM_WELCOME_TIMEOUT_MS = 15_000
// A `ping` this often while the socket is open, and a socket with nothing from the room for
// MP_ROOM_PONG_TIMEOUT_MS after it is dead.
export const MP_ROOM_PING_MS = 25_000
export const MP_ROOM_PONG_TIMEOUT_MS = 10_000
// Delays before a reconnect, by consecutive failures; each is drawn in [75%, 125%].
export const MP_ROOM_RECONNECT_DELAYS_MS: readonly number[] = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000]
// The least wait after a 4429 (a pool of the room was full, or the socket sent too fast).
export const MP_ROOM_RATE_LIMITED_DELAY_MS = 2_000
// A `rate-limited` command goes again after this long, at most this many times.
export const MP_ROOM_CMD_RETRY_MS = 1_000
export const MP_ROOM_CMD_RETRIES_MAX = 5
// A resync the room refused (a spectator asks at most every ROOM_SPECTATOR_RESYNC_MS, 10 s) is
// asked again after this long.
export const MP_ROOM_SPECTATOR_RESYNC_RETRY_MS = 10_000
// Consecutive 4401 closes before the ticket is taken as refused for good.
export const MP_ROOM_TICKET_FAILURES_MAX = 3
// A ticket is replaced this long before its `exp` (the room allows 60 s past it).
export const MP_ROOM_TICKET_REFRESH_LEAD_MS = 2 * 60_000
// Events kept while a resync is on its way. More than that and the resync is asked again.
export const MP_ROOM_RESYNC_BUFFER_MAX = 2_000
// The close code this client uses when it drops a socket itself (4000-4999 are the application's).
export const MP_ROOM_CLIENT_CLOSE = 4000

// The answer of the ticket route (`POST /v1/rooms/<code>/ticket`) or of the create route.
export interface MpRoomTicket {
  ticket: string
  expiresAt: string
}

// Why a ticket is asked: the first connect and every reconnect, the replacement of an open
// socket's ticket, or new proof of a moderator's roles.
export type MpRoomTicketReason = 'connect' | 'refresh' | 'roles'

// Thrown by a ticket source to stop for good (the room says no: join-limit-active,
// room-runtime-off...). Any other error is a failure the socket retries.
export class MpRoomFatalError extends Error {}

export interface MpWebSocketLike {
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code: number; reason: string }) => void) | null
  onerror: ((event: unknown) => void) | null
}
export type MpWebSocketCtor = new (url: string) => MpWebSocketLike

export interface MpRoomSocketOptions {
  // wss://<mp-api>/v1/rooms/<CODE>/ws
  url: string
  hello: { clientBuildId: string; engineVersion: number; engineFingerprint: string; capabilities?: MpCapabilities }
  // A ticket for this room, or null to watch without one (a spectator).
  ticket: (reason: MpRoomTicketReason) => Promise<MpRoomTicket | null>
  // The first connect may use the ticket the create route already answered.
  firstTicket?: MpRoomTicket | null
  WebSocket?: MpWebSocketCtor
  now?: () => number
  random?: () => number
  newId?: () => string
  cmdTimeoutMs?: number
}

export type MpRoomSocketStatus = 'connecting' | 'open' | 'reconnecting' | 'closed'

export interface MpRoomSocketHandlers {
  // A new view: the welcome, an event, a resync answer, or the client's own change (a seat taken,
  // the XI it confirmed).
  onView?: (view: MpRoomView, cause: 'welcome' | 'event' | 'resync' | 'local') => void
  // Chat lines. `incoming` false: every line the view holds, after a welcome/resync with chat
  // or when an event takes lines back or pushes them out of the buffer. `incoming` true: new lines.
  onChat?: (lines: MultiplayerChatMessage[], incoming: boolean) => void
  // Every event after it is folded (`finish` and `gift` have nothing in the snapshot).
  onEvent?: (event: MpEventMessage | MpUnknownEventMessage) => void
  onStatus?: (status: MpRoomSocketStatus) => void
  // The socket stopped for good: client-build-stale, engine-version, room-not-found, forbidden,
  // ticket-invalid, or what a ticket source threw.
  onFatal?: (error: string) => void
}

export interface MpRoomAck {
  ok: boolean
  error?: string
  result?: Record<string, unknown>
}

export interface MpRoomSocket {
  command<O extends MpOp>(op: O, args: MpCmdArgs[O]): Promise<MpRoomAck>
  view(): MpRoomView | null
  // The viewer's XI after its confirm was accepted (mpRoomViewWithOwnXi).
  setOwnXi(xi: MultiplayerPlayer['xi'], average: number | null): void
  // Back now: a page shown again, the network back. A socket that seems open is pinged.
  recover(): void
  close(): void
}

interface PendingCmd {
  id: string
  op: MpOp
  args: unknown
  frame: string
  sent: boolean
  retries: number
  rolesRetried: boolean
  timer: ReturnType<typeof setTimeout> | null
  resolve: (ack: MpRoomAck) => void
}

const FATAL_CLOSES: Readonly<Record<number, string>> = {
  [MP_CLOSE_CODES.clientBuildStale]: 'client-build-stale',
  [MP_CLOSE_CODES.roomGone]: 'room-not-found',
  [MP_CLOSE_CODES.forbidden]: 'forbidden',
}

function defaultId(): string {
  return crypto.randomUUID()
}

function isSnapshot(value: unknown): value is MpRoomViewSource['snapshot'] {
  if (value == null || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return row.room != null && typeof row.room === 'object' && Array.isArray(row.players)
}

function ackOf(message: MpAckMessage): MpRoomAck {
  return message.ok
    ? { ok: true, ...(message.result ? { result: message.result } : {}) }
    : { ok: false, error: message.error, ...(message.result ? { result: message.result } : {}) }
}

export function openMpRoomSocket(options: MpRoomSocketOptions, handlers: MpRoomSocketHandlers = {}): MpRoomSocket {
  const Socket = options.WebSocket ?? (globalThis.WebSocket as unknown as MpWebSocketCtor)
  const now = options.now ?? Date.now
  const random = options.random ?? Math.random
  const newId = options.newId ?? defaultId
  const cmdTimeoutMs = options.cmdTimeoutMs ?? MP_ROOM_CMD_TIMEOUT_MS

  let disposed = false
  let fatal = false
  let socket: MpWebSocketLike | null = null
  let generation = 0
  let welcomed = false
  let view: MpRoomView | null = null
  let attempts = 0
  let ticketFailures = 0
  let rateLimited = false
  let reconnectNow = false
  let ticket: MpRoomTicket | null = null
  let firstTicket = options.firstTicket ?? null
  let resyncId: string | null = null
  let resyncBuffer: MpRoomViewEvent[] = []
  let lastHeardAt = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let welcomeTimer: ReturnType<typeof setTimeout> | null = null
  let pingTimer: ReturnType<typeof setTimeout> | null = null
  let pongTimer: ReturnType<typeof setTimeout> | null = null
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  const pending = new Map<string, PendingCmd>()

  const clear = (timer: ReturnType<typeof setTimeout> | null) => {
    if (timer) clearTimeout(timer)
  }
  const clearSocketTimers = () => {
    clear(welcomeTimer)
    clear(pingTimer)
    clear(pongTimer)
    clear(refreshTimer)
    welcomeTimer = null
    pingTimer = null
    pongTimer = null
    refreshTimer = null
  }
  const status = (value: MpRoomSocketStatus) => {
    if (!disposed || value === 'closed') handlers.onStatus?.(value)
  }
  const publishView = (next: MpRoomView, cause: 'welcome' | 'event' | 'resync' | 'local') => {
    view = next
    handlers.onView?.(next, cause)
  }

  const send = (frame: string): boolean => {
    if (!socket || !welcomed) return false
    try {
      socket.send(frame)
      return true
    } catch {
      return false
    }
  }

  const settle = (entry: PendingCmd, ack: MpRoomAck) => {
    clear(entry.timer)
    pending.delete(entry.id)
    entry.resolve(ack)
  }

  const frameOf = (id: string, op: MpOp, args: unknown) => encodeClientMessage({ type: 'cmd', id, op, args } as MpCmdMessage)

  const flushPending = () => {
    for (const entry of pending.values()) {
      if (!entry.sent) entry.sent = send(entry.frame)
    }
  }

  const fail = (error: string) => {
    if (disposed || fatal) return
    fatal = true
    handlers.onFatal?.(error)
    shutDown('closed')
  }

  const shutDown = (final: MpRoomSocketStatus) => {
    clear(reconnectTimer)
    reconnectTimer = null
    clearSocketTimers()
    const current = socket
    socket = null
    welcomed = false
    generation += 1
    if (current) {
      try {
        current.close(1000, 'bye')
      } catch {
        // Already closed.
      }
    }
    for (const entry of [...pending.values()]) settle(entry, { ok: false, error: 'closed' })
    status(final)
  }

  const reconnectDelay = () => {
    const base = MP_ROOM_RECONNECT_DELAYS_MS[Math.min(attempts, MP_ROOM_RECONNECT_DELAYS_MS.length - 1)]
    const drawn = Math.round(base * (0.75 + random() * 0.5))
    return rateLimited ? Math.max(drawn, MP_ROOM_RATE_LIMITED_DELAY_MS) : drawn
  }

  const scheduleReconnect = () => {
    if (disposed || fatal || reconnectTimer) return
    const delay = reconnectNow ? 0 : reconnectDelay()
    reconnectNow = false
    attempts += 1
    status('reconnecting')
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void connect()
    }, delay)
  }

  // The socket of `gen` is gone (closed, or dropped by this client).
  const lost = (gen: number, code: number, reason: string) => {
    if (gen !== generation) return
    clearSocketTimers()
    socket = null
    welcomed = false
    resyncId = null
    resyncBuffer = []
    generation += 1
    for (const entry of pending.values()) entry.sent = false
    if (disposed || fatal) return
    if (code === MP_CLOSE_CODES.clientBuildStale && reason === 'engine-version') return fail('engine-version')
    const fatalError = FATAL_CLOSES[code]
    if (fatalError) return fail(fatalError)
    if (code === MP_CLOSE_CODES.ticketInvalid) {
      ticketFailures += 1
      if (ticketFailures > MP_ROOM_TICKET_FAILURES_MAX) return fail('ticket-invalid')
      reconnectNow = true
    }
    rateLimited = code === MP_CLOSE_CODES.rateLimited
    scheduleReconnect()
  }

  const drop = (gen: number, reason: string) => {
    const current = socket
    if (gen !== generation || !current) return
    try {
      current.close(MP_ROOM_CLIENT_CLOSE, reason)
    } catch {
      // Already closed.
    }
    lost(gen, MP_ROOM_CLIENT_CLOSE, reason)
  }

  const schedulePing = (gen: number) => {
    clear(pingTimer)
    pingTimer = setTimeout(() => ping(gen), MP_ROOM_PING_MS)
  }

  const ping = (gen: number) => {
    if (gen !== generation || !socket) return
    const askedAt = now()
    try {
      socket.send('ping')
    } catch {
      return drop(gen, 'send-failed')
    }
    clear(pongTimer)
    pongTimer = setTimeout(() => {
      pongTimer = null
      if (gen === generation && lastHeardAt < askedAt) drop(gen, 'no-pong')
    }, MP_ROOM_PONG_TIMEOUT_MS)
    schedulePing(gen)
  }

  const scheduleTicketRefresh = (gen: number) => {
    clear(refreshTimer)
    refreshTimer = null
    const expiresAt = ticket ? Date.parse(ticket.expiresAt) : NaN
    if (!Number.isFinite(expiresAt)) return
    const delay = Math.max(5_000, expiresAt - MP_ROOM_TICKET_REFRESH_LEAD_MS - now())
    refreshTimer = setTimeout(() => { void refreshTicket(gen) }, delay)
  }

  const refreshTicket = async (gen: number) => {
    refreshTimer = null
    let next: MpRoomTicket | null
    try {
      next = await options.ticket('refresh')
    } catch (error) {
      if (error instanceof MpRoomFatalError) return fail(error.message)
      // The room closes the socket 60 s after `exp` (4401) and the reconnect asks again.
      if (gen === generation) refreshTimer = setTimeout(() => { void refreshTicket(gen) }, 30_000)
      return
    }
    if (gen !== generation || !socket || !welcomed || !next) return
    ticket = next
    try {
      socket.send(encodeClientMessage({ type: 'auth', ticket: next.ticket }))
    } catch {
      return drop(gen, 'send-failed')
    }
    scheduleTicketRefresh(gen)
  }

  const askResync = () => {
    if (resyncId || !welcomed) return
    const id = newId()
    if (!send(frameOf(id, 'resync', {}))) return
    resyncId = id
    resyncBuffer = []
  }

  const applyEvent = (event: MpRoomViewEvent, message: MpEventMessage | MpUnknownEventMessage | null): boolean => {
    if (!view) return false
    const fold = foldMpRoomEvent(view, event)
    if (fold.kind === 'gap') return false
    if (fold.kind === 'applied') {
      // The buffer may lose old lines on an append, with no explicit removal in the event.
      const chatLostLines = fold.view.chat.length < view.chat.length + fold.chat.length
      publishView(fold.view, 'event')
      if (fold.chat.length > 0) handlers.onChat?.(fold.chat, true)
      if (chatLostLines) handlers.onChat?.(fold.view.chat, false)
      if (message) handlers.onEvent?.(message)
    }
    return true
  }

  const onWelcome = (gen: number, message: MpWelcomeMessage) => {
    if (welcomed) return
    clear(welcomeTimer)
    welcomeTimer = null
    welcomed = true
    attempts = 0
    ticketFailures = 0
    rateLimited = false
    const next = mpRoomViewFrom({ seq: message.seq, playerId: message.role === 'seat' ? message.playerId : null, snapshot: message.snapshot, chat: message.chat ?? [] })
    status('open')
    publishView(next, 'welcome')
    // A room of before the chat in the welcome: the history comes with a resync, and until then
    // nothing says which lines the room still has.
    if (message.chat) handlers.onChat?.(next.chat, false)
    else if (handlers.onChat) askResync()
    flushPending()
    schedulePing(gen)
    scheduleTicketRefresh(gen)
  }

  const onAck = (message: MpAckMessage) => {
    if (message.id === resyncId) {
      resyncId = null
      const buffered = resyncBuffer
      resyncBuffer = []
      const result = message.ok ? message.result : undefined
      const snapshot = result?.snapshot as MpRoomViewSource['snapshot'] | undefined
      const seq = result?.seq
      if (!isSnapshot(snapshot) || typeof seq !== 'number' || !Number.isSafeInteger(seq)) {
        // `rate-limited` (a spectator asks at most every 10 s) or a refusal: ask again later.
        const gen = generation
        setTimeout(() => { if (gen === generation) askResync() }, message.ok ? MP_ROOM_CMD_RETRY_MS : MP_ROOM_SPECTATOR_RESYNC_RETRY_MS)
        return
      }
      const chat = Array.isArray(result?.chat) ? (result.chat as Record<string, unknown>[]) : undefined
      const next = mpRoomViewFrom({ seq, snapshot, chat }, view)
      publishView(next, 'resync')
      if (chat) handlers.onChat?.(next.chat, false)
      for (const event of buffered) {
        if (!applyEvent(event, null)) return askResync()
      }
      return
    }
    const entry = pending.get(message.id)
    if (!entry) return
    const ack = ackOf(message)
    if (!ack.ok && ack.error === 'rate-limited' && entry.retries < MP_ROOM_CMD_RETRIES_MAX) {
      entry.retries += 1
      entry.sent = false
      setTimeout(() => {
        if (pending.get(entry.id) === entry && !entry.sent) entry.sent = send(entry.frame)
      }, MP_ROOM_CMD_RETRY_MS * entry.retries)
      return
    }
    if (!ack.ok && ack.error === 'forbidden' && (entry.op === 'chat_moderate' || entry.op === 'name_reset') && !entry.rolesRetried && ticket) {
      // The same command under a new id (the room keeps the refusal of the old one), after a new
      // ticket proved the roles again.
      pending.delete(entry.id)
      entry.id = newId()
      entry.frame = frameOf(entry.id, entry.op, entry.args)
      entry.rolesRetried = true
      entry.sent = false
      pending.set(entry.id, entry)
      rolesReconnect()
      return
    }
    if (ack.ok && entry.op === 'join_seat' && view && typeof ack.result?.playerId === 'string') {
      publishView(mpRoomViewWithSeat(view, ack.result.playerId), 'local')
    }
    settle(entry, ack)
  }

  let rolesTicketWanted = false
  const rolesReconnect = () => {
    rolesTicketWanted = true
    reconnectNow = true
    drop(generation, 'roles')
  }

  const onFrame = (gen: number, raw: unknown) => {
    if (gen !== generation) return
    lastHeardAt = now()
    if (raw === 'pong') return
    const parsed = parseServerMessage(raw)
    if (!parsed.ok) {
      // A frame this build cannot read: what it held is lost, so the room is read again.
      if (welcomed) askResync()
      return
    }
    const message = parsed.message
    if (message.type === 'welcome') return onWelcome(gen, message)
    if (!welcomed) return
    if (message.type === 'ack') return onAck(message)
    const event: MpRoomViewEvent = { seq: message.seq, event: message.event, data: message.data }
    if (resyncId) {
      if (resyncBuffer.length >= MP_ROOM_RESYNC_BUFFER_MAX) {
        // The answer is very late: ask again when it comes.
        resyncBuffer = []
        return
      }
      resyncBuffer.push(event)
      return
    }
    if (!applyEvent(event, message)) askResync()
  }

  const connect = async () => {
    if (disposed || fatal) return
    const gen = ++generation
    status(attempts === 0 && view == null ? 'connecting' : 'reconnecting')
    let next: MpRoomTicket | null
    try {
      if (firstTicket && !rolesTicketWanted) {
        next = firstTicket
      } else {
        next = await options.ticket(rolesTicketWanted ? 'roles' : 'connect')
      }
      firstTicket = null
      rolesTicketWanted = false
    } catch (error) {
      firstTicket = null
      if (gen !== generation) return
      if (error instanceof MpRoomFatalError) return fail(error.message)
      return lost(gen, 1011, 'ticket-error')
    }
    if (gen !== generation || disposed || fatal) return
    ticket = next
    let current: MpWebSocketLike
    try {
      current = new Socket(options.url)
    } catch {
      return lost(gen, 1011, 'socket-error')
    }
    socket = current
    welcomed = false
    lastHeardAt = now()
    current.onopen = () => {
      if (gen !== generation) return
      try {
        current.send(encodeClientMessage({
          type: 'hello',
          v: MP_PROTOCOL_VERSION,
          ...(next ? { ticket: next.ticket } : {}),
          clientBuildId: options.hello.clientBuildId,
          engineVersion: options.hello.engineVersion,
          engineFingerprint: options.hello.engineFingerprint,
          ...(options.hello.capabilities ? { capabilities: options.hello.capabilities } : {}),
        }))
      } catch {
        return drop(gen, 'send-failed')
      }
      welcomeTimer = setTimeout(() => {
        welcomeTimer = null
        if (gen === generation && !welcomed) drop(gen, 'welcome-timeout')
      }, MP_ROOM_WELCOME_TIMEOUT_MS)
    }
    current.onmessage = (event) => onFrame(gen, event.data)
    current.onclose = (event) => lost(gen, event.code, event.reason)
    // An error is followed by a close; nothing to do here.
    current.onerror = () => {}
  }

  void connect()

  return {
    command(op, args) {
      return new Promise<MpRoomAck>((resolve) => {
        if (disposed || fatal) {
          resolve({ ok: false, error: 'closed' })
          return
        }
        const id = newId()
        let frame: string
        try {
          frame = frameOf(id, op, args)
        } catch {
          resolve({ ok: false, error: 'bad-args' })
          return
        }
        const entry: PendingCmd = { id, op, args, frame, sent: false, retries: 0, rolesRetried: false, timer: null, resolve }
        entry.timer = setTimeout(() => {
          if (pending.get(entry.id) === entry) settle(entry, { ok: false, error: 'cmd-timeout' })
        }, cmdTimeoutMs)
        pending.set(id, entry)
        entry.sent = send(frame)
      })
    },
    view: () => view,
    setOwnXi(xi, average) {
      if (!view) return
      const next = mpRoomViewWithOwnXi(view, xi, average)
      if (next !== view) publishView(next, 'local')
    },
    recover() {
      if (disposed || fatal) return
      if (reconnectTimer) {
        clear(reconnectTimer)
        reconnectTimer = null
        void connect()
        return
      }
      if (socket && welcomed) ping(generation)
    },
    close() {
      if (disposed) return
      disposed = true
      shutDown('closed')
    },
  }
}
