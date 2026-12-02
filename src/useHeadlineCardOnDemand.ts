import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from './authContext'
import { L } from './i18n'
import type { HeadlineCardPrint } from './share'

export type { HeadlineCardPrint }

/**
 * How long the headline card waits for the profile of a signed-in account, from the moment there
 * is a headline to save. Until the profile is in, a Patrono reads as "not a Patrono" and would get
 * the standard print; past this limit the card is the standard print, so a profile that never
 * comes holds no button.
 */
export const HEADLINE_CARD_PROFILE_WAIT_MS = 4000

/** What the save button of a final paper reads while a tap waits for the profile of the account. */
export function headlineCardWaitingLabel(): string {
  return L('Preparando a imagem…', 'Preparing the image…', 'Preparando la imagen…')
}

/** What a tap on a save or share button of the headline card left behind, for the headline `key`. */
interface CardWork<Key, Action> {
  key: Key
  /** The tap waits for the profile of the account before it draws. */
  waiting: boolean
  /** The action whose image could not be generated: "Tentar de novo" runs it again. */
  failed: Action | null
}

export interface HeadlineCardOnDemand<Action> {
  /** Whether the account is known, regardless of the save deadline. */
  accountKnown: boolean
  /** The print of this account, or the standard print after the deadline. Null while waiting. */
  print: HeadlineCardPrint | null
  /** A tap is waiting for the profile of the account: the save button says so and takes no other tap. */
  waiting: boolean
  /** The action of the last tap whose image could not be generated, null when there is none. */
  failed: Action | null
  /**
   * The image for a tap. `ready` is the image drawn beforehand for this print, when there is one.
   * Without it the card is drawn now by `make`, for the print of the account: at once when the
   * account is known, else when its profile lands or the wait is over. Resolves to null when the
   * image cannot be generated; the failure is logged and kept in `failed`.
   */
  draw: (action: Action, ready: Blob | null, make: (print: HeadlineCardPrint) => Promise<Blob>) => Promise<Blob | null>
}

/**
 * The headline card of a final paper, for the taps that find no image drawn beforehand
 * (`buildHeadlineCard` in src/share.ts): which print the account gets, and what the screen shows
 * when the image cannot be generated. `key` names the headline on screen (a campaign, a room
 * headline), so nothing a tap left behind shows on another one.
 */
export function useHeadlineCardOnDemand<Action, Key extends string | number = string | number>(key: Key | null): HeadlineCardOnDemand<Action> {
  const auth = useAuth()
  // Omitted by older standalone test providers: a profile that is in.
  const { paidResolved = true } = auth
  const known = auth.ready && paidResolved
  // One wait per stretch of time with a headline on screen and an account that is not known. `over`
  // says that this one ran out; a profile that lands later still counts, and ends the wait.
  const waits = key !== null && !known
  const [wait, setWait] = useState({ waits, over: false })
  if (wait.waits !== waits) setWait({ waits, over: false })
  useEffect(() => {
    if (!waits) return
    const timer = window.setTimeout(() => setWait((now) => (now.waits ? { waits: true, over: true } : now)), HEADLINE_CARD_PROFILE_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [waits])
  const patron = known ? auth.patron : wait.waits && wait.over ? false : null
  const print = useMemo<HeadlineCardPrint | null>(() => (patron === null ? null : { patron }), [patron])

  // The taps that wait for the print. A screen that goes away answers none of them.
  const latestPrint = useRef(print)
  const waiters = useRef<((print: HeadlineCardPrint) => void)[]>([])
  useEffect(() => {
    latestPrint.current = print
    if (print) for (const answer of waiters.current.splice(0)) answer(print)
  }, [print])

  const [work, setWork] = useState<CardWork<Key, Action> | null>(null)
  const current = work !== null && work.key === key ? work : null

  const draw = useCallback<HeadlineCardOnDemand<Action>['draw']>(async (action, ready, make) => {
    if (key === null) return null
    const settle = (failed: Action | null) =>
      setWork((before) => (failed === null && before?.key !== key ? before : { key, waiting: false, failed }))
    if (ready) {
      settle(null)
      return ready
    }
    try {
      // An account that is known draws inside the tap, with nothing awaited before the card.
      let accountPrint = latestPrint.current
      if (!accountPrint) {
        setWork({ key, waiting: true, failed: null })
        accountPrint = await new Promise<HeadlineCardPrint>((resolve) => { waiters.current.push(resolve) })
      }
      const blob = await make(accountPrint)
      settle(null)
      return blob
    } catch (error) {
      // A phone short of memory hands no PNG back (`toBlob` calls back with null).
      console.warn('[share] headline card not generated:', error)
      settle(action)
      return null
    }
  }, [key])

  return { accountKnown: known, print, waiting: current?.waiting ?? false, failed: current?.failed ?? null, draw }
}
