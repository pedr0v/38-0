// Read-only view of the squads the game already has: every JSON under src/data/squads/<chunk>/ and
// the Champions chunk (a TypeScript module that wraps one JSON array). Shared by the league pipeline.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// Lowercase ASCII with hyphens: "Borussia Mönchengladbach" -> "borussia-monchengladbach".
export function slugify(value) {
  return String(value).normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// Comparison key for club and player names: no accents, case or punctuation.
export function nameKey(value) {
  return String(value ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim()
}

export const top11Mean = players => {
  const best = players.map(player => player.overall).sort((a, b) => b - a).slice(0, 11)
  return best.reduce((sum, overall) => sum + overall, 0) / best.length
}

function championsSquads(root) {
  const file = join(root, 'src/data/squadsData.champions.ts')
  if (!existsSync(file)) return []
  const source = readFileSync(file, 'utf8')
  const declared = source.indexOf('export const SQUADS')
  const start = declared < 0 ? -1 : source.indexOf('[', source.indexOf('=', declared))
  // The array is JSON: walk to its closing bracket, ignoring brackets inside strings.
  let depth = 0, inString = false, end = -1
  for (let i = start; start >= 0 && i < source.length; i++) {
    const char = source[i]
    if (inString) { if (char === '\\') i++; else if (char === '"') inString = false }
    else if (char === '"') inString = true
    else if (char === '[') depth++
    else if (char === ']' && --depth === 0) { end = i; break }
  }
  if (end < 0) throw new Error(`Cannot find the SQUADS array in ${file}`)
  return JSON.parse(source.slice(start, end + 1))
}

// [{ chunk, squad }] in a stable order: chunk name, then squad id.
export function loadGameSquads(root) {
  const directory = join(root, 'src/data/squads')
  const entries = []
  for (const chunk of existsSync(directory) ? readdirSync(directory).sort() : []) {
    for (const file of readdirSync(join(directory, chunk)).filter(name => name.endsWith('.json')).sort()) {
      entries.push({ chunk, squad: JSON.parse(readFileSync(join(directory, chunk, file), 'utf8')) })
    }
  }
  for (const squad of championsSquads(root)) entries.push({ chunk: 'champions', squad })
  return entries.sort((a, b) => (a.chunk < b.chunk ? -1 : a.chunk > b.chunk ? 1 : a.squad.id < b.squad.id ? -1 : a.squad.id > b.squad.id ? 1 : 0))
}

// Pools of national teams: their club field is a country and their ratings follow another scale.
export const NATIONAL_CHUNKS = new Set(['selecoes', 'wc2026', 'euro', 'copaamerica'])
