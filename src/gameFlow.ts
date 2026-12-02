import { CatalogPoolUnavailable, getCatalogPool, loadCatalogPool } from './catalogPools'
import { LEGACY_CATALOG_REVISION } from '../supabase/functions/_shared/catalogRevision'
import { activeEngineVersion, dailyEngineVersion, gameEngineVersion } from './engineSchedule'
import { isSupportedEngineVersion } from './engine/engineVersion'
import { leagueEngineVersionAtStart } from '../supabase/functions/_shared/competitionLaunch'
import {
  startDraft, startDailyDuelDraft, startRosterDraft, potPicksFor, rerollBudget,
  startMidSeasonDraft,
  type DraftState, type RosterDraftState, type MidSeasonDraftState, type PickedPlayer,
} from './engine/draft'
import { startFreeDraft } from './engine/freeDraft'
import { FORMATIONS } from './engine/formations'
import {
  challengeDayFromNumber,
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  DAILY_DUEL_EXTRA_FIRST_DAY_INDEX,
  groupForDaily,
  resolveDailyExtraDuel,
  resolveDailyDuel,
} from './engine/daily'
import {
  buildSeasonFromConfig,
  buildUserTeam,
  draftPoolForConfig,
  drawRngForConfig,
  MissingReplayPool,
  newMatchRng,
  replayPoolKey,
  requiredPoolsFor,
  startWorldCupDraftFromConfig,
  xiFromDraft,
  type ReplayPoolSource,
  type SeasonBuildResult,
} from './engine/dailyReplay'
import { autoPickLineup, lineupToXI, resetStatuses, type RosterPlayer } from './engine/roster'
import { mulberry32, randomSeed, type Rng } from './engine/rng'
import type { XIEntry } from './engine/sim'
import type { TeamInfo } from './engine/team'
import type { Squad } from './data/types'
import { commitDailyDraftStart } from './dailyLifecycle'
import type { GameConfig } from './screens/Home'
import type { DailyChallengeTrace } from './dailyLeaderboard'
import type { StorageScope } from './storageScope'

export interface DailyStartResult {
  group: ReturnType<typeof groupForDaily>
  streak: number
}

export interface DraftStartResult {
  rng: Rng
  draft: DraftState | null
  rosterDraft: RosterDraftState | null
  daily?: DailyStartResult
}

export type { SeasonBuildResult } from './engine/dailyReplay'
export { buildUserTeam, newMatchRng, xiFromDraft }

export function restoreMatchRng(state: number): Rng {
  return mulberry32(state)
}

export function newGameSeed(): number {
  return randomSeed()
}

function catalogRevisionForConfig(cfg: GameConfig, engineVersion: number): string | undefined {
  if (engineVersion !== 8) {
    if (cfg.catalogRevision !== undefined) throw new CatalogPoolUnavailable()
    return undefined
  }
  const revision = cfg.catalogRevision === undefined ? LEGACY_CATALOG_REVISION : cfg.catalogRevision
  // These replay protocols have no non-legacy catalog identity. Never use a solo pin for them.
  if ((cfg.daily !== undefined || cfg.challenge) && revision !== LEGACY_CATALOG_REVISION) {
    throw new CatalogPoolUnavailable()
  }
  return revision
}

function clientReplayPools(cfg: GameConfig): ReplayPoolSource {
  const engineVersion = configEngineVersion(cfg)
  const revision = catalogRevisionForConfig(cfg, engineVersion)
  return {
    engineVersion,
    pool(league, isCup) {
      const pool = getCatalogPool(league, isCup, engineVersion, revision)
      if (pool.length === 0) throw new MissingReplayPool(replayPoolKey(league, isCup))
      return pool
    },
  }
}

/**
 * The engine version a solo game, Daily or friend challenge that starts now plays: a Daily takes
 * the version of its day, a friend challenge the version of the result it replays (when this build
 * plays it, so the deal is the same), anything else the version live now. A league that starts with
 * a later version plays that one (a store binary that declares it offers it before the version is
 * live, src/competitionLaunch.ts). A stamp already on `cfg` is ignored: the menu's last config may
 * carry the stamp of an older game. (A room's config carries the room's engine_version and does not
 * come through here.)
 */
export function engineVersionForNewGame(cfg: GameConfig): number {
  if (cfg.daily !== undefined) return dailyEngineVersion(challengeDayFromNumber(cfg.daily))
  if (cfg.challenge && isSupportedEngineVersion(cfg.challengeOrigin?.engineV)) return cfg.challengeOrigin.engineV
  return leagueEngineVersionAtStart(cfg.league, activeEngineVersion())
}

/** The version of a config that already started (a running game, a room, a loaded save). */
export function configEngineVersion(cfg: Pick<GameConfig, 'engineVersion'>): number {
  return gameEngineVersion(cfg.engineVersion)
}

export async function preloadPoolForConfig(cfg: GameConfig): Promise<void> {
  const engineVersion = configEngineVersion(cfg)
  const revision = catalogRevisionForConfig(cfg, engineVersion)
  await Promise.all(requiredPoolsFor(cfg).map(({ league, isCup }) => loadCatalogPool(league, isCup, engineVersion, revision)))
}

export async function startDraftFlow(
  cfg: GameConfig,
  paid: boolean,
  dailyTrace?: DailyChallengeTrace | null,
  scope?: StorageScope,
  stillCurrent: () => boolean = () => true,
): Promise<DraftStartResult> {
  await preloadPoolForConfig(cfg)
  if (!stillCurrent()) throw new Error('gameplay-owner-changed')
  const draftRng = mulberry32(cfg.seed ?? randomSeed())
  const { total, adGated } = rerollBudget(cfg.encyclopedia, paid)
  const engineVersion = configEngineVersion(cfg)
  const pool = draftPoolForConfig(cfg, clientReplayPools(cfg))
  const dailyDayIndex = cfg.daily ? challengeDayFromNumber(cfg.daily) : undefined
  const dailyDuel = dailyDayIndex === undefined
    ? undefined
    : cfg.dailySlot === 'x'
      ? dailyDayIndex >= DAILY_DUEL_EXTRA_FIRST_DAY_INDEX
        ? resolveDailyExtraDuel(dailyDayIndex, pool)
        : undefined
      : dailyDayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX
        ? resolveDailyDuel(dailyDayIndex, pool)
        : undefined
  if (dailyDuel && cfg.manager) throw new Error('daily-duel-manager-not-supported')
  const started: DraftStartResult = cfg.manager
    ? {
        rng: draftRng,
        draft: null,
        rosterDraft: startRosterDraft(pool, draftRng, total, adGated, cfg.stars, potPicksFor(cfg.mode), engineVersion, cfg.catalogRevision),
      }
    : {
    rng: draftRng,
    draft: dailyDuel
      ? startDailyDuelDraft(
          pool,
          FORMATIONS.find((f) => f.id === cfg.formationId)!,
          draftRng,
          dailyDuel,
          total,
          cfg.stars,
          potPicksFor(cfg.mode),
          adGated,
          engineVersion,
          cfg.catalogRevision,
        )
      : startDraft(
          pool,
          FORMATIONS.find((f) => f.id === cfg.formationId)!,
          draftRng,
          total,
          cfg.stars,
          potPicksFor(cfg.mode),
          adGated,
          engineVersion,
          cfg.catalogRevision,
        ),
    rosterDraft: null,
  }

  if (cfg.daily) {
    // Commit the resumable draft before consuming the attempt. Use the challenge encoded in cfg,
    // not the wall clock after a potentially slow pool preload, so a 03:00 UTC rollover cannot
    // charge yesterday's challenge against today's quota.
    if (!stillCurrent()) throw new Error('gameplay-owner-changed')
    started.daily = commitDailyDraftStart(cfg, started.draft, started.rosterDraft, dailyTrace, scope)
  }
  return started
}

/** The squads a practice run picks from: the pool the normal draft of this config draws from. */
export async function freeDraftPoolFlow(cfg: GameConfig): Promise<Squad[]> {
  await preloadPoolForConfig(cfg)
  return draftPoolForConfig(cfg, clientReplayPools(cfg))
}

/**
 * The start of a practice run (src/practiceRun.ts): an empty XI for the player to fill by hand.
 * Nothing is drawn and no Daily is charged; the rng only serves the season built afterwards.
 */
export async function startFreeDraftFlow(
  cfg: GameConfig,
  stillCurrent: () => boolean = () => true,
): Promise<DraftStartResult> {
  const pool = await freeDraftPoolFlow(cfg)
  if (!stillCurrent()) throw new Error('gameplay-owner-changed')
  return {
    rng: mulberry32(cfg.seed ?? randomSeed()),
    draft: startFreeDraft(pool, FORMATIONS.find((f) => f.id === cfg.formationId)!, configEngineVersion(cfg), cfg.catalogRevision),
    rosterDraft: null,
  }
}

export function xiFromRosterDraft(draft: RosterDraftState, cfg: GameConfig): XIEntry[] {
  const formation = FORMATIONS.find((f) => f.id === cfg.formationId)!
  return lineupToXI(draft.roster, autoPickLineup(draft.roster, formation), formation)
}

export function pickedPlayersFromDraft(draft: DraftState): PickedPlayer[] {
  return draft.picks as PickedPlayer[]
}

export function resetManagerRosterStatuses(roster: RosterPlayer[]): void {
  resetStatuses(roster)
}

export async function startMidSeasonDraftFlow(
  cfg: GameConfig,
  roster: RosterPlayer[],
  currentRng?: Rng | null,
): Promise<MidSeasonDraftState> {
  await preloadPoolForConfig(cfg)
  const engineVersion = configEngineVersion(cfg)
  const pool = draftPoolForConfig(cfg, clientReplayPools(cfg))
  return startMidSeasonDraft(pool, currentRng ?? newMatchRng(), roster, engineVersion, cfg.catalogRevision)
}

export async function startWorldCupDraftFlow(
  cfg: GameConfig,
  currentRng?: Rng | null,
): Promise<DraftState> {
  const engineVersion = configEngineVersion(cfg)
  await loadCatalogPool('wc2026', false, engineVersion, catalogRevisionForConfig(cfg, engineVersion))
  return startWorldCupDraftFromConfig(cfg, currentRng, clientReplayPools(cfg))
}

export async function buildSeasonFlow(
  cfg: GameConfig,
  team: TeamInfo,
  xi: XIEntry[],
  currentRng?: Rng | null,
  dailyTrace?: DailyChallengeTrace | null,
): Promise<SeasonBuildResult> {
  await preloadPoolForConfig(cfg)
  return buildSeasonFromConfig(
    cfg,
    team,
    xi,
    drawRngForConfig(cfg, currentRng),
    dailyTrace,
    clientReplayPools(cfg),
  )
}
