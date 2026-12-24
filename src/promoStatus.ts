// The promo status of the page: one read of `membership_promo_status` a minute, shared by every
// screen that shows a promotion (the top bar, the notices, the plans page, the lifetime offer).
//
// Nothing is read while the tab is hidden. A tab that comes back to the foreground reads once
// (src/tabReturn.ts): an offer paid in another tab must leave this one too.
import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { fetchMembershipPromoStatus } from './billing'
import type { MembershipPromoStatus } from './membershipTiers'
import { onTabReturn } from './tabReturn'

const PROMO_READ_MS = 60_000
// Past the time a refused session takes to refresh (REFUSED_SESSION_WAIT_MS), within the minute.
const PROMO_READ_TIMEOUT_MS = 20_000

interface PromoAccount {
  userId?: string | null
  paid: boolean
  patron: boolean
  paidUntil?: string | null
  patronUntil?: string | null
  renewsAt?: string | null
  provider: string | null
  subscriptionActive: boolean
  subscriptionCanceled?: boolean
}

interface PromoSnapshot {
  rows: readonly MembershipPromoStatus[]
  loaded: boolean
  /** The account key of the readers when this read was sent. */
  account?: string
}
const EMPTY_SNAPSHOT: PromoSnapshot = { rows: [], loaded: false }
let snapshot = EMPTY_SNAPSHOT
let inflight: Promise<void> | null = null
let refreshAgain = false
let timer: ReturnType<typeof setInterval> | null = null
let stopWatchingTab: (() => void) | null = null
const listeners = new Set<() => void>()
// The account key the readers on screen show, and the one it was when the latest read was sent.
let shownAccount: string | undefined
let readAccount: string | undefined

const tabHidden = () => document.visibilityState === 'hidden'

// Rejects at the limit instead of only aborting: loading the client or its session can hang before
// there is a request to abort, and the next read waits for this one to end.
function readPromoStatus(): Promise<MembershipPromoStatus[]> {
  const controller = new AbortController()
  return new Promise((resolve, reject) => {
    const limit = setTimeout(() => {
      reject(new Error(`no answer in ${PROMO_READ_TIMEOUT_MS} ms`))
      controller.abort()
    }, PROMO_READ_TIMEOUT_MS)
    fetchMembershipPromoStatus(controller.signal).finally(() => clearTimeout(limit)).then(resolve, reject)
  })
}

function refreshPromoSnapshot(): void {
  // The return to the tab reads whatever changed meanwhile.
  if (tabHidden()) return
  if (inflight) {
    // A read already in flight may carry the previous session: read once more after it.
    refreshAgain = true
    return
  }
  const account = shownAccount
  readAccount = account
  inflight = readPromoStatus().then((rows) => {
    if (listeners.size === 0) return
    snapshot = { rows, loaded: true, account }
    for (const listener of listeners) listener()
    // A read that failed or was cut keeps the last answer: it says nothing about the offers.
  }).catch((error) => console.warn('[promo-status] read failed', error)).finally(() => {
    inflight = null
    const again = refreshAgain
    refreshAgain = false
    if (again && listeners.size > 0) refreshPromoSnapshot()
  })
}

function stopTimer(): void {
  if (timer) clearInterval(timer)
  timer = null
}

function startTimer(): void {
  stopTimer()
  if (!tabHidden()) timer = setInterval(refreshPromoSnapshot, PROMO_READ_MS)
}

function watchTab(): () => void {
  const onVisibility = () => { if (tabHidden()) stopTimer() }
  document.addEventListener('visibilitychange', onVisibility)
  // The minute starts over at the read of the return, so the two never come together.
  const stopTabReturn = onTabReturn(() => {
    refreshPromoSnapshot()
    startTimer()
  })
  return () => {
    document.removeEventListener('visibilitychange', onVisibility)
    stopTabReturn()
  }
}

function subscribePromoSnapshot(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    refreshPromoSnapshot()
    startTimer()
    stopWatchingTab = watchTab()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    stopTimer()
    stopWatchingTab?.()
    stopWatchingTab = null
    // Nothing on screen reads it: the next reader starts from a fresh server read.
    snapshot = EMPTY_SNAPSHOT
  }
}

/**
 * Reads the promo status again now, for a reader that learned the server's answer changed (a
 * checkout that refused an offer). Only while something on screen reads it.
 */
export function refreshMembershipPromoStatus(): void {
  if (listeners.size > 0) refreshPromoSnapshot()
}

const noSubscription = () => () => {}
const readSnapshot = () => snapshot
const readEmpty = () => EMPTY_SNAPSHOT

/**
 * What the status answers for: the account and its membership. A change (sign-in, sign-out, a paid
 * offer) reads the status again, so an offer the account just bought disappears at once.
 */
export function promoAccountKey(account: PromoAccount): string {
  return [account.userId ?? 'guest', account.paid, account.patron, account.paidUntil ?? '', account.patronUntil ?? '',
    account.renewsAt ?? '', account.provider ?? '', account.subscriptionActive, account.subscriptionCanceled === true].join('|')
}

/** The user of an account key (`promoAccountKey` puts it first). */
const userOf = (accountKey: string | undefined) => accountKey?.split('|', 1)[0]

/**
 * The promo rows of the shared read. A reader that is not `enabled` neither reads nor keeps the
 * read going. `accountKey` (`promoAccountKey`) is what the answer is for: a change (sign-in,
 * sign-out, a purchase) reads again at once. Until that answer arrives the per-account columns of the
 * rows keep only what still holds: nothing for another user, and for the same user the refusals (an
 * offer sells once per account). The approval of a Black Friday offer may be of the one just bought,
 * so it no longer counts. The free trial keeps its approval: taking it makes the account a member,
 * and a member is never offered it (`useMemberTrial`).
 */
export function usePromoStatus(enabled: boolean, accountKey: string): { rows: readonly MembershipPromoStatus[]; loaded: boolean } {
  // Before the store subscription reads (layout effects run first), so that read already counts
  // for this account and the page sends one read, not two.
  useLayoutEffect(() => {
    if (enabled) shownAccount = accountKey
  }, [enabled, accountKey])
  const state = useSyncExternalStore(enabled ? subscribePromoSnapshot : noSubscription, enabled ? readSnapshot : readEmpty, readEmpty)
  useEffect(() => {
    if (enabled && readAccount !== accountKey) refreshPromoSnapshot()
  }, [enabled, accountKey])
  const current = state.account === accountKey
  const sameUser = userOf(state.account) === userOf(accountKey)
  const rows = useMemo(() => {
    if (current) return state.rows
    return state.rows.map((row) => {
      const kept = (answer: boolean | null | undefined) =>
        sameUser && (answer === false || !row.key.startsWith('black-2026-')) ? answer : null
      return { ...row, eligible: kept(row.eligible), eligibleUsd: kept(row.eligibleUsd) }
    })
  }, [current, sameUser, state.rows])
  return { rows, loaded: state.loaded }
}
