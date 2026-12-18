// @vitest-environment jsdom
// The app shell, its Passport, Play and Multiplayer tabs and the draft album draw the app's keyboard
// ring, in a color each surface can show.
//
// Their rings were `var(--blue)`, which held 1.3:1 on the yellow "Skip to content" link by night and
// 2.1:1 on the dark season card by day. They now read `--focus-ring`, and the surfaces where that
// green also falls short (the yellow link, the pressed segment, the season card, the Weekend League
// card, the green card of the Daily Challenge) take a color of their own.
// jsdom has no :focus-visible, so this runs the cascade of the rules on the markup of each surface;
// the pixels are in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type CssResolver, type Rgba, contrastRatio, createCssResolver, over, specificity } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const SHELL = [
  'src/components/appShell/AppKit.css',
  'src/components/appShell/AppShell.css',
  'src/components/appShell/ProfileHubPhone.css',
  'src/screens/PassportApp.css',
  'src/screens/HomeJogar.css',
  'src/screens/HomeJogarDesk.css',
  'src/screens/MultiplayerLobbyDesk.css',
  'src/screens/MultiplayerLobbyPhone.css',
  'src/screens/MultiplayerRail.css',
  'src/screens/MultiplayerShell.css',
  'src/components/DraftAlbum.css',
]
// The sheets, the cards of a new room and the marks of a swap are surfaces of the rings above.
const SURFACES = ['src/components/OverlaySheet.css', 'src/screens/MultiplayerLobby.css', 'src/components/SlotSwap.css']
// The Play tab renders inside the home (.home-1a), whose rings compete with the tab's own.
const SHEETS = ['src/index.css', 'src/components/MultiplayerLobbyFrame.css', 'src/screens/Home.css', ...SURFACES, ...SHELL].map(read)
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

/** The color a box shows: its own fill over the fills of the boxes behind it. */
function surfaceOf(css: CssResolver, box: Element): Rgba {
  const { color } = css.background(box)
  return color.a < 1 && box.parentElement ? over(color, surfaceOf(css, box.parentElement)) : color
}

// `data-on` is the box the ring is drawn on: the element itself for a ring inside its edge, the page
// (the body) when no box around the element has it.
const MARKUP = `
  <div class="app app-shell-on app-shell-rail">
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

    <div class="home-1a app-page jogar-page">
      <section class="jogar-hero is-desk" data-on><button data-ring="second attempt" class="jogar-hero-retry"></button></section>
      <div class="app-group" data-on><button data-ring="more of the daily" class="app-row is-link jogar-more-toggle"></button></div>
      <button data-ring="competition" class="jogar-comp-card" aria-pressed="false"></button>
      <button data-ring="picked competition" class="jogar-comp-card" aria-pressed="true"></button>
    </div>
    <button data-ring="lobby chat on a desktop" class="multi-desk-chat"></button>
    <div class="app-group" data-on><div class="app-row multi-mine-row">
      <button data-ring="my room" class="multi-mine-open"></button>
      <button data-ring="leave my room" class="multi-mine-leave"></button>
    </div></div>
    <div class="room-rail-edition"><button data-ring="room settings on a desktop" class="room-rail-settings"></button></div>
    <button data-ring="room settings" class="room-shell-settings"></button>
    <div class="room-chatbar" data-on><button data-ring="room chat bar" class="room-chatbar-button"></button></div>
    <div class="draft-screen"><div class="lineup-panel">
      <div data-ring="slot" data-on class="slot-row swap-slot is-swap-movable" role="button"></div>
      <div data-ring="picked slot" data-on class="slot-row swap-slot is-swap-movable is-swap-picked" role="button"></div>
      <div data-ring="target slot" data-on class="slot-row swap-slot is-swap-movable is-swap-target" role="button"></div>
      <div data-ring="target slot under the pointer" data-on class="slot-row swap-slot is-swap-movable is-swap-target is-swap-over" role="button"></div>
    </div></div>
  </div>
  <header class="app-header" data-on>
    <button data-ring="room code" class="app-header-chip room-header-code"></button>
    <button data-ring="lobby chat" class="app-header-icon multi-header-chat"></button>
  </header>
  <div class="overlay-sheet"><div class="overlay-sheet-panel" data-on>
    <form class="jogar-code-form"><input data-ring="room code field"></form>
    <div class="mpl-join-sheet">
      <form class="mpl-code mpl-join-code"><input data-ring="lobby code input"><button>Entrar</button></form>
    </div>
    <button data-ring="close of a room sheet" class="room-sheet-close"></button>
    <button data-ring="close of a lobby sheet" class="mpl-sheet-close"></button>
    <div class="mpl-comps is-desk-grid">
      <button data-ring="competition of a new room" class="mpl-comp"></button>
      <button data-ring="picked competition of a new room" class="mpl-comp active"></button>
    </div>
  </div></div>`

const OWN_COLOR = ['skip link', 'pressed option', 'passport sign in', 'passport info', 'passport step', 'weekend league', 'weekend league black', 'second attempt']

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

describe('the rings of the app shell, of its tabs and of the draft album', () => {
  it.each(['light', 'dark'] as const)('hold 3:1 on the surface they are drawn on (%s)', (theme) => {
    const rings = mount(theme)
    // A child of each element takes the ring as its text color, so var() and currentColor resolve there.
    const probes = rings.map((element, index) => {
      const { color } = ringOf(element)
      expect(color, element.dataset.ring).toBeTruthy()
      element.append(Object.assign(document.createElement('i'), { className: `probe-${index}` }))
      return `.probe-${index} { color: ${color === 'currentColor' ? 'inherit' : color}; }`
    })
    const css = createCssResolver([PLAIN, probes.join('\n')], { width: 1366 })
    for (const element of rings) {
      const surface = surfaceOf(css, element.closest('[data-on]') ?? document.body)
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

  // Both yellow and cream pass the contrast check. Check which color wins the cascade.
  it("use the cream text color for the second attempt", () => {
    const retry = mount('light').find((element) => element.dataset.ring === 'second attempt')!
    expect(retry.matches('.home-1a .jogar-hero button')).toBe(true)
    expect(ringOf(retry).color).toBe('var(--app-on-fill)')
  })

  it('stand clear of the border where the fill is what shows them', () => {
    const rings = Object.fromEntries(mount('light').map((element) => [element.dataset.ring, ringOf(element).offset]))
    // A 3px ring 7px inside the edge leaves the 2px border and 2px of yellow around it.
    expect(rings['skip link']).toBe('-7px')
    expect(rings['lobby code input']).toBe('-5px')
    expect(rings['pressed option']).toBe('-6px')
  })

  // The desktop rail opens the same sheet without html.app-shell.
  it.each(['app-shell', 'app-shell-rail'])('show the ring of the code field under html.%s alone', (shell) => {
    const input = mount('light').find((element) => element.dataset.ring === 'lobby code input')!
    document.documentElement.className = shell
    expect(ringOf(input)).toMatchObject({ color: 'var(--focus-ring)', offset: '-5px' })
  })

  it('are never blue again in these files', () => {
    const blue = SHELL.flatMap((path) => parseRules(read(path))
      .filter((rule) => declarations(rule.body).some(({ property, value }) => property.startsWith('outline') && value.includes('--blue')))
      .map((rule) => `${path}: ${rule.selector}`))
    expect(blue).toEqual([])
  })
})
