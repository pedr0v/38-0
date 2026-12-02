#!/usr/bin/env node
// Which CI jobs a run needs. The `changes` job of .github/workflows/ci.yml runs this before
// anything is installed, so it uses Node only.
//
//   node scripts/ci-changes.mjs                      in CI: reads the event, writes the job outputs
//   node scripts/ci-changes.mjs --range origin/main  locally: the jobs a branch would run
//   node scripts/ci-changes.mjs --files a.ts b.sql   locally: the jobs a list of files would run
//   node scripts/ci-changes.mjs --push               locally: the jobs HEAD would run as a push to main
//                                                    (GITHUB_REPOSITORY and GITHUB_TOKEN set)
//   node scripts/ci-changes.mjs --passed             in the check job: the mark of the tree it tested
//
// Rules of a pull request, from the files it changed:
//   check      every change except documents (*.md, docs/**) that no code file names.
//   functions  supabase/functions/**, deno.json, deno.lock, tests/deno/**, and every file the job
//              reads: the import graph of the Edge Function entrypoints and of the tests the job runs.
//   db         supabase/** outside supabase/functions/**, deno.lock, and every file db:verify reads:
//              the import graph of scripts/verify-migrations.mjs and of the suites it runs.
//   all three  the workflow, this script, package.json, package-lock.json, .nvmrc, tsconfig*.json.
// The files a job reads are found in the tree, not listed here: a new import or a new step in the
// workflow is followed without touching this script.
//
// A push to main follows the same file rules, with one additional way to skip check: a valid
// `check-passed-<tree>` artifact for the exact tree of the push. A check job leaves this mark
// only after passing the suite. A squash onto a newer base can have a different tree than the
// PR tested; without an exact mark, run the full check (including lint and tests).
// Anything this script cannot decide runs every job.
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** @type {Array<'check' | 'functions' | 'db'>} */
export const JOBS = ['check', 'functions', 'db']
export const WORKFLOW = '.github/workflows/ci.yml'
export const SELF = 'scripts/ci-changes.mjs'
// This script and its test name documents as examples; that must not count as "code reads it".
const DOCUMENT_REFERENCE_IGNORED = new Set([SELF, 'tests/ci-changes.test.ts'])
// The files of the public repository's tree kept in scripts/public-snapshot/ (copies of this repo's
// tests among them) read the public tree, not this one.
const isDocumentReferenceIgnored = (file) => DOCUMENT_REFERENCE_IGNORED.has(file) || file.startsWith('scripts/public-snapshot/')

const CODE = /\.(?:ts|tsx|mts|mjs|cjs|js)$/
const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '.mts', '.mjs', '.cjs', '.js', '.json', '/index.ts', '/index.tsx', '/index.mjs', '/index.js']
const EVERY_JOB = [/^\.github\//, /^package(?:-lock)?\.json$/, /^\.nvmrc$/, /^tsconfig[^/]*\.json$/, new RegExp(`^${SELF.replace('.', '\\.')}$`)]
const FUNCTIONS_PATHS = [/^supabase\/functions\//, /^deno\.(?:json|jsonc|lock)$/, /^tests\/deno\//]
const DB_PATHS = [/^supabase\/(?!functions\/)/, /^deno\.lock$/]
// Both jobs run Vitest on one file, so its configuration is theirs too.
const SHARED_ROOTS = ['vitest.config.ts']
// A quoted run of path characters: an import specifier, a path handed to fs, a glob, the fixed
// start of a template. A path from
// the repository root (`'supabase/migrations'`) is followed in scripts and tests, which read files;
// the app and the Edge Functions reach other files only by a relative import.
const IMPORTS_ONLY = /^(?:src|supabase\/functions)\//
const QUOTED_PATH = /['"`]([\w.@*/-]+)(['"`]|\$\{)/g
const WORKFLOW_PATH = /(?<![\w./-])((?:[\w.-]+\/)+[\w.-]+\.\w+)/g

export const isDocument = (path) => path.endsWith('.md') || path.startsWith('docs/')

/** The tracked tree: `files` is a Set of repo-relative paths, `read(path)` its text. */
export function repoIndex(files, read) {
  const directories = new Set()
  for (const file of files) {
    let dir = posix.dirname(file)
    while (dir !== '.' && !directories.has(dir)) {
      directories.add(dir)
      dir = posix.dirname(dir)
    }
  }
  return { files, directories, read }
}

function resolveFile(repo, base) {
  for (const suffix of RESOLVE_SUFFIXES) if (repo.files.has(base + suffix)) return base + suffix
  // `./x.js` written for a `./x.ts` source.
  const typed = base.replace(/\.js$/, '')
  if (typed !== base) for (const suffix of ['.ts', '.tsx']) if (repo.files.has(typed + suffix)) return typed + suffix
  return null
}

/**
 * Everything the roots read: the files they import or name in a string, followed through every
 * code file. `directories` are the folders named whole (`'supabase/migrations'`, a glob), and
 * `missing` the relative imports that resolve to no file (the target a pull request deleted).
 */
export function readClosure(repo, roots) {
  const files = new Set()
  const directories = new Set()
  const missing = new Set()
  const queue = []
  const visit = (file) => {
    if (files.has(file)) return
    files.add(file)
    if (CODE.test(file)) queue.push(file)
  }
  for (const root of roots) if (repo.files.has(root)) visit(root)
  while (queue.length) {
    const file = queue.pop()
    const byImportOnly = IMPORTS_ONLY.test(file)
    for (const [, quoted, end] of repo.read(file).matchAll(QUOTED_PATH)) {
      // A template that goes on with `${...}` names every file that starts like it.
      const literal = end === '${' ? `${quoted}*` : quoted
      const relative = /^\.\.?\//.test(literal)
      if (relative ? /^[./]+$/.test(literal) : byImportOnly || !/[./]/.test(literal)) continue
      const star = literal.indexOf('*')
      const named = star < 0 ? literal : literal.slice(0, literal.lastIndexOf('/', star) + 1)
      const base = posix.normalize(relative ? posix.join(posix.dirname(file), named) : named).replace(/\/$/, '')
      if (!base || base === '.' || base.startsWith('..') || base.startsWith('/')) continue
      const found = star < 0 ? resolveFile(repo, base) : null
      if (found) visit(found)
      else if (repo.directories.has(base) && (relative || base.includes('/'))) directories.add(base)
      else if (relative && star < 0) missing.add(base)
    }
  }
  return { files, directories, missing }
}

export function closureReads(closure, path) {
  if (closure.files.has(path)) return true
  for (const dir of closure.directories) if (path.startsWith(`${dir}/`)) return true
  for (const base of closure.missing) if (path === base || path.startsWith(`${base}.`) || path.startsWith(`${base}/`)) return true
  return false
}

/** The files each job of the workflow names in its steps, and in the npm scripts those steps run. */
export function workflowJobRoots(repo) {
  const scripts = JSON.parse(repo.read('package.json')).scripts ?? {}
  const pathsIn = (text, seen = new Set()) => {
    const paths = [...text.matchAll(WORKFLOW_PATH)].map((match) => match[1]).filter((path) => repo.files.has(path))
    for (const [, name] of text.matchAll(/\bnpm run ([\w:.-]+)/g)) {
      if (seen.has(name) || typeof scripts[name] !== 'string') continue
      seen.add(name)
      paths.push(...pathsIn(scripts[name], seen))
    }
    return paths
  }
  /** @type {Record<string, string[]>} */
  const roots = {}
  const jobs = repo.read(WORKFLOW).split(/^jobs:\s*$/m)[1] ?? ''
  const headers = [...jobs.matchAll(/^ {2}([\w-]+):\s*$/gm)]
  headers.forEach((header, index) => {
    const body = jobs.slice(header.index, headers[index + 1]?.index ?? jobs.length)
    roots[header[1]] = [...new Set(pathsIn(body))]
  })
  return roots
}

/** Documents that no code file names: a change to one of them is tested by nothing. */
function inertDocuments(repo, changed) {
  const documents = changed.filter(isDocument)
  if (!documents.length) return new Set()
  const names = new Map(documents.map((path) => [path, posix.basename(path)]))
  const inert = new Set(documents)
  for (const file of repo.files) {
    if (!inert.size) break
    if (!(CODE.test(file) || file === 'package.json') || isDocumentReferenceIgnored(file)) continue
    const text = repo.read(file)
    for (const path of inert) if (text.includes(names.get(path))) inert.delete(path)
  }
  return inert
}

const everyJob = (reason) => ({
  jobs: Object.fromEntries(JOBS.map((job) => [job, true])),
  reasons: Object.fromEntries(JOBS.map((job) => [job, reason])),
})

/** `{ jobs: { check, functions, db }, reasons }` for the files a pull request changed. */
export function decideJobs(repo, changed) {
  const global = changed.find((path) => EVERY_JOB.some((pattern) => pattern.test(path)))
  if (global) return everyJob(`${global} changes how every job runs`)

  const inert = inertDocuments(repo, changed)
  const live = changed.filter((path) => !inert.has(path))
  const roots = workflowJobRoots(repo)
  for (const job of ['functions', 'db']) if (!roots[job]?.length) throw new Error(`no files found for the ${job} job in ${WORKFLOW}`)
  const reads = {
    functions: readClosure(repo, [
      ...roots.functions,
      ...SHARED_ROOTS,
      ...[...repo.files].filter((path) => /^supabase\/functions\/[^_/][^/]*\/index\.ts$/.test(path)),
    ]),
    db: readClosure(repo, [...roots.db, ...SHARED_ROOTS]),
  }
  const first = {
    check: live[0],
    functions: live.find((path) => FUNCTIONS_PATHS.some((pattern) => pattern.test(path)) || closureReads(reads.functions, path)),
    db: live.find((path) => DB_PATHS.some((pattern) => pattern.test(path)) || closureReads(reads.db, path)),
  }
  const skipped = {
    check: changed.length ? 'only documents that no code file names changed' : 'no file changed',
    functions: 'nothing the Edge Functions job reads changed',
    db: 'nothing db:verify reads changed',
  }
  return {
    jobs: Object.fromEntries(JOBS.map((job) => [job, first[job] !== undefined])),
    reasons: Object.fromEntries(JOBS.map((job) => [job, first[job] !== undefined ? `${first[job]} changed` : skipped[job]])),
  }
}

/** The name of the mark a check job leaves for the tree it tested (an Actions artifact). */
export const passedMarkName = (tree) => `check-passed-${tree}`

/** Skip a needed check only if a run already passed on the exact tree of the push. */
function settlePush({ jobs, reasons }, passedRun) {
  if (!jobs.check) return { jobs, reasons }
  if (passedRun) {
    return { jobs: { ...jobs, check: false }, reasons: { ...reasons, check: `the check job of run ${passedRun} passed on this same tree` } }
  }
  return { jobs, reasons: { ...reasons, check: `${reasons.check}; no valid check mark for this tree` } }
}

export const decidePush = (repo, changed, passedRun) => settlePush(decideJobs(repo, changed), passedRun)

// --- command line -----------------------------------------------------------------------------

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
const nulList = (text) => text.split('\0').filter(Boolean)

function workingRepo() {
  const cache = new Map()
  return repoIndex(new Set(nulList(git('ls-files', '-z'))), (path) => {
    if (!cache.has(path)) {
      let text = ''
      try {
        text = readFileSync(resolve(root, path), 'utf8')
      } catch {
        // Listed by git but not on disk (deleted in the working tree): it reads nothing.
      }
      cache.set(path, text)
    }
    return cache.get(path)
  })
}

/** The files of a pull request: the merge commit GitHub checks out against its first parent, the base. */
function pullRequestFiles() {
  const parents = git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').slice(1)
  if (parents.length !== 2) throw new Error(`HEAD has ${parents.length} parent(s); a pull request checkout is a merge commit with 2`)
  return nulList(git('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'))
}

async function github(path) {
  const { GITHUB_API_URL = 'https://api.github.com', GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env
  if (!GITHUB_REPOSITORY || !GITHUB_TOKEN) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are not set')
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${GITHUB_TOKEN}`, 'x-github-api-version': '2022-11-28' },
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${path.split('?')[0]}`)
  return response.json()
}

/** The run that passed check on this tree, if it left a valid mark. */
async function passedRunForTree(tree) {
  const { artifacts = [] } = await github(`actions/artifacts?name=${passedMarkName(tree)}&per_page=100`)
  // A run of a fork writes artifacts too: only a mark of this repository counts.
  const mark = artifacts.find((artifact) => !artifact.expired && artifact.workflow_run && artifact.workflow_run.repository_id === artifact.workflow_run.head_repository_id)
  return mark?.workflow_run.id
}

/** The commit a push left on main: one commit on top of what the branch had (a squash or a merge commit). */
async function pushDecision() {
  const [, ...parents] = git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ')
  const before = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).before : parents[0]
  if (!parents.length || parents[0] !== before) throw new Error(`the push is not one commit on top of ${before ?? 'the branch'}`)
  const decision = decideJobs(workingRepo(), nulList(git('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD')))
  if (!decision.jobs.check) return decision
  return settlePush(decision, await passedRunForTree(git('rev-parse', 'HEAD^{tree}').trim()))
}

/** In the check job, after the suite passed: the file and the name of the mark of the tree it tested. */
function writePassedMark() {
  const tree = git('rev-parse', 'HEAD^{tree}').trim()
  const path = join(process.env.RUNNER_TEMP ?? root, 'check-passed.json')
  writeFileSync(path, `${JSON.stringify({ tree, commit: process.env.GITHUB_SHA ?? null, run: process.env.GITHUB_RUN_ID ?? null })}\n`)
  console.log(`${passedMarkName(tree)} (${path})`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `name=${passedMarkName(tree)}\npath=${path}\n`)
}

async function main(args) {
  if (args[0] === '--passed') return writePassedMark()
  let decision
  try {
    if (args[0] === '--files') decision = decideJobs(workingRepo(), args.slice(1))
    else if (args[0] === '--range') {
      const range = `${args[1] ?? 'origin/main'}...${args[2] ?? 'HEAD'}`
      decision = decideJobs(workingRepo(), nulList(git('diff', '--name-only', '--no-renames', '-z', range)))
    } else if (args[0] === '--push' || process.env.GITHUB_EVENT_NAME === 'push') decision = await pushDecision()
    else if (process.env.GITHUB_EVENT_NAME !== 'pull_request') decision = everyJob(`a ${process.env.GITHUB_EVENT_NAME ?? 'local'} run is not a pull request`)
    else decision = decideJobs(workingRepo(), pullRequestFiles())
  } catch (error) {
    // Never skip a job on a guess.
    console.log(`::warning title=ci-changes::could not read the changes, running every job: ${String(error?.message ?? error).split('\n')[0]}`)
    decision = everyJob('the changes could not be read')
  }
  const lines = JOBS.map((job) => `${job}: ${decision.jobs[job] ? 'run' : 'skip'} (${decision.reasons[job]})`)
  console.log(lines.join('\n'))
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, JOBS.map((job) => `${job}=${decision.jobs[job]}\n`).join(''))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.map((line) => `- ${line}`).join('\n')}\n`)
}

const invoked = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}
if (invoked()) await main(process.argv.slice(2))
