import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CLIENT_BUILD_ID, CLIENT_BUILD_STALE_ERROR } from '../src/clientBuild'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { mulberry32 } from '../src/engine/rng'
import { DRAFT_TRACE_OPS_MAX, sanitizeDraftTraceOps, type MultiplayerDraftTraceOp } from '../src/multiplayerDraft'
import { LIVE_DRAFT_ROUNDS, liveDraftListMax, type LiveDraftView } from '../src/multiplayerLiveDraft'
import {
  MP_CAPABILITIES_MAX,
  MP_CAPABILITY_LEVEL_MAX,
  MP_CHAT_BAN_HOURS_MAX,
  MP_CHAT_BAN_REASON_MAX,
  MP_CHAT_BODY_MAX,
  MP_CHAT_REPORT_DETAIL_MAX,
  MP_CHAT_REPORT_REASONS,
  MP_CLIENT_PARSE_ERRORS,
  MP_CLOSE_CODES,
  MP_DRAFT_OPS_MAX,
  MP_DRAFT_OP_INDEX_MAX,
  MP_ENGINE_VERSION_MAX,
  MP_EVENT_TYPES,
  MP_EVENT_TYPE_MAX_LENGTH,
  MP_MAX_CLIENT_FRAME_LENGTH,
  MP_OPS,
  MP_PLAYER_ID_MAX_LENGTH,
  MP_PROTOCOL_VERSION,
  MP_RESERVED_EVENT_TYPES,
  MP_RESERVED_OPS,
  MP_ROUND_MAX,
  MP_SERVER_PARSE_ERRORS,
  MP_TICKET_MAX_LENGTH,
  MP_UNSUPPORTED_OP_ERROR,
  MP_XI_NAME_MAX,
  MP_XI_OVERALL_MAX,
  MP_XI_SIZE,
  encodeClientMessage,
  encodeServerMessage,
  parseClientMessage,
  parseServerMessage,
  validMpAckError,
  type MpClientMessage,
  type MpDraftOp,
  type MpCmdMessage,
  type MpEventMessage,
  type MpHelloMessage,
  type MpOp,
  type MpServerMessage,
  type MpSnapshot,
} from '../supabase/functions/_shared/mpCore/protocol.ts'

// Fixed values, so a release that bumps the build id or the engine does not move the frame
// snapshots. The real values of this build are checked in their own test.
const CMD_ID = '3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11'
const SEAT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const MESSAGE_ID = '9b2d5f8a-1c3e-4a6b-8d7f-0e1a2b3c4d5e'
const TICKET = 'test-ticket_0123.sig-ABC_xyz'
const BUILD_ID = '2026-10-02.1'
const FINGERPRINT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const SERVER_TIME = 1_795_000_000_000

function cmd<O extends MpOp>(op: O, args: Extract<MpCmdMessage, { op: O }>['args']): MpCmdMessage {
  return { type: 'cmd', id: CMD_ID, op, args } as MpCmdMessage
}

const HELLO_SEAT: MpHelloMessage = {
  type: 'hello',
  v: MP_PROTOCOL_VERSION,
  ticket: TICKET,
  clientBuildId: BUILD_ID,
  engineVersion: 8,
  engineFingerprint: FINGERPRINT,
  lastSeq: 41,
  capabilities: { liveDraft: 1, weekendGroups: 1 },
}

// An XI of a confirm, in the order of the 4-3-3's slots, with the accents of real names.
const XI_EXAMPLE = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'PE', 'CA'].map((pos, index) => ({ pos, name: index === 0 ? 'Taffarel' : `João ${index}`, overall: 70 + index }))

// Every client message and every op, with every variant that changes the frame.
const CLIENT_EXAMPLES: Record<string, MpClientMessage> = {
  'hello seat': HELLO_SEAT,
  'hello spectator': { type: 'hello', v: MP_PROTOCOL_VERSION, clientBuildId: BUILD_ID, engineVersion: 8, engineFingerprint: FINGERPRINT },
  auth: { type: 'auth', ticket: TICKET },
  join_seat: cmd('join_seat', {}),
  leave: cmd('leave', {}),
  start_draft: cmd('start_draft', {}),
  draft_ops: cmd('draft_ops', { fromIndex: 3, ops: [['r'], ['p', 0, 10], ['p', 17, 4]] }),
  confirm_draft: cmd('confirm_draft', { ops: [['r'], ['p', 0, 10], ['s', 10, 9]], xi: XI_EXAMPLE }),
  set_speed: cmd('set_speed', { speed: 'fast' }),
  ready: cmd('ready', { round: 12 }),
  chat_send: cmd('chat_send', { clientMessageId: 'chat-3f2b8c1e-6a4d-4f7b-9c2e', body: 'Bom jogo, pessoal!' }),
  'chat_report with detail': cmd('chat_report', { messageId: MESSAGE_ID, reason: 'harassment', reasonDetail: 'Ofensas repetidas' }),
  'chat_report plain': cmd('chat_report', { messageId: MESSAGE_ID, reason: 'spam' }),
  'chat_moderate hours': cmd('chat_moderate', { targetPlayerId: SEAT_ID, reason: 'Spam no chat', banHours: 24 }),
  'chat_moderate permanent': cmd('chat_moderate', { targetPlayerId: SEAT_ID, reason: 'Reincidente', permanent: true }),
  'chat_moderate unban': cmd('chat_moderate', { targetPlayerId: SEAT_ID, unban: true }),
  'name_reset display_name': cmd('name_reset', { targetPlayerId: SEAT_ID, kind: 'display_name' }),
  'name_reset club_name': cmd('name_reset', { targetPlayerId: SEAT_ID, kind: 'club_name' }),
  gift_sync: cmd('gift_sync', {}),
  presence: cmd('presence', { idle: true }),
  resync: cmd('resync', {}),
  live_draft_act: cmd('live_draft_act', { round: 4, squadIndexes: [7, 2] }),
  'live_draft_act cleared': cmd('live_draft_act', { round: 4, squadIndexes: [] }),
}

const SNAPSHOT = {
  room: { id: 'room-1', code: 'ABC123', status: 'lobby', capacity: 20 },
  players: [{ id: SEAT_ID, slot_number: 1, display_name: 'Ana' }],
} as unknown as MpSnapshot

const LIVE_DRAFT_VIEW = { v: 1, rules: 3, round: 0, rounds: 11, phase: 'intro', done: false } as unknown as LiveDraftView

function event<T extends MpEventMessage['event']>(seq: number, type: T, data: Extract<MpEventMessage, { event: T }>['data']): MpEventMessage {
  return { type: 'event', seq, event: type, data, serverTime: SERVER_TIME } as MpEventMessage
}

const SERVER_EXAMPLES: Record<string, MpServerMessage> = {
  'welcome seat': {
    type: 'welcome',
    v: MP_PROTOCOL_VERSION,
    role: 'seat',
    playerId: SEAT_ID,
    seq: 41,
    serverTime: SERVER_TIME,
    capabilities: { liveDraft: 1, weekendGroups: 1 },
    liveDraft: LIVE_DRAFT_VIEW,
    snapshot: SNAPSHOT,
  },
  'welcome spectator': {
    type: 'welcome',
    v: MP_PROTOCOL_VERSION,
    role: 'spectator',
    seq: 0,
    serverTime: SERVER_TIME,
    capabilities: {},
    snapshot: SNAPSHOT,
  },
  'ack ok': { type: 'ack', id: CMD_ID, ok: true, serverTime: SERVER_TIME },
  'ack ok with result': { type: 'ack', id: CMD_ID, ok: true, result: { round: 3 }, serverTime: SERVER_TIME },
  'ack error': { type: 'ack', id: CMD_ID, ok: false, error: 'host-only', serverTime: SERVER_TIME },
  'ack error with result': { type: 'ack', id: CMD_ID, ok: false, error: 'chat-banned', result: { bannedUntil: '2026-12-01T00:00:00.000Z' }, serverTime: SERVER_TIME },
  'event room': event(42, 'room', { status: 'drafting' }),
  'event player': event(43, 'player', { id: SEAT_ID, draft_status: 'drafting' }),
  'event draft': event(44, 'draft', { playerId: SEAT_ID, picksCount: 3 }),
  'event round': event(45, 'round', { roundNumber: 1 }),
  'event ready': event(46, 'ready', { round: 1, readyPlayerIds: [SEAT_ID] }),
  'event finish': event(47, 'finish', { championPlayerId: SEAT_ID }),
  'event points': event(48, 'points', { byPlayerId: { [SEAT_ID]: 120 } }),
  'event chat': event(49, 'chat', {
    messages: [{ id: MESSAGE_ID, room_id: 'room-1', player_id: SEAT_ID, display_name: 'Ana', body: 'Bom jogo!', created_at: '2026-11-20T12:00:00.000Z' }],
  }),
  'event gift': event(50, 'gift', { giftEvents: [{ id: '0123456789abcdef0123456789abcdef', at: '2026-11-28T10:00:00.000Z', payerName: 'Ana', recipientName: 'Bia', tier: 'member' }] }),
  'event presence': event(51, 'presence', { playerId: SEAT_ID, online: true, idle: false }),
  'event live_draft': event(52, 'live_draft', { view: LIVE_DRAFT_VIEW }),
}

const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype']

// Every own key of a value, at any depth. JSON.parse makes `__proto__` an own key.
function ownKeysDeep(value: unknown, keys: string[] = []): string[] {
  if (!value || typeof value !== 'object') return keys
  for (const key of Object.getOwnPropertyNames(value)) {
    if (!Array.isArray(value)) keys.push(key)
    ownKeysDeep((value as Record<string, unknown>)[key], keys)
  }
  return keys
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

type Frame = Record<string, unknown>
const REMOVE = Symbol('remove')

// A copy of `base` with one field changed (or removed) at a path such as 'args.ops'.
function withField(base: unknown, path: string, value: unknown): Frame {
  const frame = clone(base) as Frame
  const keys = path.split('.')
  let target = frame
  for (const key of keys.slice(0, -1)) target = target[key] as Frame
  const last = keys[keys.length - 1]
  if (value === REMOVE) delete target[last]
  else target[last] = value
  return frame
}

function parseClientFrame(frame: unknown) {
  return parseClientMessage(JSON.stringify(frame))
}

function parseServerFrame(frame: unknown) {
  return parseServerMessage(JSON.stringify(frame))
}

// The body a chat_send is read with, or null when the frame is refused.
function chatBody(text: string): string | null {
  const parsed = parseClientFrame(cmd('chat_send', { clientMessageId: 'chat-12345678', body: text }))
  return parsed.ok && parsed.message.type === 'cmd' && parsed.message.op === 'chat_send' ? parsed.message.args.body : null
}

function chatReport(reasonDetail: unknown) {
  return parseClientFrame({ type: 'cmd', id: CMD_ID, op: 'chat_report', args: { messageId: MESSAGE_ID, reason: 'other', reasonDetail } })
}

function chatUnban(reason: unknown) {
  return parseClientFrame({ type: 'cmd', id: CMD_ID, op: 'chat_moderate', args: { targetPlayerId: SEAT_ID, reason, unban: true } })
}

// A surrogate without its pair. With the `u` flag a pair is one code point and does not match.
const LONE_SURROGATE = /\p{Cs}/u

// The path of every -0 in a value, at any depth.
function negativeZeros(value: unknown, path = '$', found: string[] = []): string[] {
  if (Object.is(value, -0)) found.push(path)
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) negativeZeros(child, `${path}.${key}`, found)
  }
  return found
}

describe('mp-core protocol: constants', () => {
  it('pins the protocol version and the close codes', () => {
    expect(MP_PROTOCOL_VERSION).toBe(1)
    expect(MP_CLOSE_CODES).toEqual({
      badHello: 4400,
      ticketInvalid: 4401,
      forbidden: 4403,
      clientBuildStale: 4409,
      roomGone: 4410,
      rateLimited: 4429,
      restart: 1012,
    })
  })

  it('lists the ops and the events, with the live draft reserved for Phase 4', () => {
    expect(MP_OPS).toEqual([
      'join_seat',
      'leave',
      'start_draft',
      'draft_ops',
      'confirm_draft',
      'set_speed',
      'ready',
      'chat_send',
      'chat_report',
      'chat_moderate',
      'name_reset',
      'gift_sync',
      'presence',
      'resync',
      'live_draft_act',
    ])
    expect([...MP_RESERVED_OPS]).toEqual(['live_draft_act'])
    expect(MP_EVENT_TYPES).toEqual(['room', 'player', 'draft', 'round', 'ready', 'finish', 'points', 'chat', 'gift', 'presence', 'live_draft'])
    expect([...MP_RESERVED_EVENT_TYPES]).toEqual(['live_draft'])
  })

  it('has an example for every op and every event', () => {
    const ops = new Set(Object.values(CLIENT_EXAMPLES).flatMap((message) => message.type === 'cmd' ? [message.op] : []))
    expect([...ops].sort()).toEqual([...MP_OPS].sort())
    const events = new Set(Object.values(SERVER_EXAMPLES).flatMap((message) => message.type === 'event' ? [message.event] : []))
    expect([...events].sort()).toEqual([...MP_EVENT_TYPES].sort())
  })

  it('keeps the limits it mirrors equal to their exported sources', () => {
    expect(MP_DRAFT_OPS_MAX).toBe(DRAFT_TRACE_OPS_MAX)
    // The longest list of any live draft rules fits, and one more entry does not.
    const longest = Math.max(liveDraftListMax(1), liveDraftListMax(2), liveDraftListMax(3))
    const list = Array.from({ length: longest + 1 }, (_, index) => index)
    expect(parseClientFrame(cmd('live_draft_act', { round: LIVE_DRAFT_ROUNDS, squadIndexes: list.slice(0, longest) })).ok).toBe(true)
    expect(parseClientFrame(cmd('live_draft_act', { round: LIVE_DRAFT_ROUNDS, squadIndexes: list }))).toMatchObject({ error: 'bad-args' })
    expect(parseClientFrame(cmd('live_draft_act', { round: LIVE_DRAFT_ROUNDS + 1, squadIndexes: [] }))).toMatchObject({ error: 'bad-args' })
  })

  // These limits are private to the Edge Function, so protocol.ts repeats them. When one of these
  // lines changes, change the matching MP_ constant too. This guard goes away with that function.
  it('keeps the limits it mirrors equal to the private ones of the Edge Function', () => {
    const edge = readFileSync(resolve(import.meta.dirname, '../supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const chatBan = readFileSync(resolve(import.meta.dirname, '../supabase/functions/_shared/chatBan.ts'), 'utf8')
    expect(edge).toContain(`const body = text(v)?.replace(/\\s+/g, ' ').slice(0, ${MP_CHAT_BODY_MAX}) ?? ''`)
    expect(edge).toContain(`return v.replace(/\\s+/g, ' ').trim().slice(0, ${MP_CHAT_REPORT_DETAIL_MAX}).trim() || null`)
    expect(edge).toContain(`const CHAT_REPORT_REASONS = new Set([${MP_CHAT_REPORT_REASONS.map((reason) => `'${reason}'`).join(', ')}])`)
    expect(edge).toContain('return /^[a-z0-9:_-]{8,96}$/i.test(id) ? id.slice(0, 96) : null')
    expect(edge).toContain('/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)')
    expect(chatBan).toContain(`.slice(0, ${MP_CHAT_BAN_REASON_MAX}) ?? null`)
    const moderatorBan = readFileSync(resolve(import.meta.dirname, '../supabase/migrations/0161_chat_moderators.sql'), 'utf8')
    expect(moderatorBan).toContain(`p_ban_hours <= 0 or p_ban_hours > ${MP_CHAT_BAN_HOURS_MAX}`)
    expect(moderatorBan).toContain(`'\\s+', ' ', 'g'), ''), ${MP_CHAT_BAN_REASON_MAX});`)
    // The column of the body counts characters, as the cut does here.
    const chatTable = readFileSync(resolve(import.meta.dirname, '../supabase/migrations/0017_multiplayer_chat_messages.sql'), 'utf8')
    expect(chatTable).toContain(`check (char_length(body) between 1 and ${MP_CHAT_BODY_MAX})`)
  })

  it('accepts the build id, the engine version and the fingerprint of this build', () => {
    const hello = { ...HELLO_SEAT, clientBuildId: CLIENT_BUILD_ID, engineVersion: ENGINE_VERSION, engineFingerprint: ENGINE_FINGERPRINT }
    expect(parseClientFrame(hello)).toStrictEqual({ ok: true, message: hello })
  })

  it('can carry the shared error codes and its own parse errors in an ack', () => {
    for (const code of [CLIENT_BUILD_STALE_ERROR, MP_UNSUPPORTED_OP_ERROR, ...MP_CLIENT_PARSE_ERRORS, ...MP_SERVER_PARSE_ERRORS]) {
      expect(validMpAckError(code), code).toBe(true)
    }
    for (const code of ['', 'Host-Only', 'report_rate_limited', 'chat_banned:2026-12-01', 'a'.repeat(65), 5, null, undefined]) {
      expect(validMpAckError(code), String(code)).toBe(false)
    }
  })
})

describe('mp-core protocol: client -> server', () => {
  it.each(Object.entries(CLIENT_EXAMPLES))('round-trips %s', (_name, message) => {
    const frame = encodeClientMessage(message)
    const parsed = parseClientMessage(frame)
    expect(parsed).toStrictEqual({ ok: true, message })
    // A new object every time, never the one the caller holds.
    expect(parsed.ok && parsed.message).not.toBe(message)
    expect(frame.length).toBeLessThanOrEqual(MP_MAX_CLIENT_FRAME_LENGTH)
  })

  it('pins the canonical frames', () => {
    const frames = Object.fromEntries(Object.entries(CLIENT_EXAMPLES).map(([name, message]) => [name, encodeClientMessage(message)]))
    expect(frames).toMatchInlineSnapshot(`
      {
        "auth": "{"type":"auth","ticket":"test-ticket_0123.sig-ABC_xyz"}",
        "chat_moderate hours": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"chat_moderate","args":{"targetPlayerId":"7c9e6679-7425-40de-944b-e07fc1f90ae7","reason":"Spam no chat","banHours":24}}",
        "chat_moderate permanent": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"chat_moderate","args":{"targetPlayerId":"7c9e6679-7425-40de-944b-e07fc1f90ae7","reason":"Reincidente","permanent":true}}",
        "chat_moderate unban": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"chat_moderate","args":{"targetPlayerId":"7c9e6679-7425-40de-944b-e07fc1f90ae7","unban":true}}",
        "chat_report plain": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"chat_report","args":{"messageId":"9b2d5f8a-1c3e-4a6b-8d7f-0e1a2b3c4d5e","reason":"spam"}}",
        "chat_report with detail": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"chat_report","args":{"messageId":"9b2d5f8a-1c3e-4a6b-8d7f-0e1a2b3c4d5e","reason":"harassment","reasonDetail":"Ofensas repetidas"}}",
        "chat_send": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"chat_send","args":{"clientMessageId":"chat-3f2b8c1e-6a4d-4f7b-9c2e","body":"Bom jogo, pessoal!"}}",
        "confirm_draft": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"confirm_draft","args":{"ops":[["r"],["p",0,10],["s",10,9]],"xi":[{"pos":"GOL","name":"Taffarel","overall":70},{"pos":"LD","name":"João 1","overall":71},{"pos":"ZAG","name":"João 2","overall":72},{"pos":"ZAG","name":"João 3","overall":73},{"pos":"LE","name":"João 4","overall":74},{"pos":"VOL","name":"João 5","overall":75},{"pos":"MEI","name":"João 6","overall":76},{"pos":"MEI","name":"João 7","overall":77},{"pos":"PD","name":"João 8","overall":78},{"pos":"PE","name":"João 9","overall":79},{"pos":"CA","name":"João 10","overall":80}]}}",
        "draft_ops": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"draft_ops","args":{"fromIndex":3,"ops":[["r"],["p",0,10],["p",17,4]]}}",
        "gift_sync": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"gift_sync","args":{}}",
        "hello seat": "{"type":"hello","v":1,"ticket":"test-ticket_0123.sig-ABC_xyz","clientBuildId":"2026-10-02.1","engineVersion":8,"engineFingerprint":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","lastSeq":41,"capabilities":{"liveDraft":1,"weekendGroups":1}}",
        "hello spectator": "{"type":"hello","v":1,"clientBuildId":"2026-10-02.1","engineVersion":8,"engineFingerprint":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}",
        "join_seat": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"join_seat","args":{}}",
        "leave": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"leave","args":{}}",
        "live_draft_act": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"live_draft_act","args":{"round":4,"squadIndexes":[7,2]}}",
        "live_draft_act cleared": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"live_draft_act","args":{"round":4,"squadIndexes":[]}}",
        "name_reset club_name": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"name_reset","args":{"targetPlayerId":"7c9e6679-7425-40de-944b-e07fc1f90ae7","kind":"club_name"}}",
        "name_reset display_name": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"name_reset","args":{"targetPlayerId":"7c9e6679-7425-40de-944b-e07fc1f90ae7","kind":"display_name"}}",
        "presence": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"presence","args":{"idle":true}}",
        "ready": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"ready","args":{"round":12}}",
        "resync": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"resync","args":{}}",
        "set_speed": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"set_speed","args":{"speed":"fast"}}",
        "start_draft": "{"type":"cmd","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","op":"start_draft","args":{}}",
      }
    `)
  })

  it('writes the same frame whatever the key order of the message', () => {
    const shuffled = { capabilities: { liveDraft: 1, weekendGroups: 1 }, lastSeq: 41, engineFingerprint: FINGERPRINT, engineVersion: 8, clientBuildId: BUILD_ID, ticket: TICKET, v: 1, type: 'hello' } as MpClientMessage
    expect(encodeClientMessage(shuffled)).toBe(encodeClientMessage(HELLO_SEAT))
  })

  const HELLO_INVALID: [string, unknown, string][] = [
    ['v', REMOVE, 'bad-hello'],
    ['v', '1', 'bad-hello'],
    ['v', 1.5, 'bad-hello'],
    ['v', 0, 'bad-hello'],
    ['v', null, 'bad-hello'],
    ['v', 2, 'unsupported-version'],
    ['ticket', '', 'bad-hello'],
    ['ticket', 'with space', 'bad-hello'],
    ['ticket', 'base64+/=', 'bad-hello'],
    ['ticket', 'a'.repeat(MP_TICKET_MAX_LENGTH + 1), 'bad-hello'],
    ['ticket', 5, 'bad-hello'],
    ['ticket', null, 'bad-hello'],
    ['clientBuildId', REMOVE, 'bad-hello'],
    ['clientBuildId', '', 'bad-hello'],
    ['clientBuildId', '-2026', 'bad-hello'],
    ['clientBuildId', 'a'.repeat(65), 'bad-hello'],
    ['clientBuildId', 20261002, 'bad-hello'],
    ['engineVersion', REMOVE, 'bad-hello'],
    ['engineVersion', '8', 'bad-hello'],
    ['engineVersion', 8.5, 'bad-hello'],
    ['engineVersion', 0, 'bad-hello'],
    ['engineVersion', -8, 'bad-hello'],
    ['engineVersion', MP_ENGINE_VERSION_MAX + 1, 'bad-hello'],
    ['engineFingerprint', REMOVE, 'bad-hello'],
    ['engineFingerprint', FINGERPRINT.toUpperCase(), 'bad-hello'],
    ['engineFingerprint', FINGERPRINT.slice(1), 'bad-hello'],
    ['engineFingerprint', `${FINGERPRINT}0`, 'bad-hello'],
    ['engineFingerprint', `g${FINGERPRINT.slice(1)}`, 'bad-hello'],
    ['engineFingerprint', 5, 'bad-hello'],
    ['lastSeq', -1, 'bad-hello'],
    ['lastSeq', 1.5, 'bad-hello'],
    ['lastSeq', '41', 'bad-hello'],
    ['lastSeq', null, 'bad-hello'],
    ['lastSeq', Number.MAX_SAFE_INTEGER + 1, 'bad-hello'],
    ['capabilities', [], 'bad-hello'],
    ['capabilities', 'liveDraft', 'bad-hello'],
    ['capabilities', null, 'bad-hello'],
    ['capabilities', { liveDraft: '1' }, 'bad-hello'],
    ['capabilities', { liveDraft: true }, 'bad-hello'],
    ['capabilities', { liveDraft: -1 }, 'bad-hello'],
    ['capabilities', { liveDraft: 1.5 }, 'bad-hello'],
    ['capabilities', { liveDraft: MP_CAPABILITY_LEVEL_MAX + 1 }, 'bad-hello'],
    ['capabilities', Object.fromEntries(Array.from({ length: MP_CAPABILITIES_MAX + 1 }, (_, index) => [`cap${index}`, 1])), 'bad-hello'],
  ]

  it.each(HELLO_INVALID)('rejects a hello whose %s is %j', (field, value, error) => {
    expect(parseClientFrame(withField(HELLO_SEAT, field, value))).toStrictEqual({ ok: false, error })
  })

  it('accepts the hello fields at their bounds', () => {
    const atBounds = {
      ...HELLO_SEAT,
      ticket: 'a'.repeat(MP_TICKET_MAX_LENGTH),
      engineVersion: MP_ENGINE_VERSION_MAX,
      lastSeq: Number.MAX_SAFE_INTEGER,
      capabilities: Object.fromEntries(Array.from({ length: MP_CAPABILITIES_MAX }, (_, index) => [`cap${index}`, index === 0 ? 0 : MP_CAPABILITY_LEVEL_MAX])),
    }
    expect(parseClientFrame(atBounds)).toStrictEqual({ ok: true, message: atBounds })
    expect(parseClientFrame({ ...HELLO_SEAT, lastSeq: 0 })).toMatchObject({ ok: true, message: { lastSeq: 0 } })
  })

  it('reads a lastSeq of -0 as a plain zero', () => {
    for (const zero of ['-0', '-0.0', '-0e3']) {
      const raw = `{"type":"hello","v":1,"clientBuildId":"${BUILD_ID}","engineVersion":8,"engineFingerprint":"${FINGERPRINT}","lastSeq":${zero}}`
      // JSON.parse keeps the sign, so the frame really carries -0.
      expect(Object.is(JSON.parse(raw).lastSeq, -0), zero).toBe(true)
      const parsed = parseClientMessage(raw)
      expect(parsed.ok && parsed.message.type === 'hello' && Object.is(parsed.message.lastSeq, 0), zero).toBe(true)
    }
  })

  it('never gives -0 in a field that can be zero, in either direction', () => {
    const clientFrames = [
      `{"type":"hello","v":1,"clientBuildId":"${BUILD_ID}","engineVersion":8,"engineFingerprint":"${FINGERPRINT}","lastSeq":-0,"capabilities":{"liveDraft":-0}}`,
      `{"type":"cmd","id":"${CMD_ID}","op":"draft_ops","args":{"fromIndex":-0,"ops":[["p",-0,-0]]}}`,
      `{"type":"cmd","id":"${CMD_ID}","op":"live_draft_act","args":{"round":1,"squadIndexes":[-0]}}`,
    ]
    for (const raw of clientFrames) {
      expect(negativeZeros(JSON.parse(raw)).length, raw).toBeGreaterThan(0)
      const parsed = parseClientMessage(raw)
      expect(parsed.ok, raw).toBe(true)
      expect(negativeZeros(parsed), raw).toEqual([])
    }
    const serverFrames = [
      '{"type":"welcome","v":1,"role":"spectator","seq":-0,"serverTime":-0,"capabilities":{"liveDraft":-0},"snapshot":{"room":{},"players":[]}}',
      `{"type":"ack","id":"${CMD_ID}","ok":true,"serverTime":-0}`,
      '{"type":"event","seq":-0,"event":"room","data":{},"serverTime":-0}',
      '{"type":"event","seq":-0,"event":"tournament_tree","data":{},"serverTime":-0}',
    ]
    for (const raw of serverFrames) {
      expect(negativeZeros(JSON.parse(raw)).length, raw).toBeGreaterThan(0)
      const parsed = parseServerMessage(raw)
      expect(parsed.ok, raw).toBe(true)
      expect(negativeZeros(parsed), raw).toEqual([])
    }
  })

  it('keeps an unknown capability with a well-formed name and drops the others', () => {
    const parsed = parseClientMessage(
      `{"type":"hello","v":1,"clientBuildId":"${BUILD_ID}","engineVersion":8,"engineFingerprint":"${FINGERPRINT}",` +
      '"capabilities":{"liveDraft":1,"futureThing2":3,"bad-name":1,"9lives":1,"":1,"with space":1,' +
      `"${'a'.repeat(33)}":1,"dropped":{"not":"read"},"__proto__":1,"constructor":1,"prototype":1,"toString":1,"hasOwnProperty":1}}`,
    )
    expect(parsed).toMatchObject({ ok: false, error: 'bad-hello' })
    // `dropped` has a well-formed name, so its value counts. Without it the frame passes.
    const kept = parseClientMessage(
      `{"type":"hello","v":1,"clientBuildId":"${BUILD_ID}","engineVersion":8,"engineFingerprint":"${FINGERPRINT}",` +
      '"capabilities":{"liveDraft":1,"futureThing2":3,"bad-name":1,"9lives":{"not":"read"},"":1,"with space":1,' +
      `"${'a'.repeat(33)}":1,"__proto__":1,"constructor":1,"prototype":1,"toString":1,"hasOwnProperty":1}}`,
    )
    expect(kept.ok && kept.message.type === 'hello' && kept.message.capabilities).toStrictEqual({ liveDraft: 1, futureThing2: 3 })
  })

  it.each([
    ['ticket', REMOVE],
    ['ticket', ''],
    ['ticket', 'not/base64url'],
    ['ticket', 'a'.repeat(MP_TICKET_MAX_LENGTH + 1)],
    ['ticket', 7],
    ['ticket', null],
  ])('rejects an auth whose %s is %j', (field, value) => {
    expect(parseClientFrame(withField(CLIENT_EXAMPLES.auth, field, value))).toStrictEqual({ ok: false, error: 'bad-auth' })
  })

  it('never puts the ticket in an error', () => {
    const rejected = parseClientFrame({ ...HELLO_SEAT, engineFingerprint: 'nope' })
    expect(rejected).toStrictEqual({ ok: false, error: 'bad-hello' })
    expect(JSON.stringify(rejected)).not.toContain(TICKET)
    let thrown = ''
    try {
      encodeClientMessage({ ...HELLO_SEAT, engineVersion: 0 } as MpClientMessage)
    } catch (error) {
      thrown = String(error)
    }
    expect(thrown).toBe('Error: mp-protocol: invalid client message (bad-hello)')
  })

  it.each([
    ['id', REMOVE],
    ['id', 'not-a-uuid'],
    ['id', `${CMD_ID}0`],
    ['id', CMD_ID.replaceAll('-', '')],
    ['id', 12345],
    ['id', null],
  ])('rejects a cmd whose %s is %j, with no id to answer', (field, value) => {
    expect(parseClientFrame(withField(CLIENT_EXAMPLES.presence, field, value))).toStrictEqual({ ok: false, error: 'bad-cmd' })
  })

  it('rejects a cmd without a text op, and an op it does not know, keeping the id for the ack', () => {
    expect(parseClientFrame(withField(CLIENT_EXAMPLES.presence, 'op', REMOVE))).toStrictEqual({ ok: false, error: 'bad-cmd', id: CMD_ID })
    expect(parseClientFrame(withField(CLIENT_EXAMPLES.presence, 'op', 7))).toStrictEqual({ ok: false, error: 'bad-cmd', id: CMD_ID })
    for (const op of ['kick', '', 'JOIN_SEAT', 'send_chat', 'mark_live_ready', '__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty']) {
      expect(parseClientFrame(withField(CLIENT_EXAMPLES.presence, 'op', op)), op).toStrictEqual({ ok: false, error: 'unknown-op', id: CMD_ID })
    }
  })

  it('reads a cmd without args as a cmd with no arguments', () => {
    for (const op of ['join_seat', 'leave', 'start_draft', 'gift_sync', 'resync'] as const) {
      expect(parseClientFrame({ type: 'cmd', id: CMD_ID, op })).toStrictEqual({ ok: true, message: cmd(op, {}) })
      for (const args of [null, [], 'x', 5, true]) {
        expect(parseClientFrame({ type: 'cmd', id: CMD_ID, op, args }), `${op} ${JSON.stringify(args)}`).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
      }
    }
    for (const op of MP_OPS.filter((name) => !['join_seat', 'leave', 'start_draft', 'gift_sync', 'resync'].includes(name))) {
      expect(parseClientFrame({ type: 'cmd', id: CMD_ID, op }), op).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
    }
  })

  const ARGS_INVALID: [string, string, unknown][] = [
    ['draft_ops', 'args.fromIndex', REMOVE],
    ['draft_ops', 'args.fromIndex', -1],
    ['draft_ops', 'args.fromIndex', 1.5],
    ['draft_ops', 'args.fromIndex', '3'],
    ['draft_ops', 'args.fromIndex', MP_DRAFT_OPS_MAX + 1],
    ['draft_ops', 'args.fromIndex', MP_DRAFT_OPS_MAX - 2], // 78 + 3 ops passes the cap
    ['draft_ops', 'args.ops', REMOVE],
    ['draft_ops', 'args.ops', 'r'],
    ['draft_ops', 'args.ops', {}],
    ['draft_ops', 'args.ops', []],
    ['draft_ops', 'args.ops', ['r']],
    ['draft_ops', 'args.ops', [[]]],
    ['draft_ops', 'args.ops', [['x']]],
    ['draft_ops', 'args.ops', [['r', 1]]],
    ['draft_ops', 'args.ops', [['p']]],
    ['draft_ops', 'args.ops', [['p', 1]]],
    ['draft_ops', 'args.ops', [['p', 1, 2, 3]]],
    ['draft_ops', 'args.ops', [['p', -1, 0]]],
    ['draft_ops', 'args.ops', [['p', 0, -1]]],
    ['draft_ops', 'args.ops', [['p', 1.5, 0]]],
    ['draft_ops', 'args.ops', [['p', '1', 0]]],
    ['draft_ops', 'args.ops', [['p', 0, null]]],
    ['draft_ops', 'args.ops', [['p', MP_DRAFT_OP_INDEX_MAX + 1, 0]]],
    ['draft_ops', 'args.ops', [['p', 0, MP_DRAFT_OP_INDEX_MAX + 1]]],
    ['draft_ops', 'args.ops', Array.from({ length: MP_DRAFT_OPS_MAX + 1 }, () => ['r'])],
    ['confirm_draft', 'args.ops', REMOVE],
    ['confirm_draft', 'args.ops', []],
    ['confirm_draft', 'args.ops', 'r'],
    ['confirm_draft', 'args.ops', [['x']]],
    ['confirm_draft', 'args.ops', [['p', 1]]],
    ['confirm_draft', 'args.ops', Array.from({ length: MP_DRAFT_OPS_MAX + 1 }, () => ['r'])],
    ['confirm_draft', 'args.xi', REMOVE],
    ['confirm_draft', 'args.xi', []],
    ['confirm_draft', 'args.xi', {}],
    ['confirm_draft', 'args.xi', XI_EXAMPLE.slice(0, MP_XI_SIZE - 1)],
    ['confirm_draft', 'args.xi', [...XI_EXAMPLE, XI_EXAMPLE[0]]],
    ['confirm_draft', 'args.xi.3', null],
    ['confirm_draft', 'args.xi.3', 'ZAG'],
    ['confirm_draft', 'args.xi.3.pos', REMOVE],
    ['confirm_draft', 'args.xi.3.pos', 'zag'],
    ['confirm_draft', 'args.xi.3.pos', 'Z'],
    ['confirm_draft', 'args.xi.3.pos', 'ZAGU'],
    ['confirm_draft', 'args.xi.3.pos', 3],
    ['confirm_draft', 'args.xi.3.name', REMOVE],
    ['confirm_draft', 'args.xi.3.name', ''],
    ['confirm_draft', 'args.xi.3.name', 'n'.repeat(MP_XI_NAME_MAX + 1)],
    ['confirm_draft', 'args.xi.3.name', 5],
    ['confirm_draft', 'args.xi.3.name', ['João']],
    ['confirm_draft', 'args.xi.3.overall', REMOVE],
    ['confirm_draft', 'args.xi.3.overall', -1],
    ['confirm_draft', 'args.xi.3.overall', 70.5],
    ['confirm_draft', 'args.xi.3.overall', '70'],
    ['confirm_draft', 'args.xi.3.overall', null],
    ['confirm_draft', 'args.xi.3.overall', MP_XI_OVERALL_MAX + 1],
    ['set_speed', 'args.speed', REMOVE],
    ['set_speed', 'args.speed', 'slow'],
    ['set_speed', 'args.speed', 'FAST'],
    ['set_speed', 'args.speed', 1],
    ['ready', 'args.round', REMOVE],
    ['ready', 'args.round', 0],
    ['ready', 'args.round', -1],
    ['ready', 'args.round', 1.5],
    ['ready', 'args.round', '12'],
    ['ready', 'args.round', MP_ROUND_MAX + 1],
    ['chat_send', 'args.clientMessageId', REMOVE],
    ['chat_send', 'args.clientMessageId', 'short'],
    ['chat_send', 'args.clientMessageId', 'a'.repeat(97)],
    ['chat_send', 'args.clientMessageId', 'has space in it'],
    ['chat_send', 'args.clientMessageId', 12345678],
    ['chat_send', 'args.body', REMOVE],
    ['chat_send', 'args.body', ''],
    ['chat_send', 'args.body', ' \n\t '],
    ['chat_send', 'args.body', 5],
    ['chat_send', 'args.body', ['oi']],
    ['chat_report with detail', 'args.messageId', REMOVE],
    ['chat_report with detail', 'args.messageId', 'message-1'],
    ['chat_report with detail', 'args.messageId', 9],
    ['chat_report with detail', 'args.reason', REMOVE],
    ['chat_report with detail', 'args.reason', 'rude'],
    ['chat_report with detail', 'args.reason', 'HATE'],
    ['chat_report with detail', 'args.reason', 3],
    ['chat_report with detail', 'args.reasonDetail', 5],
    ['chat_report with detail', 'args.reasonDetail', { text: 'x' }],
    ['chat_moderate hours', 'args.targetPlayerId', REMOVE],
    ['chat_moderate hours', 'args.targetPlayerId', 'p1'],
    ['chat_moderate hours', 'args.targetPlayerId', 1],
    ['chat_moderate hours', 'args.reason', 5],
    ['chat_moderate hours', 'args.reason', ['spam']],
    ['chat_moderate hours', 'args.banHours', REMOVE],
    ['chat_moderate hours', 'args.banHours', 0],
    ['chat_moderate hours', 'args.banHours', -24],
    ['chat_moderate hours', 'args.banHours', 1.5],
    ['chat_moderate hours', 'args.banHours', '24'],
    ['chat_moderate hours', 'args.banHours', null],
    ['chat_moderate hours', 'args.banHours', MP_CHAT_BAN_HOURS_MAX + 1],
    ['chat_moderate permanent', 'args.permanent', false],
    ['chat_moderate permanent', 'args.permanent', 1],
    ['chat_moderate permanent', 'args.permanent', 'true'],
    ['chat_moderate permanent', 'args.permanent', null],
    ['chat_moderate unban', 'args.unban', false],
    ['chat_moderate unban', 'args.unban', 1],
    ['chat_moderate unban', 'args.unban', null],
    ['name_reset display_name', 'args.targetPlayerId', REMOVE],
    ['name_reset display_name', 'args.targetPlayerId', 'p1'],
    ['name_reset display_name', 'args.targetPlayerId', 7],
    // A kind is required in a room (the legacy request without one is the old builds' only).
    ['name_reset display_name', 'args.kind', REMOVE],
    ['name_reset display_name', 'args.kind', null],
    ['name_reset display_name', 'args.kind', 'DISPLAY_NAME'],
    ['name_reset display_name', 'args.kind', 'club'],
    ['name_reset display_name', 'args.kind', 'constructor'],
    ['name_reset display_name', 'args.kind', ['club_name']],
    ['presence', 'args.idle', REMOVE],
    ['presence', 'args.idle', 'true'],
    ['presence', 'args.idle', 1],
    ['presence', 'args.idle', null],
    ['live_draft_act', 'args.round', REMOVE],
    ['live_draft_act', 'args.round', 0],
    ['live_draft_act', 'args.round', 1.5],
    ['live_draft_act', 'args.round', '4'],
    ['live_draft_act', 'args.round', LIVE_DRAFT_ROUNDS + 1],
    ['live_draft_act', 'args.squadIndexes', REMOVE],
    ['live_draft_act', 'args.squadIndexes', 7],
    ['live_draft_act', 'args.squadIndexes', { 0: 7 }],
    ['live_draft_act', 'args.squadIndexes', [7, 7]],
    ['live_draft_act', 'args.squadIndexes', [-1]],
    ['live_draft_act', 'args.squadIndexes', [1.5]],
    ['live_draft_act', 'args.squadIndexes', ['7']],
    ['live_draft_act', 'args.squadIndexes', [null]],
    ['live_draft_act', 'args.squadIndexes', [MP_DRAFT_OP_INDEX_MAX + 1]],
    ['live_draft_act', 'args.squadIndexes', [1, 2, 3, 4, 5, 6]],
  ]

  it.each(ARGS_INVALID)('rejects %s when %s is %j', (example, field, value) => {
    const frame = withField(CLIENT_EXAMPLES[example], field, value)
    expect(parseClientFrame(frame)).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
    // The encoder refuses the same message, so a client bug never reaches the wire.
    expect(() => encodeClientMessage(frame as unknown as MpClientMessage)).toThrow('mp-protocol: invalid client message (bad-args)')
  })

  it('rejects numbers that JSON reads as not finite or not whole', () => {
    const frame = (round: string) => `{"type":"cmd","id":"${CMD_ID}","op":"ready","args":{"round":${round}}}`
    expect(parseClientMessage(frame('3'))).toMatchObject({ ok: true })
    for (const round of ['1e999', '-1e999', '3.0000001', '"3"', 'null', 'true', '[3]', '1e3']) {
      expect(parseClientMessage(frame(round)), round).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
    }
    for (const round of ['NaN', 'Infinity', '0x3', '03', '+3']) {
      expect(parseClientMessage(frame(round)), round).toStrictEqual({ ok: false, error: 'bad-json' })
    }
    // JSON can write a whole number in other ways. The output is the plain number.
    expect(parseClientMessage(frame('3.0'))).toMatchObject({ ok: true, message: { args: { round: 3 } } })
    expect(parseClientMessage(frame('3e0'))).toMatchObject({ ok: true, message: { args: { round: 3 } } })
    const zero = parseClientMessage(`{"type":"cmd","id":"${CMD_ID}","op":"draft_ops","args":{"fromIndex":-0,"ops":[["p",-0,-0]]}}`)
    expect(zero).toStrictEqual({ ok: true, message: cmd('draft_ops', { fromIndex: 0, ops: [['p', 0, 0]] }) })
  })

  it('reads the XI of a confirm as it came, for the replay to compare', () => {
    // Spaces, accents and a name at the cap stay as they are; other keys of an entry are dropped.
    const xi = XI_EXAMPLE.map((entry, index) => ({ ...entry, ...(index === 1 ? { name: ' Zé  da Silva ' } : {}), ...(index === 2 ? { name: 'n'.repeat(MP_XI_NAME_MAX) } : {}) }))
    const parsed = parseClientFrame(withField(cmd('confirm_draft', { ops: [['p', 0, 0]], xi }), 'args.xi.4.club', 'Grêmio'))
    expect(parsed).toStrictEqual({ ok: true, message: cmd('confirm_draft', { ops: [['p', 0, 0]], xi }) })
    // A rating of 0 and of the cap are formats the replay decides on; a whole float is the number.
    expect(parseClientMessage(encodeClientMessage(cmd('confirm_draft', { ops: [['r']], xi: XI_EXAMPLE.map((entry) => ({ ...entry, overall: 0 })) }))).ok).toBe(true)
    expect(parseClientFrame(withField(cmd('confirm_draft', { ops: [['r']], xi: XI_EXAMPLE }), 'args.xi.0.overall', MP_XI_OVERALL_MAX)).ok).toBe(true)
    const whole = parseClientMessage(encodeClientMessage(cmd('confirm_draft', { ops: [['r']], xi: XI_EXAMPLE })).replace('"overall":70', '"overall":70.0'))
    expect(whole).toStrictEqual({ ok: true, message: cmd('confirm_draft', { ops: [['r']], xi: XI_EXAMPLE }) })
    // The whole trace, as a draft_ops delta from 0.
    const ops = Array.from({ length: MP_DRAFT_OPS_MAX }, () => ['p', MP_DRAFT_OP_INDEX_MAX, MP_DRAFT_OP_INDEX_MAX] as MpDraftOp)
    expect(parseClientFrame(cmd('confirm_draft', { ops, xi: XI_EXAMPLE })).ok).toBe(true)
  })

  it('accepts a draft_ops delta up to the end of the trace and not past it', () => {
    const ops = Array.from({ length: MP_DRAFT_OPS_MAX }, () => ['p', MP_DRAFT_OP_INDEX_MAX, MP_DRAFT_OP_INDEX_MAX])
    expect(parseClientFrame(cmd('draft_ops', { fromIndex: 0, ops } as never)).ok).toBe(true)
    expect(parseClientFrame(cmd('draft_ops', { fromIndex: MP_DRAFT_OPS_MAX - 1, ops: [['r']] })).ok).toBe(true)
    expect(parseClientFrame(cmd('draft_ops', { fromIndex: MP_DRAFT_OPS_MAX, ops: [['r']] }))).toMatchObject({ error: 'bad-args' })
    expect(parseClientFrame(cmd('draft_ops', { fromIndex: 1, ops } as never))).toMatchObject({ error: 'bad-args' })
  })

  it('reads draft ops as sanitizeDraftTraceOps does, inside the index cap', () => {
    const random = mulberry32(20261120)
    const pick = <T,>(values: T[]): T => values[Math.floor(random() * values.length)]
    const index = () => pick<unknown>([0, 1, 10, 61, MP_DRAFT_OP_INDEX_MAX, Math.floor(random() * 40), -1, 1.5, '1', null])
    const legal = () => pick([0, 1, 10, 61, MP_DRAFT_OP_INDEX_MAX, Math.floor(random() * 40)])
    const op = () => pick<() => unknown>([
      () => ['r'], () => ['r'], () => ['p', legal(), legal()], () => ['p', legal(), legal()], () => ['p', legal(), legal()],
      () => ['p', index(), index()], () => ['p', index(), index()], () => ['p', index()], () => ['r', 0], () => 'r', () => [],
      () => ['s', legal(), legal()], () => ['s', legal(), legal()], () => ['s', index(), index()], () => ['s', legal()],
      () => ['s', legal(), legal(), 0], () => ['x', legal(), legal()],
    ])()
    let accepted = 0
    for (let run = 0; run < 400; run++) {
      const ops = Array.from({ length: 1 + Math.floor(random() * 6) }, op)
      const parsed = parseClientFrame({ type: 'cmd', id: CMD_ID, op: 'draft_ops', args: { fromIndex: 0, ops } })
      const expected = sanitizeDraftTraceOps(ops)
      if (!expected) {
        expect(parsed, JSON.stringify(ops)).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
        continue
      }
      accepted++
      expect(parsed, JSON.stringify(ops)).toStrictEqual({ ok: true, message: cmd('draft_ops', { fromIndex: 0, ops: expected }) })
    }
    expect(accepted).toBeGreaterThan(20)
  })

  it('reads the move of a signed player, as the client records it since #254', () => {
    // The client's own type: a trace it records must fit the wire type, and the reverse.
    const recorded: MultiplayerDraftTraceOp[] = [['p', 3, 0], ['s', 0, 4], ['r'], ['p', 1, 0]]
    const wire: MpDraftOp[] = recorded
    const back: MultiplayerDraftTraceOp[] = wire
    expect(back).toBe(recorded)
    expect(parseClientFrame(cmd('draft_ops', { fromIndex: 0, ops: wire }))).toStrictEqual({ ok: true, message: cmd('draft_ops', { fromIndex: 0, ops: sanitizeDraftTraceOps(recorded) as MpDraftOp[] }) })
    expect(parseClientFrame(cmd('draft_ops', { fromIndex: 0, ops: [['s', 0, MP_DRAFT_OP_INDEX_MAX + 1]] } as never))).toMatchObject({ error: 'bad-args' })
  })

  it('accepts exactly one of banHours, permanent and unban', () => {
    const target = { targetPlayerId: SEAT_ID }
    const choices = { banHours: 24, permanent: true, unban: true }
    const names = Object.keys(choices) as (keyof typeof choices)[]
    for (let mask = 0; mask < 8; mask++) {
      const chosen = names.filter((_, bit) => mask & (1 << bit))
      const args = { ...target, ...Object.fromEntries(chosen.map((name) => [name, choices[name]])) }
      const parsed = parseClientFrame({ type: 'cmd', id: CMD_ID, op: 'chat_moderate', args })
      if (chosen.length === 1) expect(parsed, chosen.join('+')).toStrictEqual({ ok: true, message: { type: 'cmd', id: CMD_ID, op: 'chat_moderate', args } })
      else expect(parsed, chosen.join('+') || 'none').toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
    }
    expect(parseClientFrame(cmd('chat_moderate', { ...target, banHours: 1 })).ok).toBe(true)
    expect(parseClientFrame(cmd('chat_moderate', { ...target, banHours: MP_CHAT_BAN_HOURS_MAX })).ok).toBe(true)
  })

  it('collapses the whitespace of user text and cuts it at its limit', () => {
    expect(chatBody('  Bom \n\n jogo,\t pessoal!  ')).toBe('Bom jogo, pessoal!')
    expect(chatBody('a'.repeat(MP_CHAT_BODY_MAX))).toHaveLength(MP_CHAT_BODY_MAX)
    // A longer body is cut, not refused.
    expect(chatBody(`${'a'.repeat(MP_CHAT_BODY_MAX - 1)} bcd`)).toBe('a'.repeat(MP_CHAT_BODY_MAX - 1))
    expect(chatBody('á'.repeat(300))).toBe('á'.repeat(MP_CHAT_BODY_MAX))

    expect(chatReport('  muito \n spam  ')).toMatchObject({ ok: true, message: { args: { reasonDetail: 'muito spam' } } })
    expect(chatReport('x'.repeat(300))).toMatchObject({ ok: true, message: { args: { reasonDetail: 'x'.repeat(MP_CHAT_REPORT_DETAIL_MAX) } } })
    // The client sends null for an empty detail today. It is the same as no detail.
    for (const empty of [null, '', '   ']) {
      expect(chatReport(empty)).toStrictEqual({ ok: true, message: cmd('chat_report', { messageId: MESSAGE_ID, reason: 'other' }) })
    }

    expect(chatUnban(' fez   as pazes ')).toMatchObject({ ok: true, message: { args: { reason: 'fez as pazes' } } })
    expect(chatUnban('y'.repeat(300))).toMatchObject({ ok: true, message: { args: { reason: 'y'.repeat(MP_CHAT_BAN_REASON_MAX) } } })
    for (const empty of [null, '', ' \n ']) {
      expect(chatUnban(empty)).toStrictEqual({ ok: true, message: cmd('chat_moderate', { targetPlayerId: SEAT_ID, unban: true }) })
    }
  })

  it('cuts user text by code point, never through an emoji', () => {
    const emoji = '😀'
    expect(emoji).toHaveLength(2)
    // 179 letters and an emoji are 180 characters in 181 UTF-16 units: the whole body fits.
    const full = `${'a'.repeat(MP_CHAT_BODY_MAX - 1)}${emoji}`
    expect(chatBody(full)).toBe(full)
    expect(chatBody(`${full}b`)).toBe(full)
    // One letter more and the emoji is the character that goes, whole.
    expect(chatBody(`${'a'.repeat(MP_CHAT_BODY_MAX)}${emoji}`)).toBe('a'.repeat(MP_CHAT_BODY_MAX))
    expect(chatBody(emoji.repeat(300))).toBe(emoji.repeat(MP_CHAT_BODY_MAX))
    // A family is one drawing made of five code points. The cut may fall inside it, never inside a pair.
    const family = '👨‍👩‍👧'
    for (let letters = MP_CHAT_BODY_MAX - 6; letters <= MP_CHAT_BODY_MAX; letters++) {
      const cut = chatBody(`${'a'.repeat(letters)}${family}${family}`)
      expect(cut && Array.from(cut), `${letters}`).toHaveLength(MP_CHAT_BODY_MAX)
      expect(cut, `${letters}`).not.toMatch(LONE_SURROGATE)
    }

    const detail = `${'x'.repeat(MP_CHAT_REPORT_DETAIL_MAX - 1)}${emoji}`
    expect(chatReport(`${detail}${emoji}`)).toMatchObject({ ok: true, message: { args: { reasonDetail: detail } } })
    const reason = `${'y'.repeat(MP_CHAT_BAN_REASON_MAX - 1)}${emoji}`
    expect(chatUnban(`${reason}${emoji}`)).toMatchObject({ ok: true, message: { args: { reason } } })
  })

  it('removes NUL, the other control characters and the bidi controls from user text', () => {
    expect(chatBody('gol\u0000aço')).toBe('golaço')
    expect(chatBody('\u0000gol\u0000\u0000aço\u0000')).toBe('golaço')
    // U+202E draws what follows from right to left: "abc<RLO>def" shows as "abcfed".
    expect(chatBody('abc\u202Edef')).toBe('abcdef')
    const removed: number[] = []
    for (let code = 0x00; code <= 0x1f; code++) if (!'\t\n\v\f\r'.includes(String.fromCharCode(code))) removed.push(code)
    for (let code = 0x7f; code <= 0x9f; code++) removed.push(code)
    for (let code = 0x202a; code <= 0x202e; code++) removed.push(code)
    for (let code = 0x2066; code <= 0x2069; code++) removed.push(code)
    expect(removed).toHaveLength(27 + 33 + 5 + 4)
    for (const code of removed) {
      const name = `U+${code.toString(16).padStart(4, '0')}`
      const char = String.fromCharCode(code)
      expect(chatBody(`a${char}b`), name).toBe('ab')
      // Between two spaces it leaves one space, not two.
      expect(chatBody(`a ${char} b`), name).toBe('a b')
      expect(chatReport(`a${char}b`), name).toMatchObject({ ok: true, message: { args: { reasonDetail: 'ab' } } })
      expect(chatUnban(`a${char}b`), name).toMatchObject({ ok: true, message: { args: { reason: 'ab' } } })
    }
    // The controls that are whitespace still become one space.
    for (const space of ['\t', '\n', '\v', '\f', '\r', '\r\n']) expect(chatBody(`a${space}b`), JSON.stringify(space)).toBe('a b')
    // The characters next to the removed ranges stay, and so do the marks other scripts and emoji need.
    for (const kept of ['~', '\u00a1', '\u2029x', '\u202fx', '\u2065', '\u206a', '\u200d', '\u200e', '\u200f', 'مرحبا', '👨‍👩‍👧', 'ação']) {
      expect(chatBody(`a${kept}b`), JSON.stringify(kept)).toBe(`a${kept.replace(/\s/, ' ')}b`)
    }
    // The removed characters do not count for the limit.
    expect(chatBody(`${'\u0000'.repeat(500)}${'a'.repeat(MP_CHAT_BODY_MAX)}`)).toBe('a'.repeat(MP_CHAT_BODY_MAX))
    // A text with nothing else is an empty text.
    expect(parseClientFrame(cmd('chat_send', { clientMessageId: 'chat-12345678', body: '\u0000 \u202e\u0007' }))).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
    expect(chatReport('\u0000\u202e')).toStrictEqual({ ok: true, message: cmd('chat_report', { messageId: MESSAGE_ID, reason: 'other' }) })
    expect(chatUnban('\u0000\u202e')).toStrictEqual({ ok: true, message: cmd('chat_moderate', { targetPlayerId: SEAT_ID, unban: true }) })
  })

  it('removes a surrogate that arrives without its pair', () => {
    // JSON can carry half of a pair ("\ud83d"), and JSON.parse hands it over as it came.
    expect(chatBody('a\ud83d')).toBe('a')
    expect(chatBody('\ude00a')).toBe('a')
    expect(chatBody('a\ud83d b\ude00')).toBe('a b')
    expect(chatBody('\ud83d\ud83d😀\ude00')).toBe('😀')
    expect(parseClientMessage(`{"type":"cmd","id":"${CMD_ID}","op":"chat_send","args":{"clientMessageId":"chat-12345678","body":"\\ud83d"}}`)).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
    expect(chatReport('spam\udfff')).toMatchObject({ ok: true, message: { args: { reasonDetail: 'spam' } } })
    expect(chatUnban('\ud800ok')).toMatchObject({ ok: true, message: { args: { reason: 'ok' } } })
  })

  it('drops unknown fields at every level', () => {
    const hello = parseClientFrame({ ...HELLO_SEAT, playerToken: 'secret', extra: { deep: [1, 2] } })
    expect(hello).toStrictEqual({ ok: true, message: HELLO_SEAT })
    const auth = parseClientFrame({ ...CLIENT_EXAMPLES.auth, userId: 'u1' })
    expect(auth).toStrictEqual({ ok: true, message: CLIENT_EXAMPLES.auth })
    for (const [name, message] of Object.entries(CLIENT_EXAMPLES)) {
      if (message.type !== 'cmd') continue
      const frame = { ...message, code: 'ABC123', playerToken: 'secret', args: { ...message.args, playerId: 'p1', extra: { deep: true } } }
      expect(parseClientFrame(frame), name).toStrictEqual({ ok: true, message })
    }
  })

  it('accepts a cmd id in upper case, as the Edge Function does, and reads it in lower case', () => {
    const upper = CMD_ID.toUpperCase()
    const mixed = CMD_ID.replace(/[a-f]/g, (letter, at: number) => (at % 2 ? letter.toUpperCase() : letter))
    expect(new Set([CMD_ID, upper, mixed]).size).toBe(3)
    // One command, whatever the case it was written in: the idempotency key is the same.
    for (const id of [CMD_ID, upper, mixed]) {
      expect(parseClientFrame({ ...CLIENT_EXAMPLES.resync, id }), id).toStrictEqual({ ok: true, message: CLIENT_EXAMPLES.resync })
      expect(encodeClientMessage({ ...CLIENT_EXAMPLES.resync, id } as MpClientMessage), id).toBe(encodeClientMessage(CLIENT_EXAMPLES.resync))
      // The id a refused cmd is answered with is the same key.
      expect(parseClientFrame({ type: 'cmd', id, op: 'kick' }), id).toStrictEqual({ ok: false, error: 'unknown-op', id: CMD_ID })
      expect(parseClientFrame({ type: 'cmd', id, op: 'ready', args: {} }), id).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
      expect(parseClientFrame({ type: 'cmd', id }), id).toStrictEqual({ ok: false, error: 'bad-cmd', id: CMD_ID })
      // And the ack that repeats it reaches the client in the same form.
      expect(parseServerFrame({ ...SERVER_EXAMPLES['ack ok'], id }), id).toStrictEqual({ ok: true, known: true, message: SERVER_EXAMPLES['ack ok'] })
      expect(encodeServerMessage({ ...SERVER_EXAMPLES['ack error'], id } as MpServerMessage), id).toBe(encodeServerMessage(SERVER_EXAMPLES['ack error']))
    }
  })

  it('reads the other ids of a cmd in lower case too', () => {
    const report = parseClientFrame(cmd('chat_report', { messageId: MESSAGE_ID.toUpperCase(), reason: 'spam' }))
    expect(report).toStrictEqual({ ok: true, message: CLIENT_EXAMPLES['chat_report plain'] })
    const moderate = parseClientFrame(cmd('chat_moderate', { targetPlayerId: SEAT_ID.toUpperCase(), unban: true }))
    expect(moderate).toStrictEqual({ ok: true, message: CLIENT_EXAMPLES['chat_moderate unban'] })
  })
})

describe('mp-core protocol: frame limits and hostile input', () => {
  it('rejects a frame that is not text', () => {
    const bytes = new TextEncoder().encode(encodeClientMessage(CLIENT_EXAMPLES.resync))
    for (const raw of [undefined, null, 0, NaN, true, 10n, Symbol('frame'), () => '{}', {}, [], CLIENT_EXAMPLES.resync, bytes, bytes.buffer, new Date(0)]) {
      expect(parseClientMessage(raw)).toStrictEqual({ ok: false, error: 'not-text' })
      expect(parseServerMessage(raw)).toStrictEqual({ ok: false, error: 'not-text' })
    }
  })

  it('rejects text that is not a JSON object with a known type', () => {
    for (const raw of ['', ' ', '{', '{"type":"cmd"', 'hello', "{'type':'auth'}", '{"type":"cmd",}', '\u0000']) {
      expect(parseClientMessage(raw), raw).toStrictEqual({ ok: false, error: 'bad-json' })
      expect(parseServerMessage(raw), raw).toStrictEqual({ ok: false, error: 'bad-json' })
    }
    for (const raw of ['null', '1', '"hello"', 'true', '[]', '[{"type":"auth"}]', '{}', '{"type":5}', '{"type":null}', '{"type":["hello"]}']) {
      expect(parseClientMessage(raw), raw).toStrictEqual({ ok: false, error: 'bad-frame' })
      expect(parseServerMessage(raw), raw).toStrictEqual({ ok: false, error: 'bad-frame' })
    }
    for (const type of ['', 'HELLO', 'ping', 'welcome', 'ack', 'event', '__proto__', 'constructor', 'toString']) {
      expect(parseClientFrame({ type }), type).toStrictEqual({ ok: false, error: 'unknown-type' })
    }
    for (const type of ['', 'WELCOME', 'ping', 'hello', 'auth', 'cmd', '__proto__', 'constructor', 'toString']) {
      expect(parseServerFrame({ type }), type).toStrictEqual({ ok: false, error: 'unknown-type' })
    }
  })

  it('rejects an oversize frame before it parses it', () => {
    const frame = encodeClientMessage(CLIENT_EXAMPLES.chat_send)
    const atLimit = frame + ' '.repeat(MP_MAX_CLIENT_FRAME_LENGTH - frame.length)
    const parse = vi.spyOn(JSON, 'parse')
    try {
      expect(parseClientMessage(atLimit)).toStrictEqual({ ok: true, message: CLIENT_EXAMPLES.chat_send })
      expect(parse).toHaveBeenCalledTimes(1)
      expect(parseClientMessage(`${atLimit} `)).toStrictEqual({ ok: false, error: 'too-large' })
      // Not valid JSON either, and still the size answers first.
      expect(parseClientMessage('{'.repeat(MP_MAX_CLIENT_FRAME_LENGTH + 1))).toStrictEqual({ ok: false, error: 'too-large' })
      expect(parseClientMessage('x'.repeat(5_000_000))).toStrictEqual({ ok: false, error: 'too-large' })
      expect(parse).toHaveBeenCalledTimes(1)
    } finally {
      parse.mockRestore()
    }
  })

  it('fits the largest frames a client can build', () => {
    const fullTrace = encodeClientMessage(cmd('draft_ops', {
      fromIndex: 0,
      ops: Array.from({ length: MP_DRAFT_OPS_MAX }, () => ['p', MP_DRAFT_OP_INDEX_MAX, MP_DRAFT_OP_INDEX_MAX] as ['p', number, number]),
    }))
    // The arithmetic in the comment of MP_MAX_CLIENT_FRAME_LENGTH.
    expect(fullTrace.length).toBe(107 + 1119)
    const largestHello = encodeClientMessage({
      ...HELLO_SEAT,
      ticket: 'a'.repeat(MP_TICKET_MAX_LENGTH),
      clientBuildId: 'b'.repeat(64),
      engineVersion: MP_ENGINE_VERSION_MAX,
      lastSeq: Number.MAX_SAFE_INTEGER,
      capabilities: Object.fromEntries(Array.from({ length: MP_CAPABILITIES_MAX }, (_, index) => [`${String.fromCharCode(97 + index)}${'c'.repeat(31)}`, MP_CAPABILITY_LEVEL_MAX])),
    } as MpClientMessage)
    // The confirm that follows it: the whole trace again and an XI of the longest names of the squad
    // data (28 characters); at the caps of the protocol; and with every character of the names one
    // the encoder writes with a backslash.
    const confirmOf = (name: string, overall: number) => encodeClientMessage(cmd('confirm_draft', {
      ops: Array.from({ length: MP_DRAFT_OPS_MAX }, () => ['p', MP_DRAFT_OP_INDEX_MAX, MP_DRAFT_OP_INDEX_MAX] as MpDraftOp),
      xi: XI_EXAMPLE.map(() => ({ pos: 'ZAG', name, overall })),
    }))
    const realConfirm = confirmOf('n'.repeat(28), 99)
    const capsConfirm = confirmOf('n'.repeat(MP_XI_NAME_MAX), MP_XI_OVERALL_MAX)
    const quotedConfirm = confirmOf('"'.repeat(MP_XI_NAME_MAX), MP_XI_OVERALL_MAX)
    expect([realConfirm.length, capsConfirm.length]).toEqual([1938, 2345])
    expect(quotedConfirm.length).toBe(capsConfirm.length + MP_XI_SIZE * MP_XI_NAME_MAX)
    for (const frame of [realConfirm, capsConfirm, quotedConfirm]) {
      expect(frame.length).toBeLessThan(MP_MAX_CLIENT_FRAME_LENGTH)
      expect(parseClientMessage(frame).ok).toBe(true)
    }
    // The longest texts the encoder writes: every character is a pair (an emoji) or needs a backslash.
    const chatOf = (body: string) => cmd('chat_send', { clientMessageId: 'm'.repeat(96), body })
    const banOf = (reason: string) => cmd('chat_moderate', { targetPlayerId: SEAT_ID, reason, banHours: MP_CHAT_BAN_HOURS_MAX })
    const longestChat = encodeClientMessage(chatOf('😀'.repeat(MP_CHAT_BODY_MAX)))
    const longestBan = encodeClientMessage(banOf('😀'.repeat(MP_CHAT_BAN_REASON_MAX)))
    expect(encodeClientMessage(chatOf('"'.repeat(MP_CHAT_BODY_MAX))).length).toBe(longestChat.length)
    expect(encodeClientMessage(banOf('\\'.repeat(MP_CHAT_BAN_REASON_MAX))).length).toBe(longestBan.length)
    expect([largestHello.length, longestChat.length, longestBan.length]).toEqual([1405, 211 + 2 * MP_CHAT_BODY_MAX, 173 + 2 * MP_CHAT_BAN_REASON_MAX])
    for (const frame of [fullTrace, largestHello, longestChat, longestBan]) {
      expect(frame.length).toBeLessThan(MP_MAX_CLIENT_FRAME_LENGTH / 2)
      expect(parseClientMessage(frame).ok).toBe(true)
    }
    // Another client may write each half of every pair as a \uXXXX escape, twelve characters for
    // one. Those frames still fit, and they are read as the same messages.
    const escaped = (frame: string) => frame.replaceAll('😀', '\\ud83d\\ude00')
    expect([escaped(longestChat).length, escaped(longestBan).length]).toEqual([211 + 12 * MP_CHAT_BODY_MAX, 173 + 12 * MP_CHAT_BAN_REASON_MAX])
    for (const frame of [longestChat, longestBan]) {
      expect(escaped(frame).length).toBeLessThan(MP_MAX_CLIENT_FRAME_LENGTH)
      expect(parseClientMessage(escaped(frame))).toStrictEqual(parseClientMessage(frame))
    }
  })

  it('never lets a prototype key reach the output, and leaves Object.prototype alone', () => {
    const polluted = '{"polluted":"yes"}'
    const nasty = `"__proto__":${polluted},"constructor":{"prototype":${polluted}},"prototype":${polluted}`
    const frames = [
      `{"type":"cmd","id":"${CMD_ID}","op":"presence","args":{"idle":true,${nasty}},${nasty}}`,
      `{"type":"cmd","id":"${CMD_ID}","op":"resync","args":{${nasty}},${nasty}}`,
      `{"type":"cmd","id":"${CMD_ID}","op":"draft_ops","args":{"fromIndex":0,"ops":[["r"]],${nasty}},${nasty}}`,
      `{"type":"cmd","id":"${CMD_ID}","op":"chat_moderate","args":{"targetPlayerId":"${SEAT_ID}","unban":true,${nasty}}}`,
      `{"type":"auth","ticket":"${TICKET}",${nasty}}`,
      `{"type":"hello","v":1,"clientBuildId":"${BUILD_ID}","engineVersion":8,"engineFingerprint":"${FINGERPRINT}","capabilities":{"liveDraft":1,"__proto__":1,"constructor":2,"prototype":3,"valueOf":4},${nasty}}`,
    ]
    for (const raw of frames) {
      const parsed = parseClientMessage(raw)
      expect(parsed.ok, raw).toBe(true)
      if (!parsed.ok) continue
      expect(ownKeysDeep(parsed.message).filter((key) => FORBIDDEN_KEYS.includes(key)), raw).toEqual([])
      expect(Object.getPrototypeOf(parsed.message)).toBe(Object.prototype)
      expect((parsed.message as unknown as Record<string, unknown>).polluted).toBeUndefined()
      // The canonical frame carries none of it.
      expect(encodeClientMessage(parsed.message)).not.toMatch(/__proto__|constructor|prototype|polluted|valueOf/)
    }
    // A field that only the prototype chain could supply is a missing field.
    expect(parseClientMessage(`{"type":"cmd","id":"${CMD_ID}","op":"presence","args":{"__proto__":{"idle":true}}}`)).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
    expect(parseClientMessage(`{"__proto__":{"type":"auth","ticket":"${TICKET}"}}`)).toStrictEqual({ ok: false, error: 'bad-frame' })
    // The welcome capabilities go through the same filter.
    const welcome = parseServerMessage(`{"type":"welcome","v":1,"role":"spectator","seq":0,"serverTime":1,"capabilities":{"liveDraft":1,"__proto__":1,"constructor":2,"prototype":3},"snapshot":{"room":{},"players":[]},${nasty}}`)
    expect(welcome.ok && welcome.known && welcome.message.type === 'welcome' && welcome.message.capabilities).toStrictEqual({ liveDraft: 1 })
    expect(welcome.ok && Object.keys(welcome.message).sort()).toEqual(['capabilities', 'role', 'seq', 'serverTime', 'snapshot', 'type', 'v'])

    expect(Object.getOwnPropertyNames(Object.prototype)).not.toContain('polluted')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(([] as unknown as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.keys(Object.prototype)).toEqual([])
  })

  it('reads only own fields, even when Object.prototype was polluted by someone else', () => {
    const proto = Object.prototype as unknown as Record<string, unknown>
    proto.ticket = TICKET
    proto.args = { idle: true }
    proto.lastSeq = 7
    try {
      expect(parseClientMessage('{"type":"auth"}')).toStrictEqual({ ok: false, error: 'bad-auth' })
      expect(parseClientMessage(`{"type":"cmd","id":"${CMD_ID}","op":"presence"}`)).toStrictEqual({ ok: false, error: 'bad-args', id: CMD_ID })
      const hello = parseClientFrame(CLIENT_EXAMPLES['hello spectator'])
      expect(hello.ok && Object.keys(hello.message)).toEqual(['type', 'v', 'clientBuildId', 'engineVersion', 'engineFingerprint'])
    } finally {
      delete proto.ticket
      delete proto.args
      delete proto.lastSeq
    }
  })

  // Deterministic junk: the same seed gives the same inputs on every run.
  function junkSource(seed: number) {
    const random = mulberry32(seed)
    const below = (limit: number) => Math.floor(random() * limit)
    const pick = <T,>(values: readonly T[]): T => values[below(values.length)]
    const words = [
      'type', 'hello', 'auth', 'cmd', 'welcome', 'ack', 'event', 'id', 'op', 'args', 'v', 'ticket', 'seq', 'data', 'serverTime', 'snapshot', 'room', 'players',
      'capabilities', 'ops', 'fromIndex', 'round', 'squadIndexes', 'idle', 'ok', 'error', 'result', 'role', 'playerId', 'messages', 'view',
      '__proto__', 'constructor', 'prototype', 'toString', 'length', ...MP_OPS, ...MP_EVENT_TYPES, CMD_ID, TICKET, FINGERPRINT, BUILD_ID,
    ]
    const scalar = (): unknown => pick<() => unknown>([
      () => null, () => true, () => false, () => 0, () => -0, () => 1, () => -1, () => 1.5, () => 80, () => 81, () => 2 ** 53, () => 1e308, () => -1e308,
      () => below(2000) - 1000, () => '', () => pick(words), () => 'a'.repeat(below(700)), () => '\u0000\ud800"\\\n', () => String(below(100)),
    ])()
    const value = (depth: number): unknown => {
      const kind = depth <= 0 ? 0 : below(4)
      if (kind === 1) return Array.from({ length: below(5) }, () => value(depth - 1))
      if (kind === 2) return JSON.parse(`{${Array.from({ length: below(6) }, () => `${JSON.stringify(pick(words))}:${JSON.stringify(value(depth - 1)) ?? 'null'}`).join(',')}}`)
      return scalar()
    }
    const text = () => {
      const pieces = ['{', '}', '[', ']', ':', ',', '"', '\\', ' ', '\n', 'null', 'true', '1e999', '-0', '0.5', '\u0000', '\ud83d', 'é', ...words.slice(0, 40).map((word) => `"${word}"`)]
      return Array.from({ length: below(60) }, () => pick(pieces)).join('')
    }
    // One valid frame with a field at a random depth replaced, removed or added.
    const mutated = (frame: unknown): unknown => {
      const copy = clone(frame) as Frame
      let target = copy
      while (below(2) === 0) {
        const nested = Object.keys(target).filter((key) => target[key] && typeof target[key] === 'object' && !Array.isArray(target[key]))
        if (!nested.length) break
        target = target[pick(nested)] as Frame
      }
      const keys = Object.keys(target)
      const action = below(4)
      if (action === 0 && keys.length) delete target[pick(keys)]
      else if (action === 1) Object.defineProperty(target, pick(words), { value: value(2), enumerable: true, configurable: true, writable: true })
      else if (keys.length) target[pick(keys)] = value(2)
      return copy
    }
    const damaged = (raw: string): string => {
      const at = below(raw.length + 1)
      const action = below(3)
      if (action === 0) return raw.slice(0, at)
      if (action === 1) return raw.slice(0, at) + pick(['"', '}', ']', ',', '\\', '0', 'x', '\u0000']) + raw.slice(at)
      return raw.slice(0, at) + raw.slice(at + 1 + below(5))
    }
    return { below, pick, value, text, mutated, damaged }
  }

  it('never throws on junk from a client, and what it accepts is canonical', () => {
    const junk = junkSource(38_0_2026)
    const valid = Object.values(CLIENT_EXAMPLES)
    const inputs: string[] = []
    for (let run = 0; run < 300; run++) inputs.push(junk.text())
    for (let run = 0; run < 300; run++) inputs.push(JSON.stringify(junk.value(4)) ?? 'null')
    for (let run = 0; run < 600; run++) inputs.push(JSON.stringify(junk.mutated(junk.pick(valid))))
    for (let run = 0; run < 300; run++) inputs.push(junk.damaged(encodeClientMessage(junk.pick(valid))))
    let accepted = 0
    const errors = new Set<string>()
    for (const raw of inputs) {
      let parsed!: ReturnType<typeof parseClientMessage>
      expect(() => { parsed = parseClientMessage(raw) }, raw).not.toThrow()
      if (!parsed.ok) {
        expect(MP_CLIENT_PARSE_ERRORS, raw).toContain(parsed.error)
        expect(Object.keys(parsed).every((key) => ['ok', 'error', 'id'].includes(key))).toBe(true)
        errors.add(parsed.error)
        continue
      }
      accepted++
      expect(ownKeysDeep(parsed.message).filter((key) => FORBIDDEN_KEYS.includes(key)), raw).toEqual([])
      // Reading the canonical frame again gives the same message: nothing unknown survived.
      expect(parseClientMessage(encodeClientMessage(parsed.message)), raw).toStrictEqual(parsed)
    }
    // The run reached both sides of the validators, not only the first check.
    expect(accepted).toBeGreaterThan(50)
    expect([...errors].sort()).toEqual(expect.arrayContaining(['bad-args', 'bad-cmd', 'bad-frame', 'bad-hello', 'bad-json', 'unknown-op']))
    expect(Object.keys(Object.prototype)).toEqual([])
  })

  it('never throws on junk from a server', () => {
    const junk = junkSource(2026_11_20)
    const valid = Object.values(SERVER_EXAMPLES)
    const inputs: string[] = []
    for (let run = 0; run < 300; run++) inputs.push(junk.text())
    for (let run = 0; run < 300; run++) inputs.push(JSON.stringify(junk.value(4)) ?? 'null')
    for (let run = 0; run < 600; run++) inputs.push(JSON.stringify(junk.mutated(junk.pick(valid))))
    for (let run = 0; run < 300; run++) inputs.push(junk.damaged(encodeServerMessage(junk.pick(valid))))
    let accepted = 0
    const errors = new Set<string>()
    for (const raw of inputs) {
      let parsed!: ReturnType<typeof parseServerMessage>
      expect(() => { parsed = parseServerMessage(raw) }, raw).not.toThrow()
      if (!parsed.ok) {
        expect(MP_SERVER_PARSE_ERRORS, raw).toContain(parsed.error)
        errors.add(parsed.error)
        continue
      }
      accepted++
      if (parsed.known) expect(parseServerMessage(encodeServerMessage(parsed.message)), raw).toStrictEqual(parsed)
    }
    expect(accepted).toBeGreaterThan(50)
    expect([...errors].sort()).toEqual(expect.arrayContaining(['bad-ack', 'bad-event', 'bad-frame', 'bad-json', 'bad-welcome']))
    expect(Object.keys(Object.prototype)).toEqual([])
  })
})

describe('mp-core protocol: server -> client', () => {
  it.each(Object.entries(SERVER_EXAMPLES))('round-trips %s', (_name, message) => {
    const parsed = parseServerMessage(encodeServerMessage(message))
    expect(parsed).toStrictEqual({ ok: true, known: true, message })
    expect(parsed.ok && parsed.message).not.toBe(message)
  })

  it('pins the canonical frames', () => {
    const frames = Object.fromEntries(Object.entries(SERVER_EXAMPLES).map(([name, message]) => [name, encodeServerMessage(message)]))
    expect(frames).toMatchInlineSnapshot(`
      {
        "ack error": "{"type":"ack","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","ok":false,"error":"host-only","serverTime":1795000000000}",
        "ack error with result": "{"type":"ack","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","ok":false,"error":"chat-banned","result":{"bannedUntil":"2026-12-01T00:00:00.000Z"},"serverTime":1795000000000}",
        "ack ok": "{"type":"ack","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","ok":true,"serverTime":1795000000000}",
        "ack ok with result": "{"type":"ack","id":"3f2b8c1e-6a4d-4f7b-9c2e-1d5a7b9c0e11","ok":true,"result":{"round":3},"serverTime":1795000000000}",
        "event chat": "{"type":"event","seq":49,"event":"chat","data":{"messages":[{"id":"9b2d5f8a-1c3e-4a6b-8d7f-0e1a2b3c4d5e","room_id":"room-1","player_id":"7c9e6679-7425-40de-944b-e07fc1f90ae7","display_name":"Ana","body":"Bom jogo!","created_at":"2026-11-20T12:00:00.000Z"}]},"serverTime":1795000000000}",
        "event draft": "{"type":"event","seq":44,"event":"draft","data":{"playerId":"7c9e6679-7425-40de-944b-e07fc1f90ae7","picksCount":3},"serverTime":1795000000000}",
        "event finish": "{"type":"event","seq":47,"event":"finish","data":{"championPlayerId":"7c9e6679-7425-40de-944b-e07fc1f90ae7"},"serverTime":1795000000000}",
        "event gift": "{"type":"event","seq":50,"event":"gift","data":{"giftEvents":[{"id":"0123456789abcdef0123456789abcdef","at":"2026-11-28T10:00:00.000Z","payerName":"Ana","recipientName":"Bia","tier":"member"}]},"serverTime":1795000000000}",
        "event live_draft": "{"type":"event","seq":52,"event":"live_draft","data":{"view":{"v":1,"rules":3,"round":0,"rounds":11,"phase":"intro","done":false}},"serverTime":1795000000000}",
        "event player": "{"type":"event","seq":43,"event":"player","data":{"id":"7c9e6679-7425-40de-944b-e07fc1f90ae7","draft_status":"drafting"},"serverTime":1795000000000}",
        "event points": "{"type":"event","seq":48,"event":"points","data":{"byPlayerId":{"7c9e6679-7425-40de-944b-e07fc1f90ae7":120}},"serverTime":1795000000000}",
        "event presence": "{"type":"event","seq":51,"event":"presence","data":{"playerId":"7c9e6679-7425-40de-944b-e07fc1f90ae7","online":true,"idle":false},"serverTime":1795000000000}",
        "event ready": "{"type":"event","seq":46,"event":"ready","data":{"round":1,"readyPlayerIds":["7c9e6679-7425-40de-944b-e07fc1f90ae7"]},"serverTime":1795000000000}",
        "event room": "{"type":"event","seq":42,"event":"room","data":{"status":"drafting"},"serverTime":1795000000000}",
        "event round": "{"type":"event","seq":45,"event":"round","data":{"roundNumber":1},"serverTime":1795000000000}",
        "welcome seat": "{"type":"welcome","v":1,"role":"seat","playerId":"7c9e6679-7425-40de-944b-e07fc1f90ae7","seq":41,"serverTime":1795000000000,"capabilities":{"liveDraft":1,"weekendGroups":1},"liveDraft":{"v":1,"rules":3,"round":0,"rounds":11,"phase":"intro","done":false},"snapshot":{"room":{"id":"room-1","code":"ABC123","status":"lobby","capacity":20},"players":[{"id":"7c9e6679-7425-40de-944b-e07fc1f90ae7","slot_number":1,"display_name":"Ana"}]}}",
        "welcome spectator": "{"type":"welcome","v":1,"role":"spectator","seq":0,"serverTime":1795000000000,"capabilities":{},"snapshot":{"room":{"id":"room-1","code":"ABC123","status":"lobby","capacity":20},"players":[{"id":"7c9e6679-7425-40de-944b-e07fc1f90ae7","slot_number":1,"display_name":"Ana"}]}}",
      }
    `)
  })

  it('puts serverTime, an epoch in whole milliseconds, on every server frame', () => {
    for (const [name, message] of Object.entries(SERVER_EXAMPLES)) {
      expect(JSON.parse(encodeServerMessage(message)).serverTime, name).toBe(SERVER_TIME)
      for (const serverTime of [REMOVE, -1, 1.5, '2026-11-20T12:00:00.000Z', String(SERVER_TIME), null, Number.MAX_SAFE_INTEGER + 1]) {
        const parsed = parseServerFrame(withField(message, 'serverTime', serverTime))
        expect(parsed, `${name} ${String(serverTime)}`).toStrictEqual({ ok: false, error: `bad-${message.type}` })
      }
    }
  })

  const WELCOME_INVALID: [string, unknown, string][] = [
    ['v', REMOVE, 'bad-welcome'],
    ['v', '1', 'bad-welcome'],
    ['v', 0, 'bad-welcome'],
    ['v', 2, 'unsupported-version'],
    ['role', REMOVE, 'bad-welcome'],
    ['role', 'admin', 'bad-welcome'],
    ['role', 1, 'bad-welcome'],
    ['playerId', REMOVE, 'bad-welcome'],
    ['playerId', '', 'bad-welcome'],
    ['playerId', 'p'.repeat(MP_PLAYER_ID_MAX_LENGTH + 1), 'bad-welcome'],
    ['playerId', 7, 'bad-welcome'],
    ['seq', REMOVE, 'bad-welcome'],
    ['seq', -1, 'bad-welcome'],
    ['seq', 1.5, 'bad-welcome'],
    ['seq', '41', 'bad-welcome'],
    ['seq', Number.MAX_SAFE_INTEGER + 1, 'bad-welcome'],
    ['capabilities', REMOVE, 'bad-welcome'],
    ['capabilities', [], 'bad-welcome'],
    ['capabilities', { liveDraft: 'yes' }, 'bad-welcome'],
    ['liveDraft', 5, 'bad-welcome'],
    ['liveDraft', [], 'bad-welcome'],
    ['liveDraft', null, 'bad-welcome'],
    ['snapshot', REMOVE, 'bad-welcome'],
    ['snapshot', null, 'bad-welcome'],
    ['snapshot', 'ABC123', 'bad-welcome'],
    ['snapshot', [], 'bad-welcome'],
    ['snapshot', {}, 'bad-welcome'],
    ['snapshot', { room: {} }, 'bad-welcome'],
    ['snapshot', { players: [] }, 'bad-welcome'],
    ['snapshot', { room: null, players: [] }, 'bad-welcome'],
    ['snapshot', { room: {}, players: [{ id: 'p1' }, 5] }, 'bad-welcome'],
    ['snapshot', { room: {}, players: [null] }, 'bad-welcome'],
    ['snapshot', { room: {}, players: [[]] }, 'bad-welcome'],
    ['snapshot', { room: [], players: [] }, 'bad-welcome'],
    ['snapshot', { room: 'ABC123', players: [] }, 'bad-welcome'],
    ['snapshot', { room: {}, players: {} }, 'bad-welcome'],
    ['snapshot', { room: {}, players: null }, 'bad-welcome'],
  ]

  it.each(WELCOME_INVALID)('rejects a welcome whose %s is %j', (field, value, error) => {
    expect(parseServerFrame(withField(SERVER_EXAMPLES['welcome seat'], field, value))).toStrictEqual({ ok: false, error })
  })

  it('checks only the frame of the snapshot and hands the rest over as it came', () => {
    const snapshot = { room: { code: 'ABC123', future: { nested: [1, { a: null }] } }, players: [{ id: 'p1', unknown: true }, {}], extra: 'kept' }
    const parsed = parseServerFrame({ ...SERVER_EXAMPLES['welcome spectator'], snapshot })
    expect(parsed.ok && parsed.known && parsed.message.type === 'welcome' && parsed.message.snapshot).toStrictEqual(snapshot)
  })

  it('gives a spectator no playerId and drops other unknown fields', () => {
    const parsed = parseServerFrame({ ...SERVER_EXAMPLES['welcome spectator'], playerId: SEAT_ID, playerToken: 'secret', debug: { a: 1 } })
    expect(parsed).toStrictEqual({ ok: true, known: true, message: SERVER_EXAMPLES['welcome spectator'] })
    const ack = parseServerFrame({ ...SERVER_EXAMPLES['ack ok'], error: 'left-over', snapshot: SNAPSHOT })
    expect(ack).toStrictEqual({ ok: true, known: true, message: SERVER_EXAMPLES['ack ok'] })
    const chat = parseServerFrame({ ...SERVER_EXAMPLES['event chat'], roomCode: 'ABC123' })
    expect(chat).toStrictEqual({ ok: true, known: true, message: SERVER_EXAMPLES['event chat'] })
  })

  const ACK_INVALID: [string, string, unknown][] = [
    ['ack ok', 'id', REMOVE],
    ['ack ok', 'id', 'cmd-1'],
    ['ack ok', 'id', 1],
    ['ack ok', 'ok', REMOVE],
    ['ack ok', 'ok', 'true'],
    ['ack ok', 'ok', 1],
    ['ack ok', 'ok', null],
    ['ack ok with result', 'result', []],
    ['ack ok with result', 'result', 'done'],
    ['ack ok with result', 'result', null],
    ['ack ok with result', 'result', 3],
    ['ack error', 'error', REMOVE],
    ['ack error', 'error', ''],
    ['ack error', 'error', 'Host-Only'],
    ['ack error', 'error', 'report_rate_limited'],
    ['ack error', 'error', 'chat_banned:2026-12-01T00:00:00.000Z'],
    ['ack error', 'error', 'a'.repeat(65)],
    ['ack error', 'error', 404],
    ['ack error', 'error', null],
  ]

  it.each(ACK_INVALID)('rejects an %s whose %s is %j', (example, field, value) => {
    const frame = withField(SERVER_EXAMPLES[example], field, value)
    expect(parseServerFrame(frame)).toStrictEqual({ ok: false, error: 'bad-ack' })
    expect(() => encodeServerMessage(frame as unknown as MpServerMessage)).toThrow('mp-protocol: invalid server message (bad-ack)')
  })

  const EVENT_INVALID: [string, string, unknown][] = [
    ['event room', 'seq', REMOVE],
    ['event room', 'seq', -1],
    ['event room', 'seq', 1.5],
    ['event room', 'seq', '42'],
    ['event room', 'seq', null],
    ['event room', 'event', REMOVE],
    ['event room', 'event', ''],
    ['event room', 'event', 5],
    ['event room', 'event', ['room']],
    ['event room', 'event', 'e'.repeat(MP_EVENT_TYPE_MAX_LENGTH + 1)],
    ['event room', 'data', REMOVE],
    ['event room', 'data', null],
    ['event room', 'data', []],
    ['event room', 'data', 'drafting'],
    ['event room', 'data', 7],
    ['event chat', 'data', {}],
    ['event chat', 'data.messages', 'oi'],
    ['event chat', 'data.messages', {}],
    ['event chat', 'data.messages', null],
    ['event live_draft', 'data', {}],
    ['event live_draft', 'data.view', []],
    ['event live_draft', 'data.view', 'intro'],
    ['event live_draft', 'data.view', null],
  ]

  it.each(EVENT_INVALID)('rejects an %s whose %s is %j', (example, field, value) => {
    expect(parseServerFrame(withField(SERVER_EXAMPLES[example], field, value))).toStrictEqual({ ok: false, error: 'bad-event' })
  })

  it('accepts a known event of every type with the data untouched', () => {
    for (const type of MP_EVENT_TYPES) {
      const data = { messages: [{ any: 'row' }, 7], view: { phase: 'race' }, future: [1, { deep: null }], seq: 'not the envelope' }
      const parsed = parseServerFrame({ type: 'event', seq: 9, event: type, data, serverTime: SERVER_TIME })
      expect(parsed, type).toStrictEqual({ ok: true, known: true, message: { type: 'event', seq: 9, event: type, data, serverTime: SERVER_TIME } })
    }
  })

  it('passes an event of an unknown type with its data untouched, marked as not known', () => {
    for (const data of [{ rows: [1, 2, { deep: true }], view: null }, [1, 2, 3], 'text', 7, null, true]) {
      const parsed = parseServerFrame({ type: 'event', seq: 77, event: 'tournament_tree', data, serverTime: SERVER_TIME, extra: 'dropped' })
      expect(parsed).toStrictEqual({ ok: true, known: false, message: { type: 'event', seq: 77, event: 'tournament_tree', data, serverTime: SERVER_TIME } })
    }
    const noData = parseServerFrame({ type: 'event', seq: 78, event: 'constructor', serverTime: SERVER_TIME })
    expect(noData).toStrictEqual({ ok: true, known: false, message: { type: 'event', seq: 78, event: 'constructor', data: undefined, serverTime: SERVER_TIME } })
    // The envelope of an unknown event is still strict, so the client can trust its seq.
    expect(parseServerFrame({ type: 'event', seq: -1, event: 'tournament_tree', data: {}, serverTime: SERVER_TIME })).toStrictEqual({ ok: false, error: 'bad-event' })
    expect(parseServerFrame({ type: 'event', seq: 79, event: 'tournament_tree', data: {} })).toStrictEqual({ ok: false, error: 'bad-event' })
    // The server never sends one: the encoder refuses it.
    const unknown = { type: 'event', seq: 80, event: 'tournament_tree', data: {}, serverTime: SERVER_TIME } as unknown as MpServerMessage
    expect(() => encodeServerMessage(unknown)).toThrow('mp-protocol: invalid server message (unknown-event)')
  })

  it('accepts seq and serverTime at their bounds', () => {
    const first = parseServerFrame({ type: 'event', seq: 0, event: 'room', data: {}, serverTime: 0 })
    expect(first).toMatchObject({ ok: true, message: { seq: 0, serverTime: 0 } })
    const last = parseServerFrame({ type: 'event', seq: Number.MAX_SAFE_INTEGER, event: 'room', data: {}, serverTime: Number.MAX_SAFE_INTEGER })
    expect(last).toMatchObject({ ok: true, message: { seq: Number.MAX_SAFE_INTEGER } })
  })
})

// Compile-time side of the schema: a switch over `op` or `event` narrows the payload and misses no
// case. `tsc -b` does not read tests/, so the runtime part below keeps these functions honest too.
function argsSummary(message: MpCmdMessage): string {
  switch (message.op) {
    case 'join_seat':
    case 'leave':
    case 'start_draft':
    case 'gift_sync':
    case 'resync':
      return `${Object.keys(message.args).length}`
    case 'confirm_draft':
      return `${message.args.ops.length}:${message.args.xi.map((entry) => entry.name).join('|')}`
    case 'draft_ops':
      return `${message.args.fromIndex}+${message.args.ops.length}`
    case 'set_speed':
      return message.args.speed
    case 'ready':
      return `${message.args.round}`
    case 'chat_send':
      return message.args.body
    case 'chat_report':
      return `${message.args.reason}:${message.args.reasonDetail ?? ''}`
    case 'chat_moderate':
      return message.args.banHours !== undefined ? `${message.args.banHours}h` : message.args.permanent ? 'permanent' : 'unban'
    case 'name_reset':
      return message.args.kind
    case 'presence':
      return message.args.idle ? 'idle' : 'active'
    case 'live_draft_act':
      return message.args.squadIndexes.join(',')
    default: {
      const missing: never = message
      return missing
    }
  }
}

function serverSummary(message: MpServerMessage): string {
  switch (message.type) {
    case 'welcome':
      return message.role === 'seat' ? message.playerId : 'spectator'
    case 'ack':
      return message.ok ? 'ok' : message.error
    case 'event':
      switch (message.event) {
        case 'chat':
          return `${message.data.messages.length} messages`
        case 'live_draft':
          return `${message.data.view.phase}`
        case 'room':
        case 'player':
        case 'draft':
        case 'round':
        case 'ready':
        case 'finish':
        case 'points':
        case 'gift':
        case 'presence':
          return Object.keys(message.data).join(',')
        default: {
          const missing: never = message
          return missing
        }
      }
    default: {
      const missing: never = message
      return missing
    }
  }
}

describe('mp-core protocol: types', () => {
  it('narrows the args by op and the data by event', () => {
    const summaries = Object.fromEntries(Object.entries(CLIENT_EXAMPLES).flatMap(([name, message]) => message.type === 'cmd' ? [[name, argsSummary(message)]] : []))
    expect(summaries).toMatchObject({
      join_seat: '0',
      draft_ops: '3+3',
      confirm_draft: '3:Taffarel|João 1|João 2|João 3|João 4|João 5|João 6|João 7|João 8|João 9|João 10',
      set_speed: 'fast',
      ready: '12',
      'chat_report plain': 'spam:',
      'chat_moderate hours': '24h',
      'chat_moderate permanent': 'permanent',
      'chat_moderate unban': 'unban',
      'name_reset display_name': 'display_name',
      'name_reset club_name': 'club_name',
      presence: 'idle',
      live_draft_act: '7,2',
    })
    expect(serverSummary(SERVER_EXAMPLES['welcome seat'])).toBe(SEAT_ID)
    expect(serverSummary(SERVER_EXAMPLES['welcome spectator'])).toBe('spectator')
    expect(serverSummary(SERVER_EXAMPLES['ack error'])).toBe('host-only')
    expect(serverSummary(SERVER_EXAMPLES['event chat'])).toBe('1 messages')
    expect(serverSummary(SERVER_EXAMPLES['event live_draft'])).toBe('intro')
    expect(serverSummary(SERVER_EXAMPLES['event presence'])).toBe('playerId,online,idle')
  })
})

describe('mp protocol: the chat of a welcome', () => {
  const base = '{"type":"welcome","v":1,"role":"spectator","seq":3,"serverTime":1,"capabilities":{},"snapshot":{"room":{},"players":[]}'
  it('carries the last chat lines as objects, kept after the snapshot, and stays optional', () => {
    const lines = [{ id: 'l1', body: 'oi' }, { id: 'l2', body: 'tchau' }]
    const parsed = parseServerMessage(`${base},"chat":${JSON.stringify(lines)}}`)
    expect(parsed.ok && parsed.message.type === 'welcome' && parsed.message.chat).toEqual(lines)
    expect(parsed.ok && Object.keys(parsed.message)).toEqual(['type', 'v', 'role', 'seq', 'serverTime', 'capabilities', 'snapshot', 'chat'])
    const without = parseServerMessage(`${base}}`)
    expect(without.ok && 'chat' in without.message).toBe(false)
    const encoded = encodeServerMessage({ type: 'welcome', v: 1, role: 'spectator', seq: 3, serverTime: 1, capabilities: {}, snapshot: { room: {}, players: [] }, chat: lines })
    expect(JSON.parse(encoded).chat).toEqual(lines)
  })
  it('refuses a chat that is not a list of objects', () => {
    for (const chat of ['null', '{}', '"x"', '[1]', '[null]', '[[]]']) {
      expect(parseServerMessage(`${base},"chat":${chat}}`), chat).toEqual({ ok: false, error: 'bad-welcome' })
    }
  })
})
