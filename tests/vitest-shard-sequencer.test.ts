import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import type { TestSpecification, Vitest } from 'vitest/node'
import { describe, expect, it } from 'vitest'
import { DurationShardSequencer, balancedShards, readDurations } from '../vitest.shard-sequencer'

// CI runs the suite in shards split by vitest.shard-sequencer.ts: no file may be left out or run
// twice, whatever the times say.
const root = resolve(import.meta.dirname, '..')
const testFiles = readdirSync(resolve(root, 'tests'), { recursive: true, encoding: 'utf8' })
  .map((path) => `tests/${path.split('\\').join('/')}`)
  .filter((path) => /\.test\.tsx?$/.test(path))
  .sort()
const durations = readDurations(root)

const expectPartition = (shards: string[][], files: readonly string[]) => {
  expect(shards.flat().sort()).toEqual([...new Set(files)].sort())
}

describe('CI test shards (vitest.shard-sequencer.ts)', () => {
  it('splits the real suite so every test file runs in exactly one shard, for any shard count', () => {
    expect(testFiles.length).toBeGreaterThan(100)
    for (const count of [1, 2, 3, 4, 5, 8]) {
      const shards = balancedShards(testFiles, durations, count)
      expect(shards).toHaveLength(count)
      expectPartition(shards, testFiles)
    }
  })

  it('takes the same split whatever order the files come in', () => {
    const reversed = [...testFiles].reverse()
    expect(balancedShards(reversed, durations, 4)).toEqual(balancedShards(testFiles, durations, 4))
  })

  it('still runs files with no time, a bad time or no durations file at all', () => {
    const files = ['tests/new-a.test.ts', 'tests/new-b.test.tsx', 'tests/old.test.ts', 'tests/bad.test.ts']
    const times = { 'tests/old.test.ts': 30, 'tests/bad.test.ts': Number.NaN, 'tests/gone.test.ts': 99 }
    expectPartition(balancedShards(files, times, 4), files)
    expectPartition(balancedShards(files, {}, 3), files)
    expectPartition(balancedShards([...files, files[0]], times, 2), files)
  })

  it('balances the 4 CI shards of the suite by their measured time', () => {
    const work = (files: string[]) => files.reduce((sum, file) => sum + (durations[file] ?? 0), 0)
    const shards = balancedShards(testFiles, durations, 4).map(work)
    expect(Math.max(...shards) / Math.min(...shards)).toBeLessThan(1.15)
  })

  it('hands each shard index its own part of the specifications Vitest found', async () => {
    const specs = testFiles.map((file) => ({ moduleId: resolve(root, file) }) as unknown as TestSpecification)
    const sequencer = (index: number) =>
      new DurationShardSequencer({ config: { root, shard: { index, count: 4 } } } as unknown as Vitest)
    const parts = await Promise.all([1, 2, 3, 4].map((index) => sequencer(index).shard(specs)))
    const expected = balancedShards(testFiles, durations, 4)
    const relativeIds = (part: TestSpecification[]) => part.map((spec) => spec.moduleId.slice(root.length + 1)).sort()
    parts.forEach((part, i) => expect(relativeIds(part)).toEqual([...expected[i]].sort()))
    expect(new Set(parts.flat()).size).toBe(specs.length)
  })
})
