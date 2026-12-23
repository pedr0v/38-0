// @vitest-environment jsdom
import './dom-setup'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Mesh, MeshStandardMaterial, type Scene, type Texture } from 'three'
import { setLang } from '../src/i18n'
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
vi.mock('react-dom', async (original) => {
  const dom = await original<typeof import('react-dom')>()
  return { ...dom, flushSync: vi.fn(dom.flushSync) }
})
import { MatchPitch3D } from '../src/components/MatchPitch3D'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); renderers.length = 0 })

function mockAnimationFrames() {
  vi.stubGlobal('Path2D', class {})
  const noop = () => {}
  const gradient = { addColorStop: noop }
  const context = new Proxy({}, { get: (_target, key) => key === 'measureText' ? () => ({ width: 100 }) : String(key).includes('Gradient') ? () => gradient : noop })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
  let nextFrame: FrameRequestCallback = noop
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { nextFrame = callback; return 1 })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(noop)
  return Object.assign((time: number) => act(() => nextFrame(time)), {
    /** Runs the frame alone, as the browser does right before it paints: only what React has committed by then is on screen. */
    beforePaint: (time: number) => nextFrame(time),
  })
}

it('updates the articulated kits and tactics on one renderer and releases its context on unmount', () => {
  const frame = mockAnimationFrames()
  const noop = () => {}
  const props = {
    nextGoal: null, clock: 0, matchEnd: 90, home: false, paused: true,
    leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    onReady: noop, onUnavailable: noop, onGoal: noop, onReplayAvailable: noop, onReplayEnd: noop,
  }
  const visitor: MatchKit = { kit: 'sleeves', kitPrimary: '#a82d19', kitSecondary: '#bdaf6a', shorts: '#20b59a', socks: '#42816b' }
  const host: MatchKit = { kit: 'plain', kitPrimary: '#10b981', kitSecondary: '#10b981', shorts: '#111111', socks: '#321a4f' }
  const view = render(<MatchPitch3D {...props} kits={[visitor, host]} formationId="4-3-3" style="balanced" />)
  frame(100)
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
  frame(116)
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


it('credits the event scorer in the live and replay goal HUD when the carrier is a different player', () => {
  setLang('en')
  const frame = mockAnimationFrames()
  const noop = () => {}
  const onGoal = vi.fn()
  const onReplayAvailable = vi.fn()
  const goal = { event: { minute: 12, team: 'user', scorer: 'Philipp Lahm' }, index: 0, ready: true } as const
  const props = {
    nextGoal: goal, clock: 12, matchEnd: 90, home: true, speed: 'fast' as const,
    leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    userPlayerNames: Array.from({ length: 11 }, () => 'Serhiy Rebrov'),
    onReady: noop, onUnavailable: noop, onGoal, onReplayAvailable, onReplayEnd: noop,
  }
  const view = render(<MatchPitch3D {...props} />)
  let time = performance.now()
  for (let i = 0; i < 200 && !onGoal.mock.calls.length; i++) frame(time += 32)
  expect(onGoal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: goal.event }))
  expect(onReplayAvailable).toHaveBeenLastCalledWith(12)
  const hud = () => view.container.querySelector('.match-pitch-3d-hud')
  const banner = () => view.container.querySelector('.match-pitch-3d-goal')
  expect(banner()?.textContent).toContain('GOAL! Philipp Lahm (12′)')
  const liveScorer = hud()?.querySelector('strong')?.textContent

  view.rerender(<MatchPitch3D {...props} nextGoal={null} leftGoals={1} isReplay />)
  frame(time += 32)
  expect(banner()).toBeNull()
  for (let i = 0; i < 100 && !banner(); i++) frame(time += 32)
  expect(banner()?.textContent).toContain('GOAL! Philipp Lahm (12′)')
  expect(hud()?.querySelector('strong')?.textContent).toBe('Philipp Lahm')
  expect(hud()?.textContent).toContain('GOAL!')
  expect(hud()?.querySelector('.match-pitch-hud-dot')?.classList.contains('is-left')).toBe(true)
  expect(liveScorer).toBe('Philipp Lahm')
  expect(onGoal).toHaveBeenCalledTimes(1)
})

it('names the players of the moment of the goal in its replay, and the current ones once it ends', () => {
  setLang('en')
  const frame = mockAnimationFrames()
  const noop = () => {}
  const onGoal = vi.fn()
  const onReplayEnd = vi.fn()
  const goal = { event: { minute: 12, team: 'user', scorer: 'Scorer' }, index: 0, ready: true } as const
  const names = (prefix: string) => Array.from({ length: 11 }, (_, slot) => `${prefix} ${slot}`)
  const props = {
    nextGoal: goal, clock: 12, matchEnd: 90, home: true, speed: 'fast' as const,
    leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0, formationId: '4-3-3',
    onReady: noop, onUnavailable: noop, onGoal, onReplayAvailable: noop, onReplayEnd,
  }
  const view = render(<MatchPitch3D {...props} userPlayerNames={names('Old')} />)
  const shown = () => view.container.querySelector('.match-pitch-3d-hud strong')?.textContent ?? ''
  let time = performance.now()
  for (let i = 0; i < 200 && !onGoal.mock.calls.length; i++) frame(time += 32)
  expect(onGoal).toHaveBeenCalledOnce()

  const after = { ...props, nextGoal: null, leftGoals: 1, formationId: '4-4-2', userPlayerNames: names('New') }
  const playUntilCurrentName = () => {
    const live = new Set<string>()
    for (let i = 0; i < 600 && !shown().startsWith('New '); i++) {
      frame(time += 32)
      live.add(shown())
    }
    expect(shown()).toMatch(/^New /)
    return [...live]
  }
  view.rerender(<MatchPitch3D {...after} />)
  playUntilCurrentName()
  view.rerender(<MatchPitch3D {...after} isReplay />)
  const replayed = new Set<string>()
  for (let i = 0; i < 200 && !onReplayEnd.mock.calls.length; i++) {
    frame(time += 32)
    replayed.add(shown())
  }
  expect(onReplayEnd).toHaveBeenCalled()
  expect([...replayed].some(name => name.startsWith('Old '))).toBe(true)
  expect([...replayed].filter(name => name.startsWith('New '))).toEqual([])

  view.rerender(<MatchPitch3D {...after} />)
  expect(playUntilCurrentName().filter(name => name.startsWith('Old '))).toEqual([])
  expect(renderers).toHaveLength(1)
})

it('keeps a slot that was empty at the goal without a name in its replay', () => {
  setLang('en')
  const frame = mockAnimationFrames()
  const noop = () => {}
  const onGoal = vi.fn()
  const onReplayEnd = vi.fn()
  const goal = { event: { minute: 12, team: 'user', scorer: 'Scorer' }, index: 0, ready: true } as const
  const props = {
    nextGoal: goal, clock: 12, matchEnd: 90, home: true, speed: 'fast' as const,
    leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    onReady: noop, onUnavailable: noop, onGoal, onReplayAvailable: noop, onReplayEnd,
  }
  const view = render(<MatchPitch3D {...props} userPlayerNames={Array.from({ length: 11 }, () => undefined)} />)
  let time = performance.now()
  for (let i = 0; i < 200 && !onGoal.mock.calls.length; i++) frame(time += 32)
  view.rerender(<MatchPitch3D {...props} nextGoal={null} leftGoals={1} isReplay userPlayerNames={Array.from({ length: 11 }, () => 'New')} />)
  const replayed = new Set<string>()
  for (let i = 0; i < 200 && !onReplayEnd.mock.calls.length; i++) {
    frame(time += 32)
    replayed.add(view.container.querySelector('.match-pitch-3d-hud strong')?.textContent ?? '')
  }
  expect([...replayed].some(name => name.startsWith('Test FC #'))).toBe(true)
  expect(replayed.has('New')).toBe(false)
})

it('switches the badge and the name in the same painted frame when a replay starts and when it ends', async () => {
  setLang('en')
  const frame = mockAnimationFrames()
  const noop = () => {}
  const onGoal = vi.fn()
  const onReplayEnd = vi.fn()
  const goal = { event: { minute: 12, team: 'user', scorer: 'Scorer' }, index: 0, ready: true } as const
  const names = (prefix: string) => Array.from({ length: 11 }, (_, slot) => `${prefix} ${slot}`)
  const props = {
    clock: 12, matchEnd: 90, home: true, speed: 'fast' as const,
    leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    onReady: noop, onUnavailable: noop, onGoal, onReplayAvailable: noop,
  }
  const endReplay = { current: noop }
  const replayEnded = () => { onReplayEnd(); endReplay.current() }
  function Broadcast({ scored }: { scored: boolean }) {
    const [replaying, setReplaying] = useState(false)
    endReplay.current = () => setReplaying(false)
    return <>
      <button onClick={() => setReplaying(true)}>Watch replay</button>
      <MatchPitch3D {...props} nextGoal={scored ? null : goal} userPlayerNames={names(scored ? 'New' : 'Old')}
        isReplay={replaying} paused={replaying} onReplayEnd={replayEnded} />
    </>
  }
  const view = render(<Broadcast scored={false} />)
  const onScreen = () => ({
    badge: view.container.querySelector('.match-pitch-3d-replay-badge')?.textContent === 'REPLAY',
    name: view.container.querySelector('.match-pitch-3d-hud strong')?.textContent ?? '',
  })
  let time = performance.now()
  for (let i = 0; i < 200 && !onGoal.mock.calls.length; i++) frame(time += 32)
  view.rerender(<Broadcast scored />)
  for (let i = 0; i < 600 && !onScreen().name.startsWith('New '); i++) frame(time += 32)
  expect(onScreen()).toEqual({ badge: false, name: expect.stringMatching(/^New /) })

  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  environment.IS_REACT_ACT_ENVIRONMENT = false
  try {
    vi.mocked(flushSync).mockClear()
    const settle = () => new Promise(resolve => setTimeout(resolve, 0))
    const paint = async () => {
      frame.beforePaint(time += 32)
      const painted = onScreen()
      await settle()
      return painted
    }
    view.container.querySelector('button')?.click()
    await settle()
    const painted = [await paint()]
    expect(painted[0]).toEqual({ badge: true, name: expect.stringMatching(/^Old /) })
    expect(flushSync).toHaveBeenCalledOnce()

    for (let i = 0; i < 200 && painted.at(-1)?.badge; i++) painted.push(await paint())
    expect(painted.filter(({ badge, name }) => badge && name.startsWith('New '))).toEqual([])
    expect(painted.at(-1)).toEqual({ badge: false, name: expect.stringMatching(/^New /) })
    for (let i = 0; i < 20; i++) await paint()
    expect(flushSync).toHaveBeenCalledTimes(2)
  } finally {
    environment.IS_REACT_ACT_ENVIRONMENT = true
  }
  expect(onReplayEnd).toHaveBeenCalledOnce()
  expect(onGoal).toHaveBeenCalledOnce()
  expect(renderers).toHaveLength(1)
})

it.each([
  { team: 'user', kind: 'scored', home: true },
  { team: 'user', kind: 'missed', home: false },
  { team: 'opp', kind: 'scored', home: false },
  { team: 'opp', kind: 'missed', home: true },
] as const)('names the taker of the event through a penalty ($team, $kind, home: $home) and its replay', ({ team, kind, home }) => {
  setLang('en')
  const frame = mockAnimationFrames()
  const noop = () => {}
  const onGoal = vi.fn()
  const onPenalty = vi.fn()
  const onReplayEnd = vi.fn()
  const names = Array.from({ length: 11 }, (_, slot) => `Player ${slot}`)
  const taker = team === 'user' ? names[6] : 'Rival striker'
  const penalty = (at: number, step: 'call' | 'missed') => ({
    incident: { minute: at, icon: '⚪', text: '', team, penalty: step, taker }, index: 0, kind: step, team, takerName: taker, ready: true,
  })
  const props = {
    clock: 12, matchEnd: 90, home, speed: 'fast' as const, userPlayerNames: names,
    leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    onReady: noop, onUnavailable: noop, onGoal, onPenalty, onReplayAvailable: noop, onReplayEnd,
  }
  const view = render(<MatchPitch3D {...props} nextGoal={null} nextPenalty={penalty(12, 'call')} />)
  const labels = { live: new Set<string>(), replay: new Set<string>() }
  const collect = (into: Set<string>) => {
    const [who, action] = [...view.container.querySelectorAll('.match-pitch-3d-hud strong, .match-pitch-3d-hud strong + span')].map(node => node.textContent)
    if (action === '· Penalty!' || action === '· Shot on goal' || view.container.querySelector('.is-penalty')) into.add(`${action} ${who}`)
  }
  let time = performance.now()
  const play = (until: { mock: { calls: unknown[] } }, into: Set<string>, limit = 600) => {
    const calls = until.mock.calls.length
    for (let i = 0; i < limit && until.mock.calls.length === calls; i++) {
      frame(time += 32)
      collect(into)
    }
    expect(until.mock.calls.length).toBeGreaterThan(calls)
  }
  play(onPenalty, new Set())
  const kick = [`· Penalty! ${taker}`, `· Shot on goal ${taker}`]
  if (kind === 'missed') {
    view.rerender(<MatchPitch3D {...props} clock={13} nextGoal={null} nextPenalty={penalty(13, 'missed')} />)
    play(onPenalty, labels.live)
    expect([...labels.live]).toEqual(kick)
    return
  }
  const goal = { event: { minute: 13, team, scorer: taker, penalty: true }, index: 0, ready: true } as const
  view.rerender(<MatchPitch3D {...props} clock={13} nextGoal={goal} />)
  play(onGoal, labels.live)
  expect([...labels.live]).toEqual(kick)
  view.rerender(<MatchPitch3D {...props} clock={13} nextGoal={null} isReplay />)
  play(onReplayEnd, labels.replay)
  expect([...labels.replay]).toEqual(kick)
})

it.each(['stoppage', 'spot'] as const)('acts out the next goal when a new list of events drops the penalty at the %s', (moment) => {
  setLang('en')
  const frame = mockAnimationFrames()
  const noop = () => {}
  const onGoal = vi.fn()
  const call = {
    incident: { minute: 12, icon: '⚪', text: '', team: 'user', penalty: 'call', taker: 'Striker' }, index: 0, kind: 'call', team: 'user', takerName: 'Striker', ready: true,
  } as const
  const kick = { minute: 13, team: 'user', scorer: 'Striker', penalty: true } as const
  const props = {
    clock: 11, matchEnd: 90, home: true, speed: 'fast' as const, leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    nextGoal: null, onReady: noop, onUnavailable: noop, onGoal, onReplayAvailable: noop, onReplayEnd: noop,
  }
  const view = render(<MatchPitch3D {...props} events={[kick]} nextPenalty={call} />)
  const shown = () => moment === 'spot'
    ? view.container.querySelector('.match-pitch-3d-hud')?.textContent?.includes('Penalty!')
    : view.container.querySelector('.is-penalty')
  let time = performance.now()
  for (let i = 0; i < 600 && !shown(); i++) frame(time += 32)
  expect(shown()).toBeTruthy()

  const next = { minute: 20, team: 'opp', scorer: 'Rival' } as const
  view.rerender(<MatchPitch3D {...props} events={[next]} nextGoal={{ event: next, index: 0, ready: true }} />)
  // The screen gives up on the scene after 30 seconds.
  for (let i = 0; i < 900 && !onGoal.mock.calls.length; i++) frame(time += 32)
  expect(onGoal).toHaveBeenCalledOnce()
  expect(onGoal.mock.calls[0][0].event).toBe(next)
})

it.each([
  { moment: 'stoppage', team: 'user', kind: 'scored' },
  { moment: 'stoppage', team: 'opp', kind: 'missed' },
  { moment: 'spot', team: 'user', kind: 'missed' },
  { moment: 'spot', team: 'opp', kind: 'scored' },
] as const)('takes a called penalty that a new list of events keeps, with the taker or the keeper off ($moment, $team, $kind)', ({ moment, team, kind }) => {
  setLang('en')
  const frame = mockAnimationFrames()
  const noop = () => {}
  const onGoal = vi.fn()
  const onPenalty = vi.fn()
  const onPenaltyCalled = vi.fn()
  const names = Array.from({ length: 11 }, (_, slot) => `Player ${slot}`)
  const taker = team === 'user' ? names[9] : 'Rival striker'
  const incident = (minute: number, step: 'call' | 'scored' | 'missed') => ({ minute, icon: '⚪', text: '', team, penalty: step, taker }) as const
  const call = incident(12, 'call')
  const result = incident(13, kind)
  const kick = { minute: 13, team, scorer: taker, penalty: true } as const
  const events = kind === 'scored' ? [kick] : []
  const show = (item: typeof call | typeof result, step: 'call' | 'missed') => ({ incident: item, index: 0, kind: step, team, takerName: taker, ready: true }) as const
  const props = {
    clock: 11, matchEnd: 90, home: true, speed: 'fast' as const, leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    nextGoal: null, formationId: '4-3-3', userPlayerNames: names, incidents: [call, result],
    onReady: noop, onUnavailable: noop, onGoal, onPenalty, onPenaltyCalled, onReplayAvailable: noop, onReplayEnd: noop,
  }
  const view = render(<MatchPitch3D {...props} events={[...events]} nextPenalty={show(call, 'call')} />)
  const hud = () => view.container.querySelector('.match-pitch-3d-hud')?.textContent ?? ''
  const shown = () => moment === 'spot' ? hud().includes('Penalty!') : view.container.querySelector('.is-penalty')
  let time = performance.now()
  for (let i = 0; i < 600 && !shown(); i++) frame(time += 32)
  expect(shown()).toBeTruthy()
  expect(onPenaltyCalled).toHaveBeenCalledExactlyOnceWith(call)
  const staged = onPenalty.mock.calls.length

  const after = {
    ...props, formationId: '4-4-2', events: [...events, { minute: 20, team: 'opp', scorer: 'Rival' } as const], incidents: [call, result],
    userPlayerNames: names.map((name, slot) => slot === 0 || slot === 9 ? `Substitute ${slot}` : name),
  }
  if (moment === 'stoppage') {
    view.rerender(<MatchPitch3D {...after} nextPenalty={show(call, 'call')} />)
    for (let i = 0; i < 900 && onPenalty.mock.calls.length === staged; i++) frame(time += 32)
  }
  expect(onPenalty).toHaveBeenCalledOnce()
  view.rerender(<MatchPitch3D {...after} clock={12} nextGoal={kind === 'scored' ? { event: kick, index: 0, ready: true } : null} nextPenalty={kind === 'missed' ? show(result, 'missed') : null} />)
  const kicked = new Set<string>()
  for (let i = 0; i < 900 && !onGoal.mock.calls.length && onPenalty.mock.calls.length < 2; i++) {
    frame(time += 32)
    if (/Penalty!|Shot on goal/.test(hud())) kicked.add(view.container.querySelector('.match-pitch-3d-hud strong')!.textContent!)
  }
  if (kind === 'scored') expect(onGoal.mock.calls.map(([goal]) => goal.event)).toEqual([kick])
  else expect(onPenalty.mock.calls.map(([penalty]) => penalty.incident)).toEqual([call, result])
  expect([...kicked]).toEqual([taker])
  expect(onPenaltyCalled).toHaveBeenCalledOnce()
})

it.each([
  { moment: 'stoppage', kind: 'missed' },
  { moment: 'spot', kind: 'missed' },
  { moment: 'stoppage', kind: 'scored' },
  { moment: 'spot', kind: 'scored' },
] as const)('takes a penalty the scene never saw called when a new list of events keeps it ($moment, $kind)', ({ moment, kind }) => {
  setLang('en')
  const frame = mockAnimationFrames()
  const noop = () => {}
  const onGoal = vi.fn()
  const onPenalty = vi.fn()
  const result = { minute: 13, icon: '⚪', text: '', team: 'user', penalty: kind, taker: 'Striker' } as const
  const kick = { minute: 13, team: 'user', scorer: 'Striker', penalty: true } as const
  const events = kind === 'scored' ? [kick] : []
  const props = {
    clock: 12, matchEnd: 90, home: true, speed: 'fast' as const, leftName: 'Test FC', rightName: 'Opponent FC', leftGoals: 0, rightGoals: 0,
    nextGoal: kind === 'scored' ? { event: kick, index: 0, ready: true } : null,
    nextPenalty: kind === 'missed' ? { incident: result, index: 0, kind, team: 'user', takerName: 'Striker', ready: true } as const : null,
    incidents: [result], onReady: noop, onUnavailable: noop, onGoal, onPenalty, onReplayAvailable: noop, onReplayEnd: noop,
  }
  const view = render(<MatchPitch3D {...props} events={[...events]} />)
  const stopped = () => view.container.querySelector('.is-penalty') !== null
  const shown = () => moment === 'spot'
    ? view.container.querySelector('.match-pitch-3d-hud')?.textContent?.includes('Penalty!')
    : stopped()
  let time = performance.now()
  let fouls = 0
  const play = (until: () => unknown) => {
    for (let i = 0; i < 900 && !until(); i++) {
      const before = stopped()
      frame(time += 32)
      if (!before && stopped()) fouls++
    }
    expect(until()).toBeTruthy()
  }
  play(shown)
  view.rerender(<MatchPitch3D {...props} events={[...events, { minute: 20, team: 'opp', scorer: 'Rival' }]} />)
  play(() => onGoal.mock.calls.length + onPenalty.mock.calls.length > 0)
  expect(fouls).toBe(1)
  expect(onGoal.mock.calls.map(([goal]) => goal.event)).toEqual(events)
  expect(onPenalty.mock.calls.map(([penalty]) => penalty.incident)).toEqual(kind === 'missed' ? [result] : [])
})
