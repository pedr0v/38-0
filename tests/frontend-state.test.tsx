// @vitest-environment jsdom
import './dom-setup'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DialogOverlay } from '../src/components/DialogOverlay'
import {
  claimAnonymousTrophyRoom,
  loadCareer,
  loadRecords,
  saveRecord,
} from '../src/records'
import {
  claimAnonymousGameProgress,
  claimAnonymousDailyProgress,
  clearAnonymousGameClaimResult,
  clearDraftBehindSeason,
  clearDraftSnapshot,
  dailyAttemptsToday,
  dailyPerfectToday,
  loadDailyPlayed,
  loadDraftSnapshot,
  loadGame,
  loadMenuPrefs,
  recordDailyPlay,
  promoteDraftToGame,
  pendingAnonymousGameClaimResult,
  formatSaveTimestamp,
  reconcileDailyAttempts,
  saveDraftSnapshot,
  saveGame,
  saveSummary,
  type SaveData,
} from '../src/persistence'
import { commitDailyDraftStart, recordDailyPerfectForConfig } from '../src/dailyLifecycle'
import {
  challengeDayFromNumber,
  challengeDayIndex,
  challengeNumber,
  DAILY_DUEL_CUTOVER_DAY_INDEX,
} from '../src/engine/daily'
import type { GameConfig } from '../src/screens/Home'
import type { DraftState } from '../src/engine/draft'
import type { DailyChallengeTrace } from '../src/engine/dailyReplay'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32, rngState } from '../src/engine/rng'
import type { SeasonState } from '../src/engine/season'
import type { RosterPlayer } from '../src/engine/roster'
import { useSeasonAutosave } from '../src/seasonAutosave'
import {
  loadMultiplayerSession,
  loadMultiplayerSessions,
  saveMultiplayerSession,
} from '../src/multiplayerClient'
import { multiplayerCompetitionLabel } from '../src/multiplayer'
import { setLang } from '../src/i18n'
import { setActiveStorageUser, storageOwnerReadyForRender, type StorageScope } from '../src/storageScope'
import { acquireSingleFlight } from '../src/startGate'

const record = {
  teamName: 'Anonymous XI',
  mode: 'roundRobin',
  league: 'brasileirao',
  w: 1,
  d: 0,
  l: 0,
  outcome: 'CAMPEÃO',
  date: '2026-07-09',
}

beforeEach(() => {
  localStorage.clear()
  setActiveStorageUser(null)
  setLang('pt')
})

afterEach(() => {
  vi.useRealTimers()
  setActiveStorageUser(null)
  setLang('pt')
})

const dailySeasonConfig = (daily: number): GameConfig => ({
  league: 'english', mode: 'season', formationId: '4-3-3', style: 'balanced', teamName: 'XI',
  encyclopedia: false, manager: false, stars: false, daily,
})

const savedTeam = {
  id: 'user', name: 'Test XI', shortName: 'XI', colors: { primary: '#111111', secondary: '#eeeeee' },
  ratings: { def: 80, mid: 80, atk: 80, overall: 80 }, mods: { own: 1, opp: 1 }, form: 0, isUser: true,
}
const savedOpponent = { ...savedTeam, id: 'opponent', name: 'Opponent', shortName: 'OPP', isUser: false }
const savedXI = [{ pos: 'GOL' as const, name: 'Keeper', overall: 80 }]
const savedRoster: RosterPlayer[] = [{
  name: 'Keeper', pos: ['GOL'], overall: 80, club: 'Test', year: 2026, squadId: 'test-2026',
  yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
}]
const draftSquad = {
  id: 'draft-squad', year: 2026, club: 'Draft Club', shortName: 'DRF', title: 'Champion',
  titleType: 'guest' as const, colors: { primary: '#111111', secondary: '#eeeeee' }, curiosity: 'A test squad',
  players: [{
    name: 'Universal Player', pos: ['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA'] as const,
    overall: 80, facts: { role: 'titular' as const },
  }],
}
const validDraft = {
  formation: FORMATIONS[0], pots: [[draftSquad]], potPos: [0], potSchedule: new Array(11).fill(0),
  pot: 0, stars: true, current: draftSquad, rerolls: 3, rerollsTotal: 3, adGated: 0,
  picks: new Array(11).fill(null), skipped: [],
} as unknown as DraftState

const autosaveSeason = {
  id: 1, mode: 'season', league: 'english', teams: [savedTeam, savedOpponent], xiByTeam: [savedXI, savedXI], playerForm: {}, userIndex: 0,
  fixtures: [], seasonSchedule: [{ home: 0, away: 1, label: 'Premier League · 1ª rodada', table: true }], round: 0,
  table: [
    { team: 0, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 },
    { team: 1, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 },
  ],
  history: [], phase: 'league', goals: {}, assists: {},
} as SeasonState

function AutosaveHarness({
  formationId,
  lineup,
  scope,
  enabled,
}: {
  formationId: string
  lineup: (number | null)[]
  scope?: StorageScope
  enabled?: boolean
}) {
  useSeasonAutosave({
    season: autosaveSeason,
    config: { ...dailySeasonConfig(1), daily: undefined, manager: true },
    formationId,
    lineup,
    managerRoster: savedRoster,
    picks: [],
    storageScope: scope,
    enabled,
    broadcasting: false,
    isOver: false,
  })
  return null
}

// A campaign without a manager, drafted in 5-4-1: its eleven is laid out in the formation's slots.
const F541 = FORMATIONS.find((formation) => formation.id === '5-4-1')!
const xi541 = F541.slots.map((slot, index) => ({ pos: slot.pos, name: `Player ${index}`, overall: 80 }))
const trace541: DailyChallengeTrace = { v: 1, f: '5-4-1', s: 'balanced', a: 1, d: [['p', 0, 10]] }

function FanAutosaveHarness({ screenFormationId }: { screenFormationId: string }) {
  useSeasonAutosave({
    season: autosaveSeason,
    config: { ...dailySeasonConfig(5), formationId: '5-4-1' },
    // What the season screen holds for a campaign with no manager to pick a formation.
    formationId: screenFormationId,
    lineup: [],
    picks: [],
    rng: mulberry32(38),
    dailyTrace: trace541,
    broadcasting: false,
    isOver: false,
  })
  return null
}

describe('account-scoped local progress', () => {
  it('claims anonymous trophy progress once and never exposes it to another account', () => {
    saveRecord(record)
    claimAnonymousTrophyRoom('user-a')

    expect(loadRecords('user-a')).toHaveLength(1)
    expect(loadCareer('user-a').campaigns).toBe(1)
    expect(loadRecords(null)).toEqual([])
    expect(loadCareer('user-b').campaigns).toBe(0)
  })

  it('isolates Daily attempts and only transfers the fresh anonymous bucket', () => {
    recordDailyPlay('br', 100)
    claimAnonymousDailyProgress('user-a')

    setActiveStorageUser('user-a')
    expect(dailyAttemptsToday('br', 100)).toBe(1)
    setActiveStorageUser('user-b')
    expect(dailyAttemptsToday('br', 100)).toBe(0)
    expect(loadDailyPlayed(null)).toEqual({})
  })

  it('stores multiplayer bearer tokens only inside their owning account', () => {
    const a = { roomCode: 'ABC123', playerId: 'player-a', playerToken: 'token-a' }
    const b = { roomCode: 'ABC123', playerId: 'player-b', playerToken: 'token-b' }
    saveMultiplayerSession(a, 'user-a')
    saveMultiplayerSession(b, 'user-b')
    saveMultiplayerSession({ roomCode: 'UNOWNED', playerId: 'p', playerToken: 't' }, null)

    expect(loadMultiplayerSession('abc123', 'user-a')).toEqual(a)
    expect(loadMultiplayerSession('abc123', 'user-b')).toEqual(b)
    expect(loadMultiplayerSessions(null)).toEqual([])
  })

  it('keeps resumable drafts in the owning account bucket', () => {
    const configA = { ...dailySeasonConfig(1), daily: undefined, teamName: 'Draft A' }
    const configB = { ...configA, teamName: 'Draft B' }
    expect(saveDraftSnapshot({ config: configA, draft: validDraft, rosterDraft: null }, 'user-a')).toBe(true)
    expect(saveDraftSnapshot({ config: configB, draft: validDraft, rosterDraft: null }, 'user-b')).toBe(true)

    expect(loadDraftSnapshot('user-a')?.config.teamName).toBe('Draft A')
    expect(loadDraftSnapshot('user-b')?.config.teamName).toBe('Draft B')
    expect(loadDraftSnapshot(null)).toBeNull()
  })

  it('moves an anonymous progress bucket to an empty account without unmounting intent', () => {
    const config = { ...dailySeasonConfig(1), daily: undefined, teamName: 'Anonymous run' }
    const save: SaveData = {
      config, season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam, savedAt: 'now',
    }
    expect(saveGame(save, null)).toBe(true)
    expect(saveDraftSnapshot({ config, draft: validDraft, rosterDraft: null }, null)).toBe(true)

    expect(claimAnonymousGameProgress('user-a')).toEqual({
      userId: 'user-a', progressClaimed: true, progressConflict: false, safeToAdoptInMemory: true,
    })
    expect(pendingAnonymousGameClaimResult('user-a')?.progressClaimed).toBe(true)
    expect(loadGame('user-a')?.config.teamName).toBe('Anonymous run')
    expect(loadDraftSnapshot('user-a')?.config.teamName).toBe('Anonymous run')
    expect(loadGame(null)).toBeNull()
    expect(loadDraftSnapshot(null)).toBeNull()
    clearAnonymousGameClaimResult('user-a')
  })

  it('lets a newer anonymous draft win the conflict and parks the account run under :orphan', () => {
    const accountConfig = { ...dailySeasonConfig(1), daily: undefined, teamName: 'Account run' }
    const anonymousConfig = { ...accountConfig, teamName: 'Anonymous draft' }
    expect(saveGame({
      config: accountConfig, season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam, savedAt: 'now',
    }, 'user-a')).toBe(true)
    // Written after the account save, so the anonymous bucket carries the newer savedAtMs stamp.
    expect(saveDraftSnapshot({ config: anonymousConfig, draft: validDraft, rosterDraft: null }, null)).toBe(true)

    expect(claimAnonymousGameProgress('user-a')).toEqual({
      userId: 'user-a', progressClaimed: true, progressConflict: true, safeToAdoptInMemory: true,
    })
    expect(loadDraftSnapshot('user-a')?.config.teamName).toBe('Anonymous draft')
    expect(loadGame('user-a')).toBeNull() // buckets never mix: the losing account save is not visible
    expect(loadDraftSnapshot(null)).toBeNull()
    // The losing account run was parked, not deleted — it resurfaces once the slot is vacant again.
    expect(JSON.parse(localStorage.getItem('38-0:save:user:user-a:orphan')!).config.teamName).toBe('Account run')
    clearDraftSnapshot('user-a')
    expect(loadGame('user-a')?.config.teamName).toBe('Account run')
    expect(localStorage.getItem('38-0:save:user:user-a:orphan')).toBeNull()
    clearAnonymousGameClaimResult('user-a')
  })

  it('keeps a more recent account campaign authoritative and parks the older anonymous run', () => {
    const accountConfig = { ...dailySeasonConfig(1), daily: undefined, teamName: 'Account newest' }
    const anonymousConfig = { ...accountConfig, teamName: 'Anonymous oldest' }
    expect(saveGame({
      config: anonymousConfig, season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam,
      savedAt: 'old', savedAtMs: 1_000_000,
    }, null)).toBe(true)
    expect(saveGame({
      config: accountConfig, season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam,
      savedAt: 'new', savedAtMs: 2_000_000,
    }, 'user-a')).toBe(true)

    expect(claimAnonymousGameProgress('user-a')).toEqual({
      userId: 'user-a', progressClaimed: false, progressConflict: true, safeToAdoptInMemory: false,
    })
    expect(loadGame('user-a')?.config.teamName).toBe('Account newest')
    expect(loadGame(null)).toBeNull()
    expect(JSON.parse(localStorage.getItem('38-0:save:user:user-a:orphan')!).config.teamName).toBe('Anonymous oldest')
    clearAnonymousGameClaimResult('user-a')
  })

  it('does not adopt in-memory ownership when anonymous progress cannot be copied', () => {
    const config = { ...dailySeasonConfig(1), daily: undefined, teamName: 'Anonymous quota run' }
    expect(saveGame({
      config, season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam, savedAt: 'now',
    }, null)).toBe(true)
    const originalSetItem = localStorage.setItem.bind(localStorage)
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.includes(':user:user-a')) throw new DOMException('quota', 'QuotaExceededError')
      originalSetItem(key, value)
    })

    expect(claimAnonymousGameProgress('user-a')).toMatchObject({
      progressClaimed: false,
      progressConflict: false,
      safeToAdoptInMemory: false,
    })
    expect(loadGame(null)?.config.teamName).toBe('Anonymous quota run')
    expect(loadGame('user-a')).toBeNull()
    clearAnonymousGameClaimResult('user-a')
    setItem.mockRestore()
  })

  it('keeps only anonymous-to-account owner adoption mounted for the transition render', () => {
    expect(storageOwnerReadyForRender(true, null, 'user-a', true)).toBe(true)
    expect(storageOwnerReadyForRender(true, null, 'user-a', false)).toBe(false)
    expect(storageOwnerReadyForRender(true, 'user-a', 'user-b')).toBe(false)
    expect(storageOwnerReadyForRender(true, 'user-a', null)).toBe(false)
    expect(storageOwnerReadyForRender(false, null, null)).toBe(true)
    expect(storageOwnerReadyForRender(false, null, 'user-a', true)).toBe(true)
    expect(storageOwnerReadyForRender(false, 'user-a', 'user-b')).toBe(false)
    expect(storageOwnerReadyForRender(false, undefined, 'user-a')).toBe(false)
  })
})

describe('persisted payload validation', () => {
  it('formats save timestamps in the active language and re-localizes saved summaries', () => {
    const date = new Date(2026, 6, 16, 15, 4)
    const options: Intl.DateTimeFormatOptions = {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }

    for (const [language, locale] of [['pt', 'pt-BR'], ['en', 'en'], ['es', 'es']] as const) {
      setLang(language)
      expect(formatSaveTimestamp(date)).toBe(date.toLocaleString(locale, options))
    }

    setLang('en')
    expect(saveGame({
      config: { ...dailySeasonConfig(1), daily: undefined },
      season: autosaveSeason,
      picks: [],
      userXI: savedXI,
      userTeam: savedTeam,
      savedAt: 'legacy display value',
      savedAtMs: date.getTime(),
    })).toBe(true)
    expect(saveSummary()?.detail).toContain(date.toLocaleString('en', options))
    expect(saveSummary()?.detail).not.toContain('legacy display value')
  })

  it('rejects valid JSON with the wrong shape instead of crashing consumers', () => {
    localStorage.setItem('38-0:last-config', '{"league":"bogus","formationId":"9-9-9","modeByLeague":{"english":"copadobrasil","champions":"champions"}}')
    localStorage.setItem('38-0:draft-progress', '[]')
    localStorage.setItem('38-0:save', '{"season":null}')
    localStorage.setItem('38-0:daily-played', '{"br":{"day":20600,"count":1},"evil":{"day":20600,"count":1},"en":{"day":-2,"count":1},"wc":{"day":20600,"count":999999}}')
    localStorage.setItem('38-0:campanhas', '{}')

    expect(loadMenuPrefs()).toEqual({ modeByLeague: { champions: 'champions' } })
    expect(loadDraftSnapshot()).toBeNull()
    expect(loadGame()).toBeNull()
    expect(loadDailyPlayed()).toEqual({ br: { day: 20600, count: 1 } })
    expect(loadRecords()).toEqual([])
  })

  it('round-trips a structurally valid save and rejects corrupt nested season state', () => {
    const valid: SaveData = {
      config: { ...dailySeasonConfig(1), daily: undefined, manager: true }, season: autosaveSeason,
      roster: savedRoster, picks: [], userXI: savedXI, userTeam: savedTeam, lineup: [0], savedAt: 'now',
    }
    expect(saveGame(valid)).toBe(true)
    expect(loadGame()?.userTeam.name).toBe('Test XI')

    localStorage.setItem('38-0:save', JSON.stringify({
      ...valid,
      season: { ...valid.season, userIndex: 7, phase: 'hacked', xiByTeam: [] },
    }))
    expect(loadGame()).toBeNull()

    localStorage.setItem('38-0:save', JSON.stringify({
      ...valid,
      season: { ...valid.season, playoffs: { stage: 'final', leg: 1, ties: {}, seedOrder: [0] } },
    }))
    expect(loadGame()).toBeNull()

    localStorage.setItem('38-0:save', JSON.stringify({
      ...valid,
      season: { ...valid.season, phase: 'playoffs', playoffs: { stage: 'final', leg: 1, ties: [], seedOrder: [0, 1] } },
    }))
    expect(loadGame()).toBeNull()

    localStorage.setItem('38-0:save', JSON.stringify({
      ...valid,
      season: {
        ...valid.season,
        seasonSchedule: [{ ...valid.season.seasonSchedule![0], roundFixtures: [] }],
      },
    }))
    expect(loadGame()).toBeNull()

    localStorage.setItem('38-0:save', JSON.stringify({
      ...valid,
      season: { ...valid.season, round: valid.season.seasonSchedule!.length },
    }))
    expect(loadGame()).toBeNull()
  })

  it('checkpoints Daily trace and RNG state so a reload continues the verified stream', () => {
    const trace: DailyChallengeTrace = {
      v: 1, f: '4-3-3', s: 'balanced', a: 1,
      d: [['p', 0, 0]], w: [['p', 0, 0]],
    }
    const rng = mulberry32(38)
    rng()
    const checkpoint = rngState(rng)!
    const valid: SaveData = {
      config: dailySeasonConfig(5), season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam,
      worldCupDraft: validDraft, dailyTrace: trace, rngState: checkpoint, savedAt: 'now',
    }

    expect(saveGame(valid)).toBe(true)
    const restored = loadGame()
    expect(restored?.dailyTrace).toEqual(trace)
    expect(restored?.worldCupDraft?.potPos).toEqual([0])
    expect(restored?.rngState).toBe(checkpoint)
    expect(mulberry32(restored!.rngState!)()).toBe(rng())

    // Engine-upgrade grace: missing Daily continuity no longer bricks the run — it demotes to a
    // casual campaign (no daily identity, no trace) instead of returning null and losing progress.
    localStorage.setItem('38-0:save', JSON.stringify({ ...valid, dailyTrace: undefined }))
    const withoutTrace = loadGame()
    expect(withoutTrace).not.toBeNull()
    expect(withoutTrace?.config.daily).toBeUndefined()
    expect(withoutTrace?.dailyTrace).toBeUndefined()
    localStorage.setItem('38-0:save', JSON.stringify({ ...valid, rngState: undefined }))
    const withoutRng = loadGame()
    expect(withoutRng).not.toBeNull()
    expect(withoutRng?.config.daily).toBeUndefined()
    expect(withoutRng?.dailyTrace).toBeUndefined()
  })

  it('demotes a pre-checkpoint Daily save to a casual run instead of rejecting it', () => {
    // The engine-v1 shape: an in-progress Daily with no dailyTrace/rngState continuity at all.
    const legacy = {
      config: dailySeasonConfig(5), season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam,
      savedAt: 'v1',
    }
    localStorage.setItem('38-0:save', JSON.stringify(legacy))
    const restored = loadGame()
    expect(restored).not.toBeNull()
    expect(restored?.config.daily).toBeUndefined()
    expect(restored?.config.dailyAttempt).toBeUndefined()
    expect(restored?.dailyTrace).toBeUndefined()
    expect(restored?.season.teams[0].name).toBe('Test XI')

    // Real corruption is still rejected: a broken season is not the legacy-daily shape...
    localStorage.setItem('38-0:save', JSON.stringify({
      ...legacy,
      season: { ...autosaveSeason, userIndex: 7 },
    }))
    expect(loadGame()).toBeNull()
    // ...and neither is a PRESENT-but-invalid trace (only the missing-continuity shape demotes).
    localStorage.setItem('38-0:save', JSON.stringify({
      ...legacy,
      dailyTrace: { v: 1, f: '4-3-3', s: 'balanced', d: [['p', 0, 99]] },
    }))
    expect(loadGame()).toBeNull()
  })

  it('demotes a replay of the archive saved without its trace to a casual run too, as a save and as a draft', () => {
    // A replay keeps `daily` and adds `dailyReplay` (src/dailyReplayRun.ts). Without its trace it has
    // the legacy shape: the demotion takes the mark of the replay with the Daily identity, or the
    // config (a replay of no Daily) fails the validation and the run is lost.
    const replayConfig = { ...dailySeasonConfig(5), dailyAttempt: 99, dailyReplay: 'archive' as const }
    localStorage.setItem('38-0:save', JSON.stringify({
      config: replayConfig, season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam, savedAt: 'now',
    }))
    const save = loadGame()
    expect(save).not.toBeNull()
    expect(save?.config.daily).toBeUndefined()
    expect(save?.config.dailyAttempt).toBeUndefined()
    expect(save?.config.dailyReplay).toBeUndefined()
    expect(save?.dailyTrace).toBeUndefined()
    expect(save?.season.teams[0].name).toBe('Test XI')

    localStorage.setItem('38-0:draft-progress', JSON.stringify({ config: replayConfig, draft: validDraft, rosterDraft: null }))
    const draft = loadDraftSnapshot()
    expect(draft).not.toBeNull()
    expect(draft?.config.daily).toBeUndefined()
    expect(draft?.config.dailyReplay).toBeUndefined()
    expect(draft?.draft?.potPos).toEqual([0])
  })

  it('reads a Daily save back in the formation of its trace when its config says 4-3-3', () => {
    // What the season autosave wrote for every Daily in another formation: the trace is right, the
    // config says 4-3-3. Refusing it loses the Daily of the day on a reload.
    const written = {
      config: { ...dailySeasonConfig(5), formationId: '4-3-3' }, season: autosaveSeason, picks: [],
      userXI: xi541, userTeam: savedTeam, dailyTrace: trace541, rngState: 38, savedAt: 'now',
    }
    localStorage.setItem('38-0:save', JSON.stringify(written))
    const restored = loadGame()
    expect(restored?.config.formationId).toBe('5-4-1')
    expect(restored?.config.daily).toBe(5)
    expect(restored?.dailyTrace).toEqual(trace541)
    expect(restored?.rngState).toBe(38)
    expect(saveSummary()?.teamName).toBe('XI')

    // The rest of the trace is checked as before, in the formation it names.
    localStorage.setItem('38-0:save', JSON.stringify({ ...written, dailyTrace: { ...trace541, d: [['p', 0, 99]] } }))
    expect(loadGame()).toBeNull()
    localStorage.setItem('38-0:save', JSON.stringify({ ...written, dailyTrace: { ...trace541, s: 'reckless' } }))
    expect(loadGame()).toBeNull()
    // A trace that names no formation of the game is refused, as before.
    localStorage.setItem('38-0:save', JSON.stringify({ ...written, dailyTrace: { ...trace541, f: '9-9-9' } }))
    expect(loadGame()).toBeNull()
  })

  it('reads a campaign without a manager back in the formation of its eleven', () => {
    const casual = {
      config: { ...dailySeasonConfig(1), daily: undefined, formationId: '4-3-3' }, season: autosaveSeason, picks: [],
      userXI: xi541, userTeam: savedTeam, savedAt: 'now',
    }
    localStorage.setItem('38-0:save', JSON.stringify(casual))
    expect(loadGame()?.config.formationId).toBe('5-4-1')

    // An eleven that is laid out in no formation of the game leaves the config as it is.
    localStorage.setItem('38-0:save', JSON.stringify({ ...casual, userXI: savedXI }))
    expect(loadGame()?.config.formationId).toBe('4-3-3')

    // A manager picks the formation along the season: his config is the one that counts.
    localStorage.setItem('38-0:save', JSON.stringify({
      ...casual, config: { ...casual.config, manager: true, formationId: '4-4-2' }, roster: savedRoster, lineup: [0],
    }))
    expect(loadGame()?.config.formationId).toBe('4-4-2')
  })

  it('demotes a pre-checkpoint Daily draft snapshot to a casual draft', () => {
    const legacy = { config: dailySeasonConfig(5), draft: validDraft, rosterDraft: null }
    localStorage.setItem('38-0:draft-progress', JSON.stringify(legacy))
    const restored = loadDraftSnapshot()
    expect(restored).not.toBeNull()
    expect(restored?.config.daily).toBeUndefined()
    expect(restored?.config.dailyAttempt).toBeUndefined()
    expect(restored?.dailyTrace).toBeUndefined()
    expect(restored?.draft?.potPos).toEqual([0])

    // A corrupt draft body with the same missing-trace shape stays rejected.
    localStorage.setItem('38-0:draft-progress', JSON.stringify({ ...legacy, draft: { broken: true } }))
    expect(loadDraftSnapshot()).toBeNull()
  })

  it('keeps a Daily save and a Daily draft in progress whose trace has moves of a signed player', () => {
    // "Drag to swap" writes ['s', fromSlot, toSlot] to the trace of the draft (`d`) and of the World
    // Cup call-up (`w`). A check that did not know the op would drop the run on the next load.
    const trace: DailyChallengeTrace = {
      v: 1, f: '4-3-3', s: 'balanced', a: 1,
      d: [['p', 0, 2], ['s', 2, 3], ['r'], ['s', 3, 10]],
      w: [['p', 0, 0], ['s', 0, 10]],
    }
    const save: SaveData = {
      config: dailySeasonConfig(5), season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam,
      worldCupDraft: validDraft, dailyTrace: trace, rngState: rngState(mulberry32(38))!, savedAt: 'now',
    }
    expect(saveGame(save)).toBe(true)
    const restored = loadGame()
    expect(restored?.config.daily).toBe(5)
    expect(restored?.dailyTrace).toEqual(trace)

    // The snapshot of a draft in progress: no call-up yet.
    const draftTrace = { v: trace.v, f: trace.f, s: trace.s, a: trace.a, d: trace.d }
    expect(saveDraftSnapshot({ config: dailySeasonConfig(5), draft: validDraft, rosterDraft: null, dailyTrace: draftTrace })).toBe(true)
    const draftRestored = loadDraftSnapshot()
    expect(draftRestored?.config.daily).toBe(5)
    expect(draftRestored?.dailyTrace).toEqual(draftTrace)

    // A move is two slots of the formation: anything else is still a corrupt trace.
    for (const move of [['s', 0, 11], ['s', 11, 0], ['s', -1, 0], ['s', 0, 1.5], ['s', 0], ['s', 0, 1, 2], ['s', '0', 1]]) {
      localStorage.setItem('38-0:save', JSON.stringify({ ...save, dailyTrace: { ...trace, d: [['p', 0, 2], move] } }))
      expect(loadGame()).toBeNull()
      localStorage.setItem('38-0:save', JSON.stringify({ ...save, dailyTrace: { ...trace, w: [['p', 0, 0], move] } }))
      expect(loadGame()).toBeNull()
      localStorage.setItem('38-0:draft-progress', JSON.stringify({
        config: dailySeasonConfig(5), draft: validDraft, rosterDraft: null, dailyTrace: { ...draftTrace, d: [move] },
      }))
      expect(loadDraftSnapshot()).toBeNull()
    }
  })

  it('rejects an active group stage whose round is already past its fixture list', () => {
    const teams = [
      savedTeam,
      ...Array.from({ length: 3 }, (_, index) => ({
        ...savedOpponent,
        id: `opponent-${index + 1}`,
        name: `Opponent ${index + 1}`,
      })),
    ]
    const table = teams.map((_, team) => ({ team, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 }))
    const groupTable = teams.map((_, team) => ({ team, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 }))
    const groupSave: SaveData = {
      config: {
        league: 'selecoes', mode: 'worldcup', formationId: '4-3-3', style: 'balanced',
        teamName: 'Test XI', encyclopedia: false, manager: false, stars: false,
      },
      season: {
        id: 2,
        mode: 'worldcup',
        league: 'selecoes',
        teams,
        xiByTeam: teams.map(() => savedXI),
        playerForm: {},
        userIndex: 0,
        fixtures: [],
        round: 0,
        table,
        history: [],
        phase: 'league',
        goals: {},
        assists: {},
        groups: {
          groups: [{ teams: [0, 1, 2, 3], table: groupTable }],
          userGroup: 0,
          fixtures: [[{ home: 0, away: 1 }, { home: 2, away: 3 }]],
          round: 0,
        },
      },
      picks: [],
      userXI: savedXI,
      userTeam: savedTeam,
      savedAt: 'now',
    }

    expect(saveGame(groupSave)).toBe(true)
    expect(loadGame()).not.toBeNull()

    const playoffSave: SaveData = {
      ...groupSave,
      season: {
        ...groupSave.season,
        phase: 'playoffs',
        groups: { ...groupSave.season.groups!, round: 1 },
        playoffs: {
          stage: 'semifinals', leg: 1, seedOrder: [0, 1, 2, 3],
          ties: [{ a: 0, b: 1 }, { a: 2, b: 3 }],
        },
      },
    }
    expect(saveGame(playoffSave)).toBe(true)
    expect(loadGame()).not.toBeNull()

    localStorage.setItem('38-0:save', JSON.stringify({
      ...groupSave,
      season: { ...groupSave.season, groups: { ...groupSave.season.groups!, round: 1 } },
    }))
    expect(loadGame()).toBeNull()
  })

  it('requires complete draft indices and bounded Daily trace operations', () => {
    const config = { ...dailySeasonConfig(5), manager: false }
    const trace: DailyChallengeTrace = { v: 1, f: '4-3-3', s: 'balanced', d: [['p', 0, 0]] }
    expect(saveDraftSnapshot({ config, draft: validDraft, rosterDraft: null, dailyTrace: trace })).toBe(true)
    expect(loadDraftSnapshot()?.draft?.potPos).toEqual([0])

    const stored = JSON.parse(localStorage.getItem('38-0:draft-progress')!)
    delete stored.draft.potPos
    localStorage.setItem('38-0:draft-progress', JSON.stringify(stored))
    expect(loadDraftSnapshot()).toBeNull()

    stored.draft.potPos = [0]
    stored.dailyTrace.d = [['p', 0, 99]]
    localStorage.setItem('38-0:draft-progress', JSON.stringify(stored))
    expect(loadDraftSnapshot()).toBeNull()

    stored.dailyTrace.d = new Array(81).fill(['r'])
    localStorage.setItem('38-0:draft-progress', JSON.stringify(stored))
    expect(loadDraftSnapshot()).toBeNull()
  })

  it('reports a failed season write so callers keep the completed draft snapshot', () => {
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    expect(saveGame({} as SaveData)).toBe(false)
    setItem.mockRestore()
  })

  it('promotes a completed draft without a draft-plus-season quota peak', () => {
    const config = { ...dailySeasonConfig(1), daily: undefined, manager: false }
    expect(saveDraftSnapshot({ config, draft: validDraft, rosterDraft: null })).toBe(true)
    const save: SaveData = {
      config, season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam, savedAt: 'now',
    }
    const originalSetItem = localStorage.setItem.bind(localStorage)
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.includes('38-0:save') && localStorage.getItem('38-0:draft-progress')) {
        throw new DOMException('quota', 'QuotaExceededError')
      }
      originalSetItem(key, value)
    })

    expect(saveGame(save)).toBe(false)
    expect(promoteDraftToGame(save)).toBe(true)
    expect(loadDraftSnapshot()).toBeNull()
    expect(loadGame()?.userTeam.name).toBe('Test XI')
    setItem.mockRestore()
  })

  it('restores the completed draft bytes when promotion cannot write the season', () => {
    const config = { ...dailySeasonConfig(1), daily: undefined, manager: false }
    expect(saveDraftSnapshot({ config, draft: validDraft, rosterDraft: null })).toBe(true)
    const save: SaveData = {
      config, season: autosaveSeason, picks: [], userXI: savedXI, userTeam: savedTeam, savedAt: 'now',
    }
    const originalSetItem = localStorage.setItem.bind(localStorage)
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.includes('38-0:save')) throw new DOMException('quota', 'QuotaExceededError')
      originalSetItem(key, value)
    })

    expect(promoteDraftToGame(save)).toBe(false)
    expect(loadDraftSnapshot()?.draft?.potPos).toEqual([0])
    setItem.mockRestore()
  })

  describe('the draft behind a saved season', () => {
    const daily = dailySeasonConfig(1)
    const archive: GameConfig = { ...daily, dailyReplay: 'archive', dailyAttempt: 99 }
    const rematch: GameConfig = { ...archive, dailyReplay: 'rematch', dailyRematch: { id: 'rematch-1', rivalName: 'Rival' } }
    const ordinary: GameConfig = { ...daily, daily: undefined, dailyAttempt: undefined }
    const draftLeftAfter = (draft: GameConfig, season: GameConfig) => {
      const dailyTrace = draft.daily === undefined ? undefined : { v: 1 as const, f: '4-3-3', s: 'balanced' as const, a: draft.dailyAttempt, d: [] }
      expect(saveDraftSnapshot({ config: draft, draft: validDraft, rosterDraft: null, dailyTrace })).toBe(true)
      expect(loadDraftSnapshot()?.config.daily).toBe(draft.daily)
      clearDraftBehindSeason(season)
      return loadDraftSnapshot() !== null
    }

    it.each([
      ['ranked Daily', daily],
      ['archive replay', archive],
      ['rematch', rematch],
      ['ordinary game', ordinary],
    ])('is cleared when it is the one of that season: %s', (_what, config) => {
      expect(draftLeftAfter(config, { ...config })).toBe(false)
    })

    it.each([
      ['a ranked Daily behind an ordinary season', daily, ordinary],
      ['a ranked Daily behind the archive replay of its day', daily, archive],
      ['a ranked Daily behind the Daily of another day', daily, { ...daily, daily: 2 }],
      ['the second attempt behind the first', { ...daily, dailyAttempt: 2 }, daily],
      ['a rematch behind another rematch', rematch, { ...rematch, dailyRematch: { id: 'rematch-2', rivalName: 'Rival' } }],
    ])('stays when it is another Daily: %s', (_what, draft, season) => {
      expect(draftLeftAfter(draft, season)).toBe(true)
    })
  })
})

describe('Daily lifecycle commits', () => {
  it('admits only one start until the first asynchronous start releases its lock', () => {
    const lock = { current: false }
    const release = acquireSingleFlight(lock)
    expect(release).toBeTypeOf('function')
    expect(acquireSingleFlight(lock)).toBeNull()
    release!()
    expect(acquireSingleFlight(lock)).toBeTypeOf('function')
  })

  it('charges the encoded challenge day even when pool loading crosses rollover', () => {
    const config = dailySeasonConfig(2)
    const challengeDay = challengeDayFromNumber(config.daily!)
    vi.useFakeTimers()
    vi.setSystemTime(new Date((challengeDay + 1) * 24 * 3_600_000 + 4 * 3_600_000))

    expect(commitDailyDraftStart(config, {} as DraftState, null)?.group).toBe('season')
    expect(dailyAttemptsToday('season', challengeDay)).toBe(1)
    expect(dailyAttemptsToday('season', challengeDayIndex(Date.now()))).toBe(0)
  })

  it('persists a pending choice marker for a resumable post-cutover duel draft', () => {
    const config: GameConfig = {
      ...dailySeasonConfig(challengeNumber(DAILY_DUEL_CUTOVER_DAY_INDEX)),
      league: 'wc2026',
      mode: 'worldcup',
    }
    const trace = { v: 1 as const, f: '4-3-3', s: 'balanced' as const, a: 1, d: [] }

    expect(commitDailyDraftStart(config, validDraft, null, trace)).toMatchObject({ group: 'wc' })
    expect(trace).toMatchObject({ q: 1 })
    expect(loadDraftSnapshot()?.dailyTrace).toMatchObject({ q: 1 })
  })

  it('will not start a post-cutover duel without a resumable trace', () => {
    const config: GameConfig = {
      ...dailySeasonConfig(challengeNumber(DAILY_DUEL_CUTOVER_DAY_INDEX)),
      league: 'wc2026',
      mode: 'worldcup',
    }
    expect(() => commitDailyDraftStart(config, validDraft, null)).toThrow('daily-duel-trace-missing')
  })

  it('binds an asynchronous Daily commit to its captured account scope', () => {
    const config = dailySeasonConfig(2)
    const day = challengeDayFromNumber(config.daily!)
    setActiveStorageUser('user-b')

    expect(commitDailyDraftStart(config, validDraft, null, {
      v: 1, f: '4-3-3', s: 'balanced', a: 1, d: [],
    }, 'user-a')).toMatchObject({ group: 'season' })
    expect(dailyAttemptsToday('season', day, 'user-a')).toBe(1)
    expect(dailyAttemptsToday('season', day, 'user-b')).toBe(0)
    expect(loadDraftSnapshot('user-a')).not.toBeNull()
    expect(loadDraftSnapshot('user-b')).toBeNull()
  })

  it('does not consume an attempt when the resumable draft cannot be persisted', () => {
    const config = dailySeasonConfig(3)
    const day = challengeDayFromNumber(config.daily!)
    const originalSetItem = localStorage.setItem.bind(localStorage)
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.includes('draft-progress')) throw new DOMException('quota', 'QuotaExceededError')
      originalSetItem(key, value)
    })

    expect(() => commitDailyDraftStart(config, {} as DraftState, null)).toThrow('daily-draft-persistence-failed')
    expect(dailyAttemptsToday('season', day)).toBe(0)
    setItem.mockRestore()
  })

  it('discards the resumable Daily draft when its attempt charge cannot be persisted', () => {
    const config = dailySeasonConfig(3)
    const day = challengeDayFromNumber(config.daily!)
    const originalSetItem = localStorage.setItem.bind(localStorage)
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.includes('daily-played')) throw new DOMException('quota', 'QuotaExceededError')
      originalSetItem(key, value)
    })

    expect(() => commitDailyDraftStart(config, validDraft, null, {
      v: 1, f: '4-3-3', s: 'balanced', a: 1, d: [],
    })).toThrow('daily-attempt-persistence-failed')
    expect(loadDraftSnapshot()).toBeNull()
    expect(dailyAttemptsToday('season', day)).toBe(0)
    setItem.mockRestore()
  })

  it('records a perfect English or Brazilian Season in the shared season group', () => {
    const config = dailySeasonConfig(4)
    const day = challengeDayFromNumber(config.daily!)
    recordDailyPerfectForConfig(config)
    expect(dailyPerfectToday('season', day)).toBe(true)
    expect(dailyPerfectToday('en', day)).toBe(false)
  })

  it('never reconciles down while the matching Daily run is resumable', () => {
    const config = dailySeasonConfig(2)
    const day = challengeDayFromNumber(config.daily!)
    const trace = { v: 1 as const, f: '4-3-3', s: 'balanced' as const, a: 1, d: [] }
    expect(commitDailyDraftStart(config, validDraft, null, trace)).toMatchObject({ group: 'season' })

    reconcileDailyAttempts('season', day, 0)
    expect(dailyAttemptsToday('season', day)).toBe(1)

    expect(promoteDraftToGame({
      config,
      season: autosaveSeason,
      picks: [],
      userXI: savedXI,
      userTeam: savedTeam,
      dailyTrace: trace,
      rngState: 1,
      savedAt: 'now',
    })).toBe(true)
    reconcileDailyAttempts('season', day, 0)
    expect(dailyAttemptsToday('season', day)).toBe(1)
  })
})

describe('manager autosave', () => {
  it('persists formation and lineup changes for the next reload', async () => {
    expect(saveDraftSnapshot({
      config: { ...dailySeasonConfig(1), daily: undefined, manager: false },
      draft: validDraft,
      rosterDraft: null,
    })).toBe(true)
    const view = render(<AutosaveHarness formationId="4-3-3" lineup={[0]} />)
    await waitFor(() => expect(loadGame()?.config.formationId).toBe('4-3-3'))
    expect(loadDraftSnapshot()).toBeNull()

    view.rerender(<AutosaveHarness formationId="4-4-2" lineup={[null, 0]} />)
    await waitFor(() => {
      const restored = loadGame()
      expect(restored?.config.formationId).toBe('4-4-2')
      expect(restored?.lineup).toEqual([null, 0])
    })
  })

  it('keeps the formation of a campaign without a manager, so its Daily is read on the next reload', async () => {
    render(<FanAutosaveHarness screenFormationId="4-3-3" />)
    await waitFor(() => expect(localStorage.getItem('38-0:save')).toBeTruthy())
    const restored = loadGame()
    expect(restored?.config.formationId).toBe('5-4-1')
    expect(restored?.config.daily).toBe(5)
    expect(restored?.dailyTrace).toEqual(trace541)
    expect(JSON.parse(localStorage.getItem('38-0:save')!).config.formationId).toBe('5-4-1')
  })

  it('pins writes to the explicit owner while the active auth identity changes', async () => {
    setActiveStorageUser('user-b')
    render(<AutosaveHarness formationId="4-3-3" lineup={[0]} scope="user-a" />)

    await waitFor(() => expect(loadGame('user-a')?.config.formationId).toBe('4-3-3'))
    expect(loadGame('user-b')).toBeNull()
  })

  it('suppresses writes during the anonymous-to-account ownership handoff', async () => {
    setActiveStorageUser('user-a')
    render(<AutosaveHarness formationId="4-3-3" lineup={[0]} scope={null} enabled={false} />)

    await Promise.resolve()
    expect(loadGame(null)).toBeNull()
    expect(loadGame('user-a')).toBeNull()
  })
})

describe('localized multiplayer competition labels', () => {
  it('covers the World Cup variants in every supported language', () => {
    setLang('en')
    expect(multiplayerCompetitionLabel('worldcup')).toBe('World Cup · Classic')
    setLang('es')
    expect(multiplayerCompetitionLabel('worldcup2026')).toBe('Copa del Mundo · 2026')
    setLang('pt')
    expect(multiplayerCompetitionLabel('champions')).toBe('Champions League')
  })
})

describe('DialogOverlay', () => {
  it('announces itself, focuses its content, closes on Escape, and restores focus', () => {
    const close = vi.fn()
    const { rerender } = render(<button type="button">opener</button>)
    const opener = screen.getByRole('button', { name: 'opener' })
    opener.focus()
    rerender(
      <>
        <button type="button">opener</button>
        <DialogOverlay ariaLabel="Choose a player" onClose={close} panelClassName="panel">
          <button type="button">first choice</button>
        </DialogOverlay>
      </>,
    )
    expect(screen.getByRole('dialog', { name: 'Choose a player' }).getAttribute('aria-modal')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'first choice' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close).toHaveBeenCalledOnce()
    rerender(<button type="button">opener</button>)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'opener' }))
  })

  it('lets only the topmost nested dialog handle Escape', () => {
    const closeParent = vi.fn()
    const closeChild = vi.fn()
    const view = render(
      <DialogOverlay ariaLabel="Parent dialog" onClose={closeParent}>
        <button type="button">parent action</button>
        <DialogOverlay ariaLabel="Child dialog" onClose={closeChild}>
          <button type="button">child action</button>
        </DialogOverlay>
      </DialogOverlay>,
    )

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'child action' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(closeChild).toHaveBeenCalledOnce()
    expect(closeParent).not.toHaveBeenCalled()

    view.rerender(
      <DialogOverlay ariaLabel="Parent dialog" onClose={closeParent}>
        <button type="button">parent action</button>
      </DialogOverlay>,
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(closeParent).toHaveBeenCalledOnce()
  })
})

describe('daily attempts reconcile', () => {
  it('raises the local counter and lowers an idle counter to the server count', async () => {
    localStorage.clear()
    const { reconcileDailyAttempts, dailyAttemptsToday } = await import('../src/persistence')
    reconcileDailyAttempts('wc', 42, 2)
    expect(dailyAttemptsToday('wc', 42)).toBe(2)
    reconcileDailyAttempts('wc', 42, 1)
    expect(dailyAttemptsToday('wc', 42)).toBe(1)
    // A different day is untouched.
    expect(dailyAttemptsToday('wc', 41)).toBe(0)
    // Zero restores the remaining idle attempt; negative input stays invalid.
    reconcileDailyAttempts('wc', 42, 0)
    expect(dailyAttemptsToday('wc', 42)).toBe(0)
    reconcileDailyAttempts('br', 42, 0)
    expect(dailyAttemptsToday('br', 42)).toBe(0)
    reconcileDailyAttempts('br', 42, -1)
    expect(dailyAttemptsToday('br', 42)).toBe(0)
  })
})

describe('anonymous player name', () => {
  it('is deterministic per user id, unique across ids, and falls back to the base', async () => {
    const { anonymousPlayerName } = await import('../src/profileName')
    expect(anonymousPlayerName('user-abc', 'Jogador')).toBe(anonymousPlayerName('user-abc', 'Jogador'))
    expect(anonymousPlayerName('user-abc', 'Jogador')).not.toBe(anonymousPlayerName('user-xyz', 'Jogador'))
    expect(anonymousPlayerName('user-abc', 'Jogador')).toMatch(/^Jogador-[A-HJ-NP-Z2-9]{4}$/)
    expect(anonymousPlayerName(null, 'Player')).toBe('Player')
    expect(anonymousPlayerName('', 'Player')).toBe('Player')
  })
})
