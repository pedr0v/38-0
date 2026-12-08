// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { contrastRatio, createCssResolver } from './css-computed'

const styles = ['../src/index.css', '../src/components/MatchPitch3D.css', '../src/components/MatchPitchMode.css']
  .map(path => readFileSync(new URL(path, import.meta.url), 'utf8'))

afterEach(() => {
  delete document.documentElement.dataset.theme
  document.body.replaceChildren()
})

it.each(['light', 'dark'])('keeps 3D match controls and match notices readable in %s mode', theme => {
  document.documentElement.dataset.theme = theme
  document.body.innerHTML = `
    <div class="match-pitch-viewer">
      <div class="match-pitch-3d-toggle">
        <button class="btn ghost mini">Replay</button>
      </div>
      <section class="match-pitch-3d">
        <button class="match-pitch-cam-btn">TV Cam</button>
        <span class="match-pitch-3d-badge is-3d">3D</span>
        <span class="match-pitch-3d-replay-badge">REPLAY</span>
        <span class="match-pitch-3d-goal">Goal</span>
        <span class="match-pitch-3d-card is-yellow">Yellow card</span>
        <span class="match-pitch-3d-card is-red">Red card</span>
        <span class="match-pitch-3d-card is-offside">Offside</span>
        <span class="match-pitch-3d-card is-penalty">Penalty</span>
      </section>
    </div>`
  const css = createCssResolver(styles, { width: 390 })
  const labels = document.querySelectorAll('.match-pitch-viewer button, .match-pitch-viewer span')
  for (const label of labels) {
    const ownBackground = css.background(label).color
    const pitch = label.closest('.match-pitch-3d')
    const background = ownBackground.a === 0 && pitch ? css.background(pitch).color : ownBackground
    expect(background.a, label.textContent).toBe(1)
    expect(contrastRatio(css.textColor(label), background), label.textContent).toBeGreaterThanOrEqual(4.5)
  }
})

it.each([
  ['radio and 3D', '<div class="match-pitch-mode-group"><button class="btn mini">Radio or 3D</button></div>'],
  ['replay', '<div class="match-pitch-3d-toggle"><button class="btn mini">Replay</button></div>'],
  ['camera and HUD', '<button class="match-pitch-cam-btn">Camera or HUD</button>'],
])('sets a visible keyboard outline for %s', (_, markup) => {
  document.body.innerHTML = `<div class="match-pitch-viewer">${markup}</div>`
  const button = document.querySelector('button')!
  button.focus()
  expect(button.matches(':focus-visible')).toBe(true)
  const css = createCssResolver(styles, { width: 390 })
  expect(css.winners(button).get('outline')?.value).toBe('2px solid var(--ink)')
  expect(css.winners(button).get('outline-offset')?.value).toBe('2px')
})
