// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { AUTO_RING_REACH, FOCUS_CLEARANCE_GAP, OVERLAY_SCROLLBAR_STRIP, clearFocusedControl, installFocusClearance } from '../src/focusClearance'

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

// The account sheet draws the ring of its e-mail field on the row around it
// (`.account-email-row:has(input:focus-visible)`, 3px wide, 2px out, outside the row's 3px border):
// measured on the field, which draws none, that ring stayed 0.2-0.3px under the sheet's head, where
// the code field, which draws the same ring itself, kept 3px.
describe('clearFocusedControl with the ring drawn around the control', () => {
  const BORDER = 3
  const REACH = 5

  function ringOnRow(sheet: Sheet, index: number): { field: HTMLButtonElement; row: HTMLElement } {
    const field = sheet.buttons[index]
    const row = document.createElement('div')
    field.replaceWith(row)
    row.append(field)
    field.style.outlineStyle = 'none'
    row.style.outlineStyle = 'solid'
    row.style.outlineWidth = '3px'
    row.style.outlineOffset = '2px'
    row.getBoundingClientRect = () => {
      const box = field.getBoundingClientRect()
      return rect(box.top - BORDER, box.bottom + BORDER)
    }
    return { field, row }
  }

  function ringOnField(sheet: Sheet, index: number): HTMLButtonElement {
    const field = sheet.buttons[index]
    field.style.outlineStyle = 'solid'
    field.style.outlineWidth = '3px'
    field.style.outlineOffset = '2px'
    return field
  }

  it.each([
    { side: 'head', top: 130 },
    { side: 'foot', top: 420 },
  ])('keeps a ring drawn on the row as clear of the $side as a ring drawn on the field', ({ side, top }) => {
    const own = buildSheet()
    placeButton(own, 8, top + BORDER)
    const field = ringOnField(own, 8)
    field.focus()
    clearFocusedControl(field)
    const ownBox = field.getBoundingClientRect()
    const ownClearance = side === 'head' ? ownBox.top - REACH - HEAD.bottom : FOOT.top - (ownBox.bottom + REACH)
    document.body.replaceChildren()

    const sheet = buildSheet()
    placeButton(sheet, 8, top + BORDER)
    const { field: input, row } = ringOnRow(sheet, 8)
    input.focus()
    clearFocusedControl(input)
    const box = row.getBoundingClientRect()
    const clearance = side === 'head' ? box.top - REACH - HEAD.bottom : FOOT.top - (box.bottom + REACH)
    expect(ownClearance).toBe(FOCUS_CLEARANCE_GAP - REACH)
    expect(clearance).toBe(ownClearance)
  })

  // A control that draws its own ring inside a box that draws one too (a `:focus-within` card around
  // it) shows its focus with its own: the card's ring, 40px out, would scroll the sheet by that much.
  it('measures a field that draws its own ring, not a box around it that draws one too', () => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 130)
    const field = ringOnField(sheet, 8)
    const card = document.createElement('div')
    field.replaceWith(card)
    card.append(field)
    withRing(card as HTMLButtonElement)
    card.getBoundingClientRect = () => {
      const box = field.getBoundingClientRect()
      return rect(box.top - 40, box.bottom + 40)
    }
    field.focus()
    clearFocusedControl(field)
    expect(field.getBoundingClientRect().top).toBe(HEAD.bottom + FOCUS_CLEARANCE_GAP)
  })

  // A `:focus-within` ring on the scroll area or on the sheet frames the whole sheet, not the field:
  // the search stops below the scroll area, and the field that draws no ring is measured itself.
  it.each([
    { what: 'the scroll area', host: (sheet: Sheet) => sheet.area },
    { what: 'the dialog', host: (sheet: Sheet) => sheet.dialog },
  ])('measures the field, not $what, when only $what draws a ring', ({ host }) => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 130)
    const field = sheet.buttons[8]
    field.style.outlineStyle = 'none'
    withRing(host(sheet) as HTMLButtonElement)
    field.focus()
    clearFocusedControl(field)
    expect(field.getBoundingClientRect().top).toBe(HEAD.bottom + FOCUS_CLEARANCE_GAP)
  })
})

// A part of a page that asks for the same (`data-focus-clearance`): the club editor on a 390x664
// phone, scrolled by the window. Its section tabs stick to the top of the screen (y 0–59), and
// Shift+Tab left a crest or a theme tile under them: Chromium and WebKit with its top at y 0–40,
// Firefox with all but its last few pixels above the strip's bottom.
describe('clearFocusedControl in a part of a page', () => {
  const VIEW = 664
  const STRIP = { top: 0, bottom: 59 }
  const TILE = 95

  function buildPage({ marked = true, strip: stripBox = STRIP, header: headerBox = null as { top: number; bottom: number } | null } = {}) {
    const root = document.documentElement
    // The app shell's header, fixed over the top of the window outside the editor.
    const header = document.createElement('header')
    header.style.position = 'fixed'
    if (headerBox) {
      header.getBoundingClientRect = () => rect(headerBox.top, headerBox.bottom)
      document.body.append(header)
    }
    const part = document.createElement('section')
    if (marked) part.setAttribute('data-focus-clearance', '')
    const strip = document.createElement('nav')
    strip.style.position = 'sticky'
    const tab = document.createElement('button')
    tab.textContent = 'Escudo'
    strip.append(tab)
    const tile = document.createElement('button')
    tile.textContent = 'Círculos'
    part.append(strip, tile)
    document.body.append(part)
    let scrollTop = 0
    const tileAt = 1000
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => root })
    Object.defineProperty(root, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = Math.max(0, value) } })
    Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => VIEW })
    strip.getBoundingClientRect = () => rect(stripBox.top, stripBox.bottom)
    tab.getBoundingClientRect = () => rect(stripBox.top + 10, stripBox.bottom - 10)
    tile.getBoundingClientRect = () => rect(tileAt - scrollTop, tileAt - scrollTop + TILE)
    document.elementFromPoint = (_x: number, y: number) => {
      if (headerBox && y >= headerBox.top && y < headerBox.bottom) return header
      if (y >= stripBox.top && y < stripBox.bottom) return y >= stripBox.top + 10 && y < stripBox.bottom - 10 ? tab : strip
      if (y >= tileAt - scrollTop && y < tileAt - scrollTop + TILE) return tile
      return y >= 0 && y < VIEW ? part : null
    }
    const place = (top: number) => { scrollTop = tileAt - top }
    return { root, header, part, strip, tab, tile, place }
  }

  afterEach(() => {
    delete (document as { scrollingElement?: unknown }).scrollingElement
    delete (document.documentElement as { scrollTop?: unknown }).scrollTop
    delete (document.documentElement as { clientHeight?: unknown }).clientHeight
    document.documentElement.style.removeProperty('scroll-padding-top')
  })

  it.each([
    { engine: 'Chromium and WebKit', top: 0 },
    { engine: 'Firefox', top: -52 },
  ])('scrolls the window to bring a tile out from under the sticky tabs, as Shift+Tab leaves it in $engine', ({ top }) => {
    const page = buildPage()
    page.place(top)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(STRIP.bottom + FOCUS_CLEARANCE_GAP)
  })

  // With the app shell, the tabs stick under its 48px header (y 48–107) and the page keeps the
  // header and the tabs free with `scroll-padding-top`. WebKit put a name field above the tabs,
  // under the header, where the field reached past the bottom of the tabs and not their top.
  // The header is marked as a cover of the page (see below), and the tabs under it still set the head.
  it.each([
    { where: 'above the window', top: -69, cover: true },
    { where: 'under the header and the top of the tabs', top: 8, cover: true },
    { where: 'under the tabs alone', top: 60, cover: true },
    { where: 'above the window', top: -69, cover: false },
    { where: 'under the header and the top of the tabs', top: 8, cover: false },
  ])('brings a field $where down below the tabs that stick under the app header (header marked: $cover)', ({ top, cover }) => {
    const shellStrip = { top: 48, bottom: 107 }
    const page = buildPage({ strip: shellStrip, header: { top: 0, bottom: 48 } })
    if (cover) page.header.setAttribute('data-focus-cover', '')
    document.documentElement.style.setProperty('scroll-padding-top', `${shellStrip.bottom + 11}px`)
    page.place(top)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(shellStrip.bottom + FOCUS_CLEARANCE_GAP)
  })

  // Above 760px the tabs don't stick: only the app shell's 48px header (y 0–48) stays over the page,
  // and `scroll-padding-top` keeps that band free. Shift+Tab brought a theme tile to the header's
  // bottom with its focus ring under it (Chromium and WebKit), or left it with its top a few pixels
  // under the header (Firefox scrolls nothing for a control partly in view), at 1180x820 and 1440x900.
  // The header is marked as a cover of the page.
  const SHELL_HEADER = { top: 0, bottom: 48 }
  const OFF_SCREEN = { top: -500, bottom: -441 }

  it.each([
    { engine: 'Chromium and WebKit', top: SHELL_HEADER.bottom + 1 },
    { engine: 'Firefox', top: 4 },
  ])('brings a tile out from under the app header when the tabs do not stick, as Shift+Tab leaves it in $engine', ({ top }) => {
    const page = buildPage({ strip: OFF_SCREEN, header: SHELL_HEADER })
    page.header.setAttribute('data-focus-cover', '')
    document.documentElement.style.setProperty('scroll-padding-top', `${SHELL_HEADER.bottom}px`)
    withRing(page.tile)
    page.place(top)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(SHELL_HEADER.bottom + FOCUS_CLEARANCE_GAP)
  })

  it('leaves a tile whose ring clears the marked app header where it is', () => {
    const page = buildPage({ strip: OFF_SCREEN, header: SHELL_HEADER })
    page.header.setAttribute('data-focus-cover', '')
    document.documentElement.style.setProperty('scroll-padding-top', `${SHELL_HEADER.bottom}px`)
    withRing(page.tile)
    page.place(SHELL_HEADER.bottom + RING + 0.5)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(SHELL_HEADER.bottom + RING + 0.5)
  })

  // The browser's own ring (`outline: auto`) reaches past its computed width: the club editor's
  // "VER COMO VISITANTE" button came to rest flush with the bottom of the app header (Chromium at
  // 1440, 1px of ring under it) or of the "sem conexão" bar under the header (WebKit at 1024, 1180
  // and 1440, offline or with the server down, 3px of ring under it). Chromium computes that ring
  // 1px wide; the 0px case stands for any computed width short of the ring that is drawn.
  it.each([
    { engine: 'Chromium, online', bar: null, width: 1 },
    { engine: 'WebKit, offline', bar: { top: SHELL_HEADER.bottom, bottom: 100 }, width: 0 },
  ])('brings a control with the browser ring flush with the cover down clear of its ring ($engine)', ({ bar, width }) => {
    const page = buildPage({ strip: OFF_SCREEN, header: SHELL_HEADER })
    page.header.setAttribute('data-focus-cover', '')
    if (bar) overlay(bar, 'sticky').setAttribute('data-focus-cover', '')
    const edge = bar ? bar.bottom : SHELL_HEADER.bottom
    document.documentElement.style.setProperty('scroll-padding-top', `${edge}px`)
    page.tile.style.outlineStyle = 'auto'
    page.tile.style.outlineWidth = `${width}px`
    page.tile.style.outlineOffset = '0px'
    page.place(edge)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(edge + FOCUS_CLEARANCE_GAP)
  })

  it('leaves a control with the browser ring clear of the cover where it is', () => {
    const page = buildPage({ strip: OFF_SCREEN, header: SHELL_HEADER })
    page.header.setAttribute('data-focus-cover', '')
    page.tile.style.outlineStyle = 'auto'
    page.tile.style.outlineWidth = '1px'
    page.place(SHELL_HEADER.bottom + AUTO_RING_REACH + 0.5)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(SHELL_HEADER.bottom + AUTO_RING_REACH + 0.5)
  })

  // The 4px floor is the reach of the browser's own ring, and of that ring alone. With the control
  // 2.5px below the header, a ring that reaches 4px is 1.5px under it, and a solid ring of 1 or 2px,
  // which reaches as far as its computed width says, ends short of the header.
  const UNDER_HEADER = SHELL_HEADER.bottom + 2.5

  it('brings down a control whose browser ring reaches 4px, though its computed width is 1px', () => {
    const page = buildPage({ strip: OFF_SCREEN, header: SHELL_HEADER })
    page.header.setAttribute('data-focus-cover', '')
    page.tile.style.outlineStyle = 'auto'
    page.tile.style.outlineWidth = '1px'
    page.tile.style.outlineOffset = '0px'
    page.place(UNDER_HEADER)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(SHELL_HEADER.bottom + FOCUS_CLEARANCE_GAP)
  })

  // The same floor from above: 4px below the header, a 4px ring is flush with it, and a 5px one
  // would be 1px under it.
  it('leaves a control whose browser ring reaches 4px, and no further, where it is', () => {
    const page = buildPage({ strip: OFF_SCREEN, header: SHELL_HEADER })
    page.header.setAttribute('data-focus-cover', '')
    page.tile.style.outlineStyle = 'auto'
    page.tile.style.outlineWidth = '1px'
    page.tile.style.outlineOffset = '0px'
    page.place(SHELL_HEADER.bottom + AUTO_RING_REACH)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(SHELL_HEADER.bottom + AUTO_RING_REACH)
  })

  // Firefox after Shift+Tab on the shell's Jogar page left a ring 0.6px under the header, and a row
  // whose ring is drawn inside it (outline-offset -3px) 0.6 to 1px under it: less than a pixel is
  // still a ring under the header.
  it.each([
    { what: 'a 3px ring with a 2px offset', width: 3, offset: 2, under: 0.6 },
    { what: 'a ring drawn inside the row', width: 3, offset: -3, under: 0.6 },
    { what: 'a ring drawn inside the row', width: 3, offset: -3, under: 1 },
  ])('brings down a control with $what $under px under the marked header', ({ width, offset, under }) => {
    const page = buildPage({ strip: OFF_SCREEN, header: SHELL_HEADER })
    page.header.setAttribute('data-focus-cover', '')
    withRing(page.tile, width, offset)
    const reach = Math.max(0, width + offset)
    page.place(SHELL_HEADER.bottom + reach - under)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top - reach).toBeGreaterThanOrEqual(SHELL_HEADER.bottom)
  })

  it.each([1, 2])('leaves a control with a solid %spx ring that clears the cover where it is', (width) => {
    const page = buildPage({ strip: OFF_SCREEN, header: SHELL_HEADER })
    page.header.setAttribute('data-focus-cover', '')
    page.tile.style.outlineStyle = 'solid'
    page.tile.style.outlineWidth = `${width}px`
    page.tile.style.outlineOffset = '0px'
    page.place(UNDER_HEADER)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(UNDER_HEADER)
  })

  it('leaves a tile that the tabs do not cover where it is', () => {
    const page = buildPage()
    page.place(300)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(300)
  })

  it('leaves a tab of the sticky strip where it is', () => {
    const page = buildPage()
    page.place(0)
    page.tab.focus()
    clearFocusedControl(page.tab)
    expect(page.root.scrollTop).toBe(1000)
  })

  it('does nothing in a page part that does not ask for it', () => {
    const page = buildPage({ marked: false })
    page.place(0)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(0)
  })

  // The editor's save bar is fixed over the bottom of the window (y 586–664), outside the editor's
  // controls, for as long as the editor is open. Tab brought a field in from below with its last few
  // pixels, or its focus ring, under the bar in WebKit and Firefox, past the page's scroll-padding-bottom.
  const SAVE_BAR = { top: 586, bottom: VIEW }

  it.each([
    { where: 'its last pixels', top: 520 },
    { where: 'its whole box', top: 600 },
  ])('brings up a tile with $where under a fixed bar of the page marked as a cover', ({ top }) => {
    const page = buildPage()
    overlay(SAVE_BAR).setAttribute('data-focus-cover', '')
    page.place(top)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().bottom).toBe(SAVE_BAR.top - FOCUS_CLEARANCE_GAP)
  })

  // The save bar announces "Saved" in place (role="status" on its root); it stays put all the same.
  it('brings up a tile under a fixed bar marked as a cover that is also a live region', () => {
    const page = buildPage()
    const bar = overlay(SAVE_BAR)
    bar.setAttribute('data-focus-cover', '')
    bar.setAttribute('role', 'status')
    page.place(520)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().bottom).toBe(SAVE_BAR.top - FOCUS_CLEARANCE_GAP)
  })

  it('still clears the strip at the top with the marked bar at the bottom', () => {
    const page = buildPage()
    overlay(SAVE_BAR).setAttribute('data-focus-cover', '')
    page.place(0)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(STRIP.bottom + FOCUS_CLEARANCE_GAP)
  })

  // Under the phone shell the bar sits on the tab bar (y 608–664 at 664 tall), so it reaches neither
  // edge of the window, and the page keeps both free with scroll-padding-bottom. WebKit brought the
  // Nick field in at 556–599 under a bar at 530–608; the field ran past the bar's bottom into the tab
  // bar, and the side of the control alone took the bar for a head and scrolled the field down.
  it.each([
    { where: 'running past the bar into the tab bar', top: 556 },
    { where: 'with its last pixels under the bar', top: 500 },
  ])('brings up a tile $where when the marked bar sits on another fixed bar', ({ top }) => {
    const page = buildPage()
    const TAB_BAR = { top: 608, bottom: VIEW }
    const BAR = { top: 530, bottom: TAB_BAR.top }
    overlay(TAB_BAR)
    overlay(BAR).setAttribute('data-focus-cover', '')
    document.documentElement.style.setProperty('scroll-padding-bottom', `${VIEW - BAR.top + 12}px`)
    try {
      page.place(top)
      page.tile.focus()
      clearFocusedControl(page.tile)
      expect(page.tile.getBoundingClientRect().bottom).toBe(BAR.top - FOCUS_CLEARANCE_GAP)
    } finally {
      document.documentElement.style.removeProperty('scroll-padding-bottom')
    }
  })

  it('leaves a tile under a fixed bar of the page that is not marked as a cover where it is', () => {
    const page = buildPage()
    overlay(SAVE_BAR)
    page.place(520)
    page.tile.focus()
    clearFocusedControl(page.tile)
    expect(page.tile.getBoundingClientRect().top).toBe(520)
  })
})

/**
 * A pinned box laid over the sheet: from `top` to `bottom`, and from `left` to `right` (the whole
 * 390px width by default). elementFromPoint answers it there and the sheet's layout elsewhere.
 */
function overlay(box: { top: number; bottom: number; left?: number; right?: number }, position = 'fixed', parent: HTMLElement = document.body): HTMLElement {
  const node = document.createElement('div')
  node.style.position = position
  node.textContent = 'Saved'
  parent.append(node)
  const left = box.left ?? 0
  const right = box.right ?? 390
  node.getBoundingClientRect = () => ({ ...rect(box.top, box.bottom), left, right, x: left, width: right - left }) as DOMRect
  const below = document.elementFromPoint
  document.elementFromPoint = (x: number, y: number) =>
    x >= left && x < right && y >= box.top && y < box.bottom ? node : below.call(document, x, y)
  return node
}

// The page of the app shell on a 390x844 phone, scrolled by the window, asks as a whole: its header
// (y 0–48) and the "sem conexão" bar under it (y 48–100) stay over it. Shift+Tab onto a control whose
// top was under them left its ring there in Firefox, which scrolls nothing for a control partly in
// view ("Tenho um código" at -4.9px on the Jogar page), and the Passaporte segments that stick under
// the header covered the ring of a stamp card in every browser.
describe('clearFocusedControl on the page of the app shell', () => {
  const VIEW = 844
  const HEADER = { top: 0, bottom: 48 }
  const BAR = { top: 48, bottom: 100 }
  const SEGMENTS = { top: 48, bottom: 102 }
  const CONTROL = 44
  // The 3px ring of the shell's buttons, 2px off the box.
  const SHELL_RING = 3 + 2

  const TAB_BAR = { top: 788, bottom: 844 }

  function buildShell({ shell = true, rail = false, bar = false, segments = false, tabBar = false, pageBar = null as { top: number; bottom: number; live?: boolean } | null, controlAt = 1000, snap = false } = {}) {
    const root = document.documentElement
    if (shell) root.classList.add('app-shell')
    if (rail) root.classList.add('app-shell-rail')
    const covers: { node: HTMLElement; box: { top: number; bottom: number } }[] = []
    const header = document.createElement('header')
    header.style.position = 'sticky'
    header.setAttribute('data-focus-cover', '')
    document.body.append(header)
    covers.push({ node: header, box: HEADER })
    if (bar) {
      const strip = document.createElement('div')
      strip.style.position = 'sticky'
      strip.setAttribute('data-focus-cover', '')
      document.body.append(strip)
      covers.push({ node: strip, box: BAR })
    }
    if (tabBar) {
      const nav = document.createElement('nav')
      nav.style.position = 'fixed'
      nav.setAttribute('data-focus-cover', '')
      document.body.append(nav)
      covers.push({ node: nav, box: TAB_BAR })
    }
    if (pageBar) {
      // A fixed bar of the page that does not say it is a cover, as the Ranking's phone bar.
      const fixed = document.createElement('div')
      fixed.style.position = 'fixed'
      if (pageBar.live) fixed.setAttribute('role', 'status')
      document.body.append(fixed)
      covers.push({ node: fixed, box: pageBar })
    }
    const app = document.createElement('div')
    app.className = 'app app-shell-on'
    document.body.append(app)
    if (segments) {
      const seg = document.createElement('div')
      seg.className = 'app-seg-sticky'
      seg.style.position = 'sticky'
      app.append(seg)
      covers.push({ node: seg, box: SEGMENTS })
    }
    const control = withRing(document.createElement('button'))
    control.textContent = 'Tenho um código'
    app.append(control)
    let scrollTop = 0
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => root })
    // `snap`: the browser rounds the offset a script scrolls to, as Firefox did on the Ranking.
    const settle = (value: number) => Math.max(0, snap ? Math.round(value) : value)
    Object.defineProperty(root, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = settle(value) } })
    Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => VIEW })
    for (const { node, box } of covers) node.getBoundingClientRect = () => rect(box.top, box.bottom)
    control.getBoundingClientRect = () => rect(controlAt - scrollTop, controlAt - scrollTop + CONTROL)
    app.getBoundingClientRect = () => rect(-scrollTop, 3000 - scrollTop)
    document.elementFromPoint = (_x: number, y: number) => {
      for (const { node, box } of [...covers].reverse()) if (y >= box.top && y < box.bottom) return node
      if (y >= controlAt - scrollTop && y < controlAt - scrollTop + CONTROL) return control
      return y >= 0 && y < VIEW ? app : null
    }
    const place = (top: number) => { scrollTop = controlAt - top }
    return { root, app, control, place }
  }

  afterEach(() => {
    delete (document as { scrollingElement?: unknown }).scrollingElement
    delete (document.documentElement as { scrollTop?: unknown }).scrollTop
    delete (document.documentElement as { clientHeight?: unknown }).clientHeight
    document.documentElement.classList.remove('app-shell', 'app-shell-rail')
    document.documentElement.style.removeProperty('scroll-padding-bottom')
    document.documentElement.style.removeProperty('scroll-padding-top')
  })

  it.each([
    { where: 'its top under the header', bar: false, top: HEADER.bottom - 4.9 + SHELL_RING, edge: HEADER.bottom },
    { where: 'its ring 0.6px under the header', bar: false, top: HEADER.bottom + SHELL_RING - 0.6, edge: HEADER.bottom },
    { where: 'its top under the "sem conexão" bar', bar: true, top: BAR.bottom - 12, edge: BAR.bottom },
  ])('brings down a control with $where, where Firefox leaves it after Shift+Tab', ({ bar, top, edge }) => {
    const page = buildShell({ bar })
    page.place(top)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().top).toBe(edge + FOCUS_CLEARANCE_GAP)
  })

  it('brings a stamp card of the Passaporte down below the segments that stick under the header', () => {
    const page = buildShell({ segments: true })
    // The browser stopped at the page's scroll-padding-top (48 + 10), under the 54px segments.
    page.place(HEADER.bottom + 10)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().top).toBe(SEGMENTS.bottom + FOCUS_CLEARANCE_GAP)
  })

  it('brings up a control that Tab leaves partly under the tab bar, as Firefox does', () => {
    const page = buildShell({ tabBar: true })
    page.place(TAB_BAR.top - CONTROL + 6)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().bottom).toBe(TAB_BAR.top - FOCUS_CLEARANCE_GAP)
  })

  it('leaves a control whose ring clears the header where it is, as Chromium and WebKit bring it', () => {
    const page = buildShell()
    page.place(HEADER.bottom + 10)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().top).toBe(HEADER.bottom + 10)
  })

  it.each([
    { layout: 'the site without the shell', shell: false, rail: false },
    { layout: 'the desktop rail', shell: true, rail: true },
  ])('does nothing on $layout', ({ shell, rail }) => {
    const page = buildShell({ shell, rail })
    page.place(HEADER.bottom - 10)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().top).toBe(HEADER.bottom - 10)
  })

  // The classic page (390 × 844) and the desktop rail (1440 × 900) keep 10px under the window's
  // scrollport (src/index.css). Tab brings a Home card up to it in Chromium and WebKit; Firefox scrolls
  // nothing for a card already partly in view, and the edge cut its ring by up to 11px.
  const PAGE_ROOM = 10

  it.each([
    { layout: 'the classic page', shell: false, rail: false, past: 4 },
    { layout: 'the classic page', shell: false, rail: false, past: -3 },
    { layout: 'the desktop rail', shell: true, rail: true, past: 6.35 },
    { layout: 'the desktop rail', shell: true, rail: true, past: -2 },
  ])('brings up a control $past px past the bottom of the window on $layout, as Firefox leaves it', ({ shell, rail, past }) => {
    const page = buildShell({ shell, rail })
    page.root.style.setProperty('scroll-padding-bottom', `${PAGE_ROOM}px`)
    page.place(VIEW - CONTROL + past)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().bottom).toBe(VIEW - PAGE_ROOM)
  })

  it.each([
    { where: 'as Chromium and WebKit bring it', room: PAGE_ROOM },
    { where: 'with a whole ring 1px over the edge', room: SHELL_RING + 1 },
  ])('leaves a control at the bottom of the classic page $where', ({ room }) => {
    const page = buildShell({ shell: false })
    page.root.style.setProperty('scroll-padding-bottom', `${PAGE_ROOM}px`)
    page.place(VIEW - CONTROL - room)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().bottom).toBe(VIEW - room)
  })

  // The Home's menu, opened from the keyboard, moves the focus to a section still below the window
  // and brings it to the top with a smooth scrollIntoView. A scroll here would stop it short.
  it.each([
    { layout: 'the classic page', shell: false, rail: false, below: SHELL_RING },
    { layout: 'the classic page', shell: false, rail: false, below: 300 },
    { layout: 'the desktop rail', shell: true, rail: true, below: 120 },
  ])('does not scroll for a control $below px below the window on $layout', ({ shell, rail, below }) => {
    const page = buildShell({ shell, rail })
    page.root.style.setProperty('scroll-padding-bottom', `${PAGE_ROOM}px`)
    page.place(VIEW + below)
    const at = page.root.scrollTop
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.root.scrollTop).toBe(at)
    expect(page.control.getBoundingClientRect().top).toBe(VIEW + below)
  })

  // The Home's menu focuses `#campeonatos` (tabIndex -1) while it peeks in 17px at the bottom of the
  // window (top 827 of 844), and a smooth scrollIntoView brings it to the top.
  it.each([
    { layout: 'the classic page', rail: false },
    { layout: 'the desktop rail', rail: true },
  ])('does not scroll for a box with tabIndex -1 that peeks in at the bottom of $layout', ({ rail }) => {
    const page = buildShell({ shell: rail, rail })
    page.root.style.setProperty('scroll-padding-bottom', `${PAGE_ROOM}px`)
    page.control.tabIndex = -1
    page.place(VIEW - 17)
    const at = page.root.scrollTop
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.root.scrollTop).toBe(at)
  })

  // The Ranking's fixed phone bar (73px at 390 × 844, top at 771) raises the root's
  // scroll-padding-bottom to 83px. Firefox scrolls nothing for a control that already peeks above the
  // bar, or that sits between its top and the bottom of the window, and left it up to 55px under the bar.
  const RANKING_BAR = { top: VIEW - 73, bottom: VIEW }
  const RANKING_ROOM = 83

  it.each([
    { where: 'peeking 30px under the bar', bottom: RANKING_BAR.top + 30 },
    { where: 'with its ring alone under the bar', bottom: RANKING_BAR.top - 2 },
    { where: 'with its ring flush with the bar', bottom: RANKING_BAR.top - SHELL_RING },
    { where: 'wholly under the bar, above the bottom of the window', bottom: VIEW - 10 },
  ])('brings up a control of the classic page $where, as Firefox leaves it after Tab', ({ bottom }) => {
    const page = buildShell({ shell: false, pageBar: RANKING_BAR })
    page.root.style.setProperty('scroll-padding-bottom', `${RANKING_ROOM}px`)
    page.place(bottom - CONTROL)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().bottom).toBe(VIEW - RANKING_ROOM)
    expect(page.control.getBoundingClientRect().bottom + SHELL_RING).toBeLessThan(RANKING_BAR.top)
  })

  it('leaves a control whose ring clears the Ranking bar where it is, as Chromium and WebKit bring it', () => {
    const page = buildShell({ shell: false, pageBar: RANKING_BAR })
    page.root.style.setProperty('scroll-padding-bottom', `${RANKING_ROOM}px`)
    page.place(VIEW - RANKING_ROOM - CONTROL)
    const at = page.root.scrollTop
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.root.scrollTop).toBe(at)
  })

  // The Passaporte's phone bar (top 87.8px above the bottom of the window) keeps 98px there
  // (src/screens/Passport.css). A ring less than a pixel above a bar reads as cut, as on the Ranking.
  const PHONE_BARS = [
    { name: 'the Ranking bar', bar: RANKING_BAR, room: RANKING_ROOM },
    { name: 'the Passaporte bar', bar: { top: VIEW - 87.8, bottom: VIEW }, room: 98 },
  ]

  it.each(PHONE_BARS.flatMap(({ name, bar, room }) => [
    { name, bar, room, where: 'peeking 30px under', bottom: bar.top + 30 },
    { name, bar, room, where: 'with its ring 0.5px above', bottom: bar.top - SHELL_RING - 0.5 },
  ]))('brings a control $where $name up to the room the page keeps over it', ({ bar, room, bottom }) => {
    const page = buildShell({ shell: false, pageBar: bar })
    page.root.style.setProperty('scroll-padding-bottom', `${room}px`)
    page.place(bottom - CONTROL)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().bottom).toBe(VIEW - room)
  })

  // A page that keeps no room at the bottom of the window still leaves the whole ring above it.
  it.each([
    { where: 'its box 4px past', past: 4 },
    { where: 'its ring alone 3px past', past: -SHELL_RING + 3 },
  ])('brings a control with $where the bottom of a page that keeps no room there above it, ring included', ({ past }) => {
    const page = buildShell({ shell: false })
    page.place(VIEW - CONTROL + past)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().bottom).toBe(VIEW - SHELL_RING)
  })

  it('does not scroll for a box with tabIndex -1 that peeks in under the Ranking bar', () => {
    const page = buildShell({ shell: false, pageBar: RANKING_BAR })
    page.root.style.setProperty('scroll-padding-bottom', `${RANKING_ROOM}px`)
    page.control.tabIndex = -1
    page.place(RANKING_BAR.top + 10)
    const at = page.root.scrollTop
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.root.scrollTop).toBe(at)
  })

  it('does not scroll for a fixed toast in a live region over a control of the classic page', () => {
    const page = buildShell({ shell: false, pageBar: { top: VIEW - 73, bottom: VIEW - 20, live: true } })
    page.root.style.setProperty('scroll-padding-bottom', `${RANKING_ROOM}px`)
    page.place(VIEW - 60)
    const at = page.root.scrollTop
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.root.scrollTop).toBe(at)
  })

  it('keeps the top of a control taller than the window in view', () => {
    const page = buildShell({ shell: false })
    page.root.style.setProperty('scroll-padding-bottom', `${PAGE_ROOM}px`)
    page.place(20)
    const at = page.root.scrollTop
    const top = () => 20 - (page.root.scrollTop - at)
    page.control.getBoundingClientRect = () => rect(top(), top() + VIEW + 20)
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.control.getBoundingClientRect().top).toBe(SHELL_RING)
  })

  // The Passaporte keeps 10px under the top of the window on the classic page (src/screens/Passport.css).
  // Shift+Tab brought its "Jogar Copa do Mundo de Clubes" button back flush with the edge, its ring cut
  // 4.6px (Chromium) or 5.25px (WebKit) at 390 × 844 with no such room, and Firefox, which scrolls nothing
  // for a control partly in view, left the member's button 15.6px over the edge, its ring 20.6px.
  const PAGE_TOP = 10

  it.each([
    { where: 'flush with the top of the window', top: 0.38, room: PAGE_TOP },
    { where: '15.6px over the top of the window', top: -15.6, room: PAGE_TOP },
    { where: 'with its ring alone over the top of the window', top: SHELL_RING - 2, room: PAGE_TOP },
    { where: 'with 0.6px of its ring over the top of the window', top: SHELL_RING - 0.6, room: PAGE_TOP },
    { where: '15.6px over the top of a page that keeps no room there', top: -15.6, room: 0 },
  ])('brings down a control of the classic page $where, as Shift+Tab leaves it', ({ top, room }) => {
    const page = buildShell({ shell: false })
    page.root.style.setProperty('scroll-padding-bottom', `${PAGE_ROOM}px`)
    if (room) page.root.style.setProperty('scroll-padding-top', `${room}px`)
    page.place(top)
    page.control.focus()
    clearFocusedControl(page.control)
    const at = page.control.getBoundingClientRect().top
    expect(at).toBeGreaterThanOrEqual(Math.max(room, SHELL_RING))
    expect(at).toBeLessThan(Math.max(room, SHELL_RING) + 1)
  })

  it('brings a ring cut under a pixel wholly under the top of a page that keeps no room there', () => {
    const page = buildShell({ shell: false })
    page.root.style.setProperty('scroll-padding-bottom', `${PAGE_ROOM}px`)
    page.place(SHELL_RING - 0.6)
    page.control.focus()
    clearFocusedControl(page.control)
    const top = page.control.getBoundingClientRect().top
    expect(top).toBeGreaterThanOrEqual(SHELL_RING)
    expect(top).toBeLessThanOrEqual(SHELL_RING + 1)
  })

  // The control's place in the page is fractional and the browser rounds the offset it scrolls to: on
  // the Ranking, Firefox left the ring of "Minhas ligas" 0.45px short of the room above it.
  it.each([
    { where: 'a page that keeps no room there, scrolled by a whole offset', controlAt: 1000.55, top: 3.55, room: 0 },
    { where: 'a page that keeps no room there, scrolled by a fractional offset', controlAt: 123.5, top: 3.05, room: 0 },
    { where: 'a page that keeps 10px there', controlAt: 1000.55, top: 3.55, room: PAGE_TOP },
  ])('brings a control the top of the window cuts wholly below the room of $where', ({ controlAt, top, room }) => {
    const page = buildShell({ shell: false, controlAt, snap: true })
    if (room) page.root.style.setProperty('scroll-padding-top', `${room}px`)
    page.place(top)
    page.control.focus()
    clearFocusedControl(page.control)
    const at = page.control.getBoundingClientRect().top
    expect(at).toBeGreaterThanOrEqual(Math.max(room, SHELL_RING))
    expect(at).toBeLessThan(Math.max(room, SHELL_RING) + 1)
  })

  it('brings down a control that Shift+Tab leaves over the top of the window beside the desktop rail', () => {
    const page = buildShell({ shell: true, rail: true })
    page.place(-15.6)
    page.control.focus()
    clearFocusedControl(page.control)
    const at = page.control.getBoundingClientRect().top
    expect(at).toBeGreaterThanOrEqual(SHELL_RING)
    expect(at).toBeLessThan(SHELL_RING + 1)
  })

  it.each([
    { where: 'as Chromium and WebKit bring it', top: PAGE_TOP },
    { where: 'with a whole ring 1px under the edge', top: SHELL_RING + 1 },
  ])('leaves a control at the top of the classic page $where', ({ top }) => {
    const page = buildShell({ shell: false })
    page.root.style.setProperty('scroll-padding-top', `${PAGE_TOP}px`)
    page.place(top)
    const at = page.root.scrollTop
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.root.scrollTop).toBe(at)
  })

  it.each([
    { what: 'a control wholly above the window, on its way in', tabIndex: 0, top: -CONTROL - SHELL_RING - 40 },
    { what: 'a box with tabIndex -1 that peeks in at the top', tabIndex: -1, top: -20 },
  ])('does not scroll for $what', ({ tabIndex, top }) => {
    const page = buildShell({ shell: false })
    page.root.style.setProperty('scroll-padding-top', `${PAGE_TOP}px`)
    page.control.tabIndex = tabIndex
    page.place(top)
    const at = page.root.scrollTop
    page.control.focus()
    clearFocusedControl(page.control)
    expect(page.root.scrollTop).toBe(at)
  })

  it('does not scroll for the page box itself', () => {
    const page = buildShell()
    page.place(HEADER.bottom - 10)
    page.app.tabIndex = -1
    page.app.focus()
    clearFocusedControl(page.app)
    expect(page.control.getBoundingClientRect().top).toBe(HEADER.bottom - 10)
  })

  // The same ring drawn on a row around the control (`:has(input:focus-visible)`, 3px + 2px outside
  // the row's 3px border), on the classic page: the edges of the window measure the row and its ring.
  describe('with the ring drawn around the control', () => {
    const BORDER = 3

    function ringOnRow(control: HTMLButtonElement, outline: { style: string; width?: string; offset?: string }): HTMLElement {
      const row = document.createElement('div')
      control.replaceWith(row)
      row.append(control)
      control.style.outlineStyle = 'none'
      row.style.outlineStyle = outline.style
      if (outline.width) row.style.outlineWidth = outline.width
      if (outline.offset) row.style.outlineOffset = outline.offset
      row.getBoundingClientRect = () => {
        const box = control.getBoundingClientRect()
        return rect(box.top - BORDER, box.bottom + BORDER)
      }
      return row
    }

    const SOLID = { style: 'solid', width: '3px', offset: '2px' }

    it.each([
      { edge: 'bottom', rowTop: VIEW - CONTROL - 2 * BORDER - SHELL_RING + 2 },
      { edge: 'top', rowTop: SHELL_RING - 3 },
    ])('brings a row whose ring the $edge of the window cuts by 2-3px wholly inside it', ({ edge, rowTop }) => {
      const page = buildShell({ shell: false })
      const row = ringOnRow(page.control, SOLID)
      page.place(rowTop + BORDER)
      page.control.focus()
      clearFocusedControl(page.control)
      const box = row.getBoundingClientRect()
      if (edge === 'bottom') expect(box.bottom).toBe(VIEW - SHELL_RING)
      else expect(box.top).toBe(SHELL_RING)
    })

    // A part of the row itself, pinned beside the field (a sticky suffix), is not a cover over it: a
    // row whose ring clears the bottom of the window stays where it is, inside the room the page keeps.
    it('leaves a row whose ring clears the bottom of the window where it is, with a pinned part of the row over the field', () => {
      const page = buildShell({ shell: false })
      page.root.style.setProperty('scroll-padding-bottom', `${PAGE_ROOM}px`)
      const row = ringOnRow(page.control, SOLID)
      const suffix = document.createElement('span')
      suffix.style.position = 'sticky'
      row.append(suffix)
      page.place(VIEW - SHELL_RING - 3 - BORDER - CONTROL)
      const below = document.elementFromPoint
      document.elementFromPoint = (x: number, y: number) => {
        const box = row.getBoundingClientRect()
        return y >= box.top && y < box.bottom ? suffix : below.call(document, x, y)
      }
      const at = page.root.scrollTop
      page.control.focus()
      clearFocusedControl(page.control)
      expect(page.root.scrollTop).toBe(at)
    })

    it.each([
      { what: "the browser's own ring", outline: { style: 'auto' }, top: AUTO_RING_REACH },
      { what: 'no ring (solid, 0px wide)', outline: { style: 'solid', width: '0px', offset: '2px' }, top: 1 },
    ])('measures a row that draws $what over the top of the window by what it draws', ({ outline, top }) => {
      const page = buildShell({ shell: false })
      const row = ringOnRow(page.control, outline)
      page.place(1 + BORDER)
      page.control.focus()
      clearFocusedControl(page.control)
      expect(row.getBoundingClientRect().top).toBe(top)
    })

    it('measures the control, not the body, when only the body draws a ring', () => {
      const page = buildShell({ shell: false })
      page.control.style.outlineStyle = 'none'
      withRing(document.body as HTMLButtonElement)
      page.place(-2)
      page.control.focus()
      clearFocusedControl(page.control)
      document.body.removeAttribute('style')
      expect(page.control.getBoundingClientRect().top).toBe(0)
    })
  })
})

describe('clearFocusedControl with a passing notice over the sheet', () => {
  it('leaves the sheet where it is for a toast fixed outside the dialog', () => {
    const sheet = buildSheet()
    // The control (250–294) is clear of the head and the foot; a toast of the page covers it.
    placeButton(sheet, 8, 250)
    overlay({ top: 240, bottom: 300 })
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before)
  })

  it('leaves the sheet where it is for a bar of the page marked as a cover of a page part', () => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 250)
    overlay({ top: 240, bottom: 300 }).setAttribute('data-focus-cover', '')
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before)
  })

  it.each([
    ['role=status', (node: HTMLElement) => node.setAttribute('role', 'status')],
    ['role=alert', (node: HTMLElement) => node.setAttribute('role', 'alert')],
    ['aria-live=polite', (node: HTMLElement) => node.setAttribute('aria-live', 'polite')],
    ['aria-live=assertive', (node: HTMLElement) => node.setAttribute('aria-live', 'assertive')],
    ['aria-live=POLITE', (node: HTMLElement) => node.setAttribute('aria-live', 'POLITE')],
  ])('leaves the sheet where it is for a live region of the dialog (%s) over the control', (_name, mark) => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 420)
    // A notice pinned at the bottom of the sheet, over the control's lower half (440–464 of 420–464).
    mark(overlay({ top: 440, bottom: 470 }, 'fixed', sheet.dialog))
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before)
  })

  it('still clears the control of a sticky foot that holds a live counter', () => {
    const sheet = buildSheet()
    // CRIAR SALA (420–464) under the foot (440), where a "3 selected" status line answers the point.
    placeButton(sheet, 8, 420)
    const counter = document.createElement('span')
    counter.setAttribute('role', 'status')
    sheet.foot.append(counter)
    const below = document.elementFromPoint
    document.elementFromPoint = (x: number, y: number) =>
      y >= FOOT.top && y < FOOT.top + 40 ? counter : below.call(document, x, y)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop - before).toBe(24 + FOCUS_CLEARANCE_GAP)
  })

  it('still clears the control of a pinned part of the dialog with aria-live="off"', () => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 250)
    overlay({ top: 280, bottom: 300 }, 'sticky', sheet.dialog).setAttribute('aria-live', 'off')
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    // The part covers the control's bottom (280-294 of 250-294) and reaches past it: a foot, though
    // it sits in the upper half of the area. The control goes up above it.
    expect(sheet.area.scrollTop).toBe(before + (294 - 280) + FOCUS_CLEARANCE_GAP)
  })

  it('leaves the sheet where it is for a fixed toast inside a live region of the dialog', () => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 420)
    // The live region is a plain wrapper; the toast it announces is fixed inside it.
    const region = document.createElement('div')
    region.setAttribute('role', 'status')
    sheet.dialog.append(region)
    overlay({ top: 440, bottom: 470 }, 'fixed', region)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before)
  })

  // `aria-live` with an empty or unknown value is `off` for the browser: no live region, so a fixed
  // part of the dialog that carries it is a part that stays put, like any other.
  it.each([
    ['aria-live=""', ''],
    ['aria-live="OFF"', 'OFF'],
    ['aria-live="loud"', 'loud'],
  ])('still clears the control of a fixed part of the dialog with %s', (_name, value) => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 250)
    overlay({ top: 280, bottom: 300 }, 'fixed', sheet.dialog).setAttribute('aria-live', value)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before + (294 - 280) + FOCUS_CLEARANCE_GAP)
  })

  // A sticky foot whose own root is the live region (a running total announced as it changes) stays
  // in its scroll area: it is still a foot, and the control goes up above it.
  it.each([
    ['role=status', (node: HTMLElement) => node.setAttribute('role', 'status')],
    ['aria-live=polite', (node: HTMLElement) => node.setAttribute('aria-live', 'polite')],
  ])('still clears the control of a sticky foot whose root has %s', (_name, mark) => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 250)
    mark(overlay({ top: 280, bottom: 300 }, 'sticky', sheet.area))
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before + (294 - 280) + FOCUS_CLEARANCE_GAP)
  })

  it('still leaves the sheet where it is for a sticky part inside a fixed toast of the dialog', () => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 420)
    // A toast fixed over the sheet with a sticky line of its own: the toast as a whole goes away.
    const toast = document.createElement('div')
    toast.style.position = 'fixed'
    toast.setAttribute('role', 'status')
    sheet.dialog.append(toast)
    overlay({ top: 440, bottom: 470 }, 'sticky', toast)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before)
  })
})

describe('clearFocusedControl with a cover over one corner of the control', () => {
  it('brings up a control whose right corner alone is under a pinned box of the foot', () => {
    const sheet = buildSheet()
    // The control (380–424) is above the foot (440); a sticky badge from x 350 reaches up to 400.
    placeButton(sheet, 8, 380)
    overlay({ top: 400, bottom: FOOT.bottom, left: 350 }, 'sticky', sheet.area)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    // The least scroll that clears it: its bottom goes the gap above the badge, no further.
    expect(sheet.area.scrollTop - before).toBe(424 - 400 + FOCUS_CLEARANCE_GAP)
    expect(sheet.buttons[8].getBoundingClientRect().bottom).toBe(400 - FOCUS_CLEARANCE_GAP)
  })

  it('brings down a control whose left corner alone is under a pinned box of the head', () => {
    const sheet = buildSheet()
    // The control (180–224) is below the head (160); a sticky box over x 0–40 reaches down to 200.
    placeButton(sheet, 8, 180)
    overlay({ top: HEAD.top, bottom: 200, right: 40 }, 'sticky', sheet.area)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(before - sheet.area.scrollTop).toBe(200 - 180 + FOCUS_CLEARANCE_GAP)
  })
})

// WebKit at 360/390, right after a scroll: its overlay scrollbar answers elementFromPoint with the
// scroll area itself in a 17px strip along the area's right edge (x 373-390 here), over whatever is
// drawn there, and the area holds the control, so a probe there sees no cover. The options of the
// campaign ticket and the actions of the account sheet are 14-16px in from that edge.
const STRIP_START = 390 - 17

function withOverlayScrollbar(sheet: Sheet, button: HTMLButtonElement, inset: number): void {
  Object.defineProperty(sheet.area, 'clientWidth', { configurable: true, get: () => 390 })
  Object.defineProperty(sheet.area, 'clientLeft', { configurable: true, get: () => 0 })
  const own = button.getBoundingClientRect.bind(button)
  button.getBoundingClientRect = () => {
    const box = own()
    return { ...box, left: inset, right: 390 - inset, x: inset, width: 390 - 2 * inset, toJSON: () => ({}) } as DOMRect
  }
  const below = document.elementFromPoint
  document.elementFromPoint = (x: number, y: number) =>
    x >= STRIP_START && y >= AREA_TOP && y < AREA_TOP + AREA_HEIGHT ? sheet.area : below.call(document, x, y)
}

describe('clearFocusedControl next to the overlay scrollbar of WebKit', () => {
  it('looks left of the whole strip the bar takes', () => {
    expect(OVERLAY_SCROLLBAR_STRIP).toBeGreaterThan(390 - STRIP_START)
  })

  it.each([14, 15, 16])('brings up a control %ipx in from the edge whose right corner alone is under a pinned box of the foot', (inset) => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 380)
    // A badge over the control's right corner (from x 360), reaching up to 400 over the control (380-424).
    overlay({ top: 400, bottom: FOOT.bottom, left: 360 }, 'sticky', sheet.area)
    withOverlayScrollbar(sheet, withRing(sheet.buttons[8]), inset)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop - before).toBe(424 - 400 + FOCUS_CLEARANCE_GAP)
  })

  it.each([14, 15, 16])('brings down a control %ipx in from the edge whose right corner alone is under a pinned box of the head', (inset) => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 180)
    overlay({ top: HEAD.top, bottom: 200, left: 360 }, 'sticky', sheet.area)
    withOverlayScrollbar(sheet, withRing(sheet.buttons[8]), inset)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(before - sheet.area.scrollTop).toBe(200 - 180 + FOCUS_CLEARANCE_GAP)
  })

  it('leaves a control clear of the badge where it is, strip or not', () => {
    const sheet = buildSheet()
    placeButton(sheet, 8, 250)
    overlay({ top: 400, bottom: FOOT.bottom, left: 360 }, 'sticky', sheet.area)
    withOverlayScrollbar(sheet, withRing(sheet.buttons[8]), 14)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(sheet.area.scrollTop).toBe(before)
  })
})

// CRIAR SALA at 360/390: its scroll area runs on under the fixed foot, so the middle of the area is
// lower than the middle of the part in view. A badge on the lower left corner of a league above that
// middle was taken for a head, and the sheet went 64-76px the wrong way. Here the area's middle is
// at 300.
describe('clearFocusedControl telling a head from a foot by the side of the control', () => {
  it.each([
    ['inside the control', 280, 294],
    ['past its bottom', 280, 310],
  ])('brings up a control with a badge on its lower left corner %s, above the middle of the area', (_name, top, bottom) => {
    const sheet = buildSheet()
    // The control at 250-294.
    placeButton(sheet, 8, 250)
    overlay({ top, bottom, right: 40 }, 'sticky', sheet.area)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    // The least scroll: the control's bottom goes the gap above the badge's top.
    expect(sheet.area.scrollTop - before).toBe(294 - top + FOCUS_CLEARANCE_GAP)
  })

  it.each([
    ['inside the control', 320, 336],
    ['past its top', 310, 340],
  ])('brings down a control with a badge on its upper left corner %s, below the middle of the area', (_name, top, bottom) => {
    const sheet = buildSheet()
    // The control at 320-364.
    placeButton(sheet, 8, 320)
    overlay({ top, bottom, right: 40 }, 'sticky', sheet.area)
    const before = sheet.area.scrollTop
    sheet.buttons[8].focus()
    clearFocusedControl(sheet.buttons[8])
    expect(before - sheet.area.scrollTop).toBe(bottom - 320 + FOCUS_CLEARANCE_GAP)
  })
})

// Tab brings a control in from below only until its bottom meets the bottom edge of the area, which
// is also the bottom of a sticky `bottom: 0` foot (CRIAR SALA's CTA on a phone, the actions of the
// Home setup). Firefox and WebKit leave it a little past that edge. The foot then reaches past the
// control's top only, as a head would: the edge it sits on says it is a foot.
describe('clearFocusedControl with a control brought in from below a sticky bottom: 0 foot', () => {
  it.each([
    ['flush with the bottom of the foot', 456, BUTTON_HEIGHT],
    ['past the bottom of the foot', 470, BUTTON_HEIGHT],
    ['taller than the foot', 430, 100],
  ])('brings up a control %s until it clears the foot', (_name, top, height) => {
    const sheet = buildSheet()
    placeButton(sheet, 8, top)
    const button = sheet.buttons[8]
    const atRest = AREA_TOP + ROW + 8 * ROW
    button.getBoundingClientRect = () => rect(atRest - sheet.area.scrollTop, atRest - sheet.area.scrollTop + height)
    const before = sheet.area.scrollTop
    button.focus()
    clearFocusedControl(button)
    expect(sheet.area.scrollTop - before).toBe(top + height - FOOT.top + FOCUS_CLEARANCE_GAP)
    expect(button.getBoundingClientRect().bottom).toBe(FOOT.top - FOCUS_CLEARANCE_GAP)
  })

  it('still brings down a control under a sticky top: 0 head that ends past the control', () => {
    const sheet = buildSheet()
    // Shift+Tab mirror: the control's top meets the top edge, the head's top, and the head reaches
    // past the control's bottom only.
    placeButton(sheet, 8, AREA_TOP)
    const button = sheet.buttons[8]
    const atRest = AREA_TOP + ROW + 8 * ROW
    button.getBoundingClientRect = () => rect(atRest - sheet.area.scrollTop, atRest - sheet.area.scrollTop + 30)
    button.focus()
    clearFocusedControl(button)
    expect(button.getBoundingClientRect().top).toBe(HEAD.bottom + FOCUS_CLEARANCE_GAP)
  })
})

// The Pix gift at 390x664 in PT: a sheet with no sticky part, scrolling 20-636, whose copy-paste
// code (a 69px textarea) the browser's own focus scroll left at 606-675, its caret line in view and
// the rest under the bottom edge.
const PANEL = { top: 20, bottom: 636 }
const CODE_HEIGHT = 69
const PANEL_CONTENT = 869

function buildGiftSheet(codeTopAtRest: number) {
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  const panel = document.createElement('div')
  panel.style.overflowY = 'auto'
  const code = document.createElement('textarea')
  code.readOnly = true
  panel.append(code)
  dialog.append(panel)
  document.body.append(dialog)
  let scrollTop = 0
  const height = PANEL.bottom - PANEL.top
  Object.defineProperty(panel, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, PANEL_CONTENT - height))
    },
  })
  Object.defineProperty(panel, 'scrollHeight', { configurable: true, get: () => PANEL_CONTENT })
  Object.defineProperty(panel, 'clientHeight', { configurable: true, get: () => height })
  panel.getBoundingClientRect = () => rect(PANEL.top, PANEL.bottom)
  code.getBoundingClientRect = () => rect(codeTopAtRest - scrollTop, codeTopAtRest - scrollTop + CODE_HEIGHT)
  document.elementFromPoint = (_x: number, y: number) => {
    const box = code.getBoundingClientRect()
    return y >= box.top && y < box.bottom ? code : panel
  }
  return { panel, code }
}

// The campaign ticket at 360x640 with the sheet scrolled to its top: Tab from CLÁSSICO focuses
// ENCICLOPÉDIA, whose box ends 0.4px over the sticky foot in Firefox (11.4px in Chromium). None of
// the box's own points is under the foot, but its ring (3px + 2px offset) is, 4.6px of it.
function withRing(button: HTMLButtonElement, width = 3, offset = 2): HTMLButtonElement {
  button.style.outlineStyle = 'solid'
  button.style.outlineWidth = `${width}px`
  button.style.outlineOffset = `${offset}px`
  return button
}

describe('clearFocusedControl with the focus ring under a sticky part', () => {
  it('brings up a control whose ring alone is under the sticky foot, as ENCICLOPÉDIA in Firefox', () => {
    const sheet = buildSheet()
    const option = withRing(sheet.buttons[8])
    placeButton(sheet, 8, FOOT.top - 0.4 - BUTTON_HEIGHT)
    const before = sheet.area.scrollTop
    option.focus()
    clearFocusedControl(option)
    const after = option.getBoundingClientRect()
    expect(sheet.area.scrollTop - before).toBeCloseTo(FOCUS_CLEARANCE_GAP - 0.4)
    expect(after.bottom).toBeCloseTo(FOOT.top - FOCUS_CLEARANCE_GAP)
    expect(after.bottom + RING).toBeLessThan(FOOT.top)
  })

  it('leaves a control whose ring clears the foot, as ENCICLOPÉDIA in Chromium', () => {
    for (const above of [11.4, RING + 0.5]) {
      const sheet = buildSheet()
      const option = withRing(sheet.buttons[8])
      placeButton(sheet, 8, FOOT.top - above - BUTTON_HEIGHT)
      const before = sheet.area.scrollTop
      option.focus()
      clearFocusedControl(option)
      expect(sheet.area.scrollTop).toBe(before)
      document.body.replaceChildren()
    }
  })

  it('brings down a control whose ring alone is under the sticky head', () => {
    const sheet = buildSheet()
    const option = withRing(sheet.buttons[8])
    placeButton(sheet, 8, HEAD.bottom + 2)
    option.focus()
    clearFocusedControl(option)
    expect(option.getBoundingClientRect().top).toBe(HEAD.bottom + FOCUS_CLEARANCE_GAP)
  })

  it('keeps the gap from a sticky foot at least as wide as a ring wider than it', () => {
    const sheet = buildSheet()
    const option = withRing(sheet.buttons[8], 6, 4)
    placeButton(sheet, 8, FOOT.top - 1 - BUTTON_HEIGHT)
    option.focus()
    clearFocusedControl(option)
    expect(option.getBoundingClientRect().bottom).toBe(FOOT.top - 10)
  })
})

describe('clearFocusedControl at the edges of a scroll area with no sticky part', () => {
  it('brings the whole copy-paste code of the Pix gift above the bottom edge', () => {
    const { panel, code } = buildGiftSheet(610.45)
    panel.scrollTop = 4
    code.focus()
    clearFocusedControl(code)
    const after = code.getBoundingClientRect()
    expect(after.bottom).toBeCloseTo(PANEL.bottom - FOCUS_CLEARANCE_GAP)
    expect(after.top).toBeGreaterThanOrEqual(PANEL.top)
  })

  it('brings down a control cut by the top edge', () => {
    const { panel, code } = buildGiftSheet(200)
    panel.scrollTop = 200
    code.focus()
    clearFocusedControl(code)
    expect(code.getBoundingClientRect().top).toBe(PANEL.top + FOCUS_CLEARANCE_GAP)
  })

  it('leaves a control with no ring flush with an edge, or less than a pixel over it, where it is', () => {
    for (const bottom of [PANEL.bottom, PANEL.bottom + 0.6]) {
      const { panel, code } = buildGiftSheet(bottom - CODE_HEIGHT + 100)
      panel.scrollTop = 100
      code.focus()
      clearFocusedControl(code)
      expect(panel.scrollTop).toBe(100)
      document.body.replaceChildren()
    }
  })
})

// The account sheet at 360x640: its scroll area ends at y 590, right above the foot (a sibling of
// the area, not a sticky part). Its actions are 44px buttons with a 3px ring 2px out (5px past the
// box). Firefox scrolls nothing when Tab focuses a button that is partly in view, and no browser
// scrolls for a button that is in view when only its ring is cut.
const ACCOUNT = { top: 95, bottom: 590 }
const ACTION_HEIGHT = 44
const ACCOUNT_CONTENT = 1200
const RING = 3 + 2

function buildAccountSheet(actionTopAtRest: number, ring = true) {
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  const area = document.createElement('div')
  area.style.overflowY = 'auto'
  const action = document.createElement('button')
  action.textContent = 'PRESENTEAR UM AMIGO'
  if (ring) {
    action.style.outlineStyle = 'solid'
    action.style.outlineWidth = '3px'
    action.style.outlineOffset = '2px'
  }
  area.append(action)
  dialog.append(area)
  document.body.append(dialog)
  let scrollTop = 0
  const height = ACCOUNT.bottom - ACCOUNT.top
  Object.defineProperty(area, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, ACCOUNT_CONTENT - height))
    },
  })
  Object.defineProperty(area, 'scrollHeight', { configurable: true, get: () => ACCOUNT_CONTENT })
  Object.defineProperty(area, 'clientHeight', { configurable: true, get: () => height })
  area.getBoundingClientRect = () => rect(ACCOUNT.top, ACCOUNT.bottom)
  action.getBoundingClientRect = () => rect(actionTopAtRest - scrollTop, actionTopAtRest - scrollTop + ACTION_HEIGHT)
  document.elementFromPoint = (_x: number, y: number) => {
    const box = action.getBoundingClientRect()
    return y >= box.top && y < box.bottom ? action : area
  }
  // The action sits `under` px below the bottom edge (negative: above it) with the area at scrollTop 300.
  const placeUnder = (under: number) => {
    area.scrollTop = 300
    actionTopAtRest = ACCOUNT.bottom + under - ACTION_HEIGHT + 300
  }
  return { area, action, placeUnder }
}

describe('clearFocusedControl with the focus ring at an edge of the scroll area', () => {
  it('brings an action of the account sheet 2px or 20px under the edge up, ring and all', () => {
    for (const under of [2, 20]) {
      const { area, action, placeUnder } = buildAccountSheet(0)
      placeUnder(under)
      action.focus()
      clearFocusedControl(action)
      const box = action.getBoundingClientRect()
      expect(box.bottom).toBe(ACCOUNT.bottom - FOCUS_CLEARANCE_GAP)
      expect(box.bottom + RING).toBeLessThan(ACCOUNT.bottom)
      expect(area.scrollTop).toBe(300 + under + FOCUS_CLEARANCE_GAP)
      document.body.replaceChildren()
    }
  })

  it('brings up an action that is in view but whose ring the edge cuts', () => {
    for (const under of [0, 0.6, -2, -4]) {
      const { action, placeUnder } = buildAccountSheet(0)
      placeUnder(under)
      action.focus()
      clearFocusedControl(action)
      expect(action.getBoundingClientRect().bottom).toBeCloseTo(ACCOUNT.bottom - FOCUS_CLEARANCE_GAP)
      document.body.replaceChildren()
    }
  })

  it('leaves an action whose ring has room, as scroll-padding-bottom: 8px leaves it in Chromium and WebKit', () => {
    for (const under of [-8, -4.5]) {
      const { area, action, placeUnder } = buildAccountSheet(0)
      placeUnder(under)
      action.focus()
      clearFocusedControl(action)
      expect(area.scrollTop).toBe(300)
      document.body.replaceChildren()
    }
  })

  it('brings down an action whose ring the top edge cuts', () => {
    const { area, action } = buildAccountSheet(300 + ACCOUNT.top + 1)
    area.scrollTop = 300
    action.focus()
    clearFocusedControl(action)
    expect(action.getBoundingClientRect().top).toBe(ACCOUNT.top + FOCUS_CLEARANCE_GAP)
  })

  it('does not scroll for the ring of a control in a sticky head, which scrolling does not move', () => {
    const { area, action } = buildAccountSheet(0)
    const head = document.createElement('div')
    head.style.position = 'sticky'
    area.prepend(head)
    head.append(action)
    // A control of a sticky head, like the close button of the account sheet. It sits 4px under the
    // top edge here, so its 5px ring runs 1px past it: scrolling still would not bring it in.
    action.getBoundingClientRect = () => rect(ACCOUNT.top + 4, ACCOUNT.top + 4 + ACTION_HEIGHT)
    area.scrollTop = 215
    action.focus()
    clearFocusedControl(action)
    expect(area.scrollTop).toBe(215)
  })

  // The account sheet draws the ring of its e-mail field on the row around it (3px border, then a
  // 3px outline 2px out). Chromium brought the field 7.7px from the bottom edge, and the row's ring
  // ran 0.22px (390x460) or 0.31px (1366x460) past it, where the code field, which draws its own, kept 3px.
  describe('drawn on a row around the control', () => {
    const BORDER = 3

    function ringOnRow(sheet: ReturnType<typeof buildAccountSheet>): HTMLElement {
      const row = document.createElement('div')
      row.style.outlineStyle = 'solid'
      row.style.outlineWidth = '3px'
      row.style.outlineOffset = '2px'
      sheet.action.replaceWith(row)
      row.append(sheet.action)
      row.getBoundingClientRect = () => {
        const box = sheet.action.getBoundingClientRect()
        return rect(box.top - BORDER, box.bottom + BORDER)
      }
      return row
    }

    it.each([0.22, 0.31])('brings up a row whose ring the bottom edge cuts by %spx, as far as the code field', (cut) => {
      const sheet = buildAccountSheet(0, false)
      const row = ringOnRow(sheet)
      sheet.placeUnder(cut - RING - BORDER)
      sheet.action.focus()
      clearFocusedControl(sheet.action)
      expect(row.getBoundingClientRect().bottom).toBeCloseTo(ACCOUNT.bottom - FOCUS_CLEARANCE_GAP)
      expect(sheet.area.scrollTop).toBeCloseTo(300 + cut - RING + FOCUS_CLEARANCE_GAP)
    })

    it('brings down a row whose ring the top edge cuts by 0.2px', () => {
      const sheet = buildAccountSheet(300 + ACCOUNT.top + BORDER + RING - 0.2, false)
      const row = ringOnRow(sheet)
      sheet.area.scrollTop = 300
      sheet.action.focus()
      clearFocusedControl(sheet.action)
      expect(row.getBoundingClientRect().top).toBeCloseTo(ACCOUNT.top + FOCUS_CLEARANCE_GAP)
    })

    it('leaves a row whose ring stays inside the edge, or is cut by less than a tenth of a pixel', () => {
      for (const cut of [-3, 0, 0.05]) {
        const sheet = buildAccountSheet(0, false)
        ringOnRow(sheet)
        sheet.placeUnder(cut - RING - BORDER)
        sheet.action.focus()
        clearFocusedControl(sheet.action)
        expect(sheet.area.scrollTop).toBe(300)
        document.body.replaceChildren()
      }
    })
  })

  it('keeps the gap at least as wide as a ring wider than it', () => {
    const { area, action, placeUnder } = buildAccountSheet(0)
    action.style.outlineWidth = '6px'
    action.style.outlineOffset = '4px'
    placeUnder(0)
    action.focus()
    clearFocusedControl(action)
    expect(action.getBoundingClientRect().bottom).toBe(ACCOUNT.bottom - 10)
    expect(area.scrollTop).toBe(310)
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

  it('leaves a text field focused by a tap where the browser put it, though it matches :focus-visible', () => {
    const flush = runFrames()
    const gift = buildGiftSheet(610.45)
    gift.panel.scrollTop = 4
    vi.spyOn(gift.code, 'matches').mockImplementation((selector) => selector === ':focus-visible')
    gift.code.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    gift.code.focus()
    flush()
    expect(gift.panel.scrollTop).toBe(4)

    gift.code.blur()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    gift.code.focus()
    flush()
    expect(gift.panel.scrollTop).toBeGreaterThan(4)
  })

  it('brings up a control of the classic page that Firefox leaves cut by the bottom of the window on Tab, and not on a tap', () => {
    const flush = runFrames()
    const root = document.documentElement
    const VIEW = 844
    let scrollTop = 0
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => root })
    Object.defineProperty(root, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = Math.max(0, value) } })
    Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => VIEW })
    root.style.setProperty('scroll-padding-bottom', '10px')
    try {
      const card = withRing(document.createElement('button'))
      document.body.append(card)
      // A Home card whose box ends 3px past the window, its ring 8px.
      card.getBoundingClientRect = () => rect(VIEW - 41 - scrollTop, VIEW + 3 - scrollTop)
      vi.spyOn(card, 'matches').mockImplementation((selector) => selector === ':focus-visible')
      card.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      card.focus()
      flush()
      expect(scrollTop).toBe(0)

      card.blur()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      card.focus()
      expect(scrollTop).toBe(0)
      flush()
      expect(card.getBoundingClientRect().bottom).toBe(VIEW - 10)
    } finally {
      delete (document as { scrollingElement?: unknown }).scrollingElement
      delete (root as { scrollTop?: unknown }).scrollTop
      delete (root as { clientHeight?: unknown }).clientHeight
      root.style.removeProperty('scroll-padding-bottom')
    }
  })

  it('leaves a smooth scrollIntoView running for a section the Home menu focuses while it peeks in at the bottom of the window', () => {
    const flush = runFrames()
    const root = document.documentElement
    const VIEW = 844
    let scrollTop = 0
    const instant = vi.fn((options: ScrollToOptions) => { scrollTop = Math.max(0, options.top ?? scrollTop) })
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => root })
    Object.defineProperty(root, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = Math.max(0, value) } })
    Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => VIEW })
    Object.defineProperty(root, 'scrollTo', { configurable: true, value: instant })
    root.style.setProperty('scroll-padding-bottom', '10px')
    try {
      // `#campeonatos` with the page at the top: its top at 827 on a 844px window, its ring 5px.
      const section = document.createElement('section')
      section.tabIndex = -1
      section.style.outlineStyle = 'solid'
      section.style.outlineWidth = '3px'
      section.style.outlineOffset = '2px'
      document.body.append(section)
      section.getBoundingClientRect = () => rect(827 - scrollTop, 1427 - scrollTop)
      vi.spyOn(section, 'matches').mockImplementation((selector) => selector === ':focus-visible')
      // The browser runs the smooth scroll over the next frames: nothing has moved yet.
      const smooth = vi.fn()
      section.scrollIntoView = smooth
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      section.scrollIntoView({ behavior: 'smooth', block: 'start' })
      section.focus({ preventScroll: true })
      flush()
      expect(smooth).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
      expect(instant).not.toHaveBeenCalled()
      expect(scrollTop).toBe(0)
    } finally {
      delete (document as { scrollingElement?: unknown }).scrollingElement
      delete (root as { scrollTop?: unknown }).scrollTop
      delete (root as { clientHeight?: unknown }).clientHeight
      delete (root as { scrollTo?: unknown }).scrollTo
      root.style.removeProperty('scroll-padding-bottom')
    }
  })

  it('scrolls the account sheet on Tab where Firefox leaves an action 2px under the edge, and not on a tap', () => {
    const flush = runFrames()
    const sheet = buildAccountSheet(0)
    sheet.placeUnder(2)
    vi.spyOn(sheet.action, 'matches').mockImplementation((selector) => selector === ':focus-visible')
    sheet.action.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    sheet.action.focus()
    flush()
    expect(sheet.area.scrollTop).toBe(300)

    sheet.action.blur()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    sheet.action.focus()
    expect(sheet.area.scrollTop).toBe(300)
    flush()
    expect(sheet.action.getBoundingClientRect().bottom + RING).toBeLessThan(ACCOUNT.bottom)
    expect(sheet.area.scrollTop).toBe(300 + 2 + FOCUS_CLEARANCE_GAP)
  })
})
