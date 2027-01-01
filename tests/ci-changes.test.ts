import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { REQUIRED, decideCheck } from '../scripts/ci-check.mjs'
import { JOBS, WORKFLOW, closureReads, decideJobs, decidePush, passedMarkName, readClosure, repoIndex, workflowJobRoots } from '../scripts/ci-changes.mjs'

// The `changes` job of CI (scripts/ci-changes.mjs) decides which of the jobs `check`, `functions`
// and `db` a pull request runs. A wrong "skip" lets a pull request in without the job that tests
// it, so the rules are pinned here on a small tree, on this repository and on real merge commits.
// It also decides what a push to main runs: there a wrong "skip" leaves a tree on main that no
// check job ever tested.

const root = resolve(import.meta.dirname, '..')
const run = { check: true, functions: true, db: true }
const skip = { check: false, functions: false, db: false }

function tree(files: Record<string, string>) {
  return repoIndex(new Set(Object.keys(files)), (path: string) => files[path] ?? '')
}

const workflow = (functionsStep: string, dbStep: string) => [
  'name: CI',
  'jobs:',
  '  changes:',
  '    steps:',
  '      - run: node scripts/ci-changes.mjs',
  '  check:',
  '    steps:',
  '      - run: npm run check',
  '  functions:',
  '    steps:',
  `      - run: ${functionsStep}`,
  '  db:',
  '    steps:',
  `      - run: ${dbStep}`,
  '',
].join('\n')

const small = {
  [WORKFLOW]: workflow('npm run functions:check && npx vitest run tests/room.test.ts', 'npm run db:verify'),
  'package.json': JSON.stringify({ scripts: { 'functions:check': 'node scripts/functions-check.mjs', 'db:verify': 'node scripts/verify.mjs', check: 'tsc -b && vitest run' } }),
  'vitest.config.ts': "export default { test: { setupFiles: ['./vitest.setup.ts'] } }",
  'vitest.setup.ts': '',
  'scripts/functions-check.mjs': "const dir = resolve(root, 'supabase/functions')",
  'scripts/verify.mjs': [
    "import { helper } from './lib/helper.mjs'",
    "const migrations = resolve(root, 'supabase/migrations')",
    "run('deno', ['test', 'tests/deno/settleDb.ts'])",
    "run('npx', ['vitest', 'run', 'tests/scoring.test.ts'])",
  ].join('\n'),
  'scripts/lib/helper.mjs': '',
  'supabase/config.toml': '',
  'supabase/migrations/0001_init.sql': '',
  'supabase/functions/room/index.ts': "import { rule } from '../_shared/rule.ts'\nimport { build } from '../../../src/build.ts'",
  'supabase/functions/pay/index.ts': "import { charge } from '../_shared/billing.ts'",
  'supabase/functions/_shared/rule.ts': "import type { Squad } from '../../../src/data/types.ts'",
  'supabase/functions/_shared/billing.ts': "// `tests/unrelated.test.ts` covers this.\nexport const charge = 1",
  'supabase/functions/_shared/settle.ts': "import { gone } from './removed.ts'",
  'src/build.ts': "import pool from './data/pool'\nconst squads = import.meta.glob('./data/squads/*.json')\nconst path = `./editions/v${version}.ts`",
  'src/data/pool/index.ts': "export { a } from './a.js'",
  'src/data/pool/a.ts': '',
  'src/data/types.ts': '',
  'src/data/squads/one.json': '{}',
  'src/editions/v7.ts': '',
  'src/screens/Home.tsx': "import { build } from '../build'",
  'tests/room.test.ts': "import { harness } from './deno/room-harness'",
  'tests/deno/room-harness.ts': '',
  'tests/deno/settleDb.ts': "import { settle } from '../../supabase/functions/_shared/settle.ts'\nimport { charge } from '../../supabase/functions/_shared/billing.ts'",
  'tests/scoring.test.ts': "const golden = resolve(import.meta.dirname, 'fixtures/golden.json')\nconst other = read('./fixtures/golden.json')",
  'tests/fixtures/golden.json': '{}',
  'tests/unrelated.test.ts': "const text = read('docs/tested.md')",
  // A copy of a test kept for the public repository's tree names documents of that tree.
  'scripts/public-snapshot/overlay/tests/copy.test.ts': "const text = read('docs/notes.md')",
  'docs/tested.md': '',
  'docs/notes.md': '',
  'docs/plan.html': '',
  'README.md': '',
  'CLAUDE.md': '',
}

const decide = (files: string[], source: Record<string, string> = small) => decideJobs(tree(source), files).jobs

describe('ci-changes: the files a job reads', () => {
  it('reads the files of each job from the steps of the workflow and the npm scripts they run', () => {
    expect(workflowJobRoots(tree(small))).toEqual({
      changes: ['scripts/ci-changes.mjs'].filter((path) => path in small),
      check: [],
      functions: ['tests/room.test.ts', 'scripts/functions-check.mjs'],
      db: ['scripts/verify.mjs'],
    })
  })

  it('follows imports with and without extension, index files, `.js` for `.ts`, globs and type imports', () => {
    const closure = readClosure(tree(small), ['supabase/functions/room/index.ts'])
    expect([...closure.files].sort()).toEqual([
      'src/build.ts',
      'src/data/pool/a.ts',
      'src/data/pool/index.ts',
      'src/data/types.ts',
      'supabase/functions/_shared/rule.ts',
      'supabase/functions/room/index.ts',
    ])
    expect([...closure.directories].sort()).toEqual(['src/data/squads', 'src/editions'])
    expect(closureReads(closure, 'src/data/squads/two.json')).toBe(true)
    expect(closureReads(closure, 'src/editions/v8.ts')).toBe(true)
    expect(closureReads(closure, 'src/screens/Home.tsx')).toBe(false)
  })

  it('follows a path from the repository root in scripts and tests, not in the app or the functions', () => {
    const db = readClosure(tree(small), ['scripts/verify.mjs'])
    expect(db.files.has('tests/deno/settleDb.ts')).toBe(true)
    expect(db.files.has('tests/scoring.test.ts')).toBe(true)
    expect(db.files.has('tests/fixtures/golden.json')).toBe(true)
    expect(db.files.has('scripts/lib/helper.mjs')).toBe(true)
    expect(db.files.has('supabase/functions/_shared/billing.ts')).toBe(true)
    expect([...db.directories]).toEqual(['supabase/migrations'])
    // billing.ts names a test in a comment: that is not a file it reads.
    expect(db.files.has('tests/unrelated.test.ts')).toBe(false)
  })

  it('counts the target of an import that resolves to no file, so deleting it runs the job', () => {
    const db = readClosure(tree(small), ['scripts/verify.mjs'])
    expect([...db.missing]).toEqual(['supabase/functions/_shared/removed.ts'])
    expect(closureReads(db, 'supabase/functions/_shared/removed.ts')).toBe(true)
  })
})

describe('ci-changes: the jobs of a pull request (small tree)', () => {
  it.each([
    ['a document no code file names', ['docs/notes.md'], skip],
    ['documents only, of both kinds', ['docs/notes.md', 'docs/plan.html', 'CLAUDE.md'], skip],
    ['a document a test reads', ['docs/tested.md'], { ...skip, check: true }],
    ['a document a test reads, among others', ['docs/notes.md', 'docs/tested.md'], { ...skip, check: true }],
    ['a screen', ['src/screens/Home.tsx'], { ...skip, check: true }],
    ['a new file of the app', ['src/new.ts'], { ...skip, check: true }],
    ['an asset', ['public/logo.png'], { ...skip, check: true }],
    ['a migration', ['supabase/migrations/0002_new.sql'], { check: true, functions: false, db: true }],
    ['the Supabase configuration', ['supabase/config.toml'], { check: true, functions: false, db: true }],
    ['a function', ['supabase/functions/room/index.ts'], { check: true, functions: true, db: false }],
    ['a new function', ['supabase/functions/new/index.ts'], { check: true, functions: true, db: false }],
    ['app code a function imports', ['src/build.ts'], { check: true, functions: true, db: false }],
    ['app code a function imports through another file', ['src/data/pool/a.ts'], { check: true, functions: true, db: false }],
    ['a type a function imports', ['src/data/types.ts'], { check: true, functions: true, db: false }],
    ['data a function reads by glob', ['src/data/squads/two.json'], { check: true, functions: true, db: false }],
    ['a file a function names by a template', ['src/editions/v8.ts'], { check: true, functions: true, db: false }],
    ['shared function code a db suite runs', ['supabase/functions/_shared/billing.ts'], run],
    ['a Deno suite of db:verify', ['tests/deno/settleDb.ts'], run],
    ['the test the functions job runs', ['tests/room.test.ts'], { check: true, functions: true, db: false }],
    ['the test db:verify runs', ['tests/scoring.test.ts'], { check: true, functions: false, db: true }],
    ['a fixture of the test db:verify runs', ['tests/fixtures/golden.json'], { check: true, functions: false, db: true }],
    ['the db:verify script', ['scripts/verify.mjs'], { check: true, functions: false, db: true }],
    ['a module of the db:verify script', ['scripts/lib/helper.mjs'], { check: true, functions: false, db: true }],
    ['the functions check script', ['scripts/functions-check.mjs'], { check: true, functions: true, db: false }],
    ['the Deno lockfile', ['deno.lock'], run],
    ['the Vitest configuration', ['vitest.setup.ts'], run],
    ['a file deleted while a db suite still imports it', ['supabase/functions/_shared/removed.ts'], run],
    ['the workflow', [WORKFLOW], run],
    ['this script', ['scripts/ci-changes.mjs'], run],
    ['the dependencies', ['package-lock.json'], run],
    ['the Node version', ['.nvmrc'], run],
    ['the TypeScript configuration', ['tsconfig.app.json'], run],
    ['a document with the workflow', ['docs/notes.md', WORKFLOW], run],
    ['nothing', [], skip],
  ])('%s', (_name, files, expected) => {
    expect(decide(files)).toEqual(expected)
  })

  it('says why each job runs or is skipped', () => {
    expect(decideJobs(tree(small), ['docs/notes.md', 'supabase/migrations/0002_new.sql']).reasons).toEqual({
      check: 'supabase/migrations/0002_new.sql changed',
      functions: 'nothing the Edge Functions job reads changed',
      db: 'supabase/migrations/0002_new.sql changed',
    })
  })

  it('refuses to decide when the workflow names no file for a job', () => {
    const broken = { ...small, [WORKFLOW]: workflow('npm run functions:check', 'echo nothing') }
    expect(() => decide(['src/new.ts'], broken)).toThrow('no files found for the db job')
  })
})

describe('ci-changes: the jobs of a push to main (small tree)', () => {
  const push = (files: string[], passedRun?: number) => {
    const { jobs, reasons } = decidePush(tree(small), files, passedRun)
    return { ...jobs, reason: reasons.check }
  }

  it('skips check when a check job already passed on the same tree, and decides the others by the files', () => {
    expect(push(['src/screens/Home.tsx'], 91)).toEqual({ ...skip, reason: 'the check job of run 91 passed on this same tree' })
    expect(push(['supabase/migrations/0002_new.sql'], 91)).toMatchObject({ check: false, functions: false, db: true })
    expect(push(['src/build.ts'], 91)).toMatchObject({ check: false, functions: true, db: false })
    // The workflow runs every job in a pull request; the tree with the new workflow passed check there.
    expect(push([WORKFLOW], 91)).toMatchObject({ check: false, functions: true, db: true })
  })

  it('runs check when a changed file needs it and this tree has no valid mark', () => {
    expect(push(['src/screens/Home.tsx'])).toEqual({ ...skip, check: true, reason: 'src/screens/Home.tsx changed; no valid check mark for this tree' })
  })

  it('keeps check skipped when the commit changed only documents no code file names', () => {
    expect(push(['docs/notes.md'])).toEqual({ ...skip, reason: 'only documents that no code file names changed' })
  })
})

describe('ci-changes: this repository', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean)
  const repo = repoIndex(new Set(tracked), (path: string) => {
    try {
      return readFileSync(resolve(root, path), 'utf8')
    } catch {
      return ''
    }
  })
  const decideHere = (files: string[]) => decideJobs(repo, files).jobs

  it('finds what the functions job and db:verify run in the workflow', () => {
    const roots = workflowJobRoots(repo)
    expect(roots.functions).toEqual(expect.arrayContaining([
      'scripts/functions-check.mjs', 'tests/multiplayer-room-behavior.test.ts', 'tests/mp-standings-compare-diagnostic.test.ts',
    ]))
    expect(roots.db).toEqual(expect.arrayContaining(['scripts/verify-migrations.mjs']))
  })

  it.each([
    ['documents only', ['docs/woovi-rollout.md', 'TESTING.md'], skip],
    ['the app only', ['src/screens/ANewScreen.tsx'], { ...skip, check: true }],
    ['a migration only', ['supabase/migrations/9999_example.sql'], { check: true, functions: false, db: true }],
    ['a function only', ['supabase/functions/a-new-function/index.ts'], { check: true, functions: true, db: false }],
    ['the admin function exercised by db:verify', ['supabase/functions/admin-members/index.ts'], run],
    ['a document a test reads', ['AGENTS.md'], { ...skip, check: true }],
    // src/clientBuild.ts is read by db:verify too since tests/deno/mpRoomTicketClaimsDb.ts imports
    // mpCore/roomTicket.ts (-> protocol.ts -> clientBuild.ts).
    ['app code the Edge Functions import', ['src/multiplayerLiveDraftStars.ts'], { check: true, functions: true, db: false }],
    // The nightly standings compare: its entry point runs under Deno in a test of the functions
    // job, and db:verify runs it against the database (tests/deno/mpSettlementDb.ts).
    ['a script a test of the functions job runs under Deno', ['scripts/mp-refactor/standings-compare-diagnostic.ts'], run],
    ['the stand-in module of that test', ['tests/mpStandingsCompareFixture.ts'], { check: true, functions: true, db: false }],
    ['the workflow', [WORKFLOW], run],
  ])('%s', (_name, files, expected) => {
    expect(decideHere(files)).toEqual(expected)
  })

  // A test that runs a real entry point under Deno skips those cases where there is no Deno (the
  // check job). It must be in the step of the functions job, where a missing Deno fails the run.
  it('runs in the functions job, with REQUIRE_DENO, every test that skips cases without Deno', () => {
    const guard = ['process.env.REQUIRE_DENO', "=== '1'"].join(' ')
    const guarded = tracked.filter((path) => /^tests\/[^/]+\.test\.tsx?$/.test(path) && repo.read(path).includes(guard))
    expect(guarded).toEqual(expect.arrayContaining([
      'tests/daily-challenge-submit-behavior.test.ts', 'tests/mp-standings-compare-diagnostic.test.ts', 'tests/multiplayer-room-behavior.test.ts',
    ]))
    const steps = workflowJobs().functions.split(/^ {6}- /m).slice(1).map((step) => step.replace(/^\s*#.*$/gm, ''))
    const step = steps.find((candidate) => candidate.startsWith('run: npx vitest run '))
    expect(step).toMatch(/^run: npx vitest run [^\n]+\n {8}env:\n {10}REQUIRE_DENO: '1'\n/)
    const files = step?.split('\n')[0].split(' ').slice(4) ?? []
    expect([...files].sort()).toEqual([...guarded].sort())
    expect(step).not.toMatch(/^(?: {8})?(?:if|continue-on-error):/m)
  })

  it('runs db for the function code and the suites db:verify runs against the database', () => {
    const db = readClosure(repo, [...workflowJobRoots(repo).db])
    const suites = [...readFileSync(resolve(root, 'scripts/verify-migrations.mjs'), 'utf8').matchAll(/'(tests\/[\w./-]+\.ts)'/g)].map((match) => match[1])
    expect(suites.length).toBeGreaterThan(1)
    for (const suite of suites) expect(db.files.has(suite), suite).toBe(true)
    // db:verify type checks tests/deno/*Db.ts once and runs its suites with --no-check, so a suite
    // with another name would run without a type check.
    for (const suite of suites.filter((path) => path.startsWith('tests/deno/'))) expect(suite).toMatch(/^tests\/deno\/\w+Db\.ts$/)
    const shared = [...db.files].filter((path) => path.startsWith('supabase/functions/_shared/'))
    expect(shared.length).toBeGreaterThan(0)
    expect(decideHere([shared[0]])).toEqual(run)
    expect(closureReads(db, 'supabase/tests/smoke.sql')).toBe(true)
    expect(closureReads(db, 'supabase/migrations/9999_example.sql')).toBe(true)
  })

  const workflowJobs = () => {
    const jobsText = readFileSync(resolve(root, WORKFLOW), 'utf8').split(/^jobs:\s*$/m)[1]
    const headers = [...jobsText.matchAll(/^ {2}([\w-]+):\s*$/gm)]
    return Object.fromEntries(headers.map((header, index) => [header[1], jobsText.slice(header.index, headers[index + 1]?.index ?? jobsText.length)]))
  }

  // The jobs that run when the decision says check: the `check` job itself only gathers their results.
  const CHECK_PARTS = ['test', 'lint', 'types', 'build']
  // Each step from the first `- ` to the next, without the comments above it.
  const stepsOf = (job: string) => job.split(/^ {6}- /m).slice(1).map((step) => step.replace(/^\s*#.*$/gm, ''))

  it('wires the three jobs to the decision with a job-level `if`, so a skipped job still reports', () => {
    const jobs = workflowJobs()
    expect(Object.keys(jobs)).toEqual(['changes', ...CHECK_PARTS, ...JOBS, 'mutation', 'ci-metrics'])
    expect(jobs.changes).not.toMatch(/^ {4}(?:if|needs):/m)
    expect(jobs.changes).toContain('fetch-depth: 2')
    expect(jobs.changes).toContain('node scripts/ci-changes.mjs')
    // db:verify looks for the pull request a contract marker cites in the history of the base.
    expect(jobs.db).toContain('fetch-depth: 0')
    for (const job of JOBS) expect(jobs.changes).toContain(`      ${job}: \${{ steps.decide.outputs.${job} }}`)
    for (const job of ['functions', 'db']) {
      expect(jobs[job]).toContain(`    name: ${job}\n    needs: changes\n    if: needs.changes.outputs.${job} == 'true'\n`)
    }
    for (const job of CHECK_PARTS) expect(jobs[job]).toMatch(/^ {4}needs: changes\n {4}if: needs\.changes\.outputs\.check == 'true'\n/m)
    // Every job on the check decision feeds the check job, so its name keeps meaning all of them.
    const onCheck = Object.keys(jobs).filter((job) => jobs[job].includes("    if: needs.changes.outputs.check == 'true'\n"))
    expect(onCheck).toEqual(CHECK_PARTS)
    // A failed changes job leaves every part skipped: check still runs then, and fails, since a
    // skipped required check does not block the merge.
    expect(jobs.check).toContain(
      `    name: check\n    needs: [changes, ${CHECK_PARTS.join(', ')}]\n` +
        `    if: \${{ !cancelled() && (needs.changes.result != 'success' || needs.changes.outputs.check == 'true') }}\n`)
  })

  it('passes the check job only when changes and every job it gathers passed', () => {
    const gathered = ['changes', ...CHECK_PARTS]
    expect(REQUIRED).toEqual(gathered)
    const steps = stepsOf(workflowJobs().check)
    expect(steps).toHaveLength(2)
    expect(steps[0]).toMatch(/^uses: actions\/checkout@[0-9a-f]{40} /)
    expect(steps[0]).toContain('          sparse-checkout: scripts/ci-check.mjs\n')
    expect(steps[1].trimEnd()).toBe('run: node scripts/ci-check.mjs\n        env:\n          NEEDS: ${{ toJSON(needs) }}')

    type Needs = Record<string, { result?: string }>
    const passed: Needs = Object.fromEntries(gathered.map((job) => [job, { result: 'success' }]))
    expect(decideCheck(passed)).toEqual({ passed: true, results: gathered.map((job) => ({ job, result: 'success' })) })
    // What check sees when changes failed: the parts never ran.
    expect(decideCheck({ changes: { result: 'failure' }, ...Object.fromEntries(CHECK_PARTS.map((job) => [job, { result: 'skipped' }])) }).passed).toBe(false)
    for (const job of gathered) {
      for (const result of ['failure', 'cancelled', 'skipped', '', 'Success']) expect(decideCheck({ ...passed, [job]: { result } }).passed, `${job} ${result}`).toBe(false)
      const others = Object.fromEntries(Object.entries(passed).filter(([name]) => name !== job))
      for (const needs of [others, { ...passed, [job]: {} }]) {
        const decision = decideCheck(needs)
        expect(decision.passed, `${job} missing`).toBe(false)
        expect(decision.results).toContainEqual({ job, result: 'missing' })
      }
    }
    for (const needs of [null, undefined, [], 'success', {}]) expect(decideCheck(needs).passed).toBe(false)
  })

  it('exits with the decision of the check job, and fails without a readable NEEDS', () => {
    const outcome = (needs?: string) => spawnSync(process.execPath, [resolve(root, 'scripts/ci-check.mjs')], {
      encoding: 'utf8', env: { PATH: process.env.PATH, ...(needs !== undefined && { NEEDS: needs }) },
    })
    const passed = Object.fromEntries(REQUIRED.map((job) => [job, { result: 'success', outputs: {} }]))
    expect(outcome(JSON.stringify(passed))).toMatchObject({ status: 0, stdout: 'changes: success\ntest: success\nlint: success\ntypes: success\nbuild: success\n' })
    const skipped = outcome(JSON.stringify({ ...passed, lint: { result: 'skipped' } }))
    expect(skipped.status).toBe(1)
    expect(skipped.stdout).toContain('lint: skipped\n')
    for (const needs of [undefined, '', '{', 'null']) expect(outcome(needs).status, String(needs)).toBe(1)
  })

  it('runs lint, types, every test shard and the build whenever check runs', () => {
    const jobs = workflowJobs()
    const unconditional = (job: string, texts: string[]) => {
      const steps = stepsOf(jobs[job])
      const stepWith = (text: string) => steps.findIndex((step) => step.includes(text))
      for (const text of texts) {
        expect(stepWith(text), `${job}: ${text}`).toBeGreaterThanOrEqual(0)
        expect(steps[stepWith(text)], text).not.toMatch(/^(?: {8})?(?:if|continue-on-error):/m)
      }
      return stepWith
    }
    unconditional('lint', ['run: npm run lint'])
    unconditional('types', ['run: npx tsc -b'])
    unconditional('build', ['run: npm run build'])
    const testStep = unconditional('test', ['npx cap sync android', 'run: npx vitest run --shard=${{ matrix.shard }}/4'])
    expect(testStep('npx cap sync android')).toBeLessThan(testStep('run: npx vitest run'))
    // One shard per index of the count the step passes to Vitest, none cancelled by another's failure.
    expect(jobs.test).toContain('      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4]\n')
    expect(jobs.test).not.toMatch(/^ {4,}(?:exclude|include):|^ {4}continue-on-error:/m)
    // Only the two steps of the metrics may fail without failing the job.
    expect(stepsOf(jobs.test).filter((step) => step.includes('continue-on-error')).map((step) => step.match(/(?:run|uses): (.*)/)?.[1]))
      .toEqual(['node scripts/ci-metrics.mjs rerun', './.github/actions/ci-metrics'])
  })

  it('type-checks once per run: the types job runs tsc, the build skips the one in build:graph', () => {
    const text = readFileSync(resolve(root, WORKFLOW), 'utf8')
    expect(text.match(/tsc -b/g)).toEqual(['tsc -b'])
    const { scripts } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
    expect(scripts['build:graph']).toContain(' && node scripts/build-typecheck.mjs && vite build && ')
    expect(scripts['build:graph']).not.toMatch(/\btsc\b/)
    const [build] = stepsOf(workflowJobs().build).filter((step) => step.includes('run: npm run build'))
    expect(build).toMatch(/^ {8}env:\n(?: {10}\S.*\n)* {10}CI_TYPES_CHECKED: '1'\n/m)
  })

  it('restores the npm, ESLint and Knip caches in the check jobs, and saves them only from the lint job', () => {
    const jobs = workflowJobs()
    for (const job of CHECK_PARTS) {
      const steps = stepsOf(jobs[job])
      const restore = steps.findIndex((step) => step.startsWith('id: npm-cache\n') && step.includes('actions/cache/restore@'))
      expect(restore, job).toBeGreaterThanOrEqual(0)
      expect(steps[restore]).toContain("path: ~/.npm\n          key: npm-v1-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('package-lock.json') }}\n")
      expect(restore, job).toBeLessThan(steps.findIndex((step) => step.startsWith('run: npm ci ')))
      if (job !== 'lint') expect(jobs[job], job).not.toContain('actions/cache/save@')
    }
    const lint = stepsOf(jobs.lint)
    const at = (text: string) => lint.findIndex((step) => step.includes(text))
    // npm ci empties node_modules, so the ESLint cache is restored after it, and lint reads the same path.
    expect(at('id: eslint-cache')).toBeGreaterThan(at('run: npm ci '))
    expect(lint[at('id: eslint-cache')]).toContain('path: node_modules/.cache/eslint\n')
    // The lint script turns the cache on at that path; the step only adds what a fresh checkout needs.
    const { scripts } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
    expect(scripts.lint).toBe('eslint . --max-warnings 0 --cache --cache-location node_modules/.cache/eslint/')
    expect(lint[at('run: npm run lint')]).toBe(
      'run: npm run lint -- --cache-strategy content --format ./scripts/eslint-ci-formatter.mjs\n' +
        '        env:\n          CI_METRICS_DIR: ${{ runner.temp }}/ci-metrics\n        id: eslint\n\n')
    expect(at('actions/cache/save@')).toBeGreaterThan(at('run: npm run lint'))
    // The same for the Knip cache of the dead code check, at the path scripts/dead-code.mjs gives Knip.
    expect(at('id: knip-cache')).toBeGreaterThan(at('run: npm ci '))
    expect(lint[at('id: knip-cache')]).toContain('path: node_modules/.cache/knip\n')
    expect(at('npm run dead-code -- --base')).toBeGreaterThan(at('id: knip-cache'))
    expect(readFileSync(resolve(root, 'scripts/dead-code.mjs'), 'utf8')).toContain("'--cache', '--cache-location', 'node_modules/.cache/knip'")
    expect(scripts['dead-code']).toBe('node scripts/dead-code.mjs')
  })

  // Measured on this suite: the 2 CPUs of the x64 runner are the 2 threads of one core, and a second
  // worker there doubles the time of each test for no gain; the arm64 runner has 2 cores.
  it('runs the suite in 2 workers on the runner that has 2 cores, and the changes job on the 1-CPU runner', () => {
    const { changes, test } = workflowJobs()
    expect(test).toContain('    runs-on: ubuntu-24.04-arm\n')
    expect(test).toMatch(/run: npx vitest run --shard=\$\{\{ matrix\.shard \}\}\/4\n {8}env:\n {10}VITEST_MAX_WORKERS: 2\n/)
    expect(changes).toContain('    runs-on: ubuntu-slim\n')
  })

  it('gives each commit of main its own run, without exporting a token to the changes script', () => {
    const text = readFileSync(resolve(root, WORKFLOW), 'utf8')
    expect(text).toContain("  group: ${{ github.event_name == 'workflow_dispatch' && format('ci-dispatch-{0}', github.run_id) || format('ci-{0}', github.event.pull_request.number || github.sha) }}\n")
    expect(text).toContain("  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\n")
    const { changes } = workflowJobs()
    expect(text).toMatch(/^permissions:\n {2}contents: read$/m)
    expect(text).not.toMatch(/pull_request_target|GITHUB_TOKEN:|secrets\.|: write$/m)
    expect(changes).toContain('node scripts/ci-changes.mjs --range HEAD^1 HEAD')
    expect(changes).toContain('"check=true" "functions=true" "db=true"')
  })

  // A manual run re-runs CI on a branch without a new commit. It must run every job, in a
  // concurrency group no pull request or push shares, and never write the Deno cache.
  it('takes a manual run that runs every job, apart from the runs of pull requests and main', () => {
    const text = readFileSync(resolve(root, WORKFLOW), 'utf8')
    const on = text.split(/^on:\s*$/m)[1].split(/^\S/m)[0].replace(/^\s*#.*$/gm, '')
    expect(on.match(/^ {2}\S+:/gm)).toEqual(['  pull_request:', '  push:', '  workflow_dispatch:'])
    expect(on).toMatch(/\n {2}workflow_dispatch:\n {4}inputs:\n {6}mutation:\n {8}description: .*\n {8}type: boolean\n {8}default: false\s*$/)
    // The mutation job is the only one that reads the input, and a pull request or a push never runs it.
    expect(text.match(/inputs\.\w+/g)).toEqual(['inputs.mutation'])
    expect(workflowJobs().mutation).toContain("\n    if: github.event_name == 'workflow_dispatch' && inputs.mutation\n")
    expect(text.match(/^ {4}needs: .*mutation.*$/gm)).toEqual(['    needs: [changes, test, lint, types, build, check, functions, db, mutation]'])
    expect(text).toMatch(/^name: CI$/m)
    // Only a push reads a range; every other event, a manual run included, asks the script, which
    // runs every job when the event is not a pull request (see "on a checkout" below).
    const { changes } = workflowJobs()
    expect(changes).toContain('if [[ "$GITHUB_EVENT_NAME" != push ]]; then\n            node scripts/ci-changes.mjs\n')
    // Each concurrency group of a manual run is its own run id: never a PR number or a commit of main.
    expect(text).toContain("github.event_name == 'workflow_dispatch' && format('ci-dispatch-{0}', github.run_id)")
    const saves = text.split('\n').flatMap((line, i, lines) => (lines[i + 1]?.includes('actions/cache/save@') ? [line] : []))
    // Two for the Deno modules of functions and db, three for npm, ESLint and Knip in lint.
    expect(saves).toHaveLength(5)
    for (const line of saves) expect(line).toMatch(/^ {6}- if: github\.event_name == 'push' && /)
  })
})

// The script as CI runs it: on the shallow checkout of a pull request's merge commit, and on the
// shallow checkout of a commit pushed to main, with GitHub answered by a local server.
describe('ci-changes: on a checkout, as the `changes` job runs it', () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

  function origin() {
    const dir = mkdtempSync(join(tmpdir(), 'ci-changes-'))
    dirs.push(dir)
    for (const [path, text] of Object.entries(small)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
    cpSync(resolve(root, 'scripts/ci-changes.mjs'), join(dir, 'scripts/ci-changes.mjs'))
    git(dir, 'init', '--quiet', '--initial-branch=main')
    git(dir, 'add', '-A')
    git(dir, 'commit', '--quiet', '-m', 'base')
    return dir
  }

  // What actions/checkout leaves for a pull request with `fetch-depth: 2`: the merge of the head
  // into the base, two commits deep.
  function pullRequestCheckout(source: string, name: string, change: (dir: string) => void, baseMoves = false) {
    git(source, 'checkout', '--quiet', '-b', name, 'main')
    change(source)
    git(source, 'add', '-A')
    git(source, 'commit', '--quiet', '-m', name)
    git(source, 'checkout', '--quiet', 'main')
    if (baseMoves) {
      // The base got a migration after the branch was cut: it is not a change of the pull request.
      writeFileSync(join(source, 'supabase/migrations/0002_base.sql'), '')
      git(source, 'add', '-A')
      git(source, 'commit', '--quiet', '-m', 'base moves')
    }
    git(source, 'checkout', '--quiet', '-b', `merge-${name}`, 'main')
    git(source, 'merge', '--quiet', '--no-ff', '-m', `Merge ${name} into main`, name)
    git(source, 'checkout', '--quiet', 'main')
    const checkout = mkdtempSync(join(tmpdir(), 'ci-changes-pr-'))
    dirs.push(checkout)
    git(tmpdir(), 'clone', '--quiet', '--depth', '2', '--branch', `merge-${name}`, `file://${source}`, checkout)
    return checkout
  }

  function runScript(cwd: string, event: string | undefined) {
    const output = join(cwd, 'github-output.txt')
    const summary = join(cwd, 'github-summary.txt')
    writeFileSync(output, '')
    writeFileSync(summary, '')
    const env: Record<string, string | undefined> = { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GITHUB_EVENT_NAME: event }
    if (event === undefined) delete env.GITHUB_EVENT_NAME
    const result = spawnSync(process.execPath, [join(cwd, 'scripts/ci-changes.mjs')], { cwd, env, encoding: 'utf8' })
    return { status: result.status, stdout: result.stdout, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') }
  }
  const outputs = (jobs: typeof run) => JOBS.map((job) => `${job}=${jobs[job]}\n`).join('')

  it.each([
    ['documents only', 'docs', (dir: string) => writeFileSync(join(dir, 'docs/notes.md'), 'more'), skip],
    ['the app only', 'app', (dir: string) => writeFileSync(join(dir, 'src/screens/Home.tsx'), '// changed'), { ...skip, check: true }],
    ['a migration only', 'migration', (dir: string) => writeFileSync(join(dir, 'supabase/migrations/0003_new.sql'), ''), { check: true, functions: false, db: true }],
    ['a function only', 'function', (dir: string) => writeFileSync(join(dir, 'supabase/functions/room/index.ts'), '// changed'), { check: true, functions: true, db: false }],
    ['a file moved from the app into docs/', 'move', (dir: string) => execFileSync('git', ['mv', 'src/data/types.ts', 'docs/types.md'], { cwd: dir }), { check: true, functions: true, db: false }],
  ])('a pull request with %s', (_name, branch, change, expected) => {
    const result = runScript(pullRequestCheckout(origin(), branch, change), 'pull_request')
    expect(result.status).toBe(0)
    expect(result.output).toBe(outputs(expected))
    expect(result.summary.trim().split('\n')).toHaveLength(3)
  })

  it('leaves out what the base branch changed after the pull request was cut', () => {
    const checkout = pullRequestCheckout(origin(), 'docs', (dir) => writeFileSync(join(dir, 'docs/notes.md'), 'more'), true)
    expect(runScript(checkout, 'pull_request').output).toBe(outputs(skip))
  })

  it('runs every job on an event that is neither a pull request nor a push', () => {
    const result = runScript(origin(), 'workflow_dispatch')
    expect(result.status).toBe(0)
    expect(result.output).toBe(outputs(run))
    expect(result.stdout).toContain('check: run (a workflow_dispatch run is not a pull request)')
  })

  it('runs every job, with a warning, when the checkout is not a merge commit', () => {
    const result = runScript(origin(), 'pull_request')
    expect(result.status).toBe(0)
    expect(result.output).toBe(outputs(run))
    expect(result.stdout).toContain('::warning title=ci-changes::could not read the changes, running every job: HEAD has 0 parent(s)')
  })

  it('runs every job, with a warning, outside a git checkout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-changes-nogit-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'scripts'))
    cpSync(resolve(root, 'scripts/ci-changes.mjs'), join(dir, 'scripts/ci-changes.mjs'))
    const result = runScript(dir, 'pull_request')
    expect(result.status).toBe(0)
    expect(result.output).toBe(outputs(run))
    expect(result.stdout).toContain('::warning title=ci-changes::')
  })
  // --- a push to main ---------------------------------------------------------------------------

  // What actions/checkout leaves for a push with `fetch-depth: 2`: the pushed commit and its parent.
  function pushCheckout(source: string, subject: string, change: (dir: string) => void) {
    const before = git(source, 'rev-parse', 'HEAD').trim()
    change(source)
    git(source, 'add', '-A')
    git(source, 'commit', '--quiet', '-m', subject)
    const checkout = mkdtempSync(join(tmpdir(), 'ci-changes-push-'))
    dirs.push(checkout)
    git(tmpdir(), 'clone', '--quiet', '--depth', '2', '--branch', 'main', `file://${source}`, checkout)
    return { checkout, before, sha: git(checkout, 'rev-parse', 'HEAD').trim(), tree: git(checkout, 'rev-parse', 'HEAD^{tree}').trim() }
  }
  const touchApp = (dir: string) => writeFileSync(join(dir, 'src/screens/Home.tsx'), '// changed')

  type Answer = { status?: number; body: unknown }
  // GitHub, as far as the script asks: `answer` gets the path after /repos/owner/repo/.
  async function withGitHub<T>(answer: (path: string) => Answer, scenario: (api: { url: string; requests: Array<{ path: string; authorization?: string }> }) => Promise<T>) {
    const requests: Array<{ path: string; authorization?: string }> = []
    const server = createServer((request, response) => {
      const path = (request.url ?? '').replace('/repos/owner/repo/', '')
      requests.push({ path, authorization: request.headers.authorization })
      const { status = 200, body } = answer(path)
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    try {
      return await scenario({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests })
    } finally {
      await new Promise((done) => server.close(done))
    }
  }

  // The server above lives in this process, so the script cannot run with spawnSync.
  function runPush(cwd: string, before: string, apiUrl: string | undefined) {
    const output = join(cwd, 'github-output.txt')
    const eventPath = join(cwd, 'github-event.json')
    writeFileSync(output, '')
    writeFileSync(eventPath, JSON.stringify({ before }))
    const env: Record<string, string | undefined> = {
      ...process.env,
      GITHUB_OUTPUT: output,
      GITHUB_EVENT_NAME: 'push',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: 'owner/repo',
      GITHUB_TOKEN: 'token-of-the-run',
      GITHUB_API_URL: apiUrl,
    }
    delete env.GITHUB_STEP_SUMMARY
    if (apiUrl === undefined) delete env.GITHUB_API_URL
    return new Promise<{ status: number | null; stdout: string; output: string }>((done, fail) => {
      const child = spawn(process.execPath, [join(cwd, 'scripts/ci-changes.mjs')], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] })
      let stdout = ''
      child.stdout.on('data', (chunk) => (stdout += chunk))
      child.on('error', fail)
      child.on('close', (status) => done({ status, stdout, output: readFileSync(output, 'utf8') }))
    })
  }

  const mark = (overrides: Record<string, unknown> = {}) => ({ expired: false, workflow_run: { id: 91, repository_id: 1, head_repository_id: 1 }, ...overrides })
  const noMark = (path: string): Answer => (path.startsWith('actions/artifacts?') ? { body: { artifacts: [] } } : { status: 404, body: {} })

  it('skips check on a push whose tree a check job already passed, asking for the mark of that tree', async () => {
    const pushed = pushCheckout(origin(), 'A screen (#7)', touchApp)
    await withGitHub(
      (path) => (path.startsWith('actions/artifacts') ? { body: { artifacts: [mark()] } } : { status: 500, body: {} }),
      async (api) => {
        const result = await runPush(pushed.checkout, pushed.before, api.url)
        expect(result.status).toBe(0)
        expect(result.output).toBe(outputs(skip))
        expect(result.stdout).toContain('check: skip (the check job of run 91 passed on this same tree)')
        expect(api.requests).toEqual([{ path: `actions/artifacts?name=${passedMarkName(pushed.tree)}&per_page=100`, authorization: 'Bearer token-of-the-run' }])
      },
    )
  })

  it('writes that same mark name from the check job, with the file to upload', () => {
    const pushed = pushCheckout(origin(), 'A screen (#7)', touchApp)
    const output = join(pushed.checkout, 'github-output.txt')
    writeFileSync(output, '')
    const temp = mkdtempSync(join(tmpdir(), 'ci-changes-temp-'))
    dirs.push(temp)
    const result = spawnSync(process.execPath, [join(pushed.checkout, 'scripts/ci-changes.mjs'), '--passed'], {
      cwd: pushed.checkout,
      env: { ...process.env, GITHUB_OUTPUT: output, RUNNER_TEMP: temp, GITHUB_SHA: pushed.sha, GITHUB_RUN_ID: '91' },
      encoding: 'utf8',
    })
    expect(result.status).toBe(0)
    expect(readFileSync(output, 'utf8')).toBe(`name=check-passed-${pushed.tree}\npath=${join(temp, 'check-passed.json')}\n`)
    expect(JSON.parse(readFileSync(join(temp, 'check-passed.json'), 'utf8'))).toEqual({ tree: pushed.tree, commit: pushed.sha, run: '91' })
    expect(passedMarkName(pushed.tree)).toBe(`check-passed-${pushed.tree}`)
  })

  it.each([
    ['an expired mark', mark({ expired: true })],
    ['a mark written by the run of a fork', mark({ workflow_run: { id: 91, repository_id: 1, head_repository_id: 2 } })],
    ['a mark with no run', mark({ workflow_run: null })],
  ])('ignores %s and runs check', async (_name, artifact) => {
    const pushed = pushCheckout(origin(), 'A screen (#7)', touchApp)
    await withGitHub(
      (path) => (path.startsWith('actions/artifacts?') ? { body: { artifacts: [artifact] } } : { status: 404, body: {} }),
      async (api) => {
        const result = await runPush(pushed.checkout, pushed.before, api.url)
        expect(result.output).toBe(outputs({ ...skip, check: true }))
        expect(result.stdout).toContain('check: run (src/screens/Home.tsx changed; no valid check mark for this tree)')
      },
    )
  })

  it('runs the full check for a squash on advanced main when only the old PR tree passed', async () => {
    const source = origin()
    const tested = pullRequestCheckout(source, 'screen', touchApp)
    const testedTree = git(tested, 'rev-parse', 'HEAD^{tree}').trim()
    expect(testedTree).toBe(git(source, 'rev-parse', 'screen^{tree}').trim())

    writeFileSync(join(source, 'src/build.ts'), '// main advanced after the PR check')
    git(source, 'add', '-A')
    git(source, 'commit', '--quiet', '-m', 'advance main')
    const pushed = pushCheckout(source, 'A screen (#7)', (dir) => git(dir, 'merge', '--quiet', '--squash', 'screen'))
    expect(pushed.tree).not.toBe(testedTree)

    const oldMark = `check-passed-${testedTree}`
    await withGitHub(
      (path) => {
        if (path.startsWith('actions/artifacts?')) {
          const name = new URLSearchParams(path.split('?')[1]).get('name')
          return { body: { artifacts: name === oldMark ? [mark({ name: oldMark })] : [] } }
        }
        return { body: [{ number: 7, merged_at: '2026-11-24T12:00:00Z', merge_commit_sha: pushed.sha }] }
      },
      async (api) => {
        const result = await runPush(pushed.checkout, pushed.before, api.url)
        expect(result.status).toBe(0)
        expect(result.stdout).toContain('check: run (')
        expect(result.output).toBe(outputs({ ...skip, check: true }))
        expect(api.requests.map((request) => request.path)).toEqual([`actions/artifacts?name=check-passed-${pushed.tree}&per_page=100`])
      },
    )
  })

  it('runs functions and db by the files of the pushed commit, alongside the full check', async () => {
    const pushed = pushCheckout(origin(), 'A migration and a function (#8)', (dir) => {
      writeFileSync(join(dir, 'supabase/migrations/0003_new.sql'), '')
      writeFileSync(join(dir, 'supabase/functions/room/index.ts'), '// changed')
    })
    await withGitHub(noMark, async (api) => {
      expect((await runPush(pushed.checkout, pushed.before, api.url)).output).toBe(outputs(run))
    })
  })

  it('runs check for a direct push without a mark', async () => {
    const pushed = pushCheckout(origin(), 'A screen', touchApp)
    await withGitHub(noMark, async (api) => {
      const result = await runPush(pushed.checkout, pushed.before, api.url)
      expect(result.output).toBe(outputs({ ...skip, check: true }))
      expect(result.stdout).toContain('check: run (src/screens/Home.tsx changed; no valid check mark for this tree)')
    })
  })

  it('asks GitHub nothing when the pushed commit changed only documents', async () => {
    const pushed = pushCheckout(origin(), 'Notes (#9)', (dir) => writeFileSync(join(dir, 'docs/notes.md'), 'more'))
    await withGitHub(noMark, async (api) => {
      expect((await runPush(pushed.checkout, pushed.before, api.url)).output).toBe(outputs(skip))
      expect(api.requests).toEqual([])
    })
  })

  it('runs every job, whole, with a warning, when GitHub does not answer', async () => {
    const pushed = pushCheckout(origin(), 'A screen (#7)', touchApp)
    await withGitHub(
      () => ({ status: 403, body: { message: 'Resource not accessible by integration' } }),
      async (api) => {
        const result = await runPush(pushed.checkout, pushed.before, api.url)
        expect(result.status).toBe(0)
        expect(result.output).toBe(outputs(run))
        expect(result.stdout).toContain('::warning title=ci-changes::could not read the changes, running every job: GitHub answered 403 to actions/artifacts')
      },
    )
  })

  it('runs every job, whole, when the push brought more than the commit on top of main', async () => {
    const source = origin()
    writeFileSync(join(source, 'supabase/migrations/0002_first.sql'), '')
    git(source, 'add', '-A')
    git(source, 'commit', '--quiet', '-m', 'the first of two commits')
    const pushed = pushCheckout(source, 'the second of two commits', touchApp)
    const beforeBoth = git(source, 'rev-parse', 'HEAD~2').trim()
    await withGitHub(noMark, async (api) => {
      const result = await runPush(pushed.checkout, beforeBoth, api.url)
      expect(result.output).toBe(outputs(run))
      expect(result.stdout).toContain(`running every job: the push is not one commit on top of ${beforeBoth}`)
      expect(api.requests).toEqual([])
    })
  })
})
