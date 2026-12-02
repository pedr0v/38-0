// The input path of RoomDO (issue #1, "Persistence and recovery", "Timers", "Result write-back"):
// one input in, the reducer, one transaction, and only then what goes out.
//
//   1. read the committed state (RoomPersistence keeps it in memory);
//   2. run the pure reducer (supabase/functions/_shared/mpCore/room.ts);
//   3. in ONE `transactionSync`: the state rows that changed and the effects of the input as outbox
//      rows (roomOutbox.ts);
//   4. return the events and acks for the sockets, and the reducer's log lines, only after step 3.
//
// Nothing awaits between 1 and 3, so another input never sees a half-applied one. When step 3 is
// refused (a budget) or fails (SQLite), nothing of the input is stored or published: a command
// gets an ack with the error, which is not cached under its id, so the same id can be sent again.
//
// What an input may add to the room depends on what it is (`roomInputBudget`): a step of the game
// goes on past the budget and the room's ceiling, the rest of what players send does not. A draft
// or round command is a step of the game only when it moves the game (`roomGameStep`): one the
// room accepts and that changes nothing (a ready for a round that is not on, a trace the room
// already has) is a command like any other, and when its record does not fit it gets its answer
// and nothing of it is stored. The reducer also applies what time alone changed (a deadline that
// passed before the alarm ran) in whatever input comes first; when such an input does not fit,
// that step of the game is committed alone first, and the input is judged by what it adds itself
// (`input`).
//
// The outbox drains in `deliver`: each due row is claimed (attempt count and next retry written
// before the call, so a crash retries it), sent with the same id and payload, and the answer is a
// new reducer input (`effect_result`) committed in the same transaction that deletes the row. A
// row whose deadline passed is answered `effect-expired` the same way. `nextAlarm` is the earliest
// of the reducer's deadline and the outbox's next retry or deadline: the shell's one alarm.
//
// The drain runs inside the alarm, and the game never waits for it: a call to mp-api takes at most
// ROOM_EFFECT_CALL_MS (`roomSendTo` gives up then, and the row is retried), no call starts when the
// next step of the game is nearer than that (the rows wait for that step), and one alarm drains for
// ROOM_DRAIN_BUDGET_MS at most before it goes back to the game's and the sockets' own deadlines.
// Only a step of the game holds the drain (roomGameDeadline: a start, a sweep, a kickoff, the end
// of a round). The other marks of the reducer do not: the timeout of a command that waits for
// mp-api, a stale seat. Players choose when those fall, a few seconds late change nothing in them,
// and a held drain is what makes those commands time out. And no stretch of holds lasts longer
// than ROOM_DRAIN_HOLD_MAX_MS: past it one call goes out anyway.
import type { MpCmdMessage, MpOp } from '../../../supabase/functions/_shared/mpCore/protocol.ts'
import {
  ROOM_STATE_BYTES_BUDGET,
  createRoom,
  reduceRoom,
  roomDeadline,
  roomGameDeadline,
  roomSeatOfUser,
  roomAccountAuthChanges,
  type RoomAccountState,
  type RoomAckOut,
  type RoomActor,
  type RoomCmdInput,
  type RoomDeps,
  type RoomInit,
  type RoomInput,
  type RoomLog,
  type RoomLoggedEvent,
  type RoomOutput,
  type RoomState,
} from '../../../supabase/functions/_shared/mpCore/room.ts'
import {
  claimRoomOutbox,
  countRoomOutboxChat,
  deleteRoomOutbox,
  deliverableRows,
  envelopeOf,
  ensureRoomOutboxSchema,
  insertRoomOutbox,
  planRoomOutbox,
  readRoomOutbox,
  roomOutboxWakeAt,
  type RoomOutboxEnvelope,
  type RoomOutboxRow,
} from './roomOutbox.ts'
import { RoomPersistence, type RoomBudgetClass, type RoomTransactionalStorage } from './roomPersistence.ts'
import { RoomStoreBudgetError } from './roomStorage.ts'

// What mp-api did with an effect. `answered`: it decided (ok, or a refusal that a retry would not
// change), and the room applies it. `retry`: it did not decide (network, 5xx, timeout, no sink).
export type RoomDelivery =
  | { status: 'answered'; ok: boolean; error?: string; result?: Record<string, unknown> }
  | { status: 'retry'; error: string }

// What `deliver` sends a row with. The answer crosses a Worker boundary (mp-api may run another
// version), so `deliver` reads it again with `roomDeliveryOf` whatever its type says.
export type RoomSend = (envelope: RoomOutboxEnvelope) => Promise<unknown>

// The longest one call to mp-api may take: its own limits are a 5 s connect and a 5 s statement
// (workers/mp-api/src/db.ts, role mp_api_writer). A call that is slower is given up (`send-timeout`)
// and retried on the row's schedule; mp-api applies every effect idempotently, so a call that
// lands after the room stopped waiting changes nothing the retry does not.
export const ROOM_EFFECT_CALL_MS = 5_000
// How long one alarm keeps draining before it returns to the room's other deadlines (the sockets'
// hello and ticket deadlines, the authorization check). What is left is due: the alarm fires again.
export const ROOM_DRAIN_BUDGET_MS = 10_000
// The longest the steps of the game may hold due rows back, one after the other, before a call
// goes out anyway. By the reducer's own times it is never reached: two steps of the game are more
// than ROOM_EFFECT_CALL_MS apart except around a short broadcast, which a kickoff and a ready
// window of 20 s surround. It is the bound for a reducer that one day chains them closer: then
// one call per stretch this long goes out, and that step of the game may wait for it
// (ROOM_EFFECT_CALL_MS at most), which the room logs (`drain-hold-limit`).
export const ROOM_DRAIN_HOLD_MAX_MS = 30_000

// mp-api's `RoomEffects` entrypoint, as the room's service binding sees it (index.ts, EFFECTS).
export interface RoomEffectsBinding {
  apply(envelope: RoomOutboxEnvelope): Promise<unknown>
}

// The send of the alarm's drain. No binding: every row stays and retries on its schedule
// (`sink-unavailable`), never dropped for that. A throw (mp-api down, a deploy in between) is a
// retry in `deliver` (`send-failed`); a call past `timeoutMs` is one here (`send-timeout`).
export function roomSendTo(effects: RoomEffectsBinding | undefined, timeoutMs: number = ROOM_EFFECT_CALL_MS): RoomSend {
  if (!effects) return async () => ({ status: 'retry', error: 'sink-unavailable' })
  return async (envelope) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<RoomDelivery>((resolve) => {
      timer = setTimeout(() => resolve({ status: 'retry', error: 'send-timeout' }), timeoutMs)
    })
    try {
      // Given up, the call may still answer or fail later: the race already took its outcome, and
      // nobody reads it any more.
      return await Promise.race([Promise.resolve().then(() => effects.apply(envelope)), timeout])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
}

const DELIVERY_ERROR = /^[a-z0-9-]{1,64}$/

// The answer as it came over the wire, checked before the room applies it. Anything the room
// cannot read is a `retry`: only a well-formed `answered` may delete a row (ok or not).
export function roomDeliveryOf(value: unknown): RoomDelivery {
  const answer = value != null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const field = (key: string) => (Object.prototype.hasOwnProperty.call(answer, key) ? answer[key] : undefined)
  const status = field('status')
  const error = field('error')
  if (status === 'retry') return { status: 'retry', error: typeof error === 'string' && DELIVERY_ERROR.test(error) ? error : 'other' }
  const ok = field('ok')
  const result = field('result')
  if (status !== 'answered' || typeof ok !== 'boolean') return { status: 'retry', error: 'bad-answer' }
  if (result !== undefined && (result == null || typeof result !== 'object' || Array.isArray(result))) return { status: 'retry', error: 'bad-answer' }
  return {
    status: 'answered',
    ok,
    // An error that is not a code is left out: the reducer then uses its own (`effect-failed`).
    ...(typeof error === 'string' && DELIVERY_ERROR.test(error) ? { error } : {}),
    ...(result === undefined ? {} : { result: result as Record<string, unknown> }),
  }
}

export type RoomRefusal =
  | 'room-not-found'
  | 'room-exists'
  | 'room-storage-full'
  | 'effect-queue-full'
  | 'ticket-replayed'
  | 'ticket-nonces-full'
  | 'ticket-auth-stale'
  | 'account-deleted'

// The nonces of the tickets this room accepted, each kept until its ticket could no longer open a
// socket (`exp` plus the grace): a ticket opens one socket, or refreshes one, once. A ticket costs
// a call to mp-api, rate limited there; these caps bound what a flood of them can write here (a
// row is a 22-character nonce, an account id and an integer), and none of them can keep a seat
// out:
//   - one account: ROOM_TICKET_NONCES_PER_USER live nonces. A seat whose phone reconnects every
//     10 s for a ticket's whole hour (plus the grace) holds 366; a client that asks for a ticket
//     and connects at a person's pace never gets near it;
//   - the accounts without a seat, together: ROOM_TICKET_NONCES_LOOSE_MAX. An account with a seat
//     is never refused for this one (its nonces count only against its own cap), so a flood of
//     accounts that never sit, however many, does not lock a player out of a reconnect. The seats
//     keep a reserve of their own: 64 x ROOM_TICKET_NONCES_PER_USER at most.
// The cleanup and both counts read the indexes on `expires_at` and on (`user_id`, `expires_at`).
export const ROOM_TICKET_NONCES_PER_USER = 512
export const ROOM_TICKET_NONCES_LOOSE_MAX = 32_768

// The authorization version a deleted account gets in `room_account_auth` (accountDeleted): above
// any version Postgres gives an account, and checked before the version compare, so no ticket of
// that account opens a socket here again, one signed before the deletion and still within its hour
// included (`account-deleted`).
export const ROOM_ACCOUNT_DELETED_VERSION = Number.MAX_SAFE_INTEGER
// A budget can refuse the scrub, but not the revocation. This internal SQLite value is not a
// ticket version; readers treat it as deleted, and redelivery still performs a first scrub.
const ROOM_ACCOUNT_DELETE_PENDING = -1

function ensureNonceSchema(sql: RoomTransactionalStorage['sql']): void {
  const statements = [
    'create table if not exists room_ticket_nonce (nonce text primary key, user_id text not null, expires_at integer not null)',
    'create index if not exists room_ticket_nonce_expires on room_ticket_nonce (expires_at)',
    'create index if not exists room_ticket_nonce_user on room_ticket_nonce (user_id, expires_at)',
    // The highest authorization version the room saw for each account (roomTicket.ts, revocation).
    'create table if not exists room_account_auth (user_id text primary key, version integer not null)',
  ]
  for (const statement of statements) for (const row of sql.exec(statement)) void row
}

// What the room keeps of a verified ticket when it opens or refreshes a socket.
export interface RoomConnectTicket {
  nonce: string
  // When the ticket stops working anyway (`exp` plus the grace), and its nonce can go.
  expiresAt: number
  authVersion: number
}

// An account's authorization version, as mp-api reports it (RoomDO's periodic check).
export interface RoomAuthVersion {
  userId: string
  version: number
}

// What mp-api says about an account: its version and the roles and ban of that version, read
// at `at` (the time the room asked, or a ticket's issue time).
export interface RoomAuthAnswer extends RoomAccountState {
  version: number
}

// What `syncAuth` did: the accounts whose version rose (their sockets with an older ticket go),
// and the commit of the roles and bans it brought into the room, when something moved.
export interface RoomAuthSynced {
  raised: RoomAuthVersion[]
  applied: RoomApplied | null
}

function countRows(sql: RoomTransactionalStorage['sql'], query: string, ...bindings: (string | number)[]): number {
  for (const row of sql.exec(query, ...bindings)) return Number(row.n)
  return 0
}

// `committed` and `error` are about the input. `events` and `acks` are what goes to the sockets,
// always after their commit: for a refused input, its error ack, and the events of a step of the
// game that was committed before it (see `input`). Not committed and no error: a draft or round
// command that changed nothing of the game and whose record did not fit. Its ack is the reducer's
// answer, nothing of it is stored (the same id runs again) and it has no events of its own.
export interface RoomApplied {
  committed: boolean
  error: RoomRefusal | null
  events: RoomLoggedEvent[]
  acks: RoomAckOut[]
}

// A connect also says whether its ticket raised the account's authorization version: the sockets
// of that account with an older ticket must go (RoomSocketHub).
export interface RoomConnected extends RoomApplied {
  authRaised: boolean
}

// The command of a socket, as the reducer takes it. The shell builds every RoomInput itself: the
// `type` is the literal below, the actor comes from the socket's verified ticket, and the rest
// from a frame the protocol parser read (parseClientMessage builds a new object with the known
// fields of a `cmd`). No field of a client's frame chooses the type of an input.
export function roomCmdInput(actor: RoomActor, message: MpCmdMessage): RoomCmdInput {
  return { type: 'cmd', actor, id: message.id, op: message.op, args: message.args } as RoomCmdInput
}

// The commands that can be steps of the game: the draft and the rounds. Each is bounded by the game
// (one start, a trace of at most MP_DRAFT_OPS_MAX ops and one confirm per seat, one ready per seat
// and round, one kickoff per round) and by the command id list.
const GAME_OPS: ReadonlySet<MpOp> = new Set<MpOp>(['start_draft', 'draft_ops', 'confirm_draft', 'ready'])

// The room without the record of a command and the events (with their counters): what two
// answers to the same command may differ in without the game being any different.
function gameOf(state: RoomState): string {
  return JSON.stringify({ ...state, seq: 0, events: null, eventBytes: 0, cmds: null })
}

function ownAcks(input: RoomCmdInput, out: RoomOutput): RoomAckOut[] {
  return out.acks.filter((ack) => ack.id === input.id && ack.socketId === input.actor.socketId)
}

function acceptedGameOp(input: RoomInput, out: RoomOutput): input is RoomCmdInput {
  return input.type === 'cmd' && GAME_OPS.has(input.op) && ownAcks(input, out).some((ack) => ack.ok)
}

// A draft or round command that moved the game: the room accepted it, and its answer `out` (the
// reducer's, on `before` at `now`) differs from what any command of that socket does there (a
// `presence` that is not idle: the socket is active, the seat seen now, and what follows from
// that, such as the lobby's timer) in more than its record and the events. An ok ack is not
// enough: the reducer also answers ok a ready for a round that is not on (or before the end of
// its broadcast, `early`), a trace it already has, a second confirm and a start after the start,
// and a player may send those without end. `before` must already hold what time alone changes at
// that moment (`input` commits it first); the comparison costs one more reduce, so `input` only
// asks when the command did not fit as a command.
export function roomGameStep(input: RoomInput, before: RoomState, out: RoomOutput, now: number, deps: RoomDeps): boolean {
  if (!acceptedGameOp(input, out)) return false
  const active = reduceRoom(before, { type: 'cmd', actor: input.actor, id: input.id, op: 'presence', args: { idle: false } }, now, deps)
  return gameOf(active.state) !== gameOf(out.state)
}

// What the input may add to the room (RoomBudgetClass), from the input the shell built and the
// reducer's answer to it on `before` at `now`. The alarm and mp-api's answers are the game moving
// on; so is a draft or round command that moved it (roomGameStep). One the room refused, or
// accepted and that changes nothing, only adds a command record, like any other command: chat,
// reports, moderation, seats and presence never use the game's room.
export function roomInputBudget(input: RoomInput, before: RoomState, out: RoomOutput, now: number, deps: RoomDeps): RoomBudgetClass {
  if (serverInput(input)) return 'game'
  if (input.type !== 'cmd') return 'other'
  return roomGameStep(input, before, out, now, deps) ? 'game' : 'command'
}

// What the room must take whatever its size, because mp-api or time decided it: the alarm, the
// answers of mp-api, what mp-api says the roles and bans of the accounts are (a ban given outside
// the room must reach a full room too; it adds a few dozen bytes per account), and the deletion of
// an account (it only takes things away).
function serverInput(input: RoomInput): boolean {
  return input.type === 'alarm' || input.type === 'effect_result' || input.type === 'account_auth' || input.type === 'account_deleted'
}

// The same without the reducer's answer: what the input may add whatever it did. A command starts
// here, and only one that does not fit is looked at again (`input`), so a room with space left
// never pays for the comparison of roomGameStep.
function baseBudget(input: RoomInput): RoomBudgetClass {
  if (serverInput(input)) return 'game'
  return input.type === 'cmd' ? 'command' : 'other'
}

// A room past its ceiling logs `room-grew-past-ceiling` when the ceiling has moved this much since
// the last line, not at every step of the game (a draft is hundreds of them).
export const ROOM_CEILING_LOG_STEP_BYTES = 64 * 1024

// Error codes of the shell for its log: ids, kinds, sizes and counts only (never chat text, names,
// e-mails or tickets).
const SHELL_ERROR = /^[a-z0-9-]{1,64}$/

function errorClass(value: unknown): string {
  return typeof value === 'string' && SHELL_ERROR.test(value) ? value : 'other'
}

function refusedAcks(input: RoomInput, error: RoomRefusal): RoomAckOut[] {
  return input.type === 'cmd' ? [{ socketId: input.actor.socketId, id: input.id, ok: false, error }] : []
}

export class RoomRuntime {
  readonly #storage: RoomTransactionalStorage
  readonly #persistence: RoomPersistence
  readonly #deps: RoomDeps
  readonly #log: (entry: RoomLog) => void
  // Rows whose attempt is on the wire in this incarnation.
  readonly #inFlight = new Set<string>()
  // The ceiling (outside the log) of this incarnation's last `room-grew-past-ceiling` line.
  #ceilingLogged: number | null = null
  // Since when this incarnation's drain has due rows that a step of the game holds back.
  #heldSince: number | null = null

  constructor(storage: RoomTransactionalStorage, deps: RoomDeps, log: (entry: RoomLog) => void) {
    this.#storage = storage
    this.#deps = deps
    this.#log = log
    ensureRoomOutboxSchema(storage.sql)
    ensureNonceSchema(storage.sql)
    this.#persistence = new RoomPersistence(storage)
    const over = this.#persistence.openedOverBudget
    if (over != null) {
      const { ceiling, outsideLogCeiling } = this.#persistence
      log({ level: 'error', message: 'room-opened-over-budget', data: { bytes: over, budget: ROOM_STATE_BYTES_BUDGET, ceiling, outsideLogCeiling } })
    }
  }

  state(): RoomState | null {
    return this.#persistence.read()
  }

  outbox(): RoomOutboxRow[] {
    return readRoomOutbox(this.#storage.sql)
  }

  create(init: RoomInit, now: number): RoomApplied {
    if (this.#persistence.read()) return { committed: false, error: 'room-exists', events: [], acks: [] }
    const out = createRoom(init, now, this.#deps)
    const { refusal } = this.#store(out, now, 'other', 'create')
    return refusal ? this.#refused(refusal, 'create') : { committed: true, error: null, events: out.events, acks: out.acks }
  }

  input(input: RoomInput, now: number): RoomApplied {
    if (input.type === 'cmd' && input.actor.userId != null && this.isAccountDeleted(input.actor.userId)) {
      return { committed: false, error: 'account-deleted', events: [], acks: refusedAcks(input, 'account-deleted') }
    }
    return this.#apply(input, now)
  }

  // A socket shows a verified ticket (its hello, or an auth): the connect input, the ticket's
  // nonce and, when the ticket carries a higher one, the account's authorization version, in one
  // transaction. Refused, with nothing stored:
  //   - a nonce the room already took (`ticket-replayed`): a ticket read off the wire cannot open
  //     a second socket;
  //   - a version below the one the room holds for the account (`ticket-auth-stale`): a ticket
  //     signed before a role or a ban changed cannot bring back what the change took;
  //   - a nonce cap (`ticket-nonces-full`, ROOM_TICKET_NONCES_PER_USER and, for an account without
  //     a seat, ROOM_TICKET_NONCES_LOOSE_MAX);
  //   - a budget (the reducer's refusal). The same ticket can try again: it took no nonce.
  connect(actor: RoomActor, ticket: RoomConnectTicket, now: number): RoomConnected {
    const state = this.#persistence.read()
    if (!state || actor.userId == null) return { committed: false, error: 'room-not-found', events: [], acks: [], authRaised: false }
    const userId = actor.userId
    const sql = this.#storage.sql
    const refuse = (error: RoomRefusal, level: RoomLog['level'], data: Record<string, unknown>): RoomConnected => {
      this.#log({ level, message: error, data: { socketId: actor.socketId, ...data } })
      return { committed: false, error, events: [], acks: [], authRaised: false }
    }
    if (countRows(sql, 'select count(*) as n from room_ticket_nonce where nonce = ?', ticket.nonce) > 0) return refuse('ticket-replayed', 'warn', {})
    const known = this.#authVersion(userId)
    if (known === ROOM_ACCOUNT_DELETED_VERSION) return refuse('account-deleted', 'warn', {})
    if (known != null && ticket.authVersion < known) return refuse('ticket-auth-stale', 'warn', { version: ticket.authVersion, known })
    if (countRows(sql, 'select count(*) as n from room_ticket_nonce where user_id = ? and expires_at > ?', userId, now) >= ROOM_TICKET_NONCES_PER_USER) {
      return refuse('ticket-nonces-full', 'error', { max: ROOM_TICKET_NONCES_PER_USER, pool: 'user' })
    }
    if (roomSeatOfUser(state, userId) == null && this.#looseNonces(state, now) >= ROOM_TICKET_NONCES_LOOSE_MAX) {
      return refuse('ticket-nonces-full', 'error', { max: ROOM_TICKET_NONCES_LOOSE_MAX, pool: 'loose' })
    }
    const raised = known == null || ticket.authVersion > known
    const applied = this.#apply({ type: 'connect', actor }, now, () => {
      for (const row of sql.exec('delete from room_ticket_nonce where expires_at <= ?', now)) void row
      for (const row of sql.exec('insert into room_ticket_nonce (nonce, user_id, expires_at) values (?, ?, ?)', ticket.nonce, userId, ticket.expiresAt)) void row
      if (raised) this.#writeAuthVersion(userId, ticket.authVersion)
    })
    return { ...applied, authRaised: applied.committed && known != null && raised }
  }

  // Whether the account holds a seat of the stored room (a human seat, not left: the seat its next
  // socket gets back, roomSeatOfUser). mp-api asks it at the join limit (workers/mp-api/src/rooms.ts):
  // a seat is a reconnect, never refused; none (no room, never seated, seat given up) is a new join.
  // It reads the committed state as it is and writes nothing: no time step, no outbox.
  seatHeld(userId: string): boolean {
    const state = this.#persistence.read()
    return state != null && roomSeatOfUser(state, userId) != null
  }

  // The account was deleted (RoomDO.accountDeleted, from mp-api): the `account_deleted` input
  // (room.ts, deleteAccount) and, in its transaction, the account's ticket nonces go and its
  // authorization version becomes ROOM_ACCOUNT_DELETED_VERSION, so no ticket of it connects again.
  // That row (the account id and the number) is the one trace of the account the room keeps: it
  // must outlive every ticket signed before the deletion, and a room keeps no clock for it. A room
  // with no state writes only that row. Refused (a budget): the pending tombstone denies access
  // immediately, and mp-api asks again to finish the scrub. A repeat after a committed scrub
  // that finds nothing left to change writes nothing and keeps the event log (deleteAccount, `repeat`).
  accountDeleted(userId: string, now: number): RoomApplied {
    const sql = this.#storage.sql
    const repeat = this.#storedAuthVersion(userId) === ROOM_ACCOUNT_DELETED_VERSION
    const forget = repeat
      ? undefined
      : () => {
        for (const row of sql.exec('delete from room_ticket_nonce where user_id = ?', userId)) void row
        this.#writeAuthVersion(userId, ROOM_ACCOUNT_DELETED_VERSION)
      }
    if (!this.#persistence.read()) {
      if (forget) this.#storage.transactionSync(forget)
      return { committed: true, error: null, events: [], acks: [] }
    }
    const applied = this.#apply({ type: 'account_deleted', userId, ...(repeat ? { repeat } : {}) }, now, forget)
    if (!applied.committed && !repeat) {
      for (const row of sql.exec('insert into room_account_auth (user_id, version) values (?, ?) on conflict (user_id) do update set version = excluded.version', userId, ROOM_ACCOUNT_DELETE_PENDING)) void row
    }
    return applied
  }

  isAccountDeleted(userId: string): boolean {
    return this.#authVersion(userId) === ROOM_ACCOUNT_DELETED_VERSION
  }

  // The highest authorization version the room saw for an account, or null.
  authVersion(userId: string): number | null {
    return this.#authVersion(userId)
  }

  // Versions mp-api reported for accounts of the room: the ones above what the room held are
  // stored, and returned (the hub closes the sockets of those accounts that hold an older ticket).
  // Nothing of the room state changes. A version below or equal to the stored one is ignored.
  raiseAuthVersions(versions: readonly RoomAuthVersion[]): RoomAuthVersion[] {
    const raised = versions.filter(({ userId, version }) => {
      const known = this.#authVersion(userId)
      return known == null || version > known
    })
    if (raised.length > 0) this.#storage.transactionSync(() => raised.forEach(({ userId, version }) => this.#writeAuthVersion(userId, version)))
    return raised
  }

  // What mp-api answered about accounts at `at`, brought into the room in one transaction: the
  // versions above what the room held, and the roles and bans of every answer that is not older
  // than the version the room holds (an `account_auth` input, only when it moves something:
  // roomAccountAuthChanges). An answer below the room's version is ignored whole: a newer ticket
  // or answer already said more. When the room cannot take the input (a budget), the versions are
  // still stored, so the sockets with older tickets still go.
  syncAuth(answers: readonly RoomAuthAnswer[], at: number, now: number): RoomAuthSynced {
    const state = this.#persistence.read()
    const current = answers.filter(({ userId, version }) => {
      const known = this.#authVersion(userId)
      return known !== ROOM_ACCOUNT_DELETED_VERSION && (known == null || version >= known)
    })
    const raised = current
      .filter(({ userId, version }) => {
        const known = this.#authVersion(userId)
        return known == null || version > known
      })
      .map(({ userId, version }) => ({ userId, version }))
    const writeVersions = () => raised.forEach(({ userId, version }) => this.#writeAuthVersion(userId, version))
    const accounts = state ? roomAccountAuthChanges(state, current.map(({ userId, isAdmin, isModerator, chatBan }) => ({ userId, isAdmin, isModerator, chatBan })), Math.min(at, now)) : []
    if (accounts.length > 0) {
      const applied = this.#apply({ type: 'account_auth', accounts, at: Math.min(at, now) }, now, writeVersions)
      if (applied.committed) return { raised, applied }
      if (raised.length > 0) this.#storage.transactionSync(writeVersions)
      return { raised, applied }
    }
    if (raised.length > 0) this.#storage.transactionSync(writeVersions)
    return { raised, applied: null }
  }

  #authVersion(userId: string): number | null {
    const version = this.#storedAuthVersion(userId)
    return version === ROOM_ACCOUNT_DELETE_PENDING ? ROOM_ACCOUNT_DELETED_VERSION : version
  }

  #storedAuthVersion(userId: string): number | null {
    for (const row of this.#storage.sql.exec('select version from room_account_auth where user_id = ?', userId)) return Number(row.version)
    return null
  }

  #writeAuthVersion(userId: string, version: number): void {
    const statement = 'insert into room_account_auth (user_id, version) values (?, ?) on conflict (user_id) do update set version = max(version, excluded.version)'
    for (const row of this.#storage.sql.exec(statement, userId, version)) void row
  }

  // Live nonces of the accounts without a seat: all of them, but the seats' (at most 64 accounts,
  // each a range of the (user_id, expires_at) index).
  #looseNonces(state: RoomState, now: number): number {
    const sql = this.#storage.sql
    const seated = [...new Set(state.seats.map((seat) => seat.userId).filter((id): id is string => id != null && roomSeatOfUser(state, id) != null))]
    let count = countRows(sql, 'select count(*) as n from room_ticket_nonce where expires_at > ?', now)
    for (const id of seated) count -= countRows(sql, 'select count(*) as n from room_ticket_nonce where user_id = ? and expires_at > ?', id, now)
    return count
  }

  // `alsoWrite` goes in the transaction that commits the input itself (never in the one of a time
  // step committed before it): refused, the input leaves nothing of it behind.
  #apply(input: RoomInput, now: number, alsoWrite?: () => void): RoomApplied {
    const state = this.#persistence.read()
    if (!state) return { committed: false, error: 'room-not-found', events: [], acks: refusedAcks(input, 'room-not-found') }
    const out = reduceRoom(state, input, now, this.#deps)
    const budget = baseBudget(input)
    const { refusal } = this.#store(out, now, budget, input.type, alsoWrite)
    if (!refusal) return { committed: true, error: null, events: out.events, acks: out.acks }
    if (budget === 'game' || refusal.part !== 'state') return this.#refused(refusal, input.type, input)
    // The input did not fit in what players may add. Two things in it may be the game's, with room
    // of their own. First, what time alone changed since the last input (the lobby's own start, a
    // sweep, a kickoff, the end of a round: the alarm had not run yet). Commit that step alone, as
    // the alarm would, then run the input again on what it left: a player who drops or comes back
    // at that moment is not refused for the size of the game's step.
    const step = reduceRoom(state, { type: 'alarm' }, now, this.#deps)
    const stepped = this.#store(step, now, 'game', 'alarm')
    const moved = !stepped.refusal && stepped.changed
    if (moved) this.#log({ level: 'warn', message: 'room-time-step-first', data: { input: input.type, op: input.type === 'cmd' ? input.op : null } })
    const before = moved ? step.state : state
    const again = moved ? reduceRoom(before, input, now, this.#deps) : out
    const events = moved ? step.events : []
    const acks = moved ? step.acks : []
    // Second, what a draft or round command itself changed of the game, now that time's part is
    // in `before`.
    const game = roomGameStep(input, before, again, now, this.#deps)
    // Neither (or time's step does not fit either): the refusal stands.
    const retried = moved || game ? this.#store(again, now, game ? 'game' : budget, input.type, alsoWrite) : { refusal, changed: false }
    if (!retried.refusal) return { committed: true, error: null, events: [...events, ...again.events], acks: [...acks, ...again.acks] }
    // A draft or round command the room accepted and that changes nothing of the game: its answer
    // is true of the room as it is, so it goes out, with nothing stored and no event of its own.
    // Refusing it would fail a client that resends its trace or its ready; storing it past the
    // ceiling would let a player grow the room with commands that are not steps of the game.
    if (!game && retried.refusal.part === 'state' && acceptedGameOp(input, again)) {
      return { committed: false, error: null, events, acks: [...acks, ...ownAcks(input, again)] }
    }
    const refused = this.#refused(retried.refusal, input.type, input)
    return { ...refused, events, acks: [...acks, ...refused.acks] }
  }

  // The time the alarm must fire next, or null when nothing waits. Never before `now`.
  nextAlarm(now: number): number | null {
    const times: number[] = []
    const deadline = this.#deadline(now)
    if (deadline != null) times.push(deadline)
    const wake = roomOutboxWakeAt(readRoomOutbox(this.#storage.sql), this.#inFlight)
    if (wake != null) {
      // Rows `deliver` would hold for a step of the game wait for it here too (asking for the
      // alarm at their own time would fire it again and again until that step), or for the end
      // of the longest stretch of holds, when that comes first.
      const due = Math.max(wake, now)
      const step = this.#gameDeadline(now)
      times.push(this.#heldForGame(due, step) ? Math.min(step!, Math.max(now, (this.#heldSince ?? due) + ROOM_DRAIN_HOLD_MAX_MS)) : due)
    }
    return times.length > 0 ? Math.min(...times) : null
  }

  #deadline(now: number): number | null {
    const state = this.#persistence.read()
    return state ? roomDeadline(state, now) : null
  }

  #gameDeadline(now: number): number | null {
    const state = this.#persistence.read()
    return state ? roomGameDeadline(state, now) : null
  }

  // A call that starts at `at` may still be on the wire ROOM_EFFECT_CALL_MS later. When the next
  // step of the game (a start, a sweep, a kickoff, the end of a round) falls inside that, the call
  // does not start: the alarm is one handler, and that step never waits for mp-api.
  #heldForGame(at: number, step: number | null): boolean {
    return step != null && at < step && at + ROOM_EFFECT_CALL_MS > step
  }

  // Whether the drain holds its next call at `now`. A stretch of holds starts with the first due
  // row held back and ends with the first call that goes out; past ROOM_DRAIN_HOLD_MAX_MS that
  // call goes out whatever the game's next step is.
  #holdsDrain(now: number): boolean {
    if (!this.#heldForGame(now, this.#gameDeadline(now))) {
      this.#heldSince = null
      return false
    }
    this.#heldSince ??= now
    if (now - this.#heldSince < ROOM_DRAIN_HOLD_MAX_MS) return true
    this.#log({ level: 'warn', message: 'drain-hold-limit', data: { heldMs: now - this.#heldSince } })
    this.#heldSince = null
    return false
  }

  // Expires and sends what is due, one row at a time (directory rows of one account must arrive
  // in order). Returns what the answers produced, for the sockets; `each` gets every one as soon
  // as it is committed, so an ack does not wait for the calls that come after it.
  async deliver(send: RoomSend, clock: () => number, each?: (applied: RoomApplied) => void): Promise<RoomApplied[]> {
    const applied: RoomApplied[] = []
    const done = (entry: RoomApplied) => {
      applied.push(entry)
      each?.(entry)
    }
    const start = clock()
    for (const row of readRoomOutbox(this.#storage.sql)) {
      if (row.expiresAt != null && row.expiresAt <= start && !this.#inFlight.has(row.id)) {
        this.#log({ level: 'error', message: 'effect-expired', data: { effectId: row.id, kind: row.kind, attempts: row.attempts } })
        const expired = this.#answer(row, { status: 'answered', ok: false, error: 'effect-expired' }, start)
        // The room could not take the answer (a budget): the row goes anyway, or its past
        // deadline would fire the alarm again at once. The command already answered effect-timeout.
        if (!expired.committed) this.#storage.transactionSync(() => deleteRoomOutbox(this.#storage.sql, row.id))
        done(expired)
      }
    }
    const due = deliverableRows(readRoomOutbox(this.#storage.sql), start, this.#inFlight)
    // Nothing is due: no stretch of holds goes on.
    if (due.length === 0) this.#heldSince = null
    for (const row of due) {
      const now = clock()
      // What is left stays due: `nextAlarm` brings the alarm back for it (at once, or at the
      // game's next step when that is what holds it).
      if (now - start >= ROOM_DRAIN_BUDGET_MS || this.#holdsDrain(now)) break
      // Read again: an input or another drain during an earlier await may have replaced, answered
      // or attempted it (an attempt moves its retry time past now).
      const claimed = this.#storage.transactionSync(() => claimRoomOutbox(this.#storage.sql, row.id, now))
      if (!claimed) continue
      this.#inFlight.add(row.id)
      let delivery: RoomDelivery
      try {
        delivery = roomDeliveryOf(await send(envelopeOf(claimed, this.#persistence.read()?.code ?? null)))
      } catch {
        delivery = { status: 'retry', error: 'send-failed' }
      } finally {
        this.#inFlight.delete(row.id)
      }
      done(this.#answer(claimed, delivery, clock()))
    }
    return applied
  }

  #answer(row: RoomOutboxRow, delivery: RoomDelivery, now: number): RoomApplied {
    const sql = this.#storage.sql
    if (delivery.status === 'retry') {
      this.#log({ level: 'warn', message: 'effect-retry', data: { effectId: row.id, kind: row.kind, attempts: row.attempts, error: errorClass(delivery.error) } })
      // A newer row of the same account (or room status) replaces this one now that it is off the wire.
      const superseded = row.coalesceKey != null && readRoomOutbox(sql).some((other) => other.coalesceKey === row.coalesceKey && other.id !== row.id)
      if (superseded) this.#storage.transactionSync(() => deleteRoomOutbox(sql, row.id))
      return { committed: superseded, error: null, events: [], acks: [] }
    }
    const state = this.#persistence.read()
    if (!state) {
      this.#storage.transactionSync(() => deleteRoomOutbox(sql, row.id))
      return { committed: true, error: null, events: [], acks: [] }
    }
    const input: RoomInput = { type: 'effect_result', effectId: row.id, ok: delivery.ok, error: delivery.error, result: delivery.result }
    // Refused here (a budget), the row stays and is sent again at its next retry: mp-api
    // deduplicates by the id, and the room applies the answer once it fits.
    const out = reduceRoom(state, input, now, this.#deps)
    const { refusal } = this.#store(out, now, 'game', 'effect_result', () => deleteRoomOutbox(sql, row.id))
    return refusal ? this.#refused(refusal, 'effect_result', input) : { committed: true, error: null, events: out.events, acks: out.acks }
  }

  // Steps 3 and 4 for one reducer output: the state rows and the outbox rows in one transaction,
  // then the reducer's log lines. `refusal`: the budget that refused it, with nothing stored.
  // `changed`: the output changed a stored row of the state.
  #store(out: RoomOutput, now: number, budget: RoomBudgetClass, kind: string, alsoWrite?: () => void): { refusal: RoomStoreBudgetError | null; changed: boolean } {
    const sql = this.#storage.sql
    let changed: boolean
    try {
      const inserts = out.effects.length > 0 ? planRoomOutbox(out.effects, countRoomOutboxChat(sql)) : []
      const write = inserts.length > 0 || alsoWrite
        ? () => {
          if (inserts.length > 0) insertRoomOutbox(sql, inserts, now, this.#inFlight)
          alsoWrite?.()
        }
        : undefined
      const { grewTo, crossedBudget, ...committed } = this.#persistence.commit(out.state, write, budget)
      changed = committed.changed
      if (grewTo != null) {
        const { ceiling, outsideLogCeiling } = this.#persistence
        const last = this.#ceilingLogged
        // The first time is the incident; the next ones are the same room moving on: one line when
        // this incarnation first moves the ceiling, then one per ROOM_CEILING_LOG_STEP_BYTES.
        if (crossedBudget || last == null || outsideLogCeiling == null || outsideLogCeiling - last >= ROOM_CEILING_LOG_STEP_BYTES) {
          this.#ceilingLogged = outsideLogCeiling
          this.#log({ level: crossedBudget ? 'error' : 'warn', message: 'room-grew-past-ceiling', data: { input: kind, bytes: grewTo, budget: ROOM_STATE_BYTES_BUDGET, ceiling, outsideLogCeiling } })
        }
      }
    } catch (error) {
      if (!(error instanceof RoomStoreBudgetError)) throw error
      return { refusal: error, changed: false }
    }
    for (const entry of out.logs) this.#log(entry)
    return { refusal: null, changed }
  }

  #refused(refusal: RoomStoreBudgetError, kind: string, input?: RoomInput): RoomApplied {
    const code: RoomRefusal = refusal.message === 'mp-room-outbox: too many chat effects waiting' ? 'effect-queue-full' : 'room-storage-full'
    const op = input?.type === 'cmd' ? input.op : null
    this.#log({ level: 'error', message: 'room-input-refused', data: { input: kind, op, error: code, part: refusal.part, bytes: refusal.bytes } })
    return { committed: false, error: code, events: [], acks: input ? refusedAcks(input, code) : [] }
  }
}
