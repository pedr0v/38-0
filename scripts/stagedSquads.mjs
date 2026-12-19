// Validator of the staged squad pools under data-staging/<chunk>/ (see data-staging/README.md).
//
// Staged squads are data that tests check but nothing ships: scripts/engineFingerprint.mjs walks
// only src/data/squads/**, so a data PR that lands here needs no rollout. This module is the gate
// such a PR has to pass, and the gate scripts/activate-staged-squads.mjs asks before it moves a
// pool into src/data/squads/<chunk>/.
//
// The house rule it enforces: a squad without a traceable source stays out, and a player is never
// invented. Every staged player has to be a player of the source roster of that squad.
//
// Pure functions first, then the readers, then `checkStagedSquads({ root })`. The root is a
// parameter so the tests can run the whole thing over a fixture repository.
//
// Node standard library only. The `Pos`, `TitleType`, `Role`, `NationalTeamStatus` and `League`
// unions are read from src/data/types.ts at run time: a second hand-written list would drift.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const STAGING_DIR = 'data-staging'
export const SOURCES_DIR = 'data-sources'
export const ACTIVE_SQUADS_DIR = 'src/data/squads'
export const CHAMPIONS_CHUNK = 'champions'
export const CHAMPIONS_MODULE = 'src/data/squadsData.champions.ts'
export const TYPES_MODULE = 'src/data/types.ts'
export const HOMONYMS_FILE = 'src/data/homonyms.json'
export const PLAYER_ALIASES_FILE = 'src/data/playerAliases.json'
export const POOL_MANIFEST = 'pool.json'
export const MIN_SOURCED_PLAYERS = 11
export const OVERALL_MIN = 40
export const OVERALL_MAX = 99
export const TOP_PLAYERS = 11
export const BUNDESLIGA_HISTORY_CHUNK = 'bundesliga'
const BUNDESLIGA_HISTORY_PLAN = `${SOURCES_DIR}/${BUNDESLIGA_HISTORY_CHUNK}/history-plan.json`

// The `rule` of a problem. The six rules of the contract, plus the two things that have to hold
// before a rule can be judged: the directory layout and the pool manifest.
export const RULES = ['layout', 'pool', 'schema', 'id-unique', 'source', 'coverage', 'name-unique', 'rating']

const LANGUAGES = ['pt', 'en', 'es']
const COARSE_POSITIONS = ['GK', 'DF', 'MF', 'FW']
const GOALKEEPER = 'GOL'
const CHUNK_NAME = /^[a-z0-9]+$/
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/
const SOURCES_PATH = /^data-sources\/[a-z0-9][a-z0-9-]*$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/
const POOL_KEYS = ['chunk', 'league', 'sources', 'ratingReference', 'top11Mean']
// Files git or macOS leave in a directory. They are not data and never block a pool.
export const IGNORED_FILES = new Set(['.gitkeep', '.DS_Store'])

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isText(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function quote(value) {
  return JSON.stringify(value)
}

// ── src/data/types.ts ───────────────────────────────────────────────────────────────────────

/**
 * Members of `export type <typeName> = 'a' | 'b' | …` in a TypeScript source text.
 * Throws when the type is missing or is not a plain union of string literals, so a refactor of
 * types.ts stops the validator instead of emptying a rule.
 */
export function parseStringUnion(source, typeName) {
  const text = String(source).replace(/\/\/[^\n]*/g, '')
  const head = new RegExp(`^export type ${typeName}\\s*=`, 'm').exec(text)
  if (!head) throw new Error(`type ${typeName} not found`)
  let rest = text.slice(head.index + head[0].length)
  const members = []
  let match = /^\s*(?:\|\s*)?'([^'\n]+)'/.exec(rest)
  while (match) {
    members.push(match[1])
    rest = rest.slice(match[0].length)
    match = /^\s*\|\s*'([^'\n]+)'/.exec(rest)
  }
  if (!members.length || !/^[ \t]*(?:\r?\n|$)/.test(rest) || /^\s*\|/.test(rest)) {
    throw new Error(`type ${typeName} is not a plain union of string literals`)
  }
  if (new Set(members).size !== members.length) throw new Error(`type ${typeName} repeats a member`)
  return members
}

/** The league `squadLeague()` gives a squad that has no `league` field. */
export function parseDefaultLeague(source) {
  const match = /export function squadLeague\([^)]*\)[^{]*\{\s*return \w+\.league \?\? '([^'\n]+)'/.exec(String(source))
  if (!match) throw new Error('squadLeague() default not found')
  return match[1]
}

export function parseSquadTypes(source) {
  return {
    pos: parseStringUnion(source, 'Pos'),
    titleTypes: parseStringUnion(source, 'TitleType'),
    roles: parseStringUnion(source, 'Role'),
    nationalTeamStatuses: parseStringUnion(source, 'NationalTeamStatus'),
    leagues: parseStringUnion(source, 'League'),
    defaultLeague: parseDefaultLeague(source),
  }
}

// ── names ───────────────────────────────────────────────────────────────────────────────────

// Letters Unicode does not decompose into a base letter plus an accent.
const LETTER_FOLDS = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ı: 'i', ħ: 'h' }

/**
 * The key two names are compared by: no accents, no case, no punctuation, no spaces.
 * "Müller", "MULLER" and "Mu-ller" are one player; so are "O'Neill" and "O Neill".
 */
export function normalizeName(name) {
  return String(name ?? '')
    .normalize('NFKD') // "ü" becomes "u" plus a combining mark, which the last step drops
    .toLowerCase()
    .replace(/[ßæœøđðþłıħ]/g, (letter) => LETTER_FOLDS[letter])
    .replace(/[^\p{L}\p{N}]/gu, '')
}

/** Rule 5. Pairs of players whose names are the same under `normalizeName`. */
export function findDuplicateNames(players) {
  const seen = new Map()
  const duplicates = []
  for (const player of Array.isArray(players) ? players : []) {
    if (!isObject(player) || typeof player.name !== 'string') continue
    const key = normalizeName(player.name)
    if (!key) continue
    if (seen.has(key)) duplicates.push({ name: player.name, first: seen.get(key) })
    else seen.set(key, player.name)
  }
  return duplicates
}

// ── draft identity maps ─────────────────────────────────────────────────────────────────────

/**
 * The key src/engine/draft.ts reads a name by (`norm`): no accents, no case, spaces and punctuation
 * kept. The keys of the two identity maps are written in it. Not `normalizeName`, which also drops
 * spaces and punctuation: "D'Alessandro" and "D Alessandro" are one name for the source match and
 * two keys for the draft.
 */
export function identityKey(name) {
  return String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
}

/**
 * What the draft identity maps say about the squad `id` that stops being true when `players`
 * replace it: src/data/homonyms.json (name -> groups of squad ids, one group per person) and
 * src/data/playerAliases.json (squadId -> name there -> `{ name, squadId }` of the same person
 * elsewhere) name a player of a squad, and tests/homonyms.test.ts fails when the squad has no
 * player of that name.
 *
 * `otherCopies` are the player lists of the other copies of the id that stay live (an english id
 * that is also in the champions module): as in that test, a name held by any copy is held.
 * Returns one message per reference, in the order homonyms, aliases of the squad, aliases to it.
 * @param {{ id: string, players: { name: string }[], otherCopies?: { name: string }[][], homonyms?: object, aliases?: object }} input
 */
export function findStaleIdentityRefs({ id, players, otherCopies = [], homonyms = {}, aliases = {} }) {
  const held = new Set()
  for (const list of [players, ...otherCopies]) {
    for (const player of Array.isArray(list) ? list : []) {
      if (isObject(player) && typeof player.name === 'string') held.add(identityKey(player.name))
    }
  }
  const gone = 'and the staged squad has no player of that name'
  const out = []
  for (const [name, groups] of Object.entries(homonyms)) {
    if (!held.has(name) && groups.some((group) => group.includes(id))) {
      out.push(`${HOMONYMS_FILE} has this squad in a group of ${quote(name)}, ${gone}: take the id out of the group`)
    }
  }
  for (const name of Object.keys(Object.hasOwn(aliases, id) ? aliases[id] : {})) {
    if (!held.has(name)) out.push(`${PLAYER_ALIASES_FILE} has an alias for ${quote(name)} of this squad, ${gone}: remove the alias`)
  }
  for (const [squadId, names] of Object.entries(aliases)) {
    for (const [name, target] of Object.entries(names)) {
      if (target.squadId !== id || held.has(identityKey(target.name))) continue
      out.push(`${PLAYER_ALIASES_FILE} points ${quote(name)} of ${squadId} at ${quote(target.name)} of this squad, ${gone}: `
        + 'point the alias at another squad of that person, or remove it')
    }
  }
  return out
}

function isHomonymMap(value) {
  return isObject(value) && Object.values(value).every((groups) => Array.isArray(groups)
    && groups.every((group) => Array.isArray(group) && group.every((squadId) => typeof squadId === 'string')))
}

function isAliasMap(value) {
  return isObject(value) && Object.values(value).every((names) => isObject(names)
    && Object.values(names).every((target) => isObject(target) && isText(target.name) && isText(target.squadId)))
}

/** The two identity maps of <root>. Throws when one is missing or has another shape. */
export function readIdentityMaps({ root }) {
  const read = (file, isValid, shape) => {
    const value = JSON.parse(readFileSync(join(root, file), 'utf8'))
    if (!isValid(value)) throw new Error(`${file} must be ${shape}`)
    return value
  }
  return {
    homonyms: read(HOMONYMS_FILE, isHomonymMap, '{ "<name>": [["<squadId>", ...], ...] }'),
    aliases: read(PLAYER_ALIASES_FILE, isAliasMap, '{ "<squadId>": { "<name>": { "name", "squadId" } } }'),
  }
}

// ── rule 1: schema ──────────────────────────────────────────────────────────────────────────

function localizedTextProblems(value, field) {
  if (!isObject(value)) return [`${field} must be { pt, en, es }`]
  const out = []
  for (const lang of LANGUAGES) {
    if (!isText(value[lang])) out.push(`${field}.${lang} is missing or empty`)
  }
  for (const key of Object.keys(value)) {
    if (!LANGUAGES.includes(key)) out.push(`${field} has an unknown language ${quote(key)}`)
  }
  return out
}

function playerSchemaProblems(player, index, types) {
  if (!isObject(player)) return [`players[${index}] must be an object`]
  const out = []
  const label = typeof player.name === 'string' ? `player ${quote(player.name)}` : `players[${index}]`
  if (!isText(player.name)) out.push(`players[${index}].name is missing or empty`)
  else if (player.name !== player.name.trim()) out.push(`${label}: the name has leading or trailing spaces`)
  else if (!normalizeName(player.name)) out.push(`${label}: the name has no letter or digit`)

  if (!Array.isArray(player.pos) || player.pos.length === 0) {
    out.push(`${label}: pos must be a non-empty array`)
  } else {
    for (const pos of player.pos) {
      if (!types.pos.includes(pos)) out.push(`${label}: unknown position ${quote(pos)} (Pos is ${types.pos.join(', ')})`)
    }
    if (new Set(player.pos).size !== player.pos.length) out.push(`${label}: pos repeats a position`)
  }

  const facts = player.facts
  if (!isObject(facts)) {
    out.push(`${label}: facts must be an object`)
    return out
  }
  if (!types.roles.includes(facts.role)) out.push(`${label}: facts.role must be one of ${types.roles.join(', ')}`)
  for (const flag of ['bolaDeOuro', 'bolaDePrata', 'artilheiro']) {
    if (facts[flag] !== undefined && typeof facts[flag] !== 'boolean') out.push(`${label}: facts.${flag} must be a boolean`)
  }
  if (facts.selecao !== undefined && !types.nationalTeamStatuses.includes(facts.selecao)) {
    out.push(`${label}: facts.selecao must be one of ${types.nationalTeamStatuses.join(', ')}`)
  }
  if (facts.legado !== undefined && !isText(facts.legado)) {
    if (typeof facts.legado === 'string') out.push(`${label}: facts.legado is empty`)
    else out.push(...localizedTextProblems(facts.legado, 'facts.legado').map((message) => `${label}: ${message}`))
  }
  return out
}

/**
 * Rule 1. `fileName` is the name of the file the squad was read from; `league` is the league of
 * the pool manifest (skipped when undefined); `replacement` says the id is already live in the same
 * chunk, where the id format is not ours to judge any more (`copaamerica-1916-argentina`).
 * `overall` is left to rule 6.
 */
export function validateSquadSchema(squad, { fileName, types, league, replacement = false }) {
  if (!isObject(squad)) return ['the file must hold one squad object']
  const out = []

  if (typeof squad.id !== 'string' || !SLUG.test(squad.id)) {
    out.push('id must be lowercase ASCII letters, digits and hyphens')
  } else {
    if (fileName !== `${squad.id}.json`) out.push(`the file is named ${fileName}, it must be ${squad.id}.json`)
    const prefix = /^(\d{4})-[a-z0-9]/.exec(squad.id)
    if (!prefix && !replacement) out.push(`id ${quote(squad.id)} must be <year>-<club-slug>, the year the season ends first`)
    if (prefix && Number.isInteger(squad.year) && Number(prefix[1]) !== squad.year) {
      out.push(`year ${squad.year} does not match the id prefix ${prefix[1]}`)
    }
  }
  if (!Number.isInteger(squad.year)) out.push('year must be an integer')
  if (!isText(squad.club)) out.push('club is missing or empty')
  if (!isText(squad.shortName)) out.push('shortName is missing or empty')
  out.push(...localizedTextProblems(squad.title, 'title'))
  out.push(...localizedTextProblems(squad.curiosity, 'curiosity'))
  if (!types.titleTypes.includes(squad.titleType)) {
    out.push(`titleType ${quote(squad.titleType)} is not a member of TitleType in ${TYPES_MODULE}`)
  }
  if (squad.league !== undefined && typeof squad.league !== 'string') out.push('league must be a string')
  if (league !== undefined && (squad.league ?? types.defaultLeague) !== league) {
    out.push(`league is ${quote(squad.league ?? null)}, the pool manifest says ${quote(league)}`)
  }
  if (squad.cupOnly !== undefined && typeof squad.cupOnly !== 'boolean') out.push('cupOnly must be a boolean')

  if (!isObject(squad.colors)) {
    out.push('colors must be { primary, secondary }')
  } else {
    for (const key of ['primary', 'secondary']) {
      if (typeof squad.colors[key] !== 'string' || !HEX_COLOUR.test(squad.colors[key])) {
        out.push(`colors.${key} must be #RRGGBB, got ${quote(squad.colors[key] ?? null)}`)
      }
    }
  }

  if (!Array.isArray(squad.players) || squad.players.length === 0) {
    out.push('players must be a non-empty array')
  } else {
    squad.players.forEach((player, index) => out.push(...playerSchemaProblems(player, index, types)))
  }
  return out
}

// ── rule 2: id unique across chunks ─────────────────────────────────────────────────────────

/**
 * An English club-year that is also a European finalist lives in both chunks under one id
 * (`1977-liverpool`, `2019-liverpool`… 21 live ids). The Champions pool keeps the English squad and
 * drops the champions one of the same club-year (`buildChampionsPool` in src/data/championsPool.ts),
 * so a staged `english` squad may take an id of the `champions` module.
 */
function sharesIdByDesign(chunk, other) {
  return chunk === 'english' && other === CHAMPIONS_CHUNK
}

/**
 * Rule 2. `activeIds` and `stagedIds` are Map<chunk, Set<id> | Map<id, …>>. The same id in the
 * SAME active chunk is a replacement and is not reported, nor an english id that is in champions.
 */
export function findIdConflicts(id, chunk, { activeIds, stagedIds }) {
  const out = []
  for (const [other, ids] of activeIds) {
    if (other !== chunk && !sharesIdByDesign(chunk, other) && ids.has(id)) out.push(`id ${quote(id)} already exists in the active chunk ${quote(other)}`)
  }
  for (const [other, ids] of stagedIds) {
    if (other !== chunk && ids.has(id)) out.push(`id ${quote(id)} is also staged in the chunk ${quote(other)}`)
  }
  return out
}

// ── rule 3: source ──────────────────────────────────────────────────────────────────────────

function httpUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
  } catch {
    return null
  }
}

function isIsoDate(value) {
  return typeof value === 'string' && ISO_DATE.test(value) && Number.isFinite(Date.parse(value))
}

/** Rule 3, the provenance entry of one squad (data-sources/<chunk>/provenance.json → squads[id]). */
export function validateProvenance(entry) {
  if (!isObject(entry)) return ['the provenance entry must be an object']
  if (!isText(entry.source)) return ['the provenance entry has no "source"']
  const out = []
  if (entry.source === 'wikipedia') {
    const hasRevid = Number.isInteger(entry.revid) && entry.revid > 0
    if (!hasRevid) out.push('wikipedia provenance needs an integer "revid" (the revision that was read)')
    const url = httpUrl(entry.url)
    const oldid = url?.searchParams.get('oldid') ?? ''
    const permanent = url !== null && /(?:^|\.)wikipedia\.org$/.test(url.hostname) && /^\d+$/.test(oldid)
    if (!permanent || (hasRevid && oldid !== String(entry.revid))) {
      out.push('wikipedia provenance needs the permanent "url" of that revision (https://<lang>.wikipedia.org/w/index.php?oldid=<revid>)')
    }
    return out
  }
  if (!httpUrl(entry.url)) out.push(`${quote(entry.source)} provenance needs a "url" (http or https)`)
  if (!isIsoDate(entry.retrieved_at)) out.push(`${quote(entry.source)} provenance needs "retrieved_at" (an ISO date)`)
  if (entry.archived_url !== undefined && !httpUrl(entry.archived_url)) out.push('"archived_url" must be an http or https URL')
  return out
}

/** Rule 3, the shape of one roster of data-sources/<chunk>/rosters.json. */
export function validateRoster(roster, id) {
  if (!isObject(roster)) return ['the source roster must be an object']
  const out = []
  if (roster.id !== undefined && roster.id !== id) out.push(`the source roster is filed under ${quote(id)} but says id ${quote(roster.id)}`)
  if (!Array.isArray(roster.players) || roster.players.length === 0) {
    out.push('the source roster has no players')
    return out
  }
  roster.players.forEach((player, index) => {
    if (!isObject(player) || !isText(player.name)) out.push(`source player ${index} has no name`)
    else if (!COARSE_POSITIONS.includes(player.coarse)) {
      out.push(`source player ${quote(player.name)}: coarse must be one of ${COARSE_POSITIONS.join(', ')}`)
    }
  })
  return out
}

function rosterPlayers(roster) {
  const players = isObject(roster) && Array.isArray(roster.players) ? roster.players : []
  return players.filter((player) => isObject(player) && typeof player.name === 'string')
}

/**
 * Rule 3, the players. Each staged player has to be one player of the source roster, and a
 * source player backs one staged player only.
 *
 * `overrides` is `{ "<staged name>": "<source name>" }` for this squad. `legacyNames` are the
 * names of the squad this one replaces (empty when it replaces nothing): a player that is already
 * live under the same name is exempt, because the existing pools predate the pipeline.
 */
export function matchPlayersToSource({ players, roster, overrides = {}, legacyNames = [] }) {
  const available = new Map()
  for (const player of rosterPlayers(roster)) {
    const key = normalizeName(player.name)
    available.set(key, (available.get(key) ?? 0) + 1)
  }
  const inRoster = new Set(available.keys())
  const legacy = new Set(legacyNames.map(normalizeName))
  const overrideByKey = new Map(Object.entries(isObject(overrides) ? overrides : {}).map(([staged, source]) => [normalizeName(staged), source]))

  const messages = []
  const seen = new Set()
  let sourced = 0
  let exempt = 0
  for (const player of Array.isArray(players) ? players : []) {
    if (!isObject(player) || !isText(player.name)) continue
    const ownKey = normalizeName(player.name)
    const repeated = seen.has(ownKey)
    seen.add(ownKey)
    const override = overrideByKey.get(ownKey)
    const sourceKey = normalizeName(override ?? player.name)

    if ((available.get(sourceKey) ?? 0) > 0) {
      available.set(sourceKey, available.get(sourceKey) - 1)
      sourced += 1
    } else if (override !== undefined && !inRoster.has(sourceKey)) {
      messages.push(`player ${quote(player.name)}: the name override points to ${quote(override)}, who is not in the source roster`)
    } else if (inRoster.has(sourceKey)) {
      // The same staged name twice is rule 5's finding. Here it is two names on one source player.
      if (!repeated) messages.push(`player ${quote(player.name)} matches a source player that another staged player already uses`)
    } else if (legacy.has(ownKey)) {
      exempt += 1
    } else {
      messages.push(`player ${quote(player.name)} is not in the source roster. Players are never invented: fix the name, add a name override, or remove the player`)
    }
  }
  return { sourced, exempt, messages }
}

// ── rule 4: coverage ────────────────────────────────────────────────────────────────────────

export function countGoalkeepers(players) {
  return (Array.isArray(players) ? players : [])
    .filter((player) => isObject(player) && Array.isArray(player.pos) && player.pos.includes(GOALKEEPER)).length
}

/**
 * Rule 4. `sourced` is the number of players matched to the source (null = the squad has no
 * usable source, which rule 3 already reports); `sourceGoalkeepers` is the number of `GK` in the
 * source roster.
 */
export function validateCoverage({ players, sourced, sourceGoalkeepers = 0 }) {
  const out = []
  if (sourced !== null && sourced < MIN_SOURCED_PLAYERS) {
    out.push(`${sourced} player(s) come from the source, at least ${MIN_SOURCED_PLAYERS} are needed`)
  }
  const goalkeepers = countGoalkeepers(players)
  if (goalkeepers === 0) out.push(`no goalkeeper (a player whose pos includes ${GOALKEEPER})`)
  else if (goalkeepers < 2 && sourceGoalkeepers >= 2) {
    out.push(`1 goalkeeper, but the source roster has ${sourceGoalkeepers}: stage at least 2`)
  }
  return out
}

// ── rule 6: rating scale ────────────────────────────────────────────────────────────────────

function isOverall(value) {
  return Number.isInteger(value) && value >= OVERALL_MIN && value <= OVERALL_MAX
}

/** Rule 6, each player. */
export function validateOveralls(players) {
  const out = []
  ;(Array.isArray(players) ? players : []).forEach((player, index) => {
    if (!isObject(player)) return
    if (!isOverall(player.overall)) {
      const label = typeof player.name === 'string' ? `player ${quote(player.name)}` : `players[${index}]`
      out.push(`${label}: overall ${quote(player.overall ?? null)} must be an integer from ${OVERALL_MIN} to ${OVERALL_MAX}`)
    }
  })
  return out
}

/** Mean of the 11 highest `overall` of a squad; null when an overall is not a number. */
export function top11Mean(players) {
  const list = Array.isArray(players) ? players : []
  const overalls = list.map((player) => (isObject(player) ? player.overall : undefined))
  if (!overalls.length || overalls.some((overall) => typeof overall !== 'number' || !Number.isFinite(overall))) return null
  const top = overalls.sort((a, b) => b - a).slice(0, TOP_PLAYERS)
  return top.reduce((total, overall) => total + overall, 0) / top.length
}

/** The [min, max] of `top11Mean` over the squads of a chunk; null when no squad can be measured. */
export function ratingRange(squads) {
  const means = squads.map((squad) => top11Mean(squad?.players)).filter((mean) => mean !== null)
  if (!means.length) return null
  return { min: Math.min(...means), max: Math.max(...means) }
}

/** Rule 6, the squad. `range` is `{ min, max, origin }`. */
export function validateTop11Mean(players, range) {
  const mean = top11Mean(players)
  if (mean === null || !range) return []
  if (mean >= range.min && mean <= range.max) return []
  return [
    `the mean of the ${TOP_PLAYERS} highest overalls is ${mean.toFixed(2)}, outside ${range.min.toFixed(2)}–${range.max.toFixed(2)} (${range.origin})`,
  ]
}

// ── pool manifest ───────────────────────────────────────────────────────────────────────────

function isTop11MeanRange(range) {
  return isObject(range)
    && Object.keys(range).every((key) => key === 'min' || key === 'max')
    && [range.min, range.max].every((value) => typeof value === 'number' && value >= OVERALL_MIN && value <= OVERALL_MAX)
    && range.min <= range.max
}

/**
 * pool.json of data-staging/<chunk>/. `activeChunks` are the chunks that are live today
 * (directories of src/data/squads plus `champions`); `leagues` is the `League` union.
 */
export function validatePoolManifest(manifest, { chunk, activeChunks, leagues }) {
  if (!isObject(manifest)) return [`${POOL_MANIFEST} must hold one object`]
  const out = []
  for (const key of Object.keys(manifest)) {
    if (!POOL_KEYS.includes(key)) out.push(`${POOL_MANIFEST} has an unknown key ${quote(key)} (known: ${POOL_KEYS.join(', ')})`)
  }
  if (manifest.chunk !== chunk) out.push(`${POOL_MANIFEST} says chunk ${quote(manifest.chunk ?? null)}, the directory is ${quote(chunk)}`)

  if (typeof manifest.league !== 'string' || !CHUNK_NAME.test(manifest.league)) {
    out.push(`${POOL_MANIFEST} needs "league" (lowercase letters and digits)`)
  } else if (activeChunks.includes(chunk) && !leagues.includes(manifest.league)) {
    // A new chunk may name a league the activation PR adds to the union. A live chunk may not.
    out.push(`league ${quote(manifest.league)} is not a League of ${TYPES_MODULE}, and ${quote(chunk)} is a live chunk`)
  }

  if (typeof manifest.sources !== 'string' || !SOURCES_PATH.test(manifest.sources)) {
    out.push(`${POOL_MANIFEST} needs "sources": "${SOURCES_DIR}/<chunk>"`)
  }

  if (typeof manifest.ratingReference !== 'string' || !activeChunks.includes(manifest.ratingReference)) {
    out.push(`ratingReference ${quote(manifest.ratingReference ?? null)} is not a live chunk (${activeChunks.join(', ')})`)
  }

  if (manifest.top11Mean !== undefined && !isTop11MeanRange(manifest.top11Mean)) {
    out.push(`top11Mean must be { "min": n, "max": n } with ${OVERALL_MIN} <= min <= max <= ${OVERALL_MAX}`)
  }
  return out
}

// ── readers ─────────────────────────────────────────────────────────────────────────────────

/**
 * Squad ids of src/data/squadsData.champions.ts, by a text scan: the module is a 69k-line array
 * literal and importing it is not needed to know its ids. The generator prints every squad id as
 * `    "id": "<id>",` at four spaces, and players carry no id. Throws when it finds none, so a
 * change of format cannot empty rule 2 (tests/staged-squads.test.ts compares the scan with the
 * parsed array).
 */
export function scanChampionsIds(source) {
  const ids = [...String(source).matchAll(/^ {4}"id": "([^"\n]+)",?\r?$/gm)].map((match) => match[1])
  if (!ids.length) throw new Error(`no squad id found in ${CHAMPIONS_MODULE}: the format of the generated module changed`)
  return ids
}

/** The squads of the champions module, parsed from its array literal (as vite.squad-language-pools.ts does). */
export function parseChampionsSquads(source) {
  const text = String(source)
  const declaration = text.indexOf('export const SQUADS')
  const assignment = text.indexOf('=', declaration)
  const arrayStart = text.indexOf('[', assignment)
  if (declaration < 0 || assignment < 0 || arrayStart < 0) throw new Error(`no SQUADS array found in ${CHAMPIONS_MODULE}`)
  return JSON.parse(text.slice(arrayStart))
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function readJson(path) {
  try {
    return { value: JSON.parse(readFileSync(path, 'utf8')) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

export function readBundesligaHistoryPlan(root) {
  const { value, error } = readJson(join(root, BUNDESLIGA_HISTORY_PLAN))
  if (error) throw new Error(`cannot read ${BUNDESLIGA_HISTORY_PLAN}: ${error}`)
  if (!isObject(value?.additions)) throw new Error(`${BUNDESLIGA_HISTORY_PLAN} must have an additions object`)
  for (const [id, entry] of Object.entries(value.additions)) {
    if (!SLUG.test(id) || !isObject(entry) || entry.id !== id) {
      throw new Error(`${BUNDESLIGA_HISTORY_PLAN} additions[${quote(id)}] must use a squad id as its key and have the same id in its entry (got ${quote(entry?.id)})`)
    }
  }
  if (!isObject(value.outcomes)) throw new Error(`${BUNDESLIGA_HISTORY_PLAN} must have an outcomes object`)
  const { notStaged, notInAdditions } = bundesligaHistoryStatusDiff(value)
  if (notStaged.length || notInAdditions.length) {
    throw new Error([
      `${BUNDESLIGA_HISTORY_PLAN}: additions and outcomes with status "staged" must list the same ids; withdraw a squad from both, or add it to both`,
      ...notStaged.map(id => `${id}: in additions, but its outcome status is ${quote(outcomeStatus(value.outcomes, id))} instead of "staged"`),
      ...notInAdditions.map(id => `${id}: outcome status "staged", but not in additions`),
    ].join('\n'))
  }
  return value
}

// The plan says which squads are staged twice: the `additions` list and the per-edition `outcomes`
// status. Both must name the same ids, so a squad withdrawn from one section cannot stay "staged" in
// the other.
export function bundesligaHistoryStatusDiff({ additions, outcomes }) {
  return {
    notStaged: Object.keys(additions).filter(id => outcomeStatus(outcomes, id) !== 'staged').sort(),
    notInAdditions: Object.keys(outcomes)
      .filter(id => outcomeStatus(outcomes, id) === 'staged' && !Object.hasOwn(additions, id)).sort(),
  }
}

const outcomeStatus = (outcomes, id) => (Object.hasOwn(outcomes, id) ? outcomes[id]?.status : undefined)

export function bundesligaHistoryIdDiff(additions, ids) {
  const actual = new Set(ids)
  return {
    missing: Object.keys(additions).filter(id => !actual.has(id)).sort(),
    unexpected: [...actual].filter(id => !Object.hasOwn(additions, id)).sort(),
  }
}

function sortedEntries(dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/**
 * Everything live today: Map<chunk, Map<id, { file, squad }>> for the JSON chunks, the ids of the
 * champions module, and a lazy reader of its squads (only a pool that names `champions` as its
 * rating reference pays for the parse).
 */
export function readActiveSquads({ root }) {
  const chunks = new Map()
  const squadsDir = join(root, ACTIVE_SQUADS_DIR)
  for (const entry of sortedEntries(squadsDir)) {
    if (!entry.isDirectory()) continue
    const squads = new Map()
    for (const file of sortedEntries(join(squadsDir, entry.name))) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue
      const path = join(squadsDir, entry.name, file.name)
      const squad = JSON.parse(readFileSync(path, 'utf8'))
      if (typeof squad?.id !== 'string') throw new Error(`${ACTIVE_SQUADS_DIR}/${entry.name}/${file.name} has no id`)
      squads.set(squad.id, { file: file.name, squad })
    }
    chunks.set(entry.name, squads)
  }
  const championsSource = readFileSync(join(root, CHAMPIONS_MODULE), 'utf8')
  const championsIds = new Set(scanChampionsIds(championsSource))
  let championsSquads = null
  return {
    chunks,
    championsIds,
    championsSquads: () => (championsSquads ??= parseChampionsSquads(championsSource)),
  }
}

function readSources(root, sourcesPath) {
  const dir = join(root, sourcesPath)
  const result = { rosters: null, provenance: null, overrides: {}, problems: [] }
  if (!isDirectory(dir)) {
    result.problems.push(`${sourcesPath}/ does not exist`)
    return result
  }
  const rosters = readJson(join(dir, 'rosters.json'))
  if (rosters.error || !isObject(rosters.value)) result.problems.push(`${sourcesPath}/rosters.json is missing or unreadable${rosters.error ? `: ${rosters.error}` : ''}`)
  else result.rosters = rosters.value

  const provenance = readJson(join(dir, 'provenance.json'))
  if (provenance.error || !isObject(provenance.value) || !isObject(provenance.value.squads)) {
    result.problems.push(`${sourcesPath}/provenance.json is missing, unreadable or has no "squads"${provenance.error ? `: ${provenance.error}` : ''}`)
  } else {
    result.provenance = provenance.value.squads
  }

  const overridesPath = join(dir, 'name-overrides.json')
  if (existsSync(overridesPath)) {
    const overrides = readJson(overridesPath)
    const valid = !overrides.error && isObject(overrides.value) && Object.values(overrides.value)
      .every((names) => isObject(names) && Object.values(names).every((name) => isText(name)))
    if (!valid) result.problems.push(`${sourcesPath}/name-overrides.json must be { "<squadId>": { "<staged name>": "<source name>" } }`)
    else result.overrides = overrides.value
  }
  return result
}

// ── the entry ───────────────────────────────────────────────────────────────────────────────

function readStagedPool(stagingDir, chunk, problems) {
  const dir = join(stagingDir, chunk)
  const pool = { chunk, manifest: null, files: [] }
  const report = (id, rule, message) => problems.push({ chunk, id, rule, message })

  if (!CHUNK_NAME.test(chunk)) report(null, 'layout', `the chunk directory ${quote(chunk)} must be lowercase letters and digits`)
  if (chunk === CHAMPIONS_CHUNK) {
    report(null, 'layout', `${quote(CHAMPIONS_CHUNK)} is a generated TypeScript chunk (${CHAMPIONS_MODULE}); squads cannot be staged into it as JSON files`)
  }

  let entries
  try {
    entries = sortedEntries(dir)
  } catch (error) {
    report(null, 'layout', `cannot read ${STAGING_DIR}/${chunk}/: ${error instanceof Error ? error.message : error}`)
    return pool
  }

  let hasManifest = false
  for (const entry of entries) {
    if (IGNORED_FILES.has(entry.name)) continue
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      report(null, 'layout', `${STAGING_DIR}/${chunk}/${entry.name}: only ${POOL_MANIFEST} and <id>.json files belong in a staged pool`)
      continue
    }
    const read = readJson(join(dir, entry.name))
    if (entry.name === POOL_MANIFEST) {
      hasManifest = true
      if (read.error) report(null, 'pool', `${POOL_MANIFEST} is not valid JSON: ${read.error}`)
      else pool.manifest = read.value
      continue
    }
    const fallbackId = entry.name.slice(0, -'.json'.length)
    if (read.error) {
      report(fallbackId, 'schema', `${entry.name} is not valid JSON: ${read.error}`)
      continue
    }
    const id = isObject(read.value) && typeof read.value.id === 'string' ? read.value.id : fallbackId
    pool.files.push({ file: entry.name, id, squad: read.value })
  }
  if (!hasManifest) report(null, 'pool', `${STAGING_DIR}/${chunk}/${POOL_MANIFEST} is missing`)
  if (!pool.files.length) report(null, 'layout', `the pool ${quote(chunk)} has no squad file`)
  return pool
}

/**
 * Checks every pool under <root>/data-staging/.
 *
 * Returns `{ problems, identityRefs, pools, active }`: `problems` is the list of
 * `{ chunk, id, rule, message }` (`chunk`/`id` are null for a problem of the whole directory or of
 * a whole pool), `pools` is `[{ chunk, squads, replacements }]` and `active` counts what the pools
 * were compared against. A missing or unreadable directory is a problem, never an empty pass.
 *
 * `identityRefs` has the same shape (rule `identity`) and is NOT a problem of the staged data: it
 * lists what the draft identity maps say about a replaced squad that the replacement makes false
 * (`findStaleIdentityRefs`). The maps are engine inputs, so only the activation PR can fix them;
 * scripts/activate-staged-squads.mjs prints the list among the steps that PR still needs.
 *
 * `typesPath` defaults to <root>/src/data/types.ts; the fixture root of the tests passes the real one.
 */
export function checkStagedSquads({ root, typesPath = join(root, TYPES_MODULE) }) {
  const problems = []
  const identityRefs = []
  const empty = { problems, identityRefs, pools: [], active: { chunks: 0, squads: 0 } }
  const global = (message) => problems.push({ chunk: null, id: null, rule: 'layout', message })
  const stagingDir = join(root, STAGING_DIR)

  if (!isDirectory(stagingDir)) {
    global(`${STAGING_DIR}/ is missing or is not a directory (looked in ${root})`)
    return empty
  }

  let types
  let active
  let identity
  let entries
  try {
    types = parseSquadTypes(readFileSync(typesPath, 'utf8'))
  } catch (error) {
    global(`cannot read the squad types from ${typesPath}: ${error instanceof Error ? error.message : error}`)
    return empty
  }
  try {
    active = readActiveSquads({ root })
  } catch (error) {
    global(`cannot read the live squads (${ACTIVE_SQUADS_DIR}, ${CHAMPIONS_MODULE}): ${error instanceof Error ? error.message : error}`)
    return empty
  }
  try {
    identity = readIdentityMaps({ root })
  } catch (error) {
    global(`cannot read the draft identity maps (${HOMONYMS_FILE}, ${PLAYER_ALIASES_FILE}): ${error instanceof Error ? error.message : error}`)
    return empty
  }
  try {
    entries = sortedEntries(stagingDir)
  } catch (error) {
    global(`cannot read ${STAGING_DIR}/: ${error instanceof Error ? error.message : error}`)
    return empty
  }

  const activeIds = new Map([...active.chunks, [CHAMPIONS_CHUNK, active.championsIds]])
  const activeChunks = [...activeIds.keys()].sort()
  const activeCount = [...activeIds.values()].reduce((total, ids) => total + ids.size, 0)

  const pools = []
  for (const entry of entries) {
    if (entry.isDirectory()) pools.push(readStagedPool(stagingDir, entry.name, problems))
    else if (entry.name !== 'README.md' && !IGNORED_FILES.has(entry.name)) {
      global(`${STAGING_DIR}/${entry.name}: only README.md and one directory per chunk belong here`)
    }
  }
  const stagedIds = new Map(pools.map((pool) => [pool.chunk, new Set(pool.files.map((file) => file.id))]))

  const summary = []
  for (const pool of pools) {
    const { chunk, manifest } = pool
    const report = (id, rule, messages) => {
      for (const message of [].concat(messages)) problems.push({ chunk, id, rule, message })
    }
    const live = active.chunks.get(chunk) ?? new Map()

    // Only this staged batch has a curated list of exactly which squads may ship together.
    if (chunk === BUNDESLIGA_HISTORY_CHUNK) {
      try {
        const { additions } = readBundesligaHistoryPlan(root)
        const { missing, unexpected } = bundesligaHistoryIdDiff(additions, stagedIds.get(chunk))
        for (const id of missing) report(id, 'pool', `listed in ${BUNDESLIGA_HISTORY_PLAN} additions but missing from ${STAGING_DIR}/${chunk}/`)
        for (const id of unexpected) report(id, 'pool', `staged but not in ${BUNDESLIGA_HISTORY_PLAN} additions; move or remove the file explicitly`)
      } catch (error) {
        report(null, 'pool', error instanceof Error ? error.message : String(error))
      }
    }

    let league
    let sources = null
    let range = null
    if (manifest !== null) {
      report(null, 'pool', validatePoolManifest(manifest, { chunk, activeChunks, leagues: types.leagues }))
      if (isObject(manifest)) {
        if (typeof manifest.league === 'string') league = manifest.league
        if (typeof manifest.sources === 'string' && SOURCES_PATH.test(manifest.sources)) {
          sources = readSources(root, manifest.sources)
          report(null, 'source', sources.problems)
        }
        // An invalid top11Mean is a pool problem; it does not fall back to the measured range.
        if (manifest.top11Mean !== undefined) {
          if (isTop11MeanRange(manifest.top11Mean)) range = { ...manifest.top11Mean, origin: `top11Mean of ${POOL_MANIFEST}` }
        } else if (typeof manifest.ratingReference === 'string' && activeChunks.includes(manifest.ratingReference)) {
          const reference = manifest.ratingReference === CHAMPIONS_CHUNK
            ? active.championsSquads()
            : [...active.chunks.get(manifest.ratingReference).values()].map((item) => item.squad)
          const measured = ratingRange(reference)
          if (measured) range = { ...measured, origin: `measured over the ${reference.length} squads of ${quote(manifest.ratingReference)}` }
          else report(null, 'pool', `ratingReference ${quote(manifest.ratingReference)} has no squad to measure`)
        }
      }
    }

    let replacements = 0
    for (const { file, id, squad } of pool.files) {
      const replaced = live.get(id)?.squad ?? null
      if (replaced) replacements += 1

      report(id, 'schema', validateSquadSchema(squad, { fileName: file, types, league, replacement: replaced !== null }))
      report(id, 'id-unique', findIdConflicts(id, chunk, { activeIds, stagedIds }))
      if (!isObject(squad)) continue
      const players = Array.isArray(squad.players) ? squad.players : []

      // Rule 3. A roster with no provenance entry does not exist for the validator.
      let sourced = null
      let sourceGoalkeepers = 0
      if (sources && sources.rosters && sources.provenance) {
        const roster = sources.rosters[id]
        const provenance = sources.provenance[id]
        if (roster === undefined) {
          report(id, 'source', `no roster in ${manifest.sources}/rosters.json: a squad without a traceable source stays out`)
        } else if (provenance === undefined) {
          report(id, 'source', `the roster has no entry in ${manifest.sources}/provenance.json, so it does not count as a source`)
        } else {
          report(id, 'source', validateProvenance(provenance))
          report(id, 'source', validateRoster(roster, id))
          const match = matchPlayersToSource({
            players,
            roster,
            overrides: sources.overrides[id],
            legacyNames: replaced && Array.isArray(replaced.players) ? replaced.players.map((player) => player?.name).filter(isText) : [],
          })
          report(id, 'source', match.messages)
          sourced = match.sourced
          sourceGoalkeepers = rosterPlayers(roster).filter((player) => player.coarse === 'GK').length
        }
      }

      report(id, 'coverage', validateCoverage({ players, sourced, sourceGoalkeepers }))
      report(id, 'name-unique', findDuplicateNames(players)
        .map(({ name, first }) => `player ${quote(name)} repeats ${quote(first)} (names are compared without accents, case or punctuation)`))
      report(id, 'rating', validateOveralls(players))
      report(id, 'rating', validateTop11Mean(players, range))

      // Not a problem of the staged data: see `identityRefs` above. The champions module is parsed
      // only for an id it also holds, and only when the staged copy alone leaves a reference behind.
      if (replaced) {
        let stale = findStaleIdentityRefs({ id, players, ...identity })
        if (stale.length && active.championsIds.has(id)) {
          const otherCopies = active.championsSquads().filter((copy) => copy?.id === id).map((copy) => copy.players)
          stale = findStaleIdentityRefs({ id, players, otherCopies, ...identity })
        }
        for (const message of stale) identityRefs.push({ chunk, id, rule: 'identity', message })
      }
    }
    summary.push({ chunk, squads: pool.files.length, replacements })
  }

  return { problems, identityRefs, pools: summary, active: { chunks: activeIds.size, squads: activeCount } }
}

/** The contract entry: the list of problems `{ chunk, id, rule, message }` of <root>/data-staging/. */
export function validateStagedSquads(options) {
  return checkStagedSquads(options).problems
}

export function formatProblems(problems) {
  return problems
    .map(({ chunk, id, rule, message }) => `[${rule}] ${[chunk, id].filter(Boolean).join('/') || STAGING_DIR}: ${message}`)
    .join('\n')
}

/**
 * @param {{ problems: *, identityRefs?: *[], pools: *, active: * }} report
 */
export function formatSummary({ problems, identityRefs = [], pools, active }) {
  const squads = pools.reduce((total, pool) => total + pool.squads, 0)
  const replacements = pools.reduce((total, pool) => total + pool.replacements, 0)
  const names = pools.length ? ` (${pools.map((pool) => `${pool.chunk}: ${pool.squads}`).join(', ')})` : ''
  return `${STAGING_DIR}: checked ${pools.length} pool(s), ${squads} squad(s)${names}, ${replacements} replacement(s), `
    + `against ${active.squads} live squad ids in ${active.chunks} chunks: ${problems.length} problem(s)`
    + (identityRefs.length ? `, ${identityRefs.length} draft identity reference(s) left to the activation PR` : '')
}

/** The lines that tell the activation PR which identity references to fix; none when there is none. */
export function formatIdentityRefs(identityRefs) {
  if (!identityRefs.length) return []
  return [
    `Draft identity: ${identityRefs.length} reference(s) of ${HOMONYMS_FILE} or ${PLAYER_ALIASES_FILE} name a player who is not in`,
    '  the squad that replaces a live one. Fix the two maps in the activation PR, before the engine bundle is built (they are',
    '  in it): tests/homonyms.test.ts fails from the move until then.',
    ...formatProblems(identityRefs).split('\n').map((line) => `  ${line}`),
  ]
}

// `node scripts/stagedSquads.mjs` prints the same report the test gives.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = checkStagedSquads({ root: resolve(import.meta.dirname, '..') })
  console.log(formatSummary(report))
  // Printed, never an exit code: staged data cannot fix an engine input.
  for (const line of formatIdentityRefs(report.identityRefs)) console.log(line)
  if (report.problems.length) {
    console.error(formatProblems(report.problems))
    process.exit(1)
  }
}
