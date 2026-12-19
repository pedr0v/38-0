import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  CYCLES_FILE, DeadCodeError, KNIP_SUPPRESSIONS, compareCycles, cycleEntries, cycleKey, cycleKeys, cyclesText,
  formatCycles, formatGrowth, frozenGrowth, knipEntries, main,
} from '../scripts/dead-code.mjs'

// scripts/dead-code.mjs fails the lint job on new dead code or a new import cycle. Knip and dpdm
// are replaced here by stubs: their own tests cover what they find.

const suppressions = (entries: Array<[file: string, type: string, name: string]>) => {
  const out: Record<string, Record<string, Record<string, object>>> = {}
  for (const [file, type, name] of entries) ((out[file] ??= {})[type] ??= {})[name] = {}
  return JSON.stringify({ version: 1, suppressions: out }, null, 2)
}

describe('cycleKey', () => {
  it('starts every cycle at its first file in sort order', () => {
    expect(cycleKey(['src/b.ts', 'src/c.ts', 'src/a.ts'])).toBe('src/a.ts -> src/b.ts -> src/c.ts -> src/a.ts')
    expect(cycleKey(['src/a.ts', 'src/b.ts', 'src/c.ts'])).toBe('src/a.ts -> src/b.ts -> src/c.ts -> src/a.ts')
  })

  it('sorts the cycles and drops the same cycle found from another file', () => {
    expect(cycleKeys([['src/y.ts', 'src/x.ts'], ['src/b.ts', 'src/a.ts'], ['src/x.ts', 'src/y.ts']])).toEqual([
      'src/a.ts -> src/b.ts -> src/a.ts',
      'src/x.ts -> src/y.ts -> src/x.ts',
    ])
  })

  it('rejects an empty cycle', () => {
    expect(() => cycleKey([])).toThrow(DeadCodeError)
  })
})

describe('frozen lists', () => {
  it('reads every Knip suppression as one entry', () => {
    const text = suppressions([['src/a.ts', 'exports', 'foo'], ['src/a.ts', 'types', 'Bar'], ['package.json', 'devDependencies', 'left-pad']])
    expect(knipEntries(text)).toEqual([
      'devDependencies  package.json  left-pad',
      'exports  src/a.ts  foo',
      'types  src/a.ts  Bar',
    ])
    expect(knipEntries(null)).toEqual([])
    expect(() => knipEntries('{')).toThrow(/not valid JSON/)
  })

  it('reads and writes the cycle list', () => {
    const text = cyclesText(['b -> c -> b', 'a -> b -> a', 'a -> b -> a'])
    expect(JSON.parse(text)).toEqual({ version: 1, cycles: ['a -> b -> a', 'b -> c -> b'] })
    expect(cycleEntries(text)).toEqual(['a -> b -> a', 'b -> c -> b'])
    expect(cycleEntries(null)).toEqual([])
    expect(() => cycleEntries('{"cycles": [1]}')).toThrow(/list of strings/)
    expect(() => cycleEntries('nope')).toThrow(/not valid JSON/)
  })
})

describe('reports', () => {
  it('fails on a new cycle and teaches the fix', () => {
    const report = formatCycles(compareCycles(['a -> b -> a'], ['a -> b -> a', 'c -> d -> c']))
    expect(report.failed).toBe(true)
    expect(report.lines.join('\n')).toContain('  c -> d -> c')
    expect(report.lines.join('\n')).toMatch(/third module .* `import type`/s)
  })

  it('fails on a fixed cycle until the list is pruned', () => {
    const report = formatCycles(compareCycles(['a -> b -> a'], []))
    expect(report.failed).toBe(true)
    expect(report.lines.join('\n')).toContain('--prune')
  })

  it('passes with nothing new and nothing fixed', () => {
    expect(formatCycles(compareCycles(['a -> b -> a'], ['a -> b -> a']))).toEqual({ failed: false, lines: [] })
  })

  it('fails when a frozen list grows, unless the config changed', () => {
    const growth = frozenGrowth(
      { knip: ['exports  src/a.ts  foo'], cycles: [] },
      { knip: ['exports  src/a.ts  foo', 'exports  src/b.ts  bar'], cycles: ['a -> b -> a'] },
    )
    expect(growth).toEqual({ knip: ['exports  src/b.ts  bar'], cycles: ['a -> b -> a'] })

    const blocked = formatGrowth('main', growth, false)
    expect(blocked.failed).toBe(true)
    expect(blocked.lines.join('\n')).toContain(`${KNIP_SUPPRESSIONS}: exports  src/b.ts  bar`)
    expect(blocked.lines.join('\n')).toContain(`${CYCLES_FILE}: a -> b -> a`)

    const allowed = formatGrowth('main', growth, true)
    expect(allowed).toMatchObject({ failed: false, notice: true })
    expect(allowed.lines.join('\n')).toContain('The review must check')
  })

  it('says nothing when the lists only shrink', () => {
    const growth = frozenGrowth({ knip: ['x'], cycles: ['y'] }, { knip: [], cycles: [] })
    expect(formatGrowth('main', growth, false)).toEqual({ failed: false, notice: false, lines: [] })
  })
})

describe('main', () => {
  const dirs: string[] = []
  afterAll(() => dirs.forEach(dir => rmSync(dir, { recursive: true, force: true })))

  const git = (cwd: string, ...args: string[]) => execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

  /** A repository whose first commit froze one Knip finding and one cycle. */
  const repo = () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dead-code-test-'))
    dirs.push(cwd)
    git(cwd, 'init', '-q', '-b', 'main')
    writeFileSync(join(cwd, 'knip.jsonc'), '{}\n')
    writeFileSync(join(cwd, KNIP_SUPPRESSIONS), suppressions([['src/a.ts', 'exports', 'foo']]))
    writeFileSync(join(cwd, CYCLES_FILE), cyclesText(['a -> b -> a']))
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-q', '-m', 'base')
    return cwd
  }
  const passingKnip = () => true

  it('passes when nothing changed', () => {
    const cwd = repo()
    const result = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(result).toMatchObject({ failed: false, notice: false })
    expect(result.text).toContain('nothing new against the base HEAD')
  })

  it('adds the help when Knip fails', () => {
    const cwd = repo()
    const result = main(['--base', 'HEAD'], { cwd, knip: () => false, cycles: () => ['a -> b -> a'] })
    expect(result.failed).toBe(true)
    expect(result.text).toContain('How to fix a Knip finding')
  })

  it('fails on a new cycle', () => {
    const cwd = repo()
    const result = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a', 'c -> d -> c'] })
    expect(result.failed).toBe(true)
    expect(result.text).toContain('New import cycles')
  })

  it('fails when a new finding is frozen by hand', () => {
    const cwd = repo()
    writeFileSync(join(cwd, KNIP_SUPPRESSIONS), suppressions([['src/a.ts', 'exports', 'foo'], ['src/b.ts', 'exports', 'bar']]))
    const result = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(result.failed).toBe(true)
    expect(result.text).toContain(`${KNIP_SUPPRESSIONS}: exports  src/b.ts  bar`)
  })

  it('allows a longer frozen list with a knip.jsonc change, with a notice', () => {
    const cwd = repo()
    writeFileSync(join(cwd, KNIP_SUPPRESSIONS), suppressions([['src/a.ts', 'exports', 'foo'], ['src/b.ts', 'exports', 'bar']]))
    writeFileSync(join(cwd, 'knip.jsonc'), '{ "entry": ["src/main.ts"] }\n')
    const result = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(result).toMatchObject({ failed: false, notice: true })
    expect(result.text).toContain('allowed by the config change')
  })

  it('freezes and prunes the cycle list', () => {
    const cwd = repo()
    const calls: string[][] = []
    const knip = (_cwd: string, extra: string[]) => (calls.push(extra), true)

    main(['--freeze'], { cwd, knip, cycles: () => ['c -> d -> c', 'a -> b -> a'] })
    expect(cycleEntries(readFileSync(join(cwd, CYCLES_FILE), 'utf8'))).toEqual(['a -> b -> a', 'c -> d -> c'])

    main(['--prune'], { cwd, knip, cycles: () => ['c -> d -> c', 'e -> f -> e'] })
    expect(cycleEntries(readFileSync(join(cwd, CYCLES_FILE), 'utf8'))).toEqual(['c -> d -> c'])
    expect(calls).toEqual([['--suppress-all'], ['--prune-suppressions']])
  })

  it('rejects a base that is not a commit', () => {
    const cwd = repo()
    expect(() => main(['--base', 'nope'], { cwd, knip: passingKnip, cycles: () => [] })).toThrow(/not a commit here/)
    expect(() => main(['--base'], { cwd, knip: passingKnip, cycles: () => [] })).toThrow(/needs a commit/)
  })
})
