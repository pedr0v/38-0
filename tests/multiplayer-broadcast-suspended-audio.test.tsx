// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, type ComponentProps } from 'react'
import type { MatchPitchViewer } from '../src/components/MatchPitchViewer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { setLang } from '../src/i18n'
import { broadcastProps, fixture } from './fixtures/multiplayer-3d/fixture'

vi.mock('../src/match3d/flag', () => ({ match3dEnabled: () => true }))
vi.mock('../src/match3d/support', () => ({ isWebGLAvailable: () => true }))
vi.mock('../src/components/MatchPitchViewer', () => ({
  MatchPitchViewer({ onStatusChange, matchKey }: ComponentProps<typeof MatchPitchViewer>) {
    useEffect(() => {
      onStatusChange?.({ matchKey, replaying: false })
      return () => onStatusChange?.(null)
    }, [matchKey, onStatusChange])
    return <canvas aria-label="Fixture pitch" />
  },
}))

const param = () => ({
  value: 0,
  setValueAtTime() {},
  linearRampToValueAtTime() {},
  exponentialRampToValueAtTime() {},
})

// Drive the real sound generators against a Web Audio clock that freezes during suspension.
// Source scheduling is captured even while the destination is suspended.
class ControlledAudioContext {
  state = 'running'
  sampleRate = 8000
  destination = {}
  starts: Array<{ type: string; at: number }> = []
  disconnects = 0
  private audioTime = 0
  private startWall = 0

  get currentTime() {
    return this.audioTime + (this.state === 'running' ? (performance.now() - this.startWall) / 1000 : 0)
  }
  suspend() {
    this.audioTime = this.currentTime
    this.state = 'suspended'
  }
  resume() {
    // A browser denied audio can leave this promise pending until playback is allowed.
    return this.state === 'running' ? Promise.resolve() : new Promise<void>(() => {})
  }
  allowPlayback() {
    this.startWall = performance.now()
    this.state = 'running'
  }
  reset() {
    this.starts = []
    this.audioTime = 0
    this.disconnects = 0
    this.allowPlayback()
  }
  createGain() {
    return { gain: param(), connect() {}, disconnect: () => { this.disconnects++ } }
  }
  createOscillator() {
    const starts = this.starts
    return { type: 'sine', frequency: param(), connect() {}, stop() {}, start(at: number) {
      if (this.type === 'square') starts.push({ type: 'whistle', at })
    } }
  }
  createBuffer(_channels: number, length: number) {
    return { getChannelData: () => new Float32Array(length) }
  }
  createBufferSource() {
    return { buffer: null, connect() {}, start: (at: number) => this.starts.push({ type: 'crowd', at }) }
  }
  createBiquadFilter() { return { type: '', frequency: param(), Q: param(), connect() {} } }
}

const audio = new ControlledAudioContext()
beforeEach(() => {
  localStorage.clear()
  setLang('en')
  vi.stubGlobal('AudioContext', function () { return audio })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const match = {
  ...fixture, duration: 90, penaltyHomeGoals: null, penaltyAwayGoals: null, shootout: [],
  events: [
    { minute: 24, team: 'home' as const, scorer: 'Alex' },
    { minute: 25, team: 'away' as const, scorer: 'Sam' },
  ],
}
const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const frame = () => act(() => vi.advanceTimersToNextFrame())
const paint = () => { frame(); frame() }

async function reachTimeout(present?: () => void, report?: (state: string | null) => void) {
  const onPresentation = vi.fn((_id: string, state: string | null) => report?.(state))
  const at = (clock: number) => <MultiplayerBroadcast {...broadcastProps} fixture={match} duration={90}
    clock={clock} clockLabel={`${clock}′`} score={clock === 20 ? { home: 0, away: 0 } : { home: 1, away: 1 }}
    final={clock === 90} playSounds onPresentation={onPresentation} />
  const view = render(at(20))
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await act(async () => { await vi.dynamicImportSettled() })
  expect(screen.getByLabelText('Fixture pitch')).toBeTruthy()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  audio.reset()
  view.rerender(at(90))
  tick(30_000)
  expect(screen.getByText('3D unavailable. Continuing on radio.')).toBeTruthy()
  expect(screen.getByText('1 × 1')).toBeTruthy()
  expect(screen.getByText(/Alex/)).toBeTruthy()
  expect(screen.queryByText(/Sam/)).toBeNull()
  expect(audio.starts).toEqual([])
  if (present) {
    paint()
    expect(audio.starts).toEqual([])
    present()
  } else {
    frame()
    expect(audio.starts).toEqual([])
    frame()
  }
  expect(audio.starts.map(cue => cue.type)).toEqual(['crowd'])
  return onPresentation
}

it('waits for Element Timing from the current Radio cue line', async () => {
  let present: ((identifier: string) => void) | undefined
  vi.stubGlobal('PerformanceObserver', class {
    static supportedEntryTypes = ['element']
    constructor(callback: (list: { getEntries: () => { identifier: string }[] }) => void) {
      present = identifier => callback({ getEntries: () => [{ identifier }] })
    }
    observe() {}
    disconnect() {}
  })
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 10, 10))
  try {
    await reachTimeout(() => {
      const marker = screen.getByText(/Alex/).getAttribute('elementtiming')
      expect(marker).toBeTruthy()
      act(() => { present?.('unrelated-frame') })
      expect(audio.starts).toHaveLength(0)
      act(() => { present?.(marker!) })
    })
  } finally {
    bounds.mockRestore()
  }
})

it('serializes the catch-up on the audio clock and holds through a suspended final whistle', async () => {
  const presentation = await reachTimeout()
  const first = audio.starts[0].at
  tick(200)
  audio.suspend()
  tick(2000)
  expect(audio.starts.map(cue => cue.type)).toEqual(['crowd'])
  expect(presentation).toHaveBeenLastCalledWith(match.id, 'held')

  audio.allowPlayback()
  tick(899)
  expect(audio.starts.map(cue => cue.type)).toEqual(['crowd'])
  tick(100)
  expect(screen.getByText(/Sam/)).toBeTruthy()
  expect(audio.starts).toHaveLength(1)
  paint()
  expect(audio.starts.map(cue => cue.type)).toEqual(['crowd', 'crowd'])
  expect(audio.starts[1].at).toBeGreaterThanOrEqual(first + 1.1 - 0.000001)
  tick(1601)
  expect(screen.getByText('Final whistle')).toBeTruthy()
  expect(audio.starts).toHaveLength(2)
  paint()
  expect(audio.starts.map(cue => cue.type)).toEqual(['crowd', 'crowd', 'whistle', 'whistle', 'whistle'])
  expect(audio.starts[2].at).toBeGreaterThanOrEqual(audio.starts[1].at + 1.6 - 0.000001)
  expect(audio.starts[3].at - audio.starts[2].at).toBeCloseTo(0.3)
  expect(audio.starts[4].at - audio.starts[2].at).toBeCloseTo(0.6)

  audio.suspend()
  tick(2000)
  expect(presentation).toHaveBeenLastCalledWith(match.id, 'held')
  audio.allowPlayback()
  tick(1400)
  expect(presentation).toHaveBeenLastCalledWith(match.id, 'ended')
  expect(audio.starts).toHaveLength(5)
})

it('holds a queued round through a long hidden audio suspension and finishes the unheard cues in order', async () => {
  let nextRoundWaiting = false
  const startNextRound = vi.fn()
  const presentation = await reachTimeout(undefined, state => {
    if (nextRoundWaiting && state === 'ended') startNextRound()
  })
  tick(200)
  const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  try {
    fireEvent(document, new Event('visibilitychange'))
    audio.suspend()
    nextRoundWaiting = true
    tick(10_000)
    expect(presentation).toHaveBeenLastCalledWith(match.id, 'held')
    expect(startNextRound).not.toHaveBeenCalled()
    expect(audio.starts.map(cue => cue.type)).toEqual(['crowd'])
    expect(audio.disconnects).toBe(0)
    expect(screen.getByText('1 × 1')).toBeTruthy()

    visibility.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    audio.allowPlayback()
    tick(1401)
    expect(screen.getByText(/Sam/)).toBeTruthy()
    paint()
    tick(1601)
    expect(screen.getByText('Final whistle')).toBeTruthy()
    paint()
    expect(audio.starts.map(cue => cue.type)).toEqual(['crowd', 'crowd', 'whistle', 'whistle', 'whistle'])
    expect(audio.starts[3].at - audio.starts[2].at).toBeCloseTo(0.3)
    expect(audio.starts[4].at - audio.starts[2].at).toBeCloseTo(0.6)
    expect(startNextRound).not.toHaveBeenCalled()
    tick(1800)
    expect(presentation).toHaveBeenLastCalledWith(match.id, 'ended')
    expect(startNextRound).toHaveBeenCalledTimes(1)
  } finally {
    visibility.mockRestore()
  }
})

it.each(['first cue', 'final whistle'])('releases the round when visible audio cannot resume during the %s', async stalled => {
  const presentation = await reachTimeout()
  if (stalled === 'final whistle') {
    tick(1200)
    paint()
    tick(1700)
    paint()
    expect(audio.starts.map(cue => cue.type)).toEqual(['crowd', 'crowd', 'whistle', 'whistle', 'whistle'])
  }
  tick(200)
  audio.suspend()
  const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const resume = vi.spyOn(audio, 'resume')
  const starts = audio.starts.length
  try {
    fireEvent(document, new Event('visibilitychange'))
    tick(10_000)
    expect(presentation).toHaveBeenLastCalledWith(match.id, 'held')
    expect(audio.disconnects).toBe(stalled === 'final whistle' ? 2 : 0)
    expect(resume).not.toHaveBeenCalled()

    visibility.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    tick(1000)
    expect(presentation).toHaveBeenLastCalledWith(match.id, 'held')
    tick(5500)
    tick(1800)
    expect(presentation).toHaveBeenLastCalledWith(match.id, 'ended')
    expect(resume).toHaveBeenCalled()
    expect(audio.starts).toHaveLength(starts)
    expect(audio.disconnects).toBe(stalled === 'final whistle' ? 3 : 1)
    expect(screen.getByText(/Sam/)).toBeTruthy()
  } finally {
    visibility.mockRestore()
    resume.mockRestore()
  }
})
