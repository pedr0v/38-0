// @vitest-environment jsdom
// The Home used to end 20px under its content even with the tab bar on: `body .app:has(.home-1a)` outranked
// the shell's `.app.has-app-tabbar` padding, so the last block sat behind the bar once focused by keyboard.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { specificity } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const SHEETS = ['src/index.css', 'src/components/appShell/AppShell.css', 'src/screens/Home.css']
const RULES = SHEETS.flatMap((sheet) => parseRules(read(sheet))).filter((rule) => !rule.media && !rule.selector.startsWith('@'))

/** The winning `padding-bottom` of the page wrapper, as the cascade of the unconditional rules picks it. */
function paddingBottom(classes: string, screen: string): string | undefined {
  document.body.innerHTML = `<div class="${classes}"><main class="${screen}"></main></div>`
  const app = document.querySelector('.app')!
  let won: { value: string; rank: number[] } | undefined
  for (const rule of RULES) for (const selector of selectorsOf(rule.selector)) {
    if (!app.matches(selector)) continue
    const rank = specificity(selector)
    for (const { property, value } of declarations(rule.body)) {
      if (property !== 'padding-bottom') continue
      const diff = won ? rank[0] - won.rank[0] || rank[1] - won.rank[1] || rank[2] - won.rank[2] : 0
      if (diff >= 0) won = { value, rank }
    }
  }
  return won?.value
}

describe('end of the Home above the tab bar', () => {
  it('keeps the page end clear of the tab bar on the Home, as on the other tabs', () => {
    expect(paddingBottom('app has-app-tabbar', 'home-1a')).toBe('calc(var(--shell-bottom) + 28px)')
    expect(paddingBottom('app native-app has-app-tabbar', 'home-1a')).toBe('calc(var(--shell-bottom) + 28px)')
  })

  it('leaves the other screens and the Home without a tab bar as they were', () => {
    expect(paddingBottom('app has-app-tabbar', 'other-screen')).toBe('calc(var(--shell-bottom) + 28px)')
    expect(paddingBottom('app', 'home-1a')).toBe('max(20px, var(--safe-bottom))')
  })
})
