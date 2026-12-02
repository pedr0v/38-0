import type { Squad } from './types'

export const CLUB_WORLD_CUP_TOURNAMENT_SIZE = 32

export type ClubWorldCupTournament =
  | 'intercontinental-cup'
  | 'fifa-club-world-cup'
  | 'fifa-intercontinental-cup'
export type ClubWorldCupCampaignResult =
  | 'champion'
  | 'runner-up'
  | 'semifinal'
  | 'third-place'
  | 'fourth-place'
  | 'quarterfinal'
  | 'round-of-16'
  | 'group-stage'

export interface ClubWorldCupCampaign {
  tournament: ClubWorldCupTournament
  edition: number
  result: ClubWorldCupCampaignResult
  squadId: string
}

export interface MissingClubWorldCupFinalist {
  tournament: 'fifa-club-world-cup' | 'fifa-intercontinental-cup'
  edition: number
  result: 'champion' | 'runner-up'
  club: string
  reason: 'no-squad-data'
}

type Final = readonly [edition: number, championSquadId: string, runnerUpSquadId: string]

// UEFA's champion sometimes declined the old Intercontinental Cup. These rows name the clubs
// that actually played: Panathinaikos (1971), Juventus (1973), Atletico Madrid (1974),
// Borussia Monchengladbach (1977), and Malmo (1979). The cancelled 1975 and 1978 editions do
// not appear. FIFA recognizes every winner in this competition as a club world champion.
// Source: FIFA Club World Cup UAE 2018 Statistical Kit, pp. 39-41:
// https://digitalhub.fifa.com/m/2d5d33a48d2c98ce/original/mkbo3nwk4btahl9gwtwl-pdf.pdf
const INTERCONTINENTAL_FINALS: readonly Final[] = [
  [1960, '1960-real-madrid', '1960-penarol-lib'],
  [1961, '1961-penarol-lib', '1961-benfica'],
  [1962, '1962-santos-lib', '1962-benfica'],
  [1963, '1963-santos-lib', '1963-milan'],
  [1964, '1964-inter-milan', '1964-independiente-lib'],
  [1965, '1965-inter-milan', '1965-independiente-lib'],
  [1966, '1966-penarol-lib', '1966-real-madrid'],
  [1967, '1967-racing-club-lib', '1967-celtic'],
  [1968, '1968-estudiantes-de-la-plata-lib', '1968-man-united'],
  [1969, '1969-milan', '1969-estudiantes-de-la-plata-lib'],
  [1970, '1970-feyenoord', '1970-estudiantes-de-la-plata-lib'],
  [1971, '1971-nacional-lib', '1971-panathinaikos'],
  [1972, '1972-ajax', '1972-independiente-lib'],
  [1973, '1973-independiente-lib', '1973-juventus'],
  [1974, '1974-atletico-madrid', '1974-independiente-lib'],
  [1976, '1976-bayern-munich', '1976-cruzeiro-lib'],
  [1977, '1977-boca-juniors-lib', '1977-borussia-monchengladbach'],
  [1979, '1979-olimpia-lib', '1979-malmo-ff'],
  [1980, '1980-nacional-lib', '1980-nottm-forest'],
  [1981, '1981-flamengo-lib', '1981-liverpool'],
  [1982, '1982-penarol-lib', '1982-aston-villa'],
  [1983, '1983-gremio-lib', '1983-hamburg'],
  [1984, '1984-independiente-lib', '1984-liverpool'],
  [1985, '1985-juventus', '1985-argentinos-juniors-lib'],
  [1986, '1986-river-plate-lib', '1986-steaua-bucuresti'],
  [1987, '1987-porto', '1987-penarol-lib'],
  [1988, '1988-nacional-lib', '1988-psv-eindhoven'],
  [1989, '1989-milan', '1989-atletico-nacional-lib'],
  [1990, '1990-milan', '1990-olimpia-lib'],
  [1991, '1991-red-star-belgrade', '1991-colo-colo-lib'],
  [1992, '1992-sao-paulo-lib', '1992-barcelona'],
  [1993, '1993-sao-paulo-lib', '1993-milan'],
  [1994, '1994-velez-sarsfield-lib', '1994-milan'],
  [1995, '1995-ajax', '1995-gremio-lib'],
  [1996, '1996-juventus', '1996-river-plate-lib'],
  [1997, '1997-borussia-dortmund', '1997-cruzeiro-lib'],
  [1998, '1998-real-madrid', '1998-vasco-lib'],
  [1999, '1999-man-united', '1999-palmeiras-lib'],
  [2000, '2000-boca-juniors-lib', '2000-real-madrid'],
  [2001, '2001-bayern-munich', '2001-boca-juniors-lib'],
  [2002, '2002-real-madrid', '2002-olimpia-lib'],
  [2003, '2003-boca-juniors-lib', '2003-milan'],
  [2004, '2004-porto', '2004-once-caldas-lib'],
]

// Every finalist points to a real campaign squad. Any future coverage gap belongs in
// CLUB_WORLD_CUP_MISSING_FINALISTS instead of being filled with a different season or a
// fabricated roster.
// Source: FIFA tournament archive: https://www.archives.fifa.com/fifa_club_world_cup
const FIFA_CLUB_WORLD_CUP_FINALS: readonly Final[] = [
  [2000, 'clubworldcup-2000-corinthians', '2000-vasco'],
  [2005, '2005-sao-paulo-lib', '2005-liverpool'],
  [2006, '2006-internacional-lib', '2006-barcelona'],
  [2007, '2007-milan', '2007-boca-juniors-lib'],
  [2008, '2008-man-united', '2008-ldu-quito-lib'],
  [2009, '2009-barcelona', '2009-estudiantes-de-la-plata-lib'],
  [2010, '2010-inter-milan', 'clubworldcup-2010-tp-mazembe'],
  [2011, '2011-barcelona', '2011-santos-lib'],
  [2012, '2012-corinthians-lib', '2012-chelsea'],
  [2013, '2013-bayern-munich', 'clubworldcup-2013-raja-casablanca'],
  [2014, '2014-real-madrid', '2014-san-lorenzo-lib'],
  [2015, '2015-barcelona', '2015-river-plate-lib'],
  [2016, '2016-real-madrid', 'clubworldcup-2016-kashima-antlers'],
  [2017, '2017-real-madrid', '2017-gremio-lib'],
  [2018, '2018-real-madrid', 'clubworldcup-2018-al-ain'],
  [2019, '2019-liverpool', '2019-flamengo'],
  [2020, '2020-bayern-munich', 'clubworldcup-2020-tigres-uanl'],
  [2021, '2021-chelsea', '2021-palmeiras-lib'],
  [2022, '2022-real-madrid', 'clubworldcup-2022-al-hilal'],
  [2023, '2023-man-city', '2023-fluminense-lib'],
  [2025, 'clubworldcup-2025-chelsea', '2025-paris-saint-germain'],
]

const FIFA_INTERCONTINENTAL_CUP_FINALS: readonly Final[] = [
  [2024, '2024-real-madrid', 'clubworldcup-2024-pachuca'],
  [2025, '2025-paris-saint-germain', '2025-flamengo'],
]

const HISTORIC_FIFA_CLUB_WORLD_CUP_CAMPAIGNS: readonly ClubWorldCupCampaign[] = [
  { tournament: 'fifa-club-world-cup', edition: 2000, result: 'fourth-place', squadId: '2000-real-madrid' },
  { tournament: 'fifa-club-world-cup', edition: 2010, result: 'third-place', squadId: '2010-internacional-lib' },
  { tournament: 'fifa-club-world-cup', edition: 2013, result: 'third-place', squadId: '2013-atletico-mg-lib' },
  { tournament: 'fifa-club-world-cup', edition: 2016, result: 'third-place', squadId: '2016-atletico-nacional-lib' },
  { tournament: 'fifa-club-world-cup', edition: 2018, result: 'third-place', squadId: '2018-river-plate-lib' },
  { tournament: 'fifa-club-world-cup', edition: 2020, result: 'fourth-place', squadId: '2020-palmeiras-lib' },
  { tournament: 'fifa-club-world-cup', edition: 2022, result: 'third-place', squadId: '2022-flamengo-lib' },
  { tournament: 'fifa-club-world-cup', edition: 2025, result: 'quarterfinal', squadId: '2025-palmeiras-vice' },
  { tournament: 'fifa-club-world-cup', edition: 2025, result: 'round-of-16', squadId: '2025-flamengo' },
]

function finalCampaigns(tournament: ClubWorldCupTournament, finals: readonly Final[]): ClubWorldCupCampaign[] {
  return finals.flatMap(([edition, championSquadId, runnerUpSquadId]) => [
    { tournament, edition, result: 'champion', squadId: championSquadId },
    { tournament, edition, result: 'runner-up', squadId: runnerUpSquadId },
  ])
}

export const CLUB_WORLD_CUP_CAMPAIGNS: readonly ClubWorldCupCampaign[] = [
  ...finalCampaigns('intercontinental-cup', INTERCONTINENTAL_FINALS),
  ...finalCampaigns('fifa-club-world-cup', FIFA_CLUB_WORLD_CUP_FINALS),
  ...finalCampaigns('fifa-intercontinental-cup', FIFA_INTERCONTINENTAL_CUP_FINALS),
  ...HISTORIC_FIFA_CLUB_WORLD_CUP_CAMPAIGNS,
]

export const CLUB_WORLD_CUP_MISSING_FINALISTS: readonly MissingClubWorldCupFinalist[] = []

const ELIGIBLE_SQUAD_IDS = [...new Set(CLUB_WORLD_CUP_CAMPAIGNS.map((campaign) => campaign.squadId))]

export const CLUB_WORLD_CUP_SQUAD_COUNT = ELIGIBLE_SQUAD_IDS.length
export const CLUB_WORLD_CUP_PLAYER_COUNT = 2955

export function buildClubWorldCupPool(
  champions: readonly Squad[], libertadores: readonly Squad[], brasileirao: readonly Squad[],
  worldClubs: readonly Squad[],
): Squad[] {
  const available = new Map<string, Squad>()
  for (const squad of [...champions, ...libertadores, ...brasileirao, ...worldClubs]) {
    if (available.has(squad.id)) throw new Error(`Duplicate Club World Cup source squad: ${squad.id}`)
    available.set(squad.id, squad)
  }

  const missingSquadIds = ELIGIBLE_SQUAD_IDS.filter((squadId) => !available.has(squadId))
  if (missingSquadIds.length > 0) {
    throw new Error(`Club World Cup campaign squads missing from source data: ${missingSquadIds.join(', ')}`)
  }

  const pool = ELIGIBLE_SQUAD_IDS.map((squadId) => available.get(squadId)!)
  if (pool.length < CLUB_WORLD_CUP_TOURNAMENT_SIZE) {
    throw new Error('Club World Cup pool requires at least 32 eligible squads')
  }
  return pool
}
