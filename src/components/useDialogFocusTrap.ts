import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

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

export interface DialogFocusTrapOptions {
  // False leaves the stack, so a layer drawn over this dialog owns Tab and Escape.
  enabled?: boolean
  // Called for Escape on the top layer. Without it, Escape is left alone.
  onEscape?: () => void
  // 'first': the first control, else the panel. 'panel': the panel, unless the focus is already
  // inside it. 'none': the content places the focus itself (autoFocus).
  initialFocus?: 'first' | 'panel' | 'none'
}

function focusableIn(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .filter((node) => node.getClientRects().length > 0 && !node.closest('[inert]'))
}

// Keeps Tab and Shift+Tab inside the panel while it is the top dialog, and gives the focus back to
// what had it when the top dialog leaves. Returns whether this dialog is the top one right now.
export function useDialogFocusTrap(
  panelRef: RefObject<HTMLElement | null>,
  { enabled = true, onEscape, initialFocus = 'first' }: DialogFocusTrapOptions = {},
): () => boolean {
  const escapeRef = useRef(onEscape)
  const dialogId = useRef(Symbol('dialog'))
  const enabledRef = useRef(enabled)

  useEffect(() => {
    escapeRef.current = onEscape
  }, [onEscape])

  // Layout effects run before the passive cleanup of the same commit, so the cleanup below reads
  // the new value: false when the dialog was only disabled, still true when it unmounts.
  useLayoutEffect(() => {
    enabledRef.current = enabled
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    const id = dialogId.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const panel = panelRef.current
    if (!panel) return
    dialogStack.push({ id, panel })
    // React mounts nested passive effects child-first. Keep DOM ancestors below their descendants
    // regardless of that effect order; unrelated dialogs retain their mount order.
    dialogStack.sort((a, b) => a.panel.contains(b.panel) ? -1 : b.panel.contains(a.panel) ? 1 : 0)
    if (topDialogId() === id) {
      if (initialFocus === 'first') (panel.querySelector<HTMLElement>(FOCUSABLE) ?? panel).focus()
      else if (initialFocus === 'panel' && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true })
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (topDialogId() !== id) return
      if (event.key === 'Escape' && escapeRef.current) {
        event.preventDefault()
        escapeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = focusableIn(panel)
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
      // A disabled dialog stays behind the layer drawn over it, which holds the focus now. Any
      // other cleanup gives the focus back, StrictMode's simulated unmount included, so the
      // re-run effect captures the opener again instead of the panel's own first control.
      if (wasTopmost && enabledRef.current && previous?.isConnected) previous.focus()
    }
  }, [enabled, initialFocus, panelRef])

  return useCallback(() => enabled && topDialogId() === dialogId.current, [enabled])
}
