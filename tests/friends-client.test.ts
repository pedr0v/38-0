// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  acceptFriendRequest,
  blockUser,
  cancelFriendRequest,
  declineFriendRequest,
  fetchDmPage,
  fetchFriendsOverview,
  fetchPublicProfile,
  isValidUserKey,
  markDmRead,
  removeFriend,
  sendDm,
  sendFriendRequest,
  sendPresenceHeartbeat,
  unblockUser,
  watchDmInvalidations,
} from '../src/friends'
import {
  resetFriendsStore,
  setFriendsStoreSession,
  setFriendsStoreUserKey,
  startPresence,
  stopPresence,
  subscribeDm,
  subscribeFriends,
} from '../src/friendsStore'

const supabaseMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  rpc: vi.fn(),
  getSupabase: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: supabaseMocks.getSupabase,
}))

const myUserKey = 'a'.repeat(64)
const otherUserKey = 'b'.repeat(64)
const thirdUserKey = 'c'.repeat(64)

function baseClient() {
  return {
    functions: { invoke: supabaseMocks.invoke },
    rpc: supabaseMocks.rpc,
    realtime: { setAuth: vi.fn(async () => undefined) },
    channel: vi.fn(),
    removeChannel: vi.fn(async () => undefined),
  }
}

beforeEach(() => {
  resetFriendsStore()
  vi.useRealTimers()
  supabaseMocks.invoke.mockReset()
  supabaseMocks.rpc.mockReset()
  supabaseMocks.rpc.mockResolvedValue({ data: null, error: null })
  supabaseMocks.getSupabase.mockReset()
  supabaseMocks.getSupabase.mockResolvedValue(baseClient())
})

describe('friends store ownership', () => {
  it('shares one overview request and one channel between two subscribers', async () => {
    vi.useFakeTimers()
    const data = {
      ok: true,
      me: { userKey: myUserKey },
      friends: [],
      incoming: [],
      outgoing: [],
      blocked: [],
    }
    supabaseMocks.invoke.mockResolvedValue({ data, error: null })
    const channel = {
      on: vi.fn(() => channel),
      subscribe: vi.fn((callback: (status: string) => void) => {
        callback('SUBSCRIBED')
        return channel
      }),
    }
    const client = { ...baseClient(), channel: vi.fn(() => channel) }
    supabaseMocks.getSupabase.mockResolvedValue(client)
    const firstListener = vi.fn()
    const secondListener = vi.fn()

    setFriendsStoreSession('account-1')
    const unsubscribeFirst = subscribeFriends(firstListener)
    const unsubscribeSecond = subscribeFriends(secondListener)
    await vi.advanceTimersByTimeAsync(0)

    expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1)
    expect(client.channel).toHaveBeenCalledTimes(1)
    expect(client.channel).toHaveBeenCalledWith(`dm-user:${myUserKey}`, { config: { private: true } })
    expect(firstListener).toHaveBeenCalledOnce()
    expect(secondListener).toHaveBeenCalledOnce()

    unsubscribeFirst()
    unsubscribeSecond()
  })

  it('runs one fallback poll for three subscribers after three realtime failures', async () => {
    vi.useFakeTimers()
    const channels: Array<ReturnType<typeof failedChannel>> = []
    function failedChannel() {
      const nextChannel = {
        on: vi.fn(() => nextChannel),
        subscribe: vi.fn((callback: (status: string) => void) => {
          callback('CHANNEL_ERROR')
          return nextChannel
        }),
      }
      channels.push(nextChannel)
      return nextChannel
    }
    const client = { ...baseClient(), channel: vi.fn(failedChannel) }
    supabaseMocks.getSupabase.mockResolvedValue(client)
    const listeners = [vi.fn(), vi.fn(), vi.fn()]

    setFriendsStoreSession('account-1')
    setFriendsStoreUserKey(myUserKey)
    const unsubscribers = listeners.map((listener, index) => subscribeDm(`thread-${index}`, listener))
    await vi.advanceTimersByTimeAsync(7_000)

    expect(client.channel).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(53_000)
    for (const listener of listeners) expect(listener).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    for (const listener of listeners) expect(listener).toHaveBeenCalledTimes(2)
    expect(client.channel).toHaveBeenCalledTimes(3)

    for (const unsubscribe of unsubscribers) unsubscribe()
  })

  it('removes the channel only after the last subscriber leaves', async () => {
    vi.useFakeTimers()
    const channel = {
      on: vi.fn(() => channel),
      subscribe: vi.fn((callback: (status: string) => void) => {
        callback('SUBSCRIBED')
        return channel
      }),
    }
    const client = { ...baseClient(), channel: vi.fn(() => channel) }
    supabaseMocks.getSupabase.mockResolvedValue(client)

    setFriendsStoreSession('account-1')
    setFriendsStoreUserKey(myUserKey)
    const unsubscribeFirst = subscribeDm('thread-1', vi.fn())
    const unsubscribeSecond = subscribeDm('thread-2', vi.fn())
    await vi.advanceTimersByTimeAsync(0)

    unsubscribeFirst()
    expect(client.removeChannel).not.toHaveBeenCalled()
    unsubscribeSecond()
    expect(client.removeChannel).toHaveBeenCalledOnce()
    expect(client.removeChannel).toHaveBeenCalledWith(channel)
  })

  it('starts one presence interval when called twice', async () => {
    vi.useFakeTimers()
    startPresence()
    startPresence()
    await vi.advanceTimersByTimeAsync(0)

    expect(supabaseMocks.rpc).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(supabaseMocks.rpc).toHaveBeenCalledTimes(2)

    stopPresence()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(supabaseMocks.rpc).toHaveBeenCalledTimes(2)
  })
})

describe('friends API client', () => {
  it('validates and returns the friends overview', async () => {
    const data = {
      ok: true,
      me: { userKey: myUserKey },
      friends: [{
        userKey: otherUserKey,
        displayName: 'Rivaldo',
        isMember: true,
        unread: 2,
        lastMessageId: 'message-2',
        lastMessageAt: '2026-08-10T12:00:00.000Z',
        presence: 'online',
        lastSeenAt: '2026-08-10T12:01:00.000Z',
      }],
      incoming: [{ userKey: thirdUserKey, displayName: null, isMember: false }],
      outgoing: [],
      blocked: [{ userKey: 'd'.repeat(64), displayName: null }],
    }
    supabaseMocks.invoke.mockResolvedValue({ data, error: null })

    await expect(fetchFriendsOverview()).resolves.toEqual(data)
    expect(supabaseMocks.invoke).toHaveBeenCalledWith('friends', { body: { action: 'overview' } })
  })

  it('parses all presence states and degrades invalid or missing fields without rejecting the overview', async () => {
    const friend = {
      displayName: null,
      isMember: false,
      unread: 0,
      lastMessageId: null,
      lastMessageAt: null,
    }
    supabaseMocks.invoke.mockResolvedValue({
      data: {
        ok: true,
        me: { userKey: myUserKey },
        friends: [
          { ...friend, userKey: otherUserKey, presence: 'online', lastSeenAt: '2026-08-10T12:00:00.000Z' },
          { ...friend, userKey: thirdUserKey, presence: 'afk', lastSeenAt: null },
          { ...friend, userKey: 'd'.repeat(64), presence: 'offline', lastSeenAt: null },
          { ...friend, userKey: 'e'.repeat(64), presence: 'away', lastSeenAt: null },
          { ...friend, userKey: 'f'.repeat(64) },
        ],
        incoming: [],
        outgoing: [],
        blocked: [],
      },
      error: null,
    })

    await expect(fetchFriendsOverview()).resolves.toMatchObject({
      ok: true,
      friends: [
        { presence: 'online', lastSeenAt: '2026-08-10T12:00:00.000Z' },
        { presence: 'afk', lastSeenAt: null },
        { presence: 'offline', lastSeenAt: null },
        { presence: 'offline', lastSeenAt: null },
        { presence: 'offline', lastSeenAt: null },
      ],
    })
  })

  it.each([
    ['present', { slug: 'rivaldo' }, 'rivaldo'],
    ['null', { slug: null }, null],
    ['missing', {}, null],
  ] as const)('validates a public profile when slug is %s', async (_case, slugInput, expectedSlug) => {
    const profile = {
      userKey: otherUserKey,
      ...slugInput,
      displayName: null,
      isMember: false,
      createdAt: '2026-08-01T10:00:00.000Z',
      relation: 'incoming',
    }
    supabaseMocks.invoke.mockResolvedValue({ data: { ok: true, profile }, error: null })

    await expect(fetchPublicProfile(otherUserKey)).resolves.toEqual({
      ok: true,
      profile: { ...profile, slug: expectedSlug },
    })
    expect(supabaseMocks.invoke).toHaveBeenCalledWith('friends', {
      body: { action: 'profile', userKey: otherUserKey },
    })
  })

  it('rejects malformed overview and profile responses', async () => {
    supabaseMocks.invoke
      .mockResolvedValueOnce({
        data: {
          ok: true,
          me: { userKey: 'not-a-user-key' },
          friends: [],
          incoming: [],
          outgoing: [],
          blocked: [],
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          ok: true,
          profile: {
            userKey: otherUserKey,
            displayName: 'Player',
            isMember: true,
            createdAt: '2026-08-01T10:00:00.000Z',
            relation: 'best-friends',
          },
        },
        error: null,
      })

    await expect(fetchFriendsOverview()).resolves.toEqual({ ok: false, error: 'malformed-response' })
    await expect(fetchPublicProfile(otherUserKey)).resolves.toEqual({ ok: false, error: 'malformed-response' })
  })

  it('passes server error slugs through without throwing', async () => {
    supabaseMocks.invoke.mockResolvedValue({ data: { ok: false, error: 'already-requested' }, error: null })

    await expect(sendFriendRequest(otherUserKey)).resolves.toEqual({ ok: false, error: 'already-requested' })
  })

  it('recovers error slugs from non-2xx function responses', async () => {
    const context = new Response(JSON.stringify({ ok: false, error: 'rate-limited' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json' },
    })
    supabaseMocks.invoke.mockResolvedValue({ data: null, error: { context } })

    await expect(sendFriendRequest(otherUserKey)).resolves.toEqual({ ok: false, error: 'rate-limited' })
  })

  it('maps network exceptions to the network error slug', async () => {
    supabaseMocks.invoke.mockRejectedValue(new Error('offline'))

    await expect(fetchFriendsOverview()).resolves.toEqual({ ok: false, error: 'network' })
  })

  it.each([
    ['request', sendFriendRequest],
    ['accept', acceptFriendRequest],
    ['decline', declineFriendRequest],
    ['cancel', cancelFriendRequest],
    ['remove', removeFriend],
    ['block', blockUser],
    ['unblock', unblockUser],
  ] as const)('sends the %s friend mutation', async (action, mutate) => {
    supabaseMocks.invoke.mockResolvedValue({ data: { ok: true }, error: null })

    await expect(mutate(otherUserKey)).resolves.toEqual({ ok: true })
    expect(supabaseMocks.invoke).toHaveBeenCalledWith('friends', { body: { action, userKey: otherUserKey } })
  })

  it.each(['online', 'afk'] as const)('sends the %s presence heartbeat', async (state) => {
    await expect(sendPresenceHeartbeat(state)).resolves.toEqual({ ok: true })
    expect(supabaseMocks.rpc).toHaveBeenCalledWith('friend_presence_heartbeat', { p_state: state })
    expect(supabaseMocks.invoke).not.toHaveBeenCalled()
  })

  it('maps presence RPC failures through the shared non-throwing wrapper', async () => {
    supabaseMocks.rpc
      .mockResolvedValueOnce({ data: null, error: { message: 'unavailable' } })
      .mockRejectedValueOnce(new Error('offline'))

    await expect(sendPresenceHeartbeat('online')).resolves.toEqual({ ok: false, error: 'network' })
    await expect(sendPresenceHeartbeat('afk')).resolves.toEqual({ ok: false, error: 'network' })
  })

  it('fetches DM pages and marks messages read with the contracted bodies', async () => {
    const message = {
      id: 'message-1',
      senderKey: otherUserKey,
      body: 'hello',
      createdAt: '2026-08-10T12:00:00.000Z',
    }
    supabaseMocks.invoke
      .mockResolvedValueOnce({ data: { ok: true, messages: [message], nextCursor: 'cursor-1' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true }, error: null })

    await expect(fetchDmPage(otherUserKey, 'cursor-2')).resolves.toEqual({
      ok: true,
      messages: [message],
      nextCursor: 'cursor-1',
    })
    expect(supabaseMocks.invoke).toHaveBeenNthCalledWith(1, 'friends', {
      body: { action: 'list_dm', userKey: otherUserKey, cursor: 'cursor-2' },
    })

    await expect(markDmRead(otherUserKey, 'message-1')).resolves.toEqual({ ok: true })
    expect(supabaseMocks.invoke).toHaveBeenNthCalledWith(2, 'friends', {
      body: { action: 'mark_read', userKey: otherUserKey, lastReadMessageId: 'message-1' },
    })
  })

  it('generates a distinct clientMessageId for every sent DM', async () => {
    supabaseMocks.invoke.mockImplementation(async (_name, options) => ({
      data: {
        ok: true,
        message: {
          id: options.body.clientMessageId,
          senderKey: myUserKey,
          body: options.body.body,
          createdAt: '2026-08-10T12:00:00.000Z',
        },
      },
      error: null,
    }))

    await expect(sendDm(otherUserKey, 'first')).resolves.toMatchObject({ ok: true })
    await expect(sendDm(otherUserKey, 'second')).resolves.toMatchObject({ ok: true })

    const firstBody = supabaseMocks.invoke.mock.calls[0][1].body
    const secondBody = supabaseMocks.invoke.mock.calls[1][1].body
    expect(firstBody).toMatchObject({ action: 'send_dm', userKey: otherUserKey, body: 'first' })
    expect(secondBody).toMatchObject({ action: 'send_dm', userKey: otherUserKey, body: 'second' })
    expect(firstBody.clientMessageId).toEqual(expect.any(String))
    expect(secondBody.clientMessageId).toEqual(expect.any(String))
    expect(firstBody.clientMessageId).not.toBe(secondBody.clientMessageId)
  })
})

describe('DM realtime invalidations', () => {
  it('debounces rapid broadcast pings and disposes the private channel and timers', async () => {
    vi.useFakeTimers()
    let broadcast: (() => void) | undefined
    let updateStatus: ((status: string) => void) | undefined
    const channel = {
      on: vi.fn((_type, _filter, callback) => {
        broadcast = callback
        return channel
      }),
      subscribe: vi.fn((callback) => {
        updateStatus = callback
        return channel
      }),
    }
    const client = { ...baseClient(), channel: vi.fn(() => channel) }
    supabaseMocks.getSupabase.mockResolvedValue(client)
    const onInvalidate = vi.fn()

    const dispose = watchDmInvalidations(myUserKey, onInvalidate)
    await vi.advanceTimersByTimeAsync(0)
    expect(client.realtime.setAuth).toHaveBeenCalledOnce()
    expect(client.channel).toHaveBeenCalledWith(`dm-user:${myUserKey}`, { config: { private: true } })
    expect(channel.on).toHaveBeenCalledWith('broadcast', { event: 'dm_changed' }, expect.any(Function))
    updateStatus?.('SUBSCRIBED')

    broadcast?.()
    broadcast?.()
    broadcast?.()
    await vi.advanceTimersByTimeAsync(249)
    expect(onInvalidate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(onInvalidate).toHaveBeenCalledOnce()

    broadcast?.()
    dispose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onInvalidate).toHaveBeenCalledOnce()
    expect(client.removeChannel).toHaveBeenCalledWith(channel)
  })

  it('falls back to polling and stops realtime retries after repeated subscription failures', async () => {
    vi.useFakeTimers()
    const channels: Array<ReturnType<typeof failedChannel>> = []
    function failedChannel() {
      const channel = {
        on: vi.fn(() => channel),
        subscribe: vi.fn((callback: (status: string) => void) => {
          callback('CHANNEL_ERROR')
          return channel
        }),
      }
      channels.push(channel)
      return channel
    }
    const client = { ...baseClient(), channel: vi.fn(failedChannel) }
    supabaseMocks.getSupabase.mockResolvedValue(client)
    const onInvalidate = vi.fn()

    const dispose = watchDmInvalidations(myUserKey, onInvalidate)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(client.realtime.setAuth).toHaveBeenCalledTimes(3)
    expect(client.channel).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(53_000)
    expect(onInvalidate).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onInvalidate).toHaveBeenCalledTimes(2)
    expect(client.channel).toHaveBeenCalledTimes(3)

    dispose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onInvalidate).toHaveBeenCalledTimes(2)
    expect(client.removeChannel).toHaveBeenCalledTimes(3)
  })
})

describe('isValidUserKey', () => {
  it('accepts only lowercase 64-hex pseudonyms', () => {
    expect(isValidUserKey('0'.repeat(64))).toBe(true)
    expect(isValidUserKey('0123456789abcdef'.repeat(4))).toBe(true)
    expect(isValidUserKey('A'.repeat(64))).toBe(false)
    expect(isValidUserKey('g'.repeat(64))).toBe(false)
    expect(isValidUserKey('a'.repeat(63))).toBe(false)
    expect(isValidUserKey(null)).toBe(false)
  })
})
