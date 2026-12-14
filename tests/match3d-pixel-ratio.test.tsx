// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cappedPixelRatio, MAX_PIXEL_RATIO } from '../src/match3d/pixelRatio'
import { setLang } from '../src/i18n'
import { FORMATIONS } from '../src/engine/formations'

// One renderer stub serves both scenes: the Manager scene hands in its own canvas, the match scene
// appends the renderer's domElement.
const renderers = vi.hoisted(() => [] as { domElement: HTMLCanvasElement; ratios: number[] }[])
vi.mock('three', async (original) => {
  const three = await original<typeof import('three')>()
  return { ...three, WebGLRenderer: class {
    domElement: HTMLCanvasElement
    ratios: number[] = []
    shadowMap = { enabled: false, type: 0 }
    constructor({ canvas }: { canvas?: HTMLCanvasElement } = {}) {
      this.domElement = canvas ?? document.createElement('canvas')
      renderers.push(this)
    }
    setPixelRatio(ratio: number) { this.ratios.push(ratio) }
    setSize() {}
    setClearColor() {}
    render() {}
    dispose() {}
    forceContextLoss() {}
  } }
})
vi.mock('../src/analytics', () => ({ trackPosthogEvent: () => {} }))
import { ManagerMatchPitch } from '../src/components/ManagerMatchPitch'
import { MatchPitchMode } from '../src/components/LazyMatchPitchViewer'
import { MatchPitch3D } from '../src/components/MatchPitch3D'

const devicePixelRatio = window.devicePixelRatio
const setDevicePixelRatio = (value: number) => Object.defineProperty(window, 'devicePixelRatio', { value, configurable: true })

beforeEach(() => setLang('en'))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  setDevicePixelRatio(devicePixelRatio)
  renderers.length = 0
})

function stubCanvas2d() {
  vi.stubGlobal('Path2D', class {})
  const noop = () => {}
  const gradient = { addColorStop: noop }
  const context = new Proxy({}, { get: (_target, key) => key === 'measureText' ? () => ({ width: 100 }) : String(key).includes('Gradient') ? () => gradient : noop })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
}

const formation = FORMATIONS.find((entry) => entry.id === '4-3-3')!
const managerProps = {
  clock: 10, paused: false, home: true, formation, style: 'balanced' as const,
  lineup: formation.slots.map((_, index) => index), events: [], incidents: [],
  userName: 'Fixture XI', opponentName: 'Away XI',
}

async function renderManager() {
  vi.stubEnv('VITE_MATCH_3D', '1')
  const view = render(<main><p>Radio 10′</p><ManagerMatchPitch {...managerProps} /></main>)
  await act(async () => vi.dynamicImportSettled())
  return view
}

function renderMatch(onUnavailable = vi.fn()) {
  const noop = () => {}
  render(
    <MatchPitchMode mode="career">{(report) => (
      <MatchPitch3D nextGoal={null} clock={10} matchEnd={90} home paused leftName="Test FC" rightName="Opponent FC"
        leftGoals={0} rightGoals={0} onReady={noop} onReplayAvailable={noop} onReplayEnd={noop}
        onUnavailable={(reason) => { onUnavailable(reason); report(reason) }} />
    )}</MatchPitchMode>,
  )
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  return onUnavailable
}

it('caps the device pixel ratio at the shared limit and keeps low ratios as they are', () => {
  expect(MAX_PIXEL_RATIO).toBe(1.5)
  expect(cappedPixelRatio(3)).toBe(1.5)
  expect(cappedPixelRatio(2)).toBe(1.5)
  expect(cappedPixelRatio(1.25)).toBe(1.25)
  expect(cappedPixelRatio(1)).toBe(1)
  expect(cappedPixelRatio(0)).toBe(1)
  expect(cappedPixelRatio(Number.NaN)).toBe(1)
})

it('draws the Manager scene and the match scene at the same capped ratio on a 3x phone', async () => {
  stubCanvas2d()
  setDevicePixelRatio(3)
  await renderManager()
  renderMatch()
  expect(renderers).toHaveLength(2)
  expect(renderers.map((renderer) => renderer.ratios)).toEqual([[MAX_PIXEL_RATIO], [MAX_PIXEL_RATIO]])
})

it('drops the Manager scene on a lost WebGL context and leaves the radio running', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await renderManager()
  const canvas = document.querySelector('.manager-match-pitch canvas')!
  expect(canvas).toBe(renderers[0].domElement)
  act(() => { canvas.dispatchEvent(new Event('webglcontextlost')) })
  expect(document.querySelector('.manager-match-pitch')).toBeNull()
  expect(screen.getByText('Radio 10′')).toBeTruthy()
})

it('switches the match scene to radio on a lost WebGL context', () => {
  stubCanvas2d()
  const onUnavailable = renderMatch()
  const lost = new Event('webglcontextlost', { cancelable: true })
  act(() => { renderers[0].domElement.dispatchEvent(lost) })
  expect(lost.defaultPrevented).toBe(true)
  expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('context-lost')
  expect(screen.getByText('3D unavailable. Continuing on radio.')).toBeTruthy()
  expect(document.querySelector('canvas')).toBeNull()
})
