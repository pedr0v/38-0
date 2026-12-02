import { describe, expect, it } from 'vitest'
import { emptyCareer, mergeCareer, mergeRecords, type CareerStats, type RecordEntry } from '../src/records'

const record = (overrides: Partial<RecordEntry>): RecordEntry => ({
  kind: 'single',
  teamName: 'Solo',
  mode: 'roundRobin',
  league: 'english',
  w: 38,
  d: 0,
  l: 0,
  outcome: 'PERFEITO',
  date: '2026-06-01',
  games: 38,
  ...overrides,
})

describe('trophy records', () => {
  it('keeps multiplayer campaigns even when solo has 20 stronger records', () => {
    const solo = Array.from({ length: 20 }, (_, i) => record({ teamName: `Solo ${i}`, date: `2026-06-${String(i + 1).padStart(2, '0')}` }))
    const multi = record({
      kind: 'multiplayer',
      teamName: 'pedro',
      mode: 'worldcup',
      league: 'wc2026',
      w: 1,
      d: 0,
      l: 3,
      outcome: 'ELIMINADO',
      date: '2026-07-01',
      roomCode: 'ABC123',
    })

    const merged = mergeRecords([multi], solo)

    expect(merged.some((entry) => entry.kind === 'multiplayer' && entry.roomCode === 'ABC123')).toBe(true)
  })

  it('normalizes merged career totals from per-competition buckets', () => {
    const solo: CareerStats = {
      ...emptyCareer(),
      campaigns: 20,
      titles: 20,
      byComp: { 'single|english|roundRobin': { played: 20, titles: 20 } },
    }
    const multi: CareerStats = {
      ...emptyCareer(),
      campaigns: 1,
      titles: 0,
      byComp: { 'multiplayer|wc2026|worldcup': { played: 1, titles: 0 } },
    }

    const merged = mergeCareer(solo, multi)

    expect(merged.campaigns).toBe(21)
    expect(merged.titles).toBe(20)
  })
})
