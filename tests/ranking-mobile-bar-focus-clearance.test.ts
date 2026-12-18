// @vitest-environment jsdom
// On a phone (390 × 844), Tab on the Ranking page brought a control only up to the window's 10px bottom room,
// which the fixed bar (.ranking-mobile-bar, 73px) covers: the focused control sat under the bar (Chromium,
// WebKit and Firefox). The root's scroll padding now covers the bar, a ring and 5px, on the classic page
// and above the app shell's tab bar. jsdom draws nothing, so this sizes the bar and the padding from the
// cascade; the pixels are in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cascade } from './css-cascade'
import { splitTopLevel } from './css-computed'
import { parseRules, type CssRule } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const SHEETS = ['src/index.css', 'src/components/appShell/AppShell.css', 'src/screens/Ranking.css']
const PHONE = '@media (max-width: 640px)'
const TABLET = '@media (max-width: 960px)'
const ALL = SHEETS.flatMap((sheet) => parseRules(read(sheet)))
// The bar exists only on a phone: its rules, and the padding for it, are under the 640px query.
const PHONE_RULES: CssRule[] = ALL.map((rule) => (rule.media === PHONE || rule.media === TABLET ? { ...rule, media: null } : rule))
const WIDE_RULES: CssRule[] = ALL.filter((rule) => rule.media !== PHONE && rule.media !== TABLET)

const BAR = `<div class="ranking-mobile-bar"><p class="ranking-mobile-bar-copy"><span>Sua posição</span><strong>—</strong></p>`
  + `<button type="button" class="ranking-mobile-bar-play">Jogar →</button></div>`
// The ring of a focused control (3px outline, 2px offset) and 5px between it and the bar.
const RING_AND_GAP = 10

function draw(shell: boolean) {
  document.documentElement.className = shell ? 'app-shell' : ''
  document.body.innerHTML = `<div class="${shell ? 'app app-shell-on has-app-tabbar' : 'app'}"><main class="ranking-screen">${BAR}</main></div>`
}

/** A length of the stylesheets in px, for a phone with this bottom safe area. */
function px(value: string, safe: number): number {
  const expression = value
    .replace(/var\(--shell-bottom\)/g, 'calc(var(--shell-tabbar-h) + var(--safe-bottom))')
    .replace(/var\(--shell-tabbar-h\)/g, '56px')
    .replace(/var\(--safe-bottom\)|env\(safe-area-inset-bottom,\s*0px\)/g, `${safe}px`)
    .replace(/calc\(/g, '(')
    .replace(/max\(/g, 'Math.max(')
    .replace(/(\d+(?:\.\d+)?)px/g, '$1')
  if (!/^[\d\s.+\-*/(),Mathmax]*$/.test(expression)) throw new Error(`cannot size ${value}`)
  return Number(new Function(`return ${expression}`)())
}

function winner(rules: CssRule[], element: Element, property: string): string {
  const value = cascade(rules, element, [property])?.value
  if (value === undefined) throw new Error(`no ${property} on ${element.className}`)
  return value
}

/** The padding-bottom of the bar: its own longhand, else the last part of the shorthand. */
function paddingBottom(bar: Element): string {
  const found = cascade(PHONE_RULES, bar, ['padding', 'padding-bottom'])!
  if (found.property === 'padding-bottom') return found.value
  const parts = splitTopLevel(found.value, /\s+/).filter(Boolean)
  return parts[parts.length >= 3 ? 2 : 0]
}

/** How far the bar's top sits above the bottom of the window. */
function barTop(shell: boolean, safe: number): number {
  draw(shell)
  const bar = document.querySelector('.ranking-mobile-bar')!
  const button = document.querySelector('.ranking-mobile-bar-play')!
  const border = splitTopLevel(winner(PHONE_RULES, bar, 'border-top'), /\s+/)[0]
  const height = px(border, safe) + px(splitTopLevel(winner(PHONE_RULES, bar, 'padding'), /\s+/)[0], safe)
    + px(winner(PHONE_RULES, button, 'height'), safe) + px(paddingBottom(bar), safe)
  return height + px(winner(PHONE_RULES, bar, 'bottom'), safe)
}

const rootPadding = (shell: boolean, rules: CssRule[] = PHONE_RULES) => {
  draw(shell)
  return cascade(rules, document.documentElement, ['scroll-padding-bottom'])?.value
}

afterEach(() => {
  document.documentElement.className = ''
  document.body.innerHTML = ''
})

describe('room for the focus ring above the Ranking phone bar', () => {
  it('sizes the bar as the screenshots measured it', () => {
    expect(barTop(false, 0)).toBe(73)
    expect(barTop(true, 0)).toBe(56 + 71)
  })

  for (const shell of [false, true]) {
    for (const safe of [0, 34]) {
      it(`ends the page's scrollport a ring and a gap above the bar (${shell ? 'tab bar' : 'classic page'}, safe area ${safe}px)`, () => {
        const padding = rootPadding(shell)
        expect(padding).toBeDefined()
        expect(px(padding!, safe)).toBeGreaterThanOrEqual(barTop(shell, safe) + RING_AND_GAP)
      })
    }
  }

  it('leaves the page padding alone where there is no bar', () => {
    expect(rootPadding(false, WIDE_RULES)).toBe('10px')
    expect(rootPadding(true, WIDE_RULES)).toBe('calc(var(--shell-tabbar-h) + env(safe-area-inset-bottom, 0px) + 10px)')
    document.body.innerHTML = '<div class="app"><main class="ranking-screen"></main></div>'
    expect(cascade(PHONE_RULES, document.documentElement, ['scroll-padding-bottom'])?.value).toBe('10px')
  })
})
