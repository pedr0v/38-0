#!/usr/bin/env node
// Lint suppressions may only go down. This script counts, per rule, the suppressed errors in
// eslint-suppressions.json and the eslint comments in the code, and fails when a rule has
// more than on the base commit.
//
//   node scripts/lint-baseline.mjs               locally: against the merge base with origin/main
//   node scripts/lint-baseline.mjs --base <rev>  against one commit (the lint job of CI passes the
//                                                base of its run)
//
// The current side is the working tree, so a local run also counts changes not yet committed.
// The count is per rule, not per file: a moved or renamed file keeps its suppressions.
// Inline rule config counts as well: a rule set in a block comment that starts with `eslint ` is a
// suppression of that rule, unless the comment only turns it on (error or warn, no options).
// A directive inside a string counts too, because a plain text search cannot tell strings from
// comments. A test that needs one builds it from parts.
//
// A change to a file of CONFIG_FILES may add to eslint-suppressions.json, only in files it does not
// add or edit, and only when it declares the growth in baseline-growth.json, with the reason
// (scripts/baseline-growth.mjs).
//
// Exit 0: no rule went up. Exit 1: a rule went up. Exit 2: git failed or a file did not parse.
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GROWTH_FILE, GrowthError, checkDeclared, newDeclarations } from './baseline-growth.mjs'
import { writeRaw } from './ci-metrics-raw.mjs'

export const SUPPRESSIONS_FILE = 'eslint-suppressions.json'
// The rule of a directive that names no rule: it turns off every rule.
export const EVERY_RULE = '(every rule)'
// A change to one of these may freeze existing errors (see formatReport). eslint-rules is the
// folder of the local plugin.
export const CONFIG_FILES = ['eslint.config.js', 'eslint-rules', 'package-lock.json']
const CODE_PATHSPECS = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs']
// The globalIgnores of eslint.config.js that git can track.
const IGNORED_PATHSPECS = [':!dist/**', ':!android/app/src/main/assets/public/**', ':!ios/App/App/public/**']
// ESLint trims a comment before it reads the directive, so whitespace (newlines too) may come first.
const LINE_DIRECTIVE = /\/\/\s*eslint-disable(?:-next-line|-line)?(?![\w-])([^\n]*)/g
const BLOCK_DIRECTIVE = /\/\*\s*eslint-disable(?:-next-line|-line)?(?![\w-])([\s\S]*?)\*\//g
// ESLint reads rule config only from block comments.
const CONFIG_COMMENT = /\/\*\s*eslint(?=\s)([\s\S]*?)\*\//g
// ESLint ends the directive at the first run of two or more dashes with whitespace on both sides.
const DESCRIPTION = /\s-{2,}(?:\s|$)/
// One `rule: value` pair of a config comment, after the braces in its values are collapsed.
const CONFIG_ENTRY = /(["']?)([@\w][\w@/.-]*)\1\s*:\s*(\[[^\]]*\]|"[^"]*"|'[^']*'|[^\s,]+)/g
// A value that only turns a rule on. Anything else (off, 0, options) weakens or ends it.
const TURNS_ON = /^\[?\s*(["']?)(?:error|warn|1|2)\1\s*\]?$/

/** The rules that an inline config comment sets to off or to other options. */
function configRules(body) {
  // ESLint also reads a config written as one object: drop its outer braces first.
  const trimmed = body.trim()
  let collapsed = trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed.slice(1, -1) : trimmed
  for (let previous = ''; previous !== collapsed;) {
    previous = collapsed
    collapsed = collapsed.replace(/\{[^{}]*\}/g, '{}')
  }
  return [...collapsed.matchAll(CONFIG_ENTRY)].filter(entry => !TURNS_ON.test(entry[3])).map(entry => entry[2])
}

export class BaselineError extends Error {}

/**
 * The rules that the eslint-disable directives and the inline rule config of a source turn off or
 * weaken, one item per rule.
 */
export function directiveRules(text) {
  const rules = []
  for (const pattern of [LINE_DIRECTIVE, BLOCK_DIRECTIVE]) {
    for (const match of text.matchAll(pattern)) {
      const names = match[1].split(DESCRIPTION)[0].split(',').map(name => name.trim()).filter(Boolean)
      rules.push(...(names.length ? names : [EVERY_RULE]))
    }
  }
  for (const match of text.matchAll(CONFIG_COMMENT)) rules.push(...configRules(match[1].split(DESCRIPTION)[0]))
  return rules
}

/** Every suppression as { file, rule, source, count }. `sources` maps a path to its text. */
export function suppressionEntries(suppressionsText, sources) {
  const entries = []
  if (suppressionsText !== null) {
    let parsed
    try {
      parsed = JSON.parse(suppressionsText)
    } catch (error) {
      throw new BaselineError(`${SUPPRESSIONS_FILE} is not valid JSON: ${error.message}`)
    }
    for (const [file, rules] of Object.entries(parsed ?? {})) {
      for (const [rule, value] of Object.entries(rules ?? {})) {
        const count = value?.count
        if (!Number.isInteger(count) || count < 0) throw new BaselineError(`${SUPPRESSIONS_FILE}: ${file} ${rule} has no valid count.`)
        entries.push({ file, rule, source: 'json', count })
      }
    }
  }
  for (const [file, text] of sources) {
    const perRule = new Map()
    for (const rule of directiveRules(text)) perRule.set(rule, (perRule.get(rule) ?? 0) + 1)
    for (const [rule, count] of perRule) entries.push({ file, rule, source: 'comment', count })
  }
  return entries
}

const sum = (entries, keyOf) => {
  const totals = new Map()
  for (const entry of entries) totals.set(keyOf(entry), (totals.get(keyOf(entry)) ?? 0) + entry.count)
  return totals
}

/** Rules whose count went up, the places where a count went up, and both totals. */
export function compareCounts(base, current) {
  const baseRules = sum(base, entry => entry.rule)
  const raised = [...sum(current, entry => entry.rule)]
    .filter(([rule, count]) => count > (baseRules.get(rule) ?? 0))
    .map(([rule, count]) => ({ rule, base: baseRules.get(rule) ?? 0, current: count }))
    .sort((a, b) => a.rule.localeCompare(b.rule))
  const raisedRules = new Set(raised.map(({ rule }) => rule))
  const placeKey = entry => `${entry.file}\0${entry.rule}\0${entry.source}`
  const basePlaces = sum(base, placeKey)
  const places = [...sum(current, placeKey)]
    .map(([key, count]) => {
      const [file, rule, source] = key.split('\0')
      return { file, rule, source, added: count - (basePlaces.get(key) ?? 0) }
    })
    .filter(({ rule, added }) => added > 0 && raisedRules.has(rule))
    .sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule))
  const total = entries => entries.reduce((n, entry) => n + entry.count, 0)
  return { raised, places, baseTotal: total(base), currentTotal: total(current) }
}

const bySource = entries => {
  const json = entries.filter(entry => entry.source === 'json').reduce((n, entry) => n + entry.count, 0)
  return `${json} in ${SUPPRESSIONS_FILE}, ${entries.reduce((n, entry) => n + entry.count, 0) - json} in eslint comments`
}

function describeRaise(lines, baseLabel, { raised, places }) {
  lines.push('', `These rules have more suppressions than ${baseLabel}:`)
  for (const { rule, base: before, current: after } of raised) lines.push(`  ${rule}: ${before} -> ${after}`)
  lines.push('', 'Where the count went up:')
  for (const { file, rule, source, added } of places.slice(0, 30)) {
    lines.push(`  ${file}  ${rule}  +${added} (${source === 'json' ? SUPPRESSIONS_FILE : 'eslint comment'})`)
  }
  if (places.length > 30) lines.push(`  ...and ${places.length - 30} more`)
}

/**
 * The text the script prints, and whether the check failed. `configChanged` is true when the
 * change edits the lint configuration or the lockfile: a rule turned on, a wider set of files or
 * a new plugin version may then freeze existing errors in eslint-suppressions.json, but only in
 * files the change does not add or edit, and only when `declared` (the new declarations of
 * baseline-growth.json) has their number. `changedFiles` lists the files the change adds, edits,
 * deletes or renames (both names). A new eslint comment never passes.
 * @param {string} baseLabel
 * @param {*} base
 * @param {*} current
 * @param {{ configChanged?: boolean, changedFiles?: string[], declared?: Array<{ list: string, added: number, reason: string }> }} [options]
 */
export function formatReport(baseLabel, base, current, { configChanged = false, changedFiles = [], declared = [] } = {}) {
  const all = compareCounts(base, current)
  const changed = new Set(changedFiles)
  const mayNotGrow = entries => entries.filter(entry => entry.source === 'comment' || changed.has(entry.file))
  const failing = configChanged ? compareCounts(mayNotGrow(base), mayNotGrow(current)) : all
  const lines = [`Lint suppressions: ${all.currentTotal} (${bySource(current)}); ${baseLabel} has ${all.baseTotal}.`]
  if (!failing.raised.length) {
    const added = all.raised.reduce((n, { base: before, current: after }) => n + after - before, 0)
    const declaration = checkDeclared({ [SUPPRESSIONS_FILE]: added }, declared)
    if (all.raised.length) {
      describeRaise(lines, baseLabel, all)
      lines.push(
        '',
        `This change edits ${CONFIG_FILES.slice(0, -1).join(', ')} or ${CONFIG_FILES.at(-1)}, and the new entries in`,
        `${SUPPRESSIONS_FILE} are all in files it does not add or edit. The review must check`,
        'that they come from that edit (a rule turned on, more files linted, a new plugin',
        'version).',
      )
    }
    if (declaration.lines.length) lines.push('', ...declaration.lines)
    if (all.raised.length || declaration.failed) {
      return { failed: declaration.failed, notice: all.raised.length > 0, text: lines.join('\n') }
    }
    if (all.currentTotal < all.baseTotal) lines.push(`${all.baseTotal - all.currentTotal} fewer than the base. Keep going.`)
    return { failed: false, notice: false, text: lines.join('\n') }
  }
  describeRaise(lines, baseLabel, failing)
  lines.push(
    '',
    'How to fix it:',
    '  1. Fix the code so the rule passes. Do not add the error to',
    `     ${SUPPRESSIONS_FILE} (eslint --suppress-all or --suppress-rule), do not`,
    '     put an eslint-disable comment on it and do not turn the rule off in an',
    '     eslint config comment.',
    '  2. If you fixed a suppressed error, run `npx eslint . --prune-suppressions` in the',
    `     same change, so ${SUPPRESSIONS_FILE} gets smaller.`,
    '  3. If the rule is wrong for this code, change eslint.config.js in a pull request',
    `     of its own and say why there. Only such a change may add to ${SUPPRESSIONS_FILE},`,
    `     only in files it does not add or edit, declared in ${GROWTH_FILE}, and never an`,
    '     eslint comment.',
    'The count is per rule, so a moved or renamed file keeps its suppressions.',
  )
  return { failed: true, notice: false, text: lines.join('\n') }
}

function git(cwd, args, { allowExit1 = false } = {}) {
  try {
    // Unquoted paths, so names with non-ASCII characters match the keys of the suppressions file.
    return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    // git grep exits 1 when nothing matches.
    if (allowExit1 && error.status === 1 && !String(error.stderr ?? '').trim()) return ''
    const detail = String(error.stderr ?? '').trim() || error.message
    throw new BaselineError(`git ${args.join(' ')} failed: ${detail}`)
  }
}

// Files with an eslint-disable directive or a word `eslint` that may start an inline rule config.
const grepArgs = ['grep', '-l', '-z', '-I', '-E', '-e', 'eslint-disable', '-e', 'eslint([[:space:]]|$)']
const pathspecs = ['--', ...CODE_PATHSPECS, ...IGNORED_PATHSPECS]
const lines = text => text.split('\n').filter(Boolean)
// Output of a git command run with -z: one path per NUL, exactly as stored.
const paths = text => text.split('\0').filter(Boolean)

/** The text of `file` in the working tree, or null when it is not there. */
function readOrNull(cwd, file) {
  try {
    return readFileSync(join(cwd, file), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new BaselineError(`Cannot read ${file}: ${error.message}`)
  }
}

/** The text of `file` in commit `rev`, or null when it is not there. */
const textAt = (cwd, rev, file) =>
  lines(git(cwd, ['ls-tree', '--name-only', rev, '--', file])).length ? git(cwd, ['show', `${rev}:${file}`]) : null

/** The suppressions of the working tree under `cwd`. */
export function workingTreeEntries(cwd) {
  const files = paths(git(cwd, [...grepArgs, '--untracked', ...pathspecs], { allowExit1: true }))
  return suppressionEntries(readOrNull(cwd, SUPPRESSIONS_FILE), files.map(file => [file, readFileSync(join(cwd, file), 'utf8')]))
}

/** The suppressions of commit `rev` in the repository under `cwd`. */
export function commitEntries(cwd, rev) {
  const commit = git(cwd, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { allowExit1: true }).trim()
  if (!commit) throw new BaselineError(`The base ${rev} is not a commit here. Fetch it first (in CI: fetch-depth 2, or git fetch).`)
  const files = paths(git(cwd, [...grepArgs, commit, ...pathspecs], { allowExit1: true })).map(line => line.slice(commit.length + 1))
  return suppressionEntries(textAt(cwd, commit, SUPPRESSIONS_FILE), files.map(file => [file, git(cwd, ['show', `${commit}:${file}`])]))
}

export function main(argv, cwd = process.cwd()) {
  const at = argv.indexOf('--base')
  if (at !== -1 && !argv[at + 1]) throw new BaselineError('--base needs a commit.')
  const base = at === -1 ? git(cwd, ['merge-base', 'HEAD', 'origin/main']).trim() : argv[at + 1]
  const label = at === -1 ? `the merge base with origin/main (${base.slice(0, 7)})` : `the base ${base}`
  const baseEntries = commitEntries(cwd, base)
  const configChanged = git(cwd, ['diff', '--name-only', base, '--', ...CONFIG_FILES]).trim() !== ''
  // --no-renames lists both names of a renamed file, so its entries move with it.
  const changedFiles = [
    ...paths(git(cwd, ['diff', '--name-only', '-z', '--no-renames', base])),
    ...paths(git(cwd, ['ls-files', '-z', '--others', '--exclude-standard'])),
  ]
  const declared = newDeclarations(textAt(cwd, base, GROWTH_FILE), readOrNull(cwd, GROWTH_FILE))
  const entries = workingTreeEntries(cwd)
  const { baseTotal, currentTotal } = compareCounts(baseEntries, entries)
  writeRaw('suppressions-eslint', { eslint: { current: currentTotal, baseline: baseTotal } })
  return formatReport(label, baseEntries, entries, { configChanged, changedFiles, declared })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { failed, notice, text } = main(process.argv.slice(2))
    ;(failed ? console.error : console.log)(text)
    // In GitHub Actions, put the result on the run's summary page too.
    if (process.env.GITHUB_STEP_SUMMARY && (failed || notice)) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Lint suppressions\n\n\`\`\`\n${text}\n\`\`\`\n`)
      if (notice) console.log('::warning title=Lint suppressions went up::This change adds to eslint-suppressions.json with a lint config change. Check the list in the log.')
    }
    process.exitCode = failed ? 1 : 0
  } catch (error) {
    // Exit 2, not 1: a crash must not read as "a rule went up".
    console.error(`lint-baseline: ${error instanceof BaselineError || error instanceof GrowthError ? error.message : error.stack}`)
    process.exitCode = 2
  }
}
