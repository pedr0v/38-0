// Server-authoritative Daily Challenge submission. The browser supplies its compact decision trace
// and claimed result; this function binds the authenticated user/profile, canonicalizes the key,
// replays the engine when the versioned server pool is available, and commits score+trace atomically.
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { cors, json as responseJson, record, requiredEnv, text } from '../_shared/discord.ts'
import { dailyCompatibleFingerprint } from '../_shared/dailyCompatibleFingerprints.ts'
import { ruleDailyEngineVersion } from '../_shared/dailyEngineVersionPolicy.ts'
import {
  agendaEtagStanding,
  engineFingerprintStanding,
  refreshPublishedEngineFingerprints,
  type PublishedValuesRpc,
} from '../_shared/dailyPublishedValues.ts'
import { AGENDA_SKEW_NOTE, ENGINE_FINGERPRINT_NOTE } from '../_shared/leaderboardVerifyPlan.ts'
import { membershipOf } from '../_shared/membership.ts'
import { isReplayPoolHash, judgeOnRecordedPool, withReplayPoolContentHash, type HashedReplayPool } from '../_shared/replayPoolHash.ts'
import {
  dailyEngineVersion,
  engineScheduleStamp,
  liveEngineVersion,
  refreshEngineSchedule,
  responseEngineVersion,
  type EngineScheduleRpc,
} from '../_shared/engineSchedule.ts'
// @deno-types="../_shared/engineBundle.d.ts"
import {
  ENGINE_FINGERPRINT,
  type AuthoritativeDailyChallenge,
  challengeDayIndex,
  type ReplayPoolData,
  validateDailyChallengeIdentity,
  verifyDailyChallengeReplay,
} from '../_shared/engineBundle.mjs'
import { CLIENT_BUILD_ID } from '../../../src/clientBuild.ts'
import { withSentry } from '../_shared/sentry.ts'

type Row = Record<string, unknown>
const REPLAY_POOLS_BUCKET = 'replay-pools'
const VALID_POOLS = new Set(['br', 'en', 'wc', 'lib', 'ch', 'euro', 'season'])
// Mirrors every canonical formation the widened Duel draw can publish. This function must ship
// BEFORE any future web expansion, or that formation's scores are rejected as invalid traces.
const VALID_FORMATIONS = new Set([
  '4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4', '4-3-2-1', '5-3-2', '5-4-1', '3-4-3',
])
const VALID_STYLES = new Set(['defensive', 'balanced', 'offensive'])
const TRACE_KEYS = new Set(['v', 'f', 's', 'a', 'e', 'u', 'd', 'w'])
const MAX_BODY_BYTES = 32 * 1024
const DAILY_ORIGIN_MS = Date.UTC(2026, 5, 16)
const DAILY_DUEL_CUTOVER_DATE = '2026-07-17'
const DAY_MS = 24 * 60 * 60 * 1000
const EXTRA_ROLLOVER_MS = 15 * 60 * 60 * 1000
// How many days before the current one of its slot a run is still taken: one that starts before the
// rollover and ends after it is an honest late run, in both slots. The client keeps the same number
// (src/dailyLeaderboard.ts); tests/daily-challenge-submit-behavior.test.ts holds this side to it.
const DAILY_RANKED_DAYS_BACK = 2
const CHALLENGE_KEY_SHAPE = /^\d{4}-\d{2}-\d{2}:[a-z]{2,6}(:x)?$/
const replayPoolCache = new Map<string, Promise<HashedReplayPool<ReplayPoolData> | null>>()
// The pool hash recorded for a Daily day (record_daily_replay_pool_hash), by
// `${challengeDate}:${engineVersion}:${group}`. A recorded hash never changes, so an entry does not
// expire; the map holds the few days a submission can name.
const DAILY_POOL_HASHES_MAX_KEYS = 200
const dailyPoolHashes = new Map<string, string>()

// `engineFingerprint`: the one the request is answered with (answeredEngineFingerprint).
// `dailyVersion`: the version of the Daily the answer is about, once the request named a valid one.
function stampedJson(body: unknown, status: number, engineFingerprint: string, dailyVersion?: number): Response {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return responseJson(body, status)
  return responseJson({
    ...body as Row,
    // The version of that Daily, else the version live now (PREVIOUS_ENGINE_VERSION until
    // ENGINE_VERSION starts), and when this build's ENGINE_VERSION starts (src/engineSchedule.ts
    // reads it).
    engineVersion: responseEngineVersion(dailyVersion),
    engineSchedule: engineScheduleStamp(),
    engineFingerprint,
    clientBuildId: CLIENT_BUILD_ID,
  }, status)
}

function clientProbeResponse(engineFingerprint: string): Response {
  return new Response(JSON.stringify({
    ok: true,
    clientBuildId: CLIENT_BUILD_ID,
    engineVersion: liveEngineVersion(),
    engineSchedule: engineScheduleStamp(),
    engineFingerprint,
  }), {
    status: 200,
    headers: {
      ...cors,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, max-age=0',
    },
  })
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function boolean(value: unknown): boolean {
  return value === true
}

// Shape-only check. Anything that is not a bare sha256 hex digest is treated as "not sent", so a
// garbled field degrades to today's behaviour instead of forcing every submission fail-open.
function engineFingerprintText(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null
}

// Same contract, same reason: a malformed value must read as "not sent", never as "skew". Treating
// junk as skew would let any client skip its own replay verification by sending one bad field.
function agendaEtagText(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null
}

type PublishedAgenda = { etag: string; challenge: AuthoritativeDailyChallenge }

function publishedAgendaFrom(value: unknown): PublishedAgenda | null {
  const row = record(value)
  const etag = agendaEtagText(row.etag)
  if (!etag) return null
  return {
    etag,
    challenge: {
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
    } as AuthoritativeDailyChallenge,
  }
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Row)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalValue(item)]),
  )
}

async function sha256Hex(value: unknown): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(canonicalValue(value)))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function date(value: unknown): string | null {
  const raw = text(value)
  return raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null
}

function validTraceOps(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 80 && value.every((raw) => {
    if (!Array.isArray(raw)) return false
    if (raw.length === 1 && raw[0] === 'r') return true
    // ['s', fromSlot, toSlot]: a signed player moved between two slots. Whether the move was legal
    // is the replay's question (src/engine/draftSwap.ts), as with a signing.
    if (raw.length === 3 && raw[0] === 's') {
      return Number.isInteger(raw[1]) && Number(raw[1]) >= 0 && Number(raw[1]) <= 10
        && Number.isInteger(raw[2]) && Number(raw[2]) >= 0 && Number(raw[2]) <= 10
    }
    return raw.length === 3 && raw[0] === 'p'
      && Number.isInteger(raw[1]) && Number(raw[1]) >= 0 && Number(raw[1]) <= 63
      && Number.isInteger(raw[2]) && Number(raw[2]) >= 0 && Number(raw[2]) <= 10
  })
}

function validTrace(value: unknown): value is Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const trace = value as Row
  if (Object.keys(trace).some((key) => !TRACE_KEYS.has(key))) return false
  if (trace.v !== 1 || !VALID_FORMATIONS.has(text(trace.f) ?? '') || !VALID_STYLES.has(text(trace.s) ?? '')) return false
  if (trace.a !== undefined && (!Number.isInteger(trace.a) || Number(trace.a) < 1 || Number(trace.a) > 2)) return false
  if (trace.e !== undefined && trace.e !== 1 && trace.e !== true) return false
  if (trace.u !== undefined && trace.u !== 'A' && trace.u !== 'B') return false
  if (!validTraceOps(trace.d)) return false
  return trace.w === undefined || trace.w === 'decline' || validTraceOps(trace.w)
}

function bearer(req: Request): string | null {
  const header = req.headers.get('authorization') ?? ''
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match?.[1]?.trim() || null
}

async function fetchReplayPool(admin: SupabaseClient, pool: string, engineVersion: number): Promise<HashedReplayPool<ReplayPoolData> | null> {
  const path = `v${engineVersion}/${pool}.json`
  const { data, error } = await admin.storage.from(REPLAY_POOLS_BUCKET).download(path)
  if (error) {
    console.warn(`[daily-challenge-submit] replay pool unavailable: ${path}`)
    return null
  }
  try {
    const parsed = record(JSON.parse(await data.text()))
    if (parsed.engineVersion !== undefined && parsed.engineVersion !== engineVersion) return null
    if (parsed.pool !== undefined && parsed.pool !== pool) return null
    return parsed.pools && typeof parsed.pools === 'object'
      ? await withReplayPoolContentHash({ ...(parsed as unknown as ReplayPoolData), engineVersion })
      : null
  } catch {
    return null
  }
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

// The hash of the pool this Daily day is played on: the first submission of the day, version and
// group that reaches the replay records the pool it read, and every later one (on any instance)
// gets that record back, also after a replay-pools upload. Null when the record fails: the replay
// then cannot prove a mismatch (judgeOnRecordedPool).
async function dailyStartPoolHash(
  admin: SupabaseClient,
  challengeDate: string,
  engineVersion: number,
  group: string,
  usedHash: string,
): Promise<string | null> {
  const key = `${challengeDate}:${engineVersion}:${group}`
  const known = dailyPoolHashes.get(key)
  if (known) return known
  const { data, error } = await admin.rpc('record_daily_replay_pool_hash', {
    p_challenge_date: challengeDate,
    p_engine_version: engineVersion,
    p_pool_group: group,
    p_pool_hash: usedHash,
  })
  if (error || !isReplayPoolHash(data)) {
    console.warn('[daily-challenge-submit] replay pool hash not recorded', JSON.stringify({ key, error: error?.message ?? null }))
    return null
  }
  if (dailyPoolHashes.size >= DAILY_POOL_HASHES_MAX_KEYS) dailyPoolHashes.clear()
  dailyPoolHashes.set(key, data)
  return data
}

function replayPoolGroup(pool: string, league: string): string {
  // The existing Daily `br` artifact predates the 2026-era pool. Reuse the already-versioned
  // multiplayer artifact rather than duplicating payloads or changing the historical `br` object.
  return pool === 'br' && league === 'brasileirao2026' ? 'multi-brasileirao2026' : pool
}

function scoreFromBody(input: Row) {
  const points = integer(input.points)
  const wins = integer(input.wins)
  const draws = integer(input.draws)
  const losses = integer(input.losses)
  const goalDifference = integer(input.goalDifference)
  const finalPosition = input.finalPosition == null ? null : integer(input.finalPosition)
  if (
    points == null || wins == null || draws == null || losses == null || goalDifference == null ||
    (input.finalPosition != null && finalPosition == null) || wins < 0 || draws < 0 || losses < 0 ||
    points !== 3 * wins + draws || wins + draws + losses > 84 ||
    goalDifference < -1000 || goalDifference > 1000 || (finalPosition != null && finalPosition < 1)
  ) throw new Error('invalid-score')
  return {
    points,
    wins,
    draws,
    losses,
    goalDifference,
    finalPosition,
    wonTitle: boolean(input.wonTitle),
    isPerfect: boolean(input.isPerfect),
  }
}

function replayRow(input: Row, score: ReturnType<typeof scoreFromBody>) {
  const challengeDate = date(input.challengeDate)
  const pool = text(input.pool)
  const mainChallengeKey = challengeDate && pool ? `${challengeDate}:${pool}` : null
  const suppliedChallengeKey = input.challengeKey !== undefined
  const requestedChallengeKey = text(input.challengeKey)
  const challengeKey = requestedChallengeKey ?? mainChallengeKey
  const isExtraSlot = mainChallengeKey !== null && challengeKey === `${mainChallengeKey}:x`
  const dailyNumber = integer(input.dailyNumber)
  const league = text(input.league)
  const mode = text(input.mode)
  const challengeMs = challengeDate ? Date.parse(`${challengeDate}T00:00:00.000Z`) : Number.NaN
  const canonicalNumber = Number.isFinite(challengeMs)
    ? Math.floor((challengeMs - DAILY_ORIGIN_MS) / DAY_MS) + 1
    : null
  // The engine's day index owns rollover semantics (including the one-off early opening of the
  // first Duel day). Hand-rolling `now - 3h` here rejected early-window submissions as "future".
  const sentDayIndex = challengeMs / DAY_MS
  const currentDayIndex = isExtraSlot
    ? Math.floor((Date.now() - EXTRA_ROLLOVER_MS) / DAY_MS)
    : challengeDayIndex(Date.now())
  if (
    !challengeDate || !pool || !challengeKey || !VALID_POOLS.has(pool) || !dailyNumber || !league || !mode
    || (suppliedChallengeKey
      && requestedChallengeKey !== mainChallengeKey
      && requestedChallengeKey !== `${mainChallengeKey}:x`)
    || !Number.isFinite(challengeMs) || new Date(challengeMs).toISOString().slice(0, 10) !== challengeDate
    || dailyNumber !== canonicalNumber
    || sentDayIndex > currentDayIndex || sentDayIndex < currentDayIndex - DAILY_RANKED_DAYS_BACK
  ) {
    console.warn('[daily-challenge-submit] invalid-challenge', JSON.stringify({
      // Client input: only a value with the shape of a key goes to the log.
      challengeKey: challengeKey && CHALLENGE_KEY_SHAPE.test(challengeKey) ? challengeKey : null,
      slot: isExtraSlot ? 'extra' : 'main',
      currentDay: new Date(currentDayIndex * DAY_MS).toISOString().slice(0, 10),
    }))
    throw new Error('invalid-challenge')
  }
  const validCompetition = (
    (pool === 'br' && league === 'brasileirao' && ['knockout2002', 'roundRobin', 'copadobrasil'].includes(mode))
    || (
      challengeDate >= DAILY_DUEL_CUTOVER_DATE
      && pool === 'br' && league === 'brasileirao2026' && mode === 'roundRobin'
    )
    || (pool === 'en' && league === 'english' && ['roundRobin', 'facup'].includes(mode))
    || (pool === 'wc' && ['selecoes', 'wc2026'].includes(league) && mode === 'worldcup')
    || (pool === 'lib' && league === 'libertadores' && mode === 'libertadores')
    || (pool === 'ch' && league === 'champions' && mode === 'champions')
    || (pool === 'euro' && league === 'euro' && mode === 'euro')
    || (pool === 'season' && ['brasileirao', 'english'].includes(league) && mode === 'season')
  )
  if (!validCompetition) throw new Error('invalid-challenge-competition')
  return {
    challenge_date: challengeDate,
    challenge_key: challengeKey,
    pool,
    daily_number: dailyNumber,
    league,
    mode,
    ...score,
    created_at: new Date().toISOString(),
  }
}

Deno.serve(withSentry('daily-challenge-submit', async (req) => {
  // Every answer of the request goes through here, the one of the catch below too.
  let answeredDailyVersion: number | undefined
  // A client of a compatible build gets its own fingerprint back, on every answer: one answer with
  // another fingerprint is enough for its gate to close the ranked Daily (src/dailyClientGate.ts).
  let answeredEngineFingerprint: string = ENGINE_FINGERPRINT
  const json = (body: unknown, status = 200) => stampedJson(body, status, answeredEngineFingerprint, answeredDailyVersion)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ ok: false, error: 'method-not-allowed' }, 405)
  try {
    const rawBody = await req.text()
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
      return json({ ok: false, error: 'request-too-large' }, 422)
    }
    let parsedInput: unknown
    try {
      parsedInput = JSON.parse(rawBody || '{}')
    } catch {
      return json({ ok: false, error: 'invalid-json' }, 422)
    }
    const input = record(parsedInput)
    if (dailyCompatibleFingerprint(input.engineFingerprint)) answeredEngineFingerprint = input.engineFingerprint
    const admin = createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false },
    })
    // This instance's bundle is what the server publishes from now on: its fingerprint goes into
    // the history a submission's declared fingerprint is looked up in (_shared/dailyPublishedValues.ts).
    // Started here, on the probe too, so that a deploy is on record from its first request. Cached
    // per instance; never throws.
    const publishedFingerprints = refreshPublishedEngineFingerprints(admin as unknown as PublishedValuesRpc, ENGINE_FINGERPRINT)
    // Both paths below need the start of the next engine version: the probe tells the client, the
    // submission picks the version of the Daily's day. Cached per instance; never throws.
    await refreshEngineSchedule(admin as unknown as EngineScheduleRpc)
    await publishedFingerprints
    // The gate uses this fallback until another Edge response records the server identity.
    if (text(input.action) === 'client_probe') return clientProbeResponse(answeredEngineFingerprint)

    const token = bearer(req)
    if (!token) return json({ ok: false, error: 'unauthorized' }, 401)
    const { data: authData, error: authError } = await admin.auth.getUser(token)
    if (authError || !authData.user) return json({ ok: false, error: 'unauthorized' }, 401)

    if (text(input.expectedUserId) !== authData.user.id) {
      return json({ ok: false, error: 'auth-session-changed' }, 409)
    }
    // The engine version the run was drafted on, stamped by the client when the run started. It is
    // client input: ruleDailyEngineVersion below decides what it is worth for this Daily's day.
    const clientEngineVersion = integer(input.engineVersion)
    if (clientEngineVersion == null || clientEngineVersion < 1) {
      console.warn('[daily-challenge-submit] unsupported-engine-version', JSON.stringify({
        reason: 'not-a-version',
        clientEngineVersion,
      }))
      return json({ ok: false, error: 'unsupported-engine-version' }, 422)
    }
    // Optional and unauthenticated, so a malformed value is treated as absent rather than as an
    // error: the field by itself never rejects a submission, and it skips the replay only while it
    // is a fingerprint the server published (engineFingerprintStanding below).
    const clientEngineFingerprint = engineFingerprintText(input.engineFingerprint)
    const trace = input.trace
    if (!validTrace(trace)) {
      return json({ ok: false, error: 'invalid-trace' }, 422)
    }
    const score = scoreFromBody(input)
    const row = replayRow(input, score)
    const isExtraSlot = row.challenge_key.endsWith(':x')
    // A Daily plays the engine version of its day, also when it is submitted after midnight on the
    // day the next version starts: a run of 29/11 finished at 0h01 of 30/11 is a v7 run, verified on
    // the v7 pools. The client stamps the same version when the run starts (GameConfig.engineVersion).
    const dailyDayIndex = Math.floor(Date.parse(`${row.challenge_date}T00:00:00Z`) / DAY_MS)
    const dailyVersion = dailyEngineVersion(dailyDayIndex)
    // A run of the other version this build plays is a technical skew only around the switch (a tab
    // of the build before, a save started on it): there it skips the replay, fail-open. Any other
    // declared version is replayed on the pools of the Daily's day, so that declaring a version is
    // a way out of the replay on those days only, and no declared version is refused by itself
    // (_shared/dailyEngineVersionPolicy.ts).
    const versionRuling = ruleDailyEngineVersion(clientEngineVersion, dailyDayIndex, dailyEngineVersion)

    const clientAgendaEtag = agendaEtagText(input.agendaEtag)
    const duelSide = input.duelSide === 'A' || input.duelSide === 'B' ? input.duelSide : null
    const isDailyDuel = isExtraSlot || row.challenge_date >= DAILY_DUEL_CUTOVER_DATE
    // From here on the answer is about this Daily and carries the version this Daily plays: a run
    // of 29/11 sent at 0h01 of 30/11 is answered as v7.
    answeredDailyVersion = dailyVersion
    if (
      (input.duelSide !== undefined && input.duelSide !== null && duelSide === null)
      || (isDailyDuel && (duelSide === null || trace.u !== duelSide))
      || (!isDailyDuel && (duelSide !== null || trace.u !== undefined))
    ) {
      return json({ ok: false, error: 'invalid-duel-side' }, 422)
    }
    const replayInput = { ...row, duelSide }
    const submissionId = text(input.submissionId)?.toLowerCase() ?? ''
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(submissionId)) {
      return json({ ok: false, error: 'invalid-submission-id' }, 422)
    }
    const requestFingerprint = await sha256Hex({
      engineVersion: clientEngineVersion,
      challengeDate: row.challenge_date,
      pool: row.pool,
      dailyNumber: row.daily_number,
      league: row.league,
      mode: row.mode,
      ...(isExtraSlot ? { challengeKey: row.challenge_key } : {}),
      // Conditional so outbox entries queued before this field existed keep hashing to the same
      // idempotency key — otherwise every in-flight offline submission is orphaned at cutover.
      // Placed above duelSide to keep that spread adjacent to ...score: tests/backend-security.ts
      // pins the pair as one string. Key order is irrelevant — sha256Hex sorts keys first.
      ...(clientEngineFingerprint ? { engineFingerprint: clientEngineFingerprint } : {}),
      // Same reasoning as the fingerprint: without the etag in the hash, the same score played
      // against two different agendas collapses to one idempotency key and the second submission is
      // swallowed as a duplicate.
      ...(clientAgendaEtag ? { agendaEtag: clientAgendaEtag } : {}),
      ...(duelSide ? { duelSide } : {}),
      ...score,
      trace,
    })
    const { data: beginData, error: beginError } = await admin.rpc('begin_daily_challenge_submission', {
      p_user: authData.user.id,
      p_challenge_key: row.challenge_key,
      p_client_submission_id: submissionId,
      p_engine_version: dailyVersion,
      p_engine_fingerprint: ENGINE_FINGERPRINT,
      p_client_build_id: CLIENT_BUILD_ID,
      p_request_fingerprint: requestFingerprint,
    })
    if (beginError) throw new Error(beginError.message)
    const beginning = record(beginData)
    const publishedAgenda = publishedAgendaFrom(beginning.agenda)
    // A malformed etag cannot opt a submission out of deterministic replay.
    const agendaSkew = publishedAgenda !== null
      && clientAgendaEtag !== null
      && clientAgendaEtag !== publishedAgenda.etag
    // An etag-less old client stays on the bundle descriptor.
    const agendaConfirmed = publishedAgenda !== null && clientAgendaEtag === publishedAgenda.etag
    const authoritativeChallenge = agendaConfirmed ? publishedAgenda.challenge : null
    if (!validateDailyChallengeIdentity(row, authoritativeChallenge)) {
      return json({ ok: false, error: 'invalid-challenge-competition' }, 422)
    }

    const completed = beginning.completed
    if (completed && typeof completed === 'object') {
      return json({
        ok: true,
        row: completed,
        verified: true,
        idempotent: true,
      })
    }
    if (beginning.claimed !== true) return json({ ok: false, error: 'replay-rate-limit' }, 429)

    // Anticheat is fail-open: only a complete deterministic replay that contradicts the claimed
    // score rejects a submission. Every technical outcome — missing/stale replay pool, a run of the
    // other engine version around the switch, an agenda or an engine bundle the server published in
    // the last days, replay exception, indeterminate replay — accepts the claimed score with
    // verified = null so the observer-mode leaderboard-verify cron can settle it later.
    //
    // What a submission declares about its own build (agenda etag, engine version, engine
    // fingerprint) is client input: it skips the replay only while it is a value the server itself
    // published. Any other value is replayed on what the server publishes now, and is refused only
    // by that replay (_shared/dailyPublishedValues.ts, _shared/dailyEngineVersionPolicy.ts).
    let verified: boolean | null = null
    let verifyNote: string | null = null
    let authoritativeScore = score
    // The agenda the replay runs on. An etag the server never published for this day does not take
    // the run off the published agenda.
    let replayChallenge = authoritativeChallenge
    // The declared values the server did not take, for the log of what the replay answers.
    const unaccepted: Row = {}
    if (versionRuling.action === 'replay' && versionRuling.unaccepted) unaccepted.engineVersion = versionRuling.unaccepted
    const agendaStanding = publishedAgenda !== null && clientAgendaEtag !== null && agendaSkew
      ? await agendaEtagStanding(admin as unknown as PublishedValuesRpc, row.challenge_date, isExtraSlot ? 'extra' : 'main', clientAgendaEtag)
      : null
    const fingerprintSkew = clientEngineFingerprint !== null && clientEngineFingerprint !== ENGINE_FINGERPRINT
      && !dailyCompatibleFingerprint(clientEngineFingerprint)
    const fingerprintStanding = clientEngineFingerprint !== null && fingerprintSkew
      ? engineFingerprintStanding(clientEngineFingerprint)
      : null
    if (agendaStanding === 'not-published' && publishedAgenda !== null) {
      replayChallenge = publishedAgenda.challenge
      unaccepted.agendaEtag = agendaStanding
    }
    if (fingerprintStanding === 'not-published') unaccepted.engineFingerprint = fingerprintStanding
    if (agendaStanding === 'unavailable' || fingerprintStanding === 'unavailable') {
      // The history of what the server published did not answer: nothing can be said about the
      // declared value, so the submission is accepted as before the history existed.
      console.warn('[daily-challenge-submit] published-values-unavailable', JSON.stringify({
        challengeKey: row.challenge_key,
        agendaEtag: agendaStanding,
        engineFingerprint: fingerprintStanding,
      }))
    }
    if (agendaStanding === 'published' || agendaStanding === 'unavailable') {
      // The client played a descriptor the server published for this day and replaced since. Its
      // trace cannot replay against the current agenda, and rejecting it would punish a stale build
      // for being stale. Accept the score unverified; the double-submit that the 422 guards against
      // is impossible here because the challenge_key is derived from the published pool either way.
      verifyNote = AGENDA_SKEW_NOTE
    } else if (versionRuling.action === 'accept-unverified') {
      // Drafted on the pools of the other version, around the switch: the pools of this Daily's day
      // cannot replay it. Accepted with its note; leaderboard-verify leaves it as it is.
      verifyNote = versionRuling.verifyNote
    } else if (fingerprintStanding === 'published' || fingerprintStanding === 'unavailable') {
      // Same version number, different engine content, from a bundle this function ran until a
      // deploy of the last days: an OTA bundle is mid-rollout and this device legitimately runs
      // older JS, or a tab stayed open over the deploy. The replay would diverge for technical
      // reasons, so judge nothing.
      verifyNote = ENGINE_FINGERPRINT_NOTE
    } else {
      const replayGroup = replayPoolGroup(row.pool, row.league)
      const pools = await replayPool(admin, replayGroup, dailyVersion).catch(() => null)
      if (!pools) {
        verifyNote = 'indeterminate:replay-pool-unavailable'
      } else {
        const startPoolHash = await dailyStartPoolHash(admin, row.challenge_date, dailyVersion, replayGroup, pools.contentHash)
        const replayed = await verifyDailyChallengeReplay(
          replayInput,
          trace,
          { paidEntitled: membershipOf(beginning).active, authoritativeChallenge: replayChallenge },
          pools,
        ).catch((error: unknown) => ({
          status: 'indeterminate' as const,
          reason: `exception:${error instanceof Error ? error.message : String(error)}`,
        }))
        // A mismatch refuses only on the pool this Daily day started on. After a replay-pools
        // upload during the day it is indeterminate: accepted with verified = null.
        const verification = judgeOnRecordedPool(replayed, startPoolHash, pools.contentHash)
        if (verification.status === 'mismatch') {
          // Production must not be blind on rejections: log the exact divergent field and both
          // scores so a single organic submission pinpoints any client/server replay desync.
          console.warn('[daily-challenge-submit] replay-mismatch', JSON.stringify({
            challengeKey: row.challenge_key,
            pool: row.pool,
            replayGroup,
            dailyNumber: row.daily_number,
            league: row.league,
            mode: row.mode,
            duelSide,
            engineVersion: dailyVersion,
            clientEngineVersion,
            // The declared values the server did not take before replaying (never published, or
            // replaced longer ago than the window).
            unaccepted,
            reason: verification.reason,
            claimedScore: score,
            replayedScore: 'score' in verification ? verification.score ?? null : null,
            trace,
          }))
          return json({ ok: false, error: 'replay-mismatch', reason: verification.reason }, 422)
        }
        if (verification.status === 'match') {
          verified = true
          authoritativeScore = verification.score as typeof score
        } else {
          verifyNote = `indeterminate:${verification.reason}`.slice(0, 160)
          console.warn('[daily-challenge-submit] replay-indeterminate', JSON.stringify({
            challengeKey: row.challenge_key,
            pool: row.pool,
            engineVersion: dailyVersion,
            clientEngineVersion,
            unaccepted,
            reason: verification.reason,
          }))
        }
      }
    }

    const { data, error } = await admin.rpc('submit_daily_challenge_score', {
      p_user_id: authData.user.id,
      p_challenge_date: row.challenge_date,
      p_pool: row.pool,
      p_daily_number: row.daily_number,
      p_league: row.league,
      p_mode: row.mode,
      p_duel_side: duelSide,
      p_points: authoritativeScore.points,
      p_wins: authoritativeScore.wins,
      p_draws: authoritativeScore.draws,
      p_losses: authoritativeScore.losses,
      p_goal_difference: authoritativeScore.goalDifference,
      p_final_position: authoritativeScore.finalPosition,
      p_won_title: authoritativeScore.wonTitle,
      p_is_perfect: authoritativeScore.isPerfect,
      p_trace: trace,
      // The version the trace is kept under is the one it can be replayed on: the declared one when
      // the run was accepted as a run of that version, else the version of the Daily's day, which
      // the replay above ran on and leaderboard-verify replays on later.
      p_engine_version: versionRuling.action === 'accept-unverified' ? clientEngineVersion : dailyVersion,
      p_submission_id: submissionId,
      p_request_fingerprint: requestFingerprint,
      p_verified: verified,
      p_verify_note: verifyNote,
      ...(isExtraSlot ? { p_challenge_key: row.challenge_key } : {}),
    }).single()
    if (error) throw new Error(error.message)
    return json({
      ok: true,
      row: data,
      verified: verified === true,
      ...(verifyNote ? { verifyNote } : {}),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[daily-challenge-submit]', message)
    const status = message.includes('rate limit') || message.includes('quota')
      ? 429
      : message.startsWith('invalid-') || message.includes('submission id reused') ? 422 : 500
    return json({ ok: false, error: message }, status)
  }
}))
