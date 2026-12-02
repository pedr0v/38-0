import type { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  DENO_IMPORT_MAP,
  DENO_LOCKFILE,
  DENO_MODULE_FLAGS,
  denoEntrypoints,
  filesUnder,
  functionEntrypoints,
  runDenoCommand,
  writtenFiles,
} from '../scripts/denoModules.mjs'

// The `functions` job of CI went red on a commit that changed nothing: esm.sh served a tslib.mjs
// whose hash was not the one of deno.lock (a new build under the same URL), and Deno stopped with an
// integrity failure. The job downloaded that file on every run, because the cache it restored had
// been saved before the step that needs it existed. These tests pin the three parts of the fix:
// supabase-js comes from node_modules in the Deno commands of the tests and of CI, not from esm.sh
// (scripts/deno-import-map.json), the Deno commands of CI say when they downloaded a file
// (scripts/denoModules.mjs), and the workflow keeps what they downloaded and checked
// (.github/workflows/ci.yml).

const root = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(tmpdir(), 'deno-modules-test-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

type DenoResult = { status: number | null; stdout?: string; stderr?: string; error?: { message: string } }

// What Deno 2.9.8 wrote in the run that failed.
const integrityFailure = (): DenoResult => ({
  status: 10,
  stderr: [
    'Download https://esm.sh/tslib@2.8.1/denonext/tslib.mjs',
    'error: Integrity check failed for remote specifier. The source code is invalid, as it does not match the expected hash in the lock file.',
    '',
    '  Specifier: https://esm.sh/tslib@2.8.1/denonext/tslib.mjs',
    '  Actual: ebce3cd5facb654623020337f867b426ba95f71596ba87acc9e6c6f4e55905ca',
    '  Expected: c38da5dd6da6281964435002ce204cd586634fe3bdfb24a0ee116f48cf3292e9',
    '',
  ].join('\n'),
})
const staleLockfile = (): DenoResult => ({
  status: 1,
  stderr: 'error: The lockfile is out of date. Run `deno install --frozen=false`, or rerun with `--frozen=false` to update it.\n',
})
const passed = (): DenoResult => ({ status: 0, stderr: '' })

// A fake `deno`: `deno info --json` names the module folders of a scratch Deno cache, and every
// other call is the next entry of `commands`, which may write module files before it answers.
function fakeDeno(name: string, commands: Array<(remote: string) => DenoResult>) {
  const denoDir = join(scratch, name)
  const remote = join(denoDir, 'remote')
  mkdirSync(join(remote, 'https/esm.sh'), { recursive: true })
  const output = join(scratch, `${name}.output`)
  writeFileSync(output, '')
  const queue = [...commands]
  const calls: string[][] = []
  const spawn = vi.fn((_command: string, args: string[]) => {
    if (args[0] === 'info') {
      return { status: 0, stdout: JSON.stringify({ denoDir, modulesCache: remote, npmCache: join(denoDir, 'npm') }) }
    }
    calls.push(args)
    const next = queue.shift()
    if (!next) throw new Error('deno ran more often than the test expected')
    return next(remote)
  })
  const lines: string[] = []
  const stderr: string[] = []
  const run = (args: string[]) => runDenoCommand({
    args,
    cwd: scratch,
    spawn: spawn as unknown as typeof spawnSync,
    log: (line: string) => lines.push(line),
    writeStderr: (text: string) => { stderr.push(text) },
    outputFile: output,
  })
  return { remote, run, calls, lines, stderr, output: () => readFileSync(output, 'utf8') }
}

const moduleFile = (remote: string, name: string) => join(remote, 'https/esm.sh', name)

describe('a Deno command of CI', () => {
  it('says `downloaded=true` when it put a module in the Deno cache', () => {
    const deno = fakeDeno('cold', [(remote) => {
      writeFileSync(moduleFile(remote, 'aaa'), 'export {}')
      writeFileSync(moduleFile(remote, 'bbb'), 'export {}')
      return passed()
    }])

    expect(deno.run(['cache', 'harness.ts'])).toBe(0)
    expect(deno.calls).toEqual([['cache', 'harness.ts']])
    expect(deno.output()).toBe('downloaded=true\n')
    expect(deno.lines).toEqual(['deno: downloaded 2 module files, checked against deno.lock.'])
  })

  it('says `downloaded=false` when every module was on disk', () => {
    const deno = fakeDeno('warm', [passed])
    writeFileSync(moduleFile(deno.remote, 'aaa'), 'export {}')

    expect(deno.run(['check', 'index.ts'])).toBe(0)
    expect(deno.output()).toBe('downloaded=false\n')
    expect(deno.lines).toEqual([])
  })

  // Deno downloads again a cached file whose hash is not the one of deno.lock: same path, new bytes.
  it('says `downloaded=true` when Deno replaced a cached file that did not match deno.lock', () => {
    const deno = fakeDeno('healed', [(remote) => {
      writeFileSync(moduleFile(remote, 'aaa'), 'export const fixed = true')
      return passed()
    }])
    writeFileSync(moduleFile(deno.remote, 'aaa'), 'export const wrong = true')
    utimesSync(moduleFile(deno.remote, 'aaa'), new Date(1_700_000_000_000), new Date(1_700_000_000_000))

    expect(deno.run(['cache', 'harness.ts'])).toBe(0)
    expect(deno.output()).toBe('downloaded=true\n')
    expect(deno.lines).toEqual(['deno: downloaded 1 module file, checked against deno.lock.'])
  })

  it('fails with the exit code of Deno, says why and sets no `downloaded` on an integrity failure', () => {
    const failure = integrityFailure()
    const deno = fakeDeno('integrity', [(remote) => {
      // Deno keeps the file that failed the check: what a cache saved now would hold.
      writeFileSync(moduleFile(remote, 'tslib'), 'export {}')
      return failure
    }])

    expect(deno.run(['cache', 'harness.ts'])).toBe(10)
    // Run once: asking the same edge again gave the same bytes.
    expect(deno.calls).toHaveLength(1)
    expect(deno.stderr).toEqual([failure.stderr])
    // A cache is saved only from a run whose Deno commands all passed.
    expect(deno.output()).toBe('')
    expect(deno.lines.join('\n')).toContain('A remote module does not match deno.lock')
    expect(deno.lines.join('\n')).toContain('Run the job again')
  })

  it('fails with the exit code of Deno, and nothing more, on any other error', () => {
    const deno = fakeDeno('stale', [staleLockfile])

    expect(deno.run(['check', 'index.ts'])).toBe(1)
    expect(deno.calls).toHaveLength(1)
    expect(deno.output()).toBe('')
    expect(deno.stderr.join('')).toContain('The lockfile is out of date')
    expect(deno.lines).toEqual([])
  })

  it('fails when Deno does not start', () => {
    const deno = fakeDeno('missing', [() => ({ status: null, error: { message: 'spawnSync deno ENOENT' } })])

    expect(deno.run(['check', 'index.ts'])).toBe(1)
    expect(deno.output()).toBe('')
    expect(deno.lines).toEqual(['Could not run deno: spawnSync deno ENOENT'])
  })
})

describe('the files a Deno command starts from', () => {
  const tree = join(scratch, 'tree')
  const write = (path: string) => {
    mkdirSync(join(tree, path, '..'), { recursive: true })
    writeFileSync(join(tree, path), '')
  }
  for (const path of [
    'functions/friends/index.ts',
    'functions/asaas-webhook/index.ts',
    'functions/_shared/billing.ts',
    'functions/_shared/index.ts',
    'functions/empty/readme.md',
    'harnesses/roomDb.ts',
    'harnesses/harness.ts',
    'harnesses/notes.md',
    'harnesses/nested/other.ts',
  ]) write(path)

  it('lists the index.ts of every Edge Function, not the shared folders', () => {
    expect(functionEntrypoints(join(tree, 'functions'))).toEqual([
      join(tree, 'functions/asaas-webhook/index.ts'),
      join(tree, 'functions/friends/index.ts'),
    ])
  })

  it('reads a folder as the .ts files in it and a file as itself', () => {
    expect(denoEntrypoints(join(tree, 'harnesses'))).toEqual([
      join(tree, 'harnesses/harness.ts'),
      join(tree, 'harnesses/roomDb.ts'),
    ])
    expect(denoEntrypoints(join(tree, 'harnesses/roomDb.ts'))).toEqual([join(tree, 'harnesses/roomDb.ts')])
    expect(() => denoEntrypoints(join(tree, 'harnesses/*Db.ts'))).toThrow(/does not exist/)
  })

  it('counts the files that are new or written again', () => {
    const before = filesUnder([join(tree, 'harnesses'), join(tree, 'missing')])
    expect(before.size).toBe(4)
    expect(writtenFiles(before, filesUnder([join(tree, 'harnesses')]))).toBe(0)

    writeFileSync(join(tree, 'harnesses/new.ts'), '')
    writeFileSync(join(tree, 'harnesses/harness.ts'), 'export {}')
    expect(writtenFiles(before, filesUnder([join(tree, 'harnesses')]))).toBe(2)
  })
})

// esm.sh served a supabase-js file with other bytes than the ones deno.lock pins. The Deno commands
// of the tests and of CI read supabase-js from node_modules instead: the package that
// package-lock.json pins by the hash of the npm registry. Production keeps the esm.sh import, so
// the version must be the same on both sides, or the tests would run another supabase-js.
describe('supabase-js in the Deno commands of the tests and of CI', () => {
  const imports = JSON.parse(readFileSync(DENO_IMPORT_MAP, 'utf8')).imports as Record<string, string>
  const packageLock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const installed = packageLock.packages['node_modules/@supabase/supabase-js']?.version as string | undefined
  const tsFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return tsFiles(path)
    return /\.(?:ts|mjs)$/.test(entry.name) ? [path] : []
  })
  const esmImports = new Map<string, string>()
  for (const file of [...tsFiles(join(root, 'supabase/functions')), ...tsFiles(join(root, 'tests/deno'))]) {
    for (const [url] of readFileSync(file, 'utf8').matchAll(/https:\/\/esm\.sh\/@supabase\/supabase-js@[^'"`\s]+/g)) {
      if (!esmImports.has(url)) esmImports.set(url, file.slice(root.length + 1))
    }
  }

  it('checks deno.lock with --frozen and reads the import map', () => {
    expect(DENO_MODULE_FLAGS).toEqual(['--lock', DENO_LOCKFILE, '--frozen', '--import-map', DENO_IMPORT_MAP])
    expect(DENO_LOCKFILE).toBe(join(root, 'deno.lock'))
    expect(DENO_IMPORT_MAP).toBe(join(root, 'scripts/deno-import-map.json'))
  })

  it('maps every esm.sh import of supabase-js to npm, at the version package-lock.json installs', () => {
    expect(esmImports.size).toBeGreaterThan(0)
    for (const [url, file] of esmImports) {
      const version = url.match(/^https:\/\/esm\.sh\/@supabase\/supabase-js@(\d+\.\d+\.\d+)$/)?.[1]
      expect(version, `${file} imports ${url}: import the package itself, at an exact version`).toBeTruthy()
      expect(imports[url], `${file} imports ${url}, which scripts/deno-import-map.json does not map`)
        .toBe(`npm:@supabase/supabase-js@${version}`)
      expect(installed, [
        `${file} imports supabase-js ${version} from esm.sh, and package-lock.json installs ${installed}.`,
        'The Deno tests run the functions with the supabase-js of node_modules, so they would run another',
        'version than production. Change both together, and the import map; a new version in the',
        'functions is a rollout of every function that imports it.',
      ].join('\n')).toBe(version)
    }
  })

  it('maps nothing but those imports', () => {
    expect(Object.keys(imports).sort()).toEqual([...esmImports.keys()].sort())
  })
})

// The workflow side: a job that runs Deno restores the Deno cache, runs the commands that download,
// saves the cache when one of them did, and only then runs the tests that read it.
describe('the Deno cache of the CI jobs', () => {
  const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts as Record<string, string>
  const jobBody = (name: string) => {
    const jobs = workflow.split(/^jobs:\s*$/m)[1]
    const start = jobs.search(new RegExp(`^ {2}${name}:\\s*$`, 'm'))
    const rest = jobs.slice(start + 1)
    const end = rest.search(/^ {2}[\w-]+:\s*$/m)
    return end < 0 ? rest : rest.slice(0, end)
  }
  // The steps of a job, without the comments.
  const steps = (name: string) => jobBody(name)
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')
    .split(/^ {6}- /m)
    .slice(1)

  it('runs the two commands through scripts/denoModules.mjs', () => {
    expect(scripts['functions:check']).toBe('node scripts/functions-check.mjs')
    expect(scripts['deno:cache']).toBe('node scripts/deno-cache.mjs')
    for (const script of ['scripts/functions-check.mjs', 'scripts/deno-cache.mjs']) {
      const source = readFileSync(join(root, script), 'utf8')
      expect(source, script).toContain('runDenoCommand({')
      expect(source, script).toContain('...DENO_MODULE_FLAGS')
    }
  })

  it.each([
    ['functions', /npx vitest run tests\/multiplayer-room-behavior\.test\.ts/],
    ['db', /npm run db:verify/],
  ])('%s: restore, download, save, then the tests', (job, tests) => {
    const list = steps(job)
    const index = (pattern: RegExp) => list.findIndex((step) => pattern.test(step))
    const restore = index(/uses: actions\/cache\/restore@[0-9a-f]{40} /)
    const save = index(/uses: actions\/cache\/save@[0-9a-f]{40} /)
    const downloads = list
      .map((step, at) => ({ step, at }))
      .filter(({ step }) => /run: npm run (?:functions:check|deno:cache)\b/.test(step))

    expect(downloads.length).toBeGreaterThan(0)
    expect(restore).toBeGreaterThan(index(/uses: denoland\/setup-deno@/))
    for (const { at } of downloads) {
      expect(at).toBeGreaterThan(restore)
      expect(at).toBeLessThan(save)
    }
    expect(index(tests)).toBeGreaterThan(save)

    // setup-deno's own cache saved whatever a job had downloaded when it ended, a failed job
    // included, and never saved again under the same deno.lock.
    expect(list.join('\n')).not.toMatch(/^\s+cache: true/m)

    // The newest cache of this job is restored; a new one is saved under the key of this run.
    const key = new RegExp(`key: (deno-dir-v\\d+-${job}-\\$\\{\\{ runner\\.os \\}\\}-\\$\\{\\{ runner\\.arch \\}\\}-)\\$\\{\\{ github\\.run_id \\}\\}-\\$\\{\\{ github\\.run_attempt \\}\\}\\n`)
    const prefix = list[restore].match(key)?.[1]
    expect(prefix, list[restore]).toBeTruthy()
    expect(list[restore]).toContain(`restore-keys: ${prefix}\n`)
    expect(list[restore]).toContain('path: ~/.cache/deno\n')
    expect(list[save]).toContain('path: ~/.cache/deno\n')
    const restoreId = list[restore].match(/^id: ([\w-]+)$/m)?.[1]
    expect(list[save]).toContain(`key: \${{ steps.${restoreId}.outputs.cache-primary-key }}`)

    // Saved when any of the commands downloaded a file. No status function in the `if`, so it
    // also needs every step before it to have passed.
    const condition = list[save].match(/^if: (.+)$/m)?.[1] ?? ''
    const ids = downloads.map(({ step }) => step.match(/^id: ([\w-]+)$/m)?.[1])
    expect(ids.every(Boolean)).toBe(true)
    const downloaded = ids.map((id) => `steps.${id}.outputs.downloaded == 'true'`).join(' || ')
    expect(condition).toBe(`github.event_name == 'push' && ${ids.length > 1 ? `(${downloaded})` : downloaded}`)
  })
})
