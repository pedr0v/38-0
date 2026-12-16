// @vitest-environment jsdom
// Every control of the account drawer draws one keyboard ring, of at least 3:1 against the paint
// behind it, in both themes.
//
// The close button, the frames button, the profile's save, ASSINAR, the actions, the career link,
// the sign-in's send and confirm, the plan buttons, the member line and the referral field drew a
// yellow ring: 1.7:1 on the paper of the light theme. The sign-in's Apple and Google buttons, its
// anti-robot retry, influencer code, Terms and Privacy links and way back, the foot's sign out and
// delete, the legal document's close button and frame, the annual offer's dismiss, the store's
// legal links and price retry and the gift's button drew the browser's own. They all share the dark
// green ring of the payment buttons and the plan links (index.css). Where a control sits on another
// paint the ring changes only its color: yellow on the green player card, the dark text on the
// yellow offer card and member line. The member line and the foot's links sit against the panel's
// clipping bottom edge, so their ring is drawn inside the box. The e-mail and code fields had only a
// pale green halo (1.2:1 to 1.6:1) and the gift's fields the browser's own ring. The row of the
// e-mail draws the ring of its field. No browser matches :focus-visible on an iframe, so a class
// draws the ring of the legal document. jsdom has no :focus-visible nor layout, so this runs the
// cascade of the :focus-visible rules on a drawer built like AccountModal's and resolves the colors
// with the theme tokens; the pixels are in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio, createCssResolver, specificity } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const INDEX = read('src/index.css')
const SHEET = read('src/components/OverlaySheet.css')
const ACCOUNT = read('src/components/AccountModal.css')
const ANNUAL = read('src/components/AnnualSwitchOffer.css')
const DISCLOSURE = read('src/components/SubscriptionDisclosure.css')
// index.css loads first (main.tsx), then the stylesheets of the drawer and of the parts it renders.
const rulesOf = (sources: string[]) => sources.flatMap((source) => parseRules(source)).filter((rule) => !rule.keyframes)
const ALL = rulesOf([INDEX, ACCOUNT, ANNUAL, DISCLOSURE])
/** The same rules with the drawer's stylesheets loaded before index.css: a ring exception that
 * holds only by load order loses here. */
const REVERSED = rulesOf([ACCOUNT, ANNUAL, DISCLOSURE, INDEX])

const FOCUS = ':focus-visible'
/** The class of a legal document that a Tab reached (AccountLegalPanel.tsx). */
const TABBED = '.is-tabbed'
/** The frame of the e-mail field while the field has the focus. */
const EMAIL_ROW = `.account-drawer .account-email-row:has(input${FOCUS})`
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
  '.account-drawer .account-email-field input',
  '.account-drawer .account-code-step input.account-code',
  '.account-drawer .btn.account-social',
  '.account-drawer .account-captcha-notice .btn',
  '.account-drawer .link-btn.account-referral-toggle',
  '.account-drawer .account-auth-terms a',
  '.account-drawer .link-btn.account-back',
  '.account-drawer .link-btn.account-foot-signout',
  '.account-drawer .link-btn.account-foot-delete',
  '.account-drawer .account-x',
  '.account-drawer .annual-switch-offer-dismiss',
  '.account-drawer .subscription-disclosure a',
  '.account-drawer .subscription-disclosure .link-btn',
  '.account-drawer .gift-form-field input',
  '.account-drawer .gift-form-field textarea',
  '.account-drawer .gift-form-cta',
].map((control) => `${control}${FOCUS}`).concat(`.account-drawer .account-legal-frame${TABBED}`)

const px = (text: string) => {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(text)
  if (!match) throw new Error(`Expected a px length, got ${text}`)
  return Number(match[1])
}

/** The ring of a control: the winning outline color, width and offset of the :focus-visible rules
 * that match it, as a browser cascades them. Only rules outside a media query style the ring. */
function ringOf(control: Element, rules = ALL) {
  const won = new Map<string, { value: string; specificity: number[]; order: number }>()
  rules.forEach((rule, order) => {
    for (const selector of selectorsOf(rule.selector)) {
      if (!(selector.includes(FOCUS) || selector.endsWith(TABBED)) || !control.matches(selector.replaceAll(FOCUS, ''))) continue
      expect(rule.media, selector).toBeNull()
      const own = specificity(selector)
      const set = (property: string, value: string) => {
        const current = won.get(property)
        const diff = current ? own[0] - current.specificity[0] || own[1] - current.specificity[1] || own[2] - current.specificity[2] : 1
        if (diff > 0 || (diff === 0 && order >= current!.order)) won.set(property, { value, specificity: own, order })
      }
      for (const { property, value } of declarations(rule.body)) {
        if (property === 'outline') {
          const [width, style, ...color] = value === 'none' ? ['0px', 'none', 'currentcolor'] : value.split(/\s+/)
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

const control = (name: string, markup: string) => markup.replace(/^<(button|input|textarea|a|iframe|div) /, `<$1 data-control="${name}" `)
/** Elements that hold no child of their own: the probe of their ring sits beside them. */
const EMPTY = new Set(['INPUT', 'TEXTAREA', 'IFRAME'])

/** The drawer as AccountModal renders it, every state at once: head, player card, profile, plan with
 * the annual offer, offer with the store's price retry and legal links, career, actions with the
 * gift form, the sign-in's buttons, referral, e-mail with the anti-robot retry, Terms and code steps,
 * the store's legal links, the legal document over the panel, and both feet (signed in, member line). */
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
            <section class="annual-switch-offer"><div class="annual-switch-offer-actions">
              ${control('annual', '<button type="button" class="account-plan-button annual-switch-offer-cta">Annual</button>')}
              ${control('annual-dismiss', '<button type="button" class="link-btn annual-switch-offer-dismiss">Not now</button>')}
            </div></section>
          </section>
          <section class="account-offer">
            ${control('cta', '<button type="button" class="account-offer-cta">ASSINAR</button>')}
            <div class="subscription-disclosure" role="status">${control('offer-retry', '<button type="button" class="link-btn">Retry prices</button>')}</div>
            <div class="subscription-disclosure"><nav>${control('offer-eula', '<a href="#eula">EULA</a>')}</nav></div>
            <span class="account-offer-links">${control('offer-link', '<button type="button" class="link-btn account-plan-link">Restore</button>')}</span>
          </section>
          ${control('career', '<button type="button" class="account-career">Career</button>')}
          <div class="account-actions">${control('action', '<button type="button" class="account-action">Discord</button>')}</div>
          <div class="account-tier-extras"><section class="gift-form">
            <label class="gift-form-field"><span>Link</span>${control('gift-link', '<input type="text">')}</label>
            <label class="gift-form-field"><span>Note</span>${control('gift-note', '<textarea rows="2"></textarea>')}</label>
            ${control('gift', '<button type="button" class="btn btn-primary gift-form-cta">Gift</button>')}
          </section></div>
          <div class="account-socials">
            ${control('apple', '<button type="button" class="btn account-social account-social-apple">Apple</button>')}
            ${control('google', '<button type="button" class="btn account-social account-social-google">Google</button>')}
          </div>
          <div class="account-referral-entry"><label>Code</label>${control('referral', '<input type="text">')}</div>
          ${control('referral-toggle', '<button type="button" class="link-btn account-referral-toggle">Influencer code?</button>')}
          <section class="patron-gift"><div class="gift-form patron-gift-form">
            <label class="gift-form-field"><span>Link</span>${control('patron-link', '<input type="text">')}</label>
            <label class="gift-form-field"><span>Note</span>${control('patron-note', '<textarea rows="2"></textarea>')}</label>
          </div></section>
          <div class="account-email">${control('email', '<div class="account-email-row">')}
            <label class="account-email-field"><input type="email"></label>
            ${control('send', '<button type="button" class="account-send">Send code</button>')}
          </div>
          <div class="account-captcha-notice" role="status"><p>Retry</p>${control('captcha', '<button type="button" class="btn mini ghost">Try again</button>')}</div>
          </div>
          <p class="account-terms account-auth-terms">By continuing ${control('terms', '<a href="#terms">Terms</a>')} and ${control('privacy', '<a href="#privacy">Privacy</a>')}.</p>
          <div class="account-code-step">
            <label class="account-field"><span>Code</span>${control('code', '<input class="account-code" inputmode="numeric">')}</label>
            ${control('confirm', '<button type="button" class="account-confirm">Confirm</button>')}
            ${control('back', '<button type="button" class="link-btn account-back">Back</button>')}
          </div>
          <div class="subscription-disclosure"><nav>${control('eula', '<a href="#eula">EULA</a>')}</nav></div>
        </div>
      </div></div>
      <div class="overlay-sheet-footer"><div class="account-sheet-foot has-member-line">
        ${control('member', '<button type="button" class="account-member-line">Member</button>')}
      </div></div>
      <div class="overlay-sheet-footer"><div class="account-sheet-foot"><div class="account-sheet-foot-row">
        ${control('signout', '<button type="button" class="link-btn account-foot-signout">Sign out</button>')}
        ${control('delete', '<button type="button" class="link-btn account-foot-delete">Delete account</button>')}
      </div></div></div>
      <div class="account-legal-panel" role="region"><div class="account-legal-head"><h5>Terms</h5>
        ${control('legal-close', '<button type="button" class="account-x">×</button>')}
      </div>${control('legal-frame', '<iframe class="account-legal-frame is-tabbed" title="Terms" tabindex="0"></iframe>')}</div>
    </div>`
  return createCssResolver([INDEX, SHEET, ACCOUNT, ANNUAL, DISCLOSURE], { width: 360 })
}

/** The paints a ring crosses. Drawn outside the box, it lies on the nearest box that fills its
 * background; the send button fills the email row to its border, so its ring also passes the row
 * onto the paint behind it. Drawn inside the box, it lies on the control's own paint, or on the
 * paint showing through it. */
function paintsBehind(css: ReturnType<typeof createCssResolver>, element: Element, inside: boolean) {
  if (inside) {
    for (let box: Element | null = element; box; box = box.parentElement) {
      const { color } = css.background(box)
      if (color.a !== 0) return [color]
    }
    throw new Error('no background behind the control')
  }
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
    const whole = ALL.filter((rule) => rule !== shared[0] && rule.selector !== EMAIL_ROW && rule.selector.includes('.account-drawer')
      && declarations(rule.body).some(({ property, value }) => ['outline', 'outline-width', 'outline-style'].includes(property)
        && !['none', '0'].includes(value)))
    expect(whole.map((rule) => rule.selector)).toEqual([])
    // The frame of the e-mail field repeats the ring in a rule of its own: a browser that does not
    // know :has drops the whole rule it is in.
    expect(ALL.filter((rule) => rule.selector.includes(':has(') && selectorsOf(rule.selector).some((selector) => GROUP.includes(selector)))).toEqual([])
    const row = ALL.filter((rule) => rule.selector === EMAIL_ROW)
    expect(row).toHaveLength(1)
    expect(declarations(row[0].body)).toEqual(declarations(shared[0].body))
  })

  it('draws one ring for the e-mail: around its row, or inside the field where :has is unknown', () => {
    mount('light')
    const input = document.querySelector('.account-email-field input') as Element
    for (const rules of [ALL, REVERSED]) {
      expect(ringOf(input, rules).style).toBe('none')
      const old = ringOf(input, rules.filter((rule) => !rule.selector.includes(':has(')))
      expect(old).toEqual({ color: 'var(--green-dark)', width: '3px', style: 'solid', offset: '-3px' })
    }
  })

  it('leaves no pale halo under the ring of the e-mail, code and gift fields', () => {
    mount('light')
    for (const field of document.querySelectorAll('.account-email-field input, .account-code, .gift-form-field input, .gift-form-field textarea')) {
      for (const rules of [ALL, REVERSED]) {
        // The winning box-shadow of the rules that match the focused field, or the boxes around it.
        for (let box: Element | null = field; box && !box.matches('.account-sheet-body'); box = box.parentElement) {
          let won = { value: 'none', specificity: [0, 0, 0] }
          for (const rule of rules) for (const selector of selectorsOf(rule.selector)) {
            if (!/:focus(-within|-visible)?$/.test(selector) || !box.matches(selector.replace(/:focus(-within|-visible)?$/, ''))) continue
            const own = specificity(selector)
            const diff = own[0] - won.specificity[0] || own[1] - won.specificity[1] || own[2] - won.specificity[2]
            for (const { property, value } of declarations(rule.body)) if (property === 'box-shadow' && diff >= 0) won = { value, specificity: own }
          }
          expect(won.value, `${field.className || field.tagName} in ${box.className}`).toBe('none')
        }
      }
    }
  })

  it('keeps every ring of the drawer on :focus-visible or the class of a Tab, so a click or a tap on a button shows none', () => {
    const outlined = ALL.filter((rule) => rule.selector.includes('.account-drawer')
      && declarations(rule.body).some(({ property, value }) => property.startsWith('outline') && value !== 'none' && value !== '0'))
      .flatMap((rule) => selectorsOf(rule.selector))
      .filter((selector) => selector.includes('.account-drawer'))
    expect(outlined.length).toBeGreaterThan(GROUP.length)
    for (const selector of outlined) expect(selector, selector).toMatch(/(:focus-visible|:has\(input:focus-visible\)|\.is-tabbed)$/)
  })

  it.each(['light', 'dark'] as const)('draws every ring at 3:1 or more against the paint behind it in the %s theme', (theme) => {
    const css = mount(theme)
    const controls = [...document.querySelectorAll('[data-control]')]
    expect(controls).toHaveLength(40)
    const rows = controls.map((element) => {
      const ring = ringOf(element)
      expect(ring.width, (element as HTMLElement).dataset.control).toBe('3px')
      expect(ring.style, (element as HTMLElement).dataset.control).toBe('solid')
      // The probe turns the ring's tokens into a color where the control sits.
      const probe = document.createElement('span')
      probe.setAttribute('style', `color: ${ring.color}`)
      // An input or a frame holds no child: its probe sits beside it, under the same tokens.
      if (EMPTY.has(element.tagName)) element.parentElement!.append(probe)
      else element.append(probe)
      const paint = css.textColor(probe)
      const ratios = paintsBehind(css, element, px(ring.offset) < 0).map((behind) => contrastRatio(paint, behind))
      return { control: (element as HTMLElement).dataset.control, ratio: Math.min(...ratios) }
    })
    for (const { control: name, ratio } of rows) expect(ratio, `${name} ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(3)
  })

  it('keeps every exception to the ring by specificity, whatever order the stylesheets load in', () => {
    mount('light')
    const controls = [...document.querySelectorAll('[data-control]')]
    expect(controls).toHaveLength(40)
    // The exceptions: yellow on the player card, the dark text on the yellow cards, inside the box
    // on the foot.
    const rings = controls.map((element) => [(element as HTMLElement).dataset.control, ringOf(element)] as const)
    expect(rings.filter(([, ring]) => ring.color !== 'var(--green-dark)' || ring.offset !== '2px').map(([name]) => name))
      .toEqual(['frames', 'cta', 'offer-retry', 'offer-eula', 'offer-link', 'member', 'signout', 'delete'])
    for (const [name, ring] of rings) {
      expect(ringOf(document.querySelector(`[data-control="${name}"]`) as Element, REVERSED), name).toEqual(ring)
    }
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

  it.each([null, '@media (max-width: 640px)'])('keeps the ring of the foot\'s links inside the foot, which the panel\'s bottom edge clips (%s)', (media) => {
    mount('light')
    const foot = ALL.filter((rule) => rule.media === media && selectorsOf(rule.selector).includes('.account-drawer .account-sheet-foot'))
      .flatMap((rule) => declarations(rule.body)).filter(({ property }) => property === 'padding').at(-1)
    // Top and bottom, without the safe area: 4px on a computer, 2px on a phone.
    const [top, , bottom] = foot!.value.replace(/calc\((\d+px) \+ var\(--safe-bottom\)\)/, '$1').split(/\s+/)
    for (const name of ['signout', 'delete']) {
      const ring = ringOf(document.querySelector(`[data-control="${name}"]`) as Element)
      // How far the ring's outer edge reaches past the box: offset plus width, never below 0.
      const reach = Math.max(0, px(ring.offset) + px(ring.width!))
      expect(reach, name).toBeLessThanOrEqual(Math.min(px(top), px(bottom)))
      // An inset ring keeps clear of the text: the side padding holds the ring and 5px more.
      const sides = ALL.filter((rule) => rule.media === null && selectorsOf(rule.selector).includes(`.account-drawer .link-btn.account-foot-${name}`))
        .flatMap((rule) => declarations(rule.body)).filter(({ property }) => property === 'padding').at(-1)
      expect(px(sides!.value.split(/\s+/)[1]), name).toBeGreaterThanOrEqual(-px(ring.offset) + 5)
    }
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
