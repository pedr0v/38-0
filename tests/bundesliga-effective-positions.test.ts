import { describe, expect, it } from 'vitest'
import { startDraftFlow, xiFromDraft } from '../src/gameFlow'
import { deriveMultiplayerDraftSeed, type MultiplayerPlayer, type MultiplayerRoom } from '../src/multiplayer'
import { autoCompleteMultiplayerDraft, type MultiplayerDraftTraceOp } from '../src/multiplayerDraft'
import { eligibleSlotsFor } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { bestXI } from '../src/engine/team'
import { loadCatalogPool } from '../src/catalogPools'
import { catalogPoolRef, roomCatalogPoolRef } from '../supabase/functions/_shared/catalogReplayPool'
import { BUNDESLIGA_POSITIONS_CATALOG_REVISION as E } from '../supabase/functions/_shared/catalogRevision'
import { verifyMultiplayerDraftTrace } from '../supabase/functions/_shared/engineBundle.entry'
import type { GameConfig } from '../src/screens/Home'

const A = 'v8-legacy'
const B = 'v8-league-positions'
const C = 'v8-bundesliga-history'
const bay = '2008-bayern-munich'
const bvb = '2016-borussia-dortmund'
const park = 'Park Joo-ho'
const genericBack = (pos: readonly string[]) => pos.length === 3 && ['ZAG', 'LE', 'LD'].every((slot) => pos.includes(slot))

function roomDraft(catalogRevision: string, seed: number, stars = false) {
  const config: GameConfig = {
    league: 'bundesliga', mode: 'roundRobin', style: 'balanced', teamName: 'XI', encyclopedia: false, manager: false,
    formationId: '4-3-3', stars, engineVersion: 8, catalogRevision,
    seed: deriveMultiplayerDraftSeed(seed, 1),
  }
  return startDraftFlow(config, false)
}

describe('Bundesliga positions in the effective room draft', () => {
  // These room seeds put Bayern first on each immutable pool (the pots differ).
  it.each([[A, 13], [C, 236], [E, 15]] as const)('offers Bayern 2007/08 with the revision-specific defenders on %s', async (revision, seed) => {
    const names = ['Lúcio', 'Daniel Van Buyten', 'Mats Hummels']
    const { draft } = await roomDraft(revision, seed)
    expect(draft?.current.id).toBe(bay)
    const defenders = names.map((name) => draft!.current.players.find((p) => p.name === name))
    const slots = defenders.map((p) => p && eligibleSlotsFor(p, draft!).map((i) => draft!.formation.slots[i].pos).sort())
    if (revision === A) {
      expect(defenders.map((p) => p?.pos)).toEqual(Array(3).fill(['ZAG', 'LD', 'LE']))
      expect(slots).toEqual(Array(3).fill(['LD', 'LE', 'ZAG', 'ZAG']))
    } else {
      expect(defenders.map((p) => p?.pos)).toEqual([['ZAG'], ['ZAG'], undefined])
      expect(slots).toEqual([['ZAG', 'ZAG'], ['ZAG', 'ZAG'], undefined])
      expect(draft!.current.players.filter((p) => genericBack(p.pos))).toEqual([])
    }
  })

  it('keeps the 41 club-seasons, removes the generic defence, and keeps reused squads unchanged', async () => {
    const [a, b, c, e] = await Promise.all([A, B, C, E].map((rev) => loadCatalogPool('bundesliga', false, 8, rev)))
    expect(a).toHaveLength(41)
    expect(e.map((squad) => squad.id)).toEqual(a.map((squad) => squad.id))
    expect(a.flatMap((s) => s.players).filter((p) => genericBack(p.pos))).toHaveLength(288)
    expect(e.flatMap((s) => s.players).filter((p) => genericBack(p.pos))).toHaveLength(0)
    expect(c.flatMap((s) => s.players).filter((p) => genericBack(p.pos))).toHaveLength(0)
    // E differs from the frozen B rosters in exactly two club-seasons: Bayern 2007/08 (positions)
    // and Dortmund 2015/16 (Park restored, see data-sources/bundesliga/e-roster-decisions.md).
    expect(e.filter((s, i) => JSON.stringify(s) !== JSON.stringify(b[i])).map((s) => s.id)).toEqual([bay, bvb])
    expect(e.filter((s) => s.id !== bay && s.id !== bvb)).toEqual(b.filter((s) => s.id !== bay && s.id !== bvb))
    const positions = (p: typeof b) => p.find((s) => s.id === bay)!.players
    expect(positions(e).map(({ name, overall }) => [name, overall])).toEqual(positions(b).map(({ name, overall }) => [name, overall]))
    expect(positions(e).find((p) => p.name === 'Daniel Van Buyten')?.pos).toEqual(['ZAG'])
    expect(positions(e).some((p) => p.name === 'Mats Hummels')).toBe(false)
    expect(positions(c)).toEqual(positions(b))
  })

  it('restores Park Joo-ho at left-back on Dortmund 2015/16 in E only, with his A rating', async () => {
    const [a, b, c, e] = await Promise.all([A, B, C, E].map((rev) => loadCatalogPool('bundesliga', false, 8, rev)))
    const target = (squads: typeof a) => squads.find(({ id }) => id === bvb)!
    const original = target(a).players.find(({ name }) => name === park)!
    // A is the report: the generic trio. B and C cut him on a wrong "no league appearance" note.
    expect(original.pos).toEqual(['ZAG', 'LD', 'LE'])
    expect(target(b).players.some(({ name }) => name === park)).toBe(false)
    expect(target(c)).toEqual(target(b))
    // E: the same player, rating and role as A, and only the dated left-back slot (no CB, no RB).
    expect(target(e).players.filter(({ name }) => name === park)).toEqual([{ ...original, pos: ['LE'] }])
    expect({ ...target(e), players: target(e).players.filter(({ name }) => name !== park) }).toEqual(target(b))
  })

  it('offers Park only as left-back in a real E room draft', async () => {
    let checked = false
    for (let seed = 1; seed <= 512 && !checked; seed++) {
      const { draft } = await roomDraft(E, seed)
      if (draft?.current.id !== bvb) continue
      const player = draft.current.players.find(({ name }) => name === park)
      expect(player, 'Park must be in the Dortmund 2015/16 offer').toBeDefined()
      expect(eligibleSlotsFor(player!, draft).map((i) => draft.formation.slots[i].pos)).toEqual(['LE'])
      expect(draft.current.players.filter((p) => genericBack(p.pos))).toEqual([])
      checked = true
    }
    expect(checked, 'no Dortmund 2015/16 offer in the tested seed range').toBe(true)
  })

  it('has a natural CPU XI for each owned squad and can field the dated Bayern XI', async () => {
    const e = await loadCatalogPool('bundesliga', false, 8, E)
    const owned = e.filter((s) => s.league === 'bundesliga')
    expect(owned).toHaveLength(32)
    for (const squad of owned) for (const formation of FORMATIONS) {
      const xi = bestXI(squad, formation, E)
      expect(new Set(xi.map((p) => p.player.name)).size, `${squad.id} ${formation.id}`).toBe(11)
      expect(xi.every(({ pos, player }) => squad.players.some((p) => p.name === player.name && p.overall === player.overall && p.pos.includes(pos))), squad.id).toBe(true)
    }
    const witness = ['Michael Rensing', 'Christian Lell', 'Martín Demichelis', 'Daniel Van Buyten', 'Philipp Lahm', 'Zé Roberto',
      'Mark van Bommel', 'Bastian Schweinsteiger', 'Franck Ribéry', 'Lukas Podolski', 'Miroslav Klose']
    const squad = e.find((s) => s.id === bay)!
    const formation = FORMATIONS.find((f) => f.id === '4-2-3-1')!
    expect(formation.slots.map((s, i) => squad.players.find((p) => p.name === witness[i])?.pos.includes(s.pos))).toEqual(Array(11).fill(true))
  })

  it.each([false, true])('verifies a complete E trace through the server replay (Stars: %s)', async (stars) => {
    const seed = 13
    const { draft } = await roomDraft(E, seed, stars)
    const ops: MultiplayerDraftTraceOp[] = []
    const xi = xiFromDraft(autoCompleteMultiplayerDraft(draft!, (op) => ops.push(op)))
    const room = { competition: 'bundesliga', league: 'bundesliga', mode: 'roundRobin', seed, engine_version: 8,
      settings: { catalogRevision: E, stars } } as MultiplayerRoom
    const player = { slot_number: 1, formation_id: '4-3-3' } as MultiplayerPlayer
    const pools = { 'bundesliga:base': await loadCatalogPool('bundesliga', false, 8, E) }
    expect(xi).toHaveLength(11)
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, { engineVersion: 8, pool: 'multi-bundesliga', pools }, ops.slice(0, 3)).status).toBe('match')
  })

  it('has a Bundesliga-only pin', async () => {
    const group = 'multi-bundesliga'
    const ref = catalogPoolRef(group, E)!
    expect(roomCatalogPoolRef(group, E, ref.contentHash)).toEqual(ref)
    expect(roomCatalogPoolRef(group, E, catalogPoolRef(group, A)!.contentHash)).toBeNull()
    expect(catalogPoolRef('multi-champions', E)).toBeNull()
    await expect(loadCatalogPool('champions', false, 8, E)).rejects.toThrow('catalog-pool-unavailable')
    await expect(loadCatalogPool('bundesliga', false, 7, E)).rejects.toThrow('catalog-pool-unavailable')
  })
})
