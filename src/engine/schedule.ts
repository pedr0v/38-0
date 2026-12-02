// Schedule via the circle method. Teams = indices 0..n-1 (n even).
export interface Fixture {
  home: number
  away: number
}

export function singleRoundRobin(n: number): Fixture[][] {
  if (!Number.isInteger(n) || n < 2 || n % 2 !== 0) {
    throw new Error(`singleRoundRobin requires an even team count of at least 2 (received ${n})`)
  }
  const teams = Array.from({ length: n }, (_, i) => i)
  const rounds: Fixture[][] = []
  const fixed = teams[0]
  let rest = teams.slice(1)
  for (let r = 0; r < n - 1; r++) {
    const round: Fixture[] = []
    const line = [fixed, ...rest]
    for (let i = 0; i < n / 2; i++) {
      const a = line[i]
      const b = line[n - 1 - i]
      // Alternates home advantage to spread it out.
      round.push(r % 2 === 0 ? { home: a, away: b } : { home: b, away: a })
    }
    rounds.push(round)
    rest = [rest[rest.length - 1], ...rest.slice(0, rest.length - 1)]
  }
  return rounds
}

export function doubleRoundRobin(n: number): Fixture[][] {
  const first = singleRoundRobin(n)
  const second = first.map((round) => round.map((f) => ({ home: f.away, away: f.home })))
  return [...first, ...second]
}

// Two zones of the same odd size m (team indices; the position of a club in its zone is its local
// index). Inside a zone a single round robin of m clubs takes m rounds and rests one club a round:
// local i meets local j in the round (i + j) mod m, and the club with 2i = round (mod m) rests. The
// club resting in zone A plays the club resting in zone B, so every club plays in every round.
//
// Every interzone game is A[i] v B[(i + shift) mod m] with a shift of its own, so no interzone
// pairing happens twice: the rest games of the first pass use shift 0, the ones of the second pass
// (zoneLegs = 2: the same m rounds with home and away swapped) shift 1, and each of the
// `interzoneRounds` full rounds the next shift. Zone B hosts the games of the even shifts and zone
// A the ones of the odd shifts, so a club alternates home and away across its interzone games.
//
// Rounds come out in the order first pass, second pass, interzone rounds; the caller shuffles them.
export function twoZoneRoundRobin(
  zoneA: readonly number[],
  zoneB: readonly number[],
  zoneLegs: 1 | 2,
  interzoneRounds: number,
): Fixture[][] {
  const m = zoneA.length
  if (zoneB.length !== m || m < 3 || m % 2 !== 1) {
    throw new Error(`twoZoneRoundRobin requires two zones of the same odd size of at least 3 (received ${zoneA.length} and ${zoneB.length})`)
  }
  if (new Set([...zoneA, ...zoneB]).size !== 2 * m) throw new Error('twoZoneRoundRobin requires every club in exactly one zone')
  if (!Number.isInteger(interzoneRounds) || interzoneRounds < 0 || zoneLegs + interzoneRounds > m) {
    throw new Error(`twoZoneRoundRobin cannot schedule ${zoneLegs} rest games and ${interzoneRounds} interzone rounds without repeating a pairing in zones of ${m}`)
  }
  // Local pairings of each round. Home: i hosts j when (j - i) mod m is odd. m is odd, so exactly
  // one of the two hosts and every club hosts (m - 1) / 2 of its m - 1 games.
  const zoneRounds: [number, number][][] = Array.from({ length: m }, () => [])
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) zoneRounds[(i + j) % m].push((j - i) % 2 === 1 ? [i, j] : [j, i])
  }
  const restOf = (round: number): number => (round * (m + 1) / 2) % m // 2 * rest = round (mod m)
  const roundOfRest = Array.from({ length: m }, () => 0)
  for (let round = 0; round < m; round++) roundOfRest[restOf(round)] = round
  const interzone = (aLocal: number, shift: number): Fixture => {
    const a = zoneA[aLocal]
    const b = zoneB[(aLocal + shift) % m]
    return shift % 2 === 0 ? { home: b, away: a } : { home: a, away: b }
  }
  const rounds: Fixture[][] = []
  for (let pass = 0; pass < zoneLegs; pass++) {
    const game = (zone: readonly number[]) => ([home, away]: [number, number]): Fixture =>
      pass === 0 ? { home: zone[home], away: zone[away] } : { home: zone[away], away: zone[home] }
    for (let round = 0; round < m; round++) {
      const rest = restOf(round)
      // Zone B plays the round in which its club at `rest + pass` rests, so the rest game of this
      // pass is the pairing of shift `pass`.
      const roundB = roundOfRest[(rest + pass) % m]
      rounds.push([...zoneRounds[round].map(game(zoneA)), ...zoneRounds[roundB].map(game(zoneB)), interzone(rest, pass)])
    }
  }
  for (let extra = 0; extra < interzoneRounds; extra++) {
    rounds.push(Array.from({ length: m }, (_, aLocal) => interzone(aLocal, zoneLegs + extra)))
  }
  return rounds
}

// Four-team Libertadores group: three first-leg matchdays, then the exact reverse order with
// mandos inverted. Local team 0 is the Pot 1 seed/user, so its opponents are A, B, C, C, B, A.
export function libertadoresGroupFixtures(): Fixture[][] {
  const first: Fixture[][] = [
    [{ home: 0, away: 1 }, { home: 3, away: 2 }],
    [{ home: 2, away: 0 }, { home: 1, away: 3 }],
    [{ home: 0, away: 3 }, { home: 2, away: 1 }],
  ]
  const second = [...first].reverse().map((round) => round.map((f) => ({ home: f.away, away: f.home })))
  return [...first, ...second]
}
