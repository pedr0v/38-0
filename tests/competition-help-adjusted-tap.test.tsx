// @vitest-environment jsdom
import './dom-setup'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { RankingExplainer } from '../src/components/RankingExplainer'

// Chromium's touch adjustment moves a finger on the top of the first paragraph of the open help to
// the summary 14px above it: the pointerdown and the click both target the summary, and only the
// pointerdown keeps the finger's real coordinates. The help of the room sheet stays open then.
const PARAGRAPH_TOP = 50

function openHelp(sheet: boolean) {
  const { container } = render(createElement('div', { className: sheet ? 'mpl-sheet' : undefined },
    createElement('div', { className: 'mpl-explainer' }, createElement(RankingExplainer, { variant: 'multiplayer-competition' }))))
  const details = container.querySelector('details') as HTMLDetailsElement
  const summary = details.querySelector('summary')!
  const paragraph = details.querySelector('summary + p')!
  paragraph.getBoundingClientRect = () => ({ top: PARAGRAPH_TOP, bottom: PARAGRAPH_TOP + 40, left: 16, right: 344, x: 16, y: PARAGRAPH_TOP, width: 328, height: 40, toJSON: () => ({}) })
  fireEvent.click(summary)
  expect(details.open).toBe(true)
  return { details, summary }
}

/** A tap the browser adjusted to the summary: the press says where the finger was. */
function adjustedTap(summary: Element, clientY: number, pointerType = 'touch') {
  fireEvent.pointerDown(summary, { pointerType, clientY, clientX: 60 })
  fireEvent.click(summary, { detail: 1, clientY: 30, clientX: 60 })
}

afterEach(cleanup)

describe('the competition help of the room sheet and an adjusted tap', () => {
  it.each([1, 4, 8])('stays open on a touch %ipx into the first paragraph', (dy) => {
    const { details, summary } = openHelp(true)
    adjustedTap(summary, PARAGRAPH_TOP + dy)
    expect(details.open).toBe(true)
  })

  it('still closes on a touch on the summary, and opens again', () => {
    const { details, summary } = openHelp(true)
    adjustedTap(summary, 30)
    expect(details.open).toBe(false)
    adjustedTap(summary, 30)
    expect(details.open).toBe(true)
  })

  it('still closes after a press in the paragraph that did not end on the summary', () => {
    const { details, summary } = openHelp(true)
    const paragraph = details.querySelector('summary + p')!
    fireEvent.pointerDown(paragraph, { pointerType: 'touch', clientY: PARAGRAPH_TOP + 20 })
    fireEvent.click(paragraph, { detail: 1 })
    fireEvent.click(summary)
    expect(details.open).toBe(false)
  })

  it('toggles from the keyboard as before (a click with no press)', () => {
    const { details, summary } = openHelp(true)
    fireEvent.click(summary, { detail: 0 })
    expect(details.open).toBe(false)
  })

  it.each([
    ['a pointercancel', true],
    ['no pointercancel', false],
  ])('toggles from the keyboard after a touch in the paragraph that scrolled (%s)', (_label, cancel) => {
    const { details, summary } = openHelp(true)
    fireEvent.pointerDown(summary, { pointerType: 'touch', clientY: PARAGRAPH_TOP + 4, clientX: 60 })
    if (cancel) fireEvent.pointerCancel(summary, { pointerType: 'touch' })
    fireEvent.click(summary, { detail: 0 })
    expect(details.open).toBe(false)
  })

  it('leaves a mouse and the helps outside the room sheet as they were', () => {
    const mouse = openHelp(true)
    adjustedTap(mouse.summary, PARAGRAPH_TOP + 1, 'mouse')
    expect(mouse.details.open).toBe(false)
    cleanup()
    const home = openHelp(false)
    adjustedTap(home.summary, PARAGRAPH_TOP + 1)
    expect(home.details.open).toBe(false)
  })
})
