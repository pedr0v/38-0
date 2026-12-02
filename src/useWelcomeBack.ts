import { useEffect, useMemo, useState } from 'react'
import { useAuth } from './authContext'
import { fetchSubscriptionStatus } from './membershipManage'
import { effectiveCareer, loadCareer, loadRecords } from './records'
import { isLapsedMember, lastPaidPlan } from './welcomeBack'

/** What a member offer knows about an account that was a member (`src/welcomeBack.ts`). */
export interface WelcomeBack {
  /** The account was a member and its paid time ended: the offer shows the welcome-back headline. */
  lapsed: boolean
  /** Seasons the account played, for the headline. 0 when the device knows none. */
  seasons: number
  /** The plan key of the last payment, once the server answered in time. Null keeps the default plan. */
  lastPlanKey: string | null
}

const NOT_LAPSED: WelcomeBack = { lapsed: false, seasons: 0, lastPlanKey: null }

/**
 * How long a surface waits for the last plan after it knows the account lapsed. An answer that
 * comes later does not move the selected plan under the player's finger; it is kept for the next
 * surface that opens.
 */
export const LAST_PLAN_WAIT_MS = 1_500

// One read of the subscription status per account and visit, shared by every surface.
const reads = new Map<string, Promise<string | null>>()
const answers = new Map<string, string | null>()

function readLastPlan(userId: string): Promise<string | null> {
  let read = reads.get(userId)
  if (!read) {
    // Fail open: no answer, an error or a rejected request all mean "no last plan", and the offer
    // keeps the plan it opens on anyway.
    read = fetchSubscriptionStatus()
      .then((status) => (status ? lastPaidPlan(status.payments) : null), () => null)
      .then((plan) => {
        answers.set(userId, plan)
        return plan
      })
    reads.set(userId, read)
  }
  return read
}

/**
 * The seasons an account played: the campaign count of its Trophy Room (the "campanhas" tile), the
 * career the device keeps and merges with the cloud copy at sign-in. 0 when nothing can be read.
 */
export function seasonsPlayed(userId: string): number {
  try {
    return Math.max(effectiveCareer(loadCareer(userId)).campaigns, loadRecords(userId).length)
  } catch {
    return 0
  }
}

/**
 * How long a member offer waits for the profile of a signed-in account before it shows the regular
 * headline and counts its view anyway (`useOfferAccountSettled`).
 */
export const OFFER_ACCOUNT_WAIT_MS = 3_000

/**
 * Whether a member offer knows the account it speaks to: no session is left to resolve and the
 * profile of a signed-in account answered. Before that, the offer cannot tell an account that was a
 * member from any other, so the plans page holds its headline and does not count its view yet: a
 * page opened by a link (a reload, an e-mail, a campaign) is up before the profile. A visitor with
 * no saved session is known at once. Once true it stays true (a sign-in on the page changes the
 * headline as any answer does), and it turns true after OFFER_ACCOUNT_WAIT_MS whatever happened, so a
 * profile that never answers leaves the regular headline, not an empty one.
 */
export function useOfferAccountSettled(): boolean {
  const auth = useAuth()
  const known = auth.ready && auth.paidResolved
  const [settled, setSettled] = useState(known)
  if (known && !settled) setSettled(true)
  useEffect(() => {
    if (settled) return
    const deadline = window.setTimeout(() => setSettled(true), OFFER_ACCOUNT_WAIT_MS)
    return () => window.clearTimeout(deadline)
  }, [settled])
  return settled || known
}

export function resetWelcomeBackForTests(): void {
  reads.clear()
  answers.clear()
}

/**
 * The welcome-back state of the signed-in account. Whether the account lapsed comes from the
 * account context alone, so the headline needs no request. Only a lapsed account asks the server
 * for its last plan (`membership_subscription_status`), once per visit; a visitor, a member and an
 * account that never paid send nothing.
 */
export function useWelcomeBack(): WelcomeBack {
  const auth = useAuth()
  const [now] = useState(Date.now)
  const userId = isLapsedMember(auth, now) ? auth.userId : null
  const seasons = useMemo(() => (userId ? seasonsPlayed(userId) : 0), [userId])
  // A surface opened after the answer came starts with it: the picker never moves.
  const [answer, setAnswer] = useState<{ userId: string; plan: string | null } | null>(
    () => (userId && answers.has(userId) ? { userId, plan: answers.get(userId) ?? null } : null),
  )

  useEffect(() => {
    if (!userId) return
    let waiting = true
    const deadline = window.setTimeout(() => { waiting = false }, LAST_PLAN_WAIT_MS)
    void readLastPlan(userId).then((plan) => {
      if (waiting) setAnswer((current) => (current?.userId === userId ? current : { userId, plan }))
    })
    return () => {
      waiting = false
      window.clearTimeout(deadline)
    }
  }, [userId])

  if (!userId) return NOT_LAPSED
  return { lapsed: true, seasons, lastPlanKey: answer?.userId === userId ? answer.plan : null }
}
