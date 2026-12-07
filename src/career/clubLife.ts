import type { Pos, Squad } from '../data/types'
import { mulberry32, shuffle } from '../engine/rng'
import { careerPlayersFromRoster } from './economy'
import type {
  BoardObjective,
  BoardStatus,
  CareerBoardState,
  CareerDivision,
  CareerMarketOffer,
  CareerNewsItem,
  CareerScoutReport,
  CareerSeasonSummary,
  CareerState,
  ScoutSector,
} from './types'

export const SCOUT_MISSION_COST = 75_000

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(value)))

export function boardStatusFor(confidence: number): BoardStatus {
  if (confidence <= 10) return 'sacked'
  if (confidence < 30) return 'under-pressure'
  return 'secure'
}

export function objectiveForDivision(division: CareerDivision, avgOverall = 0): BoardObjective {
  if (division === 'B') return 'promotion'
  if (avgOverall >= 80) return 'title'
  if (avgOverall >= 74) return 'top4'
  return 'midtable'
}

export function initialBoardState(division: CareerDivision): CareerBoardState {
  return {
    confidence: 62,
    objective: objectiveForDivision(division),
    status: 'secure',
  }
}

export function adjustMorale(morale: number, delta: number): number {
  return clamp(morale + delta, 0, 100)
}

export function appendCareerNews(
  news: readonly CareerNewsItem[],
  item: CareerNewsItem,
): CareerNewsItem[] {
  return [item, ...news].slice(0, 12)
}

export function evaluateBoardSeason(
  board: CareerBoardState,
  division: CareerDivision,
  nextDivision: CareerDivision,
  position: number,
  outcome: CareerSeasonSummary['outcome'],
  avgOverall: number,
): { board: CareerBoardState; metObjective: boolean; bonus: number } {
  const metObjective =
    outcome === 'champion' ||
    (board.objective === 'promotion' && (nextDivision === 'A' || position <= 4)) ||
    (board.objective === 'title' && position <= 2) ||
    (board.objective === 'top4' && position <= 4) ||
    (board.objective === 'midtable' && position <= 12) ||
    (board.objective === 'avoid-relegation' && position <= 16)

  const relegated = division === 'A' && nextDivision === 'B'
  const delta = outcome === 'champion'
    ? 20
    : relegated
      ? -30
      : metObjective
        ? 12
        : -18
  const confidence = clamp(board.confidence + delta, 0, 100)
  const bonus = outcome === 'champion'
    ? 1_200_000
    : metObjective
      ? (nextDivision === 'A' ? 500_000 : 220_000)
      : 0

  return {
    board: {
      confidence,
      objective: objectiveForDivision(nextDivision, avgOverall),
      status: boardStatusFor(confidence),
    },
    metObjective,
    bonus,
  }
}

function matchesSector(positions: readonly Pos[], sector: ScoutSector): boolean {
  if (sector === 'all') return true
  if (sector === 'GOL') return positions.includes('GOL')
  if (sector === 'DEF') return positions.some((pos) => pos === 'LD' || pos === 'ZAG' || pos === 'LE')
  if (sector === 'MID') return positions.some((pos) => pos === 'VOL' || pos === 'MEI')
  return positions.some((pos) => pos === 'PD' || pos === 'PE' || pos === 'CA')
}

function rosterNameKey(name: string): string {
  return name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase().replace(/[^a-z0-9]/g, '')
}

const nearestTenThousand = (value: number) => Math.round(value / 10_000) * 10_000
const nearestThousand = (value: number) => Math.round(value / 1_000) * 1_000

export function runCareerScoutMission(
  career: CareerState,
  squads: readonly Squad[],
  sector: ScoutSector = 'all',
): CareerState | null {
  if (career.status !== 'ready' || career.finances.cash < SCOUT_MISSION_COST) return null
  const ownedNames = new Set(career.squad.map((player) => rosterNameKey(player.name)))
  const listedNames = new Set(career.marketOffers.map((offer) => rosterNameKey(offer.player.name)))
  const allMatching = squads.flatMap((squad) => squad.players
    .filter((player) =>
      player.overall >= 62 &&
      matchesSector(player.pos, sector) &&
      !ownedNames.has(rosterNameKey(player.name)),
    )
    .map((player) => ({
      name: player.name,
      pos: player.pos,
      overall: player.overall,
      club: squad.club,
      year: squad.year,
      squadId: squad.id,
      legacy: player.facts.legado,
      yellowCards: 0,
      suspendedGames: 0,
      injuredGames: 0,
      fatigue: 0,
    })))
  const unlisted = allMatching.filter((p) => !listedNames.has(rosterNameKey(p.name)))
  const candidates = unlisted.length > 0 ? unlisted : allMatching
  if (candidates.length === 0) return null

  const sectorSalt = sector === 'all' ? 11 : sector === 'GOL' ? 23 : sector === 'DEF' ? 37 : sector === 'MID' ? 53 : 71
  const missionIndex = career.scouts.length + 1
  const rng = mulberry32((career.seed ^ Math.imul(career.seasonNumber * 31 + missionIndex, sectorSalt)) >>> 0)
  const picked = shuffle(candidates, rng).slice(0, 3)
  const profiled = careerPlayersFromRoster(career.seed ^ (career.seasonNumber * 17 + sectorSalt), picked)
  const reports: CareerScoutReport[] = profiled.map((player, index) => {
    const score = player.overall + (player.potential - player.overall) * 0.6 - Math.max(0, player.age - 28) * 1.5
    const grade: CareerScoutReport['grade'] = score >= 82 ? 'A' : score >= 73 ? 'B' : 'C'
    return {
      id: `scout:${career.seasonNumber}:${sector}:${player.id}:${index}`,
      player,
      sector,
      grade,
      estimatedFee: nearestTenThousand(player.marketValue * (1.0 + rng() * 0.2)),
      estimatedWage: nearestThousand(player.monthlyWage * (1.02 + rng() * 0.12)),
    }
  })

  const top = reports[0]
  return {
    ...career,
    finances: {
      ...career.finances,
      cash: career.finances.cash - SCOUT_MISSION_COST,
      transferBudget: Math.min(career.finances.transferBudget, career.finances.cash - SCOUT_MISSION_COST),
    },
    scouts: reports,
    news: appendCareerNews(career.news, {
      id: `news:${career.seasonNumber}:scout:${career.news.length + 1}`,
      seasonNumber: career.seasonNumber,
      kind: 'scout',
      subject: top.player.name,
      detail: `${top.grade}:${top.player.overall}:${top.player.potential}`,
    }),
  }
}

export function openScoutedNegotiation(career: CareerState, reportId: string): CareerState | null {
  if (career.status !== 'ready' && career.status !== 'in-season') return null
  const report = career.scouts.find((entry) => entry.id === reportId)
  if (!report) return null
  if (career.marketOffers.some((offer) => offer.player.id === report.player.id)) return career
  const offer: CareerMarketOffer = {
    id: `market:scout:${career.seasonNumber}:${report.player.id}`,
    player: report.player,
    fee: report.estimatedFee,
    monthlyWage: report.estimatedWage,
    contractYears: Math.min(5, report.player.contractYears + 1),
    negotiation: {
      status: 'open',
      round: 0,
      askingFee: report.estimatedFee,
      askingWage: report.estimatedWage,
    },
  }
  return {
    ...career,
    marketOffers: [offer, ...career.marketOffers].slice(0, 20),
    scouts: career.scouts.filter((entry) => entry.id !== reportId),
  }
}
