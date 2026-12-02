import { leagueFirstEngineVersion } from '../supabase/functions/_shared/competitionLaunch'
import { leagueIsLive } from './competitionLaunch'
import type { League, Mode } from './engine/sim'
import { L } from './i18n'

export type SoloCompetitionId =
  | 'brasileirao'
  | 'libertadores'
  | 'sul-americana'
  | 'premier-league'
  | 'bundesliga'
  | 'serie-a'
  | 'ligue-1'
  | 'mls'
  | 'liga-mx'
  | 'argentina'
  | 'copa-do-mundo'
  | 'copa-do-brasil'
  | 'fa-cup'
  | 'champions-league'
  | 'copa-america'
  | 'mundial-de-clubes'
  | 'eurocopa'
  | 'temporada-brasileira'
  | 'temporada-inglesa'

export interface SoloCompetition {
  id: SoloCompetitionId
  /** The pool and the format of the card. The Home keeps the era and format the player chose. */
  league: League
  mode: Mode
  /** The card carries the NOVO badge (in soloCompetitions(): while no newer competition is on offer). */
  isNew: boolean
  name: string
  description: string
}

/**
 * Every competition that the Home offers for solo play now, in the order of the "Jogar sozinho"
 * grid. The Home builds its cards from this list and the menu counts it, so the two never drift.
 * A competition before its date, or one this store binary does not declare, is not in the list
 * (src/competitionLaunch.ts).
 *
 * NOVO marks the newest competitions on offer. Once the competitions of a later engine version are
 * in the list (season 7: on the website from its date, in the store binary that declares them from
 * the first launch), the cards that carried the badge before them give it up, so the grid shows as
 * many badges as the release has new competitions.
 */
export function soloCompetitions(): SoloCompetition[] {
  const offered = everySoloCompetition().filter((entry) => leagueIsLive(entry.league))
  const newest = Math.max(0, ...offered.filter((entry) => entry.isNew).map((entry) => leagueFirstEngineVersion(entry.league)))
  return offered.map((entry) => (entry.isNew && leagueFirstEngineVersion(entry.league) < newest ? { ...entry, isNew: false } : entry))
}

/** Every solo competition of this build, live or not. `isNew` here is the badge a card is born with. */
export function everySoloCompetition(): SoloCompetition[] {
  return [
    {
      id: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', isNew: false,
      name: L('Brasileirão', 'Brasileirão', 'Brasileirão'),
      description: L('2026 ou Clássico · 3 formatos', '2026 or Classic · 3 formats', '2026 o Clásico · 3 formatos'),
    },
    {
      id: 'libertadores', league: 'libertadores', mode: 'libertadores', isNew: false,
      name: L('Libertadores', 'Libertadores', 'Libertadores'),
      description: L('os maiores campeões da América', 'the greatest champions of the Americas', 'los mayores campeones de América'),
    },
    {
      id: 'sul-americana', league: 'sudamericana', mode: 'sudamericana', isNew: true,
      name: L('Copa Sul-Americana', 'Copa Sudamericana', 'Copa Sudamericana'),
      description: L('32 clubes, grupos + repescagem', '32 clubs, groups + play-off', '32 clubes, grupos + repechaje'),
    },
    {
      id: 'premier-league', league: 'english', mode: 'roundRobin', isNew: false,
      name: L('Premier League', 'Premier League', 'Premier League'),
      description: L('liga inglesa, turno e returno', 'English league, home and away', 'liga inglesa, ida y vuelta'),
    },
    {
      id: 'bundesliga', league: 'bundesliga', mode: 'roundRobin', isNew: true,
      name: L('Bundesliga', 'Bundesliga', 'Bundesliga'),
      description: L('liga alemã, 18 clubes', 'German league, 18 clubs', 'liga alemana, 18 clubes'),
    },
    {
      id: 'serie-a', league: 'seriea', mode: 'roundRobin', isNew: true,
      name: L('Serie A', 'Serie A', 'Serie A'),
      description: L('liga italiana, 20 clubes', 'Italian league, 20 clubs', 'liga italiana, 20 clubes'),
    },
    {
      id: 'ligue-1', league: 'ligue1', mode: 'roundRobin', isNew: true,
      name: L('Ligue 1', 'Ligue 1', 'Ligue 1'),
      description: L('liga francesa, 18 clubes', 'French league, 18 clubs', 'liga francesa, 18 clubes'),
    },
    {
      id: 'mls', league: 'mls', mode: 'knockout2002', isNew: true,
      name: L('MLS', 'MLS', 'MLS'),
      description: L('liga norte-americana, 30 clubes e mata-mata', 'North American league, 30 clubs and play-offs', 'liga norteamericana, 30 clubes y eliminatorias'),
    },
    {
      id: 'liga-mx', league: 'ligamx', mode: 'knockout2002', isNew: true,
      name: L('Liga MX', 'Liga MX', 'Liga MX'),
      description: L('liga mexicana, 18 clubes e liguilla', 'Mexican league, 18 clubs and play-offs', 'liga mexicana, 18 clubes y liguilla'),
    },
    {
      id: 'argentina', league: 'argentina', mode: 'knockout2002', isNew: true,
      name: L('Campeonato Argentino', 'Argentine League', 'Campeonato Argentino'),
      description: L('liga argentina, 30 clubes em duas zonas', 'Argentine league, 30 clubs in two zones', 'liga argentina, 30 clubes en dos zonas'),
    },
    {
      id: 'copa-do-mundo', league: 'selecoes', mode: 'worldcup', isNew: false,
      name: L('Copa do Mundo', 'World Cup', 'Copa del Mundo'),
      description: L('Clássica ou 2026', 'Classic or 2026', 'Clásica o 2026'),
    },
    {
      id: 'copa-do-brasil', league: 'brasileirao', mode: 'copadobrasil', isNew: false,
      name: L('Copa do Brasil', 'Copa do Brasil', 'Copa do Brasil'),
      description: L('mata-mata, formato 2026', 'knockout, 2026 format', 'eliminatoria, formato 2026'),
    },
    {
      id: 'fa-cup', league: 'english', mode: 'facup', isNew: false,
      name: L('FA Cup', 'FA Cup', 'FA Cup'),
      description: L('a copa mais antiga do mundo', 'the oldest cup in the world', 'la copa más antigua del mundo'),
    },
    {
      id: 'champions-league', league: 'champions', mode: 'champions', isNew: false,
      name: L('Champions League', 'Champions League', 'Champions League'),
      description: L('36 clubes, fase de liga', '36 clubs, league phase', '36 clubes, fase de liga'),
    },
    {
      id: 'copa-america', league: 'copaamerica', mode: 'copaamerica', isNew: true,
      name: L('Copa América', 'Copa América', 'Copa América'),
      description: L('16 seleções, 4 grupos + mata-mata', '16 teams, four groups + knockouts', '16 selecciones, 4 grupos + eliminatorias'),
    },
    {
      id: 'mundial-de-clubes', league: 'clubworldcup', mode: 'clubworldcup', isNew: true,
      name: L('Copa do Mundo de Clubes', 'Club World Cup', 'Copa Mundial de Clubes'),
      description: L('32 clubes, 8 grupos + mata-mata', '32 clubs, eight groups + knockouts', '32 clubes, 8 grupos + eliminatorias'),
    },
    {
      id: 'eurocopa', league: 'euro', mode: 'euro', isNew: true,
      name: L('Eurocopa', 'UEFA Euro', 'Eurocopa'),
      description: L('24 seleções, 6 grupos + mata-mata', '24 teams, six groups + knockouts', '24 selecciones, 6 grupos + eliminatorias'),
    },
    {
      id: 'temporada-brasileira', league: 'brasileirao', mode: 'season', isNew: false,
      name: L('Temporada Brasileira', 'Brazilian Season', 'Temporada Brasileña'),
      description: L('liga + copa no mesmo save', 'league + cups in one save', 'liga + copas en una partida'),
    },
    {
      id: 'temporada-inglesa', league: 'english', mode: 'season', isNew: false,
      name: L('Temporada Inglesa', 'English Season', 'Temporada Inglesa'),
      description: L('liga + copas no mesmo save', 'league + cups in one save', 'liga + copas en una partida'),
    },
  ]
}
