// @vitest-environment jsdom
// On the classic page (390 × 844) and beside the desktop rail (1440 × 900), Tab scrolled a Home card only
// until its box met the bottom of the window, so the last 5px of its ring were cut (Chromium and WebKit).
// The page's scrollport now ends a ring and 5px more above that edge. jsdom draws nothing, so this runs
// cascade() on the root; it fails on a screen-size rule that reaches it, so the club editor cases pick a width.
// The pixels are in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cascade } from './css-cascade'
import { parseRules, selectorsOf, type CssRule } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const SHEETS = [
  'src/index.css',
  'src/components/appShell/AppShell.css',
  'src/components/appShell/AppOfflineBar.css',
  'src/components/ClubCustomizer.css',
  'src/screens/Home.css',
  'src/screens/HomeJogar.css',
  'src/screens/HomeJogarDesk.css',
]
const RULES = SHEETS.flatMap((sheet) => parseRules(read(sheet)))
// The club editor's save bar is shorter on a phone. Its rules are the only screen-size ones that reach
// the root here: above 760px they drop out, at 760px and below they apply.
const NARROW = '@media (max-width:760px)'
const WIDE_RULES = RULES.filter((rule) => rule.media !== NARROW)
const NARROW_RULES = RULES.map((rule) => (rule.media === NARROW ? { ...rule, media: null } : rule))

/** The root's `scroll-padding-bottom` for a page drawn with these root and wrapper classes. */
function rootPadding(rootClass: string, appClass: string, inner = '<main class="home-1a"></main>', rules: CssRule[] = RULES): string | undefined {
  document.documentElement.className = rootClass
  document.body.innerHTML = `<div class="${appClass}">${inner}</div>`
  return cascade(rules, document.documentElement, ['scroll-padding-bottom'])?.value
}

const px = (value: string) => parseFloat(value)

// jsdom has no :focus-visible: the rules written for it, read as if it matched.
const FOCUS_RULES = RULES.flatMap((rule) => selectorsOf(rule.selector)
  .filter((selector) => selector.endsWith(':focus-visible'))
  .map((selector) => ({ ...rule, selector: selector.slice(0, -':focus-visible'.length) })))

/** How far the ring of a focused Home card reaches past its box: outline width plus offset. */
function ringReach(appClass: string, card: string): number {
  document.documentElement.className = appClass.includes('app-shell-rail') ? 'app-shell app-shell-rail' : ''
  document.body.innerHTML = `<div class="${appClass}"><main class="home-1a">${card}</main></div>`
  const control = document.body.querySelector('[data-card]')!
  const width = cascade(FOCUS_RULES, control, ['outline'])?.value.split(/\s+/)[0] ?? '0'
  const offset = cascade(FOCUS_RULES, control, ['outline-offset'])?.value ?? '0'
  return px(width) + px(offset)
}

afterEach(() => {
  document.documentElement.className = ''
  document.body.innerHTML = ''
})

describe('room for the focus ring at the bottom of the window', () => {
  it('leaves a whole ring and a gap under a Home card on the classic page and beside the desktop rail', () => {
    const cases = [
      { name: 'classic page', root: '', app: 'app', card: '<button data-card="">Eurocopa</button>' },
      { name: 'desktop rail', root: 'app-shell app-shell-rail', app: 'app app-shell-on app-shell-rail', card: '<a class="jogar-comp-card" data-card="" href="/">Brasileirão</a>' },
    ]
    for (const { name, root, app, card } of cases) {
      const reach = ringReach(app, card)
      expect(reach, name).toBe(5)
      const padding = rootPadding(root, app)
      expect(padding, name).toBeDefined()
      // The ring, and 5px between it and the edge, as the shell keeps above its tab bar.
      expect(px(padding!), name).toBeGreaterThanOrEqual(reach + 5)
    }
  })

  it('keeps the tab bar and the club editor paddings over the page one', () => {
    expect(rootPadding('app-shell', 'app app-shell-on has-app-tabbar')).toBe('calc(var(--shell-tabbar-h) + env(safe-area-inset-bottom, 0px) + 10px)')
    const savebar = '<div class="club-savebar"></div>'
    expect(() => rootPadding('', 'app', savebar)).toThrow(NARROW)
    expect(rootPadding('', 'app', savebar, WIDE_RULES)).toBe('calc(96px + env(safe-area-inset-bottom,0px))')
    expect(rootPadding('', 'app', savebar, NARROW_RULES)).toBe('calc(90px + env(safe-area-inset-bottom,0px))')
    expect(rootPadding('app-shell', 'app app-shell-on has-app-tabbar', savebar, WIDE_RULES)).toBe('calc(96px + var(--shell-tabbar-h) + env(safe-area-inset-bottom,0px))')
    expect(rootPadding('app-shell', 'app app-shell-on has-app-tabbar', savebar, NARROW_RULES)).toBe('calc(90px + var(--shell-tabbar-h) + env(safe-area-inset-bottom,0px))')
  })

  it('leaves the top of the page as it was', () => {
    expect(rootPadding('', 'app')).toBe('10px')
    const top = () => cascade(RULES, document.documentElement, ['scroll-padding-top'])?.value
    document.documentElement.className = ''
    expect(top()).toBeUndefined()
    document.documentElement.className = 'app-shell app-shell-rail'
    expect(top()).toBe('0')
  })
})
