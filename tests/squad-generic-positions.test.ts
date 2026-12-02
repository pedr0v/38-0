import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COARSE_TO_POS } from '../scripts/generate-league-squads.mjs'
import type { Squad } from '../src/data/types'
import { FORMATIONS } from '../src/engine/formations'
import { bestXI } from '../src/engine/team'

const root = resolve(__dirname, '../src/data/squads')
const chunks = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
const genericPositions = new Set([COARSE_TO_POS.DF, COARSE_TO_POS.MF, COARSE_TO_POS.FW].map(pos => pos.join('/')))
const hasGenericPosition = (player: Squad['players'][number]) => genericPositions.has(player.pos.join('/'))

function squadsIn(chunk: string): Squad[] {
  const dir = join(root, chunk)
  return readdirSync(dir).filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Squad)
}

// Count the literal generator fallbacks, not every player with multiple positions.
// In particular MEI/VOL can be a deliberate primary/secondary order, unlike VOL/MEI from MF.
describe('generic outfield positions in live squads', () => {
  it.each(chunks)('%s stays within the generic outfield position limit', (chunk) => {
    const outfield = squadsIn(chunk).flatMap(squad => squad.players).filter(player => !player.pos.includes('GOL'))
    const generic = outfield.filter(hasGenericPosition)
    expect(outfield.length).toBeGreaterThan(0)
    expect(generic.length * 10, `${chunk}: ${generic.length}/${outfield.length} outfield players have generic positions`)
      .toBeLessThanOrEqual(outfield.length)
  })
})

const reviewedLeagues = ['argentina', 'bundesliga', 'ligamx', 'ligue1', 'mls', 'seriea']

describe('natural XI coverage of reviewed club seasons', () => {
  it.each(reviewedLeagues)('%s has at least one fully natural formation per squad', (chunk) => {
    const missing = squadsIn(chunk).filter(squad => {
      const players = squad.players.filter(player => !hasGenericPosition(player))
      return !FORMATIONS.some(formation => {
        const xi = bestXI({ ...squad, players }, formation)
        return xi.length === 11 && new Set(xi.map(({ player }) => player.name)).size === 11
          && xi.every(({ pos, player }) => player.pos.includes(pos))
      })
    }).map(squad => squad.id)
    expect(missing).toEqual([])
  })
})
