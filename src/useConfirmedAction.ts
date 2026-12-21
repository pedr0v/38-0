import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from './authContext'
import { askConfirm, type ConfirmRequest } from './confirm'
import { useLostFocusReturn } from './useLostFocusReturn'
import type { Confirmation } from './confirmedRequest'

// React can batch A → B → A. Only the provider sees every transition.
export function useConfirmedAction(userId: string | null, enabled = true) {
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

  const ask = useCallback(async (
    button: HTMLElement,
    request: ConfirmRequest,
    action: (origin: Confirmation) => Promise<void>,
  ) => {
    const isCurrent = () => active.current === owner && owner.enabled && (owner.isSessionCurrent?.() ?? true)
    if (running.current || !isCurrent()) return
    const question = new AbortController()
    running.current = question
    try {
      // Safari does not focus the opener on a click. The sheet returns focus to it.
      button.focus({ preventScroll: true })
      if (!isCurrent()) return
      const yes = await askConfirm(request, question.signal)
      if (!yes || question.signal.aborted || !isCurrent()) return
      setPending({ owner, surface: request.surface })
      try {
        await action({ userId: owner.userId, isCurrent })
      } finally {
        if (isCurrent()) {
          setPending(null)
          returnLostFocus(button)
        }
      }
    } finally {
      if (running.current === question) running.current = null
    }
  }, [owner, returnLostFocus])
  return { ask, pending: pending?.owner === owner ? pending : null }
}
