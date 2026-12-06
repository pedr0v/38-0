import type { CareerState, CompleteCareerSeasonInput, CreateCareerInput } from './types'
import { careerDivisionTeams } from './calendar'
import { adjustMorale, appendCareerNews, evaluateBoardSeason, initialBoardState } from './clubLife'
import { initialCareerDivision, initialCareerFinances, mergeCareerRoster, settleCareerSeason } from './economy'
import { MIN_CAREER_SQUAD_SIZE } from './market'
import { initialCareerTactics } from './tactics'
import { youthIntakeFor } from './youth'

export function createCareer(input: CreateCareerInput): CareerState {
  const managerName = input.managerName.trim()
  const clubName = input.clubName.trim()
  const rawClubId = input.clubId === undefined ? 'custom' : input.clubId.trim()
  if (!managerName || !clubName || !rawClubId) throw new Error('career-details-required')
  if (!Number.isInteger(input.seed) || input.seed < 0 || input.seed > 0xffffffff) throw new Error('career-seed-invalid')
  const division = input.division ?? initialCareerDivision(rawClubId)

  return {
    schema: 1,
    id: input.id ?? `career-${input.seed.toString(36)}-${Date.now().toString(36)}`,
    seed: input.seed,
    createdAt: input.createdAt ?? new Date().toISOString(),
    managerName: managerName.slice(0, 40),
    clubId: rawClubId,
    clubName: clubName.slice(0, 80),
    ...(input.region ? { region: input.region } : {}),
    division,
    seasonNumber: 1,
    status: 'ready',
    matchesPlayedInSeason: 0,
    lastMatchRevenue: null,
    seasons: [],
    squad: [],
    finances: initialCareerFinances(rawClubId, division),
    training: { focus: 'balanced', intensity: 'normal' },
    trainingWeeksUsed: 0,
    lastTrainingReport: [],
    academy: [],
    marketOffers: [],
    board: initialBoardState(division),
    morale: 65,
    news: [],
    scouts: [],
    activeScoutMissions: [],
    pendingPress: null,
    tactics: initialCareerTactics(),
  }
}

export function beginCareerSeasonDraft(career: CareerState, seed: number): CareerState {
  if (career.status !== 'ready') throw new Error('career-season-already-active')
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('career-seed-invalid')
  return { ...career, status: 'drafting', activeSeed: seed }
}

export function startCareerSeason(career: CareerState, seed: number): CareerState {
  if (career.status !== 'drafting' || career.activeSeed !== seed) throw new Error('career-draft-mismatch')
  return {
    ...career,
    status: 'in-season',
    matchesPlayedInSeason: 0,
    lastMatchRevenue: null,
    activeScoutMissions: [],
    pendingPress: null,
  }
}

export function beginCareerSeasonFromSquad(career: CareerState, seed: number): CareerState {
  if (career.status !== 'ready' || career.squad.length < MIN_CAREER_SQUAD_SIZE) throw new Error('career-squad-incomplete')
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('career-seed-invalid')
  return {
    ...career,
    status: 'in-season',
    activeSeed: seed,
    matchesPlayedInSeason: 0,
    lastMatchRevenue: null,
    activeScoutMissions: [],
    pendingPress: null,
  }
}

/**
 * Completes only the active season. The seed makes the write idempotent when
 * React replays an effect or a terminal save is restored after a reload.
 */
export function completeCareerSeason(
  career: CareerState,
  input: CompleteCareerSeasonInput,
): CareerState | null {
  if (career.status !== 'in-season' || career.activeSeed !== input.seed) return null
  const summary = {
    seasonNumber: career.seasonNumber,
    seed: input.seed,
    outcome: input.outcome,
    matches: Math.max(0, Math.trunc(input.matches)),
    finishedAt: input.finishedAt ?? new Date().toISOString(),
    position: Math.max(1, Math.min(30, Math.trunc(input.position))),
    division: career.division,
  }
  const relegateFrom = careerDivisionTeams(career.region) >= 30 ? 27 : 17
  const divisionAfter = career.division === 'B' && summary.position <= 4
    ? 'A'
    : career.division === 'A' && summary.position >= relegateFrom ? 'B' : career.division
  const movement = divisionAfter === career.division ? undefined : divisionAfter === 'A' ? 'promoted' : 'relegated'
  const updatedRoster = mergeCareerRoster(career.seed, input.roster ?? career.squad, career.squad)
  const settlement = settleCareerSeason(
    career.finances,
    career.division,
    divisionAfter,
    career.seasonNumber,
    input.matches,
    input.outcome,
    updatedRoster,
    career.seed,
    career.matchesPlayedInSeason,
  )
  const avgOverall = settlement.squad.length > 0
    ? settlement.squad.reduce((sum, player) => sum + player.overall, 0) / settlement.squad.length
    : 70
  const boardEval = evaluateBoardSeason(
    career.board,
    career.division,
    divisionAfter,
    summary.position,
    input.outcome,
    avgOverall,
  )
  const financesWithBonus = boardEval.bonus > 0
    ? {
        ...settlement.finances,
        transferBudget: Math.min(settlement.finances.cash, settlement.finances.transferBudget + boardEval.bonus),
      }
    : settlement.finances
  const moraleDelta = input.outcome === 'champion'
    ? 15
    : movement === 'relegated'
      ? -15
      : boardEval.metObjective
        ? 8
        : -10
  let news = appendCareerNews(career.news, {
    id: `news:${career.seasonNumber}:season-end`,
    seasonNumber: career.seasonNumber,
    kind: 'season-end',
    subject: career.clubName,
    detail: `${summary.position}:${input.outcome}${movement ? `:${movement}` : ''}`,
  })
  news = appendCareerNews(news, {
    id: `news:${career.seasonNumber}:board`,
    seasonNumber: career.seasonNumber,
    kind: 'board',
    subject: boardEval.board.status,
    detail: `${boardEval.metObjective ? 'met' : 'missed'}:${boardEval.board.confidence}`,
  })
  const ready: CareerState = { ...career }
  delete ready.activeSeed
  return {
    ...ready,
    seasonNumber: career.seasonNumber + 1,
    status: 'ready',
    matchesPlayedInSeason: 0,
    lastMatchRevenue: null,
    division: divisionAfter,
    seasons: [...career.seasons, {
      ...summary,
      divisionAfter,
      ...(movement ? { movement } : {}),
      ...(settlement.departures.length > 0 ? { departures: settlement.departures } : {}),
      ...(input.competitions ? { competitions: input.competitions } : {}),
    }],
    squad: settlement.squad,
    finances: financesWithBonus,
    trainingWeeksUsed: 0,
    academy: [...career.academy, ...youthIntakeFor(career)].slice(-8),
    marketOffers: [],
    board: boardEval.board,
    morale: adjustMorale(career.morale, moraleDelta),
    news,
    scouts: [],
    activeScoutMissions: [],
    pendingPress: null,
    tactics: {
      ...career.tactics,
      familiarity: Math.min(100, career.tactics.familiarity + 10),
    },
  }
}
