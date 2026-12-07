import type { Sim3DState } from './sim3d'

export interface PeriodEndRequest {
  minute: 45 | 90
  index: number
  addedMinutes: number
}

export interface PeriodEnding extends PeriodEndRequest {
  elapsed: number
  completed: boolean
  possession: Sim3DState['possession']
}

export function createPeriodEnding(request: PeriodEndRequest, sim: Sim3DState): PeriodEnding {
  return { ...request, elapsed: 0, completed: false, possession: sim.possession }
}

/** Let the last attack finish before the referee stops this half, or blow in midfield like real football. */
export function stepPeriodEnding(period: PeriodEnding, sim: Sim3DState, dt: number): boolean {
  if (period.completed) return false
  period.elapsed += dt
  const minimum = 3 + period.addedMinutes
  if (
    period.elapsed < minimum ||
    sim.queuedGoal ||
    sim.queuedFoul ||
    sim.queuedPenalty ||
    sim.shotWillScore ||
    sim.activeGoal ||
    sim.activeFoul ||
    sim.pendingOffside ||
    sim.foulTimer > 0 ||
    sim.offsideTimer > 0 ||
    sim.celebrationTimer > 0
  ) {
    return false
  }

  const afterGoalReset = sim.action === 'kickoff' && sim.ballState === 'kickoff-setup'
  const settledInPlay =
    sim.ballState === 'carried' &&
    sim.action !== 'kickoff' &&
    sim.action !== 'free-kick' &&
    sim.action !== 'penalty'
  const afterLastPlay = settledInPlay && (sim.action === 'save' || sim.action === 'interception')
  const ballInMidfield = settledInPlay && sim.action === 'dribble' && Math.abs(sim.ball.x) <= 15
  const safetyTimeout = settledInPlay && Math.abs(sim.ball.x) < 35 && period.elapsed >= minimum + 10

  if (!afterGoalReset && !afterLastPlay && !ballInMidfield && !safetyTimeout) return false

  period.completed = true
  sim.action = period.minute === 45 ? 'halftime' : 'fulltime'
  sim.ball.vx = 0
  sim.ball.vy = 0
  sim.ball.vz = 0
  for (const player of sim.players) {
    player.vx = 0
    player.vz = 0
  }
  return true
}

export function periodClock(period: Pick<PeriodEndRequest, 'minute' | 'addedMinutes'>, elapsed: number): string {
  const minute = Math.min(period.addedMinutes, Math.floor(elapsed / 2) + 1)
  return `${period.minute}+${minute}′`
}
