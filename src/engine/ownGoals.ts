import type { Rng } from './rng'
import type { XIEntry } from './sim'

export const OWN_GOALS_PER_TEAM_MATCH = 0.025

export interface OwnGoalEvent {
  minute: number
  team: 'user' | 'opp'
  scorer: string
  ownGoal: true
}

interface OwnGoalSide {
  team: 'user' | 'opp'
  xi: XIEntry[]
}

const OWN_GOAL_POS_WEIGHT: Record<string, number> = {
  ZAG: 5,
  LD: 4,
  LE: 4,
  VOL: 3,
  GOL: 2,
}

function weightedOwnGoalScorer(xi: XIEntry[], rng: Rng): XIEntry | undefined {
  const weighted = xi.flatMap((player) => {
    const weight = OWN_GOAL_POS_WEIGHT[player.pos] ?? 1
    return Array.from({ length: weight }, () => player)
  })
  if (weighted.length === 0) return undefined
  return weighted[Math.floor(rng() * weighted.length)]
}

function freeMinute(candidate: number, from: number, to: number, blocked?: Set<number>): number {
  if (!blocked?.has(candidate)) return candidate
  for (let offset = 1; offset <= to - from; offset++) {
    const later = candidate + offset
    if (later <= to && !blocked.has(later)) return later
    const earlier = candidate - offset
    if (earlier >= from && !blocked.has(earlier)) return earlier
  }
  return candidate
}

export function simulateOwnGoalEvents(
  sides: OwnGoalSide[],
  fromMin: number,
  toMin: number,
  rng: Rng,
  blockedMinutes?: Set<number>,
): OwnGoalEvent[] {
  const dur = Math.max(0, toMin - fromMin)
  if (dur <= 0) return []
  const frac = dur / 90
  const span = Math.max(1, toMin - fromMin + 1)
  const events: OwnGoalEvent[] = []
  for (const side of sides) {
    if (rng() >= OWN_GOALS_PER_TEAM_MATCH * frac) continue
    const scorer = weightedOwnGoalScorer(side.xi, rng)
    if (!scorer) continue
    const minute = freeMinute(fromMin + Math.floor(rng() * span), fromMin, toMin, blockedMinutes)
    events.push({
      minute,
      team: side.team === 'user' ? 'opp' : 'user',
      scorer: scorer.name,
      ownGoal: true,
    })
  }
  return events.sort((a, b) => a.minute - b.minute)
}
