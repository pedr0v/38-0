import { DOMESTIC_FIXTURES, careerFixtureConfig as fixtureConfig } from './fixtures'
export { CAREER_REGIONS, isCareerRegion, isCareerCompetition, isCareerCompetitionResults, matchesCareerCompetition } from './fixtures'
import { seasonCompetitionTable, type SeasonState } from '../engine/season'
import { competitionName, teamsFor, type League } from '../engine/sim'
import { L } from '../i18n'
import type { GameConfig } from '../screens/Home'
import type { CareerCompetition, CareerCompetitionResult, CareerDivision, CareerRegion, CareerState } from './types'

type FixtureConfig = Pick<GameConfig, 'league' | 'mode'>
type Confederation = 'europe' | 'americas'

interface RegionMeta {
  confederation: Confederation
  countryLabel: () => string
  draftPool: League
  divisions: { A: () => string; B: () => string }
  cupName: () => string
  domestic: Record<'league' | 'domesticCup', FixtureConfig>
}



const REGION_META: Record<CareerRegion, RegionMeta> = {
  brazil: {
    confederation: 'americas',
    countryLabel: () => L('Brasil', 'Brazil', 'Brasil'),
    draftPool: 'brasileirao',
    divisions: {
      A: () => L('Série A', 'Div. A', 'Div. A'),
      B: () => L('Série B', 'Div. B', 'Div. B'),
    },
    cupName: () => 'Copa do Brasil',
    domestic: DOMESTIC_FIXTURES.brazil,
  },
  spain: {
    confederation: 'europe',
    countryLabel: () => L('Espanha', 'Spain', 'España'),
    draftPool: 'champions',
    divisions: {
      A: () => L('Liga Espanhola', 'Spanish League', 'Liga Española'),
      B: () => L('2ª divisão espanhola', 'Spanish second division', 'Segunda división española'),
    },
    cupName: () => L('Taça da Espanha', 'Spanish Cup', 'Copa de España'),
    domestic: DOMESTIC_FIXTURES.spain,
  },
  england: {
    confederation: 'europe',
    countryLabel: () => L('Inglaterra', 'England', 'Inglaterra'),
    draftPool: 'english',
    divisions: {
      A: () => L('1ª divisão inglesa', 'English first division', 'Primera división inglesa'),
      B: () => L('2ª divisão inglesa', 'English second division', 'Segunda división inglesa'),
    },
    cupName: () => 'FA Cup',
    domestic: DOMESTIC_FIXTURES.england,
  },
  italy: {
    confederation: 'europe',
    countryLabel: () => L('Itália', 'Italy', 'Italia'),
    draftPool: 'seriea',
    divisions: {
      A: () => L('Liga Italiana', 'Italian League', 'Liga Italiana'),
      B: () => L('2ª divisão italiana', 'Italian second division', 'Segunda división italiana'),
    },
    cupName: () => L('Taça da Itália', 'Italian Cup', 'Copa de Italia'),
    domestic: DOMESTIC_FIXTURES.italy,
  },
  germany: {
    confederation: 'europe',
    countryLabel: () => L('Alemanha', 'Germany', 'Alemania'),
    draftPool: 'bundesliga',
    divisions: {
      A: () => L('Bundesliga', 'Bundesliga', 'Bundesliga'),
      B: () => L('2ª divisão alemã', 'German second division', 'Segunda división alemana'),
    },
    cupName: () => L('Taça da Alemanha', 'German Cup', 'Copa de Alemania'),
    domestic: DOMESTIC_FIXTURES.germany,
  },
  france: {
    confederation: 'europe',
    countryLabel: () => L('França', 'France', 'Francia'),
    draftPool: 'ligue1',
    divisions: {
      A: () => L('Ligue 1', 'Ligue 1', 'Ligue 1'),
      B: () => L('2ª divisão francesa', 'French second division', 'Segunda división francesa'),
    },
    cupName: () => L('Taça da França', 'French Cup', 'Copa de Francia'),
    domestic: DOMESTIC_FIXTURES.france,
  },
  argentina: {
    confederation: 'americas',
    countryLabel: () => L('Argentina', 'Argentina', 'Argentina'),
    draftPool: 'argentina',
    divisions: {
      A: () => L('Liga Argentina', 'Argentine League', 'Liga Argentina'),
      B: () => L('2ª divisão argentina', 'Argentine second division', 'Segunda división argentina'),
    },
    cupName: () => L('Taça da Argentina', 'Argentine Cup', 'Copa Nacional Argentina'),
    domestic: DOMESTIC_FIXTURES.argentina,
  },
  mexico: {
    confederation: 'americas',
    countryLabel: () => L('México', 'Mexico', 'México'),
    draftPool: 'ligamx',
    divisions: {
      A: () => L('Liga Mexicana', 'Mexican League', 'Liga Mexicana'),
      B: () => L('2ª divisão mexicana', 'Mexican second division', 'Segunda división mexicana'),
    },
    cupName: () => L('Taça do México', 'Mexican Cup', 'Copa Mexicana'),
    domestic: DOMESTIC_FIXTURES.mexico,
  },
  usa: {
    confederation: 'americas',
    countryLabel: () => L('Estados Unidos', 'United States', 'Estados Unidos'),
    draftPool: 'mls',
    divisions: {
      A: () => L('Liga Norte-Americana', 'North American League', 'Liga Norteamericana'),
      B: () => L('2ª divisão norte-americana', 'US second division', 'Segunda división norteamericana'),
    },
    cupName: () => L('Taça dos Estados Unidos', 'US Cup', 'Copa Estadounidense'),
    domestic: DOMESTIC_FIXTURES.usa,
  },
}



function regionMeta(region: CareerRegion = 'brazil'): RegionMeta {
  return REGION_META[region] ?? REGION_META.brazil
}

export function careerRegionLabel(region: CareerRegion = 'brazil'): string {
  return regionMeta(region).countryLabel()
}

export function careerConfederation(region: CareerRegion = 'brazil'): Confederation {
  return regionMeta(region).confederation
}

export function careerLeaguePoolFor(region: CareerRegion = 'brazil'): League {
  return regionMeta(region).draftPool
}

export function careerDivisionTeams(region: CareerRegion = 'brazil'): number {
  const { league, mode } = regionMeta(region).domestic.league
  return teamsFor(league, mode)
}


export function careerDivisionName(division: CareerDivision, region: CareerRegion = 'brazil'): string {
  return regionMeta(region).divisions[division]()
}

export function careerCompetitionName(competition: CareerCompetition, career: Pick<CareerState, 'division' | 'region'>): string {
  if (competition === 'league') return careerDivisionName(career.division, career.region)
  if (competition === 'domesticCup') return regionMeta(career.region ?? 'brazil').cupName()
  const { league, mode } = fixtureConfig(competition, career.region ?? 'brazil')
  return competitionName(league, mode)
}

/** The previous year earns entry. Each competition is played in full with the same club. */
export function careerCalendar(career: Pick<CareerState, 'region' | 'seasons'>): CareerCompetition[] {
  const entries: CareerCompetition[] = ['league', 'domesticCup']
  const latest = career.seasons.at(-1)
  if (!latest) return entries
  const won = (competition: CareerCompetition) =>
    latest.competitions?.some((result) => result.competition === competition && result.outcome === 'champion') ?? false
  const topDivision = latest.division === 'A'
  if (careerConfederation(career.region ?? 'brazil') === 'europe') {
    if ((topDivision && latest.position <= 4) || won('champions')) entries.push('champions')
    if (won('champions')) entries.push('clubworldcup')
  } else {
    if ((topDivision && latest.position <= 6) || won('domesticCup') || won('sudamericana') || won('libertadores')) {
      entries.push('libertadores')
    } else if (topDivision && latest.position <= 12) {
      entries.push('sudamericana')
    }
    if (won('libertadores')) entries.push('clubworldcup')
  }
  return entries
}

export function careerGameConfig(
  career: CareerState,
  seed: number,
  competition: CareerCompetition = 'league',
  results: CareerCompetitionResult[] = [],
): GameConfig {
  return {
    ...fixtureConfig(competition, career.region ?? 'brazil'),
    formationId: career.tactics.formationId,
    style: career.tactics.style,
    teamName: career.clubName,
    encyclopedia: false,
    manager: true,
    stars: false,
    seed,
    careerId: career.id,
    careerCompetition: competition,
    careerResults: results,
  }
}

export function careerCompetitionResult(competition: CareerCompetition, season: SeasonState): CareerCompetitionResult | null {
  if (season.phase !== 'champion' && season.phase !== 'eliminated' && season.phase !== 'failed') return null
  const result = { competition, outcome: season.phase, matches: season.history.length }
  if (competition !== 'league') return result
  const position = seasonCompetitionTable(season, 'league').findIndex((row) => row.team === season.userIndex) + 1
  return position > 0 ? { ...result, position } : null
}
