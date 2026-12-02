import { describe, it, expect } from 'vitest'
import { venueCity, matchVenueCity, bucketFromLabel, bucketFromGameNumber, type VenueBucket } from '../src/engine/venues'
import { POOLS, runSeason } from './harness'

describe('venue buckets', () => {
  it('maps the World Cup game number to the right round', () => {
    expect([1, 2, 3].map(bucketFromGameNumber)).toEqual(['group', 'group', 'group'])
    expect(bucketFromGameNumber(4)).toBe('r32')
    expect(bucketFromGameNumber(5)).toBe('r16')
    expect(bucketFromGameNumber(6)).toBe('qf')
    expect(bucketFromGameNumber(7)).toBe('sf')
    expect(bucketFromGameNumber(8)).toBe('final')
  })

  it('reads the round from a match label in every language (semi before final)', () => {
    const cases: [string, VenueBucket][] = [
      ['Final', 'final'], ['FINAL', 'final'],
      ['Semifinal', 'sf'], ['Semi-final', 'sf'],
      ['Quartas', 'qf'], ['Quarterfinal', 'qf'], ['Cuartos', 'qf'],
      ['Oitavas', 'r16'], ['Round of 16', 'r16'], ['Octavos', 'r16'],
      ['16 avos', 'r32'], ['Round of 32', 'r32'], ['16avos', 'r32'],
      ['Rodada 2', 'group'], ['Round 3', 'group'], ['Jornada 1', 'group'],
    ]
    for (const [label, bucket] of cases) expect(bucketFromLabel(label)).toBe(bucket)
  })
})

describe('venue cities', () => {
  it('puts the 2026 final at New York/New Jersey, always', () => {
    expect(venueCity('wc2026', 'final', 'anything')).toBe('New York/New Jersey')
    expect(venueCity('wc2026', 'final', 'something-else')).toBe('New York/New Jersey')
  })

  it('only the real 2026 semifinal hosts can come up', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 50; i++) seen.add(venueCity('wc2026', 'sf', `k${i}`)!)
    for (const c of seen) expect(['Dallas', 'Atlanta']).toContain(c)
  })

  it('classic World Cup draws from historic final/semi cities', () => {
    const city = venueCity('selecoes', 'qf', 'rio')
    expect(typeof city).toBe('string')
    // a known final/semi host must be reachable
    const seen = new Set<string>()
    for (let i = 0; i < 200; i++) seen.add(venueCity('selecoes', 'group', `k${i}`)!)
    expect(seen.has('Rio de Janeiro') || seen.has('London') || seen.has('Mexico City')).toBe(true)
  })

  it('is deterministic for the same key and undefined for non-WC leagues', () => {
    expect(venueCity('wc2026', 'group', 'fixed-key')).toBe(venueCity('wc2026', 'group', 'fixed-key'))
    expect(venueCity('brasileirao', 'final', 'x')).toBeUndefined()
    expect(venueCity('english', 'qf', 'x')).toBeUndefined()
  })
})

describe('match venue city', () => {
  // The "Next match" card resolves the city from the game number before kick-off; the broadcast and
  // the result card resolve it from the played match label. Both must name the same city.
  it.each(['selecoes', 'wc2026'] as const)('the %s next-match card names the city the match is played in', (league) => {
    let checked = 0
    for (let seed = 1; seed <= 6; seed++) {
      const { season } = runSeason('worldcup', league, POOLS[league](), seed, 3)!
      season.history.forEach((match, index) => {
        const card = matchVenueCity(league, bucketFromGameNumber(index + 1), season.id, match.opponent)
        const played = matchVenueCity(league, bucketFromLabel(match.label), season.id, match.opponent)
        expect(card).toBeDefined()
        expect({ game: index + 1, label: match.label, city: card }).toEqual({ game: index + 1, label: match.label, city: played })
        checked++
      })
    }
    expect(checked).toBeGreaterThan(18)
  })
})
