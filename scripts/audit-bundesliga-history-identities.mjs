// Read-only review of the history-plan additions, not a generator or an activation gate.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadGameSquads } from './gameSquads.mjs'
import { identityKey, normalizeName } from './stagedSquads.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const source = 'data-sources/bundesliga'
const read = path => JSON.parse(readFileSync(join(root, path), 'utf8'))
const unique = values => [...new Set(values)].sort()
const group = (rows, keyOf) => {
  const index = new Map()
  for (const row of rows) {
    const key = keyOf(row)
    if (key == null || key === '') continue
    if (!index.has(key)) index.set(key, [])
    index.get(key).push(row)
  }
  return index
}

function tmProfileId(value) {
  if (!value) return null
  try {
    const url = new URL(value)
    if (!/^https?:$/.test(url.protocol) || !/^(?:www\.)?transfermarkt\.[a-z.]+$/i.test(url.hostname)) return null
    const match = url.pathname.match(/\/profil\/spieler\/([1-9]\d*)\/?$/)
    return match && Number.isSafeInteger(+match[1]) ? +match[1] : null
  } catch {
    return null
  }
}

// Heuristic only: handle punctuation, ß/ss, and German umlaut digraphs without widening the draft key.
const umlauts = { ä: 'ae', ö: 'oe', ü: 'ue' }
const spellingKey = name => normalizeName(name.normalize('NFC').toLowerCase().replace(/[äöü]/g, char => umlauts[char]))

function oneEdit(a, b) {
  if (a.length > b.length) return oneEdit(b, a)
  if (a === b || b.length - a.length > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  return a.slice(i + (a.length === b.length ? 1 : 0)) === b.slice(i + 1)
}

function nearbyClubReason(staged, active) {
  if (Math.abs(staged.year - active.year) > 4 || staged.key === active.key || spellingKey(staged.name) === spellingKey(active.name)) return null
  const a = staged.key.split(/\s+/), b = active.key.split(/\s+/)
  const sameLastWord = a.length > 1 && b.length > 1 && a.at(-1).length >= 4 && a.at(-1) === b.at(-1)
  const singleWord = (short, long) => short.length === 1 && short[0].length >= 4 && long.includes(short[0])
  if (sameLastWord) return 'same last word'
  if (singleWord(a, b) || singleWord(b, a)) return 'one-word name appears in the other name'
  if (oneEdit(normalizeName(staged.name), normalizeName(active.name))) return 'one character edit'
  return null
}

const rosterFiles = new Map()
function chunkRosters(chunk) {
  if (!rosterFiles.has(chunk)) {
    const path = `data-sources/${chunk}/rosters.json`
    rosterFiles.set(chunk, existsSync(join(root, path)) ? read(path) : {})
  }
  return rosterFiles.get(chunk)
}

function audit(query) {
  const { additions } = read(`${source}/history-plan.json`)
  const stagedIds = Object.keys(additions).sort()
  const rosters = chunkRosters('bundesliga')
  const details = read(`${source}/roster-details.json`)
  const homonymMap = read('src/data/homonyms.json')
  const aliasMap = read('src/data/playerAliases.json')
  const aliasRefs = Object.keys(aliasMap).sort().flatMap(squadId => Object.keys(aliasMap[squadId]).sort().map(key => ({
    squadId, key, target: aliasMap[squadId][key],
  })))
  const mapInfo = (name, squadId) => {
    const key = identityKey(name)
    const squadAliases = Object.hasOwn(aliasMap, squadId) ? aliasMap[squadId] : {}
    const alias = Object.hasOwn(squadAliases, key) ? squadAliases[key] : null
    const canonicalKey = alias ? identityKey(alias.name) : key
    const groups = Object.hasOwn(homonymMap, canonicalKey) ? homonymMap[canonicalKey] : undefined
    return {
      key, canonicalKey, alias,
      homonymGroup: groups?.findIndex(ids => ids.includes(alias?.squadId ?? squadId)) ?? null,
    }
  }
  const integrity = {
    rosterStagingDifferences: [], missingDetails: [], orphanDetails: [],
    invalidSourcePlayerUrls: [], duplicateTmIdsInSquad: [], duplicateDraftKeysInSquad: [], activeSquadIdClashes: [],
  }
  const staged = stagedIds.flatMap(squadId => {
    const path = `data-staging/bundesliga/${squadId}.json`
    const squad = read(path)
    const players = rosters[squadId].players
    const detail = details[squadId] ?? {}
    const rosterNames = players.map(({ name }) => name)
    const stagedNames = squad.players.map(({ name }) => name)
    const counts = names => group(names, name => name)
    const a = counts(rosterNames), b = counts(stagedNames)
    for (const name of unique([...a.keys(), ...b.keys()])) {
      const rosterCount = a.get(name)?.length ?? 0, stagedCount = b.get(name)?.length ?? 0
      if (rosterCount !== stagedCount) integrity.rosterStagingDifferences.push({ squadId, name, rosterCount, stagedCount })
    }
    for (const name of Object.keys(detail).sort()) if (!a.has(name)) integrity.orphanDetails.push({ squadId, name })
    const rows = players.map(player => {
      const { name } = player
      const tmId = tmProfileId(player.sourcePlayer)
      if (player.sourcePlayer && tmId === null) integrity.invalidSourcePlayerUrls.push({ squadId, name, url: player.sourcePlayer })
      if (!Object.hasOwn(detail, name) || !detail[name]?.fine) integrity.missingDetails.push({ squadId, name })
      return {
        squadId, chunk: 'bundesliga', club: squad.club, year: squad.year, name, tmId,
        sourcePlayer: player.sourcePlayer ?? null, article: player.article ?? null,
        apps: player.apps, fine: detail[name]?.fine ?? null, ...mapInfo(name, squadId),
      }
    })
    for (const [tmId, entries] of group(rows, row => row.tmId)) {
      if (entries.length > 1) integrity.duplicateTmIdsInSquad.push({ squadId, tmId, names: entries.map(row => row.name) })
    }
    for (const [key, entries] of group(rows, row => row.key)) {
      if (entries.length > 1) integrity.duplicateDraftKeysInSquad.push({ squadId, key, names: entries.map(row => row.name) })
    }
    return rows
  })
  const catalog = loadGameSquads(root)
  const copies = group(catalog, row => row.squad.id)
  for (const id of stagedIds) {
    if (copies.has(id)) integrity.activeSquadIdClashes.push({ squadId: id, chunks: copies.get(id).map(row => row.chunk) })
  }
  const active = catalog.flatMap(({ chunk, squad }) => {
    // Never attach an ID from a different chunk or copy via the shared squad id. Within the
    // matching source file require the literal name and a unique row on each side.
    const byName = group(chunkRosters(chunk)[squad.id]?.players ?? [], row => row.name)
    const activeNames = group(squad.players, row => row.name)
    return squad.players.map(({ name, pos }) => {
      const sourceRows = byName.get(name)
      const origin = sourceRows?.length === 1 && activeNames.get(name).length === 1 ? sourceRows[0] : null
      const tmId = Number.isSafeInteger(origin?.tmId) && origin.tmId > 0 ? origin.tmId : tmProfileId(origin?.sourcePlayer)
      return {
        squadId: squad.id, chunk, club: squad.club, year: squad.year, name, pos, tmId,
        sourcePlayer: origin?.sourcePlayer ?? null, article: origin?.article ?? null,
        rosterSource: origin ? `data-sources/${chunk}/rosters.json` : null,
        ...mapInfo(name, squad.id),
      }
    })
  })
  const stagedByName = group(staged, row => row.key)
  const activeByName = group(active, row => row.key)
  const stagedByTm = group(staged, row => row.tmId)
  const activeByTm = group(active, row => row.tmId)
  const stagedBySpelling = group(staged, row => spellingKey(row.name))
  const activeBySpelling = group(active, row => spellingKey(row.name))
  const activeExactNames = [...stagedByName.keys()].sort().flatMap(key => activeByName.has(key)
    ? [{ key, staged: stagedByName.get(key), active: activeByName.get(key) }] : [])
  const activeTmMatches = [...stagedByTm.keys()].sort((a, b) => a - b).flatMap(tmId => activeByTm.has(tmId)
    ? [{ tmId, staged: stagedByTm.get(tmId), active: activeByTm.get(tmId) }] : [])
  const matchesByKey = (index, other, predicate) => [...index.keys()].sort().flatMap(key => {
    const staged = index.get(key), active = other.get(key) ?? []
    return predicate(staged, active) ? [{ key, staged, active }] : []
  })
  const namesWithMultipleStagedTmIds = matchesByKey(stagedByName, activeByName,
    rows => new Set(rows.map(row => row.tmId).filter(Boolean)).size > 1)
  const stagedTmIdsWithMultipleNames = [...stagedByTm.keys()].sort((a, b) => a - b).flatMap(tmId => {
    const staged = stagedByTm.get(tmId)
    return new Set(staged.map(row => row.name)).size > 1 ? [{ tmId, staged, active: activeByTm.get(tmId) ?? [] }] : []
  })
  const spellingCandidates = matchesByKey(stagedBySpelling, activeBySpelling,
    (staged, active) => staged.some(s => [...staged, ...active].some(a => a.key !== s.key)))
  const activeByClub = group(active, row => normalizeName(row.club))
  const nearbyClubCandidates = staged.flatMap(staged => (activeByClub.get(normalizeName(staged.club)) ?? []).flatMap(active => {
    const reason = nearbyClubReason(staged, active)
    return reason ? [{ reason, staged, active }] : []
  }))
  const stagedCanonical = group(staged, row => row.canonicalKey)
  const activeCanonical = group(active, row => row.canonicalKey)
  const touchedKeys = new Set([...stagedByName.keys(), ...stagedCanonical.keys()])
  const homonyms = [...touchedKeys].sort().filter(key => Object.hasOwn(homonymMap, key)).map(key => ({
    key, groups: homonymMap[key], staged: stagedByName.get(key) ?? [], active: activeByName.get(key) ?? [],
  }))
  const aliases = aliasRefs.filter(({ key, target }) => touchedKeys.has(key) || touchedKeys.has(identityKey(target.name)))
    .map(ref => ({
      ...ref,
      staged: staged.filter(row => row.key === ref.key || row.canonicalKey === identityKey(ref.target.name)),
      activeSources: (activeByName.get(ref.key) ?? []).filter(row => row.squadId === ref.squadId),
      activeTargets: (activeByName.get(identityKey(ref.target.name)) ?? []).filter(row => row.squadId === ref.target.squadId),
      activeSameSpellingWithoutAlias: (activeByName.get(ref.key) ?? []).filter(row => !row.alias),
    }))
  // Include candidates whose effective draft key differs from their published name, both ways.
  const aliasKeyMatches = matchesByKey(stagedCanonical, activeCanonical,
    (staged, active) => staged.some(s => active.some(a => s.key !== a.key)))
  return {
    coverage: {
      stagedSquads: stagedIds.length, stagedPlayers: staged.length, stagedDraftKeys: stagedByName.size,
      stagedWithTmId: staged.filter(row => row.tmId).length, stagedDistinctTmIds: stagedByTm.size,
      stagedWithoutTmId: staged.filter(row => !row.tmId).length,
      activeChunks: unique(catalog.map(row => row.chunk)), activeSquadCopies: catalog.length,
      activeIdsWithMultipleCopies: [...copies.values()].filter(rows => rows.length > 1).length,
      activePlayers: active.length, activeWithTmId: active.filter(row => row.tmId).length,
      activeDistinctTmIds: activeByTm.size,
      inlineChampionsSquads: catalog.filter(row => row.chunk === 'champions').length,
      inlineChampionsPlayers: active.filter(row => row.chunk === 'champions').length,
    },
    integrity, namesWithMultipleStagedTmIds, stagedTmIdsWithMultipleNames, activeExactNames, activeTmMatches,
    spellingCandidates, nearbyClubCandidates, homonyms, aliases, aliasKeyMatches,
    stagedWithoutTmId: staged.filter(row => !row.tmId),
    ...(query && { lookup: {
      staged: staged.filter(row => row.key.includes(query)),
      active: active.filter(row => row.key.includes(query)),
    } }),
  }
}

const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log('Usage: node scripts/audit-bundesliga-history-identities.mjs [--json] [--name=<substring>]')
} else {
  if (args.some(arg => arg !== '--json' && !arg.startsWith('--name='))) throw new Error('Unknown argument; see --help')
  const name = args.find(arg => arg.startsWith('--name='))
  const query = name ? identityKey(name.slice('--name='.length)) : ''
  if (name && !query) throw new Error('--name requires a non-empty substring')
  const report = audit(query)
  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    const { coverage: c, integrity, lookup, ...findings } = report
    console.log(`${c.stagedSquads} staged squads / ${c.stagedPlayers} rows (${c.stagedWithTmId} with TM id; ${c.stagedDistinctTmIds} distinct ids).`)
    console.log(`${c.activeSquadCopies} active squad copies / ${c.activePlayers} rows (${c.inlineChampionsSquads} inline Champions squads; ${c.activeWithTmId} TM-linked rows).`)
    for (const [kind, rows] of Object.entries(findings)) console.log(`${kind}: ${rows.length}`)
    for (const { key, staged } of findings.namesWithMultipleStagedTmIds) {
      console.log(`  ${key}: ${staged.map(row => `${row.tmId ?? '?'} @ ${row.squadId}`).join('; ')}`)
    }
    for (const [kind, rows] of Object.entries(integrity)) if (rows.length) console.log(`${kind}:`, rows)
    if (lookup) for (const [scope, rows] of Object.entries(lookup)) {
      for (const row of rows) console.log(`${scope} ${row.chunk}/${row.squadId}: ${row.name} (TM ${row.tmId ?? '—'})`)
    }
    console.log('Name matches are review candidates, not joins. Use --json for the evidence per row.')
  }
  if (Object.values(report.integrity).some(rows => rows.length)) process.exitCode = 1
}
