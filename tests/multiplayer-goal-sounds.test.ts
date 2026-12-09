import { describe, expect, it } from 'vitest'
import { MultiplayerGoalSounds, type GoalSound } from '../src/multiplayerGoalSounds'
import type { MultiplayerLiveFixture } from '../src/multiplayer'

const KICK_MINUTES = 4
const match: MultiplayerLiveFixture = {
  id: 'final', homePlayerId: 'home', awayPlayerId: 'away', homeName: 'Home', awayName: 'Away',
  homeGoals: 2, awayGoals: 2, duration: 120, winnerPlayerId: 'home',
  events: [
    { minute: 24, team: 'home', scorer: 'Alex' },
    { minute: 25, team: 'away', scorer: 'Sam' },
    { minute: 35, team: 'home', scorer: 'Rui', penalty: true },
    { minute: 101, team: 'away', scorer: 'Lee' },
  ],
  shootout: [
    { team: 'home', taker: 'Alex', scored: true },
    { team: 'away', taker: 'Sam', scored: false },
    { team: 'home', taker: 'Rui', scored: true },
  ],
}
const kicksShown = (clock: number) =>
  Math.max(0, Math.min(match.shootout!.length, Math.floor((clock - match.duration!) / KICK_MINUTES)))

// The room-clock sounds as they were before the 3D scene could hold a goal.
function previousRadioSounds(previous: number, clock: number): GoalSound[] {
  const sounds: GoalSound[] = []
  match.events!.forEach(event => {
    if (event.minute > previous && event.minute <= clock) sounds.push(event.team === 'away' ? 'roar' : 'groan')
  })
  match.shootout!.slice(kicksShown(previous), kicksShown(clock)).forEach(kick => sounds.push(kick.scored ? 'roar' : 'groan'))
  return sounds
}

function tick(gate: MultiplayerGoalSounds, previous: number, clock: number): GoalSound[] {
  return [
    ...gate.goalsOnClock(match, 'away', previous, clock),
    ...gate.kicksOnClock(match, clock, kicksShown(previous), kicksShown(clock)),
  ]
}

describe('multiplayer goal sounds', () => {
  it('keeps the radio on the room clock, tick for tick', () => {
    for (const step of [1, 2, 3, 7, 11, 40]) {
      const gate = new MultiplayerGoalSounds()
      gate.begin('room:1', match, 0, 0)
      const heard: GoalSound[] = []
      for (let previous = 0; previous < 136; previous += step) {
        const clock = Math.min(136, previous + step)
        const sounds = tick(gate, previous, clock)
        expect(sounds).toEqual(previousRadioSounds(previous, clock))
        heard.push(...sounds)
      }
      expect(heard).toEqual(['groan', 'roar', 'groan', 'roar', 'roar', 'groan', 'roar'])
    }
  })

  it('plays nothing before the 3D scene reveals a goal, then once per goal', () => {
    const gate = new MultiplayerGoalSounds()
    gate.begin('room:1', match, 0, 0)
    expect(gate.scenePresenting(match, 'away', true, 20, 0)).toEqual([])

    // Two quick goals and an in-match penalty pass on the room clock while the scene animates.
    expect(tick(gate, 20, 23)).toEqual([])
    expect(tick(gate, 23, 36)).toEqual([])
    expect(gate.sceneGoal(match, 'away', 0, 36, 0)).toEqual(['groan'])
    expect(gate.sceneGoal(match, 'away', 0, 36, 0)).toEqual([])
    expect(tick(gate, 36, 40)).toEqual([])
    expect(gate.sceneGoal(match, 'away', 1, 40, 0)).toEqual(['roar'])
    expect(gate.sceneGoal(match, 'away', 2, 41, 0)).toEqual(['groan'])
    expect(gate.sceneGoal(match, 'away', 2, 41, 0)).toEqual([])
  })

  it('holds shootout kicks behind a goal the scene has not revealed yet', () => {
    const gate = new MultiplayerGoalSounds()
    gate.begin('room:1', match, 100, 0)
    gate.scenePresenting(match, 'away', true, 100, 0)
    expect(tick(gate, 100, 126)).toEqual([])
    expect(tick(gate, 126, 129)).toEqual([])
    // The broadcast shows the held goal, then the kicks so far at once: one reaction each.
    expect(gate.sceneGoal(match, 'away', 3, 129, kicksShown(129))).toEqual(['roar', 'groan'])
    expect(tick(gate, 129, 133)).toEqual(['roar'])
    expect(tick(gate, 133, 140)).toEqual([])
  })

  it('plays shootout kicks on the clock when the scene holds no goal', () => {
    const gate = new MultiplayerGoalSounds()
    gate.begin('room:1', match, 110, 0)
    gate.scenePresenting(match, 'away', true, 110, 0)
    expect(tick(gate, 110, 124)).toEqual(['roar'])
    expect(tick(gate, 124, 128)).toEqual(['groan'])
  })

  it('reacts once to the latest held goal when the scene stops presenting', () => {
    const gate = new MultiplayerGoalSounds()
    gate.begin('room:1', match, 20, 0)
    gate.scenePresenting(match, 'away', true, 20, 0)
    expect(tick(gate, 20, 30)).toEqual([])
    expect(gate.scenePresenting(match, 'away', false, 30, 0)).toEqual(['roar'])
    expect(gate.sceneGoal(match, 'away', 0, 30, 0)).toEqual([])
    // Back on the room clock.
    expect(tick(gate, 30, 36)).toEqual(['groan'])
  })

  it('does not announce what happened before the viewer arrived', () => {
    const gate = new MultiplayerGoalSounds()
    gate.begin('room:1', match, 30, 0)
    gate.scenePresenting(match, 'away', true, 30, 0)
    expect(gate.scenePresenting(match, 'away', false, 30, 0)).toEqual([])
    gate.begin('room:1', match, 90, 0)
    expect(tick(gate, 30, 36)).toEqual(['groan'])
    gate.begin('room:2', match, 130, kicksShown(130))
    gate.scenePresenting(match, 'away', true, 130, kicksShown(130))
    expect(gate.scenePresenting(match, 'away', false, 131, kicksShown(131))).toEqual([])
    expect(tick(gate, 131, 134)).toEqual(['roar'])
  })

  it('ignores the scene of another fixture', () => {
    const gate = new MultiplayerGoalSounds()
    gate.begin('room:1', match, 0, 0)
    gate.scenePresenting({ ...match, id: 'other' }, 'away', true, 0, 0)
    expect(tick(gate, 0, 25)).toEqual(['groan', 'roar'])
  })
})
