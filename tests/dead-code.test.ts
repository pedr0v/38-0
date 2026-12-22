import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { GROWTH_FILE } from '../scripts/baseline-growth.mjs'
import {
  CYCLES_FILE, DeadCodeError, KNIP_CONFIG_LOCATIONS, KNIP_SUPPRESSIONS, compareCycles, cycleEntries, cycleKey, cycleKeys, cyclesText,
  formatCycles, formatGrowth, formatTags, frozenGrowth, knipEntries, main, splitGrowth, tagCounts,
} from '../scripts/dead-code.mjs'

// scripts/dead-code.mjs fails the lint job on new dead code or a new import cycle. Knip and dpdm
// are replaced here by stubs: their own tests cover what they find.
// The JSDoc tags are built from parts: written whole, the script would count this file too.
const PUBLIC = '@' + 'public'
const BETA = '@' + 'beta'
const ALIAS = '@' + 'alias'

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

    const declared = [
      { list: KNIP_SUPPRESSIONS, added: 1, reason: 'new entry file' },
      { list: CYCLES_FILE, added: 1, reason: 'new alias' },
    ]
    const allowed = formatGrowth('main', growth, true, new Set(), declared)
    expect(allowed).toMatchObject({ failed: false, notice: true })
    expect(allowed.lines.join('\n')).toContain('The review must check')
    expect(allowed.lines.join('\n')).toContain(`Declared in ${GROWTH_FILE}: ${CYCLES_FILE} +1, new alias`)
    expect(formatGrowth('main', growth, false, new Set(), declared).failed).toBe(true)
  })

  it('fails when a config change grows a frozen list without declaring it, and teaches the fix', () => {
    const growth = { knip: ['exports  src/b.ts  bar', 'exports  src/c.ts  baz'], cycles: [] }
    const report = formatGrowth('main', growth, true)
    expect(report).toMatchObject({ failed: true, notice: true })
    expect(report.lines.join('\n')).toContain(`{ "list": "${KNIP_SUPPRESSIONS}", "added": 2, "reason": "" }`)

    const other = [{ list: CYCLES_FILE, added: 2, reason: 'wrong list' }]
    expect(formatGrowth('main', growth, true, new Set(), other).failed).toBe(true)
  })

  it('says nothing when the lists only shrink', () => {
    const growth = frozenGrowth({ knip: ['x'], cycles: ['y'] }, { knip: [], cycles: [] })
    expect(formatGrowth('main', growth, false)).toEqual({ failed: false, notice: false, lines: [] })
  })

  it('does not let a config change explain new entries in files the change adds or edits', () => {
    const growth = {
      knip: ['exports  src/new.ts  foo', 'types  src/old.ts  Bar', 'devDependencies  package.json  left-pad'],
      cycles: ['src/new.ts -> src/x.ts -> src/new.ts', 'src/p.ts -> src/q.ts -> src/p.ts'],
    }
    const touched = new Set(['src/new.ts', 'package.json'])
    expect(splitGrowth(growth, touched)).toEqual({
      allowed: { knip: ['types  src/old.ts  Bar'], cycles: ['src/p.ts -> src/q.ts -> src/p.ts'] },
      blocked: {
        knip: ['exports  src/new.ts  foo', 'devDependencies  package.json  left-pad'],
        cycles: ['src/new.ts -> src/x.ts -> src/new.ts'],
      },
    })
    // Declaring all of it does not help: only the entries outside the touched files may be declared.
    const report = formatGrowth('main', growth, true, touched, [
      { list: KNIP_SUPPRESSIONS, added: 1, reason: 'config' },
      { list: CYCLES_FILE, added: 1, reason: 'config' },
    ])
    expect(report).toMatchObject({ failed: true, notice: true })
    const text = report.lines.join('\n')
    expect(text).toMatch(/in files this change adds or edits:\n {2}\.knip-suppressions\.json: exports {2}src\/new\.ts {2}foo\n/)
    expect(text).toContain(`${CYCLES_FILE}: src/new.ts -> src/x.ts -> src/new.ts`)
    expect(text).toMatch(/This change edits .*, which may explain 2 new entries in files it does not touch:\n {2}\.knip-suppressions\.json: types {2}src\/old\.ts {2}Bar\n/)
  })

  it('matches a Knip entry by its whole file name', () => {
    const { blocked } = splitGrowth({ knip: ['exports  src/a.tsx  foo', 'exports  src/a.ts  bar'], cycles: [] }, new Set(['src/a.ts']))
    expect(blocked.knip).toEqual(['exports  src/a.ts  bar'])
  })

  it('counts the tags that hide an export from Knip, per file', () => {
    const output = [
      `src/a.ts\0${PUBLIC} `,
      `src/a.ts\0${PUBLIC}`,
      `src/ação.ts\0${BETA}\n`,
      'src/b.ts\0@internal ',
    ].join('\n')
    expect(tagCounts(output)).toEqual(new Map([['src/a.ts\0public', 2], ['src/ação.ts\0beta', 1]]))
    expect(tagCounts(`abc123:src/c.ts\0${ALIAS}`, 'abc123:')).toEqual(new Map([['src/c.ts\0alias', 1]]))
  })

  it('fails when a tag occurs more often than in the base, and teaches the fix', () => {
    const base = new Map([['src/a.ts\0public', 1]])
    const moved = formatTags('main', base, new Map([['src/b.ts\0public', 1]]))
    expect(moved).toEqual({ failed: false, lines: [] })

    const report = formatTags('main', base, new Map([['src/a.ts\0public', 1], ['src/b.ts\0public', 1], ['src/b.ts\0beta', 2]]))
    expect(report.failed).toBe(true)
    const text = report.lines.join('\n')
    expect(text).toContain(`  ${PUBLIC}: 1 -> 2\n  ${BETA}: 0 -> 2`)
    expect(text).toContain(`  src/b.ts  ${BETA}  +2\n  src/b.ts  ${PUBLIC}  +1`)
    expect(text).not.toContain('src/a.ts')
    expect(text).toContain('Delete the tag')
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

  const declare = (cwd: string, ...growth: Array<{ list: string, added: number, reason: string }>) =>
    writeFileSync(join(cwd, GROWTH_FILE), JSON.stringify({ version: 1, growth }))

  it('allows a longer frozen list with a knip.jsonc change that declares it, with a notice', () => {
    const cwd = repo()
    writeFileSync(join(cwd, KNIP_SUPPRESSIONS), suppressions([['src/a.ts', 'exports', 'foo'], ['src/b.ts', 'exports', 'bar']]))
    writeFileSync(join(cwd, 'knip.jsonc'), '{ "entry": ["src/main.ts"] }\n')
    const check = () => main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(check()).toMatchObject({ failed: true, notice: true })
    const first = { list: KNIP_SUPPRESSIONS, added: 1, reason: 'src/main.ts is the only entry' }
    declare(cwd, first)
    expect(check()).toMatchObject({ failed: false, notice: true })
    expect(check().text).toContain(`declared in ${GROWTH_FILE}`)
    declare(cwd, { ...first, added: 2 })
    expect(check().failed).toBe(true)

    // Once in the base, the declaration does not cover the next growth.
    declare(cwd, first)
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-q', '-m', 'declared')
    expect(check()).toMatchObject({ failed: false, notice: false })
    writeFileSync(join(cwd, KNIP_SUPPRESSIONS), suppressions([['src/a.ts', 'exports', 'foo'], ['src/b.ts', 'exports', 'bar'], ['src/c.ts', 'exports', 'baz']]))
    writeFileSync(join(cwd, 'knip.jsonc'), '{ "entry": ["src/other.ts"] }\n')
    expect(check().failed).toBe(true)
    declare(cwd, first, first)
    expect(check()).toMatchObject({ failed: false, notice: true })
  })

  it('freezes and prunes the cycle list', () => {
    const cwd = repo()
    const calls: string[][] = []
    const knip = (_cwd: string, extra: string[] = []) => (calls.push(extra), true)

    main(['--freeze'], { cwd, knip, cycles: () => ['c -> d -> c', 'a -> b -> a'] })
    expect(cycleEntries(readFileSync(join(cwd, CYCLES_FILE), 'utf8'))).toEqual(['a -> b -> a', 'c -> d -> c'])

    main(['--prune'], { cwd, knip, cycles: () => ['c -> d -> c', 'e -> f -> e'] })
    expect(cycleEntries(readFileSync(join(cwd, CYCLES_FILE), 'utf8'))).toEqual(['c -> d -> c'])
    expect(calls).toEqual([['--suppress-all'], ['--prune-suppressions']])
  })

  /** `repo()` with src/old.ts committed, then a knip.jsonc edit in the working tree. */
  const configChange = () => {
    const cwd = repo()
    mkdirSync(join(cwd, 'src'))
    writeFileSync(join(cwd, 'src/old.ts'), 'export const old = 1\n')
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-q', '-m', 'old')
    writeFileSync(join(cwd, 'knip.jsonc'), '{ "entry": ["src/main.ts"] }\n')
    return cwd
  }
  const freezeKnip = (cwd: string, ...extra: Array<[string, string, string]>) =>
    writeFileSync(join(cwd, KNIP_SUPPRESSIONS), suppressions([['src/a.ts', 'exports', 'foo'], ...extra]))

  it('fails a config change that freezes a finding in a file it adds, edits or renames', () => {
    const cwd = configChange()
    writeFileSync(join(cwd, 'src/zzDead.ts'), 'export const zzDead = 1\n')
    freezeKnip(cwd, ['src/zzDead.ts', 'exports', 'zzDead'])
    const added = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(added.failed).toBe(true)
    expect(added.text).toContain(`in files this change adds or edits:\n  ${KNIP_SUPPRESSIONS}: exports  src/zzDead.ts  zzDead`)

    // The same once committed, and for a file the change only edits.
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-q', '-m', 'dead')
    expect(main(['--base', 'HEAD^'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] }).failed).toBe(true)
    writeFileSync(join(cwd, 'src/old.ts'), 'export const old = 2\n')
    writeFileSync(join(cwd, 'knip.jsonc'), '{ "entry": ["src/other.ts"] }\n')
    freezeKnip(cwd, ['src/zzDead.ts', 'exports', 'zzDead'], ['src/old.ts', 'exports', 'old'])
    const edited = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(edited.failed).toBe(true)
    expect(edited.text).toContain(`${KNIP_SUPPRESSIONS}: exports  src/old.ts  old`)

    const renamed = configChange()
    git(renamed, 'mv', 'src/old.ts', 'src/moved.ts')
    freezeKnip(renamed, ['src/moved.ts', 'exports', 'old'])
    expect(main(['--base', 'HEAD'], { cwd: renamed, knip: passingKnip, cycles: () => ['a -> b -> a'] }).failed).toBe(true)
  })

  it('fails a config change that freezes a cycle through a file it adds or edits', () => {
    const cwd = configChange()
    writeFileSync(join(cwd, 'src/old.ts'), "import './new.ts'\nexport const old = 1\n")
    writeFileSync(join(cwd, CYCLES_FILE), cyclesText(['a -> b -> a', 'src/new.ts -> src/old.ts -> src/new.ts']))
    const result = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a', 'src/new.ts -> src/old.ts -> src/new.ts'] })
    expect(result.failed).toBe(true)
    expect(result.text).toContain(`in files this change adds or edits:\n  ${CYCLES_FILE}: src/new.ts -> src/old.ts -> src/new.ts`)
  })

  it('still allows a config change to freeze findings in files it does not touch', () => {
    const cwd = configChange()
    freezeKnip(cwd, ['src/old.ts', 'exports', 'old'])
    declare(cwd, { list: KNIP_SUPPRESSIONS, added: 1, reason: 'src/main.ts is the only entry' })
    const result = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(result).toMatchObject({ failed: false, notice: true })
  })

  it('counts a package.json edit as a config change, with a notice', () => {
    const cwd = repo()
    writeFileSync(join(cwd, 'package.json'), '{ "name": "app" }\n')
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-q', '-m', 'manifest')
    writeFileSync(join(cwd, 'package.json'), '{ "name": "app", "scripts": { "start": "node src/main.ts" } }\n')
    freezeKnip(cwd, ['src/old.ts', 'exports', 'old'])
    declare(cwd, { list: KNIP_SUPPRESSIONS, added: 1, reason: 'the start script' })
    const result = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(result).toMatchObject({ failed: false, notice: true })
    expect(result.text).toContain('This change edits knip.jsonc, package.json or package-lock.json, which may explain 1 new entries')

    // The manifest is a file the change edits: a dependency it adds and freezes still fails.
    freezeKnip(cwd, ['src/old.ts', 'exports', 'old'], ['package.json', 'devDependencies', 'left-pad'])
    const dependency = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(dependency.failed).toBe(true)
    expect(dependency.text).toContain(`in files this change adds or edits:\n  ${KNIP_SUPPRESSIONS}: devDependencies  package.json  left-pad`)
  })

  it('names a new file with non-ASCII characters as the frozen list does', () => {
    const cwd = configChange()
    writeFileSync(join(cwd, 'src/ação.ts'), 'export const acao = 1\n')
    freezeKnip(cwd, ['src/ação.ts', 'exports', 'acao'])
    expect(main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] }).failed).toBe(true)
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-q', '-m', 'acao')
    expect(main(['--base', 'HEAD^'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] }).failed).toBe(true)
  })

  it('fails when a tag that hides an export from Knip is added, also with a config change', () => {
    const cwd = configChange()
    writeFileSync(join(cwd, 'src/ação.ts'), `/**\n * Kept for later.\n * ${PUBLIC}\n */\nexport const acao = 1\n`)
    const result = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
    expect(result.failed).toBe(true)
    expect(result.text).toContain(`  ${PUBLIC}: 0 -> 1`)
    expect(result.text).toContain(`  src/ação.ts  ${PUBLIC}  +1`)

    // A tag already in the base may stay, and a word that only starts like a tag does not count.
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-q', '-m', 'tag')
    writeFileSync(join(cwd, 'src/old.ts'), `// ${PUBLIC}-ish, ${BETA}ta\nexport const old = 1\n`)
    expect(main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] }).failed).toBe(false)
  })

  it('fails on a Knip config outside knip.jsonc and teaches the fix, before Knip runs', () => {
    const knip = () => {
      throw new Error('Knip must not run')
    }
    for (const file of KNIP_CONFIG_LOCATIONS.filter(name => name !== 'knip.jsonc')) {
      const cwd = repo()
      writeFileSync(join(cwd, file), '{ "ignore": ["src/zzOrphan.ts"] }\n')
      for (const argv of [['--base', 'HEAD'], ['--prune'], ['--freeze']]) {
        const result = main(argv, { cwd, knip, cycles: () => ['a -> b -> a'] })
        expect(result.failed).toBe(true)
        expect(result.text).toContain(`Knip config outside knip.jsonc:\n  ${file}`)
        expect(result.text).toContain('move these settings into knip.jsonc')
      }
    }
  })

  it('fails on a knip key in package.json, also an empty one', () => {
    const cwd = repo()
    writeFileSync(join(cwd, 'package.json'), '{ "name": "app" }\n')
    expect(main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] }).failed).toBe(false)
    for (const knip of ['{ "ignoreIssues": { "src/zzOrphan.ts": ["files"] } }', '{}', 'null']) {
      writeFileSync(join(cwd, 'package.json'), `{ "name": "app", "knip": ${knip} }\n`)
      const result = main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => ['a -> b -> a'] })
      expect(result.failed).toBe(true)
      expect(result.text).toContain('  package.json#knip')
    }
    writeFileSync(join(cwd, 'package.json'), '{')
    expect(() => main(['--base', 'HEAD'], { cwd, knip: passingKnip, cycles: () => [] })).toThrow(/package.json is not valid JSON/)
  })

  it('knows every config file that Knip reads', () => {
    const constants = readFileSync(join(__dirname, '../node_modules/knip/dist/constants.js'), 'utf8')
    const list = /KNIP_CONFIG_LOCATIONS = \[([^\]]*)\]/.exec(constants)?.[1]
    expect(list).toBeDefined()
    expect([...list!.matchAll(/'([^']+)'/g)].map(match => match[1])).toEqual(KNIP_CONFIG_LOCATIONS)
  })

  it('rejects a base that is not a commit', () => {
    const cwd = repo()
    expect(() => main(['--base', 'nope'], { cwd, knip: passingKnip, cycles: () => [] })).toThrow(/not a commit here/)
    expect(() => main(['--base'], { cwd, knip: passingKnip, cycles: () => [] })).toThrow(/needs a commit/)
  })
})
