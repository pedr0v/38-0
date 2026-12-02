// Pure reducer of a custom multiplayer room (issue #1, "Rules for DO code"; refactor plan, Phase 3).
//
// `reduceRoom(state, input, now, deps)` returns the next state, the events to push to every socket
// (in `seq` order), the acks for the sockets that sent commands, and the effects for the outbox.
// It never awaits and never reads a clock or a random source of its own: time comes in `now`, ids
// and the heavy pure computations come in `deps`. The Durable Object (Phase 3, 3/7) is the shell
// that stores the state, runs the alarm at `roomDeadline(state, now)` and delivers effects.
//
// It ports the lobby, the seats, presence, host transfer, the start of the draft, the round speed
// and the chat (send, report, moderation), then the draft (draft_ops, confirm_draft, the draft
// timeout) and the live rounds (kickoff, broadcast clock, ready, finish, results) from
// supabase/functions/multiplayer-room and its SQL. Only the Phase 4 op `live_draft_act` answers
// MP_UNSUPPORTED_OP_ERROR. Line references below are to that legacy code, so a reviewer can
// compare rule by rule.
//
// The engine stays outside: the draft replay (`verifyDraft`), the CPU squads (`buildAutoDrafts`)
// and the round builder (`buildLiveRound`) come in `deps`, run by the shell over the engine bundle
// and the replay pool of the room. The reducer owns the room's rules around them: who may act,
// when, the clocks, the ready majority and what each socket sees.
//
// Same module rules as protocol.ts: relative imports with `.ts`, type-only imports for types, no
// runtime-specific API, no dependency. `structuredClone` exists in every runtime this runs in.
import {
  MP_DRAFT_OPS_MAX,
  MP_UNSUPPORTED_OP_ERROR,
  type MpChatModerateArgs,
  type MpChatReportReason,
  type MpCmdArgs,
  type MpDraftOp,
  type MpEventType,
  type MpLiveSpeed,
  type MpNameResetKind,
  type MpOp,
  type MpSnapshot,
} from './protocol.ts'
import {
  publicRoomGiftEvents,
  ROOM_GIFT_EVENT_LIMIT,
  ROOM_GIFT_UNKNOWN_NAME,
  roomGiftSeatNames,
  type PublicRoomGiftEvent,
  type RoomGiftTier,
} from '../roomGiftEvents.ts'
import { multiplayerDraftSweepAfterMs } from '../multiplayerDraftDeadline.ts'

// ---------------------------------------------------------------------------------------------
// Constants. Each one repeats a legacy value; tests/mp-core-room.test.ts and tests/mp-core-room-rounds.test.ts pin the source lines.
// ---------------------------------------------------------------------------------------------

// LOBBY_READY_PRESENCE_MS, multiplayer-room/index.ts:444: "online" for the lobby readiness and start.
export const ROOM_LOBBY_ONLINE_MS = 90 * 1000
// PRESENCE_TIMEOUT_MS, index.ts:443: a seat not seen for this long is stale. A stale lobby seat
// leaves; a started room with no fresh human ends (reconcile, migration 0106).
export const ROOM_STALE_MS = 3 * 60 * 1000
// IDLE_EVICTION_MS, index.ts:445: an idle seat goes stale after this long.
export const ROOM_IDLE_EVICTION_MS = 10 * 60 * 1000
// DEFAULT_LOBBY_TIMEOUT_MS, index.ts:446: after lobbyReadyAt + this, the draft starts without the host.
export const ROOM_LOBBY_TIMEOUT_MS = 5 * 60 * 1000
// HOST_RETURN_GRACE_MS, index.ts:451 (and `interval '2 minutes'`, migration 0106:222).
export const ROOM_HOST_RETURN_GRACE_MS = 2 * 60 * 1000
// MIN_MULTIPLAYER_HUMANS, index.ts:479.
export const ROOM_MIN_HUMANS = 2
// The hard lifetime of a room (issue #1, "Timers": start + 6 h). Today the prune cron finishes a
// room idle for 6 hours (migration 0202:393-475).
export const ROOM_LIFETIME_MS = 6 * 60 * 60 * 1000
// When an automatic step fails (no pool loaded, no auto drafts, no round built), the next try
// waits this long: the lobby start, the draft timeout sweep and the round kickoff.
export const ROOM_AUTO_START_RETRY_MS = 30 * 1000
// The idle beat (migration 0202:103-108): an idle client keeps beating with last_seen = now - 91 s,
// or now - 181 s once idle for 10 min. A socket that closes while idle keeps that much of a seat.
export const ROOM_IDLE_BEAT_LAG_MS = 91 * 1000
export const ROOM_IDLE_EVICTED_BEAT_LAG_MS = 181 * 1000

// DEFAULT_DRAFT_TIMEOUT_MS, index.ts:448: the draft deadline the players see, startedAt + this.
// At zero the app of a player who is in the room completes the XI and confirms it by itself.
export const ROOM_DRAFT_TIMEOUT_MS = 3 * 60 * 1000
// draftExpired, index.ts:1825-1830: after startedAt + this, the seats that did not confirm leave
// and CPUs take their slots (finalizeExpiredDraft, index.ts:2221-2280). It is the deadline plus
// the grace for that confirmation (multiplayerDraftDeadline.ts), the same value the legacy code
// waits; these rooms have no live draft, which would get none.
export const ROOM_DRAFT_SWEEP_MS = multiplayerDraftSweepAfterMs(ROOM_DRAFT_TIMEOUT_MS, false)
// DEFAULT_ROUND_START_TIMEOUT_MS, index.ts:448: a ready room kicks the next round off after this
// (roundStartExpired, multiplayerRoomSession.ts:148-153); the host may start it earlier.
export const ROOM_ROUND_START_TIMEOUT_MS = 20 * 1000
// DEFAULT_ROUND_READY_TIMEOUT_MS, index.ts:449: this long after the broadcast every confirmed
// human counts as ready (liveReadyExpired, multiplayerRoomSession.ts:214-221).
export const ROOM_ROUND_READY_TIMEOUT_MS = 20 * 1000
// DEFAULT_LIVE_TICK_MS, index.ts:477: milliseconds per broadcast minute.
export const ROOM_LIVE_TICK_MS: Readonly<Record<MpLiveSpeed, number>> = { normal: 240, fast: 60 }
// PENALTY_KICK_BROADCAST_MINUTES, index.ts:478.
export const ROOM_PENALTY_KICK_MINUTES = 4
// The cap of a round's holdMs, index.ts:3825 and multiplayerRoomSession.ts:201.
export const ROOM_LIVE_HOLD_MAX_MS = 120_000

// The chat buffer of the room (issue #1, "Persistence": chat, last 200).
export const ROOM_CHAT_BUFFER_MAX = 200
// CHAT_HISTORY_LIMIT, index.ts:454: what a client gets when it opens the room.
export const ROOM_CHAT_HISTORY_MAX = 50
// multiplayer_chat_send_unbudgeted, migration 0237:134-140: at most 2 lines per seat in 10 s.
export const ROOM_CHAT_RATE_MAX = 2
export const ROOM_CHAT_RATE_WINDOW_MS = 10 * 1000
// CHAT_REPORT_CONTEXT_LIMIT, index.ts:455.
export const ROOM_REPORT_CONTEXT_MAX = 20
// CHAT_REPORT_RATE_LIMIT_MAX / _WINDOW_MS, index.ts:456-457. Per reporter; mp-api applies the same
// limit across rooms.
export const ROOM_REPORT_RATE_MAX = 10
export const ROOM_REPORT_RATE_WINDOW_MS = 60 * 60 * 1000
// multiplayer_chat_moderator_ban, migration 0161:172-196: the last 30 lines of the room and the
// last 10 of the target seat.
export const ROOM_MODERATION_ROOM_CONTEXT = 30
export const ROOM_MODERATION_TARGET_CONTEXT = 10

// The event log a reconnect can resume from (issue #1, "Protocol": the DO keeps the last 500).
export const ROOM_EVENT_LOG_MAX = 500
// Command ids kept for idempotency (issue #1, `cmd_ids`).
export const ROOM_CMD_IDS_MAX = 1000
// Reports kept to refuse a duplicate and to count the rate limit.
export const ROOM_REPORTS_MAX = 1000
// The event log is also bounded in bytes (JSON of the logged events): a client further behind
// gets a snapshot, as when it is more than ROOM_EVENT_LOG_MAX events behind. The byte bound
// leaves room for the live state at 64 seats and does not change the replay cursor contract.
export const ROOM_EVENT_LOG_BYTES_MAX = 128 * 1024
// A command that waits for an effect (report, moderation) answers `effect-timeout` after this
// long without an answer from mp-api; a late answer still updates the room, with no second ack.
export const ROOM_EFFECT_TIMEOUT_MS = 60 * 1000
// Commands of one account that may wait for an effect at the same time (`too-many-pending`).
export const ROOM_PENDING_PER_USER_MAX = 5
// Commands of the whole room whose effect has not answered, in time or after `effect-timeout`
// (`too-many-pending`). Such a command record is never dropped from `cmds` to make room for a new
// id: its late answer must still reach the room (a ban, a renamed account). The same number as the
// waiting chat effects the room's outbox holds (ROOM_OUTBOX_CHAT_MAX, workers/mp-rooms), which
// answers every one of them within its hour (mp-api's answer, or `effect-expired`).
export const ROOM_PENDING_ROOM_MAX = 64
// The places of ROOM_PENDING_ROOM_MAX a report never takes: kept for the moderation of the room
// (`chat_moderate`, `name_reset`, by the admin or a seated moderator). Any signed-in socket may
// report, with or without a seat, so with mp-api down (reports past `effect-timeout` hold their
// places for up to an hour, until `effect-expired`) reports of many accounts could otherwise fill
// the room and keep a moderator from banning or resetting for that hour. Reports wait in at most
// ROOM_PENDING_ROOM_MAX - ROOM_PENDING_MODERATION_RESERVE (48) places; moderation may take any free one.
export const ROOM_PENDING_MODERATION_RESERVE = 16
// An effect with no answer this long after its command is given up by the room: the outbox gave
// up on it after an hour (ROOM_OUTBOX_EXPIRY_MS) and its `effect-expired` did not land (a storage
// budget refused it). Without this a lost answer would hold a place of ROOM_PENDING_ROOM_MAX forever.
export const ROOM_PENDING_KEEP_MS = 2 * 60 * 60 * 1000
// The last unban of each account, to tell a ticket issued before it (whose ban is stale).
export const ROOM_CHAT_UNBANS_MAX = 256
// A ticket's `iat` is mp-api's clock and a reset's `at` is the room's: a ticket is newer than a
// reset only when its `iat` passes the reset by more than this. Up to it, mp-api's clock may run
// ahead of the room's and a ticket signed before the reset (with the old name) look newer. The
// bound is the one the ticket check already enforces (ROOM_TICKET_CLOCK_SKEW_MS, roomTicket.ts):
// with mp-api further ahead every fresh ticket is refused at join (`iat` past the room's clock plus
// it), so rooms would not work at all. A ticket inside the margin takes the reset name, even when
// the account chose a new name right after the reset: that one shows from the next ticket on.
export const ROOM_NAME_RESET_TICKET_MARGIN_MS = 60 * 1000
// A moderator's reset of an account's name is kept by account (RoomState.nameResets) for as long
// as a ticket not newer than it may still act in the room: such a ticket has an `iat` up to
// ROOM_NAME_RESET_TICKET_MARGIN_MS (60 s) past the reset and lives at most
// ROOM_TICKET_MAX_LIFETIME_MS (1 h) plus ROOM_TICKET_EXPIRY_GRACE_MS (60 s) after it (roomTicket.ts;
// the socket checks the deadline on every command). tests/mp-core-room.test.ts checks the sum.
export const ROOM_NAME_RESET_KEEP_MS = 65 * 60 * 1000
// Accounts with a kept reset, counting the resets still waiting for mp-api. A reset of another
// account past it is refused (`name-reset-rate-limited`): a kept one is never dropped early.
export const ROOM_NAME_RESETS_MAX = 64
// The gifts a room keeps: the newest ones, as many as a legacy room shows (ROOM_GIFT_EVENT_LIMIT,
// migration 0126; mp_room_gifts, 0254, reads the same number).
export const ROOM_GIFTS_MAX = ROOM_GIFT_EVENT_LIMIT
// A `gift_sync` sends one read to mp-api at most this often per room. One in between is answered ok
// and marks a read due at the end of the window, which the room sends by itself (its alarm), so a
// gift paid after the first read still shows when the payer's tab closed before asking again.
export const ROOM_GIFT_SYNC_MIN_MS = 10 * 1000
// Sizing target, not a runtime assertion. The real round builder tests World Cup 2026 (48)
// and Copa do Brasil (64), with all 80-op traces held at once and peaks across kickoff, live
// play, draft expiry and results. The largest composition is 995,985 UTF-8 JSON bytes: 3 of
// 64 confirm and 61 expire; full chat, event log (128 KiB), 1000 command ids, 1000 reports,
// 256 unbans, 64 name resets of 24-emoji names and ROOM_GIFTS_MAX gifts (no names: two account
// ids each) with a gift read waiting and the next one due, with ROOM_PENDING_ROOM_MAX of the 1000
// records waiting past effect-timeout for the largest pending effect (a name reset) and the real
// temporary chat-ban ack in the other 936 (+23 B each vs success). An answered record has no
// `pending` key.
// The measured reserve is 52,591 B; the fixture requires at least 50 KiB. This is not a bound
// on every possible mix of ack payloads, extra sockets or chat bans.
// Phase 3 (3/7) must cap/size those separately, persist hot lists and the effect outbox in their
// own rows (no whole-state rewrite), and measure storage, replay/snapshot and socket fan-out
// under load. The 48-player load gate does not reduce the room capacity of 64.
export const ROOM_STATE_BYTES_BUDGET = 1024 * 1024

// DEFAULT_FORMATION_ID and VALID_FORMATION_IDS, index.ts:480-483.
export const ROOM_DEFAULT_FORMATION_ID = '4-3-3'
export const ROOM_FORMATION_IDS: readonly string[] = ['4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4', '4-3-2-1', '5-3-2', '5-4-1', '3-4-3']

// The ops this reducer runs. `live_draft_act` (Phase 4) answers MP_UNSUPPORTED_OP_ERROR.
export const ROOM_SUPPORTED_OPS: ReadonlySet<MpOp> = new Set<MpOp>([
  'join_seat', 'leave', 'start_draft', 'draft_ops', 'confirm_draft', 'set_speed', 'ready', 'chat_send', 'chat_report',
  'chat_moderate', 'name_reset', 'gift_sync', 'presence', 'resync',
])

// ---------------------------------------------------------------------------------------------
// State. Plain JSON: the shell stores it as it is. Times are epoch milliseconds.
// ---------------------------------------------------------------------------------------------

export type RoomStatus = 'lobby' | 'drafting' | 'ready' | 'live' | 'finished'
// draft_status, migration 0014:34.
export type RoomSeatStatus = 'joined' | 'drafting' | 'confirmed' | 'left'
// One XI row as the draft builder makes it ({pos, name, overall, ...}). Opaque here.
export type RoomXiEntry = Record<string, unknown>
export type RoomDisplayNames = Record<string, string>

export interface RoomSeat {
  id: string
  slot: number
  userId: string | null
  // The public moderation key of the account (sha256 of '38-0:moderation:' + user id), computed by
  // the shell before the reducer runs, as the snapshot's `user_key` (index.ts:877-893).
  userKey: string | null
  isCpu: boolean
  displayName: string
  displayNames: RoomDisplayNames | null
  formationId: string
  // Taken from the ticket at join, as the legacy seat keeps them (index.ts:1671-1703).
  isMember: boolean
  isAdmin: boolean
  isModerator: boolean
  draftStatus: RoomSeatStatus
  picksCount: number
  average: number | null
  xi: RoomXiEntry[] | null
  // The seat's draft trace (draft_ops), never sent to another seat. CPUs have none.
  draftOps: MpDraftOp[]
  confirmedAt: number | null
  joinedAt: number
  lastSeenAt: number
  // A human seat a CPU took over after its player gave it up (leave): the account it was, so the
  // deletion of that account still finds the seat that keeps its name. Absent on every other seat.
  formerUserId?: string
}

// An open socket. Spectators have no user. `idleSince` is when the socket reported idle.
export interface RoomConnection {
  socketId: string
  userId: string | null
  idleSince: number | null
}

export interface RoomChatLine {
  id: string
  seatId: string
  // Never leaves the server; reports and moderation effects carry it.
  authorUserId: string | null
  authorUserKey: string | null
  displayName: string
  isMember: boolean
  body: string
  createdAt: number
  clientMessageId: string
}

// A chat ban of an account: `until` null is permanent. `at`: how new the room's knowledge of it
// is (epoch ms): when mp-api answered the ban, the issue time of the ticket that carried it, or
// the time an account state was read (`account_auth`). A state read before it cannot lift it.
export interface RoomChatBan {
  userId: string
  until: number | null
  at: number
}

// When the room learned that an account's ban was lifted (an unban answered by mp-api, or a
// `chat_ban` input with no ban).
export interface RoomChatUnban {
  userId: string
  at: number
}

// A moderator's reset of an account's name, as mp-api answered it at `at` (epoch ms). A ticket
// issued before it carries the old name: a join with it, in any seat, takes this name instead
// (applyIdentity). Kept by account, not by seat: the account may come back in a new seat (its slot
// was taken, or a lower one was free). Dropped ROOM_NAME_RESET_KEEP_MS after `at`.
export interface RoomNameReset {
  userId: string
  displayName: string
  at: number
}

// A gift paid in this room (a membership for another player, over Woovi PIX), as mp-api read it from
// Postgres (mp_room_gifts, migration 0254; the Edge Function of the payment recorded it,
// _shared/roomGift.ts). The accounts never leave the server: a snapshot shows the names they have
// in the room (roomGiftNotices). No name is kept here. An account is null once deleted.
export interface RoomGift {
  // md5 of the payment's grant key: the id of the legacy notice (0238).
  id: string
  // When Postgres recorded it (epoch ms).
  at: number
  payerUserId: string | null
  recipientUserId: string | null
  tier: RoomGiftTier
}

// The last read of the gifts this room asked mp-api for (`gift_sync`): when it went out, the id of
// its effect until mp-api answers it, and when the next read is due when a `gift_sync` came inside
// the window (absent when none is: the rows of a room from before it have no key).
export interface RoomGiftSync {
  effectId: string | null
  at: number
  dueAt?: number
}

export interface RoomReport {
  reporterUserId: string
  messageId: string
  at: number
}

export interface RoomSettings {
  roundSpeed: MpLiveSpeed
  stars: boolean
  playStyle: 'defensive' | 'offensive' | null
  encyclopedia: boolean
  memberRoom: boolean
}

export interface RoomAckRecord {
  ok: boolean
  error?: string
  result?: Record<string, unknown>
  // A chat_send keeps only the id of its line: a repeated id rebuilds the answer from the buffer
  // (the full line in every cached ack was most of the state's bytes).
  chatLineId?: string
}

// A command whose answer waits for an effect (a report, a moderation or a name reset that mp-api
// applies).
export interface RoomPendingEffect {
  effectId: string
  kind: 'chat_report' | 'chat_moderate' | 'name_reset'
  // chat_report: the reported line. chat_moderate: the target account and the action.
  messageId: string | null
  targetUserId: string | null
  action: 'ban' | 'unban' | null
  // What the moderator asked, for a ban answer without a valid `bannedUntil`.
  banHours: number | null
  permanent: boolean
  // name_reset: which name. Absent on the other kinds.
  resetKind?: MpNameResetKind
}

export interface RoomCmdRecord {
  id: string
  userId: string | null
  socketId: string
  at: number
  // Null while the effect of `pending` has not answered.
  ack: RoomAckRecord | null
  // The effect the command waits for, until it answers (also after `effect-timeout`). Absent once
  // answered, or for a command with no effect: 1000 records without the key keep the state small.
  pending?: RoomPendingEffect
}

export interface RoomLoggedEvent {
  seq: number
  event: MpEventType
  data: Record<string, unknown>
  at: number
}

// `complete`: the last round was played and the results went to mp-api.
export type RoomFinishReason = 'abandoned' | 'lifetime' | 'complete'

// The round on the air, or the last one played. `state` is the builder's live_state (the shape the
// renderers read) without the two fields the room keeps apart: the ready set and the points.
export interface RoomLive {
  round: number
  // The kickoff: the broadcast clock starts here (live_state.createdAt).
  startedAt: number
  // The broadcast length: its minutes times the tick of the speed, plus holdMs
  // (liveBroadcastTiming, multiplayerRoomSession.ts:176-203).
  durationMs: number
  state: Record<string, unknown>
  // Seat ids, sorted (merge_multiplayer_live_ready, migration 0036:655-696).
  ready: string[]
  // The round_played effect went out (once per round).
  played: boolean
}

// The results of a finished room: the room_results effect, then the points mp-api answered.
export interface RoomResults {
  effectId: string
  // rankingPointsByPlayerId (index.ts:1905-1977): seat id -> points. Null until mp-api answers.
  points: Record<string, number> | null
}

export interface RoomState {
  v: 1
  id: string
  code: string
  visibility: 'public' | 'private'
  competition: string
  league: string
  mode: string
  capacity: number
  seed: number
  engineVersion: number
  creatorUserId: string
  createdAt: number
  updatedAt: number
  status: RoomStatus
  hostSeatId: string | null
  hostReassignedAt: number | null
  lobbyReadyAt: number | null
  // The next automatic step of this status (lobby start, draft sweep, kickoff) waits until this
  // after a failure.
  autoStartRetryAt: number | null
  startedAt: number | null
  finishedAt: number | null
  finishReason: RoomFinishReason | null
  // current_round: the round on the air (live) or the last one played (ready, finished).
  currentRound: number
  // When the room went to `ready` (the end of the draft or of a round): the round start timer.
  roundReadyAt: number | null
  live: RoomLive | null
  // replay_pool_hash (index.ts:3259): the pool the draft started on, from buildAutoDrafts.
  replayPoolHash: string | null
  results: RoomResults | null
  settings: RoomSettings
  seats: RoomSeat[]
  connections: RoomConnection[]
  chat: RoomChatLine[]
  chatBans: RoomChatBan[]
  chatUnbans: RoomChatUnban[]
  nameResets: RoomNameReset[]
  // Oldest first, at most ROOM_GIFTS_MAX.
  gifts: RoomGift[]
  // Absent in a room stored before gifts existed: read as null.
  giftSync: RoomGiftSync | null
  reports: RoomReport[]
  seq: number
  events: RoomLoggedEvent[]
  // JSON bytes of `events`, kept with the log.
  eventBytes: number
  cmds: RoomCmdRecord[]
  effectSeq: number
}

// ---------------------------------------------------------------------------------------------
// Inputs, outputs, effects and dependencies.
// ---------------------------------------------------------------------------------------------

// Who sent an input, as the shell read it from the checked ticket. A spectator without a ticket
// has `userId: null` and nothing else. mp-api decides every claim when it issues the ticket.
export interface RoomActor {
  socketId: string
  userId: string | null
  userKey: string | null
  displayName: string | null
  isMember: boolean
  isAdmin: boolean
  isModerator: boolean
  // The account's chat ban when the ticket was issued: null when there is none.
  chatBan: { until: number | null } | null
  // When mp-api issued the ticket (epoch ms), null when unknown. A ban in a ticket issued before
  // the room's last unban of that account is stale and ignored.
  ticketIssuedAt: number | null
  // The formation the player chose before joining. The protocol's join_seat has no arguments;
  // the ticket request carries it (mp-api room routes, Phase 3 4/7).
  formationId?: string | null
}

export type RoomCmdInput = {
  [O in MpOp]: { type: 'cmd'; actor: RoomActor; id: string; op: O; args: MpCmdArgs[O] }
}[MpOp]

export type RoomInput =
  | { type: 'connect'; actor: RoomActor }
  | { type: 'disconnect'; socketId: string }
  | RoomCmdInput
  | { type: 'alarm' }
  // An effect answered (mp-api). A chat_moderate ban answers `result.bannedUntil`: epoch ms or an
  // ISO time, null for a permanent ban. Missing or anything else: the room keeps what was asked
  // (banHours from now, or permanent). A room_results answers `result.rankingPointsByPlayerId`.
  | { type: 'effect_result'; effectId: string; ok: boolean; error?: string; result?: Record<string, unknown> }
  // mp-api changed the chat ban of an account (an admin ban from another room or the dashboard).
  | { type: 'chat_ban'; userId: string; ban: { until: number | null } | null }
  // What mp-api says the roles and the chat ban of accounts are, read at `at` (epoch ms): the
  // answer of RoomDO's check with mp-api, or a ticket that raised the account's authorization
  // version (`at` its issue time). The shell builds it, never a client. See roomAccountAuthChanges.
  | { type: 'account_auth'; accounts: RoomAccountState[]; at: number }
  // The account was deleted (mp-api, from the deletion queue Postgres fills when an account goes).
  // The shell builds it from the RPC of RoomDO, never a client. See deleteAccount.
  // `repeat`: the shell already took a deletion of this account (its tombstone is there).
  | { type: 'account_deleted'; userId: string; repeat?: boolean }

// The roles and the chat ban of an account, as mp-api read them.
export interface RoomAccountState {
  userId: string
  isAdmin: boolean
  isModerator: boolean
  chatBan: { until: number | null } | null
}

export interface RoomAckOut {
  socketId: string
  id: string
  ok: boolean
  error?: string
  result?: Record<string, unknown>
}

export interface RoomChatContextLine {
  display_name: string
  body: string
  created_at: string
}

export type RoomEffect =
  // A seat was taken or given back: the members table of the directory (issue #1).
  | { id: string; kind: 'seat_claimed' | 'seat_released'; roomId: string; userId: string; seatId: string }
  // The room changed status: the directory row (human count and lifecycle times).
  | { id: string; kind: 'room_status'; roomId: string; status: RoomStatus; humanCount: number; at: number; reason: RoomFinishReason | null }
  // report_chat_message, index.ts:4271-4354. mp-api writes multiplayer_chat_reports.
  | {
    id: string
    kind: 'chat_report'
    roomId: string
    roomCode: string
    reporterUserId: string
    reason: MpChatReportReason
    reasonDetail: string | null
    message: { id: string; seatId: string; authorUserId: string | null; displayName: string; body: string; createdAt: number }
    context: RoomChatContextLine[]
  }
  // The moderator and admin ban path of the refactor plan, section 3.3. mp-api checks the moderator
  // row and the protected targets again, writes the ban and the log, and resolves e-mails and names
  // itself (it ignores any it would get from here; none are sent).
  | {
    id: string
    kind: 'chat_moderate'
    roomId: string
    roomCode: string
    actorUserId: string
    actorRole: 'admin' | 'moderator'
    targetUserId: string
    targetSeatId: string
    // When the room took the command (epoch ms). mp-api orders the decisions about one account by it,
    // whatever room or dashboard took them, and a ban runs from it (0248, mp_room_chat_moderate).
    at: number
    action: 'ban' | 'unban'
    banHours: number | null
    permanent: boolean
    reason: string | null
    context: (RoomChatContextLine & { is_target: boolean })[]
  }
  // The name reset of a moderator or the admin (admin_reset_name of a legacy room, migration 0234).
  // mp-api checks the role, the seat and the protected targets again in Postgres, applies the reset
  // and answers the new name of a `display_name` reset (0253, mp_room_name_reset).
  | {
    id: string
    kind: 'name_reset'
    roomId: string
    roomCode: string
    actorUserId: string
    actorRole: 'admin' | 'moderator'
    targetUserId: string
    targetSeatId: string
    // When the room took the command (epoch ms): mp-api refuses one outside the outbox's life.
    at: number
    resetKind: MpNameResetKind
  }
  // A seated player asked for the gifts paid in this room (`gift_sync`). mp-api reads them
  // (mp_room_gifts, 0254) and answers `result.gifts`; nothing is written.
  | { id: string; kind: 'gift_sync'; roomId: string; roomCode: string }
  // A round's broadcast ended: mp-api writes its head-to-head rows (persistMultiplayerHeadToHead,
  // index.ts:2156-2186, upsert on room, round and fixture). Only with two humans or more.
  | {
    id: string
    kind: 'round_played'
    roomId: string
    competition: string
    engineVersion: number
    round: number
    players: RoomResultPlayer[]
    liveState: Record<string, unknown>
  }
  // The last round ended: mp-api builds the result rows and settles the room
  // (persistMultiplayerResults, index.ts:1988-2040; buildMultiplayerResultRows,
  // _shared/multiplayerResultRows.ts:245-293) and answers `rankingPointsByPlayerId`.
  | {
    id: string
    kind: 'room_results'
    roomId: string
    roomCode: string
    competition: string
    league: string
    mode: string
    visibility: 'public' | 'private'
    engineVersion: number
    createdAt: number
    startedAt: number | null
    finishedAt: number
    settings: { stars: boolean; encyclopedia: boolean }
    players: RoomResultPlayer[]
    liveState: Record<string, unknown>
  }

// A human seat in a result or head-to-head effect (resultHumanPlayers, multiplayerResultRows.ts:86-93:
// not a CPU, confirmed, with an account). mp-api computes the public user key itself.
export interface RoomResultPlayer {
  seatId: string
  userId: string
  displayName: string
  isMember: boolean
  average: number | null
  slot: number
}

// What the shell writes to its log: the reasons of a refusal or a fail-open, as the legacy
// console.warn lines did. Seat ids only, never an account id.
export interface RoomLog {
  level: 'info' | 'warn' | 'error'
  message: string
  data: Record<string, unknown>
}

export interface RoomOutput {
  state: RoomState
  events: RoomLoggedEvent[]
  acks: RoomAckOut[]
  effects: RoomEffect[]
  logs: RoomLog[]
}

// What the draft builder needs (EB:107-113 buildAuthoritativeMultiplayerAutoDrafts; spec in the PR).
export interface RoomAutoDraftInput {
  room: {
    seed: number
    capacity: number
    competition: string
    league: string
    mode: string
    engineVersion: number
    stars: boolean
  }
  // The seats that stay human, sorted by slot.
  humans: { seatId: string; slot: number; displayName: string; formationId: string }[]
}

export interface RoomAutoDraft {
  xi: RoomXiEntry[]
  average: number
  displayName: string
  displayNames: RoomDisplayNames | null
}

// One draft per slot 1..capacity: the human slots get their fallback XI, the others a CPU squad.
// `poolHash` is the content hash of the replay pool the drafts came from (replay_pool_hash).
export type RoomAutoDraftResult =
  | { ok: true; bySlot: Record<number, RoomAutoDraft>; poolHash?: string | null }
  | { ok: false; error: string }

// What the draft replay needs (verifyMultiplayerDraftTrace, EB:115-175, and judgeOnRecordedPool,
// replayPoolHash.ts:45-54), as today's confirmDraft hands it: the whole trace and the XI of the
// confirm, and the trace the room stored from draft_ops, which must be a prefix of it. A match
// gives the XI the server computed.
export interface RoomDraftVerifyInput {
  room: {
    seed: number
    competition: string
    league: string
    mode: string
    engineVersion: number
    stars: boolean
    // The pool the draft started on: a mismatch on another pool is indeterminate, never a refusal.
    replayPoolHash: string | null
  }
  seat: { seatId: string; slot: number; formationId: string }
  // The confirm's trace and XI (MpConfirmDraftArgs).
  trace: MpDraftOp[]
  xi: RoomXiEntry[]
  // The seat's trace as draft_ops stored it.
  storedOps: MpDraftOp[]
  // is_member frozen on the seat (index.ts:3543): one more re-roll.
  paidEntitled: boolean
}

// `mismatch` is the only refusal: a complete, deterministic proof that the trace is not a draft
// of this seat. Anything the shell cannot decide (no pool, another engine, an exception) is
// `indeterminate` (fail-open): the seat confirms with the confirm's XI, cleaned by the shell
// (`xi`, safeXI as today), or else with the fallback XI it got at the start.
export type RoomDraftVerdict =
  | { verdict: 'match'; xi: RoomXiEntry[] }
  | { verdict: 'mismatch'; reason: string }
  | { verdict: 'indeterminate'; reason: string; xi?: RoomXiEntry[] | null }

// What the round builder needs (advanceLiveRound, index.ts): the shell (buildRoomLiveRound,
// _shared/multiplayerLiveRound.ts, the round shell the legacy runtime runs too) maps it to the
// legacy rows, runs buildAuthoritativeMultiplayerLiveRound (EB:86-92), cleanLiveState and
// maybeCompleteRoundRobinLiveState, and returns the live_state. The reducer stamps createdAt,
// speed, engineVersion and an empty ready set on it.
export interface RoomLiveRoundInput {
  room: {
    id: string
    seed: number
    capacity: number
    competition: string
    league: string
    mode: string
    engineVersion: number
    stars: boolean
    playStyle: 'defensive' | 'offensive' | null
    // The round already played: the next one is currentRound + 1.
    currentRound: number
    // The previous round's live_state as the clients see it, or null before round 1.
    liveState: Record<string, unknown> | null
  }
  // Every seat, by slot: the builder plays the confirmed ones with an XI.
  players: {
    id: string
    slot: number
    displayName: string
    displayNames: RoomDisplayNames | null
    draftStatus: RoomSeatStatus
    isCpu: boolean
    xi: RoomXiEntry[] | null
    average: number | null
    formationId: string
  }[]
  speed: MpLiveSpeed
}

export type RoomLiveRoundResult = { ok: true; liveState: Record<string, unknown> } | { ok: false; error: string }

export interface RoomDeps {
  // A new UUID (crypto.randomUUID in the Durable Object, a counter in tests).
  newId(): string
  // False when the body has an abuse term (isProfaneDisplayName, _shared/profanity.ts:326).
  chatTextAllowed(body: string): boolean
  // Synchronous: the shell loads the replay pool before it can deliver an input that starts the
  // draft or sweeps it, and answers { ok: false, error: 'draft-verifier-unavailable' } when it has none.
  buildAutoDrafts(input: RoomAutoDraftInput): RoomAutoDraftResult
  // Synchronous too: without a pool the shell answers indeterminate (fail-open), as index.ts:3545-3552.
  verifyDraft(input: RoomDraftVerifyInput): RoomDraftVerdict
  buildLiveRound(input: RoomLiveRoundInput): RoomLiveRoundResult
}

// Whether an input of this room can still draw from the replay pool: the start of the draft
// (buildAutoDrafts, in the lobby), and in the draft the replay of a confirm (verifyDraft) and the
// sweep of an expired draft (buildAutoDrafts). From `ready` on every seat has its XI and neither
// is called again. The shell reads the pool before an input of such a room, and may let it go
// after (workers/mp-rooms/src/roomPools.ts).
export function roomNeedsReplayPool(state: RoomState): boolean {
  return state.status === 'lobby' || state.status === 'drafting'
}

export interface RoomInit {
  id: string
  code: string
  visibility: 'public' | 'private'
  competition: string
  league: string
  mode: string
  capacity: number
  seed: number
  engineVersion: number
  settings: Partial<RoomSettings>
  // The creator, who takes the first seat and the host.
  creator: RoomActor
}

// ---------------------------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// An account id as the room keeps one (lower case): what an `account_deleted` input must carry. The
// shell checks it before it writes anything for the account (RoomDO.accountDeleted).
export function isRoomAccountId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

function iso(ms: number | null): string | null {
  return ms == null ? null : new Date(ms).toISOString()
}

// UTF-8 bytes of a string (what the shell stores), without a runtime API.
function utf8Bytes(text: string): number {
  let bytes = 0
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    if (unit < 0x80) bytes += 1
    else if (unit < 0x800) bytes += 2
    else if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < text.length && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      index += 1
    } else bytes += 3
  }
  return bytes
}

function loggedBytes(event: RoomLoggedEvent): number {
  return utf8Bytes(JSON.stringify(event))
}

function cleanFormation(value: unknown): string | null {
  return typeof value === 'string' && ROOM_FORMATION_IDS.includes(value) ? value : null
}

function seatName(actor: RoomActor): string {
  const name = (actor.displayName ?? '').replace(/\s+/g, ' ').trim()
  // cleanName, _shared/multiplayerResultRows.ts:69-71: the fallback of an empty name.
  return name ? Array.from(name).slice(0, 24).join('') : 'Jogador'
}

function activeHuman(seat: RoomSeat): boolean {
  return !seat.isCpu && seat.draftStatus !== 'left' && seat.userId != null
}

function bySlot(a: RoomSeat, b: RoomSeat): number {
  return a.slot - b.slot || a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

// ---------------------------------------------------------------------------------------------
// Presence. An open socket is presence (issue #1, "Presence"). A closed socket keeps the seat for
// the same windows the heartbeat gave it: online 90 s, stale after 3 min, so a short reconnect
// changes nothing. An idle report keeps the seat but takes it out of "online", as the idle beat
// does today (now - 91 s, migration 0202:105-109); after 10 min of idle the seat is stale.
// ---------------------------------------------------------------------------------------------

export type RoomPresence = 'online' | 'away' | 'stale'

function userConnections(state: RoomState, userId: string | null): RoomConnection[] {
  return userId == null ? [] : state.connections.filter((connection) => connection.userId === userId)
}

// The most recent idle start of a user whose every socket is idle, or null.
function userIdleSince(connections: RoomConnection[]): number | null {
  if (connections.length === 0 || connections.some((connection) => connection.idleSince == null)) return null
  return Math.max(...connections.map((connection) => connection.idleSince as number))
}

export function seatPresence(state: RoomState, seat: RoomSeat, now: number): RoomPresence {
  const connections = userConnections(state, seat.userId)
  if (connections.length > 0) {
    const idleSince = userIdleSince(connections)
    if (idleSince == null) return 'online'
    return now - idleSince >= ROOM_IDLE_EVICTION_MS ? 'stale' : 'away'
  }
  const since = now - seat.lastSeenAt
  return since < ROOM_LOBBY_ONLINE_MS ? 'online' : since < ROOM_STALE_MS ? 'away' : 'stale'
}

// ---------------------------------------------------------------------------------------------
// Views. The shapes are today's snapshot rows (index.ts:459-460, shapeSnapshot :1175-1199), so the
// renderers stay the same. Never sent: user ids, tokens, client message ids, draft ops of others.
// ---------------------------------------------------------------------------------------------

// The live_state the clients read: the builder's state, the ready set and, once mp-api answered,
// the points of the finished room.
function liveView(state: RoomState): Record<string, unknown> | null {
  const live = state.live
  if (!live) return null
  const view: Record<string, unknown> = { ...live.state, readyPlayerIds: [...live.ready] }
  if (state.results?.points) view.rankingPointsByPlayerId = { ...state.results.points }
  return view
}

// `withLive`: the snapshot carries live_state; the room event never does (a client keeps the one
// of the `round` event and applies `ready` and `points` to it), so a status change does not send
// a whole round again.
function roomView(state: RoomState, withLive: boolean): Record<string, unknown> {
  const settings: Record<string, unknown> = { roundSpeed: state.settings.roundSpeed }
  if (state.settings.stars) settings.stars = true
  if (state.settings.playStyle) settings.playStyle = state.settings.playStyle
  if (state.settings.encyclopedia) settings.encyclopedia = true
  if (state.settings.memberRoom) settings.memberRoom = true
  if (state.lobbyReadyAt != null) settings.lobbyReadyAt = iso(state.lobbyReadyAt)
  if (state.hostReassignedAt != null) settings.hostReassignedAt = iso(state.hostReassignedAt)
  const room: Record<string, unknown> = {
    id: state.id,
    code: state.code,
    visibility: state.visibility,
    competition: state.competition,
    league: state.league,
    mode: state.mode,
    capacity: state.capacity,
    status: state.status,
    seed: state.seed,
    engine_version: state.engineVersion,
    host_player_id: state.hostSeatId,
    current_round: state.currentRound,
    settings,
    created_at: iso(state.createdAt),
    updated_at: iso(state.updatedAt),
    started_at: iso(state.startedAt),
  }
  if (withLive) room.live_state = liveView(state)
  return room
}

// `viewerSeatId`: the seat that sees its own XI while the draft runs (redactDraftSnapshot,
// index.ts:1205-1220). Null for spectators and for events, which every socket gets.
function seatView(state: RoomState, seat: RoomSeat, viewerSeatId: string | null, now: number): Record<string, unknown> {
  const hidden = state.status === 'drafting' && seat.id !== viewerSeatId
  const connections = userConnections(state, seat.userId)
  const idle = userIdleSince(connections) != null
  const view: Record<string, unknown> = {
    id: seat.id,
    room_id: state.id,
    user_key: seat.isCpu ? null : seat.userKey,
    slot_number: seat.slot,
    display_name: seat.displayName,
    display_names: seat.displayNames,
    formation_id: seat.formationId,
    is_cpu: seat.isCpu,
    is_member: seat.isMember,
    is_admin: seat.isAdmin,
    draft_status: seat.draftStatus,
    picks_count: seat.picksCount,
    average: hidden ? null : seat.average,
    xi: hidden ? null : seat.xi,
    confirmed_at: iso(seat.confirmedAt),
    joined_at: iso(seat.joinedAt),
    // A connected seat is seen now. The client transport reads `presence_connected` too.
    last_seen_at: iso(connections.length > 0 && !idle ? now : seat.lastSeenAt),
    presence_idle: idle,
    presence_connected: connections.length > 0,
  }
  // The viewer's own trace, so a reload resumes its draft (redactDraftSnapshot keeps the viewer's
  // draft_ops and deletes everyone else's).
  if (viewerSeatId != null && seat.id === viewerSeatId) view.draft_ops = seat.draftOps.map((op) => [...op])
  return view
}

// The current {room, players} for a socket: what `welcome` and `resync` carry.
export function roomSnapshot(state: RoomState, viewerSeatId: string | null, now: number): MpSnapshot {
  const room = roomView(state, true)
  // The gift notices, where a legacy snapshot has them (shapeSnapshot, index.ts). Events never carry
  // them in the room view: the `gift` event sends the list when it changes.
  const gifts = roomGiftNotices(state)
  if (gifts.length > 0) (room.settings as Record<string, unknown>).giftEvents = gifts
  return {
    room,
    players: [...state.seats].sort(bySlot).map((seat) => seatView(state, seat, viewerSeatId, now)),
  }
}

// The public notices of the room's gifts (publicRoomGiftEvents, the rules of the legacy snapshot):
// each account shows the name of its seat row (one it still holds first, then the newest), as a
// legacy room does. Where a legacy room falls back on the profile name (no seat row any more: a
// lobby slot another account took), this room takes the name of the account's newest line in the
// chat buffer, and 'Jogador' without one (also for a deleted account). A name reset renames the
// seats and the lines, so the notice follows.
export function roomGiftNotices(state: RoomState): PublicRoomGiftEvent[] {
  const gifts = state.gifts
  if (gifts.length === 0) return []
  const seated = roomGiftSeatNames(state.seats.map((seat) => ({
    auth_user_id: seat.userId,
    display_name: seat.displayName,
    is_cpu: seat.isCpu,
    draft_status: seat.draftStatus,
    joined_at: iso(seat.joinedAt),
  })))
  const wrote = new Map<string, string>()
  for (const line of state.chat) {
    if (line.authorUserId) wrote.set(line.authorUserId, line.displayName)
  }
  const events = gifts.map((gift) => ({
    id: gift.id,
    at: iso(gift.at),
    payerUserId: gift.payerUserId,
    recipientUserId: gift.recipientUserId,
    // Shown only for a side without an account (deleted).
    payerName: ROOM_GIFT_UNKNOWN_NAME,
    recipientName: ROOM_GIFT_UNKNOWN_NAME,
    tier: gift.tier,
  }))
  return publicRoomGiftEvents(events, (account) => seated.get(account) ?? wrote.get(account))
}

function giftRecipient(state: RoomState, userId: string | null): boolean {
  return userId != null && state.gifts.some((gift) => gift.recipientUserId === userId)
}

// The seat a socket's user holds (not left), for the welcome's role and the viewer of the snapshot.
export function roomSeatOfUser(state: RoomState, userId: string | null): RoomSeat | null {
  if (userId == null) return null
  const seats = state.seats.filter((seat) => activeHuman(seat) && seat.userId === userId).sort((a, b) => a.joinedAt - b.joinedAt)
  return seats[0] ?? null
}

// shapeChatMessage, index.ts:1734-1747.
function chatLineView(state: RoomState, line: RoomChatLine): Record<string, unknown> {
  return {
    id: line.id,
    room_id: state.id,
    player_id: line.seatId,
    author_user_key: line.authorUserKey,
    display_name: line.displayName,
    is_member: line.isMember,
    body: line.body,
    created_at: iso(line.createdAt),
  }
}

// The last 50 lines, oldest first: what a client reads when it opens the room (list_chat).
export function roomChatHistory(state: RoomState): Record<string, unknown>[] {
  return state.chat.slice(-ROOM_CHAT_HISTORY_MAX).map((line) => chatLineView(state, line))
}

// The events after `lastSeq`, or null when the log no longer holds them (or the client claims a
// sequence the room never reached): the client then needs a snapshot.
export function roomEventsSince(state: RoomState, lastSeq: number): RoomLoggedEvent[] | null {
  if (!Number.isSafeInteger(lastSeq) || lastSeq < 0 || lastSeq > state.seq) return null
  if (lastSeq === state.seq) return []
  const first = state.events[0]
  if (!first || first.seq > lastSeq + 1) return null
  return state.events.filter((event) => event.seq > lastSeq)
}

// ---------------------------------------------------------------------------------------------
// Deadlines. The shell sets its one alarm to this time (issue #1, "Timers"); the alarm input runs
// the same settle as every other input, so a repeated or early alarm does nothing.
// ---------------------------------------------------------------------------------------------

// The marks that are steps of the game: the lobby's own start, the draft sweep, a kickoff, and the
// end of a broadcast and of its ready window. They come at the game's own pace (minutes in the
// lobby and the draft, ROOM_ROUND_START_TIMEOUT_MS before a kickoff, a broadcast, then
// ROOM_ROUND_READY_TIMEOUT_MS): one or two at a time, never one per command or per seat.
function gameMarks(state: RoomState): number[] {
  const times: number[] = []
  if (state.status === 'lobby' && state.lobbyReadyAt != null) {
    times.push(Math.max(state.lobbyReadyAt + ROOM_LOBBY_TIMEOUT_MS, state.autoStartRetryAt ?? 0))
  }
  if (state.status === 'drafting' && state.startedAt != null) {
    times.push(Math.max(state.startedAt + ROOM_DRAFT_SWEEP_MS, state.autoStartRetryAt ?? 0))
  }
  if (state.status === 'ready' && state.roundReadyAt != null) {
    times.push(Math.max(state.roundReadyAt + ROOM_ROUND_START_TIMEOUT_MS, state.autoStartRetryAt ?? 0))
  }
  if (state.status === 'live' && state.live) {
    // The end of the broadcast (stale and idle seats count as ready) and of the ready window.
    const end = state.live.startedAt + state.live.durationMs
    times.push(end, end + ROOM_ROUND_READY_TIMEOUT_MS)
  }
  return times
}

// The next step of the game that time alone takes (gameMarks), or null. What the shell must never
// be late for: unlike the rest of roomDeadline (the timeout of a command that waits for mp-api, a
// stale or idle seat, the host's grace, the room's lifetime), where a few seconds change nothing,
// and where players choose when the marks fall.
export function roomGameDeadline(state: RoomState, now: number): number | null {
  const future = gameMarks(state).filter((time) => time > now)
  return future.length > 0 ? Math.min(...future) : null
}

export function roomDeadline(state: RoomState, now: number): number | null {
  // A command waiting for an effect times out in every status, a finished room included.
  const times: number[] = state.cmds.filter((record) => record.pending && !record.ack).map((record) => record.at + ROOM_EFFECT_TIMEOUT_MS)
  // A gift read due (giftSync) goes out in every status: a finished room still shows its gifts.
  if (state.giftSync?.dueAt != null) times.push(state.giftSync.dueAt)
  if (state.status === 'finished') {
    const pending = times.filter((time) => time > now)
    return pending.length > 0 ? Math.min(...pending) : null
  }
  times.push(state.createdAt + ROOM_LIFETIME_MS)
  for (const seat of state.seats) {
    if (!activeHuman(seat)) continue
    const connections = userConnections(state, seat.userId)
    if (connections.length > 0) {
      const idleSince = userIdleSince(connections)
      if (idleSince != null) times.push(idleSince + ROOM_IDLE_EVICTION_MS)
    } else {
      // The 90 s mark changes only the lobby readiness; the 3 min mark changes every status.
      if (state.status === 'lobby') times.push(seat.lastSeenAt + ROOM_LOBBY_ONLINE_MS)
      times.push(seat.lastSeenAt + ROOM_STALE_MS)
    }
  }
  times.push(...gameMarks(state))
  if (state.hostReassignedAt != null) times.push(state.hostReassignedAt + ROOM_HOST_RETURN_GRACE_MS)
  const future = times.filter((time) => time > now)
  return future.length > 0 ? Math.min(...future) : null
}

// ---------------------------------------------------------------------------------------------
// The reducer
// ---------------------------------------------------------------------------------------------

class RoomError extends Error {
  result?: Record<string, unknown>
  constructor(code: string, result?: Record<string, unknown>) {
    super(code)
    this.result = result
  }
}

interface Work {
  state: RoomState
  now: number
  deps: RoomDeps
  out: RoomOutput
}

function emit(work: Work, event: MpEventType, data: Record<string, unknown>): void {
  const { state } = work
  state.seq += 1
  const logged: RoomLoggedEvent = { seq: state.seq, event, data, at: work.now }
  state.events.push(logged)
  state.eventBytes += loggedBytes(logged)
  // The newest event always stays, so `roomEventsSince` keeps working.
  while (state.events.length > 1 && (state.events.length > ROOM_EVENT_LOG_MAX || state.eventBytes > ROOM_EVENT_LOG_BYTES_MAX)) {
    state.eventBytes -= loggedBytes(state.events.shift() as RoomLoggedEvent)
  }
  work.out.events.push(logged)
}

function effectId(work: Work): string {
  work.state.effectSeq += 1
  return `${work.state.id}:${work.state.effectSeq}`
}

function seatEffect(work: Work, kind: 'seat_claimed' | 'seat_released', seat: RoomSeat, userId: string): void {
  work.out.effects.push({ id: effectId(work), kind, roomId: work.state.id, userId, seatId: seat.id })
}

function seatById(state: RoomState, seatId: string): RoomSeat | null {
  return state.seats.find((seat) => seat.id === seatId) ?? null
}

function finish(work: Work, reason: RoomFinishReason): void {
  const { state } = work
  state.status = 'finished'
  state.finishedAt = work.now
  state.finishReason = reason
  // A played room keeps its host, as the ready transition of index.ts:4084-4094 does.
  if (reason !== 'complete') {
    state.hostSeatId = null
    state.hostReassignedAt = null
  }
  state.lobbyReadyAt = null
  state.autoStartRetryAt = null
  state.roundReadyAt = null
}

function log(work: Work, level: RoomLog['level'], message: string, data: Record<string, unknown>): void {
  work.out.logs.push({ level, message, data: { roomId: work.state.id, ...data } })
}

// When every remaining human has confirmed, the draft is over (syncDraftReady, index.ts:2213-2236).
// The room waits in `ready` with current_round 0; the round start timer runs from now.
function syncDraftReady(work: Work): void {
  const { state } = work
  if (state.status !== 'drafting') return
  const humans = state.seats.filter(activeHuman)
  if (humans.length > 0 && humans.every((seat) => seat.draftStatus === 'confirmed')) {
    state.status = 'ready'
    state.roundReadyAt = work.now
    state.autoStartRetryAt = null
  }
}

// reconcile_multiplayer_room_presence, migration 0106:155-236.
function settleHost(work: Work): void {
  const { state, now } = work
  const humans = state.seats.filter(activeHuman)
  const fresh = (seat: RoomSeat) => seatPresence(state, seat, now) !== 'stale'
  const current = state.hostSeatId ? seatById(state, state.hostSeatId) : null
  let next: RoomSeat | null = current && activeHuman(current) && fresh(current) ? current : null
  if (!next) next = [...humans].sort((a, b) => Number(fresh(b)) - Number(fresh(a)) || bySlot(a, b))[0] ?? null
  const creatorSeat = humans.filter((seat) => seat.userId === state.creatorUserId).sort(bySlot)[0] ?? null
  // The host moves from the creator to another seat: the creator gets 2 min to come back (0106:208-212).
  if (current && current.userId === state.creatorUserId && next && next.userId !== state.creatorUserId) {
    state.hostReassignedAt = now
  }
  if (state.hostReassignedAt != null) {
    // Strict: at the alarm of hostReassignedAt + 2 min the mark goes, or nothing would wake the
    // room again to drop it.
    const within = now - state.hostReassignedAt < ROOM_HOST_RETURN_GRACE_MS && now >= state.hostReassignedAt
    if (within && state.status === 'lobby' && creatorSeat && next?.id !== creatorSeat.id) {
      next = creatorSeat
      state.hostReassignedAt = null
    } else if (!within || next?.id === creatorSeat?.id) {
      // Today an expired mark stays in settings forever (no code removes it); here it goes.
      state.hostReassignedAt = null
    }
  }
  state.hostSeatId = next?.id ?? null
}

// set_multiplayer_lobby_readiness, migration 0100:321-381: set once when enough humans are online,
// never refreshed, removed when they are not.
function settleLobbyReadiness(work: Work): void {
  const { state, now } = work
  if (state.status !== 'lobby') return
  const online = state.seats.filter((seat) => activeHuman(seat) && seatPresence(state, seat, now) === 'online').length
  if (online >= ROOM_MIN_HUMANS) {
    if (state.lobbyReadyAt == null) state.lobbyReadyAt = now
  } else {
    state.lobbyReadyAt = null
    state.autoStartRetryAt = null
  }
}

function lobbyExpired(state: RoomState, now: number): boolean {
  return state.lobbyReadyAt != null && now - state.lobbyReadyAt >= ROOM_LOBBY_TIMEOUT_MS
}

// The builder runs engine code over pool data: an exception there refuses the step, as a failed
// start rolls back today (index.ts:3293-3302), instead of escaping the reducer.
function buildAutoDrafts(deps: RoomDeps, input: RoomAutoDraftInput): RoomAutoDraftResult {
  try {
    return deps.buildAutoDrafts(input)
  } catch {
    return { ok: false, error: 'missing-auto-drafts' }
  }
}

function autoDraftInput(state: RoomState, humans: RoomSeat[]): RoomAutoDraftInput {
  return {
    room: {
      seed: state.seed,
      capacity: state.capacity,
      competition: state.competition,
      league: state.league,
      mode: state.mode,
      engineVersion: state.engineVersion,
      stars: state.settings.stars,
    },
    humans: humans.map((seat) => ({ seatId: seat.id, slot: seat.slot, displayName: seat.displayName, formationId: seat.formationId })),
  }
}

// The draft of one slot. complete_multiplayer_draft_initialization (0036:443-489) wants an XI of
// at least 11 per seat.
function autoDraftOf(bySlot: Record<number, RoomAutoDraft>, slot: number): RoomAutoDraft {
  const draft = Object.prototype.hasOwnProperty.call(bySlot, slot) ? bySlot[slot] : undefined
  if (!draft || !Array.isArray(draft.xi) || draft.xi.length < 11 || !Number.isFinite(draft.average)) {
    throw new RoomError('missing-auto-drafts')
  }
  return draft
}

// A CPU seat as fillCpuSeats writes it (index.ts:2955-3004).
function cpuSeat(work: Work, slot: number, draft: RoomAutoDraft): RoomSeat {
  const { now } = work
  return {
    id: work.deps.newId(),
    slot,
    userId: null,
    userKey: null,
    isCpu: true,
    displayName: draft.displayName,
    displayNames: draft.displayNames,
    formationId: ROOM_DEFAULT_FORMATION_ID,
    isMember: false,
    isAdmin: false,
    isModerator: false,
    draftStatus: 'confirmed',
    picksCount: 11,
    average: draft.average,
    xi: draft.xi,
    draftOps: [],
    confirmedAt: now,
    joinedAt: now,
    lastSeenAt: now,
  }
}

// fillCpuSeats upserts on (room, slot): a left row in a slot a CPU takes goes.
function placeCpus(state: RoomState, cpus: RoomSeat[]): void {
  const cpuSlots = new Set(cpus.map((seat) => seat.slot))
  state.seats = state.seats.filter((seat) => !(seat.draftStatus === 'left' && cpuSlots.has(seat.slot)))
  state.seats.push(...cpus)
}

// startDraft, index.ts:3204-3303, as one synchronous step: there is no claim to roll back.
function startDraft(work: Work, by: RoomSeat | null): void {
  const { state, now } = work
  if (state.status !== 'lobby') return
  if (by && by.id !== state.hostSeatId && !lobbyExpired(state, now)) throw new RoomError('host-only')
  const humans = state.seats.filter(activeHuman).sort(bySlot)
  const online = humans.filter((seat) => seatPresence(state, seat, now) === 'online')
  if (humans.length < ROOM_MIN_HUMANS || online.length < ROOM_MIN_HUMANS) throw new RoomError('room-needs-players')
  const drafts = buildAutoDrafts(work.deps, autoDraftInput(state, humans))
  if (!drafts.ok) throw new RoomError(drafts.error)
  const humanSlots = new Set(humans.map((seat) => seat.slot))
  const updates = new Map<string, RoomAutoDraft>()
  for (const seat of humans) updates.set(seat.id, autoDraftOf(drafts.bySlot, seat.slot))
  const cpus: RoomSeat[] = []
  for (let slot = 1; slot <= state.capacity; slot += 1) {
    if (!humanSlots.has(slot)) cpus.push(cpuSeat(work, slot, autoDraftOf(drafts.bySlot, slot)))
  }
  // Everything is checked: now the state changes.
  for (const seat of state.seats) {
    const draft = updates.get(seat.id)
    if (!draft) continue
    // storeHumanFallbackDrafts (index.ts:3006-3024) and the human update of 0036:443-489.
    seat.draftStatus = 'drafting'
    seat.picksCount = 0
    seat.xi = draft.xi
    seat.average = draft.average
    seat.draftOps = []
    seat.confirmedAt = null
  }
  placeCpus(state, cpus)
  state.status = 'drafting'
  state.startedAt = now
  state.replayPoolHash = typeof drafts.poolHash === 'string' ? drafts.poolHash : null
  state.lobbyReadyAt = null
  state.autoStartRetryAt = null
}

// ---------------------------------------------------------------------------------------------
// The draft
// ---------------------------------------------------------------------------------------------

// True when the seats that did not confirm are due to be swept: the grace after the deadline is
// over too (ROOM_DRAFT_SWEEP_MS). Until then a confirm is accepted as before the deadline.
function draftExpired(state: RoomState, now: number): boolean {
  return state.status === 'drafting' && state.startedAt != null && now - state.startedAt >= ROOM_DRAFT_SWEEP_MS
}

// finalizeExpiredDraft, index.ts:2238-2297, with finalize_expired_multiplayer_draft (0057:5-38):
// when the draft time and its grace are over, a human who did not confirm leaves (the row moves
// past the capacity, so the next command of that account answers draft-abandoned) and a CPU takes
// the slot, with a squad drawn over the roster without that human. Without a pool the room stays
// in the draft and tries again (index.ts:2269-2273).
function sweepExpiredDraft(work: Work): void {
  const { state, now } = work
  if (!draftExpired(state, now) || now < (state.autoStartRetryAt ?? 0)) return
  const pending = state.seats.filter((seat) => activeHuman(seat) && seat.draftStatus !== 'confirmed')
  const staying = state.seats.filter((seat) => activeHuman(seat) && seat.draftStatus === 'confirmed').sort(bySlot)
  const held = new Set(state.seats.filter((seat) => seat.draftStatus !== 'left' && !pending.includes(seat)).map((seat) => seat.slot))
  const free: number[] = []
  for (let slot = 1; slot <= state.capacity; slot += 1) if (!held.has(slot)) free.push(slot)
  let cpus: RoomSeat[] = []
  // With no human staying the room ends (settle): there is nothing to draw for.
  if (free.length > 0 && staying.length > 0) {
    try {
      const drafts = buildAutoDrafts(work.deps, autoDraftInput(state, staying))
      if (!drafts.ok) throw new RoomError(drafts.error)
      // The free seats get squads of the pool the draft started on (startDraft kept its hash). A
      // pool of another hash (a read the shell began in the lobby that came back after the start)
      // is refused like no pool: the room stays as it is, keeps its hash and tries again.
      if (state.replayPoolHash != null && drafts.poolHash !== state.replayPoolHash) throw new RoomError('replay-pool-mismatch')
      cpus = free.map((slot) => cpuSeat(work, slot, autoDraftOf(drafts.bySlot, slot)))
    } catch (error) {
      if (!(error instanceof RoomError)) throw error
      state.autoStartRetryAt = now + ROOM_AUTO_START_RETRY_MS
      log(work, 'error', 'draft-timeout-failed', { error: error.message })
      return
    }
  }
  for (const seat of pending) {
    const userId = seat.userId as string
    seat.draftStatus = 'left'
    seat.slot = state.capacity + seat.slot
    // The row stays as the identity record of 0057, without the fallback XI and the trace: no
    // reader takes them from a left row, and with them 47 swept rows were ~118 KB of the state
    // until the room ended (~26 KB without; ROOM_STATE_BYTES_BUDGET).
    seat.xi = null
    seat.average = null
    seat.draftOps = []
    seat.lastSeenAt = now
    seatEffect(work, 'seat_released', seat, userId)
  }
  placeCpus(state, cpus)
  state.autoStartRetryAt = null
  syncDraftReady(work)
}

function sameOp(a: MpDraftOp, b: MpDraftOp | undefined): boolean {
  return !!b && a.length === b.length && a.every((value, index) => value === b[index])
}

// updateProgress, index.ts:3478-3508, and record_multiplayer_draft_progress (0100:196-311). The
// protocol sends a delta from `fromIndex`; the stored trace changes only to a longer trace that
// starts with it (multiplayer_draft_ops_prefix, 0100:160-189). Anything else is ignored without
// an error, as today; the answer says how long the stored trace is, so a client resends from there.
// picks_count is no longer the client's word: it is the number of picks in the trace.
function draftOps(work: Work, actor: RoomActor, args: MpCmdArgs['draft_ops']): Record<string, unknown> {
  const { state } = work
  const seat = requireSeat(state, actor)
  if (state.status === 'ready' || seat.draftStatus === 'confirmed') return { opsCount: seat.draftOps.length }
  if (state.status !== 'drafting') throw new RoomError('room-not-drafting')
  const stored = seat.draftOps
  if (args.fromIndex <= stored.length) {
    const next = [...stored.slice(0, args.fromIndex), ...args.ops.map((op) => [...op] as MpDraftOp)]
    if (next.length > stored.length && next.length <= MP_DRAFT_OPS_MAX && stored.every((op, index) => sameOp(op, next[index]))) {
      seat.draftOps = next
      seat.draftStatus = 'drafting'
      seat.picksCount = Math.max(seat.picksCount, Math.min(11, next.filter((op) => op[0] === 'p').length))
    }
  }
  return { opsCount: seat.draftOps.length }
}

// cleanXI's shape check (index.ts:1769-1786): 11 entries with a position, a name and a rating.
function cleanXi(value: unknown): RoomXiEntry[] | null {
  if (!Array.isArray(value) || value.length < 11) return null
  const xi = value.slice(0, 11)
  for (const entry of xi) {
    if (!entry || typeof entry !== 'object') return null
    const row = entry as Record<string, unknown>
    if (typeof row.pos !== 'string' || !row.pos || typeof row.name !== 'string' || !row.name || typeof row.overall !== 'number' || !Number.isFinite(row.overall)) {
      return null
    }
  }
  return xi as RoomXiEntry[]
}

// averageFromXI, index.ts:1763-1767.
function averageOf(xi: RoomXiEntry[]): number | null {
  const ratings = xi.map((entry) => Number(entry.overall)).filter((value) => Number.isFinite(value))
  if (ratings.length === 0) return null
  return Math.round(ratings.reduce((sum, value) => sum + value, 0) / ratings.length)
}

function verifyDraft(deps: RoomDeps, input: RoomDraftVerifyInput): RoomDraftVerdict {
  try {
    return deps.verifyDraft(input)
  } catch {
    return { verdict: 'indeterminate', reason: 'exception' }
  }
}

// confirmDraft, index.ts:3382-3471, and commit_multiplayer_draft_confirmation (0043:17-75). The
// draft is replayed from the confirm's trace. Only a mismatch refuses; an indeterminate replay
// confirms the seat with the confirm's XI, or the fallback XI it got at the start (fail-open).
function confirmDraft(work: Work, actor: RoomActor, args: MpCmdArgs['confirm_draft']): Record<string, unknown> {
  const { state, now } = work
  // Today the confirm settles first: a seat swept by an expired draft answers draft-abandoned.
  // Inside the grace after the deadline the draft is not expired yet and the confirm goes on.
  sweepExpiredDraft(work)
  const seat = requireSeat(state, actor)
  if (state.status !== 'drafting' && state.status !== 'ready') throw new RoomError('room-not-drafting')
  if (seat.draftStatus === 'confirmed') return {}
  const verdict = verifyDraft(work.deps, {
    room: {
      seed: state.seed,
      competition: state.competition,
      league: state.league,
      mode: state.mode,
      engineVersion: state.engineVersion,
      stars: state.settings.stars,
      replayPoolHash: state.replayPoolHash,
    },
    seat: { seatId: seat.id, slot: seat.slot, formationId: seat.formationId },
    trace: args.ops.map((op) => [...op] as MpDraftOp),
    xi: args.xi.map((entry) => ({ pos: entry.pos, name: entry.name, overall: entry.overall })),
    storedOps: seat.draftOps.map((op) => [...op] as MpDraftOp),
    paidEntitled: seat.isMember,
  })
  let xi: RoomXiEntry[] | null = null
  if (verdict.verdict === 'mismatch') {
    const reason = String(verdict.reason).slice(0, 120)
    log(work, 'warn', 'confirm-draft-mismatch', { seatId: seat.id, reason })
    throw new RoomError('invalid-confirm-xi', { reason })
  }
  if (verdict.verdict === 'match') xi = cleanXi(verdict.xi)
  if (!xi) {
    const reason = verdict.verdict === 'match' ? 'xi-shape' : String(verdict.reason).slice(0, 120)
    log(work, 'warn', 'confirm-draft-indeterminate-fail-open', { seatId: seat.id, competition: state.competition, engineVersion: state.engineVersion, reason })
    xi = (verdict.verdict === 'indeterminate' ? cleanXi(verdict.xi) : null) ?? cleanXi(seat.xi)
  }
  const average = xi ? averageOf(xi) : null
  if (!xi || average == null) throw new RoomError('invalid-confirm-xi', { reason: 'structure' })
  seat.draftStatus = 'confirmed'
  seat.picksCount = 11
  seat.xi = xi
  seat.average = Math.max(1, Math.min(100, average))
  // The trace was the proof of this XI and is not read again (a reload of a confirmed seat does not
  // resume a draft): up to 80 ops a seat leave the state.
  seat.draftOps = []
  seat.confirmedAt = now
  syncDraftReady(work)
  return {}
}

// ---------------------------------------------------------------------------------------------
// Live rounds
// ---------------------------------------------------------------------------------------------

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

// liveBroadcastMinutes and liveBroadcastTiming, multiplayerRoomSession.ts:160-203: the longest
// fixture (extra time, shootout) sets the minutes, at the tick of the round's speed, plus holdMs.
export function roomBroadcastMs(liveState: Record<string, unknown>, speed: MpLiveSpeed): number {
  const duration = integer(liveState.duration)
  const stateMinutes = duration == null ? 90 : Math.max(90, Math.min(240, duration))
  const fixtures = Array.isArray(liveState.fixtures) ? liveState.fixtures : []
  let fixtureMinutes = 90
  for (const raw of fixtures) {
    const fixture = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    const match = integer(fixture.duration) ?? 90
    const shootout = Array.isArray(fixture.shootout) ? fixture.shootout.length * ROOM_PENALTY_KICK_MINUTES : 0
    fixtureMinutes = Math.max(fixtureMinutes, integer(fixture.broadcastDuration) ?? match, match + shootout)
  }
  const minutes = Math.max(stateMinutes, Math.min(240, fixtureMinutes))
  const hold = integer(liveState.holdMs)
  return minutes * ROOM_LIVE_TICK_MS[speed] + (hold == null ? 0 : Math.max(0, Math.min(ROOM_LIVE_HOLD_MAX_MS, hold)))
}

function roundStartExpired(state: RoomState, now: number): boolean {
  return state.status === 'ready' && state.roundReadyAt != null && now - state.roundReadyAt >= ROOM_ROUND_START_TIMEOUT_MS
}

const ACK_ERROR = /^[a-z0-9-]{1,64}$/

function ackError(value: unknown, fallback: string): string {
  return typeof value === 'string' && ACK_ERROR.test(value) ? value : fallback
}

function buildLiveRound(work: Work): RoomLiveRoundResult {
  const { state } = work
  try {
    return work.deps.buildLiveRound({
      room: {
        id: state.id,
        seed: state.seed,
        capacity: state.capacity,
        competition: state.competition,
        league: state.league,
        mode: state.mode,
        engineVersion: state.engineVersion,
        stars: state.settings.stars,
        playStyle: state.settings.playStyle,
        currentRound: state.currentRound,
        liveState: liveView(state),
      },
      players: [...state.seats].sort(bySlot).map((seat) => ({
        id: seat.id,
        slot: seat.slot,
        displayName: seat.displayName,
        displayNames: seat.displayNames,
        draftStatus: seat.draftStatus,
        isCpu: seat.isCpu,
        xi: seat.xi,
        average: seat.average,
        formationId: seat.formationId,
      })),
      speed: state.settings.roundSpeed,
    })
  } catch {
    return { ok: false, error: 'live-round-exception' }
  }
}

// advanceLiveRound, index.ts:3857-3931: the next round, built from the seed, the XIs and the
// previous round. A failed build leaves the room in `ready` and tries again (index.ts:3924-3929);
// the answer is the error code, null when the round is on the air.
function kickoff(work: Work): string | null {
  const { state, now } = work
  if (state.status !== 'ready') return null
  const round = state.currentRound + 1
  const speed = state.settings.roundSpeed
  const built = buildLiveRound(work)
  let error: string | null = null
  if (!built.ok) error = ackError(built.error, 'invalid-live-round')
  else if (!built.liveState || typeof built.liveState !== 'object' || built.liveState.roundNumber !== round) error = 'invalid-live-round'
  else if (!Array.isArray(built.liveState.fixtures) || built.liveState.fixtures.length === 0) error = 'invalid-live-fixtures'
  if (error != null || !built.ok) {
    state.autoStartRetryAt = now + ROOM_AUTO_START_RETRY_MS
    log(work, 'error', 'live-round-failed', { round, error })
    return error ?? 'invalid-live-round'
  }
  // The builder stamps its own clock (new Date(), multiplayerLive.ts:2182 and others); the room's is
  // the one the broadcast runs on.
  const liveState: Record<string, unknown> = { ...built.liveState, createdAt: iso(now), speed, engineVersion: state.engineVersion }
  delete liveState.readyPlayerIds
  delete liveState.rankingPointsByPlayerId
  state.live = { round, startedAt: now, durationMs: roomBroadcastMs(liveState, speed), state: liveState, ready: [], played: false }
  state.currentRound = round
  state.status = 'live'
  state.roundReadyAt = null
  state.autoStartRetryAt = null
  return null
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
}

function confirmedHumans(state: RoomState): RoomSeat[] {
  return state.seats.filter((seat) => activeHuman(seat) && seat.draftStatus === 'confirmed')
}

// activeLiveHumans, multiplayerRoomSession.ts:378-388: the humans still in the tournament. Only
// they hold the next round open.
function activeLiveSeats(state: RoomState, live: RoomLive): RoomSeat[] {
  const confirmed = confirmedHumans(state)
  if (live.state.tournamentComplete === true) {
    const champion = typeof live.state.championPlayerId === 'string' ? live.state.championPlayerId : null
    return champion ? confirmed.filter((seat) => seat.id === champion) : []
  }
  const advancing = new Set(stringList(live.state.advancingPlayerIds))
  if (advancing.size > 0) return confirmed.filter((seat) => advancing.has(seat.id))
  const eliminated = new Set(stringList(live.state.eliminatedPlayerIds))
  return confirmed.filter((seat) => !eliminated.has(seat.id))
}

// liveMajorityReady, index.ts:1846-1850: half plus one of the humans still alive.
function majorityReady(active: RoomSeat[], confirmed: RoomSeat[], ready: Set<string>): boolean {
  if (active.length === 0) return confirmed.length > 0
  return active.filter((seat) => ready.has(seat.id)).length >= Math.floor(active.length / 2) + 1
}

function broadcastOver(live: RoomLive, now: number): boolean {
  return now - live.startedAt >= live.durationMs
}

function resultPlayers(state: RoomState): RoomResultPlayer[] {
  return confirmedHumans(state).sort(bySlot).map((seat) => ({
    seatId: seat.id,
    userId: seat.userId as string,
    displayName: seat.displayName,
    isMember: seat.isMember,
    average: seat.average,
    slot: seat.slot,
  }))
}

// persistMultiplayerHeadToHeadSafely, index.ts:2187-2207: once per round, after the broadcast.
function roundPlayed(work: Work, live: RoomLive): void {
  const { state } = work
  live.played = true
  const players = resultPlayers(state)
  if (players.length < 2) return
  work.out.effects.push({
    id: effectId(work),
    kind: 'round_played',
    roomId: state.id,
    competition: state.competition,
    engineVersion: state.engineVersion,
    round: live.round,
    players,
    liveState: liveView(state) as Record<string, unknown>,
  })
}

// The last round's ready: the room is over and its results go to mp-api (index.ts:4084-4094).
function finishComplete(work: Work): void {
  const { state, now } = work
  const liveState = liveView(state) as Record<string, unknown>
  finish(work, 'complete')
  const id = effectId(work)
  state.results = { effectId: id, points: null }
  work.out.effects.push({
    id,
    kind: 'room_results',
    roomId: state.id,
    roomCode: state.code,
    competition: state.competition,
    league: state.league,
    mode: state.mode,
    visibility: state.visibility,
    engineVersion: state.engineVersion,
    createdAt: state.createdAt,
    startedAt: state.startedAt,
    finishedAt: now,
    settings: { stars: state.settings.stars, encyclopedia: state.settings.encyclopedia },
    players: resultPlayers(state),
    liveState,
  })
}

// markLiveReady (index.ts:4044-4103) and mergeExpiredLiveReady (index.ts:2299-2345) as one step,
// run by a `ready` command (`caller`) and after every input. After the broadcast: the humans out
// of the tournament count as ready, and so do the stale and idle ones still in it; after the
// ready window, everyone. A majority of the humans still in it starts the next round's timer; in
// the last round any ready (or the same majority) finishes the room.
function settleLive(work: Work, caller: RoomSeat | null): void {
  const { state, now } = work
  const live = state.live
  if (state.status !== 'live' || !live || !broadcastOver(live, now)) return
  if (!live.played) roundPlayed(work, live)
  const confirmed = confirmedHumans(state)
  const active = activeLiveSeats(state, live)
  const activeIds = new Set(active.map((seat) => seat.id))
  const ready = new Set(live.ready)
  for (const seat of confirmed) if (!activeIds.has(seat.id)) ready.add(seat.id)
  if (caller) ready.add(caller.id)
  if (now - live.startedAt >= live.durationMs + ROOM_ROUND_READY_TIMEOUT_MS) {
    for (const seat of confirmed) ready.add(seat.id)
  } else {
    // An idle viewer keeps the seat but must not hold the next round open (index.ts:2309-2312).
    for (const seat of active) {
      const idle = userIdleSince(userConnections(state, seat.userId)) != null
      if (idle || seatPresence(state, seat, now) === 'stale') ready.add(seat.id)
    }
  }
  // merge_multiplayer_live_ready keeps only seats of the room, sorted (0036:655-696).
  live.ready = state.seats.map((seat) => seat.id).filter((id) => ready.has(id)).sort()
  const complete = live.state.tournamentComplete === true
  if (!(complete && caller) && !majorityReady(active, confirmed, ready)) return
  if (complete) {
    finishComplete(work)
  } else {
    state.status = 'ready'
    state.roundReadyAt = now
  }
}

// The `ready` op. During the round: the seat is ready for the next one, once its broadcast is
// over (before that the answer says `early` and nothing is marked, index.ts:4067). Between rounds:
// the host's ready for the next round starts it now (start_live_round, index.ts:3986-4015); the
// others wait for the round start timer. A ready for another round changes nothing.
function readyCmd(work: Work, actor: RoomActor, round: number): Record<string, unknown> {
  const { state, now } = work
  const seat = requireSeat(state, actor)
  if (state.status === 'ready' && round === state.currentRound + 1) {
    if (seat.id !== state.hostSeatId && !roundStartExpired(state, now)) throw new RoomError('host-only')
    const error = kickoff(work)
    if (error) throw new RoomError(error)
    return {}
  }
  const live = state.live
  if (state.status !== 'live' || !live || round !== state.currentRound || seat.draftStatus !== 'confirmed') return {}
  if (!broadcastOver(live, now)) return { early: true }
  settleLive(work, seat)
  return {}
}

// The points mp-api answered for a finished room: a number per human seat of the room.
function readPoints(state: RoomState, value: unknown): Record<string, number> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const seats = new Set(state.seats.filter((seat) => !seat.isCpu).map((seat) => seat.id))
  const points: Record<string, number> = {}
  for (const [seatId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!seats.has(seatId) || typeof raw !== 'number' || !Number.isFinite(raw)) continue
    points[seatId] = raw
  }
  return points
}

// Runs after every input: what time alone changes (reconcile_multiplayer_room_presence, 0106, and
// the settle path of multiplayerRoomSession.ts:497-530).
function settle(work: Work): void {
  const { state, now } = work
  if (state.status === 'finished') return
  if (now >= state.createdAt + ROOM_LIFETIME_MS) {
    finish(work, 'lifetime')
    return
  }
  // In the lobby a stale seat leaves (0106:95-121). After the start no seat is evicted.
  if (state.status === 'lobby') {
    for (const seat of state.seats) {
      if (!activeHuman(seat) || seatPresence(state, seat, now) !== 'stale') continue
      const userId = seat.userId as string
      seat.draftStatus = 'left'
      seatEffect(work, 'seat_released', seat, userId)
    }
  }
  // The room ends with no human left, or after the start with no fresh human (0106:123-153).
  const humans = state.seats.filter(activeHuman)
  const fresh = humans.filter((seat) => seatPresence(state, seat, now) !== 'stale')
  if (humans.length === 0 || (state.status !== 'lobby' && fresh.length === 0)) {
    finish(work, 'abandoned')
    return
  }
  // The draft time: the humans who did not confirm leave (and may have been the last ones).
  sweepExpiredDraft(work)
  if (!state.seats.some(activeHuman)) {
    finish(work, 'abandoned')
    return
  }
  settleHost(work)
  settleLobbyReadiness(work)
  // The lobby timer: today every seated client calls start_draft when it ends
  // (src/screens/Multiplayer.tsx:4459-4473); here the room starts itself.
  if (state.status === 'lobby' && lobbyExpired(state, now) && now >= (state.autoStartRetryAt ?? 0)) {
    try {
      startDraft(work, null)
      settleHost(work)
    } catch (error) {
      if (!(error instanceof RoomError)) throw error
      state.autoStartRetryAt = now + ROOM_AUTO_START_RETRY_MS
      log(work, 'warn', 'auto-start-failed', { error: error.message })
    }
  }
  // The round start timer (autoAdvanceExpiredRound, index.ts:3935-3946).
  if (roundStartExpired(state, now) && now >= (state.autoStartRetryAt ?? 0)) kickoff(work)
  settleLive(work, null)
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

function touch(seat: RoomSeat, now: number): void {
  seat.lastSeenAt = Math.max(seat.lastSeenAt, now)
}

// The seat a command needs: player-not-found without one, player-left for a left seat
// (assertRoomSessionPlayerActive, multiplayerRoomSession.ts:289-299).
function requireSeat(state: RoomState, actor: RoomActor): RoomSeat {
  const seat = roomSeatOfUser(state, actor.userId)
  if (seat) return seat
  const left = actor.userId == null ? null : state.seats.find((candidate) => !candidate.isCpu && candidate.userId === actor.userId)
  if (left) throw new RoomError(left.slot > state.capacity ? 'draft-abandoned' : 'player-left')
  throw new RoomError('player-not-found')
}

function applyIdentity(state: RoomState, seat: RoomSeat, actor: RoomActor, now: number): void {
  // A ticket signed before a moderator reset this account's name carries the old name (it lives
  // as long as the JWT): the seat takes the reset one, whichever seat it is. Only a ticket whose
  // `iat` passes the reset by more than the clock margin is newer; one with no issue time is not.
  const reset = keptNameReset(state, actor.userId, now)
  const newer = reset != null && actor.ticketIssuedAt != null && actor.ticketIssuedAt > reset.at + ROOM_NAME_RESET_TICKET_MARGIN_MS
  seat.displayName = reset && !newer ? reset.displayName : seatName(actor)
  seat.userKey = actor.userKey
  // A ticket signed before a gift to this account was paid does not carry the membership yet (it
  // lives as long as the JWT): a gift the room knows makes the seat a member, as the legacy
  // record_multiplayer_room_gift does to the open seats of the recipient (0238). A gift is at
  // least 30 days of membership, and the room lives 6 h.
  seat.isMember = actor.isMember || giftRecipient(state, actor.userId)
  seat.isAdmin = actor.isAdmin
  seat.isModerator = actor.isModerator
}

// A ban (or its end, `ban` null) that mp-api reported at `at`.
function rememberBan(state: RoomState, userId: string, ban: { until: number | null } | null, at: number): void {
  state.chatBans = state.chatBans.filter((entry) => entry.userId !== userId)
  state.chatUnbans = state.chatUnbans.filter((entry) => entry.userId !== userId)
  if (ban) {
    state.chatBans.push({ userId, until: ban.until, at })
  } else {
    state.chatUnbans.push({ userId, at })
    if (state.chatUnbans.length > ROOM_CHAT_UNBANS_MAX) state.chatUnbans.splice(0, state.chatUnbans.length - ROOM_CHAT_UNBANS_MAX)
  }
}

// The ban a ticket carries can only add to what the room knows: a ticket issued before a ban
// (it lives as long as the JWT) must not lift it. Only an unban answered by mp-api, or a
// `chat_ban` input, lifts a ban. A ticket issued before the room's last unban of that account
// carries a ban that is over: it is ignored. A ticket with no issue time is trusted (fail closed).
function rememberTicketBan(state: RoomState, actor: RoomActor, now: number): void {
  if (actor.userId == null || !actor.chatBan) return
  const unban = state.chatUnbans.find((entry) => entry.userId === actor.userId)
  if (unban && actor.ticketIssuedAt != null && actor.ticketIssuedAt <= unban.at) return
  const known = state.chatBans.find((entry) => entry.userId === actor.userId)
  if (known && (known.until == null || (actor.chatBan.until != null && known.until >= actor.chatBan.until))) return
  state.chatBans = state.chatBans.filter((entry) => entry.userId !== actor.userId)
  state.chatBans.push({ userId: actor.userId, until: actor.chatBan.until, at: Math.min(actor.ticketIssuedAt ?? now, now) })
}

// What of an account state read by mp-api at `at` would change the room: the roles of the
// account's seat, and its chat ban (set, changed or lifted). The ban moves only for an account with
// a seat or a ban the room keeps, and only when the state was read after everything the room
// learned of that account's ban (the `at` of its ban or of its last unban): an answer read before
// a ban that a moderator of this room gave (and mp-api wrote) cannot lift it, nor one read before
// an unban bring the ban back. The accounts whose state changes nothing are left out, so the shell
// only sends an `account_auth` input when it moves something.
export function roomAccountAuthChanges(state: RoomState, accounts: readonly RoomAccountState[], at: number): RoomAccountState[] {
  return accounts.filter((account) => {
    if (!UUID.test(account.userId)) return false
    const seat = roomSeatOfUser(state, account.userId)
    if (seat && (seat.isAdmin !== account.isAdmin || seat.isModerator !== account.isModerator)) return true
    return accountBanMove(state, account, at, seat != null) != null
  })
}

function accountBanMove(state: RoomState, account: RoomAccountState, at: number, seated: boolean): 'set' | 'lift' | null {
  const known = state.chatBans.find((entry) => entry.userId === account.userId)
  const unban = state.chatUnbans.find((entry) => entry.userId === account.userId)
  if (at <= Math.max(known?.at ?? -1, unban?.at ?? -1)) return null
  if (!account.chatBan) return known ? 'lift' : null
  if (!seated && !known) return null
  return known && known.until === account.chatBan.until ? null : 'set'
}

function applyAccountAuth(state: RoomState, accounts: readonly RoomAccountState[], at: number): void {
  for (const account of roomAccountAuthChanges(state, accounts, at)) {
    const seat = roomSeatOfUser(state, account.userId)
    if (seat) {
      seat.isAdmin = account.isAdmin
      seat.isModerator = account.isModerator
    }
    const move = accountBanMove(state, account, at, seat != null)
    if (move === 'set') rememberBan(state, account.userId, account.chatBan, at)
    else if (move === 'lift') rememberBan(state, account.userId, null, at)
  }
}

// claim_multiplayer_room_seat, migration 0075:5-165, and joinRoom, index.ts:3026-3178. The limits
// across rooms (assertCanJoinRoom) belong to mp-api, before the ticket.
function joinSeat(work: Work, actor: RoomActor): Record<string, unknown> {
  const { state, now } = work
  if (actor.userId == null) throw new RoomError('unauthorized')
  rememberTicketBan(state, actor, now)
  const formation = cleanFormation(actor.formationId)
  const existing = roomSeatOfUser(state, actor.userId)
  if (existing) {
    const isMember = existing.isMember
    applyIdentity(state, existing, actor, now)
    // The membership of a seat is the one it started the draft with (the comment of confirmDraft,
    // index.ts:3540-3543, although the legacy joinRoom rewrites it): the re-roll budget of the
    // trace check follows it, and a membership that ends during the draft must not turn an honest
    // trace into a `reroll-budget` mismatch when the app joins again (a reload).
    if (state.status !== 'lobby') existing.isMember = isMember
    // Today a rejoin without a formation resets it to 4-3-3 (spec of the PR); here it keeps it.
    if (state.status === 'lobby' && formation) existing.formationId = formation
    touch(existing, now)
    return { playerId: existing.id }
  }
  if (state.status !== 'lobby') {
    const left = state.seats.find((seat) => !seat.isCpu && seat.userId === actor.userId)
    if (left) throw new RoomError(left.slot > state.capacity ? 'draft-abandoned' : 'player-left')
    throw new RoomError(state.status === 'finished' ? 'room-finished' : 'room-already-started')
  }
  const held = new Set(state.seats.filter((seat) => seat.draftStatus !== 'left').map((seat) => seat.slot))
  let slot = 0
  for (let candidate = 1; candidate <= state.capacity; candidate += 1) {
    if (!held.has(candidate)) {
      slot = candidate
      break
    }
  }
  if (slot === 0) throw new RoomError('room-full')
  // A left row in that slot is reused (0075:98-130), but only by the account that left it: a seat
  // id never passes to another account, so a command aimed at a seat id (chat moderation, a name
  // reset) cannot reach the next account in that slot, with or without a user key. Another
  // account's left row in the slot goes, and the room event drops its id; a reset of that account's
  // name stays in RoomState.nameResets, so its next seat still gets it.
  const leftRows = state.seats.filter((seat) => seat.slot === slot && seat.draftStatus === 'left')
  const reused = leftRows.filter((seat) => seat.userId === actor.userId).sort((a, b) => a.joinedAt - b.joinedAt)[0]
  state.seats = state.seats.filter((seat) => seat === reused || !leftRows.includes(seat))
  const seat: RoomSeat = reused ?? {
    id: work.deps.newId(),
    slot,
    userId: null,
    userKey: null,
    isCpu: false,
    displayName: '',
    displayNames: null,
    formationId: ROOM_DEFAULT_FORMATION_ID,
    isMember: false,
    isAdmin: false,
    isModerator: false,
    draftStatus: 'joined',
    picksCount: 0,
    average: null,
    xi: null,
    draftOps: [],
    confirmedAt: null,
    joinedAt: now,
    lastSeenAt: now,
  }
  seat.userId = actor.userId
  applyIdentity(state, seat, actor, now)
  seat.formationId = formation ?? ROOM_DEFAULT_FORMATION_ID
  seat.draftStatus = 'joined'
  seat.picksCount = 0
  seat.average = null
  seat.xi = null
  seat.draftOps = []
  seat.confirmedAt = null
  seat.joinedAt = now
  seat.lastSeenAt = now
  if (!reused) state.seats.push(seat)
  seatEffect(work, 'seat_claimed', seat, actor.userId)
  return { playerId: seat.id }
}

// leaveRoom with abandon, index.ts:4356-4428. Closing the socket is the soft leave (the seat stays);
// this op gives the seat up. In the lobby the seat leaves; after the start it becomes a CPU that
// keeps its XI, or leaves when it has none (convertHumanSeatToCpuOrLeft, index.ts:1590-1627).
function leave(work: Work, actor: RoomActor): void {
  const { state } = work
  if (state.status === 'finished') return
  const seat = roomSeatOfUser(state, actor.userId)
  if (!seat) return
  const userId = seat.userId as string
  giveUpSeat(work, seat)
  seatEffect(work, 'seat_released', seat, userId)
  syncDraftReady(work)
}

// An active human seat given up (a leave, or its account deleted): after the start a CPU that keeps
// its XI and remembers the account it was (formerUserId), else a left row.
function giveUpSeat(work: Work, seat: RoomSeat): void {
  const { state, now } = work
  if (state.status !== 'lobby' && seat.xi && seat.xi.length >= 11) {
    seat.formerUserId = seat.userId as string
    seat.userId = null
    seat.userKey = null
    seat.isCpu = true
    seat.isMember = false
    seat.isAdmin = false
    seat.isModerator = false
    seat.draftStatus = 'confirmed'
    seat.picksCount = 11
    seat.average = seat.average ?? averageOf(seat.xi)
    seat.draftOps = []
    seat.confirmedAt = seat.confirmedAt ?? now
  } else {
    seat.draftStatus = 'left'
  }
  seat.lastSeenAt = now
}

// The name an account's seats take once it is deleted: the room's name for no name (seatName), the
// one a gift notice already shows for a deleted account.
export const ROOM_DELETED_ACCOUNT_NAME = ROOM_GIFT_UNKNOWN_NAME

// The creator of a room whose account was deleted: a UUID no account has (the host's return grace
// then never matches a seat).
export const ROOM_NO_ACCOUNT = '00000000-0000-0000-0000-000000000000'

// The name fields of a round's live_state, each beside the seat id it names (cleanLiveState,
// _shared/multiplayerLiveRound.ts: the whole shape a stored round can have). Fixtures and bracket
// fixtures name both sides, scorer and assist rows their seat, and the champion. Groups and tables
// carry ids only; notes and labels are no names ('penaltis', 'fase classificatória').
function scrubLiveNames(live: Record<string, unknown>, seatIds: ReadonlySet<string>): boolean {
  let changed = false
  const rename = (row: unknown, idKey: string, nameKey: string) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return
    const fields = row as Record<string, unknown>
    const id = fields[idKey]
    if (typeof id !== 'string' || !seatIds.has(id) || typeof fields[nameKey] !== 'string' || fields[nameKey] === ROOM_DELETED_ACCOUNT_NAME) return
    fields[nameKey] = ROOM_DELETED_ACCOUNT_NAME
    changed = true
  }
  const rows = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
  const fixtures = (list: unknown) => {
    for (const fixture of rows(list)) {
      rename(fixture, 'homePlayerId', 'homeName')
      rename(fixture, 'awayPlayerId', 'awayName')
    }
  }
  fixtures(live.fixtures)
  for (const round of rows(live.bracket)) {
    if (round && typeof round === 'object') fixtures((round as Record<string, unknown>).fixtures)
  }
  for (const key of ['scorers', 'assists', 'previousScorers', 'previousAssists']) {
    for (const row of rows(live[key])) rename(row, 'playerId', 'playerName')
  }
  rename(live, 'championPlayerId', 'championName')
  return changed
}

// The account was deleted (Postgres queued it for every Durable Object room it has a member row in;
// mp-api brings it here). The room keeps nothing that names the account or that it wrote:
//   - the seat it holds goes as a leave does (a CPU with its XI after the start, else a left row),
//     with no seat_released: the member row went with the account;
//   - every seat it held, the one a CPU took over after its leave included (formerUserId), keeps no
//     account, no user key and no role, and takes ROOM_DELETED_ACCOUNT_NAME, also in the live round;
//   - its chat lines go, with the reports on them, and so do its own reports, bans, unbans, name
//     reset and connections; its gifts keep the gift with no account on its side; its command
//     records keep their answer with no account, and a ban or reset of it still waiting for mp-api
//     is answered without touching the room;
//   - the event log starts again: it carries the account's name and lines. A client behind the new
//     log reads a snapshot (roomEventsSince), and the open sockets get a `chat` event with the ids
//     of the lines that went and the round again with the new names.
// The room goes on for the others, where a legacy room ends (prepare_account_deletion_internal,
// migration 0239): its draft and its rounds can go on with a CPU in the seat, as after an abandon.
// The shell keeps the account out from then on (RoomRuntime.accountDeleted). The queue may bring the
// deletion again (a lost answer, a second queue row): a `repeat` that finds nothing left to change
// keeps the log, so it sends nothing and costs no client a snapshot. The first delivery starts the
// log again even when the state holds nothing of the account: a seat row the account left in the
// lobby, dropped since for another account's, leaves its name in the log only.
function deleteAccount(work: Work, userId: string, repeat: boolean): void {
  const { state } = work
  let changed = false
  const held = state.status === 'finished' ? null : roomSeatOfUser(state, userId)
  if (held) {
    giveUpSeat(work, held)
    syncDraftReady(work)
    changed = true
  }
  const seatIds = new Set<string>()
  for (const seat of state.seats) {
    if (seat.userId !== userId && seat.formerUserId !== userId) continue
    seatIds.add(seat.id)
    seat.userId = null
    seat.userKey = null
    delete seat.formerUserId
    seat.displayName = ROOM_DELETED_ACCOUNT_NAME
    seat.displayNames = null
    seat.isMember = false
    seat.isAdmin = false
    seat.isModerator = false
    changed = true
  }
  if (state.creatorUserId === userId) {
    state.creatorUserId = ROOM_NO_ACCOUNT
    changed = true
  }
  const kept = <T>(list: T[], keep: (item: T) => boolean): T[] => {
    const next = list.filter(keep)
    if (next.length !== list.length) changed = true
    return next
  }
  state.connections = kept(state.connections, (connection) => connection.userId !== userId)
  const removed = state.chat.filter((line) => line.authorUserId === userId).map((line) => line.id)
  const gone = new Set(removed)
  if (gone.size > 0) state.chat = kept(state.chat, (line) => !gone.has(line.id))
  state.reports = kept(state.reports, (report) => report.reporterUserId !== userId && !gone.has(report.messageId))
  state.chatBans = kept(state.chatBans, (ban) => ban.userId !== userId)
  state.chatUnbans = kept(state.chatUnbans, (unban) => unban.userId !== userId)
  state.nameResets = kept(state.nameResets, (reset) => reset.userId !== userId)
  for (const gift of state.gifts) {
    if (gift.payerUserId === userId) {
      gift.payerUserId = null
      changed = true
    }
    if (gift.recipientUserId === userId) {
      gift.recipientUserId = null
      changed = true
    }
  }
  for (const record of state.cmds) {
    if (record.userId === userId) {
      record.userId = null
      changed = true
    }
    // A ban or a name reset of the account still waiting for mp-api: its answer moves nothing here.
    if (record.pending?.targetUserId === userId) {
      record.pending.targetUserId = null
      changed = true
    }
  }
  if (repeat && !changed) return
  // An in-flight gift read may have seen the account before Postgres deleted it. Ignore its
  // answer and schedule a fresh read without opening a second read in the same window.
  const giftSync = state.giftSync
  if (giftSync?.effectId != null) {
    state.giftSync = { at: giftSync.at, effectId: null, dueAt: Math.max(work.now, giftSync.at + ROOM_GIFT_SYNC_MIN_MS) }
  }
  const liveRenamed = state.live != null && seatIds.size > 0 && scrubLiveNames(state.live.state, seatIds)
  state.events = []
  state.eventBytes = 0
  if (removed.length > 0) emit(work, 'chat', { messages: [], removed })
  if (liveRenamed && state.live) emit(work, 'round', { round: state.live.round, liveState: liveView(state) })
}

// setRoundSpeed, index.ts:3952-3984.
function setSpeed(work: Work, actor: RoomActor, speed: MpLiveSpeed): void {
  const { state } = work
  const seat = requireSeat(state, actor)
  if (seat.id !== state.hostSeatId) throw new RoomError('host-only')
  if (state.status === 'live' || state.status === 'finished') return
  state.settings.roundSpeed = speed
}

function activeBan(work: Work, userId: string): { until: number | null } | null {
  const { state, now } = work
  const ban = state.chatBans.find((entry) => entry.userId === userId)
  if (!ban) return null
  if (ban.until != null && ban.until <= now) {
    // An expired ban goes on the next send (0237:107-122).
    state.chatBans = state.chatBans.filter((entry) => entry !== ban)
    return null
  }
  return { until: ban.until }
}

// sendChat, index.ts:4231-4269, and multiplayer_chat_send_unbudgeted, migration 0237:57-182, in the
// same order: seat, body, ban, repeated id, rate limit. Chat is open in every status. The per-account
// request budget becomes the shell's per-socket token bucket (close code 4429).
function chatSend(work: Work, actor: RoomActor, args: MpCmdArgs['chat_send']): Record<string, unknown> {
  const { state, now } = work
  const seat = requireSeat(state, actor)
  if (!work.deps.chatTextAllowed(args.body)) throw new RoomError('chat-message-not-allowed')
  const ban = activeBan(work, seat.userId as string)
  if (ban) throw new RoomError('chat-banned', { bannedUntil: iso(ban.until) })
  const repeated = state.chat.find((line) => line.clientMessageId === args.clientMessageId)
  if (repeated) return { messages: [chatLineView(state, repeated)] }
  const recent = state.chat.filter((line) => line.seatId === seat.id && line.createdAt > now - ROOM_CHAT_RATE_WINDOW_MS)
  if (recent.length >= ROOM_CHAT_RATE_MAX) throw new RoomError('chat-rate-limited')
  const line: RoomChatLine = {
    id: work.deps.newId(),
    seatId: seat.id,
    authorUserId: seat.userId,
    authorUserKey: seat.userKey,
    displayName: seat.displayName,
    isMember: seat.isMember,
    body: args.body,
    createdAt: now,
    clientMessageId: args.clientMessageId,
  }
  state.chat.push(line)
  if (state.chat.length > ROOM_CHAT_BUFFER_MAX) state.chat.splice(0, state.chat.length - ROOM_CHAT_BUFFER_MAX)
  touch(seat, now)
  const view = chatLineView(state, line)
  emit(work, 'chat', { messages: [view] })
  return { messages: [view] }
}

function contextLine(line: RoomChatLine): RoomChatContextLine {
  return { display_name: line.displayName, body: line.body, created_at: iso(line.createdAt) as string }
}

// reportChatMessage, index.ts:4271-4354. Any signed-in socket may report, with or without a seat,
// own lines included. A repeated report answers ok and writes nothing. The answer waits for mp-api.
function chatReport(work: Work, cmd: RoomCmdInput & { op: 'chat_report' }): Record<string, unknown> | null {
  const { state, now } = work
  const { actor, args } = cmd
  if (actor.userId == null) throw new RoomError('unauthorized')
  const reporterUserId = actor.userId
  if (state.reports.some((report) => report.reporterUserId === reporterUserId && report.messageId === args.messageId)) return {}
  const line = state.chat.find((candidate) => candidate.id === args.messageId)
  if (!line) throw new RoomError('chat-message-not-found')
  const lastHour = state.reports.filter((report) => report.reporterUserId === reporterUserId && report.at >= now - ROOM_REPORT_RATE_WINDOW_MS)
  if (lastHour.length >= ROOM_REPORT_RATE_MAX) throw new RoomError('report-rate-limited')
  assertPendingRoom(state, reporterUserId, 'report')
  state.reports.push({ reporterUserId, messageId: line.id, at: now })
  if (state.reports.length > ROOM_REPORTS_MAX) state.reports.splice(0, state.reports.length - ROOM_REPORTS_MAX)
  const id = effectId(work)
  work.out.effects.push({
    id,
    kind: 'chat_report',
    roomId: state.id,
    roomCode: state.code,
    reporterUserId,
    reason: args.reason,
    reasonDetail: args.reasonDetail ?? null,
    message: { id: line.id, seatId: line.seatId, authorUserId: line.authorUserId, displayName: line.displayName, body: line.body, createdAt: line.createdAt },
    // The room's latest 20 lines at report time, oldest first (index.ts:4314-4331).
    context: state.chat.slice(-ROOM_REPORT_CONTEXT_MAX).map(contextLine),
  })
  pendingEffect(work, cmd.id, { effectId: id, kind: 'chat_report', messageId: line.id, targetUserId: null, action: null, banHours: null, permanent: false })
  return null
}

function banAction(args: MpChatModerateArgs): { action: 'ban' | 'unban'; banHours: number | null; permanent: boolean } {
  if (args.unban === true) return { action: 'unban', banHours: null, permanent: false }
  if (args.permanent === true) return { action: 'ban', banHours: null, permanent: true }
  return { action: 'ban', banHours: args.banHours ?? null, permanent: false }
}

// Who may moderate a seat, for a chat ban and for a name reset (refactor plan, section 3.3): the
// admin claim, or a moderator with a seat in the room. The local checks repeat what mp-api checks
// again against Postgres: a target seat with an account (0161:109-114, 0234) and, for a moderator,
// no protected target (0161:116-128, 0234). The admin has no protected target, as adminChatBan
// (index.ts:4105-4124) and moderation_reset_name (0234) today. `invalidTarget` is the legacy code
// of each path.
function moderationTarget(
  state: RoomState,
  actor: RoomActor,
  targetPlayerId: string,
  invalidTarget: 'invalid-chat-ban-target' | 'invalid-reset-name-target',
): { actorUserId: string; actorRole: 'admin' | 'moderator'; target: RoomSeat & { userId: string } } {
  if (actor.userId == null) throw new RoomError('forbidden')
  const actorSeat = state.seats.find((seat) => !seat.isCpu && seat.userId === actor.userId) ?? null
  const actorRole = actor.isAdmin ? 'admin' : actor.isModerator && actorSeat ? 'moderator' : null
  if (!actorRole) throw new RoomError('forbidden')
  const target = seatById(state, targetPlayerId)
  if (!target || target.isCpu || target.userId == null) throw new RoomError(invalidTarget)
  if (actorRole === 'moderator' && (target.userId === actor.userId || target.isModerator || target.isAdmin)) {
    throw new RoomError('chat-moderation-protected-target')
  }
  assertPendingRoom(state, actor.userId, 'moderation')
  return { actorUserId: actor.userId, actorRole, target: target as RoomSeat & { userId: string } }
}

function chatModerate(work: Work, cmd: RoomCmdInput & { op: 'chat_moderate' }): null {
  const { state } = work
  const { actor, args } = cmd
  const { actorUserId, actorRole, target } = moderationTarget(state, actor, args.targetPlayerId, 'invalid-chat-ban-target')
  const targetUserId = target.userId
  // The last 30 lines of the room and the last 10 of the target account, oldest first
  // (0161:172-196 picks them by seat; the line's author is the account that wrote it).
  const roomLines = state.chat.slice(-ROOM_MODERATION_ROOM_CONTEXT)
  const targetLines = state.chat.filter((line) => line.authorUserId === targetUserId).slice(-ROOM_MODERATION_TARGET_CONTEXT)
  const lines = [...new Set([...roomLines, ...targetLines])].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const id = effectId(work)
  const action = banAction(args)
  work.out.effects.push({
    id,
    kind: 'chat_moderate',
    roomId: state.id,
    roomCode: state.code,
    actorUserId,
    actorRole,
    targetUserId,
    targetSeatId: target.id,
    at: work.now,
    ...action,
    reason: args.reason ?? null,
    context: lines.map((line) => ({ ...contextLine(line), is_target: line.authorUserId === targetUserId })),
  })
  pendingEffect(work, cmd.id, {
    effectId: id,
    kind: 'chat_moderate',
    messageId: null,
    targetUserId,
    action: action.action,
    banHours: action.banHours,
    permanent: action.permanent,
  })
  return null
}

// admin_reset_name of a legacy room (moderationResetName, multiplayer-room/index.ts, and
// moderation_reset_name, 0234/0236/0242): the same roles and protected targets as a chat ban. The
// reset is mp-api's (mp_room_name_reset, 0253): the room renames the seat when it answers.
function nameReset(work: Work, cmd: RoomCmdInput & { op: 'name_reset' }): null {
  const { state } = work
  const { actorUserId, actorRole, target } = moderationTarget(state, cmd.actor, cmd.args.targetPlayerId, 'invalid-reset-name-target')
  if (cmd.args.kind === 'display_name') assertNameResetRoom(state, target.userId, work.now)
  const id = effectId(work)
  work.out.effects.push({
    id,
    kind: 'name_reset',
    roomId: state.id,
    roomCode: state.code,
    actorUserId,
    actorRole,
    targetUserId: target.userId,
    targetSeatId: target.id,
    at: work.now,
    resetKind: cmd.args.kind,
  })
  pendingEffect(work, cmd.id, {
    effectId: id,
    kind: 'name_reset',
    messageId: null,
    targetUserId: target.userId,
    action: null,
    banHours: null,
    permanent: false,
    resetKind: cmd.args.kind,
  })
  return null
}

// The new name of a reset account, as mp-api answered it (admin_reset_display_name writes
// 'Jogador' and 16 hex digits). Cleaned as a ticket's name is; anything else is no name.
function answeredResetName(result: Record<string, unknown> | undefined): string | null {
  const raw = result && Object.prototype.hasOwnProperty.call(result, 'displayName') ? result.displayName : undefined
  if (typeof raw !== 'string') return null
  const name = raw.replace(/\s+/g, ' ').trim()
  return name ? Array.from(name).slice(0, 24).join('') : null
}

// What admin_reset_display_name does to the stored copies of a legacy room (seats and chat rows),
// done to this room: every seat of the account and every line it wrote in the buffer take the new
// name. Seats go out as `player` events (the diff of reduceRoom); the lines a client holds are
// renamed by the seats that wrote them, in one `chat` event with no new line.
function renameAccount(work: Work, userId: string, name: string): void {
  const { state, now } = work
  for (const seat of state.seats) {
    if (seat.isCpu || seat.userId !== userId) continue
    seat.displayName = name
  }
  keepNameReset(state, userId, name, now)
  const playerIds = new Set<string>()
  for (const line of state.chat) {
    if (line.authorUserId !== userId) continue
    line.displayName = name
    playerIds.add(line.seatId)
  }
  if (playerIds.size > 0) emit(work, 'chat', { messages: [], renamed: { playerIds: [...playerIds].sort(), displayName: name } })
}

// The reset of an account's name the room still keeps at `now`.
function keptNameReset(state: RoomState, userId: string | null, now: number): RoomNameReset | undefined {
  if (userId == null) return undefined
  return state.nameResets.find((entry) => entry.userId === userId && now < entry.at + ROOM_NAME_RESET_KEEP_MS)
}

function dropOldNameResets(state: RoomState, now: number): void {
  if (state.nameResets.some((entry) => now >= entry.at + ROOM_NAME_RESET_KEEP_MS)) {
    state.nameResets = state.nameResets.filter((entry) => now < entry.at + ROOM_NAME_RESET_KEEP_MS)
  }
}

// The accounts that have, or may get, a kept reset: the kept ones and the targets of the resets of
// a name still waiting for mp-api (an answer after effect-timeout still renames). Only such an
// answer adds an account, so the kept list never passes ROOM_NAME_RESETS_MAX.
function nameResetAccounts(state: RoomState, now: number): Set<string> {
  const accounts = new Set(state.nameResets.filter((entry) => now < entry.at + ROOM_NAME_RESET_KEEP_MS).map((entry) => entry.userId))
  for (const record of state.cmds) {
    const pending = record.pending
    if (pending?.kind === 'name_reset' && pending.resetKind === 'display_name' && pending.targetUserId) accounts.add(pending.targetUserId)
  }
  return accounts
}

function assertNameResetRoom(state: RoomState, userId: string, now: number): void {
  const accounts = nameResetAccounts(state, now)
  if (!accounts.has(userId) && accounts.size >= ROOM_NAME_RESETS_MAX) throw new RoomError('name-reset-rate-limited')
}

// A new reset of the account replaces its kept one in place; the old ones go first.
function keepNameReset(state: RoomState, userId: string, name: string, now: number): void {
  dropOldNameResets(state, now)
  const kept = state.nameResets.find((entry) => entry.userId === userId)
  if (kept) {
    kept.displayName = name
    kept.at = now
  } else {
    state.nameResets.push({ userId, displayName: name, at: now })
  }
}

// A seated player asks for the gifts paid in this room: its gift checkout just answered paid
// (src/screens/Multiplayer.tsx). The room asks mp-api for the list (`gift_sync`) and acks at once;
// the notices arrive with the answer (handleGiftsAnswer), as a `gift` event. A legacy room shows a
// gift from the next snapshot after the payment; here the payer's client asks, and a read that a
// later one replaces in the outbox is never answered (roomOutboxCoalesceKey). Any status: a gift
// recorded before the room finished still shows in a finished room, as in a legacy one.
function giftSync(work: Work, actor: RoomActor): Record<string, unknown> {
  const { state, now } = work
  requireSeat(state, actor)
  const last = state.giftSync ?? null
  if (last && now - last.at < ROOM_GIFT_SYNC_MIN_MS) {
    // Inside the window: the read is due at its end (sendDueGiftRead), whoever asks and however
    // often. One read per window still: the mark is a time, never a second effect.
    last.dueAt = last.at + ROOM_GIFT_SYNC_MIN_MS
    return {}
  }
  sendGiftRead(work)
  return {}
}

function sendGiftRead(work: Work): void {
  const { state, now } = work
  const id = effectId(work)
  work.out.effects.push({ id, kind: 'gift_sync', roomId: state.id, roomCode: state.code })
  state.giftSync = { effectId: id, at: now }
}

// The read a `gift_sync` inside the window left due goes out at the first input from its time on
// (the alarm, roomDeadline, when no other input comes): the payer may close the tab right after
// paying. A `gift_sync` at that time sends it itself (giftSync) and clears the mark first.
function sendDueGiftRead(work: Work): void {
  const due = work.state.giftSync?.dueAt
  if (due != null && work.now >= due) sendGiftRead(work)
}

const GIFT_ID = /^[0-9a-f]{32}$/

function giftAccount(value: unknown): string | null | undefined {
  if (value === null) return null
  return typeof value === 'string' && UUID.test(value.toLowerCase()) ? value.toLowerCase() : undefined
}

// One gift of mp-api's answer (mp_room_gifts, 0254), or null when it is not one.
function readGift(value: unknown): RoomGift | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const field = (key: string) => (Object.prototype.hasOwnProperty.call(row, key) ? row[key] : undefined)
  const id = field('id')
  const at = field('at')
  const tier = field('tier')
  const payerUserId = giftAccount(field('payerUserId'))
  const recipientUserId = giftAccount(field('recipientUserId'))
  if (typeof id !== 'string' || !GIFT_ID.test(id)) return null
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0) return null
  if (tier !== 'member' && tier !== 'patron') return null
  if (payerUserId === undefined || recipientUserId === undefined) return null
  return { id, at, payerUserId, recipientUserId, tier }
}

// mp-api answered a gift_sync with the newest gifts of the room. New ones join the list (a gift the
// room holds is kept as it is), the newest ROOM_GIFTS_MAX stay, and the recipient of a new gift
// takes the member frame on its seats while the room is not finished (record_multiplayer_room_gift
// sets is_member on the recipient's open seats, 0238). The notices go out as a `gift` event (the
// diff of reduceRoom); the seats as `player` events.
function handleGiftsAnswer(work: Work, input: Extract<RoomInput, { type: 'effect_result' }>): void {
  const { state } = work
  // A read due after this one stays due (its mark is kept).
  state.giftSync = { ...state.giftSync, effectId: null, at: state.giftSync?.at ?? work.now }
  if (!input.ok) {
    log(work, 'warn', 'gift-sync-failed', { effectId: input.effectId, error: ackError(input.error, 'effect-failed') })
    return
  }
  const raw = input.result && Object.prototype.hasOwnProperty.call(input.result, 'gifts') ? input.result.gifts : undefined
  if (!Array.isArray(raw)) {
    log(work, 'warn', 'gift-sync-unreadable', { effectId: input.effectId })
    return
  }
  const gifts = raw.slice(-ROOM_GIFTS_MAX).map(readGift)
  const skipped = gifts.filter((gift) => gift == null).length
  if (skipped > 0) log(work, 'warn', 'gift-sync-skipped', { effectId: input.effectId, skipped })
  const known = new Set(state.gifts.map((gift) => gift.id))
  const added = gifts.filter((gift): gift is RoomGift => gift != null && !known.has(gift.id))
  if (added.length === 0) return
  const merged = [...state.gifts, ...added]
  merged.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  state.gifts = merged.slice(-ROOM_GIFTS_MAX)
  if (state.status === 'finished') return
  const kept = new Set(state.gifts.map((gift) => gift.id))
  const recipients = new Set(added.filter((gift) => kept.has(gift.id) && gift.recipientUserId).map((gift) => gift.recipientUserId as string))
  for (const seat of state.seats) {
    if (!seat.isCpu && seat.userId != null && seat.draftStatus !== 'left' && recipients.has(seat.userId)) seat.isMember = true
  }
}

function pendingEffect(work: Work, cmdId: string, pending: RoomPendingEffect): void {
  const record = work.state.cmds.find((entry) => entry.id === cmdId)
  if (record) record.pending = pending
}

// At most ROOM_PENDING_PER_USER_MAX commands of one account wait for mp-api at a time, and at most
// ROOM_PENDING_ROOM_MAX commands of the room have an effect with no answer (counting those past
// `effect-timeout`, whose records stay in `cmds` until it answers). A report also leaves the last
// ROOM_PENDING_MODERATION_RESERVE of them free, for moderation.
function assertPendingRoom(state: RoomState, userId: string, kind: 'report' | 'moderation'): void {
  const waiting = state.cmds.filter((record) => record.userId === userId && record.pending && !record.ack).length
  if (waiting >= ROOM_PENDING_PER_USER_MAX) throw new RoomError('too-many-pending')
  const pending = state.cmds.filter((record) => record.pending)
  if (pending.length >= ROOM_PENDING_ROOM_MAX) throw new RoomError('too-many-pending')
  if (kind === 'report' && pending.filter((record) => record.pending?.kind === 'chat_report').length >= ROOM_PENDING_ROOM_MAX - ROOM_PENDING_MODERATION_RESERVE) {
    throw new RoomError('too-many-pending')
  }
}

function presence(work: Work, actor: RoomActor, idle: boolean): void {
  const connection = work.state.connections.find((entry) => entry.socketId === actor.socketId)
  if (!connection) return
  connection.idleSince = idle ? connection.idleSince ?? work.now : null
}

function runCmd(work: Work, cmd: RoomCmdInput): Record<string, unknown> | null {
  const { state, now } = work
  if (!ROOM_SUPPORTED_OPS.has(cmd.op)) throw new RoomError(MP_UNSUPPORTED_OP_ERROR)
  // Any command is input from a person: the socket is not idle any more.
  if (cmd.op !== 'presence') presence(work, cmd.actor, false)
  const seat = roomSeatOfUser(state, cmd.actor.userId)
  if (seat && state.status !== 'finished') touch(seat, now)
  switch (cmd.op) {
    case 'join_seat':
      return joinSeat(work, cmd.actor)
    case 'leave':
      leave(work, cmd.actor)
      return {}
    case 'start_draft':
      startDraft(work, requireSeat(state, cmd.actor))
      return {}
    case 'draft_ops':
      return draftOps(work, cmd.actor, cmd.args)
    case 'confirm_draft':
      return confirmDraft(work, cmd.actor, cmd.args)
    case 'set_speed':
      setSpeed(work, cmd.actor, cmd.args.speed)
      return {}
    case 'ready':
      return readyCmd(work, cmd.actor, cmd.args.round)
    case 'chat_send':
      return chatSend(work, cmd.actor, cmd.args)
    case 'chat_report':
      return chatReport(work, cmd)
    case 'chat_moderate':
      return chatModerate(work, cmd)
    case 'name_reset':
      return nameReset(work, cmd)
    case 'gift_sync':
      return giftSync(work, cmd.actor)
    case 'presence':
      presence(work, cmd.actor, cmd.args.idle)
      return {}
    case 'resync': {
      const viewer = roomSeatOfUser(state, cmd.actor.userId)
      return { seq: state.seq, snapshot: roomSnapshot(state, viewer?.id ?? null, now), chat: roomChatHistory(state) }
    }
    default:
      throw new RoomError(MP_UNSUPPORTED_OP_ERROR)
  }
}

function ackOut(socketId: string, id: string, ack: RoomAckRecord): RoomAckOut {
  return { socketId, id, ok: ack.ok, ...(ack.error ? { error: ack.error } : {}), ...(ack.result ? { result: ack.result } : {}) }
}

function rememberCmd(state: RoomState, record: RoomCmdRecord): void {
  state.cmds.push(record)
  let extra = state.cmds.length - ROOM_CMD_IDS_MAX
  // The oldest answered ids go first. An id whose effect has not answered stays, also after its
  // `effect-timeout` ack: its late answer still changes the room (handleEffectResult). There are
  // at most ROOM_PENDING_ROOM_MAX of those, so the list stays at ROOM_CMD_IDS_MAX.
  for (let index = 0; extra > 0 && index < state.cmds.length;) {
    if (state.cmds[index].ack && !state.cmds[index].pending) {
      state.cmds.splice(index, 1)
      extra -= 1
    } else {
      index += 1
    }
  }
}

// The command id is the idempotency key (protocol.ts): the same id from the same account gets the
// first answer again and changes nothing. A resync is never cached: it reads the room as it is now.
function handleCmd(work: Work, cmd: RoomCmdInput): void {
  const { state, now } = work
  const previous = state.cmds.find((entry) => entry.id === cmd.id)
  if (previous) {
    if (previous.userId !== cmd.actor.userId) {
      work.out.acks.push(ackOut(cmd.actor.socketId, cmd.id, { ok: false, error: 'duplicate-cmd-id' }))
      return
    }
    previous.socketId = cmd.actor.socketId
    if (previous.ack) work.out.acks.push(ackOut(cmd.actor.socketId, cmd.id, storedAck(state, previous.ack)))
    return
  }
  const record: RoomCmdRecord = { id: cmd.id, userId: cmd.actor.userId, socketId: cmd.actor.socketId, at: now, ack: null }
  if (cmd.op !== 'resync') rememberCmd(state, record)
  let ack: RoomAckRecord | null
  try {
    const result = runCmd(work, cmd)
    ack = result ? { ok: true, result } : null
  } catch (error) {
    if (!(error instanceof RoomError)) throw error
    ack = { ok: false, error: error.message, ...(error.result ? { result: error.result } : {}) }
  }
  if (!ack) return
  if (cmd.op !== 'resync') record.ack = compactAck(cmd.op, ack)
  work.out.acks.push(ackOut(cmd.actor.socketId, cmd.id, ack))
}

// What a command record keeps of its answer: a chat_send keeps the id of its line only.
function compactAck(op: MpOp, ack: RoomAckRecord): RoomAckRecord {
  const messages = op === 'chat_send' && ack.ok ? ack.result?.messages : undefined
  const line = Array.isArray(messages) ? (messages[0] as Record<string, unknown> | undefined) : undefined
  return typeof line?.id === 'string' ? { ok: true, chatLineId: line.id } : ack
}

// The answer of a repeated id. A chat line that left the 200-line buffer answers with no line:
// the client already has it from the chat event or the history.
function storedAck(state: RoomState, ack: RoomAckRecord): RoomAckRecord {
  if (ack.chatLineId == null) return ack
  const line = state.chat.find((entry) => entry.id === ack.chatLineId)
  return { ok: true, result: { messages: line ? [chatLineView(state, line)] : [] } }
}

// A command whose effect did not answer in ROOM_EFFECT_TIMEOUT_MS gets `effect-timeout`. It keeps
// its pending effect, so a late answer still updates the room (handleEffectResult). A report that
// timed out can be sent again; mp-api refuses a second report of the same line by itself. An
// effect still without an answer after ROOM_PENDING_KEEP_MS is given up (its answer was lost).
function settlePending(work: Work): void {
  for (const record of work.state.cmds) settleRecord(work, record)
}

// Before a command: give up the effects past ROOM_PENDING_KEEP_MS, so the first command after a
// quiet room never counts them toward a cap (assertPendingRoom, the name reset accounts). The
// record of the command itself is left to settlePending: a repeated id gets its one ack there.
function giveUpPending(work: Work, cmdId: string): void {
  for (const record of work.state.cmds) {
    if (record.pending && record.id !== cmdId && work.now - record.at >= ROOM_PENDING_KEEP_MS) settleRecord(work, record)
  }
}

// One `effect-timeout` ack and one `effect-given-up` log per record, also when both fall due in
// the same input.
function settleRecord(work: Work, record: RoomCmdRecord): void {
  const { state, now } = work
  const pending = record.pending
  if (!pending) return
  if (!record.ack && now - record.at >= ROOM_EFFECT_TIMEOUT_MS) {
    record.ack = { ok: false, error: 'effect-timeout' }
    if (pending.kind === 'chat_report') dropReport(state, record.userId, pending.messageId)
    work.out.acks.push(ackOut(record.socketId, record.id, record.ack))
  }
  if (record.ack && now - record.at >= ROOM_PENDING_KEEP_MS) {
    delete record.pending
    log(work, 'warn', 'effect-given-up', { effectId: pending.effectId })
  }
}

function dropReport(state: RoomState, userId: string | null, messageId: string | null): void {
  state.reports = state.reports.filter((report) => !(report.reporterUserId === userId && report.messageId === messageId))
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/

// The end of a ban mp-api answered: epoch ms or an ISO time (the legacy RPC answers ISO), null
// for permanent. Missing or anything else: what the moderator asked, counted from now.
function answeredBanUntil(result: Record<string, unknown> | undefined, pending: RoomPendingEffect, now: number): number | null {
  const raw = result && Object.prototype.hasOwnProperty.call(result, 'bannedUntil') ? result.bannedUntil : undefined
  if (raw === null) return null
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw
  if (typeof raw === 'string' && ISO_TIME.test(raw)) {
    const parsed = Date.parse(raw)
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
  }
  if (pending.permanent || pending.banHours == null) return null
  return now + pending.banHours * 60 * 60 * 1000
}

// An effect answered. The first answer clears `pending`, so a repeated one changes nothing. An
// answer after `effect-timeout` still updates the room (the ban mp-api wrote is real) but sends no
// second ack.
function handleEffectResult(work: Work, input: Extract<RoomInput, { type: 'effect_result' }>): void {
  const { state, now } = work
  if (state.results && input.effectId === state.results.effectId) {
    handleResultsAnswer(work, input)
    return
  }
  if (state.giftSync?.effectId != null && input.effectId === state.giftSync.effectId) {
    handleGiftsAnswer(work, input)
    return
  }
  const record = state.cmds.find((entry) => entry.pending?.effectId === input.effectId)
  const pending = record?.pending
  if (!record || !pending) {
    // No command waits for it (a round_played, or a repeated answer): only a refusal is worth a line.
    if (!input.ok) log(work, 'warn', 'effect-failed', { effectId: input.effectId, error: ackError(input.error, 'effect-failed') })
    return
  }
  const late = record.ack != null
  delete record.pending
  let ack: RoomAckRecord
  if (!input.ok) {
    // mp-api refused (for example its own report limit across rooms, or a protected target it
    // found in Postgres). A refused report can be sent again later.
    if (pending.kind === 'chat_report') dropReport(state, record.userId, pending.messageId)
    ack = { ok: false, error: ackError(input.error, 'effect-failed') }
  } else if (pending.kind === 'chat_moderate' && pending.targetUserId) {
    // The room now knows the target's ban, so the next send is refused here (0237:107-122).
    if (pending.action === 'unban') {
      rememberBan(state, pending.targetUserId, null, now)
      ack = { ok: true, result: {} }
    } else {
      const until = answeredBanUntil(input.result, pending, now)
      rememberBan(state, pending.targetUserId, { until }, now)
      ack = { ok: true, result: { bannedUntil: iso(until) } }
    }
  } else if (pending.kind === 'name_reset') {
    // A club reset changes nothing the room shows (the club is not part of a seat here), nor does
    // the reset of an account deleted since (its target is gone: deleteAccount).
    const name = pending.resetKind === 'display_name' ? answeredResetName(input.result) : null
    if (name && pending.targetUserId) renameAccount(work, pending.targetUserId, name)
    else if (!name && pending.resetKind === 'display_name') log(work, 'warn', 'name-reset-without-name', { effectId: input.effectId })
    ack = { ok: true, result: { kind: pending.resetKind ?? 'display_name', ...(name ? { displayName: name } : {}) } }
  } else {
    ack = { ok: true, result: {} }
  }
  if (late) return
  record.ack = ack
  work.out.acks.push(ackOut(record.socketId, record.id, ack))
}

// The answer of room_results: the points of each human seat (the `points` event). A refusal
// leaves evidence, as persistMultiplayerResultsSafely logs today (index.ts:2148-2154); the room
// stays finished either way.
function handleResultsAnswer(work: Work, input: Extract<RoomInput, { type: 'effect_result' }>): void {
  const { state } = work
  const results = state.results as RoomResults
  if (!input.ok) {
    log(work, 'error', 'room-results-failed', { effectId: input.effectId, error: ackError(input.error, 'effect-failed') })
    return
  }
  const points = readPoints(state, input.result?.rankingPointsByPlayerId)
  if (!points) {
    log(work, 'warn', 'room-results-without-points', { effectId: input.effectId })
    return
  }
  results.points = points
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

// The room view without the fields that change on every write.
function roomKey(state: RoomState): string {
  const room = roomView(state, false)
  delete room.updated_at
  return JSON.stringify(room)
}

// The public seat view without presence, which has its own event.
function seatKey(state: RoomState, seat: RoomSeat): string {
  const row = seatView(state, seat, null, 0)
  delete row.last_seen_at
  delete row.presence_idle
  delete row.presence_connected
  return JSON.stringify(row)
}

function presenceKey(state: RoomState, seat: RoomSeat): string {
  const connections = userConnections(state, seat.userId)
  return `${connections.length > 0}:${userIdleSince(connections) != null}`
}

function giftKey(state: RoomState): string {
  return state.gifts.length > 0 ? JSON.stringify(roomGiftNotices(state)) : ''
}

function humanCount(state: RoomState): number {
  return state.seats.filter(activeHuman).length
}

// One input in, the next state and what to send out. Throws only on a caller bug (an input the
// shell must never build); a refused command is an ack with an error, never a throw.
export function reduceRoom(previous: RoomState, input: RoomInput, now: number, deps: RoomDeps): RoomOutput {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('mp-room: invalid now')
  const state = structuredClone(previous)
  const work: Work = { state, now, deps, out: { state, events: [], acks: [], effects: [], logs: [] } }
  const seatsBefore = new Map(state.seats.map((seat) => [seat.id, seatKey(state, seat)]))
  const presenceBefore = new Map(state.seats.map((seat) => [seat.id, presenceKey(state, seat)]))
  const roomBefore = roomKey(state)
  const statusBefore = state.status
  const liveBefore = state.live ? `${state.live.round}:${state.live.startedAt}` : null
  const readyBefore = JSON.stringify(state.live?.ready ?? [])
  const pointsBefore = JSON.stringify(state.results?.points ?? null)
  const giftsBefore = giftKey(state)

  switch (input.type) {
    case 'connect': {
      const { actor } = input
      if (!state.connections.some((entry) => entry.socketId === actor.socketId)) {
        state.connections.push({ socketId: actor.socketId, userId: actor.userId, idleSince: null })
      }
      rememberTicketBan(state, actor, now)
      const seat = roomSeatOfUser(state, actor.userId)
      if (seat && state.status !== 'finished') touch(seat, now)
      break
    }
    case 'disconnect': {
      const connection = state.connections.find((entry) => entry.socketId === input.socketId)
      state.connections = state.connections.filter((entry) => entry.socketId !== input.socketId)
      const seat = connection ? roomSeatOfUser(state, connection.userId) : null
      if (seat && connection && state.status !== 'finished') {
        if (connection.idleSince == null) {
          // The seat was seen until now.
          touch(seat, now)
        } else {
          // An idle socket was beating with last_seen = now - 91 s (now - 181 s after 10 min of
          // idle) until it closed: the seat keeps what that beat gave it, ~89 s more.
          const lag = now - connection.idleSince >= ROOM_IDLE_EVICTION_MS ? ROOM_IDLE_EVICTED_BEAT_LAG_MS : ROOM_IDLE_BEAT_LAG_MS
          touch(seat, now - lag)
        }
      }
      break
    }
    case 'cmd':
      giveUpPending(work, input.id)
      handleCmd(work, input)
      break
    case 'alarm':
      break
    case 'effect_result':
      handleEffectResult(work, input)
      break
    case 'chat_ban':
      if (UUID.test(input.userId)) rememberBan(state, input.userId, input.ban, now)
      break
    case 'account_auth':
      if (Number.isSafeInteger(input.at)) applyAccountAuth(state, input.accounts, Math.min(input.at, now))
      break
    case 'account_deleted':
      if (UUID.test(input.userId)) deleteAccount(work, input.userId, input.repeat === true)
      break
  }

  sendDueGiftRead(work)
  settlePending(work)
  settle(work)

  // What changed goes out as events: seats first (slot order), then the room, so a client that
  // applies them in order never sees a host or a status that points at a seat it does not know.
  const changedSeats: RoomSeat[] = []
  const presenceSeats: RoomSeat[] = []
  for (const seat of [...state.seats].sort(bySlot)) {
    if (seatsBefore.get(seat.id) !== seatKey(state, seat)) changedSeats.push(seat)
    else if (presenceBefore.get(seat.id) !== presenceKey(state, seat)) presenceSeats.push(seat)
  }
  const removed = [...seatsBefore.keys()].filter((id) => !state.seats.some((seat) => seat.id === id))
  const roomChanged = roomKey(state) !== roomBefore
  if (changedSeats.length > 0 || removed.length > 0 || roomChanged) state.updatedAt = now
  for (const seat of changedSeats) emit(work, 'player', { player: seatView(state, seat, null, now) })
  for (const seat of presenceSeats) {
    const view = seatView(state, seat, null, now)
    emit(work, 'presence', {
      playerId: seat.id,
      connected: view.presence_connected,
      idle: view.presence_idle,
      lastSeenAt: view.last_seen_at,
    })
  }
  // A left row can go away (a CPU takes its slot at the start): the room event carries the full
  // list of seat ids, so a client drops the rows it no longer has.
  if (roomChanged || removed.length > 0) {
    emit(work, 'room', { room: roomView(state, false), playerIds: [...state.seats].sort(bySlot).map((seat) => seat.id) })
  }
  // The gift notices, when the list or a name in it changed (a new gift, a seat renamed or gone).
  if (giftKey(state) !== giftsBefore) emit(work, 'gift', { giftEvents: roomGiftNotices(state) })
  // Then the round, once per kickoff (the only event that carries a live_state), the ready set
  // and the points: small deltas on the live_state the client holds.
  const live = state.live
  if (live && `${live.round}:${live.startedAt}` !== liveBefore) {
    emit(work, 'round', { round: live.round, liveState: liveView(state) })
  } else if (live && JSON.stringify(live.ready) !== readyBefore) {
    emit(work, 'ready', { round: live.round, readyPlayerIds: [...live.ready] })
  }
  if (state.results?.points && JSON.stringify(state.results.points) !== pointsBefore) {
    emit(work, 'points', { round: state.currentRound, rankingPointsByPlayerId: { ...state.results.points } })
  }
  if (state.status === 'finished' && statusBefore !== 'finished') {
    const championPlayerId = live && typeof live.state.championPlayerId === 'string' ? live.state.championPlayerId : null
    emit(work, 'finish', { reason: state.finishReason, round: state.currentRound, championPlayerId: state.finishReason === 'complete' ? championPlayerId : null })
  }
  if (state.status !== statusBefore) {
    work.out.effects.push({
      id: effectId(work),
      kind: 'room_status',
      roomId: state.id,
      status: state.status,
      humanCount: humanCount(state),
      at: now,
      reason: state.status === 'finished' ? state.finishReason : null,
    })
  }
  return work.out
}

// A new room with its creator in the first seat and as host (createRoom, index.ts:2511-2640). mp-api
// validates the competition, the capacity, the limits and the membership before it calls this.
export function createRoom(init: RoomInit, now: number, deps: RoomDeps): RoomOutput {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('mp-room: invalid now')
  if (!UUID.test(init.id) || !/^[A-Z0-9]{4,8}$/.test(init.code)) throw new Error('mp-room: invalid room id or code')
  if (!Number.isSafeInteger(init.capacity) || init.capacity < ROOM_MIN_HUMANS || init.capacity > 64) throw new Error('mp-room: invalid capacity')
  if (!Number.isSafeInteger(init.seed) || init.seed < 0 || init.seed > 0xffffffff) throw new Error('mp-room: invalid seed')
  if (!Number.isSafeInteger(init.engineVersion) || init.engineVersion < 1) throw new Error('mp-room: invalid engine version')
  if (init.creator.userId == null || !UUID.test(init.creator.userId)) throw new Error('mp-room: the creator needs an account')
  const settings = init.settings
  const state: RoomState = {
    v: 1,
    id: init.id,
    code: init.code,
    visibility: init.visibility === 'private' ? 'private' : 'public',
    competition: init.competition,
    league: init.league,
    mode: init.mode,
    capacity: init.capacity,
    seed: init.seed,
    engineVersion: init.engineVersion,
    creatorUserId: init.creator.userId,
    createdAt: now,
    updatedAt: now,
    status: 'lobby',
    hostSeatId: null,
    hostReassignedAt: null,
    lobbyReadyAt: null,
    autoStartRetryAt: null,
    startedAt: null,
    finishedAt: null,
    finishReason: null,
    currentRound: 0,
    roundReadyAt: null,
    live: null,
    replayPoolHash: null,
    results: null,
    settings: {
      // index.ts:2565-2582: 'fast' unless the creator asked for 'normal'.
      roundSpeed: settings.roundSpeed === 'normal' ? 'normal' : 'fast',
      stars: settings.stars === true,
      playStyle: settings.playStyle === 'defensive' || settings.playStyle === 'offensive' ? settings.playStyle : null,
      encyclopedia: settings.encyclopedia === true,
      memberRoom: settings.memberRoom === true,
    },
    seats: [],
    connections: [],
    chat: [],
    chatBans: [],
    chatUnbans: [],
    nameResets: [],
    gifts: [],
    giftSync: null,
    reports: [],
    seq: 0,
    events: [],
    eventBytes: 0,
    cmds: [],
    effectSeq: 0,
  }
  const work: Work = { state, now, deps, out: { state, events: [], acks: [], effects: [], logs: [] } }
  const { playerId } = joinSeat(work, init.creator) as { playerId: string }
  state.hostSeatId = playerId
  settleLobbyReadiness(work)
  return work.out
}
