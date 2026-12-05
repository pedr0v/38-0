import type { Squad } from '../data/types'
import type { RosterPlayer } from '../engine/roster'
import { mulberry32 } from '../engine/rng'
import { adjustMorale, appendCareerNews, runCareerScoutMission, SCOUT_MISSION_COST } from './clubLife'
import { monthlyWageBill } from './economy'
import type {
  CareerPlayer,
  CareerPressEvent,
  CareerState,
  ScoutSector,
  TrainingGrowthEntry,
} from './types'

export const SCOUT_MISSION_ROUNDS = 2

/**
 * Transfer windows open during the Opening Window (matches 0..6)
 * and the Mid-Season Window (matches 18..24).
 */
export function isCareerTransferWindowOpen(matchesPlayedInSeason: number): boolean {
  return matchesPlayedInSeason <= 6 || (matchesPlayedInSeason >= 18 && matchesPlayedInSeason <= 24)
}

export function isEmergencyFreeAgentAllowed(squad: readonly CareerPlayer[]): boolean {
  const fitCount = squad.filter((p) => p.injuredGames === 0 && p.suspendedGames === 0).length
  return fitCount < 14
}

export function startDelayedScoutMission(career: CareerState, sector: ScoutSector): CareerState | null {
  if (career.finances.cash < SCOUT_MISSION_COST) return null
  if (career.activeScoutMissions.length >= 3) return null
  const mission = {
    id: `mission:${career.seasonNumber}:${career.matchesPlayedInSeason}:${sector}:${career.activeScoutMissions.length + 1}`,
    sector,
    roundsLeft: SCOUT_MISSION_ROUNDS,
  }
  return {
    ...career,
    finances: {
      ...career.finances,
      cash: career.finances.cash - SCOUT_MISSION_COST,
      transferBudget: Math.min(career.finances.transferBudget, career.finances.cash - SCOUT_MISSION_COST),
    },
    activeScoutMissions: [...career.activeScoutMissions, mission],
  }
}

export interface AdvanceCareerMatchdayInput {
  home: boolean
  goalsFor: number
  goalsAgainst: number
  isKnockout: boolean
  recentResults: readonly ('win' | 'draw' | 'loss')[]
  playedIndices: ReadonlySet<number>
  seasonRoster: readonly RosterPlayer[]
  catalogPool?: readonly Squad[]
}

function positionGroup(player: CareerPlayer): 'attack' | 'defense' | 'midfield' {
  if (player.pos.some((pos) => ['CA', 'PD', 'PE'].includes(pos))) return 'attack'
  if (player.pos.some((pos) => ['LD', 'LE', 'ZAG'].includes(pos))) return 'defense'
  return 'midfield'
}

/**
 * Continuous FM/Brasfoot heartbeat executed after every completed match inside Season.tsx:
 * 1. Syncs live injuries, suspensions, yellow cards & fatigue from Season's manager roster.
 * 2. Credits home gate receipts on home matches, and settles monthly wages + TV every 4 matches.
 * 3. Applies weekly training (recovery vs tactical familiarity vs XP growth -> live +1 OVR level-ups!).
 * 4. Advances active 2-round scout missions and delivers completed scout reports.
 * 5. Triggers organic press conferences / dressing-room dilemmas at key moments.
 */
export function advanceCareerMatchday(
  career: CareerState,
  input: AdvanceCareerMatchdayInput,
): CareerState {
  const matchNumber = career.matchesPlayedInSeason + 1
  const rng = mulberry32((career.seed ^ Math.imul(career.seasonNumber * 97 + matchNumber, 0x85ebca6b)) >>> 0)

  // 1. Sync live match statuses (fatigue, cards, injuries) + award weekly training & match XP
  const plan = career.training
  const fatigueDelta = plan.intensity === 'light' ? -10 : plan.intensity === 'intense' ? 5 : 0
  const pressingFatigue = career.tactics.pressing === 'high' ? 5 : career.tactics.pressing === 'low' ? 0 : 2
  const growthEntries: TrainingGrowthEntry[] = []

  const syncedSquad: CareerPlayer[] = career.squad.map((existing, idx) => {
    const played = input.playedIndices.has(idx)
    const live = input.seasonRoster[idx]
    const rawFatigue = live ? live.fatigue : existing.fatigue
    // Match-prep pressing load only taxes players who actually took the pitch; bench players recover cleanly.
    const baseFatigue = played ? rawFatigue : Math.max(0, rawFatigue - pressingFatigue)
    const nextFatigue = Math.max(0, Math.min(100, baseFatigue + fatigueDelta))
    const yellowCards = live ? live.yellowCards : existing.yellowCards
    const suspendedGames = live ? live.suspendedGames : existing.suspendedGames
    const injuredGames = live ? live.injuredGames : existing.injuredGames
    const sectorMatch = plan.focus === 'balanced' || positionGroup(existing) === plan.focus
    const intensityMult = plan.intensity === 'intense' ? 1.55 : plan.intensity === 'light' ? 0.55 : 1.0
    const ageMult = existing.age <= 21 ? 1.65 : existing.age <= 24 ? 1.2 : existing.age <= 28 ? 0.65 : 0.2

    let xpGain = Math.round((5 + rng() * 4) * intensityMult * (sectorMatch ? 1.3 : 0.75) * ageMult)
    if (played && existing.age <= 22) xpGain += 6 // youth minutes bonus
    if (injuredGames > 0) xpGain = 0

    let nextOverall = existing.overall
    let nextXp = existing.age <= 31 && nextOverall < existing.potential ? (existing.xp ?? 0) + xpGain : 0
    if (nextOverall < existing.potential && existing.age <= 31 && nextXp >= 100) {
      nextOverall += 1
      nextXp -= 100
      growthEntries.push({
        playerId: existing.id,
        playerName: existing.name,
        fromOverall: existing.overall,
        toOverall: nextOverall,
        delta: 1,
      })
    }
    nextXp = nextOverall >= existing.potential || existing.age > 31 ? 0 : Math.max(0, Math.min(99, nextXp))

    return {
      ...existing,
      overall: nextOverall,
      xp: nextXp,
      fatigue: nextFatigue,
      yellowCards,
      suspendedGames,
      injuredGames,
    }
  })

  // 2. Matchday gate receipts (home games) + Monthly wage/TV settlement (every 4 matches)
  const moraleFactor = 0.75 + (career.morale / 100) * 0.45
  const baseGate = career.division === 'A' ? 125_000 : 48_000
  const gateRevenue = input.home
    ? Math.round((baseGate * (input.isKnockout ? 1.4 : 1.0) * moraleFactor) / 5_000) * 5_000
    : 0

  let cash = career.finances.cash + gateRevenue
  let transferBudget = career.finances.transferBudget
  let news = career.news

  if (matchNumber % 4 === 0) {
    const monthlyTvAndSponsor = career.division === 'A' ? 680_000 : 310_000
    const wages = monthlyWageBill(syncedSquad)
    const monthlyNet = monthlyTvAndSponsor - wages
    cash += monthlyNet
    if (monthlyNet > 0) {
      transferBudget = Math.min(cash, transferBudget + Math.round((monthlyNet * 0.2) / 10_000) * 10_000)
    } else {
      transferBudget = Math.max(0, Math.min(Math.max(0, cash), transferBudget))
    }
    news = appendCareerNews(news, {
      id: `news:${career.seasonNumber}:finance:m${matchNumber}`,
      seasonNumber: career.seasonNumber,
      kind: 'finance',
      subject: career.clubName,
      detail: `${monthlyNet}:${cash}`,
    })
  }

  for (const grew of growthEntries) {
    news = appendCareerNews(news, {
      id: `news:${career.seasonNumber}:lvl:${matchNumber}:${grew.playerId}`,
      seasonNumber: career.seasonNumber,
      kind: 'training',
      subject: grew.playerName,
      detail: `${grew.fromOverall}->${grew.toOverall}`,
    })
  }

  // 3. Morale & tactical familiarity progression
  const resultMorale = input.goalsFor > input.goalsAgainst ? 2 : input.goalsFor < input.goalsAgainst ? -3 : 0
  const trainingMorale = plan.intensity === 'light' ? 2 : plan.intensity === 'intense' ? -1 : 0
  const familiarityGain = plan.focus === 'balanced' ? 3 : 2

  let nextState: CareerState = {
    ...career,
    matchesPlayedInSeason: matchNumber,
    lastMatchRevenue: input.home ? gateRevenue : null,
    squad: syncedSquad,
    finances: {
      ...career.finances,
      cash,
      transferBudget,
    },
    lastTrainingReport: growthEntries.length > 0 ? growthEntries : career.lastTrainingReport,
    morale: adjustMorale(career.morale, resultMorale + trainingMorale),
    tactics: {
      ...career.tactics,
      familiarity: Math.min(100, career.tactics.familiarity + familiarityGain),
    },
    news,
  }

  // 4. Advance active 2-round scout missions
  const remainingMissions = []
  for (const mission of nextState.activeScoutMissions) {
    const left = mission.roundsLeft - 1
    if (left <= 0 && input.catalogPool && input.catalogPool.length > 0) {
      // Refund temporary cost before delegating to runCareerScoutMission (cost was paid up-front)
      const withRefund = {
        ...nextState,
        status: 'ready' as const,
        finances: { ...nextState.finances, cash: nextState.finances.cash + SCOUT_MISSION_COST },
      }
      const delivered = runCareerScoutMission(withRefund, input.catalogPool, mission.sector)
      if (delivered) {
        nextState = {
          ...nextState,
          scouts: [...delivered.scouts, ...nextState.scouts].slice(0, 9),
          news: delivered.news,
        }
      }
    } else if (left > 0) {
      remainingMissions.push({ ...mission, roundsLeft: left })
    }
  }
  nextState = { ...nextState, activeScoutMissions: remainingMissions }

  // 5. Trigger organic Press Conference / Dressing-Room Dilemma (~every 4 matches or key moments)
  if (!nextState.pendingPress) {
    let pressEvent: CareerPressEvent | null = null
    const margin = input.goalsFor - input.goalsAgainst
    const last3 = input.recentResults.slice(-3)
    const winless3 = last3.length === 3 && last3.every((r) => r !== 'win')
    const hotStreak = last3.length >= 2 && last3.every((r) => r === 'win')
    const bestStar = syncedSquad.slice().sort((a, b) => b.overall - a.overall)[0]
    const expiringStar = syncedSquad
      .filter((p) => p.contractYears <= 1)
      .sort((a, b) => b.overall - a.overall)[0]

    if (matchNumber === 1) {
      pressEvent = {
        id: `press:${career.seasonNumber}:1`,
        round: matchNumber,
        trigger: 'debut',
        subjectPlayer: bestStar?.name,
      }
    } else if (matchNumber % 4 === 0 || (margin >= 3 && matchNumber % 3 === 0)) {
      if (margin >= 3) {
        pressEvent = {
          id: `press:${career.seasonNumber}:${matchNumber}`,
          round: matchNumber,
          trigger: 'big-win',
          subjectPlayer: bestStar?.name,
        }
      } else if (winless3) {
        pressEvent = {
          id: `press:${career.seasonNumber}:${matchNumber}`,
          round: matchNumber,
          trigger: 'slump',
          subjectPlayer: bestStar?.name,
        }
      } else if (input.isKnockout) {
        pressEvent = {
          id: `press:${career.seasonNumber}:${matchNumber}`,
          round: matchNumber,
          trigger: 'knockout',
          subjectPlayer: bestStar?.name,
        }
      } else if (expiringStar) {
        pressEvent = {
          id: `press:${career.seasonNumber}:${matchNumber}`,
          round: matchNumber,
          trigger: 'star-contract',
          subjectPlayer: expiringStar.name,
        }
      } else if (hotStreak || career.board.objective === 'title' || career.board.objective === 'promotion') {
        pressEvent = {
          id: `press:${career.seasonNumber}:${matchNumber}`,
          round: matchNumber,
          trigger: 'title-race',
          subjectPlayer: bestStar?.name,
        }
      } else {
        pressEvent = {
          id: `press:${career.seasonNumber}:${matchNumber}`,
          round: matchNumber,
          trigger: 'tactical-check',
          subjectPlayer: bestStar?.name,
        }
      }
    }

    if (pressEvent) {
      nextState = { ...nextState, pendingPress: pressEvent }
    }
  }

  return nextState
}
