// The billing/paywall SHA pin reported by `ota:verify` (scripts/otaBillingPin.mjs), run on a
// fixture tree. The fixture takes the real list of pinned paths from release/last-reviewed.json and
// pins its own copies of them, so the only drift a case sees is the edit it makes.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { composeCareerDist } from '../scripts/career-dist.mjs'
import { REQUIRED_LEGAL_PAGES } from '../scripts/nativeBundleAsserts.mjs'
import {
  BILLING_PIN_FILE,
  findBillingPinDrift,
  pinDriftLabel,
} from '../scripts/otaBillingPin.mjs'

const repoRoot = resolve(import.meta.dirname, '..')
const gitExecutable = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim()
const pinnedPaths = Object.keys(JSON.parse(readFileSync(join(repoRoot, BILLING_PIN_FILE), 'utf8')).billingFiles)
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function writeFile(root: string, file: string, text: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

function pinnedTree() {
  const root = mkdtempSync(join(tmpdir(), '38zero-billing-pin-'))
  roots.push(root)
  const billingFiles: Record<string, string | null> = {}
  for (const file of pinnedPaths) {
    const text = `// pinned copy of ${file}\n`
    writeFile(root, file, text)
    billingFiles[file] = sha256(text)
  }
  const writePin = () => writeFile(root, BILLING_PIN_FILE, `${JSON.stringify({ billingFiles }, null, 2)}\n`)
  writePin()
  return { root, billingFiles, writePin }
}

describe('OTA billing pin', () => {
  it('passes a tree whose pinned files all match the pin', () => {
    expect(findBillingPinDrift({ root: pinnedTree().root })).toEqual([])
  })

  // The web Patrono upgrade once reached the apps through Subscription.tsx, a screen outside the pin.
  // Both billing screens are pinned, so edits to either one appear in the report.
  it.each(['src/screens/Subscription.tsx', 'src/screens/Benefits.tsx'])(
    'reports an edit to %s that leaves the pin alone',
    (file) => {
      const { root, billingFiles, writePin } = pinnedTree()
      const edited = `// pinned copy of ${file}\n<button>PIX</button>\n`
      writeFile(root, file, edited)

      expect(findBillingPinDrift({ root })).toEqual([{ file, expected: billingFiles[file], actual: sha256(edited) }])

      // A new store pin makes the new copy the reference for later comparisons.
      billingFiles[file] = sha256(edited)
      writePin()
      expect(findBillingPinDrift({ root })).toEqual([])
    },
  )

  // native.ts holds the gate every billing surface reads (isNativeExperience, nativeStoreProvider): an
  // OTA that turns it off puts the website's PIX and prices in the whole app without touching a screen.
  it('reports an edit to the native gate in src/native.ts', () => {
    const file = 'src/native.ts'
    const { root, billingFiles } = pinnedTree()
    const edited = `// pinned copy of ${file}\nexport function isNativeExperience() { return false }\n`
    writeFile(root, file, edited)

    expect(findBillingPinDrift({ root })).toEqual([{ file, expected: billingFiles[file], actual: sha256(edited) }])
  })

  it('reports a pinned screen that is gone', () => {
    const file = 'src/screens/Subscription.tsx'
    const { root, billingFiles } = pinnedTree()
    rmSync(join(root, file), { force: true })

    expect(findBillingPinDrift({ root })).toEqual([{ file, expected: billingFiles[file], actual: null }])
  })

  // The 1.0.3 price check pinned files that came after the approved binary (memberCallPrice.ts and
  // others). Their SHA is null until the next store pin: the binary has no such file, so a bundle
  // that carries one carries code the store never saw.
  it('pins a file the approved binary does not have: absent passes, any copy of it is drift', () => {
    const file = 'src/memberCallPrice.ts'
    const { root, billingFiles, writePin } = pinnedTree()
    billingFiles[file] = null
    writePin()
    rmSync(join(root, file))
    expect(findBillingPinDrift({ root })).toEqual([])

    const added = `// ${file}, written after the approved binary\n`
    writeFile(root, file, added)
    const drifted = [{ file, expected: null, actual: sha256(added) }]
    expect(findBillingPinDrift({ root })).toEqual(drifted)
  })

  it('names a drifted file by what happened to it', () => {
    expect(pinDriftLabel({ file: 'src/billing.ts', expected: 'a'.repeat(64), actual: 'b'.repeat(64) })).toBe('src/billing.ts')
    expect(pinDriftLabel({ file: 'src/billing.ts', expected: 'a'.repeat(64), actual: null })).toBe('src/billing.ts (missing)')
    expect(pinDriftLabel({ file: 'src/memberCallPrice.ts', expected: null, actual: 'b'.repeat(64) }))
      .toBe('src/memberCallPrice.ts (not in the reviewed release)')
  })
})

// Run the real CLI with synthetic dist files and a local Git history. The publish subprocess can
// find only the fixture npm/npx commands and Git. No test invokes a real uploader or service.
describe('OTA CLI with advisory billing pin drift', () => {
  const candidateFile = 'src/screens/Benefits.tsx'
  const referenceFile = 'src/screens/Subscription.tsx'

  function copyScript(root: string, name: string) {
    if (existsSync(join(root, 'scripts', name))) return
    const source = readFileSync(join(repoRoot, 'scripts', name), 'utf8')
    writeFile(root, `scripts/${name}`, source)
    for (const [, imported] of source.matchAll(/from '\.\/([\w.-]+\.mjs)'/g)) copyScript(root, imported)
  }

  function fixtureRepo({ withDrift = true } = {}) {
    const { root } = pinnedTree()
    const git = (...args: string[]) => execFileSync(gitExecutable, args, {
      cwd: root, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root },
    }).trim()
    const commit = (message: string) => git(
      '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--quiet', '-m', message,
    )
    git('init', '--quiet')
    if (withDrift) writeFile(root, referenceFile, '// Play reference billing edit\n')
    git('add', '--', 'src')
    commit('Play reference fixture')
    const baselineSha = git('rev-parse', 'HEAD')

    if (withDrift) {
      writeFile(root, referenceFile, `// pinned copy of ${referenceFile}\n`)
      writeFile(root, candidateFile, '// Candidate billing edit\n')
    }
    writeFile(root, '.gitignore', '/node_modules\n/dist\n/baseline\n/bin\n')
    writeFile(root, 'package.json', '{"dependencies":{}}\n')
    copyScript(root, 'ota.mjs')
    symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'), 'dir')
    git('add', '.')
    commit('OTA candidate fixture')
    const gitSha = git('rev-parse', 'HEAD')
    git('update-ref', 'refs/remotes/origin/main', gitSha)

    const document = (entry: string) => `<!doctype html><body><script type="module" src="/assets/${entry}"></script></body>\n`
    writeFile(root, 'baseline/index.html', document('play.js'))
    writeFile(root, 'baseline/assets/play.js', 'console.log("play")\n')
    writeFile(root, 'dist/index.html', document('career.js'))
    writeFile(root, 'dist/assets/career.js', 'console.log("career")\n')
    writeFile(root, 'dist/assets/bootstrap.js', 'export {}\n')
    writeFile(root, 'dist/.vite/manifest.json', JSON.stringify({
      'src/careerBootstrap.ts': { file: 'assets/bootstrap.js' },
    }))
    composeCareerDist(join(root, 'dist'), join(root, 'baseline'), baselineSha)
    for (const [page, needles] of Object.entries(REQUIRED_LEGAL_PAGES)) {
      writeFile(root, `dist/${page}`, `<p>${needles.join(' · ')}</p>\n`)
    }
    function stamp(overrides = {}) {
      writeFile(root, 'dist/.ota-build.json', JSON.stringify({
        builtAt: new Date().toISOString(), gitSha, nativeVersion: '1.0.2', ...overrides,
      }))
    }
    stamp()

    writeFile(root, 'bin/npm', `#!/bin/sh
[ "$*" = "run app:production-ready" ] || exit 98
echo "Fixture: production-ready invoked"
exit "$FIXTURE_READY_STATUS"
`)
    writeFile(root, 'bin/npx', `#!/bin/sh
case "$3 $4" in
  'channel currentBundle') echo "1.0.2-fixture" ;;
  'bundle upload') echo "Fixture: simulated upload $*" ;;
  *) exit 98 ;;
esac
`)
    for (const command of ['npm', 'npx']) chmodSync(join(root, 'bin', command), 0o755)
    symlinkSync(gitExecutable, join(root, 'bin/git'))
    return { root, git, baselineSha, stamp }
  }

  function run(root: string, args: string[], readyStatus = '0') {
    const result = spawnSync(process.execPath, [join(root, 'scripts/ota.mjs'), ...args], {
      cwd: root, encoding: 'utf8',
      env: { PATH: join(root, 'bin'), HOME: root, CAPGO_TOKEN: 'fixture-token', FIXTURE_READY_STATUS: readyStatus },
    })
    return { status: result.status, out: `${result.stdout}${result.stderr}` }
  }

  const publish = ['publish', '--reviewed-build-is-live', '--rollout=100']

  it('reports a match when neither graph differs from the pin', () => {
    const { root } = fixtureRepo({ withDrift: false })
    const { status, out } = run(root, ['verify'])
    expect(status).toBe(0)
    expect(out).toContain('billing/paywall files match the last reviewed release')
  })

  it('verifies both graphs and reports the distinct drift in each one', () => {
    const { root } = fixtureRepo()
    const { status, out } = run(root, ['verify'])
    expect(status).toBe(0)
    expect(out).toContain('both Career graphs match the packaged assets')
    expect(out).toContain(`Billing/paywall differences from ${BILLING_PIN_FILE} (advisory)`)
    expect(out).toContain(`${candidateFile} [Candidate]`)
    expect(out).toContain(`${referenceFile} [Play reference]`)
    expect(out).toContain('bundle verified')
  })

  it('reaches the simulated upload with both warnings and no billing allowance', () => {
    const { root } = fixtureRepo()
    const { status, out } = run(root, publish)
    expect(status).toBe(0)
    expect(out).toContain(`${candidateFile} [Candidate]`)
    expect(out).toContain(`${referenceFile} [Play reference]`)
    expect(out).toContain('tree is clean and HEAD is origin/main')
    expect(out).toContain('Fixture: production-ready invoked')
    expect(out).toMatch(/Fixture: simulated upload .* --auto-min-update-version --fail-on-incompatible/)
    expect(existsSync(join(root, 'dist'))).toBe(false)
  })

  it.each(['--allow-billing-change', `--allow-billing-change=${candidateFile}`])(
    'rejects the removed option %s with a migration message',
    (flag) => {
      const { root } = fixtureRepo()
      const { status, out } = run(root, ['verify', flag])
      expect(status).toBe(1)
      expect(out).toContain('--allow-billing-change was removed')
    },
  )

  it.each(['play.js', 'career.js'])('still rejects a modified %s graph asset', (asset) => {
    const { root, stamp } = fixtureRepo()
    writeFile(root, `dist/assets/${asset}`, '// tampered\n')
    stamp()
    const { status, out } = run(root, publish)
    expect(status).toBe(1)
    expect(out).toContain(`Missing or modified Career asset: /assets/${asset}`)
    expect(out).not.toContain('Fixture: simulated upload')
  })

  it('still rejects a dirty tree and a HEAD different from origin/main', () => {
    const { root, git, baselineSha } = fixtureRepo()
    writeFile(root, 'dirty.txt', 'dirty\n')
    const dirty = run(root, publish)
    expect(dirty.status).toBe(1)
    expect(dirty.out).toContain('working tree is dirty')
    expect(dirty.out).not.toContain('Fixture: simulated upload')

    rmSync(join(root, 'dirty.txt'))
    git('update-ref', 'refs/remotes/origin/main', baselineSha)
    const stale = run(root, publish)
    expect(stale.status).toBe(1)
    expect(stale.out).toMatch(/HEAD .* is not origin\/main/)
    expect(stale.out).not.toContain('Fixture: simulated upload')
  })

  it('still stops on a failed production compatibility check', () => {
    const { root } = fixtureRepo()
    const { status, out } = run(root, publish, '1')
    expect(status).toBe(1)
    expect(out).toContain('npm run app:production-ready failed')
    expect(out).not.toContain('Fixture: simulated upload')
  })

  it.each([
    [['--reviewed-build-is-live', '--rollout=100', '--bundle-version=2.0.0'], 'must keep native major 1'],
    [['--reviewed-build-is-live'], '--rollout=<0-100> is required'],
    [['--rollout=100'], 'Confirm no binary is between'],
  ] as const)('keeps publication guards for %j', (flags, message) => {
    const { root } = fixtureRepo()
    const { status, out } = run(root, ['publish', ...flags])
    expect(status).toBe(1)
    expect(out).toContain(message)
    expect(out).not.toContain('Fixture: simulated upload')
  })
})
