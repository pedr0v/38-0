// @vitest-environment jsdom
//
// The client of the Daily rematch with a friend (src/dailyRematch.ts, migration 0231). The server
// owns every rule; the client asks, reads the answer without trusting its shape, says who took a
// finished rematch and builds the config of the replay run that answers one.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  client: true,
  trackEvent: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: async () => (state.client ? { rpc: state.rpc } : null),
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: state.trackEvent,
}))

import { dailyArchiveConfig, dailyReplayChallenge, loadDailyArchiveResults } from '../src/dailyArchive'
import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import {
  DAILY_REMATCH_LIMIT,
  createDailyRematch,
  dailyRematchConfig,
  dailyRematchErrorText,
  dailyRematchLimitText,
  dailyRematchLockText,
  dailyRematchNoScoreText,
  dailyRematchOutcome,
  dailyRematchOutcomeLine,
  dailyRematchResultLine,
  dailyRematchRivalName,
  dailyRematchShareText,
  dailyRematchWaitText,
  dailyRematchWaitsForRanked,
  declineDailyRematch,
  fetchDailyRematches,
  finishDailyRematch,
  parseDailyRematch,
  type DailyRematchError,
  type DailyRematchResult,
} from '../src/dailyRematch'
import {
  DAILY_REPLAY_ATTEMPT,
  dailyRematchRun,
  dailyReplayLabel,
  dailyReplayNote,
  isDailyReplay,
  isRankedDaily,
} from '../src/dailyReplayRun'
import { challengeDayIndex, dailyChallengeFor } from '../src/engine/daily'
import { getLang, setLang, type Lang } from '../src/i18n'
import { patronPerks } from '../src/membershipPerks'
import { PATRON_DAILY_REMATCH_SURFACE, isPatronCallSurface } from '../src/patronOffer'
import { loadDraftSnapshot, recordDailyPerfect, recordDailyPlay } from '../src/persistence'
import { posthogRule } from '../src/posthogEvents'
import { seasonShareText } from '../src/share'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const LANGS: Lang[] = ['pt', 'en', 'es']
const RIVAL_KEY = 'ab'.repeat(32)
const result = (over: Partial<DailyRematchResult> = {}): DailyRematchResult => ({
  points: 72, wins: 23, draws: 3, losses: 12, goalDifference: 31, finalPosition: 2, wonTitle: false, ...over,
})
/** A rematch as `daily_rematch_view` answers it. */
const row = (over: Record<string, unknown> = {}) => ({
  id: '11111111-2222-4333-8444-555555555555',
  role: 'opponent',
  rival: { userKey: RIVAL_KEY, displayName: 'Fulano' },
  dailyNumber: 158,
  challengeDate: '2026-11-20',
  status: 'pending',
  mine: null,
  theirs: result(),
  createdAt: '2026-11-20T15:00:00+00:00',
  finishedAt: null,
  ...over,
})
const finishedRow = (over: Record<string, unknown> = {}) => row({
  status: 'finished', mine: result({ points: 68, wins: 21, draws: 5, goalDifference: 20 }), finishedAt: '2026-11-20T18:00:00+00:00', ...over,
})

let original: Lang
beforeEach(() => {
  original = getLang()
  setLang('pt')
  state.client = true
  state.rpc.mockReset()
  state.trackEvent.mockReset()
  localStorage.clear()
})
afterEach(() => {
  setLang(original)
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('daily rematch · reading the server', () => {
  it('reads a rematch, and nothing malformed', () => {
    expect(parseDailyRematch(row())).toEqual(row())
    expect(parseDailyRematch(finishedRow())?.mine?.points).toBe(68)
    expect(parseDailyRematch(row({ role: 'challenger', mine: result(), theirs: null }))?.role).toBe('challenger')
    expect(parseDailyRematch(row({ rival: { userKey: RIVAL_KEY, displayName: null } }))?.rival.displayName).toBeNull()

    for (const broken of [
      null, 'x', [], {},
      row({ id: '' }), row({ role: 'owner' }), row({ status: 'open' }), row({ rival: null }),
      row({ rival: { userKey: '', displayName: 'x' } }), row({ rival: { userKey: RIVAL_KEY, displayName: 7 } }),
      row({ dailyNumber: 0 }), row({ dailyNumber: '158' }), row({ challengeDate: null }), row({ createdAt: 7 }),
      row({ theirs: { ...result(), points: '72' } }), row({ theirs: { ...result(), wonTitle: 'no' } }),
      row({ theirs: { ...result(), finalPosition: 'first' } }),
      // An opponent's row always carries the challenger's result; a finished one carries both.
      row({ theirs: null }), row({ status: 'finished' }), row({ role: 'challenger' }),
    ]) {
      expect(parseDailyRematch(broken), JSON.stringify(broken)).toBeNull()
    }
  })

  it('creates through daily_rematch_create, and counts a new rematch once', async () => {
    const created = row({ role: 'challenger', mine: result(), theirs: null })
    state.rpc.mockResolvedValueOnce({ data: { ok: true, created: true, rematch: created }, error: null })
    expect(await createDailyRematch(RIVAL_KEY, 158)).toEqual({ ok: true, created: true, rematch: created })
    expect(state.rpc).toHaveBeenCalledWith('daily_rematch_create', { p_opponent_key: RIVAL_KEY, p_daily_number: 158 })
    expect(state.trackEvent).toHaveBeenCalledTimes(1)
    expect(state.trackEvent).toHaveBeenCalledWith('daily_rematch_sent', { daily_id: 158 })

    // The same friend and Daily again: the server answers the row that exists, and no event goes.
    state.trackEvent.mockReset()
    state.rpc.mockResolvedValueOnce({ data: { ok: true, created: false, rematch: created }, error: null })
    expect(await createDailyRematch(RIVAL_KEY, 158)).toMatchObject({ ok: true, created: false })
    expect(state.trackEvent).not.toHaveBeenCalled()
  })

  it('finishes through daily_rematch_finish with the result of the run, and counts the first answer only', async () => {
    const mine = result({ points: 68, wins: 21, draws: 5, goalDifference: 20 })
    state.rpc.mockResolvedValueOnce({ data: { ok: true, recorded: true, rematch: finishedRow() }, error: null })
    const first = await finishDailyRematch('rematch-1', mine)
    expect(first).toMatchObject({ ok: true, recorded: true })
    expect(state.rpc).toHaveBeenCalledWith('daily_rematch_finish', {
      p_id: 'rematch-1', p_points: 68, p_wins: 21, p_draws: 5, p_losses: 12, p_goal_difference: 20,
      p_final_position: 2, p_won_title: false,
    })
    expect(state.trackEvent).toHaveBeenCalledTimes(1)
    expect(state.trackEvent).toHaveBeenCalledWith('daily_rematch_finished', { daily_id: 158, outcome: 'lost' })

    // A reload of the final paper: the first result stands on the server, and nothing is counted again.
    state.trackEvent.mockReset()
    state.rpc.mockResolvedValueOnce({ data: { ok: true, recorded: false, rematch: finishedRow() }, error: null })
    expect(await finishDailyRematch('rematch-1', result({ points: 99 }))).toMatchObject({ ok: true, recorded: false })
    expect(state.trackEvent).not.toHaveBeenCalled()
    // A cup has no table position: null goes to the server as null.
    state.rpc.mockResolvedValueOnce({ data: { ok: true, recorded: false, rematch: finishedRow() }, error: null })
    await finishDailyRematch('rematch-1', result({ finalPosition: null }))
    expect(state.rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_final_position: null })
  })

  it('declines and lists through their RPCs, and drops a row it cannot read', async () => {
    state.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null })
    expect(await declineDailyRematch('rematch-1')).toEqual({ ok: true })
    expect(state.rpc).toHaveBeenCalledWith('daily_rematch_decline', { p_id: 'rematch-1' })

    state.rpc.mockResolvedValueOnce({ data: { ok: true, rematches: [row(), { junk: true }, finishedRow({ id: 'other' })] }, error: null })
    const list = await fetchDailyRematches()
    expect(state.rpc).toHaveBeenLastCalledWith('daily_rematches_mine')
    expect(list.ok && list.rematches.map((rematch) => rematch.id)).toEqual([row().id, 'other'])
  })

  it('tells a refusal from a call the server never answered', async () => {
    for (const code of ['auth-required', 'patron-only', 'invalid-opponent', 'not-friends', 'invalid-day', 'no-score', 'limit'] as const) {
      state.rpc.mockResolvedValueOnce({ data: { ok: false, error: code }, error: null })
      expect(await createDailyRematch(RIVAL_KEY, 158)).toEqual({ ok: false, error: code })
    }
    for (const code of ['not-found', 'invalid-result'] as const) {
      state.rpc.mockResolvedValueOnce({ data: { ok: false, error: code }, error: null })
      expect(await finishDailyRematch('rematch-1', result())).toEqual({ ok: false, error: code })
    }
    state.rpc.mockResolvedValueOnce({ data: { ok: false, error: 'already-finished' }, error: null })
    expect(await declineDailyRematch('rematch-1')).toEqual({ ok: false, error: 'already-finished' })

    // An unknown refusal, an unreadable answer and a build without a backend: unavailable.
    state.rpc.mockResolvedValueOnce({ data: { ok: false, error: 'something-new' }, error: null })
    expect(await createDailyRematch(RIVAL_KEY, 158)).toEqual({ ok: false, error: 'unavailable' })
    state.rpc.mockResolvedValueOnce({ data: { ok: true, created: true, rematch: { junk: true } }, error: null })
    expect(await createDailyRematch(RIVAL_KEY, 158)).toEqual({ ok: false, error: 'unavailable' })
    state.rpc.mockResolvedValueOnce({ data: { ok: true, rematches: 'none' }, error: null })
    expect(await fetchDailyRematches()).toEqual({ ok: false, error: 'unavailable' })
    state.client = false
    expect(await finishDailyRematch('rematch-1', result())).toEqual({ ok: false, error: 'unavailable' })
    state.client = true

    // No answer at all: worth another try.
    state.rpc.mockResolvedValueOnce({ data: null, error: { message: 'fetch failed' } })
    expect(await finishDailyRematch('rematch-1', result())).toEqual({ ok: false, error: 'network' })
    state.rpc.mockRejectedValueOnce(new Error('offline'))
    expect(await fetchDailyRematches()).toEqual({ ok: false, error: 'network' })
    expect(state.trackEvent).not.toHaveBeenCalled()
  })

  it('calls the four RPCs the migration grants to a signed-in account, and no other', () => {
    const source = readFileSync(resolve(__dirname, '../src/dailyRematch.ts'), 'utf8')
    const called = [...source.matchAll(/\.rpc\('([a-z_]+)'/g)].map((match) => match[1]).sort()
    expect(called).toEqual(['daily_rematch_create', 'daily_rematch_decline', 'daily_rematch_finish', 'daily_rematches_mine'])
    const migration = readFileSync(resolve(__dirname, '../supabase/migrations/0231_daily_rematches.sql'), 'utf8')
    for (const name of called) {
      expect(migration).toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to authenticated, service_role;`))
    }
    // The dated twin stays with the server.
    expect(migration).toMatch(/grant execute on function public\.daily_rematch_create_at\([^)]*\) to service_role;/)
    expect(source).not.toContain('daily_rematch_create_at')
  })
})

describe('daily rematch · who took it', () => {
  it('compares points, then goal difference, then wins', () => {
    expect(dailyRematchOutcome(result({ points: 73 }), result())).toBe('won')
    expect(dailyRematchOutcome(result({ points: 71, goalDifference: 99, wins: 30 }), result())).toBe('lost')
    expect(dailyRematchOutcome(result({ goalDifference: 32 }), result())).toBe('won')
    expect(dailyRematchOutcome(result({ goalDifference: 30, wins: 30 }), result())).toBe('lost')
    expect(dailyRematchOutcome(result({ wins: 24 }), result())).toBe('won')
    expect(dailyRematchOutcome(result({ wins: 22 }), result())).toBe('lost')
    // Nothing else breaks a tie: the position and the title are told, not compared.
    expect(dailyRematchOutcome(result({ finalPosition: 1, wonTitle: true, losses: 0 }), result())).toBe('draw')
  })

  it.each([
    ['pt', 'Você 72 × 68 Fulano: revanche vencida', 'Você 68 × 72 Fulano: revanche perdida', 'Você 72 × 72 Fulano: revanche empatada',
      'Você 72 × 72 Fulano: revanche vencida no saldo de gols', 'Você 72 × 72 Fulano: revanche perdida no número de vitórias', '72 pts · 23V 3E 12D'],
    ['en', 'You 72 × 68 Fulano: rematch won', 'You 68 × 72 Fulano: rematch lost', 'You 72 × 72 Fulano: rematch drawn',
      'You 72 × 72 Fulano: rematch won on goal difference', 'You 72 × 72 Fulano: rematch lost on wins', '72 pts · 23W 3D 12L'],
    ['es', 'Tú 72 × 68 Fulano: revancha ganada', 'Tú 68 × 72 Fulano: revancha perdida', 'Tú 72 × 72 Fulano: revancha empatada',
      'Tú 72 × 72 Fulano: revancha ganada por diferencia de goles', 'Tú 72 × 72 Fulano: revancha perdida por número de victorias', '72 pts · 23G 3E 12P'],
  ] as const)('says it in %s', (lang, won, lost, draw, onGoals, onWins, line) => {
    setLang(lang)
    const low = result({ points: 68, wins: 21, draws: 5 })
    expect(dailyRematchOutcomeLine(result(), low, 'Fulano')).toBe(won)
    expect(dailyRematchOutcomeLine(low, result(), 'Fulano')).toBe(lost)
    expect(dailyRematchOutcomeLine(result(), result(), 'Fulano')).toBe(draw)
    expect(dailyRematchOutcomeLine(result({ goalDifference: 40 }), result(), 'Fulano')).toBe(onGoals)
    expect(dailyRematchOutcomeLine(result({ wins: 22, draws: 6 }), result(), 'Fulano')).toBe(onWins)
    expect(dailyRematchResultLine(result())).toBe(line)
  })

  it('names the rival by the nick, else by the start of the public key', () => {
    expect(dailyRematchRivalName({ rival: { userKey: RIVAL_KEY, displayName: 'Fulano' } })).toBe('Fulano')
    expect(dailyRematchRivalName({ rival: { userKey: RIVAL_KEY, displayName: null } })).toBe('abababab')
  })
})

describe('daily rematch · the replay run', () => {
  const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate('2026-11-19'))
  const rematch = { id: 'rematch-1', rival: { userKey: RIVAL_KEY, displayName: 'Fulano' } }

  it('starts the Daily of its day as a replay: the deal of the archive config, marked as a rematch', () => {
    const config = dailyRematchConfig(rematch, challenge, 'Test XI')
    expect(config).toEqual({
      ...dailyArchiveConfig(challenge, 'Test XI'),
      dailyReplay: 'rematch',
      dailyRematch: { id: 'rematch-1', rivalName: 'Fulano' },
    })
    expect(config).toMatchObject({ daily: challenge.number, seed: challenge.seed, dailyAttempt: DAILY_REPLAY_ATTEMPT })
    // Everything the app gates on "ranked Daily" holds for it: it is a replay.
    expect(isRankedDaily(config)).toBe(false)
    expect(isDailyReplay(config)).toBe(true)
    expect(dailyRematchRun(config)).toEqual({ id: 'rematch-1', rivalName: 'Fulano' })
    // An archive run and a ranked Daily answer no rematch, even with stray rematch data.
    expect(dailyRematchRun(dailyArchiveConfig(challenge, 'Test XI'))).toBeNull()
    expect(dailyRematchRun({ ...config, dailyReplay: 'archive' })).toBeNull()
    expect(dailyRematchRun({ ...config, dailyReplay: undefined })).toBeNull()
    expect(dailyRematchRun({ ...config, dailyRematch: undefined })).toBeNull()
    expect(dailyRematchRun({ ...config, dailyRematch: { id: '', rivalName: 'Fulano' } })).toBeNull()
    expect(dailyRematchRun(null)).toBeNull()
  })

  it('is saved and restored with its rematch, and never resumed without it', async () => {
    const { startDraftFlow } = await import('../src/gameFlow')
    const { createDailyChallengeTrace } = await import('../src/dailyLeaderboard')
    const { PREVIOUS_ENGINE_VERSION } = await import('../src/engine/engineVersion')
    const config = { ...dailyRematchConfig(rematch, challenge, 'Test XI'), engineVersion: PREVIOUS_ENGINE_VERSION }
    const trace = createDailyChallengeTrace({ formationId: config.formationId, style: config.style, attempt: config.dailyAttempt, encyclopedia: config.encyclopedia })
    await startDraftFlow(config, false, trace, 'friend-1')
    expect(loadDraftSnapshot('friend-1')?.config).toMatchObject({
      daily: challenge.number, dailyReplay: 'rematch', dailyRematch: { id: 'rematch-1', rivalName: 'Fulano' },
    })

    const key = '38-0:draft-progress:user:friend-1'
    const saved = JSON.parse(localStorage.getItem(key)!)
    const withConfig = (next: Record<string, unknown>) => localStorage.setItem(key, JSON.stringify({ ...saved, config: next }))
    // Without the row it answers the run could never send its result.
    const { dailyRematch: _dropped, ...withoutRematch } = saved.config
    void _dropped
    withConfig(withoutRematch)
    expect(loadDraftSnapshot('friend-1')).toBeNull()
    withConfig({ ...saved.config, dailyRematch: { id: '', rivalName: 'Fulano' } })
    expect(loadDraftSnapshot('friend-1')).toBeNull()
    withConfig({ ...saved.config, dailyRematch: { id: 'rematch-1' } })
    expect(loadDraftSnapshot('friend-1')).toBeNull()
    // Rematch data on a run that is not a rematch is not a save of this build.
    withConfig({ ...saved.config, dailyReplay: 'archive' })
    expect(loadDraftSnapshot('friend-1')).toBeNull()
    withConfig(saved.config)
    expect(loadDraftSnapshot('friend-1')?.config.dailyRematch).toEqual({ id: 'rematch-1', rivalName: 'Fulano' })
    // Starting it wrote nothing of an archive run or of a ranked Daily.
    expect(loadDailyArchiveResults('friend-1')).toEqual({})
  })

  it.each([
    ['pt', 'Revanche · #157 (19/11) · contra Fulano', 'Revanche entre amigos: não vale ranking, sequência nem troféu.'],
    ['en', 'Rematch · #157 (19/11) · vs Fulano', 'A rematch between friends: it counts for no ranking, streak or trophy.'],
    ['es', 'Revancha · #157 (19/11) · contra Fulano', 'Revancha entre amigos: no cuenta para ranking, racha ni trofeo.'],
  ] as const)('names itself and says it counts for nothing, in %s', (lang, label, note) => {
    setLang(lang)
    expect(dailyReplayLabel(157, { rivalName: 'Fulano' })).toBe(label)
    expect(dailyReplayNote({ rivalName: 'Fulano' })).toBe(note)
    // The archive keeps its own words.
    expect(dailyReplayLabel(157)).not.toBe(label)
    expect(dailyReplayLabel(157, null)).toBe(dailyReplayLabel(157))
    expect(dailyReplayNote(null)).toBe(dailyReplayNote())
    expect(dailyReplayNote()).not.toBe(note)
  })

  it.each([
    ['pt', '38-0 — REVANCHE · #157 (19/11) · CONTRA FULANO · EUROCOPA', 'Foi revanche entre amigos, sem ranking.'],
    ['en', '38-0 — REMATCH · #157 (19/11) · VS FULANO · EUROCOPA', 'That was a rematch between friends, no ranking.'],
    ['es', '38-0 — REVANCHA · #157 (19/11) · CONTRA FULANO · EUROCOPA', 'Fue revancha entre amigos, sin ranking.'],
  ] as const)('shares its result as a rematch, never as the Daily of today, in %s', (lang, head, cta) => {
    setLang(lang)
    const input = {
      brand: '38-0', competition: 'Eurocopa', manager: false, daily: 157, team: 'Test XI', headline: 'X',
      wins: 1, draws: 0, losses: 0, link: 'https://38zero.com.br/d/abc', site: '38zero.com.br',
    }
    const text = seasonShareText({ ...input, archive: true, rematchRival: 'Fulano' })
    expect(text.split('\n')[0]).toBe(head)
    expect(text).toContain(cta)
    expect(text).not.toMatch(/tenta me bater|try to beat me|intenta superarme|treino|practice|práctica/)
    // A rival's name alone changes nothing of a ranked or an archive share.
    expect(seasonShareText({ ...input, rematchRival: 'Fulano' })).toBe(seasonShareText(input))
    expect(seasonShareText({ ...input, archive: true })).not.toContain(cta)
  })
})

describe('daily rematch · no free practice of a Daily still open', () => {
  const NOW = Date.UTC(2026, 10, 20, 12)
  const today = dailyChallengeFor('br', challengeDayIndex(NOW))
  const yesterday = dailyChallengeFor('br', challengeDayIndex(NOW) - 1)

  it('waits while this account has a ranked attempt of today left on this device', () => {
    // Nothing played today: a free account has one attempt, a member two.
    expect(dailyRematchWaitsForRanked(today, false, 'friend-1', NOW)).toBe(true)
    expect(dailyRematchWaitsForRanked(today, true, 'friend-1', NOW)).toBe(true)

    recordDailyPlay(today.group, today.dayIndex, 'friend-1')
    expect(dailyRematchWaitsForRanked(today, false, 'friend-1', NOW)).toBe(false)
    // A member still has the second attempt.
    expect(dailyRematchWaitsForRanked(today, true, 'friend-1', NOW)).toBe(true)
    recordDailyPlay(today.group, today.dayIndex, 'friend-1')
    expect(dailyRematchWaitsForRanked(today, true, 'friend-1', NOW)).toBe(false)
    // The attempts are of the account that made them.
    expect(dailyRematchWaitsForRanked(today, false, 'friend-2', NOW)).toBe(true)
  })

  it('lets a perfect day through: the day is closed', () => {
    recordDailyPlay(today.group, today.dayIndex, 'member-1')
    recordDailyPerfect(today.group, today.dayIndex, 'member-1')
    expect(dailyRematchWaitsForRanked(today, true, 'member-1', NOW)).toBe(false)
  })

  it('never holds a rematch of a past day', () => {
    expect(dailyRematchWaitsForRanked(yesterday, false, 'friend-1', NOW)).toBe(false)
    expect(dailyRematchWaitsForRanked(yesterday, true, 'friend-1', NOW)).toBe(false)
  })

  it('has nothing to wait for on a Daily this account cannot play ranked', () => {
    // A full Season is the membership itself: a free account never plays that Daily ranked.
    const season = { ...today, league: 'brasileirao' as const, mode: 'season' as const, group: 'season' as const }
    expect(dailyRematchWaitsForRanked(season, false, 'friend-1', NOW)).toBe(false)
    expect(dailyRematchWaitsForRanked(season, true, 'friend-1', NOW)).toBe(true)
  })

  it('replays today and the past days this build still plays, never a future or an older day', () => {
    expect(dailyReplayChallenge(today.dayIndex, NOW)?.number).toBe(today.number)
    expect(dailyReplayChallenge(yesterday.dayIndex, NOW)?.number).toBe(yesterday.number)
    expect(dailyReplayChallenge(today.dayIndex + 1, NOW)).toBeNull()
    // #109 is the last Daily of the engine version this build no longer holds.
    expect(dailyReplayChallenge(dailyDuelDayIndexForDate('2026-10-03'), NOW)?.number).toBe(110)
    expect(dailyReplayChallenge(dailyDuelDayIndexForDate('2026-10-02'), NOW)).toBeNull()
  })
})

describe('daily rematch · words', () => {
  const ERRORS: DailyRematchError[] = [
    'auth-required', 'patron-only', 'invalid-opponent', 'not-friends', 'invalid-day', 'no-score', 'limit', 'not-found',
    'invalid-result', 'already-finished', 'network', 'unavailable',
  ]

  it('has a text for every refusal in the three languages', () => {
    const seen = new Map<Lang, Set<string>>()
    for (const lang of LANGS) {
      setLang(lang)
      seen.set(lang, new Set(ERRORS.map((error) => dailyRematchErrorText(error))))
      for (const error of ERRORS) expect(dailyRematchErrorText(error).length, `${lang} ${error}`).toBeGreaterThan(10)
    }
    // The languages differ: no text was left in Portuguese.
    for (const error of ERRORS) {
      const texts = LANGS.map((lang) => { setLang(lang); return dailyRematchErrorText(error) })
      expect(new Set(texts).size, error).toBe(3)
    }
  })

  it.each([
    ['pt', 'Jogue o Desafio de hoje para desafiar um amigo.', 'Só o Patrono desafia um amigo para a revanche do Desafio do Dia.', 'Jogue o seu Desafio de hoje primeiro'],
    ['en', "Play today's Challenge to challenge a friend.", 'Only a Patron challenges a friend to a Daily Challenge rematch.', "Play today's Challenge of your own first"],
    ['es', 'Juega el Desafío de hoy para retar a un amigo.', 'Solo el Patrono reta a un amigo a la revancha del Desafío del Día.', 'Juega primero tu Desafío de hoy'],
  ] as const)('speaks %s', (lang, noScore, lock, wait) => {
    setLang(lang)
    expect(dailyRematchErrorText('no-score')).toBe(noScore)
    expect(dailyRematchLockText()).toBe(lock)
    expect(dailyRematchErrorText('patron-only')).toBe(lock)
    expect(dailyRematchWaitText()).toBe(wait)
    const share = dailyRematchShareText(158, 'https://38zero.com.br/revanches')
    expect(share).toContain('#158')
    expect(share.endsWith('https://38zero.com.br/revanches')).toBe(true)
  })

  it('opens the plans page on the Patrono section, and is on the Patrono card', () => {
    expect(PATRON_DAILY_REMATCH_SURFACE).toBe('patron_daily_rematch_lock')
    expect(isPatronCallSurface(PATRON_DAILY_REMATCH_SURFACE)).toBe(true)
    const ids = patronPerks().map((perk) => perk.id)
    expect(ids[ids.indexOf('daily-archive') + 1]).toBe('daily-rematch')
    const text = (lang: Lang) => { setLang(lang); return patronPerks().find((perk) => perk.id === 'daily-rematch')?.text }
    expect(text('pt')).toBe('Revanche com um amigo: desafie um amigo no draft do seu Desafio do Dia, com o resultado só entre vocês')
    expect(text('en')).toBe('Rematch with a friend: challenge a friend on your Daily Challenge draft, with the result between the two of you')
    expect(text('es')).toBe('Revancha con un amigo: reta a un amigo en el draft de tu Desafío del Día, con el resultado solo entre ustedes')
  })

  it('sends its three events to PostHog as they are', () => {
    for (const name of ['daily_rematch_sent', 'daily_rematch_started', 'daily_rematch_finished'] as const) {
      expect(posthogRule(name)).toBe('same')
    }
  })
})

describe('daily rematch · the Dailies open to a rematch and the allowance', () => {
  beforeEach(() => { state.rpc.mockReset() })
  const days = [
    { dailyNumber: 163, challengeDate: '2026-11-25', hasScore: false, sent: 0 },
    { dailyNumber: 162, challengeDate: '2026-11-24', hasScore: true, sent: 10 },
  ]

  it('reads the open Dailies and the allowance the list answers', async () => {
    state.rpc.mockResolvedValueOnce({ data: { ok: true, rematches: [row()], days, limit: 7 }, error: null })
    expect(await fetchDailyRematches()).toMatchObject({ ok: true, days, limit: 7 })
  })

  it.each([
    ['none', undefined],
    ['an empty list', []],
    ['something that is not a list', { dailyNumber: 163 }],
    ['a day without its number', [{ ...days[0], dailyNumber: 0 }, days[1]]],
    ['a day without its date', [days[0], { ...days[1], challengeDate: null }]],
    ['a day that does not say whether there is a result', [{ ...days[0], hasScore: 'yes' }]],
    ['a day with a count that is not one', [{ ...days[0], sent: -1 }]],
    ['a day that is not an object', [days[0], 162]],
  ] as const)('reads %s as no word about the Dailies, and still lists the rematches', async (_what, value) => {
    state.rpc.mockResolvedValueOnce({ data: { ok: true, rematches: [row()], days: value, limit: 10 }, error: null })
    const list = await fetchDailyRematches()
    expect(list).toMatchObject({ ok: true, days: null, limit: 10 })
    expect(list.ok && list.rematches).toHaveLength(1)
  })

  it.each([undefined, null, 0, -3, 2.5, '10'])('keeps the allowance of this build when the answer says %s', async (limit) => {
    state.rpc.mockResolvedValueOnce({ data: { ok: true, rematches: [], days, limit }, error: null })
    expect(await fetchDailyRematches()).toMatchObject({ ok: true, limit: DAILY_REMATCH_LIMIT })
    expect(DAILY_REMATCH_LIMIT).toBe(10)
  })

  it.each([
    ['pt', 'Não dá para desafiar este amigo agora.', 'Você já enviou 10 revanches deste Desafio. Amanhã tem outro.', 'Não achamos um resultado seu no Desafio de ontem.'],
    ['en', 'You cannot challenge this friend right now.', 'You already sent 10 rematches of this Challenge. There is another one tomorrow.', "We found no result of yours in yesterday's Challenge."],
    ['es', 'No puedes retar a este amigo ahora.', 'Ya enviaste 10 revanchas de este Desafío. Mañana hay otro.', 'No encontramos un resultado tuyo en el Desafío de ayer.'],
  ] as const)('speaks %s', (lang, cannot, limit, yesterday) => {
    setLang(lang)
    // One sentence whatever the reason: not a friend, a friend who blocked this account, no such account.
    expect(dailyRematchErrorText('not-friends')).toBe(cannot)
    expect(dailyRematchErrorText('invalid-opponent')).toBe(cannot)
    expect(cannot).not.toMatch(/list|bloque|block/i)
    expect(dailyRematchErrorText('limit')).toBe(limit)
    expect(dailyRematchLimitText()).toBe(limit)
    expect(dailyRematchLimitText(4)).toBe(limit.replace('10', '4'))
    expect(dailyRematchNoScoreText(false)).toBe(yesterday)
    expect(dailyRematchNoScoreText(true)).toBe(dailyRematchErrorText('no-score'))
  })
})
