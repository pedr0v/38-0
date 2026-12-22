import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from './authContext'
import { askConfirm, type ConfirmRequest } from './confirm'
import { useLostFocusReturn } from './useLostFocusReturn'
import type { Confirmation } from './confirmedRequest'

const nextTask = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })

// React can batch A → B → A. Only the provider sees every transition.
// `result` finds what an action left on the page, for the focus of a button it took away.
export function useConfirmedAction(userId: string | null, enabled = true, result?: () => HTMLElement | null) {
  const { isSessionCurrent } = useAuth()
  const owner = useMemo(() => ({ userId, isSessionCurrent, enabled }), [userId, isSessionCurrent, enabled])
  const active = useRef<typeof owner | null>(null)
  const running = useRef<AbortController | null>(null)
  const [pending, setPending] = useState<{ owner: typeof owner; surface?: string } | null>(null)
  const returnLostFocus = useLostFocusReturn()
  useLayoutEffect(() => {
    active.current = owner
    return () => {
      active.current = null
      running.current?.abort()
      running.current = null
    }
  }, [owner])

  const origin = useMemo<Confirmation>(() => ({
    userId: owner.userId,
    isCurrent: () => active.current === owner && owner.enabled && (owner.isSessionCurrent?.() ?? true),
  }), [owner])

  // `lost` tells the player why a yes given to the browser's own box did nothing: the session ended
  // or changed while the box was open. The sheet of the app shell closes by itself then.
  const ask = useCallback(async (
    button: HTMLElement,
    request: ConfirmRequest,
    action: (origin: Confirmation) => Promise<void>,
    lost?: (origin: Confirmation) => Promise<void>,
  ) => {
    const { isCurrent } = origin
    if (running.current || !isCurrent()) return
    const question = new AbortController()
    running.current = question
    try {
      // Safari does not focus the opener on a click. The sheet returns focus to it.
      button.focus({ preventScroll: true })
      if (!isCurrent()) return
      const answer = askConfirm(request, question.signal)
      if (!await answer) return
      if (answer === true) {
        // The browser's own box holds the page. The sign-in another tab made meanwhile, stored
        // session included, is only seen here from the next task on.
        await nextTask()
        if (!isCurrent()) {
          await lost?.(origin)
          return
        }
      }
      if (question.signal.aborted || !isCurrent()) return
      setPending({ owner, surface: request.surface })
      try {
        await action(origin)
      } finally {
        if (isCurrent()) {
          setPending(null)
          returnLostFocus(button, null, result)
        }
      }
    } finally {
      if (running.current === question) running.current = null
    }
  }, [origin, owner, result, returnLostFocus])
  return { ask, origin, pending: pending?.owner === owner ? pending : null }
}
