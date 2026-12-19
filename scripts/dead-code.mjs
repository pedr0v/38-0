#!/usr/bin/env node
// Dead code, unused dependencies and import cycles may only go down.
//
//   node scripts/dead-code.mjs               check, against the merge base with origin/main
//   node scripts/dead-code.mjs --base <rev>  check, against one commit (the lint job of CI)
//   node scripts/dead-code.mjs --prune       drop fixed findings from both frozen lists
//   node scripts/dead-code.mjs --freeze      freeze every current finding: only in a change that
//                                            edits knip.jsonc or package-lock.json
//
// The check has three parts:
//   1. Knip (knip.jsonc) finds unused files, exports, types and dependencies. The findings that
//      existed when it was turned on are frozen in .knip-suppressions.json. A new finding fails,
//      and so does a frozen one that no longer occurs (prune it).
//   2. dpdm finds import cycles. Type-only imports and dynamic import() do not count: neither runs
//      a module before the other has loaded. The existing cycles are frozen in import-cycles.json,
//      with the same rules.
//   3. Neither frozen list may have an entry that the base does not have, unless the change edits
//      knip.jsonc or package-lock.json (a new entry point, a new tool version). Then the new
//      entries are listed for the review.
//
// Exit 0: all passed. Exit 1: a check failed. Exit 2: a tool or git failed.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const KNIP_SUPPRESSIONS = '.knip-suppressions.json'
export const CYCLES_FILE = 'import-cycles.json'
export const CONFIG_FILES = ['knip.jsonc', 'package-lock.json']
const CYCLE_SOURCES = [
  'src/**/*.{ts,tsx}',
  'workers/*/src/**/*.ts',
  'supabase/functions/**/*.ts',
  'functions/**/*.ts',
  'scripts/**/*.{mjs,ts}',
]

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

/** The growth part of the report. `configChanged` allows growth, with a notice for the review. */
export function formatGrowth(baseLabel, growth, configChanged) {
  const count = growth.knip.length + growth.cycles.length
  if (!count) return { failed: false, notice: false, lines: [] }
  const lines = [`The frozen lists have ${count} entries that ${baseLabel} does not have:`]
  for (const entry of growth.knip) lines.push(`  ${KNIP_SUPPRESSIONS}: ${entry}`)
  for (const entry of growth.cycles) lines.push(`  ${CYCLES_FILE}: ${entry}`)
  lines.push('')
  if (configChanged) {
    lines.push(
      `Allowed: this change edits ${CONFIG_FILES.join(' or ')}. The review must check that every`,
      'new entry comes from that edit (a changed entry point, a new tool version) and not',
      'from new code.',
    )
    return { failed: false, notice: true, lines }
  }
  lines.push(
    'The frozen lists only get shorter. Fix the new finding in the code (see the help',
    'above) and take its entry out of the list.',
  )
  return { failed: true, notice: false, lines }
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

const git = (cwd, args) => {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    throw new DeadCodeError(`git ${args.join(' ')} failed: ${String(error.stderr ?? '').trim() || error.message}`)
  }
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

const KNIP_ARGS = ['--no-progress', '--cache', '--cache-location', 'node_modules/.cache/knip']

/** Runs Knip with its own report on the console. True when it passed. */
export function runKnip(cwd, extra = ['--check-suppressions']) {
  return run(cwd, bin(cwd, 'knip'), [...KNIP_ARGS, ...extra], { allowExit1: true, inherit: true }).status === 0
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

function frozenAt(cwd, rev) {
  const show = file => {
    const tracked = git(cwd, ['ls-tree', '--name-only', rev, '--', file]).trim()
    return tracked ? git(cwd, ['show', `${rev}:${file}`]) : null
  }
  return { knip: knipEntries(show(KNIP_SUPPRESSIONS)), cycles: cycleEntries(show(CYCLES_FILE)) }
}

export function main(argv, { cwd = process.cwd(), knip = runKnip, cycles = findCycles } = {}) {
  const out = []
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
  const cycleReport = formatCycles(compareCycles(frozenCycles, currentCycles))
  if (cycleReport.lines.length) out.push('', ...cycleReport.lines)

  const growth = frozenGrowth(frozenAt(cwd, commit), {
    knip: knipEntries(readOrNull(join(cwd, KNIP_SUPPRESSIONS))),
    cycles: frozenCycles,
  })
  const configChanged = git(cwd, ['diff', '--name-only', commit, '--', ...CONFIG_FILES]).trim() !== ''
  const growthReport = formatGrowth(baseLabel, growth, configChanged)
  if (growthReport.lines.length) out.push('', ...growthReport.lines)

  const failed = !knipPassed || cycleReport.failed || growthReport.failed
  if (!failed) {
    const against = growthReport.notice ? `new frozen entries allowed by the config change above` : `nothing new against ${baseLabel}`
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
      if (notice) console.log('::warning title=Frozen dead code lists grew::This change adds entries with a knip.jsonc or lockfile change. Check the list in the log.')
    }
    process.exitCode = failed ? 1 : 0
  } catch (error) {
    // Exit 2, not 1: a crash must not read as a finding.
    console.error(`dead-code: ${error instanceof DeadCodeError ? error.message : error.stack}`)
    process.exitCode = 2
  }
}
