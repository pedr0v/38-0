// Live draft ("Draft ao vivo") for the Weekend League. The browser and the multiplayer-room edge
// function share these rules.
//
// Keep this file free of engine and app imports. The edge function imports it straight from src/
// (like src/clientBuild.ts). It must also stay outside the engine bundle graph, so
// ENGINE_FINGERPRINT does not change. The only import is the import-free priority table file,
// with an explicit .ts extension, so Deno and Vite both resolve it.
//
// Round rules (one shared stars squad per round, 11 rounds, one pick per human per round):
//   1. Choose (15 s): each human secretly chooses one player. The best priority wins a contested
//      player. Uncontested choices stand.
//   2. Reveal (3 s): everyone sees the result. The server rejects claims.
//   3. Race (15 s): humans without a pick take a free player. The first claim wins.
//   4. Fallback: a human without a pick gets a random eligible player of the squad. A human
//      with no eligible player gets a weak filler: a player below the worst player of the squad.
//
// Rules 2 ("lista", LiveDraftCore.rules = 2) replace steps 1 to 3 for new drafts:
//   1. Choose (LIVE_DRAFT_LIST_TIMING.chooseMs): each human ranks up to LIVE_DRAFT_LIST_MAX players.
//      The phase ends early when every counted human holds a full list. A full list has
//      min(LIVE_DRAFT_LIST_MAX, eligible players of the human) entries.
//   2. Settle: humans in the priority order of the round take the first free player of their list
//      that fits an open slot. Then a human without a pick takes the best free player that fits
//      (highest overall, source 'best'), in the same priority order and at the same moment. There
//      is no draw. A human with no fitting player gets the weak filler of step 4.
//   3. Reveal (LIVE_DRAFT_LIST_TIMING.revealMs): everyone sees the result. The next round opens at
//      the end of the reveal, with no gap. After round 11 the draft is done at the end of the reveal.
// Rules 2 never use the race and gap phases. The server rejects every act in the reveal.
//
// Rules 3 ("2 picks + corrida", LiveDraftCore.rules = 3) keep the phases and times of rules 1:
//   1. Choose (15 s): each human ranks up to 2 players (liveDraftListMax). A single index is a list
//      of one, so an old client still works. The phase ends early when every counted human holds a
//      full list: min(2, eligible players of the human) entries.
//   2. Reveal (3 s): humans in priority order take the first free player of their list that fits.
//   3. Race (15 s): a human without a pick claims a free player. The first claim wins.
//   4. Fallback: a human still without a pick takes the best free player that fits (source 'best').
//      There is no draw. A human with no fitting player gets the weak filler.
// Rules 2 and 3 use the rotation priority tables (LIVE_DRAFT_PRIORITY_TABLES_V2).
// A draft keeps the rules it started with. A core without rules is rules 1.

import { LIVE_DRAFT_PRIORITY_TABLES, LIVE_DRAFT_PRIORITY_TABLES_V2 } from './multiplayerLiveDraftOrder.ts'

export type LiveDraftPos = 'GOL' | 'LD' | 'ZAG' | 'LE' | 'VOL' | 'MEI' | 'PD' | 'PE' | 'CA'

export const LIVE_DRAFT_VERSION = 1
export const LIVE_DRAFT_ROUNDS = 11
export const LIVE_DRAFT_HUMAN_CAP = 16
export const LIVE_DRAFT_DECK_SIZE = 60
export const LIVE_DRAFT_SQUAD_WINDOW = 40
// A human who did not act in the previous ABSENT_AFTER_ROUNDS rounds stops holding phases open.
export const LIVE_DRAFT_ABSENT_AFTER_ROUNDS = 2

export const LIVE_DRAFT_TIMING = {
  introMs: 5_000,
  chooseMs: 15_000,
  revealMs: 3_000,
  raceMs: 15_000,
  gapMs: 2_000,
  lobbyTimeoutMs: 5 * 60 * 1000,
  // Hard stop for the whole draft. The worst case of rules 1 is 5 s + 11 x 35 s = about 6.5 min.
  // The worst case of rules 2 is 5 s + 11 x 24 s = about 4.5 min.
  draftTimeoutMs: 9 * 60 * 1000,
} as const

export type LiveDraftRules = 1 | 2 | 3
// The rules of new drafts.
export const LIVE_DRAFT_RULES: LiveDraftRules = 3
// Rules 2: the most players in one list, and the phase lengths. Rules 3 use the times of rules 1.
export const LIVE_DRAFT_LIST_MAX = 5
export const LIVE_DRAFT_RACE_LIST_MAX = 2

// The most players in one list: rules 2 rank 5, rules 3 rank 2, rules 1 choose 1.
export function liveDraftListMax(rules: LiveDraftRules): number {
  return rules === 2 ? LIVE_DRAFT_LIST_MAX : rules === 3 ? LIVE_DRAFT_RACE_LIST_MAX : 1
}
export const LIVE_DRAFT_LIST_TIMING = {
  chooseMs: 20_000,
  revealMs: 4_000,
} as const

// Rarest position first: auto placement and filler slots use this order.
export const LIVE_DRAFT_POS_RARITY: readonly LiveDraftPos[] = ['LE', 'LD', 'PD', 'PE', 'GOL', 'VOL', 'CA', 'ZAG', 'MEI']

export interface LiveDraftSquadPlayer {
  i: number // index in the source squad players array
  name: string
  overall: number
  pos: LiveDraftPos[]
}

export interface LiveDraftSquad {
  id: string
  club: string
  year: number
  players: LiveDraftSquadPlayer[]
}

export interface LiveDraftFiller {
  name: string
  overall: number
  pos: LiveDraftPos[]
  squadId: string
  club: string
  year: number
}

export interface LiveDraftHuman {
  playerId: string
  displayName: string
  seat: number // 0..N-1, random shuffle of the humans at draft start
  slots: LiveDraftPos[] // formation slot positions in XI order (length 11)
}

// Small, immutable data. Every request reads it.
export interface LiveDraftCore {
  v: 1
  rules?: 2 | 3 // absent = rules 1
  // A legacy core (no id): the uint32 seed of the random and filler draws of a draft that started
  // before heavy.streams existed. A new core (with id) draws from heavy.streams and never reads
  // this field; it holds a fresh CSPRNG value only as a rollback guard. The code before
  // heavy.streams reads core.seed for every random and filler draw, so after a rollback of the edge
  // function a new draft keeps secret draws instead of the hash of undefined.
  seed?: number
  // New cores only: a random id of this init. It marks a core whose draws use heavy.streams. Two
  // inits of the same room build different heavy data, so the server keys its per-isolate heavy
  // cache on it.
  id?: string
  startsAt: number // epoch ms when round 1 opens
  humans: LiveDraftHuman[] // sorted by seat
}

// Large, immutable data. Only round creation and race settlement read it.
export interface LiveDraftHeavy {
  deck: LiveDraftSquad[] // shuffled stars deck, LIVE_DRAFT_DECK_SIZE squads
  fillers: Partial<Record<LiveDraftPos, LiveDraftFiller[]>> // weak players per position, ascending overall
  // Absent on a legacy draft (core.seed set). Otherwise one uint32 seed per stream, drawn at init.
  streams?: LiveDraftStreamSeeds
}

// The seed of one random or filler draw, as [round - 1][seat]. Every seed comes from the random
// source of the builder, so one seed tells nothing about another, the deck or the seats.
export interface LiveDraftStreamSeeds {
  random: number[][]
  filler: number[][]
}

export type LiveDraftStreamTag = keyof LiveDraftStreamSeeds

// A source of uniform uint32 values. The server passes a CSPRNG (crypto.getRandomValues).
export type LiveDraftRandom = () => number

// 'best' (rules 2): the list ran out, so the human got the best free player that fits.
export type LiveDraftPickSource = 'priority' | 'race' | 'random' | 'best' | 'filler'

export interface LiveDraftPick {
  round: number // 1..11
  playerId: string
  slot: number // formation slot index 0..10
  pos: LiveDraftPos
  source: LiveDraftPickSource
  squadIndex: number | null // LiveDraftSquadPlayer.i of the round squad; null for a filler
  name: string
  overall: number
  squadId: string
  club: string
  year: number
  at: number // epoch ms
}

export interface LiveDraftRoundState {
  round: number // 1..11
  deckIndex: number
  squad: LiveDraftSquad | null // kept only on the current round, to keep the stored state small
  startsAt: number
  chooseEndsAt: number // planned end, or the moment every counted human chose (rules 2: held a full list)
  chooseSettled: boolean
  // Rules 1: chooseEndsAt + revealMs, set when the choose phase settles.
  // Rules 2: the end of the reveal (chooseEndsAt + LIVE_DRAFT_LIST_TIMING.revealMs).
  raceStartsAt: number | null
  // Rules 1: planned end, or the moment no counted human still needs a claim.
  // Rules 2: the end of the reveal, which is the start of the next round.
  raceEndsAt: number | null
  raceSettled: boolean // rules 2: true from the moment the choose phase settles
  choices: Record<string, number> // playerId -> LiveDraftSquadPlayer.i (secret until settled)
  // Rules 2: playerId -> ranked list of LiveDraftSquadPlayer.i, at most LIVE_DRAFT_LIST_MAX.
  // choices[playerId] keeps the first entry of the list.
  lists?: Record<string, number[]>
  contested: { i: number; winner: string; contenders: number }[] // set when the choose phase settles
}

export interface LiveDraftState {
  v: 1
  rounds: LiveDraftRoundState[] // created rounds; the last one is the current round
  picks: LiveDraftPick[]
  lastActRound: Record<string, number> // playerId -> last round with an action
  done: boolean
  doneAt: number | null
  committed: boolean // the server stored every XI in multiplayer_players
}

// Rules 2 use only 'intro', 'choose', 'reveal' and 'done'.
export type LiveDraftPhase = 'intro' | 'choose' | 'reveal' | 'race' | 'gap' | 'done'

export type LiveDraftActResult =
  | 'chosen' // choose phase: the choice or the list is stored (it can still change)
  | 'claimed' // race phase (rules 1): the player is yours
  | 'taken' // race phase (rules 1): somebody claimed the player first
  | 'not-eligible' // the player does not fit an open slot, or you already hold that person; rules 2: the list is not valid
  | 'already-picked' // you already have a player this round
  | 'reveal' // the reveal window is open; rules 1: claims open at raceStartsAt
  | 'closed' // no phase accepts this act now
  | 'not-in-draft' // the caller is not a human of this draft

export interface LiveDraftOrderEntry {
  playerId: string
  displayName: string
  rank: number // 1 = best priority this round
  absent: boolean
  picked: boolean
}

export interface LiveDraftRoundPickView {
  playerId: string
  displayName: string
  name: string
  overall: number
  pos: LiveDraftPos
  source: LiveDraftPickSource
  squadIndex: number | null
}

export interface LiveDraftMeView {
  playerId: string
  rank: number
  choice: number | null // my secret choice this round (rules 2: the first entry of my list)
  list: number[] // rules 2: my ranked list this round; rules 1: [choice] or []
  pick: LiveDraftPick | null // my pick this round
  eligible: number[] // squad indexes I can take now
  slots: { pos: LiveDraftPos; pick: LiveDraftPick | null }[] // my XI, 11 slots
  absent: boolean
}

export interface LiveDraftView {
  v: 1
  rules: LiveDraftRules
  serverNow: number
  round: number // 1..11; 0 during the intro
  rounds: number
  phase: LiveDraftPhase
  phaseEndsAt: number | null // epoch ms
  raceStartsAt: number | null // rules 2: the end of the reveal
  squad: LiveDraftSquad | null
  // Picks of the current round. During the choose phase it holds only round-start fillers.
  roundPicks: LiveDraftRoundPickView[]
  contested: { i: number; winner: string; contenders: number }[]
  order: LiveDraftOrderEntry[] // this round's priority order, best first
  me: LiveDraftMeView | null
  done: boolean
}

export interface LiveDraftAdvanceResult {
  state: LiveDraftState
  changed: boolean
}

// Structural input for the statics builder. The replay pool squads (src/data/types Squad) match.
export interface LiveDraftSourceSquad {
  id: string
  club: string
  year: number
  players: { name: string; pos: readonly string[]; overall: number }[]
}

interface LiveDraftRoomLike {
  competition?: unknown
  settings?: unknown
}

export function isLiveDraftRoom(room: LiveDraftRoomLike | null | undefined): boolean {
  if (!room || room.competition !== 'weekend') return false
  const settings = room.settings
  return !!settings && typeof settings === 'object' && (settings as Record<string, unknown>).liveDraft === LIVE_DRAFT_VERSION
}

export function liveDraftLobbyTimeoutMs(room: LiveDraftRoomLike | null | undefined, defaultMs: number): number {
  return isLiveDraftRoom(room) ? LIVE_DRAFT_TIMING.lobbyTimeoutMs : defaultMs
}

export function liveDraftAwareDraftTimeoutMs(room: LiveDraftRoomLike | null | undefined, defaultMs: number): number {
  return isLiveDraftRoom(room) ? LIVE_DRAFT_TIMING.draftTimeoutMs : defaultMs
}

// Humans that fill a queue room. A live draft room keeps 32 seats; CPUs fill the rest.
export function liveDraftHumanCap(room: LiveDraftRoomLike | null | undefined, capacity: number): number {
  return isLiveDraftRoom(room) ? Math.min(capacity, LIVE_DRAFT_HUMAN_CAP) : capacity
}


// Formation slot positions in XI order, per formation id. Mirrors src/engine/formations.ts.
export const LIVE_DRAFT_FORMATION_SLOTS: Record<string, LiveDraftPos[]> = {
  '4-3-3': ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE'],
  '4-4-2': ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'VOL', 'MEI', 'MEI', 'CA', 'CA'],
  '4-2-3-1': ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'VOL', 'PD', 'MEI', 'PE', 'CA'],
  '3-5-2': ['GOL', 'ZAG', 'ZAG', 'ZAG', 'LD', 'VOL', 'VOL', 'MEI', 'LE', 'CA', 'CA'],
  '4-2-4': ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'CA', 'CA', 'PE'],
  '4-3-2-1': ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'VOL', 'MEI', 'MEI', 'MEI', 'CA'],
  '5-3-2': ['GOL', 'LD', 'ZAG', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'CA', 'CA'],
  '5-4-1': ['GOL', 'LD', 'ZAG', 'ZAG', 'ZAG', 'LE', 'VOL', 'VOL', 'MEI', 'MEI', 'CA'],
  '3-4-3': ['GOL', 'ZAG', 'ZAG', 'ZAG', 'LD', 'VOL', 'MEI', 'LE', 'PD', 'CA', 'PE'],
}

// A human with a missing or unknown formation id plays this formation.
export const LIVE_DRAFT_DEFAULT_FORMATION = '4-3-3'

// Replay pool keys of the Weekend League pool, in WEEKEND_POOL_REQUIREMENTS order.
export const LIVE_DRAFT_WEEKEND_POOL_KEYS: readonly string[] = [
  'brasileirao:cup',
  'brasileirao2026:base',
  'english:cup',
  'selecoes:base',
  'wc2026:base',
  'champions:base',
  'libertadores:base',
  'euro:base',
  'copaamerica:base',
  'clubworldcup:base',
]

// Weak filler list per position: players up to this overall, at most N names per overall value.
export const LIVE_DRAFT_FILLER_MAX_OVERALL = 80
export const LIVE_DRAFT_FILLERS_PER_OVERALL = 3

// The last fallback when a filler list is empty. It should never be used.
const RESERVE_FILLER = { name: 'Reserva', overall: 50, squadId: 'filler', club: 'Reserva', year: 0 } as const

const ALL_POSITIONS: readonly LiveDraftPos[] = ['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA']
const POSITION_SET: ReadonlySet<string> = new Set<string>(ALL_POSITIONS)
const EMPTY_SQUAD: LiveDraftSquad = { id: 'empty', club: '', year: 0, players: [] }
const HEAVY_REQUIRED = 'live-draft-heavy-required'

type MutableSourcePlayer = { name?: unknown; pos?: unknown; overall?: unknown }

// Combines replay pool parts like combineWeekendPools: first occurrence of a squad id wins.
// Throws 'live-draft-pool-missing:<key>' when a part is missing or empty.
export function combineLiveDraftPool(pools: Record<string, unknown[] | undefined>): LiveDraftSourceSquad[] {
  const seen = new Set<string>()
  const combined: LiveDraftSourceSquad[] = []
  for (const key of LIVE_DRAFT_WEEKEND_POOL_KEYS) {
    const part = pools[key]
    if (!Array.isArray(part) || part.length === 0) throw new Error(`live-draft-pool-missing:${key}`)
    for (const raw of part) {
      if (!isSourceSquad(raw) || seen.has(raw.id)) continue
      seen.add(raw.id)
      combined.push(raw)
    }
  }
  return combined
}

function isSourceSquad(value: unknown): value is LiveDraftSourceSquad {
  if (!value || typeof value !== 'object') return false
  const squad = value as Record<string, unknown>
  return typeof squad.id === 'string' && Array.isArray(squad.players)
}

// Small uint32 hash (FNV-1a with a final mix). Legacy drafts derive their stream seeds with it.
export function liveDraftHash(...parts: (string | number)[]): number {
  const text = parts.join('|')
  let h = 0x811c9dc5
  for (let k = 0; k < text.length; k++) {
    h ^= text.charCodeAt(k)
    h = Math.imul(h, 0x01000193)
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

// Copy of mulberry32 in src/engine/rng.ts. This file must not import the engine.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// The random stream of one draw (tag, round, seat). A new draft (core.id set) reads the seed that
// init stored in heavy.streams, so the draw needs heavy. A legacy draft (no core.id) derives the
// seed from core.seed as before, without heavy, so a draft that started before the change ends the
// same way.
function streamRng(
  core: LiveDraftCore,
  heavy: LiveDraftHeavy | null,
  tag: LiveDraftStreamTag,
  round: number,
  seat: number,
): () => number {
  if (typeof core.id !== 'string') {
    if (typeof core.seed !== 'number' || !Number.isInteger(core.seed)) throw new Error('live-draft-core-seed-missing')
    return mulberry32(liveDraftHash(core.seed, tag, round, seat))
  }
  const seed = requireHeavy(heavy).streams?.[tag]?.[round - 1]?.[seat]
  if (typeof seed !== 'number' || !Number.isInteger(seed)) throw new Error(`live-draft-stream-missing:${tag}:${round}:${seat}`)
  return mulberry32(seed)
}

// Uniform integer in 0..n-1 from a uint32 source. Rejection keeps it free of modulo bias.
function randomBelow(random: LiveDraftRandom, n: number): number {
  const limit = 0x100000000 - (0x100000000 % n)
  for (;;) {
    const value = random() >>> 0
    if (value < limit) return value % n
  }
}

// Fisher-Yates with the uint32 source.
function shuffled<T>(items: readonly T[], random: LiveDraftRandom): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomBelow(random, i + 1)
    const swap = out[i]
    out[i] = out[j]
    out[j] = swap
  }
  return out
}

function streamSeeds(random: LiveDraftRandom, humans: number): number[][] {
  return Array.from({ length: LIVE_DRAFT_ROUNDS }, () => Array.from({ length: humans }, () => random() >>> 0))
}

function drawOne<T>(items: readonly T[], rng: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(rng() * items.length))]
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

// The same person cannot play twice in one XI. Names compare without accents and case.
export function liveDraftNormalizeName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

function validPositions(pos: unknown): LiveDraftPos[] {
  if (!Array.isArray(pos)) return []
  const out: LiveDraftPos[] = []
  for (const value of pos) {
    if (typeof value === 'string' && POSITION_SET.has(value) && !out.includes(value as LiveDraftPos)) out.push(value as LiveDraftPos)
  }
  return out
}

function validSourcePlayer(player: unknown): player is { name: string; pos: unknown; overall: number } {
  if (!player || typeof player !== 'object') return false
  const row = player as MutableSourcePlayer
  return typeof row.name === 'string' && typeof row.overall === 'number' && Number.isFinite(row.overall)
}

function formationSlots(formationId: string | null): LiveDraftPos[] {
  const slots = (formationId && LIVE_DRAFT_FORMATION_SLOTS[formationId]) || LIVE_DRAFT_FORMATION_SLOTS[LIVE_DRAFT_DEFAULT_FORMATION]
  return [...slots]
}

const rotationTables = new Map<number, number[][]>()

// Rules 1 and rules 2 use different tables. Rules 2 starts with a full rotation of the ranks.
function priorityRows(n: number, rules: LiveDraftRules = 1): readonly (readonly number[])[] {
  const count = Math.max(0, Math.floor(n))
  const table = (rules === 1 ? LIVE_DRAFT_PRIORITY_TABLES : LIVE_DRAFT_PRIORITY_TABLES_V2)[count]
  if (table) return table
  // More humans than the committed tables (the cap is 16): a rotation keeps every row a permutation.
  let rotation = rotationTables.get(count)
  if (!rotation) {
    rotation = Array.from({ length: LIVE_DRAFT_ROUNDS }, (_, r) => Array.from({ length: count }, (_, seat) => ((seat + r) % count) + 1))
    rotationTables.set(count, rotation)
  }
  return rotation
}

// rank table[round - 1][seat] = rank (1 = best) for n humans.
export function liveDraftPriorityTable(n: number, rules: LiveDraftRules = 1): number[][] {
  return priorityRows(n, rules).map((row) => [...row])
}

function rankOf(core: LiveDraftCore, round: number, seat: number): number {
  const rows = priorityRows(core.humans.length, core.rules ?? 1)
  const row = rows[Math.min(LIVE_DRAFT_ROUNDS, Math.max(1, round)) - 1]
  return row?.[seat] ?? seat + 1
}

// Humans in priority order for the round, best first.
function humansByRank(core: LiveDraftCore, round: number): LiveDraftHuman[] {
  return [...core.humans].sort((a, b) => rankOf(core, round, a.seat) - rankOf(core, round, b.seat) || a.seat - b.seat)
}

function compactSquad(squad: LiveDraftSourceSquad): LiveDraftSquad {
  const players: LiveDraftSquadPlayer[] = []
  squad.players.forEach((player, i) => {
    if (!validSourcePlayer(player)) return
    players.push({ i, name: player.name, overall: player.overall, pos: validPositions(player.pos) })
  })
  return { id: squad.id, club: String(squad.club ?? ''), year: Number(squad.year) || 0, players }
}

// Weak players per position from the whole pool. One entry per normalized name (first occurrence
// in pool order), overall up to LIVE_DRAFT_FILLER_MAX_OVERALL, ascending overall then name, and at
// most LIVE_DRAFT_FILLERS_PER_OVERALL entries per overall value.
function buildFillers(pool: readonly LiveDraftSourceSquad[]): Partial<Record<LiveDraftPos, LiveDraftFiller[]>> {
  const fillers: Partial<Record<LiveDraftPos, LiveDraftFiller[]>> = {}
  for (const pos of ALL_POSITIONS) {
    const seen = new Set<string>()
    const entries: LiveDraftFiller[] = []
    for (const squad of pool) {
      if (!isSourceSquad(squad)) continue
      for (const player of squad.players) {
        if (!validSourcePlayer(player)) continue
        const positions = validPositions(player.pos)
        if (!positions.includes(pos)) continue
        const key = liveDraftNormalizeName(player.name)
        if (seen.has(key)) continue
        seen.add(key)
        if (player.overall > LIVE_DRAFT_FILLER_MAX_OVERALL) continue
        entries.push({
          name: player.name,
          overall: player.overall,
          pos: positions,
          squadId: squad.id,
          club: String(squad.club ?? ''),
          year: Number(squad.year) || 0,
        })
      }
    }
    entries.sort((a, b) => a.overall - b.overall || compareText(a.name, b.name))
    const capped: LiveDraftFiller[] = []
    let overall = Number.NaN
    let count = 0
    for (const entry of entries) {
      if (entry.overall !== overall) {
        overall = entry.overall
        count = 0
      }
      if (count < LIVE_DRAFT_FILLERS_PER_OVERALL) capped.push(entry)
      count++
    }
    fillers[pos] = capped
  }
  return fillers
}

// Builds the immutable data of a draft. Every random choice (seats, deck, stream seeds) comes from
// input.random and nothing from the room seed, so a player cannot recompute any of it. The server
// passes a CSPRNG; tests pass a seeded source.
export function buildLiveDraftStatics(input: {
  random: LiveDraftRandom
  nowMs: number
  humans: { playerId: string; displayName: string; formationId: string | null }[]
  pool: readonly LiveDraftSourceSquad[]
  starIds: readonly string[]
  // Only 2 and 3 set core.rules. Without it the core has no rules field (rules 1).
  rules?: LiveDraftRules
}): { core: LiveDraftCore; heavy: LiveDraftHeavy } {
  const random = input.random
  // Sort first, so the seat shuffle does not depend on the order of the input rows.
  const unique = new Map<string, { playerId: string; displayName: string; formationId: string | null }>()
  for (const human of input.humans) if (human.playerId && !unique.has(human.playerId)) unique.set(human.playerId, human)
  const sorted = [...unique.values()].sort((a, b) => compareText(a.playerId, b.playerId))
  const humans: LiveDraftHuman[] = shuffled(sorted, random).map((human, seat) => ({
    playerId: human.playerId,
    displayName: String(human.displayName ?? ''),
    seat,
    slots: formationSlots(human.formationId),
  }))
  const id = [random(), random()].map((value) => (value >>> 0).toString(16).padStart(8, '0')).join('')
  // Rollback guard only (see LiveDraftCore.seed): a fresh value, unrelated to the room seed.
  const seed = random() >>> 0
  const core: LiveDraftCore = { v: 1, seed, id, startsAt: input.nowMs + LIVE_DRAFT_TIMING.introMs, humans }
  if (input.rules === 2 || input.rules === 3) core.rules = input.rules

  const starIds = new Set(input.starIds)
  const pool = input.pool.filter(isSourceSquad)
  const stars = pool.filter((squad) => starIds.has(squad.id))
  // A stale stars list must not break the draft: fall back to the whole pool.
  const source = stars.length >= LIVE_DRAFT_ROUNDS ? stars : pool
  const deck = shuffled(source, random)
    .slice(0, LIVE_DRAFT_DECK_SIZE)
    .map(compactSquad)
  const streams: LiveDraftStreamSeeds = { random: streamSeeds(random, humans.length), filler: streamSeeds(random, humans.length) }
  return { core, heavy: { deck, fillers: buildFillers(pool), streams } }
}

export function initialLiveDraftState(core: LiveDraftCore): LiveDraftState {
  void core
  return { v: 1, rounds: [], picks: [], lastActRound: {}, done: false, doneAt: null, committed: false }
}

// The round number of the current round, or 0 before round 1.
export function liveDraftCurrentRound(state: LiveDraftState): number {
  return currentRound(state)?.round ?? 0
}

function currentRound(state: LiveDraftState): LiveDraftRoundState | null {
  return state.rounds.length ? state.rounds[state.rounds.length - 1] : null
}

// Containers are copied. Picks and squads are never changed in place, so they are shared.
function cloneState(state: LiveDraftState): LiveDraftState {
  return {
    ...state,
    rounds: state.rounds.map((round) => ({
      ...round,
      choices: { ...round.choices },
      ...(round.lists ? { lists: Object.fromEntries(Object.entries(round.lists).map(([id, list]) => [id, [...list]])) } : {}),
      contested: [...round.contested],
    })),
    picks: [...state.picks],
    lastActRound: { ...state.lastActRound },
  }
}

function requireHeavy(heavy: LiveDraftHeavy | null): LiveDraftHeavy {
  if (!heavy) throw new Error(HEAVY_REQUIRED)
  return heavy
}

function isHeavyRequired(error: unknown): boolean {
  return error instanceof Error && error.message === HEAVY_REQUIRED
}

interface Holdings {
  picks: LiveDraftPick[] // all picks of the human
  pick: LiveDraftPick | null // the pick of this round
  open: number[] // open slot indexes, ascending
  held: Set<string> // normalized names of the picks
}

function holdingsOf(human: LiveDraftHuman, state: LiveDraftState, round: number): Holdings {
  const picks = state.picks.filter((pick) => pick.playerId === human.playerId)
  const used = new Set(picks.map((pick) => pick.slot))
  return {
    picks,
    pick: picks.find((pick) => pick.round === round) ?? null,
    open: human.slots.map((_, slot) => slot).filter((slot) => !used.has(slot)),
    held: new Set(picks.map((pick) => liveDraftNormalizeName(pick.name))),
  }
}

// Squad indexes that a pick took this round. Fillers never take a squad player.
function takenIndexes(state: LiveDraftState, round: number): Set<number> {
  const taken = new Set<number>()
  for (const pick of state.picks) if (pick.round === round && pick.squadIndex !== null) taken.add(pick.squadIndex)
  return taken
}

function fits(human: LiveDraftHuman, holdings: Holdings, player: LiveDraftSquadPlayer): boolean {
  return !holdings.held.has(liveDraftNormalizeName(player.name)) &&
    holdings.open.some((slot) => player.pos.includes(human.slots[slot]))
}

function eligiblePlayers(
  human: LiveDraftHuman,
  state: LiveDraftState,
  round: number,
  squad: LiveDraftSquad | null,
  taken: ReadonlySet<number>,
): LiveDraftSquadPlayer[] {
  if (!squad) return []
  const holdings = holdingsOf(human, state, round)
  if (holdings.pick) return []
  return squad.players.filter((player) => !taken.has(player.i) && fits(human, holdings, player))
}

function isAbsent(state: LiveDraftState, playerId: string, round: number): boolean {
  return round > LIVE_DRAFT_ABSENT_AFTER_ROUNDS &&
    (state.lastActRound[playerId] ?? 0) < round - LIVE_DRAFT_ABSENT_AFTER_ROUNDS
}

// Counted humans hold the choose and race phases open: no pick yet, at least one eligible
// player, and not absent.
function countedHumans(core: LiveDraftCore, state: LiveDraftState, round: LiveDraftRoundState): LiveDraftHuman[] {
  const taken = takenIndexes(state, round.round)
  return core.humans.filter((human) =>
    !isAbsent(state, human.playerId, round.round) &&
    eligiblePlayers(human, state, round.round, round.squad, taken).length > 0)
}

// Rarest position first (LIVE_DRAFT_POS_RARITY), then the lowest slot index.
function placeSlot(human: LiveDraftHuman, open: readonly number[], positions: readonly LiveDraftPos[]): number | null {
  let best: number | null = null
  let bestRarity = Number.POSITIVE_INFINITY
  for (const slot of open) {
    const pos = human.slots[slot]
    if (!positions.includes(pos)) continue
    const rarity = LIVE_DRAFT_POS_RARITY.indexOf(pos)
    const value = rarity < 0 ? LIVE_DRAFT_POS_RARITY.length : rarity
    if (value < bestRarity) {
      best = slot
      bestRarity = value
    }
  }
  return best
}

function pickSquadPlayer(
  state: LiveDraftState,
  human: LiveDraftHuman,
  round: LiveDraftRoundState,
  player: LiveDraftSquadPlayer,
  source: LiveDraftPickSource,
  at: number,
): boolean {
  const squad = round.squad
  if (!squad) return false
  const slot = placeSlot(human, holdingsOf(human, state, round.round).open, player.pos)
  if (slot === null) return false
  state.picks.push({
    round: round.round,
    playerId: human.playerId,
    slot,
    pos: human.slots[slot],
    source,
    squadIndex: player.i,
    name: player.name,
    overall: player.overall,
    squadId: squad.id,
    club: squad.club,
    year: squad.year,
    at,
  })
  return true
}

// Weak filler: a player below the worst player of the round squad. When no such player exists,
// the weakest player of the position.
function pickFiller(
  core: LiveDraftCore,
  state: LiveDraftState,
  heavy: LiveDraftHeavy,
  human: LiveDraftHuman,
  round: LiveDraftRoundState,
  at: number,
): void {
  const holdings = holdingsOf(human, state, round.round)
  if (holdings.pick) return
  const slot = placeSlot(human, holdings.open, ALL_POSITIONS)
  if (slot === null) return
  const pos = human.slots[slot]
  const squadPlayers = round.squad?.players ?? []
  const threshold = squadPlayers.length ? Math.min(...squadPlayers.map((player) => player.overall)) : Number.NEGATIVE_INFINITY
  const squadNames = new Set(squadPlayers.map((player) => liveDraftNormalizeName(player.name)))
  const free = (heavy.fillers[pos] ?? []).filter((filler) => !holdings.held.has(liveDraftNormalizeName(filler.name)))
  let candidates = free.filter((filler) => filler.overall < threshold && !squadNames.has(liveDraftNormalizeName(filler.name)))
  if (!candidates.length && free.length) {
    const minimum = Math.min(...free.map((filler) => filler.overall))
    candidates = free.filter((filler) => filler.overall === minimum)
  }
  const chosen = candidates.length ? drawOne(candidates, streamRng(core, heavy, 'filler', round.round, human.seat)) : RESERVE_FILLER
  state.picks.push({
    round: round.round,
    playerId: human.playerId,
    slot,
    pos,
    source: 'filler',
    squadIndex: null,
    name: chosen.name,
    overall: chosen.overall,
    squadId: chosen.squadId,
    club: chosen.club,
    year: chosen.year,
    at,
  })
}

// Maximum bipartite matching size (Kuhn). edges[human] = squad indexes the human can take.
function matchingSize(edges: readonly (readonly number[])[]): number {
  const owner = new Map<number, number>()
  const assign = (human: number, seen: Set<number>): boolean => {
    for (const index of edges[human]) {
      if (seen.has(index)) continue
      seen.add(index)
      const other = owner.get(index)
      if (other === undefined || assign(other, seen)) {
        owner.set(index, human)
        return true
      }
    }
    return false
  }
  let size = 0
  for (let human = 0; human < edges.length; human++) if (assign(human, new Set())) size++
  return size
}

function dealScore(squad: LiveDraftSquad, entries: readonly { human: LiveDraftHuman; holdings: Holdings }[]): number {
  const edges = entries.map(({ human, holdings }) =>
    squad.players.filter((player) => fits(human, holdings, player)).map((player) => player.i))
  const counts = edges.map((edge) => edge.length)
  const spread = counts.reduce((sum, count) => sum + Math.min(count, 4), 0)
  const minimum = counts.length ? Math.min(...counts) : 0
  return matchingSize(edges) * 1000 + spread + 5 * minimum
}

// Adaptive deal: the squad of the next LIVE_DRAFT_SQUAD_WINDOW unused deck entries that serves
// the most humans. Ties go to the lower deck index.
function dealSquad(core: LiveDraftCore, state: LiveDraftState, heavy: LiveDraftHeavy, round: number): number {
  const used = new Set(state.rounds.map((entry) => entry.deckIndex))
  const indexes = heavy.deck.map((_, index) => index)
  let window = indexes.filter((index) => !used.has(index)).slice(0, LIVE_DRAFT_SQUAD_WINDOW)
  if (!window.length) window = indexes.slice(0, LIVE_DRAFT_SQUAD_WINDOW)
  const entries = core.humans.map((human) => ({ human, holdings: holdingsOf(human, state, round) }))
  let best = -1
  let bestScore = Number.NEGATIVE_INFINITY
  for (const index of window) {
    const score = dealScore(heavy.deck[index], entries)
    if (score > bestScore) {
      best = index
      bestScore = score
    }
  }
  return best
}

function createRound(core: LiveDraftCore, state: LiveDraftState, heavy: LiveDraftHeavy, roundNumber: number, startsAt: number): void {
  const deckIndex = dealSquad(core, state, heavy, roundNumber)
  for (const previous of state.rounds) previous.squad = null
  const listRules = core.rules === 2 || core.rules === 3
  const round: LiveDraftRoundState = {
    round: roundNumber,
    deckIndex,
    squad: deckIndex >= 0 ? heavy.deck[deckIndex] : EMPTY_SQUAD,
    startsAt,
    chooseEndsAt: startsAt + (core.rules === 2 ? LIVE_DRAFT_LIST_TIMING.chooseMs : LIVE_DRAFT_TIMING.chooseMs),
    chooseSettled: false,
    raceStartsAt: null,
    raceEndsAt: null,
    raceSettled: false,
    choices: {},
    ...(listRules ? { lists: {} } : {}),
    contested: [],
  }
  state.rounds.push(round)
  // A human with no eligible player gets the weak filler at once and skips the round.
  const none = new Set<number>()
  for (const human of humansByRank(core, roundNumber)) {
    if (eligiblePlayers(human, state, roundNumber, round.squad, none).length === 0) pickFiller(core, state, heavy, human, round, startsAt)
  }
  if (countedHumans(core, state, round).length === 0) round.chooseEndsAt = startsAt
}

function settleChoose(core: LiveDraftCore, state: LiveDraftState, round: LiveDraftRoundState): void {
  const at = round.chooseEndsAt
  if (core.rules === 3) {
    // Rules 3: the lists settle like rules 2, but a human without a pick goes to the race.
    round.contested = takeListPicks(core, state, round, at)
    scheduleRace(core, state, round, at)
    return
  }
  const taken = takenIndexes(state, round.round)
  // Valid choices grouped by squad player. Humans come in rank order, so the first is the winner.
  const groups = new Map<number, { player: LiveDraftSquadPlayer; humans: LiveDraftHuman[] }>()
  for (const human of humansByRank(core, round.round)) {
    const choice = round.choices[human.playerId]
    if (choice === undefined) continue
    const player = eligiblePlayers(human, state, round.round, round.squad, taken).find((entry) => entry.i === choice)
    if (!player) continue
    const group = groups.get(choice)
    if (group) group.humans.push(human)
    else groups.set(choice, { player, humans: [human] })
  }
  const contested: LiveDraftRoundState['contested'] = []
  for (const [i, group] of groups) {
    const winner = group.humans[0]
    pickSquadPlayer(state, winner, round, group.player, 'priority', at)
    if (group.humans.length > 1) contested.push({ i, winner: winner.playerId, contenders: group.humans.length })
  }
  round.contested = contested
  scheduleRace(core, state, round, at)
}

function scheduleRace(core: LiveDraftCore, state: LiveDraftState, round: LiveDraftRoundState, at: number): void {
  round.chooseSettled = true
  round.raceStartsAt = at + LIVE_DRAFT_TIMING.revealMs
  round.raceEndsAt = countedHumans(core, state, round).length > 0
    ? round.raceStartsAt + LIVE_DRAFT_TIMING.raceMs
    : round.raceStartsAt
}

// Rules 2 and 3: humans in priority order take the first free player of their list that fits an
// open slot. Returns the contested players.
function takeListPicks(core: LiveDraftCore, state: LiveDraftState, round: LiveDraftRoundState, at: number): LiveDraftRoundState['contested'] {
  const lists = round.lists ?? {}
  const ranked = humansByRank(core, round.round)
  const taken = takenIndexes(state, round.round)
  // reached[playerId] = list entries the human tried, up to and with the entry it took. Only these
  // entries count as contenders. Entries after the taken one had no effect and stay secret.
  const reached = new Map<string, number[]>()
  const winners = new Map<number, string>()
  for (const human of ranked) {
    const holdings = holdingsOf(human, state, round.round)
    if (holdings.pick) continue
    const tried: number[] = []
    reached.set(human.playerId, tried)
    for (const i of lists[human.playerId] ?? []) {
      tried.push(i)
      const player = round.squad?.players.find((entry) => entry.i === i)
      if (!player || taken.has(i) || !fits(human, holdings, player)) continue
      if (!pickSquadPlayer(state, human, round, player, 'priority', at)) continue
      taken.add(i)
      winners.set(i, human.playerId)
      break
    }
  }
  const contested: LiveDraftRoundState['contested'] = []
  for (const [i, winner] of winners) {
    let contenders = 0
    for (const tried of reached.values()) if (tried.includes(i)) contenders++
    if (contenders > 1) contested.push({ i, winner, contenders })
  }
  return contested
}

// Rules 2 and 3 fallback, in priority order: the best free player that fits (then the lowest squad
// index), else the weak filler. There is no draw. The filler needs heavy.
function giveBestLeft(core: LiveDraftCore, state: LiveDraftState, heavy: LiveDraftHeavy | null, round: LiveDraftRoundState, at: number): void {
  for (const human of humansByRank(core, round.round)) {
    if (holdingsOf(human, state, round.round).pick) continue
    const options = eligiblePlayers(human, state, round.round, round.squad, takenIndexes(state, round.round))
      .sort((a, b) => b.overall - a.overall || a.i - b.i)
    if (options.length) pickSquadPlayer(state, human, round, options[0], 'best', at)
    else pickFiller(core, state, requireHeavy(heavy), human, round, at)
  }
}

// Rules 2 settlement: the lists, then the fallback for every human without a pick.
function settleLists(core: LiveDraftCore, state: LiveDraftState, heavy: LiveDraftHeavy | null, round: LiveDraftRoundState): void {
  const at = round.chooseEndsAt
  const contested = takeListPicks(core, state, round, at)
  giveBestLeft(core, state, heavy, round, at)
  round.chooseSettled = true
  round.contested = contested
  // The reveal ends at raceStartsAt. The next round opens at the same moment.
  round.raceStartsAt = at + LIVE_DRAFT_LIST_TIMING.revealMs
  round.raceEndsAt = round.raceStartsAt
  round.raceSettled = true
}

// One due transition of rules 2: settle the lists, then open the next round (or finish) when the
// reveal ends. Returns false when nothing is due at nowMs.
function stepLists(core: LiveDraftCore, state: LiveDraftState, heavy: LiveDraftHeavy | null, round: LiveDraftRoundState, nowMs: number): boolean {
  if (!round.chooseSettled) {
    if (nowMs < round.chooseEndsAt) return false
    settleLists(core, state, heavy, round)
    return true
  }
  const revealEndsAt = round.raceEndsAt ?? round.chooseEndsAt + LIVE_DRAFT_LIST_TIMING.revealMs
  if (nowMs < revealEndsAt) return false
  if (round.round >= LIVE_DRAFT_ROUNDS) {
    state.done = true
    state.doneAt = revealEndsAt
    return true
  }
  createRound(core, state, requireHeavy(heavy), round.round + 1, revealEndsAt)
  return true
}

function settleRace(core: LiveDraftCore, state: LiveDraftState, heavy: LiveDraftHeavy | null, round: LiveDraftRoundState): void {
  const at = round.raceEndsAt ?? round.raceStartsAt ?? round.chooseEndsAt
  if (core.rules === 3) giveBestLeft(core, state, heavy, round, at)
  for (const human of humansByRank(core, round.round)) {
    if (holdingsOf(human, state, round.round).pick) continue
    const options = eligiblePlayers(human, state, round.round, round.squad, takenIndexes(state, round.round))
    if (options.length) {
      pickSquadPlayer(state, human, round, drawOne(options, streamRng(core, heavy, 'random', round.round, human.seat)), 'random', at)
    } else {
      pickFiller(core, state, requireHeavy(heavy), human, round, at)
    }
  }
  round.raceSettled = true
  if (round.round >= LIVE_DRAFT_ROUNDS) {
    state.done = true
    state.doneAt = at
  }
}

// One due transition. Returns false when nothing is due at nowMs.
function stepLiveDraft(core: LiveDraftCore, state: LiveDraftState, heavy: LiveDraftHeavy | null, nowMs: number): boolean {
  if (state.done) return false
  const round = currentRound(state)
  if (!round) {
    if (nowMs < core.startsAt) return false
    createRound(core, state, requireHeavy(heavy), 1, core.startsAt)
    return true
  }
  if (core.rules === 2) return stepLists(core, state, heavy, round, nowMs)
  if (!round.chooseSettled) {
    if (nowMs < round.chooseEndsAt) return false
    settleChoose(core, state, round)
    return true
  }
  const raceEndsAt = round.raceEndsAt ?? round.raceStartsAt ?? round.chooseEndsAt
  if (!round.raceSettled) {
    if (nowMs < raceEndsAt) return false
    settleRace(core, state, heavy, round)
    return true
  }
  if (round.round >= LIVE_DRAFT_ROUNDS) {
    state.done = true
    state.doneAt = raceEndsAt
    return true
  }
  const nextStartsAt = raceEndsAt + LIVE_DRAFT_TIMING.gapMs
  if (nowMs < nextStartsAt) return false
  createRound(core, state, requireHeavy(heavy), round.round + 1, nextStartsAt)
  return true
}

// True when advancing at nowMs needs heavy: it creates a round, gives a filler, or (new drafts)
// draws a random player, whose stream seed lives in heavy.streams.
export function liveDraftNeedsHeavy(core: LiveDraftCore, state: LiveDraftState, nowMs: number): boolean {
  try {
    advanceLiveDraft(core, state, null, nowMs)
    return false
  } catch (error) {
    if (isHeavyRequired(error)) return true
    throw error
  }
}

// Applies every transition that is due at nowMs. Deterministic: the same inputs give the same
// state. Throws 'live-draft-heavy-required' when heavy is null and liveDraftNeedsHeavy is true.
// The input state does not change.
export function advanceLiveDraft(
  core: LiveDraftCore,
  state: LiveDraftState,
  heavy: LiveDraftHeavy | null,
  nowMs: number,
): LiveDraftAdvanceResult {
  const next = cloneState(state)
  let changed = false
  // 11 rounds x 3 transitions is the most work; the limit only stops a defect from looping.
  for (let guard = 0; guard < 100 && stepLiveDraft(core, next, heavy, nowMs); guard++) changed = true
  return changed ? { state: next, changed } : { state, changed }
}

// Applies one act. Call advanceLiveDraft first. The input state does not change. Any act of a human
// marks the human as present.
// Rules 1: a choice or a claim of one squad player. A list uses its first entry.
// Rules 2: the full ranked list of the human. It replaces the stored list. An empty list clears it.
// A single index is a list of one.
export function applyLiveDraftAct(
  core: LiveDraftCore,
  state: LiveDraftState,
  playerId: string,
  squadIndex: number | readonly number[],
  nowMs: number,
): { state: LiveDraftState; result: LiveDraftActResult; changed: boolean } {
  const human = core.humans.find((entry) => entry.playerId === playerId)
  if (!human) return { state, result: 'not-in-draft', changed: false }
  if (state.done || !currentRound(state)) return { state, result: 'closed', changed: false }
  const list = typeof squadIndex === 'number' ? [squadIndex] : [...squadIndex]
  const round0 = currentRound(state)!
  // Rules 2 take a list in every phase. Rules 3 take a list in the choose phase and one claim in
  // the race. Rules 1 take one index.
  const listRules = core.rules === 2 || (core.rules === 3 && !round0.chooseSettled && nowMs < round0.chooseEndsAt)
  if (!listRules && list.length === 0) return { state, result: 'not-eligible', changed: false }
  const next = cloneState(state)
  const round = currentRound(next)!
  let changed = false
  if ((next.lastActRound[playerId] ?? 0) < round.round) {
    next.lastActRound[playerId] = round.round
    changed = true
  }
  const act = listRules
    ? actOnList(core, next, round, human, list, nowMs)
    : actOnRound(core, next, round, human, list[0], nowMs)
  if (!changed && !act.changed) return { state, result: act.result, changed: false }
  // Settle what the act made due (an early phase end). Race settlement (rules 2: the settlement of
  // the lists) can need heavy: then the next advance with heavy settles it.
  let out = next
  try {
    out = advanceLiveDraft(core, next, null, nowMs).state
  } catch (error) {
    if (!isHeavyRequired(error)) throw error
  }
  return { state: out, result: act.result, changed: true }
}

// True when the human holds a full list: min(liveDraftListMax, eligible players) entries.
function holdsFullList(core: LiveDraftCore, human: LiveDraftHuman, state: LiveDraftState, round: LiveDraftRoundState): boolean {
  const eligible = eligiblePlayers(human, state, round.round, round.squad, takenIndexes(state, round.round)).length
  return (round.lists?.[human.playerId]?.length ?? 0) >= Math.min(liveDraftListMax(core.rules ?? 1), eligible)
}

// Rules 2 act: store the ranked list of the human. A list with an entry that is unknown, duplicate,
// not eligible, or too long is not valid. A not valid list keeps the old list.
function actOnList(
  core: LiveDraftCore,
  state: LiveDraftState,
  round: LiveDraftRoundState,
  human: LiveDraftHuman,
  list: readonly number[],
  nowMs: number,
): { result: LiveDraftActResult; changed: boolean } {
  const choosing = !round.chooseSettled && nowMs < round.chooseEndsAt
  if (!choosing) {
    const revealEndsAt = round.raceEndsAt ?? round.chooseEndsAt + LIVE_DRAFT_LIST_TIMING.revealMs
    return { result: nowMs < revealEndsAt ? 'reveal' : 'closed', changed: false }
  }
  if (holdingsOf(human, state, round.round).pick) return { result: 'already-picked', changed: false }
  const rejected = { result: 'not-eligible' as const, changed: false }
  if (list.length > liveDraftListMax(core.rules ?? 1)) return rejected
  const eligible = new Set(
    eligiblePlayers(human, state, round.round, round.squad, takenIndexes(state, round.round)).map((player) => player.i),
  )
  const seen = new Set<number>()
  for (const i of list) {
    if (!Number.isInteger(i) || seen.has(i) || !eligible.has(i)) return rejected
    seen.add(i)
  }

  const lists = round.lists ?? (round.lists = {})
  const previous = lists[human.playerId] ?? []
  let changed = previous.length !== list.length || previous.some((i, k) => i !== list[k])
  if (list.length) {
    lists[human.playerId] = [...list]
    round.choices[human.playerId] = list[0]
  } else {
    delete lists[human.playerId]
    delete round.choices[human.playerId]
  }
  // The choose phase ends at once when every counted human holds a full list.
  const waiting = countedHumans(core, state, round).some((entry) => !holdsFullList(core, entry, state, round))
  if (!waiting && round.chooseEndsAt !== nowMs) {
    round.chooseEndsAt = nowMs
    changed = true
  }
  return { result: 'chosen', changed }
}

function actOnRound(
  core: LiveDraftCore,
  state: LiveDraftState,
  round: LiveDraftRoundState,
  human: LiveDraftHuman,
  squadIndex: number,
  nowMs: number,
): { result: LiveDraftActResult; changed: boolean } {
  const choosing = !round.chooseSettled && nowMs < round.chooseEndsAt
  const racing = round.chooseSettled && !round.raceSettled &&
    round.raceStartsAt !== null && round.raceEndsAt !== null &&
    nowMs >= round.raceStartsAt && nowMs < round.raceEndsAt
  if (!choosing && !racing) {
    const revealing = !round.raceSettled && (!round.chooseSettled || (round.raceStartsAt !== null && nowMs < round.raceStartsAt))
    return { result: revealing ? 'reveal' : 'closed', changed: false }
  }
  const holdings = holdingsOf(human, state, round.round)
  if (holdings.pick) return { result: 'already-picked', changed: false }
  const player = round.squad?.players.find((entry) => entry.i === squadIndex)
  if (!player) return { result: 'not-eligible', changed: false }
  const taken = takenIndexes(state, round.round)
  if (taken.has(player.i)) return { result: racing ? 'taken' : 'not-eligible', changed: false }
  if (!fits(human, holdings, player)) return { result: 'not-eligible', changed: false }

  if (choosing) {
    let changed = round.choices[human.playerId] !== player.i
    round.choices[human.playerId] = player.i
    // The choose phase ends at once when every counted human holds a choice.
    const waiting = countedHumans(core, state, round).some((entry) => round.choices[entry.playerId] === undefined)
    if (!waiting && round.chooseEndsAt !== nowMs) {
      round.chooseEndsAt = nowMs
      changed = true
    }
    return { result: 'chosen', changed }
  }

  if (!pickSquadPlayer(state, human, round, player, 'race', nowMs)) return { result: 'not-eligible', changed: false }
  // The race ends at once when no counted human still needs a pick.
  if (countedHumans(core, state, round).length === 0) round.raceEndsAt = nowMs
  return { result: 'claimed', changed: true }
}

function phaseOf(
  core: LiveDraftCore,
  state: LiveDraftState,
  round: LiveDraftRoundState | null,
  nowMs: number,
): { phase: LiveDraftPhase; phaseEndsAt: number | null } {
  if (state.done) return { phase: 'done', phaseEndsAt: null }
  if (!round) return { phase: 'intro', phaseEndsAt: core.startsAt }
  if (!round.chooseSettled) return { phase: 'choose', phaseEndsAt: round.chooseEndsAt }
  if (core.rules === 2) {
    // Rules 2 have no race and no gap: the reveal ends where the next round starts.
    return { phase: 'reveal', phaseEndsAt: round.raceEndsAt ?? round.chooseEndsAt + LIVE_DRAFT_LIST_TIMING.revealMs }
  }
  const raceStartsAt = round.raceStartsAt ?? round.chooseEndsAt + LIVE_DRAFT_TIMING.revealMs
  const raceEndsAt = round.raceEndsAt ?? raceStartsAt
  if (!round.raceSettled) {
    return nowMs < raceStartsAt ? { phase: 'reveal', phaseEndsAt: raceStartsAt } : { phase: 'race', phaseEndsAt: raceEndsAt }
  }
  return { phase: 'gap', phaseEndsAt: raceEndsAt + LIVE_DRAFT_TIMING.gapMs }
}

// The view of one viewer (or of a spectator when viewerPlayerId is null). It never shows the
// choices of other humans.
export function liveDraftView(
  core: LiveDraftCore,
  state: LiveDraftState,
  viewerPlayerId: string | null,
  nowMs: number,
): LiveDraftView {
  const round = currentRound(state)
  const roundNumber = round?.round ?? 0
  const orderRound = Math.max(1, roundNumber)
  const { phase, phaseEndsAt } = phaseOf(core, state, round, nowMs)
  const names = new Map(core.humans.map((human) => [human.playerId, human.displayName]))
  const roundPicks: LiveDraftRoundPickView[] = round
    ? state.picks
      .filter((pick) => pick.round === round.round && (round.chooseSettled || pick.source === 'filler'))
      .map((pick) => ({
        playerId: pick.playerId,
        displayName: names.get(pick.playerId) ?? '',
        name: pick.name,
        overall: pick.overall,
        pos: pick.pos,
        source: pick.source,
        squadIndex: pick.squadIndex,
      }))
    : []
  const pickedIds = new Set(roundPicks.map((pick) => pick.playerId))
  const order: LiveDraftOrderEntry[] = humansByRank(core, orderRound).map((human) => ({
    playerId: human.playerId,
    displayName: human.displayName,
    rank: rankOf(core, orderRound, human.seat),
    absent: isAbsent(state, human.playerId, orderRound),
    picked: pickedIds.has(human.playerId),
  }))
  const viewer = viewerPlayerId ? core.humans.find((human) => human.playerId === viewerPlayerId) : undefined
  let me: LiveDraftMeView | null = null
  if (viewer) {
    const holdings = holdingsOf(viewer, state, roundNumber)
    const taken = round ? takenIndexes(state, round.round) : new Set<number>()
    const choice = round?.choices[viewer.playerId]
    me = {
      playerId: viewer.playerId,
      rank: rankOf(core, orderRound, viewer.seat),
      choice: choice === undefined ? null : choice,
      list: round?.lists?.[viewer.playerId] ? [...round.lists[viewer.playerId]] : choice === undefined ? [] : [choice],
      pick: round ? holdings.pick : null,
      eligible: round && !state.done
        ? eligiblePlayers(viewer, state, round.round, round.squad, taken).map((player) => player.i)
        : [],
      slots: viewer.slots.map((pos, slot) => ({ pos, pick: holdings.picks.find((pick) => pick.slot === slot) ?? null })),
      absent: isAbsent(state, viewer.playerId, orderRound),
    }
  }
  return {
    v: 1,
    rules: core.rules ?? 1,
    serverNow: nowMs,
    round: roundNumber,
    rounds: LIVE_DRAFT_ROUNDS,
    phase,
    phaseEndsAt,
    raceStartsAt: round?.raceStartsAt ?? null,
    squad: round?.squad ?? null,
    roundPicks,
    contested: round?.chooseSettled ? round.contested.map((entry) => ({ ...entry })) : [],
    order,
    me,
    done: state.done,
  }
}

// The final XI of a human in formation slot order, or null when the draft is not done.
// A slot without a pick (it should never happen) gets the reserve filler, so the XI always has 11.
export function liveDraftXI(
  core: LiveDraftCore,
  state: LiveDraftState,
  playerId: string,
): { pos: LiveDraftPos; name: string; overall: number }[] | null {
  if (!state.done) return null
  const human = core.humans.find((entry) => entry.playerId === playerId)
  if (!human) return null
  const picks = state.picks.filter((pick) => pick.playerId === playerId)
  return human.slots.map((pos, slot) => {
    const pick = picks.find((entry) => entry.slot === slot)
    return pick ? { pos, name: pick.name, overall: pick.overall } : { pos, name: RESERVE_FILLER.name, overall: RESERVE_FILLER.overall }
  })
}
