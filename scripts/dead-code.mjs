#!/usr/bin/env node
// Dead code, unused dependencies and import cycles may only go down.
//
//   node scripts/dead-code.mjs               check, against the merge base with origin/main
//   node scripts/dead-code.mjs --base <rev>  check, against one commit (the lint job of CI)
//   node scripts/dead-code.mjs --prune       drop fixed findings from both frozen lists
//   node scripts/dead-code.mjs --freeze      freeze every current finding: only in a change that
//                                            edits a file of CONFIG_FILES
//
// The check has three parts:
//   1. Knip (knip.jsonc) finds unused files, exports, types and dependencies. The findings that
//      existed when it was turned on are frozen in .knip-suppressions.json. A new finding fails,
//      and so does a frozen one that no longer occurs (prune it).
//   2. dpdm finds import cycles. Type-only imports and dynamic import() do not count: neither runs
//      a module before the other has loaded. The existing cycles are frozen in import-cycles.json,
//      with the same rules.
//   3. Neither frozen list may have an entry that the base does not have. A change that edits
//      a file of CONFIG_FILES (a new entry point, a new tool version) may add entries,
//      but only in files that the change does not add or edit (a config change cannot explain a
//      finding in code that the same change writes), and only when it declares them in
//      baseline-growth.json, with the reason (scripts/baseline-growth.mjs).
//   4. Knip does not report an export with one of the JSDoc tags in TAGS below, used or not. No
//      such tag may occur more often than in the base.
//   5. Knip reads only knip.jsonc. Another Knip config file or a `knip` key in package.json fails
//      the check: Knip would read it too, and it could hide new dead code outside knip.jsonc.
//
// Exit 0: all passed. Exit 1: a check failed. Exit 2: a tool or git failed.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GROWTH_FILE, GrowthError, checkDeclared, newDeclarations } from './baseline-growth.mjs'
import { writeRaw } from './ci-metrics-raw.mjs'

export const KNIP_SUPPRESSIONS = '.knip-suppressions.json'
export const CYCLES_FILE = 'import-cycles.json'
// package.json too: its scripts are Knip entries, and its dependencies are what Knip checks.
export const CONFIG_FILES = ['knip.jsonc', 'package.json', 'package-lock.json']
const CONFIG_NAMES = `${CONFIG_FILES.slice(0, -1).join(', ')} or ${CONFIG_FILES.at(-1)}`
// KNIP_CONFIG_LOCATIONS of Knip (dist/constants.js). Without --config, Knip reads the first of
// these that it finds, and it always merges package.json#knip under it.
export const KNIP_CONFIG_LOCATIONS = [
  'knip.json', 'knip.jsonc', '.knip.json', '.knip.jsonc', 'knip.ts', 'knip.js', 'knip.config.ts', 'knip.config.js',
]
const CYCLE_SOURCES = [
  'src/**/*.{ts,tsx}',
  'workers/*/src/**/*.ts',
  'supabase/functions/**/*.ts',
  'functions/**/*.ts',
  'scripts/**/*.{mjs,ts}',
]
// The JSDoc tags that make Knip skip an export. Kept without the @ so that this file does not
// count as a use.
export const TAGS = ['public', 'beta', 'alias']
const TAG_PATTERN = `@(${TAGS.join('|')})([^[:alnum:]_-]|$)`
const CODE_PATHSPECS = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs']
const IGNORED_PATHSPECS = [':!dist/**', ':!android/app/src/main/assets/public/**', ':!ios/App/App/public/**']

export class DeadCodeError extends Error {}

/** One cycle as one string, from its first file in sort order: the same cycle always reads the same. */
export function cycleKey(files) {
  if (!files.length) throw new DeadCodeError('dpdm reported an empty cycle.')
  let start = 0
  for (let i = 1; i < files.length; i++) if (files[i] < files[start]) start = i
  const ordered = [...files.slice(start), ...files.slice(0, start)]
  return [...ordered, ordered[0]].join(' -> ')
}

/** The sorted, unique cycles of dpdm's `circulars`. */
export const cycleKeys = circulars => [...new Set(circulars.map(cycleKey))].sort()

/** Every entry of .knip-suppressions.json as "type  file  name". */
export function knipEntries(text) {
  if (text === null) return []
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new DeadCodeError(`${KNIP_SUPPRESSIONS} is not valid JSON: ${error.message}`)
  }
  const entries = []
  for (const [file, types] of Object.entries(parsed?.suppressions ?? {})) {
    for (const [type, names] of Object.entries(types ?? {})) {
      for (const name of Object.keys(names ?? {})) entries.push(`${type}  ${file}  ${name}`)
    }
  }
  return entries.sort()
}

/** The cycles of import-cycles.json. */
export function cycleEntries(text) {
  if (text === null) return []
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new DeadCodeError(`${CYCLES_FILE} is not valid JSON: ${error.message}`)
  }
  if (!Array.isArray(parsed?.cycles) || parsed.cycles.some(cycle => typeof cycle !== 'string')) {
    throw new DeadCodeError(`${CYCLES_FILE} needs a "cycles" list of strings.`)
  }
  return [...parsed.cycles].sort()
}

export const cyclesText = cycles => `${JSON.stringify({
  // Written by scripts/dead-code.mjs. Remove a cycle by fixing it, then run it with --prune.
  version: 1,
  cycles: [...new Set(cycles)].sort(),
}, null, 2)}\n`

const minus = (a, b) => {
  const set = new Set(b)
  return a.filter(item => !set.has(item))
}

/** New and fixed cycles against the frozen list. */
export const compareCycles = (frozen, current) => ({ added: minus(current, frozen), fixed: minus(frozen, current) })

/** Entries of both frozen lists that the base does not have. */
export function frozenGrowth(base, current) {
  return {
    knip: minus(current.knip, base.knip),
    cycles: minus(current.cycles, base.cycles),
  }
}

export const KNIP_HELP = [
  'How to fix a Knip finding:',
  '  1. Unused file, export or type: delete it, or drop the `export` keyword if its',
  '     own file still uses it.',
  '  2. Unused dependency: remove it from package.json. Unlisted dependency: add the',
  '     package to package.json.',
  '  3. If something outside the import graph loads it (a script run by hand, a Deno',
  '     test, a file read by path), add it to `entry` in knip.jsonc and say what loads it.',
  `  4. "Suppressions file is out of date": you fixed a frozen finding. Run`,
  `     \`npx knip --prune-suppressions\` and commit ${KNIP_SUPPRESSIONS}.`,
  `Do not freeze a new finding in ${KNIP_SUPPRESSIONS} (knip --suppress-all).`,
].join('\n')

/** The cycle part of the report: the lines to print and whether it failed. */
export function formatCycles({ added, fixed }) {
  const lines = []
  if (added.length) {
    lines.push('New import cycles:', ...added.map(cycle => `  ${cycle}`), '')
    lines.push(
      'How to fix it: move what both files need into a third module that imports',
      'neither of them, or import only types with `import type`. Do not add the cycle',
      `to ${CYCLES_FILE}.`,
    )
  }
  if (fixed.length) {
    if (lines.length) lines.push('')
    lines.push(`These frozen cycles are gone (good). Run \`node scripts/dead-code.mjs --prune\` and commit ${CYCLES_FILE}:`)
    lines.push(...fixed.map(cycle => `  ${cycle}`))
  }
  return { failed: added.length + fixed.length > 0, lines }
}

/** The file of a Knip entry ("type  file  name") is one of `files`. */
const knipEntryIn = (entry, files) => {
  const [type] = entry.split('  ', 1)
  return [...files].some(file => entry.startsWith(`${type}  ${file}  `))
}
const cycleThrough = (cycle, files) => cycle.split(' -> ').some(file => files.has(file))

/** Splits new entries into those a config change may explain and those in files the change adds or edits. */
export function splitGrowth(growth, touched) {
  return {
    allowed: { knip: growth.knip.filter(e => !knipEntryIn(e, touched)), cycles: growth.cycles.filter(c => !cycleThrough(c, touched)) },
    blocked: { knip: growth.knip.filter(e => knipEntryIn(e, touched)), cycles: growth.cycles.filter(c => cycleThrough(c, touched)) },
  }
}

const listGrowth = (lines, growth) => {
  for (const entry of growth.knip) lines.push(`  ${KNIP_SUPPRESSIONS}: ${entry}`)
  for (const entry of growth.cycles) lines.push(`  ${CYCLES_FILE}: ${entry}`)
}
const sizeOf = growth => growth.knip.length + growth.cycles.length
const FIX_IN_CODE = [
  'The frozen lists only get shorter. Fix the new finding in the code (see the help',
  'above) and take its entry out of the list.',
]

/**
 * The growth part of the report. With `configChanged`, new entries pass with a notice for the
 * review when `declared` (the new declarations of baseline-growth.json) has their number, except
 * those in `touched`: the files that the change adds or edits.
 * @param {string} baseLabel
 * @param {{ knip: string[], cycles: string[] }} growth
 * @param {boolean} configChanged
 * @param {Set<string>} [touched]
 * @param {Array<{ list: string, added: number, reason: string }>} [declared]
 */
export function formatGrowth(baseLabel, growth, configChanged, touched = new Set(), declared = []) {
  if (sizeOf(growth) && !configChanged) {
    const lines = [`The frozen lists have ${sizeOf(growth)} entries that ${baseLabel} does not have:`]
    listGrowth(lines, growth)
    return { failed: true, notice: false, lines: [...lines, '', ...FIX_IN_CODE] }
  }
  const { allowed, blocked } = splitGrowth(growth, touched)
  const declaration = checkDeclared({ [KNIP_SUPPRESSIONS]: allowed.knip.length, [CYCLES_FILE]: allowed.cycles.length }, declared)
  const lines = []
  if (sizeOf(blocked)) {
    lines.push(`The frozen lists have ${sizeOf(blocked)} entries that ${baseLabel} does not have, in files this change adds or edits:`)
    listGrowth(lines, blocked)
    lines.push(
      '',
      `This change edits ${CONFIG_NAMES}, but that cannot explain a finding in code that the`,
      'same change writes.',
      ...FIX_IN_CODE,
    )
  }
  if (sizeOf(allowed)) {
    if (lines.length) lines.push('')
    lines.push(`This change edits ${CONFIG_NAMES}, which may explain ${sizeOf(allowed)} new entries in files it does not touch:`)
    listGrowth(lines, allowed)
    lines.push(
      'The review must check that every one comes from that edit (a changed entry point, a new',
      'tool version) and not from new code.',
    )
  }
  if (declaration.lines.length) {
    if (lines.length) lines.push('')
    lines.push(...declaration.lines)
  }
  return { failed: sizeOf(blocked) > 0 || declaration.failed, notice: sizeOf(allowed) > 0, lines }
}

/** The Knip config files and keys under `cwd` other than knip.jsonc. */
export function strayKnipConfigs(cwd) {
  const found = KNIP_CONFIG_LOCATIONS.filter(file => file !== 'knip.jsonc' && existsSync(join(cwd, file)))
  const manifest = readOrNull(join(cwd, 'package.json'))
  if (manifest !== null) {
    let parsed
    try {
      parsed = JSON.parse(manifest)
    } catch (error) {
      throw new DeadCodeError(`package.json is not valid JSON: ${error.message}`)
    }
    if (parsed !== null && typeof parsed === 'object' && Object.hasOwn(parsed, 'knip')) found.push('package.json#knip')
  }
  return found
}

/** The stray config part of the report. */
export function formatStrayConfigs(found) {
  if (!found.length) return { failed: false, lines: [] }
  return {
    failed: true,
    lines: [
      'Knip config outside knip.jsonc:',
      ...found.map(file => `  ${file}`),
      '',
      'How to fix it: move these settings into knip.jsonc, then delete the file or the `knip`',
      'key of package.json. Knip reads them too, so they can hide new dead code where neither',
      'this check nor the review looks for Knip settings.',
    ],
  }
}

/** "file\0tag" -> count, from `git grep -z -o` output (each line "path\0match", the path after `prefix`). */
export function tagCounts(output, prefix = '') {
  const counts = new Map()
  for (const line of output.split('\n')) {
    const at = line.indexOf('\0')
    if (at === -1) continue
    const file = line.slice(0, at).slice(prefix.length)
    const tag = /@([a-z]+)/.exec(line.slice(at + 1))?.[1]
    if (!tag || !TAGS.includes(tag)) continue
    const key = `${file}\0${tag}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

const totals = counts => {
  const out = Object.fromEntries(TAGS.map(tag => [tag, 0]))
  for (const [key, count] of counts) out[key.split('\0')[1]] += count
  return out
}

/** The tag part of the report: fails when a tag occurs more often than in the base. */
export function formatTags(baseLabel, base, current) {
  const before = totals(base)
  const after = totals(current)
  const grown = TAGS.filter(tag => after[tag] > before[tag])
  if (!grown.length) return { failed: false, lines: [] }
  const lines = [`Knip skips exports with these JSDoc tags, and they now occur more often than in ${baseLabel}:`]
  for (const tag of grown) lines.push(`  @${tag}: ${before[tag]} -> ${after[tag]}`)
  lines.push('', 'Where the count went up:')
  for (const [key, count] of [...current].sort()) {
    const [file, tag] = key.split('\0')
    const more = count - (base.get(key) ?? 0)
    if (grown.includes(tag) && more > 0) lines.push(`  ${file}  @${tag}  +${more}`)
  }
  lines.push(
    '',
    'How to fix it:',
    '  1. Delete the tag. If Knip then reports the export as unused, delete the export, or drop',
    '     the `export` keyword if its own file still uses it.',
    '  2. If something outside the import graph uses it (a script run by hand, a file read by',
    '     path), add that file to `entry` in knip.jsonc and say what loads it.',
    'Do not add these tags: they hide dead code from this check.',
  )
  return { failed: true, lines }
}

function run(cwd, command, args, { allowExit1 = false, inherit = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', inherit ? 'inherit' : 'pipe', inherit ? 'inherit' : 'pipe'],
  })
  if (result.error) throw new DeadCodeError(`${command} ${args.join(' ')} failed: ${result.error.message}`)
  if (result.status === 0 || (allowExit1 && result.status === 1)) return result
  const detail = String(result.stderr ?? '').trim()
  throw new DeadCodeError(`${command} ${args.join(' ')} exited ${result.status}${detail ? `: ${detail}` : ''}`)
}

// core.quotePath=false: paths with non-ASCII characters come out as stored, like the keys of the
// frozen lists.
const git = (cwd, args, { allowExit1 = false } = {}) => {
  try {
    return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
      cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (allowExit1 && error.status === 1 && !String(error.stderr ?? '').trim()) return String(error.stdout ?? '')
    throw new DeadCodeError(`git ${args.join(' ')} failed: ${String(error.stderr ?? '').trim() || error.message}`)
  }
}

const nulPaths = text => text.split('\0').filter(Boolean)

/** The files that the working tree adds or edits against `commit`, untracked ones included. */
export function touchedFiles(cwd, commit) {
  // --no-renames lists a renamed file under its new name too, so its entries count as new.
  return new Set([
    ...nulPaths(git(cwd, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM', commit])),
    ...nulPaths(git(cwd, ['ls-files', '-z', '--others', '--exclude-standard'])),
  ])
}

const tagGrep = ['grep', '-z', '-o', '-I', '-E', '-e', TAG_PATTERN]
const tagPathspecs = ['--', ...CODE_PATHSPECS, ...IGNORED_PATHSPECS]

/** The JSDoc tags of TAGS in the working tree (`rev` null) or in a commit. */
export function treeTags(cwd, rev = null) {
  if (rev === null) return tagCounts(git(cwd, [...tagGrep, '--untracked', ...tagPathspecs], { allowExit1: true }))
  return tagCounts(git(cwd, [...tagGrep, rev, ...tagPathspecs], { allowExit1: true }), `${rev}:`)
}

const readOrNull = path => {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new DeadCodeError(`Cannot read ${path}: ${error.message}`)
  }
}

const bin = (cwd, name) => join(cwd, 'node_modules', '.bin', name)

const KNIP_ARGS = ['--config', 'knip.jsonc', '--no-progress', '--cache', '--cache-location', 'node_modules/.cache/knip']
const KNIP_REPORTER = fileURLToPath(new URL('knip-ci-reporter.mjs', import.meta.url))

/** Runs Knip with its own report on the console. True when it passed. */
export function runKnip(cwd, extra = ['--check-suppressions']) {
  const report = process.env.CI_METRICS_DIR ? ['--reporter', 'symbols', '--reporter', KNIP_REPORTER] : []
  return run(cwd, bin(cwd, 'knip'), [...KNIP_ARGS, ...extra, ...report], { allowExit1: true, inherit: true }).status === 0
}

/** The import cycles of the tree under `cwd`, as cycle keys. */
export function findCycles(cwd) {
  const dir = mkdtempSync(join(tmpdir(), 'dead-code-'))
  try {
    const output = join(dir, 'dpdm.json')
    run(cwd, bin(cwd, 'dpdm'), [
      '--no-tree', '--no-warning', '--no-circular', '--no-progress',
      '--transform', '--skip-dynamic-imports', 'circular', '--output', output, ...CYCLE_SOURCES,
    ])
    const circulars = JSON.parse(readFileSync(output, 'utf8')).circulars
    if (!Array.isArray(circulars)) throw new DeadCodeError('dpdm wrote no "circulars" list.')
    return cycleKeys(circulars)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The text of `file` in commit `rev`, or null when it is not there. */
const textAt = (cwd, rev, file) => {
  const tracked = git(cwd, ['ls-tree', '--name-only', rev, '--', file]).trim()
  return tracked ? git(cwd, ['show', `${rev}:${file}`]) : null
}

const frozenAt = (cwd, rev) => ({
  knip: knipEntries(textAt(cwd, rev, KNIP_SUPPRESSIONS)),
  cycles: cycleEntries(textAt(cwd, rev, CYCLES_FILE)),
})

export function main(argv, { cwd = process.cwd(), knip = runKnip, cycles = findCycles } = {}) {
  const out = []
  const strayReport = formatStrayConfigs(strayKnipConfigs(cwd))
  if (strayReport.failed) return { failed: true, notice: false, text: strayReport.lines.join('\n') }
  if (argv.includes('--prune') || argv.includes('--freeze')) {
    const freeze = argv.includes('--freeze')
    knip(cwd, [freeze ? '--suppress-all' : '--prune-suppressions'])
    const current = cycles(cwd)
    const frozen = cycleEntries(readOrNull(join(cwd, CYCLES_FILE)))
    writeFileSync(join(cwd, CYCLES_FILE), cyclesText(freeze ? current : frozen.filter(cycle => current.includes(cycle))))
    out.push(`Updated ${KNIP_SUPPRESSIONS} and ${CYCLES_FILE}.`)
    return { failed: false, notice: false, text: out.join('\n') }
  }

  const at = argv.indexOf('--base')
  if (at !== -1 && !argv[at + 1]) throw new DeadCodeError('--base needs a commit.')
  const base = at === -1 ? git(cwd, ['merge-base', 'HEAD', 'origin/main']).trim() : argv[at + 1]
  const commit = (() => {
    try {
      return git(cwd, ['rev-parse', '--verify', `${base}^{commit}`]).trim()
    } catch {
      throw new DeadCodeError(`The base ${base} is not a commit here. Fetch it first (in CI: fetch-depth 2, or git fetch).`)
    }
  })()
  const baseLabel = at === -1 ? `the merge base with origin/main (${commit.slice(0, 7)})` : `the base ${base}`

  const knipPassed = knip(cwd)
  if (!knipPassed) out.push('', KNIP_HELP)

  const frozenCycles = cycleEntries(readOrNull(join(cwd, CYCLES_FILE)))
  const currentCycles = cycles(cwd)
  const cycleChange = compareCycles(frozenCycles, currentCycles)
  writeRaw('import-cycles', { added: cycleChange.added })
  const cycleReport = formatCycles(cycleChange)
  if (cycleReport.lines.length) out.push('', ...cycleReport.lines)

  const before = frozenAt(cwd, commit)
  const frozen = { knip: knipEntries(readOrNull(join(cwd, KNIP_SUPPRESSIONS))), cycles: frozenCycles }
  writeRaw('suppressions-dead-code', {
    knip: { current: frozen.knip.length, baseline: before.knip.length },
    'import-cycles': { current: frozen.cycles.length, baseline: before.cycles.length },
  })
  const growth = frozenGrowth(before, frozen)
  const configChanged = git(cwd, ['diff', '--name-only', commit, '--', ...CONFIG_FILES]).trim() !== ''
  const declared = newDeclarations(textAt(cwd, commit, GROWTH_FILE), readOrNull(join(cwd, GROWTH_FILE)))
  const growthReport = formatGrowth(baseLabel, growth, configChanged, configChanged ? touchedFiles(cwd, commit) : new Set(), declared)
  if (growthReport.lines.length) out.push('', ...growthReport.lines)

  const tagReport = formatTags(baseLabel, treeTags(cwd, commit), treeTags(cwd))
  if (tagReport.lines.length) out.push('', ...tagReport.lines)

  const failed = !knipPassed || cycleReport.failed || growthReport.failed || tagReport.failed
  if (!failed) {
    const against = growthReport.notice ? `the new frozen entries above are declared in ${GROWTH_FILE}` : `nothing new against ${baseLabel}`
    out.push(`Dead code check passed: no new Knip finding, ${currentCycles.length} frozen import cycles, ${against}.`)
  }
  return { failed, notice: growthReport.notice, text: out.join('\n').trim() }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { failed, notice, text } = main(process.argv.slice(2))
    ;(failed ? console.error : console.log)(text)
    // In GitHub Actions, put the result on the run's summary page too.
    if (process.env.GITHUB_STEP_SUMMARY && (failed || notice)) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Dead code\n\n\`\`\`\n${text}\n\`\`\`\n`)
      if (notice) console.log('::warning title=Frozen dead code lists grew::This change adds entries with a change to knip.jsonc, package.json or the lockfile, in files it does not touch. Check the list in the log.')
    }
    process.exitCode = failed ? 1 : 0
  } catch (error) {
    // Exit 2, not 1: a crash must not read as a finding.
    console.error(`dead-code: ${error instanceof DeadCodeError || error instanceof GrowthError ? error.message : error.stack}`)
    process.exitCode = 2
  }
}
