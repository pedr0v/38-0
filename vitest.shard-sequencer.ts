import { readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'

// `vitest --shard` splits the files by count in hash order, and a few files hold most of the time:
// on the CI times of Dec 2026 the slowest of 4 shards got 50% more work than the fastest. This
// splits them by measured time instead: longest first, each to the shard with the least work so
// far. Every shard computes the same split from the same file list, so the shards always cover the
// suite exactly once; stale or missing times only make the split less even.
export const DURATIONS_FILE = 'tests/test-durations.json'

// Seconds of transform, import and environment setup, about the same for every file.
const PER_FILE_OVERHEAD = 0.5

export function balancedShards(files: readonly string[], durations: Readonly<Record<string, number>>, count: number): string[][] {
  const known = files.map((file) => durations[file]).filter((value): value is number => Number.isFinite(value) && value >= 0).sort((a, b) => a - b)
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 1
  const cost = (file: string) => (Number.isFinite(durations[file]) && durations[file] >= 0 ? durations[file] : fallback) + PER_FILE_OVERHEAD
  const ordered = [...new Set(files)].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : a > b ? 1 : 0))
  const shards = Array.from({ length: count }, () => ({ work: 0, files: [] as string[] }))
  for (const file of ordered) {
    let lightest = shards[0]
    for (const shard of shards) if (shard.work < lightest.work) lightest = shard
    lightest.work += cost(file)
    lightest.files.push(file)
  }
  return shards.map((shard) => shard.files)
}

export function readDurations(root: string): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(resolve(root, DURATIONS_FILE), 'utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, number>) : {}
  } catch {
    return {}
  }
}

export class DurationShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config
    if (!shard) return files
    const key = (spec: TestSpecification) => relative(root, spec.moduleId).split(sep).join('/')
    const mine = new Set(balancedShards(files.map(key), readDurations(root), shard.count)[shard.index - 1])
    return files.filter((spec) => mine.has(key(spec)))
  }
}
