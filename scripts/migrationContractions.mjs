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

// Comments, string literals and dollar-quoted bodies become spaces, newlines kept: a DROP inside a
// function body or a comment is not a statement of the migration, and line numbers still match.
export function sqlCode(sql) {
  let out = ''
  let index = 0
  const blank = (text) => text.replace(/[^\n]/g, ' ')
  while (index < sql.length) {
    const rest = sql.slice(index)
    let match
    if (rest.startsWith('--')) {
      const end = sql.indexOf('\n', index)
      const stop = end === -1 ? sql.length : end
      out += blank(sql.slice(index, stop))
      index = stop
    } else if (rest.startsWith('/*')) {
      let depth = 0
      let cursor = index
      while (cursor < sql.length) {
        if (sql.startsWith('/*', cursor)) { depth += 1; cursor += 2 }
        else if (sql.startsWith('*/', cursor)) { depth -= 1; cursor += 2; if (depth === 0) break }
        else cursor += 1
      }
      out += blank(sql.slice(index, cursor))
      index = cursor
    } else if ((match = /^\$([A-Za-z_][\w]*)?\$/.exec(rest))) {
      const tag = match[0]
      const end = sql.indexOf(tag, index + tag.length)
      const stop = end === -1 ? sql.length : end + tag.length
      out += blank(sql.slice(index, stop))
      index = stop
    } else if (rest[0] === "'" || rest[0] === '"') {
      const quote = rest[0]
      let cursor = index + 1
      while (cursor < sql.length) {
        if (sql[cursor] === quote && sql[cursor + 1] === quote) cursor += 2
        else if (sql[cursor] === quote) { cursor += 1; break }
        else cursor += 1
      }
      // A quoted identifier stays, unquoted, so "Profiles" still names the table.
      out += quote === '"' ? sql.slice(index + 1, cursor - 1).toLowerCase().padEnd(cursor - index, ' ') : blank(sql.slice(index, cursor))
      index = cursor
    } else {
      out += sql[index]
      index += 1
    }
  }
  return out
}

// Splits at the top-level commas, outside parentheses.
function topLevelParts(text) {
  const parts = []
  let depth = 0
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1
    else if (text[index] === ')') depth -= 1
    else if (text[index] === ',' && depth === 0) {
      parts.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts.filter(Boolean)
}

// The statements of the migration with the line each starts on, lowercased, whitespace collapsed.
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
        result.push({ text, line })
      }
      start = index + 1
    }
  }
  return result
}

const NAME = String.raw`[a-z_][\w$]*(?:\.[a-z_][\w$]*)?`
const unqualified = (name) => name.replace(/^public\./, '')

const TYPE_ALIASES = new Map([
  ['int', 'integer'], ['int4', 'integer'], ['int8', 'bigint'], ['int2', 'smallint'],
  ['bool', 'boolean'], ['float8', 'double precision'], ['float4', 'real'],
  ['varchar', 'character varying'], ['timestamptz', 'timestamp with time zone'],
  ['timestamp', 'timestamp without time zone'], ['timetz', 'time with time zone'],
])
const MULTIWORD_TYPE_STARTS = new Set(['timestamp', 'time', 'double', 'character', 'bit', 'interval'])

// The argument types of a function, as PostgreSQL identifies it: no names, no defaults, no OUT
// arguments.
function argumentTypes(list) {
  return topLevelParts(list).flatMap((argument) => {
    let words = argument.replace(/\s+(?:default\s|=).*$/, '').trim().split(' ')
    if (words[0] === 'out') return []
    if (['in', 'inout', 'variadic'].includes(words[0])) words = words.slice(1)
    if (words.length > 1 && !MULTIWORD_TYPE_STARTS.has(words[0])) words = words.slice(1)
    const type = unqualified(words.join(' ').replace(/\s*\(\s*/g, '(').replace(/\s*\)/g, ')'))
    return [TYPE_ALIASES.get(type) ?? type]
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

const sameSignature = (left, right) =>
  left.name === right.name && left.args !== null && right.args !== null && left.args.join(',') === right.args.join(',')

// Every contraction of a migration: { kind, object, line }.
export function findContractions(sql) {
  const list = statements(sql)
  const createdTables = new Set()
  const createdViews = new Set()
  const createdTypes = new Set()
  const createdFunctions = []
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
    } else if ((match = new RegExp(`^create (?:or replace )?(function|procedure) (${NAME})\\s*\\((.*?)\\)\\s*(?:returns|language|as|security|set|stable|immutable|volatile|$)`).exec(text))) {
      createdFunctions.push({ name: unqualified(match[2]), args: argumentTypes(match[3]) })
    }
  }

  const found = []
  const add = (kind, object, line) => found.push({ kind, object, line })
  for (const { text, line } of list) {
    let match
    if ((match = /^drop (table|view|materialized view|type) (?:if exists )?(.*?)(?: cascade| restrict)?$/.exec(text))) {
      const [, what, names] = match
      const created = what === 'table' ? createdTables : what === 'type' ? createdTypes : createdViews
      for (const name of topLevelParts(names).map(unqualified)) {
        if (!created.has(name)) add(`drop ${what}`, name, line)
      }
    } else if ((match = /^drop (function|procedure) (?:if exists )?(.*?)(?: cascade| restrict)?$/.exec(text))) {
      for (const signature of functionSignatures(match[2], match[1])) {
        if (createdFunctions.some((created) => sameSignature(signature, created))) continue
        const object = `${signature.name}(${signature.args?.join(', ') ?? '…'})`
        const recreated = createdFunctions.some((created) => created.name === signature.name)
        add(recreated ? `change the arguments of ${match[1]}` : `drop ${match[1]}`, object, line)
      }
    } else if ((match = new RegExp(`^alter table (?:if exists )?(?:only )?(${NAME}) (.*)$`).exec(text))) {
      const table = unqualified(match[1])
      if (createdTables.has(table)) continue
      const actions = topLevelParts(match[2])
      const defaults = new Set(actions.flatMap((action) =>
        /^alter (?:column )?([\w$]+) set default\b/.exec(action)?.slice(1) ?? []))
      for (const statement of list) {
        const other = new RegExp(`^alter table (?:if exists )?(?:only )?${match[1].replace('.', '\\.')} alter (?:column )?([\\w$]+) set default\\b`).exec(statement.text)
        if (other) defaults.add(other[1])
      }
      for (const action of actions) {
        let part
        if ((part = /^drop (?!constraint |default|not null|identity|expression)(?:column )?(?:if exists )?([\w$]+)/.exec(action))) {
          add('drop column', `${table}.${part[1]}`, line)
        } else if ((part = /^rename (?!constraint )(?:column )?([\w$]+) to ([\w$]+)/.exec(action))) {
          add('rename column', `${table}.${part[1]}`, line)
        } else if ((part = /^rename to ([\w$.]+)/.exec(action))) {
          add('rename table', table, line)
        } else if (/^set schema /.test(action)) {
          add('move table to another schema', table, line)
        } else if ((part = /^alter (?:column )?([\w$]+) (?:set data )?type /.exec(action))) {
          add('change column type', `${table}.${part[1]}`, line)
        } else if ((part = /^alter (?:column )?([\w$]+) set not null/.exec(action))) {
          if (!defaults.has(part[1])) add('set not null without default', `${table}.${part[1]}`, line)
        } else if ((part = /^add (?!constraint )(?:column )?(?:if not exists )?([\w$]+) (.*)$/.exec(action))) {
          const definition = part[2]
          if (/\bnot null\b|\bprimary key\b/.test(definition) && !/\bdefault\b|\bgenerated\b/.test(definition)) {
            add('add not null column without default', `${table}.${part[1]}`, line)
          }
        }
      }
    } else if ((match = new RegExp(`^alter type (${NAME}) (rename|drop attribute|alter attribute|set schema)`).exec(text))) {
      const type = unqualified(match[1])
      if (!createdTypes.has(type)) add(`alter type (${match[2]})`, type, line)
    } else if ((match = new RegExp(`^alter (function|procedure) (${NAME})\\s*(\\(.*?\\))? (rename to|set schema) `).exec(text))) {
      add(`${match[4] === 'rename to' ? 'rename' : 'move'} ${match[1]}`, unqualified(match[2]), line)
    } else if ((match = new RegExp(`^alter (view|materialized view) (?:if exists )?(${NAME}) (rename|set schema)`).exec(text))) {
      const view = unqualified(match[2])
      if (!createdViews.has(view)) add(`rename ${match[1]}`, view, line)
    }
  }
  return found
}

const MARKER_LINE = /^\s*--\s*contract:(.*)$/gim
const PULL_REQUEST = /^(?:#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)$/

// The `-- contract:` lines of a migration: [{ line, expand, unusedSince, problem }].
export function contractMarkers(sql) {
  const markers = []
  for (const match of sql.matchAll(MARKER_LINE)) {
    const line = sql.slice(0, match.index).split('\n').length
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

// The migrations this change adds, or null when git cannot tell. The base is what the change goes
// onto: the first parent of a pull request's merge commit (CI checks it out two commits deep) or of
// a push to main, and the merge base with origin/main on a branch. The working tree counts, new
// untracked files too. git(args) runs git and returns { status, stdout }.
export function addedMigrations(git, env = {}) {
  const output = (args) => {
    const result = git(args)
    return result.status === 0 ? result.stdout.trim() : null
  }
  const parents = output(['rev-list', '--parents', '-n', '1', 'HEAD'])?.split(/\s+/) ?? []
  let base = null
  if (parents.length > 2 || env.GITHUB_EVENT_NAME === 'push') base = parents[1] ?? null
  else base = output(['merge-base', 'HEAD', 'origin/main'])
  if (!base) return null
  const changed = output(['diff', '--name-only', '--no-renames', '--diff-filter=A', base, '--', 'supabase/migrations'])
  const untracked = output(['ls-files', '--others', '--exclude-standard', '--', 'supabase/migrations'])
  if (changed === null || untracked === null) return null
  return new Set(`${changed}\n${untracked}`.split('\n').filter(Boolean).map((path) => path.split('/').pop()))
}

// migrations: [{ name, sql }] of supabase/migrations. baseline: the names that predate the rule.
// added: the names this change adds, or null when that is unknown (an expand migration added in
// the same change is then not caught).
// Why db:verify must refuse the migrations, or null.
export function migrationContractionError({ migrations, baseline, added = null }) {
  const names = new Set(migrations.map(({ name }) => name))
  const problems = []
  for (const { name, sql } of [...migrations].sort((left, right) => left.name.localeCompare(right.name))) {
    if (baseline.has(name)) continue
    const contractions = findContractions(sql)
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
    }
    if (contractions.length > 0 && !markers.some((marker) => !marker.problem)) {
      const list = contractions.map(({ kind, object, line }) => `  ${name}:${line} ${kind} ${object}`).join('\n')
      problems.push(`${name} contracts the schema without a contract marker:\n${list}`)
    }
  }
  if (problems.length === 0) return null
  return [...problems, '', THREE_STEPS].join('\n')
}
