// @vitest-environment jsdom
// The app shell and the Passport tab draw the app's keyboard ring, in a color each surface can show.
//
// Their rings were `var(--blue)`, which held 1.3:1 on the yellow "Skip to content" link by night and
// 2.1:1 on the dark season card by day. They now read `--focus-ring`, and the surfaces where that
// green also falls short (the yellow link, the pressed segment, the season card, the Weekend League
// card) take a color of their own.
// jsdom has no :focus-visible, so this runs the cascade of the rules on the markup of each surface;
// the pixels are in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio, createCssResolver, specificity } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const SHELL = [
  'src/components/appShell/AppKit.css',
  'src/components/appShell/AppShell.css',
  'src/components/appShell/ProfileHubPhone.css',
  'src/screens/PassportApp.css',
]
const SHEETS = ['src/index.css', ...SHELL, 'src/screens/MultiplayerLobbyDesk.css'].map(read)
const RULES = SHEETS.flatMap((sheet) => parseRules(sheet)).filter((rule) => !rule.media && !rule.selector.startsWith('@'))
// The resolver reads neither @supports nor a height query, and no color of these surfaces is in one.
const PLAIN = RULES.map(({ selector, body }) => `${selector} { ${body} }`).join('\n')

/** The color and the offset of the ring of a focused element, as a browser cascades them. */
function ringOf(element: Element): { color?: string; offset?: string } {
  const won: Record<string, { value: string; rank: number[] }> = {}
  for (const rule of RULES) for (const selector of selectorsOf(rule.selector)) {
    if (!selector.includes(':focus-visible') || /::|:not\(:focus|:has\(/.test(selector)) continue
    if (!element.matches(selector.replace(/:focus-visible/g, ''))) continue
    const rank = specificity(selector)
    for (const { property, value } of declarations(rule.body)) {
      const name = property === 'outline' ? 'outline-color' : property
      const color = property === 'outline' ? value.split(/\s+/).slice(2).join(' ') : value
      const diff = won[name] ? rank[0] - won[name].rank[0] || rank[1] - won[name].rank[1] || rank[2] - won[name].rank[2] : 0
      if (diff >= 0) won[name] = { value: color, rank }
    }
  }
  return { color: won['outline-color']?.value, offset: won['outline-offset']?.value }
}

// `data-on` is the box the ring is drawn on: the element itself for a ring inside its edge.
const MARKUP = `
  <div class="app app-shell-rail">
    <nav class="app-rail">
      <button data-ring="skip link" data-on class="app-rail-skip"></button>
      <a data-ring="current tab of the rail" data-on class="app-rail-item" aria-current="page"></a>
      <button data-ring="account" data-on class="app-rail-account"></button>
    </nav>
    <div class="app-card" data-on><button data-ring="kit button" class="app-btn"></button></div>
    <div class="app-seg" data-on><button data-ring="segment" role="tab" aria-selected="true"></button></div>
    <div class="app-group" data-on>
      <button data-ring="row" class="app-row is-link"></button>
      <button data-ring="switch" class="perfil-switch"></button>
      <span class="perfil-miniseg">
        <button data-ring="pressed option" data-on aria-pressed="true"></button>
        <button data-ring="option" aria-pressed="false"></button>
      </span>
    </div>
    <section class="pass-card is-guest" data-on>
      <button data-ring="passport sign in" class="app-btn pass-card-signin"></button>
      <button data-ring="passport info" class="pass-card-info"></button>
      <button data-ring="passport step" class="pass-card-step"></button>
    </section>
    <section class="app-card multi-desk-card is-weekend" data-on><button data-ring="weekend league" class="app-btn"></button></section>
    <section class="app-card multi-desk-card is-weekend is-black" data-on><button data-ring="weekend league black" class="app-btn"></button></section>
  </div>`

const OWN_COLOR = ['skip link', 'pressed option', 'passport sign in', 'passport info', 'passport step', 'weekend league', 'weekend league black']

function mount(theme: 'light' | 'dark') {
  document.documentElement.dataset.theme = theme
  document.documentElement.className = 'app-shell app-shell-rail'
  document.body.innerHTML = MARKUP
  return [...document.querySelectorAll<HTMLElement>('[data-ring]')]
}

afterEach(() => {
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('class')
  delete document.documentElement.dataset.theme
})

describe('the rings of the app shell and of the Passport tab', () => {
  it.each(['light', 'dark'] as const)('hold 3:1 on the surface they are drawn on (%s)', (theme) => {
    const rings = mount(theme)
    // A child of each element takes the ring as its text color, so var() and currentColor resolve there.
    const probes = rings.map((element, index) => {
      const { color } = ringOf(element)
      element.append(Object.assign(document.createElement('i'), { className: `probe-${index}` }))
      return `.probe-${index} { color: ${color === 'currentColor' ? 'inherit' : color}; }`
    })
    const css = createCssResolver([PLAIN, probes.join('\n')], { width: 1366 })
    for (const element of rings) {
      const surface = css.background(element.closest('[data-on]')!).color
      expect(contrastRatio(css.color(element.lastElementChild!), surface), element.dataset.ring).toBeGreaterThanOrEqual(3)
    }
  })

  it('read the token, except where the surface cannot show it', () => {
    for (const element of mount('light')) {
      const name = element.dataset.ring!
      if (OWN_COLOR.includes(name)) expect(ringOf(element).color, name).not.toBe('var(--focus-ring)')
      else expect(ringOf(element).color, name).toBe('var(--focus-ring)')
    }
  })

  it('stand clear of the border where the fill is what shows them', () => {
    const rings = Object.fromEntries(mount('light').map((element) => [element.dataset.ring, ringOf(element).offset]))
    // A 3px ring 7px inside the edge leaves the 2px border and 2px of yellow around it.
    expect(rings['skip link']).toBe('-7px')
    expect(rings['pressed option']).toBe('-6px')
  })

  it('are never blue again in the files of the shell', () => {
    const blue = SHELL.flatMap((path) => parseRules(read(path))
      .filter((rule) => declarations(rule.body).some(({ property, value }) => property.startsWith('outline') && value.includes('--blue')))
      .map((rule) => `${path}: ${rule.selector}`))
    expect(blue).toEqual([])
  })
})
