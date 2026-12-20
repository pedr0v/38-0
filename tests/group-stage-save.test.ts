// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startDraft } from '../src/engine/draft'
import { playPlayoffLeg, playGroupRound, type SeasonState } from '../src/engine/season'
import { modesForLeague, type League, type Mode } from '../src/engine/sim'
import type { Rng } from '../src/engine/rng'
import { mulberry32 } from '../src/engine/rng'
import { ALL_LEAGUES, usesGroupStage } from '../src/gameModes'
import { ARGENTINA_FORMAT, LEAGUES, LIGA_MX_FORMAT, MLS_FORMAT } from '../src/engine/leagues'
import {
  loadDraftSnapshot, loadGame, saveDraftSnapshot, saveGame, saveSummary, type SaveData,
} from '../src/persistence'
import { F433, POOLS, playLeaguePhaseRound, startSeason } from './harness'

// Same pool a real run of this league/format draws from (the cups add their lower divisions).
function poolKey(league: League, mode: Mode): string {
  if (mode === 'copadobrasil') return 'brasileiraoCup'
  if (mode === 'facup') return 'englishCup'
  return league
}

const PAIRS = ALL_LEAGUES.flatMap((league) => modesForLeague(league).map((mode) => ({ league, mode })))
const GROUP_PAIRS = PAIRS.filter(({ mode }) => usesGroupStage(mode))

function begin(league: League, mode: Mode): { s: SeasonState; rng: Rng } {
  const started = startSeason(mode, league, POOLS[poolKey(league, mode)](), 7, 0)
  if (!started) throw new Error(`could not draft an XI for ${league}/${mode}`)
  return started
}

function step(s: SeasonState, rng: Rng): void {
  if (s.phase === 'league') playLeaguePhaseRound(s, rng)
  else playPlayoffLeg(s, rng)
}

// The shape the season autosave writes (src/seasonAutosave.ts).
function saveOf(s: SeasonState): SaveData {
  return {
    config: {
      league: s.league, mode: s.mode, formationId: '4-3-3', style: 'balanced',
      teamName: 'Group XI', encyclopedia: false, manager: false, stars: false,
    },
    season: s,
    picks: [],
    userXI: s.xiByTeam[s.userIndex],
    userTeam: s.teams[s.userIndex],
    savedAt: 'now',
  }
}

describe('saved campaigns resume in every format', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  it('classifies exactly the formats whose createSeason opens a group stage', () => {
    for (const { league, mode } of PAIRS) {
      const { s } = begin(league, mode)
      expect({ league, mode, groups: s.groups !== undefined }).toEqual({ league, mode, groups: usesGroupStage(mode) })
    }
    expect(GROUP_PAIRS.map(({ mode }) => mode)).toEqual(expect.arrayContaining(['worldcup', 'euro', 'copaamerica', 'clubworldcup', 'libertadores']))
  })

  it.each(GROUP_PAIRS)('resumes $league/$mode mid group stage on the right matchday', ({ league, mode }) => {
    const { s, rng } = begin(league, mode)
    playGroupRound(s, rng)
    playGroupRound(s, rng)
    expect(s.phase).toBe('league')
    expect(s.groups!.round).toBe(2)

    expect(saveGame(saveOf(s))).toBe(true)
    expect(saveSummary()).toMatchObject({ teamName: 'Group XI' })
    expect(saveSummary()!.detail).toContain('2')

    const restored = loadGame()
    expect(restored).not.toBeNull()
    const season = restored!.season
    expect(season.mode).toBe(mode)
    expect(season.phase).toBe('league')
    expect(season.history).toHaveLength(2)
    expect(season.groups!.round).toBe(2)

    // The restored campaign carries on from matchday 3.
    playGroupRound(season, mulberry32(11))
    expect(season.history).toHaveLength(3)
    expect(season.groups!.round).toBe(3)
  })

  it.each(PAIRS.filter(({ mode }) => !usesGroupStage(mode)))('still resumes $league/$mode after one match', ({ league, mode }) => {
    const { s, rng } = begin(league, mode)
    step(s, rng)
    expect(s.history.length).toBeGreaterThan(0)
    expect(saveGame(saveOf(s))).toBe(true)
    expect(saveSummary()).not.toBeNull()
    expect(loadGame()?.season.history).toHaveLength(s.history.length)
  })

  // A regular phase + knockout format (src/engine/leagues.ts): the season carries its format and,
  // with two zones, the zone draw. No league row has one yet, so a row is lent one here.
  it.each([
    { name: 'Liga MX', format: LIGA_MX_FORMAT },
    { name: 'MLS', format: MLS_FORMAT },
    { name: 'Argentina', format: ARGENTINA_FORMAT },
  ])('resumes a $name regular phase with its format and zones', ({ format }) => {
    LEAGUES.brasileirao.regularPhase = format
    try {
      const { s, rng } = begin('brasileirao', 'knockout2002')
      step(s, rng)
      step(s, rng)
      expect(saveGame(saveOf(s))).toBe(true)
      const season = loadGame()!.season
      expect(season.regularPhase).toEqual(format)
      expect(season.zones).toEqual(s.zones)
      expect(season.zones === undefined).toBe(format.zones === 1)
      expect(season.history).toHaveLength(2)
      step(season, mulberry32(11))
      expect(season.history).toHaveLength(3)

      // A save whose format or zones cannot be played is refused instead of opening a broken table.
      const refused = (change: Partial<SeasonState>): boolean => {
        saveGame(saveOf({ ...s, ...change }))
        return loadGame() === null
      }
      expect(refused({ regularPhase: { ...format, teams: format.teams + 2 } })).toBe(true)
      expect(refused({ regularPhase: { ...format, qualifiersPerZone: 5 } })).toBe(true)
      expect(refused({ zones: [[0, 1], [2, 3]] })).toBe(true)
      if (s.zones) {
        expect(refused({ zones: undefined })).toBe(true)
        expect(refused({ zones: [s.zones[1], s.zones[0]] })).toBe(true) // the user is not in zone 0
        expect(refused({ zones: [s.zones[0], s.zones[0]] })).toBe(true)
      }
      expect(refused({})).toBe(false)
    } finally {
      delete LEAGUES.brasileirao.regularPhase
    }
    // Zones without a format are not a season the engine creates.
    const plain = begin('brasileirao', 'knockout2002').s
    step(plain, mulberry32(5))
    expect(plain.regularPhase).toBeUndefined()
    saveGame(saveOf({ ...plain, zones: [[0], [1]] }))
    expect(loadGame()).toBeNull()
    saveGame(saveOf(plain))
    expect(loadGame()).not.toBeNull()
  })

  // A save edited out of shape where the reader looks for the user's own group, round or calendar
  // fixture reads as no save, never as an exception.
  it('reads a malformed group, round or calendar fixture as no save', () => {
    const loadEdited = (s: SeasonState, edit: (season: Record<string, unknown>) => void): SaveData | null => {
      localStorage.clear()
      expect(saveGame(saveOf(s))).toBe(true)
      const key = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
        .find((name) => name !== null && localStorage.getItem(name)?.includes('"season"'))
      if (!key) throw new Error('no season save written')
      const stored = JSON.parse(localStorage.getItem(key) ?? '') as { season: Record<string, unknown> }
      edit(stored.season)
      localStorage.setItem(key, JSON.stringify(stored))
      return loadGame()
    }
    const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

    const { league, mode } = GROUP_PAIRS[0]
    const group = begin(league, mode).s
    expect(loadEdited(group, () => {})).not.toBeNull()
    const userGroup = group.groups!.userGroup
    expect(loadEdited(group, (season) => {
      const groups = season.groups as Record<string, unknown>
      groups.groups = listOf(groups.groups).map((entry, i) => (i === userGroup ? 'group' : entry))
    })).toBeNull()
    expect(loadEdited(group, (season) => {
      const groups = season.groups as Record<string, unknown>
      groups.fixtures = listOf(groups.fixtures).map(() => [null])
    })).toBeNull()

    const knockout = begin('brasileirao', 'knockout2002').s
    expect(knockout.phase).toBe('league')
    expect(loadEdited(knockout, () => {})).not.toBeNull()
    expect(loadEdited(knockout, (season) => {
      season.fixtures = listOf(season.fixtures).map((round, i) => (i === season.round ? { home: 0 } : round))
    })).toBeNull()

    const calendar = begin('brasileirao', 'season').s
    expect(calendar.seasonSchedule?.length).toBeGreaterThan(0)
    expect(loadEdited(calendar, () => {})).not.toBeNull()
    expect(loadEdited(calendar, (season) => {
      season.seasonSchedule = listOf(season.seasonSchedule).map((fixture) => ({
        ...(fixture as Record<string, unknown>), roundFixtures: [{ home: 'x', away: 'y' }],
      }))
    })).toBeNull()
  })

  it.each(PAIRS)('restores a $league/$mode draft in progress', ({ league, mode }) => {
    const draft = startDraft(POOLS[poolKey(league, mode)](), F433, mulberry32(3), 0, false)
    expect(saveDraftSnapshot({
      config: {
        league, mode, formationId: '4-3-3', style: 'balanced',
        teamName: 'Draft XI', encyclopedia: false, manager: false, stars: false,
      },
      draft,
      rosterDraft: null,
    })).toBe(true)
    expect(loadDraftSnapshot()?.config).toMatchObject({ league, mode })
  })
})
