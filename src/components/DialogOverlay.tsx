import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { usePageScrollLock } from '../pageScrollLock'

const FOCUSABLE = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

// Dialogs can legitimately nest (for example, the World Cup call-up draft opens the normal
// position chooser). Only the most recently mounted dialog owns document-level keyboard handling;
// otherwise one Escape closes both layers and two focus traps fight over Tab.
const dialogStack: { id: symbol; panel: HTMLElement }[] = []

const topDialogId = () => dialogStack[dialogStack.length - 1]?.id

interface Props {
  children: ReactNode
  ariaLabel?: string
  ariaLabelledBy?: string
  overlayClassName?: string
  panelClassName?: string
  onClose?: () => void
  closeOnBackdrop?: boolean
}

export function DialogOverlay({
  children,
  ariaLabel,
  ariaLabelledBy,
  overlayClassName = 'final-overlay',
  panelClassName,
  onClose,
  closeOnBackdrop = true,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  const dialogId = useRef(Symbol('dialog-overlay'))
  usePageScrollLock()

  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const id = dialogId.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const panel = panelRef.current
    if (!panel) return
    dialogStack.push({ id, panel })
    // React mounts nested passive effects child-first. Keep DOM ancestors below their descendants
    // regardless of that effect order; unrelated dialogs retain their mount order.
    dialogStack.sort((a, b) => a.panel.contains(b.panel) ? -1 : b.panel.contains(a.panel) ? 1 : 0)
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE)
    if (topDialogId() === id) (first ?? panel).focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (topDialogId() !== id) return
      if (event.key === 'Escape' && closeRef.current) {
        event.preventDefault()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab' || !panel) return
      const focusable = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .filter((node) => node.getClientRects().length > 0)
      if (focusable.length === 0) {
        event.preventDefault()
        panel.focus()
        return
      }
      const firstNode = focusable[0]
      const lastNode = focusable[focusable.length - 1]
      if (!panel.contains(document.activeElement)) {
        event.preventDefault()
        ;(event.shiftKey ? lastNode : firstNode).focus()
        return
      }
      if (event.shiftKey && document.activeElement === firstNode) {
        event.preventDefault()
        lastNode.focus()
      } else if (!event.shiftKey && document.activeElement === lastNode) {
        event.preventDefault()
        firstNode.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      const wasTopmost = topDialogId() === id
      const index = dialogStack.findIndex((entry) => entry.id === id)
      if (index >= 0) dialogStack.splice(index, 1)
      if (wasTopmost && previous?.isConnected) previous.focus()
    }
  }, [])

  const closeBackdrop = (event: MouseEvent<HTMLDivElement>) => {
    if (topDialogId() === dialogId.current && event.target === event.currentTarget && closeOnBackdrop) onClose?.()
  }

  return (
    <div
      className={overlayClassName}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabelledBy ? undefined : ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onMouseDown={closeBackdrop}
    >
      <div ref={panelRef} className={panelClassName} tabIndex={-1}>
        {children}
      </div>
    </div>
  )
}
