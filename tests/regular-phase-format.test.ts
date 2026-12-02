// The 'knockout2002' mode as a parameter: a regular phase (one table or two zones) and a knockout,
// read from a RegularPhaseFormat. The formats are played here through the override of createSeason,
// with a field drafted from the Brasileirão pool; a league row without a format is the 2002
// Brasileirão and must not carry any of the new state.
import { describe, expect, it } from 'vitest'
import { splitPots } from '../src/engine/draft'
import {
  ARGENTINA_FORMAT, LEAGUES, LIGA_MX_FORMAT, MLS_FORMAT, regularPhaseShape, type RegularPhaseFormat,
} from '../src/engine/leagues'
import { mulberry32, shuffle, type Rng } from '../src/engine/rng'
import { twoZoneRoundRobin, type Fixture } from '../src/engine/schedule'
import {
  commitUserLeagueMatch, commitUserPlayoffMatch, createSeason, playLeagueRound, playLeagueRoundPartial,
  playPlayoffLeg, playPlayoffLegPartial, seedHostsSingleLeg, singleLegGoals, singleLegStage, zoneStandings,
  type GoalEvent, type SeasonState, type Stage, type Tie,
} from '../src/engine/season'
import { MODE_CONFIG, maxGamesFor, sortTable, teamsFor } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { POOLS, buildUser, draftXI, fieldFor, startSeason } from './harness'

const FORMATS = [
  { name: 'Liga MX', format: LIGA_MX_FORMAT, rounds: 17, games: 23, entry: 'quarterfinals' as Stage, interzone: 0 },
  { name: 'MLS', format: MLS_FORMAT, rounds: 34, games: 38, entry: 'round16' as Stage, interzone: 6 },
  { name: 'Argentina', format: ARGENTINA_FORMAT, rounds: 16, games: 20, entry: 'round16' as Stage, interzone: 2 },
]
const SEEDS = [1, 2, 3, 4, 5, 6]

// A season of the format, built as the harness builds one (same draft, same field) with the override.
function start(format: RegularPhaseFormat, seed: number): { s: SeasonState; rng: Rng } {
  const pool = POOLS.brasileirao()
  const rng = mulberry32(seed * 9 + 3)
  const xi = draftXI(pool, rng)
  const pots = splitPots(pool).map((pot) => shuffle(pot, rng))
  const opponents = fieldFor('knockout2002', pots, format.teams - 1).map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
  expect(opponents).toHaveLength(format.teams - 1)
  return { s: createSeason('knockout2002', 'brasileirao', buildUser(xi), xi, opponents, rng, { regularPhase: format }), rng }
}

const goals = (team: 'user' | 'opp', count: number): GoalEvent[] =>
  Array.from({ length: count }, (_, i) => ({ minute: 10 + i, team, scorer: 'X' }))

// Plays the league phase with a fixed result in every game of the user (the other games are real).
function playLeagueWith(s: SeasonState, rng: Rng, events: GoalEvent[]): void {
  let guard = 0
  while (s.phase === 'league' && guard++ < 80) commitUserLeagueMatch(s, playLeagueRoundPartial(s, rng), events)
}

const zoneOf = (s: SeasonState, team: number): number => s.zones!.findIndex((zone) => zone.includes(team))
const pairKey = (x: number, y: number): string => (x < y ? `${x}-${y}` : `${y}-${x}`)
const TERMINAL = ['champion', 'eliminated', 'failed']

describe('regular phase format: the numbers of each format', () => {
  it.each(FORMATS)('$name: rounds and games to the title', ({ format, rounds, games, entry }) => {
    const shape = regularPhaseShape(format)
    expect(shape.rounds).toBe(rounds)
    expect(shape.maxGames).toBe(games)
    expect(shape.entryStage).toBe(entry)
    expect(shape.qualifiers).toBe(format.qualifiersPerZone * format.zones)
  })

  it('the 2002 Brasileirão written as a format gives the numbers of MODE_CONFIG', () => {
    const shape = regularPhaseShape({ teams: 26, zones: 1, zoneLegs: 1, interzoneRounds: 0, qualifiersPerZone: 8, knockoutLegs: 2 })
    expect(shape).toMatchObject({ rounds: 25, entryStage: 'quarterfinals', maxGames: MODE_CONFIG.knockout2002.maxGames })
    expect(teamsFor('brasileirao', 'knockout2002')).toBe(MODE_CONFIG.knockout2002.teams)
    expect(maxGamesFor('brasileirao', 'knockout2002')).toBe(31)
  })

  it('teamsFor, maxGamesFor and createSeason read the format of the league row', () => {
    const row = LEAGUES.brasileirao
    try {
      for (const { format, games, rounds } of FORMATS) {
        row.regularPhase = format
        expect(teamsFor('brasileirao', 'knockout2002')).toBe(format.teams)
        expect(maxGamesFor('brasileirao', 'knockout2002')).toBe(games)
        // The other modes of the same league do not read it.
        expect(teamsFor('brasileirao', 'roundRobin')).toBe(20)
        expect(maxGamesFor('brasileirao', 'copadobrasil')).toBe(MODE_CONFIG.copadobrasil.maxGames)
        const started = startSeason('knockout2002', 'brasileirao', POOLS.brasileirao(), 3, 0)!
        expect(started.s.regularPhase).toEqual(format)
        expect(started.s.teams).toHaveLength(format.teams)
        expect(started.s.fixtures).toHaveLength(rounds)
        const roundRobin = startSeason('roundRobin', 'brasileirao', POOLS.brasileirao(), 3, 0)!
        expect(roundRobin.s.regularPhase).toBeUndefined()
      }
    } finally {
      delete row.regularPhase
    }
    expect(teamsFor('brasileirao', 'knockout2002')).toBe(26)
  })

  it('refuses a format the schedule or the bracket cannot play', () => {
    const bad: Partial<RegularPhaseFormat>[] = [
      { teams: 28 }, // two zones of 14: nobody rests, so there is no rest game
      { teams: 17, zones: 1, interzoneRounds: 0 }, // an odd single table
      { zones: 1, interzoneRounds: 1 }, // one table has no other zone
      { qualifiersPerZone: 6 }, // 12 clubs are not a bracket
      { qualifiersPerZone: 16 }, // more than the zone holds
      { interzoneRounds: 14 }, // 2 rest games + 14 rounds > 15 clubs in the other zone
    ]
    for (const change of bad) expect(() => regularPhaseShape({ ...MLS_FORMAT, ...change }), JSON.stringify(change)).toThrow(/invalid regular phase format/)
    expect(() => twoZoneRoundRobin([0, 1, 2, 3], [4, 5, 6, 7], 1, 0)).toThrow(/odd size/)
    expect(() => twoZoneRoundRobin([0, 1, 2], [3, 4, 5], 2, 2)).toThrow(/without repeating/)
    expect(() => twoZoneRoundRobin([0, 1, 2], [2, 3, 4], 1, 0)).toThrow(/exactly one zone/)
  })

  it('refuses a field that is not the size of the format', () => {
    const { s } = start(LIGA_MX_FORMAT, 1)
    const opponents = s.teams.slice(1).map((team, i) => ({ team, xi: s.xiByTeam[i + 1] }))
    expect(() => createSeason('knockout2002', 'brasileirao', s.teams[0], s.xiByTeam[0], opponents, mulberry32(1), { regularPhase: MLS_FORMAT }))
      .toThrow(/field of 30 clubs/)
  })
})

describe('regular phase format: the schedule', () => {
  it('the two-zone generator alone: every round is full and no interzone pairing repeats', () => {
    for (const m of [3, 5, 7, 15]) {
      const zoneA = Array.from({ length: m }, (_, i) => i)
      const zoneB = Array.from({ length: m }, (_, i) => m + i)
      for (const zoneLegs of [1, 2] as const) {
        for (let extra = 0; zoneLegs + extra <= m; extra++) {
          const rounds = twoZoneRoundRobin(zoneA, zoneB, zoneLegs, extra)
          expect(rounds).toHaveLength(m * zoneLegs + extra)
          const interzone = new Set<string>()
          for (const round of rounds) {
            expect(round.flatMap((f) => [f.home, f.away]).sort((x, y) => x - y)).toEqual([...zoneA, ...zoneB])
            for (const f of round) {
              if ((f.home < m) === (f.away < m)) continue
              expect(interzone.has(pairKey(f.home, f.away)), `m=${m} legs=${zoneLegs} extra=${extra}`).toBe(false)
              interzone.add(pairKey(f.home, f.away))
            }
          }
          expect(interzone.size).toBe(m * (zoneLegs + extra))
        }
      }
    }
  })

  it.each(FORMATS)('$name: rounds, one game a round for every club, meetings inside and across the zones', ({ format, rounds, interzone }) => {
    for (const seed of SEEDS) {
      const { s } = start(format, seed)
      expect(s.regularPhase).toEqual(format)
      expect(s.fixtures).toHaveLength(rounds)
      expect(s.table).toHaveLength(format.teams)
      const everyClub = Array.from({ length: format.teams }, (_, i) => i)
      const meetings = new Map<string, Fixture[]>()
      const home = everyClub.map(() => 0)
      for (const round of s.fixtures) {
        expect(round).toHaveLength(format.teams / 2)
        expect(round.flatMap((f) => [f.home, f.away]).sort((x, y) => x - y)).toEqual(everyClub)
        for (const f of round) {
          meetings.set(pairKey(f.home, f.away), [...(meetings.get(pairKey(f.home, f.away)) ?? []), f])
          home[f.home]++
        }
      }

      if (format.zones === 1) {
        expect(s.zones).toBeUndefined()
        expect(zoneStandings(s)).toHaveLength(1)
        expect(meetings.size).toBe((format.teams * (format.teams - 1)) / 2)
        for (const games of meetings.values()) expect(games).toHaveLength(format.zoneLegs)
        continue
      }

      // Zones: two halves of the field, every club in one, the user in zone 0.
      const zones = s.zones!
      expect(zones).toHaveLength(2)
      for (const zone of zones) expect(zone).toHaveLength(format.teams / 2)
      expect([...zones[0], ...zones[1]].sort((x, y) => x - y)).toEqual(everyClub)
      expect(zones[0]).toContain(s.userIndex)
      expect(s.userIndex).toBe(0)

      // Inside a zone: `zoneLegs` meetings with every club, home and away when there are two.
      for (const zone of zones) {
        for (const x of zone) {
          for (const y of zone) {
            if (x >= y) continue
            const games = meetings.get(pairKey(x, y)) ?? []
            expect(games, `zone pair ${x}-${y}`).toHaveLength(format.zoneLegs)
            if (format.zoneLegs === 2) expect(games.map((f) => f.home).sort((p, q) => p - q)).toEqual([x, y])
          }
        }
      }
      // Across the zones: the rest games plus the interzone rounds, never the same club twice.
      for (const club of everyClub) {
        const others = [...meetings.entries()]
          .filter(([, games]) => games.some((f) => (f.home === club || f.away === club) && zoneOf(s, f.home) !== zoneOf(s, f.away)))
        expect(others, `interzone opponents of ${club}`).toHaveLength(interzone)
        for (const [, games] of others) expect(games).toHaveLength(1)
        // Home and away are level: every club hosts half of its games.
        expect(home[club], `home games of ${club}`).toBe(rounds / 2)
      }
    }
  })

  it('the zone draw: the strongest club leads the other zone and each pair of the ranking is split', () => {
    for (const { format } of FORMATS.filter((entry) => entry.format.zones === 2)) {
      const draws = new Set<string>()
      for (const seed of SEEDS) {
        const { s } = start(format, seed)
        const ranked = s.teams.map((_, i) => i).slice(1).sort((x, y) => s.teams[y].ratings.overall - s.teams[x].ratings.overall)
        expect(zoneOf(s, ranked[0])).toBe(1)
        for (let i = 1; i + 1 < ranked.length; i += 2) {
          expect(zoneOf(s, ranked[i]), `pair ${i}`).not.toBe(zoneOf(s, ranked[i + 1]))
        }
        draws.add(JSON.stringify(s.zones))
        // The same seed draws the same zones and the same calendar.
        const again = start(format, seed).s
        expect(again.zones).toEqual(s.zones)
        expect(again.fixtures).toEqual(s.fixtures)
      }
      expect(draws.size).toBeGreaterThan(1)
    }
  })
})

describe('regular phase format: the knockout', () => {
  it('only a knockout2002 format with one leg makes every stage a single game hosted by the seed', () => {
    const stages: Stage[] = ['round16', 'quarterfinals', 'semifinals', 'final']
    for (const stage of stages) {
      expect(singleLegStage(stage, 'knockout2002')).toBe(false)
      expect(singleLegStage(stage, 'knockout2002', LIGA_MX_FORMAT)).toBe(false)
      expect(singleLegStage(stage, 'knockout2002', MLS_FORMAT)).toBe(true)
      expect(singleLegStage(stage, 'knockout2002', ARGENTINA_FORMAT)).toBe(true)
      // Another mode keeps its own rule whatever format is passed.
      expect(singleLegStage(stage, 'libertadores', MLS_FORMAT)).toBe(stage === 'final')
      expect(singleLegStage(stage, 'copadobrasil', MLS_FORMAT)).toBe(stage === 'final')
    }
    expect(seedHostsSingleLeg('knockout2002')).toBe(false)
    expect(seedHostsSingleLeg('knockout2002', LIGA_MX_FORMAT)).toBe(false)
    expect(seedHostsSingleLeg('knockout2002', MLS_FORMAT)).toBe(true)
    expect(seedHostsSingleLeg('facup', MLS_FORMAT)).toBe(false)
    const tie: Tie = { a: 0, b: 1, g1: { homeGoals: 3, awayGoals: 1 } }
    expect(singleLegGoals(tie, true)).toEqual({ a: 3, b: 1 })
    expect(singleLegGoals(tie, false)).toEqual({ a: 1, b: 3 })
    expect(singleLegGoals({ a: 0, b: 1 }, true)).toBeUndefined()
  })

  it.each(FORMATS)('$name: a user who wins every league game enters the first stage as a seed', ({ format, entry }) => {
    for (const seed of SEEDS) {
      const { s, rng } = start(format, seed)
      playLeagueWith(s, rng, goals('user', 3))
      expect(s.phase).toBe('playoffs')
      const po = s.playoffs!
      expect(po.stage).toBe(entry)
      expect(po.leg).toBe(1)
      const tables = zoneStandings(s)
      const q = format.qualifiersPerZone
      const seeds = po.seedOrder
      expect(seeds).toHaveLength(q * format.zones)
      // The seeds are the top `q` of each zone, place by place.
      for (let place = 0; place < q; place++) {
        const ofPlace = seeds.slice(place * format.zones, (place + 1) * format.zones)
        expect([...ofPlace].sort((x, y) => x - y)).toEqual(tables.map((table) => table[place].team).sort((x, y) => x - y))
        // In the upper half of the places the better record is the better seed.
        if (place < q / 2) expect(ofPlace).toEqual(sortTable(tables.map((table) => table[place]), s.league).map((row) => row.team))
      }
      // Seed i meets the mirrored seed, and in a zoned format that is a club of the other zone.
      expect(po.ties).toHaveLength(seeds.length / 2)
      po.ties.forEach((tie, i) => {
        expect(tie).toEqual({ a: seeds[i], b: seeds[seeds.length - 1 - i] })
        if (format.zones === 2) expect(zoneOf(s, tie.a), `tie ${i}`).not.toBe(zoneOf(s, tie.b))
      })
      if (format.zones === 2) {
        // A zone winner meets the 8th of the other zone.
        for (const zone of [0, 1]) {
          const tie = po.ties.find((t) => t.a === tables[zone][0].team)!
          expect(tie.b).toBe(tables[1 - zone][q - 1].team)
        }
      }
      // The user won his zone, so he is one of the two first seeds.
      expect(seeds.indexOf(s.userIndex)).toBeLessThan(format.zones)
    }
  })

  it.each(FORMATS)('$name: a perfect run is exactly the games of the format, and the seed hosts the single games', ({ format, games, rounds }) => {
    const { s, rng } = start(format, 2)
    playLeagueWith(s, rng, goals('user', 2))
    expect(s.history).toHaveLength(rounds)
    let guard = 0
    while (s.phase === 'playoffs' && guard++ < 20) {
      const po = s.playoffs!
      const { stage, leg } = po
      const pending = playPlayoffLegPartial(s, rng)
      const tie = po.ties.find((t) => t.a === s.userIndex || t.b === s.userIndex)!
      // The user is the best seed of the field all the way: he is always side a.
      expect(tie.a).toBe(s.userIndex)
      if (format.knockoutLegs === 1) {
        expect(leg).toBe(1)
        expect(pending.home, stage).toBe(true)
        expect(pending.label).not.toMatch(/—/)
      } else {
        expect(pending.home, `${stage} leg ${leg}`).toBe(leg === 2) // the seed decides at home
      }
      const match = commitUserPlayoffMatch(s, pending, goals('user', 1), rng)
      expect(match.home).toBe(pending.home)
      // Every other tie of the round followed the same rule.
      const played = s.phase === 'playoffs' && s.playoffs!.stage === stage ? po.ties : po.rounds!.at(-1)!.ties
      for (const other of played) {
        if (format.knockoutLegs === 1) {
          expect(other.g2).toBeUndefined()
          expect(other.winner).toBeDefined()
        }
      }
    }
    expect(s.phase).toBe('champion')
    expect(s.history).toHaveLength(games)
    expect(s.history.every((m) => m.score.homeGoals !== m.score.awayGoals)).toBe(true)
    expect(s.playoffs!.rounds!.map((round) => round.stage)).toEqual(
      (['round16', 'quarterfinals', 'semifinals', 'final'] as Stage[]).slice(format.zones === 2 ? 0 : 1),
    )
  })

  it('a single game decided at the seed\'s ground: the home goals are the seed\'s, and a draw goes to penalties', () => {
    const { s, rng } = start(ARGENTINA_FORMAT, 4)
    playLeagueWith(s, rng, goals('user', 3))
    const po = s.playoffs!
    // The seed loses 0-1 at home: the lower seed goes through.
    const lost = commitUserPlayoffMatch(s, playPlayoffLegPartial(s, rng), goals('opp', 1), rng)
    expect(lost).toMatchObject({ home: true, score: { homeGoals: 0, awayGoals: 1 }, tieOutcome: 'eliminated' })
    expect(s.phase).toBe('eliminated')
    const tie = po.rounds![0].ties.find((t) => t.a === s.userIndex)!
    expect(tie.winner).toBe(tie.b)
    expect(singleLegGoals(tie, true)).toEqual({ a: 0, b: 1 })

    const again = start(ARGENTINA_FORMAT, 4)
    playLeagueWith(again.s, again.rng, goals('user', 3))
    const drawn = commitUserPlayoffMatch(again.s, playPlayoffLegPartial(again.s, again.rng), [], again.rng)
    expect(drawn.pens).toBeDefined()
    expect(drawn.et).toBeUndefined() // decideSingle as it is: knockout2002 has no extra time
    expect(drawn.tieOutcome).toBe(drawn.pens!.won ? 'advanced' : 'eliminated')
  })

  it('Liga MX keeps the 2002 rule over two legs: a level aggregate goes to the better campaign', () => {
    const { s, rng } = start(LIGA_MX_FORMAT, 3)
    playLeagueWith(s, rng, goals('user', 3))
    const first = commitUserPlayoffMatch(s, playPlayoffLegPartial(s, rng), [], rng)
    expect(first.home).toBe(false)
    expect(s.playoffs!.leg).toBe(2)
    const second = commitUserPlayoffMatch(s, playPlayoffLegPartial(s, rng), [], rng)
    expect(second).toMatchObject({ home: true, tieOutcome: 'advanced', aggregate: { us: 0, them: 0 } })
    expect(second.pens).toBeUndefined()
    expect(s.playoffs!.rounds![0].ties.find((t) => t.a === s.userIndex)!.decidedByCampaign).toBe(true)
    expect(s.playoffs!.stage).toBe('semifinals')
  })

  it.each(FORMATS)('$name: a user outside the top of his zone ends failed', ({ format, rounds }) => {
    const { s, rng } = start(format, 1)
    playLeagueWith(s, rng, goals('opp', 3))
    expect(s.history).toHaveLength(rounds)
    expect(s.phase).toBe('failed')
    expect(s.playoffs).toBeUndefined()
    const userZone = zoneStandings(s).find((table) => table.some((row) => row.team === s.userIndex))!
    expect(userZone.findIndex((row) => row.team === s.userIndex)).toBeGreaterThanOrEqual(format.qualifiersPerZone)
  })

  it.each(FORMATS)('$name: seeded seasons play to the end', ({ format, rounds, games, entry }) => {
    const phases = new Set<string>()
    for (const seed of SEEDS) {
      const { s, rng } = start(format, seed)
      let guard = 0
      while (s.phase === 'league' && guard++ < 80) playLeagueRound(s, rng)
      expect(s.round).toBe(rounds)
      expect(s.history).toHaveLength(rounds)
      // The zone tables hold every club once and every club played every round.
      expect(zoneStandings(s).flat().map((row) => row.team).sort((x, y) => x - y)).toEqual(s.teams.map((_, i) => i))
      for (const row of s.table) expect(row.w + row.d + row.l).toBe(rounds)
      if (s.phase === 'playoffs') expect(s.playoffs!.stage).toBe(entry)
      guard = 0
      while (s.phase === 'playoffs' && guard++ < 20) {
        const po = s.playoffs!
        const { stage, leg } = po
        const userTie = po.ties.find((t) => t.a === s.userIndex || t.b === s.userIndex)!
        const match = playPlayoffLeg(s, rng)!
        if (format.knockoutLegs === 1) {
          expect(leg, `${stage} of seed ${seed}`).toBe(1)
          expect(match.home).toBe(userTie.a === s.userIndex)
          expect(match.aggregate).toBeUndefined()
        } else {
          expect(match.home).toBe((userTie.a === s.userIndex) === (leg === 2))
        }
      }
      expect(TERMINAL, `seed ${seed} stuck in ${s.phase}`).toContain(s.phase)
      expect(s.history.length).toBeLessThanOrEqual(games)
      for (const round of s.playoffs?.rounds ?? []) {
        for (const tie of round.ties) {
          expect(tie.winner).toBeDefined()
          expect(tie.g2 === undefined).toBe(format.knockoutLegs === 1)
        }
      }
      if (s.phase === 'champion') expect(s.history).toHaveLength(games)
      phases.add(s.phase)
    }
    expect(phases.size).toBeGreaterThan(0)
  })
})

describe('regular phase format: a season with no format', () => {
  it('the 2002 Brasileirão carries neither a format nor zones', () => {
    const { s, rng } = startSeason('knockout2002', 'brasileirao', POOLS.brasileirao(), 4, 0)!
    expect(s.regularPhase).toBeUndefined()
    expect(s.zones).toBeUndefined()
    expect('regularPhase' in s).toBe(false)
    expect('zones' in s).toBe(false)
    expect(s.teams).toHaveLength(26)
    expect(s.fixtures).toHaveLength(25)
    expect(zoneStandings(s)).toEqual([sortTable(s.table, s.league)])
    playLeagueWith(s, rng, goals('user', 3))
    expect(s.playoffs).toMatchObject({ stage: 'quarterfinals', leg: 1 })
    const seeds = s.playoffs!.seedOrder
    expect(seeds).toEqual(sortTable(s.table, s.league).slice(0, 8).map((row) => row.team))
    expect(s.playoffs!.ties).toEqual([0, 1, 2, 3].map((i) => ({ a: seeds[i], b: seeds[7 - i] })))
    // The lower seed still hosts the first leg, and no stage is a single game.
    expect(playPlayoffLegPartial(s, rng).home).toBe(false)
  })

  it('only the MLS, Liga MX and Argentina rows have a format: every other league plays the formats it had', () => {
    const withFormat = Object.entries(LEAGUES).filter(([, row]) => row.regularPhase !== undefined).map(([league]) => league)
    expect(withFormat).toEqual(['mls', 'ligamx', 'argentina'])
    expect(LEAGUES.mls.regularPhase).toBe(MLS_FORMAT)
    expect(LEAGUES.ligamx.regularPhase).toBe(LIGA_MX_FORMAT)
    expect(LEAGUES.argentina.regularPhase).toBe(ARGENTINA_FORMAT)
    // A league with a format plays nothing else.
    for (const league of withFormat) expect(LEAGUES[league as keyof typeof LEAGUES].modes, league).toEqual(['knockout2002'])
    // The only pool that played the mode before keeps the 2002 Brasileirão.
    expect(LEAGUES.brasileirao.modes).toContain('knockout2002')
    expect(LEAGUES.brasileirao.regularPhase).toBeUndefined()
  })
})
