// @vitest-environment jsdom
// The text links of the account drawer's plan and the buttons of its profile show the same keyboard
// ring as the payment buttons, not the browser's own.
//
// Manage, restore, benefits and "my subscription" (`link-btn account-plan-link`), the profile button
// and the club's remove link had no :focus-visible rule, so each browser drew its default ring. They
// now share the rule of the payment buttons: 3px of dark green, 2px off the box. On the yellow offer
// card the ring takes the card's dark text color, as ASSINAR's does. jsdom has no :focus-visible nor
// layout, so this reads the rules and resolves their colors with the theme tokens; the pixels are in
// the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio, createCssResolver } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const INDEX = read('src/index.css')
const SHEET = read('src/components/OverlaySheet.css')
const ACCOUNT = read('src/components/AccountModal.css')
const ALL = [...parseRules(INDEX), ...parseRules(ACCOUNT)].filter((rule) => !rule.keyframes)

const PAYMENT = '.account-payment-methods button:focus-visible'
const PLAN_LINK = '.account-drawer .link-btn.account-plan-link:focus-visible'
const PROFILE_BUTTON = '.account-drawer .account-profile .btn:focus-visible'
const PROFILE_LINK = '.account-drawer .account-profile .link-btn:focus-visible'
const OFFER_LINK = '.account-drawer .account-offer .link-btn.account-plan-link:focus-visible'

/** Every declaration of `property` for `selector` in both sheets, in source order. */
const settings = (selector: string, property: string) => ALL
  .filter((rule) => selectorsOf(rule.selector).includes(selector))
  .flatMap((rule) => declarations(rule.body).filter((declaration) => declaration.property === property)
    .map(({ value }) => ({ media: rule.media, value })))

/** The color of the ring a control gets: its own outline-color when it sets one, else the color of
 * the shared outline. */
const ringOf = (selector: string) => settings(selector, 'outline-color')[0]?.value
  ?? settings(selector, 'outline')[0]?.value.split(/\s+/).slice(2).join(' ')

/** The drawer with its profile, its plan card and its offer card, in a theme. Each control holds a
 * probe whose text color is the ring, so the resolver turns the theme tokens into a color. */
function mount(theme: 'light' | 'dark') {
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark'
  else delete document.documentElement.dataset.theme
  const probe = (selector: string) => `<span class="probe" style="color: ${ringOf(selector)}"></span>`
  document.body.innerHTML = `
    <div class="overlay-sheet-panel account-drawer">
      <div class="overlay-sheet-scroll"><div class="account-sheet-body">
        <section class="account-profile">
          <button type="button" class="btn" data-control="profile">${probe(PROFILE_BUTTON)}Profile</button>
          <div class="account-club"><button type="button" class="link-btn account-club-remove" data-control="club">${probe(PROFILE_LINK)}Remove</button></div>
        </section>
        <section class="account-plan">
          <div class="account-plan-renewal account-plan-trial"><button type="button" class="link-btn account-plan-link account-plan-trial-link" data-control="trial">${probe(PLAN_LINK)}My subscription</button></div>
          <div class="account-plan-foot"><span class="account-plan-actions">
            <button type="button" class="link-btn account-plan-link account-manage" data-control="manage">${probe(PLAN_LINK)}Manage</button>
            <button type="button" class="link-btn account-plan-link" data-control="restore">${probe(PLAN_LINK)}Restore</button>
          </span></div>
        </section>
        <section class="account-offer"><span class="account-offer-links">
          <button type="button" class="link-btn account-plan-link" data-control="offer">${probe(OFFER_LINK)}Restore</button>
        </span></section>
      </div></div>
    </div>`
  return createCssResolver([INDEX, SHEET, ACCOUNT], { width: 360 })
}

/** The paint behind a control: the nearest box that fills its background. */
function behind(css: ReturnType<typeof createCssResolver>, control: Element) {
  for (let box = control.parentElement; box; box = box.parentElement) {
    const { color } = css.background(box)
    if (color.a > 0) return color
  }
  throw new Error('no background behind the control')
}

afterEach(() => {
  delete document.documentElement.dataset.theme
  document.body.innerHTML = ''
})

describe('account drawer · the keyboard ring of the plan links and the profile buttons', () => {
  it('reuses the rule of the payment buttons instead of the browser ring', () => {
    const shared = ALL.filter((rule) => selectorsOf(rule.selector).includes(PAYMENT))
    expect(shared).toHaveLength(1)
    expect(selectorsOf(shared[0].selector)).toEqual(expect.arrayContaining([PLAN_LINK, PROFILE_BUTTON, PROFILE_LINK]))
    expect(shared[0].media).toBeNull()
    for (const selector of [PLAN_LINK, PROFILE_BUTTON, PROFILE_LINK]) {
      expect(settings(selector, 'outline'), selector).toEqual([{ media: null, value: '3px solid var(--green-dark)' }])
      expect(settings(selector, 'outline-offset'), selector).toEqual([{ media: null, value: '2px' }])
    }
  })

  it('keeps the ring on :focus-visible only, so a click or a tap shows none', () => {
    const outlined = ALL.filter((rule) => declarations(rule.body).some(({ property }) => property.startsWith('outline')))
      .flatMap((rule) => selectorsOf(rule.selector))
      .filter((selector) => /account-plan-link|\.account-profile \.(btn|link-btn)/.test(selector))
    expect(outlined.length).toBeGreaterThan(0)
    for (const selector of outlined) expect(selector, selector).toMatch(/:focus-visible$/)
  })

  it('changes only the color of the ring on the yellow offer card', () => {
    expect(settings(OFFER_LINK, 'outline-color')).toEqual([{ media: null, value: 'var(--account-dark-text)' }])
    for (const property of ['outline', 'outline-width', 'outline-style', 'outline-offset']) {
      expect(settings(OFFER_LINK, property), property).toEqual([])
    }
  })

  it.each(['light', 'dark'] as const)('draws every ring at 3:1 or more against what is behind it in the %s theme', (theme) => {
    const css = mount(theme)
    const controls = [...document.querySelectorAll('[data-control]')]
    expect(controls).toHaveLength(6)
    for (const control of controls) {
      const ring = css.textColor(control.querySelector('.probe') as Element)
      const ratio = contrastRatio(ring, behind(css, control))
      expect(ratio, `${(control as HTMLElement).dataset.control} ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(3)
    }
  })

  it('sits in boxes that clip nothing and leave room for the 5px of the ring', () => {
    for (const box of ['.account-drawer .account-plan', '.account-drawer .account-plan-foot', '.account-drawer .account-plan-renewal',
      '.account-drawer .account-offer', '.account-drawer .account-profile', '.account-drawer .account-club']) {
      for (const property of ['overflow', 'overflow-x', 'overflow-y', 'clip-path', 'contain']) {
        expect(settings(box, property), `${box} ${property}`).toEqual([])
      }
    }
  })
})
