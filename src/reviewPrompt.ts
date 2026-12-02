// The native store review request (App Store / Google Play) at a few good moments.
//
// The request goes through @capacitor-community/in-app-review: AppStore.requestReview (iOS 17+) or
// SKStoreReviewController on iOS, the Play In-App Review API on Android. That is native code, so it
// only exists in binaries built from 1.0.2 on. This JS also reaches older binaries through OTA:
// there Capacitor.isPluginAvailable('InAppReview') is false and nothing happens (no request, no
// counter, no event). The website never asks: isNativeExperience() guards every entry point, so
// the web stores nothing and schedules nothing.
//
// When: a solo campaign that closes with a title, a promotion in the multiplayer divisions
// ("acesso"), the Weekend League podium, the top 3 of a room, and the 5th completed draft.
// Never: right after a defeat, during a purchase, a sign-in or a live room/match, while the push
// question (src/components/PushOptInPrompt.tsx) waits or is open, or in the first session of the
// device. At most one request every 60 days and 3 in 365 days per device. iOS and Google Play
// apply their own quotas on top and may show nothing; the app never learns the answer.
//
// A moment stopped by one of those is lost, with one exception: the 5th draft comes once per
// device, so when only a hold was in its way (a purchase, a sign-in, a live room/match, the push
// question) the request waits for the next completed solo draft. It never goes out when the hold
// ends: that would put the store sheet right behind the sheet that held it.

import { Capacitor } from '@capacitor/core'
import { useEffect, useRef } from 'react'
import { isFirstSession, trackPosthogEvent } from './analytics'
import { isNativeApp, isNativeExperience } from './native'
import { nativeStoreBusy } from './nativeBilling'
import { otaHoldActive } from './ota'

export type ReviewPromptTrigger =
  | 'campaign_title' // a solo campaign closed with a title
  | 'division_promotion' // promoted in the multiplayer divisions
  | 'weekend_podium' // 1st to 3rd of a settled Weekend League
  | 'room_top3' // 1st to 3rd of a finished multiplayer room
  | 'fifth_draft' // the 5th completed solo draft

export type ReviewPromptBusy = 'purchase' | 'login' | 'live' | 'push-opt-in'
export type ReviewPromptBlock = 'first_session' | 'after_loss' | ReviewPromptBusy | 'too_soon' | 'year_limit'

const DAY_MS = 24 * 60 * 60 * 1000
export const REVIEW_PROMPT_MIN_GAP_MS = 60 * DAY_MS
export const REVIEW_PROMPT_WINDOW_MS = 365 * DAY_MS
export const REVIEW_PROMPT_MAX_PER_WINDOW = 3
export const REVIEW_PROMPT_DRAFT_MILESTONE = 5
// The moment renders first (the final paper, the podium): the store sheet comes a beat later.
export const REVIEW_PROMPT_DELAY_MS = 1500
// Per device, not per account: the limits are the device's.
export const REVIEW_PROMPT_STATE_KEY = '38-0:review-prompt:v1'
export const REVIEW_PROMPT_PLUGIN = 'InAppReview'

export interface ReviewPromptState {
  /** When each request was made (epoch ms), oldest first. Only the last 3 are kept. */
  requests: number[]
  /** Solo drafts completed since the binary could ask. Stops at the milestone. */
  drafts: number
  /**
   * The 5th-draft request met only a hold and waits for the next completed draft. Stored only
   * while true, so the entry of a device that is not waiting is the same as before this field.
   */
  draftAskPending?: boolean
}

export interface ReviewPromptContext {
  now: number
  firstSession: boolean
  /** The player's last match was a defeat. */
  afterLoss: boolean
  busy: ReviewPromptBusy | null
}

/**
 * Why a request must not be made now, or null when it may. The pure rule: the caller gathers the
 * facts. A request in the future (the clock went back) counts as a recent one.
 */
export function reviewPromptBlockedBy(requests: readonly number[], context: ReviewPromptContext): ReviewPromptBlock | null {
  if (context.firstSession) return 'first_session'
  if (context.afterLoss) return 'after_loss'
  if (context.busy) return context.busy
  const inWindow = requests.filter((at) => context.now - at < REVIEW_PROMPT_WINDOW_MS)
  if (inWindow.some((at) => context.now - at < REVIEW_PROMPT_MIN_GAP_MS)) return 'too_soon'
  if (inWindow.length >= REVIEW_PROMPT_MAX_PER_WINDOW) return 'year_limit'
  return null
}

export function sanitizeReviewPromptState(value: unknown): ReviewPromptState {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const requests = Array.isArray(record.requests)
    ? record.requests.filter((at): at is number => typeof at === 'number' && Number.isFinite(at) && at > 0)
    : []
  const drafts = typeof record.drafts === 'number' && Number.isInteger(record.drafts) && record.drafts > 0
    ? Math.min(record.drafts, REVIEW_PROMPT_DRAFT_MILESTONE)
    : 0
  const state: ReviewPromptState = { requests: requests.sort((a, b) => a - b).slice(-REVIEW_PROMPT_MAX_PER_WINDOW), drafts }
  if (record.draftAskPending === true && drafts >= REVIEW_PROMPT_DRAFT_MILESTONE) state.draftAskPending = true
  return state
}

export function readReviewPromptState(): ReviewPromptState {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(REVIEW_PROMPT_STATE_KEY)
    return sanitizeReviewPromptState(raw ? JSON.parse(raw) : null)
  } catch {
    return sanitizeReviewPromptState(null)
  }
}

// False when the state could not be stored. Then nothing is asked: without the record the limits
// could not hold.
function writeReviewPromptState(state: ReviewPromptState): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(REVIEW_PROMPT_STATE_KEY, JSON.stringify(sanitizeReviewPromptState(state)))
    return true
  } catch {
    return false
  }
}

// "Something is going on that a store sheet would interrupt", mirrored by the screens that know.
// The OTA gate (src/ota.ts) already knows the sign-in round trip and the solo match broadcast.
export type ReviewPromptHold = 'account' | 'live-room' | 'push-opt-in' | 'onboarding'
const holds = new Set<ReviewPromptHold>()

export function setReviewPromptHold(hold: ReviewPromptHold, held: boolean): void {
  if (held) holds.add(hold)
  else holds.delete(hold)
}

export function reviewPromptBusy(): ReviewPromptBusy | null {
  // A store purchase in flight (read live, like the OTA gate does).
  if (nativeStoreBusy()) return 'purchase'
  // The account modal (e-mail code, store plans) or an Apple/Google sign-in in the system browser.
  if (holds.has('account') || otaHoldActive('auth')) return 'login'
  // A multiplayer room that is not over yet, or a solo match on air.
  if (holds.has('live-room') || otaHoldActive('live-broadcast')) return 'live'
  // The app's own push question, waiting for a calm screen or open: it comes first.
  if (holds.has('push-opt-in')) return 'push-opt-in'
  return null
}

/**
 * A native app whose binary has the review plugin. isNativeExperience(): never on the website.
 * isNativeApp(): never in the store screenshot build (the native bundle in a browser). The plugin:
 * never in a binary from before 1.0.2 that runs this bundle by OTA.
 */
export function reviewPromptAvailable(): boolean {
  try {
    return isNativeExperience() && isNativeApp() && Capacitor.isPluginAvailable(REVIEW_PROMPT_PLUGIN)
  } catch {
    return false
  }
}

/**
 * Asks the store for the review sheet when the rule allows it. Resolves true when the request was
 * made (recorded, counted in PostHog and sent to the store), false otherwise. Never throws.
 */
export async function requestReviewAt(
  trigger: ReviewPromptTrigger,
  options: { afterLoss?: boolean } = {},
  now: number = Date.now(),
): Promise<boolean> {
  try {
    if (!reviewPromptAvailable()) return false
    const state = readReviewPromptState()
    const context: ReviewPromptContext = {
      now,
      firstSession: isFirstSession(),
      afterLoss: options.afterLoss === true,
      busy: reviewPromptBusy(),
    }
    if (reviewPromptBlockedBy(state.requests, context)) {
      if (trigger === 'fifth_draft') {
        // The milestone comes once: it waits for the next completed draft when a hold alone was in
        // its way, and is over when another rule (first session, 60 days, 3 a year) is too.
        const onlyHeld = reviewPromptBlockedBy(state.requests, { ...context, busy: null }) === null
        if (onlyHeld !== (state.draftAskPending === true)) writeReviewPromptState({ ...state, draftAskPending: onlyHeld })
      }
      return false
    }
    // Recorded before the first await, so two moments at once cannot both ask. A request of any
    // moment settles a waiting 5th draft: the 60 days start again.
    const requests = [...state.requests.filter((at) => now - at < REVIEW_PROMPT_WINDOW_MS), now]
    if (!writeReviewPromptState({ ...state, requests, draftAskPending: false })) return false
    trackPosthogEvent('review_prompt_requested', { trigger, request_number: requests.length })
    try {
      const { InAppReview } = await import('@capacitor-community/in-app-review')
      await InAppReview.requestReview()
    } catch {
      // The store decides whether a sheet shows (Play without the Play Store, quotas): fail-open.
    }
    return true
  } catch {
    return false
  }
}

/** Requests after a short delay; the returned function cancels it. A no-op outside the app. */
export function scheduleReviewPrompt(
  trigger: ReviewPromptTrigger,
  options: { afterLoss?: boolean } = {},
  delayMs: number = REVIEW_PROMPT_DELAY_MS,
): () => void {
  if (!isNativeExperience() || typeof window === 'undefined') return () => {}
  const timer = window.setTimeout(() => { void requestReviewAt(trigger, options) }, delayMs)
  return () => window.clearTimeout(timer)
}

/**
 * Counts a completed solo draft and asks at the 5th. Only in a binary that can ask, so the 5th is
 * counted from the first build with the plugin. A 5th-draft request that met only a hold asks at
 * the next completed draft instead. Returns the count (0 when nothing was counted).
 */
export function noteCompletedDraft(): number {
  try {
    if (!reviewPromptAvailable()) return 0
    const state = readReviewPromptState()
    if (state.drafts >= REVIEW_PROMPT_DRAFT_MILESTONE) {
      if (state.draftAskPending) scheduleReviewPrompt('fifth_draft')
      return state.drafts
    }
    const drafts = state.drafts + 1
    if (!writeReviewPromptState({ ...state, drafts })) return 0
    if (drafts === REVIEW_PROMPT_DRAFT_MILESTONE) scheduleReviewPrompt('fifth_draft')
    return drafts
  } catch {
    return 0
  }
}

/**
 * A good moment on screen. `trigger` is null while there is none. The request goes out after a
 * short delay and is dropped if the moment goes away first (the screen closed).
 * `onlyAfterTransition`: the moment must start while this screen is open for the same `key` (a
 * campaign or a room that ends in front of the player), not be found already there (a finished
 * campaign restored at launch, a finished room reopened later).
 */
export function useReviewPromptMoment(
  trigger: ReviewPromptTrigger | null,
  options: { key?: string | number | null; afterLoss?: boolean; onlyAfterTransition?: boolean } = {},
): void {
  const { key = null, afterLoss = false, onlyAfterTransition = false } = options
  // The last key seen without the moment. undefined: none yet.
  const keyWithoutMomentRef = useRef<string | number | null | undefined>(undefined)
  useEffect(() => {
    if (!trigger) {
      keyWithoutMomentRef.current = key
      return
    }
    if (!isNativeExperience()) return
    if (onlyAfterTransition && keyWithoutMomentRef.current !== key) return
    return scheduleReviewPrompt(trigger, { afterLoss })
  }, [trigger, key, afterLoss, onlyAfterTransition])
}

/** Test seam. */
export function resetReviewPromptForTests(): void {
  holds.clear()
}
