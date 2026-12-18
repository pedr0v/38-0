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
import { declarations, declared, parseRules, selectorsOf } from './css-rules'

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
// The notification center drew no ring at all: WebKit's default blue held about 2:1 on its paper.
const SURFACES = ['src/components/OverlaySheet.css', 'src/screens/MultiplayerLobby.css', 'src/components/SlotSwap.css', 'src/components/NotificationCenter.css']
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
  </div></div>
  <div class="overlay-sheet"><div class="overlay-sheet-panel notification-center" data-on>
    <header class="notification-head"><div></div><button data-ring="close of the notifications"></button></header>
    <section>
      <button data-ring="notification sign in" class="btn"></button>
      <article><div class="notification-actions">
        <button data-ring="accept a request" class="btn mini green"></button>
        <button data-ring="decline a request" class="btn mini ghost"></button>
      </div></article>
      <article class="is-unread"><button data-ring="open a notice" class="btn mini"></button></article>
    </section>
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

  it('are never blue again in these files', () => {
    const blue = SHELL.flatMap((path) => parseRules(read(path))
      .filter((rule) => declarations(rule.body).some(({ property, value }) => property.startsWith('outline') && value.includes('--blue')))
      .map((rule) => `${path}: ${rule.selector}`))
    expect(blue).toEqual([])
  })
})

it('clips only the page name beside Home and leaves room for filter chip outlines', () => {
  const rule = (path: string, selector: string) => {
    const block = parseRules(read(path)).find((r) => !r.media && r.selector === selector)
    if (!block) throw new Error('Missing rule: ' + selector)
    return declared(block)
  }
  const header = 'src/components/SiteHeader.css'
  expect(rule(header, '.site-header-crumb').overflow).toBeUndefined()
  expect(rule(header, '.site-header-crumb > span:last-child').overflow).toBe('hidden')
  const kit = 'src/components/appShell/AppKit.css'
  expect(parseFloat(rule(kit, '.app-chips').padding)).toBeGreaterThanOrEqual(5)
  expect(rule(kit, '.app-chips:has(.app-chip:focus-visible)')['scroll-snap-type']).toBe('none')
})

it('keeps a control that Tab reaches above the fixed tab bar', () => {
  // Chromium, Firefox and WebKit left the first Play filter under the bar at 390 × 844: it was
  // inside the viewport, so Tab did not scroll. The scrollport now ends above the bar.
  const shell = parseRules(read('src/components/appShell/AppShell.css'))
  const page = shell.find((r) => !r.media && r.selector === 'html:has(.app.has-app-tabbar)')
  if (!page) throw new Error('Missing rule: html:has(.app.has-app-tabbar)')
  const padding = declared(page)['scroll-padding-bottom']
  expect(padding).toContain('var(--shell-tabbar-h)')
  expect(padding).toContain('env(safe-area-inset-bottom')
  // A ring reaches 5px past the control: leave that and 5px more.
  expect(Number(/(\d+)px\)\s*$/.exec(padding)?.[1])).toBeGreaterThanOrEqual(10)
  // The club editor keeps its save bar's taller padding over the tab bar's.
  const club = parseRules(read('src/components/ClubCustomizer.css')).filter((r) => !r.media && /^html:has\(\.app\.has-app-tabbar \.club-savebar\)$/.test(r.selector))
  expect(club.length).toBeGreaterThan(0)
  const [a, b] = [specificity(club[0].selector), specificity(page.selector)]
  expect(a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).toBeGreaterThan(0)
})

it('keeps a control that Shift+Tab reaches clear of the fixed header, with and without the offline bar', () => {
  // Going back with Shift+Tab, the top 5px of a control's ring sat under the fixed header: the
  // scrollport began right at the header's edge. It now begins a ring and 5px more below it.
  const tops = [
    { file: 'src/components/appShell/AppShell.css', selector: 'html.app-shell', covers: ['var(--shell-header-h)'] },
    { file: 'src/components/appShell/AppOfflineBar.css', selector: 'html.app-shell:has(.app-offline-bar)', covers: ['var(--shell-header-h)', 'var(--shell-offline-h)'] },
  ]
  const club = parseRules(read('src/components/ClubCustomizer.css'))
  for (const { file, selector, covers } of tops) {
    const page = parseRules(read(file)).find((r) => !r.media && r.selector === selector && 'scroll-padding-top' in declared(r))
    if (!page) throw new Error(`Missing rule: ${selector} { scroll-padding-top }`)
    const padding = declared(page)['scroll-padding-top']
    expect(padding).toContain('env(safe-area-inset-top')
    for (const cover of covers) expect(padding).toContain(cover)
    // A ring reaches 5px past the control: leave that and 5px more.
    expect(Number(/(\d+)px\)\s*$/.exec(padding)?.[1]), selector).toBeGreaterThanOrEqual(10)
    // The club editor's stuck tabs keep their taller padding over the header's.
    const tabs = club.filter((r) => r.selector === `${selector}:has(.club-section-tabs)`)
    expect(tabs.length, selector).toBeGreaterThan(0)
    const [a, b] = [specificity(tabs[0].selector), specificity(page.selector)]
    expect(a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).toBeGreaterThan(0)
  }
})
