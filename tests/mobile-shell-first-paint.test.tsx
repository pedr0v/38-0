// @vitest-environment jsdom
//
// The first paint of the app shell on a phone (the site up to 640px, `mobile_web_shell`). Since
// 24/11 the shell is the layout of the site with no answer about its flag, so index.html draws it
// before the bundle runs: its boot script decides from the same keys the app reads the flag from,
// its critical CSS repeats the measures of AppShell.css and of JogarMasthead.css, and its static
// header, masthead and tab bar are the boxes of the real ones. The move itself (what stands where
// before and after the mount, at 390px) is measured in a browser in the PR.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppHeader } from '../src/components/appShell/AppHeader'
import { AppBellIcon, AppTabIcon } from '../src/components/appShell/AppNavIcon'
import { AppTabBar } from '../src/components/appShell/AppTabBar'
import { jogarEditionDate } from '../src/components/home/jogarEdition'
import { JogarMasthead } from '../src/components/home/JogarMasthead'
import { setLang, type Lang } from '../src/i18n'
import { ANALYTICS_OPT_OUT_KEY } from '../src/posthogCommon'
import { appTabs } from '../src/shellEvents'
import { transformNativeIndexHtml } from '../vite.native-competition-branding'
import { createCssResolver } from './css-computed'
import { declarations, parseRules } from './css-rules'
import { bootShellClasses, indexHtml, widthMedia } from './shell-boot'

const root = resolve(__dirname, '..')
const shellCss = readFileSync(resolve(root, 'src/components/appShell/AppShell.css'), 'utf8')
const mastheadCss = readFileSync(resolve(root, 'src/components/home/JogarMasthead.css'), 'utf8')
const kitCss = readFileSync(resolve(root, 'src/components/appShell/AppKit.css'), 'utf8')
const criticalCss = /<style id="critical-shell-css">([\s\S]*?)<\/style>/.exec(indexHtml)![1]

const device = vi.hoisted(() => ({ native: false }))

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>()
  return {
    ...actual,
    Capacitor: { ...actual.Capacitor, getPlatform: () => (device.native ? 'ios' : 'web'), isNativePlatform: () => device.native },
  }
})

const LANGS = ['pt', 'en', 'es'] as const
const POSTHOG_KEY = 'phc_testKey1234567890'

let width = 390
// installRemoteFlags() listens on the one document of the file: what a test added leaves with it.
const documentListeners: [string, EventListenerOrEventListenerObject][] = []

beforeEach(() => {
  localStorage.clear()
  width = 390
  device.native = false
  vi.spyOn(window, 'matchMedia').mockImplementation(widthMedia(() => width))
  const add = document.addEventListener.bind(document)
  vi.spyOn(document, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    documentListeners.push([type, listener])
    add(type, listener, options)
  })
})

afterEach(() => {
  for (const [type, listener] of documentListeners.splice(0)) document.removeEventListener(type, listener)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
  setLang('pt')
})

type Shell = 'bar' | 'rail' | null

/** What the device has kept. */
const stored = (): [string, string][] => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).sort().map((key) => [key, localStorage.getItem(key)!])

/** The shell the boot script asks for, read from the classes it leaves on <html>. */
function bootSays(options: { native?: boolean } = {}): Shell {
  const classes = bootShellClasses(options)
  // One class or none: the tab bar and the rail never come together.
  expect(classes.length).toBeLessThanOrEqual(1)
  expect(['app-shell', 'app-shell-rail']).toEqual(expect.arrayContaining(classes))
  return classes[0] === 'app-shell' ? 'bar' : classes[0] === 'app-shell-rail' ? 'rail' : null
}

/** What the app decides for the same storage and window, with fresh module instances (a page load). */
async function appSays(): Promise<Shell> {
  vi.resetModules()
  const [{ webAppShell }, { DESKTOP_QUERY, PHONE_QUERY }, { isNativeExperience }] = await Promise.all([
    import('../src/appShell'),
    import('../src/usePhoneLayout'),
    import('../src/native'),
  ])
  // src/App.tsx: the store app decides under its boot loader (including the default if there is no answer).
  if (isNativeExperience()) return null
  return webAppShell(window.matchMedia(PHONE_QUERY).matches, window.matchMedia(DESKTOP_QUERY).matches)
}

async function flagKeys() {
  const { REMOTE_FLAGS_CACHE_KEY, REMOTE_FLAGS_ID_KEY, REMOTE_FLAGS_OVERRIDE_KEY } = await import('../src/remoteFlags')
  return { CACHE: REMOTE_FLAGS_CACHE_KEY, ID: REMOTE_FLAGS_ID_KEY, OVERRIDE: REMOTE_FLAGS_OVERRIDE_KEY }
}

describe('the boot script of index.html', () => {
  const answer = (flags: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ v: 1, at: Date.now(), flags, ...extra })
  // What the device has kept: `cache` is the last answer of PostHog, `override` the QA key.
  // `phone` and `rail`: the shell is on at its width.
  const devices: { name: string; cache?: string; override?: string; optOut?: string; phone: boolean; rail: boolean }[] = [
    // No answer about the flags (a first visit, a private window): on, their default since 24/11.
    { name: 'nothing stored', phone: true, rail: true },
    { name: 'the last answer of PostHog says on', cache: answer({ mobile_web_shell: true, desktop_shell: true }), phone: true, rail: true },
    // The kill switch: the flag at 0%, or disabled or deleted in the project (the app keeps `false`).
    { name: 'the last answer says off', cache: answer({ mobile_web_shell: false, desktop_shell: false }), phone: false, rail: false },
    { name: 'the last answer says off for the phone only', cache: answer({ mobile_web_shell: false, desktop_shell: true }), phone: false, rail: true },
    { name: 'the last answer says off for the desktop only', cache: answer({ mobile_web_shell: true, desktop_shell: false }), phone: true, rail: false },
    { name: 'the last answer has only the flag of the store apps', cache: answer({ app_shell: false }), phone: true, rail: true },
    { name: 'the test variant of an A/B test', cache: answer({ mobile_web_shell: 'test', desktop_shell: 'test' }), phone: true, rail: true },
    { name: 'the control variant of an A/B test', cache: answer({ mobile_web_shell: 'control', desktop_shell: 'control' }), phone: false, rail: false },
    { name: 'an answer of another version of the cache', cache: JSON.stringify({ v: 2, at: Date.now(), flags: { mobile_web_shell: false, desktop_shell: false } }), phone: true, rail: true },
    { name: 'a value that is not a flag value', cache: answer({ mobile_web_shell: 'x y', desktop_shell: 'x y' }), phone: true, rail: true },
    { name: 'a number as the value', cache: answer({ mobile_web_shell: 0, desktop_shell: 0 }), phone: true, rail: true },
    { name: 'a cache that is not JSON', cache: '{nope', phone: true, rail: true },
    { name: 'flags that are a list', cache: answer([false, false]), phone: true, rail: true },
    { name: 'the QA override says off, nothing stored', override: JSON.stringify({ mobile_web_shell: false, desktop_shell: false }), phone: false, rail: false },
    { name: 'the QA override says on over an answer that says off', override: JSON.stringify({ mobile_web_shell: true, desktop_shell: true }), cache: answer({ mobile_web_shell: false, desktop_shell: false }), phone: true, rail: true },
    { name: 'the QA override says off over an answer that says on', override: JSON.stringify({ mobile_web_shell: false, desktop_shell: false }), cache: answer({ mobile_web_shell: true, desktop_shell: true }), phone: false, rail: false },
    { name: 'the QA override is about the other shell', override: JSON.stringify({ desktop_shell: false }), cache: answer({ mobile_web_shell: true }), phone: true, rail: false },
    { name: 'an override that is not an object', override: '[false]', cache: answer({ mobile_web_shell: false, desktop_shell: false }), phone: false, rail: false },
    // A visitor who opted out of usage statistics has no answer (the app forgets it): the default, on.
    { name: 'the last answer says off, and the visitor opted out of usage statistics', cache: answer({ mobile_web_shell: false, desktop_shell: false }), optOut: '1', phone: true, rail: true },
    { name: 'the QA override says off, and the visitor opted out', override: JSON.stringify({ mobile_web_shell: false, desktop_shell: false }), optOut: '1', phone: false, rail: false },
    { name: 'an opt-out key that does not say 1', cache: answer({ mobile_web_shell: false, desktop_shell: false }), optOut: '0', phone: false, rail: false },
  ]
  // A phone, the last width of a phone, the site between the two shells, and a desktop.
  const widths = [360, 390, 640, 641, 800, 1023, 1024, 1440]

  it.each(devices)('decides as the app does at every width: $name', async ({ cache, override, optOut, phone, rail }) => {
    const keys = await flagKeys()
    if (cache !== undefined) localStorage.setItem(keys.CACHE, cache)
    if (override !== undefined) localStorage.setItem(keys.OVERRIDE, override)
    if (optOut !== undefined) localStorage.setItem(ANALYTICS_OPT_OUT_KEY, optOut)
    const kept = stored()
    expect(kept).toHaveLength([cache, override, optOut].filter((value) => value !== undefined).length)
    for (width of widths) {
      const expected: Shell = width <= 640 ? (phone ? 'bar' : null) : width >= 1024 ? (rail ? 'rail' : null) : null
      expect(bootSays(), `the boot script at ${width}px`).toBe(expected)
      // The boot script only reads.
      expect(stored(), `the storage after the boot script at ${width}px`).toEqual(kept)
      // The app drops the answer of an opted-out visitor when it loads: each width is a page load
      // of the device as it was.
      expect(await appSays(), `the app at ${width}px`).toBe(expected)
      localStorage.clear()
      for (const [key, value] of kept) localStorage.setItem(key, value)
    }
  })

  // What PostHog answers, kept by the app itself (src/remoteFlags.ts): the page load that follows
  // reads it in the boot script first, then in the app.
  type Flag = { enabled: boolean; variant?: string }
  const answers: { name: string; flags: Record<string, Flag>; extra?: Record<string, unknown>; on: boolean }[] = [
    { name: 'on', flags: { mobile_web_shell: { enabled: true }, desktop_shell: { enabled: true } }, on: true },
    { name: 'false (the flag at 0%)', flags: { mobile_web_shell: { enabled: false }, desktop_shell: { enabled: false } }, on: false },
    { name: 'the control variant of an experiment', flags: { mobile_web_shell: { enabled: true, variant: 'control' }, desktop_shell: { enabled: true, variant: 'control' } }, on: false },
    { name: 'nothing about them in a complete answer (the flag disabled or deleted)', flags: { onboarding_v1: { enabled: false } }, on: false },
    { name: 'nothing about them in a partial answer', flags: { onboarding_v1: { enabled: true } }, extra: { errorsWhileComputingFlags: true }, on: true },
    { name: 'no flag at all, over the quota', flags: {}, extra: { quotaLimited: ['feature_flags'] }, on: true },
  ]

  it.each(answers)('follows the answer the app kept: $name', async ({ flags, extra, on }) => {
    vi.stubEnv('VITE_POSTHOG_KEY', POSTHOG_KEY)
    const keys = await flagKeys()
    // A device that has been here before asks at boot.
    localStorage.setItem(keys.ID, '0190b7a2-aaaa-7bbb-8ccc-0123456789ab')
    const body = { errorsWhileComputingFlags: false, flags: Object.fromEntries(Object.entries(flags).map(([key, flag]) => [key, { key, ...flag }])), ...extra }
    const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetcher)
    vi.resetModules()
    const remoteFlags = await import('../src/remoteFlags')
    remoteFlags.installRemoteFlags()
    await remoteFlags.remoteFlagsReady(5000)
    // One request to PostHog; the flag epoch of mp-api is read apart.
    expect(fetcher.mock.calls.filter(([url]) => !url.includes('/v1/client-flags'))).toHaveLength(1)
    expect(localStorage.getItem(keys.CACHE)).not.toBeNull()

    for (width of [390, 1440]) {
      const expected: Shell = on ? (width === 390 ? 'bar' : 'rail') : null
      expect(bootSays(), `the boot script at ${width}px`).toBe(expected)
      expect(await appSays(), `the app at ${width}px`).toBe(expected)
    }
  })

  it('leaves the store apps to their boot loader, as the app does', async () => {
    const keys = await flagKeys()
    for (const override of [null, { mobile_web_shell: true, desktop_shell: true, app_shell: true }]) {
      localStorage.clear()
      if (override) localStorage.setItem(keys.OVERRIDE, JSON.stringify(override))
      for (width of [390, 820, 1440]) {
        expect(bootSays({ native: true }), `${width}px`).toBeNull()
        device.native = true
        expect(await appSays(), `${width}px`).toBeNull()
        // The flag of the site is never on in the store apps, whatever the device kept.
        const { remoteFlag } = await import('../src/remoteFlags')
        expect(remoteFlag('mobile_web_shell')).toBe(false)
        device.native = false
      }
    }
    // The same devices on the site.
    localStorage.clear()
    width = 390
    expect(bootSays()).toBe('bar')
    expect(await appSays()).toBe('bar')
  })

  it('runs before the first stylesheet and the static shell, so the first paint has the class', () => {
    const decision = indexHtml.indexOf("root.classList.add('app-shell')")
    expect(decision).toBeGreaterThan(0)
    expect(decision).toBeLessThan(indexHtml.indexOf('<style'))
    expect(decision).toBeLessThan(indexHtml.indexOf('<div id="root">'))
  })
})

// index.html as a browser runs it, inline scripts included, in a window `at` px wide.
function staticPage({ lang = 'pt', path = '/', at = 390, storage = {}, native = false }: { lang?: Lang; path?: string; at?: number; storage?: Record<string, string>; native?: boolean } = {}) {
  const dom = new JSDOM(native ? transformNativeIndexHtml(indexHtml) : indexHtml, {
    runScripts: 'dangerously',
    url: `https://localhost${path}`,
    beforeParse(window) {
      window.localStorage.setItem('38-0:lang', lang)
      for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value)
      window.matchMedia = widthMedia(() => at) as typeof window.matchMedia
    },
  })
  const page = dom.window.document
  return {
    page,
    html: page.documentElement,
    header: page.querySelector<HTMLElement>('#root > .app-header[data-shell-phone]'),
    masthead: page.querySelector<HTMLElement>('#root > .app[data-shell-page] > .jogar-masthead[data-shell-phone]'),
    tabBar: page.querySelector<HTMLElement>('#root > .app-tabbar[data-shell-phone]'),
    close: () => dom.window.close(),
  }
}

const classTrail = (node: Element) => [...node.querySelectorAll('[class]')].map((child) => child.getAttribute('class'))
const paths = (markup: string) => [...markup.matchAll(/ d="([^"]+)"/g)].map((match) => match[1])
const mounted = (markup: string) => new DOMParser().parseFromString(markup, 'text/html').body.firstElementChild!

describe('the critical CSS of index.html', () => {
  const appRules = [...parseRules(shellCss), ...parseRules(mastheadCss)]
  const sources = appRules.filter((rule) => rule.media === null)
  const flat = (selector: string) => selector.replace(/\s+/g, ' ').trim()
  const block = /\/\* phone-first-paint:start \*\/([\s\S]*?)\/\* phone-first-paint:end \*\//.exec(criticalCss)?.[1] ?? ''
  // What a rule of the app says that a static box does not need: it never moves, is never pressed
  // and takes no part in a view transition.
  const notForAStaticBox = new Set(['transition', 'view-transition-name', 'appearance', 'user-select', '-webkit-touch-callout', '--shell-ease', '--shell-anchor-zone'])

  it('repeats the rules of the header, the tab bar and the masthead of the app, value for value', () => {
    const rules = parseRules(block)
    expect(rules.length).toBeGreaterThan(15)
    for (const rule of rules) {
      const same = appRules.filter((source) => source.media === rule.media && flat(source.selector) === flat(rule.selector))
      expect(same.length, `${flat(rule.selector)} is a rule of the app`).toBeGreaterThan(0)
      const app = same.flatMap((source) => declarations(source.body))
      const critical = declarations(rule.body)
      for (const declaration of critical) expect(app, flat(rule.selector)).toContainEqual(declaration)
      const left = app.filter((declaration) => !critical.some((mine) => mine.property === declaration.property))
      expect(left.filter((declaration) => !notForAStaticBox.has(declaration.property)), `${flat(rule.selector)} leaves out`).toEqual([])
    }
    // A line of the masthead that changes on a narrow phone changes in the first paint too.
    const narrow = (list: typeof rules) => list.filter((rule) => rule.media !== null && rule.selector.includes('.jogar-')).map((rule) => `${rule.media} ${flat(rule.selector)}`)
    expect(narrow(rules)).toEqual(narrow(parseRules(mastheadCss)))
  })

  it.each(LANGS)('tightens the edition line below 352px in English and Spanish only, as the app does (%s)', (lang) => {
    const page = new DOMParser().parseFromString(indexHtml, 'text/html')
    page.documentElement.className = 'app-shell'
    page.documentElement.lang = lang
    const line = page.querySelector('.jogar-edition')!
    const tight = lang === 'pt' ? '0.1em' : '0.02em'
    for (const [file, css] of [['JogarMasthead.css', mastheadCss], ['index.html', criticalCss]]) {
      const tracking = (at: number) => createCssResolver([css], { width: at }).winners(line).get('letter-spacing')?.value
      expect({ 320: tracking(320), 351: tracking(351), 352: tracking(352), 390: tracking(390) }, file)
        .toEqual({ 320: tight, 351: tight, 352: '0.1em', 390: '0.1em' })
    }
  })

  // The cascade of the critical CSS alone, which is all the first paint has, over the static page.
  function firstPaint(classes: string, at: number) {
    const page = new DOMParser().parseFromString(indexHtml, 'text/html')
    page.documentElement.className = classes
    const css = createCssResolver([criticalCss], { width: at })
    const value = (selector: string, property: string) => {
      const node = page.querySelector(selector)
      if (!node) throw new Error(`index.html: no ${selector}`)
      return css.winners(node).get(property)?.value ?? null
    }
    return {
      value,
      shown: {
        siteHeader: value('#root > .app > .site-header', 'display') !== 'none',
        siteHome: value('#root > .app > .home-first-paint', 'display') !== 'none',
        header: value('#root > .app-header', 'display') !== 'none',
        masthead: value('#root > .app > .jogar-masthead', 'display') !== 'none',
        tabBar: value('#root > .app-tabbar', 'display') !== 'none',
        rail: value('#root > .app-rail', 'display') !== 'none',
      },
    }
  }
  const site = { siteHeader: true, siteHome: true, header: false, masthead: false, tabBar: false, rail: false }

  it('draws the header, the masthead and the tab bar with the class of the boot script, in place of the site header and of the site Home', () => {
    for (const at of [360, 390, 640]) {
      const paint = firstPaint('app-shell', at)
      expect(paint.shown, `${at}px`).toEqual({ siteHeader: false, siteHome: false, header: true, masthead: true, tabBar: true, rail: false })
      expect(paint.value('#root > .app-header', 'display')).toBe('block')
      expect(paint.value('#root > .app-tabbar', 'display')).toBe('grid')
    }
  })

  it('changes nothing without the class: the flag off, the site between the two shells, the store apps', () => {
    for (const at of [360, 390, 640, 641, 800, 1023, 1440]) {
      expect(firstPaint('', at).shown, `${at}px`).toEqual(site)
      expect(firstPaint('native-shell', at).shown, `the store app at ${at}px`).toEqual(site)
    }
    // No rule of the static page under the phone shell reaches the page without the class.
    const phone = firstPaint('', 390)
    expect(phone.value('#root > .app', 'padding-top')).toBe('max(10px, var(--safe-top))')
    expect(phone.value('#root > .app', 'padding-bottom')).toBe('max(40px, var(--safe-bottom))')
  })

  it('never draws the tab bar and the rail together, nor the tab bar on a window that left the phone width', () => {
    // A window resized before the bundle ran keeps the class of the width it had at boot.
    for (const at of [641, 800, 1024, 1440]) expect(firstPaint('app-shell', at).shown, `${at}px`).toEqual(site)
    expect(firstPaint('app-shell-rail', 1440).shown).toEqual({ ...site, siteHeader: false, rail: true })
    // The mounted app has both classes beside the rail.
    for (const at of [390, 1440]) expect(firstPaint('app-shell app-shell-rail', at).shown, `${at}px`).toMatchObject({ header: false, masthead: false, tabBar: false, rail: true })
  })

  it('keeps for the static page the room the app gives the page under the header and above the tab bar', () => {
    const paint = firstPaint('app-shell', 390)
    const appRule = (selector: string, property: string) => {
      const found = sources.filter((source) => source.selector.split(',').map(flat).includes(selector)).flatMap((source) => declarations(source.body)).filter((declaration) => declaration.property === property)
      expect(found, `${selector} { ${property} }`).toHaveLength(1)
      return found[0].value
    }
    expect(paint.value('#root > .app', 'padding-top')).toBe(appRule('.app.app-shell-on', 'padding-top'))
    expect(paint.value('#root > .app', 'padding-bottom')).toBe(appRule('.app.has-app-tabbar', 'padding-bottom'))
    expect(paint.value('#root > .app', '--shell-bottom')).toBe(appRule('.app.has-app-tabbar', '--shell-bottom'))
    // The sides are those of the page of a tab (AppKit.css), which the app gives the masthead before
    // that page lands: the masthead stands in one place from the first paint to the mounted Home.
    const kit = parseRules(kitCss).filter((rule) => rule.media === null && rule.selector.split(',').map(flat).includes('.app.app-shell-on:has(.app-page)'))
    expect(kit).toHaveLength(1)
    const sides = declarations(kit[0].body)
    expect(sides.map((declaration) => declaration.property)).toEqual(['--app-page-pad', 'padding-right', 'padding-left'])
    for (const { property, value } of sides) {
      expect(appRule('.app.app-shell-on:has(> .jogar-masthead)', property), property).toBe(value)
      expect(appRule('.native-app .app.app-shell-on:has(> .jogar-masthead)', property), property).toBe(value)
      expect(paint.value('#root > .app', property), property).toBe(value)
    }
    // Only the static page: the rule cannot reach the page the app mounts, which has paddings of its own.
    const rules = parseRules(criticalCss).filter((rule) => /html\.app-shell:not\(\.app-shell-rail\)/.test(rule.selector))
    expect(rules.length).toBeGreaterThan(3)
    for (const rule of rules) {
      expect(rule.media).toBe('@media (max-width: 640px)')
      for (const selector of rule.selector.split(',')) expect(flat(selector)).toMatch(/\[data-shell-(page|phone)\]/)
    }
    // And the app hides the frame of the site's Home under the phone shell, as the first paint does.
    expect(mastheadCss).toContain('.app.app-shell-on:not(.app-shell-rail) .home-first-paint { display: none; }')
  })
})

describe('the static header, masthead and tab bar of index.html', () => {
  it('stand before and inside the static page, out of the reach of the keyboard and of a screen reader', () => {
    const { page, header, masthead, tabBar, close } = staticPage()
    const staticApp = page.querySelector('#root > .app[data-shell-page]')!
    // The tab bar is fixed to the bottom of the window: it comes before the long static page, in
    // the first piece of the document a slow connection delivers.
    expect(header?.nextElementSibling).toBe(tabBar)
    expect(tabBar?.nextElementSibling).toBe(staticApp)
    expect(masthead?.previousElementSibling?.className).toBe('site-header is-home')
    expect(masthead?.nextElementSibling?.classList.contains('home-first-paint')).toBe(true)
    for (const box of [header!, tabBar!, staticApp]) {
      expect(box.hasAttribute('inert')).toBe(true)
      expect(box.getAttribute('aria-hidden')).toBe('true')
    }
    for (const box of [header!, masthead!, tabBar!]) expect(box.querySelector('a, button, [tabindex]')).toBeNull()
    close()
  })

  it.each(LANGS)('draw the boxes, the icons and the words of the real ones (%s)', async (lang) => {
    setLang(lang)
    const before = jogarEditionDate(Date.now())
    const { header, masthead, tabBar, close } = staticPage({ lang })
    const after = jogarEditionDate(Date.now())

    // The header of a first screen: no Back, the compact title out of sight, the bell.
    const realHeader = mounted(renderToStaticMarkup(<AppHeader title={null} back={null} notifications={{ unread: 0, onOpen: () => {} }} />))
    expect(realHeader.className).toBe('app-header')
    const row = (node: Element) => [...node.querySelector('.app-header-row')!.children].map((child) => child.className)
    expect(row(header!)).toEqual(row(realHeader))
    expect(header!.querySelector('.app-header-right > .app-header-icon')).not.toBeNull()
    expect(realHeader.querySelector('.app-header-right > .app-header-icon')).not.toBeNull()
    expect(paths(header!.innerHTML)).toEqual(paths(renderToStaticMarkup(<AppBellIcon />)))
    expect(header!.querySelector('svg')?.getAttribute('viewBox')).toBe(realHeader.querySelector('.app-header-icon svg')?.getAttribute('viewBox'))

    // The masthead of the Jogar tab: the wordmark, the name of the tab, the date and the edition.
    const realMasthead = mounted(renderToStaticMarkup(<JogarMasthead />))
    expect([masthead!.className, ...classTrail(masthead!)]).toEqual([realMasthead.className, ...classTrail(realMasthead)])
    const words = (node: Element) => [...node.querySelectorAll('.jogar-masthead-logo, .jogar-masthead-kicker, .jogar-edition > span')].map((part) => part.textContent)
    const [logo, kicker, date, edition] = words(masthead!)
    const [realLogo, realKicker, , realEdition] = words(realMasthead)
    expect(logo).toBe(realLogo)
    expect(kicker).toBe(realKicker)
    expect([before, after]).toContain(date)
    // The number of the edition comes with the app; the line is uppercase in both.
    expect(edition?.toLowerCase()).toBe(realEdition?.replace(/\d+/, '—').toLowerCase())

    const realBar = mounted(renderToStaticMarkup(<AppTabBar careerEnabled tab="play" onSelect={() => {}} />))
    expect(classTrail(tabBar!)).toEqual(classTrail(realBar))
    const tabs = (node: Element) => [...node.querySelectorAll('.app-tab')].map((tab) => ({
      tab: tab.getAttribute('data-tab'),
      current: tab.getAttribute('aria-current'),
      label: tab.querySelector('.app-tab-label')?.textContent,
      icon: paths(tab.innerHTML),
      viewBox: tab.querySelector('svg')?.getAttribute('viewBox'),
    }))
    expect(tabs(tabBar!)).toEqual(tabs(realBar))
    expect(tabs(tabBar!).map((tab) => tab.tab)).toEqual([...appTabs(true)])
    appTabs(true).forEach((tab, index) => expect(tabs(tabBar!)[index].icon, tab).toEqual(paths(renderToStaticMarkup(<AppTabIcon tab={tab} />))))
    close()
  })

  it.each([390, 1440])('draws the saved Career tab from first paint at %dpx', async (at) => {
    const { CACHE } = await flagKeys()
    const now = Date.now()
    const storage = { [CACHE]: JSON.stringify({ v: 1, at: now, careerAt: now, flags: { career_mode: true } }) }
    const on = staticPage({ at, path: '/carreira', storage })
    const off = staticPage({ at, path: '/carreira' })
    try {
      const selector = at === 390 ? '#root > [data-shell-phone] [data-tab="career"]' : '#root > [data-shell-rail] [data-tab="career"]'
      const career = on.page.querySelector(selector)!
      expect(career.getAttribute('aria-current')).toBe('page')
      expect(on.page.defaultView!.getComputedStyle(career).display).not.toBe('none')
      expect(off.page.defaultView!.getComputedStyle(off.page.querySelector(selector)!).display).toBe('none')
      expect(off.tabBar?.querySelector('[aria-current="page"]')?.getAttribute('data-tab')).toBe('play')
    } finally {
      on.close()
      off.close()
    }
  })

  it('keep what is the Home\'s for the Home: at another address no masthead, no bell, no tab on view', () => {
    for (const path of ['/multi', '/passaporte', '/play', '/multi/QALIVE']) {
      const { header, masthead, tabBar, page, close } = staticPage({ path })
      expect(masthead, path).toBeNull()
      expect(header?.querySelector('.app-header-icon'), path).toBeNull()
      expect(header?.querySelector('.app-header-row')?.children.length, path).toBe(3)
      const visibleTabs = [...tabBar!.querySelectorAll('.app-tab')].filter(tab => page.defaultView!.getComputedStyle(tab).display !== 'none')
      expect(visibleTabs.length, path).toBe(4)
      expect(tabBar?.querySelector('[aria-current]'), path).toBeNull()
      expect(page.querySelector('.app-rail [aria-current]'), path).toBeNull()
      close()
    }
    const home = staticPage({ path: '/' })
    expect(home.tabBar?.querySelector('[aria-current="page"]')?.getAttribute('data-tab')).toBe('play')
    expect(home.page.querySelector('.app-rail [aria-current="page"]')?.getAttribute('data-tab')).toBe('play')
    home.close()
  })
})

describe('index.html as the browser runs it', () => {
  const off = JSON.stringify({ mobile_web_shell: false, desktop_shell: false })
  const runs: { name: string; at: number; storage?: Record<string, string>; native?: boolean; classes: string }[] = [
    { name: 'a first visit on a phone', at: 390, classes: 'app-shell' },
    { name: 'a first visit on a desktop', at: 1440, classes: 'app-shell-rail' },
    { name: 'a first visit between the two', at: 800, classes: '' },
    { name: 'the phone flag off', at: 390, storage: { '38-0:flags:override:v1': off }, classes: '' },
    { name: 'the desktop flag off', at: 1440, storage: { '38-0:flags:override:v1': off }, classes: '' },
    { name: 'the store app on a phone', at: 390, native: true, classes: 'native-shell' },
    { name: 'the store app on a tablet', at: 1180, native: true, classes: 'native-shell' },
  ]

  it.each(runs)('leaves on <html> the class of the shell of that window: $name', ({ at, storage, native, classes }) => {
    const { html, close } = staticPage({ at, storage, native })
    expect(html.className).toBe(classes)
    close()
  })
})
