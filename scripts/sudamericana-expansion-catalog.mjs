// Revision D (`v8-sudamericana-expansion`) plays A's Copa Sudamericana (the 48 finalists of
// src/data/sudamericanaPool.ts) plus the 69 campaigns staged from data-sources/sudamericana
// (docs/sudamericana-pool-cutover.md). Its additions are frozen in
// src/data/v8-sudamericana-expansion/sudamericana.json, written here from data-staging/sudamericana:
// the same squads, byte for byte as objects, one per line, by year and id.
//
//   node scripts/sudamericana-expansion-catalog.mjs          writes the file
//   node scripts/sudamericana-expansion-catalog.mjs --check  exits 1 if the file is not the staging
//
// D is immutable once its objects are published: a later change to the staging is a new revision,
// not a rewrite of this file. tests/sudamericana-expansion-catalog.test.ts runs the check.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { POOL_MANIFEST, STAGING_DIR } from './stagedSquads.mjs'

export const SUDAMERICANA_EXPANSION_ADDITIONS_FILE = 'src/data/v8-sudamericana-expansion/sudamericana.json'
const CHUNK = 'sudamericana'
const PLAN = 'data-sources/sudamericana/expansion.json'

export function renderSudamericanaExpansionAdditions(root) {
  const planned = Object.keys(JSON.parse(readFileSync(join(root, PLAN), 'utf8'))).sort()
  const dir = join(root, STAGING_DIR, CHUNK)
  const files = readdirSync(dir).filter((name) => name.endsWith('.json') && name !== POOL_MANIFEST)
  const squads = files.map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')))
  const ids = squads.map((squad) => squad.id).sort()
  if (JSON.stringify(ids) !== JSON.stringify(planned)) {
    throw new Error(`data-staging/sudamericana is not the campaigns of ${PLAN} (${ids.length} staged, ${planned.length} planned)`)
  }
  const live = new Set(readdirSync(join(root, 'src/data/squads', CHUNK)).map((name) => name.replace(/\.json$/, '')))
  for (const id of ids) if (live.has(id)) throw new Error(`staged squad ${id} replaces a live squad: D only adds`)
  squads.sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
  return `[\n${squads.map((squad) => JSON.stringify(squad)).join(',\n')}\n]\n`
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const path = join(root, SUDAMERICANA_EXPANSION_ADDITIONS_FILE)
  const next = renderSudamericanaExpansionAdditions(root)
  if (process.argv.includes('--check')) {
    let current = null
    try { current = readFileSync(path, 'utf8') } catch { /* missing */ }
    if (current !== next) {
      console.error(`${SUDAMERICANA_EXPANSION_ADDITIONS_FILE} is not data-staging/sudamericana. Revision D is frozen: a new staging is a new revision.`)
      process.exit(1)
    }
    console.log(`${SUDAMERICANA_EXPANSION_ADDITIONS_FILE}: ${JSON.parse(next).length} squads, equal to the staging.`)
  } else {
    writeFileSync(path, next)
    console.log(`${SUDAMERICANA_EXPANSION_ADDITIONS_FILE}: ${JSON.parse(next).length} squads written.`)
  }
}
