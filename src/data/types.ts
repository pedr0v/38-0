// Positions in the Brazilian convention (GOL=GK, LD/LE=full-backs, ZAG=CB,
// VOL=defensive mid, MEI=attacking mid, PD/PE=wingers, CA=striker).
export type Pos =
  | 'GOL'
  | 'LD'
  | 'ZAG'
  | 'LE'
  | 'VOL'
  | 'MEI'
  | 'PD'
  | 'PE'
  | 'CA'

// Value types mirror the squad JSON data files and stay in Portuguese.
export type Role = 'titular' | 'rodizio' | 'reserva'
export type NationalTeamStatus = 'nenhum' | 'convocado' | 'titular'

export interface PlayerFacts {
  role: Role
  bolaDeOuro?: boolean // Bola de Ouro (best player of the season)
  bolaDePrata?: boolean // Bola de Prata (team of the season)
  artilheiro?: boolean // league top scorer
  selecao?: NationalTeamStatus // national-team status
  legado?: LocalizedText // one-line legacy blurb (localized for the World Cup pools)
}

export interface Player {
  name: string
  pos: Pos[]
  overall: number
  facts: PlayerFacts
}

// Text shown to the player: either a plain string (single language, legacy) or a translation map.
// Read it through tr() in i18n, which picks the current language and falls back gracefully.
export type LocalizedText = string | { pt: string; en: string; es: string }

// 'guest' = cult squads invited into the pool without a title (e.g. Avaí 2009).
// 'league'/'facup' = English football: top-flight/European champions and FA Cup winners.
// 'serieb'/'seriec'/'seried' = lower-division Brazilian sides — Copa do Brasil fodder only.
// 'championship'/'leagueone'/'leaguetwo'/'nonleague' = lower-division English sides — FA Cup fodder.
// 'wcwinner'/'wcrunnerup'/'wcicon'/'wcdarkhorse' = historical national sides (Classic World Cup).
// 'wc2026' = the 48 national teams of the 2026 World Cup.
// 'eurowinner'/'eurorunnerup'/'euroicon' = historical European Championship sides.
// 'champions'/'championsrunnerup'/'europaleague'/'euroguest' = European club nights pool.
export type TitleType =
  | 'brasileirao' | 'libertadores' | 'vice' | 'guest'
  | 'league' | 'facup'
  | 'copadobrasil' | 'serieb' | 'seriec' | 'seried'
  | 'championship' | 'leagueone' | 'leaguetwo' | 'nonleague'
  | 'wcwinner' | 'wcrunnerup' | 'wcicon' | 'wcdarkhorse' | 'wc2026'
  | 'copaamericawinner' | 'copaamericarunnerup' | 'copaamericaicon'
  | 'eurowinner' | 'eurorunnerup' | 'euroicon' | 'europarticipant'
  | 'champions' | 'championsrunnerup' | 'europaleague' | 'euroguest'

// Which competition pool a squad belongs to. Older Brazilian files omit it (default).
// 'selecoes' = historical national teams (Classic World Cup); 'wc2026' = the 2026 field.
// 'brasileirao2026' = the verified current-club Brasileirão 2026 pool.
// 'bundesliga'/'seriea'/'ligue1' = champions and runners-up of the German, Italian and French leagues.
// 'mls' = the MLS Cup finalists.
// 'ligamx'/'argentina' = champions and runners-up of the Mexican and Argentine leagues.
// 'sudamericana' = the Copa Sudamericana finalists (src/data/sudamericanaPool.ts).
export type League = 'brasileirao' | 'brasileirao2026' | 'english' | 'selecoes' | 'wc2026' | 'euro' | 'libertadores' | 'champions' | 'copaamerica' | 'clubworldcup' | 'bundesliga' | 'seriea' | 'ligue1' | 'mls' | 'ligamx' | 'argentina' | 'sudamericana'

export interface Squad {
  id: string
  year: number
  club: string
  shortName: string
  title: LocalizedText
  titleType: TitleType
  league?: League // undefined = 'brasileirao' (the original pool)
  cupOnly?: boolean // true = only draftable in cup modes (Copa do Brasil), not the league
  colors: { primary: string; secondary: string }
  curiosity: LocalizedText
  players: Player[]
}

export function squadLeague(s: Squad): League {
  return s.league ?? 'brasileirao'
}
