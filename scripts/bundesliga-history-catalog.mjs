// Revision C (`v8-bundesliga-history`) plays B's Bundesliga plus the German championship history
// staged from data-sources/bundesliga (HISTORY.md). Its additions are frozen in
// src/data/v8-bundesliga-history/bundesliga.json, written here from data-staging/bundesliga: the
// same squads, byte for byte as objects, one per line, by year and id. A staged squad listed in
// `held` of data-sources/bundesliga/history-position-evidence.json has no dated natural XI: it stays
// in the staging and outside C.
//
//   node scripts/bundesliga-history-catalog.mjs          writes the file
//   node scripts/bundesliga-history-catalog.mjs --check  exits 1 if the file is not the staging
//
// C is immutable once its objects are published: a later change to the staging is a new revision,
// not a rewrite of this file (docs/bundesliga-history-rollout.md). tests/bundesliga-history-catalog.test.ts
// runs the check.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBundesligaHistoryPlan, POOL_MANIFEST, STAGING_DIR, BUNDESLIGA_HISTORY_CHUNK } from './stagedSquads.mjs'

export const BUNDESLIGA_HISTORY_ADDITIONS_FILE = 'src/data/v8-bundesliga-history/bundesliga.json'
export const BUNDESLIGA_HISTORY_POSITION_EVIDENCE = 'data-sources/bundesliga/history-position-evidence.json'

export function bundesligaHistoryHeldIds(root) {
  const { held = {} } = JSON.parse(readFileSync(join(root, BUNDESLIGA_HISTORY_POSITION_EVIDENCE), 'utf8'))
  return Object.keys(held).sort()
}

export function renderBundesligaHistoryAdditions(root) {
  const { additions } = readBundesligaHistoryPlan(root)
  const dir = join(root, STAGING_DIR, BUNDESLIGA_HISTORY_CHUNK)
  const files = readdirSync(dir).filter((name) => name.endsWith('.json') && name !== POOL_MANIFEST)
  const squads = files.map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')))
  const ids = squads.map((squad) => squad.id).sort()
  const planned = Object.keys(additions).sort()
  if (JSON.stringify(ids) !== JSON.stringify(planned)) {
    throw new Error(`data-staging/bundesliga is not the additions of history-plan.json (${ids.length} staged, ${planned.length} planned)`)
  }
  const held = new Set(bundesligaHistoryHeldIds(root))
  for (const id of held) if (!ids.includes(id)) throw new Error(`held squad ${id} is not staged`)
  const catalog = squads.filter((squad) => !held.has(squad.id))
  catalog.sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
  return `[\n${catalog.map((squad) => JSON.stringify(squad)).join(',\n')}\n]\n`
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const path = join(root, BUNDESLIGA_HISTORY_ADDITIONS_FILE)
  const next = renderBundesligaHistoryAdditions(root)
  if (process.argv.includes('--check')) {
    let current = null
    try { current = readFileSync(path, 'utf8') } catch { /* missing */ }
    if (current !== next) {
      console.error(`${BUNDESLIGA_HISTORY_ADDITIONS_FILE} is not data-staging/bundesliga without the held squads. Revision C is frozen: a new staging is a new revision.`)
      process.exit(1)
    }
    console.log(`${BUNDESLIGA_HISTORY_ADDITIONS_FILE}: ${JSON.parse(next).length} squads, equal to the staging.`)
  } else {
    writeFileSync(path, next)
    console.log(`${BUNDESLIGA_HISTORY_ADDITIONS_FILE}: ${JSON.parse(next).length} squads written.`)
  }
}
