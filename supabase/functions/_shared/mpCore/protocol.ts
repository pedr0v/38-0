// Wire schema of the multiplayer room WebSocket (issue #1, "Protocol"; refactor plan sections 3.1,
// 3.3 and Phase 3). This module validates both directions and is the only place frames are
// serialized.
//
// It runs unchanged in Deno, Cloudflare Workers, Node (Vitest) and the browser bundle: relative
// imports with explicit `.ts` extensions, type-only imports for types, no runtime-specific API and
// no dependency.
//
// Frames are JSON text. Binary frames are not part of the protocol. The key `type` names the frame.
// An event names its kind in `event`, because one JSON object cannot hold two `type` keys.
//
// Client -> server: `hello` (always the first frame), `auth` (after each token refresh), `cmd`.
// Server -> client: `welcome`, `ack`, `event`. Every server frame carries `serverTime`.
import { validClientBuildId } from '../../../../src/clientBuild.ts'
import { LIVE_DRAFT_LIST_MAX, LIVE_DRAFT_ROUNDS, type LiveDraftView } from '../../../../src/multiplayerLiveDraft.ts'
import { int } from '../rowValues.ts'

// The wire shapes below repeat four client types instead of importing them: src/multiplayer.ts
// pulls the whole client graph (React, analytics, Vite globals), which neither `deno check` nor the
// Workers type-check can load. The client transport is where they meet the client's own types.

/**
 * One recorded draft action, as `MultiplayerDraftTraceOp`: ['r'] re-roll, ['p', player, slot] pick,
 * ['s', from, to] move of a signed player between two slots (#254).
 */
export type MpDraftOp = ['r'] | ['p', number, number] | ['s', number, number]
/** As `MultiplayerLiveSpeed`. */
export type MpLiveSpeed = 'normal' | 'fast'
/** One chat line, in the shape of today's send_chat and list_chat answers (`MultiplayerChatMessage`). */
export type MpChatMessage = Record<string, unknown>
/** The current {room, players} shape (`MultiplayerSnapshot`). The renderers own its fields. */
export interface MpSnapshot {
  room: Record<string, unknown>
  players: Record<string, unknown>[]
}

export const MP_PROTOCOL_VERSION = 1
export type MpProtocolVersion = typeof MP_PROTOCOL_VERSION

// WebSocket close codes. 4409 is the socket form of CLIENT_BUILD_STALE_ERROR (src/clientBuild.ts).
export const MP_CLOSE_CODES = {
  badHello: 4400,
  ticketInvalid: 4401,
  forbidden: 4403,
  clientBuildStale: 4409,
  roomGone: 4410,
  rateLimited: 4429,
  restart: 1012,
} as const
export type MpCloseCode = (typeof MP_CLOSE_CODES)[keyof typeof MP_CLOSE_CODES]

// ---------------------------------------------------------------------------------------------
// Limits. Values that exist in today's code are mirrored with their source. The Edge Function
// keeps them private, and src/multiplayerDraft.ts cannot be imported here (it loads the squad
// pools), so tests/mp-core-protocol.test.ts pins the mirrored values that are exported there.
// ---------------------------------------------------------------------------------------------

// Largest client frame, in UTF-16 code units, checked before JSON.parse.
// The largest frames a client really sends are a full draft_ops delta:
//   envelope  {"type":"cmd","id":"<36>","op":"draft_ops","args":{"fromIndex":0,"ops":[]}}  = 107
//   ops       80 x ["p",999,999] (13) + 79 commas                                        = 1119
//   total                                                                                 = 1226
// and the confirm_draft that follows it, with the whole trace again and the XI:
//   envelope  {"type":"cmd","id":"<36>","op":"confirm_draft","args":{"ops":[],"xi":[]}}  = 105
//   ops       as above                                                                   = 1119
//   xi        11 x {"pos":"ZAG","name":"<28>","overall":99} + 10 commas                 =  714
//   total                                                                                 = 1938
// (2345 at the caps of a 64-char name and a 3-digit rating; 3478 for 28-char names written by a
// client that escapes every character as \uXXXX).
// Three frames can be longer, but only at caps that no real client reaches: a hello with a
// 512-char ticket and 16 capabilities with 32-char names (1405), and a chat_send (571) or a
// chat_moderate (573) whose every character is an emoji, two UTF-16 units each. Written by a
// client that escapes both halves of every pair as \uXXXX, those two are 2371 and 2573.
// 4096 leaves room above all of them, for whitespace and for a chat body that arrives longer
// than 180 and is cut, as the Edge Function cuts it today.
export const MP_MAX_CLIENT_FRAME_LENGTH = 4096

// The ticket is opaque here: base64url text with dots. Never log it or put it in an error.
export const MP_TICKET_MAX_LENGTH = 512
const TICKET_PATTERN = /^[A-Za-z0-9_.-]+$/

export const MP_CAPABILITIES_MAX = 16
export const MP_CAPABILITY_LEVEL_MAX = 255
const CAPABILITY_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]{0,31}$/

// Shape bounds only. Whether a version or a fingerprint is accepted is the room's decision.
export const MP_ENGINE_VERSION_MAX = 9999
// ENGINE_FINGERPRINT is a SHA-256 in lowercase hex (src/engine/engineFingerprint.generated.ts).
const ENGINE_FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/

// cleanUuid, supabase/functions/multiplayer-room/index.ts:642-647. It takes either case; the
// readers here hand every UUID over in lower case (`readUuid`).
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// cleanClientId, supabase/functions/multiplayer-room/index.ts:636-640.
const CLIENT_MESSAGE_ID_PATTERN = /^[a-z0-9:_-]{8,96}$/i

// cleanChatBody, supabase/functions/multiplayer-room/index.ts:1601-1605, and the column
// (char_length(body) between 1 and 180, migration 0017). Counted in code points, as char_length.
export const MP_CHAT_BODY_MAX = 180
// CHAT_REPORT_REASONS, supabase/functions/multiplayer-room/index.ts:424.
export const MP_CHAT_REPORT_REASONS = ['hate', 'harassment', 'spam', 'impersonation', 'other'] as const
// cleanReportReasonDetail, supabase/functions/multiplayer-room/index.ts:469-472.
export const MP_CHAT_REPORT_DETAIL_MAX = 120
// updateChatBan, supabase/functions/_shared/chatBan.ts:62, and migration 0161:146.
export const MP_CHAT_BAN_REASON_MAX = 200
// multiplayer_chat_moderator_ban, migration 0161:105 (0 < hours <= 87600, ten years).
export const MP_CHAT_BAN_HOURS_MAX = 87_600

// DRAFT_TRACE_OPS_MAX, src/multiplayerDraft.ts:25.
export const MP_DRAFT_OPS_MAX = 80
// Today's sanitizeDraftTraceOps (src/multiplayerDraft.ts:28-50) has no upper bound for the two
// indexes of a pick. The largest squad has 61 players and an XI has 11 slots, so three digits are
// far above both. The draft replay still decides whether a pick is legal.
export const MP_DRAFT_OP_INDEX_MAX = 999
// An XI has 11 players (every formation of src/engine/formations.ts).
export const MP_XI_SIZE = 11
// The longest player name of the squad data has 28 characters; the replay compares the name as it
// came, so the cap only bounds the frame. A rating is 1..99 today.
export const MP_XI_NAME_MAX = 64
export const MP_XI_OVERALL_MAX = 999
// A position code of src/data/types.ts (`Pos`: GOL, LD, ZAG, ...), by format only.
const XI_POS_PATTERN = /^[A-Z]{2,3}$/
// No limit exists today. The longest competition has 38 rounds (a 20-seat round robin).
export const MP_ROUND_MAX = 999

// Server frames: a seat id and an event name are bounded strings, so a newer server can add
// values without breaking this client.
export const MP_PLAYER_ID_MAX_LENGTH = 64
export const MP_EVENT_TYPE_MAX_LENGTH = 64

const ACK_ERROR_PATTERN = /^[a-z0-9-]{1,64}$/
// The Phase 3 reducer answers a reserved op with this ack error.
export const MP_UNSUPPORTED_OP_ERROR = 'unsupported-op'

// ---------------------------------------------------------------------------------------------
// Client -> server
// ---------------------------------------------------------------------------------------------

// Capability name -> level, a small non-negative integer. Example: {liveDraft: 1, weekendGroups: 1}.
export type MpCapabilities = Record<string, number>

export interface MpHelloMessage {
  type: 'hello'
  v: MpProtocolVersion
  // No ticket means spectator.
  ticket?: string
  clientBuildId: string
  engineVersion: number
  engineFingerprint: string
  // The last event this client applied. The server sends what is missing, or a snapshot.
  lastSeq?: number
  capabilities?: MpCapabilities
}

export interface MpAuthMessage {
  type: 'auth'
  ticket: string
}

export type MpNoArgs = Record<string, never>

// A delta of the seat's draft trace: `ops` are the ops from position `fromIndex` on.
export interface MpDraftOpsArgs {
  fromIndex: number
  ops: MpDraftOp[]
}

/** One player of an XI, as `XIEntry` (src/engine/sim.ts): the position of the slot, name, rating. */
// A type, not an interface, so an XI of the protocol is a row (Record<string, unknown>) as well.
export type MpXiEntry = {
  pos: string
  name: string
  overall: number
}

// The confirm of a draft, as today's confirm_draft body (multiplayer-room/index.ts confirmDraft):
// the whole trace and the XI it gives. The room replays the trace on its own pool and keeps the
// replayed XI; the stored trace (draft_ops) must be a prefix of `ops`, so an F5 redraft over
// squads already seen is refused, and a delta lost on the way is not. The XI is the client's
// claim: compared with the replay, and kept only when the replay cannot decide (fail-open).
export interface MpConfirmDraftArgs {
  ops: MpDraftOp[]
  xi: MpXiEntry[]
}

export interface MpSetSpeedArgs {
  speed: MpLiveSpeed
}

export interface MpReadyArgs {
  round: number
}

export interface MpChatSendArgs {
  clientMessageId: string
  body: string
}

export type MpChatReportReason = (typeof MP_CHAT_REPORT_REASONS)[number]

// Today's report_chat_message arguments: message_id, reason, reason_detail.
export interface MpChatReportArgs {
  messageId: string
  reason: MpChatReportReason
  reasonDetail?: string
}

interface MpChatModerateTarget {
  targetPlayerId: string
  reason?: string
}

// Exactly one of banHours, permanent and unban.
export type MpChatModerateArgs =
  | (MpChatModerateTarget & { banHours: number; permanent?: never; unban?: never })
  | (MpChatModerateTarget & { permanent: true; banHours?: never; unban?: never })
  | (MpChatModerateTarget & { unban: true; banHours?: never; permanent?: never })

// moderationResetName, multiplayer-room/index.ts (admin_reset_name): the name of a seat's account
// (`display_name`) or the three free texts of its club (`club_name`), migration 0234.
export const MP_NAME_RESET_KINDS = ['display_name', 'club_name'] as const
export type MpNameResetKind = (typeof MP_NAME_RESET_KINDS)[number]

export interface MpNameResetArgs {
  targetPlayerId: string
  kind: MpNameResetKind
}

export interface MpPresenceArgs {
  idle: boolean
}

// Reserved for Phase 4. The ranked list of the seat for this round; an empty list clears it.
export interface MpLiveDraftActArgs {
  round: number
  squadIndexes: number[]
}

export interface MpCmdArgs {
  join_seat: MpNoArgs
  leave: MpNoArgs
  start_draft: MpNoArgs
  draft_ops: MpDraftOpsArgs
  confirm_draft: MpConfirmDraftArgs
  set_speed: MpSetSpeedArgs
  ready: MpReadyArgs
  chat_send: MpChatSendArgs
  chat_report: MpChatReportArgs
  chat_moderate: MpChatModerateArgs
  name_reset: MpNameResetArgs
  // A seated player asks the room to read the gifts paid in it (a gift checkout of this room just
  // answered paid). No arguments: what the room shows comes from Postgres through mp-api, never
  // from the client (mpCore/room.ts, giftSync).
  gift_sync: MpNoArgs
  presence: MpPresenceArgs
  resync: MpNoArgs
  live_draft_act: MpLiveDraftActArgs
}

export type MpOp = keyof MpCmdArgs

// `id` is a client UUID, the idempotency key of the command, read in lower case. The ack repeats it.
export type MpCmdMessage = {
  [O in MpOp]: { type: 'cmd'; id: string; op: O; args: MpCmdArgs[O] }
}[MpOp]

export type MpClientMessage = MpHelloMessage | MpAuthMessage | MpCmdMessage

export const MP_CLIENT_PARSE_ERRORS = [
  'not-text',
  'too-large',
  'bad-json',
  'bad-frame',
  'unknown-type',
  'unsupported-version',
  'bad-hello',
  'bad-auth',
  'bad-cmd',
  'unknown-op',
  'bad-args',
] as const
export type MpClientParseError = (typeof MP_CLIENT_PARSE_ERRORS)[number]

// `id` is set when the frame was a cmd with a valid id, so the server can still send an ack.
export type MpClientParseResult =
  | { ok: true; message: MpClientMessage }
  | { ok: false; error: MpClientParseError; id?: string }

// ---------------------------------------------------------------------------------------------
// Server -> client
// ---------------------------------------------------------------------------------------------

export const MP_EVENT_TYPES = [
  'room',
  'player',
  'draft',
  'round',
  'ready',
  'finish',
  'points',
  'chat',
  'gift',
  'presence',
  'live_draft',
] as const
export type MpEventType = (typeof MP_EVENT_TYPES)[number]

// A JSON object whose fields the reducer defines. The schema checks only that it is an object.
export type MpEventPayload = Record<string, unknown>

// The public notice of a paid gift (PublicRoomGiftEvent, _shared/roomGiftEvents.ts): names and the
// tier, never an account id. `at` is an ISO time.
export interface MpGiftNotice {
  id: string
  at: string
  payerName: string
  recipientName: string
  tier: 'member' | 'patron'
}

export interface MpEventData {
  room: MpEventPayload
  player: MpEventPayload
  draft: MpEventPayload
  round: MpEventPayload
  ready: MpEventPayload
  finish: MpEventPayload
  points: MpEventPayload
  // Same shape as today's send_chat and list_chat answers. A moderator's name reset adds `renamed`
  // ({playerIds, displayName}: the lines of those seats take the name); the deletion of an account
  // adds `removed`, the ids of the lines it wrote, which leave the chat.
  chat: { messages: MpChatMessage[]; renamed?: { playerIds: string[]; displayName: string }; removed?: string[] }
  // Every gift notice of the room, newest last (at most 20): the list a snapshot carries in
  // room.settings.giftEvents. Sent when the list or a name in it changes.
  gift: { giftEvents: MpGiftNotice[] }
  presence: MpEventPayload
  // Reserved for Phase 4: the live draft view for this socket's role.
  live_draft: { view: LiveDraftView }
}

// `seq` grows by one per event. A gap means the client missed events and must resync.
export type MpEventMessage = {
  [T in MpEventType]: { type: 'event'; seq: number; event: T; data: MpEventData[T]; serverTime: number }
}[MpEventType]

// An event this build does not know. The envelope is checked; `data` is what the server sent.
export interface MpUnknownEventMessage {
  type: 'event'
  seq: number
  event: string
  data: unknown
  serverTime: number
}

interface MpWelcomeBase {
  type: 'welcome'
  v: MpProtocolVersion
  // The last event already contained in `snapshot`.
  seq: number
  serverTime: number
  capabilities: MpCapabilities
  // Reserved for Phase 4: the live draft view for this socket's role.
  liveDraft?: LiveDraftView
  // The current {room, players} shape, so the renderers stay the same.
  snapshot: MpSnapshot
  // The last lines of the chat, oldest first (today's list_chat answer), so a socket that opens
  // needs no `resync` (a second snapshot) to show the chat. Absent from a room of before 2026-11-28.
  chat?: MpChatMessage[]
}

export type MpWelcomeMessage =
  | (MpWelcomeBase & { role: 'seat'; playerId: string })
  | (MpWelcomeBase & { role: 'spectator'; playerId?: never })

export type MpAckResult = Record<string, unknown>

interface MpAckBase {
  type: 'ack'
  id: string
  result?: MpAckResult
  serverTime: number
}

export type MpAckMessage =
  | (MpAckBase & { ok: true; error?: never })
  | (MpAckBase & { ok: false; error: string })

export type MpServerMessage = MpWelcomeMessage | MpAckMessage | MpEventMessage

export const MP_SERVER_PARSE_ERRORS = [
  'not-text',
  'bad-json',
  'bad-frame',
  'unknown-type',
  'unsupported-version',
  'bad-welcome',
  'bad-ack',
  'bad-event',
] as const
export type MpServerParseError = (typeof MP_SERVER_PARSE_ERRORS)[number]

// `known: false` is an event of a kind this build does not know: the client can resync.
export type MpServerParseResult =
  | { ok: true; known: true; message: MpServerMessage }
  | { ok: true; known: false; message: MpUnknownEventMessage }
  | { ok: false; error: MpServerParseError }

// ---------------------------------------------------------------------------------------------
// Readers. Each one builds a new object with the known fields only, in a fixed key order, so the
// same code checks an incoming frame and gives an outgoing frame its canonical form.
// ---------------------------------------------------------------------------------------------

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Own keys only, so a polluted Object.prototype cannot supply a field.
function own(object: Json, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined
}

function intIn(value: unknown, min: number, max: number): number | null {
  const n = int(value)
  if (n == null || n < min || n > max) return null
  // JSON can carry -0. The output never does.
  return n === 0 ? 0 : n
}

// A UUID in lower case, or null. The cmd id is the idempotency key of the command, so the same id
// written in another case must be the same key; the other ids are compared with the room's own.
function readUuid(value: unknown): string | null {
  return typeof value === 'string' && value.length === 36 && UUID_PATTERN.test(value) ? value.toLowerCase() : null
}

function isTicket(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MP_TICKET_MAX_LENGTH && TICKET_PATTERN.test(value)
}

// Removed from user text: the C0 controls that are not whitespace (NUL among them; Postgres
// refuses it in text and jsonb), DEL and the C1 controls, the bidi embeddings and overrides
// (U+202A..U+202E) and isolates (U+2066..U+2069), which reorder what the other players read, and
// any surrogate without its pair (JSON can carry one; it is not a character). Tab, line breaks
// and the other whitespace become one space below. LRM and RLM (U+200E, U+200F), ZWJ and the
// marks other scripts use stay.
const REMOVED_FROM_TEXT = /(?![\t\n\v\f\r])\p{Cc}|[\u202a-\u202e\u2066-\u2069]|\p{Cs}/gu

// One line of user text: the characters above removed, whitespace collapsed, trimmed and cut at
// `max` code points, so the cut never splits a pair. The Edge Function today collapses, trims and
// cuts in UTF-16 units (cleanReportReasonDetail, supabase/functions/multiplayer-room/index.ts:469-472).
// Null when nothing is left.
function cleanLine(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const line = value.replace(REMOVED_FROM_TEXT, '').replace(/\s+/g, ' ').trim()
  return Array.from(line).slice(0, max).join('').trim() || null
}

// An optional line: '' when absent, null or empty; null when it is not text.
function optionalLine(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return ''
  return typeof value === 'string' ? cleanLine(value, max) ?? '' : null
}

// A name that must never become a key of an output object.
function unsafeKey(key: string): boolean {
  return key === 'prototype' || key in Object.prototype
}

function readCapabilities(value: unknown): MpCapabilities | null {
  if (!isObject(value)) return null
  const names = Object.keys(value)
  if (names.length > MP_CAPABILITIES_MAX) return null
  const out: MpCapabilities = {}
  for (const name of names) {
    // A name outside the pattern is dropped, so the other capabilities still count.
    if (!CAPABILITY_NAME_PATTERN.test(name) || unsafeKey(name)) continue
    const level = intIn(value[name], 0, MP_CAPABILITY_LEVEL_MAX)
    if (level == null) return null
    out[name] = level
  }
  return out
}

function readHello(frame: Json): MpHelloMessage | 'bad-hello' | 'unsupported-version' {
  const v = intIn(own(frame, 'v'), 1, Number.MAX_SAFE_INTEGER)
  if (v == null) return 'bad-hello'
  // The other fields belong to that version, so they are not read.
  if (v !== MP_PROTOCOL_VERSION) return 'unsupported-version'
  const ticket = own(frame, 'ticket')
  const clientBuildId = own(frame, 'clientBuildId')
  const engineVersion = intIn(own(frame, 'engineVersion'), 1, MP_ENGINE_VERSION_MAX)
  const engineFingerprint = own(frame, 'engineFingerprint')
  const lastSeq = own(frame, 'lastSeq')
  const rawCapabilities = own(frame, 'capabilities')
  const capabilities = rawCapabilities === undefined ? undefined : readCapabilities(rawCapabilities)
  if (ticket !== undefined && !isTicket(ticket)) return 'bad-hello'
  if (!validClientBuildId(clientBuildId) || engineVersion == null) return 'bad-hello'
  if (typeof engineFingerprint !== 'string' || !ENGINE_FINGERPRINT_PATTERN.test(engineFingerprint)) return 'bad-hello'
  const seq = lastSeq === undefined ? undefined : intIn(lastSeq, 0, Number.MAX_SAFE_INTEGER)
  if (seq === null) return 'bad-hello'
  if (capabilities === null) return 'bad-hello'
  return {
    type: 'hello',
    v: MP_PROTOCOL_VERSION,
    ...(ticket !== undefined ? { ticket } : {}),
    clientBuildId,
    engineVersion,
    engineFingerprint,
    ...(seq !== undefined ? { lastSeq: seq } : {}),
    ...(capabilities ? { capabilities } : {}),
  }
}

function readAuth(frame: Json): MpAuthMessage | null {
  const ticket = own(frame, 'ticket')
  return isTicket(ticket) ? { type: 'auth', ticket } : null
}

const noArgs = (): MpNoArgs => ({})

// The same rules as sanitizeDraftTraceOps (src/multiplayerDraft.ts:32-65), plus the index cap and
// an exact length for a pick (a move has one there too).
function readDraftOps(value: unknown): MpDraftOp[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MP_DRAFT_OPS_MAX) return null
  const out: MpDraftOp[] = []
  for (const op of value) {
    if (!Array.isArray(op)) return null
    if (op[0] === 'r' && op.length === 1) {
      out.push(['r'])
      continue
    }
    const first = intIn(op[1], 0, MP_DRAFT_OP_INDEX_MAX)
    const second = intIn(op[2], 0, MP_DRAFT_OP_INDEX_MAX)
    if ((op[0] !== 'p' && op[0] !== 's') || op.length !== 3 || first == null || second == null) return null
    out.push([op[0], first, second])
  }
  return out
}

function readDraftOpsArgs(args: Json): MpDraftOpsArgs | null {
  const fromIndex = intIn(own(args, 'fromIndex'), 0, MP_DRAFT_OPS_MAX)
  const ops = readDraftOps(own(args, 'ops'))
  // The whole trace never passes the cap, wherever the delta starts.
  if (fromIndex == null || !ops || fromIndex + ops.length > MP_DRAFT_OPS_MAX) return null
  return { fromIndex, ops }
}

// The XI of a confirm: XI_SIZE entries. Format only, and verbatim: the replay compares the name
// and the rating as they came (verifyMultiplayerDraftTrace), so nothing is trimmed or cut here.
function readXi(value: unknown): MpXiEntry[] | null {
  if (!Array.isArray(value) || value.length !== MP_XI_SIZE) return null
  const out: MpXiEntry[] = []
  for (const entry of value) {
    if (!isObject(entry)) return null
    const pos = own(entry, 'pos')
    const name = own(entry, 'name')
    const overall = intIn(own(entry, 'overall'), 0, MP_XI_OVERALL_MAX)
    if (typeof pos !== 'string' || !XI_POS_PATTERN.test(pos)) return null
    if (typeof name !== 'string' || name.length < 1 || name.length > MP_XI_NAME_MAX) return null
    if (overall == null) return null
    out.push({ pos, name, overall })
  }
  return out
}

function readConfirmDraftArgs(args: Json): MpConfirmDraftArgs | null {
  const ops = readDraftOps(own(args, 'ops'))
  const xi = readXi(own(args, 'xi'))
  return ops && xi ? { ops, xi } : null
}

// setRoundSpeed, supabase/functions/multiplayer-room/index.ts:3590.
function readSetSpeedArgs(args: Json): MpSetSpeedArgs | null {
  const speed = own(args, 'speed')
  return speed === 'normal' || speed === 'fast' ? { speed } : null
}

function readReadyArgs(args: Json): MpReadyArgs | null {
  const round = intIn(own(args, 'round'), 1, MP_ROUND_MAX)
  return round == null ? null : { round }
}

function readChatSendArgs(args: Json): MpChatSendArgs | null {
  const clientMessageId = own(args, 'clientMessageId')
  const body = cleanLine(own(args, 'body'), MP_CHAT_BODY_MAX)
  if (typeof clientMessageId !== 'string' || !CLIENT_MESSAGE_ID_PATTERN.test(clientMessageId) || !body) return null
  return { clientMessageId, body }
}

function isChatReportReason(value: unknown): value is MpChatReportReason {
  return MP_CHAT_REPORT_REASONS.some((reason) => reason === value)
}

function readChatReportArgs(args: Json): MpChatReportArgs | null {
  const messageId = readUuid(own(args, 'messageId'))
  const reason = own(args, 'reason')
  const reasonDetail = optionalLine(own(args, 'reasonDetail'), MP_CHAT_REPORT_DETAIL_MAX)
  if (!messageId || !isChatReportReason(reason) || reasonDetail === null) return null
  return { messageId, reason, ...(reasonDetail ? { reasonDetail } : {}) }
}

// The "exactly one" rule of updateChatBan (supabase/functions/_shared/chatBan.ts:33-45) and of
// migration 0161:100-107. Here a flag that is present must be `true`, and hours are whole.
function readChatModerateArgs(args: Json): MpChatModerateArgs | null {
  const targetPlayerId = readUuid(own(args, 'targetPlayerId'))
  const reason = optionalLine(own(args, 'reason'), MP_CHAT_BAN_REASON_MAX)
  const banHours = own(args, 'banHours')
  const permanent = own(args, 'permanent')
  const unban = own(args, 'unban')
  if (!targetPlayerId || reason === null) return null
  if (Number(banHours !== undefined) + Number(permanent !== undefined) + Number(unban !== undefined) !== 1) return null
  const target = { targetPlayerId, ...(reason ? { reason } : {}) }
  if (permanent !== undefined) return permanent === true ? { ...target, permanent } : null
  if (unban !== undefined) return unban === true ? { ...target, unban } : null
  const hours = intIn(banHours, 1, MP_CHAT_BAN_HOURS_MAX)
  return hours == null ? null : { ...target, banHours: hours }
}

// Both fields are required: the legacy request without a kind (a build from before the club reset,
// nameResetKind in _shared/moderationNameReset.ts) never reaches a room of this protocol.
function readNameResetArgs(args: Json): MpNameResetArgs | null {
  const targetPlayerId = readUuid(own(args, 'targetPlayerId'))
  const kind = own(args, 'kind')
  if (!targetPlayerId || !MP_NAME_RESET_KINDS.some((known) => known === kind)) return null
  return { targetPlayerId, kind: kind as MpNameResetKind }
}

function readPresenceArgs(args: Json): MpPresenceArgs | null {
  const idle = own(args, 'idle')
  return typeof idle === 'boolean' ? { idle } : null
}

// Shape only: rounds 1..11 (liveDraftAct, supabase/functions/multiplayer-room/index.ts:3090-3098)
// and a list no longer than the longest list of any rules (actOnList, src/multiplayerLiveDraft.ts:1117),
// with no repeated index (:1121-1125). Eligibility is checked by applyLiveDraftAct.
function readLiveDraftActArgs(args: Json): MpLiveDraftActArgs | null {
  const round = intIn(own(args, 'round'), 1, LIVE_DRAFT_ROUNDS)
  const list = own(args, 'squadIndexes')
  if (round == null || !Array.isArray(list) || list.length > LIVE_DRAFT_LIST_MAX) return null
  const squadIndexes: number[] = []
  for (const value of list) {
    const index = intIn(value, 0, MP_DRAFT_OP_INDEX_MAX)
    if (index == null || squadIndexes.includes(index)) return null
    squadIndexes.push(index)
  }
  return { round, squadIndexes }
}

const ARGS_READERS: { readonly [O in MpOp]: (args: Json) => MpCmdArgs[O] | null } = {
  join_seat: noArgs,
  leave: noArgs,
  start_draft: noArgs,
  draft_ops: readDraftOpsArgs,
  confirm_draft: readConfirmDraftArgs,
  set_speed: readSetSpeedArgs,
  ready: readReadyArgs,
  chat_send: readChatSendArgs,
  chat_report: readChatReportArgs,
  chat_moderate: readChatModerateArgs,
  name_reset: readNameResetArgs,
  gift_sync: noArgs,
  presence: readPresenceArgs,
  resync: noArgs,
  live_draft_act: readLiveDraftActArgs,
}

export const MP_OPS: readonly MpOp[] = Object.keys(ARGS_READERS) as MpOp[]

// Ops the schema accepts but the Phase 3 reducer does not run (it answers MP_UNSUPPORTED_OP_ERROR).
export const MP_RESERVED_OPS: ReadonlySet<MpOp> = new Set<MpOp>(['live_draft_act'])

// Events the schema knows but a Phase 3 room never sends.
export const MP_RESERVED_EVENT_TYPES: ReadonlySet<MpEventType> = new Set<MpEventType>(['live_draft'])

function isOp(value: string): value is MpOp {
  return Object.prototype.hasOwnProperty.call(ARGS_READERS, value)
}

function readCmd(frame: Json): MpClientParseResult {
  const id = readUuid(own(frame, 'id'))
  if (!id) return { ok: false, error: 'bad-cmd' }
  const op = own(frame, 'op')
  if (typeof op !== 'string') return { ok: false, error: 'bad-cmd', id }
  if (!isOp(op)) return { ok: false, error: 'unknown-op', id }
  // A cmd without `args` has no arguments. An op that needs one then fails in its reader.
  const rawArgs = own(frame, 'args')
  const args = rawArgs === undefined ? ARGS_READERS[op]({}) : isObject(rawArgs) ? ARGS_READERS[op](rawArgs) : null
  if (!args) return { ok: false, error: 'bad-args', id }
  return { ok: true, message: { type: 'cmd', id, op, args } as MpCmdMessage }
}

function readClientMessage(frame: unknown): MpClientParseResult {
  if (!isObject(frame)) return { ok: false, error: 'bad-frame' }
  const type = own(frame, 'type')
  if (type === 'hello') {
    const hello = readHello(frame)
    return typeof hello === 'string' ? { ok: false, error: hello } : { ok: true, message: hello }
  }
  if (type === 'auth') {
    const auth = readAuth(frame)
    return auth ? { ok: true, message: auth } : { ok: false, error: 'bad-auth' }
  }
  if (type === 'cmd') return readCmd(frame)
  return { ok: false, error: typeof type === 'string' ? 'unknown-type' : 'bad-frame' }
}

function readSeq(value: unknown): number | null {
  return intIn(value, 0, Number.MAX_SAFE_INTEGER)
}

// Epoch milliseconds.
function readServerTime(value: unknown): number | null {
  return intIn(value, 0, Number.MAX_SAFE_INTEGER)
}

// The renderers own the snapshot shape. The schema checks only what they cannot live without.
function isSnapshot(value: unknown): value is MpSnapshot {
  if (!isObject(value) || !isObject(own(value, 'room'))) return false
  const players = own(value, 'players')
  return Array.isArray(players) && players.every(isObject)
}

// The chat renderer owns the line shape: a list of objects.
function isChatList(value: unknown): value is MpChatMessage[] {
  return Array.isArray(value) && value.every(isObject)
}

// The live draft screen owns the view shape.
function isLiveDraftView(value: unknown): value is LiveDraftView {
  return isObject(value)
}

function readWelcome(frame: Json): MpWelcomeMessage | 'bad-welcome' | 'unsupported-version' {
  const v = intIn(own(frame, 'v'), 1, Number.MAX_SAFE_INTEGER)
  if (v == null) return 'bad-welcome'
  if (v !== MP_PROTOCOL_VERSION) return 'unsupported-version'
  const role = own(frame, 'role')
  const playerId = own(frame, 'playerId')
  const seq = readSeq(own(frame, 'seq'))
  const serverTime = readServerTime(own(frame, 'serverTime'))
  const capabilities = readCapabilities(own(frame, 'capabilities'))
  const liveDraft = own(frame, 'liveDraft')
  const snapshot = own(frame, 'snapshot')
  const chat = own(frame, 'chat')
  if (seq == null || serverTime == null || !capabilities || !isSnapshot(snapshot)) return 'bad-welcome'
  if (liveDraft !== undefined && !isLiveDraftView(liveDraft)) return 'bad-welcome'
  if (chat !== undefined && !isChatList(chat)) return 'bad-welcome'
  const rest = { seq, serverTime, capabilities, ...(liveDraft !== undefined ? { liveDraft } : {}), snapshot, ...(chat !== undefined ? { chat } : {}) }
  if (role === 'spectator') return { type: 'welcome', v: MP_PROTOCOL_VERSION, role, ...rest }
  if (role !== 'seat') return 'bad-welcome'
  if (typeof playerId !== 'string' || !playerId || playerId.length > MP_PLAYER_ID_MAX_LENGTH) return 'bad-welcome'
  return { type: 'welcome', v: MP_PROTOCOL_VERSION, role, playerId, ...rest }
}

export function validMpAckError(value: unknown): value is string {
  return typeof value === 'string' && ACK_ERROR_PATTERN.test(value)
}

function readAck(frame: Json): MpAckMessage | null {
  const id = readUuid(own(frame, 'id'))
  const ok = own(frame, 'ok')
  const error = own(frame, 'error')
  const result = own(frame, 'result')
  const serverTime = readServerTime(own(frame, 'serverTime'))
  if (!id || typeof ok !== 'boolean' || serverTime == null) return null
  if (result !== undefined && !isObject(result)) return null
  const rest = { ...(result !== undefined ? { result } : {}), serverTime }
  if (ok) return { type: 'ack', id, ok, ...rest }
  return validMpAckError(error) ? { type: 'ack', id, ok, error, ...rest } : null
}

const EVENT_TYPES: ReadonlySet<string> = new Set(MP_EVENT_TYPES)

function isEventType(value: string): value is MpEventType {
  return EVENT_TYPES.has(value)
}

// Typed events get the one check their type promises. The rest of `data` is not read.
function eventDataValid(event: MpEventType, data: Json): boolean {
  if (event === 'chat') return Array.isArray(own(data, 'messages'))
  if (event === 'live_draft') return isObject(own(data, 'view'))
  return true
}

function readEvent(frame: Json): MpServerParseResult {
  const seq = readSeq(own(frame, 'seq'))
  const event = own(frame, 'event')
  const data = own(frame, 'data')
  const serverTime = readServerTime(own(frame, 'serverTime'))
  if (seq == null || serverTime == null) return { ok: false, error: 'bad-event' }
  if (typeof event !== 'string' || !event || event.length > MP_EVENT_TYPE_MAX_LENGTH) return { ok: false, error: 'bad-event' }
  // Forward compatible: an older client keeps the sequence and can ask for a resync.
  if (!isEventType(event)) return { ok: true, known: false, message: { type: 'event', seq, event, data, serverTime } }
  if (!isObject(data) || !eventDataValid(event, data)) return { ok: false, error: 'bad-event' }
  return { ok: true, known: true, message: { type: 'event', seq, event, data, serverTime } as MpEventMessage }
}

function readServerMessage(frame: unknown): MpServerParseResult {
  if (!isObject(frame)) return { ok: false, error: 'bad-frame' }
  const type = own(frame, 'type')
  if (type === 'welcome') {
    const welcome = readWelcome(frame)
    return typeof welcome === 'string' ? { ok: false, error: welcome } : { ok: true, known: true, message: welcome }
  }
  if (type === 'ack') {
    const ack = readAck(frame)
    return ack ? { ok: true, known: true, message: ack } : { ok: false, error: 'bad-ack' }
  }
  if (type === 'event') return readEvent(frame)
  return { ok: false, error: typeof type === 'string' ? 'unknown-type' : 'bad-frame' }
}

function parseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) }
  } catch {
    return { ok: false }
  }
}

// ---------------------------------------------------------------------------------------------
// Public API. The parsers never throw and never return an object the caller holds.
// ---------------------------------------------------------------------------------------------

// Server side: reads one raw frame from a client.
export function parseClientMessage(raw: unknown): MpClientParseResult {
  if (typeof raw !== 'string') return { ok: false, error: 'not-text' }
  if (raw.length > MP_MAX_CLIENT_FRAME_LENGTH) return { ok: false, error: 'too-large' }
  const json = parseJson(raw)
  return json.ok ? readClientMessage(json.value) : { ok: false, error: 'bad-json' }
}

// Client side: reads one raw frame from the server. Strict on the envelope, forward compatible on
// event kinds. There is no size cap: the server is trusted and a snapshot is large.
export function parseServerMessage(raw: unknown): MpServerParseResult {
  if (typeof raw !== 'string') return { ok: false, error: 'not-text' }
  const json = parseJson(raw)
  return json.ok ? readServerMessage(json.value) : { ok: false, error: 'bad-json' }
}

// The encoders pass the message through the same readers, so a frame they return always parses on
// the other side. A message that does not pass is a bug of the caller: they throw, and the error
// names only the code, never the content.
export function encodeClientMessage(message: MpClientMessage): string {
  const read = readClientMessage(message)
  if (!read.ok) throw new Error(`mp-protocol: invalid client message (${read.error})`)
  const frame = JSON.stringify(read.message)
  if (frame.length > MP_MAX_CLIENT_FRAME_LENGTH) throw new Error('mp-protocol: invalid client message (too-large)')
  return frame
}

export function encodeServerMessage(message: MpServerMessage): string {
  const read = readServerMessage(message)
  if (!read.ok) throw new Error(`mp-protocol: invalid server message (${read.error})`)
  if (!read.known) throw new Error('mp-protocol: invalid server message (unknown-event)')
  return JSON.stringify(read.message)
}
