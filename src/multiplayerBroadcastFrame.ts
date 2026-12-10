import { L } from './i18n'
import type { MultiplayerGoalEvent, MultiplayerLiveFixture, MultiplayerMatchIncident } from './multiplayer'

// The frame of a Multiplayer broadcast at one minute of the room clock: the score, the clock
// label and the shootout. The screen draws the room clock with it, and the broadcast rebuilds the
// same frame at an earlier minute while the 3D view is still presenting what came before.

const PENALTY_KICK_BROADCAST_MINUTES = 4

export function fixtureMatchDuration(fixture: Pick<MultiplayerLiveFixture, 'duration'>): number {
  return fixture.duration ?? 90
}

export function scoreAt(fixture: MultiplayerLiveFixture, clock: number): { home: number; away: number } {
  const duration = fixtureMatchDuration(fixture)
  if (clock >= duration) return { home: fixture.homeGoals, away: fixture.awayGoals }
  const events = fixture.events ?? []
  return events
    .filter((event) => event.minute <= clock)
    .reduce((score, event) => {
      if (event.team === 'home') score.home += 1
      else score.away += 1
      return score
    }, { home: 0, away: 0 })
}

export function shootoutKicksShown(fixture: Pick<MultiplayerLiveFixture, 'duration' | 'shootout'>, clock: number): number {
  const shootout = fixture.shootout ?? []
  const started = clock - fixtureMatchDuration(fixture)
  if (!shootout.length || started < 0) return 0
  return Math.min(shootout.length, Math.floor(started / PENALTY_KICK_BROADCAST_MINUTES))
}

export function shootoutScoreAt(fixture: Pick<MultiplayerLiveFixture, 'shootout'>, shown: number): { home: number; away: number } {
  return (fixture.shootout ?? []).slice(0, shown).reduce((score, kick) => {
    if (!kick.scored) return score
    if (kick.team === 'home') score.home += 1
    else score.away += 1
    return score
  }, { home: 0, away: 0 })
}

export function broadcastClockLabel(fixture: Pick<MultiplayerLiveFixture, 'duration' | 'shootout'>, clock: number): string {
  const duration = fixtureMatchDuration(fixture)
  if ((fixture.shootout?.length ?? 0) > 0 && clock >= duration) return L('PÊNALTIS', 'PENALTIES', 'PENALES')
  return `${Math.min(duration, clock)}′`
}

// The moments the 3D view acts out, in the order of the commentary: a penalty call, then the
// goals of the minute, then the penalty result. The 3D view plays one at a time; the broadcast
// shows nothing at or after the moment it is playing until the scene reaches it.
export type MultiplayerMoment =
  | { kind: 'goal'; minute: number; index: number; event: MultiplayerGoalEvent }
  | { kind: 'penalty'; minute: number; index: number; incident: MultiplayerMatchIncident & { penalty: 'call' | 'missed' } }

type Rank = readonly [minute: number, order: number, index: number]

function goalRank(minute: number, index: number): Rank {
  return [minute, 1, index]
}

function incidentRank(incident: MultiplayerMatchIncident, index: number): Rank {
  if (incident.penalty === 'call') return [incident.minute, 0, index]
  if (incident.penalty === 'missed') return [incident.minute, 2, index]
  // A converted penalty narrates its goal: it goes out with that goal, never before it.
  if (incident.penalty === 'scored') return [incident.minute, 1, Number.POSITIVE_INFINITY]
  return [incident.minute, 0, -1]
}

function momentRank(moment: MultiplayerMoment): Rank {
  return moment.kind === 'goal' ? goalRank(moment.minute, moment.index) : incidentRank(moment.incident, moment.index)
}

function compareRank(a: Rank, b: Rank): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

export function multiplayerMoments(fixture: Pick<MultiplayerLiveFixture, 'events' | 'incidents'>): MultiplayerMoment[] {
  const goals = (fixture.events ?? []).map((event, index): MultiplayerMoment => ({ kind: 'goal', minute: event.minute, index, event }))
  const penalties = (fixture.incidents ?? []).flatMap((incident, index): MultiplayerMoment[] =>
    incident.penalty === 'call' || incident.penalty === 'missed'
      ? [{ kind: 'penalty', minute: incident.minute, index, incident: incident as MultiplayerMatchIncident & { penalty: 'call' | 'missed' } }]
      : [])
  return [...goals, ...penalties].sort((a, b) => compareRank(momentRank(a), momentRank(b)))
}

// What the broadcast has shown at the presentation minute, given the moment the 3D view is playing.
export interface MultiplayerPresentation {
  goals: (event: MultiplayerGoalEvent, index: number) => boolean
  incidents: (incident: MultiplayerMatchIncident, index: number) => boolean
}

export function multiplayerPresentation(clock: number, pending: MultiplayerMoment | null): MultiplayerPresentation {
  const limit = pending ? momentRank(pending) : null
  const shown = (rank: Rank) => rank[0] <= clock && (!limit || compareRank(rank, limit) < 0)
  return {
    goals: (event, index) => shown(goalRank(event.minute, index)),
    incidents: (incident, index) => shown(incidentRank(incident, index)),
  }
}

// The sounds of the broadcast, each named once: they play when the broadcast shows them.
export function multiplayerBroadcastCues(
  fixture: MultiplayerLiveFixture,
  clock: number,
  presentation: MultiplayerPresentation,
  pending: MultiplayerMoment | null,
  shownKicks: number,
  chronological = false,
): string[] {
  // A period ends once the scene has played every moment up to its last minute.
  const ended = (minute: number) => clock >= minute && (!pending || pending.minute > minute)
  const cues: Array<{ key: string; rank: Rank }> = []
  ;(fixture.incidents ?? []).forEach((incident, index) => {
    if (incident.icon === '⚪' && presentation.incidents(incident, index)) {
      cues.push({ key: `whistle:${index}`, rank: incidentRank(incident, index) })
    }
  })
  ;(fixture.events ?? []).forEach((event, index) => {
    if (presentation.goals(event, index)) cues.push({ key: `goal:${index}`, rank: goalRank(event.minute, index) })
  })
  if (ended(90)) cues.push({ key: 'fulltime:90', rank: [90, 3, 0] })
  const duration = fixtureMatchDuration(fixture)
  if (duration > 90 && ended(duration)) cues.push({ key: `fulltime:${duration}`, rank: [duration, 3, 0] })
  for (let kick = 0; kick < shownKicks; kick++) {
    cues.push({ key: `kick:${kick}`, rank: [duration + (kick + 1) * PENALTY_KICK_BROADCAST_MINUTES, 4, kick] })
  }
  if (chronological) cues.sort((a, b) => compareRank(a.rank, b.rank))
  return cues.map(({ key }) => key)
}

export type MultiplayerCueSound = 'roar' | 'groan' | 'penalty whistle' | 'full time'

// The sound of a cue for the viewer on `mySide`: their goal or scored kick is a roar, the other
// side's a groan. Every shootout kick has its own cue, so kicks shown together each get a reaction.
export function multiplayerCueSound(
  fixture: Pick<MultiplayerLiveFixture, 'events' | 'shootout'>,
  cue: string,
  mySide: 'home' | 'away',
): MultiplayerCueSound | null {
  const [kind, value] = cue.split(':')
  const index = Number(value)
  if (kind === 'whistle') return 'penalty whistle'
  if (kind === 'fulltime') return 'full time'
  if (kind === 'goal') {
    const event = fixture.events?.[index]
    return event ? (event.team === mySide ? 'roar' : 'groan') : null
  }
  if (kind === 'kick') {
    const kick = fixture.shootout?.[index]
    return kick ? (kick.scored ? 'roar' : 'groan') : null
  }
  return null
}
