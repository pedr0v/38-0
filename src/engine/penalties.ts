import { L } from '../i18n'
import type { MatchIncident } from './roster'
import type { Rng } from './rng'
import type { XIEntry } from './sim'

export const PENALTIES_PER_TEAM_MATCH = 0.15
export const PENALTY_CONVERSION_RATE = 0.76
export const PENALTY_OPEN_PLAY_XG_DEBIT = PENALTIES_PER_TEAM_MATCH * 0.75

export const openPlayXgAfterPenaltyDebit = (xg: number): number =>
  Math.max(0, xg - PENALTY_OPEN_PLAY_XG_DEBIT)

export interface PenaltyGoalEvent {
  minute: number
  team: 'user' | 'opp'
  scorer: string
  penalty: true
}

export interface PenaltySimulation {
  goals: PenaltyGoalEvent[]
  incidents: MatchIncident[]
}

interface PenaltySide {
  team: 'user' | 'opp'
  xi: XIEntry[]
  opponentXI: XIEntry[]
}

const takerWeight = (player: XIEntry): number => Math.pow(player.overall / 80, 3)

export function drawWeightedPenaltyTaker(players: XIEntry[], rng: Rng): XIEntry | undefined {
  if (players.length === 0) return undefined
  const weights = players.map(takerWeight)
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  let draw = rng() * total
  let index = 0
  while (index < players.length - 1 && (draw -= weights[index]) > 0) index++
  return players[index]
}

export function weightedPenaltyOrder(xi: XIEntry[], rng: Rng): XIEntry[] {
  const order: XIEntry[] = []
  const outfield = xi.filter((player) => player.pos !== 'GOL')
  while (outfield.length > 1) {
    const taker = drawWeightedPenaltyTaker(outfield, rng)!
    order.push(taker)
    outfield.splice(outfield.indexOf(taker), 1)
  }
  order.push(...outfield)
  return [...order, ...xi.filter((player) => player.pos === 'GOL')]
}

const takerFor = (xi: XIEntry[], rng: Rng): XIEntry | undefined => {
  const outfield = xi.filter((player) => player.pos !== 'GOL')
  return drawWeightedPenaltyTaker(outfield.length ? outfield : xi, rng)
}

const keeperFor = (xi: XIEntry[]): XIEntry | undefined => xi.find((p) => p.pos === 'GOL')

function penaltyTexts(side: PenaltySide, taker: XIEntry, scored: boolean): { call: string; result: string; resultIcon: string } {
  const keeper = keeperFor(side.opponentXI)
  if (side.team === 'user') {
    return {
      call: L(
        `PÊNALTI! ${taker.name} ajeita a bola...`,
        `PENALTY! ${taker.name} places the ball...`,
        `¡PENAL! ${taker.name} acomoda la pelota...`,
      ),
      result: scored
        ? L(
            `${taker.name} bate... GOOOOOL!`,
            `${taker.name} steps up... GOOOAL!`,
            `${taker.name} le pega... ¡GOOOOL!`,
          )
        : L(
            `${taker.name} bate... PERDEEEU!`,
            `${taker.name} steps up... MISSES!`,
            `${taker.name} le pega... ¡FALLÓ!`,
          ),
      resultIcon: scored ? '⚽' : '🧤',
    }
  }
  return {
    call: L(
      `PÊNALTI CONTRA! ${taker.name} vai pra bola...`,
      `PENALTY AGAINST! ${taker.name} steps up...`,
      `¡PENAL EN CONTRA! ${taker.name} va al balón...`,
    ),
    result: scored
      ? L(
          `${taker.name} bate... gol deles.`,
          `${taker.name} strikes... they score.`,
          `${taker.name} remata... gol de ellos.`,
        )
      : keeper
        ? L(
            `${taker.name} bate... ${keeper.name} DEFENDE!`,
            `${taker.name} strikes... ${keeper.name} SAVES!`,
            `${taker.name} remata... ¡${keeper.name} ATAJA!`,
          )
        : L(
            `${taker.name} bate... PRA FORA!`,
            `${taker.name} strikes... WIDE!`,
            `${taker.name} remata... ¡AFUERA!`,
          ),
    resultIcon: scored ? '⚽' : '🧤',
  }
}

export function simulatePenaltyIncidents(
  sides: PenaltySide[],
  fromMin: number,
  toMin: number,
  rng: Rng,
): PenaltySimulation {
  const dur = Math.max(0, toMin - fromMin)
  const frac = dur / 90
  const goals: PenaltyGoalEvent[] = []
  const incidents: MatchIncident[] = []
  if (dur <= 0) return { goals, incidents }

  const latestCallMinute = Math.max(fromMin + 1, toMin - 1)
  const minute = () => fromMin + 1 + Math.floor(rng() * Math.max(1, latestCallMinute - fromMin))

  for (const side of sides) {
    if (rng() >= PENALTIES_PER_TEAM_MATCH * frac) continue
    const taker = takerFor(side.xi, rng)
    if (!taker) continue
    const callMinute = minute()
    const resultMinute = Math.min(toMin, callMinute + 1)
    const scored = rng() < PENALTY_CONVERSION_RATE
    const text = penaltyTexts(side, taker, scored)
    incidents.push({ minute: callMinute, icon: '⚪', text: text.call, team: side.team, penalty: 'call', taker: taker.name })
    incidents.push({ minute: resultMinute, icon: text.resultIcon, text: text.result, team: side.team, penalty: scored ? 'scored' : 'missed', taker: taker.name })
    if (scored) goals.push({ minute: resultMinute, team: side.team, scorer: taker.name, penalty: true })
  }

  return {
    goals: goals.sort((a, b) => a.minute - b.minute),
    incidents: incidents.sort((a, b) => a.minute - b.minute),
  }
}
