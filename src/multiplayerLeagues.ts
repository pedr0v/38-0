import { getLang, L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { trackPosthogEvent } from './analytics'
import { isProfaneDisplayName } from './profanity'
import { offerPushOptIn } from './pushMoments'
import { siteUrl } from './share'
import { scalarText } from './scalarText'

// Ligas: private leagues, a benefit of the Patrono tier. A Patrono creates one, anyone joins it by
// link for free. A league scores only while its owner is a Patrono; otherwise it is frozen: it stays
// visible with its members and gives no points, and it comes back when the owner becomes a Patrono.
// Until season 7 starts (`MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT`) the server still lets an active
// member create, rename and reopen a league, and every league scores.
// The server owns every gate (migration 0205). These wrappers only parse what the RPCs return, and
// every field 0205 added has a fallback, because a server without it does not send the field.
// The numbers below mirror `public.multiplayer_league_limits()` in migration 0205.
export const MULTIPLAYER_LEAGUE_OPEN_PER_OWNER = 3
export const MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE = 100
export const MULTIPLAYER_LEAGUE_PER_MEMBER = 10
export const MULTIPLAYER_LEAGUE_NAME_MIN = 3
export const MULTIPLAYER_LEAGUE_NAME_MAX = 32

/** The start of season 7. From this instant the Patrono rule holds; migration 0205 has the same literal. */
export const MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT = Date.parse('2026-11-30T03:00:00Z')

/** True once only a Patrono creates, renames or reopens a league, and a league needs a Patrono owner to score. */
export function leaguePatronRuleActive(now: number = Date.now()): boolean {
  return now >= MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT
}

/** A day of the season calendar as the player reads it: day and month in Brasília, like "30/11". */
function leagueRuleDay(at: number): string {
  const locale = getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-ES' : 'en-GB'
  return new Intl.DateTimeFormat(locale, { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(at)
}

/** The first day of the Patrono rule ("30/11"). */
export function leaguePatronRuleFirstDay(): string {
  return leagueRuleDay(MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT)
}

/** The last day of the season before the rule ("29/11"): the day a league of a member closes its season. */
export function leaguePatronRuleLastOpenDay(): string {
  return leagueRuleDay(MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT - 1)
}

/**
 * The CTA surface of the Patrono calls of both league screens. It starts with `patron_`, so the
 * plans page opens on its Patrono section (`isPatronCallSurface` in patronOffer.ts).
 */
export const MULTIPLAYER_LEAGUE_PATRON_SURFACE = 'patron_league'

/** The text of those calls. It names no price: the Patrono card of the plans page does. */
export function leaguePatronCallLabel(): string {
  return L('Ver o Patrono →', 'See Patron →', 'Ver el Patrono →')
}

const LEAGUE_KEY_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/
const USER_KEY_PATTERN = /^[0-9a-f]{64}$/

export type MultiplayerLeagueSeason = 'current' | 'previous'
export type MultiplayerLeagueRole = 'owner' | 'member'

export interface MultiplayerLeagueSummary {
  key: string
  name: string
  role: MultiplayerLeagueRole
  memberCount: number
  ownerDisplayName: string | null
  isOpen: boolean
  createdAt: string | null
  /** Null in a league that has no table this season: a frozen one, or a closed one of such an owner. */
  myRank: number | null
  /** The league is open and gives no points this season, because its owner is not a Patrono. A closed league is listed as closed only. */
  isFrozen: boolean
  memberLimit: number
}

/** The champion of one closed season of a league, as the server stored it at the season close. */
export interface MultiplayerLeagueChampion {
  seasonNumber: number
  seasonKey: string | null
  displayName: string | null
  userKey: string | null
  totalPoints: number
  trophy: boolean
}

export interface MultiplayerLeaguePublic {
  key: string
  name: string
  ownerDisplayName: string | null
  ownerUserKey: string | null
  memberCount: number
  createdAt: string | null
  isOpen: boolean
  viewerRole: MultiplayerLeagueRole | null
  memberLimit: number
  /** Null when the server does not say (before migration 0205). */
  ownerIsPatron: boolean | null
  isFrozen: boolean
  seasonNumber: number | null
  seasonEndsAt: string | null
  /** Newest season first. */
  champions: MultiplayerLeagueChampion[]
}

export interface MultiplayerLeagueStandingRow {
  rank: number
  userKey: string | null
  displayName: string | null
  isMember: boolean
  isPatron: boolean
  equippedFrameKey: string | null
  totalPoints: number
  roomsPlayed: number
  titles: number
  goals: number
  familiesPlayed: number
  isOwner: boolean
  isMe: boolean
  winsInLeague: number
  gamesBetween: number
}

export type MultiplayerLeagueListResult =
  | { ok: true; leagues: MultiplayerLeagueSummary[] }
  | { ok: false; error: string }

export type MultiplayerLeagueResult =
  | { ok: true; league: MultiplayerLeagueSummary }
  | { ok: false; error: string }

export type MultiplayerLeaguePublicResult =
  | { ok: true; league: MultiplayerLeaguePublic | null }
  | { ok: false; error: string }

export type MultiplayerLeagueStandingsResult =
  | { ok: true; rows: MultiplayerLeagueStandingRow[] }
  | { ok: false; error: string }

export type MultiplayerLeagueActionResult =
  | { ok: true }
  | { ok: false; error: string }

type JsonRecord = Record<string, unknown>

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function count(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** A positive whole number, or null. */
function positiveInteger(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function userKeyOrNull(value: unknown): string | null {
  return typeof value === 'string' && USER_KEY_PATTERN.test(value) ? value : null
}

export function isValidLeagueKey(value: unknown): value is string {
  return typeof value === 'string' && LEAGUE_KEY_PATTERN.test(value)
}

export function normalizeLeagueKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toUpperCase()
  return LEAGUE_KEY_PATTERN.test(normalized) ? normalized : null
}

/** Accepts a pasted key or a pasted invite link. */
export function leagueKeyFromInput(value: string): string | null {
  const direct = normalizeLeagueKey(value)
  if (direct) return direct
  const match = value.trim().match(/\/liga\/([^/?#\s]+)/i)
  return match ? normalizeLeagueKey(match[1]) : null
}

/** The invite link. It keeps the domain the owner is on, like the room invite does. */
export function leagueShareUrl(key: string): string {
  const origin = typeof location !== 'undefined' && location.origin && !location.origin.startsWith('file')
    ? location.origin
    : `https://${siteUrl()}`
  return `${origin}/liga/${key}`
}

/** The client blocks an obviously abusive name before the RPC call. SQL keeps the length rule. */
export function leagueNameProblem(name: string): 'length' | 'profanity' | null {
  const clean = name.trim()
  if (clean.length < MULTIPLAYER_LEAGUE_NAME_MIN || clean.length > MULTIPLAYER_LEAGUE_NAME_MAX) return 'length'
  return isProfaneDisplayName(clean) ? 'profanity' : null
}

function leagueRole(value: unknown): MultiplayerLeagueRole {
  return value === 'owner' ? 'owner' : 'member'
}

export function leagueSummaryFromRow(value: unknown): MultiplayerLeagueSummary | null {
  const row = record(value)
  if (!row || !isValidLeagueKey(row.key)) return null
  return {
    key: row.key,
    name: scalarText(row.name) ?? '',
    role: leagueRole(row.role),
    memberCount: count(row.member_count),
    ownerDisplayName: nullableText(row.owner_display_name),
    isOpen: row.is_open !== false,
    createdAt: nullableText(row.created_at),
    myRank: row.my_rank === null || row.my_rank === undefined ? null : count(row.my_rank),
    isFrozen: row.is_frozen === true,
    memberLimit: positiveInteger(row.member_limit) ?? MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE,
  }
}

/** One entry of `champions`. An entry without a season number is dropped. */
export function leagueChampionFromRow(value: unknown): MultiplayerLeagueChampion | null {
  const row = record(value)
  const seasonNumber = row ? positiveInteger(row.season_number) : null
  if (!row || seasonNumber === null) return null
  return {
    seasonNumber,
    seasonKey: nullableText(row.season_key),
    displayName: nullableText(row.display_name),
    userKey: userKeyOrNull(row.user_key),
    totalPoints: count(row.total_points),
    trophy: row.trophy === true,
  }
}

export function leaguePublicFromRow(value: unknown): MultiplayerLeaguePublic | null {
  const row = record(value)
  if (!row || !isValidLeagueKey(row.key)) return null
  return {
    key: row.key,
    name: scalarText(row.name) ?? '',
    ownerDisplayName: nullableText(row.owner_display_name),
    ownerUserKey: userKeyOrNull(row.owner_user_key),
    memberCount: count(row.member_count),
    createdAt: nullableText(row.created_at),
    isOpen: row.is_open !== false,
    viewerRole: row.viewer_role === 'owner' || row.viewer_role === 'member' ? row.viewer_role : null,
    memberLimit: positiveInteger(row.member_limit) ?? MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE,
    ownerIsPatron: typeof row.owner_is_patron === 'boolean' ? row.owner_is_patron : null,
    isFrozen: row.is_frozen === true,
    seasonNumber: positiveInteger(row.season_number),
    seasonEndsAt: nullableText(row.season_ends_at),
    champions: (Array.isArray(row.champions) ? row.champions : [])
      .map(leagueChampionFromRow)
      .filter((champion): champion is MultiplayerLeagueChampion => champion !== null),
  }
}

export function leagueStandingFromRow(value: unknown): MultiplayerLeagueStandingRow | null {
  const row = record(value)
  if (!row) return null
  return {
    rank: count(row.rank),
    userKey: userKeyOrNull(row.user_key),
    displayName: nullableText(row.display_name),
    isMember: row.is_member === true,
    isPatron: row.is_patron === true,
    equippedFrameKey: nullableText(row.equipped_frame_key),
    totalPoints: count(row.total_points),
    roomsPlayed: count(row.rooms_played),
    titles: count(row.titles),
    goals: count(row.goals),
    familiesPlayed: count(row.families_played),
    isOwner: row.is_owner === true,
    isMe: row.is_me === true,
    winsInLeague: count(row.wins_in_league),
    gamesBetween: count(row.games_between),
  }
}

function rpcError(error: { message?: string } | null): string {
  return error?.message || 'multiplayer-league-error'
}

/** Both league screens print the same sentence for the same server error. */
export function leagueErrorMessage(error: string): string {
  // The gate of the Patrono rule (migration 0205, from `MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT`).
  if (error.includes('patron-only')) {
    return L('Só o Patrono cria, renomeia ou reabre uma liga.', 'Only a Patron creates, renames or reopens a league.', 'Solo un Patrono crea, renombra o reabre una liga.')
  }
  // The gate before the rule starts.
  if (error.includes('member-only')) {
    return L('Só um membro cria, renomeia ou reabre uma liga.', 'Only a member creates, renames or reopens a league.', 'Solo un miembro crea, renombra o reabre una liga.')
  }
  if (error.includes('invalid-name:profanity')) {
    return L('Escolha outro nome.', 'Choose another name.', 'Elige otro nombre.')
  }
  if (error.includes('invalid-name')) {
    return L(
      `O nome tem de ter de ${MULTIPLAYER_LEAGUE_NAME_MIN} a ${MULTIPLAYER_LEAGUE_NAME_MAX} letras.`,
      `The name needs ${MULTIPLAYER_LEAGUE_NAME_MIN} to ${MULTIPLAYER_LEAGUE_NAME_MAX} letters.`,
      `El nombre necesita de ${MULTIPLAYER_LEAGUE_NAME_MIN} a ${MULTIPLAYER_LEAGUE_NAME_MAX} letras.`,
    )
  }
  if (error.includes('owner-limit')) {
    return L(
      `Você já tem ${MULTIPLAYER_LEAGUE_OPEN_PER_OWNER} ligas abertas.`,
      `You already have ${MULTIPLAYER_LEAGUE_OPEN_PER_OWNER} open leagues.`,
      `Ya tienes ${MULTIPLAYER_LEAGUE_OPEN_PER_OWNER} ligas abiertas.`,
    )
  }
  if (error.includes('member-limit')) {
    return L(
      `Você já participa de ${MULTIPLAYER_LEAGUE_PER_MEMBER} ligas.`,
      `You already play in ${MULTIPLAYER_LEAGUE_PER_MEMBER} leagues.`,
      `Ya participas en ${MULTIPLAYER_LEAGUE_PER_MEMBER} ligas.`,
    )
  }
  if (error.includes('league-full')) {
    return L(
      `A liga já tem ${MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE} membros.`,
      `The league already has ${MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE} members.`,
      `La liga ya tiene ${MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE} miembros.`,
    )
  }
  if (error.includes('closed')) {
    return L('Esta liga está fechada.', 'This league is closed.', 'Esta liga está cerrada.')
  }
  if (error.includes('owner-stays')) {
    return L('O dono fecha a liga em vez de sair.', 'The owner closes the league instead of leaving.', 'El dueño cierra la liga en vez de salir.')
  }
  if (error.includes('owner-only')) {
    return L('Só o dono faz isso.', 'Only the owner does that.', 'Solo el dueño hace eso.')
  }
  if (error.includes('not-found') || error.includes('invalid-key')) {
    return L('Liga não encontrada.', 'League not found.', 'Liga no encontrada.')
  }
  if (error.includes('auth-required')) {
    return L('Entre para continuar.', 'Sign in to continue.', 'Entra para continuar.')
  }
  return L('Não foi possível concluir agora.', 'Could not complete that right now.', 'No se pudo completar ahora.')
}

export async function fetchMyMultiplayerLeagues(): Promise<MultiplayerLeagueListResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_my_leagues')
  const { data, error } = answer
  if (error) return { ok: false, error: rpcError(error) }
  const leagues = (Array.isArray(data) ? data : [])
    .map(leagueSummaryFromRow)
    .filter((league): league is MultiplayerLeagueSummary => league !== null)
  return { ok: true, leagues }
}

export async function fetchMultiplayerLeaguePublic(key: string): Promise<MultiplayerLeaguePublicResult> {
  const normalized = normalizeLeagueKey(key)
  if (!normalized) return { ok: false, error: 'multiplayer-league-invalid-key' }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_league_public', { p_key: normalized })
  const { data, error } = answer
  if (error) return { ok: false, error: rpcError(error) }
  const first: unknown = Array.isArray(data) && data.length > 0 ? data[0] : null
  return { ok: true, league: first ? leaguePublicFromRow(first) : null }
}

export async function fetchMultiplayerLeagueStandings(
  key: string,
  season: MultiplayerLeagueSeason = 'current',
): Promise<MultiplayerLeagueStandingsResult> {
  const normalized = normalizeLeagueKey(key)
  if (!normalized) return { ok: false, error: 'multiplayer-league-invalid-key' }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_league_standings', {
    p_key: normalized,
    p_season: season,
  })
  const { data, error } = answer
  if (error) return { ok: false, error: rpcError(error) }
  const rows = (Array.isArray(data) ? data : [])
    .map(leagueStandingFromRow)
    .filter((row): row is MultiplayerLeagueStandingRow => row !== null)
  return { ok: true, rows }
}

export async function createMultiplayerLeague(name: string): Promise<MultiplayerLeagueResult> {
  const problem = leagueNameProblem(name)
  if (problem) return { ok: false, error: `multiplayer-league-invalid-name:${problem}` }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_league_create', { p_name: name.trim() })
  const { data, error } = answer
  if (error) return { ok: false, error: rpcError(error) }
  const league = Array.isArray(data) && data.length > 0 ? leagueSummaryFromRow(data[0]) : null
  if (league) trackPosthogEvent('league_created', { role: 'owner' })
  return league ? { ok: true, league } : { ok: false, error: 'multiplayer-league-not-found' }
}

async function leagueAction(
  functionName: string,
  args: Record<string, string>,
): Promise<MultiplayerLeagueActionResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { error } = await supabase.rpc(functionName, args)
  return error ? { ok: false, error: rpcError(error) } : { ok: true }
}

export async function renameMultiplayerLeague(key: string, name: string): Promise<MultiplayerLeagueActionResult> {
  const normalized = normalizeLeagueKey(key)
  if (!normalized) return { ok: false, error: 'multiplayer-league-invalid-key' }
  const problem = leagueNameProblem(name)
  if (problem) return { ok: false, error: `multiplayer-league-invalid-name:${problem}` }
  return leagueAction('multiplayer_league_rename', { p_key: normalized, p_name: name.trim() })
}

export async function closeMultiplayerLeague(key: string): Promise<MultiplayerLeagueActionResult> {
  const normalized = normalizeLeagueKey(key)
  if (!normalized) return { ok: false, error: 'multiplayer-league-invalid-key' }
  return leagueAction('multiplayer_league_close', { p_key: normalized })
}

export async function reopenMultiplayerLeague(key: string): Promise<MultiplayerLeagueActionResult> {
  const normalized = normalizeLeagueKey(key)
  if (!normalized) return { ok: false, error: 'multiplayer-league-invalid-key' }
  return leagueAction('multiplayer_league_reopen', { p_key: normalized })
}

// joinSource is analytics only: 'code' (pasted on the leagues screen) or 'invite_link' (/liga/<key>).
export async function joinMultiplayerLeague(key: string, joinSource?: 'code' | 'invite_link'): Promise<MultiplayerLeagueActionResult> {
  const normalized = normalizeLeagueKey(key)
  if (!normalized) return { ok: false, error: 'multiplayer-league-invalid-key' }
  const result = await leagueAction('multiplayer_league_join', { p_key: normalized })
  if (result.ok) {
    trackPosthogEvent('league_joined', { join_source: joinSource, role: 'member' })
    offerPushOptIn('league_join')
  }
  return result
}

export async function leaveMultiplayerLeague(key: string): Promise<MultiplayerLeagueActionResult> {
  const normalized = normalizeLeagueKey(key)
  if (!normalized) return { ok: false, error: 'multiplayer-league-invalid-key' }
  return leagueAction('multiplayer_league_leave', { p_key: normalized })
}

export async function kickMultiplayerLeagueMember(
  key: string,
  userKey: string,
): Promise<MultiplayerLeagueActionResult> {
  const normalized = normalizeLeagueKey(key)
  if (!normalized) return { ok: false, error: 'multiplayer-league-invalid-key' }
  if (!USER_KEY_PATTERN.test(userKey)) return { ok: false, error: 'multiplayer-league-invalid-user-key' }
  return leagueAction('multiplayer_league_kick', { p_key: normalized, p_user_key: userKey })
}
