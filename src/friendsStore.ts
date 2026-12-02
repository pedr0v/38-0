import { getSupabase } from './lib/supabase'
import type { ApiResult, FriendsOverview } from './friends'

const FRIENDS_CACHE_STALE_MS = 30_000
const DM_INVALIDATION_DEBOUNCE_MS = 250
const DM_FALLBACK_POLL_MS = 60_000
const DM_REALTIME_RETRY_BASE_MS = 1_000
const DM_REALTIME_MAX_FAILURES = 3
const USER_KEY_PATTERN = /^[0-9a-f]{64}$/

export const PRESENCE_HEARTBEAT_MS = 60_000

type FriendsSuccess = Extract<ApiResult<FriendsOverview>, { ok: true }>
type FriendsListener = (overview: FriendsSuccess) => void
type DmListener = () => void
type Supabase = NonNullable<Awaited<ReturnType<typeof getSupabase>>>
type DmChannel = ReturnType<Supabase['channel']>

interface DmSubscription {
  threadKey?: string
  listener: DmListener
}

let sessionKey: string | null = null
let dmUserKey: string | null = null
let overviewCache: FriendsSuccess | null = null
let overviewFetchedAt: number | null = null
let overviewRequest: Promise<ApiResult<FriendsOverview>> | null = null
let storeGeneration = 0

const friendsListeners = new Set<FriendsListener>()
const dmSubscriptions = new Set<DmSubscription>()

let supabase: Supabase | null = null
let channel: DmChannel | null = null
let connectRequest: Promise<void> | null = null
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let pollingTimer: ReturnType<typeof setInterval> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let realtimeFailures = 0

let presenceStarted = false
let presenceVisible = true
let presenceTimer: ReturnType<typeof setInterval> | null = null
let removePresenceVisibilityListener: (() => void) | null = null

function hasConsumers(): boolean {
  return friendsListeners.size > 0 || dmSubscriptions.size > 0
}

function isValidUserKey(value: unknown): value is string {
  return typeof value === 'string' && USER_KEY_PATTERN.test(value)
}

function clearDebounce(): void {
  if (debounceTimer !== null) clearTimeout(debounceTimer)
  debounceTimer = null
}

function clearPolling(): void {
  if (pollingTimer !== null) clearInterval(pollingTimer)
  pollingTimer = null
}

function clearRetry(): void {
  if (retryTimer !== null) clearTimeout(retryTimer)
  retryTimer = null
}

function removeCurrentChannel(): void {
  const current = channel
  const currentSupabase = supabase
  channel = null
  if (current && currentSupabase) void currentSupabase.removeChannel(current)
}

function stopDmOwner(): void {
  storeGeneration += 1
  clearDebounce()
  clearPolling()
  clearRetry()
  removeCurrentChannel()
  connectRequest = null
  supabase = null
  realtimeFailures = 0
}

function notifyFriends(overview: FriendsSuccess): void {
  for (const listener of friendsListeners) listener(overview)
}

function notifyDmSubscribers(): void {
  for (const subscription of dmSubscriptions) subscription.listener()
}

function dispatchInvalidation(): void {
  overviewFetchedAt = null
  if (overviewCache || friendsListeners.size > 0) void refreshFriends({ force: true })
  notifyDmSubscribers()
}

function debounceInvalidation(): void {
  clearDebounce()
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    dispatchInvalidation()
  }, DM_INVALIDATION_DEBOUNCE_MS)
}

function startPolling(): void {
  if (pollingTimer !== null || !hasConsumers()) return
  pollingTimer = setInterval(dispatchInvalidation, DM_FALLBACK_POLL_MS)
}

function scheduleRetry(): void {
  if (retryTimer !== null || realtimeFailures >= DM_REALTIME_MAX_FAILURES || !hasConsumers()) return
  const delay = DM_REALTIME_RETRY_BASE_MS * (2 ** Math.max(0, realtimeFailures - 1))
  retryTimer = setTimeout(() => {
    retryTimer = null
    void ensureDmConnection()
  }, delay)
}

async function connect(generation: number): Promise<void> {
  if (!supabase || !dmUserKey || !hasConsumers() || generation !== storeGeneration) return
  try {
    await supabase.realtime.setAuth()
    if (!supabase || !dmUserKey || !hasConsumers() || generation !== storeGeneration) return
    const currentSupabase = supabase
    const nextChannel = currentSupabase
      .channel(`dm-user:${dmUserKey}`, { config: { private: true } })
      .on('broadcast', { event: 'dm_changed' }, debounceInvalidation)
    channel = nextChannel
    nextChannel.subscribe((status) => {
      if (generation !== storeGeneration || channel !== nextChannel) return
      if (status === 'SUBSCRIBED') {
        realtimeFailures = 0
        clearRetry()
        clearPolling()
        return
      }
      if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT' && status !== 'CLOSED') return
      realtimeFailures += 1
      removeCurrentChannel()
      startPolling()
      scheduleRetry()
    })
  } catch {
    if (generation !== storeGeneration) return
    realtimeFailures += 1
    removeCurrentChannel()
    startPolling()
    scheduleRetry()
  }
}

async function ensureDmConnection(): Promise<void> {
  if (!hasConsumers() || channel || connectRequest || realtimeFailures >= DM_REALTIME_MAX_FAILURES) return
  if (!dmUserKey) {
    if (dmSubscriptions.size > 0) startPolling()
    return
  }
  const generation = storeGeneration
  connectRequest = (async () => {
    if (!supabase) {
      try {
        supabase = await getSupabase()
      } catch {
        supabase = null
      }
    }
    if (generation !== storeGeneration || !hasConsumers()) return
    if (!supabase) {
      startPolling()
      return
    }
    await connect(generation)
  })().finally(() => {
    if (generation === storeGeneration) connectRequest = null
  })
  await connectRequest
}

async function requestFriendsOverview(): Promise<ApiResult<FriendsOverview>> {
  const { fetchFriendsOverviewRequest } = await import('./friends')
  return fetchFriendsOverviewRequest()
}

export function setFriendsStoreSession(nextSessionKey: string | null): void {
  if (nextSessionKey === sessionKey && nextSessionKey !== null) return
  stopDmOwner()
  stopPresence()
  sessionKey = nextSessionKey
  dmUserKey = null
  overviewCache = null
  overviewFetchedAt = null
  overviewRequest = null
}

export function setFriendsStoreUserKey(nextUserKey: string | null): void {
  const validKey = isValidUserKey(nextUserKey) ? nextUserKey : null
  if (validKey === dmUserKey) return
  stopDmOwner()
  dmUserKey = validKey
  if (hasConsumers()) {
    if (dmUserKey) void ensureDmConnection()
    else if (dmSubscriptions.size > 0) startPolling()
  }
}

export function subscribeFriends(listener: FriendsListener): () => void {
  friendsListeners.add(listener)
  if (overviewCache) listener(overviewCache)
  void refreshFriends()
  if (dmUserKey) void ensureDmConnection()
  let subscribed = true
  return () => {
    if (!subscribed) return
    subscribed = false
    friendsListeners.delete(listener)
    if (!hasConsumers()) stopDmOwner()
  }
}

export async function refreshFriends(
  options: { force?: boolean } = {},
): Promise<ApiResult<FriendsOverview>> {
  if (!options.force && overviewCache
    && overviewFetchedAt !== null
    && Date.now() - overviewFetchedAt <= FRIENDS_CACHE_STALE_MS) return overviewCache
  if (overviewRequest) return overviewRequest
  const generation = storeGeneration
  const request = requestFriendsOverview().then((result) => {
    if (generation !== storeGeneration || !result.ok) return result
    overviewCache = result
    overviewFetchedAt = Date.now()
    if (result.me.userKey !== dmUserKey) setFriendsStoreUserKey(result.me.userKey)
    notifyFriends(result)
    return result
  }).finally(() => {
    if (overviewRequest === request) overviewRequest = null
  })
  overviewRequest = request
  return request
}

export function invalidateFriends(): void {
  overviewFetchedAt = null
  if (friendsListeners.size > 0) void refreshFriends({ force: true })
}

export function subscribeDm(listener: DmListener): () => void
export function subscribeDm(threadKey: string | undefined, listener: DmListener): () => void
export function subscribeDm(
  threadKeyOrListener: string | DmListener | undefined,
  possibleListener?: DmListener,
): () => void {
  const subscription: DmSubscription = typeof threadKeyOrListener === 'function'
    ? { listener: threadKeyOrListener }
    : { threadKey: threadKeyOrListener, listener: possibleListener as DmListener }
  dmSubscriptions.add(subscription)
  if (dmUserKey) void ensureDmConnection()
  else startPolling()
  let subscribed = true
  return () => {
    if (!subscribed) return
    subscribed = false
    dmSubscriptions.delete(subscription)
    if (!hasConsumers()) stopDmOwner()
  }
}

async function sendPresence(state: 'online' | 'afk'): Promise<void> {
  const { sendPresenceHeartbeat } = await import('./friends')
  await sendPresenceHeartbeat(state)
}

function clearPresenceInterval(): void {
  if (presenceTimer !== null) clearInterval(presenceTimer)
  presenceTimer = null
}

function sendOnlineAndStartPresenceInterval(): void {
  clearPresenceInterval()
  void sendPresence('online')
  presenceTimer = setInterval(() => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      void sendPresence('online')
    }
  }, PRESENCE_HEARTBEAT_MS)
}

export function startPresence(): void {
  if (presenceStarted) return
  presenceStarted = true
  presenceVisible = typeof document === 'undefined' || document.visibilityState === 'visible'
  if (presenceVisible) sendOnlineAndStartPresenceInterval()
  if (typeof document === 'undefined') return
  const handleVisibilityChange = () => {
    const isVisible = document.visibilityState === 'visible'
    if (isVisible === presenceVisible) return
    presenceVisible = isVisible
    if (isVisible) sendOnlineAndStartPresenceInterval()
    else {
      clearPresenceInterval()
      void sendPresence('afk')
    }
  }
  document.addEventListener('visibilitychange', handleVisibilityChange)
  removePresenceVisibilityListener = () => {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }
}

export function stopPresence(): void {
  if (!presenceStarted && presenceTimer === null && !removePresenceVisibilityListener) return
  presenceStarted = false
  clearPresenceInterval()
  removePresenceVisibilityListener?.()
  removePresenceVisibilityListener = null
}

export function resetFriendsStore(): void {
  stopDmOwner()
  stopPresence()
  sessionKey = null
  dmUserKey = null
  overviewCache = null
  overviewFetchedAt = null
  overviewRequest = null
  friendsListeners.clear()
  dmSubscriptions.clear()
}
