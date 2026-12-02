import { combineWeekendPools, weekendPoolRequirementsFor } from '../../../src/engine/weekendPool'
import { weekendRoomPoolKind } from '../../../src/weekendRotation'
import type { Squad } from '../../../src/data/types'
import {
  MissingReplayPool,
  replayPoolKey,
  validateDailyChallengeIdentity,
  verifyDailyChallengeReplay as verifyDailyChallengeReplayFromPools,
  xiFromDraft,
  type AuthoritativeDailyChallenge,
  type DailyReplayScore,
  type DailyReplayScoreRow,
  type DailyReplayVerification,
  type ReplayPoolSource,
} from '../../../src/engine/dailyReplay'
import {
  ENGINE_VERSION,
  ENGINE_VERSION_STARTS_AT,
  PREVIOUS_ENGINE_VERSION,
  SUPPORTED_ENGINE_VERSIONS,
  engineVersionAt,
  engineVersionForDailyDay,
  isSupportedEngineVersion,
} from '../../../src/engine/engineVersion'
import { ENGINE_FINGERPRINT } from '../../../src/engine/engineFingerprint.generated'
import {
  MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS,
  multiplayerRolloutFingerprintCompatible,
} from '../../../src/engine/engineCompatibility'
import { potPicksFor, rerollBudget, startDraft } from '../../../src/engine/draft'
import { FORMATIONS } from '../../../src/engine/formations'
import { mulberry32 } from '../../../src/engine/rng'
import type { League, XIEntry } from '../../../src/engine/sim'
import { buildMultiplayerLiveRound } from '../../../src/multiplayerLive'
import {
  deriveMultiplayerDraftSeed,
  MULTIPLAYER_ASSIST_ROWS_MAX,
  MULTIPLAYER_SCORER_ROWS_MAX,
  type MultiplayerLiveSpeed,
  type MultiplayerPlayer,
  type MultiplayerRoom,
} from '../../../src/multiplayer'
import {
  applyDraftTraceOps,
  buildCpuAutoDraftsFromPool,
  isDraftTraceOpsPrefix,
  sanitizeDraftTraceOps,
} from '../../../src/multiplayerDraft'

// ENGINE_FINGERPRINT must stay in this export list. This reference prevents rollup from removing it.
export {
  ENGINE_FINGERPRINT,
  ENGINE_VERSION,
  ENGINE_VERSION_STARTS_AT,
  PREVIOUS_ENGINE_VERSION,
  SUPPORTED_ENGINE_VERSIONS,
  engineVersionAt,
  engineVersionForDailyDay,
  isSupportedEngineVersion,
  MULTIPLAYER_ASSIST_ROWS_MAX,
  MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS,
  MULTIPLAYER_SCORER_ROWS_MAX,
  isDraftTraceOpsPrefix,
  multiplayerRolloutFingerprintCompatible,
  sanitizeDraftTraceOps,
}

// The engine owns rollover behavior. The server must not duplicate the day window.
export { challengeDayIndex } from '../../../src/engine/daily'
export { validateDailyChallengeIdentity }
export type {
  AuthoritativeDailyChallenge,
  DailyReplayScore,
  DailyReplayScoreRow,
  DailyReplayVerification,
}

export interface ReplayPoolData {
  engineVersion?: number
  pool?: string
  generatedAt?: string
  pools: Record<string, Squad[]>
}

// The server derives the complete round from stored room and roster state.
export function buildAuthoritativeMultiplayerLiveRound(
  room: MultiplayerRoom,
  players: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed = 'normal',
) {
  return buildMultiplayerLiveRound(room, players, speed)
}

function multiplayerPool(pools: ReplayPoolData, room: MultiplayerRoom): Squad[] {
  // Weekend rotation rooms draft from the whole pool, clubs only or national teams only. The client
  // reads the same kind in defaultMultiplayerGameConfig, so draft and verification share one pool.
  if (room.competition === 'weekend') {
    return combineWeekendPools(weekendPoolRequirementsFor(weekendRoomPoolKind(room)).map(({ league, isCup }) => getReplayPool(pools, league, isCup)))
  }
  return getReplayPool(
    pools,
    room.league,
    room.mode === 'copadobrasil' || room.mode === 'facup',
  )
}

export function buildAuthoritativeMultiplayerAutoDrafts(
  room: MultiplayerRoom,
  players: MultiplayerPlayer[],
  pools: ReplayPoolData,
) {
  return buildCpuAutoDraftsFromPool(room, players, multiplayerPool(pools, room))
}

export function verifyMultiplayerDraftTrace(
  room: MultiplayerRoom,
  player: MultiplayerPlayer,
  rawTrace: unknown,
  rawXI: unknown,
  paidEntitled: boolean,
  pools: ReplayPoolData,
  storedOps?: unknown,
): { status: 'match'; xi: XIEntry[] } | { status: 'mismatch' | 'indeterminate'; reason: string } {
  // A room plays the version it was created on (multiplayer_rooms.engine_version), on that
  // version's pool and draft identity map. The caller fetches the pool of the room's version.
  const engineVersion = pools.engineVersion ?? ENGINE_VERSION
  if (!isSupportedEngineVersion(engineVersion) || (room.engine_version !== undefined && room.engine_version !== engineVersion)) {
    return { status: 'indeterminate', reason: 'pool-engine-version' }
  }
  if (pools.pool !== undefined && pools.pool !== 'multi' && !pools.pool.startsWith('multi-')) {
    return { status: 'indeterminate', reason: 'pool-data-group' }
  }
  const trace = sanitizeDraftTraceOps(rawTrace)
  if (!trace) return { status: 'mismatch', reason: 'trace-shape' }
  // Stored operations define what this player saw before the final submission.
  if (storedOps !== undefined) {
    const stored = sanitizeDraftTraceOps(storedOps)
    if (stored && stored.length > 0 && !isDraftTraceOpsPrefix(stored, trace)) {
      return { status: 'mismatch', reason: 'ops-prefix' }
    }
  }
  const formation = FORMATIONS.find((item) => item.id === player.formation_id)
  if (!formation) return { status: 'mismatch', reason: 'formation' }
  try {
    const budget = rerollBudget(false, paidEntitled)
    const draft = startDraft(
      multiplayerPool(pools, room),
      formation,
      mulberry32(deriveMultiplayerDraftSeed(room.seed, player.slot_number)),
      budget.total,
      // Star rooms use heavyweight draft decks on both sides of this seam.
      room.settings?.stars === true,
      potPicksFor(room.mode),
      budget.adGated,
      engineVersion,
      room.settings?.catalogRevision,
    )
    const applied = applyDraftTraceOps(draft, trace, 'multiplayer')
    if (!applied.ok) return { status: 'mismatch', reason: applied.reason }
    const xi = xiFromDraft(applied.draft)
    if (!Array.isArray(rawXI) || rawXI.length !== xi.length) return { status: 'mismatch', reason: 'xi-shape' }
    for (let i = 0; i < xi.length; i++) {
      const submitted = rawXI[i] as Record<string, unknown>
      if (submitted?.pos !== xi[i].pos || submitted?.name !== xi[i].name || submitted?.overall !== xi[i].overall) {
        return { status: 'mismatch', reason: `xi:${i}` }
      }
    }
    return { status: 'match', xi }
  } catch (error) {
    if (error instanceof MissingReplayPool) {
      return { status: 'indeterminate', reason: error.message }
    }
    const message = error instanceof Error ? error.message : String(error)
    return { status: 'indeterminate', reason: `exception:${message}` }
  }
}

function getReplayPool(data: ReplayPoolData, league: League, isCup: boolean): Squad[] {
  const key = replayPoolKey(league, isCup)
  const pool = data.pools?.[key]
  if (!Array.isArray(pool) || pool.length === 0) throw new MissingReplayPool(key)
  return pool
}

function replayPoolSource(data: ReplayPoolData): ReplayPoolSource {
  return {
    engineVersion: data.engineVersion ?? ENGINE_VERSION,
    pool(league, isCup) {
      return getReplayPool(data, league, isCup)
    },
  }
}

export async function verifyDailyChallengeReplay(
  row: DailyReplayScoreRow,
  rawTrace: unknown,
  options: { paidEntitled: boolean; authoritativeChallenge?: AuthoritativeDailyChallenge | null },
  replayPools: ReplayPoolData,
): Promise<DailyReplayVerification> {
  // The pools of the Daily's version (engineVersionForDailyDay): the caller fetches them.
  if (!isSupportedEngineVersion(replayPools.engineVersion ?? ENGINE_VERSION)) {
    return { status: 'indeterminate', reason: 'pool-engine-version' }
  }
  const poolGroupMatches = replayPools.pool === undefined || replayPools.pool === row.pool ||
    (row.league === 'brasileirao2026' && replayPools.pool === 'multi-brasileirao2026')
  if (!poolGroupMatches) return { status: 'indeterminate', reason: 'pool-data-group' }
  return verifyDailyChallengeReplayFromPools(row, rawTrace, options, replayPoolSource(replayPools))
}
