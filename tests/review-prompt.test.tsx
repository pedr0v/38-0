// @vitest-environment jsdom
//
// The native store review request (src/reviewPrompt.ts): the eligibility rule, the per-device
// limits, the native/plugin guards (the website and binaries before 1.0.2 never ask), the
// review_prompt_requested event and the 5th-draft milestone, which waits for the next completed
// draft when only a hold (the push question, the account sheet) was in its way.
import './dom-setup'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReviewPromptContext, ReviewPromptTrigger } from '../src/reviewPrompt'

const KEY = 'phc_testKey1234567890'
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-11-20T15:00:00.000Z')

// The device: a real iOS/Android app (Capacitor native platform) and whether its binary has the plugin.
const device = vi.hoisted(() => ({ native: true, platform: 'ios', plugin: true }))
const store = vi.hoisted(() => ({ requestReview: vi.fn(async () => {}) }))
const billing = vi.hoisted(() => ({ busy: false }))

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>()
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      getPlatform: () => (device.native ? device.platform : 'web'),
      isNativePlatform: () => device.native,
      // A native plugin answers through its native header, which only a binary that ships it has.
      // A plugin registered with a web fallback answers true in a browser as well: the guards
      // must not rely on this alone.
      isPluginAvailable: (name: string) => device.plugin && name === 'InAppReview',
    },
  }
})
vi.mock('@capacitor-community/in-app-review', () => ({
  InAppReview: { requestReview: () => store.requestReview() },
}))
vi.mock('../src/nativeBilling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeBilling')>()),
  nativeStoreBusy: () => billing.busy,
}))

type ReviewPromptModule = typeof import('../src/reviewPrompt')

// Fresh modules per case: analytics caches the session's player type, posthog its queue.
async function load({ session = 'returning' as 'new' | 'returning' | null } = {}) {
  if (session) sessionStorage.setItem('38-0:analytics:player-type:v1', session)
  const reviewPrompt = await import('../src/reviewPrompt')
  const ota = await import('../src/ota')
  const posthog = await import('../src/posthog')
  posthog.resetPosthogForTests()
  ota.resetOtaForTests()
  reviewPrompt.resetReviewPromptForTests()
  return { reviewPrompt, ota, posthog }
}

function storedState(): { requests: number[]; drafts: number; draftAskPending?: boolean } | null {
  const raw = localStorage.getItem('38-0:review-prompt:v1')
  return raw ? JSON.parse(raw) : null
}

function reviewEvents(posthog: typeof import('../src/posthog')) {
  return posthog.posthogQueueForTests()
    .filter((call) => call.kind === 'capture' && call.event === 'review_prompt_requested')
    .map((call) => (call as { properties: Record<string, unknown> }).properties)
}

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  vi.stubEnv('VITE_NATIVE_APP', '1')
  vi.stubEnv('VITE_POSTHOG_KEY', KEY)
  vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', '1')
  device.native = true
  device.platform = 'ios'
  device.plugin = true
  billing.busy = false
  store.requestReview.mockReset()
  store.requestReview.mockImplementation(async () => {})
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('reviewPromptBlockedBy: when the app may ask', () => {
  const ok: ReviewPromptContext = { now: NOW, firstSession: false, afterLoss: false, busy: null }

  it('asks a returning player at a good moment with no request in the last 60 days', async () => {
    const { reviewPrompt } = await load()
    expect(reviewPrompt.reviewPromptBlockedBy([], ok)).toBeNull()
    expect(reviewPrompt.reviewPromptBlockedBy([NOW - 400 * DAY], ok)).toBeNull()
  })

  it('never in the first session, after a defeat, during a purchase, a sign-in, a live room or the push question', async () => {
    const { reviewPrompt } = await load()
    const blocked = (context: Partial<typeof ok>) => reviewPrompt.reviewPromptBlockedBy([], { ...ok, ...context })
    expect(blocked({ firstSession: true })).toBe('first_session')
    expect(blocked({ afterLoss: true })).toBe('after_loss')
    expect(blocked({ busy: 'purchase' })).toBe('purchase')
    expect(blocked({ busy: 'login' })).toBe('login')
    expect(blocked({ busy: 'live' })).toBe('live')
    expect(blocked({ busy: 'push-opt-in' })).toBe('push-opt-in')
  })

  it('waits 60 days after a request', async () => {
    const { reviewPrompt } = await load()
    expect(reviewPrompt.reviewPromptBlockedBy([NOW - 60 * DAY + 1], ok)).toBe('too_soon')
    expect(reviewPrompt.reviewPromptBlockedBy([NOW - 60 * DAY], ok)).toBeNull()
    // A request dated after now (the clock went back) counts as a recent one.
    expect(reviewPrompt.reviewPromptBlockedBy([NOW + 5 * DAY], ok)).toBe('too_soon')
  })

  it('asks at most 3 times in 365 days', async () => {
    const { reviewPrompt } = await load()
    const three = [NOW - 300 * DAY, NOW - 200 * DAY, NOW - 100 * DAY]
    expect(reviewPrompt.reviewPromptBlockedBy(three, ok)).toBe('year_limit')
    // The oldest leaves the 365-day window: two remain, the last one 100 days ago.
    expect(reviewPrompt.reviewPromptBlockedBy([NOW - 365 * DAY, NOW - 200 * DAY, NOW - 100 * DAY], ok)).toBeNull()
  })

  it('a good moment every day for three years: never 2 requests within 60 days nor 4 within 365', async () => {
    const { reviewPrompt } = await load()
    const requests: number[] = []
    for (let day = 0; day < 3 * 365; day++) {
      const now = NOW + day * DAY
      if (!reviewPrompt.reviewPromptBlockedBy(requests, { ...ok, now })) requests.push(now)
    }
    for (let i = 1; i < requests.length; i++) expect(requests[i] - requests[i - 1]).toBeGreaterThanOrEqual(60 * DAY)
    for (const at of requests) {
      expect(requests.filter((other) => other <= at && at - other < 365 * DAY).length).toBeLessThanOrEqual(3)
    }
    // Days 0, 60, 120, then 365, 425, 485, then 730, 790, 850.
    expect(requests.map((at) => Math.round((at - NOW) / DAY))).toEqual([0, 60, 120, 365, 425, 485, 730, 790, 850])
  })
})

describe('the stored state', () => {
  it('keeps only valid timestamps (the last 3, in order) and a draft count up to the milestone', async () => {
    const { reviewPrompt } = await load()
    expect(reviewPrompt.sanitizeReviewPromptState(null)).toEqual({ requests: [], drafts: 0 })
    expect(reviewPrompt.sanitizeReviewPromptState('garbage')).toEqual({ requests: [], drafts: 0 })
    expect(reviewPrompt.sanitizeReviewPromptState({
      requests: [NOW, 'x', -5, NaN, NOW - 3 * DAY, NOW - 2 * DAY, NOW - DAY, null],
      drafts: 9,
    })).toEqual({ requests: [NOW - 2 * DAY, NOW - DAY, NOW], drafts: 5 })
    expect(reviewPrompt.sanitizeReviewPromptState({ requests: [], drafts: 2.5 })).toEqual({ requests: [], drafts: 0 })
  })

  it('keeps the waiting 5th-draft request only at the milestone, and reads a state from before the mark as it was', async () => {
    const { reviewPrompt } = await load()
    const read = (value: unknown) => JSON.stringify(reviewPrompt.sanitizeReviewPromptState(value))
    expect(read({ requests: [NOW], drafts: 5, draftAskPending: true })).toBe(`{"requests":[${NOW}],"drafts":5,"draftAskPending":true}`)
    // Stored by the version before the mark: nothing waits, and no key is added.
    expect(read({ requests: [NOW], drafts: 5 })).toBe(`{"requests":[${NOW}],"drafts":5}`)
    expect(read({ requests: [], drafts: 3 })).toBe('{"requests":[],"drafts":3}')
    // Only `true` at the milestone counts.
    expect(read({ requests: [], drafts: 4, draftAskPending: true })).toBe('{"requests":[],"drafts":4}')
    for (const mark of [false, 1, 'true', null]) {
      expect(read({ requests: [], drafts: 5, draftAskPending: mark })).toBe('{"requests":[],"drafts":5}')
    }

    localStorage.setItem('38-0:review-prompt:v1', JSON.stringify({ requests: [NOW - 90 * DAY], drafts: 5 }))
    expect(reviewPrompt.readReviewPromptState()).toEqual({ requests: [NOW - 90 * DAY], drafts: 5 })
  })

  it('reads a corrupted entry as empty', async () => {
    localStorage.setItem('38-0:review-prompt:v1', '{not json')
    const { reviewPrompt } = await load()
    expect(reviewPrompt.readReviewPromptState()).toEqual({ requests: [], drafts: 0 })
  })
})

describe('requestReviewAt', () => {
  it('asks the store once, keeps the date on the device and sends review_prompt_requested', async () => {
    const { reviewPrompt, posthog } = await load()
    await expect(reviewPrompt.requestReviewAt('room_top3', {}, NOW)).resolves.toBe(true)
    expect(store.requestReview).toHaveBeenCalledTimes(1)
    expect(storedState()).toEqual({ requests: [NOW], drafts: 0 })
    expect(reviewEvents(posthog)).toEqual([expect.objectContaining({
      trigger: 'room_top3',
      request_number: 1,
      platform: 'ios',
      site_host: 'app',
    })])
  })

  it('never asks on the website and stores nothing there', async () => {
    device.native = false
    vi.stubEnv('VITE_NATIVE_APP', '')
    const { reviewPrompt, posthog } = await load()
    expect(reviewPrompt.reviewPromptAvailable()).toBe(false)
    await expect(reviewPrompt.requestReviewAt('campaign_title', {}, NOW)).resolves.toBe(false)
    expect(reviewPrompt.noteCompletedDraft()).toBe(0)
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(localStorage.getItem('38-0:review-prompt:v1')).toBeNull()
    expect(reviewEvents(posthog)).toEqual([])
  })

  it('never asks in the store screenshot build (the native bundle in a browser)', async () => {
    device.native = false
    const { reviewPrompt } = await load()
    await expect(reviewPrompt.requestReviewAt('campaign_title', {}, NOW)).resolves.toBe(false)
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(localStorage.getItem('38-0:review-prompt:v1')).toBeNull()
  })

  it('does nothing in a binary without the plugin (1.0.1 running this bundle by OTA)', async () => {
    device.plugin = false
    const { reviewPrompt, posthog } = await load()
    await expect(reviewPrompt.requestReviewAt('weekend_podium', {}, NOW)).resolves.toBe(false)
    expect(reviewPrompt.noteCompletedDraft()).toBe(0)
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(localStorage.getItem('38-0:review-prompt:v1')).toBeNull()
    expect(reviewEvents(posthog)).toEqual([])
  })

  it('works on Android too (no PostHog event there: the Android app sends none)', async () => {
    device.platform = 'android'
    const { reviewPrompt, posthog } = await load()
    await expect(reviewPrompt.requestReviewAt('fifth_draft', {}, NOW)).resolves.toBe(true)
    expect(store.requestReview).toHaveBeenCalledTimes(1)
    expect(reviewEvents(posthog)).toEqual([])
  })

  it('not in the first session of the device', async () => {
    const { reviewPrompt } = await load({ session: 'new' })
    await expect(reviewPrompt.requestReviewAt('campaign_title', {}, NOW)).resolves.toBe(false)
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(storedState()).toBeNull()
  })

  it('the first session is the one that found the device without any game or analytics state', async () => {
    let modules = await load({ session: null })
    expect(modules.reviewPrompt.reviewPromptBlockedBy([], {
      now: NOW, firstSession: (await import('../src/analytics')).isFirstSession(), afterLoss: false, busy: null,
    })).toBe('first_session')
    // The app is relaunched: a new session on a device that already played.
    vi.resetModules()
    sessionStorage.clear()
    modules = await load({ session: null })
    expect((await import('../src/analytics')).isFirstSession()).toBe(false)
    await expect(modules.reviewPrompt.requestReviewAt('campaign_title', {}, NOW)).resolves.toBe(true)
  })

  it('not right after a defeat', async () => {
    const { reviewPrompt } = await load()
    await expect(reviewPrompt.requestReviewAt('room_top3', { afterLoss: true }, NOW)).resolves.toBe(false)
    expect(store.requestReview).not.toHaveBeenCalled()
  })

  it('not during a purchase, the account modal, an Apple/Google sign-in, a live room, a live match or the push question', async () => {
    const { reviewPrompt, ota } = await load()
    const holds: Array<[string, () => void, () => void]> = [
      ['purchase', () => { billing.busy = true }, () => { billing.busy = false }],
      ['account modal', () => reviewPrompt.setReviewPromptHold('account', true), () => reviewPrompt.setReviewPromptHold('account', false)],
      ['oauth', () => ota.setOtaHold('auth', true), () => ota.setOtaHold('auth', false)],
      ['live room', () => reviewPrompt.setReviewPromptHold('live-room', true), () => reviewPrompt.setReviewPromptHold('live-room', false)],
      ['live match', () => ota.setOtaHold('live-broadcast', true), () => ota.setOtaHold('live-broadcast', false)],
      ['push question', () => reviewPrompt.setReviewPromptHold('push-opt-in', true), () => reviewPrompt.setReviewPromptHold('push-opt-in', false)],
    ]
    expect(reviewPrompt.reviewPromptBusy()).toBeNull()
    const busy: Array<string | null> = []
    for (const [name, hold, release] of holds) {
      hold()
      busy.push(reviewPrompt.reviewPromptBusy())
      await expect(reviewPrompt.requestReviewAt('campaign_title', {}, NOW), name).resolves.toBe(false)
      release()
      expect(reviewPrompt.reviewPromptBusy(), name).toBeNull()
    }
    expect(busy).toEqual(['purchase', 'login', 'login', 'live', 'live', 'push-opt-in'])
    expect(store.requestReview).not.toHaveBeenCalled()
    // A moment other than the 5th draft is lost to a hold, and leaves nothing behind.
    expect(storedState()).toBeNull()
    await expect(reviewPrompt.requestReviewAt('campaign_title', {}, NOW)).resolves.toBe(true)
  })

  it('a second good moment within 60 days does not ask; after 60 days it does, up to 3 a year', async () => {
    const { reviewPrompt, posthog } = await load()
    await expect(reviewPrompt.requestReviewAt('campaign_title', {}, NOW)).resolves.toBe(true)
    await expect(reviewPrompt.requestReviewAt('weekend_podium', {}, NOW + 59 * DAY)).resolves.toBe(false)
    await expect(reviewPrompt.requestReviewAt('weekend_podium', {}, NOW + 60 * DAY)).resolves.toBe(true)
    await expect(reviewPrompt.requestReviewAt('room_top3', {}, NOW + 120 * DAY)).resolves.toBe(true)
    await expect(reviewPrompt.requestReviewAt('room_top3', {}, NOW + 200 * DAY)).resolves.toBe(false)
    await expect(reviewPrompt.requestReviewAt('room_top3', {}, NOW + 365 * DAY)).resolves.toBe(true)
    expect(store.requestReview).toHaveBeenCalledTimes(4)
    expect(reviewEvents(posthog).map((event) => [event.trigger, event.request_number])).toEqual([
      ['campaign_title', 1], ['weekend_podium', 2], ['room_top3', 3], ['room_top3', 3],
    ])
  })

  it('does not ask when the device cannot keep the record (the limits could not hold)', async () => {
    const { reviewPrompt } = await load()
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    await expect(reviewPrompt.requestReviewAt('campaign_title', {}, NOW)).resolves.toBe(false)
    expect(store.requestReview).not.toHaveBeenCalled()
  })

  it('a store error stays inside (fail-open) and still counts as the request', async () => {
    store.requestReview.mockImplementation(async () => { throw new Error('Request review flow Failed') })
    const { reviewPrompt } = await load()
    await expect(reviewPrompt.requestReviewAt('room_top3', {}, NOW)).resolves.toBe(true)
    expect(storedState()?.requests).toEqual([NOW])
  })
})

describe('noteCompletedDraft: the 5th completed draft', () => {
  it('counts the drafts and asks once, a beat after the 5th', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { reviewPrompt, posthog } = await load()
    for (let draft = 1; draft <= 4; draft++) expect(reviewPrompt.noteCompletedDraft()).toBe(draft)
    await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS * 2)
    expect(store.requestReview).not.toHaveBeenCalled()

    expect(reviewPrompt.noteCompletedDraft()).toBe(5)
    await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS - 1)
    expect(store.requestReview).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(store.requestReview).toHaveBeenCalledTimes(1))
    expect(reviewEvents(posthog)).toEqual([expect.objectContaining({ trigger: 'fifth_draft' })])

    // The 6th and later drafts are not the milestone: nothing more is stored or asked.
    expect(reviewPrompt.noteCompletedDraft()).toBe(5)
    await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS * 2)
    expect(store.requestReview).toHaveBeenCalledTimes(1)
    expect(storedState()?.drafts).toBe(5)
  })

  it('the 5th draft in the first session is counted but does not ask', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { reviewPrompt } = await load({ session: 'new' })
    for (let draft = 1; draft <= 5; draft++) reviewPrompt.noteCompletedDraft()
    await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS * 2)
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(storedState()).toEqual({ requests: [], drafts: 5 })
  })
})

describe('the 5th draft that met a hold waits for the next completed draft', () => {
  const STATE_KEY = '38-0:review-prompt:v1'
  const store5th = (state: { requests?: number[]; drafts?: number; draftAskPending?: boolean } = {}) =>
    localStorage.setItem(STATE_KEY, JSON.stringify({ requests: [], drafts: 4, ...state }))
  const beat = (reviewPrompt: ReviewPromptModule, times = 2) => vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS * times)

  it('asks nothing when the hold ends, asks once a beat after the next draft, and then never again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    store5th()
    const { reviewPrompt, posthog } = await load()
    reviewPrompt.setReviewPromptHold('push-opt-in', true)
    expect(reviewPrompt.noteCompletedDraft()).toBe(5)
    await beat(reviewPrompt)
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(storedState()).toEqual({ requests: [], drafts: 5, draftAskPending: true })

    // The push sheet closes: no store sheet right behind it.
    reviewPrompt.setReviewPromptHold('push-opt-in', false)
    await beat(reviewPrompt, 10)
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(storedState()).toEqual({ requests: [], drafts: 5, draftAskPending: true })

    expect(reviewPrompt.noteCompletedDraft()).toBe(5)
    await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS - 1)
    expect(store.requestReview).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(store.requestReview).toHaveBeenCalledTimes(1))
    expect(reviewEvents(posthog)).toEqual([expect.objectContaining({ trigger: 'fifth_draft', request_number: 1 })])
    expect(localStorage.getItem(STATE_KEY)).toMatch(/^\{"requests":\[\d+\],"drafts":5\}$/)

    expect(reviewPrompt.noteCompletedDraft()).toBe(5)
    await beat(reviewPrompt)
    expect(store.requestReview).toHaveBeenCalledTimes(1)
  })

  it('every hold keeps it: a purchase, the account modal, a sign-in, a live room, a live match, the push question', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const holds: Array<[string, (modules: Awaited<ReturnType<typeof load>>, held: boolean) => void]> = [
      ['purchase', (_, held) => { billing.busy = held }],
      ['account modal', ({ reviewPrompt }, held) => reviewPrompt.setReviewPromptHold('account', held)],
      ['oauth', ({ ota }, held) => ota.setOtaHold('auth', held)],
      ['live room', ({ reviewPrompt }, held) => reviewPrompt.setReviewPromptHold('live-room', held)],
      ['live match', ({ ota }, held) => ota.setOtaHold('live-broadcast', held)],
      ['push question', ({ reviewPrompt }, held) => reviewPrompt.setReviewPromptHold('push-opt-in', held)],
    ]
    for (const [name, hold] of holds) {
      vi.resetModules()
      store.requestReview.mockClear()
      store5th()
      const modules = await load()
      hold(modules, true)
      modules.reviewPrompt.noteCompletedDraft()
      await beat(modules.reviewPrompt)
      expect(store.requestReview, name).not.toHaveBeenCalled()
      expect(storedState(), name).toEqual({ requests: [], drafts: 5, draftAskPending: true })
      hold(modules, false)
      modules.reviewPrompt.noteCompletedDraft()
      await beat(modules.reviewPrompt)
      await vi.waitFor(() => expect(store.requestReview, name).toHaveBeenCalledTimes(1))
      expect(storedState()?.draftAskPending, name).toBeUndefined()
    }
  })

  it('a next draft that meets a hold again keeps waiting for the one after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    store5th({ drafts: 5, draftAskPending: true })
    const { reviewPrompt } = await load()
    reviewPrompt.setReviewPromptHold('account', true)
    for (let draft = 0; draft < 3; draft++) {
      expect(reviewPrompt.noteCompletedDraft()).toBe(5)
      await beat(reviewPrompt)
    }
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(storedState()).toEqual({ requests: [], drafts: 5, draftAskPending: true })

    reviewPrompt.setReviewPromptHold('account', false)
    reviewPrompt.noteCompletedDraft()
    await beat(reviewPrompt)
    await vi.waitFor(() => expect(store.requestReview).toHaveBeenCalledTimes(1))
    expect(storedState()?.draftAskPending).toBeUndefined()
  })

  it('does not wait when another rule is in the way too: the first session, the 60 days, the 3 a year', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const now = Date.now()
    const cases: Array<[string, 'new' | 'returning', number[]]> = [
      ['first session', 'new', []],
      ['60 days', 'returning', [now - 10 * DAY]],
      ['3 a year', 'returning', [now - 300 * DAY, now - 200 * DAY, now - 100 * DAY]],
    ]
    for (const [name, session, requests] of cases) {
      vi.resetModules()
      sessionStorage.clear()
      store5th({ requests })
      const { reviewPrompt } = await load({ session })
      reviewPrompt.setReviewPromptHold('push-opt-in', true)
      expect(reviewPrompt.noteCompletedDraft(), name).toBe(5)
      await beat(reviewPrompt)
      expect(storedState(), name).toEqual({ requests, drafts: 5 })
      // The moment is over: a later draft with nothing in the way asks nothing.
      reviewPrompt.setReviewPromptHold('push-opt-in', false)
      expect(reviewPrompt.noteCompletedDraft(), name).toBe(5)
      await beat(reviewPrompt)
    }
    expect(store.requestReview).not.toHaveBeenCalled()
  })

  it('a waiting request stopped by another rule at the next draft is dropped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const requests = [Date.now() - 10 * DAY]
    store5th({ requests, drafts: 5, draftAskPending: true })
    const { reviewPrompt } = await load()
    reviewPrompt.noteCompletedDraft()
    await beat(reviewPrompt)
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(storedState()).toEqual({ requests, drafts: 5 })
  })

  it('another good moment that asks in the meantime settles it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    store5th({ drafts: 5, draftAskPending: true })
    const { reviewPrompt } = await load()
    await expect(reviewPrompt.requestReviewAt('campaign_title')).resolves.toBe(true)
    expect(store.requestReview).toHaveBeenCalledTimes(1)
    expect(storedState()?.draftAskPending).toBeUndefined()
    reviewPrompt.noteCompletedDraft()
    await beat(reviewPrompt)
    expect(store.requestReview).toHaveBeenCalledTimes(1)
  })

  it('a device past the milestone from before the mark asks nothing at a draft', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    store5th({ drafts: 5 })
    const { reviewPrompt } = await load()
    expect(reviewPrompt.noteCompletedDraft()).toBe(5)
    await beat(reviewPrompt)
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(localStorage.getItem(STATE_KEY)).toBe('{"requests":[],"drafts":5}')
  })
})

describe('useReviewPromptMoment', () => {
  type Props = { trigger: ReviewPromptTrigger | null; key?: string; afterLoss?: boolean }

  async function mount(reviewPrompt: ReviewPromptModule, initial: Props, onlyAfterTransition = false) {
    return renderHook(
      ({ trigger, key, afterLoss }: Props) => reviewPrompt.useReviewPromptMoment(trigger, { key, afterLoss, onlyAfterTransition }),
      { initialProps: initial },
    )
  }

  it('asks a beat after the moment shows, and not when the moment goes away first', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { reviewPrompt } = await load()
    const view = await mount(reviewPrompt, { trigger: 'weekend_podium', key: 'weekend-1' })
    await act(async () => { await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS - 100) })
    view.rerender({ trigger: null, key: 'weekend-1' })
    await act(async () => { await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS * 2) })
    expect(store.requestReview).not.toHaveBeenCalled()

    view.rerender({ trigger: 'weekend_podium', key: 'weekend-1' })
    await act(async () => { await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS) })
    await vi.waitFor(() => expect(store.requestReview).toHaveBeenCalledTimes(1))
    view.unmount()
  })

  it('onlyAfterTransition: a moment found on screen at mount never asks; one that starts there does', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { reviewPrompt } = await load()
    // A finished campaign restored at launch.
    const restored = await mount(reviewPrompt, { trigger: 'campaign_title', key: 'season-1' }, true)
    await act(async () => { await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS * 2) })
    expect(store.requestReview).not.toHaveBeenCalled()
    restored.unmount()

    // A campaign that closes in front of the player, then a defeat in the next one (another key).
    const live = await mount(reviewPrompt, { trigger: null, key: 'season-2' }, true)
    live.rerender({ trigger: 'campaign_title', key: 'season-2', afterLoss: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS * 2) })
    expect(store.requestReview).not.toHaveBeenCalled()
    live.rerender({ trigger: null, key: 'season-3' })
    live.rerender({ trigger: 'campaign_title', key: 'season-3' })
    await act(async () => { await vi.advanceTimersByTimeAsync(reviewPrompt.REVIEW_PROMPT_DELAY_MS) })
    await vi.waitFor(() => expect(store.requestReview).toHaveBeenCalledTimes(1))
    live.unmount()
  })

  it('schedules nothing on the website', async () => {
    device.native = false
    vi.stubEnv('VITE_NATIVE_APP', '')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { reviewPrompt } = await load()
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout')
    const view = await mount(reviewPrompt, { trigger: 'weekend_podium', key: 'weekend-1' })
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    view.unmount()
  })
})
