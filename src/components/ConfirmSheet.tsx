import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppShell } from '../appShell'
import { setConfirmHost, type ConfirmRequest } from '../confirm'
import { haptic } from '../haptics'
import { L } from '../i18n'
import { trackSheetOpen } from '../shellEvents'
import { OverlaySheet } from './OverlaySheet'
import './ConfirmSheet.css'

/**
 * The confirmation sheet of the app shell: the question, what it does, the confirm button (red
 * when it drops something) and the cancel button. Mounted once in the App. While the shell is on
 * it answers the questions of src/confirm.ts; with the shell off it renders nothing and the
 * browser's confirm() keeps answering them.
 */
export function ConfirmSheetHost() {
  const shell = useAppShell()
  const [request, setRequest] = useState<ConfirmRequest | null>(null)
  const answerRef = useRef<((yes: boolean) => void) | null>(null)

  const answer = useCallback((yes: boolean) => {
    const resolve = answerRef.current
    answerRef.current = null
    setRequest(null)
    resolve?.(yes)
  }, [])

  useEffect(() => {
    if (!shell) return
    const release = setConfirmHost((next) => new Promise<boolean>((resolve) => {
      // One question at a time: a new one answers no to the one on screen.
      answerRef.current?.(false)
      answerRef.current = resolve
      setRequest(next)
      trackSheetOpen('confirm', next.surface)
    }))
    return () => {
      release()
      answerRef.current?.(false)
      answerRef.current = null
      setRequest(null)
    }
  }, [shell])

  // Back of the browser moves the screen under the sheet. It is a way out of the question: no.
  useEffect(() => {
    if (!request) return
    const cancel = () => answer(false)
    window.addEventListener('popstate', cancel)
    return () => window.removeEventListener('popstate', cancel)
  }, [request, answer])

  if (!request) return null
  return (
    <OverlaySheet
      open
      onClose={() => answer(false)}
      desktop="modal"
      labelledBy="confirm-sheet-title"
      className="confirm-sheet"
    >
      <div className="confirm-sheet-body">
        <h2 id="confirm-sheet-title">{request.title}</h2>
        {request.text && <p>{request.text}</p>}
        <div className="confirm-sheet-actions">
          <button
            type="button"
            className={`btn ${request.danger ? 'red' : 'green'}`}
            onClick={() => {
              // A confirmation is felt: a medium tap of the phone (the haptic map).
              haptic('confirm')
              answer(true)
            }}
          >
            {request.confirmLabel ?? L('Confirmar', 'Confirm', 'Confirmar')}
          </button>
          <button type="button" className="btn ghost" onClick={() => answer(false)}>
            {request.cancelLabel ?? L('Cancelar', 'Cancel', 'Cancelar')}
          </button>
        </div>
      </div>
    </OverlaySheet>
  )
}
