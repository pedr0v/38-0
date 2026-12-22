import { describe, expect, it } from 'vitest'
import type { Pos } from '../src/data/types'
import { FORMATIONS } from '../src/engine/formations'
import type { XIEntry } from '../src/engine/sim'
import { formationOfXI, inDraftedSlots } from '../src/xiFormation'

const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
const entry = (pos: Pos, name: string): XIEntry => ({ name, pos, overall: 80 }) as XIEntry
const picks = formation.slots.map((slot, index) => ({ name: `${slot.pos}${index}` }))
const drafted = formation.slots.map((slot, index) => entry(slot.pos, picks[index].name))

describe('inDraftedSlots', () => {
  it('puts the players of each position back in the slots of the draft', () => {
    const queues = new Map<Pos, XIEntry[]>()
    for (const player of drafted) queues.set(player.pos, [player, ...(queues.get(player.pos) ?? [])])
    const reversed = drafted.map(({ pos }) => queues.get(pos)!.shift()!)
    expect(reversed).not.toEqual(drafted)
    expect(inDraftedSlots(reversed, picks)).toEqual(drafted)
    expect(formationOfXI(inDraftedSlots(reversed, picks))).toBe(formation)
  })

  it('leaves an XI alone when it is in the drafted slots or none of its players was drafted', () => {
    expect(inDraftedSlots(drafted, picks)).toEqual(drafted)
    expect(inDraftedSlots(drafted, [])).toEqual(drafted)
  })
})
