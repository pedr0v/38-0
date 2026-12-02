// Wikitext helpers shared by the source readers (Copa América squads, club-season squads).
// Pure functions: no network, no file access.

// Split only outside templates and links. Nested sortname parameters remain intact.
export function splitTop(value, separator = '|') {
  const parts = []
  let braces = 0, links = 0, start = 0
  for (let i = 0; i < value.length; i++) {
    const pair = value.slice(i, i + 2)
    if (pair === '{{') { braces++; i++; continue }
    if (pair === '}}') { braces--; i++; continue }
    if (pair === '[[') { links++; i++; continue }
    if (pair === ']]') { links--; i++; continue }
    if (!braces && !links && value.startsWith(separator, i)) {
      parts.push(value.slice(start, i)); i += separator.length - 1; start = i + 1
    }
  }
  parts.push(value.slice(start))
  return parts
}

// Top-level templates of a value. Throws on unbalanced markup.
export function templates(value) {
  const result = []
  let depth = 0, start = 0
  for (let i = 0; i < value.length - 1; i++) {
    const pair = value.slice(i, i + 2)
    if (pair === '{{') { if (!depth) start = i; depth++; i++ }
    else if (pair === '}}') {
      depth--; i++
      if (!depth) result.push(value.slice(start, i + 1))
    }
  }
  if (depth !== 0) throw new Error('Unbalanced template markup')
  return result
}

export function templateParts(raw) {
  const [name, ...parts] = splitTop(raw.slice(2, -2))
  const params = {}; let index = 1
  for (const part of parts) {
    const equal = splitTop(part, '=')
    if (equal.length > 1) params[equal.shift().trim().toLowerCase()] = equal.join('=').trim()
    else params[index++] = part.trim()
  }
  return { name: name.trim().replace(/_/g, ' ').replace(/\s+/g, ' ').toLowerCase(), params }
}

// Comments and references never carry squad data.
export function stripNoise(value) {
  return String(value ?? '').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref\b[^>]*\/>|<ref\b[^>]*>[\s\S]*?<\/ref>/gi, '')
}

// Every template whose normalised name passes `test`, at any depth, in page order.
// A template that never closes is skipped: a whole page can hold broken markup far from the squad.
export function templatesNamed(text, test) {
  const result = []
  for (const open of text.matchAll(/\{\{/g)) {
    const head = text.slice(open.index + 2, open.index + 80).match(/^\s*([^|{}[\]\n]+?)\s*(?=\||\}\})/)
    if (!head) continue
    const name = head[1].replace(/_/g, ' ').replace(/\s+/g, ' ').toLowerCase()
    if (!test(name)) continue
    let depth = 0, end = -1
    for (let i = open.index; i < text.length - 1; i++) {
      const pair = text.slice(i, i + 2)
      if (pair === '{{') { depth++; i++ }
      else if (pair === '}}') { depth--; i++; if (!depth) { end = i + 1; break } }
    }
    if (end < 0) continue
    const raw = text.slice(open.index, end)
    result.push({ index: open.index, raw, ...templateParts(raw) })
  }
  return result
}

const KEEP_FIRST = /^(?:abbr|nowrap|no wrap|nobr|small|big|center|left|right|nts|flag|flagu|flagcountry|fb|fbu|fb-rt|fbu-rt|tooltip|hover title|font color|color)$/
const KEEP_SECOND = /^(?:sort|lang|font color|color)$/

function templateText(body) {
  const { name, params: p } = templateParts(`{{${body}}}`)
  if (/^sort ?name$/.test(name)) return `${p[1] ?? ''} ${p[2] ?? ''}`.trim()
  if (name === 'ill' || name === 'interlanguage link') return p.lt ?? p[1] ?? ''
  if (KEEP_SECOND.test(name) && p[2] != null) return p[2]
  if (KEEP_FIRST.test(name)) return p[1] ?? ''
  return ''
}

// Lenient text of a wikitext value: links become their labels, known wrapper templates their
// content, every other template disappears. Use it for labels and cells, never for evidence.
export function plain(value) {
  let text = stripNoise(value)
  for (let guard = 0; guard < 12 && text.includes('{{'); guard++) {
    const next = text.replace(/\{\{([^{}]*)\}\}/g, (_, body) => templateText(body))
    if (next === text) break
    text = next
  }
  return text.replace(/\[\[(?:File|Image):[^\]]*\]\]/gi, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_, article, label) => label ?? article)
    .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/'{2,}/g, '')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, ' ').trim()
}

// Headings in page order. A line that is only a definition term (`;Out on loan`) or only bold text
// (`'''Out on loan'''`) counts as a heading of level 7: pages use them to separate squad blocks.
export function headingMarks(text) {
  const marks = []
  for (const match of text.matchAll(/^(={2,6})[ \t]*(.*?)[ \t]*\1[ \t]*$/gm)) {
    marks.push({ index: match.index, level: match[1].length, title: plain(match[2]) })
  }
  for (const match of text.matchAll(/^(?:;[ \t]*(.+?)|'''([^'\n]+)''':?)[ \t]*$/gm)) {
    marks.push({ index: match.index, level: 7, title: plain(match[1] ?? match[2]) })
  }
  return marks.sort((a, b) => a.index - b.index)
}

// Titles of the headings that enclose a position, outermost first.
export function headingPath(marks, index) {
  const path = []
  for (const mark of marks) {
    if (mark.index > index) break
    while (path.length && path[path.length - 1].level >= mark.level) path.pop()
    path.push(mark)
  }
  return path.map(mark => mark.title)
}

function cellOf(raw, header) {
  const parts = splitTop(raw)
  let attributes = ''
  // Remove cell attributes before reading values. Colours never become player data.
  if (parts.length > 1 && /^\s*(?:[a-z-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s|]+)\s*)+$/i.test(parts[0])) attributes = parts.shift()
  const span = name => Math.max(1, Number.parseInt(attributes.match(new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, 'i'))?.[1] ?? '1', 10))
  return { header, raw: parts.join('|').trim(), colspan: span('colspan'), rowspan: span('rowspan') }
}

// Wikitables of a text, in page order: { index, rows: [[{ header, raw, colspan, rowspan }]] }.
// Nested tables are read as part of their parent cell text.
export function tablesOf(text) {
  const tables = []
  const lines = text.split('\n')
  let offset = 0, depth = 0, current = null, row = null
  const closeRow = () => { if (row?.length) current.rows.push(row); row = null }
  for (const line of lines) {
    const trimmed = line.trimStart()
    if (/^\{\|/.test(trimmed)) {
      depth++
      if (depth === 1) { current = { index: offset, rows: [] }; row = [] }
    } else if (depth === 1 && /^\|\}/.test(trimmed)) {
      closeRow(); tables.push(current); current = null; depth = 0
    } else if (depth > 1 && /^\|\}/.test(trimmed)) {
      depth--
    } else if (depth === 1) {
      if (/^\|-/.test(trimmed)) { closeRow(); row = [] }
      else if (/^\|\+/.test(trimmed)) { /* caption */ }
      // A header line separates its cells with `!!` or with `||`.
      else if (/^!/.test(trimmed)) row.push(...splitTop(trimmed.slice(1), '!!').flatMap(part => splitTop(part, '||')).map(cell => cellOf(cell, true)))
      else if (/^\|/.test(trimmed)) row.push(...splitTop(trimmed.slice(1), '||').map(cell => cellOf(cell, false)))
      else if (row?.length) row[row.length - 1].raw += `\n${line}`
    } else if (depth > 1 && row?.length) {
      row[row.length - 1].raw += `\n${line}`
    }
    offset += line.length + 1
  }
  return tables
}
