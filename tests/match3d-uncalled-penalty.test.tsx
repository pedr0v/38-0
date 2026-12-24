// @vitest-environment jsdom
//
// A missed penalty whose call this 3D scene never staged: the scene entered between the two moments
// (a tab that came back, radio switched to 3D), or half-time kicked off between them. The broadcast
// waits 30 s for a moment and then leaves 3D, so the scene has to act the miss out by itself.
import './dom-setup'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FIXED_DT } from '../src/match3d/physics'
import { createSim3DState, stepSim3D, type Sim3DPenalty } from '../src/match3d/sim3d'
import { PITCH_LENGTH_M } from '../src/match3d/support'

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    domElement = document.createElement('canvas')
    shadowMap = { enabled: false, type: 0 }
    dispose() {}
    forceContextLoss() {}
    setPixelRatio() {}
    setSize() {}
    setClearColor() {}
    getContext() { return null }
    render() {}
  },
}))
// Every frame of a moment is painted at once: the scene goes on with the next one.
vi.mock('../src/components/afterBroadcastFrame', () => ({
  afterBroadcastFrame: (_element: unknown, _identifier: string, onSettled: (presented: boolean) => void) => {
    onSettled(true)
    return () => {}
  },
}))
import { MatchPitch3D } from '../src/components/MatchPitch3D'

const PRESENTATION_LIMIT_S = 30

function penalty(kind: 'call' | 'missed', minute: number, team: 'user' | 'opp'): Sim3DPenalty {
  return {
    incident: { minute, icon: kind === 'call' ? '⚪' : '🧤', text: '', team, penalty: kind, taker: 'Striker' },
    index: 0, kind, team, takerName: 'Striker', ready: true,
  }
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe.each(['user', 'opp'] as const)('a missed penalty of the %s side the scene never saw called', (team) => {
  it.each([
    { scene: 'that just entered', warmUpS: 0, minute: 36 },
    { scene: 'already in open play', warmUpS: 7, minute: 36 },
    { scene: 'that just kicked off the second half', warmUpS: 0, minute: 46 },
    { scene: 'whose ball stays out of the box too long', warmUpS: 20, minute: 46 },
  ])('is taken before the broadcast gives up on a scene $scene', ({ warmUpS, minute }) => {
    let straightToTheSpot = 0
    for (let seed = 1; seed <= 60; seed += 1) {
      const home = seed % 2 === 0
      const sim = createSim3DState(home, seed, undefined, undefined, minute === 46 ? 'right' : 'left')
      for (let t = 0; t < warmUpS; t += FIXED_DT) stepSim3D(sim, minute - 1, 90, null)
      const missed = penalty('missed', minute, team)
      const fired: Sim3DPenalty[] = []
      let foulInBox = false
      let struckFrom = 0
      let largestStep = 0
      let waited = 0
      for (; waited < PRESENTATION_LIMIT_S && !fired.length; waited += FIXED_DT) {
        const before = sim.players.map(({ x, z }) => ({ x, z }))
        const goal = stepSim3D(sim, minute, 90, null, FIXED_DT, null, undefined, missed, (done) => fired.push(done))
        expect(goal).toBeUndefined()
        if (sim.activeFoul?.isPenalty) {
          foulInBox = true
          expect(Math.abs(sim.activeFoul.x)).toBeGreaterThan(PITCH_LENGTH_M / 2 - 16.5)
        }
        if (sim.action === 'penalty') {
          struckFrom = sim.ball.x
          expect(sim.penaltyTakerName).toBe('Striker')
        }
        sim.players.forEach(({ x, z }, i) => { largestStep = Math.max(largestStep, Math.hypot(x - before[i].x, z - before[i].z)) })
      }
      expect({ seed, fired }).toEqual({ seed, fired: [missed] })
      expect(Math.abs(struckFrom - ((team === 'user') === home ? 1 : -1) * (PITCH_LENGTH_M / 2 - 11))).toBeLessThan(0.1)
      expect(sim.action).toBe('save')
      expect(largestStep).toBeLessThan(0.45)
      if (!foulInBox) straightToTheSpot += 1
    }
    // Skipping the foul is the last resort, not the way it is played.
    expect(straightToTheSpot).toBeLessThanOrEqual(6)
  })
})

it.each([2, 24, 38, 42, 54, 56])('a missed penalty whose attack takes 15 s to reach the box goes straight to the spot (seed %s)', (seed) => {
  const sim = createSim3DState(true, seed)
  for (let t = 0; t < 20; t += FIXED_DT) stepSim3D(sim, 35, 90, null)
  const missed = penalty('missed', 36, 'opp')
  let waited = 0
  for (; waited < PRESENTATION_LIMIT_S && sim.action !== 'penalty'; waited += FIXED_DT) {
    stepSim3D(sim, 36, 90, null, FIXED_DT, null, undefined, missed)
    expect(sim.activeFoul?.isPenalty).not.toBe(true)
  }
  expect(waited).toBeGreaterThan(14.9)
  // A pass on its way at that moment is let through first.
  expect(waited).toBeLessThan(17)
})

describe('a penalty called at 45′ and missed at 46′ in a room', () => {
  function playFrames() {
    vi.stubGlobal('Path2D', class {})
    const noop = () => {}
    const gradient = { addColorStop: noop }
    const context = new Proxy({}, { get: (_target, key) => key === 'measureText' ? () => ({ width: 100 }) : String(key).includes('Gradient') ? () => gradient : noop })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
    let nextFrame: FrameRequestCallback = noop
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { nextFrame = callback; return 1 })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(noop)
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    return (seconds: number, until: () => boolean) => {
      for (let t = 0; t < seconds && !until(); t += 1 / 30) act(() => nextFrame(now += 1000 / 30))
    }
  }

  it.each(['user', 'opp'] as const)('is taken from the foul already on view, and then the second half kicks off (%s)', (team) => {
    const play = playFrames()
    const noop = () => {}
    const onPenalty = vi.fn()
    const onSecondHalfKickoff = vi.fn()
    const props = {
      nextGoal: null, matchEnd: 90, home: true, syncLiveMoments: true, seed: 7,
      leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
      onReady: noop, onUnavailable: noop, onGoal: noop, onReplayAvailable: noop, onReplayEnd: noop,
      onPenalty, onSecondHalfKickoff,
    }
    const call = penalty('call', 45, team)
    const missed = penalty('missed', 46, team)
    const view = render(<MatchPitch3D {...props} clock={45} nextPenalty={call} />)
    play(PRESENTATION_LIMIT_S, () => onPenalty.mock.calls.length > 0)
    expect(onPenalty.mock.calls.map(([done]) => done)).toEqual([call])

    // The stoppage of the foul is still on view when the clock of the room reaches 46′.
    view.rerender(<MatchPitch3D {...props} clock={46} secondHalf nextPenalty={missed} />)
    play(8, () => onPenalty.mock.calls.length > 1)
    expect(onPenalty.mock.calls.map(([done]) => done)).toEqual([call, missed])
    expect(onSecondHalfKickoff).not.toHaveBeenCalled()

    view.rerender(<MatchPitch3D {...props} clock={47} secondHalf nextPenalty={null} />)
    play(5, () => onSecondHalfKickoff.mock.calls.length > 0)
    expect(onSecondHalfKickoff).toHaveBeenCalledOnce()
    expect(onPenalty).toHaveBeenCalledTimes(2)
  })
})
