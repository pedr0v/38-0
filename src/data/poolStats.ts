import { COPA_AMERICA_SQUAD_COUNT, COPA_AMERICA_PLAYER_COUNT } from './copaAmericaPool'
import { CLUB_WORLD_CUP_PLAYER_COUNT, CLUB_WORLD_CUP_SQUAD_COUNT } from './clubWorldCupPool'
import { SUDAMERICANA_PLAYER_COUNT, SUDAMERICANA_SQUAD_COUNT } from './sudamericanaPool'
import type { League } from './types'

// 'champions', 'bundesliga', 'seriea' and 'ligue1' count the built pools: the Champions pool takes the
// English squads and the European league champions, and each European league pool reuses Champions squads.
// 'mls' is its own chunk and nothing else. 'ligamx' and 'argentina' count the built pools too: each
// one plays the Libertadores squads of the clubs of its country (src/data/americasLeagues.ts).
// 'libertadores' counts the built pool of ENGINE_VERSION: the Libertadores chunk, the Brazilian squads
// and the Argentine league champions (`argentineLeagueChampions`, part of the argentina chunk).
type Chunk = 'brasileirao' | 'brasileirao2026' | 'cup' | 'english' | 'englishcup' | 'selecoes' | 'wc2026' | 'euro' | 'libertadores' | 'champions' | 'bundesliga' | 'seriea' | 'ligue1' | 'mls' | 'ligamx' | 'argentina' | 'argentineLeagueChampions'

export interface PoolStats {
  squads: number
  players: number
}

const CHUNK_STATS: Record<Chunk, PoolStats> = {
  brasileirao: { squads: 180, players: 4036 },
  brasileirao2026: { squads: 20, players: 518 },
  cup: { squads: 110, players: 2338 },
  english: { squads: 231, players: 5065 },
  englishcup: { squads: 57, players: 797 },
  selecoes: { squads: 101, players: 2131 },
  wc2026: { squads: 48, players: 1248 },
  euro: { squads: 124, players: 2807 },
  libertadores: { squads: 103, players: 2025 },
  champions: { squads: 444, players: 9461 },
  bundesliga: { squads: 41, players: 981 },
  seriea: { squads: 45, players: 1114 },
  ligue1: { squads: 36, players: 849 },
  mls: { squads: 43, players: 1013 },
  ligamx: { squads: 43, players: 921 },
  argentina: { squads: 68, players: 1556 },
  argentineLeagueChampions: { squads: 12, players: 311 },
}

function chunksForStats(league: League, isCup: boolean): Chunk[] {
  if (league === 'selecoes') return ['selecoes']
  if (league === 'wc2026') return ['wc2026']
  if (league === 'euro') return ['euro']
  if (league === 'brasileirao2026') return ['brasileirao2026']
  if (league === 'libertadores') return ['libertadores', 'brasileirao', 'argentineLeagueChampions']
  if (league === 'champions') return ['champions']
  if (league === 'bundesliga' || league === 'seriea' || league === 'ligue1' || league === 'mls' || league === 'ligamx' || league === 'argentina') return [league]
  if (league === 'english') return isCup ? ['english', 'englishcup'] : ['english']
  return isCup ? ['brasileirao', 'cup'] : ['brasileirao']
}

export function poolStatsFor(league: League, isCup: boolean): PoolStats {
  if (league === 'copaamerica') return { squads: COPA_AMERICA_SQUAD_COUNT, players: COPA_AMERICA_PLAYER_COUNT }
  if (league === 'clubworldcup') return { squads: CLUB_WORLD_CUP_SQUAD_COUNT, players: CLUB_WORLD_CUP_PLAYER_COUNT }
  if (league === 'sudamericana') return { squads: SUDAMERICANA_SQUAD_COUNT, players: SUDAMERICANA_PLAYER_COUNT }
  return chunksForStats(league, isCup).reduce<PoolStats>((total, chunk) => ({
    squads: total.squads + CHUNK_STATS[chunk].squads,
    players: total.players + CHUNK_STATS[chunk].players,
  }), { squads: 0, players: 0 })
}

/**
 * The whole squad collection, counted once across every pool. The pools share squads (the
 * Champions pool holds the English clubs, the Club World Cup field reuses clubs of other pools),
 * so this is not a sum of the chunks above. tests/poolStats.test.ts checks it against the data.
 */
export const SQUAD_COLLECTION = { squads: 1492, firstYear: 1916, lastYear: 2026 } as const
