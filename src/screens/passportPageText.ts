import { fmtNum, L } from '../i18n'
import {
  PASSPORT_STYLES_PER_COMPETITION,
  passportCountsRooms,
  passportMissingStyle,
  passportPagePerk,
  passportPageStamps,
  passportStyleLabel,
} from '../multiplayerPassport'
import type { MultiplayerPassportRow } from '../overallRanking'

// The short texts of a Passport page and of the season card. The Passport screen draws a page two
// ways (the page of the site, the card of the app shell) and both read these.

/** The mark of a page for the viewer: the tier the account lacks to create a room of its competition now. */
export type PagePerk = ReturnType<typeof passportPagePerk>

/** The state of a page in a few words: stamped with its points, what is left, or not played yet. */
export function pageStatus(row: MultiplayerPassportRow, signedIn: boolean): string {
  const stamps = signedIn ? passportPageStamps(row) : 0
  const missing = passportMissingStyle(row)
  const roomsLeft = PASSPORT_STYLES_PER_COMPETITION - stamps
  return signedIn && row.mastered
    ? L(`carimbada · ${fmtNum(row.contribution_points)} pts`, `stamped · ${fmtNum(row.contribution_points)} pts`, `sellada · ${fmtNum(row.contribution_points)} pts`)
    : stamps > 0 && passportCountsRooms(row.family)
      ? roomsLeft === 1
        ? L('falta 1 sala', '1 room left', 'falta 1 sala')
        : L(`faltam ${roomsLeft} salas`, `${roomsLeft} rooms left`, `faltan ${roomsLeft} salas`)
      : stamps > 0 && missing
        ? L(`falta ${passportStyleLabel(missing)}`, `${passportStyleLabel(missing)} left`, `falta ${passportStyleLabel(missing)}`)
        : L('ainda não jogada', 'not played yet', 'aún no jugada')
}

/** Who creates a room of a page a free player cannot open alone, and the free way in. */
export function pagePerkNote(perk: NonNullable<PagePerk>): string {
  return perk === 'member'
    ? L(
      'Competição de membro: só membro cria a sala. Pelo convite de um amigo, você entra grátis.',
      'Member competition: only a member creates the room. With a friend’s invite, you join free.',
      'Competición de miembro: solo un miembro crea la sala. Con la invitación de un amigo, entras gratis.',
    )
    : L(
      'Competição de Patrono: só Patrono cria a sala. Pelo convite de um amigo, você entra grátis.',
      'Patron competition: only a Patron creates the room. With a friend’s invite, you join free.',
      'Competición de Patrono: solo un Patrono crea la sala. Con la invitación de un amigo, entras gratis.',
    )
}


const DAY_MS = 24 * 60 * 60 * 1000

/**
 * "fecha em 9 dias": how long until the last day of play, for the kicker of the season card. The
 * server sends the end instant (00:00 of the day after the last day of play) and the days are
 * counted to that last day: it reads "fecha hoje", the day before it "fecha amanhã", the one before
 * "fecha em 2 dias". Null without an end, or after it.
 */
export function passportSeasonClosesLabel(seasonEndsAt: string | null | undefined, now: number): string | null {
  const end = seasonEndsAt ? Date.parse(seasonEndsAt) : Number.NaN
  if (!Number.isFinite(end) || end <= now) return null
  // The days between today and the last day of play.
  const days = Math.ceil((end - now) / DAY_MS) - 1
  if (days <= 0) return L('fecha hoje', 'closes today', 'cierra hoy')
  if (days === 1) return L('fecha amanhã', 'closes tomorrow', 'cierra mañana')
  return L(`fecha em ${fmtNum(days)} dias`, `closes in ${fmtNum(days)} days`, `cierra en ${fmtNum(days)} días`)
}
