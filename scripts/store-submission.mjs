import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { versionRank } from './storeVersionRank.mjs'

const root = resolve(import.meta.dirname, '..')
const manifestPath = join(root, 'store-submission.json')

function fail(message) {
  console.error(message)
  process.exit(1)
}

function read(path) {
  return readFileSync(join(root, path), 'utf8')
}

function json(path) {
  return JSON.parse(read(path))
}

function requireEqual(actual, expected, label) {
  if (actual !== expected) fail(`${label} must be ${expected}; got ${actual}`)
}

function requireIncludes(source, needle, label) {
  const compactSource = source.replace(/\s+/g, ' ')
  const compactNeedle = needle.replace(/\s+/g, ' ')
  if (!source.includes(needle) && !compactSource.includes(compactNeedle)) {
    fail(`${label} must include ${needle}`)
  }
}

function main() {
  const manifest = json('store-submission.json')
  const nativeProducts = json('src/nativeStoreProducts.json')
  const pkg = json('package.json')
  const capacitor = read('capacitor.config.ts')
  const androidBuild = read('android/app/build.gradle')
  const iosProject = read('ios/App/App.xcodeproj/project.pbxproj')
  const native = read('src/native.ts')
  const review = read('APP_STORE_REVIEW.md')
  const setup = read('SETUP_MONETIZACAO.md')
  const listing = read('APP_STORE_LISTING.md')
  const envExample = read('.env.example')
  const gitignore = read('.gitignore')
  const appleHandoffPath = manifest.handoff?.appleFirst?.file
  if (!appleHandoffPath) fail('handoff.appleFirst.file is required')
  const appleHandoff = read(appleHandoffPath)
  const googleHandoffPath = manifest.handoff?.googlePlay?.file
  if (!googleHandoffPath) fail('handoff.googlePlay.file is required')
  const googleHandoff = read(googleHandoffPath)

  requireEqual(manifest.app.name, '38-0', 'app.name')
  requireEqual(manifest.app.bundleId, 'br.com.zero38', 'app.bundleId')
  requireEqual(manifest.app.androidPackage, 'br.com.zero38', 'app.androidPackage')
  requireEqual(manifest.app.authRedirect, 'zero38://auth/callback', 'app.authRedirect')
  requireEqual(manifest.products.apple.monthly, nativeProducts.apple.monthly, 'products.apple.monthly')
  requireEqual(manifest.products.apple.annual, nativeProducts.apple.annual, 'products.apple.annual')
  requireEqual(manifest.products.apple.patronMonthly, nativeProducts.apple.patronMonthly, 'products.apple.patronMonthly')
  requireEqual(manifest.products.apple.patronAnnual, nativeProducts.apple.patronAnnual, 'products.apple.patronAnnual')
  requireEqual(manifest.products.google.monthly, nativeProducts.google.monthly, 'products.google.monthly')
  requireEqual(manifest.products.google.annual, nativeProducts.google.annual, 'products.google.annual')

  requireIncludes(capacitor, "appId: 'br.com.zero38'", 'capacitor.config.ts')
  requireIncludes(androidBuild, 'applicationId "br.com.zero38"', 'android/app/build.gradle')
  requireIncludes(iosProject, 'PRODUCT_BUNDLE_IDENTIFIER = br.com.zero38;', 'ios project')
  requireIncludes(native, "NATIVE_AUTH_REDIRECT = 'zero38://auth/callback'", 'src/native.ts')

  // Version numbers come from store-submission.json, not from literals in this file. Hardcoding
  // `MARKETING_VERSION = 1.0;` and `CURRENT_PROJECT_VERSION = 1;` made this gate pass exactly once:
  // the second native release would have failed here for being version 1.1, which is the one thing
  // a release gate must never do. The manifest is the single source of truth and the four native
  // fields are checked against it.
  const { version, build } = manifest.app
  if (!/^\d+(\.\d+){1,2}$/.test(String(version ?? ''))) fail(`app.version must look like 1.0 or 1.0.2; got ${version}`)
  if (!/^\d+$/.test(String(build ?? '')) || Number(build) < 1) fail(`app.build must be a positive integer; got ${build}`)

  requireIncludes(androidBuild, `versionCode ${build}`, 'android/app/build.gradle')
  requireIncludes(androidBuild, `versionName "${version}"`, 'android/app/build.gradle')
  requireIncludes(iosProject, `MARKETING_VERSION = ${version};`, 'ios project')
  requireIncludes(iosProject, `CURRENT_PROJECT_VERSION = ${build};`, 'ios project')

  // Monotonicity. Both stores reject an upload whose build number is not higher than the last one
  // accepted, so a local decrease is a wasted submission round-trip. Non-decreasing rather than
  // strictly increasing, because re-running the gate on the release currently being prepared must
  // stay green — the baseline advances only when release/last-reviewed.json is updated.
  const baseline = json('release/last-reviewed.json').nativeRelease
  if (baseline) {
    if (Number(build) < Number(baseline.build)) {
      fail(`app.build must not go backwards: ${build} < last submitted ${baseline.build}`)
    }
    if (versionRank(version) < versionRank(baseline.version)) {
      fail(`app.version must not go backwards: ${version} < last submitted ${baseline.version}`)
    }
  }

  for (const command of manifest.setupCommands) {
    const scriptName = command.match(/^npm run ([^ ]+)/)?.[1]
    if (scriptName) requireIncludes(JSON.stringify(pkg.scripts), `"${scriptName}"`, 'package scripts')
    requireIncludes(setup, command, 'SETUP_MONETIZACAO.md')
  }

  for (const url of Object.values(manifest.legal).flatMap((entry) => Object.values(entry))) {
    requireIncludes(review, url, 'APP_STORE_REVIEW.md')
  }

  requireIncludes(setup, manifest.supabase.providerCallbackTemplate, 'SETUP_MONETIZACAO.md')
  requireIncludes(setup, manifest.supabase.nativeStoreWebhookTemplate, 'SETUP_MONETIZACAO.md')
  requireIncludes(review, manifest.reviewAccess.notes, 'APP_STORE_REVIEW.md')
  requireIncludes(listing, 'Native account creation supports email-code, Apple and Google sign-in', 'APP_STORE_LISTING.md')
  requireIncludes(setup, appleHandoffPath, 'SETUP_MONETIZACAO.md')
  requireIncludes(review, appleHandoffPath, 'APP_STORE_REVIEW.md')
  requireIncludes(setup, googleHandoffPath, 'SETUP_MONETIZACAO.md')
  requireIncludes(review, googleHandoffPath, 'APP_STORE_REVIEW.md')
  requireIncludes(appleHandoff, 'Do not rename or commit those files', appleHandoffPath)
  requireIncludes(appleHandoff, manifest.app.bundleId, appleHandoffPath)
  requireIncludes(appleHandoff, manifest.products.apple.monthly, appleHandoffPath)
  requireIncludes(appleHandoff, manifest.products.apple.annual, appleHandoffPath)
  requireIncludes(appleHandoff, manifest.products.apple.patronMonthly, appleHandoffPath)
  requireIncludes(appleHandoff, manifest.products.apple.patronAnnual, appleHandoffPath)
  requireIncludes(appleHandoff, manifest.supabase.providerCallbackTemplate, appleHandoffPath)
  requireIncludes(appleHandoff, manifest.supabase.nativeStoreWebhookTemplate, appleHandoffPath)
  requireIncludes(appleHandoff, 'npm run app:apple-ready', appleHandoffPath)
  requireIncludes(appleHandoff, 'npm run app:apple-setup', appleHandoffPath)
  requireIncludes(gitignore, manifest.handoff.appleFirst.secretDirectory, '.gitignore')

  for (const input of manifest.handoff.appleFirst.requiredInputs) {
    requireIncludes(appleHandoff, input, appleHandoffPath)
    requireIncludes(envExample, `${input}=`, '.env.example')
  }

  requireIncludes(googleHandoff, 'Do not rename or commit this file', googleHandoffPath)
  requireIncludes(googleHandoff, manifest.app.androidPackage, googleHandoffPath)
  requireIncludes(googleHandoff, manifest.products.google.monthly, googleHandoffPath)
  requireIncludes(googleHandoff, manifest.products.google.annual, googleHandoffPath)
  requireIncludes(googleHandoff, manifest.supabase.providerCallbackTemplate, googleHandoffPath)
  requireIncludes(googleHandoff, manifest.supabase.nativeStoreWebhookTemplate, googleHandoffPath)
  requireIncludes(googleHandoff, 'npm run app:google-ready', googleHandoffPath)
  requireIncludes(googleHandoff, 'npm run app:google-setup', googleHandoffPath)
  requireIncludes(gitignore, manifest.handoff.googlePlay.secretDirectory, '.gitignore')

  for (const input of manifest.handoff.googlePlay.requiredInputs) {
    requireIncludes(googleHandoff, input, googleHandoffPath)
    requireIncludes(envExample, `${input}=`, '.env.example')
  }

  console.log(`store submission manifest ok: ${manifestPath}`)
}

main()
