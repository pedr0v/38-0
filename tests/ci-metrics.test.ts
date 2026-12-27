import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { GATES, LINT_PROBE, SCHEMA, SOURCES, classifyFailure, collect, envelope, knipFindings, rerunArgs } from '../scripts/ci-metrics.mjs'
import { API_ONLY, JOBS, SHARDS, cleanRow, joinAttempt, readFragment, summarize } from '../scripts/ci-metrics-summary.mjs'
import { findings } from '../scripts/eslint-ci-formatter.mjs'

// The metrics of CI are public files. They may say which test or rule failed, where and for how
// long, and nothing that a message, a stack or a log says. The workflow part pins that collecting
// them never changes the result of a job.

const root = resolve(import.meta.dirname, '..')
const cwd = '/work/repo'
const temporary: string[] = []
afterAll(() => temporary.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temporaryDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-metrics-'))
  temporary.push(dir)
  return dir
}

type Row = Record<string, unknown>
type Test = [name: string, status: string]
const LEAK = 'LEAKED-7f3a'
const module = (file: string, tests: Test[], status = tests.some(([, result]) => result === 'failed') ? 'failed' : 'passed') => ({
  name: `${cwd}/${file}`,
  status,
  message: status === 'failed' ? `${LEAK} suite message` : '',
  assertionResults: tests.map(([name, result]) => ({
    ancestorTitles: ['group'], title: name, fullName: `group ${name}`, status: result, duration: 12.4,
    failureMessages: result === 'failed' ? [`Error: ${LEAK} expected\n    at ${LEAK} (/home/runner/${LEAK}.ts:1:2)`] : [],
    location: { line: 1, column: 2 }, meta: { note: LEAK },
  })),
})
const report = (...modules: Array<ReturnType<typeof module>>) => ({ success: false, testResults: modules })

const collectTest = (files: Record<string, unknown>, outcome = 'failure'): Row[] => collect({
  job: 'test', status: outcome, steps: { vitest: { outcome } }, raw: (name: string) => files[name] ?? null, cwd,
})
const snapshot = (rows: Row[]) => rows.find((row) => row.kind === 'job_snapshot')
const verdicts = (rows: Row[]) => rows.filter((row) => row.kind === 'classification').map((row) => row.classification)

const actions = {
  PATH: process.env.PATH, GITHUB_REPOSITORY: 'pedr0v/38-0', GITHUB_SHA: 'b'.repeat(40), GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '2',
  GITHUB_WORKFLOW: 'CI', GITHUB_EVENT_NAME: 'pull_request', RUNNER_OS: 'Linux', RUNNER_ARCH: 'ARM64', ImageVersion: '20261220.1',
}

describe('the fragment of a job', () => {
  it('records the head of the pull request and the merge commit that was tested', () => {
    const event = join(temporaryDir(), 'event.json')
    writeFileSync(event, JSON.stringify({ pull_request: { number: 9, head: { sha: 'a'.repeat(40) }, base: { sha: 'c'.repeat(40) }, title: LEAK } }))
    const env = { ...actions, GITHUB_JOB: 'test', SHARD: '3', GITHUB_EVENT_PATH: event }
    const merge = `tree ${'e'.repeat(40)}\nparent ${'d'.repeat(40)}\nparent ${'a'.repeat(40)}\n\n${LEAK}`
    expect(envelope(env, () => merge).base_sha).toBe('d'.repeat(40))
    const line = envelope(env, () => '')
    expect(line).toMatchObject({
      schema: 'faberi.ci-metrics/v1', repo: 'pedr0v/38-0', pr: 9, sha: 'a'.repeat(40), tested_sha: 'b'.repeat(40), base_sha: 'c'.repeat(40),
      run_id: 77, run_attempt: 2, workflow: 'CI', job: 'test', shard: 3, event: 'pull_request',
    })
    expect(JSON.stringify(line)).not.toContain(LEAK)
    expect(envelope({ ...actions, GITHUB_JOB: 'lint' })).toMatchObject({ pr: null, sha: 'b'.repeat(40), shard: null })
  })

  it('tells a flaky test from a broken one by the second run', () => {
    const first = report(module('tests/a.test.ts', [['breaks', 'failed'], ['alternates', 'failed'], ['works', 'passed'], ['off', 'skipped']]))
    const second = report(module('tests/a.test.ts', [['breaks', 'failed'], ['alternates', 'passed'], ['works', 'skipped'], ['off', 'skipped']]))
    const rows = collectTest({ 'vitest-1': first, 'vitest-2': second })
    expect(verdicts(rows)).toEqual(['consistent_fail', 'flaky_same_env'])
    expect(snapshot(rows)).toMatchObject({ sources: { test: 8, test_retry: 2 }, failure_classification: 'consistent_fail' })
    expect(rows.filter((row) => row.kind === 'test').map((row) => [row.result, row.attempt_in_job])).toEqual([
      ['fail', 1], ['fail', 1], ['pass', 1], ['skip', 1], ['fail', 2], ['pass', 2],
    ])

    const flaky = report(module('tests/a.test.ts', [['alternates', 'failed']]))
    expect(snapshot(collectTest({ 'vitest-1': flaky, 'vitest-2': report(module('tests/a.test.ts', [['alternates', 'passed']])) })))
      .toMatchObject({ failure_classification: 'flaky_same_env' })
    // A second run that did not reach the test proves nothing.
    for (const again of [undefined, report(module('tests/a.test.ts', [['alternates', 'skipped']]))]) {
      const unproven = collectTest({ 'vitest-1': flaky, 'vitest-2': again })
      expect(verdicts(unproven)).toEqual(['not_rerun'])
      expect(snapshot(unproven)).toMatchObject({ failure_classification: 'unclassified' })
    }
  })

  it('records a file that failed outside its tests as an error of its own', () => {
    const broken = report(module('tests/import.test.ts', [], 'failed'))
    const rows = collectTest({ 'vitest-1': broken, 'vitest-2': broken })
    expect(rows[0]).toMatchObject({ kind: 'test', file: 'tests/import.test.ts', result: 'error', duration_ms: null })
    expect(verdicts(rows)).toEqual(['consistent_fail'])
  })

  it('calls a failure infrastructure only when no check of the job failed or Vitest left no report', () => {
    expect(classifyFailure('test', 'success', { vitest: 'success' }, [])).toBeNull()
    expect(classifyFailure('test', 'failure', { vitest: 'skipped' }, [])).toBe('infra')
    expect(classifyFailure('test', 'cancelled', { vitest: 'cancelled' }, [])).toBe('infra')
    expect(classifyFailure('lint', 'failure', { eslint: 'failure' }, [])).toBe('check_fail')
    expect(snapshot(collectTest({}))).toMatchObject({ sources: {}, failure_classification: 'infra' })
    // An unhandled error fails Vitest with every test green.
    expect(snapshot(collectTest({ 'vitest-1': report(module('tests/a.test.ts', [['works', 'passed']])) }))).toMatchObject({ failure_classification: 'check_fail' })
  })

  it('loses only the source whose raw file has an unexpected shape', () => {
    const rows: Row[] = collect({
      job: 'lint', status: 'success', steps: {}, cwd,
      raw: (name: string) => ({ knip: { issues: 3 }, eslint: [{ file: 'src/a.ts', rule: 'no-x', severity: 'error', line: 1 }] })[name] ?? null,
    })
    expect(snapshot(rows)?.sources).toEqual({ eslint: 1 })
  })

  it('records lint findings by rule and place, and marks the ones of the probe file', () => {
    const rows: Row[] = collect({
      job: 'lint', status: 'failure', steps: { eslint: { outcome: 'failure' } }, cwd,
      raw: (name: string) => ({
        'suppressions-eslint': { eslint: { current: 2, baseline: 3 } },
        'suppressions-dead-code': { knip: { current: 5, baseline: 5 }, 'import-cycles': { current: 1, baseline: 1 } },
        'import-cycles': { added: ['src/a.ts -> src/b.ts'] },
        knip: {
          report: { exports: true, files: true, duplicates: true, types: false },
          issues: {
            files: {},
            exports: { 'src/a.ts': { [LEAK]: { filePath: `${cwd}/src/a.ts`, symbol: LEAK, line: 4, col: 2 } } },
            duplicates: { 'src/b.ts': { [LEAK]: { filePath: `${cwd}/src/b.ts`, symbol: LEAK, symbols: [{ symbol: LEAK, line: 7, col: 1 }, { symbol: LEAK, line: 8, col: 1 }] } } },
            types: { 'src/c.ts': { [LEAK]: { filePath: `${cwd}/src/c.ts`, symbol: LEAK } } },
          },
        },
        eslint: findings([{ filePath: `${cwd}/${LINT_PROBE}`, messages: [
          { ruleId: 'no-x', severity: 2, message: LEAK, line: 1, column: 3, source: LEAK },
          { ruleId: null, fatal: true, severity: 2, message: LEAK },
        ] }], cwd),
      })[name] ?? null,
    })
    expect(rows.filter((row) => row.kind === 'lint').map(({ file, rule, line, synthetic }) => [file, rule, line, synthetic])).toEqual([
      ['src/a.ts', 'knip/exports', 4, false], ['src/b.ts', 'knip/duplicates', 7, false], ['src/a.ts', 'dpdm/circular', null, false], [LINT_PROBE, 'no-x', 1, true], [LINT_PROBE, 'parse-error', null, true],
    ])
    expect(rows.filter((row) => row.kind === 'suppressions')).toHaveLength(3)
    expect(Object.keys(snapshot(rows)?.sources ?? {}).sort()).toEqual(Object.keys(SOURCES.lint).sort())
    expect(JSON.stringify(rows)).not.toContain(LEAK)
  })

  it('reruns only the failed tests, by name, or the whole file when it failed outside them', () => {
    const args = rerunArgs(report(module('tests/a.test.ts', [['costs $1 (a|b)', 'failed'], ['works', 'passed']]), module('tests/b.test.ts', [['works', 'passed']])), cwd)
    expect(args).toEqual(['vitest', 'run', 'tests/a.test.ts', '-t', '^(?:group costs \\$1 \\(a\\|b\\))$', '--reporter=default', '--reporter=./scripts/vitest-ci-reporter.mjs'])
    expect(rerunArgs(report(module('tests/a.test.ts', [], 'failed')), cwd)).toEqual(['vitest', 'run', 'tests/a.test.ts', '--reporter=default', '--reporter=./scripts/vitest-ci-reporter.mjs'])
    expect(rerunArgs(report(module('tests/a.test.ts', [['works', 'passed']])), cwd)).toBeNull()
  })

  it('lets no message, stack, test name or code of the Vitest report into the artifacts', () => {
    const dir = temporaryDir()
    const failing = report(module('tests/a.test.ts', [[`${LEAK} name`, 'failed'], ['works', 'passed']]), module('tests/b.test.ts', [], 'failed'))
    const raw = JSON.stringify(failing).replaceAll(cwd, root)
    expect(raw.split(LEAK).length).toBeGreaterThan(8)
    const env = { ...actions, CI_METRICS_DIR: join(dir, 'raw'), GITHUB_API_URL: 'http://127.0.0.1:9' }
    mkdirSync(env.CI_METRICS_DIR)
    for (const attempt of [1, 2]) writeFileSync(join(env.CI_METRICS_DIR, `vitest-${attempt}.json`), raw)
    const run = (script: string, args: string[], more: Record<string, string>) => {
      const result = spawnSync(process.execPath, [resolve(root, script), ...args], { cwd: root, encoding: 'utf8', env: { ...env, ...more } })
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout + result.stderr).not.toContain(LEAK)
      return readFileSync(more.CI_METRICS_OUT, 'utf8')
    }
    const steps = JSON.stringify({ vitest: { outcome: 'failure', conclusion: 'failure', outputs: { text: LEAK } } })
    const fragment = run('scripts/ci-metrics.mjs', ['collect'], { GITHUB_JOB: 'test', SHARD: '1', STATUS: 'failure', STEPS: steps, CI_METRICS_OUT: join(dir, 'in/test-1/metrics.jsonl') })
    const needs = JSON.stringify({ changes: { result: 'success', outputs: { check: 'true', functions: 'false', db: LEAK } }, test: { result: 'failure' } })
    const joined = run('scripts/ci-metrics-summary.mjs', [], { GITHUB_JOB: 'ci-metrics', NEEDS: needs, CI_METRICS_IN: join(dir, 'in'), CI_METRICS_OUT: join(dir, 'metrics.jsonl') })

    const common = ['schema', 'repo', 'pr', 'sha', 'tested_sha', 'base_sha', 'run_id', 'run_attempt', 'workflow', 'job', 'shard', 'event', 'env', 'kind']
    const fields: Record<string, string[]> = {
      test: ['test_id', 'file', 'result', 'duration_ms', 'attempt_in_job'],
      classification: ['test_id', 'file', 'classification'],
      job_snapshot: ['status', 'gates', 'sources', 'failure_classification'],
    }
    for (const text of [fragment, joined]) {
      expect(text).not.toContain(LEAK)
      const rows: Row[] = text.trimEnd().split('\n').map((line) => JSON.parse(line))
      for (const kind of ['test', 'classification']) expect(rows.filter((row) => row.kind === kind).length, kind).toBeGreaterThan(1)
      for (const [kind, own] of Object.entries(fields)) {
        for (const row of rows.filter((candidate) => candidate.kind === kind)) expect(Object.keys(row).sort(), kind).toEqual([...common, ...own].sort())
      }
    }
  })
})

describe('the reports of Vitest and Knip', () => {
  // Both are written inside a required step. The real tools run here on a small project.
  function project(files: Record<string, string>) {
    const dir = temporaryDir()
    for (const folder of ['node_modules', 'src', 'tests']) mkdirSync(join(dir, folder))
    symlinkSync(join(root, 'scripts'), join(dir, 'scripts'))
    // Not the whole folder: the caches of these runs stay in the project.
    for (const name of ['.bin', 'vitest']) symlinkSync(join(root, 'node_modules', name), join(dir, 'node_modules', name))
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
    return dir
  }
  const run = (dir: string, command: string, args: string[], raw: string) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, CI_METRICS_DIR: join(dir, raw) }
    const result = spawnSync(command, args, { cwd: dir, encoding: 'utf8', env })
    return { status: result.status, out: result.stdout + result.stderr }
  }
  // A folder at the path of the file: the write fails, for root too.
  const block = (dir: string, name: string) => mkdirSync(join(dir, 'blocked', `${name}.json`), { recursive: true })
  const rawFile = (dir: string, name: string) => JSON.parse(readFileSync(join(dir, 'raw', `${name}.json`), 'utf8'))

  it('never change the result of Vitest, and the rerun leaves its own', () => {
    const dir = project({
      'vitest.config.mjs': `export { default } from ${JSON.stringify(join(root, 'vitest.config.ts'))}\n`,
      'vitest.setup.ts': '',
      'tests/good.test.ts': "import { expect, it } from 'vitest'\nit('good', () => expect(1).toBe(1))\n",
      // Fails the first time only.
      'tests/flaky.test.ts': "import { existsSync, writeFileSync } from 'node:fs'\nimport { expect, it } from 'vitest'\nit('flaky', () => {\n  const seen = existsSync('seen')\n  writeFileSync('seen', '')\n  expect(seen).toBe(true)\n})\n",
    })
    const vitest = (raw: string, ...files: string[]) => run(dir, join(dir, 'node_modules/.bin/vitest'), ['run', ...files], raw)
    block(dir, 'vitest-1')

    const passing = vitest('blocked', 'tests/good.test.ts')
    expect(passing, passing.out).toMatchObject({ status: 0 })
    expect(passing.out).toContain('ci-metrics: vitest-1 not recorded (EISDIR)')
    const failing = vitest('blocked')
    expect(failing, failing.out).toMatchObject({ status: 1 })
    expect(failing.out).toContain('ci-metrics: vitest-1 not recorded (EISDIR)')

    rmSync(join(dir, 'seen'))
    expect(vitest('raw').status).toBe(1)
    const rerun = run(dir, process.execPath, [join(root, 'scripts/ci-metrics.mjs'), 'rerun'], 'raw')
    expect(rerun, rerun.out).toMatchObject({ status: 0 })
    const rows: Row[] = collect({
      job: 'test', status: 'failure', steps: { vitest: { outcome: 'failure' } }, cwd: realpathSync(dir), raw: (name: string) => rawFile(dir, name),
    })
    expect(rows.filter((row) => row.kind === 'test').map(({ file, result, attempt_in_job }) => [file, result, attempt_in_job]).sort()).toEqual([
      ['tests/flaky.test.ts', 'fail', 1], ['tests/flaky.test.ts', 'pass', 2], ['tests/good.test.ts', 'pass', 1],
    ])
    expect(verdicts(rows)).toEqual(['flaky_same_env'])
  })

  it('never change the result of Knip', () => {
    const dir = project({
      'package.json': JSON.stringify({ name: 'project', version: '1.0.0', type: 'module' }),
      'knip.jsonc': JSON.stringify({ entry: ['src/index.ts'], project: ['src/**/*.ts'] }),
      'src/index.ts': "import { used } from './used'\nconsole.log(used)\n",
      'src/used.ts': 'export const used = 1\n',
    })
    const knip = (raw: string) => run(dir, process.execPath, ['--input-type=module', '-e', `import { runKnip } from ${JSON.stringify(join(root, 'scripts/dead-code.mjs'))}\nconsole.log('passed:', runKnip(process.cwd()))`], raw)
    block(dir, 'knip')

    const passing = knip('blocked')
    expect(passing.out).toContain('passed: true')
    expect(passing.out).toContain('ci-metrics: knip not recorded (EISDIR)')
    expect(knip('raw').out).toContain('passed: true')
    expect(knipFindings(rawFile(dir, 'knip'), realpathSync(dir))).toEqual([])

    writeFileSync(join(dir, 'src/used.ts'), 'export const used = 1\nexport const extra = 2\n')
    writeFileSync(join(dir, 'src/unused.ts'), 'export {}\n')
    const failing = knip('blocked')
    expect(failing.out).toContain('passed: false')
    expect(failing.out).toContain('src/unused.ts')
    expect(failing.out).toContain('ci-metrics: knip not recorded (EISDIR)')
    expect(knip('raw').out).toContain('passed: false')
    expect(knipFindings(rawFile(dir, 'knip'), realpathSync(dir))).toEqual([
      { file: 'src/unused.ts', rule: 'knip/files', severity: 'error', line: null, column: null },
      { file: 'src/used.ts', rule: 'knip/exports', severity: 'error', line: 2, column: 14 },
    ])
  })
})

describe('the ci-metrics job', () => {
  const context = { ...envelope({ ...actions, GITHUB_JOB: 'ci-metrics' }) }
  const line = (more: Row) => ({ ...context, job: 'test', shard: 1, ...more })
  const test = (more: Row = {}) => line({ kind: 'test', test_id: '0123456789abcdef', file: 'tests/a.test.ts', result: 'pass', duration_ms: 3, attempt_in_job: 1, ...more })
  const report = (job: string, shard: number | null, more: Row = {}) => ({
    kind: 'job_snapshot', job, shard, env: null, status: 'success', gates: Object.fromEntries((GATES[job] ?? []).map((id) => [id, 'success'])),
    sources: Object.fromEntries(Object.keys(SOURCES[job] ?? {}).map((source) => [source, 1])), failure_classification: null, ...more,
  })
  const slots = JOBS.flatMap((job) => (SHARDS as Record<string, number[]>)[job]?.map((shard): [string, number | null] => [job, shard]) ?? [[job, null] as [string, number | null]])
  const needsAll = (more: Row = {}) => ({ ...Object.fromEntries(JOBS.map((job) => [job, { result: 'success' }])), changes: { result: 'success', outputs: { check: 'true', functions: 'true', db: 'true' } }, ...more })
  const allReports = () => slots.filter(([job]) => !API_ONLY.includes(job)).map(([job, shard]) => report(job, shard))
  const apiJob = (job: string, shard: number | null, more: Row = {}) => ({
    name: shard === null ? job : `${job} (${shard}/4)`, conclusion: 'success', started_at: '2026-12-26T10:00:00Z', completed_at: '2026-12-26T10:01:00Z',
    steps: [{ number: 1, name: LEAK, status: 'completed', conclusion: 'success', started_at: '2026-12-26T10:00:00Z', completed_at: '2026-12-26T10:00:05Z' }], ...more,
  })
  const api = (more: (job: string) => Row = () => ({})) => ({ startedAt: '2026-12-26T09:59:00Z', jobs: slots.map(([job, shard]) => apiJob(job, shard, more(job))) })
  const absences = (rows: Row[]) => rows.filter((row) => row.kind === 'absence').map((row) => `${row.job}${row.shard ?? ''} ${row.source} ${row.reason}`)

  it('rebuilds each line from known fields, and drops one that is not of this attempt', () => {
    expect(cleanRow(test({ message: LEAK, workflow: LEAK, env: { node: '26.12.1', runner_os: `$(${LEAK})`, HOME: LEAK } }), context)).toEqual({
      job: 'test', shard: 1, env: { node: '26.12.1', runner_os: null, runner_arch: null, runner_image: null },
      kind: 'test', test_id: '0123456789abcdef', file: 'tests/a.test.ts', result: 'pass', duration_ms: 3, attempt_in_job: 1,
    })
    const bad: Row[] = [
      { sha: 'f'.repeat(40) }, { tested_sha: 'f'.repeat(40) }, { run_id: 78 }, { run_attempt: 1 }, { repo: 'other/repo' }, { schema: 'other/v1' }, { pr: 5 },
      { job: 'other' }, { job: 'check', shard: null }, { shard: 5 }, { shard: null }, { kind: 'toString' }, { kind: 'summary' }, { kind: 'absence' },
      { file: '../../etc/passwd' }, { file: 'tests/$(id).ts;' }, { file: 'x\n::error::y' }, { file: 'a'.repeat(400) }, { test_id: LEAK }, { result: LEAK },
      { duration_ms: '3' }, { duration_ms: -1 },
    ]
    for (const more of bad) expect(cleanRow(test(more), context), JSON.stringify(more)).toBeNull()
    for (const row of [null, 3, 'text', []]) expect(cleanRow(row, context)).toBeNull()
    expect(cleanRow(line({ ...report('test', 1), gates: { vitest: LEAK } }), context)).toBeNull()
    expect(readFragment(`${JSON.stringify(test())}\nnot json\n${JSON.stringify(test({ run_id: 1 }))}\n`, context)).toMatchObject({ rows: [{ kind: 'test' }], dropped: 2 })
  })

  it('writes one line per job with its times, and no absence, when everything reported', () => {
    const rows: Row[] = joinAttempt({ rows: allReports(), needs: needsAll(), api: api() })
    expect(absences(rows)).toEqual([])
    const jobs = rows.filter((row) => row.kind === 'job')
    expect(jobs.map((row) => [row.job, row.shard])).toEqual(slots)
    expect(jobs[1]).toMatchObject({ status: 'success', duration_ms: 60_000, steps: [{ number: 1, outcome: 'success', duration_ms: 5000 }] })
    expect(JSON.stringify(rows)).not.toContain(LEAK)
    expect(summarize(rows, 2)).toMatchObject({ jobs: { success: slots.length }, absences: {}, dropped_lines: 2 })
  })

  it('gives each missing source its reason', () => {
    const without = (job: string) => allReports().filter((row) => row.job !== job)
    const join = (input: Row): string[] => absences(joinAttempt({ rows: allReports(), needs: needsAll(), api: api(), ...input }))

    const changes = { result: 'success', outputs: { check: 'true', functions: 'false', db: 'true' } }
    expect(join({ rows: without('functions'), needs: needsAll({ changes, functions: { result: 'skipped' } }), api: null }).filter((row) => !row.includes('timings')))
      .toEqual(['functions job skipped_by_changes', 'functions test skipped_by_changes'])
    // A failed changes job skips the rest without having decided to.
    expect(join({ rows: without('types'), needs: needsAll({ changes: { result: 'failure', outputs: {} }, types: { result: 'skipped' } }) })).toEqual(['types job skipped'])
    expect(join({ rows: without('build') })).toEqual(['build job artifact_missing'])
    expect(join({ rows: without('build'), api: api((job) => (job === 'build' ? { conclusion: 'cancelled' } : {})) })).toEqual(['build job cancelled'])
    expect(join({ rows: without('db'), api: api((job) => (job === 'db' ? { completed_at: '2026-12-26T09:00:00Z' } : {})) })).toEqual(['db job not_rerun'])
    const lint = (gates: Row, sources: Row) => [...without('lint'), report('lint', null, { status: 'failure', gates, sources, failure_classification: 'check_fail' })]
    expect(join({ api: api((job) => (job === 'lint' ? { conclusion: 'failure' } : {})), rows: lint({ suppressions: 'success', 'dead-code': 'failure', eslint: 'skipped' }, { 'suppressions:eslint': 1, knip: 1, 'import-cycles': 0 }) }))
      .toEqual(['lint suppressions:dead-code no_data', 'lint eslint failed_before'])
    expect(join({ rows: [...allReports(), { kind: 'classification', job: 'test', shard: 2, classification: 'not_rerun' }] })).toEqual(['test2 test_retry no_data'])
    expect(join({ api: null })).toEqual(slots.map(([job, shard]) => `${job}${shard ?? ''} timings api_unavailable`))
  })
})

describe('the workflow', () => {
  const text = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')
  const headers = [...text.matchAll(/^ {2}([\w-]+):\s*$/gm)].filter((header) => header.index > text.indexOf('\njobs:'))
  const jobs = Object.fromEntries(headers.map((header, index) => [header[1], text.slice(header.index, headers[index + 1]?.index)]))
  const stepsOf = (job: string) => jobs[job].split(/^ {6}- /m).slice(1).map((step) => step.replace(/^\s*#.*\n/gm, ''))
  const action = readFileSync(resolve(root, '.github/actions/ci-metrics/action.yml'), 'utf8')

  it('ends each job with a metrics step that runs always and cannot fail it', () => {
    for (const job of Object.keys(GATES)) {
      const steps = stepsOf(job)
      expect(steps.at(-1), job).toMatch(/^if: always\(\)\n {8}continue-on-error: true\n {8}timeout-minutes: 2\n {8}uses: \.\/\.github\/actions\/ci-metrics\n/)
      expect(steps.filter((step) => step.includes('actions/ci-metrics')), job).toHaveLength(1)
      for (const id of GATES[job]) expect(steps.filter((step) => new RegExp(`^(?: {8})?id: ${id}$`, 'm').test(step)), `${job} ${id}`).toHaveLength(1)
      for (const step of steps.filter((candidate) => candidate.includes('ci-metrics.mjs rerun'))) {
        expect(step).toMatch(/^if: failure\(\) && steps\.vitest\.outcome == 'failure'\n {8}continue-on-error: true\n {8}timeout-minutes: 5\n/)
      }
    }
    expect(Object.keys(GATES).filter((job) => jobs[job].includes('ci-metrics.mjs rerun'))).toEqual(['test', 'functions'])
    for (const job of API_ONLY) expect(jobs[job], job).not.toContain('ci-metrics')
  })

  it('joins them in a last job that nothing waits for, where every step may fail', () => {
    expect(Object.keys(jobs)).toEqual([...JOBS.slice(0, 5), 'check', 'functions', 'db', 'mutation', 'ci-metrics'])
    expect(jobs['ci-metrics']).toContain(`    needs: [${JOBS.join(', ')}]\n    if: always()\n`)
    for (const step of stepsOf('ci-metrics')) expect(step).toMatch(/^ {8}continue-on-error: true$/m)
    for (const job of JOBS) expect(jobs[job].match(/^ {4}needs: .*$/m)?.[0] ?? '', job).not.toContain('ci-metrics')
  })

  it('uploads only the metadata file, for 30 days, from actions pinned by commit', () => {
    const uploads = [...text.split(/^ {6}- /m), ...action.split(/^ {4}- /m)].filter((step) => step.includes('actions/upload-artifact@'))
    expect(uploads).toHaveLength(2)
    for (const step of uploads) expect(step).toMatch(/^ +path: \$\{\{ runner\.temp \}\}\/(?:ci-metrics-out\/)?metrics\.jsonl\n +retention-days: 30$/m)
    for (const [, uses] of (text + action).matchAll(/\buses: (\S+)/g)) expect(uses).toMatch(/^\.\/\.github\/actions\/ci-metrics$|@[0-9a-f]{40}$/)
    expect(SCHEMA).toBe('faberi.ci-metrics/v1')
  })
})
