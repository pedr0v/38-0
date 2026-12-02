import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { splitTop, templates, templateParts } from './wikitext.mjs'
import { BACKOFF_MS, createRevisionFetcher, DEFAULT_USER_AGENT as USER_AGENT } from './wikipediaRevisions.mjs'

// The wikitext helpers and the revision reader are shared with the club-season pipeline.
export { createRevisionFetcher, splitTop }

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = join(ROOT, 'data-sources/copaamerica')
const COUNTRIES = {
  ARG: 'Argentina', BOL: 'Bolivia', BRA: 'Brazil', CHI: 'Chile', COL: 'Colombia',
  ECU: 'Ecuador', PAR: 'Paraguay', PER: 'Peru', URU: 'Uruguay', VEN: 'Venezuela',
  MEX: 'Mexico', USA: 'United States', CAN: 'Canada', CRC: 'Costa Rica', PAN: 'Panama',
  HAI: 'Haiti', JAM: 'Jamaica', HON: 'Honduras', JPN: 'Japan', QAT: 'Qatar',
}

export function clean(value = '') {
  let text = String(value).replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref\b[^>]*\/>|<ref\b[^>]*>[\s\S]*?<\/ref>/gi, '')
  for (const raw of templates(text)) {
    const { name, params: p } = templateParts(raw)
    let replacement
    if (name === 'ill') replacement = p.lt ?? p[1] ?? ''
    else if (/^sort ?name$/.test(name)) replacement = `${p[1] ?? ''} ${p[2] ?? ''}`.trim()
    else if (name === 'sort') replacement = p[2] ?? p[1] ?? ''
    else if (/^(?:flag|flagicon|fb|fb-rt|fbu|fbu-rt)$/.test(name)) replacement = name === 'flagicon' ? '' : p[1] ?? ''
    else if (/^(?:0|!|nts|n\/a|sort dash|dash|efn|refn|ref|citation needed)$/.test(name)) replacement = name === 'nts' ? p[1] ?? '' : ''
    else if (name === 'fpp' || name === 'football position') replacement = p[1] ?? ''
    else if (name === 'small' || name === 'nowrap' || name === 'abbr') replacement = p[1] ?? ''
    else throw new Error(`Unsupported value template: ${name}`)
    text = text.replace(raw, clean(replacement))
  }
  return text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, article, label) => label ?? article)
    .replace(/<[^>]+>/g, ' ').replace(/'{2,}/g, '').replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, ' ').trim()
}

function playerName(raw) {
  const sortname = templates(raw).find(t => /^sort ?name$/.test(templateParts(t).name))
  if (sortname) {
    const { params: p } = templateParts(sortname)
    const name = clean(`${p[1] ?? ''} ${p[2] ?? ''}`)
    return { name, article: p.nolink === '1' ? '' : clean(p[3] || p.link || (p.dab ? `${name} (${p.dab})` : name)) }
  }
  const ill = templates(raw).find(t => templateParts(t).name === 'ill')
  if (ill) {
    const { params: p } = templateParts(ill)
    return { name: clean(p.lt ?? p[1]), article: clean(p[1]) }
  }
  const link = raw.match(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/)
  return { name: link ? clean(link[2] ?? link[1]) : clean(raw), article: link ? link[1].trim() : '' }
}

function position(raw) {
  const value = clean(raw).toLowerCase().replace(/\s*\([^)]*\)/g, '')
  const map = { gk: 'GK', g: 'GK', goalkeeper: 'GK', goalkeepers: 'GK', df: 'DF', d: 'DF', defender: 'DF',
    defenders: 'DF', mf: 'MF', m: 'MF', midfielder: 'MF', midfielders: 'MF',
    fw: 'FW', f: 'FW', forward: 'FW', forwards: 'FW' }
  return map[value] ?? ''
}

function numeric(raw = '') {
  const value = clean(raw).replace(/^\*+|\*+$/g, '')
  if (!value || /^(?:[–—-]|\?+)$/.test(value)) return null
  if (!/^\d+$/.test(value)) throw new Error(`Invalid numeric cell: ${value}`)
  return value
}

function makePlayer(p) {
  const identity = playerName(p.name ?? '')
  const coarse = position(p.pos ?? p.position ?? '')
  if (!identity.name || /[{}\[\]|]/.test(identity.name) || !coarse) {
    throw new Error(`Invalid player row: ${JSON.stringify(identity)}; position ${p.pos ?? p.position}`)
  }
  return { no: numeric(p.no ?? p.number), coarse, ...identity, caps: numeric(p.caps),
    goals: numeric(p.goals), club: clean(p.club ?? '') || null, fine: null }
}

function cellValue(raw) {
  const parts = splitTop(raw)
  // Remove cell attributes before reading values. Colours never become player data.
  if (parts.length > 1 && /(?:style|align|scope|class|rowspan|colspan|bgcolor)\s*=/i.test(parts[0])) parts.shift()
  return parts.join('|').trim()
}

function plainPlayers(section) {
  const result = []
  for (const table of section.matchAll(/\{\|[\s\S]*?\|\}/g)) {
    let headers = []
    for (const row of table[0].split(/\n\|-[^\n]*(?:\n|$)/)) {
      const cells = []; let header = false
      for (const line of row.split('\n')) {
        if (/^!(?!!)/.test(line)) { header = true; cells.push(...splitTop(line.slice(1), '!!').map(cellValue)) }
        else if (/^\|(?![}+\-])/.test(line)) cells.push(...splitTop(line.slice(1), '||').map(cellValue))
        else if (cells.length && !/^\{\||^\|[}+]/.test(line)) cells[cells.length - 1] += ` ${line}`
      }
      if (!cells.length) continue
      const labels = header && !headers.length ? cells.map(c => clean(c).toLowerCase().replace(/\./g, '')) : []
      if (header && labels.some(c => /^(?:player|name)$/.test(c))) { headers = labels; continue }
      if (!headers.length) continue
      if (cells.length !== headers.length) throw new Error(`Table column mismatch: ${cells.length}/${headers.length}`)
      const p = {}
      for (let i = 0; i < headers.length; i++) {
        const label = headers[i]
        if (/^(player|name)$/.test(label)) p.name = cells[i]
        else if (/^(no|number|#)$/.test(label)) p.no = cells[i]
        else if (/^(pos|position)$/.test(label)) p.pos = cells[i]
        else if (/^(caps|goals|club)$/.test(label)) p[label] = cells[i]
      }
      result.push(makePlayer(p))
    }
  }
  return result
}

function listPlayers(section) {
  const result = []
  let coarse = ''
  for (const line of section.split('\n')) {
    const heading = line.match(/^(?:={3,6}|;)\s*(.*?)\s*=*$/)
    if (heading) coarse = position(heading[1])
    const entry = line.match(/^\*\s*(.*)$/)
    if (!entry) continue
    const explicit = entry[1].match(/^(GK|DF|MF|FW)\s*[:–—-]\s*(.+)$/i)
    if (explicit) result.push(makePlayer({ pos: explicit[1], name: explicit[2] }))
    else if (coarse) result.push(makePlayer({ pos: coarse, name: entry[1] }))
  }
  return result
}

export function parseSquads(wikitext, onReview) {
  const text = wikitext.replace(/<!--[\s\S]*?-->/g, '').replace(/<ref\b[^>]*\/>|<ref\b[^>]*>[\s\S]*?<\/ref>/gi, '')
  const headings = [...text.matchAll(/^(={2,6})\s*(.*?)\s*\1\s*$/gm)]
  const teams = {}
  for (let i = 0; i < headings.length; i++) {
    let label
    try { label = clean(headings[i][2]) } catch { continue }
    const team = COUNTRIES[label] ?? Object.values(COUNTRIES).find(country => label === country)
    if (!team) continue
    let end = text.length
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j][1].length <= headings[i][1].length) { end = headings[j].index; break }
    }
    const section = text.slice(headings[i].index + headings[i][0].length, end)
    try {
      const rows = templates(section).filter(raw => /^football squad(?:[ /]player|2 player)|^national football squad player|^nat fs (?:g )?player$|^fs player$|^fb (?:(?:squad|cs) )?player/.test(templateParts(raw).name))
      const players = rows.length ? rows.map(raw => makePlayer(templateParts(raw).params)) : [...plainPlayers(section), ...listPlayers(section)]
      if (!players.length) throw new Error(`${team}: no supported squad rows`)
      if (teams[team]) throw new Error(`${team}: duplicate section`)
      const identities = players.map(p => p.article || p.name)
      if (new Set(identities).size !== players.length) throw new Error(`${team}: duplicate player rows`)
      teams[team] = players
    } catch (error) {
      if (!onReview) throw error
      onReview(`${team}: ${error.message}`)
      teams[team] = []
    }
  }
  if (!Object.keys(teams).length) throw new Error('No supported national-team sections')
  return teams
}

export async function selfTest() {
  const template = '{{National football squad player|no=1|pos=GK|name={{sortname|Test|Keeper|Test Keeper (footballer)}}|caps=3|goals=0|club=[[Test Club]]}}'
  const parsed = parseSquads(`=={{fb|ARG}}==\n${template}`)
  assert.equal(parsed.Argentina[0].name, 'Test Keeper')
  assert.equal(parsed.Argentina[0].article, 'Test Keeper (footballer)')
  const table = '==Brazil==\n{| class="wikitable"\n! No. !! Pos. !! Player !! Caps !! Goals !! Club\n|-\n| style="background:#BBF3BB" | 2 || DF || {{sortname|Test|Defender}} || 4 || 0 || [[Club|Club Name]]\n|}'
  assert.deepEqual(parseSquads(table).Brazil[0], { no: '2', coarse: 'DF', name: 'Test Defender', article: 'Test Defender', caps: '4', goals: '0', club: 'Club Name', fine: null })
  assert.throws(() => parseSquads('==Argentina==\nUnsupported roster'), /no supported squad rows/)
  assert.throws(() => parseSquads(`==Argentina==\n${template}\n${template}`), /duplicate player/)
  assert.equal(makePlayer({ name: 'Test Player', pos: 'FW' }).caps, null)
  for (const alias of ['nat fs g player', 'nat fs g  player', 'nat fs player', 'fs player', 'Fb cs player']) {
    const row = parseSquads(`==Chile==\n{{nat fs g start}}\n{{${alias}|no=??|pos=FW|name={{ill|Test Player|es|Jugador|lt=Display}}}}\n{{nat fs g end}}`).Chile[0]
    assert.deepEqual(row, { no: null, coarse: 'FW', name: 'Display', article: 'Test Player',
      caps: null, goals: null, club: null, fine: null })
  }
  for (const unknown of ['?', '??', '', '—']) assert.equal(numeric(unknown), null)
  assert.equal(numeric('23*'), '23')
  assert.equal(clean("{{flagicon|ARG}} ''[[Club|Display]]''<ref>Reference</ref>"), 'Display')
  assert.equal(parseSquads('==Chile==\n===Goalkeepers===\n* [[Test Keeper]]').Chile[0].coarse, 'GK')
  const reviews = []
  const partial = parseSquads(`==Chile==\n{{fs player|name=Unknown|pos=}}\n==Argentina==\n${template}`, error => reviews.push(error))
  assert.equal(partial.Argentina.length, 1)
  assert.equal(reviews.length, 1)
  const editionsFile = join(SOURCE, 'editions.json')
  if (existsSync(editionsFile)) {
    const editions = JSON.parse(readFileSync(editionsFile, 'utf8'))
    let saved = 0
    for (const [id, edition] of Object.entries(editions)) {
      const rawFile = join(SOURCE, 'raw', `${id}.json`)
      if (!existsSync(rawFile)) continue
      const teams = parseSquads(JSON.parse(readFileSync(rawFile, 'utf8')).content, () => {})
      for (const { team } of edition.squads) {
        assert(teams[team]?.length >= 11, `${id}-${team}: incomplete selected squad`)
        for (const player of teams[team]) {
          assert(['GK', 'DF', 'MF', 'FW'].includes(player.coarse))
          assert.equal(player.fine, null)
        }
        saved++
      }
    }
    console.log(`Cached squad checks passed: ${saved} selected squads.`)
  }
  console.log('Offline parser checks passed.')
  let clock = Date.parse('2026-01-01T00:00:00Z')
  const starts = [], statuses = [], retryHeaders = []
  let active = 0
  const revisions = createRevisionFetcher({ now: () => clock, sleep: async ms => { clock += ms },
    request: async (url, options) => {
      assert.equal(active++, 0, 'Requests must be sequential')
      starts.push(clock)
      assert.equal(options.headers['User-Agent'], USER_AGENT)
      assert.equal(options.headers['Api-User-Agent'], USER_AGENT)
      const titles = url.searchParams.get('titles').split('|')
      assert(titles.length <= 50)
      const status = statuses.shift() ?? 200
      const retryAfter = retryHeaders.shift() ?? null
      const finish = () => { active-- }
      return { ok: status === 200, status, headers: { get: () => retryAfter }, body: { cancel: async () => finish() },
        json: async () => {
          finish()
          return { query: { normalized: [{ from: 'test_player', to: 'Test player' }],
            redirects: [{ from: 'Test player', to: 'Test Player' }],
            pages: Object.fromEntries(titles.filter(title => title !== 'Missing').map((title, i) => [i, {
              title: title === 'test_player' ? 'Test Player' : title,
              revisions: [{ revid: i + 1, timestamp: '2026-01-01', slots: { main: { '*': template } } }],
            }])) } }
        } }
    } })
  const [batch] = await Promise.all([revisions(['test_player', 'Missing']), revisions(['Next edition'])])
  assert.equal(batch.get('test_player').title, 'Test Player')
  assert.match(batch.get('Missing').error, /Missing revision/)
  assert.equal(starts[1] - starts[0], 1500)
  statuses.push(429, 500, 502, 503, 200)
  const start = starts.length
  await revisions(['Retry edition'])
  assert.deepEqual(starts.slice(start + 1).map((time, i) => time - starts[start + i]), BACKOFF_MS)
  statuses.push(429, 503, 429, 200)
  const retryDate = new Date(clock + 30000).toUTCString()
  retryHeaders.push('10', retryDate, '0')
  const before = starts.length
  await revisions(['Retry-After edition'])
  assert.equal(starts[before + 1] - starts[before], 10000)
  assert.equal(starts[before + 2], Date.parse(retryDate))
  assert.equal(starts[before + 3] - starts[before + 2], 1500)
  statuses.push(429, 429, 429, 429, 429)
  await assert.rejects(revisions(['Failed edition']), /after 5 attempts/)
  statuses.push(404)
  await assert.rejects(revisions(['Missing edition']), /after 1 attempt/)
  await revisions(Array.from({ length: 50 }, (_, i) => `Player ${i}`))
  await assert.rejects(revisions(Array.from({ length: 51 }, (_, i) => `Player ${i}`)), /1 and 50/)
  assert(starts.every((time, i) => i === 0 || time - starts[i - 1] >= 1500))
  console.log('Offline request checks passed.')
}

async function main() {
  const args = process.argv.slice(2)
  if (args.some(arg => !['--dry-run', '--self-test', '--force', '--infobox'].includes(arg))) throw new Error('Usage: node scripts/fetch-copaamerica-sources.mjs [--dry-run | --self-test] [--force] [--infobox]')
  if (args.includes('--self-test')) return selfTest()
  const editions = JSON.parse(readFileSync(join(SOURCE, 'editions.json'), 'utf8'))
  if (args.includes('--dry-run')) {
    for (const [id, edition] of Object.entries(editions).sort(([a], [b]) => a.localeCompare(b))) console.log(`${id}: ${edition.title}; expected=${edition.expected}; ${edition.squads.map(s => `${s.team} (${s.kind})`).join(', ')}`)
    console.log(`${Object.keys(editions).length} editions; ${Object.values(editions).reduce((sum, e) => sum + e.squads.length, 0)} selected squads. No network requests.`)
    return
  }
  const revisions = createRevisionFetcher()
  const rawDirectory = join(SOURCE, 'raw')
  mkdirSync(rawDirectory, { recursive: true })
  const fetchFailures = new Map()
  const sortedEditions = Object.entries(editions).sort(([a], [b]) => a.localeCompare(b))
  for (const [id, edition] of sortedEditions) {
    const rawFile = join(rawDirectory, `${id}.json`)
    if (existsSync(rawFile) && !args.includes('--force')) {
      console.log(`${id}: using cached raw revision`)
      continue
    }
    try {
      const raw = (await revisions([edition.title])).get(edition.title)
      if (raw.error) throw new Error(raw.error)
      writeFileSync(`${rawFile}.tmp`, `${JSON.stringify(raw, null, 2)}\n`)
      renameSync(`${rawFile}.tmp`, rawFile)
      console.log(`${id}: saved raw revision`)
    } catch (error) {
      fetchFailures.set(id, error.message)
      console.error(`${id}: fetch failed: ${error.message}`)
    }
  }
  const rosters = {}, failures = []
  const provenance = { collected_at: new Date().toISOString(), source: 'English Wikipedia (CC BY-SA 4.0), via action=query&prop=revisions', editions: {}, players: {} }
  const report = ['# Copa América fetch report', '', 'Review every failure before generation.', '']
  for (const [id, edition] of sortedEditions) {
    let teams = {}, players = 0
    try {
      const rawFile = join(rawDirectory, `${id}.json`)
      if (fetchFailures.has(id)) {
        const error = fetchFailures.get(id)
        if (!existsSync(rawFile)) throw new Error(error)
        failures.push({ id, expected: edition.expected, error })
        report.push(`- ${id}: fetch failed: ${error}; using cached raw revision.`)
      }
      const { content, ...source } = JSON.parse(readFileSync(rawFile, 'utf8'))
      provenance.editions[id] = source
      teams = parseSquads(content, error => {
        failures.push({ id, expected: edition.expected, error })
        const line = `${id}: REVIEW${edition.expected ? '' : ' (expected=false)'}: ${error}`
        console.error(line); report.push(`- ${line}`)
      })
      players = Object.values(teams).reduce((sum, rows) => sum + rows.length, 0)
      for (const [team, rows] of Object.entries(teams)) {
        if (rows.length >= 11 || edition.squads.some(selection => selection.team === team)) continue
        const error = `${team}: ${rows.length} players; at least 11 required`
        failures.push({ id, expected: edition.expected, error })
        const line = `${id}: REVIEW: ${error}`
        console.error(line); report.push(`- ${line}`)
      }
      const selected = []
      for (const selection of edition.squads) {
        const rows = teams[selection.team]
        if (!rows || rows.length < 11) {
          const error = `${selection.team}: ${rows?.length ?? 0} players; at least 11 required`
          failures.push({ id, expected: edition.expected, error })
          const line = `${id}: REVIEW: ${error}`
          console.error(line); report.push(`- ${line}`)
          continue
        }
        selected.push([`${id}-${selection.team}`, { year: edition.year, edition: id, team: selection.team, players: rows }])
      }
      Object.assign(rosters, Object.fromEntries(selected))
      const summary = `${id}: teams found=${Object.keys(teams).length}; players found=${players}; expected=${edition.expected}; selected teams expected=${edition.squads.length}; selected=${selected.length}`
      console.log(summary); report.push(`- ${summary}`)
    } catch (error) {
      const summary = `${id}: teams found=${Object.keys(teams).length}; players found=${players}; expected=${edition.expected}; selected teams expected=${edition.squads.length}; ${edition.expected ? 'ERROR' : 'REVIEW (expected=false)'}: ${error.message}`
      console.error(summary); report.push(`- ${summary}`)
      failures.push({ id, expected: edition.expected, error: error.message })
    }
  }
  // The optional pass requests up to 50 player articles together. Missing fine positions remain null.
  const articles = [...new Set(Object.values(rosters).flatMap(r => r.players.map(p => p.article)).filter(Boolean))]
  const fineByArticle = new Map()
  for (let offset = 0; args.includes('--infobox') && offset < articles.length; offset += 50) {
    const batch = articles.slice(offset, offset + 50)
    let results
    try {
      results = await revisions(batch)
    } catch (error) {
      results = new Map(batch.map(article => [article, { error: error.message }]))
    }
    for (const article of batch) {
      try {
        const { content, error, ...source } = results.get(article)
        if (error) throw new Error(error)
        const infobox = templates(content).find(raw => /^(?:infobox football biography|infobox footballer)$/.test(templateParts(raw).name))
        const fine = infobox ? clean(templateParts(infobox).params.position ?? templateParts(infobox).params.positions ?? '') : ''
        provenance.players[article] = { ...source, fine }
        fineByArticle.set(article, fine)
        console.log(`Position: ${article}: ${fine || 'missing'}`)
      } catch (error) {
        provenance.players[article] = { error: error.message }
        report.push(`- Position lookup failed: ${article}: ${error.message}`)
        console.error(`Position lookup failed: ${article}: ${error.message}`)
      }
    }
  }
  for (const roster of Object.values(rosters)) for (const player of roster.players) player.fine = fineByArticle.get(player.article) || null
  provenance.failures = failures
  for (const [file, value] of Object.entries({ 'rosters.json': rosters, 'provenance.json': provenance })) writeFileSync(join(SOURCE, file), `${JSON.stringify(value, null, 2)}\n`)
  const summary = `Saved ${Object.keys(rosters).length} selected squads; ${new Set(failures.map(f => f.id)).size} editions require review.`
  report.push('', summary, '', args.includes('--infobox')
    ? 'The optional infobox pass ran. Missing fine positions remain null.'
    : 'The infobox pass was skipped. Fine positions are null. Run --infobox only when finer position data is needed.')
  writeFileSync(join(SOURCE, 'fetch-report.md'), `${report.join('\n')}\n`)
  console.log(summary)
  if (!Object.keys(rosters).length) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`Copa América fetch failed: ${error.message}`); process.exitCode = 1 })
}
