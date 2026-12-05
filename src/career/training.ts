import { mulberry32 } from '../engine/rng'
import { adjustMorale, appendCareerNews } from './clubLife'
import type { CareerPlayer, CareerState, TrainingGrowthEntry, TrainingPlan } from './types'

export const MAX_TRAINING_WEEKS_PER_SEASON = 4

function hashString(value: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

function positionGroup(player: CareerPlayer): 'attack' | 'defense' | 'midfield' {
  if (player.pos.some((pos) => ['CA', 'PD', 'PE'].includes(pos))) return 'attack'
  if (player.pos.some((pos) => ['LD', 'LE', 'ZAG'].includes(pos))) return 'defense'
  return 'midfield'
}

function focusMultiplier(player: CareerPlayer, focus: TrainingPlan['focus']): number {
  if (focus === 'balanced') return 1
  return positionGroup(player) === focus ? 1.5 : 0.65
}

export function applyCareerTrainingDetailed(
  squad: readonly CareerPlayer[],
  plan: TrainingPlan,
  seed: number,
  seasonNumber: number,
  weekIndex = 0,
): { squad: CareerPlayer[]; report: TrainingGrowthEntry[] } {
  const intensity = plan.intensity === 'light' ? 0.45 : plan.intensity === 'intense' ? 1.35 : 1
  const weekScale = weekIndex > 0 ? 0.55 : 1
  const report: TrainingGrowthEntry[] = []
  const nextSquad = squad.map((player) => {
    const fatigueDelta = plan.intensity === 'light' ? -6 : plan.intensity === 'intense' ? 8 : 3
    const fatigue = weekIndex > 0
      ? Math.max(0, Math.min(100, player.fatigue + fatigueDelta))
      : (plan.intensity === 'light' ? 0 : plan.intensity === 'intense' ? 10 : 4)
    if (player.overall >= player.potential || player.age > 30) return { ...player, fatigue }
    const stream = mulberry32((seed ^ hashString(`${seasonNumber}:${weekIndex}:${player.id}:training`)) >>> 0)
    const baseChance = player.age <= 22 ? 0.4 : player.age <= 26 ? 0.24 : 0.1
    const chance = Math.min(0.9, baseChance * intensity * weekScale * focusMultiplier(player, plan.focus))
    if (stream() >= chance) return { ...player, fatigue }
    const growth = weekIndex === 0 && player.age <= 20 && stream() < 0.18 ? 2 : 1
    const nextOverall = Math.min(player.potential, player.overall + growth)
    if (nextOverall > player.overall) {
      report.push({
        playerId: player.id,
        playerName: player.name,
        fromOverall: player.overall,
        toOverall: nextOverall,
        delta: nextOverall - player.overall,
      })
    }
    return { ...player, overall: nextOverall, fatigue }
  })
  return { squad: nextSquad, report }
}

/**
 * One offseason training block. It uses a career-specific stream, never match RNG,
 * and only raises the player's rating up to their estimated potential.
 */
export function applyCareerTraining(
  squad: readonly CareerPlayer[],
  plan: TrainingPlan,
  seed: number,
  seasonNumber: number,
): CareerPlayer[] {
  return applyCareerTrainingDetailed(squad, plan, seed, seasonNumber, 0).squad
}

/**
 * Runs a weekly training session (up to MAX_TRAINING_WEEKS_PER_SEASON per season).
 * Builds tactical familiarity, develops players credibly, and impacts squad morale.
 */
export function runCareerTrainingWeek(career: CareerState): CareerState | null {
  if (career.status !== 'ready' || career.squad.length === 0) return null
  if (career.trainingWeeksUsed >= MAX_TRAINING_WEEKS_PER_SEASON) return null
  const nextWeek = career.trainingWeeksUsed + 1
  const { squad, report } = applyCareerTrainingDetailed(
    career.squad,
    career.training,
    career.seed,
    career.seasonNumber,
    nextWeek,
  )
  const moraleDelta = career.training.intensity === 'light' ? 4 : career.training.intensity === 'intense' ? -3 : 1
  const nextFamiliarity = Math.min(100, career.tactics.familiarity + 6)
  let news = career.news
  if (report.length > 0) {
    const highlight = report[0]
    news = appendCareerNews(news, {
      id: `news:${career.seasonNumber}:training:${nextWeek}`,
      seasonNumber: career.seasonNumber,
      kind: 'training',
      subject: highlight.playerName,
      detail: `${highlight.fromOverall}->${highlight.toOverall}`,
    })
  }
  return {
    ...career,
    squad,
    trainingWeeksUsed: nextWeek,
    lastTrainingReport: report,
    morale: adjustMorale(career.morale, moraleDelta),
    tactics: { ...career.tactics, familiarity: nextFamiliarity },
    news,
  }
}
