import { describe, expect, it } from 'vitest'
import type { MultiplayerLiveFixture } from '../src/multiplayer'
import {
  multiplayerBroadcastCues,
  multiplayerCueSound,
  multiplayerMoments,
  multiplayerPresentation,
  shootoutKicksShown,
  type MultiplayerCueSound,
  type MultiplayerMoment,
} from '../src/multiplayerBroadcastFrame'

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
  incidents: [
    { minute: 34, icon: '⚪', text: 'Penalty', team: 'home', penalty: 'call', taker: 'Rui' },
    { minute: 35, icon: '⚽', text: 'Rui scores', team: 'home', penalty: 'scored', taker: 'Rui' },
  ],
  shootout: [
    { team: 'home', taker: 'Alex', scored: true },
    { team: 'away', taker: 'Sam', scored: false },
    { team: 'home', taker: 'Rui', scored: true },
  ],
}
const moments = multiplayerMoments(match)
const goal = (index: number) => moments.find(moment => moment.kind === 'goal' && moment.index === index)!
const penaltyCall = moments.find(moment => moment.kind === 'penalty')!
const kicksShown = (clock: number) =>
  Math.max(0, Math.min(match.shootout!.length, Math.floor((clock - match.duration!) / KICK_MINUTES)))

// The room-clock sounds of the viewer's match as the room screen played them before the broadcast
// followed the 3D scene: whistles, goals, the full-time whistles, then the shootout kicks.
function previousRadioSounds(previous: number, clock: number): MultiplayerCueSound[] {
  const sounds: MultiplayerCueSound[] = []
  match.incidents!.forEach(incident => {
    if (incident.minute > previous && incident.minute <= clock && incident.icon === '⚪') sounds.push('penalty whistle')
  })
  match.events!.forEach(event => {
    if (event.minute > previous && event.minute <= clock) sounds.push(event.team === 'away' ? 'roar' : 'groan')
  })
  if (previous < 90 && clock >= 90) sounds.push('full time')
  if (previous < match.duration! && clock >= match.duration!) sounds.push('full time')
  match.shootout!.slice(kicksShown(previous), kicksShown(clock)).forEach(kick => sounds.push(kick.scored ? 'roar' : 'groan'))
  return sounds
}

// The broadcast's listener: what was on screen when the sound came on is not news, then every cue
// plays once, the first time the presentation shows it.
function listener(fixture: MultiplayerLiveFixture, start: number, mySide: 'home' | 'away' = 'away') {
  const cues = (clock: number, pending: MultiplayerMoment | null) =>
    multiplayerBroadcastCues(fixture, clock, multiplayerPresentation(clock, pending), pending, shootoutKicksShown(fixture, clock))
  const played = new Set(cues(start, null))
  return (clock: number, pending: MultiplayerMoment | null = null): MultiplayerCueSound[] =>
    cues(clock, pending).flatMap(cue => {
      if (played.has(cue)) return []
      played.add(cue)
      const sound = multiplayerCueSound(fixture, cue, mySide)
      return sound ? [sound] : []
    })
}

describe('multiplayer goal sounds', () => {
  it('keeps the radio on the room clock, tick for tick', () => {
    for (const step of [1, 2, 3, 7, 11, 40]) {
      const hear = listener(match, 0)
      const heard: MultiplayerCueSound[] = []
      for (let previous = 0; previous < 136; previous += step) {
        const clock = Math.min(136, previous + step)
        const sounds = hear(clock)
        expect(sounds).toEqual(previousRadioSounds(previous, clock))
        heard.push(...sounds)
      }
      expect([...heard].sort()).toEqual([
        'full time', 'full time', 'groan', 'groan', 'groan', 'penalty whistle', 'roar', 'roar', 'roar', 'roar',
      ])
    }
  })

  it('plays nothing before the 3D scene reveals a goal or a penalty call, then once each', () => {
    const hear = listener(match, 20)
    // Two quick goals and an in-match penalty pass on the room clock while the scene acts out the first.
    expect(hear(24, goal(0))).toEqual([])
    expect(hear(24)).toEqual(['groan'])
    expect(hear(24)).toEqual([])
    expect(hear(25, goal(1))).toEqual([])
    expect(hear(25)).toEqual(['roar'])
    // The penalty whistle waits for the scene's call, not for the room clock.
    expect(hear(34, penaltyCall)).toEqual([])
    expect(hear(34)).toEqual(['penalty whistle'])
    expect(hear(35, goal(2))).toEqual([])
    expect(hear(35)).toEqual(['groan'])
    expect(hear(35)).toEqual([])
  })

  it('holds the full-time whistle and the shootout behind a goal the scene has not shown yet', () => {
    const hear = listener(match, 100)
    // The room is in the shootout with two kicks shown; the scene still plays the 101st minute.
    expect(kicksShown(129)).toBe(2)
    expect(hear(101, goal(3))).toEqual([])
    expect(hear(101)).toEqual(['roar'])
    // The presentation catches up one minute per room tick on top of the room.
    for (let clock = 102; clock < 120; clock++) expect(hear(clock)).toEqual([])
    expect(hear(120)).toEqual(['full time'])
    expect(hear(123)).toEqual([])
    expect(hear(124)).toEqual(['roar'])
    expect(hear(128)).toEqual(['groan'])
    expect(hear(132)).toEqual(['roar'])
    expect(hear(140)).toEqual([])
  })

  it('gives each shootout kick its own reaction when the scene shows them together', () => {
    const hear = listener(match, 100)
    expect(hear(101, goal(3))).toEqual([])
    expect(hear(101)).toEqual(['roar'])
    // Two kicks were held behind the 3D goal and the presentation shows both at once: both sound.
    expect(hear(129)).toEqual(['full time', 'roar', 'groan'])
    expect(hear(133)).toEqual(['roar'])
    expect(hear(136)).toEqual([])
  })

  it('does not announce what happened before the viewer arrived', () => {
    const hear = listener(match, 30)
    expect(hear(30)).toEqual([])
    expect(hear(36)).toEqual(['penalty whistle', 'groan'])
    const late = listener(match, 130)
    expect(late(131)).toEqual([])
    expect(late(134)).toEqual(['roar'])
  })

  it('does not replay a moment when a fresh room snapshot arrives', () => {
    const hear = listener(match, 0)
    expect(hear(30)).toEqual(['groan', 'roar'])
    const refreshed = structuredClone(match)
    const cues = multiplayerBroadcastCues(refreshed, 30, multiplayerPresentation(30, null), null, 0)
    expect(cues).toEqual(multiplayerBroadcastCues(match, 30, multiplayerPresentation(30, null), null, 0))
  })

  it('turns the crowd around for the home viewer', () => {
    const hear = listener(match, 0, 'home')
    expect(hear(25)).toEqual(['roar', 'groan'])
  })
})
