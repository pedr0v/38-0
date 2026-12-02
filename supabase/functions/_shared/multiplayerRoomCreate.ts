// The rules of a new multiplayer room that both runtimes apply when they create one: the legacy
// Edge Function (multiplayer-room createRoom) and the create route of the Durable Object rooms
// (workers/mp-api/src/roomCreate.ts, Phase 3 of issue #1). One table each, so a room of either
// runtime has the same sizes, league, format and host rule.
//
// No imports but types: the Edge Functions (Deno) and the Workers read this module.
import type { Competition } from './multiplayerResultRows.ts'

/** The capacities a room of each competition may have (the client's MULTIPLAYER_ROOM_SIZES). */
export const MULTIPLAYER_ROOM_SIZES: Readonly<Record<Competition, readonly number[]>> = {
  weekend: [32],
  worldcup: [48],
  worldcup2026: [48],
  brasileirao: [20],
  brasileirao_knockout: [26],
  copadobrasil: [64],
  brasileirao2026: [20],
  english: [20],
  bundesliga: [18],
  seriea: [20],
  ligue1: [18],
  ligamx: [18],
  argentina: [30],
  mls: [30],
  champions: [36],
  libertadores: [32],
  euro: [24],
  copaamerica: [16],
  clubworldcup: [32],
  sudamericana: [32],
}

/** The letters of a room code: no 0/O, 1/I. */
export const MULTIPLAYER_ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function multiplayerRoomSizeAllowed(competition: Competition, capacity: number): boolean {
  return MULTIPLAYER_ROOM_SIZES[competition].includes(capacity)
}

/** The league and the format a room of this competition stores. */
export function multiplayerCompetitionConfig(competition: Competition): { league: string; mode: string } {
  if (competition === 'worldcup') return { league: 'selecoes', mode: 'worldcup' }
  if (competition === 'worldcup2026') return { league: 'wc2026', mode: 'worldcup' }
  if (competition === 'brasileirao_knockout') return { league: 'brasileirao', mode: 'knockout2002' }
  if (competition === 'copadobrasil') return { league: 'brasileirao', mode: 'copadobrasil' }
  if (competition === 'brasileirao2026') return { league: 'brasileirao2026', mode: 'roundRobin' }
  if (competition === 'english') return { league: 'english', mode: 'roundRobin' }
  if (competition === 'bundesliga') return { league: 'bundesliga', mode: 'roundRobin' }
  if (competition === 'seriea') return { league: 'seriea', mode: 'roundRobin' }
  if (competition === 'ligue1') return { league: 'ligue1', mode: 'roundRobin' }
  if (competition === 'ligamx') return { league: 'ligamx', mode: 'knockout2002' }
  if (competition === 'argentina') return { league: 'argentina', mode: 'knockout2002' }
  if (competition === 'mls') return { league: 'mls', mode: 'knockout2002' }
  if (competition === 'champions') return { league: 'champions', mode: 'champions' }
  if (competition === 'libertadores') return { league: 'libertadores', mode: 'libertadores' }
  if (competition === 'euro') return { league: 'euro', mode: 'euro' }
  if (competition === 'copaamerica') return { league: 'copaamerica', mode: 'copaamerica' }
  if (competition === 'clubworldcup') return { league: 'clubworldcup', mode: 'clubworldcup' }
  if (competition === 'sudamericana') return { league: 'sudamericana', mode: 'sudamericana' }
  return { league: 'brasileirao', mode: 'roundRobin' }
}

// The competitions only a member hosts (a custom room; an Arena room has no host). On top of this
// rule, the launch lock of a season (multiplayerCreateLock.ts) may ask for a higher tier.
const MEMBER_HOSTED_COMPETITIONS: ReadonlySet<Competition> = new Set<Competition>([
  'champions',
  'brasileirao2026',
  'libertadores',
  'euro',
  'copaamerica',
  'clubworldcup',
  'sudamericana',
])

export function multiplayerHostNeedsMember(competition: Competition): boolean {
  return MEMBER_HOSTED_COMPETITIONS.has(competition)
}
