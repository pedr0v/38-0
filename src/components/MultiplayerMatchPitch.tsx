import { useEffect, useEffectEvent, type ComponentProps } from 'react'
import type { MultiplayerLiveFixture, MultiplayerLiveSpeed } from '../multiplayer'
import type { Sim3DGoal, Sim3DPenalty } from '../match3d/sim3d'
import { multiplayerMatchKits, type KitProfile } from '../match3d/kits'
import { presentationStall, type PresentationStall } from '../match3d/presentationStall'
import type { MatchPitchStatus } from './MatchPitchViewer'
import { LazyMatchPitchViewer, type PresentationFallbackReason } from './LazyMatchPitchViewer'

interface Props {
  onUnavailable: (reason: PresentationFallbackReason | Parameters<ComponentProps<typeof LazyMatchPitchViewer>['onUnavailable']>[0], stall?: PresentationStall) => void
  // The scene held a moment for 30 s without acting it out.
  onPresentationStall: () => void
  // Why the broadcast gave up on the scene for the rest of the match, if it did.
  presentationFallback: PresentationFallbackReason | null
  isBroadcastOverlayPending: ComponentProps<typeof LazyMatchPitchViewer>['isBroadcastOverlayPending']
  onStatusChange: (status: MatchPitchStatus | null) => void
  fixture: MultiplayerLiveFixture
  // The moment the scene acts out now. The broadcast holds it, and everything after it, until the
  // scene reports it through onGoal or onPenalty.
  nextGoal: Sim3DGoal | null
  nextPenalty: Sim3DPenalty | null
  // The minute of the broadcast when the scene entered.
  entryMinute: number
  onGoal: (goal: Sim3DGoal, presented?: Promise<boolean | void>) => void
  onPenalty: (penalty: Sim3DPenalty, presented?: Promise<boolean | void>) => void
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
  onUnavailable, onPresentationStall, presentationFallback, onStatusChange, isBroadcastOverlayPending, nextGoal, nextPenalty, entryMinute, onGoal, onPenalty,
}: Props) {
  const displayClock = Math.min(clock, duration)
  const presenting = nextGoal ?? nextPenalty
  const giveUp = useEffectEvent(() => {
    if (nextGoal) onUnavailable('presentation-stall', presentationStall('goal', nextGoal.event.minute, entryMinute))
    else if (nextPenalty) {
      onUnavailable('presentation-stall', presentationStall(`penalty-${nextPenalty.kind}`, nextPenalty.incident.minute, entryMinute))
    }
    onPresentationStall()
  })
  // A scene that never reaches the moment would hold the broadcast forever: drop to the radio.
  useEffect(() => {
    if (presentationFallback) {
      onUnavailable(presentationFallback)
      return
    }
    if (!presenting) return
    const timer = window.setTimeout(() => giveUp(), 30_000)
    return () => window.clearTimeout(timer)
  }, [presenting, presentationFallback, onUnavailable])

  return (
    <LazyMatchPitchViewer
      matchKey={fixture.id}
      onUnavailable={onUnavailable}
      onStatusChange={onStatusChange}
      isBroadcastOverlayPending={isBroadcastOverlayPending}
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
      nextGoal={nextGoal}
      nextPenalty={nextPenalty}
      onGoal={onGoal}
      onPenalty={onPenalty}
      syncLiveMoments
      canReplay={final && !nextGoal && !nextPenalty}
      formationId={formationId}
    />
  )
}
