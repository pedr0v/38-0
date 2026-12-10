import { beforeEach, describe, expect, it, vi } from 'vitest'

// The crowd of a goal or a conceded goal is the sound the broadcast lines up with the frame that
// shows the play. Its envelope must be audible from its first milliseconds: an exponential ramp
// from silence stays under the threshold of hearing for most of its rise.

type Automation = { kind: string; value: number; time: number }

class FakeParam {
  value = 0
  events: Automation[] = []
  setValueAtTime(value: number, time: number) { this.events.push({ kind: 'set', value, time }) }
  linearRampToValueAtTime(value: number, time: number) { this.events.push({ kind: 'linear', value, time }) }
  exponentialRampToValueAtTime(value: number, time: number) { this.events.push({ kind: 'exp', value, time }) }
}

const gains: FakeParam[] = []

class FakeContext {
  state = 'running'
  currentTime = 10
  sampleRate = 8000
  destination = {}
  resume() { return Promise.resolve() }
  createGain() {
    const gain = new FakeParam()
    gains.push(gain)
    return { gain, connect: () => {} }
  }
  createOscillator() {
    return { type: '', frequency: new FakeParam(), connect: () => {}, start: () => {}, stop: () => {} }
  }
  createBuffer(_channels: number, length: number) {
    return { getChannelData: () => new Float32Array(length) }
  }
  createBufferSource() { return { buffer: null, connect: () => {}, start: () => {} } }
  createBiquadFilter() { return { type: '', frequency: new FakeParam(), Q: new FakeParam(), connect: () => {} } }
}

// The gain an automation list reaches at `time` (only what the crowd envelope uses).
function gainAt(events: Automation[], time: number): number {
  let value = 0
  let from = { value: 0, time: 0 }
  for (const event of events) {
    if (event.time <= time) {
      value = event.value
      from = event
      continue
    }
    const t = (time - from.time) / (event.time - from.time)
    if (event.kind === 'linear') return from.value + (event.value - from.value) * t
    if (event.kind === 'exp') return from.value * Math.pow(event.value / from.value, t)
    return value
  }
  return value
}

describe('crowd onset', () => {
  beforeEach(() => {
    vi.resetModules()
    gains.length = 0
    vi.stubGlobal('AudioContext', FakeContext)
  })

  it.each([
    ['playGoalRoar', 0.4],
    ['playConcededGroan', 0.22],
  ] as const)('%s is audible within 15 ms of its start', async (name, peak) => {
    const sound = await import('../src/engine/sound')
    sound[name]()
    const crowd = gains[0]
    const start = 10
    // At least -20 dB of the peak within 15 ms, and the peak itself is still reached.
    expect(gainAt(crowd.events, start + 0.015)).toBeGreaterThanOrEqual(peak * 0.1)
    expect(crowd.events.some(event => event.value === peak)).toBe(true)
  })
})
