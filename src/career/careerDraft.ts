import type { Squad } from '../data/types'
import { buildPotSchedule, splitPots } from '../engine/draft'
import { mulberry32, shuffle } from '../engine/rng'
import { careerPlayersFromRoster } from './economy'
import type { CareerPlayer } from './types'

export const CAREER_DRAFT_TARGET = 22
export const CAREER_DRAFT_OPTIONS_PER_ROUND = 4
const CAREER_POT_PICKS = [4, 8, 6, 4] as const // sums to 22 (balanced across 4 strength pots)

export interface CareerDraftState {
  seed: number
  round: number // 0..21 (22 picks total)
  rerolls: number
  rerollsTotal: number
  potSchedule: number[]
  options: CareerPlayer[]
  picked: CareerPlayer[]
}

function nameKey(name: string): string {
  return name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase().replace(/[^a-z0-9]/g, '')
}

function drawRoundOptions(
  pots: Squad[][],
  potIndex: number,
  picked: readonly CareerPlayer[],
  seed: number,
  round: number,
  rerollSalt = 0,
): CareerPlayer[] {
  const takenIds = new Set(picked.map((p) => p.id.toLocaleLowerCase()))
  const takenNames = new Set(picked.map((p) => nameKey(p.name)))
  const rng = mulberry32((seed ^ Math.imul(round * 37 + rerollSalt * 101 + 1, 0x9e3779b1)) >>> 0)

  const potSquads = pots[potIndex]?.length ? pots[potIndex] : pots.flat()
  const rawPool = shuffle(potSquads, rng).flatMap((squad) =>
    squad.players
      .filter((p) => !takenIds.has(`${squad.id}:${p.name}`.toLocaleLowerCase()) && !takenNames.has(nameKey(p.name)))
      .map((p) => ({
        name: p.name,
        pos: p.pos,
        overall: p.overall,
        club: squad.club,
        year: squad.year,
        squadId: squad.id,
        legacy: p.facts.legado,
        yellowCards: 0,
        suspendedGames: 0,
        injuredGames: 0,
        fatigue: 0,
      })),
  )

  const shuffled = shuffle(rawPool, rng)
  // Offer varied sectors on the board (so GOL, DEF, MEI, ATA naturally appear),
  // while leaving 100% of the choice to the manager (zero positional locks!).
  const chosen: typeof shuffled = []
  const usedNames = new Set<string>()
  const sectorPredicates: ((pos: readonly string[]) => boolean)[] = [
    (pos) => pos.includes('GOL') || pos.some((p) => ['ZAG', 'LD', 'LE'].includes(p)),
    (pos) => pos.some((p) => ['ZAG', 'LD', 'LE'].includes(p)),
    (pos) => pos.some((p) => ['VOL', 'MEI'].includes(p)),
    (pos) => pos.some((p) => ['PD', 'PE', 'CA'].includes(p)),
  ]
  // Soft safety offer (still optional to click!): if round >= 19 and 0 goalkeepers picked, include 1 GOL option
  const hasKeeper = picked.some((p) => p.pos.includes('GOL'))
  if (!hasKeeper && round >= 18) {
    sectorPredicates[0] = (pos) => pos.includes('GOL')
  }

  for (const pred of sectorPredicates) {
    const match = shuffled.find((c) => !usedNames.has(nameKey(c.name)) && pred(c.pos))
    if (match) {
      chosen.push(match)
      usedNames.add(nameKey(match.name))
    }
  }
  for (const c of shuffled) {
    if (chosen.length >= CAREER_DRAFT_OPTIONS_PER_ROUND) break
    if (!usedNames.has(nameKey(c.name))) {
      chosen.push(c)
      usedNames.add(nameKey(c.name))
    }
  }

  return careerPlayersFromRoster(seed, chosen.slice(0, CAREER_DRAFT_OPTIONS_PER_ROUND)).map((p) => ({
    ...p,
    xp: 0,
  }))
}

export function startCareerPlayerDraft(
  pool: readonly Squad[],
  seed: number,
  rerollsTotal = 3,
): CareerDraftState {
  const rng = mulberry32((seed ^ 0x5bf03635) >>> 0)
  const pots = splitPots([...pool])
  const potSchedule = buildPotSchedule(rng, CAREER_POT_PICKS)
  const options = drawRoundOptions(pots, potSchedule[0] ?? 1, [], seed, 0, 0)
  return {
    seed,
    round: 0,
    rerolls: rerollsTotal,
    rerollsTotal,
    potSchedule,
    options,
    picked: [],
  }
}

export function isCareerDraftDone(draft: CareerDraftState): boolean {
  return draft.picked.length >= CAREER_DRAFT_TARGET
}

export function pickCareerDraftPlayer(
  draft: CareerDraftState,
  pool: readonly Squad[],
  playerId: string,
): CareerDraftState {
  if (isCareerDraftDone(draft)) return draft
  const selected = draft.options.find((p) => p.id === playerId)
  if (!selected) return draft
  const picked = [...draft.picked, selected]
  const nextRound = picked.length
  if (nextRound >= CAREER_DRAFT_TARGET) {
    return { ...draft, round: nextRound, picked, options: [] }
  }
  const pots = splitPots([...pool])
  const nextPot = draft.potSchedule[nextRound] ?? 1
  const options = drawRoundOptions(pots, nextPot, picked, draft.seed, nextRound, 0)
  return {
    ...draft,
    round: nextRound,
    picked,
    options,
  }
}

export function rerollCareerDraftOptions(
  draft: CareerDraftState,
  pool: readonly Squad[],
): CareerDraftState {
  if (draft.rerolls <= 0 || isCareerDraftDone(draft)) return draft
  const pots = splitPots([...pool])
  const potIndex = draft.potSchedule[draft.round] ?? 1
  const salt = (draft.rerollsTotal - draft.rerolls) + 1
  const currentIds = new Set(draft.options.map((o) => o.id))
  const options = drawRoundOptions(
    pots,
    potIndex,
    [...draft.picked, ...draft.options.filter((o) => currentIds.has(o.id))],
    draft.seed,
    draft.round,
    salt,
  )
  if (options.length === 0) return draft
  return {
    ...draft,
    rerolls: draft.rerolls - 1,
    options,
  }
}
