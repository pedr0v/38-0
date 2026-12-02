// The top-level `engineVersion` of an answer of the edge functions (responseEngineVersion in
// supabase/functions/_shared/engineSchedule.ts).
//
// An answer about something that already exists carries the version that thing plays: a room its
// multiplayer_rooms.engine_version (tests/multiplayer-room-behavior.test.ts runs the router), a
// Daily the version of its day. An answer about nothing that exists (a lobby list, the probe a
// client makes before a Daily) carries the version live now. A client of the build before reads a
// higher version as "update": it ends what it began and updates before it starts something new.
//
// daily-challenge-submit imports Deno-only modules, so vitest cannot import it. Its tests run the
// real supabase/functions/daily-challenge-submit/index.ts under `deno run` through
// tests/deno/daily-challenge-submit-harness.ts, with a fake Supabase API and a fixed clock. No
// network: modules come from the Deno cache, pinned by deno.lock.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DENO_MODULE_FLAGS } from '../scripts/denoModules.mjs'

import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { dailyChallengeFor } from '../src/engine/daily'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT, ENGINE_VERSION_STARTS_AT_MS, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import {
  liveEngineVersion,
  refreshEngineSchedule,
  resetEngineScheduleForTests,
  responseEngineVersion,
} from '../supabase/functions/_shared/engineSchedule'

const root = process.cwd()
const harness = join(root, 'tests/deno/daily-challenge-submit-harness.ts')
const RESULT_MARKER = '@@daily-challenge-submit-harness@@'
const LOCK_FLAGS = DENO_MODULE_FLAGS
const RUN_FLAGS = ['--allow-env', '--allow-read', '--allow-import', ...LOCK_FLAGS, '--no-check']
const denoAvailable = spawnSync('deno', ['--version'], { stdio: 'ignore' }).status === 0

type Row = Record<string, unknown>
type Step = { status: number; body: Row; rpcCalls: { name: string; args: Row }[] }

const userId = '11111111-1111-4111-8111-111111111111'
let scratch = ''
let scenarios = 0

function runDeno(file: string) {
  return spawnSync('deno', ['run', '--cached-only', ...RUN_FLAGS, harness, file], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    // Keep the function's own environment out of the run.
    env: Object.fromEntries(['PATH', 'HOME', 'DENO_DIR', 'XDG_CACHE_HOME']
      .filter((name) => process.env[name])
      .map((name) => [name, process.env[name] as string])),
  })
}

// `begin`: what begin_daily_challenge_submission answers to every request of the run.
function run(now: string, begin: Row, requests: Row[]): Step[] {
  const file = join(scratch, `scenario-${scenarios++}.json`)
  writeFileSync(file, JSON.stringify({
    now,
    user: { id: userId },
    // The start of ENGINE_VERSION, as the database gives it.
    rpc: { engine_version_starts_at: ENGINE_VERSION_STARTS_AT, begin_daily_challenge_submission: begin },
    requests,
  }))
  let result = runDeno(file)
  // First run on a machine whose Deno cache lacks the function's modules: fetch them once, checked
  // against deno.lock (the same modules `npm run functions:check` downloads), then run offline again.
  if (result.status !== 0 && /cache|cached-only/i.test(result.stderr)) {
    const cache = spawnSync('deno', ['cache', '--allow-import', ...LOCK_FLAGS, harness], { cwd: root, encoding: 'utf8', timeout: 120_000 })
    if (cache.status !== 0) throw new Error(`deno cache failed for the daily-challenge-submit harness:\n${cache.stderr}`)
    result = runDeno(file)
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith(RESULT_MARKER))
  if (!line) throw new Error(`harness failed (exit ${result.status}):\n${result.stderr}\n${result.stdout}`)
  return JSON.parse(line.slice(RESULT_MARKER.length)) as Step[]
}

let submissions = 0
// A submission of the Daily of `date` (the Brazilian group), as a build that plays `engineVersion`
// sends it. The trace is empty: these tests stop before the replay.
function submission(date: string, engineVersion: number, extra: Row = {}): Row {
  const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate(date))
  submissions += 1
  return {
    submissionId: `00000000-0000-4000-8000-${String(submissions).padStart(12, '0')}`,
    expectedUserId: userId,
    challengeDate: date,
    challengeKey: `${date}:${challenge.group}`,
    pool: challenge.group,
    dailyNumber: challenge.number,
    league: challenge.league,
    mode: challenge.mode,
    duelSide: 'A',
    points: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    goalDifference: 0,
    trace: { v: 1, f: '4-3-3', s: 'balanced', u: 'A', d: [] },
    engineVersion,
    ...extra,
  }
}

const LAST_V7_DAY = '2026-11-29'
const FIRST_V8_DAY = '2026-11-30'
// 23h59 of the 29th and 0h01 of the 30th in Brasília, either side of the start of ENGINE_VERSION.
const BEFORE_MIDNIGHT = '2026-11-30T02:59:00.000Z'
const AFTER_MIDNIGHT = '2026-11-30T03:01:00.000Z'
const probe = { action: 'client_probe' }
// The account of the request is not the one the client played as: refused before any Daily is read.
const otherAccount = (date: string) => submission(date, PREVIOUS_ENGINE_VERSION, { expectedUserId: '22222222-2222-4222-8222-222222222222' })
const answers = (steps: Step[]) => steps.map((step) => [step.status, step.body.ok === true ? 'ok' : step.body.error, step.body.engineVersion])

describe('responseEngineVersion', () => {
  const before = ENGINE_VERSION_STARTS_AT_MS - 60_000
  const after = ENGINE_VERSION_STARTS_AT_MS + 60_000

  it('is the version of the thing the answer is about, on either side of the start', () => {
    for (const now of [before, after]) {
      expect(responseEngineVersion(PREVIOUS_ENGINE_VERSION, now)).toBe(PREVIOUS_ENGINE_VERSION)
      expect(responseEngineVersion(ENGINE_VERSION, now)).toBe(ENGINE_VERSION)
    }
  })

  it('is the version live now when the answer is about nothing that this build plays', () => {
    for (const nothing of [undefined, null, PREVIOUS_ENGINE_VERSION - 1, ENGINE_VERSION + 1, String(PREVIOUS_ENGINE_VERSION), Number.NaN]) {
      expect(responseEngineVersion(nothing, before), String(nothing)).toBe(PREVIOUS_ENGINE_VERSION)
      expect(responseEngineVersion(nothing, after), String(nothing)).toBe(ENGINE_VERSION)
    }
  })

  it('follows the start the database gives', async () => {
    const earlier = ENGINE_VERSION_STARTS_AT_MS - 3_600_000
    try {
      resetEngineScheduleForTests()
      await refreshEngineSchedule({ rpc: async () => ({ data: new Date(earlier).toISOString(), error: null }) }, 0)
      expect(liveEngineVersion(before)).toBe(ENGINE_VERSION)
      expect(responseEngineVersion(undefined, before)).toBe(ENGINE_VERSION)
      expect(responseEngineVersion(undefined, earlier - 1)).toBe(PREVIOUS_ENGINE_VERSION)
      // A room made on the previous version keeps saying so after the start.
      expect(responseEngineVersion(PREVIOUS_ENGINE_VERSION, before)).toBe(PREVIOUS_ENGINE_VERSION)
    } finally {
      resetEngineScheduleForTests()
    }
  })
})

describe.skipIf(!denoAvailable)('daily-challenge-submit: the engine version an answer carries (Deno)', () => {
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), '38-0-daily-answer-'))
  })
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  it('answers about a Daily of the last v7 day as v7 after midnight, and about no Daily with the version live now', () => {
    expect(ENGINE_VERSION_STARTS_AT).toBe('2026-11-30T03:00:00Z')
    // The run is already stored: the answer is the stored row, with no replay.
    const stored = run(AFTER_MIDNIGHT, { completed: { id: 'score-row' } }, [
      probe,
      otherAccount(LAST_V7_DAY),
      submission(LAST_V7_DAY, PREVIOUS_ENGINE_VERSION),
      submission(FIRST_V8_DAY, ENGINE_VERSION),
    ])
    expect(answers(stored)).toEqual([
      [200, 'ok', ENGINE_VERSION],
      [409, 'auth-session-changed', ENGINE_VERSION],
      [200, 'ok', PREVIOUS_ENGINE_VERSION],
      [200, 'ok', ENGINE_VERSION],
    ])
    expect(stored[2].body).toMatchObject({ row: { id: 'score-row' }, verified: true, idempotent: true })
    // The server judges both on the version of their day.
    const judgedOn = (step: Step) => step.rpcCalls.find((call) => call.name === 'begin_daily_challenge_submission')?.args.p_engine_version
    expect([judgedOn(stored[2]), judgedOn(stored[3])]).toEqual([PREVIOUS_ENGINE_VERSION, ENGINE_VERSION])
    // The moment of the start goes with every answer, whatever its version.
    for (const step of stored) expect(step.body.engineSchedule).toEqual({ version: ENGINE_VERSION, startsAt: new Date(ENGINE_VERSION_STARTS_AT).toISOString() })

    // An answer that refuses is about that Daily too: a wrong side, the rate limit.
    const refused = run(AFTER_MIDNIGHT, { claimed: false }, [
      submission(LAST_V7_DAY, PREVIOUS_ENGINE_VERSION, { duelSide: 'B' }),
      submission(LAST_V7_DAY, PREVIOUS_ENGINE_VERSION),
      submission(FIRST_V8_DAY, ENGINE_VERSION),
    ])
    expect(answers(refused)).toEqual([
      [422, 'invalid-duel-side', PREVIOUS_ENGINE_VERSION],
      [429, 'replay-rate-limit', PREVIOUS_ENGINE_VERSION],
      [429, 'replay-rate-limit', ENGINE_VERSION],
    ])
  })

  it('says the previous version everywhere before midnight', () => {
    const steps = run(BEFORE_MIDNIGHT, { completed: { id: 'score-row' } }, [
      probe,
      otherAccount(LAST_V7_DAY),
      submission(LAST_V7_DAY, PREVIOUS_ENGINE_VERSION),
    ])
    expect(answers(steps)).toEqual([
      [200, 'ok', PREVIOUS_ENGINE_VERSION],
      [409, 'auth-session-changed', PREVIOUS_ENGINE_VERSION],
      [200, 'ok', PREVIOUS_ENGINE_VERSION],
    ])
  })
})
