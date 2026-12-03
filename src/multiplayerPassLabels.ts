import { fmtNum, L } from './i18n'
import {
  defaultPassMarks,
  passBonusLabel,
  passCurrentMark,
  passLevelLabel,
  passMilesLabel,
  passNextMark,
  passNextProgressMark,
  passTier,
  passTierLabel,
  type MultiplayerPassMark,
  type MultiplayerPassStatus,
} from './multiplayerPass'

// The texts of the Passport miles that the Ranking, the public profile and their chip share. The
// rule and the base labels live in multiplayerPass.ts; this module only joins them.

/** "Passaporte completo": the seal of a player with every required competition of the season. */
export function passSealLabel(): string {
  return L('Passaporte completo', 'Passport complete', 'Pasaporte completo')
}

/**
 * "Explorador ×1,05": the tier a level holds and its bonus of the season total. Empty under the
 * first mark. A row of another player has no marks of the server, so it reads the ones of the build.
 */
export function passTierBonusLabel(level: number, marks: MultiplayerPassMark[] = defaultPassMarks()): string {
  const mark = passCurrentMark({ level, marks })
  if (!mark) return ''
  const tier = mark.tier ?? passTier(mark.level)
  return [tier ? passTierLabel(tier) : '', passBonusLabel(mark.bonus)].filter(Boolean).join(' ')
}

/** "Nv 23", and "Nv 23 ★" with the seal: the level in the space of a ranking row. */
export function passLevelShortLabel(level: number, allCompetitions = false): string {
  const short = L(`Nv ${fmtNum(level)}`, `Lv ${fmtNum(level)}`, `Nv ${fmtNum(level)}`)
  return allCompetitions ? `${short} ★` : short
}

/** "Passaporte: nível 23 · Passaporte completo": the short label in full words. */
export function passLevelFullLabel(level: number, allCompetitions = false): string {
  const full = L(
    `Passaporte: nível ${fmtNum(level)}`,
    `Passport: level ${fmtNum(level)}`,
    `Pasaporte: nivel ${fmtNum(level)}`,
  )
  return allCompetitions ? `${full} · ${passSealLabel()}` : full
}

/** "Passaporte · Nível 23 · Explorador ×1,05": the line of the public profile. */
export function passSummaryLabel(level: number): string {
  return [L('Passaporte', 'Passport', 'Pasaporte'), passLevelLabel(level), passTierBonusLabel(level)]
    .filter(Boolean)
    .join(' · ')
}

/**
 * "Faltam 160 milhas para o nível 20 (×1,05)". After level 30, the next mark of the Passport,
 * which has no bonus: "Faltam 300 milhas para o nível 40". Null at the last mark.
 */
export function passNextMarkLine(
  pass: Pick<MultiplayerPassStatus, 'miles' | 'level' | 'marks'> & Partial<Pick<MultiplayerPassStatus, 'progressLevel' | 'progressMarks'>>,
): string | null {
  const bonusMark = passNextMark(pass)
  const progressMark = bonusMark || !pass.progressMarks ? null
    : passNextProgressMark({ progressLevel: pass.progressLevel ?? pass.level, progressMarks: pass.progressMarks })
  const mark = bonusMark ?? progressMark
  const left = mark ? mark.miles - pass.miles : 0
  if (!mark || left <= 0) return null
  const level = fmtNum(mark.level)
  const bonus = bonusMark ? passBonusLabel(bonusMark.bonus) : ''
  const step = bonus ? ` (${bonus})` : ''
  return L(
    `${left === 1 ? 'Falta' : 'Faltam'} ${passMilesLabel(left)} para o nível ${level}${step}`,
    `${passMilesLabel(left)} to level ${level}${step}`,
    `${left === 1 ? 'Falta' : 'Faltan'} ${passMilesLabel(left)} para el nivel ${level}${step}`,
  )
}
