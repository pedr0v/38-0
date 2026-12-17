#!/usr/bin/env node
// Rewrites tests/test-durations.json, the per-file times vitest.shard-sequencer.ts balances the CI
// shards with, from Vitest logs of CI runs: the median of each file's `✓ tests/... (N tests) 123ms`
// line across the logs given. Feed it the logs of every shard of one or more runs, e.g.
//   gh run view <run> --repo pedr0v/38-0 --log > run.log && node scripts/test-durations.mjs run.log
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const logs = process.argv.slice(2)
if (!logs.length) {
  console.error('usage: node scripts/test-durations.mjs <vitest log>...')
  process.exit(2)
}

const LINE = /[✓❯×↓] (tests\/\S+\.test\.tsx?) \([^)]*\)(?: (\d+(?:\.\d+)?)(ms|s))?/g
/** @type {Map<string, number[]>} */
const samples = new Map()
for (const log of logs) {
  const text = readFileSync(log, 'utf8').replace(/(\x1b|\^\[)\[[0-9;]*m/g, '')
  for (const [, file, value, unit] of text.matchAll(LINE)) {
    const seconds = value === undefined ? 0 : Number(value) / (unit === 'ms' ? 1000 : 1)
    samples.set(file, [...(samples.get(file) ?? []), seconds])
  }
}
if (!samples.size) {
  console.error('no Vitest file lines found in the logs')
  process.exit(1)
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const durations = Object.fromEntries([...samples].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, values]) => [file, Math.round(median(values) * 10) / 10]))
writeFileSync(resolve(root, 'tests/test-durations.json'), `${JSON.stringify(durations, null, 2)}\n`)
console.log(`tests/test-durations.json: ${samples.size} files from ${logs.length} log(s)`)
