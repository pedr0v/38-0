import { CLUBS } from '../data/clubs'
import type { RosterPlayer } from '../engine/roster'
import { mulberry32 } from '../engine/rng'
import type { CareerDeparture, CareerDivision, CareerFinances, CareerPlayer, CareerSeasonSummary } from './types'

const moneyStep = 10_000
const roundedMoney = (value: number) => Math.round(value / moneyStep) * moneyStep
const roundedWage = (value: number) => Math.round(value / 1_000) * 1_000

function hashString(value: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

export function initialCareerFinances(clubId: string, division?: CareerDivision): CareerFinances {
  const tier = CLUBS.find((club) => club.id === clubId)?.tier
  const topFlight = division ? division === 'A' : tier === 'A'
  return {
    cash: topFlight ? 9_500_000 : 2_800_000,
    transferBudget: topFlight ? 3_200_000 : 800_000,
    wageBudget: topFlight ? 950_000 : 400_000,
    ledger: [],
  }
}

export function initialCareerDivision(clubId: string): CareerDivision {
  return CLUBS.find((club) => club.id === clubId)?.tier === 'B' ? 'B' : 'A'
}

function careerPlayer(seed: number, player: RosterPlayer): CareerPlayer {
  const id = `${player.squadId}:${player.name}`
  const rng = mulberry32((seed ^ hashString(id)) >>> 0)
  const age = 18 + Math.floor(rng() * 17)
  const roomToGrow = Math.max(0, 27 - age)
  const potential = Math.min(99, player.overall + Math.floor(rng() * (Math.min(15, roomToGrow) + 1)))
  const monthlyWage = roundedWage(2_800 * Math.exp((player.overall - 60) / 8.5))
  const ageFactor = Math.max(0.35, (35 - age) / 15)
  const marketValue = roundedMoney(monthlyWage * 12 * (2.5 + (potential - player.overall) * 0.3) * ageFactor)

  return {
    ...player,
    id,
    age,
    potential,
    marketValue,
    monthlyWage,
    contractYears: 2 + Math.floor(rng() * 3),
  }
}

export function careerPlayersFromRoster(seed: number, roster: readonly RosterPlayer[]): CareerPlayer[] {
  return roster.map((player) => careerPlayer(seed, player))
}

export function mergeCareerRoster(
  seed: number,
  roster: readonly RosterPlayer[],
  previous: readonly CareerPlayer[],
): CareerPlayer[] {
  const known = new Map(previous.map((player) => [player.id, player]))
  return roster.map((player) => {
    const id = `${player.squadId}:${player.name}`
    const profile = known.get(id) ?? careerPlayer(seed, player)
    return { ...profile, ...player, id, age: profile.age, potential: profile.potential,
      marketValue: profile.marketValue, monthlyWage: profile.monthlyWage, contractYears: profile.contractYears }
  })
}

export const monthlyWageBill = (squad: readonly CareerPlayer[]): number =>
  squad.reduce((total, player) => total + player.monthlyWage, 0)

export function renewCareerPlayer(
  squad: readonly CareerPlayer[],
  finances: CareerFinances,
  playerId: string,
): { squad: CareerPlayer[]; finances: CareerFinances } | null {
  const index = squad.findIndex((player) => player.id === playerId)
  if (index < 0) return null
  const player = squad[index]
  if (player.contractYears >= 5) return null
  const renewed = { ...player, contractYears: Math.min(5, player.contractYears + 2), monthlyWage: roundedWage(player.monthlyWage * 1.15) }
  const nextSquad = squad.slice()
  nextSquad[index] = renewed
  if (monthlyWageBill(nextSquad) > finances.wageBudget) return null
  return { squad: nextSquad, finances }
}

function estimatedMarketValue(age: number, overall: number, potential: number, monthlyWage: number): number {
  const ageFactor = Math.max(0.35, (35 - age) / 15)
  return roundedMoney(monthlyWage * 12 * (2.5 + Math.max(0, potential - overall) * 0.3) * ageFactor)
}

function shouldRetire(seed: number, seasonNumber: number, player: CareerPlayer, nextAge: number): boolean {
  if (nextAge >= 38) return true
  if (nextAge < 36) return false
  const rng = mulberry32((seed ^ hashString(`${seasonNumber}:${player.id}:retire`)) >>> 0)
  return rng() < (nextAge === 37 ? 0.55 : 0.3)
}

export function settleCareerSeason(
  finances: CareerFinances,
  division: CareerDivision,
  nextDivision: CareerDivision,
  seasonNumber: number,
  matches: number,
  outcome: CareerSeasonSummary['outcome'],
  squad: readonly CareerPlayer[],
  seed = 0,
  matchesSettledInSeason = 0,
): { finances: CareerFinances; squad: CareerPlayer[]; departures: CareerDeparture[] } {
  const tv = division === 'A' ? 4_500_000 : 1_800_000
  const sponsorship = division === 'A' ? 2_800_000 : 1_100_000
  const gate = Math.max(0, matches) * (division === 'A' ? 75_000 : 28_000)
  const prize = outcome === 'champion' ? (division === 'A' ? 5_500_000 : 2_600_000) : (division === 'A' ? 900_000 : 400_000)
  const revenue = tv + sponsorship + gate + prize
  // Monthly wages are already settled every 4 matches during a live campaign; only settle remaining months here.
  const settledMonths = Math.min(12, Math.max(0, Math.floor(matchesSettledInSeason / 4)))
  const remainingMonths = Math.max(0, 12 - settledMonths)
  const wages = monthlyWageBill(squad) * remainingMonths
  const net = revenue - wages
  const cash = finances.cash + net
  const transferBudget = Math.max(0, Math.min(cash, finances.transferBudget + Math.max(0, net * 0.25)))
  const entry = { seasonNumber, revenue, wages, net, cashAfter: cash }

  const departures: CareerDeparture[] = []
  const nextSquad: CareerPlayer[] = []
  for (const player of squad) {
    const nextAge = player.age + 1
    const nextContract = Math.max(0, player.contractYears - 1)
    if (shouldRetire(seed, seasonNumber, player, nextAge)) {
      departures.push({ playerName: player.name, reason: 'retired' })
      continue
    }
    if (nextContract === 0) {
      departures.push({ playerName: player.name, reason: 'contract-expired' })
      continue
    }
    nextSquad.push({
      ...player,
      age: nextAge,
      contractYears: nextContract,
      marketValue: estimatedMarketValue(nextAge, player.overall, player.potential, player.monthlyWage),
      yellowCards: 0,
      suspendedGames: 0,
      injuredGames: 0,
      fatigue: 0,
    })
  }

  const baseWageBudget = nextDivision === 'A' ? 950_000 : 400_000
  const activePayrollFloor = roundedWage(monthlyWageBill(nextSquad) * 1.05)
  return {
    finances: {
      cash,
      transferBudget,
      wageBudget: Math.max(baseWageBudget, activePayrollFloor),
      ledger: [...finances.ledger, entry].slice(-10),
    },
    squad: nextSquad,
    departures,
  }
}
