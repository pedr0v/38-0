// @vitest-environment jsdom
// Push notifications in the store apps (app 1.0.2, src/pushNotifications.ts): the permission comes
// only after the player says yes in context, the token reaches the server through
// push_device_register for the signed-in account only, sign-out removes it (an offline sign-out
// leaves the removal for the next launch), launch only renews an existing yes, the switches live on
// the account, and a tapped push opens what it is about. The store review request
// (src/reviewPrompt.ts) yields to the push question while it waits or is open.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  type Listener = (value: unknown) => void
  const listeners = new Map<string, Listener[]>()
  const state = {
    native: true,
    platform: 'ios' as 'ios' | 'android' | 'web',
    pluginAvailable: true,
    permission: 'prompt' as 'prompt' | 'prompt-with-rationale' | 'granted' | 'denied',
    answer: 'granted' as 'granted' | 'denied',
    token: 'A1'.repeat(32),
    sessionUser: 'user-a' as string | null,
    rpcError: null as null | { code: string },
    // Functions that answer with an error while the others work.
    failing: [] as string[],
    // What push_preferences_get answers: four columns since migration 0223, three before it.
    preferences: { invites: true, weekend: true, daily: false, account: true } as Record<string, boolean>,
  }
  // A function named here answers only after its promise settles.
  const gates = new Map<string, Promise<void>>()
  const emit = (event: string, value: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(value)
  }
  const plugin = {
    checkPermissions: vi.fn(async () => ({ receive: state.permission })),
    requestPermissions: vi.fn(async () => {
      state.permission = state.answer
      return { receive: state.permission }
    }),
    register: vi.fn(async () => {
      setTimeout(() => emit('registration', { value: state.token }), 0)
    }),
    createChannel: vi.fn(async () => {}),
    addListener: vi.fn(async (event: string, listener: Listener) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return {
        remove: vi.fn(async () => {
          listeners.set(event, (listeners.get(event) ?? []).filter((item) => item !== listener))
        }),
      }
    }),
  }
  const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
    await gates.get(name)
    if (state.rpcError) return { data: null, error: state.rpcError }
    if (state.failing.includes(name)) return { data: null, error: { code: '503' } }
    if (name === 'push_preferences_get') return { data: [state.preferences], error: null }
    if (name === 'push_preference_set') {
      state.preferences = { ...state.preferences, [String(args?.p_category)]: args?.p_enabled === true }
      return { data: [state.preferences], error: null }
    }
    return { data: true, error: null }
  })
  // supabase-js answers a call with a builder: awaited as it is, or after abortSignal().
  const signals: AbortSignal[] = []
  const supabase = {
    rpc: (name: string, args?: Record<string, unknown>) => {
      const answer = rpc(name, args)
      return Object.assign(answer, {
        abortSignal: (signal: AbortSignal) => {
          signals.push(signal)
          return answer
        },
      })
    },
    auth: {
      getSession: vi.fn(async () => ({ data: { session: state.sessionUser ? { user: { id: state.sessionUser } } : null } })),
    },
  }
  const getSupabase = vi.fn(async () => supabase)
  return { state, plugin, emit, listeners, gates, signals, rpc, supabase, getSupabase }
})

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>()
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      getPlatform: () => mocks.state.platform,
      isNativePlatform: () => mocks.state.native,
      isPluginAvailable: (name: string) => (name === 'PushNotifications' || name === 'InAppReview') && mocks.state.pluginAvailable,
    },
  }
})
// What the app gets on a phone: the Capacitor proxy of registerPlugin, here with the fake as its
// implementation. The proxy answers every property with a plugin call, `then` included, and that
// call never settles the promise that read it: a promise resolved with the plugin waits forever,
// as in the app.
vi.mock('@capacitor/push-notifications', async () => {
  const { registerPlugin } = await vi.importActual<typeof import('@capacitor/core')>('@capacitor/core')
  return { PushNotifications: registerPlugin('PushNotifications', { web: mocks.plugin }) }
})
// The store side of the review request: what the app asks the App Store / Google Play for.
const reviewStore = vi.hoisted(() => ({ requestReview: vi.fn(async () => {}) }))
vi.mock('@capacitor-community/in-app-review', () => ({ InAppReview: { requestReview: () => reviewStore.requestReview() } }))
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: () => mocks.getSupabase() }))

import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { offerPushOptIn, PUSH_MOMENT_TTL_MS, PUSH_PROMPT_DELAY_MS } from '../src/pushMoments'
import {
  DEFAULT_PUSH_PREFERENCES,
  enablePushNotifications,
  fetchPushPreferences,
  flushPushReleases,
  forgetPushDevice,
  listenForPushTaps,
  PUSH_ASK_GAP_MS,
  PUSH_RELEASE_KEY,
  PUSH_RESYNC_MS,
  PUSH_STATE_KEY,
  pushAskBlockedBy,
  pushAvailable,
  pushRoute,
  readPushReleases,
  readPushState,
  resetPushNotificationsForTests,
  resumePushNotifications,
  sanitizePushState,
  savePushPreference,
  type PushState,
} from '../src/pushNotifications'
import { PushOptInPrompt } from '../src/components/PushOptInPrompt'
import { PushSettings } from '../src/components/PushSettings'

const USER = 'user-a'
const OTHER_USER = 'user-b'
const TOKEN = 'A1'.repeat(32)
const OLD_TOKEN = 'C3'.repeat(32)
const stateKey = (userId: string) => `${PUSH_STATE_KEY}:user:${userId}`
const DAY = 24 * 60 * 60 * 1000
// The timer of the machine, kept for the cases that fake setTimeout.
const realSetTimeout = setTimeout

function writeState(userId: string, state: Partial<PushState>) {
  localStorage.setItem(stateKey(userId), JSON.stringify({ optedIn: false, token: null, locale: null, syncedAt: 0, asks: [], ...state }))
}

function rpcCalls(name: string) {
  return mocks.rpc.mock.calls.filter(([called]) => called === name)
}

function rpcNames() {
  return mocks.rpc.mock.calls.map(([called]) => called)
}

// Server rows this device still has to remove: what a sign-out that did not reach the server leaves.
function writeReleases(entries: unknown) {
  localStorage.setItem(PUSH_RELEASE_KEY, JSON.stringify(entries))
}

// Holds the answer of one function until the test opens the gate.
function holdRpc(name: string): () => void {
  let open = () => {}
  mocks.gates.set(name, new Promise<void>((resolve) => { open = resolve }))
  return () => open()
}

function withAuth(children: ReactNode, userId: string | null = USER) {
  const value = { isRegistered: !!userId, userId } as AuthValue
  return createElement(AuthCtx.Provider, { value }, children)
}

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  Object.assign(mocks.state, {
    native: true,
    platform: 'ios',
    pluginAvailable: true,
    permission: 'prompt',
    answer: 'granted',
    token: 'A1'.repeat(32),
    sessionUser: USER,
    rpcError: null,
    failing: [],
    preferences: { invites: true, weekend: true, daily: false, account: true },
  })
  mocks.listeners.clear()
  mocks.gates.clear()
  mocks.signals.length = 0
  resetPushNotificationsForTests()
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('push notification rules (pure)', () => {
  it('routes a tapped push to what it is about', () => {
    expect(pushRoute({ kind: 'friend_request' })).toEqual({ screen: 'notifications' })
    expect(pushRoute({ kind: 'league_invite', leagueKey: 'abcd2345' })).toEqual({ screen: 'league', leagueKey: 'ABCD2345' })
    expect(pushRoute({ kind: 'league_invite', leagueKey: '../x' })).toEqual({ screen: 'notifications' })
    // The end of the league season speaks for every league of the account: the "Minhas ligas" tab,
    // whatever else the data carries.
    expect(pushRoute({ kind: 'league_season_end' })).toEqual({ screen: 'leagues' })
    expect(pushRoute({ kind: 'league_season_end', leagueKey: 'abcd2345', role: 'owner' })).toEqual({ screen: 'leagues' })
    expect(pushRoute({ kind: 'weekend_start' })).toEqual({ screen: 'multiplayer' })
    expect(pushRoute({ kind: 'weekend_last_call' })).toEqual({ screen: 'multiplayer' })
    expect(pushRoute({ kind: 'daily_ready' })).toEqual({ screen: 'daily' })
    // The end of the free trial opens Minha assinatura, where the trial is cancelled.
    expect(pushRoute({ kind: 'trial_ending' })).toEqual({ screen: 'subscription' })
    expect(pushRoute({ kind: 'trial_ending', firstCharge: '2026-11-27', leagueKey: 'abcd2345' })).toEqual({ screen: 'subscription' })
    // The membership notice opens Minha assinatura, whatever else its data carries.
    expect(pushRoute({ kind: 'membership_expiring' })).toEqual({ screen: 'subscription' })
    expect(pushRoute({ kind: 'membership_expiring', leagueKey: 'ABCD2345', url: 'https://example.invalid/pay' })).toEqual({ screen: 'subscription' })
    expect(pushRoute({ kind: 'admin' })).toBeNull()
    expect(pushRoute(null)).toBeNull()
    expect(pushRoute('friend_request')).toBeNull()
  })

  it('reads only a well-formed device state', () => {
    expect(sanitizePushState('nope')).toEqual({ optedIn: false, token: null, locale: null, syncedAt: 0, asks: [] })
    expect(sanitizePushState({ optedIn: 'yes', token: 'short', locale: 'fr', syncedAt: -1, asks: [5, 'x', 1, 3, 2] }))
      .toEqual({ optedIn: false, token: null, locale: null, syncedAt: 0, asks: [2, 3, 5] })
    expect(sanitizePushState({ optedIn: true, token: 'A1'.repeat(32), locale: 'es', syncedAt: 10, asks: [] }))
      .toEqual({ optedIn: true, token: 'A1'.repeat(32), locale: 'es', syncedAt: 10, asks: [] })
  })

  it('asks at most 3 times, 21 days apart, never after a refusal or a yes', () => {
    const now = 100 * DAY
    const empty = sanitizePushState(null)
    expect(pushAskBlockedBy(empty, 'prompt', now)).toBeNull()
    expect(pushAskBlockedBy(empty, 'denied', now)).toBe('denied')
    expect(pushAskBlockedBy({ ...empty, optedIn: true }, 'granted', now)).toBe('opted_in')
    // A yes whose permission was later withdrawn may be asked again.
    expect(pushAskBlockedBy({ ...empty, optedIn: true }, 'prompt', now)).toBeNull()
    expect(pushAskBlockedBy({ ...empty, asks: [now - PUSH_ASK_GAP_MS + 1] }, 'prompt', now)).toBe('too_soon')
    expect(pushAskBlockedBy({ ...empty, asks: [now - PUSH_ASK_GAP_MS] }, 'prompt', now)).toBeNull()
    expect(pushAskBlockedBy({ ...empty, asks: [now + DAY] }, 'prompt', now)).toBe('too_soon')
    expect(pushAskBlockedBy({ ...empty, asks: [1, 2, 3] }, 'prompt', now)).toBe('limit')
    expect(DEFAULT_PUSH_PREFERENCES).toEqual({ invites: true, weekend: true, daily: false, account: true })
  })

  it('is off on the website, in the store screenshot build and in binaries without the plugin', () => {
    expect(pushAvailable()).toBe(true)
    mocks.state.pluginAvailable = false
    expect(pushAvailable()).toBe(false)
    mocks.state.pluginAvailable = true
    mocks.state.native = false
    expect(pushAvailable()).toBe(false)
  })
})

describe('push registration', () => {
  it('gets the plugin as the Capacitor proxy, whose `then` never settles a promise resolved with it', async () => {
    const { PushNotifications } = await import('@capacitor/push-notifications')
    const settle = vi.fn()
    // Resolving a promise with the plugin calls its `then` with the promise's own callbacks.
    const call = (PushNotifications as unknown as PromiseLike<unknown>).then(settle, settle)
    await expect(call).rejects.toThrow('"PushNotifications.then()" is not implemented on web')
    expect(settle).not.toHaveBeenCalled()
  })

  it('asks the permission, then saves the token for the signed-in account', async () => {
    await expect(enablePushNotifications(USER)).resolves.toBe('enabled')
    expect(mocks.plugin.requestPermissions).toHaveBeenCalledTimes(1)
    expect(mocks.plugin.register).toHaveBeenCalledTimes(1)
    expect(rpcCalls('push_device_register')).toEqual([
      ['push_device_register', { p_platform: 'ios', p_token: 'A1'.repeat(32), p_locale: 'pt' }],
    ])
    expect(mocks.plugin.createChannel).not.toHaveBeenCalled()
    expect(readPushState(USER)).toMatchObject({ optedIn: true, token: 'A1'.repeat(32), locale: 'pt' })
  })

  it('creates the Android channel before the token', async () => {
    mocks.state.platform = 'android'
    mocks.state.token = 'fcm-token:' + 'x'.repeat(140)
    await expect(enablePushNotifications(USER)).resolves.toBe('enabled')
    expect(mocks.plugin.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: 'avisos', importance: 4 }))
    expect(rpcCalls('push_device_register')[0][1]).toEqual({ p_platform: 'android', p_token: mocks.state.token, p_locale: 'pt' })
  })

  it('stops at a refusal: no token, no server call', async () => {
    mocks.state.answer = 'denied'
    await expect(enablePushNotifications(USER)).resolves.toBe('denied')
    expect(mocks.plugin.register).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(readPushState(USER).optedIn).toBe(false)
  })

  it('never asks the OS twice: a permission already refused stays refused', async () => {
    mocks.state.permission = 'denied'
    await expect(enablePushNotifications(USER)).resolves.toBe('denied')
    expect(mocks.plugin.requestPermissions).not.toHaveBeenCalled()
  })

  it('saves no token for an account that is not the one signed in', async () => {
    mocks.state.sessionUser = 'user-b'
    await expect(enablePushNotifications(USER)).resolves.toBe('error')
    expect(rpcCalls('push_device_register')).toEqual([])
    expect(readPushState(USER).token).toBeNull()
  })

  it('does nothing on the website or for a guest', async () => {
    await expect(enablePushNotifications(null)).resolves.toBe('unavailable')
    mocks.state.native = false
    await expect(enablePushNotifications(USER)).resolves.toBe('unavailable')
    expect(mocks.plugin.checkPermissions).not.toHaveBeenCalled()
    expect(mocks.plugin.requestPermissions).not.toHaveBeenCalled()
  })

  it('launch renews only an existing yes, and never asks', async () => {
    const now = Date.now()
    await resumePushNotifications(USER, now)
    expect(mocks.plugin.checkPermissions).not.toHaveBeenCalled()

    mocks.state.permission = 'granted'
    writeState(USER, { optedIn: true, token: 'A1'.repeat(32), locale: 'pt', syncedAt: now - 60_000 })
    await resumePushNotifications(USER, now)
    expect(mocks.plugin.register).not.toHaveBeenCalled()

    writeState(USER, { optedIn: true, token: 'A1'.repeat(32), locale: 'pt', syncedAt: now - PUSH_RESYNC_MS - 1 })
    await resumePushNotifications(USER, now)
    expect(mocks.plugin.register).toHaveBeenCalledTimes(1)
    expect(rpcCalls('push_device_register')).toHaveLength(1)

    // A new language goes to the server at once.
    setLang('es')
    await resumePushNotifications(USER, now)
    expect(rpcCalls('push_device_register').at(-1)?.[1]).toMatchObject({ p_locale: 'es' })
    expect(mocks.plugin.requestPermissions).not.toHaveBeenCalled()
  })

  it('removes the token from the server when the permission was withdrawn in the phone settings', async () => {
    mocks.state.permission = 'denied'
    writeState(USER, { optedIn: true, token: 'A1'.repeat(32), locale: 'pt', syncedAt: Date.now() })
    await resumePushNotifications(USER)
    expect(rpcCalls('push_device_unregister')).toEqual([['push_device_unregister', { p_token: 'A1'.repeat(32) }]])
    expect(readPushState(USER)).toMatchObject({ optedIn: false, token: null })
    expect(readPushReleases()).toEqual([])
    expect(mocks.plugin.register).not.toHaveBeenCalled()
  })

  it('keeps the removal for later when the permission was withdrawn and the server did not answer', async () => {
    mocks.state.permission = 'denied'
    mocks.state.rpcError = { code: 'offline' }
    writeState(USER, { optedIn: true, token: TOKEN, locale: 'pt', syncedAt: Date.now() })
    await resumePushNotifications(USER)
    expect(readPushState(USER)).toMatchObject({ optedIn: false, token: null })
    expect(readPushReleases()).toEqual([{ token: TOKEN, userId: USER, at: expect.any(Number) }])
  })

  it('sign-out removes the token of this device and keeps the yes', async () => {
    writeState(USER, { optedIn: true, token: 'A1'.repeat(32), locale: 'pt', syncedAt: Date.now() })
    await forgetPushDevice(USER)
    expect(rpcCalls('push_device_unregister')).toEqual([['push_device_unregister', { p_token: 'A1'.repeat(32) }]])
    expect(readPushState(USER)).toMatchObject({ optedIn: true, token: null, syncedAt: 0 })
    // The server answered: nothing is left to remove later.
    expect(readPushReleases()).toEqual([])
    expect(localStorage.getItem(PUSH_RELEASE_KEY)).toBeNull()
    expect(mocks.signals.map((signal) => signal.aborted)).toEqual([false])

    mocks.rpc.mockClear()
    await forgetPushDevice(USER)
    await forgetPushDevice(null)
    await flushPushReleases()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('sign-out never waits more than 2.5 s on the server', async () => {
    vi.useFakeTimers()
    writeState(USER, { optedIn: true, token: 'A1'.repeat(32), locale: 'pt', syncedAt: Date.now() })
    mocks.rpc.mockImplementationOnce(() => new Promise(() => {}))
    const done = vi.fn()
    void forgetPushDevice(USER).then(done)
    await vi.advanceTimersByTimeAsync(2_400)
    expect(done).not.toHaveBeenCalled()
    // Already while it waits (the app may be closed meanwhile): no token here, and the row to remove is kept.
    expect(readPushState(USER)).toMatchObject({ optedIn: true, token: null })
    expect(readPushReleases()).toEqual([{ token: TOKEN, userId: USER, at: expect.any(Number) }])
    expect(mocks.signals.map((signal) => signal.aborted)).toEqual([false])
    await vi.advanceTimersByTimeAsync(200)
    expect(done).toHaveBeenCalled()
    // The request is cancelled, so it cannot reach the server after a later registration.
    expect(mocks.signals.map((signal) => signal.aborted)).toEqual([true])
    // No answer in time: the server may still hold the row.
    expect(readPushState(USER)).toMatchObject({ optedIn: true, token: null })
    expect(readPushReleases()).toEqual([{ token: TOKEN, userId: USER, at: expect.any(Number) }])
  })

  it('an offline sign-out clears the token here and keeps the server row to remove later', async () => {
    mocks.state.rpcError = { code: 'offline' }
    writeState(USER, { optedIn: true, token: TOKEN, locale: 'pt', syncedAt: Date.now() })
    await forgetPushDevice(USER)
    expect(rpcCalls('push_device_unregister')).toHaveLength(1)
    expect(readPushState(USER)).toMatchObject({ optedIn: true, token: null, syncedAt: 0 })
    expect(readPushReleases()).toEqual([{ token: TOKEN, userId: USER, at: expect.any(Number) }])
    // Kept outside the account's own state: the next launch may have nobody signed in.
    expect(JSON.parse(localStorage.getItem(PUSH_RELEASE_KEY) ?? 'null')).toEqual([{ token: TOKEN, userId: USER, at: expect.any(Number) }])

    // A request that throws, and a session that is already another account's, leave it too.
    localStorage.clear()
    mocks.state.rpcError = null
    writeState(USER, { optedIn: true, token: TOKEN, locale: 'pt', syncedAt: Date.now() })
    mocks.rpc.mockImplementationOnce(async () => { throw new Error('network') })
    await forgetPushDevice(USER)
    expect(readPushState(USER).token).toBeNull()
    expect(readPushReleases()).toMatchObject([{ token: TOKEN, userId: USER }])

    localStorage.clear()
    mocks.rpc.mockClear()
    mocks.state.sessionUser = OTHER_USER
    writeState(USER, { optedIn: true, token: TOKEN, locale: 'pt', syncedAt: Date.now() })
    await forgetPushDevice(USER)
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(readPushReleases()).toMatchObject([{ token: TOKEN, userId: USER }])
  })

  it('the next launch removes the row left by an offline sign-out, with nobody signed in', async () => {
    mocks.state.rpcError = { code: 'offline' }
    writeState(USER, { optedIn: true, token: TOKEN, locale: 'pt', syncedAt: Date.now() })
    await forgetPushDevice(USER)
    mocks.state.sessionUser = null
    mocks.rpc.mockClear()

    // Still offline: the entry waits.
    await flushPushReleases()
    expect(rpcCalls('push_device_release')).toEqual([['push_device_release', { p_token: TOKEN, p_user: USER }]])
    expect(readPushReleases()).toMatchObject([{ token: TOKEN, userId: USER }])

    mocks.state.rpcError = null
    await flushPushReleases()
    expect(rpcNames()).toEqual(['push_device_release', 'push_device_release'])
    expect(rpcCalls('push_device_release')[1][1]).toEqual({ p_token: TOKEN, p_user: USER })
    expect(readPushReleases()).toEqual([])
    expect(localStorage.getItem(PUSH_RELEASE_KEY)).toBeNull()

    // Nothing left: no request, and the client is not even loaded.
    mocks.rpc.mockClear()
    mocks.getSupabase.mockClear()
    await flushPushReleases()
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.getSupabase).not.toHaveBeenCalled()
  })

  it('removes each row left behind on its own, and one flush at a time', async () => {
    writeReleases([{ token: OLD_TOKEN, userId: OTHER_USER, at: Date.now() - DAY }, { token: TOKEN, userId: USER, at: Date.now() }])
    const open = holdRpc('push_device_release')
    const first = flushPushReleases()
    const second = flushPushReleases()
    expect(second).toBe(first)
    await waitFor(() => expect(rpcCalls('push_device_release')).toHaveLength(2))
    open()
    await first
    expect(rpcCalls('push_device_release').map(([, args]) => args)).toEqual([
      { p_token: OLD_TOKEN, p_user: OTHER_USER },
      { p_token: TOKEN, p_user: USER },
    ])
    expect(readPushReleases()).toEqual([])
    expect(flushPushReleases()).not.toBe(first)
  })

  it('a removal never waits more than 2.5 s on the server, and stays for the next launch', async () => {
    vi.useFakeTimers()
    writeReleases([{ token: TOKEN, userId: USER, at: Date.now() }])
    mocks.rpc.mockImplementationOnce(() => new Promise(() => {}))
    const done = vi.fn()
    void flushPushReleases().then(done)
    await vi.advanceTimersByTimeAsync(2_400)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(done).toHaveBeenCalled()
    expect(mocks.signals.map((signal) => signal.aborted)).toEqual([true])
    expect(readPushReleases()).toMatchObject([{ token: TOKEN, userId: USER }])

    await flushPushReleases()
    expect(rpcCalls('push_device_release')).toHaveLength(2)
    expect(readPushReleases()).toEqual([])
  })

  it('the next account on the phone takes the token, and no late removal touches its row', async () => {
    // Account A signed out offline on this phone (and once before, with an older token); the removal
    // still does not get through when account B signs in and turns alerts on.
    writeReleases([{ token: OLD_TOKEN, userId: USER, at: Date.now() - DAY }, { token: TOKEN, userId: USER, at: Date.now() }])
    mocks.state.sessionUser = OTHER_USER
    mocks.state.failing = ['push_device_release']
    void flushPushReleases()
    await expect(enablePushNotifications(OTHER_USER)).resolves.toBe('enabled')
    // The removal that started first ended before the registration began.
    expect(rpcNames()).toEqual(['push_device_release', 'push_device_release', 'push_device_register'])
    expect(rpcCalls('push_device_register')[0][1]).toEqual({ p_platform: 'ios', p_token: TOKEN, p_locale: 'pt' })
    expect(readPushState(OTHER_USER)).toMatchObject({ optedIn: true, token: TOKEN })
    // The row of that token is account B's now: only the older token is still to remove.
    expect(readPushReleases()).toMatchObject([{ token: OLD_TOKEN, userId: USER }])

    mocks.state.failing = []
    mocks.rpc.mockClear()
    await flushPushReleases()
    expect(mocks.rpc.mock.calls).toEqual([['push_device_release', { p_token: OLD_TOKEN, p_user: USER }]])
    expect(readPushReleases()).toEqual([])
  })

  it('signing in again waits for a removal in flight, and keeps the new registration', async () => {
    mocks.state.permission = 'granted'
    writeState(USER, { optedIn: true, token: null, locale: 'pt', syncedAt: 0 })
    writeReleases([{ token: TOKEN, userId: USER, at: Date.now() }])
    const open = holdRpc('push_device_release')
    const flushed = flushPushReleases()
    await waitFor(() => expect(rpcCalls('push_device_release')).toHaveLength(1))

    const resumed = resumePushNotifications(USER)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(mocks.plugin.register).not.toHaveBeenCalled()
    expect(rpcCalls('push_device_register')).toEqual([])

    open()
    await flushed
    await resumed
    expect(rpcNames()).toEqual(['push_device_release', 'push_device_register'])
    expect(readPushState(USER)).toMatchObject({ optedIn: true, token: TOKEN })
    expect(readPushReleases()).toEqual([])
    await flushPushReleases()
    expect(rpcCalls('push_device_release')).toHaveLength(1)
  })

  it('a removal asked during a registration waits for it, and is dropped when the token was registered again', async () => {
    mocks.state.permission = 'granted'
    writeState(USER, { optedIn: true, token: null, locale: 'pt', syncedAt: 0 })
    writeReleases([{ token: TOKEN, userId: USER, at: Date.now() }])
    const open = holdRpc('push_device_register')
    const resumed = resumePushNotifications(USER)
    await waitFor(() => expect(rpcCalls('push_device_register')).toHaveLength(1))

    const flushed = flushPushReleases()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(rpcCalls('push_device_release')).toEqual([])

    open()
    await resumed
    await flushed
    expect(rpcCalls('push_device_release')).toEqual([])
    expect(readPushState(USER)).toMatchObject({ optedIn: true, token: TOKEN })
    expect(readPushReleases()).toEqual([])
  })

  it('a sign-out while the server saves the token leaves that row to remove, first registration or renewal', async () => {
    for (const saved of [null, TOKEN]) {
      localStorage.clear()
      mocks.rpc.mockClear()
      mocks.listeners.clear()
      resetPushNotificationsForTests()
      mocks.state.permission = 'granted'
      writeState(USER, { optedIn: true, token: saved, locale: 'pt', syncedAt: 0 })
      const open = holdRpc('push_device_register')
      const resumed = resumePushNotifications(USER)
      await waitFor(() => expect(rpcCalls('push_device_register')).toHaveLength(1))

      // The server may run the removal of sign-out before the registration still on its way.
      await forgetPushDevice(USER)
      expect(rpcCalls('push_device_unregister')).toHaveLength(saved ? 1 : 0)
      expect(readPushReleases()).toEqual([])

      open()
      mocks.gates.clear()
      await resumed
      await waitFor(() => expect(rpcCalls('push_device_release')).toEqual([['push_device_release', { p_token: TOKEN, p_user: USER }]]))
      await waitFor(() => expect(readPushReleases()).toEqual([]))
      expect(readPushState(USER)).toMatchObject({ optedIn: true, token: null })
    }
  })

  it('a token the OS delivers after sign-out is not saved for the account that left', async () => {
    mocks.state.permission = 'granted'
    writeState(USER, { optedIn: true, token: null, locale: 'pt', syncedAt: 0 })
    mocks.plugin.register.mockImplementationOnce(async () => {})
    const resumed = resumePushNotifications(USER)
    await waitFor(() => expect(mocks.plugin.register).toHaveBeenCalled())
    await forgetPushDevice(USER)
    // Sign-out is not over yet: the session is still this account's.
    mocks.emit('registration', { value: TOKEN })
    await resumed
    expect(rpcCalls('push_device_register')).toEqual([])
    expect(readPushState(USER).token).toBeNull()
  })

  it('reads only well-formed rows to remove: no duplicates, the 5 newest, none older than 60 days', () => {
    const now = Date.now()
    expect(readPushReleases()).toEqual([])
    localStorage.setItem(PUSH_RELEASE_KEY, '{not json')
    expect(readPushReleases()).toEqual([])
    writeReleases({ token: TOKEN, userId: USER, at: now })
    expect(readPushReleases()).toEqual([])

    writeReleases([
      'nope',
      null,
      { token: 'short', userId: USER, at: now },
      { token: TOKEN, userId: '', at: now },
      { token: TOKEN, userId: 'x'.repeat(65), at: now },
      { token: TOKEN, userId: 7, at: now },
      { token: TOKEN, userId: USER, at: -1 },
      { token: TOKEN, userId: USER, at: 'now' },
      { token: OLD_TOKEN, userId: USER, at: now - 61 * DAY },
      { token: TOKEN, userId: OTHER_USER, at: now - 500 },
      { token: TOKEN, userId: USER, at: now - 2_000, extra: true },
      { token: TOKEN, userId: USER, at: now - 1_000 },
    ])
    expect(readPushReleases()).toEqual([
      { token: TOKEN, userId: USER, at: now - 1_000 },
      { token: TOKEN, userId: OTHER_USER, at: now - 500 },
    ])

    writeReleases(Array.from({ length: 8 }, (_, index) => ({ token: `${index}`.repeat(32), userId: USER, at: now - index * 1_000 })))
    expect(readPushReleases().map(({ token }) => token[0])).toEqual(['4', '3', '2', '1', '0'])
  })

  it('keeps at most 5 rows to remove, the newest sign-outs', async () => {
    mocks.state.rpcError = { code: 'offline' }
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    for (let index = 0; index < 6; index += 1) {
      vi.setSystemTime(start + index * 1_000)
      writeState(`user-${index}`, { optedIn: true, token: `${index}`.repeat(32), locale: 'pt', syncedAt: 1 })
      mocks.state.sessionUser = `user-${index}`
      await forgetPushDevice(`user-${index}`)
    }
    expect(readPushReleases().map(({ userId }) => userId)).toEqual(['user-1', 'user-2', 'user-3', 'user-4', 'user-5'])
  })

  it('opens what a tapped push is about, also the one that launched the app', async () => {
    const onRoute = vi.fn()
    const stop = listenForPushTaps(onRoute)
    await waitFor(() => expect(mocks.listeners.get('pushNotificationActionPerformed')).toHaveLength(1))
    mocks.emit('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { kind: 'league_invite', leagueKey: 'abcdeh23' } } })
    mocks.emit('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { kind: 'unknown' } } })
    mocks.emit('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { kind: 'league_season_end' } } })
    mocks.emit('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { kind: 'trial_ending' } } })
    mocks.emit('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { kind: 'membership_expiring' } } })
    expect(onRoute.mock.calls).toEqual([[{ screen: 'league', leagueKey: 'ABCDEH23' }], [{ screen: 'leagues' }], [{ screen: 'subscription' }], [{ screen: 'subscription' }]])
    stop()
    await waitFor(() => expect(mocks.listeners.get('pushNotificationActionPerformed')).toHaveLength(0))

    mocks.state.native = false
    expect(listenForPushTaps(onRoute)).toBeTypeOf('function')
  })
})

describe('the in-context question', () => {
  it('appears after the moment, and the OS prompt only after "Quero ser avisado"', async () => {
    render(withAuth(createElement(PushOptInPrompt, { blocked: false })))
    act(() => offerPushOptIn('friend_accept'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByText(/Agora vocês são amigos\. Quer ser avisado quando…/, {}, { timeout: PUSH_PROMPT_DELAY_MS + 2000 })).toBeTruthy()
    expect(screen.getByText(/O duelo diário você liga no menu/)).toBeTruthy()
    expect(mocks.plugin.requestPermissions).not.toHaveBeenCalled()
    expect(readPushState(USER).asks).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Quero ser avisado' }))
    expect(await screen.findByText('Pronto, você será avisado.')).toBeTruthy()
    expect(mocks.plugin.requestPermissions).toHaveBeenCalledTimes(1)
    expect(rpcCalls('push_device_register')).toHaveLength(1)
  })

  it('"Agora não" asks nothing, and the question waits 21 days', async () => {
    render(withAuth(createElement(PushOptInPrompt, { blocked: false })))
    act(() => offerPushOptIn('league_join'))
    expect(await screen.findByText(/Você está na liga\./, {}, { timeout: PUSH_PROMPT_DELAY_MS + 2000 })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Agora não' }))
    await waitFor(() => expect(screen.queryByText(/Você está na liga\./)).toBeNull())
    expect(mocks.plugin.requestPermissions).not.toHaveBeenCalled()

    act(() => offerPushOptIn('friend_accept'))
    await new Promise((resolve) => setTimeout(resolve, PUSH_PROMPT_DELAY_MS + 300))
    expect(screen.queryByText(/Quer ser avisado quando/)).toBeNull()
  })

  it('waits while something is on screen, and never shows on the website or to a guest', async () => {
    const view = render(withAuth(createElement(PushOptInPrompt, { blocked: true })))
    act(() => offerPushOptIn('first_draft'))
    await new Promise((resolve) => setTimeout(resolve, PUSH_PROMPT_DELAY_MS + 300))
    expect(screen.queryByText(/Quer ser avisado quando/)).toBeNull()
    view.rerender(withAuth(createElement(PushOptInPrompt, { blocked: false })))
    expect(await screen.findByText(/Time montado!/, {}, { timeout: PUSH_PROMPT_DELAY_MS + 2000 })).toBeTruthy()
    view.unmount()

    localStorage.clear()
    mocks.plugin.checkPermissions.mockClear()
    mocks.state.native = false
    render(withAuth(createElement(PushOptInPrompt, { blocked: false })))
    act(() => offerPushOptIn('first_draft'))
    cleanup()
    mocks.state.native = true
    render(withAuth(createElement(PushOptInPrompt, { blocked: false }), null))
    act(() => offerPushOptIn('first_draft'))
    await new Promise((resolve) => setTimeout(resolve, PUSH_PROMPT_DELAY_MS + 300))
    expect(screen.queryByText(/Quer ser avisado quando/)).toBeNull()
    expect(mocks.plugin.checkPermissions).not.toHaveBeenCalled()
  })

  it('does not ask after a refusal in the OS', async () => {
    mocks.state.permission = 'denied'
    render(withAuth(createElement(PushOptInPrompt, { blocked: false })))
    act(() => offerPushOptIn('friend_accept'))
    await new Promise((resolve) => setTimeout(resolve, PUSH_PROMPT_DELAY_MS + 300))
    expect(screen.queryByText(/Quer ser avisado quando/)).toBeNull()
  })
})

// The real question, the real review rule and both plugins faked. A completed solo draft announces
// both moments (App.tsx): the 5th draft of the device asks for the store review a beat later, and a
// first draft of the account offers push. The push question is the app's own sheet and comes first;
// the store sheet must not open over it.
describe('the push question holds the store review request', () => {
  const REVIEW_KEY = '38-0:review-prompt:v1'
  const QUESTION = /Quer ser avisado quando/
  const reviewState = () => JSON.parse(localStorage.getItem(REVIEW_KEY) ?? 'null')
  const reviewRequests = () => reviewStore.requestReview.mock.calls.length

  // Fresh modules for each case: analytics keeps the player type of the session, the review rule
  // its holds and the moments their listeners. A device that has played before (not its first
  // session), signed in.
  async function loadBoth() {
    vi.resetModules()
    sessionStorage.setItem('38-0:analytics:player-type:v1', 'returning')
    const review = await import('../src/reviewPrompt')
    const moments = await import('../src/pushMoments')
    const { PushOptInPrompt: Prompt } = await import('../src/components/PushOptInPrompt')
    const { AuthCtx: Ctx } = await import('../src/authContext')
    const prompt = (blocked = false, userId: string | null = USER) =>
      createElement(Ctx.Provider, { value: { isRegistered: !!userId, userId } as AuthValue }, createElement(Prompt, { blocked }))
    // What App.tsx does when a solo draft completes.
    const completeDraft = () => act(() => {
      review.noteCompletedDraft()
      moments.offerPushOptIn('first_draft')
    })
    return { review, moments, prompt, completeDraft }
  }
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  // These cases fake setTimeout, and Testing Library's findBy/waitFor end on a real one: wait for
  // what does not hang on the fake clock (the lazy plugin modules) on the timer kept from before.
  async function until(check: () => void) {
    const deadline = performance.now() + 10_000
    for (;;) {
      try {
        check()
        return
      } catch (error) {
        if (performance.now() > deadline) throw error
      }
      await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 5)) })
    }
  }
  const sheetShows = (text: RegExp = QUESTION) => until(() => expect(screen.getByText(text)).toBeTruthy())

  beforeEach(() => {
    reviewStore.requestReview.mockClear()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })
  afterEach(() => {
    sessionStorage.clear()
  })

  it('the 5th draft with the first push question: the question opens alone, and the review waits for the next draft', async () => {
    localStorage.setItem(REVIEW_KEY, JSON.stringify({ requests: [], drafts: 4 }))
    const { review, prompt, completeDraft } = await loadBoth()
    render(prompt())

    completeDraft()
    // Held from the moment itself, before the question shows.
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    await pass(2500)
    await sheetShows(/Time montado! Quer ser avisado quando…/)
    expect({ pushSheetOpen: !!screen.queryByText(QUESTION), reviewRequests: reviewRequests(), busy: review.reviewPromptBusy() })
      .toEqual({ pushSheetOpen: true, reviewRequests: 0, busy: 'push-opt-in' })
    expect(reviewState()).toEqual({ requests: [], drafts: 5, draftAskPending: true })

    // "Agora não": the hold ends, and no store sheet comes right behind the question.
    fireEvent.click(screen.getByRole('button', { name: 'Agora não' }))
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(review.reviewPromptBusy()).toBeNull()
    await pass(60_000)
    expect(reviewRequests()).toBe(0)

    // The next completed draft: this account was asked about push already, so only the review asks.
    completeDraft()
    expect(review.reviewPromptBusy()).toBeNull()
    await pass(2500)
    await until(() => expect(reviewRequests()).toBe(1))
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(reviewState()).toEqual({ requests: [expect.any(Number)], drafts: 5 })

    // And the one after it asks nothing.
    completeDraft()
    await pass(60_000)
    expect(reviewRequests()).toBe(1)
    expect(screen.queryByText(QUESTION)).toBeNull()
  })

  it('holds through the yes, the OS prompt and the confirmation, and lets go when the sheet closes', async () => {
    vi.useRealTimers()
    localStorage.setItem(REVIEW_KEY, JSON.stringify({ requests: [], drafts: 4 }))
    const { review, prompt, completeDraft } = await loadBoth()
    render(prompt())
    completeDraft()
    expect(await screen.findByText(QUESTION, {}, { timeout: PUSH_PROMPT_DELAY_MS + 2000 })).toBeTruthy()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, review.REVIEW_PROMPT_DELAY_MS)) })
    expect(reviewRequests()).toBe(0)

    fireEvent.click(screen.getByRole('button', { name: 'Quero ser avisado' }))
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    expect(await screen.findByText('Pronto, você será avisado.')).toBeTruthy()
    expect(mocks.plugin.requestPermissions).toHaveBeenCalledTimes(1)
    expect(review.reviewPromptBusy()).toBe('push-opt-in')

    fireEvent.click(screen.getByRole('button', { name: 'Ok' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(review.reviewPromptBusy()).toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, review.REVIEW_PROMPT_DELAY_MS + 300)) })
    expect(reviewRequests()).toBe(0)
    expect(reviewState()).toEqual({ requests: [], drafts: 5, draftAskPending: true })
  })

  it('lets go when the sheet is dismissed with Esc', async () => {
    const { review, moments, prompt } = await loadBoth()
    render(prompt())
    act(() => moments.offerPushOptIn('league_join'))
    await pass(PUSH_PROMPT_DELAY_MS)
    await sheetShows()
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(review.reviewPromptBusy()).toBeNull()
  })

  it('a moment that waits for a calm screen holds a review moment, which is lost as with any hold', async () => {
    const { review, moments, prompt } = await loadBoth()
    // Something is on screen (a live match, the multiplayer screen): the question waits.
    const view = render(prompt(true))
    expect(review.reviewPromptBusy()).toBeNull()
    act(() => moments.offerPushOptIn('friend_accept'))
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    await pass(5 * 60_000)
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    // A campaign title in the meantime: not asked, and not kept for later.
    await expect(review.requestReviewAt('campaign_title')).resolves.toBe(false)
    expect(reviewRequests()).toBe(0)
    expect(reviewState()).toBeNull()

    // The screen calms down: the question opens, still holding.
    view.rerender(prompt(false))
    await pass(PUSH_PROMPT_DELAY_MS)
    await sheetShows(/Agora vocês são amigos\./)
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    await expect(review.requestReviewAt('campaign_title')).resolves.toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Agora não' }))
    expect(review.reviewPromptBusy()).toBeNull()
    await expect(review.requestReviewAt('campaign_title')).resolves.toBe(true)
    expect(reviewRequests()).toBe(1)
  })

  it('a moment that waited too long is dropped on time, even with the screen still busy, and lets go', async () => {
    const { review, moments, prompt } = await loadBoth()
    const view = render(prompt(true))
    act(() => moments.offerPushOptIn('league_join'))
    await pass(PUSH_MOMENT_TTL_MS)
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    await pass(1)
    expect(review.reviewPromptBusy()).toBeNull()
    // A podium an hour into the same multiplayer session asks.
    await pass(60 * 60_000)
    await expect(review.requestReviewAt('room_top3')).resolves.toBe(true)
    // The dropped moment never asks, calm screen or not.
    view.rerender(prompt(false))
    await pass(PUSH_PROMPT_DELAY_MS * 10)
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(readPushState(USER).asks).toEqual([])
    // The phone was asked for the permission once, at the announcement, and never again.
    expect(mocks.plugin.checkPermissions).toHaveBeenCalledTimes(1)
  })

  it('a moment of an account that signs out is dropped and lets go', async () => {
    const { review, moments, prompt } = await loadBoth()
    const view = render(prompt(true))
    act(() => moments.offerPushOptIn('friend_accept'))
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    view.rerender(prompt(true, null))
    expect(review.reviewPromptBusy()).toBeNull()
    await expect(review.requestReviewAt('campaign_title')).resolves.toBe(true)
  })

  it.each([
    ['alerts already on from the menu (this account was never asked here)', () => {
      mocks.state.permission = 'granted'
      writeState(USER, { optedIn: true, token: TOKEN, locale: 'pt', syncedAt: Date.now() })
    }],
    ['notifications refused in the phone settings', () => { mocks.state.permission = 'denied' }],
  ])('a draft whose moment cannot end in the question does not hold its review: %s', async (_, device) => {
    device()
    localStorage.setItem(REVIEW_KEY, JSON.stringify({ requests: [], drafts: 4 }))
    const { review, prompt, completeDraft } = await loadBoth()
    render(prompt())
    // Every draft of this account announces the moment: it was never asked, so `asks` is empty.
    completeDraft()
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    // The phone answers: the moment ends there, before the beat of the question and of the review.
    await until(() => expect(review.reviewPromptBusy()).toBeNull())
    expect(mocks.plugin.checkPermissions).toHaveBeenCalledTimes(1)
    await pass(review.REVIEW_PROMPT_DELAY_MS)
    await until(() => expect(reviewRequests()).toBe(1))
    expect(reviewState()).toEqual({ requests: [expect.any(Number)], drafts: 5 })
    await pass(60_000)
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(mocks.plugin.checkPermissions).toHaveBeenCalledTimes(1)
    expect(readPushState(USER).asks).toEqual([])
  })

  it('a moment asked about in the last 21 days is dropped at once, even with the screen busy', async () => {
    writeState(USER, { asks: [Date.now() - 5 * DAY] })
    const { review, moments, prompt } = await loadBoth()
    render(prompt(true))
    act(() => moments.offerPushOptIn('league_join'))
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    await until(() => expect(review.reviewPromptBusy()).toBeNull())
    // A podium in that multiplayer session asks.
    await expect(review.requestReviewAt('room_top3')).resolves.toBe(true)
  })

  it('lets go when the prompt unmounts, with a moment waiting or with the sheet open', async () => {
    let { review, moments, prompt } = await loadBoth()
    let view = render(prompt(true))
    act(() => moments.offerPushOptIn('friend_accept'))
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    view.unmount()
    expect(review.reviewPromptBusy()).toBeNull()
    // Nothing listens any more: a later moment holds nothing.
    act(() => moments.offerPushOptIn('friend_accept'))
    expect(review.reviewPromptBusy()).toBeNull()

    ;({ review, moments, prompt } = await loadBoth())
    view = render(prompt())
    act(() => moments.offerPushOptIn('friend_accept'))
    await pass(PUSH_PROMPT_DELAY_MS)
    await sheetShows()
    expect(review.reviewPromptBusy()).toBe('push-opt-in')
    view.unmount()
    expect(review.reviewPromptBusy()).toBeNull()
    await expect(review.requestReviewAt('weekend_podium')).resolves.toBe(true)
  })

  it('a moment the prompt does not take holds nothing: a later draft of an asked account, a guest, a binary without push', async () => {
    // The 5th draft of an account that was asked about push before: the review asks as usual.
    localStorage.setItem(REVIEW_KEY, JSON.stringify({ requests: [], drafts: 4 }))
    writeState(USER, { asks: [Date.now() - 40 * DAY] })
    const first = await loadBoth()
    let { review, moments, prompt } = first
    render(prompt())
    first.completeDraft()
    expect(review.reviewPromptBusy()).toBeNull()
    await pass(review.REVIEW_PROMPT_DELAY_MS)
    await until(() => expect(reviewRequests()).toBe(1))
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(reviewState()).toEqual({ requests: [expect.any(Number)], drafts: 5 })
    cleanup()

    // A guest (4 drafts before the account exists is the common road to this bug).
    ;({ review, moments, prompt } = await loadBoth())
    render(prompt(false, null))
    act(() => moments.offerPushOptIn('first_draft'))
    expect(review.reviewPromptBusy()).toBeNull()
    cleanup()

    // An older binary running this bundle by OTA: no push plugin, no question.
    mocks.state.pluginAvailable = false
    ;({ review, moments, prompt } = await loadBoth())
    render(prompt())
    act(() => moments.offerPushOptIn('friend_accept'))
    expect(review.reviewPromptBusy()).toBeNull()
  })
})

describe('the switches in the menu', () => {
  it('turns alerts on from the menu, then one switch per category on the account', async () => {
    render(withAuth(createElement(PushSettings)))
    fireEvent.click(await screen.findByRole('button', { name: 'Ativar avisos' }))
    const daily = await screen.findByRole('switch', { name: 'Duelo diário' })
    expect(mocks.plugin.requestPermissions).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('switch', { name: 'Convites e pedidos de amizade' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('switch', { name: 'Liga do Fim de Semana' }).getAttribute('aria-checked')).toBe('true')
    expect(daily.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(daily)
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Duelo diário' }).getAttribute('aria-checked')).toBe('true'))
    expect(rpcCalls('push_preference_set')).toEqual([['push_preference_set', { p_category: 'daily', p_enabled: true }]])
  })

  it('has a fourth switch, Minha assinatura, on by default and saved as the category account', async () => {
    mocks.state.permission = 'granted'
    writeState(USER, { optedIn: true, token: 'A1'.repeat(32), locale: 'pt', syncedAt: Date.now() })
    render(withAuth(createElement(PushSettings)))
    const account = await screen.findByRole('switch', { name: 'Minha assinatura' })
    await waitFor(() => expect(account.hasAttribute('disabled')).toBe(false))
    expect(screen.getAllByRole('switch').map((item) => item.getAttribute('data-push-category'))).toEqual(['invites', 'weekend', 'daily', 'account'])
    expect(account.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(account)
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Minha assinatura' }).getAttribute('aria-checked')).toBe('false'))
    expect(rpcCalls('push_preference_set')).toEqual([['push_preference_set', { p_category: 'account', p_enabled: false }]])
    // The other three stay as they were.
    expect(screen.getByRole('switch', { name: 'Convites e pedidos de amizade' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('switch', { name: 'Liga do Fim de Semana' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('switch', { name: 'Duelo diário' }).getAttribute('aria-checked')).toBe('false')
    cleanup()

    for (const [lang, label] of [['en', 'My subscription'], ['es', 'Mi suscripción']] as const) {
      setLang(lang)
      render(withAuth(createElement(PushSettings)))
      expect(await screen.findByRole('switch', { name: label })).toBeTruthy()
      cleanup()
    }
  })

  it('reads and writes the three categories of before as before, with or without the fourth in the answer', async () => {
    // A server from before migration 0223 answers three columns: the fourth is on, its default.
    mocks.state.preferences = { invites: false, weekend: true, daily: true }
    expect(await fetchPushPreferences()).toEqual({ invites: false, weekend: true, daily: true, account: true })
    expect(await savePushPreference('weekend', false)).toEqual({ invites: false, weekend: false, daily: true, account: true })
    // Since 0223 the answer carries the fourth, and the three others read the same.
    mocks.state.preferences = { invites: false, weekend: true, daily: true, account: false }
    expect(await fetchPushPreferences()).toEqual({ invites: false, weekend: true, daily: true, account: false })
    expect(await savePushPreference('invites', true)).toEqual({ invites: true, weekend: true, daily: true, account: false })
    expect(await savePushPreference('daily', false)).toEqual({ invites: true, weekend: true, daily: false, account: false })
    expect(rpcCalls('push_preference_set').map(([, args]) => args)).toEqual([
      { p_category: 'weekend', p_enabled: false },
      { p_category: 'invites', p_enabled: true },
      { p_category: 'daily', p_enabled: false },
    ])
    // An answer without one of the three is not an answer.
    mocks.state.preferences = { invites: true, weekend: true, account: true }
    expect(await fetchPushPreferences()).toBeNull()
  })

  it('puts a switch back when the server refuses it', async () => {
    mocks.state.permission = 'granted'
    writeState(USER, { optedIn: true, token: 'A1'.repeat(32), locale: 'pt', syncedAt: Date.now() })
    render(withAuth(createElement(PushSettings)))
    const invites = await screen.findByRole('switch', { name: 'Convites e pedidos de amizade' })
    await waitFor(() => expect(invites.hasAttribute('disabled')).toBe(false))
    mocks.state.rpcError = { code: '42501' }
    fireEvent.click(invites)
    expect(await screen.findByText('Não deu para salvar agora. Tente de novo.')).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Convites e pedidos de amizade' }).getAttribute('aria-checked')).toBe('true')
  })

  it('points to the phone settings after a refusal, and is absent on the website and for guests', async () => {
    mocks.state.permission = 'denied'
    render(withAuth(createElement(PushSettings)))
    expect(await screen.findByText(/estão desligadas nos ajustes do celular/)).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
    cleanup()

    mocks.state.native = false
    const web = render(withAuth(createElement(PushSettings)))
    expect(web.container.innerHTML).toBe('')
    cleanup()
    mocks.state.native = true
    const guest = render(withAuth(createElement(PushSettings), null))
    expect(guest.container.innerHTML).toBe('')
  })
})

describe('where the app may ask', () => {
  const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')
  const sources = () => readdirSync(join(__dirname, '..', 'src'), { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.[jt]sx?$/.test(path))
    .map((path) => ({ path: `src/${path}`, code: read(`src/${path}`) }))

  it('asks the OS only from the yes of the player, never at launch', () => {
    const files = sources()
    expect(files.filter(({ code }) => code.includes('requestPermissions(')).map(({ path }) => path)).toEqual(['src/pushNotifications.ts'])
    expect(files.filter(({ code }) => /\benablePushNotifications\(/.test(code)).map(({ path }) => path).sort())
      .toEqual(['src/components/PushOptInPrompt.tsx', 'src/components/PushSettings.tsx', 'src/pushNotifications.ts'])
    const app = read('src/App.tsx')
    expect(app).not.toContain('enablePushNotifications')
    expect(app).toContain('void resumePushNotifications(userId)')
    // What an offline sign-out left on the server goes at launch and on every return, signed in or not.
    expect(app).toMatch(/if \(!nativeRuntime\) return\n\s+void flushPushReleases\(\)\n/)
    expect(app).toContain('if (isActive) void flushPushReleases()')
    expect(files.filter(({ code }) => /\bflushPushReleases\(/.test(code)).map(({ path }) => path).sort())
      .toEqual(['src/App.tsx', 'src/pushNotifications.ts'])
    expect(app).toContain("offerPushOptIn('first_draft')")
    expect(read('src/friends.ts')).toContain("offerPushOptIn('friend_accept')")
    expect(read('src/multiplayerLeagues.ts')).toContain("offerPushOptIn('league_join')")
    // Sign-out removes the token while the session is still valid.
    const auth = read('src/auth.tsx')
    expect(auth.indexOf('await forgetPushDevice(account)')).toBeGreaterThan(-1)
    expect(auth.indexOf('await forgetPushDevice(account)')).toBeLessThan(auth.indexOf('await supabase.auth.admin.signOut('))
    expect(auth.indexOf('await supabase.auth.admin.signOut(')).toBeLessThan(auth.indexOf('await supabase.auth.signOut('))
    // One sign-out in the app, so no other path can skip the removal.
    expect(files.flatMap(({ code }) => code.match(/\bauth\.signOut\((?!\))/g) ?? [])).toHaveLength(1)
    expect(files.flatMap(({ code }) => code.match(/\bsupabase\.auth\.signOut\(/g) ?? [])).toHaveLength(1)
    expect(files.flatMap(({ code }) => code.match(/\bauth\.admin\b/g) ?? [])).toHaveLength(1)
    // The plugin is loaded only after the native checks.
    expect(read('src/pushNotifications.ts')).not.toMatch(/^import .*@capacitor\/push-notifications/m)
  })

  it('declares the native pieces push needs', () => {
    expect(read('package.json')).toContain('"@capacitor/push-notifications"')
    expect(read('android/capacitor.settings.gradle')).toContain("include ':capacitor-push-notifications'")
    expect(read('ios/App/CapApp-SPM/Package.swift')).toContain('CapacitorPushNotifications')
    expect(read('capacitor.config.ts')).toMatch(/PushNotifications: \{\s*presentationOptions: \['banner', 'list', 'sound'\]/)
    const delegate = read('ios/App/App/AppDelegate.swift')
    expect(delegate).toContain('NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)')
    expect(delegate).toContain('NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)')
    expect(read('ios/App/App/App.entitlements')).toMatch(/<key>aps-environment<\/key>\s*<string>development<\/string>/)
    const info = read('ios/App/App/Info.plist')
    expect(info).toMatch(/<key>UIBackgroundModes<\/key>\s*<array>\s*<string>remote-notification<\/string>\s*<\/array>/)
    // The system prompt follows the player's language.
    expect(info).toMatch(/<key>CFBundleLocalizations<\/key>\s*<array>\s*<string>pt-BR<\/string>\s*<string>en<\/string>\s*<string>es<\/string>/)
    const manifest = read('android/app/src/main/AndroidManifest.xml')
    expect(manifest).toContain('<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />')
    expect(manifest).toMatch(/android:name="firebase_messaging_auto_init_enabled"\s+android:value="false"/)
    expect(manifest).toMatch(/android:name="com.google.firebase.messaging.default_notification_channel_id"\s+android:value="avisos"/)
    expect(manifest).toMatch(/android:name="com.google.firebase.messaging.default_notification_icon"\s+android:resource="@drawable\/ic_stat_notify"/)
    expect(read('android/app/src/main/res/drawable/ic_stat_notify.xml')).toContain('android:fillColor="#FFFFFFFF"')
    // google-services.json stays out of git (the gradle build applies the plugin only when present).
    expect(read('android/app/build.gradle')).toContain("def servicesJSON = file('google-services.json')")
    expect(read('android/.gitignore')).toMatch(/^google-services\.json$/m)
    // The release gate reads the merged manifest: Firebase must never bring the advertising ID.
    expect(read('scripts/app-check.mjs')).toContain('  assertMergedAndroidManifestPermissions()')
  })
})
