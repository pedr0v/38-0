// @vitest-environment jsdom
//
// The transitions of the app shell (src/appShellTransition.ts): a step with an animation applies
// its update one frame late, inside the browser's view transition; every other step applies it at
// once. Two steps never apply out of order, and an update never depends on the browser.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushShellTransition, READY_WAIT_MS, runShellTransition, UPDATE_DEADLINE_MS } from '../src/appShellTransition'

type Finish = { resolve: () => void; reject: (reason?: unknown) => void }

// The browser: it keeps the update of each transition until the test plays the next frame. A
// transition that starts while another one waits for its frame skips that one, as a browser does:
// the `ready` of the skipped one rejects, and its `finished` still resolves.
function installViewTransitions() {
  const frames: (() => void)[] = []
  const finishes: Finish[] = []
  const readies: Finish[] = []
  const start = vi.fn((update: () => void) => {
    const skipped = frames.length - 1
    if (skipped >= 0) readies[skipped].reject(new DOMException('Transition was skipped. New ViewTransition started', 'AbortError'))
    frames.push(update)
    let finish!: Finish
    const finished = new Promise<void>((resolve, reject) => { finish = { resolve, reject } })
    finished.catch(() => {})
    finishes.push(finish)
    let readiness!: Finish
    const ready = new Promise<void>((resolve, reject) => { readiness = { resolve, reject } })
    readies.push(readiness)
    return { finished, ready }
  })
  Object.defineProperty(document, 'startViewTransition', { configurable: true, writable: true, value: start })
  return { start, frames, finishes, readies }
}

function reduceMotion(reduce: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: reduce && query === '(prefers-reduced-motion: reduce)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

beforeEach(() => {
  reduceMotion(false)
})

afterEach(() => {
  flushShellTransition()
  delete (document as { startViewTransition?: unknown }).startViewTransition
  delete document.documentElement.dataset.shellTransition
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('runShellTransition', () => {
  it('applies the update at once in a browser without view transitions', () => {
    const update = vi.fn()
    runShellTransition('push', update)
    expect(update).toHaveBeenCalledTimes(1)
    expect(document.documentElement.dataset.shellTransition).toBeUndefined()
  })

  it('applies a step without an animation at once, also where view transitions exist', () => {
    const browser = installViewTransitions()
    const update = vi.fn()
    runShellTransition('none', update)
    expect(update).toHaveBeenCalledTimes(1)
    expect(browser.start).not.toHaveBeenCalled()
  })

  it('applies the update at once for a player who asked for reduced motion', () => {
    const browser = installViewTransitions()
    reduceMotion(true)
    const update = vi.fn()
    runShellTransition('push', update)
    expect(update).toHaveBeenCalledTimes(1)
    expect(browser.start).not.toHaveBeenCalled()
    expect(document.documentElement.dataset.shellTransition).toBeUndefined()
  })

  it.each(['push', 'pop', 'tab'] as const)('runs a %s inside the view transition, marked on <html> until it ends', async (move) => {
    const browser = installViewTransitions()
    const update = vi.fn()
    runShellTransition(move, update)
    // The old screen is still up: the browser takes its picture first.
    expect(update).not.toHaveBeenCalled()
    expect(document.documentElement.dataset.shellTransition).toBe(move)

    browser.frames[0]()
    expect(update).toHaveBeenCalledTimes(1)
    expect(document.documentElement.dataset.shellTransition).toBe(move)

    browser.finishes[0].resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.documentElement.dataset.shellTransition).toBeUndefined()
  })

  it('leaves no unhandled rejection when the next step skips its transition', async () => {
    const browser = installViewTransitions()
    // What src/analytics.ts would report as an app error.
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      runShellTransition('tab', () => {})
      runShellTransition('tab', () => {})
      expect(browser.start).toHaveBeenCalledTimes(2)
      // Node reports a rejection nobody handles once the microtasks of this task are done.
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      browser.readies.forEach((ready) => ready.resolve())
    }
  })

  it('applies a waiting update before the next step, and only once', async () => {
    const browser = installViewTransitions()
    const order: string[] = []
    runShellTransition('push', () => order.push('first'))
    runShellTransition('pop', () => order.push('second'))
    // The first step could not wait for its frame: it is applied before the second one starts.
    expect(order).toEqual(['first'])
    expect(document.documentElement.dataset.shellTransition).toBe('pop')

    // The browser still calls the update of the transition it skipped: nothing runs twice.
    browser.frames[0]()
    expect(order).toEqual(['first'])
    browser.frames[1]()
    expect(order).toEqual(['first', 'second'])

    // The end of the skipped transition does not take the mark of the one that runs.
    browser.finishes[0].reject(new Error('skipped'))
    await Promise.resolve()
    await Promise.resolve()
    expect(document.documentElement.dataset.shellTransition).toBe('pop')
    browser.finishes[1].resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.documentElement.dataset.shellTransition).toBeUndefined()
  })

  it('applies a waiting update before a step that has no animation', () => {
    installViewTransitions()
    const order: string[] = []
    runShellTransition('tab', () => order.push('tab'))
    runShellTransition('none', () => order.push('plain'))
    expect(order).toEqual(['tab', 'plain'])
  })

  it('applies the update when the browser never calls back', () => {
    vi.useFakeTimers()
    const browser = installViewTransitions()
    const update = vi.fn()
    runShellTransition('push', update)
    vi.advanceTimersByTime(UPDATE_DEADLINE_MS - 1)
    expect(update).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(update).toHaveBeenCalledTimes(1)
    // A late frame of that transition changes nothing.
    browser.frames[0]()
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('waits for the code of the next screen before it starts the animation', async () => {
    const browser = installViewTransitions()
    const update = vi.fn()
    let loaded!: () => void
    runShellTransition('push', update, new Promise<void>((resolve) => { loaded = resolve }))
    // Nothing has started: the old screen stays as it is, without the mark of a transition.
    expect(browser.start).not.toHaveBeenCalled()
    expect(document.documentElement.dataset.shellTransition).toBeUndefined()
    expect(update).not.toHaveBeenCalled()

    loaded()
    await Promise.resolve()
    await Promise.resolve()
    expect(browser.start).toHaveBeenCalledTimes(1)
    expect(document.documentElement.dataset.shellTransition).toBe('push')
    browser.frames[0]()
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('starts the animation anyway when the code of the screen is slow, and applies the update by the deadline', () => {
    vi.useFakeTimers()
    const browser = installViewTransitions()
    const update = vi.fn()
    runShellTransition('push', update, new Promise<void>(() => {}))
    vi.advanceTimersByTime(READY_WAIT_MS - 1)
    expect(browser.start).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(browser.start).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
    vi.advanceTimersByTime(UPDATE_DEADLINE_MS - READY_WAIT_MS)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('applies a step that waits for its code before the next step, and never starts its animation', async () => {
    const browser = installViewTransitions()
    const order: string[] = []
    let loaded!: () => void
    runShellTransition('push', () => order.push('first'), new Promise<void>((resolve) => { loaded = resolve }))
    runShellTransition('none', () => order.push('second'))
    expect(order).toEqual(['first', 'second'])
    loaded()
    await Promise.resolve()
    await Promise.resolve()
    expect(browser.start).not.toHaveBeenCalled()
    expect(order).toEqual(['first', 'second'])
  })

  it('applies the update when the browser refuses the transition', () => {
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      writable: true,
      value: () => { throw new Error('InvalidStateError') },
    })
    const update = vi.fn()
    runShellTransition('push', update)
    expect(update).toHaveBeenCalledTimes(1)
    expect(document.documentElement.dataset.shellTransition).toBeUndefined()
  })
})
