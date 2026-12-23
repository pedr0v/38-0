import { createHash } from 'crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { resolve } from 'path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import capacitorConfig from '../capacitor.config'
import { definedRow, preserveNewerNativeEntitlementFields, preserveWebMembershipFields } from '../supabase/functions/_shared/nativeEntitlement'
import { nativeStoreAccountId, requireRestorableNativeStoreAccount } from '../supabase/functions/_shared/nativeStoreAccount'
import { timingSafeEqual, webhookSecretAuthorized } from '../supabase/functions/_shared/webhookSecret'

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')
const nativeSourceExt = /\.(swift|m|mm|c|cc|cpp|h)$/

function pngInfo(path: string): { width: number, height: number, colorType: number } {
  const png = readFileSync(resolve(rootDir, path))
  const signature = png.subarray(0, 8).toString('hex')
  if (signature !== '89504e470d0a1a0a') throw new Error(`${path} is not a PNG`)
  return {
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    colorType: png.readUInt8(25),
  }
}

function pngSize(path: string): { width: number, height: number } {
  const { width, height } = pngInfo(path)
  return { width, height }
}

async function expectSolidPngColor(path: string, expected: [number, number, number]): Promise<void> {
  const stats = await sharp(resolve(rootDir, path)).stats()
  expect(stats.channels.slice(0, 3).map(({ min, max }) => [min, max])).toEqual(
    expected.map((channel) => [channel, channel]),
  )
}

function md5ToUuid(value: string): string {
  const hash = createHash('md5').update(value).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-3${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

function filesUnder(path: string): string[] {
  const abs = resolve(rootDir, path)
  if (!existsSync(abs)) return []
  const out: string[] = []
  for (const entry of readdirSync(abs)) {
    const child = `${path}/${entry}`
    const stat = statSync(resolve(rootDir, child))
    if (stat.isDirectory()) out.push(...filesUnder(child))
    else if (nativeSourceExt.test(entry)) out.push(child)
  }
  return out
}

function manifestPermissions(source: string): string[] {
  return Array.from(source.matchAll(/<uses-permission\s+[^>]*android:name="([^"]+)"/g), (match) => match[1]).sort()
}

describe('native app configuration', () => {
  // app:check stops at the first literal it cannot find, before the Gradle and Xcode builds, and
  // it only runs by hand before a store release. This runs the same rows on every `npm run check`.
  it('keeps every source literal app:check looks for present in the file it names', () => {
    const appCheck = read('scripts/app-check.mjs')
    const unquote = (literal: string) => literal.slice(1, -1).replace(/\\(.)/g, (_, char: string) => (char === 'n' ? '\n' : char))
    const rows = Array.from(
      appCheck.matchAll(/^ {4}\['([^']+)', \w+, ('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\],$/gm),
      (match) => ({ path: match[1], needle: unquote(match[2]) }),
    )

    expect(rows.length).toBe(appCheck.match(/^ {4}\[/gm)?.length)
    expect(rows.length).toBeGreaterThan(50)
    expect(rows.filter(({ path, needle }) => !read(path).includes(needle)).map(({ path, needle }) => `${path} must include: ${needle}`)).toEqual([])
  })

  it('keeps the native app id and auth deep link aligned', () => {
    const capacitor = read('capacitor.config.ts')
    const androidManifest = read('android/app/src/main/AndroidManifest.xml')
    const androidBuild = read('android/app/build.gradle')
    const androidVariables = read('android/variables.gradle')
    const androidStrings = read('android/app/src/main/res/values/strings.xml')
    const androidUnitTest = read('android/app/src/test/java/br/com/zero38/NativeProjectTest.java')
    const androidInstrumentedTest = read('android/app/src/androidTest/java/br/com/zero38/NativeProjectInstrumentedTest.java')
    const iosInfo = read('ios/App/App/Info.plist')
    const iosProject = read('ios/App/App.xcodeproj/project.pbxproj')
    const native = read('src/native.ts')
    const auth = read('src/auth.tsx')
    const supabase = read('src/lib/supabase.ts')
    const androidSettings = read('android/capacitor.settings.gradle')
    const iosPackages = read('ios/App/CapApp-SPM/Package.swift')
    const appCheck = read('scripts/app-check.mjs')

    expect(capacitor).toContain("appId: 'br.com.zero38'")
    expect(capacitor).toContain("appName: '38-0'")
    expect(androidBuild).toContain('namespace = "br.com.zero38"')
    expect(androidBuild).toContain('applicationId "br.com.zero38"')
    expect(androidVariables).toContain('compileSdkVersion = 36')
    expect(androidVariables).toContain('targetSdkVersion = 36')
    expect(androidVariables).toContain('minSdkVersion = 24')
    expect(androidBuild).toContain('versionCode 9')
    expect(androidBuild).toContain('versionName "2.0"')
    expect(androidStrings).toContain('<string name="app_name">38-0</string>')
    expect(androidStrings).toContain('<string name="title_activity_main">38-0</string>')
    expect(androidUnitTest).toContain('package br.com.zero38;')
    expect(androidUnitTest).toContain('"br.com.zero38", NativeProjectTest.class.getPackage().getName()')
    expect(androidInstrumentedTest).toContain('package br.com.zero38;')
    expect(androidInstrumentedTest).toContain('"br.com.zero38", appContext.getPackageName()')
    expect(existsSync(resolve(rootDir, 'android/app/src/test/java/com/getcapacitor/myapp/ExampleUnitTest.java'))).toBe(false)
    expect(existsSync(resolve(rootDir, 'android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java'))).toBe(false)
    expect(androidUnitTest).not.toContain('com.getcapacitor')
    expect(androidInstrumentedTest).not.toContain('com.getcapacitor')
    expect(capacitor).toContain('StatusBar')
    expect(capacitor).toContain("backgroundColor: '#f1e7d3'")
    expect(capacitor).toContain('showSpinner: false')
    expect(androidManifest).toContain('android:scheme="zero38"')
    expect(androidManifest).toContain('android:host="auth"')
    expect(androidManifest).toContain('android:path="/callback"')
    expect(androidManifest).not.toContain('android:pathPrefix="/callback"')
    expect(iosInfo).toContain('<key>CFBundleDisplayName</key>')
    expect(iosInfo).toContain('<string>38-0</string>')
    expect(iosInfo).toContain('<string>zero38</string>')
    expect(iosInfo).toContain('<key>ITSAppUsesNonExemptEncryption</key>')
    expect(iosInfo).toContain('<false/>')
    expect(iosProject).toContain('PRODUCT_BUNDLE_IDENTIFIER = br.com.zero38;')
    expect(iosProject).toContain('MARKETING_VERSION = 2.0;')
    expect(iosProject).toContain('CURRENT_PROJECT_VERSION = 9;')
    expect(native).toContain("NATIVE_AUTH_REDIRECT = 'zero38://auth/callback'")
    expect(native).toContain('NATIVE_AUTH_REDIRECT_ALLOWLIST = NATIVE_AUTH_REDIRECT')
    expect(native).toContain("export const NATIVE_APP_BUILD = import.meta.env.VITE_NATIVE_APP === '1'")
    expect(native).toContain('VITE_NATIVE_SCREENSHOT_PLATFORM')
    expect(native).toContain('function nativeScreenshotPlatform()')
    expect(native).toContain('export function isNativeExperience(): boolean')
    expect(native).toContain('return NATIVE_APP_BUILD || isNativeApp()')
    expect(native).toContain('export function isNativeStorePreview(): boolean')
    expect(auth).toContain('function isNativeAuthRedirectUrl(url: string): boolean')
    expect(auth).toContain('const expected = new URL(NATIVE_AUTH_REDIRECT)')
    expect(auth).toContain('if (!isNativeAuthRedirectUrl(url)) return')
    expect(auth).toContain('exchangeCodeForSession(code)')
    expect(auth).toContain('function hasStoredAuthSession(): boolean')
    expect(auth).toContain('function shouldBootAuthNow(): boolean')
    expect(auth).not.toContain("path.startsWith('/multi/')")
    expect(auth).not.toContain("path === '/multi'")
    expect(auth).toContain("path === '/admin/members'")
    expect(auth).toContain('const initialAuthBoot = shouldBootAuthNow()')
    expect(auth).toContain('const [authBootRequested, setAuthBootRequested]')
    expect(auth).toContain('const wakeAuth = useCallback(() => {')
    expect(auth).toContain('if (!authBootRequested)')
    expect(auth).toContain('const redirect = NATIVE_APP_BUILD ? NATIVE_AUTH_REDIRECT : window.location.origin')
    expect(auth).toContain('referral_signup_intent=')
    expect(auth).toContain('skipBrowserRedirect: true')
    expect(auth).toContain('await Browser.open({ url: data.url })')
    expect(auth).toContain('await Browser.close().catch(() => {})')
    // Tokens must never be read from the callback URL; a stored session's own token is fine.
    expect(auth).not.toMatch(/['"`]#?(access|refresh)_token/)
    expect(auth).not.toContain('supabase.auth.setSession')
    expect(auth).toContain("CapacitorApp.addListener('appUrlOpen'")
    expect(auth).toContain('CapacitorApp.getLaunchUrl()')
    expect(auth).toContain('if (!active) {')
    expect(auth).toContain('void h.remove()')
    expect(auth).toContain('if (!active || !launch?.url) return')
    expect(appCheck).toContain('function assertNativeIdentityAndAuthDeepLinks()')
    expect(appCheck).toContain('assertNativeIdentityAndAuthDeepLinks()')
    expect(appCheck).toContain("appId: 'br.com.zero38'")
    expect(appCheck).toContain("appName: '38-0'")
    expect(appCheck).toContain('android:scheme="zero38"')
    expect(appCheck).toContain('android:path="/callback"')
    expect(appCheck).toContain('android:pathPrefix="/callback"')
    expect(appCheck).toContain('<key>CFBundleURLTypes</key>')
    expect(appCheck).toContain('<string>zero38</string>')
    expect(appCheck).toContain("NATIVE_AUTH_REDIRECT = 'zero38://auth/callback'")
    expect(appCheck).toContain('received.protocol === expected.protocol')
    expect(appCheck).toContain('received.host === expected.host')
    expect(appCheck).toContain('received.pathname === expected.pathname')
    expect(supabase).toContain("flowType: 'pkce'")
    expect(supabase).toContain('detectSessionInUrl: true')
    expect(androidSettings).toContain("include ':capacitor-status-bar'")
    expect(androidSettings).toContain("include ':capacitor-splash-screen'")
    expect(androidSettings).toContain("include ':capgo-capacitor-updater'")
    expect(iosPackages).toContain('CapacitorStatusBar')
    expect(iosPackages).toContain('CapacitorSplashScreen')
    expect(iosPackages).toContain('CapgoCapacitorUpdater')
    expect(appCheck).toContain('function assertNativeUpdaterWired()')
    expect(appCheck).toContain('assertNativeUpdaterWired()')
  })

  it('gives a slow iPhone enough time to download a whole app update', () => {
    // The iOS plugin cancels a request responseTimeout + 5 s after it starts, moving or not.
    const pluginDefaultSeconds = 20
    const seconds: number = capacitorConfig.plugins?.CapacitorUpdater?.responseTimeout ?? pluginDefaultSeconds
    const requestLimitSeconds = seconds + 5
    const bundleMegabits = 9 * 8
    const slowMegabitsPerSecond = 0.3
    const pluginStuckDownloadSeconds = 600

    expect(requestLimitSeconds).toBeGreaterThanOrEqual(bundleMegabits / slowMegabitsPerSecond)
    // The update check and the download each get the limit, one after the other.
    expect(requestLimitSeconds * 2).toBeLessThan(pluginStuckDownloadSeconds)
  })

  it('ships branded native icons and solid light/dark splash resources', async () => {
    const pkg = read('package.json')
    const nativeAssets = read('scripts/native-assets.mjs')
    const iosIconContents = read('ios/App/App/Assets.xcassets/AppIcon.appiconset/Contents.json')
    const iosSplashContents = read('ios/App/App/Assets.xcassets/Splash.imageset/Contents.json')
    const androidManifest = read('android/app/src/main/AndroidManifest.xml')
    const launcher = read('android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml')
    const launcherRound = read('android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml')
    const launcherBg = read('android/app/src/main/res/values/ic_launcher_background.xml')
    const androidStyles = read('android/app/src/main/res/values/styles.xml')

    expect(androidManifest).toContain('android:icon="@mipmap/ic_launcher"')
    expect(androidManifest).toContain('android:roundIcon="@mipmap/ic_launcher_round"')
    expect(launcher).toContain('@color/ic_launcher_background')
    expect(launcher).toContain('@mipmap/ic_launcher_foreground')
    expect(launcherRound).toContain('@color/ic_launcher_background')
    expect(launcherRound).toContain('@mipmap/ic_launcher_foreground')
    expect(launcherBg).toContain('#19713A')
    expect(androidStyles).toContain('@drawable/splash')
    expect(iosIconContents).toContain('AppIcon-512@2x.png')
    expect(iosSplashContents).toContain('splash-2732x2732.png')
    expect(iosSplashContents).toContain('splash-2732x2732-dark.png')
    expect(iosSplashContents).toContain('"appearance" : "luminosity"')
    expect(iosSplashContents).toContain('"value" : "dark"')
    expect(pkg).toContain('"app:native-assets": "node scripts/native-assets.mjs"')
    expect(nativeAssets).toContain('AppIcon-512@2x.png')
    expect(nativeAssets).toContain('mipmap-xxxhdpi')
    expect(nativeAssets).toContain('ic_launcher_foreground.png')
    expect(nativeAssets).toContain('drawable-port-xxxhdpi/splash.png')
    expect(pkg).toContain('"sharp": "^0.34.5"')
    expect(nativeAssets).toContain("process.env.FONTCONFIG_FILE = join(rootDir, 'scripts/native-fontconfig.xml')")
    expect(nativeAssets).toContain("const { default: sharp } = await import('sharp')")
    expect(nativeAssets).toContain('Expected 1024x1024 RGB iOS icon')
    expect(nativeAssets).toContain("faviconReferencePath = join(rootDir, 'public/favicon-192.png')")
    expect(nativeAssets).toContain("iconYellow: '#f0b313'")
    expect(nativeAssets).toContain('const faviconDigitPaths = {')
    expect(nativeAssets).toContain('androidForegroundScale = 0.8')
    expect(nativeAssets).toContain('normalizedDigitMaskDifference')
    expect(nativeAssets).toContain('sharp.kernel.lanczos3')
    expect(nativeAssets).toContain('Digit-mask normalized pixel difference')
    expect(nativeAssets).toContain('full-bleed square green background')
    expect(nativeAssets).not.toContain('<span foreground="${colors.yellow}">38-</span><span foreground="${colors.red}">0</span>')
    expect(nativeAssets).not.toContain('<div class="mark"><span>3</span><span>8</span></div>')
    expect(nativeAssets).toContain('verifyCenteredDigits')
    expect(nativeAssets).toContain('const splashThemes = {')
    expect(nativeAssets).toContain("background: '#f4efe2'")
    expect(nativeAssets).toContain("background: '#16130d'")
    expect(nativeAssets).toContain('async function renderSplash(file, width, height, themeName)')
    expect(nativeAssets).toContain('channels: 3')
    expect(nativeAssets).toContain('async function verifySolidSplash')
    expect(nativeAssets).toContain('is not uniformly rgb')
    expect(nativeAssets).toContain('solid expected-color RGB PNGs')
    expect(nativeAssets).not.toContain('const splashAntonPaths = {')
    expect(nativeAssets).not.toContain('const splashKickerPaths = {')
    expect(nativeAssets).not.toContain("text: 'ROLANDO O SORTEIO'")
    expect(nativeAssets).not.toContain("text: '5'")
    expect(nativeAssets).not.toContain("text: '33'")
    expect(nativeAssets).not.toContain('splashScoreSvg')
    expect(nativeAssets).not.toContain('splashBarsSvg')
    expect(nativeAssets).not.toContain('verifySplashFrame')
    expect(nativeAssets).toContain('drawable-port-night-xxxhdpi/splash.png')
    expect(nativeAssets).not.toContain('textImage')

    expect(pngInfo('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png')).toEqual({ width: 1024, height: 1024, colorType: 2 })
    expect(pngSize('ios/App/App/Assets.xcassets/Splash.imageset/splash-2732x2732.png')).toEqual({ width: 2732, height: 2732 })
    expect(pngSize('ios/App/App/Assets.xcassets/Splash.imageset/splash-2732x2732-dark.png')).toEqual({ width: 2732, height: 2732 })
    expect(pngSize('android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png')).toEqual({ width: 192, height: 192 })
    expect(pngInfo('android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png')).toEqual({ width: 432, height: 432, colorType: 6 })
    expect(pngSize('android/app/src/main/res/drawable/splash.png')).toEqual({ width: 480, height: 320 })
    expect(pngSize('android/app/src/main/res/drawable-night/splash.png')).toEqual({ width: 480, height: 320 })
    expect(pngSize('android/app/src/main/res/drawable-port-night-xxxhdpi/splash.png')).toEqual({ width: 1280, height: 1920 })
    await expectSolidPngColor('ios/App/App/Assets.xcassets/Splash.imageset/splash-2732x2732.png', [244, 239, 226])
    await expectSolidPngColor('ios/App/App/Assets.xcassets/Splash.imageset/splash-2732x2732-dark.png', [22, 19, 13])
    await expectSolidPngColor('android/app/src/main/res/drawable/splash.png', [244, 239, 226])
    await expectSolidPngColor('android/app/src/main/res/drawable-night/splash.png', [22, 19, 13])
  })

  it('configures native chrome instead of leaving default Capacitor status/splash behavior', () => {
    const pkg = read('package.json')
    const main = read('src/main.tsx')
    const app = read('src/App.tsx')
    const chrome = read('src/nativeChrome.ts')
    const capacitor = read('capacitor.config.ts')
    const css = read('src/index.css')
    const index = read('index.html')

    expect(pkg).toContain('"@capacitor/status-bar"')
    expect(pkg).toContain('"@capacitor/splash-screen"')
    expect(main).toContain('configureNativeChrome()')
    expect(chrome).toContain("if (!isNativeApp()) return")
    expect(chrome).toContain("light: '#f1e7d3'")
    expect(chrome).toContain("dark: '#16130d'")
    expect(chrome).toContain("theme === 'dark' ? Style.Dark : Style.Light")
    expect(chrome).toContain('export function updateNativeChromeTheme')
    expect(chrome).toContain('export function hideNativeSplashAfterBootLoaderMount')
    expect(app).toContain('updateNativeChromeTheme(theme)')
    expect(app).toContain('hideNativeSplashAfterBootLoaderMount()')
    // The first open of an install holds the native splash for its flags (src/onboarding.ts,
    // nativeBootPlan); every other open runs the boot loader as before.
    expect(app).toContain("nativeBoot === 'hold' || (nativeBoot === 'loader' && !nativeBootCycleComplete) || !storageOwnerSettled || nativeShell === null")
    expect(app).toContain("if (nativeBoot === 'splash' && !nativeBootVisible) hideNativeSplashAfterBootLoaderMount()")
    expect(app).toContain('NATIVE_BOOT_COMPLETE_TICK = 12')
    expect(app).toContain('DRAW_LOADING_TICK_MS = 115')
    expect(app).toContain('<DrawLoading variant="boot" onCycleComplete={finishNativeBootCycle} />')
    expect(chrome).toContain('StatusBar.setOverlaysWebView({ overlay: false })')
    expect(chrome).toContain('SplashScreen.hide({ fadeOutDuration: 180 })')
    expect(capacitor).toContain('launchAutoHide: false')
    expect(capacitor).toContain('launchShowDuration: 450')
    expect(capacitor).toContain("backgroundColor: '#f4efe2'")
    expect(index).toContain('document.documentElement.dataset.theme = theme')
    expect(index.indexOf('document.documentElement.dataset.theme = theme')).toBeLessThan(index.indexOf('<style id="critical-shell-css">'))
    expect(app).toContain('const bootTheme = document.documentElement.dataset.theme')
    expect(css).toContain('.draw-loading-boot {')
    expect(css).toContain('background-color: var(--paper)')
    expect(css).toContain('color: var(--ink)')
    expect(css).not.toContain(":root:not([data-theme='dark']) .draw-loading-boot")
  })

  it('uses native-only haptics for app-like action feedback', () => {
    const pkg = read('package.json')
    const androidSettings = read('android/capacitor.settings.gradle')
    const iosPackages = read('ios/App/CapApp-SPM/Package.swift')
    const feedback = read('src/nativeFeedback.ts')
    const app = read('src/App.tsx')
    const account = read('src/components/AccountModal.tsx')

    expect(pkg).toContain('"@capacitor/haptics"')
    expect(androidSettings).toContain("include ':capacitor-haptics'")
    expect(iosPackages).toContain('CapacitorHaptics')
    expect(feedback).toContain("import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics'")
    expect(feedback).toContain("import { isNativeApp } from './native'")
    expect(feedback).toContain('if (!isNativeApp() || !hapticsEnabled()) return')
    expect(feedback).toContain('Haptics.impact({ style })')
    expect(feedback).toContain('Haptics.notification({ type })')
    expect(app).toContain("import { ImpactStyle, nativeImpact } from './nativeFeedback'")
    expect(app).toContain('nativeImpact(ImpactStyle.Light)')
    expect(app).toContain('nativeImpact(ImpactStyle.Medium)')
    expect(account).toContain("import { ImpactStyle, nativeImpact, nativeNotify, NotificationType } from '../nativeFeedback'")
    expect(account).toContain('nativeNotify(NotificationType.Success)')
    expect(account).toContain('NotificationType.Warning')
    expect(account).toContain('nativeNotify(NotificationType.Error)')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('surfaces native offline state without adding network permissions or SDKs', () => {
    const app = read('src/App.tsx')
    const offline = read('src/components/NativeOfflineBanner.tsx')
    const account = read('src/components/AccountModal.tsx')
    const deletion = read('src/accountDeletion.ts')
    const network = read('src/network.ts')
    const css = read('src/index.css')
    const review = read('APP_STORE_REVIEW.md')

    expect(app).toContain("import { NativeOfflineBanner } from './components/NativeOfflineBanner'")
    expect(app).toContain('<NativeOfflineBanner />')
    expect(offline).toContain("import { isNativeExperience } from '../native'")
    expect(offline).toContain("import { onlineNow } from '../network'")
    expect(network).toContain('navigator.onLine !== false')
    expect(network).toContain('export function nativeOffline()')
    expect(offline).toContain("window.addEventListener('online', update)")
    expect(offline).toContain("window.addEventListener('offline', update)")
    expect(offline).toContain("role=\"status\"")
    expect(offline).toContain('login, sync and purchases')
    expect(account).toContain("import { nativeOffline } from '../network'")
    expect(account).toContain('const blockNativeOffline = () => {')
    expect(account).toContain('if (!nativeOffline()) return false')
    expect(account).toContain('Conecte-se para entrar, restaurar compras, assinar ou apagar a conta pelo app')
    expect(account).toContain('if (nativeBillingConfigured() && blockNativeOffline()) return')
    expect(account).toContain('if (blockNativeOffline()) return')
    expect(account).toContain("if ((auth.provider === 'apple' || auth.provider === 'google') && blockNativeOffline()) return")
    expect(deletion).toContain('This does not cancel active Apple/Google subscriptions')
    expect(deletion).toContain('This does not cancel active subscriptions with payment providers')
    expect(account).not.toContain('Apple/Google/Stripe/Asaas/AbacatePay')
    expect(deletion).not.toContain('Apple/Google/Stripe/Asaas/AbacatePay')
    // The shared OverlaySheet holds the drawer in the shared focus trap, which owns Tab, Escape and
    // the focus return to the opener.
    const sheet = read('src/components/OverlaySheet.tsx')
    const trap = read('src/components/useDialogFocusTrap.ts')
    expect(account).toContain("import { OverlaySheet } from './OverlaySheet'")
    expect(sheet).toContain("import { useDialogFocusTrap } from './useDialogFocusTrap'")
    expect(sheet).toContain('useDialogFocusTrap(panelRef, {')
    expect(sheet).toContain('onEscape: () => closeRef.current(),')
    expect(trap).toContain('const FOCUSABLE = [')
    expect(trap).toContain('previous.focus({ preventScroll: true })')
    expect(trap).toContain("event.key === 'Escape'")
    expect(trap).toContain("event.key !== 'Tab'")
    expect(account).toContain('className="account-msg" role="status" aria-live="polite"')
    expect(css).toContain('.native-offline-banner')
    expect(css).toContain('top: var(--safe-top)')
    expect(css).toContain('padding: 8px calc(16px + var(--safe-right)) 8px calc(16px + var(--safe-left))')
    expect(review).toContain('native offline banner uses `navigator.onLine`')
    expect(review).toContain('does not add a native Network permission')
    expect(review).toContain('does not collect, transmit or store connectivity telemetry')
  })

  it('keeps fixed native UI out of notches, home indicators and gesture bars', () => {
    const index = read('index.html')
    const css = read('src/index.css')

    expect(index).toContain('viewport-fit=cover')
    expect(css).toContain('--safe-top: env(safe-area-inset-top, 0px)')
    expect(css).toContain('--safe-right: env(safe-area-inset-right, 0px)')
    expect(css).toContain('--safe-bottom: env(safe-area-inset-bottom, 0px)')
    expect(css).toContain('--safe-left: env(safe-area-inset-left, 0px)')
    // Chrome that physically hugs a screen edge adds the inset to its own padding, so its content
    // clears the notch/home indicator.
    expect(css).toContain('padding: 10px calc(20px + var(--safe-right)) calc(10px + var(--safe-bottom)) calc(20px + var(--safe-left))')
    expect(css).toContain('padding: 9px calc(14px + var(--safe-right)) calc(9px + var(--safe-bottom)) calc(14px + var(--safe-left))')
    expect(css).toContain('.native-app .announce-bar { top: var(--safe-top); }')
    expect(css).toContain('bottom: calc(18px + var(--safe-bottom))')

    // Scroll containers already reserve room for that chrome, so they take the larger of the two
    // instead of stacking them — adding the inset here double-counts it as dead space.
    expect(css).toContain('.native-app .app')
    expect(css).toContain('padding-top: max(14px, var(--safe-top))')
    expect(css).toContain('padding-bottom: max(108px, calc(var(--safe-bottom) + 96px))')
    expect(css).toContain('padding: max(20px, var(--safe-top)) max(20px, var(--safe-right)) max(20px, var(--safe-bottom)) max(20px, var(--safe-left))')
    expect(css).toContain('max-height: calc(100svh - max(32px, calc(var(--safe-top) + var(--safe-bottom) + 32px)))')
    expect(css).toContain('.native-app .app { padding-bottom: max(124px, calc(var(--safe-bottom) + 112px)); }')
    expect(css).toContain('padding-bottom: max(84px, calc(var(--safe-bottom) + 72px))')

    // Multiplayer has no action bar, so it drops the app-level reserve instead of stacking it.
    expect(css).toContain('body .app:has(.multiplayer-screen)')
  })

  it('keeps the account modal above the fixed bars and reachable when it outgrows the screen', () => {
    const css = read('src/index.css')
    const announceLayer = Number(css.split('.announce-bar {')[1]?.split('z-index:')[1]?.split(';')[0])
    const offlineLayer = Number(css.split('.native-offline-banner {')[1]?.split('z-index:')[1]?.split(';')[0])
    const overlayLayer = Number(css.split('.choice-overlay {')[1]?.split('z-index:')[1]?.split(';')[0])

    expect(overlayLayer).toBeGreaterThan(announceLayer)
    expect(overlayLayer).toBeGreaterThan(offlineLayer)
    // Auto margins centre the box without clipping its top once it is taller than the viewport.
    expect(css).toContain('align-items: flex-start')
    expect(css.split('.choice-box {')[1]?.split('}')[0]).toContain('margin: auto')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('keeps phone builds portrait while preserving iPad orientation support', () => {
    const androidManifest = read('android/app/src/main/AndroidManifest.xml')
    const iosInfo = read('ios/App/App/Info.plist')
    const iosProject = read('ios/App/App.xcodeproj/project.pbxproj')
    const appCheck = read('scripts/app-check.mjs')
    const review = read('APP_STORE_REVIEW.md')
    const setup = read('SETUP_MONETIZACAO.md')
    const iphoneOrientations = iosInfo.split('<key>UISupportedInterfaceOrientations</key>')[1]?.split('<key>UISupportedInterfaceOrientations~ipad</key>')[0] ?? ''
    const ipadOrientations = iosInfo.split('<key>UISupportedInterfaceOrientations~ipad</key>')[1] ?? ''

    expect(androidManifest).toContain('android:screenOrientation="portrait"')
    expect(iosProject).toContain('TARGETED_DEVICE_FAMILY = "1,2";')
    expect(iphoneOrientations).toContain('UIInterfaceOrientationPortrait')
    expect(iphoneOrientations).not.toContain('UIInterfaceOrientationLandscapeLeft')
    expect(iphoneOrientations).not.toContain('UIInterfaceOrientationLandscapeRight')
    expect(ipadOrientations).toContain('UIInterfaceOrientationPortrait')
    expect(ipadOrientations).toContain('UIInterfaceOrientationPortraitUpsideDown')
    expect(ipadOrientations).toContain('UIInterfaceOrientationLandscapeLeft')
    expect(ipadOrientations).toContain('UIInterfaceOrientationLandscapeRight')
    expect(appCheck).toContain('function assertNativeOrientationPolicy()')
    expect(appCheck).toContain('assertNativeOrientationPolicy()')
    expect(review).toContain('Phone builds are portrait-first')
    expect(setup).toContain('Orientação nativa')
  })

  it('keeps Android file sharing constrained to app-private storage', () => {
    const androidManifest = read('android/app/src/main/AndroidManifest.xml')
    const filePaths = read('android/app/src/main/res/xml/file_paths.xml')

    expect(androidManifest).toContain('androidx.core.content.FileProvider')
    expect(androidManifest).toContain('android:exported="false"')
    expect(androidManifest).toContain('android:grantUriPermissions="true"')
    expect(filePaths).not.toContain('<external-path')
    expect(filePaths).toContain('<files-path name="app_files" path="." />')
    expect(filePaths).toContain('<cache-path name="app_cache" path="." />')
  })

  it('disables Android backup and device transfer for account-bearing app data', () => {
    const androidManifest = read('android/app/src/main/AndroidManifest.xml')
    const dataExtractionRules = read('android/app/src/main/res/xml/data_extraction_rules.xml')

    expect(androidManifest).toContain('android:allowBackup="false"')
    expect(androidManifest).toContain('android:fullBackupContent="false"')
    expect(androidManifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"')
    expect(dataExtractionRules).toContain('<cloud-backup>')
    expect(dataExtractionRules).toContain('<device-transfer>')
    for (const domain of ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']) {
      expect(dataExtractionRules).toContain(`<exclude domain="${domain}" path="." />`)
    }
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('handles Android hardware back like a native app', () => {
    const app = read('src/App.tsx')
    const native = read('src/native.ts')
    const nativeBack = read('src/nativeBack.ts')
    const draft = read('src/screens/Draft.tsx')
    const season = read('src/screens/Season.tsx')
    const locker = read('src/components/LockerRoom.tsx')
    const account = read('src/components/AccountModal.tsx')
    const header = read('src/components/SiteHeader.tsx')
    const setup = read('SETUP_MONETIZACAO.md')

    expect(app).toContain("import { App as CapacitorApp } from '@capacitor/app'")
    expect(native).toContain("NATIVE_BACK_REQUEST = '38-0:native-back'")
    expect(app).toContain('NATIVE_BACK_REQUEST')
    expect(app).toContain("CapacitorApp.addListener('backButton'")
    expect(app).toContain('new Event(NATIVE_BACK_REQUEST, { cancelable: true })')
    expect(app).toContain('window.dispatchEvent(childBackEvent)')
    expect(app).toContain('if (childBackEvent.defaultPrevented) return')
    expect(nativeBack).toContain('export function useNativeBackHandler')
    expect(nativeBack).toContain('window.addEventListener(NATIVE_BACK_REQUEST, onNativeBack)')
    expect(nativeBack).toContain('event.preventDefault()')
    expect(nativeBack).toContain('handlerRef.current()')
    expect(draft).toContain('useNativeBackHandler(choosing !== null, () => setChoosing(null))')
    expect(season).toContain('useNativeBackHandler(subSlotOpen !== null, () => setSubSlotOpen(null))')
    expect(locker).toContain('useNativeBackHandler(choosing !== null, () => setChoosing(null))')
    expect(account).toContain('useNativeBackHandler(open && !!legalPage, () => setLegalPage(null))')
    expect(app).toContain('let backHandlerDisposed = false')
    expect(app).toContain('if (accountOpen) {')
    expect(app).toContain('setAccountOpen(false)')
    // The ≡ menu closes on the hardware Back before App navigates.
    expect(header).toContain('useNativeBackHandler(menuOpen, closeMenu)')
    expect(app).toContain("if (screen !== 'home') {")
    expect(app).toContain('navigateBack()')
    expect(app).toContain('history.back()')
    expect(app).toContain('CapacitorApp.exitApp()')
    expect(app).toContain('if (backHandlerDisposed) {')
    expect(app).toContain('handler.remove()')
    expect(app).toContain('backHandlerDisposed = true')
    expect(setup).toContain('Back do Android')
    expect(setup).toContain('fecha pickers internos de draft/escalacao')
  })

  it('autosaves a freshly created season before the first match for native interruptions', () => {
    const season = read('src/screens/Season.tsx')
    const autosave = read('src/seasonAutosave.ts')
    const persistence = read('src/persistence.ts')

    expect(persistence).toContain('export interface SaveData')
    expect(season).toContain('useSeasonAutosave({')
    expect(season).toContain('Save even before kickoff')
    expect(autosave).not.toContain('if (season.history.length === 0) return')
    expect(autosave).toContain('saveGame({')
    expect(autosave).toContain('userXI: season.xiByTeam[season.userIndex]')
    expect(autosave).toContain('userTeam: season.teams[season.userIndex]')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('pauses live broadcasts and manager live matches when the native app backgrounds', () => {
    const season = read('src/screens/Season.tsx')
    const broadcast = read('src/components/Broadcast.tsx')
    const review = read('APP_STORE_REVIEW.md')
    const setup = read('SETUP_MONETIZACAO.md')

    expect(season).toContain('interface FanBroadcastState')
    expect(season).toContain('paused: boolean')
    expect(season).toContain('setLive({ match: m, clock: 0, hold: 0, kicksShown: 0, paused: false })')
    expect(season).toContain('<MatchBroadcastTicker')
    expect(broadcast).toContain('if (paused || progress.ended) return')
    expect(broadcast).toContain('if (current.ended) return current')
    expect(season).toContain("import { App as CapacitorApp } from '@capacitor/app'")
    expect(season).toContain("CapacitorApp.addListener('appStateChange'")
    expect(season).toContain('if (state.isActive) return')
    expect(season).toContain('setLive((prev) => prev && !prev.paused')
    expect(season).toContain('clock: fanBroadcastProgressRef.current.clock')
    expect(season).toContain('setLiveMatch((prev) => prev && !prev.paused')
    expect(season).toContain('clock: managerBroadcastProgressRef.current.clock')
    expect(season).toContain('const pauseFanBroadcast = (progress: MatchBroadcastProgress)')
    expect(season).toContain('const resumeFanBroadcast = () => setLive((prev) => (prev ? { ...prev, paused: false } : prev))')
    expect(season).toContain('removeStateListener = () => { void h.remove() }')
    expect(review).toContain('pauses an active live match or broadcast when iOS/Android backgrounds')
    expect(review).toContain('does not collect or transmit lifecycle telemetry')
    expect(setup).toContain('Background do iOS/Android')
    expect(setup).toContain('pausa o relógio localmente')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('uses the platform share sheet instead of web-social result sharing in native builds', () => {
    const pkg = read('package.json')
    const androidSettings = read('android/capacitor.settings.gradle')
    const iosPackages = read('ios/App/CapApp-SPM/Package.swift')
    const season = read('src/screens/Season.tsx')
    const share = read('src/share.ts')
    const review = read('APP_STORE_REVIEW.md')

    expect(pkg).toContain('"@capacitor/share"')
    expect(androidSettings).toContain("include ':capacitor-share'")
    expect(iosPackages).toContain('CapacitorShare')
    expect(share).toContain("import { Share } from '@capacitor/share'")
    expect(share).toContain('export async function nativeShareText')
    expect(share).toContain('Share.canShare()')
    expect(share).toContain('Share.share({')
    expect(season).toContain("import { isNativeApp } from '../native'")
    expect(season).toContain('const nativeApp = isNativeApp()')
    expect(season).toContain('nativeShareText(shareText, shareLink)')
    expect(season).not.toContain('challenge-share-promo')
    expect(season).not.toContain('@jogue38zero')
    expect(season).toContain("shareTo('native')")
    expect(season).toContain('Share from app')
    expect(review).toContain('Native result sharing uses the platform share sheet')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('asks for store ratings only through the native review API, in binaries that have the plugin', () => {
    const pkg = read('package.json')
    const androidSettings = read('android/capacitor.settings.gradle')
    const androidBuild = read('android/app/capacitor.build.gradle')
    const iosPackages = read('ios/App/CapApp-SPM/Package.swift')
    const pluginManifest = read('node_modules/@capacitor-community/in-app-review/android/src/main/AndroidManifest.xml')
    const prompt = read('src/reviewPrompt.ts')
    const review = read('APP_STORE_REVIEW.md')

    expect(pkg).toContain('"@capacitor-community/in-app-review"')
    expect(androidSettings).toContain("include ':capacitor-community-in-app-review'")
    expect(androidBuild).toContain("implementation project(':capacitor-community-in-app-review')")
    expect(iosPackages).toContain('CapacitorCommunityInAppReview')
    // The plugin adds no Android permission (the store declarations stay as they are).
    expect(manifestPermissions(pluginManifest)).toEqual([])
    // Loaded on demand, only once every guard passed: the website never loads it, and a binary
    // from before 1.0.2 (this bundle by OTA) answers false to isPluginAvailable and never asks.
    expect(prompt).not.toMatch(/^import .*@capacitor-community\/in-app-review/m)
    expect(prompt).toContain("await import('@capacitor-community/in-app-review')")
    expect(prompt).toContain('isNativeExperience() && isNativeApp() && Capacitor.isPluginAvailable(REVIEW_PROMPT_PLUGIN)')
    expect(prompt).toContain("REVIEW_PROMPT_PLUGIN = 'InAppReview'")
    expect(review).toContain('Ratings use only the platform review prompt')
    expect(review).toContain('no custom rating dialog')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('renders Cloudflare Turnstile through the bridge page in native builds while native social login uses the system browser', () => {
    const turnstile = read('src/turnstile.ts')
    const auth = read('src/auth.tsx')
    const account = read('src/components/AccountModal.tsx')
    const planStatus = read('src/components/accountPlanStatus.ts')
    // The legal document over the drawer lives in its own component.
    const legal = read('src/components/AccountLegalPanel.tsx')
    const css = read('src/index.css')
    const review = read('APP_STORE_REVIEW.md')
    const setup = read('SETUP_MONETIZACAO.md')

    expect(turnstile).toContain('export const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY')
    expect(turnstile).toContain("export const CAPTCHA_BRIDGE_ORIGIN = 'https://38zero.com.br'")
    expect(turnstile).not.toContain('isNativeExperience() ? undefined')
    expect(planStatus).toContain("import { isNativeExperience, nativeStoreProvider } from '../native'")
    expect(account).toContain("import { isNativeExperience } from '../native'")
    // The sign-in does not depend on the store. The store provider only takes part in the gate that
    // names a website plan inside the apps (the webBilling of Minha assinatura), once.
    expect(planStatus.match(/nativeStoreProvider\(\)/g)).toEqual(['nativeStoreProvider()'])
    expect(account).not.toContain('nativeStoreProvider')
    expect(planStatus).toContain('const webBilling = !isNativeExperience() && !nativeStoreProvider()')
    expect(account).not.toContain('const nativeAuthOnly')
    expect(account).toContain('const captchaBridge = captchaRequired && isNativeExperience()')
    expect(account).toContain('{captchaRequired && !captchaBridge && <div ref={captchaRef} className="account-captcha" />}')
    expect(account).toContain('className="account-captcha account-captcha-bridge"')
    expect(account).not.toContain("nativeProvider === 'google' ? ['google', 'apple'] : ['apple', 'google']")
    expect(account).not.toContain('Sign in with Apple or Google to sync your trophy room')
    expect(account).toContain('Entrar com Apple')
    expect(account).toContain('Entrar com Google')
    expect(auth).toContain("const signInWithOAuth = async (provider: 'apple' | 'google')")
    expect(auth).toContain("const signInWithGoogle = async () => signInWithOAuth('google')")
    expect(auth).toContain("const signInWithApple = async () => signInWithOAuth('apple')")
    expect(auth).toContain('skipBrowserRedirect: true')
    expect(auth).toContain('await Browser.open({ url: data.url })')
    expect(account).toContain('className="account-terms account-auth-terms"')
    expect(account).toContain('By continuing, you agree to the ')
    expect(account).toContain('and acknowledge the ')
    expect(account).not.toContain('function GoogleMark()')
    expect(account).not.toContain('className="google-mark"')
    expect(account).toContain("import { AccountLegalPanel, type AccountLegalPage } from './AccountLegalPanel'")
    expect(legal).toContain('export interface AccountLegalPage {\n  href: string\n  title: string')
    expect(account).toContain('const [legalPage, setLegalPage]')
    expect(account).toContain("import { useNativeBackHandler } from '../nativeBack'")
    expect(account).toContain('useNativeBackHandler(open && !!legalPage, () => setLegalPage(null))')
    expect(account).toContain("if (legalPage) {\n      setLegalPage(null)")
    expect(account).toContain('if (!isNativeExperience()) return')
    expect(account).toContain('onClick={(e) => openLegalDoc(e, termsHref')
    expect(account).toContain('{legalPage && <AccountLegalPanel page={legalPage} onClose={() => setLegalPage(null)} />}')
    expect(legal).toContain('className={`account-legal-frame')
    // The legal document frame stays reachable by Tab inside the drawer.
    expect(read('src/components/OverlaySheet.tsx')).toContain("import { useDialogFocusTrap } from './useDialogFocusTrap'")
    expect(read('src/components/useDialogFocusTrap.ts')).toContain("'iframe'")
    expect(legal).toContain('autoFocus')
    expect(legal).toContain('src={page.href} title={page.title} tabIndex={0}')
    expect(read('src/components/AccountModal.css')).toContain('.account-drawer .account-legal-panel')
    expect(css).toContain('.account-legal-panel')
    expect(css).toContain('.account-legal-frame')
    expect(review).toContain('the native app shows a Cloudflare Turnstile check inside an embedded page from')
    expect(review).not.toContain('also does not load Cloudflare Turnstile')
    expect(review).toContain('The native app and website support account creation through email OTP')
    expect(review).toContain('explicit Apple EULA and Privacy Policy links')
    expect(review).toContain('open in the native browser')
    expect(setup).toContain('links de Termos/Privacidade')
    expect(setup).toContain('painel interno')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('binds native store receipts to the signed-in account when stores return account ids', () => {
    const nativeBilling = read('src/nativeBilling.ts')
    const appCheck = read('scripts/app-check.mjs')
    const nativeAccount = read('supabase/functions/_shared/nativeStoreAccount.ts')
    const membership = read('supabase/functions/_shared/membership.ts')
    const validator = read('supabase/functions/native-store-validate/index.ts')
    const webhook = read('supabase/functions/native-store-webhook/index.ts')
    const sync = read('supabase/functions/native-store-sync/index.ts')
    const migration = read('supabase/migrations/0013_native_app_billing.sql')
    const auth = read('src/auth.tsx')
    const account = read('src/components/AccountModal.tsx')
    const planStatus = read('src/components/accountPlanStatus.ts')
    const setup = read('SETUP_MONETIZACAO.md')
    const nativeProducts = JSON.parse(read('src/nativeStoreProducts.json')) as {
      apple: { monthly: string, annual: string, patronMonthly: string, patronAnnual: string }
      google: { monthly: string, annual: string }
    }
    const defaultProductCsv = [
      nativeProducts.apple.monthly,
      nativeProducts.apple.annual,
      nativeProducts.apple.patronMonthly,
      nativeProducts.apple.patronAnnual,
      nativeProducts.google.monthly,
      nativeProducts.google.annual,
    ].join(',')

    expect(nativeBilling).toContain("store.obfuscator = 'uuid'")
    expect(nativeBilling).toContain('store.applicationUsername = () => nativeStoreUserId')
    expect(nativeBilling).toContain("export const NATIVE_PURCHASE_SYNCED = '38-0:native-purchase-synced'")
    expect(nativeBilling).toContain('window.dispatchEvent(new Event(NATIVE_PURCHASE_SYNCED))')
    expect(nativeBilling).toContain('export function setNativeStoreUserId(userId: string | null)')
    expect(nativeBilling).toContain('if (userId !== undefined) setNativeStoreUserId(userId)')
    expect(auth).toContain('setNativeStoreUserId(userId)')
    expect(auth).toContain('NATIVE_PURCHASE_SYNCED')
    expect(auth).toContain('window.addEventListener(NATIVE_PURCHASE_SYNCED, onNativePurchaseSynced)')
    expect(auth).toContain("CapacitorApp.addListener('appStateChange'")
    expect(auth).toContain('foreground.onStateChange(state.isActive)')
    expect(auth).toContain("console.warn('[auth] native foreground purchase sync failed:', e)")
    expect(setup).toContain('abrir, logar e voltar do background para o primeiro plano')
    expect(setup).toContain('VoidedPurchaseNotification')
    expect(setup).toContain('dois perfis não conseguem reivindicar o mesmo recibo')
    expect(auth).toContain('void loadProfile(userId)')
    expect(account).toContain('restoreNativePurchases(auth.userId)')
    expect(validator).toContain("requireProfileRestorableNativeStoreAccount('apple', text(payload.appAccountToken), userId, 'apple_original_transaction_id', original)")
    expect(validator).toContain('appleSubscriptionEntitlementPaid(expiresMs, revoked)')
    expect(validator).toContain('const revoked = !!num(payload.revocationDate)')
    expect(validator).toContain("requireProfileRestorableNativeStoreAccount('google', text(externalAccount.obfuscatedExternalAccountId), userId, 'google_purchase_token', token)")
    expect(validator).toContain("profileUserIdFor('native_store_account_id', id)")
    expect(nativeAccount).toContain("throw new Error(`${platform}-account-missing`)")
    expect(nativeAccount).toContain('userIdForReceipt')
    expect(validator).toContain('receipt.additionalData?.obfuscatedUsername')
    expect(validator).toContain('validateApple(receipt, user.id)')
    expect(validator).toContain('validateGoogle(receipt, user.id)')
    expect(nativeBilling).toContain('void receipt.finish()')
    expect(validator).not.toContain('isAcknowledged: true')
    expect(validator).toContain("throw new Error('missing-apple-signed-transaction-info')")
    expect(validator).toContain('const payload = decodeJwtPayload(signed)')
    expect(validator).not.toContain('const payload = signed ? decodeJwtPayload(signed) : localPayload')
    expect(webhook).toContain('userIdFromStoreAccount(admin, text(verifiedTx.appAccountToken))')
    expect(webhook).toContain('const signedTransactionInfo = text(appStoreData.signedTransactionInfo)')
    expect(webhook).toContain("throw new Error('missing-apple-signed-transaction-info')")
    expect(webhook).toContain('const verifiedTx = decodeJwtPayload(signedTransactionInfo)')
    expect(webhook).not.toContain(': localTx')
    expect(webhook).toContain('appleSubscriptionEntitlementPaid(expiresMs, revoked)')
    expect(webhook).toContain('handleAppleRenewalOnly(eventType, eventId)')
    expect(webhook).toContain('const revoked = !!num(verifiedTx.revocationDate)')
    expect(webhook).not.toContain('appleSubscriptionEntitlementPaid(expiresMs, revoked, eventType)')
    expect(webhook).not.toContain('native_subscription_renews: renews')
    expect(webhook).toContain('record(subscription.externalAccountIdentifiers).obfuscatedExternalAccountId')
    expect(webhook).toContain('function handleGoogleVoidedPurchase')
    expect(webhook).toContain('payload.voidedPurchaseNotification')
    expect(webhook).toContain("eventType: 'VOIDED_PURCHASE'")
    expect(webhook).toContain('googlePlaySubscriptionEntitlementPaid(expiryMs, state)')
    expect(webhook).not.toContain('googlePlaySubscriptionEntitlementPaid(expiryMs, state, eventType)')
    expect(webhook).not.toContain('googleProfileForToken(token)')
    expect(webhook).toContain('eventType: verifiedEventType')
    expect(webhook).toContain("const eventType = state ?? 'SUBSCRIPTION_STATE_UNSPECIFIED'")
    expect(webhook).toContain("assertSameUser('apple', mappedUserId, storeUserId)")
    expect(webhook).toContain("assertSameUser('google', mappedUserId, storeUserId)")
    expect(migration).toContain('native_store_account_id text')
    expect(migration).toContain('create unique index if not exists profiles_apple_original_transaction_key')
    expect(migration).toContain('create unique index if not exists profiles_google_purchase_token_key')
    expect(migration).toContain('create unique index if not exists profiles_native_store_account_key')
    expect(migration).toContain('native_subscription_status text')
    expect(migration).toContain('native_subscription_renews boolean')
    expect(validator).toContain('native_subscription_status: entitlement.providerStatus')
    expect(validator).toContain('native_subscription_renews: entitlement.renews')
    expect(validator).toContain('applyBillingEvent(asBillingDbClient(admin), billingEvent(user.id, entitlement))')
    expect(webhook).toContain('native_subscription_status: entitlement.providerStatus')
    expect(webhook).toContain('native_subscription_renews: entitlement.renews')
    expect(webhook).toContain('applyBillingEvent(db, billingEvent(userId, entitlement))')
    expect(membership).toContain('preserveNewerNativeEntitlementFields(incoming, profile)')
    expect(membership).toContain('preserveWebMembershipFields(preserveNewerNativeEntitlementFields')
    expect(membership).toContain("db.from('profiles').upsert(row, { onConflict: 'id' })")
    expect(sync).toContain('native_subscription_status,native_subscription_renews')
    expect(sync).toContain('native_store_account_id: nativeStoreAccountId(user.id)')
    expect(nativeBilling).toContain('const registered = await registerNativeStoreAccount(owner)')
    expect(nativeBilling).toContain('if (!registered.ok) return registered')
    expect(nativeBilling).toContain('if (!result.ok) initializePromise = null')
    expect(nativeBilling).toContain('store-init-failed')
    expect(nativeBilling).toContain('let nativeStoreHandlersInstalled = false')
    expect(nativeBilling).toContain('if (!nativeStoreHandlersInstalled)')
    expect(nativeBilling).toContain('nativeStoreHandlersInstalled = true')
    expect(nativeBilling).toContain('let nativeStoreProductsRegisteredFor: unknown = null')
    expect(nativeBilling).toContain('if (nativeStoreProductsRegisteredFor !== platform)')
    expect(nativeBilling).toContain('nativeStoreProductsRegisteredFor = platform')
    expect(nativeBilling).toContain("import defaultNativeProductIds from './nativeStoreProducts.json'")
    expect(nativeBilling).toContain('isNativeStorePreview')
    expect(nativeBilling).toContain('(isNativeApp() || isNativeStorePreview()) && !!nativeStoreProvider()')
    expect(nativeBilling).toContain('VITE_APPLE_MEMBER_MONTHLY_ID || defaultNativeProductIds.apple.monthly')
    expect(nativeBilling).toContain('VITE_APPLE_MEMBER_ANNUAL_ID || defaultNativeProductIds.apple.annual')
    expect(nativeBilling).toContain('VITE_GOOGLE_MEMBER_MONTHLY_ID || defaultNativeProductIds.google.monthly')
    expect(nativeBilling).toContain('VITE_GOOGLE_MEMBER_ANNUAL_ID || defaultNativeProductIds.google.annual')
    expect(validator).toContain(`|| '${defaultProductCsv}'`)
    expect(webhook).toContain(`|| '${defaultProductCsv}'`)
    expect(setup).toContain('src/nativeStoreProducts.json')
    expect(setup).toContain('o secret `NATIVE_STORE_PRODUCT_IDS` precisa listar exatamente os mesmos seis IDs')
    expect(appCheck).toContain("src/nativeStoreProducts.json")
    expect(appCheck).toContain('assertNativeProductIdsAligned()')
    expect(appCheck).toContain('NATIVE_STORE_PRODUCT_IDS')
    expect(appCheck).toContain('must match the native app product IDs exactly')
    expect(nativeBilling).toContain('await store.update()')
    // The native app shows only store prices. It never falls back to a web price.
    expect(account).toContain("const monthlyPrice = appStoreBilling ? storePriceLabel('monthly') : priceLabel('monthly')")
    expect(account).toContain('useNativeMembershipPrices(open && nativeBillingConfigured())')
    expect(account).toContain('const appStorePurchase = nativeBillingConfigured()')
    expect(account).toContain('startNativeCheckout(intent.cycle, auth.userId)')
    expect(account).toContain('if (auth.userId) await syncNativePurchases(auth.userId).catch(() => {})')
    expect(account).toContain('Purchase submitted — Apple/Google may take a few seconds to confirm it')
    expect(account).toContain("error: 'not-signed-in'")
    expect(account).toContain('Membership is already linked to this account. New in-app purchases use Apple/Google.')
    expect(account).not.toContain('Manage it through the original provider')
    expect(account).toContain('const hasPix = !appStoreBilling && (pixAvailable() || wooviPixAvailable())')
    expect(account).toContain('const renewalDays = !appStoreBilling && auth.paid')
    expect(account).toContain('disabled={appStoreBilling && !monthlyPrice}')
    expect(account).toContain('Subscribe in app')
    expect(planStatus).toContain('export function accountPlanStatus(auth: PlanClocks)')
    expect(account).toContain('const manageAction: ReactNode = nativeExternalProvider')
    expect(account).not.toContain('{(auth.paid || auth.provider) && !nativeExternalProvider && (')
    expect(planStatus).toContain('Canceled — member until')
    expect(appCheck).toContain("[':app:assembleDebug']")
    expect(appCheck).toContain("[':app:testDebugUnitTest']")
    expect(appCheck).toContain("[':app:bundleRelease']")
    expect(appCheck).toContain("'-configuration', 'Release'")
    expect(appCheck).toContain("'-sdk', 'iphoneos'")
    expect(appCheck).toContain("'CODE_SIGNING_ALLOWED=NO'")
    expect(appCheck).toContain('assertAndroidTargetSdkSupported()')
    expect(appCheck).toContain('Google Play requires new apps and updates to target Android 15 / API level 35 or higher.')
    expect(appCheck).toContain('compileSdkVersion must be at least the targetSdkVersion')
    expect(appCheck).toContain('assertAppleSdkToolchainSupported()')
    expect(appCheck).toContain('App Store uploads require Xcode 26+ with an iOS 26 SDK since Apr 28, 2026.')
  })

  it('records the App Store price, currency and environment on both Apple audit paths', () => {
    const validator = read('supabase/functions/native-store-validate/index.ts')
    const webhook = read('supabase/functions/native-store-webhook/index.ts')

    expect(validator).toContain('appleAudit: appleTransactionAudit(payload)')
    expect(webhook).toContain('appleAudit: appleTransactionAudit(verifiedTx)')
    for (const source of [validator, webhook]) {
      expect(source).toContain('entitlement.appleAudit?.sandbox')
      expect(source).toContain('amount: entitlement.appleAudit?.amount')
      expect(source).toContain('currency: entitlement.appleAudit?.currency')
      expect(source).toContain('context: entitlement.appleAudit?.context')
    }
  })

  it('derives store account ids with the purchase plugin UUID obfuscation format', () => {
    const userId = '00000000-0000-4000-8000-000000000000'

    expect(nativeStoreAccountId(userId)).toBe(md5ToUuid(userId))
    expect(nativeStoreAccountId(userId)).not.toBe(userId)
  })

  it('allows restore after account deletion without letting active profiles steal receipts', async () => {
    const oldUser = '11111111-1111-4111-8111-111111111111'
    const newUser = '22222222-2222-4222-8222-222222222222'
    const oldStoreAccount = nativeStoreAccountId(oldUser)
    const newStoreAccount = nativeStoreAccountId(newUser)
    const emptyOwners = {
      userIdForStoreAccount: async () => undefined,
      userIdForReceipt: async () => undefined,
    }

    await expect(requireRestorableNativeStoreAccount('apple', newStoreAccount, newUser, emptyOwners)).resolves.toBeUndefined()
    await expect(requireRestorableNativeStoreAccount('apple', oldStoreAccount, newUser, emptyOwners)).resolves.toBeUndefined()
    await expect(requireRestorableNativeStoreAccount('google', undefined, newUser, emptyOwners)).rejects.toThrow('google-account-missing')
    await expect(requireRestorableNativeStoreAccount('google', oldStoreAccount, newUser, {
      userIdForStoreAccount: async () => oldUser,
      userIdForReceipt: async () => undefined,
    })).rejects.toThrow('google-account-mismatch')
    await expect(requireRestorableNativeStoreAccount('apple', oldStoreAccount, newUser, {
      userIdForStoreAccount: async () => undefined,
      userIdForReceipt: async () => oldUser,
    })).rejects.toThrow('apple-account-mismatch')
    await expect(requireRestorableNativeStoreAccount('apple', oldStoreAccount, newUser, {
      userIdForStoreAccount: async () => undefined,
      userIdForReceipt: async () => newUser,
    })).resolves.toBeUndefined()
  })

  it('does not let expired native receipts revoke an active web-provider membership', () => {
    const future = new Date(Date.now() + 86_400_000).toISOString()
    const compact = definedRow({
      native_store_platform: 'apple',
      apple_original_transaction_id: '1000000000000000',
      google_purchase_token: undefined,
      google_order_id: undefined,
      native_subscription_renews: null,
    })

    expect(compact).toEqual({
      native_store_platform: 'apple',
      apple_original_transaction_id: '1000000000000000',
      native_subscription_renews: null,
    })

    const expiredNative = preserveWebMembershipFields({
      id: 'user-id',
      paid: false,
      paid_until: '2025-01-01T00:00:00.000Z',
      renews_at: '2025-01-01T00:00:00.000Z',
      native_subscription_status: 'expired',
    }, {
      paid: true,
      paid_until: future,
      stripe_customer_id: 'cus_123',
    })

    expect(expiredNative).not.toHaveProperty('paid')
    expect(expiredNative).not.toHaveProperty('paid_until')
    expect(expiredNative).not.toHaveProperty('renews_at')
    expect(expiredNative.native_subscription_status).toBe('expired')

    const nativeOnly = preserveWebMembershipFields({ paid: false, paid_until: '2025-01-01T00:00:00.000Z' }, { paid: false })
    expect(nativeOnly).toMatchObject({ paid: false, paid_until: '2025-01-01T00:00:00.000Z' })
  })

  it('does not let stale native receipts shorten a newer active native entitlement', () => {
    const now = Date.parse('2026-06-27T12:00:00.000Z')
    const stale = preserveNewerNativeEntitlementFields({
      id: 'user-id',
      paid: false,
      paid_until: '2026-06-15T00:00:00.000Z',
      renews_at: '2026-06-15T00:00:00.000Z',
      native_store_platform: 'apple',
      native_store_account_id: 'store-account',
      native_subscription_product_id: 'ios_member_monthly',
      native_subscription_status: 'EXPIRED',
      native_subscription_renews: false,
      native_subscription_expires_at: '2026-06-15T00:00:00.000Z',
      apple_original_transaction_id: '1000000000000000',
      apple_transaction_id: '1000000000000001',
    }, {
      paid: true,
      paid_until: '2026-07-15T00:00:00.000Z',
      native_store_platform: 'apple',
      native_store_account_id: 'store-account',
      native_subscription_expires_at: '2026-07-15T00:00:00.000Z',
      apple_original_transaction_id: '1000000000000000',
      apple_transaction_id: '1000000000000002',
    }, now)

    expect(stale).not.toHaveProperty('paid')
    expect(stale).not.toHaveProperty('paid_until')
    expect(stale).not.toHaveProperty('renews_at')
    expect(stale).not.toHaveProperty('native_subscription_expires_at')
    expect(stale).not.toHaveProperty('native_subscription_status')
    expect(stale).not.toHaveProperty('apple_transaction_id')
    expect(stale).toEqual({ id: 'user-id' })

    const current = preserveNewerNativeEntitlementFields({
      paid: true,
      paid_until: '2026-08-15T00:00:00.000Z',
      native_store_platform: 'apple',
      native_subscription_expires_at: '2026-08-15T00:00:00.000Z',
      apple_original_transaction_id: '1000000000000000',
    }, {
      paid: true,
      native_store_platform: 'apple',
      native_subscription_expires_at: '2026-07-15T00:00:00.000Z',
      apple_original_transaction_id: '1000000000000000',
    }, now)

    expect(current).toMatchObject({
      paid: true,
      paid_until: '2026-08-15T00:00:00.000Z',
      native_subscription_expires_at: '2026-08-15T00:00:00.000Z',
    })
  })

  it('accepts a newer Patrono upgrade with a shorter period and ignores a delayed Membro event', () => {
    const now = Date.parse('2026-09-23T12:00:00.000Z')
    const patronUpgrade = {
      paid: true,
      paid_until: '2026-10-23T00:00:00.000Z',
      patron_until: '2026-10-23T00:00:00.000Z',
      native_store_platform: 'apple',
      native_store_account_id: 'store-account',
      native_subscription_product_id: 'ios_patron_monthly',
      native_subscription_purchased_at: '2026-09-23T00:00:00.000Z',
      native_subscription_expires_at: '2026-10-23T00:00:00.000Z',
    }
    const oldMember = {
      paid: true,
      paid_until: '2027-03-01T00:00:00.000Z',
      native_store_platform: 'apple',
      native_store_account_id: 'store-account',
      native_subscription_product_id: 'ios_member_annual',
      native_subscription_purchased_at: '2026-03-01T00:00:00.000Z',
      native_subscription_expires_at: '2027-03-01T00:00:00.000Z',
    }
    expect(preserveNewerNativeEntitlementFields(patronUpgrade, oldMember, now)).toEqual(patronUpgrade)
    const stale = preserveNewerNativeEntitlementFields(oldMember, patronUpgrade, now)
    expect(stale).not.toHaveProperty('paid')
    expect(stale).not.toHaveProperty('native_subscription_product_id')
    expect(stale).not.toHaveProperty('native_subscription_purchased_at')
  })

  it('bundles the iOS privacy manifest with app-level data declarations', () => {
    const project = read('ios/App/App.xcodeproj/project.pbxproj')
    const privacy = read('ios/App/App/PrivacyInfo.xcprivacy')

    expect(project).toContain('PrivacyInfo.xcprivacy in Resources')
    expect(privacy).toContain('<key>NSPrivacyTracking</key>')
    expect(privacy).toContain('<false/>')
    expect(privacy).toContain('NSPrivacyCollectedDataTypeEmailAddress')
    expect(privacy).toContain('NSPrivacyCollectedDataTypeUserID')
    expect(privacy).toContain('NSPrivacyCollectedDataTypePurchaseHistory')
    expect(privacy).toContain('NSPrivacyCollectedDataTypeOtherUserContent')
    expect(privacy).toContain('NSPrivacyCollectedDataTypePurposeAppFunctionality')
    // The push token (app 1.0.2): a device ID linked to the account, not used for tracking.
    const deviceId = privacy.split('<string>NSPrivacyCollectedDataTypeDeviceID</string>')[1]?.split('</dict>')[0] ?? ''
    expect(deviceId).toMatch(/<key>NSPrivacyCollectedDataTypeLinked<\/key>\s*<true\/>/)
    expect(deviceId).toMatch(/<key>NSPrivacyCollectedDataTypeTracking<\/key>\s*<false\/>/)
    expect(deviceId).toContain('NSPrivacyCollectedDataTypePurposeAppFunctionality')
    expect(deviceId).not.toContain('ThirdPartyAdvertising')
  })

  it('adopts the UIScene lifecycle so iOS 27 SDK builds do not abort at launch', () => {
    // Built with the iOS 27 SDK, an app without a scene manifest is killed in
    // _UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption before the web view loads.
    const iosInfo = read('ios/App/App/Info.plist')
    const project = read('ios/App/App.xcodeproj/project.pbxproj')
    const sceneDelegate = read('ios/App/App/SceneDelegate.swift')
    const manifest = iosInfo.split('<key>UIApplicationSceneManifest</key>')[1]?.split('<key>UILaunchStoryboardName</key>')[0] ?? ''

    expect(manifest).toContain('<key>UIWindowSceneSessionRoleApplication</key>')
    expect(manifest).toContain('<string>$(PRODUCT_MODULE_NAME).SceneDelegate</string>')
    // The window and CAPBridgeViewController keep coming from the main storyboard.
    expect(manifest).toMatch(/<key>UISceneStoryboardFile<\/key>\s*<string>Main<\/string>/)
    expect(manifest).toMatch(/<key>UIApplicationSupportsMultipleScenes<\/key>\s*<false\/>/)
    expect(project).toContain('SceneDelegate.swift in Sources')
    // With a scene manifest iOS delivers deep links to the scene, not the AppDelegate; they must
    // still reach Capacitor so appUrlOpen and getLaunchUrl keep working (auth callback, links).
    expect(sceneDelegate).toContain('connectionOptions.urlContexts')
    expect(sceneDelegate).toContain('ApplicationDelegateProxy.shared.application(UIApplication.shared, open:')
    expect(sceneDelegate).toContain('ApplicationDelegateProxy.shared.application(UIApplication.shared, continue:')
  })

  it('keeps required-reason API usage aligned with the iOS privacy manifest', () => {
    const privacy = read('ios/App/App/PrivacyInfo.xcprivacy')
    // Every plugin shipping Swift into the binary must be scanned. filesUnder() returns [] for a
    // path that does not exist, so a wrong or forgotten entry leaves this test GREEN against an
    // incomplete manifest — which surfaces as an ITMS-91053 rejection at upload instead.
    const pluginSourceRoots = [
      'node_modules/@capacitor/app/ios/Sources',
      'node_modules/@capacitor/browser/ios/Sources',
      'node_modules/@capacitor/haptics/ios/Sources',
      'node_modules/@capacitor/push-notifications/ios/Sources',
      'node_modules/@capacitor/ios/Capacitor',
      'node_modules/@capacitor/ios/CapacitorCordova',
      // Was missing while @capacitor/share shipped in the binary — a pre-existing hole.
      'node_modules/@capacitor/share/ios/Sources',
      'node_modules/@capacitor/splash-screen/ios/Sources',
      'node_modules/@capacitor/status-bar/ios/Sources',
      'node_modules/capacitor-plugin-cdv-purchase/ios/Sources',
      'node_modules/@capgo/capacitor-updater/ios/Sources',
    ]
    for (const pluginRoot of pluginSourceRoots) {
      expect(filesUnder(pluginRoot).length, `${pluginRoot} scanned no files — wrong path or missing dependency`).toBeGreaterThan(0)
    }
    const sourceFiles = [...filesUnder('ios/App/App'), ...pluginSourceRoots.flatMap((dir) => filesUnder(dir))]
    const requiredReasonApis = [
      { category: 'NSPrivacyAccessedAPICategoryUserDefaults', pattern: /\b(NSUserDefaults|UserDefaults)\b/ },
      {
        category: 'NSPrivacyAccessedAPICategoryFileTimestamp',
        // The C-style calls are not the only way to read a timestamp. Capgo reads modification
        // dates through Foundation (attributesOfItem / contentModificationDateKey), which the
        // original pattern could not see — it would have shipped an incomplete manifest.
        pattern: /\b(stat|fstat|fstatat|lstat|getattrlist|getattrlistbulk)\s*\(|\battributesOfItem\b|\bcontentModificationDateKey\b|\bfileModificationDate\b|\bcreationDateKey\b/,
      },
      { category: 'NSPrivacyAccessedAPICategorySystemBootTime', pattern: /\b(systemUptime|mach_absolute_time|mach_continuous_time)\b/ },
      { category: 'NSPrivacyAccessedAPICategoryDiskSpace', pattern: /\b(volumeAvailableCapacity|volumeAvailableCapacityForImportantUsage|volumeAvailableCapacityForOpportunisticUsage|systemFreeSize|systemSize)\b/ },
      { category: 'NSPrivacyAccessedAPICategoryActiveKeyboards', pattern: /\bactiveInputModes\b/ },
    ]

    expect(sourceFiles.length).toBeGreaterThan(0)
    const usedCategories = new Set<string>()
    for (const file of sourceFiles) {
      const source = read(file)
      for (const api of requiredReasonApis) {
        if (api.pattern.test(source)) usedCategories.add(api.category)
      }
    }

    for (const category of usedCategories) {
      expect(privacy).toContain(category)
    }

    // Adding the live-updates plugin is what forces these three. Pinned explicitly because the loop
    // above is one-directional — it can only catch a category that IS detected, so a future regex
    // gap would silently stop requiring one.
    expect(usedCategories).toContain('NSPrivacyAccessedAPICategoryUserDefaults')
    expect(usedCategories).toContain('NSPrivacyAccessedAPICategoryFileTimestamp')
    expect(usedCategories).toContain('NSPrivacyAccessedAPICategoryDiskSpace')
    // Each declared category needs a reason code, or the manifest is rejected on upload.
    expect(privacy).toContain('CA92.1')
    expect(privacy).toContain('C617.1')
    expect(privacy).toContain('E174.1')
  })

  it('hardens Android local account data and keeps Play Billing available', () => {
    const androidManifest = read('android/app/src/main/AndroidManifest.xml')
    const networkSecurity = read('android/app/src/main/res/xml/network_security_config.xml')
    const purchaseManifest = read('node_modules/capacitor-plugin-cdv-purchase/android/src/main/AndroidManifest.xml')
    const purchaseGradle = read('node_modules/capacitor-plugin-cdv-purchase/android/build.gradle')
    const appCheck = read('scripts/app-check.mjs')

    expect(androidManifest).toContain('android:allowBackup="false"')
    expect(androidManifest).toContain('android:fullBackupContent="false"')
    expect(androidManifest).toContain('android:networkSecurityConfig="@xml/network_security_config"')
    expect(androidManifest).toContain('android:usesCleartextTraffic="false"')
    expect(networkSecurity).toContain('cleartextTrafficPermitted="false"')
    expect(networkSecurity).toContain('<certificates src="system" />')
    expect(androidManifest).toContain('android.permission.INTERNET')
    expect(purchaseManifest).toContain('com.android.vending.BILLING')
    const billingVersion = purchaseGradle.match(/com\.android\.billingclient:billing:([0-9]+)\./)
    expect(Number(billingVersion?.[1])).toBeGreaterThanOrEqual(9)
    expect(appCheck).toContain('assertGooglePlayBillingLibrarySupported()')
    expect(appCheck).toContain('Google Play Billing Library 9+ is required')
    expect(appCheck).toContain('v7 reaches Google Play new app/update deprecation on Aug 31, 2026')
    expect(appCheck).toContain('function assertNativePrivacyAndSecurityDeclarations()')
    expect(appCheck).toContain('assertNativePrivacyAndSecurityDeclarations()')
    expect(appCheck).toContain('android:allowBackup="false"')
    expect(appCheck).toContain('android:usesCleartextTraffic="false"')
    expect(appCheck).toContain('cleartextTrafficPermitted="false"')
    expect(appCheck).toContain('Android app manifest must only request INTERNET and POST_NOTIFICATIONS')
    expect(appCheck).toContain('iOS UIBackgroundModes must only declare remote-notification')
    expect(appCheck).toContain('Play Billing plugin manifest must only request BILLING')
    expect(appCheck).toContain('Cordova plugin manifest must not request extra permissions')
    expect(appCheck).toContain('PrivacyInfo.xcprivacy in Resources')
    expect(appCheck).toContain('NSPrivacyCollectedDataTypePurchaseHistory')
    expect(appCheck).toContain('NSUserTrackingUsageDescription')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('keeps native platform permissions minimal for store privacy declarations', () => {
    const androidManifest = read('android/app/src/main/AndroidManifest.xml')
    const purchaseManifest = read('node_modules/capacitor-plugin-cdv-purchase/android/src/main/AndroidManifest.xml')
    const cordovaManifest = read('android/capacitor-cordova-android-plugins/src/main/AndroidManifest.xml')
    const iosInfo = read('ios/App/App/Info.plist')
    const review = read('APP_STORE_REVIEW.md')

    // POST_NOTIFICATIONS (Android 13+): push notifications, asked only after the player says yes.
    expect(manifestPermissions(androidManifest)).toEqual(['android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS'])
    expect(manifestPermissions(purchaseManifest)).toEqual(['com.android.vending.BILLING'])
    expect(manifestPermissions(cordovaManifest)).toEqual([])
    for (const forbidden of [
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.CAMERA',
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_EXTERNAL_STORAGE',
      'com.google.android.gms.permission.AD_ID',
    ]) {
      expect(`${androidManifest}\n${purchaseManifest}\n${cordovaManifest}`).not.toContain(forbidden)
    }
    for (const forbidden of [
      'NSCameraUsageDescription',
      'NSLocationWhenInUseUsageDescription',
      'NSPhotoLibraryUsageDescription',
      'NSUserTrackingUsageDescription',
    ]) {
      expect(iosInfo).not.toContain(forbidden)
    }
    // The only iOS background mode is remote notifications (push).
    const backgroundModes = iosInfo.split('<key>UIBackgroundModes</key>')[1]?.split('</array>')[0] ?? ''
    expect(Array.from(backgroundModes.matchAll(/<string>([^<]+)<\/string>/g), (match) => match[1])).toEqual(['remote-notification'])
    expect(review).toContain('The native app declares only network access, Play Billing and notifications on Android')
    expect(review).toContain('does not request camera,\nlocation, photo library or advertising ID permissions')
  })

  it('keeps iOS app transport security explicit for account and purchase traffic', () => {
    const iosInfo = read('ios/App/App/Info.plist')

    expect(iosInfo).toContain('<key>NSAppTransportSecurity</key>')
    expect(iosInfo).toContain('<key>NSAllowsArbitraryLoads</key>')
    expect(iosInfo).toContain('<false/>')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('keeps native support CTAs inside store-managed membership instead of external payment links', () => {
    const app = read('src/App.tsx')
    const announcement = read('src/components/AnnounceBar.tsx')
    const appCheck = read('scripts/app-check.mjs')
    const nativePrune = read('scripts/native-prune.mjs')
    const support = read('src/components/SupportModal.tsx')
    const review = read('APP_STORE_REVIEW.md')
    const setup = read('SETUP_MONETIZACAO.md')

    expect(support).toContain('DONATIONS.kofiUrl')
    expect(support).toContain('CryptoRow')
    expect(app).not.toContain('SupportModal')
    expect(app).not.toContain('supportOpen')
    expect(app).toContain("import { isNativeApp, isNativeExperience, NATIVE_APP_BUILD, NATIVE_BACK_REQUEST, nativeStoreProvider } from './native'")
    expect(app).toContain('const nativeRuntime = isNativeApp()')
    expect(app).toContain('const nativeExperience = isNativeExperience()')
    expect(app).toContain('if (!nativeRuntime) return')
    expect(app).toContain('{!nativeExperience && (')
    expect(app).toContain('https://x.com/jogue38zero')
    expect(announcement).toContain("import { isNativeExperience } from '../native'")
    expect(announcement).toContain('!isNativeExperience()')
    expect(announcement.toLowerCase()).not.toContain('giveaway')
    expect(announcement).not.toContain('instagram.com/jogue38zero')
    expect(app).toContain('Legacy support CTAs route to store-managed membership')
    expect(app).toContain("navigateToScreen('benefits')")
    // app:check still runs all four gates...
    expect(appCheck).toContain('assertNoExternalSupportPaymentsInBundle()')
    expect(appCheck).toContain('assertNativePublicPruned()')
    expect(appCheck).toContain('assertNativeLegalPagesAvailable()')
    expect(appCheck).toContain('assertNativeLegalPagesDoNotLinkOut()')

    // ...but their bodies live in the shared module so `ota:verify` runs the SAME code. app-check
    // wraps its run in `finally { cleanGenerated() }`, which deletes dist — fine before a native
    // build, fatal for OTA where dist is the shipped artifact. Two copies would drift, and drift
    // here means shipping a bundle that cannot be approved.
    const bundleAsserts = read('scripts/nativeBundleAsserts.mjs')
    expect(bundleAsserts).toContain('Required legal/review page missing from native bundle')
    expect(bundleAsserts).toContain('Native legal/about pages must not link to external browsing or mail targets')
    expect(bundleAsserts).toContain('/<a\\b[^>]*\\bhref="(?:https?:\\/\\/|mailto:)/i')
    expect(bundleAsserts).toContain('ko-fi.com')
    expect(bundleAsserts).toContain('External support payment strings leaked into the app bundle')
    expect(bundleAsserts).toContain('Web-only public files leaked into native assets')
    expect(bundleAsserts).toContain("'account-deletion.html': ['Delete account', 'without reinstalling the app', 'does not cancel an active subscription']")
    expect(bundleAsserts).toContain("'terms.html': ['Terms of Use', 'auto-renewable', 'Restore purchases']")
    expect(bundleAsserts).toContain("'privacy-policy.html': ['Privacy Policy', 'email-code account flow', 'Apple and Google social sign-in', 'account deletion']")
    // The extracted functions must not exit the process: ota:verify has cleanup to do afterwards
    // and needs to report every offender at once rather than dying on the first.
    expect(bundleAsserts).not.toContain('process.exit')
    expect(nativePrune).toContain("'android/app/src/main/assets/public'")
    expect(nativePrune).toContain("'ios/App/App/public'")
    expect(nativePrune).toContain("const keepTopLevelDirs = new Set(['assets', 'fonts'])")
    expect(nativePrune).toContain('const keepTopLevelFiles = new Set([')
    expect(nativePrune).toContain('function stripExternalAnchors(html)')
    expect(nativePrune).toContain('/<a\\b[^>]*\\bhref="(?:https?:\\/\\/|mailto:)[^"]*"[^>]*>([\\s\\S]*?)<\\/a>/gi')
    expect(nativePrune).toContain('stripNativeExternalLinks(relRoot)')
    expect(nativePrune).toContain("'terms.html'")
    expect(nativePrune).toContain("'apagar-conta.html'")
    expect(nativePrune).toContain('rmSync(abs, { recursive: true, force: true })')
    expect(review).toContain('Native app builds do not expose Ko-fi, crypto or other external support/payment links')
    expect(review).toContain('Giveaway banners and external social promo links are excluded from the native app')
    expect(review).toContain('usesCleartextTraffic=false')
    expect(review).toContain('NSAllowsArbitraryLoads=false')
    expect(setup).toContain('network_security_config')
    expect(setup).toContain('NSAllowsArbitraryLoads=false')
    expect(setup).toContain('Links de apoio externo (Ko-fi/cripto) também não aparecem')
    expect(setup).toContain('sociais/promocionais externos ficam fora')
  })

  // Skipped in the public repository: it reads the private script that provisions signing and provider secrets.
  it.skip('type-checks deployed Edge Functions before native release validation passes', () => {
    const pkg = read('package.json')
    const appCheck = read('scripts/app-check.mjs')
    const functionsCheck = read('scripts/functions-check.mjs')
    const submissionCheck = read('scripts/store-submission.mjs')
    const nativePrune = read('scripts/native-prune.mjs')
    const secretsInit = read('scripts/native-secrets-init.mjs')
    const releaseReady = read('scripts/app-release-ready.mjs')
    const readme = read('README.md')
    const setup = read('SETUP_MONETIZACAO.md')

    expect(pkg).toContain('"functions:check": "node scripts/functions-check.mjs"')
    expect(pkg).toContain('"app:secrets-init": "node scripts/native-secrets-init.mjs"')
    expect(pkg).toContain('"app:submission": "node scripts/store-submission.mjs"')
    expect(pkg).toContain('"app:production-ready": "node scripts/app-production-ready.mjs"')
    expect(pkg).toContain('"app:release-ready": "node scripts/app-release-ready.mjs"')
    expect(pkg).toContain('"native:prune": "node scripts/native-prune.mjs"')
    expect(pkg).toContain('"app:build": "VITE_NATIVE_APP=1 npm run build && npm run native:prune && cap sync"')
    expect(pkg).toContain('"app:sync": "VITE_NATIVE_APP=1 npm run build && npm run native:prune && cap sync"')
    expect(appCheck).toContain("run('npm', ['run', 'app:submission'])")
    expect(appCheck).toContain("run('npm', ['run', 'functions:check'])")
    expect(releaseReady).toContain("['Apple handoff', ['run', 'app:apple-ready']]")
    expect(releaseReady).toContain("['Google Play handoff', ['run', 'app:google-ready']]")
    expect(releaseReady).toContain("['Store submission manifest', ['run', 'app:submission']]")
    expect(releaseReady).toContain("['Production compatibility', ['run', 'app:production-ready']]")
    expect(releaseReady).toContain("run('Native release gate', ['run', 'app:check'])")
    expect(releaseReady).toContain('failed before native build validation')
    expect(functionsCheck).toContain('...DENO_MODULE_FLAGS')
    expect(read('scripts/denoModules.mjs')).toContain("['--lock', DENO_LOCKFILE, '--frozen'")
    expect(functionsCheck).toContain("resolve(root, 'deno.lock')")
    expect(functionsCheck).toContain("resolve(root, 'supabase/functions')")
    expect(submissionCheck).toContain('store-submission.json')
    expect(submissionCheck).toContain('APP_STORE_REVIEW.md')
    expect(submissionCheck).toContain('APP_STORE_LISTING.md')
    expect(nativePrune).toContain('keepTopLevelFiles')
    expect(secretsInit).toContain('native secrets scaffold ready')
    expect(secretsInit).toContain('kept existing')
    expect(secretsInit).toContain('place Apple .p8 files and Google Play service account JSON under secrets/')
    expect(nativePrune).toContain("'about.html'")
    expect(nativePrune).toContain("'apagar-conta.html'")
    expect(readme).toContain('Supabase Edge Function')
    expect(readme).toContain('Deno type-check')
    expect(readme).toContain('final local gate before upload')
    expect(setup).toContain('gate final')
    expect(setup).toContain('para antes do build nativo pesado')
    expect(setup).toContain('npm run functions:check')
    expect(setup).toContain('HOMEBREW_NO_AUTO_UPDATE=1 brew install deno')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('requires a shared secret on the unauthenticated native store webhook', () => {
    const webhook = read('supabase/functions/native-store-webhook/index.ts')
    const setup = read('SETUP_MONETIZACAO.md')

    expect(webhook).toContain('NATIVE_STORE_WEBHOOK_SECRET=...  (required; pass as ?secret=... or x-webhook-secret)')
    expect(webhook).toContain("webhookSecretAuthorized(req, text(Deno.env.get('NATIVE_STORE_WEBHOOK_SECRET')))")
    expect(webhook).toContain('if (!auth.ok) return json({ error: auth.error }, auth.status ?? 500)')
    expect(setup).toContain('Esse secret é obrigatório')
    expect(setup).toContain('native-store-webhook?secret=<token>')
  })

  it('does not change access from unverified store notification fields', () => {
    const webhook = read('supabase/functions/native-store-webhook/index.ts')
    const renewal = webhook.split('function handleAppleRenewalOnly(')[1].split('async function handleApple(')[0]
    const voided = webhook.split('function handleGoogleVoidedPurchase(')[1].split('async function handleGoogle(')[0]

    expect(renewal).toContain('ignored: true')
    expect(voided).toContain('ignored: true')
    for (const branch of [renewal, voided]) {
      expect(branch).not.toContain('applyBillingEvent(')
      expect(branch).not.toContain("admin.from('profiles')")
      expect(branch).not.toContain('recordBillingAttempt(')
    }
  })

  it('checks native store webhook shared secrets without early length shortcuts', () => {
    expect(timingSafeEqual('store-secret', 'store-secret')).toBe(true)
    expect(timingSafeEqual('store-secret', 'store-secrex')).toBe(false)
    expect(timingSafeEqual('store-secret', 'store-secret-extra')).toBe(false)
    expect(timingSafeEqual('store-secret-extra', 'store-secret')).toBe(false)

    expect(webhookSecretAuthorized(
      new Request('https://example.test/native-store-webhook?secret=store-secret'),
      'store-secret',
    )).toEqual({ ok: true })
    expect(webhookSecretAuthorized(
      new Request('https://example.test/native-store-webhook', { headers: { 'x-webhook-secret': 'store-secret' } }),
      'store-secret',
    )).toEqual({ ok: true })
    expect(webhookSecretAuthorized(
      new Request('https://example.test/native-store-webhook?secret=bad-secret', { headers: { 'x-webhook-secret': 'also-bad' } }),
      'store-secret',
    )).toEqual({ ok: false, status: 401, error: 'bad-secret' })
    expect(webhookSecretAuthorized(
      new Request('https://example.test/native-store-webhook?secret=store-secret'),
      '',
    )).toEqual({ ok: false, status: 500, error: 'missing-native-store-webhook-secret' })
  })
})
