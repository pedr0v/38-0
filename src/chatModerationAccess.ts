// Chat moderator access for the in-room ban controls (migration 0161).
//
// The server is the authority: each ban goes through the SQL moderator check again. This module
// only decides whether the player sheet shows the controls. A stale cache can only show controls
// that the server then refuses.
import { isValidUserKey } from './friends'
import type { MultiplayerPlayer } from './multiplayer'
import { multiplayerRequest } from './multiplayerClient'

export type ChatModerationRole = 'admin' | 'moderator' | null

export interface ChatModerationAccess {
  role: ChatModerationRole
  protectedUserKeys: readonly string[]
}

export const NO_CHAT_MODERATION: ChatModerationAccess = { role: null, protectedUserKeys: [] }

const ACCESS_CACHE_MS = 5 * 60 * 1000
const accessCache = new Map<string, { access: ChatModerationAccess; expiresAt: number }>()
const pendingAccess = new Map<string, Promise<ChatModerationAccess>>()

function shapeAccess(response: { chatModerationRole?: unknown; protectedUserKeys?: unknown }): ChatModerationAccess {
  const role = response.chatModerationRole === 'admin' || response.chatModerationRole === 'moderator'
    ? response.chatModerationRole
    : null
  const keys = Array.isArray(response.protectedUserKeys)
    ? response.protectedUserKeys.filter(isValidUserKey)
    : []
  return { role, protectedUserKeys: keys }
}

// The sheet asks once per account and keeps the answer for a few minutes. A failed request
// gives no access and is not kept, so the next sheet asks again.
export function loadChatModerationAccess(userId: string): Promise<ChatModerationAccess> {
  const cached = accessCache.get(userId)
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.access)
  const pending = pendingAccess.get(userId)
  if (pending) return pending
  const request = multiplayerRequest('chat_moderation_role')
    .then((response) => {
      if (!response.ok) return NO_CHAT_MODERATION
      const access = shapeAccess(response)
      accessCache.set(userId, { access, expiresAt: Date.now() + ACCESS_CACHE_MS })
      return access
    })
    .catch(() => NO_CHAT_MODERATION)
    .finally(() => { pendingAccess.delete(userId) })
  pendingAccess.set(userId, request)
  return request
}

export function forgetChatModerationAccess(userId?: string | null): void {
  if (userId) accessCache.delete(userId)
  else accessCache.clear()
}

// Mirrors the server rule for the moderator controls: never on a CPU, a guest without an
// account key, the viewer, the admin or another moderator.
export function canModerateChatTarget(
  access: ChatModerationAccess | null,
  target: Pick<MultiplayerPlayer, 'id' | 'is_cpu' | 'is_admin' | 'user_key'>,
  viewerPlayerId: string | null | undefined,
): boolean {
  if (access?.role !== 'moderator') return false
  if (target.is_cpu === true || target.is_admin === true) return false
  if (viewerPlayerId && target.id === viewerPlayerId) return false
  if (!isValidUserKey(target.user_key)) return false
  return !access.protectedUserKeys.includes(target.user_key)
}
