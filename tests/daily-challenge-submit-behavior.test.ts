// Behaviour tests of what a Daily run declares about the build that played it: the engine version,
// the engine fingerprint and the agenda etag. Each skips the replay only while it is a value the
// server itself published around that day; anything else is replayed, and the replay is the only
// thing that refuses a run.
//
// The function imports Deno-only modules, so vitest cannot import it. Each test runs the real
// supabase/functions/daily-challenge-submit/index.ts under `deno run` through
// tests/deno/daily-challenge-submit-harness.ts, with a fake Supabase API, a fixed clock and the real
// replay pools of this build as the Storage objects. The runs are real too: a Daily drafted on the
// pools of a version, with the score its replay gives. No network: modules come from the Deno
// cache, pinned by deno.lock.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DENO_MODULE_FLAGS } from '../scripts/denoModules.mjs'

import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { loadPool } from '../src/data/squads'
import { dailyChallengeFor, dailyExtraChallengeFor, type DailyChallenge } from '../src/engine/daily'
import { verifyDailyChallengeReplay, type DailyReplayScore, type REPLAY_POOL_CONFIGS } from '../src/engine/dailyReplay'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { isCupMode } from '../src/engine/sim'
import { DAILY_RANKED_DAYS_BACK, type DailyChallengeTrace } from '../src/dailyLeaderboard'
import { dailyCompatibleFingerprint } from '../supabase/functions/_shared/dailyCompatibleFingerprints'
import { DAILY_ENGINE_SWITCH_WINDOW_DAYS } from '../supabase/functions/_shared/dailyEngineVersionPolicy'
import { DAILY_PUBLISHED_VALUE_WINDOW_DAYS } from '../supabase/functions/_shared/dailyPublishedValues'
import { AGENDA_SKEW_NOTE, ENGINE_FINGERPRINT_NOTE } from '../supabase/functions/_shared/leaderboardVerifyPlan'
import { replayPoolContentHash } from '../supabase/functions/_shared/replayPoolHash'
import { entrySlotScoreOf, playDaily, replayPoolObjectFor, replayPoolsFor, replayedScoreOf, signedIntoOtherSlots, type DailyRunRow } from './dailyRun'

const root = process.cwd()
const harness = join(root, 'tests/deno/daily-challenge-submit-harness.ts')
const RESULT_MARKER = '@@daily-challenge-submit-harness@@'
const LOCK_FLAGS = DENO_MODULE_FLAGS
const RUN_FLAGS = ['--allow-env', '--allow-read', '--allow-import', ...LOCK_FLAGS, '--no-check']
const denoAvailable = spawnSync('deno', ['--version'], { stdio: 'ignore' }).status === 0

type Row = Record<string, unknown>
type Step = { status: number; body: Row; warns: string[]; rpcCalls: { name: string; args: Row }[]; downloads: string[] }
type VerifyStep = Step & { reads: string[] }
type Scenario = { now: string; storage?: Record<string, string>; rpc?: Row; rpcFail?: string[]; requests: Row[] }

const userId = '11111111-1111-4111-8111-111111111111'
let scratch = ''
let scenarioCount = 0

function runDeno(script: string, file: string) {
  return spawnSync('deno', ['run', '--cached-only', ...RUN_FLAGS, script, file], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
    // Keep the function's own environment out of the run.
    env: Object.fromEntries(['PATH', 'HOME', 'DENO_DIR', 'XDG_CACHE_HOME']
      .filter((name) => process.env[name])
      .map((name) => [name, process.env[name] as string])),
  })
}

function runHarness<T extends Step>(script: string, marker: string, scenario: Row): T[] {
  const file = join(scratch, `scenario-${scenarioCount++}.json`)
  writeFileSync(file, JSON.stringify(scenario))
  let result = runDeno(script, file)
  // First run on a machine whose Deno cache lacks the function's modules: fetch them once, checked
  // against deno.lock (the same modules `npm run functions:check` downloads), then run offline again.
  if (result.status !== 0 && /cache|cached-only/i.test(result.stderr)) {
    const cache = spawnSync('deno', ['cache', '--allow-import', ...LOCK_FLAGS, script], { cwd: root, encoding: 'utf8', timeout: 120_000 })
    if (cache.status !== 0) throw new Error(`deno cache failed for ${script}:\n${cache.stderr}`)
    result = runDeno(script, file)
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith(marker))
  if (!line) throw new Error(`harness failed (exit ${result.status}):\n${result.stderr}\n${result.stdout}`)
  return JSON.parse(line.slice(marker.length)) as T[]
}

function run(scenario: Scenario): Step[] {
  return runHarness(harness, RESULT_MARKER, {
    user: { id: userId },
    rpc: {
      // The start of ENGINE_VERSION, as the database gives it.
      engine_version_starts_at: ENGINE_VERSION_STARTS_AT,
      begin_daily_challenge_submission: { claimed: true },
      submit_daily_challenge_score: { id: 'score-row' },
      // The history of the bundles the function ran, as the database answers the instance that
      // publishes its own: this bundle is the published one.
      publish_daily_engine_fingerprint: [{ fingerprint: ENGINE_FINGERPRINT, replaced_at: null }],
      ...scenario.rpc,
    },
    rpcFail: scenario.rpcFail,
    now: scenario.now,
    storage: scenario.storage,
    requests: scenario.requests,
  })
}

interface Run {
  date: string
  challenge: DailyChallenge
  /** The run as the replay reads it, without the score. */
  row: DailyRunRow
  identity: Row
  trace: DailyChallengeTrace
  score: DailyReplayScore
  /** The Storage object of the pools the run was drafted on, and its path in the bucket. */
  object: string
  file: string
  /**
   * What record_daily_replay_pool_hash answers when this object is the pool the Daily day started
   * on: without a recorded hash, a mismatch is indeterminate (_shared/replayPoolHash.ts).
   */
  recorded: { record_daily_replay_pool_hash: string }
}

// A Daily of `date` drafted on the pools of `engineVersion`, with the score its replay gives. With
// `moveSeed`, by a player who also moves his signings around ("drag to swap"). `slot`: the main
// Daily of the date, or its extra.
async function playedRun(date: string, engineVersion: number, moveSeed?: number, slot: 'main' | 'extra' = 'main'): Promise<Run> {
  const dayIndex = dailyDuelDayIndexForDate(date)
  const challenge = slot === 'extra' ? dailyExtraChallengeFor(dayIndex)! : dailyChallengeFor('br', dayIndex)
  const isCup = challenge.mode === 'season' ? false : isCupMode(challenge.mode)
  const { trace } = playDaily(challenge, await loadPool(challenge.league, isCup, engineVersion), engineVersion, moveSeed, slot)
  const row = {
    challenge_date: date,
    challenge_key: `${date}:${challenge.group}${slot === 'extra' ? ':x' : ''}`,
    pool: challenge.group,
    daily_number: challenge.number,
    league: challenge.league,
    mode: challenge.mode,
    duelSide: trace.u,
  }
  const score = await replayedScoreOf(row, trace, await replayPoolsFor(challenge, engineVersion))
  // daily-challenge-submit reads the 2026 Brasileirão from the multiplayer object (replayPoolGroup).
  const group = challenge.group === 'br' && challenge.league === 'brasileirao2026' ? 'multi-brasileirao2026' : challenge.group
  const object = `v${engineVersion}/${group}.json`
  const file = join(scratch, object.replace('/', '-'))
  const poolObject = JSON.parse(JSON.stringify(await replayPoolObjectFor(group as keyof typeof REPLAY_POOL_CONFIGS, engineVersion))) as { pools: unknown }
  writeFileSync(file, JSON.stringify(poolObject))
  return {
    date,
    challenge,
    row,
    identity: {
      challengeDate: date,
      challengeKey: row.challenge_key,
      pool: row.pool,
      dailyNumber: row.daily_number,
      league: row.league,
      mode: row.mode,
      duelSide: trace.u,
    },
    trace,
    score,
    object,
    file,
    recorded: { record_daily_replay_pool_hash: await replayPoolContentHash(poolObject.pools) },
  }
}

let submissions = 0
function body(played: Run, engineVersion: number, score: DailyReplayScore = played.score): Row {
  submissions += 1
  return {
    submissionId: `00000000-0000-4000-8000-${String(submissions).padStart(12, '0')}`,
    expectedUserId: userId,
    ...played.identity,
    ...score,
    trace: played.trace,
    engineVersion,
    engineFingerprint: ENGINE_FINGERPRINT,
  }
}

// A score the trace does not give: one more win than the replay, the points that go with it.
function forged(score: DailyReplayScore): DailyReplayScore {
  return { ...score, wins: score.wins + 1, points: score.points + 3 }
}

// The RPCs of a request, without the two an instance makes once when it starts.
const INSTANCE_RPCS = ['engine_version_starts_at', 'publish_daily_engine_fingerprint']
const rpcNames = (step: Step) => step.rpcCalls.map((call) => call.name).filter((name) => !INSTANCE_RPCS.includes(name))
const rpcArgs = (step: Step, name: string) => step.rpcCalls.filter((call) => call.name === name).map((call) => call.args)
// The line the function logs with a refusal or an indeterminate replay.
const logged = (step: Step, marker: string): Row | null => {
  const line = step.warns.find((warn) => warn.includes(`[daily-challenge-submit] ${marker}`))
  return line ? JSON.parse(line.slice(line.indexOf('{'))) as Row : null
}
const committed = (step: Step) => step.rpcCalls.find((call) => call.name === 'submit_daily_challenge_score')?.args
const dayAfter = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
const noonOf = (date: string) => `${date}T15:00:00.000Z`

const FIRST_V8_DAY = '2026-11-30'
const LAST_V7_DAY = '2026-11-29'
const LAST_WINDOW_DAY = dayAfter(FIRST_V8_DAY, DAILY_ENGINE_SWITCH_WINDOW_DAYS - 1)
const FIRST_DAY_AFTER_THE_WINDOW = dayAfter(FIRST_V8_DAY, DAILY_ENGINE_SWITCH_WINDOW_DAYS)

// The `functions` job of CI sets REQUIRE_DENO: there, a missing Deno fails instead of skipping.
it.runIf(process.env.REQUIRE_DENO === '1')('has Deno where the job says it must', () => {
  expect(denoAvailable).toBe(true)
})

describe.skipIf(!denoAvailable)('daily-challenge-submit: the engine version a run declares (Deno)', () => {
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), '38-0-daily-submit-'))
  })
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  it('replays a run of the version of its day: the honest score is verified, a forged one is refused', async () => {
    const played = await playedRun(FIRST_V8_DAY, ENGINE_VERSION)
    const [honest, cheat] = run({
      now: noonOf(FIRST_V8_DAY),
      storage: { [played.object]: played.file },
      rpc: played.recorded,
      requests: [body(played, ENGINE_VERSION), body(played, ENGINE_VERSION, forged(played.score))],
    })
    expect(honest.status, JSON.stringify(honest.body)).toBe(200)
    expect(honest.body).toMatchObject({ ok: true, verified: true })
    expect(honest.body).not.toHaveProperty('verifyNote')
    expect(honest.downloads).toEqual([played.object])
    expect(committed(honest)).toMatchObject({ p_verified: true, p_verify_note: null, p_engine_version: ENGINE_VERSION, p_points: played.score.points })

    expect(cheat.status).toBe(422)
    expect(cheat.body).toMatchObject({ ok: false, error: 'replay-mismatch' })
    // (No second download: the instance keeps the pool object.)
    expect(committed(cheat)).toBeUndefined()
  }, 120_000)

  it('replays a v7 run of the last v7 day on the v7 pools, also when it arrives after midnight', async () => {
    // Started at 23h59 of the 29th on the build before (a save without a stamp is a v7 run), sent
    // at 0h01 of the 30th: the Daily of the 29th is a v7 Daily, so nothing is skipped.
    const played = await playedRun(LAST_V7_DAY, PREVIOUS_ENGINE_VERSION)
    const [honest, cheat] = run({
      now: '2026-11-30T03:01:00.000Z',
      storage: { [played.object]: played.file },
      rpc: played.recorded,
      requests: [body(played, PREVIOUS_ENGINE_VERSION), body(played, PREVIOUS_ENGINE_VERSION, forged(played.score))],
    })
    expect(played.object.startsWith(`v${PREVIOUS_ENGINE_VERSION}/`)).toBe(true)
    expect(honest.body, JSON.stringify(honest.body)).toMatchObject({ ok: true, verified: true })
    expect(honest.downloads).toEqual([played.object])
    expect(committed(honest)).toMatchObject({ p_verified: true, p_engine_version: PREVIOUS_ENGINE_VERSION })
    expect(cheat.body).toMatchObject({ ok: false, error: 'replay-mismatch' })
  }, 120_000)

  it('accepts a v7 run of a v8 Daily without replay, with its note, only in the week of the switch', async () => {
    // A tab of the build before, still open after the switch: it drafts the Daily of the 30th on
    // the v7 pools. The v8 pools cannot replay that draft, so the run is not replayed.
    const first = await playedRun(FIRST_V8_DAY, PREVIOUS_ENGINE_VERSION)
    const [accepted] = run({ now: noonOf(FIRST_V8_DAY), requests: [body(first, PREVIOUS_ENGINE_VERSION)] })
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200)
    expect(accepted.body).toMatchObject({ ok: true, verified: false, verifyNote: `indeterminate:engine-version-${PREVIOUS_ENGINE_VERSION}` })
    expect(accepted.downloads).toEqual([])
    expect(committed(accepted)).toMatchObject({
      p_verified: null,
      p_verify_note: `indeterminate:engine-version-${PREVIOUS_ENGINE_VERSION}`,
      p_engine_version: PREVIOUS_ENGINE_VERSION,
      p_points: first.score.points,
    })

    const last = await playedRun(LAST_WINDOW_DAY, PREVIOUS_ENGINE_VERSION)
    const [lastDay] = run({ now: noonOf(LAST_WINDOW_DAY), requests: [body(last, PREVIOUS_ENGINE_VERSION)] })
    expect(lastDay.body, JSON.stringify(lastDay.body)).toMatchObject({ ok: true, verifyNote: `indeterminate:engine-version-${PREVIOUS_ENGINE_VERSION}` })
  }, 120_000)

  it('replays a v7 run of a v8 Daily after that week on the v8 pools, and refuses it only by that replay', async () => {
    // Drafted on the v7 pools, on a day whose Daily is v8, outside the week of the switch: no honest
    // client is left there. The run is not refused for the version it declares: it is replayed on
    // the pools of the Daily's day, and the answer is the one of that replay.
    const played = await playedRun(FIRST_DAY_AFTER_THE_WINDOW, PREVIOUS_ENGINE_VERSION)
    const onItsDay = await playedRun(FIRST_DAY_AFTER_THE_WINDOW, ENGINE_VERSION)
    const local = await verifyDailyChallengeReplay(
      { ...played.row, ...played.score },
      played.trace,
      { paidEntitled: false },
      await replayPoolsFor(played.challenge, ENGINE_VERSION),
    )
    const [step] = run({
      now: noonOf(FIRST_DAY_AFTER_THE_WINDOW),
      storage: { [onItsDay.object]: onItsDay.file },
      rpc: onItsDay.recorded,
      requests: [body(played, PREVIOUS_ENGINE_VERSION)],
    })
    // Claimed and replayed on the v8 object, like a run that declares the version of the day.
    expect(rpcNames(step)).toContain('begin_daily_challenge_submission')
    expect(step.downloads).toEqual([onItsDay.object])
    expect(step.body.error).not.toBe('unsupported-engine-version')
    // The v8 pools of that day do not give the draft of the v7 pools: the replay proves it.
    expect(local.status).toBe('mismatch')
    expect(step.status, JSON.stringify(step.body)).toBe(422)
    expect(step.body).toMatchObject({ ok: false, error: 'replay-mismatch', reason: (local as { reason: string }).reason })
    expect(committed(step)).toBeUndefined()
    // The refusal says in the log which declared value the server did not take before replaying.
    expect(logged(step, 'replay-mismatch')).toMatchObject({
      engineVersion: ENGINE_VERSION,
      clientEngineVersion: PREVIOUS_ENGINE_VERSION,
      unaccepted: { engineVersion: 'outside-the-switch-window' },
    })
  }, 120_000)

  it('verifies a run of the day that carries a wrong version stamp, whatever the version', async () => {
    // A run drafted on the pools of its day whose stamp says another version (a save that lost its
    // stamp reads as the previous version, a client with a wrong schedule): before, it was refused
    // outside the week of the switch. Now it is replayed on the day's pools, which is where it was
    // played, and verified. The trace is kept under the version it was replayed on.
    const played = await playedRun(FIRST_DAY_AFTER_THE_WINDOW, ENGINE_VERSION)
    const versions = [PREVIOUS_ENGINE_VERSION, PREVIOUS_ENGINE_VERSION - 1, 1, ENGINE_VERSION + 1, 9999]
    const steps = run({
      now: noonOf(FIRST_DAY_AFTER_THE_WINDOW),
      storage: { [played.object]: played.file },
      rpc: played.recorded,
      requests: versions.map((version) => body(played, version)),
    })
    for (const [index, step] of steps.entries()) {
      expect(step.status, `${versions[index]} ${JSON.stringify(step.body)}`).toBe(200)
      expect(step.body, String(versions[index])).toMatchObject({ ok: true, verified: true })
      expect(step.body, String(versions[index])).not.toHaveProperty('verifyNote')
      expect(committed(step), String(versions[index])).toMatchObject({
        p_verified: true, p_verify_note: null, p_engine_version: ENGINE_VERSION, p_points: played.score.points,
      })
    }
  }, 120_000)

  it('does not let a forged score in by declaring another version after the week of the switch', async () => {
    // The door this rule closes: before it, the same payload with any version but the server's was
    // committed with verified = null and ranked like a verified score.
    const played = await playedRun(FIRST_DAY_AFTER_THE_WINDOW, ENGINE_VERSION)
    const cheat = forged(played.score)
    const versions = [PREVIOUS_ENGINE_VERSION, PREVIOUS_ENGINE_VERSION - 1, ENGINE_VERSION + 1, ENGINE_VERSION]
    const steps = run({
      now: noonOf(FIRST_DAY_AFTER_THE_WINDOW),
      storage: { [played.object]: played.file },
      rpc: played.recorded,
      requests: versions.map((version) => body(played, version, cheat)),
    })
    expect(steps.map((step) => [step.status, step.body.error])).toEqual(versions.map(() => [422, 'replay-mismatch']))
    for (const step of steps) expect(committed(step)).toBeUndefined()
    expect(steps.map((step) => (logged(step, 'replay-mismatch')?.unaccepted as Row).engineVersion)).toEqual([
      'outside-the-switch-window', 'not-played-by-this-build', 'not-played-by-this-build', undefined,
    ])
  }, 120_000)

  it('still answers unsupported-engine-version to a value that is not a version', async () => {
    const played = await playedRun(FIRST_V8_DAY, ENGINE_VERSION)
    const values = [null, '8', 7.5, 0, -1]
    const steps = run({
      now: noonOf(FIRST_V8_DAY),
      requests: values.map((value) => ({ ...body(played, ENGINE_VERSION), engineVersion: value })),
    })
    for (const [index, step] of steps.entries()) {
      expect([step.status, step.body.error], String(values[index])).toEqual([422, 'unsupported-engine-version'])
      expect(rpcNames(step), String(values[index])).toEqual([])
      expect(logged(step, 'unsupported-engine-version'), String(values[index])).toMatchObject({ reason: 'not-a-version' })
    }
  }, 120_000)
})

// The Daily of a v8 day outside the week of the switch, so that nothing here depends on the version
// rule: the run is drafted on the pools of its day and declares the version of its day.
const DAY = '2026-12-10'
const NOON = noonOf(DAY)
const MINUTE_MS = 60_000
const WINDOW_MS = DAILY_PUBLISHED_VALUE_WINDOW_DAYS * 86_400_000
const before = (ms: number) => new Date(Date.parse(NOON) - ms).toISOString()
// Values no server ever published, and values a server did.
const INVENTED = 'd'.repeat(64)
const BUNDLE_BEFORE = 'b'.repeat(64)
// The build of main at db15858, whose runs this bundle replays.
const COMPATIBLE = '6d244caeb8d2d35d807c21b825b45a20d2fc84f1a4e53536145ecce43dfc8abd'
// The build of main at 256ba2f, whose runs this bundle replays too.
const COMPATIBLE_256BA2F = '841decc0a2138936265dff25c6c500d4adabe643c06c5b874de7cb8e251ac7a9'
// The build of main at 9841dea, which plays the Daily as this bundle does.
const COMPATIBLE_9841DEA = '913e1feca8b227e73be730c21ab57ce2af47505e619e1c9e0333ba9846c0aaf9'
// The build of main at 1950d16, which plays the Daily as this bundle does too.
const COMPATIBLE_1950D16 = '095bcaa1626b49973558e94375ba593c78c9fb1c528ccc57c49e64fb8928615b'
const ETAG_NOW = 'e'.repeat(64)
const ETAG_BEFORE = 'f'.repeat(64)

describe.skipIf(!denoAvailable)('daily-challenge-submit: the engine fingerprint a run declares (Deno)', () => {
  let played: Run
  let cheat: DailyReplayScore
  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), '38-0-daily-submit-'))
    played = await playedRun(DAY, ENGINE_VERSION)
    cheat = forged(played.score)
  }, 120_000)
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  // `history`: the other bundles the function ran, with the moment a deploy replaced each.
  const submit = (requests: Row[], history: Row[] = [], extra: Partial<Scenario> = {}) => run({
    now: NOON,
    storage: { [played.object]: played.file },
    ...extra,
    rpc: {
      ...played.recorded,
      publish_daily_engine_fingerprint: [{ fingerprint: ENGINE_FINGERPRINT, replaced_at: null }, ...history],
      ...extra.rpc,
    },
    requests,
  })
  const withFingerprint = (fingerprint: string, score: DailyReplayScore = played.score): Row => ({ ...body(played, ENGINE_VERSION, score), engineFingerprint: fingerprint })

  it('replays a run of this bundle: the forged score is refused (as before)', () => {
    const [honest, forgedScore] = submit([withFingerprint(ENGINE_FINGERPRINT), withFingerprint(ENGINE_FINGERPRINT, cheat)])
    expect(honest.body, JSON.stringify(honest.body)).toMatchObject({ ok: true, verified: true })
    expect([forgedScore.status, forgedScore.body.error]).toEqual([422, 'replay-mismatch'])
    expect(logged(forgedScore, 'replay-mismatch')).toMatchObject({ unaccepted: {} })
  }, 120_000)

  it('replays a run that declares a fingerprint no server published: the forged score is refused, the honest one verified', () => {
    // The door: any 64 hex digits other than the bundle's skipped the replay, and the forged score
    // was committed with verified = null. Now the run is replayed on the current bundle.
    const [forgedScore, honest] = submit([withFingerprint(INVENTED, cheat), withFingerprint(INVENTED)])
    expect(forgedScore.status, JSON.stringify(forgedScore.body)).toBe(422)
    expect(forgedScore.body).toMatchObject({ ok: false, error: 'replay-mismatch', reason: 'score:points' })
    expect(committed(forgedScore)).toBeUndefined()
    expect(forgedScore.downloads).toEqual([played.object])
    expect(logged(forgedScore, 'replay-mismatch')).toMatchObject({
      claimedScore: { points: cheat.points },
      replayedScore: { points: played.score.points },
      unaccepted: { engineFingerprint: 'not-published' },
    })
    // The same run with the score its replay gives: verified, like a run of this bundle.
    expect(honest.body, JSON.stringify(honest.body)).toMatchObject({ ok: true, verified: true })
    expect(honest.body).not.toHaveProperty('verifyNote')
    expect(committed(honest)).toMatchObject({ p_verified: true, p_verify_note: null, p_points: played.score.points })
  }, 120_000)

  it('accepts a run of the bundle before without replay while the deploy that replaced it is less than 7 days old', () => {
    // The honest case the fail-open exists for: an app on the OTA bundle before, a tab that stayed
    // open over the deploy. Its draft may not replay on the current bundle, so nothing is judged,
    // for the forged score either: that is the door a copied real fingerprint keeps for a week.
    expect(DAILY_PUBLISHED_VALUE_WINDOW_DAYS).toBe(7)
    for (const replacedAt of [before(MINUTE_MS), before(2 * 86_400_000), before(WINDOW_MS - MINUTE_MS)]) {
      const [honest, forgedScore] = submit(
        [withFingerprint(BUNDLE_BEFORE), withFingerprint(BUNDLE_BEFORE, cheat)],
        [{ fingerprint: BUNDLE_BEFORE, replaced_at: replacedAt }],
      )
      for (const [step, points] of [[honest, played.score.points], [forgedScore, cheat.points]] as const) {
        expect(step.status, `${replacedAt} ${JSON.stringify(step.body)}`).toBe(200)
        expect(step.body, replacedAt).toMatchObject({ ok: true, verified: false, verifyNote: ENGINE_FINGERPRINT_NOTE })
        expect(step.downloads, replacedAt).toEqual([])
        expect(committed(step), replacedAt).toMatchObject({ p_verified: null, p_verify_note: ENGINE_FINGERPRINT_NOTE, p_points: points })
      }
    }
  }, 120_000)

  it('replays a run of a bundle replaced 7 days ago or more', () => {
    for (const replacedAt of [before(WINDOW_MS), before(WINDOW_MS + MINUTE_MS), before(20 * 86_400_000)]) {
      const [honest, forgedScore] = submit(
        [withFingerprint(BUNDLE_BEFORE), withFingerprint(BUNDLE_BEFORE, cheat)],
        [{ fingerprint: BUNDLE_BEFORE, replaced_at: replacedAt }],
      )
      expect(honest.body, `${replacedAt} ${JSON.stringify(honest.body)}`).toMatchObject({ ok: true, verified: true })
      expect([forgedScore.status, forgedScore.body.error], replacedAt).toEqual([422, 'replay-mismatch'])
      expect(logged(forgedScore, 'replay-mismatch'), replacedAt).toMatchObject({ unaccepted: { engineFingerprint: 'not-published' } })
    }
  }, 120_000)

  it('publishes the fingerprint of its own bundle once per instance, on the first request', () => {
    const steps = submit([{ action: 'client_probe' }, withFingerprint(INVENTED, cheat), withFingerprint(ENGINE_FINGERPRINT)])
    expect(steps.map((step) => rpcArgs(step, 'publish_daily_engine_fingerprint'))).toEqual([
      [{ p_fingerprint: ENGINE_FINGERPRINT }], [], [],
    ])
    expect(steps[0].body).toMatchObject({ ok: true, engineFingerprint: ENGINE_FINGERPRINT })
  }, 120_000)

  it('accepts a run of another fingerprint as before when the history cannot be read, and says so in the log', () => {
    // The database does not answer, or the migration is not there yet: nothing can be said about
    // the declared fingerprint. That is the server's failure, never something a client causes.
    const cases: Partial<Scenario>[] = [{ rpcFail: ['publish_daily_engine_fingerprint'] }, { rpc: { publish_daily_engine_fingerprint: null } }]
    for (const extra of cases) {
      const [forgedScore, ownBundle] = submit([withFingerprint(INVENTED, cheat), withFingerprint(ENGINE_FINGERPRINT, cheat)], [], extra)
      expect(forgedScore.status, JSON.stringify(forgedScore.body)).toBe(200)
      expect(committed(forgedScore)).toMatchObject({ p_verified: null, p_verify_note: ENGINE_FINGERPRINT_NOTE })
      expect(forgedScore.warns.some((warn) => warn.includes('[daily-published-values] engine fingerprint history unavailable'))).toBe(true)
      expect(logged(forgedScore, 'published-values-unavailable')).toMatchObject({ engineFingerprint: 'unavailable' })
      // A run of this bundle needs no history: it is replayed.
      expect([ownBundle.status, ownBundle.body.error]).toEqual([422, 'replay-mismatch'])
    }
  }, 120_000)

  it('reads a malformed fingerprint as not sent: the run is replayed', () => {
    const [short, upper] = submit([withFingerprint('abc', cheat), withFingerprint(INVENTED.toUpperCase(), cheat)])
    expect([short.status, short.body.error]).toEqual([422, 'replay-mismatch'])
    expect([upper.status, upper.body.error]).toEqual([422, 'replay-mismatch'])
    expect(logged(short, 'replay-mismatch')).toMatchObject({ unaccepted: {} })
  }, 120_000)

  it('replays a run of a compatible build, whatever the history says of its fingerprint', () => {
    expect(COMPATIBLE).not.toBe(ENGINE_FINGERPRINT)
    expect([COMPATIBLE, COMPATIBLE_256BA2F, COMPATIBLE_9841DEA, COMPATIBLE_1950D16, INVENTED, ENGINE_FINGERPRINT, undefined].map(dailyCompatibleFingerprint)).toEqual([true, true, true, true, false, false, false])
    // Replaced a minute ago (another fingerprint would skip the replay), never on record, no history.
    const cases: [Row[], Partial<Scenario>][] = [
      [[{ fingerprint: COMPATIBLE, replaced_at: before(MINUTE_MS) }], {}],
      [[], {}],
      [[], { rpcFail: ['publish_daily_engine_fingerprint'] }],
    ]
    for (const [history, extra] of cases) {
      const [honest, forgedScore] = submit([withFingerprint(COMPATIBLE), withFingerprint(COMPATIBLE, cheat)], history, extra)
      expect(honest.body, JSON.stringify(honest.body)).toMatchObject({ ok: true, verified: true })
      expect(honest.body).not.toHaveProperty('verifyNote')
      expect([forgedScore.status, forgedScore.body.error]).toEqual([422, 'replay-mismatch'])
      expect(logged(forgedScore, 'replay-mismatch')).toMatchObject({ unaccepted: {} })
    }
  }, 120_000)

  // Every way a run of an older build still arrives: declared by either published build, resumed on
  // this build from an older save, queued without a fingerprint. Then the same run played on this build.
  function expectBothCampaignsVerified(run: Run, older: DailyReplayScore) {
    const undeclared = body(run, ENGINE_VERSION, older)
    delete undeclared.engineFingerprint
    const requests = [
      { ...body(run, ENGINE_VERSION, older), engineFingerprint: COMPATIBLE },
      { ...body(run, ENGINE_VERSION, older), engineFingerprint: COMPATIBLE_256BA2F },
      body(run, ENGINE_VERSION, older),
      undeclared,
      body(run, ENGINE_VERSION),
    ]
    for (const now of [NOON, noonOf(dayAfter(DAY, DAILY_RANKED_DAYS_BACK))]) {
      const steps = submit(requests, [], { now, storage: { [run.object]: run.file }, rpc: run.recorded })
      for (const [index, step] of steps.entries()) {
        expect(step.body, `${now} ${index} ${JSON.stringify(step.body)}`).toMatchObject({ ok: true, verified: true })
        expect(committed(step)).toMatchObject({ p_verified: true, p_points: index === 4 ? run.score.points : older.points })
      }
    }
    const impossible = { ...older, points: 999 }
    for (const step of submit([
      { ...body(run, ENGINE_VERSION, impossible), engineFingerprint: COMPATIBLE }, body(run, ENGINE_VERSION, impossible),
    ], [], { storage: { [run.object]: run.file }, rpc: run.recorded })) {
      expect(step.status, JSON.stringify(step.body)).toBe(422)
      expect(committed(step)).toBeUndefined()
    }
  }

  const poolOf = ({ challenge }: Run) => loadPool(challenge.league, challenge.mode === 'season' ? false : isCupMode(challenge.mode), ENGINE_VERSION)

  it('verifies a run with moves played on the entry-slot seed, on the day and from the offline queue', async () => {
    // A run whose two campaigns differ, so that only the entry-slot replay can verify the older one.
    let older: { run: Run; score: DailyReplayScore } | undefined
    for (let moveSeed = 1; moveSeed <= 20 && !older; moveSeed++) {
      const run = await playedRun(DAY, ENGINE_VERSION, moveSeed)
      const score = await entrySlotScoreOf(run.challenge, playDaily(run.challenge, await poolOf(run), ENGINE_VERSION, moveSeed), ENGINE_VERSION)
      if (JSON.stringify(score) !== JSON.stringify(run.score)) older = { run, score }
    }
    if (!older) throw new Error('no seed in 1..20 gives a run whose two campaigns differ')
    expectBothCampaignsVerified(older.run, older.score)
  }, 120_000)

  it('verifies a run without moves played on the entry-slot seed, on the day and from the offline queue', async () => {
    const first = await playedRun(DAY, ENGINE_VERSION)
    const signed = signedIntoOtherSlots(playDaily(first.challenge, await poolOf(first), ENGINE_VERSION))
    expect(signed.trace.d.every((op) => op[0] !== 's')).toBe(true)
    // The same team, so the campaign of this build is the one of the first run.
    const run: Run = { ...first, trace: signed.trace }
    const score = await entrySlotScoreOf(run.challenge, signed, ENGINE_VERSION)
    expect(score).not.toEqual(run.score)
    expectBothCampaignsVerified(run, score)
  }, 120_000)

  it('answers a compatible build with its own fingerprint, and any other request with the one of this bundle', () => {
    const probe = (extra: Row): Row => ({ action: 'client_probe', ...extra })
    const withoutFingerprint = withFingerprint(ENGINE_FINGERPRINT)
    delete withoutFingerprint.engineFingerprint
    const answered = (requests: Row[]) => submit(requests).map((step) => [step.status, step.body.engineFingerprint])
    // The probe, an accepted run, a refused one, and a request refused before the run is read.
    expect(answered([
      probe({ engineFingerprint: COMPATIBLE }),
      withFingerprint(COMPATIBLE),
      withFingerprint(COMPATIBLE, cheat),
      { ...withFingerprint(COMPATIBLE), expectedUserId: 'someone-else' },
    ])).toEqual([[200, COMPATIBLE], [200, COMPATIBLE], [422, COMPATIBLE], [409, COMPATIBLE]])
    // After the requests above the instance keeps nothing of them.
    expect(answered([
      probe({ engineFingerprint: COMPATIBLE }),
      probe({ engineFingerprint: INVENTED }), probe({}), probe({ engineFingerprint: [COMPATIBLE] }),
      withFingerprint(INVENTED), withoutFingerprint,
    ])).toEqual([[200, COMPATIBLE], ...Array.from({ length: 5 }, () => [200, ENGINE_FINGERPRINT])])
  }, 120_000)

  it('keeps the ranked Daily open for a client of a compatible build, after its submission too', async () => {
    const [probe, accepted, refused, other] = submit([
      { action: 'client_probe', engineFingerprint: COMPATIBLE },
      withFingerprint(COMPATIBLE),
      withFingerprint(COMPATIBLE, cheat),
      { action: 'client_probe', engineFingerprint: INVENTED },
    ])
    // The client's own modules, built as that build was.
    vi.resetModules()
    vi.doMock('../src/engine/engineFingerprint.generated', () => ({ ENGINE_FINGERPRINT: COMPATIBLE }))
    const invoke = vi.fn(async () => ({ data: probe.body, error: null }))
    vi.doMock('../src/lib/supabase', () => ({ getSupabase: async () => ({ functions: { invoke } }) }))
    try {
      const { checkDailyClientCurrent } = await import('../src/dailyClientGate')
      const { noteServerEngine } = await import('../src/engineSkew')
      const note = (step: Step) => noteServerEngine(step.body.engineVersion, step.body.engineFingerprint, step.body.clientBuildId, undefined, step.body.engineSchedule)
      expect(await checkDailyClientCurrent()).toEqual({ status: 'current' })
      for (const step of [accepted, refused]) {
        note(step)
        expect(await checkDailyClientCurrent()).toEqual({ status: 'current' })
      }
      invoke.mockResolvedValue({ data: other.body, error: null })
      expect(await checkDailyClientCurrent()).toMatchObject({ status: 'stale', mismatches: ['engine-fingerprint'] })
    } finally {
      vi.doUnmock('../src/engine/engineFingerprint.generated')
      vi.doUnmock('../src/lib/supabase')
      vi.resetModules()
    }
  }, 120_000)
})

describe.skipIf(!denoAvailable)('daily-challenge-submit: the agenda etag a run declares (Deno)', () => {
  let played: Run
  let cheat: DailyReplayScore
  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), '38-0-daily-submit-'))
    played = await playedRun(DAY, ENGINE_VERSION)
    cheat = forged(played.score)
  }, 120_000)
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  // The row of daily_agenda for the day, as begin_daily_challenge_submission answers it: the
  // descriptor the run was played on, unless `change` says the server publishes another one.
  const agendaRow = (change: Row = {}): Row => ({
    challenge_date: DAY,
    slot: 'main',
    day_index: played.challenge.dayIndex,
    daily_number: played.challenge.number,
    pool: played.challenge.group,
    league: played.challenge.league,
    mode: played.challenge.mode,
    formation_id: played.challenge.formationId,
    style: played.challenge.style,
    seed: played.challenge.seed,
    stars: played.challenge.stars,
    encyclopedia: played.challenge.encyclopedia,
    etag: ETAG_NOW,
    ...change,
  })
  // `history`: what daily_agenda_etag_history answers for the etag the request declares.
  const submit = (requests: Row[], history: Row | null, agenda: Row = agendaRow(), extra: Partial<Scenario> = {}) => run({
    now: NOON,
    storage: { [played.object]: played.file },
    ...extra,
    rpc: {
      ...played.recorded,
      begin_daily_challenge_submission: { claimed: true, agenda },
      daily_agenda_etag_history: history,
    },
    requests,
  })
  const withEtag = (etag: string | undefined, score: DailyReplayScore = played.score): Row => ({
    ...body(played, ENGINE_VERSION, score),
    ...(etag ? { agendaEtag: etag } : {}),
  })
  const NEVER = { published: false }

  it('replays a run of the published agenda, and one that sends no etag, without reading the history (as before)', () => {
    const steps = submit([withEtag(ETAG_NOW), withEtag(ETAG_NOW, cheat), withEtag(undefined), withEtag(undefined, cheat)], NEVER)
    expect(steps.map((step) => step.body.error ?? step.body.verified)).toEqual([true, 'replay-mismatch', true, 'replay-mismatch'])
    for (const step of steps) expect(rpcNames(step)).not.toContain('daily_agenda_etag_history')
  }, 120_000)

  it('replays a run that declares an etag the server never published for the day: the forged score is refused, the honest one verified', () => {
    // The door: any 64 hex digits other than the etag of the day skipped the replay.
    const [forgedScore, honest] = submit([withEtag(INVENTED, cheat), withEtag(INVENTED)], NEVER)
    expect(forgedScore.status, JSON.stringify(forgedScore.body)).toBe(422)
    expect(forgedScore.body).toMatchObject({ ok: false, error: 'replay-mismatch', reason: 'score:points' })
    expect(committed(forgedScore)).toBeUndefined()
    expect(logged(forgedScore, 'replay-mismatch')).toMatchObject({ unaccepted: { agendaEtag: 'not-published' } })
    // The history is asked about that day, slot and etag.
    expect(rpcArgs(forgedScore, 'daily_agenda_etag_history')).toEqual([{ p_challenge_date: DAY, p_slot: 'main', p_etag: INVENTED }])
    // The run was played on the agenda the server publishes: replayed on it, it is verified.
    expect(honest.body, JSON.stringify(honest.body)).toMatchObject({ ok: true, verified: true })
    expect(committed(honest)).toMatchObject({ p_verified: true, p_verify_note: null })
  }, 120_000)

  it('replays that run on the published agenda, not on the one the client played', () => {
    // The server publishes another draw for the day than the one of this run (another seed). With an
    // etag it never published, the run is replayed on the published agenda: its own honest score is
    // not what that agenda gives, and the replay says so.
    const [step] = submit([withEtag(INVENTED)], NEVER, agendaRow({ seed: played.challenge.seed + 1 }))
    expect([step.status, step.body.error], JSON.stringify(step.body)).toEqual([422, 'replay-mismatch'])
    expect(logged(step, 'replay-mismatch')).toMatchObject({ unaccepted: { agendaEtag: 'not-published' } })
  }, 120_000)

  it('accepts a run of an agenda the server published for the day and replaced less than 7 days ago, without replay', () => {
    // The honest case: the client was served the agenda of the day before a republish. Its run
    // cannot replay on the agenda published now (another seed here), so nothing is judged.
    for (const replacedAt of [before(MINUTE_MS), before(2 * 86_400_000), before(WINDOW_MS - MINUTE_MS)]) {
      const [honest, forgedScore] = submit(
        [withEtag(ETAG_BEFORE), withEtag(ETAG_BEFORE, cheat)],
        { published: true, replaced_at: replacedAt },
        agendaRow({ seed: played.challenge.seed + 1 }),
      )
      for (const [step, points] of [[honest, played.score.points], [forgedScore, cheat.points]] as const) {
        expect(step.status, `${replacedAt} ${JSON.stringify(step.body)}`).toBe(200)
        expect(step.body, replacedAt).toMatchObject({ ok: true, verified: false, verifyNote: AGENDA_SKEW_NOTE })
        expect(step.downloads, replacedAt).toEqual([])
        expect(committed(step), replacedAt).toMatchObject({ p_verified: null, p_verify_note: AGENDA_SKEW_NOTE, p_points: points })
      }
    }
  }, 120_000)

  it('replays a run of an agenda replaced 7 days ago or more', () => {
    for (const replacedAt of [before(WINDOW_MS), before(WINDOW_MS + MINUTE_MS), before(20 * 86_400_000)]) {
      const [honest, forgedScore] = submit([withEtag(ETAG_BEFORE), withEtag(ETAG_BEFORE, cheat)], { published: true, replaced_at: replacedAt })
      expect(honest.body, `${replacedAt} ${JSON.stringify(honest.body)}`).toMatchObject({ ok: true, verified: true })
      expect([forgedScore.status, forgedScore.body.error], replacedAt).toEqual([422, 'replay-mismatch'])
      expect(logged(forgedScore, 'replay-mismatch'), replacedAt).toMatchObject({ unaccepted: { agendaEtag: 'not-published' } })
    }
  }, 120_000)

  it('accepts a run of another etag as before when the history cannot be read, and says so in the log', () => {
    const cases: [Row | null, Partial<Scenario>][] = [[null, {}], [NEVER, { rpcFail: ['daily_agenda_etag_history'] }], [{ published: 'yes' }, {}]]
    for (const [history, extra] of cases) {
      const [forgedScore] = submit([withEtag(INVENTED, cheat)], history, agendaRow(), extra)
      expect(forgedScore.status, JSON.stringify(forgedScore.body)).toBe(200)
      expect(committed(forgedScore)).toMatchObject({ p_verified: null, p_verify_note: AGENDA_SKEW_NOTE })
      expect(forgedScore.warns.some((warn) => warn.includes('[daily-published-values] agenda etag history unavailable'))).toBe(true)
      expect(logged(forgedScore, 'published-values-unavailable')).toMatchObject({ agendaEtag: 'unavailable' })
    }
  }, 120_000)

  it('reads a malformed etag as not sent: the run is replayed', () => {
    const [step] = submit([withEtag('abc', cheat)], NEVER)
    expect([step.status, step.body.error]).toEqual([422, 'replay-mismatch'])
    expect(rpcNames(step)).not.toContain('daily_agenda_etag_history')
  }, 120_000)

  it('needs both a declared etag and a declared fingerprint off the record to keep a forged score replayed', () => {
    // Either value, when the server did publish it in the last days, still takes the run off the
    // replay: an invented etag does not undo a real fingerprint, and the other way round.
    const withBoth = (etag: string, fingerprint: string): Row => ({ ...withEtag(etag, cheat), engineFingerprint: fingerprint })
    const fingerprints = { publish_daily_engine_fingerprint: [
      { fingerprint: ENGINE_FINGERPRINT, replaced_at: null },
      { fingerprint: BUNDLE_BEFORE, replaced_at: before(86_400_000) },
    ] }
    const run2 = (request: Row, history: Row) => run({
      now: NOON,
      storage: { [played.object]: played.file },
      rpc: { ...played.recorded, ...fingerprints, begin_daily_challenge_submission: { claimed: true, agenda: agendaRow() }, daily_agenda_etag_history: history },
      requests: [request],
    })[0]
    const bothInvented = run2(withBoth(INVENTED, INVENTED), NEVER)
    expect([bothInvented.status, bothInvented.body.error]).toEqual([422, 'replay-mismatch'])
    expect(logged(bothInvented, 'replay-mismatch')).toMatchObject({ unaccepted: { agendaEtag: 'not-published', engineFingerprint: 'not-published' } })
    const realFingerprint = run2(withBoth(INVENTED, BUNDLE_BEFORE), NEVER)
    expect(committed(realFingerprint)).toMatchObject({ p_verified: null, p_verify_note: ENGINE_FINGERPRINT_NOTE })
    const realEtag = run2(withBoth(ETAG_BEFORE, INVENTED), { published: true, replaced_at: before(86_400_000) })
    expect(committed(realEtag)).toMatchObject({ p_verified: null, p_verify_note: AGENDA_SKEW_NOTE })
  }, 120_000)
})

// "Drag to swap": a Daily trace carries the moves of a signed player as ['s', fromSlot, toSlot].
// The function takes the shape, the replay judges the move.
describe.skipIf(!denoAvailable)('daily-challenge-submit: moves of a signed player in the trace (Deno)', () => {
  const DAY = FIRST_V8_DAY

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), '38-0-daily-submit-'))
  })
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  it('verifies a run whose draft moved players, next to a run of a build without the op', async () => {
    const moved = await playedRun(DAY, ENGINE_VERSION, 1)
    const plain = await playedRun(DAY, ENGINE_VERSION)
    expect(moved.trace.d.filter((op) => op[0] === 's').length).toBeGreaterThan(0)
    expect(plain.trace.d.every((op) => op[0] === 'p')).toBe(true)
    const [withMoves, forgedScore, withoutMoves] = run({
      now: noonOf(DAY),
      storage: { [moved.object]: moved.file },
      rpc: moved.recorded,
      requests: [body(moved, ENGINE_VERSION), body(moved, ENGINE_VERSION, forged(moved.score)), body(plain, ENGINE_VERSION)],
    })
    expect(withMoves.status, JSON.stringify(withMoves.body)).toBe(200)
    expect(withMoves.body).toMatchObject({ ok: true, verified: true })
    expect(committed(withMoves)).toMatchObject({ p_verified: true, p_verify_note: null, p_points: moved.score.points })
    // The trace is replayed, moves and all: a score it does not give is still refused.
    expect([forgedScore.status, forgedScore.body.error]).toEqual([422, 'replay-mismatch'])
    expect(withoutMoves.body, JSON.stringify(withoutMoves.body)).toMatchObject({ ok: true, verified: true })
  }, 120_000)

  it('refuses a move the draft screen never offers by the replay, and a malformed one by its shape', async () => {
    const moved = await playedRun(DAY, ENGINE_VERSION, 1)
    const withTrace = (d: unknown[]): Row => ({ ...body(moved, ENGINE_VERSION), trace: { ...moved.trace, d } })
    // The opening signing of the Duel, then the rest of the draft.
    const first = moved.trace.d[0] as ['p', number, number]
    const opening = moved.trace.d.slice(1)
    const requests = [
      // Right after the opening signing of the Duel, its player sent to a slot he was not signed for
      // and cannot hold, or to the slot he is in.
      withTrace([first, ['s', first[2], first[2]], ...opening]),
      // Nobody is signed yet.
      withTrace([['s', 0, 1], ...moved.trace.d]),
      // Not two of the eleven slots.
      withTrace([first, ['s', first[2], 11], ...opening]),
      withTrace([first, ['s', first[2]], ...opening]),
      withTrace([first, ['s', -1, 0], ...opening]),
      withTrace([first, ['s', 0, 1, 2], ...opening]),
    ]
    const [sameSlot, nobody, ...malformed] = run({
      now: noonOf(DAY),
      storage: { [moved.object]: moved.file },
      rpc: moved.recorded,
      requests,
    })
    for (const step of [sameSlot, nobody]) {
      expect(step.status, JSON.stringify(step.body)).toBe(422)
      expect(step.body).toMatchObject({ ok: false, error: 'replay-mismatch', reason: 'draft:illegal-swap' })
      expect(logged(step, 'replay-mismatch')).toMatchObject({ reason: 'draft:illegal-swap' })
      expect(committed(step)).toBeUndefined()
    }
    for (const step of malformed) {
      expect([step.status, step.body.error], JSON.stringify(step.body)).toEqual([422, 'invalid-trace'])
      // Refused before the run is claimed.
      expect(rpcNames(step)).not.toContain('begin_daily_challenge_submission')
    }
  }, 120_000)
})

// Which days are taken: today and the DAILY_RANKED_DAYS_BACK days before it, the number the client
// drops a refused run by, for both slots, each on its own clock (the main Daily turns at 03:00 UTC,
// the extra at 15:00 UTC).
describe.skipIf(!denoAvailable)('daily-challenge-submit: the days a ranked run is taken (Deno)', () => {
  const DAY = '2026-12-02'
  let main: Run
  let extra: Run
  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), '38-0-daily-submit-'))
    main = await playedRun(DAY, ENGINE_VERSION)
    extra = await playedRun(DAY, ENGINE_VERSION, undefined, 'extra')
  }, 120_000)
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  const sendAt = (played: Run, now: string, requests: Row[] = [body(played, ENGINE_VERSION)]) => run({
    now,
    storage: { [played.object]: played.file },
    rpc: played.recorded,
    requests,
  })
  const at = (days: number, time: string) => `${dayAfter(DAY, days)}T${time}Z`

  it('takes an extra that ends after the extra of the next day opened, and still replays it', () => {
    const [honest, cheat] = sendAt(extra, at(1, '15:01:00.000'), [
      body(extra, ENGINE_VERSION),
      body(extra, ENGINE_VERSION, forged(extra.score)),
    ])
    expect(honest.status, JSON.stringify(honest.body)).toBe(200)
    expect(honest.body).toMatchObject({ ok: true, verified: true })
    expect(committed(honest)).toMatchObject({
      p_challenge_date: DAY,
      p_challenge_key: extra.row.challenge_key,
      p_points: extra.score.points,
      p_verified: true,
    })
    expect(logged(honest, 'invalid-challenge')).toBeNull()
    expect([cheat.status, cheat.body.error]).toEqual([422, 'replay-mismatch'])
    expect(committed(cheat)).toBeUndefined()
  }, 120_000)

  it.each([
    ['main', '03:00:00.000', '02:59:59.999'],
    ['extra', '15:00:00.000', '14:59:59.999'],
  ] as const)('takes the %s slot from its opening to the end of the last day of the window, and no other time', (slot, opens, lastMoment) => {
    const closes = DAILY_RANKED_DAYS_BACK + 1
    const played = slot === 'extra' ? extra : main
    for (const now of [at(0, opens), at(closes, lastMoment)]) {
      const [step] = sendAt(played, now)
      expect(step.status, `${now} ${JSON.stringify(step.body)}`).toBe(200)
    }
    for (const [now, currentDay] of [[at(0, lastMoment), dayAfter(DAY, -1)], [at(closes, opens), dayAfter(DAY, closes)]]) {
      const [step] = sendAt(played, now)
      expect([step.status, step.body.error], now).toEqual([422, 'invalid-challenge'])
      // Refused before the run is claimed.
      expect(rpcNames(step)).not.toContain('begin_daily_challenge_submission')
      // The whole line: nothing in it says who the player is.
      expect(logged(step, 'invalid-challenge')).toEqual({ challengeKey: played.row.challenge_key, slot, currentDay })
    }
  }, 120_000)

  it('does not log a key that has no shape of a key', () => {
    const keys = [
      `${DAY}:${userId}`,
      // A valid key of each slot with text after it.
      `${main.row.challenge_key}:${userId}`,
      `${extra.row.challenge_key}:${userId}`,
    ]
    const steps = sendAt(extra, noonOf(DAY), keys.map((challengeKey) => ({ ...body(extra, ENGINE_VERSION), challengeKey })))
    expect(steps).toHaveLength(keys.length)
    steps.forEach((step, i) => {
      expect([step.status, step.body.error], keys[i]).toEqual([422, 'invalid-challenge'])
      expect(logged(step, 'invalid-challenge'), keys[i]).toEqual({ challengeKey: null, slot: 'main', currentDay: DAY })
      expect(step.warns.join('\n'), keys[i]).not.toContain(userId)
    })
  }, 120_000)
})

// leaderboard-verify settles the runs that daily-challenge-submit took without a verdict, so it has
// to look at every day that one takes. Both real functions run here at the same instant: a window
// that moves on one side only fails these tests.
describe.skipIf(!denoAvailable)('leaderboard-verify: the days a ranked run is taken (Deno)', () => {
  const DAY = '2026-12-10'
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), '38-0-daily-window-'))
  })
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  const verifyAt = (now: string, scenario: { candidates?: Row[]; tables?: Row; storage?: Record<string, string> } = {}) =>
    runHarness<VerifyStep>(join(root, 'tests/deno/leaderboard-verify-harness.ts'), '@@leaderboard-verify-harness@@', {
      now,
      rpc: {
        engine_version_starts_at: ENGINE_VERSION_STARTS_AT,
        daily_verify_candidates: scenario.candidates ?? [],
        daily_apply_verdicts: scenario.candidates?.length ?? 0,
      },
      tables: scenario.tables,
      storage: scenario.storage,
    })[0]

  // The days around DAY the real daily-challenge-submit takes at `now`, newest first. No pool
  // object: a run it takes is committed with verified = null, one of those the cron is for.
  const takenAt = (now: string) => {
    const days = [2, 1, 0, -1, -2, -3, -4, -5].map((offset) => dayAfter(DAY, offset))
    const sent = (['main', 'extra'] as const).flatMap((slot) => days.map((day) => ({ slot, day })))
    const steps = run({
      now,
      requests: sent.map(({ slot, day }) => {
        const dayIndex = dailyDuelDayIndexForDate(day)
        const challenge = slot === 'extra' ? dailyExtraChallengeFor(dayIndex)! : dailyChallengeFor('br', dayIndex)
        submissions += 1
        return {
          submissionId: `00000000-0000-4000-8000-${String(submissions).padStart(12, '0')}`,
          expectedUserId: userId,
          challengeDate: day,
          challengeKey: `${day}:${challenge.group}${slot === 'extra' ? ':x' : ''}`,
          pool: challenge.group,
          dailyNumber: challenge.number,
          league: challenge.league,
          mode: challenge.mode,
          duelSide: 'A',
          points: 18,
          wins: 6,
          draws: 0,
          losses: 0,
          goalDifference: 12,
          trace: { v: 1, f: '4-3-3', s: 'balanced', u: 'A', d: [] },
          engineVersion: ENGINE_VERSION,
          engineFingerprint: ENGINE_FINGERPRINT,
        }
      }),
    })
    const taken = { main: [] as string[], extra: [] as string[] }
    steps.forEach((step, i) => {
      const { slot, day } = sent[i]
      if (step.body.error === 'invalid-challenge') return
      expect([step.status, step.body.verifyNote], `${slot} ${day} ${JSON.stringify(step.body)}`).toEqual([200, 'indeterminate:replay-pool-unavailable'])
      taken[slot].push(day)
    })
    return taken
  }

  // The main Daily turns at 03:00 UTC, the extra at 15:00 UTC: in between, the extra is a day behind.
  it.each([
    ['at the turn of the main Daily', `${DAY}T03:00:00.000Z`, -1],
    ['before the turn of the extra', `${DAY}T14:59:59.999Z`, -1],
    ['at the turn of the extra', `${DAY}T15:00:00.000Z`, 0],
    ['before the next turn of the main Daily', `${dayAfter(DAY, 1)}T02:59:59.999Z`, 0],
  ] as const)('covers every day both slots are taken for %s', (_when, now, extraDay) => {
    const taken = takenAt(now)
    expect(taken).toEqual({
      main: [0, -1, -2].map((offset) => dayAfter(DAY, offset)),
      extra: [0, -1, -2].map((offset) => dayAfter(DAY, extraDay + offset)),
    })

    const step = verifyAt(now)
    expect(step.status, JSON.stringify(step.body)).toBe(200)
    const dates = step.body.dates as string[]
    expect(dates).toEqual(expect.arrayContaining([...taken.main, ...taken.extra]))
    // The fourth day stays until 03:00 UTC, so a run taken just before 15:00 UTC is still seen.
    expect(dates).toEqual([0, -1, -2, -3].map((offset) => dayAfter(DAY, offset)))
    // The older days have a batch of their own, read after the verdicts of the current ones are
    // written. In a batch, daily_verify_candidates follows the order of the days: newest first.
    expect(rpcArgs(step, 'daily_verify_candidates')).toEqual([dates.slice(0, 2), dates.slice(2)]
      .map((days) => ({ p_dates: days, p_limit: 240, p_engine_version: ENGINE_VERSION })))
    expect(rpcNames(step)).toEqual(['daily_verify_candidates', 'daily_apply_verdicts', 'daily_verify_candidates', 'daily_apply_verdicts'])
  }, 120_000)

  it('asks for each day on the engine version it was played', () => {
    const step = verifyAt(noonOf(FIRST_V8_DAY))
    expect(rpcArgs(step, 'daily_verify_candidates').map((args) => [args.p_engine_version, args.p_dates])).toEqual([
      [ENGINE_VERSION, [FIRST_V8_DAY]],
      [PREVIOUS_ENGINE_VERSION, [LAST_V7_DAY]],
      [PREVIOUS_ENGINE_VERSION, [dayAfter(LAST_V7_DAY, -1), dayAfter(LAST_V7_DAY, -2)]],
    ])
  }, 120_000)

  it('settles an extra of the oldest day only on proof', async () => {
    const played = await playedRun(DAY, ENGINE_VERSION, undefined, 'extra')
    const now = `${dayAfter(DAY, 3)}T14:30:00.000Z`
    const candidate = (score: DailyReplayScore) => {
      const { duelSide, ...row } = played.row
      return {
        row: {
          ...row,
          duel_side: duelSide,
          user_id: userId,
          points: score.points,
          wins: score.wins,
          draws: score.draws,
          losses: score.losses,
          goal_difference: score.goalDifference,
          final_position: score.finalPosition,
          won_title: score.wonTitle,
          is_perfect: score.isPerfect,
          created_at: now,
          verify_note: 'indeterminate:replay-pool-unavailable',
        },
        trace: { challenge_key: played.row.challenge_key, user_id: userId, engine_version: ENGINE_VERSION, trace: played.trace },
        profile: { id: userId },
        agenda: null,
      }
    }
    const hashes = {
      daily_replay_pool_hashes: [{
        challenge_date: DAY,
        engine_version: ENGINE_VERSION,
        pool_group: played.object.slice(played.object.indexOf('/') + 1, -'.json'.length),
        pool_hash: played.recorded.record_daily_replay_pool_hash,
      }],
    }
    const storage = { [played.object]: played.file }
    const verdict = (score: DailyReplayScore, scenario: { tables?: Row; storage?: Record<string, string> }) => {
      const step = verifyAt(now, { candidates: [candidate(score)], ...scenario })
      const [{ verified, verify_note: note }] = rpcArgs(step, 'daily_apply_verdicts').flatMap((args) => (args.p_verdicts ?? []) as Row[])
      return { verified, note, step }
    }

    expect(verdict(played.score, { tables: hashes, storage })).toMatchObject({ verified: true, note: null })
    const cheat = verdict(forged(played.score), { tables: hashes, storage })
    expect(cheat).toMatchObject({ verified: false, note: expect.stringMatching(/^score:/) })
    expect(cheat.step.reads.find((read) => read.startsWith('daily_replay_pool_hashes?'))).toContain(DAY)
    // Without the whole proof the run stays taken, with the reason in its note.
    expect(verdict(forged(played.score), { storage })).toMatchObject({ verified: null, note: expect.stringMatching(/^indeterminate:replay-pool-unrecorded:/) })
    expect(verdict(forged(played.score), { tables: hashes })).toMatchObject({ verified: null, note: 'indeterminate:replay-pool-unavailable' })
  }, 120_000)
})
