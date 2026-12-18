import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { stopCheckoutTrip, type CheckoutOptions, type CheckoutResult } from './billing'
import { TRIAL_DAYS } from './memberTrial'
import { brasiliaDay, trialFirstChargeAt } from './memberTrialDates'
import { CHECKOUT_LEFT } from './offerErrors'

/** What the sheet before a trial checkout shows (`MemberTrialIntro`). */
export interface MemberTrialIntroView {
  /** One per question: a new one is a new sheet, which takes the focus again. */
  id: number
  firstChargeAt: Date
  /** The server answered another day than the one shown before, so the sheet asks again. */
  moved: boolean
  /** The visitor said yes and the checkout is on its way. */
  opening: boolean
}

/**
 * The step between a trial intent and the Asaas page. `run` shows the sheet with the day of the
 * first charge and calls `open` only on a yes, so going back leaves no open checkout behind. `open`
 * gets a check for the server's own day, to call before it leaves the page: the sheet can stay open
 * past midnight and the clock of the device can be wrong, and the day on the sheet must be the one
 * Asaas got. On another day the sheet asks again with that one.
 *
 * `open` also gets `stillLeaving`, to call right before the page leaves: Back after the server's
 * answer still stays on the page. Back once the page is leaving stops the browser's navigation, so
 * the sheet never closes while the Asaas page goes on loading behind it, and the next try of that
 * checkout is not counted again (`stopCheckoutTrip`).
 *
 * The question belongs to `account`: when it changes, or the caller leaves the screen, the sheet
 * closes with a no. After a yes the sheet stays up until the page leaves, or until `open` fails.
 */
export function useMemberTrialIntro(account: string | null) {
  const [view, setView] = useState<MemberTrialIntroView | null>(null)
  const answerRef = useRef<((yes: boolean) => void) | null>(null)
  // The run on screen. Leaving moves it on, so a checkout that answers later goes nowhere.
  const runRef = useRef(0)
  const nextId = useRef(0)
  // The run whose page is leaving for the checkout (`stillLeaving` said yes).
  const leavingRef = useRef(-1)

  const leave = useCallback(() => {
    // The page is on its way to Asaas: Back stops it there and stays, with nothing to come back from.
    if (leavingRef.current === runRef.current) {
      window.stop()
      stopCheckoutTrip()
    }
    leavingRef.current = -1
    runRef.current += 1
    const answer = answerRef.current
    answerRef.current = null
    setView(null)
    answer?.(false)
  }, [])

  const accept = useCallback(() => {
    const answer = answerRef.current
    if (!answer) return
    answerRef.current = null
    setView((current) => current && { ...current, opening: true })
    answer(true)
  }, [])

  const run = useCallback(async (
    open: (checks: Required<Pick<CheckoutOptions, 'confirmFirstCharge' | 'stillLeaving'>>) => Promise<CheckoutResult>,
  ): Promise<CheckoutResult> => {
    leave()
    const id = runRef.current
    const ask = (firstChargeAt: Date, moved: boolean) => new Promise<boolean>((resolve) => {
      answerRef.current = resolve
      setView({ id: nextId.current++, firstChargeAt, moved, opening: false })
    })
    const shown = trialFirstChargeAt(Date.now(), TRIAL_DAYS)
    if (!(await ask(shown, false))) return { ok: false, code: CHECKOUT_LEFT }
    let opened = false
    try {
      const result = await open({
        confirmFirstCharge: async (firstChargeAt) => {
          if (runRef.current !== id) return false
          return brasiliaDay(firstChargeAt) === brasiliaDay(shown) || ask(new Date(firstChargeAt), true)
        },
        stillLeaving: () => {
          if (runRef.current !== id) return false
          leavingRef.current = id
          return true
        },
      })
      opened = result.ok
      return result
    } finally {
      if (!opened && runRef.current === id) leave()
    }
  }, [leave])

  useLayoutEffect(() => leave, [account, leave])

  return { view, run, accept, leave }
}
