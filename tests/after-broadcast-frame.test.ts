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
  afterBroadcastFrame(null, 'goal', onSettled, undefined, { finish } as unknown as WebGLRenderingContext)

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

it('lets Element Timing alone settle a frame it observes, even after the fence signals', () => {
  vi.useFakeTimers()
  const score = visibleScore()
  const elementTiming = stubElementTiming(true)
  const { gl, deleteSync } = fencedFrame()
  const onSettled = vi.fn()
  const cancel = afterBroadcastFrame(score, 'goal', onSettled, undefined, gl)

  // The fence only confirms the WebGL draw; the DOM of the moment may not be on screen yet.
  vi.advanceTimersToNextFrame()
  vi.advanceTimersToNextFrame()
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

it('settles a fenced frame as shown at the deadline when Element Timing never reports it', () => {
  vi.useFakeTimers()
  const score = visibleScore()
  stubElementTiming(true)
  const { gl } = fencedFrame()
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, undefined, gl)

  vi.advanceTimersToNextFrame()
  vi.runAllTimers()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
})

it('settles on a separate frame after observing the fence signal, without Element Timing', () => {
  vi.useFakeTimers()
  const score = visibleScore()
  const elementTiming = stubElementTiming(false)
  const { gl, deleteSync } = fencedFrame()
  const onSettled = vi.fn()
  afterBroadcastFrame(score, 'goal', onSettled, undefined, gl)

  expect(onSettled).not.toHaveBeenCalled()
  vi.advanceTimersToNextFrame()
  expect(onSettled).not.toHaveBeenCalled()
  vi.advanceTimersToNextFrame()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)

  elementTiming.acknowledge()
  vi.runAllTimers()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(true)
  expect(deleteSync).toHaveBeenCalledTimes(1)
})
