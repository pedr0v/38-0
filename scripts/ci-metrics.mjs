#!/usr/bin/env node
// CI metrics of one job, as JSON lines in the faberi.ci-metrics/v1 format.
//
//   node scripts/ci-metrics.mjs collect   write this job's fragment to CI_METRICS_OUT
//   node scripts/ci-metrics.mjs rerun     run the failed Vitest tests once more, to tell flaky ones apart
//
// The repository is public, and so are its artifacts: a fragment has only metadata. Error messages,
// stacks, logs, test names and code stay in the raw files on the runner (CI_METRICS_DIR).
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SCHEMA = 'faberi.ci-metrics/v1'
// A file that only a probe branch adds, to prove that a lint finding is recorded.
export const LINT_PROBE = 'tests/ci-metrics-probe.ts'
// The reporter that vitest.config.ts adds in CI. It names the report after the attempt.
const VITEST_REPORTER = './scripts/vitest-ci-reporter.mjs'

/**
 * The sources each job is expected to leave, with the id of the step that writes them. A step with
 * an id listed here or in GATES is a check of the job; any other step only prepares it.
 * @type {Record<string, Record<string, string>>}
 */
export const SOURCES = {
  test: { test: 'vitest' },
  functions: { test: 'vitest' },
  lint: {
    'suppressions:eslint': 'suppressions',
    'suppressions:dead-code': 'dead-code',
    knip: 'dead-code',
    'import-cycles': 'dead-code',
    eslint: 'eslint',
  },
  mutation: { mutation: 'mutation' },
}
/** @type {Record<string, string[]>} */
export const GATES = {
  test: ['vitest'],
  lint: ['suppressions', 'dead-code', 'eslint'],
  types: ['tsc'],
  build: ['build'],
  functions: ['functions-check', 'vitest'],
  db: ['db-verify'],
  mutation: ['properties', 'mutation'],
}

const digest = text => createHash('sha256').update(text).digest('hex')
const readJson = path => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}
const whole = value => (Number.isFinite(value) && value >= 0 ? Math.round(value) : null)

const readCommit = sha => spawnSync('git', ['cat-file', '-p', sha], { encoding: 'utf8' }).stdout
// The event keeps the base of when the pull request was opened. The merge commit under test was
// made on the main of the moment, its first parent (named in the commit even in a shallow clone).
function mergedBase(commit) {
  const parents = [...(commit ?? '').split('\n\n')[0].matchAll(/^parent ([0-9a-f]{40})$/gm)]
  return parents.length === 2 ? parents[0][1] : null
}

/** The fields every line has. `sha` is the head of the pull request, `tested_sha` what the job checked out. */
export function envelope(env = process.env, commit = readCommit) {
  const event = readJson(env.GITHUB_EVENT_PATH) ?? {}
  const pr = event.pull_request
  return {
    schema: SCHEMA,
    repo: env.GITHUB_REPOSITORY,
    pr: pr?.number ?? null,
    sha: pr?.head?.sha ?? env.GITHUB_SHA,
    tested_sha: env.GITHUB_SHA,
    base_sha: (pr ? mergedBase(commit(env.GITHUB_SHA)) ?? pr.base?.sha : event.before) ?? null,
    run_id: Number(env.GITHUB_RUN_ID),
    run_attempt: Number(env.GITHUB_RUN_ATTEMPT),
    workflow: env.GITHUB_WORKFLOW,
    job: env.GITHUB_JOB,
    shard: env.SHARD ? Number(env.SHARD) : null,
    event: env.GITHUB_EVENT_NAME,
    env: {
      runner_os: env.RUNNER_OS ?? null,
      runner_arch: env.RUNNER_ARCH ?? null,
      runner_image: env.ImageVersion ?? null,
      node: process.versions.node,
    },
  }
}

const RESULTS = { passed: 'pass', failed: 'fail', skipped: 'skip', todo: 'skip' }
const failed = row => row.result === 'fail' || row.result === 'error'
// A file whose failure its own tests already show is not one more failure.
const failures = rows => rows.filter(row => failed(row) && !row.covered)

/**
 * The tests of a Vitest JSON report. A file that fails outside its tests (an import, a hook) has a
 * line of its own, with no test name in its id. `name` is for the rerun: it never reaches a fragment.
 */
export function testsOf(report, cwd) {
  const rows = []
  for (const module of report?.testResults ?? []) {
    const file = relative(cwd, module.name).split(sep).join('/')
    const row = (name, result, duration) => ({ test_id: digest(`${file}::${name}`).slice(0, 16), file, result, duration_ms: whole(duration), name })
    const own = module.assertionResults.map(test => row(test.fullName, RESULTS[test.status] ?? 'error', test.duration))
    rows.push(...own)
    rows.push({ ...row('', module.status === 'failed' ? 'error' : 'pass', null), covered: own.some(failed) })
  }
  return rows
}

/** The lines of both runs of Vitest: every test of the first, and the verdict on each one that failed. */
export function testRows(first, second, cwd) {
  const all = testsOf(first, cwd)
  const broken = failures(all)
  const ids = new Set(broken.map(row => row.test_id))
  const again = second ? testsOf(second, cwd).filter(row => ids.has(row.test_id) && row.result !== 'skip') : []
  const line = attempt => ({ test_id, file, result, duration_ms }) => ({ kind: 'test', test_id, file, result, duration_ms, attempt_in_job: attempt })
  const verdict = id => {
    const outcomes = again.filter(row => row.test_id === id)
    if (!outcomes.length) return 'not_rerun'
    return outcomes.some(failed) ? 'consistent_fail' : 'flaky_same_env'
  }
  return [
    ...all.filter(row => row.name || ids.has(row.test_id)).map(line(1)),
    ...again.map(line(2)),
    ...[...new Map(broken.map(row => [row.test_id, row.file]))].map(([test_id, file]) => ({
      kind: 'classification', test_id, file, classification: verdict(test_id),
    })),
  ]
}

/** One line per rule, file and line number, like the other repositories count them. */
export function lintRows(findings) {
  const rows = new Map()
  for (const { file, rule, severity, line = null, column = null } of findings) {
    const key = `${rule}|${file}|${line ?? ''}`
    if (!rows.has(key)) rows.set(key, { kind: 'lint', file, rule, severity, line, column, fingerprint: digest(key), synthetic: file === LINT_PROBE })
  }
  return [...rows.values()]
}

/** What Knip reported, by issue type: `issues` is type -> file -> symbol. The names of the symbols are left out. */
export const knipFindings = ({ report, issues }, cwd) => Object.keys(report)
  .filter(type => report[type])
  .flatMap(type => Object.values(issues[type]).flatMap(found => Object.values(found)).map(issue => {
    // Duplicates and cycles have their places in a list.
    const { line = null, col = null } = issue.symbols?.[0] ?? issue
    return { file: relative(cwd, issue.filePath).split(sep).join('/'), rule: `knip/${type}`, severity: 'error', line, column: col }
  }))

const cycleFindings = added => added.map(cycle => ({ file: cycle.split(' -> ')[0], rule: 'dpdm/circular', severity: 'error' }))

/**
 * Why a job failed: `infra` when no check of the job failed (a step that prepares it did, or the
 * runner), or when Vitest died without a report.
 * @param {string} job
 * @param {string} status
 * @param {Record<string, string>} gates step id -> outcome
 * @param {Array<Record<string, any>>} rows
 */
export function classifyFailure(job, status, gates, rows) {
  if (status === 'success' || status === 'skipped') return null
  if (status !== 'failure') return 'infra'
  const broken = Object.keys(gates).filter(id => gates[id] === 'failure')
  if (!broken.length) return 'infra'
  if (!broken.includes('vitest')) return 'check_fail'
  const verdicts = new Set(rows.filter(row => row.kind === 'classification').map(row => row.classification))
  if (verdicts.has('consistent_fail')) return 'consistent_fail'
  if (verdicts.has('not_rerun')) return 'unclassified'
  if (verdicts.size) return 'flaky_same_env'
  return rows.some(row => row.kind === 'test') ? 'check_fail' : 'infra'
}

/** Every line of one job, without the envelope. */
export function collect({ job, status, steps, raw, cwd }) {
  const rows = []
  /** @type {Record<string, number>} */
  const sources = {}
  const add = (source, found) => {
    sources[source] = found.length
    rows.push(...found)
  }
  // A raw file with an unexpected shape loses its own source, not the others.
  const from = (name, read) => {
    const data = raw(name)
    if (data === null) return
    try {
      read(data)
    } catch (error) {
      console.warn(`ci-metrics: ${name} not read (${error.name})`)
    }
  }
  const expected = SOURCES[job] ?? {}
  if ('test' in expected) {
    from('vitest-1', first => {
      const second = raw('vitest-2')
      add('test', testRows(first, second, cwd))
      if (second) sources.test_retry = rows.filter(row => row.attempt_in_job === 2).length
    })
  }
  if ('eslint' in expected) {
    const suppressions = data => Object.entries(data).map(([list, { current, baseline }]) => ({ kind: 'suppressions', list, current, baseline }))
    from('suppressions-eslint', data => add('suppressions:eslint', suppressions(data)))
    from('suppressions-dead-code', data => add('suppressions:dead-code', suppressions(data)))
    from('knip', data => add('knip', lintRows(knipFindings(data, cwd))))
    from('import-cycles', data => add('import-cycles', lintRows(cycleFindings(data.added))))
    from('eslint', data => add('eslint', lintRows(data)))
  }
  if ('mutation' in expected) from('mutation', data => add('mutation', data.map(row => ({ kind: 'mutation', ...row }))))
  const gates = Object.fromEntries((GATES[job] ?? []).map(id => [id, steps?.[id]?.outcome ?? 'skipped']))
  rows.push({ kind: 'job_snapshot', status, gates, sources, failure_classification: classifyFailure(job, status, gates, rows) })
  return rows
}

const escapeRegExp = text => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

/** The arguments that run only the failed tests of a report, or null when none failed. */
export function rerunArgs(report, cwd) {
  const broken = failures(testsOf(report, cwd))
  if (!broken.length) return null
  const files = [...new Set(broken.map(row => row.file))]
  const names = `^(?:${[...new Set(broken.map(row => escapeRegExp(row.name)))].join('|')})$`
  // A file that failed outside its tests has no name to select. Linux refuses an argument over 128 KiB.
  const byName = broken.every(row => row.name) && Buffer.byteLength(names) < 100_000
  return ['vitest', 'run', ...files, ...(byName ? ['-t', names] : []), '--reporter=default', `--reporter=${VITEST_REPORTER}`]
}

const COMMANDS = {
  collect() {
    const { CI_METRICS_DIR: dir = '', CI_METRICS_OUT: out = 'metrics.jsonl', STATUS = '', STEPS = '{}' } = process.env
    const context = envelope()
    let steps = {}
    try {
      steps = JSON.parse(STEPS)
    } catch {
      console.warn('ci-metrics: STEPS is not valid JSON')
    }
    const rows = collect({ job: context.job, status: STATUS, steps, raw: name => readJson(join(dir, `${name}.json`)), cwd: process.cwd() })
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, rows.map(row => `${JSON.stringify({ ...context, ...row })}\n`).join(''))
    console.log(`ci-metrics: ${rows.length} lines`)
  },
  rerun() {
    const path = join(process.env.CI_METRICS_DIR ?? '', 'vitest-1.json')
    const args = existsSync(path) ? rerunArgs(readJson(path), process.cwd()) : null
    if (!args) return console.log('ci-metrics: no failed test to rerun')
    spawnSync('npx', args, { stdio: 'inherit', env: { ...process.env, CI_METRICS_ATTEMPT: '2' } })
  },
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const command = COMMANDS[process.argv[2]]
  if (!command) throw new Error('usage: node scripts/ci-metrics.mjs collect|rerun')
  command()
}
