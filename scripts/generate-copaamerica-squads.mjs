import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = join(ROOT, 'data-sources/copaamerica')
const OUTPUT_DIR = join(ROOT, 'src/data/squads/copaamerica')
const args = process.argv.slice(2)
if (args.some(arg => arg !== '--prepare-anchors')) {
  console.error('Usage: node scripts/generate-copaamerica-squads.mjs [--prepare-anchors]')
  process.exit(1)
}
function readInput(file) {
  const path = join(SOURCE, file)
  if (!existsSync(path)) {
    console.error(`Missing ${path}. ${file === 'rosters.json' ? 'Run node scripts/fetch-copaamerica-sources.mjs, then review fetch-report.md.' : 'See data-sources/copaamerica/README.md for the preparation step.'}`)
    process.exit(1)
  }
  return JSON.parse(readFileSync(path, 'utf8'))
}
const rosters = readInput('rosters.json')
const editions = readInput('editions.json')
const VALID_POSITIONS = new Set(['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA'])
const COARSE_FALLBACK = { GK: 'GOL', DF: 'ZAG', MF: 'MEI', FW: 'CA' }
const CLASSIC_NUMBERING = { 1: 'GOL', 2: 'LD', 3: 'LE', 11: 'PE' }
const TEAM_CODES = {
  Argentina: 'ARG', Bolivia: 'BOL', Brazil: 'BRA', Chile: 'CHI', Colombia: 'COL',
  Ecuador: 'ECU', Paraguay: 'PAR', Peru: 'PER', Uruguay: 'URU', Venezuela: 'VEN',
  Mexico: 'MEX', 'United States': 'USA', Canada: 'CAN', 'Costa Rica': 'CRC', Panama: 'PAN',
  Jamaica: 'JAM', Honduras: 'HON', Japan: 'JPN', Qatar: 'QAT',
}
// These colours represent national kits. They are presentation choices.
const TEAM_COLORS = Object.fromEntries(Object.entries({
  Argentina: ['#75AADB', '#FFFFFF'], Bolivia: ['#007A33', '#FFFFFF'],
  Brazil: ['#FFDF00', '#009C3B'], Chile: ['#D52B1E', '#0039A6'],
  Colombia: ['#FCD116', '#003893'], Ecuador: ['#FFDD00', '#034EA2'],
  Paraguay: ['#D52B1E', '#FFFFFF'], Peru: ['#FFFFFF', '#D91023'],
  Uruguay: ['#5BC0EB', '#000000'], Venezuela: ['#800020', '#FFFFFF'],
  Mexico: ['#006847', '#CE1126'], 'United States': ['#FFFFFF', '#002868'],
  Canada: ['#FF0000', '#FFFFFF'], 'Costa Rica': ['#CE1126', '#002B7F'],
  Panama: ['#DA121A', '#072357'], Jamaica: ['#FED100', '#009B3A'],
  Honduras: ['#0073CF', '#FFFFFF'], Japan: ['#002B7F', '#FFFFFF'], Qatar: ['#8A1538', '#FFFFFF'],
}).map(([team, [primary, secondary]]) => [team, { primary, secondary }]))

function editionFor(roster) {
  const key = roster.edition ?? String(roster.year)
  const edition = editions[key]
  if (!edition || edition.year !== roster.year) throw new Error(`Missing or invalid edition: ${key}`)
  return { key, edition }
}
function squadId(roster) {
  return `copaamerica-${editionFor(roster).key}-${slugify(roster.team)}`
}
function outcomeFor(roster) {
  const { edition } = editionFor(roster)
  const selection = edition.squads.find(s => s.team === roster.team)
  if (!selection) throw new Error(`Unselected squad: ${roster.team} ${roster.year}`)
  if (selection.kind === 'winner' && edition.facts.champion !== roster.team) throw new Error(`Invalid champion: ${roster.team}`)
  if (selection.kind === 'runnerup' && edition.facts.second !== roster.team) throw new Error(`Invalid runner-up: ${roster.team}`)
  return selection.kind
}
function lore(roster, outcome) {
  const { edition } = editionFor(roster)
  const label = `${roster.year}${roster.year === 1959 ? ` (${edition.host})` : ''}`
  const title = outcome === 'winner'
    ? { pt: `Campeão da Copa América de ${label}`, en: `${label} Copa América champions`, es: `Campeón de la Copa América de ${label}` }
    : outcome === 'runnerup'
      ? { pt: `Vice-campeão da Copa América de ${label}`, en: `${label} Copa América runners-up`, es: `Subcampeón de la Copa América de ${label}` }
      : { pt: `Campanha histórica na Copa América de ${label}`, en: `Historic ${label} Copa América campaign`, es: `Campaña histórica en la Copa América de ${label}` }
  const curiosity = outcome === 'winner'
    ? { pt: `Esta seleção venceu a Copa América de ${label}.`, en: `This team won the ${label} Copa América.`, es: `Esta selección ganó la Copa América de ${label}.` }
    : outcome === 'runnerup'
      ? { pt: `Esta seleção terminou em segundo lugar na Copa América de ${label}.`, en: `This team finished second in the ${label} Copa América.`, es: `Esta selección terminó segunda en la Copa América de ${label}.` }
      : { pt: `Esta seleção disputou a Copa América de ${label}.`, en: `This team competed in the ${label} Copa América.`, es: `Esta selección disputó la Copa América de ${label}.` }
  return { title, curiosity }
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
  const entries = strengthByYear.get((roster.edition ?? String(roster.year))) ?? []
  entries.push(squadStrengthSignal(roster))
  strengthByYear.set(roster.edition ?? String(roster.year), entries)
}

function targetMean(roster, outcome) {
  const base = outcome === 'winner' ? 81 : outcome === 'runnerup' ? 78.5 : 77.5
  const strengths = strengthByYear.get(roster.edition ?? String(roster.year))
  const signal = squadStrengthSignal(roster)
  const min = Math.min(...strengths), max = Math.max(...strengths)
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
    const spread = 4.5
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

  rebalanceRatings(rows, target, minimums)
  return rows
}


// Validate all input before writing squad files.
if (!Object.keys(rosters).length) throw new Error('rosters.json contains no squads. Review the fetch failures.')
const seen = new Set()
for (const [sourceKey, roster] of Object.entries(rosters)) {
  const { key } = editionFor(roster)
  if (sourceKey !== `${key}-${roster.team}`) throw new Error(`Invalid roster key: ${sourceKey}`)
  outcomeFor(roster)
  if (!TEAM_CODES[roster.team]) throw new Error(`Unknown national team: ${roster.team}`)
  if (!Array.isArray(roster.players) || roster.players.length < 11) throw new Error(`${sourceKey}: fewer than 11 players`)
  if (!roster.players.some(p => p.coarse === 'GK')) throw new Error(`${sourceKey}: no goalkeeper`)
  const names = roster.players.map(p => p.article || p.name)
  if (new Set(names).size !== names.length) throw new Error(`${sourceKey}: duplicate players`)
  for (const player of roster.players) {
    if (!player.name?.trim() || !COARSE_FALLBACK[player.coarse]) throw new Error(`${sourceKey}: invalid player`)
    for (const field of ['no', 'caps', 'goals']) {
      if (player[field] != null && player[field] !== '' && !/^\d+$/.test(String(player[field] ?? ''))) throw new Error(`${sourceKey}: invalid ${field}`)
    }
  }
  const id = squadId(roster)
  if (seen.has(id)) throw new Error(`Duplicate squad id: ${id}`)
  seen.add(id)
}
for (const [key, edition] of Object.entries(editions)) {
  if (!edition.expected) continue
  for (const { team } of edition.squads) {
    if (!rosters[`${key}-${team}`]) throw new Error(`Missing expected roster: ${key}-${team}. Review fetch-report.md.`)
  }
}
const prepared = Object.values(rosters).map(roster => {
  const outcome = outcomeFor(roster)
  const facts = editionFor(roster).edition.facts
  const scorers = new Set((facts.top_scorer ?? []).map(stripDisambiguation))
  const awards = new Set((facts.player_of_tournament ?? []).map(stripDisambiguation))
  const rows = ratePlayers(roster, scorers, awards, likelyStarterIndexes(roster.players, scorers, awards), targetMean(roster, outcome))
  return { roster, outcome, rows, id: squadId(roster) }
})

function prepareAnchors() {
  const existing = new Map()
  const directory = join(ROOT, 'src/data/squads/selecoes')
  for (const file of readdirSync(directory).filter(f => f.endsWith('.json')).sort()) {
    const squad = JSON.parse(readFileSync(join(directory, file), 'utf8'))
    for (const player of squad.players) {
      const name = stripDisambiguation(player.name)
      const entries = existing.get(name) ?? []
      entries.push({ squad: squad.id, year: squad.year, overall: player.overall, pos: player.pos })
      existing.set(name, entries)
    }
  }
  const anchors = {}
  for (const { roster, rows, id } of prepared) for (const row of rows) {
    if (!existing.has(row.outputName)) continue
    anchors[row.outputName] ??= { existing: existing.get(row.outputName), copaamerica: [] }
    anchors[row.outputName].copaamerica.push({ squad: id, year: roster.year, current: row.overall })
  }
  return anchors
}
const comparisonCandidates = prepareAnchors()
if (args.includes('--prepare-anchors')) {
  process.stdout.write(`${JSON.stringify(comparisonCandidates, null, 2)}\n`)
  process.exit(0)
}
const anchors = readInput('rating-anchors.json')
const anchorRatings = new Map()
for (const [name, anchor] of Object.entries(anchors)) {
  if (!Array.isArray(anchor.existing) || !Array.isArray(anchor.copaamerica)) throw new Error(`Invalid anchor: ${name}`)
  for (const entry of anchor.copaamerica) {
    const squad = prepared.find(s => s.id === entry.squad)
    if (!squad || squad.roster.year !== entry.year || !squad.rows.some(r => r.outputName === name)) throw new Error(`Unknown anchor target: ${entry.squad}/${name}`)
    if (!Number.isInteger(entry.current) || entry.current < 68 || entry.current > 99) throw new Error(`Invalid anchor rating: ${entry.squad}/${name}`)
    const key = `${entry.squad}/${name}`
    if (anchorRatings.has(key)) throw new Error(`Duplicate anchor: ${key}`)
    anchorRatings.set(key, entry.current)
  }
}
const report = ['# Copa América generation report', '',
  'The generator uses tournament rosters and edition metadata.',
  'Ratings, starter roles, shirt rules, and colours are game estimates.',
  'Specific player infobox positions supply mapped positions. Other positions remain inferred.',
  'Missing caps and goals contribute zero to rating signals. They remain missing in source data.', '',
  '| Squad | Players | Mean | Peak | Floor |', '|---|---:|---:|---:|---:|']
const details = []
const outputs = []
for (const { roster, outcome, rows, id } of prepared) {
  const players = rows.map(row => {
    const position = positionsFor(row.source)
    const anchor = anchorRatings.get(`${id}/${row.outputName}`)
    const overall = anchor ?? row.overall
    details.push(`- ${id}: ${row.outputName}; position=${position.positions.join('/')}; origin=${position.kind}; signal=${JSON.stringify(position.signal)}; rating=${overall}; rating origin=${anchor === undefined ? 'inferred Euro formula' : 'reviewable anchor'}; role=${row.role} (inferred).`)
    const facts = { role: row.role }
    if (row.artilheiro) facts.artilheiro = true
    if (row.bolaDeOuro) facts.bolaDeOuro = true
    return { name: row.outputName, no: row.source.no, club: row.source.club, pos: position.positions, overall, facts }
  })
  const squad = { id, year: roster.year, club: roster.team, shortName: TEAM_CODES[roster.team],
    ...lore(roster, outcome), titleType: outcome === 'winner' ? 'copaamericawinner' : outcome === 'runnerup' ? 'copaamericarunnerup' : 'copaamericaicon',
    league: 'copaamerica', colors: TEAM_COLORS[roster.team], players }
  if (!players.some(p => p.pos.includes('GOL'))) throw new Error(`${id}: no generated goalkeeper`)
  const ratings = players.map(p => p.overall)
  report.push(`| ${id} | ${players.length} | ${(ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1)} | ${Math.max(...ratings)} | ${Math.min(...ratings)} |`)
  outputs.push({ file: `${editionFor(roster).key}-${slugify(roster.team)}.json`, squad })
}
const missing = Object.entries(editions).flatMap(([key, e]) => e.squads.filter(s => !rosters[`${key}-${s.team}`]).map(s => `${key}-${s.team}`))
const kinds = ['winner', 'runnerup', 'campaign']
report.push('', '## Rating review', '',
  `The comparison template produced ${Object.keys(comparisonCandidates).length} name candidates and ${Object.values(comparisonCandidates).reduce((sum, entry) => sum + entry.copaamerica.length, 0)} rating candidates.`,
  'Name matches alone do not establish player identity. The current review retains formula ratings.',
  `The reviewed anchor file supplies ${anchorRatings.size} overrides. Other ratings retain the deterministic Euro formula.`, '',
  '| Selection kind | Squads | Players | Player mean | Squad mean |',
  '|---|---:|---:|---:|---:|')
for (const kind of kinds) {
  const selected = prepared.filter(entry => entry.outcome === kind)
  const squads = selected.map(entry => outputs.find(output => output.squad.id === entry.id).squad)
  const ratings = squads.flatMap(squad => squad.players.map(player => player.overall))
  const mean = ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length
  const squadMean = squads.reduce((sum, squad) => sum + squad.players.reduce((total, player) => total + player.overall, 0) / squad.players.length, 0) / squads.length
  report.push(`| ${kind} | ${squads.length} | ${ratings.length} | ${mean.toFixed(3)} | ${squadMean.toFixed(3)} |`)
}
const pendingEditions = Object.entries(editions).filter(([, edition]) => edition.metadata_status === 'pending-source-review').map(([key]) => key)
const sourceReviews = readFileSync(join(SOURCE, 'fetch-report.md'), 'utf8').split('\n').filter(line => line.includes('REVIEW'))
const inferred = details.filter(line => !line.includes('origin=sourced;')).length
report.push('', '## Open REVIEW items', '',
  `- REVIEW: Edition metadata still requires immutable result evidence: ${pendingEditions.join(', ')}.`,
  '- REVIEW: The fetch report lists unsupported unselected rosters below. All 110 selected rosters are present.',
  ...sourceReviews,
  `- REVIEW: ${inferred} player positions use shirt or coarse inference. Player origins list every affected player.`,
  '- REVIEW: Starter roles and ratings remain game estimates. Missing caps and goals limit the formula.', '')
report.push('', '## Missing source squads', '', ...(missing.length ? missing.map(key => `- ${key}`) : ['None.']), '', '## Player origins', '', ...details, '')
report.push('## Changed files', '',
  ...[
    'scripts/generate-copaamerica-squads.mjs',
    'data-sources/copaamerica/rating-anchors.json',
    'data-sources/copaamerica/generation-report.md',
    'src/data/squadsData.copaamerica.ts',
    'src/data/squads.ts',
    'src/data/copaAmericaPool.ts',
    'src/data/poolStats.ts',
    'src/data/types.ts',
    'tests/engine.test.ts',
    'tests/copaamerica.test.ts',
    'tests/harness.ts',
    'src/engine/engineFingerprint.generated.ts',
    'supabase/functions/_shared/engineBundle.mjs',
    ...outputs.map(({ file }) => `src/data/squads/copaamerica/${file}`),
  ].map(file => `- \`${file}\``), '')
mkdirSync(OUTPUT_DIR, { recursive: true })
for (const { file, squad } of outputs) writeFileSync(join(OUTPUT_DIR, file), `${JSON.stringify(squad, null, 2)}\n`)
writeFileSync(join(SOURCE, 'generation-report.md'), report.join('\n'))
console.log(`Generated ${outputs.length} Copa América squads (${outputs.reduce((sum, o) => sum + o.squad.players.length, 0)} players).`)
