// Validates proposed DAILY_DUEL_SCHEDULE entries against the real squad data.
// resolveDailyDuel THROWS on an unknown squadId or playerName, and that throw happens during the
// Home render — so a typo here is a crashed home screen for every player that day.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
const DIR = 'src/data/squads'
const cache = {}
const dir = (n) => (cache[n] ??= readdirSync(join(DIR,n)).filter(f=>f.endsWith('.json'))
  .map(f=>JSON.parse(readFileSync(join(DIR,n,f),'utf8'))))
// Mirrors src/data/squads.ts pool composition.
const POOL = {
  brasileirao: () => dir('brasileirao'),
  brasileirao2026: () => dir('brasileirao2026'),
  libertadores: () => [...dir('libertadores'), ...dir('brasileirao')],
  selecoes: () => dir('selecoes'),
  wc2026: () => dir('wc2026'),
  euro: () => dir('euro'),
  english: () => dir('english'),
  // Mirrors src/data/squads.ts: the champions pool is BUILT, not a directory — expansion squads
  // are derived from the raw finalists plus the English league sides.
  champions: () => {
    const src = readFileSync('src/data/squadsData.champions.ts', 'utf8')
    const start = src.indexOf('export const SQUADS: Squad[] = [') + 'export const SQUADS: Squad[] = '.length
    return JSON.parse(src.slice(start, src.lastIndexOf(']') + 1))
  },
}
const entries = JSON.parse(readFileSync(process.argv[2], 'utf8'))
let bad = 0
for (const e of entries) {
  const load = POOL[e.pool]
  if (!load) { console.log(`✗ ${e.date} ${e.slot}: unknown pool "${e.pool}"`); bad++; continue }
  const squads = load()
  const problems = []
  for (const side of ['A','B']) {
    const ref = e[side]
    const sq = squads.find(s => s.id === ref.squadId)
    if (!sq) { problems.push(`${side}: squad "${ref.squadId}" not in pool ${e.pool}`); continue }
    const pl = sq.players.find(p => p.name === ref.playerName)
    if (!pl) {
      const near = sq.players.map(p=>p.name).filter(n=>n.toLowerCase().includes(ref.playerName.toLowerCase().split(' ')[0])).slice(0,3)
      problems.push(`${side}: "${ref.playerName}" not in ${ref.squadId}${near.length?` (did you mean: ${near.join(', ')})`:''}`)
    } else ref._ovr = pl.overall
  }
  const aHas = e.A.overall !== undefined, bHas = e.B.overall !== undefined
  if (aHas !== bHas) problems.push('both sides must set `overall`, or neither')
  if (problems.length) { console.log(`✗ ${e.date} ${e.slot} (${e.pool})`); problems.forEach(p=>console.log('    '+p)); bad++ }
  else {
    const eq = e.equalizedOverall ? ` → both play at ${e.equalizedOverall}` : (aHas ? ` → ${e.A.overall} vs ${e.B.overall}` : '')
    console.log(`✓ ${e.date} ${e.slot.padEnd(5)} ${e.pool.padEnd(15)} ${e.A.playerName} (${e.A._ovr}) vs ${e.B.playerName} (${e.B._ovr})${eq}`)
  }
}
console.log(bad ? `\n${bad} entry/entries would CRASH the Home render.` : `\nAll ${entries.length} entries resolve.`)
process.exit(bad ? 1 : 0)
