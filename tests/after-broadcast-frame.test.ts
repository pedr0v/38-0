// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest'
import { afterBroadcastFrame } from '../src/components/afterBroadcastFrame'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('waits for the presentation timeout when WebGL cannot fence the broadcast frame', () => {
  vi.useFakeTimers()
  const onSettled = vi.fn()
  const finish = vi.fn()
  afterBroadcastFrame(null, 'goal', onSettled, { finish } as unknown as WebGLRenderingContext)

  vi.advanceTimersToNextFrame()
  vi.advanceTimersToNextFrame()
  expect(onSettled).not.toHaveBeenCalled()
  expect(finish).not.toHaveBeenCalled()

  vi.runAllTimers()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
})

function fencedFrame() {
  const deleteSync = vi.fn()
  const gl = {
    fenceSync: () => ({}),
    flush() {},
    getSyncParameter: () => 1,
    SIGNALED: 1,
    deleteSync,
  } as unknown as WebGL2RenderingContext
  return { gl, deleteSync }
}

function visibleScore() {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const score = document.createElement('span')
  vi.spyOn(score, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 10, 10))
  return score
}

function stubElementTiming(supported: boolean) {
  const disconnect = vi.fn()
  let acknowledgeElement: (intersectionRect?: DOMRect) => void = () => {}
  vi.stubGlobal('PerformanceObserver', class {
    static supportedEntryTypes = supported ? ['element'] : []
    disconnect = disconnect
    observe() {}
    constructor(callback: (list: { getEntries: () => { identifier: string; intersectionRect?: DOMRect }[] }) => void) {
      acknowledgeElement = intersectionRect => callback({ getEntries: () => [{ identifier: 'goal', intersectionRect }] })
    }
  })
  return { disconnect, acknowledge: (bounds?: DOMRect) => acknowledgeElement(bounds) }
}

it('lets Element Timing settle a reveal before the next rendering opportunity', () => {
  vi.useFakeTimers()
  const score = visibleScore()
  const elementTiming = stubElementTiming(true)
  const { gl, deleteSync } = fencedFrame()
  const onSettled = vi.fn()
  const cancel = afterBroadcastFrame(score, 'goal', onSettled, gl)

  expect(onSettled).not.toHaveBeenCalled()

  elementTiming.acknowledge()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)

  elementTiming.acknowledge()
  vi.runAllTimers()
  cancel()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
  expect(elementTiming.disconnect).toHaveBeenCalledTimes(1)
  expect(deleteSync).toHaveBeenCalledTimes(1)
})

it('waits for a rendering opportunity after the pitch fence signals', () => {
  vi.useFakeTimers()
  const score = visibleScore()
  stubElementTiming(true)
  const { gl, deleteSync } = fencedFrame()
  const status = vi.spyOn(gl, 'getSyncParameter').mockReturnValue(0)
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, gl)

  vi.advanceTimersByTime(100)
  expect(onSettled).not.toHaveBeenCalled()
  status.mockReturnValue(gl.SIGNALED)
  vi.advanceTimersToNextFrame()
  expect(onSettled).not.toHaveBeenCalled()
  vi.advanceTimersToNextFrame()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
  expect(deleteSync).toHaveBeenCalledTimes(1)
})

it('does not acknowledge an overlay when Element Timing and animation callbacks are blocked', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  const onSettled = vi.fn()
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  afterBroadcastFrame(visibleScore(), 'goal', onSettled, 'overlay')

  vi.advanceTimersByTime(100)
  expect(raf).toHaveBeenCalled()
  expect(onSettled).not.toHaveBeenCalled()
  vi.runAllTimers()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
})

it('starts the grace window when an initially hidden overlay gets its first visible frame', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  let nextFrame: FrameRequestCallback = () => {}
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    nextFrame = callback
    return 1
  })
  const onSettled = vi.fn()
  const score = visibleScore()
  const bounds = vi.mocked(score.getBoundingClientRect)
  bounds.mockReturnValue(new DOMRect(0, window.innerHeight + 1, 10, 10))
  afterBroadcastFrame(score, 'goal', onSettled, 'overlay')
  vi.advanceTimersByTime(250)
  expect(onSettled).not.toHaveBeenCalled()
  bounds.mockReturnValue(new DOMRect(0, 0, 10, 10))
  nextFrame(250)
  expect(onSettled).not.toHaveBeenCalled()
  nextFrame(266)
  expect(onSettled).not.toHaveBeenCalled()
  nextFrame(330)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
})

it('does not restart the grace window when callbacks arrive late for an overlay already in view', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  let nextFrame: FrameRequestCallback = () => {}
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    nextFrame = callback
    return 1
  })
  const onSettled = vi.fn()
  afterBroadcastFrame(visibleScore(), 'goal', onSettled, 'overlay')

  nextFrame(70)
  expect(onSettled).not.toHaveBeenCalled()
  nextFrame(100)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
})

it.each([true, false])('does not present a below-fold overlay (Element Timing support: %s)', supported => {
  vi.useFakeTimers()
  stubElementTiming(supported)
  const score = visibleScore()
  vi.mocked(score.getBoundingClientRect).mockReturnValue(new DOMRect(0, window.innerHeight + 1, 10, 10))
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, 'overlay')

  vi.advanceTimersByTime(100)
  expect(onSettled).not.toHaveBeenCalled()
  vi.runAllTimers()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
})

it('settles a visible overlay without waiting indefinitely for Element Timing delivery', () => {
  vi.useFakeTimers()
  const timing = stubElementTiming(true)
  const onSettled = vi.fn()
  afterBroadcastFrame(visibleScore(), 'goal', onSettled, 'overlay')

  vi.advanceTimersByTime(64)
  expect(onSettled).not.toHaveBeenCalled()
  vi.advanceTimersByTime(48)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
  timing.acknowledge()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
})

it('waits for new visible frames when Element Timing reports an empty intersection', () => {
  vi.useFakeTimers()
  const score = visibleScore()
  const bounds = vi.mocked(score.getBoundingClientRect)
  bounds.mockReturnValue(new DOMRect(0, window.innerHeight + 1, 10, 10))
  const timing = stubElementTiming(true)
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, 'overlay')
  timing.acknowledge(new DOMRect())
  vi.advanceTimersByTime(100)
  expect(onSettled).not.toHaveBeenCalled()

  bounds.mockReturnValue(new DOMRect(0, 0, 10, 10))
  vi.advanceTimersByTime(64)
  expect(onSettled).not.toHaveBeenCalled()
  vi.advanceTimersByTime(48)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
})

const belowFold = () => new DOMRect(0, window.innerHeight + 1, 10, 10)

it.each([true, false])('releases an overlay out of view after a short grace when asked (Element Timing support: %s)', supported => {
  vi.useFakeTimers()
  stubElementTiming(supported)
  const score = visibleScore()
  vi.mocked(score.getBoundingClientRect).mockReturnValue(belowFold())
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, 'overlay', { releaseOutOfView: true })

  vi.advanceTimersByTime(64)
  expect(onSettled).not.toHaveBeenCalled()
  vi.advanceTimersByTime(64)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
  vi.runAllTimers()
  expect(onSettled).toHaveBeenCalledOnce()
})

function manualFrames() {
  let nextFrame: FrameRequestCallback = () => {}
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    nextFrame = callback
    return 1
  })
  return (timestamp: number) => nextFrame(timestamp)
}

it('releases an overlay the player scrolls away from while it waits', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  const frameAt = manualFrames()
  const score = visibleScore()
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, 'overlay', { releaseOutOfView: true })

  frameAt(16)
  expect(onSettled).not.toHaveBeenCalled()
  vi.mocked(score.getBoundingClientRect).mockReturnValue(belowFold())
  frameAt(32)
  frameAt(100)
  expect(onSettled).not.toHaveBeenCalled()
  frameAt(132)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
})

it('confirms an overlay scrolled into view within the grace instead of releasing it', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  const frameAt = manualFrames()
  const score = visibleScore()
  const bounds = vi.mocked(score.getBoundingClientRect)
  bounds.mockReturnValue(belowFold())
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, 'overlay', { releaseOutOfView: true })

  frameAt(16)
  frameAt(80)
  bounds.mockReturnValue(new DOMRect(0, 0, 10, 10))
  frameAt(96)
  frameAt(140)
  expect(onSettled).not.toHaveBeenCalled()
  frameAt(180)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
})

it('restarts the grace when an overlay at the edge of the view leaves it, comes back and leaves again', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  const frameAt = manualFrames()
  const score = visibleScore()
  const bounds = vi.mocked(score.getBoundingClientRect)
  bounds.mockReturnValue(belowFold())
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, 'overlay', { releaseOutOfView: true })

  // First time out of view, from 16 ms.
  frameAt(16)
  frameAt(48)
  // Back in view for a single frame: too short to confirm it.
  bounds.mockReturnValue(new DOMRect(0, 0, 10, 10))
  frameAt(64)
  expect(onSettled).not.toHaveBeenCalled()
  // Out again from 80 ms: 100 ms after the first exit is not enough, the grace counts from here.
  bounds.mockReturnValue(belowFold())
  frameAt(80)
  frameAt(116)
  frameAt(170)
  expect(onSettled).not.toHaveBeenCalled()
  frameAt(180)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
})

it('still confirms an overlay in view when asked to release one out of view', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  const onSettled = vi.fn()
  afterBroadcastFrame(visibleScore(), 'goal', onSettled, 'overlay', { releaseOutOfView: true })

  vi.advanceTimersByTime(64)
  expect(onSettled).not.toHaveBeenCalled()
  vi.advanceTimersByTime(48)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
})

it('keeps a hidden page waiting for the timeout even when asked to release an overlay out of view', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  const score = visibleScore()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, 'overlay', { releaseOutOfView: true })

  vi.advanceTimersByTime(1000)
  expect(onSettled).not.toHaveBeenCalled()
  vi.runAllTimers()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
})

it('counts the out-of-view grace from zero again when the page was hidden in the middle of it', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  const frameAt = manualFrames()
  const score = visibleScore()
  const hidden = vi.spyOn(document, 'hidden', 'get')
  vi.mocked(score.getBoundingClientRect).mockReturnValue(belowFold())
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, 'overlay', { releaseOutOfView: true })

  // Out of view on a visible page from 16 ms, short of the grace.
  frameAt(16)
  frameAt(80)
  // The page is hidden before the grace ends: nobody is waiting on this frame any more.
  hidden.mockReturnValue(true)
  frameAt(96)
  // Visible again, still out of view: the grace counts from 112 ms, not from 16 ms.
  hidden.mockReturnValue(false)
  frameAt(112)
  frameAt(180)
  expect(onSettled).not.toHaveBeenCalled()
  frameAt(212)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
})
