// Cosmetic only: never use these fields in the simulation or replay fingerprint.
export const CLUB_SHAPES = ['shield', 'round', 'diamond', 'pennant'] as const
export const CLUB_PITCHES = ['striped', 'checkered', 'plain', 'circles'] as const
export const CLUB_TITLES = ['coach', 'unbeaten', 'draft_king', 'professor', 'defensive', 'attacking', 'legend', 'founder', 'passport_master'] as const
// Same order as public.club_entrances() (0217), which club_update checks; tests/club-entrance.test.tsx
// compares the two. A new entrance goes at the end of both.
export const CLUB_ENTRANCES = ['none', 'whistle', 'flare', 'banner', 'fireworks', 'confetti', 'tifo', 'drums', 'floodlights'] as const
// Same list as the kit check of club_update (0233). The colors of the kit start as the crest's defaults.
export const CLUB_KITS = ['plain', 'stripes', 'hoops', 'sash', 'halves', 'sleeves'] as const
export interface ClubIdentity {
  clubName: string
  initials: string
  shape: typeof CLUB_SHAPES[number]
  primary: string
  secondary: string
  stadium: string
  pitch: typeof CLUB_PITCHES[number]
  title: typeof CLUB_TITLES[number]
  entrance: typeof CLUB_ENTRANCES[number]
  kit: typeof CLUB_KITS[number]
  kitPrimary: string
  kitSecondary: string
  hideFrame: boolean
  featuredMedalKey: string | null
}
export const DEFAULT_CLUB_IDENTITY: ClubIdentity = {
  clubName: '', initials: '', shape: 'shield', primary: '#245b3d', secondary: '#f4ecd3',
  stadium: '', pitch: 'plain', title: 'coach', entrance: 'none', kit: 'plain', kitPrimary: '#245b3d', kitSecondary: '#f4ecd3',
  hideFrame: false, featuredMedalKey: null,
}
// The kit a Patrono has not picked: club_identity_visible (0233) shows it for everybody else.
export const DEFAULT_CLUB_KIT = { kit: DEFAULT_CLUB_IDENTITY.kit, kitPrimary: DEFAULT_CLUB_IDENTITY.kitPrimary, kitSecondary: DEFAULT_CLUB_IDENTITY.kitSecondary }
// Drops C0 controls and DEL (U+0000-U+001F, U+007F) but keeps the C1 range U+0080-U+009F.
const stripAsciiControls = (v: string) => v.replace(/\p{Cc}/gu, (ch) => ch.charCodeAt(0) < 0x80 ? '' : ch)
const text = (v: unknown, limit: number) => typeof v === 'string' ? stripAsciiControls(v.trim()).slice(0, limit) : ''
const color = (v: unknown, fallback: string) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback
function option<T extends string>(value: unknown, choices: readonly T[], fallback: T): T {
  return typeof value === 'string' && choices.includes(value as T) ? value as T : fallback
}
export function normalizeClubIdentity(value: unknown): ClubIdentity {
  const r = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  return {
    clubName: text(r.clubName, 32), initials: text(r.initials, 4).toUpperCase(),
    shape: option(r.shape, CLUB_SHAPES, 'shield'), primary: color(r.primary, DEFAULT_CLUB_IDENTITY.primary), secondary: color(r.secondary, DEFAULT_CLUB_IDENTITY.secondary),
    stadium: text(r.stadium, 40), pitch: option(r.pitch, CLUB_PITCHES, 'plain'), title: option(r.title, CLUB_TITLES, 'coach'),
    entrance: option(r.entrance, CLUB_ENTRANCES, 'none'),
    kit: option(r.kit, CLUB_KITS, 'plain'), kitPrimary: color(r.kitPrimary, DEFAULT_CLUB_IDENTITY.kitPrimary), kitSecondary: color(r.kitSecondary, DEFAULT_CLUB_IDENTITY.kitSecondary),
    hideFrame: r.hideFrame === true,
    featuredMedalKey: text(r.featuredMedalKey, 100) || null,
  }
}
export function effectiveClubIdentity(value: unknown, member: boolean, patron: boolean): ClubIdentity {
  const c = normalizeClubIdentity(value)
  if (!member && !patron) {
    return { ...DEFAULT_CLUB_IDENTITY, clubName: c.clubName, hideFrame: c.hideFrame, featuredMedalKey: c.featuredMedalKey, title: c.title === 'passport_master' ? c.title : 'coach' }
  }
  if (!patron) return { ...c, initials: '', shape: 'shield', primary: DEFAULT_CLUB_IDENTITY.primary, secondary: DEFAULT_CLUB_IDENTITY.secondary, stadium: '', pitch: 'plain', entrance: 'none', ...DEFAULT_CLUB_KIT, title: c.title === 'legend' || c.title === 'founder' ? 'coach' : c.title }
  return c
}
