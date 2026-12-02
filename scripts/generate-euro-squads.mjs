import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ROSTERS_PATH = join(ROOT, 'data-sources/euro/rosters.json')
const EDITIONS_PATH = join(ROOT, 'data-sources/euro/editions.json')
const OUTPUT_DIR = join(ROOT, 'src/data/squads/euro')
const REPORT_PATH = join(ROOT, 'data-sources/euro/generation-report.md')

const rosters = JSON.parse(readFileSync(ROSTERS_PATH, 'utf8'))
const editions = JSON.parse(readFileSync(EDITIONS_PATH, 'utf8'))

const VALID_POSITIONS = new Set(['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA'])
const COARSE_FALLBACK = { GK: 'GOL', DF: 'ZAG', MF: 'MEI', FW: 'CA' }
const CLASSIC_NUMBERING = { 1: 'GOL', 2: 'LD', 3: 'LE', 11: 'PE' }

const TEAM_CODES = {
  'Soviet Union': 'URS',
  Yugoslavia: 'YUG',
  Spain: 'ESP',
  England: 'ENG',
  Italy: 'ITA',
  'West Germany': 'FRG',
  Czechoslovakia: 'TCH',
  Netherlands: 'NED',
  Belgium: 'BEL',
  Denmark: 'DEN',
  France: 'FRA',
  Sweden: 'SWE',
  Germany: 'GER',
  'Czech Republic': 'CZE',
  Greece: 'GRE',
  Portugal: 'POR',
  Russia: 'RUS',
  Wales: 'WAL',
  Iceland: 'ISL',
  Albania: 'ALB',
  Austria: 'AUT',
  Bulgaria: 'BUL',
  CIS: 'CIS',
  Croatia: 'CRO',
  'FR Yugoslavia': 'FRY',
  Finland: 'FIN',
  Georgia: 'GEO',
  Hungary: 'HUN',
  Latvia: 'LVA',
  'North Macedonia': 'MKD',
  'Northern Ireland': 'NIR',
  Norway: 'NOR',
  Poland: 'POL',
  'Republic of Ireland': 'IRL',
  Romania: 'ROU',
  Scotland: 'SCO',
  Serbia: 'SRB',
  Slovakia: 'SVK',
  Slovenia: 'SVN',
  Switzerland: 'SUI',
  Turkey: 'TUR',
  Ukraine: 'UKR',
}

// The first 16 entries are copied verbatim from the named `selecoes` precedent. The remaining
// three use the two non-white colours of the national flag (or blue/white for Greece).
const TEAM_COLORS = {
  'Soviet Union': { primary: '#CC0000', secondary: '#FFFFFF' }, // 1966-ussr
  Yugoslavia: { primary: '#003893', secondary: '#C8102E' }, // yugoslavia-1990
  Spain: { primary: '#C60B1E', secondary: '#FFC400' }, // 2010-spain
  England: { primary: '#FFFFFF', secondary: '#CF081F' }, // england-1990
  Italy: { primary: '#0066B2', secondary: '#FFFFFF' }, // 2006-italy
  'West Germany': { primary: '#FFFFFF', secondary: '#000000' }, // 1990-west-germany
  Czechoslovakia: { primary: '#D7141A', secondary: '#FFFFFF' }, // 1962-czechoslovakia
  Netherlands: { primary: '#FF7F00', secondary: '#21468B' }, // 2010-netherlands
  Belgium: { primary: '#ED2939', secondary: '#FDDA24' }, // belgium-2018
  Denmark: { primary: '#C8102E', secondary: '#FFFFFF' }, // denmark-1998
  France: { primary: '#002395', secondary: '#FFFFFF' }, // 2022-france
  Sweden: { primary: '#FFCD00', secondary: '#005293' }, // sweden-1994
  Germany: { primary: '#FFFFFF', secondary: '#000000' }, // 2014-germany
  Portugal: { primary: '#DA291C', secondary: '#046A38' }, // 1966-portugal
  Wales: { primary: '#D5001C', secondary: '#FFFFFF' }, // wales-1958
  Iceland: { primary: '#003897', secondary: '#D72828' }, // iceland-2018
  'Czech Republic': { primary: '#D7141A', secondary: '#11457E' },
  Greece: { primary: '#0D5EAF', secondary: '#FFFFFF' },
  Russia: { primary: '#D52B1E', secondary: '#0039A6' },
  Albania: { primary: '#E41E20', secondary: '#000000' },
  Austria: { primary: '#ED2939', secondary: '#FFFFFF' },
  Bulgaria: { primary: '#FFFFFF', secondary: '#00966E' },
  CIS: { primary: '#DA291C', secondary: '#FFFFFF' },
  Croatia: { primary: '#FF0000', secondary: '#171796' },
  'FR Yugoslavia': { primary: '#0C4076', secondary: '#C6363C' },
  Finland: { primary: '#FFFFFF', secondary: '#002F6C' },
  Georgia: { primary: '#FFFFFF', secondary: '#DA291C' },
  Hungary: { primary: '#CD2A3E', secondary: '#436F4D' },
  Latvia: { primary: '#9E3039', secondary: '#FFFFFF' },
  'North Macedonia': { primary: '#D20000', secondary: '#FFE600' },
  'Northern Ireland': { primary: '#00843D', secondary: '#FFFFFF' },
  Norway: { primary: '#BA0C2F', secondary: '#00205B' },
  Poland: { primary: '#FFFFFF', secondary: '#DC143C' },
  'Republic of Ireland': { primary: '#169B62', secondary: '#FFFFFF' },
  Romania: { primary: '#FCD116', secondary: '#002B7F' },
  Scotland: { primary: '#0065BD', secondary: '#FFFFFF' },
  Serbia: { primary: '#C6363C', secondary: '#0C4076' },
  Slovakia: { primary: '#0B4EA2', secondary: '#FFFFFF' },
  Slovenia: { primary: '#FFFFFF', secondary: '#005DA4' },
  Switzerland: { primary: '#D52B1E', secondary: '#FFFFFF' },
  Turkey: { primary: '#E30A17', secondary: '#FFFFFF' },
  Ukraine: { primary: '#FFD500', secondary: '#0057B7' },
}

const COUNTRY_TOKEN_TO_CODE = {
  ...Object.fromEntries(Object.entries(TEAM_CODES).map(([team, code]) => [team, code])),
  URS: 'URS',
  YUG: 'YUG',
  ESP: 'ESP',
  ENG: 'ENG',
  ITA: 'ITA',
  FRG: 'FRG',
  TCH: 'TCH',
  NED: 'NED',
  BEL: 'BEL',
  DEN: 'DEN',
  FRA: 'FRA',
  SWE: 'SWE',
  GER: 'GER',
  CZE: 'CZE',
  GRE: 'GRE',
  POR: 'POR',
  RUS: 'RUS',
  WAL: 'WAL',
  ISL: 'ISL',
}

function stripDisambiguation(value) {
  return String(value ?? '')
    .replace(/^\[\[/u, '')
    .replace(/\s+\([^()]*\)\s*$/u, '')
    .trim()
}

function slugify(value) {
  return value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

function numberFromSource(value) {
  const parsed = Number.parseInt(String(value ?? '').trim(), 10)
  return Number.isFinite(parsed) ? parsed : 0
}

function editionLists(year) {
  const facts = editions[String(year)]?.facts
  if (!facts) throw new Error(`Missing edition metadata for ${year}`)
  return {
    facts,
    topScorers: new Set((facts.top_scorer ?? []).map(stripDisambiguation)),
    playersOfTournament: new Set((facts.player_of_tournament ?? []).map(stripDisambiguation)),
  }
}

function outcomeFor(team, facts) {
  const code = TEAM_CODES[team]
  if (!code) throw new Error(`Missing three-letter code for ${team}`)
  const champion = COUNTRY_TOKEN_TO_CODE[facts.champion]
  const runnerUp = COUNTRY_TOKEN_TO_CODE[facts.second]
  if (code === champion) return 'winner'
  if (code === runnerUp) return 'runnerup'
  return 'icon'
}

function titles(year, outcome) {
  if (outcome === 'winner') {
    return {
      pt: `Campeão da Eurocopa de ${year}`,
      en: `${year} European champions`,
      es: `Campeón de la Eurocopa de ${year}`,
    }
  }
  if (outcome === 'runnerup') {
    return {
      pt: `Vice-campeão da Eurocopa de ${year}`,
      en: `${year} European Championship runners-up`,
      es: `Subcampeón de la Eurocopa de ${year}`,
    }
  }
  return {
    pt: `Campanha histórica na Eurocopa de ${year}`,
    en: `Historic ${year} European Championship campaign`,
    es: `Campaña histórica en la Eurocopa de ${year}`,
  }
}

function outcomeSentence(year, outcome) {
  if (outcome === 'winner') {
    return {
      pt: `Esta seleção foi campeã da Eurocopa de ${year}.`,
      en: `This team won the ${year} European Championship.`,
      es: `Esta selección fue campeona de la Eurocopa de ${year}.`,
    }
  }
  if (outcome === 'runnerup') {
    return {
      pt: `Esta seleção terminou como vice-campeã da Eurocopa de ${year}.`,
      en: `This team finished as runners-up at the ${year} European Championship.`,
      es: `Esta selección terminó como subcampeona de la Eurocopa de ${year}.`,
    }
  }
  return {
    pt: `Esta seleção disputou a Eurocopa de ${year} em uma campanha histórica.`,
    en: `This team contested the ${year} European Championship in a historic campaign.`,
    es: `Esta selección disputó la Eurocopa de ${year} en una campaña histórica.`,
  }
}

function curiosityFor(roster, outcome, topScorers, playersOfTournament) {
  const first = outcomeSentence(roster.year, outcome)
  const playerRows = roster.players.map((player) => ({
    ...player,
    outputName: stripDisambiguation(player.name),
  }))
  const playerOfTournament = playerRows.find((player) => playersOfTournament.has(player.outputName))
  const topScorer = playerRows.find((player) => topScorers.has(player.outputName))

  if (playerOfTournament && topScorer && playerOfTournament.outputName === topScorer.outputName) {
    const name = playerOfTournament.outputName
    return {
      pt: `${first.pt} ${name} foi eleito o melhor jogador do torneio e terminou entre os artilheiros da edição.`,
      en: `${first.en} ${name} was named player of the tournament and finished among the edition's top scorers.`,
      es: `${first.es} ${name} fue elegido mejor jugador del torneo y terminó entre los máximos goleadores de la edición.`,
    }
  }
  if (playerOfTournament) {
    const name = playerOfTournament.outputName
    return {
      pt: `${first.pt} ${name} foi eleito o melhor jogador do torneio.`,
      en: `${first.en} ${name} was named player of the tournament.`,
      es: `${first.es} ${name} fue elegido mejor jugador del torneo.`,
    }
  }
  if (topScorer) {
    const name = topScorer.outputName
    return {
      pt: `${first.pt} O elenco tinha ${name}, um dos artilheiros da edição.`,
      en: `${first.en} The squad included ${name}, one of the edition's top scorers.`,
      es: `${first.es} La plantilla incluía a ${name}, uno de los máximos goleadores de la edición.`,
    }
  }

  const mostCapped = playerRows
    .map((player, sourceIndex) => ({ player, sourceIndex, caps: numberFromSource(player.caps) }))
    .sort((a, b) => b.caps - a.caps || a.sourceIndex - b.sourceIndex)[0]
  if (!mostCapped) return first
  const { outputName: name } = mostCapped.player
  const { caps } = mostCapped
  return {
    pt: `${first.pt} O elenco incluía ${name}, que chegou ao torneio com ${caps} jogos pela seleção.`,
    en: `${first.en} The squad included ${name}, who entered the tournament with ${caps} international caps.`,
    es: `${first.es} La plantilla incluía a ${name}, que llegó al torneo con ${caps} partidos internacionales.`,
  }
}

function cleanedFine(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?>/giu, ', ')
    .replace(/<ref[\s\S]*$/iu, '')
    .replace(/\{\{(?:flatlist|hlist)[\s\S]*$/iu, '')
    .trim()
    .toLowerCase()
}

function sourcedPositions(fine) {
  const value = cleanedFine(fine)
  if (!value) return null

  const positions = []
  const add = (position) => {
    if (!VALID_POSITIONS.has(position)) throw new Error(`Invalid mapped position: ${position}`)
    if (!positions.includes(position)) positions.push(position)
  }

  if (/\bgoalkeeper\b/u.test(value)) add('GOL')
  if (/\b(?:centre|center)[ -]?(?:back|half)\b|\bcentral defender\b/u.test(value)) add('ZAG')
  if (/\b(?:sweeper|libero)\b/u.test(value)) add('ZAG')
  if (/\bleft[ -]?(?:back|wing[ -]?back)\b/u.test(value)) add('LE')
  if (/\bright[ -]?(?:back|wing[ -]?back)\b/u.test(value)) add('LD')
  if (/\bdefensive midfielder\b|\bdeep-lying playmaker\b/u.test(value)) add('VOL')
  if (/\b(?:attacking|central) midfielder\b|\bcentral midfielder\b/u.test(value)) add('MEI')
  if (/\bleft midfielder\b|\bleft winger\b/u.test(value)) add('PE')
  if (/\bright midfielder\b|\bright winger\b/u.test(value)) add('PD')
  if (/\b(?:striker|centre forward|center forward|second striker)\b/u.test(value)) add('CA')

  const hasSidedBack = positions.includes('LD') || positions.includes('LE')
  if (!hasSidedBack && /\b(?:full[ -]?back|wing[ -]?back)\b/u.test(value)) {
    add('LD')
    add('LE')
  }

  const hasSidedWinger = positions.includes('PD') || positions.includes('PE')
  if (!hasSidedWinger && /\bwinger\b/u.test(value)) {
    add('PD')
    add('PE')
  }

  return positions.length > 0 ? positions : null
}

function positionsFor(player) {
  const sourced = sourcedPositions(player.fine)
  if (sourced) {
    return { positions: sourced, kind: 'sourced', signal: String(player.fine).trim() }
  }

  const shirt = numberFromSource(player.no)
  const shirtPosition = CLASSIC_NUMBERING[shirt]
  const shirtMatchesCoarse = shirt === 1
    ? player.coarse === 'GK'
    : shirt === 2 || shirt === 3
      ? player.coarse === 'DF'
      : shirt === 11
        ? player.coarse === 'MF' || player.coarse === 'FW'
        : false
  if (shirtPosition && shirtMatchesCoarse) {
    return { positions: [shirtPosition], kind: 'inferred-shirt', signal: `shirt number ${shirt}` }
  }

  const fallback = COARSE_FALLBACK[player.coarse]
  if (!fallback) throw new Error(`Unknown coarse position ${player.coarse} for ${player.name}`)
  return { positions: [fallback], kind: 'inferred-coarse', signal: `coarse ${player.coarse}` }
}

function starterScore(player, topScorers, playersOfTournament) {
  const shirt = numberFromSource(player.no)
  const classicShirtBonus = shirt >= 1 && shirt <= 11 ? 30 : 0
  const name = stripDisambiguation(player.name)
  const tournamentRecognition = topScorers.has(name) || playersOfTournament.has(name) ? 80 : 0
  return classicShirtBonus
    + numberFromSource(player.caps) * 2
    + numberFromSource(player.goals) * 3
    + tournamentRecognition
}

function likelyStarterIndexes(players, topScorers, playersOfTournament) {
  const desiredByCoarse = { GK: 1, DF: 4, MF: 3, FW: 3 }
  const selected = new Set()
  for (const [coarse, desired] of Object.entries(desiredByCoarse)) {
    const candidates = players
      .map((player, sourceIndex) => ({ player, sourceIndex }))
      .filter(({ player }) => player.coarse === coarse)
      .sort((a, b) => (
        starterScore(b.player, topScorers, playersOfTournament)
        - starterScore(a.player, topScorers, playersOfTournament)
      ) || a.sourceIndex - b.sourceIndex)
    for (const candidate of candidates.slice(0, desired)) selected.add(candidate.sourceIndex)
  }

  if (selected.size < 11) {
    const remaining = players
      .map((player, sourceIndex) => ({ player, sourceIndex }))
      .filter(({ sourceIndex }) => !selected.has(sourceIndex))
      .sort((a, b) => (
        starterScore(b.player, topScorers, playersOfTournament)
        - starterScore(a.player, topScorers, playersOfTournament)
      ) || a.sourceIndex - b.sourceIndex)
    for (const candidate of remaining) {
      selected.add(candidate.sourceIndex)
      if (selected.size === 11) break
    }
  }
  if (selected.size !== 11) throw new Error(`Could not infer an XI from a ${players.length}-player roster`)
  return selected
}

function squadStrengthSignal(roster) {
  const signals = roster.players
    .map((player) => Math.log2(numberFromSource(player.caps) + 1))
    .sort((a, b) => b - a)
    .slice(0, Math.min(14, roster.players.length))
  return signals.reduce((sum, signal) => sum + signal, 0) / signals.length
}

const strengthByYear = new Map()
for (const roster of Object.values(rosters)) {
  const entries = strengthByYear.get(roster.year) ?? []
  entries.push(squadStrengthSignal(roster))
  strengthByYear.set(roster.year, entries)
}

const CURATED_SQUAD_IDS = new Set([
  '1960-soviet-union',
  '1960-yugoslavia',
  '1964-soviet-union',
  '1964-spain',
  '1968-england',
  '1968-italy',
  '1968-yugoslavia',
  '1972-soviet-union',
  '1972-west-germany',
  '1976-czechoslovakia',
  '1976-netherlands',
  '1976-west-germany',
  '1980-belgium',
  '1980-west-germany',
  '1984-denmark',
  '1984-france',
  '1984-spain',
  '1988-netherlands',
  '1988-soviet-union',
  '1992-denmark',
  '1992-germany',
  '1992-sweden',
  '1996-czech-republic',
  '1996-england',
  '1996-germany',
  '2000-france',
  '2000-italy',
  '2000-netherlands',
  '2004-czech-republic',
  '2004-greece',
  '2004-portugal',
  '2008-germany',
  '2008-russia',
  '2008-spain',
  '2012-germany',
  '2012-italy',
  '2012-spain',
  '2016-france',
  '2016-iceland',
  '2016-portugal',
  '2016-wales',
  '2020-denmark',
  '2020-england',
  '2020-italy',
  '2024-england',
  '2024-spain',
])

function targetMean(roster, outcome) {
  // Curated sides (finalists and the campaigns worth remembering) keep their historic weight.
  // Everyone else went out in the group stage: rating them near a runner-up is what made the
  // draft pool top-heavy, with no zebras left to draw.
  const curated = CURATED_SQUAD_IDS.has(`${roster.year}-${slugify(roster.team)}`)
  const base = outcome === 'winner' ? 81
    : outcome === 'runnerup' ? 78.5
    : curated ? 77.5
    : 76
  const strengths = strengthByYear.get(roster.year)
  const signal = squadStrengthSignal(roster)
  const min = Math.min(...strengths)
  const max = Math.max(...strengths)
  const relative = max === min ? 0 : ((signal - min) / (max - min)) * 2 - 1
  return Math.round((base + relative) * 2) / 2
}

function playerRatingSignal(player, role, artilheiro, bolaDeOuro) {
  const caps = numberFromSource(player.caps)
  const goals = numberFromSource(player.goals)
  return Math.log2(caps + 1) * 2
    + Math.log2(goals + 1) * 1.5
    + (role === 'titular' ? 2.5 : -1)
    + (artilheiro ? 5 : 0)
    + (bolaDeOuro ? 6 : 0)
}

function rebalanceRatings(rows, target, minimums = new Map()) {
  const desiredSum = Math.round(target * rows.length)
  let currentSum = rows.reduce((sum, row) => sum + row.overall, 0)
  const ascending = [...rows].sort((a, b) => a.ratingSignal - b.ratingSignal || a.sourceIndex - b.sourceIndex)
  const descending = [...ascending].reverse()
  let guard = 0

  while (currentSum !== desiredSum && guard++ < 10000) {
    const candidates = currentSum < desiredSum ? descending : ascending
    let changed = false
    for (const row of candidates) {
      const minimum = minimums.get(row.sourceIndex) ?? 68
      if (currentSum < desiredSum && row.overall < 96) {
        row.overall += 1
        currentSum += 1
        changed = true
      } else if (currentSum > desiredSum && row.overall > minimum) {
        row.overall -= 1
        currentSum -= 1
        changed = true
      }
      if (currentSum === desiredSum) break
    }
    if (!changed) throw new Error(`Could not rebalance ratings to mean ${target}`)
  }
}

function calibratedNetherlands1988(rows) {
  const overrides = new Map([
    ['Marco van Basten', 93],
    ['Ruud Gullit', 92],
    ['Frank Rijkaard', 88],
    ['Ronald Koeman', 87],
    ['Hans van Breukelen', 82],
  ])
  const lockedIndexes = new Set()
  for (const row of rows) {
    const override = overrides.get(row.outputName)
    if (override !== undefined) {
      row.overall = override
      lockedIndexes.add(row.sourceIndex)
      continue
    }
    const capBand = Math.min(2, Math.floor(Math.log2(numberFromSource(row.source.caps) + 1) / 2))
    row.overall = row.role === 'titular' ? 76 + capBand * 2 : 70 + capBand
    row.overall = row.role === 'titular'
      ? Math.min(82, Math.max(76, row.overall))
      : Math.min(72, Math.max(70, row.overall))
  }

  const floorRow = [...rows]
    .filter((row) => !lockedIndexes.has(row.sourceIndex) && row.role === 'reserva')
    .sort((a, b) => a.ratingSignal - b.ratingSignal || a.sourceIndex - b.sourceIndex)[0]
  if (!floorRow) throw new Error('The supplied 1988 Netherlands calibration requires a reserve floor')
  floorRow.overall = 70
  lockedIndexes.add(floorRow.sourceIndex)

  const desiredSum = 79 * rows.length
  let currentSum = rows.reduce((sum, row) => sum + row.overall, 0)
  const adjustable = [...rows]
    .filter((row) => !lockedIndexes.has(row.sourceIndex))
    .sort((a, b) => b.ratingSignal - a.ratingSignal || a.sourceIndex - b.sourceIndex)
  let guard = 0
  while (currentSum !== desiredSum && guard++ < 10000) {
    let changed = false
    for (const row of currentSum < desiredSum ? adjustable : [...adjustable].reverse()) {
      const minimum = row.role === 'titular' ? 76 : 70
      const maximum = row.role === 'titular' ? 82 : 72
      if (currentSum < desiredSum && row.overall < maximum) {
        row.overall += 1
        currentSum += 1
        changed = true
      } else if (currentSum > desiredSum && row.overall > minimum) {
        row.overall -= 1
        currentSum -= 1
        changed = true
      }
      if (currentSum === desiredSum) break
    }
    if (!changed) throw new Error('Could not satisfy the supplied 1988 Netherlands calibration')
  }
}

function ratePlayers(roster, topScorers, playersOfTournament, starters, target) {
  const rows = roster.players.map((player, sourceIndex) => {
    const outputName = stripDisambiguation(player.name)
    const role = starters.has(sourceIndex) ? 'titular' : 'reserva'
    const artilheiro = topScorers.has(outputName)
    const bolaDeOuro = playersOfTournament.has(outputName)
    return {
      source: player,
      sourceIndex,
      outputName,
      role,
      artilheiro,
      bolaDeOuro,
      ratingSignal: playerRatingSignal(player, role, artilheiro, bolaDeOuro),
      overall: 0,
    }
  })

  const meanSignal = rows.reduce((sum, row) => sum + row.ratingSignal, 0) / rows.length
  const variance = rows.reduce((sum, row) => sum + (row.ratingSignal - meanSignal) ** 2, 0) / rows.length
  const deviation = Math.sqrt(variance) || 1
  for (const row of rows) {
    // A weak side is weak on average, not uniformly: Bulgaria had Stoichkov and Latvia had
    // Verpakovskis. Widening the spread for group-stage squads keeps the low mean while letting
    // their one real star rate like a star, instead of flattening the whole roster.
    const spread = CURATED_SQUAD_IDS.has(`${roster.year}-${slugify(roster.team)}`) ? 4.5 : 6
    row.overall = Math.round(target + ((row.ratingSignal - meanSignal) / deviation) * spread)
    row.overall = Math.min(96, Math.max(68, row.overall))
  }

  const minimums = new Map()
  for (const row of rows) {
    if (row.artilheiro) minimums.set(row.sourceIndex, Math.ceil(target) + 7)
    if (row.bolaDeOuro) minimums.set(row.sourceIndex, Math.ceil(target) + 9)
    const minimum = minimums.get(row.sourceIndex)
    if (minimum !== undefined) row.overall = Math.max(row.overall, minimum)
  }

  if (roster.year === 1988 && roster.team === 'Netherlands') {
    calibratedNetherlands1988(rows)
  } else {
    rebalanceRatings(rows, target, minimums)
  }
  return rows
}

function reportLineForPosition(row) {
  const positions = row.position.positions.join('/')
  if (row.position.kind === 'sourced') {
    const fine = row.position.signal.replace(/\s+/g, ' ').replace(/`/g, "'")
    return `  - ${row.outputName} — sourced from fine position "${fine}" → ${positions}`
  }
  if (row.position.kind === 'inferred-shirt') {
    return `  - ${row.outputName} — inferred from ${row.position.signal} → ${positions}`
  }
  return `  - ${row.outputName} — inferred from ${row.position.signal} fallback → ${positions}`
}

mkdirSync(OUTPUT_DIR, { recursive: true })

const generated = []
const reportSections = []
const totals = { sourced: 0, inferredShirt: 0, inferredCoarse: 0 }

// Only sides that reached the knockout stage stay in the pool. Group-stage exits made the
// draft feel like ballast: weak AND storyless. Encoded as data so the cut is reviewable —
// 1960-1976 the finals WERE the knockout, so all four participants of those editions count.
const KNOCKOUT_STAGE_KEYS = new Set([
  '1960-Czechoslovakia',
  '1960-France',
  '1960-Soviet Union',
  '1960-Yugoslavia',
  '1964-Denmark',
  '1964-Hungary',
  '1964-Soviet Union',
  '1964-Spain',
  '1968-England',
  '1968-Italy',
  '1968-Soviet Union',
  '1968-Yugoslavia',
  '1972-Belgium',
  '1972-Hungary',
  '1972-Soviet Union',
  '1972-West Germany',
  '1976-Czechoslovakia',
  '1976-Netherlands',
  '1976-West Germany',
  '1976-Yugoslavia',
  '1980-Belgium',
  '1980-Czechoslovakia',
  '1980-Italy',
  '1980-West Germany',
  '1984-Denmark',
  '1984-France',
  '1984-Portugal',
  '1984-Spain',
  '1988-Italy',
  '1988-Netherlands',
  '1988-Soviet Union',
  '1988-West Germany',
  '1992-Denmark',
  '1992-Germany',
  '1992-Netherlands',
  '1992-Sweden',
  '1996-Croatia',
  '1996-Czech Republic',
  '1996-England',
  '1996-France',
  '1996-Germany',
  '1996-Netherlands',
  '1996-Portugal',
  '1996-Spain',
  '2000-FR Yugoslavia',
  '2000-France',
  '2000-Italy',
  '2000-Netherlands',
  '2000-Portugal',
  '2000-Romania',
  '2000-Spain',
  '2000-Turkey',
  '2004-Czech Republic',
  '2004-Denmark',
  '2004-England',
  '2004-France',
  '2004-Greece',
  '2004-Netherlands',
  '2004-Portugal',
  '2004-Sweden',
  '2008-Croatia',
  '2008-Germany',
  '2008-Italy',
  '2008-Netherlands',
  '2008-Portugal',
  '2008-Russia',
  '2008-Spain',
  '2008-Turkey',
  '2012-Czech Republic',
  '2012-England',
  '2012-France',
  '2012-Germany',
  '2012-Greece',
  '2012-Italy',
  '2012-Portugal',
  '2012-Spain',
  '2016-Belgium',
  '2016-Croatia',
  '2016-England',
  '2016-France',
  '2016-Germany',
  '2016-Hungary',
  '2016-Iceland',
  '2016-Italy',
  '2016-Northern Ireland',
  '2016-Poland',
  '2016-Portugal',
  '2016-Republic of Ireland',
  '2016-Slovakia',
  '2016-Spain',
  '2016-Switzerland',
  '2016-Wales',
  '2020-Austria',
  '2020-Belgium',
  '2020-Croatia',
  '2020-Czech Republic',
  '2020-Denmark',
  '2020-England',
  '2020-France',
  '2020-Germany',
  '2020-Italy',
  '2020-Netherlands',
  '2020-Portugal',
  '2020-Spain',
  '2020-Sweden',
  '2020-Switzerland',
  '2020-Ukraine',
  '2020-Wales',
  '2024-Austria',
  '2024-Belgium',
  '2024-Denmark',
  '2024-England',
  '2024-France',
  '2024-Georgia',
  '2024-Germany',
  '2024-Italy',
  '2024-Netherlands',
  '2024-Portugal',
  '2024-Romania',
  '2024-Slovakia',
  '2024-Slovenia',
  '2024-Spain',
  '2024-Switzerland',
  '2024-Turkey',
])

for (const [sourceKey, roster] of Object.entries(rosters)) {
  if (!KNOCKOUT_STAGE_KEYS.has(sourceKey)) continue
  if (!TEAM_CODES[roster.team]) throw new Error(`Missing team code for ${roster.team}`)
  if (!TEAM_COLORS[roster.team]) throw new Error(`Missing team colours for ${roster.team}`)
  if (roster.players.length < 11) throw new Error(`${sourceKey} has fewer than 11 players`)

  const { facts, topScorers, playersOfTournament } = editionLists(roster.year)
  const outcome = outcomeFor(roster.team, facts)
  const starters = likelyStarterIndexes(roster.players, topScorers, playersOfTournament)
  const target = targetMean(roster, outcome)
  const rated = ratePlayers(roster, topScorers, playersOfTournament, starters, target)
  const rows = rated.map((ratedRow) => {
    const position = positionsFor(ratedRow.source)
    if (position.kind === 'sourced') totals.sourced += 1
    else if (position.kind === 'inferred-shirt') totals.inferredShirt += 1
    else totals.inferredCoarse += 1
    return { ...ratedRow, position }
  })

  const id = `${roster.year}-${slugify(roster.team)}`
  const squad = {
    id,
    year: roster.year,
    club: roster.team,
    shortName: TEAM_CODES[roster.team],
    title: titles(roster.year, outcome),
    titleType: outcome === 'winner' ? 'eurowinner'
      : outcome === 'runnerup' ? 'eurorunnerup'
      : CURATED_SQUAD_IDS.has(id) ? 'euroicon' : 'europarticipant',
    league: 'euro',
    colors: TEAM_COLORS[roster.team],
    curiosity: curiosityFor(roster, outcome, topScorers, playersOfTournament),
    players: rows.map((row) => {
      const factsForPlayer = { role: row.role }
      if (row.artilheiro) factsForPlayer.artilheiro = true
      if (row.bolaDeOuro) factsForPlayer.bolaDeOuro = true
      return {
        name: row.outputName,
        pos: row.position.positions,
        overall: row.overall,
        facts: factsForPlayer,
      }
    }),
  }

  const ratings = rows.map((row) => row.overall)
  const mean = ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length
  const peak = Math.max(...ratings)
  const floor = Math.min(...ratings)
  const positionCounts = rows.reduce((counts, row) => {
    if (row.position.kind === 'sourced') counts.sourced += 1
    else if (row.position.kind === 'inferred-shirt') counts.inferredShirt += 1
    else counts.inferredCoarse += 1
    return counts
  }, { sourced: 0, inferredShirt: 0, inferredCoarse: 0 })
  generated.push({ id, squad, mean, peak, floor })
  reportSections.push([
    `## ${id} — ${roster.team}`,
    '',
    `Position sources: ${positionCounts.sourced} sourced; `
      + `${positionCounts.inferredShirt} inferred from shirt number; `
      + `${positionCounts.inferredCoarse} inferred from coarse fallback; `
      + `${positionCounts.inferredShirt + positionCounts.inferredCoarse} inferred total.`,
    '',
    ...rows.map(reportLineForPosition),
    '',
    `Overall: mean ${mean.toFixed(1)}, peak ${peak}, floor ${floor}.`,
  ].join('\n'))

  writeFileSync(join(OUTPUT_DIR, `${id}.json`), `${JSON.stringify(squad, null, 2)}\n`)
}

const keptRosters = Object.entries(rosters).filter(([key]) => KNOCKOUT_STAGE_KEYS.has(key))
const expected = keptRosters.length
if (generated.length !== expected) throw new Error(`Expected ${expected} squads, generated ${generated.length}`)
const expectedPlayers = keptRosters.reduce((sum, [, roster]) => sum + roster.players.length, 0)
if (generated.reduce((sum, row) => sum + row.squad.players.length, 0) !== expectedPlayers) {
  throw new Error(`Expected ${expectedPlayers} generated players`)
}

const report = [
  '# Euro squad generation report',
  '',
  'Generated deterministically from `rosters.json` and `editions.json`. A position is marked',
  '"sourced" only when the player article supplied a specific signal; generic or empty values use',
  'the documented shirt-number rule first and the conservative coarse-position fallback second.',
  '',
  `- Sourced positions: ${totals.sourced}`,
  `- Inferred from shirt number: ${totals.inferredShirt}`,
  `- Inferred from coarse fallback: ${totals.inferredCoarse}`,
  `- Total inferred positions: ${totals.inferredShirt + totals.inferredCoarse}`,
  '',
  '## Overall summary',
  '',
  '| Squad | Mean | Peak | Floor |',
  '|---|---:|---:|---:|',
  ...generated.map(({ id, mean, peak, floor }) => `| ${id} | ${mean.toFixed(1)} | ${peak} | ${floor} |`),
  '',
  ...reportSections,
  '',
].join('\n')

writeFileSync(REPORT_PATH, report)

console.log(
  `Generated ${generated.length} Euro squads (${generated.reduce((sum, row) => sum + row.squad.players.length, 0)} players): `
  + `${totals.sourced} sourced positions, ${totals.inferredShirt + totals.inferredCoarse} inferred positions.`,
)
