// The billing/paywall SHA pin that `ota:verify` enforces (scripts/otaBillingPin.mjs), run on a
// fixture tree. The fixture takes the real list of pinned paths from release/last-reviewed.json and
// pins its own copies of them, so the only drift a case sees is the edit it makes.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { composeCareerDist } from '../scripts/career-dist.mjs'
import { REQUIRED_LEGAL_PAGES } from '../scripts/nativeBundleAsserts.mjs'
import {
  ALLOW_BILLING_CHANGE,
  BILLING_PIN_FILE,
  checkBillingPin,
  findBillingPinDrift,
  parseBillingAllowance,
  pinDriftLabel,
} from '../scripts/otaBillingPin.mjs'

const repoRoot = resolve(import.meta.dirname, '..')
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
  // Both billing screens are pinned now, so an OTA that edits either one stops here.
  it.each(['src/screens/Subscription.tsx', 'src/screens/Benefits.tsx'])(
    'refuses an edit to %s that leaves the pin alone',
    (file) => {
      const { root, billingFiles, writePin } = pinnedTree()
      const edited = `// pinned copy of ${file}\n<button>PIX</button>\n`
      writeFile(root, file, edited)

      expect(findBillingPinDrift({ root })).toEqual([{ file, expected: billingFiles[file], actual: sha256(edited) }])

      // Moving the pin to the new copy, as a store submission does, is what lets the bundle through.
      billingFiles[file] = sha256(edited)
      writePin()
      expect(findBillingPinDrift({ root })).toEqual([])
    },
  )

  // native.ts holds the gate every billing surface reads (isNativeExperience, nativeStoreProvider): an
  // OTA that turns it off puts the website's PIX and prices in the whole app without touching a screen.
  it('refuses an edit to the native gate in src/native.ts', () => {
    const file = 'src/native.ts'
    const { root, billingFiles } = pinnedTree()
    const edited = `// pinned copy of ${file}\nexport function isNativeExperience() { return false }\n`
    writeFile(root, file, edited)

    expect(findBillingPinDrift({ root })).toEqual([{ file, expected: billingFiles[file], actual: sha256(edited) }])
  })

  it('refuses a tree where a pinned screen is gone', () => {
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
    expect(checkBillingPin({ root }).blocking).toEqual(drifted)
    expect(checkBillingPin({ root, allowed: [file] })).toMatchObject({ allowedDrift: drifted, blocking: [] })
  })

  it('names a drifted file by what happened to it', () => {
    expect(pinDriftLabel({ file: 'src/billing.ts', expected: 'a'.repeat(64), actual: 'b'.repeat(64) })).toBe('src/billing.ts')
    expect(pinDriftLabel({ file: 'src/billing.ts', expected: 'a'.repeat(64), actual: null })).toBe('src/billing.ts (missing)')
    expect(pinDriftLabel({ file: 'src/memberCallPrice.ts', expected: null, actual: 'b'.repeat(64) }))
      .toBe('src/memberCallPrice.ts (not in the reviewed release)')
  })
})

// `--allow-billing-change` used to switch the whole pin off, so one reviewed edit carried every other
// drifted file into the bundle with it. Now it names files, and the pin keeps holding the rest.
const named = 'src/screens/Benefits.tsx'
const other = 'src/screens/Subscription.tsx'

function drift(root: string, file: string) {
  const edited = `// pinned copy of ${file}\n<button>PIX</button>\n`
  writeFile(root, file, edited)
  return sha256(edited)
}

describe('OTA billing pin allowance (--allow-billing-change=<file>)', () => {
  it('lets through only the file it names: drift in another pinned file still blocks', () => {
    const { root, billingFiles } = pinnedTree()
    const namedSha = drift(root, named)
    const otherSha = drift(root, other)

    const allowed = parseBillingAllowance(['verify', `${ALLOW_BILLING_CHANGE}=${named}`])
    expect(allowed).toEqual([named])
    expect(checkBillingPin({ root, allowed })).toMatchObject({
      allowedDrift: [{ file: named, expected: billingFiles[named], actual: namedSha }],
      blocking: [{ file: other, expected: billingFiles[other], actual: otherSha }],
      notPinned: [],
      unchanged: [],
    })
  })

  it('takes a comma list, repeats, and lets a pinned file that is gone through only when named', () => {
    const { root, billingFiles } = pinnedTree()
    drift(root, named)
    drift(root, other)
    rmSync(join(root, 'src/billing.ts'))

    const allowed = parseBillingAllowance([
      'verify', `${ALLOW_BILLING_CHANGE}=${other}, ${named}`, '--allow-dirty', `${ALLOW_BILLING_CHANGE}=${named}`,
    ])
    expect(allowed).toEqual([other, named])
    const check = checkBillingPin({ root, allowed })
    expect(check.allowedDrift.map(({ file }) => file).sort()).toEqual([named, other].sort())
    expect(check.blocking).toEqual([{ file: 'src/billing.ts', expected: billingFiles['src/billing.ts'], actual: null }])

    expect(checkBillingPin({ root, allowed: [...allowed, 'src/billing.ts'] }).blocking).toEqual([])
  })

  it('refuses the bare flag, which used to switch the whole pin off', () => {
    expect(() => parseBillingAllowance(['verify', ALLOW_BILLING_CHANGE]))
      .toThrow(/needs the pinned files it lets through[\s\S]*--allow-billing-change=src\/screens\/Benefits\.tsx\[,<file>\.\.\.\]/)
    expect(() => parseBillingAllowance([`${ALLOW_BILLING_CHANGE}=${named}`, ALLOW_BILLING_CHANGE])).toThrow(/needs the pinned files/)
  })

  it.each([`${ALLOW_BILLING_CHANGE}=`, `${ALLOW_BILLING_CHANGE}=,`, `${ALLOW_BILLING_CHANGE}= , `])('refuses %j, which names no file', (arg) => {
    expect(() => parseBillingAllowance(['verify', arg])).toThrow(/names no file/)
  })

  it('reads nothing from other flags', () => {
    expect(parseBillingAllowance(['verify', '--allow-dirty', '--for-publish', `--allow-billing-changes=${named}`])).toEqual([])
  })

  // A typo, or a name left over from an older release, must not sit in the allowance unnoticed: the
  // next edit of that file would ship unread. ota:verify refuses both.
  it('reports names that are not pinned and pinned files that did not change', () => {
    const { root } = pinnedTree()
    drift(root, named)

    const check = checkBillingPin({ root, allowed: [named, 'src/screens/Benefit.tsx', `./${named}`, other] })
    expect(check.notPinned).toEqual(['src/screens/Benefit.tsx', `./${named}`])
    expect(check.unchanged).toEqual([other])
    expect(check.allowedDrift.map(({ file }) => file)).toEqual([named])
    expect(check.blocking).toEqual([])
  })
})

// The same rules through the real CLI: scripts/ota.mjs and every script it imports, copied byte for
// byte into a fixture repo (the CLI's root is the folder above its own file), with a minimal native
// dist that passes every guard `ota:verify` runs before the pin.
describe('ota:verify with --allow-billing-change (real scripts/ota.mjs on a fixture repo)', () => {
  function copyScript(root: string, name: string) {
    if (existsSync(join(root, 'scripts', name))) return
    const source = readFileSync(join(repoRoot, 'scripts', name), 'utf8')
    writeFile(root, `scripts/${name}`, source)
    for (const [, imported] of source.matchAll(/from '\.\/([\w.-]+\.mjs)'/g)) copyScript(root, imported)
  }

  function fixtureRepo({ referenceDrift }: { referenceDrift?: string } = {}) {
    const tree = pinnedTree()
    const git = (...args: string[]) => execFileSync('git', args, { cwd: tree.root, encoding: 'utf8' }).trim()
    git('init', '--quiet')
    if (referenceDrift) drift(tree.root, referenceDrift)
    git('add', '--', 'src')
    git('-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Play reference fixture')
    const baselineSha = git('rev-parse', 'HEAD')
    git('update-ref', 'refs/remotes/origin/main', baselineSha)
    if (referenceDrift) writeFile(tree.root, referenceDrift, `// pinned copy of ${referenceDrift}\n`)
    copyScript(tree.root, 'ota.mjs')
    // For `vite` (loadEnv). rmSync in afterEach removes the link, never the linked folder.
    symlinkSync(join(repoRoot, 'node_modules'), join(tree.root, 'node_modules'), 'dir')
    const document = (entry: string) => `<!doctype html><body><script type="module" src="/assets/${entry}"></script></body>\n`
    writeFile(tree.root, 'baseline/index.html', document('play.js'))
    writeFile(tree.root, 'baseline/assets/play.js', 'console.log("play")\n')
    writeFile(tree.root, 'dist/index.html', document('career.js'))
    writeFile(tree.root, 'dist/assets/career.js', 'console.log("career")\n')
    writeFile(tree.root, 'dist/assets/bootstrap.js', 'export {}\n')
    writeFile(tree.root, 'dist/.vite/manifest.json', JSON.stringify({
      'src/careerBootstrap.ts': { file: 'assets/bootstrap.js' },
    }))
    composeCareerDist(join(tree.root, 'dist'), join(tree.root, 'baseline'), baselineSha)
    for (const [page, needles] of Object.entries(REQUIRED_LEGAL_PAGES)) {
      writeFile(tree.root, `dist/${page}`, `<p>${needles.join(' · ')}</p>\n`)
    }
    writeFile(tree.root, 'dist/.ota-build.json', `${JSON.stringify({ builtAt: new Date().toISOString(), gitSha: 'f1x7ure0' })}\n`)
    return tree
  }

  function verify(root: string, ...flags: string[]) {
    const run = spawnSync(process.execPath, [join(root, 'scripts/ota.mjs'), 'verify', ...flags], { cwd: root, encoding: 'utf8' })
    return { status: run.status, out: `${run.stdout}${run.stderr}` }
  }

  const blockingList = (...files: string[]) => `differ from ${BILLING_PIN_FILE}:\n${files.map((file) => `  ${file}\n`).join('')}\n`

  it('passes the fixture as it is, so every failure below is the pin', () => {
    const { root } = fixtureRepo()

    const { status, out } = verify(root)
    expect(out).toContain('✓ billing/paywall files match the last reviewed release\n')
    expect(out).toContain('✓ bundle verified (f1x7ure0)')
    expect(status).toBe(0)
  })

  it('blocks reference-only drift and accepts an allowance for that file', () => {
    const { root } = fixtureRepo({ referenceDrift: named })
    expect(checkBillingPin({ root }).blocking).toEqual([])

    const blocked = verify(root)
    expect(blocked.out).toContain(`${named} [Play reference]`)
    expect(blocked.status).toBe(1)

    const allowed = verify(root, `${ALLOW_BILLING_CHANGE}=${named}`)
    expect(allowed.out).toContain(`! ${named} [Play reference] differs from the pin`)
    expect(allowed.status).toBe(0)
  })

  it('refuses the bare flag instead of switching the pin off', () => {
    const { root } = fixtureRepo()
    drift(root, other)

    const { status, out } = verify(root, ALLOW_BILLING_CHANGE)
    expect(out).toContain(`${ALLOW_BILLING_CHANGE} needs the pinned files it lets through`)
    expect(out).not.toContain('bundle verified')
    expect(status).toBe(1)
  })

  it('lets the named file through and still blocks the other drifted one', () => {
    const { root } = fixtureRepo()
    drift(root, named)
    drift(root, other)

    const { status, out } = verify(root, `${ALLOW_BILLING_CHANGE}=${named}`)
    expect(out).toContain(`! ${named} differs from the pin, let through by ${ALLOW_BILLING_CHANGE}`)
    expect(out).toContain(blockingList(other))
    expect(out).not.toContain('bundle verified')
    expect(status).toBe(1)
  })

  it('passes when the flag names every drifted file, and says which ones went through', () => {
    const { root } = fixtureRepo()
    drift(root, named)
    drift(root, other)

    const { status, out } = verify(root, `${ALLOW_BILLING_CHANGE}=${named}`, `${ALLOW_BILLING_CHANGE}=${other}`)
    expect(out).toContain(`! ${named} differs from the pin, let through by ${ALLOW_BILLING_CHANGE}`)
    expect(out).toContain(`! ${other} differs from the pin, let through by ${ALLOW_BILLING_CHANGE}`)
    expect(out).toContain(`✓ billing/paywall files match the last reviewed release, except the 2 named in ${ALLOW_BILLING_CHANGE}`)
    expect(out).toContain('✓ bundle verified (f1x7ure0)')
    expect(status).toBe(0)
  })

  it('blocks a copy of a file the approved binary does not have, and lets it through when named', () => {
    const file = 'src/memberCallPrice.ts'
    const { root, billingFiles, writePin } = fixtureRepo()
    billingFiles[file] = null
    writePin()
    writeFile(root, file, `// ${file}, written after the approved binary\n`)

    const blocked = verify(root)
    expect(blocked.out).toContain(`differ from ${BILLING_PIN_FILE}:\n  ${file} (not in the reviewed release)\n`)
    expect(blocked.status).toBe(1)

    const { status, out } = verify(root, `${ALLOW_BILLING_CHANGE}=${file}`)
    expect(out).toContain(`! ${file} (not in the reviewed release) differs from the pin, let through by ${ALLOW_BILLING_CHANGE}`)
    expect(out).toContain('✓ bundle verified (f1x7ure0)')
    expect(status).toBe(0)
  })

  it('refuses a name that is not pinned and a pinned file that did not change', () => {
    const { root } = fixtureRepo()
    drift(root, named)

    const { status, out } = verify(root, `${ALLOW_BILLING_CHANGE}=${named},src/screens/Benefit.tsx,${other}`)
    expect(out).toContain(`${ALLOW_BILLING_CHANGE} names files that are not pinned in ${BILLING_PIN_FILE}:\n  src/screens/Benefit.tsx\n`)
    expect(out).toContain(`${ALLOW_BILLING_CHANGE} names pinned files that still match the pin, so it has no change of theirs to let through. Drop them:\n  ${other}\n`)
    expect(out).not.toContain('bundle verified')
    expect(status).toBe(1)
  })
})
