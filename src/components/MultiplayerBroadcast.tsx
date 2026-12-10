import type { ClubIdentity } from '../clubIdentity'
import { ClubCrest, ClubStadium, clubPitchStyle } from './ClubIdentity'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  multiplayerFixtureBroadcastComplete,
  multiplayerLiveTickMs,
  type MultiplayerLiveFixture,
  type MultiplayerLiveSpeed,
  type MultiplayerMatchIncident,
} from '../multiplayer'
import {
  broadcastClockLabel,
  multiplayerBroadcastCues,
  multiplayerCueSound,
  multiplayerMoments,
  multiplayerPresentation,
  scoreAt,
  shootoutKicksShown,
  shootoutScoreAt,
  type MultiplayerCueSound,
  type MultiplayerMoment,
} from '../multiplayerBroadcastFrame'
import type { Sim3DGoal, Sim3DPenalty } from '../match3d/sim3d'
import {
  BROADCAST_SOUND_DURATION_MS,
  broadcastSoundRemainingMs,
  playConcededGroan,
  playFullTimeWhistle,
  playGoalRoar,
  playPenaltyWhistle,
} from '../engine/sound'
import type { MatchPitchStatus } from './MatchPitchViewer'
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
export type MultiplayerPresentationState = 'playing' | 'held' | 'ended'

// How long the last frame of a fixture (its final score, commentary and round) stays on screen
// before the broadcast reports 'ended' and the screen may open the round's actions or move to the
// next round: longer than the closing sound it plays (the full-time whistle, 1.25 s, or the crowd
// on the last shootout kick, 1.6 s), so neither the frame nor its sound is cut by the next round.
export const MULTIPLAYER_ENDING_HOLD_MS = 1800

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
  // The crowd and the whistles of the viewer's own live match. They follow the presentation, so
  // they go off with the scoreboard and the 3D scene, never with the room clock.
  playSounds?: boolean
  // How far the broadcast has shown the fixture, reported while it is mounted and null once it goes
  // away: 'playing' before the room clock ends it, 'held' while the 3D scene still shows its last
  // moments after the room clock, 'ended' once the broadcast has shown its last play and whistle.
  // The screen keeps the round's local actions closed until 'ended'.
  onPresentation?: (fixtureId: string, state: MultiplayerPresentationState | null) => void
}

interface ActiveMoment {
  position: number
  moment: MultiplayerMoment
  goal?: Sim3DGoal
  penalty?: Sim3DPenalty
}

function sceneTeam(team: FixtureSide): 'user' | 'opp' {
  return team === 'home' ? 'user' : 'opp'
}

function activeMoment(moment: MultiplayerMoment, position: number): ActiveMoment {
  if (moment.kind === 'goal') {
    const { event, index } = moment
    return {
      position,
      moment,
      goal: { event: { ...event, team: sceneTeam(event.team), assist: event.assist ?? undefined }, index, ready: true },
    }
  }
  const { incident, index } = moment
  const team = sceneTeam(incident.team ?? 'home')
  return {
    position,
    moment,
    penalty: { incident: { ...incident, team }, index, kind: incident.penalty, team, takerName: incident.taker ?? '', ready: true },
  }
}

const CUE_SOUNDS: Record<MultiplayerCueSound, () => number | undefined> = {
  roar: playGoalRoar,
  groan: playConcededGroan,
  'penalty whistle': playPenaltyWhistle,
  'full time': playFullTimeWhistle,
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
  playSounds = false,
  onPresentation,
}: MultiplayerBroadcastProps) {
  const moments = useMemo(() => multiplayerMoments(fixture), [fixture])

  // The 3D scene acts out the moments of the fixture one at a time: goals, penalty calls and
  // missed penalties. The broadcast pins the first revealed, unplayed moment so a clock tick or a
  // fresh room snapshot cannot replace it while it plays.
  const [sceneReady, setSceneReady] = useState(false)
  const [sceneTimedOut, setSceneTimedOut] = useState(false)
  const onPresentationTimeout = useCallback(() => setSceneTimedOut(true), [])
  const handleStatus = useCallback((status: MatchPitchStatus | null) => setSceneReady(!!status), [])
  const [entryMinute, setEntryMinute] = useState(clock)
  if (!sceneReady && entryMinute !== clock) setEntryMinute(clock)
  // How many minutes the presentation trails the room clock.
  const [lag, setLag] = useState(0)
  const [queue, setQueue] = useState<{ played: number; active: ActiveMoment | null; presented?: Promise<void> }>({ played: -1, active: null })
  const [held, setHeld] = useState<ActiveMoment | null>(null)
  // Radio follows the room clock at once, including moments the scene was holding.
  if (!sceneReady && queue.active) setQueue({ played: queue.active.position, active: null })
  if (!sceneReady && lag !== 0) setLag(0)
  const pending = sceneReady ? queue.active : null

  // The presentation clock. The room clock stays authoritative; the broadcast stops at the minute
  // of the moment the scene is playing. Once the scene shows it, the broadcast resumes from that
  // minute and gains one minute per room tick (twice the pace of the room) until it catches up, so
  // the scoreboard, the commentary, the crowd and the whistles never run ahead of the pitch.
  const trailing = Math.max(0, clock - lag)
  if (held !== pending) {
    setHeld(pending)
    // Only a moment the scene showed resumes the broadcast from its minute; one dropped by the
    // switch to radio does not.
    if (held && sceneReady) setLag(Math.max(0, clock - held.moment.minute))
  } else if (sceneReady && !queue.active) {
    // The scene plays the next moment when the broadcast reaches its minute.
    const reached = Math.min(trailing, duration)
    const position = moments.findIndex((moment, index) =>
      index > queue.played && moment.minute > entryMinute && moment.minute <= reached)
    if (position >= 0) setQueue({ ...queue, active: activeMoment(moments[position], position) })
  }
  const presentedClock = pending ? Math.min(trailing, pending.moment.minute) : trailing
  const tickMs = multiplayerLiveTickMs(speed ?? 'normal')
  const catchingUp = lag > 0
  useEffect(() => {
    if (!catchingUp) return
    const timer = window.setInterval(() => setLag(current => Math.max(0, current - 1)), tickMs)
    return () => window.clearInterval(timer)
  }, [catchingUp, tickMs])

  const onGoal = useCallback((goal: Sim3DGoal, presented?: Promise<void>) => {
    setQueue(current => current.active?.goal?.event === goal.event && current.active.goal.index === goal.index
      ? { played: current.active.position, active: null, presented }
      : current)
  }, [])
  const onPenalty = useCallback((penalty: Sim3DPenalty, presented?: Promise<void>) => {
    setQueue(current => current.active?.penalty?.incident === penalty.incident && current.active.penalty.index === penalty.index
      ? { played: current.active.position, active: null, presented }
      : current)
  }, [])

  // The props are the frame of the room clock. While the broadcast trails it, the frame is rebuilt
  // at the presentation minute with the same helpers the room uses.
  const trails = presentedClock !== clock
  const presentation = multiplayerPresentation(presentedClock, pending?.moment ?? null)
  const hiddenGoals = (fixture.events ?? []).filter((event, index) => event.minute <= presentedClock && !presentation.goals(event, index))
  const frameScore = trails ? scoreAt(fixture, presentedClock) : score
  const displayScore = hiddenGoals.reduce((visible, event) => {
    visible[event.team] -= 1
    return visible
  }, { ...frameScore })
  const frameFinal = trails ? multiplayerFixtureBroadcastComplete(fixture, presentedClock) : final
  const frameKicks = trails ? shootoutKicksShown(fixture, presentedClock) : shownKicks
  const framePenaltyScore = trails
    ? shootoutScoreAt(fixture, frameFinal ? (fixture.shootout?.length ?? 0) : frameKicks)
    : penaltyScore
  const displayClockLabel = trails ? broadcastClockLabel(fixture, presentedClock) : clockLabel
  const matchDone = presentedClock >= duration && hiddenGoals.length === 0 && !pending
  const broadcastFinal = frameFinal && matchDone
  const fixtureId = fixture.id
  // A broadcast that opens on a finished fixture has nothing left to play. One that reaches its
  // ending on screen keeps it there for MULTIPLAYER_ENDING_HOLD_MS before it reports 'ended'.
  const cueEndsAt = useRef({ wall: 0, audio: 0 })
  const [endingShown, setEndingShown] = useState(broadcastFinal)
  const [closingCuesStarted, setClosingCuesStarted] = useState(false)
  if (!broadcastFinal && endingShown) setEndingShown(false)
  if (!broadcastFinal && closingCuesStarted) setClosingCuesStarted(false)
  useEffect(() => {
    if (!broadcastFinal || endingShown || (playSounds && !closingCuesStarted)) return
    let timer: number
    const finish = () => {
      const remaining = playSounds && cueEndsAt.current.audio > 0
        ? broadcastSoundRemainingMs(cueEndsAt.current.audio)
        : 0
      if (remaining > 0) timer = window.setTimeout(finish, Math.ceil(remaining))
      else setEndingShown(true)
    }
    timer = window.setTimeout(finish, MULTIPLAYER_ENDING_HOLD_MS)
    return () => window.clearTimeout(timer)
  }, [broadcastFinal, closingCuesStarted, endingShown, playSounds])
  const presentationState: MultiplayerPresentationState = broadcastFinal && endingShown
    ? 'ended'
    : final || broadcastFinal ? 'held' : 'playing'
  useEffect(() => {
    onPresentation?.(fixtureId, presentationState)
  }, [fixtureId, presentationState, onPresentation])
  const leave = useRef<(() => void) | null>(null)
  useEffect(() => {
    leave.current = onPresentation ? () => onPresentation(fixtureId, null) : null
  }, [fixtureId, onPresentation])
  useEffect(() => () => leave.current?.(), [])
  const feedGoals = (fixture.events ?? [])
    .map((event, index) => ({ kind: 'goal' as const, minute: event.minute, index, event }))
    .filter(({ event, index }) => !event.penalty && presentation.goals(event, index))
  const feedIncidents = (fixture.incidents ?? [])
    .map((incident, index) => ({ kind: 'incident' as const, minute: incident.minute, index, incident }))
    .filter(({ incident, index }) => presentation.incidents(incident, index))
  const cues = multiplayerBroadcastCues(fixture, presentedClock, presentation, pending?.moment ?? null,
    frameFinal ? (fixture.shootout?.length ?? 0) : frameKicks, sceneTimedOut)
  const cueKey = cues.join(' ')
  const playedCues = useRef<Set<string> | null>(null)
  const lastSoundedFrame = useRef<Promise<void> | undefined>(undefined)
  useLayoutEffect(() => {
    if (!playSounds) {
      playedCues.current = null
      return
    }
    const played = playedCues.current
    const presented = cueKey ? cueKey.split(' ') : []
    // What was on screen before the sound was on is not news.
    if (!played) {
      playedCues.current = new Set(presented)
      if (broadcastFinal) setClosingCuesStarted(true)
      return
    }
    const next = presented.filter(cue => !played.has(cue))
    if (next.length === 0) {
      if (broadcastFinal) setClosingCuesStarted(true)
      return
    }
    const announce = (cue: string) => {
      played.add(cue)
      const sound = multiplayerCueSound(fixture, cue, mySide)
      if (!sound) return
      const audioEnd = CUE_SOUNDS[sound]()
      if (audioEnd === undefined) return
      cueEndsAt.current = {
        wall: Math.max(cueEndsAt.current.wall, performance.now() + BROADCAST_SOUND_DURATION_MS[sound]),
        audio: Math.max(cueEndsAt.current.audio, audioEnd),
      }
    }
    if (!sceneTimedOut) {
      const presented = queue.presented
      const announceFrame = () => {
        lastSoundedFrame.current = presented
        next.forEach(announce)
        if (broadcastFinal) setClosingCuesStarted(true)
      }
      // React committed the scoreboard and HUD. Wait for the renderer's matching visible
      // frame; later room snapshots may replace this effect while that frame is pending.
      if (sceneReady && presented && presented !== lastSoundedFrame.current) {
        let current = true
        void presented.then(() => { if (current) announceFrame() })
        return () => { current = false }
      }
      announceFrame()
      return
    }

    // The radio paints the latest room frame immediately. Play any sounds the stalled 3D
    // scene missed in order, waiting for the current envelope to finish before the next one.
    if (broadcastFinal) setClosingCuesStarted(false)
    let timer: number | undefined
    let index = 0
    const advance = () => {
      while (index < next.length) {
        const remaining = Math.max(
          cueEndsAt.current.wall - performance.now(),
          broadcastSoundRemainingMs(cueEndsAt.current.audio),
        )
        if (remaining > 0) {
          timer = window.setTimeout(advance, Math.ceil(remaining))
          return
        }
        announce(next[index++])
      }
      if (broadcastFinal) setClosingCuesStarted(true)
    }
    advance()
    return () => window.clearTimeout(timer)
  }, [broadcastFinal, cueKey, playSounds, fixture, mySide, sceneReady, sceneTimedOut, queue.presented])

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
  const shownShootout = (fixture.shootout ?? []).slice(0, frameFinal ? undefined : frameKicks)
  const myShootout = shownShootout.filter((kick) => kick.team === mySide)
  const oppShootout = shownShootout.filter((kick) => kick.team !== mySide)
  const myShootoutGoals = myShootout.filter((kick) => kick.scored).length
  const oppShootoutGoals = oppShootout.filter((kick) => kick.scored).length
  const lastKick = frameKicks > 0 ? (fixture.shootout ?? [])[Math.min(frameKicks, fixture.shootout?.length ?? 0) - 1] : null
  const myName = perspectiveHome ? fixture.homeName : fixture.awayName
  const oppName = perspectiveHome ? fixture.awayName : fixture.homeName
  const shootout = matchDone && (fixture.shootout?.length ?? 0) > 0
    ? <BroadcastShootout
        ours={{
          name: myName,
          kicks: myShootout,
          score: perspectiveHome ? framePenaltyScore.home : framePenaltyScore.away,
        }}
        theirs={{
          name: oppName,
          kicks: oppShootout,
          score: perspectiveHome ? framePenaltyScore.away : framePenaltyScore.home,
        }}
        call={frameKicks === 0 ? {
          className: 'incident',
          content: L('Vai começar a disputa.', 'The shootout is about to start.', 'Va a empezar la tanda.'),
        } : !frameFinal && lastKick ? {
          className: lastKick.team === mySide ? 'ours' : 'theirs',
          content: <>{lastKick.taker} — {lastKick.scored ? L('GOL! ⚽', 'SCORES! ⚽', '¡GOL! ⚽') : L('PERDEU! 🧤', 'MISSES! 🧤', '¡FALLA! 🧤')}</>,
        } : undefined}
        banner={frameFinal && fixture.penaltyHomeGoals != null && fixture.penaltyAwayGoals != null ? {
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
      progress={broadcastFinal ? 1 : presentedClock / duration}
      left={{ className: 'broadcast-team-side', goals: displayScore.home, name: homeIdentity ? <span className="club-broadcast-side"><ClubCrest identity={homeIdentity} name={fixture.homeName}/><span>{homeIdentity.clubName ? <>{homeIdentity.clubName}<small>{homeLabel}</small></> : homeLabel}</span></span> : homeLabel }}
      right={{ className: 'broadcast-team-side', goals: displayScore.away, name: awayIdentity ? <span className="club-broadcast-side"><ClubCrest identity={awayIdentity} name={fixture.awayName}/><span>{awayIdentity.clubName ? <>{awayIdentity.clubName}<small>{awayLabel}</small></> : awayLabel}</span></span> : awayLabel }}
    >
      {match3dEnabled() && (
        <MatchPitchMode key={fixture.id} mode="multiplayer">{onUnavailable => (
            <MultiplayerMatchPitch
              onUnavailable={onUnavailable}
              onPresentationTimeout={onPresentationTimeout}
              onStatusChange={handleStatus}
              fixture={fixture}
              homeProfile={{ identity: homeIdentity, patron: homePatron }}
              awayProfile={{ identity: awayIdentity, patron: awayPatron }}
              clock={presentedClock}
              clockLabel={displayClockLabel}
              duration={duration}
              score={displayScore}
              nextGoal={pending?.goal ?? null}
              nextPenalty={pending?.penalty ?? null}
              onGoal={onGoal}
              onPenalty={onPenalty}
              final={broadcastFinal}
              speed={speed}
              seed={seed}
              formationId={formationId}
            />
        )}</MatchPitchMode>
      )}
      <BroadcastCommentary
        events={feedEvents}
        emptyText={L('bola rolando...', 'kick-off...', 'rueda el balón...')}
        afterEmpty={presentedClock >= 90 && duration > 90 && !matchDone ? (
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
