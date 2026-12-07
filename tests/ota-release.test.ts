// Source-level guards for the OTA release pipeline.
//
// These scripts only ever run by hand, minutes before a bundle reaches real devices, so a mistake
// here is discovered in production. The assertions below pin the properties that make the pipeline
// safe rather than merely present.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

describe('OTA release pipeline', () => {
  const ota = read('scripts/ota.mjs')

  it('builds the native bundle without cap sync', () => {
    // app:build ends in `cap sync`, which copies dist into the iOS/Android projects. Doing that
    // during an OTA release silently moves the BUILTIN bundle out of step with the binary that is
    // actually in the stores, so a later store update would ship something never reviewed.
    expect(ota).toContain('VITE_NATIVE_APP')
    expect(ota).toContain("run('npm', ['run', 'native:prune'])")
    // Asserted against what the script EXECUTES, not what it mentions: the reason for avoiding
    // cap sync is documented in a comment that necessarily names it.
    expect(ota).not.toContain("run('npx', ['cap'")
    expect(ota).not.toContain("'cap', ['sync'")
    expect(ota).not.toContain("run('npm', ['run', 'app:build'])")
  })

  it('refuses to publish a bundle whose fingerprint differs from production', () => {
    // The golden rule: server before client. Publishing a bundle whose engine disagrees with the
    // deployed functions breaks precisely the players who took the update.
    const compatibility = read('scripts/productionCompatibility.mjs')
    const productionReady = read('scripts/app-production-ready.mjs')
    expect(ota).toContain("run('npm', ['run', 'app:production-ready'])")
    expect(compatibility).toContain('engineFingerprint')
    expect(productionReady).toContain('Do not upload this build to TestFlight or OTA.')
    expect(productionReady).not.toContain('skip')
  })

  it('detects chunk references with any quoting style', () => {
    // Dynamic imports are emitted with BACKTICKS (import(`./Season-x.js`)) while static ones use
    // double quotes. A double-quote-only pattern skips every lazy chunk — the exact bundle that
    // boots, marks itself healthy, closes the revert window, and dies later on navigation.
    expect(ota).toContain('["\'`](\\.\\/[A-Za-z0-9_.\\-$]+\\.js)["\'`]')
  })

  it('keeps dist from being mistaken for a web deploy', () => {
    // pre-push runs `npm run deploy`, which is `wrangler pages deploy dist`. A native dist left on
    // disk would put the app bundle on the website.
    expect(ota).toContain("rmSync(join(root, 'dist')")
  })

  it('pins the files that gate the iOS external-payment CTA, the billing screens, the native gate and every file that builds a price', () => {
    // The web Patrono upgrade once reached the apps through Subscription.tsx, which was not pinned.
    // The native gate itself (native.ts), the Woovi client's PIX refusal, the member plans and the
    // store's auto-renewal disclosure joined after it, and then every file that writes a price, holds
    // an amount or picks the price a screen shows (1.0.3 price check). patronOffer.ts joined when the
    // gate that decides where the Patrono sells moved there out of the pinned Benefits.tsx (#135).
    // OTA_PLAN.md says why each file is in or out. tests/ota-billing-pin.test.ts runs the check itself
    // on these paths.
    const pin = JSON.parse(read('release/last-reviewed.json'))
    expect(Object.keys(pin.billingFiles).sort()).toEqual([
      'src/billing.ts',
      'src/blackFriday.ts',
      'src/checkoutSignIn.ts',
      'src/components/AccountModal.tsx',
      'src/components/AppLaunchNotice.tsx',
      'src/components/BlackFridayNotice.tsx',
      'src/components/CardPayerCheckout.tsx',
      'src/components/LifetimePromoBand.tsx',
      'src/components/LifetimePromoNotice.tsx',
      'src/components/PaperInsert.tsx',
      'src/components/SubscriptionDisclosure.tsx',
      'src/components/WooviPixCheckout.tsx',
      'src/memberCallPrice.ts',
      'src/memberPlanChoice.ts',
      'src/memberPlans.ts',
      'src/membershipCopy.ts',
      'src/membershipTiers.ts',
      'src/membershipUpgradeOffer.ts',
      'src/native.ts',
      'src/nativeBilling.ts',
      'src/nativeStoreProducts.json',
      'src/offerErrors.ts',
      'src/patronOffer.ts',
      'src/pixAutoRenewal.ts',
      'src/screens/Benefits.tsx',
      'src/screens/Subscription.tsx',
      'src/useNativeMembershipPrices.ts',
      'src/wooviBilling.ts',
    ])
    // A SHA, or null for a file the approved binary does not have (scripts/otaBillingPin.mjs).
    for (const sha of Object.values(pin.billingFiles)) {
      if (sha !== null) expect(String(sha)).toMatch(/^[0-9a-f]{64}$/)
    }
    // A pinned file can leave the tree before the next store pin (src/membershipUpgradeOffer.ts went
    // with the end of the Member to Patrono upgrade, #143). It stays pinned at the approved binary's
    // SHA, so checkBillingPin reports it as "(missing)" drift that a release has to name. Only a file
    // pinned as null (absent from the approved binary) and absent from the tree would pin nothing.
    for (const [file, sha] of Object.entries(pin.billingFiles)) {
      if (!existsSync(resolve(root, file))) expect(sha, `${file} is missing and pinned as null`).not.toBeNull()
    }
    expect(ota).toContain('checkBillingPin({ root, allowed, baselineSha })')
  })

  it('lets a billing change through only for the pinned files the release names', () => {
    // --allow-billing-change used to switch the whole pin off, so one reviewed edit carried every other
    // drifted file with it. It takes the files now (tests/ota-billing-pin.test.ts runs this CLI on a
    // fixture repo), and the pin keeps holding every file it leaves out.
    expect(ota).toContain('allowed = parseBillingAllowance(args)')
    expect(ota).toContain('checkBillingPin({ root, allowed, baselineSha })')
    expect(ota).not.toContain("flags.has('--allow-billing-change')")
  })

  it('will not publish while a binary sits in store review', () => {
    // resetWhenUpdate wipes OTA bundles on a store update. Publishing mid-review means the approved
    // binary ships already-stale, or lands straight in the version-skew block screen.
    expect(ota).toContain('--reviewed-build-is-live')
    expect(ota).toContain('Waiting for Review')
  })

  it('requires an explicit rollout and refuses a dirty tree', () => {
    const uploadArgs = read('scripts/otaPublishArgs.mjs')
    expect(ota).toContain('--rollout')
    expect(uploadArgs).toContain('--auto-min-update-version')
    expect(uploadArgs).toContain('--fail-on-incompatible')
    expect(ota).toContain("capture('git', ['status', '--porcelain'])")
    expect(ota).toContain('origin/main')
  })

  // Skipped in the public repository: it reads the environment template, which stays private.
  it.skip('loads the Capgo token from an ignored local env without exposing it to Vite', () => {
    const envExample = read('.env.example')
    expect(ota).toContain("loadEnv('production', root, '')")
    expect(ota).toContain('localReleaseEnv.CAPGO_TOKEN')
    expect(ota).toContain('CAPGO_TOKEN is missing')
    expect(ota).not.toContain('VITE_CAPGO_TOKEN')
    expect(envExample).toContain('CAPGO_TOKEN=')
    expect(envExample).not.toContain('VITE_CAPGO_TOKEN')
  })

  it('keeps the OTA stamp out of the immutably-cached asset directories', () => {
    const prune = read('scripts/native-prune.mjs')
    // assets/ and fonts/ are content-hashed and served immutable. A mutable file in there is the
    // cache-poisoning shape that already bit this project twice.
    expect(prune).toContain("'.ota-build.json'")
    expect(prune).toContain("const keepTopLevelDirs = new Set(['assets', 'fonts'])")
    const stampIndex = prune.indexOf("'.ota-build.json'")
    const dirsIndex = prune.indexOf('const keepTopLevelDirs')
    expect(stampIndex).toBeGreaterThan(dirsIndex)
  })

  it('stamps the native store version so cloud channel major gates remain deliverable', () => {
    const uploadArgs = read('scripts/otaPublishArgs.mjs')
    expect(ota).toContain("readFileSync(join(root, 'store-submission.json')")
    expect(ota).toContain('nativeVersion: nativeStoreVersion()')
    expect(uploadArgs).toContain('must keep native major')
  })
})

describe('live-updates disclosure', () => {
  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('documents OTA for App Review in the terms the guidelines are written in', () => {
    const review = read('APP_STORE_REVIEW.md')
    // Guideline 2.3.1 forbids hidden/dormant/undocumented features, and 2.5.2 restricts downloaded
    // code. Silence about a mechanism that ships new JS post-review is the risk; a plain
    // description of its limits is the mitigation.
    expect(review).toContain('Live updates')
    expect(review).toContain('never downloads')
    expect(review).toContain('SHA-256')
    expect(review).toContain('release/last-reviewed.json')
    // The one claim App Review cares about most: OTA cannot turn on something unreviewed.
    expect(review).toMatch(/cannot enable a feature that was not present and reviewed/i)
    // And the standing rule that keeps that claim true.
    expect(review).toMatch(/no submitted binary contains a\s*\n?\s*future-dated feature gate/i)
  })

  it('discloses the update service in both privacy policies', () => {
    const english = read('public/privacy-policy.html')
    const portuguese = read('public/privacidade.html')

    expect(english).toContain('App live updates')
    expect(english).toContain('Capgo')
    expect(english).toMatch(/not.{0,20}the advertising ID/i)
    expect(english).toMatch(/not\s*\n?\s*linked to your 38-0 account/i)

    expect(portuguese).toContain('Atualizações do app')
    expect(portuguese).toContain('Capgo')
    expect(portuguese).toMatch(/não.{0,40}identificador de\s*\n?\s*publicidade/i)

    // tests/store-review.test.ts forbids extensionless internal legal links outside <footer>; the
    // new paragraphs must not have introduced any link at all.
    for (const [name, html] of [['privacy-policy.html', english], ['privacidade.html', portuguese]] as const) {
      const otaParagraph = html.match(/<p>\s*<strong>(?:App live updates|Atualizações do app)[\s\S]*?<\/p>/)
      expect(otaParagraph, `${name} must contain the OTA paragraph`).toBeTruthy()
      expect(otaParagraph?.[0] ?? '').not.toMatch(/<a\b/i)
    }
  })

  it('declares the required-reason APIs the update plugin actually uses', () => {
    const privacy = read('ios/App/App/PrivacyInfo.xcprivacy')
    // Empirically verified against node_modules/@capgo/capacitor-updater/ios/Sources: UserDefaults
    // for bundle state, file timestamps for bundle housekeeping, disk space before download.
    for (const needle of [
      'NSPrivacyAccessedAPICategoryUserDefaults', 'CA92.1',
      'NSPrivacyAccessedAPICategoryFileTimestamp', 'C617.1',
      'NSPrivacyAccessedAPICategoryDiskSpace', 'E174.1',
    ]) {
      expect(privacy).toContain(needle)
    }
    // app:check must enforce it too, or app:release-ready stays blind to a regression.
    expect(read('scripts/app-check.mjs')).toContain('NSPrivacyAccessedAPICategoryFileTimestamp')
  })
})

describe('store submission versioning', () => {
  const submission = read('scripts/store-submission.mjs')

  it('reads versions from the manifest instead of hardcoding 1.0', () => {
    // The literals `MARKETING_VERSION = 1.0;` and `CURRENT_PROJECT_VERSION = 1;` made this gate
    // pass exactly once: the second native release would fail for being 1.1.
    // Again asserted on executable form: the comment above the fix quotes the old literals.
    expect(submission).not.toContain("requireIncludes(iosProject, 'MARKETING_VERSION = 1.0;'")
    expect(submission).not.toContain("requireIncludes(iosProject, 'CURRENT_PROJECT_VERSION = 1;'")
    expect(submission).not.toContain("requireIncludes(androidBuild, 'versionCode 1'")
    expect(submission).not.toContain('requireIncludes(androidBuild, \'versionName "1.0"\'')
    expect(submission).toContain('MARKETING_VERSION = ${version};')
    expect(submission).toContain('CURRENT_PROJECT_VERSION = ${build};')
    expect(submission).toContain('versionCode ${build}')
    expect(submission).toContain('versionName "${version}"')
  })

  it('refuses a version or build that goes backwards', () => {
    // Both stores reject an upload whose build number is not higher than the last accepted one.
    expect(submission).toContain('must not go backwards')
    expect(submission).toContain('release/last-reviewed.json')
  })

  it('ranks versions numerically so 1.10 beats 1.9', async () => {
    const { versionRank: rank } = await import('../scripts/storeVersionRank.mjs')
    expect(rank('1.10')).toBeGreaterThan(rank('1.9'))
    expect(rank('2.0')).toBeGreaterThan(rank('1.99'))
    expect(rank('2.0')).toBeGreaterThan(rank('1.0.3'))
    expect(submission).toContain("import { versionRank } from './storeVersionRank.mjs'")
    expect(submission).toContain('versionRank(version) < versionRank(baseline.version)')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('keeps the manifest and the native projects in agreement today', () => {
    const manifest = JSON.parse(read('store-submission.json'))
    const androidBuild = read('android/app/build.gradle')
    const iosProject = read('ios/App/App.xcodeproj/project.pbxproj')
    expect(androidBuild).toContain(`versionCode ${manifest.app.build}`)
    expect(androidBuild).toContain(`versionName "${manifest.app.version}"`)
    expect(iosProject).toContain(`MARKETING_VERSION = ${manifest.app.version};`)
    expect(iosProject).toContain(`CURRENT_PROJECT_VERSION = ${manifest.app.build};`)
  })
})
