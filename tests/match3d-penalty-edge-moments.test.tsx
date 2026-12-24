// @vitest-environment jsdom
//
// A missed penalty next to the end of a half, or with another moment of the match between its call
// and its result. The whole broadcast runs here, solo and in a room, with the real 3D scene in it.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MatchIncident } from '../src/engine/roster'
import type { GoalEvent } from '../src/engine/season'

type Team = 'user' | 'opp'
type Speed = 'normal' | 'fast'

const scene = vi.hoisted(() => ({
  log: [] as string[],
  takers: [] as string[],
  // The action play went on with after each foul.
  restarts: [] as string[],
  saveSteps: 0,
  changes: 0,
  action: '',
  match: null as unknown,
  // Manager mode: the injury drawn at kickoff and what the engine draws for each segment, in order.
  injuryMinute: 0,
  draws: [] as unknown[],
  track: vi.fn(),
}))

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
vi.mock('../src/match3d/flag', () => ({ match3dEnabled: () => true }))
vi.mock('../src/match3d/support', async (original) => ({
  ...(await original<typeof import('../src/match3d/support')>()), isWebGLAvailable: () => true,
}))
vi.mock('../src/analytics', async (original) => ({
  ...(await original<typeof import('../src/analytics')>()), trackPosthogEvent: scene.track,
}))
vi.mock('../src/engine/season', async (original) => {
  const season = await original<typeof import('../src/engine/season')>()
  return {
    ...season,
    playLeagueRound: (...args: Parameters<typeof season.playLeagueRound>) => {
      const match = season.playLeagueRound(...args)
      return match && Object.assign(match, structuredClone(scene.match))
    },
  }
})
vi.mock('../src/engine/roster', async (original) => {
  const roster = await original<typeof import('../src/engine/roster')>()
  return {
    ...roster,
    generateMatchIncidents: (...args: Parameters<typeof roster.generateMatchIncidents>) => args[3]?.narrateSubs === false
      ? [{ minute: scene.injuryMinute, icon: '🚑', text: 'Off injured', injuredIdx: args[1][9] }]
      : roster.generateMatchIncidents(...args),
  }
})
vi.mock('../src/engine/liveMatch', async (original) => ({
  ...(await original<typeof import('../src/engine/liveMatch')>()),
  simulateSegment: () => scene.draws.shift() ?? { goals: [], incidents: [] },
}))
vi.mock('../src/match3d/sim3d', async (original) => {
  const sim = await original<typeof import('../src/match3d/sim3d')>()
  return {
    ...sim,
    createSim3DState: (...args: Parameters<typeof sim.createSim3DState>) => {
      if (args[4] === 'right') scene.log.push('second half')
      return sim.createSim3DState(...args)
    },
    stepSim3D: (...args: Parameters<typeof sim.stepSim3D>) => {
      const [state, clock, matchEnd, nextGoal, dt, nextFoul, onFoul, nextPenalty, onPenalty] = args
      const before = state.action
      const goal = sim.stepSim3D(state, clock, matchEnd, nextGoal, dt, nextFoul, (foul) => {
        scene.log.push('card')
        onFoul?.(foul)
      }, nextPenalty, (penalty) => {
        if (penalty.kind === 'missed') scene.log.push('miss')
        onPenalty?.(penalty)
      })
      if (goal) scene.log.push('goal')
      if (state.action !== before && (state.action === 'penalty' || state.action === 'fulltime')) scene.log.push(state.action)
      if (state.action !== before && state.action === 'penalty') scene.takers.push(state.penaltyTakerName)
      if (state.action !== before && before === 'foul') scene.restarts.push(state.action)
      if (state.action === 'save' && scene.log.at(-1) === 'miss') scene.saveSteps += 1
      scene.action = state.action
      return goal
    },
  }
})

import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { FORMATIONS } from '../src/engine/formations'
import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import { mulberry32 } from '../src/engine/rng'
import { autoPickLineup, lineupToXI, type RosterPlayer } from '../src/engine/roster'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { broadcastProps, fixture } from './fixtures/multiplayer-3d/fixture'
import { POOLS } from './harness'

const FAKED = ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] as const
const SEEDS = [1, 2, 3, 4]
// Half a second of the simulation. Without a whistle to wait for it, a save gives way to play in 22 steps.
const VISIBLE_STEPS = 30

interface Match { events: GoalEvent[], incidents: MatchIncident[], et?: boolean }

function penalty(kind: 'call' | 'scored' | 'missed', minute: number, team: Team): MatchIncident {
  return { minute, icon: { call: '⚪', scored: '⚽', missed: '🧤' }[kind], text: kind, team, penalty: kind, taker: 'Striker' }
}
function goal(minute: number, team: Team, fromPenalty = false): GoalEvent {
  return { minute, team, scorer: 'Scorer', penalty: fromPenalty }
}
function card(minute: number, team: Team): MatchIncident {
  return { minute, icon: '🟨', text: 'Booked', team }
}
const rival = (team: Team): Team => team === 'user' ? 'opp' : 'user'
const fellBack = () => scene.track.mock.calls.some(([event]) => /fallback/.test(String(event)))
const finished = () => fellBack() || scene.log.includes('fulltime')

function reset() {
  localStorage.clear()
  scene.log = []
  scene.takers = []
  scene.restarts = []
  scene.saveSteps = 0
  scene.changes = 0
  scene.action = ''
  scene.track.mockClear()
}

async function playSolo(match: Match, from: number, seed: number, speed: Speed, until = finished, formationId = '4-3-3') {
  reset()
  scene.match = { et: false, shootout: undefined, ...match }
  await playSeason(false, from, seed, speed, until, formationId)
}

// The manager's match: a player goes off injured, and the change he forces draws the rest again.
async function playManager(match: Match, injuryMinute: number, from: number, seed: number, speed: Speed, until = finished) {
  reset()
  scene.injuryMinute = injuryMinute
  scene.draws = [{ goals: match.events, incidents: match.incidents }]
  await playSeason(true, from, seed, speed, () => {
    const forced = screen.queryByRole('button', { name: /Pick a substitute/ })
    if (forced) {
      scene.changes += 1
      fireEvent.click(forced)
      fireEvent.click([...document.querySelectorAll('.choice-list .slot-btn')].find((row) => !row.querySelector('.already-on'))!)
      fireEvent.click(screen.getByRole('button', { name: /Play on/ }))
    }
    return until()
  })
}

async function playSeason(managed: boolean, from: number, seed: number, speed: Speed, until: () => boolean, formationId = '4-3-3') {
  vi.useFakeTimers({ toFake: [...FAKED] })
  const pool = POOLS.english()
  const roster: RosterPlayer[] = pool.slice(0, 2).flatMap((squad) => squad.players.slice(0, 13).map((player) => ({
    name: `${player.name} ${squad.year}`, pos: [...player.pos], overall: player.overall,
    club: squad.club, year: squad.year, squadId: squad.id,
    yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
  })))
  const formation = FORMATIONS.find(({ id }) => id === formationId)!
  const lineup = autoPickLineup(roster, formation)
  const xi = lineupToXI(roster, lineup, formation)
  const config: GameConfig = { league: 'english', mode: 'roundRobin', formationId: formation.id, style: 'balanced', teamName: 'Test FC', encyclopedia: false, manager: managed, stars: false, seed }
  const rng = mulberry32(seed)
  const { season } = buildSeasonFromConfig(config, buildUserTeam(config, xi), xi, rng, undefined, { pool: () => pool })
  const { container } = render(<Season season={season} config={config} picks={[]} teamName="Test FC" encyclopedia={false}
    manager={managed ? { roster, style: 'balanced', initialFormationId: formation.id } : undefined}
    initialLineup={lineup} rng={rng} onChange={() => {}} onHome={() => {}} onRematch={() => {}} />)
  fireEvent.click(container.querySelector<HTMLButtonElement>('.season-actions .play-primary')!)
  const minute = () => Number(/(\d+)′/.exec(container.textContent)?.[1] ?? 0)
  for (let i = 0; i < 200 && minute() < from; i += 1) await act(async () => { vi.advanceTimersByTime(240) })
  if (speed === 'fast') fireEvent.click(screen.getByRole('button', { name: /fast/i }))
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await act(async () => { await vi.dynamicImportSettled() })
  for (let t = 0; t < 120_000 && !until(); t += 16) await act(async () => { vi.advanceTimersByTime(16) })
}

async function playRoom(match: Match, from: number, seed: number, speed: Speed, until = finished) {
  reset()
  const side = (team: Team) => team === 'user' ? 'home' as const : 'away' as const
  const room = {
    ...fixture, id: `room-${seed}`, duration: 90, winnerPlayerId: null, penaltyHomeGoals: null, penaltyAwayGoals: null, shootout: [],
    homeGoals: match.events.filter(({ team }) => team === 'user').length,
    awayGoals: match.events.filter(({ team }) => team === 'opp').length,
    events: match.events.map((event) => ({ ...event, team: side(event.team) })),
    incidents: match.incidents.map((incident) => ({ ...incident, team: side(incident.team!) })),
  }
  const at = (clock: number) => <MultiplayerBroadcast {...broadcastProps} fixture={room} duration={90} speed={speed} seed={seed}
    isFinal={false} clock={Math.min(clock, 90)} clockLabel={`${clock}′`} score={{ home: 0, away: 0 }} final={clock > 92}
    incidentText={({ text }) => String(text)} />
  vi.useFakeTimers({ toFake: [...FAKED] })
  const { rerender } = render(at(from))
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  await act(async () => { await vi.dynamicImportSettled() })
  const tick = speed === 'normal' ? 240 : 60
  let clock = from
  for (let t = 0; t < 120_000 && !until(); t += tick) {
    // The clock of a room never waits for the scene.
    if (clock < 95) rerender(at(clock += 1))
    act(() => { vi.advanceTimersByTime(tick) })
  }
}

beforeAll(async () => {
  await import('../src/components/MatchPitchViewer')
  await import('../src/components/MatchPitch3D')
})
beforeEach(() => {
  setLang('en')
  vi.stubGlobal('Path2D', class {})
  const noop = () => {}
  const gradient = { addColorStop: noop }
  const context = new Proxy({}, { get: (_target, key) => key === 'measureText' ? () => ({ width: 100 }) : String(key).includes('Gradient') ? () => gradient : noop })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each(['normal', 'fast'] as const)('at %s speed', (speed) => {
  describe.each(['user', 'opp'] as const)('a penalty of the %s side', (team) => {
    const call = (minute: number) => penalty('call', minute, team)
    const missed = (minute: number) => penalty('missed', minute, team)

    it.each([
      { minute: 120, from: 112 },
      { minute: 120, from: 119 },
      { minute: 90, from: 82 },
    ])('missed at $minute′ of a solo match is seen saved before full time (3D on at $from′)', async ({ minute, from }) => {
      for (const seed of SEEDS) {
        await playSolo({ events: [], incidents: [call(minute - 1), missed(minute)], et: minute === 120 }, from, seed, speed)
        expect({ seed, log: scene.log.slice(-3) }).toEqual({ seed, log: ['penalty', 'miss', 'fulltime'] })
        expect(scene.saveSteps).toBeGreaterThanOrEqual(VISIBLE_STEPS)
        cleanup()
      }
    }, 30_000)

    it.each([{ minute: 45 }, { minute: 46 }])('missed at $minute′ in a room is seen saved before the second half kicks off', async ({ minute }) => {
      for (const seed of SEEDS) {
        await playRoom({ events: [], incidents: [call(minute - 1), missed(minute)] }, 38, seed, speed)
        expect({ seed, log: scene.log }).toEqual({ seed, log: ['penalty', 'miss', 'second half', 'fulltime'] })
        expect(scene.saveSteps).toBeGreaterThanOrEqual(VISIBLE_STEPS)
        cleanup()
      }
    }, 30_000)

    describe.each([
      { broadcast: 'solo', play: playSolo },
      { broadcast: 'room', play: playRoom },
    ])('in the $broadcast broadcast', ({ play }) => {
      const missShown = () => fellBack() || scene.log.includes('miss')
      const saveOver = () => fellBack() || (scene.saveSteps > 0 && scene.action !== 'save')

      it.each([
        { minute: 31, from: 24 },
        { minute: 75, from: 68 },
      ])('missed at $minute′, away from the end of a half, gives the ball back to play without the wait', async ({ minute, from }) => {
        for (const seed of SEEDS) {
          await play({ events: [], incidents: [call(minute - 1), missed(minute)] }, from, seed, speed, saveOver)
          expect({ seed, log: scene.log.slice(-2) }).toEqual({ seed, log: ['penalty', 'miss'] })
          expect(scene.saveSteps).toBeGreaterThan(0)
          expect(scene.saveSteps).toBeLessThan(VISIBLE_STEPS)
          cleanup()
        }
      }, 30_000)

      it('gives way to a goal the match has before its result', async () => {
        for (const seed of SEEDS) {
          await play({ events: [goal(31, rival(team))], incidents: [call(30), missed(31)] }, 24, seed, speed, missShown)
          expect({ seed, log: scene.log }).toEqual({ seed, log: ['penalty', 'goal', 'penalty', 'miss'] })
          cleanup()
        }
      }, 30_000)

      it('gives way to a penalty of the other side', async () => {
        for (const seed of SEEDS) {
          await play({
            events: [goal(31, rival(team), true)], incidents: [call(30), penalty('call', 30, rival(team)), missed(31)],
          }, 24, seed, speed, missShown)
          expect({ seed, log: scene.log }).toEqual({ seed, log: ['penalty', 'penalty', 'goal', 'penalty', 'miss'] })
          cleanup()
        }
      }, 30_000)
    })

    describe.each(['scored', 'missed'] as const)('called in the minute play is stopped, and %s', (kick) => {
      const drawn = {
        events: kick === 'scored' ? [{ ...goal(31, team, true), scorer: 'Striker' }] : [],
        incidents: [call(30), penalty(kick, 31, team)],
      }
      const result = kick === 'scored' ? 'goal' : 'miss'
      const resultShown = () => fellBack() || scene.log.includes(result)

      it.each([
        { side: 'its own', booked: team, order: 'after' },
        { side: 'its own', booked: team, order: 'before' },
        { side: 'the other', booked: rival(team), order: 'after' },
        { side: 'the other', booked: rival(team), order: 'before' },
      ])('is taken right after a card of $side side, listed $order the call', async ({ booked, order }) => {
        const incidents = order === 'after' ? [...drawn.incidents, card(30, booked)] : [card(30, booked), ...drawn.incidents]
        for (const seed of SEEDS) {
          await playSolo({ events: drawn.events, incidents }, 24, seed, speed, resultShown)
          expect({ seed, log: scene.log, restarts: scene.restarts, takers: scene.takers })
            .toEqual({ seed, log: ['penalty', 'card', 'penalty', result], restarts: ['penalty', 'penalty'], takers: ['Striker', 'Striker'] })
          cleanup()
        }
      }, 30_000)

      it.each([
        { stoppage: 'an injury', cards: [], shown: ['penalty'] },
        { stoppage: 'an injury and a card', cards: [card(30, 'user')], shown: ['penalty', 'card', 'penalty'] },
      ])('is taken once after $stoppage and the change it forces', async ({ cards, shown }) => {
        for (const seed of SEEDS) {
          await playManager({ events: drawn.events, incidents: [...cards, ...drawn.incidents] }, 30, 24, seed, speed, resultShown)
          expect({ seed, changes: scene.changes, log: scene.log, restarts: scene.restarts })
            .toEqual({ seed, changes: 1, log: [...shown, result], restarts: shown.filter((moment) => moment === 'penalty') })
          cleanup()
        }
      }, 30_000)
    })

    it('missed at 46′ of a solo match is still acted after a goal of the other side', async () => {
      for (const seed of SEEDS) {
        await playSolo({ events: [goal(46, rival(team))], incidents: [call(45), missed(46)] }, 38, seed, speed)
        expect({ seed, log: scene.log }).toEqual({ seed, log: ['penalty', 'goal', 'penalty', 'miss', 'second half', 'fulltime'] })
        cleanup()
      }
    }, 30_000)
  })
})

it.each([
  { seed: 147, from: 14, minute: 32 },
  { seed: 202, from: 12, minute: 35 },
])('the second penalty of a match is taken in 3D when its attack starts without the ball (seed $seed)', async ({ seed, from, minute }) => {
  const incidents = [26, minute].flatMap((at) => [penalty('call', at, 'opp'), penalty('missed', at + 1, 'opp')])
  const bothTaken = () => fellBack() || scene.log.filter((moment) => moment === 'miss').length === 2
  await playSolo({ events: [], incidents }, from, seed, 'normal', bothTaken, '3-5-2')
  expect(fellBack()).toBe(false)
  expect(scene.log).toEqual(['penalty', 'miss', 'penalty', 'miss'])
}, 30_000)
