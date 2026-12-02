import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { loadEnv } from 'vite'
import {
  EXTERNAL_SUPPORT_PAYMENTS_MESSAGE,
  NATIVE_LEGAL_LINKS_MESSAGE,
  NATIVE_LEGAL_PAGES_MESSAGE,
  NATIVE_PUBLIC_PRUNED_MESSAGE,
  findExternalLinkingLegalPageOffenders,
  findExternalSupportPaymentOffenders,
  findMissingNativeLegalPageOffenders,
  findUnprunedNativePublicOffenders,
} from './nativeBundleAsserts.mjs'

const root = resolve(import.meta.dirname, '..')
const defaultNativeProductIds = JSON.parse(readFileSync(join(root, 'src/nativeStoreProducts.json'), 'utf8'))

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: root,
    stdio: 'inherit',
    shell: false,
    ...options,
  })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

function output(cmd, args) {
  const result = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', shell: false })
  if (result.status !== 0) return ''
  return `${result.stdout}${result.stderr}`.trim()
}

function javaVersion(javaHome) {
  const java = join(javaHome, 'bin', 'java')
  if (!existsSync(java)) return ''
  return output(java, ['-version'])
}

function findJava21() {
  const candidates = [
    process.env.JAVA_HOME,
    '/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
    '/usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
    output('/usr/libexec/java_home', ['-v', '21']).split('\n').at(-1),
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (/version "21\./.test(javaVersion(candidate))) return candidate
  }

  console.error([
    'JDK 21 is required for the Android native build.',
    'Install it with: HOMEBREW_NO_AUTO_UPDATE=1 brew install openjdk@21',
    'Then run again with: JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home npm run app:check',
  ].join('\n'))
  process.exit(1)
}

function cleanGenerated() {
  for (const path of [
    'dist',
    'android/.gradle',
    'android/build',
    'android/app/build',
    'android/capacitor-cordova-android-plugins/build',
  ]) {
    rmSync(join(root, path), { recursive: true, force: true })
  }
}

// The four bundle checks now live in scripts/nativeBundleAsserts.mjs so `ota:verify` runs exactly
// the same code against the same dist. Keeping them here too would be a second copy that drifts —
// and drift in these specifically means shipping an unapprovable build.
function failOnOffenders(message, offenders) {
  if (!offenders.length) return
  console.error(`${message}:\n${offenders.join('\n')}`)
  process.exit(1)
}

function assertNoExternalSupportPaymentsInBundle() {
  failOnOffenders(EXTERNAL_SUPPORT_PAYMENTS_MESSAGE, findExternalSupportPaymentOffenders({ root }))
}

function assertNativePublicPruned() {
  failOnOffenders(NATIVE_PUBLIC_PRUNED_MESSAGE, findUnprunedNativePublicOffenders({ root }))
}

function assertNativeLegalPagesAvailable() {
  failOnOffenders(NATIVE_LEGAL_PAGES_MESSAGE, findMissingNativeLegalPageOffenders({ root }))
}

function assertNativeLegalPagesDoNotLinkOut() {
  failOnOffenders(NATIVE_LEGAL_LINKS_MESSAGE, findExternalLinkingLegalPageOffenders({ root }))
}

function assertGooglePlayBillingLibrarySupported() {
  const pluginGradle = readFileSync(join(root, 'node_modules/capacitor-plugin-cdv-purchase/android/build.gradle'), 'utf8')
  const match = pluginGradle.match(/com\.android\.billingclient:billing:([0-9]+)\./)
  const major = match ? Number(match[1]) : 0
  if (!Number.isFinite(major) || major < 9) {
    console.error('Google Play Billing Library 9+ is required by the native release gate; v7 reaches Google Play new app/update deprecation on Aug 31, 2026.')
    process.exit(1)
  }
}

function androidGradleExtNumber(name) {
  const variables = readFileSync(join(root, 'android/variables.gradle'), 'utf8')
  const match = variables.match(new RegExp(`${name}\\s*=\\s*([0-9]+)`))
  return match ? Number(match[1]) : 0
}

function nativeProductIdList(ids = defaultNativeProductIds) {
  return [
    ids.apple.monthly,
    ids.apple.annual,
    ids.apple.patronMonthly,
    ids.apple.patronAnnual,
    ids.google.monthly,
    ids.google.annual,
  ]
}

function parseNativeProductIds(raw) {
  return raw.split(',').map((x) => x.trim()).filter(Boolean)
}

function assertSameProductIds(label, expected, actual) {
  const expectedSet = new Set(expected)
  const actualSet = new Set(actual)
  const missing = expected.filter((id) => !actualSet.has(id))
  const extra = actual.filter((id) => !expectedSet.has(id))
  const duplicates = actual.filter((id, index) => actual.indexOf(id) !== index)
  if (missing.length || extra.length || duplicates.length || actual.length !== actualSet.size) {
    console.error([
      `${label} must match the native app product IDs exactly.`,
      `Expected: ${expected.join(',')}`,
      `Actual:   ${actual.join(',') || '(empty)'}`,
      missing.length ? `Missing:  ${missing.join(',')}` : null,
      extra.length ? `Extra:    ${extra.join(',')}` : null,
      duplicates.length ? `Duplicate:${duplicates.join(',')}` : null,
    ].filter(Boolean).join('\n'))
    process.exit(1)
  }
}

function assertNativeProductIdsAligned() {
  const defaultProductIds = nativeProductIdList()
  const defaultCsv = defaultProductIds.join(',')
  const env = { ...loadEnv('production', root, ''), ...process.env }
  const appProductIds = [
    env.VITE_APPLE_MEMBER_MONTHLY_ID || defaultNativeProductIds.apple.monthly,
    env.VITE_APPLE_MEMBER_ANNUAL_ID || defaultNativeProductIds.apple.annual,
    env.VITE_APPLE_PATRON_MONTHLY_ID || defaultNativeProductIds.apple.patronMonthly,
    env.VITE_APPLE_PATRON_ANNUAL_ID || defaultNativeProductIds.apple.patronAnnual,
    env.VITE_GOOGLE_MEMBER_MONTHLY_ID || defaultNativeProductIds.google.monthly,
    env.VITE_GOOGLE_MEMBER_ANNUAL_ID || defaultNativeProductIds.google.annual,
  ]
  const serverProductIds = parseNativeProductIds(env.NATIVE_STORE_PRODUCT_IDS || defaultCsv)

  assertSameProductIds('NATIVE_STORE_PRODUCT_IDS', appProductIds, serverProductIds)

  const sourceChecks = {
    'supabase/functions/native-store-validate/index.ts': defaultCsv,
    'supabase/functions/native-store-webhook/index.ts': defaultCsv,
    'SETUP_MONETIZACAO.md': defaultCsv,
    'APP_STORE_REVIEW.md': defaultCsv,
  }
  for (const [file, needle] of Object.entries(sourceChecks)) {
    const text = readFileSync(join(root, file), 'utf8')
    if (!text.includes(needle)) {
      console.error(`${file} must document/use the default native product IDs: ${needle}`)
      process.exit(1)
    }
  }
}

function assertAndroidTargetSdkSupported() {
  const compileSdk = androidGradleExtNumber('compileSdkVersion')
  const targetSdk = androidGradleExtNumber('targetSdkVersion')
  if (!Number.isFinite(targetSdk) || targetSdk < 35) {
    console.error('Google Play requires new apps and updates to target Android 15 / API level 35 or higher.')
    process.exit(1)
  }
  if (!Number.isFinite(compileSdk) || compileSdk < targetSdk) {
    console.error('Android compileSdkVersion must be at least the targetSdkVersion for native release builds.')
    process.exit(1)
  }
}

function assertAppleSdkToolchainSupported() {
  const version = output('xcodebuild', ['-version'])
  const major = Number(version.match(/Xcode\s+([0-9]+)/)?.[1] ?? 0)
  if (!Number.isFinite(major) || major < 26) {
    console.error('App Store uploads require Xcode 26+ with an iOS 26 SDK since Apr 28, 2026.')
    process.exit(1)
  }
}

function fileText(path) {
  return readFileSync(join(root, path), 'utf8')
}

function assertTextIncludes(path, text, needle) {
  if (!text.includes(needle)) {
    console.error(`${path} must include: ${needle}`)
    process.exit(1)
  }
}

function assertTextExcludes(path, text, needle) {
  if (text.includes(needle)) {
    console.error(`${path} must not include: ${needle}`)
    process.exit(1)
  }
}

function assertNativeUpdaterWired() {
  const iosPackages = fileText('ios/App/CapApp-SPM/Package.swift')
  const iosConfig = JSON.parse(fileText('ios/App/App/capacitor.config.json'))
  const androidSettings = fileText('android/capacitor.settings.gradle')
  const androidPlugins = JSON.parse(fileText('android/app/src/main/assets/capacitor.plugins.json'))

  assertTextIncludes('ios/App/CapApp-SPM/Package.swift', iosPackages, 'CapgoCapacitorUpdater')
  assertTextIncludes('android/capacitor.settings.gradle', androidSettings, "include ':capgo-capacitor-updater'")

  if (!iosConfig.packageClassList?.includes('CapacitorUpdaterPlugin')) {
    console.error('ios/App/App/capacitor.config.json must register CapacitorUpdaterPlugin.')
    process.exit(1)
  }
  if (iosConfig.plugins?.CapacitorUpdater?.autoUpdate !== 'onlyDownload') {
    console.error('The synced iOS updater must use autoUpdate=onlyDownload.')
    process.exit(1)
  }
  if (!androidPlugins.some((plugin) => plugin.pkg === '@capgo/capacitor-updater')) {
    console.error('The synced Android project must register @capgo/capacitor-updater.')
    process.exit(1)
  }
}

function androidManifestPermissions(source) {
  return Array.from(source.matchAll(/<uses-permission\s+[^>]*android:name="([^"]+)"/g), (match) => match[1]).sort()
}

// The merged manifest of the debug build: what the store binary really requests. Firebase Cloud
// Messaging (push notifications) brings network state, wake lock and the c2dm receive permission,
// and must never bring the advertising ID.
function assertMergedAndroidManifestPermissions() {
  const path = 'android/app/build/intermediates/merged_manifest/debug/processDebugMainManifest/AndroidManifest.xml'
  if (!existsSync(join(root, path))) {
    console.error(`Merged Android manifest not found at ${path}: update app-check for the new Android Gradle Plugin layout.`)
    process.exit(1)
  }
  const merged = fileText(path)
  assertTextExcludes(path, merged, 'com.google.android.gms.permission.AD_ID')
  assertTextIncludes(path, merged, 'android.permission.POST_NOTIFICATIONS')
  assertTextIncludes(path, merged, 'android:name="firebase_messaging_auto_init_enabled"')
}

function assertNativeIdentityAndAuthDeepLinks() {
  const capacitor = fileText('capacitor.config.ts')
  const androidBuild = fileText('android/app/build.gradle')
  const androidManifest = fileText('android/app/src/main/AndroidManifest.xml')
  const androidStrings = fileText('android/app/src/main/res/values/strings.xml')
  const iosInfo = fileText('ios/App/App/Info.plist')
  const iosProject = fileText('ios/App/App.xcodeproj/project.pbxproj')
  const native = fileText('src/native.ts')
  const auth = fileText('src/auth.tsx')

  for (const [path, text, needle] of [
    ['capacitor.config.ts', capacitor, "appId: 'br.com.zero38'"],
    ['capacitor.config.ts', capacitor, "appName: '38-0'"],
    ['android/app/build.gradle', androidBuild, 'namespace = "br.com.zero38"'],
    ['android/app/build.gradle', androidBuild, 'applicationId "br.com.zero38"'],
    ['android/app/src/main/res/values/strings.xml', androidStrings, '<string name="app_name">38-0</string>'],
    ['android/app/src/main/res/values/strings.xml', androidStrings, '<string name="title_activity_main">38-0</string>'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:launchMode="singleTask"'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:scheme="zero38"'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:host="auth"'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:path="/callback"'],
    ['ios/App/App/Info.plist', iosInfo, '<key>CFBundleDisplayName</key>'],
    ['ios/App/App/Info.plist', iosInfo, '<string>38-0</string>'],
    ['ios/App/App/Info.plist', iosInfo, '<key>CFBundleURLTypes</key>'],
    ['ios/App/App/Info.plist', iosInfo, '<string>zero38</string>'],
    ['ios/App/App.xcodeproj/project.pbxproj', iosProject, 'PRODUCT_BUNDLE_IDENTIFIER = br.com.zero38;'],
    ['src/native.ts', native, "NATIVE_AUTH_REDIRECT = 'zero38://auth/callback'"],
    ['src/native.ts', native, 'NATIVE_AUTH_REDIRECT_ALLOWLIST = NATIVE_AUTH_REDIRECT'],
    ['src/auth.tsx', auth, 'exchangeCodeForSession(code)'],
    // The store build sends the OAuth callback to the app's deep link, with or without a referral
    // intent appended, and opens the provider itself instead of letting the webview navigate.
    ['src/auth.tsx', auth, 'const redirect = NATIVE_APP_BUILD ? NATIVE_AUTH_REDIRECT : window.location.origin'],
    ['src/auth.tsx', auth, '? { redirectTo, skipBrowserRedirect: true }'],
    ['src/auth.tsx', auth, 'received.protocol === expected.protocol'],
    ['src/auth.tsx', auth, 'received.host === expected.host'],
    ['src/auth.tsx', auth, 'received.pathname === expected.pathname'],
    ['src/auth.tsx', auth, "CapacitorApp.addListener('appUrlOpen'"],
    ['src/auth.tsx', auth, 'CapacitorApp.getLaunchUrl()'],
  ]) {
    assertTextIncludes(path, text, needle)
  }

  assertTextExcludes('android/app/src/main/AndroidManifest.xml', androidManifest, 'android:pathPrefix="/callback"')
  assertTextExcludes('src/auth.tsx', auth, 'supabase.auth.setSession')
}

function assertNativeOrientationPolicy() {
  const androidManifest = fileText('android/app/src/main/AndroidManifest.xml')
  const iosInfo = fileText('ios/App/App/Info.plist')
  const iosProject = fileText('ios/App/App.xcodeproj/project.pbxproj')
  const iphoneOrientations = iosInfo.split('<key>UISupportedInterfaceOrientations</key>')[1]?.split('<key>UISupportedInterfaceOrientations~ipad</key>')[0] ?? ''
  const ipadOrientations = iosInfo.split('<key>UISupportedInterfaceOrientations~ipad</key>')[1] ?? ''

  assertTextIncludes('android/app/src/main/AndroidManifest.xml', androidManifest, 'android:screenOrientation="portrait"')
  assertTextIncludes('ios/App/App.xcodeproj/project.pbxproj', iosProject, 'TARGETED_DEVICE_FAMILY = "1,2";')
  assertTextIncludes('iPhone orientations', iphoneOrientations, 'UIInterfaceOrientationPortrait')
  assertTextExcludes('iPhone orientations', iphoneOrientations, 'UIInterfaceOrientationLandscapeLeft')
  assertTextExcludes('iPhone orientations', iphoneOrientations, 'UIInterfaceOrientationLandscapeRight')

  for (const orientation of [
    'UIInterfaceOrientationPortrait',
    'UIInterfaceOrientationPortraitUpsideDown',
    'UIInterfaceOrientationLandscapeLeft',
    'UIInterfaceOrientationLandscapeRight',
  ]) {
    assertTextIncludes('iPad orientations', ipadOrientations, orientation)
  }
}

function assertNativePrivacyAndSecurityDeclarations() {
  const androidManifest = fileText('android/app/src/main/AndroidManifest.xml')
  const purchaseManifest = fileText('node_modules/capacitor-plugin-cdv-purchase/android/src/main/AndroidManifest.xml')
  const cordovaManifest = fileText('android/capacitor-cordova-android-plugins/src/main/AndroidManifest.xml')
  const networkSecurity = fileText('android/app/src/main/res/xml/network_security_config.xml')
  const dataExtractionRules = fileText('android/app/src/main/res/xml/data_extraction_rules.xml')
  const iosInfo = fileText('ios/App/App/Info.plist')
  const iosProject = fileText('ios/App/App.xcodeproj/project.pbxproj')
  const privacy = fileText('ios/App/App/PrivacyInfo.xcprivacy')
  const iosEntitlements = fileText('ios/App/App/App.entitlements')

  for (const [path, text, needle] of [
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:allowBackup="false"'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:fullBackupContent="false"'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:dataExtractionRules="@xml/data_extraction_rules"'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:networkSecurityConfig="@xml/network_security_config"'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:usesCleartextTraffic="false"'],
    ['android/app/src/main/res/xml/network_security_config.xml', networkSecurity, 'cleartextTrafficPermitted="false"'],
    ['ios/App/App/Info.plist', iosInfo, '<key>ITSAppUsesNonExemptEncryption</key>'],
    ['ios/App/App/Info.plist', iosInfo, '<key>NSAppTransportSecurity</key>'],
    ['ios/App/App/Info.plist', iosInfo, '<key>NSAllowsArbitraryLoads</key>'],
    ['ios/App/App/Info.plist', iosInfo, '<false/>'],
    ['ios/App/App.xcodeproj/project.pbxproj', iosProject, 'PrivacyInfo.xcprivacy in Resources'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, '<key>NSPrivacyTracking</key>'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, '<false/>'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, '<key>NSPrivacyTrackingDomains</key>'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'NSPrivacyCollectedDataTypeEmailAddress'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'NSPrivacyCollectedDataTypeUserID'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'NSPrivacyCollectedDataTypePurchaseHistory'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'NSPrivacyCollectedDataTypeOtherUserContent'],
    // The push token (app 1.0.2): a device ID linked to the account, for app functionality only.
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'NSPrivacyCollectedDataTypeDeviceID'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'NSPrivacyCollectedDataTypePurposeAppFunctionality'],
    // Push notifications: the APNs entitlement, and Firebase fetches no FCM token before the
    // player says yes (the plugin's register() turns auto-init on).
    ['ios/App/App/App.entitlements', iosEntitlements, '<key>aps-environment</key>'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:name="firebase_messaging_auto_init_enabled"\n            android:value="false"'],
    ['android/app/src/main/AndroidManifest.xml', androidManifest, 'android:name="firebase_analytics_collection_enabled"\n            android:value="false"'],
    // Required-reason APIs pulled in by the live-updates plugin: it stores bundle state in
    // UserDefaults (CA92.1), reads bundle modification dates (C617.1) and checks free space before
    // downloading (E174.1). Missing declarations are an ITMS-91053 rejection at upload.
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'NSPrivacyAccessedAPICategoryUserDefaults'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'CA92.1'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'NSPrivacyAccessedAPICategoryFileTimestamp'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'C617.1'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'NSPrivacyAccessedAPICategoryDiskSpace'],
    ['ios/App/App/PrivacyInfo.xcprivacy', privacy, 'E174.1'],
  ]) {
    assertTextIncludes(path, text, needle)
  }

  for (const domain of ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']) {
    assertTextIncludes('android/app/src/main/res/xml/data_extraction_rules.xml', dataExtractionRules, `<exclude domain="${domain}" path="." />`)
  }

  const appPermissions = androidManifestPermissions(androidManifest)
  const purchasePermissions = androidManifestPermissions(purchaseManifest)
  const cordovaPermissions = androidManifestPermissions(cordovaManifest)
  // POST_NOTIFICATIONS (Android 13+) is asked only after the player says yes to push notifications.
  if (appPermissions.join(',') !== 'android.permission.INTERNET,android.permission.POST_NOTIFICATIONS') {
    console.error(`Android app manifest must only request INTERNET and POST_NOTIFICATIONS. Actual: ${appPermissions.join(',') || '(none)'}`)
    process.exit(1)
  }
  if (purchasePermissions.join(',') !== 'com.android.vending.BILLING') {
    console.error(`Play Billing plugin manifest must only request BILLING. Actual: ${purchasePermissions.join(',') || '(none)'}`)
    process.exit(1)
  }
  if (cordovaPermissions.length) {
    console.error(`Cordova plugin manifest must not request extra permissions. Actual: ${cordovaPermissions.join(',')}`)
    process.exit(1)
  }

  const nativeAndroidManifests = `${androidManifest}\n${purchaseManifest}\n${cordovaManifest}`
  for (const forbidden of [
    'android.permission.ACCESS_FINE_LOCATION',
    'android.permission.ACCESS_COARSE_LOCATION',
    'android.permission.CAMERA',
    'android.permission.READ_MEDIA_IMAGES',
    'android.permission.READ_EXTERNAL_STORAGE',
    'com.google.android.gms.permission.AD_ID',
  ]) {
    assertTextExcludes('native Android manifests', nativeAndroidManifests, forbidden)
  }

  for (const forbidden of [
    'NSCameraUsageDescription',
    'NSLocationWhenInUseUsageDescription',
    'NSPhotoLibraryUsageDescription',
    'NSUserTrackingUsageDescription',
  ]) {
    assertTextExcludes('ios/App/App/Info.plist', iosInfo, forbidden)
  }
  // The only background mode is remote notifications (push).
  const backgroundModes = iosInfo.split('<key>UIBackgroundModes</key>')[1]?.split('</array>')[0] ?? ''
  const modes = Array.from(backgroundModes.matchAll(/<string>([^<]+)<\/string>/g), (match) => match[1])
  if (modes.join(',') !== 'remote-notification') {
    console.error(`iOS UIBackgroundModes must only declare remote-notification. Actual: ${modes.join(',') || '(none)'}`)
    process.exit(1)
  }
}

try {
  run('npm', ['run', 'check', '--', 'tests/native-app.test.ts', 'tests/account-deletion.test.ts', 'tests/store-review.test.ts'])
  run('npm', ['run', 'app:submission'])
  run('npm', ['run', 'functions:check'])
  assertNativeProductIdsAligned()
  assertAndroidTargetSdkSupported()
  assertAppleSdkToolchainSupported()
  run('npm', ['run', 'app:build'])
  assertNativeUpdaterWired()
  assertNativeIdentityAndAuthDeepLinks()
  assertNativeOrientationPolicy()
  assertNativePrivacyAndSecurityDeclarations()
  assertNoExternalSupportPaymentsInBundle()
  assertNativePublicPruned()
  assertNativeLegalPagesAvailable()
  assertNativeLegalPagesDoNotLinkOut()
  assertGooglePlayBillingLibrarySupported()
  const java21 = findJava21()
  run('./gradlew', [':app:assembleDebug'], {
    cwd: join(root, 'android'),
    env: { ...process.env, JAVA_HOME: java21 },
  })
  assertMergedAndroidManifestPermissions()
  run('./gradlew', [':app:testDebugUnitTest'], {
    cwd: join(root, 'android'),
    env: { ...process.env, JAVA_HOME: java21 },
  })
  run('./gradlew', [':app:bundleRelease'], {
    cwd: join(root, 'android'),
    env: { ...process.env, JAVA_HOME: java21 },
  })
  run('xcodebuild', [
    '-project', 'ios/App/App.xcodeproj',
    '-scheme', 'App',
    '-configuration', 'Debug',
    '-sdk', 'iphonesimulator',
    '-destination', 'generic/platform=iOS Simulator',
    '-derivedDataPath', '/tmp/38-0-xcode-derived',
    'build',
  ])
  run('xcodebuild', [
    '-project', 'ios/App/App.xcodeproj',
    '-scheme', 'App',
    '-configuration', 'Release',
    '-sdk', 'iphoneos',
    '-destination', 'generic/platform=iOS',
    '-derivedDataPath', '/tmp/38-0-xcode-release-derived',
    'CODE_SIGNING_ALLOWED=NO',
    'build',
  ])
  run('git', ['diff', '--check'])
} finally {
  cleanGenerated()
}
