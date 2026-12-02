// Fetch the club-season rosters of a league chunk from Wikipedia and record where each came from.
//
//   node scripts/fetch-club-season-sources.mjs --league=<chunk> [--from=YYYY --to=YYYY] [--only=<id,...>] [--dry-run]
//
// Reads data-sources/<chunk>/editions.json (the plan) and, for every planned club-season that has an
// article, asks the MediaWiki API for the current revision, reads the first-team squad out of the
// wikitext and writes rosters.json, provenance.json, roster-details.json, fetch-log.json and
// fetch-report.md in the same directory. A run merges into what the files already hold, so a league
// can be fetched in batches. A page whose squad cannot be read is a failure with its reason in the
// report: never a partial or invented roster. Exit code 1 when the batch read no roster at all.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readerFor } from './club-season-readers/index.mjs'
import { createRevisionFetcher, DEFAULT_USER_AGENT } from './wikipediaRevisions.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const USAGE = 'Usage: node scripts/fetch-club-season-sources.mjs --league=<chunk> [--from=YYYY --to=YYYY] [--only=<id,...>] [--dry-run] [--sources-dir=<dir>]'
const KIND_ORDER = ['champion', 'runnerup']

export function parseArgs(argv) {
  const options = { league: null, from: null, to: null, only: null, dryRun: false, sourcesDir: null }
  for (const arg of argv) {
    const [, name, value] = arg.match(/^--([a-z-]+)(?:=(.*))?$/) ?? []
    if (name === 'dry-run' && value === undefined) options.dryRun = true
    else if (name === 'league' && /^[a-z0-9]+$/.test(value ?? '')) options.league = value
    else if ((name === 'from' || name === 'to') && /^\d{4}$/.test(value ?? '')) options[name] = Number(value)
    else if (name === 'only' && value) options.only = value.split(',').map(id => id.trim()).filter(Boolean)
    else if (name === 'sources-dir' && value) options.sourcesDir = value
    else throw new Error(`${USAGE}\nUnknown or malformed argument: ${arg}`)
  }
  if (!options.league) throw new Error(USAGE)
  return options
}

// One entry per club-season of the plan (a club that is champion of one tournament and runner-up of
// another in the same season is one club-season; its kind is the best of its roles).
export function planClubSeasons(editions, { from = null, to = null, only = null } = {}) {
  const first = from ?? editions.pool?.fromYear ?? -Infinity
  const last = to ?? Infinity
  const byId = new Map()
  for (const edition of editions.editions) {
    for (const entry of edition.clubSeasons) {
      const known = byId.get(entry.id)
      if (known && (known.club !== entry.club || known.year !== entry.year || known.article !== entry.article)) {
        throw new Error(`editions.json: club-season ${entry.id} is described in two different ways`)
      }
      const item = known ?? { ...entry, roles: [] }
      item.roles.push({ edition: edition.id, kind: entry.kind })
      byId.set(entry.id, item)
    }
  }
  const rank = kind => (KIND_ORDER.includes(kind) ? KIND_ORDER.indexOf(kind) : KIND_ORDER.length)
  const items = [...byId.values()].map(item => {
    const best = [...item.roles].sort((a, b) => rank(a.kind) - rank(b.kind))[0]
    return { ...item, kind: best.kind, edition: best.edition, inPool: Boolean(editions.titleTypes?.[best.kind]) }
  }).sort((a, b) => a.year - b.year || (a.id < b.id ? -1 : 1))
  if (only) {
    const unknown = only.filter(id => !byId.has(id))
    if (unknown.length) throw new Error(`--only names club-seasons that are not in editions.json: ${unknown.join(', ')}`)
    return items.filter(item => only.includes(item.id))
  }
  return items.filter(item => item.year >= first && item.year <= last)
}

export function rosterOf(item, clubs, players) {
  return { id: item.id, year: item.year, club: item.clubName ?? clubs.clubs[item.club].name, edition: item.edition, kind: item.kind,
    players: players.map(({ name, article, coarse, no, nat, apps, goals }) => ({ name, article, coarse, no, nat, apps, goals })) }
}

// What the source says beyond the roster shape of the contract, per player name: `fine`, the
// position label when it is more detailed than GK/DF/MF/FW, and `starts`, the matches started.
export function detailsOf(players) {
  return Object.fromEntries(players.map(player => [player.name, {
    ...(player.fine ? { fine: player.fine } : {}), ...(player.starts != null ? { starts: player.starts } : {}) }])
    .filter(([, extra]) => Object.keys(extra).length))
}

// A redirect may lead to the club article or to a list of seasons, whose "current squad" is not
// the squad of that season. Accept only a page that is still the article of the planned season.
export function sameSeasonArticle(planned, resolved) {
  const season = title => title.trim().split(/\s+/)[0]
  return planned === resolved || (season(planned) === season(resolved) && /\bseason$/i.test(resolved))
}

function readJson(file, fallback) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback
}

const sorted = object => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

export function renderFetchReport({ editions, items, rosters, provenance, log }) {
  const lines = [`# ${editions.competition} (${editions.chunk}): club-season fetch report`, '',
    'Written by `scripts/fetch-club-season-sources.mjs`. One line per club-season of the plan.',
    'A roster exists only where the status is `read`; every other line is a documented gap.', '']
  const status = item => (rosters[item.id] && provenance.squads[item.id] ? 'read' : !item.inPool ? 'outside the pool' : !item.article ? 'no article' : log[item.id]?.status === 'failed' ? 'failed' : 'not fetched yet')
  const counts = {}
  for (const item of items) counts[status(item)] = (counts[status(item)] ?? 0) + 1
  lines.push(`Club-seasons in the plan: ${items.length}. ${Object.entries(counts).map(([name, count]) => `${name}: ${count}`).join('; ')}.`, '',
    '| Club-season | Kind | Status | Article | Revision | Players | GK | With apps | Method |', '|---|---|---|---|---:|---:|---:|---:|---|')
  for (const item of items) {
    const roster = rosters[item.id], source = provenance.squads[item.id]
    const read = roster && source
    lines.push(`| ${item.id} | ${item.kind} | ${status(item)} | ${item.article ?? '—'} | ${read ? source.revid : '—'} | ${read ? roster.players.length : '—'} | ${read ? roster.players.filter(player => player.coarse === 'GK').length : '—'} | ${read ? roster.players.filter(player => player.apps != null).length : '—'} | ${read ? log[item.id]?.method ?? '—' : '—'} |`)
  }
  const failures = items.filter(item => log[item.id]?.status === 'failed')
  lines.push('', '## Failures', '', ...(failures.length
    ? failures.map(item => `- ${item.id} (${log[item.id].title ?? item.article}${log[item.id].revid ? `, revision ${log[item.id].revid}` : ''}): ${log[item.id].reason}${rosters[item.id] ? ` The roster of revision ${provenance.squads[item.id]?.revid} was kept.` : ''}`)
    : ['None.']))
  const gaps = items.filter(item => item.inPool && !item.article)
  lines.push('', '## Club-seasons without an article', '', ...(gaps.length ? gaps.map(item => `- ${item.id}: ${item.reason}`) : ['None.']))
  const noted = items.filter(item => rosters[item.id] && log[item.id]?.notes?.length)
  lines.push('', '## Notes on the rosters that were read', '', ...(noted.length ? noted.flatMap(item => log[item.id].notes.map(note => `- ${item.id}: ${note}`)) : ['None.']), '')
  return lines.join('\n')
}

// Fetch a batch and merge it into the source files. `revisions` is injected by the tests.
export async function runFetch({ sourcesDir, from = null, to = null, only = null, revisionsFor, now = () => new Date(), log: print = console.log }) {
  const editions = JSON.parse(readFileSync(join(sourcesDir, 'editions.json'), 'utf8'))
  const clubs = JSON.parse(readFileSync(join(sourcesDir, 'clubs.json'), 'utf8'))
  const batch = planClubSeasons(editions, { from, to, only })
  const rosters = readJson(join(sourcesDir, 'rosters.json'), {})
  const provenance = readJson(join(sourcesDir, 'provenance.json'), { collected_at: null, squads: {} })
  const details = readJson(join(sourcesDir, 'roster-details.json'), {})
  const log = readJson(join(sourcesDir, 'fetch-log.json'), {})
  const attempted = [], read = [], failed = []

  for (const item of batch) {
    if (!item.inPool || !item.article) continue
    attempted.push(item.id)
    const fail = (reason, source = {}) => {
      failed.push(item.id)
      log[item.id] = { status: 'failed', attempted_at: now().toISOString(), title: source.title ?? item.article, revid: source.revid ?? null, reason }
      print(`${item.id}: FAILED: ${reason}`)
    }
    let page
    try {
      page = (await revisionsFor(item.lang)([item.article])).get(item.article)
    } catch (error) {
      fail(`request failed: ${error.message}`)
      continue
    }
    if (page.error) { fail(`page not found: ${item.article}`); continue }
    if (!sameSeasonArticle(item.article, page.title)) { fail(`the title redirects to "${page.title}", which is not the article of this season`, page); continue }
    const reader = readerFor(item.lang)
    let squad
    try {
      squad = reader.readSquad(page.content)
    } catch (error) {
      // Only an unreadable page is a reported failure; a bug of the reader must stop the run.
      if (!(error instanceof reader.SquadReadError)) throw error
      fail(`squad not read: ${error.message}`, page)
      continue
    }
    rosters[item.id] = rosterOf(item, clubs, squad.players)
    provenance.squads[item.id] = { source: 'wikipedia', lang: item.lang, title: page.title, revid: page.revid, revtime: page.revtime, url: page.url }
    const extra = detailsOf(squad.players)
    if (Object.keys(extra).length) details[item.id] = extra
    else delete details[item.id]
    log[item.id] = { status: 'read', attempted_at: now().toISOString(), title: page.title, revid: page.revid, method: squad.method, notes: squad.notes }
    read.push(item.id)
    print(`${item.id}: ${squad.players.length} players from "${page.title}" (revision ${page.revid}); ${squad.method}`)
  }

  provenance.collected_at = now().toISOString()
  provenance.squads = sorted(provenance.squads)
  const report = renderFetchReport({ editions, items: planClubSeasons(editions, { from: -Infinity }), rosters, provenance, log })
  mkdirSync(sourcesDir, { recursive: true })
  for (const [file, value] of Object.entries({ 'rosters.json': sorted(rosters), 'provenance.json': provenance, 'roster-details.json': sorted(details), 'fetch-log.json': sorted(log) })) {
    writeFileSync(join(sourcesDir, file), `${JSON.stringify(value, null, 2)}\n`)
  }
  writeFileSync(join(sourcesDir, 'fetch-report.md'), report)
  return { batch: batch.map(item => item.id), attempted, read, failed }
}

export function describePlan(editions, items) {
  const lines = items.map(item => `${item.id}: ${item.kind}; ${!item.inPool ? `outside the pool (kind ${item.kind})` : item.article
    ? `${item.lang}:"${item.article}" [${item.evidence.join(', ') || 'no squad seen by the research'}]` : `no article: ${item.reason}`}`)
  const toFetch = items.filter(item => item.inPool && item.article).length
  lines.push(`${editions.chunk}: ${items.length} club-seasons in range; ${toFetch} to fetch (one request each); ${items.filter(item => item.inPool && !item.article).length} without an article. No network requests.`)
  return lines
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const sourcesDir = options.sourcesDir ?? join(ROOT, 'data-sources', options.league)
  if (!existsSync(join(sourcesDir, 'editions.json'))) throw new Error(`Missing ${join(sourcesDir, 'editions.json')}`)
  if (options.dryRun) {
    const editions = JSON.parse(readFileSync(join(sourcesDir, 'editions.json'), 'utf8'))
    for (const line of describePlan(editions, planClubSeasons(editions, options))) console.log(line)
    return
  }
  const userAgent = process.env.WIKIPEDIA_USER_AGENT || DEFAULT_USER_AGENT
  const fetchers = new Map()
  const revisionsFor = lang => fetchers.get(lang) ?? fetchers.set(lang, createRevisionFetcher({ lang, userAgent, maxlag: 5 })).get(lang)
  // `options.sourcesDir` is null without --sources-dir: the resolved directory must come last.
  const result = await runFetch({ ...options, sourcesDir, revisionsFor })
  console.log(`Batch of ${result.batch.length} club-seasons: ${result.attempted.length} requested, ${result.read.length} read, ${result.failed.length} failed. See ${join(sourcesDir, 'fetch-report.md')}.`)
  if (!result.read.length) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`Club-season fetch failed: ${error.message}`); process.exitCode = 1 })
}
