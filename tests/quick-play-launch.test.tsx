// @vitest-environment jsdom
//
// When the client offers "Jogar agora" (src/quickPlayLaunch.ts): only after a multiplayer-room answer
// that says the server has the queue (`quickPlayStartsAt`), and only from that moment on. A server
// without the queue says nothing, so the button stays hidden whatever the order the front end and
// the function are deployed in; before the moment nothing shows, and at the moment the open screen
// changes by itself.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { createElement } from 'react'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/supabase')>()),
  getSupabase: async () => ({ functions: { invoke } }),
}))

import { multiplayerRequest } from '../src/multiplayerClient'
import {
  QUICK_PLAY_LAUNCH_KEY,
  noteServerQuickPlay,
  quickPlayIsLive,
  resetQuickPlayLaunchForTests,
  useQuickPlayLive,
} from '../src/quickPlayLaunch'
import { resetServerClock } from '../src/serverClock'

const PAST = '2026-11-01T03:00:00.000Z'
const future = (ms = 86_400_000) => new Date(Date.now() + ms).toISOString()
const stored = () => localStorage.getItem(QUICK_PLAY_LAUNCH_KEY)

beforeEach(() => {
  localStorage.removeItem(QUICK_PLAY_LAUNCH_KEY)
  resetQuickPlayLaunchForTests()
  resetServerClock()
  invoke.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  localStorage.removeItem(QUICK_PLAY_LAUNCH_KEY)
  resetQuickPlayLaunchForTests()
  resetServerClock()
})

describe('"Jogar agora" is offered only when the server says so', () => {
  it('is hidden until a server answer says it has the queue', () => {
    expect(quickPlayIsLive()).toBe(false)
    expect(stored()).toBeNull()
  })

  it('is hidden before the moment the server gave, and open from it on', () => {
    const startsAt = Date.parse('2026-11-30T03:00:00.000Z')
    noteServerQuickPlay('2026-11-30T03:00:00.000Z')
    expect(quickPlayIsLive(startsAt - 1)).toBe(false)
    expect(quickPlayIsLive(startsAt)).toBe(true)
    expect(quickPlayIsLive(startsAt + 86_400_000)).toBe(true)
    expect(stored()).toBe(JSON.stringify({ startsAt }))
  })

  it('hides it again when a server without the queue answers (a rollback)', () => {
    noteServerQuickPlay(PAST)
    expect(quickPlayIsLive()).toBe(true)
    noteServerQuickPlay(undefined)
    expect(quickPlayIsLive()).toBe(false)
    expect(stored()).toBeNull()
  })

  it.each([[null], [''], ['soon'], [1_795_000_000_000], [{ startsAt: PAST }], [true]])('reads %j as a server without the queue', (value) => {
    noteServerQuickPlay(PAST)
    noteServerQuickPlay(value)
    expect(quickPlayIsLive()).toBe(false)
    expect(stored()).toBeNull()
  })

  it('keeps the last answer for the next visit of this device', () => {
    noteServerQuickPlay(PAST)
    // A new page load: nothing in memory, the answer comes from storage.
    resetQuickPlayLaunchForTests()
    expect(quickPlayIsLive()).toBe(true)
    // Nothing usable in storage: hidden.
    for (const value of ['{', 'null', '{"startsAt":"2026-11-01"}', '{"startsAt":null}', '[1]']) {
      localStorage.setItem(QUICK_PLAY_LAUNCH_KEY, value)
      resetQuickPlayLaunchForTests()
      expect(quickPlayIsLive(), value).toBe(false)
    }
  })

  it('follows the moment the server moves', () => {
    noteServerQuickPlay(PAST)
    noteServerQuickPlay(future())
    expect(quickPlayIsLive()).toBe(false)
    noteServerQuickPlay(PAST)
    expect(quickPlayIsLive()).toBe(true)
  })
})

describe('every multiplayer-room answer teaches the client', () => {
  const answer = (body: Record<string, unknown>) => ({ data: { serverTime: new Date().toISOString(), ...body }, error: null })

  it('offers the queue after an answer with quickPlayStartsAt in the past', async () => {
    invoke.mockResolvedValue(answer({ ok: true, quickPlayStartsAt: PAST }))
    await multiplayerRequest('weekend_status')
    expect(quickPlayIsLive()).toBe(true)
  })

  it('keeps it hidden after an answer whose quickPlayStartsAt is in the future', async () => {
    invoke.mockResolvedValue(answer({ ok: true, quickPlayStartsAt: future() }))
    await multiplayerRequest('list_public')
    expect(quickPlayIsLive()).toBe(false)
  })

  it('hides it after the answer of a server that does not know the queue', async () => {
    noteServerQuickPlay(PAST)
    // The server before "Jogar agora": the same stamp, without the field.
    invoke.mockResolvedValue(answer({ ok: true, rooms: [], activeRooms: [] }))
    await multiplayerRequest('list_public')
    expect(quickPlayIsLive()).toBe(false)
    expect(stored()).toBeNull()
  })

  it('learns from an error answer of the function too', async () => {
    invoke.mockResolvedValue({ data: { ok: false, error: 'room-not-found', serverTime: new Date().toISOString(), quickPlayStartsAt: PAST }, error: null })
    await multiplayerRequest('get_room', { code: 'ABC123' })
    expect(quickPlayIsLive()).toBe(true)
  })

  it('changes nothing when no answer of the function came (network failure)', async () => {
    noteServerQuickPlay(PAST)
    invoke.mockResolvedValue({ data: null, error: new Error('Failed to fetch') })
    const result = await multiplayerRequest('list_public')
    expect(result.ok).toBe(false)
    expect(quickPlayIsLive()).toBe(true)
    expect(stored()).not.toBeNull()
  })
})

describe('useQuickPlayLive', () => {
  // A component with no other reason to draw: every render comes from the hook.
  let renders = 0
  function Probe() {
    renders++
    return createElement('output', null, useQuickPlayLive() ? 'open' : 'closed')
  }
  const mount = () => {
    renders = 0
    const view = render(createElement(Probe))
    return { view, text: () => view.container.textContent }
  }

  it('draws again when an answer opens or closes the queue', () => {
    const { view, text } = mount()
    expect(text()).toBe('closed')
    act(() => noteServerQuickPlay(PAST))
    expect(text()).toBe('open')
    act(() => noteServerQuickPlay(undefined))
    expect(text()).toBe('closed')
    // The same answer again draws nothing.
    const before = renders
    act(() => noteServerQuickPlay(undefined))
    expect(renders).toBe(before)
    view.unmount()
  })

  it('opens at the moment itself, with no answer and no other render', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    noteServerQuickPlay(future(60_000))
    const { view, text } = mount()
    expect(text()).toBe('closed')
    act(() => { vi.advanceTimersByTime(59_000) })
    expect(text()).toBe('closed')
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(text()).toBe('open')
    view.unmount()
  })

  it('waits for the new moment when the server moves it later', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    noteServerQuickPlay(future(60_000))
    const { view, text } = mount()
    act(() => noteServerQuickPlay(future(600_000)))
    act(() => { vi.advanceTimersByTime(120_000) })
    expect(text()).toBe('closed')
    act(() => { vi.advanceTimersByTime(481_000) })
    expect(text()).toBe('open')
    view.unmount()
  })

  it('stops its timer when the screen leaves', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    noteServerQuickPlay(future(60_000))
    const { view } = mount()
    expect(vi.getTimerCount()).toBe(1)
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
