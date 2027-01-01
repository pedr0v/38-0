import { getSupabase, type InvokeAnswer } from './lib/supabase'
import { MULTIPLAYER_CATALOG_UNAVAILABLE, type MultiplayerSnapshot } from './multiplayerCatalog'
import {
  normalizeRoomCode,
  type MultiplayerChatMessage,
  type MultiplayerLiveState,
  type MultiplayerLiveSpeed,
  type MultiplayerCompetition,
  type MultiplayerRoomSummary as BaseRoomSummary,
  type MultiplayerSession,
  type MultiplayerVisibility,
} from './multiplayer'
import { activeStorageUser, type StorageScope } from './storageScope'
import type { MultiplayerDraftTraceOp } from './multiplayerDraft'
import { functionErrorMessage } from './functionError'
import {
  MULTIPLAYER_POLLING,
  multiplayerJitteredDelay,
  multiplayerNextDeadlineDelayMs,
  multiplayerRoomPhaseCritical,
  multiplayerSafetyPollBaseMs,
} from './multiplayerPolling'
import { noteServerTime } from './serverClock'
import { noteServerEngine } from './engineSkew'
import { noteServerQuickPlay } from './quickPlayLaunch'
import { noteServerDraftTraceSwap } from './draftTraceSwaps'
import { ENGINE_FINGERPRINT } from './engine/engineFingerprint.generated'
import { POSITION_CATALOG_REVISION } from '../supabase/functions/_shared/catalogRevision'
import { MULTIPLAYER_CATALOG_CAPABILITIES } from './multiplayerCatalog'
import { activeEngineVersion } from './engineSchedule'
import { CLIENT_BUILD_ID } from './clientBuild'
import { isNativeApp, nativePlatform } from './native'
import { nativeBinaryVersion } from './nativeBinary'
import { mpRoomListsRequest, mpRoomRoutes, mpRoomRoutesRequest } from './mpRoomRoute'
import type { LiveDraftActResult, LiveDraftView } from './multiplayerLiveDraft'

const SESSION_PREFIX = '38-0:multi-session:'
const BROADCAST_INVALIDATION_COOLDOWN_MS = 1_500
const REQUEST_TIMEOUT_MS = 12_000
const RETRY_DELAYS_MS = [450, 1_100, 2_400]
const RESUBSCRIBE_BASE_DELAY_MS = 5_000
const RESUBSCRIBE_MAX_DELAY_MS = 60_000
// A channel that never managed to subscribe is being rejected for a durable reason (deleted room,
// policy change): stop retrying after this many consecutive failures. ~12 minutes of backoff.
const RESUBSCRIBE_GIVE_UP_ATTEMPTS = 15
// One transient room-not-found must not kill a live watcher; two consecutive polls confirm it.
const ROOM_GONE_CONFIRMATION_POLLS = 2

export type MultiplayerRoomSummary = BaseRoomSummary & {
  room: BaseRoomSummary['room'] & { visibility?: MultiplayerVisibility }
}

export type MultiplayerAction =
  | 'list_public'
  | 'list_my_rooms'
  | 'get_room'
  | 'create_room'
  | 'enter_daily'
  | 'enter_weekend'
  | 'enter_quick'
  | 'weekend_status'
  | 'join_room'
  | 'start_draft'
  | 'draft_progress'
  | 'confirm_draft'
  | 'set_speed'
  | 'start_live_round'
  | 'mark_live_ready'
  | 'list_chat'
  | 'send_chat'
  | 'report_chat_message'
  | 'player_profile'
  | 'admin_chat_ban'
  | 'chat_moderation_role'
  | 'admin_reset_name'
  | 'leave_room'
  | 'heartbeat'
  | 'live_draft_state'
  | 'live_draft_act'

export interface MultiplayerChatCursor {
  id: string
  createdAt: string
}

export interface MultiplayerOwnRoom {
  code: string
  competition: string
  capacity: number
  status: string
  role: 'host' | 'guest'
  playerId: string
  updatedAt: string
}

export interface MultiplayerOwnRoomsResult {
  ok: boolean
  rooms: MultiplayerOwnRoom[]
  // The legacy rooms only: mp-api did not answer its rooms (src/mpRoomLists.ts, `myRoomsPartial`).
  // The account's Durable Object rooms may be missing: add the ones saved in this browser.
  partial?: true
}

interface RequestPayload {
  includePrivate?: boolean
  code?: string
  visibility?: MultiplayerVisibility
  competition?: MultiplayerCompetition
  capacity?: number
  formationId?: string
  displayName?: string
  playerId?: string
  playerToken?: string
  picksCount?: number
  average?: number | null
  xi?: unknown
  liveState?: MultiplayerLiveState
  speed?: MultiplayerLiveSpeed
  body?: string
  message_id?: string
  target_player_id?: string
  /** `admin_reset_name`: the name of the account (the default) or the name of its club. */
  name_kind?: 'display_name' | 'club_name'
  ban_hours?: number
  ban_permanent?: boolean
  unban?: boolean
  reason?: string
  reason_detail?: string | null
  abandon?: boolean
  clientRequestId?: string
  clientMessageId?: string
  snapshotVersion?: string
  chatCursor?: MultiplayerChatCursor
  idle?: boolean
  idleForMs?: number
  stars?: boolean
  encyclopedia?: boolean
  playStyle?: 'defensive' | 'balanced' | 'offensive'
  draftOps?: MultiplayerDraftTraceOp[]
  clientRequestCount?: number
  // Live draft (Weekend League). enter_weekend sends liveDraft = 1 to tell the server that this
  // client can show the live draft.
  liveDraft?: number
  // enter_weekend sends weekendGroups = 1: this client can show 16-seat group rooms.
  weekendGroups?: number
  // enter_weekend sends weekendRotation = 1: this client can play every drawn Weekend format. The
  // server draws the room; nothing in the request picks the draft, the pool or the format.
  weekendRotation?: number
  round?: number
  squadIndex?: number
  // live_draft_act, rules 2: the full ranked list. It replaces the stored list. [] clears it.
  squadIndexes?: number[]
  version?: number
}

export interface WeekendEvent {
  id: string
  starts_at: string
  ends_at: string
  patron_cutoff_at: string
  points_multiplier: number
  multiplier_starts_at: string | null
  // The Pix of the overall champion and the theme of a special edition (0180). A server from before
  // 0180 sends neither: R$50 and a regular edition.
  champion_pix_brl?: number
  // The Pix of the overall champion who pays the membership (0193). Null in an edition that opened
  // before 0193, absent from a server from before it: only a Patron gets a Pix there.
  champion_member_pix_brl?: number | null
  edition_theme?: string | null
  settled_at: string | null
}
export interface WeekendRankingRow { is_member?: boolean; is_patron?: boolean; rank: number; user_id: string; display_name: string; total_points: number; titles: number; rooms_played: number }
interface MultiplayerResponse {
  weekendWatchCode?: string | null
  // weekend_status: whether new Weekend rooms draw their mode, and whether the draw has the live draft.
  weekendRotation?: boolean
  weekendLiveDraft?: boolean
  event?: WeekendEvent | null
  ranking?: WeekendRankingRow[]
  ok: boolean
  error?: string
  snapshot?: MultiplayerSnapshot
  rooms?: MultiplayerRoomSummary[]
  activeRooms?: MultiplayerRoomSummary[]
  // list_public: the "Jogar agora" queue (read with quickPlayStatusOf). Absent on an older server
  // and before the queue opens.
  quickPlay?: unknown
  myRooms?: MultiplayerOwnRoom[]
  // list_my_rooms with mp_room_do on: mp-api did not answer, `myRooms` holds the legacy rooms only.
  myRoomsPartial?: boolean
  profile?: {
    medals: Array<{
      id: string
      medal_key: string
      season_key: string
      final_rank: number | null
      awarded_at: string
      equipped: boolean
    }>
  }
  messages?: MultiplayerChatMessage[]
  session?: MultiplayerSession
  unchanged?: boolean
  snapshotVersion?: string
  chatDelta?: boolean
  chatCursor?: MultiplayerChatCursor
  chatHasMore?: boolean
  serverTime?: string
  // Stamped onto every response by the function's json() helper, next to serverTime. Optional
  // because a not-yet-redeployed function omits them, which must read as "no opinion".
  engineVersion?: number
  engineFingerprint?: string
  clientBuildId?: string
  // When this build's ENGINE_VERSION goes live, from the database (src/engineSchedule.ts).
  engineSchedule?: { version: number; startsAt: string }
  // When "Jogar agora" opens. Absent from a server without the queue (src/quickPlayLaunch.ts).
  quickPlayStartsAt?: string
  // 1 when the server replays the move of a signed player in a room's draft trace. Absent from a
  // server from before the op (src/draftTraceSwaps.ts).
  draftTraceSwap?: number
  // The builds this server still accepts (src/clientBuild.ts, ACCEPTED_CLIENT_BUILD_IDS).
  acceptedClientBuildIds?: string[]
  minPollIntervalMs?: number
  // chat_moderation_role (migration 0161)
  chatModerationRole?: 'admin' | 'moderator' | null
  protectedUserKeys?: string[]
  // live_draft_state and live_draft_act
  liveDraft?: LiveDraftView & { version: number }
  roomStatus?: string
  result?: LiveDraftActResult
}

const retryableActions = new Set<MultiplayerAction>([
  'start_draft',
  'confirm_draft',
  'set_speed',
  'start_live_round',
  'mark_live_ready',
  'report_chat_message',
  'leave_room',
])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function transientFunctionError(error?: string): boolean {
  if (!error) return false
  const lower = error.toLowerCase()
  if (lower === MULTIPLAYER_CATALOG_UNAVAILABLE) return false
  if (lower.includes('too many') || lower.includes('rate limit') || lower.includes('rate-limit')) return false
  return lower.includes('non-2xx') ||
    lower.includes('compute resources') ||
    lower.includes('timeout') ||
    lower.includes('temporarily') ||
    lower.includes('network') ||
    lower.includes('fetch') ||
    lower.includes('unavailable') ||
    lower.includes('draft-initializing') || // server is still seeding the draft; retry silently
    lower.includes('failed to send')
}

async function multiplayerFunctionErrorResponse(error: unknown): Promise<Partial<MultiplayerResponse> | null> {
  const context = (error as { context?: unknown })?.context
  if (!context || typeof context !== 'object') return null
  const response = context as Response
  if (typeof response.clone !== 'function') return null
  try {
    const body = await response.clone().json() as unknown
    return body && typeof body === 'object' && !Array.isArray(body)
      ? body as Partial<MultiplayerResponse>
      : null
  } catch {
    return null
  }
}

function canRetryAction(action: MultiplayerAction, payload: RequestPayload): boolean {
  if (action === 'create_room' || action === 'enter_daily' || action === 'enter_weekend' || action === 'enter_quick') return !!payload.clientRequestId && !!payload.playerToken
  // A saved-seat reconnect reuses one token and is safe to retry. A fresh join can rotate the
  // server token. Retrying it after a client timeout can leave the client with an older token.
  if (action === 'join_room') return !!payload.playerId && !!payload.playerToken
  if (action === 'send_chat') return !!payload.clientMessageId
  return retryableActions.has(action)
}

function sessionPrefix(scope?: StorageScope): string | null {
  const userId = scope === undefined ? activeStorageUser() : scope
  return userId ? `${SESSION_PREFIX}user:${encodeURIComponent(userId)}:` : null
}

function sessionKey(code: string, scope?: StorageScope): string | null {
  const prefix = sessionPrefix(scope)
  return prefix ? `${prefix}${normalizeRoomCode(code)}` : null
}

export function saveMultiplayerSession(session: MultiplayerSession, scope?: StorageScope): void {
  try {
    const key = sessionKey(session.roomCode, scope)
    if (!key) return // never persist an unowned bearer token
    localStorage.setItem(key, JSON.stringify(session))
  } catch {
    /* no local session, user can rejoin */
  }
}

export function removeMultiplayerSession(code: string, scope?: StorageScope): void {
  try {
    const key = sessionKey(code, scope)
    if (key) localStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}

export function clearMultiplayerSessions(scope?: StorageScope): void {
  try {
    const prefix = sessionPrefix(scope)
    if (!prefix) return
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) localStorage.removeItem(key)
    }
  } catch {
    /* ignore */
  }
}

function isMultiplayerSession(value: unknown): value is MultiplayerSession {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const session = value as Partial<MultiplayerSession>
  return typeof session.roomCode === 'string' && !!normalizeRoomCode(session.roomCode) &&
    typeof session.playerId === 'string' && !!session.playerId &&
    typeof session.playerToken === 'string' && !!session.playerToken
}

export function loadMultiplayerSessions(scope?: StorageScope): MultiplayerSession[] {
  try {
    const prefix = sessionPrefix(scope)
    if (!prefix) return []
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix))
      .map((key) => JSON.parse(localStorage.getItem(key) ?? 'null') as unknown)
      .filter(isMultiplayerSession)
  } catch {
    return []
  }
}

export function loadMultiplayerSession(code: string, scope?: StorageScope): MultiplayerSession | null {
  try {
    const key = sessionKey(code, scope)
    if (!key) return null
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isMultiplayerSession(parsed) ? parsed : null
  } catch {
    return null
  }
}

// timeoutMs applies to each attempt on the legacy function, not to a Durable Object room.
export async function multiplayerRequest(
  action: MultiplayerAction,
  payload: RequestPayload = {},
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<MultiplayerResponse> {
  // A Durable Object room (a 7-character code, with `mp_room_do` on) answers on its socket; the
  // module is loaded only then (src/mpRoomRoute.ts).
  if (mpRoomRoutesRequest(action, payload.code)) return (await import('./mpRoomTransport')).mpRoomRequest(action, payload)
  // The lobby lists also hold the rooms of mp-api with the switch on (src/mpRoomLists.ts).
  if (mpRoomListsRequest(action)) return (await import('./mpRoomLists')).mpRoomListRequest(action, () => functionRequest(action, payload, timeoutMs))
  return functionRequest(action, payload, timeoutMs)
}

// A request to the legacy function (multiplayer-room), with its retries.
async function functionRequest(action: MultiplayerAction, payload: RequestPayload, timeoutMs: number): Promise<MultiplayerResponse> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const shouldRetry = canRetryAction(action, payload)
  let last: MultiplayerResponse = { ok: false, error: 'function-failed' }
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    const controller = new AbortController()
    let timeout: ReturnType<typeof setTimeout> | null = null
    const startedAt = Date.now()
    // Raced as well as aborted: the client reads its session before the request, and no signal ends that.
    const reply: InvokeAnswer = await Promise.race([
      supabase.functions.invoke('multiplayer-room', {
        body: {
          action,
          ...payload,
          // Informational: a room plays its own engine_version, set by the server.
          engineVersion: activeEngineVersion(),
          engineFingerprint: ENGINE_FINGERPRINT,
          // Capability only: multiplayer-room chooses the authoritative catalog for the room.
          catalogRevisionProtocol: 1,
          // B alone for a function of the release before C, which reads only this field; every
          // revision this build reads in the list (multiplayer-room: supportsCatalogRevision).
          catalogRevisionCapability: POSITION_CATALOG_REVISION,
          catalogRevisionCapabilities: MULTIPLAYER_CATALOG_CAPABILITIES,
          clientBuildId: CLIENT_BUILD_ID,
          // The server logs it per action (web, ios, android).
          clientPlatform: nativePlatform(),
          // The store binary of an app: join_room reads it for the competitions a binary must
          // declare (supabase/functions/_shared/competitionLaunch.ts). Absent on the website.
          ...(isNativeApp() && nativeBinaryVersion() ? { clientStoreVersion: nativeBinaryVersion() } : {}),
        },
        signal: controller.signal,
      }),
      new Promise<{ data: null; error: Error }>((resolve) => {
        timeout = setTimeout(() => {
          resolve({ data: null, error: new Error('request-timeout') })
          controller.abort()
        }, timeoutMs)
      }),
    ]).finally(() => {
      if (timeout) clearTimeout(timeout)
    })
    const { data, error } = reply
    if (error) {
      const message = await functionErrorMessage(error)
      console.error('[multiplayer] function failed:', error)
      const response = data && typeof data === 'object'
        ? data as Partial<MultiplayerResponse>
        : await multiplayerFunctionErrorResponse(error)
      last = { ...response, ok: false, error: response?.error ?? message }
    } else {
      last = data as MultiplayerResponse
    }
    if (typeof last.serverTime === 'string') noteServerTime(last.serverTime, startedAt, Date.now(), 'response')
    // Same choke point as the clock sample, and for the same reason: it runs on both the success
    // and the structured-error branch, so even a rejected request teaches the client who the
    // server is. noteServerEngine ignores missing/garbled values, so retries cannot thrash it.
    noteServerEngine(last.engineVersion, last.engineFingerprint, last.clientBuildId, last.acceptedClientBuildIds, last.engineSchedule)
    // "Jogar agora" is offered only while the server says it has the queue. serverTime marks an
    // answer of the function itself (a timeout or a network failure has none and changes nothing),
    // and such an answer without quickPlayStartsAt comes from a server without the queue.
    if (typeof last.serverTime === 'string') noteServerQuickPlay(last.quickPlayStartsAt)
    // The same for "drag to swap" in a room's draft: offered only while the server says it replays
    // the move (src/draftTraceSwaps.ts).
    if (typeof last.serverTime === 'string') noteServerDraftTraceSwap(last.draftTraceSwap)
    if (last.ok || !shouldRetry || !transientFunctionError(last.error) || attempt >= RETRY_DELAYS_MS.length) return last
    await sleep(RETRY_DELAYS_MS[attempt] ?? 0)
  }
  return last
}

export async function fetchMyMultiplayerRooms(): Promise<MultiplayerOwnRoomsResult> {
  try {
    const res = await multiplayerRequest('list_my_rooms')
    if (res.ok !== true) return { ok: false, rooms: [] }
    return res.myRoomsPartial === true ? { ok: true, rooms: res.myRooms ?? [], partial: true } : { ok: true, rooms: res.myRooms ?? [] }
  } catch {
    return { ok: false, rooms: [] }
  }
}

// The snapshot version is an OPAQUE server token: the server hashes fields the client cannot
// reproduce (engine_version, presence cutoffs, presence_idle). Remember the token that arrived
// with each snapshot and echo it back on the next get_room so the server can answer `unchanged`
// through its cheap fast path. Snapshots from other actions (join/confirm) carry no token, so the
// next get_room simply requests a full snapshot and picks a token up from there.
const snapshotVersionTokens = new WeakMap<MultiplayerSnapshot, string>()
const roomPollIntervalFloors = new Map<string, number>()

function rememberRoomPollIntervalFloor(code: string, value: unknown): void {
  const key = normalizeRoomCode(code)
  if (!key) return
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    roomPollIntervalFloors.set(key, Math.ceil(value))
  } else {
    roomPollIntervalFloors.delete(key)
  }
}

function roomPollIntervalFloor(code: string): number {
  return roomPollIntervalFloors.get(normalizeRoomCode(code)) ?? 0
}

export async function refreshMultiplayerRoom(
  code: string,
  cachedSnapshot?: MultiplayerSnapshot | null,
  viewerPlayerId?: string,
): Promise<MultiplayerSnapshot | null> {
  const snapshotVersion = cachedSnapshot ? snapshotVersionTokens.get(cachedSnapshot) : undefined
  const res = await multiplayerRequest('get_room', {
    code: normalizeRoomCode(code),
    ...(viewerPlayerId ? { playerId: viewerPlayerId } : {}),
    ...(snapshotVersion ? { snapshotVersion } : {}),
  })
  if (!res.ok) {
    // After a catalog read failure ask for a full snapshot, even if the room rows did not change.
    if (cachedSnapshot && res.error === MULTIPLAYER_CATALOG_UNAVAILABLE) snapshotVersionTokens.delete(cachedSnapshot)
    throw new Error(res.error ?? 'room-refresh-failed')
  }
  rememberRoomPollIntervalFloor(code, res.minPollIntervalMs)
  if (res.unchanged && cachedSnapshot) {
    if (res.snapshotVersion) snapshotVersionTokens.set(cachedSnapshot, res.snapshotVersion)
    return cachedSnapshot
  }
  if (res.snapshot && res.snapshotVersion) snapshotVersionTokens.set(res.snapshot, res.snapshotVersion)
  return res.snapshot ?? null
}

export type RoomConnectionRequestClass = 'get_room' | 'list_chat' | 'heartbeat'

export interface RoomConnectionOptions {
  roomId: string
  code: string
  session?: Pick<MultiplayerSession, 'playerId' | 'playerToken'>
  getCachedSnapshot?: () => MultiplayerSnapshot | null
  getIdleState?: () => { idle: boolean; idleForMs: number }
  onResume?: () => void
}

export interface RoomConnectionHandlers {
  onSnapshot: (snapshot: MultiplayerSnapshot) => void
  onChat?: (messages: MultiplayerChatMessage[], incoming: boolean) => void
  // A Durable Object room only (src/mpRoomTransport.ts), right before the same lines in onChat:
  // every line the room's socket holds. A line not among them is outside the available history,
  // whether it aged out or was removed. The legacy chat is read after a cursor and its connection
  // never calls this.
  onChatHistory?: (messages: MultiplayerChatMessage[]) => void
  onError?: (error: Error, requestClass: RoomConnectionRequestClass) => void | Promise<void>
  onRealtimeStatus?: (connected: boolean) => void
  // The legacy watcher reports invalidations but does not own chat history.
  onChatInvalidated?: () => void
}

// Plain functions, not methods: a caller keeps `dispose` alone as its cleanup.
export interface RoomConnection {
  refresh: () => void
  flushChat: () => void
  recover: () => void
  dispose: () => void
}

function compareChatCursors(a: MultiplayerChatCursor, b: MultiplayerChatCursor): number {
  const byTime = Date.parse(a.createdAt) - Date.parse(b.createdAt)
  return byTime || a.id.localeCompare(b.id)
}

export async function connectMultiplayerRoom(
  options: RoomConnectionOptions,
  handlers: RoomConnectionHandlers,
): Promise<RoomConnection> {
  // A Durable Object room: its socket pushes the room (no polling, no Realtime channel).
  if (mpRoomRoutes(options.code)) return (await import('./mpRoomTransport')).connectMpRoom(options, handlers)
  let disposed = false
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null
  let chatTimer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null
  let resumeTimer: ReturnType<typeof setTimeout> | null = null
  let roomInvalidationTimer: ReturnType<typeof setTimeout> | null = null
  let chatInvalidationTimer: ReturnType<typeof setTimeout> | null = null
  let resubscribeTimer: ReturnType<typeof setTimeout> | null = null
  let roomInvalidationPending = false
  let chatInvalidationPending = false
  let snapshotRefreshing = false
  let snapshotRefreshPending = false
  let chatRefreshing = false
  let chatRefreshPending = false
  let chatPendingIncoming = false
  let heartbeatRefreshing = false
  let snapshotErrors = 0
  let chatErrors = 0
  let roomGoneStreak = 0
  let realtimeConnected = false
  let currentSnapshot = options.getCachedSnapshot?.() ?? null
  let chatCursor: MultiplayerChatCursor | undefined
  let lastSnapshotSuccessAt = Number.NEGATIVE_INFINITY
  let lastChatSuccessAt = Number.NEGATIVE_INFINITY
  let lastHeartbeatSuccessAt = Number.NEGATIVE_INFINITY
  let resumeRequestedAt = Number.NEGATIVE_INFINITY
  let resubscribeAttempts = 0
  let everSubscribed = false
  let requestsSinceLastHeartbeat = 0
  const code = normalizeRoomCode(options.code)

  handlers.onRealtimeStatus?.(false)

  const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
  const clearTimer = (timer: ReturnType<typeof setTimeout> | null) => {
    if (timer) clearTimeout(timer)
  }
  const clearSnapshotTimer = () => {
    clearTimer(snapshotTimer)
    snapshotTimer = null
  }
  const clearChatTimer = () => {
    clearTimer(chatTimer)
    chatTimer = null
  }
  const clearHeartbeatTimer = () => {
    clearTimer(heartbeatTimer)
    heartbeatTimer = null
  }
  const reportError = async (error: Error, requestClass: RoomConnectionRequestClass) => {
    if (!disposed) await handlers.onError?.(error, requestClass)
  }
  const noteRequestSent = () => {
    requestsSinceLastHeartbeat = Math.min(Number.MAX_SAFE_INTEGER, requestsSinceLastHeartbeat + 1)
  }

  let disposeConnection = () => {
    disposed = true
    clearSnapshotTimer()
    clearChatTimer()
    clearHeartbeatTimer()
  }

  const nextSnapshotDelay = () => {
    const room = (options.getCachedSnapshot?.() ?? currentSnapshot)?.room ?? null
    const base = multiplayerSafetyPollBaseMs(realtimeConnected, hidden(), multiplayerRoomPhaseCritical(room))
    const backoff = Math.min(snapshotErrors, 3)
    const delay = multiplayerJitteredDelay(base * (2 ** backoff), MULTIPLAYER_POLLING.roomJitterMs)
    const deadlineDelay = hidden() ? null : multiplayerNextDeadlineDelayMs(room)
    const localDelay = deadlineDelay == null ? delay : Math.min(delay, deadlineDelay)
    return Math.max(localDelay, roomPollIntervalFloor(code))
  }

  const scheduleSnapshot = () => {
    if (disposed) return
    clearSnapshotTimer()
    snapshotTimer = setTimeout(() => { void refreshSnapshot() }, nextSnapshotDelay())
  }

  const refreshSnapshot = async (queueIfBusy = true, force = false) => {
    if (!force && hidden()) {
      scheduleSnapshot()
      return
    }
    if (snapshotRefreshing) {
      if (queueIfBusy) snapshotRefreshPending = true
      return
    }
    snapshotRefreshing = true
    try {
      do {
        snapshotRefreshPending = false
        try {
          const cachedSnapshot = options.getCachedSnapshot?.() ?? currentSnapshot
          noteRequestSent()
          const nextSnapshot = await refreshMultiplayerRoom(code, cachedSnapshot, options.session?.playerId)
          snapshotErrors = 0
          roomGoneStreak = 0
          lastSnapshotSuccessAt = Date.now()
          if (!disposed && nextSnapshot) {
            currentSnapshot = nextSnapshot
            if (nextSnapshot !== cachedSnapshot) handlers.onSnapshot(nextSnapshot)
          }
        } catch (value) {
          snapshotErrors += 1
          const error = value instanceof Error ? value : new Error(String(value))
          await reportError(error, 'get_room')
          if (error.message === 'room-not-found') {
            roomGoneStreak += 1
            const finished = (options.getCachedSnapshot?.() ?? currentSnapshot)?.room.status === 'finished'
            if (finished || roomGoneStreak >= ROOM_GONE_CONFIRMATION_POLLS) {
              setRealtimeConnected(false)
              disposeConnection()
            }
          } else {
            roomGoneStreak = 0
          }
        }
      } while (!disposed && (force || !hidden()) && snapshotRefreshPending)
    } finally {
      snapshotRefreshing = false
      scheduleSnapshot()
    }
  }

  const refreshIfVisible = () => {
    if (hidden()) {
      scheduleSnapshot()
      return
    }
    clearSnapshotTimer()
    void refreshSnapshot()
  }

  const rememberChatCursor = (cursor: MultiplayerChatCursor | undefined) => {
    if (!cursor?.id || !Number.isFinite(Date.parse(cursor.createdAt))) return
    if (!chatCursor || compareChatCursors(chatCursor, cursor) < 0) chatCursor = cursor
  }

  const rememberMessagesCursor = (messages: MultiplayerChatMessage[]) => {
    for (const message of messages) {
      rememberChatCursor({ id: message.id, createdAt: message.created_at })
    }
  }

  const scheduleChat = () => {
    if (disposed || !handlers.onChat) return
    const base = multiplayerSafetyPollBaseMs(realtimeConnected, hidden())
    const backoff = Math.min(chatErrors, 2)
    clearChatTimer()
    chatTimer = setTimeout(
      () => { void loadChat(true) },
      Math.max(
        multiplayerJitteredDelay(base * (2 ** backoff), MULTIPLAYER_POLLING.chatJitterMs),
        roomPollIntervalFloor(code),
      ),
    )
  }

  const loadChat = async (incoming: boolean, queueIfBusy = true) => {
    if (!handlers.onChat) return
    if (chatRefreshing) {
      if (queueIfBusy) {
        chatRefreshPending = true
        chatPendingIncoming ||= incoming
      }
      return
    }
    chatRefreshing = true
    let nextIncoming = incoming
    try {
      do {
        chatRefreshPending = false
        chatPendingIncoming = false
        const requestIncoming = nextIncoming
        noteRequestSent()
        const response = await multiplayerRequest('list_chat', options.session ? {
          code,
          playerId: options.session.playerId,
          playerToken: options.session.playerToken,
          ...(chatCursor ? { chatCursor } : {}),
        } : {
          code,
          ...(chatCursor ? { chatCursor } : {}),
        })
        if (!disposed && response.ok) {
          chatErrors = 0
          lastChatSuccessAt = Date.now()
          const messages = response.messages ?? []
          rememberMessagesCursor(messages)
          rememberChatCursor(response.chatCursor)
          handlers.onChat(messages, requestIncoming)
          if (response.chatHasMore) {
            chatRefreshPending = true
            chatPendingIncoming ||= requestIncoming
          }
        } else if (!disposed) {
          chatErrors += 1
          await reportError(new Error(response.error ?? 'chat-refresh-failed'), 'list_chat')
        }
        nextIncoming = chatPendingIncoming
      } while (!disposed && !hidden() && chatRefreshPending)
    } catch (value) {
      chatErrors += 1
      await reportError(value instanceof Error ? value : new Error(String(value)), 'list_chat')
    } finally {
      chatRefreshing = false
      scheduleChat()
    }
  }

  const flushChat = () => {
    if (!handlers.onChat) return
    clearChatTimer()
    void loadChat(true)
  }

  const scheduleHeartbeat = () => {
    if (disposed || !options.session) return
    const base = hidden()
      ? MULTIPLAYER_POLLING.heartbeatBackgroundMs
      : MULTIPLAYER_POLLING.heartbeatForegroundMs
    clearHeartbeatTimer()
    heartbeatTimer = setTimeout(
      () => { void sendHeartbeat() },
      multiplayerJitteredDelay(base, MULTIPLAYER_POLLING.heartbeatJitterMs),
    )
  }

  const sendHeartbeat = async () => {
    if (!options.session || heartbeatRefreshing) return
    heartbeatRefreshing = true
    try {
      const idleState = options.getIdleState?.() ?? { idle: false, idleForMs: 0 }
      noteRequestSent()
      const reportedRequestCount = Math.min(requestsSinceLastHeartbeat, 1_000_000)
      const response = await multiplayerRequest('heartbeat', {
        code,
        playerId: options.session.playerId,
        playerToken: options.session.playerToken,
        idle: idleState.idle,
        idleForMs: idleState.idle ? idleState.idleForMs : 0,
        clientRequestCount: reportedRequestCount,
      })
      if (!disposed && response.ok) {
        requestsSinceLastHeartbeat = Math.max(0, requestsSinceLastHeartbeat - reportedRequestCount)
        lastHeartbeatSuccessAt = Date.now()
      } else if (!disposed) {
        await reportError(new Error(response.error ?? 'heartbeat-failed'), 'heartbeat')
      }
    } catch (value) {
      await reportError(value instanceof Error ? value : new Error(String(value)), 'heartbeat')
    } finally {
      heartbeatRefreshing = false
      scheduleHeartbeat()
    }
  }

  const runResume = (force = false) => {
    resumeTimer = null
    if (disposed || (!force && hidden())) return
    options.onResume?.()
    if (resumeRequestedAt - lastSnapshotSuccessAt >= MULTIPLAYER_POLLING.resumeFreshnessMs) {
      clearSnapshotTimer()
      void refreshSnapshot(false, force)
    }
    if (handlers.onChat && resumeRequestedAt - lastChatSuccessAt >= MULTIPLAYER_POLLING.resumeFreshnessMs) {
      clearChatTimer()
      void loadChat(true, false)
    }
    if (options.session && resumeRequestedAt - lastHeartbeatSuccessAt >= MULTIPLAYER_POLLING.resumeFreshnessMs) {
      clearHeartbeatTimer()
      void sendHeartbeat()
    }
  }

  const resume = () => {
    if (disposed) return
    if (hidden()) {
      clearTimer(resumeTimer)
      resumeTimer = null
      scheduleSnapshot()
      scheduleChat()
      scheduleHeartbeat()
      return
    }
    resumeRequestedAt = Date.now()
    clearTimer(resumeTimer)
    resumeTimer = setTimeout(runResume, MULTIPLAYER_POLLING.resumeDebounceMs)
  }

  const chatInvalidation = () => {
    if (handlers.onChat) flushChat()
    else handlers.onChatInvalidated?.()
  }

  // The ready -> live transition emits a simulation-claim update followed by kickoff.
  // A 1.5s trailing debounce skips ~25 minutes at fast speed. Keep the normal budget
  // everywhere else; only coalesce kickoff notifications over a short window.
  const roomInvalidationCooldownMs = () =>
    (options.getCachedSnapshot?.() ?? currentSnapshot)?.room.status === 'ready' ? 250 : BROADCAST_INVALIDATION_COOLDOWN_MS

  const finishRoomInvalidationCooldown = () => {
    if (disposed) return
    if (!roomInvalidationPending) {
      roomInvalidationTimer = null
      return
    }
    roomInvalidationPending = false
    refreshIfVisible()
    roomInvalidationTimer = setTimeout(finishRoomInvalidationCooldown, roomInvalidationCooldownMs())
  }

  const invalidateRoom = () => {
    if (disposed) return
    if (roomInvalidationTimer) {
      roomInvalidationPending = true
      return
    }
    refreshIfVisible()
    roomInvalidationTimer = setTimeout(finishRoomInvalidationCooldown, roomInvalidationCooldownMs())
  }

  const finishChatInvalidationCooldown = () => {
    if (disposed) return
    if (!chatInvalidationPending) {
      chatInvalidationTimer = null
      return
    }
    chatInvalidationPending = false
    chatInvalidation()
    chatInvalidationTimer = setTimeout(finishChatInvalidationCooldown, BROADCAST_INVALIDATION_COOLDOWN_MS)
  }

  const invalidateChat = () => {
    if (disposed || (!handlers.onChat && !handlers.onChatInvalidated)) return
    if (chatInvalidationTimer) {
      chatInvalidationPending = true
      return
    }
    chatInvalidation()
    chatInvalidationTimer = setTimeout(finishChatInvalidationCooldown, BROADCAST_INVALIDATION_COOLDOWN_MS)
  }

  const setRealtimeConnected = (connected: boolean, forceReschedule = false) => {
    if (disposed) return
    const changed = realtimeConnected !== connected
    realtimeConnected = connected
    if (connected) snapshotErrors = 0
    if (changed) handlers.onRealtimeStatus?.(connected)
    if (changed || forceReschedule) {
      scheduleSnapshot()
      scheduleChat()
    }
  }

  void refreshSnapshot()
  if (handlers.onChat) void loadChat(false)
  if (options.session) void sendHeartbeat()

  const supabase = await getSupabase()
  let invalidationChannel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null

  const hasAuthSession = async (): Promise<boolean> => {
    if (!supabase) return false
    try {
      const { data } = await supabase.auth.getSession()
      return !!data.session?.user && !data.session.user.is_anonymous
    } catch {
      return false
    }
  }

  const clearResubscribeTimer = () => {
    clearTimer(resubscribeTimer)
    resubscribeTimer = null
  }

  const scheduleResubscribe = () => {
    if (disposed || !supabase || resubscribeTimer) return
    if (!everSubscribed && resubscribeAttempts >= RESUBSCRIBE_GIVE_UP_ATTEMPTS) {
      setRealtimeConnected(false)
      return
    }
    const delay = Math.min(RESUBSCRIBE_MAX_DELAY_MS, RESUBSCRIBE_BASE_DELAY_MS * (2 ** Math.min(resubscribeAttempts, 4)))
    resubscribeAttempts += 1
    resubscribeTimer = setTimeout(() => {
      resubscribeTimer = null
      void (async () => {
        if (disposed || !supabase) return
        const previous = invalidationChannel
        invalidationChannel = null
        if (previous) void supabase.removeChannel(previous)
        if (!(await hasAuthSession())) {
          setRealtimeConnected(false)
          return
        }
        try {
          await supabase.realtime.setAuth()
        } catch {
          // Polling covers the room until the next retry.
        }
        if (!disposed) openChannel()
      })()
    }, delay)
  }

  const openChannel = () => {
    if (disposed || !supabase) return
    const channel = supabase
      .channel(`multiplayer-room:${options.roomId}`, { config: { private: true } })
      .on('broadcast', { event: 'room_changed' }, invalidateRoom)
      .on('broadcast', { event: 'chat_changed' }, invalidateChat)
    invalidationChannel = channel
    channel.subscribe((status) => {
      if (disposed || invalidationChannel !== channel) return
      if (status === 'SUBSCRIBED') {
        everSubscribed = true
        resubscribeAttempts = 0
        clearResubscribeTimer()
        setRealtimeConnected(true)
        invalidateRoom()
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        setRealtimeConnected(false, true)
        scheduleResubscribe()
      }
    })
  }

  let realtimeRestarting = false
  const restartRealtime = async () => {
    if (disposed || !supabase || realtimeRestarting) return
    realtimeRestarting = true
    try {
      clearResubscribeTimer()
      const previous = invalidationChannel
      invalidationChannel = null
      if (previous) await supabase.removeChannel(previous)
      if (disposed) return
      setRealtimeConnected(false, true)
      if (!(await hasAuthSession())) {
        scheduleResubscribe()
        return
      }
      try {
        await supabase.realtime.setAuth()
      } catch {
        scheduleResubscribe()
        return
      }
      if (!disposed) openChannel()
    } finally {
      realtimeRestarting = false
    }
  }

  const recover = () => {
    resumeRequestedAt = Date.now()
    clearTimer(resumeTimer)
    runResume(true)
    void restartRealtime()
  }

  if (supabase && !disposed) {
    if (await hasAuthSession()) {
      try {
        await supabase.realtime.setAuth()
        if (!disposed) openChannel()
      } catch (value) {
        await reportError(value instanceof Error ? value : new Error(String(value)), 'get_room')
        setRealtimeConnected(false, true)
        scheduleResubscribe()
      }
    } else {
      setRealtimeConnected(false)
    }
  }

  if (!disposed && typeof window !== 'undefined') {
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
  }
  if (!disposed && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', resume)
  }

  const dispose = () => {
    disposed = true
    clearSnapshotTimer()
    clearChatTimer()
    clearHeartbeatTimer()
    clearTimer(resumeTimer)
    clearTimer(roomInvalidationTimer)
    clearTimer(chatInvalidationTimer)
    clearResubscribeTimer()
    resumeTimer = null
    roomInvalidationTimer = null
    chatInvalidationTimer = null
    roomInvalidationPending = false
    chatInvalidationPending = false
    if (invalidationChannel && supabase) {
      void supabase.removeChannel(invalidationChannel)
      invalidationChannel = null
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', resume)
    }
  }
  disposeConnection = dispose
  if (disposed) dispose()

  return { refresh: refreshIfVisible, flushChat, recover, dispose }
}

export async function watchMultiplayerRoom(
  roomId: string,
  code: string,
  onChange: (snapshot: MultiplayerSnapshot) => void,
  onError?: (error: Error) => void,
  getCachedSnapshot?: () => MultiplayerSnapshot | null,
  onChatChange?: () => void,
  onRealtimeStatusChange?: (connected: boolean) => void,
): Promise<() => void> {
  const connection = await connectMultiplayerRoom(
    { roomId, code, getCachedSnapshot },
    {
      onSnapshot: onChange,
      onError: (error) => onError?.(error),
      onChatInvalidated: onChatChange,
      onRealtimeStatus: onRealtimeStatusChange,
    },
  )
  return connection.dispose
}
