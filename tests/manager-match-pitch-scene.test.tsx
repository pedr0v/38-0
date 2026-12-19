// @vitest-environment jsdom
import './dom-setup'
import { Component, StrictMode, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ManagerMatchPitchScene from '../src/components/ManagerMatchPitchScene'
import { FORMATIONS } from '../src/engine/formations'

const contexts = vi.hoisted(() => ({ lost: new WeakSet<HTMLCanvasElement>(), mount: vi.fn(), failSetup: false }))

vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof import('three')>()),
  WebGLRenderer: class {
    private canvas: HTMLCanvasElement

    constructor({ canvas }: { canvas: HTMLCanvasElement }) {
      this.canvas = canvas
      contexts.mount(canvas)
      if (contexts.lost.has(canvas)) throw new Error('WebGL context already lost')
    }
    setClearColor() {}
    setPixelRatio() {
      if (contexts.failSetup) throw new Error('Scene setup failed')
    }
    dispose() {}
    // A browser queues `webglcontextlost` as a task when a context is forced lost: a listener
    // removed in the same task, before or after the call, never receives it.
    forceContextLoss() {
      const canvas = this.canvas
      contexts.lost.add(canvas)
      setTimeout(() => canvas.dispatchEvent(new Event('webglcontextlost')))
    }
  },
}))

afterEach(() => {
  cleanup()
  contexts.mount.mockClear()
  contexts.failSetup = false
  vi.restoreAllMocks()
})

const formation = FORMATIONS.find((entry) => entry.id === '4-3-3')!
const scene = <ManagerMatchPitchScene clock={0} paused={false} home formation={formation} style="balanced"
  lineup={formation.slots.map((_, index) => index)} events={[]} incidents={[]}
  userName="Fixture XI" opponentName="Away XI" />

it('keeps the WebGL context usable when Strict Mode restarts the scene on the same canvas', () => {
  render(<StrictMode>{scene}</StrictMode>)

  const canvas = screen.getByRole('region').querySelector('canvas')
  expect(canvas).toBeInstanceOf(HTMLCanvasElement)
  expect(contexts.mount.mock.calls).toEqual([[canvas], [canvas]])
  expect(contexts.lost.has(canvas!)).toBe(false)
})

it('releases the WebGL context of every scene that leaves the page', () => {
  const { unmount } = render(scene)
  const toggle = screen.getAllByRole('button')[0]
  const opened: HTMLCanvasElement[] = []
  for (let cycle = 0; cycle < 10; cycle += 1) {
    const canvas = screen.getByRole('region').querySelector('canvas')!
    opened.push(canvas)
    fireEvent.click(toggle)
    expect(contexts.lost.has(canvas)).toBe(true)
    fireEvent.click(toggle)
  }
  const last = screen.getByRole('region').querySelector('canvas')!
  expect(contexts.mount.mock.calls.map(([canvas]) => canvas)).toEqual([...opened, last])
  expect(contexts.lost.has(last)).toBe(false)
  unmount()
  expect(contexts.lost.has(last)).toBe(true)
})

// ManagerMatchPitch wraps the scene in a boundary that drops the 3D view when the scene throws.
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? <p role="alert">3D failed</p> : this.props.children
  }
}

// "Ocultar 3D" releases the scene's context, and the browser reports that loss a task later. By then
// the scene must have stopped listening, or it takes its own release for a crash and drops the view.
it('has stopped listening when the browser reports the loss of the context it released', async () => {
  render(<Boundary>{scene}</Boundary>)
  const toggle = screen.getAllByRole('button')[0]
  for (let cycle = 0; cycle < 3; cycle += 1) {
    const canvas = screen.getByRole('region').querySelector('canvas')!
    const fired = vi.fn()
    canvas.addEventListener('webglcontextlost', fired)
    fireEvent.click(toggle)
    await act(() => new Promise((resolve) => setTimeout(resolve)))
    expect(fired).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('region').querySelector('canvas')).toBeNull()
    fireEvent.click(toggle)
  }
  expect(screen.getByRole('region').querySelector('canvas')).toBeInstanceOf(HTMLCanvasElement)
})

// A setup that throws after the renderer exists runs while the canvas is still in the page, and
// the error drops the scene with no cleanup left to run: the context must go with it.
it('releases the WebGL context when the scene fails to set up', () => {
  contexts.failSetup = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
  render(<Boundary>{scene}</Boundary>)

  expect(screen.getByRole('alert')).toBeTruthy()
  expect(contexts.mount).toHaveBeenCalledOnce()
  const [[canvas]] = contexts.mount.mock.calls as [[HTMLCanvasElement]]
  expect(canvas.isConnected).toBe(false)
  expect(contexts.lost.has(canvas)).toBe(true)
})
