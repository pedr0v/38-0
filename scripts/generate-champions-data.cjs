// Generate the Champions data chunk from UEFA match lineups.
//
// Usage: node scripts/generate-champions-data.cjs
//
// The source year/club lists are read from the current TypeScript chunk so this
// script only owns the player sourcing and shaping rules.
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const root = path.join(__dirname, '..')
const sourcePath = path.join(root, 'src/data/squadsData.champions.ts')
const cacheDir = path.join('/tmp', '38-0-uefa-cache')
const COMP = { UCL: 1, UEL: 14, ECWC: 2 }
const MAX_PLAYERS = 24

fs.mkdirSync(cacheDir, { recursive: true })

const source = fs.readFileSync(sourcePath, 'utf8')

function extractBracketedArrayAt(open) {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    const ch = source[i]
    if (ch === '[') depth++
    else if (ch === ']') {
      depth--
      if (depth === 0) return source.slice(open, i + 1)
    }
  }
  throw new Error('Could not parse array')
}

function extractArray(name) {
  const start = source.indexOf(`const ${name}`)
  if (start < 0) throw new Error(`Missing ${name}`)
  const eq = source.indexOf('=', start)
  const open = source.indexOf('[', eq)
  return extractBracketedArrayAt(open)
}

function extractGeneratedSquads() {
  const start = source.indexOf('export const SQUADS')
  if (start < 0) throw new Error('Missing SQUADS export')
  const eq = source.indexOf('=', start)
  const open = source.indexOf('[', eq)
  return JSON.parse(extractBracketedArrayAt(open))
}

function readSeedLists() {
  if (source.includes('const UCL_FINALS')) {
    return {
      UCL_FINALS: vm.runInNewContext(extractArray('UCL_FINALS')),
      EUROPA_WINNERS: vm.runInNewContext(extractArray('EUROPA_WINNERS')),
      NOTABLES: vm.runInNewContext(extractArray('NOTABLES')),
    }
  }
  const squads = extractGeneratedSquads()
  const byYear = new Map()
  for (const squad of squads) {
    if (squad.titleType !== 'champions' && squad.titleType !== 'championsrunnerup') continue
    const entry = byYear.get(squad.year) ?? {}
    if (squad.titleType === 'champions') entry.winner = squad.club
    else entry.runnerUp = squad.club
    byYear.set(squad.year, entry)
  }
  const UCL_FINALS = [...byYear.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, entry]) => {
      if (!entry.winner || !entry.runnerUp) throw new Error(`Incomplete UCL seed for ${year}`)
      return [year, entry.winner, entry.runnerUp]
    })
  return {
    UCL_FINALS,
    EUROPA_WINNERS: squads.filter((s) => s.titleType === 'europaleague').map((s) => [s.year, s.club]),
    NOTABLES: squads.filter((s) => s.titleType === 'euroguest').map((s) => [s.year, s.club]),
  }
}

const { UCL_FINALS, EUROPA_WINNERS, NOTABLES } = readSeedLists()

const DETAIL_TO_POS = new Map([
  ['GOALKEEPER', ['GOL']],
  ['RIGHT_BACK', ['LD']], ['RIGHT_WING_BACK', ['LD', 'PD']],
  ['LEFT_BACK', ['LE']], ['LEFT_WING_BACK', ['LE', 'PE']],
  ['CENTRE_BACK', ['ZAG']], ['CENTER_BACK', ['ZAG']], ['CENTRAL_DEFENDER', ['ZAG']],
  ['SWEEPER', ['ZAG']], ['LIBERO', ['ZAG']],
  ['DEFENSIVE_MIDFIELDER', ['VOL']], ['HOLDING_MIDFIELDER', ['VOL']],
  ['CENTRAL_MIDFIELDER', ['VOL', 'MEI']], ['CENTRE_MIDFIELDER', ['VOL', 'MEI']],
  ['ATTACKING_MIDFIELDER', ['MEI']], ['PLAYMAKER', ['MEI']],
  ['RIGHT_MIDFIELDER', ['PD', 'MEI']], ['LEFT_MIDFIELDER', ['PE', 'MEI']],
  ['RIGHT_WINGER', ['PD']], ['LEFT_WINGER', ['PE']],
  ['FORWARD', ['CA']], ['CENTRE_FORWARD', ['CA']], ['CENTER_FORWARD', ['CA']],
  ['STRIKER', ['CA']], ['SECOND_STRIKER', ['CA', 'MEI']],
])

const PLAYER_OVERRIDES = new Map([
  ['Alfredo Di Stefano', 97], ['Ferenc Puskas', 96], ['Raymond Kopa', 93], ['Francisco Gento', 93],
  ['Eusebio', 96], ['Mario Coluna', 92], ['Luis Suarez', 95], ['Sandro Mazzola', 92],
  ['George Best', 95], ['Bobby Charlton', 95], ['Denis Law', 93], ['Gianni Rivera', 94],
  ['Johan Cruyff', 97], ['Johan Neeskens', 93], ['Franz Beckenbauer', 96], ['Gerd Muller', 95],
  ['Sepp Maier', 93], ['Karl-Heinz Rummenigge', 94], ['Kenny Dalglish', 94], ['Graeme Souness', 92],
  ['Emlyn Hughes', 88], ['Steve Heighway', 85], ['Ian Callaghan', 86], ['Martin Chivers', 85],
  ['Alan Mullery', 84], ['Allan Simonsen', 91], ['Berti Vogts', 90], ['Uli Stielike', 89],
  ['Gaetano Scirea', 92], ['Dino Zoff', 93], ['Roberto Bettega', 90], ['Franco Causio', 88],
  ['Jan van Beveren', 86], ['Willy van der Kuijlen', 87], ['Arnold Muhren', 86], ['Alan Brazil', 84],
  ['Glenn Hysen', 85],
  ['Michel Platini', 96], ['Paolo Rossi', 92], ['Marco van Basten', 95], ['Ruud Gullit', 94],
  ['Frank Rijkaard', 93], ['Franco Baresi', 95], ['Paolo Maldini', 95], ['Roberto Donadoni', 90],
  ['Dejan Savicevic', 92], ['Hristo Stoichkov', 93], ['Romario', 94], ['Michael Laudrup', 93],
  ['Jari Litmanen', 91], ['Alessandro Del Piero', 94], ['Zinedine Zidane', 96], ['Luis Figo', 94],
  ['Rivaldo', 94], ['Raul Gonzalez', 93], ['Roberto Carlos', 94], ['Fernando Hierro', 92],
  ['Claude Makelele', 92], ['Iker Casillas', 93], ['Oliver Kahn', 94], ['Gianluigi Buffon', 94],
  ['Andriy Shevchenko', 94], ['Andrea Pirlo', 94], ['Clarence Seedorf', 92], ['Kaka', 95],
  ['Paolo Maldini', 95], ['Filippo Inzaghi', 91], ['Steven Gerrard', 94], ['Xabi Alonso', 92],
  ['Ronaldinho', 95], ['Samuel Etoo', 93], ['Carles Puyol', 93], ['Xavi Hernandez', 94],
  ['Andres Iniesta', 94], ['Lionel Messi', 97], ['Sergio Busquets', 92], ['Dani Alves', 93],
  ['Cristiano Ronaldo', 97], ['Wayne Rooney', 93], ['Paul Scholes', 92], ['Rio Ferdinand', 92],
  ['Nemanja Vidic', 92], ['Petr Cech', 92], ['Didier Drogba', 93], ['Frank Lampard', 92],
  ['John Terry', 92], ['Wesley Sneijder', 92], ['Diego Milito', 91], ['Javier Zanetti', 92],
  ['Arjen Robben', 93], ['Franck Ribery', 93], ['Manuel Neuer', 94], ['Philipp Lahm', 94],
  ['Bastian Schweinsteiger', 92], ['Thomas Muller', 91], ['Robert Lewandowski', 94],
  ['Sergio Ramos', 93], ['Toni Kroos', 93], ['Luka Modric', 94], ['Karim Benzema', 95],
  ['Marcelo', 92], ['Casemiro', 91], ['Gareth Bale', 93], ['Sadio Mane', 91],
  ['Mohamed Salah', 93], ['Virgil van Dijk', 93], ['Alisson Becker', 92], ['Thiago Alcantara', 90],
  ['Neymar', 94], ['Kylian Mbappe', 96], ['Sergio Aguero', 93], ['Kevin De Bruyne', 94],
  ['Erling Haaland', 94], ['Rodri', 94], ['Bernardo Silva', 91], ['Ilkay Gundogan', 90],
  ['Thibaut Courtois', 92], ['Vinicius Junior', 94], ['Jude Bellingham', 92], ['Harry Kane', 92],
  ['Antoine Griezmann', 91], ['Lautaro Martinez', 90], ['Nicolo Barella', 89], ['Achraf Hakimi', 91],
  ['Emilio Butragueno', 91], ['Hugo Sanchez', 91], ['Miguel Angel Gonzalez', 86], ['Gary Mabbutt', 84],
  ['Mark Falco', 82], ['Roland Nilsson', 85], ['Jacques Munaron', 83], ['Walter De Greef', 82],
  ['Kenneth Brylle Larsen', 83],
  ['Gianluigi Donnarumma', 90], ['Marquinhos', 90], ['Vitinha', 91], ['Khvicha Kvaratskhelia', 91],
  ['Ousmane Dembele', 92], ['Nuno Mendes', 89], ['Joao Neves', 87], ['Desire Doue', 87],
].filter(([, rating]) => rating > 0).map(([name, rating]) => [baseNorm(name), rating]))

const ALIASES = {
  Paris: 'Paris Saint-Germain',
  PSG: 'Paris Saint-Germain',
  Internazionale: 'Inter Milan',
  Inter: 'Inter Milan',
  'Bayern Munchen': 'Bayern Munich',
  Bayern: 'Bayern Munich',
  Atleti: 'Atletico Madrid',
  Atletico: 'Atletico Madrid',
  'Atletico de Madrid': 'Atletico Madrid',
  'Man Utd': 'Manchester United',
  'Man United': 'Manchester United',
  'Man City': 'Manchester City',
  Tottenham: 'Tottenham Hotspur',
  Dortmund: 'Borussia Dortmund',
  'B Dortmund': 'Borussia Dortmund',
  'B. Dortmund': 'Borussia Dortmund',
  Monchengladbach: 'Borussia Monchengladbach',
  Mgladbach: 'Borussia Monchengladbach',
  'B Monchengladbach': 'Borussia Monchengladbach',
  'B. Monchengladbach': 'Borussia Monchengladbach',
  Leverkusen: 'Bayer Leverkusen',
  Leeds: 'Leeds United',
  'Crvena zvezda': 'Red Star Belgrade',
  'Red Star': 'Red Star Belgrade',
  FCSB: 'Steaua Bucuresti',
  'Steaua Bucuresti': 'Steaua Bucuresti',
  'St-Etienne': 'Saint-Etienne',
  Malmo: 'Malmo FF',
  Goteborg: 'IFK Goteborg',
  'CSKA Moskva': 'CSKA Moscow',
  Zenit: 'Zenit Saint Petersburg',
  'Zenit St Petersburg': 'Zenit Saint Petersburg',
  Shakhtar: 'Shakhtar Donetsk',
  'Dynamo Kiev': 'Dynamo Kyiv',
  'Dynamo Moskva': 'Dynamo Moscow',
  Frankfurt: 'Eintracht Frankfurt',
  Ipswich: 'Ipswich Town',
  Schalke: 'Schalke 04',
  Videoton: 'Fehervar',
  Zaragoza: 'Real Zaragoza',
  'Nottm Forest': 'Nottingham Forest',
  "Nott'm Forest": 'Nottingham Forest',
  'Nott m Forest': 'Nottingham Forest',
  HSV: 'Hamburg',
  PSV: 'PSV Eindhoven',
  'Sporting Clube de Portugal': 'Sporting CP',
  'Club Brugge KV': 'Club Brugge',
  'Standard Liege': 'Standard Liege',
  '1 FC Koln': 'Koln',
  '1. FC Koln': 'Koln',
  Koeln: 'Koln',
  'Olympique Marseille': 'Marseille',
  'AC Milan': 'Milan',
}

const SHORT = {
  'Paris Saint-Germain': 'PSG',
  'Real Madrid': 'RMA',
  Barcelona: 'BAR',
  'Atletico Madrid': 'ATM',
  'Inter Milan': 'INT',
  Milan: 'MIL',
  Juventus: 'JUV',
  Liverpool: 'LIV',
  Ajax: 'AJA',
  Benfica: 'BEN',
  Chelsea: 'CHE',
  Arsenal: 'ARS',
  'Manchester United': 'MUN',
  'Manchester City': 'MCI',
  'Tottenham Hotspur': 'TOT',
  'Nottingham Forest': 'NFO',
  'Borussia Dortmund': 'BVB',
  'Borussia Monchengladbach': 'BMG',
  'Bayern Munich': 'BAY',
  'Bayer Leverkusen': 'LEV',
  'Red Star Belgrade': 'RSB',
  'Steaua Bucuresti': 'STB',
  'PSV Eindhoven': 'PSV',
  'IFK Goteborg': 'GOT',
  'CSKA Moscow': 'CSK',
  'Zenit Saint Petersburg': 'ZEN',
  'Shakhtar Donetsk': 'SHA',
  'Dynamo Kyiv': 'DKY',
  Sevilla: 'SEV',
  Porto: 'POR',
  'Aston Villa': 'AVL',
  Celtic: 'CEL',
  Feyenoord: 'FEY',
  Reims: 'REI',
  Fiorentina: 'FIO',
  'Eintracht Frankfurt': 'SGE',
  Partizan: 'PAR',
  Panathinaikos: 'PAN',
  'Leeds United': 'LEE',
  'Club Brugge': 'BRU',
  Hamburg: 'HSV',
  Roma: 'ROM',
  Valencia: 'VAL',
  Monaco: 'ASM',
  Parma: 'PAR',
  Galatasaray: 'GAL',
  Villarreal: 'VIL',
  Atalanta: 'ATA',
  Napoli: 'NAP',
  Lazio: 'LAZ',
  Rangers: 'RAN',
  Aberdeen: 'ABE',
  'Real Zaragoza': 'ZAR',
  'Saint-Etienne': 'STE',
  'Malmo FF': 'MFF',
}

const CLUB_COLORS = {
  'Real Madrid': { primary: '#f8f8f8', secondary: '#febd11' },
  Barcelona: { primary: '#004d98', secondary: '#a50044' },
  'Bayern Munich': { primary: '#dc052d', secondary: '#0066b2' },
  Milan: { primary: '#fb090b', secondary: '#000000' },
  'Inter Milan': { primary: '#010e80', secondary: '#000000' },
  Liverpool: { primary: '#c8102e', secondary: '#00b2a9' },
  Ajax: { primary: '#d2122e', secondary: '#ffffff' },
  Juventus: { primary: '#000000', secondary: '#ffffff' },
  Benfica: { primary: '#e83030', secondary: '#ffffff' },
  Chelsea: { primary: '#034694', secondary: '#ffffff' },
  Arsenal: { primary: '#ef0107', secondary: '#ffffff' },
  'Manchester United': { primary: '#da291c', secondary: '#fbe122' },
  'Manchester City': { primary: '#6cabdd', secondary: '#1c2c5b' },
  'Paris Saint-Germain': { primary: '#004170', secondary: '#da291c' },
  Sevilla: { primary: '#ffffff', secondary: '#d71920' },
  Porto: { primary: '#003da5', secondary: '#ffffff' },
  'Atletico Madrid': { primary: '#c8102e', secondary: '#ffffff' },
  'Aston Villa': { primary: '#670e36', secondary: '#95bfe5' },
  'Tottenham Hotspur': { primary: '#132257', secondary: '#ffffff' },
  'Borussia Dortmund': { primary: '#fde100', secondary: '#000000' },
  Celtic: { primary: '#009639', secondary: '#ffffff' },
  Feyenoord: { primary: '#d71920', secondary: '#ffffff' },
  Reims: { primary: '#ed1b2f', secondary: '#ffffff' },
  Fiorentina: { primary: '#5f259f', secondary: '#ffffff' },
  'Eintracht Frankfurt': { primary: '#e1000f', secondary: '#000000' },
  Partizan: { primary: '#000000', secondary: '#ffffff' },
  Panathinaikos: { primary: '#007a3d', secondary: '#ffffff' },
  'Borussia Monchengladbach': { primary: '#ffffff', secondary: '#009a44' },
  'Leeds United': { primary: '#ffffff', secondary: '#1d428a' },
  'Club Brugge': { primary: '#0055a4', secondary: '#000000' },
  'Nottingham Forest': { primary: '#dd0000', secondary: '#ffffff' },
  Hamburg: { primary: '#005aa0', secondary: '#ffffff' },
  Roma: { primary: '#8e1f2f', secondary: '#f0bc42' },
  'Red Star Belgrade': { primary: '#ef1b23', secondary: '#ffffff' },
  'Steaua Bucuresti': { primary: '#005bbb', secondary: '#f2cf00' },
  'PSV Eindhoven': { primary: '#ff0000', secondary: '#ffffff' },
  Valencia: { primary: '#ffffff', secondary: '#f37021' },
  Monaco: { primary: '#ffffff', secondary: '#e30613' },
  Parma: { primary: '#ffcc00', secondary: '#005bbb' },
  Galatasaray: { primary: '#a90432', secondary: '#fdb912' },
  Villarreal: { primary: '#fff200', secondary: '#005aa0' },
  Atalanta: { primary: '#1d4f91', secondary: '#000000' },
  Napoli: { primary: '#12a0d7', secondary: '#ffffff' },
  Lazio: { primary: '#87ceeb', secondary: '#ffffff' },
  Rangers: { primary: '#0033a0', secondary: '#ffffff' },
  Aberdeen: { primary: '#e31b23', secondary: '#ffffff' },
  'Real Zaragoza': { primary: '#ffffff', secondary: '#003da5' },
  'Dynamo Kyiv': { primary: '#ffffff', secondary: '#0057b8' },
  'IFK Goteborg': { primary: '#005bbb', secondary: '#ffffff' },
  'CSKA Moscow': { primary: '#e31e24', secondary: '#0033a0' },
  'Zenit Saint Petersburg': { primary: '#00aeef', secondary: '#ffffff' },
  'Shakhtar Donetsk': { primary: '#f15c22', secondary: '#000000' },
  'Saint-Etienne': { primary: '#00843d', secondary: '#ffffff' },
  'Malmo FF': { primary: '#6bb6ff', secondary: '#ffffff' },
}
const FALLBACK_COLORS = [
  ['#123c69', '#f2c94c'],
  ['#9b1c31', '#f7f7f7'],
  ['#005f56', '#ffffff'],
  ['#552583', '#fdb927'],
  ['#1b1b1b', '#d6a100'],
]

function ascii(value) {
  return String(value ?? '')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/ß/g, 'ss')
    .replace(/ẞ/g, 'SS')
    .replace(/ø/g, 'o')
    .replace(/Ø/g, 'O')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/ð/g, 'd')
    .replace(/Ð/g, 'D')
    .replace(/þ/g, 'th')
    .replace(/Þ/g, 'Th')
    .replace(/æ/g, 'ae')
    .replace(/Æ/g, 'AE')
    .replace(/œ/g, 'oe')
    .replace(/Œ/g, 'OE')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x00-\x7F]/g, '')
}

function clean(value) {
  return ascii(value).replace(/\s+/g, ' ').trim()
}

function baseNorm(value) {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

const ALIASES_BY_NORM = new Map(Object.entries(ALIASES).map(([from, to]) => [baseNorm(from), to]))

function canonicalName(value) {
  const direct = clean(value)
  const aliased = ALIASES_BY_NORM.get(baseNorm(direct))
  if (aliased) return aliased
  const simplified = direct.replace(/\bFC\b|\bCF\b|\bAC\b|\bSK\b/g, '').replace(/\s+/g, ' ').trim()
  return ALIASES_BY_NORM.get(baseNorm(simplified)) ?? direct
}

function sameClub(a, b) {
  return baseNorm(canonicalName(a)) === baseNorm(canonicalName(b))
}

function playerOverride(name, club) {
  const key = baseNorm(name)
  if (key === 'eusebio') return sameClub(club, 'Benfica') ? 96 : undefined
  if (key === 'michel') return sameClub(club, 'Real Madrid') ? 90 : undefined
  return PLAYER_OVERRIDES.get(key)
}

function positionOverride(name, club) {
  const key = baseNorm(name)
  if (key === 'eusebio') return sameClub(club, 'Benfica') ? ['CA', 'PD'] : ['VOL', 'MEI']
  if (key === 'michel' && sameClub(club, 'Real Madrid')) return ['MEI', 'PD']
  const direct = {
    'allan simonsen': ['PD', 'CA'],
    'uli stielike': ['VOL', 'ZAG'],
    'berti vogts': ['LD'],
    'frank rijkaard': ['VOL', 'ZAG'],
    'franco baresi': ['ZAG'],
    'paolo maldini': ['LE', 'ZAG'],
    'roberto donadoni': ['PD', 'MEI'],
    'marco van basten': ['CA'],
    'ruud gullit': ['MEI', 'CA'],
    'zinedine zidane': ['MEI'],
    'luis figo': ['PD', 'MEI'],
    'raul gonzalez': ['CA'],
    'roberto carlos': ['LE'],
    'fernando hierro': ['ZAG', 'VOL'],
    'claude makelele': ['VOL'],
    'fernando morientes': ['CA'],
    'xavi hernandez': ['VOL', 'MEI'],
    'andres iniesta': ['MEI'],
    'sergio busquets': ['VOL'],
    'carles puyol': ['ZAG', 'LD'],
    'ronaldinho': ['MEI', 'PE'],
    'kaka': ['MEI', 'CA'],
    'emilio butragueno': ['CA'],
    'hugo sanchez': ['CA'],
    'gaetano scirea': ['ZAG'],
    'dino zoff': ['GOL'],
    'roberto bettega': ['CA'],
    'franco causio': ['PD', 'PE'],
    'gary mabbutt': ['ZAG', 'VOL'],
    'roland nilsson': ['LD'],
    'allan mullery': ['VOL', 'MEI'],
    'emlyn hughes': ['ZAG', 'VOL'],
    'ian callaghan': ['MEI', 'PD'],
    'steve heighway': ['PE', 'CA'],
    'martin chivers': ['CA'],
  }
  return direct[key]
}

function slug(s) {
  return clean(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function shortName(club, team) {
  if (SHORT[club]) return SHORT[club]
  const code = clean(team?.teamCode ?? team?.translations?.displayTeamCode?.EN ?? '')
  if (code && code.length <= 4) return code.toUpperCase()
  return club.split(/\s+/).map((p) => p[0]).join('').slice(0, 3).toUpperCase()
}

function colors(club) {
  if (CLUB_COLORS[club]) return CLUB_COLORS[club]
  const idx = [...club].reduce((acc, c) => acc + c.charCodeAt(0), 0) % FALLBACK_COLORS.length
  const [primary, secondary] = FALLBACK_COLORS[idx]
  return { primary, secondary }
}

function titleText(year, kind) {
  const title = kind === 'champions' ? 'Champions'
    : kind === 'championsrunnerup' ? 'Final da Champions'
      : kind === 'europaleague' ? 'Europa League'
        : 'Historico europeu'
  return { pt: `${title} ${year}`, en: `${title} ${year}`, es: `${title} ${year}` }
}

function curiosity(year, club, kind) {
  const label = kind === 'champions' ? ['campeao europeu', 'European champion', 'campeon europeo']
    : kind === 'championsrunnerup' ? ['finalista europeu', 'European finalist', 'finalista europeo']
      : kind === 'europaleague' ? ['campeao da UEFA Cup/Europa League', 'UEFA Cup/Europa League champion', 'campeon de UEFA Cup/Europa League']
        : ['convidado historico europeu', 'historic European guest', 'invitado historico europeo']
  return {
    pt: `${club} ${year}: ${label[0]} com elenco real da campanha.`,
    en: `${club} ${year}: ${label[1]} with real campaign players.`,
    es: `${club} ${year}: ${label[2]} con jugadores reales de la campana.`,
  }
}

function baseRating(kind, year) {
  const modern = year >= 1992 ? 1 : 0
  const current = year >= 2010 ? 1 : 0
  if (kind === 'champions') return 83 + modern + current
  if (kind === 'championsrunnerup') return 80 + modern + current
  if (kind === 'europaleague') return 77 + current
  return 82
}

function hashInt(s) {
  let h = 2166136261
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return h >>> 0
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n))
}

function roleCap(kind, role) {
  if (kind === 'champions') return role === 'titular' ? 90 : role === 'rodizio' ? 86 : 82
  if (kind === 'championsrunnerup') return role === 'titular' ? 88 : role === 'rodizio' ? 84 : 80
  if (kind === 'europaleague') return role === 'titular' ? 86 : role === 'rodizio' ? 82 : 78
  return role === 'titular' ? 88 : role === 'rodizio' ? 84 : 80
}

function ratingFor(kind, year, role, starterOrder, name, club) {
  const roleBonus = role === 'titular' ? 3 : role === 'rodizio' ? -1 : -6
  const orderBonus = starterOrder >= 0 && starterOrder < 11 ? 1 : 0
  const jitter = (hashInt(`${name}-${year}`) % 5) - 2
  const capped = Math.min(baseRating(kind, year) + roleBonus + orderBonus + jitter, roleCap(kind, role))
  const override = playerOverride(name, club)
  if (!override) return clamp(capped, 58, 94)
  const penalty = role === 'reserva' ? 4 : role === 'rodizio' ? 2 : 0
  return clamp(override - penalty, 58, 97)
}

const SQUAD_RATING_LIMITS = {
  champions: { elite: 4, strong: 7 },
  championsrunnerup: { elite: 3, strong: 6 },
  europaleague: { elite: 2, strong: 5 },
  euroguest: { elite: 2, strong: 5 },
}

function softenSquadRatings(players, kind) {
  const limits = SQUAD_RATING_LIMITS[kind] ?? SQUAD_RATING_LIMITS.euroguest
  const softened = players.map((p) => ({ ...p }))
  let elite = 0
  let strong = 0
  const ranked = softened
    .map((p, i) => ({ p, i }))
    .sort((a, b) => b.p.overall - a.p.overall || a.i - b.i)
  for (const { p, i } of ranked) {
    let overall = p.overall
    if (overall >= 90) {
      elite++
      if (elite > limits.elite) overall = 89
    }
    if (overall >= 88) {
      strong++
      if (strong > limits.strong) overall = 87
    }
    softened[i].overall = overall
  }
  return softened
}

function roleLabel(role) {
  if (role === 'titular') return ['titular', 'starter', 'titular']
  if (role === 'rodizio') return ['peca de rotacao', 'rotation piece', 'pieza de rotacion']
  return ['reserva', 'reserve', 'reserva']
}

function legacyText(year, club, name, role) {
  const label = roleLabel(role)
  return {
    pt: `${name}: ${label[0]} do ${club} ${year} na campanha europeia.`,
    en: `${name}: ${label[1]} for ${club} ${year} in Europe.`,
    es: `${name}: ${label[2]} del ${club} ${year} en Europa.`,
  }
}

function cacheName(url) {
  return path.join(cacheDir, Buffer.from(url).toString('base64url') + '.json')
}

async function fetchJson(url) {
  const file = cacheName(url)
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
  const res = await fetch(url, { headers: { 'user-agent': '38-0-data-generator/1.0' } })
  if (!res.ok) throw new Error(`${res.status} ${url}`)
  const text = await res.text()
  fs.writeFileSync(file, text)
  return JSON.parse(text)
}

const matchCache = new Map()

async function allMatches(compId, seasonYear) {
  const key = `${compId}:${seasonYear}`
  if (matchCache.has(key)) return matchCache.get(key)
  const all = []
  const limit = 500
  for (let offset = 0; ; offset += limit) {
    const url = `https://match.uefa.com/v5/matches?competitionId=${compId}&seasonYear=${seasonYear}&offset=${offset}&limit=${limit}&language=en`
    const json = await fetchJson(url)
    const arr = Array.isArray(json) ? json : (json.matches ?? [])
    all.push(...arr)
    if (arr.length < limit) break
  }
  matchCache.set(key, all)
  return all
}

async function lineups(matchId) {
  try {
    return await fetchJson(`https://match.uefa.com/v5/matches/${matchId}/lineups?language=en`)
  } catch {
    return null
  }
}

function teamName(team) {
  return canonicalName(team?.internationalName ?? team?.translations?.displayName?.EN ?? team?.translations?.shortName?.EN ?? '')
}

function finalTeams(finals) {
  const teams = []
  for (const f of finals) {
    if (f.homeTeam) teams.push(f.homeTeam)
    if (f.awayTeam) teams.push(f.awayTeam)
  }
  return teams
}

function findTeam(finals, club) {
  const teams = finalTeams(finals)
  const found = teams.find((team) => sameClub(teamName(team), club))
  if (found) return found
  const names = teams.map((t) => teamName(t)).join(', ')
  throw new Error(`Could not find ${club} in final teams: ${names}`)
}

function finalYearOf(match) {
  return Number(String(match?.kickOffTime?.date ?? '').slice(0, 4))
}

async function findFinalInfo(compId, finalYear, clubHints = []) {
  const candidates = [...new Set([finalYear, finalYear - 1, finalYear - 2, finalYear + 1])]
  for (const seasonYear of candidates) {
    const matches = await allMatches(compId, seasonYear)
    let finals = matches.filter((m) => m.round?.metaData?.type === 'FINAL' && finalYearOf(m) === finalYear)
    if (finals.length === 0) continue
    if (clubHints.length) {
      const hinted = finals.filter((m) => {
        const names = [teamName(m.homeTeam), teamName(m.awayTeam)]
        return clubHints.some((hint) => names.some((n) => sameClub(n, hint)))
      })
      if (hinted.length) finals = hinted
    }
    finals.sort((a, b) => String(a.kickOffTime?.date ?? '').localeCompare(String(b.kickOffTime?.date ?? '')))
    return { seasonYear, matches, finals }
  }
  throw new Error(`No final found for comp ${compId} in ${finalYear}`)
}

function sideFromLineup(lineup, side) {
  return side === 'home' ? lineup?.homeTeam : lineup?.awayTeam
}

function sideForMatch(match, teamId) {
  if (String(match.homeTeam?.id) === String(teamId)) return 'home'
  if (String(match.awayTeam?.id) === String(teamId)) return 'away'
  return null
}

function tidyPlayerName(name) {
  const particles = new Set(['da', 'de', 'del', 'der', 'di', 'do', 'dos', 'du', 'la', 'le', 'van', 'von', 'y'])
  return clean(name).split(' ').map((part, i) => {
    if (!part) return part
    if (i > 0 && particles.has(part)) return part
    return /^[a-z]/.test(part) ? part[0].toUpperCase() + part.slice(1) : part
  }).join(' ')
}

function entryName(entry) {
  const p = entry?.player ?? {}
  return tidyPlayerName(p.internationalName ?? p.translations?.name?.EN ?? [p.translations?.firstName?.EN, p.translations?.lastName?.EN].filter(Boolean).join(' ') ?? p.clubShirtName ?? p.nationalShirtName)
}

function ancientPosByOrder(entry, sideEntries) {
  if (!sideEntries) return null
  const idx = sideEntries.indexOf(entry)
  if (idx === 0) return ['GOL']
  if (idx === 1) return ['LD']
  if (idx === 2 || idx === 3) return ['ZAG']
  if (idx === 4) return ['LE']
  if (idx === 5) return ['VOL']
  if (idx === 6) return ['PD']
  if (idx === 7) return ['MEI']
  if (idx === 8 || idx === 9) return ['CA']
  if (idx === 10) return ['PE']
  return ['MEI']
}

function sidePos(entry, right, left, middle) {
  const x = Number(entry?.fieldCoordinate?.x)
  if (Number.isFinite(x)) {
    if (x < 450) return right
    if (x > 550) return left
  }
  return middle
}

function genericPosition(entry, sideEntries) {
  const player = entry?.player ?? {}
  const detail = clean(player.detailedFieldPosition ?? '').toUpperCase()
  const field = clean(player.fieldPosition ?? player.nationalFieldPosition ?? '').toUpperCase()
  if (detail === 'FULL_BACK') return sidePos(entry, ['LD'], ['LE'], ['LD', 'LE'])
  if (detail === 'WINGER' && field === 'DEFENDER') return sidePos(entry, ['LD'], ['LE'], ['LD', 'LE'])
  if (detail === 'WINGER') return sidePos(entry, ['PD'], ['PE'], ['CA', 'PD', 'PE'])
  if (DETAIL_TO_POS.has(detail)) return [...DETAIL_TO_POS.get(detail)]
  if (!field || field === 'UNKNOWN') {
    return ancientPosByOrder(entry, sideEntries) ?? ['MEI']
  }
  if (field === 'GOALKEEPER') return ['GOL']
  if (field === 'DEFENDER') {
    const x = Number(entry?.fieldCoordinate?.x)
    if (Number.isFinite(x)) {
      if (x < 180) return ['LD']
      if (x > 820) return ['LE']
      if (x > 350 && x < 700) return ['ZAG']
    }
    if (!sideEntries) return ['ZAG', 'LD', 'LE']
    const defenders = sideEntries.filter((e) => clean(e?.player?.fieldPosition ?? '').toUpperCase() === 'DEFENDER')
    const idx = Math.max(0, defenders.indexOf(entry))
    if (defenders.length >= 4) {
      if (idx === 0) return ['LD']
      if (idx === defenders.length - 1) return ['LE']
    }
    return ['ZAG']
  }
  if (field === 'MIDFIELDER') {
    const x = Number(entry?.fieldCoordinate?.x)
    if (Number.isFinite(x)) {
      if (x < 250) return ['PD', 'MEI']
      if (x > 750) return ['PE', 'MEI']
    }
    if (!sideEntries) return ['VOL', 'MEI']
    const mids = sideEntries.filter((e) => clean(e?.player?.fieldPosition ?? '').toUpperCase() === 'MIDFIELDER')
    const idx = Math.max(0, mids.indexOf(entry))
    if (mids.length >= 4) {
      if (idx === 0) return ['PD', 'MEI']
      if (idx === mids.length - 1) return ['PE', 'MEI']
    }
    return idx === 0 ? ['VOL'] : ['MEI']
  }
  if (field === 'FORWARD') {
    const x = Number(entry?.fieldCoordinate?.x)
    if (Number.isFinite(x)) {
      if (x < 450) return ['PD']
      if (x > 550) return ['PE']
      return ['CA']
    }
    if (!sideEntries) return ['CA', 'PD', 'PE']
    const forwards = sideEntries.filter((e) => clean(e?.player?.fieldPosition ?? '').toUpperCase() === 'FORWARD')
    const idx = Math.max(0, forwards.indexOf(entry))
    if (forwards.length >= 3) {
      if (idx === 0) return ['PD']
      if (idx === forwards.length - 1) return ['PE']
    }
    return ['CA']
  }
  return ancientPosByOrder(entry, sideEntries) ?? ['MEI']
}

function mergePos(existing, incoming) {
  if (existing.includes('GOL') || incoming.includes('GOL')) return ['GOL']
  const order = ['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA']
  return [...new Set([...existing, ...incoming])].sort((a, b) => order.indexOf(a) - order.indexOf(b))
}

function roleRank(role) {
  return role === 'titular' ? 3 : role === 'rodizio' ? 2 : 1
}

async function collectPlayers({ year, club, kind, matches, finals, team }) {
  const teamId = team.id
  const finalIds = new Set(finals.map((f) => String(f.id)))
  const relevant = matches
    .filter((m) => sideForMatch(m, teamId))
    .sort((a, b) => {
      const af = finalIds.has(String(a.id)) ? 1 : 0
      const bf = finalIds.has(String(b.id)) ? 1 : 0
      if (af !== bf) return bf - af
      return String(b.kickOffTime?.date ?? '').localeCompare(String(a.kickOffTime?.date ?? ''))
    })
  const byKey = new Map()
  let fetched = 0
  for (const match of relevant) {
    const lineup = await lineups(match.id)
    fetched++
    if (!lineup) continue
    const side = sideForMatch(match, teamId)
    const teamLineup = sideFromLineup(lineup, side)
    const field = Array.isArray(teamLineup?.field) ? teamLineup.field : []
    const bench = Array.isArray(teamLineup?.bench) ? teamLineup.bench : []
    const matchIsFinal = finalIds.has(String(match.id))
    for (const [group, entries] of [['field', field], ['bench', bench]]) {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        const name = entryName(entry)
        if (!name || /^unknown$/i.test(name) || /^player$/i.test(name)) continue
        const key = baseNorm(name)
        const role = group === 'field' ? (matchIsFinal ? 'titular' : 'rodizio') : 'reserva'
        const pos = genericPosition(entry, group === 'field' ? field : null)
        const starterOrder = group === 'field' && matchIsFinal ? i : 99
        const existing = byKey.get(key)
        if (existing) {
          existing.pos = mergePos(existing.pos, pos)
          if (roleRank(role) > roleRank(existing.role)) existing.role = role
          existing.starterOrder = Math.min(existing.starterOrder, starterOrder)
          existing.seen++
        } else {
          byKey.set(key, { name, pos, role, starterOrder, seen: 1 })
        }
      }
    }
    const players = [...byKey.values()]
    const hasKeeper = players.some((p) => p.pos.includes('GOL'))
    const outfield = players.filter((p) => !p.pos.includes('GOL')).length
    const target = year < 1990 ? 16 : 22
    if (players.length >= MAX_PLAYERS || (players.length >= target && hasKeeper && outfield >= 10)) break
    if (fetched >= 14 && players.length >= 11 && hasKeeper) break
  }
  let players = [...byKey.values()]
  players.sort((a, b) => {
    const rr = roleRank(b.role) - roleRank(a.role)
    if (rr) return rr
    if (a.starterOrder !== b.starterOrder) return a.starterOrder - b.starterOrder
    return b.seen - a.seen || a.name.localeCompare(b.name)
  })
  players = players.slice(0, MAX_PLAYERS)
  const shaped = softenSquadRatings(players.map((p) => ({
    name: p.name,
    pos: positionOverride(p.name, club) ?? p.pos,
    overall: ratingFor(kind, year, p.role, p.starterOrder, p.name, club),
    facts: { role: p.role, legado: legacyText(year, club, p.name, p.role) },
  })), kind)
  const hasKeeper = shaped.some((p) => p.pos.includes('GOL'))
  if (shaped.length < 11 || !hasKeeper) {
    throw new Error(`${club} ${year} has insufficient players: ${shaped.length}, keeper=${hasKeeper}`)
  }
  return shaped
}

async function buildSquad({ year, club: rawClub, kind, compId }) {
  const club = canonicalName(rawClub)
  const info = await findFinalInfo(compId, year, [club])
  const team = findTeam(info.finals, club)
  const finalClub = club || canonicalName(teamName(team))
  const players = await collectPlayers({ year, club: finalClub, kind, matches: info.matches, finals: info.finals, team })
  return {
    id: `${year}-${slug(finalClub)}`,
    year,
    club: finalClub,
    shortName: shortName(finalClub, team),
    title: titleText(year, kind),
    titleType: kind,
    league: 'champions',
    colors: colors(finalClub),
    curiosity: curiosity(year, finalClub, kind),
    players,
  }
}

function localTottenham1961() {
  const file = path.join(root, 'src/data/squads/english/1961-tottenham.json')
  const src = JSON.parse(fs.readFileSync(file, 'utf8'))
  const club = 'Tottenham Hotspur'
  return {
    id: '1961-tottenham-hotspur',
    year: 1961,
    club,
    shortName: 'TOT',
    title: titleText(1961, 'euroguest'),
    titleType: 'euroguest',
    league: 'champions',
    colors: colors(club),
    curiosity: curiosity(1961, club, 'euroguest'),
    players: src.players.map((p) => ({
      name: clean(p.name),
      pos: p.pos,
      overall: p.overall,
      facts: {
        role: p.facts?.role ?? 'rodizio',
        legado: typeof p.facts?.legado === 'string'
          ? clean(p.facts.legado)
          : (p.facts?.legado ?? legacyText(1961, club, clean(p.name), p.facts?.role ?? 'rodizio')),
      },
    })),
  }
}

async function ajax2017Guest() {
  const info = await findFinalInfo(COMP.UEL, 2017, ['Ajax'])
  const team = findTeam(info.finals, 'Ajax')
  const players = await collectPlayers({ year: 2017, club: 'Ajax', kind: 'euroguest', matches: info.matches, finals: info.finals, team })
  return {
    id: '2017-ajax',
    year: 2017,
    club: 'Ajax',
    shortName: shortName('Ajax', team),
    title: titleText(2017, 'euroguest'),
    titleType: 'euroguest',
    league: 'champions',
    colors: colors('Ajax'),
    curiosity: curiosity(2017, 'Ajax', 'euroguest'),
    players,
  }
}

async function main() {
  const rawSquads = []
  let done = 0
  const total = UCL_FINALS.length * 2 + EUROPA_WINNERS.length + NOTABLES.length
  for (const [year, winner, runnerUp] of UCL_FINALS) {
    rawSquads.push(await buildSquad({ year, club: winner, kind: 'champions', compId: COMP.UCL }))
    rawSquads.push(await buildSquad({ year, club: runnerUp, kind: 'championsrunnerup', compId: COMP.UCL }))
    done += 2
    if (done % 10 === 0) console.log(`built ${done}/${total}: UCL ${year}`)
  }
  for (const [year, club] of EUROPA_WINNERS) {
    rawSquads.push(await buildSquad({ year, club, kind: 'europaleague', compId: COMP.UEL }))
    done++
    if (done % 10 === 0) console.log(`built ${done}/${total}: UEL ${year}`)
  }
  for (const [year, club] of NOTABLES) {
    if (year === 1961 && sameClub(club, 'Tottenham Hotspur')) {
      rawSquads.push(localTottenham1961())
    } else if (year === 2017 && sameClub(club, 'Ajax')) {
      rawSquads.push(await ajax2017Guest())
    } else if ((year === 2002 && sameClub(club, 'Real Madrid')) || (year === 2011 && sameClub(club, 'Porto'))) {
      rawSquads.push(await buildSquad({ year, club, kind: 'euroguest', compId: year === 2002 ? COMP.UCL : COMP.UEL }))
    } else {
      rawSquads.push(await buildSquad({ year, club, kind: 'euroguest', compId: COMP.ECWC }))
    }
    done++
    if (done % 10 === 0) console.log(`built ${done}/${total}: notable ${year}`)
  }

  const seen = new Set()
  const squads = []
  for (const squad of rawSquads) {
    if (seen.has(squad.id)) continue
    seen.add(squad.id)
    squads.push(squad)
  }

  const placeholder = /\b(?:GK|CB|FB|DM|CM|AM|RW|LW|ST|FW)\d?\b|\b\d{4}\s+(?:GK|CB|FB|DM|CM|AM|RW|LW|ST|FW)/
  const badNames = []
  for (const squad of squads) {
    if (squad.players.length < 11) throw new Error(`${squad.id} has ${squad.players.length} players`)
    if (!squad.players.some((p) => p.pos.includes('GOL'))) throw new Error(`${squad.id} has no goalkeeper`)
    for (const p of squad.players) if (placeholder.test(p.name)) badNames.push(`${squad.id}: ${p.name}`)
  }
  if (badNames.length) throw new Error(`Placeholder names remain:\n${badNames.join('\n')}`)

  const out = `// Lazy chunk: European Cup/Champions finalists, UEFA Cup/Europa League winners and historic European guests.\n// Player names are generated from UEFA match lineups/campaign sheets, not synthetic placeholders.\nimport type { Squad } from './types'\n\nexport const SQUADS: Squad[] = ${JSON.stringify(squads, null, 2)}\n`
  fs.writeFileSync(sourcePath, out)
  const players = squads.reduce((sum, s) => sum + s.players.length, 0)
  console.log(`wrote ${squads.length} squads / ${players} players to ${path.relative(root, sourcePath)}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
