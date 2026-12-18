// @vitest-environment jsdom
// On the classic page (390 × 844) and beside the desktop rail (1440 × 900), Tab scrolled a Home card only
// until its box met the bottom of the window, so the last 5px of its ring were cut (Chromium and WebKit).
// The page's scrollport now ends a ring and 5px more above that edge. jsdom draws nothing, so this runs the
// cascade of the unconditional rules on the root; the pixels are in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { specificity } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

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
const RULES = SHEETS.flatMap((sheet) => parseRules(read(sheet))).filter((rule) => !rule.media && !rule.selector.startsWith('@'))

/** Whether the element matches a selector; false for one jsdom cannot parse. */
function matchesSafely(element: Element, selector: string): boolean {
  try {
    return element.matches(selector)
  } catch {
    return false
  }
}

/** The winning value of a property on an element, as the cascade of the unconditional rules picks it. */
function winning(element: Element, property: string): string | undefined {
  let won: { value: string; rank: number[] } | undefined
  for (const rule of RULES) for (const selector of selectorsOf(rule.selector)) {
    if (!matchesSafely(element, selector)) continue
    const rank = specificity(selector)
    for (const declaration of declarations(rule.body)) {
      if (declaration.property !== property) continue
      const diff = won ? rank[0] - won.rank[0] || rank[1] - won.rank[1] || rank[2] - won.rank[2] : 0
      if (diff >= 0) won = { value: declaration.value, rank }
    }
  }
  return won?.value
}

/** The root's `scroll-padding-bottom` for a page drawn with these root and wrapper classes. */
function rootPadding(rootClass: string, appClass: string, inner = '<main class="home-1a"></main>'): string | undefined {
  document.documentElement.className = rootClass
  document.body.innerHTML = `<div class="${appClass}">${inner}</div>`
  return winning(document.documentElement, 'scroll-padding-bottom')
}

const px = (value: string) => parseFloat(value)

/** How far the ring of a focused Home card reaches past its box: outline width plus offset. */
function ringReach(appClass: string, card: string): number {
  document.documentElement.className = appClass.includes('app-shell-rail') ? 'app-shell app-shell-rail' : ''
  document.body.innerHTML = `<div class="${appClass}"><main class="home-1a">${card}</main></div>`
  const control = document.body.querySelector('[data-card]')!
  // jsdom has no :focus-visible: read the rules written for it as if it matched.
  const focusRules = RULES.filter((rule) => rule.selector.includes(':focus-visible'))
  let width = 0
  let offset = 0
  let widthRank: number[] | undefined
  let offsetRank: number[] | undefined
  for (const rule of focusRules) for (const selector of selectorsOf(rule.selector)) {
    if (!selector.endsWith(':focus-visible')) continue
    if (!matchesSafely(control, selector.slice(0, -':focus-visible'.length))) continue
    const rank = specificity(selector)
    const beats = (other?: number[]) => !other || (rank[0] - other[0] || rank[1] - other[1] || rank[2] - other[2]) >= 0
    for (const { property, value } of declarations(rule.body)) {
      if (property === 'outline' && beats(widthRank)) { width = px(value.split(/\s+/)[0]); widthRank = rank }
      if (property === 'outline-offset' && beats(offsetRank)) { offset = px(value); offsetRank = rank }
    }
  }
  return width + offset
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
    expect(rootPadding('', 'app', '<div class="club-savebar"></div>')).toBe('calc(96px + env(safe-area-inset-bottom,0px))')
    expect(rootPadding('app-shell', 'app app-shell-on has-app-tabbar', '<div class="club-savebar"></div>')).toBe('calc(96px + var(--shell-tabbar-h) + env(safe-area-inset-bottom,0px))')
  })

  it('leaves the top of the page as it was', () => {
    expect(rootPadding('', 'app')).toBe('10px')
    document.documentElement.className = ''
    expect(winning(document.documentElement, 'scroll-padding-top')).toBeUndefined()
    document.documentElement.className = 'app-shell app-shell-rail'
    expect(winning(document.documentElement, 'scroll-padding-top')).toBe('0')
  })
})
