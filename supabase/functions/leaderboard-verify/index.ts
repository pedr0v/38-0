// Observer-mode Daily Challenge replay verifier.
//
// Invoke with a valid Supabase gateway JWT plus x-cron-secret.
// Deploy the migration before this function.
// Upload replay pools when the engine or pool manifest changes.
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  cors,
  isCronAuthorizedRequest,
  json,
  record,
  requiredEnv,
  text,
} from '../_shared/discord.ts'
import {
  planVerificationBatch,
  type VerificationProfileRow,
  type VerificationScoreRow,
  type VerificationTraceRow,
} from '../_shared/leaderboardVerifyPlan.ts'
import {
  applyVerificationVerdicts,
  fetchVerificationCandidates,
} from '../_shared/leaderboardVerifyBatch.ts'
import { dailyVerifyDates } from '../_shared/dailyRankedWindow.ts'
import { membershipAt } from '../_shared/membership.ts'
import { isReplayPoolHash, judgeOnRecordedPool, withReplayPoolContentHash, type HashedReplayPool } from '../_shared/replayPoolHash.ts'
import { dailyEngineVersion, refreshEngineSchedule, type EngineScheduleRpc } from '../_shared/engineSchedule.ts'
// @deno-types="../_shared/engineBundle.d.ts"
import {
  ENGINE_VERSION,
  type AuthoritativeDailyChallenge,
  type ReplayPoolData,
  verifyDailyChallengeReplay,
} from '../_shared/engineBundle.mjs'
import { withSentry } from '../_shared/sentry.ts'

const DAY_MS = 24 * 3_600_000
const REPLAY_POOLS_BUCKET = 'replay-pools'
const DEFAULT_MAX_ROWS = 240
// The newest days of dailyVerifyDates: the current day of the main Daily and the one before it, which
// is the current day of the extra until 15:00 UTC.
const CURRENT_DATES = 2
const replayPoolCache = new Map<string, Promise<HashedReplayPool<ReplayPoolData> | null>>()

interface ScoreRow extends VerificationScoreRow {
  challenge_date: string
  challenge_key: string
  pool: string
  daily_number: number
  league: string
  mode: string
  duel_side: 'A' | 'B' | null
  user_id: string
  points: number
  wins: number
  draws: number
  losses: number
  goal_difference: number
  final_position: number | null
  won_title: boolean
  is_perfect: boolean
  created_at: string
  verify_note: string | null
}

interface CandidateBundle {
  row: ScoreRow
  trace: VerificationTraceRow | null
  profile: VerificationProfileRow | null
  agenda: AuthoritativeDailyChallenge | null
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function nullableNumberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function scoreRow(value: unknown): ScoreRow {
  const row = record(value)
  return {
    challenge_date: text(row.challenge_date) ?? '',
    challenge_key: text(row.challenge_key) ?? '',
    pool: text(row.pool) ?? '',
    daily_number: numberValue(row.daily_number),
    league: text(row.league) ?? '',
    mode: text(row.mode) ?? '',
    duel_side: row.duel_side === 'A' || row.duel_side === 'B' ? row.duel_side : null,
    user_id: text(row.user_id) ?? '',
    points: numberValue(row.points),
    wins: numberValue(row.wins),
    draws: numberValue(row.draws),
    losses: numberValue(row.losses),
    goal_difference: numberValue(row.goal_difference),
    final_position: nullableNumberValue(row.final_position),
    won_title: row.won_title === true,
    is_perfect: row.is_perfect === true,
    created_at: text(row.created_at) ?? '',
    verify_note: text(row.verify_note) ?? null,
  }
}

function traceRow(value: unknown): VerificationTraceRow | null {
  const row = record(value)
  const challengeKey = text(row.challenge_key)
  const userId = text(row.user_id)
  if (!challengeKey || !userId) return null
  return {
    challenge_key: challengeKey,
    user_id: userId,
    engine_version: nullableNumberValue(row.engine_version),
    trace: row.trace,
  }
}

function profileRow(value: unknown): VerificationProfileRow | null {
  const row = record(value)
  const id = text(row.id)
  return id ? { ...row, id } : null
}

function agendaChallenge(value: unknown): AuthoritativeDailyChallenge | null {
  const row = record(value)
  if (!text(row.pool) || !text(row.league) || !text(row.mode)) return null
  return {
    group: String(row.pool),
    league: String(row.league),
    mode: String(row.mode),
    formationId: String(row.formation_id),
    style: String(row.style),
    seed: Number(row.seed),
    dayIndex: Number(row.day_index),
    number: Number(row.daily_number),
    stars: row.stars === true,
    encyclopedia: row.encyclopedia === null || row.encyclopedia === undefined ? null : row.encyclopedia === true,
    ...(row.duel ? { duel: row.duel } : {}),
  } as AuthoritativeDailyChallenge
}

function candidateBundle(value: unknown): CandidateBundle | null {
  const bundle = record(value)
  const row = scoreRow(bundle.row)
  if (!row.challenge_key || !row.user_id) return null
  return {
    row,
    trace: traceRow(bundle.trace),
    profile: profileRow(bundle.profile),
    agenda: agendaChallenge(bundle.agenda),
  }
}

function replayRow(row: ScoreRow) {
  return {
    challenge_date: row.challenge_date,
    challenge_key: row.challenge_key,
    pool: row.pool,
    daily_number: row.daily_number,
    league: row.league,
    mode: row.mode,
    duelSide: row.duel_side,
    points: row.points,
    wins: row.wins,
    draws: row.draws,
    losses: row.losses,
    goalDifference: row.goal_difference,
    finalPosition: row.final_position,
    wonTitle: row.won_title,
    isPerfect: row.is_perfect,
    created_at: row.created_at,
  }
}

function maxRows(): number {
  const parsed = Number.parseInt(Deno.env.get('LEADERBOARD_VERIFY_MAX_ROWS') ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_ROWS
}

function replayPoolPath(pool: string, engineVersion: number): string {
  return `v${engineVersion}/${pool}.json`
}

// A Daily plays the engine version of its day (engineVersionForDailyDay): when the next version
// starts, the rows of the days before it replay on the previous version's pools and today's on the
// new ones.
function challengeDateEngineVersion(challengeDate: string): number {
  return dailyEngineVersion(Math.floor(Date.parse(`${challengeDate}T00:00:00Z`) / DAY_MS))
}

function replayPoolGroup(pool: string, league: string): string {
  return pool === 'br' && league === 'brasileirao2026' ? 'multi-brasileirao2026' : pool
}

function storageErrorMessage(error: unknown): string {
  const row = record(error)
  return text(row.message) ?? text(row.error) ?? text(row.statusCode) ?? 'download failed'
}

async function normalizeReplayPool(value: unknown, pool: string, engineVersion: number): Promise<HashedReplayPool<ReplayPoolData> | null> {
  const row = record(value)
  if (row.engineVersion !== undefined && row.engineVersion !== engineVersion) {
    console.warn(`[leaderboard-verify] replay pool ${pool} version mismatch`)
    return null
  }
  if (row.pool !== undefined && row.pool !== pool) {
    console.warn(`[leaderboard-verify] replay pool ${pool} group mismatch`)
    return null
  }
  if (!row.pools || typeof row.pools !== 'object') {
    console.warn(`[leaderboard-verify] replay pool ${pool} malformed`)
    return null
  }
  return await withReplayPoolContentHash({ ...(row as unknown as ReplayPoolData), engineVersion })
}

async function fetchReplayPool(admin: SupabaseClient, pool: string, engineVersion: number): Promise<HashedReplayPool<ReplayPoolData> | null> {
  const path = replayPoolPath(pool, engineVersion)
  const { data, error } = await admin.storage.from(REPLAY_POOLS_BUCKET).download(path)
  if (error) {
    console.warn(`[leaderboard-verify] missing replay pool ${REPLAY_POOLS_BUCKET}/${path}: ${storageErrorMessage(error)}`)
    return null
  }
  try {
    return await normalizeReplayPool(JSON.parse(await data.text()), pool, engineVersion)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[leaderboard-verify] invalid replay pool ${REPLAY_POOLS_BUCKET}/${path}: ${message}`)
    return null
  }
}

// The pool hash each Daily day of the run was played on (daily_replay_pool_hashes, recorded by
// daily-challenge-submit), by `${challengeDate}:${engineVersion}:${group}`. Read only: the cron never
// records one. A failed read leaves the map empty, and then no mismatch of the run rejects.
async function dailyStartPoolHashes(admin: SupabaseClient, dates: readonly string[]): Promise<Map<string, string>> {
  const { data, error } = await admin
    .from('daily_replay_pool_hashes')
    .select('challenge_date,engine_version,pool_group,pool_hash')
    .in('challenge_date', [...dates])
  if (error) {
    console.warn(`[leaderboard-verify] replay pool hashes unavailable: ${error.message}`)
    return new Map()
  }
  const hashes = new Map<string, string>()
  for (const value of data ?? []) {
    const row = record(value)
    if (isReplayPoolHash(row.pool_hash)) hashes.set(`${text(row.challenge_date)}:${row.engine_version}:${text(row.pool_group)}`, row.pool_hash)
  }
  return hashes
}

function replayPool(admin: SupabaseClient, pool: string, engineVersion: number): Promise<HashedReplayPool<ReplayPoolData> | null> {
  const key = `${engineVersion}:${pool}`
  let cached = replayPoolCache.get(key)
  if (!cached) {
    cached = fetchReplayPool(admin, pool, engineVersion).then(
      (value) => {
        if (!value) replayPoolCache.delete(key)
        return value
      },
      (error) => {
        replayPoolCache.delete(key)
        throw error
      },
    )
    replayPoolCache.set(key, cached)
  }
  return cached
}

// Judges the unsettled rows of `dates` and writes their verdicts.
async function verifyDates(admin: SupabaseClient, dates: readonly string[]) {
  // One batch per engine version: the dates share one except in the first days of a version.
  const datesByVersion = new Map<number, string[]>()
  for (const date of dates) {
    const engineVersion = challengeDateEngineVersion(date)
    datesByVersion.set(engineVersion, [...(datesByVersion.get(engineVersion) ?? []), date])
  }
  const batches = await Promise.all([...datesByVersion].map(async ([engineVersion, versionDates]) => {
    const data = await fetchVerificationCandidates(admin, versionDates, maxRows(), engineVersion)
    const bundles = data
      .map(candidateBundle)
      .filter((bundle): bundle is CandidateBundle => !!bundle)
    const plans = planVerificationBatch(
      bundles.map((bundle) => bundle.row),
      bundles.flatMap((bundle) => bundle.trace ? [bundle.trace] : []),
      bundles.flatMap((bundle) => bundle.profile ? [bundle.profile] : []),
      engineVersion,
    )
    return { engineVersion, bundles, plans }
  }))
  const agendaByScore = new Map(batches.flatMap(({ bundles }) =>
    bundles.map((bundle) => [`${bundle.row.challenge_key}:${bundle.row.user_id}`, bundle.agenda] as const)))
  const plans = batches.flatMap(({ engineVersion, plans }) => plans.map((plan) => ({ ...plan, engineVersion })))
  const replayPlans = plans.filter((plan) => plan.action === 'replay')
  const groups = [...new Set(replayPlans.map((plan) => `${plan.engineVersion}:${replayPoolGroup(plan.row.pool, plan.row.league)}`))]
  const poolEntries = await Promise.all(groups.map(async (key) => {
    const [engineVersion, group] = [Number(key.slice(0, key.indexOf(':'))), key.slice(key.indexOf(':') + 1)]
    return [key, await replayPool(admin, group, engineVersion)] as const
  }))
  const poolsByGroup = new Map(poolEntries)
  const startPoolHashes = replayPlans.length > 0 ? await dailyStartPoolHashes(admin, dates) : new Map<string, string>()
  const verdicts: Array<{
    challenge_key: string
    user_id: string
    verified: boolean | null
    verify_note: string | null
  }> = []
  let verified = 0
  let rejected = 0
  let skipped = 0

  for (const plan of plans) {
    if (plan.action === 'leave') {
      skipped++
      continue
    }
    if (plan.action === 'apply') {
      verdicts.push({
        challenge_key: plan.row.challenge_key,
        user_id: plan.row.user_id,
        verified: null,
        verify_note: plan.verifyNote,
      })
      skipped++
      continue
    }

    const group = replayPoolGroup(plan.row.pool, plan.row.league)
    const replayPools = poolsByGroup.get(`${plan.engineVersion}:${group}`)
    if (!replayPools) {
      verdicts.push({
        challenge_key: plan.row.challenge_key,
        user_id: plan.row.user_id,
        verified: null,
        verify_note: 'indeterminate:replay-pool-unavailable',
      })
      skipped++
      continue
    }
    const replayed = await verifyDailyChallengeReplay(
      replayRow(plan.row),
      plan.trace,
      {
        paidEntitled: membershipAt(plan.profile, plan.row.created_at),
        authoritativeChallenge: agendaByScore.get(`${plan.row.challenge_key}:${plan.row.user_id}`) ?? null,
      },
      replayPools,
    ).catch((replayError: unknown) => ({
      status: 'indeterminate' as const,
      reason: `exception:${replayError instanceof Error ? replayError.message : String(replayError)}`,
    }))
    // verified = false only on the pool the Daily day started on: a row of a day whose pool
    // changed since (a replay-pools upload) or was never recorded stays verified = null.
    const result = judgeOnRecordedPool(
      replayed,
      startPoolHashes.get(`${plan.row.challenge_date}:${plan.engineVersion}:${group}`) ?? null,
      replayPools.contentHash,
    )
    if (result.status === 'match') {
      verdicts.push({
        challenge_key: plan.row.challenge_key,
        user_id: plan.row.user_id,
        verified: true,
        verify_note: null,
      })
      verified++
    } else if (result.status === 'mismatch') {
      verdicts.push({
        challenge_key: plan.row.challenge_key,
        user_id: plan.row.user_id,
        verified: false,
        verify_note: result.reason,
      })
      rejected++
    } else {
      verdicts.push({
        challenge_key: plan.row.challenge_key,
        user_id: plan.row.user_id,
        verified: null,
        verify_note: `indeterminate:${result.reason}`.slice(0, 160),
      })
      console.warn('[leaderboard-verify] replay indeterminate', JSON.stringify({
        challengeKey: plan.row.challenge_key,
        userId: plan.row.user_id,
        reason: result.reason,
      }))
      skipped++
    }
  }

  await applyVerificationVerdicts(admin, verdicts)
  return { datesByVersion, considered: plans.length, verified, rejected, skipped }
}

Deno.serve(withSentry('leaderboard-verify', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    if (!isCronAuthorizedRequest(req)) return json({ ok: false, error: 'unauthorized' }, 401)
    const admin = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false } },
    )
    const dates = dailyVerifyDates(Date.now())
    await refreshEngineSchedule(admin as unknown as EngineScheduleRpc)
    // Two passes: the current days are judged and written before the older ones are read, so whatever
    // is unsettled there neither takes a row of their batch nor delays or loses their verdicts.
    const passes = [
      await verifyDates(admin, dates.slice(0, CURRENT_DATES)),
      await verifyDates(admin, dates.slice(CURRENT_DATES)),
    ]
    const total = (count: 'considered' | 'verified' | 'rejected' | 'skipped') => passes.reduce((sum, pass) => sum + pass[count], 0)

    return json({
      ok: true,
      engineVersion: ENGINE_VERSION,
      engineVersions: Object.fromEntries(passes.flatMap((pass) => [...pass.datesByVersion].flatMap(([version, versionDates]) => versionDates.map((date) => [date, version])))),
      dates,
      considered: total('considered'),
      verified: total('verified'),
      rejected: total('rejected'),
      skipped: total('skipped'),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[leaderboard-verify]', message)
    return json({ ok: false, error: message, engineVersion: ENGINE_VERSION }, 500)
  }
}))
