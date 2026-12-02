import { describe, expect, it } from 'vitest'
import { applyFatigue, type RosterPlayer } from '../src/engine/roster'

const player = (name: string, fatigue = 50): RosterPlayer => ({
  name,
  pos: ['CA'],
  overall: 80,
  club: 'Test',
  year: 2026,
  squadId: 'test',
  yellowCards: 0,
  suspendedGames: 0,
  injuredGames: 0,
  fatigue,
})

describe('manager fatigue by minutes', () => {
  it('lets late substitutes recover while heavy minutes still cost energy', () => {
    const roster = [
      player('full match'),
      player('late sub'),
      player('hour player'),
      player('unused'),
    ]

    applyFatigue(
      roster,
      [0, 1, null],
      { 0: 0, 1: 70, 2: 0 },
      { 2: 60 },
    )

    expect(roster[0].fatigue).toBe(62) // 90' = full outfield cost
    expect(roster[1].fatigue).toBe(31) // 20' = partial recovery
    expect(roster[2].fatigue).toBe(54) // 60' = light fatigue loss
    expect(roster[3].fatigue).toBe(15) // unused = full recovery
  })

  it('is neutral around half a match', () => {
    const roster = [player('half')]
    applyFatigue(roster, [0], { 0: 45 })
    expect(roster[0].fatigue).toBe(50)
  })
})
