import type { League, Mode } from './engine/sim'

// Runtime catalogue of every league and format, for code that has to validate untrusted input
// (saved campaigns, menu prefs). Both records are keyed by the union types, so adding a League or a
// Mode without classifying it here is a compile error instead of a silently rejected save.
//
// This file stays OUTSIDE src/engine on purpose: the engine bundle's module graph feeds
// ENGINE_FINGERPRINT, and a client-side classification must not force a coordinated function
// deploy. tests/group-stage-save.test.ts pins GROUP_STAGE against createSeason, so the two cannot
// drift.
const LEAGUE_CATALOGUE: Record<League, true> = {
  brasileirao: true,
  brasileirao2026: true,
  english: true,
  selecoes: true,
  wc2026: true,
  euro: true,
  libertadores: true,
  champions: true,
  copaamerica: true,
  clubworldcup: true,
  bundesliga: true,
  seriea: true,
  ligue1: true,
  mls: true,
  ligamx: true,
  argentina: true,
  sudamericana: true,
}

// Formats whose first phase ('league') is a seeded group stage: `season.groups` holds the matchday,
// `season.fixtures` stays empty and `season.round` stays 0 until the knockouts.
const GROUP_STAGE: Record<Mode, boolean> = {
  knockout2002: false,
  roundRobin: false,
  copadobrasil: false,
  facup: false,
  worldcup: true,
  euro: true,
  copaamerica: true,
  clubworldcup: true,
  libertadores: true,
  sudamericana: true,
  season: false,
  champions: false,
}

export const ALL_LEAGUES: readonly League[] = Object.keys(LEAGUE_CATALOGUE) as League[]

export function isKnownLeague(value: unknown): value is League {
  return typeof value === 'string' && Object.hasOwn(LEAGUE_CATALOGUE, value)
}

export function usesGroupStage(mode: Mode): boolean {
  return GROUP_STAGE[mode]
}
