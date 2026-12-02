// English Wikipedia club-season reader: wikitext of a "<season> <club> season" article -> first-team squad.
//
// A reader module exports `lang` and `readSquad(wikitext)`. `readSquad` returns
//   { players: [{ name, article, coarse, fine, no, nat, apps, starts, goals }], method, notes }
// or throws SquadReadError with the reason. It never returns a partial squad: a table with an
// unreadable player row, or a page with fewer than 11 players or no goalkeeper, is a failure.
// Another language (de, it, fr, es) is one more module with the same two exports; the helpers of
// scripts/wikitext.mjs do not depend on the language.
import { headingMarks, headingPath, plain, stripNoise, tablesOf, templatesNamed } from '../wikitext.mjs'

export const lang = 'en'

export class SquadReadError extends Error {}

// {{Fs player}} and its aliases list a squad; {{Efs player}} rows are the squad-statistics table.
const SQUAD_TEMPLATE = /^(?:fs player|fs2 player|football squad player|football squad player2|football squad2 player|football squad player sort)$/
const STATS_TEMPLATE = /^(?:efs player|extended football squad player)$/
const STATS_START = /^(?:efs start|extended football squad start)$/

// Blocks the page keeps apart from the first team. Their players are left out.
const LOAN_OR_YOUTH = /\b(?:on loan|loaned out|loans? out|loan deals?|youth|academy|reserves?|primavera|under[- ]?\d+|u[- ]?\d{2}|b team|second team|women|trialists?)\b/i
// Sections that hold player tables which are not squads.
const NOT_A_SQUAD = /\b(?:transfers?|signings?|departures?|arrivals?|draft|contracts?|staff|management|coaching|board|kits?|friendl\w+|awards?|international|call-?ups?|injur\w+|suspensions?|disciplin\w+|bookings?|cards|goal ?scorers?|scorers|assists|clean sheets|hat-?tricks|own goals|minutes|captains?|penalt\w+|attendances?|records?|matches|results|fixtures|league table|standings)\b/i
const SQUAD_SECTION = /\b(?:squad|players?|roster|appearances)\b/i
const STATS_SECTION = /\b(?:appearances|statistics|stats)\b/i

const COARSE_BY_LABEL = new Map(Object.entries({
  GK: ['gk', 'g', 'goalkeeper', 'goalkeepers', 'keeper', 'goalie'],
  DF: ['df', 'd', 'def', 'defender', 'defenders', 'defence', 'defense', 'cb', 'rb', 'lb', 'rwb', 'lwb', 'wb', 'fb', 'sw',
    'centre-back', 'centre back', 'center-back', 'center back', 'central defender', 'right-back', 'right back',
    'left-back', 'left back', 'full-back', 'full back', 'wing-back', 'wing back', 'sweeper', 'libero'],
  MF: ['mf', 'm', 'mid', 'midfielder', 'midfielders', 'midfield', 'dm', 'cdm', 'cm', 'am', 'cam', 'rm', 'lm',
    'defensive midfielder', 'central midfielder', 'attacking midfielder', 'right midfielder', 'left midfielder', 'playmaker'],
  FW: ['fw', 'f', 'fwd', 'forward', 'forwards', 'st', 'cf', 'ss', 'rw', 'lw', 'w', 'wf', 'striker', 'strikers',
    'attacker', 'attackers', 'attack', 'winger', 'centre-forward', 'centre forward', 'center forward',
    'second striker', 'right winger', 'left winger'],
}).flatMap(([coarse, labels]) => labels.map(label => [label, coarse])))

const COLUMN = {
  name: /^(?:player|players|name)$/,
  pos: /^(?:pos|position|positions|position\(s\))$/,
  no: /^(?:no|number|#|squad no|squad number|shirt|n°|nº)$/,
  nat: /^(?:nat|nation|nationality|country)$/,
}
const APPS_LABEL = /^(?:apps?|appearances|a|pld|played|matches|games|mp|gp)$/
const STARTS_LABEL = /^(?:s|starts|started|gs)$/
const GOALS_LABEL = /^(?:goals?|g|gls)$/
const NOT_A_PLAYER = /^(?:totals?|own goals?|opponents?|players?|name)$/i

const label = raw => plain(raw).toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim()
const key = value => String(value ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

// The first link of the cell is the player; a trailing "(captain)" or a flag is not part of the name.
export function playerIdentity(raw) {
  const text = stripNoise(raw)
  const sortname = templatesNamed(text, name => /^sort ?name$/.test(name))[0]
  if (sortname) {
    const p = sortname.params
    const name = plain(`${p[1] ?? ''} ${p[2] ?? ''}`)
    const target = p[3] || p.link || (p.dab ? `${name} (${p.dab})` : name)
    return { name, article: p.nolink ? null : plain(target) || null }
  }
  const ill = templatesNamed(text, name => name === 'ill' || name === 'interlanguage link')[0]
  if (ill) return { name: plain(ill.params.lt ?? ill.params[1] ?? ''), article: plain(ill.params[1] ?? '') || null }
  for (const link of text.matchAll(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g)) {
    const target = link[1].replace(/^:/, '').replace(/#.*$/, '').replace(/_/g, ' ').trim()
    if (!target || /^(?:file|image|category):/i.test(target) || /^captain \(association football\)/i.test(target)) continue
    const name = plain(link[2] || target.replace(/\s+\([^()]*\)$/, ''))
    return { name, article: target }
  }
  return { name: plain(text).replace(/(?:\s*\([^()]*\))+\s*$/, '').replace(/[*†‡]+$/, '').trim(), article: null }
}

// { coarse, fine }: `fine` keeps the source label when it says more than GK/DF/MF/FW.
export function positionOf(raw) {
  const text = plain(raw).replace(/\s*\([^()]*\)\s*$/, '').trim()
  const first = text.split(/\s*(?:\/|,|&|\bor\b|\band\b)\s*/i)[0].toLowerCase()
  const coarse = COARSE_BY_LABEL.get(first) ?? ''
  const fine = coarse && !/^(?:gk|df|mf|fw)$/i.test(text) && !/^(?:goalkeeper|defender|midfielder|forward)s?$/i.test(text) ? text : null
  return { coarse, fine }
}

function numberOf(raw) {
  const text = plain(raw)
  return /^\d{1,3}$/.test(text) ? Number(text) : null
}

// The nation as the source writes it: a flag template code ("ITA"), a flag file or plain text.
function nationOf(raw, flagsOnly = false) {
  const text = stripNoise(raw ?? '')
  const flag = templatesNamed(text, name => /^(?:flagicon|flag icon|flagdeco|flag|flagg|flagu|flagcountry|fb|fbu|fbaicon)$/.test(name))[0]
  // {{flagg|<mode>|<country>}} puts its display mode first.
  const country = flag?.name === 'flagg' ? flag.params[2] : flag?.params[1]
  if (country) return plain(country) || null
  const file = text.match(/\[\[(?:File|Image):Flag of (?:the )?([^.|\]]+)\.[a-z]+/i)
  if (file) return file[1].trim()
  if (flagsOnly) return null
  const value = plain(text)
  return /^[\p{L} .'-]{2,40}$/u.test(value) ? value : null
}

// "34" -> 34, "10+5" and "11(1)" -> starts plus substitute appearances, a dash or an empty cell -> null.
export function appearancesOf(raw) {
  const text = plain(raw).replace(/\s+/g, '')
  let match
  if (/^\d+$/.test(text)) return Number(text)
  if ((match = text.match(/^(\d+)\+(\d+)$/)) || (match = text.match(/^(\d+)\((\d+)\)$/))) return Number(match[1]) + Number(match[2])
  if (/^[–—−-]?$/.test(text)) return null
  return NaN
}

// Matches started: the first number of "10+5" and "11(1)"; a plain number where the block writes
// substitute appearances apart (the caller knows that), so "34" is 34 starts.
export function startsOf(raw) {
  const text = plain(raw).replace(/\s+/g, '')
  const match = text.match(/^(\d+)(?:\+\d+|\(\d+\))?$/)
  if (match) return Number(match[1])
  return /^[–—−-]?$/.test(text) ? null : NaN
}
const splitApps = raw => /^\d+(?:\+\d+|\(\d+\))$/.test(plain(raw).replace(/\s+/g, ''))

function goalsOf(raw) {
  const text = plain(raw).replace(/\s+/g, '')
  if (/^\d+$/.test(text)) return Number(text)
  // Some tables print goals conceded by a goalkeeper as a negative number: not goals scored.
  if (/^[–—−-]\d*$/.test(text) || text === '') return null
  return NaN
}

function total(values) {
  if (values.some(Number.isNaN)) return undefined
  const known = values.filter(value => value != null)
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null
}

function makePlayer({ name, pos, no, nat, natInName, coarse: fallback, apps, starts, goals }) {
  const identity = playerIdentity(name ?? '')
  const position = pos == null ? { coarse: '', fine: null } : positionOf(pos)
  const coarse = position.coarse || fallback || ''
  if (!identity.name || /[{}[\]|]/.test(identity.name) || !/\p{L}/u.test(identity.name)) {
    throw new SquadReadError(`unreadable player name: ${JSON.stringify(plain(name ?? '').slice(0, 60))}`)
  }
  if (!coarse) throw new SquadReadError(`no position for ${identity.name}: ${JSON.stringify(plain(pos ?? '').slice(0, 40))}`)
  return { name: identity.name, article: identity.article, coarse, fine: position.fine,
    no: numberOf(no ?? ''), nat: natInName ? nationOf(name, true) : nationOf(nat ?? ''),
    apps: apps ?? null, starts: starts ?? null, goals: goals ?? null }
}

// Players by article, then by display name. Inside one squad block, two rows with different
// articles are two players even when the display names are equal. Between the squad list and the
// statistics of the same page (`loose`), the display name decides: the two blocks often link one
// player through two titles ("Patric (Spanish footballer)" and its redirect).
function playerIndex() {
  const byArticle = new Map(), byName = new Map()
  return {
    find(player, { loose = false } = {}) {
      const sameArticle = player.article ? byArticle.get(key(player.article)) : undefined
      if (sameArticle) return sameArticle
      const sameName = byName.get(key(player.name))
      return sameName && (loose || !(player.article && sameName.player.article)) ? sameName : undefined
    },
    add(player, value = {}) {
      const entry = { player, ...value }
      if (player.article) byArticle.set(key(player.article), entry)
      if (!byName.has(key(player.name))) byName.set(key(player.name), entry)
      return entry
    },
  }
}

const notSquadTitle = title => (NOT_A_SQUAD.test(title) && !/\bappearances\b/i.test(title)) || LOAN_OR_YOUTH.test(title)

function groupOf(text) {
  const value = plain(text)
  return { text: value, coarse: COARSE_BY_LABEL.get(value.toLowerCase().replace(/[.:]/g, '').trim()) ?? '', apart: LOAN_OR_YOUTH.test(value) }
}

function squadTemplateRows(text, marks) {
  // An empty row is a free slot of the template, not a player.
  const filled = ({ params }) => plain(params.name ?? `${params.first ?? ''}${params.last ?? ''}`) !== ''
  return templatesNamed(text, name => SQUAD_TEMPLATE.test(name)).filter(filled).map(({ index, name, params }) => {
    const sorted = name === 'football squad player sort'
    const fullName = `${params.first ?? ''} ${params.last ?? ''}`.trim()
    const target = params.dab ? (/\(/.test(params.dab) || key(params.dab).startsWith(key(fullName)) ? params.dab : `${fullName} (${params.dab})`) : fullName
    const nameCell = sorted ? (params.nolink ? fullName : `[[${target}|${fullName}]]`) : params.name
    return { index, template: name, path: headingPath(marks, index), row: { name: nameCell, pos: params.pos ?? params.position, no: params.no, nat: params.nat } }
  })
}

// Statistics rows: the positional parameters are (appearances, goals) per competition of {{Efs start}}.
function statsTemplateRows(text, marks) {
  const openers = templatesNamed(text, name => STATS_START.test(name))
  const groups = [...text.matchAll(/^[!|][^\n]*colspan[^\n|]*\|\s*([^\n|]+?)\s*$/gm)].map(match => ({ index: match.index, text: match[1] }))
  const rows = templatesNamed(text, name => STATS_TEMPLATE.test(name)).filter(({ params }) => plain(params.name ?? '') !== '').map(({ index, name, params }) => {
    const start = openers.filter(entry => entry.index < index).at(-1)
    const competitions = start ? Object.keys(start.params).filter(param => /^\d+$/.test(param)).length : null
    const values = Object.keys(params).filter(param => /^\d+$/.test(param)).sort((a, b) => a - b).map(param => params[param])
    const readable = values.length > 0 && values.length % 2 === 0 && (competitions == null || values.length === competitions * 2)
    const apps = readable ? total(values.filter((_, i) => i % 2 === 0).map(appearancesOf)) : undefined
    // The template writes substitute appearances as "10+5": a plain number is a number of starts.
    const starts = readable ? total(values.filter((_, i) => i % 2 === 0).map(startsOf)) : undefined
    const goals = readable ? total(values.filter((_, i) => i % 2 === 1).map(goalsOf)) : undefined
    const group = groups.filter(entry => entry.index < index && entry.index > (start?.index ?? -1)).at(-1)
    return { index, template: name, path: headingPath(marks, index), group: group ? groupOf(group.text) : null, block: start?.index ?? -1,
      split: readable && values.some(splitApps), row: { name: params.name, pos: params.pos ?? params.position, no: params.no, nat: params.nat }, apps, starts, goals }
  })
  // A block that never writes "10+5" may give total appearances only: its numbers are not starts.
  const splitBlocks = new Set(rows.filter(row => row.split).map(row => row.block))
  return rows.map(row => (splitBlocks.has(row.block) ? row : { ...row, starts: null }))
}

// Column labels of a table: one entry per column, [top] or [top, sub] under a two-row header.
function tableColumns(rows) {
  const start = rows.findIndex(row => row.some(cell => COLUMN.name.test(label(cell.raw))))
  if (start < 0) return null
  const first = rows[start]
  const second = rows[start + 1]
  const grouped = first.filter(cell => cell.rowspan === 1).reduce((sum, cell) => sum + cell.colspan, 0)
  const deep = first.some(cell => cell.rowspan > 1) && second?.length === grouped
  const columns = []
  const subs = deep ? [...second] : []
  for (const cell of first) {
    for (let i = 0; i < cell.colspan; i++) {
      if (!deep || cell.rowspan > 1) columns.push([label(cell.raw)])
      else columns.push([label(cell.raw), label(subs.shift()?.raw ?? '')])
    }
  }
  return { columns, next: start + (deep ? 2 : 1) }
}

function statColumns(columns) {
  const deep = columns.some(column => column.length > 1)
  const pick = test => columns.map((column, i) => ({ column, i })).filter(({ column }) => test(column))
  let apps, goals, starts = []
  if (deep) {
    apps = pick(column => column.length > 1 && APPS_LABEL.test(column[1]))
    goals = pick(column => column.length > 1 && GOALS_LABEL.test(column[1]))
    starts = pick(column => column.length > 1 && STARTS_LABEL.test(column[1]))
  } else {
    apps = pick(column => /(?:^|\s)(?:apps?|appearances|matches|games)$/.test(column[0]))
    goals = pick(column => /(?:^|\s)goals?$/.test(column[0]))
  }
  const totals = list => (list.some(({ column }) => /^total/.test(column[0])) ? list.filter(({ column }) => /^total/.test(column[0])) : list)
  return { apps: totals(apps).map(({ i }) => i), goals: totals(goals).map(({ i }) => i), starts: totals(starts).map(({ i }) => i) }
}

// Players of one wikitable, or null when the table is not a squad table.
function tablePlayers(table, withStats) {
  const header = tableColumns(table.rows)
  if (!header) return null
  const { columns, next } = header
  const find = test => columns.findIndex(column => test.test(column[0]))
  const at = { name: find(COLUMN.name), pos: find(COLUMN.pos), no: find(COLUMN.no), nat: find(COLUMN.nat) }
  const stats = withStats ? statColumns(columns) : { apps: [], goals: [], starts: [] }
  const needed = Math.max(at.name, at.pos, at.no, at.nat, ...stats.apps, ...stats.goals, ...stats.starts)
  const players = []
  let group = null, apart = 0, carried = [], split = false
  for (const row of table.rows.slice(next)) {
    const cells = []
    const pending = carried
    carried = []
    let source = 0
    for (let column = 0; column < columns.length; column++) {
      const held = pending.find(entry => entry.column === column)
      if (held) {
        cells.push(held.cell)
        if (held.left > 1) carried.push({ ...held, left: held.left - 1 })
        continue
      }
      const cell = row[source++]
      if (!cell) break
      for (let i = 0; i < cell.colspan && column + i < columns.length; i++) cells.push(cell)
      if (cell.rowspan > 1) for (let i = 0; i < cell.colspan; i++) carried.push({ column: column + i, cell, left: cell.rowspan - 1 })
      column += cell.colspan - 1
    }
    const wide = row.find(cell => cell.colspan >= Math.max(2, columns.length - 1))
    if (row.length === 1 || wide) { group = groupOf((wide ?? row[0]).raw); continue }
    if (row.every(cell => cell.header) && row.some(cell => COLUMN.name.test(label(cell.raw)))) continue
    // A row may stop early (wikitables allow it) but never before the last column this reader needs.
    if (cells.length <= needed || source < row.length) {
      throw new SquadReadError(`table row with ${row.length} cells under a ${columns.length}-column header`)
    }
    const nameCell = cells[at.name]
    if (nameCell.colspan > 1 || plain(nameCell.raw) === '' || NOT_A_PLAYER.test(plain(nameCell.raw))) continue
    if (group?.apart) { apart++; continue }
    const value = (columnsAt, read) => total(columnsAt.map(i => read(cells[i].raw))) ?? null
    players.push(makePlayer({ name: nameCell.raw, pos: at.pos < 0 ? null : cells[at.pos].raw, coarse: group?.coarse,
      no: at.no < 0 ? '' : cells[at.no].raw, nat: at.nat < 0 ? null : cells[at.nat].raw, natInName: at.nat < 0,
      apps: stats.apps.length ? value(stats.apps, appearancesOf) : null, goals: stats.goals.length ? value(stats.goals, goalsOf) : null,
      starts: stats.starts.length ? value(stats.starts, appearancesOf) : stats.apps.length ? value(stats.apps, startsOf) : null }))
    split ||= stats.apps.some(i => splitApps(cells[i].raw))
  }
  // Starts are known when the table has a column for them or writes "11(1)" / "10+5" somewhere.
  if (!stats.starts.length && !split) for (const player of players) player.starts = null
  return { players, apart, hasStats: stats.apps.length > 0 }
}

function unique(players) {
  const seen = playerIndex()
  const result = []
  let merged = 0
  for (const player of players) {
    if (seen.find(player)) { merged++; continue }
    seen.add(player)
    result.push(player)
  }
  return { players: result, merged }
}

const complete = players => players.length >= 11 && players.some(player => player.coarse === 'GK')

export function readSquad(wikitext) {
  const text = stripNoise(wikitext)
  const marks = headingMarks(text)
  const notes = []
  const tried = []

  const listRows = squadTemplateRows(text, marks)
  const statRows = statsTemplateRows(text, marks)
  const tables = tablesOf(text).map(table => ({ ...table, path: headingPath(marks, table.index) }))
    .filter(table => !table.path.some(notSquadTitle) && table.path.some(title => SQUAD_SECTION.test(title)))
  const isStats = table => STATS_SECTION.test(table.path.at(-1) ?? '')
  const readTables = (list, withStats) => list.map(table => ({ table, read: tablePlayers(table, withStats) })).filter(({ read }) => read?.players.length)
  const fromTables = read => {
    if (!read.length) return null
    const { players, merged } = unique(read.flatMap(entry => entry.read.players))
    return { players, apart: read.reduce((sum, entry) => sum + entry.read.apart, 0), merged, detail: read.map(entry => entry.table.path.at(-1)).join(' + ') }
  }
  const fromTemplates = (rows, apartRow) => {
    if (!rows.length) return null
    const kept = rows.filter(row => !apartRow(row))
    const { players, merged } = unique(kept.map(({ row }) => makePlayer(row)))
    return { players, apart: rows.length - kept.length, merged, detail: [...new Set(kept.map(row => row.template))].join(' + ') }
  }
  const inApartSection = row => row.path.some(title => LOAN_OR_YOUTH.test(title))

  // The first source that yields a complete squad wins, in this order:
  // 1. squad templates, every block outside the loan/youth sections;
  // 2. squad tables (No./Pos./Nat./Player) outside the statistics sections;
  // 3. statistics templates and 4. statistics tables, when the page has no squad list.
  const sources = [
    ['template', () => fromTemplates(listRows, inApartSection)],
    ['table', () => fromTables(readTables(tables.filter(table => !isStats(table)), false))],
    ['stats-template', () => fromTemplates(statRows, row => row.group?.apart || inApartSection(row))],
    ['stats-table', () => fromTables(readTables(tables.filter(isStats), true))],
  ]
  let roster = null
  for (const [method, build] of sources) {
    let result
    try { result = build() } catch (error) {
      if (!(error instanceof SquadReadError)) throw error
      tried.push(`${method}: ${error.message}`)
      continue
    }
    if (!result) continue
    if (complete(result.players)) { roster = { method, ...result }; break }
    tried.push(`${method}: ${result.players.length} players, ${result.players.filter(player => player.coarse === 'GK').length} goalkeepers`)
  }
  if (!roster) {
    throw new SquadReadError(tried.length ? `no complete squad (11 players and a goalkeeper): ${tried.join('; ')}`
      : 'no supported squad block: no squad template, no squad table with player and position columns')
  }
  if (tried.length) notes.push(`other squad blocks were not usable: ${tried.join('; ')}`)

  // Appearances and goals come only from the statistics blocks, never from a squad-information
  // table (its Apps/Goals columns are usually career totals at the club).
  const stats = playerIndex()
  const statPlayers = []
  let statsFrom = null
  const remember = (identity, apps, starts, goals) => { if (!stats.find(identity)) statPlayers.push(stats.add(identity, { apps, starts, goals })) }
  const statsOf = player => stats.find(player, { loose: true })
  if (statRows.length) {
    statsFrom = 'template'
    let unread = 0
    for (const entry of statRows) {
      const identity = playerIdentity(entry.row.name ?? '')
      if (!identity.name) continue
      if (entry.apps === undefined || entry.goals === undefined) { unread++; continue }
      remember(identity, entry.apps, entry.starts ?? null, entry.goals)
    }
    if (unread) notes.push(`${unread} statistics rows could not be read (appearances and goals left empty)`)
  } else {
    for (const table of tables.filter(isStats)) {
      let read
      try { read = tablePlayers(table, true) } catch (error) {
        if (!(error instanceof SquadReadError)) throw error
        notes.push(`statistics table "${table.path.at(-1)}" not read: ${error.message}`)
        continue
      }
      if (!read?.hasStats) continue
      statsFrom = 'table'
      for (const player of read.players) remember(player, player.apps, player.starts, player.goals)
    }
  }
  const inRoster = playerIndex()
  const players = roster.players.map(player => {
    inRoster.add(player)
    const found = statsOf(player)
    return { ...player, apps: found ? found.apps : null, starts: found ? found.starts : null, goals: found ? found.goals : null }
  })
  const statsOnly = statPlayers.filter(entry => entry.apps > 0 && !inRoster.find(entry.player, { loose: true })).map(entry => entry.player.name)

  if (roster.apart) notes.push(`${roster.apart} players listed apart (out on loan, youth or reserves) left out`)
  if (roster.merged) notes.push(`${roster.merged} repeated rows merged`)
  if (roster.method === 'table' && roster.detail.includes(' + ')) notes.push(`squad is the union of the tables: ${roster.detail}`)
  if (!statsFrom) notes.push('no squad-statistics block: appearances and goals are empty')
  else if (players.some(player => player.apps == null)) notes.push(`${players.filter(player => player.apps == null).length} squad players have no readable statistics row`)
  if (statsOnly.length) notes.push(`${statsOnly.length} players with appearances are only in the statistics, not in the squad list (left out): ${statsOnly.join(', ')}`)
  if (roster.method.startsWith('stats')) notes.push('squad read from the statistics block: it includes players who left during the season')

  const method = `${roster.method}:${roster.detail}${statsFrom && !roster.method.startsWith('stats') ? ` + stats:${statsFrom}` : ''}`
  return { players, method, notes }
}
