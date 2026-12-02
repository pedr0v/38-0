// @vitest-environment jsdom
//
// The end of a rematch run (src/dailyRematch.ts), a Daily replayed against a friend: nothing of it
// counts. The run is never submitted to the Daily ranking, enters no trophy room, career, streak,
// attempt count or archive mark; its result goes once to `daily_rematch_finish`, and the final
// paper says who took the rematch. The ranked Daily of the day, in the same harness, carries the
// entry of the perk instead: a button for a Patrono, the lock and the call for everybody else.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'

const harness = vi.hoisted(() => ({
  submitWithRetry: vi.fn(),
  submit: vi.fn(),
  createShortLink: vi.fn(),
  buildHeadlineCard: vi.fn(),
  rpc: vi.fn(),
  /** What `daily_rematch_finish` answers. */
  finish: vi.fn(),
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

// The server: every RPC of the screen goes through this one function. The rematch ones are
// answered by `harness.finish`; any other (the promo status of the page) gets an empty answer.
vi.mock('../src/lib/supabase', () => ({
  getSupabase: async () => ({ rpc: harness.rpc }),
}))

// The tier sells here (a Brazilian website), so the shared call shows.
vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/patronOffer')>(),
  patronCallAvailable: (auth: { ready: boolean; patron: boolean }) => auth.ready && !auth.patron,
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
const USER = 'friend-1'
// #150, of 12 November 2026: a Premier League day.
const DAILY = 150
const REMATCH_ID = '11111111-2222-4333-8444-555555555555'
const noop = () => {}

function account(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: USER, email: 'friend@test.local', isRegistered: true,
    paid: false, patron: false, displayName: 'Amigo FC', cloudEnabled: true, wakeAuth: noop, ...over,
  } as AuthValue
}
const patron = () => account({ paid: true, patron: true })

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

type Handlers = { onUpsell?: (surface: string) => void; onDailyRematches?: () => void }

function renderFinished(over: Partial<GameConfig>, auth: AuthValue = account(), handlers: Handlers = {}) {
  const { season, rng } = perfectSeason()
  const config: GameConfig = {
    league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
    encyclopedia: false, manager: false, stars: false, seed: SEED, paid: auth.paid, daily: DAILY, engineVersion: 7,
    ...over,
  }
  // A new config object on every render, as App hands one over after any of its own updates.
  const tree = () => createElement(AuthCtx.Provider, { value: auth }, createElement(Season, {
    season,
    config: { ...config, dailyRematch: config.dailyRematch ? { ...config.dailyRematch } : undefined },
    picks: [] as PickedPlayer[],
    teamName: config.teamName,
    encyclopedia: false,
    rng,
    dailyTrace: { v: 1 as const, f: '4-3-3', s: 'balanced' as const, a: config.dailyAttempt, u: 'A' as const, d: [] },
    storageScope: USER,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
    onUpsell: handlers.onUpsell ?? noop,
    onDailyRematches: handlers.onDailyRematches,
  }))
  const view = render(tree())
  return { view, config, rerender: () => view.rerender(tree()) }
}

const rematchRun = (auth?: AuthValue) => renderFinished({
  dailyReplay: 'rematch', dailyAttempt: DAILY_REPLAY_ATTEMPT, dailyRematch: { id: REMATCH_ID, rivalName: 'Fulano' },
}, auth)
const archiveRun = () => renderFinished({ dailyReplay: 'archive', dailyAttempt: DAILY_REPLAY_ATTEMPT }, patron())
const rankedRun = (auth?: AuthValue, handlers?: Handlers) => renderFinished({ dailyAttempt: 1 }, auth, handlers)

// The result of the run above, as the final paper computes it, and the row the server answers.
const RUN = { points: 3, wins: 1, draws: 0, losses: 0, goalDifference: 3, finalPosition: null, wonTitle: true }
const finishedRow = (theirs: Partial<typeof RUN> = {}) => ({
  id: REMATCH_ID, role: 'opponent', rival: { userKey: 'ab'.repeat(32), displayName: 'Fulano' }, dailyNumber: DAILY,
  challengeDate: '2026-11-12', status: 'finished', mine: RUN,
  theirs: { points: 72, wins: 23, draws: 3, losses: 12, goalDifference: 31, finalPosition: 2, wonTitle: false, ...theirs },
  createdAt: '2026-11-12T12:00:00Z', finishedAt: '2026-11-12T13:00:00Z',
})
const finishCalls = () => harness.rpc.mock.calls.filter((call) => call[0] === 'daily_rematch_finish')
/** Every call of a Daily function: the rematch RPCs and anything that would write a ranked score. */
const dailyCalls = () => harness.rpc.mock.calls.map((call) => call[0] as string).filter((name) => /daily/.test(name))
const paper = () => document.querySelector('.daily-rematch-final')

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
  harness.finish.mockReset().mockResolvedValue({ data: { ok: true, recorded: true, rematch: finishedRow() }, error: null })
  harness.rpc.mockReset().mockImplementation(async (name: string, args: unknown) =>
    name.startsWith('daily_rematch') ? harness.finish(name, args) : { data: null, error: null })
  gtag = vi.fn()
  ;(window as unknown as { gtag?: unknown }).gtag = gtag
  writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  cloudSignals = 0
  window.addEventListener(RECORDS_CHANGED, onRecordsChanged)
})

afterEach(() => {
  cleanup()
  window.removeEventListener(RECORDS_CHANGED, onRecordsChanged)
  vi.restoreAllMocks()
  delete (window as unknown as { gtag?: unknown }).gtag
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
  localStorage.clear()
  setLang('pt')
})

describe('the end of a rematch run', () => {
  it('sends the result of the run once to daily_rematch_finish, and never to the Daily ranking', async () => {
    const { rerender } = rematchRun()
    await waitFor(() => expect(finishCalls()).toHaveLength(1))
    expect(finishCalls()[0][1]).toEqual({
      p_id: REMATCH_ID, p_points: 3, p_wins: 1, p_draws: 0, p_losses: 0, p_goal_difference: 3,
      p_final_position: null, p_won_title: true,
    })
    await waitFor(() => expect(paper()?.textContent).toContain('revanche'))
    // The campaign screen renders again and again (a share, a theme, a resize): still one send.
    rerender()
    rerender()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(paper()?.textContent).toContain('revanche perdida')
    expect(finishCalls()).toHaveLength(1)
    // The only Daily function the paper called.
    expect(dailyCalls()).toEqual(['daily_rematch_finish'])
    expect(harness.submitWithRetry).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
    expect(pendingDailySubmissions(USER)).toEqual([])
  })

  it('writes no trophy, career record, attempt, perfect-day mark, streak or archive mark, and asks the cloud for nothing', async () => {
    const { config } = rematchRun()
    await waitFor(() => expect(finishCalls()).toHaveLength(1))
    await waitFor(() => expect(eventNames(gtag)).toContain('season_completed'))
    expect(loadRecords(USER)).toEqual([])
    expect(loadCareer(USER).campaigns).toBe(0)
    const group = groupForDaily(config.league, config.mode)
    const day = challengeDayFromNumber(DAILY)
    expect(dailyAttemptsToday(group, day, USER)).toBe(0)
    expect(dailyPerfectToday(group, day, USER)).toBe(false)
    expect(loadDailyPlayed(USER)).toEqual({})
    expect(loadDailyStreak(USER)).toEqual({ current: 0, best: 0, last: -1 })
    // The best-result key of the archive belongs to archive runs.
    expect(loadDailyArchiveResults(USER)).toEqual({})
    expect(localStorage.getItem(`38-0:daily-archive:user:${USER}`)).toBeNull()
    // The trophy room and the Daily counters tell the cloud layer to push with this event.
    expect(cloudSignals).toBe(0)
    // Nothing of the guest bucket either.
    expect(loadRecords(null)).toEqual([])
    expect(loadDailyPlayed(null)).toEqual({})
    expect(loadDailyArchiveResults(null)).toEqual({})
  })

  it('sends no Daily event: the campaign closes as a campaign, marked as a rematch', async () => {
    rematchRun()
    await waitFor(() => expect(eventNames(gtag)).toContain('daily_rematch_finished'))
    expect(eventNames(gtag)).toContain('season_completed')
    expect(eventNames(gtag)).not.toContain('daily_completed')
    expect(eventNames(gtag)).not.toContain('daily_challenge')
    expect(eventNames(gtag)).not.toContain('daily_archive_started')
    const finished = gtag.mock.calls.find((call) => call[1] === 'daily_rematch_finished')
    expect(finished?.[2]).toMatchObject({ daily_id: DAILY, outcome: 'lost' })
    // The Daily id rides on the rematch's own event only.
    for (const call of gtag.mock.calls) {
      if (call[1] !== 'daily_rematch_finished') expect(call[2]?.daily_id, String(call[1])).toBeUndefined()
    }
  })

  it.each([
    ['pt', '🤝 Revanche · #150 (12/11) · contra Fulano', 'Revanche entre amigos: não vale ranking, sequência nem troféu.',
      'Você 3 × 72 Fulano: revanche perdida', 'Fulano: 72 pts · 23V 3E 12D', /Desafio do Dia|todo mundo joga o mesmo hoje|Arquivo/],
    ['en', '🤝 Rematch · #150 (12/11) · vs Fulano', 'A rematch between friends: it counts for no ranking, streak or trophy.',
      'You 3 × 72 Fulano: rematch lost', 'Fulano: 72 pts · 23W 3D 12L', /Daily Challenge|everyone plays the same one today|archive/],
    ['es', '🤝 Revancha · #150 (12/11) · contra Fulano', 'Revancha entre amigos: no cuenta para ranking, racha ni trofeo.',
      'Tú 3 × 72 Fulano: revancha perdida', 'Fulano: 72 pts · 23G 3E 12P', /Desafío del Día|hoy todos juegan el mismo|Archivo/],
  ] as const)('says on the final paper that it is a rematch and who took it, in %s', async (lang, badge, note, outcome, theirs, otherCopy) => {
    setLang(lang)
    const { view } = rematchRun()
    expect(view.container.querySelector('.daily-result .dr-id')?.textContent).toBe(badge)
    expect(view.container.querySelector('.final-actions .challenge-hint')?.textContent).toBe(note)
    await waitFor(() => expect(paper()?.querySelector('strong')?.textContent).toBe(outcome))
    expect(paper()?.querySelector('strong')?.classList.contains('is-lost')).toBe(true)
    expect([...paper()!.querySelectorAll('p')].at(-1)?.textContent).toBe(theirs)
    const text = view.container.querySelector('.daily-result')!.textContent! + view.container.querySelector('.final-actions')!.textContent!
    expect(text).not.toMatch(otherCopy)
    // No line about a ranking submission that failed, and no entry to challenge a friend: the
    // run is the answer to one.
    expect(view.container.querySelector('.lineup-warning')).toBeNull()
    expect(view.container.querySelector('.daily-rematch-entry')).toBeNull()
  })

  it('names the winner from the two results the server holds', async () => {
    harness.finish.mockResolvedValue({ data: { ok: true, recorded: true, rematch: finishedRow({ points: 0, wins: 0, draws: 0, losses: 3, goalDifference: -5 }) }, error: null })
    rematchRun()
    await waitFor(() => expect(paper()?.querySelector('strong')?.textContent).toBe('Você 3 × 0 Fulano: revanche vencida'))
    expect(paper()?.querySelector('strong')?.classList.contains('is-won')).toBe(true)
  })

  it('keeps a retry button when the server did not answer, and sends the same result again', async () => {
    harness.finish.mockResolvedValueOnce({ data: null, error: { message: 'fetch failed' } })
    rematchRun()
    const retry = await screen.findByRole('button', { name: 'Tentar de novo' })
    expect(paper()?.getAttribute('role')).toBe('alert')
    expect(paper()?.textContent).toContain('Não foi possível enviar o resultado da revanche para Fulano.')
    expect(finishCalls()).toHaveLength(1)
    // Nothing was counted for a send that failed.
    expect(eventNames(gtag)).not.toContain('daily_rematch_finished')

    fireEvent.click(retry)
    await waitFor(() => expect(paper()?.querySelector('strong')?.textContent).toBe('Você 3 × 72 Fulano: revanche perdida'))
    expect(finishCalls()).toHaveLength(2)
    expect(finishCalls()[1][1]).toEqual(finishCalls()[0][1])
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    expect(harness.submitWithRetry).not.toHaveBeenCalled()
  })

  it('says a rematch is closed when the server refuses it, with nothing to retry', async () => {
    harness.finish.mockResolvedValue({ data: { ok: false, error: 'not-found' }, error: null })
    rematchRun()
    await waitFor(() => expect(paper()?.textContent).toBe('Esta revanche não está mais aberta.'))
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    expect(finishCalls()).toHaveLength(1)
  })

  it('answers a reload of the paper with the first result, and counts nothing twice', async () => {
    harness.finish.mockResolvedValue({ data: { ok: true, recorded: false, rematch: finishedRow() }, error: null })
    rematchRun()
    await waitFor(() => expect(paper()?.querySelector('strong')?.textContent).toBe('Você 3 × 72 Fulano: revanche perdida'))
    expect(eventNames(gtag)).not.toContain('daily_rematch_finished')
  })

  it('shares the run as a rematch, with the rival on the card and no Daily of today in the text', async () => {
    const { view } = rematchRun()
    await waitFor(() => expect(harness.buildHeadlineCard).toHaveBeenCalled())
    const card = harness.buildHeadlineCard.mock.calls.at(-1)![0] as HeadlineCard
    expect(card.dailyTag).toBe('REVANCHE · #150 (12/11) · CONTRA FULANO')

    fireEvent.click(view.container.querySelector<HTMLButtonElement>('.final-actions .share-primary')!)
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const text = writeText.mock.calls[0][0] as string
    expect(text.split('\n')[0]).toBe('38-0 — REVANCHE · #150 (12/11) · CONTRA FULANO · PREMIER LEAGUE')
    expect(text).toContain('Foi revanche entre amigos, sem ranking.')
    expect(text).not.toMatch(/Desafio do Dia #150|tenta me bater|treino/)
  })
})

describe('the end of an archive run, beside a rematch', () => {
  it('still keeps its best result, and sends nothing to a rematch', async () => {
    const { view } = archiveRun()
    await waitFor(() => expect(loadDailyArchiveResults(USER)[DAILY]).toBeTruthy())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(dailyCalls()).toEqual([])
    expect(view.container.querySelector('.daily-rematch-final')).toBeNull()
    expect(view.container.querySelector('.daily-rematch-entry')).toBeNull()
    expect(view.container.querySelector('.daily-result .dr-id')?.textContent).toBe('📚 Arquivo de Desafios · #150 (12/11)')
    const completed = gtag.mock.calls.find((call) => call[1] === 'season_completed')
    expect(completed).toBeTruthy()
  })
})

describe('the entry on the final paper of a ranked Daily', () => {
  it('takes a Patrono to the rematches screen, and the ranked run goes to the ranking as ever', async () => {
    const onDailyRematches = vi.fn()
    const { view } = rankedRun(patron(), { onDailyRematches })
    await waitFor(() => expect(harness.submitWithRetry).toHaveBeenCalledTimes(1))
    const entry = view.container.querySelector('.daily-rematch-entry')!
    expect(entry.querySelector('.patron-badge')).toBeNull()
    expect(entry.textContent).toBe('Revanche com um amigo →')
    fireEvent.click(screen.getByRole('button', { name: 'Revanche com um amigo →' }))
    expect(onDailyRematches).toHaveBeenCalledTimes(1)
    // A ranked Daily answers no rematch.
    expect(dailyCalls()).toEqual([])
    expect(view.container.querySelector('.daily-rematch-final')).toBeNull()
    expect(loadRecords(USER)).toHaveLength(1)
  })

  it.each([
    ['a free account', () => account()],
    ['a member', () => account({ paid: true })],
  ])('shows %s the perk locked: the PATRONO badge, one line and the call', async (_who, auth) => {
    const onUpsell = vi.fn()
    const onDailyRematches = vi.fn()
    const { view } = rankedRun(auth(), { onUpsell, onDailyRematches })
    const entry = view.container.querySelector<HTMLElement>('.daily-rematch-entry')!
    expect(entry.classList.contains('is-locked')).toBe(true)
    expect(entry.querySelector('.patron-badge')?.textContent).toBe('PATRONO')
    expect(entry.querySelector('p')?.textContent).toBe('PATRONOSó o Patrono desafia um amigo para a revanche do Desafio do Dia.')
    expect(screen.queryByRole('button', { name: /Revanche com um amigo/ })).toBeNull()
    // The final paper has a second Patrono call, of the headline card: this one is the entry's own.
    fireEvent.click(within(entry).getByRole('button', { name: 'Ver como ter' }))
    expect(onUpsell).toHaveBeenCalledWith('patron_daily_rematch_lock')
    expect(gtag.mock.calls.some((call) => call[1] === 'membership_cta_clicked'
      && call[2]?.surface === 'patron_daily_rematch_lock' && call[2]?.action === 'see_patron')).toBe(true)
    expect(onDailyRematches).not.toHaveBeenCalled()
  })

  it('shows nothing while the profile loads, so a Patrono never sees the lock', () => {
    const { view } = rankedRun(account({ paidResolved: false }), { onDailyRematches: vi.fn() })
    expect(view.container.querySelector('.daily-result')).toBeTruthy()
    expect(view.container.querySelector('.daily-rematch-entry')).toBeNull()
    expect(document.querySelector('.patron-badge')).toBeNull()
  })

  it.each([
    ['pt', 'Revanche com um amigo →', 'Só o Patrono desafia um amigo para a revanche do Desafio do Dia.'],
    ['en', 'Rematch with a friend →', 'Only a Patron challenges a friend to a Daily Challenge rematch.'],
    ['es', 'Revancha con un amigo →', 'Solo el Patrono reta a un amigo a la revancha del Desafío del Día.'],
  ] as const)('speaks %s', (lang, button, line) => {
    setLang(lang)
    rankedRun(patron(), { onDailyRematches: vi.fn() })
    expect(screen.getByRole('button', { name: button })).toBeTruthy()
    cleanup()
    rankedRun(account(), { onUpsell: vi.fn() })
    expect(document.querySelector('.daily-rematch-entry p')?.textContent).toContain(line)
  })
})
