// Contractions in new migrations: what db:verify refuses unless the migration says it is the last of
// three steps.
//
// The deploy rolls back with one command, and a rollback runs the previous code on the database the
// migrations left. So a migration must keep working for the code deployed before it: a pull request
// that drops a column, renames a table or changes the arguments of an RPC in the same change that
// stops using it breaks the code a rollback brings back. A contraction ships in three steps:
//   1. expand: a migration adds the new shape next to the old one, and the code writes both;
//   2. migrate: a pull request moves the code off the old object and reaches production;
//   3. contract: a later migration of its own removes the old object, and says so in one line:
//        -- contract: expand=<the expand migration> unused-since=#<that pull request>
//
// The migrations that predate this rule are listed in migration-contraction-baseline.json and are
// never checked; none is rewritten.

import { migrationVersion } from './migrationVersions.mjs'

const blank = (text) => text.replace(/[^\n]/g, ' ')
const separator = (text) => `;${' '.repeat(text.length - 1)}`

// A character of a quoted name that an unquoted name can't hold (a capital letter, a -, a ; or a space)
// is written as its code between two marks of the Unicode private use area, so "Rooms" stays apart from
// rooms, and "a-b" from a_b and from "a;b": PostgreSQL folds an unquoted name to lower case and keeps a
// quoted one as written. The marks count as part of a word everywhere below; a report shows a capital
// letter in lower case, < and > as they are (the marks of unknownName) and any other such character as _.
// UNKNOWN starts a part known only when the migration runs (unknownName). RAW follows it when that part
// is joined as it is, so it may hold anything, a ; and another statement too.
const OPEN = '\uE000'
const CLOSE = '\uE001'
const UNKNOWN = '\uE002'
const RAW = '\uE003'
const MARKS = `${OPEN}${CLOSE}${UNKNOWN}${RAW}`
const WORD = String.raw`\w$${MARKS}`
const quotedName = (name) => name.replace(new RegExp(`[^a-z0-9_$\\n${MARKS}]`, 'gu'), (char) => `${OPEN}${char.codePointAt(0).toString(16)}${CLOSE}`)
const WORD_CHAR = new RegExp(`[${WORD}]`)
const isKnown = (text) => !text.includes(UNKNOWN)
const contained = (text) => text.replaceAll(RAW, '')
const shown = (object) => contained(object).replaceAll(UNKNOWN, '').replace(new RegExp(`${OPEN}([0-9a-f]+)${CLOSE}`, 'g'), (_, code) => {
  const char = String.fromCodePoint(Number.parseInt(code, 16))
  return /^[A-Z<>]$/.test(char) ? char.toLowerCase() : '_'
})

// The body right after DO, dollar-quoted or a string, runs when the migration runs. A function body runs
// only when something calls the function.
const DO_BEFORE_BODY = /(?:^| )do(?: language [^ ]+)?$/
// DO takes the name of its language as a string too: do language 'plpgsql' $$ … $$.
const DO_BEFORE_LANGUAGE = /(?:^| )do language$/
// In a DO body, these PL/pgSQL words start a new statement: `if … then alter table …`.
const PLPGSQL_BREAK = new RegExp(`^(?:begin|declare|then|else|loop|exception)(?![${WORD}])`, 'i')

// An EXECUTE of a DO body, which runs the SQL text its expression builds; not the word of a grant
// (execute on) or of a trigger (execute function).
const EXECUTE = new RegExp(`^execute(?![${WORD}])(?!\\s+(?:on|function|procedure)\\s+[${WORD}"])`, 'i')
const EXECUTE_END = new RegExp(`^(?:using|into|loop)(?![${WORD}])`, 'i')

// PostgreSQL reads '…' and a '…' on a later line as one string: only white space with a line break, and
// line comments, may stand between them.
const CONTINUATION = String.raw`'[ \t\r\f\v]*(?:--[^\n]*)?\n(?:\s|--[^\n]*\n)*'`
const CONTINUED = new RegExp(`^${CONTINUATION}`)
const STRING_PARTS = new RegExp(`''|${CONTINUATION}`, 'g')
const ESCAPE_STRING_PARTS = new RegExp(
  String.raw`''|${CONTINUATION}|\\(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|([0-7]{1,3})|(.))`, 'gs')

// The last three words of code, as many as DO_BEFORE_BODY reads, in lower case with one space between
// them; fewer when something else stands before one. A comment is spaces in code, however long it is.
function lastWords(code) {
  const words = []
  let index = code.length
  while (words.length < 3) {
    while (index > 0 && /\s/.test(code[index - 1])) index -= 1
    const end = index
    while (index > 0 && WORD_CHAR.test(code[index - 1])) index -= 1
    if (index === end) break
    words.unshift(code.slice(index, end).toLowerCase())
  }
  return words.join(' ')
}

const dollarTag = (sql, index) => (sql[index] === '$' ? /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(index))?.[0] : undefined)

// Where the comment, string, quoted name or dollar-quoted body that starts at index ends; index itself
// when none starts there. In E'…' a backslash escapes the next character. A string goes on to the end of
// its last continuation.
function tokenEnd(sql, index) {
  if (sql.startsWith('--', index)) {
    const end = sql.indexOf('\n', index)
    return end === -1 ? sql.length : end
  }
  let cursor = index
  if (sql.startsWith('/*', index)) {
    let depth = 0
    while (cursor < sql.length) {
      if (sql.startsWith('/*', cursor)) { depth += 1; cursor += 2 }
      else if (sql.startsWith('*/', cursor)) { depth -= 1; cursor += 2; if (depth === 0) break }
      else cursor += 1
    }
    return cursor
  }
  const quote = sql[index]
  if (quote === "'" || quote === '"') {
    const escapes = quote === "'" && /(?:^|[^\w$])e$/i.test(sql.slice(Math.max(0, index - 2), index))
    cursor += 1
    while (cursor < sql.length) {
      if (escapes && sql[cursor] === '\\') cursor += 2
      else if (sql[cursor] === quote && sql[cursor + 1] === quote) cursor += 2
      else if (sql[cursor] === quote) {
        const continued = quote === "'" ? CONTINUED.exec(sql.slice(cursor)) : null
        if (!continued) return cursor + 1
        cursor += continued[0].length
      } else cursor += 1
    }
    return sql.length
  }
  const tag = dollarTag(sql, index)
  if (!tag) return index
  const end = sql.indexOf(tag, index + tag.length)
  return end === -1 ? sql.length : end + tag.length
}

// The first index from start where found(index) is true, outside every token of tokenEnd and every
// parenthesis; the length of the text when there is none.
function findOutside(sql, start, found) {
  let depth = 0
  let index = start
  while (index < sql.length) {
    const end = tokenEnd(sql, index)
    if (end > index) { index = end; continue }
    if (depth === 0 && found(index)) return index
    if (sql[index] === '(') depth += 1
    else if (sql[index] === ')') depth -= 1
    index += 1
  }
  return sql.length
}

function splitOutside(text, separatorText) {
  const parts = []
  let start = 0
  while (start <= text.length) {
    const end = findOutside(text, start, (index) => text.startsWith(separatorText, index))
    parts.push(text.slice(start, end))
    start = end + separatorText.length
  }
  return parts
}

function withoutComments(text) {
  let out = ''
  let index = 0
  while (index < text.length) {
    const end = Math.max(tokenEnd(text, index), index + 1)
    out += /^(?:--|\/\*)/.test(text.slice(index, index + 2)) ? ' ' : text.slice(index, end)
    index = end
  }
  return out
}

// The value of an expression that is only a string ('…', E'…' or $tag$…$tag$), null for any other.
function stringValue(text) {
  const start = /^e'/i.test(text) ? 1 : 0
  const tag = dollarTag(text, start)
  if ((text[start] !== "'" && !tag) || tokenEnd(text, start) !== text.length) return null
  if (tag) return text.slice(tag.length, -tag.length)
  return text.slice(start + 1, -1).replace(start === 0 ? STRING_PARTS : ESCAPE_STRING_PARTS, (part, hex, short, long, octal, char) => {
    if (part[0] === "'") return part === "''" ? "'" : ''
    if (char !== undefined) return { n: '\n', r: '\n', t: ' ', f: ' ', b: '\b' }[char] ?? char
    const code = octal === undefined ? Number.parseInt(hex ?? short ?? long, 16) : Number.parseInt(octal, 8)
    return code > 0x10ffff ? unknownName(part) : String.fromCodePoint(code)
  })
}

// A part of the SQL text known only when the migration runs reads as one word, <the expression>. Two uses
// of one expression may name two objects: a variable changes value.
const unknownName = (expression) => `${UNKNOWN}${RAW}${quotedName(`<${expression.replace(/\s+/g, ' ').toLowerCase()}>`)}`

// Text the check drops (a string, a comment, a body), except for a RAW part: it may hold the quote that
// ends that text.
const dropped = (text) => (text.includes(RAW) ? ` ${unknownName(text)} ` : blank(text))

// What quote_ident and the %I of format write: one name, whatever the value is.
const identifier = (value) => {
  const name = contained(value)
  return new RegExp(`^[a-z_${MARKS}][a-z0-9_$${MARKS}]*$`).test(name) ? name : `"${name.replaceAll('"', '""')}"`
}

// A value whose type can't hold another statement: a number, or the name of an object PostgreSQL quotes.
const NUMBER = /^\d+(?:\.\d+)?$/
const SAFE_CAST = /^[\w$.]+\s*::\s*(?:reg(?:class|proc|procedure|type|role|namespace)|oid|smallint|int|integer|bigint)$/i

function formatted([template = '', ...values]) {
  let next = 0
  return builtSql(template).replace(/%(?:(\d+)\$)?(-?)(\d*)([%sIL])|%/g, (spec, position, left, width, type) => {
    if (type === undefined) return unknownName(spec)
    if (type === '%') return '%'
    next = position ? Number(position) : next + 1
    const argument = values[next - 1] ?? ''
    let value = builtSql(argument)
    if (type === 'I') value = identifier(value)
    else if (type === 'L') value = isKnown(value) ? `'${value.replaceAll("'", "''")}'` : contained(unknownName(argument))
    // The spaces that fill the width keep the value apart from the word next to it; one is enough.
    if (Number(width) <= (isKnown(value) ? [...value].length : 0)) return value
    return left ? `${value} ` : ` ${value}`
  })
}

// The SQL text an expression of EXECUTE builds from strings, numbers, ||, format(), concat(), quote_ident(),
// quote_literal() and quote_nullable().
function builtSql(expression) {
  return splitOutside(withoutComments(expression), '||').map((part) => {
    const text = part.trim().replace(/\s*::\s*text$/i, '')
    const literal = stringValue(text)
    if (literal !== null) return literal
    if (NUMBER.test(text)) return text
    if (SAFE_CAST.test(text)) return contained(unknownName(text))
    const call = /^(?:(?:pg_catalog\s*\.\s*)?(format|concat|quote_ident|quote_literal|quote_nullable)\s*)?\(/i.exec(text)
    const close = call ? findOutside(text, call[0].length, (index) => text[index] === ')') : -1
    if (!call || close !== text.length - 1) return unknownName(text)
    const inside = text.slice(call[0].length, close)
    const name = call[1]?.toLowerCase()
    if (name === 'format') return formatted(splitOutside(inside, ','))
    if (name === 'concat') return splitOutside(inside, ',').map(builtSql).join('')
    if (name === 'quote_ident') return identifier(builtSql(inside))
    return name ? contained(unknownName(text)) : builtSql(inside)
  }).join('')
}

// code, read from the text of source, on as many lines as source has: on its own lines when their number
// is the same, all on the first one when an escape or a continued string changes it.
function onLinesOf(source, code) {
  const breaks = source.replace(/[^\n]/g, '')
  return code.replace(/[^\n]/g, '') === breaks ? code : `${code.replace(/\s+/g, ' ')};${breaks}`
}

// Comments, string literals and dollar-quoted bodies become spaces, newlines kept: a DROP inside a
// function body or a comment is not a statement of the migration, and line numbers still match.
// The body of a DO block stays code, with a statement break at its start, at its end and at each
// PL/pgSQL word of PLPGSQL_BREAK. In it, the text an EXECUTE runs is code too, on the line of the EXECUTE.
export function sqlCode(sql) {
  return scan(sql, { plpgsql: false, lineComments: [] })
}

// Whether '…', E'…' or $tag$…$tag$ starts at index; out is the code before it.
const startsString = (sql, index, out) =>
  sql[index] === "'" || dollarTag(sql, index) !== undefined || (/^e'/i.test(sql.slice(index, index + 2)) && !WORD_CHAR.test(out.at(-1) ?? ''))

// lineComments collects the line comments outside every string and body: [{ index, text }].
function scan(sql, { plpgsql, lineComments }) {
  let out = ''
  let index = 0
  while (index < sql.length) {
    const rest = sql.slice(index)
    let match
    if (rest.startsWith('--')) {
      const stop = tokenEnd(sql, index)
      const comment = sql.slice(index, stop)
      lineComments?.push({ index, text: comment })
      // An unknown part of the text of an EXECUTE may hold the line break that ends the comment.
      if (isKnown(comment) || comment.includes(RAW)) out += dropped(comment)
      else out += ` ${contained(unknownName(comment))} `
      index = stop
    } else if (rest.startsWith('/*')) {
      const cursor = tokenEnd(sql, index)
      out += dropped(sql.slice(index, cursor))
      index = cursor
    } else if (startsString(sql, index, out) && DO_BEFORE_LANGUAGE.test(lastWords(out))) {
      const stop = tokenEnd(sql, /^e/i.test(rest) ? index + 1 : index)
      const text = sql.slice(index, stop)
      out += ` ${quotedName(stringValue(text) ?? '')}${text.replace(/[^\n]/g, '')} `
      index = stop
    } else if ((match = /^\$([A-Za-z_][\w]*)?\$/.exec(rest))) {
      const tag = match[0]
      const end = sql.indexOf(tag, index + tag.length)
      const stop = end === -1 ? sql.length : end + tag.length
      if (DO_BEFORE_BODY.test(lastWords(out))) {
        const bodyEnd = end === -1 ? sql.length : end
        out += separator(tag)
        out += scan(sql.slice(index + tag.length, bodyEnd), { plpgsql: true, lineComments: null })
        if (end !== -1) out += separator(tag)
      } else {
        out += dropped(sql.slice(index, stop))
      }
      index = stop
    } else if (startsString(sql, index, out) && DO_BEFORE_BODY.test(lastWords(out))) {
      const stop = tokenEnd(sql, sql.indexOf("'", index))
      const text = sql.slice(index, stop)
      out += `;${onLinesOf(text, scan(stringValue(text) ?? '', { plpgsql: true, lineComments: null }))};`
      index = stop
    } else if (rest[0] === "'" || rest[0] === '"') {
      const quote = rest[0]
      const cursor = tokenEnd(sql, index)
      // A quoted identifier stays, unquoted and without padding, so "public"."profiles" still
      // reads as public.profiles. Its other characters go through quotedName, so a ; or a space in
      // it does not end the statement and "Profiles" is not profiles. Newlines stay, so line numbers still match. A word written
      // against the quote (drop table"Rooms") stays a word of its own.
      if (quote === '"') {
        out += `${WORD_CHAR.test(out.at(-1) ?? '') ? ' ' : ''}${quotedName(sql.slice(index + 1, cursor - 1).replaceAll('""', '"'))}`
        if (WORD_CHAR.test(sql[cursor] ?? '')) out += ' '
      } else {
        out += dropped(sql.slice(index, cursor))
      }
      index = cursor
    } else if (plpgsql && !/[\w$]/.test(sql[index - 1] ?? '') && (match = PLPGSQL_BREAK.exec(rest))) {
      out += separator(match[0])
      index += match[0].length
    } else if (plpgsql && !/[\w$]/.test(sql[index - 1] ?? '') && (match = EXECUTE.exec(rest))) {
      const start = index + match[0].length
      const stop = findOutside(sql, start, (at) => sql[at] === ';'
        || (!/[\w$]/.test(sql[at - 1]) && EXECUTE_END.test(sql.slice(at, at + 6))))
      const code = scan(builtSql(sql.slice(start, stop)), { plpgsql: false, lineComments: null })
      out += `;${code.replace(/\s+/g, ' ')};${sql.slice(start, stop).replace(/[^\n]/g, '')}`
      index = stop
    } else {
      out += sql[index]
      index += 1
    }
  }
  return out
}

// Splits at the top-level commas, outside parentheses and brackets.
function topLevelParts(text) {
  const parts = []
  let depth = 0
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '(' || text[index] === '[') depth += 1
    else if (text[index] === ')' || text[index] === ']') depth -= 1
    else if (text[index] === ',' && depth === 0) {
      parts.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts.filter(Boolean)
}

// The statements of the migration, in order, with the line each starts on, lowercased, whitespace
// collapsed.
function statements(sql) {
  const code = sqlCode(sql)
  const result = []
  let start = 0
  for (let index = 0; index <= code.length; index += 1) {
    if (index === code.length || code[index] === ';') {
      const raw = code.slice(start, index)
      const text = raw.replace(/\s+/g, ' ').trim().toLowerCase()
      if (text) {
        const lead = raw.length - raw.trimStart().length
        const line = code.slice(0, start + lead).split('\n').length
        result.push({ text, line, index: result.length })
      }
      start = index + 1
    }
  }
  return result
}

const NAME = String.raw`[a-z_${MARKS}][${WORD}]*(?:\.[a-z_${MARKS}][${WORD}]*)?`
const COLUMN = `[${WORD}]+`
const unqualified = (name) => name.replace(/^public\./, '')

const TYPE_ALIASES = new Map([
  ['int', 'integer'], ['int4', 'integer'], ['int8', 'bigint'], ['int2', 'smallint'],
  ['bool', 'boolean'], ['float8', 'double precision'], ['float4', 'real'],
  ['varchar', 'character varying'], ['timestamptz', 'timestamp with time zone'],
  ['timestamp', 'timestamp without time zone'], ['timetz', 'time with time zone'],
])
const MULTIWORD_TYPE_STARTS = new Set(['timestamp', 'time', 'double', 'character', 'bit', 'interval'])

// Where the default of an argument starts. A string is spaces here, so nothing may follow the word.
const ARGUMENT_DEFAULT = new RegExp(`(?:(?<=[\\s)\\]])default(?![${WORD}])|=).*$`)

// The arguments a caller of a function passes, so no OUT ones: [{ name, type, hasDefault }], where name
// is null when the argument has none.
function inputArguments(list) {
  return topLevelParts(list).flatMap((argument) => {
    let words = argument.replace(ARGUMENT_DEFAULT, '').trim().split(' ')
    if (words[0] === 'out') return []
    if (['in', 'inout', 'variadic'].includes(words[0])) words = words.slice(1)
    const name = words.length > 1 && !MULTIWORD_TYPE_STARTS.has(words[0]) ? words[0] : null
    if (name !== null) words = words.slice(1)
    const type = unqualified(words.join(' ').replace(/\s*\(\s*/g, '(').replace(/\s*\)/g, ')'))
    return [{ name, type: TYPE_ALIASES.get(type) ?? type, hasDefault: ARGUMENT_DEFAULT.test(argument) }]
  })
}

// The argument types of a function, as PostgreSQL identifies it.
const argumentTypes = (list) => inputArguments(list).map(({ type }) => type)

// What breaks the callers of a function whose arguments keep their types: [{ kind, argument }]. The app
// calls an RPC by the names of its arguments, and may leave out one with a default. A name for an argument
// that had none, and a new default, keep every call working.
function argumentChanges(before, after) {
  return before.flatMap(({ name, hasDefault }, position) => {
    const argument = name ?? `$${position + 1}`
    const changes = []
    if (name !== null && (name !== after[position].name || !isKnown(name))) changes.push({ kind: 'rename argument', argument })
    if (hasDefault && !after[position].hasDefault) changes.push({ kind: 'remove argument default', argument })
    return changes
  })
}

function functionSignatures(text, keyword) {
  // `drop function a(int), b(text)` names several functions; one without a list drops every overload.
  return topLevelParts(text).map((part) => {
    const match = new RegExp(`^(${NAME})\\s*(?:\\((.*)\\))?`).exec(part)
    if (!match) return null
    const name = unqualified(match[1])
    return { name, args: match[2] === undefined ? null : argumentTypes(match[2]), keyword }
  }).filter(Boolean)
}

const signatureKey = ({ name, args }) => `${name}(${args.join(',')})`

const sameSignature = (left, right) =>
  left.args !== null && right.args !== null && signatureKey(left) === signatureKey(right) && isKnown(signatureKey(left))

const RETURN_TYPE_ALIASES = [
  [/\bint4\b|\bint\b/g, 'integer'], [/\bint8\b/g, 'bigint'], [/\bint2\b/g, 'smallint'], [/\bbool\b/g, 'boolean'],
  [/\bfloat8\b/g, 'double precision'], [/\bfloat4\b/g, 'real'], [/\bvarchar\b/g, 'character varying'],
  [/\btimestamptz\b/g, 'timestamp with time zone'], [/\btimetz\b/g, 'time with time zone'],
  [/\btimestamp\b(?! with)/g, 'timestamp without time zone'],
]

// The RETURNS clause of a function, normalized so `returns int` and `returns integer` compare equal.
// null when the function has none (a procedure, or OUT arguments only).
function returnsClause(afterArguments) {
  const match = /^returns (.*?)(?: (?:language|as|security|set|stable|immutable|volatile|strict|called|parallel|cost|rows|window|leakproof|not|external|begin|return|transform)\b.*)?$/.exec(afterArguments)
  if (!match) return null
  let clause = match[1].replace(/\bpublic\./g, '').replace(/\s*([(),])\s*/g, '$1').trim()
  for (const [alias, type] of RETURN_TYPE_ALIASES) clause = clause.replace(alias, type)
  return clause
}

// True when code written for the `before` RETURNS still works with `after`: the same clause, or a
// RETURNS TABLE that keeps every column of the old one, with its type, and adds others.
function keepsReturnShape(before, after) {
  if (!isKnown(`${before}${after}`)) return false
  if (before === after) return true
  const columns = (clause) => /^(setof )?table\((.*)\)$/.exec(clause ?? '')
  const old = columns(before)
  const next = columns(after)
  if (!old || !next || old[1] !== next[1]) return false
  const nextColumns = new Set(topLevelParts(next[2]))
  return topLevelParts(old[2]).every((column) => nextColumns.has(column))
}

// The functions and procedures a migration creates: [{ name, args, inputs, returns, index }], where args
// are the types of inputs and index is the place of the statement in the migration.
export function functionDefinitions(sql) {
  return statements(sql).flatMap(({ text, index }) => {
    const match = new RegExp(`^create (?:or replace )?(?:function|procedure) (${NAME})\\s*\\((.*?)\\)\\s*((?:returns|language|as|security|set|stable|immutable|volatile)\\b.*|$)`).exec(text)
    if (!match) return []
    const inputs = inputArguments(match[2])
    return [{ name: unqualified(match[1]), args: inputs.map(({ type }) => type), inputs, returns: returnsClause(match[3]), index }]
  })
}

// Every contraction of a migration: { kind, object, line }. previousReturns maps `name(arg types)`
// to the RETURNS clause the earlier migrations gave that function; with it, a function dropped and
// created again with the same arguments counts too when its new RETURNS breaks the old callers.
// previousInputs maps it to its arguments, and a new name or a lost default of one counts the same way.
export function findContractions(sql, { previousReturns = new Map(), previousInputs = new Map() } = {}) {
  const list = statements(sql)
  const createdTables = new Set()
  const createdViews = new Set()
  const createdTypes = new Set()
  const createdSequences = new Set()
  const createdDomains = new Set()
  const createdSchemas = new Set()
  const createdFunctions = functionDefinitions(sql)
  // What the migration creates, wherever it does: a table it creates and drops is scaffolding, and a
  // view or function it drops and creates again with the same arguments keeps its shape.
  for (const { text } of list) {
    let match
    if ((match = new RegExp(`^create (?:(?:temp|temporary|unlogged) )?table (?:if not exists )?(${NAME})`).exec(text))) {
      createdTables.add(unqualified(match[1]))
    } else if ((match = new RegExp(`^create (?:or replace )?(?:materialized )?view (?:if not exists )?(${NAME})`).exec(text))) {
      createdViews.add(unqualified(match[1]))
    } else if ((match = new RegExp(`^create type (${NAME})`).exec(text))) {
      createdTypes.add(unqualified(match[1]))
    } else if ((match = new RegExp(`^create (?:(?:temp|temporary|unlogged) )?sequence (?:if not exists )?(${NAME})`).exec(text))) {
      createdSequences.add(unqualified(match[1]))
    } else if ((match = new RegExp(`^create domain (${NAME})`).exec(text))) {
      createdDomains.add(unqualified(match[1]))
    } else if ((match = new RegExp(`^create schema (?:if not exists )?(${NAME})`).exec(text))) {
      createdSchemas.add(match[1])
    }
  }
  const createdOf = {
    table: createdTables, view: createdViews, 'materialized view': createdViews, type: createdTypes,
    sequence: createdSequences, domain: createdDomains, schema: createdSchemas,
  }

  // An unknown name of a CREATE may be another object where a DROP has it, in another loop or block.
  for (const names of Object.values(createdOf)) {
    for (const name of names) if (!isKnown(name)) names.delete(name)
  }

  const found = []
  const add = (kind, object, line) => found.push({ kind, object: shown(object), line })
  // A function the migration removes under its old name and creates again with the same argument types.
  const addRecreated = (keyword, created, line) => {
    const key = signatureKey(created)
    const object = `${created.name}(${created.args.join(', ')})`
    const before = previousReturns.get(key)
    if (before !== undefined && !keepsReturnShape(before, created.returns)) add(`change the return type of ${keyword}`, object, line)
    for (const { kind, argument } of argumentChanges(previousInputs.get(key) ?? [], created.inputs)) {
      add(`${kind} of ${keyword}`, `${object}.${argument}`, line)
    }
  }
  for (const { text, line, index } of list) {
    let match
    if ((match = /^drop (table|view|materialized view|type|sequence|domain|schema) (?:if exists )?(.*?)(?: cascade| restrict)?$/.exec(text))) {
      const [, what, names] = match
      for (const name of topLevelParts(names).map((part) => (what === 'schema' ? part : unqualified(part)))) {
        if (!createdOf[what].has(name)) add(`drop ${what}`, name, line)
      }
    } else if ((match = /^drop (function|procedure|routine) (?:if exists )?(.*?)(?: cascade| restrict)?$/.exec(text))) {
      for (const signature of functionSignatures(match[2], match[1])) {
        const object = `${signature.name}(${signature.args?.join(', ') ?? '…'})`
        const same = createdFunctions.findLast((created) => sameSignature(signature, created))
        if (same) {
          addRecreated(match[1], same, line)
          continue
        }
        const recreated = createdFunctions.some((created) => created.name === signature.name)
        add(recreated ? `change the arguments of ${match[1]}` : `drop ${match[1]}`, object, line)
      }
    } else if ((match = new RegExp(`^alter table (?:if exists )?(?:only )?(${NAME}) (.*)$`).exec(text))) {
      const table = unqualified(match[1])
      if (createdTables.has(table)) continue
      const actions = topLevelParts(match[2])
      const defaults = new Set(actions.flatMap((action) =>
        new RegExp(`^alter (?:column )?(${COLUMN}) set default\\b`).exec(action)?.slice(1) ?? []))
      for (const statement of list) {
        const other = new RegExp(`^alter table (?:if exists )?(?:only )?${match[1].replace('.', '\\.')} alter (?:column )?(${COLUMN}) set default\\b`).exec(statement.text)
        if (other && isKnown(match[1]) && isKnown(other[1])) defaults.add(other[1])
      }
      for (const action of actions) {
        let part
        if ((part = new RegExp(`^drop (?!constraint |default|not null|identity|expression)(?:column )?(?:if exists )?(${COLUMN})`).exec(action))) {
          add('drop column', `${table}.${part[1]}`, line)
        } else if ((part = new RegExp(`^rename (?!constraint )(?:column )?(${COLUMN}) to (${COLUMN})`).exec(action))) {
          add('rename column', `${table}.${part[1]}`, line)
        } else if (/^rename to /.test(action)) {
          add('rename table', table, line)
        } else if (/^set schema /.test(action)) {
          add('move table to another schema', table, line)
        } else if ((part = new RegExp(`^alter (?:column )?(${COLUMN}) (?:set data )?type `).exec(action))) {
          add('change column type', `${table}.${part[1]}`, line)
        } else if ((part = new RegExp(`^alter (?:column )?(${COLUMN}) set not null`).exec(action))) {
          if (!defaults.has(part[1])) add('set not null without default', `${table}.${part[1]}`, line)
        } else if ((part = new RegExp(`^add (?!constraint )(?:column )?(?:if not exists )?(${COLUMN}) (.*)$`).exec(action))) {
          const definition = part[2]
          if (/\bnot null\b|\bprimary key\b/.test(definition) && !/\bdefault\b|\bgenerated\b/.test(definition)) {
            add('add not null column without default', `${table}.${part[1]}`, line)
          }
        }
      }
    } else if ((match = new RegExp(`^alter type (${NAME}) (rename|drop attribute|alter attribute|set schema)`).exec(text))) {
      const type = unqualified(match[1])
      if (!createdTypes.has(type)) add(`alter type (${match[2]})`, type, line)
    } else if ((match = new RegExp(`^alter (function|procedure|routine) (${NAME})\\s*(?:\\((.*?)\\))? (rename to|set schema) `).exec(text))) {
      const renamed = { name: unqualified(match[2]), args: match[3] === undefined ? null : argumentTypes(match[3]) }
      // Rename and wrap: a later statement creates the old name again with the same arguments, so the
      // callers still find it. Without an argument list the signature is unknown, so it still counts.
      const wrapper = match[4] === 'rename to'
        ? createdFunctions.findLast((created) => created.index > index && sameSignature(renamed, created))
        : undefined
      if (wrapper) {
        addRecreated(match[1], wrapper, line)
        continue
      }
      add(`${match[4] === 'rename to' ? 'rename' : 'move'} ${match[1]}`, unqualified(match[2]), line)
    } else if ((match = new RegExp(`^alter (view|materialized view) (?:if exists )?(${NAME}) (rename|set schema)`).exec(text))) {
      const view = unqualified(match[2])
      if (!createdViews.has(view)) add(`rename ${match[1]}`, view, line)
    } else if ((match = new RegExp(`^alter (sequence|domain|schema) (?:if exists )?(${NAME}) (rename to|set schema) `).exec(text))) {
      const name = unqualified(match[2])
      if (!createdOf[match[1]].has(name)) add(`${match[3] === 'rename to' ? 'rename' : 'move'} ${match[1]}`, name, line)
    }
  }
  return found
}

// The first word of what an ALTER of a table, type, function, view, sequence, domain or schema does.
const ALTER_ACTION = new RegExp(`^(?:add|drop|alter|rename|set|reset|owner|enable|disable|force|no|not|of|inherit|validate|attach|detach|replica|cluster|security|external|immutable|stable|volatile|leakproof|strict|called|returns|parallel|cost|rows|support|depends|as|increment|minvalue|maxvalue|start|restart|cache|cycle|owned)(?![${WORD}])`)
const ALTER_COLUMN = new RegExp(`^alter (?:constraint |(?:column )?${COLUMN} (?:type|drop|reset|add|restart|set (?:data type|not null|default|statistics|storage|compression|generated|\\())(?![${WORD}]))`)

// Whether an unknown name in an ALTER TABLE action stands where the words that say which action it is go.
function hidesTableAction(action) {
  if (!ALTER_ACTION.test(action)) return true
  if (isKnown(action)) return false
  const [verb, next = ''] = action.split(' ')
  if (verb === 'set') return !isKnown(next)
  return verb === 'alter' && !ALTER_COLUMN.test(action)
}

// Whether an unknown part of a statement may hold a contraction findContractions does not see: a RAW part
// anywhere, which may add a statement, or a name where the words that say what the statement does go.
function hidesAction(text) {
  if (isKnown(text)) return false
  if (text.includes(RAW)) return true
  const [verb, kind = '', next = ''] = text.split(' ')
  if (!isKnown(verb) || verb === 'do') return true
  if (verb !== 'drop' && verb !== 'alter') return false
  if (!kind || !isKnown(kind) || (kind === 'materialized' && next !== 'view')) return true
  if (verb === 'drop' || !/^(?:table|type|function|procedure|routine|view|materialized|sequence|domain|schema)$/.test(kind)) return false
  const action = new RegExp(`^alter (?:materialized )?[a-z]+ (?:if exists )?(?:only )?${NAME}(?: ?\\*)?\\s*(?:\\(.*?\\))? (.+)$`).exec(text)?.[1]
  if (action === undefined) return true
  if (kind === 'table') return topLevelParts(action).some(hidesTableAction)
  const [first, second = ''] = action.split(' ')
  return !ALTER_ACTION.test(action) || (/^(?:add|drop|alter|rename|set)$/.test(first) && !isKnown(second))
}

const MARKER_LINE = /^--\s*contract:(.*)$/i
const PULL_REQUEST = /^(?:#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)$/
const OWN_PULL_REQUEST = /^(?:#|https:\/\/github\.com\/pedr0v\/38-0\/pull\/)(\d+)$/i

// The number an unused-since= cites, or null for a pull request of another repository.
function citedPullRequest(unusedSince) {
  const match = OWN_PULL_REQUEST.exec(unusedSince)
  return match ? Number(match[1]) : null
}

// The `-- contract:` lines of a migration: [{ line, expand, unusedSince, problem }]. Only a line
// comment of its own at the top level counts, not one inside a string, a body or a block comment.
export function contractMarkers(sql) {
  const markers = []
  const lineComments = []
  scan(sql, { plpgsql: false, lineComments })
  for (const comment of lineComments) {
    const lineStart = sql.lastIndexOf('\n', comment.index - 1) + 1
    if (sql.slice(lineStart, comment.index).trim()) continue
    const match = MARKER_LINE.exec(comment.text)
    if (!match) continue
    const line = sql.slice(0, comment.index).split('\n').length
    const fields = Object.fromEntries(match[1].trim().split(/\s+/).filter(Boolean).map((field) => {
      const at = field.indexOf('=')
      return at === -1 ? [field, ''] : [field.slice(0, at), field.slice(at + 1)]
    }))
    const expand = fields.expand || null
    const unusedSince = fields['unused-since'] || null
    let problem = null
    if (!expand || !unusedSince) problem = 'names no expand= migration or no unused-since= pull request'
    else if (!PULL_REQUEST.test(unusedSince)) problem = `cites "${unusedSince}", which is not #<number> or the link of a pull request`
    markers.push({ line, expand, unusedSince, problem })
  }
  return markers
}

export const MARKER_EXAMPLE = '-- contract: expand=<the expand migration>.sql unused-since=#<the pull request in production that stopped using it>'

const THREE_STEPS = [
  'A rollback of the deploy runs the previous code on this database, so a contraction ships in three steps:',
  '  1. Expand: a migration adds the new shape next to the old one (a new column, table or function), and the code writes both.',
  '  2. Migrate: a pull request moves the code off the old object, and it reaches production.',
  '  3. Contract: only then a migration of its own removes the old object, with this line:',
  `       ${MARKER_EXAMPLE}`,
  'Keep the old shape (or a wrapper with the old arguments) until step 2 is in production. See CONTRIBUTING.md.',
].join('\n')

const versionNumber = (name) => {
  const version = migrationVersion(name)
  return version === null ? null : BigInt(version)
}

// Runs git and returns its output, or null when it fails. git(args) returns { status, stdout }.
const gitOutput = (git) => (args) => {
  const result = git(args)
  return result.status === 0 ? result.stdout.trim() : null
}

// The commit this change goes onto, or null when git cannot tell: the first parent of a pull request's
// merge commit (what CI checks out) or of a push to main, and the merge base with origin/main anywhere
// else, where the first parent of a merge is the branch itself.
function changeBase(output, env) {
  const parents = output(['rev-list', '--parents', '-n', '1', 'HEAD'])?.split(/\s+/) ?? []
  if (env.GITHUB_EVENT_NAME === 'push') return parents[1] ?? null
  if (env.GITHUB_EVENT_NAME === 'pull_request' && parents.length > 2) return parents[1]
  return output(['merge-base', 'HEAD', 'origin/main'])
}

// The migrations this change adds to its base, or null when git cannot tell. The working tree counts,
// new untracked files too.
export function addedMigrations(git, env = {}) {
  const output = gitOutput(git)
  const base = changeBase(output, env)
  if (!base) return null
  const changed = output(['diff', '--name-only', '--no-renames', '--diff-filter=A', base, '--', 'supabase/migrations'])
  const untracked = output(['ls-files', '--others', '--exclude-standard', '--', 'supabase/migrations'])
  if (changed === null || untracked === null) return null
  return new Set(`${changed}\n${untracked}`.split('\n').filter(Boolean).map((path) => path.split('/').pop()))
}

// The numbers of the pull requests merged before this change, or null when git cannot tell (a shallow
// clone does not have them all). A pull request reaches main as one commit whose title ends with its
// number; one in the middle of the title is the pull request it reverts or follows.
export function mergedPullRequests(git, env = {}) {
  const output = gitOutput(git)
  const base = changeBase(output, env)
  if (!base || output(['rev-parse', '--is-shallow-repository']) !== 'false') return null
  const titles = output(['log', '--format=%s', base, '--'])
  if (titles === null) return null
  return new Set(titles.split('\n').flatMap((title) => /\(#(\d+)\)$/.exec(title.trim())?.slice(1).map(Number) ?? []))
}

// What the check of unused-since= cannot tell, so it is not refused. merged: see migrationContractionError.
/**
 * @param {{ migrations: { name: string, sql: string }[], baseline: Set<string>, merged: Set<number> | null }} input
 */
export function unusedSinceWarnings({ migrations, baseline, merged }) {
  const warnings = merged === null
    ? ['git cannot tell which pull requests were merged before this change (a shallow clone, or no origin/main), so the unused-since= of a contract marker is not checked. `git fetch --unshallow origin` brings the whole history.']
    : []
  for (const { name, sql } of migrations) {
    if (baseline.has(name)) continue
    for (const { line, unusedSince, problem } of contractMarkers(sql)) {
      if (problem || citedPullRequest(unusedSince) !== null) continue
      warnings.push(`${name}:${line} cites unused-since=${unusedSince}, a pull request of another repository, which this check cannot look up. Check by hand that it was merged and is in production.`)
    }
  }
  return warnings
}

// One warning per line of a migration outside the baseline with an EXECUTE the check cannot read in full:
// nothing says whether it holds a contraction, so it is not refused.
/**
 * @param {{ migrations: { name: string, sql: string }[], baseline: Set<string> }} input
 */
export function migrationExecuteWarnings({ migrations, baseline }) {
  return migrations.filter(({ name }) => !baseline.has(name)).flatMap(({ name, sql }) => {
    const lines = new Set(statements(sql).filter(({ text }) => hidesAction(text)).map(({ line }) => line))
    return [...lines].map((line) =>
      `${name}:${line} runs an EXECUTE whose SQL this check cannot read in full, so a contraction in it may not be reported. Write the DDL as strings in the EXECUTE, with %I or %L for each part known only when it runs, or check it by hand. See CONTRIBUTING.md.`)
  })
}

// migrations: [{ name, sql }] of supabase/migrations. baseline: the names that predate the rule.
// added: the names this change adds, or null when that is unknown (an expand migration added in
// the same change is then not caught). merged: the numbers of the pull requests merged before this
// change, or null when that is unknown (unused-since= is then not checked).
// Why db:verify must refuse the migrations, or null.
/**
 * @param {{ migrations: { name: string, sql: string }[], baseline: Set<string>, added?: Set<string> | null, merged?: Set<number> | null }} input
 */
export function migrationContractionError({ migrations, baseline, added = null, merged = null }) {
  const names = new Set(migrations.map(({ name }) => name))
  const problems = []
  // The RETURNS clause and the arguments each function has after the migrations read so far, baseline included.
  const previousReturns = new Map()
  const previousInputs = new Map()
  const remember = (sql) => {
    for (const definition of functionDefinitions(sql)) {
      previousReturns.set(signatureKey(definition), definition.returns)
      previousInputs.set(signatureKey(definition), definition.inputs)
    }
  }
  for (const { name, sql } of [...migrations].sort((left, right) => left.name.localeCompare(right.name))) {
    if (baseline.has(name)) {
      remember(sql)
      continue
    }
    const contractions = findContractions(sql, { previousReturns, previousInputs })
    remember(sql)
    const markers = contractMarkers(sql)
    for (const marker of markers) {
      const where = `${name}:${marker.line}`
      if (marker.problem) {
        problems.push(`${where} has a contract marker that ${marker.problem}. Write it as:\n  ${MARKER_EXAMPLE}`)
      } else if (!names.has(marker.expand)) {
        problems.push(`${where} cites expand=${marker.expand}, which is not a file of supabase/migrations.`)
      } else if (versionNumber(marker.expand) === null || versionNumber(name) === null || versionNumber(marker.expand) >= versionNumber(name)) {
        problems.push(`${where} cites expand=${marker.expand}, which does not come before ${name}. The expansion ships first.`)
      } else if (added?.has(marker.expand)) {
        problems.push(`${where} cites expand=${marker.expand}, which this same change adds. Ship the expansion and the code that stops using the old object first; contract in a later pull request.`)
      }
      const cited = marker.problem ? null : citedPullRequest(marker.unusedSince)
      if (cited !== null && merged && !merged.has(cited)) {
        problems.push(`${where} cites unused-since=${marker.unusedSince}, but pull request #${cited} is not merged in the main this change starts from: it does not exist, is not merged yet, or is this very change. Cite the merged pull request that stopped using the old object. If it was merged after this branch started, bring main into the branch.`)
      }
    }
    if (contractions.length > 0 && !markers.some((marker) => !marker.problem)) {
      const list = contractions.map(({ kind, object, line }) => `  ${name}:${line} ${kind} ${object}`).join('\n')
      problems.push(`${name} contracts the schema without a contract marker:\n${list}`)
    }
  }
  if (problems.length === 0) return null
  return [...problems, '', THREE_STEPS].join('\n')
}
