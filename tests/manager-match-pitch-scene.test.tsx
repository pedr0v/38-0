// @vitest-environment jsdom
import './dom-setup'
import { StrictMode } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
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

afterEach(cleanup)

it('keeps the WebGL context usable when Strict Mode restarts the scene on the same canvas', () => {
  const formation = FORMATIONS.find((entry) => entry.id === '4-3-3')!
  render(
    <StrictMode>
      <ManagerMatchPitchScene clock={0} paused={false} home formation={formation} style="balanced"
        lineup={formation.slots.map((_, index) => index)} events={[]} incidents={[]}
        userName="Fixture XI" opponentName="Away XI" />
    </StrictMode>,
  )

  const canvas = screen.getByRole('region').querySelector('canvas')
  expect(canvas).toBeInstanceOf(HTMLCanvasElement)
  expect(contexts.mount.mock.calls).toEqual([[canvas], [canvas]])
})
