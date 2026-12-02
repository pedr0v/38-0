import { describe, expect, it } from 'vitest'
import { oddsPercents } from '../src/oddsDisplay'
import { matchOdds } from '../src/engine/sim'
import type { TeamInfo } from '../src/engine/team'

const sum = (o: { w: number; d: number; l: number }) => o.w + o.d + o.l

const team = (overall: number, isUser: boolean): TeamInfo => ({
  id: (isUser ? 'user-' : 'ai-') + overall,
  name: isUser ? 'User' : 'AI',
  shortName: isUser ? 'USR' : 'AI',
  colors: { primary: '#111111', secondary: '#eeeeee' },
  ratings: { def: overall, mid: overall, atk: overall, overall },
  mods: { own: 1, opp: 1 },
  form: 0,
  isUser,
})

describe('oddsPercents', () => {
  it('fixes the cases that used to add up to more than 100', () => {
    // Shown before as "53% · 19% · 28.3%" (100.3%) and "26% · 24% · 50.7%" (100.7%).
    expect(oddsPercents({ w: 0.5254, d: 0.1916, l: 0.283 })).toEqual({ w: 53, d: 19, l: 28 })
    expect(oddsPercents({ w: 0.2577, d: 0.2353, l: 0.507 })).toEqual({ w: 26, d: 23, l: 51 })
  })

  it('always returns whole numbers adding up to 100', () => {
    let seed = 7
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed / 2147483648
    }
    for (let n = 0; n < 2000; n++) {
      const w = rand()
      const d = rand() * (1 - w)
      const o = oddsPercents({ w, d, l: 1 - w - d })
      expect(sum(o)).toBe(100)
      const inputs = [w, d, 1 - w - d]
      ;[o.w, o.d, o.l].forEach((v, i) => {
        expect(Number.isInteger(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(inputs[i] > 0 ? 1 : 0)
        // Plain rounding is within 1 point of the exact share; the 1% lift can take up to 2 more from the largest.
        expect(Math.abs(v - inputs[i] * 100)).toBeLessThan(3)
      })
    }
  })

  it('normalises a truncated distribution', () => {
    expect(oddsPercents({ w: 0.33, d: 0.33, l: 0.33 })).toEqual({ w: 34, d: 33, l: 33 })
  })

  it('never shows a positive probability as 0%', () => {
    // 0.5% / 0.5% / 99% → plain rounding would give 0/0/100 (or 1/1/99 = 101).
    expect(oddsPercents({ w: 0.005, d: 0.005, l: 0.99 })).toEqual({ w: 1, d: 1, l: 98 })
    expect(oddsPercents({ w: 0.99, d: 0.005, l: 0.005 })).toEqual({ w: 98, d: 1, l: 1 })
    expect(oddsPercents({ w: 0.004, d: 0.992, l: 0.004 })).toEqual({ w: 1, d: 98, l: 1 })
    expect(oddsPercents({ w: 1e-9, d: 0.5, l: 0.5 })).toEqual({ w: 1, d: 50, l: 49 })
    expect(oddsPercents({ w: 0.0001, d: 0.9998, l: 0.0001 })).toEqual({ w: 1, d: 98, l: 1 })
  })

  it('keeps a true 0% at 0%', () => {
    expect(oddsPercents({ w: 0, d: 0, l: 1 })).toEqual({ w: 0, d: 0, l: 100 })
    expect(oddsPercents({ w: 1, d: 0, l: 0 })).toEqual({ w: 100, d: 0, l: 0 })
    expect(oddsPercents({ w: 0, d: 0.3, l: 0.7 })).toEqual({ w: 0, d: 30, l: 70 })
  })

  it('breaks an exact remainder tie by the larger probability, not by position', () => {
    // Dyadic inputs so the exact shares are exactly 12.5 / 37.5 / 50 (remainders tie at 0.5).
    expect(oddsPercents({ w: 0.125, d: 0.375, l: 0.5 })).toEqual({ w: 12, d: 38, l: 50 })
    expect(oddsPercents({ w: 0.375, d: 0.125, l: 0.5 })).toEqual({ w: 38, d: 12, l: 50 })
    expect(oddsPercents({ w: 0.125, d: 0.5, l: 0.375 })).toEqual({ w: 12, d: 50, l: 38 })
    expect(oddsPercents({ w: 0.5, d: 0.125, l: 0.375 })).toEqual({ w: 50, d: 12, l: 38 })
  })

  it('treats the three outcomes symmetrically', () => {
    let seed = 11
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed / 2147483648
    }
    for (let n = 0; n < 500; n++) {
      const [a, b, c] = [rand(), rand(), rand()]
      // Skip near-equal draws: those fall back to the documented fixed order, not symmetry.
      if (Math.abs(a - b) < 1e-6 || Math.abs(b - c) < 1e-6 || Math.abs(a - c) < 1e-6) continue
      const base = oddsPercents({ w: a, d: b, l: c })
      const rotated = oddsPercents({ w: c, d: a, l: b })
      expect(rotated).toEqual({ w: base.l, d: base.w, l: base.d })
    }
  })

  it('ignores floating-point noise in near ties (same result whichever slot carries it)', () => {
    const delta = 1e-15
    // Exact shares 41.5 / 41.5 / 17: win and draw tie on remainder and on probability.
    const tied = [
      oddsPercents({ w: 0.415, d: 0.415, l: 0.17 }),
      oddsPercents({ w: 0.415 + delta, d: 0.415, l: 0.17 }),
      oddsPercents({ w: 0.415, d: 0.415 + delta, l: 0.17 }),
      oddsPercents({ w: 0.415 - delta, d: 0.415, l: 0.17 }),
      oddsPercents({ w: 0.415, d: 0.415 - delta, l: 0.17 }),
    ]
    for (const o of tied) expect(o).toEqual({ w: 42, d: 41, l: 17 })
    // Same with draw/loss: the fixed order gives the point to the draw.
    for (const [d, l] of [[0.415, 0.415], [0.415 + delta, 0.415], [0.415, 0.415 + delta]]) {
      expect(oddsPercents({ w: 0.17, d, l })).toEqual({ w: 17, d: 42, l: 41 })
    }
    // Three-way near tie at 1/3 each, the noise placed in every slot.
    const third = 1 / 3
    for (const k of [0, 1, 2]) {
      for (const sign of [1, -1]) {
        const v = [third, third, third]
        v[k] += sign * delta
        expect(oddsPercents({ w: v[0], d: v[1], l: v[2] })).toEqual({ w: 34, d: 33, l: 33 })
      }
    }
    // Near tie in the remainder only (exact shares 12.5 / 37.5 / 50): the larger probability still wins.
    expect(oddsPercents({ w: 0.125 + delta, d: 0.375, l: 0.5 })).toEqual({ w: 12, d: 38, l: 50 })
    expect(oddsPercents({ w: 0.125, d: 0.375 + delta, l: 0.5 })).toEqual({ w: 12, d: 38, l: 50 })
    // With the 1% lift and near-equal large shares: 0.4% / 49.8% / 49.8%.
    const big = [
      oddsPercents({ w: 0.004, d: 0.498, l: 0.498 }),
      oddsPercents({ w: 0.004, d: 0.498 + delta, l: 0.498 }),
      oddsPercents({ w: 0.004, d: 0.498, l: 0.498 + delta }),
    ]
    for (const o of big) expect(o).toEqual(big[0])
    expect(sum(big[0])).toBe(100)
  })

  it('handles degenerate input', () => {
    expect(oddsPercents({ w: 0, d: 0, l: 0 })).toEqual({ w: 0, d: 0, l: 0 })
    expect(oddsPercents({ w: -1, d: Number.NaN, l: Number.NEGATIVE_INFINITY })).toEqual({ w: 0, d: 0, l: 0 })
    expect(oddsPercents({ w: Number.NaN, d: 0.5, l: 0.5 })).toEqual({ w: 0, d: 50, l: 50 })
    expect(oddsPercents({ w: Number.POSITIVE_INFINITY, d: 0.5, l: 0.5 })).toEqual({ w: 0, d: 50, l: 50 })
    expect(oddsPercents({ w: -0.2, d: 0.2, l: 0.6 })).toEqual({ w: 0, d: 25, l: 75 })
    // Unnormalised and huge inputs still add up to 100 (no overflow to Infinity).
    expect(oddsPercents({ w: 2, d: 1, l: 1 })).toEqual({ w: 50, d: 25, l: 25 })
    expect(oddsPercents({ w: Number.MAX_VALUE, d: Number.MAX_VALUE, l: Number.MAX_VALUE / 2 })).toEqual({ w: 40, d: 40, l: 20 })
    // Equal shares: the only case where position decides, and all three are equally faithful.
    expect(sum(oddsPercents({ w: 1, d: 1, l: 1 }))).toBe(100)
  })

  it('adds up to 100 with real engine odds', () => {
    const cases: Array<[number, number, boolean]> = [[80, 75, true], [70, 82, false], [75, 75, true], [99, 60, true], [60, 99, false]]
    for (const [u, a, home] of cases) {
      expect(sum(oddsPercents(matchOdds(team(u, true), team(a, false), home)))).toBe(100)
    }
  })
})
