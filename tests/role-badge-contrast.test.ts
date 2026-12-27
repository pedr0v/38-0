// @vitest-environment jsdom
// The letters of the ADMIN and HOST badges read at WCAG 4.5:1 or more in both themes, wherever a
// screen draws them, with the stylesheets of the app.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio, createCssResolver, hex } from './css-computed'

const styles = [
  'src/index.css',
  'src/screens/MultiplayerLobby.css',
  'src/screens/GameEditorial.css',
  'src/screens/MultiplayerShell.css',
  'src/screens/MultiplayerRail.css',
].map((file) => readFileSync(join(process.cwd(), file), 'utf8'))

const ADMIN = '<span class="admin-badge" data-badge>ADMIN</span>'
const HOST = '<span class="host-badge" data-badge>HOST</span>'
const label = (badge: string) => `<span class="team-name-label is-admin"><span class="team-name-copy">Ana</span>${badge}</span>`
const seat = (state: string, badge: string) => `<div class="room-edition"><div class="player-seat ${state}"><span class="team-name-label seat-name-label"><span class="seat-badge-row">${badge}</span></span></div></div>`
const PATRON_SEAT = 'is-patron-frame has-equipped-frame'

const PLACES: Record<string, string> = {
  'ADMIN beside a name': label(ADMIN),
  'ADMIN beside a large name': `<span class="large-display-name is-admin"><span class="large-display-name-line">${ADMIN.replace('admin-badge', 'admin-badge large-display-badge')}</span></span>`,
  'ADMIN in the standings of a room': `<div class="multiplayer-room-side"><div class="multiplayer-standings-box">${label(ADMIN)}</div></div>`,
  'ADMIN on a room seat': seat('', ADMIN),
  'HOST on a room seat': seat('', HOST),
  'ADMIN on a seat with a Patrono frame': seat(PATRON_SEAT, ADMIN),
  'HOST on a seat with a Patrono frame': seat(PATRON_SEAT, HOST),
}

function colours(theme: string, width: number, markup: string) {
  document.documentElement.dataset.theme = theme
  document.body.innerHTML = markup
  const css = createCssResolver(styles, { width, height: 900 })
  const badge = document.querySelector('[data-badge]')!
  return { text: css.textColor(badge), fill: css.background(badge).color }
}

afterEach(() => {
  document.body.innerHTML = ''
  delete document.documentElement.dataset.theme
})

describe.each([390, 1440])('role badges at %i px', (width) => {
  it.each(Object.entries(PLACES))('%s', (_name, markup) => {
    for (const theme of ['light', 'dark']) {
      const { text, fill } = colours(theme, width, markup)
      expect(fill.a).toBe(1)
      expect(contrastRatio(text, fill), `${theme}: ${hex(text)} on ${hex(fill)}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('keeps the colours of the light theme', () => {
    const light = (markup: string) => Object.values(colours('light', width, markup)).map(hex)
    expect(light(seat('', ADMIN))).toEqual(['#faf3e3', '#bd3327'])
    expect(light(seat('', HOST))).toEqual(['#f1e7d3', '#19713a'])
  })
})
