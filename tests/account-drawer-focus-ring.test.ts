// @vitest-environment jsdom
// Every control of the account drawer draws one keyboard ring, of at least 3:1 against the paint
// behind it, in both themes.
//
// The close button, the frames button, the profile's save, ASSINAR, the actions, the career link,
// the sign-in's send and confirm, the plan buttons, the member line and the referral field drew a
// yellow ring: 1.7:1 on the paper of the light theme. They now share the dark green ring of the
// payment buttons and the plan links (index.css). Where a control sits on another paint the ring
// changes only its color: yellow on the green player card, the dark text on the yellow offer card
// and member line. The member line fills the foot, flush with the panel's clipping edges, so its
// ring is drawn inside it. jsdom has no :focus-visible nor layout, so this runs the cascade of the
// :focus-visible rules on a drawer built like AccountModal's and resolves the colors with the theme
// tokens; the pixels are in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio, createCssResolver, specificity } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const INDEX = read('src/index.css')
const SHEET = read('src/components/OverlaySheet.css')
const ACCOUNT = read('src/components/AccountModal.css')
// index.css loads first (main.tsx), AccountModal.css with the drawer.
const ALL = [...parseRules(INDEX), ...parseRules(ACCOUNT)].filter((rule) => !rule.keyframes)

const FOCUS = ':focus-visible'
const PAYMENT = `.account-payment-methods button${FOCUS}`
/** The controls of the drawer that draw a keyboard ring. */
const GROUP = [
  '.account-drawer .link-btn.account-plan-link',
  '.account-drawer .account-profile .btn',
  '.account-drawer .account-profile .link-btn',
  '.account-drawer .account-sheet-close',
  '.account-drawer .account-player-frames',
  '.account-drawer .account-profile-save',
  '.account-drawer .account-offer-cta',
  '.account-drawer .account-action',
  '.account-drawer .account-career',
  '.account-drawer .account-send',
  '.account-drawer .account-confirm',
  '.account-drawer .account-plan-button',
  '.account-drawer .account-member-line',
  '.account-drawer .account-referral-entry input',
].map((control) => `${control}${FOCUS}`)

const px = (text: string) => {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(text)
  if (!match) throw new Error(`Expected a px length, got ${text}`)
  return Number(match[1])
}

/** The ring of a control: the winning outline color, width and offset of the :focus-visible rules
 * that match it, as a browser cascades them. Only rules outside a media query style the ring. */
function ringOf(control: Element) {
  const won = new Map<string, { value: string; specificity: number[]; order: number }>()
  ALL.forEach((rule, order) => {
    for (const selector of selectorsOf(rule.selector)) {
      if (!selector.endsWith(FOCUS) || !control.matches(selector.slice(0, -FOCUS.length))) continue
      expect(rule.media, selector).toBeNull()
      const own = specificity(selector)
      const set = (property: string, value: string) => {
        const current = won.get(property)
        const diff = current ? own[0] - current.specificity[0] || own[1] - current.specificity[1] || own[2] - current.specificity[2] : 1
        if (diff > 0 || (diff === 0 && order >= current!.order)) won.set(property, { value, specificity: own, order })
      }
      for (const { property, value } of declarations(rule.body)) {
        if (property === 'outline') {
          const [width, style, ...color] = value.split(/\s+/)
          set('outline-width', width)
          set('outline-style', style)
          set('outline-color', color.join(' '))
        } else if (property.startsWith('outline')) set(property, value)
      }
    }
  })
  return {
    color: won.get('outline-color')?.value,
    width: won.get('outline-width')?.value,
    style: won.get('outline-style')?.value,
    offset: won.get('outline-offset')?.value ?? '0px',
  }
}

const control = (name: string, markup: string) => markup.replace('<button ', `<button data-control="${name}" `).replace('<input ', `<input data-control="${name}" `)

/** The drawer as AccountModal renders it: head, player card, profile, plan, offer, career, actions,
 * the sign-in's referral, email and code steps, and the member line in the foot. */
function mount(theme: 'light' | 'dark') {
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark'
  else delete document.documentElement.dataset.theme
  document.body.innerHTML = `
    <div class="overlay-sheet-panel overlay-sheet-panel--footer account-drawer">
      <div class="overlay-sheet-scroll"><div class="account-sheet">
        <header class="account-sheet-head"><h4>Conta</h4>${control('close', '<button type="button" class="account-sheet-close">✕</button>')}</header>
        <div class="account-sheet-body">
          <section class="account-player"><div class="account-player-frame player-actions-profile-frame"><div class="account-player-card">
            ${control('frames', '<button type="button" class="account-player-frames">Frames</button>')}
          </div></div></section>
          <section class="account-profile">
            ${control('profile', '<button type="button" class="btn">Profile</button>')}
            <div class="account-club">${control('club', '<button type="button" class="link-btn account-club-remove">Remove</button>')}</div>
            <div class="account-profile-foot">${control('save', '<button type="button" class="account-profile-save">Save</button>')}</div>
          </section>
          <section class="account-plan is-member">
            <div class="account-plan-renewal account-plan-trial">${control('trial', '<button type="button" class="link-btn account-plan-link account-plan-trial-link">My subscription</button>')}</div>
            <div class="account-plan-renewal">${control('renew', '<button type="button" class="account-plan-button">Renew</button>')}</div>
            <div class="account-plan-patron">${control('patron', '<button type="button" class="account-plan-button">Patron</button>')}</div>
            <div class="account-plan-foot"><span class="account-plan-actions">${control('manage', '<button type="button" class="link-btn account-plan-link account-manage">Manage</button>')}</span></div>
          </section>
          <section class="account-offer">
            ${control('cta', '<button type="button" class="account-offer-cta">ASSINAR</button>')}
            <span class="account-offer-links">${control('offer-link', '<button type="button" class="link-btn account-plan-link">Restore</button>')}</span>
          </section>
          ${control('career', '<button type="button" class="account-career">Career</button>')}
          <div class="account-actions">${control('action', '<button type="button" class="account-action">Discord</button>')}</div>
          <div class="account-referral-entry"><label>Code</label>${control('referral', '<input type="text">')}</div>
          <div class="account-email"><div class="account-email-row">
            <label class="account-email-field"><input type="email"></label>
            ${control('send', '<button type="button" class="account-send">Send code</button>')}
          </div></div>
          <div class="account-code-step">${control('confirm', '<button type="button" class="account-confirm">Confirm</button>')}</div>
        </div>
      </div></div>
      <div class="overlay-sheet-footer"><div class="account-sheet-foot has-member-line">
        ${control('member', '<button type="button" class="account-member-line">Member</button>')}
      </div></div>
    </div>`
  return createCssResolver([INDEX, SHEET, ACCOUNT], { width: 360 })
}

/** The paints a ring crosses. Drawn outside the box, it lies on the nearest box that fills its
 * background; the send button fills the email row to its border, so its ring also passes the row
 * onto the paint behind it. Drawn inside the box, it lies on the control's own paint. */
function paintsBehind(css: ReturnType<typeof createCssResolver>, element: Element, inside: boolean) {
  if (inside) return [css.background(element).color]
  const paints = []
  for (let box = element.parentElement; box; box = box.parentElement) {
    const { color } = css.background(box)
    if (color.a === 0) continue
    paints.push(color)
    if (!box.classList.contains('account-email-row')) return paints
  }
  throw new Error('no background behind the control')
}

afterEach(() => {
  delete document.documentElement.dataset.theme
  document.body.innerHTML = ''
})

describe('account drawer · one keyboard ring for every control', () => {
  it('puts every control in the rule of the payment buttons: 3px of dark green, 2px off the box', () => {
    const shared = ALL.filter((rule) => selectorsOf(rule.selector).includes(PAYMENT))
    expect(shared).toHaveLength(1)
    expect(selectorsOf(shared[0].selector)).toEqual(expect.arrayContaining(GROUP))
    expect(shared[0].media).toBeNull()
    expect(declarations(shared[0].body)).toEqual([
      { property: 'outline', value: '3px solid var(--green-dark)' },
      { property: 'outline-offset', value: '2px' },
    ])
    // No other rule sets the whole ring of a drawer control: the yellow ring is gone.
    const whole = ALL.filter((rule) => rule !== shared[0] && rule.selector.includes('.account-drawer')
      && declarations(rule.body).some(({ property, value }) => ['outline', 'outline-width', 'outline-style'].includes(property)
        && !['none', '0'].includes(value)))
    expect(whole.map((rule) => rule.selector)).toEqual([])
  })

  it('keeps every ring of the drawer on :focus-visible only, so a click or a tap shows none', () => {
    const outlined = ALL.filter((rule) => rule.selector.includes('.account-drawer')
      && declarations(rule.body).some(({ property, value }) => property.startsWith('outline') && value !== 'none' && value !== '0'))
      .flatMap((rule) => selectorsOf(rule.selector))
      .filter((selector) => selector.includes('.account-drawer'))
    expect(outlined.length).toBeGreaterThan(GROUP.length)
    for (const selector of outlined) expect(selector, selector).toMatch(/:focus-visible$/)
  })

  it.each(['light', 'dark'] as const)('draws every ring at 3:1 or more against the paint behind it in the %s theme', (theme) => {
    const css = mount(theme)
    const controls = [...document.querySelectorAll('[data-control]')]
    expect(controls).toHaveLength(17)
    const rows = controls.map((element) => {
      const ring = ringOf(element)
      expect(ring.width, (element as HTMLElement).dataset.control).toBe('3px')
      expect(ring.style, (element as HTMLElement).dataset.control).toBe('solid')
      // The probe turns the ring's tokens into a color where the control sits.
      const probe = document.createElement('span')
      probe.setAttribute('style', `color: ${ring.color}`)
      // An input holds no child: its probe sits beside it, under the same tokens.
      if (element.tagName === 'INPUT') element.parentElement!.append(probe)
      else element.append(probe)
      const paint = css.textColor(probe)
      const ratios = paintsBehind(css, element, px(ring.offset) < 0).map((behind) => contrastRatio(paint, behind))
      return { control: (element as HTMLElement).dataset.control, ratio: Math.min(...ratios) }
    })
    for (const { control: name, ratio } of rows) expect(ratio, `${name} ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(3)
  })

  it('draws the ring of the member line inside its box, below its top rule', () => {
    mount('light')
    const line = document.querySelector('[data-control="member"]') as Element
    const ring = ringOf(line)
    const top = ALL.filter((rule) => selectorsOf(rule.selector).includes('.account-drawer .account-member-line'))
      .flatMap((rule) => declarations(rule.body)).find(({ property }) => property === 'border-top')
    expect(top?.value).toBe('3px solid var(--ink)')
    // The ring's outer edge is the offset plus the width from the box: at least 1px inside the rule.
    expect(px(ring.offset) + px(ring.width!)).toBeLessThanOrEqual(-(px(top!.value.split(/\s+/)[0]) + 1))
  })

  it('leaves room on the player card for the whole ring of the frames button', () => {
    const reach = 5
    const paddings = ALL.filter((rule) => selectorsOf(rule.selector).includes('.account-drawer .account-player-card'))
      .flatMap((rule) => declarations(rule.body).filter(({ property }) => property === 'padding').map(({ value }) => ({ media: rule.media, value })))
    expect(paddings.map(({ media }) => media)).toEqual([null, '@media (max-width: 640px)'])
    for (const { value } of paddings) {
      for (const side of value.split(/\s+/)) expect(px(side), value).toBeGreaterThanOrEqual(reach)
    }
  })
})
