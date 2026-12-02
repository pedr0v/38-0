// The screens' way into a Durable Object room (Phase 3, the screen wiring; workers/README.md, "The
// screens"). With the switch on (src/mpRoomRoute.ts), src/multiplayerClient.ts hands every room
// request about a 7-character code to this module (loaded only then), and answers the screen in the
// legacy function's shape ({ok, error, snapshot, session, messages}), so src/screens/Multiplayer.tsx
// keeps one code path for both runtimes:
//   - one socket per room and account (src/mpRoomSocket.ts), shared by the requests and the room's
//     connection; it stays open while something holds it, and MP_ROOM_TRANSPORT_IDLE_CLOSE_MS more
//     (a join answered here, then the connection of the screen takes the same socket);
//   - a request waits for the room's welcome, sends its command and answers with the view the
//     socket keeps (src/mpRoomView.ts) after the ack: the room's events come before its ack;
//   - the seat is the account's, proved by the ticket: the session the screen keeps carries
//     MP_ROOM_SESSION_TOKEN in place of a seat token, and nothing here reads it;
//   - the actions of the legacy function become commands: join_room `join_seat`, start_draft,
//     draft_progress `draft_ops` (the whole trace from 0, as the screen sends it), confirm_draft
//     (then the view takes the XI it sent: setOwnXi), set_speed, start_live_round `ready` of the next
//     round (the room starts it; the host, or anyone after the round's deadline), mark_live_ready
//     `ready` of the round, send_chat `chat_send`, report_chat_message `chat_report`,
//     admin_chat_ban `chat_moderate`, admin_reset_name `name_reset`, leave_room `leave`, heartbeat
//     `presence`; get_room and list_chat read the view. The live draft has no command in a room of
//     this phase: `unsupported-op`. A paid gift checkout of the room asks for `gift_sync`
//     (mpRoomGiftSync), which has no legacy action;
//   - errors keep the legacy codes the screen reads: `chat_banned:<until>`, `chat_rate_limited`,
//     `invalid-confirm-xi:<reason>`; a socket that cannot answer (`closed`, `cmd-timeout`, no
//     welcome in time) is a failure that may pass (`room-connection-unavailable`, `request-timeout`);
//   - chat: the lines the socket holds reach the connection as chat that is not new (welcome,
//     resync, removal or eviction from the buffer), each time after onChatHistory with the same
//     lines. Only the new batch is marked incoming, even when it evicts older lines;
//   - presence: the room knows a seat is here from its socket (`presence_connected`); the idle
//     report is the `presence` command, sent when the player's idleness changes (no heartbeat);
//   - a socket of one account never serves another: the key is account + code, and a ticket asked
//     for a socket after its account signed out or changed stops it (`account-changed`).
// Nothing here logs: a ticket, a frame or a name never leaves the module.
import { CLIENT_BUILD_ID, CLIENT_BUILD_STALE_ERROR } from './clientBuild'
import { ENGINE_FINGERPRINT } from './engine/engineFingerprint.generated'
import { activeEngineVersion } from './engineSchedule'
import { getSupabase } from './lib/supabase'
import { normalizeRoomCode, type MultiplayerChatMessage, type MultiplayerPlayer, type MultiplayerSession, type MultiplayerSnapshot } from './multiplayer'
import type { MultiplayerAction, RoomConnection, RoomConnectionHandlers, RoomConnectionOptions } from './multiplayerClient'
import type { MultiplayerDraftTraceOp } from './multiplayerDraft'
import { mpApiOrigin, mpRoomSocketUrl, requestMpRoomTicket, type MpApiDeps } from './mpRoomApi'
import { MP_ROOM_ROUTED_ACTIONS, MP_ROOM_SESSION_TOKEN } from './mpRoomRoute'
import {
  MpRoomFatalError,
  openMpRoomSocket,
  type MpRoomAck,
  type MpRoomSocket,
  type MpRoomSocketHandlers,
  type MpRoomSocketOptions,
  type MpRoomSocketStatus,
  type MpRoomTicket,
} from './mpRoomSocket'
import type { MpRoomView } from './mpRoomView'
import type { MpCmdArgs, MpOp } from '../supabase/functions/_shared/mpCore/protocol.ts'

// A socket nothing holds closes after this long (a request's socket, kept for the connection).
export const MP_ROOM_TRANSPORT_IDLE_CLOSE_MS = 30_000
// A request waits this long for the room's welcome.
export const MP_ROOM_TRANSPORT_WELCOME_WAIT_MS = 15_000
// The connection checks the player's idleness this often, and says it again this often while idle.
export const MP_ROOM_PRESENCE_CHECK_MS = 10_000
export const MP_ROOM_PRESENCE_IDLE_REPEAT_MS = 60_000

export interface MpRoomAccount {
  userId: string
  accessToken: string
}

export interface MpRoomTransportDeps {
  // The account signed in now, or null (a visitor watches without a ticket).
  session: () => Promise<MpRoomAccount | null>
  // The ticket of a connect (the default asks mp-api's ticket route).
  ticket?: (code: string, account: MpRoomAccount, formationId: string | undefined) => Promise<MpRoomTicket | null>
  // The socket of a room (the default is openMpRoomSocket on mp-api's socket route).
  open?: (code: string, options: Pick<MpRoomSocketOptions, 'ticket' | 'firstTicket'>, handlers: MpRoomSocketHandlers) => MpRoomSocket
  fetch?: typeof fetch
  origin?: string
}

// The account of the Supabase session (an anonymous session is no account here).
export async function mpRoomAccountSession(): Promise<MpRoomAccount | null> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    const { data } = await supabase.auth.getSession()
    const session = data.session
    if (!session?.user || session.user.is_anonymous || !session.access_token) return null
    return { userId: session.user.id, accessToken: session.access_token }
  } catch {
    return null
  }
}

const DEFAULT_DEPS: MpRoomTransportDeps = { session: mpRoomAccountSession }
let deps: MpRoomTransportDeps = DEFAULT_DEPS

function defaultTicket(code: string, account: MpRoomAccount, formationId: string | undefined): Promise<MpRoomTicket | null> {
  const api: MpApiDeps = { accessToken: async () => account.accessToken, fetch: deps.fetch, origin: deps.origin }
  return requestMpRoomTicket(code, api, formationId).then((result) => {
    if (result.kind === 'ticket') return result.ticket
    if (result.kind === 'spectator') return null
    if (result.retry) throw new Error(result.error)
    throw new MpRoomFatalError(result.error)
  })
}

function defaultOpen(code: string, options: Pick<MpRoomSocketOptions, 'ticket' | 'firstTicket'>, handlers: MpRoomSocketHandlers): MpRoomSocket {
  return openMpRoomSocket({
    url: mpRoomSocketUrl(code, deps.origin ?? mpApiOrigin()),
    hello: { clientBuildId: CLIENT_BUILD_ID, engineVersion: activeEngineVersion(), engineFingerprint: ENGINE_FINGERPRINT },
    ...options,
  }, handlers)
}

interface RoomEntry {
  key: string
  code: string
  // The account of the socket, or null for a visitor's.
  userId: string | null
  formationId: string | undefined
  socket: MpRoomSocket
  holds: number
  closeTimer: ReturnType<typeof setTimeout> | null
  closed: boolean
  fatal: string | null
  status: MpRoomSocketStatus
  // A `leave` is on its way: the seat it gives up is no seat lost.
  leaving: boolean
  listeners: Set<MpRoomSocketHandlers>
  waiters: Set<() => void>
}

const entries = new Map<string, RoomEntry>()

export function setMpRoomTransportDepsForTests(next: MpRoomTransportDeps | null): void {
  for (const entry of [...entries.values()]) closeEntry(entry)
  deps = next ?? DEFAULT_DEPS
}

// The open sockets (tests).
export function mpRoomTransportSocketsForTests(): { code: string; userId: string | null; holds: number }[] {
  return [...entries.values()].map((entry) => ({ code: entry.code, userId: entry.userId, holds: entry.holds }))
}

function entryKey(code: string, userId: string | null): string {
  return `${userId ?? ''}|${code}`
}

function closeEntry(entry: RoomEntry): void {
  if (entry.closed) return
  entry.closed = true
  if (entry.closeTimer) clearTimeout(entry.closeTimer)
  entry.closeTimer = null
  if (entries.get(entry.key) === entry) entries.delete(entry.key)
  entry.socket.close()
  for (const wake of [...entry.waiters]) wake()
}

function openEntry(code: string, userId: string | null, formationId: string | undefined, firstTicket: MpRoomTicket | null): RoomEntry {
  const entry = {
    key: entryKey(code, userId),
    code,
    userId,
    formationId,
    holds: 0,
    closeTimer: null,
    closed: false,
    fatal: null,
    status: 'connecting',
    leaving: false,
    listeners: new Set(),
    waiters: new Set(),
  } as Omit<RoomEntry, 'socket'> as RoomEntry
  const wake = () => {
    for (const waiter of [...entry.waiters]) waiter()
  }
  const ticket = async (): Promise<MpRoomTicket | null> => {
    if (entry.userId == null) return null
    const account = await deps.session()
    // The socket of an account that signed out or changed asks nothing more.
    if (!account || account.userId !== entry.userId) throw new MpRoomFatalError('account-changed')
    return (deps.ticket ?? defaultTicket)(code, account, entry.formationId)
  }
  entry.socket = (deps.open ?? defaultOpen)(code, { ticket, firstTicket }, {
    onView: (view, cause) => {
      for (const listener of [...entry.listeners]) listener.onView?.(view, cause)
      wake()
    },
    onChat: (lines, incoming) => {
      for (const listener of [...entry.listeners]) listener.onChat?.(lines, incoming)
    },
    onEvent: (event) => {
      for (const listener of [...entry.listeners]) listener.onEvent?.(event)
    },
    onStatus: (status) => {
      entry.status = status
      for (const listener of [...entry.listeners]) listener.onStatus?.(status)
    },
    onFatal: (error) => {
      entry.fatal = error
      if (entries.get(entry.key) === entry) entries.delete(entry.key)
      for (const listener of [...entry.listeners]) listener.onFatal?.(error)
      wake()
    },
  })
  entries.set(entry.key, entry)
  return entry
}

interface AcquireOptions {
  formationId?: string
  firstTicket?: MpRoomTicket | null
}

function acquire(code: string, userId: string | null, options: AcquireOptions = {}): RoomEntry {
  let entry = entries.get(entryKey(code, userId))
  // A socket that watches (no seat yet) was opened with the formation of its ticket: a join with
  // another one takes a new socket (the seat takes the formation of the ticket of its connect).
  if (entry && options.formationId && entry.formationId !== options.formationId && entry.socket.view()?.playerId == null && entry.holds === 0) {
    closeEntry(entry)
    entry = undefined
  }
  if (!entry || entry.closed || entry.fatal) entry = openEntry(code, userId, options.formationId, options.firstTicket ?? null)
  entry.holds += 1
  if (entry.closeTimer) clearTimeout(entry.closeTimer)
  entry.closeTimer = null
  return entry
}

function release(entry: RoomEntry): void {
  entry.holds = Math.max(0, entry.holds - 1)
  if (entry.holds > 0 || entry.closed || entry.closeTimer) return
  entry.closeTimer = setTimeout(() => {
    entry.closeTimer = null
    if (entry.holds === 0) closeEntry(entry)
  }, MP_ROOM_TRANSPORT_IDLE_CLOSE_MS)
}

// The legacy code of a socket that stopped for good.
export function mpRoomFatalCode(error: string): string {
  if (error === 'room-not-found' || error === 'room-runtime-off') return 'room-not-found'
  if (error === 'engine-version') return 'room-engine-version-mismatch'
  if (error === 'client-build-stale') return CLIENT_BUILD_STALE_ERROR
  return error
}

// The legacy code of a refused command.
export function mpRoomAckError(ack: MpRoomAck): string {
  const error = ack.error ?? 'room-command-failed'
  if (error === 'chat-banned') {
    const until = ack.result?.bannedUntil
    return typeof until === 'string' && Number.isFinite(Date.parse(until)) ? `chat_banned:${until}` : 'chat_banned'
  }
  if (error === 'chat-rate-limited') return 'chat_rate_limited'
  if (error === 'invalid-confirm-xi') {
    const reason = ack.result?.reason
    return typeof reason === 'string' && reason ? `invalid-confirm-xi:${reason}` : error
  }
  if (error === 'rate-limited') return 'rate-limit'
  // The moderator's ceiling of name resets: the code of the legacy path (moderationNameReset.ts).
  if (error === 'name-reset-rate-limited') return 'rate-limited'
  if (error === 'unauthorized') return 'not-authenticated'
  if (error === 'closed') return 'room-connection-unavailable'
  return error
}

type Waited = { ok: true; view: MpRoomView } | { ok: false; error: string }

function waitForView(entry: RoomEntry, timeoutMs = MP_ROOM_TRANSPORT_WELCOME_WAIT_MS): Promise<Waited> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const check = (): boolean => {
      if (entry.fatal) {
        finish({ ok: false, error: mpRoomFatalCode(entry.fatal) })
        return true
      }
      if (entry.closed) {
        finish({ ok: false, error: 'room-connection-unavailable' })
        return true
      }
      const view = entry.socket.view()
      if (view && entry.status === 'open') {
        finish({ ok: true, view })
        return true
      }
      return false
    }
    const finish = (result: Waited) => {
      if (timer) clearTimeout(timer)
      entry.waiters.delete(waiter)
      resolve(result)
    }
    const waiter = () => { check() }
    if (check()) return
    entry.waiters.add(waiter)
    timer = setTimeout(() => finish({ ok: false, error: 'request-timeout' }), timeoutMs)
  })
}

export interface MpRoomResponse {
  ok: boolean
  error?: string
  snapshot?: MultiplayerSnapshot
  session?: MultiplayerSession
  messages?: MultiplayerChatMessage[]
}

export interface MpRoomRequestPayload {
  code?: string
  formationId?: string
  draftOps?: MultiplayerDraftTraceOp[]
  xi?: unknown
  average?: number | null
  speed?: 'normal' | 'fast'
  body?: string
  clientMessageId?: string
  message_id?: string
  reason?: string
  reason_detail?: string | null
  target_player_id?: string
  ban_hours?: number
  ban_permanent?: boolean
  unban?: boolean
  /** admin_reset_name: the name of the account (the default) or the name of its club. */
  name_kind?: string
  idle?: boolean
}

function sessionOf(code: string, playerId: string): MultiplayerSession {
  return { roomCode: code, playerId, playerToken: MP_ROOM_SESSION_TOKEN }
}

// One command on the room's socket, answered with the view after its ack.
async function roomCommand<O extends MpOp>(entry: RoomEntry, op: O, args: MpCmdArgs[O]): Promise<{ ack: MpRoomAck; view: MpRoomView | null }> {
  const waited = await waitForView(entry)
  if (!waited.ok) return { ack: { ok: false, error: waited.error }, view: null }
  const ack = await entry.socket.command(op, args)
  return { ack, view: entry.socket.view() }
}

function answer(ack: MpRoomAck, view: MpRoomView | null, extra: Partial<MpRoomResponse> = {}): MpRoomResponse {
  if (!ack.ok) return { ok: false, error: mpRoomAckError(ack) }
  return { ok: true, ...(view ? { snapshot: view.snapshot } : {}), ...extra }
}

function draftOpsOf(value: unknown): MultiplayerDraftTraceOp[] {
  return Array.isArray(value) ? (value as MultiplayerDraftTraceOp[]) : []
}

function moderationOf(payload: MpRoomRequestPayload): MpCmdArgs['chat_moderate'] | null {
  const target = { targetPlayerId: payload.target_player_id ?? '', ...(payload.reason ? { reason: payload.reason } : {}) }
  if (payload.unban === true) return { ...target, unban: true }
  if (payload.ban_permanent === true) return { ...target, permanent: true }
  if (typeof payload.ban_hours === 'number') return { ...target, banHours: payload.ban_hours }
  return null
}

// Whether an action names one room (its `code`): the actions this module answers for a room of its own.
export function mpRoomAction(action: MultiplayerAction): boolean {
  return MP_ROOM_ROUTED_ACTIONS.includes(action)
}

// A room request of the legacy function, answered by the room's socket.
export async function mpRoomRequest(action: MultiplayerAction, payload: MpRoomRequestPayload): Promise<MpRoomResponse> {
  const code = normalizeRoomCode(payload.code ?? '')
  if (!mpRoomAction(action) || !code) return { ok: false, error: 'unsupported-op' }
  if (action === 'live_draft_state' || action === 'live_draft_act') return { ok: false, error: 'unsupported-op' }
  const account = await deps.session()
  const userId = account?.userId ?? null
  if (action === 'get_room' || action === 'list_chat') {
    const entry = acquire(code, userId)
    try {
      const waited = await waitForView(entry)
      if (!waited.ok) return { ok: false, error: waited.error }
      return action === 'get_room' ? { ok: true, snapshot: waited.view.snapshot } : { ok: true, messages: waited.view.chat }
    } finally {
      release(entry)
    }
  }
  // Every other action is a command of a signed-in socket.
  if (!userId) return { ok: false, error: 'not-authenticated' }
  const entry = acquire(code, userId, action === 'join_room' ? { formationId: payload.formationId } : {})
  try {
    switch (action) {
      case 'join_room': {
        const { ack, view } = await roomCommand(entry, 'join_seat', {})
        const playerId = typeof ack.result?.playerId === 'string' ? ack.result.playerId : view?.playerId
        if (!ack.ok || !playerId || !view) return { ok: false, error: ack.ok ? 'join-room-failed' : mpRoomAckError(ack) }
        return { ok: true, snapshot: view.snapshot, session: sessionOf(code, playerId) }
      }
      case 'start_draft': {
        const { ack, view } = await roomCommand(entry, 'start_draft', {})
        return answer(ack, view)
      }
      case 'draft_progress': {
        const { ack, view } = await roomCommand(entry, 'draft_ops', { fromIndex: 0, ops: draftOpsOf(payload.draftOps) })
        return answer(ack, view)
      }
      case 'confirm_draft': {
        const xi = Array.isArray(payload.xi) ? (payload.xi as MultiplayerPlayer['xi']) : null
        const { ack } = await roomCommand(entry, 'confirm_draft', { ops: draftOpsOf(payload.draftOps), xi: (xi ?? []) as MpCmdArgs['confirm_draft']['xi'] })
        // The room keeps the XI of the replayed trace, the one sent (a mismatch is refused); events
        // hide every XI while the room drafts, so the view takes it here.
        if (ack.ok) entry.socket.setOwnXi(xi, typeof payload.average === 'number' ? payload.average : null)
        return answer(ack, entry.socket.view())
      }
      case 'set_speed': {
        const { ack, view } = await roomCommand(entry, 'set_speed', { speed: payload.speed === 'fast' ? 'fast' : 'normal' })
        return answer(ack, view)
      }
      case 'start_live_round':
      case 'mark_live_ready': {
        const waited = await waitForView(entry)
        if (!waited.ok) return { ok: false, error: waited.error }
        const current = Number(waited.view.snapshot.room.current_round) || 0
        const round = action === 'start_live_round' ? current + 1 : current
        if (round < 1) return { ok: true, snapshot: waited.view.snapshot }
        const { ack, view } = await roomCommand(entry, 'ready', { round })
        return answer(ack, view)
      }
      case 'send_chat': {
        const { ack, view } = await roomCommand(entry, 'chat_send', { clientMessageId: payload.clientMessageId ?? '', body: payload.body ?? '' })
        const messages = Array.isArray(ack.result?.messages) ? (ack.result.messages as MultiplayerChatMessage[]) : []
        return answer(ack, view, { messages })
      }
      case 'report_chat_message': {
        const args = {
          messageId: payload.message_id ?? '',
          reason: payload.reason as MpCmdArgs['chat_report']['reason'],
          ...(payload.reason_detail ? { reasonDetail: payload.reason_detail } : {}),
        }
        const { ack, view } = await roomCommand(entry, 'chat_report', args)
        return answer(ack, view)
      }
      case 'admin_chat_ban': {
        const args = moderationOf(payload)
        if (!args) return { ok: false, error: 'bad-request' }
        const { ack, view } = await roomCommand(entry, 'chat_moderate', args)
        return answer(ack, view)
      }
      case 'admin_reset_name': {
        // nameResetKind (_shared/moderationNameReset.ts): no kind is the name of the account.
        const kind = payload.name_kind === undefined || payload.name_kind === 'display_name' ? 'display_name' : payload.name_kind === 'club_name' ? 'club_name' : null
        if (!kind) return { ok: false, error: 'invalid-reset-name' }
        const { ack, view } = await roomCommand(entry, 'name_reset', { targetPlayerId: payload.target_player_id ?? '', kind })
        return answer(ack, view)
      }
      case 'leave_room': {
        entry.leaving = true
        const { ack } = await roomCommand(entry, 'leave', {})
        // The seat is given up: the socket goes with it (a watcher opens its own).
        if (ack.ok) closeEntry(entry)
        else entry.leaving = false
        return ack.ok ? { ok: true } : { ok: false, error: mpRoomAckError(ack) }
      }
      case 'heartbeat': {
        const { ack } = await roomCommand(entry, 'presence', { idle: payload.idle === true })
        return ack.ok ? { ok: true } : { ok: false, error: mpRoomAckError(ack) }
      }
      default:
        return { ok: false, error: 'unsupported-op' }
    }
  } finally {
    release(entry)
  }
}

// When a client asks a room for its gifts after a gift checkout of that room answered paid: now,
// then twice more, for a payment whose record lands a moment after its status answered (the room
// reads at most once every ROOM_GIFT_SYNC_MIN_MS, 10 s, mpCore/room.ts).
export const MP_ROOM_GIFT_SYNC_DELAYS_MS: readonly number[] = [0, 12_000, 30_000]

// A gift checkout of this room answered paid (MultiplayerGiftDialog): the room reads the gifts paid
// in it from Postgres (`gift_sync`), and its notice reaches every socket as a `gift` event. A legacy
// room shows it from its next snapshot and needs nothing of this. Best effort, never throws: without
// it the gift is granted all the same, and the room shows no notice.
export async function mpRoomGiftSync(code: string): Promise<void> {
  const normalized = normalizeRoomCode(code)
  if (!normalized) return
  const account = await deps.session().catch(() => null)
  if (!account) return
  const entry = acquire(normalized, account.userId)
  try {
    let previous = 0
    for (const at of MP_ROOM_GIFT_SYNC_DELAYS_MS) {
      if (at > previous) await new Promise((resolve) => setTimeout(resolve, at - previous))
      previous = at
      if (entry.closed) return
      const { ack } = await roomCommand(entry, 'gift_sync', {}).catch(() => ({ ack: { ok: false, error: 'closed' } as MpRoomAck }))
      // No seat here any more (it left, or never had one): asking again changes nothing.
      if (!ack.ok && (ack.error === 'player-not-found' || ack.error === 'player-left' || ack.error === 'draft-abandoned' || ack.error === 'unauthorized')) return
    }
  } finally {
    release(entry)
  }
}

// The socket of a room the create route answered: its first connect uses the creator's ticket.
// Held for MP_ROOM_TRANSPORT_IDLE_CLOSE_MS, enough for the join that follows.
export async function primeMpRoomSocket(code: string, ticket: MpRoomTicket, formationId?: string): Promise<void> {
  const account = await deps.session()
  if (!account) return
  const normalized = normalizeRoomCode(code)
  if (entries.has(entryKey(normalized, account.userId))) return
  release(acquire(normalized, account.userId, { formationId, firstTicket: ticket }))
}

// The room's connection of the screen (connectMultiplayerRoom), over the shared socket.
export async function connectMpRoom(options: RoomConnectionOptions, handlers: RoomConnectionHandlers): Promise<RoomConnection> {
  const code = normalizeRoomCode(options.code)
  const account = await deps.session()
  const seated = options.session != null && account != null
  const entry = acquire(code, account?.userId ?? null)
  let disposed = false
  let lastSnapshot: MultiplayerSnapshot | null = null
  let seatLostReported = false
  let hadSeat = false
  let sentIdle = false
  let idleSentAt = 0
  let presenceTimer: ReturnType<typeof setInterval> | null = null

  const publish = (view: MpRoomView) => {
    if (disposed || view.snapshot === lastSnapshot) return
    lastSnapshot = view.snapshot
    handlers.onSnapshot(view.snapshot)
    if (!seated) return
    // The legacy heartbeat answers `player-left` for a seat that went (a stale seat in the lobby):
    // the screen takes it back or leaves. Here the room's events say it.
    const mine = options.session ? view.snapshot.players.find((player) => player.id === options.session?.playerId) : undefined
    const present = mine != null && mine.draft_status !== 'left' && !mine.is_cpu
    if (present) hadSeat = true
    if (hadSeat && !present && !entry.leaving && !seatLostReported) {
      seatLostReported = true
      void handlers.onError?.(new Error('player-left'), 'heartbeat')
    }
  }
  const listener: MpRoomSocketHandlers = {
    onView: (view) => publish(view),
    onChat: (lines, incoming) => {
      if (disposed) return
      if (!incoming) handlers.onChatHistory?.(lines)
      handlers.onChat?.(lines, incoming)
    },
    onStatus: (status) => {
      if (!disposed) handlers.onRealtimeStatus?.(status === 'open')
    },
    onFatal: (error) => {
      if (disposed) return
      handlers.onRealtimeStatus?.(false)
      void handlers.onError?.(new Error(mpRoomFatalCode(error)), seated ? 'heartbeat' : 'get_room')
    },
  }
  entry.listeners.add(listener)
  handlers.onRealtimeStatus?.(entry.status === 'open')
  const current = entry.socket.view()
  if (current) {
    publish(current)
    handlers.onChatHistory?.(current.chat)
    handlers.onChat?.(current.chat, false)
  } else if (entry.fatal) {
    listener.onFatal?.(entry.fatal)
  }

  const checkPresence = () => {
    if (disposed || entry.status !== 'open') return
    const idle = options.getIdleState?.().idle === true
    const now = Date.now()
    if (idle === sentIdle && !(idle && now - idleSentAt >= MP_ROOM_PRESENCE_IDLE_REPEAT_MS)) return
    sentIdle = idle
    if (idle) idleSentAt = now
    void entry.socket.command('presence', { idle })
  }
  // A watcher (no seat) has no presence to say.
  if (seated) presenceTimer = setInterval(checkPresence, MP_ROOM_PRESENCE_CHECK_MS)

  const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
  const resume = () => {
    if (disposed || hidden()) return
    options.onResume?.()
    entry.socket.recover()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', resume)

  const dispose = () => {
    if (disposed) return
    disposed = true
    if (presenceTimer) clearInterval(presenceTimer)
    entry.listeners.delete(listener)
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
    }
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', resume)
    release(entry)
  }
  return {
    // The socket pushes the room: a refresh shows the view it keeps.
    refresh: () => {
      const view = entry.socket.view()
      if (view && !disposed) {
        lastSnapshot = null
        publish(view)
      }
    },
    flushChat: () => {},
    recover: () => {
      if (!disposed) entry.socket.recover()
    },
    dispose,
  }
}
