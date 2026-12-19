import { useCallback, useLayoutEffect, useRef } from 'react'
import { askConfirm, type ConfirmRequest } from './confirm'
import { useLostFocusReturn } from './useLostFocusReturn'

// What the hook holds once its component left the screen: never an account that was asked about,
// not even `null` (a visitor). A yes that lands after that does nothing.
const GONE = Symbol('gone')

/**
 * A button that asks first and then calls the server for the account `userId`. The function it
 * returns asks `request` and, on a yes, runs `action` with the account the question was about.
 * While the question is open or the action runs, another tap does nothing: the sheet of the app
 * shell does not stop the code the way the browser's confirm() does.
 *
 * The question belongs to the account and to the component that asked. When the account changes
 * or the component leaves the screen (a sign-in in another tab remounts the whole Perfil tab), the
 * sheet closes with a no, and a yes given on it anyway does nothing.
 *
 * `button` is the control that was tapped. It takes the focus before the question, because Safari
 * does not focus a button on a click and the sheet gives the focus back to what had it. It takes it
 * again after the action, when the focus was lost: a screen disables its buttons while the call
 * runs, and a browser drops the focus of a disabled button to the top of the page.
 */
export function useConfirmedAction(userId: string | null) {
  const running = useRef(false)
  const accountRef = useRef<string | null | typeof GONE>(userId)
  // The questions this instance has open, withdrawn when it leaves or the account changes.
  const openRef = useRef(new Set<AbortController>())
  // Gives the focus back to the button once its action ended, when the focus was lost.
  const returnLostFocus = useLostFocusReturn()
  useLayoutEffect(() => {
    const open = openRef.current
    accountRef.current = userId
    return () => {
      // Runs before the next account is set, and on unmount. StrictMode mounts twice: the second
      // mount sets the account again, and nothing is open yet to withdraw.
      accountRef.current = GONE
      open.forEach((question) => question.abort())
      open.clear()
    }
  }, [userId])
  return useCallback(async (
    button: HTMLElement,
    request: ConfirmRequest,
    action: (account: string | null) => Promise<void>,
  ) => {
    const asked = accountRef.current
    if (running.current || asked === GONE) return
    running.current = true
    const question = new AbortController()
    openRef.current.add(question)
    try {
      button.focus({ preventScroll: true })
      const yes = await askConfirm(request, question.signal)
      if (yes && !question.signal.aborted && accountRef.current === asked) {
        try {
          await action(asked)
        } finally {
          returnLostFocus(button)
        }
      }
    } finally {
      openRef.current.delete(question)
      running.current = false
    }
  }, [returnLostFocus])
}
