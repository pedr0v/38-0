import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { GROWTH_FILE } from '../scripts/baseline-growth.mjs'
import { EVERY_RULE, compareCounts, directiveRules, formatReport, suppressionEntries } from '../scripts/lint-baseline.mjs'

// scripts/lint-baseline.mjs fails the lint job when a rule has more suppressions than main.
// The directives below are built from parts: written whole, the script would count this file too.
const D = 'eslint-' + 'disable'
const C = '/' + '* eslint'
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

  it('reads a block directive with a newline after the comment start', () => {
    expect(directiveRules(`/*\n ${D} @typescript-eslint/no-explicit-any\n*/\n/*\n\t${D}-next-line no-var */`))
      .toEqual(['@typescript-eslint/no-explicit-any', 'no-var'])
  })

  it('ends the rule list at two or more dashes, as ESLint does', () => {
    expect(directiveRules(`x() // ${D}-line no-console --- why\n/* ${D} no-var ---- why */`)).toEqual(['no-console', 'no-var'])
  })

  it('counts a rule that an inline config comment turns off or gives options', () => {
    const text = [
      `${C} @typescript-eslint/no-explicit-any: "off" */`,
      `${C} no-console: 0, no-alert: ["off"], max-lines: ["error", { max: 9999, skipBlankLines: true }] -- why */`,
      `${C}\n  "no-var": 'off'\n*/`,
    ].join('\n')
    expect(directiveRules(text).sort()).toEqual(['@typescript-eslint/no-explicit-any', 'max-lines', 'no-alert', 'no-console', 'no-var'])
  })

  it('counts inline config written as one object, as ESLint reads it', () => {
    const text = [
      `${C} {"@typescript-eslint/no-explicit-any": "off"} */`,
      `${C} {'no-console': 'off'} -- why */`,
      `${C}\n  {\n    "no-var": ["error", { "x": 1 }],\n    "eqeqeq": "error"\n  }\n*/`,
    ].join('\n')
    expect(directiveRules(text).sort()).toEqual(['@typescript-eslint/no-explicit-any', 'no-console', 'no-var'])
  })

  it('counts inline config without spaces', () => {
    expect(directiveRules('/' + '*eslint no-var:0*/')).toEqual(['no-var'])
  })

  it('does not count inline config that only turns a rule on, other eslint comments or line comments', () => {
    const text = [
      `${C} eqeqeq: "error", no-var: 2, no-alert: ["warn"] */`,
      '/' + '*eslint-env node*/',
      '/' + '* eslint-enable no-var */',
      '// eslint no-console: "off"',
    ].join('\n')
    expect(directiveRules(text)).toEqual([])
  })
})

const SUPPRESSIONS = 'eslint-suppressions.json'
const declaration = (added: number) => ({ list: SUPPRESSIONS, added, reason: 'new rule turned on' })

describe('formatReport', () => {
  const base = suppressionEntries(json({ 'src/a.ts': { 'no-var': 2 } }), [['src/b.ts', `x() // ${D}-line no-alert`]])

  it('passes when every rule stays the same or goes down, and says how many fewer', () => {
    const same = formatReport('main', base, base)
    expect(same.failed).toBe(false)
    expect(same.text).toContain('Lint suppressions: 3 (2 in eslint-suppressions.json, 1 in eslint comments); main has 3.')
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
    expect(report.text).toContain('  src/c.ts  no-alert  +1 (eslint comment)')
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
    const allowed = formatReport('main', base, frozen, { configChanged: true, declared: [declaration(5)] })
    expect(allowed).toMatchObject({ failed: false, notice: true })
    expect(allowed.text).toContain('  new-rule: 0 -> 5')
    expect(allowed.text).toContain('This change edits eslint.config.js, eslint-rules or package-lock.json, and the new entries in')
    expect(allowed.text).toContain(`Declared in ${GROWTH_FILE}: ${SUPPRESSIONS} +5, new rule turned on`)
    expect(formatReport('main', base, frozen, { declared: [declaration(5)] }).failed).toBe(true)

    const comment = suppressionEntries(json({ 'src/a.ts': { 'no-var': 2 } }), [['src/b.ts', `x() // ${D}-line no-alert\ny() // ${D}-line no-alert`]])
    expect(formatReport('main', base, comment, { configChanged: true, declared: [declaration(1)] }).failed).toBe(true)
  })

  it('fails when a lint config change adds entries without declaring their number, and teaches the fix', () => {
    const frozen = suppressionEntries(json({ 'src/a.ts': { 'no-var': 3, 'new-rule': 5 } }), [['src/b.ts', `x() // ${D}-line no-alert`]])
    const report = formatReport('main', base, frozen, { configChanged: true })
    expect(report).toMatchObject({ failed: true, notice: true })
    expect(report.text).toContain(`{ "list": "${SUPPRESSIONS}", "added": 6, "reason": "" }`)
    expect(formatReport('main', base, frozen, { configChanged: true, declared: [declaration(5)] }).failed).toBe(true)
    expect(formatReport('main', base, frozen, { configChanged: true, declared: [declaration(5), declaration(1)] }).failed).toBe(false)
    expect(formatReport('main', base, base, { declared: [declaration(5)] })).toMatchObject({ failed: true, notice: false })
  })

  it('fails a lint config change that adds to eslint-suppressions.json in files it adds or edits', () => {
    const grown = suppressionEntries(json({ 'src/a.ts': { 'no-var': 2 }, 'src/zznew.ts': { 'no-var': 3 } }), [['src/b.ts', `x() // ${D}-line no-alert`]])
    const added = formatReport('main', base, grown, { configChanged: true, changedFiles: ['package-lock.json', 'src/zznew.ts'], declared: [declaration(3)] })
    expect(added.failed).toBe(true)
    expect(added.text).toContain('  src/zznew.ts  no-var  +3 (eslint-suppressions.json)')

    const edited = suppressionEntries(json({ 'src/a.ts': { 'no-var': 3 } }), [['src/b.ts', `x() // ${D}-line no-alert`]])
    expect(formatReport('main', base, edited, { configChanged: true, changedFiles: ['eslint.config.js', 'src/a.ts'], declared: [declaration(1)] }).failed).toBe(true)
    expect(formatReport('main', base, edited, { configChanged: true, changedFiles: ['eslint.config.js'], declared: [declaration(1)] }).failed).toBe(false)
  })

  it('lets a file that a lint config change renames keep its entries', () => {
    const renamed = suppressionEntries(json({ 'src/renamed.ts': { 'no-var': 2 } }), [['src/b.ts', `x() // ${D}-line no-alert`]])
    expect(formatReport('main', base, renamed, { configChanged: true, changedFiles: ['eslint.config.js', 'src/a.ts', 'src/renamed.ts'] }).failed).toBe(false)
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
    for (const file of ['scripts/lint-baseline.mjs', 'scripts/baseline-growth.mjs', 'scripts/ci-metrics-raw.mjs']) cpSync(join(root, file), join(dir, file))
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

  const declare = (cwd: string, ...growth: object[]) => writeFileSync(join(cwd, GROWTH_FILE), JSON.stringify({ version: 1, growth }))

  it('compares the working tree with the base and skips documents', () => {
    const dir = repo()
    expect(run(dir, '--base', 'HEAD')).toMatchObject({ status: 0 })
    expect(run(dir, '--base', 'HEAD').out).toContain('Lint suppressions: 3 (2 in eslint-suppressions.json, 1 in eslint comments)')

    // An untracked file counts too: a local run sees a new file before it is committed.
    writeFileSync(join(dir, 'src/new.ts'), `y() // ${D}-line no-alert\n`)
    const raised = run(dir, '--base', 'HEAD')
    expect(raised.status).toBe(1)
    expect(raised.out).toContain('src/new.ts  no-alert  +1 (eslint comment)')
  })

  it('reads the base from git and passes once the new comment is committed and removed again', () => {
    const dir = repo()
    writeFileSync(join(dir, 'src/a.ts'), `var a = 1\nvar b = 2\nx() // ${D}-line no-alert\ny() // ${D}-line no-alert\n`)
    git(dir, 'commit', '--quiet', '-am', 'second comment')
    writeFileSync(join(dir, 'src/a.ts'), `var a = 1\nvar b = 2\nx() // ${D}-line no-alert\n`)
    expect(run(dir, '--base', 'HEAD').out).toContain('1 fewer than the base.')
    expect(run(dir, '--base', 'HEAD^').status).toBe(0)
  })

  it('allows new entries in eslint-suppressions.json only with a lint config change that declares them', () => {
    const dir = repo()
    writeFileSync(join(dir, 'eslint-suppressions.json'), json({ 'src/a.ts': { 'no-var': 2, 'new-rule': 1 } }))
    expect(run(dir, '--base', 'HEAD').status).toBe(1)
    writeFileSync(join(dir, 'eslint.config.js'), 'export default [{ rules: { "new-rule": "error" } }]\n')
    expect(run(dir, '--base', 'HEAD').status).toBe(1)
    declare(dir, declaration(1))
    const allowed = run(dir, '--base', 'HEAD')
    expect(allowed.status).toBe(0)
    expect(allowed.out).toContain('This change edits eslint.config.js')

    // Once in the base, the declaration does not cover the next growth.
    git(dir, 'add', '-A')
    git(dir, 'commit', '--quiet', '-m', 'declared')
    expect(run(dir, '--base', 'HEAD').status).toBe(0)
    writeFileSync(join(dir, SUPPRESSIONS), json({ 'src/a.ts': { 'no-var': 2, 'new-rule': 2 } }))
    writeFileSync(join(dir, 'eslint.config.js'), 'export default [{ rules: { "new-rule": "warn" } }]\n')
    expect(run(dir, '--base', 'HEAD').status).toBe(1)
    declare(dir, declaration(1), declaration(1))
    expect(run(dir, '--base', 'HEAD').status).toBe(0)
  })

  it('exits 2 with the reason when the declaration is not valid', () => {
    const dir = repo()
    declare(dir, { ...declaration(1), reason: ' ' })
    const result = run(dir, '--base', 'HEAD')
    expect(result.status).toBe(2)
    expect(result.out.trim()).toBe(`lint-baseline: ${GROWTH_FILE}: growth[0] needs a "reason".`)
  })

  it('counts a change to the local plugin as a lint config change', () => {
    const dir = repo()
    mkdirSync(join(dir, 'eslint-rules'))
    writeFileSync(join(dir, 'eslint-rules/plugin.mjs'), 'export default { rules: {} }\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '--quiet', '-m', 'plugin')
    writeFileSync(join(dir, 'eslint-suppressions.json'), json({ 'src/a.ts': { 'no-var': 2, 'local/new-rule': 1 } }))
    expect(run(dir, '--base', 'HEAD').status).toBe(1)
    writeFileSync(join(dir, 'eslint-rules/plugin.mjs'), 'export default { rules: { "new-rule": {} } }\n')
    declare(dir, declaration(1))
    expect(run(dir, '--base', 'HEAD').status).toBe(0)
  })

  it('fails on an inline config comment and on a block directive with a newline after the comment start', () => {
    const dir = repo()
    writeFileSync(join(dir, 'src/b.ts'), `${C} @typescript-eslint/no-explicit-any: "off" */\nexport const x: any = 1\n`)
    const config = run(dir, '--base', 'HEAD')
    expect(config.status).toBe(1)
    expect(config.out).toContain('src/b.ts  @typescript-eslint/no-explicit-any  +1 (eslint comment)')

    writeFileSync(join(dir, 'src/b.ts'), `/*\n ${D} @typescript-eslint/no-explicit-any\n*/\nexport const x: any = 1\n`)
    const block = run(dir, '--base', 'HEAD')
    expect(block.status).toBe(1)
    expect(block.out).toContain('src/b.ts  @typescript-eslint/no-explicit-any  +1 (eslint comment)')
  })

  it('fails a lockfile edit that adds entries for a new file, and allows entries for files it does not touch', () => {
    const dir = repo()
    writeFileSync(join(dir, 'package-lock.json'), '{}\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '--quiet', '-m', 'lockfile')
    writeFileSync(join(dir, 'package-lock.json'), '{}\n\n')
    writeFileSync(join(dir, 'src/zznew.ts'), 'export const x: any = 1\n')
    writeFileSync(join(dir, 'eslint-suppressions.json'), json({ 'src/a.ts': { 'no-var': 2 }, 'src/zznew.ts': { '@typescript-eslint/no-explicit-any': 3 } }))
    const newFile = run(dir, '--base', 'HEAD')
    expect(newFile.status).toBe(1)
    expect(newFile.out).toContain('src/zznew.ts  @typescript-eslint/no-explicit-any  +3 (eslint-suppressions.json)')

    rmSync(join(dir, 'src/zznew.ts'))
    writeFileSync(join(dir, 'eslint-suppressions.json'), json({ 'src/a.ts': { 'no-var': 2, '@typescript-eslint/no-explicit-any': 3 } }))
    declare(dir, declaration(3))
    expect(run(dir, '--base', 'HEAD').status).toBe(0)
    writeFileSync(join(dir, 'src/a.ts'), `var a = 1\nvar b = 2\nx() // ${D}-line no-alert\nexport {}\n`)
    expect(run(dir, '--base', 'HEAD').status).toBe(1)
  })

  it('fails a lockfile edit that adds entries for a new file whose name is not ASCII', () => {
    const dir = repo()
    writeFileSync(join(dir, 'package-lock.json'), '{}\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '--quiet', '-m', 'lockfile')
    writeFileSync(join(dir, 'package-lock.json'), '{}\n\n')
    writeFileSync(join(dir, 'src/ação.ts'), 'export const x: any = 1\n')
    writeFileSync(join(dir, 'eslint-suppressions.json'), json({ 'src/a.ts': { 'no-var': 2 }, 'src/ação.ts': { '@typescript-eslint/no-explicit-any': 3 } }))
    const result = run(dir, '--base', 'HEAD')
    expect(result.status).toBe(1)
    expect(result.out).toContain('src/ação.ts  @typescript-eslint/no-explicit-any  +3 (eslint-suppressions.json)')

    // The same once committed: the name comes from git diff, not from the untracked list.
    git(dir, 'add', '-A')
    git(dir, 'commit', '--quiet', '-m', 'new file')
    expect(run(dir, '--base', 'HEAD^').status).toBe(1)
  })

  it('lets a lint config change rename a file with its entries', () => {
    const dir = repo()
    git(dir, 'mv', 'src/a.ts', 'src/moved.ts')
    writeFileSync(join(dir, 'eslint-suppressions.json'), json({ 'src/moved.ts': { 'no-var': 2, 'new-rule': 1 } }))
    writeFileSync(join(dir, 'eslint.config.js'), 'export default [{ rules: { "new-rule": "error" } }]\n')
    const result = run(dir, '--base', 'HEAD')
    expect(result.out).not.toContain('no-var')
    expect(result.status).toBe(1)
    writeFileSync(join(dir, 'eslint-suppressions.json'), json({ 'src/moved.ts': { 'no-var': 2 } }))
    expect(run(dir, '--base', 'HEAD').status).toBe(0)
  })

  it('exits 2 when the base is not there', () => {
    const missing = run(repo(), '--base', 'no-such-commit')
    expect(missing.status).toBe(2)
    expect(missing.out).toContain('The base no-such-commit is not a commit here.')
  })

  it('runs on this repository', () => {
    const result = run(root, '--base', 'HEAD')
    expect(result.out).toMatch(/^Lint suppressions: \d+ \(\d+ in eslint-suppressions\.json, \d+ in eslint comments\)/)
  })
})
