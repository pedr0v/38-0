import {
  createClient,
  type SupabaseClient,
} from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  cleanClientMessageId,
  cleanDmBody,
  cleanDmMessageId,
  cleanPresenceState,
  cleanUserKey,
  decodeDmCursor,
  DM_PAGE_SIZE,
  DM_RATE_LIMIT_MAX,
  DM_RATE_LIMIT_WINDOW_MS,
  dmCursorForMessage,
  encodeDmCursor,
  FRIEND_REQUEST_DAILY_MAX,
  FRIEND_REQUEST_WINDOW_MS,
  orderPair,
  presenceFor,
  publicUserKey,
  relationBetween,
  type BlockRelationRow,
  type FriendPresence,
  type FriendshipRelationRow,
} from '../_shared/friendsCore.ts'
import { membershipOf } from '../_shared/membership.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Max-Age': '600',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

type Row = Record<string, unknown>
type FriendsDatabase = {
  public: {
    Tables: {
      profiles: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      friendships: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      user_blocks: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      direct_messages: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      dm_reads: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      user_presence: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
    }
    Views: Record<string, never>
    Functions: Record<string, never>
    Enums: Record<string, never>
    CompositeTypes: Record<string, never>
  }
}
type AdminClient = SupabaseClient<FriendsDatabase>

interface FriendProfile {
  id: string
  userKey: string
  slug?: string | null
  displayName: string | null
  isMember: boolean
  createdAt: string
}

type Actor = FriendProfile

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function record(value: unknown): Row {
  return value && typeof value === 'object' ? value as Row : {}
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(record) : []
}

function presenceSnapshot(
  value: unknown,
  nowMs: number,
): { presence: FriendPresence; lastSeenAt: string | null } {
  const presence = record(value)
  const lastSeenAt = text(presence.last_seen_at)
  return {
    presence: presenceFor(presence.state, lastSeenAt, nowMs),
    lastSeenAt,
  }
}

function uniqueViolation(error: unknown): boolean {
  const value = record(error)
  return value.code === '23505' || String(value.message ?? '').includes('duplicate key')
}

function profileFromRow(value: unknown, now = Date.now()): FriendProfile {
  const profile = record(value)
  const id = text(profile.id)
  const userKey = cleanUserKey(profile.user_key)
  const createdAt = text(profile.created_at)
  if (!id || !userKey || !createdAt) throw new Error('not-found')
  return {
    id,
    userKey,
    slug: text(profile.multiplayer_slug),
    displayName: text(profile.display_name),
    isMember: membershipOf(profile, now).active,
    createdAt,
  }
}

async function ensureActorProfile(admin: AdminClient, userId: string): Promise<Actor> {
  const userKey = await publicUserKey(userId)
  const { data, error } = await admin
    .from('profiles')
    .upsert({ id: userId, user_key: userKey }, { onConflict: 'id' })
    .select('id,user_key,multiplayer_slug,display_name,paid,paid_until,created_at')
    .single()
  if (error || !data) throw new Error(error?.message ?? 'profile-not-found')
  return profileFromRow(data)
}

async function targetProfile(
  admin: AdminClient,
  actor: Actor,
  value: unknown,
  allowSelf = false,
): Promise<FriendProfile> {
  const userKey = cleanUserKey(value)
  if (!userKey) throw new Error('invalid')
  if (userKey === actor.userKey) {
    if (!allowSelf) throw new Error('invalid')
    return actor
  }
  const { data, error } = await admin
    .from('profiles')
    .select('id,user_key,multiplayer_slug,display_name,paid,paid_until,created_at')
    .eq('user_key', userKey)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('not-found')
  const target = profileFromRow(data)
  if (target.id === actor.id && !allowSelf) throw new Error('invalid')
  return target
}

function relationFriendship(value: unknown): FriendshipRelationRow | null {
  const friendship = record(value)
  const status = text(friendship.status)
  const requestedBy = text(friendship.requested_by)
  return status && requestedBy ? { status, requestedBy } : null
}

function relationBlocks(value: unknown): BlockRelationRow[] {
  return rows(value).flatMap((block) => {
    const blockerId = text(block.blocker_id)
    const blockedId = text(block.blocked_id)
    return blockerId && blockedId ? [{ blockerId, blockedId }] : []
  })
}

async function friendshipFor(admin: AdminClient, firstId: string, secondId: string): Promise<Row | null> {
  const [userAId, userBId] = orderPair(firstId, secondId)
  const { data, error } = await admin
    .from('friendships')
    .select('user_a_id,user_b_id,status,requested_by,created_at,updated_at')
    .eq('user_a_id', userAId)
    .eq('user_b_id', userBId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? record(data) : null
}

async function blocksBetween(admin: AdminClient, firstId: string, secondId: string): Promise<Row[]> {
  const { data, error } = await admin
    .from('user_blocks')
    .select('blocker_id,blocked_id')
    .in('blocker_id', [firstId, secondId])
    .in('blocked_id', [firstId, secondId])
  if (error) throw new Error(error.message)
  return rows(data)
}

async function pairState(admin: AdminClient, firstId: string, secondId: string) {
  const [friendship, blocks] = await Promise.all([
    friendshipFor(admin, firstId, secondId),
    blocksBetween(admin, firstId, secondId),
  ])
  return { friendship, blocks }
}

function otherFriendId(friendship: Row, actorId: string): string | null {
  const userAId = text(friendship.user_a_id)
  const userBId = text(friendship.user_b_id)
  if (userAId === actorId) return userBId
  if (userBId === actorId) return userAId
  return null
}

async function profilesById(
  admin: AdminClient,
  ids: readonly string[],
  now: number,
): Promise<Map<string, FriendProfile>> {
  const uniqueIds = [...new Set(ids)]
  if (uniqueIds.length === 0) return new Map()
  const { data, error } = await admin
    .from('profiles')
    .select('id,user_key,display_name,paid,paid_until,created_at')
    .in('id', uniqueIds)
  if (error) throw new Error(error.message)
  const profiles = new Map<string, FriendProfile>()
  for (const value of rows(data)) {
    try {
      const profile = profileFromRow(value, now)
      profiles.set(profile.id, profile)
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'not-found') throw error
    }
  }
  return profiles
}

async function friendDmSummary(
  admin: AdminClient,
  actorId: string,
  friendId: string,
  lastReadMessageId: unknown,
) {
  const [userAId, userBId] = orderPair(actorId, friendId)
  const lastRead = cleanDmMessageId(lastReadMessageId) ?? 0
  const [lastResult, unreadResult] = await Promise.all([
    admin
      .from('direct_messages')
      .select('id,created_at')
      .eq('user_a_id', userAId)
      .eq('user_b_id', userBId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from('direct_messages')
      .select('id', { count: 'exact', head: true })
      .eq('user_a_id', userAId)
      .eq('user_b_id', userBId)
      .eq('sender_id', friendId)
      .gt('id', lastRead),
  ])
  if (lastResult.error) throw new Error(lastResult.error.message)
  if (unreadResult.error) throw new Error(unreadResult.error.message)

  const lastMessage = record(lastResult.data)
  const lastMessageId = cleanDmMessageId(lastMessage.id)
  return {
    unread: unreadResult.count ?? 0,
    lastMessageId: lastMessageId === null ? null : String(lastMessageId),
    lastMessageAt: text(lastMessage.created_at),
  }
}

async function overview(admin: AdminClient, actor: Actor) {
  const now = Date.now()
  const [friendshipsResult, blocksResult] = await Promise.all([
    admin
      .from('friendships')
      .select('user_a_id,user_b_id,status,requested_by,created_at,updated_at')
      .or(`user_a_id.eq.${actor.id},user_b_id.eq.${actor.id}`)
      .order('updated_at', { ascending: false }),
    admin
      .from('user_blocks')
      .select('blocker_id,blocked_id,created_at')
      .eq('blocker_id', actor.id)
      .order('created_at', { ascending: false }),
  ])
  if (friendshipsResult.error) throw new Error(friendshipsResult.error.message)
  if (blocksResult.error) throw new Error(blocksResult.error.message)

  const friendships = rows(friendshipsResult.data)
  const blocks = rows(blocksResult.data)
  const friendshipIds = friendships.flatMap((friendship) => {
    const id = otherFriendId(friendship, actor.id)
    return id ? [id] : []
  })
  const blockedIds = blocks.flatMap((block) => {
    const id = text(block.blocked_id)
    return id ? [id] : []
  })
  const profiles = await profilesById(admin, [...friendshipIds, ...blockedIds], now)

  const acceptedRows = friendships.filter((friendship) => friendship.status === 'accepted')
  const acceptedIds = acceptedRows.flatMap((friendship) => {
    const id = otherFriendId(friendship, actor.id)
    return id && profiles.has(id) ? [id] : []
  })
  let readsByFriend = new Map<string, unknown>()
  let presenceByFriend = new Map<string, Row>()
  if (acceptedIds.length > 0) {
    const [readsResult, presenceResult] = await Promise.all([
      admin
        .from('dm_reads')
        .select('other_user_id,last_read_message_id')
        .eq('user_id', actor.id)
        .in('other_user_id', acceptedIds),
      admin
        .from('user_presence')
        .select('user_id,state,last_seen_at')
        .in('user_id', acceptedIds),
    ])
    if (readsResult.error) throw new Error(readsResult.error.message)
    if (presenceResult.error) throw new Error(presenceResult.error.message)
    readsByFriend = new Map(rows(readsResult.data).flatMap((read) => {
      const friendId = text(read.other_user_id)
      return friendId ? [[friendId, read.last_read_message_id] as [string, unknown]] : []
    }))
    presenceByFriend = new Map(rows(presenceResult.data).flatMap((presence) => {
      const friendId = text(presence.user_id)
      return friendId ? [[friendId, presence] as [string, Row]] : []
    }))
  }

  const friends = await Promise.all(acceptedIds.map(async (friendId) => {
    const profile = profiles.get(friendId)!
    const summary = await friendDmSummary(admin, actor.id, friendId, readsByFriend.get(friendId))
    const presence = presenceSnapshot(presenceByFriend.get(friendId), now)
    return {
      userKey: profile.userKey,
      displayName: profile.displayName,
      isMember: profile.isMember,
      presence: presence.presence,
      lastSeenAt: presence.lastSeenAt,
      ...summary,
    }
  }))

  const pending = (requestedByActor: boolean) => friendships.flatMap((friendship) => {
    if (friendship.status !== 'pending' || (friendship.requested_by === actor.id) !== requestedByActor) return []
    const friendId = otherFriendId(friendship, actor.id)
    const profile = friendId ? profiles.get(friendId) : null
    return profile ? [{
      userKey: profile.userKey,
      displayName: profile.displayName,
      isMember: profile.isMember,
    }] : []
  })

  return {
    me: { userKey: actor.userKey },
    friends,
    incoming: pending(false),
    outgoing: pending(true),
    blocked: blockedIds.flatMap((id) => {
      const profile = profiles.get(id)
      return profile ? [{ userKey: profile.userKey, displayName: profile.displayName }] : []
    }),
  }
}

async function profile(admin: AdminClient, actor: Actor, body: Row) {
  const target = await targetProfile(admin, actor, body.userKey, true)
  let relation = 'self' as ReturnType<typeof relationBetween>
  if (target.id !== actor.id) {
    const state = await pairState(admin, actor.id, target.id)
    relation = relationBetween(
      actor.id,
      target.id,
      relationFriendship(state.friendship),
      relationBlocks(state.blocks),
    )
  }
  let friendPresence: FriendPresence | null = null
  if (relation === 'friends') {
    const { data, error } = await admin
      .from('user_presence')
      .select('state,last_seen_at')
      .eq('user_id', target.id)
      .maybeSingle()
    if (error) throw new Error(error.message)
    friendPresence = presenceSnapshot(data, Date.now()).presence
  }
  return {
    profile: {
      userKey: target.userKey,
      slug: target.slug ?? null,
      displayName: target.displayName,
      isMember: target.isMember,
      createdAt: target.createdAt,
      relation,
      ...(friendPresence === null ? {} : { presence: friendPresence }),
    },
  }
}

async function heartbeat(admin: AdminClient, actor: Actor, body: Row) {
  const state = cleanPresenceState(body.state)
  if (!state) throw new Error('invalid')
  const { error } = await admin
    .from('user_presence')
    .upsert(
      { user_id: actor.id, state, last_seen_at: new Date().toISOString() },
      { onConflict: 'user_id' },
    )
  if (error) throw new Error(error.message)
  return {}
}

async function acceptReverseRequest(
  admin: AdminClient,
  actorId: string,
  targetId: string,
): Promise<boolean> {
  const [userAId, userBId] = orderPair(actorId, targetId)
  const { data, error } = await admin
    .from('friendships')
    .update({ status: 'accepted', updated_at: new Date().toISOString() })
    .eq('user_a_id', userAId)
    .eq('user_b_id', userBId)
    .eq('status', 'pending')
    .eq('requested_by', targetId)
    .select('user_a_id')
    .maybeSingle()
  if (error) throw new Error(error.message)
  return !!data
}

async function request(admin: AdminClient, actor: Actor, body: Row) {
  const target = await targetProfile(admin, actor, body.userKey)
  const state = await pairState(admin, actor.id, target.id)
  if (state.blocks.length > 0) throw new Error('blocked')

  const existing = relationFriendship(state.friendship)
  if (existing?.status === 'accepted') throw new Error('already-friends')
  if (existing?.status === 'pending' && existing.requestedBy === actor.id) {
    throw new Error('already-requested')
  }
  if (existing?.status === 'pending' && existing.requestedBy === target.id) {
    if (await acceptReverseRequest(admin, actor.id, target.id)) return {}
    const raced = relationFriendship(await friendshipFor(admin, actor.id, target.id))
    if (raced?.status === 'accepted') throw new Error('already-friends')
    if (raced?.requestedBy === actor.id) throw new Error('already-requested')
    throw new Error('invalid')
  }

  const nowMs = Date.now()
  const { count, error: countError } = await admin
    .from('friendships')
    .select('user_a_id', { count: 'exact', head: true })
    .eq('requested_by', actor.id)
    .gt('created_at', new Date(nowMs - FRIEND_REQUEST_WINDOW_MS).toISOString())
  if (countError) throw new Error(countError.message)
  if ((count ?? 0) >= FRIEND_REQUEST_DAILY_MAX) throw new Error('friend-request-rate-limited')

  const [userAId, userBId] = orderPair(actor.id, target.id)
  const now = new Date(nowMs).toISOString()
  const { error } = await admin.from('friendships').insert({
    user_a_id: userAId,
    user_b_id: userBId,
    status: 'pending',
    requested_by: actor.id,
    created_at: now,
    updated_at: now,
  })
  if (uniqueViolation(error)) {
    const raced = relationFriendship(await friendshipFor(admin, actor.id, target.id))
    if (raced?.status === 'accepted') throw new Error('already-friends')
    if (raced?.requestedBy === actor.id) throw new Error('already-requested')
    if (raced?.requestedBy === target.id && await acceptReverseRequest(admin, actor.id, target.id)) return {}
  }
  if (error) throw new Error(error.message)
  return {}
}

async function mutateFriendship(
  admin: AdminClient,
  actor: Actor,
  body: Row,
  action: 'accept' | 'decline' | 'cancel' | 'remove',
) {
  const target = await targetProfile(admin, actor, body.userKey)
  const [userAId, userBId] = orderPair(actor.id, target.id)
  if (action === 'accept') {
    const { data, error } = await admin
      .from('friendships')
      .update({ status: 'accepted', updated_at: new Date().toISOString() })
      .eq('user_a_id', userAId)
      .eq('user_b_id', userBId)
      .eq('status', 'pending')
      .eq('requested_by', target.id)
      .select('user_a_id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new Error('invalid')
    return {}
  }

  let query = admin
    .from('friendships')
    .delete()
    .eq('user_a_id', userAId)
    .eq('user_b_id', userBId)
  if (action === 'remove') query = query.eq('status', 'accepted')
  else {
    query = query
      .eq('status', 'pending')
      .eq('requested_by', action === 'decline' ? target.id : actor.id)
  }
  const { data, error } = await query.select('user_a_id').maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('invalid')
  return {}
}

async function block(admin: AdminClient, actor: Actor, body: Row) {
  const target = await targetProfile(admin, actor, body.userKey)
  const { error: blockError } = await admin
    .from('user_blocks')
    .upsert(
      { blocker_id: actor.id, blocked_id: target.id, created_at: new Date().toISOString() },
      { onConflict: 'blocker_id,blocked_id', ignoreDuplicates: true },
    )
  if (blockError) throw new Error(blockError.message)

  const [userAId, userBId] = orderPair(actor.id, target.id)
  const { error: friendshipError } = await admin
    .from('friendships')
    .delete()
    .eq('user_a_id', userAId)
    .eq('user_b_id', userBId)
  if (friendshipError) throw new Error(friendshipError.message)
  return {}
}

async function unblock(admin: AdminClient, actor: Actor, body: Row) {
  const target = await targetProfile(admin, actor, body.userKey)
  const { error } = await admin
    .from('user_blocks')
    .delete()
    .eq('blocker_id', actor.id)
    .eq('blocked_id', target.id)
  if (error) throw new Error(error.message)
  return {}
}

function messageBelongsToPair(message: Row, userAId: string, userBId: string): boolean {
  return message.user_a_id === userAId && message.user_b_id === userBId
}

function shapeDmMessage(message: Row, actor: Actor, target: FriendProfile) {
  const id = cleanDmMessageId(message.id)
  const senderId = text(message.sender_id)
  const body = text(message.body)
  const createdAt = text(message.created_at)
  if (!id || !senderId || !body || !createdAt) throw new Error('invalid')
  const senderKey = senderId === actor.id
    ? actor.userKey
    : senderId === target.id ? target.userKey : null
  if (!senderKey) throw new Error('invalid')
  return { id: String(id), senderKey, body, createdAt }
}

async function requireFriends(admin: AdminClient, actorId: string, targetId: string): Promise<void> {
  const friendship = relationFriendship(await friendshipFor(admin, actorId, targetId))
  if (friendship?.status !== 'accepted') throw new Error('not-friends')
}

async function listDm(admin: AdminClient, actor: Actor, body: Row) {
  const target = await targetProfile(admin, actor, body.userKey)
  await requireFriends(admin, actor.id, target.id)
  const cursor = decodeDmCursor(body.cursor)
  if (body.cursor != null && !cursor) throw new Error('invalid')

  const [userAId, userBId] = orderPair(actor.id, target.id)
  let query = admin
    .from('direct_messages')
    .select('id,user_a_id,user_b_id,sender_id,body,created_at')
    .eq('user_a_id', userAId)
    .eq('user_b_id', userBId)
  if (cursor) {
    query = query.or(
      `created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`,
    )
  }
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(DM_PAGE_SIZE + 1)
  if (error) throw new Error(error.message)

  const page = rows(data)
  const hasMore = page.length > DM_PAGE_SIZE
  const messages = page.slice(0, DM_PAGE_SIZE).map((message) => shapeDmMessage(message, actor, target))
  return {
    messages,
    nextCursor: hasMore && messages.length > 0
      ? encodeDmCursor(dmCursorForMessage(messages[messages.length - 1]))
      : null,
  }
}

async function existingDm(
  admin: AdminClient,
  senderId: string,
  clientMessageId: string,
): Promise<Row | null> {
  const { data, error } = await admin
    .from('direct_messages')
    .select('id,user_a_id,user_b_id,sender_id,body,created_at')
    .eq('sender_id', senderId)
    .eq('client_message_id', clientMessageId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? record(data) : null
}

async function sendDm(admin: AdminClient, actor: Actor, body: Row) {
  const target = await targetProfile(admin, actor, body.userKey)
  const messageBody = cleanDmBody(body.body)
  if (!messageBody) throw new Error('invalid')
  const clientMessageId = cleanClientMessageId(body.clientMessageId)
  if (body.clientMessageId != null && !clientMessageId) throw new Error('invalid')

  const state = await pairState(admin, actor.id, target.id)
  if (state.blocks.length > 0) throw new Error('blocked')
  if (relationFriendship(state.friendship)?.status !== 'accepted') throw new Error('not-friends')

  const [userAId, userBId] = orderPair(actor.id, target.id)
  if (clientMessageId) {
    const existing = await existingDm(admin, actor.id, clientMessageId)
    if (existing) {
      if (!messageBelongsToPair(existing, userAId, userBId)) throw new Error('invalid')
      return { message: shapeDmMessage(existing, actor, target) }
    }
  }

  const nowMs = Date.now()
  const { count, error: countError } = await admin
    .from('direct_messages')
    .select('id', { count: 'exact', head: true })
    .eq('sender_id', actor.id)
    .gt('created_at', new Date(nowMs - DM_RATE_LIMIT_WINDOW_MS).toISOString())
  if (countError) throw new Error(countError.message)
  if ((count ?? 0) >= DM_RATE_LIMIT_MAX) throw new Error('dm-rate-limited')

  const { data, error } = await admin
    .from('direct_messages')
    .insert({
      user_a_id: userAId,
      user_b_id: userBId,
      sender_id: actor.id,
      body: messageBody,
      client_message_id: clientMessageId,
      created_at: new Date(nowMs).toISOString(),
    })
    .select('id,user_a_id,user_b_id,sender_id,body,created_at')
    .single()
  if (uniqueViolation(error) && clientMessageId) {
    const existing = await existingDm(admin, actor.id, clientMessageId)
    if (existing && messageBelongsToPair(existing, userAId, userBId)) {
      return { message: shapeDmMessage(existing, actor, target) }
    }
  }
  if (error || !data) throw new Error(error?.message ?? 'dm-send-failed')
  return { message: shapeDmMessage(record(data), actor, target) }
}

async function markRead(admin: AdminClient, actor: Actor, body: Row) {
  const target = await targetProfile(admin, actor, body.userKey)
  const lastReadMessageId = cleanDmMessageId(body.lastReadMessageId)
  if (!lastReadMessageId) throw new Error('invalid')
  const [userAId, userBId] = orderPair(actor.id, target.id)

  const { data: message, error: messageError } = await admin
    .from('direct_messages')
    .select('id')
    .eq('id', lastReadMessageId)
    .eq('user_a_id', userAId)
    .eq('user_b_id', userBId)
    .maybeSingle()
  if (messageError) throw new Error(messageError.message)
  if (!message) throw new Error('invalid')

  const now = new Date().toISOString()
  const { error: insertError } = await admin
    .from('dm_reads')
    .upsert(
      {
        user_id: actor.id,
        other_user_id: target.id,
        last_read_message_id: lastReadMessageId,
        updated_at: now,
      },
      { onConflict: 'user_id,other_user_id', ignoreDuplicates: true },
    )
  if (insertError) throw new Error(insertError.message)

  const { error: updateError } = await admin
    .from('dm_reads')
    .update({ last_read_message_id: lastReadMessageId, updated_at: now })
    .eq('user_id', actor.id)
    .eq('other_user_id', target.id)
    .or(`last_read_message_id.is.null,last_read_message_id.lt.${lastReadMessageId}`)
  if (updateError) throw new Error(updateError.message)
  return {}
}

Deno.serve(withSentry('friends', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !anonKey || !serviceRole) throw new Error('missing-supabase-env')

    const supa = createClient(
      supabaseUrl,
      anonKey,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user }, error: userError } = await supa.auth.getUser()
    if (userError || !user || user.is_anonymous === true) {
      return json({ ok: false, error: 'unauthorized' }, 401)
    }

    const body = record(await req.json().catch(() => ({})))
    const action = text(body.action)
    const admin = createClient<FriendsDatabase>(
      supabaseUrl,
      serviceRole,
      { auth: { persistSession: false } },
    )
    const actor = await ensureActorProfile(admin, user.id)

    if (action === 'overview') return json({ ok: true, ...await overview(admin, actor) })
    if (action === 'profile') return json({ ok: true, ...await profile(admin, actor, body) })
    if (action === 'heartbeat') return json({ ok: true, ...await heartbeat(admin, actor, body) })
    if (action === 'request') return json({ ok: true, ...await request(admin, actor, body) })
    if (action === 'accept') return json({ ok: true, ...await mutateFriendship(admin, actor, body, 'accept') })
    if (action === 'decline') return json({ ok: true, ...await mutateFriendship(admin, actor, body, 'decline') })
    if (action === 'cancel') return json({ ok: true, ...await mutateFriendship(admin, actor, body, 'cancel') })
    if (action === 'remove') return json({ ok: true, ...await mutateFriendship(admin, actor, body, 'remove') })
    if (action === 'block') return json({ ok: true, ...await block(admin, actor, body) })
    if (action === 'unblock') return json({ ok: true, ...await unblock(admin, actor, body) })
    if (action === 'list_dm') return json({ ok: true, ...await listDm(admin, actor, body) })
    if (action === 'send_dm') return json({ ok: true, ...await sendDm(admin, actor, body) })
    if (action === 'mark_read') return json({ ok: true, ...await markRead(admin, actor, body) })
    return json({ ok: false, error: 'unknown-action' }, 400)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[friends]', message)
    const status = message === 'unauthorized'
      ? 401
      : message === 'invalid' ? 400
      : message.endsWith('rate-limited') ? 429
      : 200
    return json({ ok: false, error: message }, status)
  }
}))
