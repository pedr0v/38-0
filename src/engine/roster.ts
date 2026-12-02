// Manager Mode: 22-player roster, match-by-match lineups, cards and injuries.
import type { LocalizedText, Pos } from '../data/types'
import { SECTOR, type Formation } from './formations'
import type { Rng } from './rng'
import type { XIEntry } from './sim'
import { L } from '../i18n'
import { maximumWeightAssignment } from './assignment'

export const ROSTER_TARGET = 22
export const PICKS_PER_SQUAD = 2
export const MIN_GOALKEEPERS = 2
export const MAX_GOALKEEPERS = 3

export interface RosterPlayer {
  name: string
  pos: Pos[]
  overall: number
  club: string
  year: number
  squadId: string
  legacy?: LocalizedText
  yellowCards: number // accumulated; 3 → suspension and reset (Brasileirão rule)
  suspendedGames: number // games left
  injuredGames: number // games left in the medical room
  fatigue: number // 0-100; builds up playing, recovers resting
}

export const isAvailable = (p: RosterPlayer) => p.suspendedGames === 0 && p.injuredGames === 0

// Tiredness has a progressive cost: up to 35 fatigue is free, then it grows fast —
// 4 straight games ≈ -4, 5 games ≈ -11, DEAD (100) ≈ -24 overall.
export function fatiguePenaltyFor(fatigue: number): number {
  const excess = Math.max(0, fatigue - 35) / 65
  return Math.round(Math.pow(excess, 2.2) * 24)
}

// Cost per full game: outfield 12±4 (each game weighs differently), goalkeeper ~4±1.
const expectedMatchCost = (p: RosterPlayer) => (p.pos.includes('GOL') ? 4 : 12)
const matchCost = (p: RosterPlayer, rng?: Rng) => {
  const base = expectedMatchCost(p)
  const variance = p.pos.includes('GOL') ? 1 : 4
  return rng ? base - variance + rng() * 2 * variance : base
}

export function fatiguePenalty(p: RosterPlayer): number {
  return fatiguePenaltyFor(p.fatigue ?? 0)
}

// Fatigue projected DURING the match: 90 minutes on the pitch add the expected cost (+12 outfield, +4 GK).
export function projectedFatigue(p: RosterPlayer, minutesOnPitch: number): number {
  return Math.min(100, (p.fatigue ?? 0) + (expectedMatchCost(p) * Math.max(0, minutesOnPitch)) / 90)
}

const FULL_REST_RECOVERY = 35
const HALF_MATCH_MINUTES = 45

// Post-match: 45' is neutral. More than half a match spends energy, less than half recovers a
// proportional slice of the bench rest. So a late sub can still leave fresher than he arrived.
// `entryMinutes`/`exitMinutes` = minute on/off (starters enter at 0).
export function applyFatigue(
  roster: RosterPlayer[],
  lineup: (number | null)[],
  entryMinutes: Record<number, number> = {},
  exitMinutes: Record<number, number> = {},
  rng?: Rng,
): void {
  const onPitch = new Set(lineup.filter((i): i is number => i !== null))
  roster.forEach((p, i) => {
    if (onPitch.has(i) || exitMinutes[i] !== undefined) {
      const end = onPitch.has(i) ? 90 : exitMinutes[i]
      const minutes = Math.max(0, end - (entryMinutes[i] ?? 0))
      if (minutes > HALF_MATCH_MINUTES) {
        const overload = (minutes - HALF_MATCH_MINUTES) / HALF_MATCH_MINUTES
        p.fatigue = Math.min(100, (p.fatigue ?? 0) + Math.round(matchCost(p, rng) * overload))
      } else {
        const recovery = FULL_REST_RECOVERY * (1 - minutes / HALF_MATCH_MINUTES)
        p.fatigue = Math.max(0, (p.fatigue ?? 0) - Math.round(recovery))
      }
    } else {
      p.fatigue = Math.max(0, (p.fatigue ?? 0) - FULL_REST_RECOVERY)
    }
  })
}

// Out-of-position penalty grows with distance from the natural role:
// neighbor -5 (full-back→winger), same sector -9, neighboring sector -18
// (Ronaldinho at full-back...), opposite -25.
// Outfielder in goal (or goalkeeper outfield) is a DISASTER: becomes an 18-30, star or not.
const NEIGHBOR_ROLES: [Pos, Pos][] = [
  ['LD', 'PD'], ['LE', 'PE'], ['LD', 'ZAG'], ['LE', 'ZAG'], ['ZAG', 'VOL'],
  ['VOL', 'MEI'], ['MEI', 'PE'], ['MEI', 'PD'], ['CA', 'PE'], ['CA', 'PD'], ['PE', 'PD'],
]

function rolePenalty(from: Pos, target: Pos): number {
  if (from === target) return 0
  if (NEIGHBOR_ROLES.some(([a, b]) => (a === from && b === target) || (a === target && b === from))) return 5
  const sa = SECTOR[from]
  const sb = SECTOR[target]
  if (sa === sb) return 9
  if ((sa === 'def' && sb === 'atk') || (sa === 'atk' && sb === 'def')) return 25
  return 18
}

// Effective overall in a slot with a specific fatigue (in-match uses the clock-projected value).
export function ratingInSlotWith(p: RosterPlayer, pos: Pos, fatigue: number): number {
  const tiredness = fatiguePenaltyFor(fatigue)
  if (p.pos.includes(pos)) return Math.max(20, p.overall - tiredness)
  if (pos === 'GOL' || p.pos.includes('GOL')) return Math.max(18, Math.min(30, p.overall - 60) - tiredness)
  const penalty = Math.min(...p.pos.filter((pp) => pp !== 'GOL').map((pp) => rolePenalty(pp, pos)))
  return Math.max(20, p.overall - penalty - tiredness)
}

export function ratingInSlot(p: RosterPlayer, pos: Pos): number {
  return ratingInSlotWith(p, pos, p.fatigue ?? 0)
}

const NATURAL_ROLE_BONUS = 10_000

// Auto lineup: maximize natural-position coverage globally, then effective rating. This avoids a
// flexible player greedily occupying a slot that has another natural option while leaving their
// second position to an out-of-position player.
export function autoPickLineup(roster: RosterPlayer[], formation: Formation): (number | null)[] {
  return maximumWeightAssignment(
    formation.slots.length,
    roster.length,
    (slotIndex, playerIndex) => {
      const player = roster[playerIndex]
      if (!isAvailable(player)) return null
      const pos = formation.slots[slotIndex].pos
      return ratingInSlot(player, pos) + (player.pos.includes(pos) ? NATURAL_ROLE_BONUS : 0)
    },
  )
}

// XI for the simulation engine. Empty slot (decimated roster) gets a youth-academy kid (40).
export function lineupToXI(
  roster: RosterPlayer[],
  lineup: (number | null)[],
  formation: Formation,
): XIEntry[] {
  return formation.slots.map((slot, si) => {
    const idx = lineup[si]
    if (idx === null || idx === undefined) return { pos: slot.pos, name: L('Juvenil da base', 'Academy kid', 'Juvenil de la cantera'), overall: 40 }
    const p = roster[idx]
    return { pos: slot.pos, name: p.name, overall: ratingInSlot(p, slot.pos) }
  })
}

export interface MatchIncident {
  minute: number // 0 = off the pitch (recoveries etc.), 1-90 = in-match incident
  icon: string
  text: string
  team?: 'user' | 'opp' // used by narrated penalty goals for the right crowd reaction
  penalty?: 'call' | 'scored' | 'missed'
  taker?: string | null
  injuredIdx?: number // on-pitch injury: roster index (triggers a forced substitution)
  sentOffIdx?: number // sending-off: roster index (team plays a man down from there on)
  arrestedIdx?: number // easter egg: player taken away by the police mid-match
}

// Disciplinary and medical incidents of the match, with minute — they join the goals in the commentary.
// Per-game rates calibrated on the Brasileirão (~2.6 yellows and ~0.15 sending-offs per team).
// An on-pitch injury produces a narrated substitution (the sub enters the story, not the simulation).
export function generateMatchIncidents(
  roster: RosterPlayer[],
  lineup: (number | null)[],
  rng: Rng,
  opts: { narrateSubs?: boolean } = {},
): MatchIncident[] {
  const narrateSubs = opts.narrateSubs ?? true
  const incidents: MatchIncident[] = []
  const min = () => 1 + Math.floor(rng() * 90)
  const played = new Set(lineup.filter((i): i is number => i !== null))

  // Easter egg: fielding Flamengo 2009's goalkeeper carries a... legal risk.
  for (const i of played) {
    const p = roster[i]
    if (p.name === 'Bruno' && p.squadId === '2009-flamengo' && p.pos.includes('GOL') && rng() < 0.15) {
      p.suspendedGames = 99
      incidents.push({
        minute: min(), icon: '🚔', arrestedIdx: i,
        text: 'INACREDITÁVEL: a polícia entra em campo e leva o goleiro Bruno PRESO em pleno jogo. Fora da temporada.',
      })
    }
  }

  // Whoever sat out: serves suspension / progresses in the medical room.
  roster.forEach((p, i) => {
    if (played.has(i)) return
    if (p.suspendedGames > 0) {
      p.suspendedGames--
      if (p.suspendedGames === 0)
        incidents.push({ minute: 0, icon: '✅', text: L(`${p.name} cumpriu a suspensão e está de volta`, `${p.name} has served the suspension and is back`, `${p.name} cumplió la suspensión y está de vuelta`) })
    }
    if (p.injuredGames > 0) {
      p.injuredGames--
      if (p.injuredGames === 0) {
        // Back from the medical room without match rhythm: half energy.
        p.fatigue = Math.max(p.fatigue ?? 0, 50)
        incidents.push({ minute: 0, icon: '✅', text: L(`${p.name} se recuperou — à disposição, mas sem ritmo (⚡50)`, `${p.name} is fit again — available, but short of match sharpness (⚡50)`, `${p.name} se recuperó — disponible, pero sin ritmo de juego (⚡50)`) })
      }
    }
  })

  const onPitch = new Set(played)
  for (const i of played) {
    const p = roster[i]
    const sector = p.pos.includes('GOL') ? 'gol' : SECTOR[p.pos[0]]
    const yellowProb = sector === 'gol' ? 0.03 : sector === 'def' ? 0.18 : sector === 'mid' ? 0.14 : 0.08
    if (rng() < yellowProb) {
      p.yellowCards++
      if (p.yellowCards >= 3) {
        p.yellowCards = 0
        p.suspendedGames = 1
        incidents.push({ minute: min(), icon: '🟨', text: L(`${p.name} amarelado — é o 3º, tá suspenso do próximo jogo`, `${p.name} booked — his 3rd, suspended for the next game`, `${p.name} amonestado — es la 3ª, queda suspendido para el próximo partido`) })
      } else {
        incidents.push({ minute: min(), icon: '🟨', text: L(`${p.name} amarelado (${p.yellowCards}/3)`, `${p.name} booked (${p.yellowCards}/3)`, `${p.name} amonestado (${p.yellowCards}/3)`) })
      }
    } else if (rng() < 0.009) {
      // Real rule: red card = 1 automatic game; a violent play goes to the sports court and gets more.
      if (rng() < 0.8) {
        p.suspendedGames = 1
        incidents.push({
          minute: min(), icon: '🟥', sentOffIdx: i,
          text: L(
            `${p.name} EXPULSO! Suspensão automática de 1 jogo — e o time termina com um a menos`,
            `${p.name} SENT OFF! Automatic one-game ban — and the team finishes a man down`,
            `${p.name} EXPULSADO! Suspensión automática de 1 partido — y el equipo termina con uno menos`,
          ),
        })
      } else {
        p.suspendedGames = 2 + Math.floor(rng() * 3)
        incidents.push({
          minute: min(), icon: '🟥', sentOffIdx: i,
          text: L(
            `${p.name} EXPULSO por agressão — um a menos agora, e o STJD aplicou ${p.suspendedGames} jogos de gancho`,
            `${p.name} SENT OFF for violent conduct — a man down now, and the panel handed him a ${p.suspendedGames}-game ban`,
            `${p.name} EXPULSADO por agresión — uno menos ahora, y el tribunal le impuso ${p.suspendedGames} partidos de sanción`,
          ),
        })
      }
    }
    // Tired players get hurt more: fatigue 100 almost doubles the injury risk.
    if (rng() < 0.021 * (1 + (p.fatigue ?? 0) / 80)) {
      // 70% light knock (1-3 games), 25% muscular (4-9), 5% severe (10-38 — can end the season).
      const u = rng()
      p.injuredGames = u < 0.7 ? 1 + Math.floor(rng() * 3) : u < 0.95 ? 4 + Math.floor(rng() * 6) : 10 + Math.floor(rng() * 29)
      // Narrated substitution: best available reserve, preferably in the same position.
      const sub = roster
        .map((q, qi) => ({ q, qi }))
        .filter(({ q, qi }) => !onPitch.has(qi) && isAvailable(q))
        .sort((a, b) => {
          const ea = a.q.pos.some((pp) => p.pos.includes(pp)) ? 1 : 0
          const eb = b.q.pos.some((pp) => p.pos.includes(pp)) ? 1 : 0
          return eb - ea || b.q.overall - a.q.overall
        })[0]
      if (sub && narrateSubs) onPitch.add(sub.qi)
      incidents.push({
        minute: min(), icon: '🚑', injuredIdx: i,
        text: L(
          `${p.name} sentiu e saiu de maca${narrateSubs && sub ? ` — entra ${sub.q.name}` : ''} (${p.injuredGames} jogo${p.injuredGames > 1 ? 's' : ''} de DM)`,
          `${p.name} pulled up and went off injured${narrateSubs && sub ? ` — ${sub.q.name} comes on` : ''} (${p.injuredGames} game${p.injuredGames > 1 ? 's' : ''} out)`,
          `${p.name} se resintió y salió en camilla${narrateSubs && sub ? ` — entra ${sub.q.name}` : ''} (${p.injuredGames} partido${p.injuredGames > 1 ? 's' : ''} de baja)`,
        ),
      })
    }
  }
  return incidents.sort((a, b) => a.minute - b.minute)
}

export function resetStatuses(roster: RosterPlayer[]): void {
  for (const p of roster) {
    p.yellowCards = 0
    p.suspendedGames = 0
    p.injuredGames = 0
    p.fatigue = 0
  }
}
