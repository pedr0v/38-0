import type { ClubIdentity } from '../clubIdentity'
import { ClubCrest, ClubStadium } from './ClubIdentity'
import { clubPitchStyle } from './clubStyles'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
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
  type BroadcastSoundPlayback,
  playConcededGroan,
  playFullTimeWhistle,
  playGoalRoar,
  playPenaltyWhistle,
  resumeBroadcastAudio,
} from '../engine/sound'
import type { MatchPitchStatus } from './MatchPitchViewer'
import { afterBroadcastFrame, broadcastElementInView } from './afterBroadcastFrame'
import { L } from '../i18n'
import { match3dEnabled } from '../match3d/flag'
import { MatchPitchMode, type PresentationFallbackReason } from './LazyMatchPitchViewer'
import { MultiplayerMatchPitch } from './MultiplayerMatchPitch'
import { BroadcastCommentary, BroadcastFrame, BroadcastShootout, type BroadcastFeedEvent } from './Broadcast'
import { broadcastGoalText } from './broadcastGoalText'

type FixtureSide = 'home' | 'away'
export type MultiplayerPresentationState = 'playing' | 'held' | 'ended'

// How long the last frame of a fixture (its final score, commentary and round) stays on screen
// before the broadcast reports 'ended' and the screen may open the round's actions or move to the
// next round: longer than the closing sound it plays (the full-time whistle, 1.25 s, or the crowd
// on the last shootout kick, 1.6 s), so neither the frame nor its sound is cut by the next round.
export const MULTIPLAYER_ENDING_HOLD_MS = 1800
// Unconfirmed goal, penalty or shootout frames in a row that turn the 3D off for the match.
export const MAX_UNCONFIRMED_FRAMES = 2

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

const CUE_SOUNDS: Record<MultiplayerCueSound, (track: boolean) => BroadcastSoundPlayback | undefined> = {
  roar: playGoalRoar,
  groan: playConcededGroan,
  'penalty whistle': playPenaltyWhistle,
  'full time': playFullTimeWhistle,
}

function pendingAudio(active: Set<BroadcastSoundPlayback>, foregroundTime?: number) {
  let remaining = 0
  let stalled = false
  for (const cue of active) {
    const ms = cue.remainingMs(foregroundTime)
    if (ms === null) stalled = true
    if (!ms) active.delete(cue)
    else remaining = Math.max(remaining, ms)
  }
  return stalled && foregroundTime !== undefined ? -1 : remaining
}

function useRadioRecovery(enabled: boolean) {
  const clock = useRef<{ elapsed: number; visibleSince?: number }>({ elapsed: 0 })
  useLayoutEffect(() => {
    if (!enabled) return
    const time = clock.current
    const resume = () => {
      if (!document.hidden) resumeBroadcastAudio()
    }
    const onVisibility = () => {
      const now = performance.now()
      if (document.hidden) {
        if (time.visibleSince !== undefined) time.elapsed += now - time.visibleSince
        time.visibleSince = undefined
      } else {
        time.visibleSince ??= now
        resume()
      }
    }
    onVisibility()
    document.addEventListener('visibilitychange', onVisibility)
    document.addEventListener('pointerdown', resume)
    document.addEventListener('keydown', resume)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      document.removeEventListener('pointerdown', resume)
      document.removeEventListener('keydown', resume)
      time.elapsed = 0
      time.visibleSince = undefined
    }
  }, [enabled])
  return useCallback(() => {
    const { elapsed, visibleSince } = clock.current
    return elapsed + (visibleSince === undefined ? 0 : performance.now() - visibleSince)
  }, [])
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
  // Once set, the rest of the match goes on radio.
  const [sceneFallback, setSceneFallback] = useState<PresentationFallbackReason | null>(null)
  const sceneTimedOut = sceneFallback !== null
  const onPresentationStall = useCallback(() => setSceneFallback(current => current ?? 'presentation-stall'), [])
  // A frame the scene or the shootout overlay did not confirm in time costs only its moment: the
  // sound plays and the match goes on in 3D. Only MAX_UNCONFIRMED_FRAMES in a row give up on the
  // scene. A hidden page, or an overlay the player scrolled away from, is not counted.
  const unconfirmedFrames = useRef(0)
  const frameUnconfirmed = useCallback((reason: PresentationFallbackReason, counts: boolean) => {
    if (!counts) return false
    unconfirmedFrames.current += 1
    if (unconfirmedFrames.current < MAX_UNCONFIRMED_FRAMES) return false
    setSceneFallback(current => current ?? reason)
    return true
  }, [])
  const handleStatus = useCallback((status: MatchPitchStatus | null) => setSceneReady(!!status), [])
  const [entryMinute, setEntryMinute] = useState(clock)
  if (!sceneReady && entryMinute !== clock) setEntryMinute(clock)
  // How many minutes the presentation trails the room clock.
  const [lag, setLag] = useState(0)
  const [queue, setQueue] = useState<{ played: number; active: ActiveMoment | null; presented?: Promise<boolean | void> }>({ played: -1, active: null })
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

  const onGoal = useCallback((goal: Sim3DGoal, presented?: Promise<boolean | void>) => {
    setQueue(current => current.active?.goal?.event === goal.event && current.active.goal.index === goal.index
      ? { played: current.active.position, active: null, presented }
      : current)
  }, [])
  const onPenalty = useCallback((penalty: Sim3DPenalty, presented?: Promise<boolean | void>) => {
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
  const activeAudio = useRef(new Set<BroadcastSoundPlayback>())
  const radioCatchUp = sceneTimedOut && playSounds
  const radioTime = useRadioRecovery(radioCatchUp)
  const [radioAudioUnavailable, setRadioAudioUnavailable] = useState(false)
  useEffect(() => {
    const cues = activeAudio.current
    return () => {
      for (const cue of cues) cue.cancel()
      cues.clear()
    }
  }, [])
  const [endingShown, setEndingShown] = useState(broadcastFinal)
  const [closingCuesStarted, setClosingCuesStarted] = useState(false)
  if (!broadcastFinal && endingShown) setEndingShown(false)
  if (!broadcastFinal && closingCuesStarted) setClosingCuesStarted(false)
  useEffect(() => {
    if (!broadcastFinal || endingShown || (playSounds && !closingCuesStarted)) return
    let timer: number
    const finish = () => {
      if (radioCatchUp && document.hidden && activeAudio.current.size) {
        document.addEventListener('visibilitychange', onVisible)
        return
      }
      const remaining = pendingAudio(activeAudio.current, radioCatchUp ? radioTime() : undefined)
      if (remaining > 0) timer = window.setTimeout(finish, Math.ceil(remaining))
      else setEndingShown(true)
    }
    const onVisible = () => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', onVisible)
      finish()
    }
    timer = window.setTimeout(finish, MULTIPLAYER_ENDING_HOLD_MS)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [broadcastFinal, closingCuesStarted, endingShown, playSounds, radioCatchUp, radioTime])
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
  const visibleKicks = frameFinal ? (fixture.shootout?.length ?? 0) : frameKicks
  const shootoutRef = useRef<HTMLDivElement>(null)
  const shootoutId = useId()
  const pendingOverlay = useRef(false)
  const isBroadcastOverlayPending = useCallback(() => pendingOverlay.current, [])
  const [shown3DKicks, setShown3DKicks] = useState(visibleKicks)
  const queue3DKicks = playSounds && sceneReady && !sceneTimedOut
  const shootoutFrame = queue3DKicks && matchDone && shown3DKicks > 0 ? `${shootoutId}-${fixtureId}-${shown3DKicks}` : undefined
  const cues = multiplayerBroadcastCues(fixture, presentedClock, presentation, pending?.moment ?? null,
    matchDone ? visibleKicks : 0, sceneReady || sceneTimedOut)
  const cueKey = cues.join(' ')
  const playedCues = useRef<Set<string> | null>(null)
  const [radioReveal, setRadioReveal] = useState<{ cue: string | null; earlier: ReadonlySet<string> } | null>(null)
  const radioCueShown = (cue: string) => !radioCatchUp || radioAudioUnavailable || radioReveal?.earlier.has(cue) || cue === radioReveal?.cue
  const radioCue = radioReveal?.cue
  const radioFrame = radioCatchUp && radioCue ? `${shootoutId}-${fixtureId}-radio-${radioCue}` : undefined
  const radioFrameRef = useRef<HTMLElement>(null)
  const setRadioFrame = useCallback((node: HTMLElement | null) => { radioFrameRef.current = node }, [])
  const radioMarkerFor = (cue: string) => radioFrame && radioCue === cue ? { id: radioFrame, ref: setRadioFrame } : undefined
  const lastSoundedFrame = useRef<Promise<boolean | void> | undefined>(undefined)
  useLayoutEffect(() => {
    const audio = activeAudio.current
    if (!playSounds) {
      for (const cue of audio) cue.cancel()
      audio.clear()
      playedCues.current = null
      return
    }
    if (!queue3DKicks) setShown3DKicks(visibleKicks)
    const played = playedCues.current
    const presented = cueKey ? cueKey.split(' ') : []
    // What was on screen before the sound was on is not news.
    if (!played) {
      playedCues.current = new Set(presented)
      setShown3DKicks(visibleKicks)
      if (sceneTimedOut) setRadioReveal({ cue: null, earlier: new Set(presented) })
      if (broadcastFinal) setClosingCuesStarted(true)
      return
    }
    const next = presented.filter(cue => !played.has(cue))
    if (radioAudioUnavailable || next.length === 0) {
      if (broadcastFinal) setClosingCuesStarted(true)
      return
    }
    const announce = (cue: string) => {
      played.add(cue)
      const sound = multiplayerCueSound(fixture, cue, mySide)
      if (!sound) return
      if (!sceneTimedOut) pendingAudio(audio)
      const playback = CUE_SOUNDS[sound](true)
      if (playback) audio.add(playback)
    }
    if (!sceneTimedOut) {
      const frame = queue.presented
      let current = true
      let timer: number | undefined
      let stopWaitingForKick: (() => void) | undefined
      let index = 0
      const advance = () => {
        const cue = next[index]
        if (cue === undefined) {
          if (broadcastFinal) setClosingCuesStarted(true)
          return
        }
        const isKick = cue.startsWith('kick:')
        if (sceneReady && (isKick || cue.startsWith('fulltime:'))) {
          // Finish a preceding reaction or period whistle before exposing the next kick.
          const remaining = pendingAudio(audio)
          if (remaining > 0) {
            timer = window.setTimeout(advance, Math.ceil(remaining))
            return
          }
        }
        if (queue3DKicks && isKick) {
          const kick = Number(cue.slice('kick:'.length)) + 1
          if (shown3DKicks !== kick) {
            setShown3DKicks(kick)
            return
          }
          pendingOverlay.current = true
          stopWaitingForKick = afterBroadcastFrame(shootoutRef.current, shootoutFrame ?? '', shown => {
            pendingOverlay.current = false
            if (shown) unconfirmedFrames.current = 0
            else if (frameUnconfirmed('shootout-overlay-unconfirmed', broadcastElementInView(shootoutRef.current))) return
            announce(cue)
            index++
            advance()
          }, 'overlay', { releaseOutOfView: true })
          return
        }
        announce(cue)
        index++
        advance()
      }
      const afterMoment = (shown?: boolean | void) => {
        if (!current) return
        if (shown === true) unconfirmedFrames.current = 0
        else if (shown === false && frameUnconfirmed('scene-frame-unconfirmed', !document.hidden)) return
        lastSoundedFrame.current = frame
        advance()
      }
      if (sceneReady && frame && frame !== lastSoundedFrame.current) void frame.then(afterMoment)
      else afterMoment()
      return () => {
        current = false
        window.clearTimeout(timer)
        stopWaitingForKick?.()
        pendingOverlay.current = false
      }
    }

    // The score and clock go straight to the room frame. Reveal each queued commentary
    // line only once the preceding sound has finished, then give that DOM commit a paint.
    if (broadcastFinal) setClosingCuesStarted(false)
    let timer: number | undefined
    let stopWaitingForLine: (() => void) | undefined
    let index = 0
    const onVisible = () => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', onVisible)
      advance()
    }
    const advance = () => {
      const cue = next[index]
      if (cue === undefined) {
        if (broadcastFinal) setClosingCuesStarted(true)
        return
      }
      if (document.hidden) {
        document.addEventListener('visibilitychange', onVisible)
        return
      }
      const remaining = pendingAudio(audio, radioTime())
      if (remaining < 0) {
        for (const cue of audio) cue.cancel()
        audio.clear()
        setRadioAudioUnavailable(true)
      } else if (remaining > 0) {
        timer = window.setTimeout(advance, Math.ceil(remaining))
      } else if (radioCue !== cue) {
        setRadioReveal({ cue, earlier: new Set(played) })
      } else {
        stopWaitingForLine = afterBroadcastFrame(radioFrameRef.current, radioFrame ?? '', shown => {
          if (!shown) {
            if (document.hidden) document.addEventListener('visibilitychange', onVisible)
            else timer = window.setTimeout(advance, 100)
            return
          }
          announce(cue)
          index++
          advance()
        })
      }
    }
    advance()
    return () => {
      window.clearTimeout(timer)
      stopWaitingForLine?.()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [broadcastFinal, cueKey, playSounds, fixture, mySide, sceneReady, sceneTimedOut, queue.presented, queue3DKicks, shown3DKicks, visibleKicks, shootoutFrame, radioCue, radioFrame, radioTime, radioAudioUnavailable, frameUnconfirmed])

  const radioWhistles = radioCatchUp ? [90, ...(duration > 90 ? [duration] : [])]
    .filter(minute => cues.includes(`fulltime:${minute}`) && radioCueShown(`fulltime:${minute}`))
    .map(minute => ({ kind: 'whistle' as const, minute, index: 0 })) : []
  const feedEvents: BroadcastFeedEvent[] = [...feedGoals, ...feedIncidents, ...radioWhistles]
    .filter(item => {
      if (!radioCatchUp || item.kind === 'whistle') return true
      if (item.kind === 'goal') return radioCueShown(`goal:${item.index}`)
      if (item.incident.icon === '⚪' && !radioCueShown(`whistle:${item.index}`)) return false
      if (item.incident.penalty !== 'scored') return true
      const goal = fixture.events?.findIndex(event => event.penalty && event.minute === item.minute && event.team === item.incident.team) ?? -1
      return goal < 0 || radioCueShown(`goal:${goal}`)
    })
    .sort((a, b) => a.minute - b.minute ||
      Number(a.kind === 'whistle') - Number(b.kind === 'whistle') ||
      Number(a.kind === 'goal') - Number(b.kind === 'goal') || a.index - b.index)
    .map((item) => {
      if (item.kind === 'whistle') {
        return {
          key: `fulltime-${item.minute}`,
          minute: item.minute,
          className: 'incident',
          frameMarker: radioMarkerFor(`fulltime:${item.minute}`),
          content: duration > 90 && item.minute === 90
            ? L('Fim do tempo normal', 'End of regular time', 'Fin del tiempo reglamentario')
            : L('Apito final', 'Final whistle', 'Pitazo final'),
        }
      }
      if (item.kind === 'incident') {
        const goal = item.incident.penalty === 'scored'
          ? fixture.events?.findIndex(event => event.penalty && event.minute === item.minute && event.team === item.incident.team) ?? -1
          : -1
        return {
          key: `i-${item.minute}-${item.index}`,
          minute: item.minute,
          className: 'incident',
          frameMarker: radioMarkerFor(goal < 0 ? `whistle:${item.index}` : `goal:${goal}`),
          content: <>{item.incident.icon} {incidentText(item.incident, mySide)}</>,
        }
      }
      const { event } = item
      const ours = event.team === mySide
      return {
        key: `g-${event.minute}-${event.team}-${item.index}`,
        minute: event.minute,
        className: ours ? 'ours' : 'theirs',
        frameMarker: radioMarkerFor(`goal:${item.index}`),
        content: broadcastGoalText({
          ours,
          scorer: event.scorer,
          ownGoal: event.ownGoal,
          assist: event.assist ?? undefined,
        }),
      }
    })
  const revealedKicks = queue3DKicks ? Math.min(shown3DKicks, visibleKicks) : visibleKicks
  const shownShootout = (fixture.shootout ?? []).slice(0, revealedKicks).filter((_, index) => radioCueShown(`kick:${index}`))
  const queueShootout = radioCatchUp || queue3DKicks
  const displayedPenaltyScore = queueShootout ? shootoutScoreAt(fixture, shownShootout.length) : framePenaltyScore
  const displayedKicks = queueShootout ? shownShootout.length : frameKicks
  const displayedShootoutFinal = frameFinal && (!queueShootout || displayedKicks === visibleKicks)
  const myShootout = shownShootout.filter((kick) => kick.team === mySide)
  const oppShootout = shownShootout.filter((kick) => kick.team !== mySide)
  const myShootoutGoals = myShootout.filter((kick) => kick.scored).length
  const oppShootoutGoals = oppShootout.filter((kick) => kick.scored).length
  const lastKick = shownShootout[Math.min(displayedKicks, shownShootout.length) - 1]
  const myName = perspectiveHome ? fixture.homeName : fixture.awayName
  const oppName = perspectiveHome ? fixture.awayName : fixture.homeName
  const shootout = matchDone && (fixture.shootout?.length ?? 0) > 0
    ? <BroadcastShootout
        frameMarker={shootoutFrame ? { id: shootoutFrame, ref: shootoutRef } :
          radioCue?.startsWith('kick:') ? radioMarkerFor(radioCue) : undefined}
        ours={{
          name: myName,
          kicks: myShootout,
          score: perspectiveHome ? displayedPenaltyScore.home : displayedPenaltyScore.away,
        }}
        theirs={{
          name: oppName,
          kicks: oppShootout,
          score: perspectiveHome ? displayedPenaltyScore.away : displayedPenaltyScore.home,
        }}
        call={displayedKicks === 0 ? {
          className: 'incident',
          content: L('Vai começar a disputa.', 'The shootout is about to start.', 'Va a empezar la tanda.'),
        } : !displayedShootoutFinal && lastKick ? {
          className: lastKick.team === mySide ? 'ours' : 'theirs',
          content: <>{lastKick.taker} — {lastKick.scored ? L('GOL! ⚽', 'SCORES! ⚽', '¡GOL! ⚽') : L('PERDEU! 🧤', 'MISSES! 🧤', '¡FALLA! 🧤')}</>,
        } : undefined}
        banner={displayedShootoutFinal && fixture.penaltyHomeGoals != null && fixture.penaltyAwayGoals != null ? {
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
              onPresentationStall={onPresentationStall}
              presentationFallback={sceneFallback}
              onStatusChange={handleStatus}
              isBroadcastOverlayPending={isBroadcastOverlayPending}
              fixture={fixture}
              homeProfile={{ identity: homeIdentity, patron: homePatron }}
              awayProfile={{ identity: awayIdentity, patron: awayPatron }}
              clock={presentedClock}
              clockLabel={displayClockLabel}
              duration={duration}
              score={displayScore}
              nextGoal={pending?.goal ?? null}
              nextPenalty={pending?.penalty ?? null}
              entryMinute={entryMinute}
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
