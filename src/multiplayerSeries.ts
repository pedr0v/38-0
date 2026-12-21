import { isValidUserKey } from './friends'
import { fmtNum, L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { finiteNumber } from './overallRanking'
import { displayNameSnapshot } from './profileName'
import { englishOrdinal, isOneOf, isRecord } from './shareMeta'

// Divisões: every season puts each multiplayer player in one divisão, from A to D.
// The server owns the draw, the zones and the movements. This module only parses what
// multiplayer_series_table() returns and writes the labels.
// The divisões replace the old point divisions (Bronze to Diamante) on every screen.

export const MULTIPLAYER_SERIES = ['A', 'B', 'C', 'D'] as const
/** Divisão D can hold hundreds of players, so the board asks for its top rows only. */
export const MULTIPLAYER_SERIES_D_LIMIT = 30

export type MultiplayerSeries = typeof MULTIPLAYER_SERIES[number]
export type MultiplayerSeriesZone = 'promotion' | 'relegation'
export type MultiplayerSeriesMovement = 'seeded' | 'stayed' | 'promoted' | 'relegated'

const MULTIPLAYER_SERIES_ZONES: readonly MultiplayerSeriesZone[] = ['promotion', 'relegation']

/**
 * The promotion and relegation spots of each divisão. Keep these numbers identical to
 * multiplayer_series_rules() (migration 0156). The server owns the zones. The labels read these.
 */
export const MULTIPLAYER_SERIES_SPOTS: Readonly<Record<MultiplayerSeries, Readonly<Record<MultiplayerSeriesZone, number>>>> = {
  A: { promotion: 0, relegation: 4 },
  B: { promotion: 4, relegation: 6 },
  C: { promotion: 6, relegation: 8 },
  D: { promotion: 8, relegation: 0 },
}
const MULTIPLAYER_SERIES_MOVEMENTS: readonly MultiplayerSeriesMovement[] = ['seeded', 'stayed', 'promoted', 'relegated']

export interface MultiplayerSeriesRow {
  position: number
  userId: string
  userKey: string | null
  displayName: string
  isMember: boolean
  /** The Patrono flag and the loadout come from migration 0130. An older server omits them. */
  isPatron: boolean
  equippedFrameKey: string | null
  equippedMedalKey: string | null
  totalPoints: number
  roomsPlayed: number
  titles: number
  zone: MultiplayerSeriesZone | null
  movement: MultiplayerSeriesMovement | null
  isCaller: boolean
}

export interface MultiplayerSeriesCaller {
  series: MultiplayerSeries
  /** Null while the caller has no points in Divisão D. */
  position: number | null
  totalPoints: number
  zone: MultiplayerSeriesZone | null
  movement: MultiplayerSeriesMovement | null
  previousSeries: MultiplayerSeries | null
}

export interface MultiplayerSeriesTable {
  /** False from the season start until the draw. A table that is not ready has no rows and no caller. */
  ready: boolean
  seasonKey: string | null
  seasonNumber: number | null
  seasonEndsAt: string | null
  series: MultiplayerSeries
  size: number
  promotionSpots: number
  relegationSpots: number
  /** The promotion spots that players without points free in the divisão above. Migration 0156. */
  extraPromotionSpots: number
  caller: MultiplayerSeriesCaller | null
  rows: MultiplayerSeriesRow[]
}

export type MultiplayerSeriesTableResult =
  | { ok: true; table: MultiplayerSeriesTable }
  | { ok: false; error: string }

/** The caller's place in their own divisão, ready for the status card. */
export interface MultiplayerSeriesStanding {
  series: MultiplayerSeries
  position: number | null
  /** The size of the caller's divisão. Null when the table shows another divisão. */
  size: number | null
  zone: MultiplayerSeriesZone | null
  movement: MultiplayerSeriesMovement | null
  previousSeries: MultiplayerSeries | null
  seasonNumber: number | null
  /** The season points of the caller. */
  totalPoints: number
  /** The points that put the caller above the last promotion row. Null when the table has no such row. */
  pointsToPromotion: number | null
}

const SERIES_NUMBERS: Record<MultiplayerSeries, number> = { A: 1, B: 2, C: 3, D: 4 }

export function isMultiplayerSeries(value: unknown): value is MultiplayerSeries {
  return isOneOf(MULTIPLAYER_SERIES, value)
}

/** The divisão one step up, or null for Divisão A. */
export function multiplayerSeriesAbove(series: MultiplayerSeries): MultiplayerSeries | null {
  return MULTIPLAYER_SERIES[MULTIPLAYER_SERIES.indexOf(series) - 1] ?? null
}

/** The divisão one step down, or null for Divisão D. */
export function multiplayerSeriesBelow(series: MultiplayerSeries): MultiplayerSeries | null {
  return MULTIPLAYER_SERIES[MULTIPLAYER_SERIES.indexOf(series) + 1] ?? null
}

function seriesOrNull(value: unknown): MultiplayerSeries | null {
  return isMultiplayerSeries(value) ? value : null
}

function movementOrNull(value: unknown): MultiplayerSeriesMovement | null {
  return isOneOf(MULTIPLAYER_SERIES_MOVEMENTS, value) ? value : null
}

/** A zone that the divisão has. Divisão A has no promotion and Divisão D has no relegation. */
function zoneOrNull(value: unknown, series: MultiplayerSeries): MultiplayerSeriesZone | null {
  if (!isOneOf(MULTIPLAYER_SERIES_ZONES, value)) return null
  const target = value === 'promotion' ? multiplayerSeriesAbove(series) : multiplayerSeriesBelow(series)
  return target ? value : null
}

/** A whole number from 0 up, or null. */
function wholeNumber(value: unknown): number | null {
  const parsed = finiteNumber(value)
  return parsed !== null && Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}

/** A position starts at 1. */
function positionOrNull(value: unknown): number | null {
  const parsed = wholeNumber(value)
  return parsed !== null && parsed > 0 ? parsed : null
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function dateOrNull(value: unknown): string | null {
  const text = textOrNull(value)
  return text && Number.isFinite(Date.parse(text)) ? text : null
}

/** One row of the table. The parser drops a row without a position or a user id. */
export function parseMultiplayerSeriesRow(value: unknown, series: MultiplayerSeries): MultiplayerSeriesRow | null {
  if (!isRecord(value)) return null
  const position = positionOrNull(value.position)
  const userId = textOrNull(value.user_id)
  if (position === null || userId === null) return null
  const userKey = isValidUserKey(value.user_key) ? value.user_key : null
  return {
    position,
    userId,
    userKey,
    displayName: displayNameSnapshot(textOrNull(value.display_name), null, userKey?.slice(0, 8) ?? '38-0'),
    isMember: value.is_member === true,
    isPatron: value.is_patron === true,
    equippedFrameKey: textOrNull(value.equipped_frame_key),
    equippedMedalKey: textOrNull(value.equipped_medal_key),
    totalPoints: finiteNumber(value.total_points) ?? 0,
    roomsPlayed: finiteNumber(value.rooms_played) ?? 0,
    titles: finiteNumber(value.titles) ?? 0,
    zone: zoneOrNull(value.zone, series),
    movement: movementOrNull(value.movement),
    isCaller: value.is_caller === true,
  }
}

function parseMultiplayerSeriesCaller(value: unknown): MultiplayerSeriesCaller | null {
  if (!isRecord(value)) return null
  const series = seriesOrNull(value.series)
  if (!series) return null
  const position = positionOrNull(value.position)
  return {
    series,
    position,
    totalPoints: finiteNumber(value.total_points) ?? 0,
    // A caller outside the table cannot be in a zone.
    zone: position === null ? null : zoneOrNull(value.zone, series),
    movement: movementOrNull(value.movement),
    previousSeries: seriesOrNull(value.previous_series),
  }
}

/**
 * Reads the multiplayer_series_table() object. Returns null when the object has no valid divisão.
 * Before the draw (ready false), the table keeps no rows and no caller, whatever the server sent.
 */
export function parseMultiplayerSeriesTable(value: unknown): MultiplayerSeriesTable | null {
  if (!isRecord(value)) return null
  const series = seriesOrNull(value.series)
  if (!series) return null
  const ready = value.ready === true
  const rows = ready && Array.isArray(value.rows)
    ? value.rows
      .flatMap((row) => {
        const parsed = parseMultiplayerSeriesRow(row, series)
        return parsed ? [parsed] : []
      })
      .sort((first, second) => first.position - second.position)
    : []
  return {
    ready,
    seasonKey: textOrNull(value.season_key),
    seasonNumber: positionOrNull(value.season_number),
    seasonEndsAt: dateOrNull(value.season_ends_at),
    series,
    // A position is never larger than the divisão, so "12º de 30" stays true for bad data too.
    size: Math.max(wholeNumber(value.size) ?? 0, ...rows.map((row) => row.position)),
    promotionSpots: wholeNumber(value.promotion_spots) ?? 0,
    relegationSpots: wholeNumber(value.relegation_spots) ?? 0,
    extraPromotionSpots: wholeNumber(value.extra_promotion_spots) ?? 0,
    caller: ready ? parseMultiplayerSeriesCaller(value.caller) : null,
    rows,
  }
}

/**
 * One divisão of the current season. A null divisão asks for the caller's divisão, or Divisão A without a
 * caller. The limit applies to Divisão D only.
 */
export async function fetchMultiplayerSeriesTable(
  series: MultiplayerSeries | null,
  userId: string | null,
  limit = MULTIPLAYER_SERIES_D_LIMIT,
): Promise<MultiplayerSeriesTableResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const reply: RpcAnswer = await supabase.rpc('multiplayer_series_table', {
    p_series: series,
    p_limit: limit,
    caller: userId,
  })
  const { data, error } = reply
  if (error) return { ok: false, error: error.message || 'multiplayer-series-error' }
  // The function returns one object. The parser also accepts a one-row array.
  const table = parseMultiplayerSeriesTable(Array.isArray(data) ? data[0] : data)
  return table ? { ok: true, table } : { ok: false, error: 'multiplayer-series-invalid-response' }
}

// The lobby and the player page open many times in one visit. They read the caller's table once
// per account and minute. A failed read does not stay in the cache.
const OWN_TABLE_TTL_MS = 60_000
const ownTables = new Map<string, { readAt: number; result: Promise<MultiplayerSeriesTableResult> }>()

/** The caller's own divisão table, shared by the lobby and the player page. */
export function loadOwnMultiplayerSeriesTable(userId: string): Promise<MultiplayerSeriesTableResult> {
  const cached = ownTables.get(userId)
  if (cached && Date.now() - cached.readAt < OWN_TABLE_TTL_MS) return cached.result
  const result = fetchMultiplayerSeriesTable(null, userId, MULTIPLAYER_SERIES_D_LIMIT)
  ownTables.set(userId, { readAt: Date.now(), result })
  const drop = () => { if (ownTables.get(userId)?.result === result) ownTables.delete(userId) }
  void result.then((value) => { if (!value.ok) drop() }, drop)
  return result
}

/** Drops the cached own tables. Tests call it between cases. */
export function forgetOwnMultiplayerSeriesTables(): void {
  ownTables.clear()
}

/**
 * Divisão D lists its top rows plus the caller. The caller row outside the top rows goes to a
 * separate block, like the own row of the other boards.
 */
export function splitMultiplayerSeriesRows(
  table: MultiplayerSeriesTable,
  limit = MULTIPLAYER_SERIES_D_LIMIT,
): { rows: MultiplayerSeriesRow[]; callerRow: MultiplayerSeriesRow | null } {
  if (table.series !== 'D') return { rows: table.rows, callerRow: null }
  const callerRow = table.rows.find((row) => row.isCaller && row.position > limit) ?? null
  return { rows: callerRow ? table.rows.filter((row) => row !== callerRow) : table.rows, callerRow }
}

/**
 * The points that put the caller above the last promotion row, if nobody else scores. Equal points are
 * not enough: the tiebreak already keeps that row above the caller.
 */
function pointsToPromotion(rows: MultiplayerSeriesRow[], caller: MultiplayerSeriesCaller): number | null {
  if (caller.zone !== null || caller.position === null) return null
  const lastSpot = rows
    .filter((row) => row.zone === 'promotion')
    .reduce<MultiplayerSeriesRow | null>((last, row) => (!last || row.position > last.position ? row : last), null)
  if (!lastSpot) return null
  const points = lastSpot.totalPoints - caller.totalPoints + 1
  return points > 0 ? points : null
}

/** The caller's place. Only a table of the caller's own divisão gives the size and the promotion gap. */
export function multiplayerSeriesStanding(table: MultiplayerSeriesTable): MultiplayerSeriesStanding | null {
  const caller = table.caller
  if (!table.ready || !caller) return null
  const ownSeries = table.series === caller.series
  return {
    series: caller.series,
    position: caller.position,
    size: ownSeries ? table.size : null,
    zone: caller.zone,
    movement: caller.movement,
    previousSeries: caller.previousSeries,
    seasonNumber: table.seasonNumber,
    totalPoints: caller.totalPoints,
    pointsToPromotion: ownSeries ? pointsToPromotion(table.rows, caller) : null,
  }
}

/** The board chip: "Divisões". */
export function multiplayerSeriesBoardLabel(): string {
  return L('Divisões', 'Divisions', 'Divisiones')
}

/** The word before the divisão mark: "Série", "Division", "División". */
export function multiplayerSeriesWord(): string {
  return L('Série', 'Division', 'División')
}

/** The letter in Portuguese, the number in English and Spanish. */
export function multiplayerSeriesMark(series: MultiplayerSeries): string {
  const number = String(SERIES_NUMBERS[series])
  return L(series, number, number)
}

/**
 * "Série B", "Division 2", "División 2". The Arena ladder is the game's own, so Portuguese says
 * "Série B" on the website and in the store apps. The label is built from two L() calls, and the
 * native competition names never see it whole. Do not pass it to L(), tr() or displayText(): put
 * it in a sentence with multiplayerSeriesText().
 */
export function multiplayerSeriesLabel(series: MultiplayerSeries): string {
  return `${multiplayerSeriesWord()} ${multiplayerSeriesMark(series)}`
}

/**
 * L() for a sentence that names a divisão of the Arena. The sentence holds a marker ("{serie}") in
 * the place of each label, and the labels go in after L(). In the store apps, L() renames the
 * official competitions (src/competitionBranding.ts), and "Série B" is also the Brazilian second
 * division: a label inside L() turned "sobe pra Série B" into "sobe pra 2ª Divisão".
 */
export function multiplayerSeriesText(pt: string, en: string, es: string, labels: Record<string, string>): string {
  return L(pt, en, es).replace(/\{(\w+)\}/g, (marker, key: string) => labels[key] ?? marker)
}

/** "G6" and "Z8" in Portuguese, with the spots of the divisão. English and Spanish name the zone. */
export function multiplayerSeriesZoneLabel(zone: MultiplayerSeriesZone, series: MultiplayerSeries): string {
  const spots = MULTIPLAYER_SERIES_SPOTS[series][zone]
  return zone === 'promotion'
    ? L(`G${spots}`, 'promotion zone', 'zona de ascenso')
    : L(`Z${spots}`, 'relegation zone', 'zona de descenso')
}

/**
 * The legend line of one zone, for example "G6: sobe pra Série B". The promotion line adds the
 * extra spots of the players without points above. Null when the divisão has no such zone.
 */
export function multiplayerSeriesZoneRule(
  zone: MultiplayerSeriesZone,
  series: MultiplayerSeries,
  extraPromotionSpots = 0,
): string | null {
  const target = zone === 'promotion' ? multiplayerSeriesAbove(series) : multiplayerSeriesBelow(series)
  if (!target) return null
  const labels = { serie: multiplayerSeriesLabel(target) }
  const name = multiplayerSeriesZoneLabel(zone, series)
  if (zone === 'relegation') {
    return multiplayerSeriesText(`${name}: cai pra {serie}`, 'Relegation zone: down to {serie}', 'Zona de descenso: baja a la {serie}', labels)
  }
  const rule = multiplayerSeriesText(`${name}: sobe pra {serie}`, 'Promotion zone: up to {serie}', 'Zona de ascenso: sube a la {serie}', labels)
  if (extraPromotionSpots <= 0) return rule
  const extra = fmtNum(extraPromotionSpots)
  // The rule already went through L(): the extra spots are a sentence of their own after it.
  const spots = extraPromotionSpots === 1
    ? multiplayerSeriesText('(+1 vaga de quem zerou na {serie})', '(+1 spot from a player without points in {serie})', '(+1 cupo de quien no sumó en la {serie})', labels)
    : multiplayerSeriesText(`(+${extra} vagas de quem zerou na {serie})`, `(+${extra} spots from players without points in {serie})`, `(+${extra} cupos de quienes no sumaron en la {serie})`, labels)
  return `${rule} ${spots}`
}

/** The zero-points rule of Séries A, B and C: "Sem pontos no fim: cai pra Série C". Null for Série D. */
export function multiplayerSeriesZeroPointsRule(series: MultiplayerSeries): string | null {
  const below = multiplayerSeriesBelow(series)
  if (!below) return null
  return multiplayerSeriesText('Sem pontos no fim: cai pra {serie}', 'No points at the end: down to {serie}', 'Sin puntos al final: baja a la {serie}', {
    serie: multiplayerSeriesLabel(below),
  })
}

/** "12º" in Portuguese and Spanish, "12th" in English. */
export function multiplayerSeriesOrdinal(position: number): string {
  return L(`${fmtNum(position)}º`, englishOrdinal(position), `${fmtNum(position)}º`)
}

/** "Você está na Série B · 12º de 30". Without a position: "Você está na Série D". */
export function multiplayerSeriesPlaceLabel(standing: MultiplayerSeriesStanding): string {
  const here = multiplayerSeriesText('Você está na {serie}', 'You are in {serie}', 'Estás en la {serie}', {
    serie: multiplayerSeriesLabel(standing.series),
  })
  if (standing.position === null) return here
  const ordinal = multiplayerSeriesOrdinal(standing.position)
  const place = standing.size
    ? L(`${ordinal} de ${fmtNum(standing.size)}`, `${ordinal} of ${fmtNum(standing.size)}`, `${ordinal} de ${fmtNum(standing.size)}`)
    : ordinal
  return `${here} · ${place}`
}

/** The movement chip: "subiu da Série C", "caiu da Série A", "série sorteada pela Temporada 3". */
export function multiplayerSeriesMovementLabel(standing: MultiplayerSeriesStanding): string | null {
  const { movement, series } = standing
  if (movement === 'promoted' || movement === 'relegated') {
    // Each draw moves a player one divisão. Without the previous divisão, the rule gives it.
    const from = standing.previousSeries
      ?? (movement === 'promoted' ? multiplayerSeriesBelow(series) : multiplayerSeriesAbove(series))
    if (!from) return null
    const labels = { serie: multiplayerSeriesLabel(from) }
    return movement === 'promoted'
      ? multiplayerSeriesText('subiu da {serie}', 'up from {serie}', 'subió de la {serie}', labels)
      : multiplayerSeriesText('caiu da {serie}', 'down from {serie}', 'bajó de la {serie}', labels)
  }
  if (movement === 'stayed') {
    return multiplayerSeriesText('se manteve na {serie}', 'stayed in {serie}', 'se mantuvo en la {serie}', {
      serie: multiplayerSeriesLabel(series),
    })
  }
  if (movement === 'seeded') {
    // The first draw uses the final ranking of the season before.
    const previousSeason = standing.seasonNumber !== null && standing.seasonNumber > 1 ? standing.seasonNumber - 1 : null
    return previousSeason
      ? L(
        `série sorteada pela Temporada ${previousSeason}`,
        `seeded from Season ${previousSeason}`,
        `división sorteada por la Temporada ${previousSeason}`,
      )
      : L('série sorteada', 'seeded division', 'división sorteada')
  }
  return null
}

/**
 * The zone line of the status card. In a zone, it tells where the caller goes today. Outside the
 * zones, it gives the points to the promotion zone. Divisão A has no promotion zone, so there the
 * caller stays. A caller without points in Divisão A, B or C goes down.
 */
export function multiplayerSeriesZoneLine(standing: MultiplayerSeriesStanding): string | null {
  if (standing.position === null) return null
  if (standing.zone === 'promotion' || standing.zone === 'relegation') {
    const target = standing.zone === 'promotion'
      ? multiplayerSeriesAbove(standing.series)
      : multiplayerSeriesBelow(standing.series)
    if (!target) return null
    const labels = { serie: multiplayerSeriesLabel(target) }
    const name = multiplayerSeriesZoneLabel(standing.zone, standing.series)
    if (standing.zone === 'relegation' && standing.totalPoints <= 0) {
      return multiplayerSeriesText('Sem pontos: hoje você cai pra {serie}', 'No points: today you go down to {serie}', 'Sin puntos: hoy bajas a la {serie}', labels)
    }
    return standing.zone === 'promotion'
      ? multiplayerSeriesText(`${name}: hoje você sobe pra {serie}`, 'Promotion zone: today you go up to {serie}', 'Zona de ascenso: hoy subes a la {serie}', labels)
      : multiplayerSeriesText(`${name}: hoje você cai pra {serie}`, 'Relegation zone: today you go down to {serie}', 'Zona de descenso: hoy bajas a la {serie}', labels)
  }
  if (standing.pointsToPromotion !== null) {
    const points = standing.pointsToPromotion
    const name = multiplayerSeriesZoneLabel('promotion', standing.series)
    return points === 1
      ? L(`Falta 1 pt pro ${name}`, '1 pt to reach the promotion zone', 'Te falta 1 pt para la zona de ascenso')
      : L(
        `Faltam ${fmtNum(points)} pts pro ${name}`,
        `${fmtNum(points)} pts to reach the promotion zone`,
        `Te faltan ${fmtNum(points)} pts para la zona de ascenso`,
      )
  }
  if (!multiplayerSeriesAbove(standing.series)) {
    return multiplayerSeriesText('Hoje você fica na {serie}', 'Today you stay in {serie}', 'Hoy te quedas en la {serie}', {
      serie: multiplayerSeriesLabel(standing.series),
    })
  }
  return null
}

/** The state of the caller in the divisão: the title, the promotion zone, the relegation zone, or mid-table. */
export type MultiplayerSeriesStatusKind = 'title' | 'promotion' | 'relegation' | 'safe'

/** The first place with points. A first place without points is in the relegation zone. */
function isMultiplayerSeriesLeader(standing: MultiplayerSeriesStanding): boolean {
  return standing.position === 1 && standing.zone !== 'relegation'
}

/** The leader has the title. A zone comes next. Null while the caller has no points in Divisão D. */
export function multiplayerSeriesStatusKind(standing: MultiplayerSeriesStanding): MultiplayerSeriesStatusKind | null {
  if (standing.position === null) return null
  if (isMultiplayerSeriesLeader(standing)) return 'title'
  if (standing.zone === 'promotion') return 'promotion'
  if (standing.zone === 'relegation') return 'relegation'
  return 'safe'
}

/** The status chip: "Título", "Acesso", "Descenso", "Meio da tabela". */
export function multiplayerSeriesStatusLabel(kind: MultiplayerSeriesStatusKind): string {
  if (kind === 'title') return L('🏆 Título', '🏆 Title', '🏆 Título')
  if (kind === 'promotion') return L('▲ Acesso', '▲ Promotion', '▲ Ascenso')
  if (kind === 'relegation') return L('▼ Descenso', '▼ Relegation', '▼ Descenso')
  return L('Meio da tabela', 'Mid-table', 'Media tabla')
}

/** "3º de 30". Without a position: "sem pontos ainda". */
export function multiplayerSeriesPositionLabel(standing: MultiplayerSeriesStanding): string {
  if (standing.position === null) return L('sem pontos ainda', 'no points yet', 'sin puntos todavía')
  const ordinal = multiplayerSeriesOrdinal(standing.position)
  if (!standing.size) return ordinal
  return L(`${ordinal} de ${fmtNum(standing.size)}`, `${ordinal} of ${fmtNum(standing.size)}`, `${ordinal} de ${fmtNum(standing.size)}`)
}

/** The main line of the status card. The leader reads the title line; the others read the zone line. */
export function multiplayerSeriesStatusLine(standing: MultiplayerSeriesStanding): string | null {
  if (isMultiplayerSeriesLeader(standing)) {
    const title = multiplayerSeriesText('Hoje o título da {serie} é seu', 'Today the {serie} title is yours', 'Hoy el título de la {serie} es tuyo', {
      serie: multiplayerSeriesLabel(standing.series),
    })
    const zone = multiplayerSeriesZoneLine(standing)
    return standing.zone === 'promotion' && zone ? `${title} · ${zone}` : title
  }
  if (standing.position === null) {
    return L(
      'Termine uma sala válida pra entrar na tabela',
      'Finish an eligible room to enter the table',
      'Termina una sala válida para entrar en la tabla',
    )
  }
  return multiplayerSeriesZoneLine(standing)
}

/** The divisão of a ranking row. Null before the draw or from an older server. */
export function multiplayerSeriesOrNull(value: unknown): MultiplayerSeries | null {
  return isMultiplayerSeries(value) ? value : null
}

const SEASON_TIME_ZONE = 'America/Sao_Paulo'

function seasonDayKey(at: number): string {
  return new Date(at).toLocaleDateString('en-CA', { timeZone: SEASON_TIME_ZONE })
}

function seasonEndInstant(value: string | null | undefined): number | null {
  const end = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(end) ? end : null
}

/**
 * The last day of play of a season in Brasília time, for example "18/10" or "18 de out.". The
 * server sends the end instant, 00:00 of the next day, so the label shows the day before it.
 */
export function multiplayerSeasonLastDay(
  value: string | null | undefined,
  month: '2-digit' | 'short' = '2-digit',
): string | null {
  const end = seasonEndInstant(value)
  if (end === null) return null
  return new Date(end - 1).toLocaleDateString(L('pt-BR', 'en-US', 'es-ES'), {
    timeZone: SEASON_TIME_ZONE,
    day: '2-digit',
    month,
  })
}

/** On the last day of play, the start of the next season. Null on the other days. */
export function multiplayerSeasonTurnoverNote(
  value: string | null | undefined,
  seasonNumber: number | null,
  now = Date.now(),
): string | null {
  const end = seasonEndInstant(value)
  if (end === null || now >= end || seasonDayKey(now) !== seasonDayKey(end - 1)) return null
  if (!seasonNumber) return L('a nova temporada começa amanhã', 'the new season starts tomorrow', 'la nueva temporada empieza mañana')
  const next = seasonNumber + 1
  return L(`a Temporada ${next} começa amanhã`, `Season ${next} starts tomorrow`, `la Temporada ${next} empieza mañana`)
}
