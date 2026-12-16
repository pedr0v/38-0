import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppShell } from '../appShell'
import { setConfirmHost, setNoticeHost, type ConfirmRequest, type NoticeRequest } from '../confirm'
import { haptic } from '../haptics'
import { L } from '../i18n'
import { trackSheetOpen } from '../shellEvents'
import { OverlaySheet } from './OverlaySheet'
import './ConfirmSheet.css'

type Entry =
  | { id: number; kind: 'confirm'; request: ConfirmRequest; settle: (yes: boolean) => void }
  | { id: number; kind: 'notice'; request: NoticeRequest; settle: () => void }

// What closing a sheet without its buttons means: no to a question, read for a notice.
function dismiss(entry: Entry) {
  if (entry.kind === 'confirm') entry.settle(false)
  else entry.settle()
}

/**
 * The confirmation sheet of the app shell: the question, what it does, the confirm button (red
 * when it drops something) and the cancel button. It also shows the notices of src/confirm.ts, with
 * one button. Mounted once in the App. While the shell is on it answers the questions and shows
 * the notices of src/confirm.ts; with the shell off it renders nothing and the browser's confirm()
 * and alert() keep doing it.
 *
 * One sheet at a time. A question that comes while a notice is up waits for it, and the other way
 * round: neither closes the other. A new question still answers no to the one asked before.
 */
export function ConfirmSheetHost() {
  const shell = useAppShell()
  const [queue, setQueue] = useState<Entry[]>([])
  // The queue the hosts read and change between renders; `queue` draws it.
  const queueRef = useRef<Entry[]>([])
  const nextId = useRef(0)

  const update = useCallback((next: Entry[]) => {
    queueRef.current = next
    setQueue(next)
  }, [])

  // Closes the sheet on screen with `yes` for a question (ignored by a notice), and shows the next.
  const answer = useCallback((yes: boolean) => {
    const [current, ...rest] = queueRef.current
    if (!current) return
    update(rest)
    if (current.kind === 'confirm') current.settle(yes)
    else current.settle()
  }, [update])

  useEffect(() => {
    if (!shell) return
    const releaseConfirm = setConfirmHost((request, signal) => new Promise<boolean>((resolve) => {
      if (signal?.aborted) {
        resolve(false)
        return
      }
      // One question at a time: a new one answers no to the question asked before, on screen or
      // waiting. A notice keeps its place.
      const kept = queueRef.current.filter((entry) => {
        if (entry.kind === 'notice') return true
        entry.settle(false)
        return false
      })
      // Withdrawn by whoever asked (it left the screen, or the account changed): this question
      // closes with a no, and only this one.
      const withdraw = () => {
        if (!queueRef.current.includes(entry)) return
        update(queueRef.current.filter((other) => other !== entry))
        resolve(false)
      }
      const entry: Entry = {
        id: nextId.current++,
        kind: 'confirm',
        request,
        settle: (yes) => {
          signal?.removeEventListener('abort', withdraw)
          resolve(yes)
        },
      }
      signal?.addEventListener('abort', withdraw, { once: true })
      update([...kept, entry])
    }))
    const releaseNotice = setNoticeHost((request) => new Promise<void>((resolve) => {
      update([...queueRef.current, { id: nextId.current++, kind: 'notice', request, settle: resolve }])
    }))
    return () => {
      releaseConfirm()
      releaseNotice()
      const pending = queueRef.current
      update([])
      pending.forEach(dismiss)
    }
  }, [shell, update])

  const current = queue[0] ?? null

  useEffect(() => {
    if (current) trackSheetOpen(current.kind, current.request.surface)
  }, [current])

  // Back of the browser moves the screen under the sheet. It is a way out: no to a question, read
  // for a notice.
  useEffect(() => {
    if (!current) return
    const cancel = () => answer(false)
    window.addEventListener('popstate', cancel)
    return () => window.removeEventListener('popstate', cancel)
  }, [current, answer])

  if (!current) return null
  if (current.kind === 'notice') return (
    <OverlaySheet
      // A new sheet for each entry: it takes the focus, and gives it back when it closes.
      key={current.id}
      open
      onClose={() => answer(false)}
      desktop="modal"
      labelledBy="notice-sheet-text"
      className="confirm-sheet notice-sheet"
    >
      <div className="confirm-sheet-body">
        <p id="notice-sheet-text">{current.request.text}</p>
        <div className="confirm-sheet-actions">
          <button type="button" className="btn green" onClick={() => answer(false)}>
            {current.request.okLabel ?? L('Entendi', 'Got it', 'Entendido')}
          </button>
        </div>
      </div>
    </OverlaySheet>
  )
  const request = current.request
  return (
    <OverlaySheet
      key={current.id}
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
          <button
            type="button"
            className="btn ghost"
            // A question that drops something opens on its cancel button: a held or double Enter
            // on the control that asked lands on "no", not on the red button.
            data-sheet-initial-focus={request.danger ? '' : undefined}
            onClick={() => answer(false)}
          >
            {request.cancelLabel ?? L('Cancelar', 'Cancel', 'Cancelar')}
          </button>
        </div>
      </div>
    </OverlaySheet>
  )
}
