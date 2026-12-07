import type { Pos } from '../data/types'
import { adjustMorale, appendCareerNews } from './clubLife'
import type { CareerPlayer, CareerState, YouthProspect } from './types'
import { monthlyWageBill } from './economy'

const YOUTH_POSITIONS: readonly Pos[][] = [
  ['GOL'], ['LD'], ['ZAG'], ['ZAG'], ['LE'], ['VOL'], ['MEI'], ['PD'], ['PE'], ['CA'],
]

export function youthIntakeFor(career: CareerState): YouthProspect[] {
  const season = career.seasonNumber
  return [0, 1].map((index) => {
    const pos = YOUTH_POSITIONS[(career.seed + season * 7 + index * 3) % YOUTH_POSITIONS.length]
    const overall = 50 + ((career.seed >>> (index * 5)) % 10)
    const potential = Math.min(89, overall + 10 + ((career.seed >>> (index * 9 + 3)) % 14))
    const age = 16 + ((career.seed >>> (index * 7 + 1)) % 3)
    const id = `youth:${career.id}:${season}:${index + 1}`
    return {
      id,
      name: `${career.clubName} Sub-20 ${index + 1}`,
      pos: [...pos],
      age,
      overall,
      potential,
      marketValue: 180_000 + Math.max(0, potential - 50) * 35_000,
      monthlyWage: 4_000 + Math.max(0, overall - 50) * 350,
      year: 2026 + season - 1,
    }
  })
}

export function promoteYouthProspect(career: CareerState, prospectId: string): CareerState | null {
  const prospect = career.academy.find((entry) => entry.id === prospectId)
  if (!prospect || career.squad.length >= 25) return null
  const player: CareerPlayer = {
    id: prospect.id,
    name: prospect.name,
    pos: prospect.pos,
    overall: prospect.overall,
    club: career.clubName,
    year: prospect.year,
    squadId: prospect.id,
    yellowCards: 0,
    suspendedGames: 0,
    injuredGames: 0,
    fatigue: 0,
    age: prospect.age,
    potential: prospect.potential,
    marketValue: prospect.marketValue,
    monthlyWage: prospect.monthlyWage,
    contractYears: 3,
  }
  const squad = [...career.squad, player]
  if (monthlyWageBill(squad) > career.finances.wageBudget) return null
  return {
    ...career,
    squad,
    academy: career.academy.filter((entry) => entry.id !== prospectId),
    morale: adjustMorale(career.morale, 2),
    news: appendCareerNews(career.news, {
      id: `news:${career.seasonNumber}:youth:${prospect.id}`,
      seasonNumber: career.seasonNumber,
      kind: 'youth',
      subject: prospect.name,
      detail: `${prospect.overall}:${prospect.potential}`,
    }),
  }
}
