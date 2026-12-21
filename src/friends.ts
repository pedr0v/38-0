import { getSupabase, type InvokeAnswer } from './lib/supabase'
import { trackPosthogEvent } from './analytics'
import { displayNameSnapshot } from './profileName'
import { offerPushOptIn } from './pushMoments'
import {
  invalidateFriends,
  refreshFriends,
  setFriendsStoreUserKey,
  subscribeDm,
} from './friendsStore'

export { PRESENCE_HEARTBEAT_MS } from './friendsStore'

const USER_KEY_PATTERN = /^[0-9a-f]{64}$/

export type ProfileRelation = 'self' | 'none' | 'outgoing' | 'incoming' | 'friends' | 'blocked'
export type FriendPresence = 'online' | 'afk' | 'offline'

export interface FriendSummary {
  userKey: string
  displayName: string | null
  isMember: boolean
  unread: number
  lastMessageId: string | null
  lastMessageAt: string | null
  presence: FriendPresence
  lastSeenAt: string | null
}

export interface FriendRequestSummary {
  userKey: string
  displayName: string | null
  isMember: boolean
}

export interface FriendsOverview {
  me: { userKey: string }
  friends: FriendSummary[]
  incoming: FriendRequestSummary[]
  outgoing: FriendRequestSummary[]
  blocked: Array<{ userKey: string; displayName: string | null }>
}

export interface PublicProfile {
  userKey: string
  slug: string | null
  displayName: string | null
  isMember: boolean
  createdAt: string
  relation: ProfileRelation
  presence?: FriendPresence
}

export interface DmMessage {
  id: string
  senderKey: string
  body: string
  createdAt: string
}

export interface DmPage {
  messages: DmMessage[]
  nextCursor: string | null
}

export type ApiFailure = { ok: false; error: string }
export type ApiSuccess<T extends object = Record<never, never>> = { ok: true } & T
export type ApiResult<T extends object = Record<never, never>> = ApiSuccess<T> | ApiFailure

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isValidUserKey(value: unknown): value is string {
  return typeof value === 'string' && USER_KEY_PATTERN.test(value)
}

export function friendDisplayName(friend: Pick<FriendRequestSummary, 'userKey' | 'displayName'>): string {
  return displayNameSnapshot(friend.displayName, null, friend.userKey.slice(0, 8))
}

function parseArray<T>(value: unknown, parse: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null
  const result: T[] = []
  for (const item of value) {
    const parsed = parse(item)
    if (parsed === null) return null
    result.push(parsed)
  }
  return result
}

function parseFriendRequest(value: unknown): FriendRequestSummary | null {
  if (!isRecord(value)
    || !isValidUserKey(value.userKey)
    || (typeof value.displayName !== 'string' && value.displayName !== null)
    || typeof value.isMember !== 'boolean') return null
  return {
    userKey: value.userKey,
    displayName: value.displayName,
    isMember: value.isMember,
  }
}

function parseFriend(value: unknown): FriendSummary | null {
  const request = parseFriendRequest(value)
  if (!request || !isRecord(value)
    || !Number.isInteger(value.unread)
    || (value.unread as number) < 0
    || (typeof value.lastMessageId !== 'string' && value.lastMessageId !== null)
    || (typeof value.lastMessageAt !== 'string' && value.lastMessageAt !== null)) return null
  return {
    ...request,
    unread: value.unread as number,
    lastMessageId: value.lastMessageId,
    lastMessageAt: value.lastMessageAt,
    presence: isFriendPresence(value.presence) ? value.presence : 'offline',
    lastSeenAt: typeof value.lastSeenAt === 'string' ? value.lastSeenAt : null,
  }
}

function parseBlocked(value: unknown): FriendsOverview['blocked'][number] | null {
  if (!isRecord(value)
    || !isValidUserKey(value.userKey)
    || (typeof value.displayName !== 'string' && value.displayName !== null)) return null
  return { userKey: value.userKey, displayName: value.displayName }
}

function parseDmMessage(value: unknown): DmMessage | null {
  if (!isRecord(value)
    || typeof value.id !== 'string'
    || !isValidUserKey(value.senderKey)
    || typeof value.body !== 'string'
    || typeof value.createdAt !== 'string') return null
  return {
    id: value.id,
    senderKey: value.senderKey,
    body: value.body,
    createdAt: value.createdAt,
  }
}

function isProfileRelation(value: unknown): value is ProfileRelation {
  return value === 'self'
    || value === 'none'
    || value === 'outgoing'
    || value === 'incoming'
    || value === 'friends'
    || value === 'blocked'
}

function isFriendPresence(value: unknown): value is FriendPresence {
  return value === 'online' || value === 'afk' || value === 'offline'
}

function apiFailure(value: unknown): ApiFailure | null {
  if (!isRecord(value) || value.ok !== false || typeof value.error !== 'string') return null
  return { ok: false, error: value.error }
}

async function errorResponseFailure(error: unknown): Promise<ApiFailure | null> {
  if (!isRecord(error) || !isRecord(error.context)) return null
  const json = error.context.json
  if (typeof json !== 'function') return null
  try {
    return apiFailure(await json.call(error.context))
  } catch {
    return null
  }
}

async function invokeFriends(body: Record<string, unknown>): Promise<ApiResult<{ data: unknown }>> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    const reply: InvokeAnswer = await supabase.functions.invoke('friends', { body })
    const { data, error } = reply
    const failure = apiFailure(data)
    if (failure) return failure
    if (error) return await errorResponseFailure(error) ?? { ok: false, error: 'network' }
    return { ok: true, data }
  } catch {
    return { ok: false, error: 'network' }
  }
}

function invalidUserKey(): ApiFailure {
  return { ok: false, error: 'invalid-user-key' }
}

function malformedResponse(): ApiFailure {
  return { ok: false, error: 'malformed-response' }
}

export async function fetchFriendsOverviewRequest(): Promise<ApiResult<FriendsOverview>> {
  const response = await invokeFriends({ action: 'overview' })
  if (!response.ok) return response
  const data = response.data
  if (!isRecord(data) || data.ok !== true || !isRecord(data.me) || !isValidUserKey(data.me.userKey)) {
    return malformedResponse()
  }
  const friends = parseArray(data.friends, parseFriend)
  const incoming = parseArray(data.incoming, parseFriendRequest)
  const outgoing = parseArray(data.outgoing, parseFriendRequest)
  const blocked = parseArray(data.blocked, parseBlocked)
  if (!friends || !incoming || !outgoing || !blocked) return malformedResponse()
  return {
    ok: true,
    me: { userKey: data.me.userKey },
    friends,
    incoming,
    outgoing,
    blocked,
  }
}

export function fetchFriendsOverview(
  options: { force?: boolean } = {},
): Promise<ApiResult<FriendsOverview>> {
  return refreshFriends(options)
}

export async function fetchPublicProfile(userKey: string): Promise<ApiResult<{ profile: PublicProfile }>> {
  if (!isValidUserKey(userKey)) return invalidUserKey()
  const response = await invokeFriends({ action: 'profile', userKey })
  if (!response.ok) return response
  const data = response.data
  if (!isRecord(data) || data.ok !== true || !isRecord(data.profile)) return malformedResponse()
  const profile = data.profile
  if (!isValidUserKey(profile.userKey)
    || (typeof profile.displayName !== 'string' && profile.displayName !== null)
    || typeof profile.isMember !== 'boolean'
    || typeof profile.createdAt !== 'string'
    || !isProfileRelation(profile.relation)
    || (profile.presence !== undefined && !isFriendPresence(profile.presence))) return malformedResponse()
  return {
    ok: true,
    profile: {
      userKey: profile.userKey,
      slug: typeof profile.slug === 'string' ? profile.slug : null,
      displayName: profile.displayName,
      isMember: profile.isMember,
      createdAt: profile.createdAt,
      relation: profile.relation,
      ...(profile.presence === undefined ? {} : { presence: profile.presence }),
    },
  }
}

type FriendMutation = 'request' | 'accept' | 'decline' | 'cancel' | 'remove' | 'block' | 'unblock'

async function mutateFriend(action: FriendMutation, userKey: string): Promise<ApiResult> {
  if (!isValidUserKey(userKey)) return invalidUserKey()
  const response = await invokeFriends({ action, userKey })
  if (!response.ok) return response
  if (!isRecord(response.data) || response.data.ok !== true) return malformedResponse()
  invalidateFriends()
  return { ok: true }
}

// `surface` is analytics only: where the button was (friend_request_sent / friendship_accepted
// go to PostHog after the server confirms the change).
export async function sendFriendRequest(userKey: string, surface?: string): Promise<ApiResult> {
  const result = await mutateFriend('request', userKey)
  if (result.ok) trackPosthogEvent('friend_request_sent', { surface })
  return result
}

export async function acceptFriendRequest(userKey: string, surface?: string): Promise<ApiResult> {
  const result = await mutateFriend('accept', userKey)
  if (result.ok) {
    trackPosthogEvent('friendship_accepted', { surface })
    offerPushOptIn('friend_accept')
  }
  return result
}

export function declineFriendRequest(userKey: string): Promise<ApiResult> {
  return mutateFriend('decline', userKey)
}

export function cancelFriendRequest(userKey: string): Promise<ApiResult> {
  return mutateFriend('cancel', userKey)
}

export function removeFriend(userKey: string): Promise<ApiResult> {
  return mutateFriend('remove', userKey)
}

export function blockUser(userKey: string): Promise<ApiResult> {
  return mutateFriend('block', userKey)
}

export function unblockUser(userKey: string): Promise<ApiResult> {
  return mutateFriend('unblock', userKey)
}

export async function sendPresenceHeartbeat(state: 'online' | 'afk'): Promise<ApiResult> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    const { error } = await supabase.rpc('friend_presence_heartbeat', { p_state: state })
    return error ? { ok: false, error: 'network' } : { ok: true }
  } catch {
    return { ok: false, error: 'network' }
  }
}

export async function fetchDmPage(userKey: string, cursor?: string): Promise<ApiResult<DmPage>> {
  if (!isValidUserKey(userKey)) return invalidUserKey()
  const response = await invokeFriends({
    action: 'list_dm',
    userKey,
    ...(cursor === undefined ? {} : { cursor }),
  })
  if (!response.ok) return response
  const data = response.data
  if (!isRecord(data) || data.ok !== true
    || (typeof data.nextCursor !== 'string' && data.nextCursor !== null)) return malformedResponse()
  const messages = parseArray(data.messages, parseDmMessage)
  if (!messages) return malformedResponse()
  return { ok: true, messages, nextCursor: data.nextCursor }
}

function createClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`
}

export async function sendDm(userKey: string, body: string): Promise<ApiResult<{ message: DmMessage }>> {
  if (!isValidUserKey(userKey)) return invalidUserKey()
  const response = await invokeFriends({ action: 'send_dm', userKey, body, clientMessageId: createClientMessageId() })
  if (!response.ok) return response
  const data = response.data
  if (!isRecord(data) || data.ok !== true) return malformedResponse()
  const message = parseDmMessage(data.message)
  return message ? { ok: true, message } : malformedResponse()
}

export async function markDmRead(userKey: string, lastReadMessageId: string): Promise<ApiResult> {
  if (!isValidUserKey(userKey)) return invalidUserKey()
  const response = await invokeFriends({ action: 'mark_read', userKey, lastReadMessageId })
  if (!response.ok) return response
  return isRecord(response.data) && response.data.ok === true ? { ok: true } : malformedResponse()
}

export function watchDmInvalidations(myUserKey: string, onInvalidate: () => void): () => void {
  setFriendsStoreUserKey(myUserKey)
  return subscribeDm(onInvalidate)
}
