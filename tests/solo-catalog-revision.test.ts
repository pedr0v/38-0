// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, expect, it, vi } from 'vitest'
import { LEGACY_CATALOG_REVISION } from '../supabase/functions/_shared/catalogRevision'
import { createCatalogPoolReader, type CatalogPoolLoader } from '../src/catalogPools'
import { dailyChallengeFor, dailyExtraChallengeFor, challengeDayIndex } from '../src/engine/daily'
import { eligibleSlotsFor, isDraftDone, pickPlayer } from '../src/engine/draft'
import { mulberry32 } from '../src/engine/rng'
import { loadPool } from '../src/data/squads'
import { createDailyChallengeTrace } from '../src/dailyLeaderboard'
import { preloadPoolForConfig, startDraftFlow } from '../src/gameFlow'
import { claimAnonymousGameProgress, clearAnonymousGameClaimResult, loadDraftSnapshot, loadGame, promoteDraftToGame, saveDraftSnapshot } from '../src/persistence'
import type { GameConfig } from '../src/screens/Home'

const solo: GameConfig = {
  league: 'bundesliga', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced',
  teamName: 'Meu XI', encyclopedia: false, manager: false, stars: false, engineVersion: 8, seed: 38,
}
const draftKey = '38-0:draft-progress'

beforeEach(() => localStorage.clear())

it('does not use the warm legacy pool for an explicit unknown revision or discard the saved deal', async () => {
  await loadPool(solo.league, false, 8)
  const started = await startDraftFlow(solo, false)
  const config = { ...solo, catalogRevision: 'unavailable-v8' }
  expect(saveDraftSnapshot({ config, draft: started.draft, rosterDraft: null }, null)).toBe(true)
  const saved = localStorage.getItem(draftKey)
  const restored = loadDraftSnapshot(null)!
  await expect(preloadPoolForConfig(restored.config)).rejects.toThrow('catalog-pool-unavailable')
  expect(localStorage.getItem(draftKey)).toBe(saved)
  expect(loadDraftSnapshot(null)?.config).toMatchObject({ catalogRevision: 'unavailable-v8' })
})

it.each([null, 7, 8])('restores a pre-pin draft (stored engine %s)', async (stored) => {
  const engineVersion = stored ?? 7
  const config = { ...solo, league: 'english' as const, engineVersion: stored ?? undefined }
  const { draft } = await startDraftFlow({ ...config, engineVersion }, false)
  expect(saveDraftSnapshot({ config, draft, rosterDraft: null }, null)).toBe(true)
  const resumed = loadDraftSnapshot(null)!
  expect(resumed.config.engineVersion).toBe(engineVersion)
  if (stored === 8) expect(resumed.config.catalogRevision).toBe(LEGACY_CATALOG_REVISION)
  else expect(resumed.config).not.toHaveProperty('catalogRevision')
  expect((await startDraftFlow(resumed.config, false)).draft?.current.id).toBe(draft?.current.id)
})

it('reads the pinned revision separately by pool shape and never substitutes a warm A', async () => {
  const a = await loadPool('english', false, 8)
  const fixture = a.slice(0, 2)
  const source = vi.fn<CatalogPoolLoader>(async (_league, isCup, _version, revision) =>
    !isCup && revision === 'v8-fixture-b' ? fixture : undefined)
  const reader = createCatalogPoolReader(source)
  expect(await reader.loadCatalogPool('english', false, 8, LEGACY_CATALOG_REVISION)).toEqual(a)
  expect(source).not.toHaveBeenCalled()
  await Promise.all([
    reader.loadCatalogPool('english', false, 8, 'v8-fixture-b'),
    reader.loadCatalogPool('english', false, 8, 'v8-fixture-b'),
  ])
  expect(source).toHaveBeenCalledTimes(1)
  expect(reader.getCatalogPool('english', false, 8, 'v8-fixture-b')).toBe(fixture)
  expect(reader.getCatalogPool('english', false, 8, LEGACY_CATALOG_REVISION)).toEqual(a)
  await expect(reader.loadCatalogPool('english', true, 8, 'v8-fixture-b')).rejects.toThrow('catalog-pool-unavailable')
  expect(() => reader.getCatalogPool('english', false, 8, 'other-v8')).toThrow('catalog-pool-unavailable')
})

it('promotes a serialized B draft and reconstructs opponents and subsequent draws on a cold reader', async () => {
  const revision = 'v8-fixture-b'
  const config: GameConfig = { ...solo, league: 'english', mode: 'season', catalogRevision: revision }
  const source = vi.fn<CatalogPoolLoader>(async (league, isCup, engineVersion, pin) => {
    if (pin !== revision) return undefined
    return (await loadPool(league, isCup, engineVersion)).map((squad) => ({ ...squad, id: `fixture-b-${squad.id}` }))
  })
  function coldReader() {
    vi.resetModules()
    vi.doMock('../src/catalogPools', async (importOriginal) => {
      const real = await importOriginal<typeof import('../src/catalogPools')>()
      return { ...real, ...real.createCatalogPoolReader(source) }
    })
    return import('../src/gameFlow')
  }
  try {
    let flow = await coldReader()
    let draft = (await flow.startDraftFlow(config, false)).draft!
    for (let guard = 0; !isDraftDone(draft) && guard < 11; guard++) {
      const player = draft.current.players.find((p) => eligibleSlotsFor(p, draft).length > 0)!
      draft = pickPlayer(draft, player, eligibleSlotsFor(player, draft)[0])
    }
    expect(isDraftDone(draft)).toBe(true)
    expect(draft.current.id).toMatch(/^fixture-b-/)
    const xi = flow.xiFromDraft(draft)
    const team = flow.buildUserTeam(config, xi)
    const { season: beforeReload } = await flow.buildSeasonFlow(config, team, xi)
    expect(saveDraftSnapshot({ config, draft, rosterDraft: null }, null)).toBe(true)

    source.mockClear()
    flow = await coldReader()
    const restored = loadDraftSnapshot(null)!
    expect(restored.config.catalogRevision).toBe(revision)
    expect(restored.draft?.picks).toEqual(draft.picks)
    const { season } = await flow.buildSeasonFlow(restored.config, team, xi)
    expect(source.mock.calls).toEqual(expect.arrayContaining([
      ['english', false, 8, revision], ['english', true, 8, revision],
      ['champions', false, 8, revision], ['wc2026', false, 8, revision],
    ]))
    const opponentIds = season.teams.filter((entry) => !entry.isUser).map((entry) => entry.id)
    expect(opponentIds).toEqual(beforeReload.teams.filter((entry) => !entry.isUser).map((entry) => entry.id))
    expect(opponentIds.every((id) => id.startsWith('fixture-b-'))).toBe(true)
    const legacy = await flow.buildSeasonFlow({ ...config, catalogRevision: LEGACY_CATALOG_REVISION }, team, xi)
    expect(legacy.season.teams.map((entry) => entry.id)).not.toEqual(season.teams.map((entry) => entry.id))
    expect(promoteDraftToGame({
      config: restored.config, season, picks: flow.pickedPlayersFromDraft(restored.draft!),
      userXI: xi, userTeam: team, savedAt: 'fixture',
    }, null)).toBe(true)
    expect(loadDraftSnapshot(null)).toBeNull()
    expect(loadGame(null)?.config.catalogRevision).toBe(revision)
    const owner = 'catalog-fixture-owner'
    expect(claimAnonymousGameProgress(owner).progressClaimed).toBe(true)
    clearAnonymousGameClaimResult(owner)
    const promoted = loadGame(owner)!
    expect(promoted.config.catalogRevision).toBe(revision)
    expect(promoted.season.teams.map((entry) => entry.id)).toEqual(season.teams.map((entry) => entry.id))
    expect((await flow.startMidSeasonDraftFlow(promoted.config, [], mulberry32(38))).current.id).toMatch(/^fixture-b-/)
    expect((await flow.startWorldCupDraftFlow(promoted.config, mulberry32(38))).current.id).toMatch(/^fixture-b-/)
  } finally {
    vi.doUnmock('../src/catalogPools')
    vi.resetModules()
  }
})

const day = challengeDayIndex(Date.parse('2026-12-05T15:00:00Z'))
it.each([
  ['main', dailyChallengeFor('en', day)],
  ['extra', dailyExtraChallengeFor(day)!],
] as const)('keeps the v8 Daily %s on A', async (slot, daily) => {
  const config: GameConfig = {
    ...solo, league: daily.league, mode: daily.mode, daily: daily.number, seed: daily.seed,
    dailySlot: slot === 'extra' ? 'x' : undefined, formationId: daily.formationId, dailyReplay: 'archive',
  }
  const trace = () => createDailyChallengeTrace({ formationId: config.formationId, style: config.style, attempt: 1, encyclopedia: config.encyclopedia })
  const historic = await startDraftFlow(config, false, trace(), null)
  const explicit = await startDraftFlow({ ...config, catalogRevision: LEGACY_CATALOG_REVISION }, false, trace(), null)
  expect(historic.draft?.current.id).toBe(explicit.draft?.current.id)
  expect(historic.draft?.dailyDuel).toBeDefined()
  await expect(preloadPoolForConfig({ ...config, catalogRevision: 'v8-fixture-b' })).rejects.toThrow('catalog-pool-unavailable')
})

it('does not use a noncanonical pin from a friend replay config', async () => {
  await expect(preloadPoolForConfig({ ...solo, challenge: true, catalogRevision: 'v8-fixture-b' }))
    .rejects.toThrow('catalog-pool-unavailable')
})
