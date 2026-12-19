import { useEffect, useRef } from 'react'
import { lockPageScroll } from '../pageScrollLock'

/**
 * Opens a club notice `<dialog>` as a modal while `open`, locks the page scroll under it and gives
 * the focus back to where it was once the notice closes. Every club notice renders its dialog only
 * while open, so the ref is set by the time the effect runs.
 */
export function useNoticeDialog(open: boolean) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current
    if (!open || !node) return
    const previous = document.activeElement as HTMLElement | null
    node.showModal()
    const releasePage = lockPageScroll()
    return () => { node.close(); releasePage(); previous?.focus() }
  }, [open])
  return dialog
}
