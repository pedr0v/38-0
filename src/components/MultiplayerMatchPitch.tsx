import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import type { MultiplayerLiveFixture, MultiplayerLiveSpeed } from '../multiplayer'
import type { Sim3DGoal } from '../match3d/sim3d'
import { multiplayerMatchKits, type KitProfile } from '../match3d/kits'
import type { MatchPitchStatus } from './MatchPitchViewer'
import { LazyMatchPitchViewer } from './LazyMatchPitchViewer'

interface Props {
  onUnavailable: ComponentProps<typeof LazyMatchPitchViewer>['onUnavailable']
  fixture: MultiplayerLiveFixture
  onPendingGoal: (index: number | null) => void
  /** The scene started (true) or stopped (false) presenting this match. */
  onScenePresenting?: (presenting: boolean) => void
  /** The scene showed the goal at this index of the fixture's events. */
  onSceneGoal?: (index: number) => void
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
  fixture, clock, clockLabel, duration, score, final, homeProfile, awayProfile, speed, seed, formationId, onUnavailable, onPendingGoal,
  onScenePresenting, onSceneGoal,
}: Props) {
  const [status, setStatus] = useState<MatchPitchStatus | null>(null)
  const [entryMinute, setEntryMinute] = useState(clock)
  if (!status && entryMinute !== clock) setEntryMinute(clock)
  const [queue, setQueue] = useState<{ acknowledgedIndex: number; active: Sim3DGoal | null }>({
    acknowledgedIndex: -1, active: null,
  })
  const matchClock = Math.min(clock, duration)

  // The fixture is the queue. Pin its first revealed, unacknowledged goal so a clock
  // tick or a fresh room snapshot cannot replace the event while it animates.
  if (!status && queue.active) {
    setQueue({ acknowledgedIndex: queue.active.index, active: null })
  } else if (status && !queue.active) {
    const index = fixture.events?.findIndex((event, index) =>
      index > queue.acknowledgedIndex && event.minute > entryMinute && event.minute <= matchClock) ?? -1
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

  const pendingGoal = status ? queue.active : null
  const sceneCallbacks = useRef({ onScenePresenting, onSceneGoal })
  useLayoutEffect(() => {
    sceneCallbacks.current = { onScenePresenting, onSceneGoal }
  })
  // While the scene presents the match, it is the one that reveals goals (and their sound).
  const presenting = status !== null
  useLayoutEffect(() => {
    if (!presenting) return
    sceneCallbacks.current.onScenePresenting?.(true)
    return () => sceneCallbacks.current.onScenePresenting?.(false)
  }, [presenting])
  const displayClock = pendingGoal?.event.minute ?? matchClock
  useLayoutEffect(() => {
    onPendingGoal(pendingGoal?.index ?? null)
    return () => onPendingGoal(null)
  }, [onPendingGoal, pendingGoal])

  useEffect(() => {
    if (!pendingGoal) return
    const timer = window.setTimeout(() => onUnavailable('presentation-timeout'), 30_000)
    return () => window.clearTimeout(timer)
  }, [pendingGoal, onUnavailable])

  function acknowledgeGoal(goal: Sim3DGoal) {
    if (pendingGoal && goal.event === pendingGoal.event && goal.index === pendingGoal.index) {
      sceneCallbacks.current.onSceneGoal?.(goal.index)
    }
    setQueue(current => current.active?.event === goal.event && current.active.index === goal.index
      ? { acknowledgedIndex: goal.index, active: null }
      : current)
  }

  return (
    <LazyMatchPitchViewer
      matchKey={fixture.id}
      onUnavailable={onUnavailable}
      onStatusChange={setStatus}
      clock={displayClock}
      clockLabel={clockLabel}
      matchEnd={duration}
      home
      secondHalf={displayClock > 45}
      kits={multiplayerMatchKits(homeProfile, awayProfile)}
      leftName={fixture.homeName}
      rightName={fixture.awayName}
      leftGoals={score.home}
      rightGoals={score.away}
      speed={speed}
      seed={seed}
      nextGoal={pendingGoal}
      onGoal={acknowledgeGoal}
      canReplay={final && !pendingGoal}
      formationId={formationId}
    />
  )
}
