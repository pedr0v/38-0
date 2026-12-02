// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

const css = readFileSync('src/screens/GameEditorial.css', 'utf8')
afterEach(() => { document.head.innerHTML = ''; document.body.innerHTML = '' })
function seatStyles() {
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
  document.body.innerHTML = '<div class="room-edition is-waiting"><div class="player-grid"><div class="player-seat"><span class="club-featured-medal">Vice-campeão da Arena #2 — Temporada 1</span></div></div></div>'
  return {
    grid: getComputedStyle(document.querySelector('.player-grid')!),
    medal: getComputedStyle(document.querySelector('.club-featured-medal')!),
    sheet: style.sheet!,
  }
}

describe('room layout regression', () => {
  it('keeps vacant desktop tracks instead of stretching one or two players', () => {
    expect(seatStyles().grid.gridTemplateColumns).toContain('auto-fill')
  })
  it('gives featured medals the full card width instead of the crest column', () => {
    expect(seatStyles().medal.gridColumn).toBe('1 / -1')
  })
  it('does not reorder players before the room header when optional notices appear', () => {
    const { sheet } = seatStyles()
    function check(rules: CSSRuleList) {
      for (const rule of Array.from(rules)) {
        if ('cssRules' in rule) check((rule as CSSGroupingRule).cssRules)
        if (!('selectorText' in rule)) continue
        const styleRule = rule as CSSStyleRule
        if (/\.is-waiting\s*>\s*\.(player-list-panel|multiplayer-chat)/.test(styleRule.selectorText)) {
          expect(styleRule.style.getPropertyValue('grid-row')).not.toMatch(/\d/)
        }
      }
    }
    check(sheet.cssRules)
  })
})
