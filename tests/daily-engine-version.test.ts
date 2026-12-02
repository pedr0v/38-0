// @vitest-environment jsdom
// The engine version of a Daily run (card t_d844dbc3): the run keeps the version it started on,
// the client sends that version, and daily-challenge-submit decides what a declared version is
// worth. The function itself runs in tests/daily-challenge-submit-behavior.test.ts; the retry queue
// is in tests/dailyLeaderboard.test.ts and the finished save of the build before, opened in the
// app, in tests/discord-deeplink.test.tsx.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { loadPool } from '../src/data/squads'
import { createDailyChallengeTrace, markDailyTraceDuelChoicePending } from '../src/dailyLeaderboard'
import { dailyChallengeFor, resolveDailyDuel } from '../src/engine/daily'
import { potPicksFor, rerollBudget, startDailyDuelDraft } from '../src/engine/draft'
import {
  ENGINE_VERSION,
  ENGINE_VERSION_STARTS_AT,
  PREVIOUS_ENGINE_VERSION,
  SUPPORTED_ENGINE_VERSIONS,
  engineVersionForDailyDay,
} from '../src/engine/engineVersion'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { isCupMode } from '../src/engine/sim'
import { gameEngineVersion, resetEngineScheduleForTests } from '../src/engineSchedule'
import { engineVersionForNewGame } from '../src/gameFlow'
import { loadDraftSnapshot, saveDraftSnapshot, type DraftSnapshot } from '../src/persistence'
import type { GameConfig } from '../src/screens/Home'
import {
  DAILY_ENGINE_SWITCH_WINDOW_DAYS,
  ruleDailyEngineVersion,
  type DailyEngineVersionRuling,
} from '../supabase/functions/_shared/dailyEngineVersionPolicy'

const DAY_MS = 86_400_000
const STARTS_AT_MS = Date.parse(ENGINE_VERSION_STARTS_AT)
const FIRST_V8_DAY = dailyDuelDayIndexForDate('2026-11-30')
const LAST_V7_DAY = FIRST_V8_DAY - 1
const AT_2359 = Date.parse('2026-11-30T02:59:00Z')
const AT_0001 = Date.parse('2026-11-30T03:01:00Z')

// The schedule of the server: the start read from the database, or the constant.
const scheduleFrom = (startsAtMs: number) => (dayIndex: number) => engineVersionForDailyDay(dayIndex, startsAtMs)
const schedule = scheduleFrom(STARTS_AT_MS)
const rule = (declared: number, dayIndex: number, versionOfDay = schedule) => ruleDailyEngineVersion(declared, dayIndex, versionOfDay)
const unverified = (version: number): DailyEngineVersionRuling => ({ action: 'accept-unverified', verifyNote: `indeterminate:engine-version-${version}` })
const REPLAY: DailyEngineVersionRuling = { action: 'replay' }
// Replayed on the pools of the Daily's day all the same, with the reason the version was not taken.
const NOT_PLAYED: DailyEngineVersionRuling = { action: 'replay', unaccepted: 'not-played-by-this-build' }
const OUTSIDE: DailyEngineVersionRuling = { action: 'replay', unaccepted: 'outside-the-switch-window' }

describe('what the server does with the engine version a Daily run declares', () => {
  it('replays a run that declares the version of its day', () => {
    expect(rule(PREVIOUS_ENGINE_VERSION, LAST_V7_DAY)).toEqual(REPLAY)
    expect(rule(ENGINE_VERSION, FIRST_V8_DAY)).toEqual(REPLAY)
    expect(rule(PREVIOUS_ENGINE_VERSION, LAST_V7_DAY - 300)).toEqual(REPLAY)
    expect(rule(ENGINE_VERSION, FIRST_V8_DAY + 300)).toEqual(REPLAY)
  })

  it('accepts a v7 run of a v8 Daily without replay on the first 7 days of v8, and replays it from the 8th', () => {
    expect(DAILY_ENGINE_SWITCH_WINDOW_DAYS).toBe(7)
    for (let day = FIRST_V8_DAY; day < FIRST_V8_DAY + 7; day++) {
      expect(rule(PREVIOUS_ENGINE_VERSION, day), String(day - FIRST_V8_DAY)).toEqual(unverified(PREVIOUS_ENGINE_VERSION))
    }
    expect(rule(PREVIOUS_ENGINE_VERSION, FIRST_V8_DAY + 7)).toEqual(OUTSIDE)
    expect(rule(PREVIOUS_ENGINE_VERSION, FIRST_V8_DAY + 300)).toEqual(OUTSIDE)
  })

  it('does the same on the other side: a v8 run of a v7 Daily, only on the 7 days before the switch', () => {
    // A client whose schedule puts the start earlier than the server's (the database moved it).
    for (let day = FIRST_V8_DAY - 7; day < FIRST_V8_DAY; day++) {
      expect(rule(ENGINE_VERSION, day), String(day - FIRST_V8_DAY)).toEqual(unverified(ENGINE_VERSION))
    }
    expect(rule(ENGINE_VERSION, FIRST_V8_DAY - 8)).toEqual(OUTSIDE)
    expect(rule(ENGINE_VERSION, FIRST_V8_DAY - 300)).toEqual(OUTSIDE)
  })

  it('replays a version below the previous one or above the current one, on any day', () => {
    const days = [LAST_V7_DAY - 300, LAST_V7_DAY, FIRST_V8_DAY, FIRST_V8_DAY + 3, FIRST_V8_DAY + 300]
    for (const day of days) {
      for (const declared of [PREVIOUS_ENGINE_VERSION - 1, 1, 0, -1, ENGINE_VERSION + 1, 9999, 7.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(rule(declared, day), `${declared} on ${day}`).toEqual(NOT_PLAYED)
      }
    }
  })

  it('never lets a declared version skip the replay outside the two weeks around the switch', () => {
    // Every day of four months around the switch, every version from 0 to 12: the only rulings that
    // skip the replay are the other version of this build, inside the window. Everything else is
    // replayed, and no version is refused: the replay is the only thing that refuses a run.
    const skipped: string[] = []
    for (let day = FIRST_V8_DAY - 60; day <= FIRST_V8_DAY + 60; day++) {
      for (let declared = 0; declared <= 12; declared++) {
        const ruling = rule(declared, day)
        expect(['replay', 'accept-unverified'], `${declared} on ${day}`).toContain(ruling.action)
        if (declared === schedule(day)) expect(ruling, `${declared} on ${day}`).toEqual(REPLAY)
        // A version that is not the one of the day and is replayed says why it was not taken.
        else if (ruling.action === 'replay') expect(ruling.unaccepted, `${declared} on ${day}`).toBeDefined()
        if (ruling.action === 'accept-unverified') skipped.push(`${declared}@${day - FIRST_V8_DAY}`)
      }
    }
    expect(skipped).toEqual([
      ...[-7, -6, -5, -4, -3, -2, -1].map((offset) => `${ENGINE_VERSION}@${offset}`),
      ...[0, 1, 2, 3, 4, 5, 6].map((offset) => `${PREVIOUS_ENGINE_VERSION}@${offset}`),
    ])
  })

  it('follows the start the server reads from the database', () => {
    // The season calendar moved the start two days later: the 30th and the 1st are v7 Dailies.
    const moved = scheduleFrom(STARTS_AT_MS + 2 * DAY_MS)
    expect(rule(PREVIOUS_ENGINE_VERSION, FIRST_V8_DAY, moved)).toEqual(REPLAY)
    expect(rule(PREVIOUS_ENGINE_VERSION, FIRST_V8_DAY + 1, moved)).toEqual(REPLAY)
    expect(rule(ENGINE_VERSION, FIRST_V8_DAY + 2, moved)).toEqual(REPLAY)
    expect(rule(PREVIOUS_ENGINE_VERSION, FIRST_V8_DAY + 2 + 6, moved)).toEqual(unverified(PREVIOUS_ENGINE_VERSION))
    expect(rule(PREVIOUS_ENGINE_VERSION, FIRST_V8_DAY + 2 + 7, moved)).toEqual(OUTSIDE)
  })

  it('counts the window from ENGINE_VERSION_STARTS_AT: a version bump moves the date with it', () => {
    // When ENGINE_VERSION changes this fails on purpose. The window in which a run of the previous
    // version is accepted without replay starts at ENGINE_VERSION_STARTS_AT (or at the start the
    // database gives for the new version). A bump that kept an old date would start with that
    // window already closed, and the honest runs in flight at the switch would be replayed on the
    // pools of the other version and refused by that replay. Set the date of the new version, then
    // update this pair.
    expect([ENGINE_VERSION, PREVIOUS_ENGINE_VERSION, ENGINE_VERSION_STARTS_AT]).toEqual([8, 7, '2026-11-30T03:00:00Z'])
    expect(SUPPORTED_ENGINE_VERSIONS).toEqual([PREVIOUS_ENGINE_VERSION, ENGINE_VERSION])
  })
})

describe('daily-challenge-submit applies the rule and refuses no declared version by itself', () => {
  const fn = readFileSync(join(process.cwd(), 'supabase/functions/daily-challenge-submit/index.ts'), 'utf8')

  it('rules on the declared version with the schedule of the server, before the submission is claimed', () => {
    const ruling = fn.indexOf('const versionRuling = ruleDailyEngineVersion(clientEngineVersion, dailyDayIndex, dailyEngineVersion)')
    const begin = fn.indexOf("admin.rpc('begin_daily_challenge_submission'")
    expect(ruling).toBeGreaterThan(-1)
    expect(ruling).toBeLessThan(begin)
    // The schedule comes from the database before the rule runs.
    expect(fn.indexOf('await refreshEngineSchedule(')).toBeLessThan(ruling)
    expect(fn.indexOf('await refreshEngineSchedule(')).toBeGreaterThan(-1)
  })

  it('answers unsupported-engine-version only to a value that is not a version, and logs it', () => {
    // A null, a string, a fraction, zero: a malformed request, as on every build before. A version,
    // whatever it is, goes on to the replay or to the window of the switch.
    const refusals = fn.split("error: 'unsupported-engine-version'").length - 1
    const logged = fn.split("console.warn('[daily-challenge-submit] unsupported-engine-version'").length - 1
    expect(refusals).toBe(1)
    expect(logged).toBe(refusals)
    expect(fn).toContain("reason: 'not-a-version'")
    expect(fn).not.toContain("versionRuling.action === 'refuse'")
    const policy = readFileSync(join(process.cwd(), 'supabase/functions/_shared/dailyEngineVersionPolicy.ts'), 'utf8')
    expect(policy).not.toContain("action: 'refuse'")
  })

  it('skips the replay only on the ruling, and replays on the pools of the Daily day', () => {
    expect(fn).toContain("} else if (versionRuling.action === 'accept-unverified') {")
    expect(fn).toContain('verifyNote = versionRuling.verifyNote')
    expect(fn).toContain('await replayPool(admin, replayGroup, dailyVersion)')
    // The declared version is not compared anywhere else: no second path around the rule.
    expect(fn).not.toContain('clientEngineVersion !==')
    expect(fn).not.toContain('clientEngineVersion ===')
    // The trace is kept under the version it can be replayed on.
    expect(fn).toContain("p_engine_version: versionRuling.action === 'accept-unverified' ? clientEngineVersion : dailyVersion,")
  })
})

describe('a Daily run keeps the engine version it started on', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => {
    vi.useRealTimers()
    resetEngineScheduleForTests()
  })

  // The draft of the Daily of a day, as the app saves it right after the run starts.
  async function startedDaily(dayIndex: number): Promise<DraftSnapshot> {
    const challenge = dailyChallengeFor('br', dayIndex)
    const config: GameConfig = {
      league: challenge.league, mode: challenge.mode, formationId: challenge.formationId, style: challenge.style,
      teamName: 'Virada', encyclopedia: challenge.encyclopedia === true, manager: false, stars: challenge.stars, seed: challenge.seed,
      daily: challenge.number, dailyAttempt: 1,
    }
    // App.tsx stamps the config when the run starts.
    const engineVersion = engineVersionForNewGame(config)
    const isCup = challenge.mode === 'season' ? false : isCupMode(challenge.mode)
    const pool = await loadPool(challenge.league, isCup, engineVersion)
    const budget = rerollBudget(false, false)
    const draft = startDailyDuelDraft(pool, FORMATIONS.find((item) => item.id === challenge.formationId)!, mulberry32(challenge.seed),
      resolveDailyDuel(challenge.dayIndex, pool), budget.total, challenge.stars, potPicksFor(challenge.mode), budget.adGated, engineVersion)
    const dailyTrace = markDailyTraceDuelChoicePending(createDailyChallengeTrace({
      formationId: challenge.formationId, style: challenge.style, attempt: 1, encyclopedia: challenge.encyclopedia === true,
    }))
    return { config: { ...config, engineVersion }, draft, rosterDraft: null, dailyTrace }
  }

  const storedSnapshot = () => {
    const key = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
      .find((candidate) => candidate.includes('draft-progress'))!
    return { key, value: JSON.parse(localStorage.getItem(key)!) as { config: Record<string, unknown>; draft: Record<string, unknown> } }
  }

  it.each([
    ['the last v7 Daily, started at 23h59', LAST_V7_DAY, AT_2359, PREVIOUS_ENGINE_VERSION],
    ['the first v8 Daily, started at 0h01', FIRST_V8_DAY, AT_0001, ENGINE_VERSION],
  ])('writes the version in the save when the run starts: %s', async (_name, dayIndex, startedAt, version) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(startedAt)
    expect(saveDraftSnapshot(await startedDaily(dayIndex))).toBe(true)
    expect(storedSnapshot().value.config.engineVersion).toBe(version)
    expect(storedSnapshot().value.draft.engineVersion).toBe(version)

    // Days later, on any clock, the run is still of that version, and that is the version sent
    // with its result (Season.tsx sends gameEngineVersion(config.engineVersion)).
    vi.setSystemTime(startedAt + 3 * DAY_MS)
    const restored = loadDraftSnapshot()!
    expect(restored.config.daily).toBeDefined()
    expect(restored.config.engineVersion).toBe(version)
    expect(restored.draft?.engineVersion).toBe(version)
    expect(gameEngineVersion(restored.config.engineVersion)).toBe(version)
  })

  it('reads a Daily save without the version as a run of the previous version, whatever the day and the clock', async () => {
    // The build before v8 wrote no version. Its save of the first v8 Daily (a tab that stayed open
    // over the switch), opened by this build after the switch:
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(AT_0001)
    expect(saveDraftSnapshot(await startedDaily(FIRST_V8_DAY))).toBe(true)
    const { key, value } = storedSnapshot()
    delete value.config.engineVersion
    delete value.draft.engineVersion
    localStorage.setItem(key, JSON.stringify(value))

    const restored = loadDraftSnapshot()!
    expect(restored.config.daily).toBeDefined()
    expect(restored.config.engineVersion).toBe(PREVIOUS_ENGINE_VERSION)
    expect(restored.draft?.engineVersion).toBe(PREVIOUS_ENGINE_VERSION)
    // Sent as the previous version, not as the one live now nor as the one of the Daily's day.
    expect(gameEngineVersion(restored.config.engineVersion)).toBe(PREVIOUS_ENGINE_VERSION)
    expect(engineVersionForDailyDay(FIRST_V8_DAY)).toBe(ENGINE_VERSION)
    // The server takes it without replay in the week of the switch (the rule above).
    expect(rule(gameEngineVersion(restored.config.engineVersion), FIRST_V8_DAY)).toEqual(unverified(PREVIOUS_ENGINE_VERSION))
  })
})
