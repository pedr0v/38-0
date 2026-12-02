// Stage just the reviewed additions. The live 41 entries are deliberately not regenerated.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateLeague } from './generate-league-squads.mjs'
import { loadGameSquads } from './gameSquads.mjs'
import {
  BUNDESLIGA_HISTORY_CHUNK, bundesligaHistoryIdDiff, POOL_MANIFEST, readBundesligaHistoryPlan, SOURCES_DIR, STAGING_DIR,
} from './stagedSquads.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const source = join(root, SOURCES_DIR, BUNDESLIGA_HISTORY_CHUNK)
const read = file => JSON.parse(readFileSync(join(source, `${file}.json`), 'utf8'))
const { editions: national, additions, clubs: extraClubs } = readBundesligaHistoryPlan(root)
const plan = read('editions')
const byYear = new Map([...national, ...plan.editions].map(edition => [edition.year, edition]))
const ids = Object.keys(additions)
const staging = `${STAGING_DIR}/${BUNDESLIGA_HISTORY_CHUNK}`
const dest = join(root, staging)
const existingIds = existsSync(dest) ? readdirSync(dest).filter(name => name.endsWith('.json') && name !== POOL_MANIFEST)
  .map(name => name.slice(0, -'.json'.length)) : []
const { unexpected: obsolete } = bundesligaHistoryIdDiff(additions, existingIds)
if (obsolete.length) {
  throw new Error(`Staged files not in history-plan.json additions; move or remove them explicitly before regenerating:\n${obsolete.map(id => `${staging}/${id}.json`).join('\n')}`)
}
const rosters = read('rosters')
const details = read('roster-details')
const curiosities = read('curiosities')
const provenance = read('provenance')
const live = loadGameSquads(root)
const liveIds = new Set(live.map(({ squad }) => squad.id))
for (const id of ids) {
  if (liveIds.has(id)) throw new Error(`${id}: would regenerate a live squad`)
  const roster = rosters[id]
  const addition = additions[id]
  const edition = byYear.get(addition.year)
  if (!edition || !roster || roster.year !== edition.year || roster.kind !== addition.kind || !provenance.squads[id]?.url || !curiosities[id]?.sources?.length) {
    throw new Error(`${id}: incomplete roster, edition or provenance`)
  }
  if (roster.players.length > 30 || roster.players.some(player => player.apps < 1 || !details[id]?.[player.name]?.fine)) {
    throw new Error(`${id}: roster must consist of up to 30 participants with detailed positions`)
  }
}
const result = generateLeague({
  // The generator's defaults, as for the other leagues of main: an invited campaign sits 3 below a
  // champion of the same tier, and a player who already has a rating elsewhere is anchored on it.
  editions: { ...plan, pool: { fromYear: 1903 }, titleTypes: { ...plan.titleTypes, campaign: 'guest' },
    editions: [...byYear.values()].map(edition => ({ ...edition, clubSeasons: Object.values(additions).filter(item => item.year === edition.year) })) },
  clubs: { clubs: { ...read('clubs').clubs, ...extraClubs } }, rosters, provenance, details, curiosities,
  // Dated positions where the source labels give no natural XI (revision C, docs/bundesliga-history-rollout.md),
  // and anchors removed where the name match imports the rating of an injury or reserve season.
  positionEvidence: read('history-position-evidence'),
  anchorOverrides: read('history-anchor-overrides'),
  gameSquads: live,
  homonyms: JSON.parse(readFileSync(join(root, 'src/data/homonyms.json'), 'utf8')),
})
for (const row of result.rows) {
  if (row.status !== 'written' || row.players !== row.sourced || row.roles === 'squad order') {
    throw new Error(`${row.id}: ${row.status}, ${row.sourced}/${row.players} detailed (${row.reasons.join('; ')})`)
  }
}
const generated = bundesligaHistoryIdDiff(additions, result.squads.map(squad => squad.id))
if (generated.missing.length || generated.unexpected.length) {
  throw new Error([
    'Generated squads do not match history-plan.json additions:',
    ...generated.missing.map(id => `${id}: not generated`),
    ...generated.unexpected.map(id => `${id}: generated but not in additions`),
  ].join('\n'))
}
if (!process.argv.includes('--dry-run')) {
  mkdirSync(dest, { recursive: true })
  for (const squad of result.squads) writeFileSync(join(dest, `${squad.id}.json`), JSON.stringify(squad, null, 2) + '\n')
  writeFileSync(join(dest, POOL_MANIFEST), JSON.stringify(result.pool, null, 2) + '\n')
  writeFileSync(join(source, 'history-generation-report.md'), result.report)
}
console.log(`${result.squads.length} Bundesliga additions; ${new Set(result.squads.map(squad => squad.club)).size} display club names.`)
