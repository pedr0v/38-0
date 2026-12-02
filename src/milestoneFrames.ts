import { L } from './i18n'

export const MILESTONE_FAMILIES = ['goals', 'wins', 'titles', 'rooms', 'scorers', 'competitions'] as const
export const MILESTONE_METALS = ['bronze', 'silver', 'gold'] as const
export type MilestoneFamily = typeof MILESTONE_FAMILIES[number]
export type MilestoneMetal = typeof MILESTONE_METALS[number]

const FAMILIES = {
  goals: { label: ['Gols', 'Goals', 'Goles'], detail: ['Gols marcados', 'Goals scored', 'Goles marcados'], icon: '◎' },
  wins: { label: ['Vitórias', 'Wins', 'Victorias'], detail: ['Partidas vencidas', 'Matches won', 'Partidos ganados'], icon: '↑' },
  titles: { label: ['Títulos', 'Titles', 'Títulos'], detail: ['Campeonatos vencidos', 'Tournaments won', 'Campeonatos ganados'], icon: '♜' },
  rooms: { label: ['Salas', 'Rooms', 'Salas'], detail: ['Salas concluídas', 'Rooms finished', 'Salas terminadas'], icon: '▣' },
  scorers: { label: ['Artilharias', 'Top scorer', 'Goleadores'], detail: ['Salas em que você teve o artilheiro', 'Rooms where you had the top scorer', 'Salas en las que tuviste al máximo goleador'], icon: '★' },
  competitions: { label: ['Competições', 'Competitions', 'Competiciones'], detail: ['Competições diferentes vencidas', 'Different competitions won', 'Competiciones distintas ganadas'], icon: '⚑' },
} as const

const METAL_LABELS = {
  bronze: ['Bronze', 'Bronze', 'Bronce'],
  silver: ['Prata', 'Silver', 'Plata'],
  gold: ['Ouro', 'Gold', 'Oro'],
} as const

export function milestoneFrameKey(family: MilestoneFamily, metal: MilestoneMetal): string {
  return `milestone_${family}_${metal}`
}

const MILESTONE_KEY = /^milestone_(goals|wins|titles|rooms|scorers|competitions)_(bronze|silver|gold)$/

export function parseMilestoneFrame(key: string): { family: MilestoneFamily; metal: MilestoneMetal } | null {
  const match = MILESTONE_KEY.exec(key)
  return match ? { family: match[1] as MilestoneFamily, metal: match[2] as MilestoneMetal } : null
}

/** Compatibility with older servers that return every earned tier, in any order. */
export function highestMilestoneAwards<T extends { medalKey: string }>(awards: T[]): T[] {
  const winners = new Map<MilestoneFamily, { index: number; tier: number }>()
  const milestones = awards.map(({ medalKey }, index) => {
    const frame = parseMilestoneFrame(medalKey)
    if (!frame) return null
    const tier = MILESTONE_METALS.indexOf(frame.metal)
    const winner = winners.get(frame.family)
    if (!winner || tier > winner.tier) winners.set(frame.family, { index, tier })
    return frame.family
  })
  return awards.filter((_, index) => {
    const family = milestones[index]
    return family === null || winners.get(family)?.index === index
  })
}

export function milestoneSourceSeasonNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

export function milestoneTierLabel(metal: MilestoneMetal, sourceSeasonNumber?: number | null): string {
  const season = sourceSeasonNumber == null
    ? L('Histórica', 'Historical', 'Histórica')
    : L(`Temporada ${sourceSeasonNumber}`, `Season ${sourceSeasonNumber}`, `Temporada ${sourceSeasonNumber}`)
  return `${milestoneMetalLabel(metal)} · ${season}`
}

function localized([pt, en, es]: readonly [string, string, string]): string { return L(pt, en, es) }

export function milestoneFamilyLabel(family: MilestoneFamily): string { return localized(FAMILIES[family].label) }
export function milestoneFamilyDetail(family: MilestoneFamily): string { return localized(FAMILIES[family].detail) }
export function milestoneFamilyIcon(family: MilestoneFamily): string { return FAMILIES[family].icon }
export function milestoneMetalLabel(metal: MilestoneMetal): string { return localized(METAL_LABELS[metal]) }

export function seasonalMilestoneProgressCopy(): string {
  return L(
    'Cada nível tem uma meta fixa por temporada. O progresso zera a cada temporada e só conta em salas válidas com pelo menos 4 jogadores humanos. Você mantém as medalhas que já conquistou, mas só pode equipar a moldura do nível mais alto que alcançou em cada categoria.',
    'Each tier has a fixed target for the season. Progress resets each season and only counts in eligible rooms with at least 4 human players. You keep the medals you’ve earned, but you can only equip the frame for the highest tier you’ve reached in each category.',
    'Cada nivel tiene una meta fija por temporada. El progreso se reinicia cada temporada y solo cuenta en salas válidas con al menos 4 jugadores humanos. Conservas las medallas que ya ganaste, pero solo puedes equipar el marco del nivel más alto que alcanzaste en cada categoría.',
  )
}
