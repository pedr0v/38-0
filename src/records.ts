import { scopedStorageKey, type StorageScope } from './storageScope'

export type RecordKind = 'single' | 'multiplayer'

export interface RecordEntry {
  kind?: RecordKind // older entries are single-player
  teamName: string
  mode: string
  league?: string // added later; older entries default to brasileirão
  w: number
  d: number
  l: number
  outcome: string
  date: string
  streak?: number // best run of wins from kickoff this campaign (closest-to-perfect)
  games?: number // total matches played
  competition?: string
  roomCode?: string
  // The user's seat in the room (multiplayer_players.id). join_room gives an account the same seat
  // on every device, so roomCode + roomPlayerId names one campaign. Older entries lack it.
  roomPlayerId?: string
  roomCapacity?: number
  multiplayerPlayers?: number
  multiplayerChampion?: string | null
  multiplayerResult?: string
}

// Lifetime aggregate across every campaign — the numbers behind the Trophy Room.
export interface CareerStats {
  campaigns: number
  games: number
  wins: number
  draws: number
  losses: number
  titles: number // finished as champion (any competition)
  unbeaten: number // finished a campaign without losing
  perfects: number // the holy grail: champion with zero draws and zero losses
  bestStreak: number // longest run of wins from the kickoff, ever
  byComp: Record<string, { played: number; titles: number }> // key: "<kind>|<league>|<mode>" (legacy: "<league>|<mode>")
  // Multiplayer rooms already folded into these totals (multiplayerCampaignKey), newest last. The
  // wall keeps only the top 20, so this is what stops a reopened room from being counted again.
  multiplayerRooms?: string[]
  // The server's recount of the multiplayer counters (trophy_room.career_recount), kept on the
  // device so it works offline. Never folded into the counters above, which stay raw; only
  // effectiveCareer applies it, for display.
  recount?: CareerRecount
}

// ───────────── Server recount of the multiplayer counters ─────────────
// Older clients counted a reopened multiplayer room again. The server recounts the multiplayer keys
// of byComp from multiplayer_results and the wall (supabase migration 0176) and writes a versioned
// record in its own column, which no client writes. Each corrected counter carries `base`, the raw
// value the cloud held at the recount, and `fix`, the right value at that moment (0 <= fix <= base).
export interface CareerFix {
  base: number
  fix: number
}

// Lifetime counters outside byComp that a later recount version may correct. Campaigns and titles
// always follow the byComp keys, and the best streak is never recounted.
const RECOUNT_TOTALS = ['games', 'wins', 'draws', 'losses', 'unbeaten', 'perfects'] as const
type RecountTotal = (typeof RECOUNT_TOTALS)[number]

export interface CareerRecount {
  version: number // issued by the server: 1, 2, …
  at: string
  byComp: Record<string, { played: CareerFix; titles: CareerFix }> // 'multiplayer|…' keys only
  totals?: Partial<Record<RecountTotal, CareerFix>>
}

const KEY = '38-0:campanhas'
const CAREER_KEY = '38-0:carreira'

const EMPTY: CareerStats = {
  campaigns: 0, games: 0, wins: 0, draws: 0, losses: 0,
  titles: 0, unbeaten: 0, perfects: 0, bestStreak: 0, byComp: {},
}

export function emptyCareer(): CareerStats {
  return JSON.parse(JSON.stringify(EMPTY)) as CareerStats
}

const TITLE_OUTCOMES = new Set(['PERFEITO', 'CAMPEÃO INVICTO', 'CAMPEÃO'])
/** True when a campaign outcome is a title: champion, unbeaten champion or perfect. */
export const isTitleOutcome = (outcome: string): boolean => TITLE_OUTCOMES.has(outcome)
export const recordKind = (r: Pick<RecordEntry, 'kind'>): RecordKind =>
  r.kind === 'multiplayer' ? 'multiplayer' : 'single'
/** The career counter (`CareerStats.byComp`) a campaign card counts in: "<kind>|<league>|<mode>". */
export const recordCareerKey = (r: Pick<RecordEntry, 'kind' | 'league' | 'mode'>) => `${recordKind(r)}|${r.league ?? 'brasileirao'}|${r.mode}`
const compKey = recordCareerKey

function isRecordEntry(value: unknown): value is RecordEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Partial<RecordEntry>
  return typeof row.teamName === 'string' && typeof row.mode === 'string' &&
    typeof row.w === 'number' && Number.isFinite(row.w) &&
    typeof row.d === 'number' && Number.isFinite(row.d) &&
    typeof row.l === 'number' && Number.isFinite(row.l) &&
    typeof row.outcome === 'string' && typeof row.date === 'string'
}

// ───────────── Campaign identity ─────────────
// A solo campaign is identified by everything it records, so the same run synced from two devices
// isn't shown twice.
const recordSig = (r: RecordEntry) =>
  `${recordKind(r)}|${r.date}|${r.teamName}|${r.league ?? 'brasileirao'}|${r.mode}|${r.roomCode ?? ''}|${r.w}-${r.d}-${r.l}|${r.outcome}`

// A multiplayer campaign is one room for one user: the room code plus the user's seat in it. Never
// the outcome, the date or the team name, which can all read differently when the room is reopened
// later, on another device or by a newer client. The trophy room itself belongs to one account
// (scoped localStorage, one trophy_room row per user), so the seat only tells seats of a room apart.
type RoomSeat = Pick<RecordEntry, 'kind' | 'roomCode' | 'roomPlayerId'>

const seatOf = (r: RoomSeat): string | null =>
  typeof r.roomPlayerId === 'string' && r.roomPlayerId ? r.roomPlayerId : null

function multiplayerCampaignKey(r: RoomSeat): string | null {
  if (recordKind(r) !== 'multiplayer' || typeof r.roomCode !== 'string' || !r.roomCode) return null
  return `${r.roomCode}|${seatOf(r) ?? ''}`
}

// A card saved before roomPlayerId existed matches any seat of its room: its trophy room belongs to
// one account, and an account holds one seat per room.
function sameMultiplayerCampaign(a: RoomSeat, b: RoomSeat): boolean {
  if (!multiplayerCampaignKey(a) || !multiplayerCampaignKey(b) || a.roomCode !== b.roomCode) return false
  const seatA = seatOf(a)
  const seatB = seatOf(b)
  return !seatA || !seatB || seatA === seatB
}

// Two readings of one room make one card. The most precise outcome prevails: ELIMINADO yields to
// any other outcome, because older clients called every seat but the champion's ELIMINADO when a
// league room ended, and a league knocks nobody out (SEM TÍTULO / INVICTO SEM TAÇA). Then a card
// with roomPlayerId (a client that knows the room key) beats an older one, and a full tie keeps
// `second` (the stored or cloud copy), like the last-wins merge of solo cards. The card keeps the
// day the room was first recorded and the seat it was matched to.
const readingPrecision = (r: RecordEntry): number => (r.outcome === 'ELIMINADO' ? 0 : 2) + (seatOf(r) ? 1 : 0)

function preferredReading(first: RecordEntry, second: RecordEntry): RecordEntry {
  const winner = readingPrecision(first) > readingPrecision(second) ? first : second
  const other = winner === first ? second : first
  const date = other.date < winner.date ? other.date : winner.date
  const seat = seatOf(winner) ?? seatOf(other)
  if (date === winner.date && seat === seatOf(winner)) return winner
  return { ...winner, date, ...(seat ? { roomPlayerId: seat } : {}) }
}

// One card per campaign, in the slot of its first copy: a later solo card with the same signature
// replaces it, and readings of one room collapse into preferredReading.
function dedupeRecords(records: RecordEntry[]): RecordEntry[] {
  const kept: RecordEntry[] = []
  const soloSlots = new Map<string, number>()
  for (const r of records) {
    if (multiplayerCampaignKey(r)) {
      const slot = kept.findIndex((k) => sameMultiplayerCampaign(k, r))
      if (slot < 0) kept.push(r)
      else kept[slot] = preferredReading(kept[slot], r)
      continue
    }
    const slot = soloSlots.get(recordSig(r))
    if (slot === undefined) {
      soloSlots.set(recordSig(r), kept.length)
      kept.push(r)
    } else {
      kept[slot] = r
    }
  }
  return kept
}

// Finished rooms are deleted within a day (prune_multiplayer_rooms), so the newest 100 counted rooms
// cover every room that can still be reopened.
const COUNTED_ROOMS_KEPT = 100

// The room and seat a ledger key names (multiplayerCampaignKey). A key counted from an older card
// has no seat.
function campaignOfKey(key: string): RoomSeat {
  const bar = key.indexOf('|')
  return bar < 0
    ? { kind: 'multiplayer', roomCode: key }
    : { kind: 'multiplayer', roomCode: key.slice(0, bar), roomPlayerId: key.slice(bar + 1) }
}

// One key per campaign, newest last. A key without a seat names the same campaign as a key with a
// seat of that room (sameMultiplayerCampaign), so it gives way to it before the newest 100 are kept:
// one campaign never takes two places.
function countedRooms(...lists: unknown[]): string[] {
  const keys = [...new Set(lists.flatMap((list): unknown[] => (Array.isArray(list) ? list : []))
    .filter((key): key is string => typeof key === 'string' && key.length > 0))]
  const campaigns = keys.map(campaignOfKey)
  const seatedRooms = new Set(campaigns.filter((campaign) => seatOf(campaign)).map((campaign) => campaign.roomCode))
  return keys
    .filter((_, i) => seatOf(campaigns[i]) || !seatedRooms.has(campaigns[i].roomCode))
    .slice(-COUNTED_ROOMS_KEPT)
}

function careerCountsRoom(career: CareerStats, entry: RoomSeat): boolean {
  return (career.multiplayerRooms ?? []).some((key) => sameMultiplayerCampaign(campaignOfKey(key), entry))
}

/**
 * The stored records. Throws when the browser refuses the read: whoever writes the records back or
 * sends them to the cloud must not take that for an empty list.
 */
export function readRecords(scope?: StorageScope): RecordEntry[] {
  const raw = localStorage.getItem(scopedStorageKey(KEY, scope))
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]')
    // Collapse the repeated cards older clients stored for one room.
    return Array.isArray(parsed) ? dedupeRecords(parsed.filter(isRecordEntry)) : []
  } catch {
    return []
  }
}

/** The records to show: empty when the browser refuses the read. To write or sync them, use readRecords. */
export function loadRecords(scope?: StorageScope): RecordEntry[] {
  try {
    return readRecords(scope)
  } catch {
    return []
  }
}

/**
 * The order of the trophy wall: 10 per win, 1000 for an unbeaten campaign, 5000 more for a perfect
 * one. The wall keeps the best 20 of each kind by it, and the career statistics rank drafts by it.
 */
export const campaignScore = (r: Pick<RecordEntry, 'w' | 'd' | 'l'>): number => r.w * 10 + (r.l === 0 ? 1000 : 0) + (r.l === 0 && r.d === 0 ? 5000 : 0)
const SCORE = campaignScore

function trimRecords(records: RecordEntry[]): RecordEntry[] {
  const sorted = [...records].sort((x, y) => SCORE(y) - SCORE(x))
  const singles = sorted.filter((record) => recordKind(record) === 'single').slice(0, 20)
  const multiplayer = sorted.filter((record) => recordKind(record) === 'multiplayer').slice(0, 20)
  return [...singles, ...multiplayer].sort((x, y) => SCORE(y) - SCORE(x))
}

export function normalizeCareer(career: CareerStats): CareerStats {
  const byCompTotals = Object.values(career.byComp ?? {}).reduce(
    (acc, row) => {
      acc.campaigns += row.played ?? 0
      acc.titles += row.titles ?? 0
      return acc
    },
    { campaigns: 0, titles: 0 },
  )
  return {
    ...career,
    campaigns: Math.max(career.campaigns ?? 0, byCompTotals.campaigns),
    titles: Math.max(career.titles ?? 0, byCompTotals.titles),
    byComp: career.byComp ?? {},
  }
}

// Folds one campaign into the running career totals (mutates and returns c).
function accumulate(c: CareerStats, r: RecordEntry): CareerStats {
  const games = r.games ?? r.w + r.d + r.l
  const isTitle = isTitleOutcome(r.outcome)
  c.campaigns += 1
  c.games += games
  c.wins += r.w
  c.draws += r.d
  c.losses += r.l
  if (isTitle) c.titles += 1
  if (r.l === 0 && games > 0) c.unbeaten += 1
  if (r.outcome === 'PERFEITO') c.perfects += 1
  // Old entries lack the streak; a perfect campaign is, by definition, an all-wins streak.
  const streak = r.streak ?? (r.outcome === 'PERFEITO' ? games : 0)
  if (streak > c.bestStreak) c.bestStreak = streak
  const k = compKey(r)
  const b = c.byComp[k] ?? (c.byComp[k] = { played: 0, titles: 0 })
  b.played += 1
  if (isTitle) b.titles += 1
  const room = multiplayerCampaignKey(r)
  if (room) c.multiplayerRooms = countedRooms(c.multiplayerRooms, [room])
  return c
}

// Career totals — seeded once from any pre-existing records so long-time players don't start empty.
function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function parseFix(value: unknown): CareerFix | null {
  if (!isPlainObject(value)) return null
  const { base, fix } = value
  if (typeof base !== 'number' || typeof fix !== 'number' || !Number.isFinite(base) || !Number.isFinite(fix)) return null
  return fix >= 0 && fix <= base ? { base, fix } : null
}

// The server's recount as this client applies it, or undefined when the value is not one (not an
// object, a version that is not a whole number from 1 up, a byComp that is not an object). A key
// that is not a multiplayer key, holds a fix outside 0..base or takes away more titles than rooms
// (a repeated room adds at most one title) is dropped, and so is a malformed total. The result is
// rebuilt with sorted keys, so two copies of one record serialize alike.
export function parseRecount(value: unknown): CareerRecount | undefined {
  if (!isPlainObject(value)) return undefined
  const { version, at, byComp: rawByComp, totals: rawTotals } = value
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return undefined
  if (!isPlainObject(rawByComp)) return undefined
  const byComp: CareerRecount['byComp'] = {}
  for (const key of Object.keys(rawByComp).sort()) {
    const entry = rawByComp[key]
    if (!key.startsWith('multiplayer|') || !isPlainObject(entry)) continue
    const played = parseFix(entry.played)
    const titles = parseFix(entry.titles)
    if (!played || !titles || titles.base - titles.fix > played.base - played.fix) continue
    byComp[key] = { played, titles }
  }
  const totals: NonNullable<CareerRecount['totals']> = {}
  if (isPlainObject(rawTotals)) {
    for (const field of RECOUNT_TOTALS) {
      const total = parseFix(rawTotals[field])
      if (total) totals[field] = total
    }
  }
  return {
    version,
    at: typeof at === 'string' ? at : '',
    byComp,
    ...(Object.keys(totals).length ? { totals } : {}),
  }
}

function sanitizeCareer(value: unknown): CareerStats | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const byComp: CareerStats['byComp'] = {}
  if (raw.byComp && typeof raw.byComp === 'object' && !Array.isArray(raw.byComp)) {
    for (const [key, stats] of Object.entries(raw.byComp as Record<string, unknown>)) {
      if (!stats || typeof stats !== 'object' || Array.isArray(stats)) continue
      const row = stats as Record<string, unknown>
      byComp[key] = { played: nonNegativeNumber(row.played), titles: nonNegativeNumber(row.titles) }
    }
  }
  const multiplayerRooms = countedRooms(raw.multiplayerRooms)
  const recount = parseRecount(raw.recount)
  return {
    campaigns: nonNegativeNumber(raw.campaigns),
    games: nonNegativeNumber(raw.games),
    wins: nonNegativeNumber(raw.wins),
    draws: nonNegativeNumber(raw.draws),
    losses: nonNegativeNumber(raw.losses),
    titles: nonNegativeNumber(raw.titles),
    unbeaten: nonNegativeNumber(raw.unbeaten),
    perfects: nonNegativeNumber(raw.perfects),
    bestStreak: nonNegativeNumber(raw.bestStreak),
    byComp,
    ...(multiplayerRooms.length ? { multiplayerRooms } : {}),
    ...(recount ? { recount } : {}),
  }
}

/**
 * The stored career, seeded from the records when there is none. Throws when the browser refuses
 * either read: whoever writes the career back or sends it to the cloud must not take that for an empty one.
 */
export function readCareer(scope?: StorageScope): CareerStats {
  const careerKey = scopedStorageKey(CAREER_KEY, scope)
  const raw = localStorage.getItem(careerKey)
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw)
      const career = sanitizeCareer(parsed)
      if (career) return normalizeCareer(career)
    } catch {
      /* fall through to reseed */
    }
  }
  const seeded = readRecords(scope).reduce(accumulate, JSON.parse(JSON.stringify(EMPTY)) as CareerStats)
  try {
    localStorage.setItem(careerKey, JSON.stringify(seeded))
  } catch (error) {
    console.warn('[records] failed to persist reseeded career stats', error)
  }
  return seeded
}

/** The career to show: empty when the browser refuses the read. To write or sync it, use readCareer. */
export function loadCareer(scope?: StorageScope): CareerStats {
  try {
    return readCareer(scope)
  } catch {
    return emptyCareer()
  }
}

export function saveRecord(entry: RecordEntry, scope?: StorageScope): void {
  // Read the career before this entry is pushed: readCareer() seeds from the records as they stand
  // now, so accumulating the new entry once can never double-count it.
  let records: RecordEntry[]
  let career: CareerStats
  try {
    records = readRecords(scope)
    career = readCareer(scope)
  } catch (error) {
    console.warn('[records] campaign not saved: the stored trophy room could not be read', error)
    return
  }
  const next = withCampaign(records, career, entry)
  if (!next) return
  try {
    localStorage.setItem(scopedStorageKey(CAREER_KEY, scope), JSON.stringify(next.career))
    localStorage.setItem(scopedStorageKey(KEY, scope), JSON.stringify(next.records))
  } catch (error) {
    console.warn('[records] failed to persist campaign record', error)
    return
  }
  emitChange()
}

// What saving `entry` does to the trophy room, or null when it changes nothing.
function withCampaign(
  records: RecordEntry[],
  career: CareerStats,
  entry: RecordEntry,
): { records: RecordEntry[]; career: CareerStats } | null {
  const room = multiplayerCampaignKey(entry)
  const stored = room ? records.find((record) => sameMultiplayerCampaign(record, entry)) : undefined
  if (!room || (!stored && !careerCountsRoom(career, entry))) {
    return { records: mergeRecords([entry], records), career: accumulate(career, entry) }
  }
  // The same room, reopened in a new mount, in another tab or on a device that synced it from the
  // cloud: the career already counts it. Only its card may change (preferredReading); a card that
  // left the top-20 wall stays off it. The ledger learns the seat of an older card, whose key
  // without the seat countedRooms drops.
  const card = stored ? preferredReading(entry, stored) : undefined
  const ledgerKnowsRoom = career.multiplayerRooms?.includes(room) === true
  if (card === stored && ledgerKnowsRoom) return null
  return {
    records: card && card !== stored ? trimRecords(records.map((record) => (record === stored ? card : record))) : records,
    career: ledgerKnowsRoom ? career : { ...career, multiplayerRooms: countedRooms(career.multiplayerRooms, [room]) },
  }
}

// ───────────── Cross-device sync helpers (used by src/cloud.ts when signed in) ─────────────
// The trophy room lives in localStorage; when a registered user is present we merge it with the
// copy in Supabase. These helpers keep the merge logic next to the shapes it operates on.

// Fired whenever the local trophy room changes (a new campaign, or a cloud merge landed), so the
// cloud layer can push up and open screens can re-read. CustomEvent, no payload.
export const RECORDS_CHANGED = '38-0:records-changed'
function emitChange(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(RECORDS_CHANGED))
}

// Merge two record lists, one card per campaign (dedupeRecords: the multiplayer room key, the solo
// signature), and keep the same top-20-by-score the app shows. `b` is the copy already kept (the
// stored list, the cloud row), so a full tie keeps b's card.
export function mergeRecords(a: RecordEntry[], b: RecordEntry[]): RecordEntry[] {
  return trimRecords(dedupeRecords([...a, ...b]))
}

// Merge two career aggregates. We can't sum them (the same campaign on two devices would be
// double-counted) and we have no per-campaign history beyond the top-20, so we take the field-wise
// MAX: monotonic, never regresses a milestone, and at worst undercounts when each device played
// DIFFERENT campaigns. A documented approximation — good enough for the trophy wall. The ledger of
// counted multiplayer rooms is a union, so a room counted on one device is known on every device.
// The server's recount is not a counter: the copy with the higher version wins (newerRecount), and
// the counters stay raw.
export function mergeCareer(a: CareerStats, b: CareerStats): CareerStats {
  const max = (k: keyof Omit<CareerStats, 'byComp' | 'multiplayerRooms' | 'recount'>) => Math.max(a[k], b[k])
  const byComp: CareerStats['byComp'] = {}
  for (const k of new Set([...Object.keys(a.byComp), ...Object.keys(b.byComp)])) {
    const x = a.byComp[k] ?? { played: 0, titles: 0 }
    const y = b.byComp[k] ?? { played: 0, titles: 0 }
    byComp[k] = { played: Math.max(x.played, y.played), titles: Math.max(x.titles, y.titles) }
  }
  const multiplayerRooms = countedRooms(a.multiplayerRooms, b.multiplayerRooms)
  const recount = newerRecount(parseRecount(a.recount), parseRecount(b.recount))
  return normalizeCareer({
    campaigns: max('campaigns'), games: max('games'), wins: max('wins'), draws: max('draws'),
    losses: max('losses'), titles: max('titles'), unbeaten: max('unbeaten'),
    perfects: max('perfects'), bestStreak: max('bestStreak'), byComp,
    ...(multiplayerRooms.length ? { multiplayerRooms } : {}),
    ...(recount ? { recount } : {}),
  })
}

// Of two copies of the server's recount, the newer version. One version is one record the server
// wrote, so two copies of it differ only if one was tampered with; the larger serialization wins
// then, which keeps the merge commutative. Both come from parseRecount, so equal records serialize
// alike.
function newerRecount(x: CareerRecount | undefined, y: CareerRecount | undefined): CareerRecount | undefined {
  if (!x || !y) return x ?? y
  if (x.version !== y.version) return x.version > y.version ? x : y
  return JSON.stringify(x) >= JSON.stringify(y) ? x : y
}

// A recounted counter as the trophy room shows it: the fix, plus what the raw counter gained after
// the recount (new rooms). The fix is also the floor when an old push lowered the raw counter.
const recounted = (raw: number, fix: CareerFix): number => fix.fix + Math.max(0, raw - fix.base)

// The career the trophy room shows: the raw career with the server's recount applied. Campaigns and
// titles drop by exactly what the multiplayer keys dropped, so All = Solo + Multiplayer still holds;
// titles never exceed rooms, perfects never exceed titles and unbeaten never exceeds campaigns.
// Display only: never saved, never pushed. The result carries no recount, so applying it twice
// changes nothing.
export function effectiveCareer(career: CareerStats): CareerStats {
  const recount = career.recount
  if (!recount) return career
  const byComp = { ...career.byComp }
  let playedDrop = 0
  let titlesDrop = 0
  for (const [key, fix] of Object.entries(recount.byComp)) {
    const raw = career.byComp[key] ?? { played: 0, titles: 0 }
    const played = recounted(raw.played, fix.played)
    const titles = Math.min(recounted(raw.titles, fix.titles), played)
    playedDrop += raw.played - played
    titlesDrop += raw.titles - titles
    byComp[key] = { played, titles }
  }
  const shown: CareerStats = {
    ...withoutRecount(career),
    byComp,
    campaigns: Math.max(0, career.campaigns - playedDrop),
    titles: Math.max(0, career.titles - titlesDrop),
  }
  for (const field of RECOUNT_TOTALS) {
    const fix = recount.totals?.[field]
    if (fix) shown[field] = recounted(career[field], fix)
  }
  shown.unbeaten = Math.min(shown.unbeaten, shown.campaigns)
  shown.perfects = Math.min(shown.perfects, shown.titles)
  return shown
}

// The career without the server's recount: what the cloud gets (the column is the source of the
// recount, and the counters are always sent raw).
export function withoutRecount(career: CareerStats): CareerStats {
  if (!('recount' in career)) return career
  const copy = { ...career }
  delete copy.recount
  return copy
}

// Overwrite the local trophy room (after a cloud merge). Records are capped at the shown top-20;
// career is written as-is so it never regresses (it's NOT recomputed from the capped records).
// False when the browser refused either write; the records may then be stored without the career.
export function writeTrophyRoom(records: RecordEntry[], career: CareerStats, scope?: StorageScope): boolean {
  try {
    localStorage.setItem(scopedStorageKey(KEY, scope), JSON.stringify(trimRecords(records)))
    localStorage.setItem(scopedStorageKey(CAREER_KEY, scope), JSON.stringify(normalizeCareer(career)))
  } catch (error) {
    console.warn('[records] failed to persist trophy room', error)
    return false
  }
  emitChange()
  return true
}

// Anonymous progress is transferred exactly once: after a successful local merge the anonymous
// bucket is removed, so a later account on the same browser can never inherit the previous user.
// While a write is refused the bucket stays and the next sign-in claims it again: both merges are
// idempotent, so a claim that stored only the records does not count a campaign twice.
// A server recount belongs to the account it was computed for, so the account's copy wins.
export function claimAnonymousTrophyRoom(userId: string): void {
  const anonymousRecords = readRecords(null)
  const anonymousCareer = readCareer(null)
  if (anonymousRecords.length === 0 && anonymousCareer.campaigns === 0) return
  const written = writeTrophyRoom(
    mergeRecords(readRecords(userId), anonymousRecords),
    mergeCareer(readCareer(userId), withoutRecount(anonymousCareer)),
    userId,
  )
  if (!written) return
  localStorage.removeItem(scopedStorageKey(KEY, null))
  localStorage.removeItem(scopedStorageKey(CAREER_KEY, null))
}
