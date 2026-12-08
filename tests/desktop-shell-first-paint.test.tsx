// @vitest-environment jsdom
//
// The first paint of the desktop shell (desktop rework, D1). index.html draws the side rail before
// the bundle runs, so the page does not jump when the app mounts: its boot script decides from the
// same keys the app reads its flag from, its critical CSS repeats the layout rules of
// AppShell.css, and its static rail has the icons and the labels of the real one. The layout shift
// itself (CLS at 1024, 1280 and 1440px) is measured in a browser in the PR.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EN_SHELL_COPY } from '../functions/_home-static.generated'
import { AppBellIcon, AppTabIcon } from '../src/components/appShell/AppNavIcon'
import type { Lang } from '../src/i18n'
import { appTabs } from '../src/shellEvents'
import { bootShell, bootShellClasses, indexHtml, widthMedia } from './shell-boot'

const shellCss = readFileSync(resolve(__dirname, '..', 'src/components/appShell/AppShell.css'), 'utf8')

function firstPaintBlock(source: string, name: string): string {
  const match = /\/\* first-paint:start \*\/([\s\S]*?)\/\* first-paint:end \*\//.exec(source)
  if (!match) throw new Error(`${name}: no first-paint block`)
  return match[1].split('\n').map((line) => line.trim()).filter(Boolean).join('\n')
}

// The part of the boot script that decides the layout, run against a fake <html> and this window.
const bootSaysRail = (options: { native?: boolean } = {}) => bootShellClasses(options).includes('app-shell-rail')

let width = 1440

beforeEach(() => {
  localStorage.clear()
  width = 1440
  vi.spyOn(window, 'matchMedia').mockImplementation(widthMedia(() => width))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

/** What the app decides for the same storage and window, with fresh module instances (a page load). */
async function appSaysRail(): Promise<boolean> {
  vi.resetModules()
  const [{ desktopAppShellOn }, { DESKTOP_QUERY }] = await Promise.all([import('../src/appShell'), import('../src/usePhoneLayout')])
  return desktopAppShellOn(window.matchMedia(DESKTOP_QUERY).matches)
}

const CACHE = '38-0:flags:v3'
const OVERRIDE = '38-0:flags:override:v1'
const OPT_OUT = '38-0:analytics:opt-out:v1'
const cache = (flags: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ v: 1, at: Date.now(), flags, ...extra })

describe('the boot script of index.html', () => {
  const cases: { name: string; storage: Record<string, string>; width?: number; rail: boolean }[] = [
    // No answer about the flag (a first visit, a private window): on, its default since 24/11.
    { name: 'nothing stored', storage: {}, rail: true },
    { name: 'nothing stored, at 1023px', storage: {}, width: 1023, rail: false },
    { name: 'nothing stored, on a phone', storage: {}, width: 390, rail: false },
    { name: 'the last answer of PostHog says on', storage: { [CACHE]: cache({ desktop_shell: true }) }, rail: true },
    { name: 'the last answer says off', storage: { [CACHE]: cache({ desktop_shell: false }) }, rail: false },
    { name: 'the last answer has only the other flags', storage: { [CACHE]: cache({ mobile_web_shell: true, app_shell: true }) }, rail: true },
    { name: 'the test variant of an A/B test', storage: { [CACHE]: cache({ desktop_shell: 'test' }) }, rail: true },
    { name: 'the control variant of an A/B test', storage: { [CACHE]: cache({ desktop_shell: 'control' }) }, rail: false },
    { name: 'an answer of another version of the cache', storage: { [CACHE]: JSON.stringify({ v: 2, at: Date.now(), flags: { desktop_shell: false } }) }, rail: true },
    { name: 'a value that is not a flag value', storage: { [CACHE]: cache({ desktop_shell: 'x y' }) }, rail: true },
    { name: 'a number as the value', storage: { [CACHE]: cache({ desktop_shell: 0 }) }, rail: true },
    { name: 'a cache that is not JSON', storage: { [CACHE]: '{nope' }, rail: true },
    { name: 'the QA override says off, nothing stored', storage: { [OVERRIDE]: JSON.stringify({ desktop_shell: false }) }, rail: false },
    { name: 'the QA override says on', storage: { [OVERRIDE]: JSON.stringify({ desktop_shell: true }) }, rail: true },
    { name: 'the QA override says off over an answer that says on', storage: { [OVERRIDE]: JSON.stringify({ desktop_shell: false }), [CACHE]: cache({ desktop_shell: true }) }, rail: false },
    { name: 'the QA override is about another flag', storage: { [OVERRIDE]: JSON.stringify({ mobile_web_shell: true }), [CACHE]: cache({ desktop_shell: true }) }, rail: true },
    { name: 'an override that is not an object', storage: { [OVERRIDE]: '[true]', [CACHE]: cache({ desktop_shell: true }) }, rail: true },
    // A visitor who opted out of usage statistics has no answer (the app forgets it): the default, on.
    { name: 'the last answer says off, and the visitor opted out of usage statistics', storage: { [CACHE]: cache({ desktop_shell: false }), [OPT_OUT]: '1' }, rail: true },
    { name: 'the QA override says off, and the visitor opted out', storage: { [OVERRIDE]: JSON.stringify({ desktop_shell: false }), [OPT_OUT]: '1' }, rail: false },
    { name: 'the QA override says on, and the visitor opted out', storage: { [OVERRIDE]: JSON.stringify({ desktop_shell: true }), [OPT_OUT]: '1' }, rail: true },
    { name: 'an opt-out key that does not say 1', storage: { [CACHE]: cache({ desktop_shell: false }), [OPT_OUT]: '0' }, rail: false },
    { name: 'on, at 1024px', storage: { [CACHE]: cache({ desktop_shell: true }) }, width: 1024, rail: true },
    { name: 'on, at 1023px', storage: { [CACHE]: cache({ desktop_shell: true }) }, width: 1023, rail: false },
    { name: 'on, on a phone', storage: { [OVERRIDE]: JSON.stringify({ desktop_shell: true }) }, width: 390, rail: false },
  ]

  it.each(cases)('decides as the app does: $name', async ({ storage, width: caseWidth, rail }) => {
    for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value)
    if (caseWidth) width = caseWidth
    expect(bootSaysRail()).toBe(rail)
    expect(await appSaysRail()).toBe(rail)
  })

  it.each([
    ['/play', '38-0:save', false, false, true],
    ['/play/', '38-0:draft-progress', false, false, true],
    ['/play', '38-0:save:user:fixture:orphan', true, false, true],
    ['/play', '38-0:save:user:fixture', false, false, false],
    ['/play', '38-0:career-season:v1', false, false, false],
    ['/play', null, false, false, false],
    ['/', '38-0:save', false, false, false],
    ['/play?challenge=fixture', '38-0:save', false, false, false],
    ['/play', '38-0:save', false, true, false],
  ] as const)('only defers navigation for a web campaign resume (%s, %s, %s, %s)', (path, slot, storedAuth, native, defer) => {
    const previous = window.location.href
    window.history.replaceState(null, '', path)
    try {
      if (slot) localStorage.setItem(slot, '{}')
      const boot = bootShell({ composed: true, storedAuth, native })
      expect(boot.hasAttribute('data-play-resume')).toBe(defer)
    } finally {
      window.history.replaceState(null, '', previous)
    }
  })

  it('never draws the rail in the store apps', () => {
    localStorage.setItem(OVERRIDE, JSON.stringify({ desktop_shell: true }))
    expect(bootSaysRail({ native: true })).toBe(false)
    expect(bootSaysRail()).toBe(true)
  })

  it('runs before the first stylesheet and the static shell, so the first paint has the class', () => {
    const decision = indexHtml.indexOf("root.classList.add('app-shell-rail')")
    expect(decision).toBeGreaterThan(0)
    expect(decision).toBeLessThan(indexHtml.indexOf('<style'))
    expect(decision).toBeLessThan(indexHtml.indexOf('<div id="root">'))
  })
})

describe('the critical CSS of index.html', () => {
  it('repeats the layout block of AppShell.css, rule for rule', () => {
    expect(firstPaintBlock(indexHtml, 'index.html')).toBe(firstPaintBlock(shellCss, 'AppShell.css'))
  })

  it('shows the static rail, and hides the static site header, only with the class of the boot script', () => {
    expect(indexHtml).toContain('html:not(.app-shell-rail) #root > .app-rail[data-shell-rail] { display: none; }')
    expect(indexHtml).toContain('html.app-shell-rail #root > .app > .site-header { display: none; }')
  })

  it('keeps the static Home still beside the rail while the web fonts load', () => {
    // The column is narrower there. Without these rules the cards on the right decide the height
    // of the row, and the line beside the Daily button wraps, until the fonts land (measured in the PR).
    const railRules = [...indexHtml.matchAll(/html\.app-shell-rail ([^{]*\.home-shell-[^{]*)\{ ([^}]+) \}/g)].map((match) => [match[1].trim(), match[2].trim()])
    expect(railRules).toEqual([
      ['.home-shell-play-grid > .home-shell-daily', 'min-height: 600px;'],
      ['.home-shell-daily .home-shell-actions', 'flex-wrap: nowrap;'],
      ['.home-shell-daily .home-shell-attempts', 'flex: 0 1 110px; min-width: 0;'],
    ])
  })
})

describe('the static rail of index.html', () => {
  const page = new DOMParser().parseFromString(indexHtml, 'text/html')
  const staticRail = page.querySelector('#root > .app-rail[data-shell-rail]')
  const paths = (markup: string) => [...markup.matchAll(/ d="([^"]+)"/g)].map((match) => match[1])

  it('is the first box of the root, before the static page, and out of the reach of the keyboard', () => {
    expect(staticRail).not.toBeNull()
    expect(page.querySelector('#root')?.firstElementChild).toBe(staticRail)
    // Between the two stands the static header of the phone shell (tests/mobile-shell-first-paint.test.tsx).
    const staticPage = page.querySelector('#root > .app')!
    expect(staticRail!.compareDocumentPosition(staticPage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(staticRail?.hasAttribute('inert')).toBe(true)
    expect(staticRail?.getAttribute('aria-hidden')).toBe('true')
    expect(staticRail?.querySelector('a, button')).toBeNull()
  })

  it('draws the tabs and alerts with the icons of the real rail, in its order', () => {
    const tabs = appTabs(true)
    const items = [...staticRail!.querySelectorAll('.app-rail-item')]
    expect(items.map((item) => item.getAttribute('data-tab'))).toEqual([...tabs, null])
    tabs.forEach((tab, index) => {
      expect(paths(items[index].innerHTML), tab).toEqual(paths(renderToStaticMarkup(<AppTabIcon tab={tab} />)))
      expect(items[index].querySelectorAll('.app-tab-fill').length, tab).toBe((renderToStaticMarkup(<AppTabIcon tab={tab} />).match(/app-tab-fill/g) ?? []).length)
    })
    expect(paths(items[tabs.length].innerHTML)).toEqual(paths(renderToStaticMarkup(<AppBellIcon />)))
    expect(items[tabs.length].classList.contains('app-rail-notices')).toBe(true)
  })

  it('says the labels of the real rail in the three languages', async () => {
    // One module graph for the two: the language set here is the one the labels are read in.
    const [{ appTabLabel }, { setLang }] = await Promise.all([import('../src/appShell'), import('../src/i18n')])
    const keys = ['railPlay', 'railCareer', 'railMulti', 'railPassport', 'railProfile'] as const
    const labels = [...staticRail!.querySelectorAll('.app-rail-label')]
    expect(labels.map((label) => label.getAttribute('data-shell-text'))).toEqual([...keys, 'railNotices'])
    // Each language block of the boot copy: `railPlay: 'Jogar',` ...
    const copy = (lang: Lang, key: string) => {
      const all = [...indexHtml.matchAll(new RegExp(`\\b${key}: '([^']+)'`, 'g'))].map((match) => match[1])
      expect(all, key).toHaveLength(3)
      return all[['pt', 'en', 'es'].indexOf(lang)]
    }
    const notices: Record<Lang, string> = { pt: 'Avisos', en: 'Alerts', es: 'Avisos' }
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      appTabs(true).forEach((tab, index) => expect(copy(lang, keys[index]), `${lang} ${tab}`).toBe(appTabLabel(tab)))
      expect(copy(lang, 'railNotices')).toBe(notices[lang])
    }
    // The markup carries the Portuguese text, and the English pages of the site their own copy.
    setLang('pt')
    appTabs(true).forEach((tab, index) => expect(labels[index].textContent).toBe(appTabLabel(tab)))
    setLang('en')
    appTabs(true).forEach((tab, index) => expect(EN_SHELL_COPY[keys[index]]).toBe(appTabLabel(tab)))
    expect(EN_SHELL_COPY.railNotices).toBe('Alerts')
  })
})
