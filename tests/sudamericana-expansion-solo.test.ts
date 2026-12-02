// @vitest-environment jsdom
// A solo campaign of revision D (v8-sudamericana-expansion) keeps its pin from the start of the draft
// to the end of the season: the save carries it, a reload resumes the same deal, the promotion of the
// draft to a season draws the opponents from D's pool and gives the user D's rivalEdge. A campaign of
// A, or a save from before pins, stays on A. Daily slots and seed links never take a D pin.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GameConfig } from '../src/screens/Home'
import { buildSeasonFlow, buildUserTeam, preloadPoolForConfig, startDraftFlow, xiFromDraft } from '../src/gameFlow'
import { autoCompleteMultiplayerDraft } from '../src/multiplayerDraft'
import { loadDraftSnapshot, loadGame, promoteDraftToGame, saveDraftSnapshot } from '../src/persistence'
import { loadCatalogPool } from '../src/catalogPools'
import { createDailyChallengeTrace } from '../src/dailyLeaderboard'
import { replayDraftTraceOps } from '../src/multiplayerDraft'
import { challengeDayIndex, dailyChallengeFor, dailyExtraChallengeFor } from '../src/engine/daily'
import type { DraftState } from '../src/engine/draft'
import type { MultiplayerDraftTraceOp } from '../src/multiplayer'
import { LEGACY_CATALOG_REVISION as A, SUDAMERICANA_EXPANSION_CATALOG_REVISION as D } from '../supabase/functions/_shared/catalogRevision'

const base: GameConfig = {
  league: 'sudamericana', mode: 'sudamericana', formationId: '4-3-3', style: 'balanced',
  teamName: 'Meu XI', encyclopedia: false, manager: false, stars: false, engineVersion: 8, seed: 38,
}
const staged = new Set<string>()

beforeEach(async () => {
  localStorage.clear()
  const [a, d] = await Promise.all([loadCatalogPool('sudamericana', false, 8, A), loadCatalogPool('sudamericana', false, 8, D)])
  const published = new Set(a.map((squad) => squad.id))
  for (const squad of d) if (!published.has(squad.id)) staged.add(squad.id)
})

afterEach(() => localStorage.clear())

const deckIds = (draft: DraftState) => draft.pots.flat().map((squad) => squad.id)

function complete(draft: DraftState): { draft: DraftState; ops: MultiplayerDraftTraceOp[] } {
  const ops: MultiplayerDraftTraceOp[] = []
  return { draft: autoCompleteMultiplayerDraft(draft, (op) => ops.push(op)), ops }
}

describe('a solo Sudamericana campaign pinned to D', () => {
  it.each([false, true])('deals from D, resumes the same deal after a reload, and plays its season on D (stars=%s)', async (stars) => {
    const config = { ...base, stars, catalogRevision: D }
    const { draft } = await startDraftFlow(config, false)
    expect(draft!.catalogRevision).toBe(D)
    expect(deckIds(draft!).some((id) => staged.has(id))).toBe(true)

    // Save in the draft (3 picks), reload: the same deck, picks and next offer, still pinned to D.
    const partial = complete(draft!)
    const threeOps = partial.ops.slice(0, 3)
    const three = replayDraftTraceOps(draft!, threeOps, 'resume')
    expect(three.ok).toBe(true)
    if (!three.ok) return
    expect(saveDraftSnapshot({ config, draft: three.draft, rosterDraft: null }, null)).toBe(true)
    const restored = loadDraftSnapshot(null)!
    expect(restored.config.catalogRevision).toBe(D)
    expect(restored.draft!.catalogRevision).toBe(D)
    expect(restored.draft!.current.id).toBe(three.draft.current.id)
    expect(restored.draft!.picks).toEqual(three.draft.picks)
    expect(deckIds(restored.draft!)).toEqual(deckIds(three.draft))

    // A fresh deal of the same config (cold start of the same seed) is the same deck.
    const again = await startDraftFlow(config, false)
    expect(deckIds(again.draft!)).toEqual(deckIds(draft!))

    // Promotion draft -> season: opponents from D's pool, D's rivalEdge, and the pin kept in the save.
    const done = complete(restored.draft!).draft
    const xi = xiFromDraft(done)
    const team = buildUserTeam(restored.config, xi)
    expect(team.rivalEdge).toBe(stars ? 1.25 : 1.5)
    const { season } = await buildSeasonFlow(restored.config, team, xi)
    const dPool = new Set((await loadCatalogPool('sudamericana', false, 8, D)).map((squad) => squad.id))
    const rivals = season.teams.filter((entry) => !entry.isUser).map((entry) => entry.id)
    expect(rivals).toHaveLength(31)
    for (const id of rivals) expect(dPool.has(id), id).toBe(true)
    expect(promoteDraftToGame({
      config: restored.config, season, picks: [], userXI: xi, userTeam: team, savedAt: 'now',
    }, null)).toBe(true)
    expect(loadDraftSnapshot(null)).toBeNull()
    const game = loadGame(null)!
    expect(game.config.catalogRevision).toBe(D)
    expect(game.season.teams.map((entry) => entry.id)).toEqual(season.teams.map((entry) => entry.id))
  })

  it('keeps A for an A campaign and for a save from before pins, with the same seed', async () => {
    const onA = await startDraftFlow({ ...base, catalogRevision: A }, false)
    expect(deckIds(onA.draft!).some((id) => staged.has(id))).toBe(false)
    const onD = await startDraftFlow({ ...base, catalogRevision: D }, false)
    expect(deckIds(onD.draft!)).not.toEqual(deckIds(onA.draft!))
    // A v8 save without a pin is A when it is read back.
    const unpinned: GameConfig = { ...base }
    expect(unpinned.catalogRevision).toBeUndefined()
    expect(saveDraftSnapshot({ config: unpinned, draft: onA.draft, rosterDraft: null }, null)).toBe(true)
    expect(loadDraftSnapshot(null)!.config.catalogRevision).toBe(A)
    const team = buildUserTeam({ ...base, catalogRevision: A }, xiFromDraft(complete(onA.draft!).draft))
    expect(team.rivalEdge).toBe(2)
  })

  // A Daily slot and a seed replay are one deal for everyone, replayed on A (the server replays a
  // Daily on A's object). The guard is on the kind of game, not on its league: a pin other than A is
  // refused before a pool is read, a card is dealt or the attempt of the day is written.
  describe('never takes a D pin into a Daily slot or a seed replay', () => {
    const DAY = challengeDayIndex(Date.parse('2026-12-05T15:00:00Z'))
    const slotOfTheDay = (slot: 'main' | 'extra'): GameConfig => {
      const daily = slot === 'extra' ? dailyExtraChallengeFor(DAY)! : dailyChallengeFor('en', DAY)
      return {
        ...base, league: daily.league, mode: daily.mode, formationId: daily.formationId, style: daily.style, seed: daily.seed,
        stars: daily.stars, daily: daily.number, ...(slot === 'extra' ? { dailySlot: 'x' as const } : {}),
      }
    }

    it('refuses a seed replay of the Sudamericana pinned to D, and deals it on A', async () => {
      await expect(startDraftFlow({ ...base, catalogRevision: D, challenge: true }, false)).rejects.toThrow('catalog-pool-unavailable')
      const onA = await startDraftFlow({ ...base, catalogRevision: A, challenge: true }, false)
      expect(onA.draft!.catalogRevision).toBe(A)
      expect(deckIds(onA.draft!).some((id) => staged.has(id))).toBe(false)
      expect(localStorage.length).toBe(0)
    })

    // The two slots of a real day (the league of the agenda), and the same two slots as a Sudamericana
    // config: no Daily plays the Sudamericana today (DAILY_DUEL_POOLS_V2), and the refusal does not
    // depend on that.
    it.each(['main', 'extra'] as const)('refuses the %s Daily under a D pin, with nothing written', async (slot) => {
      const ofTheDay = slotOfTheDay(slot)
      expect(ofTheDay.league).not.toBe('sudamericana')
      for (const cfg of [ofTheDay, { ...ofTheDay, league: base.league, mode: base.mode }]) {
        await expect(startDraftFlow({ ...cfg, catalogRevision: D }, false), cfg.league).rejects.toThrow('catalog-pool-unavailable')
        await expect(preloadPoolForConfig({ ...cfg, catalogRevision: D }), cfg.league).rejects.toThrow('catalog-pool-unavailable')
        // No draft in progress and no attempt of the day: the refusal comes before the commit.
        expect(localStorage.length, cfg.league).toBe(0)
      }
    })

    it.each(['main', 'extra'] as const)('deals the %s Daily on A: pinned to A or without a pin, the same deal', async (slot) => {
      const cfg = slotOfTheDay(slot)
      const trace = () => createDailyChallengeTrace({ formationId: cfg.formationId, style: cfg.style, encyclopedia: cfg.encyclopedia })
      const pinned = await startDraftFlow({ ...cfg, catalogRevision: A }, false, trace())
      expect(pinned.draft!.catalogRevision).toBe(A)
      localStorage.clear()
      const unpinned = await startDraftFlow(cfg, false, trace())
      expect(deckIds(unpinned.draft!)).toEqual(deckIds(pinned.draft!))
      expect(unpinned.draft!.current.id).toBe(pinned.draft!.current.id)
      expect(deckIds(pinned.draft!).some((id) => staged.has(id))).toBe(false)
    })
  })
})
