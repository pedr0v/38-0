// @vitest-environment jsdom
// The text on the yellow surfaces reads at WCAG 4.5:1 or more in both themes, with the stylesheets
// of the app. The yellow is the same in both themes and `--ink` turns cream in the dark one.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio, createCssResolver, hex, over, type Rgba } from './css-computed'

const FILES = [
  'src/index.css',
  'src/components/MultiplayerLobbyFrame.css',
  'src/components/WeekendLeague.css',
  'src/screens/MultiplayerLobby.css',
  'src/components/DraftAlbum.css',
  'src/screens/CareerHub.css',
  'src/screens/FreeDraft.css',
]
// jsdom never matches :hover, so a class of the same specificity stands for it. `(hover:hover)` stays.
const styles = FILES.map((file) => readFileSync(join(process.cwd(), file), 'utf8').replace(/(?<!\(hover):hover\b/g, '.is-hovered'))

const INK = '#221c13'
const SOFT_INK = '#4d4435'
const record = (inner: string) => `<div class="trophy-marquee is-perfect">${inner}</div>`
const title = (inner: string) => `<div class="season-retro-card is-title">${inner}</div>`
const plans = (inner: string) => `<div class="lifetime-band"><div class="lifetime-band-plans"><button class="lifetime-band-plan"></button><button class="lifetime-band-plan">${inner}</button></div></div>`

// The text under test carries data-text. The colour is the one of the light theme.
const PLACES: Record<string, [markup: string, light: string]> = {
  'record label': [record('<div class="marquee-label" data-text>Recorde</div>'), INK],
  'record wins': [record('<div class="marquee-score"><span class="big" data-text>38</span></div>'), '#0e4f27'],
  'record dash': [record('<div class="marquee-score"><span class="dash" data-text>–0</span></div>'), '#7a2408'],
  'record note': [record('<div class="marquee-note" data-text>Perfeito</div>'), INK],
  'title competition': [title('<span class="retro-comp" data-text>Premier League</span>'), SOFT_INK],
  'title result': [title('<strong data-text>Campeão</strong>'), INK],
  'title line': [title('<span class="retro-line" data-text>28-4-6</span>'), SOFT_INK],
  'competition picker': ['<details class="competition-picker"><summary data-text>Premier League</summary></details>', INK],
  'career club mark': ['<span class="career-club-mark" data-text>QA</span>', INK],
  'waiting room timer': ['<span class="ready-timer" data-text>0:39</span>', INK],
  'draft timer': ['<span class="draft-timer" data-text>2:09</span>', INK],
  'draft timer above the album': ['<div class="multiplayer-draft"><span class="draft-timer" data-text>2:09</span></div>', INK],
  'member champion chip': ['<span class="member-victory-chip" data-text>campeão membro</span>', INK],
  'perfect campaign stamp': ['<span class="mini-stamp stamp-perfect" data-text>PERFEITO</span>', INK],
  'hovered close button of the final paper': ['<button class="close-paper is-hovered" data-text>voltar</button>', INK],
  'hovered chat actions': ['<button class="chat-player-actions is-hovered" data-text>⋯</button>', INK],
  'complete passport': ['<p class="multiplayer-profile-passport-complete" data-text>PASSAPORTE COMPLETO</p>', '#7c5200'],
  'Arena notice kicker': ['<section class="mpl-arena-notice"><p class="mpl-kicker" data-text>Arena</p></section>', '#7a2408'],
  'empty active slot': ['<div class="free-draft"><button class="fd-slot is-active"><span class="fd-slot-name" data-text>vazio</span></button></div>', '#1a160e'],
  'last lifetime plan': [plans('<small data-text>restam 10</small>'), SOFT_INK],
  'friend counter': ['<div class="friends-section-head"><span data-text>1</span></div>', INK],
}

function render(theme: string, width: number, markup: string) {
  document.documentElement.dataset.theme = theme
  document.body.innerHTML = `<main style="background-color: var(--paper-card)">${markup}</main>`
  const css = createCssResolver(styles, { width, height: 900 })
  const target = document.querySelector('[data-text]')!
  let behind: Rgba = { r: 255, g: 255, b: 255, a: 1 }
  const boxes: Element[] = []
  for (let node: Element | null = target; node; node = node.parentElement) boxes.unshift(node)
  for (const box of boxes) behind = over(css.background(box).color, behind)
  const text = css.textColor(target)
  const opacity = Number(css.winners(target).get('opacity')?.value ?? 1)
  return { text, seen: over({ ...text, a: text.a * opacity }, behind), behind }
}

afterEach(() => {
  document.body.innerHTML = ''
  delete document.documentElement.dataset.theme
})

describe.each([390, 1440])('text on yellow at %i px', (width) => {
  it.each(Object.entries(PLACES))('%s', (_name, [markup, light]) => {
    for (const theme of ['light', 'dark']) {
      const { seen, behind } = render(theme, width, markup)
      expect(contrastRatio(seen, behind), `${theme}: ${hex(seen)} on ${hex(behind)}`).toBeGreaterThanOrEqual(4.5)
    }
    expect(hex(render('light', width, markup).text)).toBe(light)
  })

  it.each(['light', 'dark'])('reads the empty inactive slot, apart from the active one, in the %s theme', (theme) => {
    const slot = (state: string) => `<div class="free-draft"><button class="fd-slot${state}"><span class="fd-slot-name" data-text>vazio</span></button></div>`
    const inactive = render(theme, width, slot(''))
    const active = render(theme, width, slot(' is-active'))
    expect(contrastRatio(inactive.seen, inactive.behind), `${hex(inactive.seen)} on ${hex(inactive.behind)}`).toBeGreaterThanOrEqual(4.5)
    expect(hex(active.behind)).toBe('#f0b313')
    expect(hex(inactive.behind)).toBe(theme === 'light' ? '#faf3e3' : '#221e15')
  })

  it('leaves the kicker of the weekend league card, on blue, as it was', () => {
    const card = '<div class="weekend-league"><section class="mpl-arena-notice weekend-league-card"><p class="mpl-kicker" data-text>Liga</p></section></div>'
    for (const theme of ['light', 'dark']) expect(hex(render(theme, width, card).text)).toBe('#d5e5ff')
  })
})
