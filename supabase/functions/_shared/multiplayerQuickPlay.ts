// "Jogar agora": one queue for every player, with no competition to choose.
//
// The server opens one public lobby at a time and seats every entrant in it, like the Weekend
// League queue. The competition of a new lobby comes from a rotation by time: the slot of the
// moment it opens. The request has no say in it, and leaving and entering again lands in the same
// open lobby, so nobody picks the competition. A lobby keeps the competition it opened with.
//
// Every launched competition a room plays is in the rotation (product direction of 30/11): the six
// any account creates, the ones only a member creates (Champions League, Libertadores, Euro, Copa
// América, Mundial de Clubes, Brasileirão 2026) and the ones of the season's create lock
// (multiplayerCreateLock.ts: the league rooms of Europe and of the Americas, the Copa
// Sudamericana). The member list and the create lock are rules of a room someone creates
// (create_room); a lobby of the queue has no creator, so the queue opens it whatever the tier of
// the entrant, and anyone takes a seat in it. Not in the rotation: the Weekend League, which is an
// event with a queue of its own, and a competition that has not launched (quickPlayRotation).
// Popular competitions appear more often: Copa Clássica and Brasileirão hold most of the custom
// rooms (plan of 18/11, section 1.10).
//
// Patrono priority: the last QUICK_PLAY_PATRON_SEATS seats of a lobby are held for a Patrono. When
// the other seats are taken, the next entrant without Patrono opens the next lobby, and a Patrono
// still enters the one that starts first. Nothing here changes points or results.
//
// The queue opens with engine v8, at the start of season 7, by itself and with no deploy: until
// then the server refuses enter_quick and sends no queue status (multiplayerQuickPlayLaunch.ts).
// Every multiplayer-room answer says when it opens (`quickPlayStartsAt`), and a client offers the
// queue only after an answer that says so (src/quickPlayLaunch.ts): a server without the queue says
// nothing, so its clients show nothing.
//
// Imports only tables with no dependency of their own, with the .ts extension: the client (src/)
// and the Workers read this module, like multiplayerDaily.
import { leaguePlaysOnEngineVersion } from './competitionLaunch.ts'
import type { Competition } from './multiplayerResultRows.ts'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig } from './multiplayerRoomCreate.ts'

// Version 2: the rotation holds every launched competition (version 1: QUICK_PLAY_V1_COMPETITIONS).
export const QUICK_PLAY_VERSION = 2
export const QUICK_PLAY_SLOT_MS = 20 * 60 * 1000
export const QUICK_PLAY_PATRON_SEATS = 2
// The first engine version with the queue: it opens when this version goes live (season 7).
export const QUICK_PLAY_FIRST_ENGINE_VERSION = 8
// Lobbies the queue reads at a time, newest first, and how many lobbies nobody is in any more an
// entrant tries before it opens the next one.
export const QUICK_PLAY_LOBBY_READ_LIMIT = 60
export const QUICK_PLAY_EMPTY_LOBBY_TRIES = 3
// How long a new lobby with nobody in it counts as being opened: the entrant that inserted it takes
// its seat right after the insert, and until then no other entrant's join closes it as empty.
export const QUICK_PLAY_LOBBY_OPENING_MS = 10_000

/** A competition the queue plays: every room competition but the Weekend League (an event). */
export type QuickPlayCompetition = Exclude<Competition, 'weekend'>

// Each slot of the rotation, in order. The list repeats from the epoch of the slots: 21 slots of
// 20 minutes, 7 hours. Every competition has one slot; Brasileirão and Copa Clássica have two,
// half a list apart. A new room competition gets its slot here (tests/multiplayer-quick-play.test.ts
// fails while one is missing), and plays from the engine version of its league on.
export const QUICK_PLAY_ROTATION: readonly QuickPlayCompetition[] = [
  'brasileirao',
  'champions',
  'worldcup2026',
  'english',
  'libertadores',
  'worldcup',
  'bundesliga',
  'brasileirao_knockout',
  'euro',
  'argentina',
  'brasileirao',
  'seriea',
  'copadobrasil',
  'clubworldcup',
  'mls',
  'worldcup',
  'sudamericana',
  'ligue1',
  'brasileirao2026',
  'copaamerica',
  'ligamx',
]

// The rotation of version 1, the only competitions the mark of a room had before version 2.
// roomQuickPlay of a client of that version accepts a mark only with one of them.
export const QUICK_PLAY_V1_COMPETITIONS: readonly QuickPlayCompetition[] = [
  'brasileirao',
  'worldcup',
  'english',
  'brasileirao_knockout',
  'worldcup2026',
  'copadobrasil',
]

// Seats of a room of each competition: the one size of the rooms someone creates
// (MULTIPLAYER_ROOM_SIZES in ./multiplayerRoomCreate.ts, the table of createRoom).
export const QUICK_PLAY_CAPACITY: Readonly<Record<QuickPlayCompetition, number>> = Object.fromEntries(
  [...new Set(QUICK_PLAY_ROTATION)].map((competition) => [competition, MULTIPLAYER_ROOM_SIZES[competition][0]]),
) as Record<QuickPlayCompetition, number>

export interface QuickPlaySlot {
  competition: QuickPlayCompetition
  capacity: number
  /** The key the room stores (settings.quickPlay.key): one per slot. */
  key: string
  startsAt: number
  endsAt: number
  next: QuickPlayCompetition
}

export interface QuickPlaySettings {
  key: string
  version: number
  /**
   * NOT the competition of the room: that is the room's own `competition` (quickPlayRoomCompetition).
   * A client of version 1 accepts the mark only when this is one of its six competitions, and reads
   * nothing else from it, so the mark carries the room's competition when it is one of them and the
   * first of them otherwise (quickPlayMarkCompetition). Without it such a client would take a queue
   * room of a newer competition for a room with a host.
   */
  competition: QuickPlayCompetition
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor
}

export function isQuickPlayCompetition(value: unknown): value is QuickPlayCompetition {
  return typeof value === 'string' && (QUICK_PLAY_ROTATION as readonly string[]).includes(value)
}

/**
 * The slots of the rotation while `engineVersion` is the version live: the list without the
 * competitions whose league no version up to it plays (./competitionLaunch.ts), in the same order.
 * A competition listed ahead of its launch is skipped until its engine version is live, and then
 * enters by itself. Without a version: the whole list.
 */
export function quickPlayRotation(engineVersion: number = Number.POSITIVE_INFINITY): readonly QuickPlayCompetition[] {
  const launched = QUICK_PLAY_ROTATION.filter((competition) => leaguePlaysOnEngineVersion(multiplayerCompetitionConfig(competition).league, engineVersion))
  // Never empty: the queue itself opens with QUICK_PLAY_FIRST_ENGINE_VERSION, and the six
  // competitions of version 1 play on every version.
  return launched.length > 0 ? launched : QUICK_PLAY_V1_COMPETITIONS
}

/**
 * The rotation slot of a moment: the competition a lobby opened now plays. The server passes the
 * engine version live now, which leaves out what has not launched (quickPlayRotation).
 */
export function quickPlaySlot(nowMs = Date.now(), engineVersion: number = Number.POSITIVE_INFINITY): QuickPlaySlot {
  const rotation = quickPlayRotation(engineVersion)
  const index = Math.floor(nowMs / QUICK_PLAY_SLOT_MS)
  const competition = rotation[positiveModulo(index, rotation.length)]
  const startsAt = index * QUICK_PLAY_SLOT_MS
  return {
    competition,
    capacity: QUICK_PLAY_CAPACITY[competition],
    key: `quick:${new Date(startsAt).toISOString()}`,
    startsAt,
    endsAt: startsAt + QUICK_PLAY_SLOT_MS,
    next: rotation[positiveModulo(index + 1, rotation.length)],
  }
}

/** What the mark of a room of this competition carries as `competition` (QuickPlaySettings). */
export function quickPlayMarkCompetition(competition: QuickPlayCompetition): QuickPlayCompetition {
  return QUICK_PLAY_V1_COMPETITIONS.includes(competition) ? competition : QUICK_PLAY_V1_COMPETITIONS[0]
}

/** The settings a lobby of this slot stores. */
export function quickPlaySettings(slot: QuickPlaySlot): QuickPlaySettings {
  return { key: slot.key, version: QUICK_PLAY_VERSION, competition: quickPlayMarkCompetition(slot.competition) }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** The quick-play mark of a room, or null for any other room. Reads only what the server stored. */
export function roomQuickPlay(room: { settings?: unknown } | null | undefined): QuickPlaySettings | null {
  const quick = record(record(room?.settings).quickPlay)
  const key = typeof quick.key === 'string' && quick.key.startsWith('quick:') ? quick.key : null
  if (!key || !isQuickPlayCompetition(quick.competition)) return null
  return { key, version: typeof quick.version === 'number' ? quick.version : QUICK_PLAY_VERSION, competition: quick.competition }
}

export function isQuickPlayRoom(room: { settings?: unknown } | null | undefined): boolean {
  return roomQuickPlay(room) !== null
}

/**
 * The competition a quick room plays: its own `competition`, the one it opened with and keeps to
 * the end. Null for a room that is not of the queue, and for a row read without its competition.
 */
export function quickPlayRoomCompetition(room: { competition?: unknown; settings?: unknown } | null | undefined): QuickPlayCompetition | null {
  return roomQuickPlay(room) !== null && isQuickPlayCompetition(room?.competition) ? room.competition : null
}

/**
 * Humans a quick-play lobby takes from an entrant. A Patrono takes every seat; anyone else stops
 * QUICK_PLAY_PATRON_SEATS before the end. Never below the 2 humans a room needs to start.
 */
export function quickPlaySeatLimit(capacity: number, isPatron: boolean): number {
  if (isPatron) return capacity
  return Math.max(2, capacity - QUICK_PLAY_PATRON_SEATS)
}

export function quickPlayHasSeatFor(humans: number, capacity: number, isPatron: boolean): boolean {
  return humans < quickPlaySeatLimit(capacity, isPatron)
}

/**
 * Whether the seat a claim gave an entrant is one of the seats held for a Patrono. A lobby gives
 * its lowest free seat, one claim at a time (claim_multiplayer_room_seat, 0075): a seat past the
 * entrant's limit means every seat up to the limit was taken at the moment of the claim, whatever
 * count the entrant read before it. Entrants that read the same count together are told apart here.
 */
export function quickPlaySeatIsHeld(slotNumber: number, capacity: number, isPatron: boolean): boolean {
  return slotNumber > quickPlaySeatLimit(capacity, isPatron)
}

/**
 * When the queue opens, for a build whose newest engine is `engineVersion`, live from
 * `engineStartsAtMs`. A build past QUICK_PLAY_FIRST_ENGINE_VERSION has it open since ever (0).
 */
export function quickPlayOpensAtMs(engineVersion: number, engineStartsAtMs: number): number {
  return engineVersion > QUICK_PLAY_FIRST_ENGINE_VERSION ? 0 : engineStartsAtMs
}

/** An open lobby of the queue, as the server counts it: who sits in it and who is still there. */
export interface QuickPlayLobby {
  createdAt: string
  capacity: number
  /** Humans seated (not left), present or not. */
  humans: number
  /** Humans seen since the presence cutoff: the ones a reconciliation of the lobby keeps. */
  present: number
}

/**
 * The lobbies an entrant tries, in order. The queue is one line, so everyone must land in the same
 * lobby: the one with people in it. First the live lobbies (someone is present) that have a seat for
 * the entrant, fullest first and then oldest, so the lobby closest to starting fills up; a lobby
 * nobody is in any more never comes before one with people. Then the lobbies nobody is present in,
 * newest first (a lone player whose phone slept is found again), at most
 * QUICK_PLAY_EMPTY_LOBBY_TRIES of them: a pile of abandoned lobbies costs a bounded number of joins
 * before the next lobby opens.
 */
export function quickPlayLobbyOrder<T extends QuickPlayLobby>(lobbies: readonly T[], isPatron: boolean): T[] {
  const byAge = (left: T, right: T) => left.createdAt.localeCompare(right.createdAt)
  const live = lobbies
    .filter((lobby) => lobby.present > 0 && quickPlayHasSeatFor(lobby.present, lobby.capacity, isPatron))
    .sort((left, right) => right.present - left.present || byAge(left, right))
  const empty = lobbies
    .filter((lobby) => lobby.present === 0)
    .sort((left, right) => byAge(right, left))
    .slice(0, QUICK_PLAY_EMPTY_LOBBY_TRIES)
  return [...live, ...empty]
}

/** The lobby the button shows as forming: the fullest live one, then the oldest. Null when none is live. */
export function quickPlayFormingLobby<T extends QuickPlayLobby>(lobbies: readonly T[]): T | null {
  return lobbies
    .filter((lobby) => lobby.present > 0)
    .sort((left, right) => right.present - left.present || left.createdAt.localeCompare(right.createdAt))[0] ?? null
}
