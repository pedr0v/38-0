import {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { NATIVE_BACK_REQUEST } from '../native'
import { unwatchSheetFields, watchSheetFields } from '../sheetPageHold'
import './OverlaySheet.css'

// One shell for the in-place panels: a centered modal, a right drawer or a popover next to the
// control that opened it on a desktop, and a bottom sheet at the mobile breakpoint (640px) and below. The shell owns the portal, the backdrop, the
// keyboard, the focus, the scroll lock and the drag handle. The caller owns the content.

export interface OverlaySheetProps {
  open: boolean
  onClose: () => void
  /** Desktop layout: 'modal' is a centered dialog, 'drawer' is a full-height panel on the right (480px), 'popover' is a panel beside `anchor` with no backdrop, which leaves the side of the anchor free: a click there closes the panel and reaches what was clicked. Below the app's mobile breakpoint the layout is always a bottom sheet. */
  desktop: 'modal' | 'drawer' | 'popover'
  /** Popover only: the control the panel opens next to. Without it the panel sits at the top left. */
  anchor?: RefObject<HTMLElement | null>
  /** Id of the element that names the dialog (aria-labelledby). */
  labelledBy: string
  /** Fixed area at the bottom of the panel, outside the scroll area. It has no padding: pad the content with var(--safe-bottom). */
  footer?: ReactNode
  /** Laid over the whole panel, after the footer and outside the scroll area: a document that covers the sheet. iOS keeps a positioned box drawn inside a touch scroll area within that area, under the footer, even when it is placed on the panel. */
  cover?: ReactNode
  /** Gap in px above the mobile sheet. 0 makes the sheet full screen. Default 70. */
  mobileTop?: number
  /** Firefox makes every scroll area a Tab stop, and Chromium one that holds no control. False takes that stop away: only for a sheet that always holds a control, whose focus scrolls the area with the keys. Default true. */
  scrollTabStop?: boolean
  className?: string
  children: ReactNode
}

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

// A drag on the handle closes the sheet after this share of the panel height (at most 140px).
const DRAG_CLOSE_SHARE = 0.25
const DRAG_CLOSE_MAX_PX = 140

// Sheets can stack (for example an offer above the account drawer). Only the newest open sheet
// reacts to the keyboard and to the Android back button.
const openSheets: symbol[] = []
let scrollLocks = 0
let savedBodyOverflow = ''

// A browser gives every rendered node a client rect. jsdom has no layout and gives none, so the
// rect filter applies only when some node has a rect.
function focusableIn(panel: HTMLElement): HTMLElement[] {
  const nodes = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .filter((node) => !node.closest('[hidden], [inert], [aria-hidden="true"]'))
  const rendered = nodes.filter((node) => node.getClientRects().length > 0)
  return rendered.length > 0 ? rendered : nodes
}

// The shell moves the focus for a key, so the control shows its ring. WebKit goes by what had the
// focus before: after a click on the text of the sheet, it drew no ring on the control.
const BY_KEY: FocusOptions = { focusVisible: true }

// Tab and Shift+Tab stay in the panel. The return value tells if the shell moved the focus.
function trapTab(panel: HTMLElement, backwards: boolean): boolean {
  const nodes = focusableIn(panel)
  if (nodes.length === 0) {
    panel.focus(BY_KEY)
    return true
  }
  const first = nodes[0]
  const last = nodes[nodes.length - 1]
  const active = document.activeElement
  if (!active || !panel.contains(active)) {
    ;(backwards ? last : first).focus(BY_KEY)
    return true
  }
  // The panel and the scroll area can hold the focus themselves (a click on their text), before the
  // first control: Shift+Tab from there would leave the panel too.
  const beforeFirst = !!(active.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)
  if (backwards && (active === first || beforeFirst)) {
    last.focus(BY_KEY)
    return true
  }
  if (!backwards && active === last) {
    first.focus(BY_KEY)
    return true
  }
  return false
}

export function OverlaySheet({
  open,
  onClose,
  desktop,
  anchor,
  labelledBy,
  footer,
  cover,
  mobileTop = 70,
  scrollTabStop = true,
  className,
  children,
}: OverlaySheetProps): JSX.Element | null {
  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  const sheetIdRef = useRef<symbol | null>(null)
  // True while a press started inside the panel. A drag from the panel to the backdrop is not a
  // backdrop click.
  const pressInsideRef = useRef(false)
  const dragRef = useRef<{ pointerId: number; startY: number; offset: number } | null>(null)
  // True from a click beside a popover until the popover is gone.
  const clickedBesideRef = useRef(false)

  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const panel = panelRef.current
    if (!panel) return
    const id = Symbol('overlay-sheet')
    const isTop = () => openSheets[openSheets.length - 1] === id
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    sheetIdRef.current = id
    openSheets.push(id)
    if (scrollLocks === 0) {
      savedBodyOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    scrollLocks += 1
    // Before the focus below: the first node of a sheet can be a text field.
    watchSheetFields()
    // The first focusable node takes the focus, or the one the content marks with
    // data-sheet-initial-focus (the cancel button of a question that drops something).
    const focusable = focusableIn(panel)
    ;(focusable.find((node) => node.hasAttribute('data-sheet-initial-focus')) ?? focusable[0] ?? panel)
      .focus({ preventScroll: true })

    // The panel handles the keys of its own content (see onPanelKeyDown). This listener handles a
    // key whose target is outside every modal dialog, for example after the focused node left the
    // page. The capture phase keeps an older dialog below the sheet from hearing that key.
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (!isTop()) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[aria-modal="true"]')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      event.stopPropagation()
      if (trapTab(panel, event.shiftKey)) event.preventDefault()
    }
    const onNativeBack = (event: Event) => {
      if (!isTop()) return
      event.preventDefault()
      closeRef.current()
    }
    document.addEventListener('keydown', onDocumentKeyDown, true)
    window.addEventListener(NATIVE_BACK_REQUEST, onNativeBack)
    return () => {
      document.removeEventListener('keydown', onDocumentKeyDown, true)
      window.removeEventListener(NATIVE_BACK_REQUEST, onNativeBack)
      const index = openSheets.indexOf(id)
      if (index >= 0) openSheets.splice(index, 1)
      if (sheetIdRef.current === id) sheetIdRef.current = null
      // Before the body gets its overflow back: a held page restores the lock's own value.
      unwatchSheetFields()
      scrollLocks = Math.max(0, scrollLocks - 1)
      if (scrollLocks === 0) document.body.style.overflow = savedBodyOverflow
      // A click beside a popover may have put the focus on what was clicked: it stays there.
      const clickedBeside = clickedBesideRef.current
      clickedBesideRef.current = false
      const active = document.activeElement
      const focusMoved = clickedBeside && active instanceof HTMLElement && active !== document.body
      if (opener?.isConnected && !focusMoved) opener.focus({ preventScroll: true })
    }
  }, [open])

  // The shell of a popover does not cover the side of its anchor (the rail of the desktop shell,
  // see OverlaySheet.css). A click there reaches what it hits, and closes the panel as a click on
  // the page does. A click on the anchor is left to the anchor, which opens and closes the panel.
  useEffect(() => {
    if (!open || desktop !== 'popover' || typeof document === 'undefined') return
    const onDocumentClick = (event: globalThis.MouseEvent) => {
      const id = sheetIdRef.current
      if (!id || openSheets[openSheets.length - 1] !== id) return
      const target = event.target instanceof Node ? event.target : null
      if (!target || rootRef.current?.contains(target) || anchor?.current?.contains(target)) return
      clickedBesideRef.current = true
      closeRef.current()
    }
    document.addEventListener('click', onDocumentClick, true)
    return () => document.removeEventListener('click', onDocumentClick, true)
  }, [open, desktop, anchor])

  // A popover follows its anchor: placed before the first paint, and again when the window changes
  // size. The page does not scroll while a sheet is open, so the anchor does not move otherwise.
  useLayoutEffect(() => {
    if (!open || desktop !== 'popover' || typeof window === 'undefined') return
    const place = () => {
      const root = rootRef.current
      const rect = anchor?.current?.getBoundingClientRect()
      if (!root || !rect) return
      root.style.setProperty('--overlay-popover-left', `${Math.round(rect.right)}px`)
      root.style.setProperty('--overlay-popover-top', `${Math.round(rect.top)}px`)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, desktop, anchor])

  if (!open || typeof document === 'undefined') return null

  // React runs this after the handlers of the content. A picker that closes its own list on
  // Escape stops the event first, so the sheet stays open. A nested modal dialog owns its keys.
  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const panel = panelRef.current
    const id = sheetIdRef.current
    if (!panel || !id || openSheets[openSheets.length - 1] !== id) return
    const target = event.target instanceof Element ? event.target : null
    if (target && target.closest('[aria-modal="true"]') !== panel) return
    if (event.key === 'Escape') {
      if (event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      closeRef.current()
      return
    }
    if (event.key !== 'Tab') return
    event.stopPropagation()
    if (trapTab(panel, event.shiftKey)) event.preventDefault()
  }

  const onBackdropMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    pressInsideRef.current = event.target !== event.currentTarget
  }
  const onBackdropClick = (event: MouseEvent<HTMLDivElement>) => {
    const fromInside = pressInsideRef.current
    pressInsideRef.current = false
    if (event.target === event.currentTarget && !fromInside) closeRef.current()
  }

  // The handle drags the mobile sheet down. A drag past the threshold closes the sheet; a shorter
  // drag puts the sheet back.
  const onHandlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current
    if (!panel || (event.pointerType === 'mouse' && event.button !== 0)) return
    dragRef.current = { pointerId: event.pointerId, startY: event.clientY, offset: 0 }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    panel.style.transition = 'none'
  }
  const onHandlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const panel = panelRef.current
    if (!drag || !panel || drag.pointerId !== event.pointerId) return
    drag.offset = Math.max(0, event.clientY - drag.startY)
    panel.style.transform = drag.offset > 0 ? `translateY(${drag.offset}px)` : ''
  }
  const onHandlePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const panel = panelRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    if (!panel) return
    const closeAt = Math.min(DRAG_CLOSE_MAX_PX, panel.offsetHeight * DRAG_CLOSE_SHARE)
    panel.style.transition = ''
    panel.style.transform = ''
    if (event.type === 'pointerup' && drag.offset > closeAt) closeRef.current()
  }

  const top = Math.max(0, Math.round(mobileTop))
  const style = { '--overlay-sheet-top': `${top}px` } as CSSProperties
  const rootClassName = `overlay-sheet overlay-sheet--${desktop}${top === 0 ? ' overlay-sheet--full' : ''}`
  const panelClassName = `overlay-sheet-panel${footer ? ' overlay-sheet-panel--footer' : ''}${className ? ` ${className}` : ''}`

  return createPortal(
    <div
      ref={rootRef}
      className={rootClassName}
      style={style}
      data-testid="overlay-sheet-backdrop"
      onMouseDown={onBackdropMouseDown}
      onClick={onBackdropClick}
    >
      <div
        ref={panelRef}
        className={panelClassName}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        onKeyDown={onPanelKeyDown}
      >
        <div
          className="overlay-sheet-handle"
          aria-hidden="true"
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={onHandlePointerEnd}
          onPointerCancel={onHandlePointerEnd}
        />
        <div className="overlay-sheet-scroll" tabIndex={scrollTabStop ? undefined : -1}>{children}</div>
        {footer && <div className="overlay-sheet-footer">{footer}</div>}
        {cover}
      </div>
    </div>,
    document.body,
  )
}
