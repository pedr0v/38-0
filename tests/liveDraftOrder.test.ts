import { describe, expect, it } from 'vitest'
import { LIVE_DRAFT_PRIORITY_TABLES_V2 } from '../src/multiplayerLiveDraftOrder'

const ROUNDS = 11
const counts = Array.from({ length: 16 }, (_, k) => k + 1)
const spread = (values: number[]) => Math.max(...values) - Math.min(...values)
const seats = (n: number) => Array.from({ length: n }, (_, seat) => seat)

describe('live draft priority tables (rules 2)', () => {
  it('has 11 rounds and a permutation of ranks per round for every human count', () => {
    for (const n of counts) {
      const rows = LIVE_DRAFT_PRIORITY_TABLES_V2[n]
      expect(rows).toHaveLength(ROUNDS)
      for (const row of rows) expect([...row].sort((a, b) => a - b)).toEqual(seats(n).map((seat) => seat + 1))
    }
  })

  it('gives every human every rank once in the first n rounds (up to 11 humans)', () => {
    for (const n of counts.filter((count) => count <= ROUNDS)) {
      const rows = LIVE_DRAFT_PRIORITY_TABLES_V2[n].slice(0, n)
      for (const seat of seats(n)) {
        expect(rows.map((row) => row[seat]).sort((a, b) => a - b)).toEqual(seats(n).map((rank) => rank + 1))
      }
    }
  })

  it('keeps the first rank rotating: nobody is first twice before everybody is first again', () => {
    for (const n of counts) {
      const firsts = new Array(n).fill(0)
      for (const row of LIVE_DRAFT_PRIORITY_TABLES_V2[n]) {
        firsts[row.indexOf(1)]++
        expect(spread(firsts)).toBeLessThanOrEqual(1)
      }
    }
  })

  it('balances the rank sum and the head-to-head counts', () => {
    for (const n of counts) {
      const rows = LIVE_DRAFT_PRIORITY_TABLES_V2[n]
      const sums = seats(n).map((seat) => rows.reduce((sum, row) => sum + row[seat], 0))
      // With 10 humans, round 11 is the only round after the rotation, so its ranks set the spread.
      expect(spread(sums)).toBeLessThanOrEqual(n === 10 ? 9 : 1)
      for (const a of seats(n)) {
        for (const b of seats(n)) {
          if (a === b) continue
          const above = rows.filter((row) => row[a] < row[b]).length
          expect(above === 5 || above === 6 || n === 1).toBe(true)
        }
      }
    }
  })
})
