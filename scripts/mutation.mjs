#!/usr/bin/env node
// Mutates the functions that decide a knockout and counts what tests/knockout-properties.test.ts notices.
//
//   node scripts/mutation.mjs     (the mutation job of ci.yml, only in a manual run that asks for it)
//
// StrykerJS is not a dependency of the repository: every job would install its packages. That job adds
// it after npm ci, with a command that works on a machine too.
//
// A survivor does not fail the job. A mutant that no test can notice goes to mutation-equivalents.json
// by the id printed here, with the reason.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { writeRaw } from './ci-metrics-raw.mjs'

const SOURCE = 'src/engine/season.ts'
const FUNCTIONS = ['decideTwoLegScores', 'runShootoutWithXI']
const TESTS = 'tests/knockout-properties.test.ts'
// The cases a pull request runs: the score is about the tests that protect the code every day.
const SAMPLE = { seed: 3509, cases: 300 }
const STATUS = {
  Killed: 'killed', Survived: 'survived', Timeout: 'timeout', NoCoverage: 'no_coverage', CompileError: 'invalid', RuntimeError: 'invalid',
}

/** The first and last line of each function, from 1. */
export function functionLines(text, names) {
  const source = ts.createSourceFile('source.ts', text, ts.ScriptTarget.Latest)
  return names.map(name => {
    const found = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name && node.body)
    if (!found) throw new Error(`no function ${name}`)
    const line = position => source.getLineAndCharacterOfPosition(position).line + 1
    return { name, start: line(found.getStart(source)), end: line(found.end) }
  })
}

/**
 * One metadata line per function. The id of a mutant does not depend on its line, so an entry of
 * `equivalents` outlives a change in the rest of the file.
 * @param {{ mutants: Array<Record<string, any>>, text: string, equivalents: Array<{ id: string, reason: string }> }} input
 */
export function mutationRows({ mutants, text, equivalents }) {
  const starts = text.split('\n').reduce((offsets, line) => [...offsets, offsets.at(-1) + line.length + 1], [0])
  const offset = ({ line, column }) => starts[line - 1] + column - 1
  const known = new Set(equivalents.map(entry => entry.id))
  return functionLines(text, FUNCTIONS).map(({ name, start, end }) => {
    const seen = new Map()
    const own = mutants.filter(({ location }) => location.start.line >= start && location.end.line <= end)
      .sort((a, b) => offset(a.location.start) - offset(b.location.start))
      .map(({ mutatorName, replacement, location, status }) => {
        const key = JSON.stringify([SOURCE, name, mutatorName, text.slice(offset(location.start), offset(location.end)), replacement])
        const nth = seen.get(key) ?? 0
        seen.set(key, nth + 1)
        const mutant_id = createHash('sha256').update(`${key}${nth}`).digest('hex').slice(0, 16)
        const result = STATUS[status] ?? 'invalid'
        return {
          mutant_id, file: SOURCE, line: location.start.line, operator: mutatorName,
          status: result === 'survived' && known.has(mutant_id) ? 'equivalent' : result,
        }
      })
    const count = status => own.filter(mutant => mutant.status === status).length
    const [killed, equivalent] = [count('killed'), count('equivalent')]
    const denominator = own.length - equivalent
    return {
      scope: [SOURCE], function: name, sample: SAMPLE,
      generated: own.length, denominator, score: denominator ? killed / denominator : null,
      killed, survived: count('survived'), timeout: count('timeout'), no_coverage: count('no_coverage'), equivalent, invalid: count('invalid'),
      survivors: own.filter(mutant => mutant.status === 'survived'), mutants: own,
    }
  })
}

function runStryker(text) {
  const dir = mkdtempSync(join(tmpdir(), 'mutation-'))
  try {
    const [config, report] = [join(dir, 'stryker.json'), join(dir, 'report.json')]
    writeFileSync(config, JSON.stringify({
      testRunner: 'vitest',
      plugins: ['@stryker-mutator/vitest-runner'],
      mutate: functionLines(text, FUNCTIONS).map(({ start, end }) => `${SOURCE}:${start}-${end}`),
      testFiles: [TESTS],
      // Only what the tests read goes to the sandbox: never a local environment file.
      ignorePatterns: ['**', '!src/**', `!${TESTS}`, '!vite*.ts', '!package.json'],
      // Vitest finds no test under node_modules.
      tempDirName: '.stryker-tmp',
      concurrency: 2,
      reporters: ['json'],
      jsonReporter: { fileName: report },
    }))
    // Without CI_METRICS_DIR, vitest.config.ts does not ask for a reporter that is not in the sandbox.
    const env = { ...process.env, CI_METRICS_DIR: '', KNOCKOUT_SEED: String(SAMPLE.seed), KNOCKOUT_CASES: String(SAMPLE.cases) }
    const { status } = spawnSync('npx', ['--no-install', 'stryker', 'run', config], { stdio: 'inherit', env })
    if (status !== 0) throw new Error(`Stryker ended with ${status}`)
    return JSON.parse(readFileSync(report, 'utf8')).files[SOURCE].mutants
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = readFileSync(SOURCE, 'utf8')
  const equivalents = JSON.parse(readFileSync(new URL('mutation-equivalents.json', import.meta.url), 'utf8'))
  const rows = mutationRows({ mutants: runStryker(text), text, equivalents })
  writeRaw('mutation', rows)
  const mutants = rows.flatMap(row => row.mutants)
  for (const { mutants: own, function: name, generated, killed, survived, timeout, no_coverage, equivalent, score } of rows) {
    console.log(name, JSON.stringify({ generated, killed, survived, timeout, no_coverage, equivalent, score }))
    for (const { mutant_id, file, line, operator, status } of own.filter(mutant => mutant.status !== 'killed')) {
      console.log(`  ${status} ${file}:${line} ${operator} ${mutant_id}`)
    }
  }
  for (const { id } of equivalents) {
    if (!mutants.some(mutant => mutant.mutant_id === id && mutant.status === 'equivalent')) console.log(`::warning::${id} of mutation-equivalents.json is not a surviving mutant`)
  }
  if (rows.some(row => !row.generated || row.invalid)) throw new Error('a function has no mutants, or one that could not run')
}
