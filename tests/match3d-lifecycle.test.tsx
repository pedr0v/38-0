// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Mesh, MeshStandardMaterial, type Scene, type Texture } from 'three'
import type { MatchKit } from '../src/match3d/kits'

const renderers = vi.hoisted(() => [] as { dispose: ReturnType<typeof vi.fn>; forceContextLoss: ReturnType<typeof vi.fn>; render: ReturnType<typeof vi.fn<(scene: Scene) => void>> }[])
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
    render = vi.fn<(scene: Scene) => void>()
    constructor() { renderers.push(this) }
  } }
})
import { MatchPitch3D } from '../src/components/MatchPitch3D'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); renderers.length = 0 })

it('updates the articulated kits and tactics on one renderer and releases its context on unmount', () => {
  vi.stubGlobal('Path2D', class {})
  const noop = () => {}
  const gradient = { addColorStop: noop }
  const context = new Proxy({}, { get: (_target, key) => key === 'measureText' ? () => ({ width: 100 }) : String(key).includes('Gradient') ? () => gradient : noop })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
  let nextFrame: FrameRequestCallback = noop
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { nextFrame = callback; return 1 })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(noop)
  const props = {
    nextGoal: null, clock: 0, matchEnd: 90, home: false, paused: true,
    leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    onReady: noop, onUnavailable: noop, onGoal: noop, onReplayAvailable: noop, onReplayEnd: noop,
  }
  const visitor: MatchKit = { kit: 'sleeves', kitPrimary: '#a82d19', kitSecondary: '#bdaf6a', shorts: '#20b59a', socks: '#42816b' }
  const host: MatchKit = { kit: 'plain', kitPrimary: '#10b981', kitSecondary: '#10b981', shorts: '#111111', socks: '#321a4f' }
  const view = render(<MatchPitch3D {...props} kits={[visitor, host]} formationId="4-3-3" style="balanced" />)
  act(() => nextFrame(100))
  const scene = renderers[0].render.mock.calls.at(-1)![0]
  const players = scene.children.filter(object => object.type === 'Group' && object.children.length === 4)
  const paints = (playerIndex: number) => {
    const colors = new Set<string>()
    players[playerIndex].traverse(object => {
      if (object instanceof Mesh && object.material instanceof MeshStandardMaterial) {
        colors.add(`#${object.material.color.getHexString()}`)
      }
    })
    return colors
  }
  expect(paints(0).has(host.kitPrimary)).toBe(false)
  for (const color of [host.kitPrimary, host.shorts, host.socks]) expect(paints(1).has(color)).toBe(true)
  for (const color of [visitor.kitPrimary, visitor.kitSecondary, visitor.shorts, visitor.socks]) {
    expect(paints(12).has(color)).toBe(true)
  }
  const changedVisitor: MatchKit = { ...visitor, kit: 'halves', kitPrimary: '#ff8ac2' }
  view.rerender(<MatchPitch3D {...props} kits={[changedVisitor, host]} formationId="4-4-2" style="offensive" />)
  act(() => nextFrame(116))
  expect(paints(12).has(changedVisitor.kitPrimary)).toBe(true)
  expect(paints(12).has(visitor.kitPrimary)).toBe(false)
  const shirtMaps: Texture[] = []
  players[12].traverse(object => {
    if (object instanceof Mesh && object.material instanceof MeshStandardMaterial && object.material.map) {
      shirtMaps.push(object.material.map)
    }
  })
  expect(shirtMaps).toHaveLength(1)
  const disposeShirtPattern = vi.spyOn(shirtMaps[0], 'dispose')
  expect(renderers).toHaveLength(1)
  expect(renderers[0].dispose).not.toHaveBeenCalled()
  const renderer = renderers[0]
  view.unmount()
  expect(disposeShirtPattern).toHaveBeenCalledOnce()
  expect(renderer.dispose).toHaveBeenCalledOnce()
  expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
})
