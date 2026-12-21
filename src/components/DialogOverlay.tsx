import { useRef, type MouseEvent, type ReactNode } from 'react'
import { usePageScrollLock } from '../pageScrollLock'
import { holdFocusOnBackdropPress, useDialogFocusTrap } from './useDialogFocusTrap'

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
  usePageScrollLock()
  const isTopDialog = useDialogFocusTrap(panelRef, { onEscape: onClose })

  const closeBackdrop = (event: MouseEvent<HTMLDivElement>) => {
    if (isTopDialog() && holdFocusOnBackdropPress(event) && closeOnBackdrop) onClose?.()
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
