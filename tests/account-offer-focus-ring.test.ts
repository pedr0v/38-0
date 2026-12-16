// @vitest-environment jsdom
// The keyboard ring of ASSINAR, on the yellow offer card of the account drawer, can be seen.
//
// Every ring of the drawer was yellow (3px + 2px offset), and the offer card is yellow too, so the ring
// of its button vanished into the card. The drawer's ring is dark green now (index.css), which holds
// 1.1:1 on the yellow in the dark theme, so the button's own ring keeps the card's dark text color.
// jsdom has no :focus-visible, so this reads the rules and resolves their colors with the theme
// tokens; the pixels are in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio, createCssResolver } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const INDEX = read('src/index.css')
const ACCOUNT = read('src/components/AccountModal.css')
const RULES = parseRules(ACCOUNT)
const BOTH = [...parseRules(INDEX), ...RULES]

const CTA_FOCUS = '.account-drawer .account-offer .account-offer-cta:focus-visible'
const SHARED_FOCUS = '.account-drawer .account-offer-cta:focus-visible'

/** Every declaration of `property` for `selector`, in source order. */
const settings = (selector: string, property: string) => BOTH
  .filter((rule) => !rule.keyframes && selectorsOf(rule.selector).includes(selector))
  .flatMap((rule) => declarations(rule.body).filter((declaration) => declaration.property === property).map(({ value }) => ({ media: rule.media, value })))

/** The drawer, its offer card and ASSINAR, in a theme. A probe in the button holds `ring` as its text
 * color, so the resolver turns the theme tokens of the ring into a color. */
function mount(theme: 'light' | 'dark', ring: string) {
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark'
  else delete document.documentElement.dataset.theme
  document.body.innerHTML = `
    <div class="overlay-sheet-panel account-drawer">
      <section class="account-offer">
        <button type="button" class="account-offer-cta"><span class="probe" style="color: ${ring}"></span>ASSINAR</button>
      </section>
    </div>`
  const css = createCssResolver([INDEX, ACCOUNT], { width: 360 })
  const card = document.querySelector('.account-offer') as Element
  const probe = document.querySelector('.probe') as Element
  return { card: css.background(card).color, ring: css.textColor(probe), button: css.background(document.querySelector('.account-offer-cta') as Element).color }
}

afterEach(() => {
  delete document.documentElement.dataset.theme
  document.body.innerHTML = ''
})

describe('account drawer · the ring of ASSINAR on the yellow offer card', () => {
  it('keeps the width and the offset of every ring of the drawer and changes only its color', () => {
    expect(settings(SHARED_FOCUS, 'outline')).toEqual([{ media: null, value: '3px solid var(--green-dark)' }])
    expect(settings(SHARED_FOCUS, 'outline-offset')).toEqual([{ media: null, value: '2px' }])
    expect(settings(CTA_FOCUS, 'outline-color')).toEqual([{ media: null, value: 'var(--account-dark-text)' }])
    for (const property of ['outline', 'outline-width', 'outline-style', 'outline-offset']) {
      expect(settings(CTA_FOCUS, property), property).toEqual([])
    }
  })

  it.each(['light', 'dark'] as const)('draws a ring of at least 3:1 against the card in the %s theme', (theme) => {
    const [{ value }] = settings(CTA_FOCUS, 'outline-color')
    const { card, ring } = mount(theme, value)
    expect(contrastRatio(ring, card)).toBeGreaterThanOrEqual(3)
    // Before: the shared yellow ring on the yellow card.
    const before = mount(theme, 'var(--yellow)')
    expect(contrastRatio(before.ring, before.card)).toBeLessThan(1.1)
    // The drawer's dark green ring alone would not hold on the card in the dark theme.
    const [{ value: shared }] = settings(SHARED_FOCUS, 'outline')
    const green = mount(theme, shared.split(/\s+/).slice(2).join(' '))
    if (theme === 'dark') expect(contrastRatio(green.ring, green.card)).toBeLessThan(3)
  })

  it('changes the ring color of the drawer only on the paints the dark green does not hold', () => {
    const recolored = RULES.filter((rule) => !rule.keyframes && rule.selector.includes(':focus-visible')
      && declarations(rule.body).some(({ property }) => property === 'outline-color'))
      .flatMap((rule) => selectorsOf(rule.selector))
    expect(recolored.sort()).toEqual([
      CTA_FOCUS,
      '.account-drawer .account-player-card .account-player-frames:focus-visible',
      '.account-drawer .account-sheet-foot .account-member-line:focus-visible',
    ].sort())
  })
})
