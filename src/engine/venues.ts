// Match venues for the World Cup modes. A real World Cup is played at neutral host cities, not
// "home/away", so the broadcast shows the host city above the scoreline instead.
//
//  • World Cup 2026: the REAL 16 host cities, each knockout round mapped to the cities that actually
//    host that round in the official FIFA schedule (final at New York/New Jersey — MetLife).
//  • Classic World Cup: drawn from every city that has hosted a World Cup FINAL or SEMI-FINAL
//    (1930–2022) — a roll call of the stages where history was made.
//
// Sources: Wikipedia "2026 FIFA World Cup knockout stage" + ESPN schedule; Wikipedia
// "List of FIFA World Cup finals" + each tournament's knockout pages.
import type { League } from './sim'

export type VenueBucket = 'group' | 'r32' | 'r16' | 'qf' | 'sf' | 'final'

// 2026 host cities by the round each actually stages. Cities are the common metro labels
// (Inglewood→Los Angeles, Foxborough→Boston, East Rutherford→New York/New Jersey, etc.).
const WC2026: Record<VenueBucket, string[]> = {
  group: [
    'Vancouver', 'Seattle', 'San Francisco', 'Los Angeles', 'Kansas City', 'Dallas', 'Houston',
    'Atlanta', 'Miami', 'Toronto', 'Boston', 'Philadelphia', 'New York/New Jersey', 'Monterrey',
    'Guadalajara', 'Mexico City',
  ],
  r32: [
    'Los Angeles', 'Boston', 'Monterrey', 'Houston', 'New York/New Jersey', 'Dallas', 'Mexico City',
    'Atlanta', 'San Francisco', 'Seattle', 'Toronto', 'Vancouver', 'Miami', 'Kansas City',
  ],
  r16: ['Philadelphia', 'Houston', 'New York/New Jersey', 'Mexico City', 'Dallas', 'Seattle', 'Atlanta', 'Vancouver'],
  qf: ['Boston', 'Los Angeles', 'Miami', 'Kansas City'],
  sf: ['Dallas', 'Atlanta'],
  final: ['New York/New Jersey'],
}

// Every city that hosted a World Cup final OR semi-final, 1930–2022 (de-duplicated).
const CLASSIC_CITIES: string[] = [
  'Al Khor', 'Barcelona', 'Basel', 'Belo Horizonte', 'Berlin', 'Bern', 'Buenos Aires', 'Cape Town',
  'Colombes', 'Durban', 'East Rutherford', 'Gothenburg', 'Guadalajara', 'Johannesburg', 'Lausanne',
  'Liverpool', 'London', 'Lusail', 'Madrid', 'Marseille', 'Mexico City', 'Milan', 'Montevideo',
  'Moscow', 'Munich', 'Naples', 'Paris', 'Pasadena', 'Rio de Janeiro', 'Rome', 'Saint Petersburg',
  'Saint-Denis', 'Saitama', 'Santiago', 'Seoul', 'Seville', 'Solna', 'São Paulo', 'Turin',
  'Viña del Mar', 'Yokohama',
]

// The user's World Cup run is a fixed sequence: 3 group games, then Round of 32 → Round of 16 →
// Quarter-final → Semi-final → Final. Game number (1-based) maps straight to the round.
const BY_GAME: VenueBucket[] = ['group', 'group', 'group', 'r32', 'r16', 'qf', 'sf', 'final']

export function bucketFromGameNumber(n: number): VenueBucket {
  return BY_GAME[Math.min(Math.max(n, 1), BY_GAME.length) - 1]
}

// Derive the round from a match label, in any of the three languages (timing-independent — works
// whether or not the match has been archived to history yet). "semi" must be tested before "final".
export function bucketFromLabel(label: string): VenueBucket {
  const s = label.toLowerCase()
  if (/semi/.test(s)) return 'sf'
  if (/quart|cuartos/.test(s)) return 'qf'
  if (/oitavas|octavos|round of 16/.test(s)) return 'r16'
  if (/16\s?avos|round of 32/.test(s)) return 'r32'
  if (/final/.test(s)) return 'final'
  return 'group'
}

// FNV-1a — a tiny stable hash so a given match always lands on the same city across re-renders.
function hashStr(s: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

// The host city for a World Cup match. Returns undefined for non-World-Cup leagues (where the
// broadcast keeps its home/away label). `key` is any stable per-match string (season id + opponent +
// round) so the draw is consistent for that match but varies across the bracket.
export function venueCity(league: League, bucket: VenueBucket, key: string): string | undefined {
  const list = league === 'wc2026' ? WC2026[bucket] : league === 'selecoes' ? CLASSIC_CITIES : undefined
  if (!list || list.length === 0) return undefined
  return list[hashStr(key) % list.length]
}

// The city of one of the user's matches. The key is built from the round BUCKET, not from the match
// label or the game number, because the "next match" card only knows the game number while the
// broadcast and the result card only know the label: both resolve to the same bucket, so they land
// on the same city (and a language switch, which relabels the history, no longer moves it). Each
// match still gets its own city: group games have different opponents and every knockout round is
// played once.
export function matchVenueCity(league: League, bucket: VenueBucket, seasonId: number, opponent: number): string | undefined {
  return venueCity(league, bucket, `${seasonId}|${opponent}|${bucket}`)
}
