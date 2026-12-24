// Interactive Manager Mode match: the game is simulated in segments.
// Paused and changed the team? The rest of the match is re-simulated with the new team —
// the change genuinely alters the game.
import type { MatchIncident } from './roster'
import { poisson, type Rng } from './rng'
import type { GoalEvent } from './season'
import type { RegularPhaseFormat } from './leagues'
import { openPlayXgAfterPenaltyDebit, simulatePenaltyIncidents } from './penalties'
import { simulateOwnGoalEvents } from './ownGoals'
import { hardCaps, matchLambdas, pickAssist, pickScorers, type Mode, type XIEntry } from './sim'
import type { TeamInfo } from './team'

// Playing a man down (real red-card statistics):
// the 10-man team creates ~35% less and concedes ~40% more.
const RED_CARD_ATK_MULT = 0.65
const RED_CARD_DEF_MULT = 1.4

// Substitutions per era: the 2002 Brasileirão allows the 3 of its time; modern competitions (round
// robin, Copa do Brasil), 5. A season of the same mode that plays a regular phase + knockout format
// of its own (`season.regularPhase`, set by its league row) is a modern league: 5.
export function maxSubstitutions(mode: Mode, regularPhase?: RegularPhaseFormat): number {
  return mode === 'knockout2002' && !regularPhase ? 3 : 5
}

export interface SegmentResult {
  goals: GoalEvent[]
  incidents: MatchIncident[] // narrated penalties (converted or not)
}

export function simulateSegment(
  user: TeamInfo,
  opp: TeamInfo,
  userAtHome: boolean,
  userXI: XIEntry[],
  oppXI: XIEntry[],
  fromMin: number,
  toMin: number,
  userForm: number,
  oppForm: number,
  sentOff: number,
  rng: Rng,
  neutral = false,
): SegmentResult {
  const homeT = userAtHome ? user : opp
  const awayT = userAtHome ? opp : user
  const lam = matchLambdas(homeT, awayT, neutral)
  const caps = hardCaps(homeT, awayT)
  // Day form respects the same hard cap as the league sim; red cards punish on top of it.
  let lu = Math.min(userAtHome ? caps.home : caps.away, (userAtHome ? lam.home : lam.away) * userForm)
  let lo = Math.min(userAtHome ? caps.away : caps.home, (userAtHome ? lam.away : lam.home) * oppForm)
  if (sentOff > 0) {
    lu *= Math.pow(RED_CARD_ATK_MULT, sentOff)
    lo *= Math.pow(RED_CARD_DEF_MULT, sentOff)
  }
  lu = openPlayXgAfterPenaltyDebit(lu)
  lo = openPlayXgAfterPenaltyDebit(lo)
  const dur = Math.max(0, toMin - fromMin)
  const frac = dur / 90
  const freeMinute = (candidate: number, blocked: Set<number>): number => {
    if (!blocked.has(candidate)) return candidate
    for (let offset = 1; offset <= dur; offset++) {
      const later = candidate + offset
      if (later <= toMin && !blocked.has(later)) return later
      const earlier = candidate - offset
      if (earlier > fromMin && !blocked.has(earlier)) return earlier
    }
    return candidate
  }
  const minute = (blocked: Set<number>) => freeMinute(fromMin + 1 + Math.floor(rng() * Math.max(1, dur)), blocked)
  const goals: GoalEvent[] = []
  const incidents: MatchIncident[] = []

  const penalties = simulatePenaltyIncidents([
    { team: 'user', xi: userXI, opponentXI: oppXI },
    { team: 'opp', xi: oppXI, opponentXI: userXI },
  ], fromMin, toMin, rng)
  const blocked = new Set(penalties.incidents.map((incident) => incident.minute))

  for (const name of pickScorers(userXI, poisson(lu * frac, rng), rng)) {
    goals.push({ minute: minute(blocked), team: 'user', scorer: name, assist: pickAssist(userXI, name, rng) ?? undefined })
  }
  for (const name of pickScorers(oppXI, poisson(lo * frac, rng), rng)) {
    goals.push({ minute: minute(blocked), team: 'opp', scorer: name, assist: pickAssist(oppXI, name, rng) ?? undefined })
  }
  goals.push(...simulateOwnGoalEvents([
    { team: 'user', xi: userXI },
    { team: 'opp', xi: oppXI },
  ], fromMin + 1, toMin, rng, blocked))
  goals.push(...penalties.goals)
  incidents.push(...penalties.incidents)
  return { goals: goals.sort((a, b) => a.minute - b.minute), incidents }
}

// After an in-game change: keep what already happened and re-roll the future. `kept` is what stays
// although its minute is still to come; it keeps its place among the moments of the same minute.
export function mergeResimulation(
  currentEvents: GoalEvent[],
  currentIncidents: MatchIncident[],
  clock: number,
  newSegment: SegmentResult,
  kept: ReadonlySet<GoalEvent | MatchIncident> = new Set(),
): { events: GoalEvent[]; incidents: MatchIncident[] } {
  const isPenalty = (n: MatchIncident) => n.icon === '⚪' || n.icon === '🧤' || (n.icon === '⚽' && !!n.team)
  return {
    events: [...currentEvents.filter((e) => e.minute <= clock || kept.has(e)), ...newSegment.goals].sort((a, b) => a.minute - b.minute),
    // Discipline (cards/injuries) stays; future penalties are re-rolled along with the goals.
    incidents: [
      ...currentIncidents.filter((n) => n.minute <= clock || !isPenalty(n) || kept.has(n)),
      ...newSegment.incidents,
    ].sort((a, b) => a.minute - b.minute),
  }
}

// The penalties already called whose kick is still to come: what is left of each (the call itself
// when its minute has not passed yet, the result and its goal) and the minute the last one is
// settled. `called` tells the calls on screen ahead of the clock, as the 3D pitch shows them.
function pendingKicks(
  events: GoalEvent[], incidents: MatchIncident[], clock: number, called: (call: MatchIncident) => boolean,
): { kept: Set<GoalEvent | MatchIncident>; settledAt: number } {
  const kept = new Set<GoalEvent | MatchIncident>()
  let settledAt = clock
  for (const call of incidents) {
    if (call.penalty !== 'call' || (call.minute > clock && !called(call))) continue
    const result = incidents.find((n) => (n.penalty === 'scored' || n.penalty === 'missed') &&
      n.team === call.team && n.minute > clock && n.minute >= call.minute && n.minute <= call.minute + 1)
    if (!result) continue
    kept.add(call).add(result)
    if (result.penalty === 'scored') {
      for (const e of events) if (e.penalty && e.team === result.team && e.minute === result.minute) kept.add(e)
    }
    settledAt = Math.max(settledAt, result.minute)
  }
  return { kept, settledAt }
}

// Draws the rest of the match again after a change. A penalty already called is still taken, with
// the result it was drawn with: changing the team never calls it off. The new draw starts once it is
// settled, so nothing comes between the call and the kick.
export function resimulateRest(
  currentEvents: GoalEvent[],
  currentIncidents: MatchIncident[],
  clock: number,
  simulate: (from: number) => SegmentResult,
  called: (call: MatchIncident) => boolean = () => false,
): { events: GoalEvent[]; incidents: MatchIncident[] } {
  const { kept, settledAt } = pendingKicks(currentEvents, currentIncidents, clock, called)
  return mergeResimulation(currentEvents, currentIncidents, clock, simulate(settledAt), kept)
}
