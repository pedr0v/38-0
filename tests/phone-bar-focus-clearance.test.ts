// @vitest-environment jsdom
// On a phone, Tab brought a control only up to the window's 10px bottom room, which a screen's fixed bar
// covers: the focused control sat under the Ranking's bar (.ranking-mobile-bar, 73px at 390 × 844) or the
// Passport's (.passport-mobile-bar, 81px, 87.8px when its label wraps to two lines, as most real labels do
// at 390px), in Chromium, WebKit and Firefox. The root's scroll padding now
// covers the bar, a ring and 5px, on the classic page and above the app shell's tab bar. jsdom draws
// nothing, so this sizes each bar and the padding from the cascade; the pixels are in the PRs.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cascade } from './css-cascade'
import { splitTopLevel } from './css-computed'
import { parseRules, type CssRule } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const SHEETS = ['src/index.css', 'src/components/appShell/AppShell.css', 'src/screens/Ranking.css', 'src/screens/Passport.css']
const PHONE = '@media (max-width: 640px)'
const TABLET = '@media (max-width: 960px)'
const ALL = SHEETS.flatMap((sheet) => parseRules(read(sheet)))
// The bars exist only on a phone: their rules, and the padding for them, are under the 640px query.
const PHONE_RULES: CssRule[] = ALL.map((rule) => (rule.media === PHONE || rule.media === TABLET ? { ...rule, media: null } : rule))
const WIDE_RULES: CssRule[] = ALL.filter((rule) => rule.media !== PHONE && rule.media !== TABLET)

interface PhoneBar {
  name: string
  screen: string
  bar: string
  /** The control inside the bar that sets its height. */
  control: string
  /** The property of that control that sets it. */
  height: 'height' | 'min-height'
  /** How many lines its label takes at most on a phone; a min-height control grows with them. */
  lines: number
  markup: string
  /** How far the bar's top sat above the bottom of the window in the screenshots, with the label on its most lines: on the classic page, and over the tab bar where the shell draws the bar. */
  measured: [number, number | null]
}

const BARS: PhoneBar[] = [
  {
    name: 'Ranking',
    screen: 'ranking-screen',
    bar: '.ranking-mobile-bar',
    control: '.ranking-mobile-bar-play',
    height: 'height',
    lines: 1,
    markup: `<div class="ranking-mobile-bar"><p class="ranking-mobile-bar-copy"><span>Sua posição</span><strong>—</strong></p>`
      + `<button type="button" class="ranking-mobile-bar-play">Jogar →</button></div>`,
    measured: [73, 56 + 71],
  },
  {
    name: 'Passport',
    screen: 'passport-screen',
    bar: '.passport-mobile-bar',
    control: '.passport-next',
    height: 'min-height',
    // "Competição nova: Copa do Mundo de Clubes · +40 →" and most step labels wrap at 390px; none takes three.
    lines: 2,
    markup: `<div class="passport-mobile-bar"><button type="button" class="btn green passport-next">Próximo carimbo</button></div>`,
    // The app shell draws the Passaporte tab (PassportApp.tsx) without the bar.
    measured: [87.8, null],
  },
]

// The ring of a focused control (3px outline, 2px offset) and 5px between it and the bar.
const RING_AND_GAP = 10

function draw(bar: PhoneBar | null, shell: boolean) {
  document.documentElement.className = shell ? 'app-shell' : ''
  const screen = bar ? `<main class="${bar.screen}">${bar.markup}</main>` : '<main class="ranking-screen"></main>'
  document.body.innerHTML = `<div class="${shell ? 'app app-shell-on has-app-tabbar' : 'app'}">${screen}</div>`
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
function paddingBottom(element: Element): string {
  const found = cascade(PHONE_RULES, element, ['padding', 'padding-bottom'])!
  if (found.property === 'padding-bottom') return found.value
  const parts = splitTopLevel(found.value, /\s+/).filter(Boolean)
  return parts[parts.length >= 3 ? 2 : 0]
}

/** How far the bar's top sits above the bottom of the window. */
function barTop(bar: PhoneBar, shell: boolean, safe: number): number {
  draw(bar, shell)
  const box = document.querySelector(bar.bar)!
  const control = document.querySelector(bar.control)!
  const border = splitTopLevel(winner(PHONE_RULES, box, 'border-top'), /\s+/)[0]
  const height = px(border, safe) + px(splitTopLevel(winner(PHONE_RULES, box, 'padding'), /\s+/)[0], safe)
    + controlHeight(bar, control, safe) + px(paddingBottom(box), safe)
  return round(height + px(winner(PHONE_RULES, box, 'bottom'), safe))
}

const round = (value: number) => Math.round(value * 100) / 100

/** The control's height: a fixed one, or its min-height grown by a label on `bar.lines` lines. */
function controlHeight(bar: PhoneBar, control: Element, safe: number): number {
  const set = px(winner(PHONE_RULES, control, bar.height), safe)
  if (bar.height === 'height') return set
  const font = px(winner(PHONE_RULES, control, 'font-size'), safe)
  const line = Number(winner(PHONE_RULES, control, 'line-height'))
  const [top, , bottom = top] = splitTopLevel(winner(PHONE_RULES, control, 'padding'), /\s+/).filter(Boolean)
  const border = px(splitTopLevel(winner(PHONE_RULES, control, 'border'), /\s+/)[0], safe)
  return Math.max(set, bar.lines * font * line + px(top, safe) + px(bottom, safe) + 2 * border)
}

const rootPadding = (bar: PhoneBar | null, shell: boolean, rules: CssRule[] = PHONE_RULES) => {
  draw(bar, shell)
  return cascade(rules, document.documentElement, ['scroll-padding-bottom'])?.value
}

afterEach(() => {
  document.documentElement.className = ''
  document.body.innerHTML = ''
})

for (const bar of BARS) {
  describe(`room for the focus ring above the ${bar.name} phone bar`, () => {
    it('sizes the bar as the screenshots measured it', () => {
      expect(barTop(bar, false, 0)).toBe(bar.measured[0])
      if (bar.measured[1] !== null) expect(barTop(bar, true, 0)).toBe(bar.measured[1])
    })

    for (const shell of bar.measured[1] === null ? [false] : [false, true]) {
      for (const safe of [0, 34]) {
        it(`ends the page's scrollport a ring and a gap above the bar (${shell ? 'tab bar' : 'classic page'}, safe area ${safe}px)`, () => {
          const padding = rootPadding(bar, shell)
          expect(padding).toBeDefined()
          expect(px(padding!, safe)).toBeGreaterThanOrEqual(barTop(bar, shell, safe) + RING_AND_GAP)
        })
      }
    }

    it('leaves the page padding alone where the bar is not shown', () => {
      expect(rootPadding(bar, false, WIDE_RULES)).toBe('10px')
      expect(rootPadding(bar, true, WIDE_RULES)).toBe('calc(var(--shell-tabbar-h) + env(safe-area-inset-bottom, 0px) + 10px)')
    })
  })
}

it('leaves the phone padding alone on a screen without a bar', () => {
  expect(rootPadding(null, false)).toBe('10px')
  expect(rootPadding(null, true)).toBe('calc(var(--shell-tabbar-h) + env(safe-area-inset-bottom, 0px) + 10px)')
})

// Shift+Tab brought a "Jogar" button of the Passaporte back flush with the top of the window, its ring cut
// (4.6px in Chromium, 5.25px in WebKit at 390 × 844). The classic page keeps a ring and 5px there, at every
// width; the app shell keeps its own room under its header.
describe('room for the focus ring under the top of the window on the Passaporte', () => {
  const topPadding = (screen: string, shell: boolean, rules: CssRule[]) => {
    document.documentElement.className = shell ? 'app-shell' : ''
    document.body.innerHTML = `<div class="${shell ? 'app app-shell-on' : 'app'}"><main class="${screen}"></main></div>`
    return cascade(rules, document.documentElement, ['scroll-padding-top'])?.value
  }

  for (const [width, rules] of [['phone', PHONE_RULES], ['wide', WIDE_RULES]] as const) {
    it(`starts the scrollport a ring and a gap below the top of the window (${width})`, () => {
      const padding = topPadding('passport-screen', false, rules)
      expect(padding).toBeDefined()
      expect(px(padding!, 0)).toBeGreaterThanOrEqual(RING_AND_GAP)
    })
  }

  it("keeps the app shell's padding under its header", () => {
    expect(topPadding('passport-screen', true, PHONE_RULES)).toBe('calc(env(safe-area-inset-top, 0px) + var(--shell-header-h) + 10px)')
  })

  it('leaves the top of the Ranking as it was', () => {
    expect(topPadding('ranking-screen', false, PHONE_RULES)).toBeUndefined()
  })
})
