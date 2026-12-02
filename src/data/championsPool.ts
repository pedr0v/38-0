import type { Squad, Player, Pos, Role, TitleType } from './types'
import { PREVIOUS_ENGINE_VERSION } from '../engine/engineVersion'

const EXPANSION_OVR_MIN = 55
const UNIQUE_97_KEY = '2011|barcelona|lionel messi'

const EXACT_CHAMPIONS_OVR: Record<string, number> = {
  '2009|barcelona|lionel messi': 96,
  [UNIQUE_97_KEY]: 97,
  '2015|barcelona|lionel messi': 96,

  '2008|man united|cristiano ronaldo': 94,
  '2009|man united|cristiano ronaldo': 93,
  '2014|real madrid|cristiano ronaldo': 95,
  '2016|real madrid|cristiano ronaldo': 95,
  '2017|real madrid|cristiano ronaldo': 96,
  '2018|real madrid|cristiano ronaldo': 94,

  '1956|real madrid|alfredo di stefano': 95,
  '1957|real madrid|alfredo di stefano': 95,
  '1958|real madrid|alfredo di stefano': 95,
  '1959|real madrid|alfredo di stefano': 95,
  '1960|real madrid|alfredo di stefano': 95,
  '1962|real madrid|alfredo di stefano': 94,
  '1964|real madrid|alfredo di stefano': 93,

  '1969|ajax|johan cruyff': 93,
  '1971|ajax|johan cruyff': 94,
  '1972|ajax|johan cruyff': 95,
  '1973|ajax|johan cruyff': 95,

  '1962|benfica|eusebio': 95,
  '1963|benfica|eusebio': 94,
  '1965|benfica|eusebio': 94,
  '1968|benfica|eusebio': 94,

  '1960|real madrid|ferenc puskas': 95,
  '1962|real madrid|ferenc puskas': 93,
  '1964|real madrid|ferenc puskas': 92,
  '1956|reims|raymond kopa': 92,
  '1957|real madrid|raymond kopa': 91,
  '1958|real madrid|raymond kopa': 93,
  '1959|real madrid|raymond kopa': 91,
  '1961|barcelona|luis suarez': 93,
  '1964|inter milan|luis suarez': 94,
  '1965|inter milan|luis suarez': 94,
  '1967|inter milan|luis suarez': 90,
  '1963|milan|gianni rivera': 92,
  '1969|milan|gianni rivera': 94,
  '1967|celtic|jim craig': 84,
  '1967|celtic|tommy gemmell': 86,
  '1967|celtic|bobby murdoch': 88,
  '1967|celtic|jimmy johnstone': 90,
  '1967|celtic|bobby lennox': 87,
  '1970|celtic|tommy gemmell': 84,
  '1970|celtic|bobby murdoch': 84,
  '1970|celtic|jimmy johnstone': 85,
  '1970|celtic|bobby lennox': 84,
  '1971|ajax|johan neeskens': 91,
  '1972|ajax|johan neeskens': 92,
  '1973|ajax|johan neeskens': 92,
  '1973|ajax|piet keizer': 89,

  '1974|bayern munich|franz beckenbauer': 95,
  '1975|bayern munich|franz beckenbauer': 94,
  '1976|bayern munich|franz beckenbauer': 94,
  '1974|bayern munich|gerd muller': 94,
  '1975|bayern munich|gerd muller': 94,
  '1976|bayern munich|gerd muller': 93,
  '1974|bayern munich|paul breitner': 89,
  '1982|bayern munich|paul breitner': 86,
  '1974|bayern munich|uli hoeness': 87,
  '1975|bayern munich|uli hoeness': 87,
  '1976|bayern munich|uli hoeness': 86,
  '1975|dynamo kyiv|oleh blokhin': 93,
  '1986|dynamo kyiv|ihor belanov': 91,
  '1986|dynamo kyiv|olexandr zavarov': 88,
  '1986|dynamo kyiv|oleh blokhin': 85,
  '1977|borussia monchengladbach|allan simonsen': 91,
  '1977|borussia monchengladbach|rainer bonhof': 88,
  '1975|borussia monchengladbach|allan simonsen': 88,
  '1975|borussia monchengladbach|rainer bonhof': 87,
  '1979|borussia monchengladbach|allan simonsen': 87,

  '1985|juventus|michel platini': 95,
  '1983|juventus|michel platini': 94,
  '1983|juventus|antonio cabrini': 87,
  '1985|juventus|antonio cabrini': 88,
  '1983|juventus|massimo bonini': 86,
  '1985|juventus|massimo bonini': 86,
  '1983|juventus|sergio brio': 84,
  '1985|juventus|sergio brio': 86,
  '1990|juventus|sergio brio': 82,
  '1986|real madrid|hugo sanchez': 92,
  '1986|real madrid|emilio butragueno': 91,
  '1985|real madrid|emilio butragueno': 89,
  '1987|porto|paulo futre': 90,
  '1987|porto|rabah madjer': 89,
  '1988|psv eindhoven|ronald koeman': 91,
  '1992|barcelona|ronald koeman': 88,
  '1994|barcelona|ronald koeman': 86,
  '1989|milan|marco van basten': 95,
  '1990|milan|marco van basten': 94,
  '1993|milan|marco van basten': 92,
  '1989|milan|franco baresi': 94,
  '1990|milan|franco baresi': 94,
  '1989|milan|frank rijkaard': 92,
  '1990|milan|frank rijkaard': 92,
  '1993|milan|frank rijkaard': 87,
  '1995|ajax|frank rijkaard': 88,
  '1989|milan|alessandro costacurta': 87,
  '1990|milan|alessandro costacurta': 88,
  '1993|milan|alessandro costacurta': 85,
  '1994|milan|alessandro costacurta': 84,
  '1995|milan|alessandro costacurta': 85,
  '2003|milan|alessandro costacurta': 82,
  '1989|milan|carlo ancelotti': 87,
  '1990|milan|carlo ancelotti': 87,
  '1994|milan|paolo maldini': 94,
  '2003|milan|paolo maldini': 94,
  '1989|napoli|diego maradona': 94,
  '1989|napoli|careca': 89,
  '1989|napoli|alemao': 86,
  '1989|steaua bucuresti|gheorghe hagi': 90,
  '2000|galatasaray|gheorghe hagi': 86,
  '1991|red star belgrade|darko pancev': 91,
  '1991|red star belgrade|robert prosinecki': 90,
  '1991|red star belgrade|dejan savicevic': 91,
  '1991|red star belgrade|miodrag belodedici': 88,
  '1991|red star belgrade|vladimir jugovic': 87,
  '1991|marseille|jean pierre papin': 92,
  '1991|marseille|chris waddle': 88,
  '1991|marseille|abedi ayew': 89,
  '1991|marseille|carlos mozer': 87,
  '1992|barcelona|hristo stoichkov': 91,
  '1994|barcelona|hristo stoichkov': 90,
  '1992|barcelona|michael laudrup': 92,
  '1994|barcelona|michael laudrup': 86,
  '1996|juventus|antonio conte': 82,
  '1997|borussia dortmund|paulo sousa': 83,
  '2000|real madrid|aitor karanka': 80,
  '2000|real madrid|ivan campo': 80,
  '2000|real madrid|ivan helguera': 81,
  '2002|real madrid|ivan helguera': 81,
  '2001|bayern munich|bixente lizarazu': 84,
  '2001|bayern munich|samuel kuffour': 83,
  '2004|porto|costinha': 80,
  '2006|barcelona|rafael marquez': 84,

  '2002|real madrid|zinedine zidane': 95,
  '1997|juventus|zinedine zidane': 94,
  '1998|juventus|zinedine zidane': 94,
  '2006|barcelona|ronaldinho': 95,
  '2007|milan|kaka': 95,
  '2005|milan|kaka': 93,
  '2022|real madrid|karim benzema': 95,
  '2020|bayern munich|robert lewandowski': 94,
  '2018|real madrid|luka modric': 94,
  '2024|real madrid|vinicius junior': 93,
  '2025|tottenham|heung min son': 81,
  '2025|tottenham|yves bissouma': 77,
  '2025|tottenham|destiny udogie': 77,
  '2025|tottenham|brennan johnson': 75,
  '2025|tottenham|rodrigo bentancur': 76,
  '2025|paris saint germain|kang in lee': 76,
  '2026|paris saint germain|kang in lee': 78,

  '2010|atletico madrid|diego forlan': 90,
  '2010|atletico madrid|sergio aguero': 88,

  '2020|paris saint germain|keylor navas': 86,
  '2020|paris saint germain|thiago silva': 85,
  '2020|paris saint germain|presnel kimpembe': 82,
  '2020|paris saint germain|thilo kehrer': 77,
  '2020|paris saint germain|marquinhos': 88,
  '2020|paris saint germain|kylian mbappe': 92,
  '2020|paris saint germain|leandro paredes': 81,
  '2020|paris saint germain|neymar': 92,
  '2020|paris saint germain|angel di maria': 87,
  '2020|paris saint germain|juan bernat': 82,
  '2020|paris saint germain|ander herrera': 80,
  '2020|paris saint germain|mauro icardi': 82,
  '2020|paris saint germain|marco verratti': 86,
  '2020|paris saint germain|idrissa gueye': 80,
}

const EXACT_CHAMPIONS_POS: Record<string, Pos[]> = {
  '2020|paris saint germain|keylor navas': ['GOL'],
  '2020|paris saint germain|thiago silva': ['ZAG'],
  '2020|paris saint germain|presnel kimpembe': ['ZAG'],
  '2020|paris saint germain|thilo kehrer': ['ZAG', 'LD'],
  '2020|paris saint germain|marquinhos': ['ZAG', 'VOL'],
  '2020|paris saint germain|kylian mbappe': ['CA', 'PE'],
  '2020|paris saint germain|leandro paredes': ['VOL', 'MEI'],
  '2020|paris saint germain|neymar': ['PE', 'MEI'],
  '2020|paris saint germain|angel di maria': ['PD', 'MEI'],
  '2020|paris saint germain|juan bernat': ['LE'],
  '2020|paris saint germain|ander herrera': ['VOL', 'MEI'],
  '2020|paris saint germain|abdou diallo': ['ZAG', 'LE'],
  '2020|paris saint germain|colin dagba': ['LD'],
  '2020|paris saint germain|eric maxim choupo moting': ['CA'],
  '2020|paris saint germain|idrissa gueye': ['VOL'],
  '2020|paris saint germain|julian draxler': ['MEI', 'PE'],
  '2020|paris saint germain|layvin kurzawa': ['LE'],
  '2020|paris saint germain|marcin bulka': ['GOL'],
  '2020|paris saint germain|marco verratti': ['VOL', 'MEI'],
  '2020|paris saint germain|mauro icardi': ['CA'],
  '2020|paris saint germain|mitchel bakker': ['LE'],
  '2020|paris saint germain|pablo sarabia': ['PD', 'MEI'],
  '2020|paris saint germain|sergio rico': ['GOL'],

  '1961|barcelona|luis suarez': ['MEI'],
  '1964|inter milan|luis suarez': ['MEI'],
  '1965|inter milan|luis suarez': ['MEI'],
  '1967|inter milan|luis suarez': ['MEI'],
  '1992|barcelona|hristo stoichkov': ['PE', 'CA'],
  '1994|barcelona|hristo stoichkov': ['PE', 'CA'],
  '1992|barcelona|michael laudrup': ['MEI', 'CA'],
  '1994|barcelona|michael laudrup': ['MEI', 'CA'],
  '1996|juventus|antonio conte': ['VOL', 'MEI'],
  '1997|borussia dortmund|paulo sousa': ['VOL'],
  '2000|real madrid|aitor karanka': ['ZAG'],
  '2000|real madrid|ivan campo': ['VOL', 'ZAG'],
  '2000|real madrid|ivan helguera': ['ZAG', 'VOL'],
  '2002|real madrid|ivan helguera': ['ZAG', 'VOL'],
  '2001|bayern munich|bixente lizarazu': ['LE'],
  '2001|bayern munich|samuel kuffour': ['ZAG'],
  '2004|porto|costinha': ['VOL'],
  '2006|barcelona|rafael marquez': ['ZAG', 'VOL'],
  '2025|tottenham|yves bissouma': ['VOL'],
  '2025|tottenham|destiny udogie': ['LE'],
  '2025|tottenham|brennan johnson': ['PD', 'PE'],
  '2025|tottenham|rodrigo bentancur': ['VOL', 'MEI'],
  '2025|tottenham|heung min son': ['PE', 'CA'],
  '2025|paris saint germain|kang in lee': ['MEI', 'PD'],
  '2026|paris saint germain|kang in lee': ['MEI', 'PD'],
}

// Engine v7 only (PREVIOUS_ENGINE_VERSION): the Arsenal 2026 of v7 is the champions module's squad,
// with these two fixes. From v8 the pool takes the English chunk's Arsenal 2026, whose rating and
// positions need no fix (the overrides would apply to it too, so they cannot stay in the tables).
const V7_CHAMPIONS_OVR: Record<string, number> = {
  '2026|arsenal|myles lewis skelly': 81,
}
const V7_CHAMPIONS_POS: Record<string, Pos[]> = {
  '2026|arsenal|myles lewis skelly': ['LE', 'VOL'],
}

const GLOBAL_CHAMPIONS_POS: Record<string, Pos[]> = {
  'alfredo di stefano': ['MEI', 'CA'],
  'ferenc puskas': ['PE', 'CA'],
  eusebio: ['CA', 'PD'],
  'franz beckenbauer': ['ZAG', 'VOL'],
  'gerd muller': ['CA'],
  'johan cruyff': ['MEI', 'CA'],
  'michel platini': ['MEI'],
  'marco van basten': ['CA'],
  'franco baresi': ['ZAG'],
  'paolo maldini': ['LE', 'ZAG'],
  'zinedine zidane': ['MEI'],
  ronaldinho: ['MEI', 'PE'],
  kaka: ['MEI', 'CA'],
  'lionel messi': ['PD', 'MEI', 'CA'],
  'cristiano ronaldo': ['PD', 'PE', 'CA'],
  'robert lewandowski': ['CA'],
  'karim benzema': ['CA'],
  'luka modric': ['VOL', 'MEI'],
  'vinicius junior': ['PE'],
  'andres iniesta': ['MEI'],
  'xavi hernandez': ['VOL', 'MEI'],
  'sergio busquets': ['VOL'],
  neymar: ['PE', 'MEI'],
  'kylian mbappe': ['CA', 'PE'],
  'raymond kopa': ['MEI', 'PD'],
  'francisco gento': ['PE'],
  'mario coluna': ['VOL', 'MEI'],
  coluna: ['VOL', 'MEI'],
  'gianni rivera': ['MEI'],
  'sandro mazzola': ['MEI', 'CA'],
  'johan neeskens': ['VOL', 'MEI'],
  'frank rijkaard': ['VOL', 'ZAG'],
  'ruud gullit': ['MEI', 'CA'],
  'clarence seedorf': ['VOL', 'MEI'],
  'dejan savicevic': ['MEI', 'PD'],
  'alessandro del piero': ['CA', 'MEI'],
  'andrea pirlo': ['VOL', 'MEI'],
  'andriy shevchenko': ['CA'],
  'luis figo': ['PD', 'MEI'],
  rivaldo: ['MEI', 'PE'],
  'raul gonzalez': ['CA'],
  'roberto carlos': ['LE'],
  'fernando hierro': ['ZAG', 'VOL'],
  'claude makelele': ['VOL'],
  'iker casillas': ['GOL'],
  'oliver kahn': ['GOL'],
  'gianluigi buffon': ['GOL'],
  'xabi alonso': ['VOL', 'MEI'],
  'steven gerrard': ['VOL', 'MEI'],
  'carles puyol': ['ZAG', 'LD'],
  'dani alves': ['LD', 'PD'],
  'wayne rooney': ['CA', 'MEI'],
  'paul scholes': ['VOL', 'MEI'],
  'rio ferdinand': ['ZAG'],
  'nemanja vidic': ['ZAG'],
  'petr cech': ['GOL'],
  'didier drogba': ['CA'],
  'frank lampard': ['MEI'],
  'john terry': ['ZAG'],
  'wesley sneijder': ['MEI'],
  'diego milito': ['CA'],
  'javier zanetti': ['LD', 'VOL'],
  'arjen robben': ['PD', 'PE'],
  'franck ribery': ['PE', 'MEI'],
  'manuel neuer': ['GOL'],
  'philipp lahm': ['LD', 'LE'],
  'bastian schweinsteiger': ['VOL', 'MEI'],
  'thomas muller': ['MEI', 'CA'],
  'sergio ramos': ['ZAG'],
  'toni kroos': ['VOL', 'MEI'],
  marcelo: ['LE'],
  casemiro: ['VOL'],
  'gareth bale': ['PD', 'PE'],
  'sadio mane': ['PE', 'PD'],
  'mohamed salah': ['PD'],
  'virgil van dijk': ['ZAG'],
  'alisson becker': ['GOL'],
  'thiago alcantara': ['VOL', 'MEI'],
  'sergio aguero': ['CA'],
  'kevin de bruyne': ['MEI'],
  'erling haaland': ['CA'],
  rodri: ['VOL'],
  'bernardo silva': ['MEI', 'PD'],
  'ilkay gundogan': ['VOL', 'MEI'],
  'thibaut courtois': ['GOL'],
  'jude bellingham': ['MEI'],
  'harry kane': ['CA'],
  'antoine griezmann': ['CA', 'MEI'],
  'lautaro martinez': ['CA'],
  'nicolo barella': ['VOL', 'MEI'],
  'achraf hakimi': ['LD'],
  'mehmet scholl': ['MEI', 'PD'],
  'alessandro costacurta': ['ZAG'],
  'eric di meco': ['LE'],
  'franck sauzee': ['VOL', 'MEI'],
  'jean jacques eydelie': ['VOL', 'MEI'],
  'fernando redondo': ['VOL'],
  'christian karembeu': ['VOL', 'MEI'],
  'mark van bommel': ['VOL'],
  sylvinho: ['LE'],
  'josep guardiola': ['VOL'],
  'finidi george': ['PD'],
  'andreas moller': ['MEI'],
  'jorg heinrich': ['LE'],
  'alex sandro': ['LE'],
  'giuseppe pancaro': ['LE'],
  'marco tardelli': ['VOL', 'MEI'],
  'carlo ancelotti': ['VOL', 'MEI'],
  'vladimir jugovic': ['VOL', 'MEI'],
  'carlos mozer': ['ZAG'],
  'demetrio albertini': ['VOL', 'MEI'],
  'christian panucci': ['LD', 'ZAG'],
  'edgar davids': ['VOL'],
  'ronald de boer': ['MEI', 'CA'],
  'ciro ferrara': ['ZAG'],
  'angelo di livio': ['PD', 'MEI'],
  'mauro camoranesi': ['PD', 'MEI'],
  'ludovic giuly': ['PD', 'CA'],
  edmilson: ['ZAG', 'VOL'],
  'james rodriguez': ['MEI'],
  'pablo aimar': ['MEI'],
  'jerome rothen': ['MEI', 'PE'],
  'kily gonzalez': ['PE', 'MEI'],
  'abedi ayew': ['MEI', 'PE'],
  'lothar matthaus': ['VOL', 'MEI'],
  'chris waddle': ['PD', 'MEI'],
  'sinisa mihajlovic': ['ZAG', 'LE'],
  'paolo montero': ['ZAG', 'LE'],
  'jocelyn angloma': ['LD'],
  'jim craig': ['LD'],
  'tommy gemmell': ['LE'],
  'bobby murdoch': ['VOL', 'MEI'],
  'jimmy johnstone': ['PD'],
  'bobby lennox': ['PE', 'CA'],
  'piet keizer': ['PE'],
  'paul breitner': ['LE', 'VOL'],
  'uli hoeness': ['PD', 'MEI'],
  'oleh blokhin': ['PE', 'CA'],
  'ihor belanov': ['CA', 'PD'],
  'olexandr zavarov': ['MEI'],
  'allan simonsen': ['PD', 'CA'],
  'rainer bonhof': ['VOL'],
  'antonio cabrini': ['LE'],
  'massimo bonini': ['VOL'],
  'sergio brio': ['ZAG'],
  'hugo sanchez': ['CA'],
  'emilio butragueno': ['CA'],
  'paulo futre': ['PE', 'MEI'],
  'rabah madjer': ['CA', 'PD'],
  'ronald koeman': ['ZAG', 'VOL'],
  'diego maradona': ['MEI', 'CA'],
  careca: ['CA'],
  alemao: ['VOL', 'MEI'],
  'gheorghe hagi': ['MEI'],
  'darko pancev': ['CA'],
  'robert prosinecki': ['VOL', 'MEI'],
  'miodrag belodedici': ['ZAG', 'VOL'],
  'jean pierre papin': ['CA'],
  'hristo stoichkov': ['PE', 'CA'],
  'michael laudrup': ['MEI', 'CA'],
  'antonio conte': ['VOL', 'MEI'],
  'paulo sousa': ['VOL'],
  'aitor karanka': ['ZAG'],
  'ivan campo': ['VOL', 'ZAG'],
  'ivan helguera': ['ZAG', 'VOL'],
  'bixente lizarazu': ['LE'],
  'samuel kuffour': ['ZAG'],
  costinha: ['VOL'],
  'rafael marquez': ['ZAG', 'VOL'],
  'yves bissouma': ['VOL'],
  'destiny udogie': ['LE'],
  'brennan johnson': ['PD', 'PE'],
  'rodrigo bentancur': ['VOL', 'MEI'],
  'heung min son': ['PE', 'CA'],
  'kang in lee': ['MEI', 'PD'],
  'myles lewis skelly': ['LE', 'VOL'],
}

type EnglishReference = {
  pos: Pos[]
  overall: number
}

const ROLE_CAPS: Record<'champions' | 'championsrunnerup' | 'europaleague' | 'euroguest', Record<Role, number>> = {
  champions: { titular: 86, rodizio: 82, reserva: 77 },
  championsrunnerup: { titular: 82, rodizio: 79, reserva: 75 },
  europaleague: { titular: 81, rodizio: 77, reserva: 73 },
  euroguest: { titular: 84, rodizio: 80, reserva: 76 },
}

function normalizedClubName(club: string): string {
  return club
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/\bmanchester united\b/g, 'man united')
    .replace(/\bmanchester city\b/g, 'man city')
    .replace(/\bnottingham forest\b/g, 'nottm forest')
    .replace(/\btottenham hotspur\b/g, 'tottenham')
    .replace(/\bipswich town\b/g, 'ipswich')
    .replace(/\bleeds united\b/g, 'leeds')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function normalizedPlayerName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export function championsClubYearKey(squad: Pick<Squad, 'year' | 'club'>): string {
  return `${squad.year}|${normalizedClubName(squad.club)}`
}

function championsPlayerKey(squad: Pick<Squad, 'year' | 'club'>, player: Pick<Player, 'name'>): string {
  return `${championsClubYearKey(squad)}|${normalizedPlayerName(player.name)}`
}

function roleOf(player: Player): Role {
  return player.facts?.role ?? 'reserva'
}

function campaignCap(titleType: TitleType, role: Role): number {
  if (titleType === 'champions' || titleType === 'championsrunnerup' || titleType === 'europaleague' || titleType === 'euroguest') {
    return ROLE_CAPS[titleType][role]
  }
  return ROLE_CAPS.euroguest[role]
}

function adjustedExpansionOverall(squad: Squad, player: Player): number {
  const role = roleOf(player)
  const roleDrop = role === 'titular' ? 6 : role === 'rodizio' ? 8 : 10
  return Math.min(player.overall - roleDrop, campaignCap(squad.titleType, role))
}

function safeChampionsOverall(key: string, overall: number): number {
  const capped = key === UNIQUE_97_KEY ? overall : Math.min(overall, 96)
  return Math.max(EXPANSION_OVR_MIN, Math.round(capped))
}

function buildEnglishReferences(englishSquads: Squad[]): Map<string, EnglishReference> {
  const refs = new Map<string, EnglishReference>()
  for (const squad of englishSquads) {
    for (const player of squad.players) {
      const key = normalizedPlayerName(player.name)
      const current = refs.get(key)
      if (!current || player.overall > current.overall) {
        refs.set(key, { pos: player.pos, overall: player.overall })
      }
    }
  }
  return refs
}

function correctedPosition(squad: Squad, player: Player, source: 'english' | 'expansion', englishRefs: Map<string, EnglishReference>, v7: boolean): Pos[] {
  const key = championsPlayerKey(squad, player)
  const exact = EXACT_CHAMPIONS_POS[key] ?? (v7 ? V7_CHAMPIONS_POS[key] : undefined)
  if (exact) return exact
  const global = GLOBAL_CHAMPIONS_POS[normalizedPlayerName(player.name)]
  if (global) return global
  if (source === 'expansion' && squad.year >= 1992) {
    const ref = englishRefs.get(normalizedPlayerName(player.name))
    if (ref) return ref.pos
  }
  if (source === 'expansion') return narrowedGeneratedPosition(player.pos)
  return player.pos
}

function samePositions(pos: Pos[], expected: Pos[]): boolean {
  return pos.length === expected.length && pos.every((value, index) => value === expected[index])
}

function narrowedGeneratedPosition(pos: Pos[]): Pos[] {
  if (pos.includes('GOL')) return ['GOL']
  if (pos.length <= 2) return pos
  if (samePositions(pos, ['LD', 'ZAG', 'LE'])) return ['ZAG']
  if (samePositions(pos, ['VOL', 'MEI', 'PD'])) return ['VOL', 'MEI']
  if (samePositions(pos, ['MEI', 'PD', 'PE'])) return ['MEI', 'PD']
  if (samePositions(pos, ['LD', 'ZAG', 'VOL', 'MEI'])) return ['ZAG', 'VOL']
  if (samePositions(pos, ['LD', 'ZAG', 'VOL', 'PD', 'PE'])) return ['ZAG', 'VOL']
  if (samePositions(pos, ['ZAG', 'LE', 'VOL', 'PD'])) return ['ZAG', 'LE']
  if (samePositions(pos, ['LE', 'VOL', 'MEI', 'PD'])) return ['VOL', 'MEI']
  if (samePositions(pos, ['LD', 'MEI', 'PD', 'CA'])) return ['MEI', 'PD']
  if (samePositions(pos, ['LD', 'ZAG', 'MEI', 'PE'])) return ['ZAG', 'LE']
  if (samePositions(pos, ['MEI', 'PD', 'PE', 'CA'])) return ['MEI', 'CA']
  if (samePositions(pos, ['VOL', 'MEI', 'PD', 'PE'])) return ['VOL', 'MEI']
  if (samePositions(pos, ['VOL', 'MEI', 'PD', 'PE', 'CA'])) return ['MEI', 'CA']
  if (pos.includes('ZAG')) return ['ZAG']
  if (pos.includes('VOL')) return ['VOL', 'MEI']
  if (pos.includes('CA')) return ['CA']
  return pos.slice(0, 2)
}

function adjustedChampionsPlayer(squad: Squad, player: Player, source: 'english' | 'expansion', englishRefs: Map<string, EnglishReference>, v7: boolean): Player {
  const key = championsPlayerKey(squad, player)
  const override = EXACT_CHAMPIONS_OVR[key] ?? (v7 ? V7_CHAMPIONS_OVR[key] : undefined)
  const base = source === 'expansion' ? adjustedExpansionOverall(squad, player) : player.overall
  const overall = safeChampionsOverall(key, override ?? base)
  return {
    ...player,
    pos: correctedPosition(squad, player, source, englishRefs, v7),
    overall,
  }
}

function adjustedChampionsSquad(squad: Squad, source: 'english' | 'expansion', englishRefs: Map<string, EnglishReference>, v7: boolean): Squad {
  return {
    ...squad,
    players: squad.players.map((player) => adjustedChampionsPlayer(squad, player, source, englishRefs, v7)),
  }
}

function championsVersionFromEnglish(englishSquad: Squad, englishRefs: Map<string, EnglishReference>, v7: boolean): Squad {
  const squad: Squad = {
    ...englishSquad,
    league: 'champions',
  }
  return adjustedChampionsSquad(squad, 'english', englishRefs, v7)
}

/**
 * `engineVersion` is the version the pool is played on; PREVIOUS_ENGINE_VERSION keeps its own fixes.
 * `leagueChampions`: the league champions of the European league chunks (src/data/europeanLeagues.ts).
 * Their ratings follow the English scale already, so they join as the English squads do. A club-year
 * the Champions chunk already has keeps the Champions squad (the league pool reuses it instead).
 * They join from engine v8 on: the v7 pool is the one v7 shipped with and ignores them.
 */
export function buildChampionsPool(championsSquads: Squad[], englishSquads: Squad[], engineVersion?: number, leagueChampions: Squad[] = []): Squad[] {
  const v7 = engineVersion === PREVIOUS_ENGINE_VERSION
  const englishRefs = buildEnglishReferences(englishSquads)
  const englishClubYears = new Set(englishSquads.map(championsClubYearKey))
  const englishBase = englishSquads.map((squad) => championsVersionFromEnglish(squad, englishRefs, v7))
  const expansion = championsSquads
    .filter((squad) => !englishClubYears.has(championsClubYearKey(squad)))
    .map((squad) => adjustedChampionsSquad(squad, 'expansion', englishRefs, v7))
  if (v7) return [...englishBase, ...expansion]
  const taken = new Set([...englishBase, ...expansion].map((squad) => squad.id))
  const leagues = leagueChampions
    .filter((squad) => !taken.has(squad.id))
    .map((squad) => championsVersionFromEnglish(squad, englishRefs, false))
  return [...englishBase, ...expansion, ...leagues]
}
