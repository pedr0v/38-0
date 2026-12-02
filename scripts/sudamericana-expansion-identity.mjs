// Revision D (`v8-sudamericana-expansion`) drafts with A's identity maps plus the reviewed identities
// of the Sudamericana expansion (data-sources/homonyms/sudamericana-activation.json and .md). Its
// overlay, src/data/v8-sudamericana-expansion/identity.json, is written here from that delta over
// A's map (src/data/v8-legacy/homonyms.json): for each key the delta decides, `groups[key]` is A's
// groups of that key, whole and in order, with the staged copies attached and the new groups after
// them; `aliases` are the delta's aliases. An entry's decision for D is `byRevision[D]`, else
// `byRevision[A]`, else the entry itself. A, B, C and v7 never read the overlay.
//
//   node scripts/sudamericana-expansion-identity.mjs          writes the file
//   node scripts/sudamericana-expansion-identity.mjs --check  exits 1 if the file is not the delta
//
// D is immutable once published: a later identity decision is a new revision.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SUDAMERICANA_EXPANSION_IDENTITY_FILE = 'src/data/v8-sudamericana-expansion/identity.json'
const DELTA = 'data-sources/homonyms/sudamericana-activation.json'
const A_GROUPS = 'src/data/v8-legacy/homonyms.json'
const ALIASES = 'src/data/playerAliases.json'
const D = 'v8-sudamericana-expansion'
const A = 'v8-legacy'

// The key of src/engine/draft.ts (norm).
const norm = (name) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const sameSet = (a, b) => a.length === b.length && a.every((id) => b.includes(id))

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]))
  }
  return value
}

export function buildSudamericanaExpansionIdentity(root) {
  const read = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'))
  const delta = read(DELTA)
  const base = read(A_GROUPS)
  const publishedAliases = read(ALIASES)
  const groups = {}
  for (const entry of delta.groups) {
    const decision = entry.byRevision?.[D] ?? entry.byRevision?.[A] ?? entry
    if (Object.hasOwn(groups, entry.key)) throw new Error(`${DELTA}: key ${entry.key} decided twice`)
    const list = structuredClone(Object.hasOwn(base, entry.key) ? base[entry.key] : [])
    const placed = () => new Set(list.flat())
    for (const { publishedGroup, members } of decision.attach) {
      const index = list.findIndex((group) => sameSet(group, publishedGroup))
      if (index < 0) throw new Error(`${entry.key}: A has no group ${publishedGroup.join(',')}`)
      for (const { squadId } of members) {
        if (placed().has(squadId)) throw new Error(`${entry.key}: ${squadId} is already grouped`)
        list[index].push(squadId)
      }
    }
    for (const { members } of decision.new) {
      const ids = members.map(({ squadId }) => squadId)
      for (const id of ids) if (placed().has(id)) throw new Error(`${entry.key}: ${id} is already grouped`)
      list.push(ids)
    }
    groups[entry.key] = list
  }
  const aliases = {}
  for (const { squadId, name, target } of delta.aliases) {
    const key = norm(name)
    if (publishedAliases[squadId]?.[key] || aliases[squadId]?.[key]) throw new Error(`alias ${squadId}/${key} already exists`)
    ;(aliases[squadId] ??= {})[key] = { name: target.name, squadId: target.squadId }
  }
  return sortKeys({ aliases, groups })
}

export function renderSudamericanaExpansionIdentity(root) {
  return `${JSON.stringify(buildSudamericanaExpansionIdentity(root), null, 2)}\n`
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const path = join(root, SUDAMERICANA_EXPANSION_IDENTITY_FILE)
  const next = renderSudamericanaExpansionIdentity(root)
  const counts = (text) => {
    const { groups, aliases } = JSON.parse(text)
    return `${Object.keys(groups).length} keys, ${Object.values(aliases).reduce((n, names) => n + Object.keys(names).length, 0)} aliases`
  }
  if (process.argv.includes('--check')) {
    let current = null
    try { current = readFileSync(path, 'utf8') } catch { /* missing */ }
    if (current !== next) {
      console.error(`${SUDAMERICANA_EXPANSION_IDENTITY_FILE} is not ${DELTA} over A. Revision D is frozen: a new decision is a new revision.`)
      process.exit(1)
    }
    console.log(`${SUDAMERICANA_EXPANSION_IDENTITY_FILE}: ${counts(next)}, equal to the delta.`)
  } else {
    writeFileSync(path, next)
    console.log(`${SUDAMERICANA_EXPANSION_IDENTITY_FILE}: ${counts(next)} written.`)
  }
}
