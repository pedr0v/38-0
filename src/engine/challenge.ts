// "Challenge a friend" — every completed campaign can be shared as a link that drops a friend on a
// landing screen showing your result, then lets them replay the SAME draft deal and the SAME draw
// (field of opponents / World Cup groups) and try to beat your points. The whole challenge lives in
// the URL — a compact base64url-encoded payload — so there's no backend and a link works on any
// device. The match RESULTS are never fixed: the replay re-seeds live (see App.buildSeason), so the
// same draw plays out differently every attempt.
import { ENGINE_VERSION } from './engineVersion'
import { starsAllowedFor } from './leagues'
import { MODE_CONFIG, maxGamesFor, modesForLeague, teamsFor, type League, type Mode } from './sim'

export const CHALLENGE_VERSION = 1
const MAX_CHALLENGE_ENGINE_VERSION = 10_000

export interface ChallengePayload {
  v: number // schema version
  engineV?: number // match-engine version of the original run; links minted before this field = 1
  id: string // short stable id (hash of the result) — cosmetic; derived, the URL is self-contained
  league: League
  mode: Mode
  seed: number // seeds the draft deal + (via dailyDrawSeed) the draw, so conditions are reproducible
  daily?: number // the daily challenge #N, when the shared run was a Daily Challenge
  stars?: boolean // Stars mode changes the opponent field — carried so the draw matches
  team: string // display team name of the original run
  pts: number // points; always derivable as w*3+d, so it isn't stored in the URL
  w: number
  d: number
  l: number
  gd: number // goal difference
  pos: number // final league position (0 = none: cups / World Cup)
  star?: string // best player name, if any
}

// League/mode as small integers, so the URL carries a digit instead of "wc2026"/"worldcup". The
// codes are part of every link already shared: never renumber one, only append. Both records are
// keyed by the union types, so a new League or Mode without a wire code is a compile error instead
// of a link that encodes as -1 and opens as "broken" (Copa America and the Club World Cup did).
const LEAGUE_CODES: Record<League, number> = {
  brasileirao: 0, brasileirao2026: 1, english: 2, selecoes: 3, wc2026: 4,
  libertadores: 5, champions: 6, euro: 7, copaamerica: 8, clubworldcup: 9,
  bundesliga: 10, seriea: 11, ligue1: 12, mls: 13, ligamx: 14, argentina: 15, sudamericana: 16,
}
const MODE_CODES: Record<Mode, number> = {
  knockout2002: 0, roundRobin: 1, copadobrasil: 2, facup: 3, worldcup: 4,
  season: 5, libertadores: 6, champions: 7, euro: 8, copaamerica: 9, clubworldcup: 10, sudamericana: 11,
}
// Inverts a code record into a code -> key lookup. Two keys sharing a code would make one of them
// silently decode as the other (a link opening the wrong league or mode), so a duplicate, negative
// or non-integer code throws while the module loads: every test importing it fails at once.
export function byCode<T extends string>(codes: Record<T, number>): readonly T[] {
  const out: T[] = []
  for (const [key, code] of Object.entries(codes) as [T, number][]) {
    if (!Number.isInteger(code) || code < 0) throw new Error(`challenge wire code for "${key}" must be a non-negative integer, got ${code}`)
    if (out[code] !== undefined) throw new Error(`challenge wire code ${code} is used by both "${out[code]}" and "${key}"`)
    out[code] = key
  }
  return out
}
const LEAGUES = byCode(LEAGUE_CODES)
const MODES = byCode(MODE_CODES)
const MAX_CHALLENGE_TOKEN_LENGTH = 2_048
const MAX_CHALLENGE_TEXT_LENGTH = 80
const MAX_DAILY_NUMBER = 10_000_000
const MAX_GOAL_DIFFERENCE = 999

function validDisplayText(value: string, required: boolean): boolean {
  const characters = Array.from(value)
  const hasControlCharacter = characters.some((character) => {
    const code = character.codePointAt(0)!
    return code <= 0x1f || code === 0x7f
  })
  if (characters.length > MAX_CHALLENGE_TEXT_LENGTH || hasControlCharacter) return false
  return !required || value.trim().length > 0
}

// A stable short id derived from the result — handy for keys/analytics. Deterministic (vs random) so
// encode/decode round-trips cleanly. Independent of the dropped timestamp.
function shortId(seed: number, mode: string, team: string, pts: number): string {
  const s = `${seed}|${mode}|${team}|${pts}`
  let h = 2166136261 >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return (h >>> 0).toString(36)
}

export function makeChallenge(d: Omit<ChallengePayload, 'v' | 'id'>): ChallengePayload {
  return { v: CHALLENGE_VERSION, id: shortId(d.seed, d.mode, d.team, d.pts), ...d, engineV: d.engineV ?? ENGINE_VERSION }
}

// Unicode-safe base64url (team names carry accents). btoa/atob exist in browsers, jsdom and Node 18+.
function b64urlEncode(str: string): string {
  const bytes = new TextEncoder().encode(str)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function b64urlDecode(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b64)
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
}

// Compact positional encoding (no JSON keys): a pipe-joined record, then base64url. Derivable fields
// (id, pts) and the timestamp are dropped, league/mode become integers — the link is ~80% shorter
// than encoding the JSON. Order: v|league|mode|seed|daily|stars|w|d|l|gd|pos|team|star|engineV. The
// two free-text fields squash any literal '|' to a space, so the split stays clean. `engineV` was
// appended later: 13-field links (minted before engine v2) stay valid and decode as engine 1.
export function encodeChallenge(p: ChallengePayload): string {
  const safe = (s: string) => s.replace(/\|/g, ' ')
  const fields = [
    p.v, LEAGUE_CODES[p.league], MODE_CODES[p.mode], p.seed >>> 0,
    p.daily ?? 0, p.stars ? 1 : 0, p.w, p.d, p.l, p.gd, p.pos,
    safe(p.team), safe(p.star ?? ''), p.engineV ?? 1,
  ]
  return b64urlEncode(fields.join('|'))
}

// Decode + validate. Returns null for anything malformed/unknown so callers can show a friendly
// fallback instead of crashing. pts/id are reconstructed (derived), not read from the wire.
export function decodeChallenge(s: string | null | undefined): ChallengePayload | null {
  if (!s || s.length > MAX_CHALLENGE_TOKEN_LENGTH || !/^[A-Za-z0-9_-]+$/.test(s)) return null
  try {
    const parts = b64urlDecode(s).split('|')
    if (parts.length !== 13 && parts.length !== 14) return null
    const num = (i: number) => /^-?\d+$/.test(parts[i]) ? Number(parts[i]) : NaN
    const v = num(0)
    const leagueIndex = num(1)
    const modeIndex = num(2)
    const league = LEAGUES[leagueIndex]
    const mode = MODES[modeIndex]
    const seed = num(3), daily = num(4), w = num(6), d = num(7), l = num(8), gd = num(9), pos = num(10)
    const stars = num(5)
    const team = parts[11]
    const star = parts[12]
    // Links minted before the engine stamp carry 13 fields and replay under engine 1.
    const engineV = parts.length === 14 ? num(13) : 1
    const nums = [v, leagueIndex, modeIndex, seed, daily, stars, w, d, l, gd, pos, engineV]
    if (v !== CHALLENGE_VERSION || !league || !mode || nums.some((n) => !Number.isFinite(n) || !Number.isInteger(n))) return null
    if (!modesForLeague(league).includes(mode)) return null
    if (engineV < 1 || engineV > MAX_CHALLENGE_ENGINE_VERSION) return null
    if (seed < 0 || seed > 0xffff_ffff || (daily < 0 || daily > MAX_DAILY_NUMBER)) return null
    if ((stars !== 0 && stars !== 1) || w < 0 || d < 0 || l < 0) return null
    // Stars in a pool without a Stars draft is a pair the game never offers (the Home and the Daily
    // read the same rule): with the Brasileirão 2026 the season cannot even be built, its field
    // comes out 9 clubs short.
    if (stars === 1 && !starsAllowedFor(league)) return null
    // A round-robin league and a regular phase + knockout are sized by the row of the league in
    // the league table; MODE_CONFIG carries the widest legitimate calendar of every other mode.
    // Keeping Season at the English maximum of 69 also preserves previously issued Brazilian tokens
    // up to that bound.
    const maximumGames = maxGamesFor(league, mode)
    const fieldSize = mode === 'roundRobin' || mode === 'knockout2002' ? teamsFor(league, mode) : MODE_CONFIG[mode].teams
    if (w + d + l > maximumGames) return null
    if (Math.abs(gd) > MAX_GOAL_DIFFERENCE || pos < 0 || pos > fieldSize) return null
    if (!validDisplayText(team, true) || !validDisplayText(star, false)) return null
    const pts = w * 3 + d
    return {
      v, engineV, id: shortId(seed, mode, team, pts), league, mode, seed,
      daily: daily || undefined, stars: stars === 1,
      team, pts, w, d, l, gd, pos, star: star || undefined,
    }
  } catch {
    return null
  }
}

// The query-string key, by language: PT links read nicer as ?desafio=, everyone else ?challenge=.
// The parser accepts BOTH regardless of language, so a link shared across domains still opens.
export function challengeParamKey(lang: string): 'desafio' | 'challenge' {
  return lang === 'pt' ? 'desafio' : 'challenge'
}
export function challengeFromSearch(search: string): ChallengePayload | null {
  const q = new URLSearchParams(search)
  return decodeChallenge(q.get('challenge') ?? q.get('desafio'))
}
export function hasChallengeParam(search: string): boolean {
  const q = new URLSearchParams(search)
  return q.has('challenge') || q.has('desafio')
}
