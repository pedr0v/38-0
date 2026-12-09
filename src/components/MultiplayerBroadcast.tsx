import type { ClubIdentity } from '../clubIdentity'
import { ClubCrest, ClubStadium, clubPitchStyle } from './ClubIdentity'
import { useState, type CSSProperties, type ReactNode } from 'react'
import type { MultiplayerLiveFixture, MultiplayerLiveSpeed, MultiplayerMatchIncident } from '../multiplayer'
import { L } from '../i18n'
import { match3dEnabled } from '../match3d/flag'
import { MatchPitchMode } from './LazyMatchPitchViewer'
import { MultiplayerMatchPitch } from './MultiplayerMatchPitch'
import {
  BroadcastCommentary,
  BroadcastFrame,
  BroadcastShootout,
  broadcastGoalText,
  type BroadcastFeedEvent,
} from './Broadcast'

type FixtureSide = 'home' | 'away'

interface MultiplayerBroadcastProps {
  homeIdentity?: ClubIdentity
  awayIdentity?: ClubIdentity
  homePatron?: boolean
  awayPatron?: boolean
  seed?: number
  speed?: MultiplayerLiveSpeed
  formationId?: string
  fixture: MultiplayerLiveFixture
  meId?: string
  clock: number
  clockLabel: string
  duration: number
  final: boolean
  shownKicks: number
  penaltyScore: { home: number; away: number }
  score: { home: number; away: number }
  localizedRoundLabel: string
  localizedExitLabel: string
  isFinal: boolean
  hasMe: boolean
  perspectiveHome: boolean
  mySide: FixtureSide
  homeLabel: ReactNode
  awayLabel: ReactNode
  style: CSSProperties
  incidentText: (incident: MultiplayerMatchIncident, side: FixtureSide) => string
  /** The 3D scene started or stopped presenting this fixture. */
  onScenePresenting?: (fixtureId: string, presenting: boolean) => void
  /** The 3D scene showed the goal at this index of the fixture's events. */
  onSceneGoal?: (fixtureId: string, index: number) => void
}

export function MultiplayerBroadcast({
  fixture,
  homeIdentity,
  awayIdentity,
  homePatron = false,
  awayPatron = false,
  seed,
  speed,
  formationId,
  meId,
  clock,
  clockLabel,
  duration,
  final,
  shownKicks,
  penaltyScore,
  score,
  localizedRoundLabel,
  localizedExitLabel,
  isFinal,
  hasMe,
  perspectiveHome,
  mySide,
  homeLabel,
  awayLabel,
  style,
  incidentText,
  onScenePresenting,
  onSceneGoal,
}: MultiplayerBroadcastProps) {
  const [pendingGoal, setPendingGoal] = useState<number | null>(null)
  const hiddenGoals = pendingGoal === null ? [] : (fixture.events ?? []).slice(pendingGoal).filter(event => event.minute <= clock)
  // The room clock stays authoritative. Only the local presentation waits for the scene.
  const displayClock = hiddenGoals[0]?.minute ?? clock
  const displayClockLabel = displayClock === clock ? clockLabel : `${displayClock}′`
  const displayScore = hiddenGoals.reduce((visible, event) => {
    visible[event.team] -= 1
    return visible
  }, { ...score })
  const matchDone = clock >= duration && hiddenGoals.length === 0
  const broadcastFinal = final && hiddenGoals.length === 0
  const feedGoals = (fixture.events ?? [])
    .map((event, index) => ({ kind: 'goal' as const, minute: event.minute, index, event }))
    .filter(({ event, index }) => event.minute <= clock && !event.penalty && (pendingGoal === null || index < pendingGoal))
  const feedIncidents = (fixture.incidents ?? [])
    .filter((incident) => incident.minute <= displayClock && !(
      incident.icon === '⚽' && hiddenGoals.some(goal => goal.penalty && goal.minute === incident.minute && goal.team === incident.team)
    ))
    .map((incident, index) => ({ kind: 'incident' as const, minute: incident.minute, index, incident }))
  const feedEvents: BroadcastFeedEvent[] = [...feedGoals, ...feedIncidents]
    .sort((a, b) => a.minute - b.minute || (a.kind === 'incident' ? -1 : 1) || a.index - b.index)
    .map((item) => {
      if (item.kind === 'incident') {
        return {
          key: `i-${item.minute}-${item.index}`,
          minute: item.minute,
          className: 'incident',
          content: <>{item.incident.icon} {incidentText(item.incident, mySide)}</>,
        }
      }
      const { event } = item
      const ours = event.team === mySide
      return {
        key: `g-${event.minute}-${event.team}-${item.index}`,
        minute: event.minute,
        className: ours ? 'ours' : 'theirs',
        content: broadcastGoalText({
          ours,
          scorer: event.scorer,
          ownGoal: event.ownGoal,
          assist: event.assist ?? undefined,
        }),
      }
    })
  const shownShootout = (fixture.shootout ?? []).slice(0, final ? undefined : shownKicks)
  const myShootout = shownShootout.filter((kick) => kick.team === mySide)
  const oppShootout = shownShootout.filter((kick) => kick.team !== mySide)
  const myShootoutGoals = myShootout.filter((kick) => kick.scored).length
  const oppShootoutGoals = oppShootout.filter((kick) => kick.scored).length
  const lastKick = shownKicks > 0 ? (fixture.shootout ?? [])[Math.min(shownKicks, fixture.shootout?.length ?? 0) - 1] : null
  const myName = perspectiveHome ? fixture.homeName : fixture.awayName
  const oppName = perspectiveHome ? fixture.awayName : fixture.homeName
  const shootout = matchDone && (fixture.shootout?.length ?? 0) > 0
    ? <BroadcastShootout
        ours={{
          name: myName,
          kicks: myShootout,
          score: perspectiveHome ? penaltyScore.home : penaltyScore.away,
        }}
        theirs={{
          name: oppName,
          kicks: oppShootout,
          score: perspectiveHome ? penaltyScore.away : penaltyScore.home,
        }}
        call={shownKicks === 0 ? {
          className: 'incident',
          content: L('Vai começar a disputa.', 'The shootout is about to start.', 'Va a empezar la tanda.'),
        } : !final && lastKick ? {
          className: lastKick.team === mySide ? 'ours' : 'theirs',
          content: <>{lastKick.taker} — {lastKick.scored ? L('GOL! ⚽', 'SCORES! ⚽', '¡GOL! ⚽') : L('PERDEU! 🧤', 'MISSES! 🧤', '¡FALLA! 🧤')}</>,
        } : undefined}
        banner={final && fixture.penaltyHomeGoals != null && fixture.penaltyAwayGoals != null ? {
          className: !hasMe ? 'neutral' : fixture.winnerPlayerId === meId ? 'ours' : 'theirs',
          score: `${myShootoutGoals}–${oppShootoutGoals}`,
          content: !hasMe
            ? L('DECIDIDO NOS PÊNALTIS.', 'DECIDED ON PENALTIES.', 'DECIDIDO EN LOS PENALES.')
            : fixture.winnerPlayerId === meId
              ? L('VOCÊ AVANÇOU!', 'YOU GO THROUGH!', '¡AVANZAS!')
              : L('ELIMINADO NOS PÊNALTIS.', 'OUT ON PENALTIES.', 'ELIMINADO EN LOS PENALES.'),
        } : undefined}
      />
    : null

  return (
    <BroadcastFrame
      className="multiplayer-broadcast"
      pitchStyle={homeIdentity ? clubPitchStyle(homeIdentity) : undefined}
      pitchLabel={homeIdentity?.stadium ? <ClubStadium identity={homeIdentity} transparent/> : undefined}
      style={style}
      label={localizedRoundLabel}
      ended={broadcastFinal}
      clock={displayClockLabel}
      progress={broadcastFinal ? 1 : displayClock / duration}
      left={{ className: 'broadcast-team-side', goals: displayScore.home, name: homeIdentity ? <span className="club-broadcast-side"><ClubCrest identity={homeIdentity} name={fixture.homeName}/><span>{homeIdentity.clubName ? <>{homeIdentity.clubName}<small>{homeLabel}</small></> : homeLabel}</span></span> : homeLabel }}
      right={{ className: 'broadcast-team-side', goals: displayScore.away, name: awayIdentity ? <span className="club-broadcast-side"><ClubCrest identity={awayIdentity} name={fixture.awayName}/><span>{awayIdentity.clubName ? <>{awayIdentity.clubName}<small>{awayLabel}</small></> : awayLabel}</span></span> : awayLabel }}
    >
      {match3dEnabled() && (
        <MatchPitchMode key={fixture.id} mode="multiplayer">{onUnavailable => (
          <MultiplayerMatchPitch
            onUnavailable={onUnavailable}
            fixture={fixture}
            homeProfile={{ identity: homeIdentity, patron: homePatron }}
            awayProfile={{ identity: awayIdentity, patron: awayPatron }}
            clock={clock}
            clockLabel={displayClockLabel}
            duration={duration}
            score={displayScore}
            onPendingGoal={setPendingGoal}
            onScenePresenting={onScenePresenting && (presenting => onScenePresenting(fixture.id, presenting))}
            onSceneGoal={onSceneGoal && (index => onSceneGoal(fixture.id, index))}
            final={final}
            speed={speed}
            seed={seed}
            formationId={formationId}
          />
        )}</MatchPitchMode>
      )}
      <BroadcastCommentary
        events={feedEvents}
        emptyText={L('bola rolando...', 'kick-off...', 'rueda el balón...')}
        afterEmpty={displayClock >= 90 && duration > 90 && !matchDone ? (
          <div className="event incident">⏱ {L('Prorrogação em andamento.', 'Extra time is on.', 'Prórroga en marcha.')}</div>
        ) : undefined}
        afterEvents={<>
          {broadcastFinal && fixture.note === 'prorrogacao' && (
            <div className="event incident">⏱ {L('Decidido na prorrogação.', 'Decided after extra time.', 'Decidido en la prórroga.')}</div>
          )}
          {broadcastFinal && hasMe && fixture.winnerPlayerId && fixture.winnerPlayerId !== meId && (
            <div className="event theirs">✕ {isFinal
              ? L('Você perdeu a Final.', 'You lost the Final.', 'Perdiste la Final.')
              : L(`Você caiu ${localizedExitLabel}.`, `You went out ${localizedExitLabel}.`, `Caíste ${localizedExitLabel}.`)}</div>
          )}
          {broadcastFinal && hasMe && fixture.winnerPlayerId && fixture.winnerPlayerId === meId && (
            <div className="event ours">✓ {isFinal
              ? L('Você ganhou a Final!', 'You won the Final!', '¡Ganaste la Final!')
              : L(`Você avançou em ${localizedRoundLabel}.`, `You advanced from ${localizedRoundLabel}.`, `Avanzaste en ${localizedRoundLabel}.`)}</div>
          )}
        </>}
      />
      {shootout}
    </BroadcastFrame>
  )
}
