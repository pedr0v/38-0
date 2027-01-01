// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { teamNameLabel } from '../src/components/teamNameLabelNode'
import { createCssResolver } from './css-computed'
import { declared, parseRules } from './css-rules'

const css = readFileSync('src/screens/GameEditorial.css', 'utf8')
const baseCss = readFileSync('src/index.css', 'utf8')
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

const widthLimit = (media: string | null) => media === null ? Infinity : Number(/^@media \(max-width: (\d+)px\)$/.exec(media)?.[1] ?? NaN)

describe('other matches of the room', () => {
  type Seat = { member?: boolean; admin?: boolean; patron?: boolean }
  const rules = parseRules(css).filter((rule) => rule.selector.startsWith('.room-edition .room-other-matches .live-ticker'))

  /** The height limit of the list, with every other match alike. */
  function listHeight(width: number, seat: Seat, note = false): number {
    const label = renderToStaticMarkup(teamNameLabel('Associação Atlética Norte', seat.member, seat.admin, seat.patron))
    const row = `<div class="live-ticker-row"><span>${label}</span><strong>1×1</strong><span>${label}</span>${note ? '<small>Grupo A</small>' : ''}</div>`
    document.body.innerHTML = `<div class="room-edition"><aside class="room-other-matches"><div class="live-ticker">${row.repeat(3)}</div></aside></div>`
    const list = document.querySelector('.live-ticker')!
    const style: Record<string, string> = {}
    for (const rule of rules) if (width <= widthLimit(rule.media) && list.matches(rule.selector)) Object.assign(style, declared(rule))
    const [, base, badges, line] = /^calc\((\d+)px \+ 2 \* \(var\((--[\w-]+)\) \+ var\((--[\w-]+)\)\)\)$/.exec(style['max-height'])!
    return Number(base) + 2 * (parseInt(style[badges]) + parseInt(style[line]))
  }

  // The tallest row of each kind, measured in Chromium in Portuguese, English and Spanish.
  it.each<[string, number, Seat, boolean, number]>([
    ['a long name', 320, {}, false, 44],
    ['a group note', 390, {}, true, 61],
    ['a member', 390, { member: true }, false, 64],
    ['a Patrono', 390, { member: true, patron: true }, false, 64],
    ['a member and a note', 768, { member: true }, true, 81],
    ['an admin', 1440, { admin: true }, false, 64],
    ['a Patrono who is an admin', 1440, { member: true, patron: true, admin: true }, false, 69],
    ['a member who is an admin, on a phone', 385, { member: true, admin: true }, false, 84],
    ['a member who is an admin and a note, on a phone', 320, { member: true, admin: true }, true, 101],
  ])('shows two whole rows with %s at %ipx', (_, width, seat, note, row) => {
    // 6px above the first row and 4px between the two.
    expect(listHeight(width, seat, note)).toBeGreaterThanOrEqual(6 + row + 4 + row)
  })

  // Every declaration that sets how tall a row is, or when its badges wrap.
  const SIZE = /^(font|font-family|font-size|line-height|letter-spacing|white-space|display|flex-wrap|grid-template-columns|(row-|column-)?gap|(min-|max-)?(height|block-size)|(margin|padding|border)(-(top|bottom|left|right|block|inline)(-(start|end))?)?(-width)?)$/
  const MEASURED_STYLES = {
    list: ['border: 0', 'display: grid', 'gap: 4px', 'padding: 6px'],
    row: ['border-bottom: 1px', 'border: 0', 'display: grid', "font-family: 'Courier Prime', monospace", 'font-size: 12px', 'gap: 6px', 'grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr)', 'min-height: 28px', 'padding: 12px 8px'],
    side: ['white-space: nowrap'],
    label: ['display: inline-flex', 'flex-wrap: wrap', 'gap: 5px', 'padding: 3px 0', 'row-gap: 2px', 'white-space: nowrap'],
    name: ['white-space: nowrap'],
    star: ["font-family: 'Courier Prime', monospace", 'font-size: 0.86em', 'line-height: 1', 'white-space: nowrap'],
    memberBadge: ['border: 2px', 'display: inline-block', "font-family: 'Courier Prime', monospace", 'font-size: 10px', 'line-height: 1', 'margin-left: 6px', 'padding: 2px 4px', 'white-space: nowrap'],
    patronBadge: ['border: 2px', 'display: inline-block', "font-family: 'Courier Prime', monospace", 'font-size: 10px', 'letter-spacing: 0.06em', 'line-height: 1', 'margin-left: 6px', 'padding: 2px 4px', 'white-space: nowrap'],
    adminBadge: ['border: 2px', 'display: inline-block', "font-family: 'Courier Prime', monospace", 'font-size: 10px', 'line-height: 1', 'margin-left: 6px', 'padding: 2px 4px', 'white-space: nowrap'],
    score: ["font-family: 'Anton', sans-serif", 'font-size: 15px', 'line-height: 1'],
    note: ['font-size: 10px', 'white-space: nowrap'],
    inherited: [],
  }

  it.each([320, 385, 390, 768, 1440])('keeps the row styles the heights above were measured with at %ipx', (width) => {
    const side = (patron: boolean) => `<span class="winner">${renderToStaticMarkup(teamNameLabel('Norte', true, true, patron))}</span>`
    document.body.innerHTML = `<div class="room-edition is-playing"><section class="room-now-panel"><aside class="room-other-matches"><div class="live-ticker"><button class="live-ticker-row is-me has-member is-selectable is-selected">${side(false)}<strong>1×1</strong>${side(true)}<small>Grupo A</small></button></div></aside></section></div>`
    const resolver = createCssResolver([baseCss, css], { width })
    const sizes = (element: Element) => [...resolver.winners(element).values()]
      .filter(({ property }) => SIZE.test(property))
      .map(({ property, value }) => `${property}: ${property.startsWith('border') ? value.split(' ')[0] : value}`)
      .filter((line) => !/^(margin|padding): 0$/.test(line))
      .sort()
    const at = (selector: string) => sizes(document.querySelector(selector)!)
    const inherited: string[] = []
    for (let node = document.querySelector('.live-ticker')!.parentElement; node; node = node.parentElement) {
      inherited.push(...sizes(node).filter((line) => /^(font|line-height|letter-spacing):/.test(line)))
    }
    expect({
      list: at('.live-ticker').filter((line) => !line.startsWith('max-height')),
      row: at('.live-ticker-row'),
      side: at('.live-ticker-row > span'),
      label: at('.team-name-label'),
      name: at('.team-name-copy'),
      star: at('.member-flourish'),
      memberBadge: at('.member-badge:not(.is-patron)'),
      patronBadge: at('.member-badge.is-patron'),
      adminBadge: at('.admin-badge'),
      score: at('.live-ticker-row > strong'),
      note: at('.live-ticker-row > small'),
      inherited,
    }, 'The size of a row in the box of other matches changed. Measure the rows in a browser again, update the heights in this file and the limit in GameEditorial.css (100px, --badge-lines, --note-line) so two whole rows still fit, then update MEASURED_STYLES').toEqual(MEASURED_STYLES)
  })

  it('grows only for the rows that need it', () => {
    expect(listHeight(390, {})).toBe(100)
    expect(listHeight(1440, { member: true, admin: true })).toBe(listHeight(1440, { member: true }))
  })
})

describe('live scoreboard of the room', () => {
  it('puts the crest above the name below 375px, where a badge beside it runs into the edge of the card', () => {
    const stacked = parseRules(css).filter((rule) => rule.selector === '.broadcast-team-side .club-broadcast-side' && declared(rule)['flex-direction'] === 'column')
    expect(stacked.map((rule) => widthLimit(rule.media))).toEqual([374])
  })
})
