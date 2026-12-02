// @vitest-environment node

import { describe, expect, it } from 'vitest'
import {
  cleanDmBody,
  cleanDmCursor,
  cleanPresenceState,
  cleanUserKey,
  decodeDmCursor,
  DM_MAX_LENGTH,
  DM_RATE_LIMIT_MAX,
  DM_RATE_LIMIT_WINDOW_MS,
  dmCursorForMessage,
  encodeDmCursor,
  FRIEND_REQUEST_DAILY_MAX,
  orderPair,
  PRESENCE_AFK_MAX_MS,
  PRESENCE_HEARTBEAT_MS,
  PRESENCE_ONLINE_MAX_MS,
  PRESENCE_SOFT_AFK_MS,
  presenceFor,
  relationBetween,
} from '../supabase/functions/_shared/friendsCore'

describe('friends core', () => {
  it('orders canonical pairs and rejects self-pairs', () => {
    expect(orderPair('bbbb', 'aaaa')).toEqual(['aaaa', 'bbbb'])
    expect(orderPair('aaaa', 'bbbb')).toEqual(['aaaa', 'bbbb'])
    expect(() => orderPair('same', 'same')).toThrow('invalid')
  })

  it('accepts only lowercase 64-character hexadecimal user keys', () => {
    expect(cleanUserKey('0'.repeat(64))).toBe('0'.repeat(64))
    expect(cleanUserKey('abcdef0123456789'.repeat(4))).toBe('abcdef0123456789'.repeat(4))
    expect(cleanUserKey('A'.repeat(64))).toBeNull()
    expect(cleanUserKey('g'.repeat(64))).toBeNull()
    expect(cleanUserKey('0'.repeat(63))).toBeNull()
    expect(cleanUserKey(` ${'0'.repeat(64)}`)).toBeNull()
    expect(cleanUserKey(null)).toBeNull()
  })

  it('accepts only supported presence states', () => {
    expect(cleanPresenceState('online')).toBe('online')
    expect(cleanPresenceState('afk')).toBe('afk')
    expect(cleanPresenceState('offline')).toBeNull()
    expect(cleanPresenceState(' online ')).toBeNull()
    expect(cleanPresenceState('ONLINE')).toBeNull()
    expect(cleanPresenceState(null)).toBeNull()
  })

  it('derives online presence and soft AFK at every boundary', () => {
    const now = Date.parse('2026-08-10T12:00:00.000Z')
    const seenAt = (ageMs: number) => new Date(now - ageMs).toISOString()

    expect(presenceFor('online', seenAt(0), now)).toBe('online')
    expect(presenceFor('online', seenAt(PRESENCE_ONLINE_MAX_MS), now)).toBe('online')
    expect(presenceFor('online', seenAt(PRESENCE_ONLINE_MAX_MS + 1), now)).toBe('afk')
    expect(presenceFor('online', seenAt(PRESENCE_SOFT_AFK_MS), now)).toBe('afk')
    expect(presenceFor('online', seenAt(PRESENCE_SOFT_AFK_MS + 1), now)).toBe('offline')
  })

  it('derives explicit AFK presence at its boundary', () => {
    const now = Date.parse('2026-08-10T12:00:00.000Z')
    const seenAt = (ageMs: number) => new Date(now - ageMs).toISOString()

    expect(presenceFor('afk', seenAt(0), now)).toBe('afk')
    expect(presenceFor('afk', seenAt(PRESENCE_AFK_MAX_MS), now)).toBe('afk')
    expect(presenceFor('afk', seenAt(PRESENCE_AFK_MAX_MS + 1), now)).toBe('offline')
  })

  it('treats missing or malformed presence data as offline', () => {
    const now = Date.parse('2026-08-10T12:00:00.000Z')
    const seenAt = new Date(now).toISOString()

    expect(presenceFor('offline', seenAt, now)).toBe('offline')
    expect(presenceFor(null, seenAt, now)).toBe('offline')
    expect(presenceFor('online', null, now)).toBe('offline')
    expect(presenceFor('online', 'not-a-date', now)).toBe('offline')
    expect(presenceFor('online', now, now)).toBe('offline')
    expect(presenceFor('online', seenAt, Number.NaN)).toBe('offline')
  })

  it('normalizes DM text, strips control runs, caps it, and rejects empty text', () => {
    expect(cleanDmBody('  hello\n\tworld  ')).toBe('hello world')
    expect(cleanDmBody('hello\u0000\u0007world')).toBe('hello world')
    expect(cleanDmBody(` ${'x'.repeat(600)} `)).toBe('x'.repeat(500))
    expect(cleanDmBody('\n\u0000\t')).toBeNull()
    expect(cleanDmBody(42)).toBeNull()
  })

  it('derives every relation without revealing an incoming block', () => {
    const me = 'user-a'
    const other = 'user-b'
    const pendingByMe = { status: 'pending', requestedBy: me }
    const pendingByOther = { status: 'pending', requestedBy: other }
    const accepted = { status: 'accepted', requestedBy: me }

    expect(relationBetween(me, me, null, [])).toBe('self')
    expect(relationBetween(me, other, null, [])).toBe('none')
    expect(relationBetween(me, other, pendingByMe, [])).toBe('outgoing')
    expect(relationBetween(me, other, pendingByOther, [])).toBe('incoming')
    expect(relationBetween(me, other, accepted, [])).toBe('friends')
    expect(relationBetween(me, other, accepted, [
      { blockerId: me, blockedId: other },
    ])).toBe('blocked')
    expect(relationBetween(me, other, accepted, [
      { blockerId: other, blockedId: me },
    ])).toBe('none')
    expect(relationBetween(me, other, accepted, [
      { blockerId: other, blockedId: me },
      { blockerId: me, blockedId: other },
    ])).toBe('blocked')
  })

  it('normalizes and round-trips opaque DM cursors', () => {
    const cursor = dmCursorForMessage({ id: 42, createdAt: '2026-08-10T12:34:56Z' })
    expect(cursor).toEqual({ id: 42, createdAt: '2026-08-10T12:34:56.000Z' })
    expect(cleanDmCursor(cursor)).toEqual(cursor)
    expect(encodeDmCursor({ id: 42, createdAt: '2026-08-10T12:34:56Z' }))
      .toBe('42:2026-08-10T12:34:56.000Z')
    expect(decodeDmCursor(encodeDmCursor(cursor))).toEqual(cursor)
  })

  it('rejects malformed or tampered opaque DM cursors', () => {
    const createdAt = '2026-01-01T00:00:00.000Z'
    expect(decodeDmCursor('42')).toBeNull()
    expect(decodeDmCursor(`not-a-number:${createdAt}`)).toBeNull()
    expect(decodeDmCursor(`0:${createdAt}`)).toBeNull()
    expect(decodeDmCursor(`-1:${createdAt}`)).toBeNull()
    expect(decodeDmCursor(`${Number.MAX_SAFE_INTEGER + 1}:${createdAt}`)).toBeNull()
    expect(decodeDmCursor('42:not-a-date')).toBeNull()
    expect(decodeDmCursor(`42 OR 1=1:${createdAt}`)).toBeNull()
  })

  it('keeps object cursor validation coherent', () => {
    const cursor = { id: 42, createdAt: '2026-08-10T12:34:56.000Z' }
    expect(cleanDmCursor({ ...cursor, id: 0 })).toBeNull()
    expect(cleanDmCursor({ ...cursor, id: '42 OR 1=1' })).toBeNull()
    expect(cleanDmCursor({ ...cursor, createdAt: 'not-a-date' })).toBeNull()
    expect(cleanDmCursor({ id: Number.MAX_SAFE_INTEGER + 1, createdAt: cursor.createdAt })).toBeNull()
  })

  it('exports the friends and DM limits', () => {
    expect(DM_MAX_LENGTH).toBe(500)
    expect(DM_RATE_LIMIT_MAX).toBe(20)
    expect(DM_RATE_LIMIT_WINDOW_MS).toBe(60_000)
    expect(FRIEND_REQUEST_DAILY_MAX).toBe(30)
    expect(PRESENCE_HEARTBEAT_MS).toBe(60_000)
    expect(PRESENCE_ONLINE_MAX_MS).toBe(150_000)
    expect(PRESENCE_SOFT_AFK_MS).toBe(10 * 60_000)
    expect(PRESENCE_AFK_MAX_MS).toBe(30 * 60_000)
  })
})
