// Room tickets (supabase/functions/_shared/mpCore/roomTicket.ts): mp-api signs, RoomDO verifies
// with no call out. A ticket another key signed, a changed byte, a lifetime above one access token,
// another room, an expired or future ticket all fail; the worst-case ticket fits the protocol.
import { describe, expect, it } from 'vitest'
import { MP_TICKET_MAX_LENGTH } from '../supabase/functions/_shared/mpCore/protocol.ts'
import {
  ROOM_TICKET_CLOCK_SKEW_MS,
  ROOM_TICKET_EXPIRY_GRACE_MS,
  ROOM_TICKET_MAX_LIFETIME_MS,
  newRoomTicketNonce,
  roomActorFromClaims,
  roomTicketDeadline,
  roomTicketUsable,
  roomUserKey,
  signRoomTicket,
  verifyRoomTicket,
  type RoomTicketClaims,
} from '../supabase/functions/_shared/mpCore/roomTicket.ts'
import { multiplayerRoomTokenHash } from '../supabase/functions/_shared/multiplayerRoomSession.ts'
import { T0, U, lobbyOfThree } from './mpRoomHarness'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const SECRET = 'test-secret-0123456789-abcdefghijklmnop'
const OTHER_SECRET = 'other-secret-0123456789-abcdefghijklmno'
const now = T0 + 10 * MINUTE

const claims: RoomTicketClaims = {
  userId: U.ana,
  code: 'ABC2345',
  iat: Math.floor((now - MINUTE) / 1000),
  exp: Math.floor((now + 59 * MINUTE) / 1000),
  nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
  displayName: 'Ana',
  member: true,
  admin: false,
  mod: false,
  chatBan: { until: now + HOUR },
  formationId: '4-4-2',
  authVersion: 4,
}

function tamper(ticket: string, part: 1 | 2, edit: (text: string) => string): string {
  const parts = ticket.split('.')
  parts[part] = edit(parts[part])
  return parts.join('.')
}

function payloadOf(ticket: string): Record<string, unknown> {
  const text = ticket.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text), (char) => char.charCodeAt(0))))
}

function encodePayload(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function macOf(payload: string, secret = SECRET): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`mp-room-ticket.v1.${payload}`)))
  return btoa(String.fromCharCode(...mac)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// A ticket signed with the real key over any payload: proves the claim checks, not the MAC.
async function signedPayload(value: unknown): Promise<string> {
  const payload = encodePayload(value)
  return `v1.${payload}.${await macOf(payload)}`
}

describe('room ticket MAC', () => {
  it('round-trips the claims with the secret, and with the previous one while it rotates', async () => {
    const ticket = await signRoomTicket(claims, SECRET)
    expect(ticket).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/)
    expect(await verifyRoomTicket(ticket, [SECRET])).toEqual(claims)
    expect(await verifyRoomTicket(ticket, [OTHER_SECRET, SECRET])).toEqual(claims)
    expect(await verifyRoomTicket(ticket, [OTHER_SECRET])).toBeNull()
    expect(await verifyRoomTicket(ticket, [])).toBeNull()
    expect(await verifyRoomTicket(ticket, [undefined, null])).toBeNull()
  })

  it('refuses a short secret on both sides', async () => {
    const short = SECRET.slice(0, 31)
    await expect(signRoomTicket(claims, short)).rejects.toThrow('secret too short')
    const ticket = `v1.${encodePayload(payloadOf(await signRoomTicket(claims, SECRET)))}`
    const payload = ticket.split('.')[1]
    expect(await verifyRoomTicket(`v1.${payload}.${await macOf(payload, short)}`, [short])).toBeNull()
  })

  it('refuses a changed payload, a changed MAC and malformed tickets', async () => {
    const ticket = await signRoomTicket(claims, SECRET)
    const admin = encodePayload({ ...payloadOf(ticket), a: true })
    const cases: unknown[] = [
      tamper(ticket, 1, () => admin),
      tamper(ticket, 2, (mac) => (mac[0] === 'A' ? 'B' : 'A') + mac.slice(1)),
      tamper(ticket, 2, (mac) => mac.slice(0, 42)),
      // A non-canonical last character (trailing bits) of the same MAC bytes.
      tamper(ticket, 2, (mac) => mac.slice(0, 42) + String.fromCharCode(mac.charCodeAt(42) ^ 1)),
      tamper(ticket, 1, (payload) => `${payload}=`),
      ticket.replace(/^v1/, 'v2'),
      `${ticket}.x`,
      ticket.split('.').slice(0, 2).join('.'),
      'v1..',
      `v1.${'A'.repeat(MP_TICKET_MAX_LENGTH)}.x`,
      null,
      42,
      { ticket },
    ]
    for (const entry of cases) expect(await verifyRoomTicket(entry, [SECRET])).toBeNull()
  })

  it('refuses a correctly signed payload whose claims are malformed', async () => {
    const good = payloadOf(await signRoomTicket(claims, SECRET))
    expect(await verifyRoomTicket(await signedPayload(good), [SECRET])).toEqual(claims)
    const cases: unknown[] = [
      [],
      'text',
      { ...good, u: 'not-a-uuid' },
      { ...good, u: U.ana.replace('2222', 'ABCD') },
      { ...good, c: 'abc2345' },
      { ...good, c: 'TOOLONGCODE' },
      { ...good, n: 'short' },
      { ...good, i: 1.5 },
      { ...good, i: '1' },
      { ...good, e: -1 },
      { ...good, d: 3 },
      { ...good, d: 'x'.repeat(25) },
      { ...good, m: 1 },
      { ...good, a: 'true' },
      { ...good, o: undefined },
      { ...good, b: { t: -1 } },
      { ...good, b: { t: 'never' } },
      { ...good, b: { until: now } },
      { ...good, f: '9-9-9' },
      { ...good, f: undefined },
      { ...good, v: undefined },
      { ...good, v: -1 },
      { ...good, v: 1.5 },
      { ...good, v: '4' },
      { ...good, v: null },
      { ...good, v: 2 ** 53 },
    ]
    for (const [index, entry] of cases.entries()) expect([index, await verifyRoomTicket(await signedPayload(entry), [SECRET])]).toEqual([index, null])
    // Inherited keys do not count.
    const inherited = Object.create(good) as Record<string, unknown>
    expect(await verifyRoomTicket(await signedPayload({ ...inherited }), [SECRET])).toBeNull()
    // A name of 24 characters of 4 bytes each is fine; signing refuses claims that cannot read back.
    expect(await verifyRoomTicket(await signedPayload({ ...good, d: '😀'.repeat(24) }), [SECRET])).toMatchObject({ displayName: '😀'.repeat(24) })
    await expect(signRoomTicket({ ...claims, formationId: 'x' }, SECRET)).rejects.toThrow('invalid claims')
    await expect(signRoomTicket({ ...claims, nonce: 'x' }, SECRET)).rejects.toThrow('invalid claims')
    await expect(signRoomTicket({ ...claims, authVersion: -1 }, SECRET)).rejects.toThrow('invalid claims')
    expect(payloadOf(await signRoomTicket(claims, SECRET)).v).toBe(4)
  })

  it('keeps the worst-case ticket within the protocol length', async () => {
    const worst: RoomTicketClaims = {
      ...claims,
      code: 'ABCD2345',
      iat: 9_999_999_999,
      exp: 9_999_999_999 + 3600,
      displayName: '😀'.repeat(24),
      member: true,
      admin: true,
      mod: true,
      chatBan: { until: 9_999_999_999_999 },
      formationId: '4-2-3-1',
      authVersion: Number.MAX_SAFE_INTEGER,
    }
    const ticket = await signRoomTicket(worst, SECRET)
    expect(ticket.length).toBeLessThanOrEqual(MP_TICKET_MAX_LENGTH)
    expect(ticket.length).toMatchInlineSnapshot(`458`)
  })

  it('makes a nonce of 16 random bytes', () => {
    const nonces = new Set(Array.from({ length: 64 }, () => newRoomTicketNonce()))
    expect(nonces.size).toBe(64)
    for (const nonce of nonces) expect(nonce).toMatch(/^[A-Za-z0-9_-]{22}$/)
  })
})

describe('room ticket time and room', () => {
  it('opens only the room of the ticket', () => {
    expect(roomTicketUsable(claims, 'ABC2345', now)).toBe(true)
    expect(roomTicketUsable(claims, 'OTHER23', now)).toBe(false)
  })

  it('caps exp - iat at one access token', () => {
    const iat = Math.floor(now / 1000)
    expect(roomTicketUsable({ ...claims, iat, exp: iat + ROOM_TICKET_MAX_LIFETIME_MS / 1000 }, 'ABC2345', now)).toBe(true)
    expect(roomTicketUsable({ ...claims, iat, exp: iat + ROOM_TICKET_MAX_LIFETIME_MS / 1000 + 1 }, 'ABC2345', now)).toBe(false)
    expect(roomTicketUsable({ ...claims, iat, exp: iat }, 'ABC2345', now)).toBe(false)
    expect(roomTicketUsable({ ...claims, iat, exp: iat - 1 }, 'ABC2345', now)).toBe(false)
  })

  it('works until exp plus the grace, and refuses an iat beyond the skew', () => {
    const exp = Math.floor(now / 1000)
    const expiring = { ...claims, iat: exp - 3000, exp }
    expect(roomTicketDeadline(expiring)).toBe(exp * 1000 + ROOM_TICKET_EXPIRY_GRACE_MS)
    expect(roomTicketUsable(expiring, 'ABC2345', exp * 1000 + ROOM_TICKET_EXPIRY_GRACE_MS - 1)).toBe(true)
    expect(roomTicketUsable(expiring, 'ABC2345', exp * 1000 + ROOM_TICKET_EXPIRY_GRACE_MS)).toBe(false)
    const ahead = Math.floor((now + ROOM_TICKET_CLOCK_SKEW_MS) / 1000)
    expect(roomTicketUsable({ ...claims, iat: ahead, exp: ahead + 600 }, 'ABC2345', now)).toBe(true)
    expect(roomTicketUsable({ ...claims, iat: ahead + 1, exp: ahead + 600 }, 'ABC2345', now)).toBe(false)
  })
})

describe('room ticket actor', () => {
  it('gives the reducer the iat in milliseconds, capped at the room clock, and the moderation key', async () => {
    const userKey = await roomUserKey(U.ana)
    expect(userKey).toBe(await multiplayerRoomTokenHash(`38-0:moderation:${U.ana}`))
    expect(roomActorFromClaims(claims, 'socket-1', userKey, now)).toEqual({
      socketId: 'socket-1',
      userId: U.ana,
      userKey,
      displayName: 'Ana',
      isMember: true,
      isAdmin: false,
      isModerator: false,
      chatBan: { until: now + HOUR },
      ticketIssuedAt: claims.iat * 1000,
      formationId: '4-4-2',
    })
    const ahead = Math.floor((now + 30_000) / 1000)
    expect(roomActorFromClaims({ ...claims, iat: ahead }, 's', userKey, now).ticketIssuedAt).toBe(now)
  })

  it('makes a ban from a ticket issued before an unban stale, and one issued after it count', () => {
    const room = lobbyOfThree()
    const unbanAt = T0 + 5000
    room.at(5000).input({ type: 'chat_ban', userId: U.ana, ban: null })
    expect(room.state.chatUnbans).toEqual([{ userId: U.ana, at: unbanAt }])
    const banned = { ...claims, chatBan: { until: T0 + HOUR } }
    const stale = roomActorFromClaims({ ...banned, iat: Math.floor(unbanAt / 1000) - 1 }, 'socket-ana', 'key-ana', T0 + 6000)
    room.at(6000).input({ type: 'connect', actor: stale })
    expect(room.state.chatBans.some((ban) => ban.userId === U.ana)).toBe(false)
    const fresh = roomActorFromClaims({ ...banned, iat: Math.floor(unbanAt / 1000) + 1 }, 'socket-ana', 'key-ana', T0 + 7000)
    expect(fresh.ticketIssuedAt).toBe((Math.floor(unbanAt / 1000) + 1) * 1000)
    room.at(7000).input({ type: 'connect', actor: fresh })
    expect(room.state.chatBans.some((ban) => ban.userId === U.ana)).toBe(true)
  })
})
