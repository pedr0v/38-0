// Rebuild only the reviewed expansion in staging; never mutate a live pool.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeName } from './stagedSquads.mjs'

const source = 'data-sources/sudamericana'
const staging = 'data-staging/sudamericana'
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const cap = 30
const rank = (a, b) => b.starts - a.starts || b.appearances - a.appearances || b.minutes - a.minutes || b.goals - a.goals || a.name.localeCompare(b.name, 'en')
const levels = {
  champion: [83, 72], 'runner-up': [82, 71], semifinal: [81, 70], quarterfinal: [79, 69],
}

export function buildStagedSudamericana() {
  /** @type {Record<string, { country: string, competition: string, result: keyof typeof levels, shortName: string, colors: {primary: string, secondary: string} }>} */
  const campaigns = read(`${source}/expansion.json`)
  const rosters = read(`${source}/rosters.json`)
  const texts = read(`${source}/texts.json`)
  const squads = Object.entries(campaigns).map(([id, campaign]) => {
    const { result, shortName, colors, competition } = campaign
    const { club, year, players } = rosters[id]
    const { title, curiosity } = texts[id]
    const names = new Set()
    for (const p of players) {
      const name = normalizeName(p.name)
      if (!p.appearances || !p.positions?.length || p.positions.length > 2 || !p.positionSource || names.has(name)) {
        throw new Error(`${id}: invalid or repeated sourced player ${p.name}`)
      }
      names.add(name)
    }
    const sorted = [...players].sort(rank)
    const keepers = sorted.filter((p) => p.positions.includes('GOL'))
    const outfield = sorted.filter((p) => !p.positions.includes('GOL'))
    if (!keepers.length || outfield.length < 10) throw new Error(`${id}: incomplete XI`)
    const xi = [keepers[0], ...outfield.slice(0, 10)].sort(rank)
    // Keep every used keeper before the cap. Do not pad teams that only used one.
    const reserves = [...keepers.slice(1), ...outfield.slice(10)].slice(0, cap - xi.length).sort(rank)
    const [starter, reserve] = levels[result]
    const toPlayer = (p, i, isStarter) => ({
      name: p.name,
      pos: p.positions,
      overall: isStarter ? starter - Math.floor(i * 0.75) : Math.max(62, reserve - i),
      facts: { role: isStarter ? 'titular' : 'reserva', bolaDeOuro: false, bolaDePrata: false, artilheiro: false, selecao: 'nenhum' },
    })
    return {
      id, year, club, shortName, title,
      titleType: result === 'runner-up' ? 'vice' : competition === 'sudamericana' && result === 'champion' ? 'libertadores' : 'guest',
      league: 'sudamericana', colors, curiosity,
      players: [...xi.map((p, i) => toPlayer(p, i, true)), ...reserves.map((p, i) => toPlayer(p, i, false))],
    }
  })
  return { squads, campaigns }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { squads } = buildStagedSudamericana()
  for (const squad of squads) writeFileSync(`${staging}/${squad.id}.json`, `${JSON.stringify(squad, null, 2)}\n`)
  console.log(`${squads.length} squads rebuilt in ${staging}`)
}
