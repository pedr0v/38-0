import { L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { INVALID_RPC_RESPONSE } from './rpcAnswer'
import { highestMilestoneAwards, milestoneFamilyDetail, milestoneFamilyIcon, milestoneFamilyLabel, milestoneMetalLabel, milestoneSourceSeasonNumber, milestoneTierLabel, parseMilestoneFrame } from './milestoneFrames'
import './components/MilestoneFrames.css'
import { passFrameKey, passTierLabel, type PassTier } from './multiplayerPass'
import {
  patronSeasonFrame,
  patronSeasonFrameClass,
  patronSeasonFrameDescription,
  patronSeasonFrameLabel,
} from './patronSeasonFrames'
import {
  MULTIPLAYER_SERIES_SPOTS,
  multiplayerSeriesLabel,
  multiplayerSeriesMark,
  multiplayerSeriesText,
  type MultiplayerSeries,
  type MultiplayerSeriesStanding,
} from './multiplayerSeries'
import { PASS_MARKS } from '../supabase/functions/_shared/multiplayerPassMiles'
import { scalarText } from './scalarText'
import { isRecord } from './shareMeta'

export type MultiplayerMedalKey =
  | 'v3_champion'
  | 'v3_runner_up'
  | 'v3_third_place'
  | 'v3_fourth_place'
  | 'v3_fifth_place'
  | 'v3_top_10'
  | 'v3_top_100'
  | 'v3_participant'
  | string

export const MULTIPLAYER_MEMBER_FRAME_KEY = 'member' as const
export type MultiplayerFrameKey = MultiplayerMedalKey | typeof MULTIPLAYER_MEMBER_FRAME_KEY

// Black Friday 2026 (migration 0179): every account that subscribed to or renewed a paid plan while
// the Black Friday window was open. One edition: the frame can no longer be earned after it.
export const MULTIPLAYER_BLACK_2026_FRAME_KEY = 'black_2026' as const

// Patrono frames. The server stores the key in multiplayer_medal_loadouts.patron_frame_key.
// Keep this registry, the SQL allowlist in 0116, and the CSS classes in index.css identical.
export interface MultiplayerPatronFrame {
  key: string
  slug: string
  icon: string
}

export const MULTIPLAYER_PATRON_FRAMES: readonly MultiplayerPatronFrame[] = [
  { key: 'patron_aurora', slug: 'aurora', icon: '✦' },
  { key: 'patron_mare', slug: 'mare', icon: '≈' },
  { key: 'patron_prisma', slug: 'prisma', icon: '◈' },
  { key: 'patron_brasa', slug: 'brasa', icon: '✸' },
  { key: 'patron_relva', slug: 'relva', icon: '❖' },
  { key: 'patron_eclipse', slug: 'eclipse', icon: '◉' },
] as const

export const MULTIPLAYER_PATRON_FRAME_KEYS: readonly string[] =
  MULTIPLAYER_PATRON_FRAMES.map((frame) => frame.key)

// Weekend League edition frames: weekend_<NNN>_champion and weekend_<NNN>_participant.
// The plain weekend_champion key is the generic award before an edition gets its own frames.
// A special edition (0180) draws its frames with its own art: FDS #9, the FdS edição Black, is
// black and gold with the FDS BLACK plaque (0181).
export type MultiplayerWeekendEditionTheme = 'black'

export interface MultiplayerWeekendEditionMedal {
  edition: number
  tier: 'champion' | 'participant'
  theme: MultiplayerWeekendEditionTheme | null
}

const MULTIPLAYER_WEEKEND_EDITION_THEMES: Readonly<Record<number, MultiplayerWeekendEditionTheme>> = { 9: 'black' }

export function multiplayerWeekendEditionMedal(key: string | null | undefined): MultiplayerWeekendEditionMedal | null {
  const match = /^weekend_(\d{3})_(champion|participant)$/.exec(key ?? '')
  if (!match) return null
  const edition = Number(match[1])
  return { edition, tier: match[2] as MultiplayerWeekendEditionMedal['tier'], theme: MULTIPLAYER_WEEKEND_EDITION_THEMES[edition] ?? null }
}

export function multiplayerPatronFrame(key: string | null | undefined): MultiplayerPatronFrame | null {
  if (!key) return null
  return MULTIPLAYER_PATRON_FRAMES.find((frame) => frame.key === key) ?? null
}

export function isMultiplayerPatronFrameKey(key: string | null | undefined): boolean {
  return multiplayerPatronFrame(key) !== null
}

export function multiplayerPatronFrameLabel(key: string): string {
  if (key === 'patron_aurora') return L('Aurora Real', 'Royal Aurora', 'Aurora Real')
  if (key === 'patron_mare') return L('Maré Profunda', 'Deep Tide', 'Marea Profunda')
  if (key === 'patron_prisma') return L('Prisma Neon', 'Neon Prism', 'Prisma Neón')
  if (key === 'patron_brasa') return L('Brasa Viva', 'Living Ember', 'Brasa Viva')
  if (key === 'patron_relva') return L('Relva Dourada', 'Golden Turf', 'Césped Dorado')
  if (key === 'patron_eclipse') return L('Eclipse de Prata', 'Silver Eclipse', 'Eclipse de Plata')
  return L('Moldura Patrono', 'Patron frame', 'Marco Patrono')
}

export function multiplayerPatronFrameDescription(key: string): string {
  if (key === 'patron_aurora') return L(
    'Véu roxo e azul que gira devagar ao redor do nome.',
    'A purple and blue veil that turns slowly around the name.',
    'Un velo morado y azul que gira despacio alrededor del nombre.',
  )
  if (key === 'patron_mare') return L(
    'Ondas de turquesa e azul-marinho em movimento contínuo.',
    'Turquoise and navy waves in continuous motion.',
    'Olas de turquesa y azul marino en movimiento continuo.',
  )
  if (key === 'patron_prisma') return L(
    'Corte em prisma com magenta e ciano de alto contraste.',
    'A prism cut with high-contrast magenta and cyan.',
    'Un corte en prisma con magenta y cian de alto contraste.',
  )
  if (key === 'patron_brasa') return L(
    'Borda de brasa laranja e vermelha com pulso lento.',
    'An orange and red ember border with a slow pulse.',
    'Un borde de brasa naranja y roja con pulso lento.',
  )
  if (key === 'patron_relva') return L(
    'Verde de gramado com fio dourado nas quinas.',
    'Pitch green with a gold thread at the corners.',
    'Verde de césped con hilo dorado en las esquinas.',
  )
  if (key === 'patron_eclipse') return L(
    'Grafite e prata com um anel claro de eclipse.',
    'Graphite and silver with a bright eclipse ring.',
    'Grafito y plata con un anillo claro de eclipse.',
  )
  return L('Moldura exclusiva do Patrono.', 'Patron-only frame.', 'Marco exclusivo del Patrono.')
}

export function multiplayerPatronFrameClass(key: string): string {
  const frame = multiplayerPatronFrame(key)
  return frame ? `is-patron-frame is-patron-frame-${frame.slug}` : 'is-patron-frame'
}

export interface MultiplayerMedalAward {
  id: string
  medalKey: MultiplayerMedalKey
  seasonKey: string
  /** Origin of this milestone award, not the current season. Older payloads may omit it. */
  sourceSeasonNumber?: number | null
  finalRank: number | null
  awardedAt: string
  equipped: boolean
}

export interface MultiplayerMedalsResult {
  ok: boolean
  medals: MultiplayerMedalAward[]
  error?: string
}

export interface MultiplayerArenaChampionMedal {
  seasonNumber: number
  arenaNumber: number
}

export type MultiplayerArenaPlacement = 'champion' | 'runner_up' | 'third_place'

export interface MultiplayerArenaPlacementMedal extends MultiplayerArenaChampionMedal {
  placement: MultiplayerArenaPlacement
  finalRank: 1 | 2 | 3
}

export type MultiplayerArenaSeasonTier =
  | 'champion'
  | 'runner_up'
  | 'third_place'
  | 'fourth_place'
  | 'fifth_place'
  | 'top_10'

export interface MultiplayerArenaSeasonMedal {
  seasonNumber: number
  tier: MultiplayerArenaSeasonTier
}

export type MultiplayerPassportSeasonTier =
  | 'champion'
  | 'runner_up'
  | 'third_place'
  | 'fourth_place'
  | 'fifth_place'
  | 'top_10'
  | 'top_25'
  | 'top_50'
  | 'top_100'
  | 'participant'

export interface MultiplayerPassportSeasonMedal {
  seasonNumber: number
  tier: MultiplayerPassportSeasonTier
}

// Passport miles frames (migration 0225): pass_s<season>_<bronze|silver|gold>. From season 7 on,
// the close of a season gives each player one frame for the mark the level reached: bronze at
// level 10 (Viajante), silver at 20 (Explorador), gold at 30 (Embaixador). The award has no rank.
// These are not the passport_s<season>_<tier> frames of the ranking of Seasons 1 to 3.
export type MultiplayerPassLevelMetal = 'bronze' | 'silver' | 'gold'

export interface MultiplayerPassLevelMedal {
  seasonNumber: number
  metal: MultiplayerPassLevelMetal
  /** The level of the mark: 10, 20 or 30. */
  level: typeof PASS_MARKS[number]['level']
  tier: PassTier
}

// Division frames (migration 0157): series_s<season>_<a|b|c|d>_<tier>. The série sets the metal
// and the tier sets the cut. "g4", "g6" and "g8" carry the size of the promotion zone.
export type MultiplayerSeriesFrameTier = 'champion' | 'runner_up' | 'zone' | 'participant' | 'relegated'

export interface MultiplayerSeriesSeasonMedal {
  seasonNumber: number
  series: MultiplayerSeries
  tier: MultiplayerSeriesFrameTier
  /** The size of the G zone (4, 6 or 8). Null for the other tiers. */
  zoneSize: number | null
}

const MULTIPLAYER_SERIES_SEASON_MEDAL_RE = /^series_s([1-9]\d*)_([abcd])_(champion|runner_up|g([1-9]\d?)|participant|relegated)$/

// Seasons whose division frames have their own art. The art class goes on top of the metal and
// the cut, so the award keys stay the same. A season without art keeps the Season 4 frame.
const MULTIPLAYER_SERIES_SEASON_ART: ReadonlySet<number> = new Set([5, 6])

/** The class of a season's own division-frame art, or null for the base frame. */
export function multiplayerSeriesSeasonArtClass(seasonNumber: number): string | null {
  return MULTIPLAYER_SERIES_SEASON_ART.has(seasonNumber) ? `is-series-s${seasonNumber}-frame` : null
}

export function multiplayerSeriesSeasonMedal(key: MultiplayerMedalKey): MultiplayerSeriesSeasonMedal | null {
  const match = MULTIPLAYER_SERIES_SEASON_MEDAL_RE.exec(key)
  if (!match) return null
  const zoneSize = match[4] ? Number(match[4]) : null
  return {
    seasonNumber: Number(match[1]),
    series: match[2].toUpperCase() as MultiplayerSeries,
    tier: zoneSize ? 'zone' : match[3] as MultiplayerSeriesFrameTier,
    zoneSize,
  }
}

/**
 * The first season whose reward is the division frame. Seasons 1 to 3 had no séries and gave the
 * Passport frame (release_multiplayer_season_rewards, migration 0157).
 */
export const MULTIPLAYER_SERIES_FRAMES_FIRST_SEASON = 4

/**
 * The division frame of a standing, if the season ended as the table is today. The tiers are those
 * of grant_multiplayer_series_season_medals() (migration 0157), in the same order. The server reads
 * the movement from the next draw; before it, today's zone tells who moves. Null without a season
 * number or a position: a player without points in Série D is not in the table and gets no frame.
 */
export function multiplayerSeriesRewardMedalKey(standing: MultiplayerSeriesStanding): MultiplayerMedalKey | null {
  const { seasonNumber, series, position, zone } = standing
  if (seasonNumber === null || position === null) return null
  const scored = standing.totalPoints > 0
  const tier = scored && position === 1 ? 'champion'
    : scored && position === 2 ? 'runner_up'
    : zone === 'relegation' ? 'relegated'
    : zone === 'promotion' ? `g${MULTIPLAYER_SERIES_SPOTS[series].promotion}`
    : series === 'A' && scored && position <= 4 ? 'g4'
    : 'participant'
  return `series_s${seasonNumber}_${series.toLowerCase()}_${tier}`
}

/** The frame of a player who stays in the série outside the podium and the zones. */
export function multiplayerSeriesParticipantMedalKey(seasonNumber: number, series: MultiplayerSeries): MultiplayerMedalKey {
  return `series_s${seasonNumber}_${series.toLowerCase()}_participant`
}

/** The metal of a série frame: Diamante, Ouro, Prata, Bronze. */
export function multiplayerSeriesMetalName(series: MultiplayerSeries): string {
  if (series === 'A') return L('Diamante', 'Diamond', 'Diamante')
  if (series === 'B') return L('Ouro', 'Gold', 'Oro')
  if (series === 'C') return L('Prata', 'Silver', 'Plata')
  return L('Bronze', 'Bronze', 'Bronce')
}

function multiplayerSeriesTierLabel(medal: MultiplayerSeriesSeasonMedal): string {
  if (medal.tier === 'champion') return L('Campeão', 'Champion', 'Campeón')
  if (medal.tier === 'runner_up') return L('Vice-campeão', 'Runner-up', 'Subcampeón')
  if (medal.tier === 'zone') {
    // Série A sends nobody up: its G4 is the top four.
    return medal.series === 'A'
      ? L(`G${medal.zoneSize}`, `Top ${medal.zoneSize}`, `Top ${medal.zoneSize}`)
      : L(`G${medal.zoneSize}`, 'Promoted', 'Ascendido')
  }
  if (medal.tier === 'relegated') return L('Rebaixado', 'Relegated', 'Descendido')
  return L('Participante', 'Participant', 'Participante')
}

const MULTIPLAYER_ARENA_PLACEMENT_MEDAL_RE = /^arena_(champion|runner_up|third_place)_s([1-9]\d*)_a([1-9]\d*)$/
const MULTIPLAYER_ARENA_SEASON_MEDAL_RE = /^arena_season_s([1-9]\d*)_(champion|runner_up|third_place|fourth_place|fifth_place|top_10)$/
const MULTIPLAYER_PASSPORT_SEASON_MEDAL_RE = /^passport_s([1-9]\d*)_(champion|runner_up|third_place|fourth_place|fifth_place|top_10|top_25|top_50|top_100|participant)$/
const MULTIPLAYER_PASS_LEVEL_MEDAL_RE = /^pass_s([1-9]\d*)_(bronze|silver|gold)$/

// Arena seasons whose cumulative-ranking frames have their own art: Season 3 its stripes, Season 5
// the night scoreboard. The art class goes on top of the tier and palette classes, so the award
// keys stay the same. A season without art keeps the base frame of its palette.
const MULTIPLAYER_ARENA_SEASON_ART: ReadonlySet<number> = new Set([3, 5])

/** The class of an Arena season's own frame art, or null for the base frame. */
export function multiplayerArenaSeasonArtClass(seasonNumber: number): string | null {
  return MULTIPLAYER_ARENA_SEASON_ART.has(seasonNumber) ? `is-arena-season-${seasonNumber}-frame` : null
}

export function multiplayerArenaPlacementMedal(key: MultiplayerMedalKey): MultiplayerArenaPlacementMedal | null {
  const match = MULTIPLAYER_ARENA_PLACEMENT_MEDAL_RE.exec(key)
  if (!match) return null
  const placement = match[1] as MultiplayerArenaPlacement
  return {
    placement,
    seasonNumber: Number(match[2]),
    arenaNumber: Number(match[3]),
    finalRank: placement === 'champion' ? 1 : placement === 'runner_up' ? 2 : 3,
  }
}

export function multiplayerArenaChampionMedal(key: MultiplayerMedalKey): MultiplayerArenaChampionMedal | null {
  const medal = multiplayerArenaPlacementMedal(key)
  return medal?.placement === 'champion'
    ? { seasonNumber: medal.seasonNumber, arenaNumber: medal.arenaNumber }
    : null
}

export function multiplayerArenaSeasonMedal(key: MultiplayerMedalKey): MultiplayerArenaSeasonMedal | null {
  const match = MULTIPLAYER_ARENA_SEASON_MEDAL_RE.exec(key)
  if (!match) return null
  return {
    seasonNumber: Number(match[1]),
    tier: match[2] as MultiplayerArenaSeasonTier,
  }
}

export function multiplayerPassportSeasonMedal(key: MultiplayerMedalKey): MultiplayerPassportSeasonMedal | null {
  const match = MULTIPLAYER_PASSPORT_SEASON_MEDAL_RE.exec(key)
  if (!match) return null
  return {
    seasonNumber: Number(match[1]),
    tier: match[2] as MultiplayerPassportSeasonTier,
  }
}

/**
 * The Passport miles frame of a key, or null. The mark behind a metal is the one whose level gives
 * that key (passFrameKey over PASS_MARKS), so the levels and categories are written once.
 */
export function multiplayerPassLevelMedal(key: MultiplayerMedalKey): MultiplayerPassLevelMedal | null {
  const match = MULTIPLAYER_PASS_LEVEL_MEDAL_RE.exec(key)
  if (!match) return null
  const seasonNumber = Number(match[1])
  const mark = PASS_MARKS.find((candidate) => passFrameKey(seasonNumber, candidate.level) === key)
  if (!mark) return null
  return { seasonNumber, metal: match[2] as MultiplayerPassLevelMetal, level: mark.level, tier: mark.tier }
}

/** Arena and Passport frames repeat their palette every four seasons: 1 to 4. */
function multiplayerSeasonPalette(seasonNumber: number): number {
  return ((seasonNumber - 1) % 4) + 1
}

export function multiplayerPassportPaletteName(seasonNumber: number): string {
  const palette = multiplayerSeasonPalette(seasonNumber)
  if (palette === 2) return L('Esmeralda Dourada', 'Gilded Emerald', 'Esmeralda Dorada')
  if (palette === 3) return L('Carmim Rosé', 'Rosé Crimson', 'Carmesí Rosado')
  if (palette === 4) return L('Âmbar Grafite', 'Graphite Amber', 'Ámbar Grafito')
  return L('Aurora da Meia-Noite', 'Midnight Aurora', 'Aurora de Medianoche')
}

export function multiplayerMedalIcon(key: MultiplayerMedalKey): string {
  const milestone = parseMilestoneFrame(key)
  if (milestone) return milestoneFamilyIcon(milestone.family)
  const division = multiplayerSeriesSeasonMedal(key)
  if (division?.tier === 'champion') return '♛'
  if (division?.tier === 'runner_up') return '2'
  if (division?.tier === 'zone') return `G${division.zoneSize}`
  if (division?.tier === 'relegated') return '▼'
  if (division) return multiplayerSeriesMark(division.series)
  const arenaSeason = multiplayerArenaSeasonMedal(key)
  if (arenaSeason?.tier === 'champion') return 'Σ1'
  if (arenaSeason?.tier === 'runner_up') return 'Σ2'
  if (arenaSeason?.tier === 'third_place') return 'Σ3'
  if (arenaSeason?.tier === 'fourth_place') return 'Σ4'
  if (arenaSeason?.tier === 'fifth_place') return 'Σ5'
  if (arenaSeason) return 'Σ10'
  const arena = multiplayerArenaPlacementMedal(key)
  if (arena?.placement === 'champion') return `#${arena.arenaNumber}`
  if (arena) return String(arena.finalRank)
  const passport = multiplayerPassportSeasonMedal(key)
  if (passport?.tier === 'champion') return '✦'
  if (passport?.tier === 'runner_up') return '2'
  if (passport?.tier === 'third_place') return '3'
  if (passport?.tier === 'fourth_place') return '4'
  if (passport?.tier === 'fifth_place') return '5'
  if (passport?.tier === 'top_10') return '10'
  if (passport?.tier === 'top_25') return '25'
  if (passport?.tier === 'top_50') return '50'
  if (passport?.tier === 'top_100') return '100'
  if (passport) return `S${passport.seasonNumber}`
  const passLevel = multiplayerPassLevelMedal(key)
  if (passLevel) return String(passLevel.level)
  const weekend = multiplayerWeekendEditionMedal(key)
  if (weekend) return `${weekend.tier === 'champion' ? '♛' : 'F'}${weekend.edition}`
  if (key === 'weekend_champion') return '♛'
  if (key === 'preseason_champion') return 'PT'
  if (key === MULTIPLAYER_BLACK_2026_FRAME_KEY) return '26'
  const patronSeason = patronSeasonFrame(key)
  if (patronSeason) return patronSeason.glyph
  if (key === 'v3_champion') return '🏆'
  if (key === 'v3_runner_up') return '🥈'
  if (key === 'v3_third_place') return '🥉'
  // Keep fourth place legible as a rank seal instead of another blue-toned emoji.
  // Its dedicated navy-and-silver CSS treatment separates it from the Top 100 ribbon.
  if (key === 'v3_fourth_place') return '4'
  if (key === 'v3_fifth_place') return '5️⃣'
  if (key === 'v3_top_10') return '★'
  if (key === 'v3_top_100') return '100'
  return '⚽'
}

export function multiplayerMedalFrameClass(key: MultiplayerMedalKey): string {
  const milestone = parseMilestoneFrame(key)
  if (milestone) return `is-milestone-frame is-milestone-${milestone.family}-frame is-milestone-${milestone.metal}-frame`
  const division = multiplayerSeriesSeasonMedal(key)
  if (division) {
    const seasonArt = multiplayerSeriesSeasonArtClass(division.seasonNumber)
    return `is-art-frame is-series-frame is-series-${division.series.toLowerCase()}-frame is-series-${division.tier.replace('_', '-')}-frame${seasonArt ? ` ${seasonArt}` : ''}`
  }
  const arenaSeason = multiplayerArenaSeasonMedal(key)
  if (arenaSeason) {
    const palette = multiplayerSeasonPalette(arenaSeason.seasonNumber)
    const seasonArt = multiplayerArenaSeasonArtClass(arenaSeason.seasonNumber)
    return `is-arena-season-frame is-arena-season-${arenaSeason.tier.replaceAll('_', '-')}-frame is-arena-season-palette-${palette}-frame${seasonArt ? ` ${seasonArt}` : ''}`
  }
  const arena = multiplayerArenaPlacementMedal(key)
  if (arena) {
    const palette = multiplayerSeasonPalette(arena.seasonNumber)
    return `is-arena-placement-frame is-arena-${arena.placement.replaceAll('_', '-')}-frame is-arena-palette-${palette}-frame`
  }
  const passport = multiplayerPassportSeasonMedal(key)
  if (passport) {
    const palette = multiplayerSeasonPalette(passport.seasonNumber)
    const seasonFrame = passport.seasonNumber === 3 ? ' is-passport-season-3-frame' : ''
    return `is-passport-season-frame is-passport-${passport.tier.replaceAll('_', '-')}-frame is-passport-palette-${palette}-frame${seasonFrame}`
  }
  const passLevel = multiplayerPassLevelMedal(key)
  if (passLevel) {
    // The Passport season frame in the palette of the season, so every surface that draws a
    // Passport frame draws this one: gold takes the cut of the champion, silver of the runner-up
    // and bronze of the third place. The two is-pass-* classes set the metal and mark the family.
    const cut = passLevel.metal === 'gold' ? 'champion' : passLevel.metal === 'silver' ? 'runner-up' : 'third-place'
    return `is-passport-season-frame is-passport-${cut}-frame is-passport-palette-${multiplayerSeasonPalette(passLevel.seasonNumber)}-frame is-pass-level-frame is-pass-${passLevel.metal}-frame`
  }
  const weekend = multiplayerWeekendEditionMedal(key)
  if (weekend) {
    const edition = String(weekend.edition).padStart(3, '0')
    return `is-art-frame is-weekend-edition-frame is-weekend-edition-${weekend.tier}-frame is-weekend-${edition}-${weekend.tier}-frame${weekend.theme ? ` is-weekend-${weekend.theme}-frame` : ''}`
  }
  if (key === 'weekend_champion') return 'is-weekend-champion-frame'
  if (key === 'preseason_champion') return 'is-art-frame is-preseason-champion-frame'
  if (key === MULTIPLAYER_BLACK_2026_FRAME_KEY) return 'is-art-frame is-black-2026-frame'
  if (patronSeasonFrame(key)) return patronSeasonFrameClass(key)
  if (key === 'v3_champion') return 'is-champion-frame'
  if (key === 'v3_runner_up') return 'is-runner-up-frame'
  if (key === 'v3_third_place') return 'is-third-place-frame'
  if (key === 'v3_fourth_place') return 'is-fourth-place-frame'
  if (key === 'v3_fifth_place') return 'is-fifth-place-frame'
  if (key === 'v3_top_10') return 'is-top-10-frame'
  if (key === 'v3_top_100') return 'is-top-100-frame'
  return 'is-participant-frame'
}

export function multiplayerFrameClass(key: MultiplayerFrameKey): string {
  if (key === MULTIPLAYER_MEMBER_FRAME_KEY) return 'is-member-frame'
  if (isMultiplayerPatronFrameKey(key)) return multiplayerPatronFrameClass(key)
  return multiplayerMedalFrameClass(key)
}

export function multiplayerFrameIcon(key: MultiplayerFrameKey): string {
  if (key === MULTIPLAYER_MEMBER_FRAME_KEY) return '👑'
  const patron = multiplayerPatronFrame(key)
  if (patron) return patron.icon
  return multiplayerMedalIcon(key)
}

export function multiplayerFrameLabel(key: MultiplayerFrameKey): string {
  if (key === MULTIPLAYER_MEMBER_FRAME_KEY) {
    return L('Moldura de membro', 'Member frame', 'Marco de miembro')
  }
  if (isMultiplayerPatronFrameKey(key)) return multiplayerPatronFrameLabel(key)
  return multiplayerMedalLabel(key)
}

export function multiplayerPlayerFrameKey(player: {
  is_member?: boolean
  is_patron?: boolean
  equipped_frame_key?: string | null
}): MultiplayerFrameKey | null {
  const equipped = player.equipped_frame_key?.trim()
  if (equipped === 'none') return null
  if (equipped === MULTIPLAYER_MEMBER_FRAME_KEY) {
    return player.is_member === true ? MULTIPLAYER_MEMBER_FRAME_KEY : null
  }
  if (isMultiplayerPatronFrameKey(equipped)) {
    // The server already drops the patron frame when patron_until expires. Revoke here only when
    // the row states the tier, because most player rows omit is_patron.
    if (player.is_patron !== false) return equipped ?? null
    return player.is_member === true ? MULTIPLAYER_MEMBER_FRAME_KEY : null
  }
  if (equipped) return equipped
  // Older functions do not send equipped_frame_key. Preserve the existing member frame while
  // the edge function and front end roll out independently.
  return player.is_member === true ? MULTIPLAYER_MEMBER_FRAME_KEY : null
}

export function multiplayerMedalLabel(key: MultiplayerMedalKey): string {
  const milestone = parseMilestoneFrame(key)
  if (milestone) return `${milestoneFamilyLabel(milestone.family)} · ${milestoneMetalLabel(milestone.metal)}`
  const division = multiplayerSeriesSeasonMedal(key)
  if (division) {
    const tier = multiplayerSeriesTierLabel(division)
    return multiplayerSeriesText(
      `${tier} · {serie} · Temporada ${division.seasonNumber}`,
      `${tier} · {serie} · Season ${division.seasonNumber}`,
      `${tier} · {serie} · Temporada ${division.seasonNumber}`,
      { serie: multiplayerSeriesLabel(division.series) },
    )
  }
  const arenaSeason = multiplayerArenaSeasonMedal(key)
  if (arenaSeason) {
    if (arenaSeason.tier === 'champion') {
      return L(
        `Campeão geral da Arena — Temporada ${arenaSeason.seasonNumber}`,
        `Arena overall champion — Season ${arenaSeason.seasonNumber}`,
        `Campeón general de la Arena — Temporada ${arenaSeason.seasonNumber}`,
      )
    }
    if (arenaSeason.tier === 'runner_up') {
      return L(
        `Vice-campeão geral da Arena — Temporada ${arenaSeason.seasonNumber}`,
        `Arena overall runner-up — Season ${arenaSeason.seasonNumber}`,
        `Subcampeón general de la Arena — Temporada ${arenaSeason.seasonNumber}`,
      )
    }
    const placement = arenaSeason.tier === 'third_place'
      ? L('3º lugar geral', '3rd overall', '3.er lugar general')
      : arenaSeason.tier === 'fourth_place'
        ? L('4º lugar geral', '4th overall', '4.º lugar general')
        : arenaSeason.tier === 'fifth_place'
          ? L('5º lugar geral', '5th overall', '5.º lugar general')
          : L('Top 10 geral', 'Overall Top 10', 'Top 10 general')
    return L(
      `${placement} da Arena — Temporada ${arenaSeason.seasonNumber}`,
      `${placement} in Arena — Season ${arenaSeason.seasonNumber}`,
      `${placement} de la Arena — Temporada ${arenaSeason.seasonNumber}`,
    )
  }
  const arena = multiplayerArenaPlacementMedal(key)
  if (arena) {
    const placement = arena.placement === 'champion'
      ? L('Campeão', 'Champion', 'Campeón')
      : arena.placement === 'runner_up'
        ? L('Vice-campeão', 'Runner-up', 'Subcampeón')
        : L('3º lugar', '3rd place', '3.er lugar')
    return L(
      `${placement} da Arena #${arena.arenaNumber} — Temporada ${arena.seasonNumber}`,
      `${placement} · Arena #${arena.arenaNumber} — Season ${arena.seasonNumber}`,
      `${placement} de la Arena #${arena.arenaNumber} — Temporada ${arena.seasonNumber}`,
    )
  }
  const passport = multiplayerPassportSeasonMedal(key)
  if (passport) {
    const placement = passport.tier === 'champion'
      ? L('Campeão', 'Champion', 'Campeón')
      : passport.tier === 'runner_up'
        ? L('Vice-campeão', 'Runner-up', 'Subcampeón')
      : passport.tier === 'third_place'
          ? L('3º lugar', '3rd place', '3.er lugar')
          : passport.tier === 'fourth_place'
            ? L('4º lugar', '4th place', '4.º lugar')
            : passport.tier === 'fifth_place'
              ? L('5º lugar', '5th place', '5.º lugar')
          : passport.tier === 'top_10'
            ? 'Top 10'
            : passport.tier === 'top_25'
              ? 'Top 25'
              : passport.tier === 'top_50'
                ? 'Top 50'
            : passport.tier === 'top_100'
              ? 'Top 100'
              : L('Participante', 'Participant', 'Participante')
    return L(
      `${placement} · Passaporte ${passport.seasonNumber}`,
      `${placement} · Passport ${passport.seasonNumber}`,
      `${placement} · Pasaporte ${passport.seasonNumber}`,
    )
  }
  const passLevel = multiplayerPassLevelMedal(key)
  if (passLevel) {
    // The season as the Passport ranking frames above write it; the category takes the place of
    // their placement, after the name, so the two families read apart in a gallery.
    const tier = passTierLabel(passLevel.tier)
    return L(
      `Passaporte ${passLevel.seasonNumber} · ${tier}`,
      `Passport ${passLevel.seasonNumber} · ${tier}`,
      `Pasaporte ${passLevel.seasonNumber} · ${tier}`,
    )
  }
  const weekend = multiplayerWeekendEditionMedal(key)
  if (weekend) {
    const n = weekend.edition
    if (weekend.theme === 'black') {
      return weekend.tier === 'champion'
        ? L('Campeão · FdS edição Black', 'Champion · Weekend League Black edition', 'Campeón · FdS edición Black')
        : L('Participante · FdS edição Black', 'Participant · Weekend League Black edition', 'Participante · FdS edición Black')
    }
    return weekend.tier === 'champion'
      ? L(`Campeão · Liga FDS #${n}`, `Champion · Weekend League #${n}`, `Campeón · Liga FDS #${n}`)
      : L(`Participante · Liga FDS #${n}`, `Participant · Weekend League #${n}`, `Participante · Liga FDS #${n}`)
  }
  if (key === 'preseason_champion') return L('Campeão da Pré-temporada', 'Pre-season champion', 'Campeón de la Pretemporada')
  if (key === MULTIPLAYER_BLACK_2026_FRAME_KEY) return 'Black 26'
  if (patronSeasonFrame(key)) return patronSeasonFrameLabel(key)
  if (key === 'weekend_champion') return L('Campeão da Liga do Fim de Semana', 'Weekend League champion', 'Campeón de la Liga del Fin de Semana')
  if (key === 'v3_champion') return L('Campeão da Era Clássica', 'Classic Era champion', 'Campeón de la Era Clásica')
  if (key === 'v3_runner_up') return L('Vice da Era Clássica', 'Classic Era runner-up', 'Subcampeón de la Era Clásica')
  if (key === 'v3_third_place') return L('3º lugar da Era Clássica', 'Classic Era third place', '3.º de la Era Clásica')
  if (key === 'v3_fourth_place') return L('4º lugar da Era Clássica', 'Classic Era fourth place', '4.º de la Era Clásica')
  if (key === 'v3_fifth_place') return L('5º lugar da Era Clássica', 'Classic Era fifth place', '5.º de la Era Clásica')
  if (key === 'v3_top_10') return L('Top 10 da Era Clássica', 'Classic Era top 10', 'Top 10 de la Era Clásica')
  if (key === 'v3_top_100') return L('Top 100 da Era Clássica', 'Classic Era top 100', 'Top 100 de la Era Clásica')
  if (key === 'v3_participant') return L('Pioneiro da Era Clássica', 'Classic Era pioneer', 'Pionero de la Era Clásica')
  return L('Medalha multiplayer', 'Multiplayer medal', 'Medalla multijugador')
}

export function multiplayerMedalDescription(key: MultiplayerMedalKey): string {
  const milestone = parseMilestoneFrame(key)
  if (milestone) return `${milestoneFamilyDetail(milestone.family)}.`
  const division = multiplayerSeriesSeasonMedal(key)
  if (division) {
    const labels = { serie: multiplayerSeriesLabel(division.series) }
    const metal = multiplayerSeriesMetalName(division.series)
    const n = division.seasonNumber
    if (division.tier === 'champion') return multiplayerSeriesText(`Campeão da {serie} na Temporada ${n}. Moldura ${metal} para sempre.`, `{serie} champion in Season ${n}. A ${metal} frame, forever.`, `Campeón de la {serie} en la Temporada ${n}. Marco ${metal} para siempre.`, labels)
    if (division.tier === 'runner_up') return multiplayerSeriesText(`Vice da {serie} na Temporada ${n}. Moldura ${metal} para sempre.`, `{serie} runner-up in Season ${n}. A ${metal} frame, forever.`, `Subcampeón de la {serie} en la Temporada ${n}. Marco ${metal} para siempre.`, labels)
    if (division.tier === 'zone' && division.series === 'A') return multiplayerSeriesText(`Terminou no G${division.zoneSize} da {serie} na Temporada ${n}.`, `Finished in the {serie} top ${division.zoneSize} in Season ${n}.`, `Terminó en el top ${division.zoneSize} de la {serie} en la Temporada ${n}.`, labels)
    if (division.tier === 'zone') return multiplayerSeriesText(`Subiu da {serie} pelo G${division.zoneSize} na Temporada ${n}.`, `Promoted from {serie} in Season ${n}.`, `Ascendió de la {serie} en la Temporada ${n}.`, labels)
    if (division.tier === 'relegated') return multiplayerSeriesText(`Caiu da {serie} na Temporada ${n}. Faz parte do futebol.`, `Relegated from {serie} in Season ${n}. That is football.`, `Descendió de la {serie} en la Temporada ${n}. Así es el fútbol.`, labels)
    return multiplayerSeriesText(`Disputou a {serie} na Temporada ${n}.`, `Played {serie} in Season ${n}.`, `Disputó la {serie} en la Temporada ${n}.`, labels)
  }
  if (key === 'preseason_champion') return L('Campeão da pré-temporada do multiplayer, antes da primeira temporada. Uma conquista única, para sempre.', 'Multiplayer pre-season champion, before the first season. A unique achievement, forever.', 'Campeón de la pretemporada del multijugador, antes de la primera temporada. Un logro único, para siempre.')
  if (key === MULTIPLAYER_BLACK_2026_FRAME_KEY) return L(
    'Assinou ou renovou na Black Friday 2026. Moldura exclusiva da campanha: depois dela, não pode mais ser conquistada.',
    'Subscribed or renewed during Black Friday 2026. A campaign-only frame: once it ends, it can no longer be earned.',
    'Se suscribió o renovó en el Black Friday 2026. Marco exclusivo de la campaña: cuando termina, ya no se puede conseguir.',
  )
  if (patronSeasonFrame(key)) return patronSeasonFrameDescription(key)
  if (key === 'weekend_001_champion') return L('Campeão geral da primeira Liga do Fim de Semana. Uma conquista única, para sempre.', 'Overall champion of the first Weekend League. A unique achievement, forever.', 'Campeón general de la primera Liga del Fin de Semana. Un logro único, para siempre.')
  if (key === 'weekend_001_participant') return L('Jogou ao menos uma sala da Liga FDS #1. Você fez parte da primeira edição.', 'Played at least one room in Weekend League #1. You were part of the first edition.', 'Jugó al menos una sala de la Liga FDS #1. Fuiste parte de la primera edición.')
  const weekend = multiplayerWeekendEditionMedal(key)
  if (weekend) {
    const n = weekend.edition
    if (weekend.theme === 'black') {
      return weekend.tier === 'champion'
        ? L(`Campeão geral da FdS edição Black (Liga FDS #${n}), a edição de pontos em dobro. Uma conquista única, para sempre.`, `Overall champion of the Weekend League Black edition (#${n}), the double-points edition. A unique achievement, forever.`, `Campeón general de la FdS edición Black (Liga FDS #${n}), la edición de puntos dobles. Un logro único, para siempre.`)
        : L(`Jogou ao menos uma sala da FdS edição Black (Liga FDS #${n}). Você fez parte dessa edição.`, `Played at least one room in the Weekend League Black edition (#${n}). You were part of this edition.`, `Jugó al menos una sala de la FdS edición Black (Liga FDS #${n}). Fuiste parte de esta edición.`)
    }
    return weekend.tier === 'champion'
      ? L(`Campeão geral da Liga FDS #${n}. Uma conquista única, para sempre.`, `Overall champion of Weekend League #${n}. A unique achievement, forever.`, `Campeón general de la Liga FDS #${n}. Un logro único, para siempre.`)
      : L(`Jogou ao menos uma sala da Liga FDS #${n}. Você fez parte dessa edição.`, `Played at least one room in Weekend League #${n}. You were part of this edition.`, `Jugó al menos una sala de la Liga FDS #${n}. Fuiste parte de esta edición.`)
  }
  // The generic award of an edition that has no frames of its own yet. It names no edition.
  if (key === 'weekend_champion') return L(
    'Campeão geral de uma edição da Liga do Fim de Semana. Uma conquista única, para sempre.',
    'Overall champion of a Weekend League edition. A unique achievement, forever.',
    'Campeón general de una edición de la Liga del Fin de Semana. Un logro único, para siempre.',
  )
  const arenaSeason = multiplayerArenaSeasonMedal(key)
  if (arenaSeason) {
    return L(
      `Recompensa permanente do ranking acumulado da Arena na Temporada ${arenaSeason.seasonNumber}.`,
      `Permanent reward from the cumulative Arena ranking in Season ${arenaSeason.seasonNumber}.`,
      `Recompensa permanente del ranking acumulado de la Arena en la Temporada ${arenaSeason.seasonNumber}.`,
    )
  }
  const arena = multiplayerArenaPlacementMedal(key)
  if (arena) {
    return L(
      `Terminou a Arena #${arena.arenaNumber} em ${arena.finalRank}º lugar. Conquista permanente da Temporada ${arena.seasonNumber}.`,
      `Finished Arena #${arena.arenaNumber} in place #${arena.finalRank}. A permanent Season ${arena.seasonNumber} achievement.`,
      `Terminó la Arena #${arena.arenaNumber} en el puesto ${arena.finalRank}. Logro permanente de la Temporada ${arena.seasonNumber}.`,
    )
  }
  const passport = multiplayerPassportSeasonMedal(key)
  if (passport) {
    const paletteName = multiplayerPassportPaletteName(passport.seasonNumber)
    return L(
      `Recompensa permanente da Temporada ${passport.seasonNumber}, com moldura ${paletteName}.`,
      `Permanent Season ${passport.seasonNumber} reward with a ${paletteName} frame.`,
      `Recompensa permanente de la Temporada ${passport.seasonNumber}, con marco ${paletteName}.`,
    )
  }
  const passLevel = multiplayerPassLevelMedal(key)
  if (passLevel) {
    return L(
      `Moldura do Passaporte da Temporada ${passLevel.seasonNumber}: nível ${passLevel.level} no Programa de Milhas.`,
      `Passport frame of Season ${passLevel.seasonNumber}: level ${passLevel.level} in the Miles Program.`,
      `Marco del Pasaporte de la Temporada ${passLevel.seasonNumber}: nivel ${passLevel.level} en el Programa de Millas.`,
    )
  }
  if (key === 'v3_participant') {
    return L(
      'Participou do ranking antes do Passaporte.',
      'Played in the leaderboard before the Passport.',
      'Participó en el ranking antes del Pasaporte.',
    )
  }
  return L(
    'Conquista permanente da temporada que abriu o multiplayer.',
    'Permanent achievement from the season that opened multiplayer.',
    'Logro permanente de la temporada que inauguró el multijugador.',
  )
}

export function multiplayerMilestoneAwardLabels(award: Pick<MultiplayerMedalAward, 'medalKey' | 'sourceSeasonNumber'>) {
  const milestone = parseMilestoneFrame(award.medalKey)
  return milestone && {
    category: milestoneFamilyLabel(milestone.family),
    tier: milestoneTierLabel(milestone.metal, award.sourceSeasonNumber),
  }
}

export function multiplayerMedalAwardLabel(award: Pick<MultiplayerMedalAward, 'medalKey' | 'sourceSeasonNumber'>): string {
  const milestone = multiplayerMilestoneAwardLabels(award)
  return milestone ? `${milestone.category} · ${milestone.tier}` : multiplayerMedalLabel(award.medalKey)
}

export function shapeMultiplayerMedal(row: Record<string, unknown>): MultiplayerMedalAward {
  return {
    id: scalarText(row.id) ?? '',
    medalKey: scalarText(row.medal_key) ?? 'unknown',
    seasonKey: scalarText(row.season_key) ?? '',
    sourceSeasonNumber: milestoneSourceSeasonNumber(row.source_season_number),
    finalRank: row.final_rank == null ? null : Number(row.final_rank),
    awardedAt: scalarText(row.awarded_at) ?? '',
    equipped: row.equipped === true,
  }
}

export async function fetchMyMultiplayerMedals(): Promise<MultiplayerMedalsResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, medals: [], error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_my_medals')
  const { data, error } = answer
  if (error) return { ok: false, medals: [], error: error.message }
  if (data == null) return { ok: true, medals: [] }
  // A body the client cannot read must not open the medal editor over medals that never loaded.
  if (!Array.isArray(data)) return { ok: false, medals: [], error: INVALID_RPC_RESPONSE }
  const medals = data.flatMap((row: unknown) => isMedalRow(row) ? [shapeMultiplayerMedal(row)] : [])
  if (data.length > 0 && medals.length === 0) return { ok: false, medals: [], error: INVALID_RPC_RESPONSE }
  return { ok: true, medals: highestMilestoneAwards(medals) }
}

// A row without its medal key would show as a generic "Multiplayer medal" the player never won.
function isMedalRow(row: unknown): row is Record<string, unknown> {
  if (!isRecord(row) || typeof row.medal_key !== 'string' || row.medal_key === '') return false
  return row.final_rank == null || (typeof row.final_rank === 'number' && Number.isFinite(row.final_rank))
}

export async function equipMyMultiplayerMedal(awardId: string): Promise<{ ok: boolean; error?: string }> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_equip_medal', { p_award_id: awardId })
  const { data, error } = answer
  if (error) return { ok: false, error: error.message }
  return data === true ? { ok: true } : { ok: false, error: 'medal-not-owned' }
}

export async function equipMyMultiplayerPatronFrame(
  frameKey: string,
  awardId?: string | null,
): Promise<{ ok: boolean; error?: string }> {
  if (!isMultiplayerPatronFrameKey(frameKey)) return { ok: false, error: 'frame-unknown' }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_equip_patron_frame', {
    p_frame_key: frameKey,
    p_award_id: awardId ?? null,
  })
  const { data, error } = answer
  if (error) {
    return {
      ok: false,
      error: error.message.includes('multiplayer-frame-patron-only') ? 'patron-required' : error.message,
    }
  }
  return data === true ? { ok: true } : { ok: false, error: 'patron-required' }
}

export async function equipMyMultiplayerMemberFrame(): Promise<{ ok: boolean; error?: string }> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_equip_member_frame')
  const { data, error } = answer
  if (error) return { ok: false, error: error.message }
  return data === true ? { ok: true } : { ok: false, error: 'membership-required' }
}
