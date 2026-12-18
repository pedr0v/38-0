// A keyboard focus ring is drawn whole, not cut by the box around it.
//
// The account sheet: Tab scrolls a control of the scroll area only until its box meets the bottom
// edge, and the ring drawn outside the box (PRESENTEAR UM AMIGO, DISCORD at 360 × 640) was cut by the
// account foot below the area. The address field of the Multiplayer profile: the frame clips its
// corners, so it cut the ring of the input inside it. jsdom has no layout, so these read the rules;
// the pixels are measured in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type CssRule, declarations, parseRules, selectorsOf } from './css-rules'

const sheet = (path: string): CssRule[] => parseRules(readFileSync(resolve(__dirname, '..', path), 'utf8'))
const INDEX = sheet('src/index.css')
const ACCOUNT = sheet('src/components/AccountModal.css')

/** Every declaration of `property` for `selector`, in source order, with the media query it sits in. */
function settings(rules: CssRule[], selector: string, property: string): { media: string | null; value: string }[] {
  return rules
    .filter((rule) => !rule.keyframes && selectorsOf(rule.selector).includes(selector))
    .flatMap((rule) => declarations(rule.body)
      .filter((declaration) => declaration.property === property)
      .map((declaration) => ({ media: rule.media, value: declaration.value })))
}

const px = (text: string): number => {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(text)
  if (!match) throw new Error(`Expected a px length, got ${text}`)
  return Number(match[1])
}

describe('site menu · the ring of the links at the bottom of the panel', () => {
  // The panel clips what passes its bottom edge. Above the footer, WebKit paints the scroll area
  // over the ring: the yellow card hid its top until the menu was scrolled to its end.
  it('has room for the whole ring above and under the links', () => {
    const MENU = sheet('src/components/SiteMenu.css')
    const [outline] = settings(MENU, '.site-menu a:focus-visible', 'outline')
    const [offset] = settings(MENU, '.site-menu a:focus-visible', 'outline-offset')
    const reach = px(outline.value.split(/\s+/)[0]) + px(offset.value)
    const [padding] = settings(MENU, '.site-menu-footer', 'padding')
    const [top, , bottom = top] = padding.value.split(/\s+/).map((side) => (side === '0' ? 0 : px(side)))
    expect(top).toBeGreaterThanOrEqual(reach)
    expect(bottom).toBeGreaterThanOrEqual(reach)
  })

  // The account button of a signed-in menu is the width of the panel, which clips anything past
  // its sides: its ring goes inside, 2px clear of its 2px border.
  it('draws the ring of the account button of the footer inside its edge', () => {
    const MENU = sheet('src/components/SiteMenu.css')
    const [width] = settings(MENU, '.site-menu-account', 'width')
    expect(width.value).toBe('100%')
    const [border] = settings(MENU, '.site-menu-account', 'border')
    const [outline] = settings(MENU, '.site-menu button:focus-visible', 'outline')
    const [offset] = settings(MENU, '.site-menu-footer .site-menu-account:focus-visible', 'outline-offset')
    expect(-px(offset.value)).toBe(px(border.value.split(/\s+/)[0]) + 2 + px(outline.value.split(/\s+/)[0]))
  })
})

describe('account sheet · the ring of a control at the bottom of the scroll area', () => {
  const ACTION = '.account-drawer .account-action:focus-visible'
  const AREA = '.account-drawer .overlay-sheet-scroll'

  it('keeps room below the scroll position for the whole ring of the account actions', () => {
    // The ring is the drawer's one rule, in index.css.
    const outline = settings(INDEX, ACTION, 'outline')
    const offset = settings(INDEX, ACTION, 'outline-offset')
    expect(outline.length).toBeGreaterThan(0)
    expect(offset.length).toBeGreaterThan(0)
    // The ring reaches its width plus its offset past the box, at every size.
    const reach = Math.max(...outline.map(({ value }) => px(value.split(/\s+/)[0]))) + Math.max(...offset.map(({ value }) => px(value)))
    expect(reach).toBe(5)

    const padding = settings(ACCOUNT, AREA, 'scroll-padding-bottom')
    expect(padding.map(({ media }) => media)).toEqual([null])
    expect(px(padding[0].value)).toBeGreaterThanOrEqual(reach)
  })

  it('leaves the other sheets and the top of the area alone', () => {
    for (const property of ['scroll-padding', 'scroll-padding-top', 'scroll-padding-block', 'scroll-padding-block-start']) {
      expect(settings(ACCOUNT, AREA, property), property).toEqual([])
    }
    const anySheet = sheet('src/components/OverlaySheet.css')
      .filter((rule) => !rule.keyframes && declarations(rule.body).some((declaration) => declaration.property.startsWith('scroll-padding')))
    expect(anySheet).toEqual([])
  })
})

describe('account sheet · the ring of the close button at the top of the scroll area', () => {
  // On a phone the sticky head is the first thing in the scroll area, whose top edge clips what
  // passes it. The 44px close button fills the head's height, so the room above its ring is the
  // head's top padding minus the ring's reach (360 and 390 px, every engine: it was 1px short).
  const HEAD = '.account-drawer .account-sheet-head'
  const CLOSE = '.account-drawer .account-sheet-close'
  const CLOSE_FOCUS = `${CLOSE}:focus-visible`
  const PHONE = '@media (max-width: 640px)'
  const padding = (media: string | null) => settings(ACCOUNT, HEAD, 'padding').filter((setting) => setting.media === media).map(({ value }) => value.split(/\s+/))

  it('keeps the whole ring of the close button inside the scroll area on a phone', () => {
    const reach = px(settings(INDEX, CLOSE_FOCUS, 'outline')[0].value.split(/\s+/)[0]) + px(settings(INDEX, CLOSE_FOCUS, 'outline-offset')[0].value)
    expect(reach).toBe(5)
    const phone = padding(PHONE)
    expect(phone).toHaveLength(1)
    const [top, , bottom] = phone[0]
    // At least 1px between the ring and the clipping edge.
    expect(px(top)).toBeGreaterThanOrEqual(reach + 1)
    // The head keeps its height: the ring's room comes from below the button, not from a taller head.
    expect(px(top) + px(bottom)).toBe(14)
    // The close button keeps the full head height and its touch target.
    expect(settings(ACCOUNT, CLOSE, 'height').map(({ media, value }) => [media, value])).toEqual([[null, '44px']])
    expect(settings(ACCOUNT, CLOSE, 'width').map(({ media, value }) => [media, value])).toEqual([[null, '44px']])
  })

  it('leaves the head of the wide drawer as it was', () => {
    expect(padding(null)).toEqual([['18px', '24px']])
  })
})

describe('Multiplayer profile · the ring of the address field', () => {
  const FRAME = '.multiplayer-profile-slug-field'
  const FOCUSED_FRAME = `${FRAME}:has(> input:focus-visible)`

  it('still clips the corners of the frame, which is why the frame draws the ring', () => {
    expect(settings(INDEX, FRAME, 'overflow').map(({ value }) => value)).toEqual(['hidden'])
  })

  it('draws the browser ring of the other editor fields on the frame, only for a keyboard focus', () => {
    expect(settings(INDEX, FOCUSED_FRAME, 'outline')).toEqual([
      // Firefox has no -webkit-focus-ring-color and keeps the first, with its own ring color.
      { media: null, value: 'auto 1px' },
      { media: null, value: '-webkit-focus-ring-color auto 1px' },
    ])
    // No ring on a focus by mouse or touch, nor while any control inside merely has the focus.
    for (const rule of INDEX.filter((candidate) => selectorsOf(candidate.selector).some((selector) => selector.startsWith(FRAME)))) {
      for (const selector of selectorsOf(rule.selector)) {
        expect(selector, 'focus rule of the frame').not.toMatch(/:focus-within|:focus(?!-visible)/)
      }
    }
    // The other editor fields keep the browser's own ring: no rule of the editor restyles it.
    const editorFocus = INDEX.filter((candidate) => selectorsOf(candidate.selector)
      .some((selector) => selector.startsWith('.multiplayer-profile-editor') && /:focus/.test(selector)))
    expect(editorFocus).toEqual([])
  })

  it('takes the cut ring off the input only when the frame draws one', () => {
    expect(settings(INDEX, `${FOCUSED_FRAME} > input`, 'outline').map(({ value }) => value)).toEqual(['none'])
    // A browser without :has drops both rules and keeps the input's own ring, not none at all.
    const bareInputOutline = INDEX.filter((rule) => selectorsOf(rule.selector).some((selector) => /^\.multiplayer-profile-slug-field > input(:|$)/.test(selector))
      && declarations(rule.body).some((declaration) => declaration.property.startsWith('outline')))
    expect(bareInputOutline).toEqual([])
  })
})
