export const DM_MAX_LENGTH = 500
export const DM_RATE_LIMIT_MAX = 20
export const DM_RATE_LIMIT_WINDOW_MS = 60_000
export const DM_PAGE_SIZE = 50
export const FRIEND_REQUEST_DAILY_MAX = 30
export const FRIEND_REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000
export const PRESENCE_HEARTBEAT_MS = 60_000
export const PRESENCE_ONLINE_MAX_MS = 150_000
export const PRESENCE_SOFT_AFK_MS = 10 * 60_000
export const PRESENCE_AFK_MAX_MS = 30 * 60_000

export type FriendRelation = 'self' | 'none' | 'outgoing' | 'incoming' | 'friends' | 'blocked'
export type FriendPresence = 'online' | 'afk' | 'offline'

export interface FriendshipRelationRow {
  status: unknown
  requestedBy: unknown
}

export interface BlockRelationRow {
  blockerId: unknown
  blockedId: unknown
}

export interface DmCursor {
  id: number
  createdAt: string
}

export interface DmCursorMessage {
  id: unknown
  createdAt: unknown
}

export function orderPair(a: string, b: string): [string, string] {
  if (!a || !b || a === b) throw new Error('invalid')
  return a < b ? [a, b] : [b, a]
}

export function cleanUserKey(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null
}

export function cleanPresenceState(value: unknown): 'online' | 'afk' | null {
  return value === 'online' || value === 'afk' ? value : null
}

export function presenceFor(
  state: unknown,
  lastSeenAt: unknown,
  nowMs: number,
): FriendPresence {
  const cleanState = cleanPresenceState(state)
  if (!cleanState || typeof lastSeenAt !== 'string' || !Number.isFinite(nowMs)) return 'offline'
  const lastSeenMs = Date.parse(lastSeenAt)
  if (!Number.isFinite(lastSeenMs)) return 'offline'

  const ageMs = nowMs - lastSeenMs
  if (cleanState === 'online') {
    if (ageMs <= PRESENCE_ONLINE_MAX_MS) return 'online'
    if (ageMs <= PRESENCE_SOFT_AFK_MS) return 'afk'
    return 'offline'
  }
  return ageMs <= PRESENCE_AFK_MAX_MS ? 'afk' : 'offline'
}

export function cleanDmBody(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const body = value
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .trim()
    .slice(0, DM_MAX_LENGTH)
    .trim()
  return body || null
}

export function cleanClientMessageId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const id = value.trim()
  return /^[a-z0-9:_-]{8,96}$/i.test(id) ? id : null
}

export function cleanDmMessageId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : null
}

export function cleanDmCursor(value: unknown): DmCursor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const id = cleanDmMessageId(raw.id)
  if (!id || typeof raw.createdAt !== 'string' || !raw.createdAt.trim()) return null
  const timestamp = Date.parse(raw.createdAt)
  if (!Number.isFinite(timestamp)) return null
  return { id, createdAt: new Date(timestamp).toISOString() }
}

export function encodeDmCursor(cursor: DmCursor): string {
  const clean = cleanDmCursor(cursor)
  if (!clean) throw new Error('invalid')
  return `${clean.id}:${clean.createdAt}`
}

export function decodeDmCursor(value: unknown): DmCursor | null {
  if (typeof value !== 'string') return null
  const separator = value.indexOf(':')
  if (separator < 0) return null
  return cleanDmCursor({
    id: value.slice(0, separator),
    createdAt: value.slice(separator + 1),
  })
}

export function dmCursorForMessage(message: DmCursorMessage): DmCursor {
  const cursor = cleanDmCursor(message)
  if (!cursor) throw new Error('invalid')
  return cursor
}

export function relationBetween(
  meId: string,
  otherId: string,
  friendship: FriendshipRelationRow | null,
  blocks: readonly BlockRelationRow[],
): FriendRelation {
  if (meId === otherId) return 'self'

  const iBlockedThem = blocks.some((block) =>
    block.blockerId === meId && block.blockedId === otherId)
  if (iBlockedThem) return 'blocked'

  const theyBlockedMe = blocks.some((block) =>
    block.blockerId === otherId && block.blockedId === meId)
  if (theyBlockedMe) return 'none'

  if (friendship?.status === 'accepted') return 'friends'
  if (friendship?.status !== 'pending') return 'none'
  if (friendship.requestedBy === meId) return 'outgoing'
  if (friendship.requestedBy === otherId) return 'incoming'
  return 'none'
}

export function profileIsMember(paid: unknown, paidUntil: unknown, now = Date.now()): boolean {
  if (paid !== true) return false
  if (typeof paidUntil !== 'string' || !paidUntil.trim()) return true
  return Date.parse(paidUntil) > now
}

export async function publicUserKey(authUserId: string): Promise<string> {
  const input = new TextEncoder().encode(`38-0:moderation:${authUserId}`)
  const bytes = await crypto.subtle.digest('SHA-256', input)
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
