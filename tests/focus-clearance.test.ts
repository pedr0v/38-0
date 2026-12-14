// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { FOCUS_CLEARANCE_GAP, clearFocusedControl, installFocusClearance } from '../src/focusClearance'

// jsdom has no layout. The sheet below is laid out by hand: a scroll area 400px tall at y 100, a
// sticky head over its first 60px and a sticky foot over its last 60px, and a column of 44px
// buttons every 60px of content. elementFromPoint answers what that layout draws at a point.
const AREA_TOP = 100
const AREA_HEIGHT = 400
const HEAD = { top: AREA_TOP, bottom: AREA_TOP + 60 }
const FOOT = { top: AREA_TOP + AREA_HEIGHT - 60, bottom: AREA_TOP + AREA_HEIGHT }
const ROW = 60
const BUTTON_HEIGHT = 44
const BUTTONS = 20

function rect(top: number, bottom: number): DOMRect {
  return { top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) } as DOMRect
}

interface Sheet {
  dialog: HTMLElement
  area: HTMLElement
  head: HTMLElement
  foot: HTMLElement
  footButton: HTMLButtonElement
  buttons: HTMLButtonElement[]
}

function buildSheet({ modal = true }: { modal?: boolean } = {}): Sheet {
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  if (modal) dialog.setAttribute('aria-modal', 'true')
  const area = document.createElement('div')
  area.style.overflowY = 'auto'
  const head = document.createElement('header')
  head.style.position = 'sticky'
  head.textContent = 'SUA CONTA'
  const foot = document.createElement('div')
  foot.style.position = 'sticky'
  const footButton = document.createElement('button')
  footButton.textContent = 'Criar sala'
  foot.append(footButton)
  const buttons = Array.from({ length: BUTTONS }, (_, index) => {
    const button = document.createElement('button')
    button.textContent = `Option ${index}`
    return button
  })
  area.append(head, ...buttons, foot)
  dialog.append(area)
  document.body.append(dialog)

  let scrollTop = 0
  const contentHeight = (BUTTONS + 2) * ROW
  Object.defineProperty(area, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, contentHeight - AREA_HEIGHT))
    },
  })
  Object.defineProperty(area, 'scrollHeight', { configurable: true, get: () => contentHeight })
  Object.defineProperty(area, 'clientHeight', { configurable: true, get: () => AREA_HEIGHT })
  area.getBoundingClientRect = () => rect(AREA_TOP, AREA_TOP + AREA_HEIGHT)
  head.getBoundingClientRect = () => rect(HEAD.top, HEAD.bottom)
  foot.getBoundingClientRect = () => rect(FOOT.top, FOOT.bottom)
  footButton.getBoundingClientRect = () => rect(FOOT.top + 8, FOOT.bottom - 8)
  const buttonTop = (index: number) => AREA_TOP + ROW + index * ROW - scrollTop
  buttons.forEach((button, index) => {
    button.getBoundingClientRect = () => rect(buttonTop(index), buttonTop(index) + BUTTON_HEIGHT)
  })
  document.elementFromPoint = (_x: number, y: number) => {
    if (y >= HEAD.top && y < HEAD.bottom) return head
    if (y >= FOOT.top && y < FOOT.bottom) return y >= FOOT.top + 8 && y < FOOT.bottom - 8 ? footButton : foot
    const hit = buttons.find((_, index) => y >= buttonTop(index) && y < buttonTop(index) + BUTTON_HEIGHT)
    return hit ?? area
  }
  return { dialog, area, head, foot, footButton, buttons }
}

/** Scrolls so that the button's top sits at a given y of the window. */
function placeButton(sheet: Sheet, index: number, top: number): void {
  sheet.area.scrollTop = AREA_TOP + ROW + index * ROW - top
}

const originalElementFromPoint = document.elementFromPoint

afterEach(() => {
  document.body.replaceChildren()
  document.elementFromPoint = originalElementFromPoint
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('clearFocusedControl', () => {
  it('scrolls a control out from under the sticky foot of a sheet', () => {
    const sheet = buildSheet()
    // CRIAR SALA: the button's bottom (464) is 24px under the top of the foot (440).
    placeButton(sheet, 8, 420)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop - before).toBe(24 + FOCUS_CLEARANCE_GAP)
    const after = sheet.buttons[8].getBoundingClientRect()
    expect(after.bottom).toBeLessThanOrEqual(FOOT.top - FOCUS_CLEARANCE_GAP)
    expect(after.top).toBeGreaterThanOrEqual(HEAD.bottom)
  })

  it('scrolls up a control that sits wholly under the sticky foot', () => {
    const sheet = buildSheet()
    // The campaign ticket: the whole option (448–492) is inside the foot (440–500), whose top is
    // above the option's top. It is still a foot, and the option goes up above it.
    placeButton(sheet, 8, 448)
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    const after = sheet.buttons[8].getBoundingClientRect()
    expect(after.bottom).toBe(FOOT.top - FOCUS_CLEARANCE_GAP)
  })

  it('scrolls a control out from under the sticky head of a sheet', () => {
    const sheet = buildSheet()
    // SUA CONTA after the focus wraps around: the button's top (130) is 30px under the head.
    placeButton(sheet, 8, 130)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(before - sheet.area.scrollTop).toBe(30 + FOCUS_CLEARANCE_GAP)
    expect(sheet.buttons[8].getBoundingClientRect().top).toBe(HEAD.bottom + FOCUS_CLEARANCE_GAP)
  })

  it('leaves a control that nothing covers where it is', () => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 250)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before)
  })

  it('leaves a control of the sticky foot itself where it is', () => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 250)
    const before = sheet.area.scrollTop
    sheet.footButton.focus()
    clearFocusedControl(sheet.footButton)
    expect(sheet.area.scrollTop).toBe(before)
  })

  it('does nothing outside a modal dialog', () => {
    const sheet = buildSheet({ modal: false })
    placeButton(sheet, 8, 420)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before)
  })
})

describe('installFocusClearance', () => {
  beforeAll(() => {
    installFocusClearance()
    // A second call must not add a second listener.
    installFocusClearance()
  })

  function runFrames() {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    return () => frames.splice(0).forEach((callback) => callback(0))
  }

  it('clears a control focused from the keyboard a frame after the focus', () => {
    const flush = runFrames()
    const sheet = buildSheet()
    placeButton(sheet, 8, 420)
    const before = sheet.area.scrollTop
    vi.spyOn(sheet.buttons[8], 'matches').mockImplementation((selector) => selector === ':focus-visible')
    sheet.buttons[8].focus()
    expect(sheet.area.scrollTop).toBe(before)
    flush()
    expect(sheet.area.scrollTop - before).toBe(24 + FOCUS_CLEARANCE_GAP)
  })

  it('leaves a focus by touch or mouse to the browser', () => {
    const flush = runFrames()
    const sheet = buildSheet()
    placeButton(sheet, 8, 420)
    const before = sheet.area.scrollTop
    vi.spyOn(sheet.buttons[8], 'matches').mockReturnValue(false)
    sheet.buttons[8].focus()
    flush()
    expect(sheet.area.scrollTop).toBe(before)
  })
})
