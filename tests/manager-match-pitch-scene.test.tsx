// @vitest-environment jsdom
import './dom-setup'
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ManagerMatchPitchScene from '../src/components/ManagerMatchPitchScene'
import { FORMATIONS } from '../src/engine/formations'

const contexts = vi.hoisted(() => ({ lost: new WeakSet<HTMLCanvasElement>(), mount: vi.fn() }))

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
    setPixelRatio() {}
    dispose() {}
    forceContextLoss() { contexts.lost.add(this.canvas) }
  },
}))

afterEach(() => {
  cleanup()
  contexts.mount.mockClear()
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
