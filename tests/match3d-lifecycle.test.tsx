// @vitest-environment jsdom
import './dom-setup'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const renderers = vi.hoisted(() => [] as { dispose: ReturnType<typeof vi.fn>; forceContextLoss: ReturnType<typeof vi.fn> }[])
vi.mock('three', async (original) => {
  const three = await original<typeof import('three')>()
  return { ...three, WebGLRenderer: class {
    domElement = document.createElement('canvas')
    shadowMap = { enabled: false, type: 0 }
    dispose = vi.fn()
    forceContextLoss = vi.fn()
    setPixelRatio() {}
    setSize() {}
    setClearColor() {}
    render() {}
    constructor() { renderers.push(this) }
  } }
})
import { MatchPitch3D } from '../src/components/MatchPitch3D'

afterEach(() => { cleanup(); vi.restoreAllMocks(); renderers.length = 0 })

it('keeps one renderer through tactical changes and releases its context on unmount', () => {
  const noop = () => {}
  const gradient = { addColorStop: noop }
  const context = new Proxy({}, { get: (_target, key) => key === 'measureText' ? () => ({ width: 100 }) : String(key).includes('Gradient') ? () => gradient : noop })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(noop)
  const props = {
    nextGoal: null, clock: 0, matchEnd: 90, home: true,
    leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    onReady: noop, onUnavailable: noop, onGoal: noop, onReplayAvailable: noop, onReplayEnd: noop,
  }
  const view = render(<MatchPitch3D {...props} formationId="4-3-3" style="balanced" />)
  view.rerender(<MatchPitch3D {...props} formationId="4-4-2" style="offensive" />)
  expect(renderers).toHaveLength(1)
  expect(renderers[0].dispose).not.toHaveBeenCalled()
  const renderer = renderers[0]
  view.unmount()
  expect(renderer.dispose).toHaveBeenCalledOnce()
  expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
})
