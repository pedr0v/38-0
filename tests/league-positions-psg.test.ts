import { expect, it } from 'vitest'
import { loadCatalogPool } from '../src/catalogPools'
import { eligibleSlotsFor, pickPlayer, startDraft } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { LEGACY_CATALOG_REVISION, POSITION_CATALOG_REVISION } from '../supabase/functions/_shared/catalogRevision'

const squadId = '2018-paris-saint-germain'

it.each([
  { name: 'Kylian Mbappé', pos: ['PD', 'CA'], slot: 'PD', overall: 88 },
  { name: 'Julian Draxler', pos: ['MEI', 'PD'], slot: 'MEI', overall: 80 },
])('drafts $name in his documented primary PSG role without changing his rating', async ({ name, pos, slot, overall }) => {
  const pool = await loadCatalogPool('ligue1', false, 8, POSITION_CATALOG_REVISION)
  const psg = pool.find(squad => squad.id === squadId)!
  const player = psg.players.find(candidate => candidate.name === name)!
  expect(player.pos).toEqual(pos)
  expect(player.overall).toBe(overall)

  const formation = FORMATIONS.find(candidate => candidate.id === '4-3-3')!
  const draft = {
    ...startDraft(pool, formation, mulberry32(38), 0, false, undefined, 0, 8, POSITION_CATALOG_REVISION),
    current: psg,
  }
  const eligible = eligibleSlotsFor(player, draft)
  expect(eligible.map(index => formation.slots[index].pos)).toContain(slot)
  const index = eligible.find(index => formation.slots[index].pos === slot)!
  expect(pickPlayer(draft, player, index).picks[index]).toMatchObject({ name, squadId, overall })
})

it('leaves the legacy PSG draft positions unchanged', async () => {
  const pool = await loadCatalogPool('ligue1', false, 8, LEGACY_CATALOG_REVISION)
  const psg = pool.find(squad => squad.id === squadId)!
  expect(psg.players.find(player => player.name === 'Kylian Mbappé')?.pos).toEqual(['CA', 'PD', 'PE'])
  expect(psg.players.find(player => player.name === 'Julian Draxler')?.pos).toEqual(['VOL', 'MEI'])
})
