import { effectiveClubIdentity } from '../_shared/clubIdentity.ts'
import { canListPrivateMultiplayerRooms } from '../_shared/multiplayerRoomVisibility.ts'
import { canHostMultiplayerVisibility } from '../_shared/multiplayerPrivateRooms.ts'
import { multiplayerCreateLockAt, multiplayerCreateLockError } from '../_shared/multiplayerCreateLock.ts'
import { MULTIPLAYER_ROOM_CODE_ALPHABET, multiplayerCompetitionConfig, multiplayerHostNeedsMember, multiplayerRoomSizeAllowed } from '../_shared/multiplayerRoomCreate.ts'
import { multiplayerJoinLimitReached, multiplayerLiveRoomsOf, NO_LIVE_ROOMS, type MultiplayerLiveRooms } from '../_shared/multiplayerRoomLimits.ts'
import { membershipOf } from '../_shared/membership.ts'
import { leagueEngineVersionAtStart, leaguePlaysOnEngineVersion, storeAppShowsLeague, storeBinaryDeclaresLeague } from '../_shared/competitionLaunch.ts'
import { publicRoomGiftEvents, roomGiftAccountIds, roomGiftSeatNames } from '../_shared/roomGift.ts'
import type { HashedReplayPool } from '../_shared/replayPoolHash.ts'
// Live multiplayer room controller.
//
// Deploy:
//   supabase functions deploy multiplayer-room
//
// Players must have a Supabase account. The function also keeps a per-player room token so a signed-in
// user can reconnect to the same seat from local storage without exposing arbitrary table writes.
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { DEFAULT_ADMIN_EMAIL, isAdminEmail } from '../_shared/admin.ts'
import { updateChatBan } from '../_shared/chatBan.ts'
import { applyModeratorChatBan, chatModerationRole, chatModeratorIds } from '../_shared/chatModerators.ts'
import { applyModerationNameReset, nameResetKind } from '../_shared/moderationNameReset.ts'
import { isNameNotAllowed } from '../_shared/nameFilter.ts'
import { isProfaneDisplayName } from '../_shared/profanity.ts'
import {
  activeRoomSessionPlayer,
  assertRoomSessionPlayerActive,
  isQueueRoom,
  liveBroadcastExpired as roomSessionLiveBroadcastExpired,
  liveReadyExpired as roomSessionLiveReadyExpired,
  liveReadyInfo,
  loadRoomSession,
  multiplayerRoomTokenHash as tokenHash,
  playersWithEmbeddedPresence,
  playersWithRoomSessionFrames,
  resolveRoomSessionPlayer,
  roomEngineCompatible,
  settleRoomSession,
  snapshotNeedsCleanup,
  type LoadRoomSessionOptions,
  type RoomSession,
  type RoomSessionDb,
  type RoomSessionFrame,
} from '../_shared/multiplayerRoomSession.ts'
import {
  beatMultiplayerPresence,
  listPublicMultiplayerRooms,
  recordMultiplayerDraftProgress,
  sendMultiplayerChat,
  type MultiplayerWriteRpcAdapter,
} from '../_shared/multiplayerWriteRpcs.ts'
import { multiplayerMinPollIntervalMs } from '../_shared/multiplayerPollCadence.ts'
import {
  multiplayerHeadToHeadRows,
  type MultiplayerHeadToHeadLiveState,
  type MultiplayerHeadToHeadPlayer,
} from '../_shared/multiplayerHeadToHead.ts'
import { int, record, stat, text, textArray, type Row } from '../_shared/rowValues.ts'
import {
  buildMultiplayerResultRows,
  cleanDisplayName,
  cleanName,
  multiplayerResultEngineAccepted,
  normalizeCode,
  resultHumanPlayers,
  roomDailyChallenge,
  roomSettings,
  validCompetition,
  validVisibility,
  type Competition,
  type MultiplayerResultRows,
} from '../_shared/multiplayerResultRows.ts'
import { settlementPayload } from '../_shared/mpSettlement/compute.ts'
import { MP_STANDINGS_WRITE, standingsWriteMode } from '../_shared/mpSettlement/flag.ts'
import { settlementSql } from '../_shared/mpSettlement/postgres.ts'
import { settleRoom, type SettleResult, type SettlementWriteMode } from '../_shared/mpSettlement/writer.ts'
import {
  multiplayerDailyAttemptLimit,
  multiplayerDailyChallenge,
  isMultiplayerDailyWindowOpen,
} from '../_shared/multiplayerDaily.ts'
import {
  QUICK_PLAY_LOBBY_OPENING_MS,
  QUICK_PLAY_LOBBY_READ_LIMIT,
  QUICK_PLAY_PATRON_SEATS,
  quickPlayFormingLobby,
  quickPlayHasSeatFor,
  quickPlayLobbyOrder,
  quickPlayRoomCompetition,
  quickPlaySeatIsHeld,
  quickPlaySettings,
  quickPlaySlot,
  roomQuickPlay,
  type QuickPlayLobby,
  type QuickPlaySlot,
} from '../_shared/multiplayerQuickPlay.ts'
import { quickPlayIsLive, quickPlayStartsAtStamp } from '../_shared/multiplayerQuickPlayLaunch.ts'
import { QUICK_PLAY_LOBBY_CHAIN_STEPS, quickPlayLobbyCode } from '../_shared/multiplayerQuickPlayLobbyCode.ts'
import {
  engineScheduleStamp,
  liveEngineVersion,
  refreshEngineSchedule,
  responseEngineVersion,
  type EngineScheduleRpc,
} from '../_shared/engineSchedule.ts'
// @deno-types="../_shared/engineBundle.d.ts"
import {
  ENGINE_FINGERPRINT,
  ENGINE_VERSION,
  PREVIOUS_ENGINE_VERSION,
  isSupportedEngineVersion,
  MULTIPLAYER_ASSIST_ROWS_MAX,
  MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS,
  MULTIPLAYER_SCORER_ROWS_MAX,
  buildAuthoritativeMultiplayerAutoDrafts,
  buildAuthoritativeMultiplayerLiveRound,
  multiplayerRolloutFingerprintCompatible,
  type ReplayPoolData,
  sanitizeDraftTraceOps,
  verifyMultiplayerDraftTrace,
} from '../_shared/engineBundle.mjs'
import { simulateLiveRound, type LiveRoundEngine } from '../_shared/multiplayerLiveRound.ts'
import { checkConfirmDraft, type ConfirmDraftEngine } from '../_shared/multiplayerConfirmDraft.ts'
import { multiplayerDraftSweepAfterMs } from '../_shared/multiplayerDraftDeadline.ts'
import {
  averageFromXI,
  buildAutoDraftsWithStarsFallback,
  cleanAutoDrafts,
  cleanDisplayNames,
  multiplayerReplayPoolGroup,
  multiplayerReplayPoolPath,
  readReplayPoolFile,
  safeXI,
} from '../_shared/multiplayerAutoDrafts.ts'
import { LEGACY_CATALOG_REVISION, POSITION_CATALOG_REVISION } from '../_shared/catalogRevision.ts'
import { catalogPoolRef, hasCatalogProtocol, isKnownCatalogRevision, roomCatalogPoolRef, type CatalogPoolRef } from '../_shared/catalogReplayPool.ts'
import { allocatedCatalogRevision } from '../_shared/catalogAllocation.ts'
import {
  QUICK_PLAY_ADMISSION_KEY,
  QUICK_PLAY_ADMISSION_RETRIES,
  QUICK_PLAY_CATALOG_POLICY_SELECT,
  QUICK_PLAY_CATALOG_POLICY_TABLE,
  QUICK_PLAY_OBJECT_UNAVAILABLE,
  quickPlayAdmissionMoved,
  quickPlayAdmissionPlan,
  quickPlayAdmissionRefused,
  quickPlayAdmissionWord,
  quickPlayCatalogPolicy,
  readableCatalogRevisions,
} from '../_shared/multiplayerQuickPlayAdmission.ts'
import { NEW_ROOM_CATALOG_REVISIONS } from '../../../src/data/catalogAdmission.ts'
import {
  ACCEPTED_CLIENT_BUILD_IDS,
  CLIENT_BUILD_ID,
  CLIENT_BUILD_STALE_ERROR,
  clientBuildAllowsAction,
} from '../../../src/clientBuild.ts'
import {
  LIVE_DRAFT_VERSION,
  isLiveDraftRoom,
  liveDraftAwareDraftTimeoutMs,
  liveDraftHumanCap,
  liveDraftLobbyTimeoutMs,
} from '../../../src/multiplayerLiveDraft.ts'
import {
  flagLiveDraftSummaries,
  flagWeekendRotationSummaries,
  forceFinishLiveDraft,
  handleLiveDraftAct,
  handleLiveDraftState,
  initLiveDraft,
  liveDraftCsprng,
  type LiveDraftDb,
  weekendSummaryRoomIds,
} from '../_shared/multiplayerLiveDraft.ts'
import { liveDraftStarSquadIds } from '../../../src/multiplayerLiveDraftStars.ts'
import {
  drawWeekendRotation,
  weekendRotationOf,
  type WeekendRotation,
} from '../../../src/weekendRotation.ts'
import { MP_AWARDS_ON_REQUEST, awardsOnRequestEnabled } from '../_shared/multiplayerAwardsFlag.ts'
import { createIsolateTtlCache } from '../_shared/isolateCache.ts'
import {
  MULTIPLAYER_SEAT_CLAIM_ACTIONS,
  countingFetch,
  emptyRequestCounts,
  logAction,
  logClientBuildId,
  multiplayerRequestLog,
  type MultiplayerRequestCounts,
} from '../_shared/multiplayerRequestLog.ts'
import { errorMessage } from '../_shared/errorLabel.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Max-Age': '600',
}

// Whether this function replays the move of a signed player in a draft trace (`['s', from, to]`,
// "drag to swap"). Asked of the engine bundle the function was deployed with, not written down: a
// deploy with a bundle from before the op says nothing, and the client then offers no move
// (src/draftTraceSwaps.ts).
const DRAFT_TRACE_SWAP = sanitizeDraftTraceOps([['s', 0, 1]]) !== null

const json = (body: unknown, status = 200, engineFingerprint = ENGINE_FINGERPRINT, engineVersion = responseEngineVersion()) => {
  // Clients use this sample to correct a wrong device clock.
  //
  // engineVersion/engineFingerprint ride along for free on the same stamp: every route and the
  // top-level catch return through here, so a client learns the server's engine identity from the
  // lobby listing onwards — before a draft, not after one is thrown away. Note this is the
  // top-level stamp; live_state carries its own nested engineVersion, which is a different thing.
  const prototype = body !== null && typeof body === 'object' ? Object.getPrototypeOf(body) : null
  const stamped = body !== null
    && typeof body === 'object'
    && !Array.isArray(body)
    && (prototype === Object.prototype || prototype === null)
    ? {
        ...body,
        serverTime: new Date().toISOString(),
        // The version of the room the answer is about, else the version live now, which is
        // PREVIOUS_ENGINE_VERSION until ENGINE_VERSION starts (responseEngineVersion). A client of
        // the previous build reads its own version until then; after, it reads its own version in
        // the room it is still playing and an update everywhere else.
        engineVersion,
        engineSchedule: engineScheduleStamp(),
        // "Jogar agora": when the queue opens. A client offers it only after an answer with this
        // field, so the clients of a server without the queue show nothing (multiplayerQuickPlayLaunch.ts).
        quickPlayStartsAt: quickPlayStartsAtStamp(),
        // "Drag to swap" in a room's draft: a client records a move in its trace only after an
        // answer with this field, so a server that would refuse the trace is never sent one.
        ...(DRAFT_TRACE_SWAP ? { draftTraceSwap: 1 } : {}),
        engineFingerprint,
        clientBuildId: CLIENT_BUILD_ID,
        // The client checks its own build against this list, with the same rule the gate uses.
        acceptedClientBuildIds: ACCEPTED_CLIENT_BUILD_IDS,
      }
    : body
  return new Response(JSON.stringify(stamped), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

function engineScheduleDb(admin: AdminClient): EngineScheduleRpc {
  return { rpc: (fn, args) => admin.rpc(fn, args) }
}

function rolloutResponseFingerprint(body: Row): string {
  const clientFingerprint = text(body.engineFingerprint)
  if (clientFingerprint === ENGINE_FINGERPRINT) return ENGINE_FINGERPRINT
  if (multiplayerRolloutFingerprintCompatible(clientFingerprint)) return clientFingerprint
  // The immediately previous client did not send its identity. Reporting its known-compatible
  // fingerprint keeps that build operational while the function rolls out first.
  if (!clientFingerprint) return MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS[0] ?? ENGINE_FINGERPRINT
  return ENGINE_FINGERPRINT
}


function rejectStaleClientBuild(action: string | null, body: Row): Response | null {
  if (clientBuildAllowsAction(action, body.clientBuildId)) return null
  // This is operational evidence for legitimate stale tabs, not proof against a malicious client:
  // the request field can be spoofed, so all result-affecting validation remains authoritative.
  // Same rules as the `mp-request` line: no room code or player id, and the request fields go
  // through the log allow-lists, so a hostile body cannot write free text here.
  console.warn('[multiplayer-room] client build rejected', JSON.stringify({
    error: CLIENT_BUILD_STALE_ERROR,
    action: logAction(action),
    expectedClientBuildId: CLIENT_BUILD_ID,
    receivedClientBuildId: logClientBuildId(body.clientBuildId),
  }))
  return json({ ok: false, error: CLIENT_BUILD_STALE_ERROR }, 409)
}

type MultiplayerDatabase = {
  public: {
    Tables: {
      profiles: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_rooms: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_players: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_presence: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_chat_messages: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_chat_bans: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_chat_reports: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_chat_moderators: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_results: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_head_to_head_matches: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_daily_attempts: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_medal_awards: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_medal_loadouts: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_live_drafts: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
      multiplayer_quick_play_entries: { Row: Row; Insert: Row; Update: Row; Relationships: [] }
    }
    Views: Record<string, never>
    Functions: {
      admin_reset_display_name: { Args: { p_user_id: string; p_actor_id: string }; Returns: string }
      multiplayer_chat_moderator_ban: {
        Args: {
          p_actor_user_id: string
          p_admin_email: string
          p_room_id: string
          p_target_player_id: string
          p_ban_hours: number | null
          p_ban_permanent: boolean
          p_unban: boolean
          p_reason: string | null
          p_now: string
        }
        Returns: Row
      }
      // multiplayer_engine_v8: the start of ENGINE_VERSION (season 7), read by _shared/engineSchedule.ts.
      engine_version_starts_at: { Args: { p_engine_version: number }; Returns: string | null }
      // 0250: the rooms of the account in the Durable Object runtime (directoryLiveRooms).
      mp_room_live_rooms: { Args: { p_user_id: string; p_code: string | null }; Returns: Row[] }
      multiplayer_room_player_medals: {
        Args: { p_user_id: string }
        Returns: {
          id: string
          medal_key: string
          season_key: string
          final_rank: number | null
          awarded_at: string
          equipped: boolean
          source_season_number: number | null
        }[]
      }
      // p_rotation (0173) is the server-side draw of a new room. Without it the 0162 overload runs.
      enter_weekend_league: { Args: { p_user_id: string; p_display_name: string; p_token_hash: string; p_is_member: boolean; p_is_admin: boolean; p_engine_version: number; p_live_draft: boolean; p_groups: boolean; p_rotation?: WeekendRotation }; Returns: Row }
      weekend_league_ranking: { Args: { p_event_id: string }; Returns: Row[] }
      weekend_league_ranking_cached: { Args: { p_event_id: string }; Returns: Row[] }
      settle_weekend_league: { Args: { p_event_id: string }; Returns: boolean }
      claim_multiplayer_room_seat: {
        Args: {
          p_room_id: string
          p_auth_user_id: string
          p_display_name: string
          p_formation_id: string
          p_guest_token_hash: string
          p_is_member: boolean
          p_is_admin: boolean
          p_now: string
          // 0264: the catalog revisions the app of the request reads. Without it the 0075 call runs.
          p_catalog_revisions?: string[]
        }
        Returns: Row[]
      }
      merge_multiplayer_live_ready: {
        Args: { p_room_id: string; p_expected_round: number; p_ready_player_ids: string[] }
        Returns: Row[]
      }
      reconcile_multiplayer_room_presence: {
        Args: {
          p_room_id: string
          p_stale_cutoff: string
          p_lobby_ready_cutoff: string
          p_now: string
          p_leave_player_id: string | null
        }
        Returns: Row[]
      }
      complete_multiplayer_draft_initialization: {
        Args: { p_room_id: string; p_claim_token: string; p_now: string }
        Returns: Row[]
      }
      rollback_multiplayer_draft_initialization: {
        Args: { p_room_id: string; p_claim_token: string; p_original_settings: Row; p_now: string }
        Returns: boolean
      }
      finalize_expired_multiplayer_draft: {
        Args: { p_room_id: string; p_started_at: string; p_now: string }
        Returns: Row[]
      }
      consume_multiplayer_user_budget: {
        Args: { p_user_id: string; p_now: string; p_limit: number }
        Returns: Row[]
      }
      commit_multiplayer_live_draft_xis: {
        Args: { p_room_id: string; p_started_at: string; p_entries: Row[]; p_now: string }
        Returns: Row
      }
      commit_multiplayer_draft_confirmation: {
        Args: {
          p_room_id: string
          p_player_id: string
          p_user_id: string
          p_started_at: string
          p_xi: Row[]
          p_average: number
          p_now: string
        }
        Returns: Row[]
      }
      multiplayer_ranking_totals_for_users: {
        Args: { user_ids: string[] }
        Returns: Row[]
      }
      multiplayer_ranking_totals_for_users_at: {
        Args: { user_ids: string[]; season_at: string }
        Returns: Row[]
      }
      reserve_multiplayer_daily_attempt: {
        Args: { p_challenge_key: string; p_challenge_date: string; p_room_id: string; p_user_id: string; p_attempt_limit: number }
        Returns: number
      }
      award_multiplayer_daily_arena_champions: {
        Args: { p_through_date?: string }
        Returns: number
      }
      award_multiplayer_season_rewards: {
        Args: Record<string, never>
        Returns: number
      }
      award_multiplayer_arena_season_rewards: {
        Args: Record<string, never>
        Returns: number
      }
      record_multiplayer_draft_progress: {
        Args: {
          p_room_id: string
          p_player_id: string
          p_token_hash: string
          p_picks_count: number
          p_draft_ops: Row[] | null
          p_expected_engine_version: number
          p_user_id: string
          p_now: string
          p_budget_limit: number
        }
        Returns: Row
      }
      multiplayer_presence_beat: {
        Args: {
          p_room_id: string
          p_player_id: string
          p_token_hash: string
          p_idle: boolean
          p_idle_for_ms: number
          p_now: string
          p_user_id: string
          p_client_request_count: number
          p_budget_limit: number
        }
        Returns: Row
      }
      multiplayer_chat_send: {
        Args: {
          p_room_id: string
          p_player_id: string
          p_token_hash: string
          p_body: string
          p_client_message_id: string | null
          p_now: string
          p_user_id: string
          p_budget_limit: number
        }
        Returns: Row
      }
      list_public_multiplayer_rooms: {
        Args: { p_now: string }
        Returns: Row
      }
    }
    Enums: Record<string, never>
    CompositeTypes: Record<string, never>
  }
}
type AdminClient = SupabaseClient<MultiplayerDatabase>
type AuthedUser = { id: string; email?: string | null; isAnonymous?: boolean }
type ChatCursor = { id: string; createdAt: string }


const ROOM_ALPHABET = MULTIPLAYER_ROOM_CODE_ALPHABET
const PRESENCE_TIMEOUT_MS = 3 * 60 * 1000
const LOBBY_READY_PRESENCE_MS = 90 * 1000
const IDLE_EVICTION_MS = 10 * 60 * 1000 // An AFK viewer keeps their seat; only a long-abandoned tab frees it.
const DEFAULT_LOBBY_TIMEOUT_MS = 5 * 60 * 1000
const DEFAULT_DRAFT_TIMEOUT_MS = 3 * 60 * 1000
const DEFAULT_ROUND_START_TIMEOUT_MS = 20 * 1000
const DEFAULT_ROUND_READY_TIMEOUT_MS = 20 * 1000
const ABANDONED_ROOM_MS = durationEnv('MULTIPLAYER_ABANDONED_ROOM_MS', 6 * 60 * 60 * 1000)
const HOST_RETURN_GRACE_MS = 2 * 60 * 1000
const ROOM_SNAPSHOT_CACHE_TTL_MS = 1500
const PUBLIC_LIST_CACHE_TTL_MS = 5000
const CHAT_HISTORY_LIMIT = 50
const CHAT_REPORT_CONTEXT_LIMIT = 20
const CHAT_REPORT_RATE_LIMIT_MAX = 10
const CHAT_REPORT_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000
const CHAT_REPORT_REASONS = new Set(['hate', 'harassment', 'spam', 'impersonation', 'other'])
const SNAPSHOT_ROOM_SELECT = 'id,code,visibility,competition,league,mode,capacity,status,seed,engine_version,host_player_id,current_round,live_state,settings,created_at,updated_at,started_at,replay_pool_hash'
const SNAPSHOT_PLAYER_SELECT = 'id,room_id,slot_number,display_name,display_names,formation_id,draft_status,picks_count,average,xi,confirmed_at,joined_at,last_seen_at,is_cpu,is_member,is_admin,auth_user_id,draft_ops'
// live_created_at..live_hold: the timer of the broadcast (liveBroadcastTiming). live_ready..
// live_champion: the live_state fields of the ready merge, so a poll can tell from the lean read
// whether the round's ready window has work for the settle path (liveReadyMergeHasWork).
const SNAPSHOT_VERSION_ROOM_SELECT = 'id,code,visibility,competition,league,mode,capacity,status,seed,engine_version,host_player_id,current_round,live_created_at:live_state->>createdAt,live_speed:live_state->>speed,live_duration:live_state->duration,live_hold:live_state->holdMs,live_ready:live_state->readyPlayerIds,live_advancing:live_state->advancingPlayerIds,live_eliminated:live_state->eliminatedPlayerIds,live_complete:live_state->tournamentComplete,live_champion:live_state->>championPlayerId,settings,created_at,updated_at,started_at,replay_pool_hash'
const SNAPSHOT_VERSION_PLAYER_SELECT = 'id,room_id,slot_number,display_name,formation_id,draft_status,average,confirmed_at,joined_at,last_seen_at,is_cpu,is_member,is_admin,auth_user_id'
const PLAYER_PRESENCE_SELECT = 'presence:multiplayer_presence!multiplayer_presence_player_id_fkey(last_seen_at,idle,updated_at)'
// A lean session (loadAdminRoomSession with lean: true) reads the room without live_state, xi and
// draft_ops (up to 180 kB in a 48-seat room), and the seats with the token hash that proves a seat.
// For actions that only need the room id, its status and settings and the caller's seat.
const SESSION_LEAN_PLAYER_SELECT = `${SNAPSHOT_VERSION_PLAYER_SELECT},guest_token_hash`
// Live draft requests read only the columns needed for the seat check, catalog validation,
// XI commit and response version.
const LIVE_DRAFT_ROOM_SELECT = 'id,code,competition,status,settings,started_at,capacity,engine_version,replay_pool_hash'
const LIVE_DRAFT_PLAYER_SELECT = 'id,room_id,slot_number,draft_status,is_cpu,auth_user_id,guest_token_hash'
const LIVE_DRAFT_SELECT = 'room_id,version,core,state'
const LIVE_DRAFT_HEAVY_SELECT = 'room_id,version,core,state,heavy'
const DEFAULT_LIVE_TICK_MS = { normal: 240, fast: 60 } as const
const MIN_MULTIPLAYER_HUMANS = 2
const DEFAULT_FORMATION_ID = '4-3-3'
// Must track FORMATIONS in src/engine/formations.ts — a formation missing here is silently
// rewritten to the default, which players experience as "my formation doesn't stick".
const VALID_FORMATION_IDS = new Set(['4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4', '4-3-2-1', '5-3-2', '5-4-1', '3-4-3'])
const CPU_TOKEN_PREFIX = 'cpu:'
const REPLAY_POOLS_BUCKET = 'replay-pools'
const PUBLIC_SPECTATOR_REQUESTS_PER_MINUTE = 300
const PUBLIC_SPECTATOR_WINDOW_MAX_KEYS = 5000
const MULTIPLAYER_POLL_FLOOR_MULTIPLIER = multiplierEnv('MULTIPLAYER_POLL_FLOOR_MULTIPLIER', 1)
const MULTIPLAYER_USER_BUDGET_PER_MINUTE = integerEnv('MULTIPLAYER_USER_BUDGET_PER_MINUTE', 240)
let lastSpectatorWindowPruneAt = 0
let publicListCache: { expiresAt: number; value: Row } | null = null
const roomSnapshotCache = new Map<string, { expiresAt: number; value: { room: Row; players: Row[] } }>()
const multiplayerReplayPoolCache = new Map<string, Promise<HashedReplayPool<ReplayPoolData> | null>>()
const publicSpectatorWindows = new Map<string, { startedAt: number; count: number }>()
// weekend_status is the same for every caller. Each isolate serves it from memory for 15 s.
const WEEKEND_STATUS_CACHE_MS = 15_000
const weekendStatusCache = createIsolateTtlCache<Awaited<ReturnType<typeof weekendStatus>>>(WEEKEND_STATUS_CACHE_MS)
// The version each room plays, by room code, taken from the room reads the requests already make
// (rememberRoomEngineVersion). A room never changes version, so an entry does not expire; a read
// of the same code replaces it.
const ROOM_ENGINE_VERSIONS_MAX_KEYS = 5000
const roomEngineVersions = new Map<string, number>()
// Per-request API call counts for the `mp-request` log line. Keyed by the request, so helpers that
// only receive `req` (requireUser) count their GoTrue calls too.
const requestCounts = new WeakMap<Request, MultiplayerRequestCounts>()

function rememberRoomEngineVersion(room: Row): void {
  const code = normalizeCode(room.code)
  const version = int(room.engine_version)
  if (!code || version === null || roomEngineVersions.get(code) === version) return
  if (!roomEngineVersions.has(code) && roomEngineVersions.size >= ROOM_ENGINE_VERSIONS_MAX_KEYS) {
    const oldest = roomEngineVersions.keys().next()
    if (!oldest.done) roomEngineVersions.delete(oldest.value)
  }
  roomEngineVersions.set(code, version)
}

// The version of the room an answer is about: the room it returns, else the room the request
// names. Null when the answer is about no room, or about a room this instance did not read.
// The code comes from the request as the client sent it, before any seat is proved. That is fine
// for this use only: it picks the `engineVersion` stamp of the answer, a notice the client reads
// to ask for an update. The server decides nothing by this value: what a room plays is always the
// engine_version of the row the request read (roomEngineCompatible).
function answeredRoomEngineVersion(body: Row, response: Row): number | null {
  const returned = int(record(record(response.snapshot).room).engine_version)
  if (returned !== null) return returned
  const code = normalizeCode(body.code)
  return code ? roomEngineVersions.get(code) ?? null : null
}

function cleanReportReasonDetail(v: unknown): string | null {
  if (typeof v !== 'string') return null
  return v.replace(/\s+/g, ' ').trim().slice(0, 120).trim() || null
}

function spectatorWindowAllowed(key: string, now = Date.now()): boolean {
  if (now - lastSpectatorWindowPruneAt >= 60_000) {
    lastSpectatorWindowPruneAt = now
    for (const [windowKey, window] of publicSpectatorWindows) {
      if (now - window.startedAt >= 60_000) publicSpectatorWindows.delete(windowKey)
    }
  }
  const current = publicSpectatorWindows.get(key)
  if (!current || now - current.startedAt >= 60_000) {
    if (!current && publicSpectatorWindows.size >= PUBLIC_SPECTATOR_WINDOW_MAX_KEYS) {
      // Fail open: a saturated window map (attack or organic spike) must throttle nobody new —
      // denying fresh keys would lock every new visitor out of the room APIs.
      console.error('[multiplayer-room] spectator window map full, failing open')
      return true
    }
    publicSpectatorWindows.set(key, { startedAt: now, count: 1 })
    return true
  }
  current.count++
  return current.count <= PUBLIC_SPECTATOR_REQUESTS_PER_MINUTE
}

function publicSpectatorAllowed(req: Request, now = Date.now()): boolean {
  const key = req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'
  return spectatorWindowAllowed(`ip:${key}`, now)
}

// Shared IPs (CGNAT, campus networks) can exhaust the per-IP bucket with honest traffic. When
// that happens, a signed-in caller falls back to a generous per-user window instead of being
// denied with the neighbours. requireUser verifies the JWT (no forgeable keys for anonymous
// scrapers) and only runs on the already-exhausted-IP path, so the common case stays cheap.
async function spectatorRequestAllowed(req: Request, now = Date.now()): Promise<boolean> {
  if (publicSpectatorAllowed(req, now)) return true
  try {
    const user = await requireUser(req)
    return spectatorWindowAllowed(`user:${user.id}`, now)
  } catch {
    return false
  }
}

function supportsCatalogRevision(body: Row, revision: string): boolean {
  // Protocol 1 alone only guarantees that the client can report an unknown pin. The exact
  // revision promises this reader, immutable pool manifest and rules, not a particular build.
  // A client of the release of B names only B in `catalogRevisionCapability`; a later client also
  // lists every revision it reads in `catalogRevisionCapabilities` (and keeps B in the old field).
  if (!hasCatalogProtocol(body.catalogRevisionProtocol)) return false
  if (revision === POSITION_CATALOG_REVISION && body.catalogRevisionCapability === POSITION_CATALOG_REVISION) return true
  return Array.isArray(body.catalogRevisionCapabilities) && body.catalogRevisionCapabilities.includes(revision)
}

function roomCatalog(room: Row, group: string): CatalogPoolRef | null {
  const { catalogAdmission, catalogRevision } = roomSettings(room)
  if (room.status === 'lobby') {
    if (catalogRevision === undefined) {
      return catalogPoolRef(group, catalogAdmission === undefined ? LEGACY_CATALOG_REVISION : catalogAdmission)
    }
    // 0106 reopens an expired kickoff without clearing its pin or digest. Older writers removed
    // the admission at claim time, so a surviving pin must still be honored, not treated as A.
    if (catalogAdmission !== undefined && catalogAdmission !== catalogRevision) return null
  }
  return roomCatalogPoolRef(group, catalogRevision, room.replay_pool_hash)
}

// Capability checks use the same lobby identity as the pool reader (including a recovered pin).
// An absent admission and pin retain historical behaviour, including a fresh lobby on A.
function roomCatalogRevisionSetting(room: Row): unknown {
  const { catalogAdmission, catalogRevision } = roomSettings(room)
  return room.status === 'lobby' && catalogAdmission !== undefined ? catalogAdmission : catalogRevision
}

// Who may act in a room of a catalog: a reader of that revision. It never chooses or rewrites the
// revision, and it reads no pool, so it also holds where the catalog cannot be read right now.
function requireRoomCatalogReader(room: Row, body: Row) {
  const revision = roomCatalogRevisionSetting(room)
  if (revision === undefined || revision === LEGACY_CATALOG_REVISION) return
  if (isKnownCatalogRevision(revision)) {
    if (!supportsCatalogRevision(body, revision)) throw new Error('app-update-required')
    return
  }
  // A revision this function does not know: a client that reports pins reads it as unknown.
  if (!hasCatalogProtocol(body.catalogRevisionProtocol)) throw new Error('app-update-required')
}

// A draft step (start, seat in a lobby, progress, confirmation, live draft act) acts on the
// catalog of the room, so this function must read that exact catalog: the explicit revision is one
// it knows and the hash pinned at the start is that revision's digest here. Otherwise it refuses
// with `catalog-pool-unavailable` before any write: the pin, the hash, the stored ops and the seat
// stay as they are, nothing is drafted, verified or scored on another catalog, and the same request
// passes again once a function with that reader is back (docs/league-positions-rollout.md). A room
// without an explicit pin keeps its historical indeterminate verification. A ready, live or
// finished room needs no draft and never comes here.
function requireRoomDraftCatalog(room: Row, body: Row) {
  requireRoomCatalogReader(room, body)
  const revision = roomCatalogRevisionSetting(room)
  if (revision === undefined) return
  const group = multiplayerReplayPoolGroup(room.competition)
  const engineVersion = int(room.engine_version) ?? ENGINE_VERSION
  const known = isKnownCatalogRevision(revision)
  if (known && engineVersion === 8 && group && roomCatalog(room, group)) return
  // Failure paths leave evidence (AGENTS.md): which room, which pin, and why it cannot be read.
  console.warn('[multiplayer-room] catalog-pool-unavailable', JSON.stringify({
    code: text(room.code),
    status: text(room.status),
    revision: typeof revision === 'string' ? revision : null,
    reason: !known ? 'unknown-revision' : engineVersion !== 8 || !group ? 'not-a-catalog-room' : 'hash-not-in-manifest',
  }))
  throw new Error('catalog-pool-unavailable')
}

// Taking a seat in a lobby leads to its draft, so it needs the lobby's catalog. Reclaiming a seat in
// a started room does not: the seat, its draft state and a ready, live or finished match stay
// reachable while the catalog cannot be read, and each draft step checks for itself.
function requireRoomJoinCatalog(room: Row, body: Row) {
  if (room.status === 'lobby') requireRoomDraftCatalog(room, body)
  else requireRoomCatalogReader(room, body)
}

async function fetchMultiplayerReplayPool(admin: AdminClient, group: string, engineVersion: number, ref: CatalogPoolRef | null): Promise<HashedReplayPool<ReplayPoolData> | null> {
  const bucket = admin.storage.from(REPLAY_POOLS_BUCKET)
  const alias = multiplayerReplayPoolPath(group, engineVersion)
  const path = ref?.path ?? alias
  const fetched = await bucket.download(path)
  // The frozen v8 alias still serves old clients and functions. It can supply A during the
  // compatibility rollout, but only if it matches A's digest, never as a B fallback.
  const legacyAlias = ref?.revision === LEGACY_CATALOG_REVISION && fetched.error
  const { data, error } = legacyAlias ? await bucket.download(alias) : fetched
  if (error || !data) {
    console.warn('[multiplayer-room] replay pool unavailable', path, error?.message)
    return null
  }
  try {
    const body = await data.text()
    const pool = await readReplayPoolFile(body, group, engineVersion, ref !== null)
    if (ref && pool?.contentHash !== ref.contentHash) {
      console.warn('[multiplayer-room] replay pool identity mismatch', path)
      return null
    }
    return pool
  } catch {
    return null
  }
}

function multiplayerReplayPool(admin: AdminClient, room: Row, ref?: CatalogPoolRef | null): Promise<HashedReplayPool<ReplayPoolData> | null> {
  const group = multiplayerReplayPoolGroup(room.competition)
  const engineVersion = int(room.engine_version) ?? ENGINE_VERSION
  if (!group || !isSupportedEngineVersion(engineVersion)) return Promise.resolve(null)
  const selected = engineVersion === 8 ? ref === undefined ? roomCatalog(room, group) : ref : null
  if (engineVersion === 8 && !selected) return Promise.resolve(null)
  const key = selected?.path ?? multiplayerReplayPoolPath(group, engineVersion)
  let cached = multiplayerReplayPoolCache.get(key)
  if (!cached) {
    cached = fetchMultiplayerReplayPool(admin, group, engineVersion, selected).then(
      (pool) => {
        if (!pool) multiplayerReplayPoolCache.delete(key)
        return pool
      },
      (error) => {
        multiplayerReplayPoolCache.delete(key)
        throw error
      },
    )
    multiplayerReplayPoolCache.set(key, cached)
  }
  return cached
}

type SeatClaim = {
  p_room_id: string
  p_auth_user_id: string
  p_display_name: string
  p_formation_id: string
  p_guest_token_hash: string
  p_is_member: boolean
  p_is_admin: boolean
  p_now: string
}

// Every seat of a lobby is taken here: the claim of 0075 with the catalog revisions the app of the
// request reads (0264). Under the lock of the room, a lobby of the queue born on a revision after A
// gives a seat only to an app that reads it ('app-update-required'), so the rule holds whatever
// this function read a moment before. Against a database without 0264 (the migration is applied
// first; this is for a rollback of it) the claim of 0075 answers, as it did.
async function claimRoomSeat(admin: AdminClient, body: Row, claim: SeatClaim) {
  const result = await admin.rpc('claim_multiplayer_room_seat', { ...claim, p_catalog_revisions: readableCatalogRevisions(body) }).single()
  if (result.error?.code !== 'PGRST202') return result
  console.warn('[multiplayer-room] seat claim without the catalog argument', JSON.stringify({ reason: 'function-not-found' }))
  return await admin.rpc('claim_multiplayer_room_seat', claim).single()
}

type QuickPlayCatalogAdmission = {
  /** The revision the new lobby is admitted on, when it is not A. */
  ref: CatalogPoolRef | null
  /** What the insert says to the admission trigger (0264); null when the competition has no policy. */
  word: Row | null
}

// "Jogar agora": the catalog a NEW lobby of the queue is born with (_shared/multiplayerQuickPlayAdmission.ts).
// The policy row of the competition decides, never the entrant: with the policy on, the lobby is on
// its revision when this function reads and verifies the object now, and on A for the whole lobby
// when Storage answers without it. Only then the app of the request counts, and only for access: one
// that does not read the revision is asked to update before anything is written, and opens nothing.
// A policy that cannot be read is no decision: the insert goes without a word and the trigger
// refuses it while the policy is on (createRoom then decides again).
async function quickPlayCatalogAdmission(admin: AdminClient, body: Row, competition: string, league: string, engineVersion: number): Promise<QuickPlayCatalogAdmission> {
  const { data, error } = await admin
    .from(QUICK_PLAY_CATALOG_POLICY_TABLE)
    .select(QUICK_PLAY_CATALOG_POLICY_SELECT)
    .eq('competition', competition)
    .eq('engine_version', engineVersion)
    .maybeSingle()
  if (error) console.warn('[multiplayer-room] quick-play catalog policy unreadable', JSON.stringify({ competition, code: error.code ?? null }))
  const plan = quickPlayAdmissionPlan(error ? null : quickPlayCatalogPolicy(data), league, multiplayerReplayPoolGroup(competition))
  if (plan.kind === 'none') return { ref: null, word: null }
  if (plan.kind === 'legacy') return { ref: null, word: quickPlayAdmissionWord(plan.generation, LEGACY_CATALOG_REVISION) }
  if (plan.kind === 'unknown') {
    console.error('[multiplayer-room] quick-play catalog policy not readable here', JSON.stringify({ competition, revision: plan.revision, generation: plan.generation }))
    throw new Error('quick-play-policy-unavailable')
  }
  if (!await multiplayerReplayPool(admin, { competition, engine_version: engineVersion }, plan.ref)) {
    console.warn('[multiplayer-room] catalog-admission fallback', JSON.stringify({
      competition,
      queue: true,
      unavailable: plan.ref.revision,
      path: plan.ref.path,
      admitted: LEGACY_CATALOG_REVISION,
      generation: plan.generation,
    }))
    return { ref: null, word: quickPlayAdmissionWord(plan.generation, LEGACY_CATALOG_REVISION, QUICK_PLAY_OBJECT_UNAVAILABLE) }
  }
  if (!supportsCatalogRevision(body, plan.ref.revision)) throw new Error('app-update-required')
  return { ref: plan.ref, word: quickPlayAdmissionWord(plan.generation, plan.ref.revision) }
}

// A live draft room deals the star squads to the humans. CPU seats and the fallback XIs use the
// other squads, so humans keep a small edge over the CPUs, as in a private stars room (measured:
// CPU XI 78.7 against 80.6 for a live draft; 83.7 with the full pool). A part that would become
// empty keeps its squads, because an empty part makes the replay pool unusable.
function cpuReplayPools(room: Row, pools: ReplayPoolData): ReplayPoolData {
  if (!isLiveDraftRoom(room)) return pools
  const stars = new Set(liveDraftStarSquadIds(int(room.engine_version)))
  const parts = Object.fromEntries(Object.entries(pools.pools).map(([key, part]) => {
    if (!Array.isArray(part)) return [key, part]
    const rest = part.filter((squad) => !stars.has(String(record(squad).id)))
    return [key, rest.length > 0 ? rest : part]
  }))
  return { ...pools, pools: parts }
}

function buildAuthoritativeMultiplayerAutoDraftsWithFallback(
  room: Row,
  players: Row[],
  replayPools: ReplayPoolData,
) {
  // The builder, and the stars fallback of a pool with too few top-half squads
  // (_shared/multiplayerAutoDrafts.ts, the shell the Durable Object room runs too).
  return buildAutoDraftsWithStarsFallback({ buildAuthoritativeMultiplayerAutoDrafts }, room, players, replayPools, (message) => {
    console.error('[multiplayer-room] star auto-draft pool exhausted, using full-pool CPU fallback', {
      competition: text(room.competition),
      error: message,
    })
  })
}

function roomMinimumHumans(room: Row): number {
  return roomDailyChallenge(room)?.minimumHumans ?? MIN_MULTIPLAYER_HUMANS
}

// Broadcast speed is a room setting owned by the host (settings.roundSpeed). Every kickoff path
// resolves it from the room, never from whichever client's request happens to start the round.
function roomRoundSpeed(room: Row): 'fast' | 'normal' | null {
  // Arena rooms have no host to choose, so the speed is always fast, also for rooms made before this rule.
  if (roomDailyChallenge(room)) return 'fast'
  const speed = roomSettings(room).roundSpeed
  return speed === 'fast' || speed === 'normal' ? speed : null
}

// Fallback chain for rooms created before the setting existed: previous round's broadcast speed,
// then 'normal' (round 0 has no live_state yet).
function effectiveRoundSpeed(room: Row): 'fast' | 'normal' {
  return roomRoundSpeed(room) ?? (record(room.live_state).speed === 'fast' ? 'fast' : 'normal')
}

function draftInitializing(room: Row): boolean {
  return !!text(record(roomSettings(room).draftInitialization).token)
}

function uniqueViolation(error: unknown): boolean {
  const e = record(error)
  return e.code === '23505' || String(e.message ?? '').includes('duplicate key')
}

function cleanClientId(v: unknown): string | null {
  const id = text(v)
  if (!id) return null
  return /^[a-z0-9:_-]{8,96}$/i.test(id) ? id.slice(0, 96) : null
}

function cleanUuid(v: unknown): string | null {
  const id = text(v)
  return id && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
    ? id
    : null
}

function cleanSnapshotVersion(v: unknown): string | null {
  const version = text(v)
  if (!version || version.length > 64) return null
  return /^v1:[0-9a-z]+:[0-9a-z]+$/i.test(version) ? version : null
}

function durationEnv(name: string, fallback: number): number {
  const raw = Deno.env.get(name)
  const value = raw ? Number(raw) : NaN
  return Number.isFinite(value) && value >= 1000 ? value : fallback
}

function multiplierEnv(name: string, fallback: number): number {
  const raw = Deno.env.get(name)
  const value = raw ? Number(raw) : NaN
  return Number.isFinite(value) && value >= 1 ? value : fallback
}

function integerEnv(name: string, fallback: number): number {
  const raw = Deno.env.get(name)
  const value = raw ? Number(raw) : NaN
  return Number.isInteger(value) && value >= 1 ? value : fallback
}

function draftTimeoutMs(): number {
  return durationEnv('MULTIPLAYER_DRAFT_TIMEOUT_MS', DEFAULT_DRAFT_TIMEOUT_MS)
}

function lobbyTimeoutMs(): number {
  return durationEnv('MULTIPLAYER_LOBBY_TIMEOUT_MS', DEFAULT_LOBBY_TIMEOUT_MS)
}

// Kill switch: WEEKEND_LIVE_DRAFT=0 makes new Weekend League rooms use the private draft again.
function weekendLiveDraftEnabled(): boolean {
  return Deno.env.get('WEEKEND_LIVE_DRAFT') !== '0'
}

// Kill switch: WEEKEND_GROUPS=0 opens 32-seat knockout rooms again. Group rooms need the live draft.
function weekendGroupsEnabled(): boolean {
  return weekendLiveDraftEnabled() && Deno.env.get('WEEKEND_GROUPS') !== '0'
}

// Kill switch: WEEKEND_ROTATION=0 stops the draw. New rooms open as before the rotation (live draft
// and two-legged groups, or what WEEKEND_LIVE_DRAFT/WEEKEND_GROUPS select). Drawn rooms keep their format.
// While a drawn room is alive, this is the only safe way to switch the rotation off: a rollback of this
// function would play every 16-seat Weekend room as the two-legged groups of 0162.
function weekendRotationEnabled(): boolean {
  return Deno.env.get('WEEKEND_ROTATION') !== '0'
}

// The draw of a new Weekend room: draft/pool and format, 1/4 each, from the CSPRNG. Nothing in the
// request can change it. A new lobby stores it, unless the event still keeps the draw of a lobby that
// closed before kickoff (0175): then the RPC reuses that one. Joining an open lobby ignores it.
function drawWeekendRoomRotation(liveDraft: boolean): WeekendRotation {
  return drawWeekendRotation(liveDraftCsprng(), { liveDraft })
}

// weekend_status tells the Weekend card and the edition notice what the draw can give, so they never
// announce a switched-off rotation or live draft.
function weekendRotationStatus(): { weekendRotation: boolean; weekendLiveDraft: boolean } {
  return { weekendRotation: weekendRotationEnabled(), weekendLiveDraft: weekendLiveDraftEnabled() }
}

function roundReadyTimeoutMs(): number {
  return durationEnv('MULTIPLAYER_ROUND_READY_TIMEOUT_MS', DEFAULT_ROUND_READY_TIMEOUT_MS)
}

function roundStartTimeoutMs(): number {
  return durationEnv('MULTIPLAYER_ROUND_START_TIMEOUT_MS', DEFAULT_ROUND_START_TIMEOUT_MS)
}

function liveTickMs(speed: unknown): number {
  const key = speed === 'fast' ? 'fast' : 'normal'
  const fallback = DEFAULT_LIVE_TICK_MS[key]
  return durationEnv(`MULTIPLAYER_LIVE_${key.toUpperCase()}_TICK_MS`, fallback)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function staleCutoff(): string {
  return new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString()
}

function abandonedRoomCutoff(): string {
  return new Date(Date.now() - ABANDONED_ROOM_MS).toISOString()
}

function lobbyReadyCutoff(): string {
  return new Date(Date.now() - LOBBY_READY_PRESENCE_MS).toISOString()
}

function seenAfterCutoff(player: Row, cutoff: string): boolean {
  const lastSeen = text(player.last_seen_at)
  return !!lastSeen && lastSeen >= cutoff
}

function isGenericPlayerName(name: string): boolean {
  return /^(jogador|player|jugador)$/i.test(name.trim())
}

function randomDefaultDisplayName(): string {
  let suffix = ''
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  for (const byte of bytes) suffix += ROOM_ALPHABET[byte % ROOM_ALPHABET.length]
  return `Jogador${suffix}`
}

function isAdminUser(user: AuthedUser): boolean {
  return isAdminEmail(user.email, Deno.env.get('ADMIN_EMAIL') ?? DEFAULT_ADMIN_EMAIL)
}

function cleanFormationId(v: unknown): string {
  const formationId = text(v)
  return formationId && VALID_FORMATION_IDS.has(formationId) ? formationId : DEFAULT_FORMATION_ID
}

function randomRoomCode(): string {
  let out = ''
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  for (const b of bytes) out += ROOM_ALPHABET[b % ROOM_ALPHABET.length]
  return out
}

function randomSeed(): number {
  const bytes = new Uint32Array(1)
  crypto.getRandomValues(bytes)
  return bytes[0] & 0x7fffffff
}

function isWorldCupCompetition(competition: Competition | null): boolean {
  return competition === 'worldcup' || competition === 'worldcup2026'
}

function cpuName(competition: Competition, slot: number): string {
  return isWorldCupCompetition(competition) || competition === 'euro' || competition === 'copaamerica'
    ? `Seleção CPU ${String(slot).padStart(2, '0')}`
    : `CPU ${String(slot).padStart(2, '0')}`
}

function publicUserKey(authUserId: string): Promise<string> {
  return tokenHash(`38-0:moderation:${authUserId}`)
}

async function playersWithModerationKeys(players: Row[]): Promise<Row[]> {
  return Promise.all(players.map(async (player) => {
    const authUserId = text(player.auth_user_id)
    const shaped: Row = {
      ...player,
      user_key: player.is_cpu === true || !authUserId
        ? null
        : await publicUserKey(authUserId),
    }
    delete shaped.auth_user_id
    return shaped
  }))
}

async function readClubProfiles(admin: AdminClient, userIds: string[]): Promise<Map<string, Row>> {
  // Extend the existing membership batch; no request per player or additional polling.
  const { data, error } = await admin.from('profiles')
    .select('id,paid,paid_until,patron_until,club_identity').in('id', userIds)
  if (error) throw error
  return new Map((data ?? []).map(raw => { const row = record(raw); return [String(row.id), row] }))
}

async function readEquippedFrames(
  admin: AdminClient,
  userIds: string[],
): Promise<Map<string, RoomSessionFrame>> {
  const { data, error } = await admin
    .from('multiplayer_medal_loadouts')
    .select('user_id,frame_key,patron_frame_key,award:multiplayer_medal_awards!multiplayer_medal_loadouts_award_id_fkey(medal_key)')
    .in('user_id', userIds)
  if (error) throw error

  const profiles = await readClubProfiles(admin, userIds)
  const patrons = new Set([...profiles].filter(([, p]) => typeof p.patron_until === 'string' && Date.parse(p.patron_until) > Date.now()).map(([id]) => id))
  const frameByUserId = new Map<string, RoomSessionFrame>()
  for (const rawLoadout of data ?? []) {
    const loadout = record(rawLoadout)
    const userId = text(loadout.user_id)
    if (!userId) continue
    const isPatron = patrons.has(userId)
    const frameKind = text(loadout.frame_key)
    const rawAward = Array.isArray(loadout.award) ? loadout.award[0] : loadout.award
    const medalKey = text(record(rawAward).medal_key)
    if (frameKind === 'member') {
      frameByUserId.set(userId, { frameKey: 'member', isPatron })
      continue
    }
    if (frameKind === 'patron') {
      // An expired Patrono falls back to the displayed medal, then to the member frame.
      const patronFrameKey = text(loadout.patron_frame_key)
      if (isPatron && patronFrameKey) {
        // The patron frame and the displayed medal travel together, so the seat shows both.
        frameByUserId.set(userId, { frameKey: patronFrameKey, isPatron, medalKey: medalKey || null })
        continue
      }
      frameByUserId.set(userId, { frameKey: medalKey || null, isPatron })
      continue
    }
    if (medalKey) frameByUserId.set(userId, { frameKey: medalKey, isPatron })
    else if (isPatron) frameByUserId.set(userId, { frameKey: null, isPatron })
  }
  for (const userId of patrons) {
    if (!frameByUserId.has(userId)) frameByUserId.set(userId, { frameKey: null, isPatron: true })
  }
  for (const [userId, profile] of profiles) {
    const isPatron = patrons.has(userId)
    const member = profile.paid === true && (!profile.paid_until || Date.parse(String(profile.paid_until)) > Date.now())
    const identity = effectiveClubIdentity(profile.club_identity, member, isPatron)
    const existing = frameByUserId.get(userId) ?? { frameKey: null, isPatron }
    frameByUserId.set(userId, { ...existing, frameKey: identity.hideFrame ? 'none' : existing.frameKey, clubIdentity: identity })
  }
  return frameByUserId
}

async function playersWithEquippedFrames(admin: AdminClient, players: Row[]): Promise<Row[]> {
  return playersWithRoomSessionFrames({
    readFrames: (userIds) => readEquippedFrames(admin, userIds),
  }, players)
}

// Off by default: the hourly pg_cron jobs grant the rewards. `on` restores the request-path calls.
function awardsOnRequest(): boolean {
  return awardsOnRequestEnabled(Deno.env.get(MP_AWARDS_ON_REQUEST))
}

async function awardClosedDailyArenaChampions(admin: AdminClient): Promise<void> {
  const { error } = await admin.rpc('award_multiplayer_daily_arena_champions', {})
  if (error) {
    // The SQL guard returns before the global lock when no closed Arena needs work.
    console.error('multiplayer-daily-arena-award-failed', error)
  }
}

async function awardClosedMultiplayerSeasons(admin: AdminClient): Promise<void> {
  const { error } = await admin.rpc('award_multiplayer_season_rewards', {})
  if (error) {
    // The SQL guard returns before the global lock when no season needs work.
    console.error('multiplayer-season-reward-failed', error)
  }
}

async function awardClosedArenaSeasons(admin: AdminClient): Promise<void> {
  const { error } = await admin.rpc('award_multiplayer_arena_season_rewards', {})
  if (error) {
    // The SQL guard returns before the global lock when no Arena season needs work.
    console.error('multiplayer-arena-season-reward-failed', error)
  }
}


function snapshotVersionValue(v: unknown): string {
  if (v == null) return ''
  if (Array.isArray(v)) return `[${v.map(snapshotVersionValue).join(',')}]`
  if (typeof v === 'object') {
    const entries = Object.entries(v as Row)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}:${snapshotVersionValue(value)}`)
    return `{${entries.join(',')}}`
  }
  return String(v)
}

function snapshotVersionHash(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

function multiplayerSnapshotVersion(snapshot: { room: Row; players: Row[] } | null | undefined): string | null {
  if (!snapshot?.room) return null
  const room = snapshot.room
  const presenceCutoff = room.status === 'lobby' ? lobbyReadyCutoff() : staleCutoff()
  const players = [...(snapshot.players ?? [])].sort((a, b) =>
    Number(a.slot_number ?? 0) - Number(b.slot_number ?? 0) ||
    String(a.id ?? '').localeCompare(String(b.id ?? '')),
  )
  const parts = [
    room.id,
    room.code,
    room.visibility,
    room.competition,
    room.league,
    room.mode,
    room.capacity,
    room.status,
    room.seed,
    room.engine_version,
    room.host_player_id,
    room.current_round,
    snapshotVersionValue(room.settings ?? null),
    room.catalogAdmission ?? null,
    room.catalogRevision ?? null,
    room.catalogRevisionUnavailable === true,
    room.created_at,
    room.updated_at,
    room.started_at,
    ...players.flatMap((player) => [
      player.id,
      player.room_id,
      player.slot_number,
      player.display_name,
      player.formation_id,
      player.is_cpu === true,
      player.is_member === true,
      player.is_admin === true,
      player.equipped_frame_key,
      player.equipped_medal_key ?? null,
      player.club_identity ?? null,
      player.draft_status,
      player.average,
      player.confirmed_at,
      player.joined_at,
      player.is_cpu === true ? true : seenAfterCutoff(player, presenceCutoff),
      player.presence_idle === true,
    ]),
  ].map(snapshotVersionValue)
  const serialized = parts.join('\x1f')
  return `v1:${serialized.length.toString(36)}:${snapshotVersionHash(serialized)}`
}

function hardenFullSnapshot(snapshot: { room: Row; players: Row[] }) {
  const room = snapshot.room
  if (text(room.status) !== 'live') return snapshot

  const liveState = record(room.live_state)
  const currentRound = int(room.current_round)
  const roundNumber = int(liveState.roundNumber)
  const fixtures = Array.isArray(liveState.fixtures) ? liveState.fixtures : []
  const createdAt = text(liveState.createdAt)
  const createdAtMs = createdAt ? Date.parse(createdAt) : NaN
  const roundMatches = currentRound !== null && roundNumber === currentRound
  const hasFixtures = fixtures.length > 0
  const hasValidCreatedAt = Number.isFinite(createdAtMs)
  if (roundMatches && hasFixtures && hasValidCreatedAt) return snapshot

  const issues: string[] = []
  if (!roundMatches) issues.push('round-mismatch')
  if (!hasFixtures) issues.push('fixtures-empty')
  if (!hasValidCreatedAt) issues.push('created-at-invalid')
  console.error('[multiplayer-room] invalid-live-snapshot', {
    roomId: String(room.id ?? ''),
    snapshotVersion: multiplayerSnapshotVersion(snapshot),
    issues,
    currentRound,
    roundNumber,
    fixtureCount: fixtures.length,
    createdAt,
  })

  // The cleanup timers already fall back to updated_at when createdAt is absent. Mirror that
  // fail-open behavior in the returned snapshot so an otherwise healthy live broadcast can render.
  if (roundMatches && hasFixtures && !hasValidCreatedAt) {
    const updatedAt = text(room.updated_at)
    const updatedAtMs = updatedAt ? Date.parse(updatedAt) : NaN
    if (updatedAt && Number.isFinite(updatedAtMs)) {
      room.live_state = { ...liveState, createdAt: updatedAt }
    }
  }
  return snapshot
}

function assertRoomSize(competition: Competition, capacity: number): void {
  if (!multiplayerRoomSizeAllowed(competition, capacity)) {
    throw new Error(`invalid-capacity:${competition}:${capacity}`)
  }
}

function selectSnapshot(admin: AdminClient, code: string) {
  return admin
    .from('multiplayer_rooms')
    .select(`${SNAPSHOT_ROOM_SELECT}, players:multiplayer_players!multiplayer_players_room_id_fkey(${SNAPSHOT_PLAYER_SELECT},${PLAYER_PRESENCE_SELECT})`)
    .eq('code', code)
    .maybeSingle()
}

function selectSnapshotVersion(admin: AdminClient, code: string) {
  const selection: string = `${SNAPSHOT_VERSION_ROOM_SELECT}, players:multiplayer_players!multiplayer_players_room_id_fkey(${SNAPSHOT_VERSION_PLAYER_SELECT},${PLAYER_PRESENCE_SELECT})`
  return admin
    .from('multiplayer_rooms')
    .select(selection)
    .eq('code', code)
    .maybeSingle()
}

const NO_GIFT_PROFILE_NAMES: ReadonlyMap<string, string> = new Map()

// A gift notice names accounts (migration 0238) and shows the name each one has in the room now.
// The seat rows of the room, already read with it, answer for an account that has one. This reads
// the profile of the others: an account whose row went to the next player of the lobby slot. A room
// without such a notice asks nothing. A failed read leaves the names out and the notice shows the
// default name: the name the event holds may be one that was reset.
async function readGiftProfileNames(admin: AdminClient, data: unknown): Promise<ReadonlyMap<string, string>> {
  const room = record(data)
  const accounts = roomGiftAccountIds(roomSettings(room).giftEvents)
  if (accounts.length === 0) return NO_GIFT_PROFILE_NAMES
  const seated = roomGiftSeatNames(room.players ?? room.multiplayer_players)
  const unseated = accounts.filter((account) => !seated.has(account))
  if (unseated.length === 0) return NO_GIFT_PROFILE_NAMES
  const { data: profiles, error } = await admin.from('profiles').select('id,display_name').in('id', unseated)
  if (error) {
    console.warn('[multiplayer-room] gift-name-read-failed', error.code ?? 'unknown')
    return NO_GIFT_PROFILE_NAMES
  }
  const names = new Map<string, string>()
  for (const raw of profiles ?? []) {
    const profile = record(raw)
    const id = text(profile.id)?.toLowerCase()
    const name = text(profile.display_name)
    if (id && name) names.set(id, name)
  }
  return names
}

function shapeSnapshot(data: unknown, giftProfileNames: ReadonlyMap<string, string> = NO_GIFT_PROFILE_NAMES) {
  const room = record(data)
  rememberRoomEngineVersion(room)
  const rawPlayers = room.players ?? room.multiplayer_players
  const players = Array.isArray(rawPlayers)
    ? playersWithEmbeddedPresence(rawPlayers as Row[])
      .sort((a, b) => Number(a.slot_number ?? 0) - Number(b.slot_number ?? 0))
    : []
  delete room.players
  delete room.multiplayer_players
  const settings = { ...roomSettings(room) }
  delete settings.kicked_user_ids
  const group = multiplayerReplayPoolGroup(room.competition)
  if (room.status === 'lobby' && (int(room.engine_version) ?? ENGINE_VERSION) === 8 && group) {
    const admission = roomCatalog(room, group)?.revision
    if (admission !== undefined && admission !== LEGACY_CATALOG_REVISION) room.catalogAdmission = admission
  }
  if (room.status !== 'lobby' && (int(room.engine_version) ?? ENGINE_VERSION) === 8) {
    const ref = group ? roomCatalog(room, group) : null
    if (ref) room.catalogRevision = ref.revision
    else room.catalogRevisionUnavailable = true
  }
  delete settings.catalogRevision
  delete settings.catalogAdmission
  delete room.replay_pool_hash
  // Paid gifts are public room notices (migration 0126): display names and the tier only. The
  // field is optional, so a client that does not know it ignores it. The names are the ones the
  // accounts of the notice have now: the seat of the account in this room, then its profile.
  const giftSeatNames = roomGiftSeatNames(rawPlayers)
  const giftEvents = publicRoomGiftEvents(
    settings.giftEvents,
    (account) => giftSeatNames.get(account) ?? giftProfileNames.get(account),
  )
  if (giftEvents.length > 0) settings.giftEvents = giftEvents
  else delete settings.giftEvents
  room.settings = settings
  return { room, players }
}

// XI/average are only hidden while the draft runs (the anti-cheat window). draft_ops is the
// viewer's private resume/verification trace: it is stripped from every other seat in EVERY room
// status — no client ever needs another player's ops, and during a draft they would leak that
// seat's scouted squads.
function redactDraftSnapshot<T extends { room: Row; players: Row[] }>(snapshot: T, viewerPlayerId: string | null): T {
  const drafting = snapshot.room.status === 'drafting'
  return {
    ...snapshot,
    players: snapshot.players.map((player) => {
      if (String(player.id) === viewerPlayerId) return player
      const redacted: Row = { ...player }
      delete redacted.draft_ops
      if (drafting) {
        redacted.xi = null
        redacted.average = null
      }
      return redacted
    }),
  }
}

// Spectators (and the participant polling path, which also uses get_room) only lose XI data while
// the draft is still running: that is the only anti-cheat window. Once the room is ready, live or
// finished, every lineup is public — v1 parity.
function redactSpectatorSnapshot<T extends { room: Row; players: Row[] }>(snapshot: T): T {
  return redactDraftSnapshot(snapshot, null)
}

function redactResponseSnapshot(result: Row, viewerPlayerId: string | null): Row {
  const snapshot = record(result.snapshot)
  if (!snapshot.room || !Array.isArray(snapshot.players)) return result
  return {
    ...result,
    snapshot: redactDraftSnapshot(
      { room: record(snapshot.room), players: snapshot.players.map(record) },
      viewerPlayerId,
    ),
  }
}

function invalidateRoomCache(code: unknown): void {
  const key = normalizeCode(code)
  if (key) roomSnapshotCache.delete(key)
}

function invalidateListCache(): void {
  publicListCache = null
}

function invalidateCaches(code?: unknown): void {
  invalidateRoomCache(code)
  invalidateListCache()
}

async function getSnapshot(admin: AdminClient, code: string) {
  const { data, error } = await selectSnapshot(admin, code)
  if (error) throw new Error(error.message)
  if (!data) throw new Error('room-not-found')
  return finishSnapshot(admin, data)
}

async function finishSnapshot(admin: AdminClient, data: unknown) {
  const snapshot = shapeSnapshot(data, await readGiftProfileNames(admin, data))
  snapshot.players = await playersWithEquippedFrames(admin, snapshot.players)
  snapshot.players = await playersWithModerationKeys(snapshot.players)
  return hardenFullSnapshot(snapshot)
}

function pickColumns(row: Row, columns: string): Row {
  return Object.fromEntries(columns.split(',').filter((column) => column in row).map((column) => [column, row[column]]))
}

// The snapshot getSnapshot would read, built from rows the request already holds: a room row the
// write returned (all columns) and the seats of the full session read (presence already merged).
// Same columns and shaping as selectSnapshot + getSnapshot, so a write saves its second read of
// the room (140 kB in a 48-seat live room).
function snapshotFromRows(admin: AdminClient, room: Row, players: Row[]) {
  return finishSnapshot(admin, {
    ...pickColumns(room, SNAPSHOT_ROOM_SELECT),
    players: players.map((player) => ({
      ...pickColumns(player, SNAPSHOT_PLAYER_SELECT),
      ...('presence_idle' in player ? { presence_idle: player.presence_idle } : {}),
    })),
  })
}

async function getSnapshotVersion(admin: AdminClient, code: string) {
  const { data, error } = await selectSnapshotVersion(admin, code)
  if (error) throw new Error(error.message)
  if (!data) throw new Error('room-not-found')
  // The same gift names as the full snapshot: settings are part of the version the client compares.
  const snapshot = shapeSnapshot(data, await readGiftProfileNames(admin, data))
  snapshot.players = await playersWithEquippedFrames(admin, snapshot.players)
  return snapshot
}

async function getCachedSnapshot(admin: AdminClient, code: string) {
  const key = normalizeCode(code)
  if (!key) throw new Error('invalid-code')
  const cached = roomSnapshotCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.value
  const snapshot = await getSnapshot(admin, key)
  roomSnapshotCache.set(key, { expiresAt: Date.now() + ROOM_SNAPSHOT_CACHE_TTL_MS, value: snapshot })
  return snapshot
}

function pollCadenceForSnapshot(snapshot: { room: Row; players: Row[] }, viewerPlayerId: string | null): number {
  const participants = snapshot.players.filter((player) => player.draft_status !== 'left')
  const viewerIsSeated = !!viewerPlayerId && participants.some((player) => (
    String(player.id) === viewerPlayerId && player.is_cpu !== true
  ))
  return multiplayerMinPollIntervalMs(
    snapshot.room.status,
    participants.length,
    viewerIsSeated ? 'player' : 'spectator',
    MULTIPLAYER_POLL_FLOOR_MULTIPLIER,
  )
}

// The response floor uses data from the existing snapshot read. It adds no shared counter.
// A script can ignore this advisory field. A hard read cap needs shared read-path state.
// Defer that cap until the current refactor is deployed and measured.
// Do not limit authenticated users by IP address. Shared IPs stay independent.
// Do not add a Cloudflare proxy in front of this Edge Function.
// Do not add a polling captcha. Turnstile needs a user gesture.
// Turnstile stays in the account flow in src/turnstile.ts.
async function spectatorSnapshot(
  admin: AdminClient,
  code: string,
  clientSnapshotVersion: string | null = null,
  viewerPlayerId: string | null = null,
) {
  const key = normalizeCode(code)
  if (!key) throw new Error('invalid-code')
  let versionSnapshot: Awaited<ReturnType<typeof getSnapshotVersion>> | null = null
  if (clientSnapshotVersion) {
    versionSnapshot = await getSnapshotVersion(admin, key)
    const snapshotVersion = multiplayerSnapshotVersion(versionSnapshot)
    if (versionSnapshot.room.status !== 'drafting'
      && snapshotVersion && clientSnapshotVersion === snapshotVersion
      && !snapshotNeedsCleanup(versionSnapshot, roomCleanupOptions())) {
      return {
        unchanged: true,
        snapshotVersion,
        minPollIntervalMs: pollCadenceForSnapshot(versionSnapshot, viewerPlayerId),
      }
    }
  }
  // The lean read already says whether the room has cleanup work. When it has none (most polls
  // after a room_changed broadcast), the full session read and the settle are skipped: the settle
  // would find nothing to do. The lean timer expires no later than the full one, so this never
  // skips a settle the full read would run. A room of another engine still takes the full path,
  // which closes it.
  if (!versionSnapshot || !roomEngineCompatible(versionSnapshot.room, ROOM_ENGINE_VERSIONS)
    || snapshotNeedsCleanup(versionSnapshot, roomCleanupOptions())) {
    const session = await loadAdminRoomSession(admin, key)
    await settleAdminRoomSession(admin, session)
  }
  const snapshot = await getCachedSnapshot(admin, key)
  return {
    snapshot: redactSpectatorSnapshot(snapshot),
    snapshotVersion: multiplayerSnapshotVersion(snapshot),
    minPollIntervalMs: pollCadenceForSnapshot(snapshot, viewerPlayerId),
  }
}

async function snapshotIncludingPlayer(admin: AdminClient, code: string, playerId: string) {
  invalidateCaches(code)
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = await getSnapshot(admin, code)
    if (snapshot.players.some((player) => String(player.id) === playerId)) return snapshot
    await sleep(125 * (attempt + 1))
  }
  return getSnapshot(admin, code)
}

function shapeRoomSession(data: unknown): { room: Row; players: Row[] } {
  const room = { ...record(data) }
  rememberRoomEngineVersion(room)
  const rawPlayers = room.players ?? room.multiplayer_players
  const players = Array.isArray(rawPlayers)
    ? playersWithEmbeddedPresence(rawPlayers.map(record))
      .sort((left, right) => Number(left.slot_number ?? 0) - Number(right.slot_number ?? 0))
    : []
  delete room.players
  delete room.multiplayer_players
  return { room, players }
}

function roomSessionDatabase(admin: AdminClient): RoomSessionDb {
  return {
    async readRoom(code, options) {
      const roomSelect = options.lean ? SNAPSHOT_VERSION_ROOM_SELECT : '*'
      const playerSelect = options.lean ? SESSION_LEAN_PLAYER_SELECT : '*'
      const { data, error } = await admin
        .from('multiplayer_rooms')
        .select(`${roomSelect}, players:multiplayer_players!multiplayer_players_room_id_fkey(${playerSelect},${PLAYER_PRESENCE_SELECT})`)
        .eq('code', code)
        .maybeSingle()
      if (error) throw new Error(error.message)
      return data ? shapeRoomSession(data) : null
    },
    async readPlayers(roomId) {
      const { data, error } = await admin
        .from('multiplayer_players')
        .select(`*,${PLAYER_PRESENCE_SELECT}`)
        .eq('room_id', roomId)
        .order('slot_number', { ascending: true })
      if (error) throw new Error(error.message)
      return playersWithEmbeddedPresence((data ?? []).map(record))
    },
    readFrames: (userIds) => readEquippedFrames(admin, userIds),
    reconcile: (room, options) => reconcileRoomPresence(
      admin,
      room,
      options.leavePlayerId,
      options.now,
    ),
    async closeIncompatibleRoom(room) {
      await admin.from('multiplayer_rooms').update({
        status: 'finished', host_player_id: null, live_state: null,
        settings: {}, updated_at: new Date().toISOString(),
      }).eq('id', String(room.id)).in('status', ['lobby', 'drafting', 'ready', 'live'])
    },
  }
}

function multiplayerWriteRpcAdapter(admin: AdminClient): MultiplayerWriteRpcAdapter {
  type RpcCall = (
    name: string,
    args: Row,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>
  const rpc = admin.rpc.bind(admin) as unknown as RpcCall
  return {
    async call(name, args) {
      const { data, error } = await rpc(name, args)
      if (error || data == null) throw new Error(error?.message ?? `${name}-failed`)
      return data
    },
  }
}

function roomCleanupOptions() {
  return {
    now: Date.now(),
    presenceTimeoutMs: PRESENCE_TIMEOUT_MS,
    lobbyReadyPresenceMs: LOBBY_READY_PRESENCE_MS,
    draftTimeoutMs: draftTimeoutMs(),
    roundStartTimeoutMs: roundStartTimeoutMs(),
    roundReadyTimeoutMs: roundReadyTimeoutMs(),
    liveTickMs,
    minimumHumans: roomMinimumHumans,
  }
}

// A room plays the version it was created on. The rooms of PREVIOUS_ENGINE_VERSION created
// before ENGINE_VERSION started play to the end on their own pools; anything older is closed.
const ROOM_ENGINE_VERSIONS = { engineVersion: ENGINE_VERSION, compatibleEngineVersions: [PREVIOUS_ENGINE_VERSION] } as const

function loadAdminRoomSession(
  admin: AdminClient,
  code: string,
  options: LoadRoomSessionOptions = {},
): Promise<RoomSession> {
  return loadRoomSession(roomSessionDatabase(admin), code, {
    ...options,
    ...ROOM_ENGINE_VERSIONS,
  })
}

function settleAdminRoomSession(
  admin: AdminClient,
  session: RoomSession,
  options: { force?: boolean; leavePlayerId?: string | null; now?: string; refreshPlayers?: boolean } = {},
): Promise<RoomSession> {
  return settleRoomSession(roomSessionDatabase(admin), session, {
    ...options,
    cleanup: roomCleanupOptions(),
    finalizeExpiredDraft: (room, players) => finalizeExpiredDraft(admin, room, players),
    autoAdvanceExpiredRound: async (room) => ({ room: await autoAdvanceExpiredRound(admin, room) }),
    mergeLiveReady: async (room, players) => ({ room: await mergeExpiredLiveReady(admin, room, players) }),
  })
}

async function requireUser(req: Request): Promise<AuthedUser> {
  const counts = requestCounts.get(req)
  const supa = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    {
      global: {
        headers: { Authorization: req.headers.get('Authorization') ?? '' },
        ...(counts ? { fetch: countingFetch(counts) } : {}),
      },
    },
  )
  const { data: { user }, error } = await supa.auth.getUser()
  if (error || !user) throw new Error('unauthorized')
  return { id: user.id, email: user.email, isAnonymous: user.is_anonymous === true }
}

async function roomPlayers(admin: AdminClient, roomId: string): Promise<Row[]> {
  return roomSessionDatabase(admin).readPlayers(roomId)
}

async function activeUserPlayer(admin: AdminClient, roomId: string, userId: string): Promise<Row | null> {
  const { data, error } = await admin
    .from('multiplayer_players')
    .select('*')
    .eq('room_id', roomId)
    .eq('auth_user_id', userId)
    .eq('is_cpu', false)
    .neq('draft_status', 'left')
    .order('joined_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? record(data) : null
}

async function requestRoom(admin: AdminClient, requestId: string, userId: string): Promise<Row | null> {
  const { data, error } = await admin
    .from('multiplayer_rooms')
    .select('*')
    .eq('client_request_id', requestId)
    .eq('creator_auth_user_id', userId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return null
  const room = record(data)
  if (!isSupportedEngineVersion(int(room.engine_version))) throw new Error('room-engine-version-mismatch')
  return room
}

// The rooms of the account in the Durable Object runtime (the directory of migration 0246), read by
// public.mp_room_live_rooms (0250) so that both runtimes keep one limit: a room hosted in either
// counts for the create limit, the rooms joined in both for the join limit
// (_shared/multiplayerRoomLimits.ts). A function deployed before 0250 finds no such RPC (PGRST202):
// the directory has no room then (no create route reaches it before 0250 is applied), so it counts
// nothing. Any other error fails the create or the join, as the reads of the legacy rooms do.
async function directoryLiveRooms(admin: AdminClient, userId: string): Promise<MultiplayerLiveRooms> {
  const { data, error } = await admin.rpc('mp_room_live_rooms', { p_user_id: userId, p_code: null })
  if (error) {
    if (error.code === 'PGRST202') {
      console.warn(JSON.stringify({ evt: 'mp-room-live-rooms-missing' }))
      return NO_LIVE_ROOMS
    }
    throw new Error(error.message)
  }
  return multiplayerLiveRoomsOf(Array.isArray(data) ? data[0] : data)
}

async function assertCanCreateRoom(admin: AdminClient, userId: string): Promise<void> {
  const { data: seats, error: seatsError } = await admin
    .from('multiplayer_players')
    .select('room_id')
    .eq('auth_user_id', userId)
    .eq('is_cpu', false)
    .neq('draft_status', 'left')
  if (seatsError) throw new Error(seatsError.message)

  const roomIds = [...new Set((seats ?? []).map((seat) => text(seat.room_id)).filter((id): id is string => !!id))]
  if (roomIds.length > 0) {
    const { count, error } = await admin
      .from('multiplayer_rooms')
      .select('id', { count: 'exact', head: true })
      .in('id', roomIds)
      .eq('creator_auth_user_id', userId)
      .neq('status', 'finished')
      .gte('updated_at', abandonedRoomCutoff())
    if (error) throw new Error(error.message)
    if ((count ?? 0) > 0) throw new Error('create-limit-active')
  }
  // A Durable Object room the account hosts counts as well (0250).
  if ((await directoryLiveRooms(admin, userId)).hostsDirectoryRoom) throw new Error('create-limit-active')
}

async function assertCanJoinRoom(admin: AdminClient, userId: string): Promise<void> {
  const { data: seats, error: seatsError } = await admin
    .from('multiplayer_players')
    .select('room_id')
    .eq('auth_user_id', userId)
    .eq('is_cpu', false)
    .neq('draft_status', 'left')
  if (seatsError) throw new Error(seatsError.message)

  const roomIds = [...new Set((seats ?? []).map((seat) => text(seat.room_id)).filter((id): id is string => !!id))]
  let joined = 0
  if (roomIds.length > 0) {
    const { data: activeRooms, error: roomsError } = await admin
      .from('multiplayer_rooms')
      .select('id,creator_auth_user_id')
      .in('id', roomIds)
      .neq('status', 'finished')
      .gte('updated_at', abandonedRoomCutoff())
    if (roomsError) throw new Error(roomsError.message)

    const joinedRoomIds = new Set(
      (activeRooms ?? [])
        .map(record)
        .filter((room) => text(room.creator_auth_user_id) !== userId)
        .map((room) => text(room.id))
        .filter((id): id is string => !!id),
    )
    joined = joinedRoomIds.size
  }
  if (multiplayerJoinLimitReached(joined)) throw new Error('join-limit-active')
  // The Durable Object rooms the account sits in and does not host count as well (0250).
  if (multiplayerJoinLimitReached(joined + (await directoryLiveRooms(admin, userId)).directoryJoined)) {
    throw new Error('join-limit-active')
  }
}

function humanPlayers(players: Row[]): Row[] {
  return players.filter((p) => p.draft_status !== 'left' && p.is_cpu !== true)
}

async function convertHumanSeatToCpuOrLeft(
  admin: AdminClient,
  room: Row,
  player: Row,
  now: string,
  raceError: string,
): Promise<void> {
  const playerId = String(player.id)
  const authUserId = text(player.auth_user_id)
  if (!authUserId) throw new Error(raceError)
  const xi = safeXI(player.xi)
  const slot = int(player.slot_number)
  const patch: Row = xi
    ? {
      auth_user_id: null,
      guest_token_hash: `${CPU_TOKEN_PREFIX}${String(room.id)}:${slot ?? playerId}`,
      is_cpu: true,
      is_member: false,
      is_admin: false,
      draft_status: 'confirmed',
      picks_count: 11,
      average: averageFromXI(xi),
      xi,
      confirmed_at: text(player.confirmed_at) ?? now,
      last_seen_at: now,
    }
    : { draft_status: 'left', last_seen_at: now }
  const { data, error } = await admin.from('multiplayer_players')
    .update(patch)
    .eq('id', playerId)
    .eq('auth_user_id', authUserId)
    .eq('is_cpu', false)
    .neq('draft_status', 'left')
    .select('id')
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error(raceError)
}

function onlineHumanPlayers(players: Row[], cutoff: string): Row[] {
  return humanPlayers(players).filter((p) => seenAfterCutoff(p, cutoff))
}

async function reconcileRoomPresence(
  admin: AdminClient,
  room: Row,
  leavePlayerId: string | null = null,
  now = new Date().toISOString(),
): Promise<Row> {
  const { data, error } = await admin.rpc('reconcile_multiplayer_room_presence', {
    p_room_id: String(room.id),
    p_stale_cutoff: staleCutoff(),
    p_lobby_ready_cutoff: lobbyReadyCutoff(),
    p_now: now,
    p_leave_player_id: leavePlayerId,
    p_min_humans: roomMinimumHumans(room),
  }).single()
  if (error || !data) throw new Error(error?.message ?? 'room-presence-reconciliation-failed')
  return record(data)
}

async function syncLobbyReadiness(admin: AdminClient, room: Row, _players?: Row[], now = new Date().toISOString()): Promise<Row> {
  if (text(room.status) !== 'lobby') return room
  return reconcileRoomPresence(admin, room, null, now)
}

async function restoreCreatorHostDuringGrace(admin: AdminClient, room: Row, player: Row, now: string): Promise<Row> {
  if (text(room.status) !== 'lobby') return room
  const settings = roomSettings(room)
  const reassignedAt = text(settings.hostReassignedAt)
  const reassignedAtMs = reassignedAt ? Date.parse(reassignedAt) : Number.NaN
  const nowMs = Date.parse(now)
  const isReturningCreator = text(room.creator_auth_user_id) === text(player.auth_user_id)
  const isWithinGrace = Number.isFinite(reassignedAtMs) && Number.isFinite(nowMs)
    && reassignedAtMs <= nowMs && nowMs - reassignedAtMs <= HOST_RETURN_GRACE_MS
  if (!isReturningCreator || !isWithinGrace) return syncLobbyReadiness(admin, room, undefined, now)
  // The reconciliation RPC holds the room/player locks, transfers the lobby host, and clears
  // settings.hostReassignedAt atomically if the creator's seat is still active.
  return reconcileRoomPresence(admin, room, null, now)
}

async function multiplayerIdentity(admin: AdminClient, user: AuthedUser, fallbackName: unknown): Promise<{ displayName: string; isMember: boolean; isPatron: boolean; isAdmin: boolean }> {
  const { data, error } = await admin
    .from('profiles')
    .select('paid,paid_until,patron_until,display_name')
    .eq('id', user.id)
    .maybeSingle()
  if (error) throw new Error(error.message)
  const profile = record(data)
  // The member and the Patrono of the billing code, the same answer auth.paid and auth.patron give
  // the client: Patrono is a second clock on top of an active membership, so an expired member is
  // never a patron.
  const { active: isMember, patron: isPatron } = membershipOf(profile)
  const profileName = cleanDisplayName(profile.display_name)
  const isAdmin = isAdminUser(user)
  if (profileName) return { displayName: profileName, isMember, isPatron, isAdmin }

  const now = new Date().toISOString()
  const initialName = cleanDisplayName(fallbackName)
  const candidates = [
    // The first name of an account comes from the client: it passes the filter of a saved name
    // (profile-name), or the account gets a default name.
    initialName && !isGenericPlayerName(initialName) && !isNameNotAllowed(initialName) ? initialName : null,
    ...Array.from({ length: 10 }, () => randomDefaultDisplayName()),
  ].filter((name): name is string => !!name)
  for (const displayName of candidates) {
    const { error: upsertError } = await admin
      .from('profiles')
      .upsert({ id: user.id, display_name: displayName, display_name_changed_at: now }, { onConflict: 'id' })
    if (!upsertError) return { displayName, isMember, isPatron, isAdmin }
    if (!uniqueViolation(upsertError)) throw new Error(upsertError.message)
  }
  throw new Error('display-name-collision')
}

function cleanChatBody(v: unknown): string {
  const body = text(v)?.replace(/\s+/g, ' ').slice(0, 180) ?? ''
  if (!body) throw new Error('invalid-chat-message')
  // The rule of the chat form of the client, held by the server: an abuse term stops the send.
  // An everyday swear is sent and masked on the screen of whoever keeps the filter on.
  if (isProfaneDisplayName(body)) throw new Error('chat-message-not-allowed')
  return body
}

function cleanChatCursor(v: unknown): ChatCursor | null {
  const cursor = record(v)
  const id = cleanUuid(cursor.id)
  const createdAt = text(cursor.createdAt)
  if (!id || !createdAt) return null
  const timestamp = Date.parse(createdAt)
  if (!Number.isFinite(timestamp)) return null
  return { id, createdAt: new Date(timestamp).toISOString() }
}

function chatCursorForMessage(message: Row): ChatCursor {
  return {
    id: String(message.id ?? ''),
    createdAt: text(message.created_at) ?? new Date(0).toISOString(),
  }
}

// player_id is the seat row, and the lobby gives the row of a player who left to the next one
// (claim_multiplayer_room_seat). The author of a message is the account stored with it (migration
// 0237), sent as the same public key a seat carries (user_key). Null: the author is not known.
async function shapeChatMessage(row: unknown): Promise<Row> {
  const msg = record(row)
  const authorUserId = text(msg.author_auth_user_id)
  return {
    id: String(msg.id ?? ''),
    room_id: String(msg.room_id ?? ''),
    player_id: String(msg.player_id ?? ''),
    author_user_key: authorUserId ? await publicUserKey(authorUserId) : null,
    display_name: cleanName(msg.display_name),
    is_member: msg.is_member === true,
    body: text(msg.body) ?? '',
    created_at: text(msg.created_at) ?? new Date().toISOString(),
  }
}

function shapeChatMessages(rows: unknown): Promise<Row[]> {
  return Promise.all((Array.isArray(rows) ? rows : []).map(shapeChatMessage))
}

// The sheet of a player says which account it was opened for (target_user_key). The seat row may
// have gone to another account since the screen read it: the action is then refused instead of
// reaching whoever holds the row now. A request without the key (an older client) is not checked.
async function assertSeatStillHeldByTarget(target: Row | undefined, expectedUserKey: unknown, error: string): Promise<void> {
  const expected = text(expectedUserKey)
  if (!expected) return
  const authUserId = text(target?.auth_user_id)
  if (!authUserId || target?.is_cpu === true || await publicUserKey(authUserId) !== expected) throw new Error(error)
}

// True when the seats that did not confirm are due to be swept: a grace after the deadline the
// players see, so the confirmation the app sends by itself at zero still finds the seat
// (_shared/multiplayerDraftDeadline.ts). A live draft room is due at its own deadline.
function draftExpired(room: Row): boolean {
  const startedAt = text(room.started_at)
  const started = startedAt ? Date.parse(startedAt) : NaN
  return Number.isFinite(started)
    && Date.now() - started >= multiplayerDraftSweepAfterMs(liveDraftAwareDraftTimeoutMs(room, draftTimeoutMs()), isLiveDraftRoom(room))
}

function lobbyExpired(room: Row): boolean {
  const readyAt = text(roomSettings(room).lobbyReadyAt)
  const ready = readyAt ? Date.parse(readyAt) : NaN
  return Number.isFinite(ready) && Date.now() - ready >= liveDraftLobbyTimeoutMs(room, lobbyTimeoutMs())
}

function roundStartExpired(room: Row): boolean {
  if (isQueueRoom(room)) return true
  const updatedAt = text(room.updated_at)
  const updated = updatedAt ? Date.parse(updatedAt) : NaN
  return Number.isFinite(updated) && Date.now() - updated >= roundStartTimeoutMs()
}

function liveBroadcastExpired(room: Row): boolean {
  return roomSessionLiveBroadcastExpired(room, roomCleanupOptions()) === true
}

function liveReadyExpired(room: Row): boolean {
  return roomSessionLiveReadyExpired(room, roomCleanupOptions()) === true
}

// The round advances on a simple majority of the humans still alive — half plus one. The ready
// button only exists once the broadcast has finished for everyone, so waiting for unanimity only
// ever meant waiting for whoever had walked away from the tab.
function liveMajorityReady(active: Row[], confirmed: Row[], readyPlayerIds: Set<string>): boolean {
  if (active.length === 0) return confirmed.length > 0
  const ready = active.filter((player) => readyPlayerIds.has(String(player.id))).length
  return ready >= Math.floor(active.length / 2) + 1
}

function rankingTotal(v: unknown): number | null {
  const value = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isSafeInteger(value) ? value : null
}

async function multiplayerRankingTotals(
  admin: AdminClient,
  userIds: string[],
  seasonAt?: string,
): Promise<Map<string, number>> {
  const request = seasonAt
    ? admin.rpc('multiplayer_ranking_totals_for_users_at', { user_ids: userIds, season_at: seasonAt })
    : admin.rpc('multiplayer_ranking_totals_for_users', { user_ids: userIds })
  const { data, error } = await request
  if (error) throw new Error(error.message)
  const totals = new Map<string, number>()
  for (const raw of data ?? []) {
    const row = record(raw)
    const userId = text(row.user_id)
    const total = rankingTotal(row.total_points)
    if (userId && total != null) totals.set(userId, total)
  }
  for (const userId of userIds) if (!totals.has(userId)) totals.set(userId, 0)
  return totals
}

async function attachRankingPointsToLiveState(
  admin: AdminClient,
  roomId: string,
  roomCode: string,
  expectedRound: number,
  rankingPointsByPlayerId: Record<string, number>,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await admin.from('multiplayer_rooms')
      .select('live_state,current_round,updated_at')
      .eq('id', roomId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) return
    const currentRoom = record(data)
    const currentLiveState = record(currentRoom.live_state)
    if (int(currentRoom.current_round) !== expectedRound || currentLiveState.tournamentComplete !== true) return
    const updatedAt = text(currentRoom.updated_at)
    if (!updatedAt) return
    const { data: transitioned, error: updateError } = await admin.from('multiplayer_rooms')
      .update({
        live_state: { ...currentLiveState, rankingPointsByPlayerId },
        updated_at: new Date().toISOString(),
      })
      .eq('id', roomId)
      .eq('current_round', expectedRound)
      .eq('updated_at', updatedAt)
      .select('id')
      .maybeSingle()
    if (updateError) throw new Error(updateError.message)
    if (transitioned) {
      invalidateCaches(roomCode)
      return
    }
  }
  throw new Error('ranking-points-live-state-race')
}

async function roomDailyAttempts(admin: AdminClient, roomId: string, room: Row): Promise<Map<string, number>> {
  const dailyAttemptByUser = new Map<string, number>()
  const dailyChallenge = roomDailyChallenge(room)
  if (!dailyChallenge) return dailyAttemptByUser
  const { data: dailyAttempts, error: dailyAttemptsError } = await admin
    .from('multiplayer_daily_attempts')
    .select('user_id,attempt_number')
    .eq('room_id', roomId)
    .eq('challenge_key', dailyChallenge.key)
  if (dailyAttemptsError) {
    console.error('multiplayer-daily-attempt-read-failed', dailyChallenge.key, dailyAttemptsError)
    return dailyAttemptByUser
  }
  for (const rawAttempt of dailyAttempts ?? []) {
    const attempt = record(rawAttempt)
    const userId = text(attempt.user_id)
    const attemptNumber = int(attempt.attempt_number)
    if (userId && attemptNumber != null) dailyAttemptByUser.set(userId, attemptNumber)
  }
  return dailyAttemptByUser
}

function rankingPointsByPlayer(built: MultiplayerResultRows, pointsByUser: Map<string, number>): Record<string, number> {
  const playerIdByUserId = new Map(built.humans
    .map((player) => [text(player.auth_user_id), text(player.id)] as const)
    .filter((entry): entry is [string, string] => !!entry[0] && !!entry[1]))
  const rankingPointsByPlayerId: Record<string, number> = {}
  for (const row of built.rows) {
    const userId = String(row.user_id)
    const playerId = playerIdByUserId.get(userId)
    if (!playerId) continue
    rankingPointsByPlayerId[playerId] = pointsByUser.get(userId) ?? 0
  }
  return rankingPointsByPlayerId
}

// The Weekend multiplier that the result trigger stamps (0143:65). Read it when the caller's room
// row does not carry the column, so the settlement payload (and its hash) matches the stored rows.
async function roomWeekendMultiplier(admin: AdminClient, room: Row, roomId: string): Promise<unknown> {
  if (room.competition !== 'weekend' || room.weekend_points_multiplier != null) return room.weekend_points_multiplier
  const { data, error } = await admin.from('multiplayer_rooms').select('weekend_points_multiplier').eq('id', roomId).maybeSingle()
  if (error) throw new Error(error.message)
  return record(data).weekend_points_multiplier
}

async function persistMultiplayerResults(admin: AdminClient, room: Row, players: Row[], liveState: Row): Promise<void> {
  if (liveState.tournamentComplete !== true) return
  if (!multiplayerResultEngineAccepted(room, liveState, ENGINE_VERSION)) return
  const roomId = text(room.id)
  if (!roomId) return
  const built = buildMultiplayerResultRows({
    room,
    players,
    liveState,
    dailyAttemptByUser: await roomDailyAttempts(admin, roomId, room),
    fallbackEngineVersion: ENGINE_VERSION,
    now: new Date().toISOString(),
  })
  if (!built) return

  const mode = standingsWriteMode(Deno.env.get(MP_STANDINGS_WRITE))
  if (mode === 'on') {
    const settled = await settleMultiplayerRoom(admin, room, built, mode)
    if (settled) {
      if (settled.write.status === 'written' && settled.pointsByUser) {
        await attachRankingPoints(admin, built, liveState, rankingPointsByPlayer(built, settled.pointsByUser))
      }
      return
    }
    // Transaction 1 failed. Fail-open: write the results the legacy way; the sweeper settles them.
  }
  const legacy = await persistLegacyMultiplayerResults(admin, built, liveState)
  if (mode === 'shadow' && legacy.inserted) {
    const settled = await settleMultiplayerRoom(admin, room, built, mode)
    if (settled?.standings && legacy.totalsAfter) {
      const mismatches: Array<{ user_id: string; sql: number; writer: number }> = []
      for (const [userId, writer] of settled.standings.seasonTotals) {
        const sqlTotal = legacy.totalsAfter.get(userId) ?? 0
        if (sqlTotal !== writer) mismatches.push({ user_id: userId, sql: sqlTotal, writer })
      }
      for (const row of built.rows) {
        const userId = String(row.user_id)
        if (!settled.standings.seasonTotals.has(userId) && (legacy.totalsAfter.get(userId) ?? 0) !== 0) {
          mismatches.push({ user_id: userId, sql: legacy.totalsAfter.get(userId) ?? 0, writer: 0 })
        }
      }
      if (mismatches.length > 0) {
        console.error('mp-standings-shadow-mismatch', JSON.stringify({
          room_id: roomId,
          users: built.rows.length,
          mismatches: mismatches.length,
          // Ids only: no names, e-mails or tokens in logs.
          details: mismatches.slice(0, 20),
        }))
      }
    }
  }
}

/**
 * Settlement writer (transactions 1 and 2). Null when transaction 1 failed; a transaction 2
 * failure only leaves standings_applied_at null for the sweeper.
 */
async function settleMultiplayerRoom(
  admin: AdminClient,
  room: Row,
  built: MultiplayerResultRows,
  writeMode: SettlementWriteMode,
): Promise<SettleResult | null> {
  try {
    const payload = settlementPayload({
      roomId: built.roomId,
      roomCode: built.roomCode,
      competition: built.competition,
      weekendPointsMultiplier: await roomWeekendMultiplier(admin, room, built.roomId),
      finishedAt: new Date().toISOString(),
      rows: built.rows,
    })
    return await settleRoom(settlementSql(), payload, undefined, writeMode)
  } catch (error) {
    console.error('mp-settlement-results-failed', JSON.stringify({
      room_id: built.roomId,
      error: errorMessage(error).slice(0, 300),
    }))
    return null
  }
}

async function attachRankingPoints(admin: AdminClient, built: MultiplayerResultRows, liveState: Row, rankingPointsByPlayerId: Record<string, number>): Promise<void> {
  try {
    const expectedRound = int(liveState.roundNumber)
    if (expectedRound != null) {
      await attachRankingPointsToLiveState(admin, built.roomId, built.roomCode, expectedRound, rankingPointsByPlayerId)
    }
  } catch (error) {
    console.error('multiplayer-ranking-points-after-failed', error)
  }
}

async function persistLegacyMultiplayerResults(
  admin: AdminClient,
  built: MultiplayerResultRows,
  liveState: Row,
): Promise<{ inserted: boolean; totalsAfter: Map<string, number> | null }> {
  const { roomId, rows, seasonStartedAt } = built
  const { data: existing, error: existingError } = await admin
    .from('multiplayer_results')
    .select('id')
    .eq('room_id', roomId)
    .limit(1)
  if (existingError) throw new Error(existingError.message)
  if ((existing ?? []).length > 0) return { inserted: false, totalsAfter: null }

  if (rows.length === 0) return { inserted: false, totalsAfter: null }
  const userIds = rows.map((row) => String(row.user_id))
  let totalsBefore: Map<string, number> | null = null
  try {
    totalsBefore = await multiplayerRankingTotals(admin, userIds, seasonStartedAt)
  } catch (error) {
    // Rollout is migrations -> function. If the helper is not live yet, never trade a valid room
    // result for its optional end-screen notice.
    console.error('multiplayer-ranking-points-before-failed', error)
  }
  const { error } = await admin
    .from('multiplayer_results')
    .upsert(rows, { onConflict: 'room_id,user_id', ignoreDuplicates: true })
  if (error) {
    const campaignColumns = [
      'wins', 'draws', 'losses', 'gf', 'ga', 'camp_pts', 'camp_max_pts', 'camp_assists',
      'top_scorer', 'top_assister', 'best_squad', 'daily_challenge_key', 'daily_attempt',
      'stars', 'encyclopedia', 'season_started_at',
    ]
    const errorText = [error.message, error.details, error.hint].filter(Boolean).join(' ').toLowerCase()
    const missingCampaignColumn = (error.code === 'PGRST204' || error.code === '42703')
      && campaignColumns.some((column) => errorText.includes(column))
    if (!missingCampaignColumn) throw new Error(error.message)

    // Functions may roll out before the migration. PostgREST rejects the whole insert atomically
    // when its schema cache cannot see one of these columns, so retry the same result rows without
    // campaign data and let forward-only v3 scoring begin once the migration is present.
    console.error('multiplayer-results-campaign-columns-unavailable', error)
    const legacyRows = rows.map((row) => {
      const legacyRow: Row = { ...row }
      for (const column of campaignColumns) delete legacyRow[column]
      return legacyRow
    })
    const { error: retryError } = await admin
      .from('multiplayer_results')
      .upsert(legacyRows, { onConflict: 'room_id,user_id', ignoreDuplicates: true })
    if (retryError) throw new Error(retryError.message)
  }

  if (!totalsBefore) return { inserted: true, totalsAfter: null }
  try {
    const totalsAfter = await multiplayerRankingTotals(admin, userIds, seasonStartedAt)
    const pointsByUser = new Map<string, number>()
    for (const userId of userIds) pointsByUser.set(userId, (totalsAfter.get(userId) ?? 0) - (totalsBefore.get(userId) ?? 0))
    await attachRankingPoints(admin, built, liveState, rankingPointsByPlayer(built, pointsByUser))
    return { inserted: true, totalsAfter }
  } catch (error) {
    console.error('multiplayer-ranking-points-after-failed', error)
    return { inserted: true, totalsAfter: null }
  }
}

async function persistMultiplayerResultsSafely(admin: AdminClient, room: Row, players: Row[], liveState: Row): Promise<void> {
  try {
    await persistMultiplayerResults(admin, room, players, liveState)
  } catch (error) {
    console.error('multiplayer-results-persist-failed', error)
  }
}

async function persistMultiplayerHeadToHead(admin: AdminClient, room: Row, players: Row[], liveState: Row): Promise<void> {
  if (!multiplayerResultEngineAccepted(room, liveState, ENGINE_VERSION)) return
  const roomId = text(room.id)
  const competition = validCompetition(room.competition)
  if (!roomId || !competition) return

  const humans: MultiplayerHeadToHeadPlayer[] = await Promise.all(resultHumanPlayers(players).map(async (player) => {
    const authUserId = String(player.auth_user_id)
    return {
      id: String(player.id),
      authUserId,
      userKey: await publicUserKey(authUserId),
      displayName: cleanName(player.display_name),
      isMember: player.is_member === true,
    }
  }))
  if (humans.length < 2) return

  const rows = multiplayerHeadToHeadRows(
    roomId,
    competition,
    humans,
    liveState as MultiplayerHeadToHeadLiveState,
  )
  if (rows.length === 0) return
  const insertRows: Row[] = rows.map((row) => ({ ...row }))
  const { error } = await admin
    .from('multiplayer_head_to_head_matches')
    .upsert(insertRows, { onConflict: 'room_id,round_number,fixture_id', ignoreDuplicates: true })
  if (error) throw new Error(error.message)
}

// The head-to-head rows of a round are written once (upsert, duplicates ignored), but every ready
// click and every settle of the ready window called this again: hashing every human's key and
// sending the same rows. Each isolate now sends a round once; another isolate sends it once more,
// which the upsert ignores.
const persistedHeadToHeadRounds = new Set<string>()
const PERSISTED_HEAD_TO_HEAD_ROUNDS_MAX = 2000

async function persistMultiplayerHeadToHeadSafely(
  admin: AdminClient,
  room: Row,
  players: Row[],
  liveState: Row,
): Promise<void> {
  const roundKey = `${String(room.id ?? '')}:${String(liveState.roundNumber ?? '')}:${String(liveState.createdAt ?? '')}`
  if (persistedHeadToHeadRounds.has(roundKey)) return
  try {
    await persistMultiplayerHeadToHead(admin, room, players, liveState)
    if (persistedHeadToHeadRounds.size >= PERSISTED_HEAD_TO_HEAD_ROUNDS_MAX) persistedHeadToHeadRounds.clear()
    persistedHeadToHeadRounds.add(roundKey)
  } catch (error) {
    // H2H history is additive. A migration/function rollout skew must never block a live round.
    console.error('multiplayer-head-to-head-persist-failed', error)
  }
}

async function syncDraftReady(admin: AdminClient, roomId: string, now = new Date().toISOString()): Promise<void> {
  const { count: activeCount, error: activeError } = await admin
    .from('multiplayer_players')
    .select('id', { count: 'exact', head: true })
    .eq('room_id', roomId)
    .eq('is_cpu', false)
    .neq('draft_status', 'left')
  if (activeError) throw new Error(activeError.message)
  const { count: confirmedCount, error: confirmedError } = await admin
    .from('multiplayer_players')
    .select('id', { count: 'exact', head: true })
    .eq('room_id', roomId)
    .eq('is_cpu', false)
    .eq('draft_status', 'confirmed')
  if (confirmedError) throw new Error(confirmedError.message)

  if ((activeCount ?? 0) > 0 && (confirmedCount ?? 0) >= (activeCount ?? 0)) {
    const { error } = await admin.from('multiplayer_rooms')
      .update({ status: 'ready', updated_at: now })
      .eq('id', roomId)
      .eq('status', 'drafting')
    if (error) throw new Error(error.message)
  }
}

async function finalizeExpiredDraft(admin: AdminClient, room: Row, players?: Row[]): Promise<{ room: Row; players?: Row[] }> {
  if (text(room.status) !== 'drafting' || draftInitializing(room) || !draftExpired(room)) {
    return { room, ...(players ? { players } : {}) }
  }
  const startedAt = text(room.started_at)
  if (!startedAt) return { room, ...(players ? { players } : {}) }
  if (isLiveDraftRoom(room)) {
    // Settle every live round and store each human XI first. The private timeout path below then
    // finds no pending human, so nobody is marked 'left'.
    const livePlayers = players ?? await roomPlayers(admin, String(room.id))
    const forced = await forceFinishLiveDraft(liveDraftDatabase(admin), { room, players: livePlayers })
    if (forced.committed > 0) {
      invalidateCaches(room.code)
      players = undefined
    }
  }
  const now = new Date().toISOString()
  const currentPlayers = players ?? await roomPlayers(admin, String(room.id))
  const pending = currentPlayers
    .filter((player) => player.is_cpu !== true && !['confirmed', 'left'].includes(String(player.draft_status)))
  const occupiedSlots = new Set(
    currentPlayers
      .filter((player) => player.draft_status !== 'left')
      .map((player) => int(player.slot_number))
      .filter((slot): slot is number => slot != null),
  )
  const needsCpuFill = Array.from({ length: Number(room.capacity) }, (_, index) => index + 1)
    .some((slot) => !occupiedSlots.has(slot))
  let autoDrafts: Map<number, Row> | null = null
  let projectedFinalizedPlayers = currentPlayers
  if (pending.length > 0 || needsCpuFill) {
    const replayPools = await multiplayerReplayPool(admin, room)
    if (!replayPools) {
      console.error('[multiplayer-room] pool-unavailable expired-draft finalization blocked', String(room.competition ?? ''))
      throw new Error('draft-verifier-unavailable')
    }
    const pendingIds = new Set(pending.map((player) => String(player.id)))
    const capacity = Number(room.capacity)
    projectedFinalizedPlayers = currentPlayers.map((player) => pendingIds.has(String(player.id))
      ? { ...player, draft_status: 'left', slot_number: capacity + Number(player.slot_number) }
      : player)
    autoDrafts = cleanAutoDrafts(buildAuthoritativeMultiplayerAutoDraftsWithFallback(room, projectedFinalizedPlayers, cpuReplayPools(room, replayPools)))
    if (autoDrafts.size < capacity) throw new Error('missing-auto-drafts')
  }
  const { data, error } = await admin.rpc('finalize_expired_multiplayer_draft', {
    p_room_id: String(room.id),
    p_started_at: startedAt,
    p_now: now,
  }).single()
  if (error || !data) throw new Error(error?.message ?? 'draft-finalization-failed')
  let finalizedRoom = record(data)
  let finalizedPlayers = projectedFinalizedPlayers
  if (autoDrafts) {
    finalizedPlayers = await fillCpuSeats(admin, finalizedRoom, autoDrafts, projectedFinalizedPlayers)
  }
  await syncDraftReady(admin, String(room.id), now)
  finalizedRoom = await reconcileRoomPresence(admin, finalizedRoom, null, now)
  invalidateCaches(room.code)
  return { room: finalizedRoom, players: finalizedPlayers }
}

async function mergeExpiredLiveReady(admin: AdminClient, currentRoom: Row, players: Row[]): Promise<Row> {
  if (text(currentRoom.status) !== 'live') return currentRoom
  const roomId = String(currentRoom.id)
  const expectedRound = Number(currentRoom.current_round ?? 0)
  const liveState = record(currentRoom.live_state)
  if (!liveBroadcastExpired(currentRoom)) return currentRoom
  await persistMultiplayerHeadToHeadSafely(admin, currentRoom, players, liveState)
  const ready = liveReadyInfo(liveState, players)
  if (liveReadyExpired(currentRoom)) {
    for (const player of ready.confirmed) ready.readyPlayerIds.add(String(player.id))
  } else {
    for (const player of ready.active) {
      // An idle viewer keeps their seat but must not hold the next round open.
      if (!seenAfterCutoff(player, staleCutoff()) || player.presence_idle === true) ready.readyPlayerIds.add(String(player.id))
    }
  }
  if (!ready.changed && ready.readyPlayerIds.size === textArray(liveState.readyPlayerIds).length) return currentRoom

  const { data: mergedData, error: mergeError } = await admin.rpc('merge_multiplayer_live_ready', {
    p_room_id: roomId,
    p_expected_round: expectedRound,
    p_ready_player_ids: Array.from(ready.readyPlayerIds),
  }).single()
  if (mergeError || !mergedData) throw new Error(mergeError?.message ?? 'ready-merge-failed')
  currentRoom = record(mergedData)
  if (currentRoom.status !== 'live' || Number(currentRoom.current_round ?? 0) !== expectedRound) return currentRoom
  const mergedState = record(currentRoom.live_state)
  const mergedReady = liveReadyInfo(mergedState, players)
  const everyoneReady = liveMajorityReady(mergedReady.active, mergedReady.confirmed, mergedReady.readyPlayerIds)
  if (!everyoneReady) return currentRoom
  const now = new Date().toISOString()
  const nextStatus = mergedState.tournamentComplete === true ? 'finished' : 'ready'
  const { data: transitioned, error } = await admin.from('multiplayer_rooms')
    .update({ status: nextStatus, updated_at: now })
    .eq('id', roomId)
    .eq('status', 'live')
    .eq('current_round', expectedRound)
    .eq('updated_at', String(currentRoom.updated_at))
    .select('*')
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (transitioned && mergedState.tournamentComplete === true) {
    await persistMultiplayerResultsSafely(admin, currentRoom, players, mergedState)
  }
  invalidateCaches(currentRoom.code)
  return transitioned ? record(transitioned) : currentRoom
}

// The listing SQL does not return settings.liveDraft. The Weekend League card needs it: a live
// draft room has 16 human seats and a 3 minute lobby timer. This adds the flag to the weekend
// summaries, and the rotation draw of rotation rooms, so the lobby shows the mode before the start.
// The listing must never fail because of it, so an error keeps the SQL answer.
async function addLiveDraftFlags(admin: AdminClient, value: Row): Promise<Row> {
  const weekendIds = weekendSummaryRoomIds(value)
  if (weekendIds.length === 0) return value
  // The string type keeps the query builder from parsing the JSON path (TS2589).
  const selection: string = 'id,capacity,competition,live_draft:settings->>liveDraft,weekend_rotation:settings->weekendRotation,draft_kind:settings->>draftKind,pool:settings->>pool,format:settings->>format'
  const { data, error } = await admin
    .from('multiplayer_rooms')
    .select(selection)
    .in('id', weekendIds)
  if (error) {
    console.error('[multiplayer-room] live draft flag read failed', error.message)
    return value
  }
  const rows = (data ?? []).map(record)
  const liveIds = new Set(rows
    .filter((row) => text(row.live_draft) === String(LIVE_DRAFT_VERSION))
    .map((row) => String(row.id)))
  const rotations = new Map<string, Row>()
  for (const row of rows) {
    // Only a valid stored draw goes out, read through the same parser the engine uses.
    const rotation = weekendRotationOf({
      competition: row.competition,
      capacity: row.capacity,
      settings: { weekendRotation: row.weekend_rotation, draftKind: row.draft_kind, pool: row.pool, format: row.format },
    })
    if (rotation) rotations.set(String(row.id), { weekendRotation: row.weekend_rotation, ...rotation })
  }
  return flagWeekendRotationSummaries(flagLiveDraftSummaries(value, liveIds), rotations)
}

async function listPublic(admin: AdminClient, includePrivate = false) {
  // Private listings never read or populate the shared public cache.
  if (!includePrivate && publicListCache && publicListCache.expiresAt > Date.now()) return publicListCache.value
  const value = await addQuickPlay(admin, await addLiveDraftFlags(admin, await listPublicMultiplayerRooms(
    multiplayerWriteRpcAdapter(admin),
    new Date().toISOString(),
    includePrivate,
  )))
  if (!includePrivate) publicListCache = { expiresAt: Date.now() + PUBLIC_LIST_CACHE_TTL_MS, value }
  return value
}

async function listMyRooms(admin: AdminClient, user: AuthedUser) {
  const { data: seatData, error: seatError } = await admin
    .from('multiplayer_players')
    .select('id,room_id')
    .eq('auth_user_id', user.id)
    .eq('is_cpu', false)
    .neq('draft_status', 'left')
  if (seatError) throw new Error(seatError.message)

  const playerIdByRoomId = new Map<string, string>()
  for (const rawSeat of seatData ?? []) {
    const seat = record(rawSeat)
    const roomId = text(seat.room_id)
    const playerId = text(seat.id)
    if (roomId && playerId && !playerIdByRoomId.has(roomId)) playerIdByRoomId.set(roomId, playerId)
  }
  const roomIds = [...playerIdByRoomId.keys()]
  if (roomIds.length === 0) return { myRooms: [] }

  const { data: roomData, error: roomError } = await admin
    .from('multiplayer_rooms')
    .select('id,code,competition,capacity,status,creator_auth_user_id,updated_at')
    .in('id', roomIds)
    .neq('status', 'finished')
    .gte('updated_at', abandonedRoomCutoff())
  if (roomError) throw new Error(roomError.message)

  const myRooms = (roomData ?? []).map(record).map((room) => ({
    code: text(room.code) ?? '',
    competition: text(room.competition) ?? '',
    capacity: int(room.capacity) ?? 0,
    status: text(room.status) ?? '',
    role: text(room.creator_auth_user_id) === user.id ? 'host' as const : 'guest' as const,
    playerId: playerIdByRoomId.get(String(room.id)) ?? '',
    updatedAt: text(room.updated_at) ?? '',
  })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return { myRooms }
}

async function multiplayerPlayerProfile(admin: AdminClient, body: Row, user: AuthedUser | null) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  const targetPlayerId = text(body.target_player_id)
  if (!code || !targetPlayerId) throw new Error('invalid-profile-request')
  if (!!playerId !== !!playerToken) throw new Error('invalid-session')
  if (playerId && playerToken && !user) throw new Error('unauthorized')
  const session = await loadAdminRoomSession(admin, code, {
    playerId: playerId ?? undefined,
    playerToken: playerToken ?? undefined,
    authUserId: user?.id,
  })
  const players = session.players
  const target = players.find((player) => String(player.id) === targetPlayerId && player.is_cpu !== true)
  const targetUserId = text(target?.auth_user_id)
  if (!target || !targetUserId) throw new Error('player-not-found')

  if (awardsOnRequest()) {
    await Promise.all([
      awardClosedDailyArenaChampions(admin),
      awardClosedMultiplayerSeasons(admin),
      awardClosedArenaSeasons(admin),
    ])
  }

  const { data: medals, error } = await admin.rpc('multiplayer_room_player_medals', { p_user_id: targetUserId })
  if (error) {
    console.error('multiplayer-player-medals-read-failed', error)
    return { profile: { medals: [] } }
  }
  return { profile: { medals: medals ?? [] } }
}

async function assertDailyAttemptAvailable(admin: AdminClient, room: Row, userId: string, isMember: boolean): Promise<void> {
  const challenge = roomDailyChallenge(room)
  if (!challenge) return
  const { count, error } = await admin
    .from('multiplayer_daily_attempts')
    .select('id', { count: 'exact', head: true })
    .eq('challenge_key', challenge.key)
    .eq('user_id', userId)
  if (error) {
    // The kickoff reservation remains authoritative. A read failure here must not strand a
    // legitimate player during a staggered rollout; an unreserved extra result cannot rank.
    console.error('multiplayer-daily-attempt-preflight-failed', challenge.key, userId, error)
    return
  }
  if ((count ?? 0) >= multiplayerDailyAttemptLimit(isMember)) throw new Error('daily-attempts-used')
}

// options.quickPlay comes only from enterQuickRoom, never from the request: create_room cannot open a
// "Jogar agora" lobby, so the single queue stays single. A lobby of the queue has no creator: the
// member list and the create lock below are rules of a room someone creates, and neither applies
// to it, so the queue opens a lobby of any launched competition for an entrant of any tier.
// options.code is the code enterQuickRoom gives the queue's next lobby (multiplayerQuickPlayLobbyCode.ts).
async function createRoom(admin: AdminClient, body: Row, user: AuthedUser, options: { quickPlay?: QuickPlaySlot; code?: string | null } = {}) {
  if (body.competition === 'weekend' || body.weekendEventId) throw new Error('weekend-queue-only')
  const quickPlay = options.quickPlay ?? null
  const dailyChallenge = !quickPlay && body.dailyChallenge === true ? multiplayerDailyChallenge() : null
  // A direct create_room call must not open a daily room outside the windows.
  if (dailyChallenge && !isMultiplayerDailyWindowOpen()) throw new Error('arena-closed')
  const competition = quickPlay?.competition ?? dailyChallenge?.competition ?? validCompetition(body.competition)
  const visibility = dailyChallenge || quickPlay ? 'public' : validVisibility(body.visibility)
  const capacity = quickPlay?.capacity ?? dailyChallenge?.capacity ?? int(body.capacity)
  if (!competition || !visibility || !capacity) throw new Error('invalid-room')
  assertRoomSize(competition, capacity)
  const { league, mode } = multiplayerCompetitionConfig(competition)
  const formationId = dailyChallenge?.formationId ?? cleanFormationId(body.formationId)
  const clientRequestId = cleanClientId(body.clientRequestId)
  const identity = await multiplayerIdentity(admin, user, body.displayName)
  // The room takes the version live now (engine_version below): read the start of the next one.
  await refreshEngineSchedule(engineScheduleDb(admin))
  // A league of the next engine version has no pool, format or room on the version live now
  // (_shared/competitionLaunch.ts). The top-level catch logs the rejection. A store app whose binary
  // declares the league has it switched on whatever the date: its room plays the league's version.
  if (!leaguePlaysOnEngineVersion(league, liveEngineVersion()) && !storeBinaryDeclaresLeague(league, body.clientPlatform, body.clientStoreVersion)) throw new Error('competition-not-live')
  if (!canHostMultiplayerVisibility(visibility, identity.isMember)) throw new Error('member-required')
  if (dailyChallenge) {
    await assertDailyAttemptAvailable(admin, { settings: { dailyChallenge } }, user.id, identity.isMember)
  }
  if (!dailyChallenge && !quickPlay && multiplayerHostNeedsMember(competition) && !identity.isMember) throw new Error('member-required')
  // The launch rule of a season (_shared/multiplayerCreateLock.ts): while the lock of a competition
  // lasts, only its tier creates a room of it ('patron-required' in season 7 for the league rooms
  // and the Copa Sudamericana). The Libertadores has no lock: the member rule above is its only
  // gate. The moment is the clock of this server and the tier is the profile read above; the
  // request carries neither. Joining stays free (joinRoom has no such gate), and an Arena room has
  // no creator. The top-level catch logs the rejection.
  const createLockError = dailyChallenge ? null : multiplayerCreateLockError(multiplayerCreateLockAt(competition, Date.now()), identity)
  if (createLockError && !quickPlay) throw new Error(createLockError)
  let room: Row | null = null
  if (clientRequestId) room = await requestRoom(admin, clientRequestId, user.id)
  // The first entrant of the queue opens its lobby without owning it, so the queue counts as a join.
  if (!room) await (quickPlay ? assertCanJoinRoom(admin, user.id) : assertCanCreateRoom(admin, user.id))
  const engineVersion = leagueEngineVersionAtStart(league, liveEngineVersion())
  // The allocation row of this competition (src/data/catalogAdmission.ts), for a new private room
  // whose host reads that revision; hosted public rooms and the Arena never leave A, and a lobby of
  // the queue follows the policy of the queue (quickPlayCatalogAdmission, below).
  const allocated = !room && engineVersion === 8 && visibility === 'private'
    ? allocatedCatalogRevision(NEW_ROOM_CATALOG_REVISIONS, competition, league, body.stars === true)
    : LEGACY_CATALOG_REVISION
  const catalogGroup = allocated !== LEGACY_CATALOG_REVISION && supportsCatalogRevision(body, allocated)
    ? multiplayerReplayPoolGroup(competition) : null
  let catalogRef = catalogGroup ? catalogPoolRef(catalogGroup, allocated) : null
  // Admit B or C only if this function reads and verifies its object now. When Storage answers without
  // it (missing, unreadable or not the registered digest), nothing exists yet: no room row, seat,
  // offer, pin or hash, and no earlier attempt of this request (requestRoom found none). So the
  // new room is admitted on A, which every reader serves, and keeps A for good: admission is
  // decided once, here. A retry of this request after an uncertain answer finds its room above and
  // creates nothing; an exception from the read refuses the creation before any write. A room that
  // already exists is never moved to A: its start and its draft refuse until B is readable again.
  if (catalogRef && !await multiplayerReplayPool(admin, { competition, engine_version: engineVersion }, catalogRef)) {
    console.warn('[multiplayer-room] catalog-admission fallback', JSON.stringify({
      competition,
      unavailable: catalogRef.revision,
      path: catalogRef.path,
      admitted: LEGACY_CATALOG_REVISION,
    }))
    catalogRef = null
  }
  // "Jogar agora": the policy of the queue, read before the insert. It refuses an app that cannot
  // read the lobby it would open ('app-update-required') with nothing written.
  let quickAdmission = quickPlay && !room ? await quickPlayCatalogAdmission(admin, body, competition, league, engineVersion) : null
  let admissionTries = 0
  const lobbyCode = quickPlay ? options.code ?? null : null
  for (let tries = 0; tries < 5 && !room; tries++) {
    const code = lobbyCode ?? randomRoomCode()
    const admittedRef = quickAdmission ? quickAdmission.ref : catalogRef
    const { data, error } = await admin
      .from('multiplayer_rooms')
      .insert({
        code,
        visibility,
        competition,
        league,
        mode,
        capacity,
        seed: randomSeed(),
        // The version live now, kept by the room to the end (also past the start of the next one);
        // the league's first version when a store binary that declares it starts the room earlier.
        engine_version: engineVersion,
        // Host-chosen room character, sanitized: star mode trims the pool to heavyweights and the
        // play style applies to every XI, so both must be server state rather than client memory.
        settings: {
          ...(identity.isMember ? { memberRoom: true } : {}),
          // Admission is assigned at creation, not at kickoff: a lobby that admitted an old
          // client cannot be promoted to B by a host or during a staggered rollout.
          ...(admittedRef ? { catalogAdmission: admittedRef.revision } : {}),
          ...(quickPlay ? {
            // "Jogar agora": the normal style, chosen by nobody. The key marks the queue room.
            quickPlay: quickPlaySettings(quickPlay),
            // How this lobby was admitted, for the insert trigger alone (0264): it is not stored.
            ...(quickAdmission?.word ? { [QUICK_PLAY_ADMISSION_KEY]: quickAdmission.word } : {}),
          } : dailyChallenge ? {
            dailyChallenge,
            formationId: dailyChallenge.formationId,
            ...(dailyChallenge.stars ? { stars: true } : {}),
            ...(dailyChallenge.playStyle !== 'balanced' ? { playStyle: dailyChallenge.playStyle } : {}),
          } : {
            ...(body.stars === true ? { stars: true } : {}),
            ...(body.playStyle === 'defensive' || body.playStyle === 'offensive' ? { playStyle: body.playStyle } : {}),
          }),
          // The Arena and "Jogar agora" have no host, so their speed is fixed: fast, like the Weekend League.
          roundSpeed: !dailyChallenge && !quickPlay && body.speed === 'normal' ? 'normal' : 'fast',
          ...(!dailyChallenge && !quickPlay && body.encyclopedia === true ? { encyclopedia: true } : {}),
        },
        client_request_id: clientRequestId,
        creator_auth_user_id: user.id,
      })
      .select('*')
      .single()
    if (!error && data) room = record(data)
    else if (clientRequestId && uniqueViolation(error)) room = await requestRoom(admin, clientRequestId, user.id)
    else if (quickPlay && quickPlayAdmissionRefused(error)) {
      // The policy of the queue moved between the decision and this insert (a switch), or it was
      // not read: nothing was written. Decide again under the policy of now, a bounded number of
      // times; never a lobby on another code, and never one decided under an older policy.
      console.warn('[multiplayer-room] quick-play admission refused', JSON.stringify({ competition, code: error?.code ?? null, tries: admissionTries }))
      if (!quickPlayAdmissionMoved(error) || admissionTries++ >= QUICK_PLAY_ADMISSION_RETRIES) throw new Error('quick-play-policy-unavailable')
      quickAdmission = await quickPlayCatalogAdmission(admin, body, competition, league, engineVersion)
    }
    else if (error?.code !== '23505') throw new Error(error?.message ?? 'create-room-failed')
    // The queue's code is taken, and not by an earlier attempt of this request: another entrant
    // opened that lobby a moment ago (or some room holds the code). Nothing was written; the queue
    // seats the entrant in it or goes on to the code after it.
    if (!room && lobbyCode && uniqueViolation(error)) throw new Error('quick-lobby-taken')
  }
  if (!room) throw new Error('code-collision')
  // The new lobby, or the room an earlier attempt of this request created, as joinRoom takes it.
  requireRoomJoinCatalog(room, body)

  const token = text(body.playerToken) ?? crypto.randomUUID()
  const guestTokenHash = await tokenHash(token)
  const now = new Date().toISOString()
  let player: Row
  const { data: claimedPlayer, error: claimError } = await claimRoomSeat(admin, body, {
    p_room_id: String(room.id),
    p_auth_user_id: user.id,
    p_display_name: identity.displayName,
    p_formation_id: formationId,
    p_guest_token_hash: guestTokenHash,
    p_is_member: identity.isMember,
    p_is_admin: identity.isAdmin,
    p_now: now,
  })
  if (claimedPlayer) {
    player = record(claimedPlayer)
    // The queue: the entrants that lost the insert of this lobby take their seats in it at the same
    // moment as the one that opened it, which may come after them. enterQuickRoom goes on to the
    // next lobby of the chain.
    if (quickPlay && await returnHeldQuickPlaySeat(admin, room, player, identity.isPatron)) throw new Error('room-full')
  } else if (claimError?.message.includes('room-already-started')) {
    const existing = await activeUserPlayer(admin, String(room.id), user.id)
    if (!existing) throw new Error('room-already-started')
    const { data, error } = await admin.from('multiplayer_players').update({
      display_name: identity.displayName,
      guest_token_hash: guestTokenHash,
      is_member: identity.isMember,
      is_admin: identity.isAdmin,
      last_seen_at: now,
    }).eq('id', String(existing.id)).eq('auth_user_id', user.id)
      .neq('draft_status', 'left').select('*').maybeSingle()
    if (error || !data) throw new Error(error?.message ?? 'create-player-failed')
    player = record(data)
  }
  else throw new Error(claimError?.message ?? 'create-player-failed')
  room = (await loadAdminRoomSession(admin, String(room.code))).room
  const settings = { ...roomSettings(room) }
  if (identity.isMember) settings.memberRoom = true
  const { error: hostError } = await admin
    .from('multiplayer_rooms')
    .update({ host_player_id: text(room.host_player_id) ?? String(player.id), settings, updated_at: new Date().toISOString() })
    .eq('id', String(room.id))
    .eq('status', 'lobby')
    .eq('updated_at', String(room.updated_at))
  if (hostError) throw new Error(hostError.message)

  const snapshot = await snapshotIncludingPlayer(admin, String(room.code), String(player.id))
  return {
    snapshot,
    session: { roomCode: String(room.code), playerId: String(player.id), playerToken: token },
  }
}

async function weekendStatus(admin: AdminClient) {
  // The configuration of the edition (0143, 0180, 0193): multiplier, the Pix of the Patron champion and
  // of the member champion, and theme. Never rotation_draw.
  const { data, error } = await admin.from('weekend_league_events').select('id,starts_at,ends_at,patron_cutoff_at,points_multiplier,multiplier_starts_at,champion_pix_brl,champion_member_pix_brl,edition_theme,settled_at').eq('enabled', true)
    .lte('starts_at', new Date(Date.now() + 7 * 86400000).toISOString()).order('starts_at', { ascending: false }).limit(2)
  if (error) throw new Error(error.message)
  const events = (data ?? []).map(record)
  const now = Date.now()
  const event = events.find((e) => Date.parse(String(e.starts_at)) <= now) ?? events.at(-1)
  if (!event) return { event: null, ranking: [], ...weekendRotationStatus() }
  if (Date.parse(String(event.ends_at)) <= now && !event.settled_at) {
    const settled = await admin.rpc('settle_weekend_league', { p_event_id: String(event.id) })
    if (settled.error) console.error('weekend-settlement-failed', event.id, settled.error)
    if (settled.data === true) event.settled_at = new Date().toISOString()
  }
  // The ranking comes from weekend_league_ranking_cached (0211): the database scores the edition
  // once every 15 seconds while it runs and once every 10 minutes after the settlement. The 15 s
  // cache of this isolate did not spare the database: in production an isolate lives 39 s at the
  // median, so 44% of the status calls still paid the live ranking (355 ms mean).
  let ranking = await admin.rpc('weekend_league_ranking_cached', { p_event_id: String(event.id) })
  // A function deployed before the migration finds no such RPC (PGRST202): read the live ranking.
  if (ranking.error?.code === 'PGRST202') {
    ranking = await admin.rpc('weekend_league_ranking', { p_event_id: String(event.id) })
  }
  if (ranking.error) throw new Error(ranking.error.message)
  // Only a room that started without a full table holds the queue (0160). While a full room plays,
  // the card offers the next lobby, not the watch button.
  const active = await admin.from('multiplayer_rooms').select('code,settings').eq('competition', 'weekend').neq('status', 'finished').neq('status', 'lobby').order('created_at').limit(20)
  if (active.error) throw new Error(active.error.message)
  const holding = (active.data ?? []).map(record).find((room) => record(room.settings).weekendStartedFull !== true)
  return { event, ranking: ranking.data ?? [], weekendWatchCode: text(holding?.code), ...weekendRotationStatus() }
}

async function enterWeekendRoom(admin: AdminClient, body: Row, user: AuthedUser) {
  const liveDraft = weekendLiveDraftEnabled()
  const groups = weekendGroupsEnabled()
  const rotation = weekendRotationEnabled()
  // A client without the live draft screen cannot play a live room. This error opens its update prompt.
  if (liveDraft && body.liveDraft !== 1) throw new Error(CLIENT_BUILD_STALE_ERROR)
  // A client without the 16-seat group format would show wrong rounds and opponents.
  if (groups && body.weekendGroups !== 1) throw new Error(CLIENT_BUILD_STALE_ERROR)
  // A client without the rotation formats would show wrong rounds, tables and opponents.
  if (rotation && body.weekendRotation !== 1) throw new Error(CLIENT_BUILD_STALE_ERROR)
  const identity = await multiplayerIdentity(admin, user, body.displayName)
  // A new Weekend room takes the version live now (p_engine_version): read the start of the next one.
  await refreshEngineSchedule(engineScheduleDb(admin))
  const token = text(body.playerToken) ?? crypto.randomUUID()
  const params = {
    p_user_id: user.id, p_display_name: identity.displayName, p_token_hash: await tokenHash(token),
    p_is_member: identity.isMember, p_is_admin: identity.isAdmin, p_engine_version: liveEngineVersion(),
    p_live_draft: liveDraft,
    p_groups: groups,
  }
  // Only the server draws. The body has no say in the draft, the pool or the format.
  const { data, error } = rotation
    ? await admin.rpc('enter_weekend_league', { ...params, p_rotation: drawWeekendRoomRotation(liveDraft) })
    : await admin.rpc('enter_weekend_league', params)
  if (error || !data) throw new Error(error?.message ?? 'weekend-unavailable')
  const claimed = record(data)
  const watchCode = text(claimed.watchCode)
  if (watchCode) return { weekendWatchCode: watchCode }
  const code = String(claimed.code)
  const playerId = String(claimed.playerId)
  const session = { roomCode: code, playerId, playerToken: token }
  const snapshot = await snapshotIncludingPlayer(admin, code, playerId)
  // The entrant that fills a live or rotation room starts it. The next entrant then opens a new lobby.
  const room = record(snapshot.room)
  const seated = humanPlayers(snapshot.players).length
  if (room.status === 'lobby' && startsWhenSeatsFill(room) && seated >= liveDraftHumanCap(room, Number(room.capacity))) {
    try {
      const started = await startDraft(admin, { code, playerId, playerToken: token, _authUserId: user.id })
      return { snapshot: started.snapshot, session }
    } catch (error) {
      console.error('[multiplayer-room] weekend full start failed', error instanceof Error ? error.message : String(error))
    }
  }
  return { snapshot, session }
}

async function enterDailyRoom(admin: AdminClient, body: Row, user: AuthedUser) {
  if (awardsOnRequest()) {
    await awardClosedDailyArenaChampions(admin)
    await awardClosedArenaSeasons(admin)
  }
  // New entries are accepted only inside the fixed Brasília windows. Rooms that already exist keep running.
  if (!isMultiplayerDailyWindowOpen()) throw new Error('arena-closed')
  const challenge = multiplayerDailyChallenge()
  const listing = await listPublic(admin)
  const summaries = Array.isArray(listing.rooms) ? listing.rooms.map(record) : []
  const candidates = summaries.filter((summary) => {
    const room = record(summary.room)
    const settings = record(room.settings)
    return text(record(settings.dailyChallenge).key) === challenge.key
      && text(room.status) === 'lobby'
      && (int(summary.humanCount) ?? 0) < (int(room.capacity) ?? 0)
  })

  for (const summary of candidates) {
    const code = normalizeCode(record(summary.room).code)
    if (!code) continue
    try {
      return await joinRoom(admin, { ...body, code, formationId: challenge.formationId }, user)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message !== 'room-full' && message !== 'room-already-started' && message !== 'player-left') throw error
    }
  }

  return createRoom(admin, {
    ...body,
    dailyChallenge: true,
    visibility: 'public',
    competition: challenge.competition,
    capacity: challenge.capacity,
    formationId: challenge.formationId,
  }, user)
}

// "Jogar agora": gives back a seat held for a Patrono that a claim gave to an entrant without one.
//
// The count an entrant reads before its claim (quickPlayHasSeatFor) does not hold the seats when
// entrants arrive together: all of them read the same count, and all of them claim. The claim is
// one at a time and gives the lowest free seat of the lobby (claim_multiplayer_room_seat, 0075), so
// the seat it gave says what the lobby had at that moment (quickPlaySeatIsHeld). A held seat goes
// back at once through the lobby leave of the presence reconciliation, which runs under the lock of
// the claim and only while the room is a lobby, and the entrant finds the lobby full, as it would
// have with a count read a moment later. No migration, and no entrant alone ever gets here: with
// the count below the limit the lowest free seat is below it too.
//
// Returns whether the seat went back. It stays when the room left the lobby in between (a start
// that read the seats in those milliseconds) or when the leave fails: the account is seated then,
// and taking the seat from it would hurt more than one seat of the reserve. Each case leaves a log.
async function returnHeldQuickPlaySeat(admin: AdminClient, room: Row, player: Row, isPatron: boolean): Promise<boolean> {
  if (!roomQuickPlay(room)) return false
  const slot = int(player.slot_number)
  const capacity = Number(room.capacity)
  if (slot == null || !quickPlaySeatIsHeld(slot, capacity, isPatron)) return false
  const evidence = { code: text(room.code), slot, capacity }
  try {
    const status = text((await reconcileRoomPresence(admin, room, String(player.id))).status)
    // A lobby that closed in the same reconciliation (nobody else was left in it) took the leave too.
    if (status !== 'lobby' && status !== 'finished') {
      console.warn('[multiplayer-room] quick-play held seat kept', JSON.stringify({ ...evidence, reason: 'room-started', status }))
      return false
    }
  } catch (error) {
    console.error('[multiplayer-room] quick-play held seat kept', JSON.stringify({ ...evidence, reason: error instanceof Error ? error.message : String(error) }))
    return false
  }
  console.warn('[multiplayer-room] quick-play held seat returned', JSON.stringify(evidence))
  return true
}

// The seats of a queue lobby, with what presence needs (playersWithEmbeddedPresence).
// The string type keeps the query builder from parsing the embed (TS2589).
const QUICK_PLAY_LOBBY_SELECT: string = `id,code,status,competition,capacity,created_at,settings,players:multiplayer_players!multiplayer_players_room_id_fkey(auth_user_id,is_cpu,draft_status,last_seen_at,${PLAYER_PRESENCE_SELECT})`

type QuickLobby = QuickPlayLobby & { room: Row }

// The open lobbies of "Jogar agora", with who sits in each and who is still there.
//
// Only lobbies are read: a room in draft or in play takes nobody, and one its players walked away
// from stays unfinished until the cleanup closes it (6 h idle), so dozens of them pile up on a busy
// day. They must never push the open lobby out of the read. The newest lobbies come first: a lobby is
// opened only when no other takes the entrant, so the lobby with people in it is among the newest,
// and the ones left behind by a closed tab are older than it. Rooms the cleanup is about to close
// are out, as in the seat limits (assertCanJoinRoom).
async function quickPlayLobbies(admin: AdminClient): Promise<QuickLobby[]> {
  const { data, error } = await admin
    .from('multiplayer_rooms')
    .select(QUICK_PLAY_LOBBY_SELECT)
    .eq('status', 'lobby')
    .not('settings->quickPlay', 'is', null)
    .gte('updated_at', abandonedRoomCutoff())
    .order('created_at', { ascending: false })
    .limit(QUICK_PLAY_LOBBY_READ_LIMIT)
  if (error) throw new Error(error.message)
  const cutoff = staleCutoff()
  // The filters again, in code: what the queue does must not depend on the query alone.
  return ((data ?? []) as unknown[]).map(record)
    .filter((room) => quickPlayRoomCompetition(room) !== null && text(room.status) === 'lobby')
    .map((room) => {
      const humans = humanPlayers(playersWithEmbeddedPresence(Array.isArray(room.players) ? room.players.map(record) : []))
      return {
        room,
        createdAt: text(room.created_at) ?? '',
        capacity: int(room.capacity) ?? 0,
        humans: humans.length,
        // A seat not seen since the presence cutoff leaves at the next reconciliation of the lobby.
        present: humans.filter((player) => seenAfterCutoff(player, cutoff)).length,
      }
    })
}

// The unfinished "Jogar agora" room where the account sits, newest first. It starts from the
// account's own seats (a handful of rows), never from a list of rooms: however many quick rooms are
// open, the account finds its seat and never takes a second one.
async function ownQuickPlayRooms(admin: AdminClient, userId: string): Promise<Row[]> {
  const { data: seats, error: seatsError } = await admin
    .from('multiplayer_players')
    .select('room_id')
    .eq('auth_user_id', userId)
    .eq('is_cpu', false)
    .neq('draft_status', 'left')
  if (seatsError) throw new Error(seatsError.message)
  const roomIds = [...new Set((seats ?? []).map((seat) => text(record(seat).room_id)).filter((id): id is string => !!id))]
  if (roomIds.length === 0) return []
  const { data, error } = await admin
    .from('multiplayer_rooms')
    .select('id,code,status,created_at,settings')
    .in('id', roomIds)
    .neq('status', 'finished')
    .not('settings->quickPlay', 'is', null)
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown[]).map(record)
    .filter((room) => roomIds.includes(String(room.id)) && roomQuickPlay(room) !== null && text(room.status) !== 'finished')
    .sort((left, right) => String(right.created_at ?? '').localeCompare(String(left.created_at ?? '')))
}

// The rows the queue reads to open its next lobby: the newest room of the queue, and a room by code.
const QUICK_PLAY_CHAIN_SELECT = 'id,code,status,competition,created_at,updated_at,settings'
const QUICK_PLAY_ROOM_STATUSES = ['lobby', 'drafting', 'ready', 'live', 'finished']

// The newest room of the queue, whatever its status: the code of the next lobby follows from its
// code (multiplayerQuickPlayLobbyCode.ts). Every status is listed so the read runs on the index of
// the public rooms (visibility, status, created_at); finished rooms are deleted within a day.
async function newestQuickRoom(admin: AdminClient): Promise<Row | null> {
  const { data, error } = await admin
    .from('multiplayer_rooms')
    .select(QUICK_PLAY_CHAIN_SELECT)
    .eq('visibility', 'public')
    .in('status', QUICK_PLAY_ROOM_STATUSES)
    .not('settings->quickPlay', 'is', null)
    .order('created_at', { ascending: false })
    .order('code', { ascending: true })
    .limit(1)
  if (error) throw new Error(error.message)
  const room = ((data ?? []) as unknown[]).map(record).find((row) => roomQuickPlay(row) !== null)
  return room ?? null
}

async function quickRoomByCode(admin: AdminClient, code: string): Promise<Row | null> {
  const { data, error } = await admin.from('multiplayer_rooms').select(QUICK_PLAY_CHAIN_SELECT).eq('code', code).maybeSingle()
  if (error) throw new Error(error.message)
  return data ? record(data) : null
}

// A room of the chain an entrant may take a seat in: a lobby of the queue that the cleanup is not
// about to close (as quickPlayLobbies reads them). A room of another kind that holds a code of the
// chain is passed over, never joined.
function quickChainLobby(room: Row | null): room is Row {
  if (!room || roomQuickPlay(room) === null || text(room.status) !== 'lobby') return false
  const updated = Date.parse(String(room.updated_at ?? ''))
  return !Number.isFinite(updated) || updated >= Date.parse(abandonedRoomCutoff())
}

// A lobby of the queue that was inserted a moment ago and has nobody in it yet. The entrant that
// opened it claims its seat right after the insert (createRoom); the entrants that lost that insert
// read the lobby in between. Their join takes a seat in it and leaves the reconciliation, which
// would close it as an empty lobby, to a later read: the burst then stays in the lobby it opened
// instead of moving one lobby on. Past QUICK_PLAY_LOBBY_OPENING_MS an empty lobby is one nobody is
// coming to, and it closes as before.
function quickLobbyOpening(room: Row, players: Row[]): boolean {
  if (roomQuickPlay(room) === null || text(room.status) !== 'lobby' || humanPlayers(players).length > 0) return false
  const age = Date.now() - Date.parse(String(room.created_at ?? ''))
  return Number.isFinite(age) && age < QUICK_PLAY_LOBBY_OPENING_MS
}

// Whether a lobby of the queue is one the queue is filling right now: somebody is present in it, or
// it is being opened. Read from its seats at this moment, not from a listing read earlier.
async function quickLobbyHoldsSomeone(admin: AdminClient, room: Row): Promise<boolean> {
  const id = text(room.id)
  if (!id || text(room.status) !== 'lobby') return false
  const players = await roomPlayers(admin, id)
  return quickLobbyOpening(room, players) || onlineHumanPlayers(players, staleCutoff()).length > 0
}

// "Jogar agora" (single queue). The entrant goes back to the quick room it already sits in, or takes
// a seat in the open lobby with the most people that has one for it, or opens the next lobby with the
// competition of the rotation (multiplayerQuickPlay.ts): any launched competition, whatever the tier
// of the entrant. The body chooses nothing but the entrant's formation. A Patrono may take the last
// QUICK_PLAY_PATRON_SEATS seats of a lobby, so it enters the lobby that starts first while the
// others open the next one.
//
// Entrants that open the next lobby at the same moment open the same one: its code follows from the
// newest room of the queue (multiplayerQuickPlayLobbyCode.ts), so they insert the same code and the
// unique code of the table lets one insert in. The others find that lobby and take a seat in it,
// whatever slot of the rotation each of them read: the lobby plays the competition it opened with.
async function enterQuickRoom(admin: AdminClient, body: Row, user: AuthedUser) {
  // The queue opens with the season (multiplayerQuickPlayLaunch.ts): read the moment, then refuse
  // before any other read or write. The top-level catch logs the rejection.
  await refreshEngineSchedule(engineScheduleDb(admin))
  if (!quickPlayIsLive()) throw new Error('quick-play-not-live')
  const identity = await multiplayerIdentity(admin, user, body.displayName)
  const entry: Row = { ...body, displayName: identity.displayName }
  const skippable = new Set(['room-full', 'room-already-started', 'player-left', 'room-not-found', 'room-engine-version-mismatch'])
  // A store app takes a seat only in a lobby of a league its binary declares (joinRoom refuses the
  // others before any write). It goes on to the next lobby, so it still finds a lobby it can play
  // when the fullest one is not. When none takes it while a lobby it cannot play is forming, it is
  // asked to update: it never opens a lobby beside the one the queue is filling.
  let updateRequired = false
  const seated = async (result: Awaited<ReturnType<typeof joinRoom>>, openedRoom: boolean) => {
    await recordQuickPlayEntry(admin, record(result.snapshot?.room), user.id, identity.isPatron, openedRoom)
    return result
  }
  const tried = new Set<string>()
  // The lobbies that refused this app while nobody was in them.
  const passedOver = new Set<string>()
  // `forming`: people are in the lobby, or it was opened a moment ago and its first entrant is on
  // the way to its seat (a lobby nobody is in any more holds no app back).
  const enter = async (room: Row, forming = true) => {
    const code = normalizeCode(room.code)
    if (!code) return null
    if (tried.has(code)) {
      // A lobby this app cannot play was passed over with nobody in it, and here it is again on the
      // way to the lobby after it. `tried` spares a second join, never the question: when somebody
      // sat in it since, the queue is filling that lobby and this app opens none beside it.
      if (forming && passedOver.has(code) && await quickLobbyHoldsSomeone(admin, room)) updateRequired = true
      return null
    }
    tried.add(code)
    try {
      const result = await joinRoom(admin, { ...entry, code }, user)
      // A room everyone walked away from closes at this very read (the presence reconciliation of
      // the join). The seat is still the account's, but it is no room to go back to.
      if (text(record(result.snapshot?.room).status) === 'finished') return null
      return await seated(result, false)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message === 'app-update-required') {
        if (forming) updateRequired = true
        else passedOver.add(code)
        return null
      }
      if (!skippable.has(message)) throw error
      return null
    }
  }
  for (const own of await ownQuickPlayRooms(admin, user.id)) {
    const result = await enter(own)
    if (result) return result
  }
  for (const lobby of quickPlayLobbyOrder(await quickPlayLobbies(admin), identity.isPatron)) {
    // A lobby inserted a moment ago with no seat taken yet is being opened (quickLobbyOpening): it
    // is the lobby the queue fills, as much as one with people in it.
    const result = await enter(lobby.room, lobby.present > 0 || (lobby.humans === 0 && quickLobbyOpening(lobby.room, [])))
    if (result) return result
  }
  // The next lobby plays the slot of this moment, among the competitions live on the engine version
  // live now (read at the top of this function).
  const slot = quickPlaySlot(Date.now(), liveEngineVersion())
  // A store app opens a lobby only of a competition its binary declares, as it takes a seat only in
  // one (joinRoom, _shared/competitionLaunch.ts). It is asked to update, and the queue opens no
  // other competition for it: what a request says about its app never picks the competition, and
  // the queue stays one line. Nor does it open a lobby beside a forming one it cannot play
  // (updateRequired). The top-level catch logs the rejection.
  if (updateRequired || !storeAppShowsLeague(multiplayerCompetitionConfig(slot.competition).league, body.clientPlatform, body.clientStoreVersion)) throw new Error('app-update-required')
  // The request id finds the lobby an earlier attempt of this request opened (createRoom).
  let request: unknown = entry.clientRequestId
  const open = async (code: string | null) => {
    // A lobby of the chain that this app cannot play was opened a moment ago (see above).
    if (updateRequired) throw new Error('app-update-required')
    return seated(await createRoom(admin, { ...entry, clientRequestId: request, visibility: 'public' }, user, { quickPlay: slot, code }), true)
  }
  // The key of the chain is a secret of this server (never sent anywhere). Without it the lobby
  // gets a random code, as before the chain.
  const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!secret) {
    console.warn('[multiplayer-room] quick-play lobby chain unavailable', JSON.stringify({ reason: 'no-key' }))
    return open(null)
  }
  // The newest room of the queue. When it is a lobby that came after the lobby read above (another
  // entrant opened it a moment ago), it is the queue: take a seat in it.
  const newest = await newestQuickRoom(admin)
  if (quickChainLobby(newest)) {
    const result = await enter(newest)
    if (result) return result
  }
  let previous = newest ? normalizeCode(newest.code) : null
  for (let step = 0; step < QUICK_PLAY_LOBBY_CHAIN_STEPS; step++) {
    const code = await quickPlayLobbyCode(secret, previous)
    let room = await quickRoomByCode(admin, code)
    if (!room) {
      try {
        return await open(code)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // The lobby this request opened (now, or in an earlier attempt of the request) closed
        // before the account took its seat: a lobby with nobody in it closes at the first presence
        // reconciliation, which another entrant's join can run in between. The account holds no
        // seat there. Look at this code again, without the request id that names that closed
        // lobby: the code after it, or the lobby another entrant opened there, takes the account.
        // 'room-full': the entrants that lost the insert took every seat this account may take
        // before it took its own, and the seat it got went back (returnHeldQuickPlaySeat). The
        // same way out: this code again, which now is a full lobby, and then the code after it.
        if (message === 'room-already-started' || message === 'room-full') {
          request = null
          continue
        }
        if (message !== 'quick-lobby-taken') throw error
        // Another entrant inserted this code between the read and the insert: its lobby.
        room = await quickRoomByCode(admin, code)
      }
    }
    if (quickChainLobby(room)) {
      const result = await enter(room)
      if (result) return result
    }
    // That lobby takes nobody more (full, started), or the code is some other room's: the next code.
    previous = code
  }
  // A burst opened more lobbies than the chain looks at: leave evidence, and still seat the entrant.
  console.warn('[multiplayer-room] quick-play lobby chain exhausted', JSON.stringify({ from: newest ? normalizeCode(newest.code) : null, steps: QUICK_PLAY_LOBBY_CHAIN_STEPS }))
  return open(null)
}

// One row per account and quick room (0209), for the measurement of the queue. A resumed seat keeps
// its first row. Fail-open: the seat is already taken, so a failed write only leaves a log line.
async function recordQuickPlayEntry(admin: AdminClient, room: Row, userId: string, isPatron: boolean, openedRoom: boolean): Promise<void> {
  // The competition the room plays (its own column), not the one of its mark.
  const competition = quickPlayRoomCompetition(room)
  const roomId = text(room.id)
  if (!competition || !roomId) return
  try {
    const { error } = await admin.from('multiplayer_quick_play_entries').upsert({
      room_id: roomId,
      user_id: userId,
      competition,
      is_patron: isPatron,
      opened_room: openedRoom,
    }, { onConflict: 'room_id,user_id', ignoreDuplicates: true })
    if (error) console.error('[multiplayer-room] quick play entry write failed', error.message)
  } catch (error) {
    console.error('[multiplayer-room] quick play entry write failed', error instanceof Error ? error.message : String(error))
  }
}

// The queue as the lobby button shows it: the forming lobby (the one with the most people present),
// or the competition the next one will open with. A forming lobby keeps the competition it opened
// with, whatever the slot of this moment. The listing carries it, so the button costs no request.
function quickPlayStatus(lobbies: QuickLobby[], playing: number, nowMs = Date.now()): Row {
  const slot = quickPlaySlot(nowMs, liveEngineVersion(nowMs))
  const forming = quickPlayFormingLobby(lobbies)
  return {
    competition: (forming ? quickPlayRoomCompetition(forming.room) : null) ?? slot.competition,
    capacity: forming ? forming.capacity || slot.capacity : slot.capacity,
    code: forming ? normalizeCode(forming.room.code) : null,
    humans: forming ? forming.present : 0,
    lobbyReadyAt: forming ? text(roomSettings(forming.room).lobbyReadyAt) : null,
    playing,
    nextCompetition: slot.next,
    slotEndsAt: new Date(slot.endsAt).toISOString(),
    patronSeats: QUICK_PLAY_PATRON_SEATS,
  }
}

// Marks the quick rooms of a listing (the listing SQL does not return their settings), so the lobby
// shows them as the queue's rooms, and adds the queue status. Before the queue opens the listing
// goes out as it came. The listing never fails because of the queue: when its read fails, the
// status goes out with no forming lobby (the button still enters the right one) and no room is
// marked, so the queue block of an open lobby does not come and go with a failed read.
async function addQuickPlay(admin: AdminClient, value: Row): Promise<Row> {
  await refreshEngineSchedule(engineScheduleDb(admin))
  if (!quickPlayIsLive()) return value
  const summaries = (list: unknown) => Array.isArray(list) ? list.map(record) : []
  const listedIds = [...new Set([...summaries(value.rooms), ...summaries(value.activeRooms)]
    .map((summary) => text(record(summary.room).id))
    .filter((id): id is string => !!id))]
  let lobbies: QuickLobby[]
  let marks: Map<string, ReturnType<typeof roomQuickPlay>>
  try {
    // The marks of the listed rooms are read by their ids, so no other room can hide them.
    const [openLobbies, listed] = await Promise.all([
      quickPlayLobbies(admin),
      listedIds.length === 0
        ? Promise.resolve([] as Row[])
        : admin.from('multiplayer_rooms').select('id,settings').in('id', listedIds).not('settings->quickPlay', 'is', null)
          .then(({ data, error }) => {
            if (error) throw new Error(error.message)
            return ((data ?? []) as unknown[]).map(record)
          }),
    ])
    lobbies = openLobbies
    marks = new Map(listed.map((room) => [String(room.id), roomQuickPlay(room)]))
  } catch (error) {
    console.error('[multiplayer-room] quick play read failed', error instanceof Error ? error.message : String(error))
    return { ...value, quickPlay: quickPlayStatus([], 0) }
  }
  const mark = (list: unknown) => Array.isArray(list)
    ? list.map((raw) => {
      const summary = record(raw)
      const room = record(summary.room)
      const quick = marks.get(String(room.id))
      return quick ? { ...summary, room: { ...room, settings: { ...record(room.settings), quickPlay: quick } } } : raw
    })
    : list
  // Quick rooms in draft or in play, among the active rooms of the listing.
  const playing = summaries(value.activeRooms).filter((summary) => marks.get(String(record(summary.room).id))).length
  return { ...value, rooms: mark(value.rooms), activeRooms: mark(value.activeRooms), quickPlay: quickPlayStatus(lobbies, playing) }
}

async function fillCpuSeats(
  admin: AdminClient,
  room: Row,
  autoDrafts: Map<number, Row>,
  currentPlayers?: Row[],
): Promise<Row[]> {
  const roomId = String(room.id)
  const capacity = Number(room.capacity)
  const players = currentPlayers ?? await roomPlayers(admin, roomId)
  const occupiedSlots = new Set(
    players
      .filter((p) => p.draft_status !== 'left')
      .map((p) => Number(p.slot_number))
      .filter((n) => Number.isInteger(n)),
  )
  const now = new Date().toISOString()
  const rows: Row[] = []
  for (let slot = 1; slot <= capacity; slot++) {
    if (occupiedSlots.has(slot)) continue
    const draft = autoDrafts.get(slot)
    const xi = safeXI(draft?.xi)
    if (!draft || !xi) throw new Error(`missing-cpu-draft:${slot}`)
    const cpuRow = {
      room_id: roomId,
      slot_number: slot,
      auth_user_id: null,
      display_name: cleanName(draft.displayName ?? cpuName(validCompetition(room.competition) ?? 'brasileirao', slot)),
      display_names: cleanDisplayNames(draft.displayNames),
      formation_id: DEFAULT_FORMATION_ID,
      is_cpu: true,
      is_member: false,
      is_admin: false,
      guest_token_hash: `${CPU_TOKEN_PREFIX}${roomId}:${slot}`,
      draft_status: 'confirmed',
      picks_count: 11,
      average: averageFromXI(xi),
      xi,
      confirmed_at: now,
      last_seen_at: now,
    }
    rows.push(cpuRow)
  }
  if (rows.length > 0) {
    const { error } = await admin
      .from('multiplayer_players')
      .upsert(rows, { onConflict: 'room_id,slot_number' })
    if (error) throw new Error(error.message)
  }
  return roomPlayers(admin, roomId)
}

async function storeHumanFallbackDrafts(admin: AdminClient, roomId: string, players: Row[], autoDrafts: Map<number, Row>, now: string): Promise<void> {
  for (const player of humanPlayers(players)) {
    const slot = int(player.slot_number)
    const draft = slot == null ? null : autoDrafts.get(slot)
    const xi = safeXI(draft?.xi)
    if (!slot || !draft || !xi) throw new Error(`missing-human-fallback-draft:${slot ?? 'unknown'}`)
    const { error } = await admin
      .from('multiplayer_players')
      .update({
        picks_count: 0,
        average: averageFromXI(xi),
        xi,
        confirmed_at: null,
        last_seen_at: now,
      })
      .eq('id', String(player.id))
    if (error) throw new Error(error.message)
  }
}

async function joinRoom(admin: AdminClient, body: Row, user: AuthedUser) {
  const code = normalizeCode(body.code)
  if (!code) throw new Error('invalid-code')
  let session = await loadAdminRoomSession(admin, code)
  let room = session.room
  requireRoomJoinCatalog(room, body)
  if (room.competition === 'weekend') {
    const existing = await activeUserPlayer(admin, String(room.id), user.id)
    if (!existing || existing.draft_status === 'left') throw new Error('weekend-queue-only')
  }
  // A store app takes a seat only in a competition its binary declares
  // (_shared/competitionLaunch.ts). The website and a current app pass.
  if (!storeAppShowsLeague(room.league, body.clientPlatform, body.clientStoreVersion)) throw new Error('app-update-required')
  const token = text(body.playerToken)
  const playerId = text(body.playerId)
  const formationId = roomDailyChallenge(room)?.formationId ?? cleanFormationId(body.formationId)
  const identity = await multiplayerIdentity(admin, user, body.displayName)
  if (token && playerId) {
    try {
      const player = await resolveRoomSessionPlayer(session, {
        playerId,
        playerToken: token,
        authUserId: user.id,
        allowUnowned: true,
      }) as Row
      const ownerUserId = text(player.auth_user_id)
      if (ownerUserId && ownerUserId !== user.id) throw new Error('session-owner-mismatch')
      if (player.draft_status === 'left' && room.status !== 'lobby') {
        assertRoomSessionPlayerActive(player, room)
      }
      if (player.draft_status === 'left') await assertCanJoinRoom(admin, user.id)
      const now = new Date().toISOString()
      const guestTokenHash = await tokenHash(token)
      let sessionPlayer: Row | null = null
      if (room.status === 'lobby') {
        const { data, error } = await claimRoomSeat(admin, body, {
          p_room_id: String(room.id),
          p_auth_user_id: user.id,
          p_display_name: identity.displayName,
          p_formation_id: formationId,
          p_guest_token_hash: guestTokenHash,
          p_is_member: identity.isMember,
          p_is_admin: identity.isAdmin,
          p_now: now,
        })
        if (error && !error.message.includes('room-already-started')) throw new Error(error.message)
        if (data) sessionPlayer = record(data)
        else {
          session = await loadAdminRoomSession(admin, code)
          room = session.room
        }
      }
      requireRoomJoinCatalog(room, body)
      if (!sessionPlayer) {
        const { data, error } = await admin.from('multiplayer_players').update({
          display_name: identity.displayName,
          is_member: identity.isMember,
          is_admin: identity.isAdmin,
          auth_user_id: user.id,
          guest_token_hash: guestTokenHash,
          last_seen_at: now,
        }).eq('id', String(player.id)).neq('draft_status', 'left').select('*').maybeSingle()
        if (error || !data) throw new Error(error?.message ?? 'player-left')
        sessionPlayer = record(data)
      }
      session = {
        room,
        players: session.players.map((current) => String(current.id) === String(sessionPlayer.id) ? sessionPlayer : current),
        player: sessionPlayer,
      }
      session = await settleAdminRoomSession(admin, session)
      room = session.room
      await restoreCreatorHostDuringGrace(admin, room, sessionPlayer, now)
      return {
        snapshot: await snapshotIncludingPlayer(admin, code, String(sessionPlayer.id)),
        session: { roomCode: code, playerId: String(sessionPlayer.id), playerToken: token },
      }
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'player-not-found') throw error
    }
  }

  // A lobby of the queue being opened is not reconciled: a lobby with nobody in it closes at its
  // first reconciliation, and the entrant that opened this one is on its way to its seat.
  if (!quickLobbyOpening(room, session.players)) session = await settleAdminRoomSession(admin, session)
  room = session.room
  const existing = activeRoomSessionPlayer(session.players, user.id)
  if (existing) {
    const now = new Date().toISOString()
    const guestToken = crypto.randomUUID()
    const guestTokenHash = await tokenHash(guestToken)
    let player: Row | null = null
    if (room.status === 'lobby') {
      const { data, error } = await claimRoomSeat(admin, body, {
        p_room_id: String(room.id),
        p_auth_user_id: user.id,
        p_display_name: identity.displayName,
        p_formation_id: formationId,
        p_guest_token_hash: guestTokenHash,
        p_is_member: identity.isMember,
        p_is_admin: identity.isAdmin,
        p_now: now,
      })
      if (error && !error.message.includes('room-already-started')) throw new Error(error.message)
      if (data) player = record(data)
      else room = (await loadAdminRoomSession(admin, code)).room
    }
    if (!player) {
      const { data, error } = await admin.from('multiplayer_players').update({
        display_name: identity.displayName,
        is_member: identity.isMember,
        is_admin: identity.isAdmin,
        guest_token_hash: guestTokenHash,
        last_seen_at: now,
      }).eq('id', String(existing.id)).neq('draft_status', 'left').select('*').maybeSingle()
      if (error || !data) throw new Error(error?.message ?? 'join-room-failed')
      player = record(data)
    }
    await restoreCreatorHostDuringGrace(admin, room, player, now)
    return {
      snapshot: await snapshotIncludingPlayer(admin, code, String(player.id)),
      session: { roomCode: code, playerId: String(player.id), playerToken: guestToken },
    }
  }
  if (room.status !== 'lobby') throw new Error('room-already-started')
  // "Jogar agora": the last seats of a quick lobby wait for a Patrono, also for a join by code or from
  // the public list. Joins at the same moment pass this read together: the seat each of them gets
  // from the claim below settles it (returnHeldQuickPlaySeat).
  if (roomQuickPlay(room) && !quickPlayHasSeatFor(humanPlayers(session.players).length, Number(room.capacity), identity.isPatron)) {
    throw new Error('room-full')
  }
  await assertDailyAttemptAvailable(admin, room, user.id, identity.isMember)
  await assertCanJoinRoom(admin, user.id)

  const now = new Date().toISOString()
  const guestToken = crypto.randomUUID()
  const guestTokenHash = await tokenHash(guestToken)
  const { data: claimedPlayer, error: claimError } = await claimRoomSeat(admin, body, {
    p_room_id: String(room.id),
    p_auth_user_id: user.id,
    p_display_name: identity.displayName,
    p_formation_id: formationId,
    p_guest_token_hash: guestTokenHash,
    p_is_member: identity.isMember,
    p_is_admin: identity.isAdmin,
    p_now: now,
  })
  if (claimError || !claimedPlayer) throw new Error(claimError?.message ?? 'room-full')
  const player = record(claimedPlayer)
  if (await returnHeldQuickPlaySeat(admin, room, player, identity.isPatron)) throw new Error('room-full')
  room = (await loadAdminRoomSession(admin, code)).room
  await restoreCreatorHostDuringGrace(admin, room, player, now)
  return {
    snapshot: await snapshotIncludingPlayer(admin, code, String(player.id)),
    session: { roomCode: code, playerId: String(player.id), playerToken: guestToken },
  }
}

async function reserveDailyAttempts(admin: AdminClient, room: Row, players: Row[]): Promise<void> {
  const challenge = roomDailyChallenge(room)
  if (!challenge) return
  for (const player of humanPlayers(players)) {
    const userId = text(player.auth_user_id)
    if (!userId) continue
    const { data, error } = await admin.rpc('reserve_multiplayer_daily_attempt', {
      p_challenge_key: challenge.key,
      p_challenge_date: challenge.date,
      p_room_id: String(room.id),
      p_user_id: userId,
      p_attempt_limit: multiplayerDailyAttemptLimit(player.is_member === true),
    })
    if (error) console.error('multiplayer-daily-attempt-reserve-failed', challenge.key, userId, error)
    else if (data == null) console.warn('multiplayer-daily-attempt-limit-reached', challenge.key, userId)
  }
}

// A full Weekend room starts at once and frees the queue: a live draft room and a rotation room
// count every seated human, not only the ones online right now.
function startsWhenSeatsFill(room: Row): boolean {
  return isLiveDraftRoom(room) || !!weekendRotationOf(room)
}

async function startDraft(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  if (!code || !playerId || !playerToken) throw new Error('invalid-session')
  let session = await loadAdminRoomSession(admin, code, {
    playerId,
    playerToken,
    authUserId: text(body._authUserId) ?? undefined,
    requirePlayer: true,
  })
  session = await settleAdminRoomSession(admin, session)
  let room = session.room
  if (room.status !== 'lobby') return { snapshot: await getSnapshot(admin, code) }
  if (!isQueueRoom(room) && room.host_player_id !== playerId && !lobbyExpired(room)) throw new Error('host-only')
  const currentPlayers = await roomPlayers(admin, String(room.id))
  const onlineHumans = onlineHumanPlayers(currentPlayers, lobbyReadyCutoff()).length
  const minimumHumans = roomMinimumHumans(room)
  if (room.competition === 'weekend') {
    const { data: event, error } = await admin.from('weekend_league_events').select('ends_at').eq('id', String(roomSettings(room).weekendEventId)).single()
    if (error || !event) throw new Error('weekend-unavailable')
    if (Date.now() >= Date.parse(String(record(event).ends_at))) throw new Error('weekend-closed')
  }
  // A queue room starts when every seat has an online human or when the lobby timer ends.
  // A live draft room starts at its human cap; CPUs take the other seats. Its seats count also
  // when a seated human is away: a full Weekend room starts at once and frees the queue.
  const humanCap = liveDraftHumanCap(room, Number(room.capacity))
  const full = onlineHumans >= humanCap || (startsWhenSeatsFill(room) && humanPlayers(currentPlayers).length >= humanCap)
  if (isQueueRoom(room) && !full && !lobbyExpired(room)) {
    throw new Error(room.competition === 'weekend' ? 'weekend-waiting' : 'arena-waiting')
  }
  if (humanPlayers(currentPlayers).length < minimumHumans || onlineHumans < minimumHumans) {
    await syncLobbyReadiness(admin, room, currentPlayers)
    throw new Error('room-needs-players')
  }
  // The pool is read before the lobby->drafting claim, so the claim records which pool the room is
  // drafted on (replay_pool_hash): confirm_draft judges a trace only on that pool. Unlike
  // confirm_draft, the pool is a hard data dependency here (CPU squads and human fallback drafts are
  // built from it), so there is nothing to fail open with: the room stays in the lobby and the host
  // can retry. It depends only on the room's competition and engine version, which the claim keeps.
  const group = multiplayerReplayPoolGroup(room.competition)
  const catalog = group && (int(room.engine_version) ?? ENGINE_VERSION) === 8 ? roomCatalog(room, group) : null
  requireRoomDraftCatalog(room, body)
  const replayPools = await multiplayerReplayPool(admin, room, catalog)
  if (!replayPools) {
    console.error('[multiplayer-room] pool-unavailable start-draft blocked', String(room.competition ?? ''))
    throw new Error('draft-verifier-unavailable')
  }
  const roomId = String(room.id)
  const originalSettings = { ...roomSettings(room) }
  const claimToken = crypto.randomUUID()
  const claimAt = new Date().toISOString()
  const settings: Row = {
    ...originalSettings,
    draftInitialization: { token: claimToken, claimedAt: claimAt },
  }
  delete settings.lobbyReadyAt
  // Keep the birth admission: an expired claim can return to the lobby without a rollback call.
  if (catalog) settings.catalogRevision = catalog.revision
  else delete settings.catalogRevision
  const { data: claimed, error: claimError } = await admin.from('multiplayer_rooms')
    .update({ status: 'drafting', started_at: claimAt, updated_at: claimAt, settings, replay_pool_hash: replayPools.contentHash })
    .eq('id', String(room.id))
    .eq('status', 'lobby')
    .eq('updated_at', String(room.updated_at))
    .select('*')
    .maybeSingle()
  if (claimError) throw new Error(claimError.message)
  if (!claimed) return { snapshot: await getSnapshot(admin, code) }
  room = record(claimed)
  try {
    // Reload after the lobby->drafting CAS: any seat claim that committed first is included, and
    // every later claim now observes a non-lobby room and fails before a CPU can take its slot.
    const claimedPlayers = await roomPlayers(admin, roomId)
    const claimedOnlineHumans = onlineHumanPlayers(claimedPlayers, lobbyReadyCutoff()).length
    if (humanPlayers(claimedPlayers).length < minimumHumans || claimedOnlineHumans < minimumHumans) {
      throw new Error('room-needs-players')
    }
    const authoritativeDrafts = buildAuthoritativeMultiplayerAutoDraftsWithFallback(room, claimedPlayers, cpuReplayPools(room, replayPools))
    const autoDrafts = cleanAutoDrafts(authoritativeDrafts)
    if (autoDrafts.size < Number(room.capacity ?? 0)) throw new Error('missing-auto-drafts')
    const fullPlayers = await fillCpuSeats(admin, room, autoDrafts)
    await storeHumanFallbackDrafts(admin, roomId, fullPlayers, autoDrafts, claimAt)
    if (isLiveDraftRoom(room)) room = await startLiveDraft(admin, room, fullPlayers, replayPools, claimToken)
    const initializedAt = new Date().toISOString()
    const { data: initialized, error: initializeError } = await admin
      .rpc('complete_multiplayer_draft_initialization', {
        p_room_id: roomId,
        p_claim_token: claimToken,
        p_now: initializedAt,
      })
      .single()
    if (initializeError || !initialized) throw new Error(initializeError?.message ?? 'draft-initialization-lost')
    await reserveDailyAttempts(admin, room, claimedPlayers)
    return { snapshot: await getSnapshot(admin, code) }
  } catch (error) {
    const { error: rollbackError } = await admin.rpc('rollback_multiplayer_draft_initialization', {
      p_room_id: roomId,
      p_claim_token: claimToken,
      p_original_settings: originalSettings,
      p_now: new Date().toISOString(),
    })
    if (rollbackError) console.error('[multiplayer-room] draft initialization rollback failed', rollbackError.message)
    throw error
  }
}

// Stores the shared live draft row during the draft start. When the rules cannot build the draft
// (bad pool data), the room drops the live flag and runs the private draft. A broken live draft
// must not hold the single Weekend League queue in the lobby.
async function startLiveDraft(
  admin: AdminClient,
  room: Row,
  players: Row[],
  replayPools: ReplayPoolData,
  claimToken: string,
): Promise<Row> {
  // WEEKEND_LIVE_DRAFT=0 also stops a lobby that already has the live flag. A storage error falls
  // back to the private draft too, so the queue cannot stay in the lobby.
  let started = false
  if (weekendLiveDraftEnabled()) {
    try {
      started = await initLiveDraft(liveDraftDatabase(admin), {
        room,
        players,
        pools: replayPools.pools,
        nowMs: Date.now(),
      })
    } catch (error) {
      console.error('[multiplayer-room] live draft start failed', String(room.id), error instanceof Error ? error.message : String(error))
    }
  }
  if (started) return room
  const settings = { ...roomSettings(room) }
  delete settings.liveDraft
  // A drawn live room that falls back to the private draft shows what it plays.
  if (weekendRotationOf(room)) Object.assign(settings, { draftKind: 'classic', pool: 'full' })
  const { data, error } = await admin.from('multiplayer_rooms')
    .update({ settings })
    .eq('id', String(room.id))
    .eq('status', 'drafting')
    .eq('settings->draftInitialization->>token', claimToken)
    .select('*')
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('draft-initialization-lost')
  return record(data)
}

function liveDraftDatabase(admin: AdminClient): LiveDraftDb {
  return {
    async read(roomId, options) {
      const { data, error } = await admin
        .from('multiplayer_live_drafts')
        .select(options.heavy ? LIVE_DRAFT_HEAVY_SELECT : LIVE_DRAFT_SELECT)
        .eq('room_id', roomId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      return data ? record(data) : null
    },
    async upsert(row) {
      const { error } = await admin
        .from('multiplayer_live_drafts')
        .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: 'room_id' })
      if (error) throw new Error(error.message)
    },
    async updateState(roomId, expectedVersion, state) {
      const { data, error } = await admin
        .from('multiplayer_live_drafts')
        .update({ state, version: expectedVersion + 1, updated_at: new Date().toISOString() })
        .eq('room_id', roomId)
        .eq('version', expectedVersion)
        .select('room_id')
      if (error) throw new Error(error.message)
      return Array.isArray(data) && data.length > 0
    },
    async commitXIs(input) {
      const entries = input.entries.flatMap((entry) => {
        const xi = safeXI(entry.xi)
        const average = xi ? averageFromXI(xi) : null
        return xi && average != null ? [{ playerId: entry.playerId, xi, average }] : []
      })
      if (entries.length === 0) return { committed: 0, status: null, error: 'invalid-live-draft-xi' }
      const { data, error } = await admin.rpc('commit_multiplayer_live_draft_xis', {
        p_room_id: input.roomId,
        p_started_at: input.startedAt,
        p_entries: entries,
        p_now: input.now,
      })
      if (error || !data) return { committed: 0, status: null, error: error?.message ?? 'live-draft-commit-failed' }
      const result = record(data)
      return { committed: int(result.committed) ?? 0, status: text(result.status), error: null }
    },
  }
}

// Reads the room for a live draft request. It does not settle the room: the room snapshot paths
// do that. A room without a started live draft answers 'live-draft-missing'.
async function loadLiveDraftRoomSession(admin: AdminClient, code: string): Promise<RoomSession> {
  const { data, error } = await admin
    .from('multiplayer_rooms')
    .select(`${LIVE_DRAFT_ROOM_SELECT}, players:multiplayer_players!multiplayer_players_room_id_fkey(${LIVE_DRAFT_PLAYER_SELECT})`)
    .eq('code', code)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('room-not-found')
  const session = shapeRoomSession(data)
  if (!isLiveDraftRoom(session.room) || session.room.status === 'lobby' || draftInitializing(session.room)) {
    throw new Error('live-draft-missing')
  }
  return session
}

async function liveDraftState(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  if (!code) throw new Error('invalid-code')
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  const session = await loadLiveDraftRoomSession(admin, code)
  // A seated viewer proves the seat with its room token. Without a token the view is a spectator view.
  const player = playerId && playerToken
    ? await resolveRoomSessionPlayer(session, { playerId, playerToken, requirePlayer: true })
    : undefined
  const outcome = await handleLiveDraftState(liveDraftDatabase(admin), {
    room: session.room,
    players: session.players,
    viewerPlayerId: player ? String(player.id) : null,
  })
  if (outcome.roomChanged) invalidateCaches(code)
  return outcome.body
}

async function liveDraftAct(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  if (!code || !playerId || !playerToken) throw new Error('invalid-session')
  const round = int(body.round)
  // Rules 2 clients send the ranked list in squadIndexes. Older clients send one squadIndex.
  // The rules module checks the list itself: length, duplicates and eligibility.
  let act: { squadIndexes: number[] } | { squadIndex: number } | null = null
  if (body.squadIndexes !== undefined) {
    const list = Array.isArray(body.squadIndexes) ? body.squadIndexes.map(int) : null
    if (list && list.every((value) => value != null && value >= 0)) act = { squadIndexes: list as number[] }
  } else {
    const squadIndex = int(body.squadIndex)
    if (squadIndex != null && squadIndex >= 0) act = { squadIndex }
  }
  if (round == null || round < 1 || !act) throw new Error('invalid-live-draft-act')
  const session = await loadLiveDraftRoomSession(admin, code)
  const player = await resolveRoomSessionPlayer(session, {
    playerId,
    playerToken,
    authUserId: text(body._authUserId) ?? undefined,
    requirePlayer: true,
  }) as Row
  assertRoomSessionPlayerActive(player, session.room)
  requireRoomDraftCatalog(session.room, body)
  // Each act writes the whole draft state, so acts use the same per-user budget as draft_progress.
  // A budget read error fails open (anticheat policy): it must not block an honest pick.
  const authUserId = text(body._authUserId)
  if (authUserId) {
    const { data: budget, error: budgetError } = await admin.rpc('consume_multiplayer_user_budget', {
      p_user_id: authUserId,
      p_now: new Date().toISOString(),
      p_limit: MULTIPLAYER_USER_BUDGET_PER_MINUTE,
    })
    if (budgetError) console.error('[multiplayer-room] live draft budget check failed', budgetError.message)
    else if (Array.isArray(budget) && record(budget[0]).over === true) throw new Error('rate-limit')
  }
  const outcome = await handleLiveDraftAct(liveDraftDatabase(admin), {
    room: session.room,
    players: session.players,
    playerId,
    round,
    ...act,
  })
  if (outcome.roomChanged) invalidateCaches(code)
  return outcome.body
}

async function updateProgress(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  const picksCount = int(body.picksCount)
  if (!code || !playerId || !playerToken || picksCount == null) throw new Error('invalid-progress')
  const session = await loadAdminRoomSession(admin, code, {
    playerId,
    playerToken,
    authUserId: text(body._authUserId) ?? undefined,
    requirePlayer: true,
    lean: true,
  })
  // A live draft room has no private draft. The server builds every XI.
  if (isLiveDraftRoom(session.room)) throw new Error('live-draft-room')
  if (draftInitializing(session.room)) throw new Error('draft-initializing')
  const room = session.room
  requireRoomDraftCatalog(room, body)
  const submittedOps = body.draftOps === undefined ? null : sanitizeDraftTraceOps(body.draftOps)
  await recordMultiplayerDraftProgress(multiplayerWriteRpcAdapter(admin), {
    p_room_id: String(room.id),
    p_player_id: playerId,
    p_token_hash: await tokenHash(playerToken),
    p_picks_count: picksCount,
    p_draft_ops: submittedOps,
    p_expected_engine_version: int(room.engine_version) ?? ENGINE_VERSION,
    p_user_id: text(body._authUserId),
    p_now: new Date().toISOString(),
    p_budget_limit: MULTIPLAYER_USER_BUDGET_PER_MINUTE,
  })
  return {}
}

async function confirmDraft(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  if (!code || !playerId || !playerToken) throw new Error('invalid-confirm')
  let session = await loadAdminRoomSession(admin, code)
  if (isLiveDraftRoom(session.room)) throw new Error('live-draft-room')
  if (draftInitializing(session.room)) throw new Error('draft-initializing')
  requireRoomCatalogReader(session.room, body)
  session = await settleAdminRoomSession(admin, session)
  const room = session.room
  requireRoomCatalogReader(room, body)
  if (draftInitializing(room)) throw new Error('draft-initializing')
  const player = await resolveRoomSessionPlayer(session, {
    playerId,
    playerToken,
    authUserId: text(body._authUserId) ?? undefined,
    requirePlayer: true,
  }) as Row
  // The app confirms an unfinished draft when its timer hits zero, so that confirm reaches the
  // server after the draft deadline. Inside the grace that follows it (draftExpired) the seat is
  // still there and the confirm goes on as any other. After the grace it finds the seat already
  // swept: `left`, moved to capacity + slot by finalize_expired_multiplayer_draft, here or in
  // another request just before. The deck of the new slot is not the one the player drew, so the
  // trace check would answer `illegal-pick`; the seat is out of the room, which the app knows as
  // `draft-abandoned`.
  assertRoomSessionPlayerActive(player, room)
  if (room.status !== 'drafting' && room.status !== 'ready') throw new Error('room-not-drafting')
  // Confirmation is one-shot (enforced by commit_multiplayer_draft_confirmation as well): a
  // duplicate confirm — a retry after a lost response or a redraft attempt after F5 — returns the
  // current snapshot without touching the locked XI.
  if (player.draft_status === 'confirmed') return { snapshot: await getSnapshot(admin, code) }
  requireRoomDraftCatalog(room, body)
  const now = new Date().toISOString()
  const replayPools = await multiplayerReplayPool(admin, room)
  // The reroll budget follows the membership frozen on the seat at claim time
  // (multiplayer_players.is_member), not the live profile: a membership that expires mid-draft
  // must not turn an honest trace into a `reroll-budget` mismatch at confirm.
  const paidEntitled = player.is_member === true
  // player.draft_ops (written by draft_progress, monotonic-extension only) must be a prefix of
  // the submitted trace: the server-observed draft history is the source of truth, so an F5
  // redraft over scouted squads dies with `ops-prefix`. Empty stored ops verify as before
  // (fail-open for seats that never managed to report progress).
  // A mismatch refuses only on the pool recorded at start. With the room's catalog known here, a
  // pool that cannot be read now, or another pool, is indeterminate, as is a mismatch in a pre-hash
  // room (see checkConfirmDraft). An explicit pin this function cannot read (unknown revision, or a
  // hash that is not its digest) never gets here: requireRoomDraftCatalog refused it above,
  // without a write, so the same confirmation passes once the reader is back.
  const check = checkConfirmDraft(CONFIRM_DRAFT_ENGINE, room, player, {
    trace: body.draftOps,
    xi: body.xi,
    storedOps: player.draft_ops,
    savedXi: player.xi,
  }, paidEntitled, replayPools)
  if (check.status === 'mismatch') throw new Error(`invalid-confirm-xi:${check.reason}`)
  let xi: Row[]
  if (check.status === 'match') {
    xi = check.xi
  } else {
    if (!replayPools) {
      // Anticheat is fail-open by policy: a missing replay pool must never block every confirm and
      // strand the room. Accept a structurally valid XI (positions, count, sane names/ratings) and
      // alarm loudly; trace verification resumes as soon as the pool is back.
      console.error('[multiplayer-room] pool-unavailable fail-open', String(room.competition ?? ''))
    } else {
      // Fail-open (AGENTS.md): only a complete deterministic proof refuses. An indeterminate check
      // (another pool, a pool without the room's part, a replay exception) accepts a structurally
      // valid XI, as a missing pool does above, and leaves the reason in the log.
      console.warn('[multiplayer-room] confirm-draft indeterminate fail-open', JSON.stringify({
        code,
        playerId,
        competition: String(room.competition ?? ''),
        engineVersion: int(room.engine_version),
        reason: check.reason,
      }))
    }
    if (!check.fallbackXi) throw new Error('invalid-confirm-xi:structure')
    xi = check.fallbackXi
  }
  const average = averageFromXI(xi)
  const startedAt = text(room.started_at)
  if (!startedAt || average == null) throw new Error('draft-confirmation-window-closed')
  const { error } = await admin.rpc('commit_multiplayer_draft_confirmation', {
    p_room_id: String(room.id),
    p_player_id: playerId,
    p_user_id: String(body._authUserId),
    p_started_at: startedAt,
    p_xi: xi,
    p_average: average,
    p_now: now,
  }).single()
  if (error) throw new Error(error.message)
  return { snapshot: await getSnapshot(admin, code) }
}

// The engine bundle as the confirm check (_shared/multiplayerConfirmDraft.ts) takes it.
const CONFIRM_DRAFT_ENGINE: ConfirmDraftEngine = { verifyMultiplayerDraftTrace }

// The engine bundle as the round shell (_shared/multiplayerLiveRound.ts) takes it.
const LIVE_ROUND_ENGINE: LiveRoundEngine = {
  ENGINE_VERSION,
  MULTIPLAYER_SCORER_ROWS_MAX,
  MULTIPLAYER_ASSIST_ROWS_MAX,
  buildAuthoritativeMultiplayerLiveRound,
}

// Claims and simulates the next live round. `seenPlayerId` is set when a seated player triggered
// the kickoff; the server-driven auto-advance (any request after the round-start deadline) passes
// null. Returns without error when another caller already holds the claim or won the transition.
async function advanceLiveRound(
  admin: AdminClient,
  code: string,
  room: Row,
  speed: 'fast' | 'normal',
  seenPlayerId: string | null,
): Promise<Row> {
  const expectedRound = Number(room.current_round ?? 0) + 1
  const priorRound = Number(room.current_round ?? 0)
  const existingClaim = record(roomSettings(room).simulationClaim)
  const existingClaimAt = text(existingClaim.claimedAt)
  if (
    int(existingClaim.round) === expectedRound && existingClaimAt
    && Date.now() - Date.parse(existingClaimAt) < 30_000
  ) return room
  const claimAt = new Date().toISOString()
  const claimToken = crypto.randomUUID()
  // Merge, never overwrite: settings also carry memberRoom/lobbyReadyAt/roundSpeed. Recording the
  // effective speed here keeps settings.roundSpeed as the room's source of truth for later rounds.
  const claimSettings = {
    ...roomSettings(room),
    roundSpeed: speed,
    simulationClaim: { round: expectedRound, token: claimToken, claimedAt: claimAt },
  }
  const { data: claimed, error: claimError } = await admin.from('multiplayer_rooms')
    .update({ settings: claimSettings, updated_at: claimAt })
    .eq('id', String(room.id))
    .eq('status', 'ready')
    .eq('current_round', priorRound)
    .eq('updated_at', String(room.updated_at))
    .select('*')
    .maybeSingle()
  if (claimError) throw new Error(claimError.message)
  if (!claimed) return room
  room = record(claimed)
  const players = await roomPlayers(admin, String(room.id))
  try {
    // The round shell RoomDO runs too (_shared/multiplayerLiveRound.ts).
    const nextLiveState = simulateLiveRound(LIVE_ROUND_ENGINE, room, players, speed, expectedRound)
    const now = new Date().toISOString()
    if (seenPlayerId) {
      const { error: seenError } = await admin.from('multiplayer_players').update({ last_seen_at: now }).eq('id', seenPlayerId)
      if (seenError) throw new Error(seenError.message)
    }
    const finalSettings = { ...roomSettings(room) }
    delete finalSettings.simulationClaim
    const { data: transitioned, error } = await admin.from('multiplayer_rooms')
      .update({ status: 'live', current_round: expectedRound, live_state: nextLiveState, settings: finalSettings, updated_at: now })
      .eq('id', String(room.id))
      .eq('status', 'ready')
      .eq('current_round', priorRound)
      .eq('updated_at', claimAt)
      .select('*')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!transitioned) throw new Error('live-round-transition-lost')
    invalidateCaches(code)
    return record(transitioned)
  } catch (error) {
    const resetSettings = { ...roomSettings(room) }
    delete resetSettings.simulationClaim
    await admin.from('multiplayer_rooms').update({ settings: resetSettings, updated_at: new Date().toISOString() })
      .eq('id', String(room.id)).eq('status', 'ready').eq('current_round', priorRound).eq('updated_at', claimAt)
    throw error
  }
}

// Rooms must not stay orphaned in `ready` when the host disappears: once the round-start deadline
// expires, the first request that touches the room (get_room polling included) kicks the round off.
async function autoAdvanceExpiredRound(admin: AdminClient, room: Row): Promise<Row> {
  const code = normalizeCode(room.code)
  if (!code || text(room.status) !== 'ready' || !roundStartExpired(room)) return room
  const speed = effectiveRoundSpeed(room)
  try {
    return await advanceLiveRound(admin, code, room, speed, null)
  } catch (error) {
    // Fail open: a snapshot request must still answer even when the kickoff attempt loses a race.
    console.error('[multiplayer-room] auto-advance failed', error instanceof Error ? error.message : error)
    return room
  }
}

// Host-only: persists the broadcast speed as a room setting so every kickoff path (manual start,
// non-host auto-start, server auto-advance) uses the host's choice instead of the caller's client
// state. The write merges into settings (memberRoom/lobbyReadyAt/simulationClaim survive) and is
// guarded by updated_at so it never clobbers a concurrent settings write; one retry re-reads.
async function setRoundSpeed(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  if (!code || !playerId || !playerToken) throw new Error('invalid-session')
  const speed = body.speed === 'fast' ? 'fast' : body.speed === 'normal' ? 'normal' : null
  if (!speed) throw new Error('invalid-speed')
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = await loadAdminRoomSession(admin, code, {
      playerId,
      playerToken,
      authUserId: text(body._authUserId) ?? undefined,
      requirePlayer: true,
    })
    const room = session.room
    if (room.competition === 'weekend') throw new Error('weekend-queue-only')
    if (isQueueRoom(room) || room.host_player_id !== playerId) throw new Error('host-only')
    // Only meaningful before a round kicks off; during live/finished the next 'ready' phase is when
    // the host can retune it, so those are a quiet no-op instead of an error.
    if (room.status !== 'lobby' && room.status !== 'drafting' && room.status !== 'ready') break
    if (roomRoundSpeed(room) === speed) break
    const { data: updated, error } = await admin.from('multiplayer_rooms')
      .update({ settings: { ...roomSettings(room), roundSpeed: speed }, updated_at: new Date().toISOString() })
      .eq('id', String(room.id))
      .eq('status', String(room.status))
      .eq('updated_at', String(room.updated_at))
      .select('id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (updated) break
  }
  return { snapshot: await getSnapshot(admin, code) }
}

async function startLiveRound(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  if (!code || !playerId || !playerToken) throw new Error('invalid-session')
  const session = await loadAdminRoomSession(admin, code, {
    playerId,
    playerToken,
    authUserId: text(body._authUserId) ?? undefined,
    requirePlayer: true,
  })
  const room = session.room
  if (room.status === 'live') {
    return { snapshot: await getSnapshot(admin, code) }
  }
  if (room.status !== 'ready') throw new Error('room-not-ready')
  const isHost = !isQueueRoom(room) && room.host_player_id === playerId
  const autoStartAllowed = roundStartExpired(room)
  if (!isHost && !autoStartAllowed) throw new Error('host-only')
  // Speed is the host's room setting. Only the host's explicit request value can override it (and
  // gets persisted onto settings.roundSpeed inside advanceLiveRound); a non-host auto-start after
  // the deadline must not impose its own client state on the room. Legacy hosts that still submit
  // a liveState payload instead of `speed` keep their old fast flag honoured.
  const submittedSpeed = body.speed === 'fast' || (body.speed === undefined && record(body.liveState).speed === 'fast')
    ? 'fast'
    : body.speed === 'normal' ? 'normal' : null
  const speed = isHost ? (submittedSpeed ?? effectiveRoundSpeed(room)) : effectiveRoundSpeed(room)
  await advanceLiveRound(admin, code, room, speed, playerId)
  return { snapshot: await getSnapshot(admin, code) }
}

// A ready that arrives before the end of the broadcast changes nothing in the room: the server
// answers with the room as it is. The app sends it early on purpose: the screen ends the round when
// its last match ends, the server at the longest match time plus the longest stoppage of the round
// (holdMs), some seconds later. In between, every seat whose campaign is over repeats the request
// as fast as the answers come: 53% and 62% of the mark_live_ready calls in two runs of the
// 48-player load test, about 12% of production's on 2026-11-18. Each one read the whole room twice
// (150 kB with 48 seats) and emptied the room's snapshot cache under the polls of the same moment.
// When the snapshot this isolate holds for the polls (at most 1.5 s old) says the broadcast is on,
// the lean read proves the seat and the answer is that snapshot: no read of the whole room.
// Null sends the request to the full path, the only one that marks a seat ready.
async function earlyLiveReady(
  admin: AdminClient,
  code: string,
  seat: { playerId: string; playerToken: string; authUserId?: string },
) {
  const cached = roomSnapshotCache.get(code)
  if (!cached || cached.expiresAt <= Date.now()) return null
  const snapshot = cached.value
  if (snapshot.room.status !== 'live' || liveBroadcastExpired(snapshot.room)) return null
  const session = await loadAdminRoomSession(admin, code, { ...seat, requirePlayer: true, lean: true })
  // The room can be in another round already: the snapshot must be of the broadcast the room is in.
  if (session.room.status !== 'live' || text(record(snapshot.room.live_state).createdAt) !== text(session.room.live_created_at)) return null
  const { error } = await admin.from('multiplayer_players').update({ last_seen_at: new Date().toISOString() }).eq('id', seat.playerId)
  if (error) throw new Error(error.message)
  return { snapshot }
}

async function markLiveReady(admin: AdminClient, body: Row): Promise<{ snapshot: unknown; early?: true }> {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  if (!code || !playerId || !playerToken) throw new Error('invalid-session')
  const early = await earlyLiveReady(admin, code, { playerId, playerToken, authUserId: text(body._authUserId) ?? undefined })
  if (early) return { snapshot: early.snapshot, early: true }
  let session = await loadAdminRoomSession(admin, code, {
    playerId,
    playerToken,
    authUserId: text(body._authUserId) ?? undefined,
    requirePlayer: true,
  })
  session = await settleAdminRoomSession(admin, session)
  const room = session.room
  if (room.status !== 'live') return { snapshot: await getSnapshot(admin, code) }
  const liveState = record(room.live_state)
  const now = new Date().toISOString()
  const { error: seenError } = await admin.from('multiplayer_players').update({ last_seen_at: now }).eq('id', playerId)
  if (seenError) throw new Error(seenError.message)
  const players = session.players
  // The answer reuses the rows this request holds instead of reading the room again.
  const seenPlayers = players.map((player) => String(player.id) === playerId ? { ...player, last_seen_at: now } : player)
  if (!liveBroadcastExpired(room)) return { snapshot: await snapshotFromRows(admin, room, seenPlayers), early: true }
  await persistMultiplayerHeadToHeadSafely(admin, room, players, liveState)
  const ready = liveReadyInfo(liveState, players)
  ready.readyPlayerIds.add(playerId)
  const expectedRound = Number(room.current_round ?? 0)
  const { data: mergedData, error: mergeError } = await admin.rpc('merge_multiplayer_live_ready', {
    p_room_id: String(room.id),
    p_expected_round: expectedRound,
    p_ready_player_ids: Array.from(ready.readyPlayerIds),
  }).single()
  if (mergeError || !mergedData) throw new Error(mergeError?.message ?? 'ready-merge-failed')
  const mergedRoom = record(mergedData)
  const mergedState = record(mergedRoom.live_state)
  if (mergedRoom.status !== 'live' || Number(mergedRoom.current_round ?? 0) !== expectedRound) {
    return { snapshot: await getSnapshot(admin, code) }
  }
  const mergedReady = liveReadyInfo(mergedState, players)
  if (mergedState.tournamentComplete === true) {
    const { data: transitioned, error } = await admin.from('multiplayer_rooms')
      .update({ status: 'finished', updated_at: now })
      .eq('id', String(room.id)).eq('status', 'live').eq('current_round', expectedRound)
      .eq('updated_at', String(mergedRoom.updated_at))
      .select('id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (transitioned) await persistMultiplayerResultsSafely(admin, mergedRoom, players, mergedState)
    return { snapshot: await getSnapshot(admin, code) }
  }
  const everyoneReady = liveMajorityReady(mergedReady.active, mergedReady.confirmed, mergedReady.readyPlayerIds)
  if (!everyoneReady) return { snapshot: await snapshotFromRows(admin, mergedRoom, seenPlayers) }
  const { error } = await admin.from('multiplayer_rooms')
    .update({ status: 'ready', updated_at: now })
    .eq('id', String(room.id)).eq('status', 'live').eq('current_round', expectedRound)
    .eq('updated_at', String(mergedRoom.updated_at))
  if (error) throw new Error(error.message)
  return { snapshot: await getSnapshot(admin, code) }
}

async function adminChatBan(admin: AdminClient, body: Row, user: AuthedUser) {
  if (!isAdminUser(user)) throw new Error('forbidden')
  const code = normalizeCode(body.code)
  const targetPlayerId = text(body.target_player_id)
  if (!code || !targetPlayerId) throw new Error('invalid-chat-ban')
  const session = await loadAdminRoomSession(admin, code)
  const players = session.players
  const target = players.find((player) => String(player.id) === targetPlayerId)
  const targetAuthUserId = text(target?.auth_user_id)
  if (!target || target.is_cpu === true || !targetAuthUserId) throw new Error('invalid-chat-ban-target')
  await assertSeatStillHeldByTarget(target, body.target_user_key, 'invalid-chat-ban-target')
  return updateChatBan(admin, {
    authUserId: targetAuthUserId,
    banHours: body.ban_hours,
    banPermanent: body.ban_permanent,
    unban: body.unban,
    reason: body.reason,
    createdBy: user.email,
  })
}

// A chat moderator (migration 0161) uses the same in-room entry point as the admin. The
// moderator must hold a seat in the room. The SQL function checks the moderator row on each call,
// refuses the admin, any moderator and the moderator himself, and writes the audit row.
async function moderatorChatBan(admin: AdminClient, body: Row, user: AuthedUser) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  const targetPlayerId = cleanUuid(body.target_player_id)
  if (!code || !playerId || !playerToken || !targetPlayerId) throw new Error('invalid-chat-ban')
  const session = await loadAdminRoomSession(admin, code, {
    playerId,
    playerToken,
    authUserId: user.id,
    requirePlayer: true,
  })
  await assertSeatStillHeldByTarget(
    session.players.find((player) => String(player.id) === targetPlayerId),
    body.target_user_key,
    'invalid-chat-ban-target',
  )
  return applyModeratorChatBan(admin, {
    actorUserId: user.id,
    adminEmail: Deno.env.get('ADMIN_EMAIL') ?? DEFAULT_ADMIN_EMAIL,
    roomId: String(session.room.id),
    targetPlayerId,
    banHours: body.ban_hours,
    banPermanent: body.ban_permanent,
    unban: body.unban,
    reason: body.reason,
  })
}

// Name resets (migration 0234): the admin and the chat moderators (0161) reset the name of a seated
// account or the name of its club. The caller needs no seat, so it also works for someone who only
// watches the room. The SQL function is the authority: it tells the admin from a moderator, reads
// the moderator row on each call, refuses a CPU and the protected targets, and writes the audit row.
async function moderationResetName(admin: AdminClient, body: Row, user: AuthedUser): Promise<string> {
  const actorIsAdmin = isAdminUser(user)
  // An ordinary account is refused before any room read. The SQL function checks again.
  if (!actorIsAdmin && !(await chatModeratorIds(admin)).includes(user.id)) throw new Error('forbidden')
  const code = normalizeCode(body.code)
  const targetPlayerId = cleanUuid(body.target_player_id)
  const kind = nameResetKind(body.name_kind)
  if (!code || !targetPlayerId || !kind) throw new Error('invalid-reset-name')
  const session = await loadAdminRoomSession(admin, code)
  await assertSeatStillHeldByTarget(
    session.players.find((player) => String(player.id) === targetPlayerId),
    body.target_user_key,
    'invalid-reset-name-target',
  )
  await applyModerationNameReset(admin, {
    actorUserId: user.id,
    actorIsAdmin,
    adminEmail: Deno.env.get('ADMIN_EMAIL') ?? DEFAULT_ADMIN_EMAIL,
    kind,
    roomId: String(session.room.id),
    targetPlayerId,
  })
  return code
}

async function listChat(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  if (!code) throw new Error('invalid-code')
  if (playerId || playerToken) {
    if (!playerId || !playerToken) throw new Error('invalid-session')
  }
  const session = await loadAdminRoomSession(admin, code, {
    playerId: playerId ?? undefined,
    playerToken: playerToken ?? undefined,
    authUserId: text(body._authUserId) ?? undefined,
    lean: true,
  })
  const room = session.room
  const cursor = cleanChatCursor(body.chatCursor)
  if (cursor) {
    const { data, error } = await admin
      .from('multiplayer_chat_messages')
      .select('*')
      .eq('room_id', String(room.id))
      .or(`created_at.gt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.gt.${cursor.id})`)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(CHAT_HISTORY_LIMIT)
    if (error) throw new Error(error.message)
    const messages = await shapeChatMessages(data)
    return {
      messages,
      chatDelta: true,
      chatCursor: messages.length > 0 ? chatCursorForMessage(messages[messages.length - 1]) : cursor,
      chatHasMore: messages.length === CHAT_HISTORY_LIMIT,
    }
  }
  const { data, error } = await admin
    .from('multiplayer_chat_messages')
    .select('*')
    .eq('room_id', String(room.id))
    .order('created_at', { ascending: false })
    .limit(CHAT_HISTORY_LIMIT)
  if (error) throw new Error(error.message)
  return { messages: await shapeChatMessages((Array.isArray(data) ? data : []).reverse()) }
}

async function sendChat(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  if (!code || !playerId || !playerToken) throw new Error('invalid-session')
  const session = await loadAdminRoomSession(admin, code, {
    playerId,
    playerToken,
    authUserId: text(body._authUserId) ?? undefined,
    requirePlayer: true,
    lean: true,
  })
  const room = session.room
  const player = session.player as Row
  assertRoomSessionPlayerActive(player, room, 'player-left')
  if (!text(player.auth_user_id)) throw new Error('session-owner-mismatch')
  const clientMessageId = cleanClientId(body.clientMessageId)
  let result: Row
  try {
    result = await sendMultiplayerChat(multiplayerWriteRpcAdapter(admin), {
      p_room_id: String(room.id),
      p_player_id: playerId,
      p_token_hash: await tokenHash(playerToken),
      p_body: cleanChatBody(body.body),
      p_client_message_id: clientMessageId,
      p_now: new Date().toISOString(),
      p_user_id: text(body._authUserId),
      p_budget_limit: MULTIPLAYER_USER_BUDGET_PER_MINUTE,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const markerIndex = message.indexOf('chat_banned')
    if (markerIndex < 0) throw error
    const suffix = message.slice(markerIndex + 'chat_banned'.length).trim()
    const bannedUntil = suffix.startsWith(':') ? text(suffix.slice(1)) : null
    throw new Error(bannedUntil ? `chat_banned:${bannedUntil}` : 'chat_banned', { cause: error })
  }
  return { messages: [await shapeChatMessage(result.message)] }
}

async function reportChatMessage(admin: AdminClient, body: Row, user: AuthedUser) {
  const code = normalizeCode(body.code)
  const messageId = cleanUuid(body.message_id)
  if (!code || !messageId) throw new Error('invalid-chat-report')
  const reason = text(body.reason)
  if (!reason || !CHAT_REPORT_REASONS.has(reason)) throw new Error('report_invalid_reason')
  const reasonDetail = cleanReportReasonDetail(body.reason_detail)
  const { data: existing, error: existingError } = await admin
    .from('multiplayer_chat_reports')
    .select('id')
    .eq('reporter_auth_user_id', user.id)
    .eq('message_id', messageId)
    .maybeSingle()
  if (existingError) throw new Error(existingError.message)
  if (existing) return {}

  const room = (await loadAdminRoomSession(admin, code)).room
  const roomId = String(room.id)
  const { data: messageData, error: messageError } = await admin
    .from('multiplayer_chat_messages')
    .select('*')
    .eq('id', messageId)
    .eq('room_id', roomId)
    .maybeSingle()
  if (messageError) throw new Error(messageError.message)
  if (!messageData) throw new Error('chat-message-not-found')
  const message = record(messageData)

  const nowMs = Date.now()
  const { count: recentReportCount, error: rateLimitError } = await admin
    .from('multiplayer_chat_reports')
    .select('id', { count: 'exact', head: true })
    .eq('reporter_auth_user_id', user.id)
    .gte('created_at', new Date(nowMs - CHAT_REPORT_RATE_LIMIT_WINDOW_MS).toISOString())
  if (rateLimitError) throw new Error(rateLimitError.message)
  if ((recentReportCount ?? 0) >= CHAT_REPORT_RATE_LIMIT_MAX) throw new Error('report_rate_limited')

  const [reporterResult, contextResult] = await Promise.all([
    admin
      .from('profiles')
      .select('display_name')
      .eq('id', user.id)
      .maybeSingle(),
    admin
      .from('multiplayer_chat_messages')
      .select('display_name,body,created_at')
      .eq('room_id', roomId)
      .order('created_at', { ascending: false })
      .limit(CHAT_REPORT_CONTEXT_LIMIT),
  ])
  if (reporterResult.error) throw new Error(reporterResult.error.message)
  if (contextResult.error) throw new Error(contextResult.error.message)
  const reporter = record(reporterResult.data)
  const context = (Array.isArray(contextResult.data) ? contextResult.data : [])
    .map(record)
    .reverse()
    .map((item) => ({
      display_name: cleanName(item.display_name),
      body: text(item.body) ?? '',
      created_at: text(item.created_at),
    }))

  const { error: insertError } = await admin.from('multiplayer_chat_reports').insert({
    reporter_auth_user_id: user.id,
    reporter_name: text(reporter.display_name),
    room_id: roomId,
    room_code: text(room.code) ?? code,
    message_id: messageId,
    // The account stored with the message, never the one that holds its seat row now: the lobby
    // gives the row of a player who left to the next one. Null when the author is not known.
    author_auth_user_id: text(message.author_auth_user_id),
    author_player_id: text(message.player_id),
    author_name: cleanName(message.display_name),
    body: text(message.body) ?? '',
    message_created_at: text(message.created_at),
    context,
    reason,
    reason_detail: reasonDetail,
    created_at: new Date(nowMs).toISOString(),
  })
  if (uniqueViolation(insertError)) return {}
  if (insertError) throw new Error(insertError.message)
  return {}
}

async function leaveRoom(admin: AdminClient, body: Row, user: AuthedUser | null = null) {
  const code = normalizeCode(body.code)
  let playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  const abandon = body.abandon === true
  const hasSession = !!playerId && !!playerToken
  if (!code || (!hasSession && (!abandon || !user))) throw new Error('invalid-session')
  let session = await loadAdminRoomSession(admin, code)
  let room = session.room
  let player: Row
  let recoveredByUser = !hasSession
  if (hasSession) {
    try {
      player = await resolveRoomSessionPlayer(session, {
        playerId: playerId!,
        playerToken: playerToken!,
        authUserId: text(body._authUserId) ?? undefined,
        requirePlayer: true,
      }) as Row
    } catch (error) {
      if (!abandon || !(error instanceof Error) || error.message !== 'player-not-found') throw error
      if (!user) return {}
      const existing = activeRoomSessionPlayer(session.players, user.id)
      if (!existing) return {}
      playerId = String(existing.id)
      player = existing
      recoveredByUser = true
    }
  } else {
    if (!user) throw new Error('invalid-session')
    const existing = activeRoomSessionPlayer(session.players, user.id)
    if (!existing) return {}
    playerId = String(existing.id)
    player = existing
  }
  if (room.status === 'lobby') {
    session = await settleAdminRoomSession(admin, session, { force: true, leavePlayerId: playerId })
    room = session.room
    if (room.status === 'lobby' || room.status === 'finished') return {}
    if (recoveredByUser) {
      const existing = activeRoomSessionPlayer(session.players, user!.id)
      if (!existing) return {}
      playerId = String(existing.id)
      player = existing
    } else {
      player = await resolveRoomSessionPlayer(session, {
        playerId: playerId!,
        playerToken: playerToken!,
        authUserId: text(body._authUserId) ?? undefined,
        requirePlayer: true,
      }) as Row
    }
  }
  if (draftInitializing(room)) {
    if (abandon) throw new Error('draft-initializing')
    return { snapshot: await getSnapshot(admin, code) }
  }
  if (!abandon) {
    const { error: seenError } = await admin.from('multiplayer_players')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', playerId!)
    if (seenError) throw new Error(seenError.message)
    return { snapshot: await getSnapshot(admin, code) }
  }
  if (abandon) {
    const now = new Date().toISOString()
    await convertHumanSeatToCpuOrLeft(admin, room, player, now, 'leave-race-lost')
    if (room.status === 'drafting') await syncDraftReady(admin, String(room.id), now)
    await reconcileRoomPresence(admin, room)
    return {}
  }
  return {}
}

async function heartbeat(admin: AdminClient, body: Row) {
  const code = normalizeCode(body.code)
  const playerId = text(body.playerId)
  const playerToken = text(body.playerToken)
  const idle = body.idle === true
  const idleForMs = stat(body.idleForMs, IDLE_EVICTION_MS)
  if (!code || !playerId || !playerToken) throw new Error('invalid-session')
  const session = await loadAdminRoomSession(admin, code, {
    playerId,
    playerToken,
    authUserId: text(body._authUserId) ?? undefined,
    requirePlayer: true,
    lean: true,
  })
  const room = session.room
  const player = session.player as Row
  assertRoomSessionPlayerActive(player, room)
  const result = await beatMultiplayerPresence(multiplayerWriteRpcAdapter(admin), {
    p_room_id: String(room.id),
    p_player_id: playerId,
    p_token_hash: await tokenHash(playerToken),
    p_idle: idle,
    p_idle_for_ms: idleForMs,
    p_now: new Date().toISOString(),
    p_user_id: text(body._authUserId),
    // The client reports this value for diagnosis only. It can spoof the value.
    p_client_request_count: stat(body.clientRequestCount, 1_000_000),
    p_budget_limit: MULTIPLAYER_USER_BUDGET_PER_MINUTE,
  })
  if (result.settle_due === true) {
    await settleAdminRoomSession(admin, session, { force: true, refreshPlayers: false })
  }
  return {}
}

type RequestLogContext = { error?: unknown; isAnonymous?: boolean }

Deno.serve(withSentry('multiplayer-room', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const startedAt = performance.now()
  const counts = emptyRequestCounts()
  requestCounts.set(req, counts)
  const body = record(await req.json().catch(() => ({})))
  const context: RequestLogContext = {}
  const response = await handleRequest(req, body, counts, context)
  // One line per request for the Phase 0 baseline. See multiplayerRequestLog.ts for what it may hold.
  console.log(JSON.stringify(multiplayerRequestLog({
    body,
    status: response.status,
    error: context.error,
    latencyMs: performance.now() - startedAt,
    counts,
    isAnonymous: context.isAnonymous,
  })))
  return response
}))

async function handleRequest(
  req: Request,
  body: Row,
  counts: MultiplayerRequestCounts,
  context: RequestLogContext,
): Promise<Response> {
  const responseFingerprint = rolloutResponseFingerprint(body)
  const respond = (responseBody: unknown, status = 200) => {
    const shaped = record(responseBody)
    if (shaped.ok === false) context.error = shaped.error
    return json(responseBody, status, responseFingerprint, responseEngineVersion(answeredRoomEngineVersion(body, shaped)))
  }
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceRole) throw new Error('missing-supabase-service-role')
    const admin = createClient<MultiplayerDatabase>(supabaseUrl, serviceRole, {
      auth: { persistSession: false },
      global: { fetch: countingFetch(counts) },
    })
    const action = text(body.action)
    if (action === 'start_votekick' || action === 'vote_kick') return respond({ ok: false, error: 'votekick-removed' })
    if (action === 'get_room') {
      if (!await spectatorRequestAllowed(req)) return respond({ ok: false, error: 'rate-limit' }, 429)
      const code = normalizeCode(body.code)
      if (!code) throw new Error('invalid-code')
      return respond({
        ok: true,
        ...await spectatorSnapshot(
          admin,
          code,
          cleanSnapshotVersion(body.snapshotVersion),
          text(body.playerId),
        ),
      })
    }
    // v1 parity: the public lobby list is the acquisition funnel for logged-out visitors, so it
    // stays ahead of the user auth gate, protected by the same spectator rate limit as get_room.
    if (action === 'weekend_status') {
      if (!await spectatorRequestAllowed(req)) return respond({ ok: false, error: 'rate-limit' }, 429)
      return respond({ ok: true, ...await weekendStatusCache.get(() => weekendStatus(admin)) })
    }
    if (action === 'list_public') {
      if (!await spectatorRequestAllowed(req)) return respond({ ok: false, error: 'rate-limit' }, 429)
      const includePrivate = body.includePrivate === true
      if (includePrivate) {
        const user = await requireUser(req)
        if (!canListPrivateMultiplayerRooms(user.email)) {
          console.warn('[multiplayer-room] private-room-list-forbidden', user.id)
          return respond({ ok: false, error: 'private-room-list-forbidden' }, 403)
        }
      }
      return respond({ ok: true, ...await listPublic(admin, includePrivate) })
    }
    // v1 parity: logged-out spectators read chat with just the room code. Session-backed reads
    // (playerId/playerToken present) still go through requireUser below; writes always do.
    if (action === 'list_chat' && !text(body.playerId) && !text(body.playerToken)) {
      if (!await spectatorRequestAllowed(req)) return respond({ ok: false, error: 'rate-limit' }, 429)
      return respond({ ok: true, ...await listChat(admin, body) })
    }
    // Medals are public profile achievements. Spectators may inspect a player already exposed by
    // the room snapshot without taking a seat; the shared spectator limiter prevents enumeration.
    if (action === 'player_profile' && !text(body.playerId) && !text(body.playerToken)) {
      if (!await spectatorRequestAllowed(req)) return respond({ ok: false, error: 'rate-limit' }, 429)
      return respond({ ok: true, ...await multiplayerPlayerProfile(admin, body, null) })
    }
    // Spectators and seated players poll the live draft. A seat proves itself with its room token.
    if (action === 'live_draft_state') {
      if (!await spectatorRequestAllowed(req)) return respond({ ok: false, error: 'rate-limit' }, 429)
      return respond({ ok: true, ...await liveDraftState(admin, body) })
    }
    const actor = await requireUser(req)
    body._authUserId = actor.id
    if (action && MULTIPLAYER_SEAT_CLAIM_ACTIONS.has(action)) context.isAnonymous = actor.isAnonymous === true
    const staleClientResponse = rejectStaleClientBuild(action, body)
    if (staleClientResponse) {
      context.error = CLIENT_BUILD_STALE_ERROR
      return staleClientResponse
    }
    if (action === 'list_my_rooms') return respond({ ok: true, ...await listMyRooms(admin, actor) })
    if (action === 'player_profile') return respond({ ok: true, ...await multiplayerPlayerProfile(admin, body, actor) })
    if (action === 'enter_weekend') {
      const result = await enterWeekendRoom(admin, body, actor)
      weekendStatusCache.clear()
      if (result.weekendWatchCode) return respond({ ok: true, weekendWatchCode: result.weekendWatchCode })
      invalidateCaches(result.snapshot?.room?.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, result.session!.playerId) })
    }
    if (action === 'enter_daily') {
      const result = await enterDailyRoom(admin, body, actor)
      invalidateCaches(result.snapshot?.room?.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, text(body.playerId)) })
    }
    if (action === 'enter_quick') {
      const result = await enterQuickRoom(admin, body, actor)
      invalidateCaches(result.snapshot?.room?.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, text(result.session?.playerId) ?? text(body.playerId)) })
    }
    if (action === 'create_room') {
      const result = await createRoom(admin, body, actor)
      invalidateCaches(result.snapshot?.room?.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, text(body.playerId)) })
    }
    if (action === 'join_room') {
      const result = await joinRoom(admin, body, actor)
      invalidateCaches(result.snapshot?.room?.code ?? body.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, text(result.session?.playerId) ?? text(body.playerId)) })
    }
    if (action === 'start_draft') {
      const result = await startDraft(admin, body)
      invalidateCaches(body.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, text(body.playerId)) })
    }
    if (action === 'draft_progress') {
      const result = await updateProgress(admin, body)
      invalidateRoomCache(body.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, text(body.playerId)) })
    }
    if (action === 'live_draft_act') return respond({ ok: true, ...await liveDraftAct(admin, body) })
    if (action === 'confirm_draft') {
      const result = await confirmDraft(admin, body)
      invalidateCaches(body.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, text(body.playerId)) })
    }
    if (action === 'set_speed') {
      const result = await setRoundSpeed(admin, body)
      invalidateCaches(body.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, text(body.playerId)) })
    }
    if (action === 'start_live_round') {
      const result = await startLiveRound(admin, body)
      invalidateCaches(body.code)
      return respond({ ok: true, ...redactResponseSnapshot(result, text(body.playerId)) })
    }
    if (action === 'mark_live_ready') {
      const result = await markLiveReady(admin, body)
      // A ready before the end of the broadcast wrote nothing to the room: the polls of this moment
      // keep the cached snapshot.
      if (!result.early) invalidateCaches(body.code)
      return respond({ ok: true, ...redactResponseSnapshot({ snapshot: result.snapshot }, text(body.playerId)) })
    }
    if (action === 'list_chat') return respond({ ok: true, ...await listChat(admin, body) })
    if (action === 'send_chat') return respond({ ok: true, ...await sendChat(admin, body) })
    if (action === 'report_chat_message') return respond({ ok: true, ...await reportChatMessage(admin, body, actor) })
    if (action === 'admin_reset_name') {
      const code = await moderationResetName(admin, body, actor)
      invalidateCaches(code)
      return respond({ ok: true, ...redactResponseSnapshot({ snapshot: await getSnapshot(admin, code) }, text(body.playerId)) })
    }
    if (action === 'chat_moderation_role') {
      return respond({ ok: true, ...await chatModerationRole(admin, actor, isAdminUser(actor), publicUserKey) })
    }
    if (action === 'admin_chat_ban') {
      // The admin path does not change. Any other account goes to the moderator path.
      if (!isAdminUser(actor)) return respond({ ok: true, ...await moderatorChatBan(admin, body, actor) })
      return respond({ ok: true, ...await adminChatBan(admin, body, actor) })
    }
    if (action === 'leave_room') {
      const result = await leaveRoom(admin, body, actor)
      invalidateCaches(body.code)
      return respond({ ok: true, ...result })
    }
    if (action === 'heartbeat') {
      const result = await heartbeat(admin, body)
      if (body.idle === true) invalidateCaches(body.code)
      return respond({ ok: true, ...result })
    }
    return respond({ ok: false, error: 'unknown-action' }, 400)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    console.error('[multiplayer-room]', message)
    return respond({ ok: false, error: message }, message === 'unauthorized' ? 401 : 200)
  }
}
