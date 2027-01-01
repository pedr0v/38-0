// The stylesheet side of the phone clean-up (QA audit t_c6423669, items 3, 4, 13 and 14): touch
// targets of 44px, the way out of the end-of-campaign edition and of the Black Friday notice, and
// the place of the draft rectangle. jsdom has no layout, so these read the rules; the pixels (the
// box and the touch area of each control at 360 × 640 and 390 × 844) are measured in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type CssRule, declarations, parseRules, selectorsOf } from './css-rules'

const sheet = (path: string): CssRule[] => parseRules(readFileSync(resolve(__dirname, '..', path), 'utf8'))
const INDEX = sheet('src/index.css')
const HOME = sheet('src/screens/Home.css')
const BLACK_FRIDAY = sheet('src/components/BlackFridayBand.css')
const DRAFT = sheet('src/components/DraftAlbum.css')

const PHONE = '@media (max-width: 640px)'
const squash = (text: string | null) => (text ?? '').replace(/\s+/g, '')

/** The value a property ends up with for `selector` among the rules of one media (null = no media). */
function value(rules: CssRule[], selector: string, property: string, media: string | null = null): string | undefined {
  let found: string | undefined
  for (const rule of rules) {
    if (rule.keyframes || squash(rule.media) !== squash(media)) continue
    if (!selectorsOf(rule.selector).includes(selector)) continue
    for (const declaration of declarations(rule.body)) if (declaration.property === property) found = declaration.value
  }
  return found
}

const px = (text: string | undefined): number => {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(text ?? '')
  if (!match) throw new Error(`Expected a px length, got ${text}`)
  return Number(match[1])
}

/** How far a `::after` with `inset: <block> <inline>` grows the touch area above and below its box. */
const growth = (inset: string | undefined): number => -px((inset ?? '').split(' ')[0])

describe('44px touch targets', () => {
  it('gives the controls that keep a box of their own a 44px box', () => {
    expect(px(value(INDEX, '.final-paper .close-paper', 'min-height'))).toBe(44)
    expect(px(value(INDEX, '.bracket-rule > summary', 'min-height'))).toBe(44)
    expect(px(value(INDEX, '.speed-row .chip', 'min-height'))).toBe(44)
    // The close of every club notice (the Black Friday one included).
    expect(px(value(INDEX, '.app-launch-masthead button', 'width'))).toBe(44)
    expect(px(value(INDEX, '.app-launch-masthead button', 'height'))).toBe(44)
    // Cartão / Pix, on the plans page and in the notice.
    expect(px(value(BLACK_FRIDAY, '.black-friday-actions button', 'min-height'))).toBe(44)
    expect(px(value(BLACK_FRIDAY, '.black-friday-dialog .black-friday-dialog-actions .lifetime-dialog-skip', 'min-height'))).toBe(44)
  })

  it('makes the whole top bar the touch area of its link, 50px tall on a phone', () => {
    expect(value(INDEX, '.announce-link::after', 'position')).toBe('absolute')
    expect(value(INDEX, '.announce-link::after', 'inset')).toBe('0')
    // The area fills the bar because nothing between the link and the bar is positioned.
    expect(value(INDEX, '.announce-link', 'position')).toBeUndefined()
    expect(value(INDEX, '.announce-message', 'position')).toBeUndefined()
    expect(px(value(INDEX, '.announce-bar', 'height', PHONE))).toBeGreaterThanOrEqual(44)
    // The arrows of a rotating bar stay above that area.
    expect(value(INDEX, '.announce-prev', 'z-index')).toBe('1')
    expect(value(INDEX, '.announce-next', 'z-index')).toBe('1')
  })

  it('grows the touch area of the small Home controls to 44px on a phone without changing their box', () => {
    const grown = (selector: string, box: number, border = 0) => {
      expect(value(HOME, selector, 'position', PHONE), selector).toBe('relative')
      expect(value(HOME, `${selector}::after`, 'position', PHONE), selector).toBe('absolute')
      // The inset counts from inside the border of the control.
      return box + 2 * (growth(value(HOME, `${selector}::after`, 'inset', PHONE)) - border)
    }
    // Principal / Extra: 30px tabs.
    expect(px(value(HOME, '.home-1a .home-daily-tabs button', 'min-height'))).toBe(30)
    expect(grown('.home-1a .home-daily-tabs button', 30)).toBeGreaterThanOrEqual(44)
    // "como funciona?" is one 15px line, "ver ranking completo" a 23px button.
    expect(grown('.home-1a .daily-ranking-help summary', 15)).toBeGreaterThanOrEqual(44)
    expect(grown('.home-1a .daily-ranking-expand', 23)).toBeGreaterThanOrEqual(44)
    // The ✎ chips: 30px with a 1px border, in rows that must not share their grown areas.
    const chips = '.home-1a .h1a-ficha .home-campaign-chips button'
    expect(px(value(HOME, chips, 'min-height'))).toBe(30)
    expect(value(HOME, chips, 'border')).toMatch(/^1px /)
    expect(grown(chips, 30, 1)).toBeGreaterThanOrEqual(44)
    const rowGap = px(value(HOME, '.home-1a .h1a-ficha .home-campaign-chips', 'row-gap', PHONE))
    expect(rowGap).toBeGreaterThanOrEqual(2 * (growth(value(HOME, `${chips}::after`, 'inset', PHONE)) - 1))
  })

  it('keeps the grown touch area of the chips inside the strip that scrolls them sideways', () => {
    // A box with `overflow-x: auto` clips on both axes at its padding edge. With no vertical padding
    // the strip cut each chip's touch area back to its 30px box and scrolled 5px up and down.
    const strip = '.home-1a .h1a-ficha .home-campaign-chips'
    const chips = `${strip} button`
    expect(value(HOME, strip, 'overflow-x', PHONE)).toBe('auto')
    expect(value(HOME, strip, 'flex-wrap', PHONE)).toBe('nowrap')
    // How far the touch area reaches past the border box of a chip (the inset counts from inside the border).
    const reach = growth(value(HOME, `${chips}::after`, 'inset', PHONE)) - 1
    expect(30 + 2 * reach).toBeGreaterThanOrEqual(44)
    const block = (shorthand: string | undefined) => px((shorthand ?? '').split(' ')[0])
    // Padded by what the chips grow, so nothing is clipped and nothing overflows the box...
    expect(block(value(HOME, strip, 'padding', PHONE))).toBeGreaterThanOrEqual(reach)
    expect(value(HOME, strip, 'overflow-y', PHONE)).toBe('hidden')
    // ...and pulled back by the same margin, so the row is still as tall as a chip.
    expect(block(value(HOME, strip, 'margin', PHONE))).toBe(-block(value(HOME, strip, 'padding', PHONE)))
    // No later phone rule sets one side of the padding or the margin back.
    for (const side of ['padding-top', 'padding-bottom', 'padding-block', 'margin-top', 'margin-bottom', 'margin-block']) {
      expect(value(HOME, strip, side, PHONE), side).toBeUndefined()
    }
  })

  it('gives "melhor: …" and the footer links a 44px row of their own on a phone', () => {
    expect(px(value(HOME, '.home-1a .h1a-ficha .home-campaign-best', 'min-height', PHONE))).toBe(44)
    expect(px(value(HOME, '.h1a-footer a', 'min-height', PHONE))).toBe(44)
    // Rows of 44px with no gap between them: the areas of two lines of links never overlap.
    expect(value(HOME, '.h1a-footer-seo', 'row-gap', PHONE)).toBe('0')
    // The row that unfolds the guide and landing links is a 44px row too, and exists on a phone only.
    expect(px(value(HOME, '.h1a-footer-toggle', 'min-height', PHONE))).toBe(44)
    expect(value(HOME, '.h1a-footer-toggle', 'display')).toBe('none')
    expect(value(HOME, '.h1a-footer-toggle', 'display', PHONE)).toBe('flex')
    expect(value(HOME, '.h1a-footer:not(.is-links-open) .h1a-footer-links', 'display', PHONE)).toBe('none')
    expect(value(HOME, '.h1a-footer:not(.is-links-open) .h1a-footer-links', 'display')).toBeUndefined()
    expect(px(value(INDEX, '.footer-links a', 'min-height', PHONE))).toBe(44)
    expect(value(INDEX, '.footer-links', 'flex-wrap', PHONE)).toBe('wrap')
    expect(value(INDEX, '.footer-links', 'gap', PHONE)).toMatch(/^0 \d+px$/)
  })
})

describe('the way out stays on screen', () => {
  it('keeps the phone top bar below the full-screen overlays it used to cover', () => {
    // On a phone the bar scrolls with the page. With its desktop layer (200) it painted over the top
    // 50px of the end-of-campaign edition opened at the top of the page: over "ver a tabela".
    const overlay = Number(value(INDEX, '.final-overlay', 'z-index'))
    expect(value(INDEX, '.announce-bar', 'position', PHONE)).toBe('relative')
    expect(Number(value(INDEX, '.announce-bar', 'z-index', PHONE))).toBeLessThan(overlay)
    expect(Number(value(INDEX, '.announce-bar', 'z-index'))).toBeGreaterThan(overlay)
  })

  it('sticks the exits of the Black Friday notice to the bottom edge of the dialog', () => {
    const actions = '.black-friday-dialog .black-friday-dialog-actions'
    expect(value(BLACK_FRIDAY, actions, 'position')).toBe('sticky')
    expect(value(BLACK_FRIDAY, actions, 'bottom')).toBe('0')
    // An opaque row: the offers scroll under it, never through it.
    expect(value(BLACK_FRIDAY, actions, 'background')).toBe('var(--paper-card)')
    // One plan per row on a phone, so two plans and the exits fit 360 × 640 without scrolling.
    expect(value(BLACK_FRIDAY, '.black-friday-dialog .black-friday-offers', 'grid-template-columns', PHONE)).toBe('minmax(0,1fr)')
  })
})

describe('the draft rectangle', () => {
  const areas = (selector: string, media: string | null = null) =>
    [...(value(DRAFT, selector, 'grid-template-areas', media) ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1])

  it('comes after the line-up on a phone and stays under the album on a wide screen', () => {
    expect(value(DRAFT, '.draft-screen .insert-draft', 'grid-area')).toBe('ad')
    expect(areas('.draft-screen.draft-layout')).toEqual(['controls controls', 'main lineup', 'ad lineup'])
    expect(areas('.draft-screen.draft-layout', '@media (max-width: 900px)')).toEqual(['controls', 'main', 'lineup', 'ad'])
    // A complete XI: the line-up first, the ad last.
    expect(areas('.draft-screen.is-done.draft-layout')).toEqual(['controls', 'lineup', 'main', 'ad'])
  })

  it('leaves the site header on screen when the last pick brings the draft back into view', () => {
    expect(px(value(DRAFT, '.draft-screen.draft-layout', 'scroll-margin-top'))).toBeGreaterThanOrEqual(110)
  })
})
