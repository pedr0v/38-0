// @vitest-environment jsdom
// The Top 3 of the Daily card keeps one height from the first paint of the Home to the loaded
// leaderboard: three rows, each with the room of a plain row, and (in the two-column Home) a row of
// its own for "ver ranking completo". jsdom has no layout, so these read the rules; the pixels (the
// block while it loads and after, with and without members and the duel tally) are measured in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createCssResolver } from './css-computed'
import { type CssRule, declarations, parseRules, selectorsOf, unwrapSupports } from './css-rules'

const sheet = (path: string): CssRule[] => parseRules(readFileSync(resolve(__dirname, '..', path), 'utf8'))
const INDEX = sheet('src/index.css')
const HOME = sheet('src/screens/Home.css')

/** The declarations `selector` gets outside any media query, later rules over earlier ones. */
function rule(rules: CssRule[], selector: string): Record<string, string> {
  const found: Record<string, string> = {}
  for (const candidate of rules) {
    if (candidate.keyframes || candidate.media || !selectorsOf(candidate.selector).includes(selector)) continue
    for (const declaration of declarations(candidate.body)) found[declaration.property] = declaration.value
  }
  return found
}

/** The media queries that set any of `properties` for a selector ending in `tail`. */
const mediaSetting = (rules: CssRule[], tail: string, properties: RegExp): string[] => rules
  .filter((candidate) => candidate.media && selectorsOf(candidate.selector).some((selector) => selector.endsWith(tail)))
  .filter((candidate) => declarations(candidate.body).some((declaration) => properties.test(declaration.property)))
  .map((candidate) => candidate.media!)

const px = (text: string | undefined): number => {
  if (text === '0') return 0
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(text ?? '')
  if (!match) throw new Error(`Expected a px length, got ${text}`)
  return Number(match[1])
}

const PLAIN = '.home-1a .home-daily-card .daily-ranking-top-list .daily-ranking-top-row:not(.is-member)'
const MEMBER = '.home-1a .home-daily-card .daily-ranking-top-list:not(.daily-club-top-list) .daily-ranking-top-row.is-member'

describe('Top 3 of the Daily card: one height while it loads and after', () => {
  it('gives a member row the room of a plain row', () => {
    // A plain row (an empty one included): a rule on top and the padding around the text.
    const plain = rule(HOME, PLAIN)
    const [plainBlock] = plain.padding.split(' ')
    const plainRoom = px(plain['border-top'].split(' ')[0]) + 2 * px(plainBlock) + px(plain['border-bottom'])

    // A member row: the rainbow frame all around, with its own margin and padding.
    const frame = rule(INDEX, '.daily-ranking-row.is-member')
    const member = rule(HOME, MEMBER)
    const [marginTop, marginBottom] = member['margin-block'].split(' ')
    const memberRoom = px(marginTop) + px(marginBottom) + 2 * px(frame.border.split(' ')[0]) + 2 * px(member['padding-block'])

    expect(plainRoom).toBe(15)
    expect(memberRoom).toBe(plainRoom)
    // The text starts at the same distance from the top of the row in both.
    expect(px(marginTop) + px(frame.border.split(' ')[0]) + px(member['padding-block']))
      .toBe(px(plain['border-top'].split(' ')[0]) + px(plainBlock))
    // The frame keeps its side padding and the side margin that aligns its columns.
    expect(frame.padding).toBe('6px 9px')
    expect(frame.margin).toBe('2px -11px')
    expect(member).toEqual({ 'margin-block': '1px 0', 'padding-block': '5px' })
  })

  it('has no width where a row of the Top 3 gets another vertical box', () => {
    const vertical = /^(margin|padding|border)(-(block|top|bottom))?(-(start|end|width))?$/
    expect(mediaSetting(HOME, '.daily-ranking-top-row:not(.is-member)', vertical)).toEqual([])
    expect(mediaSetting(HOME, '.daily-ranking-top-row.is-member', vertical)).toEqual([])
    expect(mediaSetting(INDEX, '.daily-ranking-row.is-member', vertical)).toEqual([])
  })

  it('keeps "ver ranking completo" on a row of its own in the two-column Home, hidden while the leaderboard loads', () => {
    // The head wraps; a full-width item always starts a row and ends it.
    expect(rule(HOME, '.home-1a .home-daily-card .daily-leaderboard-head')['flex-wrap']).toBe('wrap')
    expect(rule(HOME, '.home-1a .h1a-daily-expand-row')).toEqual({ display: 'flex', flex: '0 0 100%' })
    // One column (up to 900px): the button is an item of the head again.
    const narrow = HOME.filter((candidate) => selectorsOf(candidate.selector).includes('.home-1a .h1a-daily-expand-row') && candidate.media)
    expect(narrow.map((candidate) => [candidate.media!.replace(/\s+/g, ' '), declarations(candidate.body)])).toEqual([
      ['@media (max-width: 900px)', [{ property: 'display', value: 'contents' }]],
    ])
    // Hidden, not removed: the button still takes its room.
    expect(rule(HOME, '.home-1a .daily-ranking-expand.is-pending')).toEqual({ visibility: 'hidden' })
  })

  it('keeps the title on one line and wraps the links instead, in the card and in the Jogar tab', () => {
    // The same head is drawn in the Daily card of the site and, in the app shell (phone and rail),
    // in the row under the hero card, outside `.home-daily-card`. There it had no wrap and the
    // title shrank word by word beside the links (es "TOP / 3 / DE / HOY", 4 lines at 1032px).
    const sheets = ['src/index.css', 'src/components/appShell/AppKit.css', 'src/screens/HomeJogar.css', 'src/screens/Home.css']
      .map((path) => unwrapSupports(readFileSync(resolve(__dirname, '..', path), 'utf8')))
    const head = (wrapper: string) => {
      document.body.innerHTML = `<div class="app app-shell-on"><div class="home-screen home-1a app-page jogar-page">${wrapper.replace('%',
        '<div class="h1a-daily-more-content"><div class="daily-leaderboard h1a-daily-board"><div class="daily-leaderboard-head">'
        + '<h2>TOP 3 DE HOY</h2><span class="h1a-daily-played">1.234 jugaron</span>'
        + '<details class="daily-ranking-help"><summary>¿cómo funciona?</summary></details>'
        + '<span class="h1a-daily-expand-row"><button class="daily-ranking-action daily-ranking-expand">ver ranking completo →</button></span>'
        + '</div></div></div>')}</div></div>`
      return document.querySelector('.daily-leaderboard-head') as HTMLElement
    }
    const pages = {
      card: '<article class="home-daily-card h1a-daily"><details class="h1a-daily-more" open>%</details></article>',
      shell: '<div id="jogar-daily-more" class="jogar-daily-more">%</div>',
    }
    for (const [page, wrapper] of Object.entries(pages)) {
      for (const width of [360, 390, 768, 1032, 1440]) {
        const css = createCssResolver(sheets, { width })
        const box = head(wrapper)
        const where = `${page} at ${width}px`
        expect(css.winners(box).get('display')?.value, where).toBe('flex')
        expect(css.winners(box).get('flex-wrap')?.value, where).toBe('wrap')
        const title = css.winners(box.querySelector('h2')!)
        expect(title.get('white-space')?.value, where).toBe('nowrap')
        expect(title.get('flex-shrink')?.value, where).toBe('0')
      }
    }
    document.body.innerHTML = ''
  })

  it('takes the loading line out of the layout without hiding it from screen readers', () => {
    const hidden = rule(HOME, '.h1a-sr')
    expect(hidden.position).toBe('absolute')
    expect(hidden.width).toBe('1px')
    expect(hidden.height).toBe('1px')
    expect(hidden.overflow).toBe('hidden')
    expect(hidden.display).toBeUndefined()
    expect(hidden.visibility).toBeUndefined()
  })
})
