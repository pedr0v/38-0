import {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type JSX,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { NATIVE_BACK_REQUEST } from '../native'
import { lockPageScroll } from '../pageScrollLock'
import { unwatchSheetFields, watchSheetFields } from '../sheetPageHold'
import { useDialogFocusTrap } from './useDialogFocusTrap'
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

// A drag on the handle closes the sheet after this share of the panel height (at most 140px).
const DRAG_CLOSE_SHARE = 0.25
const DRAG_CLOSE_MAX_PX = 140

// Sheets can stack (for example an offer above the account drawer). Only the newest open sheet
// reacts to the Android back button and to a click beside a popover. The keyboard follows the stack
// shared with every dialog (useDialogFocusTrap).
const openSheets: symbol[] = []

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
    const id = Symbol('overlay-sheet')
    const isTop = () => openSheets[openSheets.length - 1] === id
    sheetIdRef.current = id
    clickedBesideRef.current = false
    openSheets.push(id)
    const releasePage = lockPageScroll()
    // Before the focus moves in (the trap below): the first node of a sheet can be a text field.
    watchSheetFields()

    const onNativeBack = (event: Event) => {
      if (!isTop()) return
      event.preventDefault()
      closeRef.current()
    }
    window.addEventListener(NATIVE_BACK_REQUEST, onNativeBack)
    return () => {
      window.removeEventListener(NATIVE_BACK_REQUEST, onNativeBack)
      const index = openSheets.indexOf(id)
      if (index >= 0) openSheets.splice(index, 1)
      if (sheetIdRef.current === id) sheetIdRef.current = null
      // Before the body gets its overflow back: a held page restores the lock's own value.
      unwatchSheetFields()
      releasePage()
    }
  }, [open])

  // After the effect above, so its cleanup gives the focus back once the page is released. The first
  // control takes the focus, or the one the content marks with data-dialog-initial-focus (the cancel
  // button of a question that drops something).
  useDialogFocusTrap(panelRef, {
    open,
    onEscape: () => closeRef.current(),
    // A click beside a popover may have put the focus on what was clicked: it stays there.
    returnFocus: () => {
      const active = document.activeElement
      return !(clickedBesideRef.current && active instanceof HTMLElement && active !== document.body)
    },
  })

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
