// OTA release pipeline: `ota:build`, `ota:verify`, `ota:publish`.
//
// Live updates skip store review, which means every guard that normally runs before a submission
// has to run here instead — and the failure modes are worse, because a bad OTA bundle lands on
// devices already in players' hands.
//
// Deliberately NOT wired into .git/hooks/pre-push. That hook runs `npm run deploy` (web only) on
// every push to main; publishing native bundles must stay a decision someone makes on purpose.

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadEnv } from 'vite'
import { verifyCareerDist } from './career-dist.mjs'
import { findNativeBundleOffenders, filesUnder } from './nativeBundleAsserts.mjs'
import { ALLOW_BILLING_CHANGE, BILLING_PIN_FILE, checkBillingPin, parseBillingAllowance, pinDriftLabel } from './otaBillingPin.mjs'
import { ENGINE_FINGERPRINT_FROM_SOURCE } from './otaFingerprint.mjs'
import { ACCEPT_BUNDLE_MAJOR, ACCEPT_NATIVE_CHANGE, CAPGO_CLI_SPEC, buildCapgoUploadArgs, checkBundleMajor, parseChannelBundleVersion, parseNativeChangeAllowance } from './otaPublishArgs.mjs'

const root = resolve(import.meta.dirname, '..')
const localReleaseEnv = loadEnv('production', root, '')
const STAMP_FILE = '.ota-build.json'

const args = process.argv.slice(2)
const flags = new Set(args.filter((arg) => arg.startsWith('--') && !arg.includes('=')))

function valueArg(name, fallback) {
  const prefix = `${name}=`
  const found = args.find((arg) => arg.startsWith(prefix))
  return found ? found.slice(prefix.length) : fallback
}

function fail(message) {
  console.error(`\n✗ ${message}\n`)
  process.exit(1)
}

function ok(message) {
  console.log(`  ✓ ${message}`)
}

function run(cmd, cmdArgs, options = {}) {
  const result = spawnSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit', shell: false, ...options })
  if (result.status !== 0) fail(`${cmd} ${cmdArgs.join(' ')} failed`)
  return result
}

function capture(cmd, cmdArgs, options = {}) {
  const result = spawnSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', ...options })
  return result.status === 0 ? result.stdout.trim() : null
}

function nativeStoreVersion() {
  const manifest = JSON.parse(readFileSync(join(root, 'store-submission.json'), 'utf8'))
  return manifest?.app?.version
}

function readStamp() {
  const path = join(root, 'dist', STAMP_FILE)
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------
// ota:build — the native bundle, WITHOUT `cap sync`.
//
// `npm run app:build` ends in `cap sync`, which copies dist into the iOS/Android projects. For an
// OTA release that copy is wrong: it would quietly move the builtin bundle out of step with the
// binary that is actually in the stores.
// ---------------------------------------------------------------------------------------------
function buildCommand() {
  console.log('› ota:build')
  run('npm', ['run', 'build'], { env: { ...process.env, VITE_NATIVE_APP: '1' } })
  run('npm', ['run', 'native:prune'])

  const stamp = {
    builtAt: new Date().toISOString(),
    gitSha: capture('git', ['rev-parse', 'HEAD']),
    gitBranch: capture('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
    nativeVersion: nativeStoreVersion(),
    engineFingerprint: ENGINE_FINGERPRINT_FROM_SOURCE(root),
  }
  writeFileSync(join(root, 'dist', STAMP_FILE), `${JSON.stringify(stamp, null, 2)}\n`)
  ok(`stamped dist/${STAMP_FILE} (${stamp.gitSha?.slice(0, 8)} · fingerprint ${stamp.engineFingerprint.slice(0, 12)})`)
  console.log('\nNext: npm run ota:verify\n')
}

// ---------------------------------------------------------------------------------------------
// ota:verify — everything that must be true before a bundle may reach a device.
// ---------------------------------------------------------------------------------------------
function verifyStampedNativeBuild() {
  const stamp = readStamp()
  if (!stamp) {
    fail(`dist/${STAMP_FILE} is missing. dist is probably a WEB build (or stale). Run: npm run ota:build`)
  }
  ok('dist carries an ota:build stamp')

  // A file newer than the stamp means someone edited dist by hand, or a plain `npm run build`
  // overwrote it with the web bundle while keeping the stamp. Either way it is no longer the
  // artifact that was verified.
  const stampedAt = Date.parse(stamp.builtAt)
  const newer = filesUnder(root, 'dist')
    .filter((file) => !file.endsWith(STAMP_FILE))
    .filter((file) => statSync(join(root, file)).mtimeMs > stampedAt + 2000)
  if (newer.length) {
    fail(`dist changed after the stamp was written (${newer.length} file(s), e.g. ${newer[0]}). Rebuild: npm run ota:build`)
  }
  ok('no file in dist is newer than the stamp')
  return stamp
}

function verifyWebArtifactsPruned() {
  // The web build ships _headers, _redirects, _routes.json, ads.txt, sitemap, og images and ~31
  // SEO pages. Shipping those inside an app bundle is both dead weight and an App Review risk.
  for (const webOnly of ['_headers', '_redirects', '_routes.json', 'ads.txt', 'robots.txt', 'sitemap.xml']) {
    if (existsSync(join(root, 'dist', webOnly))) fail(`dist/${webOnly} present — this is a web build, not a native one`)
  }
  ok('web-only artifacts are pruned')
}

function verifyBundleAsserts() {
  // The same four gates app:check runs, against dist only. app:check would also scan the synced
  // iOS/Android copies, which an OTA flow deliberately does not touch and which may be stale.
  const failures = findNativeBundleOffenders({ root, roots: ['dist'] })
  if (failures.length) {
    for (const failure of failures) console.error(`${failure.message}:\n${failure.offenders.join('\n')}`)
    fail('native bundle asserts failed')
  }
  ok('payment-string, prune, legal-page and external-link asserts pass')
}

function verifyAssetReferencesResolve() {
  // The cache-poisoning incidents (29/06 and 09-10/07) were a missing asset being served as
  // index.html with a 200 and an immutable header. There is no CDN in an OTA bundle, so the same
  // class of bug becomes a permanently broken install instead. Every reference must exist IN the zip.
  const index = readFileSync(join(root, 'dist/index.html'), 'utf8')
  const referenced = [...index.matchAll(/(?:src|href)="(\/(?:assets|fonts)\/[^"]+)"/g)].map((match) => match[1])
  if (!referenced.length) fail('dist/index.html references no /assets/* — the build looks empty')

  const missing = referenced.filter((ref) => !existsSync(join(root, 'dist', ref)))
  if (missing.length) fail(`dist/index.html references files that are not in the bundle:\n${missing.join('\n')}`)
  ok(`${referenced.length} entry reference(s) resolve inside the bundle`)

  const { baselineSha } = verifyCareerDist(join(root, 'dist'))
  ok('both Career graphs match the packaged assets')

  // Static imports between chunks: a bundle whose entry loads fine but whose lazy chunk is missing
  // boots, satisfies notifyAppReady, closes the revert window, and dies later on navigation.
  const jsFiles = filesUnder(root, 'dist/assets').filter((file) => file.endsWith('.js'))
  const brokenChunks = []
  // Quote-agnostic on purpose. Static imports are emitted as from"./x.js" while dynamic ones come
  // out as import(`./x.js`) with BACKTICKS — matching only double quotes silently skipped every
  // lazy chunk, which is precisely the class this guard exists to catch.
  const relativeJsRef = /["'`](\.\/[A-Za-z0-9_.\-$]+\.js)["'`]/g
  for (const file of jsFiles) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const match of text.matchAll(relativeJsRef)) {
      const ref = match[1].replace(/^\.\//, '')
      if (!existsSync(join(root, 'dist/assets', ref))) brokenChunks.push(`${file} → ${ref}`)
    }
  }
  if (brokenChunks.length) fail(`chunk references do not resolve inside the bundle:\n${brokenChunks.join('\n')}`)
  ok(`${jsFiles.length} chunk(s) cross-reference only files present in the bundle`)
  return baselineSha
}

function verifyBillingFilesUnchanged(baselineSha) {
  // These files decide whether an iOS build shows a PIX/external-payment CTA: checkout routing, the
  // store products, the account drawer and the Subscription and Benefits screens (the web Patrono
  // upgrade once reached the apps through Subscription.tsx while it sat outside this list). They
  // are plain JS inside the OTA zip, so a bundle could reintroduce one after review — guideline
  // 3.1.1, and a revenue/entitlement risk. Changing them is allowed, but only deliberately and file
  // by file: --allow-billing-change=<file>,... names the pinned files whose change was reviewed, and
  // the pin keeps holding every other one. (The bare flag used to switch the whole pin off.)
  let allowed
  try {
    allowed = parseBillingAllowance(args)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
  const { pinned, allowedDrift, blocking, notPinned, unchanged } = checkBillingPin({ root, allowed, baselineSha })
  for (const drift of allowedDrift) {
    console.warn(`  ! ${pinDriftLabel(drift)} differs from the pin, let through by ${ALLOW_BILLING_CHANGE}`)
  }

  const problems = []
  if (notPinned.length) {
    problems.push(
      `${ALLOW_BILLING_CHANGE} names files that are not pinned in ${BILLING_PIN_FILE}:`,
      ...notPinned.map((file) => `  ${file}`),
      `Pinned files: ${pinned.join(', ')}`,
      '',
    )
  }
  if (unchanged.length) {
    problems.push(
      `${ALLOW_BILLING_CHANGE} names pinned files that still match the pin, so it has no change of theirs to let through. Drop them:`,
      ...unchanged.map((file) => `  ${file}`),
      '',
    )
  }
  if (blocking.length) {
    problems.push(
      `billing/paywall files differ from ${BILLING_PIN_FILE}:`,
      ...blocking.map((drift) => `  ${pinDriftLabel(drift)}`),
      '',
      'These files gate the external-payment CTA on iOS. If a change is intended and reviewed for the',
      `apps, name each such file: ${ALLOW_BILLING_CHANGE}=<file>[,<file>...] (repeatable), and update`,
      'the pin as part of the next store submission.',
    )
  }
  if (problems.length) fail(problems.join('\n').trimEnd())
  ok(allowedDrift.length
    ? `billing/paywall files match the last reviewed release, except the ${new Set(allowedDrift.map(({ file }) => file)).size} named in ${ALLOW_BILLING_CHANGE}`
    : 'billing/paywall files match the last reviewed release')
}

function verifyCleanTreeOnMain() {
  if (flags.has('--allow-dirty')) {
    console.warn('  ! tree/branch check bypassed with --allow-dirty')
    return
  }
  const status = capture('git', ['status', '--porcelain'])
  if (status === null) fail('git status failed')
  if (status) fail(`working tree is dirty — publish only what is committed:\n${status}`)

  const head = capture('git', ['rev-parse', 'HEAD'])
  const upstream = capture('git', ['rev-parse', 'origin/main'])
  if (!upstream) fail('cannot resolve origin/main — fetch first')
  if (head !== upstream) fail(`HEAD (${head?.slice(0, 8)}) is not origin/main (${upstream?.slice(0, 8)})`)
  ok('tree is clean and HEAD is origin/main')

  const stamp = readStamp()
  if (stamp?.gitSha && stamp.gitSha !== head) {
    fail(`dist was built from ${stamp.gitSha.slice(0, 8)} but HEAD is ${head?.slice(0, 8)} — rebuild`)
  }
}

async function verifyCommand({ forPublish }) {
  console.log('› ota:verify')
  const stamp = verifyStampedNativeBuild()
  verifyWebArtifactsPruned()
  verifyBundleAsserts()
  const baselineSha = verifyAssetReferencesResolve()
  verifyBillingFilesUnchanged(baselineSha)
  if (forPublish) {
    verifyCleanTreeOnMain()
    run('npm', ['run', 'app:production-ready'])
  }
  console.log(`\n✓ bundle verified (${stamp.gitSha?.slice(0, 8)})\n`)
  return stamp
}

// ---------------------------------------------------------------------------------------------
// ota:publish
// ---------------------------------------------------------------------------------------------
async function publishCommand() {
  const stamp = await verifyCommand({ forPublish: true })

  const capgoToken = process.env.CAPGO_TOKEN?.trim() || localReleaseEnv.CAPGO_TOKEN?.trim()
  if (!capgoToken) {
    fail('CAPGO_TOKEN is missing. Save it in the ignored .env.local file or export it in this shell.')
  }

  if (!flags.has('--reviewed-build-is-live')) {
    fail([
      'Confirm no binary is between "Waiting for Review" and "Ready for Distribution".',
      '',
      'Publishing during review is a trap: resetWhenUpdate clears OTA bundles on a store update, so',
      'an approved build compiled from an older tree ships already-stale, and a fingerprint bump mid-',
      'review puts the newly approved binary straight into the block screen.',
      '',
      'Re-run with --reviewed-build-is-live once App Store Connect and Play Console are clear.',
    ].join('\n'))
  }

  let upload
  try {
    const { dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    upload = buildCapgoUploadArgs({
      stamp,
      channel: valueArg('--channel', 'production'),
      rolloutRaw: valueArg('--rollout', null),
      explicitVersion: valueArg('--bundle-version', null),
      acceptedNativeChange: parseNativeChangeAllowance(args, dependencies),
    })
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }

  if (upload.acceptedNativeChange.length) {
    console.log([
      `› ${ACCEPT_NATIVE_CHANGE}: ${upload.acceptedNativeChange.join(', ')}`,
      '  Capgo skips its native compatibility check for this upload only. Use it once, for the first',
      '  bundle after a store binary with these plugins, built from the same commit as that binary and',
      '  published before the binary goes to review (OTA_RELEASE.md, "New native plugins").',
    ].join('\n'))
  }
  // The major of the bundle against the major the channel serves now: a bundle of another major
  // reaches none of the installed apps while the channel is set as it is (scripts/otaPublishArgs.mjs).
  const capgoEnv = { ...process.env, CAPGO_TOKEN: capgoToken }
  const channelBundle = parseChannelBundleVersion(capture('npx', ['--yes', CAPGO_CLI_SPEC, 'channel', 'currentBundle', upload.channel, '--quiet'], { env: capgoEnv }))
  let majorChange
  try {
    majorChange = checkBundleMajor({ version: upload.version, channelBundle, args })
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
  if (majorChange) {
    console.warn(`  ! ${ACCEPT_BUNDLE_MAJOR}: bundle major ${majorChange.to} goes to a channel that serves ${channelBundle ?? 'a bundle that could not be read'}`)
  } else {
    ok(`bundle major is the one the channel serves (${channelBundle})`)
  }

  console.log(`› ota:publish (bundle ${upload.version}, channel ${upload.channel}, rollout ${upload.rollout}%)`)
  run('npx', upload.args, { env: capgoEnv })

  // dist is now a NATIVE bundle. Leaving it on disk is how someone later runs `wrangler pages
  // deploy dist` — or lets the pre-push hook do it — and pushes an app bundle to the website.
  rmSync(join(root, 'dist'), { recursive: true, force: true })
  ok('removed dist so it cannot be mistaken for a web deploy')

  console.log([
    '',
    'Published. Now watch it:',
    '  · Auto-revert only catches "the JS did not boot". A wrong xG or a stuck room sails through.',
    '  · Sit on the first 30 minutes of any engine release.',
    `  · Rollback, fingerprint unchanged: npx --yes ${CAPGO_CLI_SPEC} channel set ${upload.channel} --bundle <previous>`,
    '  · Rollback, fingerprint changed: revert the web AND the four functions AND the replay pools',
    '    first. Reverting only the OTA bundle just swaps which half of the population is broken.',
    '',
  ].join('\n'))
}

const command = args.find((arg) => !arg.startsWith('-'))
if (command === 'build') buildCommand()
else if (command === 'verify') await verifyCommand({ forPublish: flags.has('--for-publish') })
else if (command === 'publish') await publishCommand()
else {
  console.log([
    'Usage:',
    '  node scripts/ota.mjs build     # VITE_NATIVE_APP=1 vite build + native:prune + stamp (no cap sync)',
    '  node scripts/ota.mjs verify    # every guard that does not need the network',
    '  node scripts/ota.mjs publish --rollout=100 --reviewed-build-is-live',
    '',
    'Flags: --channel=production --bundle-version=<v>',
    '       --allow-billing-change=<pinned file>[,<pinned file>...] --allow-dirty --for-publish',
    `       ${ACCEPT_NATIVE_CHANGE}=<native package>[,<native package>...] (publish, once per new binary)`,
    `       ${ACCEPT_BUNDLE_MAJOR}=<major> (publish, the first bundle of a new store major)`,
  ].join('\n'))
  process.exit(command ? 1 : 0)
}
