import { beforeEach, describe, expect, it, vi } from 'vitest'
import { beginCareerSeasonDraft, createCareer, startCareerSeason } from '../src/career/create'
import { careerGameConfig } from '../src/career/calendar'
import { startCareerPlayerDraft } from '../src/career/careerDraft'
import { adoptAnonymousCareer, loadCareer, loadCareerDraft, loadCareerSeason, resumableCareerSeason, saveCareer, saveCareerDraft } from '../src/career/persistence'
import { clearCareerSeason, clearSave, loadGame, saveGame, type SaveData } from '../src/persistence'
import { buildSeasonFromConfig, buildUserTeam, drawRngForConfig } from '../src/engine/dailyReplay'
import { xiEntries } from '../src/engine/team'
import { setActiveStorageUser } from '../src/storageScope'
import { POOLS } from './harness'

const stored = new Map<string, string>()
beforeEach(() => {
  stored.clear()
  setActiveStorageUser(null)
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value) },
    removeItem: (key: string) => { stored.delete(key) },
  })
})

function fixture() {
  const career = startCareerSeason(beginCareerSeasonDraft(createCareer({ id: 'storage-career', managerName: 'Test Manager', clubName: 'Test FC', seed: 44 }), 44), 44)
  const config = careerGameConfig(career, 44)
  const xi = xiEntries(POOLS.brasileirao()[0])
  const userTeam = buildUserTeam(config, xi)
  const { season } = buildSeasonFromConfig(config, userTeam, xi, drawRngForConfig(config), null, { pool: (league) => POOLS[league]() })
  const save: SaveData = { config, season, userXI: xi, userTeam, picks: [], savedAt: 'test' }
  const regular = { ...save, config: { ...config, careerId: undefined, careerCompetition: undefined, careerResults: undefined, teamName: 'Regular FC' } }
  return { career, save, regular }
}

describe('independent Career checkpoints', () => {
  it('starts and advances a Career without overwriting a regular campaign', () => {
    const { career, save, regular } = fixture()
    saveGame(regular, null)
    const campaign = stored.get('38-0:save')
    saveCareer(career, null)
    saveGame(save, null)
    saveGame({ ...save, config: { ...save.config, teamName: 'Career after advancement' } }, null)
    expect(stored.get('38-0:save')).toBe(campaign)
    expect(loadGame(null)?.config.teamName).toBe('Regular FC')
    expect(loadCareerSeason(null)?.config.teamName).toBe('Career after advancement')
    clearCareerSeason(null)
    expect(loadGame(null)?.config.teamName).toBe('Regular FC')
  })

  it('validates competition results only in the Career checkpoint reader', () => {
    const { save } = fixture()
    saveGame(save, null)
    const key = '38-0:career-season:v1'
    const valid = stored.get(key)!
    stored.set('38-0:save', valid)
    expect(loadGame(null)).toBeNull()
    expect(loadCareerSeason(null)?.config).toMatchObject({ careerCompetition: 'league', careerResults: [] })

    const invalid = { ...save, config: { ...save.config, careerCompetition: 'domesticCup' } }
    stored.set(key, JSON.stringify(invalid))
    expect(loadCareerSeason(null)).toBeNull()
  })

  it('starts a regular campaign without replacing Career progress or allowing a reward replay', () => {
    const { career, save, regular } = fixture()
    saveCareer(career, null)
    saveGame(save, null)
    const checkpoint = stored.get('38-0:career-season:v1')
    saveGame(regular, null)
    clearSave(null)
    expect(stored.get('38-0:career-season:v1')).toBe(checkpoint)
    expect(resumableCareerSeason(career, null)?.config.careerId).toBe(career.id)
    const rewarded = { ...career, matchesPlayedInSeason: 1, finances: { ...career.finances, cash: career.finances.cash + 123_000 } }
    saveCareer(rewarded, null)
    expect(resumableCareerSeason(rewarded, null)).toBeNull()
    clearCareerSeason(null)
    expect(resumableCareerSeason(rewarded, null)).toBeNull()
    expect(loadCareer(null)).toEqual(rewarded)
  })

  it('adopts the Career, its draft and season together without mixing campaign slots', () => {
    const { career, save, regular } = fixture()
    saveCareer(career, null)
    saveCareerDraft(startCareerPlayerDraft(POOLS.brasileirao(), 44), null)
    saveGame(save, null)
    saveGame(regular, 'account-a')
    expect(adoptAnonymousCareer('account-a')).toBe(true)
    expect(loadCareer('account-a')).toEqual(career)
    expect(loadCareerSeason('account-a')?.config.careerId).toBe(career.id)
    expect(loadCareerDraft('account-a')?.seed).toBe(44)
    expect(loadGame('account-a')?.config.teamName).toBe('Regular FC')
    expect(loadCareer(null)).toBeNull()
    expect(loadCareerSeason(null)).toBeNull()
    expect(loadCareerDraft(null)).toBeNull()
  })

  it('preserves both Careers on a sign-in conflict and isolates account switches', () => {
    const { career, save } = fixture()
    saveCareer(career, null)
    saveGame(save, null)
    const existing = { ...career, id: 'account-career' }
    saveCareer(existing, 'account-a')
    expect(adoptAnonymousCareer('account-a')).toBe(false)
    expect(loadCareer(null)).toEqual(career)
    expect(loadCareer('account-a')).toEqual(existing)
    expect(loadCareerSeason('account-a')).toBeNull()
    expect(loadCareer('account-b')).toBeNull()
  })

  it('leaves all anonymous progress intact when an adoption write fails', () => {
    const { career, save } = fixture()
    saveCareer(career, null)
    saveGame(save, null)
    const before = new Map(stored)
    const write = localStorage.setItem
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.includes('career-season') && key.includes('user:')) throw new Error('storage full')
      write(key, value)
    })
    expect(adoptAnonymousCareer('account-a')).toBe(false)
    expect(stored).toEqual(before)
  })
})
