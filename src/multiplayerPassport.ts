import { leagueIsLive } from './competitionLaunch'
import { displayText, fmtNum, L } from './i18n'
import { listText } from './listText'
import {
  MULTIPLAYER_ROOM_SIZES,
  multiplayerCompetitionLabel,
  type MultiplayerCompetition,
} from './multiplayer'
import { multiplayerCreateMissingTier, type MultiplayerCreateViewer } from './multiplayerCreateLock'
import { multiplayerPassportFamily } from '../supabase/functions/_shared/multiplayerEuropeanLeagues'
import { PASSPORT_BONUS_EXCLUDED_FAMILIES } from '../supabase/functions/_shared/multiplayerPassportBonus'
import type { MultiplayerCreateTier } from '../supabase/functions/_shared/multiplayerCreateLock'
import type { MultiplayerPassportRow } from './overallRanking'

// The season Passport: one page for each competition, one stamp for each style (Normal,
// Enciclopédia and Estrelas). The server owns the stamps (multiplayer_passport_status). This
// module counts them and writes the labels. The Ranking card and the Passport screen share it.

export const PASSPORT_STYLES_PER_COMPETITION = 3
/**
 * Every room competition is a page of its own: a competition would have none only if its results
 * counted on the page of another (multiplayerPassportFamily), and none does. The server lists the
 * six league pages in the same place, between the Premier League and the Champions League
 * (multiplayer_passport_status). A signed-out visitor sees the pages of livePassportCompetitions.
 */
export const MULTIPLAYER_PASSPORT_COMPETITIONS = (Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[])
  .filter((competition) => multiplayerPassportFamily(competition) === competition)

/**
 * The pages this client shows now (src/competitionLaunch.ts): a competition of season 7 has no page
 * before its date, nor in a store app older than the binary that declares it.
 */
export function livePassportCompetitions(): MultiplayerCompetition[] {
  return MULTIPLAYER_PASSPORT_COMPETITIONS.filter((competition) => leagueIsLive(competition))
}

/** Closed seasons retain the competition count available during that season. */
export function passportSeasonCompetitionCount(seasonKey?: string): number {
  if (seasonKey && /^\d{4}-\d{2}-\d{2}$/.test(seasonKey)) {
    if (seasonKey < '2026-09-06') return 10
    if (seasonKey < '2026-09-27') return 12
    // The pages of season 7 (the Copa Sudamericana, 0203, and the six league rooms, 0210) exist
    // from the season that starts on 30 November 2026.
    if (seasonKey < '2026-11-30') return 13
  }
  return livePassportCompetitions().length
}

/**
 * Pages that have stamps but do not count toward the ×1.10 bonus: the Weekend League, the Copa
 * Sudamericana and the six league rooms. The server checks `mastered and family not in (...)`, with
 * this list, against `required_families` (passport_complete). The list is shared with the server's
 * scoring port (supabase/functions/_shared/multiplayerPassportBonus.ts).
 */
export const PASSPORT_BONUS_EXCLUDED_COMPETITIONS: readonly MultiplayerCompetition[] = PASSPORT_BONUS_EXCLUDED_FAMILIES

export function isPassportBonusCompetition(family: string): boolean {
  return !(PASSPORT_BONUS_EXCLUDED_COMPETITIONS as readonly string[]).includes(family)
}

/** How many competitions the current season needs fully stamped for the ×1.10 bonus. */
export function passportBonusCompetitionCount(): number {
  return MULTIPLAYER_PASSPORT_COMPETITIONS.filter(isPassportBonusCompetition).length
}

/** The pages that the ×1.10 bonus and the "Mestre do Passaporte" title need. */
export function passportBonusRows<Row extends { family: string }>(rows: readonly Row[]): Row[] {
  return rows.filter((row) => isPassportBonusCompetition(row.family))
}

/** Every bonus page has its three stamps: what the server calls passport_complete. */
export function passportComplete(rows: readonly MultiplayerPassportRow[]): boolean {
  const required = passportBonusRows(rows)
  return required.length > 0 && required.every((row) => row.mastered)
}

/**
 * One sentence that names the pages outside the ×1.10 bonus, in page order. `families` are the pages
 * on screen; by default, the ones this client shows now. Empty when none of them is outside.
 */
export function passportBonusExcludedNote(families: readonly string[] = livePassportCompetitions()): string {
  const names = families.filter((family) => !isPassportBonusCompetition(family)).map(passportCompetitionLabel)
  if (names.length === 0) return ''
  if (names.length === 1) {
    return L(
      `Esta página rende carimbos e pontos, mas fica fora do bônus: ${names[0]}.`,
      `This page earns stamps and points but stays out of the bonus: ${names[0]}.`,
      `Esta página da sellos y puntos, pero queda fuera del bono: ${names[0]}.`,
    )
  }
  const list = listText(names)
  return L(
    `Estas páginas rendem carimbos e pontos, mas ficam fora do bônus: ${list}.`,
    `These pages earn stamps and points but stay out of the bonus: ${list}.`,
    `Estas páginas dan sellos y puntos, pero quedan fuera del bono: ${list}.`,
  )
}

export type PassportStyle = 'normal' | 'encyclopedia' | 'stars'
export const PASSPORT_STYLES: readonly PassportStyle[] = ['normal', 'encyclopedia', 'stars']

export interface PassportTotals {
  stamps: number
  total: number
  /** Pages with all three stamps. */
  mastered: number
  competitions: number
}

function isPassportCompetition(family: string): family is MultiplayerCompetition {
  return (MULTIPLAYER_PASSPORT_COMPETITIONS as string[]).includes(family)
}

/**
 * A readable name made from a competition id: "copa_do_nordeste" is "Copa Do Nordeste" and "ligue2"
 * is "Ligue 2". It stands in for the name of a page that this bundle does not know, which happens
 * when the server lists a competition newer than the bundle (an app that has not taken the update
 * yet, a tab that was never reloaded). The raw id is never shown.
 */
export function passportFallbackLabel(family: string): string {
  // The row comes from the server: a row without a family still gets a name.
  const words = (typeof family === 'string' ? family : '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/(\p{L})(?=\p{N})|(\p{N})(?=\p{L})/gu, '$1$2 ')
    .trim()
    .split(' ')
    .filter(Boolean)
  if (words.length === 0) return L('Competição', 'Competition', 'Competición')
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

export function passportCompetitionLabel(family: string): string {
  return isPassportCompetition(family) ? multiplayerCompetitionLabel(family) : displayText(passportFallbackLabel(family))
}

/** A player without a membership: the viewer of a visitor, and of the counts that sell the membership. */
const FREE_VIEWER: MultiplayerCreateViewer = { paid: false, patron: false }

/**
 * The mark of a page for the viewer: the tier the account lacks to create a room of its competition
 * now ('member', or 'patron' while the launch lock of the competition lasts), or null when the
 * account creates the room. It is the answer that locks the create button of the lobby, by the rule
 * the server decides with (multiplayerCreateMissingTier): a member who is not a Patrono has the
 * mark of the Patrono while the lock lasts. A friend's invite and the public list still let anyone
 * in. Without a viewer it is the mark of a free player. The surface of the click is
 * multiplayerCreateUpsellSurface.
 */
export function passportPagePerk(family: string, viewer: MultiplayerCreateViewer = FREE_VIEWER): MultiplayerCreateTier | null {
  return isPassportCompetition(family) ? multiplayerCreateMissingTier(family, viewer) : null
}

export function passportStyleStamped(row: MultiplayerPassportRow, style: PassportStyle): boolean {
  if (style === 'normal') return row.normal_completed === true
  if (style === 'encyclopedia') return row.encyclopedia_completed === true
  return row.stars_completed === true
}

export function passportPageStamps(row: MultiplayerPassportRow): number {
  return PASSPORT_STYLES.filter((style) => passportStyleStamped(row, style)).length
}

/**
 * The Weekend League page counts rooms, not styles. The live draft forces Estrelas, so from
 * Season 5 the server gives one stamp for each weekend room, with a maximum of three.
 */
export function passportCountsRooms(family: string): boolean {
  return family === 'weekend'
}

/** A weekend page fills its stamps from the left, one for each room. Other pages show each style. */
export function passportStampLit(row: MultiplayerPassportRow, style: PassportStyle): boolean {
  if (passportCountsRooms(row.family)) return PASSPORT_STYLES.indexOf(style) < passportPageStamps(row)
  return passportStyleStamped(row, style)
}

/** The stamp label. A weekend page shows the room number in place of the style. */
export function passportStampLabel(family: string, style: PassportStyle): string {
  if (!passportCountsRooms(family)) return passportStyleLabel(style, true)
  const room = PASSPORT_STYLES.indexOf(style) + 1
  return L(`Sala ${room}`, `Room ${room}`, `Sala ${room}`)
}

/** The sign inside a stamp. A weekend page shows the room number. */
export function passportStampGlyph(family: string, style: PassportStyle): string {
  if (!passportCountsRooms(family)) return passportStyleGlyph(style)
  return String(PASSPORT_STYLES.indexOf(style) + 1)
}

/** The first style without a stamp, in page order. A full page gives null. */
export function passportMissingStyle(row: MultiplayerPassportRow): PassportStyle | null {
  return PASSPORT_STYLES.find((style) => !passportStyleStamped(row, style)) ?? null
}

/** Without rows, the totals count every page this client shows, so the card still reads "0/36". */
export function passportTotals(rows: readonly MultiplayerPassportRow[]): PassportTotals {
  const competitions = rows.length || livePassportCompetitions().length
  return {
    stamps: rows.reduce((sum, row) => sum + passportPageStamps(row), 0),
    total: competitions * PASSPORT_STYLES_PER_COMPETITION,
    mastered: rows.filter((row) => row.mastered).length,
    competitions,
  }
}

/**
 * The open stamps, and how many of them sit in member competitions. A page whose room only a
 * Patrono creates now is not one of them: a membership does not open it.
 */
export function passportMissingStamps(rows: readonly MultiplayerPassportRow[]): { missing: number; memberOnly: number } {
  return rows.reduce((sum, row) => {
    const missing = PASSPORT_STYLES_PER_COMPETITION - passportPageStamps(row)
    return {
      missing: sum.missing + missing,
      memberOnly: sum.memberOnly + (passportPagePerk(row.family) === 'member' ? missing : 0),
    }
  }, { missing: 0, memberOnly: 0 })
}

/**
 * One sentence with the stamps left for the "Mestre do Passaporte" title: `missing` open stamps on
 * the bonus pages, `memberOnly` of them in member-only competitions. Pass `memberOnly: 0` to a
 * member, who reads no second half. One stamp reads in the singular. Empty when nothing is left.
 */
export function passportTitleMissingNote({ missing, memberOnly }: { missing: number; memberOnly: number }): string {
  if (missing <= 0) return ''
  const one = missing === 1
  const left = one
    ? L('Falta 1 carimbo para o título', '1 stamp left for the title', 'Falta 1 sello para el título')
    : L(
      `Faltam ${fmtNum(missing)} carimbos para o título`,
      `${fmtNum(missing)} stamps left for the title`,
      `Faltan ${fmtNum(missing)} sellos para el título`,
    )
  if (memberOnly <= 0) return `${left}.`
  const where = one
    ? L('e ele está em uma competição de membro', 'and it is in a member competition', 'y está en una competición de miembro')
    : memberOnly === 1
      ? L(
        'e 1 deles está em uma competição de membro',
        'and 1 of them is in a member competition',
        'y 1 de ellos está en una competición de miembro',
      )
      : L(
        `e ${fmtNum(memberOnly)} deles estão em competições de membro`,
        `and ${fmtNum(memberOnly)} of them are in member competitions`,
        `y ${fmtNum(memberOnly)} de ellos están en competiciones de miembro`,
      )
  return `${left}, ${where}.`
}

/** The first of `open`, in page order, that the viewer creates a room of. */
function firstCreatablePage(open: readonly MultiplayerPassportRow[], viewer: MultiplayerCreateViewer): MultiplayerPassportRow | null {
  return open.find((row) => passportPagePerk(row.family, viewer) === null) ?? null
}

/**
 * The first of `open` when the viewer creates a room of none of them, so the step is a seat in a
 * room somebody else opened: a member page first (more accounts open its rooms than the rooms of a
 * page of the Patrono), then the first of all.
 */
function firstJoinablePage(open: readonly MultiplayerPassportRow[], viewer: MultiplayerCreateViewer): MultiplayerPassportRow | null {
  return open.find((row) => passportPagePerk(row.family, viewer) === 'member') ?? open[0] ?? null
}

/**
 * The next page to play, among the pages that count toward the bonus: the first open page the
 * viewer creates a room of. When the viewer creates a room of none of the open pages, the first
 * open one to join a room of (firstJoinablePage); the screen then says "join an open room"
 * (passportPagePerk of the page is not null).
 */
export function passportNextPage(rows: readonly MultiplayerPassportRow[], viewer: MultiplayerCreateViewer): MultiplayerPassportRow | null {
  const open = rows.filter((row) => !row.mastered && isPassportBonusCompetition(row.family))
  return firstCreatablePage(open, viewer) ?? firstJoinablePage(open, viewer)
}

/** The player has a valid room of the season on this page: the server gave it a stamp. */
export function passportPagePlayed(row: MultiplayerPassportRow): boolean {
  return row.rooms_played > 0 || passportPageStamps(row) > 0
}

/**
 * In a season of the miles (src/multiplayerPass.ts), the pages of the competitions that
 * "Passaporte completo" asks for and the player has no room in yet, in page order. `required` is
 * the list of the server.
 */
export function passportMilesMissingPages(
  rows: readonly MultiplayerPassportRow[],
  required: readonly string[],
): MultiplayerPassportRow[] {
  return rows.filter((row) => required.includes(row.family) && !passportPagePlayed(row))
}

/** What the next room of a page gives in a season of the miles. */
export type PassportMilesStep = 'competition' | 'style'

/**
 * The next page to play in a season of the miles, and what it gives. A new competition comes first
 * (it gives the most miles): a required one, then any other. Then a page with a style left.
 *
 * The step is one the viewer starts alone: every page the viewer creates a room of comes before a
 * page whose room only a higher tier creates (a member page for a free player, a page of the
 * Patrono while its launch lock lasts). Such a page is the answer only when no other is left, in the
 * same order; the screen then says "join an open room" (passportPagePerk of the page is not null).
 */
export function passportMilesNextPage(
  rows: readonly MultiplayerPassportRow[],
  required: readonly string[],
  viewer: MultiplayerCreateViewer,
): { row: MultiplayerPassportRow; step: PassportMilesStep } | null {
  const unplayed = rows.filter((row) => !passportPagePlayed(row))
  const unplayedRequired = unplayed.filter((row) => required.includes(row.family))
  // A stamp left on a page already played (on the Weekend League page, its second and third rooms).
  const styleLeft = rows.filter((row) => !row.mastered)
  for (const pick of [firstCreatablePage, firstJoinablePage]) {
    const competition = pick(unplayedRequired, viewer) ?? pick(unplayed, viewer)
    if (competition) return { row: competition, step: 'competition' }
    const style = pick(styleLeft, viewer)
    if (style) return { row: style, step: 'style' }
  }
  return null
}

/** Empty pages for a visitor without an account. They show what the Passport holds now. */
export function emptyPassportRows(): MultiplayerPassportRow[] {
  return livePassportCompetitions().map((family) => ({
    family,
    best_points: 0,
    second_points: 0,
    third_points: 0,
    contribution_points: 0,
    rooms_played: 0,
    titles: 0,
    normal_completed: false,
    encyclopedia_completed: false,
    stars_completed: false,
    completed: false,
    mastered: false,
    season_key: '',
    season_ends_at: '',
  }))
}

/** The style name. The stamp label uses the short form of Enciclopédia. */
export function passportStyleLabel(style: PassportStyle, short = false): string {
  if (style === 'normal') return L('Normal', 'Normal', 'Normal')
  if (style === 'encyclopedia') {
    return short ? L('Enciclo', 'Encyclopedia', 'Enciclo') : L('Enciclopédia', 'Encyclopedia', 'Enciclopedia')
  }
  return L('Estrelas', 'Stars', 'Estrellas')
}

/** The letter inside a stamp. */
export function passportStyleGlyph(style: PassportStyle): string {
  if (style === 'normal') return 'N'
  if (style === 'encyclopedia') return 'E'
  return '★'
}
