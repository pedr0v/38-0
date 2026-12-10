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
  let acknowledgeElement: () => void = () => {}
  vi.stubGlobal('PerformanceObserver', class {
    static supportedEntryTypes = supported ? ['element'] : []
    disconnect = disconnect
    observe() {}
    constructor(callback: (list: { getEntries: () => { identifier: string }[] }) => void) {
      acknowledgeElement = () => callback({ getEntries: () => [{ identifier: 'goal' }] })
    }
  })
  return { disconnect, acknowledge: () => acknowledgeElement() }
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

it('waits for the current overlay to get a rendering opportunity after a delayed frame', () => {
  vi.useFakeTimers()
  stubElementTiming(false)
  let nextFrame: FrameRequestCallback = () => {}
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    nextFrame = callback
    return 1
  })
  const onSettled = vi.fn()
  afterBroadcastFrame(visibleScore(), 'goal', onSettled, 'overlay')
  vi.advanceTimersByTime(250)
  expect(onSettled).not.toHaveBeenCalled()
  nextFrame(250)
  expect(onSettled).not.toHaveBeenCalled()
  nextFrame(266)
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
})
