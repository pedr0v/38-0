// @vitest-environment jsdom
// The goal of the record card of the trophy room ("o sonho: 38–0") reads at WCAG 4.5:1 or more in
// both themes, whatever the length of the streak. It stands on the card, not on the progress bar:
// the bar is empty, green in two shades or both, and no single colour reads on all of them.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setLang } from '../src/i18n'
import type { RecordEntry } from '../src/records'
import { Trophies } from '../src/screens/Trophies'
import { contrastRatio, createCssResolver, hex, over, type Rgba } from './css-computed'

const styles = [readFileSync(join(process.cwd(), 'src/index.css'), 'utf8')]

const campaign = (streak: number): RecordEntry => ({
  kind: 'single', teamName: 'QA', mode: 'roundRobin', league: 'english', w: streak, d: 0, l: 38 - streak,
  outcome: streak === 38 ? 'PERFEITO' : 'VICE', date: '2026-07-16', games: 38, streak,
})

beforeEach(() => setLang('pt'))
afterEach(() => {
  cleanup()
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

describe.each([['empty', 0, '0%'], ['partial', 30, '79%'], ['full', 38, '100%']])('the goal above the %s record bar', (_name, streak, filled) => {
  it.each(['light', 'dark'].flatMap((theme) => [390, 1440].map((width) => [theme, width] as const)))('reads in the %s theme at %i px', (theme, width) => {
    localStorage.setItem('38-0:campanhas', JSON.stringify([campaign(streak)]))
    document.documentElement.dataset.theme = theme
    const { container } = render(<Trophies onBack={() => {}} />)
    const goal = container.querySelector('.marquee-goal')!
    const bar = container.querySelector('.marquee-bar')!
    expect(goal.textContent).toBe('o sonho: 38–0')
    expect(container.querySelector<HTMLElement>('.marquee-fill')!.style.width).toBe(filled)
    expect(bar.contains(goal)).toBe(false)

    const css = createCssResolver(styles, { width, height: 900 })
    // A blend or a filter would paint another colour than the one read below.
    for (const property of ['mix-blend-mode', 'filter', 'opacity', 'position']) expect(css.winners(goal).get(property), property).toBeUndefined()
    let behind: Rgba = { r: 255, g: 255, b: 255, a: 1 }
    const boxes: Element[] = []
    for (let node: Element | null = goal; node; node = node.parentElement) boxes.unshift(node)
    for (const box of boxes) behind = over(css.background(box).color, behind)
    const seen = over(css.textColor(goal), behind)
    expect(contrastRatio(seen, behind), `${hex(seen)} on ${hex(behind)}`).toBeGreaterThanOrEqual(4.5)
  })
})
