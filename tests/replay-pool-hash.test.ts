// The replay pool a run was played on (supabase/functions/_shared/replayPoolHash.ts).
//
// The replay pools in Storage are keyed only by engine version and `npm run replay-pools:upload`
// overwrites them. The server notes the hash of the pool at the start of a multiplayer room
// (tests/multiplayer-room-behavior.test.ts, "the replay pool of a room") and of a Daily day
// (daily_replay_pool_hashes, migration 0220), and a replay on another pool cannot refuse: the
// mismatch is indeterminate, accepted with verified = null. The hash always comes from the file the
// server downloaded, never from the request.
//
// daily-challenge-submit and leaderboard-verify import Deno-only modules, so vitest cannot import
// them. Their tests run the real functions under `deno run` through
// tests/deno/daily-challenge-submit-harness.ts and tests/deno/leaderboard-verify-harness.ts, with a
// fake Supabase API and a fixed clock. No network: modules come from the Deno cache, pinned by
// deno.lock.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DENO_MODULE_FLAGS } from '../scripts/denoModules.mjs'

import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { dailyChallengeFor } from '../src/engine/daily'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT } from '../src/engine/engineVersion'
import {
  judgeOnRecordedPool,
  replayPoolContentHash,
  withReplayPoolContentHash,
} from '../supabase/functions/_shared/replayPoolHash'

const root = process.cwd()
const LOCK_FLAGS = DENO_MODULE_FLAGS
const RUN_FLAGS = ['--allow-env', '--allow-read', '--allow-import', ...LOCK_FLAGS, '--no-check']
const denoAvailable = spawnSync('deno', ['--version'], { stdio: 'ignore' }).status === 0

type Row = Record<string, unknown>
type Step = { status: number; body: Row; warns: string[]; rpcCalls: { name: string; args: Row }[]; downloads: string[]; reads?: string[] }

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

describe('replayPoolContentHash', () => {
  const pools = { 'brasileirao:base': [{ id: 'a', players: [{ name: 'X', overall: 80 }] }] }

  it('is the sha256 of the pools, whatever the header of the file says', async () => {
    expect(await replayPoolContentHash(pools)).toBe(sha256(pools))
    const first = await withReplayPoolContentHash({ engineVersion: 8, pool: 'br', generatedAt: '2026-11-20T10:00:00Z', pools })
    const again = await withReplayPoolContentHash({ engineVersion: 8, pool: 'br', generatedAt: '2026-11-21T10:00:00Z', pools })
    expect(first.contentHash).toBe(again.contentHash)
    expect(first).toMatchObject({ engineVersion: 8, pool: 'br', pools })
  })

  it('changes with any squad of the pools', async () => {
    const edited = { 'brasileirao:base': [{ id: 'a', players: [{ name: 'X', overall: 81 }] }] }
    expect(await replayPoolContentHash(edited)).not.toBe(await replayPoolContentHash(pools))
  })
})

describe('judgeOnRecordedPool', () => {
  const used = 'a'.repeat(64)
  const other = 'b'.repeat(64)
  const mismatch = { status: 'mismatch' as const, reason: 'score:points' }

  it('keeps a mismatch only on the recorded pool', () => {
    expect(judgeOnRecordedPool(mismatch, used, used)).toBe(mismatch)
    expect(judgeOnRecordedPool(mismatch, other, used)).toEqual({ status: 'indeterminate', reason: 'replay-pool-changed:score:points' })
    for (const recorded of [null, undefined, '', 'not-a-hash', used.toUpperCase()]) {
      expect(judgeOnRecordedPool(mismatch, recorded, used), String(recorded)).toEqual({ status: 'indeterminate', reason: 'replay-pool-unrecorded:score:points' })
    }
  })

  it('never turns a match or an indeterminate result into something else', () => {
    const match = { status: 'match' as const, score: 3 }
    const indeterminate = { status: 'indeterminate' as const, reason: 'membership-unconfirmed' }
    for (const recorded of [used, other, null]) {
      expect(judgeOnRecordedPool(match, recorded, used)).toBe(match)
      expect(judgeOnRecordedPool(indeterminate, recorded, used)).toBe(indeterminate)
    }
  })
})

// The Brazilian Daily of a v8 day. The duel trace has no pick, so the replay proves a fake before
// it reads any squad (`duel-choice`): the pool file needs no squads and still has a hash.
const DAY = '2026-12-10'
const NOON = `${DAY}T15:00:00.000Z`
const userId = '11111111-1111-4111-8111-111111111111'
const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate(DAY))
const replayGroup = challenge.group === 'br' && challenge.league === 'brasileirao2026' ? 'multi-brasileirao2026' : challenge.group
const poolFile = { engineVersion: ENGINE_VERSION, pool: replayGroup, generatedAt: '2026-11-20T12:00:00.000Z', pools: {} }
const poolHash = sha256(poolFile.pools)
const otherHash = 'e'.repeat(64)
const trace = { v: 1, f: '4-3-3', s: 'balanced', u: 'A', d: [] }
let scratch = ''
let scenarios = 0

function runHarness(harness: string, marker: string, scenario: Row): Step[] {
  const file = join(scratch, `scenario-${scenarios++}.json`)
  writeFileSync(file, JSON.stringify(scenario))
  const runDeno = () => spawnSync('deno', ['run', '--cached-only', ...RUN_FLAGS, harness, file], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    env: Object.fromEntries(['PATH', 'HOME', 'DENO_DIR', 'XDG_CACHE_HOME']
      .filter((name) => process.env[name])
      .map((name) => [name, process.env[name] as string])),
  })
  let result = runDeno()
  if (result.status !== 0 && /cache|cached-only/i.test(result.stderr)) {
    const cache = spawnSync('deno', ['cache', '--allow-import', ...LOCK_FLAGS, harness], { cwd: root, encoding: 'utf8', timeout: 120_000 })
    if (cache.status !== 0) throw new Error(`deno cache failed for ${harness}:\n${cache.stderr}`)
    result = runDeno()
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith(marker))
  if (!line) throw new Error(`harness failed (exit ${result.status}):\n${result.stderr}\n${result.stdout}`)
  return JSON.parse(line.slice(marker.length)) as Step[]
}

describe.skipIf(!denoAvailable)('the replay pool of a Daily day (Deno)', () => {
  let poolPath = ''
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), '38-0-daily-pool-hash-'))
    poolPath = join(scratch, 'pool.json')
    writeFileSync(poolPath, JSON.stringify(poolFile))
  })
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  describe('daily-challenge-submit', () => {
    let submissions = 0
    const submission = (extra: Row = {}): Row => ({
      submissionId: `00000000-0000-4000-8000-${String(++submissions).padStart(12, '0')}`,
      expectedUserId: userId,
      challengeDate: DAY,
      challengeKey: `${DAY}:${challenge.group}`,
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
      trace,
      engineVersion: ENGINE_VERSION,
      ...extra,
    })
    // `recorded`: what record_daily_replay_pool_hash answers (the hash of the day's first pool).
    const submit = (recorded: unknown, requests: Row[]) => runHarness(
      join(root, 'tests/deno/daily-challenge-submit-harness.ts'),
      '@@daily-challenge-submit-harness@@',
      {
        now: NOON,
        user: { id: userId },
        rpc: {
          engine_version_starts_at: ENGINE_VERSION_STARTS_AT,
          begin_daily_challenge_submission: { claimed: true },
          record_daily_replay_pool_hash: recorded,
          submit_daily_challenge_score: { id: 'score-row' },
        },
        storage: { [`v${ENGINE_VERSION}/${replayGroup}.json`]: poolPath },
        requests,
      },
    )
    const call = (step: Step, name: string) => step.rpcCalls.find((entry) => entry.name === name)?.args ?? null

    it('refuses a forged score on the pool the day started on, and records the hash of the file it read', () => {
      // A hash in the request is not the server's: it reaches neither the record nor the judgement.
      const [step] = submit(poolHash, [submission({ poolHash: otherHash, replayPoolHash: otherHash })])
      expect(step.status).toBe(422)
      expect(step.body).toMatchObject({ ok: false, error: 'replay-mismatch', reason: 'duel-choice' })
      expect(call(step, 'record_daily_replay_pool_hash')).toEqual({
        p_challenge_date: DAY,
        p_engine_version: ENGINE_VERSION,
        p_pool_group: replayGroup,
        p_pool_hash: poolHash,
      })
      expect(call(step, 'submit_daily_challenge_score')).toBeNull()
    })

    it('accepts with verified = null a mismatch on another pool than the day started on (an upload during the day)', () => {
      const [step] = submit(otherHash, [submission()])
      expect(step.status).toBe(200)
      expect(step.body).toMatchObject({ ok: true, verified: false, verifyNote: 'indeterminate:replay-pool-changed:duel-choice' })
      expect(call(step, 'submit_daily_challenge_score')).toMatchObject({ p_verified: null, p_verify_note: 'indeterminate:replay-pool-changed:duel-choice', p_points: 18 })
    })

    it('accepts with verified = null when the hash of the day cannot be recorded', () => {
      const [step] = submit(null, [submission()])
      expect(step.status).toBe(200)
      expect(call(step, 'submit_daily_challenge_score')).toMatchObject({ p_verified: null, p_verify_note: 'indeterminate:replay-pool-unrecorded:duel-choice' })
      expect(step.warns.some((line) => line.includes('replay pool hash not recorded'))).toBe(true)
    })

    it('records the day once per instance and downloads the pool once', () => {
      const steps = submit(poolHash, [submission(), submission()])
      expect(steps.map((step) => step.status)).toEqual([422, 422])
      expect(steps.map((step) => step.rpcCalls.filter((entry) => entry.name === 'record_daily_replay_pool_hash').length)).toEqual([1, 0])
      expect(steps.flatMap((step) => step.downloads)).toEqual([`v${ENGINE_VERSION}/${replayGroup}.json`])
    })
  })

  describe('leaderboard-verify', () => {
    const candidate = {
      row: {
        challenge_date: DAY,
        challenge_key: `${DAY}:${challenge.group}`,
        pool: challenge.group,
        daily_number: challenge.number,
        league: challenge.league,
        mode: challenge.mode,
        duel_side: 'A',
        user_id: userId,
        points: 18,
        wins: 6,
        draws: 0,
        losses: 0,
        goal_difference: 12,
        final_position: null,
        won_title: false,
        is_perfect: false,
        created_at: NOON,
        verify_note: 'indeterminate:replay-pool-unavailable',
      },
      trace: { challenge_key: `${DAY}:${challenge.group}`, user_id: userId, engine_version: ENGINE_VERSION, trace },
      profile: { id: userId },
      agenda: null,
    }
    const verifyRun = (hashes: Row[]) => runHarness(
      join(root, 'tests/deno/leaderboard-verify-harness.ts'),
      '@@leaderboard-verify-harness@@',
      {
        now: NOON,
        rpc: { engine_version_starts_at: ENGINE_VERSION_STARTS_AT, daily_verify_candidates: [candidate], daily_apply_verdicts: 1 },
        tables: { daily_replay_pool_hashes: hashes },
        storage: { [`v${ENGINE_VERSION}/${replayGroup}.json`]: poolPath },
      },
    )[0]
    const verdicts = (step: Step) => step.rpcCalls.find((entry) => entry.name === 'daily_apply_verdicts')?.args.p_verdicts
    const hashRow = (date: string, hash: string) => ({ challenge_date: date, engine_version: ENGINE_VERSION, pool_group: replayGroup, pool_hash: hash })

    it('marks verified = false only on the pool the day started on', () => {
      const step = verifyRun([hashRow(DAY, poolHash), hashRow('2026-12-09', otherHash)])
      expect(step.body).toMatchObject({ ok: true, rejected: 1 })
      expect(verdicts(step)).toEqual([{ challenge_key: `${DAY}:${challenge.group}`, user_id: userId, verified: false, verify_note: 'duel-choice' }])
      // It reads the hashes of the run's days and never records one.
      expect(step.reads?.some((read) => read.startsWith('daily_replay_pool_hashes?'))).toBe(true)
      expect(step.rpcCalls.map((entry) => entry.name)).not.toContain('record_daily_replay_pool_hash')
    })

    it('leaves verified = null on another pool or on a day with no recorded pool', () => {
      for (const [hashes, note] of [
        [[hashRow(DAY, otherHash)], 'indeterminate:replay-pool-changed:duel-choice'],
        [[hashRow('2026-12-09', poolHash)], 'indeterminate:replay-pool-unrecorded:duel-choice'],
        [[], 'indeterminate:replay-pool-unrecorded:duel-choice'],
      ] as const) {
        const step = verifyRun([...hashes])
        expect(step.body, note).toMatchObject({ ok: true, rejected: 0 })
        expect(verdicts(step), note).toEqual([{ challenge_key: `${DAY}:${challenge.group}`, user_id: userId, verified: null, verify_note: note }])
      }
    })
  })
})
