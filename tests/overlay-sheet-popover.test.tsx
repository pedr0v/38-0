// @vitest-environment jsdom
//
// OverlaySheet as a popover (desktop rework, D1): the panel opens beside the control that opened
// it, with no backdrop, and is a bottom sheet on a phone like the other layouts. The shell hands
// the place of the anchor to the CSS as two custom properties; the pixels are checked in a browser.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { OverlaySheet } from '../src/components/OverlaySheet'
import { createCssResolver } from './css-computed'

function Popover({ onClose = () => {}, anchored = true }: { onClose?: () => void; anchored?: boolean }) {
  const anchor = useRef<HTMLButtonElement | null>(null)
  return (
    <>
      <button ref={anchor} type="button" data-testid="anchor">Avisos</button>
      <OverlaySheet open onClose={onClose} desktop="popover" anchor={anchored ? anchor : undefined} labelledBy="popover-title" className="test-popover">
        <h2 id="popover-title">Notificações</h2>
        <button type="button">Primeiro</button>
      </OverlaySheet>
    </>
  )
}

// A rail beside the page: its "Avisos" button opens and closes the popover, as the App does.
function Rail() {
  const anchor = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <nav>
        <a href="/multi" onClick={(event) => event.preventDefault()}>Multi</a>
        <button ref={anchor} type="button" onClick={() => setOpen((shown) => !shown)}>Avisos</button>
      </nav>
      <OverlaySheet open={open} onClose={() => setOpen(false)} desktop="popover" anchor={anchor} labelledBy="popover-title">
        <h2 id="popover-title">Notificações</h2>
        <button type="button">Primeiro</button>
      </OverlaySheet>
    </>
  )
}

const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
  left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
})

afterEach(() => {
  vi.restoreAllMocks()
  delete document.documentElement.dataset.theme
})

// What OverlaySheet.css declares for a node at a window width (the cascade, not the pixels).
const sheetCss = readFileSync(resolve(__dirname, '../src/components/OverlaySheet.css'), 'utf8')
const declared = (width: number, node: Element, property: string) =>
  createCssResolver([sheetCss], { width }).winners(node).get(property)?.value.trim() ?? null

describe('OverlaySheet as a popover', () => {
  it('is a labelled dialog in the popover layout, placed from the right edge and the top of its anchor', () => {
    let box = rect(96, 345.4, 187.6, 50)
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLButtonElement) {
      return this.dataset.testid === 'anchor' ? box : rect(0, 0, 0, 0)
    })
    render(<Popover />)
    const dialog = screen.getByRole('dialog', { name: 'Notificações' })
    const root = dialog.closest<HTMLElement>('.overlay-sheet')!
    expect(root.classList.contains('overlay-sheet--popover')).toBe(true)
    expect(root.parentElement).toBe(document.body)
    expect(root.style.getPropertyValue('--overlay-popover-left')).toBe('284px')
    expect(root.style.getPropertyValue('--overlay-popover-top')).toBe('345px')

    // The window changes size and the anchor moves: the panel follows it.
    box = rect(16, 300, 65, 62)
    fireEvent(window, new Event('resize'))
    expect(root.style.getPropertyValue('--overlay-popover-left')).toBe('81px')
    expect(root.style.getPropertyValue('--overlay-popover-top')).toBe('300px')
  })

  it('closes on Escape and on a click on the page around it, and not on a click inside', () => {
    const onClose = vi.fn()
    render(<Popover onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Primeiro' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('overlay-sheet-backdrop'))
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  // The shell of a popover starts at the right edge of its anchor, so the rail beside it is not
  // covered: one click on an item of the rail closes the panel and does what the item does.
  it('leaves a click beside it to what was clicked, and closes', () => {
    const onClose = vi.fn()
    const onItem = vi.fn()
    render(
      <>
        <button type="button" onClick={onItem}>Multi</button>
        <Popover onClose={onClose} />
      </>,
    )
    // dispatchEvent answers false when the click was cancelled.
    expect(fireEvent.click(screen.getByRole('button', { name: 'Multi' }))).toBe(true)
    expect(onItem).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    // The anchor is left alone: it opens and closes the panel itself.
    fireEvent.click(screen.getByTestId('anchor'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the focus where a click beside it put it, and gives it back to the anchor otherwise', () => {
    render(<Rail />)
    const anchor = screen.getByRole('button', { name: 'Avisos' })
    const item = screen.getByRole('link', { name: 'Multi' })
    const open = () => {
      anchor.focus()
      fireEvent.click(anchor)
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Primeiro' }))
    }

    // A browser moves the focus to a link on the press, before the click.
    open()
    item.focus()
    fireEvent.click(item)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(item)

    // A second click on the anchor closes the panel, once: the panel does not open again.
    open()
    fireEvent.click(anchor)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(anchor)

    open()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(anchor)

    // A browser that leaves the focus where it was on a click (Safari): it was in the panel, and
    // goes back to the anchor.
    open()
    fireEvent.click(item)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(anchor)
  })

  it('starts its shell at the right edge of the anchor on a desktop, and covers the window on a phone', () => {
    render(<Popover />)
    const root = screen.getByRole('dialog', { name: 'Notificações' }).closest<HTMLElement>('.overlay-sheet')!
    for (const width of [1024, 1440]) {
      expect(declared(width, root, 'left'), `${width}`).toBe('var(--overlay-popover-left, 12px)')
      // The panel keeps its place in the window: 12px after the anchor.
      expect(declared(width, root.firstElementChild!, 'left'), `${width}`).toBe('12px')
    }
    expect(declared(390, root, 'left')).toBeNull()
    expect(declared(390, root, 'inset')).toBe('0')
  })

  // The dark theme gives a sheet its backdrop with a longer selector than the one of the popover.
  it('has no backdrop on a desktop, in the light and in the dark theme, and is a sheet with one on a phone', () => {
    render(<Popover />)
    const root = screen.getByRole('dialog', { name: 'Notificações' }).closest<HTMLElement>('.overlay-sheet')!
    for (const theme of ['light', 'dark']) {
      document.documentElement.dataset.theme = theme
      for (const width of [1024, 1440]) expect(declared(width, root, 'background'), `${theme} ${width}`).toBe('transparent')
      expect(declared(390, root, 'background'), `${theme} 390`).not.toBe('transparent')
    }
  })

  it('opens without an anchor too, and sets no place of its own', () => {
    render(<Popover anchored={false} />)
    const root = screen.getByRole('dialog', { name: 'Notificações' }).closest<HTMLElement>('.overlay-sheet')!
    expect(root.classList.contains('overlay-sheet--popover')).toBe(true)
    expect(root.style.getPropertyValue('--overlay-popover-left')).toBe('')
  })

  it('leaves the modal and the drawer without the place of an anchor', () => {
    render(
      <OverlaySheet open onClose={() => {}} desktop="drawer" labelledBy="drawer-title">
        <h2 id="drawer-title">Conta</h2>
      </OverlaySheet>,
    )
    const root = screen.getByRole('dialog', { name: 'Conta' }).closest<HTMLElement>('.overlay-sheet')!
    expect(root.classList.contains('overlay-sheet--drawer')).toBe(true)
    expect(root.style.getPropertyValue('--overlay-popover-left')).toBe('')
  })

  it('leaves the modal and the drawer deaf to a click outside their shell', () => {
    for (const desktop of ['drawer', 'modal'] as const) {
      const onClose = vi.fn()
      const view = render(
        <>
          <button type="button">Fora</button>
          <OverlaySheet open onClose={onClose} desktop={desktop} labelledBy="sheet-title">
            <h2 id="sheet-title">Conta</h2>
          </OverlaySheet>
        </>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Fora' }))
      expect(onClose, desktop).not.toHaveBeenCalled()
      view.unmount()
    }
  })
})
