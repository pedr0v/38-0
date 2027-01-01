#!/usr/bin/env node
// Joins the fragments of one attempt of CI into one file, and says what is missing and why.
//
//   node scripts/ci-metrics-summary.mjs     (the ci-metrics job)
//
// A fragment may come from the code of a fork's pull request. It is only parsed: each line is
// rebuilt from the fields below, and a line with any other shape is dropped.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SOURCES, envelope } from './ci-metrics.mjs'

const MAX_BYTES = 32 * 1024 * 1024
const MAX_LINES = 60_000

export const SHARDS = { test: [1, 2, 3, 4] }
// These two only decide or gather, on the path every pull request waits for: they upload no
// fragment, and their line comes from `needs` and the API.
export const API_ONLY = ['changes', 'check']
export const JOBS = ['changes', 'test', 'lint', 'types', 'build', 'check', 'functions', 'db', 'mutation']
const ROUTED = { test: 'check', lint: 'check', types: 'check', build: 'check', check: 'check', functions: 'functions', db: 'db' }

const matches = pattern => value => typeof value === 'string' && pattern.test(value)
const oneOf = (...values) => value => values.includes(value)
const optional = check => value => value === null || check(value)
const count = value => Number.isSafeInteger(value) && value >= 0
const mapOf = (key, value) => map => map !== null && typeof map === 'object' && !Array.isArray(map)
  && Object.keys(map).length <= 20 && Object.entries(map).every(([k, v]) => key(k) && value(v))

const exactly = fields => value => value !== null && typeof value === 'object'
  && Object.keys(value).length === Object.keys(fields).length && Object.entries(fields).every(([key, valid]) => Object.hasOwn(value, key) && valid(value[key]))
const listOf = (valid, max) => value => Array.isArray(value) && value.length <= max && value.every(valid)

const file = value => matches(/^[\w@()[\]$.+-][\w@()[\]$.+ /-]{0,299}$/)(value) && !value.split('/').includes('..')
const slug = matches(/^[a-z][a-z:-]{0,39}$/)
const hash = length => matches(new RegExp(`^[0-9a-f]{${length}}$`))
const version = matches(/^[\w.+-]{1,40}$/)
const outcome = oneOf('success', 'failure', 'cancelled', 'skipped')
const verdict = oneOf('flaky_same_env', 'consistent_fail', 'not_rerun')

const mutant = exactly({
  mutant_id: hash(16), file, line: count, operator: matches(/^[A-Za-z]{1,40}$/),
  status: oneOf('killed', 'survived', 'timeout', 'no_coverage', 'equivalent', 'invalid'),
})

/** @type {Record<string, Record<string, (value: any) => boolean>>} */
const FIELDS = {
  test: { test_id: hash(16), file, result: oneOf('pass', 'fail', 'error', 'skip'), duration_ms: optional(count), attempt_in_job: oneOf(1, 2) },
  classification: { test_id: hash(16), file, classification: verdict },
  lint: {
    file, rule: matches(/^[@\w][\w@/.-]{0,119}$/), severity: oneOf('error', 'warning'), line: optional(count), column: optional(count),
    fingerprint: hash(64), synthetic: value => typeof value === 'boolean',
  },
  suppressions: { list: slug, current: count, baseline: count },
  mutation: {
    scope: listOf(file, 10), function: matches(/^[A-Za-z]\w{0,79}$/), sample: exactly({ seed: count, cases: count }),
    generated: count, denominator: count, score: optional(value => typeof value === 'number' && value >= 0 && value <= 1),
    killed: count, survived: count, timeout: count, no_coverage: count, equivalent: count, invalid: count,
    survivors: listOf(mutant, 5000), mutants: listOf(mutant, 5000),
  },
  job_snapshot: {
    status: outcome, gates: mapOf(slug, outcome), sources: mapOf(matches(/^[a-z][a-z:_-]{0,39}$/), count),
    failure_classification: optional(oneOf('infra', 'check_fail', 'consistent_fail', 'flaky_same_env', 'unclassified')),
  },
}
const ENV_FIELDS = { runner_os: version, runner_arch: version, runner_image: version, node: version }
const SAME = ['schema', 'repo', 'pr', 'sha', 'tested_sha', 'run_id', 'run_attempt']

/**
 * A line of a fragment rebuilt from its known fields, or null when it is not a line of this attempt.
 * @param {any} row
 * @param {Record<string, any>} context
 */
export function cleanRow(row, context) {
  if (row === null || typeof row !== 'object' || !SAME.every(key => row[key] === context[key])) return null
  const fields = Object.hasOwn(FIELDS, row.kind) ? FIELDS[row.kind] : null
  if (!fields || !JOBS.includes(row.job) || API_ONLY.includes(row.job)) return null
  if (!(SHARDS[row.job] ?? [null]).includes(row.shard)) return null
  if (!Object.entries(fields).every(([key, valid]) => valid(row[key]))) return null
  return {
    job: row.job,
    shard: row.shard,
    env: Object.fromEntries(Object.entries(ENV_FIELDS).map(([key, valid]) => [key, valid(row.env?.[key]) ? row.env[key] : null])),
    kind: row.kind,
    ...Object.fromEntries(Object.keys(fields).map(key => [key, row[key]])),
  }
}

/** The valid lines of a fragment's text, and how many were dropped. */
export function readFragment(text, context) {
  const lines = text.split('\n').filter(Boolean)
  const rows = lines.slice(0, MAX_LINES).flatMap(line => {
    try {
      return cleanRow(JSON.parse(line), context) ?? []
    } catch {
      return []
    }
  })
  return { rows, dropped: lines.length - rows.length }
}

const span = (from, to) => {
  const ms = Date.parse(to) - Date.parse(from)
  return Number.isFinite(ms) && ms >= 0 ? ms : null
}

/**
 * The lines of every job: the fragments' own, one `job` each, and an `absence` with its reason for
 * each expected source that has none.
 * @param {{ rows: Array<Record<string, any>>, needs: Record<string, any>, api: { startedAt: string, jobs: Array<Record<string, any>> } | null }} input
 */
export function joinAttempt(input) {
  const { rows, needs, api } = input
  const out = rows.filter(row => row.kind !== 'job_snapshot')
  const outputs = needs.changes?.outputs ?? {}
  for (const job of JOBS) {
    for (const shard of SHARDS[job] ?? [null]) {
      const result = needs[job]?.result ?? null
      const found = api?.jobs.find(item => item.name === (shard === null ? job : `${job} (${shard}/${SHARDS[job].length})`))
      const report = rows.find(row => row.kind === 'job_snapshot' && row.job === job && row.shard === shard)
      // The result of a matrix does not say which shard failed or was cancelled.
      const status = found?.conclusion ?? report?.status ?? (shard === null || result === 'success' || result === 'skipped' ? result : null)
      const absent = (source, reason) => out.push({ kind: 'absence', job, shard, source, reason, job_result: status })
      const sources = Object.keys(SOURCES[job] ?? {})

      if (result === 'skipped' || status === 'skipped') {
        const reason = outputs[ROUTED[job]] === 'false' ? 'skipped_by_changes' : 'skipped'
        for (const source of ['job', ...sources]) absent(source, reason)
        continue
      }
      // "Re-run failed jobs" keeps the jobs that passed: their lines are in the attempt that ran them.
      if (found?.completed_at && Date.parse(found.completed_at) < Date.parse(api.startedAt)) {
        for (const source of ['job', ...sources]) absent(source, 'not_rerun')
        continue
      }

      const steps = (found?.steps ?? []).filter(step => step.status === 'completed')
        .map(step => ({ number: step.number, outcome: step.conclusion, duration_ms: span(step.started_at, step.completed_at) }))
      out.push({
        kind: 'job', job, shard, env: report?.env ?? null, status, duration_ms: span(found?.started_at, found?.completed_at), steps,
        gates: report?.gates ?? null, sources: report?.sources ?? null,
        failure_classification: report ? report.failure_classification : job === 'check' && status === 'failure' ? 'check_fail'
          : status === 'cancelled' ? 'infra' : status === 'success' ? null : 'unclassified',
      })
      if (!found?.completed_at) absent('timings', 'api_unavailable')
      if (!report) {
        if (API_ONLY.includes(job)) continue
        for (const source of ['job', ...sources]) absent(source, status === 'cancelled' ? 'cancelled' : 'artifact_missing')
        continue
      }
      const missing = gate => (status === 'cancelled' ? 'cancelled' : report.gates[gate] === 'skipped' ? 'failed_before' : 'no_data')
      for (const [source, gate] of Object.entries(SOURCES[job] ?? {})) if (!(source in report.sources)) absent(source, missing(gate))
      if (rows.some(row => row.kind === 'classification' && row.job === job && row.shard === shard) && !('test_retry' in report.sources)) absent('test_retry', missing(null))
    }
  }
  return out
}

const tally = values => {
  /** @type {Record<string, number>} */
  const totals = {}
  for (const value of values) if (value !== null) totals[value] = (totals[value] ?? 0) + 1
  return totals
}

/** One line with the counts of the attempt. */
export function summarize(rows, dropped = 0) {
  const of = kind => rows.filter(row => row.kind === kind)
  const tests = of('test')
  return {
    kind: 'summary',
    jobs: tally(of('job').map(row => row.status)),
    failure_classifications: tally(of('job').map(row => row.failure_classification)),
    tests: tally(tests.filter(row => row.attempt_in_job === 1).map(row => row.result)),
    tests_rerun: tally(tests.filter(row => row.attempt_in_job === 2).map(row => row.result)),
    test_classifications: tally(of('classification').map(row => row.classification)),
    lints: { real: of('lint').filter(row => !row.synthetic).length, synthetic: of('lint').filter(row => row.synthetic).length },
    suppressions: Object.fromEntries(of('suppressions').map(({ list, current, baseline }) => [list, { current, baseline }])),
    mutation: Object.fromEntries(of('mutation').map(({ function: name, score, survived }) => [name, { score, survived }])),
    absences: tally(of('absence').map(row => row.reason)),
    dropped_lines: dropped,
  }
}

/** The jobs of this attempt and when it started, from the public API. Null when it does not answer. */
async function fetchJobs({ repo, run_id, run_attempt }, env) {
  const get = async path => {
    const response = await fetch(`${env.GITHUB_API_URL}/repos/${repo}/actions/runs/${run_id}/attempts/${run_attempt}${path}`, {
      headers: { accept: 'application/vnd.github+json', ...(env.GH_TOKEN && { authorization: `Bearer ${env.GH_TOKEN}` }) },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.json()
  }
  try {
    const [run, list] = await Promise.all([get(''), get('/jobs?per_page=100')])
    return { startedAt: run.run_started_at, jobs: list.jobs }
  } catch (error) {
    console.warn(`ci-metrics: no timings (${error.message})`)
    return null
  }
}

function fragments(dir) {
  try {
    return readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(name => join(dir, name))
      .filter(path => path.endsWith('.jsonl') && statSync(path).size <= MAX_BYTES)
  } catch {
    return []
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { NEEDS = '{}', CI_METRICS_IN = '', CI_METRICS_OUT = 'metrics.jsonl' } = process.env
  const context = envelope()
  const read = fragments(CI_METRICS_IN).map(path => readFragment(readFileSync(path, 'utf8'), context))
  const rows = joinAttempt({ rows: read.flatMap(part => part.rows), needs: JSON.parse(NEEDS), api: await fetchJobs(context, process.env) })
  const summary = summarize(rows, read.reduce((total, part) => total + part.dropped, 0))
  writeFileSync(CI_METRICS_OUT, [...rows, summary].map(row => `${JSON.stringify({ ...context, ...row })}\n`).join(''))
  console.log(JSON.stringify(summary, null, 2))
}
