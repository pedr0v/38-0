import { FORMATIONS } from '../engine/formations'
import type { CareerPlayer, CareerTactics } from './types'

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(value)))

export const CAREER_FORMATIONS = FORMATIONS.map((formation) => ({ id: formation.id, name: formation.name }))

export function initialCareerTactics(): CareerTactics {
  return {
    formationId: '4-3-3',
    style: 'balanced',
    pressing: 'normal',
    tempo: 'balanced',
    roles: {
      defense: 'solid',
      midfield: 'box-to-box',
      attack: 'wing-play',
    },
    familiarity: 65,
  }
}

export function updateCareerTactics(
  current: CareerTactics,
  patch: Partial<Omit<CareerTactics, 'familiarity' | 'roles'>> & {
    roles?: Partial<CareerTactics['roles']>
  },
): CareerTactics {
  const nextFormation = patch.formationId && FORMATIONS.some((item) => item.id === patch.formationId)
    ? patch.formationId
    : current.formationId
  const nextStyle = patch.style ?? current.style
  const nextPressing = patch.pressing ?? current.pressing
  const nextTempo = patch.tempo ?? current.tempo
  const nextRoles = patch.roles ? { ...current.roles, ...patch.roles } : current.roles

  const shapeChanged = nextFormation !== current.formationId || nextStyle !== current.style
  const instructionChanged = nextPressing !== current.pressing || nextTempo !== current.tempo ||
    nextRoles.defense !== current.roles.defense ||
    nextRoles.midfield !== current.roles.midfield ||
    nextRoles.attack !== current.roles.attack

  const penalty = shapeChanged ? 6 : instructionChanged ? 2 : 0
  return {
    formationId: nextFormation,
    style: nextStyle,
    pressing: nextPressing,
    tempo: nextTempo,
    roles: nextRoles,
    familiarity: clamp(current.familiarity - penalty, 30, 100),
  }
}

export function tacticalCohesionDelta(tactics: CareerTactics, morale: number): number {
  const highCohesion = tactics.familiarity >= 80 && morale >= 75
  const lowCohesion = tactics.familiarity < 45 || morale <= 35
  return highCohesion ? 1 : lowCohesion ? -1 : 0
}

function roleBonus(player: CareerPlayer, tactics: CareerTactics): number {
  const { roles } = tactics
  if (roles.attack === 'poacher' && player.pos.includes('CA')) return 1
  if (roles.attack === 'wing-play' && (player.pos.includes('PD') || player.pos.includes('PE'))) return 1
  if (roles.attack === 'pressing-forward' && player.pos.some((pos) => pos === 'CA' || pos === 'PD' || pos === 'PE')) return 1
  if (roles.midfield === 'playmaker' && player.pos.includes('MEI')) return 1
  if (roles.midfield === 'anchor' && player.pos.includes('VOL')) return 1
  if (roles.defense === 'solid' && (player.pos.includes('ZAG') || player.pos.includes('GOL'))) return 1
  if (roles.defense === 'ball-playing' && (player.pos.includes('LD') || player.pos.includes('LE'))) return 1
  return 0
}

/**
 * Applies bounded tactical role, pressing, familiarity, and morale preparation
 * to the matchday roster without altering the match engine or permanent base OVR.
 */
export function applyCareerMatchPrep(
  squad: readonly CareerPlayer[],
  tactics: CareerTactics,
  morale: number,
): CareerPlayer[] {
  const cohesion = tacticalCohesionDelta(tactics, morale)
  const pressingFatigue = tactics.pressing === 'high' ? 5 : tactics.pressing === 'low' ? 0 : 2
  return squad.map((player) => {
    const delta = Math.max(-1, Math.min(2, cohesion + roleBonus(player, tactics)))
    return {
      ...player,
      overall: clamp(player.overall + delta, 20, 99),
      fatigue: clamp(player.fatigue + pressingFatigue, 0, 100),
    }
  })
}
