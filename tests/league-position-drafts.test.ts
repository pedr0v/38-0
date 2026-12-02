import { describe, expect, it } from 'vitest'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { eligibleSlotsFor, isDraftDone, pickPlayer, potPicksFor, reroll, rerollBudget, startDraft } from '../src/engine/draft'
import { deriveMultiplayerDraftSeed, multiplayerCompetitionConfig } from '../src/multiplayer'
import { loadCatalogPool } from '../src/catalogPools'
import { POSITION_CATALOG_REVISION, POSITION_CATALOG_LEAGUES } from '../supabase/functions/_shared/catalogRevision'

const generic = new Set(['ZAG/LD/LE', 'VOL/MEI', 'CA/PD/PE'])

describe('effective v8-league-positions draft decks', () => {
  it.each(POSITION_CATALOG_LEAGUES)('%s completes each sampled solo and private-room formation without generic picks', async (league) => {
    const pool = await loadCatalogPool(league, false, 8, POSITION_CATALOG_REVISION)
    const { mode } = multiplayerCompetitionConfig(league)
    for (const f of FORMATIONS) for (const stars of [false, true]) for (const seed of [1, 11, 38, 289, 2026]) for (const surface of ['solo', 'room']) {
      const { total, adGated } = rerollBudget(false, true)
      let d = startDraft(pool, f, mulberry32(surface === 'solo' ? seed : deriveMultiplayerDraftSeed(seed, 1)), total, stars, potPicksFor(mode), adGated, 8, POSITION_CATALOG_REVISION)
      const offers = []
      while (!isDraftDone(d) && offers.length < 45) {
        offers.push(d.current.id)
        const options = d.current.players.filter(p => !generic.has(p.pos.join('/'))).flatMap(p => eligibleSlotsFor(p, d).map(slot => ({ p, slot })))
        const available = d.pots.flat().filter(s => !d.picks.some(p => p?.squadId === s.id))
        const depth = f.slots.map(s => available.reduce((n, q) => n + Number(q.players.some(p => p.pos.includes(s.pos) && !generic.has(p.pos.join('/')))), 0))
        options.sort((a, b) => depth[a.slot] - depth[b.slot] || a.p.pos.length - b.p.pos.length || b.p.overall - a.p.overall)
        if (options.length) d = pickPlayer(d, options[0].p, options[0].slot)
        else if (d.rerolls > 0) {
          const next = reroll(d)
          if (next === d || next.rerolls === d.rerolls) break
          d = next
        } else break
      }
      expect(d.picks.filter(Boolean), `${league}/${surface}/${seed}/${f.id}/stars=${stars}: ${offers.join(', ')}`).toHaveLength(11)
    }
  }, 20_000)
})
