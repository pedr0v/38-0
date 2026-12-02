// @vitest-environment jsdom
//
// The archive of past Daily Challenges, a Patrono perk (src/dailyArchive.ts): which days it offers,
// the config that replays a day, the one read of what the server published for that day, and the
// best-result mark it keeps on the device. The engine side of a replay (the same deal, no attempt)
// is in tests/gameFlow-daily.test.ts.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const backend = vi.hoisted(() => ({
  rpc: vi.fn(),
  available: true,
}))

vi.mock('../src/lib/supabase', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/lib/supabase')>(),
  getSupabase: async () => (backend.available ? { rpc: backend.rpc } : null),
}))

import {
  DAILY_ARCHIVE_PAGE_SIZE,
  DAILY_RANKED_DAYS_BACK,
  confirmDailyArchiveDay,
  dailyArchiveConfig,
  dailyArchiveDays,
  dailyArchiveFirstDay,
  dailyArchiveHolds,
  loadDailyArchiveResults,
  recordDailyArchiveResult,
  type DailyArchiveResult,
} from '../src/dailyArchive'
import { dailyAgendaState, resetDailyAgendaForTests } from '../src/dailyAgenda'
import { loadDailyDuel } from '../src/dailyDuelNames'
import { dailyChallengeDateIso } from '../src/dailyLeaderboard'
import {
  DAILY_REPLAY_ATTEMPT,
  dailyReplayLabel,
  dailyReplayNote,
  isDailyReplay,
  isRankedDaily,
} from '../src/dailyReplayRun'
import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import {
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  challengeDayIndex,
  challengeNumber,
  dailyChallengeFor,
  type DailyChallenge,
} from '../src/engine/daily'
import {
  ENGINE_VERSION_STARTS_AT_MS,
  PREVIOUS_ENGINE_VERSION,
  SUPPORTED_ENGINE_VERSIONS,
  engineVersionForDailyDay,
} from '../src/engine/engineVersion'
import { resetEngineScheduleForTests } from '../src/engineSchedule'
import { setLang } from '../src/i18n'
import { loadDraftSnapshot } from '../src/persistence'
import { seasonShareText } from '../src/share'

// Friday 20 November 2026, midday UTC: the Daily of the day is #158.
const NOW = Date.UTC(2026, 10, 20, 12)
const dayOf = (date: string) => dailyChallengeFor('br', dailyDuelDayIndexForDate(date))
// Every key of the storage but the language the setup writes.
const storageKeys = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
  .filter((key) => key !== '38-0:lang')

beforeEach(() => {
  setLang('pt')
  backend.available = true
  backend.rpc.mockReset()
  resetDailyAgendaForTests()
  resetEngineScheduleForTests()
})
afterEach(() => {
  localStorage.clear()
  setLang('pt')
})

describe('ranked Daily or replay', () => {
  it('tells the Daily of the day from a Daily played again', () => {
    expect(isRankedDaily({ daily: 158 })).toBe(true)
    expect(isDailyReplay({ daily: 158 })).toBe(false)
    expect(isRankedDaily({ daily: 150, dailyReplay: 'archive' })).toBe(false)
    expect(isDailyReplay({ daily: 150, dailyReplay: 'archive' })).toBe(true)
    // No Daily at all: a solo campaign, a friend challenge, no config.
    for (const config of [{}, null, undefined]) {
      expect(isRankedDaily(config)).toBe(false)
      expect(isDailyReplay(config)).toBe(false)
    }
  })

  it('traces a replay with an attempt the server never takes', () => {
    // daily-challenge-submit refuses a trace above attempt 2; the saves accept up to 100.
    expect(DAILY_REPLAY_ATTEMPT).toBeGreaterThan(2)
    expect(DAILY_REPLAY_ATTEMPT).toBeLessThanOrEqual(100)
  })

  it.each([
    ['pt', 'Arquivo de Desafios · #150 (12/11)', 'Treino do Arquivo de Desafios: não vale ranking, sequência nem troféu.'],
    ['en', 'Challenge archive · #150 (12/11)', 'Practice from the Challenge archive: it counts for no ranking, streak or trophy.'],
    ['es', 'Archivo de Desafíos · #150 (12/11)', 'Práctica del Archivo de Desafíos: no cuenta para ranking, racha ni trofeo.'],
  ] as const)('names a replay and says it counts for nothing, in %s', (lang, label, note) => {
    setLang(lang)
    expect(dailyReplayLabel(150)).toBe(label)
    expect(dailyReplayNote()).toBe(note)
  })

  it.each([
    ['pt', '38-0 — ARQUIVO DE DESAFIOS · #150 (12/11) · PREMIER LEAGUE', 'Foi treino, sem ranking. Joga o Desafio de hoje: 38zero.com.br'],
    ['en', '38-0 — CHALLENGE ARCHIVE · #150 (12/11) · PREMIER LEAGUE', "That was practice, no ranking. Play today's Challenge: 38zero.com.br"],
    ['es', '38-0 — ARCHIVO DE DESAFÍOS · #150 (12/11) · PREMIER LEAGUE', 'Fue práctica, sin ranking. Juega el Desafío de hoy: 38zero.com.br'],
  ] as const)('shares an archive run as practice, never as the Daily of today, in %s', (lang, head, cta) => {
    setLang(lang)
    const input = {
      brand: '38-0', competition: 'Premier League', manager: false, daily: 150, team: 'Test XI',
      headline: 'É CAMPEÃO!', wins: 30, draws: 5, losses: 3, link: 'https://38zero.com.br', site: '38zero.com.br',
    }
    const [first, , last] = seasonShareText({ ...input, archive: true }).split('\n')
    expect(first).toBe(head)
    expect(last).toBe(cta)
    // The ranked Daily keeps its own text.
    expect(seasonShareText(input)).not.toBe(seasonShareText({ ...input, archive: true }))
    expect(seasonShareText(input)).toMatch(/#150/)
    expect(seasonShareText(input)).not.toMatch(/ARQUIVO|ARCHIVE|ARCHIVO/)
  })
})

describe('the days the archive offers', () => {
  it('starts at the first whole Daily of the oldest engine version this build plays', () => {
    // v7 went live during 2 October 2026: #110, of the 3rd, is the first Daily played on it from
    // its opening.
    expect(dailyArchiveFirstDay()).toBe(dailyDuelDayIndexForDate('2026-10-03'))
    expect(challengeNumber(dailyArchiveFirstDay())).toBe(110)
    expect(dailyArchiveFirstDay()).toBeGreaterThanOrEqual(DAILY_DUEL_CUTOVER_DAY_INDEX)
    // The day a new version takes the place of PREVIOUS_ENGINE_VERSION, its first Daily has to be
    // written down in src/dailyArchive.ts: without it the archive falls back to the first day of
    // ENGINE_VERSION, and this fails.
    expect(dailyArchiveFirstDay()).toBeLessThan(challengeDayIndex(ENGINE_VERSION_STARTS_AT_MS))
    expect(engineVersionForDailyDay(dailyArchiveFirstDay())).toBe(PREVIOUS_ENGINE_VERSION)
  })

  it('lists every main Daily the ranking no longer takes, newest first: never today or the two days before it', () => {
    const days = dailyArchiveDays(NOW)
    const today = challengeDayIndex(NOW)
    expect(challengeNumber(today)).toBe(158)
    // `daily-challenge-submit` still takes a ranked run of #158, #157 and #156: the archive starts at #155.
    expect(days.map((day) => day.number)).toEqual(Array.from({ length: 46 }, (_, index) => 155 - index))
    expect(days.some((day) => day.dayIndex >= today - 2)).toBe(false)
    for (const day of days) {
      expect(day).toEqual(dailyChallengeFor('br', day.dayIndex))
      expect(SUPPORTED_ENGINE_VERSIONS).toContain(engineVersionForDailyDay(day.dayIndex))
    }
    expect(days.length).toBeGreaterThan(DAILY_ARCHIVE_PAGE_SIZE)
  })

  it('starts where the ranked window of the server ends', () => {
    // The main slot of `daily-challenge-submit` refuses a day older than today less two days.
    const submit = readFileSync(resolve(__dirname, '../supabase/functions/daily-challenge-submit/index.ts'), 'utf8')
    expect(submit).toContain('challengeMs > todayUtcMs || challengeMs < todayUtcMs - (2 * DAY_MS)')
    expect(DAILY_RANKED_DAYS_BACK).toBe(2)
    const today = challengeDayIndex(NOW)
    expect(dailyArchiveDays(NOW)[0].dayIndex).toBe(today - DAILY_RANKED_DAYS_BACK - 1)
  })

  it('says whether it holds a Daily: the start of a replay asks it again', () => {
    for (const number of [155, 150, 110]) expect(dailyArchiveHolds(number, NOW)).toBe(true)
    // Today, the two days the ranking still takes, a day to come, a day before the first one, and no number at all.
    for (const number of [158, 157, 156, 159, 109, 0, -1, 1.5, Number.NaN]) expect(dailyArchiveHolds(number, NOW)).toBe(false)
    // A day enters the archive as it leaves the ranked window.
    expect(dailyArchiveHolds(156, NOW + 24 * 60 * 60 * 1000)).toBe(true)
  })

  it('is empty until the first day has left the ranked window', () => {
    expect(dailyArchiveDays(Date.UTC(2026, 9, 3, 12))).toEqual([])
    expect(dailyArchiveDays(Date.UTC(2026, 9, 5, 12))).toEqual([])
    expect(dailyArchiveDays(Date.UTC(2026, 9, 6, 12)).map((day) => day.number)).toEqual([110])
    expect(dailyArchiveDays(Date.UTC(2026, 6, 1, 12))).toEqual([])
  })

  it('builds the config of a replay: the Daily of the day, marked, with the replay attempt', () => {
    const challenge = dayOf('2026-11-12')
    expect(dailyArchiveConfig(challenge, 'Test XI')).toEqual({
      league: challenge.league,
      mode: challenge.mode,
      formationId: challenge.formationId,
      style: challenge.style,
      teamName: 'Test XI',
      encyclopedia: challenge.encyclopedia,
      manager: false,
      stars: challenge.stars,
      seed: challenge.seed,
      daily: 150,
      dailyAttempt: DAILY_REPLAY_ATTEMPT,
      dailyReplay: 'archive',
    })
  })
})

describe('what the server published for the day', () => {
  /** The `daily_agenda_for` row of the main slot, as scripts/publish-daily-agenda.mjs writes it. */
  async function publishedRow(challenge: DailyChallenge, over: Record<string, unknown> = {}) {
    const duel = (await loadDailyDuel(challenge))!
    return {
      challenge_date: dailyChallengeDateIso(challenge.dayIndex),
      slot: 'main',
      day_index: challenge.dayIndex,
      daily_number: challenge.number,
      pool: challenge.group,
      league: challenge.league,
      mode: challenge.mode,
      formation_id: challenge.formationId,
      style: challenge.style,
      seed: challenge.seed,
      stars: challenge.stars,
      encyclopedia: challenge.encyclopedia,
      duel: {
        pool: duel.pool, source: duel.source, equalized: duel.equalized, equalizedOverall: duel.equalizedOverall,
        A: { squadId: duel.A.squadId, playerName: duel.A.playerName, overall: duel.A.overall },
        B: { squadId: duel.B.squadId, playerName: duel.B.playerName, overall: duel.B.overall },
      },
      etag: 'a'.repeat(64),
      ...over,
    }
  }

  it.each(['2026-10-10', '2026-11-19'])('confirms a day the build deals as it was published (%s)', async (date) => {
    const challenge = dayOf(date)
    backend.rpc.mockResolvedValue({ data: [await publishedRow(challenge)], error: null })
    expect(await confirmDailyArchiveDay(challenge)).toBe('same')
    expect(backend.rpc).toHaveBeenCalledWith('daily_agenda_for', { p_challenge_date: date })
  })

  it('says so when the published day is another one: seed, formation, edition or duel', async () => {
    const challenge = dayOf('2026-11-19')
    const row = await publishedRow(challenge)
    for (const over of [
      { seed: challenge.seed + 1 },
      { formation_id: challenge.formationId === '4-3-3' ? '4-4-2' : '4-3-3' },
      { encyclopedia: !challenge.encyclopedia },
      { stars: !challenge.stars },
      { duel: { ...row.duel, A: { ...row.duel.A, playerName: 'Someone Else' } } },
      { duel: { ...row.duel, B: { ...row.duel.B, overall: row.duel.B.overall + 1 } } },
      { duel: null },
    ]) {
      backend.rpc.mockResolvedValue({ data: [{ ...row, ...over }], error: null })
      expect(await confirmDailyArchiveDay(challenge), JSON.stringify(over)).toBe('differs')
    }
  })

  it('does not refuse a day it cannot check: offline, an error, no row for the main slot', async () => {
    const challenge = dayOf('2026-11-19')
    backend.rpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    expect(await confirmDailyArchiveDay(challenge)).toBe('unknown')
    backend.rpc.mockResolvedValue({ data: [], error: null })
    expect(await confirmDailyArchiveDay(challenge)).toBe('unknown')
    backend.rpc.mockResolvedValue({ data: [{ ...await publishedRow(challenge), slot: 'extra' }], error: null })
    expect(await confirmDailyArchiveDay(challenge)).toBe('unknown')
    backend.rpc.mockRejectedValue(new Error('network'))
    expect(await confirmDailyArchiveDay(challenge)).toBe('unknown')
    backend.available = false
    expect(await confirmDailyArchiveDay(challenge)).toBe('unknown')
  })

  it('leaves the agenda of today alone', async () => {
    const challenge = dayOf('2026-11-19')
    backend.rpc.mockResolvedValue({ data: [await publishedRow(challenge)], error: null })
    await confirmDailyArchiveDay(challenge)
    // The etag a ranked submission carries comes from this state: a past day never lands in it.
    expect(dailyAgendaState()).toEqual({ status: 'idle' })
  })
})

describe('the best result of an archive run', () => {
  const result = (over: Partial<DailyArchiveResult> = {}): DailyArchiveResult => ({
    points: 60, wins: 19, draws: 3, losses: 16, goalDifference: 12, finalPosition: 5, wonTitle: false, isPerfect: false, ...over,
  })

  it('keeps the best result of each Daily, in a key of its own for the account', () => {
    recordDailyArchiveResult(150, result(), 'patron-1')
    recordDailyArchiveResult(150, result({ points: 40 }), 'patron-1')
    expect(loadDailyArchiveResults('patron-1')).toEqual({ 150: result() })
    recordDailyArchiveResult(150, result({ points: 81, wonTitle: true, finalPosition: 1 }), 'patron-1')
    recordDailyArchiveResult(149, result({ points: 9 }), 'patron-1')
    expect(loadDailyArchiveResults('patron-1')).toEqual({
      149: result({ points: 9 }),
      150: result({ points: 81, wonTitle: true, finalPosition: 1 }),
    })
    // One key, of that account: no attempt, streak, record, career or submission key is written.
    expect(storageKeys()).toEqual(['38-0:daily-archive:user:patron-1'])
    expect(loadDailyArchiveResults('someone-else')).toEqual({})
    expect(loadDailyArchiveResults(null)).toEqual({})
  })

  it('drops what is not a result', () => {
    localStorage.setItem('38-0:daily-archive:user:patron-1', JSON.stringify({
      150: result(), 151: { points: 'many' }, abc: result(), 0: result(), 152: null,
    }))
    expect(loadDailyArchiveResults('patron-1')).toEqual({ 150: result() })
    localStorage.setItem('38-0:daily-archive:user:patron-1', 'not json')
    expect(loadDailyArchiveResults('patron-1')).toEqual({})
  })
})

describe('a saved replay', () => {
  it('never resumes a replay of an unknown kind, or one without its Daily', async () => {
    const { startDraftFlow } = await import('../src/gameFlow')
    const { createDailyChallengeTrace } = await import('../src/dailyLeaderboard')
    const challenge = dayOf('2026-11-19')
    const config = { ...dailyArchiveConfig(challenge, 'Test XI'), engineVersion: PREVIOUS_ENGINE_VERSION }
    const trace = createDailyChallengeTrace({ formationId: config.formationId, style: config.style, attempt: config.dailyAttempt, encyclopedia: config.encyclopedia })
    await startDraftFlow(config, true, trace, 'patron-1')
    const key = '38-0:draft-progress:user:patron-1'
    const saved = JSON.parse(localStorage.getItem(key)!)
    expect(loadDraftSnapshot('patron-1')?.config.dailyReplay).toBe('archive')

    // Another build's kind: this one does not know what counts for it, so it does not resume it.
    localStorage.setItem(key, JSON.stringify({ ...saved, config: { ...saved.config, dailyReplay: 'rematch' } }))
    expect(loadDraftSnapshot('patron-1')).toBeNull()
    const withoutDaily = { ...saved.config }
    delete withoutDaily.daily
    delete withoutDaily.dailyAttempt
    localStorage.setItem(key, JSON.stringify({ ...saved, config: withoutDaily, dailyTrace: undefined }))
    expect(loadDraftSnapshot('patron-1')).toBeNull()
  })
})
