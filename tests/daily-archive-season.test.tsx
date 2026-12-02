// @vitest-environment jsdom
//
// The end of a Daily replayed from the archive (src/dailyReplayRun.ts): nothing of it counts. The
// run is never submitted to the Daily ranking, enters no trophy room, career, streak or attempt
// count, and the final paper and its share say it is an archive run. The ranked Daily of the day,
// in the same harness, does every one of those things: that is what proves the harness sees them.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { createElement } from 'react'

const harness = vi.hoisted(() => ({
  submitWithRetry: vi.fn(),
  submit: vi.fn(),
  createShortLink: vi.fn(),
  buildHeadlineCard: vi.fn(),
}))

// The two doors to `daily-challenge-submit`. Everything else of the module is the real one.
vi.mock('../src/dailyLeaderboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyLeaderboard')>()),
  submitDailyChallengeScoreWithRetry: harness.submitWithRetry,
  submitDailyChallengeScore: harness.submit,
}))

// No backend and no canvas in jsdom.
vi.mock('../src/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/share')>()),
  createShortLink: harness.createShortLink,
  buildHeadlineCard: harness.buildHeadlineCard,
}))

import { AuthCtx, type AuthValue } from '../src/authContext'
import { loadDailyArchiveResults } from '../src/dailyArchive'
import { pendingDailySubmissions } from '../src/dailyLeaderboard'
import { DAILY_REPLAY_ATTEMPT } from '../src/dailyReplayRun'
import { splitPots, type PickedPlayer } from '../src/engine/draft'
import { challengeDayFromNumber, groupForDaily } from '../src/engine/daily'
import { createSeason, type UserMatch } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { mulberry32, shuffle } from '../src/engine/rng'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { setLang } from '../src/i18n'
import { dailyAttemptsToday, dailyPerfectToday, loadDailyPlayed, loadDailyStreak } from '../src/persistence'
import { loadCareer, loadRecords, RECORDS_CHANGED } from '../src/records'
import type { HeadlineCard } from '../src/share'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const SEED = 731
const USER = 'patron-1'
// The Dailies this device finished, kept for the second-attempt offer (src/memberOffer.ts).
const FINISHED_DAILIES_KEY = '38-0:member-offer:daily-retry:v2'
const storedKeys = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).sort()
// #150, of 12 November 2026: a Premier League day of the archive.
const DAILY = 150
const noop = () => {}

function patron(): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: USER, email: 'patron@test.local', isRegistered: true,
    paid: true, patron: true, displayName: 'Patrono FC', cloudEnabled: true, wakeAuth: noop,
  } as AuthValue
}

// A Premier League run that ended with one win: the perfect run, the result that writes the most
// (a title, a perfect-day mark).
function perfectSeason() {
  const pool = POOLS.english()
  const rng = mulberry32(SEED)
  const xi = draftXI(pool, rng).map((entry) => ({ ...entry, overall: 99 }))
  const need = MODE_CONFIG.roundRobin.teams - 1
  const opponents = fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
  const season = createSeason('roundRobin', 'english', buildUser(xi), xi, opponents, rng)
  const scorer = xi[0].name
  const win: UserMatch = {
    opponent: 1, home: true, score: { homeGoals: 3, awayGoals: 0 }, scorers: [scorer], oppScorers: [],
    events: [{ minute: 12, team: 'user', scorer }], label: 'Rodada 1',
  }
  season.phase = 'champion'
  season.history = [win]
  season.goals = { [`${season.userIndex}|${scorer}`]: 1 }
  return { season, rng }
}

function renderFinished(over: Partial<GameConfig>) {
  const { season, rng } = perfectSeason()
  const config: GameConfig = {
    league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
    encyclopedia: false, manager: false, stars: false, seed: SEED, paid: true, daily: DAILY, engineVersion: 7,
    ...over,
  }
  const view = render(createElement(AuthCtx.Provider, { value: patron() }, createElement(Season, {
    season,
    config,
    picks: [] as PickedPlayer[],
    teamName: config.teamName,
    encyclopedia: false,
    rng,
    dailyTrace: { v: 1 as const, f: '4-3-3', s: 'balanced' as const, a: config.dailyAttempt, u: 'A' as const, d: [] },
    storageScope: USER,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
    onUpsell: noop,
  })))
  return { view, config }
}

const archiveRun = () => renderFinished({ dailyReplay: 'archive', dailyAttempt: DAILY_REPLAY_ATTEMPT })
const rankedRun = () => renderFinished({ dailyAttempt: 1 })

function eventNames(gtag: ReturnType<typeof vi.fn>): string[] {
  return gtag.mock.calls.filter((call) => call[0] === 'event').map((call) => call[1] as string)
}

let gtag: ReturnType<typeof vi.fn>
let writeText: ReturnType<typeof vi.fn>
let cloudSignals: number
const onRecordsChanged = () => { cloudSignals += 1 }

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  history.replaceState(null, '', '/')
  harness.submitWithRetry.mockReset().mockResolvedValue({ ok: true })
  harness.submit.mockReset().mockResolvedValue({ ok: true })
  harness.createShortLink.mockReset().mockResolvedValue(null)
  harness.buildHeadlineCard.mockReset().mockImplementation(async () => new Blob(['card'], { type: 'image/png' }))
  gtag = vi.fn()
  ;(window as unknown as { gtag?: unknown }).gtag = gtag
  writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  cloudSignals = 0
  window.addEventListener(RECORDS_CHANGED, onRecordsChanged)
})

afterEach(() => {
  window.removeEventListener(RECORDS_CHANGED, onRecordsChanged)
  vi.restoreAllMocks()
  delete (window as unknown as { gtag?: unknown }).gtag
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
  localStorage.clear()
  setLang('pt')
})

describe('the end of a ranked Daily (the harness sees every effect)', () => {
  it('submits the result, and writes the trophy room, the career and the perfect-day mark', async () => {
    const { config } = rankedRun()
    await waitFor(() => expect(harness.submitWithRetry).toHaveBeenCalledTimes(1))
    expect(harness.submitWithRetry.mock.calls[0][0]).toMatchObject({ dailyNumber: DAILY, userId: USER, isPerfect: true, wins: 1 })
    expect(loadRecords(USER)).toHaveLength(1)
    expect(loadCareer(USER).campaigns).toBe(1)
    expect(dailyPerfectToday(groupForDaily(config.league, config.mode), challengeDayFromNumber(DAILY), USER)).toBe(true)
    expect(cloudSignals).toBeGreaterThan(0)
    expect(eventNames(gtag)).toContain('daily_completed')
    expect(loadDailyArchiveResults(USER)).toEqual({})
    // The second-attempt offer counts it as a Daily this device finished.
    await waitFor(() => expect(JSON.parse(localStorage.getItem(FINISHED_DAILIES_KEY) ?? '{}').days).toEqual([DAILY]))
  })
})

describe('the end of a Daily replayed from the archive', () => {
  it('never reaches the Daily submission, nor the outbox that retries it', async () => {
    archiveRun()
    // The effects of the final paper have run: the archive mark is the last thing they write.
    await waitFor(() => expect(loadDailyArchiveResults(USER)[DAILY]).toBeTruthy())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(harness.submitWithRetry).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
    expect(pendingDailySubmissions(USER)).toEqual([])
  })

  it('writes no trophy, career record, attempt, perfect-day mark or streak, and asks the cloud for nothing', async () => {
    const { config } = archiveRun()
    await waitFor(() => expect(loadDailyArchiveResults(USER)[DAILY]).toBeTruthy())
    expect(loadRecords(USER)).toEqual([])
    expect(loadCareer(USER).campaigns).toBe(0)
    const group = groupForDaily(config.league, config.mode)
    const day = challengeDayFromNumber(DAILY)
    expect(dailyAttemptsToday(group, day, USER)).toBe(0)
    expect(dailyPerfectToday(group, day, USER)).toBe(false)
    expect(loadDailyPlayed(USER)).toEqual({})
    expect(loadDailyStreak(USER)).toEqual({ current: 0, best: 0, last: -1 })
    // The trophy room and the Daily counters tell the cloud layer to push with this event.
    expect(cloudSignals).toBe(0)
    // Nothing of the guest bucket either.
    expect(loadRecords(null)).toEqual([])
    expect(loadDailyPlayed(null)).toEqual({})
  })

  it('is no finished Daily for the second-attempt offer, and leaves on the device only its own mark', async () => {
    archiveRun()
    await waitFor(() => expect(loadDailyArchiveResults(USER)[DAILY]).toBeTruthy())
    await new Promise((resolve) => setTimeout(resolve, 50))
    // The offer opens by itself for a device that finished Dailies on several days: a replay is none.
    expect(localStorage.getItem(FINISHED_DAILIES_KEY)).toBeNull()
    // A new key here is either one every campaign writes at its end (add it) or a Daily effect
    // that has to ask `isRankedDaily` (src/dailyReplayRun.ts).
    expect(storedKeys()).toEqual([`38-0:daily-archive:user:${USER}`])
  })

  it('keeps only the best result of the run, for the archive list', async () => {
    archiveRun()
    await waitFor(() => expect(loadDailyArchiveResults(USER)).toEqual({
      [DAILY]: { points: 3, wins: 1, draws: 0, losses: 0, goalDifference: 3, finalPosition: null, wonTitle: true, isPerfect: true },
    }))
  })

  it('sends no Daily event: the campaign closes as a campaign', async () => {
    archiveRun()
    await waitFor(() => expect(eventNames(gtag)).toContain('season_completed'))
    expect(eventNames(gtag)).not.toContain('daily_completed')
    expect(eventNames(gtag)).not.toContain('daily_challenge')
    for (const call of gtag.mock.calls) expect(call[2]?.daily_id, String(call[1])).toBeUndefined()
  })

  it.each([
    ['pt', '📚 Arquivo de Desafios · #150 (12/11)', 'Treino do Arquivo de Desafios: não vale ranking, sequência nem troféu.', /Desafio do Dia|todo mundo joga o mesmo hoje/],
    ['en', '📚 Challenge archive · #150 (12/11)', 'Practice from the Challenge archive: it counts for no ranking, streak or trophy.', /Daily Challenge|everyone plays the same one today/],
    ['es', '📚 Archivo de Desafíos · #150 (12/11)', 'Práctica del Archivo de Desafíos: no cuenta para ranking, racha ni trofeo.', /Desafío del Día|hoy todos juegan el mismo/],
  ] as const)('says on the final paper that it is an archive run, in %s', (lang, badge, note, rankedCopy) => {
    setLang(lang)
    const { view } = archiveRun()
    expect(view.container.querySelector('.daily-result .dr-id')?.textContent).toBe(badge)
    expect(view.container.querySelector('.final-actions .challenge-hint')?.textContent).toBe(note)
    const paper = view.container.querySelector('.daily-result')!.textContent! + view.container.querySelector('.final-actions')!.textContent!
    expect(paper).not.toMatch(rankedCopy)
    // No line about a ranking submission that failed: there is none to fail.
    expect(view.container.querySelector('.lineup-warning')).toBeNull()
  })

  it('shares the run as practice, with the archive on the card and no Daily of today in the text', async () => {
    const { view } = archiveRun()
    await waitFor(() => expect(harness.buildHeadlineCard).toHaveBeenCalled())
    const card = harness.buildHeadlineCard.mock.calls.at(-1)![0] as HeadlineCard
    expect(card.dailyTag).toBe('ARQUIVO DE DESAFIOS · #150 (12/11)')

    fireEvent.click(view.container.querySelector<HTMLButtonElement>('.final-actions .share-primary')!)
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const text = writeText.mock.calls[0][0] as string
    expect(text.split('\n')[0]).toBe('38-0 — ARQUIVO DE DESAFIOS · #150 (12/11) · PREMIER LEAGUE')
    expect(text).toContain('Foi treino, sem ranking.')
    expect(text).not.toMatch(/Desafio do Dia #150|tenta me bater/)
  })
})
