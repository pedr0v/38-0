import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { EVERY_RULE, compareCounts, directiveRules, formatReport, suppressionEntries } from '../scripts/lint-baseline.mjs'

// scripts/lint-baseline.mjs fails the lint job when a rule has more suppressions than main.
// The directives below are built from parts: written whole, the script would count this file too.
const D = 'eslint-' + 'disable'
const root = resolve(import.meta.dirname, '..')

const json = (counts: Record<string, Record<string, number>>) => JSON.stringify(Object.fromEntries(
  Object.entries(counts).map(([file, rules]) => [file, Object.fromEntries(Object.entries(rules).map(([rule, count]) => [rule, { count }]))]),
))

describe('directiveRules', () => {
  it('reads line, next-line, block and file-wide directives with their rules', () => {
    const text = [
      `foo() // ${D}-line react-hooks/exhaustive-deps`,
      `// ${D}-next-line no-console, no-alert -- a reason, with a comma`,
      `/* ${D} @typescript-eslint/no-explicit-any */`,
      `/* ${D}-next-line`,
      '   no-var',
      '*/',
      `type T = any // ${D}-line @typescript-eslint/no-explicit-any -- untyped rows`,
    ].join('\n')
    expect(directiveRules(text).sort()).toEqual([
      '@typescript-eslint/no-explicit-any', '@typescript-eslint/no-explicit-any',
      'no-alert', 'no-console', 'no-var', 'react-hooks/exhaustive-deps',
    ])
  })

  it('counts a directive without rules as one that turns off every rule', () => {
    expect(directiveRules(`// ${D}-next-line\n/* ${D} */\nx() // ${D}-line -- why`)).toEqual([EVERY_RULE, EVERY_RULE, EVERY_RULE])
  })

  it('ignores eslint-enable, prose and look-alike words', () => {
    expect(directiveRules(`/* ${D} no-var */ /* eslint-enable no-var */\n// do not ${D} rules\n// ${D}d-thing`)).toEqual(['no-var'])
  })
})

describe('formatReport', () => {
  const base = suppressionEntries(json({ 'src/a.ts': { 'no-var': 2 } }), [['src/b.ts', `x() // ${D}-line no-alert`]])

  it('passes when every rule stays the same or goes down, and says how many fewer', () => {
    const same = formatReport('main', base, base)
    expect(same.failed).toBe(false)
    expect(same.text).toContain('Lint suppressions: 3 (2 in eslint-suppressions.json, 1 in eslint-disable comments); main has 3.')
    const fewer = formatReport('main', base, suppressionEntries(json({ 'src/a.ts': { 'no-var': 1 } }), []))
    expect(fewer).toMatchObject({ failed: false, notice: false })
    expect(fewer.text).toContain('2 fewer than the base.')
  })

  it('fails on a new eslint-disable comment and says where and how to fix it', () => {
    const current = suppressionEntries(json({ 'src/a.ts': { 'no-var': 2 } }), [
      ['src/b.ts', `x() // ${D}-line no-alert`],
      ['src/c.ts', `y() // ${D}-line no-alert`],
    ])
    const report = formatReport('main', base, current)
    expect(report.failed).toBe(true)
    expect(report.text).toContain('  no-alert: 1 -> 2')
    expect(report.text).toContain('  src/c.ts  no-alert  +1 (eslint-disable comment)')
    expect(report.text).toContain('Fix the code so the rule passes.')
    expect(report.text).toContain('npx eslint . --prune-suppressions')
  })

  it('fails on a new entry in eslint-suppressions.json', () => {
    const report = formatReport('main', base, suppressionEntries(json({ 'src/a.ts': { 'no-var': 3 } }), [['src/b.ts', `x() // ${D}-line no-alert`]]))
    expect(report.failed).toBe(true)
    expect(report.text).toContain('  src/a.ts  no-var  +1 (eslint-suppressions.json)')
  })

  it('fails when a fixed error of one rule pays for a new error of another', () => {
    const current = suppressionEntries(json({ 'src/a.ts': { 'no-var': 1, 'no-console': 1 } }), [['src/b.ts', `x() // ${D}-line no-alert`]])
    const report = formatReport('main', base, current)
    expect(report.failed).toBe(true)
    expect(report.text).toContain('  no-console: 0 -> 1')
    expect(report.text).not.toContain('no-var:')
  })

  it('passes when a file moves with its suppressions', () => {
    const moved = suppressionEntries(json({ 'src/renamed.ts': { 'no-var': 2 } }), [['src/b2.ts', `x() // ${D}-line no-alert`]])
    expect(formatReport('main', base, moved).failed).toBe(false)
  })

  it('lets a lint config change add to eslint-suppressions.json, with a notice, but never a comment', () => {
    const frozen = suppressionEntries(json({ 'src/a.ts': { 'no-var': 2, 'new-rule': 5 } }), [['src/b.ts', `x() // ${D}-line no-alert`]])
    const allowed = formatReport('main', base, frozen, { configChanged: true })
    expect(allowed).toMatchObject({ failed: false, notice: true })
    expect(allowed.text).toContain('  new-rule: 0 -> 5')
    expect(allowed.text).toContain('Allowed: this change edits eslint.config.js or package-lock.json.')
    expect(formatReport('main', base, frozen).failed).toBe(true)

    const comment = suppressionEntries(json({ 'src/a.ts': { 'no-var': 2 } }), [['src/b.ts', `x() // ${D}-line no-alert\ny() // ${D}-line no-alert`]])
    expect(formatReport('main', base, comment, { configChanged: true }).failed).toBe(true)
  })

  it('lists each place once, only for the rules that went up', () => {
    const current = suppressionEntries(json({ 'src/a.ts': { 'no-var': 1 }, 'src/d.ts': { 'no-var': 2 } }), [['src/b.ts', `x() // ${D}-line no-alert`]])
    expect(compareCounts(base, current).places).toEqual([{ file: 'src/d.ts', rule: 'no-var', source: 'json', added: 2 }])
  })

  it('rejects a suppressions file it cannot read', () => {
    expect(() => suppressionEntries('{', [])).toThrow('eslint-suppressions.json is not valid JSON')
    expect(() => suppressionEntries(JSON.stringify({ 'src/a.ts': { 'no-var': {} } }), [])).toThrow('src/a.ts no-var has no valid count')
  })
})

describe('the script on a git repository', () => {
  const dirs: string[] = []
  afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

  function repo() {
    const dir = mkdtempSync(join(tmpdir(), 'lint-baseline-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'src'))
    mkdirSync(join(dir, 'scripts'))
    cpSync(join(root, 'scripts/lint-baseline.mjs'), join(dir, 'scripts/lint-baseline.mjs'))
    writeFileSync(join(dir, 'eslint-suppressions.json'), json({ 'src/a.ts': { 'no-var': 2 } }))
    writeFileSync(join(dir, 'eslint.config.js'), 'export default []\n')
    writeFileSync(join(dir, 'src/a.ts'), `var a = 1\nvar b = 2\nx() // ${D}-line no-alert\n`)
    writeFileSync(join(dir, 'README.md'), `// ${D}-line no-alert\n`)
    git(dir, 'init', '--quiet', '--initial-branch=main')
    git(dir, 'add', '-A')
    git(dir, 'commit', '--quiet', '-m', 'base')
    return dir
  }

  const run = (cwd: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, ['scripts/lint-baseline.mjs', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } })
    return { status: result.status, out: result.stdout + result.stderr }
  }

  it('compares the working tree with the base and skips documents', () => {
    const dir = repo()
    expect(run(dir, '--base', 'HEAD')).toMatchObject({ status: 0 })
    expect(run(dir, '--base', 'HEAD').out).toContain('Lint suppressions: 3 (2 in eslint-suppressions.json, 1 in eslint-disable comments)')

    // An untracked file counts too: a local run sees a new file before it is committed.
    writeFileSync(join(dir, 'src/new.ts'), `y() // ${D}-line no-alert\n`)
    const raised = run(dir, '--base', 'HEAD')
    expect(raised.status).toBe(1)
    expect(raised.out).toContain('src/new.ts  no-alert  +1 (eslint-disable comment)')
  })

  it('reads the base from git and passes once the new comment is committed and removed again', () => {
    const dir = repo()
    writeFileSync(join(dir, 'src/a.ts'), `var a = 1\nvar b = 2\nx() // ${D}-line no-alert\ny() // ${D}-line no-alert\n`)
    git(dir, 'commit', '--quiet', '-am', 'second comment')
    writeFileSync(join(dir, 'src/a.ts'), `var a = 1\nvar b = 2\nx() // ${D}-line no-alert\n`)
    expect(run(dir, '--base', 'HEAD').out).toContain('1 fewer than the base.')
    expect(run(dir, '--base', 'HEAD^').status).toBe(0)
  })

  it('allows new entries in eslint-suppressions.json only with a lint config change', () => {
    const dir = repo()
    writeFileSync(join(dir, 'eslint-suppressions.json'), json({ 'src/a.ts': { 'no-var': 2, 'new-rule': 1 } }))
    expect(run(dir, '--base', 'HEAD').status).toBe(1)
    writeFileSync(join(dir, 'eslint.config.js'), 'export default [{ rules: { "new-rule": "error" } }]\n')
    const allowed = run(dir, '--base', 'HEAD')
    expect(allowed.status).toBe(0)
    expect(allowed.out).toContain('Allowed: this change edits eslint.config.js')
  })

  it('exits 2 when the base is not there', () => {
    const missing = run(repo(), '--base', 'no-such-commit')
    expect(missing.status).toBe(2)
    expect(missing.out).toContain('The base no-such-commit is not a commit here.')
  })

  it('runs on this repository', () => {
    const result = run(root, '--base', 'HEAD')
    expect(result.out).toMatch(/^Lint suppressions: \d+ \(\d+ in eslint-suppressions\.json, \d+ in eslint-disable comments\)/)
  })
})
