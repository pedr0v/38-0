// @vitest-environment jsdom
//
// The page behind a sheet while a text field of the sheet has the focus (src/sheetPageHold.ts).
//
// iOS Safari scrolls the page to bring a focused field to the middle of the free part of the
// screen, even a field of a fixed sheet. In the room chat each focus took the room behind the sheet
// 280px further down (QA of #265, Safari of the iOS simulator: scrollY 0, 280, 560, 840), and the
// room came back scrolled to its end.
//
// jsdom has no layout and no scroll, so the page here is a model: a document with a length, a
// window with a height, and a browser that moves the page on a focus as far as the document lets
// it. The length follows the styles the sheet sets, by the rule of CSS (a body that clips its
// content at a height, under a root whose overflow is not `visible`, ends the document there). The
// real browsers are measured in the PR.
import './dom-setup'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { OverlaySheet } from '../src/components/OverlaySheet'
import { useScreenScroll } from '../src/screenScroll'

const WINDOW = 714
const DOCUMENT = 3000
// How far iOS Safari moved the page on each focus of the chat field.
const FOCUS_SCROLL = 280
// `100vh` in iOS Safari: the window with its toolbars folded, taller than the window the page has
// while they show (754px against 714px, iPhone 17 of the simulator).
const LARGE_VIEWPORT = 754

interface PageModel {
  y: number
  scrollTo: Mock<(x: number, y: number) => void>
  /** Where the document ends now. */
  length(): number
  /** What iOS Safari does when a field gets the focus: the page goes down, if there is page left. */
  browserScrollsOnFocus(): void
}

let restorePage: (() => void) | null = null

interface PageOptions {
  clip?: boolean
  /** The `min-height` the style sheet of the page gives the body (src/index.css: `100vh`). */
  bodyMinHeight?: number
}

function pageModel(startY: number, { clip = true, bodyMinHeight }: PageOptions = {}): PageModel {
  const root = document.documentElement
  const body = document.body
  const sheet = document.createElement('style')
  if (bodyMinHeight !== undefined) {
    sheet.textContent = `body { min-height: ${bodyMinHeight}px; }`
    document.head.append(sheet)
  }
  const model: PageModel = {
    y: startY,
    scrollTo: vi.fn<(x: number, y: number) => void>(),
    length() {
      const bodyClips = root.style.overflow !== '' && root.style.overflow !== 'visible' && body.style.overflow === 'clip'
      const height = Number.parseFloat(body.style.height)
      if (!bodyClips || !Number.isFinite(height)) return DOCUMENT
      // A `min-height` above the height wins: the body, and the document with it, goes that far.
      const minHeight = Number.parseFloat(getComputedStyle(body).minHeight)
      return Math.min(DOCUMENT, Math.max(height, Number.isFinite(minHeight) ? minHeight : 0))
    },
    browserScrollsOnFocus() {
      const to = Math.min(model.y + FOCUS_SCROLL, model.length() - WINDOW)
      if (to === model.y) return
      model.y = to
      window.dispatchEvent(new Event('scroll'))
    },
  }
  const spies = [
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(0),
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => model.y),
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(WINDOW),
    vi.spyOn(root, 'clientHeight', 'get').mockReturnValue(WINDOW),
    vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -model.y, 402, model.length())),
    vi.spyOn(window, 'scrollTo').mockImplementation(((x: number, y: number) => {
      model.scrollTo(x, y)
      model.y = Math.max(0, Math.min(y, model.length() - WINDOW))
    }) as typeof window.scrollTo),
  ]
  vi.stubGlobal('CSS', { supports: (property: string, value: string) => clip && property === 'overflow' && value === 'clip' })
  restorePage = () => {
    for (const spy of spies) spy.mockRestore()
    vi.unstubAllGlobals()
    root.style.overflow = ''
    body.style.overflow = ''
    body.style.height = ''
    body.style.minHeight = ''
    sheet.remove()
  }
  return model
}

afterEach(() => {
  restorePage?.()
  restorePage = null
})

function ChatSheet({ open = true, labelledBy = 'chat-title' }: { open?: boolean; labelledBy?: string }) {
  return (
    <OverlaySheet
      open={open}
      onClose={() => {}}
      desktop="drawer"
      labelledBy={labelledBy}
      footer={<input aria-label="Mensagem" placeholder="Mandar mensagem..." />}
    >
      <h2 id={labelledBy}>Chat da sala</h2>
      <button type="button">Fechar</button>
      <textarea aria-label="Denúncia" />
      <input type="checkbox" aria-label="Filtro" />
    </OverlaySheet>
  )
}

const field = () => screen.getByRole('textbox', { name: 'Mensagem' })

function focusAsOnIos(node: HTMLElement, page: PageModel): void {
  node.focus()
  page.browserScrollsOnFocus()
}

describe('the page behind a sheet whose text field has the focus', () => {
  it('stays where it was at every focus of the chat field (it went down 280px each time)', () => {
    const page = pageModel(120)
    render(<ChatSheet />)

    for (let focus = 0; focus < 4; focus += 1) {
      focusAsOnIos(field(), page)
      expect(page.y).toBe(120)
      field().blur()
      expect(page.y).toBe(120)
    }
    // The page was given nowhere to go: nothing had to pull it back.
    expect(page.scrollTo).not.toHaveBeenCalled()
  })

  it('stays at the top of a page whose body is at least one large viewport tall (it went down 40px there)', () => {
    // Up to 40px from the top the bottom of the window is above the 754px of the body's
    // `min-height: 100vh`: the document ended there, 40px below the window, and each focus took the
    // room that far down (QA of this fix, Safari of the iOS simulator: scrollY 0, 40, 0, 40).
    for (const startY of [0, 25, LARGE_VIEWPORT - WINDOW]) {
      const page = pageModel(startY, { bodyMinHeight: LARGE_VIEWPORT })
      const view = render(<ChatSheet />)

      for (let focus = 0; focus < 3; focus += 1) {
        focusAsOnIos(field(), page)
        expect(page.y).toBe(startY)
        expect(page.length()).toBe(startY + WINDOW)
        field().blur()
        expect(page.y).toBe(startY)
        expect(page.length()).toBe(DOCUMENT)
      }
      expect(page.scrollTo).not.toHaveBeenCalled()

      // Closed with the field focused: the body is as tall as its style sheet says again.
      focusAsOnIos(field(), page)
      view.rerender(<ChatSheet open={false} />)
      expect(page.y).toBe(startY)
      expect(document.body.style.minHeight).toBe('')
      expect(getComputedStyle(document.body).minHeight).toBe(`${LARGE_VIEWPORT}px`)
      view.unmount()
      restorePage?.()
    }
  })

  it('ends the document at the bottom of the window while the field has the focus, and only then', () => {
    const page = pageModel(120)
    document.body.style.height = 'auto'
    document.body.style.minHeight = '12px'
    render(<ChatSheet />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fechar' }))
    expect(page.length()).toBe(DOCUMENT)
    expect(document.documentElement.style.overflow).toBe('')

    field().focus()
    expect(page.length()).toBe(120 + WINDOW)
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(document.body.style.overflow).toBe('clip')
    expect(document.body.style.minHeight).toBe('0px')

    // From one field of the sheet to another the document keeps the same end.
    screen.getByRole('textbox', { name: 'Denúncia' }).focus()
    expect(page.length()).toBe(120 + WINDOW)

    // The focus leaves the fields: the page has its length and the lock of the sheet again.
    screen.getByRole('button', { name: 'Fechar' }).focus()
    expect(page.length()).toBe(DOCUMENT)
    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.body.style.height).toBe('auto')
    expect(document.body.style.minHeight).toBe('12px')
  })

  it('never pulls the page while the field has the focus: the keyboard needs that scroll', () => {
    // A browser without `overflow: clip` gets no end of the document, so the page moves.
    const page = pageModel(120, { clip: false })
    render(<ChatSheet />)

    focusAsOnIos(field(), page)
    expect(page.y).toBe(400)
    window.dispatchEvent(new Event('scroll'))
    expect(page.scrollTo).not.toHaveBeenCalled()

    // It comes back when the field loses the focus, and the next focus starts from the same place.
    field().blur()
    expect(page.scrollTo).toHaveBeenLastCalledWith(0, 120)
    expect(page.y).toBe(120)
    focusAsOnIos(field(), page)
    expect(page.y).toBe(400)
    screen.getByRole('button', { name: 'Fechar' }).focus()
    expect(page.y).toBe(120)
  })

  it('gives the room back where it was when the sheet is closed with the field focused', () => {
    for (const clip of [true, false]) {
      const page = pageModel(120, { clip })
      document.body.style.overflow = 'auto'
      const view = render(<ChatSheet />)
      focusAsOnIos(field(), page)

      // A drag on the handle: the field leaves the page with its sheet, and no focus event comes.
      view.rerender(<ChatSheet open={false} />)
      expect(page.y).toBe(120)
      expect(page.length()).toBe(DOCUMENT)
      expect(document.documentElement.style.overflow).toBe('')
      expect(document.body.style.overflow).toBe('auto')
      expect(document.body.style.height).toBe('')
      view.unmount()
      restorePage?.()
    }
  })

  it('leaves the page alone when the focus is not on a text field of a sheet', () => {
    const page = pageModel(0)
    render(<><input aria-label="Busca" /><ChatSheet /></>)

    // The sheet opens with the focus on its first button; a checkbox is not a text field.
    page.browserScrollsOnFocus()
    expect(page.y).toBe(280)
    focusAsOnIos(screen.getByRole('checkbox', { name: 'Filtro' }), page)
    expect(page.y).toBe(560)
    // A field of the page, outside every sheet.
    focusAsOnIos(screen.getByRole('textbox', { name: 'Busca' }), page)
    expect(page.y).toBe(840)

    expect(page.length()).toBe(DOCUMENT)
    expect(page.scrollTo).not.toHaveBeenCalled()
  })

  it('watches nothing once the last sheet is closed', () => {
    const page = pageModel(0)
    const view = render(<><input aria-label="Busca" /><ChatSheet /></>)
    view.rerender(<><input aria-label="Busca" /><ChatSheet open={false} /></>)

    // A stray `.overlay-sheet` (an old dialog that borrowed the class) is nobody's sheet now.
    const stray = document.createElement('div')
    stray.className = 'overlay-sheet'
    stray.innerHTML = '<input aria-label="Solto" />'
    document.body.append(stray)
    try {
      focusAsOnIos(screen.getByRole('textbox', { name: 'Solto' }), page)
      expect(page.y).toBe(280)
      expect(page.length()).toBe(DOCUMENT)
    } finally {
      stray.remove()
    }
  })

  it('releases the page when the sheet on top closes with its field focused and another stays open', () => {
    const page = pageModel(120)
    function Stack() {
      const [top, setTop] = useState(true)
      return (
        <>
          <OverlaySheet open onClose={() => {}} desktop="drawer" labelledBy="under-title">
            <h2 id="under-title">Sala</h2>
          </OverlaySheet>
          <ChatSheet open={top} />
          <button type="button" onClick={() => setTop(false)}>Fechar o de cima</button>
        </>
      )
    }
    render(<Stack />)
    field().focus()
    expect(page.length()).toBe(120 + WINDOW)

    fireEvent.click(screen.getByRole('button', { name: 'Fechar o de cima' }))
    expect(screen.queryByRole('textbox', { name: 'Mensagem' })).toBeNull()
    expect(page.length()).toBe(DOCUMENT)
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('lets a new screen open at its top under a sheet whose field still has the focus', () => {
    for (const clip of [true, false]) {
      const page = pageModel(900, { clip })
      function Host({ view, open }: { view: string; open: boolean }) {
        useScreenScroll(view)
        return <ChatSheet open={open} />
      }
      const host = render(<Host view="lobby" open />)
      focusAsOnIos(field(), page)

      // "Entrar" with the code typed: the room opens while the sheet is still there.
      host.rerender(<Host view="room" open />)
      expect(page.y).toBe(0)
      expect(page.length()).toBe(DOCUMENT)

      // The sheet closes a commit later: the lobby's position is not put back on the room.
      host.rerender(<Host view="room" open={false} />)
      expect(page.y).toBe(0)
      expect(page.scrollTo).toHaveBeenCalledTimes(1)
      expect(page.scrollTo).toHaveBeenLastCalledWith(0, 0)
      host.unmount()
      restorePage?.()
    }
  })
})
