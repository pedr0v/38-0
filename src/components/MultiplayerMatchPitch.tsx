import { useState, type ComponentProps } from 'react'
import type { MultiplayerLiveFixture, MultiplayerLiveSpeed } from '../multiplayer'
import type { Sim3DGoal } from '../match3d/sim3d'
import { multiplayerMatchKits, type KitProfile } from '../match3d/kits'
import { LazyMatchPitchViewer } from './LazyMatchPitchViewer'

interface Props {
  onUnavailable: ComponentProps<typeof LazyMatchPitchViewer>['onUnavailable']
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
  fixture, clock, clockLabel, duration, score, final, homeProfile, awayProfile, speed, seed, formationId, onUnavailable,
}: Props) {
  const [entryMinute] = useState(clock)
  const [queue, setQueue] = useState<{ acknowledgedIndex: number; active: Sim3DGoal | null }>({
    acknowledgedIndex: -1, active: null,
  })
  const matchClock = Math.min(clock, duration)

  // The fixture is the queue. Pin its first revealed, unacknowledged goal so a clock
  // tick or a fresh room snapshot cannot replace the event while it animates.
  if (!queue.active) {
    const index = fixture.events?.findIndex((event, index) =>
      index > queue.acknowledgedIndex && event.minute >= entryMinute && event.minute <= matchClock) ?? -1
    const event = fixture.events?.[index]
    if (event) {
      setQueue({
        acknowledgedIndex: queue.acknowledgedIndex,
        active: {
          event: { ...event, team: event.team === 'home' ? 'user' : 'opp', assist: event.assist ?? undefined },
          index,
          ready: true,
        },
      })
    }
  }

  function acknowledgeGoal(goal: Sim3DGoal) {
    setQueue(current => current.active?.event === goal.event && current.active.index === goal.index
      ? { acknowledgedIndex: goal.index, active: null }
      : current)
  }

  return (
    <LazyMatchPitchViewer
      matchKey={fixture.id}
      onUnavailable={onUnavailable}
      clock={matchClock}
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
      nextGoal={queue.active}
      onGoal={acknowledgeGoal}
      canReplay={final}
      formationId={formationId}
    />
  )
}
