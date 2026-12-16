import { useCallback, useLayoutEffect, useRef } from 'react'
import { askConfirm, type ConfirmRequest } from './confirm'

/**
 * A button that asks first and then calls the server for the account `userId`. The function it
 * returns asks `request` and, on a yes, runs `action`. While the question is open or the action
 * runs, another tap does nothing: the sheet of the app shell does not stop the code the way the
 * browser's confirm() does. A yes given after the account changed does nothing either.
 *
 * `button` is the control that was tapped. It takes the focus before the question, because Safari
 * does not focus a button on a click and the sheet gives the focus back to what had it.
 */
export function useConfirmedAction(userId: string | null) {
  const running = useRef(false)
  const accountRef = useRef(userId)
  useLayoutEffect(() => { accountRef.current = userId }, [userId])
  return useCallback(async (button: HTMLElement, request: ConfirmRequest, action: () => Promise<void>) => {
    if (running.current) return
    running.current = true
    const asked = accountRef.current
    try {
      button.focus({ preventScroll: true })
      if (await askConfirm(request) && accountRef.current === asked) await action()
    } finally {
      running.current = false
    }
  }, [])
}
