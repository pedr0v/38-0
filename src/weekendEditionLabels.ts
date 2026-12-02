// Copy of the Weekend League edition configuration (weekend_league_events, 0143 and 0180) in
// pt/en/es: the multiplier, the champion's Pix and the FdS edição Black. The notice, the Weekend
// card and the Arena scoring help share it, so every number comes from the server and none is
// written here.
import { getLang, L } from './i18n'
import type { WeekendEvent } from './multiplayerClient'
import { formatWeekendMultiplier, isWeekendOpen, weekendEditionMultiplier, weekendMultiplierWholeEdition } from './weekendLeague'

// "2× PONTOS" in the notice; the card tag shows the same words after its ⚡ label.
export function weekendMultiplierPoints(multiplier: number): string {
  const label = formatWeekendMultiplier(multiplier)
  return L(`${label} PONTOS`, `${label} POINTS`, `${label} PUNTOS`)
}

// When the multiplier counts, for the ⚡ section of the notice. The pilot edition got it in the
// middle of the edition; a regular edition gets it on Saturday; the Black edition from the opening.
export function weekendMultiplierWindow(multiplier: number, { pilot, wholeEdition }: { pilot: boolean; wholeEdition: boolean }): string {
  const label = formatWeekendMultiplier(multiplier)
  if (pilot) return L(
    `Nesta edição, salas que começarem após esta atualização valem ${label} no ranking da Liga e no Passaporte. Salas já iniciadas continuam 1×.`,
    `This edition, rooms starting after this update earn ${label} in the League ranking and Passport. Rooms already in progress stay at 1×.`,
    `En esta edición, las salas que empiecen después de esta actualización valen ${label} en el ranking de la Liga y el Pasaporte. Las salas ya iniciadas siguen en 1×.`,
  )
  if (wholeEdition) return L(
    `Na edição inteira, até domingo, 21h (Brasília), cada sala da Liga vale ${label} no ranking da Liga e no Passaporte.`,
    `For the whole edition, through Sunday 9pm Brasília, every League room earns ${label} in the League ranking and Passport.`,
    `Durante toda la edición, hasta el domingo, 21h de Brasilia, cada sala de la Liga vale ${label} en el ranking de la Liga y el Pasaporte.`,
  )
  return L(
    `De sábado, 00h, até domingo, 21h (Brasília), cada sala da Liga vale ${label} no ranking da Liga e no Passaporte.`,
    `From Saturday midnight through Sunday 9pm Brasília, every League room earns ${label} in the League ranking and Passport.`,
    `Desde el sábado, 00h, hasta el domingo, 21h de Brasilia, cada sala de la Liga vale ${label} en el ranking de la Liga y el Pasaporte.`,
  )
}

// The first sentence of the card rules while the multiplier counts: every room of the FdS edição
// Black; in a regular edition, the rooms that start from multiplier_starts_at ("a partir de sábado,
// 00h (Brasília)", the day the Arena help names). The pilot edition (weekend-001) got it in the middle
// of the edition, with an app update, and keeps saying so, as its notice does.
export function weekendMultiplierRule(multiplier: number, event: WeekendEvent): string {
  const label = formatWeekendMultiplier(multiplier)
  if (weekendMultiplierWholeEdition(event)) return L(`Multiplicador ativo: ${label} no ranking da Liga e no Passaporte em todas as salas da edição, até domingo, 21h.`, `Multiplier active: ${label} in the League ranking and Passport in every room of the edition, through Sunday 9pm.`, `Multiplicador activo: ${label} en el ranking de la Liga y el Pasaporte en todas las salas de la edición, hasta el domingo, 21h.`)
  if (event.id === 'weekend-001') return L(`Multiplicador ativo: ${label} no ranking da Liga e no Passaporte para salas que começarem após a atualização. Salas já iniciadas continuam 1×.`, `Multiplier active: ${label} in the League ranking and Passport for rooms starting after the update. Rooms already in progress stay at 1×.`, `Multiplicador activo: ${label} en el ranking de la Liga y el Pasaporte para salas que empiecen después de la actualización. Las salas ya iniciadas siguen en 1×.`)
  const day = weekendMultiplierDay(event)
  const hour = weekendMultiplierHour(event)
  return L(
    `Multiplicador ativo: ${label} no ranking da Liga e no Passaporte para salas que começarem a partir de ${day}, ${hour} (Brasília). Salas já iniciadas continuam 1×.`,
    `Multiplier active: ${label} in the League ranking and Passport for rooms starting from ${day} ${hour} (Brasília time). Rooms already in progress stay at 1×.`,
    `Multiplicador activo: ${label} en el ranking de la Liga y el Pasaporte para salas que empiecen a partir del ${day}, ${hour} (hora de Brasilia). Las salas ya iniciadas siguen en 1×.`,
  )
}

// When the multiplier starts: multiplier_starts_at, never before the opening.
function weekendMultiplierStart(event: WeekendEvent): Date {
  return new Date(Math.max(Date.parse(event.multiplier_starts_at ?? event.starts_at), Date.parse(event.starts_at)))
}

// The day the multiplier starts, in Brasília and in words: "sexta" in the FdS edição Black (from the
// opening), "sábado" in a regular edition; "Friday", "viernes".
function weekendMultiplierDay(event: WeekendEvent): string {
  const day = new Intl.DateTimeFormat(getLang() === 'pt' ? 'pt-BR' : getLang(), { timeZone: 'America/Sao_Paulo', weekday: 'long' }).format(weekendMultiplierStart(event))
  return day.replace(/-feira$/, '')
}

// The hour the multiplier starts, in Brasília, as the notice writes hours: "00h" and "12h30" in pt
// and es, "midnight", "noon", "9pm" and "12:30pm" in en.
function weekendMultiplierHour(event: WeekendEvent): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hourCycle: 'h23', hour: 'numeric', minute: 'numeric' }).formatToParts(weekendMultiplierStart(event))
  const hour = Number(parts.find(part => part.type === 'hour')?.value) % 24
  const minute = Number(parts.find(part => part.type === 'minute')?.value)
  const minutes = String(minute).padStart(2, '0')
  if (getLang() !== 'en') return `${String(hour).padStart(2, '0')}h${minute ? minutes : ''}`
  if (!minute && hour === 0) return 'midnight'
  if (!minute && hour === 12) return 'noon'
  return `${hour % 12 || 12}${minute ? `:${minutes}` : ''}${hour < 12 ? 'am' : 'pm'}`
}

// The last sentence of the Arena scoring help: the multiplier of the open edition does not count in
// the Arena. "O bônus de 2× da Liga do Fim de Semana (desde sexta)" in the FdS edição Black, "1,5×
// (a partir de sábado)" in a regular edition. Between editions, while weekend_status loads or when
// it fails, the sentence names no number: the last edition may not be the next one.
export function weekendArenaBonusNote(event: WeekendEvent | null): string {
  const multiplier = weekendEditionMultiplier(event)
  if (!event || !isWeekendOpen(event) || multiplier <= 1) return L(
    'O bônus da Liga do Fim de Semana não se aplica à Arena.',
    'The Weekend League bonus does not apply to Arena.',
    'El bono de la Liga del Fin de Semana no se aplica a la Arena.',
  )
  const label = formatWeekendMultiplier(multiplier)
  const day = weekendMultiplierDay(event)
  return weekendMultiplierWholeEdition(event)
    ? L(
      `O bônus de ${label} da Liga do Fim de Semana (desde ${day}) não se aplica à Arena.`,
      `The Weekend League’s ${label} bonus (since ${day}) does not apply to Arena.`,
      `El bono de ${label} de la Liga del Fin de Semana (desde el ${day}) no se aplica a la Arena.`,
    )
    : L(
      `O bônus de ${label} da Liga do Fim de Semana (a partir de ${day}) não se aplica à Arena.`,
      `The Weekend League’s ${label} bonus (from ${day}) does not apply to Arena.`,
      `El bono de ${label} de la Liga del Fin de Semana (a partir del ${day}) no se aplica a la Arena.`,
    )
}

// "R$100 no Pix".
export function weekendPixPrize(pix: number): string {
  return L(`R$${pix} no Pix`, `R$${pix} via Pix`, `R$${pix} por Pix`)
}

// The two Pix of an edition by paid tier (0193), one per tier: "Campeão Patrono: R$50 no Pix" and
// "campeão Membro: R$25".
export function weekendPixPrizeTiers(pix: number, memberPix: number): [patron: string, member: string] {
  return [
    L(`Campeão Patrono: ${weekendPixPrize(pix)}`, `Patron champion: ${weekendPixPrize(pix)}`, `Campeón Patrono: ${weekendPixPrize(pix)}`),
    L(`campeão Membro: R$${memberPix}`, `Member champion: R$${memberPix}`, `campeón Miembro: R$${memberPix}`),
  ]
}

// Both in one line: "Campeão Patrono: R$50 no Pix · campeão Membro: R$25".
export function weekendPixPrizes(pix: number, memberPix: number): string {
  return weekendPixPrizeTiers(pix, memberPix).join(' · ')
}

// What counts for the Pix: the plan the account pays for, never a month won as a League prize
// (weekend_paid_tier, 0193). The notice and the card rules say it with the same words.
export function weekendPaidPlanRule(): string {
  return L(
    'Mês ganho como prêmio da Liga não conta.',
    'A month won as a League prize does not count.',
    'Un mes ganado como premio de la Liga no cuenta.',
  )
}

// The points of the edition in words: "pontos em dobro" for 2×.
function weekendPointsBoost(multiplier: number): string | null {
  if (multiplier <= 1) return null
  if (multiplier === 2) return L('pontos em dobro', 'double points', 'puntos dobles')
  if (multiplier === 3) return L('pontos em triplo', 'triple points', 'puntos triples')
  const label = formatWeekendMultiplier(multiplier)
  return L(`pontos ${label}`, `${label} points`, `puntos ${label}`)
}

// The headline of the FdS edição Black: "FdS edição BLACK: pontos em dobro e R$100 pro campeão".
// In an edition of the Pix by paid tier (0193, `memberPix` set) that amount is the Patron's alone,
// and the headline says so: "... e R$100 pro campeão Patrono". Inside the store apps (no Pix, `pix`
// null, see weekendChampionPix) it keeps only the points, "FdS edição BLACK: pontos em dobro", and
// an edition without a multiplier has no headline there.
export function weekendBlackHeadline(multiplier: number, pix: number | null, memberPix: number | null = null): string | null {
  const boost = weekendPointsBoost(multiplier)
  if (pix == null) return boost ? L(`FdS edição BLACK: ${boost}`, `Weekend League BLACK edition: ${boost}`, `FdS edición BLACK: ${boost}`) : null
  const prize = memberPix == null
    ? L(`R$${pix} pro campeão`, `R$${pix} for the champion`, `R$${pix} para el campeón`)
    : L(`R$${pix} pro campeão Patrono`, `R$${pix} for the Patron champion`, `R$${pix} para el campeón Patrono`)
  return boost
    ? L(`FdS edição BLACK: ${boost} e ${prize}`, `Weekend League BLACK edition: ${boost} and ${prize}`, `FdS edición BLACK: ${boost} y ${prize}`)
    : L(`FdS edição BLACK: ${prize}`, `Weekend League BLACK edition: ${prize}`, `FdS edición BLACK: ${prize}`)
}

// The edition tag of the card and the kicker of the notice.
export function weekendBlackLabel(): string {
  return L('FDS EDIÇÃO BLACK', 'BLACK EDITION', 'FDS EDICIÓN BLACK')
}

// The day and the hour of an instant of the edition in Brasília ("sex., 08:00"): the opening and
// the end in the rules of the Weekend card, and the opening in the card of the desktop lobby.
export function weekendDateLabel(value: string): string {
  return new Intl.DateTimeFormat(getLang() === 'pt' ? 'pt-BR' : getLang(), { timeZone: 'America/Sao_Paulo', weekday: 'short', hour12: false, hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}
