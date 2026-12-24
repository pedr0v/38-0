// @vitest-environment jsdom
//
// The match can have an ordinary goal between the call of a penalty and its kick. The scene leaves the
// spot, plays the goal and comes back for the kick, which is still the penalty the player saw called.
import './dom-setup'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLang } from '../src/i18n'
import { createBallPhysics, FIXED_DT } from '../src/match3d/physics'
import { createSim3DState, stepSim3D, type Sim3DGoal, type Sim3DPenalty } from '../src/match3d/sim3d'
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

type Team = 'user' | 'opp'
type Result = 'scored' | 'missed'

const PRESENTATION_LIMIT_S = 30
const SPOT_X = PITCH_LENGTH_M / 2 - 11
const rival = (team: Team): Team => team === 'user' ? 'opp' : 'user'

function penalty(kind: 'call' | 'missed', minute: number, team: Team): Sim3DPenalty {
  return {
    incident: { minute, icon: kind === 'call' ? '⚪' : '🧤', text: '', team, penalty: kind, taker: 'Striker' },
    index: kind === 'call' ? 0 : 1, kind, team, takerName: 'Striker', ready: true,
  }
}
function ordinaryGoal(minute: number, team: Team): Sim3DGoal {
  return { event: { minute, team, scorer: 'Scorer' }, index: 0, ready: true }
}
function penaltyGoal(minute: number, team: Team): Sim3DGoal {
  return { event: { minute, team, scorer: 'Striker', penalty: true }, index: 1, ready: true }
}

function openPlay(seed: number) {
  const sim = createSim3DState(seed % 2 === 0, seed)
  for (let t = 0; t < 2 + seed % 25; t += FIXED_DT) stepSim3D(sim, 20, 90, null)
  return sim
}

function until(done: () => boolean, step: () => void) {
  let t = 0
  for (; t < PRESENTATION_LIMIT_S && !done(); t += FIXED_DT) step()
  expect(done()).toBe(true)
  return t
}

function playMoments(seed: number, team: Team, scorer: Team, result: Result) {
  const sim = openPlay(seed)
  let notices = 0
  let kicks = 0
  let struckFrom = 0
  let finished: Sim3DPenalty['kind'] | null = null
  let scored: Sim3DGoal | undefined
  const step = (goal: Sim3DGoal | null, moment: Sim3DPenalty | null) => {
    const { action, activeFoul } = sim
    const wasShown = activeFoul?.cardShown
    const ballX = sim.ball.x
    scored = stepSim3D(sim, 30, 90, goal, FIXED_DT, null, undefined, moment, (done) => { finished = done.kind })
    if (sim.activeFoul?.isPenalty && sim.activeFoul.cardShown && !(wasShown && activeFoul === sim.activeFoul)) notices += 1
    if (action === 'penalty' && sim.action === 'shot') {
      kicks += 1
      struckFrom = Math.abs(ballX)
    }
  }
  const call = penalty('call', 30, team)
  until(() => finished === 'call', () => step(null, call))
  const between = ordinaryGoal(31, scorer)
  until(() => scored?.event === between.event, () => step(between, null))
  const freeKickLabel = sim.isFreeKickGoal
  if (result === 'missed') {
    const missed = penalty('missed', 31, team)
    until(() => finished === 'missed', () => step(null, missed))
  } else {
    const goal = penaltyGoal(31, team)
    until(() => scored?.event === goal.event, () => step(goal, null))
  }
  expect(sim.owedPenaltyMinute).toEqual({ left: null, right: null })
  return { notices, freeKickLabel, kicks, struckFrom: Math.round(struckFrom * 10) / 10 }
}

describe.each(['user', 'opp'] as const)('a goal between the call and the kick of a penalty of the %s side', (team) => {
  describe.each([
    { by: 'the same side', scorer: team },
    { by: 'the other side', scorer: rival(team) },
  ])('scored by $by', ({ scorer }) => {
    it.each(['scored', 'missed'] as const)('is an ordinary goal, and the penalty is announced once and still %s from the spot', (result) => {
      for (let seed = 1; seed <= 24; seed += 1) {
        expect({ seed, ...playMoments(seed, team, scorer, result) })
          .toEqual({ seed, notices: 1, freeKickLabel: false, kicks: 1, struckFrom: Math.round(SPOT_X * 10) / 10 })
      }
    })
  })
})

it('announces the penalties of both sides once each when one is taken before the other', () => {
  for (let seed = 1; seed <= 24; seed += 1) {
    const sim = openPlay(seed)
    const announced: string[] = []
    let shownFoul: typeof sim.activeFoul = null
    const play = (goal: Sim3DGoal | null, moment: Sim3DPenalty | null) => {
      let done = false
      until(() => done, () => {
        if (stepSim3D(sim, 30, 90, goal, FIXED_DT, null, undefined, moment, () => { done = true })) done = true
        if (sim.activeFoul?.isPenalty && sim.activeFoul.cardShown && sim.activeFoul !== shownFoul) {
          shownFoul = sim.activeFoul
          announced.push(shownFoul.key)
        }
      })
    }
    play(null, penalty('call', 30, 'user'))
    play(null, { ...penalty('call', 30, 'opp'), index: 1 })
    play({ ...penaltyGoal(31, 'opp'), index: 2 }, null)
    play(null, { ...penalty('missed', 31, 'user'), index: 3 })
    expect({ seed, announced }).toEqual({ seed, announced: ['pen:30:0', 'pen:30:1'] })
  }
})

it('takes from the spot a penalty whose goal comes up with a cross already in the air', () => {
  let crosses = 0
  for (let seed = 1; seed <= 60; seed += 1) {
    const sim = openPlay(seed)
    for (let t = 0; t < 60 && !sim.pendingHeader; t += FIXED_DT) stepSim3D(sim, 30, 90, null)
    if (!sim.pendingHeader) continue
    crosses += 1
    const goal = penaltyGoal(31, (sim.possession === 'left') === sim.home ? 'user' : 'opp')
    let scored: Sim3DGoal | undefined
    let kicked = false
    until(() => Boolean(scored), () => {
      const { action } = sim
      scored = stepSim3D(sim, 30, 90, goal)
      if (action === 'penalty' && sim.action === 'shot') kicked = true
    })
    expect({ seed, kicked }).toEqual({ seed, kicked: true })
  }
  expect(crosses).toBeGreaterThan(5)
})

describe('a free kick staged for a goal', () => {
  // Plays a goal from open play and says whether the scene staged a free kick for it.
  function isStaged(sim: ReturnType<typeof createSim3DState>, minute: number) {
    const goal = ordinaryGoal(minute, 'user')
    let scored: Sim3DGoal | undefined
    until(() => scored?.event === goal.event, () => { scored = stepSim3D(sim, minute, 90, goal) })
    return sim.isFreeKickGoal
  }

  it('is still announced as one when no penalty is waiting for its kick', () => {
    let staged = 0
    for (let seed = 1; seed <= 60; seed += 1) if (isStaged(openPlay(seed), 31)) staged += 1
    expect(staged).toBeGreaterThan(5)
  })

  it('is not announced as one from a free kick in range while a penalty waits for its kick', () => {
    for (const { owed, freeKickLabel } of [{ owed: null, freeKickLabel: true }, { owed: 30, freeKickLabel: false }]) {
      const sim = createSim3DState(true, 88)
      Object.assign(sim, {
        action: 'free-kick', ballState: 'carried', possession: 'left', carrierIndex: 9, holdTimer: 0,
        ball: createBallPhysics(26, 4), owedPenaltyMinute: { left: null, right: owed },
      })
      Object.assign(sim.players[9], { x: 25.3, z: 4 })
      expect(isStaged(sim, 31)).toBe(freeKickLabel)
    }
  })

  it('is still announced as one long after a call whose result the scene never got', () => {
    let staged = 0
    for (let seed = 1; seed <= 60; seed += 1) {
      const sim = openPlay(seed)
      let called = false
      until(() => called, () => { stepSim3D(sim, 30, 90, null, FIXED_DT, null, undefined, penalty('call', 30, 'opp'), () => { called = true }) })
      if (isStaged(sim, 60)) staged += 1
    }
    expect(staged).toBeGreaterThan(5)
  })

  it('is still announced as one once the penalty was taken, in the same minute', () => {
    let staged = 0
    for (let seed = 1; seed <= 60; seed += 1) {
      const sim = openPlay(seed)
      for (const moment of [penalty('call', 30, 'opp'), penalty('missed', 31, 'opp')]) {
        let done = false
        until(() => done, () => { stepSim3D(sim, 30, 90, null, FIXED_DT, null, undefined, moment, () => { done = true }) })
      }
      if (isStaged(sim, 31)) staged += 1
    }
    expect(staged).toBeGreaterThan(5)
  })
})

describe('on the screen', () => {
  beforeEach(() => {
    setLang('en')
    vi.stubGlobal('Path2D', class {})
    const noop = () => {}
    const gradient = { addColorStop: noop }
    const context = new Proxy({}, { get: (_target, key) => key === 'measureText' ? () => ({ width: 100 }) : String(key).includes('Gradient') ? () => gradient : noop })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  function playFrames(onFrame: () => void) {
    let nextFrame: FrameRequestCallback = () => {}
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { nextFrame = callback; return 1 })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    return (done: () => boolean) => {
      for (let t = 0; t < PRESENTATION_LIMIT_S && !done(); t += 1 / 30) {
        act(() => nextFrame(now += 1000 / 30))
        onFrame()
      }
      expect(done()).toBe(true)
    }
  }

  // The attack that ends in the goal, of the opponent, passes where the scene would stage a free kick.
  const screenScenes: { seed: number, team: Team }[] = [
    { seed: 7, team: 'user' }, { seed: 35, team: 'opp' }, { seed: 45, team: 'opp' }, { seed: 58, team: 'opp' },
  ]

  // At 45′ the second half kicks off between the goal and the kick, in a scene of its own.
  describe.each([
    { broadcast: 'solo', room: false },
    { broadcast: 'room', room: true },
  ])('of a $broadcast match', ({ room }) => {
    it.each([
      { result: 'scored', called: 30 }, { result: 'missed', called: 30 },
      { result: 'scored', called: 45 }, { result: 'missed', called: 45 },
    ] as const)('a penalty called at $called′ and $result after a goal is announced once', ({ result, called }) => {
      for (const { seed, team } of screenScenes) {
        const shown: string[] = []
        let onView = ''
        const play = playFrames(() => {
          const text = document.querySelector('.match-pitch-3d-goal, .match-pitch-3d-card')?.textContent ?? ''
          if (text && text !== onView) shown.push(text.replace(/^\S+ /, '').trim())
          onView = text
        })
        const noop = () => {}
        const onPenalty = vi.fn()
        const onGoal = vi.fn()
        const onSecondHalfKickoff = vi.fn()
        const props = {
          matchEnd: 90, home: true, syncLiveMoments: room, seed,
          leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
          onReady: noop, onUnavailable: noop, onReplayAvailable: noop, onReplayEnd: noop,
          onGoal, onPenalty, onSecondHalfKickoff,
        }
        const call = penalty('call', called, team)
        const between = ordinaryGoal(called, 'opp')
        const missed = result === 'missed' ? penalty('missed', called + 1, team) : null
        const last = result === 'scored' ? penaltyGoal(called + 1, team) : null
        const view = render(<MatchPitch3D {...props} clock={called} nextGoal={null} nextPenalty={call} />)
        play(() => onPenalty.mock.calls.length === 1)
        view.rerender(<MatchPitch3D {...props} clock={called} nextGoal={between} nextPenalty={null} />)
        play(() => onGoal.mock.calls.length === 1)
        view.rerender(<MatchPitch3D {...props} clock={called + 1} secondHalf={called === 45} nextGoal={last} nextPenalty={missed} />)
        play(() => onGoal.mock.calls.length + onPenalty.mock.calls.length === 3)
        play(() => !last || onView.includes('Striker'))
        expect({ seed, shown }).toEqual({ seed, shown: [
          'PENALTY! Foul in the box · Striker',
          `GOAL! Scorer (${called}′)`,
          ...(last ? [`GOAL! Striker (${called + 1}′)`] : []),
        ] })
        expect(onSecondHalfKickoff).toHaveBeenCalledTimes(called === 45 ? 1 : 0)
        cleanup()
        vi.mocked(window.requestAnimationFrame).mockRestore()
        vi.mocked(window.cancelAnimationFrame).mockRestore()
        vi.mocked(performance.now).mockRestore()
      }
    }, 30_000)
  })
})
