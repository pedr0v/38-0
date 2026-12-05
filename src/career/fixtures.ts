import type { GameConfig } from '../screens/Home'
import type { CareerCompetition, CareerCompetitionResult, CareerRegion } from './types'

type FixtureConfig = Pick<GameConfig, 'league' | 'mode'>

export const CAREER_REGIONS = [
  'brazil',
  'spain',
  'england',
  'italy',
  'germany',
  'france',
  'argentina',
  'mexico',
  'usa',
] as const satisfies readonly CareerRegion[]

export const DOMESTIC_FIXTURES = {
  brazil: {
      league: { league: 'brasileirao', mode: 'roundRobin' },
      domesticCup: { league: 'brasileirao', mode: 'copadobrasil' },
    },
  spain: {
      league: { league: 'champions', mode: 'roundRobin' },
      domesticCup: { league: 'champions', mode: 'copadobrasil' },
    },
  england: {
      league: { league: 'english', mode: 'roundRobin' },
      domesticCup: { league: 'english', mode: 'facup' },
    },
  italy: {
      league: { league: 'seriea', mode: 'roundRobin' },
      domesticCup: { league: 'seriea', mode: 'euro' },
    },
  germany: {
      league: { league: 'bundesliga', mode: 'roundRobin' },
      domesticCup: { league: 'bundesliga', mode: 'euro' },
    },
  france: {
      league: { league: 'ligue1', mode: 'roundRobin' },
      domesticCup: { league: 'ligue1', mode: 'euro' },
    },
  argentina: {
      league: { league: 'argentina', mode: 'knockout2002' },
      domesticCup: { league: 'argentina', mode: 'copaamerica' },
    },
  mexico: {
      league: { league: 'ligamx', mode: 'knockout2002' },
      domesticCup: { league: 'ligamx', mode: 'copaamerica' },
    },
  usa: {
      league: { league: 'mls', mode: 'knockout2002' },
      domesticCup: { league: 'mls', mode: 'copaamerica' },
    },
} as const satisfies Record<CareerRegion, Record<'league' | 'domesticCup', FixtureConfig>>

const INTERNATIONAL = {
  sudamericana: { league: 'sudamericana', mode: 'sudamericana' },
  libertadores: { league: 'libertadores', mode: 'libertadores' },
  champions: { league: 'champions', mode: 'champions' },
  clubworldcup: { league: 'clubworldcup', mode: 'clubworldcup' },
} as const satisfies Record<Exclude<CareerCompetition, 'league' | 'domesticCup'>, FixtureConfig>

export function careerFixtureConfig(competition: CareerCompetition, region: CareerRegion): FixtureConfig {
  return competition === 'league' || competition === 'domesticCup'
    ? DOMESTIC_FIXTURES[region][competition]
    : INTERNATIONAL[competition]
}

export function isCareerCompetition(value: unknown): value is CareerCompetition {
  return value === 'league' || value === 'domesticCup' ||
    (typeof value === 'string' && Object.hasOwn(INTERNATIONAL, value))
}

export function isCareerCompetitionResults(value: unknown): value is CareerCompetitionResult[] {
  if (!Array.isArray(value) || value.length > 4) return false
  const seen = new Set<CareerCompetition>()
  return value.every((result, index) => {
    if (!result || typeof result !== 'object' || !isCareerCompetition(result.competition) ||
        seen.has(result.competition) ||
        (index === 0 ? result.competition !== 'league' : index === 1 && result.competition !== 'domesticCup') ||
        (result.outcome !== 'champion' && result.outcome !== 'eliminated' && result.outcome !== 'failed') ||
        !Number.isInteger(result.matches) || result.matches < 1 || result.matches > 38) return false
    seen.add(result.competition)
    return result.competition === 'league'
      ? Number.isInteger(result.position) && result.position >= 1 && result.position <= 30
      : result.position === undefined
  })
}

export function matchesCareerCompetition(competition: CareerCompetition, league: unknown, mode: unknown): boolean {
  return CAREER_REGIONS.some((region) => {
    const fixture = careerFixtureConfig(competition, region)
    return fixture.league === league && fixture.mode === mode
  })
}

export function isCareerRegion(value: unknown): value is CareerRegion {
  return typeof value === 'string' && Object.hasOwn(DOMESTIC_FIXTURES, value)
}
