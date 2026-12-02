// Turn the fetched club-season rosters of a league chunk into staged squad files.
//
//   node scripts/generate-league-squads.mjs --league=<chunk> [--only=<id,...>] [--dry-run]
//
// Reads data-sources/<chunk>/{editions,clubs,rosters,provenance,curiosities,roster-details,anchor-overrides,position-evidence}.json and the
// squads the game already has, and writes data-staging/<chunk>/<id>.json, data-staging/<chunk>/pool.json
// and data-sources/<chunk>/generation-report.md. Nothing under src/ is written.
//
// Optional position-evidence.json adds reviewed positions and exclusions keyed by exact roster name.
// Its source refs document those decisions without replacing the roster's own provenance.
//
// A squad is written only when it has a roster, its provenance, the club data (short name, colours)
// and a hand-written title and curiosity. Everything else is skipped with its reason in the report.
// The generator writes no text of its own: no title, no curiosity, no legacy line.
// The same input gives byte-identical output: no dates, no random numbers.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { planClubSeasons } from './fetch-club-season-sources.mjs'
import { loadGameSquads, nameKey, NATIONAL_CHUNKS, top11Mean } from './gameSquads.mjs'
import { validateProvenance } from './stagedSquads.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const USAGE = 'Usage: node scripts/generate-league-squads.mjs --league=<chunk> [--only=<id,...>] [--dry-run] [--historical] [--sources-dir=<dir>] [--staging-dir=<dir>] [--curiosities=<file>]'
const POS_ORDER = ['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA']
const GENERIC_LINES = ['ZAG,LD,LE', 'VOL,MEI', 'CA,PD,PE'].map(line => line.split(',').sort().join(','))

function historicalPositions(positions) {
  if (!Array.isArray(positions) || !positions.length || new Set(positions).size !== positions.length
    || positions.some(pos => !POS_ORDER.includes(pos))) return false
  return !(positions.includes('GOL') && positions.length !== 1) && !GENERIC_LINES.includes([...positions].sort().join(','))
}
const LANGS = ['pt', 'en', 'es']

// ---- Positions ---------------------------------------------------------------------------------

// A source that only says GK/DF/MF/FW: the mapping `genericPosition` of
// scripts/generate-champions-data.cjs uses when it has no lineup to place the player in.
export const COARSE_TO_POS = { GK: ['GOL'], DF: ['ZAG', 'LD', 'LE'], MF: ['VOL', 'MEI'], FW: ['CA', 'PD', 'PE'] }

// A source that says more (a squad table with RB, CB, DM...): the DETAIL_TO_POS table of the same
// script, keyed by the labels English Wikipedia squad tables use.
export const FINE_TO_POS = new Map(Object.entries({
  GOL: ['gk', 'goalkeeper'],
  LD: ['rb', 'right back', 'right full back'],
  'LD,PD': ['rwb', 'right wing back'],
  LE: ['lb', 'left back', 'left full back'],
  'LE,PE': ['lwb', 'left wing back'],
  'LD,LE': ['fb', 'wb', 'full back', 'wing back'],
  ZAG: ['cb', 'sw', 'centre back', 'center back', 'central defender', 'sweeper', 'libero'],
  VOL: ['dm', 'cdm', 'defensive midfielder', 'holding midfielder'],
  'VOL,MEI': ['cm', 'central midfielder', 'centre midfielder'],
  MEI: ['am', 'cam', 'attacking midfielder', 'playmaker'],
  'PD,MEI': ['rm', 'right midfielder'],
  'PE,MEI': ['lm', 'left midfielder'],
  PD: ['rw', 'right winger'],
  PE: ['lw', 'left winger'],
  'PD,PE': ['w', 'wf', 'winger'],
  CA: ['st', 'cf', 'striker', 'centre forward', 'center forward'],
  'CA,MEI': ['ss', 'second striker'],
}).flatMap(([positions, labels]) => labels.map(label => [label, positions.split(',')])))

// { pos, origin }: `source` when the page gave a detailed position, `coarse` when only GK/DF/MF/FW.
export function positionsFor(coarse, fine) {
  if (!COARSE_TO_POS[coarse]) throw new Error(`Unknown coarse position: ${coarse}`)
  if (coarse === 'GK') return { pos: ['GOL'], origin: fine ? 'source' : 'coarse' }
  const mapped = String(fine ?? '').split(/\s*(?:\/|,|&|\bor\b|\band\b)\s*/i).map(part => FINE_TO_POS.get(nameKey(part)))
  if (!fine || mapped.some(positions => !positions)) return { pos: [...COARSE_TO_POS[coarse]], origin: 'coarse' }
  const pos = POS_ORDER.filter(position => position !== 'GOL' && mapped.some(positions => positions.includes(position)))
  return pos.length ? { pos, origin: 'source' } : { pos: [...COARSE_TO_POS[coarse]], origin: 'coarse' }
}

// ---- Roles -------------------------------------------------------------------------------------

const LINE_UP = { GK: 1, DF: 4, MF: 3, FW: 3 }
// A squad player outside the eleven is `rodizio` from this share of the appearances of the most-used outfield player.
export const ROTATION_SHARE = 0.3

// The eleven: one goalkeeper, four defenders, three midfielders and three forwards, each line filled
// by matches started when the source has them for at least eleven players, else by appearances,
// else by squad order (shirt numbers 1 to 11 first). A line that is short is completed with the
// next outfield players. Outside the eleven, `rodizio` needs appearances; without them every other
// player is `reserva`. Each player may carry `starts` next to the roster fields.
export function assignRoles(players, editorialOrder = null) {
  const indexed = players.map((player, index) => ({ player, index }))
  // An editorial playing order (curiosities.json `order`, best player first, the usual eleven
  // first) replaces the squad order when the source has no appearances: the first eleven names are
  // the eleven, the next ones `rodizio`, everyone the order leaves out `reserva`.
  const ranked = editorialRanks(players, editorialOrder)
  if (ranked) {
    const roles = players.map((_, index) => (ranked[index] < 11 ? 'titular' : ranked[index] < Infinity ? 'rodizio' : 'reserva'))
    return { roles, basis: 'editorial order', ranks: ranked }
  }
  const enough = field => players.filter(player => player[field] != null).length >= 11 && players.some(player => player[field] > 0)
  const basis = enough('starts') ? 'starts' : enough('apps') ? 'appearances' : 'squad order'
  const used = player => (basis === 'starts' ? player.starts : player.apps) ?? -1
  const late = player => (player.no >= 1 && player.no <= 11 ? 0 : 1)
  const order = basis === 'squad order'
    ? (a, b) => late(a.player) - late(b.player) || a.index - b.index
    : (a, b) => used(b.player) - used(a.player) || (b.player.apps ?? -1) - (a.player.apps ?? -1) || a.index - b.index
  const chosen = new Set()
  for (const [coarse, wanted] of Object.entries(LINE_UP)) {
    for (const entry of indexed.filter(({ player }) => player.coarse === coarse).sort(order).slice(0, wanted)) chosen.add(entry.index)
  }
  for (const entry of indexed.filter(({ index, player }) => !chosen.has(index) && player.coarse !== 'GK').sort(order)) {
    if (chosen.size >= 11) break
    chosen.add(entry.index)
  }
  const mostUsed = Math.max(0, ...indexed.filter(({ player }) => player.coarse !== 'GK').map(({ player }) => player.apps ?? 0))
  const threshold = Math.max(1, Math.round(mostUsed * ROTATION_SHARE))
  const roles = indexed.map(({ player, index }) => (chosen.has(index) ? 'titular'
    : basis !== 'squad order' && (player.apps ?? 0) >= threshold ? 'rodizio' : 'reserva'))
  return { roles, basis }
}

// Rank of each player in an editorial order (Infinity = not listed), or null when there is no
// usable order: fewer than 11 names, a name that is not in the roster, a repeated name, or not
// exactly one goalkeeper among the first eleven.
export function editorialRanks(players, order) {
  if (!Array.isArray(order) || order.length < 11) return null
  const byKey = new Map(players.map((player, index) => [nameKey(player.name), index]))
  const ranks = players.map(() => Infinity)
  for (const [rank, name] of order.entries()) {
    const index = byKey.get(nameKey(name))
    if (index === undefined || ranks[index] !== Infinity) throw new Error(`Editorial order: ${JSON.stringify(name)} is not a roster player or is listed twice`)
    ranks[index] = rank
  }
  const keepers = players.filter((player, index) => ranks[index] < 11 && player.coarse === 'GK').length
  if (keepers !== 1) throw new Error(`Editorial order: the first eleven names hold ${keepers} goalkeepers (1 needed)`)
  return ranks
}

// ---- Ratings -----------------------------------------------------------------------------------

// Target of the mean of the eleven best ratings of a champion, by club tier. Measured on the English
// pool (src/data/squads/english, titleType league, 18 Nov 2026): champions since 1991 have a top-11
// mean between 79.8 and 85.9 (quartiles 82.5 / 83.6 / 85.2); Leicester 2016 and Blackburn 1995 sit
// at 80, Arsenal near 82, Manchester City, Chelsea and Liverpool near 85.
export const TIER_TARGET = { S: 84.5, A: 82, B: 80, C: 78.5 }
// English runners-up sit 1.2 (all years) to 2.0 (since 1991) below the champions.
export const KIND_SHIFT = { champion: 0, runnerup: -1.5, campaign: -3 }
// Mean distance of the n-th best rating of an English league squad to its top-11 mean (169 squads).
// The first eleven values add up to zero, so the curve leaves the top-11 mean on the target.
export const STARTER_CURVE = [5.6, 3.6, 2.2, 1.1, 0.3, -0.6, -1.1, -1.8, -2.5, -3.1, -3.7]
export const BENCH_CURVE = [-4.6, -5.5, -6.3, -7.2, -8.0, -8.8, -9.8, -10.7, -11.7, -13.0, -14.1, -15.2, -17.2]
// Without appearances there is nothing to rank players by: the eleven get the target, the others
// this distance (English `rodizio` players average -6.2 and `reserva` players -11.6).
export const FLAT_BENCH = -9
// In the ranking inside the squad, the top scorer's goals weigh this much of a full season of starts.
export const GOALS_WEIGHT = 0.6
export const RATING_FLOOR = -20
// An existing rating of the same player counts when the two squads are at most this many years apart.
export const ANCHOR_WINDOW = 3
const ROLE_RANK = { titular: 0, rodizio: 1, reserva: 2 }

// `kindShift` lets one batch keep its own reviewed shift for a kind (editions.rating.kindShift).
export function ratingTarget({ tier, kind, leagueOffset = 0, kindShift = {} }) {
  if (TIER_TARGET[tier] == null) throw new Error(`Unknown club tier: ${tier}`)
  const shift = Object.hasOwn(kindShift, kind) ? kindShift[kind] : KIND_SHIFT[kind]
  if (typeof shift !== 'number') throw new Error(`No rating shift for kind: ${kind}`)
  return TIER_TARGET[tier] + shift + leagueOffset
}

// Ratings of the curve, before anchors: one integer per player, in the order of `players`.
export function curveRatings(players, roles, basis, target, ranks = null) {
  const clamp = value => Math.min(99, Math.max(40, Math.round(value)))
  if (basis === 'squad order') return roles.map(role => clamp(target + (role === 'titular' ? 0 : FLAT_BENCH)))
  if (basis === 'editorial order') {
    // The editorial order is the ranking: the n-th name takes the n-th value of the curve.
    const order = players.map((_, index) => index).sort((a, b) => ranks[a] - ranks[b] || a - b)
    const ratings = []
    order.forEach((index, rank) => { ratings[index] = clamp(target + Math.max(RATING_FLOOR, curveOffset(rank))) })
    return ratings
  }
  const used = player => (basis === 'starts' ? player.starts : player.apps) ?? 0
  const maxUsed = Math.max(1, ...players.map(used))
  const maxGoals = Math.max(1, ...players.map(player => player.goals ?? 0))
  // Share of the matches started (or of the appearances), plus the share of the goals for outfield players.
  const weight = player => used(player) / maxUsed + (player.coarse === 'GK' ? 0 : GOALS_WEIGHT * (player.goals ?? 0) / maxGoals)
  const order = players.map((player, index) => ({ index, role: ROLE_RANK[roles[index]], weight: weight(player) }))
    .sort((a, b) => a.role - b.role || b.weight - a.weight || a.index - b.index)
  const ratings = []
  order.forEach(({ index }, rank) => { ratings[index] = clamp(target + Math.max(RATING_FLOOR, curveOffset(rank))) })
  return ratings
}

function curveOffset(rank) {
  const bench = rank - STARTER_CURVE.length
  return bench < 0 ? STARTER_CURVE[rank]
    : bench < BENCH_CURVE.length ? BENCH_CURVE[bench] : BENCH_CURVE.at(-1) - (bench - BENCH_CURVE.length + 1)
}

// The Champions chunk stores raw ratings: src/data/championsPool.ts lowers them by 6 to 10 before
// any game reads them, so they would anchor a league squad several points too high.
export const RAW_RATING_CHUNKS = new Set(['champions'])

// Existing ratings by player name, from the club pools only (the national-team pools follow another
// scale, the Champions chunk is raw). Names the game lists as homonyms (src/data/homonyms.json) never anchor.
export function anchorIndex(gameSquads, homonyms = {}) {
  const ambiguous = new Set(Object.keys(homonyms).map(nameKey))
  const index = new Map()
  for (const { chunk, squad } of gameSquads) {
    if (NATIONAL_CHUNKS.has(chunk) || RAW_RATING_CHUNKS.has(chunk)) continue
    for (const player of squad.players) {
      const key = nameKey(player.name)
      if (!key || ambiguous.has(key)) continue
      index.set(key, [...(index.get(key) ?? []), { chunk, id: squad.id, year: squad.year, club: nameKey(squad.club),
        overall: player.overall, starter: player.facts?.role === 'titular' }])
    }
  }
  return index
}

// The rating the game already gives this player within ANCHOR_WINDOW years: the nearest squad, the
// same club first; several squads at the same distance are averaged. Two guards keep a name match
// from importing the wrong number: the player must have had the same standing there (in the eleven
// or outside it), because a reserve of one squad is often a starter of another; and a one-word name
// ("Danilo") is only trusted inside the same club, where two players of that name are unlikely.
export function anchorFor(index, { name, year, starter, clubKeys, ownId = null }) {
  const key = nameKey(name)
  const candidates = (index.get(key) ?? [])
    .filter(entry => entry.id !== ownId && entry.starter === starter && Math.abs(entry.year - year) <= ANCHOR_WINDOW)
    .map(entry => ({ ...entry, sameClub: clubKeys.has(entry.club), distance: Math.abs(entry.year - year) }))
    .filter(entry => entry.sameClub || key.includes(' '))
  if (!candidates.length) return null
  const best = candidates.sort((a, b) => Number(b.sameClub) - Number(a.sameClub) || a.distance - b.distance || (a.id < b.id ? -1 : 1))
  const chosen = best.filter(entry => entry.sameClub === best[0].sameClub && entry.distance === best[0].distance)
  return { overall: Math.round(chosen.reduce((sum, entry) => sum + entry.overall, 0) / chosen.length), from: chosen.map(entry => `${entry.chunk}:${entry.id}`) }
}

// ---- Inputs ------------------------------------------------------------------------------------

function readJson(file, fallback) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback
}

export function validProvenance(entry) {
  if (!entry || typeof entry.source !== 'string') return false
  if (entry.source === 'wikipedia') {
    return Number.isInteger(entry.revid) && typeof entry.lang === 'string' && typeof entry.title === 'string'
      && entry.url === `https://${entry.lang}.wikipedia.org/w/index.php?oldid=${entry.revid}`
  }
  return /^https:\/\//.test(entry.url ?? '') && typeof entry.retrieved_at === 'string'
}

const validText = text => text && typeof text === 'object' && LANGS.every(lang => typeof text[lang] === 'string' && text[lang].trim() !== '')
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isNonblank = value => typeof value === 'string' && value.trim() !== ''
const POSITION_EVIDENCE_FILE = 'position-evidence.json'

function validatePositionEvidence(evidence) {
  const fail = (path, message) => { throw new Error(`${POSITION_EVIDENCE_FILE} ${path}: ${message}`) }
  if (!isRecord(evidence) || !isRecord(evidence.sources) || !isRecord(evidence.squads)) {
    fail('root', 'expected sources and squads objects')
  }
  const { sources, squads } = evidence
  for (const [ref, entry] of Object.entries(sources)) {
    const path = `sources[${JSON.stringify(ref)}]`
    if (!isNonblank(ref)) fail(path, 'source ref cannot be blank')
    const problems = validateProvenance(entry)
    if (problems.length) fail(path, problems.join('; '))
  }
  const checkRef = (ref, path) => {
    if (!isNonblank(ref) || !Object.hasOwn(sources, ref)) fail(path, `unknown source ref ${JSON.stringify(ref)}`)
  }
  for (const [id, squad] of Object.entries(squads)) {
    const path = `squads[${JSON.stringify(id)}]`
    if (!isRecord(squad) || !isRecord(squad.players) || [squad.excluded, squad.additions].some(value => value !== undefined && !isRecord(value))) {
      fail(path, 'expected a players object and optionally excluded and additions objects')
    }
    const checkPlayer = (name, entry, playerPath) => {
      if (!isNonblank(name) || !isRecord(entry)) fail(playerPath, 'expected a roster player name and a position record')
      const { pos, source, label, playerId } = entry
      if (!Array.isArray(pos) || !pos.length || !pos.every(position => POS_ORDER.includes(position)) || new Set(pos).size !== pos.length) {
        fail(playerPath, `pos must list distinct game positions (${POS_ORDER.join(', ')}), primary first`)
      }
      checkRef(source, playerPath)
      if (!isNonblank(label)) fail(playerPath, 'label must be nonblank')
      if (playerId !== undefined && (!Number.isSafeInteger(playerId) || playerId <= 0)) fail(playerPath, 'playerId must be a positive integer')
      if (entry.also !== undefined) {
        if (!Array.isArray(entry.also)) fail(playerPath, 'also must list source refs')
        for (const ref of entry.also) checkRef(ref, playerPath)
      }
    }
    for (const [name, entry] of Object.entries(squad.players)) checkPlayer(name, entry, `${path}.players[${JSON.stringify(name)}]`)
    for (const [name, entry] of Object.entries(squad.additions ?? {})) {
      const playerPath = `${path}.additions[${JSON.stringify(name)}]`
      checkPlayer(name, entry, playerPath)
      const { overall, role, leagueApps, leagueStarts, ratingNote, appearanceSource } = entry
      if (!Number.isInteger(overall) || overall < 40 || overall > 99 || !['titular', 'rodizio', 'reserva'].includes(role) || !isNonblank(ratingNote)) {
        fail(playerPath, 'addition requires a reviewed overall, role and rating note')
      }
      if (!Number.isSafeInteger(leagueApps) || leagueApps < 1 || !Number.isSafeInteger(leagueStarts) || leagueStarts < 0 || leagueStarts > leagueApps) {
        fail(playerPath, 'addition requires positive tournament appearances and valid starts')
      }
      if (appearanceSource !== undefined) checkRef(appearanceSource, playerPath)
    }
    for (const [name, entry] of Object.entries(squad.excluded ?? {})) {
      const excludedPath = `${path}.excluded[${JSON.stringify(name)}]`
      if (!isNonblank(name) || !isRecord(entry)) fail(excludedPath, 'expected a roster player name and an exclusion record')
      if (Object.hasOwn(squad.players, name)) fail(excludedPath, 'player also has a reviewed position')
      if (!isNonblank(entry.reason)) fail(excludedPath, 'reason must be nonblank')
      if (!Array.isArray(entry.sources) || !entry.sources.length) fail(excludedPath, 'exclusion requires at least one source ref')
      for (const ref of entry.sources) checkRef(ref, excludedPath)
    }
  }
  return squads
}

// The reference range of rule 6 of the staging contract: the top-11 mean of the reference chunk.
export function referenceRange(gameSquads, chunk) {
  const means = gameSquads.filter(entry => entry.chunk === chunk).map(entry => top11Mean(entry.squad.players))
  if (!means.length) throw new Error(`Rating reference chunk has no squads: ${chunk}`)
  return { min: Math.min(...means), max: Math.max(...means) }
}

// ---- Generation --------------------------------------------------------------------------------

// Pure: everything the generator decides, from parsed inputs. Returns the squads to write, the
// pool manifest and the report text.
export function generateLeague({ editions, clubs, rosters, provenance, curiosities, details = {}, fetchLog = {}, anchorOverrides = {},
  positionEvidence = { sources: {}, squads: {} }, gameSquads, homonyms = {}, only = null, historical = false }) {
  // Historical batches use their own archived participation and detailed positions, not live-roster reviews.
  const evidenceSquads = historical ? {} : validatePositionEvidence(positionEvidence)
  const editorialReport = Object.keys(evidenceSquads).length > 0
  const chunk = editions.chunk
  const items = planClubSeasons(editions, { from: -Infinity, only })
  const fromYear = editions.pool?.fromYear ?? -Infinity
  const inRange = items.filter(item => only || item.year >= fromYear)
  const range = editions.rating?.top11Mean ?? referenceRange(gameSquads, editions.rating?.reference ?? 'english')
  // Historical batches (and callers with rating.anchors false) use league playing time rather than
  // unverified cross-pool name matches.
  const anchors = historical || editions.rating?.anchors === false ? new Map() : anchorIndex(gameSquads, homonyms)
  const others = gameSquads.filter(entry => entry.chunk !== chunk)
  const rows = [], squads = [], anchored = [], fallbacks = [], positionReviews = [], waitingClubs = new Map()

  for (const item of inRange) {
    const club = clubs.clubs[item.club]
    const row = { id: item.id, kind: item.kind, status: 'skipped', reasons: [], revid: null, players: null, goalkeepers: null, mean: null, target: null, shift: null, anchored: null, roles: null, sourced: null }
    rows.push(row)
    if (!item.inPool) { row.reasons.push(`outside the pool (kind ${item.kind})`); continue }
    if (!club) { row.reasons.push(`club ${item.club} is not in clubs.json`); continue }

    // The game already has this club-year in another chunk: the league pool points to that squad.
    const clubKeys = new Set([club.name, item.clubName, ...(club.aliases ?? [])].filter(Boolean).map(nameKey))
    const existing = others.filter(({ squad }) => squad.id === item.id || (squad.year === item.year && clubKeys.has(nameKey(squad.club))))
    if (existing.length) { row.status = 'reused'; row.reasons.push(`reused: ${existing.map(({ squad }) => squad.id).join(', ')}`); continue }

    const roster = rosters[item.id]
    const source = provenance.squads?.[item.id]
    if (!roster) {
      row.reasons.push(!item.article ? `no source: ${item.reason}`
        : fetchLog[item.id]?.status === 'failed' ? `no roster: ${fetchLog[item.id].reason}` : 'no roster: not fetched yet')
      continue
    }
    if (!validProvenance(source)) { row.reasons.push('roster without a valid provenance entry'); continue }
    row.revid = source.revid ?? null
    row.players = roster.players.length
    row.goalkeepers = roster.players.filter(player => player.coarse === 'GK').length
    const names = roster.players.map(player => nameKey(player.name))
    const repeated = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))]
    if (roster.players.length < 11) row.reasons.push(`roster has ${roster.players.length} players (11 needed)`)
    if (!row.goalkeepers) row.reasons.push('roster has no goalkeeper')
    if (repeated.length) row.reasons.push(`two source players share a display name (${repeated.join(', ')}): the display names need a decision by hand`)
    if (roster.players.some(player => !COARSE_TO_POS[player.coarse])) row.reasons.push('roster has a player without GK/DF/MF/FW')
    if (historical && (roster.players.length > 30 || roster.players.some(player =>
      !Number.isInteger(player.apps) || player.apps < 1
      || !historicalPositions(details[item.id]?.[player.name]?.positions)))) {
      row.reasons.push('historical rosters require 11–30 league participants with detailed positions')
    }
    if (row.reasons.length) continue

    const missing = ['shortName', 'colors'].filter(field => !club[field])
    if (missing.length) {
      row.reasons.push(`waiting for club data (${missing.join(', ')})`)
      waitingClubs.set(club.slug, missing)
    }
    const text = curiosities[item.id]
    if (!validText(text?.title) || !validText(text?.curiosity)) row.reasons.push('waiting for text')
    const titleType = editions.titleTypes[item.kind]

    const positionReview = Object.hasOwn(evidenceSquads, item.id) ? evidenceSquads[item.id] : null
    const reviewedPositions = positionReview?.players ?? {}
    const excluded = positionReview?.excluded ?? {}
    const additions = Object.entries(positionReview?.additions ?? {})
    if (positionReview) {
      const rosterNames = new Set(roster.players.map(player => player.name))
      for (const name of [...Object.keys(reviewedPositions), ...Object.keys(excluded)]) {
        if (!rosterNames.has(name)) throw new Error(`${POSITION_EVIDENCE_FILE} ${item.id}: ${JSON.stringify(name)} is not an exact roster player name`)
      }
      const occupied = new Set(names)
      for (const [name] of additions) {
        const key = nameKey(name)
        if (occupied.has(key)) throw new Error(`${POSITION_EVIDENCE_FILE} ${item.id}: addition ${JSON.stringify(name)} matches another roster name`)
        occupied.add(key)
      }
    }

    const extra = details[item.id] ?? {}
    const sourced = roster.players.map(player => ({ ...player, starts: extra[player.name]?.starts ?? null }))
    let assigned
    try { assigned = assignRoles(sourced, text?.order ?? null) } catch (error) { row.reasons.push(error.message); continue }
    const { roles, basis, ranks } = assigned
    const target = ratingTarget({ tier: club.tier, kind: item.kind, leagueOffset: editions.rating?.leagueOffset ?? 0, kindShift: editions.rating?.kindShift })
    const curve = curveRatings(sourced, roles, basis, target, ranks)
    const squadAnchors = []
    let applied = 0
    const reviewed = anchorOverrides[item.id] ?? {}
    const ratedPlayers = roster.players.map((player, index) => {
      const found = anchorFor(anchors, { name: player.name, year: item.year, starter: roles[index] === 'titular', clubKeys, ownId: item.id })
      // A reviewed override wins: a number replaces the anchor, null removes a wrong name match.
      const override = Object.hasOwn(reviewed, player.name) ? reviewed[player.name] : undefined
      const anchor = override === undefined ? found : override === null ? null : { overall: override, from: ['anchor-overrides.json'] }
      if (anchor) { applied++; squadAnchors.push(`${player.name} ${anchor.overall} (curve ${curve[index]}) from ${anchor.from.join(', ')}`) }
      else if (found) squadAnchors.push(`${player.name}: anchor ${found.overall} from ${found.from.join(', ')} removed by anchor-overrides.json (curve ${curve[index]} kept)`)
      return { name: player.name, coarse: player.coarse, overall: anchor?.overall ?? curve[index], facts: { role: roles[index] } }
    })
    // Anchors come from pools with other scales (a European final squad sits above a league squad).
    // Keep the shift based on the original roster too, so reviewed exclusions don't re-rate anyone.
    const before = top11Mean(ratedPlayers)
    const shift = before > range.max ? -Math.ceil(before - range.max) : before < range.min ? Math.ceil(range.min - before) : 0
    if (shift) for (const player of ratedPlayers) player.overall = Math.min(99, Math.max(40, player.overall + shift))
    const players = ratedPlayers.flatMap(player => {
      const { name, coarse } = player
      if (Object.hasOwn(excluded, name)) {
        const { sources, reason } = excluded[name]
        positionReviews.push(`- ${item.id}: ${name} excluded (${sources.join(', ')}): ${reason}`)
        return []
      }
      const fine = extra[name]?.fine
      if (historical) return [{ ...player, pos: extra[name].positions, origin: 'source' }]
      if (Object.hasOwn(reviewedPositions, name)) {
        const { pos, source, label } = reviewedPositions[name]
        positionReviews.push(`- ${item.id}: ${name} (${source}: ${label}) → ${pos.join('/')}`)
        return [{ ...player, pos: [...pos], origin: 'reviewed', fine }]
      }
      return [{ ...player, ...positionsFor(coarse, fine), fine }]
    })
    for (const [name, { pos, source, overall, role, ratingNote, leagueApps }] of additions) {
      positionReviews.push(`- ${item.id}: ${name} restored (${source}, ${leagueApps} apps) → ${pos.join('/')}; ${ratingNote}`)
      players.push({ name, pos: [...pos], overall, facts: { role }, origin: 'reviewed' })
    }
    if (positionReview) {
      row.players = players.length
      row.goalkeepers = players.filter(player => player.pos.includes('GOL')).length
      if (players.length < 11) row.reasons.push(`reviewed roster has ${players.length} players (11 needed)`)
      if (!row.goalkeepers) row.reasons.push('reviewed roster has no goalkeeper')
    }
    row.shift = shift
    row.mean = players.length >= 11 ? top11Mean(players) : null
    row.target = target
    row.anchored = applied
    row.roles = basis
    row.sourced = players.filter(player => player.origin !== 'coarse').length
    if (row.mean !== null && (row.mean < range.min || row.mean > range.max)) {
      row.reasons.push(`top-11 mean ${row.mean.toFixed(1)} outside the reference range ${range.min.toFixed(1)} to ${range.max.toFixed(1)}`)
    }
    if (squadAnchors.length) anchored.push({ id: item.id, lines: squadAnchors })
    if (row.reasons.length) continue

    row.status = 'written'
    for (const { name, coarse, fine, pos, origin } of players) {
      // GK already identifies a single game position; it does not need a generic assignment.
      if (origin === 'coarse' && coarse !== 'GK') fallbacks.push({ id: item.id, name, coarse, fine, pos })
    }
    squads.push({ id: item.id, year: item.year, club: item.clubName ?? club.name, shortName: club.shortName,
      title: Object.fromEntries(LANGS.map(lang => [lang, text.title[lang]])), titleType, league: editions.league,
      colors: { primary: club.colors.primary, secondary: club.colors.secondary },
      curiosity: Object.fromEntries(LANGS.map(lang => [lang, text.curiosity[lang]])),
      players: players.map(({ name, pos, overall, facts }) => ({ name, pos, overall, facts })) })
  }

  const pool = { chunk, league: editions.league, sources: `data-sources/${chunk}`, ratingReference: editions.rating?.reference ?? 'english',
    ...(editions.rating?.top11Mean ? { top11Mean: editions.rating.top11Mean } : {}) }
  const report = renderReport({ editions, rows, anchored, fallbacks, positionReviews, waitingClubs, range, only,
    before: items.length - inRange.length, fromYear, showPositionAudit: editorialReport || fallbacks.length > 0 })
  return { squads, pool, report, rows, fallbackCount: fallbacks.length }
}

function renderReport({ editions, rows, anchored, fallbacks, positionReviews, waitingClubs, range, only, before, fromYear, showPositionAudit }) {
  const count = status => rows.filter(row => row.status === status).length
  const cell = value => (value == null ? '—' : value)
  const lines = [`# ${editions.competition} (${editions.chunk}): generation report`, '',
    'Written by `scripts/generate-league-squads.mjs`. One line per club-season of the plan.',
    ...(only ? [`Partial run: --only=${only.join(',')}.`] : []),
    `Squads: ${rows.length}. Written: ${count('written')}. Reused from another chunk: ${count('reused')}. Skipped: ${count('skipped')}.`,
    ...(before ? [`${before} club-seasons that ended before ${fromYear} are outside the pool and are not listed.`] : []), '',
    '| Squad | Kind | Status | Reason | Revision | Players | GK | Top-11 mean | Target | Shift | Anchored | Roles from | Detailed positions |',
    '|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|',
    ...rows.map(row => `| ${row.id} | ${row.kind} | ${row.status} | ${row.reasons.join('; ') || '—'} | ${cell(row.revid)} | ${cell(row.players)} | ${cell(row.goalkeepers)} | ${row.mean == null ? '—' : row.mean.toFixed(1)} | ${cell(row.target)} | ${cell(row.shift)} | ${cell(row.anchored)} | ${cell(row.roles)} | ${cell(row.sourced)} |`),
    '', '## What the columns mean', '',
    '- Status `written`: the squad file is in the staging directory. `reused`: the game already has this club-year in another chunk; the league pool points to that squad. `skipped`: see the reason.',
    '- Revision: the immutable Wikipedia revision the roster was read from (see `provenance.json`).',
    `- Top-11 mean: mean of the eleven highest ratings. Reference range (${editions.rating?.top11Mean ? 'set in editions.json' : `chunk ${editions.rating?.reference ?? 'english'}`}): ${range.min.toFixed(1)} to ${range.max.toFixed(1)}. Target: club tier and kind, before anchors.`,
    ...(showPositionAudit ? [
      '- Shift: points added to every rating when the anchors took the original roster’s top-11 mean out of the reference range. Exclusions do not change the shift.',
      `- Anchored: ratings applied before exclusions from a squad the game already has (same player name, same standing in or outside the eleven, at most ${ANCHOR_WINDOW} years apart) or from a reviewed override.`,
    ] : [
      '- Shift: points added to every rating of the squad when the anchors took its top-11 mean out of the reference range.',
      `- Anchored: ratings copied from a squad the game already has (same player name, same standing in or outside the eleven, at most ${ANCHOR_WINDOW} years apart).`,
    ]),
    '- Roles from: `starts` or `appearances` when the source has them; `editorial order` when the text gives a playing order (`order` in curiosities.json: the first eleven names are the eleven, the other listed names `rodizio`); `squad order` otherwise (then no player is `rodizio`).',
    showPositionAudit
      ? '- Detailed positions: reviewed positions or positions mapped from a detailed label (RB, CB, DM...). Generic outfield fallbacks are DF = ZAG/LD/LE, MF = VOL/MEI and FW = CA/PD/PE. GK maps directly to GOL.'
      : '- Detailed positions: players whose position the source gives in detail (RB, CB, DM...). The others have GK/DF/MF/FW only and get the Champions generator mapping: DF = ZAG/LD/LE, MF = VOL/MEI, FW = CA/PD/PE.',
    '- Ratings, roles and the mapped positions are game estimates, not facts of the source.',
    ...(showPositionAudit ? [
      '', `## Reviewed positions and exclusions (${POSITION_EVIDENCE_FILE})`, '',
      ...(positionReviews.length ? positionReviews : ['None.']),
      '', `## Generic position fallbacks (${fallbacks.length} players selected for staging)`, '',
      ...(fallbacks.length ? fallbacks.map(({ id, name, coarse, fine, pos }) =>
        `- ${id}: ${name} (${coarse}${fine ? `; unmapped label ${JSON.stringify(fine)}` : ''}) → ${pos.join('/')}`) : ['None.']),
    ] : []),
    '', '## Clubs waiting for data', '',
    ...(waitingClubs.size ? [...waitingClubs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([slug, fields]) => `- ${slug}: ${fields.join(', ')}`) : ['None.']),
    '', '## Anchored ratings (review every name match)', '',
    ...(anchored.length ? anchored.flatMap(entry => entry.lines.map(line => `- ${entry.id}: ${line}`)) : ['None.']), '']
  return lines.join('\n')
}

export function parseArgs(argv) {
  const options = { league: null, only: null, dryRun: false, historical: false, sourcesDir: null, stagingDir: null, curiosities: null }
  for (const arg of argv) {
    const [, name, value] = arg.match(/^--([a-z-]+)(?:=(.*))?$/) ?? []
    if (name === 'dry-run' && value === undefined) options.dryRun = true
    else if (name === 'historical' && value === undefined) options.historical = true
    else if (name === 'league' && /^[a-z0-9]+$/.test(value ?? '')) options.league = value
    else if (name === 'only' && value) options.only = value.split(',').map(id => id.trim()).filter(Boolean)
    else if (name === 'sources-dir' && value) options.sourcesDir = value
    else if (name === 'staging-dir' && value) options.stagingDir = value
    else if (name === 'curiosities' && value) options.curiosities = value
    else throw new Error(`${USAGE}\nUnknown or malformed argument: ${arg}`)
  }
  if (!options.league) throw new Error(USAGE)
  return options
}

// Read the inputs, generate and (unless `dryRun`) write the squads, pool.json and the report.
export function runGenerate({ league, only = null, dryRun = false, historical = false, root = ROOT, sourcesDir = join(root, 'data-sources', league),
  stagingDir = join(root, 'data-staging', league), curiositiesFile = join(sourcesDir, 'curiosities.json') }) {
  const required = file => {
    if (!existsSync(join(sourcesDir, file))) throw new Error(`Missing ${join(sourcesDir, file)}. See data-sources/README.md.`)
    return JSON.parse(readFileSync(join(sourcesDir, file), 'utf8'))
  }
  const editions = required('editions.json')
  const clubs = required('clubs.json')
  if (historical) {
    const expansion = required('historical-expansion.json')
    // Preserve the original English Wikipedia research plan; the additional batch has its own sources.
    editions.editions = expansion.clubSeasons.map(entry => ({ id: String(entry.year), clubSeasons: [entry] }))
    editions.pool = {}
    editions.titleTypes.campaign = 'guest'
    Object.assign(clubs.clubs, expansion.clubs)
  }
  if (editions.chunk !== league) throw new Error(`editions.json is the plan of ${editions.chunk}, not of ${league}`)
  const result = generateLeague({
    editions, clubs, historical,
    rosters: readJson(join(sourcesDir, 'rosters.json'), {}),
    provenance: readJson(join(sourcesDir, 'provenance.json'), { squads: {} }),
    details: readJson(join(sourcesDir, 'roster-details.json'), {}),
    fetchLog: readJson(join(sourcesDir, 'fetch-log.json'), {}),
    anchorOverrides: readJson(join(sourcesDir, 'anchor-overrides.json'), {}),
    positionEvidence: historical ? undefined : readJson(join(sourcesDir, POSITION_EVIDENCE_FILE), undefined),
    curiosities: readJson(curiositiesFile, {}),
    gameSquads: loadGameSquads(root),
    homonyms: readJson(join(root, 'src/data/homonyms.json'), {}),
    only,
  })
  if (!dryRun) {
    if (result.squads.length) {
      mkdirSync(stagingDir, { recursive: true })
      for (const squad of result.squads) writeFileSync(join(stagingDir, `${squad.id}.json`), `${JSON.stringify(squad, null, 2)}\n`)
      writeFileSync(join(stagingDir, 'pool.json'), `${JSON.stringify(result.pool, null, 2)}\n`)
    }
    const reportFile = join(sourcesDir, historical ? 'historical-generation-report.md' : 'generation-report.md')
    writeFileSync(reportFile, result.report)
    if (result.fallbackCount) {
      console.warn(`Warning: ${result.fallbackCount} players written with generic position fallbacks; see ${JSON.stringify(reportFile)}`)
    }
  }
  return result
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const result = runGenerate({ league: options.league, only: options.only, dryRun: options.dryRun, historical: options.historical,
    ...(options.sourcesDir ? { sourcesDir: options.sourcesDir } : {}), ...(options.stagingDir ? { stagingDir: options.stagingDir } : {}),
    ...(options.curiosities ? { curiositiesFile: options.curiosities } : {}) })
  if (options.dryRun) console.log(result.report)
  const count = status => result.rows.filter(row => row.status === status).length
  console.log(`${options.league}: ${count('written')} squads ${options.dryRun ? 'ready (dry run, nothing written)' : 'written'}, ${count('reused')} reused, ${count('skipped')} skipped.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main() } catch (error) { console.error(`League squad generation failed: ${error.message}`); process.exitCode = 1 }
}
