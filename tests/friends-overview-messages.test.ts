// The `overview` action of the friends function, run from its real entrypoint over an in-memory
// PostgREST. Opening the list reads the messages of every friend in one call, and the answer keeps
// the shape that installed apps already read. supabase/tests/friend-dm-summaries.sql compares the
// SQL of that call with the queries it replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as friendsCore from '../supabase/functions/_shared/friendsCore'
import * as membership from '../supabase/functions/_shared/membership'
import { loadEdgeFunction } from './edge-function'

type Row = Record<string, unknown>
type Tables = Record<string, Row[]>

const NOW = Date.parse('2026-01-02T12:00:00.000Z')
const env = {
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
}
const account = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ACTOR = account(500)
const MESSAGE_TABLES = ['direct_messages', 'dm_reads']

class Query implements PromiseLike<{ data: unknown; error: null; count: number }> {
  private readonly filters: ((row: Row) => boolean)[] = []
  private readonly orders: { column: string; ascending: boolean }[] = []
  private max = Infinity
  private one = false

  constructor(private readonly source: Row[]) {}

  select() { return this }
  eq(column: string, value: unknown) { this.filters.push((row) => row[column] === value); return this }
  gt(column: string, value: number) { this.filters.push((row) => Number(row[column]) > value); return this }
  in(column: string, values: unknown[]) { this.filters.push((row) => values.includes(row[column])); return this }
  or(expression: string) {
    const terms = expression.split(',').map((term) => term.split('.eq.'))
    this.filters.push((row) => terms.some(([column, value]) => row[column] === value))
    return this
  }
  order(column: string, { ascending }: { ascending: boolean }) { this.orders.push({ column, ascending }); return this }
  limit(max: number) { this.max = max; return this }
  upsert(row: Row) { return this.eq('id', row.id) }
  single() { this.one = true; return this }
  maybeSingle() { this.one = true; return this }

  then<A, B>(
    resolve?: ((value: { data: unknown; error: null; count: number }) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ) {
    const found = this.source.filter((row) => this.filters.every((filter) => filter(row))).sort((a, b) => {
      for (const { column, ascending } of this.orders) {
        if (a[column] === b[column]) continue
        return (a[column]! < b[column]! ? -1 : 1) * (ascending ? 1 : -1)
      }
      return 0
    })
    const page = found.slice(0, this.max)
    return Promise.resolve({ data: this.one ? page[0] ?? null : page, error: null, count: found.length } as const)
      .then(resolve, reject)
  }
}

let tables: Tables
let messageReads: string[]
let summaryRows: Row[]
let summaryError: { message: string } | null

function openFriends() {
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: ACTOR, is_anonymous: false } }, error: null }) },
    from: (table: string) => {
      if (MESSAGE_TABLES.includes(table)) messageReads.push(table)
      return new Query(tables[table])
    },
    rpc: async (name: string, args: Row) => {
      messageReads.push(name)
      expect([name, args]).toEqual(['friend_dm_summaries', { p_user_id: ACTOR }])
      return summaryError ? { data: null, error: summaryError } : { data: summaryRows, error: null }
    },
  }
  const handler = loadEdgeFunction('friends', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => client },
    '../_shared/friendsCore.ts': friendsCore,
    '../_shared/membership.ts': membership,
  }, env)
  return handler(new Request('https://db.example.invalid/functions/v1/friends', {
    method: 'POST',
    headers: { Authorization: 'Bearer test' },
    body: JSON.stringify({ action: 'overview' }),
  }))
}

const profileRow = async (id: string, displayName: string): Promise<Row> => ({
  id,
  user_key: await friendsCore.publicUserKey(id),
  multiplayer_slug: null,
  display_name: displayName,
  paid: false,
  paid_until: null,
  created_at: '2025-01-01T00:00:00+00:00',
})

const friendshipRow = (friend: string, status: string, requestedBy: string, minute: number): Row => {
  const [userAId, userBId] = friendsCore.orderPair(ACTOR, friend)
  const at = `2026-01-01T00:${String(minute).padStart(2, '0')}:00+00:00`
  return { user_a_id: userAId, user_b_id: userBId, status, requested_by: requestedBy, created_at: at, updated_at: at }
}

const summaryRow = (friend: string, unread: number, id: number | null, at: string | null): Row =>
  ({ friend_id: friend, unread, last_message_id: id, last_message_at: at })

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  messageReads = []
  summaryRows = []
  summaryError = null
  tables = {
    profiles: [await profileRow(ACTOR, 'Actor')],
    friendships: [], user_blocks: [], user_presence: [], direct_messages: [], dm_reads: [],
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function befriend(count: number) {
  for (let n = 1; n <= count; n += 1) {
    tables.profiles.push(await profileRow(account(n), `Friend ${n}`))
    tables.friendships.push(friendshipRow(account(n), 'accepted', ACTOR, n))
    summaryRows.push(summaryRow(account(n), n, n, '2026-01-01T10:00:00+00:00'))
  }
}

describe('friends overview: messages', () => {
  it.each([1, 50])('reads the messages of %i friend(s) in one call', async (count) => {
    await befriend(count)
    const body = await (await openFriends()).json()
    expect(body.friends).toHaveLength(count)
    expect(messageReads).toEqual(['friend_dm_summaries'])
  })

  it('reads no message for an account without friends', async () => {
    expect((await (await openFriends()).json()).friends).toEqual([])
    expect(messageReads).toEqual([])
  })

  it('keeps the shape of the answer', async () => {
    const [read, silent, incoming, outgoing, blocked] = [account(1), account(900), account(3), account(4), account(5)]
    tables.profiles.push(
      await profileRow(read, 'Read'), await profileRow(silent, 'Silent'), await profileRow(incoming, 'Incoming'),
      await profileRow(outgoing, 'Outgoing'), await profileRow(blocked, 'Blocked'),
    )
    tables.friendships.push(
      friendshipRow(read, 'accepted', ACTOR, 9), friendshipRow(silent, 'accepted', silent, 8),
      friendshipRow(incoming, 'pending', incoming, 7), friendshipRow(outgoing, 'pending', ACTOR, 6),
    )
    tables.user_blocks.push({ blocker_id: ACTOR, blocked_id: blocked, created_at: '2026-01-01T00:00:00+00:00' })
    tables.user_presence.push({ user_id: read, state: 'online', last_seen_at: '2026-01-02T11:59:50+00:00' })
    // The same conversation as rows: this case also passes with the function of before 0271.
    const [user_a_id, user_b_id] = friendsCore.orderPair(ACTOR, read)
    tables.direct_messages = [[39, 8], [40, 9], [41, 10]].map(([id, hour]) => ({
      id, user_a_id, user_b_id, sender_id: read, created_at: `2026-01-01T${String(hour).padStart(2, '0')}:00:00.123+00:00`,
    }))
    tables.dm_reads = [{ user_id: ACTOR, other_user_id: read, last_read_message_id: 39 }]
    summaryRows = [
      summaryRow(silent, 0, null, null),
      summaryRow(read, 2, 41, '2026-01-01T10:00:00.123+00:00'),
    ]

    const response = await openFriends()
    expect(response.status).toBe(200)
    const key = friendsCore.publicUserKey
    expect(await response.json()).toEqual({
      ok: true,
      me: { userKey: await key(ACTOR) },
      friends: [
        {
          userKey: await key(read), displayName: 'Read', isMember: false,
          presence: 'online', lastSeenAt: '2026-01-02T11:59:50+00:00',
          unread: 2, lastMessageId: '41', lastMessageAt: '2026-01-01T10:00:00.123+00:00',
        },
        {
          userKey: await key(silent), displayName: 'Silent', isMember: false,
          presence: 'offline', lastSeenAt: null,
          unread: 0, lastMessageId: null, lastMessageAt: null,
        },
      ],
      incoming: [{ userKey: await key(incoming), displayName: 'Incoming', isMember: false }],
      outgoing: [{ userKey: await key(outgoing), displayName: 'Outgoing', isMember: false }],
      blocked: [{ userKey: await key(blocked), displayName: 'Blocked' }],
    })
  })

  it('shows no message for a friend that the call does not return', async () => {
    await befriend(1)
    summaryRows = []
    expect((await (await openFriends()).json()).friends[0])
      .toMatchObject({ unread: 0, lastMessageId: null, lastMessageAt: null })
  })

  it('answers the error of the call instead of a list without messages', async () => {
    await befriend(1)
    summaryError = { message: 'summary-failed' }
    expect(await (await openFriends()).json()).toEqual({ ok: false, error: 'summary-failed' })
  })
})
