#!/usr/bin/env node
// The decision of the `check` job of CI: it passes only when every job it gathers passed.
//
//   NEEDS='${{ toJSON(needs) }}' node scripts/ci-check.mjs
//
// It has no dependency and imports nothing of the repository, so the job checks out this file alone.
import { fileURLToPath } from 'node:url'

export const REQUIRED = ['changes', 'test', 'lint', 'types', 'build']

/**
 * The result of each required job, and whether check passes. A job that `needs` does not have is
 * `missing`, and fails check like one that failed, was cancelled or was skipped.
 * @param {unknown} needs
 */
export function decideCheck(needs) {
  const results = REQUIRED.map(job => {
    const own = needs !== null && typeof needs === 'object' && Object.hasOwn(needs, job) ? needs[job] : null
    return { job, result: typeof own?.result === 'string' && own.result ? own.result : 'missing' }
  })
  return { passed: results.every(({ result }) => result === 'success'), results }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let needs = null
  try {
    needs = JSON.parse(process.env.NEEDS ?? '')
  } catch {
    console.error('ci-check: NEEDS is not valid JSON.')
  }
  const { passed, results } = decideCheck(needs)
  for (const { job, result } of results) console.log(`${job}: ${result}`)
  process.exitCode = passed ? 0 : 1
}
