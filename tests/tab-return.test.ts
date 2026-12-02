// @vitest-environment jsdom
//
// A tab that comes back to the foreground reads again what another tab may have changed (QA of PR #54:
// a card paid in another tab left this one showing the account as free). One read per return, after a
// debounce, and nothing on a timer while the tab stays put.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onTabReturn, TAB_RETURN_DEBOUNCE_MS } from '../src/tabReturn'

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
}

/** What the browser fires when the player switches back to this tab. */
function returnToTab() {
  setVisibility('visible')
  window.dispatchEvent(new Event('focus'))
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  delete (document as { visibilityState?: unknown }).visibilityState
  delete (document as { hidden?: unknown }).hidden
})

describe('onTabReturn', () => {
  it('calls once per return, after the debounce, for the visibilitychange and the focus of that return', () => {
    const read = vi.fn()
    const stop = onTabReturn(read)
    setVisibility('hidden')
    returnToTab()
    vi.advanceTimersByTime(TAB_RETURN_DEBOUNCE_MS - 1)
    expect(read).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(read).toHaveBeenCalledTimes(1)

    // Another window took the focus and gave it back (the tab stayed visible): one more read.
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(TAB_RETURN_DEBOUNCE_MS)
    expect(read).toHaveBeenCalledTimes(2)
    stop()
  })

  it('makes quick switches back and forth one read, and none for a return the player leaves at once', () => {
    const read = vi.fn()
    const stop = onTabReturn(read)
    for (let i = 0; i < 5; i += 1) {
      setVisibility('hidden')
      returnToTab()
      vi.advanceTimersByTime(TAB_RETURN_DEBOUNCE_MS / 4)
    }
    expect(read).not.toHaveBeenCalled()
    vi.advanceTimersByTime(TAB_RETURN_DEBOUNCE_MS)
    expect(read).toHaveBeenCalledTimes(1)

    returnToTab()
    setVisibility('hidden')
    vi.advanceTimersByTime(10 * TAB_RETURN_DEBOUNCE_MS)
    expect(read).toHaveBeenCalledTimes(1)
    stop()
  })

  it('never polls: no timer runs until the tab comes back, and none after the unsubscribe', () => {
    const read = vi.fn()
    const stop = onTabReturn(read)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60 * 60_000)
    expect(read).not.toHaveBeenCalled()

    returnToTab()
    expect(vi.getTimerCount()).toBe(1)
    stop()
    expect(vi.getTimerCount()).toBe(0)
    setVisibility('hidden')
    returnToTab()
    vi.advanceTimersByTime(10 * TAB_RETURN_DEBOUNCE_MS)
    expect(read).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
