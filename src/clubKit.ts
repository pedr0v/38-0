import { DEFAULT_CLUB_KIT, normalizeClubIdentity, type ClubIdentity } from './clubIdentity'
import { L } from './i18n'

// The club kit: names of the shirt patterns and where the shirt shows. A plain module, like
// clubEntrance.ts, so the customizer, the profile header and the room sheet share one rule.
// Cosmetic only: a kit never reaches the simulation, the replay fingerprint, points or rankings.

export type ClubKitPattern = ClubIdentity['kit']
export interface ClubKitLook { kit: ClubKitPattern; kitPrimary: string; kitSecondary: string }

const SLEEVES = 'M12 8 L2 20 L10 29 L15 25 L16 12 Z M52 8 L62 20 L54 29 L49 25 L48 12 Z'
export const CLUB_KIT_PATTERNS: Record<ClubKitPattern, string> = {
  plain: '',
  stripes: 'M5 0 H11 V64 H5 Z M17 0 H23 V64 H17 Z M29 0 H35 V64 H29 Z M41 0 H47 V64 H41 Z M53 0 H59 V64 H53 Z',
  hoops: 'M0 16 H64 V22 H0 Z M0 28 H64 V34 H0 Z M0 40 H64 V46 H0 Z M0 52 H64 V58 H0 Z',
  sash: 'M44 4 L56 4 L18 64 L6 64 Z',
  halves: 'M32 0 H64 V64 H32 Z',
  sleeves: SLEEVES,
}

function names(): Record<ClubKitPattern, { button: string; shirt: string }> {
  // Written in the order of CLUB_KITS; tests/club-kit.test.tsx keeps the two in step. The shirt
  // name says the pattern only: no colour names.
  return {
    plain: { button: L('Lisa', 'Plain', 'Lisa'), shirt: L('Camisa lisa', 'Plain shirt', 'Camiseta lisa') },
    stripes: { button: L('Listrada', 'Stripes', 'Rayas'), shirt: L('Camisa listrada', 'Striped shirt', 'Camiseta a rayas') },
    hoops: { button: L('Faixas horizontais', 'Hoops', 'Franjas horizontales'), shirt: L('Camisa com faixas horizontais', 'Hooped shirt', 'Camiseta con franjas horizontales') },
    sash: { button: L('Faixa diagonal', 'Sash', 'Banda diagonal'), shirt: L('Camisa com faixa diagonal', 'Shirt with a sash', 'Camiseta con banda diagonal') },
    halves: { button: L('Meio a meio', 'Halves', 'Mitad y mitad'), shirt: L('Camisa meio a meio', 'Halved shirt', 'Camiseta mitad y mitad') },
    sleeves: { button: L('Mangas', 'Sleeves', 'Mangas'), shirt: L('Camisa com mangas de outra cor', 'Shirt with contrast sleeves', 'Camiseta con mangas de otro color') },
  }
}

/** The short name of a pattern, for its button in the customizer. */
export function clubKitLabel(kit: ClubKitPattern): string {
  return names()[kit].button
}

/** What a screen reader says for the shirt drawing. */
export function clubKitShirtLabel(kit: ClubKitPattern): string {
  return names()[kit].shirt
}

/** The name of the kit section of the customizer. */
export function clubKitSectionLabel(): string {
  return L('Uniforme', 'Kit', 'Uniforme')
}

/** The kit fields of an identity, normalized. */
export function clubKitOf(identity: unknown): ClubKitLook {
  const { kit, kitPrimary, kitSecondary } = normalizeClubIdentity(identity)
  return { kit, kitPrimary, kitSecondary }
}

/**
 * The kit to draw next to a player's crest (public profile, room sheet, the customizer's preview of
 * them), or null. Only an active Patrono's kit shows, and only once it differs from the default one:
 * a Patrono who never opened the kit section shows no green-and-cream shirt beside a crest of other
 * colors. The server already hides the kit of everybody else (club_identity_visible,
 * effectiveClubIdentity); the tier check here keeps a stale snapshot from showing it.
 */
export function visibleClubKit(identity: unknown, isPatron: boolean): ClubKitLook | null {
  if (!isPatron || !identity) return null
  const look = clubKitOf(identity)
  const isDefault = look.kit === DEFAULT_CLUB_KIT.kit && look.kitPrimary === DEFAULT_CLUB_KIT.kitPrimary
    && look.kitSecondary === DEFAULT_CLUB_KIT.kitSecondary
  return isDefault ? null : look
}

/**
 * The kit fields the customizer sends to club_update. Anybody but a Patrono sends the stored kit back
 * unchanged (the server accepts only that or the default), read again at save time.
 */
export function clubKitToSave(draft: ClubIdentity, stored: ClubIdentity, isPatron: boolean): ClubKitLook {
  return clubKitOf(isPatron ? draft : stored)
}
