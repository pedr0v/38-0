import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { mulberry32, type Rng } from '../src/engine/rng'
import { MAX_SHOOTOUT_SUDDEN_DEATH_ROUNDS, decideTwoLegScores, runShootoutWithXI } from '../src/engine/season'
import { MODE_CONFIG, simExtraTime, type Mode, type XIEntry } from '../src/engine/sim'
import type { TeamInfo } from '../src/engine/team'

// A pull request always runs the same cases. The mutation job of ci.yml also runs many more, from a
// new seed: to repeat a failure, set these two to the values it prints.
const SEED = Number(process.env.KNOCKOUT_SEED ?? 3509)
const CASES = Number(process.env.KNOCKOUT_CASES ?? 300)

const holds = <T>(cases: fc.Arbitrary<T>, property: (value: T) => void) =>
  fc.assert(fc.property(cases, property), { seed: SEED, numRuns: CASES })

type Side = { outfield: number[]; keepers: number[] }
const overall = fc.integer({ min: 40, max: 120 })
const side: fc.Arbitrary<Side> = fc
  .record({ outfield: fc.array(overall, { maxLength: 10 }), keepers: fc.array(overall, { maxLength: 1 }) })
  .filter(({ outfield, keepers }) => outfield.length + keepers.length > 0)
const xi = (tag: string, { outfield, keepers }: Side): XIEntry[] => [
  ...keepers.map((value): XIEntry => ({ pos: 'GOL', name: `${tag} keeper`, overall: value })),
  ...outfield.map((value, index): XIEntry => ({ pos: 'MEI', name: `${tag}${index + 1}`, overall: value })),
]

// 0 always scores and 0.999 never does. Pairs of equal kicks keep a shootout level for longer.
const draw = fc.oneof(fc.constantFrom(0, 0.999), fc.integer({ min: 0, max: 999 }).map((value) => value / 1000))
const kickDraws = fc
  .array(fc.oneof(fc.tuple(draw, draw), fc.constantFrom(0, 0.999).map((value): [number, number] => [value, value])), { maxLength: 40 })
  .map((pairs) => pairs.flat())
const shootoutCase = fc.record({ a: side, b: side, orderSeed: fc.nat(), kicks: kickDraws, rest: fc.constantFrom(0, 0.999) })
type ShootoutCase = typeof shootoutCase extends fc.Arbitrary<infer T> ? T : never

const orderDraws = ({ outfield }: Side) => Math.max(0, outfield.length - 1)

/** Draws the order of the takers from a seed, and then each kick from the list. Counts every draw. */
function scripted({ a, b, orderSeed, kicks, rest }: ShootoutCase) {
  const order = mulberry32(orderSeed)
  const before = orderDraws(a) + orderDraws(b)
  let used = 0
  const rng: Rng = () => {
    const index = used++
    return index < before ? order() : kicks[index - before] ?? rest
  }
  return { rng, kicksDrawn: () => used - before, drawOf: (kick: number) => kicks[kick] ?? rest }
}

const play = (input: ShootoutCase) => {
  const script = scripted(input)
  const xis = { a: xi('A', input.a), b: xi('B', input.b) }
  return { ...script, xis, result: runShootoutWithXI(7, 9, xis.a, xis.b, script.rng) }
}
const goals = (kicks: Array<{ side: 'a' | 'b'; scored: boolean }>, of: 'a' | 'b') => kicks.filter((kick) => kick.side === of && kick.scored).length

/** Whether the shootout is over after these kicks, by the rules of the game. */
function isOver(kicks: Array<{ side: 'a' | 'b'; scored: boolean }>) {
  const taken = { a: Math.ceil(kicks.length / 2), b: Math.floor(kicks.length / 2) }
  const lead = goals(kicks, 'a') - goals(kicks, 'b')
  if (kicks.length < 10) return lead > 5 - taken.b || -lead > 5 - taken.a
  return kicks.length % 2 === 0 && lead !== 0
}
const conversion = (value: number) => Math.min(0.92, Math.max(0.55, 0.7 + (value - 75) * 0.006))
const RANDOM_KICKS = 10 + 2 * MAX_SHOOTOUT_SUDDEN_DEATH_ROUNDS

describe('properties of a penalty shootout', () => {
  it('has a winner, and a score that matches the kicks', async () => {
    await holds(shootoutCase, (input) => {
      const { a, b, winner, kicks } = play(input).result
      expect([a, b]).toEqual([goals(kicks, 'a'), goals(kicks, 'b')])
      expect(a).not.toBe(b)
      expect(winner).toBe(a > b ? 7 : 9)
    })
  })

  it('alternates the sides and ends at the first kick that decides it, not before', async () => {
    await holds(shootoutCase, (input) => {
      const { kicks } = play(input).result
      expect(kicks.map((kick) => kick.side)).toEqual(kicks.map((_, index) => (index % 2 ? 'b' : 'a')))
      const end = kicks.findIndex((_, index) => isOver(kicks.slice(0, index + 1)))
      expect(end).toBe(kicks.length - 1)
    })
  })

  it('draws once per kick, and scores by the overall of the taker', async () => {
    await holds(shootoutCase, (input) => {
      const { result: { kicks }, xis, kicksDrawn, drawOf } = play(input)
      const overallOf = new Map([...xis.a, ...xis.b].map((player) => [player.name, player.overall]))
      expect(kicksDrawn()).toBe(Math.min(kicks.length, RANDOM_KICKS))
      const drawn = kicks.slice(0, RANDOM_KICKS)
      expect(drawn.map((kick) => kick.scored)).toEqual(drawn.map((kick, index) => drawOf(index) < conversion(overallOf.get(kick.taker)!)))
    })
  })

  it('gives every player of a side a kick, the keeper last, before anyone takes another', async () => {
    await holds(shootoutCase, (input) => {
      const { result: { kicks }, xis } = play(input)
      for (const of of ['a', 'b'] as const) {
        const names = kicks.filter((kick) => kick.side === of).map((kick) => kick.taker)
        const first = names.slice(0, xis[of].length)
        expect(new Set(first).size).toBe(first.length)
        expect(names).toEqual(names.map((_, index) => first[index % xis[of].length]))
        const keeper = first.findIndex((name) => name.endsWith('keeper'))
        if (keeper >= 0) expect(keeper).toBe(xis[of].length - 1)
      }
    })
  })

  it('ends after 30 level rounds of sudden death with one more pair, won by the better takers without a draw', async () => {
    const level = fc.record({ a: side, b: side, orderSeed: fc.nat(), kicks: fc.constant<number[]>([]), rest: fc.constantFrom(0, 0.999) })
    await holds(level, (input) => {
      const { result: { kicks, winner }, kicksDrawn } = play(input)
      expect(kicks).toHaveLength(RANDOM_KICKS + 2)
      expect(kicksDrawn()).toBe(RANDOM_KICKS)
      const strength = ({ outfield, keepers }: Side) => [...outfield, ...keepers].reduce((sum, value) => sum + conversion(value), 0)
      const lead = strength(input.a) - strength(input.b)
      // Closer than this is a sum of the same numbers in another order.
      fc.pre(Math.abs(lead) > 1e-9)
      expect(winner).toBe(lead > 0 ? 7 : 9)
    })
  })

  it('goes to the first side when the takers are as good after the 30 rounds', async () => {
    await holds(fc.record({ overall, rest: fc.constantFrom(0, 0.999) }), ({ overall: value, rest }) => {
      const one: Side = { outfield: [value], keepers: [] }
      expect(play({ a: one, b: one, orderSeed: 0, kicks: [], rest }).result.winner).toBe(7)
    })
  })

  it('is the same for the same seed, and leaves the line-ups as they were', async () => {
    await holds(fc.record({ a: side, b: side, seed: fc.nat() }), ({ a, b, seed }) => {
      const xis = [xi('A', a), xi('B', b)] as const
      const run = () => runShootoutWithXI(0, 1, ...xis, mulberry32(seed))
      expect(run()).toEqual(run())
      expect(xis).toEqual([xi('A', a), xi('B', b)])
    })
  })

  it('misses a draw equal to the conversion', () => {
    const one: Side = { outfield: [75], keepers: [] }
    const { kicks } = play({ a: one, b: one, orderSeed: 0, kicks: [0.7, 0.699], rest: 0 }).result
    expect(kicks.slice(0, 2).map((kick) => kick.scored)).toEqual([false, true])
  })

  it('refuses a side without players', () => {
    const one = xi('A', { outfield: [75], keepers: [] })
    for (const [a, b] of [[one, []], [[], one]]) {
      expect(() => runShootoutWithXI(0, 1, a, b, () => 0)).toThrow('shootout requires at least one taker per team')
    }
  })
})

const team = (id: string, own: number): TeamInfo => ({
  id, name: id, shortName: id, colors: { primary: '#000000', secondary: '#ffffff' },
  ratings: { def: own, mid: own, atk: own, overall: own }, mods: { own: 1, opp: 1 }, form: 0, isUser: false,
})
const MODES = Object.keys(MODE_CONFIG) as Mode[]
const STRAIGHT_TO_PENS: Mode[] = ['copadobrasil', 'libertadores', 'sudamericana']
const BY_CAMPAIGN = MODES.filter((mode) => mode !== 'champions' && !STRAIGHT_TO_PENS.includes(mode))

const goal = fc.integer({ min: 0, max: 9 })
const rating = fc.integer({ min: 40, max: 99 })
const context = { a: side, b: side, ratings: fc.tuple(rating, rating), seed: fc.nat(), neutral: fc.boolean() }
/** Each side's goals at home and away. In a level tie both add up to the same. */
const anyTie = fc.record({ ...context, home: fc.tuple(goal, goal), away: fc.tuple(goal, goal) })
const levelTie = fc.record({ ...context, total: goal, homeShare: fc.tuple(fc.nat(), fc.nat()) }).map(({ total, homeShare, ...tie }) => {
  const home = homeShare.map((share) => share % (total + 1)) as [number, number]
  return { ...tie, home, away: home.map((value) => total - value) as [number, number] }
})
type Tie = typeof anyTie extends fc.Arbitrary<infer T> ? T : never

// Side B hosts the first leg and side A the second.
function decide(tie: Tie, mode: Mode, rng: Rng) {
  const g1 = { homeGoals: tie.home[1], awayGoals: tie.away[0] }
  const g2 = { homeGoals: tie.home[0], awayGoals: tie.away[1] }
  const [aTeam, bTeam] = [team('a', tie.ratings[0]), team('b', tie.ratings[1])]
  return decideTwoLegScores(g1, g2, aTeam, bTeam, xi('A', tie.a), xi('B', tie.b), rng, mode, tie.neutral)
}
const aggregateOf = ({ home, away }: Tie) => ({ a: home[0] + away[0], b: home[1] + away[1] })
const noDraws: Rng = () => {
  throw new Error('drew a random number')
}
const pensFrom = (tie: Tie, rng: Rng) => {
  const { winner, a, b, kicks } = runShootoutWithXI(0, 1, xi('A', tie.a), xi('B', tie.b), rng)
  return { winner: winner === 0 ? 'a' : 'b', decidedByPens: true, pens: { a, b }, shootout: kicks }
}

describe('properties of a two-legged tie', () => {
  it('goes to the higher aggregate in every mode, without extra time, penalties or a draw', async () => {
    await holds(fc.record({ tie: anyTie, mode: fc.constantFrom(...MODES) }), ({ tie, mode }) => {
      const aggregate = aggregateOf(tie)
      fc.pre(aggregate.a !== aggregate.b)
      expect(decide(tie, mode, noDraws)).toStrictEqual({ winner: aggregate.a > aggregate.b ? 'a' : 'b', aggregate })
    })
  })

  it('goes to extra time in the Champions League when level, and to penalties only when still level', async () => {
    const seen = { aet: 0, pens: 0 }
    await holds(levelTie, (tie) => {
      const rng = mulberry32(tie.seed)
      const extra = simExtraTime(team('a', tie.ratings[0]), team('b', tie.ratings[1]), rng, tie.neutral)
      const et = { a: extra.homeGoals, b: extra.awayGoals }
      const base = aggregateOf(tie)
      const aggregate = { a: base.a + et.a, b: base.b + et.b }
      const settled = et.a !== et.b
      seen[settled ? 'aet' : 'pens']++
      expect(decide(tie, 'champions', mulberry32(tie.seed))).toStrictEqual(
        settled ? { winner: et.a > et.b ? 'a' : 'b', aggregate, et, aet: true } : { aggregate, et, ...pensFrom(tie, rng) })
    })
    expect(Math.min(seen.aet, seen.pens)).toBeGreaterThan(CASES / 10)
  })

  it('goes straight to penalties in the Copa do Brasil, the Libertadores and the Sudamericana when level', async () => {
    await holds(fc.record({ tie: levelTie, mode: fc.constantFrom(...STRAIGHT_TO_PENS) }), ({ tie, mode }) => {
      expect(decide(tie, mode, mulberry32(tie.seed))).toStrictEqual({ aggregate: aggregateOf(tie), ...pensFrom(tie, mulberry32(tie.seed)) })
    })
  })

  it('goes to side A, by campaign, in every other mode when level', async () => {
    await holds(fc.record({ tie: levelTie, mode: fc.constantFrom(...BY_CAMPAIGN) }), ({ tie, mode }) => {
      expect(decide(tie, mode, noDraws)).toStrictEqual({ winner: 'a', aggregate: aggregateOf(tie), decidedByCampaign: true })
    })
  })

  it('gives side A the home advantage in extra time unless the ground is neutral', async () => {
    await holds(levelTie, (tie) => {
      const { ratings: [a, b], seed } = tie
      const extra = simExtraTime(team('a', a), team('b', b), mulberry32(seed), false)
      const legs = [{ homeGoals: 0, awayGoals: 0 }, { homeGoals: 0, awayGoals: 0 }] as const
      const { et } = decideTwoLegScores(...legs, team('a', a), team('b', b), xi('A', tie.a), xi('B', tie.b), mulberry32(seed), 'champions')
      expect(et).toEqual({ a: extra.homeGoals, b: extra.awayGoals })
    })
  })

  it('is the same for the same seed', async () => {
    await holds(fc.record({ tie: levelTie, mode: fc.constantFrom(...MODES) }), ({ tie, mode }) => {
      expect(decide(tie, mode, mulberry32(tie.seed))).toEqual(decide(tie, mode, mulberry32(tie.seed)))
    })
  })
})
