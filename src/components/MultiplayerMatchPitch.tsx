import { useMemo, useState } from 'react'
import type { MultiplayerLiveFixture, MultiplayerLiveSpeed } from '../multiplayer'
import type { Sim3DGoal } from '../match3d/sim3d'
import { multiplayerMatchKits, type KitProfile } from '../match3d/kits'
import { LazyMatchPitchViewer } from './LazyMatchPitchViewer'

interface Props {
  fixture: MultiplayerLiveFixture
  clock: number
  clockLabel: string
  duration: number
  score: { home: number; away: number }
  final: boolean
  homeProfile: KitProfile
  awayProfile: KitProfile
  speed?: MultiplayerLiveSpeed
  seed?: number
  formationId?: string
}

export function MultiplayerMatchPitch({
  fixture, clock, clockLabel, duration, score, final, homeProfile, awayProfile, speed, seed, formationId,
}: Props) {
  const [entryMinute] = useState(clock)
  const goals = useMemo(() => (fixture.events ?? []).map((event, index): Sim3DGoal => ({
    event: { ...event, team: event.team === 'home' ? 'user' : 'opp', assist: event.assist ?? undefined },
    index,
    ready: true,
  })), [fixture.events])
  // The room clock reveals goals. Keep the latest one available to the animation as the clock
  // advances, and skip earlier highlights when a spectator joins partway through a fixture.
  const nextGoal = goals.findLast(({ event }) => event.minute >= entryMinute && event.minute <= Math.min(clock, duration)) ?? null

  return (
    <LazyMatchPitchViewer
      matchKey={fixture.id}
      clock={Math.min(clock, duration)}
      clockLabel={clockLabel}
      matchEnd={duration}
      home
      secondHalf={clock > 45}
      kits={multiplayerMatchKits(homeProfile, awayProfile)}
      leftName={fixture.homeName}
      rightName={fixture.awayName}
      leftGoals={score.home}
      rightGoals={score.away}
      speed={speed}
      seed={seed}
      nextGoal={nextGoal}
      canReplay={final}
      formationId={formationId}
    />
  )
}
