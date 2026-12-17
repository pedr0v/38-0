import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// The script runs in a scratch copy whose typescript is a stub that records its arguments, so the
// test sees which tsc it would run without type-checking the repository.
const scratches: string[] = []
afterEach(() => {
  for (const dir of scratches.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function runTypecheck(env: Record<string, string>, exitCode = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'build-typecheck-'))
  scratches.push(dir)
  mkdirSync(join(dir, 'scripts'))
  copyFileSync(resolve(import.meta.dirname, '../scripts/build-typecheck.mjs'), join(dir, 'scripts/build-typecheck.mjs'))
  const bin = join(dir, 'node_modules/typescript/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(dir, 'node_modules/typescript/package.json'), '{"name":"typescript"}')
  const calls = join(dir, 'calls.json')
  writeFileSync(join(bin, 'tsc'), `require('fs').writeFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2))); process.exit(${exitCode})`)
  const result = spawnSync(process.execPath, ['scripts/build-typecheck.mjs'], { cwd: dir, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' })
  const args: string[] | null = existsSync(calls) ? JSON.parse(readFileSync(calls, 'utf8')) : null
  return { status: result.status, stdout: result.stdout, args }
}

describe('build:graph type check', () => {
  it('runs tsc -b by default, so a local or rollout build still type-checks', () => {
    expect(runTypecheck({})).toMatchObject({ status: 0, args: ['-b'] })
  })

  it('fails the build when tsc fails', () => {
    expect(runTypecheck({}, 2)).toMatchObject({ status: 2, args: ['-b'] })
  })

  it('skips tsc only when CI_TYPES_CHECKED is exactly 1', () => {
    const skipped = runTypecheck({ CI_TYPES_CHECKED: '1' })
    expect(skipped).toMatchObject({ status: 0, args: null })
    expect(skipped.stdout).toContain('skipping tsc -b')
    for (const value of ['', '0', 'true', 'yes']) {
      expect(runTypecheck({ CI_TYPES_CHECKED: value }), value).toMatchObject({ status: 0, args: ['-b'] })
    }
  })
})
