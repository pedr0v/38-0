// @vitest-environment jsdom
//
// OverlaySheet is the shell of the in-place panels (the account drawer, the member offer). These
// tests pin the contract that every caller relies on: the portal, the dialog semantics, the ways
// to close, the focus cycle, the scroll lock, the stack order and the mobile drag handle.
import './dom-setup'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { OverlaySheet } from '../src/components/OverlaySheet'
import { NATIVE_BACK_REQUEST } from '../src/native'

function Sheet({
  onClose = () => {},
  footer = true,
  mobileTop,
  desktop = 'modal',
}: {
  onClose?: () => void
  footer?: boolean
  mobileTop?: number
  desktop?: 'modal' | 'drawer'
}) {
  return (
    <OverlaySheet
      open
      onClose={onClose}
      desktop={desktop}
      labelledBy="sheet-title"
      mobileTop={mobileTop}
      className="test-sheet"
      footer={footer ? <button type="button">Pagar</button> : undefined}
    >
      <h2 id="sheet-title">Oferta</h2>
      <button type="button">Primeiro</button>
      <button type="button">Segundo</button>
    </OverlaySheet>
  )
}

describe('OverlaySheet', () => {
  it('renders nothing while closed', () => {
    render(<OverlaySheet open={false} onClose={() => {}} desktop="modal" labelledBy="x">conteúdo</OverlaySheet>)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it('renders a labelled modal dialog in a portal on the body', () => {
    const { container } = render(<Sheet />)
    const dialog = screen.getByRole('dialog', { name: 'Oferta' })

    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.classList.contains('test-sheet')).toBe(true)
    expect(container.contains(dialog)).toBe(false)
    const root = dialog.closest('.overlay-sheet')
    expect(root?.parentElement).toBe(document.body)
    expect(root?.classList.contains('overlay-sheet--modal')).toBe(true)
  })

  it('marks the drawer layout for the desktop CSS', () => {
    render(<Sheet desktop="drawer" />)
    expect(screen.getByTestId('overlay-sheet-backdrop').classList.contains('overlay-sheet--drawer')).toBe(true)
  })

  it('keeps the footer outside the scroll area', () => {
    render(<Sheet />)
    const dialog = screen.getByRole('dialog')
    const scroll = dialog.querySelector('.overlay-sheet-scroll') as HTMLElement
    const footer = dialog.querySelector('.overlay-sheet-footer') as HTMLElement

    expect(scroll.contains(screen.getByRole('button', { name: 'Primeiro' }))).toBe(true)
    expect(footer.contains(screen.getByRole('button', { name: 'Pagar' }))).toBe(true)
    expect(scroll.contains(footer)).toBe(false)
    expect(dialog.classList.contains('overlay-sheet-panel--footer')).toBe(true)
  })

  it('passes the mobile gap to the CSS and marks a full-screen sheet', () => {
    const { unmount } = render(<Sheet mobileTop={120} />)
    const backdrop = screen.getByTestId('overlay-sheet-backdrop')
    expect(backdrop.style.getPropertyValue('--overlay-sheet-top')).toBe('120px')
    expect(backdrop.classList.contains('overlay-sheet--full')).toBe(false)
    unmount()

    const defaultGap = render(<Sheet />)
    expect(screen.getByTestId('overlay-sheet-backdrop').style.getPropertyValue('--overlay-sheet-top')).toBe('70px')
    defaultGap.unmount()

    render(<Sheet mobileTop={0} />)
    expect(screen.getByTestId('overlay-sheet-backdrop').classList.contains('overlay-sheet--full')).toBe(true)
  })

  it('closes on Escape and on a backdrop click, but not on a click inside the panel', () => {
    const onClose = vi.fn()
    render(<Sheet onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: 'Primeiro' }))
    expect(onClose).not.toHaveBeenCalled()

    // A press that starts in the panel and ends on the backdrop is a drag, not a backdrop click.
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Primeiro' }))
    fireEvent.click(screen.getByTestId('overlay-sheet-backdrop'))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.mouseDown(screen.getByTestId('overlay-sheet-backdrop'))
    fireEvent.click(screen.getByTestId('overlay-sheet-backdrop'))
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)

    fireEvent.keyDown(screen.getByRole('button', { name: 'Segundo' }), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('lets a control inside the panel keep its own Escape', () => {
    const onClose = vi.fn()
    render(
      <OverlaySheet open onClose={onClose} desktop="drawer" labelledBy="t">
        <h2 id="t">Painel</h2>
        {/* A picker closes its own list on Escape and stops the key, like ClubPicker. */}
        <input aria-label="Time" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation() } }} />
      </OverlaySheet>,
    )

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Time' }), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes on the Android back button and claims the event', () => {
    const onClose = vi.fn()
    render(<Sheet onClose={onClose} />)
    const event = new Event(NATIVE_BACK_REQUEST, { cancelable: true })
    window.dispatchEvent(event)

    expect(onClose).toHaveBeenCalledOnce()
    expect(event.defaultPrevented).toBe(true)
  })

  it('moves the focus in, keeps it inside and gives it back to the opener', () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Abrir</button>
          <OverlaySheet open={open} onClose={() => setOpen(false)} desktop="drawer" labelledBy="t">
            <h2 id="t">Painel</h2>
            <button type="button">Primeiro</button>
            <button type="button">Último</button>
          </OverlaySheet>
        </>
      )
    }
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Abrir' })
    opener.focus()
    fireEvent.click(opener)

    const first = screen.getByRole('button', { name: 'Primeiro' })
    const last = screen.getByRole('button', { name: 'Último' })
    expect(document.activeElement).toBe(first)

    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)

    // A key that starts outside the panel still lands inside it.
    opener.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  // A click on the text of a sheet puts the focus on the scroll area when it takes one (tabIndex -1).
  it('keeps Shift+Tab in the panel from the scroll area, and takes its Tab stop away only when asked', () => {
    const sheet = (scrollTabStop?: boolean) => (
      <OverlaySheet open onClose={() => {}} desktop="drawer" labelledBy="sheet-title" scrollTabStop={scrollTabStop}>
        <h2 id="sheet-title">Oferta</h2>
        <button type="button">Primeiro</button>
        <button type="button">Segundo</button>
      </OverlaySheet>
    )
    const { rerender } = render(sheet())
    const scroll = document.querySelector('.overlay-sheet-scroll') as HTMLElement
    expect(scroll.hasAttribute('tabindex')).toBe(false)

    rerender(sheet(false))
    expect(scroll.getAttribute('tabindex')).toBe('-1')
    scroll.focus()
    expect(document.activeElement).toBe(scroll)
    fireEvent.keyDown(scroll, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Segundo' }))
  })

  // WebKit shows no ring on a control that takes the focus from a script after a click, unless the
  // script says that the focus comes from a key.
  it('asks for the focus ring when Tab moves the focus, not when the sheet opens', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      render(<Sheet />)
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
      const panel = screen.getByRole('dialog')
      const first = screen.getByRole('button', { name: 'Primeiro' })
      const last = screen.getByRole('button', { name: 'Pagar' })
      // A click on the text of the sheet leaves the focus on the panel.
      panel.focus()
      focus.mockClear()
      fireEvent.keyDown(panel, { key: 'Tab', shiftKey: true })
      fireEvent.keyDown(last, { key: 'Tab' })
      expect(focus.mock.contexts).toEqual([last, first])
      expect(focus.mock.calls).toEqual([[{ focusVisible: true }], [{ focusVisible: true }]])
    } finally {
      focus.mockRestore()
    }
  })

  it('asks for the focus ring when Tab keeps the focus on a sheet with no control', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      render(
        <OverlaySheet open onClose={() => {}} desktop="modal" labelledBy="t">
          <h2 id="t">Aviso</h2>
          <p>Nada para apertar aqui.</p>
        </OverlaySheet>,
      )
      const panel = screen.getByRole('dialog')
      expect(document.activeElement).toBe(panel)
      focus.mockClear()
      fireEvent.keyDown(panel, { key: 'Tab' })
      fireEvent.keyDown(panel, { key: 'Tab', shiftKey: true })
      expect(focus.mock.contexts).toEqual([panel, panel])
      expect(focus.mock.calls).toEqual([[{ focusVisible: true }], [{ focusVisible: true }]])
      expect(document.activeElement).toBe(panel)
    } finally {
      focus.mockRestore()
    }
  })

  it('asks for the focus ring when Tab brings the focus back from outside the panel', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      render(
        <>
          <button type="button">Fora</button>
          <Sheet />
        </>,
      )
      const outside = screen.getByRole('button', { name: 'Fora' })
      const first = screen.getByRole('button', { name: 'Primeiro' })
      const last = screen.getByRole('button', { name: 'Pagar' })

      outside.focus()
      focus.mockClear()
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(document.activeElement).toBe(first)
      expect(focus.mock.contexts).toEqual([first])
      expect(focus.mock.calls).toEqual([[{ focusVisible: true }]])

      outside.focus()
      focus.mockClear()
      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(last)

      expect(focus.mock.contexts).toEqual([last])
      expect(focus.mock.calls).toEqual([[{ focusVisible: true }]])
    } finally {
      focus.mockRestore()
    }
  })

  it('locks the page scroll while open and restores it after the last sheet closes', () => {
    document.body.style.overflow = 'auto'
    const first = render(<Sheet />)
    const second = render(
      <OverlaySheet open onClose={() => {}} desktop="drawer" labelledBy="y"><p id="y">Outro</p></OverlaySheet>,
    )
    expect(document.body.style.overflow).toBe('hidden')

    second.unmount()
    expect(document.body.style.overflow).toBe('hidden')
    first.unmount()
    expect(document.body.style.overflow).toBe('auto')
    document.body.style.overflow = ''
  })

  it('lets only the top sheet react to Escape, and a listener on the document hears it marked handled', () => {
    const below = vi.fn((event: KeyboardEvent) => event.defaultPrevented)
    const onBottom = vi.fn()
    const onTop = vi.fn()
    document.addEventListener('keydown', below)
    try {
      render(
        <>
          <OverlaySheet open onClose={onBottom} desktop="modal" labelledBy="a"><p id="a">Baixo</p></OverlaySheet>
          <OverlaySheet open onClose={onTop} desktop="modal" labelledBy="b"><p id="b">Cima</p></OverlaySheet>
        </>,
      )
      fireEvent.keyDown(document.body, { key: 'Escape' })

      expect(onTop).toHaveBeenCalledOnce()
      expect(onBottom).not.toHaveBeenCalled()
      expect(below).toHaveBeenCalledOnce()
      expect(below).toHaveLastReturnedWith(true)
    } finally {
      document.removeEventListener('keydown', below)
    }
  })

  it('leaves the keys of another modal dialog on top of it alone', () => {
    const onClose = vi.fn()
    render(
      <>
        <Sheet onClose={onClose} />
        {/* The favorite club prompt opens above the account drawer after the first sign-in. */}
        <div role="dialog" aria-modal="true" aria-label="Pergunta">
          <input aria-label="Clube" />
        </div>
      </>,
    )
    const field = screen.getByRole('textbox', { name: 'Clube' })
    field.focus()

    fireEvent.keyDown(field, { key: 'Escape' })
    fireEvent.keyDown(field, { key: 'Tab' })
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field)
  })

  it('closes after a long drag on the mobile handle and stays after a short one', () => {
    const onClose = vi.fn()
    render(<Sheet onClose={onClose} />)
    const panel = screen.getByRole('dialog')
    const handle = panel.querySelector('.overlay-sheet-handle') as HTMLElement
    Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: 600 })

    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100, button: 0 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 160 })
    expect(panel.style.transform).toBe('translateY(60px)')
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 160 })
    expect(onClose).not.toHaveBeenCalled()
    expect(panel.style.transform).toBe('')

    fireEvent.pointerDown(handle, { pointerId: 2, clientY: 100, button: 0 })
    fireEvent.pointerMove(handle, { pointerId: 2, clientY: 300 })
    fireEvent.pointerUp(handle, { pointerId: 2, clientY: 300 })
    expect(onClose).toHaveBeenCalledOnce()
  })
})
